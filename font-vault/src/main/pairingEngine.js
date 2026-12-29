const path = require("path");
const fs = require("fs");
const zlib = require("zlib");
const paths = require("./paths");
const snapshotSync = require("./snapshotSync");
const vaultStore = require("./vaultStore");

const CONTRAST_NAMES = ["", "low", "medium", "high"];
const GRAPH_MODE_KEYS = {
    bilingual: "b",
    contrast: "c",
    similar: "s",
};
const PROVENANCE_MAP = {
    r: "real-world",
    c: "curated",
    e: "optical-ai",
};

let cachedGraphSnapshotId = null;
let cachedGraphPath = null;
let cachedGraphMtime = 0;
let cachedGraphData = null;

function loadPairingsGraph(snap) {
    const snapId = String(snap?.manifest?.snapshotId || "__default__");
    const graphPath =
        typeof snapshotSync.resolveOptionalSnapshotFile === "function"
            ? snapshotSync.resolveOptionalSnapshotFile("pairings_graph.json.gz")
            : null;
    if (!graphPath) {
        cachedGraphSnapshotId = snapId;
        cachedGraphPath = null;
        cachedGraphMtime = 0;
        cachedGraphData = null;
        return null;
    }

    let mtime = 0;
    try {
        mtime = fs.statSync(graphPath).mtimeMs || 0;
    } catch {
        return null;
    }

    if (
        cachedGraphSnapshotId === snapId &&
        cachedGraphPath === graphPath &&
        cachedGraphMtime === mtime
    ) {
        return cachedGraphData;
    }

    try {
        const raw = fs.readFileSync(graphPath);
        const text = graphPath.endsWith(".gz")
            ? zlib.gunzipSync(raw).toString("utf8")
            : raw.toString("utf8");
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || !parsed.graph || typeof parsed.graph !== "object") {
            throw new Error("Invalid pairings graph schema");
        }
        cachedGraphData = {
            version: Number(parsed.version || 1),
            reasonDict: parsed.reasonDict && typeof parsed.reasonDict === "object" ? parsed.reasonDict : {},
            graph: parsed.graph,
        };
    } catch {
        cachedGraphData = null;
    }
    cachedGraphSnapshotId = snapId;
    cachedGraphPath = graphPath;
    cachedGraphMtime = mtime;
    return cachedGraphData;
}

function decodeGraphReasons(reasonKeys, reasonDict) {
    if (!Array.isArray(reasonKeys)) return [];
    const out = [];
    const seen = new Set();
    for (const k of reasonKeys) {
        if (k === null || k === undefined) continue;
        const keyStr = String(k).trim();
        if (!keyStr) continue;
        const resolved = Object.prototype.hasOwnProperty.call(reasonDict, keyStr)
            ? String(reasonDict[keyStr] || "").trim()
            : keyStr;
        if (!resolved || seen.has(resolved)) continue;
        seen.add(resolved);
        out.push(resolved);
        if (out.length >= 4) break;
    }
    return out;
}

function deriveProvenanceLabel(provenance, reasons) {
    if (provenance === "optical-ai") return "Optical AI";
    const joined = (Array.isArray(reasons) ? reasons.join(" ") : "").toLowerCase();
    if (/fonts\s*in\s*use|fontsinuse/.test(joined)) return "FontsInUse";
    if (/typewolf/.test(joined)) return "Typewolf";
    if (/fonttrio/.test(joined)) return "Fonttrio";
    if (/fontshare/.test(joined)) return "Fontshare";
    if (/google\s*fonts/.test(joined)) return "Google Fonts";
    if (provenance === "curated") return "Curated";
    if (provenance === "real-world") return "Real-World";
    return "Optical AI";
}

function computeRoleHint(cleanMode, srcIsAr, srcHeading) {
    if (cleanMode === "bilingual") {
        return srcIsAr ? "Latin Companion" : "Arabic Companion";
    }
    if (cleanMode === "contrast") {
        return srcHeading ? "Body Text Companion" : "Headline Companion";
    }
    return "Similar Alternative";
}

// Complementary classification affinities between Latin categories and Arabic styles
const LATIN_TO_ARABIC_AFFINITY = {
    "Sans Serif": {
        primary: ["modern-sans", "kufi"],
        secondary: ["naskh", "display-arabic"],
        label: "Sans Serif",
    },
    "Monospace": {
        primary: ["modern-sans", "kufi"],
        secondary: ["naskh"],
        label: "Monospace",
    },
    "Serif": {
        primary: ["naskh", "maghribi"],
        secondary: ["thuluth", "modern-sans"],
        label: "Serif",
    },
    "Slab Serif": {
        primary: ["kufi", "naskh", "display-arabic"],
        secondary: ["modern-sans"],
        label: "Slab Serif",
    },
    "Display": {
        primary: ["display-arabic", "thuluth", "kufi"],
        secondary: ["modern-sans", "ruqah"],
        label: "Display",
    },
    "Blackletter": {
        primary: ["thuluth", "diwani", "display-arabic"],
        secondary: ["kufi", "maghribi"],
        label: "Blackletter",
    },
    "Script": {
        primary: ["diwani", "ruqah", "freehand", "nastaliq"],
        secondary: ["thuluth", "naskh"],
        label: "Script",
    },
    "Handwritten": {
        primary: ["freehand", "ruqah", "diwani"],
        secondary: ["display-arabic", "nastaliq"],
        label: "Handwritten",
    },
};

const ARABIC_STYLE_LABELS = {
    "modern-sans": "Modern Sans",
    "kufi": "Kufi",
    "naskh": "Naskh",
    "display-arabic": "Display Arabic",
    "thuluth": "Thuluth",
    "diwani": "Diwani",
    "ruqah": "Ruq'ah",
    "freehand": "Freehand",
    "nastaliq": "Nastaliq",
    "maghribi": "Maghribi",
};

const EXPRESSIVE_LATIN_CATS = new Set(["Display", "Serif", "Slab Serif", "Script", "Handwritten", "Blackletter"]);
const EXPRESSIVE_ARABIC_STYLES = new Set(["display-arabic", "thuluth", "diwani", "ruqah", "freehand", "nastaliq", "kufi"]);
const BODY_LATIN_CATS = new Set(["Sans Serif", "Serif"]);
const BODY_ARABIC_STYLES = new Set(["modern-sans", "naskh"]);

