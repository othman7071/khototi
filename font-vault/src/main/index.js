const path = require("path");
const fs = require("fs");
const os = require("os");
const { app, BrowserWindow, ipcMain, dialog, shell, session, Tray, Menu, nativeImage } = require("electron");
const paths = require("./paths");

const isTestProfile = paths.IS_TEST_PROFILE;
const isCrawlMode = isTestProfile && process.env.FONT_VAULT_CRAWL_MODE === "1";
const isTelegramDisabled = process.env.FONT_VAULT_DISABLE_TELEGRAM === "1";

if (isTestProfile) {
    const electronUserData = path.join(paths.TEST_PROFILE_DIR, "electron");
    paths.ensureDir(electronUserData);
    app.setPath("userData", electronUserData);
}

if (isCrawlMode) {
    global.__qaCrawlEvents = {
        externalUrls: [],
        shellOpens: [],
        dialogs: [],
        stubbedIpcs: [],
    };
    dialog.showOpenDialog = async (_win, opts) => {
        global.__qaCrawlEvents.dialogs.push({ type: "open", title: opts?.title || "", at: Date.now() });
        return { canceled: true, filePaths: [] };
    };
    dialog.showSaveDialog = async (_win, opts) => {
        global.__qaCrawlEvents.dialogs.push({ type: "save", title: opts?.title || "", at: Date.now() });
        return { canceled: true, filePath: "" };
    };
}

function stubInCrawl(channel) {
    if (!isCrawlMode) return null;
    global.__qaCrawlEvents.stubbedIpcs.push({ channel, at: Date.now() });
    return { ok: false, stubbedInCrawl: true, error: "Stubbed in crawl mode" };
}
const {
    loadConfig,
    saveConfig,
    loadVaultDb,
    saveVaultDb,
    importLocalSources,
    rescanAndMatchPhotos,
    reanalyzeLibraryOpenType,
    updateVisualMetricsBatch,
    fetchWebThumbnailsForFamily,
    batchFetchMissingWebThumbnails,
    cancelBatchWebFetch,
    scanSystemArabicFonts,
    relocateSystemFontCopiesFromVault,
    extractMissingVariableAxesInDb,
    backfillFoundryMetadataInDb,
    matchMissingLocalPhotosInDb,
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
    deduplicateLibrary,
    deduplicateLibraryPhotos,
} = require("./vaultStore");
const { inspectFontGlyphs, renderSpecimenSvg } = require("./fontParser");
const { getFoundryProfile, getFoundryLogoFast, getFontEditorialBio } = require("./foundryService");
const {
    fetchVerifiedPostersForFont,
    tryUpgradeFromBing,
    isBingDisabled,
    YANDEX_REVALIDATE_MS,
} = require("./posterEnricher");
const posterImageCache = require("./posterImageCache");
const {
    loadSnapshotData,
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
} = require("./snapshotSync");
const {
    syncMasterFoundryCatalog,
    getFoundryCatalogStats,
    needsBackgroundFoundryCatalogSync,
    cancelFoundryCatalogSync,
} = require("./foundryCatalog");
const {
    getActivationStatusMap,
    activateFontFaces,
    deactivateFontFaces,
    grantAdobeCommonFontsAccess,
    watchMasterFavorites,
} = require("./adobeBridge");
const { TelegramService, parseProxyLink, fetchSoliSpiritProxies } = require("./telegramService");
const { createSocks5HttpBridge } = require("./socksHttpBridge");
const { checkForUpdates, downloadAndInstallUpdate, cleanupOldUpdateArtifacts } = require("./updaterService");
const { getHarmonicPairings, generatePlaygroundCombo } = require("./pairingEngine");
const collectionsService = require("./collectionsService");
const { inspectFontLab } = require("./fontLabService");
const cepInstaller = require("./cepInstaller");
const pkg = require("../../package.json");
const {
    syncWatchedFolder,
    syncAllWatchedFolders,
    seedSnapshotForFolder,
    startWatchingFolders,
    stopAllFolderWatchers,
    linkWatchedFolder,
    unlinkWatchedFolder,
} = require("./watchedFoldersService");

function restartFolderWatchers() {
    if (isAdobeAudit) return;
    startWatchingFolders((res) => {
        emitToRenderer("watched-folders-synced", res);
        emitToRenderer("vault-updated-batch", { watchedSync: res });
    });
}

let mainWindow = null;
let telegramService = null;
let masterWatcher = null;
let tray = null;
let isQuitting = false;

const isAdobeAudit = process.env.FONT_VAULT_ADOBE_AUDIT === "1";
const launchInBackgroundFlag = process.argv.includes("--background") || process.argv.includes("--tray");

if (!isAdobeAudit && !isTestProfile) {
    const gotLock = app.requestSingleInstanceLock();
    if (!gotLock) {
        app.quit();
        process.exit(0);
    }
    app.on("second-instance", (_ev, argv) => {
        const bgArg = Array.isArray(argv) && (argv.includes("--background") || argv.includes("--tray"));
        if (!bgArg) showAndFocusMainWindow();
    });
}

function getAppIconPath() {
    const p1 = path.join(__dirname, "../../build/icon.png");
    if (fs.existsSync(p1)) return p1;
    const p2 = path.join(__dirname, "../../build/icon.ico");
    if (fs.existsSync(p2)) return p2;
    return "";
}

function writeLauncherManifest(cfgOverride = null) {
    try {
        const cfg = cfgOverride || loadConfig();
        paths.ensureDir(paths.ADOBE_SYNC_DIR);
        const payload = {
            enabled: cfg.settings?.autoLaunchWithAdobePlugin !== false,
            exePath: process.execPath,
            appDir: app.isPackaged ? "" : app.getAppPath(),
            isPackaged: Boolean(app.isPackaged),
            launchArgs: ["--background"],
            updatedAt: new Date().toISOString(),
        };
        fs.writeFileSync(paths.PLUGIN_LAUNCHER_FILE, JSON.stringify(payload, null, 2), "utf8");
    } catch {}
}

function showAndFocusMainWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow(true);
        return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
}

function createTray() {
    if (tray || isAdobeAudit || isTestProfile) return;
    try {
        const iconPath = getAppIconPath();
        const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
        tray = new Tray(icon);
        tray.setToolTip("Arabic Font Vault — Running in Background");
        const menu = Menu.buildFromTemplate([
            { label: "Open Arabic Font Vault", click: () => showAndFocusMainWindow() },
            {
                label: "Scan Installed Fonts",
                click: () => {
                    try {
                        const sysRes = scanSystemArabicFonts();
                        if (sysRes) emitToRenderer("vault-updated-batch", { systemScan: sysRes });
                    } catch {}
                },
            },
            { type: "separator" },
            {
                label: "Quit Completely",
                click: () => {
                    isQuitting = true;
                    app.quit();
                },
            },
        ]);
        tray.setContextMenu(menu);
        tray.on("click", showAndFocusMainWindow);
        tray.on("double-click", showAndFocusMainWindow);
    } catch {}
}

function emitToRenderer(channel, payload) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, payload);
    }
}

