const fs = require("fs");
const path = require("path");
const { ensureDir, writeFileAtomic, writeJsonGzAtomic } = require("./utils");
const { buildFoundryDbPayload, mergeFoundryEnrichment } = require("./foundryResolver");
const { isGarbageFoundry } = require("./verified_foundries");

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

    let metricsMap = null;
    try {
        const mp = path.join(snapshotDir, "font_metrics_enriched.json");
        if (fs.existsSync(mp)) metricsMap = JSON.parse(fs.readFileSync(mp, "utf8"));
    } catch {}

    // Strip internal temporary fields and attach extracted 3-weight WOFF2 previews + weightManifest[] + filter metrics
    const cleanFonts = canonicalFonts.map((f) => {
        const pv = previewState[f.canonicalId];
        const mt = metricsMap?.[f.canonicalId] || null;
        const scripts = Array.isArray(f.scripts) ? [...f.scripts] : ["Latin"];
        const languages = Array.isArray(f.languages) ? [...f.languages] : [...scripts];
        if (pv?.supportsArabic) {
            if (!scripts.includes("Arabic")) scripts.push("Arabic");
            if (!languages.includes("Arabic")) languages.push("Arabic");
        }
        const weightManifest = Array.isArray(pv?.weightManifest) ? pv.weightManifest : null;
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

        return {
            canonicalId: f.canonicalId,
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
            categories: f.categories,
            arabicStyles: f.arabicStyles,
            stylesCount: pv?.stylesCount ? Math.max(f.stylesCount, pv.stylesCount) : (mt?.stylesCount ? Math.max(f.stylesCount, mt.stylesCount) : f.stylesCount),
            isVariable: Boolean(f.isVariable || pv?.isVariable || mt?.isVariable),
            ...(mt?.weightMin ? { weightMin: mt.weightMin, weightMax: mt.weightMax } : {}),
            ...(mt?.widthMin ? { widthMin: mt.widthMin, widthMax: mt.widthMax } : {}),
            ...(mt?.xHeight ? { xHeight: mt.xHeight } : {}),
            ...(mt?.contrast ? { contrast: mt.contrast } : {}),
            ...(mt?.hasItalic ? { hasItalic: true } : {}),
            ...(mt?.hasBackslant ? { hasBackslant: true } : {}),
            ...(mt?.isColor ? { isColor: true } : {}),
            ...(mt?.capsOnly ? { capsOnly: true } : {}),
            ...(mt?.hasTashkeel ? { hasTashkeel: true } : {}),
            ...(mt?.hasArabicNumerals ? { hasArabicNumerals: true } : {}),
            ...(Array.isArray(mt?.features) && mt.features.length ? { features: mt.features } : {}),
            ...(Array.isArray(mt?.tags) && mt.tags.length ? { tags: mt.tags } : {}),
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
    const thumbsCount = fs.existsSync(path.join(snapshotDir, "thumbs"))
        ? fs.readdirSync(path.join(snapshotDir, "thumbs")).filter((n) => n.endsWith(".webp")).length
        : 0;
    const woff2PreviewsCount = fs.existsSync(path.join(snapshotDir, "previews"))
        ? fs.readdirSync(path.join(snapshotDir, "previews")).filter((n) => n.endsWith(".woff2")).length
        : 0;

    const manifest = {
        schemaVersion: 1,
        snapshotId: new Date().toISOString().replace(/[:.]/g, "-"),
        generatedAt: new Date().toISOString(),
        counts: {
            canonicalFonts: cleanFonts.length,
            arabicFonts: cleanFonts.filter((f) => (f.scripts || []).includes("Arabic")).length,
            foundries: foundryDb.totalFoundries,
            packs: (popularityAndPacks.packs || []).length,
            webpThumbs: thumbsCount,
            woff2Previews: woff2PreviewsCount,
        },
        statsBySource,
        thumbStats,
        files: {
            catalogMaster: catalogInfo,
            popularityAndPacks: popInfo,
            foundryDb: foundryInfo,
        },
    };

    writeFileAtomic(path.join(snapshotDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    return manifest;
}

module.exports = { loadBuilderState, writeSnapshotArtifacts };
