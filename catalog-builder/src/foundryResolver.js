const fs = require("fs");
const path = require("path");
const { slugifyFamilyKey } = require("./utils");
const { isGarbageFoundry, matchVerifiedFoundry } = require("./verified_foundries");

const PREFIX_FOUNDRY_RULES = [
    [/^itc\b|\bitc$/i, "ITC"],
    [/^lt\b|\blt\s+std$|\blt\s+pro$|\blt\s+arabic$/i, "Linotype"],
    [/^mt\b|\bmt\s+pro$|\bw0[1-9]\b/i, "Monotype"],
    [/^ff\s+[a-z]/i, "FontFont"],
    [/^tt\s+[a-z]/i, "TypeType"],
    [/^gt\s+[a-z]/i, "Grilli Type"],
    [/^abc\s+[a-z]/i, "Dinamo"],
    [/^pp\s+[a-z]/i, "Pangram Pangram"],
    [/^pf\s+[a-z]/i, "Parachute"],
    [/^pt\s+[a-z]/i, "ParaType"],
    [/^urw\b/i, "URW Type Foundry"],
    [/^ef\s+[a-z]/i, "Elsner+Flake"],
    [/^dtl\s+[a-z]/i, "Dutch Type Library"],
    [/^mvb\s+[a-z]/i, "MVB Fonts"],
    [/^jaf\s+[a-z]/i, "Just Another Foundry"],
    [/^p22\s+[a-z]/i, "P22"],
    [/^29lt\b/i, "29LT"],
    [/^noto\b/i, "Google"],
    [/^ibm\s+plex/i, "IBM"],
    [/^sf\s+(?:pro|compact|mono|arabic|hebrew|armenian|georgian)/i, "Apple"],
    [/^new\s+york$/i, "Apple"],
    [/^segoe\b/i, "Microsoft"],
    [/^din\s+(?:next|round)/i, "Linotype"],
    [/^frutiger\b|^helvetica\b|^avenir\b|^neue\s+haas|^optima\b|^palatino\b|^univers\b|^sabon\b/i, "Linotype"],
    [/^proxima\s+nova/i, "Mark Simonson"],
    [/^sakkal\b|^aldhabi$|^bustan$/i, "Sakkal Design"],
    [/^boutros\b|^almarai\b/i, "Boutros"],
    [/^tptq\b/i, "TPTQ Arabic"],
    [/^bdo\s+grotesk/i, "BDO Grotesk"],
    [/^geist\b/i, "Vercel"],
    [/^myriad\b|^minion\b|^source\s+(?:sans|serif|code)/i, "Adobe"],
    [/^times\s+new\s+roman\b|^gill\s+sans\b|^dubai\b|^geeza\b/i, "Monotype"],
    [/^gotham\b|^knockout\b|^mercury\b|^sentinel\b|^verlag\b/i, "Hoefler & Co."],
    [/^roboto\b/i, "Google"],
    [/^ubuntu\b/i, "Dalton Maag"],
    [/^jetbrains\b/i, "JetBrains"],
    [/^cascadia\b|^calibri\b|^cambria\b|^candara\b|^consolas\b|^constantia\b|^corbel\b|^bahnschrift\b/i, "Microsoft"],
    [/^amiri\b|^aref\s+ruqaa|^reem\s+kufi|^qahiri\b/i, "Khaled Hosny"],
    [/^scheherazade\b|^lateef\b|^harmattan\b/i, "SIL International"],
    [/^cairo\b|^tajawal\b|^changa\b|^el\s+messiri|^lemonada\b/i, "Mohamed Gaber"],
    [/^greta\b|^fedra\b/i, "Typotheque"],
    [/^axt\b/i, "Al-Khattat"],
    [/^kacst/i, "KACST"],
];

