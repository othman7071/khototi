const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { pathToFileURL } = require("url");
const paths = require("./paths");
const { loadConfig, loadVaultDb, saveVaultDb } = require("./vaultStore");
const { parseFontFile } = require("./fontParser");
const { extractFontArchiveWithMedia } = require("./archiveExtractor");
const { activateFontFaces, getActivationStatusMap } = require("./adobeBridge");
const visualMatcher = require("../shared/visualDescriptor");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CONTRAST_NAMES = ["", "low", "medium", "high"];
const WIDTH_NAMES = ["", "condensed", "normal", "extended"];

// Phase M0 — v2 Canonical Taxonomy & Normalization Helpers (docs/metadata/README.md Section 5 & 6.4)
const CATEGORY_ALIAS_MAP = {
    "sans": "Sans Serif",
    "sans-serif": "Sans Serif",
    "sans serif": "Sans Serif",
    "serif": "Serif",
    "slab": "Slab Serif",
    "slab-serif": "Slab Serif",
    "slab serif": "Slab Serif",
    "display": "Display",
    "decorative": "Display",
    "script": "Script",
    "calligraphy": "Script",
    "handwritten": "Handwritten",
    "handwriting": "Handwritten",
    "brush": "Handwritten",
    "mono": "Monospace",
    "monospace": "Monospace",
    "code": "Monospace",
    "blackletter": "Blackletter",
    "gothic": "Blackletter",
    "symbol": "Symbol & Icon",
    "symbols": "Symbol & Icon",
    "icon": "Symbol & Icon",
    "icons": "Symbol & Icon",
    "dingbat": "Symbol & Icon",
    "dingbats": "Symbol & Icon",
    "ornament": "Symbol & Icon",
    "symbol & icon": "Symbol & Icon",
};

const ARABIC_STYLE_ALIAS_MAP = {
    "naskh": "naskh",
    "نسخ": "naskh",
    "modern-sans": "modern-sans",
    "modern sans": "modern-sans",
    "هندسي": "modern-sans",
    "geometric": "modern-sans",
    "عصري مبسط": "modern-sans",
    "kufi": "kufi",
    "kufic": "kufi",
    "كوفي": "kufi",
    "ruqah": "ruqah",
    "ruqaa": "ruqah",
    "ruq'ah": "ruqah",
    "رقعة": "ruqah",
    "thuluth": "thuluth",
    "ثلث": "thuluth",
    "diwani": "diwani",
    "ديواني": "diwani",
    "nastaliq": "nastaliq",
    "نستعليق": "nastaliq",
    "maghribi": "maghribi",
    "مغربي": "maghribi",
    "freehand": "freehand",
    "handwritten": "freehand",
    "brush": "freehand",
    "حر": "freehand",
    "حر ويدوي": "freehand",
    "display-arabic": "display-arabic",
    "display": "display-arabic",
    "عناوين": "display-arabic",
    "عناوين وزخرفي": "display-arabic",
};

const ARABIC_TECH_FLAG_SPECS = [
    ["hasWorkingTashkeel", "tashkeel"],
    ["hasKashida", "kashida"],
    ["supportsPersian", "persian"],
    ["supportsUrdu", "urdu"],
    ["supportsKurdish", "kurdish"],
    ["hasArabicNumerals", "arnum"],
    ["isBilingualBalanced", "balanced"],
];
const VALID_ARABIC_TECH_SET = new Set(ARABIC_TECH_FLAG_SPECS.map(([, token]) => token));

function normalizeCategories(rawList) {
    if (!Array.isArray(rawList) || rawList.length === 0) return [];
    const out = [];
    const seen = new Set();
    for (const raw of rawList) {
        const key = String(raw || "").trim().toLowerCase();
        if (!key || key === "variable") continue;
        const canonical = CATEGORY_ALIAS_MAP[key];
        if (canonical && !seen.has(canonical)) {
            seen.add(canonical);
            out.push(canonical);
        }
    }
    return out;
}

function normalizeArabicStyles(rawList, supportsArabic) {
    if (!supportsArabic || !Array.isArray(rawList) || rawList.length === 0) return [];
    const out = [];
    const seen = new Set();
    for (const raw of rawList) {
        const key = String(raw || "").trim().toLowerCase();
        if (!key) continue;
        const slug = ARABIC_STYLE_ALIAS_MAP[key];
        if (slug && !seen.has(slug)) {
            seen.add(slug);
            out.push(slug);
        }
    }
    return out;
}

function extractArabicTechFlags(f, supportsArabic) {
    if (!supportsArabic || !f) return [];
    const out = [];
    const seen = new Set();
    for (const [field, token] of ARABIC_TECH_FLAG_SPECS) {
        if (f[field]) {
            seen.add(token);
            out.push(token);
        }
    }
    if (Array.isArray(f.arTech)) {
        for (const raw of f.arTech) {
            const token = String(raw || "").trim().toLowerCase();
            if (VALID_ARABIC_TECH_SET.has(token) && !seen.has(token)) {
                seen.add(token);
                out.push(token);
            }
        }
    }
    return out;
}

function normalizeXHeightBucket(xHeight, xHeightRatio) {
    const xhNum = Number(xHeight);
    if (xhNum === 1 || xhNum === 2 || xhNum === 3) return xhNum;
    const ratio = (typeof xHeightRatio === "number" && Number.isFinite(xHeightRatio) && xHeightRatio > 0 && xHeightRatio < 1)
        ? xHeightRatio
        : (Number.isFinite(xhNum) && xhNum > 0 && xhNum < 1 ? xhNum : 0);
    if (ratio > 0) {
        if (ratio < 0.48) return 1;
        if (ratio <= 0.54) return 2;
        return 3;
    }
    return 0;
}

let memoryCache = null;

function toFileUrl(absPath) {
    if (!absPath) return "";
    try {
        return pathToFileURL(absPath).href;
    } catch {
        return `file:///${String(absPath).replace(/\\/g, "/")}`;
    }
}

function getLocalDevSnapshotsDir() {
    if (process.env.FONT_VAULT_DISABLE_LOCAL_SNAPSHOTS === "1") {
        return null;
    }
    const candidates = [
        path.resolve(__dirname, "../../../vault_snapshots"),
        process.resourcesPath ? path.join(process.resourcesPath, "vault_snapshots") : "",
    ].filter(Boolean);
    for (const dir of candidates) {
        if (fs.existsSync(path.join(dir, "manifest.json"))) {
            return dir;
        }
    }
    return null;
}

function getSnapshotDirs() {
    const vp = paths.getPaths();
    const cacheDir = path.join(vp.VAULT_DATA_DIR, "snapshot_cache");
    const thumbsCacheDir = path.join(cacheDir, "thumbs");
    const previewsCacheDir = path.join(cacheDir, "previews");
    const v8FontsDir = path.join(vp.VAULT_DATA_DIR, "v8_fonts");
    const v8ArchivesDir = path.join(vp.VAULT_DATA_DIR, "v8_archives");
    const v8DownloadStateFile = path.join(vp.VAULT_DATA_DIR, "v8_downloads_state.json");
    const localDevDir = getLocalDevSnapshotsDir();
    paths.ensureDir(cacheDir);
    paths.ensureDir(thumbsCacheDir);
    paths.ensureDir(previewsCacheDir);
    paths.ensureDir(v8FontsDir);
    paths.ensureDir(v8ArchivesDir);
    return {
        cacheDir,
        thumbsCacheDir,
        previewsCacheDir,
        v8FontsDir,
        v8ArchivesDir,
        v8DownloadStateFile,
        localDevDir,
    };
}

function loadDownloadsState() {
    const { v8DownloadStateFile } = getSnapshotDirs();
    if (!fs.existsSync(v8DownloadStateFile)) return {};
    try {
        return JSON.parse(fs.readFileSync(v8DownloadStateFile, "utf8")) || {};
    } catch {
        return {};
    }
}