function readDownloadsStateSafe() {
    try {
        const vp = paths.getPaths();
        const fp = path.join(vp.VAULT_DATA_DIR, "v8_downloads_state.json");
        if (!fs.existsSync(fp)) return {};
        return JSON.parse(fs.readFileSync(fp, "utf8")) || {};
    } catch {
        return {};
    }
}

function isArabic(f) {
    if (!f) return false;
    const scripts = Array.isArray(f.scripts) ? f.scripts : [];
    if (scripts.some((s) => /arab/i.test(String(s || "")))) return true;
    if (Array.isArray(f.arabicStyles) && f.arabicStyles.length > 0) return true;
    return false;
}

function isSystemOrPanLatinArabic(f, normCats = []) {
    if (!f) return true;
    const famTitle = String(f.family || "").trim();
    if (/^(arial|times(\s+new\s+roman)?|tahoma|segoe|calibri|cambria|consolas|courier|dejavu|liberation|cascadia|google\s+sans|roboto|noto\s+sans$|helvetica|aktiv\s+grotesk|bona\s+nova|basic|dinners\s+table|ubuntu|open\s+sans|jetbrains|fira\s*code|firago|sf\s+pro|sf\s+mono|verdana|georgia|lucida|trebuchet|comic\s+sans|impact|alan\s+sans|dinosaur|stinger|softmaker|goofont|zoom|mestika|basis\s+grotesque)/i.test(famTitle)) {
        return true;
    }
    if (normCats.includes("Monospace") || normCats.includes("Blackletter")) return true;
    return false;
}

const DEDICATED_ARABIC_NAME_RE = /arabic|arab|cairo|tajawal|almarai|changa|alexandria|kufam|kufi|naskh|thuluth|ruqah|ruqaa|diwani|amiri|readex|vazirmatn|zain|ruwudu|harmattan|scheherazade|el\s*messiri|mada|lalezar|baloo\s*bhaijaan|markazi|lateef|marhey|reem|rakkas|aref|katibeh|mirza|estedad|sarmady|ge\s*ss|din\s*next|beiruti|jomhuria|lem?onada|marai|qahiri|gulzar|fustat|marhab|lishbona|madani|boutros|tarif|firjar|blaka|handjet|hacen|dubai|shamel|sakkal|noor|alyamama|taibo|zahran|tanseek|frutiger\s*arabic|helvetica\s*neue\s*arabic|ibm\s*plex\s*sans\s*arabic/i;

function isAuthenticArabicFont(f, m) {
    if (!f || !m || !m.hasAr) return false;
    if (isSystemOrPanLatinArabic(f, m.categories)) return false;
    const famTitle = String(f.family || "").trim();
    if (/[\u0600-\u06FF]/.test(famTitle)) return true;
    if (DEDICATED_ARABIC_NAME_RE.test(famTitle)) return true;
    // IMPORTANT: check RAW f.arabicStyles, NOT m.arabicStyles (normalizeArabicStyles defaults every AR font to ["modern-sans"])
    const rawArStyles = Array.isArray(f.arabicStyles) ? f.arabicStyles.filter(Boolean) : [];
    const nonGenericRawStyle = rawArStyles.some((s) => String(s).toLowerCase() !== "modern-sans");
    if (nonGenericRawStyle && (m.arScore || 0) >= 12) return true;
    if (rawArStyles.length > 0 && (m.arScore || 0) >= 42) return true;
    if ((m.arScore || 0) >= 55) return true;
    return false;
}

function isCjkOrNonLatinScriptName(famTitle) {
    return /\b(lxgw|wenkai|jp|kr|sc|tc|hk|cjk|kana|kaku|mincho|gothic|shippori|kosugi|biz\s*ud|nanum|malgun|pingfang|noto\s+(?:sans|serif)\s+(?:jp|kr|sc|tc|hk|thai|hebrew|devanagari|bengali|tamil|telugu|kannada|malayalam|gujarati|gurmukhi|sinhala|myanmar|khmer|lao|armenian|georgian|ethiopic))\b/i.test(
        String(famTitle || "")
    );
}

function isDisplayOnlyName(famTitle) {
    return /\b(display|poster|headline|title|stencil|compressed|condensed|expanded|extended|wide|banner|titling|one|caps|ornament|shadow|outline|inline|3d|hand|brush|script|calligraphy|mono|code|comic|teko|oswald|syne|anton|bebas|bungee|righteous|lobster|pacifico|melodrama|didot|bodoni|cinzel|abril|fatface|kalnia|playfair)\b/i.test(
        String(famTitle || "")
    );
}

function isBrokenOrSymbolFont(f, normCats) {
    if (!f) return true;
    if (f.isBrokenOrSymbol) return true;
    const famName = String(f.family || "").trim();
    if (!famName || famName.length > 42 || /:\s*$/.test(famName)) return true;
    if (/^["']/.test(famName) || /\bdesigned\b|\(fontstore\)/i.test(famName)) return true;
    // Skip lowercase messy scraped titles (e.g. "zoom", "alarabiya Boutros 2020") unless known brand
    if (/^[a-z]/.test(famName) && !/^(iA|m\+|e-)/i.test(famName)) return true;
    if (/\b(bundle|various|companies|products|megapack|superpack|pack\s*\d|fonts?\s+for\s+|collection\s*\d|complete\s+pack|archive|cloud\s+fonts|system\s+fonts|font\s+pack|full\s+family|family\s+pack|fonts|family|font\s+cyrillic|cyrillic\s+free|free\s+font)\b/i.test(famName)) return true;
    if (/\(\s*\d+x?\s*(?:otf|ttf|woff2?|fonts?)\s*\)/i.test(famName)) return true;
    if (/\b(?:cyrillic|free)\b/i.test(famName) && /\b(?:font|\d+\.\d+|typeface)\b/i.test(famName)) return true;
    if (/\s+[+&|]\s+/.test(famName)) return true;
    if (/\s+(?:font|free)$/i.test(famName)) return true;
    if (/\(\s*\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}\s*\)/i.test(famName)) return true;
    if (normCats.includes("Symbol & Icon")) return true;
    // Skip known upstream snapshot preview corruption (e.g. Bitter has a cursive Script preview file)
    if (famName.toLowerCase() === "bitter" && normCats.includes("Script")) return true;
    const rawCats = Array.isArray(f.categories) ? f.categories : [];
    if (rawCats.some((c) => /symbol|icon|dingbat|emoji|ornament/i.test(String(c || "")))) return true;
    return false;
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
        .replace(/\b(pro|std|lt|mt|bt|vf|variable|arabic|latin|ar|en|text|display|headline|condensed|narrow|expanded|extended|wide|mono|serif|sans|slab|script|rounded|soft|neue|new|next|alt|vf|book|regular|bold|light|medium|thin|black|heavy|italic|oblique)\b/gi, " ")
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .join(" ");
}

function extractMetrics(f) {
    const hasAr = isArabic(f);
    const categories = snapshotSync.normalizeCategories(f.categories);
    const arabicStyles = snapshotSync.normalizeArabicStyles(f.arabicStyles, hasAr);
    const xHeightBucket = snapshotSync.normalizeXHeightBucket(f.xHeight, f.xHeightRatio);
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
    };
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
    const arStyles = arM.arabicStyles.length > 0 ? arM.arabicStyles : [];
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

    // Fallback: direct shared broad category (e.g. both Sans Serif / Serif / Display)
    const sharedCat = srcM.categories.find((c) => candM.categories.includes(c));
    if (sharedCat && bestPts < Math.round(maxPts * 0.78)) {
        bestPts = Math.round(maxPts * 0.78);
        bestReason = `Shared ${sharedCat} structure`;
    }

    if (bestPts === 0) {
        bestPts = Math.round(maxPts * 0.35);
    }
    return { pts: bestPts, reason: bestReason };
}