function createWindow(forceShow = null) {
    const cfg = loadConfig();
    const shouldHideInitially =
        !isAdobeAudit &&
        !isTestProfile &&
        forceShow !== true &&
        (launchInBackgroundFlag || Boolean(cfg.settings?.startMinimized));
    const iconPath = getAppIconPath();

    mainWindow = new BrowserWindow({
        width: 1400,
        height: 890,
        minWidth: 1000,
        minHeight: 680,
        show: false,
        backgroundColor: cfg.lightTheme ? "#FFFFFF" : "#121214",
        icon: iconPath || undefined,
        title: "Khototi Fonts v8.1.0 — Arabic & Latin Typography Browser",
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
        },
    });

    if (!shouldHideInitially) {
        let shown = false;
        let domReady = false;
        let firstPaintSignaled = false;
        const revealWindow = () => {
            if (shown || !mainWindow || mainWindow.isDestroyed()) return;
            shown = true;
            mainWindow.show();
        };
        const onPaintReady = () => {
            firstPaintSignaled = true;
            if (domReady) revealWindow();
        };
        ipcMain.once("app:first-paint-ready", onPaintReady);
        mainWindow.once("ready-to-show", () => {
            domReady = true;
            if (firstPaintSignaled || isAdobeAudit || isTestProfile) {
                revealWindow();
            } else {
                setTimeout(revealWindow, 2200);
            }
        });
        mainWindow.once("closed", () => {
            ipcMain.removeListener("app:first-paint-ready", onPaintReady);
        });
    }

    mainWindow.on("close", (ev) => {
        if (isQuitting || isAdobeAudit || isTestProfile) return;
        const latestCfg = loadConfig();
        if (latestCfg.settings?.minimizeToTray !== false && tray) {
            ev.preventDefault();
            mainWindow.hide();
        }
    });

    mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"), {
        query: {
            theme: cfg.lightTheme ? "light" : "dark",
            mode: cfg.appMode === "developer" ? "developer" : "user",
        },
    });

    if (process.env.FONT_VAULT_ADOBE_AUDIT === "1") {
        mainWindow.setSize(1280, 800);
        mainWindow.webContents.on("console-message", (_ev, level, message, line) => {
            if (level >= 2 || /err|error|fail/i.test(message)) {
                console.log(`[RENDERER:${level}@${line}] ${message}`);
            }
        });
        mainWindow.webContents.on("did-finish-load", () => {
            setTimeout(async () => {
                try {
                    const fsMod = require("fs");
                    const pathMod = require("path");
                    const outDir = process.env.FONT_VAULT_AUDIT_OUT || pathMod.join(os.tmpdir(), "khototi-audit");
                    fsMod.mkdirSync(outDir, { recursive: true });
                    const snap = async (name) => {
                        const img = await mainWindow.webContents.capturePage();
                        fsMod.writeFileSync(pathMod.join(outDir, name), img.toPNG());
                    };
                    // Wait for catalog & initial posters
                    await new Promise((r) => setTimeout(r, 4500));
                    const browseStats = await mainWindow.webContents.executeJavaScript(`(() => {
                        const cards = [...document.querySelectorAll('#af-browse-cards .af-font-card')];
                        const imgs = [...document.querySelectorAll('#af-browse-cards .af-fc-stage img')];
                        const loaded = imgs.filter(i => i.complete && i.naturalWidth > 0).length;
                        const broken = imgs.filter(i => i.complete && i.naturalWidth === 0).map(i => i.src);
                        const firstCard = cards[0]?.getBoundingClientRect();
                        const firstStage = cards[0]?.querySelector('.af-fc-stage')?.getBoundingClientRect();
                        const firstTag = document.querySelector('#flt-tags .af-tag-pill')?.getBoundingClientRect();
                        return {
                            resultsCount: document.getElementById('af-results-count')?.textContent,
                            cardsCount: cards.length,
                            imgsCount: imgs.length,
                            loadedImgs: loaded,
                            brokenImgs: broken.slice(0, 5),
                            firstCard: firstCard ? { w: Math.round(firstCard.width), h: Math.round(firstCard.height) } : null,
                            firstStageH: firstStage ? Math.round(firstStage.height) : null,
                            firstTag: firstTag ? { w: Math.round(firstTag.width), h: Math.round(firstTag.height), br: getComputedStyle(document.querySelector('#flt-tags .af-tag-pill')).borderRadius } : null,
                        };
                    })()`);
                    await snap("audit_browse_grid.png");

                    const varFilterStats = await mainWindow.webContents.executeJavaScript(`(() => {
                        const btn = document.getElementById('flt-tech-var');
                        const beforeCount = document.getElementById('af-results-count')?.textContent;
                        const beforeFirst = [...document.querySelectorAll('#af-browse-cards .af-fc-name')].slice(0, 4).map(e => e.textContent);
                        btn?.click();
                        const afterCount = document.getElementById('af-results-count')?.textContent;
                        const afterActive = btn?.classList.contains('active');
                        const afterFirst = [...document.querySelectorAll('#af-browse-cards .af-fc-name')].slice(0, 4).map(e => e.textContent);
                        const chips = [...document.querySelectorAll('#af-active-chips .af-chip')].map(e => e.textContent);
                        btn?.click();
                        return { foundBtn: Boolean(btn), beforeCount, afterCount, afterActive, beforeFirst, afterFirst, chips };
                    })()`);

                    await mainWindow.webContents.executeJavaScript(`document.getElementById('btn-mode-list')?.click();`);
                    await new Promise((r) => setTimeout(r, 1200));
                    const listImgs = await mainWindow.webContents.executeJavaScript(`document.querySelectorAll('#af-browse-cards .af-list-thumbs-strip img').length`);
                    await snap("audit_browse_list.png");

                    await mainWindow.webContents.executeJavaScript(`document.getElementById('btn-mode-grid')?.click(); document.querySelector('.af-nav-link[data-route="packs"]')?.click();`);
                    await new Promise((r) => setTimeout(r, 600));
                    await snap("audit_packs.png");

                    await mainWindow.webContents.executeJavaScript(`document.querySelector('.af-nav-link[data-route="foundries"]')?.click();`);
                    await new Promise((r) => setTimeout(r, 900));
                    const foundrySample = await mainWindow.webContents.executeJavaScript(`[...document.querySelectorAll('#af-dir-grid .af-dir-name')].slice(0, 12).map(e => e.textContent)`);
                    await snap("audit_foundries.png");

                    await mainWindow.webContents.executeJavaScript(`document.querySelector('.af-nav-link[data-route="browse"]')?.click(); setTimeout(() => document.querySelector('#af-browse-cards .af-font-card')?.click(), 200);`);
                    await new Promise((r) => setTimeout(r, 2200));
                    const famStats = await mainWindow.webContents.executeJavaScript(`(() => ({
                        title: document.getElementById('af-fam-title')?.textContent,
                        bioLen: (document.getElementById('af-fam-bio')?.textContent || '').length,
                        bioPreview: (document.getElementById('af-fam-bio')?.textContent || '').slice(0, 160),
                        otCards: [...document.querySelectorAll('#af-fam-ot-grid .af-ot-card')].map(c => c.textContent.replace(/\\s+/g, ' ').trim()),
                        posters: document.querySelectorAll('#af-fam-posters-grid img').length,
                    }))()`);
                    await snap("audit_family.png");

                    const identStats = await mainWindow.webContents.executeJavaScript(`(async () => {
                        document.querySelector('.af-nav-link[data-route="recommendations"]')?.click();
                        const cv = document.createElement('canvas');
                        cv.width = 420; cv.height = 120;
                        const ctx = cv.getContext('2d');
                        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 420, 120);
                        ctx.fillStyle = '#000000'; ctx.font = 'bold 54px sans-serif';
                        ctx.fillText('Handgloves', 36, 78);
                        const img = document.getElementById('af-ident-img');
                        document.getElementById('af-drop-zone')?.classList.add('hidden');
                        document.getElementById('af-ident-preview-wrap')?.classList.remove('hidden');
                        await new Promise((res) => { img.onload = res; img.src = cv.toDataURL('image/png'); });
                        document.getElementById('af-ident-run-btn')?.click();
                        await new Promise((res) => setTimeout(res, 1500));
                        return {
                            status: document.getElementById('af-ident-status')?.textContent,
                            matchCount: document.querySelectorAll('#af-ident-results .af-font-card').length,
                            topMatches: [...document.querySelectorAll('#af-ident-results .af-fc-name')].slice(0, 5).map(e => e.textContent),
                        };
                    })()`);
                    await snap("audit_ident.png");

                    console.log("ADOBE_AUDIT_OK", JSON.stringify({ browseStats, varFilterStats, listImgs, foundrySample, famStats, identStats }, null, 2));
                } catch (e) {
                    console.error("ADOBE_AUDIT_ERR", e);
                } finally {
                    app.quit();
                }
            }, 1500);
        });
    }
}