function saveDownloadsState(mapObj) {
    const { v8DownloadStateFile } = getSnapshotDirs();
    const tmp = `${v8DownloadStateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(mapObj || {}, null, 2), "utf8");
    fs.renameSync(tmp, v8DownloadStateFile);
}

function readJsonOrGzip(filePath) {
    if (!filePath || !fs.existsSync(filePath)) return null;
    try {
        const raw = fs.readFileSync(filePath);
        if (filePath.endsWith(".gz")) {
            return JSON.parse(zlib.gunzipSync(raw).toString("utf8"));
        }
        return JSON.parse(raw.toString("utf8"));
    } catch {
        return null;
    }
}

const DEFAULT_R2_SNAPSHOT_URL = "https://pub-8e6672a32a1c4bd0a685fdab126b8148.r2.dev/snapshots/v8";

function getConfiguredSnapshotBaseUrl() {
    try {
        const envUrl = String(process.env.FONT_VAULT_SNAPSHOT_URL || "").trim();
        if (envUrl) return envUrl.replace(/\/+$/, "");
        const cfg = loadConfig();
        const u = String(cfg.snapshotBaseUrl || cfg.settings?.snapshotBaseUrl || "").trim();
        return u ? u.replace(/\/+$/, "") : DEFAULT_R2_SNAPSHOT_URL;
    } catch {
        return DEFAULT_R2_SNAPSHOT_URL;
    }
}

function resolveSnapshotSourceDir() {
    const { cacheDir, localDevDir } = getSnapshotDirs();
    const cachedManifestPath = path.join(cacheDir, "manifest.json");
    const localManifestPath = localDevDir ? path.join(localDevDir, "manifest.json") : "";

    let cachedManifest = null;
    let localManifest = null;
    try { if (fs.existsSync(cachedManifestPath)) cachedManifest = JSON.parse(fs.readFileSync(cachedManifestPath, "utf8")); } catch {}
    try { if (localManifestPath && fs.existsSync(localManifestPath)) localManifest = JSON.parse(fs.readFileSync(localManifestPath, "utf8")); } catch {}

    const cachedComplete = cachedManifest && fs.existsSync(path.join(cacheDir, "catalog_master.json.gz"));
    if (cachedComplete && (!localManifest || String(cachedManifest.generatedAt || "") >= String(localManifest.generatedAt || ""))) {
        return { sourceDir: cacheDir, manifest: cachedManifest, mode: "cache" };
    }
    if (localManifest && fs.existsSync(path.join(localDevDir, "catalog_master.json.gz"))) {
        return { sourceDir: localDevDir, manifest: localManifest, mode: "local" };
    }
    return { sourceDir: null, manifest: null, mode: "none" };
}

function resolveOptionalSnapshotFile(relName) {
    const clean = String(relName || "").replace(/^[/\\]+/, "").trim();
    if (!clean || clean.includes("..")) return null;

    const dirs = getSnapshotDirs();
    const candidates = [];
    const seen = new Set();
    const pushDir = (d) => {
        if (!d) return;
        const resolvedDir = path.resolve(d);
        const key = resolvedDir.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push(resolvedDir);
    };

    if (memoryCache?.sourceDir) {
        pushDir(memoryCache.sourceDir);
    } else {
        const resolved = resolveSnapshotSourceDir();
        if (resolved?.sourceDir) pushDir(resolved.sourceDir);
    }
    pushDir(dirs.cacheDir);
    if (dirs.localDevDir) pushDir(dirs.localDevDir);

    for (const dir of candidates) {
        const full = path.resolve(dir, clean);
        const rel = path.relative(dir, full);
        if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
        try {
            if (fs.existsSync(full) && fs.statSync(full).isFile()) {
                return full;
            }
        } catch {}
    }
    return null;
}

function buildFileSet(dirPath) {
    const set = new Set();
    if (!dirPath || !fs.existsSync(dirPath)) return set;
    try {
        for (const name of fs.readdirSync(dirPath)) {
            set.add(name);
        }
    } catch {}
    return set;
}

function invalidateSnapshotCache() {
    memoryCache = null;
}

function loadSnapshotData(forceReload = false, _didRecoverCorruptCache = false) {
    if (memoryCache && !forceReload) return memoryCache;

    const dirs = getSnapshotDirs();
    const resolved = resolveSnapshotSourceDir();
    if (!resolved.sourceDir || !resolved.manifest) {
        return null;
    }

    const { sourceDir, manifest, mode } = resolved;
    const baseUrl = getConfiguredSnapshotBaseUrl();

    const catalogRaw = readJsonOrGzip(path.join(sourceDir, "catalog_master.json.gz"));
    if (!catalogRaw || !Array.isArray(catalogRaw.fonts)) {
        if (mode === "cache" && !_didRecoverCorruptCache) {
            try {
                const corruptCatalog = path.join(dirs.cacheDir, "catalog_master.json.gz");
                const corruptManifest = path.join(dirs.cacheDir, "manifest.json");
                if (fs.existsSync(corruptCatalog)) fs.unlinkSync(corruptCatalog);
                if (fs.existsSync(corruptManifest)) fs.unlinkSync(corruptManifest);
            } catch {}
            memoryCache = null;
            return loadSnapshotData(true, true);
        }
        return null;
    }
    const popRaw = readJsonOrGzip(path.join(sourceDir, "popularity_and_packs.json.gz"));
    const foundryRaw = readJsonOrGzip(path.join(sourceDir, "foundry_db.json.gz"));
    const postersRaw = readJsonOrGzip(path.join(sourceDir, "posters_index.json.gz"));
    const postersIndex = postersRaw && typeof postersRaw.posters === "object" && postersRaw.posters ? postersRaw.posters : {};

    const thumbFilesCache = buildFileSet(dirs.thumbsCacheDir);
    const thumbFilesLocal = dirs.localDevDir ? buildFileSet(path.join(dirs.localDevDir, "thumbs")) : new Set();
    const previewFilesCache = buildFileSet(dirs.previewsCacheDir);
    const previewFilesLocal = dirs.localDevDir ? buildFileSet(path.join(dirs.localDevDir, "previews")) : new Set();

    const localThumbsUrlPrefix = dirs.localDevDir ? toFileUrl(path.join(dirs.localDevDir, "thumbs")) + "/" : "";
    const cacheThumbsUrlPrefix = toFileUrl(dirs.thumbsCacheDir) + "/";
    const localPreviewsUrlPrefix = dirs.localDevDir ? toFileUrl(path.join(dirs.localDevDir, "previews")) + "/" : "";
    const cachePreviewsUrlPrefix = toFileUrl(dirs.previewsCacheDir) + "/";

    const resolvePreviewUrl = (relOrUrl) => {
        if (!relOrUrl) return "";
        if (/^https?:\/\//i.test(relOrUrl)) return relOrUrl;
        const baseName = path.basename(relOrUrl);
        if (previewFilesCache.has(baseName)) return cachePreviewsUrlPrefix + baseName;
        if (previewFilesLocal.has(baseName)) return localPreviewsUrlPrefix + baseName;
        if (baseUrl) return `${baseUrl}/${relOrUrl.replace(/^\/+/, "")}`;
        return "";
    };

    const canonicalById = new Map();
    const rawFonts = Array.isArray(catalogRaw?.fonts) ? catalogRaw.fonts : [];
    for (const f of rawFonts) {
        if (!f || !f.canonicalId) continue;

        let thumbUrl = "";
        if (f.thumbHash) {
            const fname = `${f.thumbHash}.webp`;
            if (thumbFilesCache.has(fname)) thumbUrl = cacheThumbsUrlPrefix + fname;
            else if (thumbFilesLocal.has(fname)) thumbUrl = localThumbsUrlPrefix + fname;
            else if (baseUrl) thumbUrl = `${baseUrl}/thumbs/${fname}`;
        }
        if (!thumbUrl && f.posterUrlFallback) {
            thumbUrl = f.posterUrlFallback;
        }

        const previewUrl = resolvePreviewUrl(f.previewWoff2);

        canonicalById.set(f.canonicalId, {
            ...f,
            _thumbUrl: thumbUrl,
            _previewUrl: previewUrl,
        });
    }

    memoryCache = {
        mode,
        sourceDir,
        baseUrl,
        manifest,
        popularity: popRaw || { shelves: {}, packs: [] },
        foundryDb: foundryRaw || { totalFoundries: 0, foundries: [] },
        postersIndex,
        canonicalById,
        resolvePreviewUrl,
    };
    return memoryCache;
}

function inferWeightFromPreviewPath(relOrUrl) {
    if (!relOrUrl) return 0;
    const m = String(relOrUrl).match(/-(\d{2,4})-[a-z0-9_]+\.woff2(?:\?.*)?$/i);
    if (!m) return 0;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 && n <= 1000 ? n : 0;
}

function pickWeightManifestPreviews(f) {
    const wm = Array.isArray(f?.weightManifest) ? f.weightManifest : [];
    let bestLight = null;
    let bestReg = null;
    let bestBold = null;
    let matchedPrimary = null;

    const isItalicEntry = (w) => /italic|oblique/i.test(`${w?.style || ""} ${w?.previewWoff2 || ""}`);
    const isBetter = (cur, cand, target, preferInRange) => {
        if (!cur) return true;
        const curIt = isItalicEntry(cur);
        const candIt = isItalicEntry(cand);
        if (curIt !== candIt) return !candIt;
        const cw = Number(cur.weight || 400);
        const nw = Number(cand.weight || 400);
        if (preferInRange) {
            const cIn = preferInRange(cw);
            const nIn = preferInRange(nw);
            if (cIn !== nIn) return nIn;
        }
        const cd = Math.abs(cw - target);
        const nd = Math.abs(nw - target);
        if (nd !== cd) return nd < cd;
        return nw > cw;
    };

    for (const w of wm) {
        if (!w || !w.previewWoff2) continue;
        if (f.previewWoff2 && w.previewWoff2 === f.previewWoff2) {
            matchedPrimary = w;
        }
        const wt = Number(w.weight || 0) || inferWeightFromPreviewPath(w.previewWoff2) || 400;
        if (wt <= 350) {
            if (isBetter(bestLight, { ...w, weight: wt }, 300)) bestLight = { ...w, weight: wt };
        } else if (wt < 600) {
            if (isBetter(bestReg, { ...w, weight: wt }, 400)) bestReg = { ...w, weight: wt };
        }
        if (wt >= 600) {
            if (isBetter(bestBold, { ...w, weight: wt }, 700, (x) => x >= 700 && x <= 800)) {
                bestBold = { ...w, weight: wt };
            }
        }
    }

    const primaryWeightRaw = matchedPrimary
        ? (Number(matchedPrimary.weight || 0) || inferWeightFromPreviewPath(matchedPrimary.previewWoff2) || 400)
        : (inferWeightFromPreviewPath(f?.previewWoff2) || 400);

    let primaryRel = f?.previewWoff2 || "";
    let primaryWeight = primaryWeightRaw;
    if ((!primaryRel || primaryWeightRaw <= 350 || primaryWeightRaw >= 600) && bestReg) {
        primaryRel = bestReg.previewWoff2;
        primaryWeight = bestReg.weight;
    }

    return {
        primaryRel,
        primaryWeight: Number.isFinite(primaryWeight) && primaryWeight > 0 && primaryWeight <= 1000 ? primaryWeight : 400,
        lightRel: bestLight?.previewWoff2 || "",
        lightWeight: bestLight?.weight || 0,
        boldRel: bestBold?.previewWoff2 || "",
        boldWeight: bestBold?.weight || 0,
    };
}

function cleanFoundryName(raw) {
    let s = String(raw || "").trim();
    if (!s) return "";
    // Strip parenthetical emails/URLs such as "(info@indiantypefoundry.com)" or "(weknow.deviantart.com)"
    s = s.replace(/\s*\([^)]*(?:@|https?:\/\/|www\.|\.(?:com|net|org|io|co|de|fr|uk|ru|jp|cn|me|tv|cc)\b)[^)]*\)/gi, "").trim();
    // Strip bare trailing email or URL
    s = s.replace(/\s+(?:https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+)$/gi, "").trim();
    return s;
}

function projectSnapshotFontForRenderer(f, dlRec = null, localMatch = null) {
    const scripts = Array.isArray(f.scripts) ? f.scripts : [];
    const hasAr = scripts.some((s) => /arab/i.test(s));
    const hasEn = scripts.some((s) => /latin/i.test(s));
    const scriptBadge = hasAr && hasEn ? "AR/EN" : hasAr ? "AR" : "EN";

    const normCategories = normalizeCategories(f.categories);
    const normArabicStyles = normalizeArabicStyles(f.arabicStyles, hasAr);
    const arabicTechFlags = extractArabicTechFlags(f, hasAr);
    const xHeightBucket = normalizeXHeightBucket(f.xHeight, f.xHeightRatio);

    const styleTokens = new Set();
    for (const c of normCategories) styleTokens.add(c);
    for (const a of normArabicStyles) styleTokens.add(a);

    const contrastNum = Number(f.contrast || 0);
    const widthNum = Number(f.widthMin || 2);
    // All saved local thumbnails turned off except Telegram fonts (handled in renderer).
    // Snapshot catalog fonts rely exclusively on lazy client-side font promo poster fetching.
    const thumbs = [];

    const inferStyleFromFace = (fc, famName) => {
        const rawStyle = String(fc?.style || "").trim();
        const psOrFile = String(fc?.ps || path.basename(fc?.file_path || "", path.extname(fc?.file_path || "")) || "");
        if (rawStyle && (!/^regular$/i.test(rawStyle) || (Number(fc?.weightClass || 400) === 400 && !/italic|oblique/i.test(psOrFile)))) {
            return rawStyle;
        }
        const m = psOrFile.match(/[-_]([^-_]+)$/);
        if (m && m[1]) {
            const clean = m[1]
                .replace(/([a-z])([A-Z])/g, "$1 $2")
                .replace(/\b(ttf|otf|woff2?)\b/gi, "")
                .trim();
            if (clean && clean.toLowerCase() !== String(famName || "").toLowerCase()) return clean;
        }
        return rawStyle || "Regular";
    };

    const dedupeFaces = (rawList) => {
        const seen = new Set();
        const out = [];
        for (const fc of rawList) {
            const st = inferStyleFromFace(fc, f.family);
            const wc = Number(fc.weightClass || 400);
            const key = `${st.toLowerCase()}|${wc}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ ...fc, style: st });
        }
        return out;
    };

    let faces = null;
    if (dlRec?.faces?.length) {
        faces = dedupeFaces(dlRec.faces);
    } else if (localMatch?.faces?.length) {
        faces = dedupeFaces(localMatch.faces);
    } else if (Array.isArray(f.weightManifest) && f.weightManifest.length > 0) {
        const fallbackPreview = f._previewUrl || "";
        const resolver = memoryCache?.resolvePreviewUrl;
        faces = f.weightManifest.map((wm) => {
            const ownPreview = wm.previewWoff2 && resolver ? resolver(wm.previewWoff2) : "";
            return {
                ps: `${f.slug}-${wm.weight || 400}`,
                style: wm.style || "Regular",
                weightClass: Number(wm.weight || 400),
                opticalWeight: Number(wm.weight || 400),
                file_path: ownPreview,
                isPreviewReady: Boolean(ownPreview),
            };
        });
        if (!faces.some((fc) => fc.file_path) && fallbackPreview) {
            const reg = faces.find((fc) => /^(regular|normal|roman)$/i.test(fc.style || "")) || faces[0];
            if (reg) {
                reg.file_path = fallbackPreview;
                reg.isPreviewReady = true;
            }
        }
    } else if (f._previewUrl) {
        faces = [
            {
                ps: f.slug,
                style: "Regular",
                weightClass: f.weightMin || 400,
                opticalWeight: f.weightMin || 400,
                file_path: f._previewUrl,
            },
        ];
    } else {
        faces = [{ ps: f.slug, style: "Regular", weightClass: f.weightMin || 400 }];
    }

    const isDownloadedLocal = Boolean(dlRec?.faces?.length || localMatch?.faces?.length);
    const pvm = pickWeightManifestPreviews(f);
    const previewResolver = memoryCache?.resolvePreviewUrl;

    return {
        id: `v8_${f.canonicalId}`,
        canonicalId: f.canonicalId,
        isSnapshotCatalog: true,
        localVaultId: localMatch?.id || dlRec?.vaultFamilyId || null,
        downloaded: Boolean(dlRec?.faces?.length || localMatch?.faces?.length),
        family: f.family,
        postscript: faces[0]?.ps || f.slug,
        slug: f.slug,
        foundry: cleanFoundryName(f.foundry || ""),
        foundryTier: Number(f.foundryTier || 0),
        verifiedFoundry: Boolean(f.verifiedFoundry),
        foundrySource: f.foundrySource || "",
        foundryUrl: f.foundryUrl || "",
        behanceUrl: f.behanceUrl || "",
        fontsInUseCount: Number(f.fontsInUseCount || 0),
        fontsInUseUrl: f.fontsInUseUrl || "",
        designer: f.designer || "",
        fontDescription: f.fontDescription || "",
        script: scriptBadge,
        supports_arabic: hasAr,
        scripts,
        languages: Array.isArray(f.languages) ? f.languages : [],
        categories: normCategories,
        arabicStyles: normArabicStyles,
        arabicTechFlags,
        subStyle: f.subStyle || null,
        styles: Array.from(styleTokens),
        stylesCount: Boolean(f.isVariable || (faces || []).some((fc) => fc.isVariable))
            ? Math.max(Array.isArray(faces) ? faces.length : 0, Number(f.stylesCount || 1))
            : (Array.isArray(faces) && faces.length > 0 ? faces.length : Number(f.stylesCount || 1)),
        isVariable: Boolean(f.isVariable || (faces || []).some((fc) => fc.isVariable)),
        weightMin: Number(f.weightMin || 400),
        weightMax: Number(f.weightMax || f.weightMin || 400),
        weightClass: Number(f.weightMin || 400),
        opticalWeight: Number(f.visualWeight || f.weightMin || 400),
        visualWeight: typeof f.visualWeight === "number" && Number.isFinite(f.visualWeight) ? Math.round(f.visualWeight) : null,
        widthMin: Number(f.widthMin || 2),
        widthMax: Number(f.widthMax || f.widthMin || 2),
        widthProportion: WIDTH_NAMES[widthNum] || "normal",
        xHeight: xHeightBucket,
        xHeightRatio: typeof f.xHeightRatio === "number" && Number.isFinite(f.xHeightRatio) ? f.xHeightRatio : null,
        xHeightBasis: f.xHeightBasis || null,
        contrastNum,
        contrast: CONTRAST_NAMES[contrastNum] || "medium",
        contrastRatio: typeof f.contrastRatio === "number" && Number.isFinite(f.contrastRatio) ? f.contrastRatio : null,
        hasItalic: Boolean(f.hasItalic),
        hasBackslant: Boolean(f.hasBackslant),
        isColor: Boolean(f.isColor),
        capsOnly: Boolean(f.capsOnly),
        isBrokenOrSymbol: Boolean(f.isBrokenOrSymbol),
        hasTashkeel: hasAr && Boolean(f.hasTashkeel || f.hasTashkeelGlyphs),
        hasWorkingTashkeel: hasAr && Boolean(f.hasWorkingTashkeel),
        hasKashida: hasAr && Boolean(f.hasKashida),
        supportsPersian: hasAr && Boolean(f.supportsPersian),
        supportsUrdu: hasAr && Boolean(f.supportsUrdu),
        supportsKurdish: hasAr && Boolean(f.supportsKurdish),
        hasArabicNumerals: hasAr && Boolean(f.hasArabicNumerals),
        isBilingualBalanced: hasAr && Boolean(f.isBilingualBalanced),
        capabilities: {
            isVariable: Boolean(f.isVariable),
            hasItalic: Boolean(f.hasItalic),
            supportsTashkeel: hasAr && Boolean(f.hasWorkingTashkeel || f.hasTashkeel),
            hasWorkingTashkeel: hasAr && Boolean(f.hasWorkingTashkeel),
            hasKashida: hasAr && Boolean(f.hasKashida),
            supportsPersian: hasAr && Boolean(f.supportsPersian),
            supportsUrdu: hasAr && Boolean(f.supportsUrdu),
            supportsKurdish: hasAr && Boolean(f.supportsKurdish),
            supportsArabicIndicNumerals: hasAr && Boolean(f.hasArabicNumerals),
            isBilingualBalanced: hasAr && Boolean(f.isBilingualBalanced),
        },
        features: Array.isArray(f.features) ? f.features : [],
        tags: Array.isArray(f.tags) ? f.tags : [],
        popularity: f.popularity || { score: 0, trendingScore: 0, badges: [] },
        releaseYear: Number(f.popularity?.releaseYear || f.releaseYear || 0) || 0,
        thumbnails: thumbs,
        previewWoff2Url: isDownloadedLocal ? "" : ((pvm.primaryRel && previewResolver ? previewResolver(pvm.primaryRel) : "") || f._previewUrl || ""),
        previewLightUrl: isDownloadedLocal ? "" : (pvm.lightRel && previewResolver ? previewResolver(pvm.lightRel) : ""),
        previewBoldUrl: isDownloadedLocal ? "" : (pvm.boldRel && previewResolver ? previewResolver(pvm.boldRel) : ""),
        previewWeight: pvm.primaryWeight || 400,
        weightManifest: Array.isArray(f.weightManifest) ? f.weightManifest : [],
        mirrors: Array.isArray(f.mirrors) ? f.mirrors : [],
        faces,
        glyphSample: dlRec?.glyphSample || localMatch?.glyphSample || null,
        source: "snapshot_v8",
    };
}

