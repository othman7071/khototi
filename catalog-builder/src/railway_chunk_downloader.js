#!/usr/bin/env node
/**
 * Distributed 4-Worker Byte-Range Chunk Downloader for Heavy (>25 MB) VK Packs.
 *
 * Slices each large archive (25 MB – 2.3 GB) into 8 MB HTTP byte-range chunks,
 * downloads chunks in parallel across the 4 Railway container IPs via POST /fetch-chunk,
 * writes each chunk to its exact byte offset on disk, and reassembles atomically on E:.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { ensureDir, writeFileAtomic } = require("./utils");

const SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const SHARDS_DIR = path.join(SNAPSHOT_DIR, "_shards");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const VK_ARCHIVES_DIR = path.join(ARCHIVES_ROOT, "vk_topic");
const TOKEN_PATH = path.join(SNAPSHOT_DIR, ".railway_swarm_token");
const HEAVY_SHARD_PATH = path.join(SHARDS_DIR, "railway_heavy.json");
const HEAVY_LIVE_PATH = path.join(SNAPSHOT_DIR, "railway_heavy_live.json");

function parseArgs(argv) {
    const args = {
        workers: [],
        chunkMb: 6,
        concPerWorker: 4, // 4 parallel chunks per worker = 16 streams across 4 IPs
        fileConc: 2,      // overlap 2 heavy files concurrently so no tail stall
        minMb: 25,
    };
    for (const a of argv) {
        if (a.startsWith("--workers=")) {
            args.workers = a.slice("--workers=".length).split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
        } else if (a.startsWith("--chunk-mb=")) {
            args.chunkMb = Math.max(2, Math.min(16, Number(a.split("=")[1] || 8)));
        } else if (a.startsWith("--conc-per-worker=")) {
            args.concPerWorker = Math.max(1, Math.min(6, Number(a.split("=")[1] || 3)));
        } else if (a.startsWith("--file-conc=")) {
            args.fileConc = Math.max(1, Math.min(4, Number(a.split("=")[1] || 2)));
        } else if (a.startsWith("--min-mb=")) {
            args.minMb = Math.max(1, Number(a.split("=")[1] || 25));
        }
    }
    return args;
}

function loadMergedPreviews() {
    const previews = {};
    try {
        const bs = JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, "builder_state.json"), "utf8"));
        Object.assign(previews, bs.previews || {});
    } catch {}
    if (fs.existsSync(SHARDS_DIR)) {
        for (const fn of fs.readdirSync(SHARDS_DIR)) {
            if (!fn.endsWith(".json") || fn === "railway_foundry.json") continue;
            try {
                const s = JSON.parse(fs.readFileSync(path.join(SHARDS_DIR, fn), "utf8"));
                Object.assign(previews, s.previews || {});
            } catch {}
        }
    }
    return previews;
}

function buildHeavyJobs(minBytes) {
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOT_DIR, "catalog_master.json.gz"))));
    const previews = loadMergedPreviews();
    const jobs = [];
    for (const f of cat.fonts || []) {
        const vk = (f.mirrors || []).find((m) => m.source === "vk_topic" && m.downloadType === "direct_archive" && m.url);
        if (!vk) continue;
        const bytes = Number(vk.fileBytes || 0);
        if (bytes <= minBytes) continue;
        const pv = previews[f.canonicalId];
        if (pv && pv.done && !pv.dlFailed) continue;
        const rawExt = path.extname(vk.url.split("?")[0]) || ".zip";
        const ext = /\.(zip|rar|7z|otf|ttf|woff2?)$/i.test(rawExt) ? rawExt.toLowerCase() : ".zip";
        const archivePath = path.join(VK_ARCHIVES_DIR, `${f.canonicalId}${ext}`);
        if (fs.existsSync(archivePath) && fs.statSync(archivePath).size > 256) continue;
        jobs.push({
            canonicalId: f.canonicalId,
            url: vk.url,
            bytes,
            ext,
            archivePath,
        });
    }
    jobs.sort((a, b) => a.bytes - b.bytes);
    return jobs;
}

async function resolveVkCdn(url) {
    const r = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
    });
    if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get("location");
        if (loc) return loc.startsWith("http") ? loc : new URL(loc, url).href;
    }
    const ct = r.headers.get("content-type") || "";
    if (r.status === 200 && /text\/html/i.test(ct)) {
        const err = new Error("VK doc deleted/HTML");
        err.permanent = true;
        throw err;
    }
    if (r.status === 404 || r.status === 410) {
        const err = new Error(`HTTP ${r.status}`);
        err.permanent = true;
        throw err;
    }
    return url;
}

async function fetchChunkViaWorker(workerUrl, token, targetUrl, start, end) {
    const res = await fetch(`${workerUrl}/fetch-chunk`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ url: targetUrl, start, end }),
        signal: AbortSignal.timeout(55000),
    });
    if (res.status === 410) {
        const err = new Error("HTTP 410");
        err.permanent = true;
        throw err;
    }
    if (!res.ok) throw new Error(`Worker chunk HTTP ${res.status}`);
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    const expected = end - start + 1;
    if (buf.length !== expected) {
        throw new Error(`Chunk size mismatch: got ${buf.length}, expected ${expected}`);
    }
    return buf;
}

async function downloadFileChunked(job, workers, token, chunkSize, concTotal) {
    let cdnUrl = job.url.includes("vk.com/") ? await resolveVkCdn(job.url) : job.url;

    // Verify exact Content-Length via 1-byte range probe
    let totalBytes = job.bytes;
    try {
        const probe = await fetch(cdnUrl, {
            headers: { "User-Agent": "Mozilla/5.0", Range: "bytes=0-0" },
            signal: AbortSignal.timeout(10000),
        });
        if (probe.status === 404 || probe.status === 410) {
            const err = new Error(`HTTP ${probe.status}`);
            err.permanent = true;
            throw err;
        }
        const cr = probe.headers.get("content-range") || "";
        const m = cr.match(/\/(\d+)$/);
        if (m) totalBytes = Number(m[1]);
        else if (probe.headers.get("content-length")) totalBytes = Number(probe.headers.get("content-length"));
    } catch (e) {
        if (e.permanent) throw e;
    }

    const chunks = [];
    for (let start = 0; start < totalBytes; start += chunkSize) {
        const end = Math.min(totalBytes - 1, start + chunkSize - 1);
        chunks.push({ idx: chunks.length, start, end });
    }

    const partPath = `${job.archivePath}.part`;
    const fd = fs.openSync(partPath, "w");
    let cursor = 0;
    let permErr = null;
    let dlBytes = 0;
    const t0 = Date.now();

    try {
        fs.ftruncateSync(fd, totalBytes);
        await Promise.all(
            Array.from({ length: Math.min(concTotal, chunks.length) }, async () => {
                while (!permErr) {
                    const cIdx = cursor++;
                    if (cIdx >= chunks.length) break;
                    const ch = chunks[cIdx];
                    let done = false;
                    for (let attempt = 0; attempt < workers.length * 2; attempt++) {
                        const w = workers[(ch.idx + attempt) % workers.length];
                        try {
                            const buf = await fetchChunkViaWorker(w, token, cdnUrl, ch.start, ch.end);
                            fs.writeSync(fd, buf, 0, buf.length, ch.start);
                            dlBytes += buf.length;
                            done = true;
                            break;
                        } catch (err) {
                            if (err.permanent) {
                                permErr = err;
                                break;
                            }
                            if (attempt === workers.length - 1 && job.url.includes("vk.com/")) {
                                try { cdnUrl = await resolveVkCdn(job.url); } catch {}
                            }
                            await new Promise((r) => setTimeout(r, 800));
                        }
                    }
                    if (!done && !permErr) {
                        permErr = new Error(`Chunk ${ch.idx} failed across all workers`);
                    }
                }
            })
        );
        if (permErr) throw permErr;
    } finally {
        try { fs.closeSync(fd); } catch {}
    }

    fs.renameSync(partPath, job.archivePath);
    const secs = Math.max(0.1, (Date.now() - t0) / 1000);
    return { bytes: dlBytes, mbPerSec: dlBytes / 1048576 / secs };
}

async function main() {
    ensureDir(SHARDS_DIR);
    ensureDir(VK_ARCHIVES_DIR);
    const args = parseArgs(process.argv.slice(2));
    if (!args.workers.length) {
        console.error("Usage: node src/railway_chunk_downloader.js --workers=https://w0,https://w1,...");
        process.exit(1);
    }
    const token = process.env.RAILWAY_SWARM_TOKEN || fs.readFileSync(TOKEN_PATH, "utf8").trim();
    const jobs = buildHeavyJobs(args.minMb * 1048576);
    const totalGB = (jobs.reduce((s, j) => s + j.bytes, 0) / 1073741824).toFixed(2);
    console.log(`[chunk-swarm] Found ${jobs.length} remaining >${args.minMb}MB VK packs (${totalGB} GB) across ${args.workers.length} Railway workers`);
    if (!jobs.length) return;

    const shard = fs.existsSync(HEAVY_SHARD_PATH)
        ? JSON.parse(fs.readFileSync(HEAVY_SHARD_PATH, "utf8"))
        : { posters: {}, pHashToFile: {}, previews: {} };

    const chunkSize = args.chunkMb * 1048576;
    const perFileConc = Math.max(4, Math.floor((args.workers.length * args.concPerWorker) / args.fileConc));
    let cursor = 0, ok = 0, fail = 0, totalMB = 0;
    const tStart = Date.now();
    const writeLive = () => {
        try {
            writeFileAtomic(HEAVY_LIVE_PATH, JSON.stringify({
                active: true,
                totalJobs: jobs.length,
                totalGB: Number(totalGB),
                ok,
                fail,
                doneMB: Number(totalMB.toFixed(1)),
                elapsedSec: Math.round((Date.now() - tStart) / 1000),
                workersCount: args.workers.length,
            }));
        } catch {}
    };
    writeLive();

    await Promise.all(
        Array.from({ length: args.fileConc }, async () => {
            while (true) {
                const idx = cursor++;
                if (idx >= jobs.length) break;
                const job = jobs[idx];
                try {
                    const res = await downloadFileChunked(job, args.workers, token, chunkSize, perFileConc);
                    ok++;
                    totalMB += res.bytes / 1048576;
                    shard.previews[job.canonicalId] = { done: true, heavyChunked: true };
                    writeFileAtomic(HEAVY_SHARD_PATH, JSON.stringify(shard));
                    writeLive();
                    console.log(
                        `[chunk-swarm] [${ok + fail}/${jobs.length}] OK ${job.canonicalId} (${(res.bytes / 1048576).toFixed(1)} MB @ ${res.mbPerSec.toFixed(2)} MB/s)`
                    );
                } catch (err) {
                    try { fs.unlinkSync(`${job.archivePath}.part`); } catch {}
                    fail++;
                    shard.previews[job.canonicalId] = { done: true, dlFailed: true, error: err.message };
                    writeFileAtomic(HEAVY_SHARD_PATH, JSON.stringify(shard));
                    writeLive();
                    console.log(`[chunk-swarm] [${ok + fail}/${jobs.length}] FAIL ${job.canonicalId}: ${err.message}`);
                }
            }
        })
    );
    try { fs.unlinkSync(HEAVY_LIVE_PATH); } catch {}
    console.log(`[chunk-swarm] COMPLETE: ok=${ok}, fail=${fail}, totalMB=${totalMB.toFixed(1)}`);
}

main().catch((e) => {
    console.error("[chunk-swarm] Fatal:", e);
    process.exit(1);
});
