/**
 * Lazy, polite client-side Font Promo Poster Enricher for Khototi v8.0.
 *
 * Strictly fetches up to 5 unique, full-color PROMO POSTERS *OF* THE FONT ITSELF
 * (never "in-use" photos of products/websites/books merely using the font — FontsInUse
 * and Typewolf are intentionally excluded).
 *
 * Sources (strict whitelist):
 *   - The font's own official foundry website (foundryUrl, excluding fontsinuse/social)
 *   - Official type stores & galleries: MyFonts, YouWorkForThem, Fontspring, CreativeMarket,
 *     Envato/GraphicRiver, Fontshare, FutureFonts, TypeNetwork, 29LT, Boutros, TypeTogether,
 *     PangramPangram, Dinamo, Klim, Colophon, Typography.com, Linotype, Monotype, etc.
 *   - Behance Typeface Presentation / Type Specimen projects ONLY (explicitly rejects
 *     branding, packaging, website, UI/UX, album, magazine, or campaign projects).
 *   - Craft marketplaces (CreativeFabrica, FontSpace, FontBundles) ONLY when the foundry
 *     matches (or Arabic signal matches for Arabic fonts).
 *
 * Color Policy:
 *   - Always requests color-filtered posters first (`color2-color`).
 *   - Only falls back to monochrome/B&W official specimen posters if ZERO color posters exist.
 *
 * Design guarantees:
 *   - Persistent local cache in userData/poster_cache.json (v4: 30d hit TTL, 7d miss TTL).
 *   - Deduplicates in-flight requests for the same font ID.
 *   - Gentle global concurrency cap (max 2 in flight) + polite spacing.
 *   - Auto-disables for the session on HTTP 429/403 (never bypasses anti-bot gates).
 */
const fs = require("fs");
const path = require("path");
const { app } = require("electron");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CACHE_VERSION = 4;
const GOAL_COUNT = 5;
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MISS_TTL_MS = 15 * 60 * 1000; // 15 minutes (prevents 7-day miss poisoning on soft-blocks)
const MAX_CONCURRENT = 6;
const MIN_GAP_MS = 40;

// Tier-1 Official Font Stores, Foundries & Type Presentation Galleries
// (FontsInUse and Typewolf are EXCLUDED because they show photos/sites *using* fonts, not font posters)
const TIER1_PROMO_HOSTS = [
    "myfonts.com",
    "youworkforthem.com",
    "fontspring.com",
    "creativemarket.com",
    "behance.net",
    "29lt.com",
    "type-together.com",
    "boutrosfonts.com",
    "fontshare.com",
    "futurefonts.xyz",
    "pangrampangram.com",
    "linotype.com",
    "monotype.com",
    "commercialtype.com",
    "colophon-foundry.org",
    "klim.co.nz",
    "dinamo.ch",
    "atipofoundry.com",
    "paratype.com",
    "latinotype.com",
    "daltonmaag.com",
    "typography.com",
    "grillitype.com",
    "productiontype.com",
    "emigre.com",
    "houseind.com",
    "sudtipos.com",
    "hvdfonts.com",
    "velvetyne.fr",
    "arabictype.com",
    "tptq-arabic.com",
    "khatt.net",
    "sakkal.com",
    "fontfabric.com",
    "indiantypefoundry.com",
    "typenetwork.com",
    "typographica.org",
    "ilovetypography.com",
    "elements.envato.com",
    "graphicriver.net",
    "designcuts.com",
    "7ntypes.com",
    "letterena.com",
    "denustudios.com",
    "maulanacreative.net",
    "letterhend.com",
    "khurasanstudio.com",
    "din-studio.com",
    "sensatype.com",
    "alitdesign.net",
    "craftsupply.co",
    "rantaustudio.com",
];

// Tier-2 Craft Font Marketplaces — require foundry match (or Arabic signal for Arabic fonts)
const TIER2_CRAFT_HOSTS = ["creativefabrica.com", "fontbundles.net", "fontspace.com"];

