const fs = require("fs");
const path = require("path");
const { slugifyFamilyKey } = require("./utils");

const UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// OpenType OS/2 achVendID -> verified canonical foundry (never include editor defaults like PYRS, UKWN, XXXX, Alts, MACR)
const VEND_ID_MAP = {
    MTI: "Monotype",
    MONO: "Monotype",
    TMC: "Monotype",
    ADBE: "Adobe",
    LINO: "Linotype",
    MSFT: "Microsoft",
    GOOG: "Google Fonts",
    ITC: "ITC",
    URW: "URW Type Foundry",
    "URW+": "URW Type Foundry",
    FB: "Font Bureau",
    "29LT": "29LT",
    ZETA: "Zetafonts",
    GT: "Grilli Type",
    DNMO: "Dinamo",
    PPF: "Pangram Pangram",
    CLMT: "Commercial Type",
    DLTM: "Dalton Maag",
    PARA: "ParaType",
    BSTR: "Bitstream",
    HTF: "Hoefler & Co.",
    KTF: "Klim Type Foundry",
    SIL: "SIL International",
    TYPE: "TypeType",
    FBRC: "Fontfabric",
    TPTQ: "Typotheque",
    TYPT: "TypeTogether",
    ATIP: "Atipo Foundry",
    ITF: "Indian Type Foundry",
    LTNT: "Latinotype",
    SUDT: "Sudtipos",
    EMGR: "Emigre",
    HOUS: "House Industries",
    EXLJ: "exljbris",
    MKSM: "Mark Simonson",
    SAKL: "Sakkal Design",
    PRCH: "Parachute",
    MVB: "MVB Fonts",
    JAF: "Just Another Foundry",
    EF: "Elsner+Flake",
    FF: "FontFont",
    P22: "P22",
    DTL: "Dutch Type Library",
};

const DOMAIN_TO_FOUNDRY = [
    ["monotype.com", "Monotype"],
    ["linotype.com", "Linotype"],
    ["myfonts.com", ""],
    ["fonts.adobe.com", "Adobe"],
    ["adobe.com/products/type", "Adobe"],
    ["29lt.com", "29LT"],
    ["grillitype.com", "Grilli Type"],
    ["pangrampangram.com", "Pangram Pangram"],
    ["abcdinamo.com", "Dinamo"],
    ["zetafonts.com", "Zetafonts"],
    ["typotheque.com", "Typotheque"],
    ["type-together.com", "TypeTogether"],
    ["fontfabric.com", "Fontfabric"],
    ["latinotype.com", "Latinotype"],
    ["sudtipos.com", "Sudtipos"],
    ["marksimonson.com", "Mark Simonson"],
    ["typography.com", "Hoefler & Co."],
    ["commercialtype.com", "Commercial Type"],
    ["daltonmaag.com", "Dalton Maag"],
    ["indiantypefoundry.com", "Indian Type Foundry"],
    ["fontshare.com", "Indian Type Foundry"],
    ["fontbureau.com", "Font Bureau"],
    ["paratype.com", "ParaType"],
    ["typetype.org", "TypeType"],
    ["typetype.ru", "TypeType"],
    ["productiontype.com", "Production Type"],
    ["swisstypefaces.com", "Swiss Typefaces"],
    ["klim.co.nz", "Klim Type Foundry"],
    ["houseindustries.com", "House Industries"],
    ["emigre.com", "Emigre"],
    ["exljbris.com", "exljbris"],
    ["atipo.es", "Atipo Foundry"],
    ["atipofoundry.com", "Atipo Foundry"],
    ["fonts.google.com", "Google Fonts"],
    ["scripts.sil.org", "SIL International"],
    ["software.sil.org", "SIL International"],
    ["sakkal.com", "Sakkal Design"],
    ["boutrosfonts.com", "Boutros"],
    ["parachute.gr", "Parachute"],
    ["parachutefonts.com", "Parachute"],
    ["tightype.com", "Tightype"],
    ["schick-toikka.com", "Schick Toikka"],
    ["radimpesko.com", "Radim Peško"],
    ["displaay.net", "Displaay"],
    ["velvetyne.fr", "Velvetyne Type Foundry"],
    ["collletttivo.it", "Collletttivo"],
    ["fontsquirrel.com", ""],
    ["dafont.com", ""],
    ["creativemarket.com", ""],
];

