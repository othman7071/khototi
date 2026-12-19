(function () {
    "use strict";

    const DEFAULT_AR_SAMPLE = "ولما كان تناسي حقوق الإنسان وازدراؤها قد أفضيا إلى أعمال همجية";
    const DEFAULT_EN_SAMPLE = "Whereas disregard and contempt for human rights have resulted in barbarous acts";

    const BUILT_IN_PRESETS = [
        { label: "Google Fonts Standard (Default)", text: DEFAULT_AR_SAMPLE },
        { label: "Classic Arabic Pangram (All 28 Letters)", text: "صِف خَلقَ خَودٍ كَمِثلِ الشَمسِ إِذ بَزَغَت — يَحظى الضَجيعُ بِها نَجلاءَ مِعطارِ" },
        { label: "Modern Pangram (Adobe / Monotype)", text: "نص حكيم له سر قاطع وذو شأن عظيم مكتوب على ثوب أخضر ومغلف بجلد أزرق" },
        { label: "Abjad & Numerals (أبجد هوز)", text: "أبجد هوز حطي كلمن سعفص قرشت ثخذ ضظغ — ٠١٢٣٤٥٦٧٨٩" },
        { label: "Editorial Paragraph (Body Test)", text: "ولما كان تناسي حقوق الإنسان وازدراؤها قد أفضيا إلى أعمال همجية آذت الضمير الإنساني، وكان غاية ما يرنو إليه عامة البشر انبثاق عالم يتمتع فيه الفرد بحرية القول والعقيدة." },
        { label: "English Standard (Google Fonts)", text: DEFAULT_EN_SAMPLE },
    ];
    const CUSTOM_PHRASES_KEY = "afv_custom_phrases";

    const ARABIC_EDITABLE_STYLES = [
        "kufic", "naskh", "ruqaa", "diwani", "thuluth",
        "handwritten", "geometric", "display", "editorial",
    ];
    const ENGLISH_CLASS_STYLES = ["sans", "serif", "slab", "mono", "script", "blackletter"];

    const STYLE_LABELS = {
        kufic: "كوفي · Kufic",
        naskh: "نسخ · Naskh",
        ruqaa: "رقعة · Ruqaa",
        diwani: "ديواني · Diwani",
        thuluth: "ثلث · Thuluth",
        handwritten: "حر · Freehand",
        display: "عناوين · Display",
        geometric: "هندسي · Geometric",
        editorial: "مطبعي · Editorial",
        sans: "Sans Serif",
        serif: "Serif",
        slab: "Slab Serif",
        mono: "Monospace",
        script: "Script",
        blackletter: "Blackletter",
    };

    const state = {
        appMode: "user", // "user" (default) | "developer"
        families: [],
        activationMap: {},
        adobeCommonWritable: false,
        telegramStatus: {},
        savedConfigHint: {},
        viewMode: "grid", // "grid" | "tester" | "gallery"
        scope: "all",
        scriptFilter: "ALL",
        styleFilters: new Set(),
        weightMin: 100,
        weightMax: 900,
        widthMin: 1,
        widthMax: 3,
        contrastMin: 1,
        contrastMax: 3,
        capItalic: false,
        capVariable: false,
        capTashkeel: false,
        capIndic: false,
        hideSystemDefaultFonts: false,
        searchQuery: "",
        sortBy: "recent",
        testerText: DEFAULT_AR_SAMPLE,
        fontSize: 38,
        lightTheme: false,
        devThumbHeight: 190,
        selectedFamilyId: null,
        registeredFonts: new Set(),
        carouselIndexByFamily: new Map(),
        isAnalyzingVisual: false,
        latestUpdateInfo: null,
        rootConfig: { mode: "appdata", customPath: "", activeDir: "" },
        currentFilteredList: [],
        renderedCount: 0,
        pinnedIds: new Set(),
        focusedFamilyId: null,
        uiLang: "en",
        collections: [],
        activeCollectionId: null,
        onlyMissingThumbIds: null,
        drawerOtFeatures: new Set(),
        expFamilies: [],
        expStats: {},
        expSources: new Set(["fondfont", "fontshub"]),
        expCatFilter: "ALL",
        expHydrationAttempted: new Set(),
        expSecurityCooldownUntil: 0,
        selectedFoundries: new Set(),
        activeFoundryPage: null,
        foundrySearchQuery: "",
        selectedLanguages: new Set(),
        languageSearchQuery: "",
        // Khototi v8.0 State
        activeTab: "discover",
        discoverScript: "ALL",
        activePackId: null,
        v8Manifest: null,
        v8Popularity: { shelves: {}, packs: [] },
        v8Foundries: [],
        v8Families: [],
        v8ByCanonicalId: new Map(),
        v8ByNormName: new Map(),
        unifiedPool: [],
        xHeightMin: 1,
        xHeightMax: 3,
        caseFilter: "ALL",
        familySizeFilter: "all",
        techVariable: false,
        techColor: false,
        verifiedFoundryOnly: false,
        fiuFeaturedOnly: false,
        selectedOtFeatures: new Set(),
        selectedTags: new Set(),
        tagSearchQuery: "",
        showAllTags: false,
        sidebarCollapsed: false,
        _cachedLangEntries: [],
        _cachedFoundryEntries: [],
        _cachedTagEntries: [],
    };

    function findKnownFamily(familyId) {
        if (!familyId) return null;
        const cid = String(familyId).replace(/^v8_/, "");
        return (
            state.families.find((f) => f.id === familyId || f.canonicalId === cid) ||
            state.v8ByCanonicalId.get(cid) ||
            state.unifiedPool.find((f) => f.id === familyId) ||
            (state.expFamilies || []).find((f) => f.id === familyId) ||
            null
        );
    }

    function hasDirectArchiveMirror(fam) {
        if (typeof fam?._hasDirectMirror === "boolean") return fam._hasDirectMirror;
        return Array.isArray(fam?.mirrors) && fam.mirrors.some((m) => m.downloadType === "direct_archive" && m.url);
    }

    function getActivationButtonText(fam, activated, isDrawer = false) {
        if (activated) return isDrawer ? "✓ Active in Adobe (Deactivate)" : "✓ Active in Adobe";
        if (fam?.isSnapshotCatalog && !fam.downloaded) {
            const mCount = fam._mirrorsCount ?? fam.mirrors?.length ?? 0;
            if (!hasDirectArchiveMirror(fam) && mCount > 0) return "Get on Source ↗";
            return isDrawer ? "Download & Activate" : "Download";
        }
        if (fam?.isExperimentalSource) {
            if (fam.expStatus === "external_only") return "Get on Source ↗";
            if (fam.expStatus === "catalog_only") return "Download & Activate";
        }
        return isDrawer ? "Activate Family" : "Activate";
    }
    const PAGE_SIZE = 48;

    function debounce(fn, waitMs) {
        let timer = null;
        return function (...args) {
            clearTimeout(timer);
            timer = setTimeout(() => fn.apply(this, args), waitMs);
        };
    }

    const $ = (id) => document.getElementById(id);
    const fontFacesEl = $("vault-font-faces");
    const globalSearchEl = $("global-search");
    const btnClearSearch = $("btn-clear-search");

    const btnModeUser = $("btn-mode-user");
    const btnModeDev = $("btn-mode-dev");

    const btnImportMenu = $("btn-import-menu");
    const importDropdown = $("import-dropdown");
    const btnImportFiles = $("btn-import-files");
    const btnImportSingleFont = $("btn-import-single-font");
    const btnImportFolder = $("btn-import-folder");
    const btnOpenSources = $("btn-open-sources");
    const sourcesBadgeCount = $("sources-badge-count");
    const btnQuickSyncSources = $("btn-quick-sync-sources");
    const btnLangToggle = $("btn-lang-toggle");
    const langLabel = $("lang-label");
    const adobePill = $("adobe-pill");
    const adobeGuidePopover = $("adobe-guide-popover");
    const btnAgpFilterActive = $("btn-agp-filter-active");
    const btnAgpClose = $("btn-agp-close");

    // Multi-Source Modal
    const sourcesModal = $("sources-modal-backdrop");
    const btnCloseSources = $("btn-close-sources");
    const btnSrcSyncFolders = $("btn-src-sync-folders");
    const btnSrcAddFolders = $("btn-src-add-folders");
    const sourcesFoldersList = $("sources-folders-list");
    const srcTgStatusText = $("src-tg-status-text");
    const btnSrcTgSyncAll = $("btn-src-tg-sync-all");
    const btnSrcTgSetup = $("btn-src-tg-setup");
    const srcTgAddRow = $("src-tg-add-row");
    const srcTgChannelInput = $("src-tg-channel-input");
    const btnSrcTgAddChannel = $("btn-src-tg-add-channel");
    const sourcesChannelsList = $("sources-channels-list");
    const btnSrcScanPc = $("btn-src-scan-pc");

    // Compare Bar & Modal
    const compareBar = $("compare-bar");
    const compareCountLabel = $("compare-count-label");
    const compareNamesPreview = $("compare-names-preview");
    const btnOpenCompare = $("btn-open-compare");
    const btnMergePinned = $("btn-merge-pinned");
    const btnClearCompare = $("btn-clear-compare");
    const compareModal = $("compare-modal-backdrop");
    const btnCloseCompare = $("btn-close-compare");
    const compareTesterText = $("compare-tester-text");
    const compareSizeSlider = $("compare-size-slider");
    const compareSizeVal = $("compare-size-val");
    const compareRowsList = $("compare-rows-list");

    // Context Menu
    const cardContextMenu = $("card-context-menu");
    const ctxActivate = $("ctx-activate");
    const ctxOpenDrawer = $("ctx-open-drawer");
    const ctxAddThumb = $("ctx-add-thumb");
    const ctxWebPicker = $("ctx-web-picker");
    const ctxCollection = $("ctx-collection");
    const ctxPinCompare = $("ctx-pin-compare");
    const ctxCopyName = $("ctx-copy-name");
    const ctxReveal = $("ctx-reveal");
    const ctxRemove = $("ctx-remove");

    // Collections Sidebar & V6.6 Modals
    const accCollections = $("acc-collections");
    const collectionsCountBadge = $("collections-count-badge");
    const inputNewCollection = $("input-new-collection");
    const btnCreateCollection = $("btn-create-collection");
    const sidebarCollectionsList = $("sidebar-collections-list");
    const collectionActiveBar = $("collection-active-bar");
    const btnColActivateAll = $("btn-col-activate-all");
    const btnColExportZip = $("btn-col-export-zip");
    const btnColDelete = $("btn-col-delete");

    const webPickerModal = $("web-picker-modal-backdrop");
    const btnCloseWebPicker = $("btn-close-web-picker");
    const wpTitle = $("wp-title");
    const wpSub = $("wp-sub");
    const wpStatus = $("wp-status");
    const wpGrid = $("wp-grid");
    const btnWpGoogle = $("btn-wp-google");
    const btnWpBehance = $("btn-wp-behance");
    const btnWpCancel = $("btn-wp-cancel");
    const btnWpSave = $("btn-wp-save");

    const batchWebModal = $("batch-web-modal-backdrop");
    const btnCloseBatchWeb = $("btn-close-batch-web");
    const bwScopeCurrent = $("bw-scope-current");
    const bwScopeLabel = $("bw-scope-label");
    const bwIncludeBios = $("bw-include-bios");
    const bwRetryUnfound = $("bw-retry-unfound");
    const btnBwCancel = $("btn-bw-cancel");
    const btnBwStart = $("btn-bw-start");

    const collectionModal = $("collection-modal-backdrop");
    const btnCloseColModal = $("btn-close-col-modal");
    const colModalTitle = $("col-modal-title");
    const colModalNewName = $("col-modal-new-name");
    const btnColModalCreate = $("btn-col-modal-create");
    const colModalList = $("col-modal-list");

    const dropOverlay = $("drop-overlay");
    const singleFontModal = $("single-font-modal-backdrop");
    const btnCloseSfModal = $("btn-close-sf-modal");
    const btnSfCancel = $("btn-sf-cancel");
    const btnSfSubmit = $("btn-sf-submit");
    const sfFileSubtitle = $("sf-file-subtitle");
    const sfLivePreview = $("sf-live-preview");
    const sfPreviewInput = $("sf-preview-input");
    const sfFamilyName = $("sf-family-name");
    const sfScript = $("sf-script");
    const sfWeight = $("sf-weight");
    const sfWidth = $("sf-width");
    const sfContrast = $("sf-contrast");
    const btnSfModeAuto = $("btn-sf-mode-auto");
    const btnSfModeManual = $("btn-sf-mode-manual");
    const sfTagHint = $("sf-tag-hint");
    const sfStyleChips = $("sf-style-chips");
    const sfEnClass = $("sf-en-class");
    const sfPosterName = $("sf-poster-name");
    const sfPosterThumb = $("sf-poster-thumb");
    const btnSfPickPoster = $("btn-sf-pick-poster");
    const btnSfClearPoster = $("btn-sf-clear-poster");
    const sfLinkInPlace = $("sf-link-in-place");
    const sfActivateNow = $("sf-activate-now");

    const btnSurfaceToggle = $("btn-surface-toggle");
    const surfaceIcon = $("surface-icon");
    const surfaceLabel = $("surface-label");
    const btnOpenSettings = $("btn-open-settings");
    const btnUpdateAvailable = $("btn-update-available");
    const updatePillLabel = $("update-pill-label");
    const adobeActiveCount = $("adobe-active-count");

    // Khototi v8.0 Navigation, Discover, & Facets DOM
    const btnTabDiscover = $("btn-tab-discover");
    const btnTabLibrary = $("btn-tab-library");
    const btnTabIdentifier = $("btn-tab-identifier");
    const viewDiscoverEl = $("view-discover");
    const viewLibraryEl = $("view-library");
    const viewIdentifierEl = $("view-identifier");
    const discoverScriptPills = $("discover-script-pills");
    const discoverSnapshotMeta = $("discover-snapshot-meta");
    const btnDiscoverOpenLibrary = $("btn-discover-open-library");
    const discoverPacksRow = $("discover-packs-row");
    const discoverShelvesContainer = $("discover-shelves-container");
    const btnToggleFilters = $("btn-toggle-filters");
    const btnToggleAllAcc = $("btn-toggle-all-acc");
    const sidebarEl = $("sidebar");
    const quickTagsBar = $("quick-tags-bar");
    const moreVisualProps = $("more-visual-props");
    const btnToggleMoreProps = $("btn-toggle-more-props");
    const xHeightMinSlider = $("xheight-min-slider");
    const xHeightMaxSlider = $("xheight-max-slider");
    const xHeightRangeLabel = $("xheight-range-label");
    const xHeightRangeFill = $("xheight-range-fill");
    const pillVerifiedFoundry = $("pill-verified-foundry");
    const pillFiuFeatured = $("pill-fiu-featured");
    const pillTechVariable = $("pill-tech-variable");
    const pillTechColor = $("pill-tech-color");
    const tagsCountBadge = $("tags-count-badge");
    const tagSearchInput = $("tag-search-input");
    const sidebarTagsList = $("sidebar-tags-list");
    const btnShowAllTags = $("btn-show-all-tags");
    const countVaultEl = $("count-vault");
    const countWebCatalogEl = $("count-web-catalog");
    const drawerVerifiedBadge = $("drawer-verified-badge");
    const drawerFiuLink = $("drawer-fiu-link");
    const drawerBehanceLink = $("drawer-behance-link");
    const btnDrawerMirrors = $("btn-drawer-mirrors");
    const drawerMirrorsMenu = $("drawer-mirrors-menu");
    const setSnapshotBaseUrl = $("set-snapshot-base-url");
    const btnSyncSnapshots = $("btn-sync-snapshots");

    // General Settings Modal
    const settingsModal = $("settings-modal-backdrop");
    const btnCloseSettings = $("btn-close-settings");
    const setMinimizeTray = $("set-minimize-tray");
    const setStartMinimized = $("set-start-minimized");
    const setLaunchLogin = $("set-launch-login");
    const setPluginAutolaunch = $("set-plugin-autolaunch");
    const setHideSysDefaults = $("set-hide-sys-defaults");
    const setThemeSelect = $("set-theme-select");
    const setAutoCheckUpdates = $("set-auto-check-updates");
    const setAutoWatchFolders = $("set-auto-watch-folders");
    const setLinkInPlace = $("set-link-in-place");
    const settingsRootReadout = $("settings-root-readout");
    const settingsUpdateStatus = $("settings-update-status");
    const btnCheckUpdates = $("btn-check-updates");
    const btnInstallUpdate = $("btn-install-update");
    const btnSettingsSave = $("btn-settings-save");

    // Developer Toolbar
    const btnScanSystemFonts = $("btn-scan-system-fonts");
    const btnBatchWebThumbs = $("btn-batch-web-thumbs");
    const btnBatchWebOptions = $("btn-batch-web-options");
    const btnReanalyzeLib = $("btn-reanalyze-lib");
    const expAccDetails = $("acc-exp-sources");
    const expAccSummary = $("exp-acc-summary");
    const expTotalBadge = $("exp-total-badge");
    const btnScopeExpWeb = $("btn-scope-exp-web");
    const countExpWeb = $("count-exp-web");
    const chkExpFondFont = $("chk-exp-fondfont");
    const chkExpFontsHub = $("chk-exp-fontshub");
    const countExpFondFont = $("count-exp-fondfont");
    const countExpFontsHub = $("count-exp-fontshub");
    const expFhFilterWrap = $("exp-fh-filter-wrap");
    const expFhCatSelect = $("exp-fh-cat-select");
    const btnExpDlFondFont = $("btn-exp-dl-fondfont");
    const btnExpDlFontsHub = $("btn-exp-dl-fontshub");
    const btnExpClear = $("btn-exp-clear");
    const btnOpenCache = $("btn-open-cache");
    const btnGrantCommon = $("btn-grant-common");
    const devStatsReadout = $("dev-stats-readout");
    const devRootPathEl = $("dev-root-path");
    const btnRootAppData = $("btn-root-appdata");
    const btnRootPortable = $("btn-root-portable");
    const btnRootCustom = $("btn-root-custom");
    const chkRootMigrate = $("chk-root-migrate");
    const devThumbSizeSlider = $("dev-thumb-size-slider");
    const devThumbSizeVal = $("dev-thumb-size-val");

    const syncBanner = $("sync-banner");
    const syncBannerText = $("sync-banner-text");
    const syncProgressFill = $("sync-progress-fill");
    const btnCancelSync = $("btn-cancel-sync");

    const countAllEl = $("count-all");
    const countActivatedEl = $("count-activated");
    const countSystemEl = $("count-system");
    const countRecentEl = $("count-recent");
    const countIconsEl = $("count-icons");

    const weightMinSlider = $("weight-min-slider");
    const weightMaxSlider = $("weight-max-slider");
    const weightRangeLabel = $("weight-range-label");
    const dualRangeFill = $("dual-range-fill");

    const widthMinSlider = $("width-min-slider");
    const widthMaxSlider = $("width-max-slider");
    const widthRangeLabel = $("width-range-label");
    const widthRangeFill = $("width-range-fill");

    const contrastMinSlider = $("contrast-min-slider");
    const contrastMaxSlider = $("contrast-max-slider");
    const contrastRangeLabel = $("contrast-range-label");
    const contrastRangeFill = $("contrast-range-fill");

    const btnSidebarReset = $("btn-sidebar-reset");
    const btnToggleMoreStyles = $("btn-toggle-more-styles");
    const moreStylesWrap = $("more-styles-wrap");

    const capItalicEl = $("cap-italic");
    const capVariableEl = $("cap-variable");
    const capTashkeelEl = $("cap-tashkeel");
    const capIndicEl = $("cap-indic");

    const activeFilterBar = $("active-filter-bar");
    const activeFilterChips = $("active-filter-chips");
    const activeFilterMatchCount = $("active-filter-match-count");

    const samplePresetSelect = $("sample-preset-select");
    const testerTextEl = $("tester-text");
    const btnSavePhrase = $("btn-save-phrase");
    const btnRemovePhrase = $("btn-remove-phrase");
    const sliderSize = $("slider-size");
    const valSize = $("val-size");
    const visibleCountLabel = $("visible-count-label");
    const sortSelectEl = $("sort-select");
    const btnViewGrid = $("btn-view-grid");
    const btnViewTester = $("btn-view-tester");
    const btnViewGallery = $("btn-view-gallery");

    const emptyStateEl = $("empty-state");
    const vaultViewport = $("vault-viewport");
    const foundryPageBanner = $("foundry-page-banner");
    const foundryPageAvatar = $("foundry-page-avatar");
    const foundryPageTitle = $("foundry-page-title");
    const foundryPageCount = $("foundry-page-count");
    const foundryPageSource = $("foundry-page-source");
    const btnFoundryExt = $("btn-foundry-ext");
    const btnCloseFoundryPage = $("btn-close-foundry-page");
    const foundryPageBio = $("foundry-page-bio");
    const foundryPageRelated = $("foundry-page-related");
    const accFoundries = $("acc-foundries");
    const foundriesCountBadge = $("foundries-count-badge");
    const foundrySearchInput = $("foundry-search-input");
    const sidebarFoundriesList = $("sidebar-foundries-list");
    const languagesCountBadge = $("languages-count-badge");
    const languageSearchInput = $("language-search-input");
    const sidebarLanguagesList = $("sidebar-languages-list");
    const specimenGridEl = $("specimen-grid");
    const typeTesterListEl = $("type-tester-list");
    const posterGalleryEl = $("poster-gallery");
    const loadMoreWrap = $("load-more-wrap");
    const btnPagePrev = $("btn-page-prev");
    const btnPageNext = $("btn-page-next");
    const paginationPagesEl = $("pagination-pages");
    const paginationSummaryEl = $("pagination-summary");

    const detailDrawer = $("detail-drawer");
    const btnCloseDrawer = $("btn-close-drawer");
    const drawerScriptBadge = $("drawer-script-badge");
    const drawerWeightsBadge = $("drawer-weights-badge");
    const drawerFamilyName = $("drawer-family-name");
    const drawerFoundryBtn = $("drawer-foundry-btn");
    const drawerFontDesc = $("drawer-font-desc");
    const btnDrawerActivateAll = $("btn-drawer-activate-all");
    const btnDrawerPin = $("btn-drawer-pin");
    const btnDrawerMore = $("btn-drawer-more");
    const drawerMoreMenu = $("drawer-more-menu");
    const btnDmAddThumb = $("btn-dm-add-thumb");
    const btnDmWebPicker = $("btn-dm-web-picker");
    const btnDmCollection = $("btn-dm-collection");
    const btnDmExportZip = $("btn-dm-export-zip");
    const btnDmCopyFamily = $("btn-dm-copy-family");
    const btnDmCopyPs = $("btn-dm-copy-ps");
    const btnDmReveal = $("btn-dm-reveal");
    const btnDmDelete = $("btn-dm-delete");
    const btnDrawerWebFetch = $("btn-drawer-web-fetch");
    const btnDrawerReveal = $("btn-drawer-reveal");
    const btnDrawerDelete = $("btn-drawer-delete");
    const drawerDeleteConfirm = $("drawer-delete-confirm");
    const btnDrawerConfirmDelete = $("btn-drawer-confirm-delete");
    const btnDrawerCancelDelete = $("btn-drawer-cancel-delete");
    const drawerThumbsWrap = $("drawer-thumbs-wrap");
    const btnDrawerAddThumb = $("btn-drawer-add-thumb");
    const btnDrawerPickWeb = $("btn-drawer-pick-web");
    const drawerThumbsStrip = $("drawer-thumbs-strip");
    const drawerThumbsHint = $("drawer-thumbs-hint");
    const drawerTagsEl = $("drawer-tags");
    const drawerCaptionBox = $("drawer-caption-box");
    const drawerCaptionText = $("drawer-caption-text");
    const devOverrideLockBadge = $("dev-override-lock-badge");
    const devEditName = $("dev-edit-name");
    const devEditScript = $("dev-edit-script");
    const devEditEnClass = $("dev-edit-en-class");
    const devEditWeight = $("dev-edit-weight");
    const devEditWidth = $("dev-edit-width");
    const devEditContrast = $("dev-edit-contrast");
    const devEditStylesAr = $("dev-edit-styles-ar");
    const btnDevSaveOverride = $("btn-dev-save-override");
    const btnDevUnlockOverride = $("btn-dev-unlock-override");
    const drawerDevJson = $("drawer-dev-json");
    const drawerPresetSelect = $("drawer-preset-select");
    const btnDrawerSavePhrase = $("btn-drawer-save-phrase");
    const btnDrawerRemovePhrase = $("btn-drawer-remove-phrase");
    const btnDrawerCopyPng = $("btn-drawer-copy-png");
    const btnDrawerCopySvg = $("btn-drawer-copy-svg");
    const drawerOtFeaturesEl = $("drawer-ot-features");
    const drawerTesterText = $("drawer-tester-text");
    const drawerSizeSlider = $("drawer-size-slider");
    const drawerSizeVal = $("drawer-size-val");
    const drawerVariableAxes = $("drawer-variable-axes");
    const varAxesInstanceSelect = $("var-axes-instance-select");
    const btnVarAxesReset = $("btn-var-axes-reset");
    const btnVarAxesCopy = $("btn-var-axes-copy");
    const varAxesList = $("var-axes-list");
    const drawerWeightsList = $("drawer-weights-list");
    const drawerGlyphStatus = $("drawer-glyph-status");
    const drawerGlyphFaceTabs = $("drawer-glyph-face-tabs");
    const glyphInspectorCard = $("glyph-inspector-card");
    const giSvgWrap = $("gi-svg-wrap");
    const giName = $("gi-name");
    const giSub = $("gi-sub");
    const giFeatures = $("gi-features");
    const btnGiCopyChar = $("btn-gi-copy-char");
    const btnGiCopySvg = $("btn-gi-copy-svg");
    const glyphUnicodeCount = $("glyph-unicode-count");
    const drawerGlyphsUnicode = $("drawer-glyphs-unicode");
    const glyphFeatureCount = $("glyph-feature-count");
    const drawerGlyphsFeatures = $("drawer-glyphs-features");

    const lightboxBackdrop = $("lightbox-backdrop");
    const btnCloseLightbox = $("btn-close-lightbox");
    const lightboxImg = $("lightbox-img");

    // Telegram Modal
    const tgModal = $("tg-modal-backdrop");
    const btnCloseTgModal = $("btn-close-tg-modal");
    const tgStepCreds = $("tg-step-creds");
    const tgStepCode = $("tg-step-code");
    const tgStepPassword = $("tg-step-password");
    const tgStepChannel = $("tg-step-channel");
    const tgApiId = $("tg-api-id");
    const tgApiHash = $("tg-api-hash");
    const tgPhone = $("tg-phone");
    const tgLoginError = $("tg-login-error");
    const btnTgSendCode = $("btn-tg-send-code");
    const tgCodeInput = $("tg-code-input");
    const tgCodeError = $("tg-code-error");
    const btnTgSubmitCode = $("btn-tg-submit-code");
    const tgPasswordInput = $("tg-password-input");
    const tgPasswordHint = $("tg-password-hint");
    const tgPassError = $("tg-pass-error");
    const btnTgSubmitPass = $("btn-tg-submit-pass");
    const tgUserName = $("tg-user-name");
    const tgUserPhone = $("tg-user-phone");
    const btnTgLogout = $("btn-tg-logout");
    const tgChannelSelect = $("tg-channel-select");
    const tgChannelInput = $("tg-channel-input");
    const tgSyncDepth = $("tg-sync-depth");
    const tgChannelError = $("tg-channel-error");
    const btnTgConnectOnly = $("btn-tg-connect-only");
    const btnTgConnectAndSync = $("btn-tg-connect-and-sync");

    const proxyEnabled = $("proxy-enabled");
    const btnToggleProxyFields = $("btn-toggle-proxy-fields");
    const proxyFieldsPanel = $("proxy-fields-panel");
    const proxyLinkInput = $("proxy-link-input");
    const btnParseProxy = $("btn-parse-proxy");
    const proxyMode = $("proxy-mode");
    const proxyHost = $("proxy-host");
    const proxyPort = $("proxy-port");
    const proxySecretWrap = $("proxy-secret-wrap");
    const proxySecret = $("proxy-secret");
    const proxyUserWrap = $("proxy-user-wrap");
    const proxyUser = $("proxy-user");
    const proxyPassWrap = $("proxy-pass-wrap");
    const proxyPass = $("proxy-pass");
    const btnSaveProxy = $("btn-save-proxy");
    const btnOpenApiPortal = $("btn-open-api-portal");
    const btnFetchSoliSpirit = $("btn-fetch-solispirit");
    const soliSpiritSelect = $("solispirit-proxy-select");
    let soliSpiritProxies = [];

    // -----------------------------------------------------------------
    // HELPERS
    // -----------------------------------------------------------------
    function hasArabicChars(str) {
        return /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(str || "");
    }

    function toFileUrl(winPath) {
        if (!winPath) return "";
        if (/^(https?|file):\/\//i.test(String(winPath))) return String(winPath);
        const normalized = String(winPath).replace(/\\/g, "/").replace(/^\/+/, "");
        return encodeURI("file:///" + normalized).replace(/#/g, "%23").replace(/\?/g, "%3F");
    }

    function isTelegramFont(fam) {
        if (!fam) return false;
        return /telegram/i.test(String(fam.source || "")) || Boolean(fam.tgMessageId);
    }

    function isAllowedThumbPath(fam, tp) {
        if (!tp) return false;
        const s = String(tp);
        const low = s.toLowerCase();
        if (low.includes("generated_thumbnails")) return false;
        // Always allow live client-fetched HTTPS font promo posters
        if (/^https?:\/\//i.test(s)) return true;
        // Turn off ALL saved local thumbnails on the device EXCEPT Telegram fonts' own posters
        if (!isTelegramFont(fam)) return false;
        if (low.includes("web_thumbnails") || low.includes("vault_snapshots")) return false;
        return true;
    }

    function getFamilyThumbnails(fam) {
        const clean = (arr) => (arr || []).filter((tp) => isAllowedThumbPath(fam, tp));
        if (Array.isArray(fam.thumbnails) && fam.thumbnails.length > 0) return clean(fam.thumbnails);
        if (fam.posterPath && isAllowedThumbPath(fam, fam.posterPath)) return [fam.posterPath];
        if (fam.remoteThumbUrl && isAllowedThumbPath(fam, fam.remoteThumbUrl)) return [fam.remoteThumbUrl];
        return [];
    }

    // -----------------------------------------------------------------
    // Viewport-Only Lazy Poster Enrichment (Discover + Library + Drawer)
    // Only fetches fonts visible on screen (+260px buffer) or opened in drawer.
    // -----------------------------------------------------------------
    const posterLazyState = {
        checked: new Set(),
        queued: new Set(),
        queue: [],
        inFlight: 0,
        maxInFlight: 6,
        observer: null,
    };

    function getPosterUrlStem(u) {
        const clean = String(u || "").split("?")[0].toLowerCase();
        const file = clean.split("/").pop() || clean;
        return file
            .replace(/\.(jpg|jpeg|png|webp|gif)$/i, "")
            .replace(/@\dx$/i, "")
            .replace(/_\d+x\d+$/i, "")
            .replace(/-\d+x\d+$/i, "");
    }

    function isLikelyBwUrl(u) {
        return /\/static\/samples\//i.test(String(u || ""));
    }

    function mergeVerifiedPostersIntoFamily(fam, newUrls) {
        const existing = getFamilyThumbnails(fam);
        const colorUrls = [];
        const bwUrls = [];
        const seen = new Set();
        const add = (u) => {
            if (!u) return;
            const k = /^https?:\/\//i.test(u) ? getPosterUrlStem(u) : String(u).toLowerCase();
            if (!k || seen.has(k)) return;
            seen.add(k);
            if (isLikelyBwUrl(u)) bwUrls.push(u);
            else colorUrls.push(u);
        };
        for (const u of newUrls || []) add(u);
        for (const u of existing) add(u);
        // Prefer colorful posters exclusively; only keep B&W sample URLs if no color posters exist
        const prioritized = colorUrls.length > 0 ? colorUrls : bwUrls;
        const capped = prioritized.slice(0, 6);
        const changed =
            capped.length !== existing.length || capped.some((u, i) => u !== existing[i]);
        if (changed) {
            fam.thumbnails = capped;
            fam.posterUrls = [...capped];
        }
        return changed;
    }

    function updateCardCarouselInPlace(familyId, fam) {
        const thumbs = getFamilyThumbnails(fam);
        if (thumbs.length === 0) return;

        // Warm browser image cache for the cover poster so switching views is instant
        const preloader = new Image();
        preloader.decoding = "async";
        preloader.src = toFileUrl(thumbs[0]);

        const escId = CSS.escape(familyId);

        // 1) Update visible Discover & Library cards matching this familyId
        const cardSelector = `.discover-font-card[data-family-id="${escId}"], .font-card[data-family-id="${escId}"]`;
        document.querySelectorAll(cardSelector).forEach((card) => {
            const stage = card.querySelector(".dfc-stage, .card-stage");
            if (!stage) return;
            const isDiscover = card.classList.contains("discover-font-card");

            let img = stage.querySelector("img.dfc-thumb, img.card-poster-img");
            let curSlideIdx = 0;
            if (!img) {
                const spec = stage.querySelector(".dfc-specimen, .card-generated-specimen");
                if (spec) spec.remove();
                img = document.createElement("img");
                img.className = isDiscover ? "dfc-thumb" : "card-poster-img";
                img.loading = "lazy";
                img.decoding = "async";
                stage.insertBefore(img, stage.firstChild);
                stage.classList.add("show-live-hover");
            }
            const failedSet = new Set();
            img.onerror = () => {
                failedSet.add(curSlideIdx);
                const nextGood = thumbs.findIndex((_, i) => !failedSet.has(i));
                if (nextGood !== -1) {
                    curSlideIdx = nextGood;
                    img.src = toFileUrl(thumbs[nextGood]);
                } else {
                    img.remove();
                    stage.classList.remove("show-live-hover");
                    stage.querySelectorAll(".carousel-btn, .carousel-dots").forEach((el) => el.remove());
                }
            };
            img.src = toFileUrl(thumbs[0]);

            // Rebuild carousel arrows/dots cleanly
            stage.querySelectorAll(".carousel-btn, .carousel-dots").forEach((el) => el.remove());
            if (thumbs.length > 1) {
                const dotsWrap = document.createElement("div");
                dotsWrap.className = "carousel-dots";
                const dotEls = thumbs.map((_, dIdx) => {
                    const dot = document.createElement("span");
                    dot.className = "carousel-dot" + (dIdx === 0 ? " active" : "");
                    dotsWrap.appendChild(dot);
                    return dot;
                });
                const updateSlide = (nextIdx) => {
                    curSlideIdx = (nextIdx + thumbs.length) % thumbs.length;
                    if (!isDiscover) state.carouselIndexByFamily.set(fam.id, curSlideIdx);
                    img.src = toFileUrl(thumbs[curSlideIdx]);
                    dotEls.forEach((d, i) => d.classList.toggle("active", i === curSlideIdx));
                };
                const prevBtn = document.createElement("button");
                prevBtn.type = "button";
                prevBtn.className = "carousel-btn prev";
                prevBtn.textContent = "‹";
                prevBtn.addEventListener("mouseenter", () => stage.classList.remove("show-live-hover"));
                prevBtn.addEventListener("mouseleave", () => stage.classList.add("show-live-hover"));
                prevBtn.addEventListener("click", (ev) => { ev.stopPropagation(); updateSlide(curSlideIdx - 1); });

                const nextBtn = document.createElement("button");
                nextBtn.type = "button";
                nextBtn.className = "carousel-btn next";
                nextBtn.textContent = "›";
                nextBtn.addEventListener("mouseenter", () => stage.classList.remove("show-live-hover"));
                nextBtn.addEventListener("mouseleave", () => stage.classList.add("show-live-hover"));
                nextBtn.addEventListener("click", (ev) => { ev.stopPropagation(); updateSlide(curSlideIdx + 1); });

                stage.appendChild(prevBtn);
                stage.appendChild(nextBtn);
                stage.appendChild(dotsWrap);
            }
        });

        // 2) Update visible List / Tester Mode rows (.tester-row) in place
        document.querySelectorAll(`.tester-row[data-family-id="${escId}"]`).forEach((row) => {
            let strip = row.querySelector(".list-filmstrip");
            if (!strip) {
                strip = document.createElement("div");
                strip.className = "list-filmstrip";
                row.appendChild(strip);
            }
            strip.innerHTML = "";
            for (const tp of thumbs) {
                const wrapThumb = document.createElement("div");
                wrapThumb.className = "thumb-item-wrap";

                const thumbImg = document.createElement("img");
                thumbImg.className = "filmstrip-thumb";
                thumbImg.src = toFileUrl(tp);
                thumbImg.loading = "lazy";
                thumbImg.decoding = "async";
                thumbImg.title = "Click to zoom poster";
                thumbImg.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    openLightbox(toFileUrl(tp));
                });
                thumbImg.onerror = () => wrapThumb.remove();

                wrapThumb.appendChild(thumbImg);
                strip.appendChild(wrapThumb);
            }
        });

        // 3) Update visible Gallery Mode cards (.gallery-card) in place
        document.querySelectorAll(`.gallery-card[data-family-id="${escId}"]`).forEach((card) => {
            const wrap = card.querySelector(".gallery-img-wrap");
            if (!wrap) return;
            wrap.innerHTML = "";
            const gImg = document.createElement("img");
            gImg.src = toFileUrl(thumbs[0]);
            gImg.loading = "lazy";
            gImg.decoding = "async";
            wrap.appendChild(gImg);
        });

        // 4) Update open drawer poster strip (match by familyId OR canonicalId)
        const selFam = state.selectedFamilyId ? findKnownFamily(state.selectedFamilyId) : null;
        const isDrawerMatch =
            state.selectedFamilyId === familyId ||
            (selFam && fam.canonicalId && selFam.canonicalId === fam.canonicalId);
        if (isDrawerMatch && detailDrawer && !detailDrawer.classList.contains("hidden") && drawerThumbsStrip) {
            if (selFam && selFam !== fam) {
                selFam.thumbnails = [...thumbs];
                selFam.posterUrls = [...thumbs];
            }
            drawerThumbsStrip.innerHTML = "";
            if (drawerThumbsHint) drawerThumbsHint.classList.add("hidden");
            thumbs.forEach((tp) => {
                const wrapThumb = document.createElement("div");
                wrapThumb.className = "thumb-item-wrap";
                const dImg = document.createElement("img");
                dImg.className = "drawer-thumb-item";
                dImg.src = toFileUrl(tp);
                dImg.addEventListener("click", () => openLightbox(toFileUrl(tp)));
                dImg.onerror = () => wrapThumb.remove();
                wrapThumb.appendChild(dImg);
                drawerThumbsStrip.appendChild(wrapThumb);
            });
        }
    }

    function drainLazyPosterQueue() {
        while (posterLazyState.inFlight < posterLazyState.maxInFlight && posterLazyState.queue.length > 0) {
            const familyId = posterLazyState.queue.shift();
            posterLazyState.queued.delete(familyId);
            if (posterLazyState.checked.has(familyId)) continue;

            const fam = findKnownFamily(familyId);
            if (!fam) continue;
            posterLazyState.checked.add(familyId);
            posterLazyState.inFlight++;

            window.fontVault
                .v8FetchFontPosters({
                    canonicalId: fam.canonicalId || fam.id,
                    id: fam.id,
                    family: fam.family,
                    slug: fam.slug || fam.canonicalId || "",
                    foundry: fam.foundry || "",
                    foundryUrl: fam.foundryUrl || "",
                    script: fam.script || "",
                    fontsInUseUrl: fam.fontsInUseUrl || "",
                })
                .then((res) => {
                    if (res?.ok && Array.isArray(res.urls) && res.urls.length > 0) {
                        const changed = mergeVerifiedPostersIntoFamily(fam, res.urls);
                        if (fam.canonicalId && state.v8ByCanonicalId?.has(fam.canonicalId)) {
                            const v8Ref = state.v8ByCanonicalId.get(fam.canonicalId);
                            if (v8Ref && v8Ref !== fam) mergeVerifiedPostersIntoFamily(v8Ref, res.urls);
                        }
                        if (changed) updateCardCarouselInPlace(familyId, fam);
                    }
                })
                .catch(() => {})
                .finally(() => {
                    posterLazyState.inFlight = Math.max(0, posterLazyState.inFlight - 1);
                    drainLazyPosterQueue();
                });
        }
    }

    function queueLazyPosterFetch(familyId, highPriority = false) {
        if (!familyId || !window.fontVault?.v8FetchFontPosters) return;
        if (posterLazyState.checked.has(familyId) || posterLazyState.queued.has(familyId)) return;
        const fam = findKnownFamily(familyId);
        if (!fam || isIconOrSymbolFont(fam)) return;

        // Preserve Telegram fonts' own posters without mixing remote fetches;
        // for all other fonts, enrich when fewer than 2 promo posters exist.
        const curThumbs = getFamilyThumbnails(fam);
        if ((isTelegramFont(fam) && curThumbs.length >= 1) || curThumbs.length >= 2) {
            posterLazyState.checked.add(familyId);
            return;
        }

        posterLazyState.queued.add(familyId);
        if (highPriority) {
            posterLazyState.queue.unshift(familyId);
        } else {
            posterLazyState.queue.push(familyId);
            // Keep queue bounded so fast scrolling only prioritizes the latest visible items
            // Keep queue generous so more visible & nearby fonts load concurrently without waiting
            if (posterLazyState.queue.length > 80) {
                const dropped = posterLazyState.queue.shift();
                if (dropped) posterLazyState.queued.delete(dropped);
            }
        }
        drainLazyPosterQueue();
    }

    function getPosterLazyObserver() {
        if (posterLazyState.observer || typeof IntersectionObserver === "undefined") {
            return posterLazyState.observer;
        }
        posterLazyState.observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (!entry.isIntersecting) continue;
                    const el = entry.target;
                    const fid = el.dataset.familyId;
                    posterLazyState.observer.unobserve(el);
                    if (fid) queueLazyPosterFetch(fid, false);
                }
            },
            {
                // Pre-fetch visible cards plus a generous 900px buffer outside the viewport
                rootMargin: "900px 900px",
                threshold: 0.01,
            }
        );
        return posterLazyState.observer;
    }

    function observeCardForLazyPosters(cardEl, familyId) {
        if (!cardEl || !familyId || !window.fontVault?.v8FetchFontPosters) return;
        const obs = getPosterLazyObserver();
        if (!obs) return;
        obs.observe(cardEl);
    }

    function showToast(msg, type = "info", opts = null) {
        const container = $("toast-container");
        const el = document.createElement("div");
        el.className = `toast ${type}`;
        const span = document.createElement("span");
        span.textContent = msg;
        el.appendChild(span);
        if (opts && opts.actionLabel && typeof opts.onAction === "function") {
            const act = document.createElement("button");
            act.type = "button";
            act.className = "toast-action-btn";
            act.textContent = opts.actionLabel;
            act.addEventListener("click", () => {
                opts.onAction();
                el.remove();
            });
            el.appendChild(act);
        }
        container.appendChild(el);
        setTimeout(() => {
            el.style.opacity = "0";
            el.style.transition = "opacity 0.2s";
            setTimeout(() => el.remove(), 220);
        }, opts?.actionLabel ? 5500 : 3800);
    }

    function openLightbox(srcUrl) {
        if (!srcUrl) return;
        lightboxImg.src = srcUrl;
        lightboxBackdrop.classList.remove("hidden");
    }

    btnCloseLightbox.addEventListener("click", () => lightboxBackdrop.classList.add("hidden"));
    lightboxBackdrop.addEventListener("click", (ev) => {
        if (ev.target === lightboxBackdrop) lightboxBackdrop.classList.add("hidden");
    });

    const FONT_STYLE_NODE_MAP = new Map();

    function ensureFontFaceLoaded(face, familyName, opts = {}) {
        const psKey = (face?.ps || familyName || "font").replace(/[^a-zA-Z0-9_-]/g, "_");
        const isVar = Boolean(opts?.isVariable || face?.isVariable || face?.variableAxes?.length > 0);
        const alias = `VaultFace_${psKey}`;
        if (!state.registeredVariableFonts) state.registeredVariableFonts = new Set();
        const needsVarUpgrade = isVar && !state.registeredVariableFonts.has(alias);
        if (state.registeredFonts.has(alias) && !needsVarUpgrade) return alias;
        state.registeredFonts.add(alias);
        if (isVar) state.registeredVariableFonts.add(alias);

        let rule = "";
        if (face?.file_path) {
            const url = toFileUrl(face.file_path);
            const isWoff2 = /\.woff2(\?.*)?$/i.test(url);
            const fmt = isWoff2 ? ' format("woff2")' : "";
            const extraVar = isVar ? " font-weight: 100 900; font-stretch: 50% 200%;" : "";
            rule = `@font-face { font-family: "${alias}"; src: url("${url}")${fmt};${extraVar} font-display: swap; }\n`;
        } else if (face?.previewUrl) {
            const fmt = face.previewFormat ? ` format("${face.previewFormat}")` : "";
            rule = `@font-face { font-family: "${alias}"; src: url("${face.previewUrl}")${fmt}; font-display: swap; }\n`;
        }
        if (rule) {
            let styleNode = FONT_STYLE_NODE_MAP.get(alias);
            if (!styleNode) {
                styleNode = document.createElement("style");
                styleNode.dataset.alias = alias;
                fontFacesEl.appendChild(styleNode);
                FONT_STYLE_NODE_MAP.set(alias, styleNode);
            }
            // Replace rule in-place so upgrading a face to Variable takes effect immediately in Chromium
            styleNode.textContent = rule;
        }
        return alias;
    }

    function getPrimaryFace(fam) {
        if (!fam.faces || fam.faces.length === 0) return null;
        return (
            fam.faces.find((f) => /^(regular|roman|normal|book|medium)$/i.test(f.style)) ||
            fam.faces[0]
        );
    }

    const WIDTH_STOPS = ["", "condensed", "normal", "extended"];
    const CONTRAST_STOPS = ["", "low", "medium", "high"];

    function getDisplayFace(fam) {
        const faces = fam.faces || [];
        if (faces.length === 0) return { face: null, styleBadge: "" };
        if (faces.length === 1) return { face: faces[0], styleBadge: "" };

        const weightActive = state.weightMin > 100 || state.weightMax < 900;
        const widthActive = state.widthMin > 1 || state.widthMax < 3;
        const contrastActive = state.contrastMin > 1 || state.contrastMax < 3;

        if (!weightActive && !widthActive && !contrastActive) {
            return { face: getPrimaryFace(fam), styleBadge: "" };
        }

        let pool = faces;
        if (widthActive) {
            const allowedWidths = new Set(WIDTH_STOPS.slice(state.widthMin, state.widthMax + 1));
            const wMatches = pool.filter((f) => {
                const wp = f.widthProportion || "normal";
                if (allowedWidths.has(wp)) return true;
                const st = f.style || "";
                if (allowedWidths.has("condensed") && /cond|narrow|compress/i.test(st)) return true;
                if (allowedWidths.has("extended") && /ext|wide|expand/i.test(st)) return true;
                return allowedWidths.has("normal") && /normal|regular|medium/i.test(st);
            });
            if (wMatches.length > 0) pool = wMatches;
        }
        if (contrastActive) {
            const allowedContrasts = new Set(CONTRAST_STOPS.slice(state.contrastMin, state.contrastMax + 1));
            const cMatches = pool.filter((f) => allowedContrasts.has(f.contrast || fam.contrast || "medium"));
            if (cMatches.length > 0) pool = cMatches;
        }

        let chosen = pool[0];
        if (weightActive) {
            const targetW = (state.weightMin + state.weightMax) / 2;
            const inRange = pool.filter((f) => {
                const w = f.opticalWeight || f.weightClass || 400;
                return w >= state.weightMin && w <= state.weightMax;
            });
            const candidates = inRange.length > 0 ? inRange : pool;
            const styleBonus = (styleStr) => {
                const st = (styleStr || "").toLowerCase();
                if (targetW >= 850 && /black|heavy|ultra/i.test(st)) return -60;
                if (targetW >= 650 && targetW < 850 && /bold/i.test(st) && !/semi|demi|extra/i.test(st)) return -50;
                if (targetW >= 450 && targetW < 600 && /medium/i.test(st)) return -50;
                if (targetW >= 350 && targetW < 450 && /regular|normal|book|roman/i.test(st)) return -50;
                if (targetW >= 250 && targetW < 350 && /light/i.test(st) && !/extra|ultra/i.test(st)) return -50;
                if (targetW <= 250 && /thin|hairline|extralight|ultralight/i.test(st)) return -60;
                return 0;
            };
            chosen = candidates.slice().sort((a, b) => {
                const wa = a.weightClass || a.opticalWeight || 400;
                const wb = b.weightClass || b.opticalWeight || 400;
                const da = Math.abs(wa - targetW) + styleBonus(a.style);
                const db = Math.abs(wb - targetW) + styleBonus(b.style);
                return da - db;
            })[0];
        } else {
            chosen =
                pool.find((f) => /^(regular|roman|normal|book|medium)$/i.test(f.style)) || pool[0];
        }

        return {
            face: chosen,
            styleBadge: chosen?.style || "",
        };
    }

    function isFamilyActivated(fam) {
        const rec = state.activationMap[(fam.family || "").toLowerCase()];
        return Boolean(rec && rec.activePostscripts && rec.activePostscripts.length > 0);
    }

    function isFaceActivated(fam, ps) {
        const rec = state.activationMap[(fam.family || "").toLowerCase()];
        return Boolean(rec && rec.activePostscripts && rec.activePostscripts.includes(ps));
    }

    function isIconOrSymbolFont(fam) {
        if (!fam) return false;
        if (fam.isIconFont || fam.script === "SYM") return true;
        const cats = fam.styleTokens instanceof Set
            ? fam.styleTokens
            : new Set((fam.categories || fam.styles || []).map((c) => String(c).toLowerCase()));
        if (cats.has("icon") || cats.has("icons") || cats.has("dingbat") || cats.has("dingbats") || cats.has("symbol") || cats.has("symbols") || cats.has("ornament") || cats.has("ornaments")) {
            return true;
        }
        const name = String(fam.family || "").toLowerCase();
        return /\b(icons?|dingbats?|ornaments?|symbols?|emojis?|glyphicons?|webdings|wingdings|font\s*awesome|material\s*icons|feather\s*icons|lucide|ionicons|bootstrap\s*icons|phosphor)\b/i.test(name);
    }

    function getSampleForFont(fam, userText) {
        const trimmed = (userText || "").trim();
        if (isIconOrSymbolFont(fam)) {
            const symList = fam.glyphSample?.sym;
            if (Array.isArray(symList) && symList.length > 0) {
                return symList.slice(0, 14).join(" ");
            }
            const enList = fam.glyphSample?.en;
            if (Array.isArray(enList) && enList.length > 0) {
                return enList.slice(0, 18).join(" ");
            }
            return "★ ♥ ● ▲ ■ A B C D E a b c 1 2 3";
        }
        if (!trimmed) {
            return fam.supports_arabic ? DEFAULT_AR_SAMPLE : DEFAULT_EN_SAMPLE;
        }
        if (!hasArabicChars(trimmed) && fam.script === "AR") return DEFAULT_AR_SAMPLE;
        if (hasArabicChars(trimmed) && fam.script === "EN") return DEFAULT_EN_SAMPLE;
        return trimmed;
    }

    function getSampleFallbackInfo(fam, userText) {
        const trimmed = (userText || "").trim();
        if (!trimmed || isIconOrSymbolFont(fam)) return "";
        if (!hasArabicChars(trimmed) && fam.script === "AR") return "AR glyphs only";
        if (hasArabicChars(trimmed) && fam.script === "EN") return "EN glyphs only";
        return "";
    }

    // -----------------------------------------------------------------
    // PIN TO COMPARE & RIGHT-CLICK CARD CONTEXT MENU
    // -----------------------------------------------------------------
    function updateCompareBar() {
        if (!compareBar) return;
        const pinnedFams = state.families.filter((f) => state.pinnedIds.has(f.id));
        if (pinnedFams.length === 0) {
            compareBar.classList.add("hidden");
            if (btnMergePinned) btnMergePinned.classList.add("hidden");
            return;
        }
        compareBar.classList.remove("hidden");
        compareCountLabel.textContent = `${pinnedFams.length} ${pinnedFams.length === 1 ? "font pinned" : "fonts pinned"}`;
        compareNamesPreview.textContent = pinnedFams.map((f) => f.family).slice(0, 5).join(" · ");
        if (btnMergePinned) {
            btnMergePinned.classList.toggle("hidden", pinnedFams.length < 2);
        }
    }

    if (btnMergePinned) {
        btnMergePinned.addEventListener("click", async () => {
            const pinnedIds = Array.from(state.pinnedIds);
            if (pinnedIds.length < 2 || !window.fontVault.mergeFamilies) return;
            const [targetId, ...sourceIds] = pinnedIds;
            const res = await window.fontVault.mergeFamilies(targetId, sourceIds);
            if (res && res.ok) {
                state.families = res.families || state.families;
                state.pinnedIds = new Set([targetId]);
                updateCompareBar();
                renderMainViewport();
                showToast(`Merged ${pinnedIds.length} styles into "${res.mergedFamily?.family || "family"}" ✓`, "success");
                openDetailDrawer(targetId);
            } else {
                showToast(res?.error || "Could not merge selected fonts", "error");
            }
        });
    }

    function togglePinFamily(familyId) {
        if (state.pinnedIds.has(familyId)) state.pinnedIds.delete(familyId);
        else state.pinnedIds.add(familyId);
        updateCompareBar();
        renderMainViewport();
        if (!compareModal.classList.contains("hidden")) renderCompareModalList();
    }

    function renderCompareModalList() {
        if (!compareRowsList) return;
        const pinnedFams = state.families.filter((f) => state.pinnedIds.has(f.id));
        compareRowsList.innerHTML = "";
        if (pinnedFams.length === 0) {
            compareModal.classList.add("hidden");
            return;
        }
        const customTxt = compareTesterText.value || state.testerText;
        for (const fam of pinnedFams) {
            const { face } = getDisplayFace(fam);
            const alias = ensureFontFaceLoaded(face, fam.family, { isVariable: Boolean(fam.capabilities?.isVariable || fam.variableAxes?.length) });
            const active = isFamilyActivated(fam);
            const sample = getSampleForFont(fam, customTxt);
            const isRtl = hasArabicChars(sample);

            const item = document.createElement("div");
            item.className = "compare-row-item";

            const top = document.createElement("div");
            top.className = "compare-row-top";
            const titleWrap = document.createElement("div");
            titleWrap.innerHTML = `<strong></strong> <span class="subtle-tag"></span>`;
            titleWrap.querySelector("strong").textContent = fam.family;
            titleWrap.querySelector("span").textContent = fam.script || "AR";

            const acts = document.createElement("div");
            acts.style.display = "flex";
            acts.style.gap = "6px";
            const actBtn = document.createElement("button");
            actBtn.className = "btn-activate" + (active ? " is-active" : "");
            actBtn.textContent = active ? "✓ Active in Adobe" : "Activate";
            actBtn.addEventListener("click", () => toggleFamilyActivation(fam));
            const unpinBtn = document.createElement("button");
            unpinBtn.className = "btn-outline btn-xs";
            unpinBtn.textContent = "Unpin";
            unpinBtn.addEventListener("click", () => togglePinFamily(fam.id));
            acts.appendChild(actBtn);
            acts.appendChild(unpinBtn);
            top.appendChild(titleWrap);
            top.appendChild(acts);

            const spec = document.createElement("div");
            spec.className = "compare-row-sample";
            spec.style.fontFamily = `"${alias}", sans-serif`;
            spec.dir = isRtl ? "rtl" : "ltr";
            spec.style.textAlign = isRtl ? "right" : "left";
            spec.textContent = sample;

            item.appendChild(top);
            item.appendChild(spec);
            compareRowsList.appendChild(item);
        }
    }

    let ctxTargetFamily = null;
    function hideCardContextMenu() {
        if (cardContextMenu) cardContextMenu.classList.add("hidden");
    }

    function attachCardContextMenu(el, fam) {
        el.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            if (!cardContextMenu) return;
            ctxTargetFamily = fam;
            const active = isFamilyActivated(fam);
            const pinned = state.pinnedIds.has(fam.id);
            ctxActivate.textContent = active ? "✓ Deactivate in Adobe" : "Activate in Adobe";
            ctxPinCompare.textContent = pinned ? "★ Unpin from Compare" : "☆ Pin to Compare";
            cardContextMenu.classList.remove("hidden");
            const mw = cardContextMenu.offsetWidth || 210;
            const mh = cardContextMenu.offsetHeight || 220;
            const x = Math.min(ev.clientX, window.innerWidth - mw - 10);
            const y = Math.min(ev.clientY, window.innerHeight - mh - 10);
            cardContextMenu.style.left = `${Math.max(8, x)}px`;
            cardContextMenu.style.top = `${Math.max(8, y)}px`;
        });
    }

    // -----------------------------------------------------------------
    // USER MODE vs DEVELOPER MODE
    // -----------------------------------------------------------------
    function applyAppMode(mode) {
        state.appMode = mode === "developer" ? "developer" : "user";
        document.documentElement.setAttribute("data-mode", state.appMode);
        document.body.classList.toggle("dev-mode", state.appMode === "developer");
        try { window.localStorage.setItem("afv_mode", state.appMode); } catch {}
        btnModeUser.classList.toggle("active", state.appMode === "user");
        btnModeDev.classList.toggle("active", state.appMode === "developer");
        updateCounters();
        if (state.selectedFamilyId) openDetailDrawer(state.selectedFamilyId);
    }

    btnModeUser.addEventListener("click", async () => {
        applyAppMode("user");
        await window.fontVault.setAppMode("user");
    });

    btnModeDev.addEventListener("click", async () => {
        applyAppMode("developer");
        await window.fontVault.setAppMode("developer");
    });

    // -----------------------------------------------------------------
    // FILTERING & SORTING
    // -----------------------------------------------------------------
    function isSystemDefaultFont(fam) {
        return fam && fam.systemOrigin === "windows" && fam.source === "system";
    }

    function buildSearchStr(fam) {
        return [
            fam.family,
            fam.postscript,
            fam.foundry,
            fam.designer,
            fam.caption,
            ...(fam.tags || []),
            ...(fam.styles || []).map((s) => STYLE_LABELS[s] || s),
        ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
    }

    function normalizeFamilyMatchKey(name) {
        return String(name || "").trim().toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
    }

    function rebuildUnifiedPool() {
        const merged = [];
        const seenCid = new Set();
        const seenName = new Set();
        const langMap = new Map();
        const foundryMap = new Map();
        const tagMap = new Map();

        if (!state.v8ByNormName) state.v8ByNormName = new Map();
        for (const vf of state.v8Families || []) {
            if (!vf) continue;
            const k = normalizeFamilyMatchKey(vf.family);
            if (k && !state.v8ByNormName.has(k)) state.v8ByNormName.set(k, vf);
        }

        const recordMeta = (fam) => {
            if (!fam || isIconOrSymbolFont(fam)) return;
            if (state.hideSystemDefaultFonts && isSystemDefaultFont(fam)) return;
            if (fam.foundry) foundryMap.set(fam.foundry, (foundryMap.get(fam.foundry) || 0) + 1);
            for (const lg of getFamilyLanguages(fam)) langMap.set(lg, (langMap.get(lg) || 0) + 1);
            for (const tg of fam.tags || []) tagMap.set(tg, (tagMap.get(tg) || 0) + 1);
        };

        for (const lf of state.families || []) {
            const cid = lf.canonicalId || "";
            const norm = normalizeFamilyMatchKey(lf.family);
            const v8Match = (cid && state.v8ByCanonicalId.get(cid)) || (norm && state.v8ByNormName.get(norm)) || null;
            const mergedThumbs = Array.from(
                new Set([...getFamilyThumbnails(lf), ...(v8Match ? getFamilyThumbnails(v8Match) : [])].filter(Boolean))
            );
            const enriched = v8Match
                ? {
                      ...v8Match,
                      ...lf,
                      canonicalId: lf.canonicalId || v8Match.canonicalId,
                      slug: lf.slug || v8Match.slug,
                      isSnapshotCatalog: true,
                      thumbnails: mergedThumbs,
                      mirrors: lf.mirrors || v8Match.mirrors,
                      popularity: lf.popularity || v8Match.popularity,
                      fontsInUseCount: lf.fontsInUseCount ?? v8Match.fontsInUseCount ?? 0,
                      fontsInUseUrl: lf.fontsInUseUrl || v8Match.fontsInUseUrl || "",
                      behanceUrl: lf.behanceUrl || v8Match.behanceUrl || "",
                      verifiedFoundry: lf.verifiedFoundry ?? v8Match.verifiedFoundry ?? false,
                      foundryTier: lf.foundryTier ?? v8Match.foundryTier ?? 0,
                      xHeight: lf.xHeight || v8Match.xHeight || 0,
                      contrastNum: lf.contrastNum || v8Match.contrastNum || 0,
                      features: Array.from(new Set([...(lf.features || []), ...(v8Match.features || [])])),
                      tags: Array.from(new Set([...(lf.tags || []), ...(v8Match.tags || [])])),
                      isColor: Boolean(lf.isColor || v8Match.isColor),
                      capsOnly: Boolean(lf.capsOnly || v8Match.capsOnly),
                      stylesCount: lf.faces?.length || v8Match.stylesCount || 1,
                  }
                : lf;
            if (!enriched._searchStr) enriched._searchStr = buildSearchStr(enriched);
            if (enriched.canonicalId) seenCid.add(enriched.canonicalId);
            if (norm) seenName.add(norm);
            merged.push(enriched);
            recordMeta(enriched);
        }

        for (const vf of state.v8Families || []) {
            const cid = vf.canonicalId || "";
            const norm = normalizeFamilyMatchKey(vf.family);
            if ((cid && seenCid.has(cid)) || (norm && seenName.has(norm))) continue;
            if (!vf._searchStr) vf._searchStr = buildSearchStr(vf);
            merged.push(vf);
            recordMeta(vf);
        }

        state.unifiedPool = merged;
        state._cachedLangEntries = Array.from(langMap.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        state._cachedFoundryEntries = Array.from(foundryMap.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        state._cachedTagEntries = Array.from(tagMap.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    }

    function getFilteredFamilies() {
        const q = state.searchQuery.trim().toLowerCase();
        const isExpWeb = state.scope === "exp_web";
        const activeExpSources = isExpWeb ? state.expSources : null;
        const includesFontsHub = isExpWeb && activeExpSources.has("fontshub");
        const basePool = isExpWeb
            ? (state.expFamilies || []).filter((f) => activeExpSources.has(f.source))
            : state.scope === "web_catalog"
              ? (state.v8Families || [])
              : state.scope === "vault"
                ? state.families
                : state.unifiedPool.length > 0
                  ? state.unifiedPool
                  : state.families;

        let packIdSet = null;
        if (state.activePackId) {
            const pack = (state.v8Popularity?.packs || []).find((p) => p.id === state.activePackId);
            if (pack && Array.isArray(pack.fontIds)) {
                packIdSet = new Set(pack.fontIds.map(String));
            }
        }

        const list = basePool.filter((fam) => {
            const isIcon = isIconOrSymbolFont(fam);
            if (isExpWeb) {
                if (includesFontsHub && state.expCatFilter !== "ALL") {
                    if (fam.source === "fontshub") {
                        if (state.expCatFilter === "arabic") {
                            if (fam.expCategory !== "arabic" && fam.supports_arabic !== true) return false;
                        } else if (fam.expCategory !== state.expCatFilter) {
                            return false;
                        }
                    } else if (fam.source === "fondfont" && state.expCatFilter === "arabic") {
                        if (fam.supports_arabic !== true) return false;
                    }
                }
            } else if (state.scope === "icons") {
                if (!isIcon) return false;
            } else {
                // Exclude icon/symbol fonts completely from all normal scopes & filtration
                if (isIcon) return false;
                if (state.hideSystemDefaultFonts && isSystemDefaultFont(fam)) return false;
                if (state.scope === "activated" && !isFamilyActivated(fam)) return false;
                if (state.scope === "system" && !fam.isSystemInstalled) return false;
                if (state.scope === "recent" && fam.source === "local" && !fam.messageId) return false;
            }
            if (packIdSet) {
                const cid = fam.canonicalId || String(fam.id || "").replace(/^v8_/, "");
                if (!packIdSet.has(cid) && !packIdSet.has(fam.slug || "")) return false;
            }
            if (state.activeCollectionId) {
                const col = (state.collections || []).find((c) => c.id === state.activeCollectionId);
                if (col && (!Array.isArray(col.familyIds) || !col.familyIds.includes(fam.id))) return false;
            }
            if (state.onlyMissingThumbIds && state.onlyMissingThumbIds.size > 0 && !state.onlyMissingThumbIds.has(fam.id)) {
                return false;
            }
            if (state.activeFoundryPage) {
                if ((fam.foundry || "").toLowerCase() !== state.activeFoundryPage.toLowerCase()) return false;
            } else if (state.selectedFoundries && state.selectedFoundries.size > 0) {
                if (!fam.foundry || !state.selectedFoundries.has(fam.foundry)) return false;
            }
            if (state.verifiedFoundryOnly && !fam.verifiedFoundry && Number(fam.foundryTier || 0) < 3) return false;
            if (state.fiuFeaturedOnly && !(fam.fontsInUseCount > 0)) return false;

            const filteringArabic =
                state.scriptFilter === "AR" ||
                state.scriptFilter === "AR/EN" ||
                (includesFontsHub && state.expCatFilter === "arabic");
            if (filteringArabic) {
                if (fam.fauxArabicRejected === true || fam.supports_arabic === false) return false;
                if (fam.source === "fondfont" && fam.expStatus !== "downloaded" && !fam.expScriptVerified) return false;
                if (fam.source === "fontshub" && fam.expStatus !== "downloaded" && !fam.expScriptVerified) return false;
            }

            if (state.selectedLanguages && state.selectedLanguages.size > 0) {
                const fLangs = getFamilyLanguages(fam);
                let anyLang = false;
                for (const lg of state.selectedLanguages) {
                    if (lg === "Arabic" && (fam.fauxArabicRejected === true || fam.supports_arabic === false)) continue;
                    if (fLangs.includes(lg)) { anyLang = true; break; }
                }
                if (!anyLang) return false;
            }

            if (state.scriptFilter !== "ALL" && fam.script !== state.scriptFilter) return false;

            if (state.weightMin > 100 || state.weightMax < 900) {
                if (fam.weightMin != null && fam.weightMax != null && !fam.downloaded && !fam.faces?.some((f) => f.file_path && !/^https?:/i.test(f.file_path))) {
                    if (fam.weightMax < state.weightMin || fam.weightMin > state.weightMax) return false;
                } else {
                    const faces = fam.faces && fam.faces.length ? fam.faces : [{ weightClass: fam.weightClass || 400, opticalWeight: fam.opticalWeight }];
                    const matchW = faces.some((f) => {
                        const w = f.opticalWeight || f.weightClass || fam.opticalWeight || 400;
                        return w >= state.weightMin && w <= state.weightMax;
                    });
                    if (!matchW) return false;
                }
            }

            if (state.contrastMin > 1 || state.contrastMax < 3) {
                const allowedC = CONTRAST_STOPS.slice(state.contrastMin, state.contrastMax + 1);
                if (!allowedC.includes(fam.contrast || "medium")) return false;
            }
            if (state.widthMin > 1 || state.widthMax < 3) {
                const allowedW = WIDTH_STOPS.slice(state.widthMin, state.widthMax + 1);
                if (!allowedW.includes(fam.widthProportion || "normal")) return false;
            }
            if (state.xHeightMin > 1 || state.xHeightMax < 3) {
                const xh = Number(fam.xHeight || 0);
                if (!xh || xh < state.xHeightMin || xh > state.xHeightMax) return false;
            }
            if (state.caseFilter === "upright" && fam.hasItalic && Number(fam.stylesCount || 1) === 1) return false;
            if (state.caseFilter === "italic" && !fam.hasItalic && !fam.capabilities?.hasItalic) return false;
            if (state.caseFilter === "caps" && !fam.capsOnly) return false;

            if (state.familySizeFilter !== "all") {
                const sc = Number(fam.stylesCount || fam.faces?.length || 1);
                if (state.familySizeFilter === "1-3" && (sc < 1 || sc > 3)) return false;
                if (state.familySizeFilter === "4-10" && (sc < 4 || sc > 10)) return false;
                if (state.familySizeFilter === "11+" && sc < 11) return false;
            }

            if (state.styleFilters.size > 0) {
                const famStyles = Array.isArray(fam.styles) ? fam.styles : [];
                let anyMatch = false;
                for (const s of state.styleFilters) {
                    if (famStyles.includes(s)) { anyMatch = true; break; }
                }
                if (!anyMatch) return false;
            }

            if (state.selectedTags.size > 0) {
                const famTags = Array.isArray(fam.tags) ? fam.tags : [];
                let anyTag = false;
                for (const t of state.selectedTags) {
                    if (famTags.includes(t)) { anyTag = true; break; }
                }
                if (!anyTag) return false;
            }

            if (state.selectedOtFeatures.size > 0) {
                const famFeats = Array.isArray(fam.features) ? fam.features : [];
                for (const ft of state.selectedOtFeatures) {
                    if (!famFeats.includes(ft)) return false;
                }
            }

            const caps = fam.capabilities || {};
            if (state.capItalic && !caps.hasItalic && !fam.hasItalic) return false;
            if ((state.capVariable || state.techVariable) && !caps.isVariable && !fam.isVariable) return false;
            if (state.techColor && !fam.isColor) return false;
            if (state.capTashkeel && !caps.supportsTashkeel) return false;
            if (state.capIndic && !caps.supportsArabicIndicNumerals) return false;

            if (q) {
                const hay = fam._searchStr || buildSearchStr(fam);
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        list.sort((a, b) => {
            if (state.sortBy === "name") return (a.family || "").localeCompare(b.family || "");
            if (state.sortBy === "weights") return (b.stylesCount || b.faces?.length || 0) - (a.stylesCount || a.faces?.length || 0);
            if (state.sortBy === "fontsinuse") {
                return (b.fontsInUseCount || 0) - (a.fontsInUseCount || 0) || (b.popularity?.score || 0) - (a.popularity?.score || 0);
            }
            if (state.sortBy === "trending") {
                return (b.popularity?.trendingScore || 0) - (a.popularity?.trendingScore || 0) || (b.popularity?.score || 0) - (a.popularity?.score || 0);
            }
            if (state.sortBy === "newest") {
                return (b.messageId || 0) - (a.messageId || 0) || String(b.addedAt || "").localeCompare(String(a.addedAt || ""));
            }
            // "recent" / Featured: verified popularity + showcase posters first
            const popDiff = (b.popularity?.score || 0) - (a.popularity?.score || 0);
            if (popDiff !== 0) return popDiff;
            const aThumb = getFamilyThumbnails(a).length > 0 ? 2 : a.remoteThumbUrl ? 1 : 0;
            const bThumb = getFamilyThumbnails(b).length > 0 ? 2 : b.remoteThumbUrl ? 1 : 0;
            if (bThumb !== aThumb) return bThumb - aThumb;
            return (b.messageId || 0) - (a.messageId || 0) || String(b.syncedAt || b.addedAt || "").localeCompare(String(a.syncedAt || a.addedAt || ""));
        });

        return list;
    }

    function updateDualRangeUI() {
        const minV = state.weightMin;
        const maxV = state.weightMax;
        weightMinSlider.value = String(minV);
        weightMaxSlider.value = String(maxV);
        weightRangeLabel.textContent = minV === maxV ? `${minV}` : `${minV} – ${maxV}`;
        dualRangeFill.style.left = `${((minV - 100) / 800) * 100}%`;
        dualRangeFill.style.right = `${100 - ((maxV - 100) / 800) * 100}%`;

        document.querySelectorAll(".weight-pill").forEach((b) => {
            const w = Number(b.dataset.w);
            b.classList.toggle("active", minV === w && maxV === w);
        });

        // Width range (1..3)
        if (widthMinSlider && widthMaxSlider) {
            const wMin = state.widthMin;
            const wMax = state.widthMax;
            widthMinSlider.value = String(wMin);
            widthMaxSlider.value = String(wMax);
            const capNames = ["", "Condensed", "Normal", "Extended"];
            widthRangeLabel.textContent =
                wMin === 1 && wMax === 3
                    ? "All"
                    : wMin === wMax
                        ? capNames[wMin]
                        : `${capNames[wMin]} – ${capNames[wMax]}`;
            widthRangeFill.style.left = `${((wMin - 1) / 2) * 100}%`;
            widthRangeFill.style.right = `${100 - ((wMax - 1) / 2) * 100}%`;
            document.querySelectorAll(".width-glyph-btn").forEach((b) => {
                const v = Number(b.dataset.widthVal);
                b.classList.toggle("active", wMin === v && wMax === v);
            });
        }

        // Contrast range (1..3)
        if (contrastMinSlider && contrastMaxSlider) {
            const cMin = state.contrastMin;
            const cMax = state.contrastMax;
            contrastMinSlider.value = String(cMin);
            contrastMaxSlider.value = String(cMax);
            const cNames = ["", "Low", "Medium", "High"];
            contrastRangeLabel.textContent =
                cMin === 1 && cMax === 3
                    ? "All"
                    : cMin === cMax
                        ? cNames[cMin]
                        : `${cNames[cMin]} – ${cNames[cMax]}`;
            contrastRangeFill.style.left = `${((cMin - 1) / 2) * 100}%`;
            contrastRangeFill.style.right = `${100 - ((cMax - 1) / 2) * 100}%`;
            document.querySelectorAll(".contrast-glyph-btn").forEach((b) => {
                const v = Number(b.dataset.contrastVal);
                b.classList.toggle("active", cMin === v && cMax === v);
            });
        }

        // X-Height range (1..3)
        if (xHeightMinSlider && xHeightMaxSlider) {
            const xMin = state.xHeightMin;
            const xMax = state.xHeightMax;
            xHeightMinSlider.value = String(xMin);
            xHeightMaxSlider.value = String(xMax);
            const xNames = ["", "Low", "Medium", "Tall"];
            xHeightRangeLabel.textContent =
                xMin === 1 && xMax === 3
                    ? "All"
                    : xMin === xMax
                        ? xNames[xMin]
                        : `${xNames[xMin]} – ${xNames[xMax]}`;
            xHeightRangeFill.style.left = `${((xMin - 1) / 2) * 100}%`;
            xHeightRangeFill.style.right = `${100 - ((xMax - 1) / 2) * 100}%`;
        }
    }

    const VERIFIED_AR_CACHE = new Map();

    /**
     * Strict runtime glyph validator: verifies an Arabic font renders connected
     * monochrome calligraphy (rejects COLR/SVG color glyphs, broken Unicode maps,
     * disconnected Arabic glyphs like "د  ا", and undersized fonts).
     */
    async function verifyArabicSpecimenFont(fontAlias, sampleWord) {
        const key = `${fontAlias}::${sampleWord}`;
        if (VERIFIED_AR_CACHE.has(key)) return VERIFIED_AR_CACHE.get(key);

        let ok = false;
        try {
            await document.fonts.load(`24px "${fontAlias}"`, sampleWord);
            const canvas = document.createElement("canvas");
            canvas.width = 220;
            canvas.height = 68;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });

            // 1) Draw connected word in pure black
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = "#000000";
            ctx.direction = "rtl";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.font = `24px "${fontAlias}", sans-serif`;
            const connectedW = ctx.measureText(sampleWord).width;
            ctx.fillText(sampleWord, canvas.width / 2, canvas.height / 2);

            const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            let minX = canvas.width, maxX = -1, minY = canvas.height, maxY = -1;
            let inkCount = 0;
            let coloredPixels = 0;

            for (let y = 0; y < canvas.height; y++) {
                for (let x = 0; x < canvas.width; x++) {
                    const idx = (y * canvas.width + x) * 4;
                    const a = img[idx + 3];
                    if (a < 28) continue;
                    inkCount++;
                    const r = img[idx], g = img[idx + 1], b = img[idx + 2];
                    if (Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b)) > 16) {
                        coloredPixels++;
                    }
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }

            // 2) Draw disconnected spaced characters for cursive-joining check
            const isolatedWord = Array.from(sampleWord).join(" ");
            const isolatedW = ctx.measureText(isolatedWord).width;

            // 3) Check ink bounding box proportions and strict monochrome
            const boxW = maxX - minX + 1;
            const boxH = maxY - minY + 1;
            const allCharsSupported = Array.from(sampleWord).every((ch) => ctx.measureText(ch).width >= 3);

            ok =
                coloredPixels === 0 &&
                inkCount >= 70 &&
                allCharsSupported &&
                boxW >= 18 &&
                boxH >= 11 &&
                boxH <= 54 &&
                connectedW >= 16 &&
                isolatedW > 0 &&
                connectedW <= isolatedW * 0.86;
        } catch {
            ok = false;
        }
        VERIFIED_AR_CACHE.set(key, ok);
        return ok;
    }

    async function applyRepresentativeStyleCardFonts() {
        const STYLE_NAME_HINTS = {
            kufic: /kuf[iy]|كوفي/i,
            naskh: /naskh|نسخ|traditional|arabic typesetting/i,
            ruqaa: /ruqaa|reqaa|رقعة|andalus/i,
            diwani: /diwani|ديواني|aldhabi/i,
            thuluth: /thuluth|ثلث/i,
            handwritten: /freehand|hand|brush|majalla|حر/i,
            geometric: /geometr|frutiger|cairo|tajawal|هندسي/i,
            display: /display|poster|black|advert|عناوين/i,
            editorial: /editor|book|serif|typesetting|مطبعي/i,
        };
        const arCards = Array.from(document.querySelectorAll(".specimen-style-card[data-style] .sc-ar"));
        for (const spanEl of arCards) {
            const btn = spanEl.closest(".specimen-style-card");
            const st = btn?.dataset.style;
            const word = (spanEl.textContent || "").trim();
            if (!st || !word) continue;

            const hintRe = STYLE_NAME_HINTS[st];
            const candidates = state.families
                .filter((f) => f.supports_arabic && Array.isArray(f.styles) && f.styles.includes(st))
                .sort((a, b) => {
                    const aHint = hintRe && hintRe.test(a.family || "") ? 2 : 0;
                    const bHint = hintRe && hintRe.test(b.family || "") ? 2 : 0;
                    if (bHint !== aHint) return bHint - aHint;
                    return (b.isSystemInstalled ? 1 : 0) - (a.isSystemInstalled ? 1 : 0);
                })
                .slice(0, 6);

            let verifiedAlias = "";
            for (const cand of candidates) {
                if (hintRe && !hintRe.test(cand.family || "")) continue;
                const face = getPrimaryFace(cand);
                if (!face || !face.file_path) continue;
                const alias = ensureFontFaceLoaded(face, cand.family);
                const passed = await verifyArabicSpecimenFont(alias, word);
                if (passed) {
                    verifiedAlias = alias;
                    break;
                }
            }

            if (verifiedAlias) {
                spanEl.style.fontFamily = `"${verifiedAlias}", "Traditional Arabic", "Segoe UI", sans-serif`;
            } else {
                spanEl.style.removeProperty("font-family");
            }
        }
    }

    function renderActiveFilterBar(matchCount) {
        const chips = [];
        if (state.hideSystemDefaultFonts) {
            chips.push({
                label: "Hiding System Defaults",
                clear: () => applyHideSystemDefaultFonts(false, true),
            });
        }
        if (state.activeCollectionId) {
            const col = (state.collections || []).find((c) => c.id === state.activeCollectionId);
            if (col) {
                chips.push({
                    label: `Collection: ${col.name}`,
                    clear: () => { state.activeCollectionId = null; renderCollectionsSidebar(); },
                });
            }
        }
        if (state.onlyMissingThumbIds && state.onlyMissingThumbIds.size > 0) {
            chips.push({
                label: `Unmatched Thumbnails (${state.onlyMissingThumbIds.size})`,
                clear: () => { state.onlyMissingThumbIds = null; },
            });
        }
        if (state.activeFoundryPage) {
            chips.push({
                label: `Foundry: ${state.activeFoundryPage}`,
                clear: () => closeFoundryPage(false),
            });
        }
        for (const fn of state.selectedFoundries || []) {
            chips.push({
                label: `Foundry: ${fn}`,
                clear: () => { state.selectedFoundries.delete(fn); renderFoundriesSidebar(); },
            });
        }
        for (const lg of state.selectedLanguages || []) {
            chips.push({
                label: `Language: ${lg}`,
                clear: () => { state.selectedLanguages.delete(lg); renderLanguagesSidebar(); },
            });
        }
        if (state.scope !== "all") {
            let scopeLabel = "Recently Added";
            if (state.scope === "exp_web") {
                const hasFf = state.expSources.has("fondfont");
                const hasFh = state.expSources.has("fontshub");
                scopeLabel =
                    hasFf && hasFh
                        ? "Web Catalogs (FondFont + FontsHub)"
                        : hasFf
                          ? "Web Catalog: FondFont.com"
                          : "Web Catalog: FontsHub.pro";
            } else if (state.scope === "web_catalog") {
                scopeLabel = "Web Catalog (R2)";
            } else if (state.scope === "vault") {
                scopeLabel = "My Local Vault";
            } else if (state.scope === "icons") {
                scopeLabel = "Icon Fonts";
            } else if (state.scope === "activated") {
                scopeLabel = "Active in Adobe";
            } else if (state.scope === "system") {
                scopeLabel = "Installed Fonts";
            }
            chips.push({ label: scopeLabel, clear: () => { state.scope = "all"; syncExpSourceUI(); } });
        }
        if (state.activePackId) {
            const pk = (state.v8Popularity?.packs || []).find((p) => p.id === state.activePackId);
            chips.push({ label: `Pack: ${pk ? pk.name : state.activePackId}`, clear: () => { state.activePackId = null; } });
        }
        if (state.scriptFilter !== "ALL") {
            chips.push({ label: `Script: ${state.scriptFilter}`, clear: () => { state.scriptFilter = "ALL"; document.querySelectorAll(".chip-filter").forEach((b) => b.classList.toggle("active", b.dataset.script === "ALL")); } });
        }
        if (state.weightMin > 100 || state.weightMax < 900) {
            chips.push({ label: `Weight: ${state.weightMin}–${state.weightMax}`, clear: () => { state.weightMin = 100; state.weightMax = 900; updateDualRangeUI(); } });
        }
        if (state.contrastMin > 1 || state.contrastMax < 3) {
            const cNames = ["", "Low", "Medium", "High"];
            const txt = state.contrastMin === state.contrastMax ? cNames[state.contrastMin] : `${cNames[state.contrastMin]}–${cNames[state.contrastMax]}`;
            chips.push({ label: `Contrast: ${txt}`, clear: () => { state.contrastMin = 1; state.contrastMax = 3; updateDualRangeUI(); } });
        }
        if (state.widthMin > 1 || state.widthMax < 3) {
            const wNames = ["", "Condensed", "Normal", "Extended"];
            const txt = state.widthMin === state.widthMax ? wNames[state.widthMin] : `${wNames[state.widthMin]}–${wNames[state.widthMax]}`;
            chips.push({ label: `Width: ${txt}`, clear: () => { state.widthMin = 1; state.widthMax = 3; updateDualRangeUI(); } });
        }
        if (state.xHeightMin > 1 || state.xHeightMax < 3) {
            const xNames = ["", "Low", "Medium", "Tall"];
            const txt = state.xHeightMin === state.xHeightMax ? xNames[state.xHeightMin] : `${xNames[state.xHeightMin]}–${xNames[state.xHeightMax]}`;
            chips.push({ label: `X-Height: ${txt}`, clear: () => { state.xHeightMin = 1; state.xHeightMax = 3; updateDualRangeUI(); } });
        }
        if (state.caseFilter !== "ALL") {
            chips.push({ label: `Case: ${state.caseFilter}`, clear: () => { state.caseFilter = "ALL"; syncFacetPillsUI(); } });
        }
        if (state.familySizeFilter !== "all") {
            chips.push({ label: `Styles: ${state.familySizeFilter}`, clear: () => { state.familySizeFilter = "all"; syncFacetPillsUI(); } });
        }
        if (state.verifiedFoundryOnly) {
            chips.push({ label: "Verified Foundries", clear: () => { state.verifiedFoundryOnly = false; syncFacetPillsUI(); } });
        }
        if (state.fiuFeaturedOnly) {
            chips.push({ label: "FontsInUse Featured", clear: () => { state.fiuFeaturedOnly = false; syncFacetPillsUI(); } });
        }
        if (state.techColor) {
            chips.push({ label: "Color Font", clear: () => { state.techColor = false; syncFacetPillsUI(); } });
        }
        if (state.techVariable) {
            chips.push({ label: "Variable Tech", clear: () => { state.techVariable = false; syncFacetPillsUI(); } });
        }
        for (const st of state.styleFilters) {
            chips.push({ label: STYLE_LABELS[st] || st, clear: () => { state.styleFilters.delete(st); document.querySelectorAll(`.style-chip[data-style="${st}"]`).forEach((b) => b.classList.remove("active")); } });
        }
        for (const ft of state.selectedOtFeatures) {
            chips.push({ label: `OT: ${ft}`, clear: () => { state.selectedOtFeatures.delete(ft); syncFacetPillsUI(); } });
        }
        for (const tg of state.selectedTags) {
            chips.push({ label: `Tag: ${tg}`, clear: () => { state.selectedTags.delete(tg); renderQuickTagsBar(); renderTagsSidebar(); } });
        }
        if (state.capItalic) chips.push({ label: "Italic", clear: () => { state.capItalic = false; capItalicEl.checked = false; } });
        if (state.capVariable) chips.push({ label: "Variable", clear: () => { state.capVariable = false; capVariableEl.checked = false; } });
        if (state.capTashkeel) chips.push({ label: "Tashkeel", clear: () => { state.capTashkeel = false; capTashkeelEl.checked = false; } });
        if (state.capIndic) chips.push({ label: "Numerals ١٢٣", clear: () => { state.capIndic = false; capIndicEl.checked = false; } });
        if (state.searchQuery.trim()) {
            chips.push({ label: `"${state.searchQuery.trim()}"`, clear: () => { state.searchQuery = ""; globalSearchEl.value = ""; btnClearSearch.classList.add("hidden"); } });
        }

        if (btnSidebarReset) {
            btnSidebarReset.classList.toggle("hidden", chips.length === 0);
        }
        if (chips.length === 0) {
            activeFilterBar.classList.add("hidden");
            return;
        }
        activeFilterBar.classList.remove("hidden");
        activeFilterChips.innerHTML = "";
        for (const c of chips) {
            const el = document.createElement("span");
            el.className = "active-chip";
            const txt = document.createElement("span");
            txt.textContent = c.label;
            const rm = document.createElement("button");
            rm.textContent = "×";
            rm.addEventListener("click", () => { c.clear(); renderMainViewport(); });
            el.appendChild(txt);
            el.appendChild(rm);
            activeFilterChips.appendChild(el);
        }
        activeFilterMatchCount.textContent = `${matchCount} matching`;
    }

    function updateCounters() {
        const normalFamilies = state.families.filter((f) => !isIconOrSymbolFont(f));
        const iconFamilies = state.families.filter((f) => isIconOrSymbolFont(f));
        const visiblePool = state.hideSystemDefaultFonts
            ? normalFamilies.filter((f) => !isSystemDefaultFont(f))
            : normalFamilies;
        const catalogPoolLen = state.unifiedPool.length > 0
            ? state.unifiedPool.filter((f) => !isIconOrSymbolFont(f) && (!state.hideSystemDefaultFonts || !isSystemDefaultFont(f))).length
            : visiblePool.length;
        countAllEl.textContent = String(catalogPoolLen);
        if (countVaultEl) countVaultEl.textContent = String(visiblePool.length);
        if (countWebCatalogEl) countWebCatalogEl.textContent = String((state.v8Families || []).length);
        countActivatedEl.textContent = String(visiblePool.filter(isFamilyActivated).length);
        countSystemEl.textContent = String(visiblePool.filter((f) => Boolean(f.isSystemInstalled)).length);
        countRecentEl.textContent = String(visiblePool.filter((f) => f.source !== "local" || f.messageId).length);
        if (countIconsEl) countIconsEl.textContent = String(iconFamilies.length);

        const expList = state.expFamilies || [];
        if (expTotalBadge) expTotalBadge.textContent = String(expList.length);
        if (countExpWeb) countExpWeb.textContent = String(expList.length);
        if (countExpFondFont) countExpFondFont.textContent = String(expList.filter((f) => f.source === "fondfont").length);
        if (countExpFontsHub) countExpFontsHub.textContent = String(expList.filter((f) => f.source === "fontshub").length);
        syncExpSourceUI();

        const totalMasterCount = Object.keys(state.activationMap).length;
        adobeActiveCount.textContent = `${totalMasterCount} Active in Adobe`;

        const withThumbs = state.families.filter((f) => getFamilyThumbnails(f).length > 0).length;
        devStatsReadout.textContent = `${state.families.length} families · ${withThumbs} with posters · ${state.families.length - withThumbs} specimen`;

        btnGrantCommon.classList.toggle("hidden", state.adobeCommonWritable);
    }

    // -----------------------------------------------------------------
    // RENDERING: INCREMENTAL 48-ITEM BATCHES (GRID, MYFONTS LIST, GALLERY)
    // -----------------------------------------------------------------
    function syncSelectionHighlight() {
        document.querySelectorAll(".font-card, .tester-row, .gallery-card").forEach((el) => {
            el.classList.toggle("active-selected", el.dataset.familyId === state.selectedFamilyId);
        });
    }

    function updateLoadMoreBanner() {
        // Pagination bar handles page controls directly
    }

    function renderMainViewport() {
        updateCounters();
        const list = getFilteredFamilies();
        visibleCountLabel.textContent = `${list.length} ${list.length === 1 ? "family" : "families"}`;
        renderActiveFilterBar(list.length);

        vaultViewport.style.setProperty("--specimen-size", `${state.fontSize}px`);
        vaultViewport.style.setProperty("--thumb-height", `${state.devThumbHeight}px`);
        specimenGridEl.innerHTML = "";
        typeTesterListEl.innerHTML = "";
        posterGalleryEl.innerHTML = "";

        const isExpScope = state.scope === "exp_web";
        if (expFhFilterWrap) {
            expFhFilterWrap.classList.toggle("hidden", !(isExpScope && state.expSources.has("fontshub")));
        }
        if (state.families.length === 0 && !isExpScope) {
            emptyStateEl.classList.remove("hidden");
            specimenGridEl.classList.add("hidden");
            typeTesterListEl.classList.add("hidden");
            posterGalleryEl.classList.add("hidden");
            loadMoreWrap.classList.add("hidden");
            state.currentFilteredList = [];
            state.renderedCount = 0;
            return;
        }
        emptyStateEl.classList.add("hidden");

        specimenGridEl.classList.toggle("hidden", state.viewMode !== "grid");
        typeTesterListEl.classList.toggle("hidden", state.viewMode !== "tester");
        posterGalleryEl.classList.toggle("hidden", state.viewMode !== "gallery");

        state.currentFilteredList = list;
        state.renderedCount = 0;

        if (list.length === 0) {
            if (state.viewMode === "grid") {
                specimenGridEl.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:48px;">No fonts match the active filters.</div>`;
            } else if (state.viewMode === "tester") {
                typeTesterListEl.innerHTML = `<div style="text-align:center;color:var(--text-muted);padding:48px;">No fonts match the active filters.</div>`;
            } else {
                posterGalleryEl.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:48px;">No fonts match the active filters.</div>`;
            }
            loadMoreWrap.classList.add("hidden");
            return;
        }

        const filterSig = JSON.stringify([
            state.scope,
            state.scriptFilter,
            state.searchQuery,
            state.sortBy,
            state.activePackId || "",
            state.activeCollectionId || "",
            state.capVariable,
            state.capItalic,
            state.capTashkeel,
            state.capIndic,
            state.hideSystemDefaultFonts,
            [...state.styleFilters],
            state.viewMode,
        ]);
        if (state._lastFilterSig !== filterSig) {
            state._lastFilterSig = filterSig;
            state.currentPage = 1;
        }
        if (state.currentPage === undefined) state.currentPage = 1;
        const totalItems = state.currentFilteredList ? state.currentFilteredList.length : 0;
        const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
        if (state.currentPage > totalPages) state.currentPage = totalPages;
        if (state.currentPage < 1) state.currentPage = 1;

        function buildPageTokenList(cur, total) {
            if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
            const pages = new Set([1, total, cur, cur - 1, cur + 1]);
            if (cur <= 3) { pages.add(2); pages.add(3); pages.add(4); }
            if (cur >= total - 2) { pages.add(total - 1); pages.add(total - 2); pages.add(total - 3); }
            const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
            const out = [];
            for (let i = 0; i < sorted.length; i++) {
                if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push("...");
                out.push(sorted[i]);
            }
            return out;
        }

        function updatePaginationControls() {
            const total = state.currentFilteredList ? state.currentFilteredList.length : 0;
            const tPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
            if (total <= PAGE_SIZE) {
                loadMoreWrap.classList.add("hidden");
                return;
            }
            loadMoreWrap.classList.remove("hidden");
            const cur = state.currentPage;
            if (btnPagePrev) btnPagePrev.disabled = cur <= 1;
            if (btnPageNext) btnPageNext.disabled = cur >= tPages;
            if (paginationPagesEl) {
                paginationPagesEl.innerHTML = "";
                for (const tok of buildPageTokenList(cur, tPages)) {
                    if (tok === "...") {
                        const sp = document.createElement("span");
                        sp.className = "page-ellipsis";
                        sp.textContent = "…";
                        paginationPagesEl.appendChild(sp);
                    } else {
                        const btn = document.createElement("button");
                        btn.type = "button";
                        btn.className = "page-num-btn" + (tok === cur ? " active" : "");
                        btn.textContent = String(tok);
                        btn.addEventListener("click", () => goToPage(tok));
                        paginationPagesEl.appendChild(btn);
                    }
                }
            }
            if (paginationSummaryEl) {
                const startIdx = (cur - 1) * PAGE_SIZE + 1;
                const endIdx = Math.min(total, cur * PAGE_SIZE);
                paginationSummaryEl.textContent = `${startIdx.toLocaleString()}–${endIdx.toLocaleString()} of ${total.toLocaleString()}`;
            }
        }

        function renderCurrentPageSlice() {
            const list = state.currentFilteredList || [];
            const cur = state.currentPage || 1;
            const start = (cur - 1) * PAGE_SIZE;
            const slice = list.slice(start, start + PAGE_SIZE);
            state.renderedCount = slice.length;

            specimenGridEl.innerHTML = "";
            typeTesterListEl.innerHTML = "";
            posterGalleryEl.innerHTML = "";

            const frag = document.createDocumentFragment();
            if (state.viewMode === "grid") {
                for (const fam of slice) frag.appendChild(buildGridCardElement(fam));
                specimenGridEl.appendChild(frag);
            } else if (state.viewMode === "tester") {
                for (const fam of slice) frag.appendChild(buildTesterRowElement(fam));
                typeTesterListEl.appendChild(frag);
            } else {
                for (const fam of slice) frag.appendChild(buildGalleryCardElement(fam));
                posterGalleryEl.appendChild(frag);
            }
            updatePaginationControls();
            const unhydratedIds = slice
                .filter((f) => f?.isExperimentalSource && !f.expHydrated && !state.expHydrationAttempted.has(f.id))
                .slice(0, 9)
                .map((f) => f.id);
            if (unhydratedIds.length > 0) {
                scheduleExpLazyHydration(unhydratedIds);
            }
        }

        function goToPage(pageNum) {
            const total = state.currentFilteredList ? state.currentFilteredList.length : 0;
            const tPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
            const next = Math.max(1, Math.min(tPages, Number(pageNum) || 1));
            if (next === state.currentPage && state.renderedCount > 0) return;
            state.currentPage = next;
            renderCurrentPageSlice();
            vaultViewport.scrollTo({ top: 0, behavior: "instant" });
        }

        // Bind pagination controls once on initial run
        if (!state._paginationBound) {
            state._paginationBound = true;
            if (btnPagePrev) btnPagePrev.addEventListener("click", () => goToPage((state.currentPage || 1) - 1));
            if (btnPageNext) btnPageNext.addEventListener("click", () => goToPage((state.currentPage || 1) + 1));
        }

        renderCurrentPageSlice();
    }

    function updateLoadMoreBanner() {
        // Pagination bar handles page controls directly
    }

    function buildGridCardElement(fam) {
        const { face: primary, styleBadge } = getDisplayFace(fam);
        const alias = ensureFontFaceLoaded(primary, fam.family, { isVariable: Boolean(fam.capabilities?.isVariable || fam.variableAxes?.length) });
        const activated = isFamilyActivated(fam);
        const sample = getSampleForFont(fam, state.testerText);
        const isRtl = hasArabicChars(sample);
        const thumbs = getFamilyThumbnails(fam);

        const card = document.createElement("div");
        card.className = "font-card" + (state.selectedFamilyId === fam.id ? " active-selected" : "");
        card.dataset.familyId = fam.id;
        card.addEventListener("click", () => openDetailDrawer(fam.id));

        const stage = document.createElement("div");
        stage.className = "card-stage" + (thumbs.length > 0 ? " show-live-hover" : "");

        const buildGeneratedSpecimen = () => {
            const gen = document.createElement("div");
            gen.className = "card-generated-specimen";
            gen.style.fontFamily = `"${alias}", sans-serif`;
            gen.dir = isRtl ? "rtl" : "ltr";
            gen.textContent = sample;
            return gen;
        };

        if (thumbs.length > 0) {
            let idx = state.carouselIndexByFamily.get(fam.id) || 0;
            if (idx >= thumbs.length) idx = 0;

            const img = document.createElement("img");
            img.className = "card-poster-img";
            img.src = toFileUrl(thumbs[idx]);
            img.loading = "lazy";
            img.decoding = "async";
            img.onerror = () => {
                img.remove();
                stage.classList.remove("show-live-hover");
                stage.insertBefore(buildGeneratedSpecimen(), stage.firstChild);
            };
            stage.appendChild(img);

            const hoverOverlay = document.createElement("div");
            hoverOverlay.className = "card-hover-live";
            hoverOverlay.style.fontFamily = `"${alias}", sans-serif`;
            hoverOverlay.dir = isRtl ? "rtl" : "ltr";
            hoverOverlay.textContent = sample;
            stage.appendChild(hoverOverlay);

            const rmBtn = document.createElement("button");
            rmBtn.className = "thumb-remove-btn dev-only";
            rmBtn.textContent = "×";
            rmBtn.title = "Remove this thumbnail";
            rmBtn.addEventListener("mouseenter", () => stage.classList.remove("show-live-hover"));
            rmBtn.addEventListener("mouseleave", () => stage.classList.add("show-live-hover"));
            rmBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                removeSpecificThumbnail(fam.id, thumbs[idx]);
            });
            stage.appendChild(rmBtn);

            if (thumbs.length > 1) {
                const dotsWrap = document.createElement("div");
                dotsWrap.className = "carousel-dots";
                const dotEls = thumbs.map((_, dIdx) => {
                    const dot = document.createElement("span");
                    dot.className = "carousel-dot" + (dIdx === idx ? " active" : "");
                    dotsWrap.appendChild(dot);
                    return dot;
                });

                const updateSlide = (nextIdx) => {
                    idx = (nextIdx + thumbs.length) % thumbs.length;
                    state.carouselIndexByFamily.set(fam.id, idx);
                    img.src = toFileUrl(thumbs[idx]);
                    dotEls.forEach((d, i) => d.classList.toggle("active", i === idx));
                };

                const prevBtn = document.createElement("button");
                prevBtn.className = "carousel-btn prev";
                prevBtn.textContent = "‹";
                prevBtn.title = "Previous showcase poster";
                prevBtn.addEventListener("mouseenter", () => stage.classList.remove("show-live-hover"));
                prevBtn.addEventListener("mouseleave", () => stage.classList.add("show-live-hover"));
                prevBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    updateSlide(idx - 1);
                });

                const nextBtn = document.createElement("button");
                nextBtn.className = "carousel-btn next";
                nextBtn.textContent = "›";
                nextBtn.title = "Next showcase poster";
                nextBtn.addEventListener("mouseenter", () => stage.classList.remove("show-live-hover"));
                nextBtn.addEventListener("mouseleave", () => stage.classList.add("show-live-hover"));
                nextBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    updateSlide(idx + 1);
                });

                stage.appendChild(prevBtn);
                stage.appendChild(nextBtn);
                stage.appendChild(dotsWrap);
            }
        } else {
            stage.appendChild(buildGeneratedSpecimen());
        }

        const footer = document.createElement("div");
        footer.className = "card-footer";

        const metaCol = document.createElement("div");
        metaCol.className = "card-meta-col";

        const famName = document.createElement("div");
        famName.className = "card-family-name";
        famName.textContent = fam.family;
        famName.title = fam.family;

        const wCount = fam.stylesCount || fam.faces?.length || 1;
        const subMeta = document.createElement("div");
        subMeta.className = "card-sub-meta";
        const scriptLabel = isIconOrSymbolFont(fam) ? "ICON" : (fam.script || "AR");
        const fbHint = getSampleFallbackInfo(fam, state.testerText);
        subMeta.textContent = `${styleBadge ? `${styleBadge} · ` : ""}${wCount} ${wCount === 1 ? "style" : "styles"} · ${scriptLabel}${fam.foundry ? ` · ${fam.foundry}` : ""}${fam.isSystemInstalled ? " · Installed" : ""}${fbHint ? ` · ${fbHint}` : ""}`;

        const pinBtn = document.createElement("button");
        pinBtn.type = "button";
        const isPinned = state.pinnedIds.has(fam.id);
        pinBtn.className = "pin-compare-btn" + (isPinned ? " pinned" : "");
        pinBtn.textContent = isPinned ? "★" : "☆";
        pinBtn.title = isPinned ? "Unpin from Compare" : "Pin to Compare side-by-side";
        pinBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            togglePinFamily(fam.id);
        });
        stage.appendChild(pinBtn);
        attachCardContextMenu(card, fam);
        if (state.focusedFamilyId === fam.id) card.classList.add("kbd-focused");

        metaCol.appendChild(famName);
        metaCol.appendChild(subMeta);

        const actions = document.createElement("div");
        actions.className = "card-footer-actions";

        const webBtn = document.createElement("button");
        webBtn.className = "btn-web-mini dev-only";
        webBtn.textContent = "🔍 Web";
        webBtn.title = "Find Web Images for this font";
        webBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            triggerPerFontWebFetch(fam);
        });

        const actBtn = document.createElement("button");
        actBtn.className = "btn-activate" + (activated ? " is-active" : "");
        actBtn.textContent = getActivationButtonText(fam, activated, false);
        actBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            toggleFamilyActivation(fam);
        });

        actions.appendChild(webBtn);
        actions.appendChild(actBtn);

        footer.appendChild(metaCol);
        footer.appendChild(actions);

        card.appendChild(stage);
        card.appendChild(footer);
        observeCardForLazyPosters(card, fam.id);
        return card;
    }

    function buildTesterRowElement(fam) {
        const { face: primary, styleBadge } = getDisplayFace(fam);
        const alias = ensureFontFaceLoaded(primary, fam.family, { isVariable: Boolean(fam.capabilities?.isVariable || fam.variableAxes?.length) });
        const activated = isFamilyActivated(fam);
        const sample = getSampleForFont(fam, state.testerText);
        const isRtl = hasArabicChars(sample);
        const thumbs = getFamilyThumbnails(fam);

        const row = document.createElement("div");
        row.className = "tester-row" + (state.selectedFamilyId === fam.id ? " active-selected" : "");
        row.dataset.familyId = fam.id;
        row.addEventListener("click", () => openDetailDrawer(fam.id));

        const top = document.createElement("div");
        top.className = "tester-row-top";

        const metaLine = document.createElement("div");
        metaLine.className = "tester-meta-line";
        const wCount = fam.faces?.length || 1;
        const scriptLabel = isIconOrSymbolFont(fam) ? "ICON" : (fam.script || "AR");
        const fbHint = getSampleFallbackInfo(fam, state.testerText);
        metaLine.innerHTML = `<span class="tester-family"></span>${styleBadge ? `<span class="tester-face-badge"></span>` : ""}<span>${wCount} ${wCount === 1 ? "style" : "styles"}</span><span>${scriptLabel}</span>${fam.isSystemInstalled ? "<span>Installed</span>" : ""}${fbHint ? `<span class="fallback-hint-badge">${fbHint}</span>` : ""}`;
        metaLine.querySelector(".tester-family").textContent = fam.family;
        if (styleBadge) metaLine.querySelector(".tester-face-badge").textContent = styleBadge;
        attachCardContextMenu(row, fam);
        if (state.focusedFamilyId === fam.id) row.classList.add("kbd-focused");

        const rowActions = document.createElement("div");
        rowActions.className = "tester-row-actions";

        const webBtn = document.createElement("button");
        webBtn.className = "btn-web-mini dev-only";
        webBtn.textContent = "🔍 Find Web Images";
        webBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            triggerPerFontWebFetch(fam);
        });

        const actBtn = document.createElement("button");
        actBtn.className = "btn-activate" + (activated ? " is-active" : "");
        actBtn.textContent = getActivationButtonText(fam, activated, false);
        actBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            toggleFamilyActivation(fam);
        });

        rowActions.appendChild(webBtn);
        rowActions.appendChild(actBtn);
        top.appendChild(metaLine);
        top.appendChild(rowActions);

        const preview = document.createElement("div");
        preview.className = "tester-preview-text";
        preview.style.fontFamily = `"${alias}", sans-serif`;
        preview.dir = isRtl ? "rtl" : "ltr";
        preview.style.textAlign = isRtl ? "right" : "left";
        preview.textContent = sample;

        row.appendChild(top);
        row.appendChild(preview);

        if (thumbs.length > 0) {
            const strip = document.createElement("div");
            strip.className = "list-filmstrip";
            for (const tp of thumbs) {
                const wrapThumb = document.createElement("div");
                wrapThumb.className = "thumb-item-wrap";

                const thumbImg = document.createElement("img");
                thumbImg.className = "filmstrip-thumb";
                thumbImg.src = toFileUrl(tp);
                thumbImg.loading = "lazy";
                thumbImg.decoding = "async";
                thumbImg.title = "Click to zoom poster";
                thumbImg.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    openLightbox(toFileUrl(tp));
                });
                thumbImg.onerror = () => wrapThumb.remove();

                const rmBtn = document.createElement("button");
                rmBtn.className = "thumb-remove-btn dev-only";
                rmBtn.textContent = "×";
                rmBtn.title = "Remove this thumbnail";
                rmBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    removeSpecificThumbnail(fam.id, tp);
                });

                wrapThumb.appendChild(thumbImg);
                wrapThumb.appendChild(rmBtn);
                strip.appendChild(wrapThumb);
            }
            row.appendChild(strip);
        }

        observeCardForLazyPosters(row, fam.id);
        return row;
    }

    function buildGalleryCardElement(fam) {
        const thumbs = getFamilyThumbnails(fam);
        const { face: primary } = getDisplayFace(fam);
        const alias = ensureFontFaceLoaded(primary, fam.family, { isVariable: Boolean(fam.capabilities?.isVariable || fam.variableAxes?.length) });
        const activated = isFamilyActivated(fam);
        const sample = getSampleForFont(fam, state.testerText);
        const isRtl = hasArabicChars(sample);

        const card = document.createElement("div");
        card.className = "gallery-card" + (state.selectedFamilyId === fam.id ? " active-selected" : "");
        card.dataset.familyId = fam.id;
        card.addEventListener("click", () => openDetailDrawer(fam.id));

        const wrap = document.createElement("div");
        wrap.className = "gallery-img-wrap";
        if (thumbs.length > 0) {
            const img = document.createElement("img");
            img.src = toFileUrl(thumbs[0]);
            img.loading = "lazy";
            img.decoding = "async";
            wrap.appendChild(img);
        } else {
            const spec = document.createElement("div");
            spec.className = "card-generated-specimen";
            spec.style.fontFamily = `"${alias}", sans-serif`;
            spec.style.fontSize = "32px";
            spec.dir = isRtl ? "rtl" : "ltr";
            spec.textContent = sample;
            wrap.appendChild(spec);
        }

        const cap = document.createElement("div");
        cap.className = "gallery-caption";
        const nameEl = document.createElement("span");
        nameEl.className = "card-family-name";
        nameEl.textContent = fam.family;

        const actBtn = document.createElement("button");
        actBtn.className = "btn-activate" + (activated ? " is-active" : "");
        actBtn.textContent = getActivationButtonText(fam, activated, false);
        actBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            toggleFamilyActivation(fam);
        });

        cap.appendChild(nameEl);
        cap.appendChild(actBtn);
        card.appendChild(wrap);
        card.appendChild(cap);
        observeCardForLazyPosters(card, fam.id);
        return card;
    }

    // -----------------------------------------------------------------
    // SPECIMEN PRESETS, CUSTOM PHRASES & OPENTYPE GLYPH INSPECTOR
    // -----------------------------------------------------------------
    function loadCustomPhrases() {
        try {
            const raw = window.localStorage.getItem(CUSTOM_PHRASES_KEY);
            const arr = JSON.parse(raw || "[]");
            return Array.isArray(arr) ? arr.filter((x) => typeof x === "string" && x.trim()) : [];
        } catch {
            return [];
        }
    }

    function saveCustomPhraseToStorage(phrase) {
        const clean = String(phrase || "").trim();
        if (!clean) {
            showToast("Type a custom phrase first", "error");
            return false;
        }
        if (BUILT_IN_PRESETS.some((p) => p.text === clean)) {
            showToast("Already in standard presets", "info");
            return false;
        }
        const existing = loadCustomPhrases().filter((p) => p !== clean);
        const updated = [clean, ...existing].slice(0, 15);
        try {
            window.localStorage.setItem(CUSTOM_PHRASES_KEY, JSON.stringify(updated));
        } catch {}
        populatePresetSelects(clean);
        showToast("Saved custom phrase ✓", "success");
        return true;
    }

    function removeCustomPhraseFromStorage(phrase) {
        const clean = String(phrase || "").trim();
        if (!clean) return false;
        if (BUILT_IN_PRESETS.some((p) => p.text === clean)) {
            showToast("Standard default phrases cannot be deleted", "info");
            return false;
        }
        const existing = loadCustomPhrases();
        if (!existing.includes(clean)) {
            showToast("Select a saved custom phrase to delete", "info");
            return false;
        }
        const updated = existing.filter((p) => p !== clean);
        try {
            window.localStorage.setItem(CUSTOM_PHRASES_KEY, JSON.stringify(updated));
        } catch {}
        const fallbackText = BUILT_IN_PRESETS[0].text;
        applyTesterTextUpdate(fallbackText, "preset");
        renderMainViewport();
        showToast("Removed saved custom phrase ✓", "info");
        return true;
    }

    function populatePresetSelects(activeText) {
        const customList = loadCustomPhrases();
        const selects = [samplePresetSelect, drawerPresetSelect].filter(Boolean);
        const targetVal = activeText !== undefined ? activeText : state.testerText;
        const isSavedCustom = customList.includes(targetVal) && !BUILT_IN_PRESETS.some((p) => p.text === targetVal);
        if (btnRemovePhrase) btnRemovePhrase.classList.toggle("hidden", !isSavedCustom);
        if (btnDrawerRemovePhrase) btnDrawerRemovePhrase.classList.toggle("hidden", !isSavedCustom);
        for (const sel of selects) {
            sel.innerHTML = "";
            const stdGroup = document.createElement("optgroup");
            stdGroup.label = "Standard Specimens";
            for (const p of BUILT_IN_PRESETS) {
                const opt = document.createElement("option");
                opt.value = p.text;
                opt.textContent = p.label;
                stdGroup.appendChild(opt);
            }
            sel.appendChild(stdGroup);

            if (customList.length > 0) {
                const custGroup = document.createElement("optgroup");
                custGroup.label = "Saved Custom Phrases";
                for (const txt of customList) {
                    const opt = document.createElement("option");
                    opt.value = txt;
                    opt.textContent = txt.length > 36 ? `${txt.slice(0, 36)}…` : txt;
                    custGroup.appendChild(opt);
                }
                sel.appendChild(custGroup);
            }

            const targetVal = activeText !== undefined ? activeText : state.testerText;
            const hasExact = Array.from(sel.options).some((o) => o.value === targetVal);
            if (!hasExact) {
                const customOpt = document.createElement("option");
                customOpt.value = targetVal;
                customOpt.textContent = "Custom Text…";
                sel.insertBefore(customOpt, sel.firstChild);
            }
            sel.value = targetVal;
        }
    }

    const GLYPH_INSPECT_CACHE = new Map();
    let drawerGlyphRequestId = 0;

    function createGlyphSvgNode(viewBox, pathData) {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", viewBox || "0 0 100 100");
        svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
        const pathEl = document.createElementNS("http://www.w3.org/2000/svg", "path");
        pathEl.setAttribute("d", pathData || "");
        pathEl.setAttribute("fill", "currentColor");
        svg.appendChild(pathEl);
        return svg;
    }

    function showSelectedGlyphInspector(item) {
        if (!item) {
            glyphInspectorCard.classList.add("hidden");
            return;
        }
        glyphInspectorCard.classList.remove("hidden");
        giSvgWrap.innerHTML = "";
        giSvgWrap.appendChild(createGlyphSvgNode(item.viewBox, item.pathData));
        giName.textContent = item.name || `gid_${item.gid}`;
        giSub.textContent = item.unicodeHex
            ? `GID #${item.gid}  ·  UTF-8: ${item.unicodeHex}  ·  HTML: &#${item.unicode};`
            : `GID #${item.gid}  ·  Unencoded Alternate`;

        giFeatures.innerHTML = "";
        const feats = Array.isArray(item.features) ? item.features : [];
        if (feats.length > 0) {
            for (const f of feats.slice(0, 8)) {
                const pill = document.createElement("span");
                pill.className = "gi-feature-tag";
                pill.textContent = f;
                giFeatures.appendChild(pill);
            }
        } else if (item.unicodeHex) {
            const pill = document.createElement("span");
            pill.className = "gi-feature-tag";
            pill.textContent = "cmap";
            giFeatures.appendChild(pill);
        }

        if (item.char) {
            btnGiCopyChar.classList.remove("hidden");
            btnGiCopyChar.onclick = async () => {
                try {
                    await navigator.clipboard.writeText(item.char);
                    showToast(`Copied "${item.char}" ✓`, "success");
                } catch {}
            };
        } else {
            btnGiCopyChar.classList.add("hidden");
        }

        btnGiCopySvg.onclick = async () => {
            const svgCode = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${item.viewBox}"><path d="${item.pathData}" fill="currentColor"/></svg>`;
            try {
                await navigator.clipboard.writeText(svgCode);
                showToast("Copied SVG vector path ✓", "success");
            } catch {}
        };
    }

    function renderGlyphSvgGrid(container, items, isFeatureGrid) {
        container.innerHTML = "";
        for (const item of items) {
            const cell = document.createElement("button");
            cell.type = "button";
            cell.className = "glyph-svg-cell";
            const featTitle = item.features && item.features.length ? ` [${item.features.join(", ")}]` : "";
            cell.title = `${item.name || "gid_" + item.gid} · GID #${item.gid}${item.unicodeHex ? " · " + item.unicodeHex : ""}${featTitle}`;
            cell.appendChild(createGlyphSvgNode(item.viewBox, item.pathData));

            if (isFeatureGrid && item.features && item.features.length > 0) {
                const miniTag = document.createElement("span");
                miniTag.className = "glyph-cell-tag";
                miniTag.textContent = item.features[0];
                cell.appendChild(miniTag);
            }

            cell.addEventListener("click", () => {
                drawerGlyphsUnicode.querySelectorAll(".glyph-svg-cell.selected").forEach((c) => c.classList.remove("selected"));
                drawerGlyphsFeatures.querySelectorAll(".glyph-svg-cell.selected").forEach((c) => c.classList.remove("selected"));
                cell.classList.add("selected");
                showSelectedGlyphInspector(item);
            });
            container.appendChild(cell);
        }
    }

    let activeDrawerAxes = [];
    let activeDrawerAxisValues = {};
    let activeDrawerInstances = [];

    function applyDrawerVariationSettings() {
        const pairs = Object.entries(activeDrawerAxisValues)
            .filter(([, val]) => Number.isFinite(Number(val)))
            .map(([tag, val]) => `"${tag}" ${val}`);
        const cssVal = pairs.length > 0 ? pairs.join(", ") : "normal";
        const wghtVal = Number(activeDrawerAxisValues.wght);
        const wdthVal = Number(activeDrawerAxisValues.wdth);

        // If the open family has multiple static weight faces, swap to the closest matching face
        // so dragging the Weight slider works smoothly even when previews are static .woff2 files.
        let closestAlias = null;
        if (Number.isFinite(wghtVal) && state.selectedFamilyId) {
            const curFam = findKnownFamily(state.selectedFamilyId);
            if (curFam && Array.isArray(curFam.faces) && curFam.faces.length > 1) {
                let bestFace = null;
                let bestDist = Infinity;
                for (const fc of curFam.faces) {
                    const fcW = Number(fc.weightClass || fc.opticalWeight || 400);
                    const dist = Math.abs(fcW - wghtVal);
                    if (dist < bestDist && (fc.file_path || fc.previewUrl)) {
                        bestDist = dist;
                        bestFace = fc;
                    }
                }
                if (bestFace) {
                    closestAlias = ensureFontFaceLoaded(bestFace, curFam.family, {
                        isVariable: Boolean(curFam.isVariable || curFam.capabilities?.isVariable),
                    });
                }
            }
        }

        drawerWeightsList?.querySelectorAll(".weight-specimen").forEach((spec) => {
            spec.style.fontVariationSettings = cssVal;
            if (Number.isFinite(wghtVal)) {
                spec.style.fontWeight = String(Math.round(wghtVal));
            }
            if (Number.isFinite(wdthVal)) {
                spec.style.fontStretch = `${Math.round(wdthVal)}%`;
            }
            if (closestAlias) {
                spec.style.fontFamily = `"${closestAlias}", sans-serif`;
            }
        });
    }

    function renderDrawerVariableAxes(axes = [], instances = []) {
        if (!drawerVariableAxes || !varAxesList) return;
        activeDrawerAxes = Array.isArray(axes) ? axes : [];
        activeDrawerInstances = Array.isArray(instances) ? instances : [];
        activeDrawerAxisValues = {};
        varAxesList.innerHTML = "";

        if (activeDrawerAxes.length === 0) {
            drawerVariableAxes.classList.add("hidden");
            if (varAxesInstanceSelect) varAxesInstanceSelect.classList.add("hidden");
            applyDrawerVariationSettings();
            return;
        }

        drawerVariableAxes.classList.remove("hidden");
        for (const ax of activeDrawerAxes) {
            activeDrawerAxisValues[ax.tag] = Number(ax.defaultValue ?? ax.minValue ?? 400);
        }

        if (varAxesInstanceSelect) {
            varAxesInstanceSelect.innerHTML = "";
            if (activeDrawerInstances.length > 0) {
                const defOpt = document.createElement("option");
                defOpt.value = "";
                defOpt.textContent = "Named Instances…";
                varAxesInstanceSelect.appendChild(defOpt);
                activeDrawerInstances.forEach((inst, idx) => {
                    const opt = document.createElement("option");
                    opt.value = String(idx);
                    opt.textContent = inst.name || `Instance ${idx + 1}`;
                    varAxesInstanceSelect.appendChild(opt);
                });
                varAxesInstanceSelect.classList.remove("hidden");
            } else {
                varAxesInstanceSelect.classList.add("hidden");
            }
        }

        const sliderInputs = new Map();
        const valueReadouts = new Map();

        for (const ax of activeDrawerAxes) {
            const row = document.createElement("div");
            row.className = "var-axis-row";

            const labelRow = document.createElement("div");
            labelRow.className = "var-axis-label-row";
            const nameSpan = document.createElement("span");
            nameSpan.textContent = `${ax.name || ax.tag} (${ax.tag})`;
            const valSpan = document.createElement("span");
            valSpan.className = "var-axis-val";
            const initVal = Number(ax.defaultValue ?? ax.minValue ?? 400);
            valSpan.textContent = String(Math.round(initVal * 100) / 100);
            labelRow.appendChild(nameSpan);
            labelRow.appendChild(valSpan);

            const slider = document.createElement("input");
            slider.type = "range";
            slider.className = "var-axis-slider";
            slider.dataset.axis = ax.tag;
            slider.min = String(ax.minValue);
            slider.max = String(ax.maxValue);
            const span = Math.abs(Number(ax.maxValue) - Number(ax.minValue));
            const isSmallOrFloat =
                span <= 10 ||
                !Number.isInteger(ax.minValue) ||
                !Number.isInteger(ax.maxValue) ||
                !Number.isInteger(ax.defaultValue);
            slider.step = isSmallOrFloat ? "0.1" : "1";
            slider.value = String(initVal);

            slider.addEventListener("input", () => {
                const v = Number(slider.value);
                activeDrawerAxisValues[ax.tag] = v;
                valSpan.textContent = String(Math.round(v * 100) / 100);
                if (varAxesInstanceSelect) varAxesInstanceSelect.value = "";
                applyDrawerVariationSettings();
            });

            sliderInputs.set(ax.tag, slider);
            valueReadouts.set(ax.tag, valSpan);
            row.appendChild(labelRow);
            row.appendChild(slider);
            varAxesList.appendChild(row);
        }

        if (varAxesInstanceSelect) {
            varAxesInstanceSelect.onchange = () => {
                const idx = varAxesInstanceSelect.value;
                if (idx === "") return;
                const inst = activeDrawerInstances[Number(idx)];
                if (!inst || !inst.coordinates) return;
                for (const [tag, coordVal] of Object.entries(inst.coordinates)) {
                    activeDrawerAxisValues[tag] = coordVal;
                    const s = sliderInputs.get(tag);
                    const r = valueReadouts.get(tag);
                    if (s) s.value = String(coordVal);
                    if (r) r.textContent = String(Math.round(Number(coordVal) * 100) / 100);
                }
                applyDrawerVariationSettings();
            };
        }

        if (btnVarAxesCopy) {
            btnVarAxesCopy.onclick = async () => {
                const pairs = Object.entries(activeDrawerAxisValues)
                    .filter(([, val]) => Number.isFinite(Number(val)))
                    .map(([tag, val]) => `"${tag}" ${Math.round(Number(val) * 100) / 100}`);
                const css = pairs.length > 0 ? `font-variation-settings: ${pairs.join(", ")};` : "font-variation-settings: normal;";
                try {
                    await navigator.clipboard.writeText(css);
                    showToast(`Copied: ${css}`, "success");
                } catch {
                    showToast("Clipboard unavailable", "error");
                }
            };
        }
        if (btnVarAxesReset) {
            btnVarAxesReset.onclick = () => {
                for (const ax of activeDrawerAxes) {
                    const defVal = Number(ax.defaultValue ?? ax.minValue ?? 400);
                    activeDrawerAxisValues[ax.tag] = defVal;
                    const s = sliderInputs.get(ax.tag);
                    const r = valueReadouts.get(ax.tag);
                    if (s) s.value = String(defVal);
                    if (r) r.textContent = String(Math.round(defVal * 100) / 100);
                }
                if (varAxesInstanceSelect) varAxesInstanceSelect.value = "";
                applyDrawerVariationSettings();
            };
        }

        applyDrawerVariationSettings();
    }

    function applyDrawerOtFeatures() {
        const activeTags = Array.from(state.drawerOtFeatures || []);
        const cssVal = activeTags.length > 0 ? activeTags.map((t) => `"${t}" 1`).join(", ") : "normal";
        drawerWeightsList?.querySelectorAll(".weight-specimen").forEach((spec) => {
            spec.style.fontFeatureSettings = cssVal;
        });
    }

    function renderDrawerOtFeaturePills(availableFeatures = []) {
        if (!drawerOtFeaturesEl) return;
        drawerOtFeaturesEl.innerHTML = "";
        const skipBasic = new Set(["kern", "mark", "mkmk", "ccmp", "locl", "isol", "init", "medi", "fina", "rlig"]);
        const interesting = (Array.isArray(availableFeatures) ? availableFeatures : []).filter(
            (t) => t && !skipBasic.has(t)
        );
        if (interesting.length === 0) {
            drawerOtFeaturesEl.classList.add("hidden");
            return;
        }
        drawerOtFeaturesEl.classList.remove("hidden");
        const lbl = document.createElement("span");
        lbl.className = "ot-feature-label";
        lbl.textContent = "OpenType:";
        drawerOtFeaturesEl.appendChild(lbl);
        for (const tag of interesting.slice(0, 14)) {
            const pill = document.createElement("button");
            pill.type = "button";
            pill.className = "ot-feature-pill" + (state.drawerOtFeatures.has(tag) ? " active" : "");
            pill.textContent = tag;
            pill.title = `Toggle OpenType "${tag}"`;
            pill.addEventListener("click", () => {
                if (state.drawerOtFeatures.has(tag)) state.drawerOtFeatures.delete(tag);
                else state.drawerOtFeatures.add(tag);
                pill.classList.toggle("active", state.drawerOtFeatures.has(tag));
                applyDrawerOtFeatures();
            });
            drawerOtFeaturesEl.appendChild(pill);
        }
    }

    async function loadDrawerGlyphsForFace(face, fam) {
        const reqId = ++drawerGlyphRequestId;
        const primaryAlias = ensureFontFaceLoaded(face, fam.family, {
            isVariable: Boolean(fam.capabilities?.isVariable || fam.variableAxes?.length),
        });
        drawerGlyphStatus.textContent = "Inspecting OpenType tables…";
        drawerGlyphsUnicode.innerHTML = "";
        drawerGlyphsFeatures.innerHTML = "";
        glyphInspectorCard.classList.add("hidden");
        renderDrawerOtFeaturePills([]);

        if (face?.file_path && window.fontVault.inspectGlyphs) {
            let res = GLYPH_INSPECT_CACHE.get(face.file_path);
            if (!res) {
                res = await window.fontVault.inspectGlyphs(face.file_path);
                if (res && res.ok) GLYPH_INSPECT_CACHE.set(face.file_path, res);
            }
            if (reqId !== drawerGlyphRequestId) return;

            if (res && res.ok) {
                if (Array.isArray(res.variableAxes) && res.variableAxes.length > 0) {
                    face.isVariable = true;
                    face.variableAxes = res.variableAxes;
                    ensureFontFaceLoaded(face, fam.family, { isVariable: true });
                    if (!fam.variableAxes || fam.variableAxes.length === 0) {
                        fam.variableAxes = res.variableAxes;
                        fam.variableInstances = res.variableInstances || [];
                        renderDrawerVariableAxes(fam.variableAxes, fam.variableInstances);
                    }
                } else if (fam.capabilities?.isVariable && (!fam.variableAxes || fam.variableAxes.length === 0) && Array.isArray(fam.faces) && fam.faces.length > 1) {
                    // Mixed static + variable font family (e.g., VariableFont_wght.ttf + static Regular.ttf): find VF face
                    const candidates = [
                        ...fam.faces.filter((fc) => fc !== face && /variable|\bvf\b|\bvar\b/i.test(`${fc.file_path || ""} ${fc.style || ""} ${fc.ps || ""}`)),
                        ...fam.faces.filter((fc) => fc !== face),
                    ];
                    for (const cand of candidates) {
                        if (!cand?.file_path) continue;
                        let vfRes = GLYPH_INSPECT_CACHE.get(cand.file_path);
                        if (!vfRes) {
                            vfRes = await window.fontVault.inspectGlyphs(cand.file_path);
                            if (vfRes && vfRes.ok) GLYPH_INSPECT_CACHE.set(cand.file_path, vfRes);
                        }
                        if (reqId !== drawerGlyphRequestId) return;
                        if (vfRes?.ok && Array.isArray(vfRes.variableAxes) && vfRes.variableAxes.length > 0) {
                            cand.isVariable = true;
                            cand.variableAxes = vfRes.variableAxes;
                            fam.variableAxes = vfRes.variableAxes;
                            fam.variableInstances = vfRes.variableInstances || [];
                            ensureFontFaceLoaded(cand, fam.family, { isVariable: true });
                            renderDrawerVariableAxes(fam.variableAxes, fam.variableInstances);
                            break;
                        }
                    }
                }
                const uList = res.unicodeGlyphs || [];
                const fList = res.featureGlyphs || [];
                renderDrawerOtFeaturePills(res.availableFeatures || []);
                applyDrawerOtFeatures();
                glyphUnicodeCount.textContent = res.unicodeTotal > uList.length
                    ? `${uList.length} of ${res.unicodeTotal}`
                    : `${uList.length}`;
                glyphFeatureCount.textContent = res.featureTotal > fList.length
                    ? `${fList.length} of ${res.featureTotal}`
                    : `${fList.length}`;
                drawerGlyphStatus.textContent = `${res.totalGlyphs} total glyphs`;

                renderGlyphSvgGrid(drawerGlyphsUnicode, uList, false);
                if (fList.length > 0) {
                    renderGlyphSvgGrid(drawerGlyphsFeatures, fList, true);
                } else {
                    const emptyNote = document.createElement("div");
                    emptyNote.style.cssText = "grid-column:1/-1;font-size:11.5px;color:var(--text-dim);padding:6px 0;";
                    emptyNote.textContent = "No unencoded or OpenType alternate glyphs in this style.";
                    drawerGlyphsFeatures.appendChild(emptyNote);
                }

                // Auto-select the first OpenType feature glyph (or first Unicode glyph)
                const firstFeatureCell = drawerGlyphsFeatures.querySelector(".glyph-svg-cell");
                const firstUnicodeCell = drawerGlyphsUnicode.querySelector(".glyph-svg-cell");
                if (fList.length > 0 && firstFeatureCell) {
                    firstFeatureCell.classList.add("selected");
                    showSelectedGlyphInspector(fList[0]);
                } else if (uList.length > 0 && firstUnicodeCell) {
                    firstUnicodeCell.classList.add("selected");
                    showSelectedGlyphInspector(uList[0]);
                }
                return;
            }
        }

        // Fallback if font file unreadable
        drawerGlyphStatus.textContent = "";
        const glyphs = [
            ...(fam.glyphSample?.sym || []),
            ...(fam.glyphSample?.ar || []),
            ...(fam.glyphSample?.en || []).slice(0, 36),
        ];
        const fallbackGlyphs = glyphs.length > 0 ? glyphs : "أبتثجحخدذرزسشصضطظعغفقكلمنهوي٠١٢٣٤٥٦٧٨٩ABCabc123".split("");
        glyphUnicodeCount.textContent = String(fallbackGlyphs.length);
        glyphFeatureCount.textContent = "0";
        for (const ch of fallbackGlyphs) {
            const cell = document.createElement("div");
            cell.className = "glyph-cell";
            cell.style.fontFamily = `"${primaryAlias}", sans-serif`;
            cell.textContent = ch;
            drawerGlyphsUnicode.appendChild(cell);
        }
    }

    function updateDrawerWeightsOnly(fam) {
        if (!fam) return;
        const sample = getSampleForFont(fam, state.testerText);
        const isRtl = hasArabicChars(sample);
        drawerWeightsList.querySelectorAll(".weight-specimen").forEach((spec) => {
            spec.dir = isRtl ? "rtl" : "ltr";
            spec.style.textAlign = isRtl ? "right" : "left";
            spec.textContent = sample;
        });
        applyDrawerVariationSettings();
        applyDrawerOtFeatures();
    }

    function populateDevOverrideForm(fam) {
        devEditName.value = fam.family || "";
        devEditScript.value = isIconOrSymbolFont(fam) ? "SYM" : (fam.script || "AR");
        const famStyles = Array.isArray(fam.styles) ? fam.styles : [];
        const matchedEn = ENGLISH_CLASS_STYLES.find((s) => famStyles.includes(s)) || "";
        devEditEnClass.value = matchedEn;
        const w = Number(fam.opticalWeight || fam.weightClass || 400);
        const snappedW = Math.min(900, Math.max(100, Math.round(w / 100) * 100));
        devEditWeight.value = String(snappedW);
        devEditWidth.value = fam.widthProportion || "normal";
        devEditContrast.value = fam.contrast || "medium";

        devOverrideLockBadge.textContent = fam.manualOverride ? "🔒 Manual Lock Active" : "Auto-Detected";
        btnDevUnlockOverride.classList.toggle("hidden", !fam.manualOverride);

        devEditStylesAr.innerHTML = "";
        for (const st of ARABIC_EDITABLE_STYLES) {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "dev-style-toggle" + (famStyles.includes(st) ? " active" : "");
            chip.dataset.style = st;
            chip.textContent = STYLE_LABELS[st] || st;
            chip.addEventListener("click", () => chip.classList.toggle("active"));
            devEditStylesAr.appendChild(chip);
        }

        btnDevSaveOverride.onclick = async () => {
            const selectedArStyles = Array.from(devEditStylesAr.querySelectorAll(".dev-style-toggle.active")).map(
                (b) => b.dataset.style
            );
            const enClass = devEditEnClass.value;
            const mergedStyles = enClass ? [...selectedArStyles, enClass] : selectedArStyles;
            const res = await window.fontVault.saveManualOverride({
                familyId: fam.id,
                familyName: devEditName.value.trim() || fam.family,
                script: devEditScript.value,
                styles: mergedStyles,
                weightClass: Number(devEditWeight.value),
                widthProportion: devEditWidth.value,
                contrast: devEditContrast.value,
                manualOverride: true,
            });
            if (res && res.ok) {
                state.families = res.families;
                renderMainViewport();
                openDetailDrawer(fam.id);
                showToast("Saved & locked manual classification ✓", "success");
            }
        };

        btnDevUnlockOverride.onclick = async () => {
            const res = await window.fontVault.saveManualOverride({
                familyId: fam.id,
                manualOverride: false,
            });
            if (res && res.ok) {
                state.families = res.families;
                renderMainViewport();
                openDetailDrawer(fam.id);
                showToast("Unlocked manual override & re-detected ✓", "info");
            }
        };
    }

    // -----------------------------------------------------------------
    // EDITORIAL FAMILY DETAIL DRAWER
    // -----------------------------------------------------------------
    function openDetailDrawer(familyId) {
        const fam = findKnownFamily(familyId);
        if (!fam) return;
        state.selectedFamilyId = familyId;
        state.drawerOtFeatures.clear();
        if (fam.isExperimentalSource && !fam.expHydrated && Date.now() >= state.expSecurityCooldownUntil) {
            scheduleExpLazyHydration([fam.id], true);
        }
        detailDrawer.classList.remove("hidden");
        drawerDeleteConfirm.classList.add("hidden");

        drawerFamilyName.textContent = fam.family;
        if (drawerFoundryBtn) {
            if (fam.foundry) {
                drawerFoundryBtn.textContent = `By ${fam.foundry}`;
                drawerFoundryBtn.classList.remove("hidden");
                drawerFoundryBtn.onclick = () => openFoundryPage(fam.foundry);
            } else {
                drawerFoundryBtn.classList.add("hidden");
                drawerFoundryBtn.onclick = null;
            }
        }
        if (drawerFontDesc) {
            const trustedBioSources = new Set([
                "myfonts",
                "fontsinuse",
                "wikipedia",
                "google fonts",
                "googlefonts",
                "adobe fonts",
                "typography reference",
            ]);
            const localBio = fam.fontDescription || (fam.source === "fondfont" && fam.caption ? String(fam.caption).split("\nDownload target:")[0] : "");
            if (localBio && localBio.length >= 18) {
                drawerFontDesc.textContent = localBio;
                drawerFontDesc.classList.remove("hidden");
            } else {
                drawerFontDesc.classList.add("hidden");
                drawerFontDesc.textContent = "";
            }
            const hasTrustedBio =
                trustedBioSources.has(String(fam.fontDescriptionSource || "").toLowerCase()) &&
                (fam.fontDescription || "").length >= 60;
            if (!hasTrustedBio && window.fontVault.getFontBio) {
                const targetId = fam.id;
                window.fontVault.getFontBio(targetId).then((bioRes) => {
                    if (state.selectedFamilyId !== targetId || !bioRes?.ok) return;
                    const srcLower = String(bioRes.source || "").toLowerCase();
                    if (bioRes.description && (trustedBioSources.has(srcLower) || !localBio || bioRes.description.length > localBio.length)) {
                        fam.fontDescription = bioRes.description;
                        fam.fontDescriptionSource = bioRes.source || "web";
                        drawerFontDesc.textContent = bioRes.description;
                        drawerFontDesc.classList.remove("hidden");
                    }
                    if (bioRes.foundry && !fam.foundry) {
                        fam.foundry = bioRes.foundry;
                        if (drawerFoundryBtn) {
                            drawerFoundryBtn.textContent = `By ${fam.foundry}`;
                            drawerFoundryBtn.classList.remove("hidden");
                            drawerFoundryBtn.onclick = () => openFoundryPage(fam.foundry);
                        }
                        renderFoundriesSidebar();
                    }
                }).catch(() => {});
            }
        }
        drawerScriptBadge.textContent = isIconOrSymbolFont(fam) ? "ICON" : (fam.script || "AR");
        const wCount = fam.stylesCount || fam.faces?.length || 1;
        drawerWeightsBadge.textContent = `${wCount} ${wCount === 1 ? "Style" : "Styles"}`;
        if (drawerVerifiedBadge) {
            drawerVerifiedBadge.classList.toggle("hidden", !fam.verifiedFoundry);
        }
        if (drawerFiuLink) {
            if (fam.fontsInUseUrl) {
                drawerFiuLink.classList.remove("hidden");
                drawerFiuLink.textContent = fam.fontsInUseCount > 0 ? `FontsInUse (${fam.fontsInUseCount}) ↗` : "FontsInUse ↗";
                drawerFiuLink.onclick = () => window.fontVault.openExternalUrl(fam.fontsInUseUrl);
            } else {
                drawerFiuLink.classList.add("hidden");
                drawerFiuLink.onclick = null;
            }
        }
        if (drawerBehanceLink) {
            if (fam.behanceUrl) {
                drawerBehanceLink.classList.remove("hidden");
                drawerBehanceLink.onclick = () => window.fontVault.openExternalUrl(fam.behanceUrl);
            } else {
                drawerBehanceLink.classList.add("hidden");
                drawerBehanceLink.onclick = null;
            }
        }
        populateDrawerMirrorsDropdown(fam);
        populateAfFamilyExtras(fam);
        queueLazyPosterFetch(fam.id, true);
        if (fam.isSnapshotCatalog && !fam._detailsLoaded && window.fontVault.v8GetFontDetails) {
            const curCid = fam.canonicalId || fam.id;
            window.fontVault.v8GetFontDetails(curCid).then((dRes) => {
                if (!dRes?.ok || !dRes.family) return;
                Object.assign(fam, dRes.family, { _detailsLoaded: true });
                state.v8ByCanonicalId.set(fam.canonicalId, fam);
                if (state.selectedFamilyId === fam.id) {
                    openDetailDrawer(fam.id);
                }
            }).catch(() => {});
        }

        const activated = isFamilyActivated(fam);
        btnDrawerActivateAll.textContent = getActivationButtonText(fam, activated, true);
        btnDrawerActivateAll.className = activated ? "btn-danger-ghost flex-1" : "btn-primary flex-1";
        btnDrawerActivateAll.onclick = () => toggleFamilyActivation(fam);

        if (btnDrawerPin) {
            const pinned = state.pinnedIds.has(fam.id);
            btnDrawerPin.textContent = pinned ? "★ Pinned" : "☆ Compare";
            btnDrawerPin.onclick = () => {
                togglePinFamily(fam.id);
                const nowPinned = state.pinnedIds.has(fam.id);
                btnDrawerPin.textContent = nowPinned ? "★ Pinned" : "☆ Compare";
            };
        }
        if (drawerMoreMenu) drawerMoreMenu.classList.add("hidden");
        if (btnDrawerMore && drawerMoreMenu) {
            btnDrawerMore.onclick = (ev) => {
                ev.stopPropagation();
                drawerMoreMenu.classList.toggle("hidden");
            };
        }
        if (btnDmCopyFamily) {
            btnDmCopyFamily.onclick = async () => {
                drawerMoreMenu.classList.add("hidden");
                await navigator.clipboard.writeText(fam.family || "");
                showToast(`Copied "${fam.family}" ✓`, "success");
            };
        }
        if (btnDmAddThumb) {
            btnDmAddThumb.onclick = async () => {
                drawerMoreMenu.classList.add("hidden");
                await pickCustomThumbForFamily(fam.id);
            };
        }
        if (btnDmWebPicker) {
            btnDmWebPicker.onclick = () => {
                drawerMoreMenu.classList.add("hidden");
                openWebPickerModal(fam);
            };
        }
        if (btnDmCollection) {
            btnDmCollection.onclick = () => {
                drawerMoreMenu.classList.add("hidden");
                openCollectionModalForFamily(fam);
            };
        }
        if (btnDmExportZip) {
            btnDmExportZip.onclick = async () => {
                drawerMoreMenu.classList.add("hidden");
                if (!window.fontVault.exportFontsZip) return;
                const res = await window.fontVault.exportFontsZip([fam.id], fam.family);
                if (res && !res.canceled && res.ok) {
                    showToast(`Packaged ${res.fileCount} font file(s) to ${res.filePath} ✓`, "success");
                } else if (res && !res.canceled && !res.ok) {
                    showToast(res.error || "Export failed", "error");
                }
            };
        }
        if (btnDmCopyPs) {
            btnDmCopyPs.onclick = async () => {
                drawerMoreMenu.classList.add("hidden");
                const ps = getPrimaryFace(fam)?.ps || fam.postscript || fam.family || "";
                await navigator.clipboard.writeText(ps);
                showToast(`Copied PostScript "${ps}" ✓`, "success");
            };
        }
        if (btnDmReveal) {
            btnDmReveal.onclick = () => {
                drawerMoreMenu.classList.add("hidden");
                const p = getPrimaryFace(fam)?.file_path;
                if (p) window.fontVault.revealPath(p);
                else showToast("File path unavailable", "info");
            };
        }
        if (btnDmDelete) {
            btnDmDelete.onclick = () => {
                drawerMoreMenu.classList.add("hidden");
                drawerDeleteConfirm.classList.remove("hidden");
            };
        }

        btnDrawerWebFetch.onclick = () => triggerPerFontWebFetch(fam);

        btnDrawerReveal.onclick = () => {
            const p = getPrimaryFace(fam)?.file_path;
            if (p) window.fontVault.revealPath(p);
        };

        btnDrawerDelete.onclick = () => {
            drawerDeleteConfirm.classList.toggle("hidden");
        };
        btnDrawerCancelDelete.onclick = () => {
            drawerDeleteConfirm.classList.add("hidden");
        };
        btnDrawerConfirmDelete.onclick = async () => {
            const res = await window.fontVault.deleteFamily(fam.id);
            if (res && res.ok) {
                state.families = res.families;
                if (res.activationMap) state.activationMap = res.activationMap;
                closeDetailDrawer();
                renderMainViewport();
                showToast(`Deleted ${fam.family} from Vault ✓`, "info");
            }
        };

        const thumbs = getFamilyThumbnails(fam);
        const allDrawerImgs =
            thumbs.length > 0 ? thumbs : (fam.packPosterPath && isAllowedThumbPath(fam, fam.packPosterPath) ? [fam.packPosterPath] : []);
        drawerThumbsWrap.classList.remove("hidden");
        drawerThumbsStrip.innerHTML = "";
        if (drawerThumbsHint) drawerThumbsHint.classList.toggle("hidden", allDrawerImgs.length > 0);
        if (allDrawerImgs.length > 0) {
            allDrawerImgs.forEach((tp, idx) => {
                const wrapThumb = document.createElement("div");
                wrapThumb.className = "thumb-item-wrap";

                const img = document.createElement("img");
                img.className = "drawer-thumb-item";
                img.src = toFileUrl(tp);
                img.addEventListener("click", () => openLightbox(toFileUrl(tp)));

                if (idx === 0 && thumbs.length > 0) {
                    const covBadge = document.createElement("span");
                    covBadge.className = "thumb-cover-badge";
                    covBadge.textContent = "Cover";
                    wrapThumb.appendChild(covBadge);
                } else if (thumbs.includes(tp)) {
                    const covBtn = document.createElement("button");
                    covBtn.type = "button";
                    covBtn.className = "thumb-cover-btn";
                    covBtn.textContent = "Set Cover";
                    covBtn.title = "Use this image as the font card cover";
                    covBtn.addEventListener("click", async (ev) => {
                        ev.stopPropagation();
                        await setPrimaryThumbnailForFamily(fam.id, tp);
                    });
                    wrapThumb.appendChild(covBtn);
                }

                const rmBtn = document.createElement("button");
                rmBtn.className = "thumb-remove-btn";
                rmBtn.textContent = "×";
                rmBtn.title = "Remove this thumbnail";
                rmBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    removeSpecificThumbnail(fam.id, tp);
                });

                wrapThumb.appendChild(img);
                wrapThumb.appendChild(rmBtn);
                drawerThumbsStrip.appendChild(wrapThumb);
            });
        }
        if (btnDrawerAddThumb) btnDrawerAddThumb.onclick = () => pickCustomThumbForFamily(fam.id);
        if (btnDrawerPickWeb) btnDrawerPickWeb.onclick = () => openWebPickerModal(fam);
        if (btnDrawerCopyPng) btnDrawerCopyPng.onclick = () => copyDrawerSpecimenPng(fam);
        if (btnDrawerCopySvg) btnDrawerCopySvg.onclick = () => copyDrawerSpecimenSvg(fam);

        drawerTagsEl.innerHTML = "";
        for (const st of fam.styles || []) {
            const tag = document.createElement("span");
            tag.className = "drawer-tag";
            tag.textContent = STYLE_LABELS[st] || st;
            drawerTagsEl.appendChild(tag);
        }

        if (fam.caption && fam.caption.trim()) {
            drawerCaptionBox.classList.remove("hidden");
            drawerCaptionText.textContent = fam.caption.trim();
        } else {
            drawerCaptionBox.classList.add("hidden");
        }

        // Developer Metadata & Filter Override Panel
        populateDevOverrideForm(fam);
        drawerDevJson.textContent = JSON.stringify(
            {
                id: fam.id,
                postscript: fam.postscript,
                source: fam.source,
                manualOverride: Boolean(fam.manualOverride),
                messageId: fam.messageId,
                weightClass: fam.weightClass,
                opticalWeight: fam.opticalWeight,
                contrast: fam.contrast,
                contrastRatio: fam.contrastRatio,
                widthProportion: fam.widthProportion,
                capabilities: fam.capabilities,
                webLookupStatus: fam.webLookupStatus || "not_checked",
                webSource: fam.webSource || null,
                thumbnailsCount: thumbs.length,
            },
            null,
            2
        );

        // Sync Drawer Specimen Bar state without stealing focus if user is already editing inside drawer
        if (document.activeElement !== drawerTesterText) {
            drawerTesterText.value = state.testerText;
        }
        populatePresetSelects(state.testerText);

        drawerWeightsList.innerHTML = "";
        const sample = getSampleForFont(fam, state.testerText);
        const isRtl = hasArabicChars(sample);
        const isVarFam = Boolean(fam.capabilities?.isVariable || (fam.variableAxes && fam.variableAxes.length > 0));

        for (const face of fam.faces || []) {
            const alias = ensureFontFaceLoaded(face, fam.family, { isVariable: isVarFam });
            const faceActive = isFaceActivated(fam, face.ps);

            const item = document.createElement("div");
            item.className = "weight-item";

            const top = document.createElement("div");
            top.className = "weight-item-top";

            const info = document.createElement("div");
            const isVarStyle = Boolean(face.isVariable || face.variableAxes?.length > 0 || (isVarFam && /variable|\bvf\b|\bvar\b/i.test(`${face.file_path || ""} ${face.style || ""} ${face.ps || ""}`)));
            info.innerHTML = `<div class="weight-title">${face.style || "Regular"}${isVarStyle ? ' <span class="badge-pill" style="font-size:9.5px;padding:1px 6px;margin-left:5px;">Variable</span>' : ""}</div><div class="weight-ps dev-only">${face.ps}</div>`;

            const btn = document.createElement("button");
            btn.className = "btn-activate" + (faceActive ? " is-active" : "");
            btn.textContent = faceActive ? "✓ Active" : "Activate";
            btn.addEventListener("click", () => toggleSingleWeightActivation(fam, face.ps));

            top.appendChild(info);
            top.appendChild(btn);

            const spec = document.createElement("div");
            spec.className = "weight-specimen";
            spec.style.fontFamily = `"${alias}", sans-serif`;
            spec.dir = isRtl ? "rtl" : "ltr";
            spec.style.textAlign = isRtl ? "right" : "left";
            spec.textContent = sample;

            item.appendChild(top);
            item.appendChild(spec);
            drawerWeightsList.appendChild(item);
        }

        let initialAxes = Array.isArray(fam.variableAxes) ? fam.variableAxes : [];
        if (initialAxes.length === 0 && (fam.isVariable || fam.capabilities?.isVariable)) {
            const wMin = Number(fam.weightMin || 100);
            const wMax = Number(fam.weightMax || 900);
            if (wMax > wMin) {
                initialAxes = [{
                    tag: "wght",
                    name: "Weight",
                    minValue: wMin,
                    maxValue: wMax,
                    defaultValue: Math.max(wMin, Math.min(wMax, 400)),
                }];
            }
            const wdMin = Number(fam.widthMin || 0);
            const wdMax = Number(fam.widthMax || 0);
            if (wdMax > wdMin && wdMax >= 50) {
                initialAxes.push({
                    tag: "wdth",
                    name: "Width",
                    minValue: wdMin,
                    maxValue: wdMax,
                    defaultValue: Math.max(wdMin, Math.min(wdMax, 100)),
                });
            }
        }
        renderDrawerVariableAxes(initialAxes, fam.variableInstances || []);

        // OpenType Feature Glyphs & Character Glyph Map (with weight/style tabs)
        const faces = fam.faces || [];
        const primary = getPrimaryFace(fam);
        drawerGlyphFaceTabs.innerHTML = "";
        if (faces.length > 1) {
            for (const fc of faces) {
                const tab = document.createElement("button");
                tab.type = "button";
                tab.className = "glyph-face-tab" + (fc.ps === primary?.ps ? " active" : "");
                tab.textContent = fc.style || fc.ps || "Style";
                tab.addEventListener("click", () => {
                    drawerGlyphFaceTabs.querySelectorAll(".glyph-face-tab").forEach((t) => t.classList.remove("active"));
                    tab.classList.add("active");
                    loadDrawerGlyphsForFace(fc, fam);
                });
                drawerGlyphFaceTabs.appendChild(tab);
            }
        }
        loadDrawerGlyphsForFace(primary, fam);

        syncSelectionHighlight();
    }

    function closeDetailDrawer() {
        state.selectedFamilyId = null;
        detailDrawer.classList.add("hidden");
        syncSelectionHighlight();
    }
    btnCloseDrawer.addEventListener("click", closeDetailDrawer);

    // -----------------------------------------------------------------
    // ADOBE LIVE ACTIVATION & DEVELOPER WEB IMAGE FETCHING
    // -----------------------------------------------------------------
    async function toggleFamilyActivation(fam) {
        const active = isFamilyActivated(fam);
        if (!active && fam?.isSnapshotCatalog && !fam.downloaded && !hasDirectArchiveMirror(fam)) {
            const firstM = fam.mirrors?.[0];
            const extUrl = firstM?.pageUrl || firstM?.url;
            if (extUrl) {
                if (firstM?.passwordHint) {
                    try { await navigator.clipboard.writeText(firstM.passwordHint); } catch {}
                    showToast(`Opened source page (ZIP password copied: ${firstM.passwordHint})`, "info");
                } else {
                    showToast(`Opened source page for "${fam.family}"`, "info");
                }
                window.fontVault.openExternal(extUrl);
            }
            return;
        }
        if (!active && fam?.isExperimentalSource && fam.expStatus === "external_only") {
            const extUrl = fam.expExternalDownloadUrl || fam.expSourceUrl;
            if (extUrl) {
                window.fontVault.openExternal(extUrl);
                showToast(`Opened external download page for "${fam.family}"`, "info");
            }
            return;
        }
        try {
            if (!active && fam?.isSnapshotCatalog && !fam.downloaded) {
                showToast(`Downloading ${fam.family} from mirrors…`, "info");
            } else if (!active && fam?.isExperimentalSource && fam.expStatus === "catalog_only") {
                showToast(`Downloading & extracting ${fam.family} into R&D sandbox…`, "info");
            }
            const res = active
                ? await window.fontVault.deactivateFont(fam.id, null, true)
                : await window.fontVault.activateFont(fam.id, null);

            if (res && res.ok) {
                if (res.v8Family) {
                    applyDownloadedV8FamilyUpdate(res.v8Family, res.vaultFamily);
                }
                if (Array.isArray(res.expFamilies)) {
                    state.expFamilies = res.expFamilies;
                    if (res.expStats) state.expStats = res.expStats;
                }
                state.activationMap = res.activationMap || state.activationMap;
                state.adobeCommonWritable = Boolean(res.adobeCommonWritable);
                renderDiscoverView();
                renderMainViewport();
                if (state.selectedFamilyId === fam.id) openDetailDrawer(fam.id);
                if (!active && !state.savedConfigHint?.settings?.seenAdobeGuide) {
                    state.savedConfigHint.settings = { ...(state.savedConfigHint.settings || {}), seenAdobeGuide: true };
                    window.fontVault.savePreferences({ settings: { seenAdobeGuide: true } }).catch(() => {});
                    showToast(`Activated ${fam.family} ✓ — Open Window → Extensions → Favorite Fonts Sync in PS/AI/AE`, "success", {
                        actionLabel: "Show Guide",
                        onAction: () => adobeGuidePopover && adobeGuidePopover.classList.remove("hidden"),
                    });
                } else {
                    const srcHint = res.mirrorUsed?.label ? ` via ${res.mirrorUsed.label}` : "";
                    showToast(
                        active ? `Deactivated ${fam.family}` : `Activated ${fam.family} in Adobe${srcHint} ✓`,
                        active ? "info" : "success"
                    );
                }
            }
        } catch (err) {
            const firstExt = fam?.mirrors?.find((m) => m.pageUrl || m.url);
            if (firstExt && /mirror|download|fail|html/i.test(String(err.message))) {
                showToast(`Direct mirror failed for ${fam.family}`, "error", {
                    actionLabel: "Open Source Page ↗",
                    onAction: () => window.fontVault.openExternalUrl(firstExt.pageUrl || firstExt.url),
                });
            } else {
                showToast(`Error: ${err.message}`, "error");
            }
        }
    }

    async function toggleSingleWeightActivation(fam, postscript) {
        const active = isFaceActivated(fam, postscript);
        try {
            const res = active
                ? await window.fontVault.deactivateFont(fam.id, [postscript], true)
                : await window.fontVault.activateFont(fam.id, [postscript]);
            if (res && res.ok) {
                state.activationMap = res.activationMap || state.activationMap;
                renderMainViewport();
                if (state.selectedFamilyId === fam.id) openDetailDrawer(fam.id);
                showToast(active ? `Deactivated ${postscript}` : `Activated ${postscript} in Adobe ✓`, active ? "info" : "success");
            }
        } catch (err) {
            showToast(`Error: ${err.message}`, "error");
        }
    }

    async function triggerPerFontWebFetch(fam) {
        showToast(`Searching verified web sources for "${fam.family}"…`);
        try {
            const res = await window.fontVault.fetchWebForFamily(fam.id, true);
            if (res && res.ok) {
                state.families = res.families || state.families;
                renderMainViewport();
                if (state.selectedFamilyId === fam.id) openDetailDrawer(fam.id);
                if (res.verified && res.addedCount > 0) {
                    showToast(`Verified ${res.addedCount} image(s) from ${res.source} ✓`, "success");
                } else {
                    showToast(`No exact official web match found for "${fam.family}" (kept clean specimen).`, "info");
                }
            }
        } catch (err) {
            showToast(`Web fetch failed: ${err.message}`, "error");
        }
    }

    async function runBatchWebFetch(opts = {}) {
        btnBatchWebThumbs.disabled = true;
        if (btnBatchWebOptions) btnBatchWebOptions.disabled = true;
        syncBanner.classList.remove("hidden");
        syncBannerText.textContent = "Fetching missing thumbnails, descriptions, and foundries from trusted sources…";
        try {
            const res = await window.fontVault.batchFetchWebThumbnails({
                includeBiosForExistingThumbs: true,
                ...opts,
            });
            syncBanner.classList.add("hidden");
            if (res && res.ok) {
                state.families = res.families || state.families;
                renderFoundriesSidebar();
                renderMainViewport();
                const metaCount = Number(res.enrichedMetaCount || 0);
                const stillIds = Array.isArray(res.stillMissingIds) ? res.stillMissingIds : [];
                const toastOpts = stillIds.length > 0
                    ? {
                        actionLabel: `Show Unmatched (${stillIds.length})`,
                        onAction: () => {
                            state.onlyMissingThumbIds = new Set(stillIds);
                            renderMainViewport();
                        },
                    }
                    : null;
                if (res.cancelled) {
                    showToast(`Metadata lookup stopped (${res.verifiedCount} posters, ${metaCount} bios out of ${res.checked})`, "info", toastOpts);
                } else if (res.total === 0) {
                    showToast("All fonts in scope already have thumbnails & trusted metadata ✓", "info");
                } else {
                    showToast(`Metadata lookup complete: ${res.verifiedCount} posters & ${metaCount} bios updated (${res.checked} checked) ✓`, "success", toastOpts);
                }
            }
        } finally {
            syncBanner.classList.add("hidden");
            btnBatchWebThumbs.disabled = false;
            if (btnBatchWebOptions) btnBatchWebOptions.disabled = false;
        }
    }

    btnBatchWebThumbs.addEventListener("click", () => runBatchWebFetch({ includeBiosForExistingThumbs: true }));
    if (btnBatchWebOptions && batchWebModal) {
        btnBatchWebOptions.addEventListener("click", () => {
            if (bwScopeLabel) {
                const list = state.currentFilteredList || [];
                const missingThumb = list.filter((f) => !(f.thumbnails && f.thumbnails.length > 0)).length;
                bwScopeLabel.textContent = `Only fonts in current filtered view (${list.length} total, ${missingThumb} without thumbnails)`;
            }
            batchWebModal.classList.remove("hidden");
        });
    }
    const closeBatchWebModal = () => batchWebModal && batchWebModal.classList.add("hidden");
    if (btnCloseBatchWeb) btnCloseBatchWeb.addEventListener("click", closeBatchWebModal);
    if (btnBwCancel) btnBwCancel.addEventListener("click", closeBatchWebModal);
    if (batchWebModal) {
        batchWebModal.addEventListener("click", (ev) => {
            if (ev.target === batchWebModal) closeBatchWebModal();
        });
    }
    if (btnBwStart) {
        btnBwStart.addEventListener("click", async () => {
            const useScope = Boolean(bwScopeCurrent && bwScopeCurrent.checked);
            const includeBiosForExistingThumbs = bwIncludeBios ? Boolean(bwIncludeBios.checked) : true;
            const retryUnfound = Boolean(bwRetryUnfound && bwRetryUnfound.checked);
            const scopeIds = useScope ? (state.currentFilteredList || []).map((f) => f.id) : null;
            closeBatchWebModal();
            await runBatchWebFetch({ scopeIds, retryUnfound, includeBiosForExistingThumbs });
        });
    }

    btnOpenCache.addEventListener("click", () => window.fontVault.openVaultDataFolder());
    btnGrantCommon.addEventListener("click", async () => {
        const res = await window.fontVault.grantCommonFontsAccess();
        state.adobeCommonWritable = Boolean(res && res.ok);
        updateCounters();
        showToast(state.adobeCommonWritable ? "Unlocked Common Files\\Adobe\\Fonts ✓" : "Permission unchanged", state.adobeCommonWritable ? "success" : "info");
    });

    function formatSyncSummary(sum) {
        if (!sum) return "Watched folders synced ✓";
        const parts = [];
        if (sum.addedFontsCount > 0) parts.push(`+${sum.addedFontsCount} fonts`);
        if (sum.addedPhotosCount > 0) parts.push(`+${sum.addedPhotosCount} photos`);
        if (sum.movedFontsCount > 0) parts.push(`${sum.movedFontsCount} moved`);
        if (sum.removedFontsCount > 0) parts.push(`${sum.removedFontsCount} removed`);
        if (parts.length === 0) return "All watched folders up to date ✓";
        return `Synced folders: ${parts.join(", ")} ✓`;
    }

    async function triggerRefreshWatchedFolders(btnToDisable) {
        if (!window.fontVault.refreshWatchedFolders) return;
        if (btnToDisable) btnToDisable.disabled = true;
        showToast("Checking watched folders for changes…");
        try {
            const res = await window.fontVault.refreshWatchedFolders();
            if (res && res.ok) {
                state.families = res.families || state.families;
                state.activationMap = res.activationMap || state.activationMap;
                state.savedConfigHint.watchedFolders = res.watchedFolders || [];
                renderWatchedFoldersList();
                renderMainViewport();
                if (res.summary?.offlineFolders?.length) {
                    showToast(`Offline drive/folder skipped: ${res.summary.offlineFolders[0]}`, "info");
                }
                showToast(formatSyncSummary(res.summary), res.summary?.changed ? "success" : "info");
            }
        } catch (err) {
            showToast(`Folder refresh failed: ${err.message}`, "error");
        } finally {
            if (btnToDisable) btnToDisable.disabled = false;
        }
    }

    btnScanSystemFonts.addEventListener("click", async () => {
        btnScanSystemFonts.disabled = true;
        showToast("Scanning system & Adobe fonts (Arabic + English)…");
        try {
            const res = await window.fontVault.scanSystemFonts();
            if (res && res.ok) {
                state.families = res.families || state.families;
                renderMainViewport();
                showToast(
                    `Scanned ${res.scannedCount} system fonts: ${res.newFamiliesCount} new families added, ${res.markedExisting} existing marked ✓`,
                    "success"
                );
            }
        } catch (err) {
            showToast(`System font scan failed: ${err.message}`, "error");
        } finally {
            btnScanSystemFonts.disabled = false;
        }
    });

    function updateRootConfigUI(cfg) {
        if (!cfg) return;
        state.rootConfig = cfg;
        devRootPathEl.textContent = cfg.activeDir || "AppData";
        devRootPathEl.title = cfg.activeDir || "";
        [btnRootAppData, btnRootPortable, btnRootCustom].forEach((b) => {
            b.classList.toggle("active", b.dataset.mode === cfg.mode);
        });
    }

    async function switchRootFolder(mode, customPath = "") {
        const migrateData = chkRootMigrate ? chkRootMigrate.checked : true;
        showToast("Switching Vault root directory…");
        try {
            const res = await window.fontVault.changeRootFolder({ mode, customPath, migrateData });
            if (res && res.ok) {
                updateRootConfigUI(res.rootConfig);
                state.families = res.families || [];
                state.registeredFonts.clear();
                fontFacesEl.textContent = "";
                renderMainViewport();
                showToast(`Root folder active: ${res.rootConfig?.activeDir} ✓`, "success");
            }
        } catch (err) {
            showToast(`Failed to switch root folder: ${err.message}`, "error");
        }
    }

    btnRootAppData.addEventListener("click", () => switchRootFolder("appdata"));
    btnRootPortable.addEventListener("click", () => switchRootFolder("portable"));
    btnRootCustom.addEventListener("click", async () => {
        const pick = await window.fontVault.pickCustomRootFolder();
        if (pick && !pick.canceled && pick.path) {
            await switchRootFolder("custom", pick.path);
        }
    });

    function applyDevThumbHeight(px, persist = false) {
        const clean = Math.min(340, Math.max(110, Number(px) || 190));
        state.devThumbHeight = clean;
        devThumbSizeSlider.value = String(clean);
        devThumbSizeVal.textContent = `${clean}px`;
        vaultViewport.style.setProperty("--thumb-height", `${clean}px`);
        if (persist) {
            window.fontVault.savePreferences({ devThumbHeight: clean }).catch(() => {});
        }
    }

    devThumbSizeSlider.addEventListener("input", () => applyDevThumbHeight(devThumbSizeSlider.value, false));
    devThumbSizeSlider.addEventListener("change", () => applyDevThumbHeight(devThumbSizeSlider.value, true));

    // Clipboard Ctrl+V image paste + Drawer thumbnail dropzone
    if (drawerThumbsWrap) {
        drawerThumbsWrap.addEventListener("dragover", (ev) => {
            if (!state.selectedFamilyId) return;
            ev.preventDefault();
            drawerThumbsWrap.classList.add("drag-over");
        });
        drawerThumbsWrap.addEventListener("dragleave", () => {
            drawerThumbsWrap.classList.remove("drag-over");
        });
        drawerThumbsWrap.addEventListener("drop", async (ev) => {
            drawerThumbsWrap.classList.remove("drag-over");
            if (!state.selectedFamilyId || !ev.dataTransfer?.files?.length) return;
            const imgFiles = Array.from(ev.dataTransfer.files)
                .map((f) => window.fontVault.getPathForFile(f))
                .filter((p) => p && /\.(jpg|jpeg|png|webp)$/i.test(p));
            if (imgFiles.length > 0) {
                ev.preventDefault();
                ev.stopPropagation();
                for (const p of imgFiles) {
                    await attachCustomThumbToFamily(state.selectedFamilyId, { filePath: p, setAsCover: false });
                }
            }
        });
    }

    document.addEventListener("paste", async (ev) => {
        if (detailDrawer.classList.contains("hidden") || !state.selectedFamilyId) return;
        const items = Array.from(ev.clipboardData?.items || []);
        const imgItem = items.find((it) => it.type && it.type.startsWith("image/"));
        if (!imgItem) return;
        const file = imgItem.getAsFile();
        if (!file) return;
        ev.preventDefault();
        const reader = new FileReader();
        reader.onload = async () => {
            const dataUrl = String(reader.result || "");
            if (dataUrl.startsWith("data:image/")) {
                await attachCustomThumbToFamily(state.selectedFamilyId, { imageDataUrl: dataUrl, setAsCover: false });
            }
        };
        reader.readAsDataURL(file);
    });

    async function removeSpecificThumbnail(familyId, thumbPath) {
        try {
            const res = await window.fontVault.removeThumbnail(familyId, thumbPath);
            if (res && res.ok) {
                state.families = res.families || state.families;
                renderMainViewport();
                if (state.selectedFamilyId === familyId) openDetailDrawer(familyId);
                showToast("Thumbnail removed ✓", "info");
            }
        } catch (err) {
            showToast(`Could not remove thumbnail: ${err.message}`, "error");
        }
    }

    async function pickCustomThumbForFamily(familyId) {
        if (!window.fontVault.pickAndAddCustomThumbnail) return;
        const res = await window.fontVault.pickAndAddCustomThumbnail(familyId, false);
        if (res && !res.canceled && res.ok) {
            state.families = res.families || state.families;
            renderMainViewport();
            if (state.selectedFamilyId === familyId) openDetailDrawer(familyId);
            showToast("Custom thumbnail attached ✓", "success");
        } else if (res && res.error) {
            showToast(res.error, "error");
        }
    }

    async function attachCustomThumbToFamily(familyId, payload) {
        if (!window.fontVault.addCustomThumbnail) return false;
        const res = await window.fontVault.addCustomThumbnail({ familyId, ...payload });
        if (res && res.ok) {
            state.families = res.families || state.families;
            renderMainViewport();
            if (state.selectedFamilyId === familyId) openDetailDrawer(familyId);
            showToast("Custom thumbnail attached ✓", "success");
            return true;
        }
        if (res && res.error) showToast(res.error, "error");
        return false;
    }

    async function setPrimaryThumbnailForFamily(familyId, thumbPath) {
        if (!window.fontVault.setPrimaryThumbnail) return;
        const res = await window.fontVault.setPrimaryThumbnail(familyId, thumbPath);
        if (res && res.ok) {
            state.families = res.families || state.families;
            renderMainViewport();
            if (state.selectedFamilyId === familyId) openDetailDrawer(familyId);
            showToast("Cover thumbnail updated ✓", "success");
        }
    }

    async function copyDrawerSpecimenPng(fam) {
        const primary = getPrimaryFace(fam);
        if (!primary) return;
        const alias = ensureFontFaceLoaded(primary, fam.family, {
            isVariable: Boolean(fam.capabilities?.isVariable || fam.variableAxes?.length),
        });
        const txt = (drawerTesterText?.value || state.testerText || "").trim() || getSampleForFont(fam, state.testerText);
        const fontPx = Math.max(48, Math.min(144, (Number(drawerSizeSlider?.value) || 36) * 2));
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        const fontStr = `${fontPx}px "${alias}", sans-serif`;
        try { await document.fonts.load(fontStr, txt); } catch {}
        ctx.font = fontStr;
        const measured = ctx.measureText(txt);
        const padX = 48;
        const padY = 40;
        canvas.width = Math.min(3200, Math.max(240, Math.ceil(measured.width) + padX * 2));
        canvas.height = Math.min(1200, Math.max(140, Math.ceil(fontPx * 1.9) + padY * 2));
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.font = fontStr;
        ctx.fillStyle = state.lightTheme ? "#111827" : "#F4F4F5";
        ctx.textBaseline = "middle";
        const isRtl = hasArabicChars(txt);
        ctx.direction = isRtl ? "rtl" : "ltr";
        ctx.textAlign = "center";
        ctx.fillText(txt, canvas.width / 2, canvas.height / 2);
        canvas.toBlob(async (blob) => {
            if (!blob) return;
            try {
                await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
                showToast("Copied specimen PNG to clipboard ✓", "success");
            } catch (err) {
                showToast(`Could not copy PNG: ${err.message}`, "error");
            }
        }, "image/png");
    }

    async function copyDrawerSpecimenSvg(fam) {
        const primary = getPrimaryFace(fam);
        if (!primary?.file_path || !window.fontVault.renderSpecimenSvg) return;
        const txt = (drawerTesterText?.value || state.testerText || "").trim() || getSampleForFont(fam, state.testerText);
        const res = await window.fontVault.renderSpecimenSvg(primary.file_path, txt, 96);
        if (res && res.ok && res.svg) {
            try {
                await navigator.clipboard.writeText(res.svg);
                showToast("Copied editable vector SVG ✓", "success");
            } catch (err) {
                showToast(`Clipboard error: ${err.message}`, "error");
            }
        } else {
            showToast(res?.error || "Could not render SVG for this font", "error");
        }
    }

    // -----------------------------------------------------------------
    // INTERACTIVE WEB IMAGE PICKER MODAL
    // -----------------------------------------------------------------
    let wpCurrentFamily = null;
    let wpSelected = new Map();

    const closeWebPickerModal = () => {
        if (webPickerModal) webPickerModal.classList.add("hidden");
    };
    if (btnCloseWebPicker) btnCloseWebPicker.addEventListener("click", closeWebPickerModal);
    if (btnWpCancel) btnWpCancel.addEventListener("click", closeWebPickerModal);
    if (webPickerModal) {
        webPickerModal.addEventListener("click", (ev) => {
            if (ev.target === webPickerModal) closeWebPickerModal();
        });
    }
    if (btnWpGoogle) {
        btnWpGoogle.addEventListener("click", () => {
            const q = encodeURIComponent(`${wpCurrentFamily?.family || ""} font specimen`);
            window.fontVault.openExternalUrl(`https://www.google.com/search?tbm=isch&q=${q}`);
        });
    }
    if (btnWpBehance) {
        btnWpBehance.addEventListener("click", () => {
            const q = encodeURIComponent(`${wpCurrentFamily?.family || ""} typeface`);
            window.fontVault.openExternalUrl(`https://www.behance.net/search/projects?search=${q}`);
        });
    }
    if (btnWpSave) {
        btnWpSave.addEventListener("click", async () => {
            if (!wpCurrentFamily || wpSelected.size === 0 || !window.fontVault.saveSelectedWebThumbnails) return;
            btnWpSave.disabled = true;
            btnWpSave.textContent = "Saving…";
            try {
                const res = await window.fontVault.saveSelectedWebThumbnails(
                    wpCurrentFamily.id,
                    Array.from(wpSelected.values())
                );
                if (res && res.ok) {
                    state.families = res.families || state.families;
                    closeWebPickerModal();
                    renderMainViewport();
                    if (state.selectedFamilyId === wpCurrentFamily.id) openDetailDrawer(wpCurrentFamily.id);
                    showToast(`Saved ${res.savedCount || 0} showcase image(s) ✓`, "success");
                } else {
                    showToast(res?.error || "Failed to save web images", "error");
                }
            } finally {
                btnWpSave.textContent = "Save Selected Images";
                btnWpSave.disabled = wpSelected.size === 0;
            }
        });
    }

    async function openWebPickerModal(fam) {
        if (!webPickerModal || !fam) return;
        wpCurrentFamily = fam;
        wpSelected = new Map();
        if (wpTitle) wpTitle.textContent = `Web Showcase Images — ${fam.family}`;
        if (wpSub) wpSub.textContent = `Script: ${fam.script || "AR"} · Select posters to save locally`;
        if (wpStatus) wpStatus.textContent = "Searching Wikipedia, Alfont, FontsInUse, Google Fonts, MyFonts, HarfLibrary & ArFonts…";
        if (wpGrid) wpGrid.innerHTML = "";
        if (btnWpSave) {
            btnWpSave.disabled = true;
            btnWpSave.textContent = "Save Selected Images";
        }
        webPickerModal.classList.remove("hidden");
        const res = await window.fontVault.searchWebCandidates(fam.id);
        if (!wpCurrentFamily || wpCurrentFamily.id !== fam.id) return;
        const candidates = (res && res.ok && Array.isArray(res.candidates)) ? res.candidates : [];
        if (candidates.length === 0) {
            if (wpStatus) wpStatus.textContent = "No verified automatic web posters matched. Use Google Images / Behance below & paste with Ctrl+V in the font panel.";
            return;
        }
        if (wpStatus) wpStatus.textContent = `Found ${candidates.length} verified specimen candidate(s). Click to select:`;
        for (const cand of candidates) {
            const card = document.createElement("button");
            card.type = "button";
            card.className = "wp-card";
            const img = document.createElement("img");
            img.src = cand.url;
            img.loading = "lazy";
            img.alt = cand.title || fam.family;
            img.onerror = () => { card.style.display = "none"; };
            const meta = document.createElement("div");
            meta.className = "wp-card-meta";
            meta.textContent = cand.source || "Web";
            const chk = document.createElement("span");
            chk.className = "wp-check-badge";
            chk.textContent = "✓";
            card.appendChild(img);
            card.appendChild(meta);
            card.appendChild(chk);
            card.addEventListener("click", () => {
                if (wpSelected.has(cand.url)) {
                    wpSelected.delete(cand.url);
                    card.classList.remove("selected");
                } else {
                    wpSelected.set(cand.url, cand);
                    card.classList.add("selected");
                }
                if (btnWpSave) {
                    btnWpSave.disabled = wpSelected.size === 0;
                    btnWpSave.textContent = wpSelected.size > 0
                        ? `Save Selected (${wpSelected.size})`
                        : "Save Selected Images";
                }
            });
            wpGrid.appendChild(card);
        }
    }

    // -----------------------------------------------------------------
    // PROJECT COLLECTIONS & PACKAGING (.ZIP)
    // -----------------------------------------------------------------
    function renderCollectionsSidebar() {
        const cols = Array.isArray(state.collections) ? state.collections : [];
        if (collectionsCountBadge) collectionsCountBadge.textContent = String(cols.length);
        if (!sidebarCollectionsList) return;
        sidebarCollectionsList.innerHTML = "";
        for (const col of cols) {
            const btn = document.createElement("button");
            btn.type = "button";
            const isAct = state.activeCollectionId === col.id;
            btn.className = "collection-nav-item" + (isAct ? " active" : "");
            const nameSpan = document.createElement("span");
            nameSpan.textContent = col.name;
            const cntSpan = document.createElement("span");
            cntSpan.className = "nav-count";
            cntSpan.textContent = String((col.familyIds || []).length);
            btn.appendChild(nameSpan);
            btn.appendChild(cntSpan);
            btn.addEventListener("click", () => {
                state.activeCollectionId = isAct ? null : col.id;
                renderCollectionsSidebar();
                renderMainViewport();
            });
            sidebarCollectionsList.appendChild(btn);
        }
        if (collectionActiveBar) {
            const activeCol = cols.find((c) => c.id === state.activeCollectionId);
            collectionActiveBar.classList.toggle("hidden", !activeCol);
        }
    }

    async function handleCreateCollection(nameInput) {
        const clean = String(nameInput || "").trim();
        if (!clean || !window.fontVault.createCollection) return null;
        const res = await window.fontVault.createCollection(clean);
        if (res && res.ok) {
            state.collections = res.collections || [];
            renderCollectionsSidebar();
            if (accCollections) accCollections.open = true;
            showToast(`Created collection "${clean}" ✓`, "success");
            return res.collectionId;
        }
        return null;
    }

    if (btnCreateCollection) {
        btnCreateCollection.addEventListener("click", async () => {
            await handleCreateCollection(inputNewCollection?.value);
            if (inputNewCollection) inputNewCollection.value = "";
        });
    }
    if (btnColActivateAll) {
        btnColActivateAll.addEventListener("click", async () => {
            const col = (state.collections || []).find((c) => c.id === state.activeCollectionId);
            if (!col || !col.familyIds?.length || !window.fontVault.activateCollectionBatch) return;
            const res = await window.fontVault.activateCollectionBatch(col.familyIds, false);
            if (res && res.ok) {
                state.activationMap = res.activationMap || state.activationMap;
                renderMainViewport();
                showToast(`Activated ${res.activatedCount} font family(s) from "${col.name}" in Adobe ✓`, "success");
            }
        });
    }
    if (btnColExportZip) {
        btnColExportZip.addEventListener("click", async () => {
            const col = (state.collections || []).find((c) => c.id === state.activeCollectionId);
            if (!col || !col.familyIds?.length || !window.fontVault.exportFontsZip) return;
            const res = await window.fontVault.exportFontsZip(col.familyIds, col.name);
            if (res && !res.canceled && res.ok) {
                showToast(`Exported ${res.fileCount} font file(s) from "${col.name}" ✓`, "success");
            } else if (res && !res.canceled && !res.ok) {
                showToast(res.error || "Zip export failed", "error");
            }
        });
    }
    if (btnColDelete) {
        btnColDelete.addEventListener("click", async () => {
            if (!state.activeCollectionId || !window.fontVault.deleteCollection) return;
            const res = await window.fontVault.deleteCollection(state.activeCollectionId);
            if (res && res.ok) {
                state.collections = res.collections || [];
                state.activeCollectionId = null;
                renderCollectionsSidebar();
                renderMainViewport();
                showToast("Collection deleted", "info");
            }
        });
    }

    let colModalTargetFam = null;
    const closeColModal = () => collectionModal && collectionModal.classList.add("hidden");
    if (btnCloseColModal) btnCloseColModal.addEventListener("click", closeColModal);
    if (collectionModal) {
        collectionModal.addEventListener("click", (ev) => {
            if (ev.target === collectionModal) closeColModal();
        });
    }
    if (btnColModalCreate) {
        btnColModalCreate.addEventListener("click", async () => {
            const newId = await handleCreateCollection(colModalNewName?.value);
            if (colModalNewName) colModalNewName.value = "";
            if (newId && colModalTargetFam && window.fontVault.updateCollectionMembership) {
                const res = await window.fontVault.updateCollectionMembership(newId, colModalTargetFam.id, true);
                if (res && res.ok) state.collections = res.collections || [];
                renderCollectionsSidebar();
            }
            if (colModalTargetFam) renderColModalList(colModalTargetFam);
        });
    }

    function renderColModalList(fam) {
        if (!colModalList) return;
        colModalList.innerHTML = "";
        const cols = Array.isArray(state.collections) ? state.collections : [];
        if (cols.length === 0) {
            const empty = document.createElement("div");
            empty.className = "setting-desc";
            empty.textContent = "No collections yet. Enter a name above to create your first project set.";
            colModalList.appendChild(empty);
            return;
        }
        for (const col of cols) {
            const row = document.createElement("label");
            row.className = "col-modal-row";
            const chk = document.createElement("input");
            chk.type = "checkbox";
            chk.checked = Array.isArray(col.familyIds) && col.familyIds.includes(fam.id);
            chk.addEventListener("change", async () => {
                const res = await window.fontVault.updateCollectionMembership(col.id, fam.id, chk.checked);
                if (res && res.ok) {
                    state.collections = res.collections || [];
                    renderCollectionsSidebar();
                    if (state.activeCollectionId === col.id) renderMainViewport();
                }
            });
            const nameSpan = document.createElement("span");
            nameSpan.textContent = `${col.name} (${(col.familyIds || []).length})`;
            row.appendChild(chk);
            row.appendChild(nameSpan);
            colModalList.appendChild(row);
        }
    }

    function openCollectionModalForFamily(fam) {
        if (!collectionModal || !fam) return;
        colModalTargetFam = fam;
        if (colModalTitle) colModalTitle.textContent = `Add "${fam.family}" to Collection`;
        renderColModalList(fam);
        collectionModal.classList.remove("hidden");
    }

    // -----------------------------------------------------------------
    // GENERAL SETTINGS MODAL & THEME PERSISTENCE
    // -----------------------------------------------------------------
    function applyTheme(isLight, persist = false) {
        state.lightTheme = Boolean(isLight);
        document.documentElement.setAttribute("data-theme", state.lightTheme ? "light" : "dark");
        document.body.classList.toggle("light-theme", state.lightTheme);
        try { window.localStorage.setItem("afv_theme", state.lightTheme ? "light" : "dark"); } catch {}
        surfaceIcon.textContent = state.lightTheme ? "🌙" : "☀";
        surfaceLabel.textContent = state.lightTheme ? "Light" : "Dark";
        setThemeSelect.value = state.lightTheme ? "light" : "dark";
        if (persist) {
            window.fontVault.savePreferences({ lightTheme: state.lightTheme }).catch(() => {});
        }
    }

    function applyHideSystemDefaultFonts(hide, persist = false) {
        state.hideSystemDefaultFonts = Boolean(hide);
        if (setHideSysDefaults) setHideSysDefaults.checked = state.hideSystemDefaultFonts;
        if (state.savedConfigHint?.settings) {
            state.savedConfigHint.settings.hideSystemDefaultFonts = state.hideSystemDefaultFonts;
        }
        if (persist) {
            window.fontVault.savePreferences({ settings: { hideSystemDefaultFonts: state.hideSystemDefaultFonts } }).catch(() => {});
        }
    }

    function renderWatchedFoldersList(targetContainer = null) {
        const containers = targetContainer
            ? [targetContainer]
            : [sourcesFoldersList].filter(Boolean);
        const list = state.savedConfigHint?.watchedFolders || [];
        for (const containerEl of containers) {
            if (!containerEl) continue;
            containerEl.innerHTML = "";
            if (list.length === 0) {
                const empty = document.createElement("div");
                empty.style.cssText = "font-size:11.5px;color:var(--text-dim);padding:6px 0;";
                empty.textContent = "No linked folders yet. Click '+ Add Folders…' (e.g. E:\\Othman\\fonts).";
                containerEl.appendChild(empty);
                continue;
            }
            for (const wf of list) {
                const row = document.createElement("div");
                row.className = "watched-folder-row";

                const info = document.createElement("div");
                info.className = "wf-info";
                const p = document.createElement("div");
                p.className = "wf-path";
                p.textContent = wf.path;
                p.title = wf.path;
                const meta = document.createElement("div");
                meta.className = "wf-meta";
                const syncLabel = wf.lastSyncedAt ? `Synced ${new Date(wf.lastSyncedAt).toLocaleTimeString()}` : "Pending initial scan";
                meta.textContent = `${wf.linkInPlace !== false ? "In-Place (0 duplicate files)" : "Copied to Vault"} · ${syncLabel}`;
                info.appendChild(p);
                info.appendChild(meta);

                const actions = document.createElement("div");
                actions.className = "wf-actions";

                const inPlaceLbl = document.createElement("label");
                inPlaceLbl.className = "wf-check-label";
                inPlaceLbl.title = "Reference fonts directly in this folder instead of copying duplicates into Vault";
                const inPlaceChk = document.createElement("input");
                inPlaceChk.type = "checkbox";
                inPlaceChk.checked = wf.linkInPlace !== false;
                inPlaceChk.addEventListener("change", async () => {
                    const res = await window.fontVault.toggleWatchedFolder({
                        folderPath: wf.path,
                        linkInPlace: inPlaceChk.checked,
                        enabled: true,
                    });
                    if (res && res.ok) {
                        state.savedConfigHint.watchedFolders = res.watchedFolders || [];
                        renderWatchedFoldersList();
                    }
                });
                inPlaceLbl.appendChild(inPlaceChk);
                inPlaceLbl.appendChild(document.createTextNode("In-Place"));

                const relocBtn = document.createElement("button");
                relocBtn.type = "button";
                relocBtn.className = "btn-outline btn-xs";
                relocBtn.textContent = "Relocate…";
                relocBtn.title = "Reconnect this watch folder if its drive or folder path moved";
                relocBtn.addEventListener("click", async () => {
                    if (!window.fontVault.relocateWatchedFolder) return;
                    const res = await window.fontVault.relocateWatchedFolder(wf.path);
                    if (res && !res.canceled && res.ok) {
                        state.families = res.families || state.families;
                        state.savedConfigHint.watchedFolders = res.watchedFolders || [];
                        renderWatchedFoldersList();
                        renderMainViewport();
                        showToast(`Relocated ${res.relocatedFaces || 0} font path(s) ✓`, "success");
                    } else if (res && res.error) {
                        showToast(res.error, "error");
                    }
                });

                const rmBtn = document.createElement("button");
                rmBtn.type = "button";
                rmBtn.className = "btn-outline btn-xs";
                rmBtn.textContent = "×";
                rmBtn.title = "Unlink watched folder";
                rmBtn.addEventListener("click", async () => {
                    const res = await window.fontVault.removeWatchedFolder(wf.path);
                    if (res && res.ok) {
                        state.savedConfigHint.watchedFolders = res.watchedFolders || [];
                        renderWatchedFoldersList();
                        refreshSourcesSummaryBadges();
                        showToast("Unlinked watch folder", "info");
                    }
                });

                actions.appendChild(inPlaceLbl);
                actions.appendChild(relocBtn);
                actions.appendChild(rmBtn);
                row.appendChild(info);
                row.appendChild(actions);
                containerEl.appendChild(row);
            }
        }
        refreshSourcesSummaryBadges();
    }

    btnOpenSettings.addEventListener("click", () => {
        const s = state.savedConfigHint?.settings || {};
        setMinimizeTray.checked = s.minimizeToTray !== false;
        setStartMinimized.checked = Boolean(s.startMinimized);
        setLaunchLogin.checked = Boolean(s.launchAtLogin);
        setPluginAutolaunch.checked = s.autoLaunchWithAdobePlugin !== false;
        if (setHideSysDefaults) setHideSysDefaults.checked = state.hideSystemDefaultFonts;
        if (setAutoCheckUpdates) setAutoCheckUpdates.checked = s.autoCheckUpdates !== false;
        if (setAutoWatchFolders) setAutoWatchFolders.checked = s.autoWatchImportedFolders !== false;
        if (setLinkInPlace) setLinkInPlace.checked = s.linkImportedFoldersInPlace !== false;
        if (setSnapshotBaseUrl) setSnapshotBaseUrl.value = state.savedConfigHint?.snapshotBaseUrl || s.snapshotBaseUrl || "";
        setThemeSelect.value = state.lightTheme ? "light" : "dark";
        if (settingsRootReadout) settingsRootReadout.textContent = state.rootConfig?.activeDir || "AppData Default";
        applyUpdateStatusUI(state.latestUpdateInfo);
        settingsModal.classList.remove("hidden");
    });

    // -----------------------------------------------------------------
    // EXPERIMENTAL MULTI-SOURCE R&D HANDLERS (v7.0-exp OPTION C)
    // -----------------------------------------------------------------
    let expHydrationTimer = null;
    let expHydrationQueue = new Set();
    let expHydrationRunning = false;

    function scheduleExpLazyHydration(ids = [], immediate = false) {
        if (!window.fontVault.expHydrateBatch || Date.now() < state.expSecurityCooldownUntil) return;
        for (const id of ids) {
            if (id && !state.expHydrationAttempted.has(id)) {
                expHydrationQueue.add(id);
            }
        }
        if (expHydrationQueue.size === 0) return;
        clearTimeout(expHydrationTimer);
        expHydrationTimer = setTimeout(runExpLazyHydrationQueue, immediate ? 20 : 180);
    }

    async function runExpLazyHydrationQueue() {
        if (expHydrationRunning || expHydrationQueue.size === 0) return;
        if (Date.now() < state.expSecurityCooldownUntil) {
            expHydrationQueue.clear();
            return;
        }
        expHydrationRunning = true;
        const batch = Array.from(expHydrationQueue).slice(0, 9);
        batch.forEach((id) => {
            expHydrationQueue.delete(id);
            state.expHydrationAttempted.add(id);
        });
        try {
            const res = await window.fontVault.expHydrateBatch(batch);
            if (res?.updatedFamilies?.length > 0) {
                const byId = new Map(state.expFamilies.map((f, idx) => [f.id, idx]));
                for (const u of res.updatedFamilies) {
                    const idx = byId.get(u.id);
                    if (idx !== undefined) state.expFamilies[idx] = u;
                }
                if (state.scope === "exp_web") {
                    renderMainViewport();
                }
                if (state.selectedFamilyId && res.updatedFamilies.some((u) => u.id === state.selectedFamilyId)) {
                    openDetailDrawer(state.selectedFamilyId);
                }
            }
            if (res?.securityBlocked) {
                state.expSecurityCooldownUntil = Date.now() + 60000;
                expHydrationQueue.clear();
                showToast("Preview hydration paused — site temporarily rate-limited. Try again shortly.", "info");
            }
        } catch {} finally {
            expHydrationRunning = false;
            if (expHydrationQueue.size > 0 && Date.now() >= state.expSecurityCooldownUntil) {
                scheduleExpLazyHydration([], false);
            }
        }
    }

    function syncExpSourceUI() {
        const inExp = state.scope === "exp_web";
        if (chkExpFondFont) chkExpFondFont.checked = state.expSources.has("fondfont");
        if (chkExpFontsHub) chkExpFontsHub.checked = state.expSources.has("fontshub");
        document.querySelectorAll(".exp-source-row[data-exp-source-row]").forEach((row) => {
            const src = row.dataset.expSourceRow;
            row.classList.toggle("is-active-source", inExp && state.expSources.has(src));
        });
        document.querySelectorAll(".nav-filter").forEach((b) => {
            b.classList.toggle("active", b.dataset.scope === state.scope);
        });
    }

    function activateExpWebScope(sources = ["fondfont", "fontshub"]) {
        state.onlyMissingThumbIds = null;
        state.scope = "exp_web";
        state.expSources = new Set(sources);
        if (expAccDetails) expAccDetails.open = true;
        syncExpSourceUI();
        renderLanguagesSidebar();
        renderFoundriesSidebar();
        renderMainViewport();
        if (state.expSources.has("fontshub")) maybeAutoVerifyExpArabic(false);
    }

    async function runExpFullCatalogSync(source) {
        const isFf = source === "fondfont";
        const dlBtn = isFf ? btnExpDlFondFont : btnExpDlFontsHub;
        if (dlBtn) dlBtn.classList.add("is-syncing");
        syncBanner.classList.remove("hidden");
        syncBannerText.textContent = isFf
            ? "FondFont.com: Downloading full catalog (resumable)…"
            : "FontsHub.pro: Downloading full searchable catalog…";
        try {
            const res = isFf
                ? await window.fontVault.expSyncFondFontFull()
                : await window.fontVault.expSyncFontsHubFull();
            if (res) {
                if (Array.isArray(res.expFamilies)) state.expFamilies = res.expFamilies;
                if (res.expStats) state.expStats = res.expStats;
                state.expHydrationAttempted.clear();
                state.expSources.add(source);
                state.scope = "exp_web";
                syncExpSourceUI();
                renderLanguagesSidebar();
                renderFoundriesSidebar();
                renderMainViewport();

                const label = isFf ? "FondFont" : "FontsHub";
                if (res.securityBlocked) {
                    const countInfo = `${Number(res.downloadedCount || 0).toLocaleString()}${res.totalAvailable ? ` / ${Number(res.totalAvailable).toLocaleString()}` : ""}`;
                    showToast(`${label} downloaded ${countInfo} fonts — IP temporarily limited by website security. Try again later.`, "info");
                } else if (res.cancelled) {
                    showToast(`${label} sync paused at ${Number(res.downloadedCount || 0).toLocaleString()} fonts — progress saved ✓`, "info");
                } else if (res.ok) {
                    const extra = isFf
                        ? `${res.downloadedCount} hydrated`
                        : `${Number(res.downloadedCount || 0).toLocaleString()} searchable (${Number(res.enrichedCount || 0).toLocaleString()} categorized)`;
                    showToast(`${label} catalog ready: ${extra} ✓`, "success");
                } else {
                    showToast(res.error || `${label} sync failed`, "error");
                }
            }
        } catch (err) {
            showToast(`${isFf ? "FondFont" : "FontsHub"} error: ${err.message}`, "error");
        } finally {
            syncBanner.classList.add("hidden");
            if (dlBtn) dlBtn.classList.remove("is-syncing");
        }
    }

    if (expAccSummary) {
        expAccSummary.addEventListener("click", (ev) => {
            if (ev.target.closest(".mf-chevron")) return;
            const alreadyShowingBoth =
                state.scope === "exp_web" && state.expSources.has("fondfont") && state.expSources.has("fontshub");
            if (!alreadyShowingBoth) {
                ev.preventDefault();
                activateExpWebScope(["fondfont", "fontshub"]);
            }
        });
    }
    [
        [chkExpFondFont, "fondfont"],
        [chkExpFontsHub, "fontshub"],
    ].forEach(([chk, src]) => {
        if (!chk) return;
        chk.addEventListener("change", () => {
            if (state.scope !== "exp_web") {
                activateExpWebScope([src]);
                return;
            }
            if (chk.checked) {
                state.expSources.add(src);
            } else {
                state.expSources.delete(src);
            }
            if (state.expSources.size === 0) {
                state.expSources = new Set(["fondfont", "fontshub"]);
                state.scope = "all";
            }
            syncExpSourceUI();
            renderLanguagesSidebar();
            renderFoundriesSidebar();
            renderMainViewport();
            if (state.scope === "exp_web" && state.expSources.has("fontshub")) maybeAutoVerifyExpArabic(false);
        });
    });

    if (btnExpDlFondFont) {
        btnExpDlFondFont.addEventListener("click", (ev) => {
            ev.stopPropagation();
            runExpFullCatalogSync("fondfont");
        });
    }
    if (btnExpDlFontsHub) {
        btnExpDlFontsHub.addEventListener("click", (ev) => {
            ev.stopPropagation();
            runExpFullCatalogSync("fontshub");
        });
    }
    if (expFhCatSelect) {
        expFhCatSelect.addEventListener("change", () => {
            state.expCatFilter = expFhCatSelect.value || "ALL";
            renderMainViewport();
            if (state.expCatFilter === "arabic") maybeAutoVerifyExpArabic();
        });
    }
    let expArabicVerifyPromise = null;
    async function maybeAutoVerifyExpArabic(force = false) {
        if (expArabicVerifyPromise || !window.fontVault.expVerifyArabicFonts) return;
        const pending = (state.expFamilies || []).some(
            (f) => f.source === "fontshub" && !f.expScriptVerified && f.expStatus !== "downloaded" && (f.expCategory === "arabic" || /\barabic\b/i.test(f.family || ""))
        );
        if (!pending && !force) return;
        expArabicVerifyPromise = (async () => {
            try {
                if (syncBanner && syncBannerText) {
                    syncBanner.classList.remove("hidden");
                    syncBannerText.textContent = "Verifying true Arabic Unicode glyphs on FontsHub…";
                }
                const res = await window.fontVault.expVerifyArabicFonts();
                if (res && res.ok) {
                    state.expFamilies = res.expFamilies || state.expFamilies;
                    if (res.expStats) state.expStats = res.expStats;
                    renderLanguagesSidebar();
                    renderFoundriesSidebar();
                    renderMainViewport();
                }
            } catch {} finally {
                if (syncBanner) syncBanner.classList.add("hidden");
                expArabicVerifyPromise = null;
            }
        })();
        return expArabicVerifyPromise;
    }

    window.fontVault.on("foundry-catalog-updated", (payload) => {
        if (!payload) return;
        if (Array.isArray(payload.expFamilies)) state.expFamilies = payload.expFamilies;
        if (payload.expStats) state.expStats = payload.expStats;
        updateCounters();
        renderLanguagesSidebar();
        renderFoundriesSidebar();
        if (state.scope === "exp_web") {
            const prevScroll = vaultViewport ? vaultViewport.scrollTop : 0;
            renderMainViewport();
            if (vaultViewport && prevScroll > 0) vaultViewport.scrollTop = prevScroll;
        }
    });

    if (btnExpClear) {
        btnExpClear.addEventListener("click", async () => {
            const res = await window.fontVault.expClearSandbox();
            if (res && res.ok) {
                state.expFamilies = [];
                state.expStats = res.expStats || {};
                state.expHydrationAttempted.clear();
                if (state.scope === "exp_web") {
                    state.scope = "all";
                    syncExpSourceUI();
                }
                renderMainViewport();
                showToast("Cleared cached web font catalogs ✓", "info");
            }
        });
    }
    window.fontVault.on("exp-sync-progress", (p) => {
        if (!p || !syncBannerText) return;
        syncBanner.classList.remove("hidden");
        const countPart = p.total ? ` (${Number(p.downloaded || 0).toLocaleString()} / ${Number(p.total).toLocaleString()})` : "";
        syncBannerText.textContent = `${p.source === "fondfont" ? "FondFont" : "FontsHub"}${countPart}: ${p.current}`;
    });

    function applyUpdateStatusUI(info) {
        if (!settingsUpdateStatus) return;
        if (!info) {
            settingsUpdateStatus.textContent = "Ready to check GitHub Releases (v7.0.2).";
            if (btnInstallUpdate) btnInstallUpdate.classList.add("hidden");
            return;
        }
        state.latestUpdateInfo = info;
        if (info.ok && info.updateAvailable) {
            if (btnUpdateAvailable) btnUpdateAvailable.classList.remove("hidden");
            if (updatePillLabel) updatePillLabel.textContent = `Update v${info.latestVersion}`;
            settingsUpdateStatus.textContent = `Update v${info.latestVersion} available (current v${info.currentVersion}).`;
            if (btnInstallUpdate) {
                btnInstallUpdate.textContent = info.downloadUrl ? "Download & Install" : "View Release";
                btnInstallUpdate.classList.remove("hidden");
            }
        } else if (info.ok) {
            if (btnUpdateAvailable) btnUpdateAvailable.classList.add("hidden");
            settingsUpdateStatus.textContent = info.noPublishedReleases
                ? `v${info.currentVersion} — No GitHub releases published yet (${info.repoSlug}).`
                : `v${info.currentVersion} — Up to date ✓`;
            if (btnInstallUpdate) btnInstallUpdate.classList.add("hidden");
        } else {
            settingsUpdateStatus.textContent = `Update check error: ${info.error || "Network unavailable"}`;
            if (btnInstallUpdate) btnInstallUpdate.classList.add("hidden");
        }
    }

    async function runManualUpdateCheck() {
        if (!btnCheckUpdates || !window.fontVault.checkForUpdates) return;
        btnCheckUpdates.disabled = true;
        if (settingsUpdateStatus) settingsUpdateStatus.textContent = "Checking GitHub Releases…";
        try {
            const res = await window.fontVault.checkForUpdates();
            applyUpdateStatusUI(res);
            if (res?.ok && res.updateAvailable) {
                showToast(`Update v${res.latestVersion} is available!`, "success");
            } else if (res?.ok) {
                showToast(`Arabic Font Vault v${res.currentVersion} is up to date ✓`, "info");
            } else {
                showToast(res?.error || "Could not check for updates", "error");
            }
        } finally {
            btnCheckUpdates.disabled = false;
        }
    }

    async function runDownloadAndInstallUpdate() {
        const info = state.latestUpdateInfo;
        if (!info || !info.updateAvailable) return;
        if (!info.downloadUrl) {
            if (info.releaseUrl) window.fontVault.openExternal(info.releaseUrl);
            return;
        }
        if (btnInstallUpdate) btnInstallUpdate.disabled = true;
        syncBanner.classList.remove("hidden");
        syncProgressFill.style.width = "4%";
        syncBannerText.textContent = `Downloading update v${info.latestVersion}…`;
        try {
            const res = await window.fontVault.installAppUpdate({
                downloadUrl: info.downloadUrl,
                assetName: info.assetName,
                silent: false,
            });
            if (res && res.ok) {
                syncBannerText.textContent = `Launching installer v${info.latestVersion}…`;
                showToast("Launching update installer…", "success");
            }
        } catch (err) {
            syncBanner.classList.add("hidden");
            if (btnInstallUpdate) btnInstallUpdate.disabled = false;
            showToast(`Update download failed: ${err.message}`, "error");
        }
    }

    if (btnCheckUpdates) btnCheckUpdates.addEventListener("click", runManualUpdateCheck);
    if (btnInstallUpdate) btnInstallUpdate.addEventListener("click", runDownloadAndInstallUpdate);
    if (btnUpdateAvailable) btnUpdateAvailable.addEventListener("click", () => btnOpenSettings.click());

    btnCloseSettings.addEventListener("click", () => settingsModal.classList.add("hidden"));
    settingsModal.addEventListener("click", (ev) => {
        if (ev.target === settingsModal) settingsModal.classList.add("hidden");
    });

    btnSettingsSave.addEventListener("click", async () => {
        const nextSettings = {
            minimizeToTray: setMinimizeTray.checked,
            startMinimized: setStartMinimized.checked,
            launchAtLogin: setLaunchLogin.checked,
            autoLaunchWithAdobePlugin: setPluginAutolaunch.checked,
            hideSystemDefaultFonts: setHideSysDefaults ? setHideSysDefaults.checked : state.hideSystemDefaultFonts,
            autoCheckUpdates: setAutoCheckUpdates ? setAutoCheckUpdates.checked : true,
            autoWatchImportedFolders: setAutoWatchFolders ? setAutoWatchFolders.checked : true,
            linkImportedFoldersInPlace: setLinkInPlace ? setLinkInPlace.checked : true,
            snapshotBaseUrl: setSnapshotBaseUrl ? setSnapshotBaseUrl.value.trim() : "",
        };
        const nextLight = setThemeSelect.value === "light";
        applyTheme(nextLight, false);
        applyHideSystemDefaultFonts(nextSettings.hideSystemDefaultFonts, false);
        const res = await window.fontVault.savePreferences({
            lightTheme: nextLight,
            snapshotBaseUrl: nextSettings.snapshotBaseUrl,
            settings: nextSettings,
        });
        if (res && res.ok) {
            state.savedConfigHint.settings = nextSettings;
            state.savedConfigHint.snapshotBaseUrl = nextSettings.snapshotBaseUrl;
            state.savedConfigHint.lightTheme = nextLight;
            settingsModal.classList.add("hidden");
            rebuildUnifiedPool();
            renderMainViewport();
            showToast("General settings saved ✓", "success");
        }
    });

    // -----------------------------------------------------------------
    // TELEGRAM SETUP MODAL (DEVELOPER MODE)
    // -----------------------------------------------------------------
    function updateTelegramHeaderPill(status) {
        state.telegramStatus = status || {};
        const tgStatusDot = $("tg-status-dot");
        const tgStatusLabel = $("tg-status-label");
        const btnSyncHistory = $("btn-sync-history");
        if (!tgStatusDot || !tgStatusLabel || !btnSyncHistory) return;
        if (status.authorized && status.channelTitle) {
            tgStatusDot.className = "status-dot online";
            tgStatusLabel.textContent = status.channelInput || status.channelTitle;
            btnSyncHistory.classList.remove("hidden");
        } else if (status.authorized) {
            tgStatusDot.className = "status-dot idle";
            tgStatusLabel.textContent = "Select Channel";
            btnSyncHistory.classList.add("hidden");
        } else {
            tgStatusDot.className = "status-dot offline";
            tgStatusLabel.textContent = "Connect Telegram";
            btnSyncHistory.classList.add("hidden");
        }
    }

    function showTgStep(stepName) {
        [tgStepCreds, tgStepCode, tgStepPassword, tgStepChannel].forEach((el) => el.classList.add("hidden"));
        if (stepName === "creds") tgStepCreds.classList.remove("hidden");
        if (stepName === "code") tgStepCode.classList.remove("hidden");
        if (stepName === "password") tgStepPassword.classList.remove("hidden");
        if (stepName === "channel") tgStepChannel.classList.remove("hidden");
    }

    function populateProxyForm(p) {
        const cfg = p || {};
        proxyEnabled.checked = Boolean(cfg.enabled);
        proxyMode.value = cfg.mode || "socks5";
        proxyHost.value = cfg.host || "";
        proxyPort.value = cfg.port || "";
        proxySecret.value = cfg.secret || "";
        proxyUser.value = cfg.username || "";
        proxyPass.value = cfg.password || "";
        proxyLinkInput.value = cfg.rawLink || "";
        const isMt = proxyMode.value === "mtproxy";
        proxySecretWrap.classList.toggle("hidden", !isMt);
        proxyUserWrap.classList.toggle("hidden", isMt);
        proxyPassWrap.classList.toggle("hidden", isMt);
    }

    function collectProxyForm() {
        return {
            enabled: proxyEnabled.checked,
            mode: proxyMode.value,
            host: proxyHost.value.trim(),
            port: proxyPort.value.trim(),
            secret: proxySecret.value.trim(),
            username: proxyUser.value.trim(),
            password: proxyPass.value,
            rawLink: proxyLinkInput.value.trim(),
        };
    }

    proxyMode.addEventListener("change", () => {
        const isMt = proxyMode.value === "mtproxy";
        proxySecretWrap.classList.toggle("hidden", !isMt);
        proxyUserWrap.classList.toggle("hidden", isMt);
        proxyPassWrap.classList.toggle("hidden", isMt);
    });
    btnToggleProxyFields.addEventListener("click", () => proxyFieldsPanel.classList.toggle("hidden"));
    proxyEnabled.addEventListener("change", async () => {
        if (proxyEnabled.checked && !proxyHost.value.trim()) proxyFieldsPanel.classList.remove("hidden");
        await window.fontVault.tgSaveProxy(collectProxyForm());
    });
    btnParseProxy.addEventListener("click", async () => {
        const parsed = await window.fontVault.tgParseProxyLink(proxyLinkInput.value);
        if (!parsed) { showToast("Could not parse proxy link", "error"); return; }
        populateProxyForm(parsed);
        await window.fontVault.tgSaveProxy(parsed);
        showToast(`Proxy applied (${parsed.mode.toUpperCase()}) ✓`, "success");
    });
    btnSaveProxy.addEventListener("click", async () => {
        const cfg = collectProxyForm();
        if (cfg.host && cfg.port) cfg.enabled = true;
        proxyEnabled.checked = cfg.enabled;
        await window.fontVault.tgSaveProxy(cfg);
        state.savedConfigHint.proxy = cfg;
        showToast("Proxy saved ✓", "success");
    });
    btnFetchSoliSpirit.addEventListener("click", async () => {
        btnFetchSoliSpirit.disabled = true;
        btnFetchSoliSpirit.textContent = "Testing SoliSpirit/mtproto…";
        try {
            const res = await window.fontVault.tgFetchSoliSpirit();
            if (res && res.ok && res.fastest) {
                soliSpiritProxies = res.proxies || [res.fastest];
                soliSpiritSelect.innerHTML = "";
                soliSpiritProxies.forEach((p, i) => {
                    const opt = document.createElement("option");
                    opt.value = String(i);
                    opt.textContent = `${p.host}:${p.port} (${p.latencyMs}ms)`;
                    soliSpiritSelect.appendChild(opt);
                });
                soliSpiritSelect.classList.remove("hidden");
                populateProxyForm(res.fastest);
                state.savedConfigHint.proxy = res.fastest;
                showToast(`Active MTProto proxy: ${res.fastest.host}:${res.fastest.port} (${res.fastest.latencyMs}ms) ✓`, "success");
            }
        } catch (err) {
            showToast(`SoliSpirit fetch failed: ${err.message}`, "error");
        } finally {
            btnFetchSoliSpirit.disabled = false;
            btnFetchSoliSpirit.textContent = "⚡ Auto-Pick Live Proxy (SoliSpirit/mtproto)";
        }
    });
    soliSpiritSelect.addEventListener("change", async () => {
        const picked = soliSpiritProxies[Number(soliSpiritSelect.value)];
        if (!picked) return;
        populateProxyForm(picked);
        await window.fontVault.tgSaveProxy(picked);
        state.savedConfigHint.proxy = picked;
    });
    btnOpenApiPortal.addEventListener("click", () => window.fontVault.tgOpenApiPortal(collectProxyForm()));

    async function openTelegramModal() {
        tgModal.classList.remove("hidden");
        [tgLoginError, tgCodeError, tgPassError, tgChannelError].forEach((e) => e.classList.add("hidden"));
        populateProxyForm(state.savedConfigHint.proxy);
        const st = await window.fontVault.tgGetStatus();
        updateTelegramHeaderPill(st);
        if (st.authorized) {
            showTgStep("channel");
            tgUserName.textContent = st.user?.firstName || "Connected";
            tgUserPhone.textContent = st.user?.phone || "";
            tgChannelInput.value = st.channelInput || state.savedConfigHint.channelInput || "";
            try {
                const channels = await window.fontVault.tgListChannels();
                tgChannelSelect.innerHTML = `<option value="">-- Choose channel --</option>`;
                channels.forEach((ch) => {
                    const opt = document.createElement("option");
                    opt.value = ch.username || ch.id;
                    opt.textContent = `${ch.title}${ch.username ? ` (${ch.username})` : ""}`;
                    tgChannelSelect.appendChild(opt);
                });
            } catch {}
        } else {
            showTgStep("creds");
            if (state.savedConfigHint.apiId && !tgApiId.value) tgApiId.value = state.savedConfigHint.apiId;
            if (state.savedConfigHint.phone && !tgPhone.value) tgPhone.value = state.savedConfigHint.phone;
        }
    }

    btnCloseTgModal.addEventListener("click", () => tgModal.classList.add("hidden"));
    $("link-my-telegram").addEventListener("click", (ev) => { ev.preventDefault(); window.fontVault.openExternal("https://my.telegram.org"); });
    tgChannelSelect.addEventListener("change", () => { if (tgChannelSelect.value) tgChannelInput.value = tgChannelSelect.value; });

    btnTgSendCode.addEventListener("click", async () => {
        tgLoginError.classList.add("hidden");
        btnTgSendCode.disabled = true;
        try {
            await window.fontVault.tgSaveProxy(collectProxyForm());
            await window.fontVault.tgStartLogin({ apiId: tgApiId.value, apiHash: tgApiHash.value, phone: tgPhone.value });
        } catch (err) {
            tgLoginError.textContent = err.message;
            tgLoginError.classList.remove("hidden");
            btnTgSendCode.disabled = false;
        }
    });
    btnTgSubmitCode.addEventListener("click", () => window.fontVault.tgSubmitCode(tgCodeInput.value));
    btnTgSubmitPass.addEventListener("click", () => window.fontVault.tgSubmitPassword(tgPasswordInput.value));
    btnTgLogout.addEventListener("click", async () => { await window.fontVault.tgLogout(); showTgStep("creds"); });

    async function handleConnectChannel(andSync) {
        const ch = tgChannelInput.value.trim();
        if (!ch) return;
        const res = await window.fontVault.tgConnectChannel(ch);
        if (res && res.ok) {
            tgModal.classList.add("hidden");
            showToast(`Watching ${res.channelTitle} live ✓`, "success");
            if (andSync) window.fontVault.tgSyncHistory({ maxMessages: Number(tgSyncDepth.value) || 400 });
        }
    }
    btnTgConnectOnly.addEventListener("click", () => handleConnectChannel(false));
    btnTgConnectAndSync.addEventListener("click", () => handleConnectChannel(true));
    btnCancelSync.addEventListener("click", () => {
        syncBannerText.textContent = "Stopping…";
        if (window.fontVault.tgCancelSync) window.fontVault.tgCancelSync();
        if (window.fontVault.cancelWebFetch) window.fontVault.cancelWebFetch();
        if (window.fontVault.expCancelSync) window.fontVault.expCancelSync();
    });

    // -----------------------------------------------------------------
    // IMPORTS, RESCAN & RE-ANALYZE
    // -----------------------------------------------------------------
    btnImportMenu.addEventListener("click", (ev) => { ev.stopPropagation(); importDropdown.classList.toggle("hidden"); });
    document.addEventListener("click", () => importDropdown.classList.add("hidden"));

    async function runLocalImport(mode) {
        importDropdown.classList.add("hidden");
        const res = await window.fontVault.importLocalDialog(mode);
        syncBanner.classList.add("hidden");
        if (res && !res.canceled && res.ok) {
            state.families = res.db.families || [];
            if (window.fontVault.listWatchedFolders) {
                const wfRes = await window.fontVault.listWatchedFolders();
                if (wfRes && wfRes.ok) state.savedConfigHint.watchedFolders = wfRes.watchedFolders || [];
            }
            renderMainViewport();
            runBackgroundVisualAnalysis();
            showToast(`Added ${res.parsedFaces} fonts (${res.importedFamilies} families) ✓`, "success");
        }
    }
    btnImportFiles.addEventListener("click", () => runLocalImport("files"));
    btnImportFolder.addEventListener("click", () => runLocalImport("folder"));
    if (btnImportSingleFont) {
        btnImportSingleFont.addEventListener("click", async () => {
            importDropdown.classList.add("hidden");
            const pick = await window.fontVault.pickSingleFontFile();
            if (pick && !pick.canceled && pick.filePath) {
                openSingleFontModal(pick.filePath, "");
            }
        });
    }

    // -----------------------------------------------------------------
    // SINGLE FONT INSPECTOR & DRAG-AND-DROP WORKFLOW
    // -----------------------------------------------------------------
    const sfState = {
        filePath: "",
        posterPath: "",
        tagMode: "auto",
        autoStyles: [],
        autoEnClass: "",
    };

    function applySfTagMode(mode) {
        sfState.tagMode = mode === "manual" ? "manual" : "auto";
        btnSfModeAuto.classList.toggle("active", sfState.tagMode === "auto");
        btnSfModeManual.classList.toggle("active", sfState.tagMode === "manual");
        if (sfState.tagMode === "auto") {
            sfTagHint.textContent = "Software automatically classifies calligraphy & Latin styles. Click any tag below to switch to Custom Tags.";
            // Reset displayed chips back to auto-detected suggestions
            sfStyleChips.querySelectorAll(".dev-style-toggle").forEach((c) => {
                c.classList.toggle("active", sfState.autoStyles.includes(c.dataset.style));
            });
            sfEnClass.value = sfState.autoEnClass;
        } else {
            sfTagHint.textContent = "Custom Tags active — your selected styles and metadata will be locked when added.";
        }
    }

    function updateSfPosterUI(imgPath) {
        sfState.posterPath = imgPath || "";
        if (sfState.posterPath) {
            sfPosterName.textContent = sfState.posterPath.split(/[\\/]/).pop();
            sfPosterThumb.src = toFileUrl(sfState.posterPath);
            sfPosterThumb.classList.remove("hidden");
            btnSfClearPoster.classList.remove("hidden");
        } else {
            sfPosterName.textContent = "None attached (or drop an image alongside the font)";
            sfPosterThumb.src = "";
            sfPosterThumb.classList.add("hidden");
            btnSfClearPoster.classList.add("hidden");
        }
    }

    async function openSingleFontModal(filePath, optionalPosterPath = "") {
        if (!filePath || !window.fontVault.previewSingleFont) return;
        const prev = await window.fontVault.previewSingleFont(filePath);
        if (!prev || !prev.ok) {
            showToast(prev?.error || "Could not inspect dropped font file", "error");
            return;
        }

        sfState.filePath = prev.filePath;
        const autoAll = Array.isArray(prev.autoStyles) ? prev.autoStyles : [];
        sfState.autoStyles = autoAll.filter((s) => ARABIC_EDITABLE_STYLES.includes(s));
        sfState.autoEnClass = ENGLISH_CLASS_STYLES.find((s) => autoAll.includes(s)) || "";

        sfFileSubtitle.textContent = `${prev.fileName} · ${prev.style || "Regular"}`;
        sfFamilyName.value = prev.family || "";
        sfScript.value = prev.script || "AR";

        const snappedW = Math.min(900, Math.max(100, Math.round((Number(prev.weightClass) || 400) / 100) * 100));
        sfWeight.value = String(snappedW);
        sfWidth.value = prev.widthProportion || "normal";
        sfContrast.value = prev.contrast || "medium";

        const faceAlias = ensureFontFaceLoaded({ ps: prev.postscript || prev.family, file_path: prev.filePath }, prev.family);
        const initSample = prev.supports_arabic ? DEFAULT_AR_SAMPLE : DEFAULT_EN_SAMPLE;
        sfPreviewInput.value = initSample;
        sfLivePreview.style.fontFamily = `"${faceAlias}", sans-serif`;
        sfLivePreview.dir = hasArabicChars(initSample) ? "rtl" : "ltr";
        sfLivePreview.style.textAlign = hasArabicChars(initSample) ? "right" : "left";
        sfLivePreview.textContent = initSample;

        sfStyleChips.innerHTML = "";
        for (const st of ARABIC_EDITABLE_STYLES) {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "dev-style-toggle" + (sfState.autoStyles.includes(st) ? " active" : "");
            chip.dataset.style = st;
            chip.textContent = STYLE_LABELS[st] || st;
            chip.addEventListener("click", () => {
                if (sfState.tagMode !== "manual") applySfTagMode("manual");
                chip.classList.toggle("active");
            });
            sfStyleChips.appendChild(chip);
        }
        applySfTagMode("auto");
        updateSfPosterUI(optionalPosterPath || "");
        sfLinkInPlace.checked = state.savedConfigHint?.settings?.linkImportedFoldersInPlace !== false;
        sfActivateNow.checked = false;

        singleFontModal.classList.remove("hidden");
    }

    if (sfPreviewInput) {
        sfPreviewInput.addEventListener("input", () => {
            const txt = sfPreviewInput.value || " ";
            const isRtl = hasArabicChars(txt);
            sfLivePreview.dir = isRtl ? "rtl" : "ltr";
            sfLivePreview.style.textAlign = isRtl ? "right" : "left";
            sfLivePreview.textContent = txt;
        });
    }
    if (btnSfModeAuto) btnSfModeAuto.addEventListener("click", () => applySfTagMode("auto"));
    if (btnSfModeManual) btnSfModeManual.addEventListener("click", () => applySfTagMode("manual"));
    if (sfEnClass) {
        sfEnClass.addEventListener("change", () => {
            if (sfState.tagMode !== "manual") applySfTagMode("manual");
        });
    }
    if (btnSfPickPoster) {
        btnSfPickPoster.addEventListener("click", async () => {
            const res = await window.fontVault.pickSinglePosterFile();
            if (res && !res.canceled && res.filePath) updateSfPosterUI(res.filePath);
        });
    }
    if (btnSfClearPoster) btnSfClearPoster.addEventListener("click", () => updateSfPosterUI(""));
    const closeSfModal = () => singleFontModal.classList.add("hidden");
    if (btnCloseSfModal) btnCloseSfModal.addEventListener("click", closeSfModal);
    if (btnSfCancel) btnSfCancel.addEventListener("click", closeSfModal);
    if (singleFontModal) {
        singleFontModal.addEventListener("click", (ev) => {
            if (ev.target === singleFontModal) closeSfModal();
        });
    }
    if (btnSfSubmit) {
        btnSfSubmit.addEventListener("click", async () => {
            if (!sfState.filePath) return;
            btnSfSubmit.disabled = true;
            try {
                const pickedStyles = Array.from(sfStyleChips.querySelectorAll(".dev-style-toggle.active")).map(
                    (c) => c.dataset.style
                );
                if (sfEnClass.value) pickedStyles.push(sfEnClass.value);
                const res = await window.fontVault.commitSingleFont({
                    filePath: sfState.filePath,
                    familyName: sfFamilyName.value.trim(),
                    script: sfScript.value,
                    tagMode: sfState.tagMode,
                    styles: pickedStyles,
                    weightClass: Number(sfWeight.value),
                    widthProportion: sfWidth.value,
                    contrast: sfContrast.value,
                    posterImagePath: sfState.posterPath,
                    linkInPlace: sfLinkInPlace.checked,
                    activateNow: sfActivateNow.checked,
                });
                if (res && res.ok) {
                    state.families = res.families || state.families;
                    if (res.activationMap) state.activationMap = res.activationMap;
                    closeSfModal();
                    renderMainViewport();
                    if (res.family?.id) openDetailDrawer(res.family.id);
                    showToast(`Added ${res.family?.family || "font"} (${sfState.tagMode === "manual" ? "Custom tags" : "Auto-tagged"}) ✓`, "success");
                } else {
                    showToast(res?.error || "Could not add font", "error");
                }
            } finally {
                btnSfSubmit.disabled = false;
            }
        });
    }

    // Window-wide Drag & Drop handler (supports single font inspector + batch archive/folder drops)
    let dragDepth = 0;
    document.addEventListener("dragenter", (ev) => {
        if (!ev.dataTransfer || !Array.from(ev.dataTransfer.types || []).includes("Files")) return;
        ev.preventDefault();
        dragDepth++;
        if (dropOverlay) dropOverlay.classList.remove("hidden");
    });
    document.addEventListener("dragover", (ev) => {
        if (!ev.dataTransfer || !Array.from(ev.dataTransfer.types || []).includes("Files")) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = "copy";
    });
    document.addEventListener("dragleave", (ev) => {
        if (dragDepth <= 0) return;
        dragDepth--;
        if (dragDepth === 0 && dropOverlay) dropOverlay.classList.add("hidden");
    });
    document.addEventListener("drop", async (ev) => {
        ev.preventDefault();
        dragDepth = 0;
        if (dropOverlay) dropOverlay.classList.add("hidden");

        const fileObjs = Array.from(ev.dataTransfer?.files || []);
        if (fileObjs.length === 0) return;

        // If Font Identifier tab is active and any image File/Blob is dropped, decode immediately even without a disk path
        if (state.activeTab === "identifier") {
            const imgFile = fileObjs.find((f) => (f.type && f.type.startsWith("image/")) || /\.(jpg|jpeg|png|webp|bmp|gif|avif|svg)$/i.test(f.name || ""));
            if (imgFile) {
                loadIdentifierImageFile(imgFile);
                return;
            }
        }

        const paths = fileObjs
            .map((f) => (window.fontVault.getPathForFile ? window.fontVault.getPathForFile(f) : f.path || ""))
            .filter(Boolean);
        if (paths.length === 0) return;

        const fontFiles = paths.filter((p) => /\.(ttf|otf)$/i.test(p));
        const imageFiles = paths.filter((p) => /\.(jpg|jpeg|png|webp)$/i.test(p));
        const otherPaths = paths.filter((p) => !/\.(ttf|otf|jpg|jpeg|png|webp)$/i.test(p));

        // If Font Identifier tab is active and user dropped an image, load it into the cropper
        if (state.activeTab === "identifier" && imageFiles.length > 0 && fontFiles.length === 0 && otherPaths.length === 0) {
            if (typeof loadIdentifierImageFile === "function") loadIdentifierImageFile(fileObjs[0]);
            return;
        }

        // If Detail Drawer is open and user dropped showcase image(s), attach them to the active font!
        if (!detailDrawer.classList.contains("hidden") && state.selectedFamilyId && imageFiles.length > 0 && fontFiles.length === 0 && otherPaths.length === 0) {
            for (const imgPath of imageFiles) {
                await attachCustomThumbToFamily(state.selectedFamilyId, { filePath: imgPath, setAsCover: false });
            }
            return;
        }

        // If user dropped 1 single font (+ optional showcase image), open Single Font Tagging Modal
        if (fontFiles.length === 1 && otherPaths.length === 0) {
            openSingleFontModal(fontFiles[0], imageFiles[0] || "");
            return;
        }

        // Batch drop (folders, archives, or multiple fonts)
        if (window.fontVault.importLocalPaths) {
            const res = await window.fontVault.importLocalPaths(paths);
            syncBanner.classList.add("hidden");
            if (res && !res.canceled && res.ok) {
                state.families = res.db.families || state.families;
                const wfRes = await window.fontVault.listWatchedFolders();
                if (wfRes && wfRes.ok) state.savedConfigHint.watchedFolders = wfRes.watchedFolders || [];
                renderMainViewport();
                runBackgroundVisualAnalysis();
                showToast(`Imported ${res.parsedFaces} fonts (${res.importedFamilies} families) ✓`, "success");
            }
        }
    });
    $("btn-empty-local").addEventListener("click", () => runLocalImport("files"));
    $("btn-empty-folder").addEventListener("click", () => runLocalImport("folder"));

    btnReanalyzeLib.addEventListener("click", async () => {
        showToast("Re-calibrating & analyzing font library…");
        const res = await window.fontVault.reanalyzeLibrary();
        if (res && res.ok) {
            state.families = res.families || state.families;
            renderMainViewport();
            await runBackgroundVisualAnalysis();
            showToast(`Re-analyzed ${res.updated} fonts ✓`, "success");
        }
    });

    // -----------------------------------------------------------------
    // VIEW SWITCHER, SPECIMEN CONTROLS & SIDEBAR LISTENERS
    // -----------------------------------------------------------------
    function setViewMode(mode) {
        state.viewMode = mode;
        btnViewGrid.classList.toggle("active", mode === "grid");
        btnViewTester.classList.toggle("active", mode === "tester");
        btnViewGallery.classList.toggle("active", mode === "gallery");
        renderMainViewport();
    }
    btnViewGrid.addEventListener("click", () => setViewMode("grid"));
    btnViewTester.addEventListener("click", () => setViewMode("tester"));
    btnViewGallery.addEventListener("click", () => setViewMode("gallery"));

    function applyTesterTextUpdate(newText, fromSource) {
        state.testerText = newText;
        if (fromSource !== "topbar" && testerTextEl) testerTextEl.value = newText;
        if (fromSource !== "drawer" && drawerTesterText) drawerTesterText.value = newText;
        populatePresetSelects(newText);
        if (state.selectedFamilyId) {
            const fam = findKnownFamily(state.selectedFamilyId);
            if (fam) updateDrawerWeightsOnly(fam);
        }
    }

    samplePresetSelect.addEventListener("change", () => {
        applyTesterTextUpdate(samplePresetSelect.value, "preset");
        renderMainViewport();
    });

    if (drawerPresetSelect) {
        drawerPresetSelect.addEventListener("change", () => {
            applyTesterTextUpdate(drawerPresetSelect.value, "preset");
            renderMainViewport();
        });
    }

    if (btnSavePhrase) {
        btnSavePhrase.addEventListener("click", () => saveCustomPhraseToStorage(testerTextEl.value));
    }
    if (btnRemovePhrase) {
        btnRemovePhrase.addEventListener("click", () => removeCustomPhraseFromStorage(samplePresetSelect?.value || testerTextEl.value));
    }
    if (btnDrawerSavePhrase) {
        btnDrawerSavePhrase.addEventListener("click", () => saveCustomPhraseToStorage(drawerTesterText.value));
    }
    if (btnDrawerRemovePhrase) {
        btnDrawerRemovePhrase.addEventListener("click", () => removeCustomPhraseFromStorage(drawerPresetSelect?.value || drawerTesterText?.value));
    }

    const debouncedTesterRender = debounce(() => {
        renderMainViewport();
    }, 140);

    testerTextEl.addEventListener("input", () => {
        applyTesterTextUpdate(testerTextEl.value, "topbar");
        debouncedTesterRender();
    });

    if (drawerTesterText) {
        drawerTesterText.addEventListener("input", () => {
            applyTesterTextUpdate(drawerTesterText.value, "drawer");
            debouncedTesterRender();
        });
    }

    if (drawerSizeSlider) {
        drawerSizeSlider.addEventListener("input", () => {
            const sz = Number(drawerSizeSlider.value);
            drawerSizeVal.textContent = `${sz}px`;
            drawerWeightsList.style.setProperty("--drawer-specimen-size", `${sz}px`);
        });
    }

    sliderSize.addEventListener("input", () => {
        state.fontSize = Number(sliderSize.value);
        valSize.textContent = `${state.fontSize}px`;
        vaultViewport.style.setProperty("--specimen-size", `${state.fontSize}px`);
    });

    btnSurfaceToggle.addEventListener("click", () => {
        applyTheme(!state.lightTheme, true);
    });

    const debouncedSearchRender = debounce(() => renderMainViewport(), 140);

    globalSearchEl.addEventListener("input", () => {
        state.searchQuery = globalSearchEl.value;
        btnClearSearch.classList.toggle("hidden", !state.searchQuery);
        if (state.searchQuery.trim() && state.activeTab === "discover") {
            switchPrimaryTab("library");
        }
        debouncedSearchRender();
    });
    btnClearSearch.addEventListener("click", () => {
        globalSearchEl.value = "";
        state.searchQuery = "";
        btnClearSearch.classList.add("hidden");
        renderMainViewport();
    });
    sortSelectEl.addEventListener("change", () => { state.sortBy = sortSelectEl.value; renderMainViewport(); });

    document.querySelectorAll(".nav-filter").forEach((btn) => {
        btn.addEventListener("click", () => {
            const nextScope = btn.dataset.scope;
            state.onlyMissingThumbIds = null;
            if (nextScope === "icons") {
                resetAttributeFilters();
            }
            if (nextScope === "exp_web") {
                activateExpWebScope(["fondfont", "fontshub"]);
                return;
            }
            document.querySelectorAll(".nav-filter").forEach((b) => b.classList.remove("active"));
            btn.classList.add("active");
            state.scope = nextScope;
            syncExpSourceUI();
            renderLanguagesSidebar();
            renderFoundriesSidebar();
            renderMainViewport();
        });
    });
    document.querySelectorAll(".chip-filter").forEach((btn) => {
        btn.addEventListener("click", () => {
            document.querySelectorAll(".chip-filter").forEach((b) => b.classList.remove("active"));
            btn.classList.add("active");
            state.scriptFilter = btn.dataset.script;
            renderMainViewport();
            if (state.scriptFilter === "AR" || state.scriptFilter === "AR/EN") maybeAutoVerifyExpArabic(false);
        });
    });
    document.querySelectorAll(".style-chip").forEach((btn) => {
        btn.addEventListener("click", () => {
            const st = btn.dataset.style;
            if (state.styleFilters.has(st)) { state.styleFilters.delete(st); btn.classList.remove("active"); }
            else { state.styleFilters.add(st); btn.classList.add("active"); }
            renderMainViewport();
        });
    });

    const debouncedRangeRender = debounce(() => renderMainViewport(), 90);

    weightMinSlider.addEventListener("input", () => {
        state.weightMin = Math.min(Number(weightMinSlider.value), state.weightMax);
        updateDualRangeUI();
        debouncedRangeRender();
    });
    weightMaxSlider.addEventListener("input", () => {
        state.weightMax = Math.max(Number(weightMaxSlider.value), state.weightMin);
        updateDualRangeUI();
        debouncedRangeRender();
    });
    document.querySelectorAll(".weight-pill").forEach((btn) => {
        btn.addEventListener("click", () => {
            const w = Number(btn.dataset.w);
            if (state.weightMin === w && state.weightMax === w) { state.weightMin = 100; state.weightMax = 900; }
            else { state.weightMin = w; state.weightMax = w; }
            updateDualRangeUI();
            renderMainViewport();
        });
    });

    if (widthMinSlider && widthMaxSlider) {
        widthMinSlider.addEventListener("input", () => {
            state.widthMin = Math.min(Number(widthMinSlider.value), state.widthMax);
            updateDualRangeUI();
            debouncedRangeRender();
        });
        widthMaxSlider.addEventListener("input", () => {
            state.widthMax = Math.max(Number(widthMaxSlider.value), state.widthMin);
            updateDualRangeUI();
            debouncedRangeRender();
        });
    }
    document.querySelectorAll(".width-glyph-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const v = Number(btn.dataset.widthVal);
            if (state.widthMin === v && state.widthMax === v) { state.widthMin = 1; state.widthMax = 3; }
            else { state.widthMin = v; state.widthMax = v; }
            updateDualRangeUI();
            renderMainViewport();
        });
    });

    if (contrastMinSlider && contrastMaxSlider) {
        contrastMinSlider.addEventListener("input", () => {
            state.contrastMin = Math.min(Number(contrastMinSlider.value), state.contrastMax);
            updateDualRangeUI();
            debouncedRangeRender();
        });
        contrastMaxSlider.addEventListener("input", () => {
            state.contrastMax = Math.max(Number(contrastMaxSlider.value), state.contrastMin);
            updateDualRangeUI();
            debouncedRangeRender();
        });
    }
    document.querySelectorAll(".contrast-glyph-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const v = Number(btn.dataset.contrastVal);
            if (state.contrastMin === v && state.contrastMax === v) { state.contrastMin = 1; state.contrastMax = 3; }
            else { state.contrastMin = v; state.contrastMax = v; }
            updateDualRangeUI();
            renderMainViewport();
        });
    });

    if (btnToggleMoreStyles && moreStylesWrap) {
        btnToggleMoreStyles.addEventListener("click", () => {
            const expanding = moreStylesWrap.classList.contains("hidden");
            moreStylesWrap.classList.toggle("hidden", !expanding);
            btnToggleMoreStyles.innerHTML = expanding
                ? '<span>Show less</span><span class="show-all-chev">⌃</span>'
                : '<span>Show all</span><span class="show-all-chev">⌄</span>';
        });
    }

    capItalicEl.addEventListener("change", () => { state.capItalic = capItalicEl.checked; renderMainViewport(); });
    capVariableEl.addEventListener("change", () => { state.capVariable = capVariableEl.checked; renderMainViewport(); });
    capTashkeelEl.addEventListener("change", () => { state.capTashkeel = capTashkeelEl.checked; renderMainViewport(); });
    capIndicEl.addEventListener("change", () => { state.capIndic = capIndicEl.checked; renderMainViewport(); });

    function resetAttributeFilters() {
        state.scriptFilter = "ALL";
        state.weightMin = 100;
        state.weightMax = 900;
        state.widthMin = 1;
        state.widthMax = 3;
        state.contrastMin = 1;
        state.contrastMax = 3;
        state.xHeightMin = 1;
        state.xHeightMax = 3;
        state.caseFilter = "ALL";
        state.familySizeFilter = "all";
        state.techVariable = false;
        state.techColor = false;
        state.verifiedFoundryOnly = false;
        state.fiuFeaturedOnly = false;
        state.styleFilters.clear();
        state.selectedOtFeatures.clear();
        state.selectedTags.clear();
        state.capItalic = false;
        state.capVariable = false;
        state.capTashkeel = false;
        state.capIndic = false;
        [capItalicEl, capVariableEl, capTashkeelEl, capIndicEl].forEach((c) => { if (c) c.checked = false; });
        document.querySelectorAll(".chip-filter").forEach((b) => b.classList.toggle("active", b.dataset.script === "ALL"));
        document.querySelectorAll(".style-chip").forEach((b) => b.classList.remove("active"));
        if (typeof syncFacetPillsUI === "function") syncFacetPillsUI();
        if (typeof renderQuickTagsBar === "function") renderQuickTagsBar();
        if (typeof renderTagsSidebar === "function") renderTagsSidebar();
        updateDualRangeUI();
    }

    function clearAllFilters() {
        state.scope = "all";
        state.expSources = new Set(["fondfont", "fontshub"]);
        state.expCatFilter = "ALL";
        if (expFhCatSelect) expFhCatSelect.value = "ALL";
        state.activeCollectionId = null;
        state.activePackId = null;
        state.onlyMissingThumbIds = null;
        state.activeFoundryPage = null;
        state.selectedFoundries.clear();
        state.selectedLanguages.clear();
        if (foundryPageBanner) foundryPageBanner.classList.add("hidden");
        resetAttributeFilters();
        state.searchQuery = "";
        globalSearchEl.value = "";
        btnClearSearch.classList.add("hidden");
        syncExpSourceUI();
        renderCollectionsSidebar();
        renderLanguagesSidebar();
        renderFoundriesSidebar();
        renderMainViewport();
    }

    if (btnSidebarReset) {
        btnSidebarReset.addEventListener("click", clearAllFilters);
    }

    // -----------------------------------------------------------------
    // LANGUAGES SIDEBAR FILTER (Scoped to Vault / FontsHub / FondFont)
    // -----------------------------------------------------------------
    function getFamilyLanguages(fam) {
        if (!fam) return [];
        const langs = new Set(Array.isArray(fam.languages) ? fam.languages : []);
        if (fam.supports_arabic && !fam.fauxArabicRejected) langs.add("Arabic");
        else langs.delete("Arabic");
        if (fam.supports_latin !== false && fam.script !== "AR" && fam.script !== "SYM") langs.add("Latin");
        if (fam.capabilities?.supportsCyrillic) langs.add("Cyrillic");
        return Array.from(langs);
    }

    function getLanguageCountsMap() {
        if (state.scope !== "exp_web" && state._cachedLangEntries && state._cachedLangEntries.length > 0) {
            return state._cachedLangEntries;
        }
        const isExpWeb = state.scope === "exp_web";
        const pool = isExpWeb
            ? (state.expFamilies || []).filter((f) => state.expSources.has(f.source))
            : state.families || [];
        const map = new Map();
        for (const fam of pool) {
            if (isIconOrSymbolFont(fam)) continue;
            if (!isExpWeb && state.hideSystemDefaultFonts && isSystemDefaultFont(fam)) continue;
            for (const lg of getFamilyLanguages(fam)) {
                map.set(lg, (map.get(lg) || 0) + 1);
            }
        }
        return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    }

    function renderLanguagesSidebar() {
        const entries = getLanguageCountsMap();
        if (languagesCountBadge) languagesCountBadge.textContent = String(entries.length);
        if (!sidebarLanguagesList) return;
        const lq = (state.languageSearchQuery || "").trim().toLowerCase();
        const filtered = lq ? entries.filter(([name]) => name.toLowerCase().includes(lq)) : entries;
        sidebarLanguagesList.innerHTML = "";
        if (filtered.length === 0) {
            const empty = document.createElement("div");
            empty.className = "setting-desc";
            empty.textContent = "No matching languages.";
            sidebarLanguagesList.appendChild(empty);
            return;
        }
        for (const [name, cnt] of filtered) {
            const row = document.createElement("div");
            row.className = "foundry-check-row";

            const lbl = document.createElement("label");
            lbl.className = "foundry-check-left";
            const chk = document.createElement("input");
            chk.type = "checkbox";
            chk.checked = state.selectedLanguages.has(name);
            chk.addEventListener("change", () => {
                if (chk.checked) state.selectedLanguages.add(name);
                else state.selectedLanguages.delete(name);
                if (name === "Arabic" && chk.checked && state.scope === "exp_web" && state.expSources.has("fontshub")) {
                    maybeAutoVerifyExpArabic(false);
                }
                renderMainViewport();
            });
            const nameSpan = document.createElement("span");
            nameSpan.className = "foundry-check-name";
            nameSpan.textContent = name;
            lbl.appendChild(chk);
            lbl.appendChild(nameSpan);

            const cntSpan = document.createElement("span");
            cntSpan.className = "nav-count";
            cntSpan.textContent = String(cnt);

            row.appendChild(lbl);
            row.appendChild(cntSpan);
            sidebarLanguagesList.appendChild(row);
        }
    }

    if (languageSearchInput) {
        languageSearchInput.addEventListener("input", () => {
            state.languageSearchQuery = languageSearchInput.value || "";
            renderLanguagesSidebar();
        });
    }

    // -----------------------------------------------------------------
    // FOUNDRIES SIDEBAR FILTER & IN-APP FOUNDRY SHOWCASE PAGE
    // -----------------------------------------------------------------
    function getFoundryCountsMap() {
        if (state.scope !== "exp_web" && state._cachedFoundryEntries && state._cachedFoundryEntries.length > 0) {
            return state._cachedFoundryEntries;
        }
        const map = new Map();
        const pool = [...(state.families || []), ...(state.expFamilies || [])];
        for (const fam of pool) {
            if (!fam.foundry || isIconOrSymbolFont(fam)) continue;
            if (state.hideSystemDefaultFonts && isSystemDefaultFont(fam)) continue;
            map.set(fam.foundry, (map.get(fam.foundry) || 0) + 1);
        }
        return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    }

    function renderFoundriesSidebar() {
        const entries = getFoundryCountsMap();
        if (foundriesCountBadge) foundriesCountBadge.textContent = String(entries.length);
        if (!sidebarFoundriesList) return;
        const fq = (state.foundrySearchQuery || "").trim().toLowerCase();
        const filtered = fq ? entries.filter(([name]) => name.toLowerCase().includes(fq)) : entries;
        sidebarFoundriesList.innerHTML = "";
        if (filtered.length === 0) {
            const empty = document.createElement("div");
            empty.className = "setting-desc";
            empty.textContent = entries.length === 0 ? "Scanning font foundry headers…" : "No matching foundries.";
            sidebarFoundriesList.appendChild(empty);
            return;
        }
        for (const [name, cnt] of filtered.slice(0, 120)) {
            const row = document.createElement("div");
            row.className = "foundry-check-row";

            const lbl = document.createElement("label");
            lbl.className = "foundry-check-left";
            const chk = document.createElement("input");
            chk.type = "checkbox";
            chk.checked = state.selectedFoundries.has(name);
            chk.addEventListener("change", () => {
                state.activeFoundryPage = null;
                if (foundryPageBanner) foundryPageBanner.classList.add("hidden");
                if (chk.checked) state.selectedFoundries.add(name);
                else state.selectedFoundries.delete(name);
                renderMainViewport();
            });
            const nameSpan = document.createElement("span");
            nameSpan.className = "foundry-check-name";
            nameSpan.textContent = name;
            lbl.appendChild(chk);
            lbl.appendChild(nameSpan);

            const rightWrap = document.createElement("div");
            rightWrap.style.cssText = "display:flex;align-items:center;gap:4px;flex-shrink:0;";
            const pageBtn = document.createElement("button");
            pageBtn.type = "button";
            pageBtn.className = "foundry-open-mini";
            pageBtn.textContent = "Page →";
            pageBtn.title = `Open ${name} Foundry Page`;
            pageBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                openFoundryPage(name);
            });
            const cntSpan = document.createElement("span");
            cntSpan.className = "nav-count";
            cntSpan.textContent = String(cnt);
            rightWrap.appendChild(pageBtn);
            rightWrap.appendChild(cntSpan);

            row.appendChild(lbl);
            row.appendChild(rightWrap);
            sidebarFoundriesList.appendChild(row);
        }
    }

    if (foundrySearchInput) {
        foundrySearchInput.addEventListener("input", () => {
            state.foundrySearchQuery = foundrySearchInput.value || "";
            renderFoundriesSidebar();
        });
    }

    function closeFoundryPage(doRender = true) {
        state.activeFoundryPage = null;
        if (foundryPageBanner) foundryPageBanner.classList.add("hidden");
        if (doRender) renderMainViewport();
    }

    if (btnCloseFoundryPage) {
        btnCloseFoundryPage.addEventListener("click", () => closeFoundryPage(true));
    }

    async function openFoundryPage(foundryName) {
        if (!foundryName || !foundryPageBanner) return;
        state.activeFoundryPage = foundryName;
        state.selectedFoundries.clear();
        if (state.scope !== "all" && state.scope !== "exp_web") {
            state.scope = "all";
            syncExpSourceUI();
        }

        const initials = foundryName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "F";
        if (foundryPageAvatar) foundryPageAvatar.textContent = initials;
        if (foundryPageTitle) foundryPageTitle.textContent = foundryName;
        if (foundryPageBio) foundryPageBio.textContent = `Loading official ${foundryName} foundry profile…`;
        if (foundryPageSource) foundryPageSource.classList.add("hidden");
        if (btnFoundryExt) btnFoundryExt.classList.add("hidden");

        if (state.activeTab !== "library") switchPrimaryTab("library");
        // Build Related style chips from this foundry's fonts across unified catalog
        const searchPool = state.unifiedPool && state.unifiedPool.length > 0
            ? state.unifiedPool
            : [...(state.families || []), ...(state.expFamilies || [])];
        const matchingFams = searchPool.filter(
            (f) => (f.foundry || "").toLowerCase() === foundryName.toLowerCase()
        );
        if (foundryPageCount) foundryPageCount.textContent = `${matchingFams.length} ${matchingFams.length === 1 ? "family" : "families"}`;
        if (foundryPageRelated) {
            const styleCounts = new Map();
            for (const f of matchingFams) {
                for (const st of f.styles || []) styleCounts.set(st, (styleCounts.get(st) || 0) + 1);
            }
            const topStyles = Array.from(styleCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10);
            foundryPageRelated.innerHTML = "";
            if (topStyles.length > 0) {
                foundryPageRelated.classList.remove("hidden");
                for (const [st] of topStyles) {
                    const chip = document.createElement("button");
                    chip.type = "button";
                    chip.className = "fp-related-chip" + (state.styleFilters.has(st) ? " active" : "");
                    chip.textContent = STYLE_LABELS[st] || st;
                    chip.addEventListener("click", () => {
                        if (state.styleFilters.has(st)) state.styleFilters.delete(st);
                        else state.styleFilters.add(st);
                        document.querySelectorAll(`.style-chip[data-style="${st}"]`).forEach((b) => b.classList.toggle("active", state.styleFilters.has(st)));
                        chip.classList.toggle("active", state.styleFilters.has(st));
                        renderMainViewport();
                    });
                    foundryPageRelated.appendChild(chip);
                }
            } else {
                foundryPageRelated.classList.add("hidden");
            }
        }

        foundryPageBanner.classList.remove("hidden");
        renderFoundriesSidebar();
        renderMainViewport();
        if (vaultViewport) vaultViewport.scrollTop = 0;

        if (window.fontVault.getFoundryProfile) {
            try {
                const res = await window.fontVault.getFoundryProfile(foundryName);
                if (state.activeFoundryPage !== foundryName || !res?.ok || !res.profile) return;
                const prof = res.profile;
                if (foundryPageBio) foundryPageBio.textContent = prof.description || "";
                if (foundryPageSource && prof.source) {
                    foundryPageSource.textContent = prof.source;
                    foundryPageSource.classList.remove("hidden");
                }
                if (foundryPageAvatar && prof.logoUrl) {
                    const img = document.createElement("img");
                    img.src = prof.logoUrl;
                    img.alt = foundryName;
                    img.onerror = () => { foundryPageAvatar.textContent = initials; };
                    foundryPageAvatar.innerHTML = "";
                    foundryPageAvatar.appendChild(img);
                }
                if (btnFoundryExt) {
                    if (prof.url) {
                        btnFoundryExt.classList.remove("hidden");
                        btnFoundryExt.onclick = () => window.fontVault.openExternal(prof.url);
                    } else {
                        btnFoundryExt.classList.add("hidden");
                    }
                }
            } catch {}
        }
    }

    // -----------------------------------------------------------------
    // IPC EVENTS
    // -----------------------------------------------------------------
    window.fontVault.on("telegram-status", (st) => updateTelegramHeaderPill(st));
    window.fontVault.on("auth-step", (ev) => {
        btnTgSendCode.disabled = false;
        if (ev.step === "code") { showTgStep("code"); tgCodeInput.focus(); }
        else if (ev.step === "password") { showTgStep("password"); tgPasswordHint.textContent = ev.hint || ""; tgPasswordInput.focus(); }
        else if (ev.step === "authorized") { openTelegramModal(); showToast("Telegram connected ✓", "success"); }
        else if (ev.step === "error") { tgLoginError.textContent = ev.message; tgLoginError.classList.remove("hidden"); }
    });
    window.fontVault.on("sync-progress", (prog) => {
        if (prog.phase === "complete") { syncBanner.classList.add("hidden"); refreshVaultState(); showToast(prog.message, "success"); return; }
        syncBanner.classList.remove("hidden");
        syncBannerText.textContent = prog.message || "Syncing…";
        syncProgressFill.style.width = prog.totalFontPosts > 0 ? `${Math.round((prog.processedPosts / prog.totalFontPosts) * 100)}%` : "20%";
    });
    window.fontVault.on("local-import-progress", (prog) => {
        syncBanner.classList.remove("hidden");
        syncBannerText.textContent = `Importing ${prog.processed}/${prog.total || "?"}: ${prog.current || ""}…`;
        if (prog.total > 0) syncProgressFill.style.width = `${Math.round((prog.processed / prog.total) * 100)}%`;
    });
    window.fontVault.on("web-fetch-progress", (prog) => {
        if (prog.phase === "complete" || prog.cancelled) {
            syncBanner.classList.add("hidden");
            if (btnBatchWebThumbs) btnBatchWebThumbs.disabled = false;
            return;
        }
        syncBanner.classList.remove("hidden");
        const metaTxt = prog.enrichedMetaCount ? `, ${prog.enrichedMetaCount} bios` : "";
        syncBannerText.textContent = `Metadata Lookup ${prog.checked}/${prog.total}: ${prog.current} (${prog.verifiedCount} posters${metaTxt})…`;
        if (prog.total > 0) syncProgressFill.style.width = `${Math.round((prog.checked / prog.total) * 100)}%`;
    });
    let expChunkRenderTimer = null;
    window.fontVault.on("exp-families-chunk", (chunk) => {
        if (!chunk || !Array.isArray(chunk.families) || chunk.families.length === 0) return;
        const mapById = new Map((state.expFamilies || []).map((f, idx) => [f.id, idx]));
        for (const item of chunk.families) {
            const idx = mapById.get(item.id);
            if (idx !== undefined) {
                state.expFamilies[idx] = item;
            } else {
                mapById.set(item.id, state.expFamilies.length);
                state.expFamilies.push(item);
            }
        }
        if (chunk.stats) state.expStats = chunk.stats;
        updateCounters();

        state.expSources.add(chunk.source);
        if (state.scope !== "exp_web") {
            state.scope = "exp_web";
            syncExpSourceUI();
        }

        clearTimeout(expChunkRenderTimer);
        expChunkRenderTimer = setTimeout(() => {
            const prevScroll = vaultViewport ? vaultViewport.scrollTop : 0;
            renderMainViewport();
            if (vaultViewport && prevScroll > 0) vaultViewport.scrollTop = prevScroll;
        }, 350);
    });

    window.fontVault.on("vault-updated-batch", () => refreshVaultState());
    window.fontVault.on("watched-folders-synced", (sum) => {
        if (sum && sum.changed) {
            showToast(formatSyncSummary(sum), "success");
        }
    });
    window.fontVault.on("new-font-added", async (payload) => {
        await refreshVaultState();
        showToast(`New Font Added: ${(payload.families || []).map((f) => f.family).join(", ")} ✓`, "success");
    });
    window.fontVault.on("adobe-activation-changed", (statusObj) => {
        state.activationMap = statusObj.map || {};
        state.adobeCommonWritable = Boolean(statusObj.adobeCommonWritable);
        renderMainViewport();
        if (state.selectedFamilyId) openDetailDrawer(state.selectedFamilyId);
    });
    window.fontVault.on("api-keys-captured", (keys) => {
        if (keys?.apiId && keys?.apiHash) {
            tgApiId.value = keys.apiId;
            tgApiHash.value = keys.apiHash;
            showToast("Captured API ID & API Hash ✓", "success");
        }
    });
    window.fontVault.on("update-status", (info) => {
        applyUpdateStatusUI(info);
        if (info?.ok && info.updateAvailable) {
            showToast(`New update v${info.latestVersion} available in Settings ✓`, "success");
        }
    });
    window.fontVault.on("update-download-progress", (prog) => {
        syncBanner.classList.remove("hidden");
        if (prog?.percent >= 0) syncProgressFill.style.width = `${prog.percent}%`;
        syncBannerText.textContent = `Downloading update: ${prog?.percent || 0}%…`;
    });

    // -----------------------------------------------------------------
    // BACKGROUND VISUAL ANALYZER & BOOTSTRAP
    // -----------------------------------------------------------------
    async function runBackgroundVisualAnalysis() {
        if (state.isAnalyzingVisual || !window.TypographicAnalyzer) return;
        // Skip Chromium canvas measurement on huge EN/system batches; cap to 60 Arabic vault items per pass
        const pending = state.families
            .filter((f) => !f.visualAnalyzed && f.supports_arabic && !f.isSystemInstalled)
            .slice(0, 60);
        if (pending.length === 0) return;

        state.isAnalyzingVisual = true;
        try {
            const batchUpdates = [];
            const CHUNK = 4;
            for (let i = 0; i < pending.length; i += CHUNK) {
                const slice = pending.slice(i, i + CHUNK);
                const results = await Promise.all(
                    slice.map(async (fam) => {
                        const primary = getPrimaryFace(fam);
                        if (!primary) return null;
                        const alias = ensureFontFaceLoaded(primary, fam.family);
                        const metrics = await window.TypographicAnalyzer.analyzeFontVisually(alias, fam);
                        if (metrics) {
                            fam.opticalWeight = metrics.opticalWeight;
                            fam.contrast = metrics.contrast;
                            fam.contrastRatio = metrics.contrastRatio;
                            fam.widthProportion = metrics.widthProportion;
                            fam.visualAnalyzed = true;
                            return metrics;
                        }
                        return null;
                    })
                );
                for (const m of results) {
                    if (m) batchUpdates.push(m);
                }
                if (batchUpdates.length >= 24) {
                    await window.fontVault.updateVisualMetrics(batchUpdates.splice(0, batchUpdates.length));
                }
                await new Promise((r) => setTimeout(r, 60));
            }
            if (batchUpdates.length > 0) {
                await window.fontVault.updateVisualMetrics(batchUpdates);
            }
        } finally {
            state.isAnalyzingVisual = false;
            if (state.weightMin > 100 || state.weightMax < 900 || state.contrastMin > 1 || state.contrastMax < 3 || state.widthMin > 1 || state.widthMax < 3) {
                renderMainViewport();
            }
        }
    }

    async function refreshVaultState() {
        const res = await window.fontVault.getState();
        if (res && res.ok) {
            state.families = res.families || [];
            state.expFamilies = res.expFamilies || [];
            state.expStats = res.expStats || {};
            state.activationMap = res.activationMap || {};
            state.adobeCommonWritable = Boolean(res.adobeCommonWritable);
            state.savedConfigHint = res.savedConfigHint || {};
            if (res.rootConfig) updateRootConfigUI(res.rootConfig);
            applyTheme(Boolean(res.savedConfigHint?.lightTheme), false);
            applyDevThumbHeight(res.savedConfigHint?.devThumbHeight || 190, false);
            applyHideSystemDefaultFonts(Boolean(res.savedConfigHint?.settings?.hideSystemDefaultFonts), false);
            applyAppMode(res.savedConfigHint?.appMode || "user");
            applyUiLanguage(res.savedConfigHint?.settings?.uiLang || "en", false);
            state.collections = res.collections || [];
            updateTelegramHeaderPill(res.telegramStatus || {});
            refreshSourcesSummaryBadges();
            rebuildUnifiedPool();
            renderCollectionsSidebar();
            renderLanguagesSidebar();
            renderFoundriesSidebar();
            renderTagsSidebar();
            renderQuickTagsBar();
            updateCompareBar();
            populatePresetSelects(state.testerText);
            updateDualRangeUI();
            renderDiscoverView();
            renderMainViewport();
            applyRepresentativeStyleCardFonts().catch(() => {});
            loadV8SnapshotState().catch((err) => {
                window.__v8Err = err?.stack || err?.message || String(err);
                console.error("v8SnapshotErr:", err);
            });
            if (window.fontVault.signalFirstPaintReady) {
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => window.fontVault.signalFirstPaintReady())
                );
            }
            setTimeout(runBackgroundVisualAnalysis, 1500);
            setTimeout(() => maybeAutoVerifyExpArabic(false), 2600);
        } else if (window.fontVault.signalFirstPaintReady) {
            window.fontVault.signalFirstPaintReady();
        }
    }

    // -----------------------------------------------------------------
    // MULTI-SOURCE MODAL, ADOBE GUIDE, COMPARE & KEYBOARD NAV & I18N
    // -----------------------------------------------------------------
    function refreshSourcesSummaryBadges() {
        const folderCount = (state.savedConfigHint?.watchedFolders || []).length;
        const chanCount = (state.telegramStatus?.channels || []).length || (state.telegramStatus?.channelInput ? 1 : 0);
        const total = folderCount + chanCount;
        if (sourcesBadgeCount) {
            sourcesBadgeCount.textContent = String(total);
            sourcesBadgeCount.classList.toggle("hidden", total === 0);
        }
        if (btnQuickSyncSources) {
            btnQuickSyncSources.classList.toggle("hidden", folderCount === 0);
        }
    }

    function renderTelegramSourcesList() {
        if (!sourcesChannelsList) return;
        const st = state.telegramStatus || {};
        const authorized = Boolean(st.authorized);
        const channels = Array.isArray(st.channels) ? st.channels : [];
        if (srcTgStatusText) {
            srcTgStatusText.textContent = authorized
                ? `Connected (${st.user?.firstName || st.user?.phone || "Account"})`
                : "Not signed in";
        }
        if (srcTgAddRow) srcTgAddRow.classList.toggle("hidden", !authorized);
        if (btnSrcTgSyncAll) btnSrcTgSyncAll.classList.toggle("hidden", !authorized || channels.length === 0);

        sourcesChannelsList.innerHTML = "";
        if (!authorized) {
            const p = document.createElement("div");
            p.style.cssText = "font-size:11.5px;color:var(--text-dim);padding:4px 0;";
            p.textContent = "Sign in to your Telegram account once to sync & watch multiple font channels live.";
            sourcesChannelsList.appendChild(p);
            return;
        }
        if (channels.length === 0) {
            const p = document.createElement("div");
            p.style.cssText = "font-size:11.5px;color:var(--text-dim);padding:4px 0;";
            p.textContent = "No Telegram channels added yet. Paste @channelname or an invite link above.";
            sourcesChannelsList.appendChild(p);
            return;
        }
        for (const ch of channels) {
            const row = document.createElement("div");
            row.className = "watched-folder-row";
            const info = document.createElement("div");
            info.className = "wf-info";
            info.innerHTML = `<div class="wf-path"></div><div class="wf-meta"></div>`;
            info.querySelector(".wf-path").textContent = ch.title || ch.input;
            info.querySelector(".wf-meta").textContent = `${ch.input} · Watching live`;

            const acts = document.createElement("div");
            acts.className = "wf-actions";
            const syncBtn = document.createElement("button");
            syncBtn.type = "button";
            syncBtn.className = "btn-outline btn-xs";
            syncBtn.textContent = "Sync";
            syncBtn.addEventListener("click", () => {
                sourcesModal.classList.add("hidden");
                window.fontVault.tgSyncHistory({ maxMessages: 300, channelId: ch.id });
            });
            const rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.className = "btn-outline btn-xs";
            rmBtn.textContent = "×";
            rmBtn.title = "Remove Telegram channel";
            rmBtn.addEventListener("click", async () => {
                const res = await window.fontVault.tgRemoveChannel(ch.id || ch.input);
                if (res && res.ok) {
                    updateTelegramHeaderPill(res.status || {});
                    renderTelegramSourcesList();
                    refreshSourcesSummaryBadges();
                }
            });
            acts.appendChild(syncBtn);
            acts.appendChild(rmBtn);
            row.appendChild(info);
            row.appendChild(acts);
            sourcesChannelsList.appendChild(row);
        }
    }

    function openSourcesModal() {
        if (!sourcesModal) return;
        renderWatchedFoldersList(sourcesFoldersList);
        renderTelegramSourcesList();
        sourcesModal.classList.remove("hidden");
    }

    if (btnOpenSources) btnOpenSources.addEventListener("click", openSourcesModal);
    if (btnCloseSources) btnCloseSources.addEventListener("click", () => sourcesModal.classList.add("hidden"));
    if (sourcesModal) {
        sourcesModal.addEventListener("click", (ev) => {
            if (ev.target === sourcesModal) sourcesModal.classList.add("hidden");
        });
    }
    if (btnQuickSyncSources) btnQuickSyncSources.addEventListener("click", () => triggerRefreshWatchedFolders(btnQuickSyncSources));
    if (btnSrcSyncFolders) btnSrcSyncFolders.addEventListener("click", () => triggerRefreshWatchedFolders(btnSrcSyncFolders));
    if (btnSrcAddFolders) {
        btnSrcAddFolders.addEventListener("click", async () => {
            btnSrcAddFolders.disabled = true;
            try {
                const res = await window.fontVault.addWatchedFolder({
                    linkInPlace: state.savedConfigHint?.settings?.linkImportedFoldersInPlace !== false,
                });
                if (res && !res.canceled && res.ok) {
                    state.savedConfigHint.watchedFolders = res.watchedFolders || [];
                    state.families = res.families || state.families;
                    renderWatchedFoldersList(sourcesFoldersList);
                    refreshSourcesSummaryBadges();
                    renderMainViewport();
                    showToast(formatSyncSummary(res.syncResult), "success");
                }
            } finally {
                btnSrcAddFolders.disabled = false;
            }
        });
    }
    if (btnSrcTgSetup) {
        btnSrcTgSetup.addEventListener("click", () => {
            sourcesModal.classList.add("hidden");
            openTelegramModal();
        });
    }
    if (btnSrcTgAddChannel) {
        btnSrcTgAddChannel.addEventListener("click", async () => {
            const val = srcTgChannelInput.value.trim();
            if (!val) return;
            btnSrcTgAddChannel.disabled = true;
            try {
                const res = await window.fontVault.tgConnectChannel(val);
                if (res && res.ok) {
                    srcTgChannelInput.value = "";
                    const st = await window.fontVault.tgGetStatus();
                    updateTelegramHeaderPill(st);
                    renderTelegramSourcesList();
                    refreshSourcesSummaryBadges();
                    showToast(`Added channel ${res.channelTitle} ✓`, "success", {
                        actionLabel: "Sync Now",
                        onAction: () => window.fontVault.tgSyncHistory({ maxMessages: 300, channelId: res.channelId }),
                    });
                }
            } catch (err) {
                showToast(`Channel error: ${err.message}`, "error");
            } finally {
                btnSrcTgAddChannel.disabled = false;
            }
        });
    }
    if (btnSrcTgSyncAll) {
        btnSrcTgSyncAll.addEventListener("click", () => {
            sourcesModal.classList.add("hidden");
            window.fontVault.tgSyncHistory({ maxMessages: 300 });
        });
    }
    if (btnSrcScanPc) {
        btnSrcScanPc.addEventListener("click", async () => {
            btnSrcScanPc.disabled = true;
            try {
                const res = await window.fontVault.scanSystemFonts();
                if (res && res.ok) {
                    state.families = res.families || state.families;
                    renderMainViewport();
                    showToast(`Scanned ${res.scannedCount} PC fonts (${res.newFamiliesCount} new) ✓`, "success");
                }
            } finally {
                btnSrcScanPc.disabled = false;
            }
        });
    }

    // Empty State 3 Quick Start Cards
    if ($("btn-empty-single")) {
        $("btn-empty-single").addEventListener("click", async () => {
            const pick = await window.fontVault.pickSingleFontFile();
            if (pick && !pick.canceled && pick.filePath) openSingleFontModal(pick.filePath, "");
        });
    }
    if ($("btn-empty-sources")) $("btn-empty-sources").addEventListener("click", openSourcesModal);
    if ($("btn-empty-scan-pc")) {
        $("btn-empty-scan-pc").addEventListener("click", () => btnSrcScanPc?.click());
    }

    // Adobe Pill Guide Popover
    if (adobePill && adobeGuidePopover) {
        adobePill.addEventListener("click", (ev) => {
            ev.stopPropagation();
            adobeGuidePopover.classList.toggle("hidden");
        });
        btnAgpFilterActive?.addEventListener("click", () => {
            adobeGuidePopover.classList.add("hidden");
            document.querySelector('.nav-filter[data-scope="activated"]')?.click();
        });
        btnAgpClose?.addEventListener("click", () => adobeGuidePopover.classList.add("hidden"));
    }

    // Compare Tray & Modal Events
    if (btnOpenCompare) {
        btnOpenCompare.addEventListener("click", () => {
            if (compareTesterText) compareTesterText.value = state.testerText;
            renderCompareModalList();
            compareModal.classList.remove("hidden");
        });
    }
    if (btnClearCompare) {
        btnClearCompare.addEventListener("click", () => {
            state.pinnedIds.clear();
            updateCompareBar();
            renderMainViewport();
        });
    }
    if (btnCloseCompare) btnCloseCompare.addEventListener("click", () => compareModal.classList.add("hidden"));
    if (compareModal) {
        compareModal.addEventListener("click", (ev) => {
            if (ev.target === compareModal) compareModal.classList.add("hidden");
        });
    }
    if (compareTesterText) {
        compareTesterText.addEventListener("input", () => renderCompareModalList());
    }
    if (compareSizeSlider) {
        compareSizeSlider.addEventListener("input", () => {
            const sz = Number(compareSizeSlider.value);
            compareSizeVal.textContent = `${sz}px`;
            compareRowsList.style.setProperty("--compare-size", `${sz}px`);
        });
    }

    // Right-Click Context Menu Actions
    if (ctxActivate) {
        ctxActivate.addEventListener("click", () => {
            hideCardContextMenu();
            if (ctxTargetFamily) toggleFamilyActivation(ctxTargetFamily);
        });
    }
    if (ctxOpenDrawer) {
        ctxOpenDrawer.addEventListener("click", () => {
            hideCardContextMenu();
            if (ctxTargetFamily) openDetailDrawer(ctxTargetFamily.id);
        });
    }
    if (ctxAddThumb) {
        ctxAddThumb.addEventListener("click", () => {
            hideCardContextMenu();
            if (ctxTargetFamily) pickCustomThumbForFamily(ctxTargetFamily.id);
        });
    }
    if (ctxWebPicker) {
        ctxWebPicker.addEventListener("click", () => {
            hideCardContextMenu();
            if (ctxTargetFamily) openWebPickerModal(ctxTargetFamily);
        });
    }
    if (ctxCollection) {
        ctxCollection.addEventListener("click", () => {
            hideCardContextMenu();
            if (ctxTargetFamily) openCollectionModalForFamily(ctxTargetFamily);
        });
    }
    if (ctxPinCompare) {
        ctxPinCompare.addEventListener("click", () => {
            hideCardContextMenu();
            if (ctxTargetFamily) togglePinFamily(ctxTargetFamily.id);
        });
    }
    if (ctxCopyName) {
        ctxCopyName.addEventListener("click", async () => {
            hideCardContextMenu();
            if (!ctxTargetFamily) return;
            await navigator.clipboard.writeText(ctxTargetFamily.family || "");
            showToast(`Copied "${ctxTargetFamily.family}" ✓`, "success");
        });
    }
    if (ctxReveal) {
        ctxReveal.addEventListener("click", () => {
            hideCardContextMenu();
            const p = ctxTargetFamily ? getPrimaryFace(ctxTargetFamily)?.file_path : "";
            if (p) window.fontVault.revealPath(p);
        });
    }
    if (ctxRemove) {
        ctxRemove.addEventListener("click", () => {
            hideCardContextMenu();
            if (!ctxTargetFamily) return;
            openDetailDrawer(ctxTargetFamily.id);
            drawerDeleteConfirm.classList.remove("hidden");
        });
    }
    document.addEventListener("click", () => {
        hideCardContextMenu();
        if (adobeGuidePopover) adobeGuidePopover.classList.add("hidden");
        if (drawerMoreMenu) drawerMoreMenu.classList.add("hidden");
    });

    // Global Keyboard Navigation & Shortcuts
    document.addEventListener("keydown", (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
            ev.preventDefault();
            globalSearchEl.focus();
            globalSearchEl.select();
            return;
        }
        const activeTag = document.activeElement?.tagName;
        const isTyping = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";
        if (ev.key === "/" && !isTyping) {
            ev.preventDefault();
            globalSearchEl.focus();
            return;
        }
        if (ev.key === "Escape") {
            hideCardContextMenu();
            if (adobeGuidePopover && !adobeGuidePopover.classList.contains("hidden")) { adobeGuidePopover.classList.add("hidden"); return; }
            if (webPickerModal && !webPickerModal.classList.contains("hidden")) { closeWebPickerModal(); return; }
            if (batchWebModal && !batchWebModal.classList.contains("hidden")) { closeBatchWebModal(); return; }
            if (collectionModal && !collectionModal.classList.contains("hidden")) { closeColModal(); return; }
            if (compareModal && !compareModal.classList.contains("hidden")) { compareModal.classList.add("hidden"); return; }
            if (sourcesModal && !sourcesModal.classList.contains("hidden")) { sourcesModal.classList.add("hidden"); return; }
            if (singleFontModal && !singleFontModal.classList.contains("hidden")) { singleFontModal.classList.add("hidden"); return; }
            if (!settingsModal.classList.contains("hidden")) { settingsModal.classList.add("hidden"); return; }
            if (!tgModal.classList.contains("hidden")) { tgModal.classList.add("hidden"); return; }
            if (!lightboxBackdrop.classList.contains("hidden")) { lightboxBackdrop.classList.add("hidden"); return; }
            if (!detailDrawer.classList.contains("hidden")) { closeDetailDrawer(); return; }
            return;
        }
        if (isTyping || !state.currentFilteredList.length) return;
        const visibleSlice = state.currentFilteredList.slice(0, state.renderedCount || PAGE_SIZE);
        if (visibleSlice.length === 0) return;

        if (["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(ev.key)) {
            ev.preventDefault();
            const curId = state.focusedFamilyId || state.selectedFamilyId;
            let idx = visibleSlice.findIndex((f) => f.id === curId);
            const step = ev.key === "ArrowDown" ? 3 : ev.key === "ArrowUp" ? -3 : ev.key === "ArrowRight" ? 1 : -1;
            const actualStep = state.viewMode === "tester" && (ev.key === "ArrowDown" || ev.key === "ArrowUp") ? (ev.key === "ArrowDown" ? 1 : -1) : step;
            idx = idx < 0 ? 0 : Math.max(0, Math.min(visibleSlice.length - 1, idx + actualStep));
            const nextFam = visibleSlice[idx];
            state.focusedFamilyId = nextFam.id;
            document.querySelectorAll(".kbd-focused").forEach((el) => el.classList.remove("kbd-focused"));
            const targetEl = document.querySelector(`[data-family-id="${nextFam.id}"]`);
            if (targetEl) {
                targetEl.classList.add("kbd-focused");
                targetEl.scrollIntoView({ block: "nearest" });
            }
            if (!detailDrawer.classList.contains("hidden")) openDetailDrawer(nextFam.id);
        } else if (ev.key === "Enter" && state.focusedFamilyId) {
            ev.preventDefault();
            openDetailDrawer(state.focusedFamilyId);
        } else if (ev.key === " " && state.focusedFamilyId) {
            ev.preventDefault();
            const fam = findKnownFamily(state.focusedFamilyId);
            if (fam) toggleFamilyActivation(fam);
        }
    });

    // Lightweight EN <-> AR Interface Translation Toggle
    const UI_STRINGS = {
        en: {
            addFontsBtn: "+ Add Fonts",
            syncBtn: "Sync",
            settingsBtn: "Settings",
            searchPh: "Search fonts, styles, or keywords… (Ctrl+K)",
            scopes: { all: "All Fonts", activated: "Active in Adobe", system: "Installed Fonts", recent: "Recently Added", icons: "Icon Fonts" },
            emptyTitle: "Welcome to Arabic Font Vault",
            emptySub: "Drop any font file, archive, or folder right here — or start from one of these quick sources:",
        },
        ar: {
            addFontsBtn: "+ إضافة خطوط",
            syncBtn: "تحديث",
            settingsBtn: "الإعدادات",
            searchPh: "ابحث عن اسم الخط أو النمط... (Ctrl+K)",
            scopes: { all: "كل الخطوط", activated: "المفعّلة في أدوبي", system: "الخطوط المثبتة", recent: "المضافة حديثاً", icons: "خطوط الأيقونات" },
            emptyTitle: "مرحباً بك في خزينة الخطوط العربية",
            emptySub: "اسحب أي خط أو مجلد أو ملف مضغوط وأفلته هنا، أو اختر أحد المصادر:",
        },
    };

    function applyUiLanguage(lang, persist = false) {
        state.uiLang = lang === "ar" ? "ar" : "en";
        const dict = UI_STRINGS[state.uiLang];
        if (langLabel) langLabel.textContent = state.uiLang === "ar" ? "EN" : "عربي";
        if (globalSearchEl) globalSearchEl.placeholder = dict.searchPh;
        document.querySelectorAll(".i18n-lbl").forEach((el) => {
            const key = el.dataset.i18n;
            if (key && dict[key]) el.textContent = dict[key];
        });
        document.querySelectorAll(".nav-filter").forEach((btn) => {
            const sc = btn.dataset.scope;
            const span = btn.querySelector("span:first-child");
            if (span && dict.scopes[sc]) span.textContent = dict.scopes[sc];
        });
        if ($("empty-title")) $("empty-title").textContent = dict.emptyTitle;
        if ($("empty-subtitle")) $("empty-subtitle").textContent = dict.emptySub;
        if (persist) {
            window.fontVault.savePreferences({ settings: { uiLang: state.uiLang } }).catch(() => {});
        }
    }

    if (btnLangToggle) {
        btnLangToggle.addEventListener("click", () => {
            applyUiLanguage(state.uiLang === "en" ? "ar" : "en", true);
        });
    }

    // -----------------------------------------------------------------
    // KHOTOTI V8.0 — 3-TAB SHELL, DISCOVER SHELVES, ADOBE/MYFONTS FACETS & MIRRORS
    // -----------------------------------------------------------------
    const QUICK_TAG_LIST = [
        "Editorial", "Calligraphy", "Headline", "Multi-Weight", "Brush & Hand",
        "Clean & Branding", "Vintage", "Swashes", "Small Caps", "Condensed",
        "Rounded", "Geometric", "Luxury & Fashion", "Variable", "Color", "Tashkeel",
    ];

    const DISCOVER_SHELF_DEFS = [
        { key: "trendingArabic", title: "Trending Arabic", sub: "Rising bilingual & calligraphic typefaces", script: "arabic", preset: { scriptFilter: "AR/EN", sortBy: "trending" } },
        { key: "popularArabic", title: "Most Popular Arabic", sub: "Essential Naskh, Kufic, and modern Arabic families", script: "arabic", preset: { scriptFilter: "AR/EN", sortBy: "recent" } },
        { key: "trendingGlobal", title: "Trending Worldwide", sub: "Fast-climbing releases & FontsInUse favorites", script: "english", preset: { sortBy: "trending" } },
        { key: "popularOverall", title: "Most Popular Overall", sub: "Top-ranked families across the global catalog", script: "all", preset: { sortBy: "recent" } },
        { key: "displayHeadlines", title: "Display & Headlines", sub: "High-impact titling, poster, and editorial display voices", script: "all", preset: { style: "display", sortBy: "recent" } },
        { key: "sansSerif", title: "Sans Serif Workhorses", sub: "Grotesque, geometric, and UI families", script: "all", preset: { style: "sans", sortBy: "recent" } },
        { key: "serifEditorial", title: "Serif Editorial", sub: "Book, magazine, and high-contrast serifs", script: "all", preset: { style: "serif", sortBy: "recent" } },
        { key: "variableFonts", title: "Variable & Interactive", sub: "Continuous weight, width, and optical axes", script: "all", preset: { capVariable: true, sortBy: "recent" } },
    ];

    function switchPrimaryTab(tabName) {
        const clean = ["discover", "library", "packs", "foundries", "identifier"].includes(tabName) ? tabName : "discover";
        state.activeTab = clean;
        // Close full-page font view when navigating via top tabs (matching Adobe Fonts)
        if (detailDrawer && !detailDrawer.classList.contains("hidden")) {
            detailDrawer.classList.add("hidden");
        }
        const btnTabPacks = $("btn-tab-packs");
        const btnTabFoundries = $("btn-tab-foundries");
        const viewPacksEl = $("view-packs");
        const viewFoundriesEl = $("view-foundries");

        if (btnTabDiscover) {
            btnTabDiscover.classList.toggle("active", clean === "discover");
            btnTabDiscover.setAttribute("aria-selected", String(clean === "discover"));
        }
        if (btnTabLibrary) {
            btnTabLibrary.classList.toggle("active", clean === "library");
            btnTabLibrary.setAttribute("aria-selected", String(clean === "library"));
        }
        if (btnTabPacks) {
            btnTabPacks.classList.toggle("active", clean === "packs");
            btnTabPacks.setAttribute("aria-selected", String(clean === "packs"));
        }
        if (btnTabFoundries) {
            btnTabFoundries.classList.toggle("active", clean === "foundries");
            btnTabFoundries.setAttribute("aria-selected", String(clean === "foundries"));
        }
        if (btnTabIdentifier) {
            btnTabIdentifier.classList.toggle("active", clean === "identifier");
            btnTabIdentifier.setAttribute("aria-selected", String(clean === "identifier"));
        }
        if (viewDiscoverEl) viewDiscoverEl.classList.toggle("hidden", clean !== "discover");
        if (viewLibraryEl) viewLibraryEl.classList.toggle("hidden", clean !== "library");
        if (viewPacksEl) viewPacksEl.classList.toggle("hidden", clean !== "packs");
        if (viewFoundriesEl) viewFoundriesEl.classList.toggle("hidden", clean !== "foundries");
        if (viewIdentifierEl) viewIdentifierEl.classList.toggle("hidden", clean !== "identifier");

        if (clean === "packs") renderAfPacksPage();
        if (clean === "foundries") renderAfFoundriesPage($("af-foundries-search")?.value || "");
    }

    const AF_PACK_THEMES = [
        { bg: "linear-gradient(135deg, #16181d 0%, #262a34 100%)", fg: "#f8fafc", accent: "#f59e0b" },
        { bg: "linear-gradient(135deg, #f3efe6 0%, #e7decb 100%)", fg: "#2c241b", accent: "#9a3412" },
        { bg: "linear-gradient(135deg, #0b132b 0%, #1c2541 100%)", fg: "#e0fbfc", accent: "#38bdf8" },
        { bg: "linear-gradient(135deg, #1b4332 0%, #2d6a4f 100%)", fg: "#f1faee", accent: "#b7e4c7" },
        { bg: "linear-gradient(135deg, #4a1525 0%, #7f1d1d 100%)", fg: "#fef2f2", accent: "#fca5a5" },
        { bg: "linear-gradient(135deg, #1e293b 0%, #0f172a 100%)", fg: "#f8fafc", accent: "#a78bfa" },
        { bg: "linear-gradient(135deg, #f8f5f0 0%, #ece4d8 100%)", fg: "#18181b", accent: "#b45309" },
        { bg: "linear-gradient(135deg, #172554 0%, #1e40af 100%)", fg: "#eff6ff", accent: "#93c5fd" },
    ];

    function renderAfPacksPage() {
        const grid = $("af-packs-grid");
        if (!grid) return;
        const packs = state.v8Discover?.packs || [];
        grid.innerHTML = "";
        if (packs.length === 0) {
            grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:48px;">No curated font packs loaded yet.</div>`;
            return;
        }
        packs.forEach((pack, idx) => {
            const theme = AF_PACK_THEMES[idx % AF_PACK_THEMES.length];
            const card = document.createElement("div");
            card.className = "af-pack-card";
            card.addEventListener("click", () => openPackInLibrary(pack));

            const banner = document.createElement("div");
            banner.className = "af-pack-banner";
            banner.style.background = theme.bg;
            banner.style.color = theme.fg;

            const packFontIds = Array.isArray(pack.fontIds) ? pack.fontIds : [];
            const sampleFams = packFontIds
                .map((cid) => state.v8ByCanonicalId?.get(cid) || findKnownFamily(`v8_${cid}`))
                .filter(Boolean)
                .slice(0, 3);

            if (sampleFams.length > 0) {
                sampleFams.forEach((sf, sIdx) => {
                    const line = document.createElement("div");
                    line.className = "af-pack-collage-line";
                    const pFace = getPrimaryFace(sf);
                    if (pFace) {
                        const alias = ensureFontFaceLoaded(pFace, sf.family);
                        line.style.fontFamily = `"${alias}", sans-serif`;
                    }
                    line.style.fontSize = sIdx === 0 ? "30px" : sIdx === 1 ? "22px" : "18px";
                    line.style.color = sIdx === 1 ? theme.accent : theme.fg;
                    line.style.opacity = sIdx === 2 ? "0.85" : "1";
                    if (sf.supports_arabic) {
                        line.dir = "rtl";
                        line.textContent = sf.family;
                    } else {
                        line.textContent = sf.family;
                    }
                    banner.appendChild(line);
                });
            } else {
                const line = document.createElement("div");
                line.className = "af-pack-collage-line";
                line.style.fontSize = "28px";
                line.textContent = pack.title || "Font Pack";
                banner.appendChild(line);
            }

            const body = document.createElement("div");
            body.className = "af-pack-body";
            const title = document.createElement("div");
            title.className = "af-pack-title";
            title.textContent = pack.title || "Font Pack";
            const desc = document.createElement("div");
            desc.className = "af-pack-desc";
            desc.textContent = pack.subtitle || pack.description || "Curated typeface pairing for Creative Cloud.";
            const count = document.createElement("div");
            count.className = "af-pack-count";
            const n = packFontIds.length || pack.count || 0;
            count.textContent = `${n} ${n === 1 ? "font" : "fonts"}`;
            body.appendChild(title);
            body.appendChild(desc);
            body.appendChild(count);

            const footer = document.createElement("div");
            footer.className = "af-pack-footer";
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "af-pack-btn";
            btn.textContent = "View Pack";
            footer.appendChild(btn);

            card.appendChild(banner);
            card.appendChild(body);
            card.appendChild(footer);
            grid.appendChild(card);
        });
    }

    const AF_SPOTLIGHT_META = [
        { cat: "Innovative Ideas", blurb: "Contemporary takes on expressive typography", bg: "linear-gradient(135deg, #fecdd3 0%, #99f6e4 100%)", fg: "#0f172a" },
        { cat: "Editorial Classics", blurb: "Refined text and headline systems built for reading", bg: "linear-gradient(135deg, #fef3c7 0%, #fde68a 100%)", fg: "#1c1917" },
        { cat: "Arabic & Multiscript", blurb: "Harmonized Arabic and Latin typographic craft", bg: "linear-gradient(135deg, #111827 0%, #1f2937 100%)", fg: "#f9fafb" },
        { cat: "Modern Branding", blurb: "Clean geometric and grotesque brand workhorses", bg: "linear-gradient(135deg, #ea580c 0%, #f97316 100%)", fg: "#ffffff" },
        { cat: "Display & Posters", blurb: "High-impact letterforms engineered for headlines", bg: "linear-gradient(135deg, #312e81 0%, #4f46e5 100%)", fg: "#ffffff" },
        { cat: "Independent Studio", blurb: "Hand-crafted families from boutique type designers", bg: "linear-gradient(135deg, #064e3b 0%, #059669 100%)", fg: "#ecfdf5" },
        { cat: "Variable Systems", blurb: "Flexible axes tailored for responsive layouts", bg: "linear-gradient(135deg, #f3f4f6 0%, #e5e7eb 100%)", fg: "#111827" },
        { cat: "Fresh Faces", blurb: "Distinctive silhouettes for modern visual identity", bg: "linear-gradient(135deg, #701a75 0%, #c026d3 100%)", fg: "#ffffff" },
    ];

    let afSelectedSpotlightIdx = 0;

    function renderAfFoundriesPage(filterQuery = "") {
        const grid = $("af-foundries-grid");
        const spotGrid = $("af-spotlight-grid");
        const featBox = $("af-featured-foundry-box");
        const sortSel = $("af-foundries-sort");
        if (!grid) return;

        const pool = state.unifiedPool && state.unifiedPool.length > 0 ? state.unifiedPool : state.families;
        const byFoundry = new Map();
        for (const f of pool) {
            const name = String(f.foundry || "").trim();
            if (!name || /^unknown$/i.test(name)) continue;
            let rec = byFoundry.get(name);
            if (!rec) {
                rec = { name, count: 0, verified: false, fonts: [] };
                byFoundry.set(name, rec);
            }
            rec.count++;
            if (f.verifiedFoundry) rec.verified = true;
            if (rec.fonts.length < 5) rec.fonts.push(f);
        }

        const allSortedByPop = [...byFoundry.values()].sort(
            (a, b) => (Number(b.verified) - Number(a.verified)) || (b.count - a.count)
        );
        const spotlights = allSortedByPop.slice(0, 8);

        const renderFeaturedShowcase = (idx) => {
            if (!featBox || spotlights.length === 0) return;
            afSelectedSpotlightIdx = Math.max(0, Math.min(spotlights.length - 1, idx));
            const item = spotlights[afSelectedSpotlightIdx];
            const meta = AF_SPOTLIGHT_META[afSelectedSpotlightIdx % AF_SPOTLIGHT_META.length];
            const slides = item.fonts.length > 0 ? item.fonts : [{ family: item.name, id: "" }];
            let slideIdx = 0;

            featBox.classList.remove("hidden");
            featBox.innerHTML = "";

            // Left: 520x260 Specimen Carousel
            const leftCol = document.createElement("div");
            leftCol.className = "af-ff-carousel-col";
            const stage = document.createElement("div");
            stage.className = "af-ff-stage";
            stage.style.background = meta.bg;
            stage.style.color = meta.fg;
            const sampleEl = document.createElement("div");
            sampleEl.className = "af-ff-stage-sample";
            const subEl = document.createElement("div");
            subEl.className = "af-ff-stage-sub";
            stage.appendChild(sampleEl);
            stage.appendChild(subEl);

            const foot = document.createElement("div");
            foot.className = "af-ff-carousel-foot";
            const dotsWrap = document.createElement("div");
            dotsWrap.className = "af-ff-dots";
            const visitFontBtn = document.createElement("button");
            visitFontBtn.type = "button";
            visitFontBtn.className = "af-ff-visit-font-link";

            const dotBtns = slides.map((_, dIdx) => {
                const d = document.createElement("button");
                d.type = "button";
                d.className = "af-ff-dot" + (dIdx === 0 ? " active" : "");
                d.addEventListener("click", () => showSlide(dIdx));
                dotsWrap.appendChild(d);
                return d;
            });

            const showSlide = (nIdx) => {
                slideIdx = (nIdx + slides.length) % slides.length;
                const sf = slides[slideIdx];
                const pFace = getPrimaryFace(sf);
                if (pFace) {
                    const alias = ensureFontFaceLoaded(pFace, sf.family);
                    sampleEl.style.fontFamily = `"${alias}", sans-serif`;
                } else {
                    sampleEl.style.fontFamily = "";
                }
                sampleEl.textContent = sf.family;
                subEl.textContent = `${item.name} · ${sf.stylesCount || sf.faces?.length || 1} styles`;
                visitFontBtn.textContent = `Visit ${sf.family}`;
                visitFontBtn.onclick = () => sf.id && openDetailDrawer(sf.id);
                stage.onclick = () => sf.id && openDetailDrawer(sf.id);
                dotBtns.forEach((b, i) => b.classList.toggle("active", i === slideIdx));
            };
            showSlide(0);

            foot.appendChild(dotsWrap);
            foot.appendChild(visitFontBtn);
            leftCol.appendChild(stage);
            leftCol.appendChild(foot);

            // Right: Foundry Eyebrow, Blurb, Bio, Visit Foundry Pill
            const rightCol = document.createElement("div");
            rightCol.className = "af-ff-info-col";
            const eyebrow = document.createElement("div");
            eyebrow.className = "af-ff-eyebrow";
            eyebrow.textContent = meta.cat.toUpperCase();
            const blurb = document.createElement("p");
            blurb.className = "af-ff-blurb";
            blurb.textContent = meta.blurb;
            const title = document.createElement("h2");
            title.className = "af-ff-name";
            title.textContent = item.name;
            const desc = document.createElement("p");
            desc.className = "af-ff-desc";
            desc.textContent = `${item.name} publishes ${item.count.toLocaleString()} font families indexed in your Khototi catalog.`;
            if (window.fontVault?.getFoundryProfile) {
                window.fontVault.getFoundryProfile(item.name).then((pRes) => {
                    if (pRes?.ok && pRes.profile?.description && afSelectedSpotlightIdx === idx) {
                        desc.textContent = pRes.profile.description;
                    }
                }).catch(() => {});
            }

            const actions = document.createElement("div");
            actions.className = "af-ff-actions";
            const readMore = document.createElement("button");
            readMore.type = "button";
            readMore.className = "af-ff-visit-font-link";
            readMore.textContent = "Read more";
            readMore.onclick = () => openFoundryPage(item.name);
            const visitBtn = document.createElement("button");
            visitBtn.type = "button";
            visitBtn.className = "af-ff-btn";
            visitBtn.textContent = "Visit foundry";
            visitBtn.onclick = () => openFoundryPage(item.name);
            actions.appendChild(readMore);
            actions.appendChild(visitBtn);

            rightCol.appendChild(eyebrow);
            rightCol.appendChild(blurb);
            rightCol.appendChild(title);
            rightCol.appendChild(desc);
            rightCol.appendChild(actions);

            featBox.appendChild(leftCol);
            featBox.appendChild(rightCol);

            if (spotGrid) {
                spotGrid.querySelectorAll(".af-spot-card").forEach((c, ci) => {
                    c.classList.toggle("active", ci === afSelectedSpotlightIdx);
                });
            }
        };

        // 8-Item 4x2 Spotlight Selector Grid
        if (spotGrid) {
            spotGrid.innerHTML = "";
            spotlights.forEach((sp, sIdx) => {
                const meta = AF_SPOTLIGHT_META[sIdx % AF_SPOTLIGHT_META.length];
                const card = document.createElement("button");
                card.type = "button";
                card.className = "af-spot-card" + (sIdx === afSelectedSpotlightIdx ? " active" : "");
                card.addEventListener("click", () => renderFeaturedShowcase(sIdx));

                const thumb = document.createElement("div");
                thumb.className = "af-spot-thumb";
                thumb.style.background = meta.bg;
                thumb.style.color = meta.fg;
                const firstFont = sp.fonts[0];
                if (firstFont) {
                    const pFace = getPrimaryFace(firstFont);
                    if (pFace) {
                        const alias = ensureFontFaceLoaded(pFace, firstFont.family);
                        thumb.style.fontFamily = `"${alias}", sans-serif`;
                    }
                    thumb.textContent = firstFont.family;
                } else {
                    thumb.textContent = sp.name;
                }

                const catEl = document.createElement("div");
                catEl.className = "af-spot-cat";
                catEl.textContent = meta.cat;
                const nameEl = document.createElement("div");
                nameEl.className = "af-spot-name";
                nameEl.textContent = sp.name;

                card.appendChild(thumb);
                card.appendChild(catEl);
                card.appendChild(nameEl);
                spotGrid.appendChild(card);
            });
            renderFeaturedShowcase(afSelectedSpotlightIdx);
        }

        // All Foundries 4-Column Open Monogram Directory
        const q = String(filterQuery || "").trim().toLowerCase();
        const sortMode = sortSel ? sortSel.value : "popular";
        const dirList = [...byFoundry.values()]
            .filter((r) => !q || r.name.toLowerCase().includes(q))
            .sort((a, b) => (sortMode === "name" ? a.name.localeCompare(b.name) : b.count - a.count));

        grid.innerHTML = "";
        const frag = document.createDocumentFragment();
        for (const rec of dirList.slice(0, 200)) {
            const item = document.createElement("button");
            item.type = "button";
            item.className = "af-dir-item";
            item.addEventListener("click", () => openFoundryPage(rec.name));

            const av = document.createElement("div");
            av.className = "af-dir-avatar";
            av.textContent = rec.name.charAt(0).toUpperCase();

            const meta = document.createElement("div");
            meta.className = "af-dir-meta";
            const nEl = document.createElement("div");
            nEl.className = "af-dir-name";
            nEl.textContent = rec.name;
            const cEl = document.createElement("div");
            cEl.className = "af-dir-count";
            cEl.textContent = `${rec.count} ${rec.count === 1 ? "font family" : "font families"}`;
            meta.appendChild(nEl);
            meta.appendChild(cEl);

            item.appendChild(av);
            item.appendChild(meta);
            frag.appendChild(item);
        }
        grid.appendChild(frag);
    }

    const cbShowImages = $("cb-show-images");
    if (cbShowImages) {
        cbShowImages.addEventListener("change", () => {
            document.body.classList.toggle("af-hide-card-images", !cbShowImages.checked);
        });
    }
    const afFoundriesSort = $("af-foundries-sort");
    if (afFoundriesSort) {
        afFoundriesSort.addEventListener("change", () => renderAfFoundriesPage($("af-foundries-search")?.value || ""));
    }

    const btnTabPacks = $("btn-tab-packs");
    const btnTabFoundries = $("btn-tab-foundries");
    if (btnTabPacks) btnTabPacks.addEventListener("click", () => switchPrimaryTab("packs"));
    if (btnTabFoundries) btnTabFoundries.addEventListener("click", () => switchPrimaryTab("foundries"));

    const afFoundriesSearch = $("af-foundries-search");
    if (afFoundriesSearch) {
        afFoundriesSearch.addEventListener("input", debounce(() => renderAfFoundriesPage(afFoundriesSearch.value), 120));
    }

    const afHeroSearchForm = $("af-hero-search-form");
    const afHeroSearchInput = $("af-hero-search-input");
    if (afHeroSearchForm && afHeroSearchInput) {
        afHeroSearchForm.addEventListener("submit", (ev) => {
            ev.preventDefault();
            const q = afHeroSearchInput.value.trim();
            state.searchQuery = q;
            if (globalSearchEl) globalSearchEl.value = q;
            if (btnClearSearch) btnClearSearch.classList.toggle("hidden", !q);
            switchPrimaryTab("library");
            renderMainViewport();
        });
    }
    $("af-hero-visual-card")?.addEventListener("click", () => switchPrimaryTab("identifier"));
    $("af-hero-browse-card")?.addEventListener("click", () => switchPrimaryTab("library"));

    // Adobe Fonts Sticky Family Sub-Nav Tab smooth-scrolling
    document.querySelectorAll("#af-family-subnav .af-subnav-tab").forEach((tabBtn) => {
        tabBtn.addEventListener("click", () => {
            document.querySelectorAll("#af-family-subnav .af-subnav-tab").forEach((b) => b.classList.remove("active"));
            tabBtn.classList.add("active");
            const sec = tabBtn.dataset.section;
            const target =
                sec === "about"
                    ? ($("drawer-font-desc") && !$("drawer-font-desc").classList.contains("hidden")
                        ? $("drawer-font-desc")
                        : $("drawer-thumbs-wrap"))
                    : sec === "recommendations"
                      ? $("af-family-recs-section")
                      : sec === "details"
                        ? $("af-family-details-section")
                        : sec === "glyphs"
                          ? $("drawer-glyphs-section")
                          : sec === "opentype"
                            ? $("af-family-ot-section")
                            : $("drawer-specimen-controls");
            if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
        });
    });

    // Camera visual search button inside top search pill -> opens Recommendations / Font Identifier
    $("btn-af-visual-search")?.addEventListener("click", () => switchPrimaryTab("identifier"));

    // Adobe Fonts OpenType Before -> After metadata map
    const AF_OT_FEATURE_MAP = {
        liga: { label: "Standard Ligatures", before: "fi fl", after: "ﬁ ﬂ" },
        dlig: { label: "Discretionary Ligatures", before: "ct st", after: "ct st" },
        calt: { label: "Contextual Alternates", before: "a-b", after: "a–b" },
        smcp: { label: "Small Caps", before: "Abcd", after: "ᴀʙᴄᴅ" },
        c2sc: { label: "Caps to Small Caps", before: "ABCD", after: "ᴀʙᴄᴅ" },
        onum: { label: "Oldstyle Figures", before: "1234", after: "1234" },
        lnum: { label: "Lining Figures", before: "1234", after: "1234" },
        tnum: { label: "Tabular Figures", before: "11 88", after: "11 88" },
        frac: { label: "Fractions", before: "1/2 3/4", after: "½ ¾" },
        swsh: { label: "Swashes", before: "A Q R", after: "A Q R" },
        kern: { label: "Kerning", before: "AV To", after: "AV To" },
        ss01: { label: "Stylistic Set 1", before: "a g", after: "ɑ g" },
        ss: { label: "Stylistic Sets", before: "y Y", after: "y Y" },
    };

    function populateAfFamilyExtras(fam) {
        // 1) Language Support pills
        const langsGrid = $("af-family-langs-grid");
        if (langsGrid) {
            langsGrid.innerHTML = "";
            const langs = Array.isArray(fam.languages) ? fam.languages : [];
            const displayLangs = langs.length > 0 ? langs : (fam.supports_arabic ? ["Arabic", "Latin"] : ["Latin"]);
            for (const l of displayLangs) {
                const pill = document.createElement("span");
                pill.className = "af-lang-pill";
                pill.textContent = String(l);
                langsGrid.appendChild(pill);
            }
        }

        // 2) OpenType Before -> After green transformation cards
        const otGrid = $("af-family-ot-grid");
        const otSection = $("af-family-ot-section");
        if (otGrid && otSection) {
            otGrid.innerHTML = "";
            const feats = Array.isArray(fam.features) ? fam.features.map((f) => String(f).toLowerCase()) : [];
            const uniqueFeats = [...new Set(feats)].filter((f) => AF_OT_FEATURE_MAP[f]);
            otSection.classList.toggle("hidden", uniqueFeats.length === 0);
            for (const tag of uniqueFeats) {
                const info = AF_OT_FEATURE_MAP[tag];
                const card = document.createElement("div");
                card.className = "af-ot-card";
                card.innerHTML = `<div class="af-ot-card-head"><span>${info.label}</span><span class="af-ot-tag">${tag}</span></div><div class="af-ot-preview"><span>${info.before}</span><span style="opacity:.4;font-size:16px;">→</span><span class="af-ot-after" style="font-feature-settings:'${tag}' 1;">${info.after}</span></div>`;
                otGrid.appendChild(card);
            }
        }

        // 3) Similar Fonts / Recommendations carousel (via backend v8GetSimilarFonts)
        const recsRow = $("af-family-recs-row");
        const recsSection = $("af-family-recs-section");
        if (recsRow && recsSection) {
            recsRow.innerHTML = "";
            const cid = fam.canonicalId || String(fam.id || "").replace(/^v8_/, "");
            if (window.fontVault?.v8GetSimilarFonts && cid) {
                recsSection.classList.remove("hidden");
                window.fontVault.v8GetSimilarFonts({ familyId: cid, limit: 12 }).then((res) => {
                    if (state.selectedFamilyId !== fam.id) return;
                    if (!res?.ok || !Array.isArray(res.matches) || res.matches.length === 0) {
                        recsSection.classList.add("hidden");
                        return;
                    }
                    recsRow.innerHTML = "";
                    for (const m of res.matches) {
                        const mf = m.family;
                        if (!mf) continue;
                        if (!state.v8ByCanonicalId.has(mf.canonicalId)) state.v8ByCanonicalId.set(mf.canonicalId, mf);
                        const card = document.createElement("button");
                        card.type = "button";
                        card.className = "af-rec-card";
                        card.addEventListener("click", () => openDetailDrawer(mf.id));

                        const spec = document.createElement("div");
                        spec.className = "af-rec-specimen";
                        spec.textContent = mf.supports_arabic ? "أبجد هوز" : "Ag Bb Rr";
                        const primaryFace = getPrimaryFace(mf);
                        if (primaryFace) {
                            const alias = ensureFontFaceLoaded(primaryFace, mf.family);
                            spec.style.fontFamily = `"${alias}", sans-serif`;
                        }
                        if (mf.supports_arabic) spec.dir = "rtl";

                        const n = document.createElement("div");
                        n.className = "af-rec-name";
                        n.textContent = mf.family;
                        const fn = document.createElement("div");
                        fn.className = "af-rec-foundry";
                        fn.textContent = mf.foundry || "Independent";

                        card.appendChild(spec);
                        card.appendChild(n);
                        card.appendChild(fn);
                        recsRow.appendChild(card);
                    }
                }).catch(() => recsSection.classList.add("hidden"));
            } else {
                recsSection.classList.add("hidden");
            }
        }
    }

    if (btnTabDiscover) btnTabDiscover.addEventListener("click", () => switchPrimaryTab("discover"));
    if (btnTabLibrary) btnTabLibrary.addEventListener("click", () => switchPrimaryTab("library"));
    if (btnTabIdentifier) btnTabIdentifier.addEventListener("click", () => switchPrimaryTab("identifier"));
    if (btnDiscoverOpenLibrary) {
        btnDiscoverOpenLibrary.addEventListener("click", () => {
            switchPrimaryTab("library");
        });
    }

    function applyDownloadedV8FamilyUpdate(v8Family, vaultFamily) {
        if (!v8Family || !v8Family.canonicalId) return;
        const cid = v8Family.canonicalId;
        state.v8ByCanonicalId.set(cid, v8Family);
        const idx = state.v8Families.findIndex((x) => x.canonicalId === cid);
        if (idx >= 0) state.v8Families[idx] = v8Family;
        if (vaultFamily && vaultFamily.id) {
            const vIdx = state.families.findIndex((x) => x.id === vaultFamily.id || x.canonicalId === cid);
            if (vIdx >= 0) state.families[vIdx] = vaultFamily;
            else state.families.unshift(vaultFamily);
        }
        rebuildUnifiedPool();
    }

    function scrollRowByArrowBtn(btn) {
        const targetId = btn?.dataset?.scrollTarget;
        const dir = Number(btn?.dataset?.dir || 1);
        const row = targetId ? document.getElementById(targetId) : null;
        if (!row) return;
        const delta = Math.max(280, Math.round(row.clientWidth * 0.8));
        row.scrollBy({ left: dir * delta, behavior: "smooth" });
    }

    document.querySelectorAll(".shelf-arrow-btn[data-scroll-target]").forEach((btn) => {
        btn.addEventListener("click", () => scrollRowByArrowBtn(btn));
    });

    function buildDiscoverFontCard(fam) {
        const primary = getPrimaryFace(fam);
        const alias = ensureFontFaceLoaded(primary, fam.family, { isVariable: Boolean(fam.isVariable || fam.capabilities?.isVariable) });
        const activated = isFamilyActivated(fam);
        const thumbs = getFamilyThumbnails(fam);
        const isAr = fam.supports_arabic || fam.script === "AR" || fam.script === "AR/EN";
        const sampleTxt = isAr ? "أبجد هوز · حروفي" : "Aa Bb Gg Rr";

        const card = document.createElement("div");
        card.className = "discover-font-card";
        card.dataset.familyId = fam.id;
        card.addEventListener("click", () => openDetailDrawer(fam.id));

        const stage = document.createElement("div");
        stage.className = "dfc-stage" + (thumbs.length > 0 ? " show-live-hover" : "");

        const renderSpecFallback = () => {
            const spec = document.createElement("div");
            spec.className = "dfc-specimen";
            spec.style.fontFamily = `"${alias}", sans-serif`;
            spec.dir = isAr ? "rtl" : "ltr";
            spec.textContent = sampleTxt;
            return spec;
        };

        if (thumbs.length > 0) {
            let idx = 0;
            const img = document.createElement("img");
            img.className = "dfc-thumb";
            img.src = toFileUrl(thumbs[0]);
            img.loading = "lazy";
            img.decoding = "async";
            img.onerror = () => {
                img.remove();
                stage.classList.remove("show-live-hover");
                stage.insertBefore(renderSpecFallback(), stage.firstChild);
            };
            stage.appendChild(img);

            const hoverLive = document.createElement("div");
            hoverLive.className = "card-hover-live";
            hoverLive.style.fontFamily = `"${alias}", sans-serif`;
            hoverLive.dir = isAr ? "rtl" : "ltr";
            hoverLive.textContent = sampleTxt;
            stage.appendChild(hoverLive);

            if (thumbs.length > 1) {
                const dotsWrap = document.createElement("div");
                dotsWrap.className = "carousel-dots";
                const dotEls = thumbs.map((_, dIdx) => {
                    const dot = document.createElement("span");
                    dot.className = "carousel-dot" + (dIdx === 0 ? " active" : "");
                    dotsWrap.appendChild(dot);
                    return dot;
                });
                const updateSlide = (nextIdx) => {
                    idx = (nextIdx + thumbs.length) % thumbs.length;
                    img.src = toFileUrl(thumbs[idx]);
                    dotEls.forEach((d, i) => d.classList.toggle("active", i === idx));
                };
                const prevBtn = document.createElement("button");
                prevBtn.type = "button";
                prevBtn.className = "carousel-btn prev";
                prevBtn.textContent = "‹";
                prevBtn.addEventListener("mouseenter", () => stage.classList.remove("show-live-hover"));
                prevBtn.addEventListener("mouseleave", () => stage.classList.add("show-live-hover"));
                prevBtn.addEventListener("click", (ev) => { ev.stopPropagation(); updateSlide(idx - 1); });

                const nextBtn = document.createElement("button");
                nextBtn.type = "button";
                nextBtn.className = "carousel-btn next";
                nextBtn.textContent = "›";
                nextBtn.addEventListener("mouseenter", () => stage.classList.remove("show-live-hover"));
                nextBtn.addEventListener("mouseleave", () => stage.classList.add("show-live-hover"));
                nextBtn.addEventListener("click", (ev) => { ev.stopPropagation(); updateSlide(idx + 1); });

                stage.appendChild(prevBtn);
                stage.appendChild(nextBtn);
                stage.appendChild(dotsWrap);
            }
        } else {
            stage.appendChild(renderSpecFallback());
        }

        const body = document.createElement("div");
        body.className = "dfc-body";

        const titleRow = document.createElement("div");
        titleRow.className = "dfc-title-row";
        const nameEl = document.createElement("div");
        nameEl.className = "dfc-name";
        nameEl.textContent = fam.family;
        nameEl.title = fam.family;
        const scriptEl = document.createElement("span");
        scriptEl.className = "dfc-script";
        scriptEl.textContent = fam.script || "EN";
        titleRow.appendChild(nameEl);
        titleRow.appendChild(scriptEl);

        const foundryEl = document.createElement("div");
        foundryEl.className = "dfc-foundry";
        foundryEl.textContent = fam.foundry ? `${fam.foundry}${fam.verifiedFoundry ? " ✓" : ""}` : "Independent";

        const footRow = document.createElement("div");
        footRow.className = "dfc-footer-row";
        const metaEl = document.createElement("span");
        metaEl.className = "dfc-meta";
        const sc = fam.stylesCount || fam.faces?.length || 1;
        metaEl.textContent = `${sc} ${sc === 1 ? "style" : "styles"}`;

        const actBtn = document.createElement("button");
        actBtn.type = "button";
        actBtn.className = "btn-activate" + (activated ? " is-active" : "");
        actBtn.textContent = activated ? "✓ Active" : (hasDirectArchiveMirror(fam) || !fam.isSnapshotCatalog || fam.downloaded ? "Activate" : "Source ↗");
        actBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            toggleFamilyActivation(fam);
        });

        footRow.appendChild(metaEl);
        footRow.appendChild(actBtn);
        body.appendChild(titleRow);
        body.appendChild(foundryEl);
        body.appendChild(footRow);

        card.appendChild(stage);
        card.appendChild(body);
        observeCardForLazyPosters(card, fam.id);
        return card;
    }

    function openPackInLibrary(pack) {
        if (!pack) return;
        clearAllFilters();
        state.activePackId = pack.id;
        switchPrimaryTab("library");
        renderMainViewport();
    }

    function openShelfInLibrary(shelfDef) {
        clearAllFilters();
        if (shelfDef?.preset?.scriptFilter) {
            state.scriptFilter = shelfDef.preset.scriptFilter;
            document.querySelectorAll(".chip-filter").forEach((b) => b.classList.toggle("active", b.dataset.script === state.scriptFilter));
        }
        if (shelfDef?.preset?.style) {
            state.styleFilters.add(shelfDef.preset.style);
            document.querySelectorAll(`.style-chip[data-style="${shelfDef.preset.style}"]`).forEach((b) => b.classList.add("active"));
        }
        if (shelfDef?.preset?.capVariable) {
            state.capVariable = true;
            if (capVariableEl) capVariableEl.checked = true;
        }
        if (shelfDef?.preset?.sortBy) {
            state.sortBy = shelfDef.preset.sortBy;
            if (sortSelectEl) sortSelectEl.value = state.sortBy;
        }
        switchPrimaryTab("library");
        renderMainViewport();
    }

    function renderDiscoverView() {
        if (!viewDiscoverEl) return;
        if (discoverSnapshotMeta) {
            const c = state.v8Manifest?.counts;
            if (c) {
                discoverSnapshotMeta.textContent = `${Number(c.canonicalFonts || 0).toLocaleString()} indexed fonts · ${Number(c.foundries || 0).toLocaleString()} foundries · ${(c.packs || 0)} curated packs`;
            } else {
                discoverSnapshotMeta.textContent = `${state.families.length.toLocaleString()} local fonts ready`;
            }
        }

        // 1. Curated Font Packs Horizontal Row
        if (discoverPacksRow) {
            discoverPacksRow.innerHTML = "";
            const rawPacks = state.v8Popularity?.packs || [];
            const filteredPacks = rawPacks.filter((pk) => {
                if (state.discoverScript === "arabic") return pk.script === "arabic" || pk.script === "bilingual";
                if (state.discoverScript === "english") return pk.script !== "arabic";
                return true;
            });
            for (const pk of filteredPacks) {
                const leadFam = (pk.fontIds || []).map((id) => state.v8ByCanonicalId.get(id)).find(Boolean);
                const leadAlias = leadFam ? ensureFontFaceLoaded(getPrimaryFace(leadFam), leadFam.family, { isVariable: leadFam.isVariable }) : "";

                const card = document.createElement("div");
                card.className = "pack-card";
                card.addEventListener("click", () => openPackInLibrary(pk));

                const top = document.createElement("div");
                top.className = "pack-card-top";
                const tag = document.createElement("span");
                tag.className = "pack-tag";
                tag.textContent = pk.tag || "Curated Pack";
                const cnt = document.createElement("span");
                cnt.className = "pack-count";
                cnt.textContent = `${pk.fontCount || pk.fontIds?.length || 0} fonts`;
                top.appendChild(tag);
                top.appendChild(cnt);

                const title = document.createElement("div");
                title.className = "pack-title";
                title.textContent = pk.name;

                const desc = document.createElement("div");
                desc.className = "pack-desc";
                desc.textContent = pk.description || "";

                const sample = document.createElement("div");
                sample.className = "pack-sample";
                sample.textContent = pk.previewSample || pk.name;
                if (pk.script === "arabic") sample.dir = "rtl";
                if (leadAlias) sample.style.fontFamily = `"${leadAlias}", sans-serif`;

                card.appendChild(top);
                card.appendChild(title);
                card.appendChild(desc);
                card.appendChild(sample);
                discoverPacksRow.appendChild(card);
            }
        }

        // 2. Dedicated Horizontal Shelves (with left/right arrows per shelf)
        if (discoverShelvesContainer) {
            discoverShelvesContainer.innerHTML = "";
            const shelvesObj = state.v8Popularity?.shelves || {};
            for (const def of DISCOVER_SHELF_DEFS) {
                if (state.discoverScript === "arabic" && def.script === "english") continue;
                if (state.discoverScript === "english" && def.script === "arabic") continue;

                const ids = Array.isArray(shelvesObj[def.key]) ? shelvesObj[def.key] : [];
                let items = ids.map((cid) => state.v8ByCanonicalId.get(cid)).filter(Boolean);
                if (state.discoverScript === "arabic") {
                    const arItems = items.filter((f) => f.supports_arabic);
                    if (arItems.length > 0) items = arItems;
                } else if (state.discoverScript === "english") {
                    const enItems = items.filter((f) => !f.supports_arabic || f.script === "EN" || f.script === "AR/EN");
                    if (enItems.length > 0) items = enItems;
                }
                if (items.length === 0) continue;

                const rowDomId = `shelf-row-${def.key}`;
                const sec = document.createElement("section");
                sec.className = "discover-section";

                const hdr = document.createElement("div");
                hdr.className = "discover-section-header";

                const titles = document.createElement("div");
                titles.className = "discover-section-titles";
                const h2 = document.createElement("h2");
                h2.className = "discover-section-title";
                h2.textContent = def.title;
                const sub = document.createElement("span");
                sub.className = "discover-section-sub";
                sub.textContent = def.sub;
                titles.appendChild(h2);
                titles.appendChild(sub);

                const arrows = document.createElement("div");
                arrows.className = "shelf-arrow-group";
                const viewBtn = document.createElement("button");
                viewBtn.type = "button";
                viewBtn.className = "shelf-viewall-btn";
                viewBtn.textContent = "Browse →";
                viewBtn.addEventListener("click", () => openShelfInLibrary(def));

                const prevBtn = document.createElement("button");
                prevBtn.type = "button";
                prevBtn.className = "shelf-arrow-btn";
                prevBtn.dataset.scrollTarget = rowDomId;
                prevBtn.dataset.dir = "-1";
                prevBtn.setAttribute("aria-label", `Scroll ${def.title} left`);
                prevBtn.textContent = "‹";
                prevBtn.addEventListener("click", () => scrollRowByArrowBtn(prevBtn));

                const nextBtn = document.createElement("button");
                nextBtn.type = "button";
                nextBtn.className = "shelf-arrow-btn";
                nextBtn.dataset.scrollTarget = rowDomId;
                nextBtn.dataset.dir = "1";
                nextBtn.setAttribute("aria-label", `Scroll ${def.title} right`);
                nextBtn.textContent = "›";
                nextBtn.addEventListener("click", () => scrollRowByArrowBtn(nextBtn));

                arrows.appendChild(viewBtn);
                arrows.appendChild(prevBtn);
                arrows.appendChild(nextBtn);
                hdr.appendChild(titles);
                hdr.appendChild(arrows);

                const row = document.createElement("div");
                row.id = rowDomId;
                row.className = "discover-horizontal-row";
                for (const fam of items.slice(0, 24)) {
                    row.appendChild(buildDiscoverFontCard(fam));
                }

                sec.appendChild(hdr);
                sec.appendChild(row);
                discoverShelvesContainer.appendChild(sec);
            }
        }
    }

    if (discoverScriptPills) {
        discoverScriptPills.querySelectorAll(".seg-pill[data-dscript]").forEach((btn) => {
            btn.addEventListener("click", () => {
                state.discoverScript = btn.dataset.dscript || "ALL";
                discoverScriptPills.querySelectorAll(".seg-pill").forEach((b) => b.classList.toggle("active", b === btn));
                renderDiscoverView();
            });
        });
    }

    // Horizontal Quick-Tag Bar + Sidebar Tags + Adobe/MyFonts Facets
    function renderQuickTagsBar() {
        if (!quickTagsBar) return;
        quickTagsBar.innerHTML = "";
        const allBtn = document.createElement("button");
        allBtn.type = "button";
        allBtn.className = "quick-tag-pill" + (state.selectedTags.size === 0 ? " active" : "");
        allBtn.textContent = "All Moods";
        allBtn.addEventListener("click", () => {
            state.selectedTags.clear();
            renderQuickTagsBar();
            renderTagsSidebar();
            renderMainViewport();
        });
        quickTagsBar.appendChild(allBtn);

        for (const tg of QUICK_TAG_LIST) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "quick-tag-pill" + (state.selectedTags.has(tg) ? " active" : "");
            btn.textContent = tg;
            btn.addEventListener("click", () => {
                if (state.selectedTags.has(tg)) state.selectedTags.delete(tg);
                else state.selectedTags.add(tg);
                renderQuickTagsBar();
                renderTagsSidebar();
                renderMainViewport();
            });
            quickTagsBar.appendChild(btn);
        }
    }

    function renderTagsSidebar() {
        const entries = state._cachedTagEntries || [];
        if (tagsCountBadge) tagsCountBadge.textContent = String(entries.length);
        if (!sidebarTagsList) return;
        const tq = (state.tagSearchQuery || "").trim().toLowerCase();
        const filtered = tq ? entries.filter(([name]) => name.toLowerCase().includes(tq)) : entries;
        const shown = state.showAllTags || tq ? filtered : filtered.slice(0, 10);
        sidebarTagsList.innerHTML = "";
        for (const [name, cnt] of shown) {
            const row = document.createElement("div");
            row.className = "foundry-check-row";
            const lbl = document.createElement("label");
            lbl.className = "foundry-check-left";
            const chk = document.createElement("input");
            chk.type = "checkbox";
            chk.checked = state.selectedTags.has(name);
            chk.addEventListener("change", () => {
                if (chk.checked) state.selectedTags.add(name);
                else state.selectedTags.delete(name);
                renderQuickTagsBar();
                renderMainViewport();
            });
            const span = document.createElement("span");
            span.className = "foundry-check-name";
            span.textContent = name;
            lbl.appendChild(chk);
            lbl.appendChild(span);

            const cntEl = document.createElement("span");
            cntEl.className = "nav-count";
            cntEl.textContent = Number(cnt).toLocaleString();
            row.appendChild(lbl);
            row.appendChild(cntEl);
            sidebarTagsList.appendChild(row);
        }
        if (btnShowAllTags) {
            btnShowAllTags.classList.toggle("hidden", filtered.length <= 10 || Boolean(tq));
            btnShowAllTags.innerHTML = state.showAllTags
                ? '<span>Show fewer tags</span><span class="show-all-chev">⌃</span>'
                : '<span>Show all tags</span><span class="show-all-chev">⌄</span>';
        }
    }

    function syncFacetPillsUI() {
        document.querySelectorAll("[data-case-filter]").forEach((b) => {
            b.classList.toggle("active", state.caseFilter === b.dataset.caseFilter);
        });
        document.querySelectorAll("#family-size-pills [data-fsize]").forEach((b) => {
            b.classList.toggle("active", state.familySizeFilter === b.dataset.fsize);
        });
        document.querySelectorAll(".ot-tag-btn[data-ot]").forEach((b) => {
            b.classList.toggle("active", state.selectedOtFeatures.has(b.dataset.ot));
        });
        if (pillTechVariable) pillTechVariable.classList.toggle("active", state.techVariable);
        if (pillTechColor) pillTechColor.classList.toggle("active", state.techColor);
        if (pillVerifiedFoundry) pillVerifiedFoundry.classList.toggle("active", state.verifiedFoundryOnly);
        if (pillFiuFeatured) pillFiuFeatured.classList.toggle("active", state.fiuFeaturedOnly);
    }

    if (btnToggleFilters && sidebarEl) {
        btnToggleFilters.addEventListener("click", () => {
            state.sidebarCollapsed = !state.sidebarCollapsed;
            sidebarEl.classList.toggle("collapsed", state.sidebarCollapsed);
            btnToggleFilters.textContent = state.sidebarCollapsed ? "Show Filters" : "Filters";
        });
    }

    const btnSidebarCollapseIcon = $("btn-sidebar-collapse-icon");
    if (btnSidebarCollapseIcon && btnToggleFilters) {
        btnSidebarCollapseIcon.addEventListener("click", () => {
            btnToggleFilters.click();
        });
    }

    const btnExpandAllAcc = $("btn-expand-all-acc");
    if (btnExpandAllAcc) {
        btnExpandAllAcc.addEventListener("click", () => {
            document.querySelectorAll("#sidebar .mf-accordion").forEach((a) => { a.open = true; });
        });
    }

    if (btnToggleAllAcc) {
        btnToggleAllAcc.addEventListener("click", () => {
            document.querySelectorAll("#sidebar .mf-accordion").forEach((a) => { a.open = false; });
        });
    }

    if (btnToggleMoreProps && moreVisualProps) {
        btnToggleMoreProps.addEventListener("click", () => {
            const expanding = moreVisualProps.classList.contains("hidden");
            moreVisualProps.classList.toggle("hidden", !expanding);
            btnToggleMoreProps.innerHTML = expanding
                ? '<span>Show less</span><span class="show-all-chev">⌃</span>'
                : '<span>Show more</span><span class="show-all-chev">⌄</span>';
        });
    }

    if (xHeightMinSlider && xHeightMaxSlider) {
        const handleXHeightSlide = (ev) => {
            let lo = Number(xHeightMinSlider.value);
            let hi = Number(xHeightMaxSlider.value);
            if (lo > hi) {
                if (ev.target === xHeightMinSlider) hi = lo;
                else lo = hi;
            }
            state.xHeightMin = lo;
            state.xHeightMax = hi;
            updateDualRangeUI();
            renderMainViewport();
        };
        xHeightMinSlider.addEventListener("input", handleXHeightSlide);
        xHeightMaxSlider.addEventListener("input", handleXHeightSlide);
    }

    document.querySelectorAll("[data-case-filter]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const val = btn.dataset.caseFilter;
            state.caseFilter = state.caseFilter === val ? "ALL" : val;
            syncFacetPillsUI();
            renderMainViewport();
        });
    });

    document.querySelectorAll("#family-size-pills [data-fsize]").forEach((btn) => {
        btn.addEventListener("click", () => {
            state.familySizeFilter = btn.dataset.fsize || "all";
            syncFacetPillsUI();
            renderMainViewport();
        });
    });

    document.querySelectorAll(".ot-tag-btn[data-ot]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const ft = btn.dataset.ot;
            if (state.selectedOtFeatures.has(ft)) state.selectedOtFeatures.delete(ft);
            else state.selectedOtFeatures.add(ft);
            syncFacetPillsUI();
            renderMainViewport();
        });
    });

    if (pillTechVariable) {
        pillTechVariable.addEventListener("click", () => {
            state.techVariable = !state.techVariable;
            syncFacetPillsUI();
            renderMainViewport();
        });
    }
    if (pillTechColor) {
        pillTechColor.addEventListener("click", () => {
            state.techColor = !state.techColor;
            syncFacetPillsUI();
            renderMainViewport();
        });
    }
    if (pillVerifiedFoundry) {
        pillVerifiedFoundry.addEventListener("click", () => {
            state.verifiedFoundryOnly = !state.verifiedFoundryOnly;
            syncFacetPillsUI();
            renderMainViewport();
        });
    }
    if (pillFiuFeatured) {
        pillFiuFeatured.addEventListener("click", () => {
            state.fiuFeaturedOnly = !state.fiuFeaturedOnly;
            syncFacetPillsUI();
            renderMainViewport();
        });
    }
    if (tagSearchInput) {
        tagSearchInput.addEventListener("input", () => {
            state.tagSearchQuery = tagSearchInput.value || "";
            renderTagsSidebar();
        });
    }
    if (btnShowAllTags) {
        btnShowAllTags.addEventListener("click", () => {
            state.showAllTags = !state.showAllTags;
            renderTagsSidebar();
        });
    }

    function populateDrawerMirrorsDropdown(fam) {
        if (!btnDrawerMirrors || !drawerMirrorsMenu) return;
        const mirrors = Array.isArray(fam?.mirrors) ? fam.mirrors : [];
        const totalMirrors = mirrors.length || fam?._mirrorsCount || 0;
        drawerMirrorsMenu.classList.add("hidden");
        if (totalMirrors === 0) {
            btnDrawerMirrors.classList.add("hidden");
            return;
        }
        btnDrawerMirrors.classList.remove("hidden");
        btnDrawerMirrors.textContent = `Sources (${totalMirrors}) ▾`;
        drawerMirrorsMenu.innerHTML = "";
        if (mirrors.length === 0) {
            drawerMirrorsMenu.innerHTML = '<div class="mirror-sub" style="padding:4px 6px;">Loading mirrors…</div>';
            return;
        }

        mirrors.forEach((m, idx) => {
            const row = document.createElement("div");
            row.className = "mirror-row";

            const info = document.createElement("div");
            info.className = "mirror-info";
            const lbl = document.createElement("div");
            lbl.className = "mirror-label";
            lbl.textContent = m.label || m.source || `Mirror ${idx + 1}`;
            const sub = document.createElement("div");
            sub.className = "mirror-sub";
            const kind = m.downloadType === "direct_archive" ? "Direct Archive" : "External Page";
            const stNote = m.stylesCount ? ` · ${m.stylesCount} styles` : "";
            sub.textContent = `${kind}${stNote}`;
            info.appendChild(lbl);
            info.appendChild(sub);

            if (m.passwordHint) {
                const pwRow = document.createElement("div");
                pwRow.className = "mirror-pw-row";
                const code = document.createElement("span");
                code.className = "mirror-pw-code";
                code.textContent = m.passwordHint;
                const cpBtn = document.createElement("button");
                cpBtn.type = "button";
                cpBtn.className = "btn-outline btn-xs";
                cpBtn.textContent = "Copy PW";
                cpBtn.addEventListener("click", async (ev) => {
                    ev.stopPropagation();
                    await navigator.clipboard.writeText(m.passwordHint);
                    showToast(`Copied archive password "${m.passwordHint}" ✓`, "success");
                });
                pwRow.appendChild(code);
                pwRow.appendChild(cpBtn);
                info.appendChild(pwRow);
            }

            const actBtn = document.createElement("button");
            actBtn.type = "button";
            actBtn.className = "btn-outline btn-xs";
            actBtn.textContent = m.downloadType === "direct_archive" ? "Get" : "Open ↗";
            actBtn.addEventListener("click", async (ev) => {
                ev.stopPropagation();
                drawerMirrorsMenu.classList.add("hidden");
                if (m.downloadType === "external_page" || !m.url) {
                    const extUrl = m.pageUrl || m.url;
                    if (extUrl) {
                        if (m.passwordHint) {
                            try { await navigator.clipboard.writeText(m.passwordHint); } catch {}
                        }
                        window.fontVault.openExternalUrl(extUrl);
                        showToast(`Opened ${m.label || m.source} in browser`, "info");
                    }
                    return;
                }
                showToast(`Downloading from ${m.label || m.source}…`, "info");
                const dlRes = await window.fontVault.v8DownloadMirror({
                    familyId: fam.id,
                    mirrorIndex: idx,
                    activateAfter: true,
                });
                if (dlRes && dlRes.ok) {
                    if (dlRes.v8Family || dlRes.family) {
                        applyDownloadedV8FamilyUpdate(dlRes.v8Family || dlRes.family, dlRes.vaultFamily);
                    }
                    state.activationMap = dlRes.activationMap || state.activationMap;
                    renderDiscoverView();
                    renderMainViewport();
                    if (state.selectedFamilyId === fam.id) openDetailDrawer(fam.id);
                    showToast(`Downloaded & activated ${fam.family} via ${m.label || m.source} ✓`, "success");
                } else {
                    const extUrl = m.pageUrl || dlRes?.externalUrl || dlRes?.externalFallback?.url;
                    showToast(dlRes?.error || "Mirror download failed", "error", extUrl ? {
                        actionLabel: "Open Page ↗",
                        onAction: () => window.fontVault.openExternalUrl(extUrl),
                    } : null);
                }
            });

            row.appendChild(info);
            row.appendChild(actBtn);
            drawerMirrorsMenu.appendChild(row);
        });
    }

    if (btnDrawerMirrors && drawerMirrorsMenu) {
        btnDrawerMirrors.addEventListener("click", (ev) => {
            ev.stopPropagation();
            drawerMirrorsMenu.classList.toggle("hidden");
        });
    }
    document.addEventListener("click", () => {
        if (drawerMirrorsMenu) drawerMirrorsMenu.classList.add("hidden");
    });

    if (btnSyncSnapshots) {
        btnSyncSnapshots.addEventListener("click", async () => {
            if (!window.fontVault.v8SyncSnapshots) return;
            const prevUrl = setSnapshotBaseUrl ? setSnapshotBaseUrl.value.trim() : "";
            await window.fontVault.savePreferences({ snapshotBaseUrl: prevUrl, settings: { ...(state.savedConfigHint?.settings || {}), snapshotBaseUrl: prevUrl } });
            showToast("Checking snapshot updates…", "info");
            try {
                const res = await window.fontVault.v8SyncSnapshots();
                if (res && res.ok) {
                    if (Array.isArray(res.catalogFonts) && res.catalogFonts.length > 0) {
                        applyV8BootPayload(res);
                    }
                    showToast(res.message || `Snapshots synced (${res.mode}) ✓`, "success");
                } else {
                    showToast(res?.error || "Snapshot sync unavailable", "error");
                }
            } catch (err) {
                showToast(`Snapshot sync failed: ${err.message}`, "error");
            }
        });
    }

    function resolvePrefixedAssetRef(ref, prefixes, kind) {
        if (!ref) return "";
        if (ref.startsWith("L:")) return (kind === "thumb" ? prefixes.localThumb : prefixes.localPreview) + ref.slice(2);
        if (ref.startsWith("C:")) return (kind === "thumb" ? prefixes.cacheThumb : prefixes.cachePreview) + ref.slice(2);
        if (ref.startsWith("R:")) return (kind === "thumb" ? prefixes.r2Thumb : prefixes.r2Preview) + ref.slice(2);
        return ref;
    }

    const AR_STYLE_REV = {
        "نسخ": "naskh", "كوفي": "kufic", "رقعة": "ruqaa", "ديواني": "diwani",
        "ثلث": "thuluth", "حر": "handwritten", "عناوين": "display", "هندسي": "geometric", "مطبعي": "editorial",
    };

    function expandSlimCatalogRow(r, prefixes) {
        const hasAr = (r.sc || []).some((s) => /arab/i.test(s));
        const hasEn = (r.sc || []).some((s) => /latin/i.test(s));
        const thumbUrl = resolvePrefixedAssetRef(r.th, prefixes, "thumb");
        const prevUrl = resolvePrefixedAssetRef(r.pv, prefixes, "preview");
        const styleTokens = new Set((r.ct || []).map((x) => String(x).toLowerCase()));
        for (const a of r.ar || []) styleTokens.add(AR_STYLE_REV[a] || String(a).toLowerCase());
        const cNames = ["", "low", "medium", "high"];
        const wNames = ["", "condensed", "normal", "extended"];
        return {
            id: `v8_${r.c}`,
            canonicalId: r.c,
            isSnapshotCatalog: true,
            downloaded: Boolean(r.dl),
            family: r.f,
            slug: r.s,
            postscript: r.s,
            foundry: r.fn || "",
            foundryTier: r.ft || 0,
            verifiedFoundry: Boolean(r.vf),
            fontsInUseCount: r.fiu || 0,
            scripts: r.sc || [],
            script: hasAr && hasEn ? "AR/EN" : hasAr ? "AR" : "EN",
            supports_arabic: hasAr,
            languages: r.lg || [],
            categories: r.ct || [],
            arabicStyles: r.ar || [],
            styles: Array.from(styleTokens),
            stylesCount: r.st || 1,
            isVariable: Boolean(r.v),
            weightMin: r.w0 || 400,
            weightMax: r.w1 || r.w0 || 400,
            weightClass: r.w0 || 400,
            opticalWeight: r.w0 || 400,
            widthMin: r.wd || 2,
            widthMax: r.wd || 2,
            widthProportion: wNames[r.wd || 2] || "normal",
            xHeight: r.xh || 0,
            contrastNum: r.cn || 0,
            contrast: cNames[r.cn || 0] || "medium",
            hasItalic: Boolean(r.it),
            isColor: Boolean(r.cl),
            capsOnly: Boolean(r.cp),
            capabilities: {
                isVariable: Boolean(r.v),
                hasItalic: Boolean(r.it),
                supportsTashkeel: Boolean(r.tk),
                supportsArabicIndicNumerals: Boolean(r.nu),
            },
            features: r.fe || [],
            tags: r.tg || [],
            popularity: { score: r.p || 0, trendingScore: r.tr || 0, badges: [] },
            thumbnails: Array.from(new Set([...(Array.isArray(r.pu) ? r.pu : []), thumbUrl].filter(Boolean))),
            previewWoff2Url: prevUrl,
            faces: [{ ps: r.s, style: "Regular", weightClass: r.w0 || 400, file_path: prevUrl }],
            _hasDirectMirror: Boolean(r.dm),
            _mirrorsCount: r.mc || 0,
            source: "snapshot_v8",
        };
    }

    function applyV8BootPayload(snapRes) {
        if (!snapRes || !snapRes.ok) return;
        state.v8Manifest = snapRes.manifest || null;
        state.v8Popularity = snapRes.popularity || { shelves: {}, packs: [] };
        if (!state.v8ByNormName) state.v8ByNormName = new Map();
        const featList = snapRes.featuredFonts || snapRes.catalogFonts || [];
        for (const f of featList) {
            if (f && f.canonicalId) {
                f._detailsLoaded = true;
                state.v8ByCanonicalId.set(f.canonicalId, f);
                const nk = normalizeFamilyMatchKey(f.family);
                if (nk) state.v8ByNormName.set(nk, f);
            }
        }
        if (snapRes.catalogFonts) state.v8Families = snapRes.catalogFonts;
        renderDiscoverView();
    }

    async function loadV8SnapshotState() {
        if (window.fontVault.v8GetDiscoverPayload) {
            const discRes = await window.fontVault.v8GetDiscoverPayload();
            if (discRes && discRes.ok) {
                applyV8BootPayload(discRes);
            } else {
                renderDiscoverView();
                renderQuickTagsBar();
            }
        }
        if (window.fontVault.v8GetCatalogIndex) {
            const idxRes = await window.fontVault.v8GetCatalogIndex();
            if (idxRes && idxRes.ok && idxRes.json) {
                const rawRows = JSON.parse(idxRes.json);
                const prefixes = idxRes.prefixes || {};
                const expanded = new Array(rawRows.length);
                for (let i = 0; i < rawRows.length; i++) {
                    const row = rawRows[i];
                    const feat = state.v8ByCanonicalId.get(row.c);
                    if (feat && feat._detailsLoaded) {
                        expanded[i] = feat;
                    } else {
                        const obj = expandSlimCatalogRow(row, prefixes);
                        state.v8ByCanonicalId.set(obj.canonicalId, obj);
                        expanded[i] = obj;
                    }
                }
                state.v8Families = expanded;
                rebuildUnifiedPool();
                renderLanguagesSidebar();
                renderFoundriesSidebar();
                renderTagsSidebar();
                renderQuickTagsBar();
                renderDiscoverView();
                renderMainViewport();
            }
        } else if (window.fontVault.v8GetSnapshotState) {
            const snapRes = await window.fontVault.v8GetSnapshotState();
            if (snapRes && snapRes.ok) applyV8BootPayload(snapRes);
        }
    }

    // -----------------------------------------------------------------
    // KHOTOTI V8.0 PHASE 3 — HYBRID OFFLINE FONT IDENTIFIER & CROPPER
    // -----------------------------------------------------------------
    const identToolCard = $("identifier-tool-card");
    const identDropZone = $("ident-drop-zone");
    const identWorkspace = $("ident-workspace");
    const identFileInput = $("ident-file-input");
    const btnIdentPick = $("btn-ident-pick");
    const btnIdentWhatfontis = $("btn-ident-whatfontis");
    const btnIdentChangeImg = $("btn-ident-change-img");
    const btnIdentClear = $("btn-ident-clear");
    const identCropCanvas = $("ident-crop-canvas");
    const identPrepPreview = $("ident-prep-preview");
    const identImgDims = $("ident-img-dims");
    const identScriptPills = $("ident-script-pills");
    const identInvertChk = $("ident-invert-chk");
    const identThreshSlider = $("ident-thresh-slider");
    const identTiltSlider = $("ident-tilt-slider");
    const identTiltVal = $("ident-tilt-val");
    const btnIdentRun = $("btn-ident-run");
    const btnIdentExtWtf = $("btn-ident-ext-wtf");
    const btnIdentExtWfi = $("btn-ident-ext-wfi");
    const identResultsPanel = $("identifier-results-panel");
    const identResultsMeta = $("ident-results-meta");
    const identResultsList = $("ident-results-list");

    const identState = {
        img: null,
        srcCanvas: null,
        scale: 1,
        crop: { x: 0, y: 0, w: 0, h: 0 }, // image coords
        dragMode: null, // "move" | "nw" | "ne" | "sw" | "se" | "draw"
        dragStart: null,
        cropStart: null,
        script: "ALL",
        invert: null, // null = auto
        thresholdBias: 0,
        rotationDeg: 0,
        lastPrep: null,
        cnnWeights: null,
    };

    function resetIdentifierWorkspace() {
        identState.img = null;
        identState.srcCanvas = null;
        identState.lastPrep = null;
        if (viewIdentifierEl) viewIdentifierEl.classList.remove("has-results");
        if (identToolCard) identToolCard.classList.remove("has-image");
        if (identDropZone) identDropZone.classList.remove("hidden");
        if (identWorkspace) identWorkspace.classList.add("hidden");
        if (identResultsList) identResultsList.innerHTML = "";
        if (identFileInput) identFileInput.value = "";
    }

    function drawIdentifierCanvas() {
        if (!identCropCanvas || !identState.img) return;
        const img = identState.img;
        const maxW = 760;
        const maxH = 290;
        const scale = Math.min(maxW / img.width, maxH / img.height, 1.5);
        identState.scale = scale;
        const cw = Math.max(80, Math.round(img.width * scale));
        const ch = Math.max(60, Math.round(img.height * scale));
        identCropCanvas.width = cw;
        identCropCanvas.height = ch;

        const ctx = identCropCanvas.getContext("2d");
        ctx.clearRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);

        const c = identState.crop;
        const rx = Math.round(c.x * scale);
        const ry = Math.round(c.y * scale);
        const rw = Math.max(8, Math.round(c.w * scale));
        const rh = Math.max(8, Math.round(c.h * scale));

        // Subtle dimmed overlay outside selection
        ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
        ctx.fillRect(0, 0, cw, ry);
        ctx.fillRect(0, ry + rh, cw, Math.max(0, ch - (ry + rh)));
        ctx.fillRect(0, ry, rx, rh);
        ctx.fillRect(rx + rw, ry, Math.max(0, cw - (rx + rw)), rh);

        // Selection frame & corner handles
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
        ctx.fillStyle = "#ffffff";
        const hs = 7;
        for (const [hx, hy] of [
            [rx, ry],
            [rx + rw, ry],
            [rx, ry + rh],
            [rx + rw, ry + rh],
        ]) {
            ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
        }
    }

    function updateIdentifierMaskPreview() {
        if (!identState.srcCanvas || !window.TypographicMatcher) return;
        const c = identState.crop;
        const sx = Math.max(0, Math.round(c.x));
        const sy = Math.max(0, Math.round(c.y));
        const sw = Math.max(4, Math.min(identState.img.width - sx, Math.round(c.w)));
        const sh = Math.max(4, Math.min(identState.img.height - sy, Math.round(c.h)));
        if (identImgDims) identImgDims.textContent = `${sw} × ${sh} px cropped`;

        const sctx = identState.srcCanvas.getContext("2d", { willReadFrequently: true });
        const imgData = sctx.getImageData(sx, sy, sw, sh);
        const prep = window.TypographicMatcher.preprocessImageData(imgData.data, sw, sh, {
            invert: identState.invert === null ? undefined : identState.invert,
            thresholdBias: identState.thresholdBias,
            rotationDeg: identState.rotationDeg,
        });
        identState.lastPrep = prep;
        if (identInvertChk && identState.invert === null) {
            identInvertChk.checked = Boolean(prep.inverted);
        }

        if (identPrepPreview) {
            const pctx = identPrepPreview.getContext("2d");
            const outData = pctx.createImageData(window.TypographicMatcher.NORM_W, window.TypographicMatcher.NORM_H);
            for (let i = 0; i < prep.ink.length; i++) {
                const v = Math.max(0, Math.min(255, Math.round((1 - prep.ink[i]) * 255)));
                const p = i * 4;
                outData.data[p] = v;
                outData.data[p + 1] = v;
                outData.data[p + 2] = v;
                outData.data[p + 3] = 255;
            }
            pctx.putImageData(outData, 0, 0);
        }
    }

    function loadIdentifierImageElement(img) {
        identState.img = img;
        const off = document.createElement("canvas");
        off.width = img.width;
        off.height = img.height;
        off.getContext("2d", { willReadFrequently: true }).drawImage(img, 0, 0);
        identState.srcCanvas = off;
        identState.invert = null;
        if (identThreshSlider) identThreshSlider.value = "0";
        identState.thresholdBias = 0;
        if (identTiltSlider) identTiltSlider.value = "0";
        identState.rotationDeg = 0;
        if (identTiltVal) identTiltVal.textContent = "0°";

        const padX = Math.round(img.width * 0.08);
        const padY = Math.round(img.height * 0.14);
        identState.crop = {
            x: padX,
            y: padY,
            w: Math.max(16, img.width - padX * 2),
            h: Math.max(16, img.height - padY * 2),
        };

        if (identDropZone) identDropZone.classList.add("hidden");
        if (identWorkspace) identWorkspace.classList.remove("hidden");
        if (identToolCard) identToolCard.classList.add("has-image");
        if (viewIdentifierEl) viewIdentifierEl.classList.remove("has-results");
        drawIdentifierCanvas();
        updateIdentifierMaskPreview();
    }

    function loadIdentifierImageFile(file) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => loadIdentifierImageElement(img);
            img.onerror = async () => {
                // Fallback via Chromium createImageBitmap for WEBP/BMP/clipboard images
                try {
                    const bmp = await createImageBitmap(file);
                    const c = document.createElement("canvas");
                    c.width = bmp.width;
                    c.height = bmp.height;
                    c.getContext("2d").drawImage(bmp, 0, 0);
                    bmp.close();
                    loadIdentifierImageElement(c);
                } catch {
                    showToast("Could not decode that image file.", "error");
                }
            };
            img.src = reader.result;
        };
        reader.onerror = async () => {
            try {
                const bmp = await createImageBitmap(file);
                const c = document.createElement("canvas");
                c.width = bmp.width;
                c.height = bmp.height;
                c.getContext("2d").drawImage(bmp, 0, 0);
                bmp.close();
                loadIdentifierImageElement(c);
            } catch {
                showToast("Could not read that image file.", "error");
            }
        };
        reader.readAsDataURL(file);
    }

    if (identCropCanvas) {
        const getImgPt = (ev) => {
            const rect = identCropCanvas.getBoundingClientRect();
            const scale = identState.scale || 1;
            const cx = (ev.clientX - rect.left) * (identCropCanvas.width / Math.max(1, rect.width));
            const cy = (ev.clientY - rect.top) * (identCropCanvas.height / Math.max(1, rect.height));
            return { ix: cx / scale, iy: cy / scale, sx: cx, sy: cy };
        };

        identCropCanvas.addEventListener("mousedown", (ev) => {
            if (!identState.img) return;
            const { ix, iy, sx, sy } = getImgPt(ev);
            const s = identState.scale || 1;
            const c = identState.crop;
            const rx = c.x * s, ry = c.y * s, rw = c.w * s, rh = c.h * s;
            const tol = 11;
            let mode = "draw";
            if (Math.abs(sx - rx) <= tol && Math.abs(sy - ry) <= tol) mode = "nw";
            else if (Math.abs(sx - (rx + rw)) <= tol && Math.abs(sy - ry) <= tol) mode = "ne";
            else if (Math.abs(sx - rx) <= tol && Math.abs(sy - (ry + rh)) <= tol) mode = "sw";
            else if (Math.abs(sx - (rx + rw)) <= tol && Math.abs(sy - (ry + rh)) <= tol) mode = "se";
            else if (ix >= c.x && ix <= c.x + c.w && iy >= c.y && iy <= c.y + c.h) mode = "move";

            identState.dragMode = mode;
            identState.dragStart = { ix, iy };
            identState.cropStart = { ...c };
            if (mode === "draw") {
                identState.crop = { x: ix, y: iy, w: 4, h: 4 };
                drawIdentifierCanvas();
            }
        });

        window.addEventListener("mousemove", (ev) => {
            if (!identState.dragMode || !identState.img) return;
            const { ix, iy } = getImgPt(ev);
            const W = identState.img.width, H = identState.img.height;
            const clampX = (v) => Math.max(0, Math.min(W, v));
            const clampY = (v) => Math.max(0, Math.min(H, v));
            const cs = identState.cropStart;
            const ds = identState.dragStart;
            const dx = ix - ds.ix, dy = iy - ds.iy;
            let next = { ...identState.crop };

            if (identState.dragMode === "move") {
                next.x = Math.max(0, Math.min(W - cs.w, cs.x + dx));
                next.y = Math.max(0, Math.min(H - cs.h, cs.y + dy));
            } else if (identState.dragMode === "draw") {
                const x0 = clampX(Math.min(ds.ix, ix));
                const y0 = clampY(Math.min(ds.iy, iy));
                const x1 = clampX(Math.max(ds.ix, ix));
                const y1 = clampY(Math.max(ds.iy, iy));
                next = { x: x0, y: y0, w: Math.max(12, x1 - x0), h: Math.max(12, y1 - y0) };
            } else {
                let x0 = cs.x, y0 = cs.y, x1 = cs.x + cs.w, y1 = cs.y + cs.h;
                if (identState.dragMode.includes("w")) x0 = Math.min(x1 - 12, clampX(ix));
                if (identState.dragMode.includes("e")) x1 = Math.max(x0 + 12, clampX(ix));
                if (identState.dragMode.includes("n")) y0 = Math.min(y1 - 12, clampY(iy));
                if (identState.dragMode.includes("s")) y1 = Math.max(y0 + 12, clampY(iy));
                next = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
            }
            identState.crop = next;
            drawIdentifierCanvas();
        });

        window.addEventListener("mouseup", () => {
            if (!identState.dragMode) return;
            identState.dragMode = null;
            updateIdentifierMaskPreview();
        });
    }

    async function runFontIdentification() {
        if (!identState.lastPrep || !window.TypographicMatcher || !window.fontVault.v8MatchFontEmbedding) {
            showToast("Please load and crop an image first.", "info");
            return;
        }
        if (identState.lastPrep.inkH < 4) {
            showToast("No readable text ink detected in selection — try adjusting Threshold or Invert Colors.", "error");
            return;
        }
        if (btnIdentRun) {
            btnIdentRun.disabled = true;
            btnIdentRun.textContent = "Identifying…";
        }
        try {
            if (!identState.cnnWeights) {
                const wRes = await window.fontVault.v8GetCnnWeights();
                if (!wRes?.ok || !wRes.weights) throw new Error(wRes?.error || "Could not load neural weights.");
                identState.cnnWeights = wRes.weights;
            }
            const t0 = performance.now();
            const vecF32 = window.TypographicMatcher.extractCnnEmbeddingFromPrep(identState.lastPrep, identState.cnnWeights);
            const matchRes = await window.fontVault.v8MatchFontEmbedding({
                vector: Array.from(vecF32),
                script: identState.script,
                topK: 12,
            });
            const totalMs = Math.round(performance.now() - t0);
            if (!matchRes || !matchRes.ok) {
                throw new Error(matchRes?.error || "Offline matching failed.");
            }

            if (identResultsMeta) {
                identResultsMeta.textContent = `Top ${matchRes.matches.length} of ${Number(matchRes.totalIndexed || 0).toLocaleString()} indexed fonts · ${totalMs} ms`;
            }
            if (identResultsList) {
                identResultsList.innerHTML = "";
                matchRes.matches.forEach((m, idx) => {
                    const fam = m.family;
                    if (!fam) return;
                    const primary = getPrimaryFace(fam);
                    const alias = ensureFontFaceLoaded(primary, fam.family, { isVariable: fam.isVariable });
                    const activated = isFamilyActivated(fam);
                    const isAr = fam.supports_arabic || fam.script === "AR" || fam.script === "AR/EN";

                    const row = document.createElement("div");
                    row.className = "ident-match-row";
                    row.dataset.familyId = fam.id;
                    row.addEventListener("click", () => openDetailDrawer(fam.id));

                    const top = document.createElement("div");
                    top.className = "ident-match-top";

                    const meta = document.createElement("div");
                    meta.className = "ident-match-meta";
                    const rank = document.createElement("span");
                    rank.className = "ident-rank-badge";
                    rank.textContent = `#${idx + 1}`;
                    const name = document.createElement("strong");
                    name.textContent = fam.family;
                    const foundry = document.createElement("span");
                    foundry.className = "dfc-foundry";
                    foundry.textContent = fam.foundry ? `${fam.foundry}${fam.verifiedFoundry ? " ✓" : ""}` : "Independent";
                    const sim = document.createElement("span");
                    sim.className = "ident-sim-pill";
                    sim.textContent = `${m.similarityPct}% match`;
                    meta.appendChild(rank);
                    meta.appendChild(name);
                    meta.appendChild(foundry);
                    meta.appendChild(sim);

                    const actBtn = document.createElement("button");
                    actBtn.type = "button";
                    actBtn.className = "btn-activate" + (activated ? " is-active" : "");
                    actBtn.textContent = getActivationButtonText(fam, activated, false);
                    actBtn.addEventListener("click", (ev) => {
                        ev.stopPropagation();
                        toggleFamilyActivation(fam);
                    });

                    top.appendChild(meta);
                    top.appendChild(actBtn);

                    const spec = document.createElement("div");
                    spec.className = "ident-match-specimen";
                    spec.style.fontFamily = `"${alias}", sans-serif`;
                    spec.dir = isAr ? "rtl" : "ltr";
                    spec.textContent = isAr ? "أبجد هوز تصميم مطبعي عربي حديث" : "Whereas disregard and contempt — Aa Bb Gg";

                    row.appendChild(top);
                    row.appendChild(spec);
                    identResultsList.appendChild(row);
                });
            }

            if (viewIdentifierEl) viewIdentifierEl.classList.add("has-results");
        } catch (err) {
            showToast(err.message || "Identification failed.", "error");
        } finally {
            if (btnIdentRun) {
                btnIdentRun.disabled = false;
                btnIdentRun.textContent = "Identify Font";
            }
        }
    }

    async function openExternalIdentifierWithCrop(url, label) {
        if (identState.srcCanvas && window.ClipboardItem) {
            try {
                const c = identState.crop;
                const tmp = document.createElement("canvas");
                tmp.width = Math.max(8, Math.round(c.w));
                tmp.height = Math.max(8, Math.round(c.h));
                tmp.getContext("2d").drawImage(identState.srcCanvas, c.x, c.y, c.w, c.h, 0, 0, tmp.width, tmp.height);
                const blob = await new Promise((res) => tmp.toBlob(res, "image/png"));
                if (blob) {
                    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
                    showToast(`Cropped image copied to clipboard — press Ctrl+V on ${label}`, "info");
                }
            } catch {}
        }
        window.fontVault.openExternalUrl(url);
    }

    if (btnIdentPick && identFileInput) btnIdentPick.addEventListener("click", () => identFileInput.click());
    if (btnIdentChangeImg && identFileInput) btnIdentChangeImg.addEventListener("click", () => identFileInput.click());
    if (btnIdentClear) btnIdentClear.addEventListener("click", resetIdentifierWorkspace);
    if (identFileInput) {
        identFileInput.addEventListener("change", () => {
            if (identFileInput.files?.[0]) loadIdentifierImageFile(identFileInput.files[0]);
        });
    }
    if (identScriptPills) {
        identScriptPills.querySelectorAll(".seg-pill[data-iscript]").forEach((b) => {
            b.addEventListener("click", () => {
                identState.script = b.dataset.iscript || "ALL";
                identScriptPills.querySelectorAll(".seg-pill").forEach((el) => el.classList.toggle("active", el === b));
            });
        });
    }
    if (identInvertChk) {
        identInvertChk.addEventListener("change", () => {
            identState.invert = identInvertChk.checked;
            updateIdentifierMaskPreview();
        });
    }
    if (identThreshSlider) {
        identThreshSlider.addEventListener("input", () => {
            identState.thresholdBias = Number(identThreshSlider.value) || 0;
            updateIdentifierMaskPreview();
        });
    }
    if (identTiltSlider) {
        identTiltSlider.addEventListener("input", () => {
            identState.rotationDeg = Number(identTiltSlider.value) || 0;
            if (identTiltVal) identTiltVal.textContent = `${identState.rotationDeg}°`;
            updateIdentifierMaskPreview();
        });
    }
    if (btnIdentRun) btnIdentRun.addEventListener("click", runFontIdentification);
    if (btnIdentWhatfontis) btnIdentWhatfontis.addEventListener("click", () => openExternalIdentifierWithCrop("https://www.myfonts.com/pages/whatthefont", "WhatTheFont"));
    if (btnIdentExtWtf) btnIdentExtWtf.addEventListener("click", () => openExternalIdentifierWithCrop("https://www.myfonts.com/pages/whatthefont", "WhatTheFont"));
    if (btnIdentExtWfi) btnIdentExtWfi.addEventListener("click", () => openExternalIdentifierWithCrop("https://www.whatfontis.com/", "WhatFontIs"));

    document.addEventListener("paste", (ev) => {
        if (state.activeTab !== "identifier") return;
        const items = Array.from(ev.clipboardData?.items || []);
        const imgItem = items.find((it) => it.type && it.type.startsWith("image/"));
        if (!imgItem) return;
        const file = imgItem.getAsFile();
        if (file) loadIdentifierImageFile(file);
    });

    window.__identTestIdentifyDataUrl = async (dataUrl, script = "ALL") => {
        const img = await new Promise((resolve, reject) => {
            const im = new Image();
            im.onload = () => resolve(im);
            im.onerror = reject;
            im.src = dataUrl;
        });
        switchPrimaryTab("identifier");
        loadIdentifierImageElement(img);
        identState.script = script;
        await runFontIdentification();
        return {
            hasResultsClass: Boolean(viewIdentifierEl?.classList.contains("has-results")),
            matchCount: document.querySelectorAll("#ident-results-list .ident-match-row").length,
            topNames: Array.from(document.querySelectorAll("#ident-results-list .ident-match-meta strong")).slice(0, 5).map((e) => e.textContent),
            metaText: identResultsMeta?.textContent || "",
        };
    };

    refreshVaultState();
})();
