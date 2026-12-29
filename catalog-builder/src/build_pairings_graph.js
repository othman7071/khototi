"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const SNAPSHOTS_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOTS_DIR, "catalog_master.json.gz");
const EMB_BIN_PATH = path.join(SNAPSHOTS_DIR, "font_embeddings.bin");
const EMB_IDS_PATH = path.join(SNAPSHOTS_DIR, "font_embeddings_ids.json.gz");
const OUTPUT_PATH = path.join(SNAPSHOTS_DIR, "pairings_graph.json.gz");
const MANIFEST_PATH = path.join(SNAPSHOTS_DIR, "manifest.json");

const HARVEST_DIR = process.env.KHOTOTI_HARVEST_DIR || path.join(os.tmpdir(), "khototi_v9_harvest");
const FIU_CACHE = path.join(HARVEST_DIR, "fiu_edges.jsonl");
const TW_CACHE = path.join(HARVEST_DIR, "typewolf_edges.jsonl");
const FS_CACHE = path.join(HARVEST_DIR, "fontshare_edges.json");
const FT_CACHE = path.join(HARVEST_DIR, "fonttrio_edges.json");
const CURATED_CACHE = path.join(HARVEST_DIR, "curated_bilingual.json");

const TOP_LATIN_NODES = 5000;
const TOP_K_PER_MODE = 16;

const BROKEN_RE =
    /\b(bundle|various|companies|products|megapack|superpack|pack\s*\d|fonts?\s+for\s+|collection\s*\d|complete\s+pack|archive|incomplete(?:\s+set)?|full\s+font\s+families|font\s+families|cloud\s+fonts|global\s+fonts|corporate\s+fonts|\+\s*cnt|from\s+microsoft|font\s+family\s*\+)\b/i;

const LATIN_TO_ARABIC_AFFINITY = {
    "Sans Serif": { primary: ["modern-sans", "kufi"], secondary: ["naskh", "display-arabic"], label: "Sans Serif" },
    Monospace: { primary: ["modern-sans", "kufi"], secondary: ["naskh"], label: "Monospace" },
    Serif: { primary: ["naskh", "maghribi"], secondary: ["thuluth", "modern-sans"], label: "Serif" },
    "Slab Serif": { primary: ["kufi", "naskh", "display-arabic"], secondary: ["modern-sans"], label: "Slab Serif" },
    Display: { primary: ["display-arabic", "thuluth", "kufi"], secondary: ["modern-sans", "ruqah"], label: "Display" },
    Blackletter: { primary: ["thuluth", "diwani", "display-arabic"], secondary: ["kufi", "maghribi"], label: "Blackletter" },
    Script: { primary: ["diwani", "ruqah", "freehand", "nastaliq"], secondary: ["thuluth", "naskh"], label: "Script" },
    Handwritten: { primary: ["freehand", "ruqah", "diwani"], secondary: ["display-arabic", "nastaliq"], label: "Handwritten" },
};

const ARABIC_STYLE_LABELS = {
    "modern-sans": "Modern Sans",
    kufi: "Kufi",
    naskh: "Naskh",
    "display-arabic": "Display Arabic",
    thuluth: "Thuluth",
    diwani: "Diwani",
    ruqah: "Ruq'ah",
    freehand: "Freehand",
    nastaliq: "Nastaliq",
    maghribi: "Maghribi",
};

const EXPRESSIVE_LATIN_CATS = new Set(["Display", "Serif", "Slab Serif", "Script", "Handwritten", "Blackletter"]);
const EXPRESSIVE_ARABIC_STYLES = new Set(["display-arabic", "thuluth", "diwani", "ruqah", "freehand", "nastaliq", "kufi"]);
const BODY_LATIN_CATS = new Set(["Sans Serif", "Serif"]);
const BODY_ARABIC_STYLES = new Set(["modern-sans", "naskh"]);

function isArabic(f) {
    if (!f) return false;
    const scripts = Array.isArray(f.scripts) ? f.scripts : [];
    if (scripts.some((s) => /arab/i.test(String(s || "")))) return true;
    if (Array.isArray(f.arabicStyles) && f.arabicStyles.length > 0) return true;
    return false;
}

function isBrokenOrExcluded(f) {
    if (!f) return true;
    if (f.isBrokenOrSymbol) return true;
    const name = String(f.family || "").trim();
    if (!name || name.length > 42 || /:\s*$/.test(name)) return true;
    if (BROKEN_RE.test(name)) return true;
    const rawCats = Array.isArray(f.categories) ? f.categories : [];
    if (rawCats.some((c) => /symbol|icon|dingbat|emoji|ornament/i.test(String(c || "")))) return true;
    return false;
}

function normalizeCategories(raw) {
    const arr = Array.isArray(raw) ? raw : [];
    const out = [];
    for (const c of arr) {
        const s = String(c || "").trim();
        if (!s) continue;
        if (/symbol|icon|dingbat|emoji|ornament/i.test(s)) out.push("Symbol & Icon");
        else if (/slab/i.test(s)) out.push("Slab Serif");
        else if (/sans/i.test(s)) out.push("Sans Serif");
        else if (/serif/i.test(s)) out.push("Serif");
        else if (/mono/i.test(s)) out.push("Monospace");
        else if (/blackletter|gothic|fraktur/i.test(s)) out.push("Blackletter");
        else if (/handwrit/i.test(s)) out.push("Handwritten");
        else if (/script|calligraph|brush/i.test(s)) out.push("Script");
        else if (/display|decorat|novelty|poster|title/i.test(s)) out.push("Display");
        else out.push(s);
    }
    return [...new Set(out)];
}

function normalizeArabicStyles(raw, hasAr) {
    if (!hasAr) return [];
    const arr = Array.isArray(raw) ? raw : [];
    const out = [];
    for (const s of arr) {
        const k = String(s || "").toLowerCase().trim();
        if (!k) continue;
        out.push(k);
    }
    return [...new Set(out)];
}

function normalizeXHeightBucket(xh, ratio) {
    const n = Number(xh || 0);
    if (n >= 1 && n <= 3) return n;
    if (typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0 && ratio < 1) {
        if (ratio < 0.62) return 1;
        if (ratio <= 0.74) return 2;
        return 3;
    }
    return 0;
}

function getEffectiveStylesCount(f) {
    const wmLen = Array.isArray(f.weightManifest) ? f.weightManifest.length : 0;
    const st = Number(f.stylesCount || 0);
    if (f.isVariable) return Math.max(st, wmLen, 6);
    return Math.max(st, wmLen, 1);
}

