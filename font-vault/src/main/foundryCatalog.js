const fs = require("fs");
const path = require("path");
const paths = require("./paths");
const { normalizeFoundryName } = require("./fontParser");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CATALOG_FILENAME = "master_foundry_catalog.json";

const KNOWN_FOUNDRY_NAMES = new Map([
    ["itc", "ITC"],
    ["linotype", "Linotype"],
    ["monotype", "Monotype"],
    ["monotype-imaging", "Monotype"],
    ["urw", "URW Type Foundry"],
    ["urw-type-foundry", "URW Type Foundry"],
    ["adobe", "Adobe"],
    ["29lt", "29LT"],
    ["type-together", "TypeTogether"],
    ["typetogether", "TypeTogether"],
    ["typetype", "TypeType"],
    ["type-type", "TypeType"],
    ["fontfabric", "Fontfabric"],
    ["fontfont", "FontFont"],
    ["bitstream", "Bitstream"],
    ["paratype", "ParaType"],
    ["parachute", "Parachute"],
    ["dalton-maag", "Dalton Maag"],
    ["grilli-type", "Grilli Type"],
    ["dinamo", "Dinamo"],
    ["abcdinamo", "Dinamo"],
    ["pangram-pangram", "Pangram Pangram"],
    ["zetafonts", "Zetafonts"],
    ["hoefler-and-co", "Hoefler & Co."],
    ["hoefler-co", "Hoefler & Co."],
    ["font-bureau", "Font Bureau"],
    ["exljbris", "exljbris"],
    ["p22", "P22"],
    ["emigre", "Emigre"],
    ["house-industries", "House Industries"],
    ["commercial-type", "Commercial Type"],
    ["mark-simonson", "Mark Simonson"],
    ["latinotype", "Latinotype"],
    ["sudtipos", "Sudtipos"],
    ["los-andes", "Los Andes Type"],
    ["tipotype", "TipoType"],
    ["liptype", "LipType"],
    ["elsner-flake", "Elsner+Flake"],
    ["elsner-and-flake", "Elsner+Flake"],
    ["berthold", "Berthold"],
    ["dstype", "DSType"],
    ["schick-toikka", "Schick Toikka"],
    ["production-type", "Production Type"],
    ["atipo", "atipo"],
    ["rosetta", "Rosetta Type Foundry"],
    ["rosetta-type", "Rosetta Type Foundry"],
    ["boutros", "Boutros"],
    ["sakkal-design", "Sakkal Design"],
    ["tptq-arabic", "TPTQ Arabic"],
    ["khatt-foundation", "Khatt Foundation"],
]);

// Foundry prefixes / suffixes commonly baked into font family names on FontHub & FondFont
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
    [/^frutiger\b/i, "Linotype"],
    [/^helvetica\b/i, "Linotype"],
    [/^avenir\b/i, "Linotype"],
    [/^neue\s+haas/i, "Linotype"],
    [/^proxima\s+nova/i, "Mark Simonson"],
    [/^sakkal\b|^aldhabi$|^bustan$/i, "Sakkal Design"],
    [/^boutros\b/i, "Boutros"],
    [/^tptq\b/i, "TPTQ Arabic"],
    [/^bdo\s+grotesk/i, "BDO Grotesk"],
    [/^geist\b/i, "Vercel"],
    [/^bt$/i, "Bitstream"],
    [/\bbt$/i, "Bitstream"],
    [/\bef$/i, "Elsner+Flake"],
    [/^myriad\b|^minion\b|^source\s+(?:sans|serif|code)/i, "Adobe"],
    [/^optima\b|^palatino\b|^univers\b|^sabon\b/i, "Linotype"],
    [/^times\s+new\s+roman\b|^gill\s+sans\b|^dubai\b|^geeza\b/i, "Monotype"],
    [/^gotham\b|^knockout\b|^mercury\b|^sentinel\b|^verlag\b/i, "Hoefler & Co."],
    [/^roboto\b/i, "Google"],
    [/^ubuntu\b/i, "Dalton Maag"],
    [/^jetbrains\b/i, "JetBrains"],
    [/^cascadia\b|^calibri\b|^cambria\b|^candara\b|^consolas\b|^constantia\b|^corbel\b|^bahnschrift\b/i, "Microsoft"],
    [/^amiri\b|^aref\s+ruqaa|^reem\s+kufi|^qahiri\b/i, "Khaled Hosny"],
    [/^scheherazade\b|^lateef\b|^harmattan\b/i, "SIL International"],
    [/^cairo\b|^tajawal\b|^changa\b|^el\s+messiri|^lemonada\b/i, "Mohamed Gaber"],
    [/^almarai\b/i, "Boutros"],
    [/^greta\b|^fedra\b/i, "Typotheque"],
    [/^axt\b/i, "Al-Khattat"],
    [/^kacst/i, "KACST"],
];

