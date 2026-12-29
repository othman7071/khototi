/*
 * Favorite Fonts Sync v3.0 — Unified ExtendScript Host (Photoshop, Illustrator, After Effects)
 * Strictly safe: ONLY reads/applies fonts on selected Text Layers. NEVER modifies app preferences.
 */

var FontSyncHost = (function () {

    var _hoverSnapshot = null;
    var _psPendingOp = null;

    function escStr(s) {
        if (s === null || s === undefined) return "";
        return String(s)
            .replace(/\\/g, "\\\\")
            .replace(/"/g, '\\"')
            .replace(/\r/g, "\\r")
            .replace(/\n/g, "\\n")
            .replace(/\t/g, "\\t")
            .replace(/\x08/g, "\\b")
            .replace(/\x0c/g, "\\f")
            .replace(/[\x00-\x1f]/g, "");
    }

    function detectHostApp() {
        try {
            if (typeof app !== "undefined") {
                if (app.name === "Adobe Photoshop") return "PHXS";
                if (app.name === "Adobe Illustrator") return "ILST";
                if (app.project !== undefined) return "AEFT";
            }
        } catch (e) {}
        return "UNKNOWN";
    }

    function getHostInfo() {
        var host = detectHostApp();
        var ver = "";
        try {
            if (typeof app !== "undefined" && app.version) ver = String(app.version);
        } catch (e) {}
        return '{"ok":true,"host":"' + escStr(host) + '","version":"' + escStr(ver) + '"}';
    }

    // Helper for Illustrator: find first TextFont inside a selection item (handles GroupItems)
    function findIllustratorTextFont(item) {
        if (!item) return null;
        try {
            if (item.typename === "TextRange") {
                return item.characterAttributes.textFont;
            }
            if (item.typename === "TextFrame" && item.textRange) {
                return item.textRange.characterAttributes.textFont;
            }
            if (item.typename === "GroupItem" && item.pageItems) {
                for (var i = 0; i < item.pageItems.length; i++) {
                    var found = findIllustratorTextFont(item.pageItems[i]);
                    if (found) return found;
                }
            }
        } catch (e) {}
        return null;
    }

    // Helper for Illustrator: recursively apply targetFont to all TextFrames in item
    function applyIllustratorTextFontRecursive(item, targetFont) {
        var count = 0;
        if (!item) return 0;
        try {
            if (item.typename === "TextRange") {
                item.characterAttributes.textFont = targetFont;
                return 1;
            }
            if (item.typename === "TextFrame" && item.textRange) {
                item.textRange.characterAttributes.textFont = targetFont;
                return 1;
            }
            if (item.typename === "GroupItem" && item.pageItems) {
                for (var i = 0; i < item.pageItems.length; i++) {
                    count += applyIllustratorTextFontRecursive(item.pageItems[i], targetFont);
                }
            }
        } catch (e) {}
        return count;
    }

    // Helper for Photoshop: get all selected layer IDs without changing selection
    function getSelectedPhotoshopLayerIds(doc) {
        var ids = [];
        try {
            var ref = new ActionReference();
            ref.putProperty(charIDToTypeID("Prpr"), stringIDToTypeID("targetLayersIDs"));
            ref.putEnumerated(charIDToTypeID("Dcmn"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
            var desc = executeActionGet(ref);
            if (desc.hasKey(stringIDToTypeID("targetLayersIDs"))) {
                var list = desc.getList(stringIDToTypeID("targetLayersIDs"));
                for (var i = 0; i < list.count; i++) {
                    ids.push(list.getReference(i).getIdentifier());
                }
            }
        } catch (e) {}
        if (ids.length === 0 && doc && doc.activeLayer) {
            try {
                ids.push(doc.activeLayer.id);
            } catch (eId) {}
        }
        return ids;
    }

    function selectPhotoshopLayerById(layerId) {
        if (!layerId) return false;
        try {
            var selDesc = new ActionDescriptor();
            var selRef = new ActionReference();
            selRef.putIdentifier(charIDToTypeID("Lyr "), layerId);
            selDesc.putReference(charIDToTypeID("null"), selRef);
            selDesc.putBoolean(charIDToTypeID("MkVs"), false);
            executeAction(charIDToTypeID("slct"), selDesc, DialogModes.NO);
            return true;
        } catch (e) {
            return false;
        }
    }

    function reselectPhotoshopLayerIds(ids) {
        if (!ids || ids.length === 0) return;
        try {
            var firstDesc = new ActionDescriptor();
            var firstRef = new ActionReference();
            firstRef.putIdentifier(charIDToTypeID("Lyr "), ids[0]);
            firstDesc.putReference(charIDToTypeID("null"), firstRef);
            firstDesc.putBoolean(charIDToTypeID("MkVs"), false);
            executeAction(charIDToTypeID("slct"), firstDesc, DialogModes.NO);

            for (var i = 1; i < ids.length; i++) {
                var addDesc = new ActionDescriptor();
                var addRef = new ActionReference();
                addRef.putIdentifier(charIDToTypeID("Lyr "), ids[i]);
                addDesc.putReference(charIDToTypeID("null"), addRef);
                addDesc.putEnumerated(
                    stringIDToTypeID("selectionModifier"),
                    stringIDToTypeID("selectionModifierType"),
                    stringIDToTypeID("addToSelection")
                );
                addDesc.putBoolean(charIDToTypeID("MkVs"), false);
                executeAction(charIDToTypeID("slct"), addDesc, DialogModes.NO);
            }
        } catch (e) {}
    }

    // Helper for Photoshop: inspect layer kind & PostScript font without altering selection
    function readPhotoshopLayerInfoById(layerId) {
        var info = { isText: false, font: "" };
        try {
            var ref = new ActionReference();
            ref.putIdentifier(charIDToTypeID("Lyr "), layerId);
            var desc = executeActionGet(ref);
            if (desc.hasKey(stringIDToTypeID("textKey"))) {
                info.isText = true;
                var textDesc = desc.getObjectValue(stringIDToTypeID("textKey"));
                if (textDesc.hasKey(stringIDToTypeID("textStyleRange"))) {
                    var ranges = textDesc.getList(stringIDToTypeID("textStyleRange"));
                    if (ranges.count > 0) {
                        var style = ranges.getObjectValue(0).getObjectValue(stringIDToTypeID("textStyle"));
                        if (style.hasKey(stringIDToTypeID("fontPostScriptName"))) {
                            info.font = style.getString(stringIDToTypeID("fontPostScriptName"));
                        }
                    }
                }
            } else if (desc.hasKey(stringIDToTypeID("layerKind")) && desc.getInteger(stringIDToTypeID("layerKind")) === 3) {
                info.isText = true;
            }
        } catch (e) {}
        return info;
    }

    function _execPsPendingOp() {
        var op = _psPendingOp;
        if (!op || !op.doc || !op.items || !op.tryList) return;
        var doc = op.doc;
        var items = op.items;
        var tryList = op.tryList;
        var appliedCount = 0;
        var lastErr = "";

        for (var p = 0; p < items.length; p++) {
            var pItem = items[p];
            var lyr = null;
            var needSelect = (items.length > 1 && pItem.layerId);
            if (!needSelect && pItem.layerId) {
                try {
                    if (!doc.activeLayer || doc.activeLayer.id !== pItem.layerId) {
                        needSelect = true;
                    }
                } catch (eChk) {
                    needSelect = true;
                }
            }
            if (needSelect) {
                if (selectPhotoshopLayerById(pItem.layerId)) {
                    try { lyr = doc.activeLayer; } catch (eGetLyr) {}
                }
            } else {
                try { lyr = pItem.layer || doc.activeLayer; } catch (eCurLyr) {}
            }
            if (!lyr) {
                try { lyr = doc.activeLayer; } catch (eFallbackLyr) {}
            }
            if (lyr && lyr.kind === LayerKind.TEXT) {
                var applied = false;
                for (var t = 0; t < tryList.length; t++) {
                    try {
                        lyr.textItem.font = tryList[t];
                        applied = true;
                        break;
                    } catch (ePs) {
                        lastErr = ePs.message || String(ePs);
                    }
                }
                if (applied) appliedCount++;
            }
        }

        if (op.layerIds && op.layerIds.length > 1) {
            reselectPhotoshopLayerIds(op.layerIds);
        }

        op.appliedCount = appliedCount;
        op.lastErr = lastErr;
    }

    function runPhotoshopOpWithHistory(doc, historyLabel, items, layerIds, tryList) {
        var op = {
            doc: doc,
            items: items,
            layerIds: layerIds,
            tryList: tryList,
            appliedCount: 0,
            lastErr: ""
        };
        _psPendingOp = op;
        try {
            if (doc && typeof doc.suspendHistory === "function") {
                doc.suspendHistory(historyLabel, "FontSyncHost._execPsPendingOp()");
            } else {
                _execPsPendingOp();
            }
        } catch (eHist) {
            op.appliedCount = 0;
            op.lastErr = "";
            try {
                _execPsPendingOp();
            } catch (eDirect) {
                op.lastErr = eDirect.message || String(eDirect);
            }
        } finally {
            _psPendingOp = null;
        }
        return op;
    }

    function restorePhotoshopHistory(doc, historyState, docId) {
        if (!doc || !historyState) return false;
        try {
            if (docId) {
                var activeDocId = 0;
                try { activeDocId = doc.id; } catch (eId) {}
                if (activeDocId && activeDocId !== docId) return false;
            }
            if (doc.activeHistoryState !== historyState) {
                doc.activeHistoryState = historyState;
            }
            return true;
        } catch (e) {
            return false;
        }
    }

    function restorePhotoshopFontsFallback(doc, items, layerIds) {
        var restored = 0;
        if (!doc || !items || items.length === 0) return 0;
        for (var p = 0; p < items.length; p++) {
            var pItem = items[p];
            if (!pItem.font) continue;
            var lyr = null;
            if (items.length > 1 && pItem.layerId) {
                if (selectPhotoshopLayerById(pItem.layerId)) {
                    try { lyr = doc.activeLayer; } catch (eL) {}
                }
            } else {
                try { lyr = pItem.layer || doc.activeLayer; } catch (eL2) {}
            }
            if (lyr && lyr.kind === LayerKind.TEXT) {
                try {
                    lyr.textItem.font = pItem.font;
                    restored++;
                } catch (eRestorePs) {}
            }
        }
        if (layerIds && layerIds.length > 1) {
            reselectPhotoshopLayerIds(layerIds);
        }
        return restored;
    }

    function collectPhotoshopSelectedTextItems(doc) {
        var docId = 0;
        try { docId = doc.id; } catch (eDocId) {}
        var layerIds = getSelectedPhotoshopLayerIds(doc);
        var items = [];
        for (var i = 0; i < layerIds.length; i++) {
            var id = layerIds[i];
            var info = readPhotoshopLayerInfoById(id);
            if (info.isText) {
                items.push({
                    docId: docId,
                    layerId: id,
                    layer: null,
                    font: info.font || ""
                });
            }
        }
        // Fallback to activeLayer DOM inspection when ActionManager returned no text items
        if (items.length === 0 && layerIds.length <= 1 && doc && doc.activeLayer) {
            try {
                var lyr = doc.activeLayer;
                if (lyr.kind === LayerKind.TEXT) {
                    var lyrId = 0;
                    try { lyrId = lyr.id; } catch (eLyrId) {}
                    items.push({
                        docId: docId,
                        layerId: lyrId,
                        layer: lyr,
                        font: readPhotoshopLayerFontPs(lyr)
                    });
                }
            } catch (eDomFallback) {}
        } else if (items.length === 1 && !items[0].font && doc && doc.activeLayer) {
            try {
                if (doc.activeLayer.kind === LayerKind.TEXT) {
                    items[0].layer = doc.activeLayer;
                    items[0].font = readPhotoshopLayerFontPs(doc.activeLayer);
                }
            } catch (eEnrich) {}
        }
        return {
            docId: docId,
            layerIds: layerIds,
            items: items
        };
    }

    // Helper for Photoshop: get all selected layers via ActionManager targetLayersIDs
    function getSelectedPhotoshopLayers(doc) {
        var layers = [];
        var ids = getSelectedPhotoshopLayerIds(doc);
        if (ids.length > 1) {
            for (var j = 0; j < ids.length; j++) {
                if (selectPhotoshopLayerById(ids[j]) && doc.activeLayer) {
                    layers.push(doc.activeLayer);
                }
            }
            return layers;
        }
        if (doc && doc.activeLayer) {
            layers.push(doc.activeLayer);
        }
        return layers;
    }

    // -----------------------------------------------------------------
    // 1. READ ACTIVE TEXT LAYER FONT (postScriptName, familyName, styleName)
    // -----------------------------------------------------------------
    function getActiveLayerFont() {
        var host = detectHostApp();
        try {
            if (host === "PHXS") {
                if (!app.documents.length) return '{"ok":false,"error":"No active document in Photoshop"}';
                var doc = app.activeDocument;
                var psName = "";
                var familyName = "";
                var styleName = "Regular";

                // 1. Try ActionManager first for exact fontPostScriptName, fontName, fontStyleName
                try {
                    var ref = new ActionReference();
                    ref.putEnumerated(charIDToTypeID("Lyr "), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
                    var desc = executeActionGet(ref);
                    if (desc.hasKey(stringIDToTypeID("textKey"))) {
                        var textDesc = desc.getObjectValue(stringIDToTypeID("textKey"));
                        var ranges = textDesc.getList(stringIDToTypeID("textStyleRange"));
                        if (ranges.count > 0) {
                            var style = ranges.getObjectValue(0).getObjectValue(stringIDToTypeID("textStyle"));
                            if (style.hasKey(stringIDToTypeID("fontPostScriptName"))) {
                                psName = style.getString(stringIDToTypeID("fontPostScriptName"));
                            }
                            if (style.hasKey(stringIDToTypeID("fontName"))) {
                                familyName = style.getString(stringIDToTypeID("fontName"));
                            }
                            if (style.hasKey(stringIDToTypeID("fontStyleName"))) {
                                styleName = style.getString(stringIDToTypeID("fontStyleName"));
                            }
                        }
                    }
                } catch (eAM) {}

                // 2. Fallback to DOM activeLayer.textItem
                if (!psName) {
                    var lyr = doc.activeLayer;
                    if (lyr && lyr.kind === LayerKind.TEXT) {
                        psName = lyr.textItem.font;
                    }
                }

                if (!psName && !familyName) {
                    return '{"ok":false,"error":"Select a Text Layer first"}';
                }

                // 3. Enrich from app.fonts if familyName is missing
                if (!familyName && psName) {
                    try {
                        var fObj = app.fonts.getByName(psName);
                        if (fObj) {
                            familyName = fObj.family || psName;
                            styleName = fObj.style || styleName;
                        }
                    } catch (eFont) {}
                }
                if (!familyName) familyName = psName;
                if (!psName) psName = familyName;

                return '{"ok":true,"host":"PHXS","font":"' + escStr(familyName) +
                    '","familyName":"' + escStr(familyName) +
                    '","postScriptName":"' + escStr(psName) +
                    '","styleName":"' + escStr(styleName) + '"}';
            }

            if (host === "ILST") {
                if (!app.documents.length) return '{"ok":false,"error":"No active document in Illustrator"}';
                var sel = app.activeDocument.selection;
                if (!sel) return '{"ok":false,"error":"Select a Text object first"}';

                var tf = null;
                if (sel.typename === "TextRange") {
                    tf = sel.characterAttributes.textFont;
                } else if (sel.length) {
                    for (var i = 0; i < sel.length; i++) {
                        tf = findIllustratorTextFont(sel[i]);
                        if (tf) break;
                    }
                }
                if (!tf) {
                    return '{"ok":false,"error":"Select a Text Frame first"}';
                }
                var aiFam = tf.family || tf.name;
                var aiPs = tf.name || tf.family;
                var aiStyle = tf.style || "Regular";
                return '{"ok":true,"host":"ILST","font":"' + escStr(aiFam) +
                    '","familyName":"' + escStr(aiFam) +
                    '","postScriptName":"' + escStr(aiPs) +
                    '","styleName":"' + escStr(aiStyle) + '"}';
            }

            if (host === "AEFT") {
                var comp = app.project ? app.project.activeItem : null;
                if (!comp || !(comp instanceof CompItem)) {
                    return '{"ok":false,"error":"Open a Composition first"}';
                }
                var selLayers = comp.selectedLayers;
                for (var j = 0; j < selLayers.length; j++) {
                    var textProp = selLayers[j].property("ADBE Text Properties");
                    if (textProp) {
                        var docProp = textProp.property("ADBE Text Document");
                        if (docProp) {
                            var td = docProp.value;
                            var aePs = td.font || "";
                            var aeFam = td.fontFamily ? td.fontFamily : aePs;
                            var aeStyle = td.fontStyle ? td.fontStyle : "Regular";
                            return '{"ok":true,"host":"AEFT","font":"' + escStr(aeFam) +
                                '","familyName":"' + escStr(aeFam) +
                                '","postScriptName":"' + escStr(aePs) +
                                '","styleName":"' + escStr(aeStyle) + '"}';
                        }
                    }
                }
                return '{"ok":false,"error":"Select a Text Layer first"}';
            }
        } catch (err) {
            return '{"ok":false,"error":"' + escStr(err.message) + '"}';
        }
        return '{"ok":false,"error":"Unsupported host"}';
    }

    function normFontKey(str) {
        return String(str || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
    }

    function isPreferredStyleName(styleName) {
        return /^(regular|roman|normal|book|medium|55\s*roman|400)$/i.test(String(styleName || "").replace(/^\s+|\s+$/g, ""));
    }

    function buildPsCandidates(postScriptName, altPostScriptsCsv) {
        var out = [];
        var seen = {};
        function push(v) {
            var s = String(v || "").replace(/^\s+|\s+$/g, "");
            if (s && !seen[s]) {
                seen[s] = true;
                out.push(s);
            }
        }
        push(postScriptName);
        if (altPostScriptsCsv) {
            var parts = String(altPostScriptsCsv).split("|");
            for (var i = 0; i < parts.length; i++) push(parts[i]);
        }
        return out;
    }

    function resolveIllustratorFont(candidates, familyName) {
        var i, k, f;
        // 1. Exact PostScript name via getByName
        for (i = 0; i < candidates.length; i++) {
            try {
                f = app.textFonts.getByName(candidates[i]);
                if (f) return f;
            } catch (e1) {}
        }
        var normCands = {};
        for (i = 0; i < candidates.length; i++) normCands[normFontKey(candidates[i])] = true;
        var normFam = normFontKey(familyName);
        var famFallback = null;
        // 2. Scan app.textFonts: exact/normalized PS name first, then family match (prefer Regular/Medium)
        for (k = 0; k < app.textFonts.length; k++) {
            var tf = app.textFonts[k];
            if (!tf) continue;
            var tfName = tf.name || "";
            var tfFam = tf.family || "";
            if (normCands[normFontKey(tfName)]) return tf;
            if (familyName && (tfFam === familyName || tfName === familyName || (normFam && normFontKey(tfFam) === normFam))) {
                if (isPreferredStyleName(tf.style)) return tf;
                if (!famFallback) famFallback = tf;
            }
        }
        return famFallback;
    }

    function resolvePhotoshopFontName(candidates, familyName) {
        var i, k, f;
        // 1. Exact PostScript name via app.fonts.getByName
        for (i = 0; i < candidates.length; i++) {
            try {
                f = app.fonts.getByName(candidates[i]);
                if (f && f.postScriptName) return f.postScriptName;
            } catch (e1) {}
        }
        // 2. Normalized scan of app.fonts
        try {
            var normCands = {};
            for (i = 0; i < candidates.length; i++) normCands[normFontKey(candidates[i])] = true;
            var normFam = normFontKey(familyName);
            var famFallback = "";
            for (k = 0; k < app.fonts.length; k++) {
                var pf = app.fonts[k];
                if (!pf) continue;
                var ps = pf.postScriptName || "";
                var fm = pf.family || "";
                if (ps && normCands[normFontKey(ps)]) return ps;
                if (familyName && (fm === familyName || (normFam && normFontKey(fm) === normFam))) {
                    if (isPreferredStyleName(pf.style)) return ps;
                    if (!famFallback && ps) famFallback = ps;
                }
            }
            if (famFallback) return famFallback;
        } catch (e2) {}
        return candidates[0] || "";
    }

    // -----------------------------------------------------------------
    // 2. APPLY FAVORITE FONT TO ALL SELECTED TEXT LAYERS (PS / AI / AE)
    // -----------------------------------------------------------------
    function applyFontToSelection(postScriptName, familyName, altPostScriptsCsv) {
        var host = detectHostApp();
        var candidates = buildPsCandidates(postScriptName, altPostScriptsCsv);
        try {
            if (host === "PHXS") {
                if (!app.documents.length) return '{"ok":false,"error":"No active document"}';
                var doc = app.activeDocument;
                var psSelection = collectPhotoshopSelectedTextItems(doc);
                var resolvedPs = resolvePhotoshopFontName(candidates, familyName);
                var tryList = buildPsCandidates(resolvedPs, candidates.join("|"));
                var opResult = runPhotoshopOpWithHistory(doc, "Apply Font", psSelection.items, psSelection.layerIds, tryList);
                var psCount = opResult.appliedCount;
                var psErr = opResult.lastErr;

                if (psCount === 0) {
                    return '{"ok":false,"error":"' + escStr(psErr ? ("Font not available in Photoshop: " + (familyName || postScriptName)) : "Select at least one Text Layer") + '"}';
                }
                return '{"ok":true,"applied":"' + escStr(familyName || postScriptName) + '","count":' + psCount + '}';
            }

            if (host === "ILST") {
                if (!app.documents.length) return '{"ok":false,"error":"No active document"}';
                var targetFont = resolveIllustratorFont(candidates, familyName);
                if (!targetFont) {
                    return '{"ok":false,"error":"Font not available in Illustrator (' + escStr(familyName || postScriptName) + ')"}';
                }

                var sel = app.activeDocument.selection;
                var aiCount = 0;
                if (sel && sel.typename === "TextRange") {
                    sel.characterAttributes.textFont = targetFont;
                    aiCount = 1;
                } else if (sel && sel.length) {
                    for (var i = 0; i < sel.length; i++) {
                        aiCount += applyIllustratorTextFontRecursive(sel[i], targetFont);
                    }
                }
                if (aiCount === 0) {
                    return '{"ok":false,"error":"Select a Text object first"}';
                }
                app.redraw();
                return '{"ok":true,"applied":"' + escStr(familyName || postScriptName) + '","count":' + aiCount + '}';
            }

            if (host === "AEFT") {
                var comp = app.project ? app.project.activeItem : null;
                if (!comp || !(comp instanceof CompItem)) {
                    return '{"ok":false,"error":"Open a Composition first"}';
                }
                var selAeLayers = comp.selectedLayers;
                var aeCount = 0;
                var aeErr = "";
                app.beginUndoGroup("Apply Font");
                try {
                    for (var j = 0; j < selAeLayers.length; j++) {
                        var textProp = selAeLayers[j].property("ADBE Text Properties");
                        if (textProp) {
                            var docProp = textProp.property("ADBE Text Document");
                            if (docProp) {
                                var aeApplied = false;
                                for (var a = 0; a < candidates.length; a++) {
                                    try {
                                        var td = docProp.value;
                                        td.font = candidates[a];
                                        if (docProp.numKeys > 0) {
                                            docProp.setValueAtTime(comp.time, td);
                                        } else {
                                            docProp.setValue(td);
                                        }
                                        aeApplied = true;
                                        break;
                                    } catch (eAe) {
                                        aeErr = eAe.message || String(eAe);
                                    }
                                }
                                if (aeApplied) aeCount++;
                            }
                        }
                    }
                } finally {
                    app.endUndoGroup();
                }
                if (aeCount === 0) {
                    return '{"ok":false,"error":"' + escStr(aeErr ? ("Font not available in After Effects: " + (familyName || postScriptName)) : "Select a Text Layer first") + '"}';
                }
                return '{"ok":true,"applied":"' + escStr(familyName || postScriptName) + '","count":' + aeCount + '}';
            }
        } catch (err) {
            return '{"ok":false,"error":"' + escStr(err.message) + '"}';
        }
        return '{"ok":false,"error":"Unsupported host"}';
    }

    // Helper for Illustrator: collect snapshotted TextRange/TextFrame items in DFS order
    function collectIllustratorHoverItems(item, outList) {
        if (!item) return;
        try {
            if (item.typename === "TextRange") {
                var trFont = null;
                try { trFont = item.characterAttributes.textFont; } catch (eTrF) {}
                outList.push({
                    kind: "TextRange",
                    target: item,
                    fontObj: trFont || null,
                    font: trFont ? (trFont.name || "") : "",
                    family: trFont ? (trFont.family || "") : ""
                });
                return;
            }
            if (item.typename === "TextFrame" && item.textRange) {
                var tfFont = null;
                try { tfFont = item.textRange.characterAttributes.textFont; } catch (eTfF) {}
                var charFonts = null;
                if (!tfFont) {
                    try {
                        var chars = item.textRange.characters;
                        if (chars && chars.length > 0 && chars.length <= 500) {
                            charFonts = [];
                            for (var c = 0; c < chars.length; c++) {
                                var cf = null;
                                try { cf = chars[c].characterAttributes.textFont; } catch (eCf) {}
                                charFonts.push(cf || null);
                            }
                        }
                    } catch (eChars) {}
                }
                outList.push({
                    kind: "TextFrame",
                    target: item,
                    fontObj: tfFont || null,
                    font: tfFont ? (tfFont.name || "") : "",
                    family: tfFont ? (tfFont.family || "") : "",
                    charFonts: charFonts
                });
                return;
            }
            if (item.typename === "GroupItem" && item.pageItems) {
                for (var i = 0; i < item.pageItems.length; i++) {
                    collectIllustratorHoverItems(item.pageItems[i], outList);
                }
            }
        } catch (e) {}
    }

    // Helper for After Effects: apply font to a TextDocument property, tracking temporary keyframes
    function setAeTextFontOnProp(docProp, comp, fontName, aeItem) {
        var td = docProp.value;
        td.font = fontName;
        if (docProp.numKeys > 0) {
            docProp.setValueAtTime(comp.time, td);
            if (aeItem && !aeItem.hadKeyAtTime) {
                aeItem.touchedKeyAtTime = true;
                aeItem.previewTime = comp.time;
            }
        } else {
            docProp.setValue(td);
        }
    }

    function restoreAfterEffectsItems(comp, items) {
        var restored = 0;
        if (!comp || !(comp instanceof CompItem) || !items) return 0;
        for (var j = 0; j < items.length; j++) {
            var aeItem = items[j];
            var aeLyr = null;
            try { aeLyr = comp.layer(aeItem.layerIndex); } catch (eL) {}
            if (!aeLyr) continue;
            var textProp = aeLyr.property("ADBE Text Properties");
            if (!textProp) continue;
            var docProp = textProp.property("ADBE Text Document");
            if (!docProp) continue;
            try {
                if (aeItem.touchedKeyAtTime && !aeItem.hadKeyAtTime && docProp.numKeys > 0) {
                    var rmIdx = docProp.nearestKeyIndex(aeItem.previewTime);
                    if (rmIdx > 0 && Math.abs(docProp.keyTime(rmIdx) - aeItem.previewTime) < 0.0001) {
                        docProp.removeKey(rmIdx);
                        aeItem.touchedKeyAtTime = false;
                        restored++;
                        continue;
                    }
                }
                if (!aeItem.font) continue;
                var td = docProp.value;
                td.font = aeItem.font;
                if (docProp.numKeys > 0) {
                    docProp.setValueAtTime(aeItem.previewTime, td);
                } else {
                    docProp.setValue(td);
                }
                restored++;
            } catch (eRestoreAe) {}
        }
        return restored;
    }

    // Helper for Photoshop: read active text layer font PostScript name cleanly
    function readPhotoshopLayerFontPs(lyr) {
        var fontPs = "";
        try {
            if (lyr && lyr.kind === LayerKind.TEXT && lyr.textItem) {
                fontPs = lyr.textItem.font || "";
            }
        } catch (eDom) {}
        if (!fontPs) {
            try {
                var ref = new ActionReference();
                ref.putEnumerated(charIDToTypeID("Lyr "), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
                var desc = executeActionGet(ref);
                if (desc.hasKey(stringIDToTypeID("textKey"))) {
                    var textDesc = desc.getObjectValue(stringIDToTypeID("textKey"));
                    var ranges = textDesc.getList(stringIDToTypeID("textStyleRange"));
                    if (ranges.count > 0) {
                        var style = ranges.getObjectValue(0).getObjectValue(stringIDToTypeID("textStyle"));
                        if (style.hasKey(stringIDToTypeID("fontPostScriptName"))) {
                            fontPs = style.getString(stringIDToTypeID("fontPostScriptName"));
                        }
                    }
                }
            } catch (eAm) {}
        }
        return fontPs;
    }

    // -----------------------------------------------------------------
    // 3. SAFE LIVE CANVAS HOVER PREVIEW (PS / AI / AE)
    // -----------------------------------------------------------------
    function beginHoverPreview() {
        var host = detectHostApp();
        var items = [];
        var compRef = null;
        var docRef = null;
        var docId = 0;
        var historyState = null;
        var layerIds = [];

        try {
            if (host === "PHXS") {
                if (app.documents.length) {
                    var doc = app.activeDocument;
                    if (doc) {
                        docRef = doc;
                        try { historyState = doc.activeHistoryState; } catch (eHs) {}
                        var psSelection = collectPhotoshopSelectedTextItems(doc);
                        docId = psSelection.docId;
                        layerIds = psSelection.layerIds;
                        items = psSelection.items;
                    }
                }
            } else if (host === "ILST") {
                if (app.documents.length) {
                    docRef = app.activeDocument;
                    var sel = docRef.selection;
                    if (sel && (sel.typename === "TextRange" || sel.typename === "TextFrame")) {
                        collectIllustratorHoverItems(sel, items);
                    } else if (sel && sel.length) {
                        for (var i = 0; i < sel.length; i++) {
                            collectIllustratorHoverItems(sel[i], items);
                        }
                    }
                }
            } else if (host === "AEFT") {
                var comp = app.project ? app.project.activeItem : null;
                if (comp && (comp instanceof CompItem)) {
                    compRef = comp;
                    var selLayers = comp.selectedLayers;
                    for (var j = 0; j < selLayers.length; j++) {
                        var textProp = selLayers[j].property("ADBE Text Properties");
                        if (textProp) {
                            var docProp = textProp.property("ADBE Text Document");
                            if (docProp) {
                                var td = docProp.value;
                                var hasKeyAtTime = false;
                                if (docProp.numKeys > 0) {
                                    try {
                                        var nearestIdx = docProp.nearestKeyIndex(comp.time);
                                        if (nearestIdx > 0 && Math.abs(docProp.keyTime(nearestIdx) - comp.time) < 0.0001) {
                                            hasKeyAtTime = true;
                                        }
                                    } catch (eKey) {}
                                }
                                items.push({
                                    layerIndex: selLayers[j].index,
                                    font: td && td.font ? String(td.font) : "",
                                    hadKeyAtTime: hasKeyAtTime,
                                    previewTime: comp.time,
                                    touchedKeyAtTime: false
                                });
                            }
                        }
                    }
                }
            }
        } catch (err) {
            _hoverSnapshot = null;
            return '{"ok":false,"error":"' + escStr(err.message) + '"}';
        }

        _hoverSnapshot = {
            host: host,
            comp: compRef,
            doc: docRef,
            docId: docId,
            historyState: historyState,
            layerIds: layerIds,
            items: items,
            previewDirty: false,
            lastPreview: null
        };
        return '{"ok":true,"host":"' + escStr(host) + '","count":' + items.length + '}';
    }

    function previewFontOnSelection(postScriptName, familyName, altPostScriptsCsv) {
        if (!_hoverSnapshot || !_hoverSnapshot.items || _hoverSnapshot.items.length === 0) {
            beginHoverPreview();
        }
        if (!_hoverSnapshot || !_hoverSnapshot.items || _hoverSnapshot.items.length === 0) {
            return '{"ok":false,"error":"No selected text layer"}';
        }

        var host = _hoverSnapshot.host;
        var items = _hoverSnapshot.items;
        var candidates = buildPsCandidates(postScriptName, altPostScriptsCsv);
        var appliedCount = 0;

        try {
            if (host === "PHXS") {
                if (!app.documents.length) return '{"ok":false,"error":"No active document"}';
                var doc = app.activeDocument;
                var activeDocId = 0;
                try { activeDocId = doc.id; } catch (eId) {}
                if (_hoverSnapshot.docId && activeDocId && _hoverSnapshot.docId !== activeDocId) {
                    return '{"ok":false,"error":"Active document changed"}';
                }

                // Restore snapshot history state FIRST so hovering never stacks undo states
                restorePhotoshopHistory(doc, _hoverSnapshot.historyState, _hoverSnapshot.docId);

                var resolvedPs = resolvePhotoshopFontName(candidates, familyName);
                var tryList = buildPsCandidates(resolvedPs, candidates.join("|"));
                var opResult = runPhotoshopOpWithHistory(
                    doc,
                    "Khototi Live Preview",
                    items,
                    _hoverSnapshot.layerIds,
                    tryList
                );
                appliedCount = opResult.appliedCount;

                if (appliedCount === 0) {
                    return '{"ok":false,"error":"Font not available in Photoshop"}';
                }
                _hoverSnapshot.previewDirty = true;
                _hoverSnapshot.lastPreview = {
                    psName: postScriptName,
                    familyName: familyName,
                    tryList: tryList,
                    applied: true,
                    count: appliedCount
                };
                return '{"ok":true,"applied":"' + escStr(familyName || postScriptName) + '","count":' + appliedCount + '}';
            }

            if (host === "ILST") {
                if (!app.documents.length) return '{"ok":false,"error":"No active document"}';
                var targetFont = resolveIllustratorFont(candidates, familyName);
                if (!targetFont) {
                    return '{"ok":false,"error":"Font not available in Illustrator"}';
                }
                for (var i = 0; i < items.length; i++) {
                    var aiItem = items[i];
                    try {
                        if (aiItem.kind === "TextRange" && aiItem.target) {
                            aiItem.target.characterAttributes.textFont = targetFont;
                            appliedCount++;
                        } else if (aiItem.target && aiItem.target.textRange) {
                            aiItem.target.textRange.characterAttributes.textFont = targetFont;
                            appliedCount++;
                        }
                    } catch (eAi) {}
                }
                if (appliedCount > 0) {
                    _hoverSnapshot.previewDirty = true;
                    _hoverSnapshot.lastPreview = {
                        psName: postScriptName,
                        familyName: familyName,
                        targetFont: targetFont,
                        applied: true,
                        count: appliedCount
                    };
                    app.redraw();
                    return '{"ok":true,"applied":"' + escStr(familyName || postScriptName) + '","count":' + appliedCount + '}';
                }
                return '{"ok":false,"error":"Unable to preview font in Illustrator"}';
            }

            if (host === "AEFT") {
                var comp = _hoverSnapshot.comp || (app.project ? app.project.activeItem : null);
                if (!comp || !(comp instanceof CompItem)) {
                    return '{"ok":false,"error":"No active Composition"}';
                }
                // Apply temporarily without creating a stacked Undo Group per hover
                for (var j = 0; j < items.length; j++) {
                    var aeItem = items[j];
                    var aeLyr = null;
                    try { aeLyr = comp.layer(aeItem.layerIndex); } catch (eL) {}
                    if (!aeLyr) continue;
                    var textProp = aeLyr.property("ADBE Text Properties");
                    if (!textProp) continue;
                    var docProp = textProp.property("ADBE Text Document");
                    if (!docProp) continue;
                    for (var a = 0; a < candidates.length; a++) {
                        try {
                            setAeTextFontOnProp(docProp, comp, candidates[a], aeItem);
                            appliedCount++;
                            break;
                        } catch (eAe) {}
                    }
                }
                if (appliedCount === 0) {
                    return '{"ok":false,"error":"Font not available in After Effects"}';
                }
                _hoverSnapshot.previewDirty = true;
                _hoverSnapshot.lastPreview = {
                    psName: postScriptName,
                    familyName: familyName,
                    candidates: candidates,
                    applied: true,
                    count: appliedCount
                };
                return '{"ok":true,"applied":"' + escStr(familyName || postScriptName) + '","count":' + appliedCount + '}';
            }
        } catch (err) {
            return '{"ok":false,"error":"' + escStr(err.message) + '"}';
        }
        return '{"ok":false,"error":"Unsupported host"}';
    }

    function endHoverPreview(commit) {
        if (!_hoverSnapshot) {
            return '{"ok":true,"restored":0}';
        }

        var isCommit = (commit === true || commit === "true" || commit === 1);
        var snap = _hoverSnapshot;
        _hoverSnapshot = null;
        var items = snap.items || [];
        var restored = 0;

        try {
            if (snap.host === "PHXS") {
                if (app.documents.length) {
                    var doc = app.activeDocument;
                    var activeDocId = 0;
                    try { activeDocId = doc.id; } catch (eId) {}
                    var sameDoc = (!snap.docId || !activeDocId || snap.docId === activeDocId);

                    if (sameDoc) {
                        var historyRestored = restorePhotoshopHistory(doc, snap.historyState, snap.docId);
                        if (isCommit) {
                            if (snap.lastPreview && snap.lastPreview.applied && snap.lastPreview.tryList) {
                                var commitOp = runPhotoshopOpWithHistory(
                                    doc,
                                    "Apply Font",
                                    items,
                                    snap.layerIds,
                                    snap.lastPreview.tryList
                                );
                                return '{"ok":true,"committed":true,"applied":"' + escStr(snap.lastPreview.familyName || snap.lastPreview.psName) + '","count":' + commitOp.appliedCount + '}';
                            }
                            if (snap.layerIds && snap.layerIds.length > 1) {
                                reselectPhotoshopLayerIds(snap.layerIds);
                            }
                            return '{"ok":true,"committed":true,"count":0}';
                        }

                        if (!historyRestored && snap.previewDirty) {
                            restored = restorePhotoshopFontsFallback(doc, items, snap.layerIds);
                        } else {
                            restored = snap.previewDirty ? items.length : 0;
                            if (snap.layerIds && snap.layerIds.length > 1) {
                                reselectPhotoshopLayerIds(snap.layerIds);
                            }
                        }
                    }
                }
                return isCommit
                    ? '{"ok":true,"committed":true,"count":0}'
                    : '{"ok":true,"restored":' + restored + '}';
            }

            if (snap.host === "ILST") {
                if (isCommit) {
                    if (snap.lastPreview && snap.lastPreview.applied) {
                        return '{"ok":true,"committed":true,"applied":"' + escStr(snap.lastPreview.familyName || snap.lastPreview.psName) + '","count":' + (snap.lastPreview.count || 0) + '}';
                    }
                    return '{"ok":true,"committed":true,"count":0}';
                }
                if (app.documents.length && snap.previewDirty) {
                    for (var i = 0; i < items.length; i++) {
                        var aiItem = items[i];
                        if (!aiItem || !aiItem.target) continue;
                        try {
                            if (aiItem.kind === "TextFrame" && aiItem.charFonts && aiItem.target.textRange) {
                                var chars = aiItem.target.textRange.characters;
                                var len = Math.min(chars.length, aiItem.charFonts.length);
                                for (var c = 0; c < len; c++) {
                                    if (aiItem.charFonts[c]) {
                                        try { chars[c].characterAttributes.textFont = aiItem.charFonts[c]; } catch (eCharRestore) {}
                                    }
                                }
                                restored++;
                                continue;
                            }
                            var origFont = aiItem.fontObj || (aiItem.font ? resolveIllustratorFont([aiItem.font], aiItem.family || aiItem.font) : null);
                            if (!origFont) continue;
                            if (aiItem.kind === "TextRange") {
                                aiItem.target.characterAttributes.textFont = origFont;
                                restored++;
                            } else if (aiItem.target.textRange) {
                                aiItem.target.textRange.characterAttributes.textFont = origFont;
                                restored++;
                            }
                        } catch (eRestoreAi) {}
                    }
                    if (restored > 0) {
                        app.redraw();
                    }
                }
                return '{"ok":true,"restored":' + restored + '}';
            }

            if (snap.host === "AEFT") {
                var comp = snap.comp || (app.project ? app.project.activeItem : null);
                if (comp && (comp instanceof CompItem)) {
                    if (isCommit) {
                        if (snap.lastPreview && snap.lastPreview.applied && snap.lastPreview.candidates) {
                            var aeCount = 0;
                            // Restore original font BEFORE opening Undo Group so Ctrl+Z reverts to original font
                            restoreAfterEffectsItems(comp, items);
                            app.beginUndoGroup("Apply Font");
                            try {
                                for (var j = 0; j < items.length; j++) {
                                    var aeItem = items[j];
                                    var aeLyr = null;
                                    try { aeLyr = comp.layer(aeItem.layerIndex); } catch (eL) {}
                                    if (!aeLyr) continue;
                                    var textProp = aeLyr.property("ADBE Text Properties");
                                    if (!textProp) continue;
                                    var docProp = textProp.property("ADBE Text Document");
                                    if (!docProp) continue;
                                    for (var a = 0; a < snap.lastPreview.candidates.length; a++) {
                                        try {
                                            setAeTextFontOnProp(docProp, comp, snap.lastPreview.candidates[a], null);
                                            aeCount++;
                                            break;
                                        } catch (eAeCommit) {}
                                    }
                                }
                            } finally {
                                app.endUndoGroup();
                            }
                            return '{"ok":true,"committed":true,"applied":"' + escStr(snap.lastPreview.familyName || snap.lastPreview.psName) + '","count":' + aeCount + '}';
                        }
                        return '{"ok":true,"committed":true,"count":0}';
                    }

                    if (snap.previewDirty) {
                        restored = restoreAfterEffectsItems(comp, items);
                    }
                }
                return isCommit
                    ? '{"ok":true,"committed":true,"count":0}'
                    : '{"ok":true,"restored":' + restored + '}';
            }
        } catch (err) {
            return '{"ok":false,"error":"' + escStr(err.message) + '","restored":' + restored + '}';
        }

        return isCommit
            ? '{"ok":true,"committed":true,"count":0}'
            : '{"ok":true,"restored":' + restored + '}';
    }

    return {
        getHostInfo: getHostInfo,
        getActiveLayerFont: getActiveLayerFont,
        applyFontToSelection: applyFontToSelection,
        beginHoverPreview: beginHoverPreview,
        previewFontOnSelection: previewFontOnSelection,
        endHoverPreview: endHoverPreview,
        _execPsPendingOp: _execPsPendingOp
    };
})();
