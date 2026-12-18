#!/usr/bin/env node
/**
 * Resumable bulk binary font archive downloader for direct_archive mirrors
 * (e.g., DafontFile, VK Topic, Google Fonts, Fontsource, Fontshare, FontSquirrel).
 *
 * Usage:
 *   node src/download_archives.js --source=dafontfile --limit=50
 *   node src/download_archives.js --source=vk_topic --limit=50
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { ensureDir, runWithConcurrency } = require("./utils");

const execFileAsync = promisify(execFile);

async function downloadFile(url, destPath, source) {
    ensureDir(path.dirname(destPath));
    const tmp = `${destPath}.part`;
    if (source === "dafontfile") {
        // Use curl.exe Schannel TLS so Cloudflare passes cleanly
        await execFileAsync(
            "curl.exe",
            ["-sSL", "-f", "-m", "60", "-A", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "-o", tmp, url],
            { maxBuffer: 5 * 1024 * 1024 }
        );
    } else {
        const res = await fetch(url, {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
            redirect: "follow",
            signal: AbortSignal.timeout(60000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ct = res.headers.get("content-type") || "";
        if (/text\/html/i.test(ct)) throw new Error("Received HTML instead of archive binary");
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(tmp, buf);
    }
    const st = fs.statSync(tmp);
    if (st.size < 256) {
        fs.unlinkSync(tmp);
        throw new Error("Empty or corrupt archive");
    }
    fs.renameSync(tmp, destPath);
    return st.size;
}

async function runArchiveDownloads({ source = "dafontfile", limit = 50, outRoot = null } = {}) {
    const snapFile = path.resolve(__dirname, "..", "..", "vault_snapshots", "catalog_master.json.gz");
    if (!fs.existsSync(snapFile)) {
        throw new Error("Build snapshot first with `npm run build`.");
    }
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(snapFile)));
    const destDir = outRoot || path.resolve(__dirname, "..", "raw_cache", "archives", source);
    ensureDir(destDir);

    const targets = [];
    for (const fam of cat.fonts || []) {
        const m = (fam.mirrors || []).find((x) => x.source === source && x.downloadType === "direct_archive" && x.url);
        if (m) targets.push({ fam, mirror: m });
    }

    const slice = limit > 0 ? targets.slice(0, limit) : targets;
    console.log(`[archives] source=${source} available=${targets.length}, downloading=${slice.length} -> ${destDir}`);

    let ok = 0;
    let skipped = 0;
    let failed = 0;
    let totalBytes = 0;

    await runWithConcurrency(slice, 5, async ({ fam, mirror }) => {
        const rawExt = path.extname(mirror.url.split("?")[0]) || ".zip";
        const ext = /\.(zip|rar|7z|otf|ttf|woff2?)$/i.test(rawExt) ? rawExt.toLowerCase() : ".zip";
        const safeName = `${fam.canonicalId}${ext}`;
        const outPath = path.join(destDir, safeName);
        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 256) {
            skipped++;
            return;
        }
        try {
            const bytes = await downloadFile(mirror.url, outPath, source);
            totalBytes += bytes;
            ok++;
        } catch {
            failed++;
        }
    });

    return { source, destDir, downloaded: ok, skippedExisting: skipped, failed, mbDownloaded: Number((totalBytes / 1048576).toFixed(2)) };
}

if (require.main === module) {
    const srcArg = process.argv.find((a) => a.startsWith("--source="));
    const limArg = process.argv.find((a) => a.startsWith("--limit="));
    const outArg = process.argv.find((a) => a.startsWith("--out="));
    runArchiveDownloads({
        source: srcArg ? srcArg.split("=")[1] : "dafontfile",
        limit: limArg ? Number(limArg.split("=")[1]) : 50,
        outRoot: outArg ? path.resolve(outArg.split("=")[1]) : null,
    })
        .then((r) => console.log("ARCHIVES_OK", r))
        .catch((e) => {
            console.error("ARCHIVES_ERR", e.message);
            process.exit(1);
        });
}

module.exports = { runArchiveDownloads };
