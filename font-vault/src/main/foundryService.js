const fs = require("fs");
const path = require("path");
const paths = require("./paths");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CURATED_FOUNDRY_BIOS = {
    monotype: {
        name: "Monotype",
        description:
            "Founded in 1887 as Lanston Monotype, Monotype is one of the world's historic type foundries and creator of seminal typefaces including Times New Roman, Gill Sans, Futura Now, and Frutiger.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/monotype-foundry",
    },
    itc: {
        name: "ITC",
        description:
            "International Typeface Corporation (ITC), founded in New York in 1970 by Aaron Burns, Herb Lubalin, and Edward Rondthaler, pioneered expressive display and editorial type families such as Avant Garde Gothic, Garamond ITC, and Souvenir.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/itc-foundry",
    },
    linotype: {
        name: "Linotype",
        description:
            "Originating with Ottmar Mergenthaler's 1886 typesetting machine, Linotype curates landmark families including Helvetica, Neue Haas Grotesk, Palatino, Optima, and DIN.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/linotype-foundry",
    },
    "urw type foundry": {
        name: "URW Type Foundry",
        description:
            "Founded in Hamburg in 1971, URW pioneered digital Bézier curve font outlining (IKARUS) and maintains an extensive library of classic Latin and multilingual typefaces.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/urw-foundry",
    },
    adobe: {
        name: "Adobe",
        description:
            "Adobe Originals (launched in 1989 by Sumner Stone and Robert Slimbach) crafts high-precision multi-script typefaces including Garamond Premier, Minion, Myriad, and Adobe Arabic.",
        source: "Typography Reference",
        url: "https://fonts.adobe.com/foundries/adobe",
    },
    "google fonts": {
        name: "Google Fonts",
        description:
            "Google Fonts commissions and hosts open-source typefaces designed for cross-platform web, mobile, and editorial typography across Latin, Arabic, and global writing systems.",
        source: "Typography Reference",
        url: "https://fonts.google.com/",
    },
    "29lt": {
        name: "29LT",
        description:
            "29LT (29Letters) is an independent design and typography foundry led by Pascal Zoghbi, specializing in contemporary Arabic, Latin, and bilingual type systems for branding and editorial design.",
        source: "Typography Reference",
        url: "https://www.29lt.com/",
    },
    zetafonts: {
        name: "Zetafonts",
        description:
            "Zetafonts is an independent type foundry based in Florence, Italy, established in 2001 by Cosimo Lorenzo Pancini, Francesco Canovaro, and Debora Manetti, producing versatile display and editorial families.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/zetafonts-foundry",
    },
    "grilli type": {
        name: "Grilli Type",
        description:
            "Grilli Type is an independent Swiss type foundry founded in 2009 by Noël Leu and Thierry Blancpain in Lucerne, crafting expressive contemporary families such as GT America, GT Walsheim, and GT Super.",
        source: "Typography Reference",
        url: "https://www.grillitype.com/",
    },
    "pangram pangram": {
        name: "Pangram Pangram",
        description:
            "Pangram Pangram Foundry (founded by Mathieu Desjardins in Montreal) publishes trend-defining display, grotesque, and variable typefaces popular across branding and motion design.",
        source: "Typography Reference",
        url: "https://pangrampangram.com/",
    },
    dinamo: {
        name: "Dinamo",
        description:
            "ABCDinamo is a Swiss type foundry founded by Johannes Breyer and Fabian Harb, recognized for forward-looking variable display and grotesque families including ABC Whyte and Favorit.",
        source: "Typography Reference",
        url: "https://abcdinamo.com/",
    },
    microsoft: {
        name: "Microsoft",
        description:
            "Microsoft Typography produces core system, UI, and variable typefaces engineered for ClearType screen legibility and wide multilingual support including Segoe UI Variable, Bahnschrift, and Sitka.",
        source: "Typography Reference",
        url: "https://learn.microsoft.com/en-us/typography/",
    },
    "sakkal design": {
        name: "Sakkal Design",
        description:
            "Founded by calligrapher and typographer Dr. Mamoun Sakkal, Sakkal Design creates authentic Arabic calligraphic and modern editorial typefaces including Sakkal Majalla, Shilia, and Aldhabi.",
        source: "Typography Reference",
        url: "https://www.sakkal.com/",
    },
    boutros: {
        name: "Boutros",
        description:
            "Boutros International is a pioneering Arabic type house founded in 1972 by Mourad Boutros, known for bilingual branding, corporate Arabic typography, and calligraphic news faces.",
        source: "Typography Reference",
        url: "https://www.boutrostype.com/",
    },
    "dalton maag": {
        name: "Dalton Maag",
        description:
            "London-based international type foundry founded by Bruno Maag in 1991, designing bespoke corporate and multilingual font systems across Latin, Arabic, and global scripts.",
        source: "Typography Reference",
        url: "https://www.daltonmaag.com/",
    },
    "font bureau": {
        name: "Font Bureau",
        description:
            "Founded in 1989 by Roger Black and David Berlow, Font Bureau is a major American digital type studio behind iconic editorial and display families for publications and brands.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/font-bureau-foundry",
    },
    "hoefler & co.": {
        name: "Hoefler & Co.",
        description:
            "New York type foundry founded by Jonathan Hoefler, celebrated for precision editorial and display typefaces including Gotham, Mercury, Knockout, and Sentinel.",
        source: "Typography Reference",
        url: "https://www.typography.com/",
    },
    "khaled hosny": {
        name: "Khaled Hosny",
        description:
            "Arabic typographer and font engineer specializing in OpenType Arabic shaping and open-source classical & modern typefaces including Amiri, Aref Ruqaa, and Reem Kufi.",
        source: "Typography Reference",
        url: "https://github.com/aliftype",
    },
};