function normalizeFamilyStem(name) {
    return String(name || "")
        .toLowerCase()
        .replace(
            /\b(pro|std|lt|mt|bt|vf|variable|arabic|latin|ar|en|text|display|headline|condensed|narrow|expanded|extended|wide|mono|serif|sans|slab|script|rounded|soft|neue|new|next|alt|book|regular|bold|light|medium|thin|black|heavy|italic|oblique)\b/gi,
            " "
        )
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .join(" ");
}

function extractMetrics(f) {
    const hasAr = isArabic(f);
    const categories = normalizeCategories(f.categories);
    const arabicStyles = normalizeArabicStyles(f.arabicStyles, hasAr);
    const xHeightBucket = normalizeXHeightBucket(f.xHeight, f.xHeightRatio);
    const xHeightRatio =
        typeof f.xHeightRatio === "number" && Number.isFinite(f.xHeightRatio) && f.xHeightRatio > 0 && f.xHeightRatio < 1
            ? f.xHeightRatio
            : null;
    const contrastBucket = Number(f.contrast || 0);
    const contrastRatio =
        typeof f.contrastRatio === "number" && Number.isFinite(f.contrastRatio) && f.contrastRatio > 0
            ? f.contrastRatio
            : null;
    const visualWeight =
        typeof f.visualWeight === "number" && Number.isFinite(f.visualWeight) && f.visualWeight > 0
            ? f.visualWeight
            : null;
    const weightMin = Number(f.weightMin || 400);
    const weightMax = Number(f.weightMax || weightMin || 400);
    const stylesCount = getEffectiveStylesCount(f);
    const tags = new Set((Array.isArray(f.tags) ? f.tags : []).map((t) => String(t || "").toLowerCase().trim()).filter(Boolean));
    const subStyle = String(f.subStyle || "").toLowerCase().trim();
    const popScore = Number(f.popularity?.score || 0);
    const arScore = Number(f.popularity?.arabicScore || 0);
    const stem = normalizeFamilyStem(f.family);
    const hasPreview = Boolean(f.previewWoff2);

    return {
        hasAr,
        categories,
        arabicStyles,
        xHeightBucket,
        xHeightRatio,
        contrastBucket,
        contrastRatio,
        visualWeight,
        weightMin,
        weightMax,
        stylesCount,
        tags,
        subStyle,
        popScore,
        arScore,
        stem,
        hasPreview,
        isVariable: Boolean(f.isVariable),
        verifiedFoundry: Boolean(f.verifiedFoundry),
        capsOnly: Boolean(f.capsOnly),
    };
}

function isHeadingSource(src, m) {
    if (m.capsOnly) return true;
    if (m.weightMin >= 600) return true;
    if (m.hasAr) {
        if (m.arabicStyles.includes("naskh") && !m.arabicStyles.some((s) => s === "display-arabic" || s === "thuluth")) {
            return true; // Editorial Naskh like Amiri pairs wonderfully with Modern Sans body
        }
        if (m.arabicStyles.some((s) => EXPRESSIVE_ARABIC_STYLES.has(s))) return true;
        if (m.categories.some((c) => c === "Display" || c === "Script" || c === "Handwritten" || c === "Blackletter")) return true;
        return false;
    }
    if (m.categories.includes("Sans Serif") && !m.categories.includes("Display") && m.stylesCount >= 3) {
        return false;
    }
    if (m.categories.includes("Monospace")) return false;
    if (m.categories.some((c) => EXPRESSIVE_LATIN_CATS.has(c))) return true;
    return m.stylesCount <= 2;
}

function scoreXHeight(srcM, candM, maxPts) {
    if (srcM.xHeightRatio !== null && candM.xHeightRatio !== null) {
        const diff = Math.abs(srcM.xHeightRatio - candM.xHeightRatio);
        if (diff <= 0.025) return { pts: maxPts, reason: "Matching x-height" };
        if (diff <= 0.05) return { pts: Math.round(maxPts * 0.82), reason: "Close x-height proportion" };
        if (diff <= 0.085) return { pts: Math.round(maxPts * 0.58), reason: null };
        if (diff <= 0.13) return { pts: Math.round(maxPts * 0.32), reason: null };
        return { pts: Math.round(maxPts * 0.1), reason: null };
    }
    if (srcM.xHeightBucket > 0 && candM.xHeightBucket > 0) {
        const diff = Math.abs(srcM.xHeightBucket - candM.xHeightBucket);
        if (diff === 0) return { pts: Math.round(maxPts * 0.85), reason: "Matching x-height" };
        if (diff === 1) return { pts: Math.round(maxPts * 0.45), reason: null };
        return { pts: Math.round(maxPts * 0.12), reason: null };
    }
    return { pts: Math.round(maxPts * 0.42), reason: null };
}

function scoreContrastMatch(srcM, candM, maxPts) {
    if (srcM.contrastRatio !== null && candM.contrastRatio !== null) {
        const hi = Math.max(srcM.contrastRatio, candM.contrastRatio);
        const lo = Math.min(srcM.contrastRatio, candM.contrastRatio);
        const ratio = hi > 0 ? lo / hi : 0;
        if (ratio >= 0.88) return { pts: maxPts, reason: "Balanced stroke contrast" };
        if (ratio >= 0.75) return { pts: Math.round(maxPts * 0.8), reason: "Harmonious stroke contrast" };
        if (ratio >= 0.6) return { pts: Math.round(maxPts * 0.52), reason: null };
        if (ratio >= 0.45) return { pts: Math.round(maxPts * 0.28), reason: null };
        return { pts: Math.round(maxPts * 0.1), reason: null };
    }
    if (srcM.contrastBucket > 0 && candM.contrastBucket > 0) {
        const diff = Math.abs(srcM.contrastBucket - candM.contrastBucket);
        if (diff === 0) return { pts: Math.round(maxPts * 0.88), reason: "Balanced stroke contrast" };
        if (diff === 1) return { pts: Math.round(maxPts * 0.5), reason: null };
        return { pts: Math.round(maxPts * 0.14), reason: null };
    }
    return { pts: Math.round(maxPts * 0.42), reason: null };
}

function scoreVisualWeight(srcM, candM, maxPts) {
    if (srcM.visualWeight !== null && candM.visualWeight !== null) {
        const diff = Math.abs(srcM.visualWeight - candM.visualWeight);
        if (diff <= 35) return { pts: maxPts, reason: "Matched visual weight" };
        if (diff <= 75) return { pts: Math.round(maxPts * 0.78), reason: "Aligned typographic color" };
        if (diff <= 130) return { pts: Math.round(maxPts * 0.48), reason: null };
        if (diff <= 210) return { pts: Math.round(maxPts * 0.22), reason: null };
        return { pts: 1, reason: null };
    }
    const overlapMin = Math.max(srcM.weightMin, candM.weightMin);
    const overlapMax = Math.min(srcM.weightMax, candM.weightMax);
    if (overlapMax >= overlapMin) {
        const span = overlapMax - overlapMin;
        if (span >= 300) return { pts: Math.round(maxPts * 0.88), reason: "Wide overlapping weight range" };
        if (span >= 100) return { pts: Math.round(maxPts * 0.7), reason: "Compatible weight range" };
        return { pts: Math.round(maxPts * 0.55), reason: null };
    }
    const gap = overlapMin - overlapMax;
    if (gap <= 100) return { pts: Math.round(maxPts * 0.4), reason: null };
    return { pts: Math.round(maxPts * 0.15), reason: null };
}

