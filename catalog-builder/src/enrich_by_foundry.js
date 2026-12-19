#!/usr/bin/env node
/**
 * Resumable, polite foundry-first MyFonts thumbnail enricher for catalog_master.json.gz.
 *
 * Strategy:
 *   Instead of querying 60k–70k fonts individually, this script groups fonts by their
 *   foundry (default: verified Tier-3 foundries -> ~3,866 foundries covering ~37,064 fonts),
 *   sorted by font count descending so the highest-impact foundries run first.
 *
 *   For each foundry it:
 *     1. Resolves the foundry on MyFonts (strict vendor/collection match).
 *     2. Maps each local font in that foundry to its matching MyFonts collection handle.
 *     3. Fetches each matched collection page once and extracts up to 5 unique official
 *        specimen/poster URLs (deduped by image stem, filtered against logos/icons/badges).
 *     4. Persists progress after every foundry to catalog-builder/cache/myfonts_foundry_cache.json.
 *     5. Stops cleanly and saves progress immediately on HTTP 429 or 403 so you can resume
 *        later when MyFonts stops throttling.
 *
 * Usage:
 *   node catalog-builder/src/enrich_by_foundry.js --dry-run
 *   node catalog-builder/src/enrich_by_foundry.js --tier 3 --limit 50 --delay 1500
 *   node catalog-builder/src/enrich_by_foundry.js --tier all --delay 2000
 *   node catalog-builder/src/enrich_by_foundry.js --apply-only
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const ROOT_DIR = path.resolve(__dirname, "../..");
const SNAPSHOTS_DIR = path.join(ROOT_DIR, "vault_snapshots");
const CACHE_DIR = path.join(ROOT_DIR, "catalog-builder", "cache");
const CACHE_PATH = path.join(CACHE_DIR, "myfonts_foundry_cache.json");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

let stopRequested = false;
let rateLimitHit = null;

function parseArgs(argv) {
    const out = {
        tier: "3", // "3" | "2" | "all"
        limit: 0, // 0 = all remaining foundries
        delay: 1500, // polite ms delay between HTTP requests
        maxPosters: 5,
        dryRun: false,
        applyOnly: false,
        overwrite: false,
        resetState: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--tier") out.tier = String(argv[++i] || "3").toLowerCase();
        else if (a === "--limit") out.limit = Math.max(0, Number(argv[++i]) || 0);
        else if (a === "--delay") out.delay = Math.max(250, Number(argv[++i]) || 1500);
        else if (a === "--max-posters") out.maxPosters = Math.max(1, Math.min(10, Number(argv[++i]) || 5));
        else if (a === "--dry-run") out.dryRun = true;
        else if (a === "--apply-only") out.applyOnly = true;
        else if (a === "--overwrite") out.overwrite = true;
        else if (a === "--reset-state") out.resetState = true;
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
        String(str || "").replace(
            /\b(font family|fonts?|typeface|type foundry|foundry|collection|complete family|pro|std|ot|otf|ttf)\b/gi,
            ""
        )
    );
}

function sha256File(fp) {
    return crypto.createHash("sha256").update(fs.readFileSync(fp)).digest("hex");
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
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

function slugifyVendor(name) {
    return String(name || "")
        .toLowerCase()
        .replace(/&/g, "and")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function loadCache(resetState) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    if (resetState || !fs.existsSync(CACHE_PATH)) {
        return { version: 1, updatedAt: null, foundries: {} };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
        if (!parsed || typeof parsed !== "object" || !parsed.foundries) {
            return { version: 1, updatedAt: null, foundries: {} };
        }
        return parsed;
    } catch {
        return { version: 1, updatedAt: null, foundries: {} };
    }
}

function saveCache(cache) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    cache.updatedAt = new Date().toISOString();
    const tmp = `${CACHE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
    fs.renameSync(tmp, CACHE_PATH);
}

async function politeFetch(url, delayMs, timeoutMs = 10000) {
    if (stopRequested || rateLimitHit) return { status: 0, text: null, aborted: true };
    if (delayMs > 0) await sleep(delayMs);
    if (stopRequested || rateLimitHit) return { status: 0, text: null, aborted: true };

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
            rateLimitHit = { status: res.status, url, retryAfter: res.headers.get("retry-after") || null };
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

function extractMyFontsPosters(html, maxPosters) {
    if (!html) return [];
    const urls = [];
    const seenStems = new Set();

    const addUrl = (raw) => {
        let clean = decodeHtmlUrl(raw);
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
        for (const m of html.matchAll(re)) {
            addUrl(m[0]);
            if (urls.length >= maxPosters) return urls;
        }
    }
    return urls.slice(0, maxPosters);
}

/**
 * Extracts collection handles & titles from a MyFonts foundry/vendor HTML page.
 */
