#!/usr/bin/env node
/**
 * Multi-Instance Segmented + Linear Resumable Downloader for Multi-GB VK Packs.
 * Preserves existing contiguous `.part` bytes [0..existingSize], splits remaining bytes
 * across N parallel instances (`--segments=5`), uses generous seek timeout (240s) +
 * 45s stream stall watchdog, and reports true 5-second rolling aggregate MB/s.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { ensureDir, writeFileAtomic } = require("./utils");

const SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const SHARDS_DIR = path.join(SNAPSHOT_DIR, "_shards");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const VK_ARCHIVES_DIR = path.join(ARCHIVES_ROOT, "vk_topic");
const HEAVY_SHARD_PATH = path.join(SHARDS_DIR, "railway_heavy.json");
const HEAVY_LIVE_PATH = path.join(SNAPSHOT_DIR, "railway_heavy_live.json");

const args = process.argv.slice(2);
const segArg = args.find((a) => a.startsWith("--segments="));
const NUM_SEGMENTS = Math.max(1, Math.min(8, Number((segArg || "").split("=")[1] || 5)));
const TARGET_ID = args.find((a) => !a.startsWith("--")) || "pangram-pangram-foundry-font-starter-pack-5-all-41-typefaces-526-st";

async function resolveVkCdn(url) {
    const r = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        redirect: "manual",
        signal: AbortSignal.timeout(12000),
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
    return url;
}

async function main() {
    ensureDir(SHARDS_DIR);
    ensureDir(VK_ARCHIVES_DIR);

    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOT_DIR, "catalog_master.json.gz"))));
    const fam = (cat.fonts || []).find((f) => f.canonicalId === TARGET_ID);
    const vk = fam?.mirrors?.find((m) => m.source === "vk_topic" && m.downloadType === "direct_archive");
    if (!fam || !vk) {
        console.log("[multi-stream] Target not found:", TARGET_ID);
        return;
    }

    const totalExpected = Number(vk.fileBytes || 0);
    const destPath = path.join(VK_ARCHIVES_DIR, `${fam.canonicalId}.zip`);
    const partPath = `${destPath}.part`;
    const segStatePath = `${destPath}.segs.json`;

    if (fs.existsSync(destPath) && fs.statSync(destPath).size >= Math.max(256, totalExpected - 4096)) {
        console.log("[multi-stream] Already complete on disk:", destPath);
        return;
    }

    // Initialize or load 5 segments, preserving contiguous [0..existingPartSize] if switching from 1-stream linear
    let segments = null;
    let preservedBytes = 0;
    if (fs.existsSync(segStatePath) && fs.existsSync(partPath)) {
        try {
            const saved = JSON.parse(fs.readFileSync(segStatePath, "utf8"));
            if (saved.totalExpected === totalExpected && Array.isArray(saved.segments) && saved.segments.length) {
                segments = saved.segments;
                preservedBytes = Number(saved.preservedBytes || saved.segments[0]?.start || 0);
                console.log(`[multi-stream] Resuming ${segments.length} saved segments on ${fam.canonicalId} (preserved=${(preservedBytes / 1048576).toFixed(1)} MB)`);
            }
        } catch {}
    }

    if (!segments) {
        if (fs.existsSync(partPath)) {
            const st = fs.statSync(partPath);
            if (st.size > 0 && st.size < totalExpected) {
                preservedBytes = st.size;
                console.log(`[multi-stream] Preserving contiguous ${(preservedBytes / 1048576).toFixed(1)} MB -> splitting remaining into ${NUM_SEGMENTS} parallel streams`);
            } else {
                try { fs.unlinkSync(partPath); } catch {}
            }
        }
        const remStart = preservedBytes;
        const remBytes = totalExpected - remStart;
        const sliceSize = Math.ceil(remBytes / NUM_SEGMENTS);
        segments = [];
        for (let i = 0; i < NUM_SEGMENTS; i++) {
            const start = remStart + i * sliceSize;
            const end = Math.min(totalExpected - 1, remStart + (i + 1) * sliceSize - 1);
            if (start <= end) segments.push({ idx: i, start, end, done: 0 });
        }
    }

    const fd = fs.openSync(partPath, preservedBytes > 0 || fs.existsSync(segStatePath) ? "r+" : "w");
    try {
        fs.ftruncateSync(fd, totalExpected);
    } catch {}

    const samples = [];
    let pendingDelta = 0;
    const tStart = Date.now();

    const calcDownloadedTotal = () =>
        preservedBytes + segments.reduce((s, seg) => s + seg.done, 0);

    const computeRollingMbps = () => {
        const now = Date.now();
        if (pendingDelta > 0) {
            samples.push({ t: now, bytes: pendingDelta });
            pendingDelta = 0;
        }
        while (samples.length && now - samples[0].t > 5000) samples.shift();
        const sumB = samples.reduce((s, x) => s + x.bytes, 0);
        const span = Math.max(1.0, Math.min(5.0, (now - (samples[0]?.t || now - 1000)) / 1000 + 0.5));
        return Number((sumB / 1048576 / span).toFixed(2));
    };

    const writeLive = () => {
        const downloaded = calcDownloadedTotal();
        const mbPerSec = computeRollingMbps();
        const doneMB = Number((downloaded / 1048576).toFixed(1));
        const totalMB = Number((totalExpected / 1048576).toFixed(1));
        const pct = totalExpected ? Number(((downloaded / totalExpected) * 100).toFixed(1)) : 0;
        const activeCount = segments.filter((s) => s.start + s.done <= s.end).length;
        try {
            writeFileAtomic(segStatePath, JSON.stringify({ totalExpected, preservedBytes, segments }));
            writeFileAtomic(HEAVY_LIVE_PATH, JSON.stringify({
                active: true,
                mode: "linear",
                workersCount: activeCount,
                totalJobs: 1,
                totalGB: Number((totalExpected / 1073741824).toFixed(2)),
                ok: 0,
                fail: 0,
                doneMB,
                elapsedSec: Math.round((Date.now() - tStart) / 1000),
                activeFiles: [{ id: `${fam.canonicalId} (${activeCount}x streams)`, doneMB, totalMB, pct, mbPerSec }],
            }));
        } catch {}
        return { doneMB, totalMB, pct, mbPerSec, activeCount };
    };

    const hb = setInterval(() => {
        const st = writeLive();
        if (Math.floor(Date.now() / 1000) % 10 === 0) {
            console.log(`[multi-stream:${st.activeCount}x] ${fam.canonicalId}: ${st.pct}% (${st.doneMB}/${st.totalMB} MB @ ${st.mbPerSec} MB/s rolling 5s)`);
        }
    }, 1000);

    try {
        await Promise.all(
            segments.map(async (seg) => {
                for (let attempt = 0; attempt < 30; attempt++) {
                    const curPos = seg.start + seg.done;
                    if (curPos > seg.end) return;
                    const ctrl = new AbortController();
                    // Allow up to 180s for headers + first byte (VK backend linear-seeks 1.5-2GB), then 45s stall watchdog
                    let gotFirstByte = false;
                    let stallTimer = setTimeout(() => ctrl.abort(new Error("headers/first-byte >180s")), 180000);
                    try {
                        const cdnUrl = await resolveVkCdn(vk.url);
                        const res = await fetch(cdnUrl, {
                            headers: {
                                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                                Range: `bytes=${curPos}-${seg.end}`,
                            },
                            redirect: "follow",
                            signal: ctrl.signal,
                        });
                        if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
                        const reader = res.body.getReader();
                        const resetStall = () => {
                            clearTimeout(stallTimer);
                            stallTimer = setTimeout(() => ctrl.abort(new Error(gotFirstByte ? "stalled >45s" : "seek >180s")), gotFirstByte ? 45000 : 180000);
                        };
                        resetStall();
                        while (true) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            gotFirstByte = true;
                            resetStall();
                            if (value && value.byteLength) {
                                const buf = Buffer.from(value);
                                const writeAt = seg.start + seg.done;
                                const remainingForSeg = seg.end - writeAt + 1;
                                if (remainingForSeg <= 0) break;
                                const slice = buf.length > remainingForSeg ? buf.subarray(0, remainingForSeg) : buf;
                                fs.writeSync(fd, slice, 0, slice.length, writeAt);
                                seg.done += slice.length;
                                pendingDelta += slice.length;
                            }
                        }
                        if (seg.start + seg.done > seg.end) return;
                    } catch (err) {
                        clearTimeout(stallTimer);
                        console.warn(`[multi-stream:seg${seg.idx}] retry ${attempt + 1} at +${(seg.done / 1048576).toFixed(1)} MB: ${err.message}`);
                        await new Promise((r) => setTimeout(r, 2000));
                    }
                }
                throw new Error(`Segment ${seg.idx} failed after retries`);
            })
        );

        try { fs.closeSync(fd); } catch {}
        fs.renameSync(partPath, destPath);
        try { fs.unlinkSync(segStatePath); } catch {}
        const shard = fs.existsSync(HEAVY_SHARD_PATH)
            ? JSON.parse(fs.readFileSync(HEAVY_SHARD_PATH, "utf8"))
            : { posters: {}, pHashToFile: {}, previews: {} };
        shard.previews[fam.canonicalId] = { done: true, heavyLinear: true };
        writeFileAtomic(HEAVY_SHARD_PATH, JSON.stringify(shard));
        console.log(`[multi-stream] COMPLETE! ${fam.canonicalId} (${(fs.statSync(destPath).size / 1048576).toFixed(1)} MB)`);
    } finally {
        clearInterval(hb);
        try { fs.closeSync(fd); } catch {}
        try { fs.unlinkSync(HEAVY_LIVE_PATH); } catch {}
    }
}

main().catch((e) => {
    console.error("[multi-stream] FATAL:", e.message);
    process.exit(1);
});