function scoreRichnessAndQuality(cand, candM, maxPts) {
    let pts = 0;
    let reason = null;
    if (cand.isVariable) {
        pts += Math.round(maxPts * 0.5);
        reason = "Variable font flexibility";
    } else if (candM.stylesCount >= 6) {
        pts += Math.round(maxPts * 0.48);
        reason = `Multi-weight family (${candM.stylesCount} styles)`;
    } else if (candM.stylesCount >= 3) {
        pts += Math.round(maxPts * 0.34);
        reason = `Multi-weight family (${candM.stylesCount} styles)`;
    } else if (candM.stylesCount >= 2) {
        pts += Math.round(maxPts * 0.18);
    }

    const qualitySignal = Math.max(candM.popScore, candM.arScore);
    const popPts = Math.min(Math.round(maxPts * 0.42), (qualitySignal / 100) * Math.round(maxPts * 0.42));
    const verifiedBonus = cand.verifiedFoundry ? Math.round(maxPts * 0.1) : 0;
    pts += popPts + verifiedBonus;

    return { pts: Math.min(maxPts, pts), reason };
}

function isHeadingSource(src, srcM) {
    if (src.capsOnly) return true;
    if (srcM.weightMin >= 600) return true;
    if (srcM.hasAr) {
        if (srcM.arabicStyles.some((s) => EXPRESSIVE_ARABIC_STYLES.has(s))) return true;
        if (srcM.categories.some((c) => c === "Display" || c === "Script" || c === "Handwritten" || c === "Blackletter")) return true;
        return false;
    }
    if (srcM.categories.includes("Sans Serif") && !srcM.categories.includes("Display") && srcM.stylesCount >= 3) {
        return false;
    }
    if (srcM.categories.includes("Monospace")) return false;
    if (srcM.categories.some((c) => EXPRESSIVE_LATIN_CATS.has(c))) return true;
    return srcM.stylesCount <= 2;
}

function pickTopReasons(entries, fallback) {
    const valid = entries
        .filter((e) => e && e.reason)
        .sort((a, b) => b.weight - a.weight);
    const out = [];
    const seen = new Set();
    for (const item of valid) {
        if (seen.has(item.reason)) continue;
        seen.add(item.reason);
        out.push(item.reason);
        if (out.length >= 3) break;
    }
    if (out.length < 2 && fallback) {
        for (const fb of fallback) {
            if (!seen.has(fb)) {
                seen.add(fb);
                out.push(fb);
            }
            if (out.length >= 2) break;
        }
    }
    return out;
}

function projectPairingFont(cand, snap, downloadsState) {
    const hasAr = isArabic(cand);
    const scripts = Array.isArray(cand.scripts) ? cand.scripts : [];
    const hasEn = scripts.some((s) => /latin/i.test(String(s || "")));
    const scriptBadge = hasAr && hasEn ? "AR/EN" : hasAr ? "AR" : "EN";
    const normCats = snapshotSync.normalizeCategories(cand.categories);
    const normArStyles = snapshotSync.normalizeArabicStyles(cand.arabicStyles, hasAr);
    const xHeightBucket = snapshotSync.normalizeXHeightBucket(cand.xHeight, cand.xHeightRatio);
    const contrastNum = Number(cand.contrast || 0);
    const previewUrl = (snap.resolvePreviewUrl ? snap.resolvePreviewUrl(cand.previewWoff2) : "") || cand._previewUrl || "";
    const dlRec = downloadsState[cand.canonicalId] || null;

    return {
        id: `v8_${cand.canonicalId}`,
        canonicalId: cand.canonicalId,
        family: cand.family,
        slug: cand.slug || "",
        foundry: typeof snapshotSync.cleanFoundryName === "function" ? snapshotSync.cleanFoundryName(cand.foundry || "") : (cand.foundry || ""),
        stylesCount: getEffectiveStylesCount(cand),
        script: scriptBadge,
        supports_arabic: hasAr,
        scripts,
        categories: normCats,
        subStyle: cand.subStyle || null,
        arabicStyles: normArStyles,
        tags: Array.isArray(cand.tags) ? cand.tags : [],
        xHeight: xHeightBucket,
        xHeightRatio:
            typeof cand.xHeightRatio === "number" && Number.isFinite(cand.xHeightRatio)
                ? cand.xHeightRatio
                : null,
        contrast: CONTRAST_NAMES[contrastNum] || "medium",
        contrastNum,
        contrastRatio:
            typeof cand.contrastRatio === "number" && Number.isFinite(cand.contrastRatio)
                ? cand.contrastRatio
                : null,
        visualWeight:
            typeof cand.visualWeight === "number" && Number.isFinite(cand.visualWeight)
                ? Math.round(cand.visualWeight)
                : null,
        weightMin: Number(cand.weightMin || 400),
        weightMax: Number(cand.weightMax || cand.weightMin || 400),
        isVariable: Boolean(cand.isVariable),
        previewWoff2: previewUrl,
        previewWoff2Url: previewUrl,
        popularity: cand.popularity || { score: 0, trendingScore: 0, badges: [] },
        downloaded: Boolean(dlRec?.faces?.length),
    };
}