function getCacheFilePath() {
    const vp = paths.getPaths();
    return path.join(vp.VAULT_DATA_DIR, "foundry_cache.json");
}

function loadFoundryCache() {
    const file = getCacheFilePath();
    if (!fs.existsSync(file)) {
        return { foundries: {}, fonts: {}, myfontsCooldownUntil: 0 };
    }
    try {
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        return {
            foundries: raw.foundries || {},
            fonts: raw.fonts || {},
            myfontsCooldownUntil: Number(raw.myfontsCooldownUntil || 0),
        };
    } catch {
        return { foundries: {}, fonts: {}, myfontsCooldownUntil: 0 };
    }
}

function saveFoundryCache(cache) {
    const vp = paths.getPaths();
    paths.ensureDir(vp.VAULT_DATA_DIR);
    const file = getCacheFilePath();
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), "utf8");
    fs.renameSync(tmp, file);
}

function stripHtml(html) {
    return String(html || "")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<\/p>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, " ")
        .trim();
}

function slugifyHandle(name) {
    return String(name || "")
        .toLowerCase()
        .replace(/&/g, "and")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

async function fetchMyFontsFoundry(foundryName, cache) {
    if (Date.now() < Number(cache.myfontsCooldownUntil || 0)) return null;
    const slug = slugifyHandle(foundryName);
    if (!slug) return null;

    const handles = [`${slug}-foundry`, slug];
    for (const h of handles) {
        try {
            const url = `https://www.myfonts.com/collections/${h}.json`;
            const res = await fetch(url, {
                headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
                signal: AbortSignal.timeout(7000),
            });
            if (res.status === 429) {
                // Respect MyFonts rate-limit cleanly with a 10-minute cooldown
                cache.myfontsCooldownUntil = Date.now() + 10 * 60 * 1000;
                saveFoundryCache(cache);
                return null;
            }
            if (!res.ok) continue;
            const json = await res.json();
            const col = json?.collection;
            const bio = stripHtml(col?.body_html || "");
            if (col && bio.length >= 25) {
                return {
                    name: col.title || foundryName,
                    description: bio.slice(0, 750),
                    logoUrl: col.image?.src || null,
                    source: "MyFonts",
                    url: `https://www.myfonts.com/collections/${h}`,
                };
            }
        } catch {}
    }
    return null;
}

async function fetchWikipediaSummary(query) {
    if (!query) return null;
    try {
        const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=3&format=json&origin=*`;
        const srRes = await fetch(searchUrl, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(6000),
        });
        if (!srRes.ok) return null;
        const srJson = await srRes.json();
        const hits = srJson?.query?.search || [];
        const match = hits.find((h) => /type|font|foundry|typography|script|calligraph/i.test(`${h.title} ${h.snippet}`)) || hits[0];
        if (!match?.title) return null;

        const sumUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(match.title.replace(/ /g, "_"))}`;
        const sumRes = await fetch(sumUrl, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(6000),
        });
        if (!sumRes.ok) return null;
        const sumJson = await sumRes.json();
        if (sumJson?.extract && sumJson.extract.length >= 30 && /type|font|foundry|letter|design|script/i.test(sumJson.extract)) {
            return {
                title: sumJson.title,
                description: sumJson.extract.slice(0, 750),
                logoUrl: sumJson.thumbnail?.source || null,
                source: "Wikipedia",
                url: sumJson.content_urls?.desktop?.page || null,
            };
        }
    } catch {}
    return null;
}

