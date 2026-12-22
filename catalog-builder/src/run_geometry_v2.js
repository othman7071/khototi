#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { spawn } = require("child_process");
const { ensureDir, writeFileAtomic } = require("./utils");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const SNAPSHOT_DIR = path.join(ROOT_DIR, "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOT_DIR, "catalog_master.json.gz");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const VAULT_DB_PATH = path.join(process.env.APPDATA || "", "AdobeFontVault", "vault_db.json");
const LOCAL_INGESTED_PATH = path.join(ROOT_DIR, "catalog-builder", "raw_cache", "local_ingested.json");
const RAW_CACHE_DIR = path.join(ROOT_DIR, "catalog-builder", "raw_cache");
const WIN_FONTS_DIRS = [
    "C:\\Windows\\Fonts",
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Windows", "Fonts"),
];
const PY_WORKER_PATH = path.join(__dirname, "analyze_geometry_v2.py");

function getArg(name, fallback = "") {
    const prefix = `--${name}=`;
    const hit = process.argv.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : fallback;
}

function normKey(str) {
    return String(str || "")
        .toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
}

function percentile(values, p) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const idx = (p / 100) * (sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    const frac = idx - lo;
    return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function bucket3(val, cutLow, cutHigh) {
    if (val === null || val === undefined || !Number.isFinite(val)) return 0;
    if (cutLow === null || cutHigh === null) return 2;
    if (val <= cutLow) return 1;
    if (val >= cutHigh) return 3;
    return 2;
}

class PythonGeometryWorker {
    constructor(scriptPath) {
        this.scriptPath = scriptPath;
        this.pending = new Map();
        this.seq = 0;
        this.buf = "";
        this.jobsDone = 0;
        this.dead = false;
        this.proc = null;
        this._spawn();
    }
    _spawn() {
        if (this.proc) {
            try { this.proc.kill("SIGKILL"); } catch {}
        }
        this.buf = "";
        this.jobsDone = 0;
        this.dead = false;
        const p = spawn("python", [this.scriptPath], { stdio: ["pipe", "pipe", "pipe"] });
        this.proc = p;
        p.stdin.on("error", () => {});
        p.stdout.on("data", (chunk) => {
            if (this.proc !== p) return;
            this.buf += chunk.toString("utf8");
            let idx;
            while ((idx = this.buf.indexOf("\n")) >= 0) {
                const line = this.buf.slice(0, idx).trim();
                this.buf = this.buf.slice(idx + 1);
                if (!line) continue;
                try {
                    const res = JSON.parse(line);
                    const cb = this.pending.get(res.id);
                    if (cb) {
                        this.pending.delete(res.id);
                        cb.resolve(res);
                    }
                } catch {}
            }
        });
        p.stderr.on("data", () => {});
        p.on("exit", () => {
            if (this.proc !== p) return;
            this.dead = true;
            for (const cb of this.pending.values()) cb.resolve({ ok: false, error: "worker_exit" });
            this.pending.clear();
        });
    }
    analyze(job) {
        if (this.dead || (this.jobsDone >= 250 && this.pending.size === 0)) {
            this._spawn();
        }
        const id = ++this.seq;
        this.jobsDone++;
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                if (this.pending.has(id)) {
                    this.pending.delete(id);
                    this._spawn();
                    resolve({ ok: false, error: "timeout" });
                }
            }, 110000);
            this.pending.set(id, {
                resolve: (v) => {
                    clearTimeout(timer);
                    resolve(v);
                },
            });
            try {
                this.proc.stdin.write(JSON.stringify({ id, ...job }) + "\n");
            } catch {
                clearTimeout(timer);
                this.pending.delete(id);
                this._spawn();
                resolve({ ok: false, error: "write_err" });
            }
        });
    }
    close() {
        try { this.proc.stdin.end(); this.proc.kill("SIGKILL"); } catch {}
    }
}