function scoreBilingualClassification(srcM, candM, maxPts) {
    const arM = srcM.hasAr ? srcM : candM;
    const latM = srcM.hasAr ? candM : srcM;
    const arStyles = arM.arabicStyles;
    const latCats = latM.categories.length > 0 ? latM.categories : ["Sans Serif"];

    let bestPts = 0;
    let bestReason = null;

    for (const latCat of latCats) {
        const rule = LATIN_TO_ARABIC_AFFINITY[latCat];
        if (!rule) continue;
        for (const arSt of arStyles) {
            if (rule.primary.includes(arSt)) {
                const arLabel = ARABIC_STYLE_LABELS[arSt] || arSt;
                const reason = srcM.hasAr
                    ? `Complementary ${arLabel} ↔ ${rule.label}`
                    : `Complementary ${rule.label} ↔ ${arLabel}`;
                return { pts: maxPts, reason };
            }
            if (rule.secondary.includes(arSt) && bestPts < Math.round(maxPts * 0.68)) {
                bestPts = Math.round(maxPts * 0.68);
                const arLabel = ARABIC_STYLE_LABELS[arSt] || arSt;
                bestReason = srcM.hasAr
                    ? `Compatible ${arLabel} ↔ ${rule.label}`
                    : `Compatible ${rule.label} ↔ ${arLabel}`;
            }
        }
    }

    const sharedCat = srcM.categories.find((c) => candM.categories.includes(c));
    if (sharedCat && bestPts < Math.round(maxPts * 0.74)) {
        bestPts = Math.round(maxPts * 0.74);
        bestReason = `Shared ${sharedCat} structure`;
    }
    if (bestPts === 0) bestPts = Math.round(maxPts * 0.35);
    return { pts: bestPts, reason: bestReason };
}

function scoreQuality(candM, maxPts) {
    let pts = 0;
    let reason = null;
    if (candM.isVariable) {
        pts += Math.round(maxPts * 0.45);
        reason = "Variable font flexibility";
    } else if (candM.stylesCount >= 6) {
        pts += Math.round(maxPts * 0.42);
        reason = "Multi-weight family";
    } else if (candM.stylesCount >= 3) {
        pts += Math.round(maxPts * 0.28);
    } else if (candM.stylesCount >= 2) {
        pts += Math.round(maxPts * 0.14);
    }
    const q = Math.max(candM.popScore, candM.arScore);
    pts += Math.min(Math.round(maxPts * 0.45), (q / 100) * Math.round(maxPts * 0.45));
    if (candM.verifiedFoundry) pts += Math.round(maxPts * 0.1);
    return { pts: Math.min(maxPts, pts), reason };
}

function dotNormalized(a, b) {
    let s = 0;
    for (let i = 0; i < 128; i++) s += a[i] * b[i];
    return s;
}

class ReasonInterner {
    constructor() {
        this.map = new Map();
        this.dict = {};
        this.next = 0;
    }
    id(text) {
        const clean = String(text || "").trim();
        if (!clean) return null;
        if (this.map.has(clean)) return this.map.get(clean);
        const key = `r${this.next++}`;
        this.map.set(clean, key);
        this.dict[key] = clean;
        return key;
    }
}

function loadJsonl(filePath) {
    const out = [];
    if (!fs.existsSync(filePath)) return out;
    for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
            out.push(JSON.parse(line));
        } catch {}
    }
    return out;
}

function addMapEdge(adjMap, a, b, entry) {
    if (!a || !b || a === b) return;
    let inner = adjMap.get(a);
    if (!inner) {
        inner = new Map();
        adjMap.set(a, inner);
    }
    const prev = inner.get(b);
    if (!prev || entry.score > prev.score) {
        inner.set(b, entry);
    } else if (entry.score === prev.score && entry.count > (prev.count || 0)) {
        inner.set(b, entry);
    }
}

