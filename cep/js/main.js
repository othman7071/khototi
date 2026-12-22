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

    function resolveEngineScript() {
        var candidates = [];
        try {
            if (typeof __dirname === "string" && pathMod) {
                candidates.push(pathMod.resolve(__dirname, "..", "sync_engine.py"));
                candidates.push(pathMod.resolve(__dirname, "..", "..", "sync_engine.py"));
            }
            if (window.__adobe_cep__ && window.__adobe_cep__.getSystemPath && pathMod) {
                var extRoot = window.__adobe_cep__.getSystemPath("extension");
                if (extRoot) candidates.push(pathMod.join(extRoot, "sync_engine.py"));
            }
        } catch (e) {}
        for (var i = 0; i < candidates.length; i++) {
            try {
                if (fs && fs.existsSync && fs.existsSync(candidates[i])) return candidates[i];
            } catch (e2) {}
        }
        return candidates[0] || "";
    }
    var ENGINE_SCRIPT = resolveEngineScript();

    var APPDATA_DIR = (process && process.env && process.env.APPDATA)
        ? process.env.APPDATA
        : (osMod && pathMod ? pathMod.join(osMod.homedir(), "AppData", "Roaming") : "");

    var SYNC_DIR = pathMod ? pathMod.join(APPDATA_DIR, "AdobeFontSync") : (APPDATA_DIR + "\\AdobeFontSync");
    var MASTER_JSON = pathMod ? pathMod.join(SYNC_DIR, "master_favorites.json") : (SYNC_DIR + "\\master_favorites.json");

    // DOM Elements
    var statusEl = document.getElementById("status-text");
    var hostBadgeEl = document.getElementById("host-badge");
    var countEl = document.getElementById("count-badge");
    var listEl = document.getElementById("font-list");
    var btnStarActive = document.getElementById("btn-star-active");
    var btnImportNative = document.getElementById("btn-import-native");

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
    var registeredFontFaces = {};
    var canvasScriptCache = {};
    var currentPreviewFont = null;
    var selectedFavoriteFamily = null;
    var activeScriptFilter = "ALL"; // "ALL" | "AR_ANY" | "AR/EN" | "EN_ONLY"
    var isAutoSampleMode = true;
    var selfWriteTimestamp = 0;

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
            .replace(/"/g, '\\"');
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
    function runEngine(args, callback) {
        if (!cp) {
            setStatus("Node.js child_process unavailable", false);
            return;
        }
        cp.execFile(
            "python",
            [ENGINE_SCRIPT].concat(args),
            { encoding: "utf8", windowsHide: true, timeout: 15000, maxBuffer: 10 * 1024 * 1024 },
            function (err, stdout) {
                if (err) {
                    setStatus("Engine error", false);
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

    // -----------------------------------------------------------------
    // 6. RENDER FAVORITES LIST & QUICK-SEARCH DROPDOWN
    // -----------------------------------------------------------------
    function createFontRowElement(item, isFavorite) {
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
                unstarFont(item.family);
            });
            right.appendChild(removeBtn);

            row.addEventListener("click", function () {
                selectedFavoriteFamily = item.family;
                updatePreviewBox(item);
                applyFontToHost(item.postscript, item.family, item.faces);
                renderList();
            });
        } else {
            row.title = "Click to ★ Star " + item.family + " (" + item.postscript + ") into Favorites";
            row.addEventListener("click", function () {
                starSpecificFont(item.family, item.postscript, item.style);
            });
        }

        row.addEventListener("mouseenter", function () {
            updatePreviewBox(item);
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
        var query = (searchInput.value || "").trim().toLowerCase();
        searchClear.style.display = query ? "inline" : "none";

        var favFiltered = favoritesList.filter(function (item) {
            if (!matchesActiveScriptFilter(item)) return false;
            if (!query) return true;
            return (item.family && item.family.toLowerCase().indexOf(query) !== -1) ||
                   (item.postscript && item.postscript.toLowerCase().indexOf(query) !== -1) ||
                   (item.script && item.script.toLowerCase().indexOf(query) !== -1);
        });

        countEl.textContent = (activeScriptFilter === "ALL" && !query)
            ? (favoritesList.length + " active")
            : (favFiltered.length + "/" + favoritesList.length + " active");

        if (query || activeScriptFilter !== "ALL") {
            var favHeader = document.createElement("div");
            favHeader.className = "section-divider";
            favHeader.textContent = "Active Fonts (" + favFiltered.length + ")";
            listEl.appendChild(favHeader);
        }

        if (favFiltered.length === 0 && !query && activeScriptFilter === "ALL") {
            var empty = document.createElement("div");
            empty.className = "empty-msg";
            empty.textContent = "No active fonts yet. Activate fonts in Khototi Desktop or click + Layer.";
            listEl.appendChild(empty);
        } else if (favFiltered.length === 0 && !query) {
            var emptyFiltered = document.createElement("div");
            emptyFiltered.className = "empty-msg";
            emptyFiltered.textContent = "No favorite fonts match the selected script filter.";
            listEl.appendChild(emptyFiltered);
        } else {
            favFiltered.forEach(function (item) {
                listEl.appendChild(createFontRowElement(item, true));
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
                if (cItem.family.toLowerCase().indexOf(query) !== -1 ||
                    cItem.postscript.toLowerCase().indexOf(query) !== -1) {
                    if (!matchesActiveScriptFilter(cItem)) continue;
                    catalogMatches.push(cItem);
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
                catalogMatches.forEach(function (cItem) {
                    listEl.appendChild(createFontRowElement(cItem, false));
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
        if (selectedFavoriteFamily) {
            for (var i = 0; i < favoritesList.length; i++) {
                if (favoritesList[i].family.toLowerCase() === selectedFavoriteFamily.toLowerCase()) {
                    updatePreviewBox(favoritesList[i]);
                    break;
                }
            }
        }
    });

    searchInput.addEventListener("input", function () {
        renderList();
    });

    searchClear.addEventListener("click", function () {
        searchInput.value = "";
        renderList();
    });

    var scriptFilterBtns = document.querySelectorAll(".script-filter-btn");
    for (var sIdx = 0; sIdx < scriptFilterBtns.length; sIdx++) {
        (function (btn) {
            btn.addEventListener("click", function () {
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
        var altEsc = escJsxArg(alts.join("|"));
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
            });
        } catch (e) {
            // Fallback to fs.watchFile if directory watch fails
            if (fs.watchFile) {
                try {
                    fs.watchFile(MASTER_JSON, { interval: 1000 }, function () {
                        reloadFromDiskWatch();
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

        // 2. Fast-load master_favorites.json if already on disk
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
