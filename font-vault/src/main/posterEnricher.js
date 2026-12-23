/**
 * Lazy, polite client-side Font Promo Poster Enricher v2.1 for Khototi v8.x (Phase T1 + T2).
 *
 * Strictly fetches up to 5 primary (+ up to 3 backup, max 8) unique PROMO POSTERS *OF*
 * THE FONT ITSELF (never "in-use" photos, designer portraits, review overlays, or Behance placeholders).
 *
 * Waterfall order:
 *   1. Primary — Original v4 Bing Color quoted multi-pass (250 ms gap) + Behance placeholder check.
 *      Stops immediately if >= 1 verified poster is found.
 *   2. Last-resort fallbacks (ONLY when Bing Color finds 0 verified posters):
 *      2a. Adobe Fonts Direct (strict `specimen_images_data` only — zero designer portraits)
 *      2b. Foundry Direct (payload.foundryUrl, skipping excluded/blog/social hosts)
 *      2c. DuckDuckGo Images JSON (2000 ms gap; HTTP 202 throttles immediately for 2-5 min)
 *      2d. Yandex Images
 *      2e. Bing B&W Fallback
 *
 * Design guarantees:
 *   - Non-destructive v4/v5/v6 -> v7 cache cleanup migration: keeps valid promo/foundry/800x400 Adobe hits,
 *     purges non-800x400 Adobe designer headshots, typographica/ilovetypography/fontsinuse/typewolf URLs,
 *     expanded bad-image patterns, and all empty misses.
 *   - Exact Behance placeholder PNG fingerprint verification (6243 B & 3727 B SHA-256, even on HTTP 200)
 *     invoked ONLY on `mir-s3-cdn-cf.behance.net` URLs.
 *   - Anti-poisoning miss guard: only persists a 24h miss when Bing Color AND at least one other search
 *     provider (DDG or Yandex) both succeeded unthrottled with `rawCount >= 5` and returned 0 valid posters.
 *   - Backward-compatible IPC contract: { ok, urls, fallbacks, source, cached }.
 */
const fs = require("fs");
const path = require("path");
const { app } = require("electron");
const providers = require("./posterProviders");