function loadHarvestCaches(validById) {
    const curatedBilingual = new Map(); // srcCid -> Map<tgtCid, { score, kind, reason }>
    const realContrast = new Map();     // srcCid -> Map<tgtCid, { score, reason, source, count }>
    const realSimilar = new Map();      // srcCid -> Map<tgtCid, { score, reason, source, count }>

    const valid = (cid) => cid && validById.has(cid);
    const sameScript = (a, b) => isArabic(validById.get(a)) === isArabic(validById.get(b));

    let fiuCount = 0, twCount = 0, ftCount = 0, fsCount = 0, curCount = 0;

    // 1. Curated bilingual dictionary
    if (fs.existsSync(CURATED_CACHE)) {
        const cur = JSON.parse(fs.readFileSync(CURATED_CACHE, "utf8"));
        for (const e of cur.edges || []) {
            if (!valid(e.latinCid) || !valid(e.arabicCid)) continue;
            curCount++;
            addMapEdge(curatedBilingual, e.latinCid, e.arabicCid, {
                score: Math.min(99, Number(e.score) || 95),
                kind: e.kind || "editorial",
                reason: e.reason || "Curated Arabic ↔ Latin pairing",
            });
            addMapEdge(curatedBilingual, e.arabicCid, e.latinCid, {
                score: Math.min(99, Number(e.score) || 95),
                kind: e.kind || "editorial",
                reason: e.reason || "Curated Arabic ↔ Latin pairing",
            });
        }
    }

    // 2. FontsInUse co-usage & related
    for (const rec of loadJsonl(FIU_CACHE)) {
        if (rec.skippedReason || rec.status !== 200) continue;
        const src = rec.sourceCid;
        for (const r of rec.related || []) {
            if (valid(src) && valid(r.targetCid) && sameScript(src, r.targetCid)) {
                fiuCount++;
                addMapEdge(realSimilar, src, r.targetCid, {
                    score: 93,
                    reason: "Related typeface on FontsInUse",
                    source: "fiu",
                    count: 1,
                });
                addMapEdge(realSimilar, r.targetCid, src, {
                    score: 91,
                    reason: "Related typeface on FontsInUse",
                    source: "fiu",
                    count: 1,
                });
            }
        }
        for (const c of rec.coUses || []) {
            if (valid(src) && valid(c.targetCid) && sameScript(src, c.targetCid)) {
                const cnt = Number(c.count) || 1;
                const sc = Math.min(96, 87 + Math.round(Math.log2(1 + cnt) * 3.2));
                fiuCount++;
                addMapEdge(realContrast, src, c.targetCid, {
                    score: sc,
                    reason: "Paired in real designs on FontsInUse",
                    source: "fiu",
                    count: cnt,
                });
                addMapEdge(realContrast, c.targetCid, src, {
                    score: Math.max(85, sc - 1),
                    reason: "Paired in real designs on FontsInUse",
                    source: "fiu",
                    count: cnt,
                });
            }
        }
        for (const gp of rec.groupPairs || []) {
            if (valid(gp.a) && valid(gp.b) && sameScript(gp.a, gp.b)) {
                const cnt = Number(gp.count) || 1;
                const sc = Math.min(93, 84 + Math.round(Math.log2(1 + cnt) * 3));
                fiuCount++;
                addMapEdge(realContrast, gp.a, gp.b, {
                    score: sc,
                    reason: "Paired in real designs on FontsInUse",
                    source: "fiu",
                    count: cnt,
                });
                addMapEdge(realContrast, gp.b, gp.a, {
                    score: sc,
                    reason: "Paired in real designs on FontsInUse",
                    source: "fiu",
                    count: cnt,
                });
            }
        }
    }

    // 3. Typewolf curated pairings & similar
    for (const rec of loadJsonl(TW_CACHE)) {
        if (rec.status !== 200) continue;
        const src = rec.sourceCid;
        for (const s of rec.suggested || []) {
            if (valid(src) && valid(s.targetCid) && sameScript(src, s.targetCid)) {
                twCount++;
                addMapEdge(realContrast, src, s.targetCid, {
                    score: 97,
                    reason: "Curated pairing on Typewolf",
                    source: "typewolf",
                    count: 5,
                });
                addMapEdge(realContrast, s.targetCid, src, {
                    score: 96,
                    reason: "Curated pairing on Typewolf",
                    source: "typewolf",
                    count: 5,
                });
            }
        }
        for (const s of rec.similar || []) {
            if (valid(src) && valid(s.targetCid) && sameScript(src, s.targetCid)) {
                twCount++;
                addMapEdge(realSimilar, src, s.targetCid, {
                    score: 96,
                    reason: "Listed as similar on Typewolf",
                    source: "typewolf",
                    count: 3,
                });
                addMapEdge(realSimilar, s.targetCid, src, {
                    score: 94,
                    reason: "Listed as similar on Typewolf",
                    source: "typewolf",
                    count: 3,
                });
            }
        }
        for (const sp of rec.sitePairings || []) {
            if (valid(src) && valid(sp.targetCid) && sameScript(src, sp.targetCid)) {
                const cnt = Number(sp.count) || 1;
                const sc = Math.min(95, 89 + Math.round(Math.log2(1 + cnt) * 2.5));
                twCount++;
                addMapEdge(realContrast, src, sp.targetCid, {
                    score: sc,
                    reason: "Paired on Typewolf showcase",
                    source: "typewolf",
                    count: cnt,
                });
                addMapEdge(realContrast, sp.targetCid, src, {
                    score: Math.max(87, sc - 1),
                    reason: "Paired on Typewolf showcase",
                    source: "typewolf",
                    count: cnt,
                });
            }
        }
        for (const gp of rec.groupPairs || []) {
            if (valid(gp.a) && valid(gp.b) && sameScript(gp.a, gp.b)) {
                const cnt = Number(gp.count) || 1;
                const sc = Math.min(93, 87 + Math.round(Math.log2(1 + cnt) * 2));
                twCount++;
                addMapEdge(realContrast, gp.a, gp.b, {
                    score: sc,
                    reason: "Paired on Typewolf showcase",
                    source: "typewolf",
                    count: cnt,
                });
                addMapEdge(realContrast, gp.b, gp.a, {
                    score: sc,
                    reason: "Paired on Typewolf showcase",
                    source: "typewolf",
                    count: cnt,
                });
            }
        }
    }

    // 4. Fonttrio heading + body + mono pairings
    if (fs.existsSync(FT_CACHE)) {
        const ft = JSON.parse(fs.readFileSync(FT_CACHE, "utf8"));
        for (const e of ft.edges || []) {
            if (!valid(e.a) || !valid(e.b) || !sameScript(e.a, e.b)) continue;
            const fa = validById.get(e.a);
            const fb = validById.get(e.b);
            const ca = normalizeCategories(fa.categories);
            const cb = normalizeCategories(fb.categories);
            const isTrueContrast =
                ca.length > 0 && cb.length > 0 && !ca.some((c) => cb.includes(c));
            const sc = e.kind === "heading_body" ? (isTrueContrast ? 95 : 88) : 87;
            ftCount++;
            addMapEdge(realContrast, e.a, e.b, {
                score: sc,
                reason: "Featured pairing on Fonttrio",
                source: "fonttrio",
                count: isTrueContrast ? 3 : 1,
            });
            addMapEdge(realContrast, e.b, e.a, {
                score: sc,
                reason: "Featured pairing on Fonttrio",
                source: "fonttrio",
                count: isTrueContrast ? 3 : 1,
            });
        }
    }

    // 5. Fontshare related families
    if (fs.existsSync(FS_CACHE)) {
        const fsData = JSON.parse(fs.readFileSync(FS_CACHE, "utf8"));
        for (const e of fsData.edges || []) {
            if (!valid(e.sourceCid) || !valid(e.targetCid) || !sameScript(e.sourceCid, e.targetCid)) continue;
            fsCount++;
            addMapEdge(realSimilar, e.sourceCid, e.targetCid, {
                score: 94,
                reason: "Related family on Fontshare",
                source: "fontshare",
                count: 2,
            });
            addMapEdge(realSimilar, e.targetCid, e.sourceCid, {
                score: 92,
                reason: "Related family on Fontshare",
                source: "fontshare",
                count: 2,
            });
        }
    }

    console.log(
        `[graph] Harvest signals loaded: curated=${curCount}, fiu=${fiuCount}, typewolf=${twCount}, fonttrio=${ftCount}, fontshare=${fsCount}`
    );
    return { curatedBilingual, realContrast, realSimilar };
}