const GARBAGE_FOUNDRY_RX =
    /^(noname|no\s*name|unknown|unkown|none|null|n\/a|na|default|admin|user|me|author|test|demo|trial|sample|evaluation|font|fonts|font\s*creator|high-?logic|pyrs|ukwn|xxxx|alts|macr|trut|copyright\s+missing|all\s+rights\s+reserved|generated\s+by|converted\s+by|created\s+with|opentype|truetype|regular|bold|italic|\d{4})$/i;

function isGarbageFoundry(name) {
    const s = String(name || "").replace(/\s+/g, " ").trim();
    if (!s || s.length < 2 || s.length > 56) return true;
    if (GARBAGE_FOUNDRY_RX.test(s)) return true;
    if (/^https?:\/\/|^www\./i.test(s)) return true;
    if (/glyphs|fontlab|fontforge|fontographer|robomaker|transType/i.test(s)) return true;
    return false;
}

function cleanCopyrightOrEntity(raw) {
    if (!raw) return "";
    let s = String(raw)
        .replace(/\(c\)|©|®|™/gi, " ")
        .replace(/\ball\s+rights?\s+reserved\.?/gi, "")
        .replace(/\bcopyright\b/gi, "")
        .replace(/\bdigitized\s+data\b/gi, "")
        .replace(/\bis\s+licensed\s+under\b.*$/i, "")
        .replace(/\bdistributed\s+by\b/gi, "")
        .replace(/\bpublished\s+by\b/gi, "")
        .replace(/\bcreated\s+by\b/gi, "")
        .replace(/\bdesigned\s+by\b/gi, "")
        .replace(/\btype\s+design(?:ed)?\s+by\b/gi, "")
        .replace(/\bfor\s+more\s+info.*$/i, "")
        .replace(/\b(?:19|20)\d{2}(?:\s*[-–—,]\s*(?:19|20)?\d{2,4})?\b/g, " ")
        .replace(/^\s*(?:by|of|from)\s+/i, "")
        .replace(/,?\s+\b(inc\.?|llc\.?|ltd\.?|corp\.?|corporation|gmbh|s\.?l\.?|s\.?r\.?l\.?|sas|limited|co\.?)\b\.?/gi, "")
        .replace(/^[\s,.:;\-–—]+|[\s,.:;\-–—]+$/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (s.includes("|")) s = s.split("|")[0].trim();
    if (s.includes("/") && !/\//.test("AC/DC") && s.length > 35) s = s.split("/")[0].trim();
    if (isGarbageFoundry(s)) return "";
    return s;
}

function extractBehanceUrl(text) {
    if (!text) return "";
    const m = String(text).match(/(?:https?:\/\/)?(?:www\.)?(?:behance\.net|be\.net)\/([a-z0-9_.-]+(?:\/[a-z0-9_.-]+)?)/i);
    if (!m) return "";
    const sub = m[1].replace(/[/?#].*$/, "");
    if (!sub || /^(gallery|search|for-you|assets|joblist)$/i.test(m[1].split("/")[0])) {
        const g = String(text).match(/(?:https?:\/\/)?(?:www\.)?behance\.net\/gallery\/\d+\/[a-z0-9_-]+/i);
        return g ? (g[0].startsWith("http") ? g[0] : `https://${g[0]}`) : "";
    }
    return `https://www.behance.net/${m[1].split("?")[0].replace(/\/+$/, "")}`;
}

function extractUrlDomainFoundry(url) {
    if (!url) return "";
    const low = String(url).toLowerCase();
    for (const [dom, name] of DOMAIN_TO_FOUNDRY) {
        if (low.includes(dom) && name) return name;
    }
    return "";
}

async function loadOrBuildVerifiedFoundries(cachePath, masterCat) {
    if (fs.existsSync(cachePath)) {
        try {
            const cached = JSON.parse(fs.readFileSync(cachePath, "utf8"));
            if (cached && cached.bySlug && Object.keys(cached.bySlug).length > 3000) {
                return cached;
            }
        } catch {}
    }

    const bySlug = {};
    const fontshareBySlug = {};

    const addEntry = (name, source, extra = {}) => {
        if (isGarbageFoundry(name)) return;
        const cleanName = String(name).replace(/\s+/g, " ").trim();
        const slug = slugifyFamilyKey(cleanName);
        if (!slug || slug.length < 2) return;
        const cur = bySlug[slug] || { name: cleanName, sources: [], uses: 0, url: "" };
        if (!cur.sources.includes(source)) cur.sources.push(source);
        if (extra.uses && extra.uses > cur.uses) cur.uses = extra.uses;
        if (extra.url && !cur.url) cur.url = extra.url;
        if (cleanName.length < cur.name.length || /[A-Z]/.test(cleanName)) {
            if (source === "FontsInUse" || !cur.name) cur.name = cleanName;
        }
        bySlug[slug] = cur;
    };

    // 1. Seed from master_foundry_catalog.json (4.5k MyFonts foundries)
    if (masterCat && Array.isArray(masterCat.foundryList)) {
        for (const f of masterCat.foundryList) {
            addEntry(f, "MyFonts");
        }
    }
    for (const name of Object.values(VEND_ID_MAP)) {
        addEntry(name, "OpenTypeRegistry");
    }

    // 2. Fetch FontsInUse /foundries directory cleanly in one request
    try {
        const r = await fetch("https://fontsinuse.com/foundries", {
            headers: { "User-Agent": UA },
            signal: AbortSignal.timeout(20000),
        });
        if (r.ok) {
            const html = await r.text();
            const rx = /href="(\/foundry\/\d+\/[^"]+)"[^>]*>([\s\S]{1,120}?)<\/a>(?:[^<]*<span[^>]*>\(([\d,]+)\)<\/span>)?/gi;
            let m;
            while ((m = rx.exec(html)) !== null) {
                const pathUrl = m[1];
                const rawLabel = m[2].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#039;/g, "'").trim();
                const uses = m[3] ? Number(m[3].replace(/,/g, "")) || 0 : 0;
                addEntry(rawLabel, "FontsInUse", {
                    uses,
                    url: `https://fontsinuse.com${pathUrl}`,
                });
            }
        }
    } catch (e) {
        console.warn("[verified_foundries] FontsInUse directory fetch warning:", e.message);
    }

    // 3. Fetch Fontshare catalog (Indian Type Foundry / Fontshare)
    try {
        let offset = 0;
        for (let page = 0; page < 4; page++) {
            const r = await fetch(`https://api.fontshare.com/v2/fonts?offset=${offset}&limit=100`, {
                headers: { "User-Agent": UA },
                signal: AbortSignal.timeout(12000),
            });
            if (!r.ok) break;
            const json = await r.json();
            const list = json?.fonts || [];
            for (const f of list) {
                const fSlug = slugifyFamilyKey(f.name || "");
                const foundryName = f.foundries?.[0]?.name || "Indian Type Foundry";
                if (fSlug) {
                    fontshareBySlug[fSlug] = { name: f.name, foundry: foundryName };
                }
                addEntry(foundryName, "Fontshare", { url: "https://www.fontshare.com/" });
            }
            if (!json.has_more || list.length === 0) break;
            offset += list.length;
        }
    } catch {}

    const payload = {
        builtAt: new Date().toISOString(),
        totalFoundries: Object.keys(bySlug).length,
        bySlug,
        fontshareBySlug,
    };

    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(payload));
    return payload;
}

function matchVerifiedFoundry(name, verifiedIndex) {
    if (!name || isGarbageFoundry(name)) return null;
    const slug = slugifyFamilyKey(name);
    if (!slug) return null;
    if (verifiedIndex?.bySlug?.[slug]) return verifiedIndex.bySlug[slug];
    const stripped = slug
        .replace(/-(type|foundry|studio|typefaces|fonts|design|collective)$/, "")
        .replace(/^(the|a)-/, "");
    if (stripped && verifiedIndex?.bySlug?.[stripped]) return verifiedIndex.bySlug[stripped];
    return null;
}

module.exports = {
    VEND_ID_MAP,
    isGarbageFoundry,
    cleanCopyrightOrEntity,
    extractBehanceUrl,
    extractUrlDomainFoundry,
    loadOrBuildVerifiedFoundries,
    matchVerifiedFoundry,
};
