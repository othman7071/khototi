const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { Worker } = require("worker_threads");
const { safeStorage } = require("electron");
const paths = require("./paths");
const { parseFontFile, autoTagFontStyles, detectIconOrSymbolPack, extractFoundryMetadataFromFile } = require("./fontParser");
const { extractFontArchive, extractFontArchiveWithMedia } = require("./archiveExtractor");
const {
    loadTelegramExportFromDir,
    parseTelegramJsonExport,
    pairTelegramRecords,
    findLocalPostersForFont,
    findSafeLocalPoster,
    copyPosterToVault,
} = require("./telegramExportParser");
const AdmZip = require("adm-zip");
// Legacy webThumbnailService removed; client-side posterEnricher handles promo posters.
const findVerifiedWebThumbnails = async () => ({ thumbnails: [], source: "" });
const searchWebThumbnailCandidates = async () => ({ candidates: [] });
const downloadAndCacheImage = async () => null;
const { deduplicateFamilyThumbnails, deduplicateDatabasePhotos } = require("./photoDeduplicator");
const { TRUSTED_WEB_SOURCES, getFoundryProfile, getFontEditorialBio } = require("./foundryService");

function slugify(name) {
    return (
        String(name || "font")
            .toLowerCase()
            .replace(/[^a-z0-9\u0600-\u06ff]+/gi, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 48) || "font"
    );
}

function isSystemOrInstalledFontPath(filePath) {
    if (!filePath) return false;
    const norm = path.resolve(String(filePath)).toLowerCase();
    const roots = [
        paths.SYSTEM_WIN_FONTS_DIR,
        paths.USER_WIN_FONTS_DIR,
        paths.ADOBE_CORESYNC_DIR,
        paths.ADOBE_COMMON_FONTS_DIR,
    ].filter(Boolean);
    return roots.some((r) => {
        const rNorm = path.resolve(String(r)).toLowerCase();
        return norm === rNorm || norm.startsWith(rNorm + path.sep);
    });
}

let activeWebFetchController = null;

function cancelBatchWebFetch() {
    if (activeWebFetchController) {
        try {
            activeWebFetchController.abort();
        } catch {}
        return { ok: true, cancelled: true };
    }
    return { ok: true, cancelled: false };
}

// -----------------------------------------------------------------
// ENCRYPTED / SAFE CONFIG STORAGE
// -----------------------------------------------------------------
function encryptSecret(plain) {
    if (!plain) return "";
    try {
        if (safeStorage && safeStorage.isEncryptionAvailable()) {
            return "enc:" + safeStorage.encryptString(plain).toString("base64");
        }
    } catch {}
    return "b64:" + Buffer.from(plain, "utf8").toString("base64");
}

function decryptSecret(stored) {
    if (!stored) return "";
    try {
        if (stored.startsWith("enc:") && safeStorage && safeStorage.isEncryptionAvailable()) {
            const buf = Buffer.from(stored.slice(4), "base64");
            return safeStorage.decryptString(buf);
        }
        if (stored.startsWith("b64:")) {
            return Buffer.from(stored.slice(4), "base64").toString("utf8");
        }
    } catch {}
    return stored;
}

function loadConfig() {
    paths.ensureVaultDirectories();
    const defaultProxy = {
        enabled: false,
        mode: "socks5",
        host: "",
        port: "",
        username: "",
        password: "",
        secret: "",
        rawLink: "",
    };
    const defaultSettings = {
        minimizeToTray: true,
        startMinimized: false,
        launchAtLogin: false,
        autoLaunchWithAdobePlugin: true,
        hideSystemDefaultFonts: false,
        autoCheckUpdates: true,
        updateRepo: "",
        autoWatchImportedFolders: true,
        linkImportedFoldersInPlace: true,
        uiLang: "en",
        seenAdobeGuide: false,
    };
    const normalizeTelegramChannels = (arr, legacyInput, legacyTitle, legacyId, legacyLastId) => {
        const list = Array.isArray(arr)
            ? arr
                  .filter((c) => c && (c.input || c.id || c.title))
                  .map((c) => ({
                      id: String(c.id || ""),
                      input: String(c.input || c.title || ""),
                      title: String(c.title || c.input || ""),
                      lastSyncedMsgId: Number(c.lastSyncedMsgId) || 0,
                      enabled: c.enabled !== false,
                      addedAt: c.addedAt || new Date().toISOString(),
                  }))
            : [];
        if (list.length === 0 && legacyInput) {
            list.push({
                id: String(legacyId || ""),
                input: String(legacyInput),
                title: String(legacyTitle || legacyInput),
                lastSyncedMsgId: Number(legacyLastId) || 0,
                enabled: true,
                addedAt: new Date().toISOString(),
            });
        }
        return list;
    };
    const normalizeWatched = (arr) =>
        Array.isArray(arr)
            ? arr
                  .filter((w) => w && w.path)
                  .map((w) => ({
                      path: path.resolve(String(w.path)),
                      linkInPlace: w.linkInPlace !== false,
                      enabled: w.enabled !== false,
                      addedAt: w.addedAt || new Date().toISOString(),
                      lastSyncedAt: w.lastSyncedAt || null,
                      lastStats: w.lastStats || null,
                  }))
            : [];
    const normalizeCollections = (arr) =>
        Array.isArray(arr)
            ? arr
                  .filter((c) => c && c.id && c.name)
                  .map((c) => ({
                      id: String(c.id),
                      name: String(c.name).trim(),
                      familyIds: Array.isArray(c.familyIds) ? Array.from(new Set(c.familyIds.map(String))) : [],
                      createdAt: c.createdAt || new Date().toISOString(),
                  }))
            : [];
    if (!fs.existsSync(paths.VAULT_CONFIG_FILE)) {
        return {
            apiId: "",
            apiHash: "",
            phone: "",
            session: "",
            channelInput: "",
            channelTitle: "",
            channelId: "",
            lastSyncedMsgId: 0,
            lastImportRoots: [],
            watchedFolders: [],
            telegramChannels: [],
            collections: [],
            appMode: "user",
            lightTheme: false,
            devThumbHeight: 190,
            settings: defaultSettings,
            proxy: defaultProxy,
        };
    }
    try {
        const raw = JSON.parse(fs.readFileSync(paths.VAULT_CONFIG_FILE, "utf8"));
        const p = raw.proxy || {};
        const s = raw.settings || {};
        return {
            apiId: raw.apiId || "",
            apiHash: decryptSecret(raw.apiHashEnc || raw.apiHash || ""),
            phone: raw.phone || "",
            session: decryptSecret(raw.sessionEnc || raw.session || ""),
            channelInput: raw.channelInput || "",
            channelTitle: raw.channelTitle || "",
            channelId: raw.channelId || "",
            lastSyncedMsgId: raw.lastSyncedMsgId || 0,
            lastImportRoots: Array.isArray(raw.lastImportRoots) ? raw.lastImportRoots : [],
            watchedFolders: normalizeWatched(raw.watchedFolders),
            telegramChannels: normalizeTelegramChannels(
                raw.telegramChannels,
                raw.channelInput,
                raw.channelTitle,
                raw.channelId,
                raw.lastSyncedMsgId
            ),
            collections: normalizeCollections(raw.collections),
            appMode: raw.appMode === "developer" ? "developer" : "user",
            lightTheme: Boolean(raw.lightTheme),
            devThumbHeight: Number(raw.devThumbHeight) || 190,
            settings: {
                minimizeToTray: s.minimizeToTray !== false,
                startMinimized: Boolean(s.startMinimized),
                launchAtLogin: Boolean(s.launchAtLogin),
                autoLaunchWithAdobePlugin: s.autoLaunchWithAdobePlugin !== false,
                hideSystemDefaultFonts: Boolean(s.hideSystemDefaultFonts),
                autoCheckUpdates: s.autoCheckUpdates !== false,
                updateRepo: typeof s.updateRepo === "string" ? s.updateRepo : "",
                autoWatchImportedFolders: s.autoWatchImportedFolders !== false,
                linkImportedFoldersInPlace: s.linkImportedFoldersInPlace !== false,
                uiLang: s.uiLang === "ar" ? "ar" : "en",
                seenAdobeGuide: Boolean(s.seenAdobeGuide),
            },
            proxy: {
                enabled: Boolean(p.enabled),
                mode: p.mode || "socks5",
                host: p.host || "",
                port: p.port || "",
                username: p.username || "",
                password: decryptSecret(p.passwordEnc || p.password || ""),
                secret: p.secret || "",
                rawLink: p.rawLink || "",
            },
        };
    } catch {
        return {
            apiId: "",
            apiHash: "",
            phone: "",
            session: "",
            channelInput: "",
            channelTitle: "",
            channelId: "",
            lastSyncedMsgId: 0,
            lastImportRoots: [],
            watchedFolders: [],
            telegramChannels: [],
            collections: [],
            appMode: "user",
            lightTheme: false,
            devThumbHeight: 190,
            settings: defaultSettings,
            proxy: defaultProxy,
        };
    }
}

function saveConfig(patch) {
    const current = loadConfig();
    const merged = {
        ...current,
        ...patch,
        settings: {
            ...(current.settings || {}),
            ...(patch.settings || {}),
        },
    };
    const p = merged.proxy || {};
    const serialized = {
        apiId: merged.apiId ? String(merged.apiId).trim() : "",
        apiHashEnc: encryptSecret(merged.apiHash || ""),
        phone: merged.phone || "",
        sessionEnc: encryptSecret(merged.session || ""),
        channelInput: merged.channelInput || "",
        channelTitle: merged.channelTitle || "",
        channelId: merged.channelId || "",
        lastSyncedMsgId: merged.lastSyncedMsgId || 0,
        lastImportRoots: Array.isArray(merged.lastImportRoots) ? merged.lastImportRoots : [],
        watchedFolders: Array.isArray(merged.watchedFolders) ? merged.watchedFolders : [],
        telegramChannels: Array.isArray(merged.telegramChannels) ? merged.telegramChannels : [],
        collections: Array.isArray(merged.collections) ? merged.collections : [],
        appMode: merged.appMode === "developer" ? "developer" : "user",
        lightTheme: Boolean(merged.lightTheme),
        devThumbHeight: Number(merged.devThumbHeight) || 190,
        settings: {
            minimizeToTray: merged.settings?.minimizeToTray !== false,
            startMinimized: Boolean(merged.settings?.startMinimized),
            launchAtLogin: Boolean(merged.settings?.launchAtLogin),
            autoLaunchWithAdobePlugin: merged.settings?.autoLaunchWithAdobePlugin !== false,
            hideSystemDefaultFonts: Boolean(merged.settings?.hideSystemDefaultFonts),
            autoCheckUpdates: merged.settings?.autoCheckUpdates !== false,
            updateRepo: typeof merged.settings?.updateRepo === "string" ? merged.settings.updateRepo : "",
            autoWatchImportedFolders: merged.settings?.autoWatchImportedFolders !== false,
            linkImportedFoldersInPlace: merged.settings?.linkImportedFoldersInPlace !== false,
            uiLang: merged.settings?.uiLang === "ar" ? "ar" : "en",
            seenAdobeGuide: Boolean(merged.settings?.seenAdobeGuide),
        },
        proxy: {
            enabled: Boolean(p.enabled),
            mode: p.mode || "socks5",
            host: p.host || "",
            port: p.port ? String(p.port).trim() : "",
            username: p.username || "",
            passwordEnc: encryptSecret(p.password || ""),
            secret: p.secret || "",
            rawLink: p.rawLink || "",
        },
        updatedAt: new Date().toISOString(),
    };
    paths.ensureVaultDirectories();
    const cfgFile = paths.VAULT_CONFIG_FILE;
    const tmp = `${cfgFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(serialized, null, 2), "utf8");
    fs.renameSync(tmp, cfgFile);
    return merged;
}

function recordImportRoot(rootDir) {
    if (!rootDir || !fs.existsSync(rootDir)) return;
    const cfg = loadConfig();
    const set = new Set([rootDir, ...(cfg.lastImportRoots || [])]);
    saveConfig({ lastImportRoots: Array.from(set).slice(0, 10) });
}

function linkWatchedFolder(dirPath, opts = {}) {
    if (!dirPath) return { ok: false, error: "Folder path required." };
    const resolved = path.resolve(String(dirPath));
    if (!fs.existsSync(resolved)) return { ok: false, error: "Folder does not exist." };
    const cfg = loadConfig();
    const linkInPlace = opts.linkInPlace !== undefined
        ? Boolean(opts.linkInPlace)
        : cfg.settings?.linkImportedFoldersInPlace !== false;
    const list = [...(cfg.watchedFolders || [])];
    const idx = list.findIndex((w) => path.resolve(w.path).toLowerCase() === resolved.toLowerCase());
    if (idx >= 0) {
        list[idx] = {
            ...list[idx],
            linkInPlace: opts.linkInPlace !== undefined ? linkInPlace : list[idx].linkInPlace,
            enabled: opts.enabled !== undefined ? Boolean(opts.enabled) : true,
        };
    } else {
        list.unshift({
            path: resolved,
            linkInPlace,
            enabled: true,
            addedAt: new Date().toISOString(),
            lastSyncedAt: null,
            lastStats: null,
        });
    }
    const saved = saveConfig({ watchedFolders: list });
    return { ok: true, watchedFolders: saved.watchedFolders };
}

function unlinkWatchedFolder(dirPath) {
    if (!dirPath) return { ok: false };
    const resolvedLow = path.resolve(String(dirPath)).toLowerCase();
    const cfg = loadConfig();
    const filtered = (cfg.watchedFolders || []).filter(
        (w) => path.resolve(w.path).toLowerCase() !== resolvedLow
    );
    const saved = saveConfig({ watchedFolders: filtered });
    return { ok: true, watchedFolders: saved.watchedFolders };
}

// -----------------------------------------------------------------
// VAULT DATABASE (vault_db.json)
// -----------------------------------------------------------------
function normalizeFamilyThumbnails(fam, checkDisk = false) {
    const raw = [];
    if (Array.isArray(fam.thumbnails)) raw.push(...fam.thumbnails);
    if (fam.posterPath) raw.push(fam.posterPath);
    const clean = [];
    const seen = new Set();
    for (const p of raw) {
        if (
            p &&
            !String(p).toLowerCase().includes("generated_thumbnails") &&
            !seen.has(p) &&
            (!checkDisk || fs.existsSync(p))
        ) {
            seen.add(p);
            clean.push(p);
        }
    }
    fam.thumbnails = clean;
    fam.posterPath = clean[0] || "";
    return fam;
}

function loadVaultDb({ validateThumbs = false } = {}) {
    paths.ensureVaultDirectories();
    const dbFile = paths.VAULT_DB_FILE;
    if (!fs.existsSync(dbFile)) {
        return { version: 4, families: [], processedMessageIds: [], processedArchives: [], systemScannedAt: null, systemAllScriptsScannedAt: null };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(dbFile, "utf8"));
        const families = Array.isArray(parsed.families)
            ? parsed.families.map((f) => normalizeFamilyThumbnails(f, validateThumbs))
            : [];
        return {
            version: parsed.version || 3,
            families,
            processedMessageIds: Array.isArray(parsed.processedMessageIds) ? parsed.processedMessageIds : [],
            processedArchives: Array.isArray(parsed.processedArchives) ? parsed.processedArchives : [],
            systemScannedAt: parsed.systemScannedAt || null,
            systemAllScriptsScannedAt: parsed.systemAllScriptsScannedAt || null,
            systemCopiesRelocatedAt: parsed.systemCopiesRelocatedAt || null,
            variableAxesExtractedAt: parsed.variableAxesExtractedAt || null,
            watchedExportsPhotosMatchedAt: parsed.watchedExportsPhotosMatchedAt || null,
        };
    } catch {
        return { version: 4, families: [], processedMessageIds: [], processedArchives: [], systemScannedAt: null, systemAllScriptsScannedAt: null, systemCopiesRelocatedAt: null, variableAxesExtractedAt: null, watchedExportsPhotosMatchedAt: null };
    }
}

function saveVaultDb(db) {
    paths.ensureVaultDirectories();
    const dbFile = paths.VAULT_DB_FILE;
    const tmp = `${dbFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db), "utf8");
    fs.renameSync(tmp, dbFile);
    return db;
}

function resolveWorkerScriptPath() {
    const raw = path.join(__dirname, "fontImportWorker.js");
    const unpacked = raw.replace(/app\.asar([\\/])/i, "app.asar.unpacked$1");
    if (unpacked !== raw && fs.existsSync(unpacked)) return unpacked;
    return raw;
}

/**
 * Multi-core worker_threads pool for parallel OpenType parsing, hashing,
 * icon-pack filtering, and direct disk copying across all CPU cores.
 */
