"use strict";

/**
 * Phase R1 Subagent C — Cultural Noise Collector
 *
 * Collects clean, non-colliding cultural prominence and momentum signals for
 * typefaces from four public, documented APIs:
 *   1. Wikidata SPARQL (typefaces Q17451 with English Wikipedia sitelinks)
 *   2. Wikimedia REST Pageviews API (top ~175 Wikidata-verified typefaces)
 *   3. GitHub Open-Source Font Repos API (3 polite unauthenticated searches)
 *   4. Hacker News Algolia API (3 polite searches over the last ~24 months)
 *
 * Usage:
 *   node catalog-builder/src/ranking/collectors/collect_cultural_noise.js [--force]
 */

const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const OUTPUT_PATH = path.join(
    REPO_ROOT,
    "vault_snapshots",
    "ranking_signals",
    "cultural_noise.json"
);

const USER_AGENT =
    "KhototiFontVault/9.0 (https://github.com/khototi/font-vault; offline typeface metadata ranking)";
const REQUEST_TIMEOUT_MS = 20000;
const WIKI_PAGEVIEWS_LIMIT = 15;
const WIKI_CONCURRENCY = 1;
const WIKI_SPACING_MS = 900;
const GITHUB_SPACING_MS = 400;
const HN_SPACING_MS = 350;
const DEFAULT_CACHE_MAX_AGE_HOURS = 24;

// ---------------------------------------------------------------------------
// Generic utilities
// ---------------------------------------------------------------------------

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureDir(dir) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function writeFileAtomic(filePath, content) {
    ensureDir(path.dirname(filePath));
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, content, "utf8");
    fs.renameSync(tmp, filePath);
}

function slugify(name) {
    return String(name || "")
        .toLowerCase()
        .replace(/&/g, "and")
        .replace(/['’‘]/g, "")
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function round4(n) {
    if (!Number.isFinite(n)) return 0;
    return Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;
}

function round3(n) {
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 1000) / 1000;
}

function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
}

function logNorm(value, maxValue) {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(maxValue) || maxValue <= 0) {
        return 0;
    }
    return clamp(Math.log1p(value) / Math.log1p(maxValue), 0, 1);
}

function noisyOr(values) {
    let prod = 1;
    for (const v of values) {
        if (Number.isFinite(v) && v > 0) {
            prod *= 1 - clamp(v, 0, 0.9999);
        }
    }
    return clamp(1 - prod, 0, 1);
}

const ARABIC_NAME_RX =
    /\b(?:arabic|naskh|kufi|kufic|ruqaa|ruq['’]?ah|thuluth|nastaliq|amiri|cairo|tajawal|almarai|changa|scheherazade|lateef|harmattan|mirza|katibeh|reem\s*kufi|rakkas|aref\s*ruqaa|lalezar|el\s*messiri|mada|al\s*jazeera|jazeera|ge\s*ss|decotype|vazirmatn|vazir|iran\s*sans|sahel|shabnam|samim|parastoo|gandom|nahid|tanha|beiruti|readex|alexandria|baloo\s*bhaijaan|markazi|gulzar|lemonada|jomhuria|qahiri|marhey|fustat|handjet|ibm\s*plex\s*sans\s*arabic|noto\s*(?:naskh|kufi|sans)\s*arabic|saudi|dubai|kawkab|droid\s*arabic|simplified\s*arabic|traditional\s*arabic|b\s*nazanin|nazanin|mitra|yagut|titr|koodak|zar|diwani|maghribi|farisi|thulth)\b/i;

function detectArabic(name, description = "", hasArabicScript = false) {
    if (hasArabicScript) return true;
    const text = `${name || ""} ${description || ""}`;
    if (/[\u0600-\u06ff]/.test(text)) return true;
    return ARABIC_NAME_RX.test(text);
}

function stripWikiDisambiguation(title) {
    return String(title || "")
        .replace(
            /\s*\([^)]*\b(?:typeface|font|type\s+family|lettering|script\s+face|font\s+family|typeface\s+family)\b[^)]*\)\s*$/i,
            ""
        )
        .replace(/\s*\((?:type|disambiguation)\)\s*$/i, "")
        .trim();
}

const WIKI_GENERIC_SKIP_RX =
    /^(?:list of |comparison of |index of |history of |category:|template:|unicode |opentype|truetype|woff|postscript|web\s*font|font\s+format|system\s+font|type\s+foundry|typography|typeface|font|serif|sans-serif|slab\s+serif|blackletter|display\s+typeface|monospaced?\s+font|script\s+typeface|roman\s+type|italic\s+type|boldface|small\s+caps|ligature|kerning|leading|hinting|glyph|bitmap\s+font|outline\s+font|vector\s+font|variable\s+font|color\s+font|fallback\s+font|cjk\s+fonts|arabic\s+script|latin\s+script|cyrillic\s+script|greek\s+script|unicode\s+block)/i;

// ---------------------------------------------------------------------------
// Polite HTTP helper with request / 429 accounting
// ---------------------------------------------------------------------------

