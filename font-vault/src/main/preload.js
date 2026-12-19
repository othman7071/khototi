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
    batchFetchWebThumbnails: (opts) => ipcRenderer.invoke("vault:batch-fetch-web", opts),
    cancelWebFetch: () => ipcRenderer.invoke("vault:cancel-web-fetch"),
    relocateSystemCopies: () => ipcRenderer.invoke("vault:relocate-system-copies"),
    addCustomThumbnail: (payload) => ipcRenderer.invoke("vault:add-custom-thumbnail", payload),
    pickAndAddCustomThumbnail: (familyId, setAsCover) => ipcRenderer.invoke("vault:pick-custom-thumbnail", { familyId, setAsCover }),
    setPrimaryThumbnail: (familyId, thumbPath) => ipcRenderer.invoke("vault:set-primary-thumbnail", { familyId, thumbPath }),
    searchWebCandidates: (familyId) => ipcRenderer.invoke("vault:search-web-candidates", familyId),
    saveSelectedWebThumbnails: (familyId, items) => ipcRenderer.invoke("vault:save-selected-web-thumbs", { familyId, items }),
    createCollection: (name) => ipcRenderer.invoke("vault:create-collection", name),
    deleteCollection: (collectionId) => ipcRenderer.invoke("vault:delete-collection", collectionId),
    updateCollectionMembership: (collectionId, familyId, add) => ipcRenderer.invoke("vault:update-collection-member", { collectionId, familyId, add }),
    activateCollectionBatch: (familyIds, deactivateOthers) => ipcRenderer.invoke("adobe:activate-batch", { familyIds, deactivateOthers }),
    exportFontsZip: (familyIds, defaultName) => ipcRenderer.invoke("vault:export-fonts-zip", { familyIds, defaultName }),
    relocateWatchedFolder: (oldPath) => ipcRenderer.invoke("vault:relocate-watched-folder", oldPath),
    mergeFamilies: (targetFamilyId, sourceFamilyIds) => ipcRenderer.invoke("vault:merge-families", { targetFamilyId, sourceFamilyIds }),
    renderSpecimenSvg: (filePath, text, fontSize) => ipcRenderer.invoke("vault:render-specimen-svg", { filePath, text, fontSize }),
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

    // Foundry Profiles & Editorial Bios
    getFoundryProfile: (foundryName) => ipcRenderer.invoke("vault:get-foundry-profile", foundryName),
    getFontBio: (familyId) => ipcRenderer.invoke("vault:get-font-bio", familyId),
    backfillFoundries: () => ipcRenderer.invoke("vault:backfill-foundries"),

    // Experimental Multi-Source R&D (v7.0-exp)
    expSyncFondFontFull: () => ipcRenderer.invoke("exp:sync-fondfont-full"),
    expSyncFontsHubFull: () => ipcRenderer.invoke("exp:sync-fontshub-full"),
    expCancelSync: () => ipcRenderer.invoke("exp:cancel-sync"),
    expHydrateBatch: (familyIds) => ipcRenderer.invoke("exp:hydrate-batch", familyIds),
    expDownloadFamily: (familyId) => ipcRenderer.invoke("exp:download-family", familyId),
    expClearSandbox: () => ipcRenderer.invoke("exp:clear-sandbox"),
    expVerifyArabicFonts: () => ipcRenderer.invoke("exp:verify-arabic-fonts"),
    expGetFoundryCatalogStats: () => ipcRenderer.invoke("exp:get-foundry-catalog-stats"),
    expSyncFoundryCatalog: () => ipcRenderer.invoke("exp:sync-foundry-catalog"),

    // Khototi v8.0 Snapshot Sync & Multi-Mirror Engine
    v8GetSnapshotState: () => ipcRenderer.invoke("v8:get-snapshot-state"),
    v8GetDiscoverPayload: () => ipcRenderer.invoke("v8:get-discover-payload"),
    v8GetCatalogIndex: () => ipcRenderer.invoke("v8:get-catalog-index"),
    v8GetFontDetails: (familyId) => ipcRenderer.invoke("v8:get-font-details", familyId),
    v8SyncSnapshots: () => ipcRenderer.invoke("v8:sync-snapshots"),
    v8DownloadMirror: (payload) => ipcRenderer.invoke("v8:download-mirror", payload),
    v8GetFontMirrors: (familyId) => ipcRenderer.invoke("v8:get-font-mirrors", familyId),
    v8GetCnnWeights: () => ipcRenderer.invoke("v8:get-cnn-weights"),
    v8MatchFontEmbedding: (payload) => ipcRenderer.invoke("v8:match-font-embedding", payload),
    v8FetchFontPosters: (payload) => ipcRenderer.invoke("v8:fetch-font-posters", payload),
    v8GetSimilarFonts: (payload) => ipcRenderer.invoke("v8:get-similar-fonts", payload),
    v8GetFoundriesDirectory: (limit) => ipcRenderer.invoke("v8:get-foundries-directory", limit),

    // OS Helpers & App Updates
    openExternal: (url) => ipcRenderer.invoke("app:open-external", url),
    openExternalUrl: (url) => ipcRenderer.invoke("app:open-external", url),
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
            "exp-sync-progress",
            "exp-families-chunk",
            "foundry-catalog-progress",
            "foundry-catalog-updated",
        ]);
        if (!valid.has(channel)) return () => {};
        const wrapped = (_event, data) => handler(data);
        ipcRenderer.on(channel, wrapped);
        return () => ipcRenderer.removeListener(channel, wrapped);
    },
});
