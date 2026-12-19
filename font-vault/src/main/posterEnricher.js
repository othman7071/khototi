/**
 * Lazy, polite client-side poster enricher for Khototi v8.0.
 *
 * Strictly fetches up to 5 unique, full-color verified showcase posters per font from:
 *   1. FontsInUse (/typefaces/<id>/<slug>):
 *      - Colorful editorial use-media-items deduped strictly by <bucket>/<mediaId>
 *   2. Color-filtered Search Index across strictly whitelisted typography & foundry domains
 *      (Behance, MyFonts, FontsInUse, Typographica, Typewolf, CreativeMarket, CreativeFabrica,
 *       YouWorkForThem, Fontspring, 29LT, TypeTogether, FutureFonts, PangramPangram, plus the
 *       font's own foundryUrl domain) with strict word-boundary title matching & sibling-modifier
 *      rejection to eliminate random photos and wrong-font collisions.
 *   3. Last-resort fallback: FontsInUse B&W specimen sample PNG ONLY when zero color posters exist.
 *
 * Design guarantees:
 *   - Persistent local cache in userData/poster_cache.json (v3: 30d hit TTL, 7d miss TTL).
 *   - Deduplicates in-flight requests for the same font ID.
 *   - Gentle global concurrency cap (max 2 in flight) + polite spacing.
 *   - Auto-disables any source for the session on HTTP 429/403 (never bypasses anti-bot gates).
 */
const fs = require("fs");
const path = require("path");
const { app } = require("electron");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CACHE_VERSION = 3;
const GOAL_COUNT = 5;
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_CONCURRENT = 2;
const MIN_GAP_MS = 220;

// Tier-1 dedicated typography foundries & editorial design galleries
const TIER1_TRUSTED_HOSTS = [
    "myfonts.com",
    "behance.net",
    "fontsinuse.com",
    "typographica.org",
    "typewolf.com",
    "fonts.adobe.com",
    "type-together.com",
    "29lt.com",
    "boutrosfonts.com",
    "fontshare.com",
    "futurefonts.xyz",
    "pangrampangram.com",
    "linotype.com",
    "monotype.com",
    "ilovetypography.com",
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
];

