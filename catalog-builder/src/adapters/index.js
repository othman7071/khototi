const { collectOpenCatalogs } = require("./adapter_open_catalogs");
const { collectLocalCaches } = require("./adapter_local_exp");
const { collectExternalTier2 } = require("./adapter_external_tier2");

async function runAllAdapters({
    builderDir,
    skipOpenFetch = false,
    includeLocalVault = false,
    probeExternal = false,
} = {}) {
    const allEntries = [];
    const statsBySource = {};
    let signals = { googleSignals: new Map(), fontshareSignals: new Map() };

    const [openRes, localRes, tier2Res] = await Promise.all([
        skipOpenFetch ? Promise.resolve(null) : collectOpenCatalogs(),
        Promise.resolve(collectLocalCaches({ builderDir, includeLocalVault })),
        collectExternalTier2({ builderDir, probeExternal }),
    ]);

    if (openRes) {
        allEntries.push(...openRes.rawEntries);
        signals = openRes.signals;
        Object.assign(statsBySource, openRes.counts);
    }

    allEntries.push(...localRes.rawEntries);
    Object.assign(statsBySource, localRes.counts);

    allEntries.push(...tier2Res.rawEntries);
    statsBySource.tier2_manifest = tier2Res.counts.manifest_entries;
    if (probeExternal) {
        statsBySource.tier2_probed = tier2Res.counts.public_probed;
        statsBySource.tier2_gated_skipped = tier2Res.counts.skipped_gated;
    }

    return {
        rawEntries: allEntries,
        signals,
        statsBySource,
    };
}

module.exports = { runAllAdapters };
