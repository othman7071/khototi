#!/usr/bin/env node
/**
 * Streaming R2 Preparation Pipeline:
 *   1. Loads deduplicated canonical catalog (collapsing duplicate VK / cross-site fonts).
 *   2. Runs WebP thumbnail compression concurrently in the background with checkpoints.
 *   3. Runs a producer-consumer pipeline:
 *        - Downloader Pool: downloads unique deduplicated font archives (1 per canonicalId)
 *          to `--archives-dir` (default: E:\Othman\khototi_archives).
 *        - Persistent Python Processor Pool: immediately unpacks each newly downloaded archive
 *          with 7za.exe WHILE other downloads stream, inspects OpenType tables via persistent
 *          `python inspect_and_subset.py --worker`, extracts up to 3 core .woff2 weights
 *          (Light, Regular, Bold) + full weightManifest[], writes to `vault_snapshots/previews/`,
 *          and checkpoints `builder_state.json`.
 *   4. Writes updated `catalog_master.json.gz`, `popularity_and_packs.json.gz`,
 *      `foundry_db.json.gz`, and `manifest.json` ready for Cloudflare R2 upload.
 */
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { execFile, spawn } = require("child_process");
const { promisify } = require("util");
const path7za = require("7zip-bin").path7za;
const FULL_7Z = "C:\\Program Files\\7-Zip\\7z.exe";
const EXTRACTOR_BIN = fs.existsSync(FULL_7Z) ? FULL_7Z : path7za;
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
        dlConc: 8,
        procConc: 4,
        includeVault: true,
        skipThumbs: argv.includes("--skip-thumbs"),
        onlyThumbs: argv.includes("--only-thumbs"),
        thumbHosts: "all",
        thumbConc: 10,
        stateFile: null,
        noSnapshotWrite: argv.includes("--no-snapshot-write"),
    };
    for (const a of argv) {
        if (a.startsWith("--archives-dir=")) args.archivesDir = path.resolve(a.split("=")[1]);
        else if (a.startsWith("--out=")) args.snapshotDir = path.resolve(a.split("=")[1]);
        else if (a.startsWith("--sources=")) args.sources = new Set(a.split("=")[1].split(",").map((s) => s.trim()).filter(Boolean));
        else if (a.startsWith("--limit=")) args.limit = Math.max(0, Number(a.split("=")[1] || 0));
        else if (a.startsWith("--thumbs-limit=")) args.thumbsLimit = Math.max(0, Number(a.split("=")[1] || 0));
        else if (a.startsWith("--dl-conc=")) args.dlConc = Math.max(1, Number(a.split("=")[1] || 8));
        else if (a.startsWith("--proc-conc=")) args.procConc = Math.max(1, Number(a.split("=")[1] || 4));
        else if (a.startsWith("--thumb-hosts=")) args.thumbHosts = a.split("=")[1] || "all";
        else if (a.startsWith("--thumb-conc=")) args.thumbConc = Math.max(1, Number(a.split("=")[1] || 10));
        else if (a.startsWith("--state-file=")) args.stateFile = path.resolve(a.split("=")[1]);
    }
    return args;
}

async function downloadArchiveToDisk(url, destPath, source) {
    ensureDir(path.dirname(destPath));
    const tmp = `${destPath}.part`;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            if (source === "dafontfile") {
                await execFileAsync(
                    "curl.exe",
                    ["-sSL", "-f", "-m", "30", "-A", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "-o", tmp, url],
                    { maxBuffer: 5 * 1024 * 1024 }
                );
            } else {
                const res = await fetch(url, {
                    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
                    redirect: "follow",
                    signal: AbortSignal.timeout(16000),
                });
                if (!res.ok) {
                    const err = new Error(`HTTP ${res.status}`);
                    err.status = res.status;
                    throw err;
                }
                const ct = res.headers.get("content-type") || "";
                if (/text\/html/i.test(ct)) {
                    const err = new Error("Received HTML instead of archive");
                    err.permanent = true;
                    throw err;
                }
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
        } catch (err) {
            try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
            if (err.status === 404 || err.status === 410 || err.permanent) throw err;
            if (attempt === 1) throw err;
            const backoff = err.status === 429 || err.status === 504 || err.status === 502 ? 2200 : 700;
            await new Promise((r) => setTimeout(r, backoff));
        }
    }
}