function findSourceFont(snap, fontIdRaw) {
    const raw = String(fontIdRaw || "").trim();
    if (!raw) return null;
    const cid = raw.replace(/^v8_/, "");

    const direct = snap.canonicalById.get(cid);
    if (direct) return direct;

    // Fallback: check local vault DB in case a local vault family id was passed
    let fallbackFamilyName = "";
    try {
        const db = vaultStore.loadVaultDb();
        const localFam = (db.families || []).find((f) => f && (f.id === raw || f.canonicalId === cid));
        if (localFam) {
            if (localFam.canonicalId && snap.canonicalById.has(localFam.canonicalId)) {
                return snap.canonicalById.get(localFam.canonicalId);
            }
            fallbackFamilyName = String(localFam.family || "").trim();
        }
    } catch {}

    const targetLower = (fallbackFamilyName || cid).toLowerCase();
    for (const f of snap.canonicalById.values()) {
        if (String(f.family || "").trim().toLowerCase() === targetLower) {
            return f;
        }
    }
    return null;
}

async function getHarmonicPairings(fontIdRaw, { mode = "bilingual", topK = 12 } = {}) {
    const cleanMode = ["bilingual", "contrast", "similar"].includes(mode) ? mode : "bilingual";
    const limit = Math.max(1, Math.min(48, Number(topK) || 12));

    const snap = snapshotSync.loadSnapshotData(false);
    if (!snap || !snap.canonicalById) {
        return { ok: false, error: "Snapshot catalog not loaded", pairings: [] };
    }

    const src = findSourceFont(snap, fontIdRaw);
    if (!src) {
        return { ok: false, error: "Font not found in catalog", pairings: [] };
    }

    const srcM = extractMetrics(src);
    const srcIsAr = srcM.hasAr;
    const srcStem = normalizeFamilyStem(src.family);
    const srcHeading = cleanMode === "contrast" ? isHeadingSource(src, srcM) : false;
    const downloadsState = readDownloadsStateSafe();

    const pairings = [];
    const seenIds = new Set([src.canonicalId]);
    const seenStems = new Set(cleanMode !== "similar" && srcStem ? [srcStem] : []);
    let graphHitsCount = 0;

    // 1. Check precomputed pairings_graph.json.gz first (lazy-loaded once per snapshotId)
    const graphObj = loadPairingsGraph(snap);
    const modeKey = GRAPH_MODE_KEYS[cleanMode];
    const graphNode = graphObj?.graph?.[src.canonicalId];
    const rawEdges = graphNode && Array.isArray(graphNode[modeKey]) ? graphNode[modeKey] : [];
    const graphRoleHint = computeRoleHint(cleanMode, srcIsAr, srcHeading);

    for (const edge of rawEdges) {
        if (!Array.isArray(edge) || edge.length < 2) continue;
        const [rawTargetCid, rawScore, rawProvCode, rawReasonKeys] = edge;
        const tCid = String(rawTargetCid || "").replace(/^v8_/, "").trim();
        if (!tCid || seenIds.has(tCid)) continue;
        const cand = snap.canonicalById.get(tCid);
        if (!cand) continue;
        if (!cand.previewWoff2 && !cand._previewUrl) continue;

        const candM = extractMetrics(cand);
        if (isBrokenOrSymbolFont(cand, candM.categories)) continue;
        if (cleanMode === "bilingual" && candM.hasAr === srcIsAr) continue;
        if (cleanMode !== "bilingual" && candM.hasAr !== srcIsAr) continue;
        if (candM.hasAr && !isAuthenticArabicFont(cand, candM)) continue;
        const candStem = normalizeFamilyStem(cand.family);
        const stemKey = candStem || String(cand.family || "").toLowerCase();
        if (seenStems.has(stemKey)) continue;

        seenIds.add(tCid);
        seenStems.add(stemKey);

        const provenance = PROVENANCE_MAP[String(rawProvCode || "").toLowerCase()] || "optical-ai";
        const decodedReasons = decodeGraphReasons(rawReasonKeys, graphObj.reasonDict);
        const provenanceLabel = deriveProvenanceLabel(provenance, decodedReasons);
        const reasons = decodedReasons.length > 0
            ? decodedReasons
            : [provenanceLabel === "Optical AI" ? "Harmonized optical pairing" : `${provenanceLabel} pairing`];
        const compatibility = Math.max(55, Math.min(99, Math.round(Number(rawScore) || 82)));

        pairings.push({
            compatibility,
            reasons,
            roleHint: graphRoleHint,
            provenance,
            provenanceLabel,
            font: projectPairingFont(cand, snap, downloadsState),
        });
        graphHitsCount++;
        if (pairings.length >= limit) break;
    }

    // 2. Top up remaining slots up to topK with live optical heuristic scorer
    if (pairings.length < limit) {
        const scored = [];

        for (const cand of snap.canonicalById.values()) {
            if (!cand || seenIds.has(cand.canonicalId)) continue;
            if (!cand.previewWoff2 && !cand._previewUrl) continue;

            const candM = extractMetrics(cand);
            if (isBrokenOrSymbolFont(cand, candM.categories)) continue;

            const candIsAr = candM.hasAr;
            if (candIsAr && !isAuthenticArabicFont(cand, candM)) continue;
            const candStem = normalizeFamilyStem(cand.family);
            const preStemKey = candStem || String(cand.family || "").toLowerCase();
            if (seenStems.has(preStemKey)) continue;

            let totalScore = 0;
            let roleHint = "";
            let reasons = [];

            if (cleanMode === "bilingual") {
                if (srcIsAr ? candIsAr : !candIsAr) continue;
                if (srcStem && candStem && srcStem === candStem) continue;

                const xh = scoreXHeight(srcM, candM, 26);
                const cn = scoreContrastMatch(srcM, candM, 22);
                const vw = scoreVisualWeight(srcM, candM, 16);
                const cl = scoreBilingualClassification(srcM, candM, 18);
                const rq = scoreRichnessAndQuality(cand, candM, 18);

                totalScore = xh.pts + cn.pts + vw.pts + cl.pts + rq.pts;
                roleHint = srcIsAr ? "Latin Companion" : "Arabic Companion";
                reasons = pickTopReasons(
                    [
                        { reason: cl.reason, weight: cl.pts + 4 },
                        { reason: xh.reason, weight: xh.pts + 2 },
                        { reason: cn.reason, weight: cn.pts + 1 },
                        { reason: vw.reason, weight: vw.pts },
                        { reason: rq.reason, weight: rq.pts },
                    ],
                    [
                        srcIsAr ? "Harmonized Latin counterpart" : "Harmonized Arabic counterpart",
                        "Balanced optical rhythm",
                    ]
                );
            } else if (cleanMode === "contrast") {
                if (candIsAr !== srcIsAr) continue;
                if (srcStem && candStem && srcStem === candStem) continue;

                if (srcHeading) {
                    // Source is expressive/heading -> recommend clean, high-legibility body font with >= 4 weights
                    if (cand.capsOnly) continue;
                    if (candM.stylesCount < 4 && !cand.isVariable) continue;
                    if (candM.weightMin > 450) continue;

                    const isCleanBody = srcIsAr
                        ? candM.arabicStyles.some((s) => BODY_ARABIC_STYLES.has(s)) ||
                          (candM.categories.includes("Sans Serif") && !candM.categories.includes("Display"))
                        : candM.categories.some((c) => BODY_LATIN_CATS.has(c)) &&
                          !candM.categories.includes("Display") &&
                          !candM.categories.includes("Script") &&
                          !candM.categories.includes("Blackletter");

                    if (!isCleanBody) continue;

                    const xh = scoreXHeight(srcM, candM, 24);
                    const rq = scoreRichnessAndQuality(cand, candM, 26);

                    let classContrastPts = 22;
                    let classReason = "Clean body contrast for expressive headline";
                    if (!srcIsAr && srcM.categories.includes("Serif") && candM.categories.includes("Sans Serif")) {
                        classContrastPts = 26;
                        classReason = "Classic Serif headline ↔ Sans body pairing";
                    } else if (!srcIsAr && srcM.categories.includes("Display") && candM.categories.includes("Sans Serif")) {
                        classContrastPts = 26;
                        classReason = "Neutral Sans body grounds Display headline";
                    } else if (srcIsAr && candM.arabicStyles.includes("modern-sans")) {
                        classContrastPts = 26;
                        classReason = "Modern Sans body balances calligraphic display";
                    } else if (srcIsAr && candM.arabicStyles.includes("naskh")) {
                        classContrastPts = 25;
                        classReason = "Readable Naskh body pairs cleanly with headline";
                    }

                    // Prefer moderate/low stroke contrast for readable body text
                    let legibilityPts = 12;
                    let legReason = null;
                    if (candM.contrastBucket === 1 || candM.contrastBucket === 2) {
                        legibilityPts = 18;
                        legReason = "High reading legibility across weights";
                    }

                    totalScore = xh.pts + rq.pts + classContrastPts + legibilityPts;
                    roleHint = "Body Text Companion";
                    reasons = pickTopReasons(
                        [
                            { reason: classReason, weight: classContrastPts + 4 },
                            { reason: xh.reason, weight: xh.pts + 2 },
                            { reason: rq.reason, weight: rq.pts + 1 },
                            { reason: legReason, weight: legibilityPts },
                        ],
                        ["High-legibility body family", "Balanced optical contrast"]
                    );
                } else {
                    // Source is clean body Sans/Mono/Naskh -> recommend expressive Serif/Slab/Display headline
                    const isExpressiveHeadline = srcIsAr
                        ? candM.arabicStyles.some((s) => EXPRESSIVE_ARABIC_STYLES.has(s)) ||
                          candM.categories.includes("Display") ||
                          candM.categories.includes("Serif")
                        : candM.categories.some((c) => EXPRESSIVE_LATIN_CATS.has(c)) &&
                          !candM.categories.includes("Monospace");

                    if (!isExpressiveHeadline) continue;

                    const xh = scoreXHeight(srcM, candM, 24);
                    const rq = scoreRichnessAndQuality(cand, candM, 18);

                    let classPts = 22;
                    let classReason = "Expressive headline contrast";
                    if (!srcIsAr && candM.categories.includes("Serif")) {
                        classPts = 28;
                        classReason = "Editorial Serif headline ↔ clean Sans body";
                    } else if (!srcIsAr && candM.categories.includes("Slab Serif")) {
                        classPts = 27;
                        classReason = "Structured Slab Serif headline contrast";
                    } else if (!srcIsAr && candM.categories.includes("Display")) {
                        classPts = 26;
                        classReason = "High-impact Display headline pairing";
                    } else if (srcIsAr && (candM.arabicStyles.includes("thuluth") || candM.arabicStyles.includes("display-arabic"))) {
                        classPts = 28;
                        classReason = "Expressive Arabic display ↔ clean body";
                    } else if (srcIsAr && candM.arabicStyles.includes("kufi")) {
                        classPts = 26;
                        classReason = "Geometric Kufi headline contrast";
                    }

                    // Complementary contrast: headline having distinct/higher contrast than body
                    let contrastDiffPts = 14;
                    let contrastReason = null;
                    if (srcM.contrastBucket > 0 && candM.contrastBucket > 0) {
                        if (candM.contrastBucket > srcM.contrastBucket) {
                            contrastDiffPts = 22;
                            contrastReason = "Complementary higher stroke contrast";
                        } else if (candM.contrastBucket === srcM.contrastBucket) {
                            contrastDiffPts = 14;
                            contrastReason = "Consistent stroke rhythm";
                        }
                    } else if (candM.weightMax >= 700) {
                        contrastDiffPts = 18;
                        contrastReason = "Strong display weight presence";
                    }

                    totalScore = xh.pts + rq.pts + classPts + contrastDiffPts;
                    roleHint = "Headline Companion";
                    reasons = pickTopReasons(
                        [
                            { reason: classReason, weight: classPts + 4 },
                            { reason: contrastReason, weight: contrastDiffPts + 2 },
                            { reason: xh.reason, weight: xh.pts + 1 },
                            { reason: rq.reason, weight: rq.pts },
                        ],
                        ["Distinct visual hierarchy", "Complementary headline tone"]
                    );
                }
            } else {
                // mode === "similar"
                if (candIsAr !== srcIsAr) continue;

                let catPts = 0;
                let catReason = null;
                const sharedCats = srcM.categories.filter((c) => candM.categories.includes(c));
                const sharedArStyles = srcM.arabicStyles.filter((s) => candM.arabicStyles.includes(s));
                if (sharedArStyles.length > 0) {
                    catPts = Math.min(28, 18 + sharedArStyles.length * 5);
                    catReason = `Same ${ARABIC_STYLE_LABELS[sharedArStyles[0]] || sharedArStyles[0]} style`;
                } else if (sharedCats.length > 0) {
                    catPts = Math.min(26, 16 + sharedCats.length * 5);
                    catReason = `Matching ${sharedCats[0]} classification`;
                }
                if (catPts === 0) continue;

                let subPts = 0;
                let subReason = null;
                if (srcM.subStyle && candM.subStyle && srcM.subStyle === candM.subStyle) {
                    subPts = 14;
                    subReason = `Shared ${cand.subStyle} sub-style`;
                }

                const xh = scoreXHeight(srcM, candM, 20);
                const cn = scoreContrastMatch(srcM, candM, 16);

                let sharedTagCount = 0;
                for (const t of srcM.tags) {
                    if (candM.tags.has(t)) sharedTagCount++;
                }
                const tagPts = Math.min(12, sharedTagCount * 4);
                const tagReason = sharedTagCount >= 2 ? "Shared typographic traits" : null;

                const rq = scoreRichnessAndQuality(cand, candM, 10);

                totalScore = catPts + subPts + xh.pts + cn.pts + tagPts + rq.pts;
                roleHint = "Similar Alternative";
                reasons = pickTopReasons(
                    [
                        { reason: catReason, weight: catPts + 3 },
                        { reason: subReason, weight: subPts + 2 },
                        { reason: xh.reason, weight: xh.pts + 1 },
                        { reason: cn.reason, weight: cn.pts },
                        { reason: tagReason, weight: tagPts },
                        { reason: rq.reason, weight: rq.pts },
                    ],
                    ["Closely related letterforms", "Consistent typographic voice"]
                );
            }

            const compatibility = Math.max(55, Math.min(99, Math.round(totalScore)));
            scored.push({
                cand,
                candStem,
                rawScore: totalScore,
                compatibility,
                reasons,
                roleHint,
            });
        }

        scored.sort((a, b) => {
            if (b.rawScore !== a.rawScore) return b.rawScore - a.rawScore;
            const bPop = Number(b.cand.popularity?.score || 0);
            const aPop = Number(a.cand.popularity?.score || 0);
            return bPop - aPop;
        });

        for (const item of scored) {
            if (seenIds.has(item.cand.canonicalId)) continue;
            const stemKey = item.candStem || String(item.cand.family || "").toLowerCase();
            if (seenStems.has(stemKey)) continue;
            seenIds.add(item.cand.canonicalId);
            seenStems.add(stemKey);

            pairings.push({
                compatibility: item.compatibility,
                reasons: item.reasons,
                roleHint: item.roleHint,
                provenance: "optical-ai",
                provenanceLabel: "Optical AI",
                font: projectPairingFont(item.cand, snap, downloadsState),
            });
            if (pairings.length >= limit) break;
        }
    }

    return {
        ok: true,
        mode: cleanMode,
        graphUsed: graphHitsCount > 0,
        source: {
            id: `v8_${src.canonicalId}`,
            canonicalId: src.canonicalId,
            family: src.family,
            isArabic: srcIsAr,
            categories: srcM.categories,
            arabicStyles: srcM.arabicStyles,
            xHeightRatio: srcM.xHeightRatio,
            contrastRatio: srcM.contrastRatio,
        },
        pairings,
    };
}

