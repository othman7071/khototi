#!/usr/bin/env node
/**
 * Streaming R2 Preparation Pipeline:
 *   1. Loads deduplicated canonical catalog (or rebuilds from adapters).
 *   2. Runs WebP thumbnail compression concurrently in the background.
 *   3. Runs a producer-consumer pipeline:
 *        - Downloader Pool: downloads unique deduplicated font archives (1 per canonicalId)
 *          to `--archives-dir` (default: E:\Othman\khototi_archives).
 *        - Processor Pool: immediately unpacks each newly downloaded archive using 7za.exe
 *          WHILE other archives continue downloading, inspects OpenType tables via Python fontTools,
 *          extracts up to 3 core .woff2 weights (Light, Regular, Bold) + full weightManifest[],
 *          saves to `vault_snapshots/previews/`, and updates `builder_state.json`.
 *   4. Writes updated `catalog_master.json.gz` + `manifest.json` ready for Cloudflare R2 upload.
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const path7za = require("7zip-bin").path7za;
const { ensureDir, writeFileAtomic } = require("./utils");
const { runAllAdapters } = require("./adapters");
const { deduplicateToCanonical } = require("./dedup");
const { buildPopularityAndPacks } = require("./popularity");
const { processThumbnails } = require("./thumbnails");
const { loadBuilderState, writeSnapshotArtifacts } = require("./snapshotWriter");

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
    const args = {
        archivesDir: "E:\\Othman\\khototi_archives",
        snapshotDir: path.resolve(__dirname, "..", "..", "vault_snapshots"),
        sources: new Set(["vk_topic", "dafontfile"]),
        limit: 0,
        thumbsLimit: 0,
        dlConc: 6,
        procConc: 4,
        includeVault: true,
        skipThumbs: argv.includes("--skip-thumbs"),
    };
    for (const a of argv) {
        if (a.startsWith("--archives-dir=")) args.archivesDir = path.resolve(a.split("=")[1]);
        else if (a.startsWith("--out=")) args.snapshotDir = path.resolve(a.split("=")[1]);
        else if (a.startsWith("--sources=")) args.sources = new Set(a.split("=")[1].split(",").map((s) => s.trim()).filter(Boolean));
        else if (a.startsWith("--limit=")) args.limit = Math.max(0, Number(a.split("=")[1] || 0));
        else if (a.startsWith("--thumbs-limit=")) args.thumbsLimit = Math.max(0, Number(a.split("=")[1] || 0));
        else if (a.startsWith("--dl-conc=")) args.dlConc = Math.max(1, Number(a.split("=")[1] || 6));
        else if (a.startsWith("--proc-conc=")) args.procConc = Math.max(1, Number(a.split("=")[1] || 4));
    }
    return args;
}

async function downloadArchiveToDisk(url, destPath, source) {
    ensureDir(path.dirname(destPath));
    const tmp = `${destPath}.part`;
    if (source === "dafontfile") {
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
        if (/text\/html/i.test(ct)) throw new Error("Received HTML instead of archive");
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(tmp, buf);
    }
    const st = fs.statSync(tmp);
    if (st.size < 256) {
        try { fs.unlinkSync(tmp); } catch {}
        throw new Error("Corrupt small file");
    }
    fs.renameSync(tmp, destPath);
    return st.size;
}

async function unpackAndExtractPreview({ fam, archivePath, passwordHint, archivesDir, previewsDir }) {
    const tmpDir = path.join(archivesDir, "_tmp", fam.canonicalId);
    const scriptPath = path.join(__dirname, "inspect_and_subset.py");
    try {
        ensureDir(tmpDir);
        const ext = path.extname(archivePath).toLowerCase();
        if (ext === ".ttf" || ext === ".otf") {
            fs.copyFileSync(archivePath, path.join(tmpDir, path.basename(archivePath)));
        } else {
            const args = ["x", archivePath, `-o${tmpDir}`, "-y"];
            args.push(passwordHint ? `-p${passwordHint}` : "-p");
            await execFileAsync(path7za, args, { maxBuffer: 5 * 1024 * 1024, timeout: 45000 });
        }

        const { stdout } = await execFileAsync(
            "python",
            [scriptPath, tmpDir, previewsDir, fam.canonicalId],
            { maxBuffer: 10 * 1024 * 1024, timeout: 60000 }
        );
        return JSON.parse(stdout.trim());
    } finally {
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {}
    }
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const builderDir = path.resolve(__dirname, "..");
    const previewsDir = path.join(opts.snapshotDir, "previews");
    const thumbsDir = path.join(opts.snapshotDir, "thumbs");
    ensureDir(opts.archivesDir);
    ensureDir(previewsDir);
    ensureDir(thumbsDir);

    const t0 = Date.now();
    console.log("[pipeline] 1/3 Collecting & deduplicating all sources...");
    const { rawEntries, signals, statsBySource } = await runAllAdapters({
        builderDir,
        includeLocalVault: opts.includeVault,
    });
    const canonicalFonts = deduplicateToCanonical(rawEntries);
    const popularityAndPacks = buildPopularityAndPacks({ canonicalFonts, signals, builderDir });
    const builderState = loadBuilderState(opts.snapshotDir);

    console.log(
        `[pipeline]     Canonical unique fonts: ${canonicalFonts.length.toLocaleString()} (dups merged: ${(
            rawEntries.length - canonicalFonts.length
        ).toLocaleString()})`
    );

    // 2. Build deduplicated download + preview work queue (strictly 1 item per unique canonicalId)
    const tasks = [];
    for (const fam of canonicalFonts) {
        // Pick highest-priority direct archive mirror matching opts.sources
        const mirror = (fam.mirrors || []).find(
            (m) => opts.sources.has(m.source) && m.downloadType === "direct_archive" && m.url
        );
        if (!mirror) continue;
        const alreadyPv = builderState.previews?.[fam.canonicalId];
        if (alreadyPv && alreadyPv.done) continue;
        tasks.push({ fam, mirror });
    }
    const workList = opts.limit > 0 ? tasks.slice(0, opts.limit) : tasks;
    console.log(
        `[pipeline] 2/3 Streaming downloads & parallel preview processing: ${workList.length.toLocaleString()} unique packs (out of ${tasks.length.toLocaleString()} eligible) -> ${opts.archivesDir}`
    );

    // Start WebP thumbnail compression concurrently alongside archive downloads + processing!
    const thumbPromise = processThumbnails({
        canonicalFonts,
        thumbsDir,
        builderState,
        thumbsLimit: opts.thumbsLimit,
        skipDownload: opts.skipThumbs,
    }).then((st) => {
        console.log("[pipeline]     WebP thumbnails completed:", st);
        return st;
    });

    // Producer-Consumer Queue between Download Workers -> Preview Processor Workers
    const processQueue = [];
    let downloadsFinished = false;
    const waiters = [];
    const pushToProcessQueue = (job) => {
        processQueue.push(job);
        const w = waiters.shift();
        if (w) w();
    };
    const popFromProcessQueue = async () => {
        while (processQueue.length === 0) {
            if (downloadsFinished) return null;
            await new Promise((res) => waiters.push(res));
        }
        return processQueue.shift();
    };

    const metrics = {
        dlOk: 0,
        dlSkippedExisting: 0,
        dlFailed: 0,
        dlMB: 0,
        procOk: 0,
        procFailed: 0,
        woff2Created: 0,
    };

    let dlCursor = 0;
    const dlWorkers = Array.from({ length: opts.dlConc }, async () => {
        while (dlCursor < workList.length) {
            const { fam, mirror } = workList[dlCursor++];
            const rawExt = path.extname(mirror.url.split("?")[0]) || ".zip";
            const ext = /\.(zip|rar|7z|otf|ttf|woff2?)$/i.test(rawExt) ? rawExt.toLowerCase() : ".zip";
            const archivePath = path.join(opts.archivesDir, mirror.source, `${fam.canonicalId}${ext}`);
            try {
                if (fs.existsSync(archivePath) && fs.statSync(archivePath).size > 256) {
                    metrics.dlSkippedExisting++;
                } else {
                    const bytes = await downloadArchiveToDisk(mirror.url, archivePath, mirror.source);
                    metrics.dlOk++;
                    metrics.dlMB += bytes / 1048576;
                }
                pushToProcessQueue({ fam, mirror, archivePath });
            } catch {
                metrics.dlFailed++;
            }
        }
    });

    let lastCheckpointCount = 0;
    const stateSaveLock = { busy: false };
    const maybeCheckpoint = () => {
        if (stateSaveLock.busy) return;
        if (metrics.procOk + metrics.procFailed - lastCheckpointCount < 50) return;
        lastCheckpointCount = metrics.procOk + metrics.procFailed;
        stateSaveLock.busy = true;
        try {
            builderState.updatedAt = new Date().toISOString();
            writeFileAtomic(path.join(opts.snapshotDir, "builder_state.json"), JSON.stringify(builderState));
            const pct = workList.length ? Math.round(((metrics.dlOk + metrics.dlSkippedExisting + metrics.dlFailed) / workList.length) * 100) : 100;
            console.log(
                `[pipeline]     progress ${pct}% | dl=${metrics.dlOk} (skip=${metrics.dlSkippedExisting}, fail=${metrics.dlFailed}, ${metrics.dlMB.toFixed(1)} MB) | processed=${metrics.procOk} (woff2=${metrics.woff2Created}, fail=${metrics.procFailed})`
            );
        } finally {
            stateSaveLock.busy = false;
        }
    };

    const procWorkers = Array.from({ length: opts.procConc }, async () => {
        while (true) {
            const job = await popFromProcessQueue();
            if (!job) break;
            const { fam, mirror, archivePath } = job;
            try {
                const res = await unpackAndExtractPreview({
                    fam,
                    archivePath,
                    passwordHint: mirror.passwordHint,
                    archivesDir: opts.archivesDir,
                    previewsDir,
                });
                if (res && res.ok) {
                    builderState.previews[fam.canonicalId] = {
                        done: true,
                        stylesCount: res.stylesCount,
                        isVariable: res.isVariable,
                        supportsArabic: res.supportsArabic,
                        weightManifest: res.weightManifest,
                    };
                    metrics.procOk++;
                    metrics.woff2Created += Number(res.previewsGenerated || 0);
                } else {
                    builderState.previews[fam.canonicalId] = { done: true, failed: true };
                    metrics.procFailed++;
                }
            } catch {
                metrics.procFailed++;
            }
            maybeCheckpoint();
        }
    });

    await Promise.all(dlWorkers);
    downloadsFinished = true;
    while (waiters.length > 0) {
        const w = waiters.shift();
        if (w) w();
    }
    await Promise.all(procWorkers);

    const thumbStats = await thumbPromise;

    console.log("[pipeline] 3/3 Writing final R2-ready snapshot artifacts...");
    const manifest = writeSnapshotArtifacts({
        snapshotDir: opts.snapshotDir,
        canonicalFonts,
        popularityAndPacks,
        builderState,
        statsBySource,
        thumbStats,
    });

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[pipeline] DONE in ${elapsed}s`, { metrics, manifestCounts: manifest.counts });
}

main().catch((err) => {
    console.error("[pipeline] FATAL:", err);
    process.exit(1);
});
