#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const AdmZip = require("adm-zip");
const { createExtractorFromData } = require("node-unrar-js");
const opentype = require("opentype.js");
const {
    ensureDir,
    normalizeCanonicalKey,
    normalizeFamilyDisplayName,
    slugifyFamilyKey,
    writeFileAtomic,
} = require("./utils");
const { loadBuilderState } = require("./snapshotWriter");

const SEVEN_ZIP_PATH = "C:\\Program Files\\7-Zip\\7z.exe";
const DEFAULT_PASSWORDS = ["", "dafontfile.org"];
const FONT_EXTS = new Set([".ttf", ".otf"]);
const ARCHIVE_EXTS = new Set([".zip", ".rar", ".7z"]);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

function extractWith7Zip(archivePath, destDir, password = "") {
    return new Promise((resolve, reject) => {
        if (!fs.existsSync(SEVEN_ZIP_PATH)) return reject(new Error("7-Zip missing"));
        const args = ["x", archivePath, `-o${destDir}`, "-y"];
        if (password) args.push(`-p${password}`);
        else args.push("-p-");
        execFile(
            SEVEN_ZIP_PATH,
            args,
            { windowsHide: true, timeout: 180000, maxBuffer: 20 * 1024 * 1024 },
            (err, _out, stderr) => {
                if (err) return reject(new Error(stderr || err.message));
                resolve();
            }
        );
    });
}

async function extractArchiveAuto(archivePath, destDir, passwords = DEFAULT_PASSWORDS) {
    const ext = path.extname(archivePath).toLowerCase();
    const stat = fs.statSync(archivePath);
    if (!stat || stat.size === 0) return false;

    for (const pw of passwords) {
        try {
            if (fs.existsSync(SEVEN_ZIP_PATH)) {
                await extractWith7Zip(archivePath, destDir, pw);
                return true;
            }
        } catch {}

        if (ext === ".zip" && !pw) {
            try {
                const zip = new AdmZip(archivePath);
                zip.extractAllTo(destDir, true);
                return true;
            } catch {}
        }

        if (ext === ".rar") {
            try {
                const buf = fs.readFileSync(archivePath);
                const data = Uint8Array.from(buf).buffer;
                const extractor = await createExtractorFromData(
                    pw ? { data, password: pw } : { data }
                );
                const extracted = extractor.extract();
                let wroteAny = false;
                for (const file of extracted.files) {
                    if (file.fileHeader.flags.directory) continue;
                    const safeRel = file.fileHeader.name.replace(/^[/\\]+/, "").replace(/\.\./g, "_");
                    const out = path.join(destDir, safeRel);
                    ensureDir(path.dirname(out));
                    if (file.extraction) {
                        fs.writeFileSync(out, Buffer.from(file.extraction));
                        wroteAny = true;
                    }
                }
                if (wroteAny) return true;
            } catch {}
        }
    }
    return false;
}

function walkDir(dir, res = { fonts: [], images: [], archives: [] }) {
    if (!fs.existsSync(dir)) return res;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (ent.name.startsWith(".") || ent.name === "__MACOSX") continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
            walkDir(full, res);
        } else {
            const ext = path.extname(ent.name).toLowerCase();
            if (FONT_EXTS.has(ext)) res.fonts.push(full);
            else if (IMAGE_EXTS.has(ext) && fs.statSync(full).size >= 4000) res.images.push(full);
            else if (ARCHIVE_EXTS.has(ext)) res.archives.push(full);
        }
    }
    return res;
}

function parseFontQuick(filePath) {
    try {
        const buf = fs.readFileSync(filePath);
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        const font = opentype.parse(ab);
        const names = font.names || {};
        const pick = (n) => n?.en || (n ? Object.values(n)[0] : "") || "";
        const family = normalizeFamilyDisplayName(
            pick(names.preferredFamily) || pick(names.fontFamily) || path.basename(filePath, path.extname(filePath))
        );
        const foundry = String(pick(names.manufacturer) || pick(names.designer) || "").trim();
        const isVariable = Boolean(font.tables?.fvar?.axes?.length);

        let arabicHits = 0;
        for (const cp of [0x0627, 0x0628, 0x062A, 0x062C, 0x062D, 0x0633, 0x0639, 0x0641, 0x0645, 0x064A]) {
            if (font.charToGlyphIndex(String.fromCodePoint(cp)) > 0) arabicHits++;
        }
        const supportsArabic = arabicHits >= 6;
        return { family, foundry, isVariable, supportsArabic, filePath };
    } catch {
        return null;
    }
}