const {
    BEHANCE_PLACEHOLDER_FINGERPRINTS,
    normalizeKey,
    imageStemKey,
    isExcludedSiteUrl,
    isExcludedBlogUrl,
    isBehanceCdnUrl,
    isColorVerifiedSource,
    isBadImageUrl,
    getBehanceFallbackUrls,
    verifyBehanceCandidateUrl,
    resolveVerifiedBehanceCandidate,
    buildFontContext,
    scoreAndFilterCandidate,
    extractJsonArrayAfterKey,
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

const CACHE_VERSION = 7;
const GOAL_COUNT = 5;
const MAX_CANDIDATES = 8; // up to 5 primary + up to 3 backup candidates
const EARLY_STOP_COUNT = 3;
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MISS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (only for anti-poisoning-verified misses)
const RETRY_BACKOFF_MS = 2 * 60 * 1000; // 2 min in-memory backoff when deferred_throttled
const DEAD_URL_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_DEAD_URLS = 2000;
const MAX_CONCURRENT = 3;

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
        if (!k || isExcludedSiteUrl(k) || isExcludedBlogUrl(k)) continue;
        if (keepUrlsSet && !keepUrlsSet.has(k)) continue;
        const arr = Array.isArray(v) ? v : typeof v === "string" && v ? [v] : [];
        const clean = arr.filter(
            (u) =>
                typeof u === "string" &&
                /^https:\/\//i.test(u) &&
                !isExcludedSiteUrl(u) &&
                !isExcludedBlogUrl(u) &&
                !isBadImageUrl(u) &&
                u !== k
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

function isCleanMigratedUrl(u, source, isLegacyVersion) {
    if (typeof u !== "string" || !u) return false;
    if (isExcludedSiteUrl(u) || isExcludedBlogUrl(u) || isBadImageUrl(u)) return false;
    // Purge non-/800x400/ Adobe URLs from v4/v5/v6 caches (removes scraped designer headshots)
    if (isLegacyVersion && (source === "adobe_direct" || /^https:\/\/assets\.fonts\.adobe\.com\//i.test(u))) {
        if (!/\/800x400\//i.test(u)) return false;
    }
    return true;
}

/**
 * Non-destructive migration helper for v4/v5/v6 -> v7 poster caches.
 * - v7: keeps entries (stripping excluded/blog/bad URLs) & prunes deadUrls.
 * - v4/v5/v6: preserves valid non-empty hits (requiring /800x400/ for adobe_direct URLs),
 *   drops designer headshots, typographica/ilovetypography/fontsinuse/typewolf URLs, and all empty misses.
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
            const cleanUrls = rawUrls.filter((u) => isCleanMigratedUrl(u, entry.source, false));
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

    if (ver === 4 || ver === 5 || ver === 6) {
        const migrated = {
            version: CACHE_VERSION,
            entries: {},
            deadUrls: pruneDeadUrls(parsed.deadUrls, now),
        };
        for (const [key, entry] of Object.entries(parsed.entries)) {
            if (!entry || typeof entry !== "object") continue;
            const rawUrls = Array.isArray(entry.urls) ? entry.urls : [];
            if (rawUrls.length === 0) continue; // Drop all empty/poisoned misses from v4/v5/v6
            const cleanUrls = rawUrls.filter((u) => isCleanMigratedUrl(u, entry.source, true));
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
        if (!c || !c.url || isExcludedSiteUrl(c.url) || isExcludedBlogUrl(c.url) || isDeadUrl(c.url)) continue;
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
            if (
                typeof u === "string" &&
                /^https:\/\//i.test(u) &&
                !isExcludedSiteUrl(u) &&
                !isExcludedBlogUrl(u) &&
                !isBadImageUrl(u) &&
                u !== c.url
            ) {
                list.push(u);
            }
        }
        if (list.length > 0) {
            fallbacks[c.url] = [...new Set(list)];
        }
    }

    const sanitizedFallbacks = sanitizeFallbacksMap(fallbacks, keepSet);
    const primarySource = unique.length > 0 ? unique[0].source || sourceFallback : sourceFallback;
    const primaryTier = unique.length > 0 && typeof unique[0].trustTier === "number" ? unique[0].trustTier : null;
    return {
        urls,
        fallbacks: sanitizedFallbacks,
        source: primarySource,
        trustTier: primaryTier,
        uniqueCount: unique.length,
    };
}

/**
 * Verifies ONLY Behance CDN URLs inside the top candidate pool against 404/410
 * and exact placeholder PNG fingerprints (6243 B / 3727 B SHA-256).
 * Non-Behance URLs pass straight through untouched.
 */
async function verifyBehanceInPool(collected, behanceVerifyCache, opts = {}, poolLimit = MAX_CANDIDATES + 4) {
    const sorted = [...collected].sort((a, b) => (b.score || 0) - (a.score || 0));
    const topUnique = dedupeCandidateObjects(sorted, poolLimit);
    const toVerify = topUnique.filter((c) => isBehanceCdnUrl(c.url) && !behanceVerifyCache.has(c.url));

    if (toVerify.length > 0) {
        await Promise.all(
            toVerify.map(async (c) => {
                const origUrl = c.url;
                const resolved = await resolveVerifiedBehanceCandidate(origUrl, {
                    fetchFn: opts.fetchFn,
                    timeoutMs: opts.behanceTimeoutMs || 2500,
                    hashFn: opts.hashFn,
                    markDead: markPosterUrlDead,
                });
                behanceVerifyCache.set(origUrl, resolved);
            })
        );
    }

    const next = [];
    for (const c of collected) {
        if (!isBehanceCdnUrl(c.url)) {
            next.push(c);
            continue;
        }
        const status = behanceVerifyCache.get(c.url);
        if (!status) {
            next.push(c);
            continue;
        }
        if (status.ok) {
            if (status.url !== c.url) {
                next.push({ ...c, url: status.url });
            } else {
                next.push(c);
            }
        }
        // Failed Behance placeholder/404 is omitted from `next` (and variants already marked dead)
    }
    return next;
}

function hasMetEarlyStop(collected) {
    const unique = dedupeCandidateObjects(
        [...collected].sort((a, b) => (b.score || 0) - (a.score || 0)),
        MAX_CANDIDATES
    );
    if (unique.length < EARLY_STOP_COUNT) return false;
    const hasHighTrust = unique.some((c) => typeof c.trustTier === "number" && c.trustTier <= 1);
    const colorBehanceCount = unique.filter((c) => c.trustTier === 2 && c.isColorSource).length;
    return hasHighTrust || colorBehanceCount >= EARLY_STOP_COUNT;
}

/**
 * Runs the v2.1 multi-source waterfall with restored original v4 Bing quoted multi-pass color queries,
 * Behance placeholder verification, and strict anti-poisoning miss logic.
 */
async function fetchFontPromoPosters(payload, limit = MAX_CANDIDATES, opts = {}) {
    const ctx = buildFontContext(payload);
    if (ctx.famTokens.length === 0 || normalizeKey(ctx.family).length < 3) {
        return { urls: [], fallbacks: {}, source: "none", trustTier: null, cacheableMiss: true };
    }

    let collected = [];
    const fallbacks = {};
    const behanceVerifyCache = new Map();

    let bingColorSucceeded = false;
    let ddgSucceeded = false;
    let yandexSucceeded = false;

    const mergeResult = (res) => {
        if (!res) return;
        if (Array.isArray(res.candidates)) {
            for (const c of res.candidates) {
                if (c && c.url && !isExcludedSiteUrl(c.url) && !isExcludedBlogUrl(c.url) && !isDeadUrl(c.url)) {
                    collected.push(c);
                }
            }
        }
        if (res.fallbacks && typeof res.fallbacks === "object") {
            for (const [k, v] of Object.entries(res.fallbacks)) {
                if (isExcludedSiteUrl(k) || isExcludedBlogUrl(k)) continue;
                const existing = fallbacks[k] || [];
                const incoming = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
                fallbacks[k] = [...new Set([...existing, ...incoming])];
            }
        }
    };

    const uniqueCount = () => dedupeCandidateObjects(collected, MAX_CANDIDATES).length;
    const syncBehanceAndRemap = async () => {
        const before = collected;
        collected = await verifyBehanceInPool(collected, behanceVerifyCache, opts, Math.max(limit, MAX_CANDIDATES) + 4);
        for (const c of before) {
            const st = behanceVerifyCache.get(c.url);
            if (st && st.ok && st.url !== c.url && fallbacks[c.url]) {
                fallbacks[st.url] = [...new Set([...(fallbacks[st.url] || []), ...fallbacks[c.url]])];
            }
        }
    };

    const returnIfFound = async () => {
        if (uniqueCount() === 0) return null;
        await syncBehanceAndRemap();
        if (uniqueCount() === 0) return null;
        const builtEarly = buildWaterfallOutput(collected, fallbacks, "none", limit);
        if (builtEarly.urls.length === 0) return null;
        return {
            urls: builtEarly.urls,
            fallbacks: builtEarly.fallbacks,
            source: builtEarly.source,
            trustTier: builtEarly.trustTier,
            cacheableMiss: false,
        };
    };

    // 1. Primary — Original v4 Bing Color quoted multi-pass (250 ms polite gap)
    if (!isProviderCoolingDown("bing")) {
        // Pass A: foundry-scoped quoted query
        if (ctx.hasRealFoundry) {
            const qA = `"${ctx.family}" ${ctx.rawFoundry} font`;
            const pBingA = await fetchBingImages(qA, ctx, true, opts);
            if (pBingA.ok && !pBingA.throttled && pBingA.rawCount >= 5) bingColorSucceeded = true;
            mergeResult(pBingA);
        }

        // Pass B: type specimen / Behance font family
        if (uniqueCount() < EARLY_STOP_COUNT && !isProviderCoolingDown("bing")) {
            const qB = ctx.isArabic ? `"${ctx.family}" font family behance` : `"${ctx.family}" type specimen`;
            const pBingB = await fetchBingImages(qB, ctx, true, opts);
            if (pBingB.ok && !pBingB.throttled && pBingB.rawCount >= 5) bingColorSucceeded = true;
            mergeResult(pBingB);
        }

        // Pass C: broad quoted font family
        if (uniqueCount() < 2 && !isProviderCoolingDown("bing")) {
            const qC = `"${ctx.family}" font family`;
            const pBingC = await fetchBingImages(qC, ctx, true, opts);
            if (pBingC.ok && !pBingC.throttled && pBingC.rawCount >= 5) bingColorSucceeded = true;
            mergeResult(pBingC);
        }

        const primaryRes = await returnIfFound();
        if (primaryRes) return primaryRes;
    }

    // 2. Last-Resort Fallbacks (ONLY when Bing Color returned 0 verified posters)

    // 2a. Adobe Fonts Direct (strict specimen_images_data only — zero designer portraits)
    const pAdobe = await fetchAdobeFontsDirect(ctx, opts);
    mergeResult(pAdobe);
    const adobeRes = await returnIfFound();
    if (adobeRes) return adobeRes;

    // 2b. Foundry Direct (payload.foundryUrl, skipping excluded/blog/social hosts)
    const pFoundry = await fetchFoundryDirect(ctx, opts);
    mergeResult(pFoundry);
    const foundryRes = await returnIfFound();
    if (foundryRes) return foundryRes;

    // 2c. DuckDuckGo Images JSON (2000 ms gap; HTTP 202 throttles immediately)
    const qDdg = ctx.isArabic
        ? ctx.hasRealFoundry
            ? `"${ctx.family}" ${ctx.rawFoundry} font`
            : `"${ctx.family}" font behance`
        : `"${ctx.family}" type specimen`;
    const pDdg = await fetchDdgImages(qDdg, ctx, opts);
    if (pDdg.ok && !pDdg.throttled && pDdg.rawCount >= 5) ddgSucceeded = true;
    mergeResult(pDdg);
    const ddgRes = await returnIfFound();
    if (ddgRes) return ddgRes;

    // 2d. Yandex Images
    const qYandex = ctx.isArabic
        ? `"${ctx.family}" arabic font specimen`
        : ctx.hasRealFoundry
          ? `"${ctx.family}" ${ctx.rawFoundry} font`
          : `"${ctx.family}" font family`;
    const pYandex = await fetchYandexImages(qYandex, ctx, opts);
    if (pYandex.ok && !pYandex.throttled && pYandex.rawCount >= 5) yandexSucceeded = true;
    mergeResult(pYandex);
    const yandexRes = await returnIfFound();
    if (yandexRes) return yandexRes;

    // 2e. Bing B&W Fallback (only if 0 posters found across ALL prior providers)
    if (!isProviderCoolingDown("bing")) {
        const qBingBw = `"${ctx.family}" type specimen`;
        const pBingBw = await fetchBingImages(qBingBw, ctx, false, opts);
        mergeResult(pBingBw);
        const bwRes = await returnIfFound();
        if (bwRes) return bwRes;
    }

    // Final safety pass on Behance URLs before returning
    await syncBehanceAndRemap();

    const built = buildWaterfallOutput(collected, fallbacks, "none", limit);
    if (built.urls.length > 0) {
        return {
            urls: built.urls,
            fallbacks: built.fallbacks,
            source: built.source,
            trustTier: built.trustTier,
            cacheableMiss: false,
        };
    }

    // Anti-poisoning miss guard (v2.1 Fix 4):
    // ONLY allow caching a 24h miss when Bing Color AND at least one other search provider (DDG/Yandex)
    // both completed unthrottled with real search results (rawCount >= 5).
    const succeededSearchCount = (bingColorSucceeded ? 1 : 0) + (ddgSucceeded ? 1 : 0) + (yandexSucceeded ? 1 : 0);
    if (bingColorSucceeded && succeededSearchCount >= 2) {
        return {
            urls: [],
            fallbacks: {},
            source: "none",
            trustTier: null,
            cacheableMiss: true,
        };
    }

    return {
        urls: [],
        fallbacks: {},
        source: "deferred_throttled",
        trustTier: null,
        cacheableMiss: false,
    };
}

async function fetchVerifiedPostersForFont(payload = {}, opts = {}) {
    const key = String(payload.canonicalId || payload.id || "").trim();
    if (!key || !payload.family) {
        return { ok: false, urls: [], fallbacks: {}, source: "none", trustTier: null, cached: false };
    }

    const cache = ensureCacheLoaded();
    const existing = cache.entries[key];
    const now = Date.now();
    if (existing && typeof existing.checkedAt === "number") {
        const rawUrls = Array.isArray(existing.urls) ? existing.urls : [];
        const cleanUrls = rawUrls.filter((u) => !isExcludedSiteUrl(u) && !isExcludedBlogUrl(u) && !isDeadUrl(u, now));
        const ttl = rawUrls.length > 0 ? HIT_TTL_MS : MISS_TTL_MS;
        if (now - existing.checkedAt < ttl && (rawUrls.length === 0 || cleanUrls.length > 0)) {
            const cleanFallbacks = sanitizeFallbacksMap(existing.fallbacks, new Set(cleanUrls));
            return {
                ok: true,
                urls: cleanUrls,
                fallbacks: cleanFallbacks,
                source: existing.source || "cache",
                trustTier: typeof existing.trustTier === "number" ? existing.trustTier : null,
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
                trustTier: null,
                cached: false,
            };
        }
    }

    if (inFlight.has(key)) return inFlight.get(key);

    const task = (async () => {
        await acquireSlot();
        try {
            const { urls, fallbacks, source, trustTier, cacheableMiss } = await fetchFontPromoPosters(
                payload,
                MAX_CANDIDATES,
                opts
            );

            if (urls.length > 0 || cacheableMiss) {
                const entry = { urls, source, checkedAt: Date.now() };
                if (typeof trustTier === "number") entry.trustTier = trustTier;
                if (Object.keys(fallbacks || {}).length > 0) {
                    entry.fallbacks = fallbacks;
                }
                cache.entries[key] = entry;
                retryBackoffByKey.delete(key);
                scheduleSaveCache();
            } else {
                // Never poison the persistent cache with throttled/unverified empties
                retryBackoffByKey.set(key, Date.now() + RETRY_BACKOFF_MS);
            }

            const states = getProviderStates();
            const anyThrottled = Object.values(states).some((st) => st.disabledUntil > Date.now());
            return {
                ok: true,
                urls,
                fallbacks: fallbacks || {},
                source,
                trustTier: typeof trustTier === "number" ? trustTier : null,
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
    BEHANCE_PLACEHOLDER_FINGERPRINTS,
    getBehanceFallbackUrls,
    isBehanceCdnUrl,
    verifyBehanceCandidateUrl,
    resolveVerifiedBehanceCandidate,
    isExcludedSiteUrl,
    isExcludedBlogUrl,
    isColorVerifiedSource,
    isBadImageUrl,
    buildFontContext,
    scoreAndFilterCandidate,
    extractJsonArrayAfterKey,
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
