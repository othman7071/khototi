const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { ensureDir, writeFileAtomic, shardBucket } = require("./utils");
const { loadMasterFoundryCatalog, resolveFoundryAndCatalogMeta } = require("./foundryResolver");
const {
    VEND_ID_MAP,
    isGarbageFoundry,
    cleanCopyrightOrEntity,
    extractBehanceUrl,
    extractUrlDomainFoundry,
    loadOrBuildVerifiedFoundries,
    matchVerifiedFoundry,
} = require("./verified_foundries");

const SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const SHARDS_DIR = path.join(SNAPSHOT_DIR, "_shards");
const PREVIEWS_DIR = path.join(SNAPSHOT_DIR, "previews");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const VK_ARCHIVES_DIR = path.join(ARCHIVES_ROOT, "vk_topic");
const DF_ARCHIVES_DIR = path.join(ARCHIVES_ROOT, "dafontfile");
const FH_ARCHIVES_DIR = path.join(ARCHIVES_ROOT, "fontshub");
const TOKEN_PATH = path.join(SNAPSHOT_DIR, ".railway_swarm_token");

function parseArgs(argv) {
    const args = {
        workers: [],
        source: "vk_topic", // "vk_topic" or "fontshub"
        localReserveMod: 0, // if >0, skip i % localReserveMod === (localReserveMod - 1) for local PC
        includeFailed1: true,
        pollMs: 3000,
        rebalance: argv.includes("--rebalance"),
        maxCloudMb: 25,
    };
    for (const a of argv) {
        if (a.startsWith("--workers=")) {
            args.workers = a.slice("--workers=".length).split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
        } else if (a.startsWith("--source=")) {
            args.source = a.split("=")[1] || "vk_topic";
        } else if (a.startsWith("--local-reserve=")) {
            args.localReserveMod = Math.max(0, Number(a.split("=")[1] || 0));
        } else if (a.startsWith("--poll-ms=")) {
            args.pollMs = Math.max(2000, Number(a.split("=")[1] || 6000));
        } else if (a.startsWith("--max-cloud-mb=")) {
            args.maxCloudMb = Math.max(5, Number(a.split("=")[1] || 25));
        }
    }
    return args;
}

function loadCombinedPreviewState() {
    const previews = {};
    try {
        const bs = JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, "builder_state.json"), "utf8"));
        Object.assign(previews, bs.previews || {});
    } catch {}
    if (fs.existsSync(SHARDS_DIR)) {
        for (const fn of fs.readdirSync(SHARDS_DIR)) {
            if (!fn.endsWith(".json")) continue;
            try {
                const s = JSON.parse(fs.readFileSync(path.join(SHARDS_DIR, fn), "utf8"));
                Object.assign(previews, s.previews || {});
            } catch {}
        }
    }
    return previews;
}

function findArchiveOnDisk(canonicalId) {
    for (const dir of [VK_ARCHIVES_DIR, DF_ARCHIVES_DIR, FH_ARCHIVES_DIR]) {
        for (const ext of [".zip", ".rar", ".7z", ".ttf", ".otf"]) {
            const p = path.join(dir, `${canonicalId}${ext}`);
            if (fs.existsSync(p) && fs.statSync(p).size > 256) return true;
        }
    }
    return false;
}