function parseCollectionsFromFoundryHtml(html) {
    const found = new Map(); // handle -> title
    if (!html) return found;

    // Match anchor tags linking to /collections/<handle>
    const anchorRe = /<a[^>]+href="\/collections\/([a-z0-9-]+)"[^>]*>([\s\S]{1,200}?)<\/a>/gi;
    for (const m of html.matchAll(anchorRe)) {
        const handle = m[1].toLowerCase();
        if (!handle || /^(all|new|hot|bestsellers|free|vendors|types)$/i.test(handle)) continue;
        const rawText = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (rawText && rawText.length >= 2 && rawText.length <= 80 && !found.has(handle)) {
            found.set(handle, rawText);
        }
    }

    // Also inspect embedded JSON collection objects if present
    const jsonHandleRe = /"handle"\s*:\s*"([a-z0-9-]+)"\s*,\s*"title"\s*:\s*"([^"]{2,80})"/gi;
    for (const m of html.matchAll(jsonHandleRe)) {
        const handle = m[1].toLowerCase();
        const title = decodeHtmlUrl(m[2]);
        if (handle && title && !found.has(handle)) found.set(handle, title);
    }

    return found;
}

function buildFoundryGroups(fonts, tierArg) {
    const groups = new Map(); // normKey -> { key, name, tier, fonts: [] }
    for (const f of fonts) {
        const name = String(f.foundry || "").trim();
        if (!name || /^unknown$/i.test(name)) continue;

        const tier = Number(f.foundryTier ?? 0);
        if (tierArg === "3" && !(tier === 3 || f.verifiedFoundry)) continue;
        if (tierArg === "2" && tier < 2) continue;

        const key = normalizeKey(name);
        if (!key || key.length < 2) continue;

        let g = groups.get(key);
        if (!g) {
            g = { key, name, tier, fonts: [] };
            groups.set(key, g);
        } else if (tier > g.tier) {
            g.tier = tier;
        }
        g.fonts.push(f);
    }

    // Sort highest font count first so early batches maximize catalog coverage
    return [...groups.values()].sort((a, b) => b.fonts.length - a.fonts.length);
}

function matchFontToCollection(font, collections) {
    const famNorm = normalizeKey(font.family);
    const famClean = stripTitleNoise(font.family);
    const slugNorm = normalizeKey(font.slug || font.canonicalId || font.family);
    if (!famNorm || famNorm.length < 3) return null;

    // 1) Strict exact title or handle match
    for (const [handle, title] of collections.entries()) {
        const tNorm = normalizeKey(title);
        const hNorm = normalizeKey(handle.replace(/-/g, " "));
        if (tNorm === famNorm || hNorm === famNorm || hNorm === slugNorm) {
            return { handle, title };
        }
    }

    // 2) Noise-stripped exact match (only for meaningful lengths >= 4)
    if (famClean.length >= 4) {
        for (const [handle, title] of collections.entries()) {
            const tClean = stripTitleNoise(title);
            const hClean = stripTitleNoise(handle.replace(/-/g, " "));
            if (tClean === famClean || hClean === famClean) {
                return { handle, title };
            }
        }
    }

    return null;
}

