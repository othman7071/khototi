const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { execSync } = require("child_process");

const SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const SHARDS_DIR = path.join(SNAPSHOT_DIR, "_shards");
const PREVIEWS_DIR = path.join(SNAPSHOT_DIR, "previews");
const THUMBS_DIR = path.join(SNAPSHOT_DIR, "thumbs");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";

const WORKERS = (() => {
    const arg = (process.argv.find((a) => a.startsWith("--workers=")) || "").slice("--workers=".length);
    if (arg) return arg.split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
    return [
        "https://fh-worker-0-production.up.railway.app",
        "https://fh-worker-1-production.up.railway.app",
        "https://fh-worker-2-production.up.railway.app",
        "https://fh-worker-3-production.up.railway.app",
    ];
})();

function renderBar(pct, width = 28) {
    const clamped = Math.max(0, Math.min(100, pct));
    const filled = Math.round((clamped / 100) * width);
    return `[${"█".repeat(filled)}${"░".repeat(width - filled)}] ${clamped.toFixed(1).padStart(5)}%`;
}

function fmtEta(remItems, ratePerMin) {
    if (!ratePerMin || ratePerMin <= 0.5) return "--";
    const mins = remItems / ratePerMin;
    if (mins < 60) return `${Math.round(mins)}m`;
    const h = Math.floor(mins / 60);
    const m = Math.round(mins % 60);
    return `${h}h ${m}m`;
}

function countFiles(dir, ext) {
    try {
        return fs.readdirSync(dir).filter((f) => f.endsWith(ext)).length;
    } catch {
        return 0;
    }
}

function loadMergedState() {
    const previews = {};
    const posters = {};
    try {
        const bs = JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, "builder_state.json"), "utf8"));
        Object.assign(previews, bs.previews || {});
        Object.assign(posters, bs.posters || {});
    } catch {}
    if (fs.existsSync(SHARDS_DIR)) {
        for (const fn of fs.readdirSync(SHARDS_DIR)) {
            if (!fn.endsWith(".json") || fn === "railway_foundry.json") continue;
            try {
                const s = JSON.parse(fs.readFileSync(path.join(SHARDS_DIR, fn), "utf8"));
                Object.assign(previews, s.previews || {});
                Object.assign(posters, s.posters || {});
            } catch {}
        }
    }
    return { previews, posters };
}

function loadFoundryStats() {
    const combined = {};
    try {
        Object.assign(combined, JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, "foundry_enriched.json"), "utf8")));
    } catch {}
    try {
        const rf = JSON.parse(fs.readFileSync(path.join(SHARDS_DIR, "railway_foundry.json"), "utf8"));
        for (const [k, v] of Object.entries(rf)) {
            const cur = combined[k];
            if (!cur || (v.foundryTier || 0) >= (cur.foundryTier || 0)) {
                combined[k] = { ...(cur || {}), ...v };
            }
        }
    } catch {}
    let tier3 = 0, tier2 = 0, inspected = 0, fiu = 0, behance = 0;
    for (const r of Object.values(combined)) {
        if (r.foundryTier >= 3) tier3++;
        else if (r.foundryTier === 2) tier2++;
        if (r.inspectedArchive) inspected++;
        if (r.fontsInUseUrl) fiu++;
        if (r.behanceUrl) behance++;
    }
    return { total: Object.keys(combined).length, tier3, tier2, inspected, fiu, behance };
}

function getFreeGB(drive) {
    try {
        const out = execSync(`powershell -NoProfile -Command "(Get-PSDrive ${drive}).Free"`, { encoding: "utf8", timeout: 4000 });
        return (Number(out.trim()) / 1024 ** 3).toFixed(1);
    } catch {
        return "?";
    }
}

async function fetchWorkers() {
    return Promise.all(
        WORKERS.map(async (u, idx) => {
            try {
                const r = await fetch(`${u}/health`, { signal: AbortSignal.timeout(5000) });
                const j = await r.json();
                return { idx, ok: true, ...j };
            } catch (e) {
                return { idx, ok: false, workerId: `worker-${idx}`, err: e.message };
            }
        })
    );
}

