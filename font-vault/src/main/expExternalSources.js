const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const paths = require("./paths");
const { parseFontFile, parseFontBuffer, normalizeFoundryName } = require("./fontParser");
const { isBlockedPromoUrl, isBlockedPromoBuffer } = require("./promoBlocklist");
const { loadFoundryCatalog, enrichFamiliesWithCatalog, getFoundryCatalogStats, syncMasterFoundryCatalog } = require("./foundryCatalog");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const FONTSHUB_CATEGORIES = [
    { slug: "arabic", label: "Arabic Fonts" },
    { slug: "sans-serif-grotesque", label: "Sans Serif / Grotesque" },
    { slug: "with-serif", label: "Serif" },
    { slug: "slab-serif", label: "Slab Serif" },
    { slug: "handwritten-script-calligraphic", label: "Calligraphic & Script" },
    { slug: "posters-promotion", label: "Display & Posters" },
    { slug: "monospaced-fonts", label: "Monospace" },
    { slug: "decorative", label: "Decorative" },
    { slug: "brush-fonts", label: "Brush Fonts" },
    { slug: "vintage-retro-old-fonts", label: "Vintage / Retro" },
    { slug: "outline", label: "Outline" },
    { slug: "stencil-fonts", label: "Stencil" },
    { slug: "ukrainian-fonts", label: "Ukrainian / Cyrillic" },
    { slug: "old-cyrillic-fonts", label: "Old Cyrillic" },
    { slug: "greek-antique", label: "Greek" },
    { slug: "east-asian-fonts", label: "East Asian" },
];

class SecurityBlockError extends Error {
    constructor(message, statusCode = 403) {
        super(message);
        this.name = "SecurityBlockError";
        this.statusCode = statusCode;
        this.isSecurityBlock = true;
    }
}

let expSyncCancelled = false;

function cancelExpSync() {
    expSyncCancelled = true;
    return { ok: true };
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

async function runWithConcurrency(items, concurrency, worker) {
    const cleanConc = Math.max(1, Number(concurrency) || 4);
    let idx = 0;
    const runners = Array.from({ length: Math.min(cleanConc, items.length) }, async () => {
        while (idx < items.length) {
            const cur = idx++;
            await worker(items[cur], cur);
        }
    });
    await Promise.all(runners);
}

function getExpPaths() {
    const vp = paths.getPaths();
    const EXP_ROOT_DIR = path.join(vp.VAULT_DATA_DIR, "vault_sources_exp");
    const EXP_DB_FILE = path.join(EXP_ROOT_DIR, "exp_db.json");
    const EXP_POSTERS_DIR = path.join(EXP_ROOT_DIR, "posters");
    const EXP_DOWNLOADS_DIR = path.join(EXP_ROOT_DIR, "downloads");
    const EXP_FONTS_DIR = path.join(EXP_ROOT_DIR, "fonts");
    return {
        EXP_ROOT_DIR,
        EXP_DB_FILE,
        EXP_POSTERS_DIR,
        EXP_DOWNLOADS_DIR,
        EXP_FONTS_DIR,
    };
}

function ensureExpDirs() {
    const ep = getExpPaths();
    paths.ensureDir(ep.EXP_ROOT_DIR);
    paths.ensureDir(ep.EXP_POSTERS_DIR);
    paths.ensureDir(ep.EXP_DOWNLOADS_DIR);
    paths.ensureDir(ep.EXP_FONTS_DIR);
    return ep;
}

function loadExpDb() {
    const ep = ensureExpDirs();
    if (!fs.existsSync(ep.EXP_DB_FILE)) {
        return { version: "7.0-exp", updatedAt: null, families: [], syncStats: {} };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(ep.EXP_DB_FILE, "utf8"));
        const families = Array.isArray(parsed.families) ? parsed.families : [];
        for (const f of families) {
            if (f && f.isExperimentalSource && f.expStatus !== "downloaded" && !f.expScriptVerified) {
                f.supports_arabic = false;
                if (f.script === "AR" || f.script === "AR/EN") {
                    f.script = "EN";
                }
            }
        }
        try {
            const cat = loadFoundryCatalog();
            if (cat && (cat.googleCount > 0 || cat.myfontsCount > 0)) {
                enrichFamiliesWithCatalog(families, cat);
            }
        } catch {}
        return {
            version: "7.0-exp",
            updatedAt: parsed.updatedAt || null,
            families,
            syncStats: parsed.syncStats || {},
        };
    } catch {
        return { version: "7.0-exp", updatedAt: null, families: [], syncStats: {} };
    }
}

function saveExpDb(db) {
    const ep = ensureExpDirs();
    const out = {
        version: "7.0-exp",
        updatedAt: new Date().toISOString(),
        families: Array.isArray(db.families) ? db.families : [],
        syncStats: db.syncStats || {},
    };
    const tmp = `${ep.EXP_DB_FILE}.tmp`;
    // Compact JSON keeps 26k+ catalog saves fast (<50ms) and lightweight on disk
    fs.writeFileSync(tmp, JSON.stringify(out), "utf8");
    fs.renameSync(tmp, ep.EXP_DB_FILE);
    return out;
}

function findExpFamilyById(familyId) {
    if (!familyId || !String(familyId).startsWith("exp_")) return null;
    const db = loadExpDb();
    return db.families.find((f) => f.id === familyId) || null;
}

function clearExpSandbox() {
    const ep = getExpPaths();
    try {
        if (fs.existsSync(ep.EXP_ROOT_DIR)) {
            fs.rmSync(ep.EXP_ROOT_DIR, { recursive: true, force: true });
        }
    } catch {}
    ensureExpDirs();
    const empty = saveExpDb({ families: [], syncStats: {} });
    return { ok: true, expFamilies: empty.families, expStats: getExpStats(empty) };
}

function getExpStats(dbOverride = null) {
    const db = dbOverride || loadExpDb();
    const fams = db.families || [];
    let fondfontCount = 0;
    let fontshubCount = 0;
    let downloadedCount = 0;
    for (const f of fams) {
        if (f.source === "fondfont") fondfontCount++;
        else if (f.source === "fontshub") fontshubCount++;
        if (f.expStatus === "downloaded") downloadedCount++;
    }
    return {
        total: fams.length,
        fondfontCount,
        fontshubCount,
        downloadedCount,
        syncStats: db.syncStats || {},
        rootDir: getExpPaths().EXP_ROOT_DIR,
    };
}

function decodeHtmlEntities(str) {
    return String(str || "")
        .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&ndash;/g, "–")
        .replace(/&mdash;/g, "—");
}

function mapCategoryTermsToStyles(names = []) {
    const joined = names.join(" ").toLowerCase();
    const styles = new Set();
    if (/sans|grotesk|grotesque/.test(joined)) styles.add("sans");
    if (/\bserif\b/.test(joined) && !/sans/.test(joined)) styles.add("serif");
    if (/slab/.test(joined)) styles.add("slab");
    if (/mono|monospace|programming|console/.test(joined)) styles.add("mono");
    if (/script|calligraph|handwrit|brush|graffiti/.test(joined)) {
        styles.add("script_en");
        styles.add("handwritten");
    }
    if (/display|poster|pixel|retro|vintage/.test(joined)) styles.add("display");
    if (/blackletter|gothic|medieval/.test(joined)) styles.add("blackletter");
    if (/kufi/.test(joined)) styles.add("kufic");
    if (/naskh/.test(joined)) styles.add("naskh");
    if (/ruqaa|reqaa/.test(joined)) styles.add("ruqaa");
    if (/diwani/.test(joined)) styles.add("diwani");
    if (/thuluth/.test(joined)) styles.add("thuluth");
    if (/arabic/.test(joined) && styles.size === 0) styles.add("display");
    if (styles.size === 0) styles.add("sans");
    return Array.from(styles);
}

