const { fetchJsonSafe, normalizeFamilyDisplayName, slugifyFamilyKey } = require("../utils");
const { mapSubsetsToLanguages } = require("../foundryResolver");

function mapCategory(raw) {
    const s = String(raw || "").toLowerCase();
    if (/sans/.test(s)) return "Sans Serif";
    if (/slab/.test(s)) return "Slab Serif";
    if (/serif/.test(s)) return "Serif";
    if (/mono/.test(s)) return "Monospace";
    if (/hand|script|callig/.test(s)) return "Script";
    if (/display|poster|blackletter|novel/.test(s)) return "Display";
    return "Sans Serif";
}

async function fetchGoogleMetadataSignalsAndEntries() {
    const rawEntries = [];
    const googleSignals = new Map();
    const gm = await fetchJsonSafe("https://fonts.google.com/metadata/fonts", { timeoutMs: 25000 });
    const list = Array.isArray(gm?.familyMetadataList) ? gm.familyMetadataList : [];
    const total = list.length || 1;

    for (const item of list) {
        if (!item?.family) continue;
        const family = normalizeFamilyDisplayName(item.family);
        const slug = slugifyFamilyKey(family);
        const subsets = Array.isArray(item.subsets) ? item.subsets : [];
        const languages = mapSubsetsToLanguages(subsets);
        const isArabic = subsets.includes("arabic");
        const isLatin = subsets.includes("latin") || !isArabic;
        const scripts = [];
        if (isArabic) scripts.push("Arabic");
        if (isLatin || languages.includes("Latin")) scripts.push("Latin");

        const foundry = Array.isArray(item.designers) && item.designers.length ? item.designers[0] : "Google Fonts";
        const axes = Array.isArray(item.axes) ? item.axes : [];
        const isVariable = axes.length > 0;
        const stylesCount = item.fonts ? Object.keys(item.fonts).length : 1;
        const category = mapCategory(item.category);
        const gfUrlSlug = encodeURIComponent(family).replace(/%20/g, "+");

        googleSignals.set(slug, {
            popularityRank: Number(item.popularity || total),
            trendingRank: Number(item.trending || total),
            totalFamilies: total,
            isArabic,
            dateAdded: item.dateAdded || null,
        });

        rawEntries.push({
            family,
            foundry,
            scripts,
            languages,
            categories: [category, ...(isVariable ? ["Variable"] : [])],
            arabicStyles: isArabic ? [category === "Serif" ? "نسخ" : category === "Display" ? "عناوين" : "هندسي"] : [],
            stylesCount,
            isVariable,
            posterUrls: [],
            previewWoff2: "",
            source: "google_fonts",
            mirror: {
                source: "google_fonts",
                label: "Google Fonts (Direct)",
                priority: 1,
                downloadType: "direct_archive",
                url: `https://fonts.google.com/download?family=${encodeURIComponent(family)}`,
                pageUrl: `https://fonts.google.com/specimen/${gfUrlSlug}`,
                passwordHint: null,
            },
        });
    }

    return { rawEntries, googleSignals };
}

async function fetchFontsourceEntries() {
    const rawEntries = [];
    const list = await fetchJsonSafe("https://api.fontsource.org/v1/fonts", { timeoutMs: 25000 });
    if (!Array.isArray(list)) return rawEntries;

    for (const item of list) {
        if (!item?.family || !item?.id) continue;
        const family = normalizeFamilyDisplayName(item.family);
        const subsets = Array.isArray(item.subsets) ? item.subsets : [];
        const languages = mapSubsetsToLanguages(subsets);
        const isArabic = subsets.includes("arabic");
        const scripts = [];
        if (isArabic) scripts.push("Arabic");
        if (subsets.includes("latin") || !isArabic) scripts.push("Latin");
        const category = mapCategory(item.category);
        const weights = Array.isArray(item.weights) ? item.weights.length : 1;
        const stylesMul = Array.isArray(item.styles) ? item.styles.length : 1;

        rawEntries.push({
            family,
            foundry: "",
            scripts,
            languages,
            categories: [category, ...(item.variable ? ["Variable"] : [])],
            arabicStyles: [],
            stylesCount: Math.max(1, weights * stylesMul),
            isVariable: Boolean(item.variable),
            posterUrls: [],
            previewWoff2: `https://cdn.jsdelivr.net/fontsource/fonts/${item.id}@latest/${item.defSubset || "latin"}-400-normal.woff2`,
            source: "fontsource",
            mirror: {
                source: "fontsource",
                label: "Fontsource (Direct ZIP)",
                priority: 1,
                downloadType: "direct_archive",
                url: `https://api.fontsource.org/v1/fonts/${item.id}/download`,
                pageUrl: `https://fontsource.org/fonts/${item.id}`,
                passwordHint: null,
            },
        });
    }
    return rawEntries;
}