async function runFontImportWorkerPool(tasks, { fontsDir = "", copyFiles = true, onBatchDone = null } = {}) {
    if (!tasks || tasks.length === 0) return [];

    const CHUNK_SIZE = 16;
    const chunks = [];
    for (let i = 0; i < tasks.length; i += CHUNK_SIZE) {
        chunks.push(tasks.slice(i, i + CHUNK_SIZE));
    }

    const cpuCount = Math.max(1, (os.cpus() || []).length);
    const workerCount = Math.min(Math.max(cpuCount, 2), 8, chunks.length);
    const workerScript = resolveWorkerScriptPath();

    // Small batch (< 8 items): avoid worker startup overhead, process inline
    if (tasks.length < 8 || !fs.existsSync(workerScript)) {
        const inlineResults = [];
        for (const t of tasks) {
            try {
                const parsed = parseFontFile(t.srcPath);
                parsed.isIconFont = detectIconOrSymbolPack({
                    familyName: parsed.family,
                    caption: t.caption || "",
                    script: parsed.script,
                    puaCount: parsed.capabilities?.puaCount || 0,
                    enLetterCount: parsed.capabilities?.enLetterCount || 0,
                });
                if (copyFiles && fontsDir && !isSystemOrInstalledFontPath(t.srcPath) && t.copyFile !== false) {
                    const famDir = path.join(fontsDir, slugify(parsed.family));
                    paths.ensureDir(famDir);
                    const cleanName = path.basename(t.srcPath).replace(/[<>:"/\\|?*]/g, "_");
                    const destPath = path.join(famDir, cleanName);
                    if (!fs.existsSync(destPath)) fs.copyFileSync(t.srcPath, destPath);
                    parsed.installedPath = destPath;
                } else {
                    parsed.installedPath = t.srcPath;
                }
                parsed.sourcePath = t.srcPath;
                parsed.sourceFileName = path.basename(t.srcPath);
                inlineResults.push({ ok: true, parsed, taskIndex: t.taskIndex });
            } catch {}
        }
        if (onBatchDone) onBatchDone(inlineResults);
        return inlineResults;
    }

    const allResults = [];
    let nextChunkIdx = 0;

    return new Promise((resolve) => {
        let finishedWorkers = 0;
        let failed = false;

        const finishOneWorker = () => {
            finishedWorkers++;
            if (finishedWorkers >= workerCount) {
                resolve(allResults);
            }
        };

        const runFallbackRemaining = () => {
            const remTasks = [];
            while (nextChunkIdx < chunks.length) {
                remTasks.push(...chunks[nextChunkIdx++]);
            }
            for (const t of remTasks) {
                try {
                    const parsed = parseFontFile(t.srcPath);
                    parsed.isIconFont = detectIconOrSymbolPack({
                        familyName: parsed.family,
                        caption: t.caption || "",
                        script: parsed.script,
                        puaCount: parsed.capabilities?.puaCount || 0,
                        enLetterCount: parsed.capabilities?.enLetterCount || 0,
                    });
                    if (copyFiles && fontsDir) {
                        const famDir = path.join(fontsDir, slugify(parsed.family));
                        paths.ensureDir(famDir);
                        const cleanName = path.basename(t.srcPath).replace(/[<>:"/\\|?*]/g, "_");
                        const destPath = path.join(famDir, cleanName);
                        if (!fs.existsSync(destPath)) fs.copyFileSync(t.srcPath, destPath);
                        parsed.installedPath = destPath;
                    } else {
                        parsed.installedPath = t.srcPath;
                    }
                    parsed.sourcePath = t.srcPath;
                    parsed.sourceFileName = path.basename(t.srcPath);
                    const okItem = { ok: true, parsed, taskIndex: t.taskIndex };
                    allResults.push(okItem);
                    if (onBatchDone) onBatchDone([okItem]);
                } catch {}
            }
        };

        for (let w = 0; w < workerCount; w++) {
            let worker;
            try {
                worker = new Worker(workerScript);
            } catch {
                if (!failed) {
                    failed = true;
                    runFallbackRemaining();
                }
                finishOneWorker();
                continue;
            }

            const sendNext = () => {
                if (nextChunkIdx >= chunks.length) {
                    worker.terminate().catch(() => {});
                    finishOneWorker();
                    return;
                }
                const batchId = nextChunkIdx++;
                worker.postMessage({
                    batchId,
                    tasks: chunks[batchId],
                    fontsDir,
                    copyFiles,
                });
            };

            worker.on("message", (msg) => {
                if (Array.isArray(msg?.results)) {
                    for (const r of msg.results) {
                        if (r.ok) allResults.push(r);
                    }
                    if (onBatchDone) onBatchDone(msg.results);
                }
                sendNext();
            });

            worker.on("error", () => {
                if (!failed) {
                    failed = true;
                    runFallbackRemaining();
                }
                worker.terminate().catch(() => {});
                finishOneWorker();
            });

            sendNext();
        }
    });
}

function recomputeFamilySummaryMetrics(famDoc) {
    const faces = famDoc.faces || [];
    const weights = faces.map((f) => f.opticalWeight || f.weightClass || 400);
    famDoc.minWeight = weights.length ? Math.min(...weights) : 400;
    famDoc.maxWeight = weights.length ? Math.max(...weights) : 400;
    famDoc.weightClass = famDoc.minWeight;

    const primary =
        faces.find((f) => /^(regular|roman|normal|book|medium)$/i.test(f.style)) ||
        faces[0];
    if (primary) {
        famDoc.postscript = primary.ps;
        if (!famDoc.widthProportion) famDoc.widthProportion = primary.widthProportion || "normal";
        if (!famDoc.contrast) famDoc.contrast = primary.contrast || "medium";
    }
}

function areSameBaseFamilyGroup(families) {
    if (families.length <= 1) return true;
    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]/gi, "");
    const bases = families.map((f) => norm(f.family)).filter(Boolean);
    if (bases.length < 2) return false;
    const shortest = bases.reduce((a, b) => (a.length <= b.length ? a : b));
    if (shortest.length < 4) return false;
    return bases.every((b) => b.startsWith(shortest));
}

function getFastFileFingerprint(filePath) {
    let fd = null;
    try {
        const st = fs.statSync(filePath);
        if (!st.isFile() || st.size === 0) return null;
        fd = fs.openSync(filePath, "r");
        const chunkLen = Math.min(16384, st.size);
        const buf = Buffer.allocUnsafe(chunkLen);
        const bytesRead = fs.readSync(fd, buf, 0, chunkLen, 0);
        const h = crypto.createHash("md5").update(buf.subarray(0, bytesRead)).digest("hex").slice(0, 10);
        return `${st.size}:${h}`;
    } catch {
        return null;
    } finally {
        if (fd !== null) {
            try { fs.closeSync(fd); } catch {}
        }
    }
}

function deduplicatePackPosters(db) {
    const hashCache = new Map();
    const groups = new Map();

    const getImgHash = (p) => {
        if (!p) return null;
        if (hashCache.has(p)) return hashCache.get(p);
        const h = getFastFileFingerprint(p);
        hashCache.set(p, h);
        return h;
    };

    for (const fam of db.families) {
        normalizeFamilyThumbnails(fam);
        for (const tp of fam.thumbnails) {
            const h = getImgHash(tp);
            if (!h) continue;
            if (!groups.has(h)) groups.set(h, new Set());
            groups.get(h).add(fam);
        }
    }

    let deduplicatedCount = 0;
    for (const [h, famSet] of groups.entries()) {
        const fams = Array.from(famSet);
        if (fams.length >= 6 && !areSameBaseFamilyGroup(fams)) {
            for (const fam of fams) {
                const removed = [];
                fam.thumbnails = fam.thumbnails.filter((tp) => {
                    if (getImgHash(tp) === h) {
                        removed.push(tp);
                        return false;
                    }
                    return true;
                });
                if (removed.length > 0 && !fam.packPosterPath) {
                    fam.packPosterPath = removed[0];
                }
                fam.posterPath = fam.thumbnails[0] || "";
                deduplicatedCount++;
            }
        }
    }
    return deduplicatedCount;
}

function categorizeIconFontsInDb(db) {
    const categorized = [];
    for (const fam of db.families || []) {
        if (fam.manualOverride) {
            if (fam.isIconFont) categorized.push(fam.family);
            continue;
        }
        const isIcon = Boolean(
            detectIconOrSymbolPack({
                familyName: fam.family,
                caption: fam.caption || "",
                script: fam.script,
                puaCount: fam.capabilities?.puaCount || 0,
                enLetterCount: fam.capabilities?.enLetterCount || 0,
            })
        );
        fam.isIconFont = isIcon;
        if (isIcon) categorized.push(fam.family);
    }
    return categorized;
}

function normExactFamilyKey(name) {
    return String(name || "")
        .trim()
        .replace(/\s+/g, " ")
        .toLowerCase();
}

function getFaceExt(fc) {
    return path.extname(fc?.file_path || fc?.sourceFileName || fc?.ext || "").toLowerCase();
}

function getFaceStem(fc) {
    const raw = fc?.sourceFileName || fc?.file_path || "";
    const ext = path.extname(raw);
    return path.basename(raw, ext).trim().replace(/\s+/g, " ").toLowerCase();
}

function getFaceExactPs(fc) {
    return String(fc?.ps || "").trim().replace(/\s+/g, "").toLowerCase();
}

function isVariableFaceRecord(fc) {
    return /vf\b|variable|gx$|\[/i.test(`${fc?.ps || ""} ${fc?.sourceFileName || ""}`);
}

function scoreFacePreference(fc) {
    let score = 0;
    if (fc?.file_path && fs.existsSync(fc.file_path)) score += 10000;
    const ext = getFaceExt(fc);
    if (ext === ".otf") score += 200;
    else if (ext === ".ttf") score += 100;
    score += Math.min(Number(fc?.glyphCount) || 0, 5000) * 0.01;
    score += Math.min(Number(fc?.fileSize) || 0, 5000000) * 0.000001;
    return score;
}

/**
 * Automatically deduplicates exact same family names and duplicate faces
 * (including exact same font in different formats such as .ttf vs .otf).
 * Prefers .otf over .ttf and safely deletes redundant copies only inside VAULT_FONTS_DIR.
 */
function deduplicateVaultFonts(db) {
    const fontsDir = path.resolve(paths.VAULT_FONTS_DIR).toLowerCase();
    let removedFamiliesCount = 0;
    let removedFacesCount = 0;
    const removedExamples = [];

    // Pass 1: Merge duplicate families sharing exact same normalized family name
    const mergedByKey = new Map();
    const dedupFamilies = [];

    for (const fam of db.families || []) {
        const key = normExactFamilyKey(fam.family);
        if (!key) continue;

        if (!mergedByKey.has(key)) {
            mergedByKey.set(key, fam);
            dedupFamilies.push(fam);
            continue;
        }

        const primary = mergedByKey.get(key);
        removedFamiliesCount++;

        primary.faces = [...(primary.faces || []), ...(fam.faces || [])];
        const thumbSet = new Set([...(primary.thumbnails || []), ...(fam.thumbnails || [])]);
        primary.thumbnails = Array.from(thumbSet);
        primary.posterPath = primary.thumbnails[0] || "";
        primary.removedThumbnails = Array.from(
            new Set([...(primary.removedThumbnails || []), ...(fam.removedThumbnails || [])])
        );
        primary.styles = Array.from(new Set([...(primary.styles || []), ...(fam.styles || [])]));
        primary.sourceFileNames = Array.from(
            new Set([...(primary.sourceFileNames || []), ...(fam.sourceFileNames || [])])
        );
        if (fam.isSystemInstalled) {
            primary.isSystemInstalled = true;
            if (!primary.systemOrigin && fam.systemOrigin) primary.systemOrigin = fam.systemOrigin;
        }
        if (fam.caption && (!primary.caption || fam.caption.length > primary.caption.length)) {
            primary.caption = fam.caption;
        }
        if (fam.supports_arabic) primary.supports_arabic = true;
        if (fam.supports_latin) primary.supports_latin = true;
        if (primary.supports_arabic && primary.supports_latin) primary.script = "AR/EN";
    }

    // Pass 2: Deduplicate faces inside each family (exact duplicate + cross-format .ttf/.otf duplicate)
    const droppedPaths = [];
    for (const fam of dedupFamilies) {
        const faces = fam.faces || [];
        if (faces.length <= 1) continue;

        const sorted = faces
            .map((fc, idx) => ({ fc, idx, score: scoreFacePreference(fc) }))
            .sort((a, b) => b.score - a.score || a.idx - b.idx);

        const kept = [];
        for (const entry of sorted) {
            const fc = entry.fc;
            const psKey = getFaceExactPs(fc);
            const stemKey = getFaceStem(fc);
            const ext = getFaceExt(fc);
            const isVar = isVariableFaceRecord(fc);
            const styleKey = (fc.style || "Regular").trim().toLowerCase();

            const dupOf = kept.find((k) => {
                if (k.fileHash && fc.fileHash && k.fileHash === fc.fileHash) return true;
                const kPs = getFaceExactPs(k);
                if (psKey && kPs && psKey === kPs) return true;
                const kStem = getFaceStem(k);
                if (stemKey.length >= 3 && kStem && stemKey === kStem && isVar === isVariableFaceRecord(k)) {
                    return true;
                }
                const kExt = getFaceExt(k);
                const kStyle = (k.style || "Regular").trim().toLowerCase();
                if (ext && kExt && ext !== kExt && !isVar && !isVariableFaceRecord(k) && styleKey === kStyle) {
                    return true;
                }
                return false;
            });

            if (dupOf) {
                removedFacesCount++;
                if (removedExamples.length < 25) {
                    removedExamples.push({
                        family: fam.family,
                        kept: `${dupOf.ps || dupOf.sourceFileName} (${getFaceExt(dupOf)})`,
                        removed: `${fc.ps || fc.sourceFileName} (${ext})`,
                    });
                }
                if (fc.file_path && fc.file_path !== dupOf.file_path) {
                    droppedPaths.push(fc.file_path);
                }
            } else {
                kept.push(fc);
            }
        }

        if (kept.length !== faces.length) {
            kept.sort((a, b) => (a.weightClass || 400) - (b.weightClass || 400));
            fam.faces = kept;
            recomputeFamilySummaryMetrics(fam);
        }
    }

    db.families = dedupFamilies;

    // Safely delete dropped duplicate files ONLY if inside VAULT_FONTS_DIR and unreferenced
    if (droppedPaths.length > 0) {
        const activePaths = new Set();
        for (const fam of db.families) {
            for (const fc of fam.faces || []) {
                if (fc.file_path) activePaths.add(path.resolve(fc.file_path).toLowerCase());
            }
        }
        for (const dp of droppedPaths) {
            try {
                const resolved = path.resolve(dp);
                const lower = resolved.toLowerCase();
                if (!activePaths.has(lower) && lower.startsWith(fontsDir + path.sep.toLowerCase()) && fs.existsSync(resolved)) {
                    fs.unlinkSync(resolved);
                }
            } catch {}
        }
    }

    db.version = 4;
    return { removedFamiliesCount, removedFacesCount, removedExamples };
}

function buildDbIndexContext(db) {
    const famByKey = new Map();
    const posterExistsCache = new Map();
    for (const fam of db.families || []) {
        const key = normExactFamilyKey(fam.family);
        if (key && !famByKey.has(key)) famByKey.set(key, fam);
    }
    return {
        famByKey,
        posterExistsCache,
        existsCached(p) {
            if (!p) return false;
            if (posterExistsCache.has(p)) return posterExistsCache.get(p);
            const ok = fs.existsSync(p);
            posterExistsCache.set(p, ok);
            return ok;
        },
    };
}

function applyParsedFontToDb(db, item, meta = {}, ctx = null, nowIso = new Date().toISOString()) {
    const famKey = normExactFamilyKey(item.family);
    if (!famKey) return null;

    const isIconFont = Boolean(
        item.isIconFont ||
            detectIconOrSymbolPack({
                familyName: item.family,
                caption: meta.caption || "",
                script: item.script,
                puaCount: item.capabilities?.puaCount || 0,
                enLetterCount: item.capabilities?.enLetterCount || 0,
            })
    );

    let famDoc = ctx
        ? ctx.famByKey.get(famKey)
        : db.families.find((f) => normExactFamilyKey(f.family) === famKey);

    const autoTags = autoTagFontStyles({
        familyName: item.family,
        caption: meta.caption || "",
        weightClass: item.weightClass,
        contrast: item.contrast || "medium",
        supportsArabic: Boolean(item.supports_arabic),
        latinClasses: item.latinClasses || [],
    });

    const incomingThumbs = [];
    if (Array.isArray(meta.thumbnails)) incomingThumbs.push(...meta.thumbnails);
    if (meta.posterPath) incomingThumbs.push(meta.posterPath);
    const checkExists = ctx ? (tp) => ctx.existsCached(tp) : (tp) => fs.existsSync(tp);
    const validIncomingThumbs = incomingThumbs.filter(
        (tp, idx) => tp && incomingThumbs.indexOf(tp) === idx && checkExists(tp)
    );

    const faceObj = {
        ps: item.postscript,
        style: item.style,
        weightClass: item.weightClass || 400,
        widthProportion: item.widthProportion || "normal",
        contrast: item.contrast || "medium",
        file_path: item.installedPath,
        sourcePath: item.sourcePath || item.installedPath,
        watchedRoot: meta.watchedRoot || "",
        inPlaceLinked: Boolean(meta.linkInPlace),
        sourceFileName: item.sourceFileName || path.basename(item.installedPath || ""),
        fileHash: item.fileHash,
        ext: item.ext,
        fileSize: item.fileSize,
        glyphCount: item.glyphCount,
        isVariable: Boolean(item.variableAxes?.length > 0),
        variableAxes: Array.isArray(item.variableAxes) ? item.variableAxes : [],
    };

    if (!famDoc) {
        famDoc = {
            id: crypto.createHash("md5").update(famKey).digest("hex").slice(0, 12),
            family: item.family,
            postscript: item.postscript,
            foundry: item.foundry || "",
            designer: item.designer || "",
            fontDescription: item.fontDescription || "",
            script: item.script,
            isIconFont,
            supports_arabic: item.supports_arabic,
            supports_latin: item.supports_latin,
            weightClass: item.weightClass || 400,
            minWeight: item.weightClass || 400,
            maxWeight: item.weightClass || 400,
            widthProportion: item.widthProportion || "normal",
            contrast: item.contrast || "medium",
            contrastRatio: null,
            visualAnalyzed: false,
            capabilities: item.capabilities || {
                isVariable: false,
                supportsTashkeel: false,
                supportsArabicIndicNumerals: false,
                isBilingual: item.script === "AR/EN",
            },
            styles: autoTags,
            caption: meta.caption || "",
            posterPath: validIncomingThumbs[0] || "",
            thumbnails: validIncomingThumbs,
            posterSources: meta.posterSources ? { ...meta.posterSources } : {},
            webLookupStatus: "",
            webSource: "",
            channel: meta.channel || "",
            messageId: meta.messageId || null,
            messageDate: meta.messageDate || null,
            addedAt: nowIso,
            source: meta.source || "telegram",
            isSystemInstalled: Boolean(meta.isSystemInstalled || item.isSystemInstalled),
            systemOrigin: meta.systemOrigin || item.systemOrigin || "",
            sourceFileNames: [meta.sourceArchiveName || faceObj.sourceFileName].filter(Boolean),
            glyphSample: item.glyphSample || { ar: [], en: [] },
            variableAxes: Array.isArray(item.variableAxes) ? item.variableAxes : [],
            variableInstances: Array.isArray(item.variableInstances) ? item.variableInstances : [],
            faces: [faceObj],
        };
        db.families.push(famDoc);
        if (ctx) ctx.famByKey.set(famKey, famDoc);
    } else {
        const existingFaceIdx = famDoc.faces.findIndex(
            (f) => f.ps === faceObj.ps || (f.fileHash && f.fileHash === faceObj.fileHash)
        );
        if (existingFaceIdx >= 0) {
            famDoc.faces[existingFaceIdx] = { ...famDoc.faces[existingFaceIdx], ...faceObj };
        } else {
            famDoc.faces.push(faceObj);
        }
        famDoc.faces.sort((a, b) => (a.weightClass || 400) - (b.weightClass || 400));

        if (isIconFont) famDoc.isIconFont = true;
        else if (typeof famDoc.isIconFont !== "boolean") famDoc.isIconFont = false;
        if (item.supports_arabic) famDoc.supports_arabic = true;
        if (item.supports_latin) famDoc.supports_latin = true;
        famDoc.script = famDoc.supports_arabic && famDoc.supports_latin
            ? "AR/EN"
            : famDoc.supports_arabic
                ? "AR"
                : item.script || famDoc.script;

        const caps = famDoc.capabilities || {};
        const newCaps = item.capabilities || {};
        famDoc.capabilities = {
            isVariable: Boolean(caps.isVariable || newCaps.isVariable),
            supportsTashkeel: Boolean(caps.supportsTashkeel || newCaps.supportsTashkeel),
            supportsArabicIndicNumerals: Boolean(caps.supportsArabicIndicNumerals || newCaps.supportsArabicIndicNumerals),
            supportsCyrillic: Boolean(caps.supportsCyrillic || newCaps.supportsCyrillic),
            hasItalic: Boolean(caps.hasItalic || newCaps.hasItalic),
            isMonospace: Boolean(caps.isMonospace || newCaps.isMonospace),
            isBilingual: famDoc.script === "AR/EN",
            puaCount: Math.max(caps.puaCount || 0, newCaps.puaCount || 0),
            enLetterCount: Math.max(caps.enLetterCount || 0, newCaps.enLetterCount || 0),
        };

        const tagSet = new Set([...(famDoc.styles || []), ...autoTags]);
        famDoc.styles = Array.from(tagSet);

        if (meta.caption && (!famDoc.caption || meta.caption.length > famDoc.caption.length)) {
            famDoc.caption = meta.caption;
        }
        if (validIncomingThumbs.length > 0) {
            const blockedSet = new Set(famDoc.removedThumbnails || []);
            const filteredIncoming = validIncomingThumbs.filter((tp) => !blockedSet.has(tp));
            const existingValid = (famDoc.thumbnails || []).filter(
                (tp) => !blockedSet.has(tp) && !String(tp).toLowerCase().includes("generated_thumbnails") && checkExists(tp)
            );
            const mergedThumbs = Array.from(new Set([...filteredIncoming, ...existingValid]));
            famDoc.thumbnails = mergedThumbs;
            famDoc.posterPath = mergedThumbs[0] || "";
            deduplicateFamilyThumbnails(famDoc);
        }
        if (meta.posterSources && Object.keys(meta.posterSources).length > 0) {
            famDoc.posterSources = { ...(famDoc.posterSources || {}), ...meta.posterSources };
        }
        if (meta.isSystemInstalled || item.isSystemInstalled) {
            famDoc.isSystemInstalled = true;
            if (!famDoc.systemOrigin && (meta.systemOrigin || item.systemOrigin)) {
                famDoc.systemOrigin = meta.systemOrigin || item.systemOrigin;
            }
        }
        if (meta.source && meta.source !== "local" && meta.source !== "system") {
            famDoc.source = meta.source;
        }
        if (meta.messageId && !famDoc.messageId) {
            famDoc.messageId = meta.messageId;
            famDoc.messageDate = meta.messageDate || famDoc.messageDate;
        }
        const srcSet = new Set([...(famDoc.sourceFileNames || []), meta.sourceArchiveName || faceObj.sourceFileName].filter(Boolean));
        famDoc.sourceFileNames = Array.from(srcSet);

        if (item.glyphSample && (!famDoc.glyphSample || (item.glyphSample.ar?.length || 0) > (famDoc.glyphSample.ar?.length || 0))) {
            famDoc.glyphSample = item.glyphSample;
        }
        if (item.foundry && !famDoc.foundry) famDoc.foundry = item.foundry;
        if (item.designer && !famDoc.designer) famDoc.designer = item.designer;
        if (item.fontDescription && !famDoc.fontDescription) famDoc.fontDescription = item.fontDescription;
        if (Array.isArray(item.variableAxes) && item.variableAxes.length > 0 && (!Array.isArray(famDoc.variableAxes) || famDoc.variableAxes.length === 0)) {
            famDoc.variableAxes = item.variableAxes;
        }
        if (Array.isArray(item.variableInstances) && item.variableInstances.length > 0 && (!Array.isArray(famDoc.variableInstances) || famDoc.variableInstances.length === 0)) {
            famDoc.variableInstances = item.variableInstances;
        }
        recomputeFamilySummaryMetrics(famDoc);
    }

    return famDoc;
}

function mergeParsedFontsIntoDb(parsedList, meta = {}) {
    if (!parsedList || parsedList.length === 0) return [];
    const db = loadVaultDb();
    const ctx = buildDbIndexContext(db);
    const nowIso = new Date().toISOString();
    const touchedFamilies = [];

    for (const item of parsedList) {
        const famDoc = applyParsedFontToDb(db, item, meta, ctx, nowIso);
        if (famDoc && !touchedFamilies.some((t) => t.id === famDoc.id)) {
            touchedFamilies.push(famDoc);
        }
    }

    if (meta.messageId && !db.processedMessageIds.includes(meta.messageId)) {
        db.processedMessageIds.push(meta.messageId);
    }

    deduplicateVaultFonts(db);
    if (!meta.skipPosterDedup) {
        deduplicatePackPosters(db);
    }
    saveVaultDb(db);
    return touchedFamilies;
}

async function ingestFontSourceFile(sourceFilePath, meta = {}) {
    paths.ensureVaultDirectories();
    const jobId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const tempDir = path.join(paths.VAULT_DOWNLOADS_DIR, `extract_${jobId}`);
    const parsedItems = [];
    const sourceArchiveName = path.basename(sourceFilePath);

    try {
        const extractedFiles = await extractFontArchive(sourceFilePath, tempDir);
        const seenHashes = new Set();

        for (const fontFile of extractedFiles) {
            try {
                const parsed = parseFontFile(fontFile);
                if (seenHashes.has(parsed.fileHash)) continue;
                seenHashes.add(parsed.fileHash);

                const famDir = path.join(paths.VAULT_FONTS_DIR, slugify(parsed.family));
                paths.ensureDir(famDir);

                const cleanFileName = path.basename(fontFile).replace(/[<>:"/\\|?*]/g, "_");
                const destPath = path.join(famDir, cleanFileName);
                if (!fs.existsSync(destPath)) {
                    fs.copyFileSync(fontFile, destPath);
                }
                parsed.installedPath = destPath;
                parsed.sourceFileName = path.basename(fontFile);
                parsedItems.push(parsed);
            } catch {}
        }
    } finally {
        try {
            fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {}
    }

    const families = mergeParsedFontsIntoDb(parsedItems, { ...meta, sourceArchiveName });
    if (/\.(rar|zip|7z)$/i.test(sourceArchiveName)) {
        try {
            const st = fs.statSync(sourceFilePath);
            const archKey = `${sourceArchiveName}:${st.size}`;
            const db = loadVaultDb();
            if (!db.processedArchives.includes(archKey)) {
                db.processedArchives.push(archKey);
                saveVaultDb(db);
            }
        } catch {}
    }
    return {
        parsedCount: parsedItems.length,
        families,
    };
}

function collectFilesRecursive(targetPath, acc = [], skipWebFontSubdirs = true) {
    if (!fs.existsSync(targetPath)) return acc;
    let stat;
    try {
        stat = fs.statSync(targetPath);
    } catch {
        return acc;
    }
    if (stat.isFile()) {
        acc.push(targetPath);
        return acc;
    }
    let entries = [];
    try {
        entries = fs.readdirSync(targetPath, { withFileTypes: true });
    } catch {
        return acc;
    }
    const webDirRx = /^web[\s_-]*fonts?(\s*&\s*demo)?$|^webfont$/i;
    for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
        if (entry.isDirectory() && skipWebFontSubdirs && webDirRx.test(entry.name)) {
            continue;
        }
        collectFilesRecursive(path.join(targetPath, entry.name), acc, skipWebFontSubdirs);
    }
    return acc;
}

/**
 * Fallback importer for:
 *  - Telegram Desktop HTML (`messages*.html`) & JSON (`result.json`) exports with Multi-Rule Photo Matching
 *  - Local folder(s) (recursively across all subfolders) / .zip / .rar / .7z / .ttf / .otf files
 */
async function importLocalSources(inputPaths, onProgress = null, opts = {}) {
    const SUPPORTED = new Set([".zip", ".rar", ".7z", ".ttf", ".otf"]);
    const cfgAtImport = loadConfig();
    const useLinkInPlace = opts.linkInPlace !== undefined
        ? Boolean(opts.linkInPlace)
        : cfgAtImport.settings?.linkImportedFoldersInPlace !== false;
    const importedDirs = [];
    let parsedFaces = 0;

    const telegramExports = [];
    const localQueue = [];

    for (const p of inputPaths) {
        if (!fs.existsSync(p)) continue;
        const stat = fs.statSync(p);

        if (stat.isDirectory()) {
            recordImportRoot(p);
            importedDirs.push(path.resolve(p));
            const tgExport = loadTelegramExportFromDir(p);
            if (tgExport) {
                telegramExports.push(tgExport);
                continue;
            }
            // Check 1-level child folders for Telegram export folders too
            let foundChildExports = false;
            for (const sub of fs.readdirSync(p, { withFileTypes: true })) {
                if (sub.isDirectory()) {
                    const subPath = path.join(p, sub.name);
                    const subExp = loadTelegramExportFromDir(subPath);
                    if (subExp) {
                        recordImportRoot(subPath);
                        telegramExports.push(subExp);
                        foundChildExports = true;
                    }
                }
            }
            if (foundChildExports) continue;

            const collected = collectFilesRecursive(p).filter((f) =>
                SUPPORTED.has(path.extname(f).toLowerCase())
            );
            for (const f of collected) {
                localQueue.push({ file: f, root: p });
            }
        } else if (path.basename(p).toLowerCase() === "result.json") {
            const exportDir = path.dirname(p);
            recordImportRoot(exportDir);
            const { channelName, records } = parseTelegramJsonExport(p);
            telegramExports.push({
                kind: "telegram-json",
                exportDir,
                channelName,
                entries: pairTelegramRecords(records),
            });
        } else if (/^messages\d*\.html$/i.test(path.basename(p))) {
            const exportDir = path.dirname(p);
            recordImportRoot(exportDir);
            const tgExport = loadTelegramExportFromDir(exportDir);
            if (tgExport) telegramExports.push(tgExport);
        } else if (SUPPORTED.has(path.extname(p).toLowerCase())) {
            localQueue.push({ file: p, root: path.dirname(p) });
        }
    }

    const totalExportEntries = telegramExports.reduce((sum, ex) => sum + ex.entries.length, 0);
    const grandTotal = totalExportEntries + localQueue.length;

    const FONT_ONLY = new Set([".ttf", ".otf"]);
    const ARCHIVES = new Set([".zip", ".rar", ".7z"]);

    const directFontTasks = [];
    const archiveQueue = [];

    // 1. Collect Telegram HTML / JSON entries (splitting direct fonts vs archives)
    for (const exp of telegramExports) {
        for (const entry of exp.entries) {
            const ext = path.extname(entry.filePath || entry.fileName || "").toLowerCase();
            const meta = {
                caption: entry.caption,
                posterPath: entry.posterPath,
                thumbnails: entry.thumbnails || [],
                channel: entry.channelName || exp.channelName,
                messageId: entry.messageId,
                messageDate: entry.isoDate,
                source: exp.kind,
                sourceArchiveName: path.basename(entry.filePath || entry.fileName || ""),
            };
            if (FONT_ONLY.has(ext)) {
                const isSysPath = isSystemOrInstalledFontPath(entry.filePath);
                directFontTasks.push({
                    srcPath: entry.filePath,
                    caption: meta.caption || "",
                    meta: isSysPath ? { ...meta, linkInPlace: true, isSystemInstalled: true } : meta,
                    copyFile: !useLinkInPlace && !isSysPath,
                });
            } else if (ARCHIVES.has(ext)) {
                archiveQueue.push({ archivePath: entry.filePath, meta });
            }
        }
    }

    // 2. Collect generic local files (universal folder poster matching + zero redundant copies)
    const folderPosterCache = new Map();
    for (const item of localQueue) {
        const ext = path.extname(item.file).toLowerCase();
        const pkgMatch = findLocalPostersForFont(item.file, item.root, folderPosterCache);
        const parentName = path.basename(path.dirname(item.file));
        const folderHint =
            pkgMatch.packageName ||
            (parentName && parentName !== path.basename(item.root) && parentName.toLowerCase() !== "files"
                ? parentName
                : "");
        const meta = {
            caption: folderHint,
            posterPath: pkgMatch.thumbnails[0] || "",
            thumbnails: pkgMatch.thumbnails,
            posterSources: pkgMatch.sourceMap || {},
            watchedRoot: path.resolve(item.root),
            linkInPlace: useLinkInPlace,
            source: "local",
            sourceArchiveName: path.basename(item.file),
        };
        if (FONT_ONLY.has(ext)) {
            const isSysPath = isSystemOrInstalledFontPath(item.file);
            directFontTasks.push({
                srcPath: item.file,
                caption: folderHint,
                meta: isSysPath ? { ...meta, linkInPlace: true, isSystemInstalled: true } : meta,
                copyFile: !useLinkInPlace && !isSysPath,
            });
        } else if (ARCHIVES.has(ext)) {
            archiveQueue.push({ archivePath: item.file, meta });
        }
    }

    paths.ensureVaultDirectories();
    const db = loadVaultDb();
    const ctx = buildDbIndexContext(db);
    const nowIso = new Date().toISOString();
    const touchedSet = new Set();

    const tempDirs = [];
    const extractedFontTasks = [];
    let processedUnits = 0;
    let lastEmitTs = 0;

    const emitProgress = (currentName, totalUnits, force = false) => {
        if (!onProgress) return;
        const now = Date.now();
        if (!force && now - lastEmitTs < 120) return;
        lastEmitTs = now;
        onProgress({
            processed: Math.min(processedUnits, totalUnits),
            total: Math.max(totalUnits, 1),
            importedFamilies: touchedSet.size,
            parsedFaces,
            current: currentName,
        });
    };

    try {
        // Phase A: Extract archives in parallel (4 concurrent workers)
        if (archiveQueue.length > 0) {
            const batchId = Date.now();
            let archCursor = 0;
            const extractConcurrency = Math.min(4, archiveQueue.length);

            const extractWorker = async () => {
                while (archCursor < archiveQueue.length) {
                    const idx = archCursor++;
                    const archItem = archiveQueue[idx];
                    const tempDir = path.join(paths.VAULT_DOWNLOADS_DIR, `bulk_${batchId}_${idx}`);
                    tempDirs.push(tempDir);
                    try {
                        const extracted = await extractFontArchiveWithMedia(archItem.archivePath, tempDir);
                        let mergedMeta = archItem.meta;
                        if (extracted.images && extracted.images.length > 0) {
                            const archiveCopied = extracted.images
                                .slice(0, 8)
                                .map((imgP, imgIdx) => copyPosterToVault(imgP, `${archItem.archivePath}|${imgIdx}`))
                                .filter(Boolean);
                            if (archiveCopied.length > 0) {
                                const combined = Array.from(new Set([...(archItem.meta.thumbnails || []), ...archiveCopied]));
                                mergedMeta = {
                                    ...archItem.meta,
                                    thumbnails: combined,
                                    posterPath: combined[0] || archItem.meta.posterPath || "",
                                };
                            }
                        }
                        for (const fPath of extracted.fonts) {
                            extractedFontTasks.push({
                                srcPath: fPath,
                                caption: mergedMeta.caption || "",
                                meta: mergedMeta,
                            });
                        }
                        const archName = path.basename(archItem.archivePath);
                        const st = fs.statSync(archItem.archivePath);
                        const archKey = `${archName}:${st.size}`;
                        if (!db.processedArchives.includes(archKey)) {
                            db.processedArchives.push(archKey);
                        }
                    } catch {}
                    processedUnits++;
                    emitProgress(path.basename(archItem.archivePath), directFontTasks.length + archiveQueue.length);
                }
            };

            await Promise.all(Array.from({ length: extractConcurrency }, extractWorker));
        }

        // Phase B: Parse + optionally copy direct fonts vs copy extracted fonts across CPU cores
        const effectiveTotal = archiveQueue.length + directFontTasks.length + extractedFontTasks.length;
        const seenWorkerHashes = new Set();
        const WAVE_SIZE = 1500;

        const processWorkerBatchGroup = async (tasksGroup, shouldCopyFiles) => {
            const indexed = tasksGroup.map((t, i) => ({ ...t, taskIndex: i }));
            for (let wStart = 0; wStart < indexed.length; wStart += WAVE_SIZE) {
                const waveSlice = indexed.slice(wStart, wStart + WAVE_SIZE);
                await runFontImportWorkerPool(waveSlice, {
                    fontsDir: paths.VAULT_FONTS_DIR,
                    copyFiles: shouldCopyFiles,
                    onBatchDone: (results) => {
                        let lastLabel = "";
                        for (const r of results) {
                            processedUnits++;
                            const taskObj = indexed[r.taskIndex];
                            const meta = taskObj?.meta || { source: "local" };
                            if (!r.ok || !r.parsed) continue;
                            if (seenWorkerHashes.has(r.parsed.fileHash)) continue;
                            seenWorkerHashes.add(r.parsed.fileHash);

                            const famDoc = applyParsedFontToDb(db, r.parsed, meta, ctx, nowIso);
                            if (famDoc) {
                                touchedSet.add(famDoc.id);
                                parsedFaces++;
                                lastLabel = famDoc.family;
                            }
                            if (meta.messageId && !db.processedMessageIds.includes(meta.messageId)) {
                                db.processedMessageIds.push(meta.messageId);
                            }
                        }
                        emitProgress(lastLabel || "Importing fonts…", effectiveTotal);
                    },
                });
            }
        };

        const inPlaceTasks = directFontTasks.filter((t) => t.copyFile === false);
        const copyDirectTasks = directFontTasks.filter((t) => t.copyFile !== false);
        await processWorkerBatchGroup(inPlaceTasks, false);
        await processWorkerBatchGroup([...copyDirectTasks, ...extractedFontTasks], true);

        // Deduplicate & persist DB ONCE at the end instead of per-file O(N^2) serialization
        deduplicateVaultFonts(db);
        deduplicatePackPosters(db);
        saveVaultDb(db);

        if (cfgAtImport.settings?.autoWatchImportedFolders !== false && importedDirs.length > 0) {
            for (const dirP of importedDirs) {
                linkWatchedFolder(dirP, { linkInPlace: useLinkInPlace });
            }
        }
    } finally {
        for (const td of tempDirs) {
            try {
                fs.rmSync(td, { recursive: true, force: true });
            } catch {}
        }
    }

    if (onProgress) {
        const finalTotal = Math.max(archiveQueue.length + directFontTasks.length + extractedFontTasks.length, 1);
        onProgress({
            processed: finalTotal,
            total: finalTotal,
            importedFamilies: touchedSet.size,
            parsedFaces,
            current: "Complete",
        });
    }

    return {
        ok: true,
        totalFiles: directFontTasks.length + archiveQueue.length,
        importedFamilies: touchedSet.size,
        parsedFaces,
        db,
    };
}

/**
 * Re-scans known Telegram export folders (and removes bogus shared/broken posters)
 * to pair every indexed font family with its exact showcase poster & caption.
 */
function isTelegramExportFolder(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return false;
    if (fs.existsSync(path.join(dirPath, "result.json"))) return true;
    try {
        return fs.readdirSync(dirPath).some((f) => /^messages\d*\.html$/i.test(f));
    } catch {
        return false;
    }
}

function discoverCandidateExportDirs(extraDirs = [], db = null) {
    const cfg = loadConfig();
    const rawRoots = new Set([
        ...(extraDirs || []),
        ...(cfg.lastImportRoots || []),
        ...((cfg.watchedFolders || []).map((w) => w && w.path).filter(Boolean)),
    ]);
    if (db && Array.isArray(db.families)) {
        for (const fam of db.families) {
            for (const fc of fam.faces || []) {
                if (fc.watchedRoot) rawRoots.add(fc.watchedRoot);
            }
        }
    }

    const candidates = new Set();
    for (const rootDir of rawRoots) {
        if (!rootDir || !fs.existsSync(rootDir)) continue;
        const resolved = path.resolve(rootDir);
        candidates.add(resolved);
        try {
            if (!isTelegramExportFolder(resolved)) {
                for (const ent of fs.readdirSync(resolved, { withFileTypes: true })) {
                    if (ent.isDirectory()) {
                        const sub = path.join(resolved, ent.name);
                        if (isTelegramExportFolder(sub)) candidates.add(sub);
                    }
                }
            }
        } catch {}
    }

    const tgDownloads = path.join(os.homedir(), "Downloads", "Telegram Desktop");
    if (fs.existsSync(tgDownloads)) {
        try {
            for (const ent of fs.readdirSync(tgDownloads, { withFileTypes: true })) {
                if (ent.isDirectory()) {
                    candidates.add(path.join(tgDownloads, ent.name));
                }
            }
        } catch {}
    }
    return Array.from(candidates).filter((d) => fs.existsSync(d));
}

function buildTelegramExportIndex(dirs = []) {
    const byFileName = new Map();
    const allEntries = [];
    const scannedExportDirs = [];

    for (const d of dirs || []) {
        const exp = loadTelegramExportFromDir(d);
        if (!exp) continue;
        scannedExportDirs.push(d);
        for (const entry of exp.entries) {
            const enriched = {
                ...entry,
                kind: exp.kind,
                channel: entry.channelName || exp.channelName,
            };
            const key = String(entry.fileName || "").toLowerCase();
            if (key) byFileName.set(key, enriched);
            allEntries.push(enriched);
        }
    }
    return { byFileName, allEntries, scannedExportDirs };
}

function matchSingleFamilyLocalPhotos(fam, tgIndex, dirs = [], localFolderPosterCache = new Map(), opts = {}) {
    if (!fam) return false;
    const normStr = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]/gi, "");
    const blockedSet = new Set(fam.removedThumbnails || []);
    const byFileName = tgIndex?.byFileName || new Map();
    const allEntries = tgIndex?.allEntries || [];

    const candidateNames = new Set([
        ...(fam.sourceFileNames || []),
        ...(fam.faces || []).map((fc) => fc.sourceFileName || path.basename(fc.file_path || "")),
    ]);

    let hit = null;
    for (const nm of candidateNames) {
        if (!nm) continue;
        const found = byFileName.get(String(nm).toLowerCase());
        if (found) {
            hit = found;
            break;
        }
    }

    // Rule C fallback: fuzzy match (disabled for OS default system fonts; requires >= 4 chars on both sides)
    const isWinDefault = fam.systemOrigin === "windows" && fam.source === "system";
    if (!hit && !isWinDefault && allEntries.length > 0) {
        const famNorm = normStr(fam.family);
        const faceStems = (fam.faces || [])
            .map((fc) => normStr(path.basename(fc.file_path || "", path.extname(fc.file_path || ""))))
            .filter((x) => x.length >= 4);

        if (famNorm.length >= 4 || faceStems.length > 0) {
            hit = allEntries.find((e) => {
                const fNorm = normStr(path.basename(e.fileName || "", path.extname(e.fileName || "")));
                const cNorm = normStr(e.caption);
                if (famNorm.length >= 4 && ((fNorm.length >= 4 && (fNorm.includes(famNorm) || famNorm.includes(fNorm))) || cNorm.includes(famNorm))) {
                    return true;
                }
                return fNorm.length >= 4 && faceStems.some((st) => st.includes(fNorm) || fNorm.includes(st));
            });
        }
    }

    let matched = false;
    if (hit) {
        const hitThumbs = (Array.isArray(hit.thumbnails) && hit.thumbnails.length > 0
            ? hit.thumbnails
            : (hit.posterPath ? [hit.posterPath] : [])
        ).filter((tp) => tp && fs.existsSync(tp) && !blockedSet.has(tp));

        if (hitThumbs.length > 0) {
            const existingLocal = (fam.thumbnails || []).filter(
                (tp) => tp && !String(tp).includes("web_thumbnails") && !String(tp).toLowerCase().includes("generated_thumbnails") && fs.existsSync(tp) && !blockedSet.has(tp)
            );
            const dropAutoWeb = Boolean(opts.replaceAutoWeb && !fam.manualWebFetch);
            const existingWeb = dropAutoWeb
                ? []
                : (fam.thumbnails || []).filter(
                      (tp) => tp && String(tp).includes("web_thumbnails") && fs.existsSync(tp) && !blockedSet.has(tp)
                  );
            // Local-first priority: Telegram local thumbnails always take precedence
            fam.thumbnails = Array.from(new Set([...hitThumbs, ...existingLocal, ...existingWeb]));
            fam.posterPath = fam.thumbnails[0] || "";
            fam.packPosterPath = "";
            if (dropAutoWeb) {
                fam.webLookupStatus = "";
                fam.webSource = "";
                fam.webLookupCheckedAt = "";
            }
            matched = true;
        }
        if (hit.caption) {
            fam.caption = hit.caption;
            if (!fam.manualOverride) {
                const newTags = autoTagFontStyles({
                    familyName: fam.family,
                    caption: hit.caption,
                    weightClass: fam.weightClass || 400,
                    supportsArabic: Boolean(fam.supports_arabic),
                });
                fam.styles = Array.from(new Set([...(fam.styles || []), ...newTags]));
            }
        }
        if (hit.messageId) fam.messageId = hit.messageId;
        if (hit.isoDate) fam.messageDate = hit.isoDate;
        if (hit.kind && fam.source !== "telegram") fam.source = hit.kind;
        if (hit.channel) fam.channel = hit.channel;
        return matched;
    }

    // Plain local / watched folder fallback: check if a showcase image exists near sourcePath
    for (const fc of fam.faces || []) {
        const srcFile = fc.sourcePath || fc.file_path;
        if (!srcFile || !fs.existsSync(srcFile)) continue;
        const rootDir =
            fc.watchedRoot ||
            dirs.find((d) => path.resolve(srcFile).toLowerCase().startsWith(path.resolve(d).toLowerCase())) ||
            "";
        if (!rootDir) continue;
        const pkg = findLocalPostersForFont(srcFile, rootDir, localFolderPosterCache, fam.family);
        const validFound = (pkg.thumbnails || []).filter((tp) => tp && fs.existsSync(tp) && !blockedSet.has(tp));
        if (validFound.length > 0) {
            const existingLocal = (fam.thumbnails || []).filter(
                (tp) => tp && !String(tp).includes("web_thumbnails") && !String(tp).toLowerCase().includes("generated_thumbnails") && fs.existsSync(tp) && !blockedSet.has(tp)
            );
            const dropAutoWeb = Boolean(opts.replaceAutoWeb && !fam.manualWebFetch);
            const existingWeb = dropAutoWeb
                ? []
                : (fam.thumbnails || []).filter(
                      (tp) => tp && String(tp).includes("web_thumbnails") && fs.existsSync(tp) && !blockedSet.has(tp)
                  );
            const merged = Array.from(new Set([...validFound, ...existingLocal, ...existingWeb]));
            fam.thumbnails = merged;
            fam.posterPath = merged[0] || "";
            fam.posterSources = { ...(fam.posterSources || {}), ...(pkg.sourceMap || {}) };
            if (dropAutoWeb) {
                fam.webLookupStatus = "";
                fam.webSource = "";
                fam.webLookupCheckedAt = "";
            }
            return true;
        }
    }
    return false;
}

function matchMissingLocalPhotosInDb(extraDirs = []) {
    const db = loadVaultDb({ validateThumbs: true });
    const dirs = discoverCandidateExportDirs(extraDirs, db);
    if (dirs.length === 0) {
        db.watchedExportsPhotosMatchedAt = new Date().toISOString();
        saveVaultDb(db);
        return { ok: true, matchedCount: 0, families: db.families };
    }
    const tgIndex = buildTelegramExportIndex(dirs);
    const localFolderPosterCache = new Map();
    let matchedCount = 0;
    for (const fam of db.families) {
        if (matchSingleFamilyLocalPhotos(fam, tgIndex, dirs, localFolderPosterCache, { replaceAutoWeb: true })) {
            matchedCount++;
        }
    }
    if (matchedCount > 0) {
        deduplicateDatabasePhotos(db, paths.VAULT_DATA_DIR);
    }
    db.watchedExportsPhotosMatchedAt = new Date().toISOString();
    saveVaultDb(db);
    return { ok: true, matchedCount, families: db.families };
}

async function rescanAndMatchPhotos(extraDirs = [], onProgress = null) {
    let db = loadVaultDb({ validateThumbs: true });

    // Step 1: Detect and purge bogus duplicate posters (e.g. a single .pdf_thumb copied across >10 local fonts)
    const posterUsage = new Map();
    for (const fam of db.families) {
        if (fam.posterPath) {
            posterUsage.set(fam.posterPath, (posterUsage.get(fam.posterPath) || 0) + 1);
        }
    }

    let clearedBroken = 0;
    for (const fam of db.families) {
        if (!fam.posterPath) continue;
        const count = posterUsage.get(fam.posterPath) || 0;
        const isBulkFolderPoison = path.basename(fam.posterPath).startsWith("folder_") && count > 8;
        if (isBulkFolderPoison || !fs.existsSync(fam.posterPath)) {
            fam.posterPath = "";
            if (fam.caption === "files") fam.caption = "";
            clearedBroken++;
        }
    }
    if (clearedBroken > 0) {
        saveVaultDb(db);
    }

    // Step 2: Load paired entries from all known Telegram export & watched folders & extract pending archives
    const dirs = discoverCandidateExportDirs(extraDirs, db);
    const tgIndex = buildTelegramExportIndex(dirs);
    let extractedNewArchiveFonts = 0;

    for (const d of dirs) {
        const exp = loadTelegramExportFromDir(d);
        if (exp) {
            recordImportRoot(d);
            for (const entry of exp.entries) {
                if (/\.(rar|zip|7z)$/i.test(entry.fileName) && fs.existsSync(entry.filePath)) {
                    const st = fs.statSync(entry.filePath);
                    const archKey = `${entry.fileName}:${st.size}`;
                    db = loadVaultDb();
                    if (st.size > 0 && !db.processedArchives.includes(archKey)) {
                        try {
                            if (onProgress) onProgress({ current: entry.fileName, phase: "extracting-archive" });
                            const res = await ingestFontSourceFile(entry.filePath, {
                                caption: entry.caption,
                                posterPath: entry.posterPath,
                                thumbnails: entry.thumbnails || [],
                                channel: entry.channelName || exp.channelName,
                                messageId: entry.messageId,
                                messageDate: entry.isoDate,
                                source: exp.kind,
                            });
                            extractedNewArchiveFonts += res.parsedCount;
                        } catch {}
                    }
                }
            }
        }

        // Always also scan directory & subfolders for any .rar / .zip / .7z archives not yet extracted
        const archives = collectFilesRecursive(d).filter((f) => /\.(rar|zip|7z)$/i.test(f));
        for (const archPath of archives) {
            const st = fs.statSync(archPath);
            const archName = path.basename(archPath);
            const archKey = `${archName}:${st.size}`;
            db = loadVaultDb();
            if (st.size > 0 && !db.processedArchives.includes(archKey)) {
                try {
                    if (onProgress) onProgress({ current: archName, phase: "extracting-archive" });
                    const posterPath = findSafeLocalPoster(archPath, d);
                    const res = await ingestFontSourceFile(archPath, {
                        caption: path.basename(path.dirname(archPath)) !== "files" ? path.basename(path.dirname(archPath)) : "",
                        posterPath,
                        source: "local",
                    });
                    extractedNewArchiveFonts += res.parsedCount;
                } catch {}
            }
        }
    }

    db = loadVaultDb();

    // Step 3: Match indexed font families to their Telegram OR plain local folder posters
    const localFolderPosterCache = new Map();
    let matchedCount = 0;
    for (const fam of db.families) {
        if (matchSingleFamilyLocalPhotos(fam, tgIndex, dirs, localFolderPosterCache, { replaceAutoWeb: true })) {
            matchedCount++;
        }
    }

    const categorizedIcons = categorizeIconFontsInDb(db);
    const dedupFonts = deduplicateVaultFonts(db);
    const deduplicatedCount = deduplicatePackPosters(db);
    const photoDedup = deduplicateDatabasePhotos(db, paths.VAULT_DATA_DIR);
    db.photosDeduplicatedAt = new Date().toISOString();
    db.watchedExportsPhotosMatchedAt = db.photosDeduplicatedAt;
    saveVaultDb(db);
    return {
        ok: true,
        clearedBroken,
        matchedCount,
        deduplicatedCount,
        removedDuplicatePhotos: photoDedup.removedCount,
        removedDuplicateFaces: dedupFonts.removedFacesCount,
        removedDuplicateFamilies: dedupFonts.removedFamiliesCount,
        removedIconsCount: 0,
        categorizedIconsCount: categorizedIcons.length,
        extractedNewArchiveFonts,
        scannedDirs: dirs,
        families: db.families,
    };
}

/**
 * Re-runs OpenType binary inspection across all stored fonts in vault_db.json,
 * purges icon packs, deduplicates pack posters, and resets visualAnalyzed.
 */
function reanalyzeLibraryOpenType() {
    const db = loadVaultDb();
    let updated = 0;
    for (const fam of db.families) {
        if (fam.manualOverride) continue;
        const latinClassesSet = new Set();
        for (const face of fam.faces || []) {
            if (!face.file_path || !fs.existsSync(face.file_path)) continue;
            try {
                const parsed = parseFontFile(face.file_path);
                face.weightClass = parsed.weightClass;
                face.widthProportion = parsed.widthProportion;
                face.contrast = parsed.contrast;
                face.glyphCount = parsed.glyphCount;
                face.isVariable = Boolean(parsed.variableAxes?.length > 0);
                face.variableAxes = Array.isArray(parsed.variableAxes) ? parsed.variableAxes : [];
                for (const lc of parsed.latinClasses || []) latinClassesSet.add(lc);
                fam.capabilities = {
                    isVariable: Boolean(fam.capabilities?.isVariable || parsed.capabilities.isVariable),
                    supportsTashkeel: Boolean(fam.capabilities?.supportsTashkeel || parsed.capabilities.supportsTashkeel),
                    supportsArabicIndicNumerals: Boolean(
                        fam.capabilities?.supportsArabicIndicNumerals || parsed.capabilities.supportsArabicIndicNumerals
                    ),
                    supportsCyrillic: Boolean(fam.capabilities?.supportsCyrillic || parsed.capabilities.supportsCyrillic),
                    hasItalic: Boolean(fam.capabilities?.hasItalic || parsed.capabilities.hasItalic),
                    isMonospace: Boolean(fam.capabilities?.isMonospace || parsed.capabilities.isMonospace),
                    isBilingual: fam.script === "AR/EN",
                    puaCount: parsed.capabilities.puaCount || 0,
                    enLetterCount: parsed.capabilities.enLetterCount || 0,
                };
                if (parsed.foundry && !fam.foundry) fam.foundry = parsed.foundry;
                if (parsed.designer && !fam.designer) fam.designer = parsed.designer;
                if (parsed.fontDescription && !fam.fontDescription) fam.fontDescription = parsed.fontDescription;
                if (parsed.glyphSample) fam.glyphSample = parsed.glyphSample;
                if (Array.isArray(parsed.variableAxes) && parsed.variableAxes.length > 0) {
                    fam.variableAxes = parsed.variableAxes;
                    fam.variableInstances = parsed.variableInstances || [];
                }
                updated++;
            } catch {}
        }
        fam.styles = autoTagFontStyles({
            familyName: fam.family,
            caption: fam.caption || "",
            weightClass: fam.weightClass || 400,
            supportsArabic: Boolean(fam.supports_arabic),
            latinClasses: Array.from(latinClassesSet),
        });
        fam.visualAnalyzed = false;
        recomputeFamilySummaryMetrics(fam);
    }
    const categorizedIcons = categorizeIconFontsInDb(db);
    const dedupFonts = deduplicateVaultFonts(db);
    const deduplicatedCount = deduplicatePackPosters(db);
    db.iconsCategorizedAt = new Date().toISOString();
    saveVaultDb(db);
    return {
        ok: true,
        updated,
        removedIconsCount: 0,
        categorizedIconsCount: categorizedIcons.length,
        removedDuplicateFaces: dedupFonts.removedFacesCount,
        removedDuplicateFamilies: dedupFonts.removedFamiliesCount,
        deduplicatedCount,
        families: db.families,
    };
}

function updateVisualMetricsBatch(updates) {
    if (!Array.isArray(updates) || updates.length === 0) return { ok: true };
    const db = loadVaultDb();
    const byId = new Map(db.families.map((f) => [f.id, f]));

    for (const u of updates) {
        const fam = byId.get(u.id);
        if (!fam || fam.manualOverride) continue;
        if (typeof u.opticalWeight === "number") {
            fam.opticalWeight = u.opticalWeight;
            if (fam.faces && fam.faces.length === 1 && fam.faces[0].weightClass === 400) {
                fam.faces[0].opticalWeight = u.opticalWeight;
                fam.weightClass = u.opticalWeight;
                fam.minWeight = u.opticalWeight;
                fam.maxWeight = u.opticalWeight;
            }
        }
        if (u.contrast) fam.contrast = u.contrast;
        if (typeof u.contrastRatio === "number") fam.contrastRatio = u.contrastRatio;
        if (u.widthProportion) fam.widthProportion = u.widthProportion;
        fam.styles = autoTagFontStyles({
            familyName: fam.family,
            caption: fam.caption || "",
            weightClass: fam.weightClass || 400,
            contrast: fam.contrast || "medium",
            supportsArabic: Boolean(fam.supports_arabic),
        });
        fam.visualAnalyzed = true;
    }

    saveVaultDb(db);
    return { ok: true };
}

function extractMissingVariableAxesInDb(existingDb = null) {
    const db = existingDb || loadVaultDb();
    let updatedCount = 0;
    for (const fam of db.families || []) {
        const looksVar = Boolean(fam.capabilities?.isVariable || /variable|\bvf\b/i.test(fam.family || ""));
        if (!looksVar) continue;
        if (Array.isArray(fam.variableAxes) && fam.variableAxes.length > 0) continue;
        let foundAxes = [];
        let foundInstances = [];
        for (const face of fam.faces || []) {
            if (!face.file_path || !fs.existsSync(face.file_path)) continue;
            try {
                const parsed = parseFontFile(face.file_path);
                if (Array.isArray(parsed.variableAxes) && parsed.variableAxes.length > 0) {
                    face.isVariable = true;
                    face.variableAxes = parsed.variableAxes;
                    if (foundAxes.length === 0) {
                        foundAxes = parsed.variableAxes;
                        foundInstances = parsed.variableInstances || [];
                    }
                }
            } catch {}
        }
        if (foundAxes.length > 0) {
            fam.variableAxes = foundAxes;
            fam.variableInstances = foundInstances;
            updatedCount++;
        }
    }
    db.variableAxesExtractedAt = new Date().toISOString();
    if (!existingDb) saveVaultDb(db);
    return { ok: true, updatedCount };
}

/**
 * Lightweight startup header-only backfill for existing fonts missing normalized foundry/designer metadata.
 */
function backfillFoundryMetadataInDb(limit = 250) {
    const db = loadVaultDb();
    let updated = 0;
    let remaining = 0;
    for (const fam of db.families || []) {
        if (fam.foundryChecked) continue;
        if (updated >= limit) {
            remaining++;
            continue;
        }
        const primary = (fam.faces || []).find((fc) => fc.file_path && fs.existsSync(fc.file_path));
        fam.foundryChecked = true;
        if (primary) {
            const meta = extractFoundryMetadataFromFile(primary.file_path, fam.family);
            if (meta) {
                if (meta.foundry && !fam.foundry) fam.foundry = meta.foundry;
                if (meta.designer && !fam.designer) fam.designer = meta.designer;
                if (meta.fontDescription && !fam.fontDescription) fam.fontDescription = meta.fontDescription;
                updated++;
            }
        }
    }
    if (updated > 0 || remaining === 0) {
        saveVaultDb(db);
    }
    return { ok: true, updated, remaining, families: db.families };
}

/**
 * Priority 2 Web Lookup (Per-Font or Batch).
 * Strictly enforces Local-First Priority: skips fonts that already have valid local thumbnails unless forced.
 */
async function fetchWebThumbnailsForFamily(familyId, force = false, signal = null, prebuiltTgIndex = null, prebuiltDirs = null) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) throw new Error("Font family not found.");

    const isValidLocalThumb = (tp) =>
        Boolean(tp) &&
        !String(tp).includes("web_thumbnails") &&
        !String(tp).toLowerCase().includes("generated_thumbnails") &&
        fs.existsSync(tp);

    let localThumbs = Array.from(
        new Set([...(fam.thumbnails || []), fam.posterPath, fam.packPosterPath].filter(isValidLocalThumb))
    );
    if (!force && localThumbs.length > 0) {
        return {
            ok: true,
            skippedLocal: true,
            verified: true,
            thumbnails: fam.thumbnails,
            families: db.families,
        };
    }

    // Before making ANY web request, verify if local Telegram export / folder photos exist on disk
    if (localThumbs.length === 0) {
        const dirs = prebuiltDirs || discoverCandidateExportDirs([], db);
        const tgIndex = prebuiltTgIndex || buildTelegramExportIndex(dirs);
        const recovered = matchSingleFamilyLocalPhotos(fam, tgIndex, dirs, new Map(), { replaceAutoWeb: !force });
        if (recovered) {
            deduplicateFamilyThumbnails(fam);
            saveVaultDb(db);
            localThumbs = Array.from(
                new Set([...(fam.thumbnails || []), fam.posterPath, fam.packPosterPath].filter(isValidLocalThumb))
            );
            if (!force && localThumbs.length > 0) {
                return {
                    ok: true,
                    skippedLocal: true,
                    recoveredLocal: true,
                    verified: true,
                    thumbnails: fam.thumbnails,
                    families: db.families,
                };
            }
        }
    }

    if (force) {
        fam.manualWebFetch = true;
    }

    const res = await findVerifiedWebThumbnails(fam, { signal });
    if (res.cancelled) {
        if (res.thumbnails && res.thumbnails.length > 0) {
            fam.thumbnails = Array.from(new Set([...localThumbs, ...res.thumbnails]));
            fam.posterPath = fam.thumbnails[0] || "";
            fam.webLookupStatus = "verified";
            if (res.source) fam.webSource = res.source;
            deduplicateFamilyThumbnails(fam);
            saveVaultDb(db);
        }
        return {
            ok: true,
            cancelled: true,
            verified: Boolean(res.thumbnails?.length),
            source: res.source,
            matchedTitle: res.matchedTitle,
            addedCount: res.thumbnails?.length || 0,
            thumbnails: fam.thumbnails,
            families: db.families,
        };
    }

    fam.webLookupCheckedAt = new Date().toISOString();

    if (res.verified && res.thumbnails.length > 0) {
        fam.thumbnails = Array.from(new Set([...localThumbs, ...res.thumbnails]));
        fam.posterPath = localThumbs[0] || fam.thumbnails[0] || "";
        fam.webLookupStatus = "verified";
        fam.webSource = res.source;
        deduplicateFamilyThumbnails(fam);
    } else {
        fam.webLookupStatus = "unverified_not_found";
    }

    saveVaultDb(db);
    return {
        ok: true,
        verified: res.verified,
        source: res.source,
        matchedTitle: res.matchedTitle,
        addedCount: res.thumbnails.length,
        thumbnails: fam.thumbnails,
        families: db.families,
    };
}

async function batchFetchMissingWebThumbnails(optsOrCb = null) {
    const opts = typeof optsOrCb === "function" ? { onProgress: optsOrCb } : (optsOrCb || {});
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
    const scopeIdSet = Array.isArray(opts.scopeIds) && opts.scopeIds.length > 0 ? new Set(opts.scopeIds.map(String)) : null;
    const retryUnfound = Boolean(opts.retryUnfound);
    const includeBiosForExistingThumbs = opts.includeBiosForExistingThumbs !== false;

    if (activeWebFetchController) {
        try { activeWebFetchController.abort(); } catch {}
    }
    const ctrl = new AbortController();
    activeWebFetchController = ctrl;

    let db = loadVaultDb();
    const isValidThumbPath = (tp) =>
        Boolean(tp) &&
        !String(tp).toLowerCase().includes("generated_thumbnails") &&
        fs.existsSync(tp);

    // Pre-pass: recover any unmatched local photos from Telegram exports / watched folders BEFORE querying the web
    const dirs = discoverCandidateExportDirs([], db);
    const tgIndex = buildTelegramExportIndex(dirs);
    const localPosterCache = new Map();
    let recoveredLocalCount = 0;
    if (dirs.length > 0) {
        for (const fam of db.families) {
            if (scopeIdSet && !scopeIdSet.has(fam.id)) continue;
            const hasLocalAlready = (fam.thumbnails || []).some(
                (tp) => tp && !String(tp).includes("web_thumbnails") && !String(tp).toLowerCase().includes("generated_thumbnails") && fs.existsSync(tp)
            );
            if (hasLocalAlready) continue;
            if (matchSingleFamilyLocalPhotos(fam, tgIndex, dirs, localPosterCache, { replaceAutoWeb: true })) {
                recoveredLocalCount++;
            }
        }
        if (recoveredLocalCount > 0) {
            deduplicateDatabasePhotos(db, paths.VAULT_DATA_DIR);
            saveVaultDb(db);
        }
    }

    const hasAnyThumbFn = (f) =>
        (Array.isArray(f.thumbnails) && f.thumbnails.some(isValidThumbPath)) ||
        isValidThumbPath(f.posterPath) ||
        isValidThumbPath(f.packPosterPath);

    // Target fonts missing thumbnails and/or missing trusted metadata (descriptions & foundries)
    const targetIds = db.families
        .filter((f) => {
            if (scopeIdSet && !scopeIdSet.has(f.id)) return false;
            if (f.isIconFont) return false;
            if (f.systemOrigin === "windows" && f.source === "system" && !scopeIdSet) return false;
            const hasThumb = hasAnyThumbFn(f);
            const needsThumb = !hasThumb && (retryUnfound || (!f.webLookupCheckedAt && f.webLookupStatus !== "unverified_not_found"));
            const hasTrustedBio = TRUSTED_WEB_SOURCES.has(f.fontDescriptionSource || "") && (f.fontDescription || "").length >= 60;
            const needsMeta = includeBiosForExistingThumbs && !hasTrustedBio && (retryUnfound || !f.metaLookupCheckedAt);
            return needsThumb || needsMeta;
        })
        .map((f) => f.id);

    let checked = 0;
    let verifiedCount = 0;
    let enrichedMetaCount = 0;
    const stillMissingIds = [];
    let cancelled = false;
    let dirtyMeta = false;

    try {
        for (let idx = 0; idx < targetIds.length; idx++) {
            const targetId = targetIds[idx];
            let fam = db.families.find((f) => f.id === targetId);
            if (!fam) continue;
            if (ctrl.signal.aborted) {
                cancelled = true;
                break;
            }
            if (idx > 0) {
                await new Promise((r) => setTimeout(r, 140));
                if (ctrl.signal.aborted) {
                    cancelled = true;
                    break;
                }
            }
            checked++;
            if (onProgress) {
                onProgress({
                    phase: "fetching",
                    checked,
                    total: targetIds.length,
                    verifiedCount,
                    enrichedMetaCount,
                    current: fam.family,
                });
            }

            const hasThumb = hasAnyThumbFn(fam);
            const needsThumbLookup =
                !hasThumb && (retryUnfound || (!fam.webLookupCheckedAt && fam.webLookupStatus !== "unverified_not_found"));

            if (needsThumbLookup) {
                try {
                    if (dirtyMeta) {
                        saveVaultDb(db);
                        dirtyMeta = false;
                    }
                    const r = await fetchWebThumbnailsForFamily(fam.id, retryUnfound, ctrl.signal, tgIndex, dirs);
                    if (r.verified && r.addedCount > 0) verifiedCount++;
                    else if (!r.cancelled && !r.skippedLocal) stillMissingIds.push(fam.id);
                    if (r.cancelled || ctrl.signal.aborted) {
                        cancelled = true;
                        break;
                    }
                    db = loadVaultDb();
                    fam = db.families.find((f) => f.id === targetId) || fam;
                } catch {
                    stillMissingIds.push(fam.id);
                }
            }

            const hasTrustedBio =
                TRUSTED_WEB_SOURCES.has(fam.fontDescriptionSource || "") && (fam.fontDescription || "").length >= 60;
            const needsMetaLookup = includeBiosForExistingThumbs && !hasTrustedBio && (retryUnfound || !fam.metaLookupCheckedAt);

            if (!ctrl.signal.aborted && needsMetaLookup) {
                try {
                    const bioRes = await getFontEditorialBio(fam, { forceWeb: retryUnfound, skipSlowMyFonts: false });
                    fam.metaLookupCheckedAt = new Date().toISOString();
                    if (bioRes?.ok) {
                        if (bioRes.description && (TRUSTED_WEB_SOURCES.has(bioRes.source || "") || !fam.fontDescription)) {
                            fam.fontDescription = bioRes.description;
                            fam.fontDescriptionSource = bioRes.source || "web";
                        }
                        if (bioRes.foundry && !fam.foundry) {
                            fam.foundry = bioRes.foundry;
                        }
                        if (fam.foundry) {
                            try { await getFoundryProfile(fam.foundry, { forceWeb: false }); } catch {}
                        }
                        if (bioRes.description || bioRes.foundry) enrichedMetaCount++;
                    }
                    dirtyMeta = true;
                } catch {}
            }

            if (dirtyMeta && checked % 10 === 0) {
                saveVaultDb(db);
                dirtyMeta = false;
            }
        }
    } finally {
        if (dirtyMeta) {
            try { saveVaultDb(db); } catch {}
        }
        if (activeWebFetchController === ctrl) {
            activeWebFetchController = null;
        }
    }

    if (onProgress) {
        onProgress({
            phase: "complete",
            cancelled,
            checked,
            total: targetIds.length,
            verifiedCount,
            enrichedMetaCount,
            recoveredLocalCount,
            notFoundCount: stillMissingIds.length,
            stillMissingIds,
            current: cancelled ? "Stopped" : "Done",
        });
    }

    db = loadVaultDb();
    return {
        ok: true,
        cancelled,
        checked,
        total: targetIds.length,
        verifiedCount,
        enrichedMetaCount,
        recoveredLocalCount,
        notFoundCount: stillMissingIds.length,
        stillMissingIds,
        families: db.families,
    };
}

function readMagicHeader4(filePath) {
    let fd = null;
    try {
        fd = fs.openSync(filePath, "r");
        const buf = Buffer.alloc(4);
        const bytes = fs.readSync(fd, buf, 0, 4, 0);
        if (bytes < 4) return null;
        return buf;
    } catch {
        return null;
    } finally {
        if (fd !== null) {
            try { fs.closeSync(fd); } catch {}
        }
    }
}

function isExtensionlessSfntFont(filePath) {
    const buf = readMagicHeader4(filePath);
    if (!buf) return false;
    const isTtf = buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00;
    const isOtf = buf.toString("ascii") === "OTTO";
    const isTrue = buf.toString("ascii") === "true";
    return isTtf || isOtf || isTrue;
}

function relocateSystemFontCopiesFromVault(existingDb = null) {
    const db = existingDb || loadVaultDb();
    const vaultFontsNorm = path.resolve(paths.VAULT_FONTS_DIR).toLowerCase();

    const vaultFaces = [];
    const targetSizes = new Set();
    for (const fam of db.families || []) {
        for (const fc of fam.faces || []) {
            if (!fc.file_path) continue;
            const fpNorm = path.resolve(String(fc.file_path)).toLowerCase();
            if (fpNorm.startsWith(vaultFontsNorm + path.sep)) {
                vaultFaces.push({ fam, fc, resolved: path.resolve(String(fc.file_path)) });
                if (fc.fileSize) targetSizes.add(Number(fc.fileSize));
            }
        }
    }

    if (vaultFaces.length === 0) {
        db.systemCopiesRelocatedAt = new Date().toISOString();
        if (!existingDb) saveVaultDb(db);
        return { ok: true, relocatedFacesCount: 0, deletedVaultFilesCount: 0 };
    }

    const sysEntries = [];
    const addSysDir = (dirPath, origin, extensionless = false) => {
        if (!dirPath || !fs.existsSync(dirPath)) return;
        try {
            for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
                if (!ent.isFile() || ent.name.startsWith(".")) continue;
                if (!extensionless && !/\.(ttf|otf)$/i.test(ent.name)) continue;
                const fp = path.join(dirPath, ent.name);
                if (extensionless && !isExtensionlessSfntFont(fp)) continue;
                try {
                    const st = fs.statSync(fp);
                    sysEntries.push({ filePath: fp, origin, size: st.size });
                } catch {}
            }
        } catch {}
    };

    addSysDir(paths.SYSTEM_WIN_FONTS_DIR, "windows", false);
    addSysDir(paths.USER_WIN_FONTS_DIR, "user", false);
    if (paths.ADOBE_CORESYNC_DIR && fs.existsSync(paths.ADOBE_CORESYNC_DIR)) {
        for (const sub of ["w", "r"]) {
            addSysDir(path.join(paths.ADOBE_CORESYNC_DIR, sub), "adobe-coresync", true);
        }
    }

    const sysByHash = new Map();
    for (const entry of sysEntries) {
        if (targetSizes.size > 0 && !targetSizes.has(entry.size)) continue;
        try {
            const buf = fs.readFileSync(entry.filePath);
            const h = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
            if (!sysByHash.has(h)) sysByHash.set(h, entry);
        } catch {}
    }

    let relocatedFacesCount = 0;
    const oldVaultFiles = new Set();
    for (const { fam, fc, resolved } of vaultFaces) {
        let hash = fc.fileHash;
        if (!hash && fs.existsSync(resolved)) {
            try {
                const buf = fs.readFileSync(resolved);
                hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
            } catch {}
        }
        const sysMatch = hash ? sysByHash.get(hash) : null;
        if (!sysMatch) continue;
        oldVaultFiles.add(resolved);
        fc.file_path = sysMatch.filePath;
        fc.sourcePath = sysMatch.filePath;
        fc.inPlaceLinked = true;
        fam.isSystemInstalled = true;
        if (!fam.systemOrigin) fam.systemOrigin = sysMatch.origin;
        relocatedFacesCount++;
    }

    const stillReferenced = new Set();
    for (const fam of db.families || []) {
        for (const fc of fam.faces || []) {
            if (fc.file_path) stillReferenced.add(path.resolve(String(fc.file_path)).toLowerCase());
        }
    }

    let deletedVaultFilesCount = 0;
    const dirsToPrune = new Set();
    for (const oldPath of oldVaultFiles) {
        if (stillReferenced.has(oldPath.toLowerCase())) continue;
        if (path.resolve(oldPath).toLowerCase().startsWith(vaultFontsNorm + path.sep) && fs.existsSync(oldPath)) {
            try {
                fs.unlinkSync(oldPath);
                deletedVaultFilesCount++;
                dirsToPrune.add(path.dirname(oldPath));
            } catch {}
        }
    }
    for (const d of dirsToPrune) {
        try {
            if (path.resolve(d).toLowerCase() !== vaultFontsNorm && fs.existsSync(d) && fs.readdirSync(d).length === 0) {
                fs.rmdirSync(d);
            }
        } catch {}
    }

    db.systemCopiesRelocatedAt = new Date().toISOString();
    if (!existingDb && (relocatedFacesCount > 0 || deletedVaultFilesCount > 0)) {
        saveVaultDb(db);
    } else if (!existingDb) {
        saveVaultDb(db);
    }
    return { ok: true, relocatedFacesCount, deletedVaultFilesCount };
}

