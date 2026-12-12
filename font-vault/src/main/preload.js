const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("fontVault", {
    getPathForFile: (file) => {
        try {
            if (webUtils && typeof webUtils.getPathForFile === "function") {
                return webUtils.getPathForFile(file) || file?.path || "";
            }
        } catch {}
        return file?.path || "";
    },
    // Vault & Local Import
    getState: () => ipcRenderer.invoke("vault:get-state"),
    importLocalDialog: (mode) => ipcRenderer.invoke("vault:import-local", mode),
    importLocalPaths: (pathsList) => ipcRenderer.invoke("vault:import-local-paths", pathsList),
    pickSingleFontFile: () => ipcRenderer.invoke("vault:pick-single-font"),
    pickSinglePosterFile: () => ipcRenderer.invoke("vault:pick-single-poster"),
    previewSingleFont: (filePath) => ipcRenderer.invoke("vault:preview-single-font", filePath),
    commitSingleFont: (payload) => ipcRenderer.invoke("vault:commit-single-font", payload),
    rescanPhotos: (pickFolder) => ipcRenderer.invoke("vault:rescan-photos", pickFolder),
    reanalyzeLibrary: () => ipcRenderer.invoke("vault:reanalyze-library"),
    updateVisualMetrics: (updates) => ipcRenderer.invoke("vault:update-visual-metrics", updates),
    fetchWebForFamily: (familyId, force) => ipcRenderer.invoke("vault:fetch-web-family", { familyId, force }),
    batchFetchWebThumbnails: () => ipcRenderer.invoke("vault:batch-fetch-web"),
    cancelWebFetch: () => ipcRenderer.invoke("vault:cancel-web-fetch"),
    relocateSystemCopies: () => ipcRenderer.invoke("vault:relocate-system-copies"),
    setAppMode: (mode) => ipcRenderer.invoke("vault:set-app-mode", mode),
    savePreferences: (patch) => ipcRenderer.invoke("vault:save-preferences", patch),
    openVaultDataFolder: () => ipcRenderer.invoke("vault:open-data-folder"),
    deleteFamily: (familyId) => ipcRenderer.invoke("vault:delete-family", familyId),
    inspectGlyphs: (filePath) => ipcRenderer.invoke("vault:inspect-glyphs", filePath),
    saveManualOverride: (payload) => ipcRenderer.invoke("vault:save-manual-override", payload),
    removeThumbnail: (familyId, thumbPath) =>
        ipcRenderer.invoke("vault:remove-thumbnail", { familyId, thumbPath }),
    scanSystemFonts: () => ipcRenderer.invoke("vault:scan-system-fonts"),
    deduplicateFonts: () => ipcRenderer.invoke("vault:deduplicate-fonts"),
    deduplicatePhotos: () => ipcRenderer.invoke("vault:deduplicate-photos"),
    getRootConfig: () => ipcRenderer.invoke("vault:get-root-config"),
    pickCustomRootFolder: () => ipcRenderer.invoke("vault:pick-custom-root"),
    changeRootFolder: (opts) => ipcRenderer.invoke("vault:change-root-folder", opts),
    listWatchedFolders: () => ipcRenderer.invoke("vault:list-watched-folders"),
    addWatchedFolder: (opts) => ipcRenderer.invoke("vault:add-watched-folder", opts),
    removeWatchedFolder: (folderPath) => ipcRenderer.invoke("vault:remove-watched-folder", folderPath),
    toggleWatchedFolder: (opts) => ipcRenderer.invoke("vault:toggle-watched-folder", opts),
    refreshWatchedFolders: () => ipcRenderer.invoke("vault:refresh-watched-folders"),

    // Adobe Live Bridge
    activateFont: (familyId, facePostscripts) =>
        ipcRenderer.invoke("adobe:activate", { familyId, facePostscripts }),
    deactivateFont: (familyId, facePostscripts, removeFiles) =>
        ipcRenderer.invoke("adobe:deactivate", { familyId, facePostscripts, removeFiles }),
    grantCommonFontsAccess: () => ipcRenderer.invoke("adobe:grant-common-access"),

    // Telegram MTProto
    tgGetStatus: () => ipcRenderer.invoke("tg:get-status"),
    tgStartLogin: (creds) => ipcRenderer.invoke("tg:start-login", creds),
    tgSubmitCode: (code) => ipcRenderer.invoke("tg:submit-code", code),
    tgSubmitPassword: (password) => ipcRenderer.invoke("tg:submit-password", password),
    tgLogout: () => ipcRenderer.invoke("tg:logout"),
    tgListChannels: () => ipcRenderer.invoke("tg:list-channels"),
    tgConnectChannel: (channelInput) => ipcRenderer.invoke("tg:connect-channel", channelInput),
    tgRemoveChannel: (channelId) => ipcRenderer.invoke("tg:remove-channel", channelId),
    tgSyncHistory: (opts) => ipcRenderer.invoke("tg:sync-history", opts),
    tgCancelSync: () => ipcRenderer.invoke("tg:cancel-sync"),
    tgParseProxyLink: (raw) => ipcRenderer.invoke("tg:parse-proxy-link", raw),
    tgSaveProxy: (proxyCfg) => ipcRenderer.invoke("tg:save-proxy", proxyCfg),
    tgFetchSoliSpirit: () => ipcRenderer.invoke("tg:fetch-solispirit"),
    tgOpenApiPortal: (proxyCfg) => ipcRenderer.invoke("tg:open-api-portal", proxyCfg),

    // OS Helpers & App Updates
    openExternal: (url) => ipcRenderer.invoke("app:open-external", url),
    revealPath: (filePath) => ipcRenderer.invoke("app:reveal-path", filePath),
    signalFirstPaintReady: () => ipcRenderer.send("app:first-paint-ready"),
    checkForUpdates: () => ipcRenderer.invoke("app:check-updates"),
    installAppUpdate: (opts) => ipcRenderer.invoke("app:install-update", opts),

    // Events from Main Process
    on: (channel, handler) => {
        const valid = new Set([
            "telegram-status",
            "telegram-error",
            "auth-step",
            "sync-progress",
            "new-font-added",
            "vault-updated-batch",
            "adobe-activation-changed",
            "local-import-progress",
            "web-fetch-progress",
            "watched-folders-synced",
            "api-keys-captured",
            "update-status",
            "update-download-progress",
        ]);
        if (!valid.has(channel)) return () => {};
        const wrapped = (_event, data) => handler(data);
        ipcRenderer.on(channel, wrapped);
        return () => ipcRenderer.removeListener(channel, wrapped);
    },
});