function finalizeTopK(scoredList, interner, topK, { allowStemSet = null, skipSrcStem = "" } = {}) {
    scoredList.sort((a, b) => {
        // Prefer curated & real-world over pure optical on tight ties
        const provRank = (p) => (p === "c" ? 2 : p === "r" ? 1 : 0);
        if (b.score !== a.score) return b.score - a.score;
        if (provRank(b.prov) !== provRank(a.prov)) return provRank(b.prov) - provRank(a.prov);
        return (b.tie || 0) - (a.tie || 0);
    });

    const out = [];
    const seenCids = new Set();
    const seenStems = new Set();
    for (const item of scoredList) {
        if (seenCids.has(item.cid)) continue;
        const isAllowedSpecial = allowStemSet && allowStemSet.has(item.cid);
        if (!isAllowedSpecial) {
            if (skipSrcStem && item.stem && item.stem === skipSrcStem && item.prov === "e") continue;
            if (item.stem && seenStems.has(item.stem)) continue;
        }
        seenCids.add(item.cid);
        if (item.stem) seenStems.add(item.stem);

        const reasonIds = [];
        const seenR = new Set();
        for (const r of item.reasons || []) {
            if (!r || seenR.has(r)) continue;
            seenR.add(r);
            const rid = interner.id(r);
            if (rid) reasonIds.push(rid);
            if (reasonIds.length >= 3) break;
        }

        const clamped = Math.max(55, Math.min(99, Math.round(item.score)));
        out.push([item.cid, clamped, item.prov, reasonIds]);
        if (out.length >= topK) break;
    }
    return out;
}

