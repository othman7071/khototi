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
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const { execFile, spawn } = require("child_process");
const { promisify } = require("util");
const path7za = require("7zip-bin").path7za;
const FULL_7Z = "C:\\Program Files\\7-Zip\\7z.exe";
const EXTRACTOR_BIN = fs.existsSync(FULL_7Z) ? FULL_7Z : path7za;
const { ensureDir, writeFileAtomic, shardBucket } = require("./utils");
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
        shardIndex: 0,
        shardTotal: 1,
        minBytes: 0,
        maxBytes: 0,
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
        else if (a.startsWith("--min-mb=")) args.minBytes = Math.max(0, Number(a.split("=")[1] || 0) * 1048576);
        else if (a.startsWith("--max-mb=")) args.maxBytes = Math.max(0, Number(a.split("=")[1] || 0) * 1048576);
        else if (a.startsWith("--shard=")) {
            const [idx, total] = (a.split("=")[1] || "0/1").split("/").map(Number);
            if (Number.isFinite(idx) && Number.isFinite(total) && total >= 1 && idx >= 0 && idx < total) {
                args.shardIndex = idx;
                args.shardTotal = total;
            }
        }
    }
    return args;
}

function computeTimeoutMs(fileBytes) {
    const mb = Number(fileBytes || 0) / 1048576;
    if (mb > 100) return 180000;
    if (mb > 25) return 60000;
    if (mb > 5) return 28000;
    return 12000;
}

