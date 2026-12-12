const fs = require("fs");
const path = require("path");
const paths = require("./paths");
const {
    loadConfig,
    saveConfig,
    loadVaultDb,
    saveVaultDb,
    buildDbIndexContext,
    applyParsedFontToDb,
    runFontImportWorkerPool,
    deduplicateVaultFonts,
    deduplicatePackPosters,
    linkWatchedFolder,
    unlinkWatchedFolder,
    buildTelegramExportIndex,
    matchSingleFamilyLocalPhotos,
} = require("./vaultStore");
const { extractFontArchiveWithMedia } = require("./archiveExtractor");
const { findLocalPostersForFont, copyPosterToVault, loadTelegramExportFromDir } = require("./telegramExportParser");
const { deduplicateDatabasePhotos } = require("./photoDeduplicator");
const { deactivateFontFaces } = require("./adobeBridge");

const FONT_EXTS = new Set([".ttf", ".otf"]);
const ARCHIVE_EXTS = new Set([".zip", ".rar", ".7z"]);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const TRACKED_EXTS = new Set([...FONT_EXTS, ...ARCHIVE_EXTS, ...IMAGE_EXTS]);

const activeWatchers = new Map(); // normPath -> fs.FSWatcher
const debounceTimers = new Map(); // normPath -> Timeout
const syncingInFlight = new Set(); // normPath

function loadWatchSnapshots() {
    try {
        if (!fs.existsSync(paths.VAULT_WATCH_STATE_FILE)) return { folders: {} };
        const raw = JSON.parse(fs.readFileSync(paths.VAULT_WATCH_STATE_FILE, "utf8"));
        return { folders: raw && typeof raw.folders === "object" ? raw.folders : {} };
    } catch {
        return { folders: {} };
    }
}

function saveWatchSnapshots(data) {
    paths.ensureVaultDirectories();
    const target = paths.VAULT_WATCH_STATE_FILE;
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, target);
}

function scanFolderTreeStats(rootDir) {
    const files = {};
    const webDirRx = /^web[\s_-]*fonts?(\s*&\s*demo)?$|^webfont$/i;

    const walk = (dir) => {
        let entries = [];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const ent of entries) {
            if (ent.name.startsWith(".") || ent.name.startsWith("~$") || ent.name === "__MACOSX") continue;
            const full = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                if (!webDirRx.test(ent.name)) walk(full);
                continue;
            }
            if (!ent.isFile()) continue;
            const ext = path.extname(ent.name).toLowerCase();
            if (!TRACKED_EXTS.has(ext)) continue;
            try {
                const st = fs.statSync(full);
                if (IMAGE_EXTS.has(ext) && st.size < 4000) continue;
                files[full] = {
                    size: st.size,
                    mtimeMs: Math.round(st.mtimeMs),
                    ext,
                    dir,
                };
            } catch {}
        }
    };

    walk(rootDir);
    return files;
}

function isUnderOrEqual(childPath, parentDir) {
    try {
        const c = path.resolve(childPath).toLowerCase();
        const p = path.resolve(parentDir).toLowerCase();
        return c === p || c.startsWith(p + path.sep);
    } catch {
        return false;
    }
}

function collectTelegramExportDirsUnder(rootDir) {
    if (!rootDir || !fs.existsSync(rootDir)) return [];
    const found = [];
    const hasExportMarker = (dir) => {
        if (fs.existsSync(path.join(dir, "result.json"))) return true;
        try {
            return fs.readdirSync(dir).some((f) => /^messages\d*\.html$/i.test(f));
        } catch {
            return false;
        }
    };
    if (hasExportMarker(rootDir)) {
        found.push(rootDir);
        return found;
    }
    try {
        for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
            if (!ent.isDirectory()) continue;
            const sub = path.join(rootDir, ent.name);
            if (hasExportMarker(sub)) found.push(sub);
        }
    } catch {}
    return found;
}

/**
 * Computes fast size+mtimeMs delta and applies added fonts, added archives,
 * newly added showcase photos (even without font changes), moves, and deletions.
 */
