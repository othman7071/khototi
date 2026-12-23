/**
 * Lazy, polite client-side Font Promo Poster Enricher v2 for Khototi v8.x (Phase T1 + T2).
 *
 * Strictly fetches up to 5 primary (+ up to 3 backup, max 8) unique PROMO POSTERS *OF*
 * THE FONT ITSELF (never "in-use" photos — fontsinuse.com and typewolf.com are strictly excluded).
 *
 * Waterfall order (stops once >= 3 unique high-quality posters are collected):
 *   1. Adobe Fonts Direct (fonts.adobe.com/fonts/<slug>)
 *   2. Foundry Direct (payload.foundryUrl, strictly excluding FontsInUse/Typewolf/social)
 *   3. DuckDuckGo Images JSON (duckduckgo.com/i.js) — primary search
 *   4. Yandex Images (yandex.com/images/search) — secondary search
 *   5. Bing Images — polite last-resort fallback (color first, B&W only if 0 prior hits)
 *
 * Design guarantees:
 *   - Non-destructive v4/v5 -> v6 cache migration: keeps valid non-empty hits (+ fallbacks),
 *     drops poisoned empty misses, and strips any FontsInUse/Typewolf URLs.
 *   - Persistent deadUrls map (14-day TTL, max 2,000 entries) without banning CDN patterns.
 *   - Per-provider cooldown state machine (15m on 429/403, 5m on 2x empty HTTP 200 / challenge).
 *   - Never caches throttled/errored empties as 24h misses.
 *   - Removes blocking 10x HEAD storm; returns optional `fallbacks` map keyed by URL.
 *   - Backward-compatible IPC contract: { ok, urls, fallbacks, source, cached }.
 */
const fs = require("fs");
const path = require("path");
const { app } = require("electron");
const providers = require("./posterProviders");

const {
    normalizeKey,
    imageStemKey,
    isExcludedSiteUrl,
    isBadImageUrl,
    getBehanceFallbackUrls,
    buildFontContext,
    getProviderStates,
    resetProviderStates,
    isProviderCoolingDown,
    recordProviderResult,
    dedupeAdobeAssets,
    parseAdobeFontsAssets,
    fetchAdobeFontsDirect,
    parseFoundryHtml,
    fetchFoundryDirect,
    parseDdgResults,
    fetchDdgImages,
    parseYandexHtml,
    fetchYandexImages,
    parseBingHtml,
    fetchBingImages,
} = providers;

const CACHE_VERSION = 6;
const GOAL_COUNT = 5;
const MAX_CANDIDATES = 8; // up to 5 primary + up to 3 backup candidates
const EARLY_STOP_COUNT = 3;
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MISS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (only for legitimate unthrottled misses)
const RETRY_BACKOFF_MS = 15 * 60 * 1000; // 15 min in-memory backoff when all providers throttled
const DEAD_URL_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_DEAD_URLS = 2000;
const MAX_CONCURRENT = 2;

let cachePath = null;
let cacheData = null;
let saveTimer = null;

let activeCount = 0;
const waitQueue = [];
const inFlight = new Map();
const retryBackoffByKey = new Map();

function sanitizeFallbacksMap(rawFallbacks, keepUrlsSet = null) {
    const out = {};
    if (!rawFallbacks || typeof rawFallbacks !== "object") return out;
    for (const [k, v] of Object.entries(rawFallbacks)) {
        if (!k || isExcludedSiteUrl(k)) continue;
        if (keepUrlsSet && !keepUrlsSet.has(k)) continue;
        const arr = Array.isArray(v) ? v : typeof v === "string" && v ? [v] : [];
        const clean = arr.filter(
            (u) => typeof u === "string" && /^https:\/\//i.test(u) && !isExcludedSiteUrl(u) && !isBadImageUrl(u) && u !== k
        );
        if (clean.length > 0) {
            out[k] = [...new Set(clean)];
        }
    }
    return out;
}