function checkSecurityBlockText(text, status) {
    if ([401, 403, 406, 429, 503].includes(status)) {
        throw new SecurityBlockError(`Website returned HTTP ${status} security/rate-limit barrier.`, status);
    }
    if (
        text &&
        /cf-browser-verification|challenges\.cloudflare|turnstile|Just a moment\.\.\.|Access denied \| .*cloudflare|Attention Required! \| Cloudflare|Wordfence|Too Many Requests/i.test(
            text.slice(0, 4000)
        )
    ) {
        throw new SecurityBlockError("Website security challenge or temporary IP block detected.", status || 403);
    }
}

async function fetchSafe(url, { headers = {}, timeoutMs = 20000, expectJson = false } = {}) {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, ...headers },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
    });
    const ct = res.headers.get("content-type") || "";
    if ([401, 403, 406, 429, 503].includes(res.status)) {
        throw new SecurityBlockError(`Temporary security/rate limit (HTTP ${res.status})`, res.status);
    }
    const text = await res.text();
    checkSecurityBlockText(text, res.status);
    if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
    }
    if (expectJson) {
        try {
            return { status: res.status, ct, data: JSON.parse(text), url: res.url };
        } catch {
            throw new SecurityBlockError("Unexpected non-JSON response (possible security interstitial).", res.status);
        }
    }
    return { status: res.status, ct, text, url: res.url };
}

async function fetchBuffer(url, headers = {}, timeoutMs = 20000) {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, ...headers },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if ([401, 403, 406, 429, 503].includes(res.status)) {
        throw new SecurityBlockError(`Temporary security/rate limit (HTTP ${res.status})`, res.status);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const arr = await res.arrayBuffer();
    return {
        buffer: Buffer.from(arr),
        contentType: res.headers.get("content-type") || "",
        finalUrl: res.url,
    };
}

async function cacheRemotePoster(url, prefix = "exp") {
    if (!url || !/^https?:\/\//i.test(url) || isBlockedPromoUrl(url)) return null;
    const ep = ensureExpDirs();
    const hash = crypto.createHash("sha1").update(url).digest("hex").slice(0, 14);
    const extMatch = url.split("?")[0].match(/\.(png|jpe?g|webp)$/i);
    const ext = extMatch ? `.${extMatch[1].toLowerCase().replace("jpeg", "jpg")}` : ".jpg";
    const dest = path.join(ep.EXP_POSTERS_DIR, `${prefix}_${hash}${ext}`);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 200) {
        return dest;
    }
    try {
        const { buffer, contentType } = await fetchBuffer(url);
        if (buffer.length < 200 || (!/image\//i.test(contentType) && contentType)) return null;
        if (isBlockedPromoBuffer(buffer)) return null;
        fs.writeFileSync(dest, buffer);
        return dest;
    } catch (err) {
        if (err?.isSecurityBlock) throw err;
        return null;
    }
}

function extractFoundryFromFondFont(plainSummary = "", dlUrl = "", title = "") {
    const byName = normalizeFoundryName("", "", "", title);
    if (byName) return byName;

    const text = String(plainSummary || "");
    const patterns = [
        /(?:designed|created|developed|crafted|made|published)\s+by\s+([A-Z][\w.'&-]+(?:\s+[A-Z][\w.'&-]+){0,3})/i,
        /(?:font\s+creator|type\s+designer|designer\s+of\s+this\s+font)[,:]?\s+([A-Z][\w.'&-]+(?:\s+[A-Z][\w.'&-]+){0,2})/i,
        /\bby\s+(?:foundry|type\s+foundry|studio)\s+([A-Z][\w.'&-]+(?:\s+[A-Z][\w.'&-]+){0,2})/i,
        /\bfrom\s+([A-Z][\w.'&-]+(?:\s+[A-Z][\w.'&-]+){0,2})\s+(?:type\s+)?(?:foundry|studio)/i,
    ];
    for (const rx of patterns) {
        const m = text.match(rx);
        if (m && m[1]) {
            const cleaned = m[1].replace(/[.,;:!?]+$/, "").trim();
            if (cleaned.length >= 2 && cleaned.length <= 42 && !/^(the|a|an|font|this|our|free)$/i.test(cleaned)) {
                return normalizeFoundryName(cleaned, "", "", title) || cleaned;
            }
        }
    }
    try {
        const u = new URL(dlUrl);
        if (/github\.com$/i.test(u.hostname)) {
            const owner = u.pathname.split("/").filter(Boolean)[0];
            if (owner && owner.length >= 2 && owner.length <= 36) return owner;
        }
        const sub = u.hostname.match(/^([a-z0-9-]+)\.gumroad\.com$/i)?.[1];
        if (sub && sub.length >= 2) return sub;
    } catch {}
    return "";
}

async function inspectRemoteTtfIntoFamily(ttfUrl, fam) {
    if (!ttfUrl || !fam || fam.expStatus === "downloaded") return fam;
    try {
        const dl = await fetchBuffer(ttfUrl, {}, 12000);
        if (!dl.buffer || dl.buffer.length < 1024) return fam;
        const parsed = parseFontBuffer(dl.buffer, path.basename(ttfUrl.split("?")[0]) || "preview.ttf");
        if (!parsed) return fam;

        fam.expScriptVerified = true;
        if (parsed.foundry && !fam.foundry) fam.foundry = parsed.foundry;
        if (parsed.designer && !fam.designer) fam.designer = parsed.designer;
        if (parsed.fontDescription && !fam.fontDescription) fam.fontDescription = parsed.fontDescription;

        fam.supports_arabic = Boolean(parsed.supports_arabic);
        fam.supports_latin = Boolean(parsed.supports_latin);
        fam.script = parsed.script;
        if (Array.isArray(parsed.languages) && parsed.languages.length > 0) {
            fam.languages = parsed.languages.slice();
        }
        if (!parsed.supports_arabic) {
            // Boot faux-Arabic / Arabic-styled Latin display fonts out of Arabic categories!
            fam.fauxArabicRejected = true;
            if (fam.expCategory === "arabic") {
                fam.expCategory = "decorative";
            }
        } else {
            fam.fauxArabicRejected = false;
        }
        fam.capabilities = {
            ...(fam.capabilities || {}),
            ...(parsed.capabilities || {}),
            hasArabic: Boolean(parsed.supports_arabic),
            isBilingual: Boolean(parsed.supports_arabic && parsed.supports_latin),
        };
        if (Array.isArray(parsed.variableAxes) && parsed.variableAxes.length > 0) {
            fam.variableAxes = parsed.variableAxes;
            fam.variableInstances = parsed.variableInstances || [];
            if (fam.faces && fam.faces[0]) {
                fam.faces[0].isVariable = true;
                fam.faces[0].variableAxes = parsed.variableAxes;
            }
        }
        if (parsed.weightClass) fam.weightClass = parsed.weightClass;
        if (parsed.widthProportion) fam.widthProportion = parsed.widthProportion;
        if (parsed.contrast) fam.contrast = parsed.contrast;
        if (parsed.glyphSample) fam.glyphSample = parsed.glyphSample;
        const nextStyles = new Set([...(fam.styles || []), ...(parsed.latinClasses || [])]);
        if (!parsed.supports_arabic) {
            ["kufic", "naskh", "ruqaa", "diwani", "thuluth"].forEach((s) => nextStyles.delete(s));
        }
        fam.styles = Array.from(nextStyles);
    } catch {}
    return fam;
}