async function syncWatchedFolder(folderPath, opts = {}) {
    const resolvedRoot = path.resolve(String(folderPath || ""));
    const normKey = resolvedRoot.toLowerCase();

    if (!fs.existsSync(resolvedRoot)) {
        return { ok: false, offline: true, folderPath: resolvedRoot, error: "Folder unavailable" };
    }
    if (syncingInFlight.has(normKey)) {
        return { ok: true, skippedBusy: true, folderPath: resolvedRoot };
    }
    syncingInFlight.add(normKey);

    try {
        const cfg = loadConfig();
        const folderEntry = (cfg.watchedFolders || []).find(
            (w) => path.resolve(w.path).toLowerCase() === normKey
        );
        const linkInPlace = opts.linkInPlace !== undefined
            ? Boolean(opts.linkInPlace)
            : folderEntry
                ? folderEntry.linkInPlace !== false
                : cfg.settings?.linkImportedFoldersInPlace !== false;

        const snapshots = loadWatchSnapshots();
        const prevSnap = snapshots.folders[normKey] || {};
        const prevFiles = (!opts.forceFull && prevSnap.files) || {};
        const currFiles = scanFolderTreeStats(resolvedRoot);
        const tgExportDirs = collectTelegramExportDirsUnder(resolvedRoot);
        const needsTelegramBackfill = tgExportDirs.length > 0 && (!prevSnap.telegramExportMatched || Boolean(opts.forceFull));

        const addedOrChangedFonts = [];
        const addedOrChangedArchives = [];
        const addedOrChangedImages = [];
        const removedFonts = [];
        const removedImages = [];

        for (const [filePath, info] of Object.entries(currFiles)) {
            const prev = prevFiles[filePath];
            const unchanged = prev && prev.size === info.size && Math.abs(prev.mtimeMs - info.mtimeMs) < 5;
            if (unchanged) continue;

            if (FONT_EXTS.has(info.ext)) addedOrChangedFonts.push(filePath);
            else if (ARCHIVE_EXTS.has(info.ext)) addedOrChangedArchives.push(filePath);
            else if (IMAGE_EXTS.has(info.ext)) addedOrChangedImages.push(filePath);
        }

        for (const [oldPath, prevInfo] of Object.entries(prevFiles)) {
            if (currFiles[oldPath]) continue;
            if (FONT_EXTS.has(prevInfo.ext)) removedFonts.push(oldPath);
            else if (IMAGE_EXTS.has(prevInfo.ext)) removedImages.push(oldPath);
        }

        const totalDelta =
            addedOrChangedFonts.length +
            addedOrChangedArchives.length +
            addedOrChangedImages.length +
            removedFonts.length +
            removedImages.length;

        if (totalDelta === 0 && !needsTelegramBackfill) {
            if (folderEntry) {
                const updatedList = (loadConfig().watchedFolders || []).map((w) =>
                    path.resolve(w.path).toLowerCase() === normKey
                        ? { ...w, lastSyncedAt: new Date().toISOString() }
                        : w
                );
                saveConfig({ watchedFolders: updatedList });
            }
            snapshots.folders[normKey] = {
                files: currFiles,
                telegramExportMatched: Boolean(prevSnap.telegramExportMatched || tgExportDirs.length > 0),
                updatedAt: new Date().toISOString(),
            };
            saveWatchSnapshots(snapshots);
            return {
                ok: true,
                folderPath: resolvedRoot,
                addedFontsCount: 0,
                addedPhotosCount: 0,
                movedFontsCount: 0,
                removedFontsCount: 0,
                changed: false,
            };
        }

        const tgIndex = tgExportDirs.length > 0 ? buildTelegramExportIndex(tgExportDirs) : null;

        paths.ensureVaultDirectories();
        const db = loadVaultDb();
        const ctx = buildDbIndexContext(db);
        const nowIso = new Date().toISOString();
        const folderPosterCache = new Map();

        let addedFontsCount = 0;
        let addedPhotosCount = 0;
        let movedFontsCount = 0;
        let removedFontsCount = 0;
        let removedPhotosCount = 0;
        const tempDirs = [];

        try {
            // 1. Parse newly added/modified loose fonts
            const parsedNewFonts = [];
            if (addedOrChangedFonts.length > 0) {
                const tasks = addedOrChangedFonts.map((srcPath, idx) => ({
                    srcPath,
                    caption: "",
                    taskIndex: idx,
                }));
                await runFontImportWorkerPool(tasks, {
                    fontsDir: paths.VAULT_FONTS_DIR,
                    copyFiles: !linkInPlace,
                    onBatchDone: (results) => {
                        for (const r of results) {
                            if (r.ok && r.parsed) parsedNewFonts.push(r.parsed);
                        }
                    },
                });
            }

            // Build hash map of incoming fonts for instant Move Reconciliation
            const newByHash = new Map();
            for (const p of parsedNewFonts) {
                if (p.fileHash) newByHash.set(p.fileHash, p);
            }

            // 2. Reconcile Removed / Moved Font Files
            if (removedFonts.length > 0) {
                const removedLowSet = new Set(removedFonts.map((p) => path.resolve(p).toLowerCase()));
                const familiesToDeactivate = [];

                for (let fi = db.families.length - 1; fi >= 0; fi--) {
                    const fam = db.families[fi];
                    if (!Array.isArray(fam.faces)) continue;
                    const keptFaces = [];

                    for (const fc of fam.faces) {
                        const matchSrc = fc.sourcePath && removedLowSet.has(path.resolve(fc.sourcePath).toLowerCase());
                        const matchPath = fc.file_path && removedLowSet.has(path.resolve(fc.file_path).toLowerCase());
                        if (!matchSrc && !matchPath) {
                            keptFaces.push(fc);
                            continue;
                        }

                        // Check if the same font reappeared at a new path (Move detection)
                        const movedParsed = fc.fileHash ? newByHash.get(fc.fileHash) : null;
                        if (movedParsed) {
                            movedParsed._consumedAsMove = true;
                            newByHash.delete(fc.fileHash);
                            keptFaces.push({
                                ...fc,
                                file_path: movedParsed.installedPath,
                                sourcePath: movedParsed.sourcePath || movedParsed.installedPath,
                                sourceFileName: movedParsed.sourceFileName || path.basename(movedParsed.installedPath),
                                watchedRoot: resolvedRoot,
                                inPlaceLinked: linkInPlace,
                            });
                            movedFontsCount++;
                            continue;
                        }

                        // Truly deleted from disk (only drop if linked in place or file inside vault no longer exists)
                        if (fc.inPlaceLinked || (fc.watchedRoot && path.resolve(fc.watchedRoot).toLowerCase() === normKey)) {
                            removedFontsCount++;
                        } else {
                            keptFaces.push(fc);
                        }
                    }

                    fam.faces = keptFaces;
                    if (fam.faces.length === 0) {
                        familiesToDeactivate.push(fam);
                        db.families.splice(fi, 1);
                    }
                }

                for (const deadFam of familiesToDeactivate) {
                    try {
                        await deactivateFontFaces(deadFam, null, true);
                    } catch {}
                }
            }

            // 3. Reconcile Removed Images
            if (removedImages.length > 0) {
                const removedImgLow = new Set(removedImages.map((p) => path.resolve(p).toLowerCase()));
                for (const fam of db.families) {
                    if (!fam.posterSources || !Array.isArray(fam.thumbnails)) continue;
                    const deadCachedPosters = new Set();
                    for (const [cachedPoster, srcOrig] of Object.entries(fam.posterSources)) {
                        if (srcOrig && removedImgLow.has(path.resolve(srcOrig).toLowerCase())) {
                            deadCachedPosters.add(cachedPoster);
                            delete fam.posterSources[cachedPoster];
                        }
                    }
                    if (deadCachedPosters.size > 0) {
                        fam.thumbnails = fam.thumbnails.filter((t) => !deadCachedPosters.has(t));
                        fam.posterPath = fam.thumbnails[0] || "";
                        removedPhotosCount += deadCachedPosters.size;
                    }
                }
            }

            // 4. Add remaining truly new/changed loose fonts (with Telegram export + folder poster matching)
            for (const parsed of parsedNewFonts) {
                if (parsed._consumedAsMove) continue;
                const srcFile = parsed.sourcePath || parsed.installedPath;
                const baseKey = path.basename(srcFile).toLowerCase();
                const tgHit = tgIndex?.byFileName?.get(baseKey) || null;
                if (tgHit && (tgHit.thumbnails?.length || tgHit.posterPath)) {
                    const thumbs = Array.isArray(tgHit.thumbnails) && tgHit.thumbnails.length > 0
                        ? tgHit.thumbnails
                        : [tgHit.posterPath].filter(Boolean);
                    const meta = {
                        caption: tgHit.caption || "",
                        posterPath: thumbs[0] || "",
                        thumbnails: thumbs,
                        watchedRoot: resolvedRoot,
                        linkInPlace,
                        channel: tgHit.channel || "",
                        messageId: tgHit.messageId || null,
                        messageDate: tgHit.isoDate || null,
                        source: tgHit.kind || "telegram-html",
                        sourceArchiveName: parsed.sourceFileName || path.basename(srcFile),
                    };
                    const famDoc = applyParsedFontToDb(db, parsed, meta, ctx, nowIso);
                    if (famDoc) {
                        addedFontsCount++;
                        addedPhotosCount += thumbs.length;
                    }
                    continue;
                }
                const pkgMatch = findLocalPostersForFont(srcFile, resolvedRoot, folderPosterCache, parsed.family);
                const parentName = path.basename(path.dirname(srcFile));
                const folderHint =
                    pkgMatch.packageName ||
                    (parentName && parentName !== path.basename(resolvedRoot) && parentName.toLowerCase() !== "files"
                        ? parentName
                        : "");
                const meta = {
                    caption: folderHint,
                    posterPath: pkgMatch.thumbnails[0] || "",
                    thumbnails: pkgMatch.thumbnails,
                    posterSources: pkgMatch.sourceMap || {},
                    watchedRoot: resolvedRoot,
                    linkInPlace,
                    source: "local",
                    sourceArchiveName: parsed.sourceFileName || path.basename(srcFile),
                };
                const famDoc = applyParsedFontToDb(db, parsed, meta, ctx, nowIso);
                if (famDoc) {
                    addedFontsCount++;
                    if (pkgMatch.thumbnails.length > 0) addedPhotosCount += pkgMatch.thumbnails.length;
                }
            }

            // 5. Extract and add any new/changed archives (.zip / .rar / .7z)
            if (addedOrChangedArchives.length > 0) {
                const batchTs = Date.now();
                for (let idx = 0; idx < addedOrChangedArchives.length; idx++) {
                    const archPath = addedOrChangedArchives[idx];
                    const tempDir = path.join(paths.VAULT_DOWNLOADS_DIR, `watch_${batchTs}_${idx}`);
                    tempDirs.push(tempDir);
                    try {
                        const tgArchHit = tgIndex?.byFileName?.get(path.basename(archPath).toLowerCase()) || null;
                        const pkgMatch = findLocalPostersForFont(archPath, resolvedRoot, folderPosterCache);
                        const extracted = await extractFontArchiveWithMedia(archPath, tempDir);
                        let mergedThumbs = [
                            ...((tgArchHit?.thumbnails) || (tgArchHit?.posterPath ? [tgArchHit.posterPath] : [])),
                            ...(pkgMatch.thumbnails || []),
                        ];
                        const sourceMap = { ...(pkgMatch.sourceMap || {}) };
                        if (extracted.images && extracted.images.length > 0) {
                            extracted.images.slice(0, 8).forEach((imgP, imgIdx) => {
                                const cp = copyPosterToVault(imgP, `${archPath}|${imgIdx}`);
                                if (cp) mergedThumbs.push(cp);
                            });
                        }
                        mergedThumbs = Array.from(new Set(mergedThumbs));

                        if (extracted.fonts.length > 0) {
                            const tasks = extracted.fonts.map((fPath, fi) => ({
                                srcPath: fPath,
                                caption: tgArchHit?.caption || pkgMatch.packageName || "",
                                taskIndex: fi,
                            }));
                            await runFontImportWorkerPool(tasks, {
                                fontsDir: paths.VAULT_FONTS_DIR,
                                copyFiles: true,
                                onBatchDone: (results) => {
                                    for (const r of results) {
                                        if (!r.ok || !r.parsed) continue;
                                        const meta = {
                                            caption: tgArchHit?.caption || pkgMatch.packageName || "",
                                            posterPath: mergedThumbs[0] || "",
                                            thumbnails: mergedThumbs,
                                            posterSources: sourceMap,
                                            watchedRoot: resolvedRoot,
                                            linkInPlace: false,
                                            channel: tgArchHit?.channel || "",
                                            messageId: tgArchHit?.messageId || null,
                                            messageDate: tgArchHit?.isoDate || null,
                                            source: tgArchHit?.kind || "local",
                                            sourceArchiveName: path.basename(archPath),
                                        };
                                        if (applyParsedFontToDb(db, r.parsed, meta, ctx, nowIso)) {
                                            addedFontsCount++;
                                        }
                                    }
                                },
                            });
                        }
                    } catch {}
                }
            }

            // 5b. Backfill Telegram Export photos for already-indexed families under this watched folder
            if (tgIndex && (needsTelegramBackfill || addedOrChangedImages.length > 0)) {
                for (const fam of db.families) {
                    const belongsHere = (fam.faces || []).some((fc) => {
                        const sp = fc.sourcePath || fc.file_path || "";
                        return (sp && isUnderOrEqual(sp, resolvedRoot)) || (fc.watchedRoot && path.resolve(fc.watchedRoot).toLowerCase() === normKey);
                    });
                    if (!belongsHere) continue;
                    const prevCount = (fam.thumbnails || []).filter((tp) => !String(tp).includes("web_thumbnails")).length;
                    if (matchSingleFamilyLocalPhotos(fam, tgIndex, [resolvedRoot, ...tgExportDirs], folderPosterCache, { replaceAutoWeb: true })) {
                        const nextCount = (fam.thumbnails || []).filter((tp) => !String(tp).includes("web_thumbnails")).length;
                        if (nextCount > prevCount) addedPhotosCount += (nextCount - prevCount);
                    }
                }
            }

            // 6. Photo-only additions: match newly added images to already-indexed fonts under this folder
            if (addedOrChangedImages.length > 0) {
                const newImgDirs = new Set(addedOrChangedImages.map((ip) => path.resolve(path.dirname(ip)).toLowerCase()));
                const freshPosterCache = new Map();

                for (const fam of db.families) {
                    const blockedSet = new Set(fam.removedThumbnails || []);
                    for (const fc of fam.faces || []) {
                        const srcFile = fc.sourcePath || fc.file_path;
                        if (!srcFile || !isUnderOrEqual(srcFile, resolvedRoot)) continue;

                        // Check if any new image sits near this font file (same folder, showcase subfolder, or up to 3 parent dirs)
                        const fontDir = path.dirname(srcFile);
                        let touchesNewImage = false;
                        let cur = fontDir;
                        for (let depth = 0; depth <= 3; depth++) {
                            const curLow = path.resolve(cur).toLowerCase();
                            if (newImgDirs.has(curLow)) {
                                touchesNewImage = true;
                                break;
                            }
                            // Check direct subdirs like pics/, images/, previews/
                            for (const imgDir of newImgDirs) {
                                if (path.dirname(imgDir).toLowerCase() === curLow) {
                                    touchesNewImage = true;
                                    break;
                                }
                            }
                            if (touchesNewImage || curLow === normKey) break;
                            const parent = path.dirname(cur);
                            if (!parent || parent === cur) break;
                            cur = parent;
                        }
                        if (!touchesNewImage) continue;

                        const pkg = findLocalPostersForFont(srcFile, resolvedRoot, freshPosterCache, fam.family);
                        const validFound = (pkg.thumbnails || []).filter((tp) => tp && !blockedSet.has(tp) && fs.existsSync(tp));
                        if (validFound.length > 0) {
                            const existing = (fam.thumbnails || []).filter((tp) => !blockedSet.has(tp) && fs.existsSync(tp));
                            const merged = Array.from(new Set([...validFound, ...existing]));
                            const deltaCount = merged.length - existing.length;
                            fam.thumbnails = merged;
                            fam.posterPath = merged[0] || "";
                            fam.posterSources = { ...(fam.posterSources || {}), ...(pkg.sourceMap || {}) };
                            if (deltaCount > 0) addedPhotosCount += deltaCount;
                        }
                        break;
                    }
                }
            }

            deduplicateVaultFonts(db);
            deduplicatePackPosters(db);
            if (addedPhotosCount > 0 || addedFontsCount > 0) {
                deduplicateDatabasePhotos(db, paths.VAULT_DATA_DIR);
            }
            saveVaultDb(db);
        } finally {
            for (const td of tempDirs) {
                try {
                    fs.rmSync(td, { recursive: true, force: true });
                } catch {}
            }
        }

        // Persist updated stat snapshot & folder lastSyncedAt
        snapshots.folders[normKey] = {
            files: currFiles,
            telegramExportMatched: tgExportDirs.length > 0,
            updatedAt: new Date().toISOString(),
        };
        saveWatchSnapshots(snapshots);

        const statsObj = {
            addedFonts: addedFontsCount,
            addedPhotos: addedPhotosCount,
            movedFonts: movedFontsCount,
            removedFonts: removedFontsCount,
            removedPhotos: removedPhotosCount,
        };
        if (folderEntry) {
            const updatedList = (loadConfig().watchedFolders || []).map((w) =>
                path.resolve(w.path).toLowerCase() === normKey
                    ? { ...w, lastSyncedAt: new Date().toISOString(), lastStats: statsObj }
                    : w
            );
            saveConfig({ watchedFolders: updatedList });
        }

        const changed =
            addedFontsCount > 0 ||
            addedPhotosCount > 0 ||
            movedFontsCount > 0 ||
            removedFontsCount > 0 ||
            removedPhotosCount > 0;

        return {
            ok: true,
            folderPath: resolvedRoot,
            addedFontsCount,
            addedPhotosCount,
            movedFontsCount,
            removedFontsCount,
            removedPhotosCount,
            changed,
        };
    } finally {
        syncingInFlight.delete(normKey);
    }
}

