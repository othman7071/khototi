#!/usr/bin/env node
/**
 * Distributed 4-Worker Railway Thumbnail Offload Client.
 *
 * Offloads all remaining uncached VK / poster thumbnail downloads and Sharp 480px WebP
 * encoding + perceptual 16x16 deduplication onto the 4 Railway containers so the local PC
 * stays dedicated exclusively to heavy (>25 MB) archive downloads.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { ensureDir, writeFileAtomic, BLOCKED_SHA1S, isBlockedPromoUrl } = require("./utils");
const { runAllAdapters } = require("./adapters");
const { deduplicateToCanonical } = require("./dedup");

const SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const SHARDS_DIR = path.join(SNAPSHOT_DIR, "_shards");
const THUMBS_DIR = path.join(SNAPSHOT_DIR, "thumbs");
const TOKEN_PATH = path.join(SNAPSHOT_DIR, ".railway_swarm_token");
const THUMB_SHARD_PATH = path.join(SHARDS_DIR, "railway_thumbs.json");

function parseArgs(argv) {
    const args = {
        workers: [],
        pollMs: 2000,
        hostMode: "vk", // "vk" or "all"
    };
    for (const a of argv) {
        if (a.startsWith("--workers=")) {
            args.workers = a.slice("--workers=".length).split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
        } else if (a.startsWith("--poll-ms=")) {
            args.pollMs = Math.max(1000, Number(a.split("=")[1] || 2000));
        } else if (a.startsWith("--hosts=")) {
            args.hostMode = a.split("=")[1] || "vk";
        }
    }
    return args;
}

function loadMergedThumbState() {
    const posters = {};
    const pHashToFile = {};
    try {
        const bs = JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, "builder_state.json"), "utf8"));
        Object.assign(posters, bs.posters || {});
        Object.assign(pHashToFile, bs.pHashToFile || {});
    } catch {}
    if (fs.existsSync(SHARDS_DIR)) {
        for (const fn of fs.readdirSync(SHARDS_DIR)) {
            if (!fn.endsWith(".json") || fn === "railway_foundry.json") continue;
            try {
                const s = JSON.parse(fs.readFileSync(path.join(SHARDS_DIR, fn), "utf8"));
                Object.assign(posters, s.posters || {});
                Object.assign(pHashToFile, s.pHashToFile || {});
            } catch {}
        }
    }
    return { posters, pHashToFile };
}

async function buildThumbJobs(hostMode = "vk") {
    const builderDir = path.resolve(__dirname, "..");
    const { rawEntries } = await runAllAdapters({ builderDir, includeLocalVault: true });
    const canonicalFonts = deduplicateToCanonical(rawEntries);
    const { posters, pHashToFile } = loadMergedThumbState();

    const uniqueJobsMap = new Map(); // primaryUrl -> { canonicalId, url, fallbacks, relatedUrls }
    let alreadyCached = 0;

    for (const fam of canonicalFonts) {
        if (!fam.posterCandidates || !fam.posterCandidates.length) continue;
        let hasCached = false;
        for (const cand of fam.posterCandidates) {
            const c = posters[cand];
            if (c && c.status === "ok" && c.hash && fs.existsSync(path.join(THUMBS_DIR, `${c.hash}.webp`))) {
                hasCached = true;
                break;
            }
        }
        if (hasCached) {
            alreadyCached++;
            continue;
        }

        const cands = fam.posterCandidates.filter((u) => {
            if (!/^https?:\/\//i.test(String(u)) || isBlockedPromoUrl(u)) return false;
            const prev = posters[u];
            if (prev && (prev.status === "blocked" || prev.status === "failed")) return false;
            if (hostMode === "vk") return /userapi\.com|vk\.com|vk\.ru/i.test(String(u));
            return true;
        });
        if (!cands.length) continue;

        const primaryUrl = cands[0];
        if (!uniqueJobsMap.has(primaryUrl)) {
            uniqueJobsMap.set(primaryUrl, {
                canonicalId: fam.canonicalId,
                url: primaryUrl,
                fallbacks: cands.slice(1, 3),
                allCandidates: cands,
            });
        }
    }

    return {
        jobs: Array.from(uniqueJobsMap.values()),
        totalFamilies: canonicalFonts.length,
        alreadyCached,
        posters,
        pHashToFile,
    };
}

async function seedWorkerThumbs(baseUrl, token, jobs) {
    if (!jobs.length) return { added: 0, totalJobs: 0 };
    const payload = jobs.map((j) => ({ canonicalId: j.canonicalId, url: j.url, fallbacks: j.fallbacks }));
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"));
    const res = await fetch(`${baseUrl}/seed-thumbs`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
        },
        body: gz,
        signal: AbortSignal.timeout(45000),
    });
    if (!res.ok) throw new Error(`Seed thumbs HTTP ${res.status} on ${baseUrl}`);
    return await res.json();
}

async function main() {
    ensureDir(SNAPSHOT_DIR);
    ensureDir(SHARDS_DIR);
    ensureDir(THUMBS_DIR);

    const args = parseArgs(process.argv.slice(2));
    if (!args.workers.length) {
        console.error("Usage: node src/railway_thumb_client.js --workers=https://w0,https://w1,...");
        process.exit(1);
    }

    const token = process.env.RAILWAY_SWARM_TOKEN || (fs.existsSync(TOKEN_PATH) ? fs.readFileSync(TOKEN_PATH, "utf8").trim() : "");
    if (!token) {
        console.error("[thumb-swarm] Missing token");
        process.exit(1);
    }

    const { jobs, totalFamilies, alreadyCached, pHashToFile } = await buildThumbJobs(args.hostMode);
    console.log(`[thumb-swarm] Families=${totalFamilies.toLocaleString()}, alreadyCached=${alreadyCached.toLocaleString()}, uniquePosterJobs=${jobs.length.toLocaleString()} (${args.hostMode})`);
    if (!jobs.length) {
        console.log("[thumb-swarm] All posters already cached!");
        return;
    }

    // Load or initialize persistent thumb shard so incremental progress survives restarts
    const shard = fs.existsSync(THUMB_SHARD_PATH)
        ? JSON.parse(fs.readFileSync(THUMB_SHARD_PATH, "utf8"))
        : { posters: {}, pHashToFile: {} };
    Object.assign(pHashToFile, shard.pHashToFile || {});

    const shards = Array.from({ length: args.workers.length }, () => []);
    for (let i = 0; i < jobs.length; i++) {
        shards[i % args.workers.length].push(jobs[i]);
    }

    for (let i = 0; i < args.workers.length; i++) {
        for (let attempt = 0; attempt < 5; attempt++) {
            try {
                const r = await seedWorkerThumbs(args.workers[i], token, shards[i]);
                console.log(`[thumb-swarm] Worker ${i} (${args.workers[i]}) seeded: +${r.added} / total=${r.totalJobs}`);
                break;
            } catch (err) {
                console.warn(`[thumb-swarm] Worker ${i} seed retry ${attempt + 1}: ${err.message}`);
                await new Promise((r) => setTimeout(r, 4000));
            }
        }
    }

    let okNew = 0;
    let deduped = 0;
    let failed = 0;
    let promoBlocked = 0;
    let dirty = false;

    const flushShard = () => {
        if (!dirty) return;
        writeFileAtomic(THUMB_SHARD_PATH, JSON.stringify(shard));
        dirty = false;
    };

    const activeWorkers = new Set(args.workers);
    let lastLogAt = 0;

    while (activeWorkers.size > 0) {
        let pulledAny = false;
        for (const baseUrl of Array.from(activeWorkers)) {
            try {
                const pullRes = await fetch(`${baseUrl}/pull-thumbs?max=100`, {
                    headers: { Authorization: `Bearer ${token}` },
                    signal: AbortSignal.timeout(45000),
                });
                if (!pullRes.ok) continue;
                const data = await pullRes.json();
                const items = data.items || [];
                if (items.length > 0) {
                    pulledAny = true;
                    for (const it of items) {
                        const candUrl = it.url;
                        if (it.rawSha1 && BLOCKED_SHA1S.has(it.rawSha1)) {
                            shard.posters[candUrl] = { status: "blocked" };
                            promoBlocked++;
                            dirty = true;
                            continue;
                        }
                        if (!it.ok) {
                            if (it.promoBlocked) {
                                shard.posters[candUrl] = { status: "blocked" };
                                promoBlocked++;
                            } else {
                                shard.posters[candUrl] = { status: "failed" };
                                failed++;
                            }
                            dirty = true;
                            continue;
                        }
                        const existingHash = it.pHashKey ? pHashToFile[it.pHashKey] : null;
                        if (existingHash && fs.existsSync(path.join(THUMBS_DIR, `${existingHash}.webp`))) {
                            shard.posters[candUrl] = { status: "ok", hash: existingHash };
                            deduped++;
                            dirty = true;
                            continue;
                        }
                        if (it.webpB64 && it.hash) {
                            const outFile = path.join(THUMBS_DIR, `${it.hash}.webp`);
                            if (!fs.existsSync(outFile)) {
                                writeFileAtomic(outFile, Buffer.from(it.webpB64, "base64"));
                            }
                            if (it.pHashKey) {
                                pHashToFile[it.pHashKey] = it.hash;
                                shard.pHashToFile[it.pHashKey] = it.hash;
                            }
                            shard.posters[candUrl] = { status: "ok", hash: it.hash, bytes: it.bytes };
                            okNew++;
                            dirty = true;
                        }
                    }

                    await fetch(`${baseUrl}/ack-thumbs`, {
                        method: "POST",
                        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                        body: JSON.stringify({ batchId: data.batchId }),
                        signal: AbortSignal.timeout(15000),
                    }).catch(() => {});
                } else {
                    const hRes = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(8000) });
                    if (hRes.ok) {
                        const h = await hRes.json();
                        if (!h.thumbRunning && h.thumbRemaining === 0 && h.thumbReadyCount === 0) {
                            activeWorkers.delete(baseUrl);
                            console.log(`[thumb-swarm] Worker ${h.workerId} completed (${h.thumbOk} ok, ${h.thumbFail} fail)`);
                        }
                    }
                }
            } catch (err) {
                // Retry next tick on transient network error
            }
        }

        flushShard();
        if (Date.now() - lastLogAt > 10000) {
            lastLogAt = Date.now();
            console.log(`[thumb-swarm] new=${okNew} | dedup=${deduped} | fail=${failed} | promoBlocked=${promoBlocked} | activeWorkers=${activeWorkers.size}`);
        }
        if (!pulledAny && activeWorkers.size > 0) {
            await new Promise((r) => setTimeout(r, args.pollMs));
        }
    }

    flushShard();
    console.log(`[thumb-swarm] COMPLETE: new=${okNew}, dedup=${deduped}, fail=${failed}, promoBlocked=${promoBlocked}`);
}

main().catch((err) => {
    console.error("[thumb-swarm] Fatal:", err);
    process.exit(1);
});
