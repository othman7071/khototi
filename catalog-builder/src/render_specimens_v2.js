#!/usr/bin/env node
"use strict";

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
const SPECIMENS_DIR = path.join(ROOT_DIR, "catalog-builder", "cache", "specimens");
const ELECTRON_CLI = path.join(ROOT_DIR, "font-vault", "node_modules", "electron", "cli.js");
const WORKER_APP_DIR = path.join(__dirname, "specimen_worker_app");
const SEVEN_ZIP_EXE = "C:\\Program Files\\7-Zip\\7z.exe";
const VAULT_DB_PATH = path.join(process.env.APPDATA || "", "AdobeFontVault", "vault_db.json");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const PAUSE_FILE = path.join(ROOT_DIR, "catalog-builder", "cache", "PAUSE_M2");

let stopRequested = false;
process.on("SIGINT", () => {
    if (stopRequested) {
        process.exit(130);
    }
    stopRequested = true;
    console.log("\n[render-specimens] Pause requested — finishing current chunk and saving...");
});
process.on("SIGTERM", () => {
    stopRequested = true;
    console.log("\n[render-specimens] Stop requested — finishing current chunk and saving...");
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
        if (chosen && fs.existsSync(chosen)) return { fontPath: chosen, cleanupDir: "" };
    }

    const src = item.resolvedFrom || "";
    if (src && fs.existsSync(src) && /\.(ttf|otf)$/i.test(src)) {
        return { fontPath: src, cleanupDir: "" };
    }

    // Try archive path (resolvedFrom or khototi_archives)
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

function selectTargetFonts(fonts, metricsV2, isPilot) {
    const isAr = (f) => {
        const m = metricsV2[f.canonicalId];
        if (m && m.ok) return Boolean(m.supportsArabic);
        return Array.isArray(f.scripts) && f.scripts.some((s) => /arab/i.test(s));
    };
    const isResolvable = (f) => Boolean(metricsV2[f.canonicalId]?.ok);
    const resolvable = fonts.filter(isResolvable);
    const arList = resolvable.filter(isAr);
    const latList = resolvable.filter((f) => !isAr(f));

    if (isPilot) {
        const picked = [];
        const used = new Set();
        const add = (f) => {
            if (!f || used.has(f.canonicalId)) return false;
            used.add(f.canonicalId);
            picked.push(f);
            return true;
        };

        // 25 diverse Arabic fonts spanning classical, modern sans, kufi, ruqah, nastaliq, display
        const preferredAr = [
            "alan-sans", "amiri", "cairo", "tajawal", "noto-naskh-arabic",
            "noto-kufi-arabic", "noto-nastaliq-urdu", "aref-ruqaa", "reem-kufi",
            "ibm-plex-sans-arabic", "readex-pro", "scheherazade-new", "lalezar",
            "rakkas", "gulzar", "el-messiri", "changa", "almarai", "harmattan",
            "lemonada", "alexandria", "katibeh", "jomhuria", "mirza", "vazirmatn",
        ];
        const byCid = new Map(resolvable.map((f) => [f.canonicalId, f]));
        for (const cid of preferredAr) {
            if (picked.length >= 25) break;
            add(byCid.get(cid));
        }
        // Fill up to 25 Arabic evenly
        if (picked.length < 25) {
            const remAr = arList.filter((f) => !used.has(f.canonicalId));
            const step = Math.max(1, Math.floor(remAr.length / Math.max(1, 25 - picked.length)));
            for (let i = 0; i < remAr.length && picked.length < 25; i += step) add(remAr[i]);
        }

        // 15 diverse Latin fonts across categories & contrast/width
        const pickLat = (pred, maxN) => {
            const pool = latList.filter((f) => !used.has(f.canonicalId) && pred(f, metricsV2[f.canonicalId]));
            const step = Math.max(1, Math.floor(pool.length / Math.max(1, maxN)));
            let n = 0;
            for (let i = 0; i < pool.length && n < maxN && picked.length < 40; i += step) {
                if (add(pool[i])) n++;
            }
        };
        pickLat((f) => (f.categories || []).some((c) => /sans/i.test(c)), 3);
        pickLat((f, m) => (f.categories || []).some((c) => /^serif$/i.test(c)) && m.contrast === 3, 2);
        pickLat((f) => (f.categories || []).some((c) => /slab/i.test(c)), 2);
        pickLat((f) => (f.categories || []).some((c) => /mono/i.test(c)), 2);
        pickLat((f) => (f.categories || []).some((c) => /script/i.test(c)), 2);
        pickLat((f) => (f.categories || []).some((c) => /handwrit/i.test(c)), 1);
        pickLat((f) => (f.categories || []).some((c) => /blackletter/i.test(c)), 1);
        pickLat((f) => (f.categories || []).some((c) => /display/i.test(c)), 2);
        pickLat(() => true, 40 - picked.length);

        return picked.slice(0, 40);
    }

    // Full Phase M2 target: 100% Arabic + 4,000 stratified Latin
    const picked = [...arList];
    const used = new Set(picked.map((f) => f.canonicalId));
    const latSorted = latList.slice().sort((a, b) => (b.popularity?.score || 0) - (a.popularity?.score || 0));
    const step = Math.max(1, Math.floor(latSorted.length / 4000));
    for (let i = 0; i < latSorted.length && picked.length < arList.length + 4000; i += step) {
        const f = latSorted[i];
        if (!used.has(f.canonicalId)) {
            used.add(f.canonicalId);
            picked.push(f);
        }
    }
    return picked;
}

async function main() {
    const isPilot = process.argv.includes("--pilot");
    const workersCount = Math.max(1, Math.min(8, Number(getArg("workers", "4")) || 4));
    const manifestOut = path.resolve(
        getArg("manifest", path.join(SPECIMENS_DIR, isPilot ? "pilot_manifest.json" : "full_manifest.json"))
    );

    fs.mkdirSync(SPECIMENS_DIR, { recursive: true });
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
    const metricsV2 = JSON.parse(fs.readFileSync(METRICS_V2_PATH, "utf8"));
    const vaultMap = buildVaultFaceMap();

    const selected = selectTargetFonts(cat.fonts || [], metricsV2, isPilot);

    const manifest = [];
    const pendingItems = [];
    for (const f of selected) {
        const cid = f.canonicalId;
        const m = metricsV2[cid] || {};
        const hasAr = Boolean(m.supportsArabic);
        const hasLat = (f.scripts || []).some((s) => /latin/i.test(s)) || m.xHeightBasis === "latin";
        const scriptHint = hasAr && hasLat ? "Arabic + Latin" : hasAr ? "Arabic only" : "Latin only";
        const outPath = path.join(SPECIMENS_DIR, `${cid}.png`);

        const rec = {
            canonicalId: cid,
            family: f.family,
            isArabic: hasAr,
            scriptHint,
            specimenPath: path.relative(ROOT_DIR, outPath).replace(/\\/g, "/"),
            absSpecimenPath: outPath,
            resolvedFrom: m.resolvedFrom || "",
            visualWeight: m.visualWeight ?? null,
            contrastRatio: m.contrastRatio ?? null,
            widthRatio: m.widthRatio ?? null,
        };
        manifest.push(rec);

        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 512) continue;

        pendingItems.push({
            cid,
            family: f.family,
            scriptHint,
            resolvedFrom: m.resolvedFrom || "",
            outPath,
        });
    }

    // Write full manifest immediately so classify_vlm_v2.py can read it even after a partial render
    fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
    fs.writeFileSync(manifestOut, JSON.stringify(manifest, null, 2), "utf8");

    const alreadyReady = manifest.length - pendingItems.length;
    console.log(
        `[render-specimens] Mode=${isPilot ? "PILOT" : "FULL"} | selected=${selected.length} | alreadyReady=${alreadyReady} | pending=${pendingItems.length} | workers=${workersCount}`
    );

    let paused = false;
    let totalDone = 0;
    const CHUNK_SIZE = 120;

    if (pendingItems.length > 0) {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spec_v2_"));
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
                            { cid: item.cid, family: item.family, resolvedFrom: item.resolvedFrom },
                            vaultMap,
                            chunkTmp
                        );
                        if (!mat.fontPath) continue;
                        jobs.push({
                            idx: jobs.length,
                            cid: item.cid,
                            family: item.family,
                            scriptHint: item.scriptHint,
                            fontPath: mat.fontPath,
                            outPath: item.outPath,
                        });
                    }

                    if (jobs.length > 0) {
                        let nextPtr = 0;
                        const batchSize = isPilot ? 10 : 30;
                        let chunkDone = 0;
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
                                            chunkDone++;
                                            totalDone++;
                                            if (!r.ok) console.warn(`[render-specimens] fail ${r.cid}: ${r.error}`);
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
                        console.log(
                            `[render-specimens] chunk done: ${alreadyReady + totalDone}/${manifest.length} (+${chunkDone} in chunk)`
                        );
                    }
                } finally {
                    fs.rmSync(chunkTmp, { recursive: true, force: true });
                }
            }
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    }

    const readyCount = manifest.filter((r) => fs.existsSync(r.absSpecimenPath) && fs.statSync(r.absSpecimenPath).size > 512).length;
    console.log(`[render-specimens] Manifest written: ${manifestOut} (ready=${readyCount}/${manifest.length})`);
    if (paused) {
        console.log(`[render-specimens] PAUSED cleanly at ${readyCount}/${manifest.length}. Run again to resume.`);
        process.exit(2);
    }
}

main().catch((err) => {
    console.error("[render-specimens] FATAL:", err);
    process.exit(1);
});