/**
 * Seeds the snapshot baseline right after a full folder import so the next delta check starts clean.
 */
function seedSnapshotForFolder(folderPath) {
    try {
        const resolved = path.resolve(String(folderPath || ""));
        if (!fs.existsSync(resolved)) return;
        const snapshots = loadWatchSnapshots();
        snapshots.folders[resolved.toLowerCase()] = {
            files: scanFolderTreeStats(resolved),
            updatedAt: new Date().toISOString(),
        };
        saveWatchSnapshots(snapshots);
    } catch {}
}

async function syncAllWatchedFolders(opts = {}) {
    const cfg = loadConfig();
    const list = (cfg.watchedFolders || []).filter((w) => w && w.enabled !== false);
    const summary = {
        ok: true,
        folderCount: list.length,
        addedFontsCount: 0,
        addedPhotosCount: 0,
        movedFontsCount: 0,
        removedFontsCount: 0,
        removedPhotosCount: 0,
        offlineFolders: [],
        results: [],
    };

    for (const entry of list) {
        const res = await syncWatchedFolder(entry.path, opts);
        summary.results.push(res);
        if (res.offline) {
            summary.offlineFolders.push(entry.path);
            continue;
        }
        if (res.ok) {
            summary.addedFontsCount += res.addedFontsCount || 0;
            summary.addedPhotosCount += res.addedPhotosCount || 0;
            summary.movedFontsCount += res.movedFontsCount || 0;
            summary.removedFontsCount += res.removedFontsCount || 0;
            summary.removedPhotosCount += res.removedPhotosCount || 0;
        }
    }

    summary.changed =
        summary.addedFontsCount > 0 ||
        summary.addedPhotosCount > 0 ||
        summary.movedFontsCount > 0 ||
        summary.removedFontsCount > 0 ||
        summary.removedPhotosCount > 0;

    return summary;
}

