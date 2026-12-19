const path = require("path");
const fs = require("fs");
const { app, BrowserWindow, ipcMain, dialog, shell, session, Tray, Menu, nativeImage } = require("electron");
const paths = require("./paths");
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
const { getFoundryProfile, getFontEditorialBio } = require("./foundryService");
const { fetchVerifiedPostersForFont } = require("./posterEnricher");
const {
    loadExpDb,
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
} = require("./expExternalSources");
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
const { checkForUpdates, downloadAndInstallUpdate } = require("./updaterService");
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
    if (isSmokeTest) return;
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

const isSmokeTest = process.env.FONT_VAULT_SMOKE_TEST === "1" || process.env.FONT_VAULT_ADOBE_AUDIT === "1";
const launchInBackgroundFlag = process.argv.includes("--background") || process.argv.includes("--tray");

if (!isSmokeTest) {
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
    if (tray || isSmokeTest) return;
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
        !isSmokeTest &&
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
        title: "Arabic Font Vault v7.0.2 — Adobe Fonts & MyFonts Specimen Browser",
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
            if (firstPaintSignaled || isSmokeTest) {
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
        if (isQuitting || isSmokeTest) return;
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
                    const outDir = "C:\\Users\\othman\\.gemini\\antigravity\\brain\\eca4f74b-d5f8-4662-bb30-6c925b091b6c\\scratch";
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

    if (process.env.FONT_VAULT_SMOKE_TEST === "1") {
        mainWindow.webContents.on("console-message", (_ev, level, message, line) => {
            if (level >= 2 || /v8|ERR|error/i.test(message)) {
                console.log(`[RENDERER:${level}@${line}] ${message}`);
            }
        });
        mainWindow.webContents.on("did-finish-load", () => {
            setTimeout(async () => {
                try {
                    const checks = await mainWindow.webContents.executeJavaScript(`
                        (async () => {
                            // Wait up to 8s for 70k Phase 1 snapshot hydration to finish
                            const waitStart = Date.now();
                            while (Date.now() - waitStart < 8000) {
                                if (window.__v8Err || (document.querySelectorAll(".discover-font-card").length > 0 && Number(document.getElementById("count-all")?.textContent || "0") > 1000)) break;
                                await new Promise((r) => setTimeout(r, 150));
                            }
                            const v8Err = window.__v8Err || null;

                            const domTitle = document.title;
                            const versionBadge = document.querySelector(".version-badge")?.textContent;
                            const hasBridge = typeof window.fontVault.getState === "function";
                            const v8HasBridge = typeof window.fontVault.v8GetSnapshotState === "function" && typeof window.fontVault.v8DownloadMirror === "function";
                            const defaultTabIsDiscover = document.getElementById("btn-tab-discover")?.classList.contains("active") && !document.getElementById("view-discover")?.classList.contains("hidden") && document.getElementById("view-library")?.classList.contains("hidden");
                            const discoverPacksCount = document.querySelectorAll(".pack-card").length;
                            const discoverShelvesCount = document.querySelectorAll("#discover-shelves-container .discover-section").length;
                            const discoverCardsCount = document.querySelectorAll(".discover-font-card").length;
                            const discoverThumbImgs = document.querySelectorAll(".discover-font-card .dfc-thumb").length;
                            const discoverMultiCarouselBtns = document.querySelectorAll(".discover-font-card .carousel-btn").length;
                            const firstDfc = document.querySelector(".discover-font-card");
                            const firstDfcStage = firstDfc?.querySelector(".dfc-stage");
                            const discoverCardRect = firstDfc && firstDfcStage ? { w: Math.round(firstDfc.getBoundingClientRect().width), stageH: Math.round(firstDfcStage.getBoundingClientRect().height) } : null;
                            document.querySelector('#discover-script-pills .seg-pill[data-dscript="arabic"]')?.click();
                            const discoverArabicShelvesCount = document.querySelectorAll("#discover-shelves-container .discover-section").length;
                            document.querySelector('#discover-script-pills .seg-pill[data-dscript="ALL"]')?.click();
                            // Test clicking first Curated Pack opens full matched fonts in Library
                            document.querySelector(".pack-card")?.click();
                            await new Promise((r) => setTimeout(r, 80));
                            const packVisibleLbl = document.getElementById("visible-count-label")?.textContent || "";
                            const packMatchCount = Number((packVisibleLbl).match(/[0-9]+/)?.[0] || "0");
                            const packActiveChip = document.getElementById("active-filter-chips")?.textContent || "";
                            document.getElementById("btn-sidebar-reset")?.click();

                            // Switch to Library Tab for full Library & Facet tests
                            document.getElementById("btn-tab-library").click();
                            await new Promise((r) => setTimeout(r, 120));

                            const countText = document.getElementById("adobe-active-count")?.textContent;
                            const devToolbarHidden = getComputedStyle(document.getElementById("dev-toolbar")).display === "none";
                            const carouselBtns = document.querySelectorAll(".carousel-btn").length;
                            const carouselDots = document.querySelectorAll(".carousel-dot").length;
                            const initialRenderedCards = document.querySelectorAll(".font-card").length;

                            // Switch to MyFonts List View and check sequential horizontal filmstrip + Black weight matching
                            document.getElementById("btn-view-tester").click();
                            const filmstrips = document.querySelectorAll(".list-filmstrip").length;
                            const filmstripImgs = document.querySelectorAll(".filmstrip-thumb").length;
                            const blackPill = document.querySelector('.weight-pill[data-w="900"]');
                            blackPill.click();
                            const styleBadgeCount = document.querySelectorAll(".tester-face-badge").length;
                            blackPill.click();

                            // Open & close General Settings Modal (including moved Vault Root & Thumb Size controls)
                            document.getElementById("btn-open-settings").click();
                            const settingsVisible = !document.getElementById("settings-modal-backdrop").classList.contains("hidden");
                            const rootFolderControlVisible = getComputedStyle(document.getElementById("btn-root-appdata")).display !== "none";
                            const thumbSizeVisible = getComputedStyle(document.getElementById("dev-thumb-size-slider")).display !== "none";
                            document.getElementById("btn-close-settings").click();

                            // Switch to Developer Mode and check visibility, then restore User Mode
                            document.getElementById("btn-mode-dev").click();
                            const devToolbarVisible = getComputedStyle(document.getElementById("dev-toolbar")).display !== "none";
                            const batchWebVisible = getComputedStyle(document.getElementById("btn-batch-web-thumbs")).display !== "none";
                            const devRootBarRemoved = !document.getElementById("dev-root-bar");
                            const thumbRemoveBtnsDev = document.querySelectorAll(".thumb-remove-btn").length;
                            const installedScopeLabel = document.querySelector('.nav-filter[data-scope="system"] span')?.textContent;
                            const sidebarWidth = Math.round(document.getElementById("sidebar").getBoundingClientRect().width);
                            const accordions = Array.from(document.querySelectorAll(".mf-accordion"));
                            const accordionsOpen = accordions.filter(d => d.open).length;
                            const accordionsTotal = accordions.length;
                            const specimenCardsCount = document.querySelectorAll(".specimen-style-card").length;

                            // Test specimen card filter & Reset link + explicit Light & Dark sidebar surfaces
                            const kuficCard = document.querySelector('.specimen-style-card[data-style="kufic"]');
                            const naskhCard = document.querySelector('.specimen-style-card[data-style="naskh"]');
                            const unselectedCardBg = getComputedStyle(kuficCard).backgroundColor;
                            const unselectedCardColor = getComputedStyle(kuficCard.querySelector(".sc-ar")).color;
                            const unselectedSubColor = getComputedStyle(kuficCard.querySelector(".sc-en")).color;
                            const accHeaderColor = getComputedStyle(document.querySelector(".mf-acc-title")).color;
                            kuficCard.click();
                            const specimenCardHeight = Math.round(kuficCard.getBoundingClientRect().height);
                            const arLabelFontSize = getComputedStyle(kuficCard.querySelector(".sc-ar")).fontSize;
                            const enLabelFontSize = getComputedStyle(kuficCard.querySelector(".sc-en")).fontSize;
                            const kuficActiveBorderColor = getComputedStyle(kuficCard).borderColor;
                            const kuficActiveBg = getComputedStyle(kuficCard).backgroundColor;
                            const kuficActiveColor = getComputedStyle(kuficCard).color;
                            const bootThemeAttr = document.documentElement.getAttribute("data-theme");
                            // Check dedicated Icon Fonts category vs normal filtration in Grid View
                            document.getElementById("btn-view-grid").click();
                            const iconScopeBtn = document.querySelector('.nav-filter[data-scope="icons"]');
                            const iconCountBadge = Number(document.getElementById("count-icons")?.textContent || "0");
                            const allCountBeforeIcons = Number(document.getElementById("count-all")?.textContent || "0");
                            iconScopeBtn.click();
                            const iconScopeVisibleCards = document.querySelectorAll(".font-card").length;
                            const iconFirstSampleText = document.querySelector(".font-card .card-specimen-sample")?.textContent || "";
                            const iconResetVisible = !document.getElementById("btn-sidebar-reset").classList.contains("hidden");
                            document.getElementById("btn-sidebar-reset").click();
                            const allScopeAfterReset = Number(document.getElementById("count-all")?.textContent || "0");
                            document.getElementById("btn-view-tester").click();

                            // Verify ALL Arabic style cards render monochrome connected calligraphy (zero colored / broken glyphs)
                            const styleCardAudit = await Promise.all(
                                Array.from(document.querySelectorAll(".specimen-style-card[data-style]")).map(async (cardEl) => {
                                    const arEl = cardEl.querySelector(".sc-ar");
                                    if (!arEl) return null;
                                    const word = arEl.textContent.trim();
                                    const cs = getComputedStyle(arEl);
                                    const cv = document.createElement("canvas");
                                    cv.width = 220;
                                    cv.height = 68;
                                    const c2 = cv.getContext("2d");
                                    c2.fillStyle = "#000000";
                                    c2.direction = "rtl";
                                    c2.textAlign = "center";
                                    c2.textBaseline = "middle";
                                    c2.font = cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
                                    const connW = c2.measureText(word).width;
                                    const isoW = c2.measureText(Array.from(word).join(" ")).width;
                                    c2.fillText(word, 110, 34);
                                    const px = c2.getImageData(0, 0, 220, 68).data;
                                    let ink = 0, colored = 0, minY = 68, maxY = -1;
                                    for (let y = 0; y < 68; y++) {
                                        for (let x = 0; x < 220; x++) {
                                            const i = (y * 220 + x) * 4;
                                            if (px[i + 3] < 28) continue;
                                            ink++;
                                            if (Math.max(Math.abs(px[i] - px[i + 1]), Math.abs(px[i + 1] - px[i + 2]), Math.abs(px[i] - px[i + 2])) > 16) colored++;
                                            if (y < minY) minY = y;
                                            if (y > maxY) maxY = y;
                                        }
                                    }
                                    return {
                                        style: cardEl.dataset.style,
                                        word,
                                        color: cs.color,
                                        fontSize: cs.fontSize,
                                        appliedFont: arEl.style.fontFamily || cs.fontFamily,
                                        connectedRatio: Number((connW / Math.max(1, isoW)).toFixed(2)),
                                        boxH: maxY - minY + 1,
                                        ink,
                                        coloredPixels: colored,
                                    };
                                })
                            );
                            const arabicCardsReport = styleCardAudit.filter(Boolean);
                            const brokenOrColoredCards = arabicCardsReport.filter(
                                (r) => r.coloredPixels > 0 || r.connectedRatio > 0.88 || r.boxH < 10 || r.ink < 50
                            );
                            const resetVisible = !document.getElementById("btn-sidebar-reset").classList.contains("hidden");
                            document.getElementById("btn-sidebar-reset").click();
                            const allCountBeforeHide = Number(document.getElementById("count-all")?.textContent || "0");
                            document.getElementById("btn-open-settings").click();
                            const hideChk = document.getElementById("set-hide-sys-defaults");
                            hideChk.click();
                            document.getElementById("btn-settings-save").click();
                            await new Promise((r) => setTimeout(r, 80));
                            const allCountAfterHide = Number(document.getElementById("count-all")?.textContent || "0");
                            document.getElementById("btn-open-settings").click();
                            hideChk.click();
                            document.getElementById("btn-settings-save").click();

                            // Verify Part 1 + Part 2 + Part 3 + Sources UI
                            const defaultTesterText = document.getElementById("tester-text")?.value || "";
                            const presetCount = document.querySelectorAll("#sample-preset-select option").length;
                            document.getElementById("btn-mode-user").click();
                            const devToolbarHiddenInUser = getComputedStyle(document.getElementById("dev-toolbar")).display === "none";
                            const hasRefreshIpc = typeof window.fontVault.refreshWatchedFolders === "function";
                            document.getElementById("btn-view-grid").click();
                            const firstCard = document.querySelector(".font-card");
                            if (firstCard) firstCard.click();
                            await new Promise((r) => setTimeout(r, 450));
                            const drawerOpen = !document.getElementById("detail-drawer").classList.contains("hidden");
                            const drawerDevHiddenInUser = getComputedStyle(document.getElementById("drawer-dev-meta")).display === "none";
                            const drawerDeleteHiddenInUser = getComputedStyle(document.getElementById("btn-drawer-delete")).display === "none";
                            const drawerHasCustomInput = Boolean(document.getElementById("drawer-tester-text"));
                            const unicodeSvgCount = document.querySelectorAll("#drawer-glyphs-unicode .glyph-svg-cell svg path").length;
                            const featureSvgCount = document.querySelectorAll("#drawer-glyphs-features .glyph-svg-cell svg path").length;
                            const inspectorVisible = !document.getElementById("glyph-inspector-card").classList.contains("hidden");
                            const inspectorHasSvg = Boolean(document.querySelector("#gi-svg-wrap svg path"));
                            document.getElementById("btn-mode-dev").click();
                            const devToolbarVisibleInDev = getComputedStyle(document.getElementById("dev-toolbar")).display !== "none";
                            const drawerDevVisibleInDev = getComputedStyle(document.getElementById("drawer-dev-meta")).display !== "none";
                            const drawerOverrideHasNameInput = Boolean(document.getElementById("dev-edit-name")?.value);
                            const drawerDeleteVisibleInDev = getComputedStyle(document.getElementById("btn-drawer-delete")).display !== "none";
                            document.getElementById("btn-close-drawer").click();
                            const sourcesFoldersListExists = Boolean(document.getElementById("sources-folders-list"));
                            const dropOverlayExists = Boolean(document.getElementById("drop-overlay"));
                            const singleFontModalExists = Boolean(document.getElementById("single-font-modal-backdrop"));
                            const hasSingleFontBridge = typeof window.fontVault.commitSingleFont === "function" && typeof window.fontVault.getPathForFile === "function";
                            const sourcesBtnExists = Boolean(document.getElementById("btn-open-sources"));
                            const sourcesModalExists = Boolean(document.getElementById("sources-modal-backdrop"));
                            const langToggleExists = Boolean(document.getElementById("btn-lang-toggle"));
                            const cardContextMenuExists = Boolean(document.getElementById("card-context-menu"));
                            const compareModalExists = Boolean(document.getElementById("compare-modal-backdrop"));
                            const welcomeCardsCount = document.querySelectorAll(".welcome-step-card").length;
                            const drawerMoreBtnExists = Boolean(document.getElementById("btn-drawer-more"));
                            const languagesAccExists = Boolean(document.getElementById("acc-languages"));
                            const foundryDbBtnRemoved = !document.getElementById("btn-exp-sync-foundry-db");
                            const hasDedupPhotosBridge = typeof window.fontVault.deduplicatePhotos === "function";
                            const hasCancelWebFetch = typeof window.fontVault.cancelWebFetch === "function";
                            const hasCustomThumbBridge = typeof window.fontVault.addCustomThumbnail === "function" && typeof window.fontVault.setPrimaryThumbnail === "function";
                            const hasCollectionsBridge = typeof window.fontVault.createCollection === "function" && typeof window.fontVault.exportFontsZip === "function";
                            const hasRenderSvgBridge = typeof window.fontVault.renderSpecimenSvg === "function";
                            const drawerAddThumbBtnExists = Boolean(document.getElementById("btn-drawer-add-thumb"));
                            const otFeaturesElExists = Boolean(document.getElementById("drawer-ot-features"));
                            const collectionsAccExists = Boolean(document.getElementById("acc-collections"));
                            const webPickerModalExists = Boolean(document.getElementById("web-picker-modal-backdrop"));
                            const foundriesAccExists = Boolean(document.getElementById("acc-foundries"));
                            const foundryBannerExists = Boolean(document.getElementById("foundry-page-banner"));
                            const drawerFoundryBtnExists = Boolean(document.getElementById("drawer-foundry-btn"));
                            const removePhraseBtnExists = Boolean(document.getElementById("btn-remove-phrase"));
                            const drawerRemovePhraseBtnExists = Boolean(document.getElementById("btn-drawer-remove-phrase"));
                            const removeBtnHiddenOnDefault = document.getElementById("btn-remove-phrase")?.classList.contains("hidden");
                            const websiteLinksRemoved = !document.getElementById("chk-exp-fondfont") && !document.getElementById("chk-exp-fontshub") && !document.getElementById("btn-exp-dl-fondfont");
                            document.getElementById("btn-scope-web-catalog")?.click();
                            const webCatalogBtnActive = document.getElementById("btn-scope-web-catalog")?.classList.contains("active");
                            const webCatalogText = document.getElementById("visible-count-label")?.textContent || "";
                            document.getElementById("btn-sidebar-reset")?.click();

                            const startedLight = document.body.classList.contains("light-theme");
                            if (!startedLight) document.getElementById("btn-surface-toggle").click();
                            const capVar = document.getElementById("cap-variable");
                            const capAcc = document.getElementById("acc-capabilities");
                            if (capAcc) capAcc.open = true;
                            const uncheckedCbBg = capVar ? getComputedStyle(capVar).backgroundColor : null;
                            if (capVar) capVar.click();
                            await new Promise((r) => setTimeout(r, 150));
                            const checkedCbBg = capVar ? getComputedStyle(capVar).backgroundColor : null;
                            const varCard = document.querySelector(".font-card");
                            let varAxesVisible = false;
                            let varSliderCount = 0;
                            if (varCard) {
                                varCard.click();
                                await new Promise((r) => setTimeout(r, 650));
                                const axesPanel = document.getElementById("drawer-variable-axes");
                                varAxesVisible = axesPanel ? !axesPanel.classList.contains("hidden") : false;
                                varSliderCount = document.querySelectorAll("#var-axes-list .var-axis-slider").length;
                                document.getElementById("btn-close-drawer").click();
                            }
                            if (capVar && capVar.checked) capVar.click();
                            if (capAcc) capAcc.open = false;
                            const lightSidebarBg = getComputedStyle(document.getElementById("sidebar")).backgroundColor;
                            document.getElementById("btn-surface-toggle").click();
                            const darkSidebarBg = getComputedStyle(document.getElementById("sidebar")).backgroundColor;
                            if (startedLight) document.getElementById("btn-surface-toggle").click();
                            document.getElementById("btn-mode-user").click();
                            document.getElementById("btn-view-grid").click();

                            const firstImg = document.querySelector(".card-poster-img");
                            const firstImgSrc = firstImg ? firstImg.getAttribute("src") : null;
                            const firstImgLoaded = firstImg ? (firstImg.complete && firstImg.naturalWidth > 0) : false;
                            const loadedImgs = Array.from(document.querySelectorAll(".card-poster-img")).slice(0, 12).filter(i => i.complete && i.naturalWidth > 0).length;
                            const hasAnyGeneratedImgInDom = Array.from(document.querySelectorAll("img")).some(i => (i.getAttribute("src") || "").includes("generated_thumbnails"));
                            const liveSpecimenCardsCount = document.querySelectorAll(".card-generated-specimen").length;

                            return {
                                domTitle,
                                versionBadge,
                                hasBridge,
                                countText,
                                devToolbarHidden,
                                initialRenderedCards,
                                firstImgSrc,
                                firstImgLoaded,
                                loadedImgsInFirst12: loadedImgs,
                                hasAnyGeneratedImgInDom,
                                liveSpecimenCardsCount,
                                carouselBtns,
                                carouselDots,
                                filmstrips,
                                filmstripImgs,
                                styleBadgeCount,
                                settingsVisible,
                                devToolbarVisible,
                                batchWebVisible,
                                rootFolderControlVisible,
                                thumbSizeVisible,
                                devRootBarRemoved,
                                thumbRemoveBtnsDev,
                                installedScopeLabel,
                                iconScopeButtonExists: Boolean(iconScopeBtn),
                                iconCountBadge,
                                iconScopeVisibleCards,
                                iconFirstSampleText,
                                iconResetVisible,
                                allCountBeforeIcons,
                                allScopeAfterReset,
                                sidebarWidth,
                                accordionsOpen,
                                accordionsTotal,
                                specimenCardsCount,
                                specimenCardHeight,
                                arLabelFontSize,
                                enLabelFontSize,
                                kuficActiveBorderColor,
                                kuficActiveBg,
                                kuficActiveColor,
                                unselectedCardBg,
                                unselectedCardColor,
                                unselectedSubColor,
                                accHeaderColor,
                                bootThemeAttr,
                                resetVisible,
                                arabicCardsCount: arabicCardsReport.length,
                                brokenOrColoredCards,
                                arabicCardsReport,
                                lightSidebarBg,
                                darkSidebarBg,
                                allCountBeforeHide,
                                allCountAfterHide,
                                defaultTesterText,
                                presetCount,
                                drawerOpen,
                                drawerDevHiddenInUser,
                                drawerDeleteHiddenInUser,
                                drawerHasCustomInput,
                                unicodeSvgCount,
                                featureSvgCount,
                                inspectorVisible,
                                inspectorHasSvg,
                                drawerDevVisibleInDev,
                                drawerOverrideHasNameInput,
                                drawerDeleteVisibleInDev,
                                devToolbarHiddenInUser,
                                devToolbarVisibleInDev,
                                hasRefreshIpc,
                                sourcesFoldersListExists,
                                dropOverlayExists,
                                singleFontModalExists,
                                hasSingleFontBridge,
                                sourcesBtnExists,
                                sourcesModalExists,
                                langToggleExists,
                                cardContextMenuExists,
                                compareModalExists,
                                welcomeCardsCount,
                                drawerMoreBtnExists,
                                languagesAccExists,
                                foundryDbBtnRemoved,
                                hasDedupPhotosBridge,
                                hasCancelWebFetch,
                                hasCustomThumbBridge,
                                hasCollectionsBridge,
                                hasRenderSvgBridge,
                                drawerAddThumbBtnExists,
                                otFeaturesElExists,
                                collectionsAccExists,
                                webPickerModalExists,
                                foundriesAccExists,
                                foundryBannerExists,
                                drawerFoundryBtnExists,
                                removePhraseBtnExists,
                                drawerRemovePhraseBtnExists,
                                removeBtnHiddenOnDefault,
                                websiteLinksRemoved,
                                webCatalogBtnActive,
                                webCatalogText,
                                uncheckedCbBg,
                                checkedCbBg,
                                varAxesVisible,
                                varSliderCount,
                                // Khototi v8.0 Phase 2 & 3 Checks
                                v8Err,
                                v8HasBridge,
                                defaultTabIsDiscover,
                                discoverPacksCount,
                                discoverShelvesCount,
                                discoverCardsCount,
                                discoverThumbImgs,
                                discoverMultiCarouselBtns,
                                discoverCardRect,
                                packMatchCount,
                                packVisibleLbl,
                                packActiveChip,
                                discoverArabicShelvesCount,
                                v8AllCount: Number(document.getElementById("count-all")?.textContent || "0"),
                                v8QuickTagsCount: document.querySelectorAll(".quick-tag-pill").length,
                                v8MirrorCheck: await (async () => {
                                    const t0 = performance.now();
                                    document.querySelector('#family-size-pills [data-fsize="1-3"]')?.click();
                                    const filterMs = Math.round(performance.now() - t0);
                                    const filteredLbl = document.getElementById("visible-count-label")?.textContent || "";
                                    document.getElementById("btn-sidebar-reset")?.click();
                                    document.querySelector(".font-card")?.click();
                                    await new Promise((r) => setTimeout(r, 150));
                                    const mirrorsBtnVisible = !document.getElementById("btn-drawer-mirrors")?.classList.contains("hidden");
                                    const mirrorsBtnText = document.getElementById("btn-drawer-mirrors")?.textContent || "";
                                    document.getElementById("btn-close-drawer")?.click();
                                    document.getElementById("btn-tab-identifier")?.click();
                                    const identifierVisible = !document.getElementById("view-identifier")?.classList.contains("hidden");
                                    const v8IdentTest = await (async () => {
                                        if (typeof window.__identTestIdentifyDataUrl !== "function") return null;
                                        const renderFontImg = async (woffUrl, text, isRtl) => {
                                            const alias = "SmokeTest_" + Math.random().toString(36).slice(2, 8);
                                            const ff = new FontFace(alias, 'url("' + woffUrl + '")');
                                            await ff.load();
                                            document.fonts.add(ff);
                                            const cv = document.createElement("canvas");
                                            cv.width = 480; cv.height = 120;
                                            const ctx = cv.getContext("2d");
                                            ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 480, 120);
                                            ctx.fillStyle = "#000000";
                                            ctx.font = '52px "' + alias + '", sans-serif';
                                            ctx.textBaseline = "middle"; ctx.textAlign = "center";
                                            ctx.direction = isRtl ? "rtl" : "ltr";
                                            ctx.fillText(text, 240, 60);
                                            document.fonts.delete(ff);
                                            return cv.toDataURL("image/png");
                                        };
                                        const detAlex = await window.fontVault.v8GetFontDetails("alexandria");
                                        const arImg = await renderFontImg(detAlex.family.previewWoff2Url, "تصميم مطبعي عربي حديث", true);
                                        const arRes = await window.__identTestIdentifyDataUrl(arImg, "AR");
                                        const detMont = await window.fontVault.v8GetFontDetails("montserrat");
                                        const enImg = await renderFontImg(detMont.family.previewWoff2Url, "BRAND STUDIO 1984", false);
                                        const enRes = await window.__identTestIdentifyDataUrl(enImg, "EN");
                                        // Test actual FileReader decoding on an image File object
                                        const pngBlob = await new Promise((resolve) => {
                                            const cv = document.createElement("canvas");
                                            cv.width = 120; cv.height = 40;
                                            const c2 = cv.getContext("2d");
                                            c2.fillStyle = "#fff"; c2.fillRect(0, 0, 120, 40);
                                            c2.fillStyle = "#000"; c2.fillRect(10, 10, 100, 20);
                                            cv.toBlob(resolve, "image/png");
                                        });
                                        const fakeFile = new File([pngBlob], "sample_crop.png", { type: "image/png" });
                                        const fileDecodeOk = await new Promise((resolve) => {
                                            const rd = new FileReader();
                                            rd.onload = () => {
                                                const im = new Image();
                                                im.onload = () => resolve(im.width > 10 && im.height > 10);
                                                im.onerror = () => resolve(false);
                                                im.src = rd.result;
                                            };
                                            rd.onerror = () => resolve(false);
                                            rd.readAsDataURL(fakeFile);
                                        });
                                        return {
                                            hasCnnBridge: typeof window.fontVault.v8GetCnnWeights === "function" && typeof window.fontVault.v8MatchFontEmbedding === "function",
                                            weightManifestFixedCount: (detMont.family.faces || []).filter((x) => Boolean(x.file_path)).length,
                                            fileDecodeOk,
                                            arQuery: arRes,
                                            enQuery: enRes,
                                        };
                                    })();
                                    document.getElementById("btn-tab-discover")?.click();
                                    return { filterMs, filteredLbl, mirrorsBtnVisible, mirrorsBtnText, identifierVisible, v8IdentTest };
                                })(),
                            };
                        })();
                    `);
                    console.log("SMOKE_OK", JSON.stringify(checks));
                } catch (e) {
                    console.error("SMOKE_ERR", e);
                    process.exitCode = 1;
                } finally {
                    app.quit();
                }
            }, 3500);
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
        emitToRenderer("adobe-activation-changed", statusObj);
    });

    // Auto-connect saved Telegram session & scan installed Arabic system fonts if not scanned yet
    setTimeout(() => {
        telegramService.initFromSavedSession().catch(() => {});
        if (!isSmokeTest) {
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
                if (!db.photosDeduplicatedAt) {
                    setTimeout(() => {
                        try {
                            const photoRes = deduplicateLibraryPhotos();
                            if (photoRes && photoRes.removedCount > 0) {
                                emitToRenderer("vault-updated-batch", { photoDedup: photoRes });
                            }
                        } catch {}
                    }, 1800);
                }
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
        if (isSmokeTest) return;
        const stepFoundries = () => {
            try {
                const r = backfillFoundryMetadataInDb(350);
                if (r.updated > 0) emitToRenderer("vault-updated-batch", { foundriesBackfilled: r.updated });
                if (r.remaining > 0) setTimeout(stepFoundries, 150);
            } catch {}
        };
        stepFoundries();
    }, 2200);

    // Quietly keep Foundry & Multi-Language Catalog fresh in the background (with cooldown/staleness guards)
    setTimeout(() => {
        if (isSmokeTest) return;
        try {
            if (needsBackgroundFoundryCatalogSync()) {
                runQuietFoundryCatalogSync().catch(() => {});
            }
        } catch {}
    }, 3800);

    // Quietly check GitHub Releases for app updates on startup if enabled
    setTimeout(async () => {
        if (isSmokeTest) return;
        try {
            const cfg = loadConfig();
            if (cfg.settings?.autoCheckUpdates === false) return;
            const res = await checkForUpdates();
            if (res && res.ok && res.updateAvailable) {
                emitToRenderer("update-status", res);
            }
        } catch {}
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
    if (!isQuitting && tray && !isSmokeTest) {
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
    const expDb = loadExpDb();
    const activation = getActivationStatusMap();
    const cfg = loadConfig();
    return {
        ok: true,
        families: db.families,
        expFamilies: expDb.families,
        expStats: getExpStats(expDb),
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
    return changeRootDirectory(opts || {});
});

ipcMain.handle("adobe:activate", async (_ev, { familyId, facePostscripts }) => {
    let fam = null;
    let expDownloadedPayload = null;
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
    } else if (String(familyId || "").startsWith("exp_")) {
        fam = findExpFamilyById(familyId);
        if (!fam) throw new Error("Experimental font not found in R&D sandbox.");
        if (fam.expStatus === "catalog_only") {
            const dlRes = await downloadAndExtractExpFamily(familyId);
            if (!dlRes || !dlRes.ok) {
                throw new Error(dlRes?.error || "Could not download experimental font archive.");
            }
            fam = dlRes.family;
            expDownloadedPayload = { expFamilies: dlRes.expFamilies, expStats: dlRes.expStats };
        } else if (fam.expStatus === "external_only") {
            throw new Error("This external showcase font links to a third-party site (click Get on Source).");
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
        ...(expDownloadedPayload || {}),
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
    } else if (String(familyId || "").startsWith("exp_")) {
        fam = findExpFamilyById(familyId);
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
            };
        }
    } else if (String(familyId || "").startsWith("exp_")) {
        fam = findExpFamilyById(familyId);
    } else {
        fam = loadVaultDb().families.find((f) => f.id === familyId);
    }
    if (!fam) return { ok: false };
    return await getFontEditorialBio(fam);
});

ipcMain.handle("vault:backfill-foundries", async () => {
    return backfillFoundryMetadataInDb(2000);
});

let quietFoundrySyncPromise = null;
async function runQuietFoundryCatalogSync() {
    if (quietFoundrySyncPromise) return quietFoundrySyncPromise;
    quietFoundrySyncPromise = (async () => {
        const syncRes = await syncMasterFoundryCatalog({ includeMyFonts: true });
        const expRes = await applyFoundryCatalogToExpDb();
        let arabicRes = null;
        try {
            arabicRes = await verifyFontsHubArabicCatalog();
        } catch {}
        const payload = {
            ok: syncRes.ok,
            cancelled: syncRes.cancelled,
            securityBlocked: syncRes.securityBlocked,
            myfontsRateLimited: Boolean(syncRes.myfontsRateLimited),
            error: syncRes.error,
            stats: syncRes.stats,
            enriched: expRes,
            arabicVerified: arabicRes,
            expFamilies: arabicRes?.expFamilies || expRes.expFamilies,
            expStats: arabicRes?.expStats || expRes.expStats,
        };
        emitToRenderer("foundry-catalog-updated", payload);
        return payload;
    })().finally(() => {
        quietFoundrySyncPromise = null;
    });
    return quietFoundrySyncPromise;
}

// Experimental Multi-Source R&D (v7.0-exp) — Isolated in vault_sources_exp/
ipcMain.handle("exp:sync-fondfont-full", async () => {
    const res = await syncFondFontFullCatalog({
        onProgress: (prog) => emitToRenderer("exp-sync-progress", prog),
        onChunk: (chunk) => emitToRenderer("exp-families-chunk", chunk),
    });
    if (needsBackgroundFoundryCatalogSync()) {
        runQuietFoundryCatalogSync().catch(() => {});
    }
    return res;
});

ipcMain.handle("exp:sync-fontshub-full", async () => {
    const res = await syncFontsHubFullCatalog({
        onProgress: (prog) => emitToRenderer("exp-sync-progress", prog),
        onChunk: (chunk) => emitToRenderer("exp-families-chunk", chunk),
    });
    if (needsBackgroundFoundryCatalogSync()) {
        runQuietFoundryCatalogSync().catch(() => {});
    }
    return res;
});

ipcMain.handle("exp:cancel-sync", async () => {
    cancelFoundryCatalogSync();
    return cancelExpSync();
});

ipcMain.handle("exp:verify-arabic-fonts", async () => {
    return await verifyFontsHubArabicCatalog({
        onProgress: (prog) => emitToRenderer("exp-sync-progress", prog),
        onChunk: (chunk) => emitToRenderer("exp-families-chunk", chunk),
    });
});

ipcMain.handle("exp:get-foundry-catalog-stats", async () => {
    return getFoundryCatalogStats();
});

ipcMain.handle("exp:sync-foundry-catalog", async () => {
    const syncRes = await syncMasterFoundryCatalog({
        includeMyFonts: true,
        onProgress: (prog) => emitToRenderer("foundry-catalog-progress", prog),
    });
    const expRes = await applyFoundryCatalogToExpDb();
    let arabicRes = null;
    try {
        arabicRes = await verifyFontsHubArabicCatalog({
            onProgress: (prog) => emitToRenderer("exp-sync-progress", prog),
            onChunk: (chunk) => emitToRenderer("exp-families-chunk", chunk),
        });
    } catch {}
    return {
        ok: syncRes.ok,
        cancelled: syncRes.cancelled,
        securityBlocked: syncRes.securityBlocked,
        myfontsRateLimited: Boolean(syncRes.myfontsRateLimited),
        error: syncRes.error,
        stats: syncRes.stats,
        enriched: expRes,
        arabicVerified: arabicRes,
        expFamilies: arabicRes?.expFamilies || expRes.expFamilies,
        expStats: arabicRes?.expStats || expRes.expStats,
    };
});

ipcMain.handle("exp:hydrate-batch", async (_ev, familyIds) => {
    return await hydrateExpFamilies(familyIds);
});

ipcMain.handle("exp:download-family", async (_ev, familyId) => {
    return await downloadAndExtractExpFamily(familyId);
});

ipcMain.handle("exp:clear-sandbox", async () => {
    return clearExpSandbox();
});

// Khototi v8.0 Snapshot Sync & Multi-Mirror Engine
ipcMain.handle("v8:get-snapshot-state", async () => {
    return getSnapshotBootPayload();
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
    return await fetchVerifiedPostersForFont(payload || {});
});

ipcMain.handle("v8:get-similar-fonts", async (_ev, { familyId, limit = 12 }) => {
    return getSimilarFonts(familyId, limit);
});

ipcMain.handle("v8:get-foundries-directory", async (_ev, limit = 400) => {
    return getFoundriesDirectory(limit);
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
ipcMain.handle("tg:get-status", async () => telegramService.getStatus());

ipcMain.handle("tg:start-login", async (_ev, creds) => {
    // Run startLogin asynchronously so auth-step events drive the UI modal
    telegramService.startLogin(creds).catch((err) => {
        emitToRenderer("auth-step", { step: "error", message: err.message || String(err) });
    });
    return { ok: true };
});

ipcMain.handle("tg:submit-code", async (_ev, code) => telegramService.submitLoginCode(code));
ipcMain.handle("tg:submit-password", async (_ev, password) => telegramService.submitLoginPassword(password));
ipcMain.handle("tg:logout", async () => await telegramService.logout());
ipcMain.handle("tg:list-channels", async () => await telegramService.listJoinedChannels());
ipcMain.handle("tg:connect-channel", async (_ev, channelInput) => await telegramService.connectChannel(channelInput));
ipcMain.handle("tg:remove-channel", async (_ev, channelId) => telegramService.removeChannel(channelId));
ipcMain.handle("tg:sync-history", async (_ev, opts) => await telegramService.syncHistory(opts || {}));
ipcMain.handle("tg:cancel-sync", async () => telegramService.cancelSync());
ipcMain.handle("tg:parse-proxy-link", async (_ev, raw) => parseProxyLink(raw));
ipcMain.handle("tg:save-proxy", async (_ev, proxyCfg) => await telegramService.saveProxySettings(proxyCfg));
ipcMain.handle("tg:fetch-solispirit", async () => {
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
    if (url && /^https?:\/\//i.test(url)) await shell.openExternal(url);
    return { ok: true };
});

ipcMain.handle("app:reveal-path", async (_ev, targetPath) => {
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
    return await downloadAndInstallUpdate(opts || {}, (prog) => {
        emitToRenderer("update-download-progress", prog);
    });
});
