/*
 * Favorite Fonts Sync v3.0 — Unified ExtendScript Host (Photoshop, Illustrator, After Effects)
 * Strictly safe: ONLY reads/applies fonts on selected Text Layers. NEVER modifies app preferences.
 */

var FontSyncHost = (function () {

    function escStr(s) {
        if (s === null || s === undefined) return "";
        return String(s)
            .replace(/\\/g, "\\\\")
            .replace(/"/g, '\\"')
            .replace(/\r/g, "\\r")
            .replace(/\n/g, "\\n");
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

    // Helper for Photoshop: get all selected layers via ActionManager targetLayersIDs
    function getSelectedPhotoshopLayers(doc) {
        var layers = [];
        try {
            var ref = new ActionReference();
            ref.putProperty(charIDToTypeID("Prpr"), stringIDToTypeID("targetLayersIDs"));
            ref.putEnumerated(charIDToTypeID("Dcmn"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
            var desc = executeActionGet(ref);
            if (desc.hasKey(stringIDToTypeID("targetLayersIDs"))) {
                var list = desc.getList(stringIDToTypeID("targetLayersIDs"));
                var ids = [];
                for (var i = 0; i < list.count; i++) {
                    ids.push(list.getReference(i).getIdentifier());
                }
                if (ids.length > 1) {
                    for (var j = 0; j < ids.length; j++) {
                        var selDesc = new ActionDescriptor();
                        var selRef = new ActionReference();
                        selRef.putIdentifier(charIDToTypeID("Lyr "), ids[j]);
                        selDesc.putReference(charIDToTypeID("null"), selRef);
                        selDesc.putBoolean(charIDToTypeID("MkVs"), false);
                        executeAction(charIDToTypeID("slct"), selDesc, DialogModes.NO);
                        if (doc.activeLayer) layers.push(doc.activeLayer);
                    }
                    return layers;
                }
            }
        } catch (e) {}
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
                var selLayers = getSelectedPhotoshopLayers(doc);
                var resolvedPs = resolvePhotoshopFontName(candidates, familyName);
                var psCount = 0;
                var psErr = "";

                for (var p = 0; p < selLayers.length; p++) {
                    var lyr = selLayers[p];
                    if (lyr && lyr.kind === LayerKind.TEXT) {
                        var applied = false;
                        var tryList = buildPsCandidates(resolvedPs, candidates.join("|"));
                        for (var t = 0; t < tryList.length; t++) {
                            try {
                                lyr.textItem.font = tryList[t];
                                applied = true;
                                break;
                            } catch (ePs) {
                                psErr = ePs.message || String(ePs);
                            }
                        }
                        if (applied) psCount++;
                    }
                }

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
                app.beginUndoGroup("Apply Favorite Font");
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

    return {
        getHostInfo: getHostInfo,
        getActiveLayerFont: getActiveLayerFont,
        applyFontToSelection: applyFontToSelection
    };
})();
