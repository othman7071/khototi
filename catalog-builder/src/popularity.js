const fs = require("fs");
const path = require("path");
const { slugifyFamilyKey } = require("./utils");

const FILE_ONLY_MIRROR_SOURCES = new Set([
    "fontshub",
    "fondfont",
    "vault_archive",
    "dafontfile",
    "psdly",
    "vk_topic",
    "softarchive",
    "gfxhub",
    "gfxtra",
    "photoshablon",
    "freepsdvn",
    "photoshopvip",
    "desirefx",
]);

function computeCompositePopularity(canonicalFonts = [], signals = {}) {
    const googleSignals = signals.googleSignals instanceof Map ? signals.googleSignals : new Map();
    const fontshareSignals = signals.fontshareSignals instanceof Map ? signals.fontshareSignals : new Map();

    for (const f of canonicalFonts) {
        const gf = googleSignals.get(f.slug) || googleSignals.get(f.canonicalId);
        const fsSig = fontshareSignals.get(f.slug) || fontshareSignals.get(f.canonicalId);

        // 1. Open web usage & trending signal (0..55) — Google Fonts + Fontshare only
        let webUsageScore = 0;
        let trendingBoost = 0;
        if (gf) {
            const popNorm = Math.max(0, 1 - (gf.popularityRank - 1) / Math.max(1, gf.totalFamilies));
            const trendNorm = Math.max(0, 1 - (gf.trendingRank - 1) / Math.max(1, gf.totalFamilies));
            webUsageScore = Math.max(webUsageScore, popNorm * 55);
            trendingBoost = Math.max(trendingBoost, trendNorm * 50);
        }
        if (fsSig) {
            const fsScore =
                (fsSig.isTop ? 38 : 0) +
                (fsSig.isHot ? 14 : 0) +
                Math.min(18, Math.log10(Math.max(10, fsSig.views || 10)) * 3.5);
            webUsageScore = Math.max(webUsageScore, Math.min(55, fsScore));
            if (fsSig.isHot || fsSig.isNew) {
                trendingBoost = Math.max(trendingBoost, fsSig.isHot ? 44 : 30);
            }
        }

        // 2. Non-file-host editorial/open-catalog presence (0..20)
        // Strictly excludes file-only sources (FontsHub, FondFont, Vault) from popularity scoring.
        const popularityEligibleMirrors = (f.mirrors || []).filter((m) => !FILE_ONLY_MIRROR_SOURCES.has(m.source));
        const mirrorScore = popularityEligibleMirrors.length > 0
            ? Math.min(20, (popularityEligibleMirrors.length - 1) * 6 + 8)
            : 0;

        // 3. Family completeness & capabilities (0..18)
        const completenessScore =
            popularityEligibleMirrors.length > 0 || gf || fsSig
                ? Math.min(10, Math.log2(Math.max(1, f.stylesCount || 1)) * 2.5) +
                  (f.isVariable ? 5 : 0) +
                  (f.previewWoff2 ? 3 : 0)
                : 0;

        // 4. Verified foundry metadata (0..7)
        const metaScore = (gf || fsSig || popularityEligibleMirrors.length > 0) && f.foundry ? 7 : 0;

        const rawScore = Math.round(Math.min(100, webUsageScore + mirrorScore + completenessScore + metaScore));

        const badges = [];
        if (rawScore >= 75) badges.push("Popular");
        if (trendingBoost >= 32) badges.push("Trending");
        if (f.isVariable && rawScore > 0) badges.push("Variable");

        f.popularity = {
            score: rawScore,
            trendingScore: Math.round(trendingBoost),
            rankOverall: 0,
            rankArabic: null,
            badges,
        };
    }

    // Assign Overall Ranks
    const sortedOverall = [...canonicalFonts].sort((a, b) => {
        if (b.popularity.score !== a.popularity.score) return b.popularity.score - a.popularity.score;
        return (b.mirrors?.length || 0) - (a.mirrors?.length || 0);
    });
    sortedOverall.forEach((f, idx) => {
        f.popularity.rankOverall = idx + 1;
    });

    // Assign Arabic Ranks
    const arabicOnly = sortedOverall.filter((f) => (f.scripts || []).includes("Arabic"));
    arabicOnly.forEach((f, idx) => {
        f.popularity.rankArabic = idx + 1;
        if (idx < 25 && !f.popularity.badges.includes("Top Arabic")) {
            f.popularity.badges.push("Top Arabic");
        }
    });

    return { sortedOverall, arabicOnly };
}