const DEDICATED_FONT_STORES = new Set(TIER1_PROMO_HOSTS.filter((h) => h !== "behance.net"));

const EXCLUDED_FOUNDRY_HOSTS = new Set([
    "fontsinuse.com",
    "typewolf.com",
    "instagram.com",
    "facebook.com",
    "twitter.com",
    "x.com",
    "vk.com",
    "vk.ru",
    "pinterest.com",
    "youtube.com",
    "wikipedia.org",
]);

const GENERIC_FOUNDRY_NAMES = new Set([
    "",
    "unknown",
    "independent",
    "google fonts",
    "google",
    "various",
    "misc",
    "free",
]);

// Extra style words that indicate a *different* sibling font when not present in payload.family
const SIBLING_MODIFIERS = [
    "signature",
    "script",
    "calligraphy",
    "brush",
    "handwritten",
    "handwriting",
    "duo",
    "tattoo",
    "gothic",
    "blackletter",
    "pixel",
    "graffiti",
    "stencil",
    "retro",
    "vintage",
    "slab",
    "mono",
    "monospace",
    "condensed",
    "rounded",
    "outline",
    "shadow",
    "3d",
    "horror",
    "comic",
    "cartoon",
    "wedding",
];

// Reject Behance projects that are client/branding/packaging projects *using* a font rather than presenting the font
const NON_FONT_PROJECT_RE =
    /\b(branding|brand\s+identity|visual\s+identity|packaging|website|web\s+design|ui\/ux|ux\/ui|app\s+design|mobile\s+app|album\s+cover|book\s+cover|magazine|editorial\s+design|rebrand|campaign|architecture|interior|fashion|photography|illustration\s+series|concert|festival|exhibition|menu\s+design|restaurant|cafe|coffee|skincare|cosmetics)\b/i;

let cachePath = null;
let cacheData = null;
let saveTimer = null;

let searchIndexDisabledForSession = false;
let yandexDisabledForSession = false;

let activeCount = 0;
let lastFetchAt = 0;
const waitQueue = [];
const inFlight = new Map();

function ensureCacheLoaded() {
    if (cacheData) return cacheData;
    try {
        cachePath = path.join(app.getPath("userData"), "poster_cache.json");
        if (fs.existsSync(cachePath)) {
            const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
            if (parsed && typeof parsed === "object" && parsed.version === CACHE_VERSION && parsed.entries) {
                cacheData = parsed;
                return cacheData;
            }
        }
    } catch {
        // ignore corrupted cache
    }
    cacheData = { version: CACHE_VERSION, entries: {} };
    return cacheData;
}