let cachedPoolsSnapshotId = null;
let cachedComboPools = null;

function getComboPools(snap) {
    const snapId = String(snap?.manifest?.snapshotId || "__default__");
    if (cachedPoolsSnapshotId === snapId && cachedComboPools) return cachedComboPools;

    const latinAll = [];
    const lowHeadings = [];
    const midHeadings = [];
    const highHeadings = [];
    const bodySans = [];
    const bodySerif = [];
    const arabicAll = [];
    const arabicBody = [];
    const arabicExpressive = [];

    for (const f of snap.canonicalById.values()) {
        if (!f || (!f.previewWoff2 && !f._previewUrl)) continue;
        const m = extractMetrics(f);
        if (isBrokenOrSymbolFont(f, m.categories)) continue;

        const pop = Math.max(m.popScore, m.arScore) + (f.verifiedFoundry ? 8 : 0) + (f.isVariable ? 4 : 0);
        const famTitle = String(f.family || "");
        const isMultiFamilyComboName = /\s+[+&]\s+/.test(famTitle);

        if (m.hasAr) {
            if (isMultiFamilyComboName) continue;
            // Strictly require authentic Arabic typefaces in Arabic companion pools
            if (!isAuthenticArabicFont(f, m)) continue;
            // Keep expanded/compressed display variants out of Playground bilingual companions (used for body + heading)
            const isWeirdWidthAr = /\b(expanded|extended|wide|compressed|condensed|black|outline|inline|shadow|3d)\b/i.test(famTitle);
            if (isWeirdWidthAr) continue;
            const hasDedicatedArName = DEDICATED_ARABIC_NAME_RE.test(famTitle);
            const arRank = (m.arScore > 0 ? m.arScore : m.popScore * 0.4)
                + (hasDedicatedArName ? 35 : 0)
                + (Array.isArray(f.arabicStyles) && f.arabicStyles.length > 0 ? 12 : 0)
                + (f.verifiedFoundry ? 8 : 0)
                + (f.isVariable ? 4 : 0);
            const arItem = { f, m, pop: arRank, stem: normalizeFamilyStem(f.family) };
            arabicAll.push(arItem);
            if (!f.capsOnly && !isDisplayOnlyName(famTitle) && (m.arabicStyles.some((s) => BODY_ARABIC_STYLES.has(s)) || m.stylesCount >= 2 || f.isVariable)) {
                arabicBody.push(arItem);
            }
            if (m.arabicStyles.some((s) => EXPRESSIVE_ARABIC_STYLES.has(s)) || m.categories.includes("Display") || f.capsOnly) {
                arabicExpressive.push(arItem);
            }
            continue;
        }

        if (isMultiFamilyComboName || isCjkOrNonLatinScriptName(famTitle)) continue;
        const item = { f, m, pop, stem: normalizeFamilyStem(f.family) };

        latinAll.push(item);
        const isSans = m.categories.includes("Sans Serif");
        const isSerif = m.categories.includes("Serif");
        const isSlab = m.categories.includes("Slab Serif");
        const isDisplay = m.categories.includes("Display");
        const isScriptOrBlack = m.categories.includes("Script") || m.categories.includes("Blackletter") || m.categories.includes("Handwritten");
        const isMono = m.categories.includes("Monospace");

        if (
            !f.capsOnly &&
            !isDisplay &&
            !isScriptOrBlack &&
            !isMono &&
            !isDisplayOnlyName(famTitle) &&
            (m.stylesCount >= 3 || f.isVariable) &&
            m.weightMin <= 450 &&
            m.contrastBucket <= 2
        ) {
            if (isSans) bodySans.push(item);
            else if (isSerif) bodySerif.push(item);
        }

        if (isSans && !isDisplay && (m.stylesCount >= 3 || f.isVariable) && m.contrastBucket <= 2) {
            lowHeadings.push(item);
        }
        if (isSerif || isSlab || (isSans && m.weightMax >= 700) || (isDisplay && !isScriptOrBlack)) {
            midHeadings.push(item);
        }
        if (
            isDisplay ||
            isScriptOrBlack ||
            ((isSerif || isSlab) && (m.contrastBucket >= 2 || f.capsOnly || m.weightMax >= 700))
        ) {
            highHeadings.push(item);
        }
    }

    const byPopDesc = (a, b) => b.pop - a.pop;
    for (const arr of [latinAll, lowHeadings, midHeadings, highHeadings, bodySans, bodySerif, arabicAll, arabicBody, arabicExpressive]) {
        arr.sort(byPopDesc);
    }

    cachedPoolsSnapshotId = snapId;
    cachedComboPools = {
        latinAll: latinAll.slice(0, 200),
        lowHeadings: lowHeadings.slice(0, 80),
        midHeadings: midHeadings.slice(0, 80),
        highHeadings: highHeadings.slice(0, 80),
        bodySans: bodySans.slice(0, 80),
        bodySerif: bodySerif.slice(0, 60),
        arabicAll: arabicAll.slice(0, 80),
        arabicBody: arabicBody.slice(0, 60),
        arabicExpressive: arabicExpressive.slice(0, 60),
    };
    return cachedComboPools;
}

