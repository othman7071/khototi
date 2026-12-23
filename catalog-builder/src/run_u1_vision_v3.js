#!/usr/bin/env node
"use strict";

/**
 * Phase U1 — Streaming Electron/HarfBuzz Specimen Renderer + DINOv2 + SigLIP2 Orchestrator.
 *
 * Modes:
 *   --pilot          Select 200 diverse fonts (Monospace, Symbol/Icon, Arabic across styles,
 *                    Art Deco, Horror, Graffiti, Inline, Comic, Slab, Western, Sports,
 *                    Blackletter, Brush, Grunge, Signature, Retro, Tech, Condensed, Luxury,
 *                    Clean Sans, Editorial Serif). Saves pilot specimens to
 *                    catalog-builder/cache/specimens_u1_pilot/ (never deletes existing
 *                    catalog-builder/cache/specimens/ PNGs) and generates
 *                    docs/metadata/review_u1_siglip2.html.
 *   (default full)   Streams all ~61.4k resolvable fonts in resumable chunks of 1,000,
 *                    reusing catalog-builder/cache/specimens/ PNGs and rendering missing
 *                    PNGs into E:\Othman\khototi_v3_cache\tmp_chunk_* (deleted right after
 *                    embedding each chunk). Supports PAUSE_U1 file and Ctrl+C graceful stop.
 *
 * Extra flags:
 *   --render-only      Build manifest, run deterministic mono/symbol patch, and render
 *                      specimens without invoking GPU embedder (offline pre-flight).
 *   --allow-download   Forward --allow-download to embed_vision_v3.py (explicit user approval).
 *   --workers=4        Headless Electron HarfBuzz worker count (default 4).
 *   --batch-size=32    CUDA GPU batch size (default 32).
 *   --chunk-size=1000  Fonts per streaming chunk in full mode (default 1000).
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const http = require("http");
const { spawn, execFileSync } = require("child_process");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const SNAPSHOT_DIR = path.join(ROOT_DIR, "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOT_DIR, "catalog_master.json.gz");
const METRICS_V2_PATH = path.join(SNAPSHOT_DIR, "font_metrics_v2.json");
const VLM_V2_PATH = path.join(SNAPSHOT_DIR, "vlm_labels_v2.jsonl");
const EXISTING_SPECIMENS_DIR = path.join(ROOT_DIR, "catalog-builder", "cache", "specimens");
const PILOT_SPECIMENS_DIR = path.join(ROOT_DIR, "catalog-builder", "cache", "specimens_u1_pilot");
const V3_CACHE_DIR = process.env.KHOTOTI_V3_CACHE_DIR || "E:\\Othman\\khototi_v3_cache";
const ELECTRON_CLI = path.join(ROOT_DIR, "font-vault", "node_modules", "electron", "cli.js");
const WORKER_APP_DIR = path.join(__dirname, "specimen_worker_app");
const EMBED_PY_PATH = path.join(__dirname, "embed_vision_v3.py");
const PATCH_JS_PATH = path.join(__dirname, "run_patch_mono_symbol_v3.js");
const SEVEN_ZIP_EXE = "C:\\Program Files\\7-Zip\\7z.exe";
const VAULT_DB_PATH = path.join(process.env.APPDATA || "", "AdobeFontVault", "vault_db.json");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const PAUSE_FILE = path.join(ROOT_DIR, "catalog-builder", "cache", "PAUSE_U1");

let stopRequested = false;
process.on("SIGINT", () => {
    if (stopRequested) process.exit(130);
    stopRequested = true;
    console.log("\n[u1-run] Pause requested — finishing current chunk and saving...");
});
process.on("SIGTERM", () => {
    stopRequested = true;
});

function getArg(name, fallback = "") {
    const prefix = `--${name}=`;
    const hit = process.argv.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : fallback;
}

function normKey(str) {
    return String(str || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
}

function buildVaultFaceMap() {
    const byCid = new Map();
    const byNorm = new Map();
    if (!fs.existsSync(VAULT_DB_PATH)) return { byCid, byNorm };
    try {
        const vdb = JSON.parse(fs.readFileSync(VAULT_DB_PATH, "utf8"));
        for (const fam of vdb.families || []) {
            const faces = (fam.faces || []).filter((fc) => fc && fc.file_path && fs.existsSync(fc.file_path));
            if (!faces.length) continue;
            if (fam.canonicalId && !byCid.has(fam.canonicalId)) byCid.set(fam.canonicalId, faces);
            const nk = normKey(fam.family);
            if (nk && !byNorm.has(nk)) byNorm.set(nk, faces);
        }
    } catch {}
    return { byCid, byNorm };
}

function pickBestFacePath(pathsList) {
    if (!pathsList || !pathsList.length) return "";
    const scored = pathsList.map((p) => {
        const b = path.basename(p).toLowerCase();
        let score = 10;
        if (/variable|vf\b/.test(b)) score -= 5;
        if (/regular|roman|normal|book/.test(b)) score -= 4;
        if (/italic|oblique/.test(b)) score += 6;
        if (/thin|hairline|black|heavy|condensed/.test(b)) score += 2;
        if (/\.(ttf|otf)$/i.test(b)) score -= 1;
        return { p, score };
    });
    scored.sort((a, b) => a.score - b.score || a.p.length - b.p.length);
    return scored[0].p;
}

function collectFontFiles(dir) {
    const out = [];
    const walk = (cur) => {
        for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
            if (ent.isDirectory()) {
                if (ent.name.toLowerCase() === "__macosx") continue;
                walk(path.join(cur, ent.name));
            } else if (!ent.name.startsWith("._") && /\.(ttf|otf)$/i.test(ent.name)) {
                out.push(path.join(cur, ent.name));
            }
        }
    };
    walk(dir);
    return out;
}

function materializeFontFile(item, vaultMap, tmpRoot) {
    const cid = item.cid;
    const nk = normKey(item.family);
    const vaultFaces = vaultMap.byCid.get(cid) || (nk ? vaultMap.byNorm.get(nk) : null);
    if (vaultFaces && vaultFaces.length > 0) {
        const chosen = pickBestFacePath(vaultFaces.map((fc) => fc.file_path));
        if (chosen && fs.existsSync(chosen)) return { fontPath: chosen };
    }

    const src = item.resolvedFrom || "";
    if (src && fs.existsSync(src) && /\.(ttf|otf)$/i.test(src)) {
        return { fontPath: src };
    }

    let archPath = src && fs.existsSync(src) ? src : "";
    if (!archPath) {
        for (const sub of ["vk_topic", "fontshub", "dafontfile"]) {
            for (const ext of [".zip", ".rar", ".7z", ".ttf", ".otf"]) {
                const cand = path.join(ARCHIVES_ROOT, sub, `${cid}${ext}`);
                if (fs.existsSync(cand)) {
                    archPath = cand;
                    break;
                }
            }
            if (archPath) break;
        }
    }
    if (!archPath) return { fontPath: "" };
    if (/\.(ttf|otf)$/i.test(archPath)) return { fontPath: archPath };

    const tmpDir = fs.mkdtempSync(path.join(tmpRoot, `${cid.slice(0, 20)}_`));
    const pws = /dafontfile/i.test(archPath) ? ["dafontfile.org", ""] : ["", "dafontfile.org"];
    for (const pw of pws) {
        try {
            execFileSync(SEVEN_ZIP_EXE, ["x", "-y", "-bd", `-p${pw}`, `-o${tmpDir}`, archPath], {
                stdio: "ignore",
                timeout: 45000,
            });
            const found = collectFontFiles(tmpDir);
            if (found.length > 0) {
                return { fontPath: pickBestFacePath(found) };
            }
        } catch {}
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { fontPath: "" };
}

function loadVlmLabelsMap() {
    const map = new Map();
    if (!fs.existsSync(VLM_V2_PATH)) return map;
    const lines = fs.readFileSync(VLM_V2_PATH, "utf8").split(/\r?\n/);
    for (const ln of lines) {
        if (!ln.trim()) continue;
        try {
            const obj = JSON.parse(ln);
            if (obj && obj.canonicalId) map.set(obj.canonicalId, obj);
        } catch {}
    }
    return map;
}

function selectPilot200(fonts, metricsV2, vlmMap) {
    const resolvable = fonts.filter((f) => Boolean(metricsV2[f.canonicalId]?.ok));
    const byCid = new Map(resolvable.map((f) => [f.canonicalId, f]));

    const picked = [];
    const used = new Set();

    const add = (f, bucket) => {
        if (!f || used.has(f.canonicalId)) return false;
        used.add(f.canonicalId);
        picked.push({ font: f, bucket });
        return true;
    };

    const pickByPred = (bucket, maxN, pred) => {
        const pool = resolvable.filter((f) => !used.has(f.canonicalId) && pred(f, metricsV2[f.canonicalId], vlmMap.get(f.canonicalId)));
        // Prefer slightly higher popularity or already-rendered specimens for deterministic readability, stratified
        pool.sort((a, b) => (b.popularity?.score || 0) - (a.popularity?.score || 0));
        let added = 0;
        const step = pool.length > maxN * 2 ? Math.max(1, Math.floor(pool.length / (maxN * 2))) : 1;
        for (let i = 0; i < pool.length && added < maxN; i += step) {
            if (add(pool[i], bucket)) added++;
        }
        // Top up from start if stride missed target
        for (let i = 0; i < pool.length && added < maxN; i++) {
            if (add(pool[i], bucket)) added++;
        }
        return added;
    };

    const famMatch = (f, re) => re.test(String(f.family || "")) || re.test(String(f.canonicalId || ""));
    const catMatch = (f, re) => (f.categories || []).some((c) => re.test(c));
    const vlmHasTag = (v, tag) => Boolean(v && Array.isArray(v.tags) && v.tags.includes(tag));

    // 1. Known Monospace (14)
    const flagshipMono = [
        "jetbrains-mono", "fira-code", "source-code-pro", "ibm-plex-mono",
        "roboto-mono", "space-mono", "ubuntu-mono", "inconsolata",
        "courier-prime", "cascadia-code", "anonymous-pro", "pt-mono",
    ];
    for (const cid of flagshipMono) add(byCid.get(cid), "known_mono");
    pickByPred("known_mono", Math.max(0, 14 - picked.filter((x) => x.bucket === "known_mono").length), (f) =>
        !famMatch(f, /monogram/i) && (catMatch(f, /mono/i) || famMatch(f, /\b(mono|code|courier|typewriter|console|terminal)\b/i))
    );

    // 2. Known Symbol & Icon / Dingbats (12)
    pickByPred("known_symbol", 6, (f) =>
        famMatch(f, /(dingbat|wingding|webding|ornament|symbol|icon|pictog|silhouett|border)/i) &&
        !famMatch(f, /marjorie/i)
    );
    pickByPred("known_symbol", 6, (f, m) =>
        (Boolean(m.isBrokenOrSymbol) || catMatch(f, /symbol|icon|dingbat/i)) &&
        !famMatch(f, /^noto sans (jp|kr|sc|tc|hebrew|thai|khmer)/i)
    );

    // 3. Arabic diverse styles (24)
    const flagshipAr = [
        "alan-sans", "amiri", "cairo", "tajawal", "noto-naskh-arabic",
        "noto-kufi-arabic", "noto-nastaliq-urdu", "aref-ruqaa", "reem-kufi",
        "ibm-plex-sans-arabic", "readex-pro", "scheherazade-new", "lalezar",
        "rakkas", "gulzar", "el-messiri", "changa", "almarai", "lemonada",
        "alexandria", "katibeh", "jomhuria", "mirza", "vazirmatn",
    ];
    for (const cid of flagshipAr) {
        if (picked.filter((x) => x.bucket === "arabic").length >= 24) break;
        add(byCid.get(cid), "arabic");
    }
    pickByPred("arabic", Math.max(0, 24 - picked.filter((x) => x.bucket === "arabic").length), (f, m) =>
        Boolean(m.supportsArabic)
    );

    // 4. Expressive, Niche & Core Editorial/UI Tags (total = 150 -> grand total = 200)
    pickByPred("art_deco", 9, (f, _m, v) => vlmHasTag(v, "Art Deco") || famMatch(f, /(deco|gatsby|metropolis|broadway|nouveau)/i));
    pickByPred("horror_dark", 9, (f, _m, v) => vlmHasTag(v, "Horror & Dark") || famMatch(f, /(horror|spooky|creep|blood|zombie|scary|ghost|haunt|vampir|terror|monster)/i));
    pickByPred("graffiti_street", 9, (f, _m, v) => vlmHasTag(v, "Graffiti & Street") || famMatch(f, /(graffiti|street|urban|spray|wildstyle|hiphop|vandal|tagger)/i));
    pickByPred("inline_shaded", 9, (f, _m, v) => vlmHasTag(v, "Inline & Shaded") || famMatch(f, /(inline|outline|shadow|shaded|3d|extrude|bevel|hollow)/i));
    pickByPred("comic_bubble", 9, (f, _m, v) => vlmHasTag(v, "Comic & Bubble") || famMatch(f, /(comic|cartoon|bubble|manga|balloon|toon|superhero)/i));
    pickByPred("western_slab", 8, (f, _m, v) => vlmHasTag(v, "Western & Slab") || famMatch(f, /(western|cowboy|rodeo|saloon|wanted|tuscan|frontier|ranch)/i));
    pickByPred("sports_college", 8, (f, _m, v) => vlmHasTag(v, "Sports & College") || famMatch(f, /(varsity|college|athletic|sport|jersey|stadium|campus|collegiate)/i));
    pickByPred("slab_serif", 7, (f) => catMatch(f, /slab/i) || famMatch(f, /\bslab\b/i));
    pickByPred("blackletter", 8, (f) => catMatch(f, /blackletter/i) || famMatch(f, /(blackletter|fraktur|old\s*english|textura|medieval)/i));
    pickByPred("brush_marker", 8, (f, _m, v) => vlmHasTag(v, "Brush & Marker") || famMatch(f, /(brush|marker|drybrush|sharpie)/i));
    pickByPred("grunge_distressed", 8, (f, _m, v) => vlmHasTag(v, "Grunge & Distressed") || famMatch(f, /(grunge|distress|rough|worn|erod|scratch|rust|stamp|punk)/i));
    pickByPred("signature_wedding", 8, (f, _m, v) => vlmHasTag(v, "Signature & Wedding") || famMatch(f, /(signature|wedding|autograph|bridal)/i));
    pickByPred("retro_vintage", 7, (f, _m, v) => vlmHasTag(v, "Retro & Vintage") || famMatch(f, /(retro|vintage|groovy|70s|80s|nostalg|diner)/i));
    pickByPred("tech_futuristic", 7, (f, _m, v) => vlmHasTag(v, "Tech & Futuristic") || famMatch(f, /(cyber|futur|tech|sci[\s-]*fi|pixel|digital|robot|mech)/i));
    pickByPred("rounded_playful", 7, (f, _m, v) => vlmHasTag(v, "Rounded & Soft") || vlmHasTag(v, "Playful & Kids") || famMatch(f, /(round|soft|kids|playful|cute|bouncy)/i));
    pickByPred("condensed_compact", 7, (f, m, v) => vlmHasTag(v, "Condensed & Compact") || (m.widthRatio !== null && m.widthRatio < 0.45) || famMatch(f, /(condensed|narrow|compressed)/i));
    pickByPred("luxury_serif", 7, (f, m, v) => vlmHasTag(v, "Luxury & Elegant") || (catMatch(f, /^serif$/i) && m.contrast === 3));
    pickByPred("clean_sans", 8, (f, _m, v) => vlmHasTag(v, "UI & Minimal") || catMatch(f, /sans/i));
    pickByPred("editorial_serif", 7, (f, _m, v) => vlmHasTag(v, "Body & Editorial") || catMatch(f, /^serif$/i));

    // Top up to exact 200 if any bucket had fewer matches
    if (picked.length < 200) {
        pickByPred("diverse_fill", 200 - picked.length, () => true);
    }

    return picked.slice(0, 200);
}

async function renderJobsViaElectron(jobs, workersCount) {
    if (!jobs.length) return { ok: 0, fail: 0, elapsedSec: 0 };
    const t0 = Date.now();
    let nextPtr = 0;
    const batchSize = Math.min(25, Math.max(8, Math.ceil(jobs.length / (workersCount * 3))));
    let okCount = 0;
    let failCount = 0;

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
                    for (const r of data.results || []) {
                        if (r.ok) okCount++;
                        else failCount++;
                    }
                } else if (req.url === "/error") {
                    console.error("[u1-render][SPEC_ERR]", data.error);
                }
            } catch {}
            res.end('{"ok":true}');
        });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const serverUrl = `http://127.0.0.1:${server.address().port}`;

    const procs = [];
    const actualWorkers = Math.min(workersCount, Math.max(1, Math.ceil(jobs.length / 8)));
    for (let w = 0; w < actualWorkers; w++) {
        const child = spawn(process.execPath, [ELECTRON_CLI, WORKER_APP_DIR], {
            env: { ...process.env, SPECIMEN_SERVER_URL: serverUrl },
            stdio: ["ignore", "pipe", "pipe"],
        });
        child.stderr.on("data", (d) => {
            const s = d.toString();
            if (/SPEC_WORKER|Error|SyntaxError/i.test(s)) process.stderr.write(s);
        });
        procs.push(new Promise((resolve) => child.on("close", resolve)));
    }
    await Promise.all(procs);
    server.close();
    const elapsedSec = Math.max(0.01, (Date.now() - t0) / 1000);
    return { ok: okCount, fail: failCount, elapsedSec };
}

class PersistentEmbedWorker {
    constructor(argsList) {
        this.proc = spawn("python", [EMBED_PY_PATH, ...argsList, "--worker"], {
            stdio: ["pipe", "pipe", "inherit"],
        });
        this.buf = "";
        this.waiters = [];
        this.proc.stdout.on("data", (chunk) => {
            this.buf += chunk.toString("utf8");
            let idx;
            while ((idx = this.buf.indexOf("\n")) >= 0) {
                const line = this.buf.slice(0, idx).trim();
                this.buf = this.buf.slice(idx + 1);
                if (!line) continue;
                try {
                    const obj = JSON.parse(line);
                    const w = this.waiters.shift();
                    if (w) w.resolve(obj);
                } catch {}
            }
        });
        this.proc.on("exit", (code) => {
            while (this.waiters.length) {
                const w = this.waiters.shift();
                w.reject(new Error(`embed_vision_v3.py exited with code ${code}`));
            }
        });
    }
    _nextMessage() {
        return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
    }
    async waitReady() {
        return this._nextMessage();
    }
    async send(payload) {
        const p = this._nextMessage();
        this.proc.stdin.write(JSON.stringify(payload) + "\n");
        return p;
    }
    async close() {
        try {
            await this.send({ action: "shutdown" });
        } catch {}
        try {
            this.proc.kill();
        } catch {}
    }
}

function runSubprocessSync(cmd, args) {
    const r = spawn(cmd, args, { stdio: "inherit" });
    return new Promise((resolve, reject) => {
        r.on("exit", (code) => {
            if (code === 0) resolve();
            else reject(new Error(`${cmd} ${args[0]} exited with code ${code}`));
        });
    });
}

async function main() {
    const isPilot = process.argv.includes("--pilot");
    const renderOnly = process.argv.includes("--render-only");
    const allowDownload = process.argv.includes("--allow-download");
    const skipPatch = process.argv.includes("--skip-patch");
    const workersCount = Math.max(1, Math.min(8, Number(getArg("workers", "4")) || 4));
    const batchSize = Math.max(1, Math.min(128, Number(getArg("batch-size", "32")) || 32));
    const chunkSize = Math.max(50, Number(getArg("chunk-size", isPilot ? "200" : "1000")) || (isPilot ? 200 : 1000));

    fs.mkdirSync(V3_CACHE_DIR, { recursive: true });
    if (isPilot) fs.mkdirSync(PILOT_SPECIMENS_DIR, { recursive: true });

    const binOut = path.resolve(
        getArg("bin-out", path.join(V3_CACHE_DIR, isPilot ? "vision_embeddings_v3_pilot.bin" : "vision_embeddings_v3.bin"))
    );
    const idsOut = path.resolve(
        getArg("ids-out", path.join(V3_CACHE_DIR, isPilot ? "vision_embeddings_v3_pilot_ids.json" : "vision_embeddings_v3_ids.json"))
    );
    const scoresOut = path.resolve(
        getArg("scores-out", path.join(SNAPSHOT_DIR, isPilot ? "siglip2_scores_v3_pilot.json" : "siglip2_scores_v3.json"))
    );
    const patchOut = path.resolve(
        getArg("patch-out", path.join(SNAPSHOT_DIR, isPilot ? "font_metrics_v3_patch_pilot.json" : "font_metrics_v3_patch.json"))
    );
    const reviewHtmlOut = path.resolve(
        getArg("review-html", path.join(ROOT_DIR, "docs", "metadata", "review_u1_siglip2.html"))
    );
    const pilotManifestOut = path.join(PILOT_SPECIMENS_DIR, "pilot_manifest.json");

    console.log(`[u1-run] Loading catalog_master.json.gz & font_metrics_v2.json...`);
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
    const fonts = cat.fonts || [];
    const metricsV2 = JSON.parse(fs.readFileSync(METRICS_V2_PATH, "utf8"));
    const vaultMap = buildVaultFaceMap();

    let targets = [];
    if (isPilot) {
        const vlmMap = loadVlmLabelsMap();
        targets = selectPilot200(fonts, metricsV2, vlmMap);
        const bucketCounts = {};
        for (const t of targets) bucketCounts[t.bucket] = (bucketCounts[t.bucket] || 0) + 1;
        console.log(`[u1-run] Selected ${targets.length} diverse pilot fonts:`, JSON.stringify(bucketCounts));
    } else {
        targets = fonts
            .filter((f) => Boolean(metricsV2[f.canonicalId]?.ok))
            .map((f) => ({ font: f, bucket: "full" }));
        console.log(`[u1-run] Full sweep targets: ${targets.length} resolvable fonts`);
    }

    // Build target descriptor records
    const targetRecs = targets.map(({ font: f, bucket }) => {
        const cid = f.canonicalId;
        const m = metricsV2[cid] || {};
        const hasAr = Boolean(m.supportsArabic);
        const hasLat = (f.scripts || []).some((s) => /latin/i.test(s)) || m.xHeightBasis === "latin";
        const scriptHint = hasAr && hasLat ? "Arabic + Latin" : hasAr ? "Arabic only" : "Latin only";
        const existingPng = path.join(EXISTING_SPECIMENS_DIR, `${cid}.png`);
        const hasExisting = fs.existsSync(existingPng) && fs.statSync(existingPng).size > 512;
        return {
            canonicalId: cid,
            family: f.family,
            pilotBucket: bucket,
            legacyCategories: f.categories || [],
            isArabic: hasAr,
            scriptHint,
            resolvedFrom: m.resolvedFrom || "",
            existingPng: hasExisting ? existingPng : "",
            absSpecimenPath: hasExisting
                ? existingPng
                : isPilot
                    ? path.join(PILOT_SPECIMENS_DIR, `${cid}.png`)
                    : "",
        };
    });

    if (isPilot) {
        fs.writeFileSync(pilotManifestOut, JSON.stringify(targetRecs, null, 2), "utf8");
        console.log(`[u1-run] Pilot manifest saved -> ${pilotManifestOut}`);
    }

    // Step 1: Deterministic isMonospace / isSymbolOrIcon patch (pilot only auto-runs; full can run separately or here)
    if (!skipPatch && isPilot) {
        console.log(`[u1-run] Running deterministic isMonospace / isSymbolOrIcon patch on pilot...`);
        await runSubprocessSync(process.execPath, [
            PATCH_JS_PATH,
            `--cids-file=${pilotManifestOut}`,
            `--output=${patchOut}`,
            `--workers=6`,
        ]);
    }

    // Load already embedded IDs so streaming chunks are 100% resumable
    const embeddedSet = new Set();
    if (fs.existsSync(idsOut)) {
        try {
            const raw = JSON.parse(fs.readFileSync(idsOut, "utf8"));
            for (const cid of raw.ids || []) embeddedSet.add(cid);
        } catch {}
    }

    const pendingRecs = isPilot
        ? targetRecs // In pilot mode we ensure all 200 specimens exist even if partially embedded
        : targetRecs.filter((r) => !embeddedSet.has(r.canonicalId));

    const reusedExisting = pendingRecs.filter((r) => Boolean(r.existingPng)).length;
    console.log(
        `[u1-run] Mode=${isPilot ? "PILOT" : "FULL"} | total=${targetRecs.length} | alreadyEmbedded=${embeddedSet.size} | pending=${pendingRecs.length} | reusedFromM2Cache=${reusedExisting}`
    );

    if (isPilot) {
        // Render missing pilot PNGs persistently into PILOT_SPECIMENS_DIR
        const needRender = targetRecs.filter((r) => {
            const p = r.absSpecimenPath;
            return !(p && fs.existsSync(p) && fs.statSync(p).size > 512);
        });
        let renderFps = 0;
        let renderSecTotal = 0;
        if (needRender.length > 0) {
            const extractTmp = fs.mkdtempSync(path.join(V3_CACHE_DIR, "tmp_extract_pilot_"));
            try {
                const tMat = Date.now();
                const jobs = [];
                for (const r of needRender) {
                    const mat = materializeFontFile(
                        { cid: r.canonicalId, family: r.family, resolvedFrom: r.resolvedFrom },
                        vaultMap,
                        extractTmp
                    );
                    if (!mat.fontPath) continue;
                    jobs.push({
                        idx: jobs.length,
                        cid: r.canonicalId,
                        family: r.family,
                        scriptHint: r.scriptHint,
                        fontPath: mat.fontPath,
                        outPath: r.absSpecimenPath,
                    });
                }
                const matSec = (Date.now() - tMat) / 1000;
                console.log(
                    `[u1-run] Materialized ${jobs.length}/${needRender.length} pilot font files in ${matSec.toFixed(1)}s; rendering via ${workersCount} Electron HarfBuzz workers...`
                );
                const rStat = await renderJobsViaElectron(jobs, workersCount);
                renderSecTotal = matSec + rStat.elapsedSec;
                renderFps = rStat.ok > 0 ? rStat.ok / Math.max(0.01, renderSecTotal) : 0;
                console.log(
                    `[u1-run] Pilot render done: ok=${rStat.ok}, fail=${rStat.fail} in ${renderSecTotal.toFixed(1)}s (end-to-end ${renderFps.toFixed(2)} fonts/s; Electron-only ${(rStat.ok / rStat.elapsedSec).toFixed(2)} fonts/s)`
                );
            } finally {
                fs.rmSync(extractTmp, { recursive: true, force: true });
            }
        } else {
            console.log(`[u1-run] All ${targetRecs.length} pilot specimen PNGs already ready.`);
        }

        // Persist updated manifest (with specimen paths)
        fs.writeFileSync(pilotManifestOut, JSON.stringify(targetRecs, null, 2), "utf8");

        if (renderOnly) {
            const ready = targetRecs.filter((r) => fs.existsSync(r.absSpecimenPath) && fs.statSync(r.absSpecimenPath).size > 512).length;
            console.log(`[u1-run] --render-only complete: ${ready}/${targetRecs.length} pilot specimens ready.`);
            return;
        }

        // Run GPU embedding + SigLIP2 24-tag scoring + HTML review generation
        const pyArgs = [
            EMBED_PY_PATH,
            "--bin-out", binOut,
            "--ids-out", idsOut,
            "--scores-out", scoresOut,
            "--manifest", pilotManifestOut,
            "--patch-json", patchOut,
            "--review-html", reviewHtmlOut,
            "--batch-size", String(batchSize),
            "--render-fps", renderFps.toFixed(2),
        ];
        if (allowDownload) pyArgs.push("--allow-download");
        await runSubprocessSync("python", pyArgs);
        return;
    }

    // FULL STREAMING MODE (chunks of 1,000, deleting temp PNGs after each chunk)
    if (renderOnly) {
        console.log("[u1-run] --render-only is intended for --pilot mode (full mode streams & deletes chunk PNGs).");
        return;
    }

    const embedArgs = [
        "--bin-out", binOut,
        "--ids-out", idsOut,
        "--scores-out", scoresOut,
        "--batch-size", String(batchSize),
    ];
    if (allowDownload) embedArgs.push("--allow-download");

    const worker = new PersistentEmbedWorker(embedArgs);
    const readyMsg = await worker.waitReady();
    console.log(`[u1-run] Persistent GPU worker ready:`, JSON.stringify(readyMsg));

    const tStart = Date.now();
    let totalEmbedded = 0;
    let totalRendered = 0;
    let totalRenderSec = 0;
    let totalEmbedSec = 0;
    let paused = false;

    try {
        for (let offset = 0; offset < pendingRecs.length; offset += chunkSize) {
            if (stopRequested || fs.existsSync(PAUSE_FILE)) {
                paused = true;
                break;
            }
            const slice = pendingRecs.slice(offset, offset + chunkSize);
            const chunkTmpPng = fs.mkdtempSync(path.join(V3_CACHE_DIR, "tmp_chunk_png_"));
            const chunkTmpExt = fs.mkdtempSync(path.join(V3_CACHE_DIR, "tmp_chunk_ext_"));

            try {
                const jobs = [];
                const embedItems = [];
                const tChunkRender0 = Date.now();

                for (const r of slice) {
                    if (r.existingPng) {
                        embedItems.push({ canonicalId: r.canonicalId, absSpecimenPath: r.existingPng });
                    } else {
                        const tmpPng = path.join(chunkTmpPng, `${r.canonicalId}.png`);
                        const mat = materializeFontFile(
                            { cid: r.canonicalId, family: r.family, resolvedFrom: r.resolvedFrom },
                            vaultMap,
                            chunkTmpExt
                        );
                        if (!mat.fontPath) continue;
                        jobs.push({
                            idx: jobs.length,
                            cid: r.canonicalId,
                            family: r.family,
                            scriptHint: r.scriptHint,
                            fontPath: mat.fontPath,
                            outPath: tmpPng,
                        });
                        embedItems.push({ canonicalId: r.canonicalId, absSpecimenPath: tmpPng });
                    }
                }

                if (jobs.length > 0) {
                    const rStat = await renderJobsViaElectron(jobs, workersCount);
                    totalRendered += rStat.ok;
                    totalRenderSec += (Date.now() - tChunkRender0) / 1000;
                }

                // Clean extracted font files before GPU pass
                fs.rmSync(chunkTmpExt, { recursive: true, force: true });

                const readyItems = embedItems.filter(
                    (it) => fs.existsSync(it.absSpecimenPath) && fs.statSync(it.absSpecimenPath).size > 512
                );
                const eStat = await worker.send({ action: "embed_chunk", items: readyItems });
                if (!eStat.ok) throw new Error(`GPU worker error: ${eStat.error}`);

                totalEmbedded += eStat.embedded || 0;
                totalEmbedSec += eStat.elapsedSec || 0;

                const elapsedMin = (Date.now() - tStart) / 60000;
                const doneInRun = offset + slice.length;
                const rem = Math.max(0, pendingRecs.length - doneInRun);
                const overallFps = doneInRun / Math.max(1, (Date.now() - tStart) / 1000);
                const etaMin = (rem / Math.max(0.1, overallFps)) / 60;
                console.log(
                    `[u1-run] chunk ${Math.floor(offset / chunkSize) + 1}/${Math.ceil(pendingRecs.length / chunkSize)} | stored=${eStat.totalStored}/${targetRecs.length} | chunkEmb=${eStat.embedded} (${eStat.fps} f/s) | VRAM=${eStat.peakVramGb}GB | elapsed=${elapsedMin.toFixed(1)}m | ETA=${etaMin.toFixed(1)}m`
                );
            } finally {
                // Immediately purge temporary chunk PNGs & extracted fonts (NEVER touches EXISTING_SPECIMENS_DIR!)
                fs.rmSync(chunkTmpExt, { recursive: true, force: true });
                fs.rmSync(chunkTmpPng, { recursive: true, force: true });
            }
        }
    } finally {
        await worker.close();
    }

    console.log(
        `[u1-run] ${paused ? "PAUSED" : "FINISHED"} | embeddedThisRun=${totalEmbedded} | renderedNew=${totalRendered} | renderAvg=${(totalRendered / Math.max(0.1, totalRenderSec)).toFixed(2)} f/s | embedAvg=${(totalEmbedded / Math.max(0.1, totalEmbedSec)).toFixed(2)} f/s`
    );
    if (paused) process.exit(2);
}

main().catch((err) => {
    console.error("[u1-run] FATAL:", err);
    process.exit(1);
});