const SUBSET_LANGUAGE_MAP = {
    arabic: "Arabic",
    latin: "Latin",
    "latin-ext": "Latin Extended",
    cyrillic: "Cyrillic",
    "cyrillic-ext": "Cyrillic",
    greek: "Greek",
    "greek-ext": "Greek",
    hebrew: "Hebrew",
    vietnamese: "Vietnamese",
    devanagari: "Devanagari",
    thai: "Thai",
    japanese: "Japanese",
    korean: "Korean",
    "chinese-simplified": "Chinese",
    "chinese-traditional": "Chinese",
    "chinese-hongkong": "Chinese",
    bengali: "Bengali",
    tamil: "Tamil",
    telugu: "Telugu",
    georgian: "Georgian",
    armenian: "Armenian",
    ethiopic: "Ethiopic",
    khmer: "Khmer",
    myanmar: "Myanmar",
    gujarati: "Gujarati",
    kannada: "Kannada",
    malayalam: "Malayalam",
    sinhala: "Sinhala",
    math: "Math Symbols",
    symbols: "Symbols",
};

function mapSubsetsToLanguages(subsets = []) {
    const out = new Set();
    for (const s of subsets) {
        const mapped = SUBSET_LANGUAGE_MAP[String(s || "").toLowerCase()];
        if (mapped) out.add(mapped);
    }
    return Array.from(out);
}

function loadMasterFoundryCatalog() {
    const candidates = [
        process.env.KHOTOTI_FOUNDRY_CATALOG,
        process.env.APPDATA ? path.join(process.env.APPDATA, "AdobeFontVault", "vault_sources_exp", "master_foundry_catalog.json") : null,
    ].filter(Boolean);

    for (const file of candidates) {
        try {
            if (fs.existsSync(file)) {
                return JSON.parse(fs.readFileSync(file, "utf8"));
            }
        } catch {}
    }
    return null;
}

function buildLookupKeys(familyName) {
    const base = slugifyFamilyKey(familyName);
    if (!base) return [];
    const keys = [base];
    const stripped = base
        .replace(/^(?:itc|lt|mt|ff|tt|gt|ef|pt|bt|urw|29lt|abc|pp)-/, "")
        .replace(/-(?:pro|std|lt|mt|bt|ef|arabic|vf|variable|condensed|narrow|wide|display|text|sans|serif|mono)$/, "");
    if (stripped && stripped !== base) keys.push(stripped);
    return keys;
}

function resolveFoundryAndCatalogMeta(familyName, masterCat) {
    const out = { foundry: "", languages: [], isArabic: null, isVariable: null, category: "" };
    const keys = buildLookupKeys(familyName);

    if (masterCat) {
        for (const k of keys) {
            const g = masterCat.google?.[k];
            if (g) {
                if (!out.foundry && g.d) out.foundry = g.d;
                if (!out.category && g.c) out.category = g.c;
                if (typeof g.a === "boolean") out.isArabic = g.a;
                if (Array.isArray(g.l)) {
                    for (const l of g.l) if (!out.languages.includes(l)) out.languages.push(l);
                }
            }
            const fs = masterCat.fontsource?.[k];
            if (fs) {
                if (!out.category && fs.c) out.category = fs.c;
                if (typeof fs.v === "boolean" && out.isVariable === null) out.isVariable = fs.v;
                if (typeof fs.a === "boolean" && out.isArabic === null) out.isArabic = fs.a;
                if (Array.isArray(fs.l)) {
                    for (const l of fs.l) if (!out.languages.includes(l)) out.languages.push(l);
                }
            }
            const fsq = masterCat.fontsquirrel?.[k];
            if (fsq) {
                if (!out.foundry && fsq.d) out.foundry = fsq.d;
                if (!out.category && fsq.c) out.category = fsq.c;
            }
            const wd = masterCat.wikidata?.[k];
            if (wd && !out.foundry && wd.d) out.foundry = wd.d;

            if (!out.foundry && Array.isArray(masterCat.foundryList) && masterCat.myfontsBySlug) {
                const idx = masterCat.myfontsBySlug[k];
                if (idx !== undefined && masterCat.foundryList[idx]) {
                    out.foundry = masterCat.foundryList[idx];
                }
            }
        }
    }

    if (!out.foundry) {
        for (const [rx, label] of PREFIX_FOUNDRY_RULES) {
            if (rx.test(familyName || "")) {
                out.foundry = label;
                break;
            }
        }
    }

    return out;
}