/**
 * Scans Windows System Fonts, User Fonts, and Adobe CoreSync LiveType fonts
 * and indexes Arabic and English/Latin fonts (excluding symbol/icon/emoji packs).
 */
function scanSystemArabicFonts(onProgress = null) {
    const db = loadVaultDb();
    const relocateRes = relocateSystemFontCopiesFromVault(db);
    const existingByHash = new Map();
    const existingPathToFam = new Map();

    for (const fam of db.families) {
        for (const fc of fam.faces || []) {
            if (fc.fileHash) existingByHash.set(fc.fileHash, fam);
            if (fc.file_path) existingPathToFam.set(fc.file_path.toLowerCase(), fam);
        }
    }

    const candidates = [];
    const seenPaths = new Set();
    const addCandidate = (filePath, origin) => {
        const key = filePath.toLowerCase();
        if (seenPaths.has(key)) return;
        seenPaths.add(key);
        candidates.push({ filePath, origin });
    };

    const fontExtRe = /\.(ttf|otf)$/i;
    for (const dirInfo of [
        { dir: paths.SYSTEM_WIN_FONTS_DIR, origin: "windows" },
        { dir: paths.USER_WIN_FONTS_DIR, origin: "user" },
    ]) {
        if (!dirInfo.dir || !fs.existsSync(dirInfo.dir)) continue;
        try {
            for (const ent of fs.readdirSync(dirInfo.dir, { withFileTypes: true })) {
                if (ent.isFile() && fontExtRe.test(ent.name)) {
                    addCandidate(path.join(dirInfo.dir, ent.name), dirInfo.origin);
                }
            }
        } catch {}
    }

    // Adobe Creative Cloud CoreSync synced fonts (extensionless SFNT files inside w/ and r/)
    if (paths.ADOBE_CORESYNC_DIR && fs.existsSync(paths.ADOBE_CORESYNC_DIR)) {
        for (const sub of ["w", "r"]) {
            const subDir = path.join(paths.ADOBE_CORESYNC_DIR, sub);
            if (!fs.existsSync(subDir)) continue;
            try {
                for (const ent of fs.readdirSync(subDir, { withFileTypes: true })) {
                    if (!ent.isFile() || ent.name.startsWith(".")) continue;
                    const fp = path.join(subDir, ent.name);
                    if (isExtensionlessSfntFont(fp)) {
                        addCandidate(fp, "adobe-coresync");
                    }
                }
            } catch {}
        }
    }

    const newItems = [];
    const seenNewHashes = new Set();
    let scannedCount = 0;
    let markedExisting = 0;
    let skippedNonArabic = 0;

    for (const item of candidates) {
        scannedCount++;
        if (onProgress && scannedCount % 40 === 0) {
            onProgress({ scanned: scannedCount, total: candidates.length, current: path.basename(item.filePath) });
        }

        const existingFamByPath = existingPathToFam.get(item.filePath.toLowerCase());
        if (existingFamByPath) {
            if (!existingFamByPath.isSystemInstalled) {
                existingFamByPath.isSystemInstalled = true;
                if (!existingFamByPath.systemOrigin) existingFamByPath.systemOrigin = item.origin;
                markedExisting++;
            }
            continue;
        }

        try {
            const parsed = parseFontFile(item.filePath);
            if (!parsed.supports_arabic && !parsed.supports_latin && !parsed.isIconFont) {
                skippedNonArabic++;
                continue;
            }
            parsed.isIconFont = Boolean(
                parsed.isIconFont ||
                    detectIconOrSymbolPack({
                        familyName: parsed.family,
                        caption: "",
                        script: parsed.script,
                        puaCount: parsed.capabilities?.puaCount || 0,
                        enLetterCount: parsed.capabilities?.enLetterCount || 0,
                    })
            );

            const existingFamByHash = existingByHash.get(parsed.fileHash);
            if (existingFamByHash) {
                if (!existingFamByHash.isSystemInstalled) {
                    existingFamByHash.isSystemInstalled = true;
                    if (!existingFamByHash.systemOrigin) existingFamByHash.systemOrigin = item.origin;
                    markedExisting++;
                }
                continue;
            }

            if (seenNewHashes.has(parsed.fileHash)) continue;
            seenNewHashes.add(parsed.fileHash);

            parsed.installedPath = item.filePath;
            parsed.sourceFileName = path.basename(item.filePath);
            parsed.isSystemInstalled = true;
            parsed.systemOrigin = item.origin;
            newItems.push(parsed);
        } catch {}
    }

    db.systemScannedAt = new Date().toISOString();
    db.systemAllScriptsScannedAt = db.systemScannedAt;
    db.iconsCategorizedAt = db.systemScannedAt;
    categorizeIconFontsInDb(db);
    if (relocateRes.relocatedFacesCount > 0 || markedExisting > 0 || newItems.length === 0) {
        saveVaultDb(db);
    }

    let touched = [];
    if (newItems.length > 0) {
        touched = mergeParsedFontsIntoDb(newItems, {
            source: "system",
            isSystemInstalled: true,
            skipPosterDedup: true,
        });
    }

    const updatedDb = loadVaultDb();
    return {
        ok: true,
        scannedCount,
        skippedNonArabic,
        markedExisting,
        newFacesCount: newItems.length,
        newFamiliesCount: touched.length,
        families: updatedDb.families,
    };
}