app.whenReady().then(async () => {
    paths.ensureVaultDirectories();
    writeLauncherManifest();
    telegramService = new TelegramService(emitToRenderer);

    createTray();
    createWindow();

    masterWatcher = watchMasterFavorites((statusObj) => {
        emitToRenderer("adobe-activation-changed", statusObj?.map || {});
    });

    // Auto-connect saved Telegram session & scan installed Arabic system fonts if not scanned yet
    setTimeout(() => {
        if (!isTelegramDisabled) {
            telegramService.initFromSavedSession().catch(() => {});
        }
        if (!isAdobeAudit) {
            try {
                const db = loadVaultDb();
                if ((db.version || 3) < 4) {
                    const dedupRes = deduplicateLibrary();
                    if (dedupRes && (dedupRes.removedFacesCount > 0 || dedupRes.removedFamiliesCount > 0)) {
                        emitToRenderer("vault-updated-batch", { dedup: dedupRes });
                    }
                }
                if (!db.systemCopiesRelocatedAt) {
                    const reloc = relocateSystemFontCopiesFromVault(db);
                    if (reloc && reloc.relocatedFacesCount > 0) {
                        saveVaultDb(db);
                        emitToRenderer("vault-updated-batch", { relocatedSystemCopies: reloc });
                    }
                }
                if (!db.variableAxesExtractedAt) {
                    const vRes = extractMissingVariableAxesInDb(db);
                    saveVaultDb(db);
                    if (vRes && vRes.updatedCount > 0) {
                        emitToRenderer("vault-updated-batch", { variableAxes: vRes });
                    }
                }
                if (!db.systemScannedAt || !db.systemAllScriptsScannedAt || !db.iconsCategorizedAt) {
                    const sysRes = scanSystemArabicFonts();
                    if (sysRes && (sysRes.newFamiliesCount > 0 || sysRes.markedExisting > 0 || db.families.some((f) => f.isIconFont))) {
                        emitToRenderer("vault-updated-batch", { systemScan: sysRes });
                    }
                }
                // Photo deduplication already runs on Telegram/local import and watched-folder photo sync; skip on startup.
            } catch {}
            // Start live fs.watch + run fast incremental delta check on linked watch folders
            restartFolderWatchers();
            syncAllWatchedFolders()
                .then((sum) => {
                    if (sum && sum.changed) {
                        emitToRenderer("watched-folders-synced", sum);
                        emitToRenderer("vault-updated-batch", { watchedSync: sum });
                    }
                    const latestDb = loadVaultDb();
                    if (!latestDb.watchedExportsPhotosMatchedAt) {
                        const r = matchMissingLocalPhotosInDb();
                        if (r && r.matchedCount > 0) {
                            emitToRenderer("vault-updated-batch", { rescanPhotos: r });
                        }
                    }
                })
                .catch(() => {});
        }
    }, 1000);

    // Quietly backfill normalized foundry/designer headers for older DB entries in small chunks
    setTimeout(() => {
        if (isAdobeAudit) return;
        const stepFoundries = () => {
            try {
                const r = backfillFoundryMetadataInDb(350);
                if (r.updated > 0) emitToRenderer("vault-updated-batch", { foundriesBackfilled: r.updated });
                if (r.remaining > 0) setTimeout(stepFoundries, 150);
            } catch {}
        };
        stepFoundries();
    }, 2200);

    // (Removed dead runQuietFoundryCatalogSync reference)

    // Quietly keep the bundled Adobe CEP extension installed/updated + sync collections
    setTimeout(() => {
        if (!isTestProfile && !isAdobeAudit) {
            try { cepInstaller.ensureCepExtensionInstalled(); } catch {}
        }
        try { collectionsService.syncCollectionsToCep(); } catch {}
    }, 3000);

    setTimeout(async () => {
        if (isAdobeAudit || (isTestProfile && !process.env.KHOTOTI_UPDATE_FEED_URL)) return;
        setTimeout(() => { cleanupOldUpdateArtifacts().catch(() => {}); }, 8000);
        try {
            const cfg = loadConfig();
            if (cfg.settings?.autoCheckUpdates === false && !process.env.KHOTOTI_UPDATE_FEED_URL) return;
            const res = await checkForUpdates();
            if (res && res.ok && res.updateAvailable) {
                emitToRenderer("update-status", res);
                if (app.isPackaged && res.downloadUrl) {
                    downloadAndInstallUpdate(
                        {
                            downloadUrl: res.downloadUrl,
                            assetName: res.assetName,
                            silent: true,
                            relaunch: true,
                        },
                        (prog) => emitToRenderer("update-download-progress", prog)
                    ).catch((err) => {
                        console.error("[updater] Auto-update failed:", err?.message || err);
                    });
                }
            }
        } catch (err) {
            console.error("[updater] Auto-update check failed:", err?.message || err);
        }
    }, 4500);

    app.on("activate", () => {
        showAndFocusMainWindow();
    });
});

app.on("before-quit", () => {
    isQuitting = true;
    stopAllFolderWatchers();
});

app.on("window-all-closed", () => {
    if (!isQuitting && tray && !isAdobeAudit && !isTestProfile) {
        return; // Keep running quietly in system tray
    }
    stopAllFolderWatchers();
    if (masterWatcher) {
        try {
            masterWatcher.close();
        } catch {}
    }
    if (process.platform !== "darwin") app.quit();
});

// -----------------------------------------------------------------
// IPC HANDLERS
// -----------------------------------------------------------------
ipcMain.handle("vault:get-state", async () => {
    const db = loadVaultDb();
    const activation = getActivationStatusMap();
    const cfg = loadConfig();
    return {
        ok: true,
        appVersion: pkg.version || app.getVersion(),
        families: db.families,
        activationMap: activation.map,
        adobeCommonWritable: activation.adobeCommonWritable,
        masterFavoritesCount: activation.master.count,
        masterFavoritesPath: paths.MASTER_FAVORITES_FILE,
        vaultDataDir: paths.VAULT_DATA_DIR,
        rootConfig: paths.getRootConfig(),
        telegramStatus: telegramService ? telegramService.getStatus() : {},
        savedConfigHint: {
            apiId: cfg.apiId || "",
            phone: cfg.phone || "",
            channelInput: cfg.channelInput || "",
            appMode: cfg.appMode || "user",
            lightTheme: Boolean(cfg.lightTheme),
            devThumbHeight: Number(cfg.devThumbHeight) || 190,
            settings: cfg.settings || {},
            watchedFolders: cfg.watchedFolders || [],
            collections: cfg.collections || [],
            proxy: cfg.proxy || {},
        },
    };
});

ipcMain.handle("vault:import-local", async (_ev, mode) => {
    const options =
        mode === "folder"
            ? { title: "Select Font Folder to Import", properties: ["openDirectory", "multiSelections"] }
            : {
                  title: "Import Font Archives (.zip, .rar), Font Files, or Telegram result.json",
                  properties: ["openFile", "multiSelections"],
                  filters: [
                      { name: "Font Archives, Fonts & Telegram Export", extensions: ["zip", "rar", "7z", "ttf", "otf", "json"] },
                  ],
              };

    const pick = await dialog.showOpenDialog(mainWindow, options);
    if (pick.canceled || !pick.filePaths || pick.filePaths.length === 0) {
        return { ok: true, canceled: true };
    }

    const res = await importLocalSources(pick.filePaths, (prog) => {
        emitToRenderer("local-import-progress", prog);
    });
    for (const p of pick.filePaths) {
        try {
            if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
                seedSnapshotForFolder(p);
            }
        } catch {}
    }
    restartFolderWatchers();
    if (res?.ok && !res?.canceled) {
        emitToRenderer("vault-updated-batch", { localImport: res });
    }
    return res;
});