async function ingestLocalFolder({ incomingDir, snapshotDir, builderDir, passwords = DEFAULT_PASSWORDS } = {}) {
    ensureDir(incomingDir);
    ensureDir(path.join(snapshotDir, "archives"));
    ensureDir(path.join(builderDir, "raw_cache", "ingested_posters"));

    const state = loadBuilderState(snapshotDir);
    if (!state.ingestedFiles) state.ingestedFiles = {};

    const manifestOutPath = path.join(builderDir, "raw_cache", "local_ingested.json");
    let existingEntries = [];
    if (fs.existsSync(manifestOutPath)) {
        try {
            existingEntries = JSON.parse(fs.readFileSync(manifestOutPath, "utf8")) || [];
        } catch {}
    }
    const byCanonical = new Map(existingEntries.map((e) => [e.canonicalId, e]));

    const scan = walkDir(incomingDir);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "khototi-ingest-"));
    let archivesProcessed = 0;
    let archivesFailed = 0;
    let newFontsPackaged = 0;

    try {
        const workGroups = [];

        // 1. Loose font files already unpacked inside incomingDir
        if (scan.fonts.length > 0) {
            workGroups.push({ fonts: scan.fonts, images: scan.images, tag: "loose" });
        }

        // 2. Archives (.zip / .rar / .7z) — unpack incrementally
        for (const arcPath of scan.archives) {
            const st = fs.statSync(arcPath);
            const sig = `${arcPath}::${st.size}::${Math.round(st.mtimeMs)}`;
            if (state.ingestedFiles[sig]) continue;

            const subTmp = path.join(tmpRoot, `arc_${archivesProcessed}`);
            ensureDir(subTmp);
            const ok = await extractArchiveAuto(arcPath, subTmp, passwords);
            if (!ok) {
                console.warn(`[ingest] Could not extract (wrong password or corrupt): ${path.basename(arcPath)}`);
                archivesFailed++;
                continue;
            }
            const inner = walkDir(subTmp);
            // Also extract 1 level of nested archives if present
            for (const nestedArc of inner.archives) {
                const nestedDir = path.join(subTmp, "_nested");
                ensureDir(nestedDir);
                if (await extractArchiveAuto(nestedArc, nestedDir, passwords)) {
                    const nWalk = walkDir(nestedDir);
                    inner.fonts.push(...nWalk.fonts);
                    inner.images.push(...nWalk.images);
                }
            }

            if (inner.fonts.length > 0) {
                workGroups.push({ fonts: inner.fonts, images: inner.images, tag: path.basename(arcPath) });
            }
            state.ingestedFiles[sig] = { extractedFonts: inner.fonts.length, at: new Date().toISOString() };
            archivesProcessed++;
        }

        // Group fonts by canonicalId and build canonical <canonicalId>.zip
        const grouped = new Map();
        for (const grp of workGroups) {
            for (const fPath of grp.fonts) {
                const parsed = parseFontQuick(fPath);
                if (!parsed || !parsed.family) continue;
                const cid = normalizeCanonicalKey(parsed.family);
                if (!cid) continue;
                if (!grouped.has(cid)) {
                    grouped.set(cid, {
                        canonicalId: cid,
                        family: parsed.family,
                        foundry: parsed.foundry,
                        isVariable: parsed.isVariable,
                        supportsArabic: parsed.supportsArabic,
                        fontPaths: [],
                        imagePaths: new Set(grp.images),
                    });
                }
                const rec = grouped.get(cid);
                rec.fontPaths.push(fPath);
                if (!rec.foundry && parsed.foundry) rec.foundry = parsed.foundry;
                rec.isVariable = rec.isVariable || parsed.isVariable;
                rec.supportsArabic = rec.supportsArabic || parsed.supportsArabic;
            }
        }

        for (const rec of grouped.values()) {
            const zipRel = `archives/${rec.canonicalId}.zip`;
            const zipAbs = path.join(snapshotDir, zipRel);
            const zip = new AdmZip();
            const seenNames = new Set();
            for (const fp of rec.fontPaths) {
                const bn = path.basename(fp);
                if (!seenNames.has(bn.toLowerCase())) {
                    seenNames.add(bn.toLowerCase());
                    zip.addLocalFile(fp);
                }
            }
            writeFileAtomic(zipAbs, zip.toBuffer());

            const cachedPosters = [];
            let pIdx = 0;
            for (const imgP of rec.imagePaths) {
                if (pIdx >= 2) break;
                const ext = path.extname(imgP).toLowerCase() || ".jpg";
                const destImg = path.join(builderDir, "raw_cache", "ingested_posters", `${rec.canonicalId}_${pIdx}${ext}`);
                fs.copyFileSync(imgP, destImg);
                cachedPosters.push(destImg);
                pIdx++;
            }

            byCanonical.set(rec.canonicalId, {
                canonicalId: rec.canonicalId,
                family: rec.family,
                slug: slugifyFamilyKey(rec.family),
                foundry: rec.foundry || "",
                scripts: rec.supportsArabic ? ["Arabic", "Latin"] : ["Latin"],
                languages: rec.supportsArabic ? ["Arabic", "Latin"] : ["Latin"],
                categories: [],
                arabicStyles: [],
                stylesCount: rec.fontPaths.length,
                isVariable: rec.isVariable,
                posterUrls: cachedPosters,
                localArchive: zipRel,
                source: "local_ingested",
            });
            newFontsPackaged++;
        }

        writeFileAtomic(manifestOutPath, JSON.stringify(Array.from(byCanonical.values()), null, 2));
        writeFileAtomic(path.join(snapshotDir, "builder_state.json"), JSON.stringify(state));

        return {
            ok: true,
            incomingDir,
            archivesProcessed,
            archivesFailed,
            newFontsPackaged,
            totalLocalIngested: byCanonical.size,
        };
    } finally {
        try {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        } catch {}
    }
}

if (require.main === module) {
    const argv = process.argv.slice(2);
    const dirArg = argv.find((a) => a.startsWith("--dir="));
    const pwArg = argv.find((a) => a.startsWith("--passwords="));
    const builderDir = path.resolve(__dirname, "..");
    const incomingDir = dirArg ? path.resolve(dirArg.split("=")[1]) : path.join(builderDir, "incoming");
    const snapshotDir = path.resolve(builderDir, "..", "vault_snapshots");
    const passwords = pwArg
        ? ["", ...pwArg.split("=")[1].split(",").map((s) => s.trim()).filter(Boolean), "dafontfile.org"]
        : DEFAULT_PASSWORDS;

    ingestLocalFolder({ incomingDir, snapshotDir, builderDir, passwords })
        .then((res) => console.log("[ingest] DONE:", JSON.stringify(res, null, 2)))
        .catch((err) => {
            console.error("[ingest] ERR:", err);
            process.exit(1);
        });
}

module.exports = { ingestLocalFolder, extractArchiveAuto };
