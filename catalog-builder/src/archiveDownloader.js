#!/usr/bin/env node
/**
 * Downloads direct font archives locally into vault_snapshots/archives/<canonicalId>.zip
 * so fonts can be packaged and hosted in Cloudflare R2 (private or public open bucket).
 *
 * Usage:
 *   node src/archiveDownloader.js --sources=open --limit=200
 *   node src/archiveDownloader.js --sources=all-direct --limit=500
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const AdmZip = require("adm-zip");
const {
    USER_AGENT,
    ensureDir,
    writeFileAtomic,
    runWithConcurrency,
} = require("./utils");
const { loadBuilderState } = require("./snapshotWriter");

const OPEN_SOURCES = new Set(["fontshare", "fontsquirrel", "google_fonts", "fontsource"]);

async function fetchBufferChecked(url, timeoutMs = 20000) {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if ([401, 403, 429, 503].includes(res.status)) {
        const err = new Error(`HTTP ${res.status} rate/security limit`);
        err.isRateLimit = true;
        throw err;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    return { buf, contentType: res.headers.get("content-type") || "" };
}

async function downloadGoogleFamilyZip(familyName) {
    const url = `https://fonts.google.com/download/list?family=${encodeURIComponent(familyName)}`;
    const { buf } = await fetchBufferChecked(url, 20000);
    const json = JSON.parse(buf.toString("utf8").replace(/^\)\]\}'\s*/, ""));
    const refs = Array.isArray(json?.manifest?.fileRefs) ? json.manifest.fileRefs : [];
    const fontRefs = refs.filter((r) => r?.url && /\.(ttf|otf)$/i.test(r.filename || ""));
    if (!fontRefs.length) return null;

    const zip = new AdmZip();
    for (const ref of fontRefs) {
        const fRes = await fetchBufferChecked(ref.url, 20000);
        const entryName = (ref.filename || path.basename(ref.url)).replace(/^static[/\\]/i, "");
        zip.addFile(entryName, fRes.buf);
    }
    return zip.toBuffer();
}

async function downloadFontsourceZip(fontsourceUrl) {
    const slugMatch = String(fontsourceUrl || "").match(/\/fonts\/([^/]+)\/download/i);
    if (!slugMatch) return null;
    const { buf } = await fetchBufferChecked(`https://api.fontsource.org/v1/fonts/${slugMatch[1]}`, 20000);
    const detail = JSON.parse(buf.toString("utf8"));
    const variants = detail?.variants || {};
    const defSubset = detail?.defSubset || "latin";

    const zip = new AdmZip();
    let filesAdded = 0;
    for (const [weight, stylesObj] of Object.entries(variants)) {
        for (const [styleName, subsetsObj] of Object.entries(stylesObj || {})) {
            const picked = subsetsObj?.[defSubset] || Object.values(subsetsObj || {})[0];
            const dlUrl = picked?.url?.ttf || picked?.url?.woff2;
            if (!dlUrl) continue;
            const ext = picked?.url?.ttf ? "ttf" : "woff2";
            const fileBuf = (await fetchBufferChecked(dlUrl, 20000)).buf;
            zip.addFile(`${detail.id}-${weight}-${styleName}.${ext}`, fileBuf);
            filesAdded++;
        }
    }
    return filesAdded > 0 ? zip.toBuffer() : null;
}

async function downloadMirrorToArchive(fam, mirror) {
    if (mirror.source === "google_fonts") {
        return await downloadGoogleFamilyZip(fam.family);
    }
    if (mirror.source === "fontsource") {
        return await downloadFontsourceZip(mirror.url);
    }
    const { buf, contentType } = await fetchBufferChecked(mirror.url, 25000);
    const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;
    const isRar = buf.length >= 4 && buf.slice(0, 4).toString("ascii") === "Rar!";
    if (isZip || isRar) return buf;
    if (/ttf|otf|sfnt/i.test(path.extname(mirror.url)) || /font\//i.test(contentType)) {
        const zip = new AdmZip();
        zip.addFile(`${fam.canonicalId}.ttf`, buf);
        return zip.toBuffer();
    }
    return null;
}

async function downloadFontArchives({ snapshotDir, sourcesMode = "open", limit = 0 } = {}) {
    const masterPath = path.join(snapshotDir, "catalog_master.json.gz");
    if (!fs.existsSync(masterPath)) {
        throw new Error(`Missing ${masterPath}. Run "npm run build" first.`);
    }

    const master = JSON.parse(zlib.gunzipSync(fs.readFileSync(masterPath)));
    const archivesDir = path.join(snapshotDir, "archives");
    ensureDir(archivesDir);
    const state = loadBuilderState(snapshotDir);
    if (!state.downloadedArchives) state.downloadedArchives = {};

    const candidates = (master.fonts || [])
        .filter((f) => {
            const zipPath = path.join(archivesDir, `${f.canonicalId}.zip`);
            if (fs.existsSync(zipPath)) return false;
            if (state.downloadedArchives[f.canonicalId]?.status === "ok") return false;
            return (f.mirrors || []).some((m) =>
                m.downloadType === "direct_archive" &&
                (sourcesMode === "all-direct" || OPEN_SOURCES.has(m.source))
            );
        })
        .sort((a, b) => (b.popularity?.score || 0) - (a.popularity?.score || 0));

    const queue = limit > 0 ? candidates.slice(0, limit) : candidates;
    const stats = { queued: queue.length, downloaded: 0, failed: 0, rateLimited: 0 };

    await runWithConcurrency(queue, 4, async (fam) => {
        const eligibleMirrors = (fam.mirrors || []).filter(
            (m) => m.downloadType === "direct_archive" && (sourcesMode === "all-direct" || OPEN_SOURCES.has(m.source))
        );
        for (const m of eligibleMirrors) {
            try {
                const archiveBuf = await downloadMirrorToArchive(fam, m);
                if (!archiveBuf) continue;
                const isRar = archiveBuf.slice(0, 4).toString("ascii") === "Rar!";
                const ext = isRar ? "rar" : "zip";
                const rel = `archives/${fam.canonicalId}.${ext}`;
                writeFileAtomic(path.join(snapshotDir, rel), archiveBuf);
                state.downloadedArchives[fam.canonicalId] = {
                    status: "ok",
                    file: rel,
                    source: m.source,
                    bytes: archiveBuf.length,
                };
                stats.downloaded++;
                if (stats.downloaded % 25 === 0) {
                    console.log(`[download-fonts] Saved ${stats.downloaded}/${queue.length}...`);
                }
                return;
            } catch (err) {
                if (err.isRateLimit) {
                    stats.rateLimited++;
                }
            }
        }
        stats.failed++;
    });

    writeFileAtomic(path.join(snapshotDir, "builder_state.json"), JSON.stringify(state));
    return stats;
}

if (require.main === module) {
    const argv = process.argv.slice(2);
    const srcArg = argv.find((a) => a.startsWith("--sources="));
    const limArg = argv.find((a) => a.startsWith("--limit="));
    const snapshotDir = path.resolve(__dirname, "..", "..", "vault_snapshots");
    const sourcesMode = srcArg ? srcArg.split("=")[1] : "open";
    const limit = limArg ? Math.max(0, Number(limArg.split("=")[1] || 0)) : 50;

    downloadFontArchives({ snapshotDir, sourcesMode, limit })
        .then((stats) => console.log("[download-fonts] DONE:", stats))
        .catch((err) => {
            console.error("[download-fonts] ERR:", err.message);
            process.exit(1);
        });
}

module.exports = { downloadFontArchives };
