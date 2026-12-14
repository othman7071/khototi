const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const paths = require("./paths");
const { parseFontFile } = require("./fontParser");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const FONTSHUB_CATEGORIES = [
    { slug: "arabic", label: "Arabic Fonts", scriptHint: "AR" },
    { slug: "sans-serif-grotesque", label: "Sans Serif / Grotesque", scriptHint: "EN" },
    { slug: "with-serif", label: "Serif", scriptHint: "EN" },
    { slug: "handwritten-script-calligraphic", label: "Calligraphic & Script", scriptHint: "EN" },
    { slug: "posters-promotion", label: "Display & Posters", scriptHint: "EN" },
    { slug: "monospaced-fonts", label: "Monospace", scriptHint: "EN" },
];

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
        return {
            version: "7.0-exp",
            updatedAt: parsed.updatedAt || null,
            families: Array.isArray(parsed.families) ? parsed.families : [],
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
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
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
    const fondfont = fams.filter((f) => f.source === "fondfont");
    const fontshub = fams.filter((f) => f.source === "fontshub");
    return {
        total: fams.length,
        fondfontCount: fondfont.length,
        fontshubCount: fontshub.length,
        downloadedCount: fams.filter((f) => f.expStatus === "downloaded").length,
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

async function fetchBuffer(url, headers = {}, timeoutMs = 20000) {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, ...headers },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const arr = await res.arrayBuffer();
    return {
        buffer: Buffer.from(arr),
        contentType: res.headers.get("content-type") || "",
        finalUrl: res.url,
    };
}

async function cacheRemotePoster(url, prefix = "exp") {
    if (!url || !/^https?:\/\//i.test(url)) return null;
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
        fs.writeFileSync(dest, buffer);
        return dest;
    } catch {
        return null;
    }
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
 * Syncs a controlled batch of posts from FondFont.com via WordPress REST API.
 * Caches up to 4 full-res showcase PNGs per font + extracts the external download target.
 */
async function syncFondFontSample({ limit = 8, page = 1, onProgress = null } = {}) {
    const cleanLimit = Math.max(1, Math.min(20, Number(limit) || 8));
    const cleanPage = Math.max(1, Number(page) || 1);
    const apiUrl = `https://fondfont.com/wp-json/wp/v2/posts?per_page=${cleanLimit}&page=${cleanPage}&_embed`;

    const res = await fetch(apiUrl, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`FondFont WP API returned HTTP ${res.status}`);
    const totalAvailable = Number(res.headers.get("x-wp-total") || 0);
    const posts = await res.json();
    if (!Array.isArray(posts)) throw new Error("Unexpected FondFont API response");

    const db = loadExpDb();
    let addedCount = 0;
    let updatedCount = 0;
    let autoDownloadableCount = 0;

    for (let i = 0; i < posts.length; i++) {
        const post = posts[i];
        const title = decodeHtmlEntities(post.title?.rendered || `FondFont #${post.id}`).trim();
        if (onProgress) {
            onProgress({ source: "fondfont", current: title, index: i + 1, total: posts.length });
        }

        const famId = `exp_ff_${post.id}`;
        const terms = (post._embedded?.["wp:term"] || []).flat().map((t) => t.name).filter(Boolean);
        const featuredMedia = (post._embedded?.["wp:featuredmedia"] || []).map((m) => m.source_url).filter(Boolean);

        // Fetch post HTML to get exact btn-download link & all full-res showcase gallery images
        let dlUrl = post.link;
        let pageImgs = [];
        try {
            const pageHtml = (await fetchBuffer(post.link)).buffer.toString("utf8");
            const btnMatch =
                pageHtml.match(/<a[^>]+class="[^"]*btn-download[^"]*"[^>]*href="([^"]+)"/i) ||
                pageHtml.match(/<a[^>]+href="([^"]+)"[^>]*class="[^"]*btn-download[^"]*"/i);
            if (btnMatch && btnMatch[1]) dlUrl = decodeHtmlEntities(btnMatch[1]);
            const rawImgs = pageHtml.match(/https:\/\/fondfont\.com\/wp-content\/uploads\/[^"'\s>)]+\.(?:png|jpe?g|webp)/gi) || [];
            pageImgs = Array.from(new Set(rawImgs)).filter((u) => !/-\d+x\d+\./i.test(u));
        } catch {}

        const imgUrls = Array.from(new Set([...featuredMedia, ...pageImgs])).slice(0, 4);
        const cachedThumbs = [];
        for (const u of imgUrls) {
            const localPath = await cacheRemotePoster(u, `ff_${post.id}`);
            if (localPath) cachedThumbs.push(localPath);
        }

        const dlClass = classifyFondFontDownloadUrl(dlUrl);
        if (dlClass.autoDownloadable) autoDownloadableCount++;

        const existingIdx = db.families.findIndex((f) => f.id === famId);
        const existing = existingIdx >= 0 ? db.families[existingIdx] : null;
        const alreadyDownloaded = existing && existing.expStatus === "downloaded" && Array.isArray(existing.faces) && existing.faces.some((fc) => fc.file_path && fs.existsSync(fc.file_path));

        const entry = {
            id: famId,
            family: title,
            postscript: existing?.postscript || title.replace(/[^a-zA-Z0-9]+/g, ""),
            source: "fondfont",
            isExperimentalSource: true,
            expStatus: alreadyDownloaded ? "downloaded" : dlClass.autoDownloadable ? "catalog_only" : "external_only",
            expSourceUrl: post.link,
            expArchiveUrl: dlClass.autoDownloadable ? dlUrl : null,
            expExternalDownloadUrl: dlUrl,
            expDownloadType: dlClass.type,
            script: /arabic|عربي/i.test(`${title} ${terms.join(" ")}`) ? "AR/EN" : "EN",
            styles: mapCategoryTermsToStyles(terms),
            weightClass: existing?.weightClass || 400,
            opticalWeight: existing?.opticalWeight || 400,
            contrast: existing?.contrast || "low",
            widthProportion: existing?.widthProportion || "normal",
            caption: `FondFont Showcase · ${terms.join(" · ")}\nDownload target: ${dlUrl}`,
            thumbnails: cachedThumbs.length > 0 ? cachedThumbs : existing?.thumbnails || [],
            faces: alreadyDownloaded
                ? existing.faces
                : [
                      {
                          ps: title.replace(/[^a-zA-Z0-9]+/g, ""),
                          style: "Regular",
                          file_path: null,
                          weightClass: 400,
                      },
                  ],
            capabilities: existing?.capabilities || {
                hasArabic: false,
                hasEnglish: true,
                hasTashkeel: false,
                hasIndicNumerals: false,
                isBilingual: false,
                isVariable: /variable/i.test(terms.join(" ")),
            },
            syncedAt: new Date().toISOString(),
        };

        if (existingIdx >= 0) {
            db.families[existingIdx] = entry;
            updatedCount++;
        } else {
            db.families.unshift(entry);
            addedCount++;
        }
    }

    db.syncStats = {
        ...(db.syncStats || {}),
        fondfont: {
            lastSyncAt: new Date().toISOString(),
            totalAvailable,
            fetchedCount: posts.length,
            autoDownloadableCount,
        },
    };
    const saved = saveExpDb(db);
    return {
        ok: true,
        source: "fondfont",
        fetchedCount: posts.length,
        addedCount,
        updatedCount,
        autoDownloadableCount,
        totalAvailable,
        expFamilies: saved.families,
        expStats: getExpStats(saved),
    };
}

/**
 * Syncs a controlled batch (1-2 pages / up to N items) from FontsHub.pro category JSON API.
 * Caches showcase images + extracts live @font-face .woff2/.ttf preview URLs + direct font.zip archive URL.
 */
async function syncFontsHubSample({ category = "arabic", pages = 1, limit = 15, onProgress = null } = {}) {
    const catMeta = FONTSHUB_CATEGORIES.find((c) => c.slug === category) || FONTSHUB_CATEGORIES[0];
    const cleanPages = Math.max(1, Math.min(2, Number(pages) || 1));
    const cleanLimit = Math.max(1, Math.min(60, Number(limit) || 15));

    const catPageUrl = `https://fontshub.pro/category/${catMeta.slug}`;
    const catHtml = (await fetchBuffer(catPageUrl)).buffer.toString("utf8");
    const catIdMatch = catHtml.match(/currentCatId\s*=\s*['"]([a-f0-9]+)['"]/i);
    if (!catIdMatch) {
        throw new Error(`Could not resolve FontsHub category ID for ${catMeta.slug}`);
    }
    const catId = catIdMatch[1];

    let totalAvailable = 0;
    const rawItems = [];
    for (let p = 0; p < cleanPages; p++) {
        const start = p * 30;
        const jsonUrl = `${catPageUrl}/getfonts?sort=-date&lic=0&lang=0&cat=${catId}&start=${start}`;
        const res = await fetch(jsonUrl, {
            headers: { "User-Agent": USER_AGENT, "X-Requested-With": "XMLHttpRequest" },
            signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) throw new Error(`FontsHub catalog API returned HTTP ${res.status}`);
        const payload = await res.json();
        totalAvailable = Number(payload.count || totalAvailable);
        if (Array.isArray(payload.fonts)) {
            rawItems.push(...payload.fonts);
        }
        if (rawItems.length >= cleanLimit) break;
    }

    const batch = rawItems.slice(0, cleanLimit);
    const db = loadExpDb();
    let addedCount = 0;
    let updatedCount = 0;
    let previewReadyCount = 0;

    for (let i = 0; i < batch.length; i++) {
        const item = batch[i];
        const title = String(item.name || item.slug || item.id).trim();
        if (onProgress) {
            onProgress({ source: "fontshub", current: title, index: i + 1, total: batch.length });
        }

        const famId = `exp_fh_${item.id}`;
        const detailUrl = `https://fontshub.pro/font/${item.slug}`;
        const archiveUrl = `https://fontshub.pro/f-files/${item.id}/font.zip`;
        const thumbUrl = item.thumb ? `https://fontshub.pro/f-images/${item.id}/${item.thumb}` : null;

        const cachedThumbs = [];
        if (thumbUrl) {
            const p = await cacheRemotePoster(thumbUrl, `fh_${item.id}`);
            if (p) cachedThumbs.push(p);
        }

        // Inspect detail page HTML for live @font-face .woff2/.ttf URLs and style list
        let previewFaces = [];
        try {
            const detailHtml = (await fetchBuffer(detailUrl)).buffer.toString("utf8");
            const faceBlocks = detailHtml.match(/@font-face\s*\{[\s\S]*?\}/gi) || [];
            for (let bIdx = 0; bIdx < faceBlocks.length; bIdx++) {
                const block = faceBlocks[bIdx];
                const ffMatch = block.match(/font-family:\s*['"]([^'"]+)['"]/i);
                const woff2Match = block.match(/url\(['"]?([^'")\s]+\.woff2)['"]?\)/i);
                const ttfMatch = block.match(/url\(['"]?([^'")\s]+\.(?:ttf|otf))['"]?\)/i);
                const woffMatch = block.match(/url\(['"]?([^'")\s]+\.woff)['"]?\)/i);
                const chosenPath = woff2Match?.[1] || ttfMatch?.[1] || woffMatch?.[1] || null;
                if (chosenPath) {
                    const fullPreviewUrl = chosenPath.startsWith("http")
                        ? chosenPath
                        : `https://fontshub.pro${chosenPath.startsWith("/") ? "" : "/"}${chosenPath}`;
                    const format = woff2Match ? "woff2" : ttfMatch ? "truetype" : "woff";
                    const styleRaw = (ffMatch?.[1] || title).replace(title, "").trim() || (bIdx === 0 ? "Regular" : `Style ${bIdx + 1}`);
                    previewFaces.push({
                        ps: `${title}_${styleRaw}`.replace(/[^a-zA-Z0-9_-]+/g, ""),
                        style: styleRaw,
                        file_path: null,
                        previewUrl: fullPreviewUrl,
                        previewFormat: format,
                        weightClass: /black|heavy/i.test(styleRaw) ? 900 : /bold/i.test(styleRaw) ? 700 : /light/i.test(styleRaw) ? 300 : 400,
                    });
                }
            }
        } catch {}

        if (previewFaces.length === 0 && item.file) {
            previewFaces.push({
                ps: String(item.file).replace(/[^a-zA-Z0-9_-]+/g, ""),
                style: "Regular",
                file_path: null,
                previewUrl: `https://fontshub.pro/f-files/${item.id}/files/${item.file}.woff2`,
                previewFormat: "woff2",
                weightClass: 400,
            });
        }
        if (previewFaces.length > 0) previewReadyCount++;

        const existingIdx = db.families.findIndex((f) => f.id === famId);
        const existing = existingIdx >= 0 ? db.families[existingIdx] : null;
        const alreadyDownloaded =
            existing &&
            existing.expStatus === "downloaded" &&
            Array.isArray(existing.faces) &&
            existing.faces.some((fc) => fc.file_path && fs.existsSync(fc.file_path));

        const licMap = { 1: "Unknown", 2: "Free", 3: "Personal Use", 4: "Demo Only", 5: "Paid / Reference" };
        const licLabel = licMap[item.license] || "Free";
        const isArabicCat = catMeta.slug === "arabic" || /arabic/i.test(title);

        const entry = {
            id: famId,
            family: title,
            postscript: existing?.postscript || previewFaces[0]?.ps || title.replace(/[^a-zA-Z0-9]+/g, ""),
            source: "fontshub",
            isExperimentalSource: true,
            expStatus: alreadyDownloaded ? "downloaded" : "catalog_only",
            expSourceUrl: detailUrl,
            expArchiveUrl: archiveUrl,
            expExternalDownloadUrl: detailUrl,
            expDownloadType: "fontshub_zip",
            expCategory: catMeta.slug,
            expLicenseLabel: licLabel,
            expFileCount: Number(item.fileCount || previewFaces.length || 1),
            script: existing?.script || (isArabicCat ? "AR/EN" : "EN"),
            styles: existing?.styles || mapCategoryTermsToStyles([catMeta.label, catMeta.slug, title]),
            weightClass: existing?.weightClass || 400,
            opticalWeight: existing?.opticalWeight || 400,
            contrast: existing?.contrast || "low",
            widthProportion: existing?.widthProportion || "normal",
            caption: `FontsHub.pro (${catMeta.label}) · License: ${licLabel} · ${item.fileCount || 1} file(s)`,
            thumbnails: cachedThumbs.length > 0 ? cachedThumbs : existing?.thumbnails || [],
            faces: alreadyDownloaded ? existing.faces : previewFaces,
            capabilities: existing?.capabilities || {
                hasArabic: isArabicCat,
                hasEnglish: true,
                hasTashkeel: false,
                hasIndicNumerals: false,
                isBilingual: isArabicCat,
                isVariable: /variable|\bvf\b/i.test(title),
            },
            syncedAt: new Date().toISOString(),
        };

        if (existingIdx >= 0) {
            db.families[existingIdx] = entry;
            updatedCount++;
        } else {
            db.families.unshift(entry);
            addedCount++;
        }
    }

    db.syncStats = {
        ...(db.syncStats || {}),
        fontshub: {
            lastSyncAt: new Date().toISOString(),
            category: catMeta.slug,
            totalAvailable,
            fetchedCount: batch.length,
            previewReadyCount,
        },
    };
    const saved = saveExpDb(db);
    return {
        ok: true,
        source: "fontshub",
        category: catMeta.slug,
        fetchedCount: batch.length,
        addedCount,
        updatedCount,
        previewReadyCount,
        totalAvailable,
        expFamilies: saved.families,
        expStats: getExpStats(saved),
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

    // 1. Prefer GitHub Releases .zip asset (usually small, fonts-only)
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

    // 2. Discover default_branch & fetch .ttf/.otf files directly via Git Tree API (avoids huge repo downloads)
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
            // Prefer .otf or .ttf directory subset up to 24 files so download finishes in seconds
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

    // 3. Fallback: download branch archive zip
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
 */
async function downloadAndExtractExpFamily(familyId) {
    const ep = ensureExpDirs();
    const db = loadExpDb();
    const famIdx = db.families.findIndex((f) => f.id === familyId);
    if (famIdx < 0) return { ok: false, error: "Experimental font not found." };
    const fam = db.families[famIdx];

    if (fam.expStatus === "external_only") {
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
            return { ok: false, error: "No direct archive URL for this external listing." };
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
        expStatus: "downloaded",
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

module.exports = {
    FONTSHUB_CATEGORIES,
    getExpPaths,
    loadExpDb,
    saveExpDb,
    findExpFamilyById,
    clearExpSandbox,
    getExpStats,
    syncFondFontSample,
    syncFontsHubSample,
    downloadAndExtractExpFamily,
};
