#!/usr/bin/env node
/**
 * Dedicated Linear Resumable Streamer for Multi-GB VK Packs (where backend range-seeking >1GB stalls).
 * Computes true 5-second rolling throughput on a 1s heartbeat so live speed drops cleanly on stalls.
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

const TARGET_ID = process.argv[2] || "pangram-pangram-foundry-font-starter-pack-5-all-41-typefaces-526-st";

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
        console.log("[linear] Target not found:", TARGET_ID);
        return;
    }

    const totalExpected = Number(vk.fileBytes || 0);
    const destPath = path.join(VK_ARCHIVES_DIR, `${fam.canonicalId}.zip`);
    const partPath = `${destPath}.part`;

    if (fs.existsSync(destPath) && fs.statSync(destPath).size >= Math.max(256, totalExpected - 1024)) {
        console.log("[linear] Already complete on disk:", destPath);
        return;
    }

    let downloaded = 0;
    try {
        if (fs.existsSync(partPath)) {
            const st = fs.statSync(partPath);
            if (st.size > 0 && st.size < totalExpected) {
                downloaded = st.size;
                console.log(`[linear] Resuming ${fam.canonicalId} from ${(downloaded / 1048576).toFixed(1)} MB`);
            } else {
                fs.unlinkSync(partPath);
            }
        }
    } catch {}

    // Rolling 5-second speed samples: [{ t, deltaBytes }]
    const samples = [];
    let pendingDelta = 0;
    const tStart = Date.now();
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
        const mbPerSec = computeRollingMbps();
        const doneMB = Number((downloaded / 1048576).toFixed(1));
        const totalMB = Number((totalExpected / 1048576).toFixed(1));
        const pct = totalExpected ? Number(((downloaded / totalExpected) * 100).toFixed(1)) : 0;
        try {
            writeFileAtomic(HEAVY_LIVE_PATH, JSON.stringify({
                active: true,
                mode: "linear",
                workersCount: 0,
                totalJobs: 1,
                totalGB: Number((totalExpected / 1073741824).toFixed(2)),
                ok: 0,
                fail: 0,
                doneMB,
                elapsedSec: Math.round((Date.now() - tStart) / 1000),
                activeFiles: [{ id: fam.canonicalId, doneMB, totalMB, pct, mbPerSec }],
            }));
        } catch {}
        return { doneMB, totalMB, pct, mbPerSec };
    };

    const hb = setInterval(() => {
        const st = writeLive();
        if (Math.floor(Date.now() / 1000) % 10 === 0) {
            console.log(`[linear] ${fam.canonicalId}: ${st.pct}% (${st.doneMB}/${st.totalMB} MB @ ${st.mbPerSec} MB/s rolling 5s)`);
        }
    }, 1000);

    try {
        for (let attempt = 0; attempt < 8 && downloaded < totalExpected; attempt++) {
            const ctrl = new AbortController();
            let stallTimer = setTimeout(() => ctrl.abort(new Error("headers >25s")), 25000);
            let ws = null;
            try {
                const cdnUrl = await resolveVkCdn(vk.url);
                const headers = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
                if (downloaded > 0) headers.Range = `bytes=${downloaded}-`;
                const res = await fetch(cdnUrl, { headers, redirect: "follow", signal: ctrl.signal });
                clearTimeout(stallTimer);
                if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
                if (downloaded > 0 && res.status === 200) {
                    // Server ignored Range and restarted from 0
                    downloaded = 0;
                }
                ws = fs.createWriteStream(partPath, { flags: downloaded > 0 ? "a" : "w" });
                const reader = res.body.getReader();
                const resetStall = () => {
                    clearTimeout(stallTimer);
                    stallTimer = setTimeout(() => ctrl.abort(new Error("stalled >45s")), 45000);
                };
                resetStall();
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    resetStall();
                    if (value && value.byteLength) {
                        const buf = Buffer.from(value);
                        downloaded += buf.length;
                        pendingDelta += buf.length;
                        if (!ws.write(buf)) {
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
                break;
            } catch (err) {
                clearTimeout(stallTimer);
                if (ws) { try { ws.destroy(); } catch {} }
                console.warn(`[linear] attempt ${attempt + 1} interrupted at ${(downloaded / 1048576).toFixed(1)} MB: ${err.message}`);
                await new Promise((r) => setTimeout(r, 2000));
            }
        }

        if (fs.existsSync(partPath) && fs.statSync(partPath).size >= Math.max(256, totalExpected - 4096)) {
            fs.renameSync(partPath, destPath);
            const shard = fs.existsSync(HEAVY_SHARD_PATH)
                ? JSON.parse(fs.readFileSync(HEAVY_SHARD_PATH, "utf8"))
                : { posters: {}, pHashToFile: {}, previews: {} };
            shard.previews[fam.canonicalId] = { done: true, heavyLinear: true };
            writeFileAtomic(HEAVY_SHARD_PATH, JSON.stringify(shard));
            console.log(`[linear] COMPLETE! ${fam.canonicalId} (${(fs.statSync(destPath).size / 1048576).toFixed(1)} MB)`);
        } else {
            throw new Error(`Incomplete after retries: ${(downloaded / 1048576).toFixed(1)}/${(totalExpected / 1048576).toFixed(1)} MB`);
        }
    } finally {
        clearInterval(hb);
        try { fs.unlinkSync(HEAVY_LIVE_PATH); } catch {}
    }
}

main().catch((e) => {
    console.error("[linear] FATAL:", e.message);
    process.exit(1);
});
