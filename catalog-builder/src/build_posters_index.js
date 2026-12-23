/**
 * Phase T3 — Offline Pre-Baked Promo Poster Index Builder
 *
 * Builds `vault_snapshots/posters_index.json.gz` WITHOUT modifying `catalog_master.json.gz`.
 * Prioritizes:
 *   1. All Arabic fonts (sorted by popularity desc)
 *   2. Top N popular Latin fonts (--top=1000 default; increase anytime — fully resumable!)
 *
 * Sources (strictly excluding fontsinuse.com, typewolf.com, typographica.org, ilovetypography.com,
 * Pinterest, and designer headshots):
 *   1. Adobe Fonts Direct (`specimen_images_data` JSON ONLY — zero profile_image_url portraits,
 *      zero search-engine rate limits, official 800x400/*.webp promo slides!)
 *   2. Polite Bing Color multi-pass (ONLY with --bing flag or after Adobe miss; spaced politely
 *      so Bing never soft-blocks; detects HTTP 200 empty soft-blocks and pauses gracefully).
 *   3. Exact Behance placeholder PNG exclusion (6,243 B & 3,727 B SHA-256).
 *
 * Usage:
 *   node catalog-builder/src/build_posters_index.js --top=1000 --adobe-only
 *   node catalog-builder/src/build_posters_index.js --top=1000 --with-bing --bing-limit=300
 *   node catalog-builder/src/build_posters_index.js --write-only
 *
 * Resumable state: `vault_snapshots/posters_index_state.json` (saves every 20 fonts + SIGINT).
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const SNAP_DIR = path.join(ROOT_DIR, "vault_snapshots");
const CATALOG_PATH = path.join(SNAP_DIR, "catalog_master.json.gz");
const MANIFEST_PATH = path.join(SNAP_DIR, "manifest.json");
const STATE_PATH = path.join(SNAP_DIR, "posters_index_state.json");
const OUT_PATH = path.join(SNAP_DIR, "posters_index.json.gz");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const BEHANCE_PLACEHOLDER_FINGERPRINTS = [
    { bytes: 6243, sha256: "b93335f60b26a80be66daf25144033e4b09b1abeee9812c56dbdcb2cb334952c" },
    { bytes: 3727, sha256: "cca810ed1fdc92fafb262e6fd9296a6e2675343c9d69e556e139d72bbd009358" },
];

const TIER1_HOSTS = [
    "myfonts.com", "youworkforthem.com", "fontspring.com", "creativemarket.com", "behance.net",
    "29lt.com", "type-together.com", "boutrosfonts.com", "fontshare.com", "futurefonts.xyz",
    "pangrampangram.com", "linotype.com", "monotype.com", "commercialtype.com",
    "colophon-foundry.org", "klim.co.nz", "dinamo.ch", "atipofoundry.com", "paratype.com",
    "latinotype.com", "daltonmaag.com", "typography.com", "grillitype.com", "productiontype.com",
    "emigre.com", "houseind.com", "sudtipos.com", "hvdfonts.com", "velvetyne.fr",
    "arabictype.com", "tptq-arabic.com", "khatt.net", "sakkal.com", "fontfabric.com",
    "indiantypefoundry.com", "typenetwork.com", "elements.envato.com", "graphicriver.net",
    "designcuts.com",
];

const EXCLUDED_SITE_RE = /(?:^|[\s/:.@])(?:[a-z0-9-]+\.)*(?:fontsinuse\.com|typewolf\.com|typographica\.org|ilovetypography\.com|pinterest\.[a-z.]+|pinimg\.com)(?:[/:?#]|$)/i;
const BAD_IMG_RE = /360x344|top_hat|duck|logo|avatar|icon|badge|placeholder|opengraph|profile_image|headshot|portrait|favicon|sprite|\/avatars\/|\/static\/samples\/|\/use-media-items\/|afwebcdn\.fonts\.adobe\.com|susi_light_modal_bg|pps\.services\.adobe\.com|see\.fontimg\.com|fontsquirrel\.com|dafontfile\.org|elements-preview-images-0\.imgix\.net|blogger\.googleusercontent\.com|sun9-\d+\.userapi\.com|creativefabrica\.com\/wp-content\/uploads\//i;
const NON_FONT_PROJECT_RE = /\b(branding|brand\s+identity|visual\s+identity|packaging|website|web\s+design|ui\/ux|ux\/ui|app\s+design|album\s+cover|book\s+cover|magazine|editorial\s+design|rebrand|campaign|architecture|interior|fashion|photography|menu\s+design|restaurant|cafe|coffee|skincare|cosmetics)\b/i;

function parseArgs(argv) {
    const opts = {
        top: 1000,
        adobeOnly: argv.includes("--adobe-only"),
        withBing: argv.includes("--with-bing"),
        bingLimit: 300,
        writeOnly: argv.includes("--write-only"),
        concurrency: 2,
    };
    for (const a of argv) {
        if (a.startsWith("--top=")) opts.top = Math.max(0, Number(a.split("=")[1]) || 1000);
        if (a.startsWith("--bing-limit=")) opts.bingLimit = Math.max(0, Number(a.split("=")[1]) || 300);
        if (a.startsWith("--concurrency=")) opts.concurrency = Math.max(1, Math.min(4, Number(a.split("=")[1]) || 2));
    }
    return opts;
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function slugifyFamily(str) {
    return String(str || "")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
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

function decodeHtmlEntities(s) {
    return String(s || "")
        .replace(/&quot;/g, '"')
        .replace(/&#34;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/\\\//g, "/")
        .replace(/\\u002F/gi, "/");
}

function extractHost(u) {
    try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}

function hostMatches(host, domain) {
    return Boolean(host) && (host === domain || host.endsWith("." + domain));
}

function hasStrictTitleMatch(title, pageUrl, famTokens) {
    if (!famTokens.length) return false;
    const check = (tokens) => {
        for (let i = 0; i <= tokens.length - famTokens.length; i++) {
            let ok = true;
            for (let j = 0; j < famTokens.length; j++) {
                if (tokens[i + j] !== famTokens[j]) { ok = false; break; }
            }
            if (ok) return true;
        }
        return false;
    };
    return check(tokenizeWords(title)) || check(tokenizeWords(pageUrl));
}

function extractSpecimenImagesData(html) {
    const m = /"specimen_images_data"\s*:\s*\[/.exec(html);
    if (!m) return [];
    const start = m.index + m[0].length - 1;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < html.length; i++) {
        const ch = html[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === "\\") esc = true;
            else if (ch === '"') inStr = false;
        } else {
            if (ch === '"') inStr = true;
            else if (ch === "[") depth++;
            else if (ch === "]") {
                depth--;
                if (depth === 0) {
                    try { return JSON.parse(html.slice(start, i + 1)); } catch { return []; }
                }
            }
        }
    }
    return [];
}

async function fetchAdobeSpecimens(font) {
    const family = String(font.family || "").trim();
    const famTokens = tokenizeWords(family);
    const slugs = [];
    const add = (s) => {
        const clean = slugifyFamily(s);
        if (clean && !slugs.includes(clean)) slugs.push(clean);
    };
    add(font.slug || "");
    add(family);
    for (const s of [...slugs]) {
        if (s.includes("-sans-arabic")) add(s.replace(/-sans-arabic/g, "-arabic"));
    }

    for (const slug of slugs.slice(0, 3)) {
        const url = `https://fonts.adobe.com/fonts/${encodeURIComponent(slug)}`;
        try {
            const res = await fetch(url, {
                headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" },
                signal: AbortSignal.timeout(7000),
            });
            if (res.status === 429 || res.status === 403) return { urls: [], rateLimited: true };
            if (!res.ok) continue;
            const html = await res.text();
            const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
            const title = decodeHtmlEntities(titleM ? titleM[1] : "").replace(/\s*\|\s*Adobe Fonts\s*$/i, "").trim();
            if (!hasStrictTitleMatch(title, url, famTokens)) continue;
            const items = extractSpecimenImagesData(html);
            if (!Array.isArray(items) || items.length === 0) return { urls: [], checked: true };
            const out = [];
            const seen = new Set();
            for (const it of items) {
                if (!it || typeof it !== "object") continue;
                const key = String(it.key || "").trim();
                const small = key ? `https://assets.fonts.adobe.com/800x400/${key}.webp` : "";
                const rawUrl = String(it.url || "").trim();
                const chosen = small || (rawUrl.startsWith("https://assets.fonts.adobe.com/") ? rawUrl : "");
                if (!chosen || seen.has(chosen) || BAD_IMG_RE.test(chosen)) continue;
                seen.add(chosen);
                out.push(chosen);
                if (out.length >= 5) break;
            }
            if (out.length > 0) return { urls: out, source: "adobe_direct", checked: true };
        } catch {
            // ignore transient timeout
        }
    }
    return { urls: [], checked: true };
}

async function verifyBehanceUrl(url) {
    if (!/^https:\/\/mir-s3-cdn-cf\.behance\.net\//i.test(url)) return true;
    try {
        const hr = await fetch(url, { method: "HEAD", headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(3000) });
        if (hr.status === 404 || hr.status === 410) return false;
        const ct = String(hr.headers.get("content-type") || "").toLowerCase();
        const cl = Number(hr.headers.get("content-length") || 0);
        if (ct.includes("image/png") && BEHANCE_PLACEHOLDER_FINGERPRINTS.some((fp) => fp.bytes === cl)) {
            const gr = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(3500) });
            const buf = Buffer.from(await gr.arrayBuffer());
            const sha = crypto.createHash("sha256").update(buf).digest("hex");
            if (BEHANCE_PLACEHOLDER_FINGERPRINTS.some((fp) => fp.bytes === buf.length && fp.sha256 === sha)) {
                return false;
            }
        }
        return true;
    } catch {
        return true;
    }
}

async function fetchBingColorPolite(font, isArabic) {
    const family = String(font.family || "").trim();
    const famTokens = tokenizeWords(family);
    const query = isArabic ? `"${family}" font family behance` : `"${family}" type specimen`;
    const url = `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&qft=+filterui:color2-color&form=IRFLTR`;
    try {
        const res = await fetch(url, {
            headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*", "Accept-Language": "en-US,en;q=0.9" },
            signal: AbortSignal.timeout(8000),
        });
        if (res.status === 429 || res.status === 403) return { urls: [], throttled: true };
        if (!res.ok) return { urls: [], throttled: false };
        const html = await res.text();
        const matches = [...html.matchAll(/m="(\{[^"]+\})"/g)];
        if (matches.length === 0) return { urls: [], rawEmpty: true };
        const scored = [];
        for (const m of matches) {
            try {
                const obj = JSON.parse(decodeHtmlEntities(m[1]));
                const imgUrl = decodeHtmlEntities(obj.murl || "");
                const pageUrl = decodeHtmlEntities(obj.purl || "");
                const title = decodeHtmlEntities(obj.t || "").trim();
                if (!imgUrl.startsWith("https://") || !pageUrl) continue;
                if (EXCLUDED_SITE_RE.test(imgUrl) || EXCLUDED_SITE_RE.test(pageUrl)) continue;
                if (BAD_IMG_RE.test(imgUrl)) continue;
                const host = extractHost(pageUrl);
                if (!TIER1_HOSTS.some((d) => hostMatches(host, d))) continue;
                if (hostMatches(host, "behance.net")) {
                    if (NON_FONT_PROJECT_RE.test(title)) continue;
                    if (!/\b(font|fonts|typeface|specimen|type\s+family|type\s+design|foundry)\b|خط/i.test(title)) continue;
                }
                if (!hasStrictTitleMatch(title, pageUrl, famTokens)) continue;
                const w = Number(obj.w || 0), h = Number(obj.h || 0);
                if ((w > 0 && w < 240) || (h > 0 && h < 150)) continue;
                let score = /myfonts|youworkforthem|fontspring|creativemarket/i.test(host) ? 110 : 85;
                if (/\/images\/pim\//i.test(imgUrl)) score += 10;
                scored.push({ url: imgUrl, score });
            } catch {}
        }
        scored.sort((a, b) => b.score - a.score);
        const out = [];
        for (const c of scored) {
            if (out.includes(c.url)) continue;
            if (await verifyBehanceUrl(c.url)) {
                out.push(c.url);
                if (out.length >= 5) break;
            }
        }
        return { urls: out, source: "bing_color", rawEmpty: false };
    } catch {
        return { urls: [], error: true };
    }
}

function loadState() {
    if (!fs.existsSync(STATE_PATH)) return { adobeChecked: {}, bingChecked: {}, posters: {} };
    try {
        const s = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
        return {
            adobeChecked: s.adobeChecked || {},
            bingChecked: s.bingChecked || {},
            posters: s.posters || {},
        };
    } catch {
        return { adobeChecked: {}, bingChecked: {}, posters: {} };
    }
}

function saveState(state) {
    const tmp = `${STATE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, STATE_PATH);
}

function writeIndexAndManifest(state, arabicIdsSet) {
    const posters = {};
    let totalUrls = 0;
    let arabicFonts = 0;
    const bySource = {};
    for (const [id, entry] of Object.entries(state.posters)) {
        if (!entry || !Array.isArray(entry.urls) || entry.urls.length === 0) continue;
        posters[id] = { urls: entry.urls.slice(0, 5), src: entry.src || "adobe_direct" };
        totalUrls += posters[id].urls.length;
        if (arabicIdsSet.has(id)) arabicFonts++;
        bySource[posters[id].src] = (bySource[posters[id].src] || 0) + 1;
    }

    const payload = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        counts: { fonts: Object.keys(posters).length, arabicFonts, totalUrls },
        bySource,
        posters,
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"), { level: 9 });
    const sha256 = crypto.createHash("sha256").update(gz).digest("hex");
    const tmpOut = `${OUT_PATH}.tmp`;
    fs.writeFileSync(tmpOut, gz);
    fs.renameSync(tmpOut, OUT_PATH);

    // Update manifest.json preserving all existing fields
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
    manifest.files = manifest.files || {};
    manifest.checksums = manifest.checksums || {};
    manifest.counts = manifest.counts || {};
    manifest.files.postersIndex = {
        file: "posters_index.json.gz",
        bytes: gz.length,
        sha256,
        count: Object.keys(posters).length,
    };
    manifest.checksums["posters_index.json.gz"] = sha256;
    manifest.counts.prebakedPosters = Object.keys(posters).length;
    const tmpMan = `${MANIFEST_PATH}.tmp`;
    fs.writeFileSync(tmpMan, JSON.stringify(manifest, null, 2), "utf8");
    fs.renameSync(tmpMan, MANIFEST_PATH);

    console.log(
        `[posters-index] WROTE ${OUT_PATH} (${(gz.length / 1024).toFixed(1)} KB, sha256=${sha256.slice(0, 12)}…)`,
        JSON.stringify(payload.counts),
        JSON.stringify(bySource)
    );
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const catalog = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
    const fonts = Array.isArray(catalog.fonts) ? catalog.fonts : [];
    const arabicFonts = fonts.filter((f) => Array.isArray(f.scripts) && f.scripts.some((s) => /arab/i.test(s)));
    const arabicIdsSet = new Set(arabicFonts.map((f) => f.canonicalId));
    const sortByPop = (a, b) => (Number(b.popularity?.score || 0) - Number(a.popularity?.score || 0));
    arabicFonts.sort(sortByPop);
    const latinFonts = fonts.filter((f) => !arabicIdsSet.has(f.canonicalId)).sort(sortByPop).slice(0, opts.top);
    const targets = [...arabicFonts, ...latinFonts];

    const state = loadState();
    let stopRequested = false;
    process.on("SIGINT", () => {
        console.log("\n[posters-index] SIGINT received — saving progress cleanly...");
        stopRequested = true;
    });

    console.log(`[posters-index] targets=${targets.length} (arabic=${arabicFonts.length}, topLatin=${latinFonts.length}) cachedPosters=${Object.keys(state.posters).length}`);

    if (!opts.writeOnly) {
        // Stage 1: Adobe Fonts Direct (fast, zero search-engine rate limits, official specimen_images_data only!)
        const adobeTodo = targets.filter((f) => !state.adobeChecked[f.canonicalId] && !(state.posters[f.canonicalId]?.urls?.length));
        console.log(`[posters-index] Stage 1 (Adobe Direct): ${adobeTodo.length} pending (concurrency=${opts.concurrency})`);
        let idx = 0, done = 0, hits = 0;
        const worker = async () => {
            while (!stopRequested && idx < adobeTodo.length) {
                const font = adobeTodo[idx++];
                const res = await fetchAdobeSpecimens(font);
                if (res.rateLimited) {
                    console.log("[posters-index] Adobe rate-limited — pausing Stage 1.");
                    stopRequested = true;
                    break;
                }
                state.adobeChecked[font.canonicalId] = Date.now();
                if (res.urls && res.urls.length > 0) {
                    state.posters[font.canonicalId] = { urls: res.urls, src: "adobe_direct" };
                    hits++;
                }
                done++;
                if (done % 50 === 0 || done === adobeTodo.length) {
                    saveState(state);
                    console.log(`[posters-index] Adobe ${done}/${adobeTodo.length} (+${hits} hits, totalPosters=${Object.keys(state.posters).length})`);
                }
                await sleep(350);
            }
        };
        await Promise.all(Array.from({ length: Math.min(opts.concurrency, Math.max(1, adobeTodo.length)) }, worker));
        saveState(state);

        // Stage 2: Optional polite Bing Color pass (only fonts still missing posters)
        if (opts.withBing && !stopRequested) {
            const bingTodo = targets
                .filter((f) => !state.bingChecked[f.canonicalId] && !(state.posters[f.canonicalId]?.urls?.length))
                .slice(0, opts.bingLimit);
            console.log(`[posters-index] Stage 2 (Bing Color polite): ${bingTodo.length} pending`);
            let emptyStreak = 0, bHits = 0, bDone = 0;
            for (const font of bingTodo) {
                if (stopRequested) break;
                const res = await fetchBingColorPolite(font, arabicIdsSet.has(font.canonicalId));
                if (res.throttled) {
                    console.log("[posters-index] Bing returned 429/403 — stopping Stage 2 cleanly.");
                    break;
                }
                if (res.rawEmpty) {
                    emptyStreak++;
                    if (emptyStreak >= 3) {
                        console.log("[posters-index] Bing returned 3 empty responses in a row (soft-block) — stopping Stage 2 cleanly.");
                        break;
                    }
                } else {
                    emptyStreak = 0;
                    state.bingChecked[font.canonicalId] = Date.now();
                    if (res.urls && res.urls.length > 0) {
                        state.posters[font.canonicalId] = { urls: res.urls, src: "bing_color" };
                        bHits++;
                    }
                }
                bDone++;
                if (bDone % 20 === 0 || bDone === bingTodo.length) {
                    saveState(state);
                    console.log(`[posters-index] Bing ${bDone}/${bingTodo.length} (+${bHits} hits, totalPosters=${Object.keys(state.posters).length})`);
                }
                await sleep(900);
            }
            saveState(state);
        }
    }

    writeIndexAndManifest(state, arabicIdsSet);
}

main().catch((err) => {
    console.error("[posters-index] ERROR:", err);
    process.exit(1);
});