function getDiscoverBootPayload() {
    const snap = loadSnapshotData(false);
    if (!snap) {
        return {
            ok: false,
            error: "No Phase 1 snapshot found locally or cached yet.",
            manifest: null,
            popularity: { shelves: {}, packs: [] },
            featuredFonts: [],
        };
    }

    const db = loadVaultDb();
    const downloadsState = loadDownloadsState();
    const localByNormName = new Map();
    for (const lf of db.families || []) {
        const key = String(lf.family || "").trim().toLowerCase();
        if (key && !localByNormName.has(key)) localByNormName.set(key, lf);
    }

    const featuredIds = new Set();
    for (const pk of snap.popularity?.packs || []) {
        for (const id of pk.fontIds || []) featuredIds.add(id);
    }
    for (const arr of Object.values(snap.popularity?.shelves || {})) {
        if (Array.isArray(arr)) {
            for (const id of arr.slice(0, 30)) featuredIds.add(id);
        }
    }

    const featuredFonts = [];
    for (const cid of featuredIds) {
        const f = snap.canonicalById.get(cid);
        if (!f) continue;
        const dlRec = downloadsState[f.canonicalId] || null;
        const localMatch = localByNormName.get(String(f.family || "").trim().toLowerCase()) || null;
        featuredFonts.push(projectSnapshotFontForRenderer(f, dlRec, localMatch));
    }

    return {
        ok: true,
        mode: snap.baseUrl ? "r2" : snap.mode,
        snapshotBaseUrl: snap.baseUrl,
        manifest: snap.manifest,
        popularity: snap.popularity,
        featuredFonts,
    };
}

let cachedSlimJsonPayload = null;

function getSlimCatalogIndexJson(forceRebuild = false) {
    const snap = loadSnapshotData(false);
    if (!snap) {
        return { ok: false, error: "No Phase 1 snapshot found locally or cached yet." };
    }
    if (cachedSlimJsonPayload && !forceRebuild && cachedSlimJsonPayload.snapshotId === snap.manifest?.snapshotId) {
        return cachedSlimJsonPayload;
    }

    const dirs = getSnapshotDirs();
    const localThumbsPrefix = dirs.localDevDir ? toFileUrl(path.join(dirs.localDevDir, "thumbs")) + "/" : "";
    const cacheThumbsPrefix = toFileUrl(dirs.thumbsCacheDir) + "/";
    const localPreviewsPrefix = dirs.localDevDir ? toFileUrl(path.join(dirs.localDevDir, "previews")) + "/" : "";
    const cachePreviewsPrefix = toFileUrl(dirs.previewsCacheDir) + "/";
    const r2ThumbsPrefix = snap.baseUrl ? `${snap.baseUrl}/thumbs/` : "";
    const r2PreviewsPrefix = snap.baseUrl ? `${snap.baseUrl}/previews/` : "";

    const encodePreviewRef = (rawUrlOrRel) => {
        if (!rawUrlOrRel) return "";
        const resolved = /^https?:\/\/|^file:\/\//i.test(rawUrlOrRel)
            ? rawUrlOrRel
            : (snap.resolvePreviewUrl ? snap.resolvePreviewUrl(rawUrlOrRel) : rawUrlOrRel);
        if (!resolved) return "";
        if (localPreviewsPrefix && resolved.startsWith(localPreviewsPrefix)) return "L:" + resolved.slice(localPreviewsPrefix.length);
        if (cachePreviewsPrefix && resolved.startsWith(cachePreviewsPrefix)) return "C:" + resolved.slice(cachePreviewsPrefix.length);
        if (r2PreviewsPrefix && resolved.startsWith(r2PreviewsPrefix)) return "R:" + resolved.slice(r2PreviewsPrefix.length);
        return resolved;
    };

    const downloadsState = loadDownloadsState();
    const rows = [];
    for (const f of snap.canonicalById.values()) {
        const dlRec = downloadsState[f.canonicalId] || null;
        // Snapshot .webp thumbnails disabled for now — only use client-side poster fetching
        const thumbRef = "";
        const pvm = pickWeightManifestPreviews(f);
        const previewRef = encodePreviewRef(pvm.primaryRel || f._previewUrl || "");
        const previewLightRef = encodePreviewRef(pvm.lightRel);
        const previewBoldRef = encodePreviewRef(pvm.boldRel);

        const hasDirect = Array.isArray(f.mirrors) && f.mirrors.some((m) => m.downloadType === "direct_archive" && m.url);
        const hasAr = Array.isArray(f.scripts) && f.scripts.some((s) => /arab/i.test(s));
        const normCats = normalizeCategories(f.categories);
        const normArStyles = normalizeArabicStyles(f.arabicStyles, hasAr);
        const arTech = extractArabicTechFlags(f, hasAr);
        const xhBucket = normalizeXHeightBucket(f.xHeight, f.xHeightRatio);
        const wdMin = Number(f.widthMin || 2);
        const wdMax = Number(f.widthMax || wdMin);
        const rowObj = {
            c: f.canonicalId,
            f: f.family,
            s: f.slug,
            fn: cleanFoundryName(f.foundry || ""),
            ft: f.foundryTier || 0,
            vf: f.verifiedFoundry ? 1 : 0,
            fiu: f.fontsInUseCount || 0,
            sc: f.scripts || [],
            lg: f.languages || [],
            ct: normCats,
            ar: normArStyles,
            st: f.isVariable
                ? Math.max(Number(f.stylesCount || 1), Array.isArray(f.weightManifest) ? f.weightManifest.length : 0)
                : ((Array.isArray(f.weightManifest) && f.weightManifest.length > 0) ? f.weightManifest.length : (f.stylesCount || 1)),
            v: f.isVariable ? 1 : 0,
            w0: f.weightMin || 400,
            w1: f.weightMax || f.weightMin || 400,
            wd: wdMin,
            xh: xhBucket,
            cn: Number(f.contrast || 0),
            it: f.hasItalic ? 1 : 0,
            cl: f.isColor ? 1 : 0,
            cp: f.capsOnly ? 1 : 0,
            tk: hasAr && f.hasTashkeel ? 1 : 0,
            nu: hasAr && f.hasArabicNumerals ? 1 : 0,
            fe: f.features || [],
            tg: f.tags || [],
            p: f.popularity?.score || 0,
            tr: f.popularity?.trendingScore || 0,
            fs: f.popularity?.featuredScore ?? f.popularity?.score ?? 0,
            as: f.popularity?.arabicScore ?? 0,
            at: f.popularity?.arabicTrendingScore ?? 0,
            af: f.popularity?.arabicFeaturedScore ?? 0,
            yr: Number(f.popularity?.releaseYear || f.releaseYear || 0) || 0,
            th: thumbRef,
            pv: previewRef,
            dm: hasDirect ? 1 : 0,
            mc: Array.isArray(f.mirrors) ? f.mirrors.length : 0,
            dl: dlRec?.faces?.length ? 1 : 0,
        };
        if (arTech.length > 0) rowObj.arTech = arTech;
        if (previewLightRef) rowObj.pvL = previewLightRef;
        if (previewBoldRef) rowObj.pvB = previewBoldRef;
        if (pvm.primaryWeight && pvm.primaryWeight !== 400) rowObj.pvW = pvm.primaryWeight;
        if (f.subStyle) rowObj.ss = String(f.subStyle);
        if (typeof f.visualWeight === "number" && Number.isFinite(f.visualWeight) && f.visualWeight > 0) {
            rowObj.vw = Math.round(f.visualWeight);
        }
        if (f.isBrokenOrSymbol) rowObj.bs = 1;
        if (wdMax !== wdMin) rowObj.wd1 = wdMax;
        if (typeof f.xHeightRatio === "number" && Number.isFinite(f.xHeightRatio) && f.xHeightRatio > 0) {
            rowObj.xhr = f.xHeightRatio;
        }
        if (f.xHeightBasis) rowObj.xhb = String(f.xHeightBasis);
        if (typeof f.contrastRatio === "number" && Number.isFinite(f.contrastRatio) && f.contrastRatio > 0) {
            rowObj.cnr = f.contrastRatio;
        }
        // Pre-baked posterUrls omitted while client-side poster fetching is active
        rows.push(rowObj);
    }

    const payload = {
        ok: true,
        snapshotId: snap.manifest?.snapshotId || "",
        prefixes: {
            localThumb: localThumbsPrefix,
            cacheThumb: cacheThumbsPrefix,
            r2Thumb: r2ThumbsPrefix,
            localPreview: localPreviewsPrefix,
            cachePreview: cachePreviewsPrefix,
            r2Preview: r2PreviewsPrefix,
        },
        json: JSON.stringify(rows),
    };
    cachedSlimJsonPayload = payload;
    return payload;
}

function getFontDetails(canonicalIdRaw) {
    const canonicalId = String(canonicalIdRaw || "").replace(/^v8_/, "");
    const snap = loadSnapshotData(false);
    if (!snap) return { ok: false, error: "Snapshot not loaded" };
    const f = snap.canonicalById.get(canonicalId);
    if (!f) return { ok: false, error: "Not found" };
    const downloadsState = loadDownloadsState();
    const dlRec = downloadsState[canonicalId] || null;
    const db = loadVaultDb();
    const localMatch = (db.families || []).find(
        (lf) => lf.canonicalId === canonicalId || String(lf.family || "").trim().toLowerCase() === String(f.family || "").trim().toLowerCase()
    ) || null;
    return {
        ok: true,
        family: projectSnapshotFontForRenderer(f, dlRec, localMatch),
    };
}