class PythonSubsetWorker {
    constructor(scriptPath) {
        this.scriptPath = scriptPath;
        this.child = null;
        this.pendingResolve = null;
        this.pendingReject = null;
        this._spawn();
    }

    _spawn() {
        this.child = spawn("python", [this.scriptPath, "--worker"], {
            stdio: ["pipe", "pipe", "ignore"],
        });
        const rl = readline.createInterface({ input: this.child.stdout });
        rl.on("line", (line) => {
            if (!this.pendingResolve) return;
            const resFn = this.pendingResolve;
            this.pendingResolve = null;
            this.pendingReject = null;
            try {
                resFn(JSON.parse(line));
            } catch (e) {
                resFn({ ok: false, error: e.message });
            }
        });
        this.child.on("exit", () => {
            if (this.pendingReject) {
                const rej = this.pendingReject;
                this.pendingResolve = null;
                this.pendingReject = null;
                rej(new Error("Python worker exited"));
            }
            this.child = null;
        });
    }

    runJob(unpackedDir, outDir, canonicalId) {
        if (!this.child) this._spawn();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (this.pendingReject) {
                    this.pendingResolve = null;
                    this.pendingReject = null;
                    try { this.child?.kill(); } catch {}
                    this.child = null;
                    reject(new Error("Python worker timeout"));
                }
            }, 60000);

            this.pendingResolve = (val) => {
                clearTimeout(timer);
                resolve(val);
            };
            this.pendingReject = (err) => {
                clearTimeout(timer);
                reject(err);
            };
            this.child.stdin.write(JSON.stringify({ unpackedDir, outDir, canonicalId }) + "\n");
        });
    }

    close() {
        try { this.child?.stdin?.end(); } catch {}
        try { this.child?.kill(); } catch {}
    }
}

