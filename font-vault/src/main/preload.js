const { contextBridge, ipcRenderer, webUtils } = require("electron");

const isTestProfile = Boolean(process.env.FONT_VAULT_TEST_PROFILE);
const qaIpcLog = [];
const invoke = (channel, ...args) => {
    if (isTestProfile) {
        if (qaIpcLog.length > 500) qaIpcLog.shift();
        let preview = "";
        try {
            if (args.length > 0) {
                const s = typeof args[0] === "string" ? args[0] : JSON.stringify(args[0]);
                preview = s ? s.slice(0, 200) : "";
            }
        } catch {}
        qaIpcLog.push({ at: Date.now(), channel, preview });
    }
    return ipcRenderer.invoke(channel, ...args);
};

if (isTestProfile) {
    contextBridge.exposeInMainWorld("__qaIpc", {
        getLog: () => qaIpcLog.slice(),
        clearLog: () => {
            qaIpcLog.length = 0;
        },
        count: () => qaIpcLog.length,
    });
}

contextBridge.exposeInMainWorld("fontVault", {
    isPerfMode: process.env.FONT_VAULT_PERF === "1",
    getPathForFile: (file) => {
        try {
            if (webUtils && typeof webUtils.getPathForFile === "function") {
                return webUtils.getPathForFile(file) || file?.path || "";
            }
        } catch {}
        return file?.path || "";
    },
    // Vault & Local Import
    getState: () => invoke("vault:get-state"),
    importLocalDialog: (mode) => invoke("vault:import-local", mode),
    importLocalPaths: (pathsList) => invoke("vault:import-local-paths", pathsList),
    pickSingleFontFile: () => invoke("vault:pick-single-font"),
    pickSinglePosterFile: () => invoke("vault:pick-single-poster"),
    previewSingleFont: (filePath) => invoke("vault:preview-single-font", filePath),
    commitSingleFont: (payload) => invoke("vault:commit-single-font", payload),
    rescanPhotos: (pickFolder) => invoke("vault:rescan-photos", pickFolder),
    reanalyzeLibrary: () => invoke("vault:reanalyze-library"),
    updateVisualMetrics: (updates) => invoke("vault:update-visual-metrics", updates),
    fetchWebForFamily: (familyId, force) => invoke("vault:fetch-web-family", { familyId, force }),
    batchFetchWebThumbnails: (opts) => invoke("vault:batch-fetch-web", opts),
    cancelWebFetch: () => invoke("vault:cancel-web-fetch"),
    relocateSystemCopies: () => invoke("vault:relocate-system-copies"),
    addCustomThumbnail: (payload) => invoke("vault:add-custom-thumbnail", payload),
    pickAndAddCustomThumbnail: (familyId, setAsCover) => invoke("vault:pick-custom-thumbnail", { familyId, setAsCover }),
    setPrimaryThumbnail: (familyId, thumbPath) => invoke("vault:set-primary-thumbnail", { familyId, thumbPath }),
    searchWebCandidates: (familyId) => invoke("vault:search-web-candidates", familyId),
    saveSelectedWebThumbnails: (familyId, items) => invoke("vault:save-selected-web-thumbs", { familyId, items }),
    createCollection: (name) => invoke("vault:create-collection", name),
    deleteCollection: (collectionId) => invoke("vault:delete-collection", collectionId),
    updateCollectionMembership: (collectionId, familyId, add) => invoke("vault:update-collection-member", { collectionId, familyId, add }),
    activateCollectionBatch: (familyIds, deactivateOthers) => invoke("adobe:activate-batch", { familyIds, deactivateOthers }),
    exportFontsZip: (familyIds, defaultName) => invoke("vault:export-fonts-zip", { familyIds, defaultName }),
    relocateWatchedFolder: (oldPath) => invoke("vault:relocate-watched-folder", oldPath),
    mergeFamilies: (targetFamilyId, sourceFamilyIds) => invoke("vault:merge-families", { targetFamilyId, sourceFamilyIds }),
    renderSpecimenSvg: (filePath, text, fontSize) => invoke("vault:render-specimen-svg", { filePath, text, fontSize }),
    setAppMode: (mode) => invoke("vault:set-app-mode", mode),
    savePreferences: (patch) => invoke("vault:save-preferences", patch),
    openVaultDataFolder: () => invoke("vault:open-data-folder"),
    deleteFamily: (familyId) => invoke("vault:delete-family", familyId),
    inspectGlyphs: (filePath) => invoke("vault:inspect-glyphs", filePath),
    saveManualOverride: (payload) => invoke("vault:save-manual-override", payload),
    removeThumbnail: (familyId, thumbPath) =>
        invoke("vault:remove-thumbnail", { familyId, thumbPath }),
    scanSystemFonts: () => invoke("vault:scan-system-fonts"),
    deduplicateFonts: () => invoke("vault:deduplicate-fonts"),
    deduplicatePhotos: () => invoke("vault:deduplicate-photos"),
    getRootConfig: () => invoke("vault:get-root-config"),
    pickCustomRootFolder: () => invoke("vault:pick-custom-root"),
    changeRootFolder: (opts) => invoke("vault:change-root-folder", opts),
    listWatchedFolders: () => invoke("vault:list-watched-folders"),
    addWatchedFolder: (opts) => invoke("vault:add-watched-folder", opts),
    removeWatchedFolder: (folderPath) => invoke("vault:remove-watched-folder", folderPath),
    toggleWatchedFolder: (opts) => invoke("vault:toggle-watched-folder", opts),
    refreshWatchedFolders: () => invoke("vault:refresh-watched-folders"),

    // Adobe Live Bridge
    activateFont: (familyId, facePostscripts) =>
        invoke("adobe:activate", { familyId, facePostscripts }),
    deactivateFont: (familyId, facePostscripts, removeFiles) =>
        invoke("adobe:deactivate", { familyId, facePostscripts, removeFiles }),
    grantCommonFontsAccess: () => invoke("adobe:grant-common-access"),

    // Telegram MTProto
    tgGetStatus: () => invoke("tg:get-status"),
    tgStartLogin: (creds) => invoke("tg:start-login", creds),
    tgSubmitCode: (code) => invoke("tg:submit-code", code),
    tgSubmitPassword: (password) => invoke("tg:submit-password", password),
    tgLogout: () => invoke("tg:logout"),
    tgListChannels: () => invoke("tg:list-channels"),
    tgConnectChannel: (channelInput) => invoke("tg:connect-channel", channelInput),
    tgRemoveChannel: (channelId) => invoke("tg:remove-channel", channelId),
    tgSyncHistory: (opts) => invoke("tg:sync-history", opts),
    tgCancelSync: () => invoke("tg:cancel-sync"),
    tgParseProxyLink: (raw) => invoke("tg:parse-proxy-link", raw),
    tgSaveProxy: (proxyCfg) => invoke("tg:save-proxy", proxyCfg),
    tgFetchSoliSpirit: () => invoke("tg:fetch-solispirit"),
    tgOpenApiPortal: (proxyCfg) => invoke("tg:open-api-portal", proxyCfg),

    // Foundry Profiles & Editorial Bios
    getFoundryProfile: (foundryName) => invoke("vault:get-foundry-profile", foundryName),
    getFoundryLogo: (foundryName) => invoke("vault:get-foundry-logo", foundryName),
    getFontBio: (familyId) => invoke("vault:get-font-bio", familyId),
    backfillFoundries: () => invoke("vault:backfill-foundries"),

    // Khototi v8.0 Snapshot Sync & Multi-Mirror Engine
    v8GetSnapshotState: (opts) => invoke("v8:get-snapshot-state", opts),
    v8GetDiscoverPayload: () => invoke("v8:get-discover-payload"),
    v8GetCatalogIndex: () => invoke("v8:get-catalog-index"),
    v8GetFontDetails: (familyId) => invoke("v8:get-font-details", familyId),
    v8SyncSnapshots: () => invoke("v8:sync-snapshots"),
    v8DownloadMirror: (payload) => invoke("v8:download-mirror", payload),
    v8GetFontMirrors: (familyId) => invoke("v8:get-font-mirrors", familyId),
    v8GetCnnWeights: () => invoke("v8:get-cnn-weights"),
    v8MatchFontEmbedding: (payload) => invoke("v8:match-font-embedding", payload),
    v8FetchFontPosters: (payload) => invoke("v8:fetch-font-posters", payload),
    v8GetSimilarFonts: (payload) => invoke("v8:get-similar-fonts", payload),
    v8GetFoundriesDirectory: (limit) => invoke("v8:get-foundries-directory", limit),
    v8StatPreviewFiles: (urls) => invoke("v8:stat-preview-files", urls),

    // Khototi v9 Features (Pairings, Collections, Client ZIP Export, Type Lab)
    v9GetPairings: (familyId, opts) => invoke("v9:get-pairings", { familyId, ...(opts || {}) }),
    v9GeneratePairingCombo: (opts) => invoke("v9:generate-pairing-combo", opts),
    v9ListCollections: () => invoke("v9:list-collections"),
    v9CreateCollection: (name, description, extra) => invoke("v9:create-collection", { name, description, ...(extra || {}) }),
    v9RenameCollection: (id, name, description, extra) => invoke("v9:rename-collection", { id, name, description, ...(extra || {}) }),
    v9UpdateCollection: (id, patch) => invoke("v9:update-collection", { id, ...(patch || {}) }),
    v9DeleteCollection: (id) => invoke("v9:delete-collection", { id }),
    v9SetCollectionMember: (id, familyId, add, role) => invoke("v9:set-collection-member", { id, familyId, add, role }),
    v9UpdateCollectionRole: (id, familyId, role) => invoke("v9:set-collection-member", { id, familyId, add: true, role }),
    v9ActivateCollection: (id, opts) => invoke("v9:activate-collection", { id, ...(opts || {}) }),
    v9DeactivateCollection: (id) => invoke("v9:deactivate-collection", { id }),
    v9ExportCollectionZip: (id, opts) => invoke("v9:export-collection-zip", { id, ...(opts || {}) }),
    v9InspectFontLab: (familyId) => invoke("v9:inspect-font-lab", familyId),

    // OS Helpers & App Updates
    openExternal: (url) => invoke("app:open-external", url),
    openExternalUrl: (url) => invoke("app:open-external", url),
    revealPath: (filePath) => invoke("app:reveal-path", filePath),
    signalFirstPaintReady: () => ipcRenderer.send("app:first-paint-ready"),
    checkForUpdates: () => invoke("app:check-updates"),
    installAppUpdate: (opts) => invoke("app:install-update", opts),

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