function getSnapshotBootPayload(opts = {}) {
    const light = Boolean(opts && opts.light);
    const snap = loadSnapshotData(false);
    if (!snap) {
        return {
            ok: false,
            error: "No Phase 1 snapshot found locally or cached yet.",
            manifest: null,
            popularity: { shelves: {}, packs: [] },
            foundries: [],
            catalogFonts: [],
        };
    }
    if (light) {
        return {
            ok: true,
            mode: snap.baseUrl ? "r2" : snap.mode,
            snapshotBaseUrl: snap.baseUrl,
            manifest: snap.manifest,
        };
    }

    const db = loadVaultDb();
    const downloadsState = loadDownloadsState();
    const localByNormName = new Map();
    for (const lf of db.families || []) {
        const key = String(lf.family || "").trim().toLowerCase();
        if (key && !localByNormName.has(key)) localByNormName.set(key, lf);
    }

    const catalogFonts = [];
    for (const f of snap.canonicalById.values()) {
        const dlRec = downloadsState[f.canonicalId] || null;
        const localMatch = localByNormName.get(String(f.family || "").trim().toLowerCase()) || null;
        catalogFonts.push(projectSnapshotFontForRenderer(f, dlRec, localMatch));
    }

    return {
        ok: true,
        mode: snap.baseUrl ? "r2" : snap.mode,
        snapshotBaseUrl: snap.baseUrl,
        manifest: snap.manifest,
        popularity: snap.popularity,
        foundries: snap.foundryDb?.foundries || [],
        catalogFonts,
    };
}

async function fetchUrlBuffer(url, timeoutMs = 45000, opts = {}) {
    const { headers = {}, referer = "", acceptStatuses = null } = opts || {};
    const reqHeaders = {
        "User-Agent": USER_AGENT,
        Accept: "*/*",
        ...(referer ? { Referer: referer } : {}),
        ...headers,
    };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
        let res = null;
        if (process.versions && process.versions.electron) {
            try {
                const electron = require("electron");
                if (electron?.app?.isReady?.() && typeof electron?.session?.defaultSession?.fetch === "function") {
                    res = await electron.session.defaultSession.fetch(url, {
                        redirect: "follow",
                        signal: ac.signal,
                        headers: reqHeaders,
                    });
                }
            } catch (err) {
                if (ac.signal.aborted) throw err;
                res = null;
            }
        }
        if (!res) {
            res = await fetch(url, {
                redirect: "follow",
                signal: ac.signal,
                headers: reqHeaders,
            });
        }
        const isAccepted = Array.isArray(acceptStatuses) && acceptStatuses.includes(res.status);
        if (!res.ok && !isAccepted) {
            throw new Error(`HTTP ${res.status}`);
        }
        const contentType = String(res.headers.get("content-type") || "").toLowerCase();
        const arrBuf = await res.arrayBuffer();
        const buffer = Buffer.from(arrBuf);
        return { status: res.status, ok: res.ok, buffer, contentType, finalUrl: res.url || url };
    } finally {
        clearTimeout(timer);
    }
}

function verifyArchiveBuffer(buffer, contentType = "") {
    if (!buffer || buffer.length < 128) return { valid: false, ext: "", reason: "Empty response" };
    const b0 = buffer[0], b1 = buffer[1], b2 = buffer[2], b3 = buffer[3];
    // HTML error/login/bot page guard
    const headStr = buffer.slice(0, 64).toString("utf8").trimStart().toLowerCase();
    if (contentType.includes("text/html") || headStr.startsWith("<!doctype") || headStr.startsWith("<html") || headStr.startsWith("<script")) {
        return { valid: false, ext: "", reason: "Received HTML challenge/error instead of font archive" };
    }
    if (b0 === 0x50 && b1 === 0x4b) return { valid: true, ext: ".zip" }; // PK..
    if (b0 === 0x52 && b1 === 0x61 && b2 === 0x72 && b3 === 0x21) return { valid: true, ext: ".rar" }; // Rar!
    if (b0 === 0x37 && b1 === 0x7a && b2 === 0xbc && b3 === 0xaf) return { valid: true, ext: ".7z" }; // 7z
    if (b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f) return { valid: true, ext: ".otf" }; // OTTO
    if (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) return { valid: true, ext: ".ttf" }; // TTF
    if (b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65) return { valid: true, ext: ".ttf" }; // Apple TrueType 'true'
    return { valid: false, ext: "", reason: "Unrecognized binary signature" };
}

function escapeRegExp(str) {
    return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sanitizeFontFileName(rawName, fallbackExt = ".ttf") {
    const base = path.basename(String(rawName || "")).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
    if (!base) return `font${fallbackExt}`;
    return base;
}

async function runWithPool(items, concurrency, fn) {
    const results = new Array(items.length);
    let idx = 0;
    const workers = [];
    const n = Math.max(1, Math.min(concurrency, items.length));
    for (let w = 0; w < n; w++) {
        workers.push((async () => {
            while (idx < items.length) {
                const i = idx++;
                results[i] = await fn(items[i], i);
            }
        })());
    }
    await Promise.all(workers);
    return results;
}

async function downloadDirectFontFiles(fileEntries, extractDir) {
    paths.ensureDir(extractDir);
    const usedNames = new Set();
    const planned = fileEntries.map((entry, idx) => {
        const rawRel = String(entry.filename || entry.name || path.basename(String(entry.url || "").split("?")[0]) || `font_${idx}.ttf`);
        const isStatic = /(^|[/\\])static[/\\]/i.test(rawRel);
        let safeBase = sanitizeFontFileName(rawRel);
        if (!/\.(ttf|otf)$/i.test(safeBase)) safeBase += ".ttf";
        let lower = safeBase.toLowerCase();
        if (usedNames.has(lower)) {
            const prefixed = isStatic && !lower.startsWith("static_") ? `static_${safeBase}` : `${idx}_${safeBase}`;
            safeBase = prefixed;
            lower = safeBase.toLowerCase();
        }
        let counter = 1;
        while (usedNames.has(lower)) {
            const ext = path.extname(safeBase);
            const stem = path.basename(safeBase, ext);
            safeBase = `${stem}_${counter++}${ext}`;
            lower = safeBase.toLowerCase();
        }
        usedNames.add(lower);
        return { url: entry.url, outPath: path.join(extractDir, safeBase) };
    });

    const extractedFonts = [];
    await runWithPool(planned, 4, async (item) => {
        const { buffer, contentType } = await fetchUrlBuffer(item.url, 30000);
        const sig = verifyArchiveBuffer(buffer, contentType);
        if (!sig.valid || (sig.ext !== ".ttf" && sig.ext !== ".otf")) {
            return;
        }
        fs.writeFileSync(item.outPath, buffer);
        extractedFonts.push(item.outPath);
    });
    return { extractedFonts, extractedImages: [] };
}

async function downloadGoogleFontsMirror(familyName, mirrorUrl, extractDir) {
    let targetFamily = String(familyName || "").trim();
    if (mirrorUrl) {
        try {
            const u = new URL(mirrorUrl);
            const qp = u.searchParams.get("family");
            if (qp) targetFamily = qp.trim();
        } catch {}
    }
    if (!targetFamily) throw new Error("Missing Google Fonts family name");
    const listUrl = `https://fonts.google.com/download/list?family=${encodeURIComponent(targetFamily)}`;
    const { buffer } = await fetchUrlBuffer(listUrl, 25000);
    const raw = buffer.toString("utf8").replace(/^\)\]\}'\s*/, "");
    const parsed = JSON.parse(raw);
    const refs = Array.isArray(parsed?.manifest?.fileRefs) ? parsed.manifest.fileRefs : [];
    const fontRefs = refs.filter((r) => r?.url && /\.(ttf|otf)$/i.test(String(r.filename || "")));
    if (!fontRefs.length) {
        throw new Error("No downloadable font files in Google Fonts manifest");
    }
    const res = await downloadDirectFontFiles(fontRefs, extractDir);
    if (!res.extractedFonts.length) {
        throw new Error("Downloaded Google Fonts files were invalid");
    }
    return res;
}