function createHttpClient(notes) {
    const state = {
        requestCount: 0,
        http429Count: 0,
        rateLimitedHosts: new Set(),
    };

    async function fetchJson(url, { accept = "application/json", timeoutMs = REQUEST_TIMEOUT_MS, extraHeaders = {} } = {}) {
        let host = "";
        try {
            host = new URL(url).host;
        } catch {
            // ignore
        }
        state.requestCount += 1;
        const res = await fetch(url, {
            method: "GET",
            headers: {
                "User-Agent": USER_AGENT,
                Accept: accept,
                ...extraHeaders,
            },
            redirect: "follow",
            signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.status === 429) {
            state.http429Count += 1;
            if (host) state.rateLimitedHosts.add(host);
            const err = new Error(`HTTP 429 Too Many Requests for ${url}`);
            err.status = 429;
            err.isRateLimit = true;
            throw err;
        }

        if (!res.ok) {
            const snippet = await res.text().catch(() => "");
            const err = new Error(
                `HTTP ${res.status} for ${url}${snippet ? `: ${snippet.slice(0, 160).replace(/\s+/g, " ")}` : ""}`
            );
            err.status = res.status;
            if (res.status === 403 && /rate limit/i.test(snippet)) {
                state.http429Count += 1;
                if (host) state.rateLimitedHosts.add(host);
                err.isRateLimit = true;
            }
            throw err;
        }

        return await res.json();
    }

    return { state, fetchJson, notes };
}

// ---------------------------------------------------------------------------
// Source 1: Wikidata SPARQL
// ---------------------------------------------------------------------------

async function fetchWikidataTypefaces(http) {
    const sparql = `
SELECT ?item ?enwikiTitle ?sitelinks
       (MIN(YEAR(?inception)) AS ?year)
       (SAMPLE(?foundryLabel) AS ?foundryName)
       (SAMPLE(?designerLabel) AS ?designerName)
       (MAX(IF(?script = wd:Q8196, 1, 0)) AS ?isArabicScript)
WHERE {
  {
    SELECT DISTINCT ?item ?enwikiTitle ?sitelinks WHERE {
      {
        ?item wdt:P31/wdt:P279* wd:Q17451 .
      } UNION {
        ?item wdt:P31 wd:Q58481926 .
      } UNION {
        ?item wdt:P31 wd:Q2250008 .
      }
      ?item wikibase:sitelinks ?sitelinks .
      FILTER(?sitelinks >= 3)
      ?article schema:about ?item ;
               schema:isPartOf <https://en.wikipedia.org/> ;
               schema:name ?enwikiTitle .
    }
    ORDER BY DESC(?sitelinks)
    LIMIT 1200
  }
  OPTIONAL { ?item wdt:P571 ?inception . }
  OPTIONAL { ?item wdt:P282 ?script . FILTER(?script = wd:Q8196) }
  OPTIONAL {
    ?item wdt:P176|wdt:P178 ?foundry .
    ?foundry rdfs:label ?foundryLabel . FILTER(LANG(?foundryLabel) = "en")
  }
  OPTIONAL {
    ?item wdt:P170|wdt:P287 ?designer .
    ?designer rdfs:label ?designerLabel . FILTER(LANG(?designerLabel) = "en")
  }
}
GROUP BY ?item ?enwikiTitle ?sitelinks
ORDER BY DESC(?sitelinks)
LIMIT 1200
`.trim();

    const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`;
    const data = await http.fetchJson(url, {
        accept: "application/sparql-results+json",
        timeoutMs: REQUEST_TIMEOUT_MS,
    });

    const bindings = data && data.results && Array.isArray(data.results.bindings)
        ? data.results.bindings
        : [];

    const seenIds = new Set();
    const records = [];

    for (const row of bindings) {
        const itemUri = row.item && row.item.value ? row.item.value : "";
        const wikidataId = itemUri.split("/").pop() || "";
        if (!wikidataId || seenIds.has(wikidataId)) continue;
        seenIds.add(wikidataId);

        const wikiTitle = row.enwikiTitle && row.enwikiTitle.value ? row.enwikiTitle.value.trim() : "";
        if (!wikiTitle) continue;
        if (WIKI_GENERIC_SKIP_RX.test(wikiTitle)) continue;

        const rawLabel = row.itemLabel && row.itemLabel.value ? row.itemLabel.value.trim() : "";
        // Prefer clean disambiguation-stripped Wikipedia title when it's cleaner than a generic Q-label
        let displayName = stripWikiDisambiguation(wikiTitle);
        if (!displayName && rawLabel && !/^Q\d+$/.test(rawLabel)) {
            displayName = stripWikiDisambiguation(rawLabel);
        }
        if (!displayName) continue;
        if (WIKI_GENERIC_SKIP_RX.test(displayName)) continue;

        const sitelinks = Number(row.sitelinks && row.sitelinks.value) || 0;
        const yearRaw = row.year && row.year.value ? Number(row.year.value) : null;
        const releaseYear =
            Number.isInteger(yearRaw) && yearRaw >= 1400 && yearRaw <= new Date().getUTCFullYear() + 1
                ? yearRaw
                : null;

        const foundryName = row.foundryName && row.foundryName.value ? row.foundryName.value.trim() : "";
        const designerName = row.designerName && row.designerName.value ? row.designerName.value.trim() : "";
        const isArabicScript = row.isArabicScript && Number(row.isArabicScript.value) === 1;

        records.push({
            name: displayName,
            slug: slugify(displayName),
            foundry: foundryName || designerName || "",
            category: "",
            isArabic: detectArabic(displayName, "", isArabicScript),
            releaseYear,
            metrics: {
                wikidataId,
                wikiTitle,
                sitelinks,
                ...(designerName ? { wikidataDesigner: designerName } : {}),
                ...(foundryName ? { wikidataFoundry: foundryName } : {}),
            },
        });
    }

    return records;
}

// ---------------------------------------------------------------------------
// Source 2: Wikimedia REST Pageviews API
// ---------------------------------------------------------------------------

function getLast12CompletedMonthsRange(now = new Date()) {
    // Last completed UTC month
    const endDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const startDate = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth() - 11, 1));

    const fmt = (d) =>
        `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}01`;

    return {
        start: fmt(startDate),
        end: fmt(endDate),
    };
}

async function fetchWikimediaPageviews(http, wikidataRecords, notes) {
    const { start, end } = getLast12CompletedMonthsRange();
    const candidates = wikidataRecords
        .filter((r) => r.metrics && r.metrics.wikiTitle)
        .sort((a, b) => (b.metrics.sitelinks || 0) - (a.metrics.sitelinks || 0))
        .slice(0, WIKI_PAGEVIEWS_LIMIT);

    const results = new Map(); // wikidataId -> metrics patch
    let cursor = 0;
    let stoppedFor429 = false;
    let errorCount = 0;
    let lastScheduleTime = 0;

    async function waitSlot() {
        const now = Date.now();
        const waitMs = Math.max(0, lastScheduleTime + WIKI_SPACING_MS - now);
        lastScheduleTime = now + waitMs;
        if (waitMs > 0) await sleep(waitMs);
    }

    async function worker() {
        while (!stoppedFor429) {
            const idx = cursor++;
            if (idx >= candidates.length) break;
            const rec = candidates[idx];
            const encodedTitle = encodeURIComponent(rec.metrics.wikiTitle.replace(/ /g, "_"));
            const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${encodedTitle}/monthly/${start}/${end}`;

            await waitSlot();
            if (stoppedFor429) break;

            try {
                const json = await http.fetchJson(url, { timeoutMs: 15000 });
                const items = json && Array.isArray(json.items) ? json.items : [];
                if (items.length === 0) continue;

                // Guard against an incomplete trailing month (e.g., month just started with <10% of median views)
                let completeViews = items.map((it) => Number(it.views) || 0);
                if (completeViews.length >= 6) {
                    const sortedPrev = completeViews.slice(0, -1).slice().sort((a, b) => a - b);
                    const medianPrev = sortedPrev[Math.floor(sortedPrev.length / 2)] || 0;
                    if (medianPrev > 50 && completeViews[completeViews.length - 1] < medianPrev * 0.15) {
                        completeViews = completeViews.slice(0, -1);
                    }
                }
                const wikiViews12m = completeViews.reduce((acc, v) => acc + v, 0);
                const last3 = completeViews.slice(-3);
                const wikiViews90d = last3.reduce((acc, v) => acc + v, 0);

                let wikiMomentum = 1;
                if (wikiViews12m > 0 && last3.length > 0 && completeViews.length >= 3) {
                    const annualized90d = (wikiViews90d / last3.length) * completeViews.length;
                    wikiMomentum = round3(annualized90d / wikiViews12m);
                }

                results.set(rec.metrics.wikidataId, {
                    wikiViews12m,
                    wikiViews90d,
                    wikiMomentum,
                    wikiViewsMonths: completeViews.length,
                });
            } catch (err) {
                if (err && err.isRateLimit) {
                    stoppedFor429 = true;
                    notes.push(
                        `Wikimedia pageviews stopped early on HTTP 429 after ${results.size}/${candidates.length} entries.`
                    );
                    break;
                }
                // 404 is normal if an article was renamed/redirected or has no pageview history
                if (err && err.status !== 404) {
                    errorCount += 1;
                }
            }
        }
    }

    const workers = [];
    for (let i = 0; i < Math.min(WIKI_CONCURRENCY, candidates.length); i++) {
        workers.push(worker());
    }
    await Promise.all(workers);

    notes.push(
        `Wikimedia pageviews window: ${start}..${end}; fetched ${results.size}/${candidates.length}` +
            (errorCount > 0 ? ` (${errorCount} non-404 errors)` : "")
    );

    return { results, stoppedFor429, attempted: candidates.length };
}

// ---------------------------------------------------------------------------
// Source 3: GitHub Open-Source Font Repos API
// ---------------------------------------------------------------------------