let _cachedCatalogMeta = null;
function getCatalogMeta() {
    if (_cachedCatalogMeta) return _cachedCatalogMeta;
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOT_DIR, "catalog_master.json.gz")))).fonts || [];
    const totalArchiveFonts = cat.filter((f) =>
        (f.mirrors || []).some((m) => (m.source === "vk_topic" || m.source === "dafontfile") && m.downloadType === "direct_archive")
    ).length;
    const totalWithPoster = cat.filter((f) => f.thumbHash || f.posterUrlFallback || (f.mirrors || []).some((m) => m.posterUrl)).length;
    const heavyList = [];
    const vkById = new Map();
    for (const f of cat) {
        const vk = (f.mirrors || []).find((m) => m.source === "vk_topic" && m.downloadType === "direct_archive");
        if (!vk) continue;
        const b = Number(vk.fileBytes || 0);
        if (b > 25 * 1048576) {
            heavyList.push({ canonicalId: f.canonicalId, bytes: b });
            vkById.set(f.canonicalId, b);
        }
    }
    _cachedCatalogMeta = { totalFonts: cat.length, totalArchiveFonts, totalWithPoster, heavyList, vkById };
    return _cachedCatalogMeta;
}

async function snapshotOnce(prevSample, renderOpts = {}) {
    const { totalFonts, totalArchiveFonts, totalWithPoster, heavyList, vkById } = getCatalogMeta();

    const { previews, posters } = loadMergedState();
    let pvDoneOk = 0, pvDlFail = 0, pvHandled = 0;
    for (const v of Object.values(previews)) {
        if (v.done) {
            pvHandled++;
            if (!v.failed && !v.dlFailed) pvDoneOk++;
            else if (v.dlFailed) pvDlFail++;
        }
    }

    const workers = await fetchWorkers();
    let rwCursorTotal = 0, rwJobsTotal = 0, rwRemTotal = 0, rwBuffered = 0, rwRunning = 0;
    for (const w of workers) {
        if (!w.ok) continue;
        rwCursorTotal += w.cursor || 0;
        rwJobsTotal += w.totalJobs || 0;
        rwRemTotal += w.remaining || 0;
        rwBuffered += w.readyCount || 0;
        if (w.running) rwRunning++;
    }

    // Approximate global archive progress = synced handled + buffered/unpulled on Railway
    const totalProcessed = Math.min(totalArchiveFonts, pvHandled + rwBuffered);
    const pctArchives = totalArchiveFonts ? (totalProcessed / totalArchiveFonts) * 100 : 100;

    const postersOk = Object.values(posters).filter((p) => p.status === "ok").length;
    const pctThumbs = totalWithPoster ? (postersOk / totalWithPoster) * 100 : 100;

    const woff2Files = countFiles(PREVIEWS_DIR, ".woff2");
    const webpFiles = countFiles(THUMBS_DIR, ".webp");
    const vkDir = path.join(ARCHIVES_ROOT, "vk_topic");
    const vkDiskFiles = countFiles(vkDir, "");
    const dfDiskFiles = countFiles(path.join(ARCHIVES_ROOT, "dafontfile"), "");
    const fhDiskFiles = countFiles(path.join(ARCHIVES_ROOT, "fontshub"), "");
    const foundry = loadFoundryStats();

    // Exact >25MB heavy VK stats + active .part files on local PC
    let heavyTotal = heavyList.length, heavyDone = 0, heavyFailed = 0, heavyTotalBytes = 0, heavyDoneBytes = 0;
    for (const h of heavyList) {
        heavyTotalBytes += h.bytes;
        const pv = previews[h.canonicalId];
        if (pv && pv.done) {
            if (pv.dlFailed) heavyFailed++;
            else {
                heavyDone++;
                heavyDoneBytes += h.bytes;
            }
        }
    }
    const activeParts = [];
    try {
        for (const fn of fs.readdirSync(vkDir)) {
            if (!fn.endsWith(".part")) continue;
            const stem = fn.replace(/\.[^.]+\.part$/, "");
            const targetB = vkById.get(stem) || 0;
            activeParts.push({
                name: fn.replace(/\.part$/, ""),
                targetMB: targetB ? (targetB / 1048576).toFixed(1) : "?",
            });
        }
    } catch {}

    const now = Date.now();
    let ratePerMin = prevSample?.lastRate || 0;
    if (prevSample && now > prevSample.ts + 10000) {
        const deltaItems = totalProcessed - prevSample.totalProcessed;
        const deltaMins = (now - prevSample.ts) / 60000;
        if (deltaItems >= 0 && deltaMins > 0) {
            ratePerMin = deltaItems / deltaMins;
        }
    }

    const bar = renderBar(pctArchives, 26);
    const speedStr = ratePerMin ? `${Math.round(ratePerMin)}/m` : "...";
    const etaStr = fmtEta(totalArchiveFonts - totalProcessed, ratePerMin);
    const oneLine = `VK+R2 ${bar} ${totalProcessed.toLocaleString()}/${totalArchiveFonts.toLocaleString()} | ${speedStr} ETA ${etaStr} | Thumbs ${postersOk.toLocaleString()}/${totalWithPoster.toLocaleString()} | Tier3 ${foundry.tier3.toLocaleString()} | RW ${rwRunning}/${workers.length} (${rwCursorTotal.toLocaleString()})`;

    let rwRatePerMin = prevSample?.lastRwRate || 0;
    let heavyRatePerMin = prevSample?.lastHeavyRate || 0;
    if (prevSample && now > prevSample.ts + 10000) {
        const deltaMins = (now - prevSample.ts) / 60000;
        if (deltaMins > 0) {
            const deltaRw = rwCursorTotal - (prevSample.rwCursorTotal || 0);
            if (deltaRw >= 0) rwRatePerMin = deltaRw / deltaMins;
            const deltaHeavy = (heavyDone + heavyFailed) - (prevSample.heavyHandled || 0);
            if (deltaHeavy >= 0) heavyRatePerMin = deltaHeavy / deltaMins;
        }
    }

    const freeE = getFreeGB("E");
    const freeC = getFreeGB("C");

    // 1) RAILWAY_PROGRESS.txt (Fontshub swarm OR Heavy byte-range chunking mode)
    let heavyChunkLive = null;
    try {
        const hlPath = path.join(SNAPSHOT_DIR, "railway_heavy_live.json");
        if (fs.existsSync(hlPath)) heavyChunkLive = JSON.parse(fs.readFileSync(hlPath, "utf8"));
    } catch {}
    const rwOkTotal = workers.reduce((s, w) => s + (w.ok ? (w.dlOk || 0) : 0), 0);
    const rwFailTotal = workers.reduce((s, w) => s + (w.ok ? (w.dlFail || 0) : 0), 0);
    const rwMBTotal = workers.reduce((s, w) => s + (w.ok ? (w.dlMB || 0) : 0), 0);
    const pctRw = rwJobsTotal ? (rwCursorTotal / rwJobsTotal) * 100 : 0;
    const isLinearMode = Boolean(heavyChunkLive && heavyChunkLive.active && heavyChunkLive.mode === "linear");
    const isChunkMode = Boolean(heavyChunkLive && heavyChunkLive.active && !isLinearMode && rwRunning === 0 && rwRemTotal === 0 && rwBuffered === 0);
    const chunkDone = isChunkMode ? (heavyChunkLive.ok || 0) + (heavyChunkLive.fail || 0) : 0;
    const chunkPct = isChunkMode && heavyChunkLive.totalJobs ? (chunkDone / heavyChunkLive.totalJobs) * 100 : 0;
    const active0 = heavyChunkLive?.activeFiles?.[0];
    const chunkMbps = active0?.mbPerSec !== undefined ? Number(active0.mbPerSec).toFixed(2) : (isChunkMode && heavyChunkLive.elapsedSec > 5 ? (heavyChunkLive.doneMB / heavyChunkLive.elapsedSec).toFixed(2) : "...");
    const rwLines = isLinearMode
        ? [
              `KHOTOTI V8 — RAILWAY SWARM (SHUT DOWN — $0 BILLING)  [${new Date().toLocaleTimeString()}]`,
              `============================================================================`,
              `Status         : ALL 4 Railway workers deleted (FontsHub + 292 heavy packs finished)`,
              `Saved on Disk  : E:\\ vk=${vkDiskFiles.toLocaleString()} fh=${fhDiskFiles.toLocaleString()} df=${dfDiskFiles.toLocaleString()} | C:\\ ${woff2Files.toLocaleString()} .woff2`,
              `Final Transfer : Linear resumable 5s-rolling stream running in LOCAL_HEAVY_PROGRESS.txt`,
          ]
        : isChunkMode
        ? [
              `KHOTOTI V8 — RAILWAY SWARM PROGRESS (HEAVY >25MB CHUNKS)  [${new Date().toLocaleTimeString()}]`,
              `============================================================================`,
              `Chunk Swarm    : ${renderBar(chunkPct, 28)} (${chunkDone}/${heavyChunkLive.totalJobs})`,
              `Stats          : ok=${heavyChunkLive.ok} | fail=${heavyChunkLive.fail} | downloaded=${heavyChunkLive.doneMB} MB (${heavyChunkLive.totalGB} GB batch) | avg=${chunkMbps} MB/s`,
              `Saved on Disk  : E:\\ vk=${vkDiskFiles.toLocaleString()} fh=${fhDiskFiles.toLocaleString()} | T3 Foundries=${foundry.tier3.toLocaleString()}`,
              ``,
              `Railway Relay Workers (${workers.filter((w) => w.ok).length}/${workers.length} online for POST /fetch-chunk):`,
              ...workers.map((w) =>
                  w.ok
                      ? `  ${w.workerId.padEnd(11)} [${(w.outboundIp || "?").padEnd(15)}] ONLINE  — serving 6 MB byte ranges`
                      : `  ${w.workerId}: UNREACHABLE (${w.err})`
              ),
          ]
        : [
              `KHOTOTI V8 — RAILWAY SWARM PROGRESS  [${new Date().toLocaleTimeString()}]`,
              `============================================================================`,
              `Overall Swarm  : ${renderBar(pctRw, 28)} (${rwCursorTotal.toLocaleString()}/${rwJobsTotal.toLocaleString()})`,
              `Stats          : ok=${rwOkTotal.toLocaleString()} | fail=${rwFailTotal.toLocaleString()} | buffered=${rwBuffered} | dl=${rwMBTotal.toFixed(1)} MB | speed=${rwRatePerMin ? Math.round(rwRatePerMin) + "/m" : "..."} | ETA ${fmtEta(rwRemTotal, rwRatePerMin)}`,
              `Saved on Disk  : E:\\ fontshub=${fhDiskFiles.toLocaleString()} archives | C:\\ ${woff2Files.toLocaleString()} .woff2 | T3 Foundries=${foundry.tier3.toLocaleString()}`,
              ``,
              `Workers (${rwRunning}/${workers.length} active):`,
              ...workers.map((w) => {
                  if (!w.ok) return `  ${w.workerId}: UNREACHABLE (${w.err})`;
                  const pctW = w.totalJobs ? (w.cursor / w.totalJobs) * 100 : 0;
                  return `  ${w.workerId.padEnd(11)} [${(w.outboundIp || "?").padEnd(15)}] ${renderBar(pctW, 20)} ${String(w.cursor).padStart(4)}/${w.totalJobs} | ok=${w.dlOk} fail=${w.dlFail} | ${w.dlMB}MB | q=${w.readyCount}(${w.readyMB}MB) lim=${w.currentLimit}`;
              }),
          ];

    // 2) LOCAL_HEAVY_PROGRESS.txt
    const heavyHandled = heavyDone + heavyFailed;
    const heavyRem = Math.max(0, heavyTotal - heavyHandled);
    const pctHeavyCount = heavyTotal ? (heavyHandled / heavyTotal) * 100 : 100;
    const pctHeavySize = heavyTotalBytes ? (heavyDoneBytes / heavyTotalBytes) * 100 : 100;
    const localLines = [
        `KHOTOTI V8 — LOCAL PC HEAVY FILES (>25 MB VK PACKS)  [${new Date().toLocaleTimeString()}]`,
        `============================================================================`,
        `Packs (>25 MB) : ${renderBar(pctHeavyCount, 28)} (${heavyHandled}/${heavyTotal}) | ok=${heavyDone} fail=${heavyFailed} rem=${heavyRem}`,
        `Data Volume    : ${renderBar(pctHeavySize, 28)} (${(heavyDoneBytes / 1073741824).toFixed(2)}/${(heavyTotalBytes / 1073741824).toFixed(2)} GB)`,
        `Throughput     : ${heavyRatePerMin ? heavyRatePerMin.toFixed(1) + " packs/m" : "..."} | ETA ${fmtEta(heavyRem, heavyRatePerMin)} | Free Space: E=${freeE}GB C=${freeC}GB`,
        `Foundry Enrich : insp=${foundry.inspected.toLocaleString()} | Tier3=${foundry.tier3.toLocaleString()} | Tier2=${foundry.tier2.toLocaleString()} | FIU=${foundry.fiu.toLocaleString()} | Behance=${foundry.behance.toLocaleString()}`,
        ``,
        `Currently Downloading (${Array.isArray(heavyChunkLive?.activeFiles) && heavyChunkLive.activeFiles.length ? heavyChunkLive.activeFiles.length : activeParts.length} active streams):`,
        ...(Array.isArray(heavyChunkLive?.activeFiles) && heavyChunkLive.activeFiles.length
            ? heavyChunkLive.activeFiles.map((af) => `  - ${af.id}: ${renderBar(af.pct || 0, 18)} (${af.doneMB}/${af.totalMB} MB @ ${af.mbPerSec || "..."} MB/s)`)
            : activeParts.length
            ? activeParts.map((p) => `  - ${p.name} (target: ${p.targetMB} MB)`)
            : [`  (none currently writing .part — waiting for next batch or finished)`]),
    ];

    const lines = [];
    lines.push(`KHOTOTI V8 LIVE MONITOR  [${new Date().toLocaleTimeString()}]  (updates in-place)`);
    lines.push(`Archives+WOFF2 : ${bar} (${totalProcessed.toLocaleString()}/${totalArchiveFonts.toLocaleString()}) | ok=${pvDoneOk.toLocaleString()} fail=${pvDlFail.toLocaleString()} buf=${rwBuffered} | ${speedStr} | ETA ${etaStr}`);
    lines.push(`Thumbnails WebP: ${renderBar(pctThumbs, 26)} (${postersOk.toLocaleString()}/${totalWithPoster.toLocaleString()} posters, ${webpFiles.toLocaleString()} .webp)`);
    lines.push(`Foundry Tiering: ${renderBar(((foundry.tier3 + foundry.tier2) / Math.max(1, totalFonts)) * 100, 26)} (insp=${foundry.inspected.toLocaleString()} | T3=${foundry.tier3.toLocaleString()} | T2=${foundry.tier2.toLocaleString()} | FIU=${foundry.fiu.toLocaleString()} | Be=${foundry.behance.toLocaleString()})`);
    lines.push(`Disk Assets    : E:\\ vk=${vkDiskFiles.toLocaleString()} fh=${fhDiskFiles.toLocaleString()} df=${dfDiskFiles.toLocaleString()} | C:\\ ${woff2Files.toLocaleString()} .woff2 | Free: E=${freeE}GB C=${freeC}GB`);
    for (const w of workers) {
        if (!w.ok) {
            lines.push(`  ${w.workerId}: UNREACHABLE (${w.err})`);
            continue;
        }
        const useThumbs = (w.thumbTotalJobs || 0) > 0 && w.totalJobs === 0;
        const pct = useThumbs
            ? (w.thumbCursor / w.thumbTotalJobs) * 100
            : (w.totalJobs ? (w.cursor / w.totalJobs) * 100 : 0);
        const detail = useThumbs
            ? `thumbs ${w.thumbCursor}/${w.thumbTotalJobs} | ok=${w.thumbOk} fail=${w.thumbFail} | q=${w.thumbReadyCount}(${w.thumbReadyMB}MB)`
            : `${w.cursor}/${w.totalJobs} | ok=${w.dlOk} fail=${w.dlFail} | ${w.dlMB}MB | q=${w.readyCount}(${w.readyMB}MB) lim=${w.currentLimit}`;
        lines.push(
            `  ${w.workerId} [${w.outboundIp}] ${renderBar(pct, 18)} ${detail}`
        );
    }

    const panel = lines.join("\n");
    try { fs.writeFileSync(path.join(SNAPSHOT_DIR, "RAILWAY_PROGRESS.txt"), rwLines.join("\n") + "\n"); } catch {}
    try { fs.writeFileSync(path.join(SNAPSHOT_DIR, "LOCAL_HEAVY_PROGRESS.txt"), localLines.join("\n") + "\n"); } catch {}
    try { fs.writeFileSync(path.join(SNAPSHOT_DIR, "LIVE_STATUS.txt"), panel + "\n"); } catch {}

    if (renderOpts.oneLine) {
        if (renderOpts.watch && process.stdout.isTTY) {
            process.stdout.write(`\r\x1b[K${oneLine}`);
        } else if (!renderOpts.watch) {
            console.log(oneLine);
        }
    } else if (renderOpts.watch) {
        if (process.stdout.isTTY) {
            const framed = lines.map((l) => `\x1b[K${l}`).join("\n");
            process.stdout.write(`\x1b[H${framed}\n\x1b[J`);
        } else if (renderOpts.tick === 0 || (prevSample && Math.floor(pctArchives) > Math.floor((prevSample.totalProcessed / Math.max(1, totalArchiveFonts)) * 100))) {
            // Non-TTY log mode: only append when progress advances a full 1% so the log stays clean
            console.log(panel);
        }
    } else {
        console.log(panel);
    }

    return {
        ts: now,
        totalProcessed,
        rwCursorTotal,
        heavyHandled,
        lastRate: ratePerMin,
        lastRwRate: rwRatePerMin,
        lastHeavyRate: heavyRatePerMin,
        allDone: rwRunning === 0 && rwRemTotal === 0 && rwBuffered === 0 && heavyRem === 0,
    };
}