async function unpackAndExtractPreview({ fam, archivePath, passwordHint, archivesDir, previewsDir, pyWorker }) {
    const tmpDir = path.join(archivesDir, "_tmp", fam.canonicalId);
    try {
        ensureDir(tmpDir);
        // Inspect magic bytes so raw .ttf/.otf files saved with .zip extension are handled directly
        const fd = fs.openSync(archivePath, "r");
        const hdr = Buffer.alloc(4);
        fs.readSync(fd, hdr, 0, 4, 0);
        fs.closeSync(fd);
        const hHex = hdr.toString("hex");
        const isRawOtf = hHex === "4f54544f"; // OTTO
        const isRawTtf = hHex === "00010000" || hHex === "74727565"; // TTF / true

        const ext = path.extname(archivePath).toLowerCase();
        if (ext === ".ttf" || ext === ".otf" || isRawOtf || isRawTtf) {
            const targetExt = isRawOtf ? ".otf" : isRawTtf ? ".ttf" : ext;
            fs.copyFileSync(archivePath, path.join(tmpDir, `${fam.canonicalId}${targetExt}`));
        } else {
            const args = ["x", archivePath, `-o${tmpDir}`, "-y"];
            args.push(passwordHint ? `-p${passwordHint}` : "-p");
            await execFileAsync(EXTRACTOR_BIN, args, { maxBuffer: 5 * 1024 * 1024, timeout: 45000 });
        }
        return await pyWorker.runJob(tmpDir, previewsDir, fam.canonicalId);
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
    const deltaState = { posters: {}, pHashToFile: {}, previews: {} };
    const trackDeltaMode = Boolean(opts.stateFile);

    // Load prior delta if restarting same shard
    if (trackDeltaMode && fs.existsSync(opts.stateFile)) {
        try {
            const prevDelta = JSON.parse(fs.readFileSync(opts.stateFile, "utf8"));
            Object.assign(builderState.posters, prevDelta.posters || {});
            Object.assign(builderState.pHashToFile, prevDelta.pHashToFile || {});
            Object.assign(builderState.previews, prevDelta.previews || {});
            Object.assign(deltaState.posters, prevDelta.posters || {});
            Object.assign(deltaState.pHashToFile, prevDelta.pHashToFile || {});
            Object.assign(deltaState.previews, prevDelta.previews || {});
        } catch {}
    }

    console.log(
        `[pipeline:${Array.from(opts.sources).join("+") || opts.thumbHosts}] Canonical: ${canonicalFonts.length.toLocaleString()}`
    );

    // 2. Build deduplicated download + preview queue (unless --only-thumbs)
    // Put already-downloaded files on disk FIRST so they extract immediately, then fresh untried entries
    const tasks = [];
    if (!opts.onlyThumbs) {
        for (const fam of canonicalFonts) {
            const mirror = (fam.mirrors || []).find(
                (m) => opts.sources.has(m.source) && m.downloadType === "direct_archive" && m.url
            );
            if (!mirror) continue;
            const alreadyPv = builderState.previews?.[fam.canonicalId];
            if (alreadyPv && alreadyPv.done) continue;
            const rawExt = path.extname(mirror.url.split("?")[0]) || ".zip";
            const ext = /\.(zip|rar|7z|otf|ttf|woff2?)$/i.test(rawExt) ? rawExt.toLowerCase() : ".zip";
            const archivePath = path.join(opts.archivesDir, mirror.source, `${fam.canonicalId}${ext}`);
            const onDisk = fs.existsSync(archivePath) && fs.statSync(archivePath).size > 256;
            const prevDlFail = Number(alreadyPv?.dlFailCount || 0);
            if (prevDlFail >= 2 && !onDisk) continue;
            tasks.push({ fam, mirror, archivePath, onDisk, prevDlFail });
        }
        tasks.sort((a, b) => Number(b.onDisk) - Number(a.onDisk) || a.prevDlFail - b.prevDlFail);
    }
    const workList = opts.limit > 0 ? tasks.slice(0, opts.limit) : tasks;
    if (!opts.onlyThumbs) {
        const readyOnDisk = workList.filter((t) => t.onDisk).length;
        console.log(
            `[pipeline:${Array.from(opts.sources).join("+")}] Queued ${workList.length.toLocaleString()} unique packs (${readyOnDisk.toLocaleString()} already on disk, dl=${opts.dlConc}, proc=${opts.procConc})`
        );
    }

    let lastThumbLog = 0;
    const stateSaveLock = { busy: false };
    const saveStateSafe = () => {
        if (stateSaveLock.busy) return;
        stateSaveLock.busy = true;
        try {
            if (trackDeltaMode) {
                deltaState.updatedAt = new Date().toISOString();
                writeFileAtomic(opts.stateFile, JSON.stringify(deltaState));
            } else {
                builderState.updatedAt = new Date().toISOString();
                writeFileAtomic(path.join(opts.snapshotDir, "builder_state.json"), JSON.stringify(builderState));
            }
        } finally {
            stateSaveLock.busy = false;
        }
    };

    // Track thumbnail additions cleanly into deltaState when in shard mode
    const origPosters = builderState.posters;
    const thumbStateProxy = trackDeltaMode
        ? {
              posters: new Proxy(origPosters, {
                  set(t, prop, val) {
                      t[prop] = val;
                      deltaState.posters[prop] = val;
                      return true;
                  },
              }),
              pHashToFile: new Proxy(builderState.pHashToFile, {
                  set(t, prop, val) {
                      t[prop] = val;
                      deltaState.pHashToFile[prop] = val;
                      return true;
                  },
              }),
          }
        : builderState;

    const thumbPromise = opts.skipThumbs
        ? Promise.resolve({ skipped: true })
        : processThumbnails({
              canonicalFonts,
              thumbsDir,
              builderState: thumbStateProxy,
              thumbsLimit: opts.thumbsLimit,
              skipDownload: opts.skipThumbs,
              concurrency: opts.thumbConc,
              hostFilter: opts.thumbHosts,
              onProgress: (st) => {
                  const done = st.newlyEncoded + st.perceptualDeduped + st.failed;
                  if (done - lastThumbLog >= 200) {
                      lastThumbLog = done;
                      console.log(`[thumbs:${opts.thumbHosts}] ${done}/${st.totalTargets} (new=${st.newlyEncoded}, dedup=${st.perceptualDeduped}, fail=${st.failed})`);
                      saveStateSafe();
                  }
              },
          }).then((st) => {
              saveStateSafe();
              console.log(`[thumbs:${opts.thumbHosts}] completed:`, st);
              return st;
          });

    // Producer-Consumer Queue between Download Workers -> Persistent Python Preview Workers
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
            const { fam, mirror, archivePath, onDisk } = workList[dlCursor++];
            try {
                if (onDisk || (fs.existsSync(archivePath) && fs.statSync(archivePath).size > 256)) {
                    metrics.dlSkippedExisting++;
                } else {
                    const bytes = await downloadArchiveToDisk(mirror.url, archivePath, mirror.source);
                    metrics.dlOk++;
                    metrics.dlMB += bytes / 1048576;
                }
                pushToProcessQueue({ fam, mirror, archivePath });
            } catch (err) {
                metrics.dlFailed++;
                const prevFail = Number(builderState.previews?.[fam.canonicalId]?.dlFailCount || 0);
                const failRec = {
                    done: Boolean(err?.status === 404 || err?.status === 410 || err?.permanent || prevFail + 1 >= 2),
                    dlFailed: true,
                    dlFailCount: prevFail + 1,
                };
                builderState.previews[fam.canonicalId] = failRec;
                if (trackDeltaMode) deltaState.previews[fam.canonicalId] = failRec;
            }
        }
    });

    let lastCheckpointCount = 0;
    const pyScript = path.join(__dirname, "inspect_and_subset.py");

    const procWorkers = Array.from({ length: opts.procConc }, async () => {
        const pyWorker = new PythonSubsetWorker(pyScript);
        try {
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
                        pyWorker,
                    });
                    if (res && res.ok) {
                        const pvRec = {
                            done: true,
                            stylesCount: res.stylesCount,
                            isVariable: res.isVariable,
                            supportsArabic: res.supportsArabic,
                            weightManifest: res.weightManifest,
                        };
                        builderState.previews[fam.canonicalId] = pvRec;
                        if (trackDeltaMode) deltaState.previews[fam.canonicalId] = pvRec;
                        metrics.procOk++;
                        metrics.woff2Created += Number(res.previewsGenerated || 0);
                    } else {
                        const failRec = { done: true, failed: true };
                        builderState.previews[fam.canonicalId] = failRec;
                        if (trackDeltaMode) deltaState.previews[fam.canonicalId] = failRec;
                        metrics.procFailed++;
                    }
                } catch {
                    metrics.procFailed++;
                }
                const totalProc = metrics.procOk + metrics.procFailed;
                if (totalProc - lastCheckpointCount >= 50) {
                    lastCheckpointCount = totalProc;
                    saveStateSafe();
                    const pct = workList.length
                        ? Math.round(((metrics.dlOk + metrics.dlSkippedExisting + metrics.dlFailed) / workList.length) * 100)
                        : 100;
                    console.log(
                        `[pipeline]     progress ${pct}% | dl=${metrics.dlOk} (skip=${metrics.dlSkippedExisting}, fail=${metrics.dlFailed}, ${metrics.dlMB.toFixed(1)} MB) | processed=${metrics.procOk} (woff2=${metrics.woff2Created}, fail=${metrics.procFailed})`
                    );
                }
            }
        } finally {
            pyWorker.close();
        }
    });

    await Promise.all(dlWorkers);
    downloadsFinished = true;
    while (waiters.length > 0) {
        const w = waiters.shift();
        if (w) w();
    }
    await Promise.all(procWorkers);

    saveStateSafe();
    const thumbStats = await thumbPromise;

    if (opts.noSnapshotWrite) {
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(`[worker] DONE in ${elapsed}s`, { metrics, thumbStats });
        return;
    }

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
