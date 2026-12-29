const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const { isGarbageFoundry } = require("./verified_foundries");

const SNAPSHOTS_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");

function sha256File(filePath) {
    const hash = crypto.createHash("sha256");
    hash.update(fs.readFileSync(filePath));
    return hash.digest("hex");
}

function main() {
    const manifestPath = path.join(SNAPSHOTS_DIR, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
        console.error("[verify] MISSING manifest.json");
        process.exit(1);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

    const filesToCheck = [
        ["catalogMaster", "catalog_master.json.gz"],
        ["popularityAndPacks", "popularity_and_packs.json.gz"],
        ["foundryDb", "foundry_db.json.gz"],
    ];
    if (manifest.files?.pairingsGraph) {
        filesToCheck.push(["pairingsGraph", "pairings_graph.json.gz"]);
    }

    for (const [key, fname] of filesToCheck) {
        const full = path.join(SNAPSHOTS_DIR, fname);
        if (!fs.existsSync(full)) {
            console.error(`[verify] MISSING ${fname}`);
            process.exit(1);
        }
        const actualSha = sha256File(full);
        const expectedSha = manifest.files?.[key]?.sha256;
        if (expectedSha && actualSha !== expectedSha) {
            console.error(`[verify] SHA-256 mismatch on ${fname}: expected=${expectedSha} actual=${actualSha}`);
            process.exit(1);
        }
    }

    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOTS_DIR, "catalog_master.json.gz"))));
    const fonts = cat.fonts || [];
    const seenIds = new Set();
    let dupes = 0;
    let tier3 = 0,
        tier2 = 0,
        tier1 = 0,
        unattrib = 0,
        garbageFoundries = 0,
        withPreview = 0,
        withThumb = 0,
        behanceLinks = 0,
        fiuHits = 0,
        withXHeight = 0,
        withFeatures = 0,
        withTags = 0,
        capsOnlyCount = 0,
        isColorCount = 0;

    for (const f of fonts) {
        if (seenIds.has(f.canonicalId)) dupes++;
        seenIds.add(f.canonicalId);
        if (f.foundry && isGarbageFoundry(f.foundry)) garbageFoundries++;
        if (f.foundryTier >= 3) tier3++;
        else if (f.foundryTier === 2) tier2++;
        else if (f.foundryTier === 1) tier1++;
        else unattrib++;
        if (f.previewWoff2) withPreview++;
        if (f.thumbHash) withThumb++;
        if (f.behanceUrl) behanceLinks++;
        if (f.fontsInUseUrl) fiuHits++;
        if (f.xHeight) withXHeight++;
        if (Array.isArray(f.features) && f.features.length) withFeatures++;
        if (Array.isArray(f.tags) && f.tags.length) withTags++;
        if (f.capsOnly) capsOnlyCount++;
        if (f.isColor) isColorCount++;
    }

    const fdb = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOTS_DIR, "foundry_db.json.gz"))));
    const fdbGarbage = (fdb.foundries || []).filter((x) => isGarbageFoundry(x.name)).length;

    const webpCount = fs.existsSync(path.join(SNAPSHOTS_DIR, "thumbs"))
        ? fs.readdirSync(path.join(SNAPSHOTS_DIR, "thumbs")).filter((n) => n.endsWith(".webp")).length
        : 0;
    const woff2Count = fs.existsSync(path.join(SNAPSHOTS_DIR, "previews"))
        ? fs.readdirSync(path.join(SNAPSHOTS_DIR, "previews")).filter((n) => n.endsWith(".woff2")).length
        : 0;

    const report = {
        schemaVersion: manifest.schemaVersion,
        snapshotId: manifest.snapshotId,
        checksumsOk: true,
        canonicalFonts: fonts.length,
        duplicateIds: dupes,
        garbageFoundriesInCatalog: garbageFoundries,
        garbageFoundriesInDb: fdbGarbage,
        totalFoundries: fdb.totalFoundries,
        verifiedFoundriesInDb: (fdb.foundries || []).filter((x) => x.verifiedFoundry).length,
        fontTierCounts: { tier3, tier2, tier1, unattrib },
        withPreview,
        withThumb,
        behanceLinks,
        fiuHits,
        filterMetrics: { withXHeight, withFeatures, withTags, capsOnlyCount, isColorCount },
        filesOnDisk: { webpCount, woff2Count },
    };

    console.log("[verify] SNAPSHOT INTEGRITY REPORT:", JSON.stringify(report, null, 2));
    if (dupes > 0 || garbageFoundries > 0 || fdbGarbage > 0) {
        process.exit(1);
    }
}

main();