function rewritePathPrefix(value, oldRoot, newRoot) {
    if (typeof value !== "string" || !value) return value;
    const oldNorm = path.resolve(oldRoot);
    const valNorm = path.resolve(value);
    if (valNorm.toLowerCase().startsWith((oldNorm + path.sep).toLowerCase())) {
        return path.join(newRoot, valNorm.slice(oldNorm.length + 1));
    }
    return value;
}

/**
 * Changes the active Vault root data directory (AppData Default, Portable Current Dir, or Custom Path),
 * optionally migrating existing database, config, fonts, and thumbnails into the new location.
 */
function changeRootDirectory({ mode, customPath = "", migrateData = true }) {
    const oldConfig = paths.getRootConfig();
    const oldDir = oldConfig.activeDir;

    let targetDir = paths.DEFAULT_VAULT_DATA_DIR;
    if (mode === "portable") {
        targetDir = paths.PORTABLE_VAULT_DATA_DIR;
    } else if (mode === "custom") {
        const cleaned = String(customPath || "").trim();
        if (!cleaned || !path.isAbsolute(cleaned)) {
            throw new Error("Please select a valid absolute folder path for custom root storage.");
        }
        targetDir = path.resolve(cleaned);
    }

    if (path.resolve(targetDir).toLowerCase() === path.resolve(oldDir).toLowerCase()) {
        const saved = paths.setRootConfig({ mode, customPath: mode === "custom" ? targetDir : "" });
        paths.ensureVaultDirectories();
        return { ok: true, unchanged: true, rootConfig: saved, families: loadVaultDb().families };
    }

    paths.ensureDir(targetDir);

    if (migrateData && fs.existsSync(oldDir)) {
        for (const sub of ["fonts", "posters", "web_thumbnails", "downloads"]) {
            const srcSub = path.join(oldDir, sub);
            const dstSub = path.join(targetDir, sub);
            if (fs.existsSync(srcSub)) {
                fs.cpSync(srcSub, dstSub, { recursive: true, force: false, errorOnExist: false });
            }
        }

        const oldCfgFile = path.join(oldDir, "config.json");
        const newCfgFile = path.join(targetDir, "config.json");
        if (fs.existsSync(oldCfgFile) && !fs.existsSync(newCfgFile)) {
            fs.copyFileSync(oldCfgFile, newCfgFile);
        }

        const oldDbFile = path.join(oldDir, "vault_db.json");
        const newDbFile = path.join(targetDir, "vault_db.json");
        if (fs.existsSync(oldDbFile) && !fs.existsSync(newDbFile)) {
            try {
                const rawDb = JSON.parse(fs.readFileSync(oldDbFile, "utf8"));
                if (Array.isArray(rawDb.families)) {
                    for (const fam of rawDb.families) {
                        if (Array.isArray(fam.thumbnails)) {
                            fam.thumbnails = fam.thumbnails.map((p) => rewritePathPrefix(p, oldDir, targetDir));
                        }
                        if (fam.posterPath) fam.posterPath = rewritePathPrefix(fam.posterPath, oldDir, targetDir);
                        if (fam.packPosterPath) fam.packPosterPath = rewritePathPrefix(fam.packPosterPath, oldDir, targetDir);
                        if (Array.isArray(fam.faces)) {
                            for (const fc of fam.faces) {
                                if (fc.file_path) fc.file_path = rewritePathPrefix(fc.file_path, oldDir, targetDir);
                            }
                        }
                    }
                }
                fs.writeFileSync(newDbFile, JSON.stringify(rawDb, null, 2), "utf8");
            } catch {
                fs.copyFileSync(oldDbFile, newDbFile);
            }
        }
    }

    const saved = paths.setRootConfig({ mode, customPath: mode === "custom" ? targetDir : "" });
    paths.ensureVaultDirectories();
    const db = loadVaultDb();

    return {
        ok: true,
        migrated: Boolean(migrateData),
        rootConfig: saved,
        families: db.families,
    };
}