async function resolveFoundryCollections(foundryGroup, delayMs) {
    const fName = foundryGroup.name;
    const fNorm = normalizeKey(fName);
    const fClean = stripTitleNoise(fName);
    const slug = slugifyVendor(fName);

    // Strategy A: Direct MyFonts foundry collection page (/collections/<slug>-foundry or /collections/<slug>)
    const candidateUrls = [
        `https://www.myfonts.com/collections/vendors?q=${encodeURIComponent(fName)}`,
        `https://www.myfonts.com/collections/${encodeURIComponent(slug)}`,
    ];

    for (const url of candidateUrls) {
        const res = await politeFetch(url, delayMs);
        if (res.rateLimited || res.aborted) return { aborted: true, url, collections: new Map() };
        if (res.status === 200 && res.text) {
            const cols = parseCollectionsFromFoundryHtml(res.text);
            if (cols.size > 0) {
                // Verify the page actually references this foundry
                const pageNorm = normalizeKey(res.text.slice(0, 60000));
                if (pageNorm.includes(fNorm) || (fClean.length >= 4 && pageNorm.includes(fClean))) {
                    return { url, collections: cols };
                }
            }
        }
    }

    // Strategy B: Fallback to suggest.json for foundry name once
    const sugUrl = `https://www.myfonts.com/search/suggest.json?q=${encodeURIComponent(fName)}&resources[type]=collection&resources[limit]=10`;
    const sugRes = await politeFetch(sugUrl, delayMs);
    if (sugRes.rateLimited || sugRes.aborted) return { aborted: true, url: sugUrl, collections: new Map() };
    if (sugRes.status === 200 && sugRes.text) {
        try {
            const data = JSON.parse(sugRes.text);
            const list = data?.resources?.results?.collections || [];
            const cols = new Map();
            for (const c of list) {
                if (!c.handle || !c.title) continue;
                const tNorm = normalizeKey(c.title);
                const tClean = stripTitleNoise(c.title);
                if (tNorm === fNorm || (fClean.length >= 4 && tClean === fClean)) {
                    cols.set(c.handle.toLowerCase(), c.title);
                }
            }
            if (cols.size > 0) return { url: sugUrl, collections: cols };
        } catch {
            // ignore JSON parse errors
        }
    }

    return { url: null, collections: new Map() };
}

function applyCacheToCatalog(catObj, cache, { maxPosters, overwrite }) {
    const fonts = catObj.fonts || [];
    const byId = new Map(fonts.map((f) => [f.canonicalId, f]));

    let fontsUpdated = 0;
    let totalAddedUrls = 0;

    for (const rec of Object.values(cache.foundries)) {
        if (!rec || !rec.fontPosters) continue;
        for (const [cid, urls] of Object.entries(rec.fontPosters)) {
            if (!Array.isArray(urls) || urls.length === 0) continue;
            const font = byId.get(cid);
            if (!font) continue;

            const existing = overwrite || !Array.isArray(font.posterUrls) ? [] : font.posterUrls;
            const merged = [];
            const seenStems = new Set();

            for (const u of [...existing, ...urls]) {
                if (!u || isBadImageUrl(u)) continue;
                const stem = imageStemKey(u);
                if (!stem || seenStems.has(stem)) continue;
                seenStems.add(stem);
                merged.push(u);
                if (merged.length >= maxPosters) break;
            }

            if (merged.length > existing.length || (overwrite && merged.length > 0)) {
                totalAddedUrls += Math.max(0, merged.length - existing.length);
                font.posterUrls = merged;
                fontsUpdated++;
            }
        }
    }

    return { fontsUpdated, totalAddedUrls };
}