function buildSourceIndex() {
    // 1. E:\Othman\khototi_archives
    const archiveByCid = new Map();
    for (const sub of ["vk_topic", "fontshub", "dafontfile"]) {
        const dir = path.join(ARCHIVES_ROOT, sub);
        if (!fs.existsSync(dir)) continue;
        for (const fn of fs.readdirSync(dir)) {
            if (!/\.(zip|rar|7z|ttf|otf|ttc)$/i.test(fn)) continue;
            const cid = fn.replace(/\.[^.]+$/, "");
            if (!archiveByCid.has(cid)) {
                archiveByCid.set(cid, {
                    source: sub,
                    archivePath: path.join(dir, fn),
                    fontPaths: [],
                    resolvedFrom: path.join(dir, fn),
                });
            }
        }
    }

    // 2. %APPDATA%\AdobeFontVault\vault_db.json
    const vaultByCid = new Map();
    const vaultByNorm = new Map();
    if (fs.existsSync(VAULT_DB_PATH)) {
        try {
            const vdb = JSON.parse(fs.readFileSync(VAULT_DB_PATH, "utf8"));
            for (const fam of vdb.families || []) {
                const fps = (fam.faces || [])
                    .map((fc) => fc && fc.file_path)
                    .filter((fp) => fp && fs.existsSync(fp));
                if (!fps.length) continue;
                const entry = {
                    source: "vault_db",
                    archivePath: "",
                    fontPaths: fps,
                    resolvedFrom: fps[0],
                };
                if (fam.canonicalId && !vaultByCid.has(fam.canonicalId)) {
                    vaultByCid.set(fam.canonicalId, entry);
                }
                const nk = normKey(fam.family);
                if (nk && !vaultByNorm.has(nk)) {
                    vaultByNorm.set(nk, entry);
                }
            }
        } catch {}
    }

    // 3. Windows system/user fonts
    const winByNorm = new Map();
    for (const dir of WIN_FONTS_DIRS) {
        if (!fs.existsSync(dir)) continue;
        for (const fn of fs.readdirSync(dir)) {
            if (!/\.(ttf|otf|ttc)$/i.test(fn)) continue;
            const stem = normKey(fn.replace(/\.[^.]+$/, ""));
            if (!stem) continue;
            const full = path.join(dir, fn);
            if (!winByNorm.has(stem)) winByNorm.set(stem, []);
            winByNorm.get(stem).push(full);
        }
    }

    // 4. catalog-builder/raw_cache/local_ingested.json
    const localIngByCid = new Map();
    if (fs.existsSync(LOCAL_INGESTED_PATH)) {
        try {
            const raw = JSON.parse(fs.readFileSync(LOCAL_INGESTED_PATH, "utf8"));
            const arr = Array.isArray(raw) ? raw : (raw.fonts || raw.families || []);
            for (const rec of arr) {
                if (!rec?.canonicalId || !rec.localArchive) continue;
                const full = path.isAbsolute(rec.localArchive)
                    ? rec.localArchive
                    : path.join(RAW_CACHE_DIR, rec.localArchive);
                if (fs.existsSync(full)) {
                    localIngByCid.set(rec.canonicalId, {
                        source: "local_ingested",
                        archivePath: full,
                        fontPaths: [],
                        resolvedFrom: full,
                    });
                }
            }
        } catch {}
    }

    function resolve(font) {
        const cid = font.canonicalId;
        const archHit = archiveByCid.get(cid) || localIngByCid.get(cid) || null;
        const nk = normKey(font.family);
        const vaultHit = vaultByCid.get(cid) || (nk ? vaultByNorm.get(nk) : null) || null;
        const winHit = (!archHit && !vaultHit && nk) ? (winByNorm.get(nk) || null) : null;

        if (!archHit && !vaultHit && !winHit) return null;

        const source = (vaultHit && archHit)
            ? `vault_db+${archHit.source}`
            : vaultHit
                ? "vault_db"
                : archHit
                    ? archHit.source
                    : "windows_fonts";

        return {
            source,
            archivePath: archHit ? archHit.archivePath : "",
            fontPaths: vaultHit ? vaultHit.fontPaths : (winHit || []),
            resolvedFrom: vaultHit ? vaultHit.resolvedFrom : (archHit ? archHit.resolvedFrom : winHit[0]),
        };
    }

    return {
        resolve,
        counts: {
            archives: archiveByCid.size,
            vaultByCid: vaultByCid.size,
            vaultByNorm: vaultByNorm.size,
            winStems: winByNorm.size,
            localIngested: localIngByCid.size,
        },
    };
}