function removeThumbnailFromFamily(familyId, thumbPath) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) throw new Error("Font family not found.");

    const normTarget = path.resolve(String(thumbPath || "")).toLowerCase();
    fam.thumbnails = (fam.thumbnails || []).filter((tp) => path.resolve(String(tp)).toLowerCase() !== normTarget);
    if (fam.posterPath && path.resolve(String(fam.posterPath)).toLowerCase() === normTarget) {
        fam.posterPath = fam.thumbnails[0] || "";
    } else {
        fam.posterPath = fam.thumbnails[0] || "";
    }
    if (!Array.isArray(fam.removedThumbnails)) fam.removedThumbnails = [];
    if (thumbPath && !fam.removedThumbnails.includes(thumbPath)) {
        fam.removedThumbnails.push(thumbPath);
    }

    // Delete cached web thumbnail from disk so it does not waste space
    try {
        const webDir = path.resolve(paths.VAULT_WEB_THUMBS_DIR).toLowerCase();
        if (normTarget.startsWith(webDir + path.sep.toLowerCase()) && fs.existsSync(thumbPath)) {
            fs.unlinkSync(thumbPath);
        }
    } catch {}

    saveVaultDb(db);
    return { ok: true, family: fam, families: db.families };
}

function addCustomThumbnailToFamily(familyId, { filePath = "", imageDataUrl = "", setAsCover = true } = {}) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found." };

    paths.ensureVaultDirectories();
    let destPath = "";
    if (filePath && fs.existsSync(filePath)) {
        const buf = fs.readFileSync(filePath);
        if (!buf || buf.length < 128) return { ok: false, error: "Image file is empty or invalid." };
        const h = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
        const ext = [".jpg", ".jpeg", ".png", ".webp"].includes(path.extname(filePath).toLowerCase())
            ? path.extname(filePath).toLowerCase()
            : ".png";
        destPath = path.join(paths.VAULT_POSTERS_DIR, `custom_${familyId}_${h}${ext}`);
        if (!fs.existsSync(destPath)) fs.writeFileSync(destPath, buf);
    } else if (imageDataUrl && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(imageDataUrl)) {
        const match = imageDataUrl.match(/^data:image\/([a-z]+);base64,(.+)$/i);
        const ext = match[1].toLowerCase() === "jpeg" ? ".jpg" : `.${match[1].toLowerCase()}`;
        const buf = Buffer.from(match[2], "base64");
        if (!buf || buf.length < 128) return { ok: false, error: "Pasted image is empty." };
        const h = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
        destPath = path.join(paths.VAULT_POSTERS_DIR, `custom_${familyId}_${h}${ext}`);
        if (!fs.existsSync(destPath)) fs.writeFileSync(destPath, buf);
    } else {
        return { ok: false, error: "Provide a valid image file or clipboard image." };
    }

    if (Array.isArray(fam.removedThumbnails)) {
        fam.removedThumbnails = fam.removedThumbnails.filter((x) => x !== destPath);
    }
    const existing = (fam.thumbnails || []).filter((tp) => tp && tp !== destPath && fs.existsSync(tp));
    fam.thumbnails = setAsCover ? [destPath, ...existing] : [...existing, destPath];
    fam.posterPath = fam.thumbnails[0] || "";
    deduplicateFamilyThumbnails(fam);
    if (setAsCover && fam.thumbnails.includes(destPath) && fam.thumbnails[0] !== destPath) {
        fam.thumbnails = [destPath, ...fam.thumbnails.filter((t) => t !== destPath)];
        fam.posterPath = destPath;
    }
    saveVaultDb(db);
    return { ok: true, addedPath: destPath, family: fam, families: db.families };
}

