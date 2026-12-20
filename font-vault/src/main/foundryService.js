const fs = require("fs");
const path = require("path");
const paths = require("./paths");
const { lookupCatalogEntry } = require("./foundryCatalog");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const TRUSTED_WEB_SOURCES = new Set([
    "MyFonts",
    "FontsInUse",
    "Wikipedia",
    "Typewolf",
    "Font Squirrel",
    "Google Fonts Official",
    "Google Fonts",
    "Adobe Fonts",
    "Typography Reference",
]);

const CURATED_FOUNDRY_BIOS = {
    monotype: {
        name: "Monotype",
        description:
            "Founded in 1887 as the Lanston Monotype Machine Company by Tolbert Lanston in Philadelphia, Monotype grew into one of the world's most influential type foundries and font technology companies.\n\nOver more than a century of type design, Monotype has published and preserved cornerstone typefaces including Times New Roman, Gill Sans, Frutiger, Futura Now, Helvetica Now, and extensive multilingual Arabic and Latin suites.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/monotype-foundry",
    },
    itc: {
        name: "ITC",
        description:
            "International Typeface Corporation (ITC) was founded in New York in 1970 by Aaron Burns, Herb Lubalin, and Edward Rondthaler as one of the first independent type licensing foundries.\n\nITC helped define editorial and advertising typography of the late 20th century with bold, high-x-height classics such as ITC Avant Garde Gothic, ITC Garamond, ITC Lubalin Graph, ITC Franklin Gothic, and ITC Souvenir.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/itc-foundry",
    },
    linotype: {
        name: "Linotype",
        description:
            "Tracing its heritage to Ottmar Mergenthaler's 1886 Linotype typesetting machine, Linotype became one of Europe's foremost type houses.\n\nIts library houses landmark 20th-century designs including Helvetica, Neue Haas Grotesk, Palatino, Optima, Univers, Frutiger, and DIN.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/linotype-foundry",
    },
    "urw type foundry": {
        name: "URW Type Foundry",
        description:
            "Founded in Hamburg in 1971 by Peter Karow and partners, URW (Unternehmensberatung Rubow Weber) pioneered digital outline font production with the IKARUS system.\n\nThe foundry maintains a vast digital catalog spanning classical text serifs, grotesques, display families, and multilingual scripts.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/urw-foundry",
    },
    adobe: {
        name: "Adobe",
        description:
            "Adobe Originals was established in 1989 by Sumner Stone, Carol Twombly, and Robert Slimbach to craft original digital typefaces of archival typographic quality.\n\nIts collection encompasses acclaimed multi-script families including Adobe Garamond, Minion, Myriad, Arno, Source Sans, and Adobe Arabic.",
        source: "Typography Reference",
        url: "https://fonts.adobe.com/foundries/adobe",
    },
    "google fonts": {
        name: "Google Fonts",
        description:
            "Google Fonts commissions, maintains, and distributes open-source typefaces designed for global web, mobile, and print typography.\n\nIts catalog spans Arabic, Latin, Devanagari, CJK, and variable font systems crafted by independent designers worldwide.",
        source: "Typography Reference",
        url: "https://fonts.google.com/",
    },
    "29lt": {
        name: "29LT",
        description:
            "29LT (29Letters) is an independent design and typography foundry led by Pascal Zoghbi, dedicated to creating and publishing multiscript typefaces with a focus on contemporary Arabic and Latin typography.\n\nIts families—including 29LT Bukra, 29LT Zarid, 29LT Riwaya, and 29LT Azer—are widely used across Middle Eastern branding, editorial publishing, and motion design.",
        source: "Typography Reference",
        url: "https://www.29lt.com/",
    },
    zetafonts: {
        name: "Zetafonts",
        description:
            "Zetafonts is an independent type foundry based in Florence, Italy, established in 2001 by Cosimo Lorenzo Pancini, Francesco Canovaro, and Debora Manetti.\n\nOver the years Zetafonts has produced a prolific portfolio of versatile display, sans, serif, and multi-script families—including Heading Now, Extenda, Lovelace, and Beatrice—alongside custom brand typefaces.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/zetafonts-foundry",
    },
    "grilli type": {
        name: "Grilli Type",
        description:
            "Grilli Type is an independent Swiss type foundry founded in 2009 by Noël Leu and Thierry Blancpain in Lucerne.\n\nKnown for meticulous Swiss craftsmanship with contemporary warmth, its families include GT America, GT Walsheim, GT Super, GT Sectra, and multiscript editions including GT America Arabic.",
        source: "Typography Reference",
        url: "https://www.grillitype.com/",
    },
    "pangram pangram": {
        name: "Pangram Pangram",
        description:
            "Pangram Pangram Foundry, founded by Mathieu Desjardins in Montreal, publishes contemporary display, grotesque, and variable typefaces tailored for graphic, branding, and motion designers.\n\nPopular releases include Neue Montreal, Editorial New, Monument Extended, and Formula Condensed.",
        source: "Typography Reference",
        url: "https://pangrampangram.com/",
    },
    dinamo: {
        name: "Dinamo",
        description:
            "ABCDinamo is a Swiss type foundry founded by Johannes Breyer and Fabian Harb, operating between Basel and Berlin.\n\nDinamo focuses on expressive variable display systems, technical grotesques, and bespoke brand typography such as ABC Whyte, Diatype, Favorit, and Marist.",
        source: "Typography Reference",
        url: "https://abcdinamo.com/",
    },
    microsoft: {
        name: "Microsoft",
        description:
            "Microsoft Typography designs and engineers core system UI, reading, and multilingual fonts optimized for ClearType and variable rendering across Windows and Office.\n\nKey releases include Segoe UI Variable, Bahnschrift, Sitka, Cascadia Code, and Arabic system faces.",
        source: "Typography Reference",
        url: "https://learn.microsoft.com/en-us/typography/",
    },
    "sakkal design": {
        name: "Sakkal Design",
        description:
            "Founded by renowned calligrapher and typographer Dr. Mamoun Sakkal, Sakkal Design specializes in authentic Arabic calligraphic and modern editorial type systems grounded in traditional Kufic, Naskh, Thuluth, and Diwani proportions.\n\nNotable typefaces include Sakkal Majalla, Aldhabi, Shilia, and Bustan.",
        source: "Typography Reference",
        url: "https://www.sakkal.com/",
    },
    boutros: {
        name: "Boutros",
        description:
            "Boutros International is a pioneering Arabic type house founded in 1972 by Mourad Boutros.\n\nFor over five decades Boutros has created bilingual corporate, newspaper, and calligraphic Arabic families bridging classic proportion with modern digital publishing.",
        source: "Typography Reference",
        url: "https://www.boutrostype.com/",
    },
    "dalton maag": {
        name: "Dalton Maag",
        description:
            "Founded in London by Bruno Maag in 1991, Dalton Maag is an international type studio specializing in bespoke corporate and global multiscript font families across Latin, Arabic, CJK, and Indic scripts.",
        source: "Typography Reference",
        url: "https://www.daltonmaag.com/",
    },
    "font bureau": {
        name: "Font Bureau",
        description:
            "Founded in 1989 by Roger Black and David Berlow, Font Bureau is a prominent American digital type studio recognized for high-performance editorial, newspaper, and display typography.",
        source: "Typography Reference",
        url: "https://www.myfonts.com/collections/font-bureau-foundry",
    },
    "hoefler & co.": {
        name: "Hoefler & Co.",
        description:
            "New York type foundry founded by Jonathan Hoefler, renowned for engineered editorial and display type systems including Gotham, Mercury, Knockout, Verlag, and Sentinel.",
        source: "Typography Reference",
        url: "https://www.typography.com/",
    },
    "khaled hosny": {
        name: "Khaled Hosny",
        description:
            "Arabic typographer and font engineer known for OpenType Arabic shaping tools and open-source classical & modern typefaces including Amiri, Aref Ruqaa, and Reem Kufi.",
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

function stripHtmlPreserveParagraphs(html) {
    return String(html || "")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
        .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
        .replace(/<header[\s\S]*?<\/header>/gi, " ")
        // Normalize raw source line wraps inside HTML before converting block tags to paragraph breaks
        .replace(/[\r\n]+/g, " ")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|div|li|h[1-6])>/gi, "\n\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&apos;|&#x27;|&#0*39;/gi, "'")
        .replace(/&rsquo;|&#8217;|&#x2019;/gi, "’")
        .replace(/&lsquo;|&#8216;|&#x2018;/gi, "‘")
        .replace(/&rdquo;|&#8221;|&#x201d;/gi, "”")
        .replace(/&ldquo;|&#8220;|&#x201c;/gi, "“")
        .replace(/&mdash;|&#8212;|&#x2014;/gi, "—")
        .replace(/&ndash;|&#8211;|&#x2013;/gi, "–")
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
            const cp = parseInt(hex, 16);
            return Number.isFinite(cp) && cp >= 32 ? String.fromCodePoint(cp) : "";
        })
        .replace(/&#(\d+);/g, (_, dec) => {
            const cp = parseInt(dec, 10);
            return Number.isFinite(cp) && cp >= 32 ? String.fromCodePoint(cp) : "";
        })
        .replace(/-->|<!--/g, " ")
        .replace(/[ \t]+/g, " ")
        .replace(/“\s+/g, "“")
        .replace(/\s+”/g, "”")
        // Strip stray FontsInUse inline footnote info markers ("” i ", ". i ")
        .replace(/([.”"'])\s+i\s+(?=[A-Z])/g, "$1 ")
        .replace(/\s+([,.;:!?])/g, "$1")
        .replace(/[ \t]*\n[ \t]*/g, "\n")
        .replace(/\n{2,}/g, "\n\n")
        .trim();
}

const CACHE_VERSION = 8;

function saveCachedFontBio(cache, key, record) {
    cache.fonts[key] = {
        ...record,
        v: CACHE_VERSION,
        fetchedAt: new Date().toISOString(),
    };
    saveFoundryCache(cache);
    return cache.fonts[key];
}

function isBadScrapedBio(text, targetName = "", { requireNameMatch = false } = {}) {
    const t = String(text || "").trim();
    if (!t || t.length < 40) return true;
    // Reject truncated meta/search snippets ending in "..." or "…"
    if (/(?:\.\.\.|…)$/.test(t)) return true;
    // Reject unfinished sentences lacking terminal punctuation
    if (!/[.!?"”'’)\u061f]$/.test(t)) return true;
    // Reject known site-wide boilerplate, footers, manifestos, truncated search snippets, and broken HTML comments
    if (
        /fonts in use is a collaborative project|uploading tool makes it simple|back in february 2009|our courses and membership|may well cost you a million dollars|published in the google fonts open-source library|just google|typewolf is an independent|350,000 unique visitors|sustainable side project|receive a commission|if you sign up for|contributed by|fonts here are handpicked|handpicked from sites like|behance,\s*dribbble|consider supporting|flawless typography|check out my|free download|click here|best free fonts|download\b[^.]{0,40}\bfor free|…\s*read more|\.\.\.\s*read more|cookies?|privacy\s+policy|terms\s+of\s+use|newsletter|subscribe|all\s+rights\s+reserved|skip\s+to\s+content|shopping\s+bag|add\s+to\s+cart|-->|<!--|&#x[0-9a-f]+;/i.test(
            t
        )
    ) {
        return true;
    }
    // Reject nav-menu / bullet dumps (e.g. many short lines without sentence punctuation)
    const lines = t.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 4) {
        const shortNoPunct = lines.filter((l) => l.length < 36 && !/[.!?]$/.test(l)).length;
        if (shortNoPunct / lines.length >= 0.55) return true;
    }
    // Require real prose (at least one sentence period or > 90 chars with spaces)
    if (!/[.!?]/.test(t) && t.length < 110) return true;
    if (requireNameMatch && targetName) {
        const norm = String(targetName).toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim();
        const words = norm.split(/\s+/).filter((w) => w.length >= 3);
        const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const hasWhole = (w) => new RegExp(`(?:^|[^a-z0-9\\u0600-\\u06ff])${esc(w)}(?:$|[^a-z0-9\\u0600-\\u06ff])`, "i").test(t);
        if (words.length > 0 && !hasWhole(norm) && !words.some(hasWhole)) {
            return true;
        }
    }
    return false;
}

async function fetchGoogleFontsOfficialDescription(familyName) {
    const slug = String(familyName || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (!slug || slug.length < 2) return null;
    for (const dir of ["ofl", "apache", "ufl"]) {
        try {
            const url = `https://raw.githubusercontent.com/google/fonts/main/${dir}/${slug}/DESCRIPTION.en_us.html`;
            const res = await fetch(url, {
                headers: { "User-Agent": USER_AGENT },
                signal: AbortSignal.timeout(4500),
            });
            if (!res.ok) continue;
            const raw = await res.text();
            let clean = stripHtmlPreserveParagraphs(raw)
                // Strip "To contribute, see github.com/..." or standalone repo links
                .replace(/\n*To contribute,?\s*(?:please\s*)?see[\s\S]*?(?:github\.com|gitlab\.com)\/\S+[\s\S]*$/i, "")
                .replace(/\n*(?:https?:\/\/)?(?:github\.com|gitlab\.com)\/[^\s]+/gi, "")
                .replace(/\n{2,}/g, "\n\n")
                .trim();
            if (clean && clean.length >= 60 && !isBadScrapedBio(clean, familyName, { requireNameMatch: false })) {
                return {
                    description: clean.slice(0, 6000),
                    source: "Google Fonts Official",
                    url: `https://fonts.google.com/specimen/${encodeURIComponent(familyName.replace(/\s+/g, "+"))}`,
                };
            }
        } catch {}
    }
    return null;
}

async function fetchTypewolfBio(familyName) {
    const slug = slugifyHandle(familyName);
    if (!slug) return null;
    try {
        const url = `https://www.typewolf.com/${slug}`;
        const res = await fetch(url, {
            headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
            signal: AbortSignal.timeout(5500),
        });
        if (!res.ok) return null;
        const html = await res.text();
        const paragraphs = (html.match(/<p[^>]*>[\s\S]{55,1800}?<\/p>/gi) || [])
            .map((p) => stripHtmlPreserveParagraphs(p))
            .filter(
                (t) =>
                    t.length >= 55 &&
                    !/download\s+.*\bzip\b|typography master course|flawless type|get\s+.*\bfont\b|sign up|newsletter/i.test(t) &&
                    !isBadScrapedBio(t, familyName, { requireNameMatch: false })
            );
        if (paragraphs.length > 0 && paragraphs[0].toLowerCase().includes(familyName.toLowerCase())) {
            return {
                description: paragraphs.slice(0, 4).join("\n\n").slice(0, 5000),
                source: "Typewolf",
                url,
            };
        }
    } catch {}
    return null;
}

async function fetchFontSquirrelBio(familyName) {
    const slug = slugifyHandle(familyName);
    if (!slug) return null;
    try {
        const url = `https://www.fontsquirrel.com/fonts/${slug}`;
        const res = await fetch(url, {
            headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
            signal: AbortSignal.timeout(5500),
        });
        if (!res.ok) return null;
        const html = await res.text();
        const paragraphs = (html.match(/<p[^>]*>[\s\S]{55,1800}?<\/p>/gi) || [])
            .map((p) => stripHtmlPreserveParagraphs(p))
            .filter(
                (t) =>
                    t.length >= 55 &&
                    !/font\s+squirrel|webfont\s+generator|license\s+faq|sign\s+in|cookies/i.test(t) &&
                    !isBadScrapedBio(t, familyName, { requireNameMatch: true })
            );
        if (paragraphs.length > 0) {
            return {
                description: paragraphs.slice(0, 4).join("\n\n").slice(0, 5000),
                source: "Font Squirrel",
                url,
            };
        }
    } catch {}
    return null;
}

function slugifyHandle(name) {
    return String(name || "")
        .toLowerCase()
        .replace(/&/g, "and")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function titleMatchesExactly(candidateTitle, query) {
    const a = String(candidateTitle || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim();
    const b = String(query || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim();
    if (!a || !b) return false;
    if (a === b) return true;
    if (!a.startsWith(b + " ")) return false;
    const suffix = a.slice(b.length).trim();
    return /^(pro|std|lt|mt|itc|sans|serif|mono|display|text|variable|vf|complete|family|typeface|arabic|narrow|condensed|extended|foundry|type|std|next|now|\(typeface\))(?:\s|$)/i.test(
        suffix
    );
}

function cleanMyFontsBio(rawHtml) {
    return stripHtmlPreserveParagraphs(rawHtml)
        .replace(/\n*(?:Featured in|Designers?|Foundry|MyFonts debut|Licensing Options):[\s\S]*$/i, "")
        .replace(/\n*The Premium Foundry page can be viewed Here\.?/gi, "")
        .replace(/\n{2,}/g, "\n\n")
        .trim();
}

async function fetchMyFontsViaSuggest(query, cache, { isFoundry = false, foundryHint = "" } = {}) {
    if (Date.now() < Number(cache.myfontsCooldownUntil || 0)) return null;
    try {
        const sUrl = `https://www.myfonts.com/search/suggest.json?q=${encodeURIComponent(query)}&resources[type]=collection`;
        const sr = await fetch(sUrl, { headers: { "User-Agent": UA_MF(), Accept: "application/json" }, signal: AbortSignal.timeout(7000) });
        if (sr.status === 429) {
            cache.myfontsCooldownUntil = Date.now() + 10 * 60 * 1000;
            saveFoundryCache(cache);
            return null;
        }
        if (!sr.ok) return null;
        const sj = await sr.json();
        const cols = sj?.resources?.results?.collections || [];
        const fSlug = slugifyHandle(foundryHint);

        const ranked = cols
            .filter((c) => titleMatchesExactly(c.title, query))
            .map((c) => {
                const titleLow = String(c.title || "").toLowerCase().trim();
                const handleLow = String(c.handle || "").toLowerCase();
                const body = cleanMyFontsBio(c.body || "");
                let score = titleLow === query.toLowerCase().trim() ? 60 : 30;
                if (isFoundry) {
                    if (handleLow.endsWith("-foundry")) score += 40;
                    if (/-font-/.test(handleLow)) score -= 50;
                } else {
                    if (/-font-/.test(handleLow)) score += 20;
                    if (fSlug && handleLow.includes(fSlug)) score += 25;
                }
                if (body.length >= 60) score += 20;
                return { c, body, score };
            })
            .filter((x) => x.score >= 30 && !isBadScrapedBio(x.body, query, { requireNameMatch: false }))
            .sort((a, b) => b.score - a.score);

        if (ranked.length > 0) {
            const best = ranked[0].c;
            const cr = await fetch(`https://www.myfonts.com/collections/${best.handle}.json`, {
                headers: { "User-Agent": UA_MF(), Accept: "application/json" },
                signal: AbortSignal.timeout(7000),
            });
            if (cr.ok) {
                const cj = await cr.json();
                const col = cj?.collection;
                const full = cleanMyFontsBio(col?.description || col?.body_html || ranked[0].body);
                if (full.length >= 50 && !isBadScrapedBio(full, query, { requireNameMatch: false })) {
                    return {
                        name: col?.title || query,
                        handle: best.handle,
                        logoUrl: col?.image?.src || null,
                        description: full.slice(0, 8000),
                        source: "MyFonts",
                        url: `https://www.myfonts.com/collections/${best.handle}`,
                    };
                }
            }
            return {
                name: best.title || query,
                handle: best.handle,
                logoUrl: null,
                description: ranked[0].body.slice(0, 8000),
                source: "MyFonts",
                url: `https://www.myfonts.com/collections/${best.handle}`,
            };
        }
    } catch {}
    return null;
}

function UA_MF() {
    return USER_AGENT;
}

async function fetchMyFontsFoundry(foundryName, cache) {
    return await fetchMyFontsViaSuggest(foundryName, cache, { isFoundry: true });
}

async function fetchMyFontsFontBio(familyName, foundryName, cache) {
    const mf = await fetchMyFontsViaSuggest(familyName, cache, { isFoundry: false, foundryHint: foundryName });
    if (!mf) return null;
    const fMatch = String(mf.handle || "").match(/-font-(.+)$/i);
    const inferredFoundry = fMatch ? fMatch[1].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "";
    return {
        description: mf.description,
        foundry: foundryName || inferredFoundry,
        source: "MyFonts",
        url: mf.url,
    };
}

async function fetchFontsInUseBio(query, kind = "foundry") {
    if (!query) return null;
    try {
        const srRes = await fetch(`https://fontsinuse.com/search?terms=${encodeURIComponent(query)}`, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(7000),
        });
        if (!srRes.ok) return null;
        const html = await srRes.text();
        const rx = kind === "foundry" ? /\/foundr(?:y|ies)\/\d+\/[^"'\s<]+/gi : /\/typefaces?\/\d+\/[^"'\s<]+/gi;
        const hits = Array.from(new Set(html.match(rx) || []));
        const cleanQ = slugifyHandle(query);
        const bestPath = hits.find((p) => p.toLowerCase().includes(cleanQ));
        if (!bestPath) return null;

        const pageRes = await fetch(`https://fontsinuse.com${bestPath}`, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(7000),
        });
        if (!pageRes.ok) return null;
        const pageHtml = await pageRes.text();

        const pTags = (pageHtml.match(/<p[^>]*>[\s\S]{45,1500}?<\/p>/gi) || [])
            .map((p) => stripHtmlPreserveParagraphs(p))
            .filter(
                (t) =>
                    t.length >= 45 &&
                    !/Contributed by|FontsInUse|cookies|privacy|log in|sign up/i.test(t)
            );
        const metaDesc = stripHtmlPreserveParagraphs(
            pageHtml.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1] || ""
        ).replace(/^Fonts from the foundry [“"][^”"]+[”"] in use\.?\s*/i, "");

        const fullBio = pTags.length > 0 ? pTags.slice(0, 8).join("\n\n") : metaDesc;
        if (fullBio && fullBio.length >= 60) {
            return {
                description: fullBio.slice(0, 8000),
                source: "FontsInUse",
                url: `https://fontsinuse.com${bestPath}`,
            };
        }
    } catch {}
    return null;
}

async function fetchWikipediaFullBio(query, { anyMatch = false, preferTitle = "" } = {}) {
    if (!query) return null;
    try {
        const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=4&format=json&origin=*`;
        const srRes = await fetch(searchUrl, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(6000),
        });
        if (!srRes.ok) return null;
        const srJson = await srRes.json();
        const hits = srJson?.query?.search || [];
        const ptLow = String(preferTitle || "").toLowerCase().trim();
        const match =
            (ptLow && hits.find((h) => titleMatchesExactly(h.title, ptLow))) ||
            (!ptLow && hits.find((h) => /typeface|type\s*foundry|type\s*designer|font|typography|calligraph/i.test(`${h.title} ${h.snippet}`))) ||
            (anyMatch && !ptLow ? hits[0] : null);
        if (!match?.title) return null;

        // Fetch full introductory prose (not truncated 1-sentence REST summary!)
        const extractUrl = `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(match.title)}&prop=extracts|pageimages|info&inprop=url&exintro=1&explaintext=1&pithumbsize=400&format=json&origin=*`;
        const exRes = await fetch(extractUrl, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(6500),
        });
        if (!exRes.ok) return null;
        const exJson = await exRes.json();
        const page = Object.values(exJson?.query?.pages || {})[0];
        const text = String(page?.extract || "").trim();
        if (text.length >= 60 && /type|font|foundry|letter|design|script|software|programmer/i.test(text)) {
            return {
                title: page.title,
                description: text.slice(0, 8000),
                logoUrl: page.thumbnail?.source || null,
                source: "Wikipedia",
                url: page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(match.title.replace(/ /g, "_"))}`,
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
 * Fetches & permanently caches full official foundry bio + logo/url.
 * Prefers trusted web sources (MyFonts -> FontsInUse -> Wikipedia -> Curated Reference) over generic fallback.
 */
async function fetchAdobeFoundryMedia(foundryName) {
    const slug = slugifyHandle(foundryName);
    if (!slug) return null;
    for (const h of [slug, `${slug}-type`, `${slug}-foundry`]) {
        try {
            const res = await fetch(`https://fonts.adobe.com/foundries/${h}`, {
                headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
                signal: AbortSignal.timeout(5500),
            });
            if (!res.ok) continue;
            const html = await res.text();
            const bgMatch =
                html.match(/<img[^>]+src=["']([^"']+)["'][^>]*class=["'][^"']*foundry-info--background-image/i)?.[1] ||
                html.match(/class=["'][^"']*foundry-info--background-image[^"']*["'][^>]*src=["']([^"']+)["']/i)?.[1] ||
                "";
            const bannerUrl = bgMatch && !/default_foundry_background/i.test(bgMatch) ? bgMatch : null;
            let logoUrl = html.match(/<foundry-logo[^>]+image-url=["']([^"']+)["']/i)?.[1] || null;
            if (logoUrl && !/\.(png|jpe?g|webp|svg)(\?|$)/i.test(logoUrl)) {
                try {
                    const lr = await fetch(logoUrl, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(4000) });
                    if (lr.ok) {
                        const buf = Buffer.from(await lr.arrayBuffer());
                        const head = buf.slice(0, 64).toString("utf8").trim();
                        if (head.startsWith("<svg") || head.startsWith("<?xml")) {
                            logoUrl = `data:image/svg+xml;base64,${buf.toString("base64")}`;
                        } else if (buf[0] === 0x89 && buf[1] === 0x50) {
                            logoUrl = `data:image/png;base64,${buf.toString("base64")}`;
                        } else if (buf.slice(0, 4).toString("ascii") === "RIFF") {
                            logoUrl = `data:image/webp;base64,${buf.toString("base64")}`;
                        }
                    }
                } catch {}
            }
            if (bannerUrl || logoUrl) {
                return { bannerUrl, logoUrl };
            }
        } catch {}
    }
    return null;
}

let bingMediaCooldownUntil = 0;
async function fetchBingFoundryImage(foundryName, kind = "logo") {
    if (Date.now() < bingMediaCooldownUntil) return null;
    const clean = String(foundryName || "").trim();
    if (!clean) return null;
    const q = kind === "banner"
        ? `"${clean}" type foundry banner specimen`
        : `"${clean}" type foundry logo`;
    try {
        const url = `https://www.bing.com/images/search?q=${encodeURIComponent(q)}&first=1`;
        const res = await fetch(url, {
            headers: { "User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9" },
            signal: AbortSignal.timeout(5500),
        });
        if (res.status === 429 || res.status === 403) {
            bingMediaCooldownUntil = Date.now() + 10 * 60 * 1000;
            return null;
        }
        if (!res.ok) return null;
        const html = await res.text();
        const slug = slugifyHandle(clean);
        const slugCompact = slug.replace(/-/g, "");
        const candidates = [];
        for (const m of html.matchAll(/murl&quot;:&quot;(https?:\/\/[^&"]+)&quot;/gi)) {
            const imgUrl = m[1].replace(/\\u002f/gi, "/");
            if (/ebayimg|amazon|walmart|shutterstock|istockphoto|alamy|123rf|dreamstime|depositphotos|vecteezy|freepik|pinterest|facebook\.com|instagram\.com|favicon|gray508|enemasupply/i.test(imgUrl)) {
                continue;
            }
            let score = 0;
            const isTrustedHost = /myfonts\.com|fonts\.adobe\.com|assets\.fonts\.adobe\.com|fontsinuse\.com|behance\.net|typekit\.net/i.test(imgUrl);
            const hasSlug = slugCompact.length >= 3 && imgUrl.toLowerCase().includes(slugCompact);
            if (isTrustedHost) score += 30;
            if (hasSlug) score += 25;
            if (kind === "logo" && /logo|avatar|icon|mark|profile/i.test(imgUrl)) score += 20;
            if (kind === "banner" && /banner|hero|cover|header|specimen|poster/i.test(imgUrl)) score += 20;
            if ((isTrustedHost || hasSlug) && score >= 35) candidates.push({ imgUrl, score });
        }
        candidates.sort((a, b) => b.score - a.score);
        return candidates[0]?.imgUrl || null;
    } catch {}
    return null;
}

async function enrichFoundryMedia(foundryName, existingLogo = null, existingBanner = null) {
    let logoUrl = existingLogo || null;
    let bannerUrl = existingBanner || null;
    if (!logoUrl || !bannerUrl) {
        const adobe = await fetchAdobeFoundryMedia(foundryName);
        if (adobe) {
            if (!logoUrl && adobe.logoUrl) logoUrl = adobe.logoUrl;
            if (!bannerUrl && adobe.bannerUrl) bannerUrl = adobe.bannerUrl;
        }
    }
    if (!logoUrl) logoUrl = await fetchBingFoundryImage(foundryName, "logo");
    if (!bannerUrl) bannerUrl = await fetchBingFoundryImage(foundryName, "banner");
    return { logoUrl, bannerUrl };
}

async function getFoundryLogoFast(foundryName) {
    const clean = String(foundryName || "").trim();
    if (!clean) return { ok: false };
    const key = clean.toLowerCase();
    const cache = loadFoundryCache();
    const cached = cache.foundries[key];
    if (cached && cached.logoUrl && Number(cached.v || 0) >= CACHE_VERSION) return { ok: true, logoUrl: cached.logoUrl };
    if (cached && cached.logoCheckedAt && Number(cached.v || 0) >= CACHE_VERSION && Date.now() - Number(cached.logoCheckedAt) < 7 * 24 * 60 * 60 * 1000) {
        return { ok: true, logoUrl: null };
    }
    const adobe = await fetchAdobeFoundryMedia(clean).catch(() => null);
    let logoUrl = adobe?.logoUrl || null;
    if (!logoUrl) {
        const mf = await fetchMyFontsFoundry(clean, cache).catch(() => null);
        logoUrl = mf?.logoUrl || null;
    }
    if (!logoUrl) logoUrl = await fetchBingFoundryImage(clean, "logo");
    cache.foundries[key] = {
        ...(cached || { name: clean, description: "", isGeneric: true, source: "Local Library Metadata", url: null }),
        v: CACHE_VERSION,
        logoUrl: logoUrl || null,
        bannerUrl: adobe?.bannerUrl || cached?.bannerUrl || null,
        logoCheckedAt: Date.now(),
    };
    saveFoundryCache(cache);
    return { ok: true, logoUrl: logoUrl || null };
}

async function getFoundryProfile(foundryName, { forceWeb = false } = {}) {
    const clean = String(foundryName || "").trim();
    if (!clean) return { ok: false, error: "Foundry name missing." };
    const key = clean.toLowerCase();
    const cache = loadFoundryCache();

    const cached = cache.foundries[key];
    const cacheFresh = cached && Number(cached.v || 0) >= CACHE_VERSION;
    const prevLogo = cacheFresh ? cached.logoUrl : null;
    const prevBanner = cacheFresh ? cached.bannerUrl : null;
    if (
        !forceWeb &&
        cacheFresh &&
        TRUSTED_WEB_SOURCES.has(cached.source) &&
        !isBadScrapedBio(cached.description, clean, { requireNameMatch: false }) &&
        !/typefaces manufactured or designed by/i.test(String(cached.description || "")) &&
        String(cached.description || "").length >= 100
    ) {
        return { ok: true, profile: cached };
    }

    // 1. Built-in Curated Reference (instant, rich multi-paragraph)
    const curated = CURATED_FOUNDRY_BIOS[key];
    if (curated && curated.description.length >= 160) {
        const media = await enrichFoundryMedia(clean, prevLogo, prevBanner);
        cache.foundries[key] = { ...curated, ...media, v: CACHE_VERSION, fetchedAt: new Date().toISOString() };
        saveFoundryCache(cache);
        return { ok: true, profile: cache.foundries[key] };
    }

    // 2. MyFonts official foundry collection JSON
    const mf = await fetchMyFontsFoundry(clean, cache);
    if (mf) {
        const media = await enrichFoundryMedia(clean, mf.logoUrl || prevLogo, prevBanner);
        cache.foundries[key] = { ...mf, ...media, v: CACHE_VERSION, fetchedAt: new Date().toISOString() };
        saveFoundryCache(cache);
        return { ok: true, profile: cache.foundries[key] };
    }

    // 3. FontsInUse commercial & indie foundry profile
    const fiu = await fetchFontsInUseBio(clean, "foundry");
    if (fiu && !isBadScrapedBio(fiu.description, clean, { requireNameMatch: false })) {
        const media = await enrichFoundryMedia(clean, prevLogo, prevBanner);
        cache.foundries[key] = {
            v: CACHE_VERSION,
            name: clean,
            description: fiu.description,
            ...media,
            source: "FontsInUse",
            url: fiu.url,
            fetchedAt: new Date().toISOString(),
        };
        saveFoundryCache(cache);
        return { ok: true, profile: cache.foundries[key] };
    }

    // 4. Wikipedia Full Extract API (exact/direct name first, then foundry/designer)
    const wiki =
        (await fetchWikipediaFullBio(clean, { preferTitle: clean })) ||
        (await fetchWikipediaFullBio(`${clean} type foundry`, { preferTitle: clean })) ||
        (await fetchWikipediaFullBio(`${clean} type designer`, { preferTitle: clean }));
    if (wiki) {
        const media = await enrichFoundryMedia(clean, wiki.logoUrl || prevLogo, prevBanner);
        cache.foundries[key] = {
            v: CACHE_VERSION,
            name: clean,
            description: wiki.description,
            ...media,
            source: "Wikipedia",
            url: wiki.url,
            fetchedAt: new Date().toISOString(),
        };
        saveFoundryCache(cache);
        return { ok: true, profile: cache.foundries[key] };
    }

    if (curated) {
        const media = await enrichFoundryMedia(clean, prevLogo, prevBanner);
        cache.foundries[key] = { ...curated, ...media, v: CACHE_VERSION, fetchedAt: new Date().toISOString() };
        saveFoundryCache(cache);
        return { ok: true, profile: cache.foundries[key] };
    }

    const media = await enrichFoundryMedia(clean, prevLogo, prevBanner);
    return {
        ok: true,
        profile: {
            name: clean,
            description: "",
            isGeneric: true,
            ...media,
            source: "Local Library Metadata",
            url: null,
        },
    };
}

async function fetchOfficialPageFullBio(pageUrl, sourceLabel = "Official Foundry", targetName = "") {
    if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return null;
    try {
        const res = await fetch(pageUrl, {
            headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" },
            signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return null;
        const html = await res.text();
        if (!html) return null;
        const paragraphs = (html.match(/<p[^>]*>[\s\S]{45,2400}?<\/p>/gi) || [])
            .map((p) => stripHtmlPreserveParagraphs(p))
            .filter((t) => !isBadScrapedBio(t, targetName, { requireNameMatch: false }));
        // Dedupe repeated paragraphs
        const unique = [];
        const seen = new Set();
        for (const p of paragraphs) {
            const k = p.toLowerCase().slice(0, 80);
            if (seen.has(k)) continue;
            seen.add(k);
            unique.push(p);
            if (unique.length >= 6) break;
        }
        const metaDesc = stripHtmlPreserveParagraphs(
            html.match(/<meta[^>]+(?:name=["']description["']|property=["']og:description["'])[^>]+content=["']([^"']+)["']/i)?.[1] || ""
        );
        const fullText = unique.length > 0 ? unique.join("\n\n") : metaDesc;
        if (
            fullText &&
            !isBadScrapedBio(fullText, targetName, { requireNameMatch: Boolean(targetName) }) &&
            /\b(font|fonts|typeface|typography|type\s+design|foundry|glyph|letterform|sans-serif|serif|italic|variable\s+font|arabic\s+type|calligraph)/i.test(
                fullText
            )
        ) {
            return {
                description: fullText.slice(0, 6000),
                source: sourceLabel,
                url: pageUrl,
            };
        }
    } catch {}
    return null;
}

/**
 * Fetches & caches full font description preferring trusted web sources BEFORE falling back to local headers.
 */
async function getFontEditorialBio(fam, { forceWeb = false, skipSlowMyFonts = false } = {}) {
    if (!fam) return { ok: false };
    const familyName = String(fam.family || "").trim();
    if (!familyName) return { ok: false };
    const key = familyName.toLowerCase();
    const cache = loadFoundryCache();

    // If family already has a substantial trusted web bio saved directly on its DB record, return immediately
    if (
        !forceWeb &&
        fam.fontDescription &&
        TRUSTED_WEB_SOURCES.has(fam.fontDescriptionSource) &&
        !isBadScrapedBio(fam.fontDescription, familyName, { requireNameMatch: true }) &&
        fam.fontDescription.length >= 160
    ) {
        return {
            ok: true,
            description: fam.fontDescription,
            foundry: fam.foundry || "",
            source: fam.fontDescriptionSource,
        };
    }

    const cached = cache.fonts[key];
    const hasGithubUrl = cached && /(?:github|gitlab)\.com\//i.test(String(cached.description || ""));
    if (
        !forceWeb &&
        cached &&
        Number(cached.v || 0) >= CACHE_VERSION &&
        !hasGithubUrl &&
        !isBadScrapedBio(cached.description, familyName, { requireNameMatch: true }) &&
        String(cached.description || "").length >= 120
    ) {
        return { ok: true, ...cached };
    }

    const isArabicFont = Boolean(
        fam.supports_arabic ||
            (Array.isArray(fam.scripts) && fam.scripts.some((s) => /arab/i.test(s))) ||
            fam.script === "AR" ||
            fam.script === "AR/EN"
    );
    const hasGoogleMirror =
        Array.isArray(fam.mirrors) &&
        fam.mirrors.some((m) => /google/i.test(`${m?.source || ""} ${m?.url || ""} ${m?.pageUrl || ""}`));
    const isAmbiguousArabicHit = (txt) => {
        if (!isArabicFont) return false;
        const low = String(txt || "").toLowerCase();
        const looksLikeOldMac = /macintosh|mac in 1984|bitmap font|dogcow|susan kare/.test(low);
        if (!looksLikeOldMac) return false;
        const designerHint = String(fam.designer || "").toLowerCase().trim();
        const foundryHint = String(fam.foundry || "").toLowerCase().trim();
        return !low.includes("arabic") && !(designerHint && low.includes(designerHint)) && !(foundryHint && low.includes(foundryHint));
    };

    // 1. Direct official FontsInUse typeface URL if attached to the font
    if (fam.fontsInUseUrl && /fontsinuse\.com\/typefaces\/\d+\//i.test(fam.fontsInUseUrl)) {
        const directFiu = await fetchOfficialPageFullBio(fam.fontsInUseUrl, "FontsInUse", familyName);
        if (directFiu && directFiu.description.length >= 100 && !isAmbiguousArabicHit(directFiu.description)) {
            return { ok: true, ...saveCachedFontBio(cache, key, directFiu) };
        }
    }

    // 1B. For Arabic or Google Fonts families, prefer Google Fonts Official DESCRIPTION before ambiguous scrapers (prevents e.g. Cairo -> 1984 Mac dogcow)
    if (isArabicFont || hasGoogleMirror) {
        const gfEarly = await fetchGoogleFontsOfficialDescription(familyName);
        if (gfEarly) {
            return { ok: true, ...saveCachedFontBio(cache, key, gfEarly) };
        }
    }

    // 2. MyFonts full collection description
    if (!skipSlowMyFonts) {
        const mf = await fetchMyFontsFontBio(familyName, fam.foundry || "", cache);
        if (mf && !isBadScrapedBio(mf.description, familyName, { requireNameMatch: true }) && !isAmbiguousArabicHit(mf.description)) {
            return { ok: true, ...saveCachedFontBio(cache, key, mf) };
        }
    }

    // 3. FontsInUse typeface page full prose
    const fiu = await fetchFontsInUseBio(familyName, "typeface");
    if (fiu && !isBadScrapedBio(fiu.description, familyName, { requireNameMatch: true }) && !isAmbiguousArabicHit(fiu.description)) {
        return {
            ok: true,
            ...saveCachedFontBio(cache, key, { description: fiu.description, source: "FontsInUse", url: fiu.url }),
        };
    }

    // 4. Wikipedia Full Extract API (check "(typeface)", "typeface", and "font" in order)
    const wiki =
        (await fetchWikipediaFullBio(`${familyName} (typeface)`)) ||
        (await fetchWikipediaFullBio(`${familyName} typeface`)) ||
        (await fetchWikipediaFullBio(`${familyName} font`));
    if (wiki && !isBadScrapedBio(wiki.description, familyName, { requireNameMatch: true }) && !isAmbiguousArabicHit(wiki.description)) {
        return {
            ok: true,
            ...saveCachedFontBio(cache, key, { description: wiki.description, source: "Wikipedia", url: wiki.url }),
        };
    }

    // 5. Typewolf editorial review
    const tw = await fetchTypewolfBio(familyName);
    if (tw && !isAmbiguousArabicHit(tw.description)) {
        return { ok: true, ...saveCachedFontBio(cache, key, tw) };
    }

    // 6. Font Squirrel editorial bio
    const fsq = await fetchFontSquirrelBio(familyName);
    if (fsq && !isAmbiguousArabicHit(fsq.description)) {
        return { ok: true, ...saveCachedFontBio(cache, key, fsq) };
    }

    // 7. Google Fonts Official DESCRIPTION.en_us.html (with GitHub links stripped)
    const gfOfficial = await fetchGoogleFontsOfficialDescription(familyName);
    if (gfOfficial) {
        return { ok: true, ...saveCachedFontBio(cache, key, gfOfficial) };
    }

    // 8. Mirror editorial pages attached to the font (e.g. fondfont.com)
    if (Array.isArray(fam.mirrors) && fam.mirrors.length > 0) {
        for (const m of fam.mirrors) {
            const mUrl = m?.pageUrl || m?.url;
            if (!mUrl || /vk\.com|vk\.ru|\.zip|\.rar|\.7z/i.test(mUrl)) continue;
            const mRes = await fetchOfficialPageFullBio(mUrl, m?.sourceLabel || m?.source || "Catalog Source", familyName);
            if (mRes && !isBadScrapedBio(mRes.description, familyName, { requireNameMatch: true }) && !isAmbiguousArabicHit(mRes.description)) {
                return { ok: true, ...saveCachedFontBio(cache, key, mRes) };
            }
        }
    }

    // 5. Official font-specific page ONLY if URL contains the font's slug (never scrape foundry homepages for a font bio!)
    const famSlug = slugifyHandle(familyName);
    if (
        fam.foundryUrl &&
        famSlug &&
        fam.foundryUrl.toLowerCase().includes(famSlug) &&
        !/fontsinuse\.com|instagram\.com|facebook\.com|vk\.com|vk\.ru|twitter\.com|x\.com/i.test(fam.foundryUrl)
    ) {
        const official = await fetchOfficialPageFullBio(fam.foundryUrl, "Official Foundry", familyName);
        if (official && official.description.length >= 80 && !isAmbiguousArabicHit(official.description)) {
            return { ok: true, ...saveCachedFontBio(cache, key, official) };
        }
    }

    // 5B. Bing Web Search editorial snippet fallback for indie/commercial fonts
    try {
        const q = fam.foundry ? `"${familyName}" "${fam.foundry}" font typeface` : `"${familyName}" font typeface`;
        const bRes = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}`, {
            headers: { "User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9" },
            signal: AbortSignal.timeout(5500),
        });
        if (bRes.ok) {
            const bHtml = await bRes.text();
            const snips = [];
            for (const m of bHtml.matchAll(/<p[^>]*class="b_lineclamp[^"]*"[^>]*>([\s\S]{50,600}?)<\/p>/gi)) {
                const txt = stripHtmlPreserveParagraphs(m[1]).replace(/^\d{1,2}\s+\w+\s+\d{4}\s*·\s*/i, "");
                if (
                    txt.length >= 55 &&
                    !isBadScrapedBio(txt, familyName, { requireNameMatch: true }) &&
                    !isAmbiguousArabicHit(txt) &&
                    !/youtube|upload original content|share it all with friends/i.test(txt) &&
                    /\b(font|typeface|typography|design|weight|style|family|serif|sans|arabic|script)\b/i.test(txt)
                ) {
                    snips.push(txt);
                }
                if (snips.length >= 2) break;
            }
            if (snips.length > 0) {
                const desc = snips.join("\n\n").slice(0, 4000);
                return { ok: true, ...saveCachedFontBio(cache, key, { description: desc, source: "Web Reference" }) };
            }
        }
    } catch {}

    // 6. Google Fonts designer attribution (only for designer metadata, NOT as a short boilerplate bio)
    const gfList = await loadGoogleMetadataOnce();
    const gfHit = gfList ? gfList.find((g) => String(g.family || "").toLowerCase() === key) : null;
    const gfDesigner = gfHit && Array.isArray(gfHit.designers) && gfHit.designers.length ? gfHit.designers.join(", ") : "";

    // 7. Fallback to local metadata / FondFont editorial text ONLY when trusted web sources don't have it
    const catFoundry = !fam.foundry ? (lookupCatalogEntry(familyName)?.foundry || "") : fam.foundry;
    if (fam.source === "fondfont" && fam.fontDescription && fam.fontDescription.length >= 20) {
        return { ok: true, description: fam.fontDescription, foundry: catFoundry || gfDesigner, source: "FondFont" };
    }
    if (fam.fontDescription && fam.fontDescription.length >= 16) {
        return { ok: true, description: fam.fontDescription, foundry: catFoundry || gfDesigner, source: "OpenType Metadata" };
    }

    if (catFoundry || gfDesigner) {
        return { ok: true, description: "", foundry: catFoundry || gfDesigner, designer: gfDesigner, source: "Foundry Catalog" };
    }

    return { ok: false };
}

module.exports = {
    TRUSTED_WEB_SOURCES,
    CACHE_VERSION,
    isBadScrapedBio,
    getFoundryProfile,
    getFoundryLogoFast,
    getFontEditorialBio,
};