function selectPilotFonts(fonts, sourceIdx) {
    const isArFont = (f) => Array.isArray(f.scripts) && f.scripts.some((s) => /arab/i.test(s));
    const resolvedAr = [];
    const resolvedLat = [];
    const byCid = new Map();

    for (const f of fonts) {
        const src = sourceIdx.resolve(f);
        if (!src) continue;
        byCid.set(f.canonicalId, { font: f, src });
        if (isArFont(f)) resolvedAr.push({ font: f, src });
        else resolvedLat.push({ font: f, src });
    }

    const picked = [];
    const used = new Set();
    const add = (item, bucketTag) => {
        if (!item || used.has(item.font.canonicalId)) return false;
        used.add(item.font.canonicalId);
        picked.push({ ...item, bucketTag });
        return true;
    };

    // --- 50 Arabic / Bilingual (always includes Alan Sans) ---
    if (byCid.has("alan-sans")) add(byCid.get("alan-sans"), "ar_alan_sans");

    const preferredArRe = /^(cairo|tajawal|amiri|noto\s*naskh|noto\s*kufi|noto\s*nastaliq|ibm\s*plex\s*sans\s*arabic|readex\s*pro|aref\s*ruqaa|reem\s*kufi|scheherazade|almarai|changa|el\s*messiri|lalezar|markazi|lateef|harmattan|lemonada|mada|mirza|rakkas|gulzar|vazirmatn|rubik|alexandria|baloo\s*bhaijaan|katibeh|jomhuria|qahiri)/i;
    for (const item of resolvedAr) {
        if (picked.length >= 20) break;
        if (preferredArRe.test(String(item.font.family || "").trim())) {
            add(item, "ar_flagship");
        }
    }

    // Ensure coverage across vk_topic, fontshub, dafontfile, vault_db
    for (const srcName of ["fontshub", "vk_topic", "dafontfile", "vault_db"]) {
        let added = 0;
        const pool = resolvedAr.filter((x) => x.src.source.includes(srcName) && !used.has(x.font.canonicalId));
        const step = Math.max(1, Math.floor(pool.length / 8));
        for (let i = 0; i < pool.length && added < 7 && picked.length < 50; i += step) {
            if (add(pool[i], `ar_${srcName}`)) added++;
        }
    }

    // Fill remaining Arabic up to 50 evenly across sorted catalog
    if (picked.length < 50) {
        const rem = resolvedAr.filter((x) => !used.has(x.font.canonicalId));
        const step = Math.max(1, Math.floor(rem.length / Math.max(1, 50 - picked.length)));
        for (let i = 0; i < rem.length && picked.length < 50; i += step) {
            add(rem[i], "ar_sample");
        }
        for (let i = 0; i < rem.length && picked.length < 50; i++) {
            add(rem[i], "ar_sample");
        }
    }

    // --- 50 Diverse Latin Fonts ---
    const targetTotal = 100;
    const pickStratified = (pred, maxCount, tag) => {
        const pool = resolvedLat.filter((x) => !used.has(x.font.canonicalId) && pred(x.font, x.src));
        const step = Math.max(1, Math.floor(pool.length / Math.max(1, maxCount)));
        let n = 0;
        for (let i = 0; i < pool.length && n < maxCount && picked.length < targetTotal; i += step) {
            if (add(pool[i], tag)) n++;
        }
    };

    // Variable fonts (8)
    pickStratified((f) => Boolean(f.isVariable), 8, "lat_variable");
    // Condensed (6)
    pickStratified((f) => f.widthMin === 1 || /\b(cond|condensed|narrow|compress|compressed)\b/i.test(f.family || ""), 6, "lat_condensed");
    // Extended (6)
    pickStratified((f) => f.widthMin === 3 || /\b(extend|extended|wide|expand|expanded)\b/i.test(f.family || ""), 6, "lat_extended");
    // Thin / Light (5)
    pickStratified((f) => (f.weightMin || 400) <= 200 || /\b(thin|hairline|ultralight)\b/i.test(f.family || ""), 5, "lat_thin");
    // Black / Heavy (5)
    pickStratified((f) => (f.weightMax || 400) >= 800 || /\b(black|heavy|ultra|extrabold)\b/i.test(f.family || ""), 5, "lat_heavy");
    // High-contrast serif / didone (6)
    pickStratified((f) => (f.contrast || 0) >= 3 || /\b(didot|bodoni|playfair|didone|vogue|fashion)\b/i.test(f.family || ""), 6, "lat_high_contrast");
    // Low-contrast sans / mono (5)
    pickStratified((f) => (f.categories || []).some((c) => /mono/i.test(c)) || /\b(mono|code|inter|roboto|helvetica|montserrat)\b/i.test(f.family || ""), 5, "lat_low_contrast");
    // Symbol / icon / dingbat (5)
    pickStratified((f) => /\b(dingbat|icons?|symbols?|ornaments?|emoji|glyph|wingding|webding)\b/i.test(f.family || "") || (f.categories || []).some((c) => /symbol|icon|dingbat/i.test(c)), 5, "lat_symbol");
    // Fill to 100
    pickStratified(() => true, targetTotal - picked.length, "lat_general");

    return picked;
}

function calibrateMetrics(recordsMap) {
    const okRecs = Object.values(recordsMap).filter((r) => r && r.ok);
    const latinXh = okRecs.filter((r) => r.xHeightBasis === "latin" && typeof r.xHeightRatio === "number").map((r) => r.xHeightRatio);
    const arabicXh = okRecs.filter((r) => r.xHeightBasis === "arabic" && typeof r.xHeightRatio === "number").map((r) => r.xHeightRatio);
    const contrasts = okRecs.filter((r) => typeof r.contrastRatio === "number").map((r) => r.contrastRatio);
    const widths = okRecs.filter((r) => typeof r.widthRatio === "number").map((r) => r.widthRatio);

    const cutoffs = {
        xHeightLatin: { p30: roundOrNull(percentile(latinXh, 30), 3), p70: roundOrNull(percentile(latinXh, 70), 3), n: latinXh.length },
        xHeightArabic: { p30: roundOrNull(percentile(arabicXh, 30), 3), p70: roundOrNull(percentile(arabicXh, 70), 3), n: arabicXh.length },
        contrast: { p35: roundOrNull(percentile(contrasts, 35), 2), p70: roundOrNull(percentile(contrasts, 70), 2), n: contrasts.length },
        width: { p20: roundOrNull(percentile(widths, 20), 3), p80: roundOrNull(percentile(widths, 80), 3), n: widths.length },
    };

    for (const r of okRecs) {
        if (r.xHeightBasis === "latin" && typeof r.xHeightRatio === "number") {
            r.xHeight = bucket3(r.xHeightRatio, cutoffs.xHeightLatin.p30, cutoffs.xHeightLatin.p70);
        } else if (r.xHeightBasis === "arabic" && typeof r.xHeightRatio === "number") {
            r.xHeight = bucket3(r.xHeightRatio, cutoffs.xHeightArabic.p30, cutoffs.xHeightArabic.p70);
        } else {
            r.xHeight = 0;
        }

        if (typeof r.contrastRatio === "number") {
            r.contrast = bucket3(r.contrastRatio, cutoffs.contrast.p35, cutoffs.contrast.p70);
        } else {
            r.contrast = 0;
        }

        if (typeof r.widthRatioMin === "number" && typeof r.widthRatioMax === "number") {
            r.widthMin = bucket3(r.widthRatioMin, cutoffs.width.p20, cutoffs.width.p80);
            r.widthMax = bucket3(r.widthRatioMax, cutoffs.width.p20, cutoffs.width.p80);
        } else if (typeof r.widthRatio === "number") {
            const b = bucket3(r.widthRatio, cutoffs.width.p20, cutoffs.width.p80);
            r.widthMin = b;
            r.widthMax = b;
        }
    }
    return cutoffs;
}