function buildPendingJobs(source = "vk_topic", includeFailed1 = true) {
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOT_DIR, "catalog_master.json.gz"))));
    const fonts = cat.fonts || [];
    const previews = loadCombinedPreviewState();

    const jobs = [];
    for (const f of fonts) {
        const m = (f.mirrors || []).find((x) => x.source === source && x.downloadType === "direct_archive" && x.url);
        if (!m) continue;
        const pv = previews[f.canonicalId];
        if (pv && pv.done) continue;
        const failCount = Number(pv?.dlFailCount || 0);
        if (failCount >= (includeFailed1 ? 2 : 1)) continue;
        if (findArchiveOnDisk(f.canonicalId)) continue;

        const rawExt = path.extname(m.url.split("?")[0]) || ".zip";
        const ext = /\.(zip|rar|7z|otf|ttf|woff2?)$/i.test(rawExt) ? rawExt.toLowerCase() : ".zip";
        const bytes = Number(m.fileBytes || 0);
        const sizeBucket = bytes > 100 * 1048576 ? 2 : bytes > 25 * 1048576 ? 1 : 0;
        const vkCommentId = Number(m.vkCommentId || 0);
        const isArabic = (f.scripts || []).includes("Arabic") ? 1 : 0;
        const styles = Number(f.stylesCount || 1);
        const hasFoundry = f.foundry && !isGarbageFoundry(f.foundry) ? 1 : 0;
        const priority = isArabic * 4 + (styles >= 4 ? 3 : styles >= 2 ? 1 : 0) + hasFoundry * 2;

        jobs.push({
            canonicalId: f.canonicalId,
            family: f.family,
            foundry: f.foundry || "",
            url: m.url,
            bytes,
            ext,
            failCount,
            sizeBucket,
            priority,
            vkCommentId,
        });
    }

    jobs.sort(
        (a, b) =>
            a.failCount - b.failCount ||
            a.sizeBucket - b.sizeBucket ||
            b.priority - a.priority ||
            b.vkCommentId - a.vkCommentId ||
            a.bytes - b.bytes
    );
    return { fontsById: new Map(fonts.map((f) => [f.canonicalId, f])), jobs };
}

