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
    const fontsInUseSignals = signals.fontsInUseSignals instanceof Map ? signals.fontsInUseSignals : new Map();
    const myfontsSignals = signals.myfontsSignals instanceof Map ? signals.myfontsSignals : new Map();
    const arabicBoost = signals.arabicBoost !== false;

    for (const f of canonicalFonts) {
        const slugKey = slugifyFamilyKey(f.family);
        const gf = googleSignals.get(f.slug) || googleSignals.get(f.canonicalId);
        const fsSig = fontshareSignals.get(f.slug) || fontshareSignals.get(f.canonicalId) || fontshareSignals.get(slugKey);
        const fiuSig = fontsInUseSignals.get(f.slug) || fontsInUseSignals.get(f.canonicalId) || fontsInUseSignals.get(slugKey);
        const mfSig = myfontsSignals.get(f.slug) || myfontsSignals.get(f.canonicalId) || myfontsSignals.get(slugKey);

        // 1. Live web & editorial usage + trending signal (0..55)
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
                (fsSig.isTop ? 38 : 18) +
                (fsSig.isHot ? 14 : 0) +
                Math.min(18, Math.log10(Math.max(10, fsSig.views || 10)) * 3.5);
            webUsageScore = Math.max(webUsageScore, Math.min(55, fsScore));
            if (fsSig.isHot || fsSig.isNew) {
                trendingBoost = Math.max(trendingBoost, fsSig.isHot ? 46 : 34);
            }
        }
        const fiuUses = Number(fiuSig?.usesCount || f.fontsInUseCount || 0);
        if (fiuSig?.isHomeFeatured || fiuUses > 0) {
            const fiuScore = (fiuSig?.isHomeFeatured ? 32 : 16) + Math.min(23, Math.log10(Math.max(1, fiuUses) + 1) * 14);
            webUsageScore = Math.max(webUsageScore, Math.min(55, fiuScore));
            if (fiuSig?.isHomeFeatured) {
                trendingBoost = Math.max(trendingBoost, 40);
            }
        }
        if (mfSig) {
            const mfScore = (mfSig.isBestseller ? 44 : 0) + (mfSig.isHotNew ? 34 : 0);
            webUsageScore = Math.max(webUsageScore, Math.min(55, mfScore));
            if (mfSig.isHotNew) {
                trendingBoost = Math.max(trendingBoost, 48);
            }
        }

        // 2. Non-file-host editorial/open-catalog presence (0..20)
        // Strictly excludes file-only sources (FontsHub, FondFont, Vault) from popularity scoring.
        const popularityEligibleMirrors = (f.mirrors || []).filter((m) => !FILE_ONLY_MIRROR_SOURCES.has(m.source));
        const mirrorScore = popularityEligibleMirrors.length > 0
            ? Math.min(20, (popularityEligibleMirrors.length - 1) * 6 + 8)
            : 0;

        // 3. Family completeness & capabilities (0..18)
        const hasExternalSignal = Boolean(gf || fsSig || fiuSig || mfSig || fiuUses > 0 || popularityEligibleMirrors.length > 0);
        const isArabic = (f.scripts || []).includes("Arabic");
        const completenessScore =
            hasExternalSignal || (arabicBoost && isArabic && (f.stylesCount || 1) >= 2)
                ? Math.min(10, Math.log2(Math.max(1, f.stylesCount || 1)) * 2.5) +
                  (f.isVariable ? 5 : 0) +
                  (f.previewWoff2 ? 3 : 0)
                : 0;

        // 4. Verified foundry metadata (0..7)
        const metaScore = (hasExternalSignal || (arabicBoost && isArabic && f.verifiedFoundry)) && f.foundry ? 7 : 0;

        // 5. Arabic momentum boost (0..22) for rich, verified, or multi-weight Arabic families
        let arabicMomentum = 0;
        if (arabicBoost && isArabic) {
            if (f.verifiedFoundry || Number(f.foundryTier || 0) >= 3) arabicMomentum += 10;
            if ((f.stylesCount || 1) >= 4) arabicMomentum += 6;
            else if ((f.stylesCount || 1) >= 2) arabicMomentum += 3;
            if (f.isVariable) arabicMomentum += 4;
            if (f.previewWoff2) arabicMomentum += 2;
            if (arabicMomentum >= 12) {
                trendingBoost = Math.max(trendingBoost, 26 + Math.min(20, arabicMomentum));
            }
        }

        const rawScore = Math.round(Math.min(100, webUsageScore + mirrorScore + completenessScore + metaScore + arabicMomentum));

        const badges = [];
        if (rawScore >= 70) badges.push("Popular");
        if (trendingBoost >= 30) badges.push("Trending");
        if (f.isVariable && rawScore > 0) badges.push("Variable");
        if (fiuSig?.isHomeFeatured || fiuUses >= 5) badges.push("Editorial");
        if (isArabic && rawScore >= 55) badges.push("Arabic Pick");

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
    const isShelfCandidate = (f) => {
        const name = String(f?.family || "").trim();
        if (!name || name.length < 2) return false;
        if (/^(updated|download|free|font|fonts|pack|bundle|collection|untitled)$/i.test(name)) return false;
        return true;
    };
    const pickIds = (arr, limit = 30) => arr.filter(isShelfCandidate).slice(0, limit).map((f) => f.canonicalId);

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
            description: "Automatically ranked Arabic typefaces with the highest momentum across editorial catalogs, foundries, and multi-weight families.",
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
        sources: {
            fontshare: signals?.fontshareSignals instanceof Map ? signals.fontshareSignals.size : 0,
            fontsInUse: signals?.fontsInUseSignals instanceof Map ? signals.fontsInUseSignals.size : 0,
            myfonts: signals?.myfontsSignals instanceof Map ? signals.myfontsSignals.size : 0,
            arabicBoost: signals?.arabicBoost !== false,
        },
        shelves,
        packs: resolvedPacks,
    };
}

module.exports = { computeCompositePopularity, buildPopularityAndPacks };