function roundOrNull(val, digits) {
    if (val === null || val === undefined || !Number.isFinite(val)) return null;
    const f = Math.pow(10, digits);
    return Math.round(val * f) / f;
}

function escHtml(s) {
    return String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function generateReviewHtml({ items, records, previewSvgs, cutoffs, stats, alanBefore, alanAfter }) {
    const okItems = items.filter((it) => records[it.font.canonicalId]?.ok);

    const cardHtml = (it) => {
        const cid = it.font.canonicalId;
        const r = records[cid];
        const svg = previewSvgs[cid] || '<span class="no-svg">no vector preview</span>';
        const badges = [];
        if (r.supportsArabic) badges.push("AR");
        if (r.isVariable) badges.push("VAR");
        if (r.isBrokenOrSymbol) badges.push("BROKEN/SYM");
        if (r.hasWorkingTashkeel) badges.push("tashkeel✓");
        else if (r.hasTashkeelGlyphs) badges.push("tashkeel-noGPOS");
        if (r.hasKashida) badges.push("kashida");
        if (r.supportsPersian) badges.push("FA");
        if (r.supportsUrdu) badges.push("UR");
        if (r.supportsKurdish) badges.push("CKB");
        if (r.hasArabicNumerals) badges.push("٠-٩");
        if (r.isBilingualBalanced) badges.push("bilingual✓");

        return `<div class="card${r.isBrokenOrSymbol ? " card-warn" : ""}">
  <div class="spec">${svg}</div>
  <div class="meta">
    <div class="name" title="${escHtml(cid)}">${escHtml(it.font.family)}</div>
    <div class="sub">${escHtml(it.src.source)} · ${r.stylesCount} styles · wt ${r.weightMin}–${r.weightMax}</div>
    <div class="grid-m">
      <span><b>xH</b> ${r.xHeight} (${r.xHeightRatio ?? "—"} ${r.xHeightBasis ? r.xHeightBasis[0].toUpperCase() : ""})</span>
      <span><b>cnt</b> ${r.contrast} (${r.contrastRatio ?? "—"})</span>
      <span><b>wid</b> ${r.widthMin}–${r.widthMax} (${r.widthRatio ?? "—"})</span>
      <span><b>vWt</b> ${r.visualWeight ?? "—"} (${r.inkDensity ?? "—"})</span>
    </div>
    <div class="badges">${badges.map((b) => `<span class="badge">${escHtml(b)}</span>`).join("")}</div>
  </div>
</div>`;
    };

    const section = (title, subset, note = "") => {
        if (!subset.length) return "";
        return `<section class="sec">
  <h2>${escHtml(title)} <span class="cnt">${subset.length}</span></h2>
  ${note ? `<p class="note">${escHtml(note)}</p>` : ""}
  <div class="cards">${subset.slice(0, 20).map(cardHtml).join("\n")}</div>
</section>`;
    };

    const countBy = (arr, fn) => {
        const m = {};
        for (const r of arr) {
            const k = String(fn(r));
            m[k] = (m[k] || 0) + 1;
        }
        return m;
    };

    const okRecs = Object.values(records).filter((r) => r && r.ok);
    const arRecs = okRecs.filter((r) => r.supportsArabic);
    const xhDist = countBy(okRecs, (r) => r.xHeight);
    const xhLatDist = countBy(okRecs.filter((r) => r.xHeightBasis === "latin"), (r) => r.xHeight);
    const xhArDist = countBy(okRecs.filter((r) => r.xHeightBasis === "arabic"), (r) => r.xHeight);
    const cDist = countBy(okRecs, (r) => r.contrast);
    const wDist = countBy(okRecs, (r) => r.widthMin);
    const techCounts = {
        hasTashkeelGlyphs: arRecs.filter((r) => r.hasTashkeelGlyphs).length,
        hasWorkingTashkeel: arRecs.filter((r) => r.hasWorkingTashkeel).length,
        hasKashida: arRecs.filter((r) => r.hasKashida).length,
        supportsPersian: arRecs.filter((r) => r.supportsPersian).length,
        supportsUrdu: arRecs.filter((r) => r.supportsUrdu).length,
        supportsKurdish: arRecs.filter((r) => r.supportsKurdish).length,
        hasArabicNumerals: arRecs.filter((r) => r.hasArabicNumerals).length,
        isBilingualBalanced: arRecs.filter((r) => r.isBilingualBalanced).length,
    };

    const alanHtml = alanAfter
        ? `<div class="alan-box">
  <h3>Alan Sans Verification (Known Bug Fix)</h3>
  <div class="alan-cols">
    <div><div class="lbl">Before (catalog_master.json.gz)</div><code>weightMin: ${alanBefore?.weightMin}, weightMax: ${alanBefore?.weightMax}, isVariable: ${alanBefore?.isVariable}, stylesCount: ${alanBefore?.stylesCount}, contrast: ${alanBefore?.contrast ?? 0}, xHeight: ${alanBefore?.xHeight ?? 0}</code></div>
    <div><div class="lbl">After (Layer 1 Geometry v2)</div><code>weightMin: ${alanAfter.weightMin}, weightMax: ${alanAfter.weightMax}, isVariable: ${alanAfter.isVariable}, stylesCount: ${alanAfter.stylesCount}, contrast: ${alanAfter.contrast} (${alanAfter.contrastRatio}), xHeight: ${alanAfter.xHeight} (${alanAfter.xHeightRatio} ${alanAfter.xHeightBasis}), visualWeight: ${alanAfter.visualWeight}, workingTashkeel: ${alanAfter.hasWorkingTashkeel}</code></div>
  </div>
</div>`
        : "";

    const fmtDist = (m) => `0=${m[0] || 0} · 1=${m[1] || 0} · 2=${m[2] || 0} · 3=${m[3] || 0}`;

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Phase M1 Layer 1 Geometry Pilot Review</title>
<style>
  :root { --bg:#fafafa; --card:#fff; --ink:#141414; --muted:#666; --line:#e4e4e4; --warn:#b45309; --warn-bg:#fffbeb; }
  * { box-sizing:border-box; }
  body { margin:0; padding:28px 32px 64px; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); font-size:13px; line-height:1.45; }
  h1 { margin:0 0 6px; font-size:22px; letter-spacing:-0.02em; }
  h2 { margin:28px 0 8px; font-size:15px; display:flex; align-items:center; gap:8px; border-bottom:1px solid var(--line); padding-bottom:6px; }
  h3 { margin:0 0 8px; font-size:13px; }
  .lead { color:var(--muted); margin:0 0 18px; }
  .cnt { font-size:11px; font-weight:600; background:#eee; padding:1px 7px; border-radius:999px; color:#333; }
  .note { color:var(--muted); margin:0 0 10px; font-size:12px; }
  .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:10px; margin-bottom:16px; }
  .stat { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:10px 12px; }
  .stat .k { font-size:11px; color:var(--muted); text-transform:uppercase; letter-spacing:0.04em; }
  .stat .v { font-size:19px; font-weight:700; margin-top:2px; font-variant-numeric:tabular-nums; }
  .alan-box { background:#f4f4f5; border:1px solid #d4d4d8; border-radius:8px; padding:12px 14px; margin-bottom:16px; }
  .alan-cols { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:10px; }
  .alan-box .lbl { font-size:11px; color:var(--muted); margin-bottom:4px; }
  .alan-box code { display:block; background:#fff; border:1px solid var(--line); border-radius:5px; padding:7px 9px; font-size:11.5px; word-break:break-word; }
  table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--line); margin-bottom:16px; font-size:12px; }
  th, td { text-align:left; padding:7px 10px; border-bottom:1px solid var(--line); }
  th { background:#f5f5f5; font-weight:600; }
  .cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(265px,1fr)); gap:12px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:8px; overflow:hidden; display:flex; flex-direction:column; }
  .card-warn { border-color:var(--warn); background:var(--warn-bg); }
  .spec { height:86px; display:flex; align-items:center; justify-content:center; padding:10px 14px; border-bottom:1px solid var(--line); background:#fff; color:#111; }
  .spec svg { width:100%; height:100%; max-height:66px; }
  .no-svg { color:#999; font-size:11px; }
  .meta { padding:9px 11px; display:flex; flex-direction:column; gap:4px; }
  .name { font-weight:700; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .sub { font-size:11px; color:var(--muted); }
  .grid-m { display:grid; grid-template-columns:1fr 1fr; gap:2px 8px; font-size:11px; font-variant-numeric:tabular-nums; margin-top:2px; }
  .badges { display:flex; flex-wrap:wrap; gap:4px; margin-top:4px; }
  .badge { font-size:10px; padding:1px 5px; border-radius:4px; background:#efefef; color:#222; font-weight:600; }
</style>
</head>
<body>
  <h1>Phase M1 — Layer 1 Geometry Pilot Review</h1>
  <p class="lead">Offline vector outline verification (<code>fontTools</code> + <code>cv2.distanceTransform</code>). Generated ${escHtml(new Date().toISOString())}. Inline SVGs render directly from measured glyph outlines.</p>

  <div class="stats">
    <div class="stat"><div class="k">Pilot Analyzed</div><div class="v">${stats.ok} / ${stats.total} (${stats.okPct}%)</div></div>
    <div class="stat"><div class="k">Arabic Detected</div><div class="v">${stats.arabicOk}</div></div>
    <div class="stat"><div class="k">Contrast Measured</div><div class="v">${stats.contrastOk} / ${stats.ok}</div></div>
    <div class="stat"><div class="k">Broken / Symbol</div><div class="v">${stats.brokenCount}</div></div>
    <div class="stat"><div class="k">Throughput</div><div class="v">${stats.fontsPerSec} /s</div></div>
    <div class="stat"><div class="k">Est. Full Sweep ETA</div><div class="v">${escHtml(stats.etaLabel)}</div></div>
  </div>

  ${alanHtml}

  <table>
    <thead><tr><th>Metric</th><th>Calibration Cutoffs</th><th>Bucket Distribution (0=unk, 1=low, 2=mid, 3=high)</th></tr></thead>
    <tbody>
      <tr><td>xHeight (all)</td><td>Latin p30=${cutoffs.xHeightLatin.p30} / p70=${cutoffs.xHeightLatin.p70} (n=${cutoffs.xHeightLatin.n}) · Arabic p30=${cutoffs.xHeightArabic.p30} / p70=${cutoffs.xHeightArabic.p70} (n=${cutoffs.xHeightArabic.n})</td><td>${fmtDist(xhDist)}</td></tr>
      <tr><td>xHeight (Latin basis)</td><td>p30=${cutoffs.xHeightLatin.p30}, p70=${cutoffs.xHeightLatin.p70}</td><td>${fmtDist(xhLatDist)}</td></tr>
      <tr><td>xHeight (Arabic basis)</td><td>p30=${cutoffs.xHeightArabic.p30}, p70=${cutoffs.xHeightArabic.p70}</td><td>${fmtDist(xhArDist)}</td></tr>
      <tr><td>Contrast (p90/p15 ridge)</td><td>p35=${cutoffs.contrast.p35}, p70=${cutoffs.contrast.p70} (n=${cutoffs.contrast.n})</td><td>${fmtDist(cDist)}</td></tr>
      <tr><td>Width (adv / refH)</td><td>p20=${cutoffs.width.p20}, p80=${cutoffs.width.p80} (n=${cutoffs.width.n})</td><td>${fmtDist(wDist)}</td></tr>
    </tbody>
  </table>

  <table>
    <thead><tr><th>Arabic Technical Flag (n=${arRecs.length})</th><th>Count</th><th>%</th></tr></thead>
    <tbody>
      ${Object.entries(techCounts).map(([k, v]) => `<tr><td><code>${k}</code></td><td>${v}</td><td>${arRecs.length ? Math.round((v / arRecs.length) * 100) : 0}%</td></tr>`).join("")}
    </tbody>
  </table>

  ${section("xHeight — Latin Low (1)", okItems.filter((it) => { const r = records[it.font.canonicalId]; return r.xHeightBasis === "latin" && r.xHeight === 1; }))}
  ${section("xHeight — Latin Mid (2)", okItems.filter((it) => { const r = records[it.font.canonicalId]; return r.xHeightBasis === "latin" && r.xHeight === 2; }))}
  ${section("xHeight — Latin High (3)", okItems.filter((it) => { const r = records[it.font.canonicalId]; return r.xHeightBasis === "latin" && r.xHeight === 3; }))}
  ${section("xHeight — Arabic Low / Mid / High", okItems.filter((it) => records[it.font.canonicalId].xHeightBasis === "arabic"), "Measured as median dotless body glyph height ÷ Alef height when Latin is absent.")}
  ${section("Contrast — Low / Monoline (1)", okItems.filter((it) => records[it.font.canonicalId].contrast === 1))}
  ${section("Contrast — Medium (2)", okItems.filter((it) => records[it.font.canonicalId].contrast === 2))}
  ${section("Contrast — High (3)", okItems.filter((it) => records[it.font.canonicalId].contrast === 3))}
  ${section("Width — Condensed (1)", okItems.filter((it) => records[it.font.canonicalId].widthMin === 1))}
  ${section("Width — Normal (2)", okItems.filter((it) => records[it.font.canonicalId].widthMin === 2))}
  ${section("Width — Extended (3)", okItems.filter((it) => records[it.font.canonicalId].widthMax === 3))}
  ${section("Visual Weight — Light (<360)", okItems.filter((it) => (records[it.font.canonicalId].visualWeight || 500) < 360))}
  ${section("Visual Weight — Regular / Medium (360–590)", okItems.filter((it) => { const w = records[it.font.canonicalId].visualWeight; return w >= 360 && w <= 590; }))}
  ${section("Visual Weight — Heavy (>590)", okItems.filter((it) => (records[it.font.canonicalId].visualWeight || 0) > 590))}
  ${section("Arabic Technical Flags (Working Tashkeel / Kashida / FA / UR / CKB / ٠-٩)", okItems.filter((it) => { const r = records[it.font.canonicalId]; return r.supportsArabic && (r.hasWorkingTashkeel || r.hasKashida || r.supportsPersian || r.supportsUrdu || r.supportsKurdish || r.hasArabicNumerals); }))}
  ${section("Broken / Symbol / Dingbat Detection", okItems.filter((it) => records[it.font.canonicalId].isBrokenOrSymbol))}
</body>
</html>`;
    return html;
}

function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "unknown";
    const s = Math.round(seconds);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${rem}s`;
    return `${rem}s`;
}

async function main() {
    const isPilot = process.argv.includes("--pilot");
    const workersCount = Math.max(1, Math.min(10, Number(getArg("workers", "6")) || 6));
    const checkpointEvery = Math.max(25, Number(getArg("checkpoint", "300")) || 300);
    const outputPath = path.resolve(
        getArg("output", path.join(SNAPSHOT_DIR, isPilot ? "font_metrics_v2_pilot.json" : "font_metrics_v2.json"))
    );
    const reviewHtmlPath = path.resolve(
        getArg("review-html", path.join(ROOT_DIR, "docs", "metadata", "review_m1_geometry.html"))
    );

    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
    const fonts = cat.fonts || [];
    const sourceIdx = buildSourceIndex();
    console.log(`[geom-v2] Indexed local sources:`, sourceIdx.counts);

    let queue = [];
    if (isPilot) {
        queue = selectPilotFonts(fonts, sourceIdx);
    } else {
        for (const f of fonts) {
            const src = sourceIdx.resolve(f);
            if (src) queue.push({ font: f, src, bucketTag: "full" });
        }
    }

    let records = {};
    if (!isPilot && fs.existsSync(outputPath)) {
        try {
            records = JSON.parse(fs.readFileSync(outputPath, "utf8")) || {};
        } catch {}
    }

    const work = isPilot
        ? queue
        : queue.filter((it) => !records[it.font.canonicalId]?.ok);

    console.log(`[geom-v2] Mode=${isPilot ? "PILOT" : "FULL"} | selected=${queue.length} | toRun=${work.length} | workers=${workersCount}`);

    const t0 = Date.now();
    const previewSvgs = {};
    let cursor = 0;
    let done = 0;
    let ok = 0;
    let fail = 0;

    await Promise.all(
        Array.from({ length: workersCount }, async () => {
            const w = new PythonGeometryWorker(PY_WORKER_PATH);
            try {
                while (true) {
                    const i = cursor++;
                    if (i >= work.length) break;
                    const item = work[i];
                    const cid = item.font.canonicalId;
                    const res = await w.analyze({
                        canonicalId: cid,
                        source: item.src.source,
                        archivePath: item.src.archivePath,
                        fontPaths: item.src.fontPaths,
                        resolvedFrom: item.src.resolvedFrom,
                        includePreviewSvg: isPilot,
                    });
                    if (res && res.ok) {
                        const { id, previewSvg, canonicalId, ...clean } = res;
                        records[cid] = clean;
                        if (isPilot && previewSvg) previewSvgs[cid] = previewSvg;
                        ok++;
                    } else {
                        records[cid] = {
                            ok: false,
                            error: res?.error || "fail",
                            resolvedFrom: item.src.resolvedFrom,
                        };
                        fail++;
                    }
                    done++;
                    if (done % 20 === 0 && isPilot) {
                        console.log(`[geom-v2] pilot ${done}/${work.length} (ok=${ok}, fail=${fail})`);
                    } else if (!isPilot && done % checkpointEvery === 0) {
                        writeFileAtomic(outputPath, JSON.stringify(records));
                        const elapsed = (Date.now() - t0) / 1000;
                        const rate = done / Math.max(0.01, elapsed);
                        console.log(`[geom-v2] ${done}/${work.length} (ok=${ok}, fail=${fail}, ${rate.toFixed(1)}/s)`);
                    }
                }
            } finally {
                w.close();
            }
        })
    );

    const elapsedSec = (Date.now() - t0) / 1000;
    const rate = done / Math.max(0.01, elapsedSec);

    const cutoffs = calibrateMetrics(records);
    ensureDir(path.dirname(outputPath));
    writeFileAtomic(outputPath, JSON.stringify(records, null, isPilot ? 2 : 0));

    const totalResolvable = fonts.filter((f) => sourceIdx.resolve(f)).length;
    const etaSec = totalResolvable / Math.max(0.1, rate);
    const okRecs = Object.values(records).filter((r) => r && r.ok);
    const failList = Object.entries(records).filter(([, r]) => r && !r.ok);
    const arRecs = okRecs.filter((r) => r.supportsArabic);
    const contrastOk = okRecs.filter((r) => typeof r.contrastRatio === "number").length;
    const brokenCount = okRecs.filter((r) => r.isBrokenOrSymbol).length;
    const totalCount = queue.length;

    const stats = {
        total: totalCount,
        ok: okRecs.length,
        fail: failList.length,
        okPct: totalCount ? Math.round((okRecs.length / totalCount) * 1000) / 10 : 0,
        arabicOk: arRecs.length,
        contrastOk,
        brokenCount,
        elapsedSec: Math.round(elapsedSec * 10) / 10,
        fontsPerSec: Math.round(rate * 10) / 10,
        totalResolvable,
        etaLabel: formatDuration(etaSec),
    };

    const alanBefore = fonts.find((f) => f.canonicalId === "alan-sans") || null;
    const alanAfter = records["alan-sans"] || null;

    if (!isPilot) {
        // Sample up to 20 fonts per review bucket + alan-sans and fetch inline vector SVGs for review HTML
        const sampleBuckets = [
            (r) => r.xHeightBasis === "latin" && r.xHeight === 1,
            (r) => r.xHeightBasis === "latin" && r.xHeight === 2,
            (r) => r.xHeightBasis === "latin" && r.xHeight === 3,
            (r) => r.xHeightBasis === "arabic",
            (r) => r.contrast === 1,
            (r) => r.contrast === 2,
            (r) => r.contrast === 3,
            (r) => r.widthMin === 1,
            (r) => r.widthMin === 2,
            (r) => r.widthMax === 3,
            (r) => (r.visualWeight || 500) < 360,
            (r) => r.visualWeight >= 360 && r.visualWeight <= 590,
            (r) => (r.visualWeight || 0) > 590,
            (r) => r.supportsArabic && (r.hasWorkingTashkeel || r.hasKashida || r.supportsPersian || r.supportsUrdu || r.supportsKurdish || r.hasArabicNumerals),
            (r) => r.isBrokenOrSymbol,
        ];
        const sampleItemsMap = new Map();
        for (const pred of sampleBuckets) {
            let n = 0;
            for (const it of queue) {
                const r = records[it.font.canonicalId];
                if (!r || !r.ok || !pred(r)) continue;
                sampleItemsMap.set(it.font.canonicalId, it);
                if (++n >= 20) break;
            }
        }
        const sampleItems = Array.from(sampleItemsMap.values());
        console.log(`[geom-v2] Rendering ${sampleItems.length} inline SVG previews for ${reviewHtmlPath}...`);
        const svgWorker = new PythonGeometryWorker(PY_WORKER_PATH);
        try {
            for (const it of sampleItems) {
                const cid = it.font.canonicalId;
                const res = await svgWorker.analyze({
                    canonicalId: cid,
                    source: it.src.source,
                    archivePath: it.src.archivePath,
                    fontPaths: it.src.fontPaths,
                    resolvedFrom: it.src.resolvedFrom,
                    includePreviewSvg: true,
                });
                if (res && res.ok && res.previewSvg) {
                    previewSvgs[cid] = res.previewSvg;
                }
            }
        } finally {
            svgWorker.close();
        }
    }

    ensureDir(path.dirname(reviewHtmlPath));
    const html = generateReviewHtml({ items: queue, records, previewSvgs, cutoffs, stats, alanBefore, alanAfter });
    writeFileAtomic(reviewHtmlPath, html);

    const bucketCounts = (arr, fn) => {
        const out = { 0: 0, 1: 0, 2: 0, 3: 0 };
        for (const r of arr) out[fn(r)] = (out[fn(r)] || 0) + 1;
        return out;
    };

    const failReasons = {};
    for (const [, r] of failList) {
        const k = String(r.error || "unknown");
        failReasons[k] = (failReasons[k] || 0) + 1;
    }

    console.log(JSON.stringify({
        stats,
        outputPath,
        reviewHtmlPath,
        cutoffs,
        distributions: {
            xHeightAll: bucketCounts(okRecs, (r) => r.xHeight),
            xHeightLatin: bucketCounts(okRecs.filter((r) => r.xHeightBasis === "latin"), (r) => r.xHeight),
            xHeightArabic: bucketCounts(okRecs.filter((r) => r.xHeightBasis === "arabic"), (r) => r.xHeight),
            contrast: bucketCounts(okRecs, (r) => r.contrast),
            widthMin: bucketCounts(okRecs, (r) => r.widthMin),
            widthMax: bucketCounts(okRecs, (r) => r.widthMax),
        },
        arabicTech: {
            totalArabic: arRecs.length,
            hasTashkeelGlyphs: arRecs.filter((r) => r.hasTashkeelGlyphs).length,
            hasWorkingTashkeel: arRecs.filter((r) => r.hasWorkingTashkeel).length,
            hasKashida: arRecs.filter((r) => r.hasKashida).length,
            supportsPersian: arRecs.filter((r) => r.supportsPersian).length,
            supportsUrdu: arRecs.filter((r) => r.supportsUrdu).length,
            supportsKurdish: arRecs.filter((r) => r.supportsKurdish).length,
            hasArabicNumerals: arRecs.filter((r) => r.hasArabicNumerals).length,
            isBilingualBalanced: arRecs.filter((r) => r.isBilingualBalanced).length,
        },
        alanBefore: alanBefore ? {
            weightMin: alanBefore.weightMin,
            weightMax: alanBefore.weightMax,
            isVariable: alanBefore.isVariable,
            stylesCount: alanBefore.stylesCount,
            xHeight: alanBefore.xHeight,
            contrast: alanBefore.contrast || 0,
        } : null,
        alanAfter,
        failReasons,
        failedSample: failList.slice(0, 20).map(([cid, r]) => ({ cid, error: r.error, resolvedFrom: r.resolvedFrom })),
    }, null, 2));
}

main().catch((err) => {
    console.error("[geom-v2] FATAL:", err);
    process.exit(1);
});