function mergeFoundryEnrichment(canonicalFonts = [], enrichedMap = {}, verifiedIndex = null) {
    for (const f of canonicalFonts) {
        const rec = enrichedMap[f.canonicalId];
        if (rec) {
            f.foundry = rec.foundry && !isGarbageFoundry(rec.foundry) ? rec.foundry : "";
            f.foundryTier = Number(rec.foundryTier || 0);
            f.verifiedFoundry = Boolean(rec.verifiedFoundry);
            if (rec.foundrySource) f.foundrySource = rec.foundrySource;
            if (rec.designer) f.designer = rec.designer;
            if (rec.foundryUrl) f.foundryUrl = rec.foundryUrl;
            if (rec.behanceUrl) f.behanceUrl = rec.behanceUrl;
            if (rec.fontsInUseCount) f.fontsInUseCount = Number(rec.fontsInUseCount);
            if (rec.fontsInUseUrl) f.fontsInUseUrl = rec.fontsInUseUrl;
        } else {
            if (isGarbageFoundry(f.foundry)) f.foundry = "";
            const vf = f.foundry ? matchVerifiedFoundry(f.foundry, verifiedIndex) : null;
            f.foundryTier = vf ? 3 : f.foundry ? 2 : 0;
            f.verifiedFoundry = Boolean(vf);
            if (vf && !f.foundryUrl && vf.url) f.foundryUrl = vf.url;
        }
    }
    return canonicalFonts;
}

function buildFoundryDbPayload(canonicalFonts = [], verifiedIndex = null) {
    const map = new Map();
    for (const f of canonicalFonts) {
        const name = (f.foundry || "").trim();
        if (!name || isGarbageFoundry(name)) continue;
        if (!map.has(name)) {
            const vf = matchVerifiedFoundry(name, verifiedIndex);
            map.set(name, {
                name,
                slug: slugifyFamilyKey(name),
                verifiedFoundry: Boolean(f.verifiedFoundry || vf),
                foundryTier: Math.max(Number(f.foundryTier || 0), vf ? 3 : 2),
                fontsInUseUses: vf?.uses || 0,
                url: vf?.url || f.foundryUrl || "",
                fontCount: 0,
                arabicCount: 0,
                topScore: 0,
                topFontIds: [],
            });
        }
        const entry = map.get(name);
        if (f.verifiedFoundry) entry.verifiedFoundry = true;
        if ((f.foundryTier || 0) > entry.foundryTier) entry.foundryTier = Number(f.foundryTier);
        if (!entry.url && f.foundryUrl) entry.url = f.foundryUrl;
        if ((f.fontsInUseCount || 0) > entry.fontsInUseUses) {
            entry.fontsInUseUses = Number(f.fontsInUseCount);
        }
        entry.fontCount++;
        if ((f.scripts || []).includes("Arabic")) entry.arabicCount++;
        const score = Number(f.popularity?.score || 0);
        if (score > entry.topScore) entry.topScore = score;
        if (entry.topFontIds.length < 8) entry.topFontIds.push(f.canonicalId);
    }

    return {
        version: 2,
        generatedAt: new Date().toISOString(),
        totalFoundries: map.size,
        foundries: Array.from(map.values()).sort(
            (a, b) =>
                Number(b.verifiedFoundry) - Number(a.verifiedFoundry) ||
                b.foundryTier - a.foundryTier ||
                b.fontsInUseUses - a.fontsInUseUses ||
                b.fontCount - a.fontCount
        ),
    };
}

module.exports = {
    mapSubsetsToLanguages,
    loadMasterFoundryCatalog,
    resolveFoundryAndCatalogMeta,
    mergeFoundryEnrichment,
    buildFoundryDbPayload,
};