let catalogSyncCancelled = false;
let memoryCatalog = null;

function cancelFoundryCatalogSync() {
    catalogSyncCancelled = true;
    return { ok: true };
}

function getCatalogPath() {
    const vp = paths.getPaths();
    const expDir = path.join(vp.VAULT_DATA_DIR, "vault_sources_exp");
    paths.ensureDir(expDir);
    return path.join(expDir, CATALOG_FILENAME);
}

function slugifyFamilyKey(name) {
    return String(name || "")
        .toLowerCase()
        .replace(/&/g, "and")
        .replace(/['’]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function formatFoundrySlug(slug) {
    const clean = String(slug || "").toLowerCase().trim();
    if (!clean) return "";
    if (KNOWN_FOUNDRY_NAMES.has(clean)) return KNOWN_FOUNDRY_NAMES.get(clean);
    return clean
        .split("-")
        .filter(Boolean)
        .map((part) => {
            if (/^(lt|mt|itc|urw|ff|tt|gt|ef|pf|pt|dtl|mvb|p22|at|bt|w05|usa|uk|nyc)$/i.test(part)) {
                return part.toUpperCase();
            }
            if (part === "and") return "&";
            return part.charAt(0).toUpperCase() + part.slice(1);
        })
        .join(" ")
        .replace(/\s+&\s+/g, " & ");
}

function loadFoundryCatalog() {
    if (memoryCatalog) return memoryCatalog;
    const file = getCatalogPath();
    if (!fs.existsSync(file)) {
        return {
            version: 1,
            builtAt: null,
            myfontsCooldownUntil: 0,
            completedSitemaps: [],
            totalSitemaps: 0,
            googleCount: 0,
            fontsourceCount: 0,
            fontsquirrelCount: 0,
            wikidataCount: 0,
            myfontsCount: 0,
            google: {},
            fontsource: {},
            fontsquirrel: {},
            wikidata: {},
            foundryList: [],
            myfontsBySlug: {},
        };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        memoryCatalog = {
            version: 1,
            builtAt: parsed.builtAt || null,
            myfontsCooldownUntil: Number(parsed.myfontsCooldownUntil || 0),
            completedSitemaps: Array.isArray(parsed.completedSitemaps) ? parsed.completedSitemaps : [],
            totalSitemaps: Number(parsed.totalSitemaps || 0),
            googleCount: Number(parsed.googleCount || Object.keys(parsed.google || {}).length),
            fontsourceCount: Number(parsed.fontsourceCount || Object.keys(parsed.fontsource || {}).length),
            fontsquirrelCount: Number(parsed.fontsquirrelCount || Object.keys(parsed.fontsquirrel || {}).length),
            wikidataCount: Number(parsed.wikidataCount || Object.keys(parsed.wikidata || {}).length),
            myfontsCount: Number(parsed.myfontsCount || Object.keys(parsed.myfontsBySlug || {}).length),
            google: parsed.google || {},
            fontsource: parsed.fontsource || {},
            fontsquirrel: parsed.fontsquirrel || {},
            wikidata: parsed.wikidata || {},
            foundryList: Array.isArray(parsed.foundryList) ? parsed.foundryList : [],
            myfontsBySlug: parsed.myfontsBySlug || {},
        };
        return memoryCatalog;
    } catch {
        return {
            version: 1,
            builtAt: null,
            myfontsCooldownUntil: 0,
            completedSitemaps: [],
            totalSitemaps: 0,
            googleCount: 0,
            fontsourceCount: 0,
            fontsquirrelCount: 0,
            wikidataCount: 0,
            myfontsCount: 0,
            google: {},
            fontsource: {},
            fontsquirrel: {},
            wikidata: {},
            foundryList: [],
            myfontsBySlug: {},
        };
    }
}

function saveFoundryCatalog(cat) {
    memoryCatalog = cat;
    const file = getCatalogPath();
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cat), "utf8");
    fs.renameSync(tmp, file);
}