const GITHUB_KNOWN_REPOS = {
    "rsms/inter": { name: "Inter", foundry: "Rasmus Andersson" },
    "vercel/geist-font": { name: "Geist", foundry: "Vercel" },
    "jetbrains/jetbrainsmono": { name: "JetBrains Mono", foundry: "JetBrains" },
    "subframe7536/maple-font": { name: "Maple Mono", foundry: "subframe7536" },
    "githubnext/monaspace": { name: "Monaspace", foundry: "GitHub Next" },
    "tonsky/firacode": { name: "Fira Code", foundry: "Nikita Prokopov" },
    "microsoft/cascadia-code": { name: "Cascadia Code", foundry: "Microsoft" },
    "ibm/plex": { name: "IBM Plex", foundry: "IBM" },
    "ateliertriay/bricolage": { name: "Bricolage Grotesque", foundry: "Atelier Triay" },
    "be5invis/iosevka": { name: "Iosevka", foundry: "Belleve Invis" },
    "rastikerdar/vazirmatn": { name: "Vazirmatn", foundry: "Saber Rastikerdar" },
    "rastikerdar/vazir-font": { name: "Vazir", foundry: "Saber Rastikerdar" },
    "adobe-fonts/source-code-pro": { name: "Source Code Pro", foundry: "Adobe" },
    "adobe-fonts/source-sans": { name: "Source Sans", foundry: "Adobe" },
    "adobe-fonts/source-serif": { name: "Source Serif", foundry: "Adobe" },
    "adobe-fonts/source-han-sans": { name: "Source Han Sans", foundry: "Adobe" },
    "adobe-fonts/source-han-serif": { name: "Source Han Serif", foundry: "Adobe" },
    "source-foundry/hack": { name: "Hack", foundry: "Source Foundry" },
    "intel/intel-one-mono": { name: "Intel One Mono", foundry: "Intel" },
    "evilmartians/mono": { name: "Martian Mono", foundry: "Evil Martians" },
    "eigilnikolajsen/commit-mono": { name: "Commit Mono", foundry: "Eigil Nikolajsen" },
    "rekord/departure-mono": { name: "Departure Mono", foundry: "Helena Zhang" },
    "helenazhang/departure-mono": { name: "Departure Mono", foundry: "Helena Zhang" },
    "miks/departure-mono": { name: "Departure Mono", foundry: "Helena Zhang" },
    "arrowtype/recursive": { name: "Recursive", foundry: "Arrow Type" },
    "aliftype/amiri": { name: "Amiri", foundry: "Alif Type" },
    "googlefonts/roboto": { name: "Roboto", foundry: "Google Fonts" },
    "googlefonts/roboto-flex": { name: "Roboto Flex", foundry: "Google Fonts" },
    "googlefonts/roboto-mono": { name: "Roboto Mono", foundry: "Google Fonts" },
    "googlefonts/cairo": { name: "Cairo", foundry: "Mohamed Gaber" },
    "gue3bara/cairo": { name: "Cairo", foundry: "Mohamed Gaber" },
    "tokotype/plusjakartasans": { name: "Plus Jakarta Sans", foundry: "Tokotype" },
    "github/mona-sans": { name: "Mona Sans", foundry: "GitHub" },
    "github/hubot-sans": { name: "Hubot Sans", foundry: "GitHub" },
    "lxgw/lxgwwenkai": { name: "LXGW WenKai", foundry: "LXGW" },
    "be5invis/sarasa-gothic": { name: "Sarasa Gothic", foundry: "Belleve Invis" },
    "rubjo/victor-mono": { name: "Victor Mono", foundry: "Rune Bjerke" },
    "belluzj/fantasque-sans": { name: "Fantasque Sans Mono", foundry: "Jany Belluz" },
    "mozilla/fira": { name: "Fira", foundry: "Mozilla" },
    "redHatOfficial/RedHatFont": { name: "Red Hat", foundry: "Red Hat" },
    "redhatofficial/redhatfont": { name: "Red Hat", foundry: "Red Hat" },
    "antijingoist/opendyslexic": { name: "OpenDyslexic", foundry: "Abelardo Gonzalez" },
    "brailleinstitute/atkinsonhyperlegible": { name: "Atkinson Hyperlegible", foundry: "Braille Institute" },
    "brailleinstitute/atkinsonhyperlegiblenext": { name: "Atkinson Hyperlegible Next", foundry: "Braille Institute" },
    "0xtype/0xproto": { name: "0xProto", foundry: "0xType" },
    "mishamyrt/lilex": { name: "Lilex", foundry: "Mikhael Smirnov" },
    "sharanda/manrope": { name: "Manrope", foundry: "Mikhail Sharanda" },
    "floriankarsten/space-grotesk": { name: "Space Grotesk", foundry: "Florian Karsten" },
    "floriankarsten/space-mono": { name: "Space Mono", foundry: "Colophon Foundry" },
    "undercasetype/fraunces": { name: "Fraunces", foundry: "Undercase Type" },
};

const GITHUB_OWNER_FOUNDRY = {
    rsms: "Rasmus Andersson",
    vercel: "Vercel",
    jetbrains: "JetBrains",
    microsoft: "Microsoft",
    ibm: "IBM",
    "adobe-fonts": "Adobe",
    adobe: "Adobe",
    googlefonts: "Google Fonts",
    google: "Google",
    githubnext: "GitHub Next",
    github: "GitHub",
    mozilla: "Mozilla",
    intel: "Intel",
    tonsky: "Nikita Prokopov",
    ateliertriay: "Atelier Triay",
    rastikerdar: "Saber Rastikerdar",
    aliftype: "Alif Type",
    "source-foundry": "Source Foundry",
    "evilmartians": "Evil Martians",
    redhatofficial: "Red Hat",
    "brailleinstitute": "Braille Institute",
    arrowtype: "Arrow Type",
    tokotype: "Tokotype",
    notofonts: "Google Noto",
};

const GITHUB_SKIP_FULLNAMES = new Set([
    "google/fonts",
    "ryanoasis/nerd-fonts",
    "fortawesome/font-awesome",
    "cairographics/cairo",
    "fonttools/fonttools",
    "fontforge/fontforge",
    "fontsource/fontsource",
    "harfbuzz/harfbuzz",
    "freetype/freetype",
    "google/woff2",
    "typst/typst",
    "foliojs/fontkit",
    "opentypejs/opentype.js",
    "google/roboto-deprecated",
    "google/material-design-icons",
    "google/noto-emoji",
    "jdecked/twemoji",
    "twitter/twemoji",
    "googlefonts/noto-emoji",
    "googlefonts/fontmake",
    "googlefonts/fontbakery",
    "googlefonts/ufo2ft",
    "adobe-type-tools/afdko",
    "typekit/webfontloader",
    "bramstein/fontfaceobserver",
    "zachleat/glyphhanger",
    "munderwood/subfont",
    "google/glyphs",
    "unified-font-object/ufo-spec",
    "be5invis/ttfautohint",
    "chjj/blessed",
    "matomo-org/matomo",
    "powerline/fonts",
    "programmingfonts/programmingfonts",
    "braver/programmingfonts",
    "kencrocken/firacodeiscript",
    "w0ng/googlefontdirectory",
    "getfy/fyne",
    "notofonts/notofonts.github.io",
    "googlefonts/gftools",
    "googlefonts/fontc",
    "googlefonts/axisregistry",
    "googlefonts/glyphslib",
    "googlefonts/diffenator2",
    "googlefonts/fontra",
    "libass/libass",
    "be5invis/otfcc",
    "mamedev/mame",
    "justvanrossum/fontra",
    "fontra/fontra",
    "alienlebarge/awesome-fonts",
    "brabadu/awesome-fonts",
    "jpt/awesome-typography",
    "roberto-s/awesome-typography",
    "nottype/awesome-fonts",
    "sambego/awesome-fonts",
    "c-b-a/awesome-fonts",
    "subframe7536/maple-mono-nf",
    "vercel/next.js",
    "electron/electron",
    "flathub/flathub",
    "homebrew/homebrew-cask-fonts",
    "microsoft/terminal",
    "wez/wezterm",
    "alacritty/alacritty",
    "neovim/neovim",
    "excalidraw/excalidraw",
    "cdnjs/cdnjs",
    "ubuwaits/beautiful-web-type",
    "wordshub/free-font",
    "kyleamathews/typefaces",
    "typefaces/typefaces",
    "fontist/fontist",
    "fontist/formulas",
    "notofonts/noto-cjk",
    "google/fonts-apache",
    "adobe-fonts/adobe-blank",
]);

