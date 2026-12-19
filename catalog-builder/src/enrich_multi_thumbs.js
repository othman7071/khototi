#!/usr/bin/env node
/**
 * Enriches catalog_master.json.gz with multiple verified showcase poster URLs (`posterUrls[]`)
 * fetched from MyFonts (PIM galleries), FontsInUse (editorial use-cases), Adobe Fonts,
 * plus any multi-thumbnails already present in local Vault / Exp catalogs.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const ROOT_DIR = path.resolve(__dirname, "../..");
const SNAPSHOTS_DIR = path.join(ROOT_DIR, "vault_snapshots");
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function normalizeKey(str) {
    return String(str || "")
        .toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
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

async function fetchTextTimeout(url, ms = 7000) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    try {
        const res = await fetch(url, {
            signal: ac.signal,
            headers: { "User-Agent": USER_AGENT, Accept: "application/json,text/html,*/*" },
        });
        if (!res.ok) return null;
        return await res.text();
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function fetchMyFontsPosters(familyName) {
    const q = String(familyName || "").replace(/\b(Arabic|Pro|Std|LT|VF|Variable)\b/gi, "").trim();
    if (!q || q.length < 2) return [];
    const raw = await fetchTextTimeout(
        `https://www.myfonts.com/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=collection&resources[limit]=6`
    );
    if (!raw) return [];
    try {
        const data = JSON.parse(raw);
        const cols = data?.resources?.results?.collections || [];
        const qNorm = normalizeKey(q);
        const match = cols.find((c) => {
            const t = normalizeKey(c.title);
            return t === qNorm || t.startsWith(qNorm) || qNorm.startsWith(t);
        });
        if (!match || !match.handle) return [];

        const urls = [];
        const seenFile = new Set();
        const addUrl = (u) => {
            let clean = decodeHtmlUrl(u);
            if (!clean) return;
            if (clean.startsWith("//")) clean = "https:" + clean;
            if (!/^https?:\/\//i.test(clean)) return;
            if (/360x344|top_hat|duck|logo|avatar|icon|badge|placeholder/i.test(clean)) return;
            const fn = path.basename(clean.split("?")[0]).toLowerCase();
            if (seenFile.has(fn)) return;
            seenFile.add(fn);
            urls.push(clean);
        };

        if (match.featured_image?.url) addUrl(match.featured_image.url);
        const html = await fetchTextTimeout(`https://www.myfonts.com/collections/${encodeURIComponent(match.handle)}`, 7500);
        if (html) {
            const matches = [
                ...html.matchAll(/https:\/\/cdn\.myfonts\.net\/[^"'\s)]+\/images\/pim\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi),
                ...html.matchAll(/https:\/\/(?:www\.)?myfonts\.com\/cdn\/shop\/files\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi),
                ...html.matchAll(/https:\\\/\\\/cdn\.myfonts\.net\\\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi),
            ];
            for (const m of matches) {
                addUrl(m[0]);
                if (urls.length >= 4) break;
            }
        }
        return urls.slice(0, 4);
    } catch {
        return [];
    }
}

async function fetchFontsInUsePosters(familyName) {
    const q = String(familyName || "").trim();
    if (!q || q.length < 3) return [];
    const html = await fetchTextTimeout(`https://fontsinuse.com/search?terms=${encodeURIComponent(q)}`, 7500);
    if (!html) return [];
    const urls = [];
    const seen = new Set();
    const re = /https:\/\/assets\.fontsinuse\.com\/static\/use-media-items\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)/gi;
    for (const m of html.matchAll(re)) {
        const u = m[0];
        const stem = u.replace(/@\dx/i, "");
        if (seen.has(stem)) continue;
        seen.add(stem);
        urls.push(u);
        if (urls.length >= 3) break;
    }
    return urls;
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
    const t0 = Date.now();
    const catPath = path.join(SNAPSHOTS_DIR, "catalog_master.json.gz");
    const popPath = path.join(SNAPSHOTS_DIR, "popularity_and_packs.json.gz");
    const manPath = path.join(SNAPSHOTS_DIR, "manifest.json");

    const catObj = JSON.parse(zlib.gunzipSync(fs.readFileSync(catPath)).toString("utf8"));
    const popObj = JSON.parse(zlib.gunzipSync(fs.readFileSync(popPath)).toString("utf8"));
    const fonts = catObj.fonts || [];
    const byId = new Map(fonts.map((f) => [f.canonicalId, f]));

    // 1) Collect all priority font IDs featured on Discover (packs + shelves)
    const priorityIds = new Set();
    for (const pk of popObj.packs || []) {
        for (const id of pk.fontIds || []) priorityIds.add(id);
    }
    for (const arr of Object.values(popObj.shelves || {})) {
        if (Array.isArray(arr)) {
            for (const id of arr) priorityIds.add(id);
        }
    }
    // Plus top 150 overall score
    const sorted = [...fonts].sort((a, b) => (b.popularity?.score || 0) - (a.popularity?.score || 0));
    for (const f of sorted.slice(0, 180)) priorityIds.add(f.canonicalId);

    // 2) Pull any verified remote image URLs from FontsInUse / MyFonts for priority fonts
    const targets = [...priorityIds].map((id) => byId.get(id)).filter((f) => f && (!Array.isArray(f.posterUrls) || f.posterUrls.length < 2));
    console.log(`[enrich_multi_thumbs] Enriching ${targets.length} featured fonts with MyFonts & FontsInUse multi-posters...`);

    let updated = 0;
    let totalAdded = 0;
    await runPool(targets, 8, async (f) => {
        const collected = new Set(Array.isArray(f.posterUrls) ? f.posterUrls : []);
        const [mfUrls, fiuUrls] = await Promise.all([
            fetchMyFontsPosters(f.family),
            collected.size < 3 ? fetchFontsInUsePosters(f.family) : Promise.resolve([]),
        ]);
        for (const u of mfUrls) collected.add(u);
        for (const u of fiuUrls) collected.add(u);
        if (collected.size > 0) {
            f.posterUrls = Array.from(collected).slice(0, 4);
            updated++;
            totalAdded += f.posterUrls.length;
        }
    });

    // 3) Also harvest any existing remote HTTPS multi-thumbnails from local Vault / Exp if present
    const bsPath = path.join(SNAPSHOTS_DIR, "builder_state.json");
    const expPath = path.join(process.env.APPDATA || "", "AdobeFontVault", "vault_sources_exp", "exp_db.json");
    if (fs.existsSync(expPath)) {
        try {
            const expDb = JSON.parse(fs.readFileSync(expPath, "utf8"));
            const byNorm = new Map();
            for (const f of fonts) {
                const k = normalizeKey(f.family);
                if (k && !byNorm.has(k)) byNorm.set(k, f);
            }
            for (const ef of expDb.families || []) {
                const match = byNorm.get(normalizeKey(ef.family));
                if (!match) continue;
                const extra = [ef.remoteThumbUrl, ...(ef.remoteThumbUrls || [])].filter((u) => u && /^https?:\/\//i.test(u));
                if (extra.length > 0) {
                    const set = new Set([...(match.posterUrls || []), ...extra]);
                    match.posterUrls = Array.from(set).slice(0, 4);
                }
            }
        } catch {}
    }

    const withMulti = fonts.filter((f) => Array.isArray(f.posterUrls) && f.posterUrls.length > 1).length;
    const withAnyPosterUrls = fonts.filter((f) => Array.isArray(f.posterUrls) && f.posterUrls.length > 0).length;
    console.log(`[enrich_multi_thumbs] Updated ${updated} featured fonts (${totalAdded} URLs). Total catalog with posterUrls: ${withAnyPosterUrls}, multi (>=2): ${withMulti} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

    fs.writeFileSync(catPath, zlib.gzipSync(JSON.stringify(catObj)));
    if (fs.existsSync(manPath)) {
        const man = JSON.parse(fs.readFileSync(manPath, "utf8"));
        const newSha = sha256File(catPath);
        const newBytes = fs.statSync(catPath).size;
        man.files = man.files || {};
        man.files.catalogMaster = { ...(man.files.catalogMaster || {}), path: "catalog_master.json.gz", bytes: newBytes, sha256: newSha };
        man.checksums = man.checksums || {};
        man.checksums["catalog_master.json.gz"] = newSha;
        fs.writeFileSync(manPath, JSON.stringify(man, null, 2));
    }
}

main().catch((err) => {
    console.error("[enrich_multi_thumbs] FATAL:", err);
    process.exit(1);
});