function setPrimaryThumbnailForFamily(familyId, thumbPath) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found." };
    if (!thumbPath || !fs.existsSync(thumbPath)) return { ok: false, error: "Thumbnail file missing on disk." };
    const normTarget = path.resolve(String(thumbPath)).toLowerCase();
    const rest = (fam.thumbnails || []).filter((tp) => path.resolve(String(tp)).toLowerCase() !== normTarget && fs.existsSync(tp));
    fam.thumbnails = [thumbPath, ...rest];
    fam.posterPath = thumbPath;
    saveVaultDb(db);
    return { ok: true, family: fam, families: db.families };
}

async function searchWebCandidatesForFamily(familyId) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found.", candidates: [] };
    const res = await searchWebThumbnailCandidates(fam);
    return { ok: true, familyId: fam.id, family: fam.family, candidates: res.candidates || [] };
}

async function saveSelectedWebThumbnailsForFamily(familyId, selectedItems = []) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found." };
    const items = Array.isArray(selectedItems) ? selectedItems : [];
    const downloaded = [];
    const sources = new Set(fam.webSource ? fam.webSource.split(" + ").filter(Boolean) : []);
    for (const item of items.slice(0, 8)) {
        const url = typeof item === "string" ? item : item?.url;
        const src = typeof item === "object" && item?.source ? item.source : "";
        if (!url) continue;
        const cached = await downloadAndCacheImage(url, fam.id);
        if (cached && !downloaded.includes(cached)) {
            downloaded.push(cached);
            if (src) sources.add(src);
        }
    }
    if (downloaded.length === 0) {
        return { ok: false, error: "No selected images could be downloaded." };
    }
    const existingLocal = (fam.thumbnails || []).filter(
        (tp) => tp && !String(tp).includes("web_thumbnails") && !String(tp).toLowerCase().includes("generated_thumbnails") && fs.existsSync(tp)
    );
    const existingWeb = (fam.thumbnails || []).filter((tp) => tp && String(tp).includes("web_thumbnails") && fs.existsSync(tp));
    fam.thumbnails = Array.from(new Set([...existingLocal, ...downloaded, ...existingWeb]));
    fam.posterPath = existingLocal[0] || fam.thumbnails[0] || "";
    fam.manualWebFetch = true;
    fam.webLookupStatus = "verified";
    fam.webLookupCheckedAt = new Date().toISOString();
    fam.webSource = Array.from(sources).join(" + ") || fam.webSource || "Web";
    deduplicateFamilyThumbnails(fam);
    saveVaultDb(db);
    return { ok: true, addedCount: downloaded.length, family: fam, families: db.families };
}

