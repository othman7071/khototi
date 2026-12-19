#!/usr/bin/env node
/**
 * Strictly enriches catalog_master.json.gz with verified official showcase poster URLs
 * (`posterUrls[]`, goal: up to 5 unique thumbnails per font) ONLY from:
 *   1. Verified FontsInUse typeface pages (/typefaces/<id>/<slug>):
 *      - Official matching specimen sample (static/samples/.../<slug>.png)
 *      - Unique editorial use-media-items deduped strictly by <bucket>/<mediaId> (preferring @2x .webp)
 *   2. Verified MyFonts collection pages (/collections/<handle>) when accessible (auto-disabled on HTTP 429)
 *
 * Purges previously polluted/duplicate/unrelated posterUrls.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const ROOT_DIR = path.resolve(__dirname, "../..");
const SNAPSHOTS_DIR = path.join(ROOT_DIR, "vault_snapshots");
const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const GOAL_COUNT = 5;
let myFontsRateLimited = false;

function parseArgs(argv) {
    const out = { scope: "featured", limit: 0, workers: 8, skipMyFonts: false };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--scope") out.scope = String(argv[++i] || "featured");
        else if (argv[i] === "--limit") out.limit = Number(argv[++i]) || 0;
        else if (argv[i] === "--workers") out.workers = Math.max(1, Math.min(12, Number(argv[++i]) || 8));
        else if (argv[i] === "--skip-myfonts") out.skipMyFonts = true;
    }
    return out;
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

function sha256File(fp) {
    return crypto.createHash("sha256").update(fs.readFileSync(fp)).digest("hex");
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

async function fetchWithStatus(url, ms = 8500) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    try {
        const res = await fetch(url, {
            signal: ac.signal,
            headers: { "User-Agent": USER_AGENT, Accept: "application/json,text/html,*/*" },
        });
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

    // 1) Official specimen sample ONLY when filename stem matches font slug/family strictly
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

    // 2) Unique editorial use-media-items strictly deduped by <bucket>/<mediaId>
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
    return results.slice(0, limit);
}

async function fetchFontsInUsePosters(font) {
    const famNorm = normalizeKey(font.family);
    const slugNorm = normalizeKey(font.slug || font.canonicalId || font.family);
    if (!famNorm || famNorm.length < 3) return [];

    let typefaceUrl = "";
    if (font.fontsInUseUrl && /fontsinuse\.com\/typefaces\/\d+\//i.test(font.fontsInUseUrl)) {
        typefaceUrl = font.fontsInUseUrl;
    } else {
        const { text: searchHtml } = await fetchWithStatus(
            `https://fontsinuse.com/search?terms=${encodeURIComponent(font.family)}`,
            7500
        );
        if (!searchHtml) return [];
        const linkRe = /href="(\/typefaces\/(\d+)\/([^"#?]+))"/gi;
        for (const m of searchHtml.matchAll(linkRe)) {
            const candidateSlug = normalizeKey(m[3].replace(/-/g, " "));
            if (candidateSlug === famNorm || candidateSlug === slugNorm) {
                typefaceUrl = `https://fontsinuse.com${m[1]}`;
                break;
            }
        }
    }

    if (!typefaceUrl) return [];
    const { text: pageHtml } = await fetchWithStatus(typefaceUrl, 8500);
    if (!pageHtml) return [];
    return extractFiuPageImages(pageHtml, slugNorm, famNorm, GOAL_COUNT);
}

