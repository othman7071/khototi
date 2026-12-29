/*
 * Favorite Fonts Sync v3.0 — CEP Live Dock Controller
 * - Backed by %APPDATA%\AdobeFontSync\master_favorites.json + real-time fs.watch
 * - Strictly READ-ONLY native preference import (NEVER modifies Adobe pref files)
 * - Smart Script-Aware Font Preview Box (Option A: OpenType cmap/OS2 + Option B: HTML5 Canvas Glyph Measurement)
 */
(function () {
    "use strict";

    var SAMPLE_AR = "أبجد هوز حطي كلمن — تصميم موشن جرافيك ١٢٣";
    var SAMPLE_EN = "The quick brown fox jumps over the lazy dog 0123";
    var SAMPLE_SYM = "ABC 123 !@#";

    var cp = null;
    var fs = null;
    var pathMod = null;
    var osMod = null;
    try {
        cp = require("child_process");
        fs = require("fs");
        pathMod = require("path");
        osMod = require("os");
    } catch (e) {}

    function normalizeLocalPath(raw) {
        if (!raw) return "";
        var s = String(raw).trim();
        if (/^file:\/\//i.test(s)) {
            s = s.replace(/^file:\/\/\/?/i, "");
            try { s = decodeURIComponent(s); } catch (eDec) {}
            s = s.split("?")[0].split("#")[0];
        } else if (/%[0-9A-Fa-f]{2}/.test(s)) {
            try { s = decodeURIComponent(s); } catch (eDec2) {}
        }
        s = s.replace(/\//g, "\\");
        if (/^\\[A-Za-z]:\\/.test(s)) s = s.slice(1);
        return s;
    }

    function resolveEngineScript() {
        var candidates = [];
        try {
            if (typeof __dirname === "string" && pathMod && __dirname) {
                var dirClean = normalizeLocalPath(__dirname);
                if (dirClean && /^[A-Za-z]:\\/.test(dirClean)) {
                    candidates.push(pathMod.resolve(dirClean, "..", "sync_engine.py"));
                    candidates.push(pathMod.resolve(dirClean, "..", "..", "sync_engine.py"));
                }
            }
            if (window.__adobe_cep__ && window.__adobe_cep__.getSystemPath && pathMod) {
                var extRoot = normalizeLocalPath(window.__adobe_cep__.getSystemPath("extension"));
                if (extRoot) candidates.push(pathMod.join(extRoot, "sync_engine.py"));
            }
            if (window.location && window.location.href && pathMod) {
                var pagePath = normalizeLocalPath(window.location.href);
                if (pagePath && /^[A-Za-z]:\\/.test(pagePath)) {
                    candidates.push(pathMod.join(pathMod.dirname(pagePath), "sync_engine.py"));
                }
            }
            if (process && process.env && pathMod) {
                if (process.env.APPDATA) {
                    candidates.push(pathMod.join(process.env.APPDATA, "Adobe", "CEP", "extensions", "com.fontssync.adobe", "sync_engine.py"));
                }
                var cf86 = process.env["CommonProgramFiles(x86)"] || process.env.CommonProgramFiles;
                if (cf86) {
                    candidates.push(pathMod.join(cf86, "Adobe", "CEP", "extensions", "com.fontssync.adobe", "sync_engine.py"));
                }
            }
        } catch (e) {}
        for (var i = 0; i < candidates.length; i++) {
            try {
                if (candidates[i] && fs && fs.existsSync && fs.existsSync(candidates[i])) return candidates[i];
            } catch (e2) {}
        }
        return "";
    }
    var ENGINE_SCRIPT = resolveEngineScript();

    var APPDATA_DIR = (process && process.env && process.env.APPDATA)
        ? process.env.APPDATA
        : (osMod && pathMod ? pathMod.join(osMod.homedir(), "AppData", "Roaming") : "");

    var SYNC_DIR = pathMod ? pathMod.join(APPDATA_DIR, "AdobeFontSync") : (APPDATA_DIR + "\\AdobeFontSync");
    var MASTER_JSON = pathMod ? pathMod.join(SYNC_DIR, "master_favorites.json") : (SYNC_DIR + "\\master_favorites.json");
    var COLLECTIONS_JSON = pathMod ? pathMod.join(SYNC_DIR, "collections.json") : (SYNC_DIR + "\\collections.json");

    // DOM Elements
    var statusEl = document.getElementById("status-text");
    var hostBadgeEl = document.getElementById("host-badge");
    var countEl = document.getElementById("count-badge");
    var listEl = document.getElementById("font-list");
    var btnStarActive = document.getElementById("btn-star-active");
    var btnImportNative = document.getElementById("btn-import-native");
    var btnLiveHover = document.getElementById("btn-live-hover");
    var collectionFilterBar = document.getElementById("collection-filter-bar");
    var collectionInactiveStrip = document.getElementById("collection-inactive-strip");
    var collectionInactiveText = document.getElementById("collection-inactive-text");

    var previewInput = document.getElementById("preview-input");
    var previewFontLabel = document.getElementById("preview-font-label");
    var previewScriptBadge = document.getElementById("preview-script-badge");
    var previewSizeSlider = document.getElementById("preview-size-slider");
    var previewSizeVal = document.getElementById("preview-size-val");
    var btnAutoSample = document.getElementById("btn-auto-sample");

    var searchInput = document.getElementById("font-search");
    var searchClear = document.getElementById("search-clear");
    var dynamicStyleEl = document.getElementById("dynamic-font-faces");

    // State
    var favoritesList = [];
    var allFontsCatalog = [];
    var collectionsList = [];
    var activeCollectionId = "ALL"; // "ALL" | collection.id
    var registeredFontFaces = {};
    var canvasScriptCache = {};
    var currentPreviewFont = null;
    var selectedFavoriteFamily = null;
    var activeScriptFilter = "ALL"; // "ALL" | "AR_ANY" | "AR/EN" | "EN_ONLY"
    var isAutoSampleMode = true;
    var selfWriteTimestamp = 0;

    // Live Canvas Hover Preview + Keyboard Navigation State
    var liveHoverEnabled = true;
    try {
        var savedHoverPref = window.localStorage ? window.localStorage.getItem("cep_live_hover") : null;
        if (savedHoverPref === "false") liveHoverEnabled = false;
    } catch (ePref) {}
    var hoverSessionActive = false;
    var hoverDebounceTimer = null;
    var lastHoveredKey = "";
    var visibleRowItems = [];
    var focusedRowIndex = -1;

    // Offscreen Canvas for Option B (Fast Canvas Glyph Measurement)
    var offCanvas = document.createElement("canvas");
    offCanvas.width = 300;
    offCanvas.height = 60;
    var offCtx = offCanvas.getContext("2d");

    // -----------------------------------------------------------------
    // 1. EXTENDSCRIPT BRIDGE
    // -----------------------------------------------------------------
    function evalJSX(script, callback) {
        if (window.__adobe_cep__ && window.__adobe_cep__.evalScript) {
            window.__adobe_cep__.evalScript(script, function (res) {
                if (callback) callback(res);
            });
        } else if (callback) {
            callback('{"ok":false,"error":"CEP bridge unavailable"}');
        }
    }

    function escJsxArg(str) {
        return String(str || "")
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "\\'")
            .replace(/"/g, '\\"')
            .replace(/\r/g, "\\r")
            .replace(/\n/g, "\\n")
            .replace(/\t/g, "\\t")
            .replace(/\u2028/g, "\\u2028")
            .replace(/\u2029/g, "\\u2029");
    }

    function setStatus(msg, isOk) {
        statusEl.textContent = msg;
        statusEl.className = isOk !== false ? "status-ok" : "status-err";
    }

    // -----------------------------------------------------------------
    // 2. DYNAMIC @FONT-FACE LOADER (RENDERS SYSTEM & ADOBE CORESYNC FONTS)
    // -----------------------------------------------------------------
    function getCssFontAlias(item) {
        if (!item) return "sans-serif";
        var rawKey = item.postscript || item.family || "DefaultFont";
        var cleanKey = rawKey.replace(/[^a-zA-Z0-9_-]/g, "_");
        var alias = "FSFont_" + cleanKey;

        if (!registeredFontFaces[alias] && dynamicStyleEl) {
            registeredFontFaces[alias] = true;
            var sources = [];
            if (item.family) {
                sources.push('local("' + item.family.replace(/"/g, '\\"') + '")');
            }
            if (item.postscript && item.postscript !== item.family) {
                sources.push('local("' + item.postscript.replace(/"/g, '\\"') + '")');
            }
            if (item.file_path) {
                var fileUrl = "file:///" + String(item.file_path).replace(/\\/g, "/").replace(/^\/+/, "");
                sources.push('url("' + fileUrl + '")');
            }
            if (sources.length > 0) {
                var rule = '@font-face { font-family: "' + alias + '"; src: ' + sources.join(", ") + '; font-display: swap; }\n';
                dynamicStyleEl.appendChild(document.createTextNode(rule));
            }
        }
        return alias;
    }

    // -----------------------------------------------------------------
    // 3. SMART SCRIPT DETECTION (OPTION A: OPENTYPE CMAP + OPTION B: CANVAS)
    // -----------------------------------------------------------------
    function detectScriptViaCanvas(item) {
        var key = item.postscript || item.family;
        if (canvasScriptCache[key]) return canvasScriptCache[key];

        var alias = getCssFontAlias(item);
        var famEsc = (item.family || "").replace(/"/g, '\\"');
        var psEsc = (item.postscript || "").replace(/"/g, '\\"');
        var targetSpec = '"' + alias + '", "' + famEsc + '", "' + psEsc + '"';

        var arTest = "أبجد هوز";
        var enTest = "TheQuickBrownFox";
        var notdefTest = "\uFFFF\uFFFF\uFFFF\uFFFF";

        try {
            offCtx.font = "24px monospace";
            var monoArW = offCtx.measureText(arTest).width;
            var monoEnW = offCtx.measureText(enTest).width;

            offCtx.font = "24px serif";
            var serifArW = offCtx.measureText(arTest).width;
            var serifEnW = offCtx.measureText(enTest).width;

            offCtx.font = "24px " + targetSpec + ", monospace";
            var targetMonoArW = offCtx.measureText(arTest).width;
            var targetMonoEnW = offCtx.measureText(enTest).width;
            var notdefW = offCtx.measureText(notdefTest).width;

            offCtx.font = "24px " + targetSpec + ", serif";
            var targetSerifArW = offCtx.measureText(arTest).width;
            var targetSerifEnW = offCtx.measureText(enTest).width;

            // If target width with monospace fallback equals target width with serif fallback
            // (and differs from generic fallback or notdef), the font itself rendered those glyphs!
            var hasAr = Math.abs(targetMonoArW - targetSerifArW) < 0.5 &&
                        (Math.abs(targetMonoArW - monoArW) > 0.5 || Math.abs(targetSerifArW - serifArW) > 0.5) &&
                        Math.abs(targetMonoArW - notdefW * 2) > 1.0;

            var hasEn = Math.abs(targetMonoEnW - targetSerifEnW) < 0.5 &&
                        (Math.abs(targetMonoEnW - monoEnW) > 0.5 || Math.abs(targetSerifEnW - serifEnW) > 0.5);

            var res = "EN";
            if (hasAr && hasEn) res = "AR/EN";
            else if (hasAr) res = "AR";
            else if (hasEn) res = "EN";

            canvasScriptCache[key] = res;
            return res;
        } catch (e) {
            return "EN";
        }
    }

    function getFontScriptBadge(item) {
        if (!item) return "EN";
        // Option A: Pre-inspected OpenType cmap / OS/2 / hmtx result from sync_engine.py
        if (item.script && (item.script === "AR" || item.script === "AR/EN" || item.script === "EN" || item.script === "SYM")) {
            return item.script;
        }
        // Option B: Fast Offscreen HTML5 Canvas Glyph Measurement fallback
        return detectScriptViaCanvas(item);
    }

    function applyBadgeStyle(badgeEl, scriptCode) {
        badgeEl.textContent = scriptCode;
        badgeEl.className = "script-badge ";
        if (scriptCode === "AR") {
            badgeEl.className += "badge-ar";
            badgeEl.title = "Supports Arabic script (U+0600–U+06FF)";
        } else if (scriptCode === "AR/EN") {
            badgeEl.className += "badge-aren";
            badgeEl.title = "Supports both Arabic & Latin/English scripts";
        } else if (scriptCode === "SYM") {
            badgeEl.className += "badge-sym";
            badgeEl.title = "Symbol / Icon Font";
        } else {
            badgeEl.className += "badge-en";
            badgeEl.title = "Supports Latin / English script";
        }
    }

    function hasArabicCharacters(str) {
        return /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(str || "");
    }

    // -----------------------------------------------------------------
    // 4. SMART FONT PREVIEW BOX CONTROLLER
    // -----------------------------------------------------------------
    function updatePreviewBox(item) {
        if (!item) return;
        currentPreviewFont = item;

        var alias = getCssFontAlias(item);
        var famEsc = (item.family || "").replace(/"/g, '\\"');
        var psEsc = (item.postscript || "").replace(/"/g, '\\"');
        var scriptCode = getFontScriptBadge(item);

        previewFontLabel.textContent = item.family + (item.style && item.style !== "Regular" ? " (" + item.style + ")" : "");
        previewFontLabel.title = item.family + " — PostScript: " + item.postscript;
        applyBadgeStyle(previewScriptBadge, scriptCode);

        previewInput.style.fontFamily = '"' + alias + '", "' + famEsc + '", "' + psEsc + '", sans-serif';
        previewInput.style.fontSize = previewSizeSlider.value + "px";

        if (isAutoSampleMode) {
            if (scriptCode === "AR" || scriptCode === "AR/EN") {
                previewInput.value = SAMPLE_AR;
                previewInput.setAttribute("dir", "rtl");
                previewInput.style.textAlign = "right";
            } else if (scriptCode === "SYM") {
                previewInput.value = SAMPLE_SYM;
                previewInput.setAttribute("dir", "ltr");
                previewInput.style.textAlign = "left";
            } else {
                previewInput.value = SAMPLE_EN;
                previewInput.setAttribute("dir", "ltr");
                previewInput.style.textAlign = "left";
            }
        } else {
            // In custom text mode, automatically orient RTL/LTR based on typed text or font script
            var customTxt = previewInput.value;
            if (hasArabicCharacters(customTxt)) {
                previewInput.setAttribute("dir", "rtl");
                previewInput.style.textAlign = "right";
            } else {
                previewInput.setAttribute("dir", "ltr");
                previewInput.style.textAlign = "left";
            }
        }
    }

    previewSizeSlider.addEventListener("input", function () {
        var sz = previewSizeSlider.value;
        previewSizeVal.textContent = sz + "px";
        previewInput.style.fontSize = sz + "px";
    });

    previewInput.addEventListener("input", function () {
        var val = previewInput.value.trim();
        if (!val) {
            // If user clears the box, re-enable Auto sample mode
            isAutoSampleMode = true;
            if (btnAutoSample) btnAutoSample.classList.add("active");
            if (currentPreviewFont) updatePreviewBox(currentPreviewFont);
            return;
        }
        if (val !== SAMPLE_AR && val !== SAMPLE_EN && val !== SAMPLE_SYM) {
            isAutoSampleMode = false;
            if (btnAutoSample) btnAutoSample.classList.remove("active");
            if (hasArabicCharacters(val)) {
                previewInput.setAttribute("dir", "rtl");
                previewInput.style.textAlign = "right";
            } else {
                previewInput.setAttribute("dir", "ltr");
                previewInput.style.textAlign = "left";
            }
        }
    });

    if (btnAutoSample) {
        btnAutoSample.addEventListener("click", function () {
            isAutoSampleMode = true;
            btnAutoSample.classList.add("active");
            if (currentPreviewFont) {
                updatePreviewBox(currentPreviewFont);
            }
        });
    }

    // -----------------------------------------------------------------
    // 5. PYTHON ENGINE & DIRECT JSON READER
    // -----------------------------------------------------------------
    function resolvePythonExecutable() {
        var candidates = [];
        try {
            var localAppData = (process && process.env && process.env.LOCALAPPDATA)
                ? process.env.LOCALAPPDATA
                : (osMod && pathMod ? pathMod.join(osMod.homedir(), "AppData", "Local") : "");
            if (localAppData && pathMod) {
                candidates.push(pathMod.join(localAppData, "Python", "bin", "python.exe"));
                var pyDir = pathMod.join(localAppData, "Python");
                if (fs && fs.existsSync && fs.existsSync(pyDir)) {
                    var pySub = fs.readdirSync(pyDir);
                    for (var s = pySub.length - 1; s >= 0; s--) {
                        if (/^pythoncore-/i.test(pySub[s])) {
                            candidates.push(pathMod.join(pyDir, pySub[s], "python.exe"));
                        }
                    }
                }
                var pyRoot = pathMod.join(localAppData, "Programs", "Python");
                if (fs && fs.existsSync && fs.existsSync(pyRoot)) {
                    var dirs = fs.readdirSync(pyRoot);
                    for (var d = dirs.length - 1; d >= 0; d--) {
                        if (/^Python3\d+$/i.test(dirs[d])) {
                            candidates.push(pathMod.join(pyRoot, dirs[d], "python.exe"));
                        }
                    }
                }
            }
        } catch (e) {}
        for (var i = 0; i < candidates.length; i++) {
            try {
                if (fs && fs.existsSync && fs.existsSync(candidates[i])) return candidates[i];
            } catch (e2) {}
        }
        return "python";
    }
    var PYTHON_EXE = resolvePythonExecutable();

    function formatEngineError(err, stderr) {
        var raw = (stderr && String(stderr).trim()) ? String(stderr).trim() : (err && err.message ? String(err.message) : "");
        if (!raw) return "Engine error";
        // Strip leading "C:\...\python.exe: " prefix so the real error fits in the status bar
        raw = raw.split(/\r?\n/)[0].replace(/^[A-Za-z]:\\[^:]+pythonw?\.exe:\s*/i, "").trim();
        if (raw.length > 68) raw = raw.slice(0, 65) + "...";
        return raw ? ("Engine error: " + raw) : "Engine error";
    }

    function runEngine(args, callback) {
        if (!cp) {
            setStatus("Node.js child_process unavailable", false);
            return;
        }
        if (!ENGINE_SCRIPT || (fs && fs.existsSync && !fs.existsSync(ENGINE_SCRIPT))) {
            ENGINE_SCRIPT = resolveEngineScript();
        }
        if (!ENGINE_SCRIPT || (fs && fs.existsSync && !fs.existsSync(ENGINE_SCRIPT))) {
            setStatus("Engine missing — reopen Khototi Fonts to repair", false);
            if (callback) callback(null);
            return;
        }
        var opts = {
            encoding: "utf8",
            windowsHide: true,
            timeout: 15000,
            maxBuffer: 10 * 1024 * 1024,
        };
        if (pathMod) {
            try { opts.cwd = pathMod.dirname(ENGINE_SCRIPT); } catch (eCwd) {}
        }
        cp.execFile(
            PYTHON_EXE,
            [ENGINE_SCRIPT].concat(args),
            opts,
            function (err, stdout, stderr) {
                if (err) {
                    setStatus(formatEngineError(err, stderr), false);
                    if (callback) callback(null);
                    return;
                }
                try {
                    var data = JSON.parse(stdout);
                    if (callback) callback(data);
                } catch (parseErr) {
                    setStatus("Parse error", false);
                    if (callback) callback(null);
                }
            }
        );
    }

    function readMasterJsonFast() {
        if (!fs || !fs.existsSync(MASTER_JSON)) return null;
        try {
            var raw = fs.readFileSync(MASTER_JSON, "utf8");
            return JSON.parse(raw);
        } catch (e) {
            return null;
        }
    }

    function normalizeCollection(col) {
        if (!col || typeof col !== "object") return null;
        var id = (typeof col.id === "string" && col.id.trim()) ? col.id.trim() : "";
        if (!id) return null;
        var families = Array.isArray(col.families) ? col.families : [];
        var inactiveRaw = Array.isArray(col.inactiveFamilies) ? col.inactiveFamilies : [];
        var inactiveFamilies = [];
        for (var i = 0; i < inactiveRaw.length; i++) {
            var entry = inactiveRaw[i];
            if (typeof entry === "string" && entry.trim()) {
                inactiveFamilies.push(entry.trim());
            } else if (entry && typeof entry === "object" && typeof entry.family === "string" && entry.family.trim()) {
                inactiveFamilies.push(entry.family.trim());
            }
        }
        var totalMembers = (typeof col.totalMembers === "number" && isFinite(col.totalMembers) && col.totalMembers >= 0)
            ? col.totalMembers
            : null;
        var activeCount = (typeof col.activeCount === "number" && isFinite(col.activeCount) && col.activeCount >= 0)
            ? col.activeCount
            : (typeof col.count === "number" && isFinite(col.count) && col.count >= 0 ? col.count : families.length);

        return {
            id: id,
            name: (typeof col.name === "string" && col.name.trim()) ? col.name.trim() : "Untitled",
            description: (typeof col.description === "string") ? col.description : "",
            families: families,
            count: (typeof col.count === "number" && isFinite(col.count) && col.count >= 0) ? col.count : activeCount,
            activeCount: activeCount,
            totalMembers: totalMembers,
            inactiveFamilies: inactiveFamilies
        };
    }

    function readCollectionsJsonFast() {
        try {
            if (!fs || !COLLECTIONS_JSON || !fs.existsSync(COLLECTIONS_JSON)) return [];
            var raw = fs.readFileSync(COLLECTIONS_JSON, "utf8");
            if (!raw || !raw.trim()) return [];
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.collections)) return [];
            var out = [];
            for (var i = 0; i < parsed.collections.length; i++) {
                var norm = normalizeCollection(parsed.collections[i]);
                if (norm) out.push(norm);
            }
            return out;
        } catch (e) {
            return [];
        }
    }

    // -----------------------------------------------------------------
    // 5B. PROJECT COLLECTIONS FILTERING & PILL BAR
    // -----------------------------------------------------------------
    function getActiveCollection() {
        if (activeCollectionId === "ALL") return null;
        for (var i = 0; i < collectionsList.length; i++) {
            if (collectionsList[i] && collectionsList[i].id === activeCollectionId) {
                return collectionsList[i];
            }
        }
        return null;
    }

    function matchItemInCollection(item, collection) {
        if (!item || !collection || !Array.isArray(collection.families)) return null;
        var itemFam = String(item.family || "").trim().toLowerCase();
        var itemPs = String(item.postscript || "").trim().toLowerCase();
        var itemFacePs = {};
        if (Array.isArray(item.faces)) {
            for (var fi = 0; fi < item.faces.length; fi++) {
                var fPs = item.faces[fi] && (item.faces[fi].ps || item.faces[fi].postscript);
                if (fPs) itemFacePs[String(fPs).trim().toLowerCase()] = true;
            }
        }

        for (var i = 0; i < collection.families.length; i++) {
            var entry = collection.families[i];
            if (!entry) continue;
            var entryFam = String(entry.family || "").trim().toLowerCase();
            if (itemFam && entryFam && itemFam === entryFam) {
                return entry;
            }
            if (Array.isArray(entry.postscripts)) {
                for (var p = 0; p < entry.postscripts.length; p++) {
                    var ep = String(entry.postscripts[p] || "").trim().toLowerCase();
                    if (!ep) continue;
                    if (ep === itemPs || ep === itemFam || itemFacePs[ep]) {
                        return entry;
                    }
                }
            }
        }
        return null;
    }

    function formatRoleLabel(role) {
        var r = String(role || "").trim();
        if (!r) return "";
        return r.charAt(0).toUpperCase() + r.slice(1).toLowerCase();
    }

    function renderCollectionBar() {
        if (!collectionFilterBar) return;
        collectionFilterBar.innerHTML = "";

        if (!collectionsList || collectionsList.length === 0) {
            collectionFilterBar.classList.remove("has-collections");
            activeCollectionId = "ALL";
            return;
        }

        // Reset activeCollectionId if deleted on disk
        if (activeCollectionId !== "ALL" && !getActiveCollection()) {
            activeCollectionId = "ALL";
        }

        collectionFilterBar.classList.add("has-collections");

        var allBtn = document.createElement("button");
        allBtn.type = "button";
        allBtn.className = "collection-pill" + (activeCollectionId === "ALL" ? " active" : "");
        allBtn.setAttribute("data-collection-id", "ALL");
        allBtn.textContent = "All";
        allBtn.title = "Show all active fonts";
        allBtn.addEventListener("click", function () {
            if (activeCollectionId === "ALL") return;
            activeCollectionId = "ALL";
            endLiveHoverSession(false);
            renderCollectionBar();
            renderList();
        });
        collectionFilterBar.appendChild(allBtn);

        for (var i = 0; i < collectionsList.length; i++) {
            (function (col) {
                if (!col || !col.id) return;
                var btn = document.createElement("button");
                btn.type = "button";
                btn.className = "collection-pill" + (activeCollectionId === col.id ? " active" : "");
                btn.setAttribute("data-collection-id", col.id);
                var tooltipParts = [];
                tooltipParts.push(col.description ? (col.name + " — " + col.description) : (col.name || col.id));
                var hasInactiveMeta = (col.totalMembers !== null && col.totalMembers > col.activeCount);
                if (hasInactiveMeta) {
                    tooltipParts.push(col.activeCount + " of " + col.totalMembers + " active");
                }
                if (Array.isArray(col.inactiveFamilies) && col.inactiveFamilies.length > 0) {
                    tooltipParts.push("Inactive: " + col.inactiveFamilies.join(", "));
                }
                btn.title = tooltipParts.join(" · ");

                var nameEl = document.createElement("span");
                nameEl.className = "collection-pill-name";
                nameEl.textContent = col.name || "Untitled";
                btn.appendChild(nameEl);

                var cntText = hasInactiveMeta
                    ? (col.activeCount + "/" + col.totalMembers)
                    : String((typeof col.count === "number")
                        ? col.count
                        : (Array.isArray(col.families) ? col.families.length : 0));
                var countSpan = document.createElement("span");
                countSpan.className = "collection-pill-count";
                countSpan.textContent = cntText;
                btn.appendChild(countSpan);

                btn.addEventListener("click", function () {
                    activeCollectionId = (activeCollectionId === col.id) ? "ALL" : col.id;
                    endLiveHoverSession(false);
                    renderCollectionBar();
                    renderList();
                });

                collectionFilterBar.appendChild(btn);
            })(collectionsList[i]);
        }
    }

    if (collectionFilterBar) {
        collectionFilterBar.addEventListener("wheel", function (ev) {
            if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
                collectionFilterBar.scrollLeft += ev.deltaY;
                ev.preventDefault();
            }
        }, { passive: false });
    }

    // -----------------------------------------------------------------
    // 5C. LIVE CANVAS HOVER PREVIEW CONTROLLER
    // -----------------------------------------------------------------
    function buildAltPostScriptsArg(postscriptName, facesList) {
        var alts = [];
        var seen = {};
        if (postscriptName) {
            seen[postscriptName] = true;
            alts.push(postscriptName);
        }
        if (Array.isArray(facesList)) {
            for (var i = 0; i < facesList.length; i++) {
                var fPs = facesList[i] && (facesList[i].ps || facesList[i].postscript);
                if (fPs && !seen[fPs]) {
                    seen[fPs] = true;
                    alts.push(fPs);
                }
            }
        }
        return alts.join("|");
    }

    function updateLiveHoverToggleUI() {
        if (!btnLiveHover) return;
        btnLiveHover.classList.toggle("active", liveHoverEnabled);
        btnLiveHover.setAttribute("aria-pressed", liveHoverEnabled ? "true" : "false");
        btnLiveHover.title = liveHoverEnabled
            ? "Live canvas hover preview: ON (click to disable)"
            : "Live canvas hover preview: OFF (click to enable)";
    }

    function scheduleLiveHoverPreview(item) {
        if (!liveHoverEnabled || !item) return;

        if (!hoverSessionActive) {
            hoverSessionActive = true;
            lastHoveredKey = "";
            evalJSX("FontSyncHost.beginHoverPreview()");
        }

        if (hoverDebounceTimer) {
            clearTimeout(hoverDebounceTimer);
            hoverDebounceTimer = null;
        }

        var targetItem = item;
        hoverDebounceTimer = setTimeout(function () {
            hoverDebounceTimer = null;
            if (!liveHoverEnabled || !hoverSessionActive || !targetItem) return;
            var ps = targetItem.postscript || targetItem.family || "";
            var fam = targetItem.family || ps;
            var key = ps + "|" + fam;
            if (key === lastHoveredKey) return;
            lastHoveredKey = key;

            var psEsc = escJsxArg(ps);
            var famEsc = escJsxArg(fam);
            var altEsc = escJsxArg(buildAltPostScriptsArg(ps, targetItem.faces));
            evalJSX('FontSyncHost.previewFontOnSelection("' + psEsc + '", "' + famEsc + '", "' + altEsc + '")');
        }, 140);
    }

    function updateCollectionInactiveStrip(activeCol) {
        if (!collectionInactiveStrip || !collectionInactiveText) return;
        var inactive = (activeCol && Array.isArray(activeCol.inactiveFamilies))
            ? activeCol.inactiveFamilies
            : [];
        if (!activeCol || inactive.length === 0) {
            collectionInactiveStrip.classList.remove("visible");
            collectionInactiveStrip.removeAttribute("title");
            collectionInactiveText.textContent = "";
            return;
        }
        var n = inactive.length;
        collectionInactiveText.textContent = n === 1
            ? "1 project font isn't active yet — activate in Khototi"
            : (n + " project fonts aren't active yet — activate in Khototi");
        collectionInactiveStrip.title = "Not active yet: " + inactive.join(", ");
        collectionInactiveStrip.classList.add("visible");
    }

    function endLiveHoverSession(commit, callback) {
        if (hoverDebounceTimer) {
            clearTimeout(hoverDebounceTimer);
            hoverDebounceTimer = null;
        }
        lastHoveredKey = "";
        if (!hoverSessionActive) {
            if (callback) callback(null);
            return;
        }
        hoverSessionActive = false;
        evalJSX("FontSyncHost.endHoverPreview(" + (commit ? "true" : "false") + ")", function (rawRes) {
            if (!callback) return;
            var parsed = null;
            try { parsed = JSON.parse(rawRes); } catch (e) {}
            callback(parsed);
        });
    }

    function commitFontSelection(item) {
        if (!item) return;
        var ps = item.postscript || item.family || "";
        var fam = item.family || ps;
        var key = ps + "|" + fam;

        selectedFavoriteFamily = item.family;
        updatePreviewBox(item);

        if (hoverSessionActive && lastHoveredKey === key) {
            endLiveHoverSession(true, function (res) {
                if (res && res.ok && res.committed && res.count > 0) {
                    var cnt = res.count || 1;
                    setStatus("Applied " + fam + (cnt > 1 ? " (" + cnt + " layers)" : "") + " ✓", true);
                } else {
                    applyFontToHost(item.postscript, item.family, item.faces);
                }
            });
        } else {
            endLiveHoverSession(false);
            applyFontToHost(item.postscript, item.family, item.faces);
        }
        renderList();
    }

    if (btnLiveHover) {
        updateLiveHoverToggleUI();
        btnLiveHover.addEventListener("click", function () {
            liveHoverEnabled = !liveHoverEnabled;
            try {
                if (window.localStorage) {
                    window.localStorage.setItem("cep_live_hover", liveHoverEnabled ? "true" : "false");
                }
            } catch (ePrefSave) {}
            updateLiveHoverToggleUI();
            if (!liveHoverEnabled) {
                endLiveHoverSession(false);
                setStatus("Live Hover OFF", true);
            } else {
                setStatus("Live Hover ON", true);
            }
        });
    }

    function restoreSelectedPreviewBox() {
        if (selectedFavoriteFamily) {
            for (var i = 0; i < favoritesList.length; i++) {
                if (favoritesList[i].family.toLowerCase() === selectedFavoriteFamily.toLowerCase()) {
                    updatePreviewBox(favoritesList[i]);
                    break;
                }
            }
        }
    }

    function clearKeyboardRowFocus() {
        focusedRowIndex = -1;
        for (var i = 0; i < visibleRowItems.length; i++) {
            visibleRowItems[i].el.classList.remove("focused-row");
        }
    }

    function applyKeyboardRowFocus(idx) {
        if (idx < 0 || idx >= visibleRowItems.length) return;
        for (var i = 0; i < visibleRowItems.length; i++) {
            visibleRowItems[i].el.classList.toggle("focused-row", i === idx);
        }
        var entry = visibleRowItems[idx];
        if (entry.el && entry.el.scrollIntoView) {
            try {
                entry.el.scrollIntoView({ block: "nearest" });
            } catch (eScr) {
                entry.el.scrollIntoView(false);
            }
        }
        updatePreviewBox(entry.item);
        scheduleLiveHoverPreview(entry.item);
    }

    // -----------------------------------------------------------------
    // 6. RENDER FAVORITES LIST & QUICK-SEARCH DROPDOWN
    // -----------------------------------------------------------------
    function createFontRowElement(item, isFavorite, roleLabel, rowIndex) {
        var row = document.createElement("div");
        row.className = "font-row";
        if (isFavorite && selectedFavoriteFamily && item.family.toLowerCase() === selectedFavoriteFamily.toLowerCase()) {
            row.className += " selected-row";
        }

        // Register @font-face so hovering renders immediately
        getCssFontAlias(item);

        var left = document.createElement("div");
        left.className = "font-left";

        var icon = document.createElement("span");
        if (isFavorite) {
            icon.className = "font-star";
            icon.textContent = "★";
        } else {
            icon.className = "font-add-star";
            icon.textContent = "+★";
        }

        var nameSpan = document.createElement("span");
        nameSpan.className = "font-name";
        nameSpan.textContent = item.family;

        left.appendChild(icon);
        left.appendChild(nameSpan);

        var right = document.createElement("div");
        right.className = "font-right";

        if (roleLabel) {
            var roleTag = document.createElement("span");
            roleTag.className = "role-badge";
            roleTag.textContent = roleLabel;
            roleTag.title = "Collection role: " + roleLabel;
            right.appendChild(roleTag);
        }

        var badge = document.createElement("span");
        var scriptCode = getFontScriptBadge(item);
        applyBadgeStyle(badge, scriptCode);
        right.appendChild(badge);

        if (isFavorite) {
            row.title = "Click to apply " + item.family + " (" + item.postscript + ") to selected Text Layer(s)";
            var removeBtn = document.createElement("span");
            removeBtn.className = "font-remove";
            removeBtn.textContent = "×";
            removeBtn.title = "Remove " + item.family + " from Favorites";
            removeBtn.addEventListener("click", function (ev) {
                ev.stopPropagation();
                endLiveHoverSession(false);
                unstarFont(item.family);
            });
            right.appendChild(removeBtn);

            row.addEventListener("click", function () {
                commitFontSelection(item);
            });
        } else {
            row.title = "Click to ★ Star " + item.family + " (" + item.postscript + ") into Favorites";
            row.addEventListener("click", function () {
                endLiveHoverSession(false);
                starSpecificFont(item.family, item.postscript, item.style);
            });
        }

        row.addEventListener("mouseenter", function () {
            if (focusedRowIndex !== -1 && focusedRowIndex !== rowIndex) {
                for (var fi = 0; fi < visibleRowItems.length; fi++) {
                    visibleRowItems[fi].el.classList.remove("focused-row");
                }
            }
            focusedRowIndex = rowIndex;
            updatePreviewBox(item);
            scheduleLiveHoverPreview(item);
        });

        row.appendChild(left);
        row.appendChild(right);
        return row;
    }

    function matchesActiveScriptFilter(item) {
        if (activeScriptFilter === "ALL") return true;
        var sc = getFontScriptBadge(item);
        if (activeScriptFilter === "AR_ANY") return sc === "AR" || sc === "AR/EN";
        if (activeScriptFilter === "AR/EN") return sc === "AR/EN";
        if (activeScriptFilter === "EN_ONLY") return sc === "EN";
        return true;
    }

    function renderList() {
        listEl.innerHTML = "";
        visibleRowItems = [];
        focusedRowIndex = -1;

        var query = (searchInput.value || "").trim().toLowerCase();
        searchClear.style.display = query ? "inline" : "none";
        var activeCol = getActiveCollection();
        updateCollectionInactiveStrip(activeCol);

        var favEntries = [];
        for (var fIdx = 0; fIdx < favoritesList.length; fIdx++) {
            var item = favoritesList[fIdx];
            if (!matchesActiveScriptFilter(item)) continue;
            var colMatch = null;
            if (activeCol) {
                colMatch = matchItemInCollection(item, activeCol);
                if (!colMatch) continue;
            }
            if (query) {
                var hit = (item.family && item.family.toLowerCase().indexOf(query) !== -1) ||
                          (item.postscript && item.postscript.toLowerCase().indexOf(query) !== -1) ||
                          (item.script && item.script.toLowerCase().indexOf(query) !== -1) ||
                          (colMatch && colMatch.role && colMatch.role.toLowerCase().indexOf(query) !== -1);
                if (!hit) continue;
            }
            favEntries.push({
                item: item,
                roleLabel: colMatch ? formatRoleLabel(colMatch.role) : ""
            });
        }

        countEl.textContent = (activeScriptFilter === "ALL" && !activeCol && !query)
            ? (favoritesList.length + " active")
            : (favEntries.length + "/" + favoritesList.length + " active");

        if (query || activeScriptFilter !== "ALL" || activeCol) {
            var favHeader = document.createElement("div");
            favHeader.className = "section-divider";
            favHeader.textContent = activeCol
                ? (activeCol.name + " (" + favEntries.length + ")")
                : ("Active Fonts (" + favEntries.length + ")");
            listEl.appendChild(favHeader);
        }

        if (favEntries.length === 0 && !query && activeScriptFilter === "ALL" && !activeCol) {
            var empty = document.createElement("div");
            empty.className = "empty-msg";
            empty.textContent = "No active fonts yet. Activate fonts in Khototi Desktop or click + Layer.";
            listEl.appendChild(empty);
        } else if (favEntries.length === 0 && !query) {
            var emptyFiltered = document.createElement("div");
            emptyFiltered.className = "empty-msg";
            if (activeCol && Array.isArray(activeCol.inactiveFamilies) && activeCol.inactiveFamilies.length > 0) {
                emptyFiltered.textContent = 'No active fonts in "' + activeCol.name + '" yet — activate them in Khototi.';
            } else {
                emptyFiltered.textContent = activeCol
                    ? ('No active fonts match collection "' + activeCol.name + '".')
                    : "No favorite fonts match the selected script filter.";
            }
            listEl.appendChild(emptyFiltered);
        } else {
            favEntries.forEach(function (entry) {
                var rowIdx = visibleRowItems.length;
                var rowEl = createFontRowElement(entry.item, true, entry.roleLabel, rowIdx);
                visibleRowItems.push({ el: rowEl, item: entry.item, isFavorite: true });
                listEl.appendChild(rowEl);
            });
        }

        // If user typed a search query, also show matching installed / Adobe fonts to star!
        if (query && allFontsCatalog.length > 0) {
            var favSet = {};
            favoritesList.forEach(function (f) { favSet[f.family.toLowerCase()] = true; });

            var catalogMatches = [];
            for (var i = 0; i < allFontsCatalog.length; i++) {
                var cItem = allFontsCatalog[i];
                if (favSet[cItem.family.toLowerCase()]) continue;
                var cColMatch = null;
                if (activeCol) {
                    cColMatch = matchItemInCollection(cItem, activeCol);
                    if (!cColMatch) continue;
                }
                if (cItem.family.toLowerCase().indexOf(query) !== -1 ||
                    cItem.postscript.toLowerCase().indexOf(query) !== -1) {
                    if (!matchesActiveScriptFilter(cItem)) continue;
                    catalogMatches.push({
                        item: cItem,
                        roleLabel: cColMatch ? formatRoleLabel(cColMatch.role) : ""
                    });
                    if (catalogMatches.length >= 40) break;
                }
            }

            var catHeader = document.createElement("div");
            catHeader.className = "section-divider";
            catHeader.textContent = "+ Installed / Adobe Fonts (" + catalogMatches.length + " — click to ★)";
            listEl.appendChild(catHeader);

            if (catalogMatches.length === 0) {
                var noCat = document.createElement("div");
                noCat.className = "empty-msg";
                noCat.textContent = "No additional installed fonts match '" + searchInput.value + "'";
                listEl.appendChild(noCat);
            } else {
                catalogMatches.forEach(function (cEntry) {
                    var rowIdx = visibleRowItems.length;
                    var rowEl = createFontRowElement(cEntry.item, false, cEntry.roleLabel, rowIdx);
                    visibleRowItems.push({ el: rowEl, item: cEntry.item, isFavorite: false });
                    listEl.appendChild(rowEl);
                });
            }
        }

        // Initialize preview box with first favorite if nothing previewed yet
        if (!currentPreviewFont && favoritesList.length > 0) {
            selectedFavoriteFamily = favoritesList[0].family;
            updatePreviewBox(favoritesList[0]);
        }
    }

    listEl.addEventListener("mouseleave", function () {
        endLiveHoverSession(false);
        restoreSelectedPreviewBox();
    });

    window.addEventListener("blur", function () {
        endLiveHoverSession(false);
    });

    document.addEventListener("keydown", function (ev) {
        var key = ev.key;
        if (key === "Escape") {
            if (hoverSessionActive) {
                ev.preventDefault();
                endLiveHoverSession(false);
                clearKeyboardRowFocus();
                restoreSelectedPreviewBox();
                setStatus("Hover preview reverted", true);
            } else if (focusedRowIndex !== -1) {
                ev.preventDefault();
                clearKeyboardRowFocus();
                restoreSelectedPreviewBox();
            } else if (document.activeElement === searchInput && searchInput.value) {
                ev.preventDefault();
                searchInput.value = "";
                renderList();
            }
            return;
        }

        if (document.activeElement === previewInput) return;

        if (key === "ArrowDown") {
            if (visibleRowItems.length === 0) return;
            ev.preventDefault();
            focusedRowIndex = (focusedRowIndex + 1) % visibleRowItems.length;
            applyKeyboardRowFocus(focusedRowIndex);
            return;
        }

        if (key === "ArrowUp") {
            if (visibleRowItems.length === 0) return;
            ev.preventDefault();
            focusedRowIndex = focusedRowIndex <= 0 ? (visibleRowItems.length - 1) : (focusedRowIndex - 1);
            applyKeyboardRowFocus(focusedRowIndex);
            return;
        }

        if (key === "Enter") {
            if (focusedRowIndex >= 0 && focusedRowIndex < visibleRowItems.length) {
                ev.preventDefault();
                var entry = visibleRowItems[focusedRowIndex];
                if (entry.isFavorite) {
                    commitFontSelection(entry.item);
                } else {
                    endLiveHoverSession(false);
                    starSpecificFont(entry.item.family, entry.item.postscript, entry.item.style);
                }
            }
        }
    });

    searchInput.addEventListener("input", function () {
        endLiveHoverSession(false);
        renderList();
    });

    searchClear.addEventListener("click", function () {
        endLiveHoverSession(false);
        searchInput.value = "";
        renderList();
    });

    var scriptFilterBtns = document.querySelectorAll(".script-filter-btn");
    for (var sIdx = 0; sIdx < scriptFilterBtns.length; sIdx++) {
        (function (btn) {
            btn.addEventListener("click", function () {
                endLiveHoverSession(false);
                activeScriptFilter = btn.getAttribute("data-script-filter") || "ALL";
                for (var j = 0; j < scriptFilterBtns.length; j++) {
                    scriptFilterBtns[j].classList.toggle("active", scriptFilterBtns[j] === btn);
                }
                renderList();
            });
        })(scriptFilterBtns[sIdx]);
    }

    // -----------------------------------------------------------------
    // 7. ACTIONS: STAR ACTIVE LAYER, STAR FROM SEARCH, UNSTAR, IMPORT, APPLY
    // -----------------------------------------------------------------
    function updateStateFromEngineData(data, statusMsg) {
        if (!data || !data.ok) return;
        selfWriteTimestamp = Date.now();
        favoritesList = data.detailed_favorites || [];
        renderList();
        if (statusMsg) setStatus(statusMsg, true);
    }

    function starActiveLayerFont() {
        evalJSX("FontSyncHost.getActiveLayerFont()", function (rawRes) {
            var res = null;
            try {
                res = JSON.parse(rawRes);
            } catch (e) {}

            if (!res || !res.ok || (!res.familyName && !res.postScriptName && !res.font)) {
                setStatus((res && res.error) ? res.error : "Select a Text Layer first", false);
                return;
            }

            var fam = res.familyName || res.font || res.postScriptName;
            var ps = res.postScriptName || fam;
            var st = res.styleName || "Regular";

            setStatus("Starring " + fam + "...", true);
            runEngine(["add", fam, ps, st], function (data) {
                if (!data || !data.ok) return;
                selectedFavoriteFamily = (data.added && data.added.family) ? data.added.family : fam;
                updateStateFromEngineData(data, "★ Starred " + selectedFavoriteFamily + " ✓");
                if (data.added) updatePreviewBox(data.added);
            });
        });
    }

    function starSpecificFont(familyName, postScriptName, styleName) {
        setStatus("Starring " + familyName + "...", true);
        var args = ["add", familyName];
        if (postScriptName) args.push(postScriptName);
        if (styleName) args.push(styleName);

        runEngine(args, function (data) {
            if (!data || !data.ok) return;
            selectedFavoriteFamily = familyName;
            searchInput.value = "";
            updateStateFromEngineData(data, "★ Starred " + familyName + " ✓");
            if (data.added) updatePreviewBox(data.added);
        });
    }

    function unstarFont(familyName) {
        setStatus("Removing " + familyName + "...", true);
        runEngine(["remove", familyName], function (data) {
            if (!data || !data.ok) return;
            if (selectedFavoriteFamily && selectedFavoriteFamily.toLowerCase() === familyName.toLowerCase()) {
                selectedFavoriteFamily = favoritesList.length > 0 ? favoritesList[0].family : null;
            }
            updateStateFromEngineData(data, "Removed " + familyName + " (" + data.count + " ★)");
        });
    }

    function importNativeStarsReadOnly() {
        setStatus("Importing native stars (read-only)...", true);
        runEngine(["import-native"], function (data) {
            if (!data || !data.ok) {
                setStatus("Import failed", false);
                return;
            }
            var addedCount = data.imported_count || 0;
            var msg = addedCount > 0
                ? ("Imported " + addedCount + " new font(s) (" + data.count + " ★)")
                : ("All " + data.count + " native stars already in list ✓");
            updateStateFromEngineData(data, msg);
        });
    }

    function applyFontToHost(postscriptName, familyName, facesList) {
        var psEsc = escJsxArg(postscriptName);
        var famEsc = escJsxArg(familyName);
        var altEsc = escJsxArg(buildAltPostScriptsArg(postscriptName, facesList));
        evalJSX('FontSyncHost.applyFontToSelection("' + psEsc + '", "' + famEsc + '", "' + altEsc + '")', function (rawRes) {
            var res = null;
            try {
                res = JSON.parse(rawRes);
            } catch (e) {}
            if (res && res.ok) {
                var cnt = res.count || 1;
                setStatus("Applied " + familyName + (cnt > 1 ? " (" + cnt + " layers)" : "") + " ✓", true);
            } else {
                setStatus((res && res.error) ? res.error : "Select a Text Layer to apply", false);
            }
        });
    }

    btnStarActive.addEventListener("click", function () {
        starActiveLayerFont();
    });

    btnImportNative.addEventListener("click", function () {
        importNativeStarsReadOnly();
    });

    // -----------------------------------------------------------------
    // 8. REAL-TIME CROSS-APP WATCHER (fs.watch on %APPDATA%\AdobeFontSync)
    // -----------------------------------------------------------------
    var watchDebounceTimer = null;
    var collectionsWatchDebounceTimer = null;

    function reloadFromDiskWatch() {
        if (Date.now() - selfWriteTimestamp < 400) return;
        var fastData = readMasterJsonFast();
        if (fastData && Array.isArray(fastData.detailed_favorites)) {
            favoritesList = fastData.detailed_favorites;
            renderList();
            setStatus("Live synced (" + favoritesList.length + " ★) ✓", true);
        } else {
            runEngine(["status"], function (data) {
                if (data && data.ok) {
                    updateStateFromEngineData(data, "Live synced (" + data.count + " ★) ✓");
                }
            });
        }
    }

    function reloadCollectionsFromDiskWatch() {
        collectionsList = readCollectionsJsonFast();
        renderCollectionBar();
        renderList();
    }

    function setupRealtimeWatcher() {
        if (!fs) return;
        try {
            if (!fs.existsSync(SYNC_DIR)) {
                fs.mkdirSync(SYNC_DIR, { recursive: true });
            }
            fs.watch(SYNC_DIR, function (eventType, filename) {
                if (!filename || filename.indexOf("master_favorites.json") !== -1) {
                    if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
                    watchDebounceTimer = setTimeout(reloadFromDiskWatch, 120);
                }
                if (!filename || filename.indexOf("collections.json") !== -1) {
                    if (collectionsWatchDebounceTimer) clearTimeout(collectionsWatchDebounceTimer);
                    collectionsWatchDebounceTimer = setTimeout(reloadCollectionsFromDiskWatch, 120);
                }
            });
        } catch (e) {
            // Fallback to fs.watchFile if directory watch fails
            if (fs.watchFile) {
                try {
                    fs.watchFile(MASTER_JSON, { interval: 1000 }, function () {
                        reloadFromDiskWatch();
                    });
                    fs.watchFile(COLLECTIONS_JSON, { interval: 1000 }, function () {
                        reloadCollectionsFromDiskWatch();
                    });
                } catch (e2) {}
            }
        }
    }

    // -----------------------------------------------------------------
    // 9. BACKGROUND FONT VAULT LAUNCHER & INITIALIZATION
    // -----------------------------------------------------------------
    function launchVaultInBackgroundIfConfigured() {
        if (!fs || !cp || !pathMod) return;
        try {
            var launcherFile = pathMod.join(SYNC_DIR, "vault_launcher.json");
            var exePath = "";
            var args = ["--background"];

            if (fs.existsSync(launcherFile)) {
                var info = JSON.parse(fs.readFileSync(launcherFile, "utf8"));
                if (info && info.enabled === false) return;
                if (info && info.exePath && fs.existsSync(info.exePath)) {
                    exePath = info.exePath;
                    if (info.appDir) args = [info.appDir, "--background"];
                    else if (Array.isArray(info.launchArgs) && info.launchArgs.length > 0) args = info.launchArgs;
                }
            }

            if (!exePath) {
                var localAppData = (process && process.env && process.env.LOCALAPPDATA)
                    ? process.env.LOCALAPPDATA
                    : (osMod ? pathMod.join(osMod.homedir(), "AppData", "Local") : "");
                if (localAppData) {
                    var installedExe = pathMod.join(localAppData, "Programs", "Arabic Font Vault", "Arabic Font Vault.exe");
                    if (fs.existsSync(installedExe)) exePath = installedExe;
                }
            }

            if (!exePath) return;
            var cleanEnv = {};
            if (process && process.env) {
                Object.keys(process.env).forEach(function (k) {
                    if (k !== "ELECTRON_RUN_AS_NODE") cleanEnv[k] = process.env[k];
                });
            }
            var child = cp.spawn(exePath, args, {
                detached: true,
                stdio: "ignore",
                windowsHide: true,
                env: cleanEnv,
            });
            if (child && typeof child.unref === "function") child.unref();
        } catch (e) {}
    }

    function initPanel() {
        launchVaultInBackgroundIfConfigured();
        // 1. Detect host app badge
        evalJSX("FontSyncHost.getHostInfo()", function (rawHost) {
            try {
                var h = JSON.parse(rawHost);
                if (h && h.ok && h.host) {
                    var map = { PHXS: "PS", ILST: "AI", AEFT: "AE" };
                    hostBadgeEl.textContent = map[h.host] || h.host;
                }
            } catch (e) {}
        });

        // 2. Fast-load collections.json & master_favorites.json if already on disk
        collectionsList = readCollectionsJsonFast();
        renderCollectionBar();

        var initialFast = readMasterJsonFast();
        if (initialFast && Array.isArray(initialFast.detailed_favorites)) {
            favoritesList = initialFast.detailed_favorites;
            renderList();
        }

        // 3. Verify via engine status & start real-time watcher
        runEngine(["status"], function (data) {
            if (data && data.ok) {
                updateStateFromEngineData(data, "Live Sync Ready (" + data.count + " ★)");
            }
            setupRealtimeWatcher();
        });

        // 4. Load full installed/Adobe fonts catalog in background for quick-search dropdown
        setTimeout(function () {
            runEngine(["all-fonts"], function (catData) {
                if (catData && catData.ok && Array.isArray(catData.fonts)) {
                    allFontsCatalog = catData.fonts;
                    if (searchInput.value.trim()) renderList();
                }
            });
        }, 250);
    }

    initPanel();
})();