function getFoundryCatalogStats() {
    const cat = loadFoundryCatalog();
    return {
        exists: Boolean(
            cat.builtAt || cat.googleCount > 0 || cat.fontsquirrelCount > 0 || cat.wikidataCount > 0 || cat.myfontsCount > 0
        ),
        builtAt: cat.builtAt,
        googleCount: cat.googleCount || Object.keys(cat.google || {}).length,
        fontsourceCount: cat.fontsourceCount || Object.keys(cat.fontsource || {}).length,
        fontsquirrelCount: cat.fontsquirrelCount || Object.keys(cat.fontsquirrel || {}).length,
        wikidataCount: cat.wikidataCount || Object.keys(cat.wikidata || {}).length,
        myfontsCount: cat.myfontsCount || Object.keys(cat.myfontsBySlug || {}).length,
        foundryCount: (cat.foundryList || []).length,
        completedSitemaps: (cat.completedSitemaps || []).length,
        totalSitemaps: cat.totalSitemaps || 0,
        myfontsCooldownUntil: Number(cat.myfontsCooldownUntil || 0),
    };
}

function needsBackgroundFoundryCatalogSync() {
    const stats = getFoundryCatalogStats();
    const missingOpenCatalogs =
        !stats.exists || !stats.googleCount || !stats.fontsourceCount || !stats.fontsquirrelCount;
    if (missingOpenCatalogs) return true;

    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const builtMs = stats.builtAt ? Date.parse(stats.builtAt) : 0;
    if (!builtMs || Date.now() - builtMs > sevenDaysMs) return true;

    const inCooldown = Date.now() < stats.myfontsCooldownUntil;
    const myfontsIncomplete = stats.totalSitemaps === 0 || stats.completedSitemaps < stats.totalSitemaps;
    if (myfontsIncomplete && !inCooldown) return true;

    return false;
}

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
};

function normalizeSubsetLanguages(subsets = []) {
    const out = new Set();
    for (const raw of subsets || []) {
        const clean = String(raw || "").toLowerCase().trim();
        if (!clean || clean === "menu" || clean === "math" || clean === "symbols" || clean === "emoji") continue;
        if (SUBSET_LANGUAGE_MAP[clean]) {
            out.add(SUBSET_LANGUAGE_MAP[clean]);
        }
    }
    return Array.from(out);
}

function mapGfCategoryToStyle(catStr) {
    const c = String(catStr || "").toLowerCase();
    if (c.includes("sans")) return "sans";
    if (c.includes("serif")) return "serif";
    if (c.includes("handwriting")) return "handwritten";
    if (c.includes("monospace")) return "mono";
    if (c.includes("display")) return "display";
    return null;
}

function buildLookupCandidateKeys(familyName) {
    const raw = String(familyName || "").trim();
    if (!raw) return [];
    const base = slugifyFamilyKey(raw);
    const out = new Set();
    if (base) out.add(base);

    const stripped = base
        .replace(/-(?:arabic|pro|std|lt|mt|bt|ef|urw|vf|variable|fonts?|typeface|family|condensed|compressed|extended|expanded|narrow|wide|rounded|mono|display|alt|web|w0[1-9]|regular|bold|\d+)$/g, "")
        .replace(/-(?:pro|std|lt|mt|arabic|condensed|rounded|display)$/g, "")
        .replace(/^-+|-+$/g, "");
    if (stripped && stripped.length >= 3) out.add(stripped);

    const noDigits = base.replace(/-\d+$/, "");
    if (noDigits && noDigits.length >= 3) out.add(noDigits);

    return Array.from(out);
}

