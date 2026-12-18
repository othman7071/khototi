const fs = require("fs");
const path = require("path");
const { ensureDir, writeFileAtomic, writeJsonGzAtomic } = require("./utils");
const { buildFoundryDbPayload } = require("./foundryResolver");

function loadBuilderState(snapshotDir) {
    const file = path.join(snapshotDir, "builder_state.json");
    if (!fs.existsSync(file)) {
        return { version: 1, updatedAt: null, posters: {}, pHashToFile: {} };
    }
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return { version: 1, updatedAt: null, posters: {}, pHashToFile: {} };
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

    // Strip internal temporary fields and link any pre-downloaded archives in vault_snapshots/archives/
    const archivesDir = path.join(snapshotDir, "archives");
    let localArchiveCount = 0;
    const cleanFonts = canonicalFonts.map((f) => {
        let localArchive = null;
        const zipCand = path.join(archivesDir, `${f.canonicalId}.zip`);
        const rarCand = path.join(archivesDir, `${f.canonicalId}.rar`);
        if (fs.existsSync(zipCand)) {
            localArchive = `archives/${f.canonicalId}.zip`;
            localArchiveCount++;
        } else if (fs.existsSync(rarCand)) {
            localArchive = `archives/${f.canonicalId}.rar`;
            localArchiveCount++;
        }
        return {
            canonicalId: f.canonicalId,
            family: f.family,
            slug: f.slug,
            foundry: f.foundry || "",
            scripts: f.scripts,
            languages: f.languages,
            categories: f.categories,
            arabicStyles: f.arabicStyles,
            stylesCount: f.stylesCount,
            isVariable: f.isVariable,
            popularity: f.popularity,
            thumbHash: f.thumbHash || null,
            posterUrlFallback: !f.thumbHash && f.posterCandidates?.[0] ? f.posterCandidates[0] : null,
            localArchive,
            previewWoff2: f.previewWoff2 || "",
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
            localArchives: localArchiveCount,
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