function main() {
    const t0 = Date.now();
    console.log(`[graph] Loading catalog & embeddings...`);
    const catalog = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)));
    const allFonts = catalog.fonts || [];

    const embIds = JSON.parse(zlib.gunzipSync(fs.readFileSync(EMB_IDS_PATH)));
    const embBin = fs.readFileSync(EMB_BIN_PATH);
    const dim = Number(embIds.dim) || 128;
    const embRows = embIds.rows || [];

    const embIndexByCid = new Map();
    for (let i = 0; i < embRows.length; i++) {
        const c = embRows[i]?.c;
        if (c && !embIndexByCid.has(c)) embIndexByCid.set(c, i);
    }
    console.log(`[graph] Catalog=${allFonts.length}, Embeddings=${embRows.length}x${dim}`);

    // Filter valid fonts & extract metrics
    const validFonts = [];
    const validById = new Map();
    const metricsById = new Map();
    for (const f of allFonts) {
        if (!f || !f.canonicalId || isBrokenOrExcluded(f)) continue;
        validFonts.push(f);
        validById.set(f.canonicalId, f);
        metricsById.set(f.canonicalId, extractMetrics(f));
    }

    const validArabicNodes = validFonts.filter((f) => metricsById.get(f.canonicalId).hasAr);
    const validLatinSorted = validFonts
        .filter((f) => !metricsById.get(f.canonicalId).hasAr)
        .sort((a, b) => {
            const ma = metricsById.get(a.canonicalId);
            const mb = metricsById.get(b.canonicalId);
            if (mb.popScore !== ma.popScore) return mb.popScore - ma.popScore;
            if (mb.hasPreview !== ma.hasPreview) return mb.hasPreview ? 1 : -1;
            return mb.stylesCount - ma.stylesCount;
        });

    const targetNodes = [...validLatinSorted.slice(0, TOP_LATIN_NODES), ...validArabicNodes];
    console.log(
        `[graph] Target nodes: ${targetNodes.length} (${Math.min(TOP_LATIN_NODES, validLatinSorted.length)} top Latin + ${validArabicNodes.length} valid Arabic)`
    );

    const { curatedBilingual, realContrast, realSimilar } = loadHarvestCaches(validById);

    // Pre-build high-quality candidate pools (MUST have previewWoff2)
    const arPrevPool = validArabicNodes
        .filter((f) => metricsById.get(f.canonicalId).hasPreview)
        .sort((a, b) => {
            const ma = metricsById.get(a.canonicalId);
            const mb = metricsById.get(b.canonicalId);
            return Math.max(mb.arScore, mb.popScore) - Math.max(ma.arScore, ma.popScore);
        });

    const latPrevSorted = validLatinSorted.filter((f) => metricsById.get(f.canonicalId).hasPreview);
    const latBilingualPool = latPrevSorted.slice(0, 750);
    const latBodyPool = latPrevSorted
        .filter((f) => {
            const m = metricsById.get(f.canonicalId);
            return (
                !m.capsOnly &&
                (m.stylesCount >= 4 || m.isVariable) &&
                m.weightMin <= 450 &&
                m.categories.some((c) => BODY_LATIN_CATS.has(c)) &&
                !m.categories.includes("Display") &&
                !m.categories.includes("Script") &&
                !m.categories.includes("Blackletter")
            );
        })
        .slice(0, 650);
    const latHeadlinePool = latPrevSorted
        .filter((f) => {
            const m = metricsById.get(f.canonicalId);
            return m.categories.some((c) => EXPRESSIVE_LATIN_CATS.has(c)) && !m.categories.includes("Monospace");
        })
        .slice(0, 650);

    // Category-stratified Latin similar pool for broad diversity + speed
    const latSimilarByCat = new Map();
    const latSimilarTop = latPrevSorted.slice(0, 1200);
    for (const f of latPrevSorted.slice(0, 3500)) {
        const m = metricsById.get(f.canonicalId);
        for (const cat of m.categories) {
            let bucket = latSimilarByCat.get(cat);
            if (!bucket) {
                bucket = [];
                latSimilarByCat.set(cat, bucket);
            }
            if (bucket.length < 400) bucket.push(f);
        }
    }

    // Also build pre-normalized Float32 embeddings lazily/eagerly for all referenced fonts
    const normEmbById = new Map();
    const getEmb = (cid) => {
        if (normEmbById.has(cid)) return normEmbById.get(cid);
        const idx = embIndexByCid.get(cid);
        if (idx === undefined) {
            normEmbById.set(cid, null);
            return null;
        }
        const off = idx * dim;
        if (off + dim > embBin.length) {
            normEmbById.set(cid, null);
            return null;
        }
        const v = new Float32Array(dim);
        let sq = 0;
        for (let d = 0; d < dim; d++) {
            const x = embBin.readInt8(off + d);
            v[d] = x;
            sq += x * x;
        }
        if (sq <= 0) {
            normEmbById.set(cid, null);
            return null;
        }
        const inv = 1 / Math.sqrt(sq);
        for (let d = 0; d < dim; d++) v[d] *= inv;
        normEmbById.set(cid, v);
        return v;
    };

    // Warm up embeddings for pools & targets
    for (const f of targetNodes) getEmb(f.canonicalId);
    for (const f of latSimilarTop) getEmb(f.canonicalId);
    for (const f of latBodyPool) getEmb(f.canonicalId);
    for (const f of latHeadlinePool) getEmb(f.canonicalId);
    for (const f of arPrevPool) getEmb(f.canonicalId);

    const interner = new ReasonInterner();
    const graph = {};
    let bEdges = 0, cEdges = 0, sEdges = 0;
    let realWorldEdges = 0, curatedEdges = 0, opticalAiEdges = 0;

    for (let idx = 0; idx < targetNodes.length; idx++) {
        const src = targetNodes[idx];
        const srcCid = src.canonicalId;
        const srcM = metricsById.get(srcCid);
        const srcIsAr = srcM.hasAr;
        const srcEmb = getEmb(srcCid);
        const srcHeading = isHeadingSource(src, srcM);

        // ============================================================
        // MODE 'b': Bilingual Arabic <-> Latin
        // ============================================================
        const bCandidates = [];
        const bCurMap = curatedBilingual.get(srcCid);
        const bCurSet = new Set();
        if (bCurMap) {
            for (const [tgtCid, info] of bCurMap.entries()) {
                const tgtM = metricsById.get(tgtCid);
                if (!tgtM || !tgtM.hasPreview) continue;
                bCurSet.add(tgtCid);
                const xh = scoreXHeight(srcM, tgtM, 10);
                const cl = scoreBilingualClassification(srcM, tgtM, 10);
                const reasons = [info.reason];
                if (info.kind === "superfamily") reasons.push("Unified design system across scripts");
                else if (xh.reason) reasons.push(xh.reason);
                else if (cl.reason) reasons.push(cl.reason);
                bCandidates.push({
                    cid: tgtCid,
                    stem: tgtM.stem,
                    score: info.score,
                    prov: "c",
                    reasons,
                    tie: Math.max(tgtM.popScore, tgtM.arScore),
                });
            }
        }

        const bPool = srcIsAr ? latBilingualPool : arPrevPool;
        for (const cand of bPool) {
            const cCid = cand.canonicalId;
            if (cCid === srcCid || bCurSet.has(cCid)) continue;
            const cM = metricsById.get(cCid);
            if (srcM.stem && cM.stem && srcM.stem === cM.stem) continue;

            const xh = scoreXHeight(srcM, cM, 26);
            const cn = scoreContrastMatch(srcM, cM, 22);
            const vw = scoreVisualWeight(srcM, cM, 16);
            const cl = scoreBilingualClassification(srcM, cM, 18);
            const rq = scoreQuality(cM, 18);
            const total = xh.pts + cn.pts + vw.pts + cl.pts + rq.pts;

            const reasons = [
                { r: cl.reason, w: cl.pts + 4 },
                { r: xh.reason, w: xh.pts + 2 },
                { r: cn.reason, w: cn.pts + 1 },
                { r: vw.reason, w: vw.pts },
                { r: rq.reason, w: rq.pts },
            ]
                .filter((x) => x.r)
                .sort((a, b) => b.w - a.w)
                .map((x) => x.r);
            if (reasons.length === 0) {
                reasons.push(srcIsAr ? "Harmonized Latin counterpart" : "Harmonized Arabic counterpart");
            }
            bCandidates.push({
                cid: cCid,
                stem: cM.stem,
                score: Math.min(93, Math.round(total)), // keep curated/superfamily edges clearly ranked at top
                prov: "e",
                reasons,
                tie: Math.max(cM.popScore, cM.arScore),
            });
        }
        const bList = finalizeTopK(bCandidates, interner, TOP_K_PER_MODE, { allowStemSet: bCurSet, skipSrcStem: srcM.stem });

        // ============================================================
        // MODE 'c': Contrast (Heading <-> Body, same script)
        // ============================================================
        const cCandidates = [];
        const cRealMap = realContrast.get(srcCid);
        const cRealSet = new Set();
        if (cRealMap) {
            for (const [tgtCid, info] of cRealMap.entries()) {
                const tgtM = metricsById.get(tgtCid);
                if (!tgtM || !tgtM.hasPreview) continue;
                if (srcM.stem && tgtM.stem && srcM.stem === tgtM.stem) continue;
                cRealSet.add(tgtCid);
                const xh = scoreXHeight(srcM, tgtM, 10);
                const reasons = [info.reason];
                if (xh.reason) reasons.push(xh.reason);
                else if (tgtM.isVariable) reasons.push("Variable font flexibility");
                cCandidates.push({
                    cid: tgtCid,
                    stem: tgtM.stem,
                    score: info.score,
                    prov: "r",
                    reasons,
                    tie: info.count * 10 + Math.max(tgtM.popScore, tgtM.arScore),
                });
            }
        }

        const cPool = srcIsAr
            ? arPrevPool
            : srcHeading
              ? latBodyPool
              : latHeadlinePool;

        for (const cand of cPool) {
            const cCid = cand.canonicalId;
            if (cCid === srcCid || cRealSet.has(cCid)) continue;
            const cM = metricsById.get(cCid);
            if (srcM.stem && cM.stem && srcM.stem === cM.stem) continue;

            let total = 0;
            let reasons = [];

            if (srcHeading) {
                // Clean body companion
                if (cM.capsOnly) continue;
                if (srcIsAr) {
                    if (cM.categories.includes("Monospace") && !srcM.categories.includes("Monospace")) continue;
                    const isBodyAr = cM.arabicStyles.some((s) => BODY_ARABIC_STYLES.has(s));
                    if (!isBodyAr) continue;
                    if (cM.stylesCount < 2 && !cM.isVariable) continue;
                } else {
                    if (cM.stylesCount < 4 && !cM.isVariable) continue;
                    if (cM.weightMin > 450) continue;
                }
                const xh = scoreXHeight(srcM, cM, 24);
                const rq = scoreQuality(cM, 24);
                let clsPts = 22;
                let clsReason = "Clean body contrast for expressive headline";
                if (!srcIsAr && srcM.categories.includes("Serif") && cM.categories.includes("Sans Serif")) {
                    clsPts = 26;
                    clsReason = "Classic Serif headline ↔ Sans body pairing";
                } else if (!srcIsAr && srcM.categories.includes("Display") && cM.categories.includes("Sans Serif")) {
                    clsPts = 26;
                    clsReason = "Neutral Sans body grounds Display headline";
                } else if (srcIsAr && cM.arabicStyles.includes("modern-sans")) {
                    clsPts = 26;
                    clsReason = "Modern Sans body balances expressive headline";
                } else if (srcIsAr && cM.arabicStyles.includes("naskh")) {
                    clsPts = 25;
                    clsReason = "Readable Naskh body pairs cleanly with headline";
                }
                let legPts = 12;
                let legReason = null;
                if (cM.contrastBucket === 1 || cM.contrastBucket === 2) {
                    legPts = 18;
                    legReason = "High reading legibility across weights";
                }
                const cEmb = getEmb(cCid);
                let embBonus = 0;
                if (srcEmb && cEmb) {
                    const cos = dotNormalized(srcEmb, cEmb);
                    // Distinct yet harmonious voice gets gentle boost
                    if (cos < 0.35 && cos > -0.4) embBonus = 3;
                }
                total = xh.pts + rq.pts + clsPts + legPts + embBonus;
                reasons = [
                    { r: clsReason, w: clsPts + 4 },
                    { r: xh.reason, w: xh.pts + 2 },
                    { r: rq.reason, w: rq.pts + 1 },
                    { r: legReason, w: legPts },
                ]
                    .filter((x) => x.r)
                    .sort((a, b) => b.w - a.w)
                    .map((x) => x.r);
            } else {
                // Expressive headline companion
                if (srcIsAr) {
                    const isHeadAr = cM.arabicStyles.some((s) => EXPRESSIVE_ARABIC_STYLES.has(s)) || cM.arabicStyles.includes("naskh");
                    if (!isHeadAr) continue;
                    // Avoid pairing two identical modern-sans fonts in contrast mode
                    if (cM.arabicStyles.includes("modern-sans") && !cM.arabicStyles.some((s) => EXPRESSIVE_ARABIC_STYLES.has(s))) {
                        continue;
                    }
                }
                const xh = scoreXHeight(srcM, cM, 24);
                const rq = scoreQuality(cM, 18);
                let clsPts = 22;
                let clsReason = "Expressive headline contrast";
                if (!srcIsAr && cM.categories.includes("Serif")) {
                    clsPts = 28;
                    clsReason = "Editorial Serif headline ↔ clean Sans body";
                } else if (!srcIsAr && cM.categories.includes("Slab Serif")) {
                    clsPts = 27;
                    clsReason = "Structured Slab Serif headline contrast";
                } else if (!srcIsAr && cM.categories.includes("Display")) {
                    clsPts = 26;
                    clsReason = "High-impact Display headline pairing";
                } else if (srcIsAr && (cM.arabicStyles.includes("thuluth") || cM.arabicStyles.includes("display-arabic"))) {
                    clsPts = 28;
                    clsReason = "Expressive Arabic display ↔ clean body";
                } else if (srcIsAr && cM.arabicStyles.includes("kufi")) {
                    clsPts = 26;
                    clsReason = "Geometric Kufi headline contrast";
                } else if (srcIsAr && cM.arabicStyles.includes("naskh")) {
                    clsPts = 25;
                    clsReason = "Classical Naskh headline ↔ modern body";
                }
                let diffPts = 14;
                let diffReason = null;
                if (srcM.contrastBucket > 0 && cM.contrastBucket > 0) {
                    if (cM.contrastBucket > srcM.contrastBucket) {
                        diffPts = 22;
                        diffReason = "Complementary higher stroke contrast";
                    } else if (cM.contrastBucket === srcM.contrastBucket) {
                        diffPts = 14;
                        diffReason = "Consistent stroke rhythm";
                    }
                } else if (cM.weightMax >= 700) {
                    diffPts = 18;
                    diffReason = "Strong display weight presence";
                }
                const cEmb = getEmb(cCid);
                let embBonus = 0;
                if (srcEmb && cEmb) {
                    const cos = dotNormalized(srcEmb, cEmb);
                    if (cos < 0.35 && cos > -0.45) embBonus = 3;
                }
                total = xh.pts + rq.pts + clsPts + diffPts + embBonus;
                reasons = [
                    { r: clsReason, w: clsPts + 4 },
                    { r: diffReason, w: diffPts + 2 },
                    { r: xh.reason, w: xh.pts + 1 },
                    { r: rq.reason, w: rq.pts },
                ]
                    .filter((x) => x.r)
                    .sort((a, b) => b.w - a.w)
                    .map((x) => x.r);
            }

            cCandidates.push({
                cid: cCid,
                stem: cM.stem,
                score: Math.min(92, Math.round(total)),
                prov: "e",
                reasons,
                tie: Math.max(cM.popScore, cM.arScore),
            });
        }
        const cList = finalizeTopK(cCandidates, interner, TOP_K_PER_MODE, { skipSrcStem: srcM.stem });

        // ============================================================
        // MODE 's': Visually & Structurally Similar (same script)
        // ============================================================
        const sCandidates = [];
        const sRealMap = realSimilar.get(srcCid);
        const sRealSet = new Set();
        if (sRealMap) {
            for (const [tgtCid, info] of sRealMap.entries()) {
                const tgtM = metricsById.get(tgtCid);
                if (!tgtM || !tgtM.hasPreview) continue;
                sRealSet.add(tgtCid);
                const cEmb = getEmb(tgtCid);
                const reasons = [info.reason];
                if (srcEmb && cEmb && dotNormalized(srcEmb, cEmb) >= 0.45) {
                    reasons.push("Visual embedding similarity");
                } else {
                    const xh = scoreXHeight(srcM, tgtM, 10);
                    if (xh.reason) reasons.push(xh.reason);
                }
                sCandidates.push({
                    cid: tgtCid,
                    stem: tgtM.stem,
                    score: info.score,
                    prov: "r",
                    reasons,
                    tie: Math.max(tgtM.popScore, tgtM.arScore),
                });
            }
        }

        let sPool;
        if (srcIsAr) {
            sPool = arPrevPool;
        } else {
            const set = new Set();
            const merged = [];
            for (const cat of srcM.categories) {
                for (const f of latSimilarByCat.get(cat) || []) {
                    if (!set.has(f.canonicalId)) {
                        set.add(f.canonicalId);
                        merged.push(f);
                    }
                }
            }
            if (merged.length < 250) {
                for (const f of latSimilarTop.slice(0, 400)) {
                    if (!set.has(f.canonicalId)) {
                        set.add(f.canonicalId);
                        merged.push(f);
                    }
                }
            }
            sPool = merged;
        }

        for (const cand of sPool) {
            const cCid = cand.canonicalId;
            if (cCid === srcCid || sRealSet.has(cCid)) continue;
            const cM = metricsById.get(cCid);
            if (srcM.stem && cM.stem && srcM.stem === cM.stem) continue;
            if (!srcM.categories.includes("Monospace") && cM.categories.includes("Monospace")) continue;

            // Classification/style match
            let catPts = 0;
            let catReason = null;
            const sharedAr = srcM.arabicStyles.filter((s) => cM.arabicStyles.includes(s));
            const sharedCats = srcM.categories.filter((c) => cM.categories.includes(c));
            if (srcIsAr && sharedAr.length > 0) {
                catPts = Math.min(26, 19 + sharedAr.length * 4);
                catReason = `Same ${ARABIC_STYLE_LABELS[sharedAr[0]] || sharedAr[0]} style`;
            } else if (!srcIsAr && sharedCats.length > 0) {
                catPts = Math.min(24, 17 + sharedCats.length * 4);
                catReason = `Matching ${sharedCats[0]} classification`;
            }
            if (catPts === 0 && !srcEmb) continue;

            // Visual embedding cosine similarity (128-dim Int8 -> unit Float32)
            let embPts = 0;
            let embReason = null;
            let cosVal = null;
            const cEmb = getEmb(cCid);
            if (srcEmb && cEmb) {
                cosVal = dotNormalized(srcEmb, cEmb);
                const normCos = Math.max(0, Math.min(1, cosVal / 0.88));
                embPts = Math.round(normCos * 38);
                if (cosVal >= 0.62) embReason = "Visual embedding similarity";
                else if (cosVal >= 0.42) embReason = "Closely matched glyph geometry";
            }

            // Skip wildly dissimilar candidates if we have both embeddings
            if (cosVal !== null && cosVal < 0.15 && catPts === 0) continue;

            const scaleOpt = srcEmb && cEmb ? 1 : 1.55; // re-balance optical metrics when embeddings are absent
            const xh = scoreXHeight(srcM, cM, Math.round(14 * scaleOpt));
            const cn = scoreContrastMatch(srcM, cM, Math.round(10 * scaleOpt));
            const rq = scoreQuality(cM, 8);
            const subPts = srcM.subStyle && cM.subStyle && srcM.subStyle === cM.subStyle ? 6 : 0;
            const subReason = subPts > 0 ? `Shared ${cand.subStyle} sub-style` : null;

            const total = catPts + embPts + xh.pts + cn.pts + rq.pts + subPts;
            const reasons = [
                { r: embReason, w: embPts + 5 },
                { r: catReason, w: catPts + 3 },
                { r: subReason, w: subPts + 2 },
                { r: xh.reason, w: xh.pts + 1 },
                { r: cn.reason, w: cn.pts },
            ]
                .filter((x) => x.r)
                .sort((a, b) => b.w - a.w)
                .map((x) => x.r);

            sCandidates.push({
                cid: cCid,
                stem: cM.stem,
                score: Math.min(93, Math.round(total)),
                prov: "e",
                reasons,
                tie: (cosVal !== null ? cosVal * 100 : 0) + Math.max(cM.popScore, cM.arScore) * 0.4,
            });
        }
        const sList = finalizeTopK(sCandidates, interner, TOP_K_PER_MODE, { allowStemSet: sRealSet, skipSrcStem: srcM.stem });

        graph[srcCid] = { b: bList, c: cList, s: sList };

        for (const e of bList) {
            bEdges++;
            if (e[2] === "r") realWorldEdges++;
            else if (e[2] === "c") curatedEdges++;
            else opticalAiEdges++;
        }
        for (const e of cList) {
            cEdges++;
            if (e[2] === "r") realWorldEdges++;
            else if (e[2] === "c") curatedEdges++;
            else opticalAiEdges++;
        }
        for (const e of sList) {
            sEdges++;
            if (e[2] === "r") realWorldEdges++;
            else if (e[2] === "c") curatedEdges++;
            else opticalAiEdges++;
        }

        if ((idx + 1) % 1000 === 0 || idx + 1 === targetNodes.length) {
            const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
            console.log(`  [graph] ${idx + 1}/${targetNodes.length} nodes built (${elapsed}s)`);
        }
    }

    const payload = {
        version: 1,
        generatedAt: new Date().toISOString(),
        stats: {
            nodes: Object.keys(graph).length,
            bEdges,
            cEdges,
            sEdges,
            realWorldEdges,
            curatedEdges,
            opticalAiEdges,
        },
        reasonDict: interner.dict,
        graph,
    };

    const jsonBuf = Buffer.from(JSON.stringify(payload), "utf8");
    const gzBuf = zlib.gzipSync(jsonBuf, { level: 9 });
    const tmpOut = `${OUTPUT_PATH}.tmp`;
    fs.writeFileSync(tmpOut, gzBuf);
    fs.renameSync(tmpOut, OUTPUT_PATH);

    const rawMb = (jsonBuf.length / 1024 / 1024).toFixed(2);
    const gzMb = (gzBuf.length / 1024 / 1024).toFixed(2);
    console.log(`\n[graph] Wrote ${OUTPUT_PATH}`);
    console.log(`[graph] Size: raw=${rawMb} MB, gzip=${gzMb} MB, reasons=${Object.keys(interner.dict).length}`);
    console.log(`[graph] Stats:`, JSON.stringify(payload.stats, null, 2));

    if (process.argv.includes("--update-manifest") && fs.existsSync(MANIFEST_PATH)) {
        const pgSha = crypto.createHash("sha256").update(gzBuf).digest("hex");
        const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
        manifest.files = manifest.files || {};
        manifest.files.pairingsGraph = {
            file: "pairings_graph.json.gz",
            bytes: gzBuf.length,
            rawBytes: jsonBuf.length,
            sha256: pgSha,
            nodes: payload.stats.nodes,
        };
        manifest.checksums = manifest.checksums || {};
        manifest.checksums["pairings_graph.json.gz"] = pgSha;
        const manTmp = `${MANIFEST_PATH}.tmp`;
        fs.writeFileSync(manTmp, JSON.stringify(manifest, null, 2));
        fs.renameSync(manTmp, MANIFEST_PATH);
        console.log(`[graph] Updated manifest.json with pairingsGraph sha256=${pgSha.slice(0, 12)}...`);
    }

    // Print verification samples
    const samples = ["inter", "cairo", "playfair-display", "amiri", "montserrat"];
    console.log("\n=== SAMPLE PAIRINGS (top 5 per mode) ===");
    for (const cid of samples) {
        const node = graph[cid];
        const f = validById.get(cid);
        console.log(`\n--- ${f ? f.family : cid} (${cid}) ---`);
        if (!node) {
            console.log("  NOT IN GRAPH");
            continue;
        }
        for (const [mode, label] of [["b", "Bilingual"], ["c", "Contrast"], ["s", "Similar"]]) {
            const rows = (node[mode] || []).slice(0, 5).map(([tcid, sc, prov, rids]) => {
                const tf = validById.get(tcid);
                const rs = rids.map((id) => interner.dict[id]).join(" | ");
                return `    ${tf ? tf.family : tcid} [${sc}%, ${prov}] — ${rs}`;
            });
            console.log(`  ${label}:\n${rows.join("\n")}`);
        }
    }
}

main();