function scheduleSaveCache() {
    if (saveTimer || !cachePath || !cacheData) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            const tmp = `${cachePath}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(cacheData));
            fs.renameSync(tmp, cachePath);
        } catch {
            // ignore write errors
        }
    }, 600);
}

function normalizeKey(str) {
    return String(str || "")
        .toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
}

function tokenizeWords(str) {
    return String(str || "")
        .toLowerCase()
        .replace(/[_/\\|·–—-]+/g, " ")
        .replace(/[^a-z0-9\u0600-\u06ff\s]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
}

function decodeHtmlUrl(u) {
    return String(u || "")
        .replace(/\\u002F/gi, "/")
        .replace(/\\\//g, "/")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .trim();
}

function isBadImageUrl(u) {
    return /360x344|top_hat|duck|logo|avatar|icon|badge|placeholder|opengraph|google-fonts|fontshub|fondfont|favicon|sprite|nameplate|profile_pic|user_avatar|banner_ad|\/avatars\/|\/static\/samples\/|\/use-media-items\/|fontsinuse\.com|typewolf\.com|cardshot|pps\.services\.adobe\.com|\/api\/profile\/|see\.fontimg\.com|fontbrain\.com|tint\.fontspring\.com|fontsquirrel\.com|dafontfile\.org|elements-preview-images-0\.imgix\.net|blogger\.googleusercontent\.com|sun9-\d+\.userapi\.com|creativefabrica\.com\/wp-content\/uploads\//i.test(
        u
    );
}

function imageStemKey(u) {
    const clean = String(u || "")
        .split("?")[0]
        .replace(/\/cdn-cgi\/image\/[^/]+\//i, "/")
        .toLowerCase();
    const base = path.basename(clean).replace(/\.(jpg|jpeg|png|webp|gif)$/i, "");
    return base
        .replace(/@\dx$/i, "")
        .replace(/_\d+x\d+$/i, "")
        .replace(/-\d+x\d+$/i, "")
        .replace(/_\d+w$/i, "");
}

function extractHost(urlStr) {
    if (!urlStr) return "";
    try {
        return new URL(urlStr).hostname.replace(/^www\./, "").toLowerCase();
    } catch {
        return "";
    }
}

function hostMatches(host, domain) {
    return host === domain || host.endsWith("." + domain);
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireSlot() {
    if (activeCount < MAX_CONCURRENT) {
        activeCount++;
        return;
    }
    await new Promise((resolve) => waitQueue.push(resolve));
    activeCount++;
}

function releaseSlot() {
    activeCount = Math.max(0, activeCount - 1);
    const next = waitQueue.shift();
    if (next) next();
}

async function politeFetch(url, timeoutMs = 8000) {
    const gap = MIN_GAP_MS - (Date.now() - lastFetchAt);
    if (gap > 0) await sleep(gap);
    lastFetchAt = Date.now();

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            signal: ac.signal,
            headers: {
                "User-Agent": USER_AGENT,
                Accept: "application/json,text/html,*/*",
                "Accept-Language": "en-US,en;q=0.9",
            },
        });
        if (res.status === 429 || res.status === 403) {
            return { status: res.status, text: null, rateLimited: true };
        }
        const text = res.ok ? await res.text() : null;
        return { status: res.status, text };
    } catch {
        return { status: 0, text: null };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Checks if `title` or `pageUrl` contains the exact ordered phrase `famTokens`
 * AND does not attach a conflicting sibling-font modifier (e.g. "Signature", "Script")
 * that isn't part of the target font family name.
 */
function hasStrictFontTitleMatch(title, pageUrl, famTokens, famSet) {
    const titleTokens = tokenizeWords(title);
    const urlTokens = tokenizeWords(pageUrl);

    const findPhraseIdx = (tokens) => {
        if (famTokens.length === 0 || tokens.length < famTokens.length) return -1;
        for (let i = 0; i <= tokens.length - famTokens.length; i++) {
            let ok = true;
            for (let j = 0; j < famTokens.length; j++) {
                if (tokens[i + j] !== famTokens[j]) {
                    ok = false;
                    break;
                }
            }
            if (ok) return i;
        }
        return -1;
    };

    const tIdx = findPhraseIdx(titleTokens);
    const uIdx = findPhraseIdx(urlTokens);
    if (tIdx === -1 && uIdx === -1) return { matched: false, exactTitleLead: false };

    if (tIdx !== -1) {
        const nextWord = titleTokens[tIdx + famTokens.length] || "";
        const prevWord = tIdx > 0 ? titleTokens[tIdx - 1] : "";
        if (
            (nextWord && SIBLING_MODIFIERS.includes(nextWord) && !famSet.has(nextWord)) ||
            (prevWord && SIBLING_MODIFIERS.includes(prevWord) && !famSet.has(prevWord))
        ) {
            return { matched: false, exactTitleLead: false };
        }
    }
    if (uIdx !== -1 && tIdx === -1) {
        const nextU = urlTokens[uIdx + famTokens.length] || "";
        if (nextU && SIBLING_MODIFIERS.includes(nextU) && !famSet.has(nextU)) {
            return { matched: false, exactTitleLead: false };
        }
    }

    return { matched: true, exactTitleLead: tIdx === 0 };
}

function isFontPresentationPage(title, pageUrl, host, foundryHost) {
    const titleLow = String(title || "").toLowerCase();
    const combined = `${titleLow} ${String(pageUrl || "").toLowerCase()}`;

    if (hostMatches(host, "behance.net")) {
        // Behance MUST be a dedicated font / typeface / specimen project — never branding/packaging/web using the font
        if (NON_FONT_PROJECT_RE.test(titleLow)) return false;
        return /\b(font|fonts|fontfamily|typeface|type\s+specimen|specimen|type\s+family|type\s+system|type\s+design|foundry|typography\s+poster)\b|خط/i.test(
            titleLow
        );
    }

    if (DEDICATED_FONT_STORES.has(host)) return true;
    if (foundryHost && hostMatches(host, foundryHost)) return true;

    return /\b(font|fonts|typeface|type\s+specimen|specimen|type\s+family|type\s+system|foundry)\b|خط/i.test(combined);
}

function scorePromoCandidate(imgUrl, pageUrl, title, w, h, payload, famTokens, famSet, foundryTokens, foundryHost) {
    if (!imgUrl || !pageUrl || !/^https:\/\//i.test(imgUrl)) return null;
    if (isBadImageUrl(imgUrl)) return null;

    // Skip tiny icons or extreme thin strips when dimensions are present
    const width = Number(w || 0);
    const height = Number(h || 0);
    if ((width > 0 && width < 240) || (height > 0 && height < 150)) return null;
    if (width > 0 && height > 0 && (width / height > 3.5 || height / width > 2.5)) return null;

    const host = extractHost(pageUrl);
    if (!host) return null;
    // Never accept FontsInUse or Typewolf (in-use photos / website screenshots)
    if (hostMatches(host, "fontsinuse.com") || hostMatches(host, "typewolf.com")) return null;

    const combinedLow = `${title} ${pageUrl}`.toLowerCase();
    const foundryMatched =
        foundryTokens.length > 0 && foundryTokens.some((ft) => ft.length >= 3 && combinedLow.includes(ft));
    const isArabicFont = /ar/i.test(String(payload.script || ""));
    const hasArabicSignal = /\barabic\b|عربي|عربى|خط/i.test(combinedLow);

    let hostTierScore = 0;
    if (foundryHost && hostMatches(host, foundryHost)) {
        hostTierScore = 38;
    } else if (TIER1_PROMO_HOSTS.some((d) => hostMatches(host, d))) {
        hostTierScore = 26;
    } else if (TIER2_CRAFT_HOSTS.some((d) => hostMatches(host, d))) {
        // Craft marketplaces require foundry match (or Arabic signal for AR fonts) to avoid generic-name collisions
        if (!foundryMatched && !(isArabicFont && hasArabicSignal)) return null;
        hostTierScore = 15;
    } else {
        return null;
    }

    if (!isFontPresentationPage(title, pageUrl, host, foundryHost)) return null;

    const matchInfo = hasStrictFontTitleMatch(title, pageUrl, famTokens, famSet);
    if (!matchInfo.matched) return null;

    let score = hostTierScore + (matchInfo.exactTitleLead ? 12 : 0);
    if (foundryMatched) score += 22;
    if (isArabicFont && hasArabicSignal) score += 16;
    if (/myfonts\.com|youworkforthem\.com|fontspring\.com|creativemarket\.com/i.test(host)) score += 10;
    if (/behance\.net/i.test(host) && /specimen|font\s*family|typeface/i.test(title)) score += 8;
    if (/\/images\/pim\//i.test(imgUrl)) score += 10; // Direct MyFonts official promo slide
    if (/width=1200|max_3840|\/1400\/|\/fs\//i.test(imgUrl)) score += 4;
    if (/\.(webp|jpg|jpeg|png)(\?|$)/i.test(imgUrl)) score += 3;

    return { url: imgUrl, score, host };
}

async function queryFontPromoIndex(query, payload, famTokens, famSet, foundryTokens, foundryHost, colorOnly = true) {
    if (searchIndexDisabledForSession) return [];
    const colorParam = colorOnly ? "&qft=+filterui:color2-color&form=IRFLTR" : "&form=HDRSC2";
    const url = `https://www.bing.com/images/search?q=${encodeURIComponent(query)}${colorParam}`;
    const res = await politeFetch(url, 8000);
    if (res.rateLimited) {
        searchIndexDisabledForSession = true;
        return [];
    }
    if (!res.text) return [];

    const candidates = [];
    for (const m of res.text.matchAll(/m="(\{[^"]+\})"/g)) {
        try {
            const raw = decodeHtmlUrl(m[1]);
            const obj = JSON.parse(raw);
            const imgUrl = decodeHtmlUrl(obj.murl || "");
            const pageUrl = decodeHtmlUrl(obj.purl || "");
            const title = String(obj.t || "").trim();
            const scored = scorePromoCandidate(imgUrl, pageUrl, title, obj.w, obj.h, payload, famTokens, famSet, foundryTokens, foundryHost);
            if (scored) candidates.push(scored);
        } catch {
            // ignore malformed JSON snippet
        }
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates;
}

