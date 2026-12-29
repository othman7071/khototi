(() => {
    "use strict";

    const CORE_OT_TAGS = [
        { tag: "liga", label: "Standard Ligatures" },
        { tag: "dlig", label: "Discretionary Ligatures" },
        { tag: "calt", label: "Contextual Alternates" },
        { tag: "smcp", label: "Small Caps" },
        { tag: "c2sc", label: "Caps to Small Caps" },
        { tag: "onum", label: "Oldstyle Figures" },
        { tag: "tnum", label: "Tabular Figures" },
        { tag: "lnum", label: "Lining Figures" },
        { tag: "pnum", label: "Proportional Figures" },
        { tag: "swsh", label: "Swash" },
        { tag: "salt", label: "Stylistic Alternates" },
        { tag: "zero", label: "Slashed Zero" },
        { tag: "frac", label: "Fractions" },
        { tag: "kern", label: "Kerning" },
    ];

    const REQUIRED_OT_TAGS = new Set([
        "ccmp", "locl", "rlig", "rclt", "rvrn",
        "init", "medi", "fina", "isol", "med2", "fin2", "fin3",
        "mark", "mkmk", "curs", "mset", "stch",
        "kern", "dist", "abvm", "blwm", "abvs", "blws", "pres", "psts", "half", "haln",
    ]);

    const CATCHALL_OT_TAGS = new Set(["aalt"]);

    const OT_LABEL_MAP = new Map(CORE_OT_TAGS.map((t) => [t.tag, t.label]));
    for (let i = 1; i <= 20; i++) {
        OT_LABEL_MAP.set(`ss${String(i).padStart(2, "0")}`, `Stylistic Set ${i}`);
    }
    for (let i = 1; i <= 99; i++) {
        OT_LABEL_MAP.set(`cv${String(i).padStart(2, "0")}`, `Character Variant ${i}`);
    }
    OT_LABEL_MAP.set("rlig", "Required Ligatures");
    OT_LABEL_MAP.set("clig", "Contextual Ligatures");
    OT_LABEL_MAP.set("hlig", "Historical Ligatures");
    OT_LABEL_MAP.set("cswh", "Contextual Swash");
    OT_LABEL_MAP.set("hist", "Historical Forms");
    OT_LABEL_MAP.set("ornm", "Ornaments");
    OT_LABEL_MAP.set("locl", "Localized Forms");
    OT_LABEL_MAP.set("pcap", "Petite Capitals");
    OT_LABEL_MAP.set("c2pc", "Caps to Petite Caps");
    OT_LABEL_MAP.set("titl", "Titling Alternates");
    OT_LABEL_MAP.set("cpsp", "Capital Spacing");
    OT_LABEL_MAP.set("unic", "Unicase");
    OT_LABEL_MAP.set("afrc", "Alternative Fractions");
    OT_LABEL_MAP.set("numr", "Numerators");
    OT_LABEL_MAP.set("dnom", "Denominators");
    OT_LABEL_MAP.set("init", "Initial Forms");
    OT_LABEL_MAP.set("medi", "Medial Forms");
    OT_LABEL_MAP.set("fina", "Final Forms");
    OT_LABEL_MAP.set("isol", "Isolated Forms");
    OT_LABEL_MAP.set("med2", "Medial Forms #2");
    OT_LABEL_MAP.set("fin2", "Terminal Forms #2");
    OT_LABEL_MAP.set("fin3", "Terminal Forms #3");
    OT_LABEL_MAP.set("mark", "Mark Positioning");
    OT_LABEL_MAP.set("mkmk", "Mark-to-Mark");
    OT_LABEL_MAP.set("curs", "Cursive Attachment");
    OT_LABEL_MAP.set("ccmp", "Glyph Composition");
    OT_LABEL_MAP.set("stch", "Stretching Glyph");
    OT_LABEL_MAP.set("mset", "Mark Sub Positioning");
    OT_LABEL_MAP.set("dist", "Distances");
    OT_LABEL_MAP.set("sups", "Superscript");
    OT_LABEL_MAP.set("subs", "Subscript");
    OT_LABEL_MAP.set("sinf", "Scientific Inferiors");
    OT_LABEL_MAP.set("ss", "Stylistic Sets");
    OT_LABEL_MAP.set("cv", "Character Variants");
    OT_LABEL_MAP.set("ordn", "Ordinals");
    OT_LABEL_MAP.set("case", "Case-Sensitive Forms");
    OT_LABEL_MAP.set("aalt", "Access All Alternates");
    OT_LABEL_MAP.set("rclt", "Required Contextual Alt.");

    const PROOF_TEXT_MAP = {
        frac: "1/2 3/4 7/8 5/16",
        afrc: "1/2 3/4 7/8",
        liga: "fi fl ffi ffl",
        dlig: "ct st Th sp fi",
        hlig: "st ct ſi",
        clig: "لا لله محمد",
        rlig: "لا لأ لإ لآ",
        onum: "1984 · 2026 · 0123456789",
        tnum: "1984 · 2026 · 1,111.11 / 8,888.88",
        lnum: "1984 · 2026 · 0123456789",
        pnum: "11:45 · 1984 · 2026",
        zero: "0O 1024 0123456789",
        smcp: "Editorial Typography 2026",
        c2sc: "KHOTOTI FONTS 2026",
        pcap: "Editorial Typography",
        c2pc: "EDITORIAL DESIGN",
        case: "(A-B) [C:D] «E»",
        titl: "HEADLINE TITLE",
        sups: "x2 m3 1st",
        subs: "H2O CO2",
        ordn: "1st 2nd 3rd No",
        swsh: "Quality Royal Kensington",
        salt: "a g Q R &",
        calt: "fi->fl · <-> · === · بسم الله",
        kern: "AVATAR WATER To Ty VA",
        locl: "۴ ۵ ۶ گ چ پ ژ",
        init: "بـ تـ سـ كـ مـ",
        medi: "ـبـ ـتـ ـسـ ـكـ ـمـ",
        fina: "ـب ـت ـس ـك ـم",
        isol: "ب ت س ك م",
        mark: "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ",
        mkmk: "شَدَّةٌ وَفَتْحَةٌ وَضَمَّةٌ وَكَسْرَةٌ",
        curs: "خطوط عربية متصلة متوازنة",
        ccmp: "آ أ إ ئ ؤ ة",
        stch: "كتــــابة خـطـوطـي",
        mset: "تَشْكِيلٌ عَرَبِيٌّ",
        aalt: "A a g Q R 0 1 ك ه",
    };

    const ARABIC_QA_PRESETS = [
        {
            id: "tashkeel",
            label: "Tashkeel",
            dir: "rtl",
            text: "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ — شَدَّةٌ وَفَتْحَةٌ وَضَمَّةٌ وَكَسْرَةٌ",
        },
        {
            id: "kashida",
            label: "Kashida",
            dir: "rtl",
            text: "خـطـوطـي — تـصـمـيـم عـربـي مـعـاصـر مـتـوازن",
        },
        {
            id: "bilingual",
            label: "Bilingual RTL/LTR",
            dir: "rtl",
            text: "خطوطي Khototi Studio 2026 — التصميم الطباعي الحديث",
        },
        {
            id: "numerals",
            label: "Arabic Numerals",
            dir: "rtl",
            text: "٠١٢٣٤٥٦٧٨٩ · 0123456789 · ٢٠٢٦/١٢/٢٨",
        },
        {
            id: "contextual",
            label: "Contextual Forms",
            dir: "rtl",
            text: "عـعـع · هـهـه · كـكـك · لا لأ لإ لآ · سـشـصـض",
        },
    ];

    let ctx = null;
    let mountToken = 0;
    let currentFam = null;
    let currentLabFontAlias = "";
    let currentIsLocal = false;
    let currentCanSlideVar = false;
    let axisValues = new Map();
    let axisDefs = [];
    // 3-state map: tag -> "on" | "off" (absent = "default")
    let featureStates = new Map();
    let showCatchAll = false;
    let showRequired = false;
    let showUntested = false;
    let splitDiffOpen = false;
    let diffTag = "liga";
    let diffText = "fi fl ffi ffl";

    let animRaf = 0;
    let animRunning = false;
    let animStartTs = 0;
    let animPlayBtn = null;
    let axisSliderEls = new Map();
    let axisValEls = new Map();
    let styleTagEl = null;
    let diffWrapEl = null;
    let diffBeforeEl = null;
    let diffAfterEl = null;
    let diffTagLabelEl = null;
    let diffInputEl = null;
    let diffToggleBtnEl = null;
    let arQaPreviewEl = null;
    let labSpecimenEl = null;
    let labSpecimenSize = 44;
    let activeFeatureItems = [];

    function injectStyles() {
        if (document.getElementById("kf-lab-v95-styles")) return;
        const style = document.createElement("style");
        style.id = "kf-lab-v95-styles";
        style.textContent = `
            .kf-lab-summary-banner {
                padding: 14px 20px;
                border-bottom: 1px solid var(--border);
                background: var(--bg);
                color: var(--ink-2);
                font-size: 13.5px;
                line-height: 1.55;
            }
            .kf-lab-summary-banner strong {
                font-weight: 600;
                color: var(--ink);
            }
            .kf-lab-specimen-wrap {
                padding: 18px 20px 20px;
                border-bottom: 1px solid var(--border);
                background: var(--bg);
            }
            .kf-lab-specimen-head {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                margin-bottom: 12px;
            }
            .kf-lab-specimen-ctrls {
                display: inline-flex;
                align-items: center;
                gap: 10px;
                font-size: 12px;
                color: var(--ink-muted);
            }
            .kf-lab-specimen-ctrls input[type="range"] {
                width: 110px;
                accent-color: var(--ink);
                cursor: pointer;
            }
            .kf-lab-specimen-stage {
                min-height: 82px;
                padding: 18px 20px;
                border-radius: 8px;
                border: 1px solid var(--border);
                background: var(--bg-subtle);
                color: var(--ink);
                font-size: 44px;
                line-height: 1.3;
                outline: none;
                word-break: break-word;
                transition: border-color 120ms ease, background 120ms ease;
            }
            .kf-lab-specimen-stage:focus {
                border-color: var(--ink);
                background: var(--bg);
            }
            .kf-lab-specimen-stage[dir="rtl"] {
                text-align: right;
            }
            .kf-lab-specimen-stage[dir="ltr"] {
                text-align: left;
            }
            .kf-lab-ot-groups {
                display: flex;
                flex-direction: column;
                gap: 14px;
            }
            .kf-lab-ot-subgroup-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                margin-bottom: 8px;
            }
            .kf-lab-ot-subgroup-lbl {
                font-size: 11.5px;
                font-weight: 600;
                letter-spacing: 0.04em;
                text-transform: uppercase;
                color: var(--ink-muted);
            }
            .kf-lab-ot-grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
                gap: 8px;
            }
            .kf-ot-pill3 {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                min-height: 42px;
                padding: 6px 10px;
                border-radius: 8px;
                border: 1px solid transparent;
                background: var(--bg-subtle);
                transition: border-color 120ms ease, background 120ms ease;
            }
            .kf-ot-pill3:hover {
                background: var(--bg-hover);
                border-color: var(--border);
            }
            .kf-ot-pill3.is-supported {
                border-color: var(--border);
            }
            .kf-ot-pill3.is-on {
                background: var(--bg);
                border-color: var(--ink);
            }
            .kf-ot-pill3.is-off {
                opacity: 0.78;
                border-style: dashed;
                border-color: var(--border-strong);
            }
            .kf-ot-pill3.is-untested {
                opacity: 0.62;
            }
            .kf-ot-pill3-main {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
                flex: 1;
                padding: 0;
                border: none;
                background: transparent;
                color: var(--ink);
                text-align: left;
                cursor: pointer;
            }
            .kf-ot-pill3-main:hover .kf-ot-pill3-lbl {
                text-decoration: underline;
            }
            .kf-ot-pill3-main code {
                font-size: 11px;
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                padding: 2px 7px;
                border-radius: 9999px;
                border: 1px solid var(--border);
                background: var(--bg);
                color: var(--ink-2);
                flex-shrink: 0;
            }
            .kf-ot-pill3-lbl {
                font-size: 12.5px;
                font-weight: 500;
                color: var(--ink);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .kf-ot-pill3-right {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                flex-shrink: 0;
            }
            .kf-ot-proof-btn {
                height: 28px;
                padding: 0 10px;
                border-radius: 9999px;
                border: 1px solid transparent;
                background: transparent;
                color: var(--ink-muted);
                font-size: 11.5px;
                font-weight: 500;
                cursor: pointer;
            }
            .kf-ot-proof-btn:hover {
                background: var(--bg);
                color: var(--ink);
                border-color: var(--border);
            }
            .kf-ot-tri {
                display: inline-flex;
                align-items: center;
                padding: 2px;
                border-radius: 9999px;
                border: 1px solid var(--border);
                background: var(--bg);
                gap: 2px;
            }
            .kf-ot-tri button {
                height: 26px;
                padding: 0 9px;
                border: none;
                border-radius: 9999px;
                background: transparent;
                color: var(--ink-muted);
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
                line-height: 1;
                transition: background 120ms ease, color 120ms ease;
            }
            .kf-ot-tri button:hover {
                color: var(--ink);
            }
            .kf-ot-tri button.active {
                background: var(--solid-bg);
                color: var(--solid-ink);
            }
            .kf-lab-diff-panel {
                margin-top: 12px;
                border: 1px solid var(--border-strong);
                border-radius: 8px;
                background: var(--bg-subtle);
                overflow: hidden;
            }
            .kf-lab-diff-panel.hidden {
                display: none !important;
            }
            .kf-lab-diff-bar {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 8px 12px;
                border-bottom: 1px solid var(--border);
            }
            .kf-lab-diff-bar input {
                flex: 1;
                min-width: 180px;
                height: 26px;
            }
            .kf-lab-diff-grid {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                background: var(--bg);
            }
            .kf-lab-diff-col {
                padding: 14px 16px;
                display: flex;
                flex-direction: column;
                gap: 6px;
                min-width: 0;
            }
            .kf-lab-diff-col + .kf-lab-diff-col {
                border-left: 1px solid var(--border);
            }
            .kf-lab-diff-lbl {
                font-size: 10.5px;
                font-weight: 600;
                letter-spacing: 0.05em;
                text-transform: uppercase;
                color: var(--ink-muted);
            }
            .kf-lab-diff-spec {
                font-size: 28px;
                line-height: 1.35;
                color: var(--ink);
                word-break: break-word;
                min-height: 40px;
            }
            .kf-lab-toggle-row {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                margin-top: 8px;
            }
            .kf-cov-grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
                gap: 10px 16px;
            }
            .kf-cov-item {
                display: flex;
                flex-direction: column;
                gap: 4px;
            }
            .kf-cov-head {
                display: flex;
                justify-content: space-between;
                align-items: center;
                font-size: 12px;
                color: var(--ink-2);
            }
            .kf-cov-head strong {
                font-size: 11px;
                font-weight: 600;
                font-variant-numeric: tabular-nums;
                color: var(--ink);
            }
            .kf-cov-track {
                height: 5px;
                border-radius: 9999px;
                background: var(--bg-hover);
                overflow: hidden;
            }
            .kf-cov-fill {
                height: 100%;
                border-radius: 9999px;
                background: var(--ink);
                transition: width 220ms ease;
            }
            .kf-cov-fill.is-none {
                width: 0%;
                opacity: 0.25;
            }
            .kf-lab-var-hint {
                font-size: 12px;
                color: var(--ink-muted);
                padding: 8px 10px;
                border-radius: 6px;
                border: 1px dashed var(--border-strong);
                background: var(--bg-subtle);
                margin-bottom: 10px;
            }
            .kf-ar-qa-preview {
                margin-top: 10px;
                padding: 14px 16px;
                border-radius: 8px;
                border: 1px solid var(--border);
                background: var(--bg);
                color: var(--ink);
                font-size: 28px;
                line-height: 1.55;
                min-height: 56px;
                outline: none;
                word-break: break-word;
            }
            .kf-ar-qa-preview:focus {
                border-color: var(--ink);
            }
            @media (max-width: 720px) {
                .kf-lab-diff-grid {
                    grid-template-columns: 1fr;
                }
                .kf-lab-diff-col + .kf-lab-diff-col {
                    border-left: none;
                    border-top: 1px solid var(--border);
                }
            }
        `;
        document.head.appendChild(style);
    }

    function hasRtlText(text) {
        return /[\u0590-\u05FF\u0600-\u06FF\u0750-\u07BF\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(String(text || ""));
    }

    function extractFeatureTag(f) {
        const raw = typeof f === "string" ? f : (f && typeof f === "object" ? f.tag : "");
        return String(raw || "").trim().toLowerCase();
    }

    function getProofTextForTag(tag, itemSample = "", isArabicFam = false) {
        if (PROOF_TEXT_MAP[tag]) return PROOF_TEXT_MAP[tag];
        if (/^ss\d\d$/.test(tag)) return isArabicFam ? "أبجد هوز · Aa Gg Qq Rr 0123" : "Aa Gg Qq Rr 0123456789";
        if (/^cv\d\d$/.test(tag)) return "Aa Bb Gg Qq Rr 0123";
        if (itemSample && String(itemSample).trim()) return String(itemSample).trim();
        return isArabicFam ? "خطوط عربية 2026 · أبجد هوز" : "Aa Bb Gg 0123456789";
    }

    function stopAnimation() {
        animRunning = false;
        if (animRaf) {
            cancelAnimationFrame(animRaf);
            animRaf = 0;
        }
        if (animPlayBtn) {
            animPlayBtn.textContent = "Play Axes";
            animPlayBtn.classList.remove("kf-btn-primary");
        }
    }

    function safeAliasId(raw) {
        return String(raw || "font").replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 48);
    }

    function registerLocalLabFont(fam, localFaces, isVariable) {
        if (!Array.isArray(localFaces) || localFaces.length === 0) return "";
        const pick =
            localFaces.find((f) => f && f.isVariable && f.fileUrl) ||
            localFaces.find((f) => f && /^(regular|normal|roman)$/i.test(String(f.style || "")) && f.fileUrl) ||
            localFaces.find((f) => f && f.fileUrl);
        if (!pick || !pick.fileUrl) return "";

        const alias = `kf_lab_${safeAliasId(fam.canonicalId || fam.id)}`;
        if (!styleTagEl) {
            styleTagEl = document.getElementById("kf-lab-fontfaces");
            if (!styleTagEl) {
                styleTagEl = document.createElement("style");
                styleTagEl.id = "kf-lab-fontfaces";
                document.head.appendChild(styleTagEl);
            }
        }
        const safeUrl = String(pick.fileUrl).replace(/"/g, '\\"');
        const rangeRules = (isVariable || pick.isVariable)
            ? "font-weight: 1 1000; font-stretch: 25% 200%;"
            : "";
        styleTagEl.textContent = `@font-face { font-family: "${alias}"; src: url("${safeUrl}"); ${rangeRules} font-display: swap; }`;
        return alias;
    }

    function getTesterPreview() {
        return ctx?.$ ? ctx.$("af-tester-preview") : document.getElementById("af-tester-preview");
    }

    function buildVariationString() {
        if (!axisDefs.length || !currentCanSlideVar) return "";
        const parts = [];
        for (const ax of axisDefs) {
            const v = axisValues.get(ax.tag);
            if (typeof v === "number" && Number.isFinite(v)) {
                const rounded = Math.round(v * 100) / 100;
                parts.push(`"${ax.tag}" ${rounded}`);
            }
        }
        return parts.join(", ");
    }

    function buildFeatureString(overrides = null) {
        const merged = new Map(featureStates);
        if (overrides) {
            for (const [k, v] of Object.entries(overrides)) {
                if (v === "default") merged.delete(k);
                else merged.set(k, v);
            }
        }
        if (!merged.size) return "";
        const parts = [];
        for (const [tag, st] of merged.entries()) {
            if (st === "on") parts.push(`"${tag}" 1`);
            else if (st === "off") parts.push(`"${tag}" 0`);
        }
        return parts.join(", ");
    }

    function applyToTesterPreview() {
        const preview = getTesterPreview();
        const ffs = buildFeatureString();
        const fvs = currentCanSlideVar ? buildVariationString() : "";

        if (preview) {
            // Respect Family Page's explicit weight-row selection so we never hijack fontFamily
            if (currentLabFontAlias && preview.dataset.kfUserWeight !== "1") {
                preview.style.fontFamily = `"${currentLabFontAlias}", sans-serif`;
            }

            // Never apply faux-bold fontWeight or fake variation settings on remote un-downloaded fonts
            if (currentCanSlideVar && preview.dataset.kfUserWeight !== "1") {
                preview.style.fontVariationSettings = fvs || "normal";
                if (axisValues.has("wght")) {
                    preview.style.fontWeight = String(Math.round(axisValues.get("wght")));
                } else {
                    preview.style.fontWeight = "";
                }
            } else if (!currentCanSlideVar && preview.dataset.kfUserWeight !== "1") {
                preview.style.fontVariationSettings = "";
                preview.style.fontWeight = "";
            }

            preview.style.fontFeatureSettings = ffs || "normal";
        }

        // Sync inline Lab live specimen right inside #sec-type-lab
        if (labSpecimenEl && labSpecimenEl.isConnected) {
            const activeFont = (preview && preview.style.fontFamily)
                ? preview.style.fontFamily
                : (currentLabFontAlias ? `"${currentLabFontAlias}", sans-serif` : "");
            if (activeFont) labSpecimenEl.style.fontFamily = activeFont;
            labSpecimenEl.style.fontSize = `${labSpecimenSize}px`;
            if (currentCanSlideVar) {
                labSpecimenEl.style.fontVariationSettings = fvs || "normal";
                labSpecimenEl.style.fontWeight = axisValues.has("wght")
                    ? String(Math.round(axisValues.get("wght")))
                    : "";
            } else {
                labSpecimenEl.style.fontVariationSettings = "";
                labSpecimenEl.style.fontWeight = "";
            }
            labSpecimenEl.style.fontFeatureSettings = ffs || "normal";
        }

        updateSplitDiffView();
        updateArQaPreview();
    }

    function updateArQaPreview() {
        if (!arQaPreviewEl || !arQaPreviewEl.isConnected) return;
        const preview = getTesterPreview();
        const activeFont = (preview && preview.style.fontFamily)
            ? preview.style.fontFamily
            : (currentLabFontAlias ? `"${currentLabFontAlias}", sans-serif` : "");
        if (activeFont) arQaPreviewEl.style.fontFamily = activeFont;
        const fvs = currentCanSlideVar ? buildVariationString() : "";
        arQaPreviewEl.style.fontVariationSettings = fvs || "normal";
        if (currentCanSlideVar && axisValues.has("wght")) {
            arQaPreviewEl.style.fontWeight = String(Math.round(axisValues.get("wght")));
        } else {
            arQaPreviewEl.style.fontWeight = "";
        }
        arQaPreviewEl.style.fontFeatureSettings = buildFeatureString() || "normal";
    }

    function updateSplitDiffView() {
        if (!diffWrapEl || diffWrapEl.classList.contains("hidden")) return;
        const text = diffText || "fi fl ffi ffl";
        const dir = hasRtlText(text) ? "rtl" : "ltr";
        const preview = getTesterPreview();
        const activeFont = (preview && preview.style.fontFamily)
            ? preview.style.fontFamily
            : (currentLabFontAlias ? `"${currentLabFontAlias}", sans-serif` : "");
        const fvs = currentCanSlideVar ? buildVariationString() : "";

        if (diffTagLabelEl) {
            diffTagLabelEl.textContent = `${diffTag} · ${OT_LABEL_MAP.get(diffTag) || diffTag.toUpperCase()}`;
        }
        if (diffBeforeEl) {
            diffBeforeEl.textContent = text;
            diffBeforeEl.dir = dir;
            diffBeforeEl.style.fontFamily = activeFont;
            diffBeforeEl.style.fontVariationSettings = fvs || "normal";
            if (currentCanSlideVar && axisValues.has("wght")) {
                diffBeforeEl.style.fontWeight = String(Math.round(axisValues.get("wght")));
            } else {
                diffBeforeEl.style.fontWeight = "";
            }
            diffBeforeEl.style.fontFeatureSettings = buildFeatureString({ [diffTag]: "off" });
        }
        if (diffAfterEl) {
            diffAfterEl.textContent = text;
            diffAfterEl.dir = dir;
            diffAfterEl.style.fontFamily = activeFont;
            diffAfterEl.style.fontVariationSettings = fvs || "normal";
            if (currentCanSlideVar && axisValues.has("wght")) {
                diffAfterEl.style.fontWeight = String(Math.round(axisValues.get("wght")));
            } else {
                diffAfterEl.style.fontWeight = "";
            }
            diffAfterEl.style.fontFeatureSettings = buildFeatureString({ [diffTag]: "on" });
        }
    }

    function copyTextToClipboard(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
        }
        return Promise.resolve(fallbackCopy(text));
    }

    function fallbackCopy(text) {
        try {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            ta.remove();
        } catch {}
    }

    function buildCssSnippet(fam) {
        const famName = fam?.family || "FontFamily";
        const fvs = buildVariationString();
        const ffs = buildFeatureString();
        const lines = [`font-family: "${famName}", sans-serif;`];
        if (fvs) lines.push(`font-variation-settings: ${fvs};`);
        if (ffs) lines.push(`font-feature-settings: ${ffs};`);
        return lines.join("\n");
    }

    function buildKeyframesSnippet(fam) {
        if (!axisDefs.length) return "";
        const safeName = safeAliasId(fam?.family || "Font").replace(/_/g, "");
        const fromParts = axisDefs.map((ax) => `"${ax.tag}" ${Math.round(ax.min * 100) / 100}`).join(", ");
        const toParts = axisDefs.map((ax) => `"${ax.tag}" ${Math.round(ax.max * 100) / 100}`).join(", ");
        return [
            `@keyframes kf-${safeName}-axes {`,
            `  0%, 100% { font-variation-settings: ${fromParts}; }`,
            `  50% { font-variation-settings: ${toParts}; }`,
            `}`,
            `.specimen-${safeName} {`,
            `  font-family: "${fam?.family || "FontFamily"}", sans-serif;`,
            `  animation: kf-${safeName}-axes 3.2s ease-in-out infinite;`,
            `}`,
        ].join("\n");
    }

    function normalizeAxes(lab, fam) {
        const rawAxes = Array.isArray(lab?.axes) ? lab.axes : [];
        const out = [];
        for (const ax of rawAxes) {
            if (!ax || !ax.tag) continue;
            const min = Number(ax.min ?? ax.minValue ?? 0);
            const max = Number(ax.max ?? ax.maxValue ?? 1000);
            if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) continue;
            const defRaw = Number(ax.default ?? ax.defaultValue ?? min);
            const def = Number.isFinite(defRaw) ? Math.max(min, Math.min(max, defRaw)) : min;
            const span = max - min;
            const step = span <= 2 ? 0.01 : span <= 25 ? 0.1 : 1;
            out.push({
                tag: String(ax.tag).slice(0, 4),
                name: String(ax.name || ax.tag),
                min,
                max,
                def,
                step,
            });
        }
        // Only synthesize a preview Weight axis when the font is NOT locally inspected as static
        const allowCatalogVarFallback = !lab?.isLocal && Boolean(fam?.isVariable);
        if (out.length === 0 && (lab?.isVariable || allowCatalogVarFallback)) {
            let wMin = Number(fam?.weightMin ?? 100);
            let wMax = Number(fam?.weightMax ?? 900);
            if (!Number.isFinite(wMin) || !Number.isFinite(wMax) || wMin >= wMax) {
                wMin = 100;
                wMax = 900;
            }
            out.push({
                tag: "wght",
                name: "Weight",
                min: wMin,
                max: wMax,
                def: Math.max(wMin, Math.min(wMax, 400)),
                step: 1,
            });
        }
        return out;
    }

    function setFeatureState(tag, nextState) {
        if (!tag) return;
        if (nextState === "default") featureStates.delete(tag);
        else featureStates.set(tag, nextState);
        applyToTesterPreview();
        syncAllFeatureControls();
    }

    function triggerProofPreview(item, isArabicFam) {
        if (!item || !item.tag) return;
        const proof = getProofTextForTag(item.tag, item.sample, isArabicFam);
        diffTag = item.tag;
        diffText = proof;
        if (diffInputEl) diffInputEl.value = proof;

        const preview = getTesterPreview();
        const proofDir = hasRtlText(proof) ? "rtl" : "ltr";
        if (preview) {
            preview.dir = proofDir;
            preview.textContent = proof;
        }
        if (labSpecimenEl && labSpecimenEl.isConnected) {
            labSpecimenEl.dir = proofDir;
            labSpecimenEl.textContent = proof;
        }
        // Enable feature in 3-state switchboard so user immediately sees its effect
        featureStates.set(item.tag, "on");
        // If the top specimen tester is scrolled out of view, automatically open Split Diff so user sees the proof immediately
        if (!splitDiffOpen && diffWrapEl) {
            const topRect = preview?.getBoundingClientRect?.();
            const topOffscreen = !topRect || topRect.bottom < 80 || topRect.top > window.innerHeight;
            if (topOffscreen) {
                splitDiffOpen = true;
                diffWrapEl.classList.remove("hidden");
                if (diffToggleBtnEl) {
                    diffToggleBtnEl.classList.add("kf-btn-primary");
                    diffToggleBtnEl.setAttribute("aria-pressed", "true");
                }
            }
        }
        applyToTesterPreview();
        syncAllFeatureControls();
    }

    function syncAllFeatureControls() {
        document.querySelectorAll(".kf-ot-pill3[data-ot-tag]").forEach((row) => {
            const tag = row.dataset.otTag;
            const st = featureStates.get(tag) || "default";
            row.classList.toggle("is-on", st === "on");
            row.classList.toggle("is-off", st === "off");
            row.querySelectorAll("[data-ot-state]").forEach((b) => {
                const active = b.dataset.otState === st;
                b.classList.toggle("active", active);
                b.setAttribute("aria-pressed", active ? "true" : "false");
            });
        });
        document.querySelectorAll(".kf-ot-chip[data-ot-tag]").forEach((btn) => {
            const tag = btn.dataset.otTag;
            const on = featureStates.get(tag) === "on";
            btn.classList.toggle("active", on);
            btn.setAttribute("aria-pressed", on ? "true" : "false");
        });
    }

    function startAnimation() {
        if (!axisDefs.length || !currentCanSlideVar) return;
        stopAnimation();
        animRunning = true;
        animStartTs = performance.now();
        if (animPlayBtn) {
            animPlayBtn.textContent = "Pause Axes";
            animPlayBtn.classList.add("kf-btn-primary");
        }

        const tick = (now) => {
            if (!animRunning) return;
            const pageFam = document.getElementById("page-family");
            if (pageFam && pageFam.classList.contains("hidden")) {
                stopAnimation();
                return;
            }
            const t = (now - animStartTs) / 1000;
            axisDefs.forEach((ax, idx) => {
                // Gently stagger phase for multi-axis motion
                const norm = 0.5 - 0.5 * Math.cos(t * (1.8 - idx * 0.22) + idx * 0.7);
                const val = ax.min + norm * (ax.max - ax.min);
                const snapped = ax.step < 1
                    ? Math.round(val / ax.step) * ax.step
                    : Math.round(val);
                axisValues.set(ax.tag, snapped);

                const slider = axisSliderEls.get(ax.tag);
                if (slider) slider.value = String(snapped);
                const valEl = axisValEls.get(ax.tag);
                if (valEl) valEl.textContent = ax.step < 1 ? snapped.toFixed(1) : String(Math.round(snapped));
            });

            applyToTesterPreview();
            animRaf = requestAnimationFrame(tick);
        };
        animRaf = requestAnimationFrame(tick);
    }

    function getOrCreateLabHost() {
        const secLab = document.getElementById("sec-type-lab");
        if (secLab) {
            let host = secLab.querySelector("#kf-lab-host");
            if (!host) {
                host = document.getElementById("kf-lab-host");
                if (host) {
                    secLab.appendChild(host);
                } else {
                    host = document.createElement("div");
                    host.id = "kf-lab-host";
                    secLab.appendChild(host);
                }
            }
            return host;
        }
        return document.getElementById("kf-lab-host");
    }

    function collectFeatureItems(lab, fam) {
        const metaByTag = new Map();
        const supportedSet = new Set();

        const ingest = (raw, markSupported) => {
            const tag = extractFeatureTag(raw);
            if (!tag) return;
            if (markSupported) supportedSet.add(tag);
            const prev = metaByTag.get(tag) || {};
            const rawLabel = (typeof raw === "object" && raw?.label) ? String(raw.label).trim() : "";
            const mappedLabel = OT_LABEL_MAP.get(tag) || "";
            const bestLabel = (rawLabel && rawLabel.toUpperCase() !== tag.toUpperCase())
                ? rawLabel
                : (mappedLabel || prev.label || rawLabel || tag.toUpperCase());
            metaByTag.set(tag, {
                tag,
                label: bestLabel,
                category: (typeof raw === "object" && raw?.category) || prev.category || "",
                sample: (typeof raw === "object" && raw?.sample) || prev.sample || "",
                supported: supportedSet.has(tag),
            });
        };

        if (Array.isArray(lab?.features)) {
            lab.features.forEach((f) => ingest(f, true));
        }
        if (Array.isArray(fam?.features)) {
            fam.features.forEach((f) => ingest(f, true));
        }

        // Order: core supported first, then other supported (ss01.., cv.., shaping), then untested core tags
        const ordered = [];
        const seen = new Set();
        const pushItem = (tag, fallbackLabel) => {
            if (!tag || seen.has(tag)) return;
            seen.add(tag);
            const info = metaByTag.get(tag);
            ordered.push({
                tag,
                label: info?.label || fallbackLabel || OT_LABEL_MAP.get(tag) || tag.toUpperCase(),
                category: info?.category || "",
                sample: info?.sample || "",
                supported: supportedSet.has(tag),
                isCatchAll: CATCHALL_OT_TAGS.has(tag),
                isRequired: REQUIRED_OT_TAGS.has(tag),
            });
        };

        for (const t of CORE_OT_TAGS) {
            if (supportedSet.has(t.tag)) pushItem(t.tag, t.label);
        }
        for (const tag of Array.from(supportedSet).sort()) {
            pushItem(tag);
        }
        for (const t of CORE_OT_TAGS) {
            pushItem(t.tag, t.label);
        }
        return ordered;
    }

    function extractArabicQaBadges(lab, fam) {
        const qa = lab?.arabicQa || {};
        const hasTashkeel = Boolean(qa.hasWorkingTashkeel ?? qa.hasTashkeel ?? qa.tashkeel ?? fam?.hasWorkingTashkeel);
        const hasKashida = Boolean(qa.hasKashida ?? qa.kashida ?? fam?.hasKashida);
        const hasArNum = Boolean(qa.hasArabicIndicDigits ?? qa.hasArabicNumerals ?? qa.arabicNumerals ?? fam?.hasArabicNumerals);
        const glyphCount = Number(qa.arabicGlyphCount ?? qa.glyphCount ?? 0);

        const badges = [
            { label: "Tashkeel", ok: hasTashkeel },
            { label: "Kashida", ok: hasKashida },
            { label: "Arabic Numerals", ok: hasArNum },
        ];
        if (Number.isFinite(glyphCount) && glyphCount > 0) {
            badges.push({ label: `${glyphCount} glyphs`, ok: true, isCount: true });
        }
        return badges;
    }

    function buildCoverageRows(lab, fam, isArabicFam) {
        const raw = lab?.coverage;
        const normalizeVal = (v) => {
            if (v == null) return null;
            if (typeof v === "boolean") return { pct: v ? 100 : 0, label: v ? "100%" : "—" };
            if (typeof v === "number") {
                const pct = v <= 1 && v > 0 ? Math.round(v * 100) : Math.max(0, Math.min(100, Math.round(v)));
                return { pct, label: pct > 0 ? `${pct}%` : "—" };
            }
            if (typeof v === "object") {
                const rawPct = typeof v.percent === "number" ? v.percent : (typeof v.pct === "number" ? v.pct : null);
                if (rawPct !== null && Number.isFinite(rawPct)) {
                    const pct = Math.max(0, Math.min(100, Math.round(rawPct)));
                    return { pct, label: pct > 0 ? `${pct}%` : "—" };
                }
                const supNum = typeof v.supported === "number" ? v.supported : (typeof v.count === "number" ? v.count : null);
                if (supNum !== null && typeof v.total === "number" && v.total > 0) {
                    const pct = Math.max(0, Math.min(100, Math.round((supNum / v.total) * 100)));
                    return { pct, label: pct > 0 ? `${pct}%` : "—" };
                }
                if (typeof v.supported === "boolean") {
                    return { pct: v.supported ? 100 : 0, label: v.supported ? "Supported" : "—" };
                }
            }
            return null;
        };

        // Direct array form returned by fontLabService.js: [{ id, label, percent, supported, total }]
        if (Array.isArray(raw) && raw.length > 0) {
            return raw
                .filter((item) => item && typeof item === "object")
                .map((item) => {
                    const norm = normalizeVal(item) || { pct: 0, label: "—" };
                    const lbl = String(item.label || item.id || "").trim() || "Script";
                    return { label: lbl, pct: norm.pct, valueText: norm.label };
                });
        }

        const qa = lab?.arabicQa || {};
        const langs = Array.isArray(fam?.languages) ? fam.languages.map((l) => String(l).toLowerCase()) : [];
        const hasLang = (kw) => langs.some((l) => l.includes(kw));

        const specs = [
            { key: "latin", altKeys: ["Latin"], label: "Latin", fallback: !fam?.script || fam.script === "EN" || fam.script === "AR/EN" || hasLang("latin") || hasLang("english") },
            { key: "latinExt", altKeys: ["latin-ext", "Latin Extended", "Latin-Ext"], label: "Latin-Ext", fallback: hasLang("latin ext") || hasLang("european") || hasLang("turkish") || hasLang("french") || hasLang("polish") },
            { key: "arabicCore", altKeys: ["arabic", "Arabic", "Arabic Core"], label: "Arabic", fallback: isArabicFam },
            { key: "persian", altKeys: ["Persian"], label: "Persian", fallback: Boolean(fam?.supportsPersian || qa.supportsPersian || hasLang("persian") || hasLang("farsi")) },
            { key: "urdu", altKeys: ["Urdu"], label: "Urdu", fallback: Boolean(fam?.supportsUrdu || qa.supportsUrdu || hasLang("urdu")) },
            { key: "kurdish", altKeys: ["Kurdish"], label: "Kurdish", fallback: Boolean(fam?.supportsKurdish || qa.supportsKurdish || hasLang("kurdish")) },
            { key: "tashkeel", altKeys: ["Tashkeel"], label: "Tashkeel", fallback: Boolean(qa.hasWorkingTashkeel ?? qa.hasTashkeel ?? fam?.hasWorkingTashkeel) },
            { key: "arabicNumerals", altKeys: ["arabicIndicDigits", "Arabic Numerals", "arnum"], label: "Arabic Numerals", fallback: Boolean(qa.hasArabicIndicDigits ?? qa.hasArabicNumerals ?? qa.arabicNumerals ?? fam?.hasArabicNumerals) },
        ];

        return specs.map((sp) => {
            let val = null;
            if (raw && typeof raw === "object") {
                if (sp.key in raw) val = normalizeVal(raw[sp.key]);
                if (!val) {
                    for (const ak of sp.altKeys) {
                        if (ak in raw) {
                            val = normalizeVal(raw[ak]);
                            if (val) break;
                        }
                    }
                }
            }
            if (!val) {
                val = { pct: sp.fallback ? 100 : 0, label: sp.fallback ? "Yes" : "—" };
            }
            return { label: sp.label, pct: val.pct, valueText: val.label };
        });
    }

    function buildNaturalSummary(fam, lab, supportedFeatures, instances, isArabicFam) {
        if (lab?.naturalSummary && String(lab.naturalSummary).trim()) {
            return String(lab.naturalSummary).trim();
        }
        const name = fam?.family || "This typeface";
        const isVar = axisDefs.length > 0;
        const bits = [];

        if (isVar) {
            const axList = axisDefs.map((a) => `${a.name} (${a.tag})`).join(", ");
            bits.push(`${name} is a variable font with ${axisDefs.length} ${axisDefs.length === 1 ? "axis" : "axes"} — ${axList}`);
            if (instances.length > 0) bits.push(`${instances.length} named instances`);
        } else {
            const count = Array.isArray(fam?.faces) && fam.faces.length ? fam.faces.length : (fam?.stylesCount || 1);
            bits.push(`${name} is a static font family with ${count} ${count === 1 ? "style" : "styles"}`);
        }

        const optCount = supportedFeatures.filter((f) => !f.isRequired && !f.isCatchAll).length;
        const reqCount = supportedFeatures.filter((f) => f.isRequired).length;
        if (supportedFeatures.length > 0) {
            const featSummary = `${supportedFeatures.length} OpenType ${supportedFeatures.length === 1 ? "feature" : "features"}` +
                (reqCount > 0 ? ` (${optCount} optional, ${reqCount} shaping/required)` : "");
            bits.push(featSummary);
        } else {
            bits.push(currentIsLocal ? "standard glyph mapping" : "download to inspect full GSUB/GPOS tables");
        }

        const qa = lab?.arabicQa || {};
        const glyphCount = Number(qa.arabicGlyphCount ?? qa.glyphCount ?? fam?.glyphCount ?? 0);
        const sentence = bits.length > 1
            ? `${bits.slice(0, -1).join(", ")}, and ${bits[bits.length - 1]}.`
            : `${bits[0]}.`;
        const extras = [];
        if (isArabicFam) {
            const arParts = [];
            if (qa.hasWorkingTashkeel ?? qa.hasTashkeel ?? fam?.hasWorkingTashkeel) arParts.push("tashkeel");
            if (qa.hasKashida ?? fam?.hasKashida) arParts.push("kashida");
            if (qa.hasArabicIndicDigits ?? qa.hasArabicNumerals ?? fam?.hasArabicNumerals) arParts.push("Arabic-Indic digits");
            extras.push(arParts.length ? `Arabic ready (${arParts.join(", ")}).` : "Includes Arabic script.");
        }
        if (Number.isFinite(glyphCount) && glyphCount > 0) {
            extras.push(`${glyphCount.toLocaleString()} glyphs.`);
        }
        return [sentence, ...extras].join(" ");
    }

    function suppressDuplicateOpenTypeStrip(hasFullLab) {
        const strip = document.getElementById("kf-ot-live-strip");
        if (strip) strip.classList.toggle("hidden", Boolean(hasFullLab));
        // Keep #af-tester-axes visible at the top next to the main tester so the quick Weight slider stays accessible
    }

    function buildFeaturePill3(item, isArabicFam) {
        const state = featureStates.get(item.tag) || "default";
        const card = document.createElement("div");
        card.className = "kf-ot-pill3"
            + (item.supported ? " is-supported" : " is-untested")
            + (state === "on" ? " is-on" : "")
            + (state === "off" ? " is-off" : "");
        card.dataset.otTag = item.tag;

        const mainBtn = document.createElement("button");
        mainBtn.type = "button";
        mainBtn.className = "kf-ot-pill3-main";
        mainBtn.title = `Preview ${item.label} (${item.tag}) with proof text`;
        const code = document.createElement("code");
        code.textContent = item.tag;
        const lbl = document.createElement("span");
        lbl.className = "kf-ot-pill3-lbl";
        lbl.textContent = item.label;
        mainBtn.appendChild(code);
        mainBtn.appendChild(lbl);
        mainBtn.addEventListener("click", () => triggerProofPreview(item, isArabicFam));

        const right = document.createElement("div");
        right.className = "kf-ot-pill3-right";

        const proofBtn = document.createElement("button");
        proofBtn.type = "button";
        proofBtn.className = "kf-ot-proof-btn";
        proofBtn.textContent = "Proof";
        proofBtn.title = `Test proof string: ${getProofTextForTag(item.tag, item.sample, isArabicFam)}`;
        proofBtn.addEventListener("click", () => triggerProofPreview(item, isArabicFam));

        const tri = document.createElement("div");
        tri.className = "kf-ot-tri";
        tri.setAttribute("role", "group");
        tri.setAttribute("aria-label", `${item.label} state`);
        [
            { val: "default", txt: "Def" },
            { val: "on", txt: "On" },
            { val: "off", txt: "Off" },
        ].forEach((opt) => {
            const b = document.createElement("button");
            b.type = "button";
            b.dataset.otState = opt.val;
            b.textContent = opt.txt;
            b.classList.toggle("active", state === opt.val);
            b.setAttribute("aria-pressed", state === opt.val ? "true" : "false");
            b.addEventListener("click", () => {
                setFeatureState(item.tag, opt.val);
                if (diffTag !== item.tag && splitDiffOpen) {
                    diffTag = item.tag;
                    diffText = getProofTextForTag(item.tag, item.sample, isArabicFam);
                    if (diffInputEl) diffInputEl.value = diffText;
                    updateSplitDiffView();
                }
            });
            tri.appendChild(b);
        });

        right.appendChild(proofBtn);
        right.appendChild(tri);
        card.appendChild(mainBtn);
        card.appendChild(right);
        return card;
    }

    function renderLabPanel(fam, lab) {
        injectStyles();
        const host = getOrCreateLabHost();
        if (!host) return;
        host.innerHTML = "";
        axisSliderEls.clear();
        axisValEls.clear();
        animPlayBtn = null;
        diffWrapEl = null;
        diffBeforeEl = null;
        diffAfterEl = null;
        diffTagLabelEl = null;
        diffInputEl = null;
        diffToggleBtnEl = null;
        arQaPreviewEl = null;
        labSpecimenEl = null;

        axisDefs = normalizeAxes(lab, fam);
        axisValues.clear();
        for (const ax of axisDefs) {
            axisValues.set(ax.tag, ax.def);
        }

        const isLocal = Boolean(lab?.isLocal);
        const localFaces = Array.isArray(lab?.localFaces) ? lab.localFaces : [];
        const hasLocalFaces = localFaces.length > 0;
        const hasLocalVarFace = localFaces.some((f) => f && f.isVariable);
        currentIsLocal = isLocal;
        currentCanSlideVar = Boolean(isLocal && hasLocalVarFace && axisDefs.length > 0);

        if (hasLocalFaces) {
            currentLabFontAlias = registerLocalLabFont(fam, localFaces, Boolean(lab?.isVariable || fam?.isVariable));
        } else {
            currentLabFontAlias = "";
        }

        const featureItems = collectFeatureItems(lab, fam);
        activeFeatureItems = featureItems;
        const supportedFeatures = featureItems.filter((f) => f.supported);
        const isArabicFam = Boolean(fam?.supports_arabic || fam?.script === "AR" || fam?.script === "AR/EN" || lab?.arabicQa?.hasArabic);
        const instances = Array.isArray(lab?.instances) ? lab.instances : [];

        // Pick a visually impactful default diff tag (prefer frac/smcp/liga/onum/zero/tnum/swsh/salt over subtle tags)
        const PREFERRED_DIFF_ORDER = ["frac", "smcp", "liga", "onum", "zero", "tnum", "swsh", "salt", "c2sc", "ordn", "sups", "subs", "dlig"];
        const supportedByTag = new Map(supportedFeatures.map((f) => [f.tag, f]));
        if (!supportedByTag.has(diffTag) || diffTag === "dlig") {
            let pick = null;
            for (const pTag of PREFERRED_DIFF_ORDER) {
                if (supportedByTag.has(pTag)) {
                    pick = supportedByTag.get(pTag);
                    break;
                }
            }
            if (!pick) {
                pick = supportedFeatures.find((f) => !f.isRequired && !f.isCatchAll) || supportedFeatures[0] || featureItems[0];
            }
            if (pick) {
                diffTag = pick.tag;
                diffText = getProofTextForTag(pick.tag, pick.sample, isArabicFam);
            }
        }

        const panel = document.createElement("div");
        panel.className = "kf-lab-panel";

        // Panel Header
        const header = document.createElement("div");
        header.className = "kf-lab-header";

        const titleRow = document.createElement("div");
        titleRow.className = "kf-lab-title-row";
        const title = document.createElement("span");
        title.className = "kf-lab-title";
        title.textContent = "Interactive Type Lab";
        titleRow.appendChild(title);

        const modeBadge = document.createElement("span");
        modeBadge.className = "kf-badge" + (isLocal ? " kf-badge-ok" : "");
        modeBadge.textContent = isLocal ? "Local OpenType Engine" : "Preview Mode";
        titleRow.appendChild(modeBadge);

        if (axisDefs.length > 0) {
            const varBadge = document.createElement("span");
            varBadge.className = "kf-badge";
            varBadge.textContent = `${axisDefs.length} ${axisDefs.length === 1 ? "Axis" : "Axes"}`;
            titleRow.appendChild(varBadge);
        }

        if (supportedFeatures.length > 0) {
            const featBadge = document.createElement("span");
            featBadge.className = "kf-badge";
            featBadge.textContent = `${supportedFeatures.length} OT`;
            titleRow.appendChild(featBadge);
        }

        const headActions = document.createElement("div");
        headActions.style.display = "flex";
        headActions.style.flexWrap = "wrap";
        headActions.style.gap = "6px";

        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "kf-btn kf-btn-ghost kf-btn-sm";
        resetBtn.textContent = "Reset Lab";
        resetBtn.addEventListener("click", () => {
            stopAnimation();
            featureStates.clear();
            const preview = getTesterPreview();
            if (preview) delete preview.dataset.kfUserWeight;
            for (const ax of axisDefs) {
                axisValues.set(ax.tag, ax.def);
                const sl = axisSliderEls.get(ax.tag);
                if (sl) sl.value = String(ax.def);
                const vl = axisValEls.get(ax.tag);
                if (vl) vl.textContent = ax.step < 1 ? ax.def.toFixed(1) : String(Math.round(ax.def));
            }
            applyToTesterPreview();
            syncAllFeatureControls();
        });

        const copyCssBtn = document.createElement("button");
        copyCssBtn.type = "button";
        copyCssBtn.className = "kf-btn kf-btn-sm";
        copyCssBtn.textContent = "Copy CSS";
        copyCssBtn.addEventListener("click", () => {
            copyTextToClipboard(buildCssSnippet(fam)).then(() => {
                ctx?.toast?.("Copied OpenType & Variable CSS");
            });
        });

        headActions.appendChild(resetBtn);
        headActions.appendChild(copyCssBtn);

        if (axisDefs.length > 0) {
            const copyKfBtn = document.createElement("button");
            copyKfBtn.type = "button";
            copyKfBtn.className = "kf-btn kf-btn-sm";
            copyKfBtn.textContent = "Copy @keyframes";
            copyKfBtn.disabled = !currentCanSlideVar;
            copyKfBtn.addEventListener("click", () => {
                const kf = buildKeyframesSnippet(fam);
                if (kf) {
                    copyTextToClipboard(kf).then(() => {
                        ctx?.toast?.("Copied variable @keyframes CSS");
                    });
                }
            });
            headActions.appendChild(copyKfBtn);
        }

        header.appendChild(titleRow);
        header.appendChild(headActions);
        panel.appendChild(header);

        // Wakamai Fondue-style Natural-Language Summary Banner
        const summaryBanner = document.createElement("div");
        summaryBanner.className = "kf-lab-summary-banner";
        summaryBanner.textContent = buildNaturalSummary(fam, lab, supportedFeatures, instances, isArabicFam);
        panel.appendChild(summaryBanner);

        // Inline Live Specimen (auto-RTL/LTR, synced with axes & OpenType controls right inside the Lab)
        const specWrap = document.createElement("div");
        specWrap.className = "kf-lab-specimen-wrap";

        const specHead = document.createElement("div");
        specHead.className = "kf-lab-specimen-head";
        const specTitle = document.createElement("span");
        specTitle.className = "kf-lab-sec-title";
        specTitle.textContent = "Live Specimen";

        const specCtrls = document.createElement("div");
        specCtrls.className = "kf-lab-specimen-ctrls";
        const szLbl = document.createElement("span");
        szLbl.className = "kf-num";
        szLbl.textContent = `${labSpecimenSize}px`;
        const szInput = document.createElement("input");
        szInput.type = "range";
        szInput.min = "22";
        szInput.max = "88";
        szInput.step = "1";
        szInput.value = String(labSpecimenSize);
        szInput.setAttribute("aria-label", "Lab specimen font size");
        szInput.addEventListener("input", () => {
            labSpecimenSize = Number(szInput.value) || 44;
            szLbl.textContent = `${labSpecimenSize}px`;
            if (labSpecimenEl) labSpecimenEl.style.fontSize = `${labSpecimenSize}px`;
        });

        const defaultLabText = isArabicFam
            ? "على غرار الكلمات والجمل، تتميز أشكال الأحرف بنبرة ولون وأسلوب."
            : "The quick brown fox jumps over the lazy dog 0123456789";

        const resetSpecBtn = document.createElement("button");
        resetSpecBtn.type = "button";
        resetSpecBtn.className = "kf-btn kf-btn-ghost kf-btn-sm";
        resetSpecBtn.textContent = "Reset text";
        resetSpecBtn.addEventListener("click", () => {
            if (!labSpecimenEl) return;
            labSpecimenEl.textContent = defaultLabText;
            labSpecimenEl.dir = hasRtlText(defaultLabText) ? "rtl" : "ltr";
        });

        specCtrls.appendChild(szLbl);
        specCtrls.appendChild(szInput);
        specCtrls.appendChild(resetSpecBtn);
        specHead.appendChild(specTitle);
        specHead.appendChild(specCtrls);

        labSpecimenEl = document.createElement("div");
        labSpecimenEl.id = "kf-lab-specimen";
        labSpecimenEl.className = "kf-lab-specimen-stage";
        labSpecimenEl.contentEditable = "true";
        labSpecimenEl.spellcheck = false;
        labSpecimenEl.setAttribute("aria-label", "Interactive Type Lab live specimen");
        labSpecimenEl.textContent = defaultLabText;
        labSpecimenEl.dir = hasRtlText(defaultLabText) ? "rtl" : "ltr";
        labSpecimenEl.addEventListener("input", () => {
            const txt = labSpecimenEl.textContent || "";
            labSpecimenEl.dir = hasRtlText(txt) ? "rtl" : "ltr";
        });

        specWrap.appendChild(specHead);
        specWrap.appendChild(labSpecimenEl);
        panel.appendChild(specWrap);

        const body = document.createElement("div");
        body.className = "kf-lab-body";

        // 1. Variable Axes Lab
        if (axisDefs.length > 0) {
            const sec = document.createElement("div");
            sec.className = "kf-lab-section";

            const shead = document.createElement("div");
            shead.className = "kf-lab-sec-head";

            const stitle = document.createElement("span");
            stitle.className = "kf-lab-sec-title";
            stitle.textContent = "Variable Axes";
            shead.appendChild(stitle);

            const sctrls = document.createElement("div");
            sctrls.style.display = "flex";
            sctrls.style.alignItems = "center";
            sctrls.style.gap = "8px";

            animPlayBtn = document.createElement("button");
            animPlayBtn.type = "button";
            animPlayBtn.className = "kf-btn kf-btn-sm";
            animPlayBtn.textContent = "Play Axes";
            animPlayBtn.disabled = !currentCanSlideVar;
            animPlayBtn.addEventListener("click", () => {
                if (animRunning) stopAnimation();
                else startAnimation();
            });
            sctrls.appendChild(animPlayBtn);
            shead.appendChild(sctrls);
            sec.appendChild(shead);

            if (!currentCanSlideVar) {
                const hint = document.createElement("div");
                hint.className = "kf-lab-var-hint";
                hint.textContent = isLocal
                    ? "Downloaded archive contains static weights only (no variable font file)."
                    : "Download font to unlock live variable axes";
                sec.appendChild(hint);
            }

            const axisList = document.createElement("div");
            axisList.className = "kf-axis-list";

            for (const ax of axisDefs) {
                const row = document.createElement("div");
                row.className = "kf-axis-row";

                const meta = document.createElement("div");
                meta.className = "kf-axis-meta";
                const left = document.createElement("span");
                left.style.display = "inline-flex";
                left.style.alignItems = "center";
                left.style.gap = "6px";
                const nm = document.createElement("span");
                nm.textContent = ax.name;
                const code = document.createElement("code");
                code.textContent = ax.tag;
                left.appendChild(nm);
                left.appendChild(code);

                const valSpan = document.createElement("span");
                valSpan.className = "kf-axis-val";
                valSpan.textContent = ax.step < 1 ? ax.def.toFixed(1) : String(Math.round(ax.def));
                axisValEls.set(ax.tag, valSpan);

                meta.appendChild(left);
                meta.appendChild(valSpan);

                const inp = document.createElement("input");
                inp.type = "range";
                inp.min = String(ax.min);
                inp.max = String(ax.max);
                inp.step = String(ax.step);
                inp.value = String(ax.def);
                inp.disabled = !currentCanSlideVar;
                axisSliderEls.set(ax.tag, inp);

                inp.addEventListener("input", () => {
                    if (!currentCanSlideVar) return;
                    if (animRunning) stopAnimation();
                    const preview = getTesterPreview();
                    if (preview) delete preview.dataset.kfUserWeight;
                    const v = Number(inp.value);
                    axisValues.set(ax.tag, v);
                    valSpan.textContent = ax.step < 1 ? v.toFixed(1) : String(Math.round(v));
                    applyToTesterPreview();
                });

                row.appendChild(meta);
                row.appendChild(inp);
                axisList.appendChild(row);
            }
            sec.appendChild(axisList);

            // Named instances clickable chips
            if (instances.length > 0) {
                const instWrap = document.createElement("div");
                instWrap.className = "kf-instance-pills";
                instances.slice(0, 20).forEach((inst) => {
                    if (!inst || !inst.name) return;
                    const pill = document.createElement("button");
                    pill.type = "button";
                    pill.className = "kf-chip";
                    pill.textContent = inst.name;
                    pill.disabled = !currentCanSlideVar;
                    pill.addEventListener("click", () => {
                        if (!currentCanSlideVar) return;
                        stopAnimation();
                        const preview = getTesterPreview();
                        if (preview) delete preview.dataset.kfUserWeight;
                        const coords = inst.coordinates || {};
                        for (const ax of axisDefs) {
                            if (typeof coords[ax.tag] === "number") {
                                const clamped = Math.max(ax.min, Math.min(ax.max, coords[ax.tag]));
                                axisValues.set(ax.tag, clamped);
                                const sl = axisSliderEls.get(ax.tag);
                                if (sl) sl.value = String(clamped);
                                const vl = axisValEls.get(ax.tag);
                                if (vl) vl.textContent = ax.step < 1 ? clamped.toFixed(1) : String(Math.round(clamped));
                            }
                        }
                        instWrap.querySelectorAll(".kf-chip").forEach((c) => c.classList.toggle("active", c === pill));
                        applyToTesterPreview();
                    });
                    instWrap.appendChild(pill);
                });
                sec.appendChild(instWrap);
            }

            body.appendChild(sec);
        }

        // 2. OpenType Feature Switchboard (3-state pills, Required vs Optional, aalt collapsed, Split Diff)
        const otSec = document.createElement("div");
        otSec.className = "kf-lab-section";

        const otHead = document.createElement("div");
        otHead.className = "kf-lab-sec-head";
        const otTitle = document.createElement("span");
        otTitle.className = "kf-lab-sec-title";
        otTitle.textContent = "OpenType Features";

        const otActions = document.createElement("div");
        otActions.style.display = "inline-flex";
        otActions.style.alignItems = "center";
        otActions.style.gap = "8px";
        otActions.style.flexWrap = "wrap";

        const otHint = document.createElement("span");
        otHint.className = "kf-modal-sub";
        otHint.textContent = "Def / On / Off · click feature name for proof";

        const diffBtn = document.createElement("button");
        diffToggleBtnEl = diffBtn;
        diffBtn.type = "button";
        diffBtn.className = "kf-btn kf-btn-sm" + (splitDiffOpen ? " kf-btn-primary" : "");
        diffBtn.textContent = "Split Diff";
        diffBtn.addEventListener("click", () => {
            splitDiffOpen = !splitDiffOpen;
            diffBtn.classList.toggle("kf-btn-primary", splitDiffOpen);
            if (diffWrapEl) {
                diffWrapEl.classList.toggle("hidden", !splitDiffOpen);
                updateSplitDiffView();
            }
        });

        otActions.appendChild(otHint);
        otActions.appendChild(diffBtn);
        otHead.appendChild(otTitle);
        otHead.appendChild(otActions);
        otSec.appendChild(otHead);

        const optionalSup = supportedFeatures.filter((f) => !f.isRequired && !f.isCatchAll);
        const requiredSup = supportedFeatures.filter((f) => f.isRequired);
        const catchAllSup = supportedFeatures.filter((f) => f.isCatchAll);
        const untestedCore = featureItems.filter((f) => !f.supported && !f.isCatchAll && !f.isRequired);

        const groupsWrap = document.createElement("div");
        groupsWrap.className = "kf-lab-ot-groups";

        // Optional features grid
        const optToShow = optionalSup.length > 0
            ? optionalSup
            : (supportedFeatures.length === 0 ? untestedCore.slice(0, 12) : []);

        if (optToShow.length > 0) {
            const sub = document.createElement("div");
            const subHead = document.createElement("div");
            subHead.className = "kf-lab-ot-subgroup-head";
            const subLbl = document.createElement("span");
            subLbl.className = "kf-lab-ot-subgroup-lbl";
            subLbl.textContent = optionalSup.length > 0
                ? `Optional Features (${optionalSup.length})`
                : "Common OpenType Tags (unverified — download to inspect)";
            subHead.appendChild(subLbl);
            sub.appendChild(subHead);

            const grid = document.createElement("div");
            grid.className = "kf-lab-ot-grid";
            optToShow.forEach((item) => grid.appendChild(buildFeaturePill3(item, isArabicFam)));
            sub.appendChild(grid);
            groupsWrap.appendChild(sub);
        }

        // Collapsible groups container
        const reqBox = document.createElement("div");
        reqBox.className = showRequired ? "" : "hidden";
        if (requiredSup.length > 0) {
            const subHead = document.createElement("div");
            subHead.className = "kf-lab-ot-subgroup-head";
            const subLbl = document.createElement("span");
            subLbl.className = "kf-lab-ot-subgroup-lbl";
            subLbl.textContent = `Required & Shaping Features (${requiredSup.length})`;
            subHead.appendChild(subLbl);
            reqBox.appendChild(subHead);
            const grid = document.createElement("div");
            grid.className = "kf-lab-ot-grid";
            requiredSup.forEach((item) => grid.appendChild(buildFeaturePill3(item, isArabicFam)));
            reqBox.appendChild(grid);
            groupsWrap.appendChild(reqBox);
        }

        const catchBox = document.createElement("div");
        catchBox.className = showCatchAll ? "" : "hidden";
        if (catchAllSup.length > 0) {
            const subHead = document.createElement("div");
            subHead.className = "kf-lab-ot-subgroup-head";
            const subLbl = document.createElement("span");
            subLbl.className = "kf-lab-ot-subgroup-lbl";
            subLbl.textContent = "Catch-all Feature (aalt)";
            subHead.appendChild(subLbl);
            catchBox.appendChild(subHead);
            const grid = document.createElement("div");
            grid.className = "kf-lab-ot-grid";
            catchAllSup.forEach((item) => grid.appendChild(buildFeaturePill3(item, isArabicFam)));
            catchBox.appendChild(grid);
            groupsWrap.appendChild(catchBox);
        }

        const untBox = document.createElement("div");
        untBox.className = showUntested ? "" : "hidden";
        if (supportedFeatures.length > 0 && untestedCore.length > 0) {
            const subHead = document.createElement("div");
            subHead.className = "kf-lab-ot-subgroup-head";
            const subLbl = document.createElement("span");
            subLbl.className = "kf-lab-ot-subgroup-lbl";
            subLbl.textContent = `Not Detected in Primary Face (${untestedCore.length})`;
            subHead.appendChild(subLbl);
            untBox.appendChild(subHead);
            const grid = document.createElement("div");
            grid.className = "kf-lab-ot-grid";
            untestedCore.forEach((item) => grid.appendChild(buildFeaturePill3(item, isArabicFam)));
            untBox.appendChild(grid);
            groupsWrap.appendChild(untBox);
        }

        otSec.appendChild(groupsWrap);

        // Collapse toggles row
        const toggleRow = document.createElement("div");
        toggleRow.className = "kf-lab-toggle-row";
        if (requiredSup.length > 0) {
            const rb = document.createElement("button");
            rb.type = "button";
            rb.className = "kf-btn kf-btn-sm kf-btn-subtle";
            rb.textContent = showRequired
                ? `Hide required & shaping (${requiredSup.length})`
                : `Show required & shaping (${requiredSup.length})`;
            rb.addEventListener("click", () => {
                showRequired = !showRequired;
                reqBox.classList.toggle("hidden", !showRequired);
                rb.textContent = showRequired
                    ? `Hide required & shaping (${requiredSup.length})`
                    : `Show required & shaping (${requiredSup.length})`;
            });
            toggleRow.appendChild(rb);
        }
        if (catchAllSup.length > 0) {
            const ab = document.createElement("button");
            ab.type = "button";
            ab.className = "kf-btn kf-btn-sm kf-btn-subtle";
            ab.textContent = showCatchAll ? "Hide catch-all (aalt)" : "Show catch-all (aalt)";
            ab.addEventListener("click", () => {
                showCatchAll = !showCatchAll;
                catchBox.classList.toggle("hidden", !showCatchAll);
                ab.textContent = showCatchAll ? "Hide catch-all (aalt)" : "Show catch-all (aalt)";
            });
            toggleRow.appendChild(ab);
        }
        if (supportedFeatures.length > 0 && untestedCore.length > 0) {
            const ub = document.createElement("button");
            ub.type = "button";
            ub.className = "kf-btn kf-btn-sm kf-btn-subtle";
            ub.textContent = showUntested
                ? `Hide other tags (${untestedCore.length})`
                : `Show other core tags (${untestedCore.length})`;
            ub.addEventListener("click", () => {
                showUntested = !showUntested;
                untBox.classList.toggle("hidden", !showUntested);
                ub.textContent = showUntested
                    ? `Hide other tags (${untestedCore.length})`
                    : `Show other core tags (${untestedCore.length})`;
            });
            toggleRow.appendChild(ub);
        }
        if (toggleRow.children.length > 0) otSec.appendChild(toggleRow);

        // Split Before / After Diff Panel
        diffWrapEl = document.createElement("div");
        diffWrapEl.className = "kf-lab-diff-panel" + (splitDiffOpen ? "" : " hidden");

        const diffBar = document.createElement("div");
        diffBar.className = "kf-lab-diff-bar";
        diffTagLabelEl = document.createElement("span");
        diffTagLabelEl.className = "kf-badge kf-badge-strong";
        diffTagLabelEl.textContent = `${diffTag} · ${OT_LABEL_MAP.get(diffTag) || diffTag.toUpperCase()}`;

        diffInputEl = document.createElement("input");
        diffInputEl.type = "text";
        diffInputEl.className = "kf-input";
        diffInputEl.value = diffText;
        diffInputEl.placeholder = "Type proof text to compare OFF vs ON…";
        diffInputEl.addEventListener("input", () => {
            diffText = diffInputEl.value;
            updateSplitDiffView();
        });

        diffBar.appendChild(diffTagLabelEl);
        diffBar.appendChild(diffInputEl);

        const diffGrid = document.createElement("div");
        diffGrid.className = "kf-lab-diff-grid";

        const colOff = document.createElement("div");
        colOff.className = "kf-lab-diff-col";
        const lblOff = document.createElement("div");
        lblOff.className = "kf-lab-diff-lbl";
        lblOff.textContent = "Before (Feature OFF)";
        diffBeforeEl = document.createElement("div");
        diffBeforeEl.className = "kf-lab-diff-spec";
        colOff.appendChild(lblOff);
        colOff.appendChild(diffBeforeEl);

        const colOn = document.createElement("div");
        colOn.className = "kf-lab-diff-col";
        const lblOn = document.createElement("div");
        lblOn.className = "kf-lab-diff-lbl";
        lblOn.textContent = "After (Feature ON)";
        diffAfterEl = document.createElement("div");
        diffAfterEl.className = "kf-lab-diff-spec";
        colOn.appendChild(lblOn);
        colOn.appendChild(diffAfterEl);

        diffGrid.appendChild(colOff);
        diffGrid.appendChild(colOn);
        diffWrapEl.appendChild(diffBar);
        diffWrapEl.appendChild(diffGrid);
        otSec.appendChild(diffWrapEl);

        body.appendChild(otSec);

        // 3. Script & Language Coverage Bars
        const covSec = document.createElement("div");
        covSec.className = "kf-lab-section";
        const covHead = document.createElement("div");
        covHead.className = "kf-lab-sec-head";
        const covTitle = document.createElement("span");
        covTitle.className = "kf-lab-sec-title";
        covTitle.textContent = "Script & Language Coverage";
        covHead.appendChild(covTitle);
        if (!isLocal) {
            const covHint = document.createElement("span");
            covHint.className = "kf-lab-sec-sub";
            covHint.textContent = "Estimated from catalog metadata · download for exact glyph table";
            covHead.appendChild(covHint);
        }
        covSec.appendChild(covHead);

        const covGrid = document.createElement("div");
        covGrid.className = "kf-cov-grid";
        for (const row of buildCoverageRows(lab, fam, isArabicFam)) {
            const item = document.createElement("div");
            item.className = "kf-cov-item";
            const head = document.createElement("div");
            head.className = "kf-cov-head";
            const nm = document.createElement("span");
            nm.textContent = row.label;
            const val = document.createElement("strong");
            val.textContent = row.valueText || (row.pct > 0 ? `${row.pct}%` : "—");
            head.appendChild(nm);
            head.appendChild(val);

            const track = document.createElement("div");
            track.className = "kf-cov-track";
            const fill = document.createElement("div");
            fill.className = "kf-cov-fill" + (row.pct > 0 ? "" : " is-none");
            fill.style.width = `${Math.max(0, Math.min(100, row.pct))}%`;
            track.appendChild(fill);

            item.appendChild(head);
            item.appendChild(track);
            covGrid.appendChild(item);
        }
        covSec.appendChild(covGrid);
        body.appendChild(covSec);

        // 4. Arabic QA Stress Tester
        if (isArabicFam) {
            const arSec = document.createElement("div");
            arSec.className = "kf-lab-section";

            const arHead = document.createElement("div");
            arHead.className = "kf-lab-sec-head";
            const arTitle = document.createElement("span");
            arTitle.className = "kf-lab-sec-title";
            arTitle.textContent = "Arabic QA Stress Tester";
            arHead.appendChild(arTitle);
            arSec.appendChild(arHead);

            const arBar = document.createElement("div");
            arBar.className = "kf-ar-qa-bar";

            arQaPreviewEl = document.createElement("div");
            arQaPreviewEl.className = "kf-ar-qa-preview";
            arQaPreviewEl.contentEditable = "true";
            arQaPreviewEl.spellcheck = false;
            arQaPreviewEl.dir = ARABIC_QA_PRESETS[0].dir;
            arQaPreviewEl.textContent = ARABIC_QA_PRESETS[0].text;

            const presetsWrap = document.createElement("div");
            presetsWrap.className = "kf-ar-qa-presets";
            ARABIC_QA_PRESETS.forEach((preset, pIdx) => {
                const pb = document.createElement("button");
                pb.type = "button";
                pb.className = "kf-chip" + (pIdx === 0 ? " active" : "");
                pb.textContent = preset.label;
                pb.addEventListener("click", () => {
                    if (arQaPreviewEl) {
                        arQaPreviewEl.dir = preset.dir;
                        arQaPreviewEl.textContent = preset.text;
                    }
                    if (labSpecimenEl && labSpecimenEl.isConnected) {
                        labSpecimenEl.dir = preset.dir;
                        labSpecimenEl.textContent = preset.text;
                    }
                    const preview = getTesterPreview();
                    if (preview) {
                        preview.dir = preset.dir;
                        preview.textContent = preset.text;
                        applyToTesterPreview();
                    }
                    presetsWrap.querySelectorAll(".kf-chip").forEach((c) => c.classList.toggle("active", c === pb));
                });
                presetsWrap.appendChild(pb);
            });

            const metricsWrap = document.createElement("div");
            metricsWrap.className = "kf-ar-qa-metrics";
            for (const b of extractArabicQaBadges(lab, fam)) {
                const badge = document.createElement("span");
                badge.className = "kf-badge" + (b.ok ? " kf-badge-ok" : "");
                badge.textContent = b.isCount ? b.label : `${b.ok ? "✓ " : "· "}${b.label}`;
                metricsWrap.appendChild(badge);
            }

            arBar.appendChild(presetsWrap);
            arBar.appendChild(metricsWrap);
            arSec.appendChild(arBar);
            arSec.appendChild(arQaPreviewEl);
            body.appendChild(arSec);
        }

        panel.appendChild(body);
        host.appendChild(panel);

        applyToTesterPreview();
        // Consolidate duplicate OpenType UI cleanly: hide redundant #kf-ot-live-strip when #kf-lab-host exposes full panel
        suppressDuplicateOpenTypeStrip(true);
    }

    function clearFontOverride() {
        stopAnimation();
    }

    async function mountOnFamily(fam) {
        stopAnimation();
        currentFam = fam || null;
        featureStates.clear();
        axisValues.clear();
        axisDefs = [];
        currentLabFontAlias = "";
        currentIsLocal = false;
        currentCanSlideVar = false;
        splitDiffOpen = false;
        showRequired = false;
        showCatchAll = false;
        showUntested = false;
        diffTag = "liga";
        diffText = "fi fl ffi ffl";
        const preview = getTesterPreview();
        if (preview) delete preview.dataset.kfUserWeight;

        if (!fam || !fam.id) return;
        const myToken = ++mountToken;

        // Render immediate baseline UI before IPC resolves
        renderLabPanel(fam, {
            ok: true,
            isLocal: Boolean(fam.downloaded || fam.localVaultId || !fam.isSnapshotCatalog),
            isVariable: Boolean(fam.isVariable),
            axes: [],
            instances: [],
            features: Array.isArray(fam.features) ? fam.features : [],
            arabicQa: {},
            localFaces: [],
        });

        if (!window.fontVault?.v9InspectFontLab) return;
        try {
            const res = await window.fontVault.v9InspectFontLab(fam.id);
            if (myToken !== mountToken) return;
            if (res?.ok) {
                renderLabPanel(fam, res);
            }
        } catch {}
    }

    function init(sharedCtx) {
        ctx = sharedCtx || {};
    }

    function cleanup() {
        mountToken++;
        stopAnimation();
        const preview = getTesterPreview();
        if (preview) delete preview.dataset.kfUserWeight;
        suppressDuplicateOpenTypeStrip(false);
    }

    window.KhototiFeatures = window.KhototiFeatures || {};
    window.KhototiFeatures.opentypeLab = {
        init,
        mountOnFamily,
        clearFontOverride,
        cleanup,
    };
})();