function buildPopularityAndPacks({ canonicalFonts, signals, builderDir }) {
    const { sortedOverall, arabicOnly } = computeCompositePopularity(canonicalFonts, signals);

    const byKey = new Map();
    for (const f of canonicalFonts) {
        byKey.set(f.canonicalId, f);
        byKey.set(f.slug, f);
        byKey.set(slugifyFamilyKey(f.family), f);
    }

    // Build horizontal shelf ID lists for the Discover page
    const pickIds = (arr, limit = 30) => arr.slice(0, limit).map((f) => f.canonicalId);

    const shelves = {
        popularOverall: pickIds(sortedOverall, 36),
        trendingArabic: pickIds(
            [...arabicOnly].sort((a, b) => b.popularity.trendingScore - a.popularity.trendingScore || b.popularity.score - a.popularity.score),
            36
        ),
        popularArabic: pickIds(arabicOnly, 36),
        trendingGlobal: pickIds(
            [...canonicalFonts].sort((a, b) => b.popularity.trendingScore - a.popularity.trendingScore || b.popularity.score - a.popularity.score),
            36
        ),
        displayHeadlines: pickIds(
            sortedOverall.filter((f) => (f.categories || []).some((c) => /display/i.test(c))),
            36
        ),
        sansSerif: pickIds(
            sortedOverall.filter((f) => (f.categories || []).some((c) => /sans/i.test(c))),
            36
        ),
        serifEditorial: pickIds(
            sortedOverall.filter((f) => (f.categories || []).some((c) => /serif/i.test(c) && !/sans/i.test(c))),
            36
        ),
        variableFonts: pickIds(sortedOverall.filter((f) => f.isVariable), 36),
    };

    // Load Curated Packs from packs_curated.json
    const curatedPath = path.join(builderDir, "packs_curated.json");
    const resolvedPacks = [];
    if (fs.existsSync(curatedPath)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(curatedPath, "utf8"));
            for (const pack of parsed?.packs || []) {
                const matchedIds = [];
                const seen = new Set();
                for (const seed of pack.seedSlugs || []) {
                    const hit = byKey.get(seed) || byKey.get(slugifyFamilyKey(seed));
                    if (hit && !seen.has(hit.canonicalId)) {
                        seen.add(hit.canonicalId);
                        matchedIds.push(hit.canonicalId);
                    }
                }
                // Optional backfill with top fonts of matching script up to targetCount
                const target = Number(pack.targetCount || 14);
                const pool = pack.script === "arabic" ? arabicOnly : sortedOverall.filter((f) => !(f.scripts || []).includes("Arabic"));
                for (const candidate of pool) {
                    if (matchedIds.length >= target) break;
                    if (!seen.has(candidate.canonicalId)) {
                        seen.add(candidate.canonicalId);
                        matchedIds.push(candidate.canonicalId);
                    }
                }

                if (matchedIds.length > 0) {
                    resolvedPacks.push({
                        id: pack.id,
                        name: pack.name,
                        tag: pack.tag || "Curated Pack",
                        script: pack.script || "all",
                        description: pack.description || "",
                        previewSample: pack.previewSample || "",
                        fontCount: matchedIds.length,
                        fontIds: matchedIds,
                    });
                }
            }
        } catch {}
    }

    // Add Auto-Generated Smart Packs
    const smartPacks = [
        {
            id: "smart-top-25-trending-arabic",
            name: "Top 25 Trending Arabic",
            tag: "Smart Pack",
            script: "arabic",
            description: "Automatically ranked Arabic typefaces with the highest recent momentum across Google Fonts & catalogs.",
            previewSample: "أبرز الخطوط العربية الرائجة",
            fontIds: shelves.trendingArabic.slice(0, 25),
        },
        {
            id: "smart-top-25-popular-global",
            name: "Top 25 Popular Worldwide",
            tag: "Smart Pack",
            script: "all",
            description: "Most widely adopted open & commercial-grade families ranked across global web & branding sources.",
            previewSample: "Global Typography Benchmarks",
            fontIds: shelves.popularOverall.slice(0, 25),
        },
        {
            id: "smart-variable-power-kit",
            name: "Variable Font Power Kit",
            tag: "Smart Pack",
            script: "all",
            description: "Highest-scoring variable font families with continuous weight, width, and optical axes.",
            previewSample: "Weight × Width × Optical",
            fontIds: shelves.variableFonts.slice(0, 25),
        },
    ];

    for (const sp of smartPacks) {
        if (sp.fontIds.length > 0) {
            resolvedPacks.push({
                ...sp,
                fontCount: sp.fontIds.length,
            });
        }
    }

    return {
        version: 1,
        generatedAt: new Date().toISOString(),
        shelves,
        packs: resolvedPacks,
    };
}

module.exports = { computeCompositePopularity, buildPopularityAndPacks };