async function resolveVkCdnUrl(url) {
    const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
        redirect: "manual",
        signal: AbortSignal.timeout(7000),
    });
    if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (loc) return loc.startsWith("http") ? loc : new URL(loc, url).href;
    }
    const ct = res.headers.get("content-type") || "";
    if (res.status === 200 && /text\/html/i.test(ct)) {
        const err = new Error("VK doc deleted/HTML");
        err.permanent = true;
        throw err;
    }
    if (res.status === 404 || res.status === 410) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        err.permanent = true;
        throw err;
    }
    if (!res.ok) {
        const err = new Error(`Redirect HTTP ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return url;
}

async function downloadArchiveToDisk(url, destPath, source, opts = {}) {
    ensureDir(path.dirname(destPath));
    const tmp = `${destPath}.part`;
    const timeoutMs = computeTimeoutMs(opts.fileBytes);
    const maxAttempts = source === "vk_topic" ? 3 : 2;
    let targetUrl = opts.preResolvedUrl || url;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
            if (source === "dafontfile") {
                await execFileAsync(
                    "curl.exe",
                    ["-sSL", "-f", "-m", "30", "-A", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "-o", tmp, targetUrl],
                    { maxBuffer: 5 * 1024 * 1024 }
                );
            } else {
                if (source === "vk_topic" && !opts.preResolvedUrl && targetUrl.includes("vk.com/")) {
                    targetUrl = await resolveVkCdnUrl(targetUrl);
                }
                const ctrl = new AbortController();
                let stallTimer = setTimeout(() => ctrl.abort(new Error("TimeoutError: headers >25s")), 25000);
                let ws = null;
                try {
                    const res = await fetch(targetUrl, {
                        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
                        redirect: "follow",
                        signal: ctrl.signal,
                    });
                    clearTimeout(stallTimer);
                    if (!res.ok) {
                        const err = new Error(`HTTP ${res.status}`);
                        err.status = res.status;
                        if (res.status === 404 || res.status === 410) err.permanent = true;
                        throw err;
                    }
                    const ct = res.headers.get("content-type") || "";
                    if (/text\/html/i.test(ct)) {
                        const err = new Error("Received HTML instead of archive");
                        err.permanent = true;
                        throw err;
                    }
                    if (res.body && typeof res.body.getReader === "function") {
                        const reader = res.body.getReader();
                        ws = fs.createWriteStream(tmp);
                        const resetStall = () => {
                            clearTimeout(stallTimer);
                            stallTimer = setTimeout(() => ctrl.abort(new Error("TimeoutError: stream stalled >45s")), 45000);
                        };
                        resetStall();
                        while (true) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            resetStall();
                            if (value && value.byteLength) {
                                if (!ws.write(Buffer.from(value))) {
                                    await new Promise((resolve, reject) => {
                                        ws.once("drain", resolve);
                                        ws.once("error", reject);
                                    });
                                }
                            }
                        }
                        await new Promise((resolve, reject) => {
                            ws.once("finish", resolve);
                            ws.once("error", reject);
                            ws.end();
                        });
                        ws = null;
                    } else {
                        const buf = Buffer.from(await res.arrayBuffer());
                        fs.writeFileSync(tmp, buf);
                    }
                } finally {
                    clearTimeout(stallTimer);
                    if (ws) {
                        try { ws.destroy(); } catch {}
                    }
                }
            }
            const st = fs.statSync(tmp);
            if (st.size < 256) {
                try { fs.unlinkSync(tmp); } catch {}
                const err = new Error("Corrupt small file");
                err.permanent = true;
                throw err;
            }
            fs.renameSync(tmp, destPath);
            return st.size;
        } catch (err) {
            try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
            if (err.permanent || err.status === 404 || err.status === 410) throw err;
            if (err.status === 504 || err.status === 429 || err.name === "TimeoutError" || /TimeoutError|aborted/i.test(String(err.message || ""))) {
                if (typeof opts.onThrottle === "function") opts.onThrottle(err);
            }
            if (attempt + 1 >= maxAttempts) throw err;
            // Re-resolve vk.com URL cleanly if CDN URL failed mid-flight
            targetUrl = url;
            opts.preResolvedUrl = null;
            const backoff = err.status === 429 || err.status === 504 || err.status === 502 ? 2000 : 500;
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
            const prevFail = Number(alreadyPv?.dlFailCount || 0);
            if (prevFail >= 2 && !onDisk) continue;
            const bytes = Number(mirror.fileBytes || 0);
            if (opts.minBytes > 0 && bytes <= opts.minBytes && !onDisk) continue;
            if (opts.maxBytes > 0 && bytes > opts.maxBytes && !onDisk) continue;
            const sizeBucket = bytes > 100 * 1048576 ? 2 : bytes > 25 * 1048576 ? 1 : 0;
            const vkCommentId = Number(mirror.vkCommentId || 0);
            const isArabic = (fam.scripts || []).includes("Arabic") ? 1 : 0;
            const styles = Number(fam.stylesCount || 1);
            const hasFoundry = fam.foundry && !/^noname$/i.test(fam.foundry) ? 1 : 0;
            const priority = isArabic * 4 + (styles >= 4 ? 3 : styles >= 2 ? 1 : 0) + hasFoundry * 2;
            tasks.push({ fam, mirror, archivePath, onDisk, prevDlFail: prevFail, sizeBucket, priority, bytes, vkCommentId });
        }
        // Smart ordering: onDisk -> core <=25MB (Arabic/Multi-style/Named-Foundry first, then newest live VK posts) -> 25..100MB -> >100MB
        tasks.sort(
            (a, b) =>
                Number(b.onDisk) - Number(a.onDisk) ||
                a.prevDlFail - b.prevDlFail ||
                a.sizeBucket - b.sizeBucket ||
                b.priority - a.priority ||
                b.vkCommentId - a.vkCommentId ||
                a.bytes - b.bytes
        );
    }
    const shardedTasks =
        opts.shardTotal > 1
            ? tasks.filter((t) => shardBucket(t.fam.canonicalId, opts.shardTotal) === opts.shardIndex)
            : tasks;
    const workList = opts.limit > 0 ? shardedTasks.slice(0, opts.limit) : shardedTasks;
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

    const isVkMode = opts.sources.has("vk_topic");
    let currentLimit = isVkMode ? Math.min(opts.dlConc, 7) : opts.dlConc;
    let activeDownloads = 0;
    let cleanStreak = 0;
    let throttleUntil = 0;
    let lastThrottleAt = 0;
    const slotWaiters = [];

    const acquireDlSlot = async () => {
        while (activeDownloads >= currentLimit || Date.now() < throttleUntil) {
            if (Date.now() < throttleUntil) {
                await new Promise((r) => setTimeout(r, Math.max(100, throttleUntil - Date.now())));
            } else {
                await new Promise((r) => slotWaiters.push(r));
            }
        }
        activeDownloads++;
    };
    const releaseDlSlot = () => {
        activeDownloads = Math.max(0, activeDownloads - 1);
        while (activeDownloads < currentLimit && slotWaiters.length > 0) {
            const w = slotWaiters.shift();
            if (w) w();
        }
    };
    const reportSuccess = () => {
        if (!isVkMode) return;
        cleanStreak++;
        if (cleanStreak >= 25 && currentLimit < opts.dlConc) {
            cleanStreak = 0;
            currentLimit++;
            console.log(`[aimd] increased concurrency -> ${currentLimit}/${opts.dlConc}`);
        }
    };
    const reportThrottle = () => {
        if (!isVkMode) return;
        const now = Date.now();
        if (now - lastThrottleAt < 3500) return;
        lastThrottleAt = now;
        cleanStreak = 0;
        const nextLimit = Math.max(4, Math.floor(currentLimit * 0.75));
        if (nextLimit < currentLimit) {
            currentLimit = nextLimit;
            console.log(`[aimd] throttle backoff -> concurrency=${currentLimit}`);
        }
        throttleUntil = Math.max(throttleUntil, now + 1500);
    };

    // Lightweight rolling VK redirect pre-resolver (2-3 gentle lookahead workers respecting backoff)
    const preResolvedMap = new Map();
    let dlCursor = 0;
    let preCursor = 0;
    const runPreResolver = async () => {
        if (!isVkMode) return;
        const lookahead = 2;
        await Promise.all(
            Array.from({ length: lookahead }, async () => {
                while (dlCursor < workList.length) {
                    if (Date.now() < throttleUntil) {
                        await new Promise((r) => setTimeout(r, 300));
                        continue;
                    }
                    const idx = Math.max(preCursor, dlCursor + 4);
                    if (idx >= workList.length) break;
                    preCursor = idx + 1;
                    const job = workList[idx];
                    if (job.onDisk || !job.mirror.url.includes("vk.com/")) continue;
                    while (idx - dlCursor > 25 && dlCursor < workList.length) {
                        await new Promise((r) => setTimeout(r, 150));
                    }
                    try {
                        const cdnUrl = await resolveVkCdnUrl(job.mirror.url);
                        preResolvedMap.set(job.fam.canonicalId, { ok: true, url: cdnUrl });
                    } catch (err) {
                        if (err.permanent) {
                            preResolvedMap.set(job.fam.canonicalId, { ok: false, permanent: true, err });
                        }
                    }
                }
            })
        );
    };
    const preResolverPromise = runPreResolver();

    let lastCheckpointCount = 0;
    const checkpointStep = workList.length <= 1500 ? 10 : 50;
    function maybeCheckpoint() {
        const totalHandled = metrics.procOk + metrics.procFailed + metrics.dlFailed;
        if (totalHandled - lastCheckpointCount >= checkpointStep) {
            lastCheckpointCount = totalHandled;
            saveStateSafe();
            const pct = workList.length
                ? Math.round(((metrics.dlOk + metrics.dlSkippedExisting + metrics.dlFailed) / workList.length) * 100)
                : 100;
            console.log(
                `[pipeline]     progress ${pct}% | dl=${metrics.dlOk} (skip=${metrics.dlSkippedExisting}, fail=${metrics.dlFailed}, ${metrics.dlMB.toFixed(1)} MB) | processed=${metrics.procOk} (woff2=${metrics.woff2Created}, fail=${metrics.procFailed})`
            );
        }
    }

    const dlWorkers = Array.from({ length: opts.dlConc }, async () => {
        while (true) {
            const myIdx = dlCursor++;
            if (myIdx >= workList.length) break;
            const { fam, mirror, archivePath, onDisk, bytes } = workList[myIdx];
            try {
                if (onDisk || (fs.existsSync(archivePath) && fs.statSync(archivePath).size > 256)) {
                    metrics.dlSkippedExisting++;
                } else {
                    const pre = preResolvedMap.get(fam.canonicalId);
                    preResolvedMap.delete(fam.canonicalId);
                    if (pre && !pre.ok && pre.permanent) {
                        throw pre.err;
                    }
                    await acquireDlSlot();
                    try {
                        const dlBytes = await downloadArchiveToDisk(mirror.url, archivePath, mirror.source, {
                            fileBytes: bytes,
                            preResolvedUrl: pre?.ok ? pre.url : null,
                            onThrottle: reportThrottle,
                        });
                        reportSuccess();
                        metrics.dlOk++;
                        metrics.dlMB += dlBytes / 1048576;
                    } finally {
                        releaseDlSlot();
                    }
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
                maybeCheckpoint(false);
            }
        }
    });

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
                maybeCheckpoint(true);
            }
        } finally {
            pyWorker.close();
        }
    });

    await Promise.all(dlWorkers);
    await preResolverPromise;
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