function lookupCatalogEntry(familyName, catalog = null) {
    const cat = catalog || loadFoundryCatalog();
    const keys = buildLookupCandidateKeys(familyName);
    if (keys.length === 0) return null;

    let result = {
        foundry: "",
        style: null,
        isArabic: null, // boolean ONLY when confirmed by Google Fonts / Fontsource
        isVariable: null,
        languages: [],
        source: null,
    };

    // 1. Exact/stripped Google Fonts metadata
    for (const k of keys) {
        const gf = cat.google?.[k];
        if (gf) {
            result.foundry = gf.d || "Google Fonts";
            result.style = gf.c || null;
            result.isArabic = Boolean(gf.ar);
            result.isVariable = Boolean(gf.v);
            if (Array.isArray(gf.l)) result.languages = gf.l.slice();
            result.source = "Google Fonts";
            break;
        }
    }

    // 2. Fontsource API supplement (exact key preferred)
    for (const k of keys) {
        const fsItem = cat.fontsource?.[k];
        if (fsItem) {
            if (result.isArabic === null) result.isArabic = Boolean(fsItem.ar);
            if (!result.style && fsItem.c) result.style = fsItem.c;
            if (result.isVariable === null) result.isVariable = Boolean(fsItem.v);
            if (Array.isArray(fsItem.l) && fsItem.l.length > 0) {
                result.languages = Array.from(new Set([...result.languages, ...fsItem.l]));
            }
            if (!result.source) result.source = "Fontsource";
            break;
        }
    }

    // 3. FontSquirrel catalog (~1,036 commercial-free families with foundry_name & classification)
    if (cat.fontsquirrel) {
        for (const k of keys) {
            const fsq = cat.fontsquirrel[k];
            if (fsq) {
                if (!result.foundry && fsq.d) result.foundry = fsq.d;
                if (!result.style && fsq.c) result.style = fsq.c;
                if (!result.source) result.source = "FontSquirrel";
                break;
            }
        }
    }

    // 4. Wikidata commercial & iconic typefaces directory (~1,000+ entries)
    if (!result.foundry && cat.wikidata) {
        for (const k of keys) {
            const wd = cat.wikidata[k];
            if (wd && wd.d) {
                result.foundry = wd.d;
                if (!result.source) result.source = "Wikidata";
                break;
            }
        }
    }

    // 5. MyFonts Commercial Collections Index (~115k fonts)
    if (!result.foundry && cat.foundryList?.length > 0 && cat.myfontsBySlug) {
        for (const k of keys) {
            const fIdx = cat.myfontsBySlug[k];
            if (fIdx !== undefined && cat.foundryList[fIdx]) {
                result.foundry = cat.foundryList[fIdx];
                if (!result.source) result.source = "MyFonts";
                break;
            }
        }
    }

    // 4. Deterministic prefix/suffix foundry patterns (e.g., ITC, LT, TT, GT, 29LT, Noto, SF, Segoe)
    if (!result.foundry) {
        const byNorm = normalizeFoundryName("", "", "", familyName);
        if (byNorm) {
            result.foundry = byNorm;
        } else {
            for (const [rx, foundryLabel] of PREFIX_FOUNDRY_RULES) {
                if (rx.test(familyName)) {
                    result.foundry = foundryLabel;
                    break;
                }
            }
        }
    }

    if (!result.foundry && result.isArabic === null && !result.style && result.isVariable === null && result.languages.length === 0) {
        return null;
    }
    return result;
}