function pruneDeadUrls(rawDeadUrls, now = Date.now()) {
    const out = {};
    if (!rawDeadUrls || typeof rawDeadUrls !== "object") return out;
    const valid = [];
    for (const [u, ts] of Object.entries(rawDeadUrls)) {
        if (!u || typeof ts !== "number") continue;
        if (now - ts < DEAD_URL_TTL_MS) {
            valid.push([u, ts]);
        }
    }
    valid.sort((a, b) => b[1] - a[1]);
    for (const [u, ts] of valid.slice(0, MAX_DEAD_URLS)) {
        out[u] = ts;
    }
    return out;
}

/**
 * Pure non-destructive migration helper for v4/v5/v6 poster caches.
 * - v6: keeps entries (strips excluded URLs) & prunes deadUrls.
 * - v4/v5: keeps every entry with non-empty cleaned URLs (+ fallbacks), drops empty misses.
 */
function migrateCacheData(parsed, now = Date.now()) {
    const fresh = { version: CACHE_VERSION, entries: {}, deadUrls: {} };
    if (!parsed || typeof parsed !== "object" || !parsed.entries || typeof parsed.entries !== "object") {
        return { data: fresh, migrated: false };
    }

    const ver = Number(parsed.version || 0);
    if (ver === CACHE_VERSION) {
        const cleaned = {
            version: CACHE_VERSION,
            entries: {},
            deadUrls: pruneDeadUrls(parsed.deadUrls, now),
        };
        let changed = false;
        for (const [key, entry] of Object.entries(parsed.entries)) {
            if (!entry || typeof entry !== "object") {
                changed = true;
                continue;
            }
            const rawUrls = Array.isArray(entry.urls) ? entry.urls : [];
            const cleanUrls = rawUrls.filter((u) => typeof u === "string" && u && !isExcludedSiteUrl(u));
            if (cleanUrls.length !== rawUrls.length) changed = true;
            if (rawUrls.length > 0 && cleanUrls.length === 0) {
                changed = true;
                continue;
            }
            const keepSet = new Set(cleanUrls);
            const cleanFallbacks = sanitizeFallbacksMap(entry.fallbacks, keepSet);
            const nextEntry = {
                urls: cleanUrls,
                source: entry.source || "cache",
                checkedAt: typeof entry.checkedAt === "number" ? entry.checkedAt : now,
            };
            if (Object.keys(cleanFallbacks).length > 0) {
                nextEntry.fallbacks = cleanFallbacks;
            }
            cleaned.entries[key] = nextEntry;
        }
        return { data: cleaned, migrated: changed };
    }

    if (ver === 4 || ver === 5) {
        const migrated = {
            version: CACHE_VERSION,
            entries: {},
            deadUrls: pruneDeadUrls(parsed.deadUrls, now),
        };
        for (const [key, entry] of Object.entries(parsed.entries)) {
            if (!entry || typeof entry !== "object") continue;
            const rawUrls = Array.isArray(entry.urls) ? entry.urls : [];
            if (rawUrls.length === 0) continue; // Drop poisoned empty misses from v4/v5
            const cleanUrls = rawUrls.filter((u) => typeof u === "string" && u && !isExcludedSiteUrl(u));
            if (cleanUrls.length === 0) continue;
            const keepSet = new Set(cleanUrls);
            const cleanFallbacks = sanitizeFallbacksMap(entry.fallbacks, keepSet);
            const nextEntry = {
                urls: cleanUrls,
                source: entry.source || "cache",
                checkedAt: typeof entry.checkedAt === "number" ? entry.checkedAt : now,
            };
            if (Object.keys(cleanFallbacks).length > 0) {
                nextEntry.fallbacks = cleanFallbacks;
            }
            migrated.entries[key] = nextEntry;
        }
        return { data: migrated, migrated: true };
    }

    return { data: fresh, migrated: false };
}

