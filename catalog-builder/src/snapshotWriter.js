const fs = require("fs");
const path = require("path");
const { ensureDir, writeFileAtomic, writeJsonGzAtomic } = require("./utils");
const { buildFoundryDbPayload } = require("./foundryResolver");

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

    // Strip internal temporary fields and attach extracted 3-weight WOFF2 previews + weightManifest[]
    const cleanFonts = canonicalFonts.map((f) => {
        const pv = previewState[f.canonicalId];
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

        return {
            canonicalId: f.canonicalId,
            family: f.family,
            slug: f.slug,
            foundry: f.foundry || "",
            scripts,
            languages,
            categories: f.categories,
            arabicStyles: f.arabicStyles,
            stylesCount: pv?.stylesCount ? Math.max(f.stylesCount, pv.stylesCount) : f.stylesCount,
            isVariable: Boolean(f.isVariable || pv?.isVariable),
            popularity: f.popularity,
            thumbHash: f.thumbHash || null,
            posterUrlFallback: !f.thumbHash && f.posterCandidates?.[0] ? f.posterCandidates[0] : null,
            previewWoff2: regPreview || f.previewWoff2 || "",
            ...(weightManifest ? { weightManifest } : {}),
            mirrors: f.mirrors,
        };
    });

    const foundryDb = buildFoundryDbPayload(cleanFonts);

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
