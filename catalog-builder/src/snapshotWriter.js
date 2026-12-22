const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { ensureDir, writeFileAtomic, writeJsonGzAtomic } = require("./utils");
const { buildFoundryDbPayload, mergeFoundryEnrichment } = require("./foundryResolver");
const { isGarbageFoundry } = require("./verified_foundries");

// Phase M4 — Canonical v2 Taxonomy Normalizers (docs/metadata/README.md Section 5)
const CATEGORY_ALIAS_MAP = {
    "sans": "Sans Serif",
    "sans-serif": "Sans Serif",
    "sans serif": "Sans Serif",
    "serif": "Serif",
    "slab": "Slab Serif",
    "slab-serif": "Slab Serif",
    "slab serif": "Slab Serif",
    "display": "Display",
    "decorative": "Display",
    "script": "Script",
    "calligraphy": "Script",
    "handwritten": "Handwritten",
    "handwriting": "Handwritten",
    "brush": "Handwritten",
    "mono": "Monospace",
    "monospace": "Monospace",
    "code": "Monospace",
    "blackletter": "Blackletter",
    "gothic": "Blackletter",
    "symbol": "Symbol & Icon",
    "symbols": "Symbol & Icon",
    "icon": "Symbol & Icon",
    "icons": "Symbol & Icon",
    "dingbat": "Symbol & Icon",
    "dingbats": "Symbol & Icon",
    "ornament": "Symbol & Icon",
    "symbol & icon": "Symbol & Icon",
};

const ARABIC_STYLE_ALIAS_MAP = {
    "naskh": "naskh",
    "نسخ": "naskh",
    "modern-sans": "modern-sans",
    "modern sans": "modern-sans",
    "هندسي": "modern-sans",
    "geometric": "modern-sans",
    "عصري مبسط": "modern-sans",
    "kufi": "kufi",
    "kufic": "kufi",
    "كوفي": "kufi",
    "ruqah": "ruqah",
    "ruqaa": "ruqah",
    "ruq'ah": "ruqah",
    "رقعة": "ruqah",
    "thuluth": "thuluth",
    "ثلث": "thuluth",
    "diwani": "diwani",
    "ديواني": "diwani",
    "nastaliq": "nastaliq",
    "نستعليق": "nastaliq",
    "maghribi": "maghribi",
    "مغربي": "maghribi",
    "freehand": "freehand",
    "handwritten": "freehand",
    "brush": "freehand",
    "حر": "freehand",
    "حر ويدوي": "freehand",
    "display-arabic": "display-arabic",
    "display": "display-arabic",
    "عناوين": "display-arabic",
    "عناوين وزخرفي": "display-arabic",
};

function normalizeCategories(rawList) {
    if (!Array.isArray(rawList) || rawList.length === 0) return [];
    const out = [];
    const seen = new Set();
    for (const raw of rawList) {
        const key = String(raw || "").trim().toLowerCase();
        if (!key || key === "variable") continue;
        const canonical = CATEGORY_ALIAS_MAP[key];
        if (canonical && !seen.has(canonical)) {
            seen.add(canonical);
            out.push(canonical);
        }
    }
    return out;
}

function normalizeArabicStyles(rawList, supportsArabic) {
    if (!supportsArabic || !Array.isArray(rawList) || rawList.length === 0) return [];
    const out = [];
    const seen = new Set();
    for (const raw of rawList) {
        const key = String(raw || "").trim().toLowerCase();
        if (!key) continue;
        const slug = ARABIC_STYLE_ALIAS_MAP[key];
        if (slug && !seen.has(slug)) {
            seen.add(slug);
            out.push(slug);
        }
    }
    return out;
}

function loadVlmJsonl(filePath) {
    const map = {};
    if (!filePath || !fs.existsSync(filePath)) return map;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
            const rec = JSON.parse(trimmed);
            if (rec && rec.canonicalId) map[rec.canonicalId] = rec;
        } catch {}
    }
    return map;
}

function roundNum(val, digits) {
    if (typeof val !== "number" || !Number.isFinite(val)) return null;
    const f = Math.pow(10, digits);
    return Math.round(val * f) / f;
}