function ensureCacheLoaded() {
    if (cacheData) return cacheData;
    try {
        cachePath = path.join(app.getPath("userData"), "poster_cache.json");
        if (fs.existsSync(cachePath)) {
            const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
            const { data, migrated } = migrateCacheData(parsed);
            cacheData = data;
            if (migrated) scheduleSaveCache();
            return cacheData;
        }
    } catch {
        // ignore corrupted cache
    }
    cacheData = { version: CACHE_VERSION, entries: {}, deadUrls: {} };
    return cacheData;
}

function scheduleSaveCache() {
    if (saveTimer || !cachePath || !cacheData) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        flushSaveCache();
    }, 600);
    if (typeof saveTimer.unref === "function") saveTimer.unref();
}

function flushSaveCache() {
    if (!cachePath || !cacheData) return;
    try {
        const dir = path.dirname(cachePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        cacheData.deadUrls = pruneDeadUrls(cacheData.deadUrls);
        const tmp = `${cachePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(cacheData));
        fs.renameSync(tmp, cachePath);
    } catch {
        // ignore write errors
    }
}

function isDeadUrl(url, now = Date.now()) {
    const cache = ensureCacheLoaded();
    const ts = cache.deadUrls?.[url];
    return typeof ts === "number" && now - ts < DEAD_URL_TTL_MS;
}

function markPosterUrlDead(url, now = Date.now()) {
    const u = String(url || "").trim();
    if (!u || !/^https?:\/\//i.test(u)) return;
    const cache = ensureCacheLoaded();
    if (!cache.deadUrls) cache.deadUrls = {};
    cache.deadUrls[u] = now;
    cache.deadUrls = pruneDeadUrls(cache.deadUrls, now);
    scheduleSaveCache();
}

function resetCacheForTesting() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    cachePath = null;
    cacheData = null;
    activeCount = 0;
    waitQueue.length = 0;
    inFlight.clear();
    retryBackoffByKey.clear();
    resetProviderStates();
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

function dedupeCandidateObjects(ranked, limit = MAX_CANDIDATES) {
    const out = [];
    const seenStems = new Set();
    for (const c of ranked) {
        if (!c || !c.url || isExcludedSiteUrl(c.url) || isDeadUrl(c.url)) continue;
        const stem = imageStemKey(c.url) || c.url.toLowerCase();
        if (seenStems.has(stem)) continue;
        seenStems.add(stem);
        out.push(c);
        if (out.length >= limit) break;
    }
    return out;
}

function buildWaterfallOutput(allCandidates, allFallbacks, sourceFallback = "none", limit = MAX_CANDIDATES) {
    const sorted = [...allCandidates].sort((a, b) => (b.score || 0) - (a.score || 0));
    const unique = dedupeCandidateObjects(sorted, Math.min(limit, MAX_CANDIDATES));
    const urls = unique.map((c) => c.url);
    const keepSet = new Set(urls);
    const fallbacks = {};

    for (const c of unique) {
        const list = [];
        const rawA = Array.isArray(c.fallbacks) ? c.fallbacks : [];
        const rawB = Array.isArray(allFallbacks[c.url]) ? allFallbacks[c.url] : [];
        for (const u of [...rawA, ...rawB]) {
            if (typeof u === "string" && /^https:\/\//i.test(u) && !isExcludedSiteUrl(u) && !isBadImageUrl(u) && u !== c.url) {
                list.push(u);
            }
        }
        if (list.length > 0) {
            fallbacks[c.url] = [...new Set(list)];
        }
    }

    const sanitizedFallbacks = sanitizeFallbacksMap(fallbacks, keepSet);
    const primarySource = unique.length > 0 ? unique[0].source || sourceFallback : sourceFallback;
    return { urls, fallbacks: sanitizedFallbacks, source: primarySource, uniqueCount: unique.length };
}

/**
 * Runs the T2 multi-source waterfall sequentially, stopping early once >= 3 unique posters exist.
 */
async function fetchFontPromoPosters(payload, limit = MAX_CANDIDATES, opts = {}) {
    const ctx = buildFontContext(payload);
    if (ctx.famTokens.length === 0 || normalizeKey(ctx.family).length < 3) {
        return { urls: [], fallbacks: {}, source: "none", cacheableMiss: true };
    }

    const collected = [];
    const fallbacks = {};
    let anySearchSucceeded = false;

    const mergeResult = (res) => {
        if (!res) return;
        if (Array.isArray(res.candidates)) {
            for (const c of res.candidates) {
                if (c && c.url && !isExcludedSiteUrl(c.url) && !isDeadUrl(c.url)) {
                    collected.push(c);
                }
            }
        }
        if (res.fallbacks && typeof res.fallbacks === "object") {
            for (const [k, v] of Object.entries(res.fallbacks)) {
                if (isExcludedSiteUrl(k)) continue;
                const existing = fallbacks[k] || [];
                const incoming = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
                fallbacks[k] = [...new Set([...existing, ...incoming])];
            }
        }
    };

    const currentUniqueCount = () => dedupeCandidateObjects(collected, MAX_CANDIDATES).length;

    // Provider 1: Adobe Fonts Direct (fastest, official, zero search rate limit)
    const p1 = await fetchAdobeFontsDirect(ctx, opts);
    mergeResult(p1);

    // Provider 2: Foundry Direct (payload.foundryUrl, skipping excluded/FontsInUse/Typewolf hosts)
    if (currentUniqueCount() < EARLY_STOP_COUNT) {
        const p2 = await fetchFoundryDirect(ctx, opts);
        mergeResult(p2);
    }

    // Provider 3: DuckDuckGo Images JSON (primary search, single query)
    if (currentUniqueCount() < EARLY_STOP_COUNT) {
        const qDdg = ctx.isArabic
            ? ctx.hasRealFoundry
                ? `"${ctx.family}" ${ctx.rawFoundry} font`
                : `"${ctx.family}" font behance`
            : `"${ctx.family}" type specimen`;
        const p3 = await fetchDdgImages(qDdg, ctx, opts);
        if (p3.ok && !p3.throttled) anySearchSucceeded = true;
        mergeResult(p3);
    }

    // Provider 4: Yandex Images (secondary search, single query)
    if (currentUniqueCount() < EARLY_STOP_COUNT) {
        const qYandex = ctx.isArabic
            ? `"${ctx.family}" arabic font specimen`
            : ctx.hasRealFoundry
              ? `"${ctx.family}" ${ctx.rawFoundry} font`
              : `"${ctx.family}" font family`;
        const p4 = await fetchYandexImages(qYandex, ctx, opts);
        if (p4.ok && !p4.throttled) anySearchSucceeded = true;
        mergeResult(p4);
    }

    // Provider 5: Bing Images (polite last-resort fallback, single query per pass)
    if (currentUniqueCount() < EARLY_STOP_COUNT) {
        const qBingColor = ctx.isArabic ? `"${ctx.family}" font family behance` : `"${ctx.family}" type specimen`;
        const p5a = await fetchBingImages(qBingColor, ctx, true, opts);
        if (p5a.ok && !p5a.throttled) anySearchSucceeded = true;
        mergeResult(p5a);
    }

    // Optional B&W Bing fallback ONLY if ZERO posters were found across all prior providers
    if (currentUniqueCount() === 0 && !isProviderCoolingDown("bing")) {
        const qBingBw = `"${ctx.family}" type specimen`;
        const p5b = await fetchBingImages(qBingBw, ctx, false, opts);
        if (p5b.ok && !p5b.throttled) anySearchSucceeded = true;
        mergeResult(p5b);
    }

    const built = buildWaterfallOutput(collected, fallbacks, "none", limit);
    if (built.urls.length > 0) {
        return {
            urls: built.urls,
            fallbacks: built.fallbacks,
            source: built.source,
            cacheableMiss: false,
        };
    }

    if (anySearchSucceeded) {
        return {
            urls: [],
            fallbacks: {},
            source: "none",
            cacheableMiss: true,
        };
    }

    return {
        urls: [],
        fallbacks: {},
        source: "deferred_throttled",
        cacheableMiss: false,
    };
}

async function fetchVerifiedPostersForFont(payload = {}, opts = {}) {
    const key = String(payload.canonicalId || payload.id || "").trim();
    if (!key || !payload.family) return { ok: false, urls: [], fallbacks: {}, source: "none", cached: false };

    const cache = ensureCacheLoaded();
    const existing = cache.entries[key];
    const now = Date.now();
    if (existing && typeof existing.checkedAt === "number") {
        const rawUrls = Array.isArray(existing.urls) ? existing.urls : [];
        const cleanUrls = rawUrls.filter((u) => !isExcludedSiteUrl(u) && !isDeadUrl(u, now));
        const ttl = rawUrls.length > 0 ? HIT_TTL_MS : MISS_TTL_MS;
        if (now - existing.checkedAt < ttl && (rawUrls.length === 0 || cleanUrls.length > 0)) {
            const cleanFallbacks = sanitizeFallbacksMap(existing.fallbacks, new Set(cleanUrls));
            return {
                ok: true,
                urls: cleanUrls,
                fallbacks: cleanFallbacks,
                source: existing.source || "cache",
                cached: true,
            };
        }
    }

    if (!opts.bypassRetryBackoff) {
        const retryUntil = retryBackoffByKey.get(key) || 0;
        if (retryUntil > now) {
            return {
                ok: true,
                urls: [],
                fallbacks: {},
                source: "deferred_throttled",
                cached: false,
            };
        }
    }

    if (inFlight.has(key)) return inFlight.get(key);

    const task = (async () => {
        await acquireSlot();
        try {
            const { urls, fallbacks, source, cacheableMiss } = await fetchFontPromoPosters(payload, MAX_CANDIDATES, opts);

            if (urls.length > 0 || cacheableMiss) {
                const entry = { urls, source, checkedAt: Date.now() };
                if (Object.keys(fallbacks || {}).length > 0) {
                    entry.fallbacks = fallbacks;
                }
                cache.entries[key] = entry;
                retryBackoffByKey.delete(key);
                scheduleSaveCache();
            } else {
                // Never poison the persistent cache with throttled/errored empties
                retryBackoffByKey.set(key, Date.now() + RETRY_BACKOFF_MS);
            }

            const states = getProviderStates();
            const anyThrottled = Object.values(states).some((st) => st.disabledUntil > Date.now());
            return {
                ok: true,
                urls,
                fallbacks: fallbacks || {},
                source,
                cached: false,
                searchIndexRateLimited: anyThrottled,
            };
        } finally {
            releaseSlot();
            inFlight.delete(key);
        }
    })();

    inFlight.set(key, task);
    return task;
}

module.exports = {
    fetchVerifiedPostersForFont,
    fetchFontPromoPosters,
    migrateCacheData,
    markPosterUrlDead,
    flushSaveCache,
    resetCacheForTesting,
    CACHE_VERSION,
    GOAL_COUNT,
    MAX_CANDIDATES,
    HIT_TTL_MS,
    MISS_TTL_MS,
    RETRY_BACKOFF_MS,
    DEAD_URL_TTL_MS,
    // Re-exports from posterProviders.js for tests & callers
    getBehanceFallbackUrls,
    isExcludedSiteUrl,
    isBadImageUrl,
    buildFontContext,
    dedupeAdobeAssets,
    parseAdobeFontsAssets,
    parseFoundryHtml,
    parseDdgResults,
    parseYandexHtml,
    parseBingHtml,
    getProviderStates,
    resetProviderStates,
    recordProviderResult,
    isProviderCoolingDown,
    fetchAdobeFontsDirect,
    fetchFoundryDirect,
    fetchDdgImages,
    fetchYandexImages,
    fetchBingImages,
};