const GITHUB_SKIP_NAME_RX =
    /(?:^|[-_])(?:awesome|cdnjs|cdn|icons?|icon-?font|emoji|nerd-?fonts?|powerline|font-?awesome|font-?tools?|font-?forge|font-?manager|font-?viewer|font-?finder|font-?editor|font-?loader|webfont-?loader|font-?subset|font-?converter|font-?picker|font-?tester|font-?preview|font-?diff|font-?info|font-?check|font-?bakery|font-?make|font-?build|font-?patch|font-?installer|font-?collection|fonts-?collection|free-?fonts?|beautiful-?web-?type|programming-?fonts|coding-?fonts|font-?showcase|font-?gallery|font-?list|font-?archive|font-?directory|font-?repo|font-?sync|font-?source|glyph-?hanger|sub-?font|type-?foundries|typography|pdf|latex|typst|markdown|css|tailwind|postcss|webpack|vite|nextjs|react|vue|svelte|flutter|swift|android|ios|imgui|skia|harfbuzz|freetype|pango|cairo-?rs|woff2?|ttf-?parser|otf-?parser|sfnt|msdf|bmfont|sdf-?font|text-?shaping|ligature-?patch|patcher|cask|homebrew|dotfiles|nvim|vscode|sublime|kitty|wezterm|alacritty|terminal|console-?setup|figlet|ascii-?art|banner|cmatrix|clock|cheatsheet|tutorial|book|guide|course|spec|rfc|website|docs|blog|playground|generator|compiler|engine|renderer|rasterizer|shaper|layout|metrics|variable-?fonts?-?demo|font-?family-?list)(?:$|[-_])/i;

const GITHUB_SKIP_DESC_RX =
    /\b(?:awesome\s+list|curated\s+list|list\s+of\s+(?:free\s+|open[- ]source\s+)?fonts|collection\s+of\s+(?:\d+\+?\s+)?fonts|in[- ]depth\s+guide|web\s+typography\s+guide|free\s+and\s+open[- ]source\s+cdn|cdn\s+service|font\s+(?:editor|manager|viewer|finder|loader|subsetter|converter|picker|tester|previewer|installer|downloader|scraper|generator|compiler|parser|library|toolkit|framework|sdk|plugin|extension|package\s+manager|patcher|foundry\s+directory|catalog|gallery|showcase|inspector|validator|linter|debugger|profiler|engine|renderer|rasterizer|shaper|server|cdn|api)|web\s*font\s+loader|icon\s+(?:font|pack|set|library|collection)|vector\s+icons|svg\s+icons|emoji\s+(?:font|set|pack|library)|pdf\s+(?:library|generator|renderer|tool|viewer)|text\s+(?:rendering|shaping|layout)\s+(?:engine|library)|graphics\s+library|game\s+engine|terminal\s+emulator|css\s+(?:library|framework|reset|utility)|javascript\s+library|python\s+library|rust\s+crate|go\s+package|command[- ]line\s+tool|cli\s+tool|font\s+formats?|woff2?\s+compression|glyph\s+editor|fontforge|opentype\s+(?:parser|library|engine|shaper)|freetype|harfbuzz|patched\s+fonts?\s+aggregator|font\s+pairing|font\s+licensing|font\s+identification)\b/i;

function isPlausibleFontRepo(repo) {
    if (!repo || !repo.full_name) return false;
    if (repo.archived && repo.stargazers_count < 1000) return false;
    if (repo.fork) return false;

    const fullLower = repo.full_name.toLowerCase();
    if (GITHUB_KNOWN_REPOS[fullLower]) return true;
    if (GITHUB_SKIP_FULLNAMES.has(fullLower)) return false;

    const name = String(repo.name || "");
    const desc = String(repo.description || "");
    const topics = Array.isArray(repo.topics) ? repo.topics : [];

    if (/^(?:awesome|awesome-)/i.test(name)) return false;
    if (GITHUB_SKIP_NAME_RX.test(name)) return false;
    if (topics.some((t) => /^(?:awesome|awesome-list|icon-font|icons|emoji|pdf|font-editor|font-tool|font-manager|font-loader|font-parser|text-rendering|opentype-parser|homebrew|dotfiles|latex)$/i.test(t))) {
        return false;
    }

    // Filter out obvious repos whose description signals tooling/library/collection
    if (GITHUB_SKIP_DESC_RX.test(desc)) return false;

    // Require positive typeface/font signal in description, name, or topics
    const positiveSignal =
        /\b(?:typeface|font\s+family|monospaced?\s+font|coding\s+font|programming\s+font|variable\s+font|sans-?serif|slab\s+serif|serif\s+font|display\s+font|script\s+font|arabic\s+font|persian\s+font|pixel\s+font|bitmap\s+font|open[- ]source\s+(?:font|typeface)|free\s+(?:font|typeface)|libre\s+(?:font|typeface)|google\s+font|geometric\s+sans|grotesque|humanist|ligatures?|font\s+designed\s+for|designed\s+for\s+(?:coding|programming|developers|reading|legibility|screen|ui)|for\s+developers)\b/i.test(
            desc
        ) ||
        /(?:^|[-_])(?:mono|sans|serif|grotesk|grotesque|roman|display|script|typeface|font)(?:$|[-_])/i.test(name) ||
        topics.some((t) => /^(?:typeface|monospace-font|coding-font|programming-font|variable-font|open-source-font|libre-font|font-family|sans-serif|serif|arabic-font|persian-font)$/i.test(t));

    // Skip generic bare-topic:font repos that lack clear typeface description (e.g., UI frameworks, OS tweaks)
    if (!positiveSignal) return false;

    return true;
}

function normalizeGithubFontName(repo) {
    const fullLower = repo.full_name.toLowerCase();
    if (GITHUB_KNOWN_REPOS[fullLower]) {
        return GITHUB_KNOWN_REPOS[fullLower].name;
    }

    let raw = String(repo.name || "").trim();
    // Strip common repo suffixes/prefixes
    raw = raw
        .replace(/[-_](?:font|fonts|typeface|family|vf|variable|otf|ttf|woff2?|web|webfont|repo|src|release|releases|static|desktop|dist|main|master)$/gi, "")
        .replace(/^(?:font|typeface)[-_]/gi, "")
        .trim();

    if (!raw) raw = String(repo.name || "").trim();

    // Split camelCase / PascalCase cautiously (keep acronyms together like IBM, LXGW, CJK)
    let display = raw
        .replace(/[_-]+/g, " ")
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .replace(/\s+/g, " ")
        .trim();

    // Fix common spaced compounds or lowercase single words
    display = display
        .replace(/\bMono\s+Space\b/i, "Monospace")
        .replace(/\bOpen\s+Dyslexic\b/i, "OpenDyslexic")
        .replace(/\bSans\s+Serif\b/i, "Sans Serif");

    // Title-case if all lowercase or all uppercase (unless short acronym <= 4 chars)
    if (display === display.toLowerCase() || (display.length > 4 && display === display.toUpperCase())) {
        display = display
            .split(" ")
            .map((w) => {
                if (/^(?:ibm|cjk|ui|vf|jp|kr|cn|sc|tc|hg|nf|0x)$/i.test(w)) return w.toUpperCase();
                if (/^0x/i.test(w)) return "0x" + w.slice(2, 3).toUpperCase() + w.slice(3).toLowerCase();
                return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
            })
            .join(" ");
    }

    return display;
}