function createCollection(name) {
    const clean = String(name || "").trim();
    if (!clean) return { ok: false, error: "Collection name is required." };
    const cfg = loadConfig();
    const list = [...(cfg.collections || [])];
    const id = `col_${crypto.createHash("md5").update(`${clean}|${Date.now()}`).digest("hex").slice(0, 8)}`;
    list.push({ id, name: clean, familyIds: [], createdAt: new Date().toISOString() });
    const saved = saveConfig({ collections: list });
    return { ok: true, collections: saved.collections, collectionId: id };
}

function deleteCollection(collectionId) {
    const cfg = loadConfig();
    const filtered = (cfg.collections || []).filter((c) => c.id !== collectionId);
    const saved = saveConfig({ collections: filtered });
    return { ok: true, collections: saved.collections };
}

function updateCollectionMembership(collectionId, familyId, add = true) {
    const cfg = loadConfig();
    const list = (cfg.collections || []).map((c) => {
        if (c.id !== collectionId) return c;
        const set = new Set(c.familyIds || []);
        if (add) set.add(String(familyId));
        else set.delete(String(familyId));
        return { ...c, familyIds: Array.from(set) };
    });
    const saved = saveConfig({ collections: list });
    return { ok: true, collections: saved.collections };
}

function exportFontsToZip({ familyIds = [], outputPath = "" } = {}) {
    if (!outputPath) return { ok: false, error: "No output archive path provided." };
    const db = loadVaultDb();
    const idSet = new Set((familyIds || []).map(String));
    const selected = db.families.filter((f) => idSet.has(f.id));
    if (selected.length === 0) return { ok: false, error: "No font families selected for packaging." };

    const zip = new AdmZip();
    const usedNames = new Set();
    let fileCount = 0;

    for (const fam of selected) {
        const famSlug = slugify(fam.family);
        for (const fc of fam.faces || []) {
            if (!fc.file_path || !fs.existsSync(fc.file_path)) continue;
            const rawExt = path.extname(fc.file_path);
            const ext = rawExt && /\.(ttf|otf|woff2?)$/i.test(rawExt) ? rawExt : (fc.ext || ".ttf");
            let baseName = path.basename(fc.file_path);
            if (!rawExt) baseName = `${fc.ps || famSlug}${ext}`;
            let entryName = `${famSlug}/${baseName}`;
            let n = 2;
            while (usedNames.has(entryName.toLowerCase())) {
                const stem = path.basename(baseName, path.extname(baseName));
                entryName = `${famSlug}/${stem}_${n}${ext}`;
                n++;
            }
            usedNames.add(entryName.toLowerCase());
            try {
                zip.addLocalFile(fc.file_path, famSlug, path.basename(entryName));
                fileCount++;
            } catch {}
        }
    }

    if (fileCount === 0) return { ok: false, error: "None of the selected font files exist on disk." };
    zip.writeZip(outputPath);
    return { ok: true, filePath: outputPath, fileCount, familyCount: selected.length };
}

function relocateWatchedFolderPath(oldPath, newPath) {
    if (!oldPath || !newPath || !fs.existsSync(newPath)) {
        return { ok: false, error: "Target folder does not exist on disk." };
    }
    const oldResolved = path.resolve(String(oldPath));
    const newResolved = path.resolve(String(newPath));
    const cfg = loadConfig();
    const oldLow = oldResolved.toLowerCase();

    const updatedWatched = (cfg.watchedFolders || []).map((w) =>
        path.resolve(w.path).toLowerCase() === oldLow ? { ...w, path: newResolved } : w
    );
    saveConfig({ watchedFolders: updatedWatched });

    const db = loadVaultDb();
    let relocatedFaces = 0;
    for (const fam of db.families || []) {
        for (const fc of fam.faces || []) {
            if (fc.watchedRoot && path.resolve(fc.watchedRoot).toLowerCase() === oldLow) {
                fc.watchedRoot = newResolved;
            }
            if (fc.file_path) {
                const nextP = rewritePathPrefix(fc.file_path, oldResolved, newResolved);
                if (nextP !== fc.file_path && fs.existsSync(nextP)) {
                    fc.file_path = nextP;
                    relocatedFaces++;
                }
            }
            if (fc.sourcePath) {
                const nextS = rewritePathPrefix(fc.sourcePath, oldResolved, newResolved);
                if (nextS !== fc.sourcePath && fs.existsSync(nextS)) {
                    fc.sourcePath = nextS;
                }
            }
        }
    }
    saveVaultDb(db);
    return { ok: true, relocatedFaces, watchedFolders: updatedWatched, families: db.families };
}

function mergeFamiliesInVault(targetFamilyId, sourceFamilyIds = []) {
    const db = loadVaultDb();
    const target = db.families.find((f) => f.id === targetFamilyId);
    if (!target) return { ok: false, error: "Target family not found." };
    const srcSet = new Set((sourceFamilyIds || []).filter((id) => id && id !== targetFamilyId));
    if (srcSet.size === 0) return { ok: false, error: "Select at least two different families to merge." };

    const sources = db.families.filter((f) => srcSet.has(f.id));
    if (sources.length === 0) return { ok: false, error: "No matching source families found." };

    for (const src of sources) {
        for (const fc of src.faces || []) {
            const exists = (target.faces || []).some((t) => t.ps === fc.ps || (t.fileHash && t.fileHash === fc.fileHash));
            if (!exists) target.faces.push(fc);
        }
        const existingLocal = (target.thumbnails || []).filter((t) => !String(t).includes("web_thumbnails") && fs.existsSync(t));
        const srcLocal = (src.thumbnails || []).filter((t) => !String(t).includes("web_thumbnails") && fs.existsSync(t));
        const existingWeb = (target.thumbnails || []).filter((t) => String(t).includes("web_thumbnails") && fs.existsSync(t));
        const srcWeb = (src.thumbnails || []).filter((t) => String(t).includes("web_thumbnails") && fs.existsSync(t));
        target.thumbnails = Array.from(new Set([...existingLocal, ...srcLocal, ...existingWeb, ...srcWeb]));
        target.posterPath = target.thumbnails[0] || target.posterPath || "";
        target.styles = Array.from(new Set([...(target.styles || []), ...(src.styles || [])]));
        target.sourceFileNames = Array.from(new Set([...(target.sourceFileNames || []), ...(src.sourceFileNames || [])]));
        if (src.caption && (!target.caption || src.caption.length > target.caption.length)) {
            target.caption = src.caption;
        }
        if (src.supports_arabic) target.supports_arabic = true;
        if (src.supports_latin) target.supports_latin = true;
        if (src.isSystemInstalled) target.isSystemInstalled = true;
        if (Array.isArray(src.variableAxes) && src.variableAxes.length > 0 && (!target.variableAxes || target.variableAxes.length === 0)) {
            target.variableAxes = src.variableAxes;
            target.variableInstances = src.variableInstances || [];
        }
    }

    target.script = target.supports_arabic && target.supports_latin
        ? "AR/EN"
        : target.supports_arabic
            ? "AR"
            : target.script;
    deduplicateFamilyThumbnails(target);
    recomputeFamilySummaryMetrics(target);

    db.families = db.families.filter((f) => !srcSet.has(f.id));
    deduplicateVaultFonts(db);
    saveVaultDb(db);
    return { ok: true, mergedFamily: target, families: db.families };
}

function saveManualFamilyOverride(payload) {
    const {
        familyId,
        familyName,
        script,
        styles,
        weightClass,
        widthProportion,
        contrast,
        manualOverride = true,
    } = payload || {};
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found." };

    if (manualOverride === false) {
        fam.manualOverride = false;
        const primary = (fam.faces || [])[0];
        if (primary && primary.file_path && fs.existsSync(primary.file_path)) {
            try {
                const parsed = parseFontFile(primary.file_path);
                fam.script = parsed.script;
                fam.supports_arabic = parsed.supports_arabic;
                fam.supports_latin = parsed.supports_latin;
                fam.isIconFont = Boolean(parsed.isIconFont);
                fam.weightClass = parsed.weightClass;
                fam.opticalWeight = parsed.weightClass;
                fam.widthProportion = parsed.widthProportion;
                fam.contrast = parsed.contrast;
                fam.styles = autoTagFontStyles({
                    familyName: fam.family,
                    caption: fam.caption || "",
                    weightClass: fam.weightClass || 400,
                    contrast: fam.contrast || "medium",
                    supportsArabic: Boolean(fam.supports_arabic),
                    latinClasses: parsed.latinClasses || [],
                });
                recomputeFamilySummaryMetrics(fam);
            } catch {}
        }
        saveVaultDb(db);
        return { ok: true, family: fam, families: db.families };
    }

    if (typeof familyName === "string" && familyName.trim()) {
        fam.family = familyName.trim();
    }
    if (["AR", "AR/EN", "EN", "SYM"].includes(script)) {
        fam.script = script;
        fam.supports_arabic = script === "AR" || script === "AR/EN";
        fam.supports_latin = script === "EN" || script === "AR/EN";
        fam.isIconFont = script === "SYM";
        fam.capabilities = fam.capabilities || {};
        fam.capabilities.isBilingual = script === "AR/EN";
    }
    if (Array.isArray(styles)) {
        fam.styles = Array.from(new Set(styles.map((s) => String(s || "").trim()).filter(Boolean)));
    }
    const wNum = Number(weightClass);
    if (Number.isFinite(wNum) && wNum >= 100 && wNum <= 900) {
        fam.weightClass = wNum;
        fam.opticalWeight = wNum;
        fam.minWeight = Math.min(fam.minWeight || wNum, wNum);
        fam.maxWeight = Math.max(fam.maxWeight || wNum, wNum);
        if ((fam.faces || []).length === 1) {
            fam.faces[0].weightClass = wNum;
            fam.faces[0].opticalWeight = wNum;
        }
    }
    if (["condensed", "normal", "extended"].includes(widthProportion)) {
        fam.widthProportion = widthProportion;
    }
    if (["low", "medium", "high"].includes(contrast)) {
        fam.contrast = contrast;
    }
    fam.manualOverride = true;
    fam.visualAnalyzed = true;
    fam.manualUpdatedAt = new Date().toISOString();

    saveVaultDb(db);
    return { ok: true, family: fam, families: db.families };
}

function addCustomThumbnailToFamily(familyId, { filePath = "", imageDataUrl = "", setAsCover = true } = {}) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found." };

    paths.ensureVaultDirectories();
    let destPath = "";
    if (filePath && fs.existsSync(filePath)) {
        const buf = fs.readFileSync(filePath);
        if (!buf || buf.length < 128) return { ok: false, error: "Image file is empty or invalid." };
        const h = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
        const ext = [".jpg", ".jpeg", ".png", ".webp"].includes(path.extname(filePath).toLowerCase())
            ? path.extname(filePath).toLowerCase()
            : ".png";
        destPath = path.join(paths.VAULT_POSTERS_DIR, `custom_${familyId}_${h}${ext}`);
        if (!fs.existsSync(destPath)) fs.writeFileSync(destPath, buf);
    } else if (imageDataUrl && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(imageDataUrl)) {
        const match = imageDataUrl.match(/^data:image\/([a-z]+);base64,(.+)$/i);
        const ext = match[1].toLowerCase() === "jpeg" ? ".jpg" : `.${match[1].toLowerCase()}`;
        const buf = Buffer.from(match[2], "base64");
        if (!buf || buf.length < 128) return { ok: false, error: "Pasted image is empty." };
        const h = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
        destPath = path.join(paths.VAULT_POSTERS_DIR, `custom_${familyId}_${h}${ext}`);
        if (!fs.existsSync(destPath)) fs.writeFileSync(destPath, buf);
    } else {
        return { ok: false, error: "Provide a valid image file or clipboard image." };
    }

    if (Array.isArray(fam.removedThumbnails)) {
        fam.removedThumbnails = fam.removedThumbnails.filter((x) => x !== destPath);
    }
    const existing = (fam.thumbnails || []).filter((tp) => tp && tp !== destPath && fs.existsSync(tp));
    fam.thumbnails = setAsCover ? [destPath, ...existing] : [...existing, destPath];
    fam.posterPath = fam.thumbnails[0] || "";
    deduplicateFamilyThumbnails(fam);
    if (setAsCover && fam.thumbnails.includes(destPath) && fam.thumbnails[0] !== destPath) {
        fam.thumbnails = [destPath, ...fam.thumbnails.filter((t) => t !== destPath)];
        fam.posterPath = destPath;
    }
    saveVaultDb(db);
    return { ok: true, addedPath: destPath, family: fam, families: db.families };
}

function setPrimaryThumbnailForFamily(familyId, thumbPath) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found." };
    if (!thumbPath || !fs.existsSync(thumbPath)) return { ok: false, error: "Thumbnail file missing on disk." };
    const normTarget = path.resolve(String(thumbPath)).toLowerCase();
    const rest = (fam.thumbnails || []).filter((tp) => path.resolve(String(tp)).toLowerCase() !== normTarget && fs.existsSync(tp));
    fam.thumbnails = [thumbPath, ...rest];
    fam.posterPath = thumbPath;
    saveVaultDb(db);
    return { ok: true, family: fam, families: db.families };
}

async function searchWebCandidatesForFamily(familyId) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found.", candidates: [] };
    const res = await searchWebThumbnailCandidates(fam);
    return { ok: true, familyId: fam.id, family: fam.family, candidates: res.candidates || [] };
}

async function saveSelectedWebThumbnailsForFamily(familyId, selectedItems = []) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found." };
    const items = Array.isArray(selectedItems) ? selectedItems : [];
    const downloaded = [];
    const sources = new Set(fam.webSource ? fam.webSource.split(" + ").filter(Boolean) : []);
    for (const item of items.slice(0, 8)) {
        const url = typeof item === "string" ? item : item?.url;
        const src = typeof item === "object" && item?.source ? item.source : "";
        if (!url) continue;
        const cached = await downloadAndCacheImage(url, fam.id);
        if (cached && !downloaded.includes(cached)) {
            downloaded.push(cached);
            if (src) sources.add(src);
        }
    }
    if (downloaded.length === 0) {
        return { ok: false, error: "No selected images could be downloaded." };
    }
    const existingLocal = (fam.thumbnails || []).filter(
        (tp) => tp && !String(tp).includes("web_thumbnails") && !String(tp).toLowerCase().includes("generated_thumbnails") && fs.existsSync(tp)
    );
    const existingWeb = (fam.thumbnails || []).filter((tp) => tp && String(tp).includes("web_thumbnails") && fs.existsSync(tp));
    fam.thumbnails = Array.from(new Set([...existingLocal, ...downloaded, ...existingWeb]));
    fam.posterPath = existingLocal[0] || fam.thumbnails[0] || "";
    fam.manualWebFetch = true;
    fam.webLookupStatus = "verified";
    fam.webLookupCheckedAt = new Date().toISOString();
    fam.webSource = Array.from(sources).join(" + ") || fam.webSource || "Web";
    deduplicateFamilyThumbnails(fam);
    saveVaultDb(db);
    return { ok: true, addedCount: downloaded.length, family: fam, families: db.families };
}

