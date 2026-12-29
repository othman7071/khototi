const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const AdmZip = require("adm-zip");
const { createExtractorFromData } = require("node-unrar-js");

const SEVEN_ZIP_CANDIDATES = [
    "C:\\Program Files\\7-Zip\\7z.exe",
    "C:\\Program Files (x86)\\7-Zip\\7z.exe",
];
const FONT_EXTS = new Set([".ttf", ".otf"]);
const ARCHIVE_EXTS = new Set([".zip", ".rar", ".7z"]);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

function find7ZipPath() {
    for (const candidate of SEVEN_ZIP_CANDIDATES) {
        if (fs.existsSync(candidate)) return candidate;
    }
    return null;
}

function extractWithTar(archivePath, destDir) {
    return new Promise((resolve, reject) => {
        fs.mkdirSync(destDir, { recursive: true });
        execFile(
            "tar",
            ["-xf", archivePath, "-C", destDir],
            { windowsHide: true, timeout: 300000, maxBuffer: 20 * 1024 * 1024 },
            (err, _stdout, stderr) => {
                if (err) return reject(new Error(stderr || err.message));
                resolve();
            }
        );
    });
}

function walkExtractedFiles(dir, results = { fonts: [], archives: [], images: [] }) {
    if (!fs.existsSync(dir)) return results;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walkExtractedFiles(full, results);
        } else {
            const ext = path.extname(entry.name).toLowerCase();
            if (FONT_EXTS.has(ext)) {
                results.fonts.push(full);
            } else if (ARCHIVE_EXTS.has(ext)) {
                results.archives.push(full);
            } else if (IMAGE_EXTS.has(ext) && !/\.pdf_thumb|favicon/i.test(entry.name)) {
                try {
                    if (fs.statSync(full).size >= 4000) results.images.push(full);
                } catch {}
            }
        }
    }
    return results;
}

function walkFontFiles(dir, results = []) {
    return walkExtractedFiles(dir, { fonts: results, archives: [], images: [] }).fonts;
}

function extractWith7Zip(archivePath, destDir, password = null) {
    return new Promise((resolve, reject) => {
        const sevenZipPath = find7ZipPath();
        if (!sevenZipPath) {
            return reject(new Error("7-Zip not installed"));
        }
        const args = ["x", archivePath, `-o${destDir}`, "-y"];
        if (password) {
            args.push(`-p${String(password)}`);
        } else {
            args.push("-p");
        }
        execFile(
            sevenZipPath,
            args,
            { windowsHide: true, timeout: 300000, maxBuffer: 20 * 1024 * 1024 },
            (err, _stdout, stderr) => {
                if (err) return reject(new Error(stderr || err.message));
                resolve();
            }
        );
    });
}

async function extractRarNative(archivePath, destDir, password = null) {
    const buf = fs.readFileSync(archivePath);
    const data = Uint8Array.from(buf).buffer;
    const opts = password ? { data, password: String(password) } : { data };
    const extractor = await createExtractorFromData(opts);
    const extracted = extractor.extract();
    for (const file of extracted.files) {
        if (file.fileHeader.flags.directory) continue;
        const safeRel = file.fileHeader.name.replace(/^[/\\]+/, "").replace(/\.\./g, "_");
        const outPath = path.join(destDir, safeRel);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        if (file.extraction) {
            fs.writeFileSync(outPath, Buffer.from(file.extraction));
        }
    }
}