// Tier-2 curated font marketplaces & design showcases
const TIER2_TRUSTED_HOSTS = [
    "creativemarket.com",
    "creativefabrica.com",
    "fontspring.com",
    "youworkforthem.com",
    "fontbundles.net",
    "fontsquirrel.com",
    "fontspace.com",
    "dribbble.com",
    "envato.com",
    "elements.envato.com",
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

const DEDICATED_FONT_HOSTS = new Set([
    ...TIER1_TRUSTED_HOSTS.filter((h) => h !== "behance.net"),
    "fontspring.com",
    "youworkforthem.com",
    "fontbundles.net",
    "fontsquirrel.com",
    "fontspace.com",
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

let cachePath = null;
let cacheData = null;
let saveTimer = null;

let fiuDisabledForSession = false;
let searchIndexDisabledForSession = false;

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
    return /360x344|top_hat|duck|logo|avatar|icon|badge|placeholder|opengraph|google-fonts|fontshub|fondfont|favicon|sprite|nameplate|profile_pic|user_avatar|banner_ad|\/avatars\/|\/static\/samples\/|cards\.fontsinuse\.com|cardshot|pps\.services\.adobe\.com|\/api\/profile\//i.test(
        u
    );
}

function imageStemKey(u) {
    const clean = String(u || "").split("?")[0].toLowerCase();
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

function extractFiuPageImages(html, slugNorm, famNorm, limit = GOAL_COUNT) {
    if (!html) return { colorUrls: [], bwFallbackUrls: [] };
    const colorUrls = [];
    const bwFallbackUrls = [];

    // 1) Colorful editorial use-media-items strictly deduped by <bucket>/<mediaId>
    const byMediaId = new Map();
    const mediaRe =
        /https:\/\/assets\.fontsinuse\.com\/static\/use-media-items\/(\d+)\/(\d+)\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)/gi;
    for (const m of html.matchAll(mediaRe)) {
        const fullUrl = m[0];
        if (isBadImageUrl(fullUrl)) continue;
        const mediaKey = `${m[1]}/${m[2]}`;
        const prev = byMediaId.get(mediaKey);
        const is2x = /@2x/i.test(fullUrl);
        const isWebp = /\.webp$/i.test(fullUrl);
        const isFull = /\/full\//i.test(fullUrl);
        const score = (isFull ? 5 : 0) + (is2x ? 4 : 0) + (isWebp ? 2 : 1);
        if (!prev || score > prev.score) {
            byMediaId.set(mediaKey, { url: fullUrl, score });
        }
    }

    for (const item of byMediaId.values()) {
        if (colorUrls.length >= limit) break;
        colorUrls.push(item.url);
    }

    // 2) Keep B&W specimen sample PNG strictly as last-resort fallback
    const sampleRe = /https:\/\/assets\.fontsinuse\.com\/static\/samples\/[^"'\s)]+\.(?:png|jpg|jpeg|webp)/gi;
    for (const m of html.matchAll(sampleRe)) {
        const url = m[0];
        const stem = normalizeKey(path.basename(url.split("?")[0]).replace(/\.(png|jpg|jpeg|webp)$/i, ""));
        if (stem && (stem === slugNorm || stem === famNorm)) {
            bwFallbackUrls.push(url);
            break;
        }
    }

    return { colorUrls, bwFallbackUrls };
}

async function fetchFontsInUsePosters(payload) {
    if (fiuDisabledForSession) return { colorUrls: [], bwFallbackUrls: [] };
    const famNorm = normalizeKey(payload.family);
    const slugNorm = normalizeKey(payload.slug || payload.canonicalId || payload.family);
    if (!famNorm || famNorm.length < 3) return { colorUrls: [], bwFallbackUrls: [] };

    let typefaceUrl = "";
    if (payload.fontsInUseUrl && /fontsinuse\.com\/typefaces\/\d+\//i.test(payload.fontsInUseUrl)) {
        typefaceUrl = payload.fontsInUseUrl;
    } else {
        const res = await politeFetch(`https://fontsinuse.com/search?terms=${encodeURIComponent(payload.family)}`, 7000);
        if (res.rateLimited) {
            fiuDisabledForSession = true;
            return { colorUrls: [], bwFallbackUrls: [] };
        }
        if (!res.text) return { colorUrls: [], bwFallbackUrls: [] };
        const linkRe = /href="(\/typefaces\/(\d+)\/([^"#?]+))"/gi;
        for (const m of res.text.matchAll(linkRe)) {
            const candidateSlug = normalizeKey(m[3].replace(/-/g, " "));
            if (candidateSlug === famNorm || candidateSlug === slugNorm) {
                typefaceUrl = `https://fontsinuse.com${m[1]}`;
                break;
            }
        }
    }

    if (!typefaceUrl) return { colorUrls: [], bwFallbackUrls: [] };
    const pageRes = await politeFetch(typefaceUrl, 8000);
    if (pageRes.rateLimited) {
        fiuDisabledForSession = true;
        return { colorUrls: [], bwFallbackUrls: [] };
    }
    if (!pageRes.text) return { colorUrls: [], bwFallbackUrls: [] };
    return extractFiuPageImages(pageRes.text, slugNorm, famNorm, GOAL_COUNT);
}

/**
 * Checks if `titleTokens` contains the exact ordered phrase `famTokens`
 * AND does not immediately attach a conflicting sibling-font modifier (e.g. "Signature", "Script")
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

    // Reject conflicting sibling font modifiers right after/around the matched family name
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

function hasTypographyContext(title, pageUrl, host, foundryHost) {
    if (DEDICATED_FONT_HOSTS.has(host)) return true;
    if (foundryHost && hostMatches(host, foundryHost)) return true;
    const combined = `${title || ""} ${pageUrl || ""}`.toLowerCase();
    return /\b(font|fonts|typeface|specimen|typography|foundry|type\s+design|sans|serif|display|variable|arabic\s+type|opentype)\b|خط|حروف/i.test(
        combined
    );
}

async function queryBingTrustedColor(query, payload, famTokens, famSet, foundryTokens, foundryHost) {
    if (searchIndexDisabledForSession) return [];
    const url = `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&qft=+filterui:color2-color&form=IRFLTR`;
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
            if (!imgUrl || !pageUrl || !/^https:\/\//i.test(imgUrl)) continue;
            if (isBadImageUrl(imgUrl)) continue;

            // Skip tiny icons or ultra-skinny banners when dimensions are present
            const w = Number(obj.w || 0);
            const h = Number(obj.h || 0);
            if ((w > 0 && w < 240) || (h > 0 && h < 150)) continue;
            if (w > 0 && h > 0 && (w / h > 3.6 || h / w > 2.6)) continue;

            const host = extractHost(pageUrl);
            if (!host) continue;

            const combinedLow = `${title} ${pageUrl}`.toLowerCase();
            const foundryMatched =
                foundryTokens.length > 0 && foundryTokens.some((ft) => ft.length >= 3 && combinedLow.includes(ft));
            const isArabicFont = /ar/i.test(String(payload.script || ""));
            const hasArabicSignal = /\barabic\b|عربي|عربى|خط/i.test(combinedLow);

            let hostTierScore = 0;
            if (foundryHost && !GENERIC_FOUNDRY_NAMES.has(foundryHost) && hostMatches(host, foundryHost)) {
                hostTierScore = 35;
            } else if (TIER1_TRUSTED_HOSTS.some((d) => hostMatches(host, d))) {
                hostTierScore = 25;
            } else if (TIER2_TRUSTED_HOSTS.some((d) => hostMatches(host, d))) {
                // Craft marketplaces (CreativeFabrica, FontSpace, FontBundles) often host unrelated Latin
                // fonts with generic city/common names — require foundry match (or Arabic signal for AR fonts).
                const isGenericCraftMarket = /creativefabrica\.com|fontspace\.com|fontbundles\.net/i.test(host);
                if (isGenericCraftMarket && !foundryMatched && !(isArabicFont && hasArabicSignal)) {
                    continue;
                }
                hostTierScore = 15;
            } else {
                continue; // Strictly reject untrusted/random domains
            }

            if (!hasTypographyContext(title, pageUrl, host, foundryHost)) continue;

            const matchInfo = hasStrictFontTitleMatch(title, pageUrl, famTokens, famSet);
            if (!matchInfo.matched) continue;

            let score = hostTierScore + (matchInfo.exactTitleLead ? 12 : 0);
            if (foundryMatched) score += 22;
            if (isArabicFont && hasArabicSignal) score += 18;
            if (/behance\.net|myfonts\.com|fontsinuse\.com|typographica\.org/i.test(host)) {
                score += 8;
            }
            if (/\.(webp|jpg|jpeg|png)(\?|$)/i.test(imgUrl)) score += 3;

            candidates.push({ url: imgUrl, score, host });
        } catch {
            // ignore malformed JSON snippet
        }
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates;
}

async function fetchBingTrustedColorPosters(payload, limit = GOAL_COUNT) {
    if (searchIndexDisabledForSession) return [];
    const family = String(payload.family || "").trim();
    const famTokens = tokenizeWords(family);
    if (famTokens.length === 0 || normalizeKey(family).length < 3) return [];
    const famSet = new Set(famTokens);

    const rawFoundry = String(payload.foundry || "").trim();
    const hasRealFoundry = !GENERIC_FOUNDRY_NAMES.has(rawFoundry.toLowerCase());
    const foundryTokens = hasRealFoundry ? tokenizeWords(rawFoundry).filter((w) => w.length >= 3) : [];
    const rawFoundryHost = extractHost(payload.foundryUrl || "");
    const socialHosts = new Set(["instagram.com", "facebook.com", "twitter.com", "x.com", "vk.com", "vk.ru"]);
    const foundryHost = rawFoundryHost && !socialHosts.has(rawFoundryHost) ? rawFoundryHost : "";

    const isArabic = /ar/i.test(String(payload.script || ""));
    let ranked = [];

    // Pass 1: Foundry-scoped query when we have a real foundry (highest precision)
    if (hasRealFoundry) {
        const q1 = `"${family}" ${rawFoundry} font`;
        ranked = await queryBingTrustedColor(q1, payload, famTokens, famSet, foundryTokens, foundryHost);
    }

    // Pass 2: Specimen / Behance query if pass 1 returned fewer than 2 verified color posters
    if (ranked.length < 2 && !searchIndexDisabledForSession) {
        const q2 = isArabic ? `"${family}" font behance` : `"${family}" font specimen`;
        const more = await queryBingTrustedColor(q2, payload, famTokens, famSet, foundryTokens, foundryHost);
        ranked = [...ranked, ...more].sort((a, b) => b.score - a.score);
    }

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
            // 1) Try FontsInUse colorful editorial use-media-items first
            const fiu = await fetchFontsInUsePosters(payload);

            // 2) Fill remaining slots up to GOAL_COUNT with color-filtered trusted-domain posters
            let searchUrls = [];
            if (fiu.colorUrls.length < GOAL_COUNT && !searchIndexDisabledForSession) {
                searchUrls = await fetchBingTrustedColorPosters(payload, GOAL_COUNT);
            }

            const merged = [];
            const seen = new Set();
            const pushUnique = (u) => {
                if (!u) return;
                const k = imageStemKey(u) || u.toLowerCase();
                if (seen.has(k)) return;
                seen.add(k);
                merged.push(u);
            };

            for (const u of fiu.colorUrls) {
                pushUnique(u);
                if (merged.length >= GOAL_COUNT) break;
            }
            for (const u of searchUrls) {
                if (merged.length >= GOAL_COUNT) break;
                pushUnique(u);
            }

            // 3) Only use B&W specimen fallback if ZERO colorful posters were found
            let source = "none";
            if (fiu.colorUrls.length > 0 && searchUrls.length > 0) source = "mixed";
            else if (fiu.colorUrls.length > 0) source = "fiu";
            else if (searchUrls.length > 0) source = "trusted_index";
            else if (fiu.bwFallbackUrls.length > 0) {
                pushUnique(fiu.bwFallbackUrls[0]);
                source = "fiu_bw_fallback";
            }

            cache.entries[key] = { urls: merged, source, checkedAt: Date.now() };
            scheduleSaveCache();

            return {
                ok: true,
                urls: merged,
                source,
                cached: false,
                fiuRateLimited: fiuDisabledForSession,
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