function classifyFondFontDownloadUrl(dlUrl) {
    if (!dlUrl) return { type: "external_portal", autoDownloadable: false };
    const clean = String(dlUrl).split("?")[0];
    if (/\.(zip|rar|ttf|otf)$/i.test(clean)) {
        return { type: "direct_archive", autoDownloadable: true };
    }
    if (/^https?:\/\/(?:www\.)?github\.com\/[^/]+\/[^/]+/i.test(clean)) {
        return { type: "github_repo", autoDownloadable: true };
    }
    return { type: "external_portal", autoDownloadable: false };
}

/**
 * OPTION C — FondFont Full Resumable Catalog Sync:
 * Stage 1: Pulls all posts quickly via WP REST API (per_page=100, ~6 calls total) so every font is searchable immediately.
 * Stage 2: Checkpointed, polite poster caching + download-link resolution for remaining unhydrated posts.
 * Stops cleanly if rate-limited/blocked and reports exact downloaded count for seamless resume later.
 */
async function syncFondFontFullCatalog({ onProgress = null, onChunk = null } = {}) {
    expSyncCancelled = false;
    const db = loadExpDb();
    let totalAvailable = db.syncStats?.fondfont?.totalAvailable || 0;
    let securityBlocked = false;
    let blockMessage = "";

    const upsertFondFontPosts = (posts) => {
        const byId = new Map(db.families.map((f, idx) => [f.id, idx]));
        const addedOrUpdated = [];
        for (const post of posts) {
            const famId = `exp_ff_${post.id}`;
            const title = decodeHtmlEntities(post.title?.rendered || `FondFont #${post.id}`).trim();
            const terms = (post._embedded?.["wp:term"] || []).flat().map((t) => t.name).filter(Boolean);
            const featuredMedia = (post._embedded?.["wp:featuredmedia"] || [])
                .map((m) => m.source_url)
                .filter((u) => u && !isBlockedPromoUrl(u));
            const plainSummary = decodeHtmlEntities(String(post.content?.rendered || post.excerpt?.rendered || "").replace(/<[^>]+>/g, " "))
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 2200);
            const existingIdx = byId.get(famId);
            if (existingIdx !== undefined) {
                const ex = db.families[existingIdx];
                if (featuredMedia[0] && !ex.remoteThumbUrl) ex.remoteThumbUrl = featuredMedia[0];
                if (plainSummary && (!ex.fontDescription || plainSummary.length > ex.fontDescription.length)) {
                    ex.fontDescription = plainSummary;
                }
                if (!ex.foundry) {
                    const inferred = extractFoundryFromFondFont(plainSummary, ex.expExternalDownloadUrl || post.link, title);
                    if (inferred) ex.foundry = inferred;
                }
                // Never leave unverified FondFont entries tagged AR/EN unless real downloaded .ttf proved Arabic Unicode
                if (ex.expStatus !== "downloaded") {
                    ex.script = "EN";
                    ex.supports_arabic = false;
                }
                continue;
            }
            const entry = {
                id: famId,
                family: title,
                postscript: title.replace(/[^a-zA-Z0-9]+/g, ""),
                foundry: extractFoundryFromFondFont(plainSummary, post.link, title),
                fontDescription: plainSummary,
                source: "fondfont",
                isExperimentalSource: true,
                expHydrated: false,
                expStatus: "external_only",
                expSourceUrl: post.link,
                expArchiveUrl: null,
                expExternalDownloadUrl: post.link,
                expDownloadType: "external_portal",
                remoteThumbUrl: featuredMedia[0] || null,
                remoteThumbUrls: featuredMedia,
                supports_arabic: false,
                supports_latin: true,
                script: "EN",
                styles: mapCategoryTermsToStyles(terms),
                weightClass: 400,
                opticalWeight: 400,
                contrast: "low",
                widthProportion: "normal",
                caption: `FondFont Showcase · ${terms.join(" · ")}`,
                thumbnails: [],
                faces: [
                    {
                        ps: title.replace(/[^a-zA-Z0-9]+/g, ""),
                        style: "Regular",
                        file_path: null,
                        weightClass: 400,
                    },
                ],
                capabilities: {
                    hasArabic: false,
                    hasEnglish: true,
                    hasTashkeel: false,
                    hasIndicNumerals: false,
                    isBilingual: false,
                    isVariable: /variable/i.test(terms.join(" ")),
                },
                syncedAt: new Date().toISOString(),
            };
            byId.set(famId, db.families.length);
            db.families.push(entry);
            addedOrUpdated.push(entry);
        }
        return addedOrUpdated;
    };

    try {
        // Stage 1: Fetch page 1 for totalPages, then pages 2..N in parallel (4 concurrent)!
        if (onProgress) {
            onProgress({
                source: "fondfont",
                phase: "catalog",
                current: "Indexing FondFont catalog…",
                downloaded: db.families.filter((f) => f.source === "fondfont").length,
                total: totalAvailable || 510,
            });
        }
        const p1Res = await fetch("https://fondfont.com/wp-json/wp/v2/posts?per_page=100&page=1&_embed", {
            headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
            signal: AbortSignal.timeout(20000),
        });
        if ([401, 403, 429, 503].includes(p1Res.status)) {
            throw new SecurityBlockError(`Temporary rate-limit (HTTP ${p1Res.status})`, p1Res.status);
        }
        if (!p1Res.ok) throw new Error(`FondFont API HTTP ${p1Res.status}`);
        totalAvailable = Number(p1Res.headers.get("x-wp-total") || totalAvailable || 0);
        const totalPages = Math.max(1, Number(p1Res.headers.get("x-wp-totalpages") || 1));
        const p1Posts = await p1Res.json();
        if (Array.isArray(p1Posts)) {
            const added1 = upsertFondFontPosts(p1Posts);
            if (added1.length > 0 && onChunk) {
                onChunk({ source: "fondfont", families: added1, stats: getExpStats(db) });
            }
        }

        const remPages = [];
        for (let pg = 2; pg <= totalPages; pg++) remPages.push(pg);
        await runWithConcurrency(remPages, 4, async (pg) => {
            if (expSyncCancelled) return;
            const res = await fetch(`https://fondfont.com/wp-json/wp/v2/posts?per_page=100&page=${pg}&_embed`, {
                headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
                signal: AbortSignal.timeout(20000),
            });
            if ([401, 403, 429, 503].includes(res.status)) {
                throw new SecurityBlockError(`Temporary rate-limit (HTTP ${res.status})`, res.status);
            }
            if (!res.ok) return;
            const posts = await res.json();
            if (Array.isArray(posts) && posts.length > 0) {
                const added = upsertFondFontPosts(posts);
                if (added.length > 0 && onChunk) {
                    onChunk({ source: "fondfont", families: added, stats: getExpStats(db) });
                }
            }
        });

        try {
            enrichFamiliesWithCatalog(db.families);
        } catch {}
        db.syncStats.fondfont = {
            ...(db.syncStats.fondfont || {}),
            lastSyncAt: new Date().toISOString(),
            totalAvailable: totalAvailable || db.families.filter((f) => f.source === "fondfont").length,
            fetchedCount: db.families.filter((f) => f.source === "fondfont").length,
            pausedBySecurity: false,
        };
        saveExpDb(db);

        // Stage 2: Parallel worker pool (concurrency 5, parallel posters, zero fixed sleeps)
        const pendingIndices = [];
        for (let i = 0; i < db.families.length; i++) {
            const f = db.families[i];
            if (f.source === "fondfont" && !f.expHydrated) pendingIndices.push(i);
        }

        let hydratedNow = db.families.filter((f) => f.source === "fondfont" && f.expHydrated).length;
        const ffTotal = db.families.filter((f) => f.source === "fondfont").length;
        let consecutiveNetErrors = 0;
        let liveBatch = [];

        await runWithConcurrency(pendingIndices, 5, async (famIdx) => {
            if (expSyncCancelled || securityBlocked) return;
            const fam = db.families[famIdx];
            try {
                await hydrateFondFontRecord(fam);
                consecutiveNetErrors = 0;
                hydratedNow++;
                liveBatch.push(fam);
                if (onProgress) {
                    onProgress({
                        source: "fondfont",
                        phase: "hydrating",
                        current: fam.family,
                        downloaded: hydratedNow,
                        total: ffTotal,
                    });
                }
                if (liveBatch.length >= 6) {
                    const emitSlice = liveBatch.splice(0, liveBatch.length);
                    db.syncStats.fondfont.hydratedCount = hydratedNow;
                    saveExpDb(db);
                    if (onChunk) onChunk({ source: "fondfont", families: emitSlice, stats: getExpStats(db) });
                }
            } catch (err) {
                if (err?.isSecurityBlock) {
                    securityBlocked = true;
                    blockMessage = err.message;
                    return;
                }
                consecutiveNetErrors++;
                if (consecutiveNetErrors >= 6) {
                    securityBlocked = true;
                    blockMessage = "Multiple consecutive failures — site may be limiting connections.";
                }
            }
        });

        if (liveBatch.length > 0 && onChunk) {
            onChunk({ source: "fondfont", families: liveBatch, stats: getExpStats(db) });
        }
    } catch (err) {
        if (err?.isSecurityBlock || /HTTP (403|429|503)|security|rate/i.test(err?.message || "")) {
            securityBlocked = true;
            blockMessage = err.message;
        } else {
            securityBlocked = true;
            blockMessage = err?.message || "Connection interrupted by website.";
        }
    }

    const ffAll = db.families.filter((f) => f.source === "fondfont");
    const hydratedTotal = ffAll.filter((f) => f.expHydrated).length;
    db.syncStats.fondfont = {
        ...(db.syncStats.fondfont || {}),
        lastSyncAt: new Date().toISOString(),
        totalAvailable: totalAvailable || ffAll.length,
        fetchedCount: ffAll.length,
        hydratedCount: hydratedTotal,
        pausedBySecurity: securityBlocked,
        lastError: securityBlocked ? blockMessage : null,
    };
    const saved = saveExpDb(db);
    return {
        ok: !securityBlocked,
        securityBlocked,
        cancelled: expSyncCancelled,
        source: "fondfont",
        downloadedCount: hydratedTotal,
        catalogCount: ffAll.length,
        totalAvailable: totalAvailable || ffAll.length,
        error: securityBlocked ? blockMessage : null,
        expFamilies: saved.families,
        expStats: getExpStats(saved),
    };
}

