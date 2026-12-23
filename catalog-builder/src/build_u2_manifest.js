#!/usr/bin/env node
"use strict";

/**
 * Phase U2 — Build Stratified Manifest (~1,477 Arabic + ~4,500 Latin) & Render Missing PNGs.
 *
 * Reuses existing PNGs in:
 *   1. catalog-builder/cache/specimens/
 *   2. catalog-builder/cache/specimens_u1_pilot/
 *   3. catalog-builder/cache/specimens_u2/
 * Never deletes or modifies existing PNGs in specimens/.
 * Renders any missing target PNGs into catalog-builder/cache/specimens_u2/
 * using the headless Electron/HarfBuzz worker (specimen_worker_app).
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const zlib = require("zlib");
const http = require("http");
const { spawn, execFileSync } = require("child_process");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const SNAPSHOT_DIR = path.join(ROOT_DIR, "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOT_DIR, "catalog_master.json.gz");
const METRICS_V2_PATH = path.join(SNAPSHOT_DIR, "font_metrics_v2.json");
const PATCH_V3_PATH = path.join(SNAPSHOT_DIR, "font_metrics_v3_patch.json");
const SIGLIP_V3_PATH = path.join(SNAPSHOT_DIR, "siglip2_scores_v3.json");

const SPECIMENS_DIR = path.join(ROOT_DIR, "catalog-builder", "cache", "specimens");
const SPECIMENS_U1_PILOT_DIR = path.join(ROOT_DIR, "catalog-builder", "cache", "specimens_u1_pilot");
const SPECIMENS_U2_DIR = path.join(ROOT_DIR, "catalog-builder", "cache", "specimens_u2");

const DEFAULT_MANIFEST_OUT = path.join(ROOT_DIR, "catalog-builder", "cache", "u2_manifest.json");
const DEFAULT_PILOT_OUT = path.join(ROOT_DIR, "catalog-builder", "cache", "u2_pilot_manifest.json");

const ELECTRON_CLI = path.join(ROOT_DIR, "font-vault", "node_modules", "electron", "cli.js");
const WORKER_APP_DIR = path.join(__dirname, "specimen_worker_app");
const SEVEN_ZIP_EXE = "C:\\Program Files\\7-Zip\\7z.exe";
const VAULT_DB_PATH = path.join(process.env.APPDATA || "", "AdobeFontVault", "vault_db.json");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const PAUSE_FILE = path.join(ROOT_DIR, "catalog-builder", "cache", "PAUSE_U2");

let stopRequested = false;
process.on("SIGINT", () => {
    if (stopRequested) process.exit(130);
    stopRequested = true;
    console.log("\n[build-u2] Pause requested — finishing current chunk...");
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

function findExistingSpecimen(cid) {
    for (const dir of [SPECIMENS_DIR, SPECIMENS_U1_PILOT_DIR, SPECIMENS_U2_DIR]) {
        const p = path.join(dir, `${cid}.png`);
        if (fs.existsSync(p)) {
            try {
                if (fs.statSync(p).size > 512) return p;
            } catch {}
        }
    }
    return "";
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
        if (chosen && fs.existsSync(chosen)) return { fontPath: chosen, cleanupDir: "" };
    }

    const src = item.resolvedFrom || "";
    if (src && fs.existsSync(src) && /\.(ttf|otf)$/i.test(src)) {
        return { fontPath: src, cleanupDir: "" };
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
    if (!archPath) return { fontPath: "", cleanupDir: "" };
    if (/\.(ttf|otf)$/i.test(archPath)) return { fontPath: archPath, cleanupDir: "" };

    const tmpDir = fs.mkdtempSync(path.join(tmpRoot, `${cid.slice(0, 24)}_`));
    const pws = /dafontfile/i.test(archPath) ? ["dafontfile.org", ""] : ["", "dafontfile.org"];
    for (const pw of pws) {
        try {
            execFileSync(SEVEN_ZIP_EXE, ["x", "-y", "-bd", `-p${pw}`, `-o${tmpDir}`, archPath], {
                stdio: "ignore",
                timeout: 45000,
            });
            const found = collectFontFiles(tmpDir);
            if (found.length > 0) {
                return { fontPath: pickBestFacePath(found), cleanupDir: tmpDir };
            }
        } catch {}
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { fontPath: "", cleanupDir: "" };
}

function legacyCatHint(font, targetCat) {
    const cats = (font.categories || []).map((c) => String(c || "").toLowerCase());
    const fam = String(font.family || "").toLowerCase();
    const hasCat = (re) => cats.some((c) => re.test(c));

    switch (targetCat) {
        case "Slab Serif":
            return (hasCat(/slab/) ? 0.04 : 0) + (/\bslab\b|rockwell|arvo|roboto\s*slab|bitter|zilla/i.test(fam) ? 0.025 : 0);
        case "Display":
            return (hasCat(/display/) ? 0.025 : 0) + (/poster|display|banner|title|block|retro|stencil|pixel|3d|shadow|deco/i.test(fam) ? 0.015 : 0);
        case "Handwritten":
            return (hasCat(/handwrit|brush|marker/) ? 0.035 : 0) + (/hand|brush|marker|sketch|doodle|pencil|chalk|pen\b|note/i.test(fam) ? 0.02 : 0);
        case "Monospace":
            return (hasCat(/mono|code/) ? 0.04 : 0) + (/\bmono\b|code|console|courier|typewriter|terminal|fixed/i.test(fam) ? 0.025 : 0);
        case "Blackletter":
            return (hasCat(/blackletter|gothic/) ? 0.05 : 0) + (/blackletter|fraktur|gothic|old\s*english|medieval|cloister|textura|unifraktur|german/i.test(fam) ? 0.035 : 0);
        case "Symbol & Icon":
            return (hasCat(/symbol|icon|dingbat/) ? 0.05 : 0) + (/dingbat|symbol|icon|emoji|ornament|glyph|wingding|webding|picto/i.test(fam) ? 0.03 : 0);
        case "Script":
            return (hasCat(/script|calligraph/) ? 0.03 : 0);
        case "Serif":
            return (hasCat(/^serif$/) ? 0.025 : 0);
        case "Sans Serif":
            return (hasCat(/sans/) ? 0.025 : 0);
        default:
            return 0;
    }
}

function buildPilotManifest(fullManifest, catalogByCid) {
    const arPool = fullManifest.filter((r) => r.isArabic);
    const latPool = fullManifest.filter((r) => !r.isArabic);
    const byCid = new Map(fullManifest.map((r) => [r.canonicalId, r]));

    const picked = [];
    const used = new Set();
    const add = (rec) => {
        if (!rec || used.has(rec.canonicalId)) return false;
        used.add(rec.canonicalId);
        picked.push(rec);
        return true;
    };

    // 20 diverse Arabic fonts spanning naskh/modern-sans/kufi/ruqah/nastaliq/freehand/display-arabic/thuluth/diwani
    const preferredAr = [
        "amiri", "noto-naskh-arabic", "scheherazade-new",
        "cairo", "tajawal", "ibm-plex-sans-arabic", "almarai", "alexandria",
        "noto-kufi-arabic", "reem-kufi", "kufi",
        "aref-ruqaa", "ruqaa",
        "noto-nastaliq-urdu", "gulzar",
        "marhey", "lemonada",
        "lalezar", "rakkas", "jomhuria", "badeen-display", "changa", "el-messiri",
    ];
    for (const cid of preferredAr) {
        if (picked.length >= 20) break;
        add(byCid.get(cid));
    }
    // Name-based fill for any rare styles
    const arRegexes = [/thuluth/i, /diwani/i, /maghrib/i, /ruqa|riqa/i, /kufi/i, /nastaliq/i, /naskh/i, /display|poster|badeen|lalezar/i];
    for (const re of arRegexes) {
        if (picked.length >= 20) break;
        const cand = arPool.find((r) => !used.has(r.canonicalId) && re.test(r.family));
        add(cand);
    }
    // Evenly fill to 20 Arabic
    if (picked.length < 20) {
        const rem = arPool.filter((r) => !used.has(r.canonicalId));
        const step = Math.max(1, Math.floor(rem.length / Math.max(1, 20 - picked.length)));
        for (let i = 0; i < rem.length && picked.length < 20; i += step) add(rem[i]);
    }

    // 20 rare/diverse Latin fonts across all 9 categories
    const quotas = [
        ["Slab Serif", 3],
        ["Display", 3],
        ["Handwritten", 3],
        ["Monospace", 2],
        ["Blackletter", 2],
        ["Symbol & Icon", 2],
        ["Serif", 2],
        ["Sans Serif", 2],
        ["Script", 1],
    ];
    for (const [bucket, q] of quotas) {
        const pool = latPool.filter((r) => !used.has(r.canonicalId) && r.samplingBucket === bucket);
        // Pick from top, mid, and lower positions of the bucket for diversity
        let n = 0;
        for (let i = 0; i < q && i < pool.length; i++) {
            const pos = Math.min(pool.length - 1, Math.floor((i * Math.min(pool.length, 150)) / Math.max(1, q)));
            if (add(pool[pos])) n++;
        }
        if (n < q) {
            for (const r of pool) {
                if (n >= q) break;
                if (add(r)) n++;
            }
        }
    }
    // Fill if still < 40
    for (const r of latPool) {
        if (picked.length >= 40) break;
        add(r);
    }
    return picked.slice(0, 40);
}

async function renderMissingSpecimens(pendingItems, vaultMap, workersCount) {
    if (!pendingItems.length) return { rendered: 0, failed: 0, paused: false };
    fs.mkdirSync(SPECIMENS_U2_DIR, { recursive: true });

    let paused = false;
    let rendered = 0;
    let failed = 0;
    const CHUNK_SIZE = 120;
    const t0 = Date.now();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spec_u2_"));

    try {
        for (let offset = 0; offset < pendingItems.length; offset += CHUNK_SIZE) {
            if (stopRequested || fs.existsSync(PAUSE_FILE)) {
                paused = true;
                break;
            }
            const slice = pendingItems.slice(offset, offset + CHUNK_SIZE);
            const chunkTmp = fs.mkdtempSync(path.join(tmpRoot, "chk_"));
            const jobs = [];
            try {
                for (const item of slice) {
                    const mat = materializeFontFile(
                        { cid: item.canonicalId, family: item.family, resolvedFrom: item.resolvedFrom },
                        vaultMap,
                        chunkTmp
                    );
                    if (!mat.fontPath) {
                        failed++;
                        continue;
                    }
                    jobs.push({
                        idx: jobs.length,
                        cid: item.canonicalId,
                        family: item.family,
                        scriptHint: item.scriptHint,
                        fontPath: mat.fontPath,
                        outPath: item.absSpecimenPath,
                    });
                }

                if (jobs.length > 0) {
                    let nextPtr = 0;
                    const batchSize = 25;
                    let chunkOk = 0;
                    const server = http.createServer((req, res) => {
                        if (req.method === "GET" && req.url === "/next-batch") {
                            const start = nextPtr;
                            const end = Math.min(jobs.length, start + batchSize);
                            nextPtr = end;
                            res.setHeader("Content-Type", "application/json");
                            res.end(
                                JSON.stringify(
                                    start >= jobs.length ? { done: true } : { done: false, items: jobs.slice(start, end) }
                                )
                            );
                            return;
                        }
                        const chunks = [];
                        req.on("data", (c) => chunks.push(c));
                        req.on("end", () => {
                            try {
                                const data = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
                                if (req.url === "/submit-batch") {
                                    for (const r of data.results || []) {
                                        if (r.ok) {
                                            rendered++;
                                            chunkOk++;
                                        } else {
                                            failed++;
                                            console.warn(`[build-u2] render fail ${r.cid}: ${r.error}`);
                                        }
                                    }
                                } else if (req.url === "/error") {
                                    console.error("[SPEC_ERR]", data.error);
                                }
                            } catch {}
                            res.end('{"ok":true}');
                        });
                    });

                    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
                    const serverUrl = `http://127.0.0.1:${server.address().port}`;
                    const procs = [];
                    const actualWorkers = Math.min(workersCount, Math.max(1, Math.ceil(jobs.length / 10)));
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
                    const elapsed = Math.max(0.1, (Date.now() - t0) / 1000);
                    const rate = (rendered / elapsed).toFixed(1);
                    console.log(
                        `[build-u2] render chunk ${Math.min(offset + CHUNK_SIZE, pendingItems.length)}/${pendingItems.length} | rendered=${rendered} (+${chunkOk}) | failed=${failed} | ${rate} png/s`
                    );
                }
            } finally {
                fs.rmSync(chunkTmp, { recursive: true, force: true });
            }
        }
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
    return { rendered, failed, paused };
}

async function main() {
    const workersCount = Math.max(1, Math.min(8, Number(getArg("workers", "4")) || 4));
    const manifestOut = path.resolve(getArg("manifest", DEFAULT_MANIFEST_OUT));
    const pilotOut = path.resolve(getArg("pilot-manifest", DEFAULT_PILOT_OUT));
    const noRender = process.argv.includes("--no-render");

    console.log("[build-u2] Loading catalog, metrics_v2, patch_v3, siglip2_scores_v3...");
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
    const fonts = cat.fonts || [];
    const catalogByCid = new Map(fonts.map((f) => [f.canonicalId, f]));
    const metricsV2 = JSON.parse(fs.readFileSync(METRICS_V2_PATH, "utf8"));
    const patchV3 = JSON.parse(fs.readFileSync(PATCH_V3_PATH, "utf8"));
    const siglipJson = JSON.parse(fs.readFileSync(SIGLIP_V3_PATH, "utf8"));
    const siglipCats = siglipJson.categories || [];
    const siglipScores = siglipJson.scores || {};
    const catIdx = new Map(siglipCats.map((c, i) => [c, i]));

    // Z-score normalize SigLIP2 category scores across all Latin fonts for fair cross-class ranking
    const latResolvable = [];
    const arResolvable = [];
    for (const f of fonts) {
        const cid = f.canonicalId;
        const m = metricsV2[cid];
        if (!m || !m.ok) continue;
        if (m.supportsArabic) {
            arResolvable.push(f);
        } else {
            latResolvable.push(f);
        }
    }

    const catMeans = new Float64Array(siglipCats.length);
    const catStds = new Float64Array(siglipCats.length);
    let scoreN = 0;
    for (const f of latResolvable) {
        const sc = siglipScores[f.canonicalId];
        if (!sc || !Array.isArray(sc.c)) continue;
        for (let i = 0; i < siglipCats.length; i++) catMeans[i] += sc.c[i] || 0;
        scoreN++;
    }
    if (scoreN > 0) {
        for (let i = 0; i < siglipCats.length; i++) catMeans[i] /= scoreN;
        for (const f of latResolvable) {
            const sc = siglipScores[f.canonicalId];
            if (!sc || !Array.isArray(sc.c)) continue;
            for (let i = 0; i < siglipCats.length; i++) {
                const d = (sc.c[i] || 0) - catMeans[i];
                catStds[i] += d * d;
            }
        }
        for (let i = 0; i < siglipCats.length; i++) {
            catStds[i] = Math.sqrt(catStds[i] / scoreN) || 1e-6;
        }
    }

    function getCatZ(cid, catName) {
        const sc = siglipScores[cid];
        const i = catIdx.get(catName);
        if (!sc || !Array.isArray(sc.c) || i === undefined) return -999;
        return ((sc.c[i] || 0) - catMeans[i]) / catStds[i];
    }

    function getTopCat(cid) {
        const sc = siglipScores[cid];
        if (!sc || !Array.isArray(sc.c)) return null;
        let best = -1e9;
        let bestCat = null;
        for (let i = 0; i < siglipCats.length; i++) {
            const z = ((sc.c[i] || 0) - catMeans[i]) / catStds[i];
            if (z > best) {
                best = z;
                bestCat = siglipCats[i];
            }
        }
        return bestCat;
    }

    const used = new Set();
    const manifest = [];
    const bucketCounts = {};

    function makeRecord(f, samplingBucket) {
        const cid = f.canonicalId;
        const m = metricsV2[cid] || {};
        const p = patchV3[cid] || {};
        const hasAr = Boolean(m.supportsArabic);
        const hasLat = (f.scripts || []).some((s) => /latin/i.test(s)) || m.xHeightBasis === "latin";
        const scriptHint = hasAr && hasLat ? "Arabic + Latin" : hasAr ? "Arabic only" : "Latin only";
        const existingPng = findExistingSpecimen(cid);
        const outPng = existingPng || path.join(SPECIMENS_U2_DIR, `${cid}.png`);

        bucketCounts[samplingBucket] = (bucketCounts[samplingBucket] || 0) + 1;
        return {
            canonicalId: cid,
            family: f.family,
            isArabic: hasAr,
            scriptHint,
            specimenPath: path.relative(ROOT_DIR, outPng).replace(/\\/g, "/"),
            absSpecimenPath: outPng,
            hasExistingPng: Boolean(existingPng),
            resolvedFrom: m.resolvedFrom || "",
            visualWeight: m.visualWeight ?? null,
            contrastRatio: m.contrastRatio ?? null,
            widthRatio: m.widthRatio ?? null,
            isMonospace: Boolean(p.isMonospace),
            isSymbolOrIcon: Boolean(p.isSymbolOrIcon),
            samplingBucket,
            siglipTopCat: getTopCat(cid),
        };
    }

    // 1. ALL Arabic fonts with metrics_v2 ok
    for (const f of arResolvable) {
        if (used.has(f.canonicalId)) continue;
        used.add(f.canonicalId);
        manifest.push(makeRecord(f, "Arabic"));
    }

    // 2. Stratified Latin buckets (~4,500 total)
    const latBuckets = [
        { name: "Monospace", target: 350, deterministicKey: "isMonospace" },
        { name: "Symbol & Icon", target: 300, deterministicKey: "isSymbolOrIcon" },
        { name: "Blackletter", target: 450 },
        { name: "Slab Serif", target: 500 },
        { name: "Handwritten", target: 500 },
        { name: "Display", target: 550 },
        { name: "Script", target: 550 },
        { name: "Serif", target: 650 },
        { name: "Sans Serif", target: 650 },
    ];

    for (const b of latBuckets) {
        const ranked = [];
        for (const f of latResolvable) {
            const cid = f.canonicalId;
            if (used.has(cid)) continue;
            const p = patchV3[cid] || {};
            const detBoost = b.deterministicKey && p[b.deterministicKey] ? 10.0 : 0.0;
            const z = getCatZ(cid, b.name);
            const baseScore = z > -900 ? z : -1.0;
            const hintBoost = legacyCatHint(f, b.name) * 20.0; // modest boost scaled to z-scores
            ranked.push({ f, score: detBoost + baseScore + hintBoost });
        }
        ranked.sort((a, b) => b.score - a.score);

        let added = 0;
        for (const item of ranked) {
            if (added >= b.target) break;
            used.add(item.f.canonicalId);
            manifest.push(makeRecord(item.f, b.name));
            added++;
        }
    }

    // Build pilot manifest
    const pilotManifest = buildPilotManifest(manifest, catalogByCid);

    fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
    fs.writeFileSync(manifestOut, JSON.stringify(manifest, null, 2), "utf8");
    fs.writeFileSync(pilotOut, JSON.stringify(pilotManifest, null, 2), "utf8");

    const alreadyPng = manifest.filter((r) => r.hasExistingPng).length;
    const pendingFull = manifest.filter((r) => !r.hasExistingPng);
    const pendingPilot = pilotManifest.filter((r) => !r.hasExistingPng);

    console.log(
        `[build-u2] Manifest=${manifest.length} (Arabic=${arResolvable.length}, Latin=${manifest.length - arResolvable.length})`
    );
    console.log(`[build-u2] Buckets: ${JSON.stringify(bucketCounts)}`);
    console.log(`[build-u2] Existing PNGs reused: ${alreadyPng}/${manifest.length} | Missing to render: ${pendingFull.length} (pilot missing: ${pendingPilot.length})`);

    if (!noRender && pendingFull.length > 0) {
        const vaultMap = buildVaultFaceMap();
        // Render pilot-missing PNGs FIRST so the pilot can start right away even if paused later
        const pilotMissingIds = new Set(pendingPilot.map((r) => r.canonicalId));
        const orderedPending = [
            ...pendingPilot,
            ...pendingFull.filter((r) => !pilotMissingIds.has(r.canonicalId)),
        ];
        const res = await renderMissingSpecimens(orderedPending, vaultMap, workersCount);
        console.log(`[build-u2] Render summary: rendered=${res.rendered}, failed=${res.failed}, paused=${res.paused}`);

        // Refresh hasExistingPng flags
        for (const r of manifest) {
            r.hasExistingPng = fs.existsSync(r.absSpecimenPath) && fs.statSync(r.absSpecimenPath).size > 512;
        }
        for (const r of pilotManifest) {
            r.hasExistingPng = fs.existsSync(r.absSpecimenPath) && fs.statSync(r.absSpecimenPath).size > 512;
        }
        fs.writeFileSync(manifestOut, JSON.stringify(manifest, null, 2), "utf8");
        fs.writeFileSync(pilotOut, JSON.stringify(pilotManifest, null, 2), "utf8");
    }

    const readyFull = manifest.filter((r) => fs.existsSync(r.absSpecimenPath) && fs.statSync(r.absSpecimenPath).size > 512).length;
    const readyPilot = pilotManifest.filter((r) => fs.existsSync(r.absSpecimenPath) && fs.statSync(r.absSpecimenPath).size > 512).length;
    console.log(`[build-u2] DONE. Full ready PNGs: ${readyFull}/${manifest.length} | Pilot ready PNGs: ${readyPilot}/${pilotManifest.length}`);
    console.log(`[build-u2] Wrote: ${manifestOut}`);
    console.log(`[build-u2] Wrote: ${pilotOut}`);
}

main().catch((err) => {
    console.error("[build-u2] FATAL:", err);
    process.exit(1);
});