async function extractSingleArchive(sourcePath, destDir, opts = {}) {
    const stat = fs.statSync(sourcePath);
    if (!stat || stat.size === 0) {
        return; // Skip empty 0-byte placeholder files cleanly
    }

    const password = opts && opts.password ? String(opts.password) : null;
    const ext = path.extname(sourcePath).toLowerCase();
    const has7Zip = Boolean(find7ZipPath());
    const isLarge = stat.size > 15 * 1024 * 1024;

    if (ext === ".rar" || ext === ".7z") {
        // Prefer 7-Zip for .rar/.7z (handles RAR5, passwords, and 300MB+ archives without WASM RAM limits)
        if (has7Zip) {
            try {
                await extractWith7Zip(sourcePath, destDir, password);
                return;
            } catch {}
        }
        if (ext === ".rar") {
            try {
                await extractRarNative(sourcePath, destDir, password);
                return;
            } catch (rarErr) {
                if (!password) {
                    try {
                        await extractWithTar(sourcePath, destDir);
                        return;
                    } catch {}
                }
                throw rarErr;
            }
        }
        if (!password) {
            try {
                await extractWithTar(sourcePath, destDir);
                return;
            } catch {}
        }
        throw new Error(`Could not extract ${path.basename(sourcePath)}`);
    }

    if (ext === ".zip") {
        if ((isLarge || password) && has7Zip) {
            try {
                await extractWith7Zip(sourcePath, destDir, password);
                return;
            } catch {}
        }
        try {
            const zip = new AdmZip(sourcePath);
            if (password) {
                for (const entry of zip.getEntries()) {
                    if (entry.isDirectory) continue;
                    const safeRel = entry.entryName.replace(/^[/\\]+/, "").replace(/\.\./g, "_");
                    const outPath = path.join(destDir, safeRel);
                    fs.mkdirSync(path.dirname(outPath), { recursive: true });
                    try {
                        const data = entry.getData(password);
                        fs.writeFileSync(outPath, data);
                    } catch {
                        fs.writeFileSync(outPath, entry.getData());
                    }
                }
            } else {
                zip.extractAllTo(destDir, true);
            }
        } catch (zipErr) {
            if (has7Zip) {
                await extractWith7Zip(sourcePath, destDir, password);
            } else if (!password) {
                try {
                    await extractWithTar(sourcePath, destDir);
                } catch {
                    throw zipErr;
                }
            } else {
                throw zipErr;
            }
        }
    }
}

/**
 * Extracts a .zip, .rar, .7z (including nested archives up to depth 2)
 * and returns both extracted font files AND showcase images contained in the archive.
 */
async function extractFontArchiveWithMedia(sourcePath, tempExtractDir, depth = 0, opts = {}) {
    fs.mkdirSync(tempExtractDir, { recursive: true });
    if (!fs.existsSync(sourcePath)) return { fonts: [], images: [] };
    const stat = fs.statSync(sourcePath);
    if (stat.size === 0) return { fonts: [], images: [] };

    const ext = path.extname(sourcePath).toLowerCase();
    if (FONT_EXTS.has(ext)) {
        const dest = path.join(tempExtractDir, path.basename(sourcePath));
        fs.copyFileSync(sourcePath, dest);
        return { fonts: [dest], images: [] };
    }

    if (!ARCHIVE_EXTS.has(ext)) {
        throw new Error(`Unsupported file format: ${ext}`);
    }

    await extractSingleArchive(sourcePath, tempExtractDir, opts);
    const found = walkExtractedFiles(tempExtractDir);

    if (depth < 2 && found.archives.length > 0) {
        for (let i = 0; i < found.archives.length; i++) {
            const nestedArch = found.archives[i];
            const nestedDir = path.join(tempExtractDir, `_nested_${depth}_${i}`);
            try {
                const nested = await extractFontArchiveWithMedia(nestedArch, nestedDir, depth + 1, opts);
                found.fonts.push(...nested.fonts);
                found.images.push(...nested.images);
            } catch {}
        }
    }

    return { fonts: found.fonts, images: found.images };
}

async function extractFontArchive(sourcePath, tempExtractDir, depth = 0, opts = {}) {
    const res = await extractFontArchiveWithMedia(sourcePath, tempExtractDir, depth, opts);
    return res.fonts;
}

module.exports = {
    FONT_EXTS,
    ARCHIVE_EXTS,
    walkFontFiles,
    extractFontArchive,
    extractFontArchiveWithMedia,
};