async function fetchFontshareEntriesAndSignals() {
    const rawEntries = [];
    const fontshareSignals = new Map();
    let offset = 0;
    const limit = 100;

    for (let page = 0; page < 5; page++) {
        const data = await fetchJsonSafe(`https://api.fontshare.com/v2/fonts?offset=${offset}&limit=${limit}`, {
            timeoutMs: 20000,
        });
        const fonts = Array.isArray(data?.fonts) ? data.fonts : [];
        if (!fonts.length) break;

        for (const item of fonts) {
            if (!item?.name || !item?.slug) continue;
            const family = normalizeFamilyDisplayName(item.name);
            const slug = slugifyFamilyKey(family);
            const foundry = item.publisher?.name || item.designers?.[0]?.name || "Indian Type Foundry";
            const langs = Array.isArray(item.languages) ? item.languages : ["Latin"];
            const isArabic = /arabic/i.test(String(item.script || "")) || langs.some((l) => /arabic/i.test(l));
            const scripts = [];
            if (isArabic) scripts.push("Arabic");
            if (!isArabic || langs.some((l) => /latin/i.test(l))) scripts.push("Latin");
            const category = mapCategory((item.category || [])[0] || item.category);
            const isVariable = Array.isArray(item.axes) && item.axes.length > 0;
            const stylesArr = Array.isArray(item.styles) ? item.styles : [];
            const defStyle = stylesArr.find((s) => s.default) || stylesArr[0];
            const previewWoff2 = defStyle?.file?.woff2 || "";

            fontshareSignals.set(slug, {
                isHot: Boolean(item.is_hot),
                isTop: Boolean(item.is_top),
                isNew: Boolean(item.is_new),
                views: Number(item.views || 0),
                viewsRecent: Number(item.views_recent || 0),
            });

            rawEntries.push({
                family,
                foundry,
                scripts,
                languages: langs.length ? langs : ["Latin"],
                categories: [category, ...(isVariable ? ["Variable"] : [])],
                arabicStyles: [],
                stylesCount: Math.max(1, stylesArr.length),
                isVariable,
                posterUrls: [],
                previewWoff2,
                source: "fontshare",
                mirror: {
                    source: "fontshare",
                    label: "Fontshare (Official Free ZIP)",
                    priority: 1,
                    downloadType: "direct_archive",
                    url: `https://api.fontshare.com/v2/fonts/download/${item.slug}`,
                    pageUrl: `https://www.fontshare.com/fonts/${item.slug}`,
                    passwordHint: null,
                },
            });
        }

        if (!data?.has_more) break;
        offset += limit;
    }

    return { rawEntries, fontshareSignals };
}

async function fetchFontSquirrelEntries() {
    const rawEntries = [];
    const list = await fetchJsonSafe("https://www.fontsquirrel.com/api/fontlist/all", { timeoutMs: 25000 });
    if (!Array.isArray(list)) return rawEntries;

    for (const item of list) {
        if (!item?.family_name || !item?.family_urlname) continue;
        const family = normalizeFamilyDisplayName(item.family_name);
        const category = mapCategory(item.classification);
        const subsetRaw = String(item.subset || "latin").toLowerCase();
        const isArabic = subsetRaw.includes("arabic");
        const scripts = isArabic ? ["Arabic", "Latin"] : ["Latin"];

        rawEntries.push({
            family,
            foundry: item.foundry_name || "",
            scripts,
            languages: isArabic ? ["Arabic", "Latin"] : ["Latin"],
            categories: [category],
            arabicStyles: [],
            stylesCount: Number(item.font_count || 1),
            isVariable: false,
            posterUrls: [],
            previewWoff2: "",
            source: "fontsquirrel",
            mirror: {
                source: "fontsquirrel",
                label: "FontSquirrel (Commercial Free ZIP)",
                priority: 1,
                downloadType: "direct_archive",
                url: `https://www.fontsquirrel.com/fonts/download/${item.family_urlname}`,
                pageUrl: `https://www.fontsquirrel.com/fonts/${item.family_urlname}`,
                passwordHint: null,
            },
        });
    }
    return rawEntries;
}

async function collectOpenCatalogs() {
    const rawEntries = [];
    const signals = { googleSignals: new Map(), fontshareSignals: new Map() };
    const counts = {};

    const tasks = await Promise.allSettled([
        fetchGoogleMetadataSignalsAndEntries(),
        fetchFontsourceEntries(),
        fetchFontshareEntriesAndSignals(),
        fetchFontSquirrelEntries(),
    ]);

    if (tasks[0].status === "fulfilled") {
        rawEntries.push(...tasks[0].value.rawEntries);
        signals.googleSignals = tasks[0].value.googleSignals;
        counts.google_fonts = tasks[0].value.rawEntries.length;
    }
    if (tasks[1].status === "fulfilled") {
        rawEntries.push(...tasks[1].value);
        counts.fontsource = tasks[1].value.length;
    }
    if (tasks[2].status === "fulfilled") {
        rawEntries.push(...tasks[2].value.rawEntries);
        signals.fontshareSignals = tasks[2].value.fontshareSignals;
        counts.fontshare = tasks[2].value.rawEntries.length;
    }
    if (tasks[3].status === "fulfilled") {
        rawEntries.push(...tasks[3].value);
        counts.fontsquirrel = tasks[3].value.length;
    }

    return { rawEntries, signals, counts };
}

module.exports = { collectOpenCatalogs };