let googleMetadataCache = null;
async function loadGoogleMetadataOnce() {
    if (googleMetadataCache) return googleMetadataCache;
    try {
        const res = await fetch("https://fonts.google.com/metadata/fonts", {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return null;
        const txt = await res.text();
        const parsed = JSON.parse(txt.replace(/^\)\]\}'\s*/, ""));
        googleMetadataCache = Array.isArray(parsed?.familyMetadataList) ? parsed.familyMetadataList : [];
        return googleMetadataCache;
    } catch {
        return null;
    }
}

/**
 * Fetches & permanently caches official foundry description + optional logo/link.
 * Lazy: only called on-demand when user opens a Foundry Page.
 */
async function getFoundryProfile(foundryName) {
    const clean = String(foundryName || "").trim();
    if (!clean) return { ok: false, error: "Foundry name missing." };
    const key = clean.toLowerCase();
    const cache = loadFoundryCache();

    // Return cached official web bio immediately if already stored (unless only placeholder)
    const cached = cache.foundries[key];
    if (cached && cached.source && cached.source !== "Fallback") {
        return { ok: true, profile: cached };
    }

    // 1. Try MyFonts official foundry collection JSON (with automatic 429 cooldown protection)
    const mf = await fetchMyFontsFoundry(clean, cache);
    if (mf) {
        cache.foundries[key] = { ...mf, fetchedAt: new Date().toISOString() };
        saveFoundryCache(cache);
        return { ok: true, profile: cache.foundries[key] };
    }

    // 2. Try curated built-in reference (instant, verified, reliable when MyFonts hits 429)
    const curated = CURATED_FOUNDRY_BIOS[key];
    if (curated) {
        cache.foundries[key] = { ...curated, logoUrl: null, fetchedAt: new Date().toISOString() };
        saveFoundryCache(cache);
        return { ok: true, profile: cache.foundries[key] };
    }

    // 3. Try Wikipedia summary for independent/historic type foundries
    const wiki = await fetchWikipediaSummary(`${clean} type foundry`);
    if (wiki) {
        cache.foundries[key] = {
            name: clean,
            description: wiki.description,
            logoUrl: wiki.logoUrl,
            source: "Wikipedia",
            url: wiki.url,
            fetchedAt: new Date().toISOString(),
        };
        saveFoundryCache(cache);
        return { ok: true, profile: cache.foundries[key] };
    }

    const fallback = {
        name: clean,
        description: `Typefaces published or manufactured by ${clean} in your local & connected libraries.`,
        logoUrl: null,
        source: "Local Library Metadata",
        url: null,
    };
    return { ok: true, profile: fallback };
}

/**
 * Fetches & caches an editorial font description lazily when viewing a font in the Detail Drawer.
 */
async function getFontEditorialBio(fam) {
    if (!fam) return { ok: false };
    const familyName = String(fam.family || "").trim();
    if (!familyName) return { ok: false };

    // 1. Prefer existing local OpenType description or clean FondFont prose
    if (fam.fontDescription && fam.fontDescription.length >= 20) {
        return { ok: true, description: fam.fontDescription, source: "OpenType Metadata" };
    }
    if (fam.source === "fondfont" && fam.caption && !/^FondFont Showcase ·\s*$/i.test(fam.caption)) {
        const cleanCap = String(fam.caption).split("\nDownload target:")[0].trim();
        if (cleanCap.length >= 20) {
            return { ok: true, description: cleanCap, source: "FondFont" };
        }
    }

    const key = familyName.toLowerCase();
    const cache = loadFoundryCache();
    if (cache.fonts[key]) {
        return { ok: true, ...cache.fonts[key] };
    }

    // 2. Check Google Fonts catalog metadata (designers + classification)
    const gfList = await loadGoogleMetadataOnce();
    if (gfList) {
        const gf = gfList.find((g) => String(g.family || "").toLowerCase() === key);
        if (gf) {
            const des = Array.isArray(gf.designers) && gf.designers.length ? gf.designers.join(", ") : "";
            const desc = `${gf.family} is a ${gf.category || "digital"} typeface${des ? ` designed by ${des}` : ""} available via Google Fonts.`;
            cache.fonts[key] = { description: desc, foundry: des || "Google Fonts", source: "Google Fonts", fetchedAt: new Date().toISOString() };
            saveFoundryCache(cache);
            return { ok: true, ...cache.fonts[key] };
        }
    }

    // 3. Check Wikipedia Typeface entry (e.g. "Helvetica", "Bahnschrift", "Garamond", "Amiri (typeface)")
    const wiki = await fetchWikipediaSummary(`${familyName} typeface`);
    if (wiki) {
        cache.fonts[key] = { description: wiki.description, source: "Wikipedia", url: wiki.url, fetchedAt: new Date().toISOString() };
        saveFoundryCache(cache);
        return { ok: true, ...cache.fonts[key] };
    }

    return { ok: false };
}

module.exports = {
    getFoundryProfile,
    getFontEditorialBio,
};
