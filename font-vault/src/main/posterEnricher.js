/**
 * Lazy, polite client-side poster enricher for Khototi v8.0.
 *
 * Strictly fetches up to 5 unique verified showcase posters per font ONLY from:
 *   1. FontsInUse (/typefaces/<id>/<slug>):
 *      - Official matching specimen sample (static/samples/.../<slug>.png)
 *      - Unique editorial use-media-items deduped strictly by <bucket>/<mediaId>
 *   2. MyFonts (/collections/<handle>) when accessible (auto-disabled for session on HTTP 429/403)
 *
 * Design guarantees:
 *   - Persistent local cache in userData/poster_cache.json (30d hit TTL, 7d miss TTL).
 *   - Deduplicates in-flight requests for the same font ID.
 *   - Gentle global concurrency cap (max 2 in flight) + polite spacing.
 *   - Never bypasses rate limits or Cloudflare challenges.
 */
const fs = require("fs");
const path = require("path");
const { app } = require("electron");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const GOAL_COUNT = 5;
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_CONCURRENT = 2;
const MIN_GAP_MS = 250;

let cachePath = null;
let cacheData = null;
let saveTimer = null;

let myFontsDisabledForSession = false;
let fiuDisabledForSession = false;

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
            if (parsed && typeof parsed === "object" && parsed.version === 2 && parsed.entries) {
                cacheData = parsed;
                return cacheData;
            }
        }
    } catch {
        // ignore corrupted cache
    }
    cacheData = { version: 2, entries: {} };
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

function stripTitleNoise(str) {
    return normalizeKey(
        String(str || "").replace(/\b(font family|fonts?|typeface|collection|complete family)\b/gi, "")
    );
}

