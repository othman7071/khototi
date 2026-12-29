#!/usr/bin/env node
"use strict";

/**
 * E:-drive-only Local Incremental Font Update & Processing Pipeline.
 *
 * Full flow:
 *   Step 1/6: Pull latest R2 snapshot & _state/ (so GitHub's monthly popularity is never overwritten)
 *   Step 2/6: Fetch new fonts + download archives to <KHOTOTI_ARCHIVES_DIR>\batches\<date>\
 *             (or load an existing manifest via --backfill-manifest=<path>)
 *   Step 3/6: Unpack on E:, convert Fontsource .woff2 -> temp .ttf if needed, extract Layer 1
 *             geometry, deterministic mono/symbol patch, and subsetted .woff2 previews (NEW IDs ONLY)
 *   Step 4/6: Render HarfBuzz specimens on E:, run RTX 4070 DINOv2+SigLIP2 vision embedder,
 *             and run saved v3 probe ensemble inference (`predict_delta_v3.py`) (NEW IDs ONLY)
 *   Step 5/6: Append 128-byte INT8 CNN visual embeddings (`append_embeddings_delta.js`) (NEW IDs ONLY)
 *   Step 6/6: Patch ONLY delta fonts in catalog_master.json.gz, assert non-delta popularity scores
 *             are 100% untouched, score ONLY delta fonts incrementally with real metadata,
 *             rebuild foundry_db.json.gz + popularity_and_packs.json.gz + manifest.json,
 *             run verify_snapshots.js, and optionally upload to R2 (`--upload-r2`).
 *
 * All temporary files, unpacked archives, converted TTFs, Electron user-data dirs, and specimens
 * live under `<KHOTOTI_V3_CACHE_DIR>\tmp_pipeline\run_<ts>\`.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const SNAPSHOT_DIR = path.join(ROOT_DIR, "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOT_DIR, "catalog_master.json.gz");
const POP_PACKS_PATH = path.join(SNAPSHOT_DIR, "popularity_and_packs.json.gz");
const FOUNDRY_DB_PATH = path.join(SNAPSHOT_DIR, "foundry_db.json.gz");
const MANIFEST_PATH = path.join(SNAPSHOT_DIR, "manifest.json");
const VERIFIED_FOUNDRIES_PATH = path.join(SNAPSHOT_DIR, "verified_foundries_index.json");
const PREVIEWS_DIR = path.join(SNAPSHOT_DIR, "previews");

const E_ARCHIVES = process.env.KHOTOTI_ARCHIVES_DIR || path.join(ROOT_DIR, "local_archives");
const E_V3_CACHE = process.env.KHOTOTI_V3_CACHE_DIR || path.join(os.tmpdir(), "khototi_v3_cache");

const ELECTRON_CLI = path.join(ROOT_DIR, "font-vault", "node_modules", "electron", "cli.js");
const SPEC_WORKER_APP = path.join(__dirname, "specimen_worker_app");
const PROCESS_DELTA_PY = path.join(__dirname, "process_delta_fonts.py");
const EMBED_VISION_PY = path.join(__dirname, "embed_vision_v3.py");
const PREDICT_DELTA_PY = path.join(__dirname, "predict_delta_v3.py");
const APPEND_EMB_JS = path.join(__dirname, "append_embeddings_delta.js");
const WEEKLY_INGEST_JS = path.join(__dirname, "weekly_ingest_and_rank.js");
const MONTHLY_POP_JS = path.join(__dirname, "monthly_popularity_refresh.js");
const VERIFY_JS = path.join(__dirname, "verify_snapshots.js");
const V3_CKPT = path.join(ROOT_DIR, "catalog-builder", "cache", "metadata_probes_v3.pt");

const { buildFoundryDbPayload } = require("./foundryResolver");
const {
    loadFoundryCaches,
    resolveFoundryFromMeta,
    applyFoundryEnrichmentToFont,
} = require("./foundry_enricher");
const {
    loadCachedRankingSignals,
    scoreSingleFontIncremental,
    buildLatinIconLookup,
    isArabicCatalogFont,
} = require("./popularity");
const {
    uploadSnapshotDirToR2,
    uploadStateFilesToR2,
    pullSnapshotFromR2,
} = require("./upload_to_r2");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function parseArgs(argv) {
    const out = {
        skipPull: argv.includes("--skip-pull"),
        uploadR2: argv.includes("--upload-r2"),
        keepTmp: argv.includes("--keep-tmp"),
        skipVision: argv.includes("--skip-vision"),
        fullPopularity: argv.includes("--full-popularity"),
        checkOnly: argv.includes("--check"),
        backfillManifest: "",
        fromDir: "",
        limit: 0,
        workers: 4,
        batchSize: 32,
    };
    for (const a of argv) {
        if (a.startsWith("--backfill-manifest=")) out.backfillManifest = a.slice("--backfill-manifest=".length).replace(/^["']|["']$/g, "");
        else if (a.startsWith("--from-dir=")) out.fromDir = a.slice("--from-dir=".length).replace(/^["']|["']$/g, "");
        else if (a.startsWith("--limit=")) out.limit = Math.max(0, Number(a.slice("--limit=".length)) || 0);
        else if (a.startsWith("--workers=")) out.workers = Math.max(1, Math.min(8, Number(a.slice("--workers=".length)) || 4));
        else if (a.startsWith("--batch-size=")) out.batchSize = Math.max(8, Number(a.slice("--batch-size=".length)) || 32);
    }
    return out;
}

function fmtEta(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "--:--";
    const s = Math.round(sec);
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function renderProgressBar(label, done, total, startMs, detail = "") {
    const width = 26;
    const safeTotal = Math.max(1, total);
    const pct = Math.min(1, done / safeTotal);
    const filled = Math.round(pct * width);
    const bar = "█".repeat(filled) + "░".repeat(width - filled);
    const elapsed = Math.max(0.1, (Date.now() - startMs) / 1000);
    const rate = done / elapsed;
    const eta = done > 0 && done < safeTotal ? fmtEta((safeTotal - done) / Math.max(0.01, rate)) : "00:00";
    const tail = detail ? ` | ${String(detail).slice(0, 26)}` : "";
    process.stdout.write(
        `\r${label} [${bar}] ${String(Math.round(pct * 100)).padStart(3)}% (${done}/${total}) ${rate.toFixed(1)}/s ETA ${eta}${tail}   `
    );
    if (done >= total) process.stdout.write("\n");
}

function writeJsonGzAtomic(filePath, obj) {
    const raw = Buffer.from(JSON.stringify(obj), "utf8");
    const gz = zlib.gzipSync(raw);
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, gz);
    fs.renameSync(tmp, filePath);
    return {
        file: path.basename(filePath),
        bytes: gz.length,
        rawBytes: raw.length,
        sha256: crypto.createHash("sha256").update(gz).digest("hex"),
    };
}

function readJsonGz(filePath) {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
}

function makeSnapshotId(iso) {
    return String(iso || new Date().toISOString()).replace(/[:.]/g, "-");
}

function runCmd(cmd, args, env, { onStdoutLine = null, stream = false } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"] });
        let buf = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
            const txt = chunk.toString("utf8");
            if (stream) process.stdout.write(txt);
            if (onStdoutLine) {
                buf += txt;
                let idx;
                while ((idx = buf.indexOf("\n")) >= 0) {
                    const line = buf.slice(0, idx).trim();
                    buf = buf.slice(idx + 1);
                    if (line) onStdoutLine(line);
                }
            }
        });
        child.stderr.on("data", (chunk) => {
            const txt = chunk.toString("utf8");
            stderr += txt;
            if (stream && !/UserWarning|FutureWarning|deprecated/i.test(txt)) {
                process.stderr.write(txt);
            }
        });
        child.on("error", reject);
        child.on("close", (code) => {
            if (onStdoutLine && buf.trim()) onStdoutLine(buf.trim());
            if (code !== 0) {
                reject(new Error(`${path.basename(cmd)} ${args[0] || ""} exited ${code}: ${stderr.slice(-600)}`));
            } else {
                resolve();
            }
        });
    });
}

async function resolveArchiveDownloadUrl(font) {
    const mirrors = Array.isArray(font.mirrors) ? font.mirrors : [];
    const byPriority = ["vk_topic", "fontshub", "fontsource", "google_fonts", "fontshare", "dafontfile", "fondfont"];
    for (const src of byPriority) {
        const m = mirrors.find((x) => x && x.source === src && x.url);
        if (!m) continue;
        if (src === "fontsource") {
            const slug = String(font.slug || font.canonicalId || "").trim();
            for (const pkgName of [`@fontsource/${slug}`, `@fontsource-variable/${slug}`]) {
                try {
                    const r = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pkgName).replace("%40", "@")}/latest`, {
                        headers: { "User-Agent": USER_AGENT },
                        signal: AbortSignal.timeout(10000),
                    });
                    if (!r.ok) continue;
                    const j = await r.json();
                    if (j?.dist?.tarball) return { source: "fontsource", url: j.dist.tarball, ext: ".tgz" };
                } catch {}
            }
        }
        if (/\.(zip|rar|7z|tgz|tar\.gz|ttf|otf)(\?|$)/i.test(m.url)) {
            const extM = m.url.match(/\.(zip|rar|7z|tgz|tar\.gz|ttf|otf)(?:\?|$)/i);
            return {
                source: src,
                url: m.url,
                ext: extM ? `.${extM[1].toLowerCase()}` : ".zip",
                referer: src === "vk_topic" ? "https://vk.ru/" : src === "fontshub" ? "https://fontshub.pro/" : undefined,
            };
        }
    }
    return null;
}

async function downloadNewFontsBatch(fontsToDownload, batchDir) {
    fs.mkdirSync(batchDir, { recursive: true });
    const t0 = Date.now();
    const manifestFiles = [];
    let done = 0;
    let ok = 0;
    let fail = 0;

    for (const font of fontsToDownload) {
        const cid = font.canonicalId;
        const resolved = await resolveArchiveDownloadUrl(font);
        if (!resolved) {
            done++;
            fail++;
            renderProgressBar("  [Download]", done, fontsToDownload.length, t0, `${cid} (no url)`);
            continue;
        }
        const subDir = path.join(batchDir, resolved.source);
        fs.mkdirSync(subDir, { recursive: true });
        const destPath = path.join(subDir, `${cid}${resolved.ext}`);
        try {
            if (!fs.existsSync(destPath) || fs.statSync(destPath).size < 256) {
                const headers = { "User-Agent": USER_AGENT };
                if (resolved.referer) headers.Referer = resolved.referer;
                const r = await fetch(resolved.url, { headers, redirect: "follow", signal: AbortSignal.timeout(45000) });
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                const buf = Buffer.from(await r.arrayBuffer());
                if (buf.length < 256) throw new Error("tiny_file");
                const tmp = `${destPath}.tmp`;
                fs.writeFileSync(tmp, buf);
                fs.renameSync(tmp, destPath);
            }
            manifestFiles.push({
                cid,
                family: font.family,
                source: resolved.source,
                archivePath: destPath,
                isArabic: isArabicCatalogFont(font),
            });
            ok++;
        } catch {
            fail++;
        }
        done++;
        renderProgressBar("  [Download]", done, fontsToDownload.length, t0, `${cid} (ok:${ok} fail:${fail})`);
    }
    return manifestFiles;
}

function loadItemsFromBackfillManifest(manifestPath, catById) {
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const baseRoot = raw.outputRoot || path.dirname(manifestPath);
    const items = [];
    let missing = 0;
    for (const entry of raw.files || []) {
        const cid = entry.canonicalId || entry.cid;
        if (!cid) continue;
        const rel = entry.file || entry.destPath || "";
        const candidates = [
            entry.archivePath,
            path.isAbsolute(rel) ? rel : path.join(baseRoot, rel),
            path.join(E_ARCHIVES, rel),
        ].filter(Boolean);
        const found = candidates.find((p) => fs.existsSync(p));
        if (!found) {
            missing++;
            continue;
        }
        const cf = catById.get(cid);
        items.push({
            cid,
            family: entry.family || cf?.family || cid,
            source: entry.source || "local",
            archivePath: found,
            isArabic: cf ? isArabicCatalogFont(cf) : false,
        });
    }
    if (missing > 0) console.log(`[pipeline] Note: ${missing} manifest entries had no file on disk and were skipped.`);
    return items;
}

function loadItemsFromDir(dirPath, catById) {
    const items = [];
    const walk = (cur) => {
        for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
            const full = path.join(cur, ent.name);
            if (ent.isDirectory()) walk(full);
            else if (/\.(zip|rar|7z|tgz|tar\.gz|ttf|otf)$/i.test(ent.name)) {
                const cid = ent.name.replace(/\.(tar\.gz|zip|rar|7z|tgz|ttf|otf)$/i, "");
                const cf = catById.get(cid);
                if (!cf) continue;
                items.push({
                    cid,
                    family: cf.family,
                    source: path.basename(cur),
                    archivePath: full,
                    isArabic: isArabicCatalogFont(cf),
                });
            }
        }
    };
    walk(dirPath);
    return items;
}

async function renderSpecimensDelta(jobs, workersCount, tempRoot, env) {
    if (!jobs.length) return { ok: 0, fail: 0 };
    const t0 = Date.now();
    let nextPtr = 0;
    const batchSize = Math.min(20, Math.max(6, Math.ceil(jobs.length / (workersCount * 3))));
    let okCount = 0;
    let failCount = 0;
    let done = 0;

    const server = http.createServer((req, res) => {
        if (req.method === "GET" && req.url === "/next-batch") {
            const start = nextPtr;
            const end = Math.min(jobs.length, start + batchSize);
            nextPtr = end;
            res.setHeader("Content-Type", "application/json");
            if (start >= jobs.length) {
                res.end(JSON.stringify({ done: true }));
            } else {
                res.end(JSON.stringify({ done: false, items: jobs.slice(start, end) }));
            }
            return;
        }
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
            try {
                const data = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
                if (req.url === "/submit-batch") {
                    let lastCid = "";
                    for (const r of data.results || []) {
                        done++;
                        if (r.ok) okCount++;
                        else failCount++;
                        lastCid = r.cid || lastCid;
                    }
                    renderProgressBar("  [Specimens]", done, jobs.length, t0, `${lastCid} (ok:${okCount})`);
                }
            } catch {}
            res.end('{"ok":true}');
        });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const serverUrl = `http://127.0.0.1:${server.address().port}`;
    const actualWorkers = Math.min(workersCount, Math.max(1, Math.ceil(jobs.length / 8)));
    const procs = [];

    for (let w = 0; w < actualWorkers; w++) {
        const ud = path.join(tempRoot, `spec_electron_${w}`);
        fs.mkdirSync(ud, { recursive: true });
        const child = spawn(process.execPath, [ELECTRON_CLI, SPEC_WORKER_APP, `--user-data-dir=${ud}`], {
            env: { ...env, SPECIMEN_SERVER_URL: serverUrl },
            stdio: ["ignore", "ignore", "pipe"],
        });
        child.stderr.on("data", (d) => {
            const s = d.toString();
            if (/SPEC_WORKER.*Error|ReferenceError|SyntaxError/i.test(s)) process.stderr.write(s);
        });
        procs.push(new Promise((resolve) => child.on("close", resolve)));
    }

    await Promise.all(procs);
    server.close();
    if (done < jobs.length) {
        renderProgressBar("  [Specimens]", jobs.length, jobs.length, t0, `ok:${okCount} fail:${failCount}`);
    }
    return { ok: okCount, fail: failCount };
}

function rebuildShelvesAndPacksInPlace(allFonts, prevPopPacks, nowIso) {
    const nonArabic = allFonts.filter((f) => !isArabicCatalogFont(f));
    const arabicOnly = allFonts.filter((f) => isArabicCatalogFont(f));

    const sortFeat = [...nonArabic].sort((a, b) => (b.popularity?.featuredScore || 0) - (a.popularity?.featuredScore || 0) || (b.popularity?.score || 0) - (a.popularity?.score || 0));
    const sortPop = [...nonArabic].sort((a, b) => (b.popularity?.score || 0) - (a.popularity?.score || 0));
    const sortTrend = [...nonArabic].sort((a, b) => (b.popularity?.trendingScore || 0) - (a.popularity?.trendingScore || 0) || (b.popularity?.score || 0) - (a.popularity?.score || 0));
    const sortArPop = [...arabicOnly].sort((a, b) => (b.popularity?.arabicScore || 0) - (a.popularity?.arabicScore || 0));
    const sortArTrend = [...arabicOnly].sort((a, b) => (b.popularity?.arabicTrendingScore || 0) - (a.popularity?.arabicTrendingScore || 0) || (b.popularity?.arabicScore || 0) - (a.popularity?.arabicScore || 0));

    const pickIds = (arr, n = 36) => arr.slice(0, n).map((f) => f.canonicalId);
    const hasCat = (f, re) => (f.categories || []).some((c) => re.test(String(c)));

    const shelves = {
        ...(prevPopPacks?.shelves || {}),
        popularOverall: pickIds(sortPop, 36),
        trendingGlobal: pickIds(sortTrend, 36),
        featuredGlobal: pickIds(sortFeat, 36),
        popularArabic: pickIds(sortArPop, 36),
        trendingArabic: pickIds(sortArTrend, 36),
        displayHeadlines: pickIds(sortPop.filter((f) => hasCat(f, /display/i)), 36),
        sansSerif: pickIds(sortPop.filter((f) => hasCat(f, /^sans/i)), 36),
        serifEditorial: pickIds(sortPop.filter((f) => hasCat(f, /^serif/i)), 36),
        variableFonts: pickIds(sortPop.filter((f) => f.isVariable), 36),
    };

    const packs = Array.isArray(prevPopPacks?.packs)
        ? prevPopPacks.packs.map((pk) => {
              if (pk.id === "smart-top-25-trending-arabic") return { ...pk, fontIds: shelves.trendingArabic.slice(0, 25), fontCount: Math.min(25, shelves.trendingArabic.length) };
              if (pk.id === "smart-top-25-popular-global") return { ...pk, fontIds: shelves.popularOverall.slice(0, 25), fontCount: Math.min(25, shelves.popularOverall.length) };
              if (pk.id === "smart-variable-power-kit") return { ...pk, fontIds: shelves.variableFonts.slice(0, 25), fontCount: Math.min(25, shelves.variableFonts.length) };
              return pk;
          })
        : [];

    return {
        ...(prevPopPacks || { version: 1 }),
        generatedAt: nowIso,
        shelves,
        packs,
    };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const runTmp = path.join(E_V3_CACHE, "tmp_pipeline", `run_${ts}`);
    fs.mkdirSync(runTmp, { recursive: true });
    fs.mkdirSync(E_ARCHIVES, { recursive: true });

    // Strictly enforce E: drive for all temp/scratch I/O in this process and every child process
    const eEnv = {
        ...process.env,
        TEMP: runTmp,
        TMP: runTmp,
        TMPDIR: runTmp,
        KHOTOTI_ARCHIVES_DIR: E_ARCHIVES,
        KHOTOTI_V3_CACHE_DIR: E_V3_CACHE,
    };
    process.env.TEMP = runTmp;
    process.env.TMP = runTmp;
    process.env.TMPDIR = runTmp;

    const totalT0 = Date.now();
    console.log("====================================================================");
    console.log("  Khototi Fonts — Local E:-Drive Incremental Update Pipeline");
    console.log(`  Temp Root : ${runTmp}`);
    console.log(`  Archives  : ${E_ARCHIVES}`);
    console.log("====================================================================");

    try {
        if (args.checkOnly) {
            const hasR2 = Boolean(
                process.env.R2_ACCOUNT_ID &&
                process.env.R2_BUCKET &&
                process.env.R2_ACCESS_KEY_ID &&
                process.env.R2_SECRET_ACCESS_KEY
            );
            const checks = [
                ["TEMP on E: drive", /^e:\\/i.test(process.env.TEMP || "") && /^e:\\/i.test(process.env.TMP || ""), `${process.env.TEMP}`],
                ["R2 credentials loaded", hasR2, hasR2 ? `bucket=${process.env.R2_BUCKET} prefix=${process.env.R2_PREFIX || "snapshots/v8"}` : "MISSING"],
                ["v3 probe checkpoint", fs.existsSync(V3_CKPT), V3_CKPT],
                ["popularity.js incremental scorer", typeof scoreSingleFontIncremental === "function", "scoreSingleFontIncremental"],
                ["monthly_popularity_refresh.js", fs.existsSync(MONTHLY_POP_JS), MONTHLY_POP_JS],
                ["weekly_ingest_and_rank.js", fs.existsSync(WEEKLY_INGEST_JS), WEEKLY_INGEST_JS],
                ["foundry_enricher.js", typeof resolveFoundryFromMeta === "function", "resolveFoundryFromMeta"],
            ];
            console.log("\n[Self-Check]");
            let failed = false;
            for (const [label, ok, detail] of checks) {
                console.log(`  ${ok ? "[OK]" : "[FAIL]"} ${label}: ${detail}`);
                if (!ok) failed = true;
            }
            if (failed) {
                throw new Error("One or more self-checks failed.");
            }
            console.log("\n[Self-Check] All checks passed.");
            return;
        }

        // STEP 1/6: Pull latest R2 snapshot & _state/
        if (!args.skipPull) {
            console.log("\n[Step 1/6] Pulling latest snapshot & _state/ from Cloudflare R2...");
            await pullSnapshotFromR2(SNAPSHOT_DIR);
            console.log("  -> R2 pull complete (preserving GitHub monthly popularity scores).");
        } else {
            console.log("\n[Step 1/6] Skipping R2 pull (--skip-pull).");
        }

        // Load current catalog snapshot
        let rawCatalog = readJsonGz(CATALOG_PATH);
        let isEnvelope = !Array.isArray(rawCatalog) && Array.isArray(rawCatalog.fonts);
        let allFonts = isEnvelope ? rawCatalog.fonts : rawCatalog;
        let catById = new Map(allFonts.map((f) => [f.canonicalId, f]));

        // STEP 2/6: Fetch & download new fonts OR load backfill manifest/dir
        let deltaItems = [];
        if (args.backfillManifest) {
            console.log(`\n[Step 2/6] Loading backfill manifest: ${args.backfillManifest}`);
            deltaItems = loadItemsFromBackfillManifest(args.backfillManifest, catById);
            console.log(`  -> Loaded ${deltaItems.length} downloaded fonts to process.`);
        } else if (args.fromDir) {
            console.log(`\n[Step 2/6] Scanning local folder: ${args.fromDir}`);
            deltaItems = loadItemsFromDir(args.fromDir, catById);
            console.log(`  -> Matched ${deltaItems.length} fonts from folder.`);
        } else {
            console.log("\n[Step 2/6] Fetching new fonts from 4 sources (weekly_ingest_and_rank.js)...");
            const beforeIds = new Set(allFonts.map((f) => f.canonicalId));
            const wArgs = [WEEKLY_INGEST_JS];
            if (args.limit > 0) wArgs.push(`--limit=${args.limit}`);
            await runCmd(process.execPath, wArgs, eEnv, { stream: true });

            rawCatalog = readJsonGz(CATALOG_PATH);
            isEnvelope = !Array.isArray(rawCatalog) && Array.isArray(rawCatalog.fonts);
            allFonts = isEnvelope ? rawCatalog.fonts : rawCatalog;
            catById = new Map(allFonts.map((f) => [f.canonicalId, f]));
            const newlyAdded = allFonts.filter((f) => !beforeIds.has(f.canonicalId));
            console.log(`  -> Newly added canonical fonts: ${newlyAdded.length}`);
            if (newlyAdded.length === 0) {
                if (args.fullPopularity) {
                    console.log("\n[pipeline] 0 new fonts added; running full-catalog popularity refresh (--full-popularity)...");
                    await runCmd(process.execPath, [MONTHLY_POP_JS], eEnv, { stream: true });
                    console.log("  -> Running verify_snapshots.js...");
                    await runCmd(process.execPath, [VERIFY_JS], eEnv, { stream: true });
                    if (args.uploadR2) {
                        console.log("\n[pipeline] Uploading updated snapshot & _state/ to Cloudflare R2...");
                        await uploadSnapshotDirToR2(SNAPSHOT_DIR);
                        await uploadStateFilesToR2(SNAPSHOT_DIR);
                    }
                    return;
                }
                console.log("\n[pipeline] Catalog is already up to date (0 new fonts). Done!");
                return;
            }
            const dateTag = new Date().toISOString().slice(0, 10);
            const batchDir = path.join(E_ARCHIVES, "batches", dateTag);
            deltaItems = await downloadNewFontsBatch(newlyAdded, batchDir);
            console.log(`  -> Downloaded ${deltaItems.length}/${newlyAdded.length} archives to ${batchDir}`);
        }

        if (deltaItems.length === 0) {
            console.log("\n[pipeline] No font archives available to process. Exiting cleanly.");
            return;
        }

        const deltaIds = deltaItems.map((it) => it.cid);
        const deltaIdsPath = path.join(runTmp, "delta_ids.json");
        const itemsJsonPath = path.join(runTmp, "delta_items.json");
        const procOutPath = path.join(runTmp, "delta_processed.json");
        fs.writeFileSync(deltaIdsPath, JSON.stringify(deltaIds));
        fs.writeFileSync(itemsJsonPath, JSON.stringify(deltaItems));

        // STEP 3/6: Unpack on E:, geometry, mono/symbol patch & WOFF2 previews
        const beforePreviewFiles = new Set(
            fs.existsSync(PREVIEWS_DIR) ? fs.readdirSync(PREVIEWS_DIR).filter((n) => n.endsWith(".woff2")) : []
        );
        console.log(`\n[Step 3/6] Unpacking, geometry analysis, mono/symbol patch & WOFF2 previews (${deltaItems.length} fonts on E:)...`);
        const s3T0 = Date.now();
        await runCmd(
            "python",
            [
                PROCESS_DELTA_PY,
                "--items-json", itemsJsonPath,
                "--tmp-root", runTmp,
                "--previews-dir", PREVIEWS_DIR,
                "--out-json", procOutPath,
                "--workers", String(args.workers),
            ],
            eEnv,
            {
                onStdoutLine: (line) => {
                    if (line.startsWith("PROG ")) {
                        try {
                            const p = JSON.parse(line.slice(5));
                            renderProgressBar("  [Geo+WOFF2]", p.done, p.total, s3T0, `${p.cid} (ok:${p.ok} fail:${p.fail})`);
                        } catch {}
                    } else if (line.startsWith("DONE ")) {
                        console.log(`  -> ${line}`);
                    }
                },
            }
        );

        const procMap = JSON.parse(fs.readFileSync(procOutPath, "utf8"));
        const deltaMetrics = {};
        const deltaPatch = {};
        const specJobs = [];
        for (const it of deltaItems) {
            const r = procMap[it.cid];
            if (!r) continue;
            if (r.metrics) deltaMetrics[it.cid] = r.metrics;
            if (r.patch) deltaPatch[it.cid] = r.patch;
            if (r.specimenFontPath && fs.existsSync(r.specimenFontPath)) {
                specJobs.push({
                    idx: specJobs.length,
                    cid: it.cid,
                    fontPath: r.specimenFontPath,
                    scriptHint: r.scriptHint || "Latin",
                    outPath: path.join(runTmp, "specimens", `${it.cid}.png`),
                });
            }
        }
        const deltaMetricsPath = path.join(runTmp, "delta_metrics.json");
        const deltaPatchPath = path.join(runTmp, "delta_patch.json");
        fs.writeFileSync(deltaMetricsPath, JSON.stringify(deltaMetrics));
        fs.writeFileSync(deltaPatchPath, JSON.stringify(deltaPatch));

        // STEP 4/6: HarfBuzz specimens + RTX 4070 DINOv2/SigLIP2 + v3 probe inference
        let predMap = {};
        if (!args.skipVision) {
            console.log(`\n[Step 4/6] Rendering ${specJobs.length} HarfBuzz specimens & running RTX 4070 v3 tagging...`);
            await renderSpecimensDelta(specJobs, args.workers, runTmp, eEnv);

            const visionManifest = specJobs
                .filter((j) => fs.existsSync(j.outPath))
                .map((j) => ({ canonicalId: j.cid, absSpecimenPath: j.outPath }));

            const visManifestPath = path.join(runTmp, "delta_vision_manifest.json");
            const visBinPath = path.join(runTmp, "delta_emb.bin");
            const visIdsPath = path.join(runTmp, "delta_emb_ids.json");
            const visSigPath = path.join(runTmp, "delta_siglip2.json");
            const predOutPath = path.join(runTmp, "delta_v3_predictions.json");
            fs.writeFileSync(visManifestPath, JSON.stringify(visionManifest));

            if (visionManifest.length > 0) {
                console.log(`  -> Running DINOv2 + SigLIP2 on ${visionManifest.length} specimens (RTX 4070)...`);
                await runCmd(
                    "python",
                    [
                        EMBED_VISION_PY,
                        "--manifest", visManifestPath,
                        "--bin-out", visBinPath,
                        "--ids-out", visIdsPath,
                        "--scores-out", visSigPath,
                        "--batch-size", String(args.batchSize),
                    ],
                    eEnv,
                    { stream: true }
                );
            }

            console.log(`  -> Running saved v3 probe ensemble inference (${path.basename(V3_CKPT)})...`);
            await runCmd(
                "python",
                [
                    PREDICT_DELTA_PY,
                    "--delta-ids", deltaIdsPath,
                    "--delta-metrics", deltaMetricsPath,
                    "--delta-patch", deltaPatchPath,
                    "--delta-emb-bin", visionManifest.length > 0 ? visBinPath : "",
                    "--delta-emb-ids", visionManifest.length > 0 ? visIdsPath : "",
                    "--delta-siglip2", visionManifest.length > 0 ? visSigPath : "",
                    "--catalog", CATALOG_PATH,
                    "--ckpt", V3_CKPT,
                    "--zstats-cache", path.join(E_V3_CACHE, "siglip2_zstats_v3.json"),
                    "--geo-cuts-cache", path.join(E_V3_CACHE, "geo_cuts_v2.json"),
                    "--out", predOutPath,
                ],
                eEnv,
                { stream: true }
            );
            predMap = JSON.parse(fs.readFileSync(predOutPath, "utf8"));
        } else {
            console.log("\n[Step 4/6] Skipping vision tagging (--skip-vision).");
        }

        // STEP 6a (before CNN embeddings): Patch delta fonts in catalog_master.json.gz
        console.log("\n[Step 5/6] Patching delta v3 metadata & appending 128-byte CNN embeddings...");
        const deltaSet = new Set(deltaIds);
        const nonDeltaPopBefore = new Map();
        for (const f of allFonts) {
            if (!deltaSet.has(f.canonicalId)) {
                nonDeltaPopBefore.set(f.canonicalId, JSON.stringify(f.popularity || {}));
            }
        }

        const { masterCat, verifiedIndex: enrichedVerifiedIndex, fiuCache } = loadFoundryCaches();
        let upgradedCount = 0;
        let upgradedPreviews = 0;
        let upgradedAr = 0;
        let upgradedFoundries = 0;
        for (const f of allFonts) {
            if (!deltaSet.has(f.canonicalId)) continue;
            const pr = procMap[f.canonicalId];
            const pd = predMap[f.canonicalId];
            if (!pr && !pd) continue;

            if (pr?.previewWoff2) {
                f.previewWoff2 = pr.previewWoff2;
                upgradedPreviews++;
            }
            if (Array.isArray(pr?.weightManifest) && pr.weightManifest.length > 0) {
                f.weightManifest = pr.weightManifest;
            }
            if (pr?.stylesCount) f.stylesCount = pr.stylesCount;
            if (typeof pr?.isVariable === "boolean") f.isVariable = pr.isVariable;

            if (pd) {
                if (Array.isArray(pd.categories) && pd.categories.length > 0) f.categories = pd.categories;
                if ("subStyle" in pd) f.subStyle = pd.subStyle;
                if (Array.isArray(pd.tags)) f.tags = pd.tags;
                if (Array.isArray(pd.arabicStyles)) f.arabicStyles = pd.arabicStyles;
                for (const k of [
                    "xHeight", "xHeightRatio", "xHeightBasis",
                    "contrast", "contrastRatio", "visualWeight",
                    "weightMin", "weightMax", "widthMin", "widthMax",
                    "stylesCount", "isVariable", "hasItalic", "features",
                ]) {
                    if (pd[k] !== undefined && pd[k] !== null) f[k] = pd[k];
                }
                if (pd.supportsArabic) {
                    const scripts = new Set(f.scripts || []);
                    scripts.add("Arabic");
                    f.scripts = Array.from(scripts).sort();
                    upgradedAr++;
                }
            } else if (pr?.metrics?.ok) {
                const m = pr.metrics;
                for (const k of ["xHeightRatio", "xHeightBasis", "contrastRatio", "visualWeight", "weightMin", "weightMax", "hasItalic", "features"]) {
                    if (m[k] !== undefined && m[k] !== null) f[k] = m[k];
                }
            }
            const foundryRec = resolveFoundryFromMeta({
                fam: f,
                meta: pr?.fontMeta || null,
                masterCat,
                verifiedIndex: enrichedVerifiedIndex,
                fiuCache,
            });
            if (applyFoundryEnrichmentToFont(f, foundryRec)) upgradedFoundries++;
            upgradedCount++;
        }

        // Write patched catalog so append_embeddings_delta.js reads the newly generated local .woff2 previews
        const nowIso = new Date().toISOString();
        const catMetaPre = writeJsonGzAtomic(CATALOG_PATH, isEnvelope ? { ...rawCatalog, generatedAt: nowIso, totalFonts: allFonts.length, fonts: allFonts } : allFonts);

        // Append CNN visual embeddings for delta fonts ONLY
        await runCmd(
            process.execPath,
            [APPEND_EMB_JS, `--ids-file=${deltaIdsPath}`, `--workers=${args.workers}`, `--temp-root=${runTmp}`],
            eEnv,
            { stream: true }
        );

        // STEP 6/6: Score ONLY delta fonts with their real metadata, preserve non-delta scores, rebuild foundries/packs/manifest
        console.log("\n[Step 6/6] Re-ranking ONLY delta fonts, rebuilding foundries/packs/manifest & verifying...");
        const cachedSignals = loadCachedRankingSignals();
        const existingIconByKey = buildLatinIconLookup(allFonts.filter((f) => !deltaSet.has(f.canonicalId)));
        let rerankedDelta = 0;
        for (const f of allFonts) {
            if (!deltaSet.has(f.canonicalId)) continue;
            const scored = scoreSingleFontIncremental({
                font: f,
                cachedSignals,
                nowIso,
                existingIconByKey,
                adaptiveWindowMonths: 48,
            });
            if (scored) {
                f.popularity = {
                    ...scored,
                    firstSeenAt: f.popularity?.firstSeenAt || nowIso,
                };
                rerankedDelta++;
            }
        }

        // Assert ALL non-delta fonts kept their exact popularity scores untouched
        for (const f of allFonts) {
            if (deltaSet.has(f.canonicalId)) continue;
            const prevJson = nonDeltaPopBefore.get(f.canonicalId);
            const curJson = JSON.stringify(f.popularity || {});
            if (prevJson !== curJson) {
                throw new Error(`CRITICAL: Non-delta font ${f.canonicalId} popularity mutated!`);
            }
        }

        // Recompute rankOverall and rankArabic cleanly without altering score fields
        const nonArabicSorted = allFonts
            .filter((f) => !isArabicCatalogFont(f))
            .sort((a, b) => (b.popularity?.featuredScore || 0) - (a.popularity?.featuredScore || 0) || (b.popularity?.score || 0) - (a.popularity?.score || 0));
        nonArabicSorted.forEach((f, idx) => {
            if (!f.popularity) f.popularity = {};
            f.popularity.rankOverall = idx + 1;
            f.popularity.rankArabic = null;
        });
        const arabicSorted = allFonts
            .filter((f) => isArabicCatalogFont(f))
            .sort((a, b) => (b.popularity?.arabicFeaturedScore || 0) - (a.popularity?.arabicFeaturedScore || 0) || (b.popularity?.arabicScore || 0) - (a.popularity?.arabicScore || 0));
        arabicSorted.forEach((f, idx) => {
            if (!f.popularity) f.popularity = {};
            f.popularity.rankArabic = idx + 1;
        });

        const prevPopPacks = fs.existsSync(POP_PACKS_PATH) ? readJsonGz(POP_PACKS_PATH) : { version: 1, shelves: {}, packs: [] };
        const nextPopPacks = rebuildShelvesAndPacksInPlace(allFonts, prevPopPacks, nowIso);
        const verifiedIndex = fs.existsSync(VERIFIED_FOUNDRIES_PATH) ? JSON.parse(fs.readFileSync(VERIFIED_FOUNDRIES_PATH, "utf8")) : null;
        const nextFoundryDb = buildFoundryDbPayload(allFonts, verifiedIndex);

        const catalogMeta = writeJsonGzAtomic(CATALOG_PATH, isEnvelope ? { ...rawCatalog, generatedAt: nowIso, totalFonts: allFonts.length, fonts: allFonts } : allFonts);
        const popPacksMeta = writeJsonGzAtomic(POP_PACKS_PATH, nextPopPacks);
        const foundryDbMeta = writeJsonGzAtomic(FOUNDRY_DB_PATH, nextFoundryDb);

        // Update manifest.json preserving postersIndex & updated embeddings checksums
        const afterPreviewFiles = fs.existsSync(PREVIEWS_DIR)
            ? fs.readdirSync(PREVIEWS_DIR).filter((n) => n.endsWith(".woff2"))
            : [];
        const newWoff2Count = afterPreviewFiles.filter((n) => !beforePreviewFiles.has(n)).length;
        const prevManifest = fs.existsSync(MANIFEST_PATH) ? JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) : {};
        const nextManifest = {
            ...prevManifest,
            snapshotId: makeSnapshotId(nowIso),
            generatedAt: nowIso,
            counts: {
                ...(prevManifest.counts || {}),
                canonicalFonts: allFonts.length,
                arabicFonts: arabicSorted.length,
                foundries: nextFoundryDb.totalFoundries,
                packs: Array.isArray(nextPopPacks.packs) ? nextPopPacks.packs.length : (prevManifest.counts?.packs || 0),
                woff2Previews: (prevManifest.counts?.woff2Previews || 0) + newWoff2Count,
            },
            files: {
                ...(prevManifest.files || {}),
                catalogMaster: {
                    ...((prevManifest.files && prevManifest.files.catalogMaster) || {}),
                    file: catalogMeta.file,
                    bytes: catalogMeta.bytes,
                    rawBytes: catalogMeta.rawBytes,
                    sha256: catalogMeta.sha256,
                },
                popularityAndPacks: {
                    file: popPacksMeta.file,
                    bytes: popPacksMeta.bytes,
                    rawBytes: popPacksMeta.rawBytes,
                    sha256: popPacksMeta.sha256,
                },
                foundryDb: {
                    file: foundryDbMeta.file,
                    bytes: foundryDbMeta.bytes,
                    rawBytes: foundryDbMeta.rawBytes,
                    sha256: foundryDbMeta.sha256,
                },
            },
            checksums: {
                ...(prevManifest.checksums || {}),
                "catalog_master.json.gz": catalogMeta.sha256,
                "popularity_and_packs.json.gz": popPacksMeta.sha256,
                "foundry_db.json.gz": foundryDbMeta.sha256,
            },
        };
        const manTmp = `${MANIFEST_PATH}.tmp`;
        fs.writeFileSync(manTmp, JSON.stringify(nextManifest, null, 2));
        fs.renameSync(manTmp, MANIFEST_PATH);

        if (args.fullPopularity) {
            console.log("  -> Running full-catalog popularity refresh (monthly_popularity_refresh.js)...");
            await runCmd(process.execPath, [MONTHLY_POP_JS], eEnv, { stream: true });
        }

        const buildPairingsJs = path.join(__dirname, "build_pairings_graph.js");
        if (fs.existsSync(buildPairingsJs) && (process.argv.includes("--rebuild-pairings") || fs.existsSync(path.join(SNAPSHOT_DIR, "pairings_graph.json.gz")))) {
            console.log("  -> Refreshing pairings_graph.json.gz...");
            await runCmd(process.execPath, [buildPairingsJs, "--update-manifest"], eEnv, { stream: true });
        }

        // Run verify_snapshots.js
        console.log("  -> Running verify_snapshots.js...");
        await runCmd(process.execPath, [VERIFY_JS], eEnv, { stream: true });

        if (args.uploadR2) {
            console.log("\n[pipeline] Uploading updated snapshot, delta previews, embeddings & _state/ to Cloudflare R2...");
            await uploadSnapshotDirToR2(SNAPSHOT_DIR);
            await uploadStateFilesToR2(SNAPSHOT_DIR);
        }

        const elapsedSec = ((Date.now() - totalT0) / 1000).toFixed(1);
        console.log("\n====================================================================");
        console.log("  PIPELINE COMPLETE");
        console.log(`  Delta processed : ${upgradedCount} / ${deltaItems.length}`);
        console.log(`  Local .woff2    : ${upgradedPreviews}`);
        console.log(`  Arabic detected : ${upgradedAr}`);
        console.log(`  Foundries enr.  : ${upgradedFoundries}`);
        console.log(`  Delta re-ranked : ${rerankedDelta} (non-delta untouched: ${nonDeltaPopBefore.size})`);
        console.log(`  Total time      : ${elapsedSec}s`);
        console.log(`  Uploaded to R2  : ${args.uploadR2 ? "YES" : "NO (local only)"}`);
        console.log("====================================================================");
    } finally {
        if (!args.keepTmp) {
            try {
                fs.rmSync(runTmp, { recursive: true, force: true });
            } catch {}
        }
    }
}

main().catch((err) => {
    console.error("\n[local_new_fonts_pipeline] FATAL:", err?.message || err);
    process.exit(1);
});
