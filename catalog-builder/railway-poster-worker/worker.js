/**
 * Railway Cloud Poster Fetcher Worker for Khototi Fonts.
 * Zero-dependency Node 22 script.
 *
 * - Reads `targets.json.gz` (all 1,620 Arabic + top 2,500 popular Latin fonts).
 * - Downloads existing `posters_index.json.gz` & `manifest.json` from Cloudflare R2 first
 *   so progress merges cleanly without losing any previously fetched posters.
 * - For each target font missing from the index:
 *     1. Adobe Fonts Direct (`specimen_images_data` ONLY — zero designer portraits).
 *     2. Polite Bing Color quoted search (Tier-1 promo hosts + Behance typeface rules).
 *     3. Yandex Images fallback (same trusted-source whitelist + Behance rules).
 *     4. Exact Behance placeholder PNG exclusion (6,243 B & 3,727 B SHA-256 + 404/410).
 * - Uploads updated `posters_index.json.gz` + `manifest.json` atomically to R2 every 100 fonts
 *   and at completion. Serves live progress JSON on `PORT` (default 8080).
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const http = require("http");

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID || "";
const R2_BUCKET = process.env.R2_BUCKET || "khototi-fonts";
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || "";
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || "";
const R2_PREFIX = String(process.env.R2_PREFIX || "snapshots/v8").replace(/^\/+|\/+$/g, "");
const R2_PUBLIC_BASE = String(
    process.env.R2_PUBLIC_BASE || "https://pub-8e6672a32a1c4bd0a685fdab126b8148.r2.dev/snapshots/v8"
).replace(/\/+$/, "");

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

const status = {
    state: "starting",
    startedAt: new Date().toISOString(),
    totalTargets: 0,
    processed: 0,
    existingCount: 0,
    totalPosters: 0,
    arabicPosters: 0,
    bySource: { adobe_direct: 0, bing_color: 0, yandex_fallback: 0 },
    adobeCooldownUntil: 0,
    bingCooldownUntil: 0,
    yandexCooldownUntil: 0,
    lastUploadAt: null,
    lastError: null,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256Hex = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();

function signR2Request({ method, key, payloadHash, extraHeaders = {} }) {
    const host = `${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
    const encodedKey = String(key || "").replace(/^\/+/, "").split("/").map((s) =>
        encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
    ).join("/");
    const endpoint = `https://${host}/${R2_BUCKET}/${encodedKey}`;
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const canonicalUri = `/${R2_BUCKET}/${encodedKey}`;
    const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonicalRequest = [method, canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const scope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
    const kDate = hmac(`AWS4${R2_SECRET_ACCESS_KEY}`, dateStamp);
    const kRegion = hmac(kDate, "auto");
    const kService = hmac(kRegion, "s3");
    const signingKey = hmac(kService, "aws4_request");
    const signature = crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");
    return {
        endpoint,
        headers: {
            "x-amz-content-sha256": payloadHash,
            "x-amz-date": amzDate,
            Authorization: `AWS4-HMAC-SHA256 Credential=${R2_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
            ...extraHeaders,
        },
    };
}

async function putR2(key, body, contentType, cacheControl) {
    const payloadHash = sha256Hex(body);
    const { endpoint, headers } = signR2Request({
        method: "PUT",
        key,
        payloadHash,
        extraHeaders: { "Content-Type": contentType, ...(cacheControl ? { "Cache-Control": cacheControl } : {}) },
    });
    const res = await fetch(endpoint, { method: "PUT", headers, body, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`R2 PUT ${key} HTTP ${res.status}`);
}

function slugifyFamily(str) {
    return String(str || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function tokenizeWords(str) {
    return String(str || "").toLowerCase().replace(/[_/\\|·–—-]+/g, " ").replace(/[^a-z0-9\u0600-\u06ff\s]+/g, " ").trim().split(/\s+/).filter(Boolean);
}

function decodeEntities(s) {
    return String(s || "").replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\\\//g, "/").replace(/\\u002F/gi, "/");
}

function extractHost(u) {
    try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}

function hostMatches(h, d) {
    return Boolean(h) && (h === d || h.endsWith("." + d));
}

const ALLOWED_PREFIX_WORDS = new Set([
    "free","download","font","fonts","typeface","specimen","the","by","from","for","introducing","meet","new","google","adobe",
    "ff","itc","linotype","monotype","mt","pt","st","vf","typography","type","with","using","featuring","of","about","family"
]);
const ALLOWED_SUFFIX_WORDS = new Set([
    "font","fonts","fontfamily","typeface","type","specimen","family","free","download","webfont","desktop","pro","variable","vf",
    "by","from","for","in","on","and","with","behance","myfonts","fontspring","youworkforthem","creativemarket","poster","posters",
    "showcase","presentation","design","foundry","google","adobe","new","full","complete","set","pack","collection","style","styles",
    "weights","regular","bold","italic","light","medium","black","thin","heavy","images","web"
]);
function hasStrictTitleMatch(title, pageUrl, famTokens) {
    if (!famTokens.length) return false;
    const famSet = new Set(famTokens);
    const findIdx = (tokens) => {
        if (tokens.length < famTokens.length) return -1;
        for (let i = 0; i <= tokens.length - famTokens.length; i++) {
            let ok = true;
            for (let j = 0; j < famTokens.length; j++) {
                if (tokens[i + j] !== famTokens[j]) { ok = false; break; }
            }
            if (ok) return i;
        }
        return -1;
    };
    const tTokens = tokenizeWords(title);
    const tIdx = findIdx(tTokens);
    if (tIdx !== -1) {
        const prev = tIdx > 0 ? tTokens[tIdx - 1] : "";
        const next = tTokens[tIdx + famTokens.length] || "";
        if ((prev && !famSet.has(prev) && !ALLOWED_PREFIX_WORDS.has(prev)) || (next && !famSet.has(next) && !ALLOWED_SUFFIX_WORDS.has(next))) {
            return false;
        }
        return true;
    }
    const uTokens = tokenizeWords(pageUrl);
    const uIdx = findIdx(uTokens);
    if (uIdx !== -1) {
        const prev = uIdx > 0 ? uTokens[uIdx - 1] : "";
        const next = uTokens[uIdx + famTokens.length] || "";
        const okPrev = !prev || /^\d+$/.test(prev) || famSet.has(prev) || ALLOWED_PREFIX_WORDS.has(prev);
        const okNext = !next || /^\d+$/.test(next) || famSet.has(next) || ALLOWED_SUFFIX_WORDS.has(next);
        return okPrev && okNext;
    }
    return false;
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
            const sha = sha256Hex(buf);
            if (BEHANCE_PLACEHOLDER_FINGERPRINTS.some((fp) => fp.bytes === buf.length && fp.sha256 === sha)) return false;
        }
        return true;
    } catch {
        return true;
    }
}

async function fetchAdobe(t) {
    if (Date.now() < status.adobeCooldownUntil) return { urls: [] };
    const famTokens = tokenizeWords(t.f);
    const slugs = [];
    const add = (s) => { const c = slugifyFamily(s); if (c && !slugs.includes(c)) slugs.push(c); };
    add(t.s); add(t.f);
    for (const s of [...slugs]) if (s.includes("-sans-arabic")) add(s.replace(/-sans-arabic/g, "-arabic"));

    for (const slug of slugs.slice(0, 3)) {
        const url = `https://fonts.adobe.com/fonts/${encodeURIComponent(slug)}`;
        try {
            const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" }, signal: AbortSignal.timeout(7000) });
            if (res.status === 429 || res.status === 403) {
                status.adobeCooldownUntil = Date.now() + 3 * 60 * 1000;
                return { urls: [] };
            }
            if (!res.ok) continue;
            const html = await res.text();
            const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
            const title = decodeEntities(titleM ? titleM[1] : "").replace(/\s*\|\s*Adobe Fonts\s*$/i, "").trim();
            if (!hasStrictTitleMatch(title, url, famTokens)) continue;
            const items = extractSpecimenImagesData(html);
            if (!Array.isArray(items) || items.length === 0) return { urls: [] };
            const out = [];
            for (const it of items) {
                const key = String(it?.key || "").trim();
                const chosen = key ? `https://assets.fonts.adobe.com/800x400/${key}.webp` : "";
                if (!chosen || out.includes(chosen) || BAD_IMG_RE.test(chosen)) continue;
                out.push(chosen);
                if (out.length >= 5) break;
            }
            if (out.length > 0) return { urls: out, src: "adobe_direct" };
        } catch {}
    }
    return { urls: [] };
}

async function scoreAndVerify(rawItems, famTokens) {
    const scored = [];
    for (const it of rawItems) {
        const imgUrl = decodeEntities(it.imgUrl || "");
        const pageUrl = decodeEntities(it.pageUrl || "");
        const title = decodeEntities(it.title || "").trim();
        if (!imgUrl.startsWith("https://") || !pageUrl) continue;
        if (EXCLUDED_SITE_RE.test(imgUrl) || EXCLUDED_SITE_RE.test(pageUrl)) continue;
        if (BAD_IMG_RE.test(imgUrl)) continue;
        const host = extractHost(pageUrl);
        if (!TIER1_HOSTS.some((d) => hostMatches(host, d))) continue;
        if (hostMatches(host, "behance.net")) {
            if (/behance\.net\/search\b/i.test(pageUrl)) continue;
            if (NON_FONT_PROJECT_RE.test(title)) continue;
            if (!/\b(font|fonts|typeface|specimen|type\s+family|type\s+design|foundry)\b|خط/i.test(title)) continue;
        }
        if (!hasStrictTitleMatch(title, pageUrl, famTokens)) continue;
        const w = Number(it.w || 0), h = Number(it.h || 0);
        if ((w > 0 && w < 240) || (h > 0 && h < 150)) continue;
        let score = /myfonts|youworkforthem|fontspring|creativemarket/i.test(host) ? 110 : 85;
        if (/\/images\/pim\//i.test(imgUrl)) score += 10;
        scored.push({ url: imgUrl, score });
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
    return out;
}

async function fetchBing(t) {
    if (Date.now() < status.bingCooldownUntil) return { urls: [] };
    const q = t.ar ? `"${t.f}" font family behance` : `"${t.f}" type specimen`;
    try {
        const r = await fetch(
            `https://www.bing.com/images/search?q=${encodeURIComponent(q)}&qft=+filterui:color2-color&form=IRFLTR`,
            { headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*", "Accept-Language": "en-US,en;q=0.9" }, signal: AbortSignal.timeout(8000) }
        );
        if (r.status === 429 || r.status === 403) {
            status.bingCooldownUntil = Date.now() + 5 * 60 * 1000;
            return { urls: [] };
        }
        const html = await r.text();
        const rawItems = [];
        for (const m of html.matchAll(/m="(\{[^"]+\})"/g)) {
            try {
                const o = JSON.parse(decodeEntities(m[1]));
                rawItems.push({ imgUrl: o.murl, pageUrl: o.purl, title: o.t, w: o.w, h: o.h });
            } catch {}
        }
        if (rawItems.length === 0) return { urls: [], rawEmpty: true };
        const urls = await scoreAndVerify(rawItems, tokenizeWords(t.f));
        return urls.length ? { urls, src: "bing_color" } : { urls: [] };
    } catch {
        return { urls: [] };
    }
}

async function queryYandexHtml(q) {
    const r = await fetch(
        `https://yandex.com/images/search?text=${encodeURIComponent(q)}`,
        { headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*", "Accept-Language": "en-US,en;q=0.9" }, signal: AbortSignal.timeout(8000) }
    );
    if (r.status === 429 || r.status === 403) {
        status.yandexCooldownUntil = Date.now() + 5 * 60 * 1000;
        return null;
    }
    const html = await r.text();
    const rawItems = [];
    for (const m of html.matchAll(/data-state="([^"]+)"/g)) {
        try {
            const obj = JSON.parse(decodeEntities(m[1]));
            const entities = obj?.initialState?.serpList?.items?.entities;
            if (!entities || typeof entities !== "object") continue;
            for (const ent of Object.values(entities)) {
                const vd = ent?.viewerData || {};
                rawItems.push({
                    imgUrl: ent?.origUrl || vd.img_href || vd.preview?.[0]?.url || "",
                    pageUrl: ent?.snippet?.url || vd.snippet?.url || "",
                    title: ent?.snippet?.title || ent?.alt || vd.snippet?.title || "",
                    w: ent?.origWidth || ent?.width || 0,
                    h: ent?.origHeight || ent?.height || 0,
                });
            }
        } catch {}
    }
    return rawItems;
}

async function fetchYandex(t) {
    if (Date.now() < status.yandexCooldownUntil) return { urls: [] };
    const ySites = ["behance.net", "myfonts.com", "creativemarket.com", "fontspring.com", "youworkforthem.com"];
    if (t.ar) ySites.push("29lt.com", "boutrosfonts.com");
    const qScoped = `"${t.f}" font (${ySites.map((s) => `site:${s}`).join(" | ")})`;
    try {
        const famTokens = tokenizeWords(t.f);
        const scopedItems = await queryYandexHtml(qScoped);
        if (scopedItems === null) return { urls: [] };
        let urls = scopedItems.length > 0 ? await scoreAndVerify(scopedItems, famTokens) : [];
        if (urls.length === 0 && Date.now() >= status.yandexCooldownUntil) {
            const qPlain = t.ar ? `"${t.f}" font family` : `"${t.f}" type specimen`;
            const plainItems = await queryYandexHtml(qPlain);
            if (plainItems && plainItems.length > 0) {
                urls = await scoreAndVerify(plainItems, famTokens);
            }
        }
        if (scopedItems.length === 0 && urls.length === 0) return { urls: [], rawEmpty: true };
        return urls.length ? { urls, src: "yandex_fallback" } : { urls: [] };
    } catch {
        return { urls: [] };
    }
}

async function uploadToR2(posters, arabicSet, manifest) {
    if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
        console.log("[worker] Skipping R2 upload (missing credentials)");
        return;
    }
    let totalUrls = 0, arabicFonts = 0;
    const bySource = {};
    for (const [id, entry] of Object.entries(posters)) {
        if (!entry?.urls?.length) continue;
        totalUrls += entry.urls.length;
        if (arabicSet.has(id)) arabicFonts++;
        bySource[entry.src || "adobe_direct"] = (bySource[entry.src || "adobe_direct"] || 0) + 1;
    }
    const payload = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        counts: { fonts: Object.keys(posters).length, arabicFonts, totalUrls },
        bySource,
        posters,
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"), { level: 9 });
    const sha = sha256Hex(gz);
    await putR2(`${R2_PREFIX}/posters_index.json.gz`, gz, "application/gzip", "public, max-age=300");

    const nextManifest = manifest ? { ...manifest } : { schemaVersion: 1, files: {}, checksums: {}, counts: {} };
    nextManifest.files = nextManifest.files || {};
    nextManifest.checksums = nextManifest.checksums || {};
    nextManifest.counts = nextManifest.counts || {};
    nextManifest.files.postersIndex = {
        file: "posters_index.json.gz",
        bytes: gz.length,
        sha256: sha,
        count: Object.keys(posters).length,
    };
    nextManifest.checksums["posters_index.json.gz"] = sha;
    nextManifest.counts.prebakedPosters = Object.keys(posters).length;
    await putR2(
        `${R2_PREFIX}/manifest.json`,
        Buffer.from(JSON.stringify(nextManifest, null, 2), "utf8"),
        "application/json",
        "no-cache, max-age=60"
    );

    status.totalPosters = Object.keys(posters).length;
    status.arabicPosters = arabicFonts;
    status.bySource = bySource;
    status.lastUploadAt = new Date().toISOString();
    console.log(`[worker] UPLOADED R2: fonts=${status.totalPosters} arabic=${arabicFonts} bytes=${gz.length}`, JSON.stringify(bySource));
}

async function run() {
    const targets = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, "targets.json.gz"))).toString("utf8"));
    const arabicSet = new Set(targets.filter((t) => t.ar).map((t) => t.id));
    status.totalTargets = targets.length;

    let manifest = null;
    let posters = {};
    try {
        const mr = await fetch(`${R2_PUBLIC_BASE}/manifest.json`, { signal: AbortSignal.timeout(15000) });
        if (mr.ok) manifest = await mr.json();
    } catch {}
    try {
        const pr = await fetch(`${R2_PUBLIC_BASE}/posters_index.json.gz`, { signal: AbortSignal.timeout(15000) });
        if (pr.ok) {
            const buf = Buffer.from(await pr.arrayBuffer());
            const existing = JSON.parse(zlib.gunzipSync(buf).toString("utf8"));
            if (existing?.posters && typeof existing.posters === "object") posters = existing.posters;
        }
    } catch {}

    status.existingCount = Object.keys(posters).length;
    status.totalPosters = status.existingCount;
    status.state = "running";
    console.log(`[worker] Starting: targets=${targets.length} existing=${status.existingCount}`);

    let sinceUpload = 0;
    let bingEmptyStreak = 0;
    for (const t of targets) {
        status.processed++;
        if (posters[t.id]?.urls?.length) continue;

        // 1. Adobe Fonts Direct (official specimen_images_data only)
        let res = await fetchAdobe(t);
        // 2. Polite Bing Color fallback
        if (!res.urls?.length) {
            res = await fetchBing(t);
            if (res.rawEmpty) {
                bingEmptyStreak++;
                if (bingEmptyStreak >= 4) {
                    status.bingCooldownUntil = Date.now() + 3 * 60 * 1000;
                    bingEmptyStreak = 0;
                }
            } else {
                bingEmptyStreak = 0;
            }
        }
        // 3. Yandex fallback (same trusted-source whitelist)
        if (!res.urls?.length) {
            res = await fetchYandex(t);
        }

        if (res.urls?.length) {
            posters[t.id] = { urls: res.urls, src: res.src || "adobe_direct" };
            sinceUpload++;
            status.totalPosters = Object.keys(posters).length;
            status.bySource[res.src] = (status.bySource[res.src] || 0) + 1;
        }

        if (sinceUpload >= 50 || (status.processed % 250 === 0 && sinceUpload > 0)) {
            try {
                await uploadToR2(posters, arabicSet, manifest);
                sinceUpload = 0;
            } catch (err) {
                status.lastError = err.message;
                console.error("[worker] R2 upload error:", err.message);
            }
        }
        if (status.processed % 50 === 0) {
            console.log(`[worker] Progress ${status.processed}/${targets.length} totalPosters=${Object.keys(posters).length}`, JSON.stringify(status.bySource));
        }
        await sleep(350);
    }

    try {
        await uploadToR2(posters, arabicSet, manifest);
    } catch (err) {
        status.lastError = err.message;
        console.error("[worker] Final R2 upload error:", err.message);
    }
    status.state = "completed";
    console.log(`[worker] COMPLETED! totalPosters=${Object.keys(posters).length} arabic=${status.arabicPosters}`);
}

const port = Number(process.env.PORT || 8080);
http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(status, null, 2));
}).listen(port, "0.0.0.0", () => {
    console.log(`[worker] Status server listening on :${port}`);
    run().catch((err) => {
        status.state = "failed";
        status.lastError = err.message;
        console.error("[worker] FATAL:", err);
    });
});
