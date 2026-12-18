#!/usr/bin/env node
const path = require("path");
const { runAllAdapters } = require("./adapters");
const { deduplicateToCanonical } = require("./dedup");
const { buildPopularityAndPacks } = require("./popularity");
const { processThumbnails } = require("./thumbnails");
const { loadBuilderState, writeSnapshotArtifacts } = require("./snapshotWriter");

function parseArgs(argv) {
    const args = {
        skipOpenFetch: argv.includes("--skip-open"),
        skipThumbs: argv.includes("--skip-thumbs"),
        includeLocalVault: argv.includes("--include-vault"),
        probeExternal: argv.includes("--probe-external"),
        thumbsLimit: 0,
        snapshotDir: path.resolve(__dirname, "..", "..", "vault_snapshots"),
    };
    for (const a of argv) {
        if (a.startsWith("--thumbs-limit=")) {
            args.thumbsLimit = Math.max(0, Number(a.split("=")[1] || 0));
        } else if (a.startsWith("--out=")) {
            args.snapshotDir = path.resolve(a.split("=")[1]);
        }
    }
    return args;
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const builderDir = path.resolve(__dirname, "..");
    const t0 = Date.now();

    console.log("[catalog-builder] 1/5 Collecting sources...");
    const { rawEntries, signals, statsBySource } = await runAllAdapters({
        builderDir,
        skipOpenFetch: opts.skipOpenFetch,
        includeLocalVault: opts.includeLocalVault,
        probeExternal: opts.probeExternal,
    });
    console.log(`[catalog-builder]     Raw entries collected: ${rawEntries.length.toLocaleString()}`, statsBySource);

    console.log("[catalog-builder] 2/5 Deduplicating into canonical records + mirrors[]...");
    const canonicalFonts = deduplicateToCanonical(rawEntries);
    console.log(
        `[catalog-builder]     Canonical unique fonts: ${canonicalFonts.length.toLocaleString()} (merged ${(
            rawEntries.length - canonicalFonts.length
        ).toLocaleString()} cross-source duplicates)`
    );

    console.log("[catalog-builder] 3/5 Scoring popularity & resolving packs...");
    const popularityAndPacks = buildPopularityAndPacks({
        canonicalFonts,
        signals,
        builderDir,
    });
    console.log(`[catalog-builder]     Packs generated: ${popularityAndPacks.packs.length}`);

    console.log("[catalog-builder] 4/5 Processing WebP thumbnails + perceptual dedup...");
    const builderState = loadBuilderState(opts.snapshotDir);
    const thumbStats = await processThumbnails({
        canonicalFonts,
        thumbsDir: path.join(opts.snapshotDir, "thumbs"),
        builderState,
        thumbsLimit: opts.thumbsLimit,
        skipDownload: opts.skipThumbs,
    });
    console.log("[catalog-builder]     Thumbnail stats:", thumbStats);

    console.log("[catalog-builder] 5/5 Writing compressed snapshot artifacts + manifest.json...");
    const manifest = writeSnapshotArtifacts({
        snapshotDir: opts.snapshotDir,
        canonicalFonts,
        popularityAndPacks,
        builderState,
        statsBySource,
        thumbStats,
    });

    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[catalog-builder] DONE in ${elapsed}s -> ${opts.snapshotDir}`);
    console.log(JSON.stringify(manifest, null, 2));
}

main().catch((err) => {
    console.error("[catalog-builder] FATAL:", err);
    process.exit(1);
});