function getGithubFoundry(repo) {
    const fullLower = repo.full_name.toLowerCase();
    if (GITHUB_KNOWN_REPOS[fullLower] && GITHUB_KNOWN_REPOS[fullLower].foundry) {
        return GITHUB_KNOWN_REPOS[fullLower].foundry;
    }
    const owner = repo.owner && repo.owner.login ? repo.owner.login : "";
    const mapped = GITHUB_OWNER_FOUNDRY[owner.toLowerCase()];
    return mapped || owner || "";
}

async function fetchGithubFontRepos(http, notes) {
    const queries = [
        "https://api.github.com/search/repositories?q=topic:typeface+stars:%3E100&sort=stars&per_page=100",
        "https://api.github.com/search/repositories?q=topic:font+stars:%3E500&sort=stars&per_page=100",
        "https://api.github.com/search/repositories?q=topic:typeface+pushed:%3E2024-12-01+stars:%3E50&sort=updated&per_page=100",
    ];

    const byFullName = new Map();
    let totalRaw = 0;
    let skipped = 0;
    let failed = 0;
    let succeeded = 0;

    for (let i = 0; i < queries.length; i++) {
        if (i > 0) await sleep(GITHUB_SPACING_MS);
        try {
            const data = await http.fetchJson(queries[i], {
                accept: "application/vnd.github+json",
                timeoutMs: 18000,
                extraHeaders: { "X-GitHub-Api-Version": "2022-11-28" },
            });
            succeeded += 1;
            const items = data && Array.isArray(data.items) ? data.items : [];
            totalRaw += items.length;
            for (const repo of items) {
                const key = String(repo.full_name || "").toLowerCase();
                if (!key || byFullName.has(key)) continue;
                if (!isPlausibleFontRepo(repo)) {
                    skipped += 1;
                    continue;
                }
                byFullName.set(key, repo);
            }
        } catch (err) {
            failed += 1;
            notes.push(`GitHub query ${i + 1} failed: ${err.message}`);
            if (err && err.isRateLimit) break;
        }
    }

    const records = [];
    for (const repo of byFullName.values()) {
        const displayName = normalizeGithubFontName(repo);
        if (!displayName) continue;
        const createdYear = repo.created_at ? Number(String(repo.created_at).slice(0, 4)) : null;
        const releaseYear =
            Number.isInteger(createdYear) && createdYear >= 2008 && createdYear <= new Date().getUTCFullYear() + 1
                ? createdYear
                : null;

        records.push({
            name: displayName,
            slug: slugify(displayName),
            foundry: getGithubFoundry(repo),
            category: "",
            isArabic: detectArabic(displayName, repo.description || ""),
            releaseYear,
            metrics: {
                githubStars: Number(repo.stargazers_count) || 0,
                githubRepo: repo.full_name,
                githubPushedAt: repo.pushed_at || null,
                githubCreatedAt: repo.created_at || null,
                ...(repo.description ? { githubDescription: String(repo.description).slice(0, 180) } : {}),
            },
        });
    }

    notes.push(
        `GitHub search: ${totalRaw} raw items across ${succeeded}/${queries.length} queries -> ${records.length} typeface repos (${skipped} filtered out)`
    );

    return { records, failed: queries.length - succeeded, totalQueries: queries.length };
}

// ---------------------------------------------------------------------------
// Source 4: Hacker News Algolia API
// ---------------------------------------------------------------------------