function waitForNextTickOrFsEvent(maxWaitMs) {
    return new Promise((resolve) => {
        let settled = false;
        const watchers = [];
        let debounceTimer = null;
        const done = () => {
            if (settled) return;
            settled = true;
            clearTimeout(maxTimer);
            clearTimeout(debounceTimer);
            for (const w of watchers) {
                try { w.close(); } catch {}
            }
            resolve();
        };
        const maxTimer = setTimeout(done, maxWaitMs);
        const onChange = (_ev, fn) => {
            if (!fn || fn.endsWith(".txt") || fn.endsWith(".tmp")) return;
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(done, 350);
        };
        for (const dir of [SHARDS_DIR, path.join(ARCHIVES_ROOT, "vk_topic"), path.join(SNAPSHOT_DIR, "previews")]) {
            try {
                if (fs.existsSync(dir)) watchers.push(fs.watch(dir, onChange));
            } catch {}
        }
        try {
            watchers.push(fs.watch(SNAPSHOT_DIR, (_ev, fn) => {
                if (fn === "railway_heavy_live.json") onChange(_ev, fn);
            }));
        } catch {}
    });
}

async function main() {
    const watch = process.argv.includes("--watch");
    const oneLine = process.argv.includes("--oneline");
    const intervalSec = Math.max(1, Number((process.argv.find((a) => a.startsWith("--interval=")) || "").split("=")[1] || (oneLine ? 3 : 3)));
    if (watch && process.stdout.isTTY && !oneLine) {
        process.stdout.write("\x1b[2J\x1b[H\x1b[?25l");
        const restore = () => { try { process.stdout.write("\x1b[?25h\n"); } catch {} process.exit(0); };
        process.on("SIGINT", restore);
        process.on("SIGTERM", restore);
    }
    let prev = null;
    let tick = 0;
    while (true) {
        try {
            const cur = await snapshotOnce(prev, { watch, oneLine, tick: tick++ });
            if (!prev || cur.totalProcessed > prev.totalProcessed || cur.rwCursorTotal > prev.rwCursorTotal || cur.heavyHandled > prev.heavyHandled) {
                prev = prev || cur;
                if (cur.ts - prev.ts > 60000) prev = cur; // rolling 1-min window
            }
            if (!watch || cur.allDone) break;
        } catch (err) {
            if (!watch || process.stdout.isTTY) console.error("[monitor] tick error:", err.message);
            if (!watch) break;
        }
        await waitForNextTickOrFsEvent(intervalSec * 1000);
    }
    if (watch && process.stdout.isTTY && !oneLine) {
        process.stdout.write("\x1b[?25h\n");
    }
}

main();
