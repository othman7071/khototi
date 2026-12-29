"use strict";

/**
 * Phase R1 — Bulk Signal Collectors Orchestrator
 *
 * Runs all 4 independent signal collectors and caches outputs under:
 *   vault_snapshots/ranking_signals/{web_usage,design_lists,cultural_noise,arabic_signals}.json
 *
 * Usage:
 *   node catalog-builder/src/ranking/collect_all_signals.js [--only=<name>] [--force] [--max-age-hours=24]
 *
 * Collector names:
 *   web_usage | design_lists | cultural_noise | arabic_signals
 */

const { collectWebUsage } = require("./collectors/collect_web_usage");
const { collectDesignLists } = require("./collectors/collect_design_lists");
const { collectCulturalNoise } = require("./collectors/collect_cultural_noise");
const { collectArabicSignals } = require("./collectors/collect_arabic_signals");
const { collectInstagramEditorial } = require("./collect_instagram_editorial");

const COLLECTORS = [
    { name: "web_usage", run: collectWebUsage },
    { name: "design_lists", run: collectDesignLists },
    { name: "cultural_noise", run: collectCulturalNoise },
    { name: "arabic_signals", run: collectArabicSignals },
    { name: "editorial_social", run: collectInstagramEditorial },
];

function parseArgs(argv) {
    const force = argv.includes("--force");
    const onlyArg = argv.find((a) => a.startsWith("--only="));
    const only = onlyArg
        ? onlyArg
              .slice("--only=".length)
              .split(",")
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean)
        : null;
    const maxAgeArg = argv.find((a) => a.startsWith("--max-age-hours="));
    const cacheMaxAgeHours = maxAgeArg ? Number(maxAgeArg.slice("--max-age-hours=".length)) : 24;
    return {
        force,
        only,
        cacheMaxAgeHours: Number.isFinite(cacheMaxAgeHours) && cacheMaxAgeHours >= 0 ? cacheMaxAgeHours : 24,
    };
}

async function collectAllSignals({ force = false, only = null, cacheMaxAgeHours = 24 } = {}) {
    const selected = only && only.length > 0
        ? COLLECTORS.filter((c) => only.includes(c.name))
        : COLLECTORS;

    if (selected.length === 0) {
        throw new Error(`No matching collectors for --only=${only?.join(",")}. Valid: ${COLLECTORS.map((c) => c.name).join(", ")}`);
    }

    const t0 = Date.now();
    const results = [];

    for (const collector of selected) {
        const ct0 = Date.now();
        try {
            const payload = await collector.run({ force, cacheMaxAgeHours });
            const elapsedSec = ((Date.now() - ct0) / 1000).toFixed(2);
            results.push({
                name: collector.name,
                status: payload?.status || "unknown",
                entries: Array.isArray(payload?.entries) ? payload.entries.length : 0,
                requests: Number(payload?.requestCount || 0),
                http429: Number(payload?.http429Count || 0),
                elapsedSec: Number(elapsedSec),
                fetchedAt: payload?.fetchedAt || "",
                error: null,
            });
        } catch (err) {
            const elapsedSec = ((Date.now() - ct0) / 1000).toFixed(2);
            results.push({
                name: collector.name,
                status: "error",
                entries: 0,
                requests: 0,
                http429: 0,
                elapsedSec: Number(elapsedSec),
                fetchedAt: "",
                error: err?.message || String(err),
            });
        }
    }

    const totalElapsedSec = ((Date.now() - t0) / 1000).toFixed(2);
    const total429 = results.reduce((sum, r) => sum + r.http429, 0);
    const totalEntries = results.reduce((sum, r) => sum + r.entries, 0);
    const totalRequests = results.reduce((sum, r) => sum + r.requests, 0);
    const failed = results.filter((r) => r.status === "error");

    return {
        results,
        totalElapsedSec: Number(totalElapsedSec),
        total429,
        totalEntries,
        totalRequests,
        ok: failed.length === 0,
    };
}

if (require.main === module) {
    const args = parseArgs(process.argv.slice(2));
    collectAllSignals(args)
        .then((summary) => {
            console.log("\n=== R1 Signal Collection Summary ===");
            console.table(
                summary.results.map((r) => ({
                    collector: r.name,
                    status: r.status,
                    entries: r.entries,
                    requests: r.requests,
                    http429: r.http429,
                    elapsedSec: r.elapsedSec,
                    ...(r.error ? { error: r.error } : {}),
                }))
            );
            console.log(
                `Total: ${summary.totalEntries} entries | ${summary.totalRequests} requests | ${summary.total429} HTTP 429s | ${summary.totalElapsedSec}s`
            );
            if (!summary.ok || summary.total429 > 0) {
                process.exitCode = summary.ok ? 2 : 1;
            }
        })
        .catch((err) => {
            console.error("[collect_all_signals] Fatal:", err?.message || err);
            process.exit(1);
        });
}

module.exports = { collectAllSignals, COLLECTORS };