const HN_SKIP_TITLE_RX =
    /\b(?:css|html|font-size|font-weight|font-family|font-feature|font-variant|subpixel|anti-?alias|hinting|rasteriz|freetype|harfbuzz|pango|skia|webkit|chromium|firefox|safari|browser\s+bug|captcha|pdf\s+(?:font|file|parser|lib|tool|gen)|latex|tex\s+|typst|nerd\s*fonts?|font\s*awesome|icon\s*(?:font|pack)|emoji|glyph\s*editor|font\s*editor|font\s*tool|font\s*generator|font\s*maker|font\s*viewer|font\s*finder|font\s*picker|font\s*tester|font\s*preview|font\s*subset|font\s*converter|font\s*identif|font\s*match|font\s*detect|font\s*manager|font\s*engine|font\s*render|font\s*licens|lawsuit|sued|piracy|stolen|copyright|dmca|fontforge|fontra|glyphs\s+app|robofont|designer['’]s\s+take|take\s+on\s+the\s+craft|why\s+|how\s+(?:to|i\s+made|we\s+built|fonts)|what\s+makes|ask\s+hn:|tell\s+hn:|hiring|job|benchmark|memory\s+leak|security|vulnerab|exploit|cve|xss|crash|regression|bug\s+in|issue\s+with|best\s+fonts|top\s+\d+|list\s+of|history\s+of|evolution\s+of|anatomy\s+of|guide\s+to|introduction\s+to|primer\s+on|typography\s+(?:tips|rules|basics|guide|course|book)|terminal\s+emulator|ghostty|wezterm|kitty|alacritty|xcode|vscode|figma\s+plugin|tailwind|nextjs|react\s+|vue\s+|flutter|swiftui|android\s+|ios\s+\d|windows\s+11|macos\s+|ubuntu\s+|linux\s+font\s+rendering|comic\s+sans\s+crime|font\s+sizes?|pairing\s+fonts?|variable\s+fonts?\s+(?:in\s+css|guide|tutorial|explained|basics|support)|using\s+fonts?|loading\s+fonts?|self-?hosting\s+fonts?|google\s+fonts\s+privacy|gdpr)\b/i;

const HN_LAUNCH_HINT_RX =
    /\b(?:typeface|font\s+family|new\s+font|mono(?:space[d]?)?\s+font|coding\s+font|programming\s+font|variable\s+font|sans[- ]serif|slab[- ]serif|serif\s+font|display\s+font|pixel\s+font|bitmap\s+font|arabic\s+font|open[- ]source\s+font|free\s+font|libre\s+font|introducing\s+|meet\s+|released\s+.*(?:font|typeface)|new\s+typeface|custom\s+typeface)\b/i;

const HN_GENERIC_NAME_STOP = new Set([
    "a", "an", "the", "my", "our", "your", "new", "free", "open", "open source",
    "custom", "modern", "minimal", "simple", "clean", "best", "variable", "mono",
    "monospace", "coding", "programming", "pixel", "bitmap", "arabic", "latin",
    "serif", "sans", "sans-serif", "display", "typeface", "font", "fonts", "why",
    "how", "what", "when", "where", "who", "this", "that", "here", "there", "i",
    "we", "you", "it", "introducing", "meet", "release", "releasing", "announcing",
    "launching", "building", "creating", "making", "designing", "using", "trying",
    "google", "apple", "microsoft", "meta", "adobe", "spotify", "netflix", "stripe",
    "show hn", "launch hn", "tell hn", "ask hn", "update", "version", "v1", "v2", "v3",
    "type", "typography", "lettering", "design", "ui", "ux", "web", "app", "linux",
    "macos", "windows", "code", "text", "terminal",
]);

function extractFontNameFromHnTitle(title) {
    let t = String(title || "").trim();
    if (!t) return null;

    // Remove leading tags like "Show HN:", "Launch HN:", "[2024]"
    t = t
        .replace(/^(?:show|launch)\s+hn\s*[:–—-]\s*/i, "")
        .replace(/^\[[^\]]+\]\s*/g, "")
        .replace(/^(?:introducing|meet|announcing|releasing|release\s+of)\s+/i, "")
        .trim();

    // Split on common subtitle separators (also ", <owner>'s new typeface" style)
    const primary = t
        .split(/\s*(?:[:–—|]|\s+-\s+|\s+\(|,\s+[^,]+['’]s\s+(?:new|custom)\s+(?:typeface|font))\s*/i)[0]
        .trim();

    // Handle trailing "– a new ... font" already split; also strip trailing descriptor words and possessives
    let candidate = primary
        .replace(/['’]s\s+(?:new|custom)?\s*(?:typeface|font(?:\s+family)?)$/i, "")
        .replace(/\s+(?:is\s+a|a\s+new|an\s+open[- ]source|open[- ]source|free|new|custom)?\s*(?:typeface|font\s+family|font|mono(?:space[d]?)?\s+font|variable\s+font|serif|sans[- ]serif)$/i, "")
        .replace(/\s+v\d+(?:\.\d+)*$/i, "")
        .replace(/["'“”‘’]/g, "")
        .replace(/[.!?]+$/g, "")
        .trim();

    // Special case: "Spotify Mix" style "<Brand> <Name>" is great; reject sentence fragments
    if (!candidate || candidate.length < 2 || candidate.length > 36) return null;
    const words = candidate.split(/\s+/);
    if (words.length > 4) return null;
    if (HN_GENERIC_NAME_STOP.has(candidate.toLowerCase())) return null;
    if (/^(?:i|we|my|our|how|why|when|what|building|making|creating|designing|after|from|towards|notes|thoughts|exploring|inside|behind|revisiting|testing|comparing|switching|moving|replacing)\b/i.test(candidate)) {
        return null;
    }
    if (/^[0-9]+$/.test(candidate)) return null;
    if (/\b(?:font\s*editor|font\s*maker|font\s*tool|font\s*kit|font\s*lab|cli|sdk|api|plugin|extension|package|library|framework|app|site|website|browser|engine|css|html|js|ts|svg|pdf|png|ttf|otf|woff)\b/i.test(candidate)) {
        return null;
    }

    // Re-check if "Mono" / "Sans" / "Serif" got stripped from a real font name like "Commit Mono" or "Geist Mono"
    // If primary ended with " Mono", " Sans", " Serif", " Grotesk", " Grotesque", keep it!
    const keepModifierMatch = primary.match(/^([A-Za-z0-9][A-Za-z0-9 +.'-]{0,30}\s+(?:Mono|Sans|Serif|Slab|Grotesk|Grotesque|Display|Script|Rounded|Pixel|Text|Pro|Flex|Mix|Code|Arabic|Naskh|Kufi))(?:\s+font|\s+typeface)?$/i);
    if (keepModifierMatch) {
        candidate = keepModifierMatch[1].trim();
    }

    return candidate;
}

function isPlausibleHnFontStory(hit) {
    if (!hit || !hit.title) return false;
    const title = String(hit.title).trim();
    const url = String(hit.url || "").toLowerCase();

    if (HN_SKIP_TITLE_RX.test(title)) return false;
    if (!HN_LAUNCH_HINT_RX.test(title)) return false;

    // Skip obvious non-font domains when URL is an article aggregator/video/reddit question
    if (/\/(?:font-editor|font-viewer|awesome-|icon|emoji|pdf|css|harfbuzz|freetype)/.test(url)) {
        return false;
    }

    const name = extractFontNameFromHnTitle(title);
    if (!name) return false;

    return true;
}

async function fetchHackerNewsFontStories(http, notes) {
    const cutoffUnix = Math.floor(Date.now() / 1000) - 24 * 30 * 24 * 3600;
    const queries = [
        `https://hn.algolia.com/api/v1/search_by_date?tags=story&query=typeface&numericFilters=created_at_i%3E${cutoffUnix},points%3E30&hitsPerPage=100`,
        `https://hn.algolia.com/api/v1/search_by_date?tags=story&query=%22new%20font%22&numericFilters=created_at_i%3E${cutoffUnix},points%3E30&hitsPerPage=100`,
        `https://hn.algolia.com/api/v1/search_by_date?tags=story&query=%22mono%20font%22&numericFilters=created_at_i%3E${cutoffUnix},points%3E30&hitsPerPage=100`,
    ];

    const seenObjectIds = new Set();
    const records = [];
    let totalRaw = 0;
    let skipped = 0;
    let failed = 0;
    let succeeded = 0;

    for (let i = 0; i < queries.length; i++) {
        if (i > 0) await sleep(HN_SPACING_MS);
        try {
            const data = await http.fetchJson(queries[i], { timeoutMs: 15000 });
            succeeded += 1;
            const hits = data && Array.isArray(data.hits) ? data.hits : [];
            totalRaw += hits.length;

            for (const hit of hits) {
                const oid = String(hit.objectID || "");
                if (!oid || seenObjectIds.has(oid)) continue;
                seenObjectIds.add(oid);

                if (!isPlausibleHnFontStory(hit)) {
                    skipped += 1;
                    continue;
                }

                const extractedName = extractFontNameFromHnTitle(hit.title);
                if (!extractedName) {
                    skipped += 1;
                    continue;
                }

                const dateStr = hit.created_at || null;
                const yearRaw = dateStr ? Number(String(dateStr).slice(0, 4)) : null;
                const releaseYear =
                    Number.isInteger(yearRaw) && yearRaw >= 2020 && yearRaw <= new Date().getUTCFullYear() + 1
                        ? yearRaw
                        : null;

                records.push({
                    name: extractedName,
                    slug: slugify(extractedName),
                    foundry: "",
                    category: "",
                    isArabic: detectArabic(extractedName, hit.title || ""),
                    releaseYear,
                    metrics: {
                        hnPoints: Number(hit.points) || 0,
                        hnComments: Number(hit.num_comments) || 0,
                        hnDate: dateStr,
                        hnTitle: String(hit.title || "").trim(),
                        hnUrl: hit.url || `https://news.ycombinator.com/item?id=${oid}`,
                        hnObjectId: oid,
                    },
                });
            }
        } catch (err) {
            failed += 1;
            notes.push(`HN query ${i + 1} failed: ${err.message}`);
            if (err && err.isRateLimit) break;
        }
    }

    notes.push(
        `HN Algolia search: ${totalRaw} raw hits across ${succeeded}/${queries.length} queries -> ${records.length} font stories (${skipped} filtered out)`
    );

    return { records, failed: queries.length - succeeded, totalQueries: queries.length };
}

// ---------------------------------------------------------------------------
// Merge & Normalize
// ---------------------------------------------------------------------------

function mergeEntries(wikidataRecords, githubRecords, hnRecords) {
    const bySlug = new Map();

    function upsert(rec, sourceTag) {
        const slug = rec.slug || slugify(rec.name);
        if (!slug) return;

        let entry = bySlug.get(slug);
        if (!entry) {
            entry = {
                name: rec.name,
                slug,
                foundry: rec.foundry || "",
                category: rec.category || "",
                isArabic: Boolean(rec.isArabic),
                releaseYear: rec.releaseYear || null,
                popularitySignal: 0,
                trendingSignal: 0,
                metrics: {
                    sources: [sourceTag],
                },
            };
            bySlug.set(slug, entry);
        } else {
            if (!entry.metrics.sources.includes(sourceTag)) {
                entry.metrics.sources.push(sourceTag);
            }
            if (!entry.foundry && rec.foundry) entry.foundry = rec.foundry;
            if (rec.isArabic) entry.isArabic = true;
            // Prefer Wikidata release year (earliest historical origin) when available
            if (rec.releaseYear != null) {
                if (sourceTag === "wikidata" || entry.releaseYear == null) {
                    entry.releaseYear = rec.releaseYear;
                }
            }
            // Prefer cleaner Wikidata / known GitHub display casing
            if (sourceTag === "wikidata" && rec.name) {
                entry.name = rec.name;
            }
        }

        const m = rec.metrics || {};
        if (sourceTag === "wikidata") {
            entry.metrics.wikidataId = m.wikidataId;
            entry.metrics.wikiTitle = m.wikiTitle;
            entry.metrics.sitelinks = m.sitelinks;
            if (m.wikidataFoundry) entry.metrics.wikidataFoundry = m.wikidataFoundry;
            if (m.wikidataDesigner) entry.metrics.wikidataDesigner = m.wikidataDesigner;
            if (m.wikiViews12m != null) entry.metrics.wikiViews12m = m.wikiViews12m;
            if (m.wikiViews90d != null) entry.metrics.wikiViews90d = m.wikiViews90d;
            if (m.wikiMomentum != null) entry.metrics.wikiMomentum = m.wikiMomentum;
            if (m.wikiViewsMonths != null) entry.metrics.wikiViewsMonths = m.wikiViewsMonths;
        } else if (sourceTag === "github") {
            // Keep the highest-starred repo if multiple map to same slug
            const prevStars = Number(entry.metrics.githubStars) || -1;
            if ((Number(m.githubStars) || 0) > prevStars) {
                entry.metrics.githubStars = m.githubStars;
                entry.metrics.githubRepo = m.githubRepo;
                entry.metrics.githubPushedAt = m.githubPushedAt;
                entry.metrics.githubCreatedAt = m.githubCreatedAt;
                if (m.githubDescription) entry.metrics.githubDescription = m.githubDescription;
            }
        } else if (sourceTag === "hn") {
            const pts = Number(m.hnPoints) || 0;
            const prevPts = Number(entry.metrics.hnPoints) || -1;
            entry.metrics.hnStoryCount = (Number(entry.metrics.hnStoryCount) || 0) + 1;
            entry.metrics.hnTotalPoints = (Number(entry.metrics.hnTotalPoints) || 0) + pts;
            if (pts > prevPts) {
                entry.metrics.hnPoints = pts;
                entry.metrics.hnComments = m.hnComments;
                entry.metrics.hnDate = m.hnDate;
                entry.metrics.hnTitle = m.hnTitle;
                entry.metrics.hnUrl = m.hnUrl;
            }
        }
    }

    for (const r of wikidataRecords) upsert(r, "wikidata");
    for (const r of githubRecords) upsert(r, "github");
    for (const r of hnRecords) upsert(r, "hn");

    return Array.from(bySlug.values());
}

function scoreAndSortEntries(entries) {
    const nowMs = Date.now();
    const DAY_MS = 24 * 3600 * 1000;

    let maxSitelinks = 0;
    let maxWikiViews12m = 0;
    let maxGithubStars = 0;
    let maxHnTotalPoints = 0;

    for (const e of entries) {
        const m = e.metrics;
        if (m.sitelinks > maxSitelinks) maxSitelinks = m.sitelinks;
        if (m.wikiViews12m > maxWikiViews12m) maxWikiViews12m = m.wikiViews12m;
        if (m.githubStars > maxGithubStars) maxGithubStars = m.githubStars;
        if (m.hnTotalPoints > maxHnTotalPoints) maxHnTotalPoints = m.hnTotalPoints;
    }

    for (const e of entries) {
        const m = e.metrics;

        // Popularity sub-signals (0..1)
        const sitelinksN = logNorm(m.sitelinks || 0, maxSitelinks);
        const wikiViewsN = logNorm(m.wikiViews12m || 0, maxWikiViews12m);
        const ghStarsN = logNorm(m.githubStars || 0, maxGithubStars);
        const hnPopN = logNorm(m.hnTotalPoints || 0, maxHnTotalPoints);

        // Weighted noisy-OR across available signals so single-source stars (e.g. Helvetica or Inter) stay high
        // and multi-source hits naturally reinforce each other.
        const rawPop = noisyOr([
            0.85 * wikiViewsN,
            0.70 * sitelinksN,
            0.84 * ghStarsN,
            0.46 * hnPopN,
        ]);

        // Trending sub-signals (0..1)
        let wikiTrend = 0;
        if (m.wikiViews12m != null && m.wikiViews12m > 0 && m.wikiMomentum != null) {
            // Map ratio 0.4 -> 0.05, 1.0 -> 0.45, 1.5 -> 0.72, >= 2.2 -> 0.95
            const ratioScore = clamp((m.wikiMomentum - 0.35) / 1.85, 0.05, 0.95);
            const volumeDamp = clamp(0.45 + 0.55 * wikiViewsN, 0.45, 1);
            wikiTrend = ratioScore * volumeDamp;
        } else if (m.sitelinks > 0) {
            // Subtle baseline for historical canon without fetched pageviews
            wikiTrend = 0.08 * sitelinksN;
        }

        let ghTrend = 0;
        if (m.githubStars > 0) {
            const pushedMs = m.githubPushedAt ? Date.parse(m.githubPushedAt) : NaN;
            const daysSincePush = Number.isFinite(pushedMs) ? (nowMs - pushedMs) / DAY_MS : 9999;
            let pushFreshness = 0.15;
            if (daysSincePush <= 90) pushFreshness = 1.0;
            else if (daysSincePush <= 180) pushFreshness = 0.85;
            else if (daysSincePush <= 365) pushFreshness = 0.65;
            else if (daysSincePush <= 730) pushFreshness = 0.38;

            const createdMs = m.githubCreatedAt ? Date.parse(m.githubCreatedAt) : NaN;
            const yearsOld = Number.isFinite(createdMs) ? (nowMs - createdMs) / (365.25 * DAY_MS) : 10;
            const launchBonus = yearsOld <= 1.5 ? 1.0 : yearsOld <= 3 ? 0.85 : yearsOld <= 5 ? 0.7 : 0.55;

            ghTrend = clamp(ghStarsN * pushFreshness * launchBonus * 0.95, 0, 0.95);
        }

        let hnTrend = 0;
        if (m.hnTotalPoints > 0 && m.hnDate) {
            const hnMs = Date.parse(m.hnDate);
            const monthsAgo = Number.isFinite(hnMs) ? (nowMs - hnMs) / (30.44 * DAY_MS) : 24;
            let recency = 0.45;
            if (monthsAgo <= 6) recency = 1.0;
            else if (monthsAgo <= 12) recency = 0.85;
            else if (monthsAgo <= 18) recency = 0.65;
            hnTrend = clamp((0.35 + 0.65 * hnPopN) * recency * 0.92, 0, 0.92);
        }

        const rawTrend = noisyOr([
            0.78 * wikiTrend,
            0.85 * ghTrend,
            0.82 * hnTrend,
        ]);

        e.popularitySignal = round4(rawPop);
        e.trendingSignal = round4(rawTrend);
    }

    // Re-scale top popularity slightly only if needed so max is <= 0.99 (clean 0..1 headroom)
    const maxPop = entries.reduce((acc, e) => Math.max(acc, e.popularitySignal), 0);
    if (maxPop > 0.99) {
        const scale = 0.99 / maxPop;
        for (const e of entries) e.popularitySignal = round4(e.popularitySignal * scale);
    }
    const maxTrend = entries.reduce((acc, e) => Math.max(acc, e.trendingSignal), 0);
    if (maxTrend > 0.99) {
        const scale = 0.99 / maxTrend;
        for (const e of entries) e.trendingSignal = round4(e.trendingSignal * scale);
    }

    entries.sort((a, b) => {
        if (b.popularitySignal !== a.popularitySignal) return b.popularitySignal - a.popularitySignal;
        if (b.trendingSignal !== a.trendingSignal) return b.trendingSignal - a.trendingSignal;
        return a.name.localeCompare(b.name);
    });

    return entries;
}

// ---------------------------------------------------------------------------
// Public entrypoint
// ---------------------------------------------------------------------------

function isCacheFresh(filePath, maxAgeHours) {
    if (!fs.existsSync(filePath)) return false;
    try {
        const stat = fs.statSync(filePath);
        const ageHours = (Date.now() - stat.mtimeMs) / (3600 * 1000);
        if (ageHours > maxAgeHours) return false;
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        return parsed && Array.isArray(parsed.entries) && parsed.entries.length > 0 && parsed.status !== "fallback";
    } catch {
        return false;
    }
}

async function collectCulturalNoise({ force = false, cacheMaxAgeHours = DEFAULT_CACHE_MAX_AGE_HOURS } = {}) {
    if (!force && isCacheFresh(OUTPUT_PATH, cacheMaxAgeHours)) {
        const cached = JSON.parse(fs.readFileSync(OUTPUT_PATH, "utf8"));
        return cached;
    }

    const startedAt = Date.now();
    const notes = [];
    const http = createHttpClient(notes);

    let wikidataRecords = [];
    let wikidataOk = false;
    let wikimediaOk = false;
    let githubRecords = [];
    let githubOk = false;
    let hnRecords = [];
    let hnOk = false;

    // 1. Wikidata SPARQL
    try {
        wikidataRecords = await fetchWikidataTypefaces(http);
        wikidataOk = wikidataRecords.length > 0;
        notes.push(
        `Wikidata SPARQL: ${wikidataRecords.length} verified typefaces (Q17451/Q58481926/Q2250008, sitelinks >= 3).`
    );
    } catch (err) {
        notes.push(`Wikidata SPARQL failed: ${err.message}`);
    }

    // 2. Wikimedia REST Pageviews API (only for Wikidata-verified typefaces)
    if (wikidataRecords.length > 0) {
        try {
            const pv = await fetchWikimediaPageviews(http, wikidataRecords, notes);
            for (const rec of wikidataRecords) {
                const patch = pv.results.get(rec.metrics.wikidataId);
                if (patch) Object.assign(rec.metrics, patch);
            }
            wikimediaOk = pv.results.size > 0 && !pv.stoppedFor429;
        } catch (err) {
            notes.push(`Wikimedia pageviews failed: ${err.message}`);
        }
    } else {
        notes.push("Wikimedia pageviews skipped because Wikidata returned 0 entries.");
    }

    // 3. GitHub Open-Source Font Repos API
    try {
        await sleep(GITHUB_SPACING_MS);
        const gh = await fetchGithubFontRepos(http, notes);
        githubRecords = gh.records;
        githubOk = gh.records.length > 0 && gh.failed === 0;
    } catch (err) {
        notes.push(`GitHub font repos collector failed: ${err.message}`);
    }

    // 4. Hacker News Algolia API
    try {
        await sleep(HN_SPACING_MS);
        const hn = await fetchHackerNewsFontStories(http, notes);
        hnRecords = hn.records;
        hnOk = hn.failed === 0;
    } catch (err) {
        notes.push(`HN Algolia collector failed: ${err.message}`);
    }

    const merged = mergeEntries(wikidataRecords, githubRecords, hnRecords);
    const entries = scoreAndSortEntries(merged);

    const anyOk = wikidataRecords.length > 0 || githubRecords.length > 0 || hnRecords.length > 0;
    const allOk = wikidataOk && wikimediaOk && githubOk && hnOk && http.state.http429Count === 0;
    const status = !anyOk ? "fallback" : allOk ? "ok" : "partial";

    const elapsedSec = Math.round(((Date.now() - startedAt) / 1000) * 100) / 100;
    notes.push(`Completed in ${elapsedSec}s (${entries.length} merged unique entries).`);

    const payload = {
        source: "cultural_noise",
        fetchedAt: new Date().toISOString(),
        status,
        requestCount: http.state.requestCount,
        http429Count: http.state.http429Count,
        notes,
        entries,
    };

    writeFileAtomic(OUTPUT_PATH, JSON.stringify(payload, null, 2));
    return payload;
}

module.exports = { collectCulturalNoise };

// ---------------------------------------------------------------------------
// Direct CLI execution
// ---------------------------------------------------------------------------

if (require.main === module) {
    const force = process.argv.includes("--force");
    const t0 = Date.now();
    collectCulturalNoise({ force })
        .then((res) => {
            const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
            const entries = res.entries || [];
            const wikidataCount = entries.filter((e) => e.metrics && e.metrics.wikidataId).length;
            const wikiPvCount = entries.filter((e) => e.metrics && e.metrics.wikiViews12m != null).length;
            const githubCount = entries.filter((e) => e.metrics && e.metrics.githubRepo).length;
            const hnCount = entries.filter((e) => e.metrics && e.metrics.hnTitle).length;
            const arabicCount = entries.filter((e) => e.isArabic).length;

            console.log(`status=${res.status} elapsed=${elapsed}s requests=${res.requestCount} http429=${res.http429Count}`);
            console.log(
                `entries=${entries.length} wikidata=${wikidataCount} wikiPageviews=${wikiPvCount} github=${githubCount} hn=${hnCount} arabic=${arabicCount}`
            );
            for (const note of res.notes || []) {
                console.log(`  note: ${note}`);
            }

            const benchmarks = [
                "helvetica",
                "gotham",
                "futura",
                "proxima nova",
                "inter",
                "geist",
                "spotify mix",
                "circular",
                "bricolage grotesque",
                "cairo",
                "jetbrains mono",
                "fira code",
                "cascadia code",
                "ibm plex",
                "maple mono",
                "monaspace",
                "vazirmatn",
                "departure mono",
            ];
            console.log("\nBenchmarks:");
            for (const b of benchmarks) {
                const slug = slugify(b);
                const hit = entries.find((e) => e.slug === slug || e.name.toLowerCase() === b);
                if (hit) {
                    const m = hit.metrics || {};
                    console.log(
                        `  HIT  ${hit.name} (pop=${hit.popularitySignal}, trend=${hit.trendingSignal}, sources=${(m.sources || []).join("+")}, sl=${m.sitelinks || 0}, wv12m=${m.wikiViews12m || 0}, gh=${m.githubStars || 0}, hn=${m.hnTotalPoints || 0})`
                    );
                } else {
                    console.log(`  MISS ${b}`);
                }
            }

            console.log("\nTop 15 by popularitySignal:");
            for (const e of entries.slice(0, 15)) {
                const m = e.metrics || {};
                console.log(
                    `  ${e.name} [pop=${e.popularitySignal}, trend=${e.trendingSignal}] (${(m.sources || []).join("+")}, sl=${m.sitelinks || 0}, wv=${m.wikiViews12m || 0}, gh=${m.githubStars || 0}, hn=${m.hnTotalPoints || 0})`
                );
            }
        })
        .catch((err) => {
            console.error("FATAL:", err);
            process.exit(1);
        });
}