ipcMain.handle("vault:import-local-paths", async (_ev, pathsList) => {
    const valid = Array.isArray(pathsList) ? pathsList.filter((p) => p && fs.existsSync(p)) : [];
    if (valid.length === 0) return { ok: true, canceled: true };
    const res = await importLocalSources(valid, (prog) => {
        emitToRenderer("local-import-progress", prog);
    });
    for (const p of valid) {
        try {
            if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
                seedSnapshotForFolder(p);
            }
        } catch {}
    }
    restartFolderWatchers();
    if (res?.ok && !res?.canceled) {
        emitToRenderer("vault-updated-batch", { localImport: res });
    }
    return res;
});

ipcMain.handle("vault:pick-single-font", async () => {
    const pick = await dialog.showOpenDialog(mainWindow, {
        title: "Select a Font File (.ttf or .otf)",
        properties: ["openFile"],
        filters: [{ name: "OpenType / TrueType Fonts", extensions: ["ttf", "otf"] }],
    });
    if (pick.canceled || !pick.filePaths?.length) {
        return { ok: true, canceled: true };
    }
    return { ok: true, filePath: pick.filePaths[0] };
});

ipcMain.handle("vault:pick-single-poster", async () => {
    const pick = await dialog.showOpenDialog(mainWindow, {
        title: "Select Showcase Poster Image (Optional)",
        properties: ["openFile"],
        filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] }],
    });
    if (pick.canceled || !pick.filePaths?.length) {
        return { ok: true, canceled: true };
    }
    return { ok: true, filePath: pick.filePaths[0] };
});

ipcMain.handle("vault:preview-single-font", async (_ev, filePath) => {
    return previewSingleFontFile(filePath);
});

ipcMain.handle("vault:commit-single-font", async (_ev, payload) => {
    const res = commitSingleFontImport(payload);
    if (res && res.ok && payload?.activateNow && res.family) {
        try {
            await activateFontFaces(res.family, null);
        } catch {}
    }
    const activation = getActivationStatusMap();
    return {
        ...res,
        activationMap: activation.map,
        adobeCommonWritable: activation.adobeCommonWritable,
    };
});

ipcMain.handle("vault:list-watched-folders", async () => {
    const cfg = loadConfig();
    return { ok: true, watchedFolders: cfg.watchedFolders || [] };
});

ipcMain.handle("vault:add-watched-folder", async (_ev, opts = {}) => {
    let targetPaths = Array.isArray(opts?.paths)
        ? opts.paths
        : opts?.path
            ? [opts.path]
            : [];
    if (targetPaths.length === 0) {
        const pick = await dialog.showOpenDialog(mainWindow, {
            title: "Select One or More Library Folders to Link & Watch",
            properties: ["openDirectory", "multiSelections"],
        });
        if (pick.canceled || !pick.filePaths?.length) {
            return { ok: true, canceled: true };
        }
        targetPaths = pick.filePaths;
    }

    const aggregated = {
        ok: true,
        addedFontsCount: 0,
        addedPhotosCount: 0,
        movedFontsCount: 0,
        removedFontsCount: 0,
    };
    for (const tp of targetPaths) {
        const linkRes = linkWatchedFolder(tp, {
            linkInPlace: opts?.linkInPlace,
            enabled: true,
        });
        if (!linkRes.ok) continue;
        const syncResult = await syncWatchedFolder(tp, { linkInPlace: opts?.linkInPlace });
        if (syncResult && syncResult.ok) {
            aggregated.addedFontsCount += syncResult.addedFontsCount || 0;
            aggregated.addedPhotosCount += syncResult.addedPhotosCount || 0;
            aggregated.movedFontsCount += syncResult.movedFontsCount || 0;
            aggregated.removedFontsCount += syncResult.removedFontsCount || 0;
        }
    }
    restartFolderWatchers();
    const db = loadVaultDb();
    const cfg = loadConfig();
    return {
        ok: true,
        watchedFolders: cfg.watchedFolders || [],
        syncResult: aggregated,
        families: db.families,
    };
});

ipcMain.handle("vault:remove-watched-folder", async (_ev, folderPath) => {
    const stub = stubInCrawl("vault:remove-watched-folder");
    if (stub) return stub;
    const res = unlinkWatchedFolder(folderPath);
    restartFolderWatchers();
    return res;
});

ipcMain.handle("vault:toggle-watched-folder", async (_ev, { folderPath, linkInPlace, enabled }) => {
    const res = linkWatchedFolder(folderPath, { linkInPlace, enabled });
    restartFolderWatchers();
    return res;
});

ipcMain.handle("vault:refresh-watched-folders", async () => {
    const summary = await syncAllWatchedFolders();
    restartFolderWatchers();
    const db = loadVaultDb();
    const cfg = loadConfig();
    const activation = getActivationStatusMap();
    return {
        ok: true,
        summary,
        watchedFolders: cfg.watchedFolders || [],
        families: db.families,
        activationMap: activation.map,
    };
});

ipcMain.handle("vault:delete-family", async (_ev, familyId) => {
    const stub = stubInCrawl("vault:delete-family");
    if (stub) return stub;
    const db = loadVaultDb();
    const fam = db.families.find((f) => f.id === familyId);
    if (fam) {
        try {
            await deactivateFontFaces(fam, null, true);
        } catch {}
    }
    const delRes = deleteFamilyFromVault(familyId);
    const activation = getActivationStatusMap();
    return {
        ok: delRes.ok,
        error: delRes.error,
        families: delRes.families || db.families,
        activationMap: activation.map,
    };
});

