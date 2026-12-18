const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { execSync } = require("child_process");

const SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const SHARDS_DIR = path.join(SNAPSHOT_DIR, "_shards");
const PREVIEWS_DIR = path.join(SNAPSHOT_DIR, "previews");
const THUMBS_DIR = path.join(SNAPSHOT_DIR, "thumbs");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";

const WORKERS = [
    "https://vk-worker-0-production.up.railway.app",
    "https://vk-worker-1-production.up.railway.app",
    "https://vk-worker-2-production.up.railway.app",
    "https://vk-worker-3-production.up.railway.app",
];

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
                return { idx, ok: false, workerId: `vk-worker-${idx}`, err: e.message };
            }
        })
    );
}

async function snapshotOnce(prevSample) {
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOT_DIR, "catalog_master.json.gz")))).fonts || [];
    const totalArchiveFonts = cat.filter((f) =>
        (f.mirrors || []).some((m) => (m.source === "vk_topic" || m.source === "dafontfile") && m.downloadType === "direct_archive")
    ).length;
    const totalWithPoster = cat.filter((f) => f.thumbHash || f.posterUrlFallback || (f.mirrors || []).some((m) => m.posterUrl)).length;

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
    const vkDiskFiles = countFiles(path.join(ARCHIVES_ROOT, "vk_topic"), "");
    const dfDiskFiles = countFiles(path.join(ARCHIVES_ROOT, "dafontfile"), "");
    const foundry = loadFoundryStats();

    const now = Date.now();
    let ratePerMin = prevSample?.lastRate || 0;
    if (prevSample && now > prevSample.ts + 10000) {
        const deltaItems = totalProcessed - prevSample.totalProcessed;
        const deltaMins = (now - prevSample.ts) / 60000;
        if (deltaItems >= 0 && deltaMins > 0) {
            ratePerMin = deltaItems / deltaMins;
        }
    }

    const lines = [];
    lines.push(`==================== KHOTOTI V8 LIVE PROGRESS [${new Date().toLocaleTimeString()}] ====================`);
    lines.push(`Archives+WOFF2 : ${renderBar(pctArchives)} (${totalProcessed.toLocaleString()}/${totalArchiveFonts.toLocaleString()}) | ok=${pvDoneOk.toLocaleString()}, dlFail=${pvDlFail.toLocaleString()}, buf=${rwBuffered} | speed=${ratePerMin ? Math.round(ratePerMin) + "/min" : "measuring..."} | ETA=${fmtEta(totalArchiveFonts - totalProcessed, ratePerMin)}`);
    lines.push(`Thumbnails WebP: ${renderBar(pctThumbs)} (${postersOk.toLocaleString()}/${totalWithPoster.toLocaleString()} posters, ${webpFiles.toLocaleString()} .webp files)`);
    lines.push(`Foundry Tiering: ${renderBar((foundry.tier3 + foundry.tier2) / Math.max(1, cat.length) * 100)} (${foundry.inspected.toLocaleString()} inspected | Tier3=${foundry.tier3.toLocaleString()} | Tier2=${foundry.tier2.toLocaleString()} | FIU=${foundry.fiu.toLocaleString()} | Behance=${foundry.behance.toLocaleString()})`);
    lines.push(`Disk Assets    : E:\\ vk=${vkDiskFiles.toLocaleString()} + df=${dfDiskFiles.toLocaleString()} archives | C:\\ ${woff2Files.toLocaleString()} .woff2 | Free: E=${getFreeGB("E")}GB C=${getFreeGB("C")}GB`);
    lines.push(`--- Railway Workers (${rwRunning}/${workers.length} active) ---`);
    for (const w of workers) {
        if (!w.ok) {
            lines.push(`  ${w.workerId}: UNREACHABLE (${w.err})`);
            continue;
        }
        const pct = w.totalJobs ? (w.cursor / w.totalJobs) * 100 : 0;
        lines.push(
            `  ${w.workerId} [${w.outboundIp}] ${renderBar(pct, 20)} ${w.cursor}/${w.totalJobs} | dlOk=${w.dlOk} fail=${w.dlFail} | ${w.dlMB}MB | ready=${w.readyCount}(${w.readyMB}MB) lim=${w.currentLimit}`
        );
    }
    lines.push("=========================================================================================");
    console.log(lines.join("\n"));

    return {
        ts: now,
        totalProcessed,
        lastRate: ratePerMin,
        allDone: rwRunning === 0 && rwRemTotal === 0 && rwBuffered === 0 && totalProcessed >= totalArchiveFonts,
    };
}

async function main() {
    const watch = process.argv.includes("--watch");
    const intervalSec = Math.max(10, Number((process.argv.find((a) => a.startsWith("--interval=")) || "").split("=")[1] || 30));
    let prev = null;
    while (true) {
        try {
            const cur = await snapshotOnce(prev);
            if (!prev || cur.totalProcessed > prev.totalProcessed) {
                prev = prev || cur;
                if (cur.ts - prev.ts > 60000) prev = cur; // rolling 1-min window
            }
            if (!watch || cur.allDone) break;
        } catch (err) {
            console.error("[monitor] tick error:", err.message);
            if (!watch) break;
        }
        await new Promise((r) => setTimeout(r, intervalSec * 1000));
    }
}

main();