function decodeHtmlUrl(u) {
    return String(u || "")
        .replace(/\\u002F/gi, "/")
        .replace(/\\\//g, "/")
        .replace(/&amp;/g, "&")
        .trim();
}

function isBadImageUrl(u) {
    return /360x344|top_hat|duck|logo|avatar|icon|badge|placeholder|opengraph|google-fonts|fontshub|fondfont|favicon|sprite|nameplate/i.test(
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
    if (!html) return [];
    const results = [];

    // 1) Prefer colorful editorial use-media-items strictly deduped by <bucket>/<mediaId>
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
        if (results.length >= limit) break;
        results.push(item.url);
    }

    // 2) Only fall back to B&W specimen sample PNG if zero colorful editorial posters exist
    if (results.length === 0) {
        const sampleRe = /https:\/\/assets\.fontsinuse\.com\/static\/samples\/[^"'\s)]+\.(?:png|jpg|jpeg|webp)/gi;
        const seenSamples = new Set();
        for (const m of html.matchAll(sampleRe)) {
            const url = m[0];
            if (isBadImageUrl(url)) continue;
            const stem = normalizeKey(path.basename(url.split("?")[0]).replace(/\.(png|jpg|jpeg|webp)$/i, ""));
            if (stem && (stem === slugNorm || stem === famNorm) && !seenSamples.has(stem)) {
                seenSamples.add(stem);
                results.push(url);
                break;
            }
        }
    }

    return results.slice(0, limit);
}

async function fetchFontsInUsePosters(payload) {
    if (fiuDisabledForSession) return [];
    const famNorm = normalizeKey(payload.family);
    const slugNorm = normalizeKey(payload.slug || payload.canonicalId || payload.family);
    if (!famNorm || famNorm.length < 3) return [];

    let typefaceUrl = "";
    if (payload.fontsInUseUrl && /fontsinuse\.com\/typefaces\/\d+\//i.test(payload.fontsInUseUrl)) {
        typefaceUrl = payload.fontsInUseUrl;
    } else {
        const res = await politeFetch(`https://fontsinuse.com/search?terms=${encodeURIComponent(payload.family)}`, 7500);
        if (res.rateLimited) {
            fiuDisabledForSession = true;
            return [];
        }
        if (!res.text) return [];
        const linkRe = /href="(\/typefaces\/(\d+)\/([^"#?]+))"/gi;
        for (const m of res.text.matchAll(linkRe)) {
            const candidateSlug = normalizeKey(m[3].replace(/-/g, " "));
            if (candidateSlug === famNorm || candidateSlug === slugNorm) {
                typefaceUrl = `https://fontsinuse.com${m[1]}`;
                break;
            }
        }
    }

    if (!typefaceUrl) return [];
    const pageRes = await politeFetch(typefaceUrl, 8500);
    if (pageRes.rateLimited) {
        fiuDisabledForSession = true;
        return [];
    }
    if (!pageRes.text) return [];
    return extractFiuPageImages(pageRes.text, slugNorm, famNorm, GOAL_COUNT);
}

async function fetchMyFontsPosters(payload) {
    if (myFontsDisabledForSession) return [];
    const q = String(payload.family || "").trim();
    const famNorm = normalizeKey(q);
    const famClean = stripTitleNoise(q);
    if (!famNorm || famNorm.length < 3) return [];

    const sugRes = await politeFetch(
        `https://www.myfonts.com/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=collection&resources[limit]=8`,
        6500
    );
    if (sugRes.rateLimited) {
        myFontsDisabledForSession = true;
        return [];
    }
    if (!sugRes.text) return [];

    try {
        const data = JSON.parse(sugRes.text);
        const cols = data?.resources?.results?.collections || [];
        const match = cols.find((c) => {
            const tNorm = normalizeKey(c.title);
            const tClean = stripTitleNoise(c.title);
            return tNorm === famNorm || tClean === famNorm || (famClean.length >= 4 && tClean === famClean);
        });
        if (!match || !match.handle) return [];

        const colRes = await politeFetch(
            `https://www.myfonts.com/collections/${encodeURIComponent(match.handle)}`,
            8000
        );
        if (colRes.rateLimited) {
            myFontsDisabledForSession = true;
            return [];
        }
        if (!colRes.text) return [];

        const urls = [];
        const seenStems = new Set();
        const addUrl = (u) => {
            let clean = decodeHtmlUrl(u);
            if (!clean) return;
            if (clean.startsWith("//")) clean = "https:" + clean;
            if (!/^https?:\/\//i.test(clean) || isBadImageUrl(clean)) return;
            const stem = imageStemKey(clean);
            if (!stem || seenStems.has(stem)) return;
            seenStems.add(stem);
            urls.push(clean);
        };

        const patterns = [
            /https:\/\/cdn\.myfonts\.net\/[^"'\s)]+\/images\/pim\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi,
            /https:\\\/\\\/cdn\.myfonts\.net\\\/[^"'\s)]+\/images\/pim\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi,
            /https:\/\/(?:www\.)?myfonts\.com\/cdn\/shop\/files\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi,
        ];
        for (const re of patterns) {
            for (const m of colRes.text.matchAll(re)) {
                addUrl(m[0]);
                if (urls.length >= GOAL_COUNT) return urls;
            }
        }
        return urls.slice(0, GOAL_COUNT);
    } catch {
        return [];
    }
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
            const fiuUrls = await fetchFontsInUsePosters(payload);
            let mfUrls = [];
            if (fiuUrls.length < GOAL_COUNT && !myFontsDisabledForSession) {
                mfUrls = await fetchMyFontsPosters(payload);
            }

            const merged = [];
            const seen = new Set();
            for (const u of [...fiuUrls, ...mfUrls]) {
                if (!u || isBadImageUrl(u)) continue;
                const k = imageStemKey(u) || u.toLowerCase();
                if (seen.has(k)) continue;
                seen.add(k);
                merged.push(u);
                if (merged.length >= GOAL_COUNT) break;
            }

            const source =
                fiuUrls.length > 0 && mfUrls.length > 0
                    ? "mixed"
                    : fiuUrls.length > 0
                      ? "fiu"
                      : mfUrls.length > 0
                        ? "myfonts"
                        : "none";

            cache.entries[key] = { urls: merged, source, checkedAt: Date.now() };
            scheduleSaveCache();

            return {
                ok: true,
                urls: merged,
                source,
                cached: false,
                myFontsRateLimited: myFontsDisabledForSession,
                fiuRateLimited: fiuDisabledForSession,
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