function inferLanguagesFromTextAndCategory(fam) {
    const langs = new Set(Array.isArray(fam.languages) ? fam.languages : []);
    if (fam.supports_arabic && !fam.fauxArabicRejected) langs.add("Arabic");
    else langs.delete("Arabic");
    if (fam.supports_latin !== false) langs.add("Latin");
    if (fam.capabilities?.supportsCyrillic) langs.add("Cyrillic");

    const cat = String(fam.expCategory || "").toLowerCase();
    if (/ukrainian|cyrillic|ussr/.test(cat)) langs.add("Cyrillic");
    if (/greek/.test(cat)) langs.add("Greek");
    if (/east-asian/.test(cat)) langs.add("East Asian");

    const text = `${fam.family || ""} ${fam.caption || ""} ${fam.fontDescription || ""}`;
    if (/\bcyrillic\b|кирилл/i.test(text)) langs.add("Cyrillic");
    if (/\bgreek\b/i.test(text)) langs.add("Greek");
    if (/\bhebrew\b/i.test(text)) langs.add("Hebrew");
    if (/\bvietnamese\b/i.test(text)) langs.add("Vietnamese");
    if (/\bjapanese\b/i.test(text)) langs.add("Japanese");
    if (/\bkorean\b/i.test(text)) langs.add("Korean");
    if (/\bchinese\b/i.test(text)) langs.add("Chinese");
    if (/\bdevanagari\b/i.test(text)) langs.add("Devanagari");
    if (/\bthai\b/i.test(text)) langs.add("Thai");
    if (/\blatin[- ]extended\b|\bmultilingual\b/i.test(text)) langs.add("Latin Extended");

    return Array.from(langs);
}

/**
 * Applies the cached Master Foundry Catalog across an array of font families in-memory (< 1s for 27k fonts).
 */
function enrichFamiliesWithCatalog(families = [], catalog = null) {
    const cat = catalog || loadFoundryCatalog();
    let updatedCount = 0;
    let foundryAddedCount = 0;
    let scriptVerifiedCount = 0;

    for (const fam of families) {
        if (!fam || !fam.family) continue;
        const match = lookupCatalogEntry(fam.family, cat);
        let touched = false;

        if (match) {
            if (match.foundry && !fam.foundry) {
                fam.foundry = match.foundry;
                foundryAddedCount++;
                touched = true;
            }
            if (match.style) {
                const cur = Array.isArray(fam.styles) ? fam.styles : [];
                if (!cur.includes(match.style)) {
                    fam.styles = Array.from(new Set([...cur, match.style]));
                    touched = true;
                }
            }
            if (match.isVariable === true && fam.capabilities && !fam.capabilities.isVariable) {
                fam.capabilities.isVariable = true;
                touched = true;
            }

            // Exact subset truth from Google Fonts / Fontsource (crucial to kick out Noto Sans Hebrew, Warnes, etc.!)
            if (match.isArabic !== null && fam.expStatus !== "downloaded" && !fam.expScriptVerified) {
                fam.expScriptVerified = true;
                fam.supports_arabic = Boolean(match.isArabic);
                fam.supports_latin = true;
                fam.script = match.isArabic ? "AR/EN" : "EN";
                if (!match.isArabic) {
                    fam.fauxArabicRejected = true;
                    if (fam.expCategory === "arabic") {
                        fam.expCategory =
                            match.style === "sans"
                                ? "sans-serif-grotesque"
                                : match.style === "serif"
                                  ? "with-serif"
                                  : match.style === "handwritten"
                                    ? "handwritten-script-calligraphic"
                                    : "decorative";
                    }
                } else {
                    fam.fauxArabicRejected = false;
                }
                if (fam.capabilities) {
                    fam.capabilities.hasArabic = Boolean(match.isArabic);
                    fam.capabilities.isBilingual = Boolean(match.isArabic);
                }
                scriptVerifiedCount++;
                touched = true;
            }

            if (Array.isArray(match.languages) && match.languages.length > 0) {
                const prevLen = (fam.languages || []).length;
                const merged = Array.from(new Set([...(fam.languages || []), ...match.languages]));
                fam.languages = merged;
                if (fam.capabilities && merged.includes("Cyrillic")) {
                    fam.capabilities.supportsCyrillic = true;
                }
                if (merged.length !== prevLen) touched = true;
            }
        }

        const nextLangs = inferLanguagesFromTextAndCategory(fam);
        if (nextLangs.length > 0 && (!Array.isArray(fam.languages) || nextLangs.length !== fam.languages.length)) {
            fam.languages = nextLangs;
            if (fam.capabilities && nextLangs.includes("Cyrillic")) {
                fam.capabilities.supportsCyrillic = true;
            }
            touched = true;
        }

        if (touched) updatedCount++;
    }

    return { updatedCount, foundryAddedCount, scriptVerifiedCount };
}