function parseGithubRepoSlug(repoUrl) {
    const raw = String(repoUrl || "").trim();
    if (/\.(zip|rar|7z|ttf|otf)(\?|$)/i.test(raw)) return null;
    if (/\/(?:releases\/download|archive|raw|blob)\//i.test(raw)) return null;
    const m = raw.match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?(?:\/(?:tree|releases)[^#?]*)?\/?$/i);
    if (!m) return null;
    return { owner: m[1], repo: m[2] };
}

async function downloadGithubRepoMirror(repoUrl, familyName, extractDir, { allowCodeloadFallback = true } = {}) {
    const slug = parseGithubRepoSlug(repoUrl);
    if (!slug) throw new Error("Invalid GitHub repository URL");
    const { owner, repo } = slug;
    const ghHeaders = { Accept: "application/vnd.github+json" };
    let rateLimited = false;

    // Step 1: Check latest GitHub release assets (prefer desktop TTF/OTF archives)
    try {
        const relRes = await fetchUrlBuffer(
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`,
            12000,
            { headers: ghHeaders, acceptStatuses: [200, 403, 404, 429] }
        );
        if (relRes.status === 403 || relRes.status === 429) {
            rateLimited = true;
        } else if (relRes.status === 200) {
            const rel = JSON.parse(relRes.buffer.toString("utf8"));
            const assets = Array.isArray(rel?.assets) ? rel.assets : [];
            const scoreAsset = (name) => {
                let s = 0;
                if (/\b(otf|ttf)\b|[-_](otf|ttf)\b/i.test(name)) s += 10;
                if (/static|full|desktop|essentials|complete/i.test(name)) s += 5;
                if (/woff2?|webfont|\bweb\b/i.test(name)) s -= 15;
                return s;
            };
            const archAssets = assets
                .filter((a) => a?.browser_download_url && /\.(zip|7z|rar)$/i.test(String(a.name || "")))
                .map((a) => ({ asset: a, score: scoreAsset(String(a.name || "")) }))
                .filter((x) => x.score >= 0)
                .sort((a, b) => b.score - a.score);

            for (const cand of archAssets) {
                try {
                    const dl = await fetchUrlBuffer(cand.asset.browser_download_url, 45000);
                    const sig = verifyArchiveBuffer(dl.buffer, dl.contentType);
                    if (sig.valid) return { buffer: dl.buffer, contentType: dl.contentType };
                } catch {}
            }

            const fontAssets = assets
                .filter((a) => a?.browser_download_url && /\.(ttf|otf)$/i.test(String(a.name || "")))
                .slice(0, 40)
                .map((a) => ({ filename: a.name, url: a.browser_download_url }));
            if (fontAssets.length > 0) {
                const res = await downloadDirectFontFiles(fontAssets, extractDir);
                if (res.extractedFonts.length > 0) return res;
            }
        }
    } catch {}

    // Step 2: Inspect repository tree for desktop .ttf / .otf files
    if (!rateLimited) {
        try {
            const repoRes = await fetchUrlBuffer(
                `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
                12000,
                { headers: ghHeaders, acceptStatuses: [200, 403, 404, 429] }
            );
            if (repoRes.status === 403 || repoRes.status === 429) {
                rateLimited = true;
            } else if (repoRes.status === 200) {
                const repoInfo = JSON.parse(repoRes.buffer.toString("utf8"));
                const defaultBranch = repoInfo?.default_branch || "main";
                const treeRes = await fetchUrlBuffer(
                    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`,
                    15000,
                    { headers: ghHeaders, acceptStatuses: [200, 403, 404, 429] }
                );
                if (treeRes.status === 403 || treeRes.status === 429) {
                    rateLimited = true;
                } else if (treeRes.status === 200) {
                    const tree = JSON.parse(treeRes.buffer.toString("utf8"));
                    const allFonts = (Array.isArray(tree?.tree) ? tree.tree : []).filter(
                        (t) => t?.type === "blob" && t?.path && /\.(ttf|otf)$/i.test(t.path)
                    );
                    const nonDistRe = /(^|\/)(sources?|src|tests?|demos?|samples?|examples?|webfonts?|docs?|__MACOSX)\//i;
                    const distDirRe = /(^|\/)(fonts\/(ttf|otf)|otf|ttf|dist|build|desktop)\//i;
                    let picked = allFonts.filter((t) => !nonDistRe.test(t.path));
                    if (!picked.length) picked = allFonts;
                    const preferredDir = picked.filter((t) => distDirRe.test(t.path));
                    if (preferredDir.length > 0) picked = preferredDir;
                    // Prefer matching family name tokens if multiple unrelated families exist
                    const famTok = String(familyName || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                    if (famTok.length >= 3 && picked.length > 1) {
                        const famMatched = picked.filter((t) =>
                            path.basename(t.path).toLowerCase().replace(/[^a-z0-9]/g, "").includes(famTok)
                        );
                        if (famMatched.length > 0) picked = famMatched;
                    }
                    const entries = picked.slice(0, 40).map((t) => ({
                        filename: path.basename(t.path),
                        url: `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(defaultBranch)}/${t.path.split("/").map(encodeURIComponent).join("/")}`,
                    }));
                    if (entries.length > 0) {
                        const res = await downloadDirectFontFiles(entries, extractDir);
                        if (res.extractedFonts.length > 0) return res;
                    }
                }
            }
        } catch {}
    }

    // Step 3: Codeload fallback only when API is rate-limited and caller allows repo zip
    if (rateLimited && allowCodeloadFallback) {
        const dl = await fetchUrlBuffer(
            `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zip/HEAD`,
            60000
        );
        const sig = verifyArchiveBuffer(dl.buffer, dl.contentType);
        if (sig.valid) return { buffer: dl.buffer, contentType: dl.contentType };
    }

    throw new Error(
        rateLimited
            ? `GitHub API rate limit reached for ${owner}/${repo}`
            : `No downloadable font files found in GitHub repo ${owner}/${repo}`
    );
}

function dedupeFontsourceSubsets(fontsList, canonFont, fontsourceMeta = {}) {
    if (!Array.isArray(fontsList) || fontsList.length <= 1) return fontsList || [];
    const fsId = String(fontsourceMeta?.id || "").trim();
    const defSubset = String(fontsourceMeta?.defSubset || "latin").toLowerCase();
    const isArabic = Array.isArray(canonFont?.scripts) && canonFont.scripts.some((s) => /arab/i.test(String(s || "")));
    const exactRe = fsId
        ? new RegExp(`^${escapeRegExp(fsId)}-([a-z0-9-]+)-(\\d+)-(normal|italic)\\.(ttf|otf)$`, "i")
        : null;
    const genericRe = /^.+?-([a-z0-9-]+)-(\d+)-(normal|italic)\.(ttf|otf)$/i;

    const scoreSubset = (subset) => {
        const s = String(subset || "").toLowerCase();
        if (isArabic) {
            if (s === "arabic") return 100;
            if (s === defSubset) return 80;
            if (s === "latin") return 70;
            if (s === "latin-ext") return 40;
            if (s === "extra") return 10;
            return 30;
        }
        if (s === defSubset) return 100;
        if (s === "latin") return 90;
        if (s === "arabic") return 50;
        if (s === "latin-ext") return 40;
        if (s === "extra") return 10;
        return 30;
    };

    const groups = new Map();
    const unmatched = [];
    for (const fp of fontsList) {
        const base = path.basename(fp);
        const m = (exactRe && base.match(exactRe)) || base.match(genericRe);
        if (!m) {
            unmatched.push(fp);
            continue;
        }
        const subset = m[1].toLowerCase();
        const weight = m[2];
        const style = m[3].toLowerCase();
        const key = `${weight}|${style}`;
        let size = 0;
        try { size = fs.statSync(fp).size || 0; } catch {}
        const candidate = { fp, score: scoreSubset(subset), size };
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(candidate);
    }

    const kept = [...unmatched];
    for (const arr of groups.values()) {
        arr.sort((a, b) => (b.score - a.score) || (b.size - a.size));
        kept.push(arr[0].fp);
        for (let i = 1; i < arr.length; i++) {
            try { if (fs.existsSync(arr[i].fp)) fs.unlinkSync(arr[i].fp); } catch {}
        }
    }
    return kept;
}

async function downloadFontsourceMirror(canonFont, mirror, extractDir) {
    let fsId = "";
    const urlMatch = String(mirror.url || "").match(/\/v1\/(?:fonts\/([^/?#]+)\/download|download\/([^/?#]+))/i);
    if (urlMatch) fsId = urlMatch[1] || urlMatch[2] || "";
    if (!fsId) {
        const pageMatch = String(mirror.pageUrl || "").match(/\/fonts\/([^/?#]+)/i);
        if (pageMatch) fsId = pageMatch[1];
    }
    if (!fsId) throw new Error("Could not determine Fontsource package id");

    let detail = null;
    try {
        const metaRes = await fetchUrlBuffer(`https://api.fontsource.org/v1/fonts/${encodeURIComponent(fsId)}`, 15000);
        detail = JSON.parse(metaRes.buffer.toString("utf8"));
    } catch {}

    // Path 1: Google-backed Fontsource fonts -> full unsubsetted TTFs via Google Fonts manifest
    if (detail?.type === "google" && detail?.family) {
        try {
            const gf = await downloadGoogleFontsMirror(detail.family, "", extractDir);
            if (gf.extractedFonts.length > 0) return gf;
        } catch {}
    }

    // Path 2: GitHub-hosted non-Google Fontsource fonts (e.g., Javidnam) -> full unsubsetted TTFs
    if (detail?.type === "other" && detail?.source && parseGithubRepoSlug(detail.source)) {
        try {
            const gh = await downloadGithubRepoMirror(detail.source, canonFont?.family || detail.family, extractDir, {
                allowCodeloadFallback: false,
            });
            if (gh.extractedFonts?.length > 0 || gh.buffer) return gh;
        } catch {}
    }

    // Path 3: Official Fontsource ZIP endpoint with HTTP 202 polling
    const zipCandidates = [
        `https://api.fontsource.org/v1/download/${encodeURIComponent(fsId)}`,
        `https://cdn.jsdelivr.net/fontsource/fonts/${encodeURIComponent(fsId)}@latest/download.zip`,
    ];
    let lastErr = "Fontsource ZIP unavailable";
    for (const zipUrl of zipCandidates) {
        try {
            for (let attempt = 0; attempt <= 6; attempt++) {
                const res = await fetchUrlBuffer(zipUrl, 45000, { acceptStatuses: [200, 202] });
                if (res.status === 202) {
                    lastErr = "Fontsource archive is still building (HTTP 202)";
                    if (attempt < 6) {
                        await new Promise((r) => setTimeout(r, 1500));
                        continue;
                    }
                    break;
                }
                const sig = verifyArchiveBuffer(res.buffer, res.contentType);
                if (sig.valid) {
                    return {
                        buffer: res.buffer,
                        contentType: res.contentType,
                        fontsourceMeta: { id: fsId, defSubset: detail?.defSubset || "latin" },
                    };
                }
                lastErr = sig.reason;
                break;
            }
        } catch (err) {
            lastErr = err.message;
        }
    }
    throw new Error(lastErr);
}

const vkTopicCache = new Map();
const VK_CACHE_TTL_MS = 15 * 60 * 1000;

function getVkCacheEntry(topicSlug) {
    const now = Date.now();
    const existing = vkTopicCache.get(topicSlug);
    if (existing && now - existing.fetchedAt < VK_CACHE_TTL_MS) {
        return existing;
    }
    const fresh = { count: 0, fetchedAt: now, checkpoints: [] };
    vkTopicCache.set(topicSlug, fresh);
    return fresh;
}

function recordVkCheckpoint(entry, offset, items) {
    if (!items || !items.length) return;
    const firstId = Number(items[0].id || 0);
    const lastId = Number(items[items.length - 1].id || 0);
    if (!firstId || !lastId) return;
    const existingIdx = entry.checkpoints.findIndex((c) => c.offset === offset);
    const cp = { offset, firstId, lastId };
    if (existingIdx >= 0) entry.checkpoints[existingIdx] = cp;
    else {
        entry.checkpoints.push(cp);
        entry.checkpoints.sort((a, b) => a.offset - b.offset);
    }
    entry.fetchedAt = Date.now();
}

async function fetchVkOffsetPage(topicSlug, offset, entry) {
    const safeOffset = Math.max(0, Math.floor(offset));
    const url = `https://vk.ru/${topicSlug}?offset=${safeOffset}`;
    const { buffer } = await fetchUrlBuffer(url, 12000);
    const html = buffer.toString("utf8");
    const m = html.match(/window\.cur\.apiPrefetchCache\s*=\s*(\[\{[\s\S]*?\}\]);/);
    if (!m) return null;
    const cache = JSON.parse(m[1]);
    const cc = cache.find((x) => x.method === "board.getComments");
    const items = Array.isArray(cc?.response?.items) ? cc.response.items : [];
    const count = Number(cc?.response?.count || 0);
    if (count > 0) entry.count = count;
    recordVkCheckpoint(entry, safeOffset, items);
    return { count: entry.count, items };
}

function pickVkDocFromItems(items, targetId, docId) {
    const item = items.find((i) => Number(i.id) === targetId);
    if (!item) return null;
    const docs = (item.attachments || []).filter((a) => a?.type === "doc" && a?.doc?.url);
    if (!docs.length) return null;
    const exact = docId ? docs.find((a) => `${a.doc.owner_id}_${a.doc.id}` === docId) : null;
    const archiveDoc = docs.find((a) => /\.(?:zip|rar|7z|otf|ttf)$/i.test(String(a.doc.title || a.doc.ext || "")));
    return (exact || archiveDoc || docs[0]).doc.url;
}

async function resolveFreshVkDocUrl(pageUrl, oldDocUrl) {
    const m = String(pageUrl || "").match(/(topic-\d+_\d+)\?post=(\d+)/i);
    if (!m) return { ok: false, reason: "Missing VK topic/post URL" };
    const topicSlug = m[1];
    const targetId = Number(m[2]);
    if (!targetId) return { ok: false, reason: "Invalid VK post ID" };
    const docMatch = String(oldDocUrl || "").match(/doc(-?\d+_\d+)/i);
    const docId = docMatch ? docMatch[1] : "";

    const entry = getVkCacheEntry(topicSlug);
    const visitedOffsets = new Set();

    const tryOffset = async (offset) => {
        visitedOffsets.add(offset);
        const page = await fetchVkOffsetPage(topicSlug, offset, entry);
        if (!page || !page.items.length) return { page: null, hit: null, deleted: false };
        const hit = pickVkDocFromItems(page.items, targetId, docId);
        if (hit) return { page, hit, deleted: false };
        const pFirst = Number(page.items[0].id || 0);
        const pLast = Number(page.items[page.items.length - 1].id || 0);
        if (targetId >= pFirst && targetId <= pLast) {
            return { page, hit: null, deleted: true };
        }
        return { page, hit: null, deleted: false };
    };

    // Ensure offset 0 is cached
    if (!entry.checkpoints.some((c) => c.offset === 0) || entry.count === 0) {
        const r0 = await tryOffset(0);
        if (r0.hit) return { ok: true, url: r0.hit };
        if (r0.deleted) return { ok: false, deleted: true, reason: "VK post/file was removed by uploader" };
        if (!entry.count) return { ok: false, reason: "Could not read VK topic count" };
    }

    const lastOff = Math.max(0, Math.floor((entry.count - 1) / 20) * 20);
    if (!entry.checkpoints.some((c) => c.offset === lastOff)) {
        const rLast = await tryOffset(lastOff);
        if (rLast.hit) return { ok: true, url: rLast.hit };
        if (rLast.deleted) return { ok: false, deleted: true, reason: "VK post/file was removed by uploader" };
    }

    // Check if an already-cached checkpoint covers targetId directly
    const directCp = entry.checkpoints.find((c) => targetId >= c.firstId && targetId <= c.lastId);
    if (directCp && !visitedOffsets.has(directCp.offset)) {
        const rd = await tryOffset(directCp.offset);
        if (rd.hit) return { ok: true, url: rd.hit };
        if (rd.deleted) return { ok: false, deleted: true, reason: "VK post/file was removed by uploader" };
    }

    // Find tightest bracketing checkpoints around targetId
    let loCp = entry.checkpoints[0];
    let hiCp = entry.checkpoints[entry.checkpoints.length - 1];
    for (const cp of entry.checkpoints) {
        if (cp.lastId < targetId && cp.offset >= loCp.offset) loCp = cp;
        if (cp.firstId > targetId && cp.offset <= hiCp.offset) hiCp = cp;
    }

    let lo = loCp.offset;
    let hi = hiCp.offset;
    let loId = loCp.lastId;
    let hiId = hiCp.firstId;

    // Hybrid binary + interpolation search (max 18 hops)
    for (let hop = 1; hop <= 18 && lo <= hi; hop++) {
        const span = hi - lo;
        let binMid = Math.floor(((lo + hi) / 2) / 20) * 20;
        if (span >= 40) {
            if (binMid <= lo) binMid = lo + 20;
            if (binMid >= hi) binMid = hi - 20;
        }
        let mid = binMid;
        if (hop % 2 === 0 && hiId > loId && targetId >= loId && targetId <= hiId && span >= 40) {
            const ratio = (targetId - loId) / (hiId - loId);
            let interpMid = Math.floor((lo + ratio * span) / 20) * 20;
            if (interpMid <= lo) interpMid = lo + 20;
            if (interpMid >= hi) interpMid = hi - 20;
            const shrinkRatio = Math.min(interpMid - lo, hi - interpMid) / span;
            if (shrinkRatio >= 0.25) mid = interpMid;
        }
        if (visitedOffsets.has(mid)) {
            if (!visitedOffsets.has(binMid)) {
                mid = binMid;
            } else {
                let foundUnvisited = null;
                for (let o = lo; o <= hi; o += 20) {
                    if (!visitedOffsets.has(o)) {
                        foundUnvisited = o;
                        break;
                    }
                }
                if (foundUnvisited == null) break;
                mid = foundUnvisited;
            }
        }
        const r = await tryOffset(mid);
        if (!r.page) break;
        if (r.hit) return { ok: true, url: r.hit };
        if (r.deleted) return { ok: false, deleted: true, reason: "VK post/file was removed by uploader" };
        const pFirst = Number(r.page.items[0].id || 0);
        const pLast = Number(r.page.items[r.page.items.length - 1].id || 0);
        if (targetId < pFirst) {
            hi = mid - 20;
            hiId = pFirst;
        } else {
            lo = mid + 20;
            loId = pLast;
        }
    }
    return { ok: false, reason: "Could not locate VK post within search limit" };
}

function registerExtractedSnapshotFamily(canonFont, parsedFaces, bestParsed, extractedImages, extractDir) {
    const dlState = loadDownloadsState();
    const record = {
        canonicalId: canonFont.canonicalId,
        family: canonFont.family || bestParsed?.family,
        foundry: canonFont.foundry || bestParsed?.foundry || "",
        faces: parsedFaces,
        glyphSample: bestParsed?.glyphSample || null,
        thumbnails: extractedImages || [],
        extractDir,
        downloadedAt: new Date().toISOString(),
    };
    dlState[canonFont.canonicalId] = record;
    saveDownloadsState(dlState);

    // Also reflect in vault_db.json if already tracked or if user downloads into Vault
    const db = loadVaultDb();
    let existing = db.families.find(
        (lf) =>
            lf.canonicalId === canonFont.canonicalId ||
            String(lf.family || "").trim().toLowerCase() === String(canonFont.family || "").trim().toLowerCase()
    );
    if (!existing) {
        existing = {
            id: `v8_${canonFont.canonicalId}`,
            canonicalId: canonFont.canonicalId,
            family: record.family,
            postscript: parsedFaces[0].ps,
            foundry: record.foundry,
            designer: canonFont.designer || bestParsed?.designer || "",
            fontDescription: canonFont.fontDescription || bestParsed?.fontDescription || "",
            script: bestParsed?.script || (canonFont.scripts?.includes("Arabic") ? "AR" : "EN"),
            supports_arabic: Boolean(bestParsed?.supports_arabic || canonFont.scripts?.includes("Arabic")),
            styles: Array.from(new Set([...normalizeCategories(canonFont.categories), ...(bestParsed?.styles || [])])),
            weightClass: bestParsed?.weightClass || canonFont.weightMin || 400,
            opticalWeight: bestParsed?.opticalWeight || canonFont.weightMin || 400,
            contrast: bestParsed?.contrast || CONTRAST_NAMES[canonFont.contrast] || "medium",
            widthProportion: bestParsed?.widthProportion || WIDTH_NAMES[canonFont.widthMin] || "normal",
            capabilities: bestParsed?.capabilities || {
                isVariable: Boolean(canonFont.isVariable),
                hasItalic: Boolean(canonFont.hasItalic),
                supportsTashkeel: Boolean(canonFont.hasTashkeel),
                supportsArabicIndicNumerals: Boolean(canonFont.hasArabicNumerals),
            },
            variableAxes: bestParsed?.variableAxes || [],
            variableInstances: bestParsed?.variableInstances || [],
            glyphSample: bestParsed?.glyphSample || null,
            thumbnails: canonFont._thumbUrl ? [canonFont._thumbUrl] : (extractedImages || []),
            faces: parsedFaces,
            source: "snapshot_v8",
            addedAt: record.downloadedAt,
        };
        db.families.unshift(existing);
    } else {
        // Merge faces safely without losing existing thumbnails
        const seenPs = new Set((existing.faces || []).map((x) => x.ps));
        for (const fc of parsedFaces) {
            if (!seenPs.has(fc.ps) && fs.existsSync(fc.file_path)) {
                existing.faces.push(fc);
                seenPs.add(fc.ps);
            }
        }
        if (!existing.canonicalId) existing.canonicalId = canonFont.canonicalId;
        if (!existing.foundry && record.foundry) existing.foundry = record.foundry;
    }
    saveVaultDb(db);
    record.vaultFamilyId = existing.id;
    dlState[canonFont.canonicalId] = record;
    saveDownloadsState(dlState);
    return { dlRecord: record, vaultFamily: existing };
}

async function downloadMirrorForFont(canonicalIdRaw, preferredMirrorIndex = null, activateAfter = false) {
    const canonicalId = String(canonicalIdRaw || "").replace(/^v8_/, "");
    const snap = loadSnapshotData(false);
    if (!snap) return { ok: false, error: "Snapshot database is not loaded." };
    const canonFont = snap.canonicalById.get(canonicalId);
    if (!canonFont) return { ok: false, error: `Font '${canonicalId}' not found in catalog.` };

    const dlState = loadDownloadsState();
    const existingDl = dlState[canonicalId];
    if (preferredMirrorIndex == null && existingDl?.faces?.length && existingDl.faces.some((fc) => fs.existsSync(fc.file_path))) {
        let actRes = null;
        if (activateAfter) {
            actRes = await activateFontFaces(existingDl, null);
        }
        return {
            ok: true,
            alreadyDownloaded: true,
            family: projectSnapshotFontForRenderer(canonFont, existingDl, null),
            activation: actRes,
            activationMap: getActivationStatusMap().map,
        };
    }

    const mirrors = Array.isArray(canonFont.mirrors) ? canonFont.mirrors.slice() : [];
    if (mirrors.length === 0) {
        return { ok: false, error: "No download mirrors recorded for this font." };
    }

    const isDownloadableMirror = (m) => {
        if (!m || !m.url || !/^https?:\/\//i.test(String(m.url))) return false;
        if (m.downloadType === "direct_archive") return true;
        if (m.downloadType !== "external_page") return true;
        return /\.(zip|rar|7z|ttf|otf)(\?|$)/i.test(String(m.url));
    };

    const SOURCE_RANK = {
        google_fonts: 1,
        fontshare: 2,
        fontsquirrel: 3,
        fontshub: 4,
        dafontfile: 5,
        fontsource: 6,
        fondfont: 7,
        vk_topic: 8,
    };

    const sortedDirect = mirrors
        .filter(isDownloadableMirror)
        .sort((a, b) => {
            const pa = Number(a.priority || 9);
            const pb = Number(b.priority || 9);
            if (pa !== pb) return pa - pb;
            return (SOURCE_RANK[a.source] || 99) - (SOURCE_RANK[b.source] || 99);
        });

    const candidates = [];
    const seenUrls = new Set();
    const pushCandidate = (m) => {
        if (!m || !m.url) return;
        const key = String(m.url).trim();
        if (!key || seenUrls.has(key)) return;
        seenUrls.add(key);
        candidates.push(m);
    };

    if (preferredMirrorIndex != null && mirrors[preferredMirrorIndex]) {
        const chosen = mirrors[preferredMirrorIndex];
        if (isDownloadableMirror(chosen)) {
            pushCandidate(chosen);
        }
    }
    for (const m of sortedDirect) pushCandidate(m);

    const externalMirrors = mirrors.filter((m) => m.pageUrl || m.url);

    if (candidates.length === 0) {
        const firstExt = externalMirrors[0] || null;
        return {
            ok: false,
            externalOnly: true,
            mirror: firstExt,
            externalUrl: firstExt?.pageUrl || firstExt?.url || "",
            passwordHint: firstExt?.passwordHint || null,
            error: "Only external source pages are available for this font.",
        };
    }

    const dirs = getSnapshotDirs();
    const attemptedErrors = [];

    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
        const mirror = candidates[cIdx];
        let archFile = "";
        const extractDir = path.join(dirs.v8FontsDir, canonicalId);
        try {
            if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true });
            paths.ensureDir(extractDir);

            let media = null;
            let buffer = null;
            let contentType = "";
            let fontsourceMeta = null;

            const srcKey = String(mirror.source || "").toLowerCase();
            const mirrorUrl = String(mirror.url || "");
            const isVkMirror = srcKey === "vk_topic" || /vk\.(?:com|ru)\/doc-?\d+_\d+/i.test(mirrorUrl);
            const isGithubMirror = Boolean(parseGithubRepoSlug(mirrorUrl));

            if (srcKey === "google_fonts" || /fonts\.google\.com\/download/i.test(mirrorUrl)) {
                const gf = await downloadGoogleFontsMirror(canonFont.family, mirrorUrl, extractDir);
                media = { fonts: gf.extractedFonts, images: gf.extractedImages || [] };
            } else if (srcKey === "fontsource" || /api\.fontsource\.org\/v1\/(?:fonts\/[^/]+\/download|download\/)/i.test(mirrorUrl)) {
                const fsRes = await downloadFontsourceMirror(canonFont, mirror, extractDir);
                if (fsRes.extractedFonts?.length) {
                    media = { fonts: fsRes.extractedFonts, images: fsRes.extractedImages || [] };
                } else {
                    buffer = fsRes.buffer;
                    contentType = fsRes.contentType || "";
                    fontsourceMeta = fsRes.fontsourceMeta || null;
                }
            } else if (isGithubMirror) {
                const ghRes = await downloadGithubRepoMirror(mirrorUrl, canonFont.family, extractDir, {
                    allowCodeloadFallback: true,
                });
                if (ghRes.extractedFonts?.length) {
                    media = { fonts: ghRes.extractedFonts, images: ghRes.extractedImages || [] };
                } else {
                    buffer = ghRes.buffer;
                    contentType = ghRes.contentType || "";
                }
            } else if (isVkMirror) {
                let directOk = false;
                try {
                    const dl = await fetchUrlBuffer(mirrorUrl, 45000, { referer: mirror.pageUrl || "" });
                    const sig = verifyArchiveBuffer(dl.buffer, dl.contentType);
                    if (sig.valid) {
                        buffer = dl.buffer;
                        contentType = dl.contentType;
                        directOk = true;
                    }
                } catch {}

                if (!directOk) {
                    if (mirror.pageUrl && /\?post=\d+/i.test(String(mirror.pageUrl))) {
                        const refreshed = await resolveFreshVkDocUrl(mirror.pageUrl, mirrorUrl);
                        if (!refreshed.ok || !refreshed.url) {
                            attemptedErrors.push(`${mirror.label || mirror.source}: ${refreshed.reason || "Expired VK link"}`);
                            try { if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
                            continue;
                        }
                        const dlFresh = await fetchUrlBuffer(refreshed.url, 45000, { referer: mirror.pageUrl || "" });
                        buffer = dlFresh.buffer;
                        contentType = dlFresh.contentType;
                    } else {
                        attemptedErrors.push(`${mirror.label || mirror.source}: Expired VK link and no post page URL`);
                        try { if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
                        continue;
                    }
                }
            } else {
                const dl = await fetchUrlBuffer(mirrorUrl, 45000, { referer: mirror.pageUrl || "" });
                buffer = dl.buffer;
                contentType = dl.contentType;
            }

            if (!media) {
                const sig = verifyArchiveBuffer(buffer, contentType);
                if (!sig.valid) {
                    attemptedErrors.push(`${mirror.label || mirror.source}: ${sig.reason}`);
                    try { if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
                    continue;
                }
                archFile = path.join(dirs.v8ArchivesDir, `${canonicalId}_${mirror.source || "mirror"}_${cIdx}${sig.ext}`);
                fs.writeFileSync(archFile, buffer);

                media = await extractFontArchiveWithMedia(archFile, extractDir, 0, {
                    password: mirror.passwordHint || null,
                });
                if (fontsourceMeta && media.fonts?.length) {
                    media.fonts = dedupeFontsourceSubsets(media.fonts, canonFont, fontsourceMeta);
                }
            }

            if (!media.fonts || media.fonts.length === 0) {
                attemptedErrors.push(`${mirror.label || mirror.source}: No .ttf/.otf font files inside archive`);
                try { if (archFile && fs.existsSync(archFile)) fs.unlinkSync(archFile); } catch {}
                try { if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
                continue;
            }

            const parsedFaces = [];
            let bestParsed = null;
            for (const fp of media.fonts) {
                const parsed = parseFontFile(fp, "");
                if (!parsed) continue;
                if (!bestParsed) bestParsed = parsed;
                parsedFaces.push({
                    ps: parsed.postscript || path.basename(fp, path.extname(fp)),
                    style: parsed.style || parsed.styleName || "Regular",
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
                attemptedErrors.push(`${mirror.label || mirror.source}: Extracted files could not be parsed as OpenType/TrueType`);
                try { if (fs.existsSync(archFile)) fs.unlinkSync(archFile); } catch {}
                try { if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
                continue;
            }

            const reg = registerExtractedSnapshotFamily(canonFont, parsedFaces, bestParsed, media.images, extractDir);
            let actRes = null;
            if (activateAfter) {
                actRes = await activateFontFaces(reg.dlRecord, null);
            }

            return {
                ok: true,
                mirrorUsed: mirror,
                switchedMirror: cIdx > 0,
                extractedCount: parsedFaces.length,
                family: projectSnapshotFontForRenderer(canonFont, reg.dlRecord, reg.vaultFamily),
                vaultFamily: reg.vaultFamily,
                activation: actRes,
                activationMap: getActivationStatusMap().map,
                attemptedErrors,
            };
        } catch (err) {
            attemptedErrors.push(`${mirror.label || mirror.source}: ${err.message}`);
            try { if (archFile && fs.existsSync(archFile)) fs.unlinkSync(archFile); } catch {}
            try { if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
        }
    }

    const fallbackExt = externalMirrors.find((m) => m.downloadType === "external_page") || externalMirrors[0] || null;
    return {
        ok: false,
        attemptedErrors,
        externalFallback: fallbackExt
            ? {
                  source: fallbackExt.source,
                  label: fallbackExt.label,
                  url: fallbackExt.pageUrl || fallbackExt.url,
                  passwordHint: fallbackExt.passwordHint || null,
              }
            : null,
        error: attemptedErrors.join(" · ") || "All direct mirrors failed.",
    };
}

async function syncSnapshotsFromRemote() {
    const baseUrl = getConfiguredSnapshotBaseUrl();
    if (!baseUrl) {
        invalidateSnapshotCache();
        const state = getSnapshotBootPayload();
        return {
            ok: state.ok,
            mode: state.mode,
            updated: false,
            message: state.ok ? "Loaded verified local Phase 1 snapshot." : "No Cloudflare R2 URL configured and no local snapshot found.",
            manifest: state.manifest,
        };
    }

    try {
        const { cacheDir } = getSnapshotDirs();
        const manifestRes = await fetchUrlBuffer(`${baseUrl}/manifest.json`, 20000);
        const remoteManifest = JSON.parse(manifestRes.buffer.toString("utf8"));
        const localManifestPath = path.join(cacheDir, "manifest.json");
        let currentManifest = null;
        try { if (fs.existsSync(localManifestPath)) currentManifest = JSON.parse(fs.readFileSync(localManifestPath, "utf8")); } catch {}

        const fileKeyMap = {
            "catalog_master.json.gz": "catalogMaster",
            "popularity_and_packs.json.gz": "popularityAndPacks",
            "foundry_db.json.gz": "foundryDb",
            "posters_index.json.gz": "postersIndex",
            "pairings_graph.json.gz": "pairingsGraph",
        };
        const getManifestSha = (m, relName) => {
            if (!m) return "";
            const k = fileKeyMap[relName];
            return String(
                m.checksums?.[relName] ||
                (k && m.files?.[k]?.sha256) ||
                m.files?.[relName]?.sha256 ||
                ""
            );
        };

        const requiredFiles = ["catalog_master.json.gz", "popularity_and_packs.json.gz", "foundry_db.json.gz"];
        if (remoteManifest.files?.postersIndex || remoteManifest.checksums?.["posters_index.json.gz"]) {
            requiredFiles.push("posters_index.json.gz");
        }
        if (
            remoteManifest.files?.pairingsGraph ||
            remoteManifest.files?.["pairings_graph.json.gz"] ||
            remoteManifest.checksums?.["pairings_graph.json.gz"]
        ) {
            requiredFiles.push("pairings_graph.json.gz");
        }
        const downloaded = [];
        for (const relName of requiredFiles) {
            const expectedSha = getManifestSha(remoteManifest, relName);
            const currentSha = getManifestSha(currentManifest, relName);
            const destPath = path.join(cacheDir, relName);
            const sameSnapshot = currentManifest && currentManifest.snapshotId === remoteManifest.snapshotId;
            const sameFileSha = expectedSha && currentSha && expectedSha === currentSha;
            if ((sameSnapshot || sameFileSha) && fs.existsSync(destPath)) {
                continue;
            }
            const dl = await fetchUrlBuffer(`${baseUrl}/${relName}`, 120000);
            if (expectedSha) {
                const actualSha = crypto.createHash("sha256").update(dl.buffer).digest("hex");
                if (actualSha !== expectedSha) {
                    throw new Error(`Checksum mismatch on ${relName}`);
                }
            }
            const tmpDest = `${destPath}.tmp`;
            fs.writeFileSync(tmpDest, dl.buffer);
            fs.renameSync(tmpDest, destPath);
            downloaded.push(relName);
        }

        if (downloaded.length === 0 && memoryCache) {
            return {
                ok: true,
                mode: "r2",
                updated: false,
                catalogUpdated: false,
                downloadedFiles: [],
                manifest: remoteManifest,
                popularity: memoryCache.popularity || { shelves: {}, packs: [] },
                featuredFonts: getDiscoverBootPayload().featuredFonts,
            };
        }

        const tmpManifest = `${localManifestPath}.tmp`;
        fs.writeFileSync(tmpManifest, JSON.stringify(remoteManifest, null, 2), "utf8");
        fs.renameSync(tmpManifest, localManifestPath);

        const catalogUpdated = downloaded.some((f) => f !== "posters_index.json.gz" && f !== "pairings_graph.json.gz");
        if (!catalogUpdated && memoryCache) {
            if (downloaded.includes("posters_index.json.gz")) {
                const postersRaw = readJsonOrGzip(path.join(cacheDir, "posters_index.json.gz"));
                memoryCache.postersIndex =
                    postersRaw && typeof postersRaw.posters === "object" && postersRaw.posters ? postersRaw.posters : {};
            }
            const payload = getDiscoverBootPayload();
            return {
                ok: true,
                mode: "r2",
                updated: downloaded.length > 0,
                catalogUpdated: false,
                downloadedFiles: downloaded,
                manifest: remoteManifest,
                popularity: payload.popularity,
                featuredFonts: payload.featuredFonts,
            };
        }

        invalidateSnapshotCache();
        cachedSlimJsonPayload = null;
        const payload = getDiscoverBootPayload();
        return {
            ok: true,
            mode: "r2",
            updated: downloaded.length > 0,
            catalogUpdated,
            downloadedFiles: downloaded,
            manifest: remoteManifest,
            popularity: payload.popularity,
            featuredFonts: payload.featuredFonts,
        };
    } catch (err) {
        return {
            ok: false,
            mode: "offline",
            updated: false,
            error: err?.message || String(err),
        };
    }
}

function getPrebakedPosters(canonicalIdRaw) {
    const canonicalId = String(canonicalIdRaw || "").replace(/^v8_/, "").trim();
    if (!canonicalId) return null;
    const snap = loadSnapshotData(false);
    const entry = snap?.postersIndex?.[canonicalId];
    if (!entry || !Array.isArray(entry.urls) || entry.urls.length === 0) return null;
    return { urls: entry.urls, source: entry.src || "prebaked_r2" };
}

function getFontMirrors(canonicalIdRaw) {
    const canonicalId = String(canonicalIdRaw || "").replace(/^v8_/, "");
    const snap = loadSnapshotData(false);
    if (!snap) return { ok: false, mirrors: [] };
    const f = snap.canonicalById.get(canonicalId);
    if (!f) return { ok: false, mirrors: [] };
    return {
        ok: true,
        canonicalId,
        mirrors: Array.isArray(f.mirrors) ? f.mirrors : [],
    };
}

function isDownloadedSnapshotFont(familyId) {
    const canonicalId = String(familyId || "").replace(/^v8_/, "");
    const dlState = loadDownloadsState();
    return dlState[canonicalId] || null;
}

let cachedEmbeddings = null;
let cachedCnnWeights = null;

function getCnnWeightsJson() {
    if (cachedCnnWeights) return { ok: true, weights: cachedCnnWeights };
    const weightsPath = path.resolve(__dirname, "../shared/font_cnn_weights.json");
    if (!fs.existsSync(weightsPath)) {
        return { ok: false, error: "CNN weights file not found." };
    }
    try {
        cachedCnnWeights = JSON.parse(fs.readFileSync(weightsPath, "utf8"));
        return { ok: true, weights: cachedCnnWeights };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

async function ensureEmbeddingsLoaded() {
    if (cachedEmbeddings) return cachedEmbeddings;
    const dirs = getSnapshotDirs();
    const candidates = [dirs.cacheDir, dirs.localDevDir].filter(Boolean);
    let binPath = null;
    let idsPath = null;
    for (const dir of candidates) {
        const bp = path.join(dir, "font_embeddings.bin");
        const ip = path.join(dir, "font_embeddings_ids.json.gz");
        if (fs.existsSync(bp) && fs.existsSync(ip)) {
            binPath = bp;
            idsPath = ip;
            break;
        }
    }

    if ((!binPath || !idsPath) && getConfiguredSnapshotBaseUrl()) {
        const baseUrl = getConfiguredSnapshotBaseUrl();
        const bp = path.join(dirs.cacheDir, "font_embeddings.bin");
        const ip = path.join(dirs.cacheDir, "font_embeddings_ids.json.gz");
        const [binDl, idsDl] = await Promise.all([
            fetchUrlBuffer(`${baseUrl}/font_embeddings.bin`, 90000),
            fetchUrlBuffer(`${baseUrl}/font_embeddings_ids.json.gz`, 45000),
        ]);
        fs.writeFileSync(bp, binDl.buffer);
        fs.writeFileSync(ip, idsDl.buffer);
        binPath = bp;
        idsPath = ip;
    }

    if (!binPath || !idsPath) return null;

    const rawBin = fs.readFileSync(binPath);
    const idsObj = readJsonOrGzip(idsPath);
    const rows = Array.isArray(idsObj?.rows) ? idsObj.rows : [];
    const dim = Number(idsObj?.dim || visualMatcher.DESC_DIM);
    const count = Math.min(rows.length, Math.floor(rawBin.byteLength / dim));
    const embI8 = new Int8Array(rawBin.buffer, rawBin.byteOffset, rawBin.byteLength);
    const byCanonicalId = new Map();
    const byCanonicalIdAr = new Map();
    for (let i = 0; i < count; i++) {
        const r = rows[i];
        if (!r || !r.c) continue;
        if (!byCanonicalId.has(r.c)) byCanonicalId.set(r.c, i);
        if (r.ar && !byCanonicalIdAr.has(r.c)) byCanonicalIdAr.set(r.c, i);
    }
    cachedEmbeddings = {
        dim,
        count,
        embI8,
        rows,
        byCanonicalId,
        byCanonicalIdAr,
    };
    return cachedEmbeddings;
}

async function matchFontEmbedding({ vector, script = "ALL", topK = 12 } = {}) {
    if (!Array.isArray(vector) || vector.length !== visualMatcher.DESC_DIM) {
        return { ok: false, error: "Invalid query embedding vector." };
    }
    const idxData = await ensureEmbeddingsLoaded();
    if (!idxData) {
        return { ok: false, error: "Visual font embeddings index has not been built or synced yet." };
    }
    const t0 = Date.now();
    const qF32 = new Float32Array(vector);
    const poolK = Math.max(topK * 4, 64);
    const hits = visualMatcher.matchQueryAgainstIndex(qF32, idxData.embI8, idxData.rows, { script, topK: poolK });

    const snap = loadSnapshotData(false);
    const downloadsState = loadDownloadsState();
    const JUNK_VISUAL_RE = /\b(font\s+cyrillic|cyrillic\s+free|free\s+font|\(\d+x?(?:otf|ttf|woff)\)|bundle|megapack|superpack|dingbat|icon\s+font)\b/i;
    const candidates = [];
    for (const h of hits) {
        const cid = h.meta.c;
        const cf = snap?.canonicalById?.get(cid);
        if (!cf || cf.isBrokenOrSymbol) continue;
        const famName = String(cf.family || "").trim();
        if (!famName || JUNK_VISUAL_RE.test(famName)) continue;
        const rawCats = Array.isArray(cf.categories) ? cf.categories : [];
        if (rawCats.some((c) => /symbol|icon|dingbat|emoji|ornament/i.test(String(c || "")))) continue;
        const pop = Math.max(Number(cf.popularity?.score || 0), Number(cf.popularity?.arabicScore || 0));
        // Gentle tie-breaker (max +0.020) so canonical typefaces beat obscure novelty/clone files on near-equal cosine
        const rankScore = h.score + (pop > 0 ? Math.min(0.020, (pop / 100) * 0.020) : 0) + (cf.verifiedFoundry ? 0.004 : 0);
        const similarityPct = Math.max(0, Math.min(99, Math.round(((h.score + 1) / 2) * 100)));
        candidates.push({
            rankScore,
            canonicalId: cid,
            id: `v8_${cid}`,
            score: Number(h.score.toFixed(4)),
            similarityPct,
            cosine: Number(h.score.toFixed(4)),
            family: projectSnapshotFontForRenderer(cf, downloadsState[cid] || null, null),
        });
    }
    candidates.sort((a, b) => b.rankScore - a.rankScore);
    const matches = candidates.slice(0, topK).map(({ rankScore, ...rest }) => rest);
    return {
        ok: true,
        latencyMs: Date.now() - t0,
        totalIndexed: idxData.count,
        matches,
    };
}

let cachedSimilarPairingsGraph = null;
let cachedSimilarPairingsPath = null;
let cachedSimilarPairingsMtime = 0;

function loadSimilarPairingsGraph() {
    const graphPath = resolveOptionalSnapshotFile("pairings_graph.json.gz");
    if (!graphPath) return null;
    let mtime = 0;
    try {
        mtime = fs.statSync(graphPath).mtimeMs || 0;
    } catch {
        return null;
    }
    if (cachedSimilarPairingsGraph && cachedSimilarPairingsPath === graphPath && cachedSimilarPairingsMtime === mtime) {
        return cachedSimilarPairingsGraph;
    }
    try {
        const parsed = readJsonOrGzip(graphPath);
        if (parsed && typeof parsed.graph === "object" && parsed.graph) {
            cachedSimilarPairingsGraph = parsed.graph;
            cachedSimilarPairingsPath = graphPath;
            cachedSimilarPairingsMtime = mtime;
            return cachedSimilarPairingsGraph;
        }
    } catch {}
    return null;
}

function seededShuffle(items, seed) {
    const arr = items.slice();
    let s = (Number(seed) >>> 0) || 1;
    const nextRand = () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(nextRand() * (i + 1));
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
    }
    return arr;
}

function isArabicSnapshotFont(f) {
    if (!f) return false;
    if (Array.isArray(f.scripts) && f.scripts.some((s) => /arab/i.test(String(s || "")))) return true;
    if (Array.isArray(f.arabicStyles) && f.arabicStyles.length > 0) return true;
    return false;
}

const SIMILAR_JUNK_RE = /\b(font\s+cyrillic|cyrillic\s+free|free\s+font|\(\d+x?(?:otf|ttf|woff)\)|bundle|megapack|superpack|dingbat|icon\s+font|corporate\s+fonts|minecraft|steam|softmaker|goofont)\b|\s+fonts?$/i;
const SIMILAR_PAN_LATIN_AR_RE = /^(arial|times(\s+new\s+roman)?|tahoma|segoe|calibri|cambria|consolas|courier|dejavu|liberation|cascadia|google\s+sans|roboto|noto\s+sans$|helvetica|aktiv\s+grotesk|bona\s+nova|basic|ubuntu|open\s+sans|jetbrains|fira\s*code|firago|sf\s+pro|sf\s+mono|verdana|georgia|lucida|trebuchet|comic\s+sans|impact|softmaker|goofont|zoom|mestika|basis\s+grotesque|nokia\s+pure|abbvoice|ikea)/i;

function isValidSimilarCandidate(f, targetIsAr) {
    if (!f || f.isBrokenOrSymbol) return false;
    const fam = String(f.family || "").trim();
    if (!fam || fam.length < 3 || fam.length > 42 || SIMILAR_JUNK_RE.test(fam)) return false;
    if (/^[a-z]/.test(fam) && !/^(iA|m\+|e-)/i.test(fam)) return false;
    const cats = Array.isArray(f.categories) ? f.categories : [];
    if (cats.some((c) => /symbol|icon|dingbat|emoji|ornament/i.test(String(c || "")))) return false;
    if (targetIsAr) {
        if (!isArabicSnapshotFont(f)) return false;
        if (SIMILAR_PAN_LATIN_AR_RE.test(fam)) return false;
        if (cats.some((c) => /monospace|blackletter/i.test(String(c || "")))) return false;
    } else if (isArabicSnapshotFont(f) && !(Array.isArray(f.scripts) && f.scripts.some((s) => /latin/i.test(String(s || ""))))) {
        return false;
    }
    return true;
}

async function getSimilarFonts(canonicalIdOrOpts, legacyLimit = 12) {
    const opts =
        canonicalIdOrOpts && typeof canonicalIdOrOpts === "object"
            ? canonicalIdOrOpts
            : { familyId: canonicalIdOrOpts, limit: legacyLimit, offset: 0, seed: 0 };
    const cid = String(opts.familyId || "").replace(/^v8_/, "").trim();
    const limit = Math.max(1, Math.min(48, Number(opts.limit || 12)));
    const offset = Math.max(0, Number(opts.offset || 0));
    const seed = Number(opts.seed || 0) || 0;

    const snap = loadSnapshotData(false);
    if (!snap || !snap.canonicalById) return { ok: false, total: 0, offset, limit, seed, matches: [] };
    const target = snap.canonicalById.get(cid);
    if (!target) return { ok: false, total: 0, offset, limit, seed, matches: [] };

    const targetIsAr = isArabicSnapshotFont(target);
    const downloadsState = loadDownloadsState();
    const seen = new Set([cid]);
    const pool = [];
    const targetPoolSize = Math.max(48, offset + limit + 24);

    // Tier 1: Precomputed pairings_graph.json.gz (`s` similar edges)
    try {
        const graph = loadSimilarPairingsGraph();
        const node = graph?.[cid];
        const sEdges = Array.isArray(node?.s) ? node.s : [];
        for (const edge of sEdges) {
            const ecid = Array.isArray(edge) ? String(edge[0] || "") : String(edge?.id || edge?.c || "");
            if (!ecid || seen.has(ecid)) continue;
            const cf = snap.canonicalById.get(ecid);
            if (!isValidSimilarCandidate(cf, targetIsAr)) continue;
            seen.add(ecid);
            const rawScore = Array.isArray(edge) ? Number(edge[1] || 85) : Number(edge?.score || 85);
            pool.push({ f: cf, score: 100 + Math.min(20, rawScore / 5), tier: "graph" });
            if (pool.length >= targetPoolSize) break;
        }
    } catch {}

    // Tier 2: O(1) Visual CNN Embeddings Cosine Similarity
    if (pool.length < targetPoolSize) {
        try {
            const idxData = await ensureEmbeddingsLoaded();
            if (idxData && idxData.byCanonicalId) {
                const rowIdx = targetIsAr
                    ? (idxData.byCanonicalIdAr.get(cid) ?? idxData.byCanonicalId.get(cid))
                    : idxData.byCanonicalId.get(cid);
                if (typeof rowIdx === "number" && rowIdx >= 0 && rowIdx < idxData.count) {
                    const dim = idxData.dim;
                    const off = rowIdx * dim;
                    const qF32 = new Float32Array(dim);
                    let norm2 = 0;
                    for (let k = 0; k < dim; k++) {
                        const v = idxData.embI8[off + k] / 127.0;
                        qF32[k] = v;
                        norm2 += v * v;
                    }
                    if (norm2 > 1e-6) {
                        const inv = 1 / Math.sqrt(norm2);
                        for (let k = 0; k < dim; k++) qF32[k] *= inv;
                        const hits = visualMatcher.matchQueryAgainstIndex(qF32, idxData.embI8, idxData.rows, {
                            script: targetIsAr ? "AR" : "EN",
                            topK: Math.max(80, targetPoolSize * 2),
                        });
                        const tCats = new Set(normalizeCategories(target.categories).map((c) => c.toLowerCase()));
                        const tArStyles = new Set(normalizeArabicStyles(target.arabicStyles, targetIsAr));
                        for (const h of hits) {
                            const hcid = h?.meta?.c;
                            if (!hcid || seen.has(hcid)) continue;
                            const cf = snap.canonicalById.get(hcid);
                            if (!isValidSimilarCandidate(cf, targetIsAr)) continue;
                            seen.add(hcid);
                            let bonus = 0;
                            const cCats = normalizeCategories(cf.categories).map((c) => c.toLowerCase());
                            if (cCats.some((c) => tCats.has(c))) bonus += 6;
                            if (targetIsAr) {
                                const cAr = normalizeArabicStyles(cf.arabicStyles, true);
                                if (cAr.some((a) => tArStyles.has(a))) bonus += 8;
                            }
                            const pop = targetIsAr ? Number(cf.popularity?.arabicScore || 0) : Number(cf.popularity?.score || 0);
                            bonus += Math.min(2, pop / 50);
                            const cosPct = Math.max(0, Math.min(99, Math.round(((h.score + 1) / 2) * 100)));
                            pool.push({ f: cf, score: 50 + cosPct * 0.45 + bonus, tier: "embedding" });
                            if (pool.length >= targetPoolSize) break;
                        }
                    }
                }
            }
        } catch {}
    }

    // Tier 3: Strict-Arabic & Structural Fallback (features bonus capped at +3, popularity capped at +2)
    if (pool.length < targetPoolSize) {
        const tCats = new Set(normalizeCategories(target.categories).map((c) => c.toLowerCase()));
        const tArStyles = new Set(normalizeArabicStyles(target.arabicStyles, targetIsAr));
        const tTags = new Set((target.tags || []).map((t) => String(t).toLowerCase()));
        const tFeats = new Set((target.features || []).map((f) => String(f).toLowerCase()));
        const tSub = String(target.subStyle || "").toLowerCase();
        const tXh = normalizeXHeightBucket(target.xHeight, target.xHeightRatio);
        const tContrast = Number(target.contrast || 0);
        const tVar = Boolean(target.isVariable);
        const tFoundry = String(target.foundry || "").toLowerCase();

        const scored = [];
        for (const f of snap.canonicalById.values()) {
            if (!f || seen.has(f.canonicalId)) continue;
            if (!isValidSimilarCandidate(f, targetIsAr)) continue;

            let score = 0;
            const cCats = normalizeCategories(f.categories).map((c) => c.toLowerCase());
            for (const c of cCats) {
                if (tCats.has(c)) score += 9;
            }
            if (targetIsAr) {
                const cAr = normalizeArabicStyles(f.arabicStyles, true);
                for (const a of cAr) {
                    if (tArStyles.has(a)) score += 10;
                }
            }
            if (tSub && String(f.subStyle || "").toLowerCase() === tSub) score += 7;
            let tagHits = 0;
            for (const t of f.tags || []) {
                if (tTags.has(String(t).toLowerCase())) tagHits++;
            }
            score += Math.min(8, tagHits * 4);

            let featHits = 0;
            for (const fe of f.features || []) {
                if (tFeats.has(String(fe).toLowerCase())) featHits++;
            }
            score += Math.min(3, featHits);

            if (tXh && normalizeXHeightBucket(f.xHeight, f.xHeightRatio) === tXh) score += 3;
            if (tContrast && Number(f.contrast || 0) === tContrast) score += 3;
            if (tVar && f.isVariable) score += 3;
            if (tFoundry && String(f.foundry || "").toLowerCase() === tFoundry) score += 2;
            if (score < 8) continue;

            const pop = targetIsAr ? Number(f.popularity?.arabicScore || 0) : Number(f.popularity?.score || 0);
            score += Math.min(2, pop / 50);
            scored.push({ f, score, tier: "structural" });
        }
        scored.sort((a, b) => b.score - a.score);
        for (const item of scored) {
            if (pool.length >= targetPoolSize) break;
            if (seen.has(item.f.canonicalId)) continue;
            seen.add(item.f.canonicalId);
            pool.push(item);
        }
    }

    const ordered = seed > 0 ? seededShuffle(pool, seed) : pool;
    const sliced = ordered.slice(offset, offset + limit);
    const matches = sliced.map(({ f, score, tier }) => ({
        canonicalId: f.canonicalId,
        id: `v8_${f.canonicalId}`,
        score: Number(score.toFixed(2)),
        tier,
        family: projectSnapshotFontForRenderer(f, downloadsState[f.canonicalId] || null, null),
    }));
    return {
        ok: true,
        total: ordered.length,
        offset,
        limit,
        seed,
        matches,
    };
}

function getFoundriesDirectory(limit = 400) {
    const snap = loadSnapshotData(false);
    if (!snap || !snap.canonicalById) return { ok: false, foundries: [] };
    const map = new Map();
    for (const f of snap.canonicalById.values()) {
        const name = String(f.foundry || "").trim();
        if (!name || /^unknown$/i.test(name)) continue;
        const key = name.toLowerCase();
        let entry = map.get(key);
        if (!entry) {
            entry = {
                name,
                count: 0,
                verified: false,
                tier: 0,
                url: "",
                sampleFamilies: [],
            };
            map.set(key, entry);
        }
        entry.count++;
        if (f.verifiedFoundry) entry.verified = true;
        if ((f.foundryTier || 0) > entry.tier) entry.tier = f.foundryTier || 0;
        if (!entry.url && f.foundryUrl && !/fontsinuse\.com/i.test(f.foundryUrl)) entry.url = f.foundryUrl;
        if (entry.sampleFamilies.length < 3 && f.family) entry.sampleFamilies.push(f.family);
    }
    const foundries = [...map.values()]
        .sort((a, b) => (b.verified - a.verified) || (b.count - a.count))
        .slice(0, limit);
    return { ok: true, total: map.size, foundries };
}

module.exports = {
    loadSnapshotData,
    invalidateSnapshotCache,
    resolveOptionalSnapshotFile,
    getSnapshotBootPayload,
    getDiscoverBootPayload,
    getSlimCatalogIndexJson,
    getFontDetails,
    getCnnWeightsJson,
    matchFontEmbedding,
    getSimilarFonts,
    getFoundriesDirectory,
    downloadMirrorForFont,
    syncSnapshotsFromRemote,
    getFontMirrors,
    getPrebakedPosters,
    isDownloadedSnapshotFont,
    normalizeCategories,
    normalizeArabicStyles,
    extractArabicTechFlags,
    normalizeXHeightBucket,
    cleanFoundryName,
};