function loadBuilderState(snapshotDir) {
    const file = path.join(snapshotDir, "builder_state.json");
    if (!fs.existsSync(file)) {
        return { version: 1, updatedAt: null, posters: {}, pHashToFile: {}, previews: {} };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!parsed.posters) parsed.posters = {};
        if (!parsed.pHashToFile) parsed.pHashToFile = {};
        if (!parsed.previews) parsed.previews = {};
        return parsed;
    } catch {
        return { version: 1, updatedAt: null, posters: {}, pHashToFile: {}, previews: {} };
    }
}

function writeSnapshotArtifacts({
    snapshotDir,
    canonicalFonts,
    popularityAndPacks,
    builderState,
    statsBySource,
    thumbStats,
    prevManifest = null,
}) {
    ensureDir(snapshotDir);
    const previewState = builderState?.previews || {};
    const posterState = builderState?.posters || {};

    let enrichedMap = null;
    try {
        const ep = path.join(snapshotDir, "foundry_enriched.json");
        if (fs.existsSync(ep)) enrichedMap = JSON.parse(fs.readFileSync(ep, "utf8"));
        const rf = path.join(snapshotDir, "_shards", "railway_foundry.json");
        if (fs.existsSync(rf)) {
            const rfMap = JSON.parse(fs.readFileSync(rf, "utf8"));
            enrichedMap = Object.assign(enrichedMap || {}, rfMap);
        }
    } catch {}
    let verifiedIndex = null;
    try {
        const vp = path.join(snapshotDir, "verified_foundries_index.json");
        if (fs.existsSync(vp)) verifiedIndex = JSON.parse(fs.readFileSync(vp, "utf8"));
    } catch {}
    if (enrichedMap) {
        mergeFoundryEnrichment(canonicalFonts, enrichedMap, verifiedIndex);
    }

    // Prefer merged font_metadata_v2.json; fall back to Layer 1 font_metrics_v2.json + VLM JSONL
    let metadataV2Map = null;
    let metricsV2Map = null;
    let vlmMap = null;
    let metadataSource = "legacy";
    try {
        const m2p = path.join(snapshotDir, "font_metadata_v2.json");
        if (fs.existsSync(m2p)) {
            metadataV2Map = JSON.parse(fs.readFileSync(m2p, "utf8"));
            metadataSource = "font_metadata_v2.json";
        }
    } catch {}
    if (!metadataV2Map) {
        try {
            const m1p = path.join(snapshotDir, "font_metrics_v2.json");
            if (fs.existsSync(m1p)) {
                metricsV2Map = JSON.parse(fs.readFileSync(m1p, "utf8"));
                metadataSource = "font_metrics_v2.json";
            }
        } catch {}
        const vlmFull = path.join(snapshotDir, "vlm_labels_v2.jsonl");
        const vlmPilot = path.join(snapshotDir, "vlm_labels_v2_pilot.jsonl");
        if (fs.existsSync(vlmFull)) {
            vlmMap = loadVlmJsonl(vlmFull);
            metadataSource += "+vlm_labels_v2.jsonl";
        } else if (fs.existsSync(vlmPilot)) {
            vlmMap = loadVlmJsonl(vlmPilot);
            metadataSource += "+vlm_labels_v2_pilot.jsonl";
        }
    }

    let legacyMetricsMap = null;
    try {
        const mp = path.join(snapshotDir, "font_metrics_enriched.json");
        if (fs.existsSync(mp)) legacyMetricsMap = JSON.parse(fs.readFileSync(mp, "utf8"));
    } catch {}

    console.log(
        `[snapshotWriter] Metadata source: ${metadataSource}` +
        (metadataV2Map ? ` (${Object.keys(metadataV2Map).length} entries)` : "") +
        (metricsV2Map ? ` (metricsV2=${Object.keys(metricsV2Map).length})` : "") +
        (vlmMap ? ` (vlm=${Object.keys(vlmMap).length})` : "")
    );

    // Strip internal temporary fields and attach extracted 3-weight WOFF2 previews + weightManifest[] + v2 metadata
    const cleanFonts = canonicalFonts.map((f) => {
        const cid = f.canonicalId;
        const pv = previewState[cid];
        const metaV2 = metadataV2Map?.[cid] || null;
        const m1Raw = metaV2?.metrics || metricsV2Map?.[cid] || null;
        const m1 = m1Raw && m1Raw.ok ? m1Raw : null;
        const vlm = vlmMap?.[cid] || null;
        const mt = legacyMetricsMap?.[cid] || null;

        const scripts = Array.isArray(f.scripts) ? [...f.scripts] : ["Latin"];
        const languages = Array.isArray(f.languages) ? [...f.languages] : [...scripts];
        const hasArabic = Boolean(
            scripts.some((s) => /arab/i.test(s)) ||
            pv?.supportsArabic ||
            (m1 && m1.supportsArabic)
        );
        if (hasArabic) {
            if (!scripts.includes("Arabic")) scripts.push("Arabic");
            if (!languages.includes("Arabic")) languages.push("Arabic");
        }

        const weightManifest =
            Array.isArray(pv?.weightManifest) && pv.weightManifest.length > 0
                ? pv.weightManifest
                : (Array.isArray(f.weightManifest) && f.weightManifest.length > 0 ? f.weightManifest : null);
        const regPreview =
            weightManifest?.find((w) => w.previewWoff2 && /regular/i.test(w.style))?.previewWoff2 ||
            weightManifest?.find((w) => w.previewWoff2)?.previewWoff2 ||
            "";

        let resolvedThumbHash = f.thumbHash || null;
        if (!resolvedThumbHash) {
            const cands = [
                ...(Array.isArray(f.posterCandidates) ? f.posterCandidates : []),
                f.posterUrlFallback,
                ...((f.mirrors || []).map((m) => m.posterUrl).filter(Boolean)),
            ].filter(Boolean);
            for (const c of cands) {
                const pRec = posterState[c];
                if (pRec && pRec.status === "ok" && pRec.hash) {
                    resolvedThumbHash = pRec.hash;
                    break;
                }
            }
        }

        const cleanFoundry = isGarbageFoundry(f.foundry) ? "" : String(f.foundry || "").trim();

        // Canonical categories (metaV2 -> vlm -> normalized legacy)
        const v2Cats = normalizeCategories(metaV2?.categories);
        const vlmCats = normalizeCategories(vlm?.categories);
        const legacyCats = normalizeCategories(f.categories);
        const finalCategories = v2Cats.length ? v2Cats : (vlmCats.length ? vlmCats : legacyCats);

        // Canonical Arabic styles strictly gated by hasArabic
        const v2Ar = normalizeArabicStyles(metaV2?.arabicStyles, hasArabic);
        const vlmAr = normalizeArabicStyles(vlm?.arabicStyles, hasArabic);
        const legacyAr = normalizeArabicStyles(f.arabicStyles, hasArabic);
        const finalArabicStyles = hasArabic ? (v2Ar.length ? v2Ar : (vlmAr.length ? vlmAr : legacyAr)) : [];

        // Optional subStyle
        const finalSubStyle = metaV2?.subStyle || vlm?.subStyle || f.subStyle || null;

        // Tags (metaV2 -> vlm -> legacy metrics -> existing)
        const finalTags =
            (Array.isArray(metaV2?.tags) && metaV2.tags.length ? metaV2.tags : null) ||
            (Array.isArray(vlm?.tags) && vlm.tags.length ? vlm.tags : null) ||
            (Array.isArray(mt?.tags) && mt.tags.length ? mt.tags : null) ||
            (Array.isArray(f.tags) && f.tags.length ? f.tags : []);

        // Geometry & OpenType (prefer Layer 1 m1 when ok)
        const stylesCount = m1?.stylesCount
            ? Math.max(Number(f.stylesCount || 1), Number(pv?.stylesCount || 1), Number(m1.stylesCount))
            : (pv?.stylesCount ? Math.max(Number(f.stylesCount || 1), Number(pv.stylesCount)) : (mt?.stylesCount ? Math.max(Number(f.stylesCount || 1), Number(mt.stylesCount)) : Number(f.stylesCount || 1)));
        const isVariable = Boolean(f.isVariable || pv?.isVariable || m1?.isVariable || mt?.isVariable);

        const weightMin = m1?.weightMin || mt?.weightMin || f.weightMin || null;
        const weightMax = m1?.weightMax || mt?.weightMax || f.weightMax || weightMin || null;
        const widthMin = m1?.widthMin || mt?.widthMin || f.widthMin || null;
        const widthMax = m1?.widthMax || mt?.widthMax || f.widthMax || widthMin || null;

        const xHeight = (m1 && typeof m1.xHeight === "number" && m1.xHeight > 0)
            ? m1.xHeight
            : (mt?.xHeight || f.xHeight || 0);
        const xHeightRatio = m1 && typeof m1.xHeightRatio === "number" ? roundNum(m1.xHeightRatio, 3) : null;
        const xHeightBasis = m1?.xHeightBasis || f.xHeightBasis || null;

        const contrast = (m1 && typeof m1.contrast === "number" && m1.contrast > 0)
            ? m1.contrast
            : (mt?.contrast || f.contrast || 0);
        const contrastRatio = m1 && typeof m1.contrastRatio === "number" ? roundNum(m1.contrastRatio, 2) : null;

        const visualWeight = (m1 && typeof m1.visualWeight === "number" && Number.isFinite(m1.visualWeight))
            ? Math.round(m1.visualWeight)
            : (typeof f.visualWeight === "number" ? Math.round(f.visualWeight) : null);

        const hasItalic = Boolean(m1 ? m1.hasItalic : (mt?.hasItalic || f.hasItalic));
        const hasBackslant = Boolean(m1 ? m1.hasBackslant : (mt?.hasBackslant || f.hasBackslant));
        const isColor = Boolean(m1 ? m1.isColor : (mt?.isColor || f.isColor));
        const capsOnly = Boolean(m1 ? m1.capsOnly : (mt?.capsOnly || f.capsOnly));
        const isBrokenOrSymbol = Boolean(m1?.isBrokenOrSymbol || f.isBrokenOrSymbol);

        const hasTashkeel = hasArabic && Boolean(m1 ? m1.hasTashkeelGlyphs : (mt?.hasTashkeel || f.hasTashkeel));
        const hasWorkingTashkeel = hasArabic && Boolean(m1?.hasWorkingTashkeel || f.hasWorkingTashkeel);
        const hasKashida = hasArabic && Boolean(m1?.hasKashida || f.hasKashida);
        const supportsPersian = hasArabic && Boolean(m1?.supportsPersian || f.supportsPersian);
        const supportsUrdu = hasArabic && Boolean(m1?.supportsUrdu || f.supportsUrdu);
        const supportsKurdish = hasArabic && Boolean(m1?.supportsKurdish || f.supportsKurdish);
        const hasArabicNumerals = hasArabic && Boolean(m1 ? m1.hasArabicNumerals : (mt?.hasArabicNumerals || f.hasArabicNumerals));
        const isBilingualBalanced = hasArabic && Boolean(m1?.isBilingualBalanced || f.isBilingualBalanced);

        const features =
            (Array.isArray(m1?.features) && m1.features.length ? m1.features : null) ||
            (Array.isArray(mt?.features) && mt.features.length ? mt.features : null) ||
            (Array.isArray(f.features) && f.features.length ? f.features : []);

        return {
            canonicalId: cid,
            family: f.family,
            slug: f.slug,
            foundry: cleanFoundry,
            foundryTier: Number(f.foundryTier || (f.verifiedFoundry ? 3 : cleanFoundry ? 2 : 0)),
            verifiedFoundry: Boolean(f.verifiedFoundry),
            ...(f.foundrySource ? { foundrySource: f.foundrySource } : {}),
            ...(f.designer ? { designer: f.designer } : {}),
            ...(f.foundryUrl ? { foundryUrl: f.foundryUrl } : {}),
            ...(f.behanceUrl ? { behanceUrl: f.behanceUrl } : {}),
            ...(f.fontsInUseCount ? { fontsInUseCount: Number(f.fontsInUseCount) } : {}),
            ...(f.fontsInUseUrl ? { fontsInUseUrl: f.fontsInUseUrl } : {}),
            scripts,
            languages,
            categories: finalCategories,
            arabicStyles: finalArabicStyles,
            ...(finalSubStyle ? { subStyle: finalSubStyle } : {}),
            stylesCount,
            isVariable,
            ...(weightMin ? { weightMin, weightMax } : {}),
            ...(widthMin ? { widthMin, widthMax } : {}),
            ...(xHeight ? { xHeight } : {}),
            ...(xHeightRatio !== null ? { xHeightRatio } : {}),
            ...(xHeightBasis ? { xHeightBasis } : {}),
            ...(contrast ? { contrast } : {}),
            ...(contrastRatio !== null ? { contrastRatio } : {}),
            ...(visualWeight !== null ? { visualWeight } : {}),
            ...(hasItalic ? { hasItalic: true } : {}),
            ...(hasBackslant ? { hasBackslant: true } : {}),
            ...(isColor ? { isColor: true } : {}),
            ...(capsOnly ? { capsOnly: true } : {}),
            ...(isBrokenOrSymbol ? { isBrokenOrSymbol: true } : {}),
            ...(hasTashkeel ? { hasTashkeel: true } : {}),
            ...(hasWorkingTashkeel ? { hasWorkingTashkeel: true } : {}),
            ...(hasKashida ? { hasKashida: true } : {}),
            ...(supportsPersian ? { supportsPersian: true } : {}),
            ...(supportsUrdu ? { supportsUrdu: true } : {}),
            ...(supportsKurdish ? { supportsKurdish: true } : {}),
            ...(hasArabicNumerals ? { hasArabicNumerals: true } : {}),
            ...(isBilingualBalanced ? { isBilingualBalanced: true } : {}),
            ...(features.length ? { features } : {}),
            ...(finalTags.length ? { tags: finalTags } : {}),
            popularity: f.popularity,
            thumbHash: resolvedThumbHash,
            posterUrlFallback: !resolvedThumbHash && f.posterCandidates?.[0]
                ? f.posterCandidates[0]
                : !resolvedThumbHash
                ? f.posterUrlFallback || null
                : null,
            previewWoff2: regPreview || f.previewWoff2 || "",
            ...(weightManifest ? { weightManifest } : {}),
            mirrors: f.mirrors,
            ...(Array.isArray(f.posterUrls) && f.posterUrls.length ? { posterUrls: f.posterUrls } : {}),
        };
    });

    const foundryDb = buildFoundryDbPayload(cleanFonts, verifiedIndex);

    const catalogInfo = writeJsonGzAtomic(path.join(snapshotDir, "catalog_master.json.gz"), {
        version: 1,
        generatedAt: new Date().toISOString(),
        totalFonts: cleanFonts.length,
        fonts: cleanFonts,
    });

    const popInfo = writeJsonGzAtomic(
        path.join(snapshotDir, "popularity_and_packs.json.gz"),
        popularityAndPacks
    );

    const foundryInfo = writeJsonGzAtomic(
        path.join(snapshotDir, "foundry_db.json.gz"),
        foundryDb
    );

    builderState.updatedAt = new Date().toISOString();
    writeFileAtomic(path.join(snapshotDir, "builder_state.json"), JSON.stringify(builderState));

    // Write manifest.json strictly LAST (atomic publish gate)
    let fallbackManifest = prevManifest;
    if (!fallbackManifest) {
        try {
            const mp = path.join(snapshotDir, "manifest.json");
            if (fs.existsSync(mp)) fallbackManifest = JSON.parse(fs.readFileSync(mp, "utf8"));
        } catch {}
    }

    const thumbsCount = fs.existsSync(path.join(snapshotDir, "thumbs"))
        ? fs.readdirSync(path.join(snapshotDir, "thumbs")).filter((n) => n.endsWith(".webp")).length
        : 0;
    const woff2PreviewsCount = fs.existsSync(path.join(snapshotDir, "previews"))
        ? fs.readdirSync(path.join(snapshotDir, "previews")).filter((n) => n.endsWith(".woff2")).length
        : 0;

    const embBinPath = path.join(snapshotDir, "font_embeddings.bin");
    const embIdsPath = path.join(snapshotDir, "font_embeddings_ids.json.gz");
    const hasEmbeddings = fs.existsSync(embBinPath) && fs.existsSync(embIdsPath);
    let embeddingsCount = Number(fallbackManifest?.counts?.embeddings || 0);
    const checksums = {};
    if (hasEmbeddings) {
        const embBinBuf = fs.readFileSync(embBinPath);
        const embIdsBuf = fs.readFileSync(embIdsPath);
        checksums["font_embeddings.bin"] = crypto.createHash("sha256").update(embBinBuf).digest("hex");
        checksums["font_embeddings_ids.json.gz"] = crypto.createHash("sha256").update(embIdsBuf).digest("hex");
        try {
            const embMeta = JSON.parse(zlib.gunzipSync(embIdsBuf).toString("utf8"));
            if (typeof embMeta?.count === "number") embeddingsCount = embMeta.count;
        } catch {}
    }
    checksums["catalog_master.json.gz"] = catalogInfo.sha256;

    const manifest = {
        schemaVersion: 1,
        snapshotId: new Date().toISOString().replace(/[:.]/g, "-"),
        generatedAt: new Date().toISOString(),
        counts: {
            canonicalFonts: cleanFonts.length,
            arabicFonts: cleanFonts.filter((f) => (f.scripts || []).includes("Arabic")).length,
            foundries: foundryDb.totalFoundries,
            packs: (popularityAndPacks.packs || []).length,
            webpThumbs: thumbsCount || Number(fallbackManifest?.counts?.webpThumbs || 0),
            woff2Previews: woff2PreviewsCount || Number(fallbackManifest?.counts?.woff2Previews || 0),
            ...(hasEmbeddings && embeddingsCount ? { embeddings: embeddingsCount } : {}),
        },
        statsBySource,
        thumbStats,
        files: {
            catalogMaster: {
                ...catalogInfo,
                path: "catalog_master.json.gz",
            },
            popularityAndPacks: popInfo,
            foundryDb: foundryInfo,
            ...(hasEmbeddings
                ? {
                      embeddingsBin: "font_embeddings.bin",
                      embeddingsIds: "font_embeddings_ids.json.gz",
                  }
                : {}),
        },
        ...(hasEmbeddings ? { checksums } : {}),
    };

    writeFileAtomic(path.join(snapshotDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    return manifest;
}

function rebuildFromExistingSnapshots(snapshotDir) {
    const catPath = path.join(snapshotDir, "catalog_master.json.gz");
    const popPath = path.join(snapshotDir, "popularity_and_packs.json.gz");
    const manPath = path.join(snapshotDir, "manifest.json");
    if (!fs.existsSync(catPath)) {
        throw new Error(`Missing ${catPath}`);
    }
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(catPath)).toString("utf8"));
    const pop = fs.existsSync(popPath)
        ? JSON.parse(zlib.gunzipSync(fs.readFileSync(popPath)).toString("utf8"))
        : { shelves: {}, packs: [] };
    let prevManifest = {};
    try {
        if (fs.existsSync(manPath)) prevManifest = JSON.parse(fs.readFileSync(manPath, "utf8"));
    } catch {}
    const builderState = loadBuilderState(snapshotDir);
    return writeSnapshotArtifacts({
        snapshotDir,
        canonicalFonts: cat.fonts || [],
        popularityAndPacks: pop,
        builderState,
        statsBySource: prevManifest.statsBySource || {},
        thumbStats: prevManifest.thumbStats || {},
        prevManifest,
    });
}

if (require.main === module && process.argv.includes("--rebuild-existing")) {
    const dirArg = process.argv.find((a) => a.startsWith("--snapshot-dir="));
    const snapshotDir = dirArg
        ? path.resolve(dirArg.slice("--snapshot-dir=".length))
        : path.resolve(__dirname, "..", "..", "vault_snapshots");
    const t0 = Date.now();
    const manifest = rebuildFromExistingSnapshots(snapshotDir);
    console.log(`[snapshotWriter] Rebuild complete in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
    console.log(JSON.stringify(manifest, null, 2));
}

module.exports = {
    loadBuilderState,
    writeSnapshotArtifacts,
    rebuildFromExistingSnapshots,
    normalizeCategories,
    normalizeArabicStyles,
};