function enrichFromRemoteMeta(fam, meta, masterCat, verifiedIndex) {
    if (!fam || !meta) return null;
    const out = {
        foundry: "",
        foundryTier: 0,
        verifiedFoundry: false,
        foundrySource: "",
        designer: "",
        foundryUrl: "",
        behanceUrl: "",
        internalFamily: meta.preferredFamily || meta.family || "",
        achVendID: meta.achVendID || "",
        inspectedArchive: true,
    };

    for (const fld of [meta.vendorUrl, meta.designerUrl, meta.copyright]) {
        const b = extractBehanceUrl(fld);
        if (b) { out.behanceUrl = b; break; }
    }
    const rawUrl = [meta.vendorUrl, meta.designerUrl].find((u) => /^https?:\/\//i.test(u || "") || /^www\./i.test(u || ""));
    if (rawUrl) out.foundryUrl = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`;

    if (out.internalFamily) {
        const resolved = resolveFoundryAndCatalogMeta(out.internalFamily, masterCat);
        const fsHit = verifiedIndex?.fontshareBySlug?.[out.internalFamily.toLowerCase().replace(/[^a-z0-9]+/g, "-")];
        if (fsHit?.foundry) {
            out.foundry = fsHit.foundry; out.foundryTier = 3; out.verifiedFoundry = true; out.foundrySource = "Fontshare";
            return out;
        }
        if (resolved.foundry && !isGarbageFoundry(resolved.foundry)) {
            const vf = matchVerifiedFoundry(resolved.foundry, verifiedIndex);
            out.foundry = vf ? vf.name : resolved.foundry;
            out.foundryTier = 3; out.verifiedFoundry = true; out.foundrySource = "CatalogRegistry";
            if (!out.foundryUrl && vf?.url) out.foundryUrl = vf.url;
            return out;
        }
    }

    const vend = String(meta.achVendID || "").trim().toUpperCase();
    if (vend && VEND_ID_MAP[vend]) {
        out.foundry = VEND_ID_MAP[vend]; out.foundryTier = 3; out.verifiedFoundry = true; out.foundrySource = "OpenTypeVendID";
    }
    const domFoundry = extractUrlDomainFoundry(meta.vendorUrl) || extractUrlDomainFoundry(meta.designerUrl);
    if (!out.foundry && domFoundry) {
        out.foundry = domFoundry; out.foundryTier = 3; out.verifiedFoundry = true; out.foundrySource = "OpenTypeDomain";
    }
    const cleanDes = cleanCopyrightOrEntity(meta.designer);
    if (cleanDes) out.designer = cleanDes;
    const cleanMfg = cleanCopyrightOrEntity(meta.manufacturer);
    const cleanCopy = cleanCopyrightOrEntity(meta.copyright);

    for (const [cand, label] of [[cleanMfg, "OpenTypeMfg"], [cleanCopy, "OpenTypeCopyright"], [cleanDes, "OpenTypeDesigner"]]) {
        if (!cand || isGarbageFoundry(cand)) continue;
        const vf = matchVerifiedFoundry(cand, verifiedIndex);
        if (vf) {
            out.foundry = vf.name; out.foundryTier = 3; out.verifiedFoundry = true; out.foundrySource = label + "+Verified";
            if (!out.foundryUrl && vf.url) out.foundryUrl = vf.url;
            break;
        } else if (!out.foundry) {
            out.foundry = cand; out.foundryTier = 2; out.verifiedFoundry = false; out.foundrySource = label;
        }
    }
    if (!out.foundryUrl && out.behanceUrl) out.foundryUrl = out.behanceUrl;
    return out;
}

async function fetchJson(url, opts = {}) {
    const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeout || 30000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} on ${url}`);
    return res.json();
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.workers.length === 0) {
        console.error("Usage: node src/railway_swarm_client.js --workers=https://w0.up.railway.app,https://w1.up.railway.app");
        process.exit(1);
    }
    const token = fs.readFileSync(TOKEN_PATH, "utf8").trim();
    const authHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const targetArchivesDir = args.source === "fontshub" ? FH_ARCHIVES_DIR : VK_ARCHIVES_DIR;
    ensureDir(SHARDS_DIR);
    ensureDir(PREVIEWS_DIR);
    ensureDir(targetArchivesDir);

    // 1. Check initial health & distinct outbound IPs of all Railway workers (keep all configured URLs even if restarting)
    const healthyWorkers = [...args.workers];
    const workerHealthMap = new Map();
    for (const w of args.workers) {
        try {
            const h = await fetchJson(`${w}/health`, { timeout: 10000 });
            console.log(`[swarm] worker healthy: ${w} -> id=${h.workerId}, ip=${h.outboundIp}, curJobs=${h.totalJobs}`);
            workerHealthMap.set(w, h);
        } catch (err) {
            console.warn(`[swarm] worker warming up ${w}: ${err.message}`);
        }
    }

    // 2. Build & shard remaining queue (cloud workers handle <=25MB evenly; local PC handles >25MB)
    const { fontsById, jobs } = buildPendingJobs(args.source, args.includeFailed1);
    const MAX_CLOUD_BYTES = args.maxCloudMb * 1048576;
    const totalWays = args.rebalance ? healthyWorkers.length : (args.localReserveMod > 1 ? healthyWorkers.length + 1 : healthyWorkers.length);
    const shards = Array.from({ length: healthyWorkers.length }, () => []);
    const cloudEligible = jobs.filter((j) => j.bytes <= MAX_CLOUD_BYTES);
    cloudEligible.forEach((j, idx) => {
        const b = args.rebalance ? (idx % healthyWorkers.length) : shardBucket(j.canonicalId, totalWays);
        if (b < healthyWorkers.length) {
            shards[b].push({
                canonicalId: j.canonicalId,
                url: j.url,
                bytes: j.bytes,
                ext: j.ext,
            });
        }
    });
    const assignedTotal = shards.reduce((acc, s) => acc + s.length, 0);
    console.log(`[swarm:${args.source}] Total pending jobs: ${jobs.length.toLocaleString()} (<=${args.maxCloudMb}MB: ${cloudEligible.length.toLocaleString()}) -> assigning ${assignedTotal.toLocaleString()} evenly across ${healthyWorkers.length} Railway workers`);

    const masterCat = loadMasterFoundryCatalog();
    const verifiedIndex = await loadOrBuildVerifiedFoundries(path.join(SNAPSHOT_DIR, "verified_foundries_index.json"), masterCat);
    const railwayShardPath = path.join(SHARDS_DIR, args.source === "fontshub" ? "railway_fontshub.json" : "railway_swarm.json");
    const railwayFoundryPath = path.join(SHARDS_DIR, "railway_foundry.json");
    let shardState = { posters: {}, pHashToFile: {}, previews: {} };
    try {
        if (fs.existsSync(railwayShardPath)) shardState = JSON.parse(fs.readFileSync(railwayShardPath, "utf8"));
    } catch {}

    let enrichedMap = {};
    try {
        if (fs.existsSync(railwayFoundryPath)) enrichedMap = JSON.parse(fs.readFileSync(railwayFoundryPath, "utf8"));
    } catch {}

    // Seed helper for initial run AND automatic self-healing
    const seedWorkerShard = async (w, wIdx) => {
        let shardJobs;
        if (args.rebalance) {
            shardJobs = shards[wIdx].filter((j) => !shardState?.previews?.[j.canonicalId]?.done);
        } else {
            shardJobs = [];
            const { jobs: curJobs } = buildPendingJobs(args.source, args.includeFailed1);
            for (const j of curJobs) {
                if (j.bytes > MAX_CLOUD_BYTES) continue;
                if (shardBucket(j.canonicalId, totalWays) === wIdx) {
                    shardJobs.push({
                        canonicalId: j.canonicalId,
                        url: j.url,
                        bytes: j.bytes,
                        ext: j.ext,
                    });
                }
            }
        }
        if (shardJobs.length === 0) return 0;
        for (let off = 0; off < shardJobs.length; off += 4000) {
            const slice = shardJobs.slice(off, off + 4000);
            const gz = zlib.gzipSync(JSON.stringify(slice));
            const res = await fetch(`${w}/seed`, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Encoding": "gzip" },
                body: gz,
                signal: AbortSignal.timeout(30000),
            });
            if (!res.ok) throw new Error(`Seed failed on ${w}: HTTP ${res.status}`);
        }
        console.log(`[swarm] Seeded ${shardJobs.length.toLocaleString()} jobs -> ${w} (shard ${wIdx}/${totalWays})`);
        return shardJobs.length;
    };

    await Promise.all(healthyWorkers.map(async (w, idx) => {
        const h = workerHealthMap.get(w);
        if (h && h.totalJobs > 0) {
            console.log(`[swarm] Worker ${w} already has ${h.totalJobs.toLocaleString()} jobs queued — skipping re-seed.`);
            return;
        }
        await seedWorkerShard(w, idx);
    }));

    let pulledTotal = 0, woff2Saved = 0, archivesSaved = 0, dlFailed = 0, dirty = false;

    const saveDirtyTimer = setInterval(() => {
        if (!dirty) return;
        dirty = false;
        try {
            writeFileAtomic(railwayShardPath, JSON.stringify(shardState));
            writeFileAtomic(railwayFoundryPath, JSON.stringify(enrichedMap));
            console.log(
                `[swarm] pulled=${pulledTotal.toLocaleString()} (archives=${archivesSaved.toLocaleString()}, woff2=${woff2Saved.toLocaleString()}, dlFail=${dlFailed.toLocaleString()})`
            );
        } catch {}
    }, 5000);

    const runWorkerPuller = async (w, wIdx) => {
        while (true) {
            try {
                const h = await fetchJson(`${w}/health`, { timeout: 10000 });
                if (h.totalJobs === 0) {
                    const reseeded = await seedWorkerShard(w, wIdx);
                    if (reseeded === 0) break;
                    await new Promise((r) => setTimeout(r, 2000));
                    continue;
                }
                if (!h.running && h.remaining === 0 && h.readyCount === 0) {
                    break;
                }
                if (h.readyCount <= 0) {
                    await new Promise((r) => setTimeout(r, args.pollMs));
                    continue;
                }

                const pullMax = args.source === "fontshub" ? 16 : 4;
                const pullBytes = args.source === "fontshub" ? 8000000 : 2500000;
                const pack = await fetchJson(`${w}/pull?max=${pullMax}&maxBytes=${pullBytes}`, {
                    headers: authHeaders,
                    timeout: 120000,
                });
                if (!pack.items || pack.items.length === 0) {
                    await new Promise((r) => setTimeout(r, args.pollMs));
                    continue;
                }

                for (const it of pack.items) {
                    pulledTotal++;
                    if (it.dlFailed) {
                        dlFailed++;
                        const prevFail = Number(shardState.previews[it.canonicalId]?.dlFailCount || 0);
                        shardState.previews[it.canonicalId] = {
                            done: Boolean(it.permanent || prevFail + 1 >= 2),
                            dlFailed: true,
                            dlFailCount: prevFail + 1,
                        };
                        continue;
                    }

                    const safeFile = (fn, fallbackExt) => {
                        const ext = path.extname(fn) || fallbackExt;
                        const base = fn.slice(0, fn.length - ext.length);
                        return (base.length > 110 ? base.slice(0, 110) : base) + ext;
                    };
                    for (const wf of it.woff2s || []) {
                        if (wf.file && wf.b64) {
                            const sName = safeFile(wf.file, ".woff2");
                            const wp = path.join(PREVIEWS_DIR, sName);
                            fs.writeFileSync(wp + ".part", Buffer.from(wf.b64, "base64"));
                            fs.renameSync(wp + ".part", wp);
                            if (sName !== wf.file && Array.isArray(it.weightManifest)) {
                                for (const wm of it.weightManifest) {
                                    if (wm.previewWoff2 === `previews/${wf.file}`) wm.previewWoff2 = `previews/${sName}`;
                                }
                            }
                            woff2Saved++;
                        }
                    }
                    if (it.archiveName && it.archiveB64) {
                        const ap = path.join(targetArchivesDir, safeFile(it.archiveName, ".zip"));
                        fs.writeFileSync(ap + ".part", Buffer.from(it.archiveB64, "base64"));
                        fs.renameSync(ap + ".part", ap);
                        archivesSaved++;
                    }

                    shardState.previews[it.canonicalId] = it.previewOk
                        ? {
                              done: true,
                              stylesCount: it.stylesCount,
                              isVariable: it.isVariable,
                              supportsArabic: it.supportsArabic,
                              weightManifest: it.weightManifest,
                          }
                        : { done: true, failed: true };

                    if (it.meta) {
                        const fam = fontsById.get(it.canonicalId);
                        const enr = enrichFromRemoteMeta(fam, it.meta, masterCat, verifiedIndex);
                        if (enr) {
                            const prev = enrichedMap[it.canonicalId] || {};
                            enrichedMap[it.canonicalId] = {
                                ...prev,
                                ...enr,
                                foundry: enr.foundry || prev.foundry || "",
                                foundryTier: Math.max(enr.foundryTier || 0, prev.foundryTier || 0),
                                verifiedFoundry: Boolean(enr.verifiedFoundry || prev.verifiedFoundry),
                                behanceUrl: enr.behanceUrl || prev.behanceUrl || "",
                                foundryUrl: enr.foundryUrl || prev.foundryUrl || "",
                            };
                        }
                    }
                }
                dirty = true;

                await fetchJson(`${w}/ack`, {
                    method: "POST",
                    headers: authHeaders,
                    body: JSON.stringify({ batchId: pack.batchId }),
                    timeout: 20000,
                });
            } catch (err) {
                console.warn(`[swarm] pull warning (${w}): ${err.message}`);
                await new Promise((r) => setTimeout(r, 3000));
            }
        }
    };

    // 3. Independent parallel pull & ACK loops (zero barrier blocking across workers)
    await Promise.all(healthyWorkers.map((w, idx) => runWorkerPuller(w, idx)));
    clearInterval(saveDirtyTimer);
    if (dirty) {
        writeFileAtomic(railwayShardPath, JSON.stringify(shardState));
        writeFileAtomic(railwayFoundryPath, JSON.stringify(enrichedMap));
    }
    console.log(
        `[swarm] ALL DONE! pulled=${pulledTotal.toLocaleString()} (archives=${archivesSaved.toLocaleString()}, woff2=${woff2Saved.toLocaleString()}, dlFail=${dlFailed.toLocaleString()})`
    );
}

main().catch((err) => {
    console.error("[swarm] FATAL:", err);
    process.exit(1);
});