function createCollection(name) {
    const clean = String(name || "").trim();
    if (!clean) return { ok: false, error: "Collection name is required." };
    const cfg = loadConfig();
    const list = [...(cfg.collections || [])];
    const id = `col_${crypto.createHash("md5").update(`${clean}|${Date.now()}`).digest("hex").slice(0, 8)}`;
    list.push({ id, name: clean, familyIds: [], createdAt: new Date().toISOString() });
    const saved = saveConfig({ collections: list });
    return { ok: true, collections: saved.collections, collectionId: id };
}

function deleteCollection(collectionId) {
    const cfg = loadConfig();
    const filtered = (cfg.collections || []).filter((c) => c.id !== collectionId);
    const saved = saveConfig({ collections: filtered });
    return { ok: true, collections: saved.collections };
}

function updateCollectionMembership(collectionId, familyId, add = true) {
    const cfg = loadConfig();
    const list = (cfg.collections || []).map((c) => {
        if (c.id !== collectionId) return c;
        const set = new Set(c.familyIds || []);
        if (add) set.add(String(familyId));
        else set.delete(String(familyId));
        return { ...c, familyIds: Array.from(set) };
    });
    const saved = saveConfig({ collections: list });
    return { ok: true, collections: saved.collections };
}

function exportFontsToZip({ familyIds = [], outputPath = "" } = {}) {
    if (!outputPath) return { ok: false, error: "No output archive path provided." };
    const db = loadVaultDb();
    const idSet = new Set((familyIds || []).map(String));
    const selected = db.families.filter((f) => idSet.has(f.id));
    if (selected.length === 0) return { ok: false, error: "No font families selected for packaging." };

    const zip = new AdmZip();
    const usedNames = new Set();
    let fileCount = 0;

    for (const fam of selected) {
        const famSlug = slugify(fam.family);
        for (const fc of fam.faces || []) {
            if (!fc.file_path || !fs.existsSync(fc.file_path)) continue;
            const rawExt = path.extname(fc.file_path);
            const ext = rawExt && /\.(ttf|otf|woff2?)$/i.test(rawExt) ? rawExt : (fc.ext || ".ttf");
            let baseName = path.basename(fc.file_path);
            if (!rawExt) baseName = `${fc.ps || famSlug}${ext}`;
            let entryName = `${famSlug}/${baseName}`;
            let n = 2;
            while (usedNames.has(entryName.toLowerCase())) {
                const stem = path.basename(baseName, path.extname(baseName));
                entryName = `${famSlug}/${stem}_${n}${ext}`;
                n++;
            }
            usedNames.add(entryName.toLowerCase());
            try {
                zip.addLocalFile(fc.file_path, famSlug, path.basename(entryName));
                fileCount++;
            } catch {}
        }
    }

    if (fileCount === 0) return { ok: false, error: "None of the selected font files exist on disk." };
    zip.writeZip(outputPath);
    return { ok: true, filePath: outputPath, fileCount, familyCount: selected.length };
}

function relocateWatchedFolderPath(oldPath, newPath) {
    if (!oldPath || !newPath || !fs.existsSync(newPath)) {
        return { ok: false, error: "Target folder does not exist on disk." };
    }
    const oldResolved = path.resolve(String(oldPath));
    const newResolved = path.resolve(String(newPath));
    const cfg = loadConfig();
    const oldLow = oldResolved.toLowerCase();

    const updatedWatched = (cfg.watchedFolders || []).map((w) =>
        path.resolve(w.path).toLowerCase() === oldLow ? { ...w, path: newResolved } : w
    );
    saveConfig({ watchedFolders: updatedWatched });

    const db = loadVaultDb();
    let relocatedFaces = 0;
    for (const fam of db.families || []) {
        for (const fc of fam.faces || []) {
            if (fc.watchedRoot && path.resolve(fc.watchedRoot).toLowerCase() === oldLow) {
                fc.watchedRoot = newResolved;
            }
            if (fc.file_path) {
                const nextP = rewritePathPrefix(fc.file_path, oldResolved, newResolved);
                if (nextP !== fc.file_path && fs.existsSync(nextP)) {
                    fc.file_path = nextP;
                    relocatedFaces++;
                }
            }
            if (fc.sourcePath) {
                const nextS = rewritePathPrefix(fc.sourcePath, oldResolved, newResolved);
                if (nextS !== fc.sourcePath && fs.existsSync(nextS)) {
                    fc.sourcePath = nextS;
                }
            }
        }
    }
    saveVaultDb(db);
    return { ok: true, relocatedFaces, watchedFolders: updatedWatched, families: db.families };
}

function mergeFamiliesInVault(targetFamilyId, sourceFamilyIds = []) {
    const db = loadVaultDb();
    const target = db.families.find((f) => f.id === targetFamilyId);
    if (!target) return { ok: false, error: "Target family not found." };
    const srcSet = new Set((sourceFamilyIds || []).filter((id) => id && id !== targetFamilyId));
    if (srcSet.size === 0) return { ok: false, error: "Select at least two different families to merge." };

    const sources = db.families.filter((f) => srcSet.has(f.id));
    if (sources.length === 0) return { ok: false, error: "No matching source families found." };

    for (const src of sources) {
        for (const fc of src.faces || []) {
            const exists = (target.faces || []).some((t) => t.ps === fc.ps || (t.fileHash && t.fileHash === fc.fileHash));
            if (!exists) target.faces.push(fc);
        }
        const existingLocal = (target.thumbnails || []).filter((t) => !String(t).includes("web_thumbnails") && fs.existsSync(t));
        const srcLocal = (src.thumbnails || []).filter((t) => !String(t).includes("web_thumbnails") && fs.existsSync(t));
        const existingWeb = (target.thumbnails || []).filter((t) => String(t).includes("web_thumbnails") && fs.existsSync(t));
        const srcWeb = (src.thumbnails || []).filter((t) => String(t).includes("web_thumbnails") && fs.existsSync(t));
        target.thumbnails = Array.from(new Set([...existingLocal, ...srcLocal, ...existingWeb, ...srcWeb]));
        target.posterPath = target.thumbnails[0] || target.posterPath || "";
        target.styles = Array.from(new Set([...(target.styles || []), ...(src.styles || [])]));
        target.sourceFileNames = Array.from(new Set([...(target.sourceFileNames || []), ...(src.sourceFileNames || [])]));
        if (src.caption && (!target.caption || src.caption.length > target.caption.length)) {
            target.caption = src.caption;
        }
        if (src.supports_arabic) target.supports_arabic = true;
        if (src.supports_latin) target.supports_latin = true;
        if (src.isSystemInstalled) target.isSystemInstalled = true;
        if (Array.isArray(src.variableAxes) && src.variableAxes.length > 0 && (!target.variableAxes || target.variableAxes.length === 0)) {
            target.variableAxes = src.variableAxes;
            target.variableInstances = src.variableInstances || [];
        }
    }

    target.script = target.supports_arabic && target.supports_latin
        ? "AR/EN"
        : target.supports_arabic
            ? "AR"
            : target.script;
    deduplicateFamilyThumbnails(target);
    recomputeFamilySummaryMetrics(target);

    db.families = db.families.filter((f) => !srcSet.has(f.id));
    deduplicateVaultFonts(db);
    saveVaultDb(db);
    return { ok: true, mergedFamily: target, families: db.families };
}

function isPathInsideVaultData(targetPath) {
    if (!targetPath) return false;
    try {
        const resolvedRoot = path.resolve(paths.VAULT_DATA_DIR);
        const resolvedTarget = path.resolve(targetPath);
        return resolvedTarget.toLowerCase().startsWith((resolvedRoot + path.sep).toLowerCase());
    } catch {
        return false;
    }
}

function deleteFamilyFromVault(familyId) {
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (!fam) return { ok: false, error: "Font family not found." };

    const candidatesToRemove = new Set();
    for (const face of fam.faces || []) {
        if (face.file_path) candidatesToRemove.add(face.file_path);
    }
    for (const t of fam.thumbnails || []) {
        candidatesToRemove.add(t);
    }
    if (fam.posterPath) candidatesToRemove.add(fam.posterPath);
    if (fam.packPosterPath) candidatesToRemove.add(fam.packPosterPath);

    for (const p of candidatesToRemove) {
        if (!isPathInsideVaultData(p)) continue;
        // Avoid deleting a shared pack poster still referenced by another family
        const stillUsed = db.families.some(
            (other) =>
                other.id !== familyId &&
                ((other.thumbnails || []).includes(p) || other.posterPath === p || other.packPosterPath === p)
        );
        if (stillUsed) continue;
        try {
            if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {}
    }

    db.families = db.families.filter((f) => f.id !== familyId);
    saveVaultDb(db);
    return { ok: true, deletedFamily: fam, families: db.families };
}

function previewSingleFontFile(filePath) {
    if (!filePath || !fs.existsSync(filePath)) {
        return { ok: false, error: "Font file not found." };
    }
    try {
        const parsed = parseFontFile(filePath);
        const autoStyles = autoTagFontStyles({
            familyName: parsed.family,
            caption: "",
            weightClass: parsed.weightClass || 400,
            contrast: parsed.contrast || "medium",
            supportsArabic: Boolean(parsed.supports_arabic),
            latinClasses: parsed.latinClasses || [],
        });
        return {
            ok: true,
            filePath: path.resolve(filePath),
            fileName: path.basename(filePath),
            family: parsed.family,
            style: parsed.style,
            postscript: parsed.postscript,
            script: parsed.isIconFont ? "SYM" : parsed.script,
            isIconFont: Boolean(parsed.isIconFont),
            supports_arabic: parsed.supports_arabic,
            supports_latin: parsed.supports_latin,
            weightClass: parsed.weightClass || 400,
            widthProportion: parsed.widthProportion || "normal",
            contrast: parsed.contrast || "medium",
            autoStyles,
        };
    } catch (err) {
        return { ok: false, error: err?.message || "Could not parse font file." };
    }
}

function commitSingleFontImport(payload) {
    const {
        filePath,
        familyName,
        script,
        tagMode = "auto",
        styles,
        weightClass,
        widthProportion,
        contrast,
        posterImagePath = "",
        linkInPlace = false,
    } = payload || {};

    if (!filePath || !fs.existsSync(filePath)) {
        return { ok: false, error: "Font file not found." };
    }

    paths.ensureVaultDirectories();
    const resolvedSrc = path.resolve(filePath);
    const parsed = parseFontFile(resolvedSrc);

    const targetFamily = typeof familyName === "string" && familyName.trim()
        ? familyName.trim()
        : parsed.family;
    parsed.family = targetFamily;

    if (["AR", "AR/EN", "EN", "SYM"].includes(script)) {
        parsed.script = script;
        parsed.supports_arabic = script === "AR" || script === "AR/EN";
        parsed.supports_latin = script === "EN" || script === "AR/EN";
        parsed.isIconFont = script === "SYM";
        if (parsed.capabilities) {
            parsed.capabilities.isBilingual = script === "AR/EN";
        }
    }

    const useLinkInPlace = Boolean(linkInPlace || isSystemOrInstalledFontPath(resolvedSrc));
    if (useLinkInPlace) {
        parsed.installedPath = resolvedSrc;
    } else {
        const famDir = path.join(paths.VAULT_FONTS_DIR, slugify(targetFamily));
        paths.ensureDir(famDir);
        const cleanName = path.basename(resolvedSrc).replace(/[<>:"/\\|?*]/g, "_");
        const destPath = path.join(famDir, cleanName);
        if (!fs.existsSync(destPath)) {
            fs.copyFileSync(resolvedSrc, destPath);
        }
        parsed.installedPath = destPath;
    }
    parsed.sourcePath = resolvedSrc;
    parsed.sourceFileName = path.basename(resolvedSrc);
    if (isSystemOrInstalledFontPath(resolvedSrc)) {
        parsed.isSystemInstalled = true;
    }

    const thumbs = [];
    const posterSources = {};
    if (posterImagePath && fs.existsSync(posterImagePath)) {
        const copiedPoster = copyPosterToVault(posterImagePath, `single|${resolvedSrc}`);
        if (copiedPoster) {
            thumbs.push(copiedPoster);
            posterSources[copiedPoster] = path.resolve(posterImagePath);
        }
    } else {
        const localPkg = findLocalPostersForFont(resolvedSrc, path.dirname(resolvedSrc), null, targetFamily);
        if (localPkg && Array.isArray(localPkg.thumbnails) && localPkg.thumbnails.length > 0) {
            thumbs.push(...localPkg.thumbnails);
            Object.assign(posterSources, localPkg.sourceMap || {});
        }
    }

    const db = loadVaultDb();
    const ctx = buildDbIndexContext(db);
    const nowIso = new Date().toISOString();
    const meta = {
        caption: "",
        posterPath: thumbs[0] || "",
        thumbnails: thumbs,
        posterSources,
        linkInPlace: Boolean(useLinkInPlace),
        isSystemInstalled: isSystemOrInstalledFontPath(resolvedSrc),
        source: isSystemOrInstalledFontPath(resolvedSrc) ? "system" : "local",
        sourceArchiveName: parsed.sourceFileName,
        skipPosterDedup: true,
    };

    const famDoc = applyParsedFontToDb(db, parsed, meta, ctx, nowIso);
    if (!famDoc) return { ok: false, error: "Could not add font family." };

    if (tagMode === "manual") {
        if (Array.isArray(styles)) {
            famDoc.styles = Array.from(new Set(styles.map((s) => String(s || "").trim()).filter(Boolean)));
        }
        const wNum = Number(weightClass);
        if (Number.isFinite(wNum) && wNum >= 100 && wNum <= 900) {
            famDoc.weightClass = wNum;
            famDoc.opticalWeight = wNum;
            famDoc.minWeight = Math.min(famDoc.minWeight || wNum, wNum);
            famDoc.maxWeight = Math.max(famDoc.maxWeight || wNum, wNum);
        }
        if (["condensed", "normal", "extended"].includes(widthProportion)) {
            famDoc.widthProportion = widthProportion;
        }
        if (["low", "medium", "high"].includes(contrast)) {
            famDoc.contrast = contrast;
        }
        famDoc.manualOverride = true;
        famDoc.manualUpdatedAt = nowIso;
    }

    deduplicateVaultFonts(db);
    deduplicatePackPosters(db);
    saveVaultDb(db);

    const savedFam = db.families.find((f) => f.id === famDoc.id) || famDoc;
    return {
        ok: true,
        family: savedFam,
        families: db.families,
    };
}

function deduplicateLibrary() {
    const db = loadVaultDb();
    const res = deduplicateVaultFonts(db);
    saveVaultDb(db);
    return {
        ok: true,
        ...res,
        families: db.families,
    };
}

function deduplicateLibraryPhotos() {
    const db = loadVaultDb();
    const packDedup = deduplicatePackPosters(db);
    const photoDedup = deduplicateDatabasePhotos(db, paths.VAULT_DATA_DIR);
    db.photosDeduplicatedAt = new Date().toISOString();
    saveVaultDb(db);
    return {
        ok: true,
        ...photoDedup,
        packDedupCount: packDedup,
        families: db.families,
    };
}

module.exports = {
    loadConfig,
    saveConfig,
    loadVaultDb,
    saveVaultDb,
    ingestFontSourceFile,
    importLocalSources,
    rescanAndMatchPhotos,
    reanalyzeLibraryOpenType,
    updateVisualMetricsBatch,
    fetchWebThumbnailsForFamily,
    batchFetchMissingWebThumbnails,
    batchFetchMissingMetadata: batchFetchMissingWebThumbnails,
    cancelBatchWebFetch,
    scanSystemArabicFonts,
    relocateSystemFontCopiesFromVault,
    extractMissingVariableAxesInDb,
    backfillFoundryMetadataInDb,
    isSystemOrInstalledFontPath,
    changeRootDirectory,
    removeThumbnailFromFamily,
    addCustomThumbnailToFamily,
    setPrimaryThumbnailForFamily,
    searchWebCandidatesForFamily,
    saveSelectedWebThumbnailsForFamily,
    createCollection,
    deleteCollection,
    updateCollectionMembership,
    exportFontsToZip,
    relocateWatchedFolderPath,
    mergeFamiliesInVault,
    saveManualFamilyOverride,
    deleteFamilyFromVault,
    previewSingleFontFile,
    commitSingleFontImport,
    linkWatchedFolder,
    unlinkWatchedFolder,
    buildDbIndexContext,
    applyParsedFontToDb,
    runFontImportWorkerPool,
    deduplicatePackPosters,
    collectFilesRecursive,
    deduplicateVaultFonts,
    deduplicateLibrary,
    deduplicateLibraryPhotos,
    discoverCandidateExportDirs,
    buildTelegramExportIndex,
    matchSingleFamilyLocalPhotos,
    matchMissingLocalPhotosInDb,
};