function pickRandomFrom(list, excludeIds = new Set(), excludeStems = new Set()) {
    if (!Array.isArray(list) || list.length === 0) return null;
    const filtered = list.filter((it) => {
        const f = it.f || it;
        const cid = f.canonicalId;
        if (excludeIds.has(cid)) return false;
        const stem = it.stem !== undefined ? it.stem : normalizeFamilyStem(f.family);
        if (stem && excludeStems.has(stem)) return false;
        return true;
    });
    const pool = filtered.length > 0 ? filtered : list;
    const idx = Math.floor(Math.random() * pool.length);
    const chosen = pool[idx];
    return chosen ? (chosen.f || chosen) : null;
}

async function generatePlaygroundCombo({
    headingId = "",
    bodyId = "",
    arabicId = "",
    locked = {},
    contrast = 50,
} = {}) {
    const snap = snapshotSync.loadSnapshotData(false);
    if (!snap || !snap.canonicalById) {
        return { ok: false, error: "Snapshot catalog not loaded", heading: null, body: null, arabic: null, contrast: 50 };
    }

    const cleanContrast = Math.max(0, Math.min(100, Number.isFinite(Number(contrast)) ? Number(contrast) : 50));
    const band = cleanContrast < 34 ? "low" : cleanContrast >= 67 ? "high" : "mid";
    const lockObj = locked && typeof locked === "object" ? locked : {};
    const downloadsState = readDownloadsStateSafe();
    const pools = getComboPools(snap);

    const prevHeadingCid = String(headingId || "").replace(/^v8_/, "").trim();
    const prevBodyCid = String(bodyId || "").replace(/^v8_/, "").trim();
    const prevArabicCid = String(arabicId || "").replace(/^v8_/, "").trim();

    let heading = null;
    let body = null;
    let arabic = null;

    if (lockObj.heading && headingId) {
        heading = findSourceFont(snap, headingId);
    }
    if (lockObj.body && bodyId) {
        body = findSourceFont(snap, bodyId);
    }
    if (lockObj.arabic && arabicId) {
        const maybeAr = findSourceFont(snap, arabicId);
        if (maybeAr && isArabic(maybeAr)) arabic = maybeAr;
    }

    const getGraphCandidates = (anchorFont, mode) => {
        if (!anchorFont) return [];
        const graphObj = loadPairingsGraph(snap);
        const modeKey = GRAPH_MODE_KEYS[mode];
        const edges = graphObj?.graph?.[anchorFont.canonicalId]?.[modeKey];
        if (!Array.isArray(edges) || edges.length === 0) return [];
        const out = [];
        for (const edge of edges) {
            if (!Array.isArray(edge) || !edge[0]) continue;
            const tCid = String(edge[0]).replace(/^v8_/, "").trim();
            const cand = snap.canonicalById.get(tCid);
            if (!cand || (!cand.previewWoff2 && !cand._previewUrl)) continue;
            const m = extractMetrics(cand);
            if (isBrokenOrSymbolFont(cand, m.categories)) continue;
            out.push({ f: cand, m, stem: normalizeFamilyStem(cand.family) });
        }
        return out;
    };

    const headingExcludeIds = new Set([prevHeadingCid].filter(Boolean));
    const bodyExcludeIds = new Set([prevBodyCid].filter(Boolean));
    const arExcludeIds = new Set([prevArabicCid].filter(Boolean));

    // Step 1: Pick Heading if unlocked
    if (!heading) {
        if (body) {
            const bodyStem = normalizeFamilyStem(body.family);
            const exStems = bodyStem ? new Set([bodyStem]) : new Set();
            const exIds = new Set([...headingExcludeIds, body.canonicalId]);
            const mode = band === "low" ? "similar" : "contrast";
            let graphCands = getGraphCandidates(body, mode);
            if (band === "high") {
                graphCands = graphCands.filter((it) =>
                    it.m.categories.some((c) => c === "Display" || c === "Serif" || c === "Slab Serif" || c === "Blackletter" || c === "Script")
                );
            }
            heading = pickRandomFrom(graphCands.slice(0, 18), exIds, exStems);
            if (!heading) {
                const fallbackPool =
                    band === "low"
                        ? (pools.lowHeadings.length ? pools.lowHeadings : pools.bodySans)
                        : band === "high"
                            ? (pools.highHeadings.length ? pools.highHeadings : pools.midHeadings)
                            : (pools.midHeadings.length ? pools.midHeadings : pools.latinAll);
                heading = pickRandomFrom(fallbackPool, exIds, exStems);
            }
        } else {
            const pool =
                band === "low"
                    ? (pools.lowHeadings.length ? pools.lowHeadings : pools.bodySans)
                    : band === "high"
                        ? (pools.highHeadings.length ? pools.highHeadings : pools.midHeadings)
                        : (pools.midHeadings.length ? pools.midHeadings : pools.latinAll);
            heading = pickRandomFrom(pool, headingExcludeIds, new Set());
        }
        if (!heading) heading = pickRandomFrom(pools.latinAll, headingExcludeIds, new Set());
    }

    // Step 2: Pick Body if unlocked
    if (!body) {
        const headingStem = heading ? normalizeFamilyStem(heading.family) : "";
        const exStems = headingStem ? new Set([headingStem]) : new Set();
        const exIds = new Set([...bodyExcludeIds, ...(heading ? [heading.canonicalId] : [])]);
        const headingM = heading ? extractMetrics(heading) : null;
        const headingIsSerifOrDisplay = Boolean(
            headingM && headingM.categories.some((c) => c === "Serif" || c === "Slab Serif" || c === "Display" || c === "Script" || c === "Blackletter")
        );

        const isCleanBodyItem = (it) =>
            !it.m.hasAr &&
            !it.f.capsOnly &&
            !isDisplayOnlyName(it.f.family) &&
            (it.m.stylesCount >= 3 || it.f.isVariable) &&
            !it.m.categories.includes("Display") &&
            !it.m.categories.includes("Blackletter") &&
            !it.m.categories.includes("Script") &&
            !it.m.categories.includes("Handwritten") &&
            !it.m.categories.includes("Monospace");

        if (heading) {
            const mode = band === "low" ? "similar" : "contrast";
            let cands = getGraphCandidates(heading, mode).filter(isCleanBodyItem);
            if (band === "high") {
                const neutralSans = cands.filter((it) => it.m.categories.includes("Sans Serif") && it.m.contrastBucket <= 2);
                if (neutralSans.length > 0) cands = neutralSans;
            }
            if (cands.length === 0) {
                const liveRes = await getHarmonicPairings(heading.canonicalId, { mode, topK: 16 });
                if (liveRes?.ok && Array.isArray(liveRes.pairings)) {
                    cands = liveRes.pairings
                        .map((p) => {
                            const cf = snap.canonicalById.get(p.font.canonicalId);
                            if (!cf) return null;
                            return { f: cf, m: extractMetrics(cf), stem: normalizeFamilyStem(cf.family) };
                        })
                        .filter((it) => it && isCleanBodyItem(it));
                }
            }
            if (cands.length > 0) {
                body = pickRandomFrom(cands.slice(0, 14), exIds, exStems);
            }
        }

        if (!body) {
            let fallbackPool = pools.bodySans;
            if (band === "low") {
                fallbackPool = headingIsSerifOrDisplay && pools.bodySerif.length > 0 ? pools.bodySerif : pools.bodySans;
            } else if (band === "high") {
                fallbackPool = pools.bodySans.length > 0 ? pools.bodySans : pools.bodySerif;
            } else {
                fallbackPool = !headingIsSerifOrDisplay && pools.bodySerif.length > 0 ? pools.bodySerif : pools.bodySans;
            }
            body = pickRandomFrom(fallbackPool, exIds, exStems) || pickRandomFrom(pools.latinAll, exIds, exStems);
        }
    }

    // Step 3: ALWAYS guarantee Arabic slot is a genuine Arabic font (supports_arabic: true)
    if (!arabic) {
        const anchor = (heading && !isArabic(heading))
            ? heading
            : (body && !isArabic(body))
                ? body
                : (heading || body);
        const exIds = new Set([
            ...arExcludeIds,
            ...(heading ? [heading.canonicalId] : []),
            ...(body ? [body.canonicalId] : []),
        ]);
        const exStems = new Set(
            [heading ? normalizeFamilyStem(heading.family) : "", body ? normalizeFamilyStem(body.family) : ""].filter(Boolean)
        );

        let arCands = [];
        if (anchor) {
            const biRes = await getHarmonicPairings(anchor.canonicalId, { mode: "bilingual", topK: 20 });
            if (biRes?.ok && Array.isArray(biRes.pairings)) {
                arCands = biRes.pairings
                    .map((p) => {
                        const cf = snap.canonicalById.get(p.font.canonicalId);
                        if (!cf || !isArabic(cf)) return null;
                        if (/\b(expanded|extended|wide|compressed|condensed|outline|inline|shadow|3d)\b/i.test(cf.family || "")) return null;
                        const cm = extractMetrics(cf);
                        if (!isAuthenticArabicFont(cf, cm)) return null;
                        return { f: cf, m: cm, stem: normalizeFamilyStem(cf.family) };
                    })
                    .filter(Boolean);
            }
        }

        if (band === "high") {
            const expressiveMatches = arCands.filter((it) =>
                it.m.arabicStyles.some((s) => EXPRESSIVE_ARABIC_STYLES.has(s)) || it.m.contrastBucket >= 2
            );
            arabic = pickRandomFrom(expressiveMatches.slice(0, 14), exIds, exStems);
        } else if (band === "low") {
            const cleanMatches = arCands.filter((it) =>
                it.m.arabicStyles.some((s) => BODY_ARABIC_STYLES.has(s))
            );
            arabic = pickRandomFrom(cleanMatches.slice(0, 14), exIds, exStems);
        }

        if (!arabic && arCands.length > 0) {
            arabic = pickRandomFrom(arCands.slice(0, 16), exIds, exStems);
        }
        if (!arabic) {
            const arPool =
                band === "high" && pools.arabicExpressive.length > 0
                    ? pools.arabicExpressive
                    : band === "low" && pools.arabicBody.length > 0
                        ? pools.arabicBody
                        : pools.arabicAll;
            arabic = pickRandomFrom(arPool, exIds, exStems) || pickRandomFrom(pools.arabicAll, exIds, exStems);
        }
    }

    const projectedHeading = heading ? projectPairingFont(heading, snap, downloadsState) : null;
    const projectedBody = body ? projectPairingFont(body, snap, downloadsState) : null;
    const projectedArabic = arabic ? projectPairingFont(arabic, snap, downloadsState) : null;

    if (projectedArabic) {
        projectedArabic.supports_arabic = true;
    }

    return {
        ok: true,
        heading: projectedHeading,
        body: projectedBody,
        arabic: projectedArabic,
        contrast: cleanContrast,
    };
}

module.exports = {
    getHarmonicPairings,
    generatePlaygroundCombo,
};