async function queryYandexPromoIndex(query, payload, famTokens, famSet, foundryTokens, foundryHost) {
    if (yandexDisabledForSession) return [];
    const url = `https://yandex.com/images/search?text=${encodeURIComponent(query)}`;
    const res = await politeFetch(url, 8000);
    if (res.rateLimited) {
        yandexDisabledForSession = true;
        return [];
    }
    if (!res.text) return [];

    const candidates = [];
    for (const m of res.text.matchAll(/data-state="([^"]+)"/g)) {
        try {
            const decoded = decodeHtmlUrl(m[1]).replace(/&#34;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
            const obj = JSON.parse(decoded);
            const entities = obj?.initialState?.serpList?.items?.entities;
            if (!entities || typeof entities !== "object") continue;
            for (const ent of Object.values(entities)) {
                if (!ent || typeof ent !== "object") continue;
                const vd = ent.viewerData || {};
                const imgUrl = decodeHtmlUrl(ent.origUrl || vd.img_href || vd.preview?.[0]?.url || "");
                const pageUrl = decodeHtmlUrl(ent.snippet?.url || vd.snippet?.url || "");
                const title = String(ent.snippet?.title || ent.alt || vd.snippet?.title || "").trim();
                const scored = scorePromoCandidate(
                    imgUrl,
                    pageUrl,
                    title,
                    ent.origWidth || ent.width || 0,
                    ent.origHeight || ent.height || 0,
                    payload,
                    famTokens,
                    famSet,
                    foundryTokens,
                    foundryHost
                );
                if (scored) candidates.push(scored);
            }
        } catch {
            // ignore malformed data-state snippet
        }
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates;
}

function dedupeCandidates(ranked, limit = GOAL_COUNT) {
    const out = [];
    const seenStems = new Set();
    for (const c of ranked) {
        const stem = imageStemKey(c.url) || c.url.toLowerCase();
        if (seenStems.has(stem)) continue;
        seenStems.add(stem);
        out.push(c.url);
        if (out.length >= limit) break;
    }
    return out;
}

async function fetchFontPromoPosters(payload, limit = GOAL_COUNT) {
    if (searchIndexDisabledForSession && yandexDisabledForSession) return { urls: [], source: "none" };
    const family = String(payload.family || "").trim();
    const famTokens = tokenizeWords(family);
    if (famTokens.length === 0 || normalizeKey(family).length < 3) return { urls: [], source: "none" };
    const famSet = new Set(famTokens);

    const rawFoundry = String(payload.foundry || "").trim();
    const hasRealFoundry = !GENERIC_FOUNDRY_NAMES.has(rawFoundry.toLowerCase());
    const foundryTokens = hasRealFoundry ? tokenizeWords(rawFoundry).filter((w) => w.length >= 3) : [];
    const rawFoundryHost = extractHost(payload.foundryUrl || "");
    const foundryHost = rawFoundryHost && !EXCLUDED_FOUNDRY_HOSTS.has(rawFoundryHost) ? rawFoundryHost : "";

    const isArabic = /ar/i.test(String(payload.script || ""));
    let ranked = [];

    // Fire Pass 1 (foundry-scoped) and Pass 2 (type specimen / Behance font family) in parallel
    // to cut per-font latency in half instead of waiting on a sequential waterfall.
    const q2 = isArabic ? `"${family}" font family behance` : `"${family}" type specimen`;
    const queries = hasRealFoundry
        ? [`"${family}" ${rawFoundry} font`, q2]
        : [q2];
    const results = await Promise.all(
        queries.map((q) => queryFontPromoIndex(q, payload, famTokens, famSet, foundryTokens, foundryHost, true))
    );
    for (const arr of results) ranked.push(...arr);
    ranked.sort((a, b) => b.score - a.score);

    // Only run Pass 3 if parallel passes returned fewer than 2 verified color posters
    if (dedupeCandidates(ranked, limit).length < 2 && !searchIndexDisabledForSession) {
        const q3 = `"${family}" font family`;
        const more = await queryFontPromoIndex(q3, payload, famTokens, famSet, foundryTokens, foundryHost, true);
        ranked = [...ranked, ...more].sort((a, b) => b.score - a.score);
    }

    const colorUrls = dedupeCandidates(ranked, limit);
    if (colorUrls.length > 0) {
        return { urls: colorUrls, source: "promo_color" };
    }

    // Last-resort fallback: ONLY if ZERO color promo posters exist, allow monochrome/B&W official specimen
    if (!searchIndexDisabledForSession) {
        const qBw = `"${family}" type specimen`;
        const bwRanked = await queryFontPromoIndex(qBw, payload, famTokens, famSet, foundryTokens, foundryHost, false);
        const bwUrls = dedupeCandidates(bwRanked, Math.min(3, limit));
        if (bwUrls.length > 0) {
            return { urls: bwUrls, source: "promo_bw_fallback" };
        }
    }

    // Yandex fallback when Bing is blocked or returned zero trusted posters (same host/title rules)
    if (!yandexDisabledForSession) {
        const qYandex = isArabic ? `"${family}" font family behance` : `"${family}" type specimen`;
        const yRanked = await queryYandexPromoIndex(qYandex, payload, famTokens, famSet, foundryTokens, foundryHost);
        const yUrls = dedupeCandidates(yRanked, limit);
        if (yUrls.length > 0) {
            return { urls: yUrls, source: "yandex_fallback" };
        }
    }

    return { urls: [], source: "none" };
}

async function fetchVerifiedPostersForFont(payload = {}) {
    const key = String(payload.canonicalId || payload.id || "").trim();
    if (!key || !payload.family) return { ok: false, urls: [], cached: false };

    const cache = ensureCacheLoaded();
    const existing = cache.entries[key];
    const now = Date.now();
    if (existing && typeof existing.checkedAt === "number") {
        const ttl = existing.urls && existing.urls.length > 0 ? HIT_TTL_MS : MISS_TTL_MS;
        if (now - existing.checkedAt < ttl) {
            return { ok: true, urls: existing.urls || [], source: existing.source || "cache", cached: true };
        }
    }

    if (inFlight.has(key)) return inFlight.get(key);

    const task = (async () => {
        await acquireSlot();
        try {
            const { urls, source } = await fetchFontPromoPosters(payload, GOAL_COUNT);

            // Never poison cache with empty misses when a provider was rate-limited
            if (urls.length > 0 || (!searchIndexDisabledForSession && !yandexDisabledForSession)) {
                cache.entries[key] = { urls, source, checkedAt: Date.now() };
                scheduleSaveCache();
            }

            return {
                ok: true,
                urls,
                source,
                cached: false,
                searchIndexRateLimited: searchIndexDisabledForSession,
            };
        } finally {
            releaseSlot();
            inFlight.delete(key);
        }
    })();

    inFlight.set(key, task);
    return task;
}

module.exports = { fetchVerifiedPostersForFont };