async function fetchMyFontsPosters(font) {
    if (myFontsRateLimited) return [];
    const q = String(font.family || "").trim();
    const famNorm = normalizeKey(q);
    const famClean = stripTitleNoise(q);
    if (!famNorm || famNorm.length < 3) return [];

    const { status, text: raw } = await fetchWithStatus(
        `https://www.myfonts.com/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=collection&resources[limit]=8`,
        6500
    );
    if (status === 429 || status === 403) {
        myFontsRateLimited = true;
        console.log(`[enrich_multi_thumbs] MyFonts returned HTTP ${status} — skipping MyFonts politely for rest of run.`);
        return [];
    }
    if (!raw) return [];
    try {
        const data = JSON.parse(raw);
        const cols = data?.resources?.results?.collections || [];
        const match = cols.find((c) => {
            const tNorm = normalizeKey(c.title);
            const tClean = stripTitleNoise(c.title);
            return tNorm === famNorm || tClean === famNorm || (famClean.length >= 4 && tClean === famClean);
        });
        if (!match || !match.handle) return [];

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

        const { text: html } = await fetchWithStatus(
            `https://www.myfonts.com/collections/${encodeURIComponent(match.handle)}`,
            8000
        );
        if (html) {
            const matches = [
                ...html.matchAll(
                    /https:\/\/cdn\.myfonts\.net\/[^"'\s)]+\/images\/pim\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi
                ),
                ...html.matchAll(
                    /https:\\\/\\\/cdn\.myfonts\.net\\\/[^"'\s)]+\/images\/pim\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi
                ),
                ...html.matchAll(
                    /https:\/\/(?:www\.)?myfonts\.com\/cdn\/shop\/files\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi
                ),
            ];
            for (const m of matches) {
                addUrl(m[0]);
                if (urls.length >= GOAL_COUNT) break;
            }
        }
        return urls.slice(0, GOAL_COUNT);
    } catch {
        return [];
    }
}

async function runPool(items, concurrency, fn) {
    let idx = 0;
    const workers = Array.from({ length: concurrency }, async () => {
        while (idx < items.length) {
            const cur = items[idx++];
            await fn(cur);
        }
    });
    await Promise.all(workers);
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.skipMyFonts) myFontsRateLimited = true;
    const t0 = Date.now();
    const catPath = path.join(SNAPSHOTS_DIR, "catalog_master.json.gz");
    const popPath = path.join(SNAPSHOTS_DIR, "popularity_and_packs.json.gz");
    const manPath = path.join(SNAPSHOTS_DIR, "manifest.json");

    const catObj = JSON.parse(zlib.gunzipSync(fs.readFileSync(catPath)).toString("utf8"));
    const popObj = JSON.parse(zlib.gunzipSync(fs.readFileSync(popPath)).toString("utf8"));
    const fonts = catObj.fonts || [];
    const byId = new Map(fonts.map((f) => [f.canonicalId, f]));

    // 1) Purge previously polluted/duplicate posterUrls across the whole catalog
    let purgedCount = 0;
    for (const f of fonts) {
        if (Array.isArray(f.posterUrls) && f.posterUrls.length > 0) {
            delete f.posterUrls;
            purgedCount++;
        }
    }
    console.log(`[enrich_multi_thumbs] Purged previous unverified posterUrls from ${purgedCount} fonts.`);

    // 2) Select target fonts
    const priorityIds = new Set();
    for (const pk of popObj.packs || []) {
        for (const id of pk.fontIds || []) priorityIds.add(id);
    }
    for (const arr of Object.values(popObj.shelves || {})) {
        if (Array.isArray(arr)) {
            for (const id of arr) priorityIds.add(id);
        }
    }
    const sorted = [...fonts].sort((a, b) => (b.popularity?.score || 0) - (a.popularity?.score || 0));
    for (const f of sorted.slice(0, args.scope === "all" ? 500 : 180)) priorityIds.add(f.canonicalId);
    if (args.scope === "all" || args.scope === "all-fiu") {
        for (const f of fonts) {
            if (f.fontsInUseUrl) priorityIds.add(f.canonicalId);
        }
    }

    let targets = [...priorityIds].map((id) => byId.get(id)).filter(Boolean);
    if (args.limit > 0) targets = targets.slice(0, args.limit);
    console.log(
        `[enrich_multi_thumbs] Strictly fetching up to ${GOAL_COUNT} unique FontsInUse/MyFonts thumbnails for ${targets.length} fonts (scope=${args.scope}, workers=${args.workers})...`
    );

    let updated = 0;
    let totalUrls = 0;
    let done = 0;
    await runPool(targets, args.workers, async (f) => {
        const [fiuUrls, mfUrls] = await Promise.all([
            fetchFontsInUsePosters(f),
            myFontsRateLimited ? Promise.resolve([]) : fetchMyFontsPosters(f),
        ]);
        const merged = [];
        const seen = new Set();
        for (const u of [...mfUrls, ...fiuUrls]) {
            const key = u.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(u);
            if (merged.length >= GOAL_COUNT) break;
        }
        if (merged.length > 0) {
            f.posterUrls = merged;
            updated++;
            totalUrls += merged.length;
        }
        done++;
        if (done % 50 === 0 || done === targets.length) {
            console.log(`[enrich_multi_thumbs] ${done}/${targets.length} checked | ${updated} verified (${totalUrls} unique URLs)`);
        }
    });

    const withMulti = fonts.filter((f) => Array.isArray(f.posterUrls) && f.posterUrls.length > 1).length;
    console.log(
        `[enrich_multi_thumbs] DONE in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${updated} fonts verified, ${totalUrls} unique URLs, ${withMulti} fonts with >=2 posters.`
    );

    fs.writeFileSync(catPath, zlib.gzipSync(JSON.stringify(catObj)));
    if (fs.existsSync(manPath)) {
        const man = JSON.parse(fs.readFileSync(manPath, "utf8"));
        const newSha = sha256File(catPath);
        const newBytes = fs.statSync(catPath).size;
        man.files = man.files || {};
        man.files.catalogMaster = {
            ...(man.files.catalogMaster || {}),
            path: "catalog_master.json.gz",
            bytes: newBytes,
            sha256: newSha,
        };
        man.checksums = man.checksums || {};
        man.checksums["catalog_master.json.gz"] = newSha;
        fs.writeFileSync(manPath, JSON.stringify(man, null, 2));
    }
}

main().catch((err) => {
    console.error("[enrich_multi_thumbs] FATAL:", err);
    process.exit(1);
});