function stopAllFolderWatchers() {
    for (const timer of debounceTimers.values()) {
        clearTimeout(timer);
    }
    debounceTimers.clear();

    for (const watcher of activeWatchers.values()) {
        try {
            watcher.close();
        } catch {}
    }
    activeWatchers.clear();
}

function startWatchingFolders(onChangeCallback = null) {
    stopAllFolderWatchers();
    const cfg = loadConfig();
    const list = (cfg.watchedFolders || []).filter((w) => w && w.enabled !== false && fs.existsSync(w.path));

    for (const entry of list) {
        const resolved = path.resolve(entry.path);
        const normKey = resolved.toLowerCase();
        try {
            const watcher = fs.watch(resolved, { recursive: true }, (_eventType, filename) => {
                if (filename) {
                    const base = path.basename(String(filename));
                    if (base.startsWith(".") || base.startsWith("~$") || /\.(tmp|part|crdownload)$/i.test(base)) {
                        return;
                    }
                    const ext = path.extname(base).toLowerCase();
                    if (ext && !TRACKED_EXTS.has(ext)) return;
                }
                if (debounceTimers.has(normKey)) {
                    clearTimeout(debounceTimers.get(normKey));
                }
                const timer = setTimeout(async () => {
                    debounceTimers.delete(normKey);
                    const res = await syncWatchedFolder(resolved);
                    if (res && res.ok && res.changed && onChangeCallback) {
                        onChangeCallback(res);
                    }
                }, 1500);
                debounceTimers.set(normKey, timer);
            });
            watcher.on("error", () => {
                // Gracefully ignore disconnected external drives without crashing app
            });
            activeWatchers.set(normKey, watcher);
        } catch {}
    }
}

module.exports = {
    scanFolderTreeStats,
    syncWatchedFolder,
    syncAllWatchedFolders,
    seedSnapshotForFolder,
    startWatchingFolders,
    stopAllFolderWatchers,
    linkWatchedFolder,
    unlinkWatchedFolder,
};