/**
 * Downloads & compiles Master Foundry & Script Database:
 * 1) Google Fonts metadata (~1,961 families)
 * 2) Fontsource API (~2,258 families)
 * 3) MyFonts Collection Sitemaps (~152 sitemaps -> ~115k+ commercial font-to-foundry records, resumable)
 */
async function syncMasterFoundryCatalog({ onProgress = null, includeMyFonts = true } = {}) {
    catalogSyncCancelled = false;
    const cat = loadFoundryCatalog();
    let securityBlocked = false;
    let blockMessage = "";

    // 1. Google Fonts metadata JSON
    try {
        if (onProgress) {
            onProgress({ phase: "google", current: "Fetching Google Fonts catalog…", done: 0, total: 100 });
        }
        const res = await fetch("https://fonts.google.com/metadata/fonts", {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(15000),
        });
        if (res.ok) {
            const raw = await res.text();
            const parsed = JSON.parse(raw.replace(/^\)\]\}'\s*/, ""));
            const list = Array.isArray(parsed?.familyMetadataList) ? parsed.familyMetadataList : [];
            const gfMap = {};
            for (const g of list) {
                const key = slugifyFamilyKey(g.family);
                if (!key) continue;
                const d = Array.isArray(g.designers) && g.designers.length ? g.designers[0] : "Google Fonts";
                const langs = normalizeSubsetLanguages(g.subsets);
                gfMap[key] = {
                    d: normalizeFoundryName(d, d, "", g.family) || d,
                    c: mapGfCategoryToStyle(g.category),
                    ar: Array.isArray(g.subsets) ? g.subsets.includes("arabic") : false,
                    v: Array.isArray(g.axes) && g.axes.length > 0,
                    l: langs,
                };
            }
            cat.google = gfMap;
            cat.googleCount = Object.keys(gfMap).length;
        }
    } catch {}

    // 2. Fontsource open catalog JSON
    try {
        if (onProgress) {
            onProgress({ phase: "fontsource", current: "Fetching Fontsource catalog…", done: 10, total: 100 });
        }
        const res = await fetch("https://api.fontsource.org/v1/fonts", {
            headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
            signal: AbortSignal.timeout(15000),
        });
        if (res.ok) {
            const list = await res.json();
            if (Array.isArray(list)) {
                const fsMap = {};
                for (const item of list) {
                    const key = slugifyFamilyKey(item.family || item.id);
                    if (!key) continue;
                    fsMap[key] = {
                        c: mapGfCategoryToStyle(item.category),
                        ar: Array.isArray(item.subsets) ? item.subsets.includes("arabic") : false,
                        v: Boolean(item.variable),
                        l: normalizeSubsetLanguages(item.subsets),
                    };
                }
                cat.fontsource = fsMap;
                cat.fontsourceCount = Object.keys(fsMap).length;
            }
        }
    } catch {}

    // 3. FontSquirrel full JSON API (~1,036 families with foundry_name & classification)
    if (!catalogSyncCancelled) {
        try {
            if (onProgress) {
                onProgress({ phase: "fontsquirrel", current: "Fetching FontSquirrel directory…", done: 20, total: 100 });
            }
            const res = await fetch("https://www.fontsquirrel.com/api/fontlist/all", {
                headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
                signal: AbortSignal.timeout(15000),
            });
            if (res.ok) {
                const list = await res.json();
                if (Array.isArray(list)) {
                    const fsqMap = {};
                    for (const item of list) {
                        const key = slugifyFamilyKey(item.family_name || item.family_urlname);
                        if (!key) continue;
                        const fn = String(item.foundry_name || "").trim();
                        fsqMap[key] = {
                            d: normalizeFoundryName(fn, fn, "", item.family_name) || fn,
                            c: mapGfCategoryToStyle(item.classification),
                        };
                    }
                    cat.fontsquirrel = fsqMap;
                    cat.fontsquirrelCount = Object.keys(fsqMap).length;
                }
            }
        } catch {}
    }

    // 4. Wikidata Open Typeface + Foundry/Designer SPARQL directory (~1,000+ major commercial/iconic faces)
    if (!catalogSyncCancelled) {
        try {
            if (onProgress) {
                onProgress({ phase: "wikidata", current: "Fetching Wikidata typeface directory…", done: 30, total: 100 });
            }
            const sparql = `SELECT ?fLabel ?foundryLabel ?designerLabel WHERE {
  ?f wdt:P31/wdt:P279* wd:Q17451 .
  OPTIONAL { ?f wdt:P123 ?foundry . }
  OPTIONAL { ?f wdt:P287 ?designer . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} LIMIT 5000`;
            const res = await fetch("https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(sparql), {
                headers: { "User-Agent": "ArabicFontVault/7.0 (desktop)", Accept: "application/sparql-results+json" },
                signal: AbortSignal.timeout(15000),
            });
            if (res.ok) {
                const data = await res.json();
                const rows = data?.results?.bindings || [];
                const wdMap = {};
                for (const row of rows) {
                    const label = row.fLabel?.value || "";
                    if (!label || /^Q\d+$/i.test(label)) continue;
                    const foundryRaw = row.foundryLabel?.value && !/^Q\d+$/i.test(row.foundryLabel.value) ? row.foundryLabel.value : "";
                    const designerRaw = row.designerLabel?.value && !/^Q\d+$/i.test(row.designerLabel.value) ? row.designerLabel.value : "";
                    const attr = normalizeFoundryName(foundryRaw, designerRaw, "", label) || foundryRaw || designerRaw;
                    if (!attr) continue;
                    const key = slugifyFamilyKey(label);
                    if (key && !wdMap[key]) {
                        wdMap[key] = { d: attr };
                    }
                }
                cat.wikidata = wdMap;
                cat.wikidataCount = Object.keys(wdMap).length;
            }
        } catch {}
    }

    // 5. MyFonts Commercial Collections Sitemap (~152 XML files -> ~115k+ font->foundry pairs, rate-limit aware)
    let myfontsRateLimited = false;
    const cooldownActive = Date.now() < Number(cat.myfontsCooldownUntil || 0);
    if (includeMyFonts && !catalogSyncCancelled && cooldownActive) {
        myfontsRateLimited = true;
    } else if (includeMyFonts && !catalogSyncCancelled) {
        try {
            const rootRes = await fetch("https://www.myfonts.com/sitemap.xml", {
                headers: { "User-Agent": USER_AGENT },
                signal: AbortSignal.timeout(15000),
            });
            if (rootRes.status === 429 || rootRes.status === 403 || rootRes.status === 503) {
                myfontsRateLimited = true;
                cat.myfontsCooldownUntil = Date.now() + 30 * 60 * 1000;
                blockMessage = `MyFonts rate-limited (HTTP ${rootRes.status}) — loaded Google Fonts, Fontsource, FontSquirrel & Wikidata.`;
            } else if (rootRes.ok) {
                const xml = await rootRes.text();
                const colUrls = (xml.match(/https:\/\/www\.myfonts\.com\/sitemap_collections_[^<]+/g) || []).map((u) =>
                    u.replace(/&amp;/g, "&")
                );
                cat.totalSitemaps = colUrls.length;

                const doneSet = new Set(cat.completedSitemaps || []);
                const foundryIndex = new Map((cat.foundryList || []).map((name, idx) => [name, idx]));
                const getFoundryIdx = (name) => {
                    if (foundryIndex.has(name)) return foundryIndex.get(name);
                    const idx = cat.foundryList.length;
                    cat.foundryList.push(name);
                    foundryIndex.set(name, idx);
                    return idx;
                };

                const remaining = colUrls.filter((u) => {
                    const m = u.match(/sitemap_collections_\d+\.xml/i)?.[0] || u;
                    return !doneSet.has(m);
                });

                const concurrency = 3;
                for (let i = 0; i < remaining.length; i += concurrency) {
                    if (catalogSyncCancelled || securityBlocked) break;
                    const batch = remaining.slice(i, i + concurrency);
                    await Promise.all(
                        batch.map(async (u) => {
                            if (catalogSyncCancelled || securityBlocked) return;
                            const shortId = u.match(/sitemap_collections_\d+\.xml/i)?.[0] || u;
                            for (let attempt = 0; attempt < 2; attempt++) {
                                try {
                                    const r = await fetch(u, {
                                        headers: { "User-Agent": USER_AGENT },
                                        signal: AbortSignal.timeout(15000),
                                    });
                                    if (r.status === 429 || r.status === 403 || r.status === 503) {
                                        if (attempt === 0) {
                                            await new Promise((res) => setTimeout(res, 2200));
                                            continue;
                                        }
                                        securityBlocked = true;
                                        myfontsRateLimited = true;
                                        cat.myfontsCooldownUntil = Date.now() + 30 * 60 * 1000;
                                        blockMessage = `MyFonts rate-limited after ${doneSet.size}/${colUrls.length} sitemaps (progress saved — resumes automatically later).`;
                                        return;
                                    }
                                    if (!r.ok) return;
                                    const body = await r.text();
                                    const pairMatches = body.match(/\/collections\/([a-z0-9-]+)-font-([a-z0-9-]+)/gi) || [];
                                    for (const pm of pairMatches) {
                                        const mm = pm.match(/\/collections\/([a-z0-9-]+)-font-([a-z0-9-]+)/i);
                                        if (!mm) continue;
                                        const famSlug = mm[1].toLowerCase();
                                        const foundryName = formatFoundrySlug(mm[2]);
                                        if (!famSlug || !foundryName) continue;
                                        if (cat.myfontsBySlug[famSlug] === undefined) {
                                            cat.myfontsBySlug[famSlug] = getFoundryIdx(foundryName);
                                        }
                                    }
                                    doneSet.add(shortId);
                                    return;
                                } catch {
                                    return;
                                }
                            }
                        })
                    );

                    cat.completedSitemaps = Array.from(doneSet);
                    cat.myfontsCount = Object.keys(cat.myfontsBySlug).length;

                    if (onProgress) {
                        onProgress({
                            phase: "myfonts",
                            current: `Indexing commercial foundries (${cat.myfontsCount.toLocaleString()} fonts)…`,
                            done: cat.completedSitemaps.length,
                            total: colUrls.length,
                            myfontsCount: cat.myfontsCount,
                            foundryCount: cat.foundryList.length,
                        });
                    }

                    if ((i / concurrency) % 8 === 0) {
                        saveFoundryCatalog(cat);
                    }
                    await new Promise((res) => setTimeout(res, 160));
                }
                if (!securityBlocked && !catalogSyncCancelled && colUrls.length > 0 && doneSet.size >= colUrls.length) {
                    cat.myfontsCooldownUntil = 0;
                }
            }
        } catch {}
    }

    cat.builtAt = new Date().toISOString();
    cat.myfontsCount = Object.keys(cat.myfontsBySlug || {}).length;
    saveFoundryCatalog(cat);

    return {
        ok: !securityBlocked,
        cancelled: catalogSyncCancelled,
        securityBlocked,
        myfontsRateLimited,
        error: blockMessage || null,
        stats: getFoundryCatalogStats(),
        catalog: cat,
    };
}

module.exports = {
    loadFoundryCatalog,
    saveFoundryCatalog,
    getFoundryCatalogStats,
    needsBackgroundFoundryCatalogSync,
    cancelFoundryCatalogSync,
    lookupCatalogEntry,
    enrichFamiliesWithCatalog,
    syncMasterFoundryCatalog,
};