function saveCatalogAndManifest(catPath, manPath, catObj) {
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

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const catPath = path.join(SNAPSHOTS_DIR, "catalog_master.json.gz");
    const manPath = path.join(SNAPSHOTS_DIR, "manifest.json");

    if (!fs.existsSync(catPath)) {
        console.error(`[enrich_by_foundry] Missing snapshot: ${catPath}`);
        process.exit(1);
    }

    const catObj = JSON.parse(zlib.gunzipSync(fs.readFileSync(catPath)).toString("utf8"));
    const fonts = catObj.fonts || [];
    const groups = buildFoundryGroups(fonts, args.tier);
    const cache = loadCache(args.resetState);

    const coveredFonts = groups.reduce((acc, g) => acc + g.fonts.length, 0);
    const pendingGroups = groups.filter((g) => !cache.foundries[g.key] || cache.foundries[g.key].status === "error");
    const doneGroups = groups.length - pendingGroups.length;

    console.log(
        `[enrich_by_foundry] Loaded ${fonts.length.toLocaleString()} fonts | tier=${args.tier} -> ${groups.length.toLocaleString()} foundries (${coveredFonts.toLocaleString()} fonts)`
    );
    console.log(
        `[enrich_by_foundry] Cache: ${doneGroups.toLocaleString()} done, ${pendingGroups.length.toLocaleString()} pending (${CACHE_PATH})`
    );

    if (args.dryRun) {
        console.log("\nTop 15 pending foundries by font count:");
        for (const g of pendingGroups.slice(0, 15)) {
            console.log(`  - ${g.name} (tier ${g.tier}): ${g.fonts.length} fonts`);
        }
        return;
    }

    if (args.applyOnly) {
        const res = applyCacheToCatalog(catObj, cache, args);
        if (res.fontsUpdated > 0) {
            saveCatalogAndManifest(catPath, manPath, catObj);
            console.log(
                `[enrich_by_foundry] Applied cache -> updated ${res.fontsUpdated} fonts (+${res.totalAddedUrls} URLs) and refreshed manifest.json.`
            );
        } else {
            console.log("[enrich_by_foundry] Cache had no new URLs to apply.");
        }
        return;
    }

    process.on("SIGINT", () => {
        if (!stopRequested) {
            console.log("\n[enrich_by_foundry] SIGINT received — finishing current step and saving progress...");
            stopRequested = true;
        }
    });

    const batch = args.limit > 0 ? pendingGroups.slice(0, args.limit) : pendingGroups;
    console.log(
        `[enrich_by_foundry] Starting batch of ${batch.length} foundries (delay=${args.delay}ms, maxPosters=${args.maxPosters})...`
    );

    let processed = 0;
    let totalMatchedFonts = 0;
    let totalNewPosters = 0;

    for (const g of batch) {
        if (stopRequested || rateLimitHit) break;

        const lookup = await resolveFoundryCollections(g, args.delay);
        if (lookup.aborted) break;

        const rec = {
            name: g.name,
            tier: g.tier,
            status: lookup.collections.size > 0 ? "done" : "not_found",
            sourceUrl: lookup.url || null,
            checkedAt: new Date().toISOString(),
            fontCount: g.fonts.length,
            matchedFonts: 0,
            fontPosters: {},
        };

        if (lookup.collections.size > 0) {
            for (const font of g.fonts) {
                if (stopRequested || rateLimitHit) break;
                const match = matchFontToCollection(font, lookup.collections);
                if (!match) continue;

                const colUrl = `https://www.myfonts.com/collections/${encodeURIComponent(match.handle)}`;
                const colRes = await politeFetch(colUrl, args.delay);
                if (colRes.rateLimited || colRes.aborted) break;

                if (colRes.status === 200 && colRes.text) {
                    const posters = extractMyFontsPosters(colRes.text, args.maxPosters);
                    if (posters.length > 0) {
                        rec.fontPosters[font.canonicalId] = posters;
                        rec.matchedFonts++;
                        totalMatchedFonts++;
                        totalNewPosters += posters.length;
                    }
                }
            }
        }

        if (stopRequested || rateLimitHit) {
            // Only persist partial progress if we already matched something; otherwise keep foundry pending
            if (Object.keys(rec.fontPosters).length > 0) {
                rec.status = "error"; // re-check remainder next run
                cache.foundries[g.key] = rec;
                saveCache(cache);
            }
            break;
        }

        cache.foundries[g.key] = rec;
        saveCache(cache);
        processed++;

        console.log(
            `[enrich_by_foundry] (${processed}/${batch.length}) ${g.name} [${g.fonts.length} fonts] -> ${rec.status} | matched=${rec.matchedFonts}`
        );
    }

    if (rateLimitHit) {
        console.log(
            `\n[enrich_by_foundry] Stopped cleanly: MyFonts returned HTTP ${rateLimitHit.status} at ${rateLimitHit.url}` +
                (rateLimitHit.retryAfter ? ` (Retry-After: ${rateLimitHit.retryAfter})` : "") +
                `. Progress is saved — re-run later to resume.`
        );
    }

    const applied = applyCacheToCatalog(catObj, cache, args);
    if (applied.fontsUpdated > 0) {
        saveCatalogAndManifest(catPath, manPath, catObj);
        console.log(
            `[enrich_by_foundry] Saved catalog_master.json.gz + manifest.json (updated ${applied.fontsUpdated} fonts, +${applied.totalAddedUrls} URLs).`
        );
    }

    console.log(
        `[enrich_by_foundry] Summary: ${processed} foundries completed this run | ${totalMatchedFonts} matched fonts | ${totalNewPosters} posters cached.`
    );
}

main().catch((err) => {
    console.error("[enrich_by_foundry] FATAL:", err);
    process.exit(1);
});