async function hydrateFondFontRecord(fam) {
    const pageRes = await fetchSafe(fam.expSourceUrl);
    const pageHtml = pageRes.text;
    const btnMatch =
        pageHtml.match(/<a[^>]+class="[^"]*btn-download[^"]*"[^>]*href="([^"]+)"/i) ||
        pageHtml.match(/<a[^>]+href="([^"]+)"[^>]*class="[^"]*btn-download[^"]*"/i);
    const dlUrl = btnMatch && btnMatch[1] ? decodeHtmlEntities(btnMatch[1]) : fam.expSourceUrl;

    // Extract images strictly from the article/main post body (never sidebars/footers where 300x250-banner ads live!)
    const articleSlice =
        pageHtml.match(/<article[\s\S]*?<\/article>/i)?.[0] ||
        pageHtml.match(/<main[\s\S]*?<\/main>/i)?.[0] ||
        pageHtml.split(/<aside|<footer/i)[0] ||
        pageHtml;

    const rawImgs =
        articleSlice.match(/https:\/\/fondfont\.com\/wp-content\/uploads\/[^"'\s>)]+\.(?:png|jpe?g|webp)/gi) || [];
    const uniqueImgs = Array.from(
        new Set(
            [...(fam.remoteThumbUrls || []), ...rawImgs].filter(
                (u) => u && !/-\d+x\d+\./i.test(u) && !isBlockedPromoUrl(u)
            )
        )
    ).slice(0, 4);

    // Download all showcase posters for this font in parallel
    const posterResults = await Promise.all(
        uniqueImgs.map((u) => cacheRemotePoster(u, fam.id.replace("exp_", "")))
    );
    const cachedThumbs = posterResults.filter(Boolean);

    const dlClass = classifyFondFontDownloadUrl(dlUrl);
    const alreadyDownloaded =
        fam.expStatus === "downloaded" &&
        Array.isArray(fam.faces) &&
        fam.faces.some((fc) => fc.file_path && fs.existsSync(fc.file_path));

    fam.expHydrated = true;
    fam.expExternalDownloadUrl = dlUrl;
    fam.expArchiveUrl = dlClass.autoDownloadable ? dlUrl : null;
    fam.expDownloadType = dlClass.type;
    if (!alreadyDownloaded) {
        fam.expStatus = dlClass.autoDownloadable ? "catalog_only" : "external_only";
    }
    if (cachedThumbs.length > 0) fam.thumbnails = cachedThumbs;
    if (!fam.foundry) {
        const inferred = extractFoundryFromFondFont(fam.fontDescription || "", dlUrl, fam.family);
        if (inferred) fam.foundry = inferred;
    }
    if (uniqueImgs[0] && (!fam.remoteThumbUrl || isBlockedPromoUrl(fam.remoteThumbUrl))) {
        fam.remoteThumbUrl = uniqueImgs[0];
    }
    fam.caption = `${(fam.caption || "").split("\n")[0]}\nDownload target: ${dlUrl}`;
    return fam;
}

async function syncFontsHubFullCatalog({ onProgress = null, onChunk = null } = {}) {
    expSyncCancelled = false;
    const db = loadExpDb();
    let securityBlocked = false;
    let blockMessage = "";
    let totalCatalogSize = 0;

    try {
        // Step 1: Instant full site search index (26,273 entries in 1 JSON call!)
        if (onProgress) {
            onProgress({
                source: "fontshub",
                phase: "master-index",
                current: "Downloading full FontsHub site search index…",
                downloaded: db.families.filter((f) => f.source === "fontshub").length,
                total: 26273,
            });
        }
        const masterRes = await fetchSafe("https://fontshub.pro/font/search-list/get", {
            headers: { Accept: "application/json" },
            timeoutMs: 25000,
            expectJson: true,
        });
        const masterDict = masterRes.data || {};
        const entries = Object.entries(masterDict);
        totalCatalogSize = entries.length;

        const bySlug = new Map();
        for (let i = 0; i < db.families.length; i++) {
            const f = db.families[i];
            if (f.source === "fontshub" && f.expSlug) {
                bySlug.set(f.expSlug, i);
            }
        }

        const newlySeeded = [];
        for (const [fontName, rawSlug] of entries) {
            const cleanSlug = String(rawSlug).endsWith("-download") ? String(rawSlug) : `${rawSlug}-download`;
            if (bySlug.has(cleanSlug)) continue;
            const title = String(fontName || rawSlug).trim();
            const entry = {
                id: `exp_fh_slug_${String(rawSlug).replace(/[^a-z0-9_-]/gi, "_")}`,
                expSlug: cleanSlug,
                expHexId: null,
                family: title,
                postscript: title.replace(/[^a-zA-Z0-9]+/g, ""),
                foundry: normalizeFoundryName("", "", "", title),
                source: "fontshub",
                isExperimentalSource: true,
                expHydrated: false,
                expScriptVerified: false,
                expStatus: "catalog_only",
                expSourceUrl: `https://fontshub.pro/font/${cleanSlug}`,
                expArchiveUrl: null,
                expExternalDownloadUrl: `https://fontshub.pro/font/${cleanSlug}`,
                expDownloadType: "fontshub_zip",
                expCategory: "general",
                expLicenseLabel: "Web Catalog",
                expFileCount: 1,
                remoteThumbUrl: null,
                supports_arabic: false,
                supports_latin: true,
                script: "EN",
                styles: mapCategoryTermsToStyles([title]),
                weightClass: 400,
                opticalWeight: 400,
                contrast: "low",
                widthProportion: "normal",
                caption: `FontsHub.pro Full Catalog · Click to load live specimen & download`,
                thumbnails: [],
                faces: [
                    {
                        ps: title.replace(/[^a-zA-Z0-9]+/g, ""),
                        style: "Regular",
                        file_path: null,
                        weightClass: 400,
                    },
                ],
                capabilities: {
                    hasArabic: false,
                    hasEnglish: true,
                    hasTashkeel: false,
                    hasIndicNumerals: false,
                    isBilingual: false,
                    isVariable: /variable|\bvf\b/i.test(title),
                },
            };
            bySlug.set(cleanSlug, db.families.length);
            db.families.push(entry);
            newlySeeded.push(entry);
        }

        // Save master searchable index right away AND stream live to the UI immediately!
        db.syncStats.fontshub = {
            ...(db.syncStats.fontshub || {}),
            lastSyncAt: new Date().toISOString(),
            totalAvailable: totalCatalogSize,
            fetchedCount: db.families.filter((f) => f.source === "fontshub").length,
            completedCategories: db.syncStats.fontshub?.completedCategories || [],
            lastCategoryOffset: db.syncStats.fontshub?.lastCategoryOffset || {},
        };
        saveExpDb(db);
        if (newlySeeded.length > 0 && onChunk) {
            onChunk({ source: "fontshub", families: newlySeeded, stats: getExpStats(db) });
        }

        // Step 1b: Enrich immediately with cached Foundry & Open-Font Catalog (Google Fonts + Fontsource + MyFonts)
        try {
            const catRes = enrichFamiliesWithCatalog(db.families);
            if (catRes.updatedCount > 0) {
                saveExpDb(db);
            }
        } catch {}

        // Step 2: Enrich categories via parallel JSON /getfonts batches (4 concurrent requests per category)
        const completedCats = new Set(db.syncStats.fontshub.completedCategories || []);
        const catOffsets = { ...(db.syncStats.fontshub.lastCategoryOffset || {}) };
        let enrichedCount = db.families.filter((f) => f.source === "fontshub" && f.expHexId).length;
        let consecutiveErrors = 0;

        for (const catMeta of FONTSHUB_CATEGORIES) {
            if (expSyncCancelled || securityBlocked) break;
            if (completedCats.has(catMeta.slug)) continue;

            const catPageUrl = `https://fontshub.pro/category/${catMeta.slug}`;
            const catPage = await fetchSafe(catPageUrl);
            const catIdMatch = catPage.text.match(/currentCatId\s*=\s*['"]([a-f0-9]+)['"]/i);
            if (!catIdMatch) continue;
            const catId = catIdMatch[1];

            let start = Number(catOffsets[catMeta.slug] || 0);
            let catTotal = Infinity;

            const applyCategoryItems = (list) => {
                const updatedBatch = [];
                for (const item of list) {
                    const idx = bySlug.get(item.slug);
                    const fam = idx !== undefined ? db.families[idx] : null;
                    const licMap = { 1: "Unknown", 2: "Free", 3: "Personal Use", 4: "Demo Only", 5: "Paid / Reference" };
                    const licLabel = licMap[item.license] || "Free";
                    const thumbUrl = item.thumb ? `https://fontshub.pro/f-images/${item.id}/${item.thumb}` : null;
                    const archiveUrl = `https://fontshub.pro/f-files/${item.id}/font.zip`;

                    if (fam) {
                        if (!fam.expHexId) enrichedCount++;
                        fam.expHexId = item.id;
                        fam.expArchiveUrl = archiveUrl;
                        if (!fam.fauxArabicRejected) {
                            fam.expCategory = catMeta.slug;
                        }
                        fam.expLicenseLabel = licLabel;
                        fam.expFileCount = Number(item.fileCount || fam.expFileCount || 1);
                        if (thumbUrl && !fam.remoteThumbUrl && !isBlockedPromoUrl(thumbUrl)) fam.remoteThumbUrl = thumbUrl;
                        if (!fam.expHydrated && item.file) {
                            fam.faces = [
                                {
                                    ps: String(item.file).replace(/[^a-zA-Z0-9_-]+/g, ""),
                                    style: "Regular",
                                    file_path: null,
                                    previewUrl: `https://fontshub.pro/f-files/${item.id}/files/${item.file}.woff2`,
                                    ttfUrl: `https://fontshub.pro/f-files/${item.id}/files/${item.file}.ttf`,
                                    previewFormat: "woff2",
                                    weightClass: 400,
                                },
                            ];
                        } else if (item.file && fam.faces?.[0] && !fam.faces[0].ttfUrl) {
                            fam.faces[0].ttfUrl = `https://fontshub.pro/f-files/${item.id}/files/${item.file}.ttf`;
                        }
                        fam.styles = Array.from(new Set([...(fam.styles || []), ...mapCategoryTermsToStyles([catMeta.label, catMeta.slug])]));
                        fam.caption = `FontsHub.pro (${catMeta.label}) · License: ${licLabel} · ${item.fileCount || 1} file(s)`;
                        updatedBatch.push(fam);
                    }
                }
                return updatedBatch;
            };

            // Fetch first batch at `start` to discover exact `catTotal`
            const firstJson = await fetchSafe(
                `${catPageUrl}/getfonts?sort=-date&lic=0&lang=0&cat=${catId}&start=${start}`,
                { headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" }, expectJson: true }
            );
            catTotal = Number(firstJson.data?.count || 0);
            const firstList = Array.isArray(firstJson.data?.fonts) ? firstJson.data.fonts : [];
            if (firstList.length > 0) {
                const updated1 = applyCategoryItems(firstList);
                start += firstList.length;
                catOffsets[catMeta.slug] = start;
                if (updated1.length > 0 && onChunk) {
                    onChunk({ source: "fontshub", families: updated1, stats: getExpStats(db) });
                }
            }

            // Remaining offsets for this category fetched in parallel (4 concurrent pages)!
            const offsets = [];
            for (let off = start; off < catTotal; off += 30) offsets.push(off);

            let chunkBuffer = [];
            await runWithConcurrency(offsets, 4, async (off) => {
                if (expSyncCancelled || securityBlocked) return;
                try {
                    const r = await fetchSafe(
                        `${catPageUrl}/getfonts?sort=-date&lic=0&lang=0&cat=${catId}&start=${off}`,
                        { headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" }, expectJson: true }
                    );
                    consecutiveErrors = 0;
                    const list = Array.isArray(r.data?.fonts) ? r.data.fonts : [];
                    if (list.length > 0) {
                        const updated = applyCategoryItems(list);
                        chunkBuffer.push(...updated);
                        if (off + list.length > catOffsets[catMeta.slug]) {
                            catOffsets[catMeta.slug] = off + list.length;
                        }
                    }
                    if (onProgress) {
                        onProgress({
                            source: "fontshub",
                            phase: "enriching",
                            current: `${catMeta.label} (${enrichedCount} / ${totalCatalogSize})`,
                            downloaded: enrichedCount,
                            total: totalCatalogSize,
                        });
                    }
                    if (chunkBuffer.length >= 90) {
                        const toEmit = chunkBuffer.splice(0, chunkBuffer.length);
                        db.syncStats.fontshub.lastCategoryOffset = catOffsets;
                        db.syncStats.fontshub.enrichedCount = enrichedCount;
                        saveExpDb(db);
                        if (onChunk) onChunk({ source: "fontshub", families: toEmit, stats: getExpStats(db) });
                    }
                } catch (err) {
                    if (err?.isSecurityBlock) {
                        securityBlocked = true;
                        blockMessage = err.message;
                        return;
                    }
                    consecutiveErrors++;
                    if (consecutiveErrors >= 4) {
                        securityBlocked = true;
                        blockMessage = "Multiple consecutive failures while enriching FontsHub catalog.";
                    }
                }
            });

            if (chunkBuffer.length > 0 && onChunk) {
                onChunk({ source: "fontshub", families: chunkBuffer, stats: getExpStats(db) });
            }
            if (!expSyncCancelled && !securityBlocked && catOffsets[catMeta.slug] >= catTotal) {
                completedCats.add(catMeta.slug);
            }
            db.syncStats.fontshub.completedCategories = Array.from(completedCats);
            db.syncStats.fontshub.lastCategoryOffset = catOffsets;
            db.syncStats.fontshub.enrichedCount = enrichedCount;
            saveExpDb(db);
        }

        // Verify true Arabic Unicode coverage & embedded foundry via .ttf header for Arabic-tagged FontsHub entries
        const arabicVerifyList = db.families.filter(
            (f) => f.source === "fontshub" && (f.expCategory === "arabic" || f.script === "AR" || f.script === "AR/EN") && !f.expScriptVerified
        );
        if (arabicVerifyList.length > 0 && !expSyncCancelled && !securityBlocked) {
            if (onProgress) {
                onProgress({
                    source: "fontshub",
                    phase: "verifying-arabic",
                    current: `Verifying real Arabic glyphs (${arabicVerifyList.length} fonts)…`,
                    downloaded: enrichedCount,
                    total: totalCatalogSize || db.families.length,
                });
            }
            await runWithConcurrency(arabicVerifyList, 6, async (fam) => {
                if (expSyncCancelled || securityBlocked) return;
                const ttfUrl = fam.faces?.[0]?.ttfUrl;
                if (ttfUrl) {
                    await inspectRemoteTtfIntoFamily(ttfUrl, fam);
                } else {
                    await hydrateFontsHubRecord(fam);
                }
            });
            saveExpDb(db);
            if (onChunk) onChunk({ source: "fontshub", families: arabicVerifyList, stats: getExpStats(db) });
        }
        try {
            enrichFamiliesWithCatalog(db.families);
        } catch {}
    } catch (err) {
        if (err?.isSecurityBlock || /HTTP (403|429|503)|security|rate/i.test(err?.message || "")) {
            securityBlocked = true;
            blockMessage = err.message;
        } else {
            securityBlocked = true;
            blockMessage = err?.message || "Connection interrupted by website.";
        }
    }

    const fhAll = db.families.filter((f) => f.source === "fontshub");
    const enrichedTotal = fhAll.filter((f) => f.expHexId).length;
    db.syncStats.fontshub = {
        ...(db.syncStats.fontshub || {}),
        lastSyncAt: new Date().toISOString(),
        totalAvailable: totalCatalogSize || fhAll.length,
        fetchedCount: fhAll.length,
        enrichedCount: enrichedTotal,
        pausedBySecurity: securityBlocked,
        lastError: securityBlocked ? blockMessage : null,
    };
    const saved = saveExpDb(db);
    return {
        ok: !securityBlocked,
        securityBlocked,
        cancelled: expSyncCancelled,
        source: "fontshub",
        downloadedCount: fhAll.length,
        enrichedCount: enrichedTotal,
        totalAvailable: totalCatalogSize || fhAll.length,
        error: securityBlocked ? blockMessage : null,
        expFamilies: saved.families,
        expStats: getExpStats(saved),
    };
}

async function hydrateFontsHubRecord(fam) {
    const res = await fetchSafe(fam.expSourceUrl);
    const detailHtml = res.text;
    const hexIdMatch = detailHtml.match(/data-id=["']([a-f0-9]{16,32})["']/i) || detailHtml.match(/\/f-images\/([a-f0-9]{16,32})\//i);
    const hexId = hexIdMatch?.[1] || fam.expHexId;
    if (hexId) {
        fam.expHexId = hexId;
        fam.expArchiveUrl = `https://fontshub.pro/f-files/${hexId}/font.zip`;
    }

    const imgMatch = detailHtml.match(/src=["'](\/f-images\/[^"']+\.(?:png|jpe?g|webp))["']/i);
    const thumbUrl = imgMatch?.[1]
        ? `https://fontshub.pro${imgMatch[1]}`
        : fam.remoteThumbUrl;
    if (thumbUrl) {
        fam.remoteThumbUrl = thumbUrl;
        const localThumb = await cacheRemotePoster(thumbUrl, `fh_${hexId || fam.expSlug}`);
        if (localThumb) fam.thumbnails = [localThumb];
    }

    const previewFaces = [];
    let discoveredTtfUrl = fam.faces?.[0]?.ttfUrl || null;
    const faceBlocks = detailHtml.match(/@font-face\s*\{[\s\S]*?\}/gi) || [];
    for (let bIdx = 0; bIdx < faceBlocks.length; bIdx++) {
        const block = faceBlocks[bIdx];
        const ffMatch = block.match(/font-family:\s*['"]([^'"]+)['"]/i);
        const woff2Match = block.match(/url\(['"]?([^'")\s]+\.woff2)['"]?\)/i);
        const ttfMatch = block.match(/url\(['"]?([^'")\s]+\.(?:ttf|otf))['"]?\)/i);
        const woffMatch = block.match(/url\(['"]?([^'")\s]+\.woff)['"]?\)/i);
        if (ttfMatch?.[1] && !discoveredTtfUrl) {
            discoveredTtfUrl = ttfMatch[1].startsWith("http")
                ? ttfMatch[1]
                : `https://fontshub.pro${ttfMatch[1].startsWith("/") ? "" : "/"}${ttfMatch[1]}`;
        }
        const chosenPath = woff2Match?.[1] || ttfMatch?.[1] || woffMatch?.[1] || null;
        if (chosenPath) {
            const fullPreviewUrl = chosenPath.startsWith("http")
                ? chosenPath
                : `https://fontshub.pro${chosenPath.startsWith("/") ? "" : "/"}${chosenPath}`;
            const format = woff2Match ? "woff2" : ttfMatch ? "truetype" : "woff";
            const styleRaw =
                (ffMatch?.[1] || fam.family).replace(fam.family, "").trim() ||
                (bIdx === 0 ? "Regular" : `Style ${bIdx + 1}`);
            previewFaces.push({
                ps: `${fam.family}_${styleRaw}`.replace(/[^a-zA-Z0-9_-]+/g, ""),
                style: styleRaw,
                file_path: null,
                previewUrl: fullPreviewUrl,
                ttfUrl: ttfMatch?.[1]
                    ? (ttfMatch[1].startsWith("http") ? ttfMatch[1] : `https://fontshub.pro${ttfMatch[1].startsWith("/") ? "" : "/"}${ttfMatch[1]}`)
                    : null,
                previewFormat: format,
                weightClass: /black|heavy/i.test(styleRaw)
                    ? 900
                    : /bold/i.test(styleRaw)
                      ? 700
                      : /light/i.test(styleRaw)
                        ? 300
                        : 400,
            });
        }
    }

    if (previewFaces.length > 0 && fam.expStatus !== "downloaded") {
        fam.faces = previewFaces;
    }
    if (discoveredTtfUrl && !fam.expScriptVerified) {
        await inspectRemoteTtfIntoFamily(discoveredTtfUrl, fam);
    }
    fam.expHydrated = true;
    return fam;
}

/**
 * Lazily hydrates a small visible/searched slice of unhydrated experimental entries
 * (caches poster thumbnail + resolves remote @font-face .woff2/.ttf URL or FondFont links).
 */
async function hydrateExpFamilies(familyIds = []) {
    const cleanIds = Array.from(new Set((familyIds || []).filter(Boolean))).slice(0, 12);
    if (cleanIds.length === 0) return { ok: true, updatedFamilies: [] };

    const db = loadExpDb();
    const byId = new Map(db.families.map((f) => [f.id, f]));
    const targets = cleanIds
        .map((id) => byId.get(id))
        .filter((fam) => fam && (!fam.expHydrated || (fam.source === "fontshub" && fam.expCategory === "arabic" && !fam.expScriptVerified)));
    const updated = [];
    let securityBlocked = false;
    let blockMessage = "";

    await runWithConcurrency(targets, 4, async (fam) => {
        if (securityBlocked) return;
        try {
            if (fam.source === "fondfont") await hydrateFondFontRecord(fam);
            else if (fam.source === "fontshub") await hydrateFontsHubRecord(fam);
            updated.push(fam);
        } catch (err) {
            if (err?.isSecurityBlock) {
                securityBlocked = true;
                blockMessage = err.message;
            }
        }
    });

    if (updated.length > 0) {
        saveExpDb(db);
    }
    return {
        ok: !securityBlocked,
        securityBlocked,
        error: blockMessage || null,
        updatedFamilies: updated,
    };
}

function collectFontFilesRecursive(dirPath) {
    const out = [];
    if (!fs.existsSync(dirPath)) return out;
    for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const full = path.join(dirPath, ent.name);
        if (ent.isDirectory()) {
            if (!/^__MACOSX$/i.test(ent.name)) out.push(...collectFontFilesRecursive(full));
        } else if (/\.(ttf|otf)$/i.test(ent.name) && !ent.name.startsWith("._")) {
            out.push(full);
        }
    }
    return out;
}

async function downloadGithubRepoFontsToDir(targetUrl, extractDir) {
    const repoMatch = targetUrl.match(/github\.com\/([^/]+)\/([^/#?]+)/i);
    if (!repoMatch) throw new Error("Invalid GitHub repo URL");
    const owner = repoMatch[1];
    const repo = repoMatch[2].replace(/\.git$/i, "");

    try {
        const relRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, {
            headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json" },
            signal: AbortSignal.timeout(12000),
        });
        if (relRes.ok) {
            const rel = await relRes.json();
            const zipAsset = (rel.assets || []).find((a) => /\.zip$/i.test(a.name || ""));
            if (zipAsset?.browser_download_url) {
                const dl = await fetchBuffer(zipAsset.browser_download_url, {}, 90000);
                return { mode: "buffer", buffer: dl.buffer, fileName: zipAsset.name || `${repo}.zip` };
            }
        }
    } catch {}

    let defaultBranch = "main";
    try {
        const metaRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
            headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json" },
            signal: AbortSignal.timeout(12000),
        });
        if (metaRes.ok) {
            const meta = await metaRes.json();
            if (meta.default_branch) defaultBranch = meta.default_branch;
        }
    } catch {}

    try {
        const treeRes = await fetch(
            `https://api.github.com/repos/${owner}/${repo}/git/trees/${defaultBranch}?recursive=1`,
            {
                headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json" },
                signal: AbortSignal.timeout(15000),
            }
        );
        if (treeRes.ok) {
            const treeJson = await treeRes.json();
            const fontItems = (treeJson.tree || []).filter(
                (n) => n.type === "blob" && /\.(ttf|otf)$/i.test(n.path || "") && !/variable.*ufo|backup/i.test(n.path)
            );
            if (fontItems.length > 0) {
                const otfs = fontItems.filter((n) => /\.otf$/i.test(n.path));
                const chosen = (otfs.length > 0 ? otfs : fontItems).slice(0, 24);
                let savedCount = 0;
                for (const item of chosen) {
                    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${defaultBranch}/${item.path
                        .split("/")
                        .map(encodeURIComponent)
                        .join("/")}`;
                    try {
                        const dl = await fetchBuffer(rawUrl, {}, 25000);
                        if (dl.buffer && dl.buffer.length > 512) {
                            fs.writeFileSync(path.join(extractDir, path.basename(item.path)), dl.buffer);
                            savedCount++;
                        }
                    } catch {}
                }
                if (savedCount > 0) {
                    return { mode: "extracted_direct", count: savedCount };
                }
            }
        }
    } catch {}

    for (const branch of Array.from(new Set([defaultBranch, "main", "master"]))) {
        try {
            const dl = await fetchBuffer(`https://github.com/${owner}/${repo}/archive/refs/heads/${branch}.zip`, {}, 90000);
            return { mode: "buffer", buffer: dl.buffer, fileName: `${repo}-${branch}.zip` };
        } catch {}
    }
    throw new Error(`Could not download archive from GitHub repo ${owner}/${repo}`);
}

/**
 * Downloads and extracts a catalog-only experimental font on-demand into vault_sources_exp/fonts/,
 * parses its .ttf/.otf files via OpenType, and upgrades it to a full Adobe-activatable family.
 * Automatically hydrates FontsHub hexId first if the entry came from the fast 26k master index!
 */
async function downloadAndExtractExpFamily(familyId) {
    const ep = ensureExpDirs();
    const db = loadExpDb();
    const famIdx = db.families.findIndex((f) => f.id === familyId);
    if (famIdx < 0) return { ok: false, error: "Experimental font not found." };
    const fam = db.families[famIdx];

    if (fam.source === "fontshub" && !fam.expArchiveUrl) {
        await hydrateFontsHubRecord(fam);
    } else if (fam.source === "fondfont" && !fam.expHydrated) {
        await hydrateFondFontRecord(fam);
    }

    if (fam.expStatus === "external_only") {
        saveExpDb(db);
        return {
            ok: false,
            externalOnly: true,
            externalUrl: fam.expExternalDownloadUrl || fam.expSourceUrl,
            error: "This FondFont entry hosts its download on an external website.",
        };
    }

    const extractDir = path.join(ep.EXP_FONTS_DIR, fam.id);
    if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true });
    paths.ensureDir(extractDir);

    if (fam.expDownloadType === "github_repo") {
        const ghRes = await downloadGithubRepoFontsToDir(fam.expArchiveUrl, extractDir);
        if (ghRes.mode === "buffer") {
            const archDest = path.join(ep.EXP_DOWNLOADS_DIR, `${fam.id}_${ghRes.fileName}`);
            fs.writeFileSync(archDest, ghRes.buffer);
            const zip = new AdmZip(ghRes.buffer);
            zip.extractAllTo(extractDir, true);
        }
    } else {
        if (!fam.expArchiveUrl) {
            return { ok: false, error: "No direct archive URL for this font listing." };
        }
        const dl = await fetchBuffer(fam.expArchiveUrl, {}, 90000);
        const fileName = path.basename(fam.expArchiveUrl.split("?")[0]) || "font.zip";
        const buffer = dl.buffer;
        if (!buffer || buffer.length < 256) {
            return { ok: false, error: "Downloaded archive is empty." };
        }
        const archDest = path.join(ep.EXP_DOWNLOADS_DIR, `${fam.id}_${fileName}`);
        fs.writeFileSync(archDest, buffer);

        if (/\.(ttf|otf)$/i.test(fileName)) {
            fs.writeFileSync(path.join(extractDir, fileName), buffer);
        } else if (/\.zip$/i.test(fileName) || (buffer[0] === 0x50 && buffer[1] === 0x4b)) {
            const zip = new AdmZip(buffer);
            zip.extractAllTo(extractDir, true);
        } else {
            return { ok: false, error: `Unsupported archive format (${fileName})` };
        }
    }

    const fontPaths = collectFontFilesRecursive(extractDir);
    if (fontPaths.length === 0) {
        return { ok: false, error: "Archive extracted cleanly, but contained no .ttf or .otf font files." };
    }

    const parsedFaces = [];
    let bestParsed = null;
    for (const fp of fontPaths) {
        const parsed = parseFontFile(fp, fam.caption || "");
        if (!parsed) continue;
        if (!bestParsed) bestParsed = parsed;
        parsedFaces.push({
            ps: parsed.postscript || path.basename(fp, path.extname(fp)),
            style: parsed.styleName || "Regular",
            file_path: fp,
            weightClass: parsed.weightClass || 400,
            opticalWeight: parsed.opticalWeight || parsed.weightClass || 400,
            contrast: parsed.contrast || "low",
            widthProportion: parsed.widthProportion || "normal",
            isVariable: Boolean(parsed.capabilities?.isVariable),
            variableAxes: parsed.variableAxes || [],
            variableInstances: parsed.variableInstances || [],
        });
    }

    if (parsedFaces.length === 0) {
        return { ok: false, error: "Could not parse extracted font binaries." };
    }

    const upgraded = {
        ...fam,
        family: bestParsed?.family || fam.family,
        postscript: parsedFaces[0].ps,
        foundry: bestParsed?.foundry || fam.foundry || "",
        designer: bestParsed?.designer || fam.designer || "",
        fontDescription: bestParsed?.fontDescription || fam.fontDescription || "",
        expStatus: "downloaded",
        expHydrated: true,
        script: bestParsed?.script || fam.script,
        styles: Array.from(new Set([...(fam.styles || []), ...(bestParsed?.styles || [])])),
        weightClass: bestParsed?.weightClass || fam.weightClass,
        opticalWeight: bestParsed?.opticalWeight || fam.opticalWeight,
        contrast: bestParsed?.contrast || fam.contrast,
        widthProportion: bestParsed?.widthProportion || fam.widthProportion,
        capabilities: bestParsed?.capabilities || fam.capabilities,
        variableAxes: bestParsed?.variableAxes || [],
        variableInstances: bestParsed?.variableInstances || [],
        glyphSample: bestParsed?.glyphSample || null,
        faces: parsedFaces,
        downloadedAt: new Date().toISOString(),
    };

    db.families[famIdx] = upgraded;
    const saved = saveExpDb(db);
    return {
        ok: true,
        family: upgraded,
        extractedCount: parsedFaces.length,
        expFamilies: saved.families,
        expStats: getExpStats(saved),
    };
}

async function applyFoundryCatalogToExpDb() {
    const db = loadExpDb();
    const res = enrichFamiliesWithCatalog(db.families);
    let textFoundryAdded = 0;
    for (const fam of db.families) {
        if (fam.source === "fondfont" && !fam.foundry) {
            const inferred = extractFoundryFromFondFont(fam.fontDescription || "", fam.expExternalDownloadUrl || "", fam.family);
            if (inferred) {
                fam.foundry = inferred;
                textFoundryAdded++;
            }
        }
    }
    const saved = saveExpDb(db);
    return {
        ok: true,
        ...res,
        foundryAddedCount: (res.foundryAddedCount || 0) + textFoundryAdded,
        expFamilies: saved.families,
        expStats: getExpStats(saved),
    };
}

/**
 * Verifies all unverified Arabic-category FontsHub entries in parallel via catalog + remote .ttf inspection.
 * Ensures real Arabic fonts reappear cleanly while faux-Arabic display fonts are rejected.
 */
async function verifyFontsHubArabicCatalog({ onProgress = null, onChunk = null } = {}) {
    expSyncCancelled = false;
    try {
        const st = getFoundryCatalogStats();
        if (!st.googleCount && !st.fontsourceCount) {
            await syncMasterFoundryCatalog({ includeMyFonts: false });
        }
    } catch {}
    const db = loadExpDb();
    enrichFamiliesWithCatalog(db.families);

    const targets = db.families.filter(
        (f) =>
            f.source === "fontshub" &&
            !f.expScriptVerified &&
            f.expStatus !== "downloaded" &&
            (f.expCategory === "arabic" || /\barabic\b/i.test(f.family || ""))
    );

    if (targets.length === 0) {
        const saved = saveExpDb(db);
        return {
            ok: true,
            checked: 0,
            verifiedArabicCount: saved.families.filter((f) => f.source === "fontshub" && f.supports_arabic).length,
            rejectedCount: saved.families.filter((f) => f.source === "fontshub" && f.fauxArabicRejected).length,
            expFamilies: saved.families,
            expStats: getExpStats(saved),
        };
    }

    let checked = 0;
    let securityBlocked = false;
    const chunkBuf = [];

    for (let i = 0; i < targets.length; i += 8) {
        if (expSyncCancelled || securityBlocked) break;
        const slice = targets.slice(i, i + 8);
        await Promise.all(
            slice.map(async (fam) => {
                if (expSyncCancelled || securityBlocked) return;
                try {
                    const ttfUrl = fam.faces?.[0]?.ttfUrl;
                    if (ttfUrl) {
                        await inspectRemoteTtfIntoFamily(ttfUrl, fam);
                    } else {
                        await hydrateFontsHubRecord(fam);
                    }
                    chunkBuf.push(fam);
                } catch (err) {
                    if (err?.isSecurityBlock) securityBlocked = true;
                } finally {
                    checked++;
                }
            })
        );
        if (onProgress) {
            onProgress({
                source: "fontshub",
                phase: "verifying-arabic",
                current: `Verifying real Arabic fonts (${checked}/${targets.length})…`,
                downloaded: checked,
                total: targets.length,
            });
        }
        if (chunkBuf.length > 0 && onChunk) {
            onChunk({ source: "fontshub", families: chunkBuf.splice(0, chunkBuf.length), stats: getExpStats(db) });
        }
    }

    const saved = saveExpDb(db);
    return {
        ok: !securityBlocked,
        checked,
        verifiedArabicCount: saved.families.filter((f) => f.source === "fontshub" && f.supports_arabic).length,
        rejectedCount: saved.families.filter((f) => f.source === "fontshub" && f.fauxArabicRejected).length,
        expFamilies: saved.families,
        expStats: getExpStats(saved),
    };
}

module.exports = {
    FONTSHUB_CATEGORIES,
    SecurityBlockError,
    getExpPaths,
    loadExpDb,
    saveExpDb,
    findExpFamilyById,
    clearExpSandbox,
    getExpStats,
    cancelExpSync,
    syncFondFontFullCatalog,
    syncFontsHubFullCatalog,
    hydrateExpFamilies,
    downloadAndExtractExpFamily,
    applyFoundryCatalogToExpDb,
    verifyFontsHubArabicCatalog,
};