ipcMain.handle("vault:inspect-glyphs", async (_ev, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) {
        return { ok: false, error: "Font file not found." };
    }
    try {
        return inspectFontGlyphs(filePath);
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

ipcMain.handle("vault:save-manual-override", async (_ev, payload) => {
    return saveManualFamilyOverride(payload);
});

ipcMain.handle("vault:rescan-photos", async (_ev, pickFolder) => {
    let extraDirs = [];
    if (pickFolder) {
        const pick = await dialog.showOpenDialog(mainWindow, {
            title: "Select Telegram Export Folder (containing messages.html / result.json / photos)",
            properties: ["openDirectory"],
        });
        if (pick.canceled || !pick.filePaths?.length) {
            return { ok: true, canceled: true };
        }
        extraDirs = pick.filePaths;
    }
    return await rescanAndMatchPhotos(extraDirs);
});

ipcMain.handle("vault:reanalyze-library", async () => {
    return reanalyzeLibraryOpenType();
});

ipcMain.handle("vault:update-visual-metrics", async (_ev, updates) => {
    return updateVisualMetricsBatch(updates);
});

ipcMain.handle("vault:fetch-web-family", async (_ev, { familyId, force }) => {
    return await fetchWebThumbnailsForFamily(familyId, Boolean(force));
});

ipcMain.handle("vault:batch-fetch-web", async (_ev, opts = {}) => {
    return await batchFetchMissingWebThumbnails({
        ...(opts || {}),
        onProgress: (prog) => {
            emitToRenderer("web-fetch-progress", prog);
        },
    });
});

ipcMain.handle("vault:cancel-web-fetch", async () => {
    return cancelBatchWebFetch();
});

ipcMain.handle("vault:relocate-system-copies", async () => {
    const stub = stubInCrawl("vault:relocate-system-copies");
    if (stub) return stub;
    return relocateSystemFontCopiesFromVault();
});

ipcMain.handle("vault:add-custom-thumbnail", async (_ev, payload) => {
    return addCustomThumbnailToFamily(payload?.familyId, payload);
});

ipcMain.handle("vault:pick-custom-thumbnail", async (_ev, { familyId, setAsCover = true }) => {
    const pick = await dialog.showOpenDialog(mainWindow, {
        title: "Choose Custom Poster / Thumbnail Image",
        properties: ["openFile"],
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (pick.canceled || !pick.filePaths?.length) {
        return { ok: true, canceled: true };
    }
    return addCustomThumbnailToFamily(familyId, { filePath: pick.filePaths[0], setAsCover });
});

ipcMain.handle("vault:set-primary-thumbnail", async (_ev, { familyId, thumbPath }) => {
    return setPrimaryThumbnailForFamily(familyId, thumbPath);
});

ipcMain.handle("vault:search-web-candidates", async (_ev, familyId) => {
    return await searchWebCandidatesForFamily(familyId);
});

ipcMain.handle("vault:save-selected-web-thumbs", async (_ev, { familyId, items }) => {
    return await saveSelectedWebThumbnailsForFamily(familyId, items);
});

ipcMain.handle("vault:create-collection", async (_ev, name) => {
    return createCollection(name);
});

ipcMain.handle("vault:delete-collection", async (_ev, collectionId) => {
    const stub = stubInCrawl("vault:delete-collection");
    if (stub) return stub;
    return deleteCollection(collectionId);
});

ipcMain.handle("vault:update-collection-member", async (_ev, { collectionId, familyId, add }) => {
    return updateCollectionMembership(collectionId, familyId, add !== false);
});

ipcMain.handle("vault:export-fonts-zip", async (_ev, { familyIds = [], defaultName = "FontPack" }) => {
    const safeName = String(defaultName || "FontPack").replace(/[<>:"/\\|?*]+/g, "_");
    const save = await dialog.showSaveDialog(mainWindow, {
        title: "Package Fonts as ZIP Archive",
        defaultPath: `${safeName}.zip`,
        filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
    });
    if (save.canceled || !save.filePath) {
        return { ok: true, canceled: true };
    }
    return exportFontsToZip({ familyIds, outputPath: save.filePath });
});

ipcMain.handle("vault:relocate-watched-folder", async (_ev, oldPath) => {
    const pick = await dialog.showOpenDialog(mainWindow, {
        title: `Locate Moved Folder (${path.basename(String(oldPath || ""))})`,
        properties: ["openDirectory"],
    });
    if (pick.canceled || !pick.filePaths?.length) {
        return { ok: true, canceled: true };
    }
    const res = relocateWatchedFolderPath(oldPath, pick.filePaths[0]);
    if (res && res.ok) {
        restartFolderWatchers();
    }
    return res;
});

ipcMain.handle("vault:merge-families", async (_ev, { targetFamilyId, sourceFamilyIds }) => {
    const stub = stubInCrawl("vault:merge-families");
    if (stub) return stub;
    return mergeFamiliesInVault(targetFamilyId, sourceFamilyIds);
});

ipcMain.handle("vault:render-specimen-svg", async (_ev, { filePath, text, fontSize }) => {
    try {
        return renderSpecimenSvg(filePath, text, fontSize);
    } catch (err) {
        return { ok: false, error: err?.message || "SVG export failed" };
    }
});

ipcMain.handle("vault:set-app-mode", async (_ev, mode) => {
    const clean = mode === "developer" ? "developer" : "user";
    saveConfig({ appMode: clean });
    return { ok: true, appMode: clean };
});

ipcMain.handle("vault:save-preferences", async (_ev, patch) => {
    const saved = saveConfig(patch || {});
    if (patch && patch.settings && typeof patch.settings.launchAtLogin === "boolean") {
        try {
            if (app.isPackaged) {
                app.setLoginItemSettings({
                    openAtLogin: Boolean(saved.settings?.launchAtLogin),
                    args: ["--background"],
                });
            } else {
                app.setLoginItemSettings({
                    openAtLogin: Boolean(saved.settings?.launchAtLogin),
                    path: process.execPath,
                    args: [app.getAppPath(), "--background"],
                });
            }
        } catch {}
    }
    writeLauncherManifest(saved);
    return { ok: true, saved };
});

ipcMain.handle("vault:remove-thumbnail", async (_ev, { familyId, thumbPath }) => {
    return removeThumbnailFromFamily(familyId, thumbPath);
});

ipcMain.handle("vault:open-data-folder", async () => {
    if (isCrawlMode) {
        global.__qaCrawlEvents.shellOpens.push({ channel: "vault:open-data-folder", path: paths.VAULT_DATA_DIR, at: Date.now() });
        return { ok: true, stubbedInCrawl: true };
    }
    shell.openPath(paths.VAULT_DATA_DIR);
    return { ok: true };
});

ipcMain.handle("vault:scan-system-fonts", async () => {
    return scanSystemArabicFonts();
});

ipcMain.handle("vault:deduplicate-fonts", async () => {
    return deduplicateLibrary();
});

ipcMain.handle("vault:deduplicate-photos", async () => {
    return deduplicateLibraryPhotos();
});

ipcMain.handle("vault:get-root-config", async () => {
    return { ok: true, rootConfig: paths.getRootConfig() };
});

ipcMain.handle("vault:pick-custom-root", async () => {
    const pick = await dialog.showOpenDialog(mainWindow, {
        title: "Select Custom Vault Root Folder",
        properties: ["openDirectory", "createDirectory"],
    });
    if (pick.canceled || !pick.filePaths?.length) {
        return { ok: true, canceled: true };
    }
    return { ok: true, path: pick.filePaths[0] };
});

ipcMain.handle("vault:change-root-folder", async (_ev, opts) => {
    const stub = stubInCrawl("vault:change-root-folder");
    if (stub) return stub;
    return changeRootDirectory(opts || {});
});

ipcMain.handle("adobe:activate", async (_ev, { familyId, facePostscripts }) => {
    let fam = null;
    let v8UpdatedFamily = null;
    if (String(familyId || "").startsWith("v8_")) {
        const dlExisting = isDownloadedSnapshotFont(familyId);
        if (dlExisting && dlExisting.faces?.length && dlExisting.faces.some((fc) => fs.existsSync(fc.file_path))) {
            fam = dlExisting;
        } else {
            const dlRes = await downloadMirrorForFont(familyId, null, true);
            if (!dlRes || !dlRes.ok) {
                const err = new Error(dlRes?.error || "Could not download font from mirrors.");
                err.externalFallback = dlRes?.externalFallback || null;
                throw err;
            }
            return {
                ...(dlRes.activation || { ok: true }),
                v8Family: dlRes.family,
                vaultFamily: dlRes.vaultFamily,
                mirrorUsed: dlRes.mirrorUsed,
                activationMap: dlRes.activationMap,
                adobeCommonWritable: getActivationStatusMap().adobeCommonWritable,
                masterFavoritesCount: getActivationStatusMap().master.count,
            };
        }
    } else {
        const db = loadVaultDb();
        fam = db.families.find((f) => f.id === familyId);
    }
    if (!fam) throw new Error("Font family not found in Vault.");
    const res = await activateFontFaces(fam, facePostscripts);
    const activation = getActivationStatusMap();
    return {
        ...res,
        ...(v8UpdatedFamily ? { v8Family: v8UpdatedFamily } : {}),
        activationMap: activation.map,
        adobeCommonWritable: activation.adobeCommonWritable,
        masterFavoritesCount: activation.master.count,
    };
});

ipcMain.handle("adobe:deactivate", async (_ev, { familyId, facePostscripts, removeFiles }) => {
    let fam = null;
    if (String(familyId || "").startsWith("v8_")) {
        fam = isDownloadedSnapshotFont(familyId) || loadVaultDb().families.find((f) => f.id === familyId);
    } else {
        fam = loadVaultDb().families.find((f) => f.id === familyId);
    }
    if (!fam) throw new Error("Font family not found in Vault.");
    const res = await deactivateFontFaces(fam, facePostscripts, removeFiles !== false);
    const activation = getActivationStatusMap();
    return {
        ...res,
        activationMap: activation.map,
        adobeCommonWritable: activation.adobeCommonWritable,
        masterFavoritesCount: activation.master.count,
    };
});

// Foundry Profiles & Font Editorial Descriptions (Lazy + Cached)
ipcMain.handle("vault:get-foundry-profile", async (_ev, foundryName) => {
    return await getFoundryProfile(foundryName);
});

ipcMain.handle("vault:get-foundry-logo", async (_ev, foundryName) => {
    return await getFoundryLogoFast(foundryName);
});

ipcMain.handle("vault:get-font-bio", async (_ev, familyId) => {
    let fam = null;
    if (String(familyId || "").startsWith("v8_")) {
        const snap = loadSnapshotData(false);
        const cf = snap?.canonicalById?.get(String(familyId).replace(/^v8_/, ""));
        if (cf) {
            fam = {
                id: familyId,
                family: cf.family,
                foundry: cf.foundry,
                designer: cf.designer,
                foundryUrl: cf.foundryUrl || "",
                fontsInUseUrl: cf.fontsInUseUrl || "",
                behanceUrl: cf.behanceUrl || "",
                fontDescription: cf.fontDescription || "",
                fontDescriptionSource: cf.foundrySource || "",
                scripts: Array.isArray(cf.scripts) ? cf.scripts : [],
                supports_arabic: Array.isArray(cf.scripts) && cf.scripts.some((s) => /arab/i.test(s)),
                mirrors: Array.isArray(cf.mirrors) ? cf.mirrors : [],
            };
        }
    } else {
        fam = loadVaultDb().families.find((f) => f.id === familyId);
    }
    if (!fam) return { ok: false };
    return await getFontEditorialBio(fam);
});

ipcMain.handle("vault:backfill-foundries", async () => {
    return backfillFoundryMetadataInDb(2000);
});

// Khototi v8.0 Snapshot Sync & Multi-Mirror Engine
ipcMain.handle("v8:get-snapshot-state", async (_ev, opts) => {
    return getSnapshotBootPayload(opts || {});
});

ipcMain.handle("v8:get-discover-payload", async () => {
    return getDiscoverBootPayload();
});

ipcMain.handle("v8:get-catalog-index", async () => {
    return getSlimCatalogIndexJson(false);
});

ipcMain.handle("v8:get-font-details", async (_ev, familyId) => {
    return getFontDetails(familyId);
});

ipcMain.handle("v8:sync-snapshots", async () => {
    return await syncSnapshotsFromRemote();
});

ipcMain.handle("v8:download-mirror", async (_ev, { familyId, mirrorIndex = null, activateAfter = true }) => {
    const stub = stubInCrawl("v8:download-mirror");
    if (stub) return stub;
    return await downloadMirrorForFont(familyId, mirrorIndex, activateAfter !== false);
});

ipcMain.handle("v8:get-font-mirrors", async (_ev, familyId) => {
    return getFontMirrors(familyId);
});

ipcMain.handle("v8:get-cnn-weights", async () => {
    return getCnnWeightsJson();
});

ipcMain.handle("v8:match-font-embedding", async (_ev, payload) => {
    return await matchFontEmbedding(payload || {});
});

ipcMain.handle("v8:fetch-font-posters", async (_ev, payload) => {
    const cid = payload?.canonicalId || payload?.id || "";
    // Disabled temporarily while Railway poster-fetcher worker URLs are being cleaned up
    // const prebaked = getPrebakedPosters(cid);
    // if (prebaked && prebaked.urls.length > 0) { ... }
    const saved = posterImageCache.getCachedUrls(cid);
    if (saved && saved.urls.length > 0) {
        const clean = await posterImageCache.filterOutBehancePlaceholders(saved.urls, cid);
        if (clean.length > 0) {
            if (
                saved.source === "yandex_fallback" &&
                !isBingDisabled() &&
                Date.now() - (saved.updatedAt || 0) >= YANDEX_REVALIDATE_MS
            ) {
                tryUpgradeFromBing(payload || {})
                    .then(async (bingRes) => {
                        if (bingRes?.ok && Array.isArray(bingRes.urls) && bingRes.urls.length > 0) {
                            const bingClean = await posterImageCache.filterOutBehancePlaceholders(bingRes.urls, cid);
                            if (bingClean.length > 0) {
                                const { added } = posterImageCache.saveUrls(cid, bingClean, bingRes.source || "promo_color");
                                if (added.length > 0) {
                                    posterImageCache.warmImagesInBackground(added, 3);
                                }
                                return;
                            }
                        }
                        if (!isBingDisabled()) {
                            posterImageCache.touchUpdatedAt(cid);
                        }
                    })
                    .catch(() => {});
            }
            const resolved = posterImageCache.resolveCachedFileUrls(clean);
            posterImageCache.warmImagesInBackground(clean, 3);
            return { ok: true, urls: resolved, source: saved.source || "saved_local", cached: true };
        }
    }
    const live = await fetchVerifiedPostersForFont(payload || {});
    if (live?.ok && Array.isArray(live.urls) && live.urls.length > 0) {
        const clean = await posterImageCache.filterOutBehancePlaceholders(live.urls, cid);
        if (clean.length > 0) {
            posterImageCache.saveUrls(cid, clean, live.source || "promo_color");
            const resolved = posterImageCache.resolveCachedFileUrls(clean);
            posterImageCache.warmImagesInBackground(clean, 3);
            return { ...live, urls: resolved };
        }
        return { ...live, urls: [] };
    }
    return live;
});

ipcMain.handle("v8:get-similar-fonts", async (_ev, payload = {}) => {
    const { familyId, limit = 12, offset = 0, seed = 0 } = payload || {};
    return await getSimilarFonts({ familyId, limit, offset, seed });
});

ipcMain.handle("v8:get-foundries-directory", async (_ev, limit = 400) => {
    return getFoundriesDirectory(limit);
});

const WOFF2_KNOWN_TAGS = [
    "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm",
    "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern",
    "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC",
    "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar",
    "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty",
    "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat",
    "Gloc", "Feat", "Sill",
];

function readWoff2U128(buf, off, limit) {
    let acc = 0;
    for (let i = 0; i < 5; i++) {
        if (off >= limit) return null;
        const b = buf[off++];
        if (i === 0 && b === 0x80) return null;
        if (acc & 0xfe000000) return null;
        acc = (acc << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) return { val: acc >>> 0, off };
    }
    return null;
}

function isPlayableWoff2Header(localPath, fileSize) {
    if (fileSize < 48) return false;
    let fd = -1;
    try {
        fd = fs.openSync(localPath, "r");
        const len = Math.min(fileSize, 1024);
        const buf = Buffer.allocUnsafe(len);
        const read = fs.readSync(fd, buf, 0, len, 0);
        if (read < 48 || buf.toString("ascii", 0, 4) !== "wOF2") return false;
        const numTables = buf.readUInt16BE(12);
        if (numTables === 0 || numTables > 256) return false;
        let off = 48;
        let hasCmap = false, hasGlyf = false, hasCff = false;
        let glyfOrigLen = -1, glyfXformLen = -1;
        for (let i = 0; i < numTables; i++) {
            if (off >= read) return false;
            const flags = buf[off++];
            const tagIdx = flags & 0x3f;
            const xformVer = (flags >> 6) & 0x03;
            let tag = "";
            if (tagIdx === 63) {
                if (off + 4 > read) return false;
                tag = buf.toString("ascii", off, off + 4);
                off += 4;
            } else {
                tag = WOFF2_KNOWN_TAGS[tagIdx] || "";
            }
            const orig = readWoff2U128(buf, off, read);
            if (!orig) return false;
            off = orig.off;
            let xformLen = -1;
            const hasXform = (tag === "glyf" || tag === "loca") ? (xformVer !== 3) : (xformVer !== 0);
            if (hasXform) {
                const xf = readWoff2U128(buf, off, read);
                if (!xf) return false;
                off = xf.off;
                xformLen = xf.val;
            }
            if (tag === "cmap") hasCmap = true;
            else if (tag === "CFF " || tag === "CFF2") hasCff = true;
            else if (tag === "glyf") {
                hasGlyf = true;
                glyfOrigLen = orig.val;
                glyfXformLen = xformLen;
            }
        }
        if (!hasCmap) return false;
        if (hasGlyf && !hasCff && (glyfOrigLen <= 1 || glyfXformLen === 0)) return false;
        return true;
    } catch {
        return false;
    } finally {
        if (fd >= 0) {
            try { fs.closeSync(fd); } catch {}
        }
    }
}

ipcMain.handle("v8:stat-preview-files", async (_ev, urls) => {
    const { fileURLToPath } = require("url");
    const sizes = {};
    const list = Array.isArray(urls) ? urls.slice(0, 64) : [];
    for (const raw of list) {
        if (typeof raw !== "string" || !raw) continue;
        try {
            let localPath = "";
            if (/^file:\/\//i.test(raw)) localPath = fileURLToPath(raw);
            else if (/^[a-zA-Z]:\\/.test(raw) || raw.startsWith("/")) localPath = raw;
            if (!localPath) {
                sizes[raw] = -1;
                continue;
            }
            const sz = fs.statSync(localPath).size;
            if (/\.woff2$/i.test(localPath) && !isPlayableWoff2Header(localPath, sz)) {
                sizes[raw] = -2;
            } else {
                sizes[raw] = sz;
            }
        } catch {
            sizes[raw] = -1;
        }
    }
    return { ok: true, sizes };
});

ipcMain.handle("adobe:activate-batch", async (_ev, { familyIds = [], deactivateOthers = false }) => {
    const db = loadVaultDb();
    const targetSet = new Set((familyIds || []).map(String));
    const activationBefore = getActivationStatusMap();
    if (deactivateOthers) {
        for (const fam of db.families) {
            if (targetSet.has(fam.id)) continue;
            const anyActive = (fam.faces || []).some((fc) => activationBefore.map[fc.ps]);
            if (anyActive) {
                try {
                    await deactivateFontFaces(fam, null, true);
                } catch {}
            }
        }
    }
    let activatedCount = 0;
    for (const fam of db.families) {
        if (!targetSet.has(fam.id)) continue;
        try {
            await activateFontFaces(fam, null);
            activatedCount++;
        } catch {}
    }
    const activation = getActivationStatusMap();
    return {
        ok: true,
        activatedCount,
        activationMap: activation.map,
        adobeCommonWritable: activation.adobeCommonWritable,
        masterFavoritesCount: activation.master.count,
    };
});

ipcMain.handle("adobe:grant-common-access", async () => {
    return await grantAdobeCommonFontsAccess();
});

// Telegram IPC
const tgDisabledError = () => ({ ok: false, disabled: true, error: "Telegram disabled (FONT_VAULT_DISABLE_TELEGRAM=1)" });
ipcMain.handle("tg:get-status", async () =>
    isTelegramDisabled ? { connected: false, authorized: false, disabled: true, channels: [] } : telegramService.getStatus()
);

ipcMain.handle("tg:start-login", async (_ev, creds) => {
    if (isTelegramDisabled) return tgDisabledError();
    // Run startLogin asynchronously so auth-step events drive the UI modal
    telegramService.startLogin(creds).catch((err) => {
        emitToRenderer("auth-step", { step: "error", message: err.message || String(err) });
    });
    return { ok: true };
});

ipcMain.handle("tg:submit-code", async (_ev, code) => (isTelegramDisabled ? tgDisabledError() : telegramService.submitLoginCode(code)));
ipcMain.handle("tg:submit-password", async (_ev, password) => (isTelegramDisabled ? tgDisabledError() : telegramService.submitLoginPassword(password)));
ipcMain.handle("tg:logout", async () => (isTelegramDisabled ? tgDisabledError() : await telegramService.logout()));
ipcMain.handle("tg:list-channels", async () => (isTelegramDisabled ? { ok: true, channels: [], disabled: true } : await telegramService.listJoinedChannels()));
ipcMain.handle("tg:connect-channel", async (_ev, channelInput) => (isTelegramDisabled ? tgDisabledError() : await telegramService.connectChannel(channelInput)));
ipcMain.handle("tg:remove-channel", async (_ev, channelId) => (isTelegramDisabled ? tgDisabledError() : telegramService.removeChannel(channelId)));
ipcMain.handle("tg:sync-history", async (_ev, opts) => (isTelegramDisabled ? tgDisabledError() : await telegramService.syncHistory(opts || {})));
ipcMain.handle("tg:cancel-sync", async () => (isTelegramDisabled ? tgDisabledError() : telegramService.cancelSync()));
ipcMain.handle("tg:parse-proxy-link", async (_ev, raw) => parseProxyLink(raw));
ipcMain.handle("tg:save-proxy", async (_ev, proxyCfg) => (isTelegramDisabled ? tgDisabledError() : await telegramService.saveProxySettings(proxyCfg)));
ipcMain.handle("tg:fetch-solispirit", async () => {
    if (isTelegramDisabled) return tgDisabledError();
    const alive = await fetchSoliSpiritProxies();
    const fastest = alive[0];
    await telegramService.saveProxySettings(fastest);
    return { ok: true, fastest, proxies: alive.slice(0, 15) };
});

let portalWindow = null;
let portalBridge = null;

function renderPortalFallbackHtml(title, message, canRetryDirect) {
    const safeMsg = String(message || "").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const retryBtn = canRetryDirect
        ? `<button onclick="location.href='https://my.telegram.org/auth?to=apps'" style="padding:10px 16px;border-radius:8px;border:none;background:#3b82f6;color:#fff;font-weight:600;cursor:pointer;">Try Loading Again</button>`
        : "";
    return "data:text/html;charset=utf-8," + encodeURIComponent(`
        <!DOCTYPE html><html><body style="margin:0;background:#141417;color:#e5e7eb;font-family:Segoe UI,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;">
        <div style="max-width:460px;padding:28px;background:#1b1b20;border:1px solid #2e2e38;border-radius:14px;text-align:center;">
            <h2 style="margin:0 0 10px;font-size:18px;">${title}</h2>
            <p style="margin:0 0 18px;color:#9ca3af;font-size:13px;line-height:1.5;">${safeMsg}</p>
            ${retryBtn}
        </div></body></html>
    `);
}

ipcMain.handle("tg:open-api-portal", async (_ev, proxyCfg) => {
    if (isTelegramDisabled) return tgDisabledError();
    if (portalWindow && !portalWindow.isDestroyed()) {
        portalWindow.focus();
        return { ok: true };
    }

    if (portalBridge) {
        portalBridge.close();
        portalBridge = null;
    }

    const portalSession = session.fromPartition("persist:tg_portal");
    const cfg = proxyCfg || loadConfig().proxy || {};
    let usingSocksBridge = false;
    let lastProxyError = "";

    if (cfg.enabled && cfg.mode === "socks5" && cfg.host && cfg.port) {
        try {
            portalBridge = await createSocks5HttpBridge(cfg, (err) => {
                lastProxyError = err ? err.message : "SOCKS5 connection failed";
            });
            await portalSession.setProxy({
                proxyRules: `http=127.0.0.1:${portalBridge.port};https=127.0.0.1:${portalBridge.port}`,
            });
            usingSocksBridge = true;
        } catch (err) {
            lastProxyError = err.message;
            await portalSession.setProxy({ mode: "system" });
        }
    } else {
        await portalSession.setProxy({ mode: "system" });
    }

    portalWindow = new BrowserWindow({
        width: 840,
        height: 720,
        backgroundColor: "#141417",
        parent: mainWindow || undefined,
        title: "Telegram API Key Creator (my.telegram.org)",
        autoHideMenuBar: true,
        webPreferences: {
            session: portalSession,
            contextIsolation: true,
            nodeIntegration: false,
        },
    });

    const tryCaptureKeys = async () => {
        if (!portalWindow || portalWindow.isDestroyed()) return;
        const url = portalWindow.webContents.getURL() || "";
        if (!url.includes("my.telegram.org")) return;
        try {
            const extracted = await portalWindow.webContents.executeJavaScript(`
                (() => {
                    const inputs = Array.from(document.querySelectorAll("input, span, strong, code, td"));
                    let apiId = "";
                    let apiHash = "";
                    for (const el of inputs) {
                        const v = (el.value || el.innerText || "").trim();
                        if (!apiId && /^\\d{5,12}$/.test(v)) apiId = v;
                        if (!apiHash && /^[a-f0-9]{32}$/i.test(v)) apiHash = v;
                    }
                    return { apiId, apiHash, isAppsPage: location.pathname.includes("/apps") };
                })();
            `);
            if (extracted && extracted.apiId && extracted.apiHash) {
                emitToRenderer("api-keys-captured", {
                    apiId: extracted.apiId,
                    apiHash: extracted.apiHash,
                });
            }
        } catch {}
    };

    portalWindow.webContents.on("did-finish-load", tryCaptureKeys);
    portalWindow.webContents.on("did-navigate-in-page", tryCaptureKeys);
    portalWindow.webContents.on("did-fail-load", async (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return;
        // If SOCKS5 proxy failed to load my.telegram.org (some Telegram-only proxies block web), fallback to system/WARP!
        if (usingSocksBridge) {
            usingSocksBridge = false;
            await portalSession.setProxy({ mode: "system" });
            if (portalWindow && !portalWindow.isDestroyed()) {
                portalWindow.loadURL("https://my.telegram.org/auth?to=apps").catch(() => {});
            }
            return;
        }
        if (portalWindow && !portalWindow.isDestroyed()) {
            const proxyNote = lastProxyError
                ? `Proxy Error (${cfg.host}:${cfg.port}): ${lastProxyError}. Also failed direct fallback (${errorDescription}).`
                : `Error ${errorCode}: ${errorDescription}.`;
            portalWindow.loadURL(
                renderPortalFallbackHtml(
                    "Could not reach my.telegram.org",
                    `${proxyNote} Turn on Cloudflare WARP (in your system tray) or use a valid general SOCKS5 proxy, then click Try Loading Again.`,
                    true
                )
            );
        }
    });

    portalWindow.on("closed", () => {
        portalWindow = null;
        if (portalBridge) {
            portalBridge.close();
            portalBridge = null;
        }
    });

    // Show immediate dark loading state, then navigate without blocking IPC
    portalWindow.loadURL(
        renderPortalFallbackHtml(
            "Connecting to my.telegram.org…",
            usingSocksBridge
                ? `Routing via SOCKS5 proxy ${cfg.host}:${cfg.port}…`
                : "Connecting via system network / Cloudflare WARP…",
            false
        )
    );
    setTimeout(() => {
        if (portalWindow && !portalWindow.isDestroyed()) {
            portalWindow.loadURL("https://my.telegram.org/auth?to=apps").catch(() => {});
        }
    }, 150);

    return { ok: true };
});

ipcMain.handle("app:open-external", async (_ev, url) => {
    if (isCrawlMode) {
        global.__qaCrawlEvents.externalUrls.push({ url: String(url || ""), at: Date.now() });
        return { ok: true, stubbedInCrawl: true };
    }
    if (url && /^https?:\/\//i.test(url)) await shell.openExternal(url);
    return { ok: true };
});

ipcMain.handle("app:reveal-path", async (_ev, targetPath) => {
    if (isCrawlMode) {
        global.__qaCrawlEvents.shellOpens.push({ channel: "app:reveal-path", path: String(targetPath || ""), at: Date.now() });
        return { ok: true, stubbedInCrawl: true };
    }
    if (targetPath && fs.existsSync(targetPath)) {
        shell.showItemInFolder(targetPath);
    }
    return { ok: true };
});

ipcMain.handle("app:check-updates", async () => {
    const res = await checkForUpdates();
    if (res && res.ok) emitToRenderer("update-status", res);
    return res;
});

ipcMain.handle("app:install-update", async (_ev, opts) => {
    const stub = stubInCrawl("app:install-update");
    if (stub) return stub;
    return await downloadAndInstallUpdate(opts || {}, (prog) => {
        emitToRenderer("update-download-progress", prog);
    });
});

// -----------------------------------------------------------------
// KHOTOTI v9 IPCs (Pairings, Collections, Client ZIP Export, Type Lab)
// -----------------------------------------------------------------
ipcMain.handle("v9:get-pairings", async (_ev, payload = {}) => {
    return await getHarmonicPairings(payload.familyId, {
        mode: payload.mode || "bilingual",
        topK: payload.topK || 12,
    });
});

ipcMain.handle("v9:generate-pairing-combo", async (_ev, payload = {}) => {
    return await generatePlaygroundCombo(payload || {});
});

ipcMain.handle("v9:list-collections", async () => {
    return collectionsService.listCollections();
});

ipcMain.handle("v9:create-collection", async (_ev, payload = {}) => {
    if (payload && (payload.palette !== undefined || payload.typeScale !== undefined)) {
        return collectionsService.createCollection({
            name: payload.name,
            description: payload.description || "",
            palette: payload.palette,
            typeScale: payload.typeScale,
        });
    }
    return collectionsService.createCollection(payload.name, payload.description || "");
});

ipcMain.handle("v9:rename-collection", async (_ev, payload = {}) => {
    if (payload && (payload.palette !== undefined || payload.typeScale !== undefined)) {
        return collectionsService.updateCollection(payload.id, {
            name: payload.name,
            description: payload.description,
            palette: payload.palette,
            typeScale: payload.typeScale,
        });
    }
    return collectionsService.renameCollection(payload.id, payload.name, payload.description);
});

ipcMain.handle("v9:update-collection", async (_ev, payload = {}) => {
    return collectionsService.updateCollection(payload.id, {
        name: payload.name,
        description: payload.description,
        palette: payload.palette,
        typeScale: payload.typeScale,
    });
});

ipcMain.handle("v9:delete-collection", async (_ev, payload = {}) => {
    return collectionsService.deleteCollection(payload.id);
});

ipcMain.handle("v9:set-collection-member", async (_ev, payload = {}) => {
    return collectionsService.setCollectionMember(payload.id, payload.familyId, payload.add !== false, payload.role);
});

ipcMain.handle("v9:activate-collection", async (_ev, payload = {}) => {
    const stub = stubInCrawl("v9:activate-collection");
    if (stub) return stub;
    const res = await collectionsService.activateCollection(payload.id, {
        downloadMissing: Boolean(payload.downloadMissing),
        deactivateOthers: Boolean(payload.deactivateOthers),
    });
    if (res?.map) emitToRenderer("adobe-activation-changed", res.map);
    return res;
});

ipcMain.handle("v9:deactivate-collection", async (_ev, payload = {}) => {
    const stub = stubInCrawl("v9:deactivate-collection");
    if (stub) return stub;
    const res = await collectionsService.deactivateCollection(payload.id);
    if (res?.map) emitToRenderer("adobe-activation-changed", res.map);
    return res;
});

ipcMain.handle("v9:export-collection-zip", async (_ev, payload = {}) => {
    const { id, destPath: overrideDestPath } = payload || {};
    const exportCheck = collectionsService.canExportCollection(id);
    if (!exportCheck || !exportCheck.ok || Number(exportCheck.exportableCount || 0) === 0) {
        return {
            ok: false,
            error: exportCheck?.error || "No local or downloadable font files found in this project.",
        };
    }
    let destPath = overrideDestPath || "";
    if (!destPath) {
        const listed = collectionsService.listCollections();
        const col = (listed?.collections || []).find((c) => c.id === id);
        const safeName = String(col?.name || "khototi-collection")
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, "") || "khototi-collection";
        const picked = await dialog.showSaveDialog(mainWindow, {
            title: "Export Client Font Package",
            defaultPath: `${safeName}-fonts-package.zip`,
            filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
        });
        if (picked.canceled || !picked.filePath) {
            return { ok: true, canceled: true };
        }
        destPath = picked.filePath;
    }
    return await collectionsService.exportCollectionPackage(id, destPath);
});

ipcMain.handle("v9:inspect-font-lab", async (_ev, familyId) => {
    return await inspectFontLab(familyId);
});
