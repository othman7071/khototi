(() => {
    "use strict";

    const $ = (id) => document.getElementById(id);
    const PAGE_SIZE = 48;
    const FAV_KEY = "af_favorites_v1";
    const PERF_ENABLED = Boolean(window.fontVault?.isPerfMode);
    function perfMark(name) { if (PERF_ENABLED) try { performance.mark(name); } catch {} }
    function perfMeasure(name, start, end) { if (PERF_ENABLED) try { performance.measure(name, start, end); } catch {} }

    const savedDefView = (() => {
        try {
            const v = localStorage.getItem("afv_default_view");
            return v === "list" ? "list" : "grid";
        } catch { return "grid"; }
    })();
    const savedDefSize = (() => {
        try {
            const n = Number(localStorage.getItem("afv_default_font_size"));
            return Number.isFinite(n) && n >= 14 && n <= 120 ? n : 36;
        } catch { return 36; }
    })();
    const savedDefShowImages = (() => {
        try {
            return localStorage.getItem("afv_default_show_images") !== "0";
        } catch { return true; }
    })();

    const state = {
        route: "browse",
        prevRoute: "browse",
        prevView: { route: "browse", scrollTop: 0, pack: null, packIdx: 0, foundry: "" },
        activePack: null,
        activePackIdx: 0,
        activeFoundry: "",
        families: [],
        v8ById: new Map(),
        localById: new Map(),
        localFamilies: [],
        activationMap: {},
        discover: null,
        catalogLoaded: false,
        catalogPrefixes: null,
        filtered: [],
        page: 1,
        viewMode: savedDefView, // "grid" | "list"
        showImages: savedDefShowImages,
        search: "",
        sort: "featured",
        sampleText: "The quick brown fox jumps over the lazy dog",
        samplePreset: "en",
        sampleWorldExpanded: false,
        fontSize: savedDefSize,
        language: "ALL",
        classes: new Set(),
        weight: "",
        width: "",
        xheight: "",
        contrast: "",
        italic: "",
        capsonly: "",
        stylescount: "",
        techVar: false,
        techColor: false,
        features: new Set(),
        arStyles: new Set(),
        arTech: new Set(),
        subStyles: new Set(),
        tags: new Set(),
        foundry: "",
        packId: "",
        collectionId: "",
        collectionFamilyIds: null,
        favoritesOnly: false,
        activeOnly: false,
        iconsOnly: false,
        favorites: new Set(),
        collections: [],
        currentFamily: null,
        spotlightIdx: 0,
        registeredFonts: new Map(),
        fontStyleNodes: new Map(),
        posterCacheById: new Map(),
        appVersion: "",
        settings: {},
        latestUpdate: null,
        isDownloadingUpdate: false,
        packCategory: "all",
        foundrySearch: "",
        vaultTab: "all",
        vaultSearch: "",
        vaultSort: "recent",
        recMode: "inspire", // "inspire" | "trending" | "foryou" | "match"
        recScript: "ALL",
        recClass: "ALL",
        recPage: 1,
        recHistory: [],
        recHistoryIdx: -1,
        recForYouIds: null,
        recForYouSeeds: [],
        recForYouSeed: 0,
        settingsTab: "general",
    };

    try {
        const savedFavs = JSON.parse(localStorage.getItem(FAV_KEY) || "[]");
        if (Array.isArray(savedFavs)) savedFavs.forEach((id) => state.favorites.add(String(id)));
    } catch {}

    const saveFavorites = () => {
        try {
            localStorage.setItem(FAV_KEY, JSON.stringify([...state.favorites]));
        } catch {}
    };

    function getFamilyFavKeys(fam) {
        if (!fam) return [];
        return [fam.id, fam.localVaultId, fam.catalogId].filter(Boolean);
    }

    function isFavorited(fam) {
        return getFamilyFavKeys(fam).some((k) => state.favorites.has(k));
    }

    function toggleFavorite(fam) {
        const keys = getFamilyFavKeys(fam);
        if (isFavorited(fam)) {
            keys.forEach((k) => state.favorites.delete(k));
        } else {
            keys.forEach((k) => state.favorites.add(k));
        }
        saveFavorites();
        return isFavorited(fam);
    }

    let toastTimer = null;
    function toast(msg) {
        const el = $("af-toast");
        if (!el) return;
        el.textContent = msg;
        el.classList.remove("hidden");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
    }

    function toFileUrl(p) {
        if (!p) return "";
        const s = String(p);
        if (/^(https?:|file:|data:|blob:)/i.test(s)) return s;
        return "file:///" + s.replace(/\\/g, "/").replace(/^\/+/, "");
    }

    function hasArabic(text) {
        return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(String(text || ""));
    }

    function hasRtlText(text) {
        return /[\u0590-\u05FF\u0600-\u06FF\u0750-\u07BF\u07C0-\u07FF\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{1E900}-\u{1E95F}]/u.test(String(text || ""));
    }

    const DEFAULT_LATIN_SPECIMEN = "The quick brown fox jumps over the lazy dog";
    const DEFAULT_ARABIC_SPECIMEN = "على غرار الكلمات والجمل، تتميز أشكال الأحرف بنبرة ولون وأسلوب.";

    // Sample Text presets: Adobe Fonts verbatim strings (docs/ui/ADOBE_FONTS_RESCAN.md Section 2) + practical typography presets
    const SAMPLE_PRESETS = [
        // Custom entry
        { id: "custom", group: "custom", label: "Enter your own text...", text: "", isCustomTrigger: true },
        // Core typography presets (Latin)
        { id: "en", group: "latin", label: "English", text: "The quick brown fox jumps over the lazy dog" },
        { id: "alpha", group: "latin", label: "Alphabet", text: "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz" },
        { id: "para", group: "latin", label: "Paragraph", text: "Typography is the art and technique of arranging type to make written language legible, readable, and appealing when displayed." },
        { id: "num", group: "latin", label: "Numerals & Symbols", text: "0123456789 !@#$%&*().,;:?" },
        { id: "head", group: "latin", label: "Headlines", text: "Design Shapes Culture" },
        // Arabic (RTL) presets
        { id: "ar", group: "arabic", label: "Arabic", text: "على غرار الكلمات والجمل، تتميز أشكال الأحرف بنبرة ولون وأسلوب.", rtl: true },
        { id: "ar-alpha", group: "arabic", label: "Arabic Alphabet", text: "أ ب ت ث ج ح خ د ذ ر ز س ش ص ض ط ظ ع غ ف ق ك ل م ن هـ و ي", rtl: true },
        { id: "ar-num", group: "arabic", label: "Arabic Numerals & Symbols", text: "٠١٢٣٤٥٦٧٨٩ 0123456789 !@#$%&*()،؛؟", rtl: true },
        { id: "ar-head", group: "arabic", label: "Arabic Headlines", text: "جماليات الحرف العربي المعاصر", rtl: true },
        // World scripts (exact verbatim strings from Adobe Fonts rescan)
        { id: "ru", group: "world", label: "Russian / Cyrillic", text: "Съешь ещё этих мягких французских булок, да выпей же чаю." },
        { id: "Deva", group: "world", label: "Devanagari", text: "शब्दों और वाक्यों की तरह ही अक्षराकृतियों के भी स्वर, ध्वनि और व्यक्तित्व होते हैं ।" },
        { id: "el", group: "world", label: "Greek", text: "Προχωρούσαμε αμίλητοι μέσα από τα στενά δρομάκια του χωριού" },
        { id: "gu", group: "world", label: "Gujarati", text: "શબ્દો તથા વાક્યોની જેમ જ, લેટરફૉર્મ્સના ટોન, સ્વર અને લાક્ષણિકતાઓ હોય છે." },
        { id: "Guru", group: "world", label: "Gurmukhi", text: "ਕਿਸੇ ਅੱਖਰ ਦੇ ਆਕਾਰ ਵਿੱਚ ਲਹਿਜਾ, ਲੈਅ ਅਤੇ ਗੁਣ ਹੁੰਦੇ ਹਨ ਜਿਵੇਂ ਕਿ ਸ਼ਬਦਾਂ ਅਤੇ ਵਾਕਾਂ ਵਿੱਚ ਹੁੰਦੇ ਹਨ।" },
        { id: "he", group: "world", label: "Hebrew", text: "עטלף אבק נס דרך מזגן שהתפוצץ כי חם", rtl: true },
        { id: "HK", group: "world", label: "Traditional Chinese (HK)", text: "這句話後來演變成「飲水思源」這個成語，意為喝水的時候想一想流水的源頭，比喻不忘本。" },
        { id: "ja", group: "world", label: "Japanese", text: "新しい時代のこころを映すタイプフェイスデザイン" },
        { id: "ko", group: "world", label: "Korean", text: "동해 물과 백두산이 마르고 닳도록 하느님이 보우하사 우리나라 만세." },
        { id: "ta", group: "world", label: "Tamil", text: "எழுத்து வடிவங்களுக்கு வார்த்தைகள் மற்றும் வாக்கியங்கள் போலவே தொனி, ஒலி பண்பு, தன்மை உண்டு." },
        { id: "zh-Hant", group: "world", label: "Traditional Chinese", text: "這句話後來演變成「飲水思源」這個成語，意為喝水的時候想一想流水的源頭，比喻不忘本。" },
        { id: "zh-Hans", group: "world", label: "Simplified Chinese", text: "这句话后来演变成“饮水思源”这个成语，意为喝水的时候想一想流水的源头，比喻不忘本。" },
        { id: "bn", group: "world", label: "Bengali", text: "লেটারফর্মগুলিতে টোন, টিম্বার, অক্ষর থাকে ঠিক শব্দ এবং বাক্যগুলির মতো৷" },
        { id: "kn", group: "world", label: "Kannada", text: "ಶಬ್ದ ಮತ್ತು ವಾಕ್ಯಗಳಂತೆಯೇ ಲೆಟರ್ಫಾರ್ಮ್ಗಳು ಕೂಡ ತಮ್ಮದೇ ಆದ ಟೋನ್, ಲಹರಿ ಮತ್ತು ವಿಶೇಷ ಗುಣಗಳನ್ನು ಹೊಂದಿರುತ್ತವೆ." },
        { id: "chr", group: "world", label: "Cherokee", text: "ᏌᏇᏃ ᏳᏩᎩᏘ ᎯᎠ ᎠᏂᏧᏣ ᎠᎾᎢᏎ ᎭᏫᏂ ᏚᎨᏓᎵᏴ ᎤᏲᏍᏛ ᎠᎴ ᏅᏲᎯ ᎨᏒ, ᎤᎾᏃ ᎠᎾᎢᎡ ᏧᏔᎾ ᏘᎪᏍᏓᏯ ᏅᏯ ᏕᎦᎳᎨᏴ ᏅᏲᏩᏛᎮ ᎢᎾᏓ ᎤᏔᎾ ᎦᏂᎬ ᏅᏲ ᎦᏚᎢ." },
        { id: "th", group: "world", label: "Thai", text: "ลักษณะของตัวพิมพ์แต่ละตัวสามารถแสดงออกได้ถึงระดับเสียง" },
        { id: "hy", group: "world", label: "Armenian", text: "Բել դղյակի ձախ ժամն օֆ ազգությանը ցպահանջ չճշտած վնաս էր և փառք" },
        { id: "te", group: "world", label: "Telugu", text: "లెటర్ఫారమ్లు పదాలు మరియు వాక్యాలు వలె టోన్, స్వరం, అక్షరాలను కలిగి ఉంటాయి." },
        { id: "ml", group: "world", label: "Malayalam", text: "അജവും ആനയും ഐരാവതവും ഗരുഡനും കഠോര സ്വരം പൊഴിക്കെ ഹാരവും ഒഢ്യാണവും ഫാലത്തില് മഞ്ഞളും" },
        { id: "vai", group: "world", label: "Vai", text: "ꕪꔤ ꗏꗒ ꕎ ꗪ ꕇ ꕚꕌꕯ ꕚꕌꘂ ꗏ ꕉꖷ ꕉ ꗃꕎꘋꕡ ꕢꕨ ꕒ ꗏ." },
        { id: "so-Osma", group: "world", label: "Osmanya (Somali)", text: "𐒚𐒁𐒖𐒄 𐒚𐒐 𐒚 𐒎𐒚𐒍𐒚𐒐 𐒑𐒚𐒒𐒆𐒚𐒐 𐒎𐒚𐒑𐒁𐒗 𐒚𐒁𐒖𐒄 𐒚𐒌𐒖𐒄" },
        { id: "am", group: "world", label: "Amharic / Ethiopic", text: "በአንድ ወቅት ላም ያላት ሰጎንና በሬ ያለው አንበሣ ነበሩ፡፡" },
        { id: "shi", group: "world", label: "Tachelhit / Tifinagh", text: "ⵃⵉⵏⴰ ⴳ ⵉⵣⵎⴰⵣ ⵉⵖⵎⴰⵏ ⵙ ⵓⵎⴹⴰⵢ ⵉⵕⵥⴰⴳⵏ ⵏ ⵓⵍⵉⵍⵉ" },
        { id: "nqo", group: "world", label: "N'Ko", text: "ߤߘߊߡߊߘߋ߲ ߘߋ߲ߓߦߊ ߛߌ߲߬ߝߏ߲ ߓߍ߯ ߟߊ߫ ߘߊ߲߬ߠߊ߬ߕߊ߬ߡߌ߲߬ߠߊ߫ ߓߐߣߍ߲ߢߐ߲߰ߡߊ ߟߊߟߐ߲ߠߌ߲ ߠߋ߬", rtl: true },
        { id: "ff-Adlm", group: "world", label: "Fulah / Adlam", text: "𞤑𞤵𞥅𞤤𞤢𞤤 𞤺𞤢𞤣𞤢𞤲𞤢𞤤 𞤋𞤲𞥆𞤢𞤥𞤢 𞤢𞥄𞤣𞤫𞥅𞤶𞤭 𞤬𞤮𞤬 𞤨𞤮𞤼𞤭", rtl: true },
        { id: "ka", group: "world", label: "Georgian", text: "მიჯნურს ძღვნად ხვანჭკარა და ტყლაპი უბოძა." },
        { id: "km", group: "world", label: "Khmer", text: "ដោយយល់ឃើញថា ការទទួលស្គាល់សេចក្ដីថ្លៃថ្នូរជាប់ពីកំណើត និងសិទ្ធិស្មើភាពគ្នា" },
        { id: "lo", group: "world", label: "Lao", text: "ມະນຸດເກີດມາມີສິດເສລີພາບ ແລະ ສະເໝີໜ້າກັນໃນທາງກຽດຕິສັກ" },
        { id: "or", group: "world", label: "Odia", text: "ସବୁ ମନୁଷ୍ୟ ଜନ୍ମକାଳରୁ ସ୍ୱାଧୀନ. ସେମାନଙ୍କର ମର୍ଯ୍ୟାଦା ଓ ଅଧିକାର ସମାନ." },
        { id: "si", group: "world", label: "Sinhala", text: "ලෝකයේ පවත්නා නිදහස, යුක්තිය සහ සාමය යන්නෙහි පදනම මිනිස් පවුලේ" },
        { id: "bg", group: "world", label: "Bulgarian", text: "Под южно дърво, цъфтящо в синьо, бягаше малко пухкаво зайче." },
        { id: "Phag", group: "world", label: "Phags-pa", text: "ꡀꡁꡂꡃꡄꡅꡆꡇꡈꡉꡊꡋꡌꡍꡎꡏꡐꡑꡒꡓꡔꡕꡖꡗꡘꡙꡚꡛ" },
        { id: "dv", group: "world", label: "Thaana / Divehi", text: "ހުރިހާ އިންސާނުންވެސް ދުނިޔެއަށް އުފަންވަނީ، މިނިވަންކަމުގައި، ހަމަހަމަ ޙައްޤުތަކަކާއެކު", rtl: true },
        { id: "jv", group: "world", label: "Javanese", text: "꧋ꦱꦧꦼꦤ꧀ꦲꦸꦮꦺꦴꦁꦏꦭꦲꦶꦂꦫꦏꦺꦏꦤ꧀ꦛꦶꦩꦂꦢꦶꦏꦭꦤ꧀ꦢꦂꦧꦺꦩꦂꦠꦧꦠ꧀" },
        { id: "khb", group: "world", label: "New Tai Lue", text: "ᦅᧄᦔᦱᧅᦟᦲᧅᦷᦎ ᦗᦸᧇᦵᦣᧃᦟᦴᧅᦀᦸᧃᧈᦗᦱᧃᧈᦓᦾᧉ ᦐᦽᧈᦒᦲ᧒" },
        { id: "my", group: "world", label: "Myanmar / Burmese", text: "လူတိုင်းသည် တူညီ လွတ်လပ်သော ဂုဏ်သိက္ခာဖြင့် လည်းကောင်း" },
        { id: "tdd", group: "world", label: "Tai Le", text: "ᥑᥣᥛᥰ ᥖᥭᥰ ᥘᥫᥴ，ᥖᥤ ᥖᥒᥰ ᥘᥣᥭᥴ ᥞᥧᥳ ᥓᥐᥴ ᥘᥛᥴ" },
        { id: "uz", group: "world", label: "Uzbek (Cyrillic)", text: "Барча одамлар эркин, қадр‐қиммат ва ҳуқуқларда тенг бўлиб туғиладилар" },
        { id: "mr", group: "world", label: "Marathi", text: "शब्दों और वाक्यों की तरह ही अक्षराकृतियों के भी स्वर, ध्वनि और व्यक्तित्व होते हैं ।" },
    ];
    const SAMPLE_PRESET_BY_ID = new Map(SAMPLE_PRESETS.map((p) => [p.id, p]));

    function syncSamplePresetForLanguage() {
        const isArContext = Boolean(state.language === "AR" || state.arStyles.size > 0 || state.arTech.size > 0);
        if (isArContext) {
            const arAcc = $("acc-ar-styles");
            if (arAcc) arAcc.open = true;
            if (state.samplePreset === "en") {
                const arP = SAMPLE_PRESET_BY_ID.get("ar");
                if (arP) {
                    state.samplePreset = "ar";
                    state.sampleText = arP.text;
                    if ($("af-sample-input")) $("af-sample-input").value = arP.text;
                    if ($("af-sample-preset-badge")) {
                        $("af-sample-preset-badge").textContent = arP.label;
                        $("af-sample-preset-badge").title = arP.label;
                    }
                }
            }
        } else if (state.language === "EN" || state.language === "ALL") {
            if (state.samplePreset === "ar") {
                const enP = SAMPLE_PRESET_BY_ID.get("en");
                if (enP) {
                    state.samplePreset = "en";
                    state.sampleText = enP.text;
                    if ($("af-sample-input")) $("af-sample-input").value = enP.text;
                    if ($("af-sample-preset-badge")) {
                        $("af-sample-preset-badge").textContent = enP.label;
                        $("af-sample-preset-badge").title = enP.label;
                    }
                }
            }
        }
    }

    function getSpecimenTextAndDir(fam, rawText) {
        const famSupportsAr = Boolean(fam && (fam.supports_arabic || fam.script === "AR" || fam.script === "AR/EN"));
        const famIsArOnly = Boolean(fam && (fam.script === "AR" || (fam.supports_arabic && fam.script !== "AR/EN")));
        const txt = String(rawText ?? "");
        if (!txt.trim()) {
            return famSupportsAr
                ? { text: DEFAULT_ARABIC_SPECIMEN, dir: "rtl" }
                : { text: DEFAULT_LATIN_SPECIMEN, dir: "ltr" };
        }
        const txtHasAr = hasArabic(txt);
        const txtIsRtl = hasRtlText(txt);
        if (txtHasAr && !famSupportsAr) {
            return { text: DEFAULT_LATIN_SPECIMEN, dir: "ltr" };
        }
        if (!txtHasAr && !txtIsRtl && famIsArOnly) {
            return { text: DEFAULT_ARABIC_SPECIMEN, dir: "rtl" };
        }
        return { text: txt, dir: txtIsRtl ? "rtl" : "ltr" };
    }

    // ==================== PHASE M0: CANONICAL TAXONOMY & NORMALIZATION ====================
    const CANONICAL_ARABIC_STYLES = [
        { id: "naskh", en: "Naskh", ar: "نسخ", arShort: "نسخ", fontFamily: "ARStyle_naskh" },
        { id: "modern-sans", en: "Modern Sans", ar: "عصري مبسط", arShort: "عصري", fontFamily: "ARStyle_modern_sans" },
        { id: "kufi", en: "Kufi", ar: "كوفي", arShort: "كوفي", fontFamily: "ARStyle_kufi" },
        { id: "ruqah", en: "Ruq'ah", ar: "رقعة", arShort: "رقعة", fontFamily: "ARStyle_ruqah" },
        { id: "thuluth", en: "Thuluth", ar: "ثلث", arShort: "ثلث", fontFamily: "ARStyle_thuluth" },
        { id: "diwani", en: "Diwani", ar: "ديواني", arShort: "ديواني", fontFamily: "ARStyle_diwani" },
        { id: "nastaliq", en: "Nastaliq", ar: "نستعليق", arShort: "نستعليق", fontFamily: "ARStyle_nastaliq" },
        { id: "maghribi", en: "Maghribi", ar: "مغربي", arShort: "مغربي", fontFamily: "ARStyle_maghribi" },
        { id: "freehand", en: "Freehand", ar: "حر ويدوي", arShort: "حر", fontFamily: "ARStyle_freehand" },
        { id: "display-arabic", en: "Display", ar: "عناوين وزخرفي", arShort: "عناوين", fontFamily: "ARStyle_display_arabic" },
    ];
    const ARABIC_STYLE_BY_ID = new Map(CANONICAL_ARABIC_STYLES.map((s) => [s.id, s]));

    const ARABIC_TECH_FLAGS = [
        { id: "tashkeel", field: "hasWorkingTashkeel", label: "Working Tashkeel", title: "Verified GPOS mark/mkmk diacritic positioning" },
        { id: "kashida", field: "hasKashida", label: "Kashida", title: "Supports Arabic elongation / tatweel (U+0640)" },
        { id: "persian", field: "supportsPersian", label: "Persian", title: "Includes Persian letters (پ چ ژ گ)" },
        { id: "urdu", field: "supportsUrdu", label: "Urdu", title: "Includes Urdu letters (ٹ ڈ ڑ ے)" },
        { id: "kurdish", field: "supportsKurdish", label: "Kurdish", title: "Includes Sorani Kurdish letters (ڕ ڵ ۆ ێ)" },
        { id: "arnum", field: "hasArabicNumerals", label: "Arabic Numerals", title: "Includes Arabic-Indic digits (٠–٩)" },
        { id: "balanced", field: "isBilingualBalanced", label: "Bilingual Balanced", title: "Balanced Arabic & Latin optical height" },
    ];
    const ARABIC_TECH_BY_ID = new Map(ARABIC_TECH_FLAGS.map((f) => [f.id, f]));

    const CANONICAL_TAGS = [
        "Body & Editorial",
        "Logo & Branding",
        "Headline & Poster",
        "UI & Minimal",
        "Luxury & Elegant",
        "Formal & Traditional",
        "Playful & Kids",
        "Rounded & Soft",
        "Retro & Vintage",
        "Tech & Futuristic",
        "Handcrafted & Organic",
        "Condensed & Compact",
        "Art Deco",
        "Brush & Marker",
        "Signature & Wedding",
        "Comic & Bubble",
        "Graffiti & Street",
        "Grunge & Distressed",
        "Horror & Dark",
        "Inline & Shaded",
        "Sports & College",
        "Western & Slab",
        "Decorative & Fantasy",
        "Typewriter & Code",
    ];

    const CATEGORY_ALIAS_MAP = {
        "sans": "Sans Serif",
        "sans-serif": "Sans Serif",
        "sans serif": "Sans Serif",
        "serif": "Serif",
        "slab": "Slab Serif",
        "slab-serif": "Slab Serif",
        "slab serif": "Slab Serif",
        "display": "Display",
        "decorative": "Display",
        "script": "Script",
        "calligraphy": "Script",
        "handwritten": "Handwritten",
        "handwriting": "Handwritten",
        "brush": "Handwritten",
        "mono": "Monospace",
        "monospace": "Monospace",
        "code": "Monospace",
        "blackletter": "Blackletter",
        "gothic": "Blackletter",
        "symbol": "Symbol & Icon",
        "symbols": "Symbol & Icon",
        "icon": "Symbol & Icon",
        "icons": "Symbol & Icon",
        "dingbat": "Symbol & Icon",
        "dingbats": "Symbol & Icon",
        "ornament": "Symbol & Icon",
        "symbol & icon": "Symbol & Icon",
    };

    const ARABIC_STYLE_ALIAS_MAP = {
        "naskh": "naskh",
        "نسخ": "naskh",
        "modern-sans": "modern-sans",
        "modern sans": "modern-sans",
        "هندسي": "modern-sans",
        "geometric": "modern-sans",
        "عصري مبسط": "modern-sans",
        "kufi": "kufi",
        "kufic": "kufi",
        "كوفي": "kufi",
        "ruqah": "ruqah",
        "ruqaa": "ruqah",
        "ruq'ah": "ruqah",
        "رقعة": "ruqah",
        "thuluth": "thuluth",
        "ثلث": "thuluth",
        "diwani": "diwani",
        "ديواني": "diwani",
        "nastaliq": "nastaliq",
        "نستعليق": "nastaliq",
        "maghribi": "maghribi",
        "مغربي": "maghribi",
        "freehand": "freehand",
        "handwritten": "freehand",
        "brush": "freehand",
        "حر": "freehand",
        "حر ويدوي": "freehand",
        "display-arabic": "display-arabic",
        "display": "display-arabic",
        "عناوين": "display-arabic",
        "عناوين وزخرفي": "display-arabic",
    };

    // Phase U5 — 60+ Monotype Keyword Search Synonyms (maps query terms to canonical facets)
    const SEARCH_SYNONYM_MAP = {
        // Sans Serif / Neo-Grotesque / Minimal / Tech
        "grotesk": { categories: ["Sans Serif"], subStyles: ["Neo-Grotesque"] },
        "grotesque": { categories: ["Sans Serif"], subStyles: ["Neo-Grotesque"] },
        "neo-grotesk": { categories: ["Sans Serif"], subStyles: ["Neo-Grotesque"] },
        "swiss": { categories: ["Sans Serif"], tags: ["UI & Minimal"] },
        "helvetica": { categories: ["Sans Serif"], subStyles: ["Neo-Grotesque"] },
        "clean": { tags: ["UI & Minimal"], categories: ["Sans Serif"] },
        "minimal": { tags: ["UI & Minimal"] },
        "minimalist": { tags: ["UI & Minimal"] },
        "ui": { tags: ["UI & Minimal"], categories: ["Sans Serif"] },
        "interface": { tags: ["UI & Minimal"], categories: ["Sans Serif"] },
        "futuristic": { tags: ["Tech & Futuristic"] },
        "sci-fi": { tags: ["Tech & Futuristic"] },
        "scifi": { tags: ["Tech & Futuristic"] },
        "cyberpunk": { tags: ["Tech & Futuristic"] },
        "tech": { tags: ["Tech & Futuristic"] },
        "digital": { tags: ["Tech & Futuristic"], subStyles: ["Pixel"] },
        // Serif / Editorial / Luxury
        "garalde": { categories: ["Serif"], tags: ["Body & Editorial"] },
        "old-style": { categories: ["Serif"], tags: ["Formal & Traditional"] },
        "oldstyle": { categories: ["Serif"], tags: ["Formal & Traditional"] },
        "didone": { categories: ["Serif"], subStyles: ["Didone"], tags: ["Luxury & Elegant"] },
        "bodoni": { categories: ["Serif"], subStyles: ["Didone"] },
        "transitional": { categories: ["Serif"], tags: ["Body & Editorial"] },
        "editorial": { tags: ["Body & Editorial"], categories: ["Serif"] },
        "magazine": { tags: ["Body & Editorial", "Luxury & Elegant"] },
        "book": { tags: ["Body & Editorial"], categories: ["Serif"] },
        "newspaper": { tags: ["Body & Editorial", "Formal & Traditional"] },
        "classic": { tags: ["Formal & Traditional"] },
        "traditional": { tags: ["Formal & Traditional"] },
        "classy": { tags: ["Luxury & Elegant"] },
        "sophisticated": { tags: ["Luxury & Elegant"] },
        "fashion": { tags: ["Luxury & Elegant"] },
        "elegant": { tags: ["Luxury & Elegant"] },
        "luxury": { tags: ["Luxury & Elegant"] },
        // Slab Serif / Western / Poster
        "egyptian": { categories: ["Slab Serif"] },
        "clarendon": { categories: ["Slab Serif"] },
        "rockwell": { categories: ["Slab Serif"], tags: ["Western & Slab"] },
        "slab": { categories: ["Slab Serif"], tags: ["Western & Slab"] },
        "block": { categories: ["Slab Serif"], tags: ["Headline & Poster"] },
        "western": { tags: ["Western & Slab"] },
        "cowboy": { tags: ["Western & Slab"] },
        "poster": { tags: ["Headline & Poster"] },
        "headline": { tags: ["Headline & Poster"] },
        // Script / Calligraphy / Wedding / Handwritten
        "calligraphy": { categories: ["Script"], subStyles: ["Calligraphic"] },
        "cursive": { categories: ["Script"] },
        "wedding": { tags: ["Signature & Wedding"] },
        "bridal": { tags: ["Signature & Wedding"] },
        "invitation": { tags: ["Signature & Wedding"] },
        "signature": { tags: ["Signature & Wedding"] },
        "brush": { tags: ["Brush & Marker"], categories: ["Handwritten"] },
        "marker": { tags: ["Brush & Marker"], categories: ["Handwritten"] },
        "handwriting": { categories: ["Handwritten"], tags: ["Handcrafted & Organic"] },
        "organic": { tags: ["Handcrafted & Organic"] },
        "craft": { tags: ["Handcrafted & Organic"] },
        // Monospace / Typewriter / Coding
        "typewriter": { tags: ["Typewriter & Code"], categories: ["Monospace"] },
        "coding": { tags: ["Typewriter & Code"], categories: ["Monospace"] },
        "code": { tags: ["Typewriter & Code"], categories: ["Monospace"] },
        "fixed-width": { categories: ["Monospace"] },
        "terminal": { categories: ["Monospace"], tags: ["Typewriter & Code"] },
        "console": { categories: ["Monospace"], tags: ["Typewriter & Code"] },
        // Blackletter / Gothic / Medieval
        "fraktur": { categories: ["Blackletter"] },
        "old english": { categories: ["Blackletter"] },
        "gothic": { categories: ["Blackletter"], tags: ["Horror & Dark"] },
        "medieval": { categories: ["Blackletter"], tags: ["Decorative & Fantasy"] },
        // Display / Playful / Comic / Horror / Retro / Grunge / Inline / Deco / Sports
        "cartoon": { tags: ["Comic & Bubble"] },
        "bubble": { tags: ["Comic & Bubble"] },
        "comic": { tags: ["Comic & Bubble"] },
        "kids": { tags: ["Playful & Kids"] },
        "children": { tags: ["Playful & Kids"] },
        "playful": { tags: ["Playful & Kids"] },
        "scary": { tags: ["Horror & Dark"] },
        "spooky": { tags: ["Horror & Dark"] },
        "horror": { tags: ["Horror & Dark"] },
        "halloween": { tags: ["Horror & Dark"] },
        "grunge": { tags: ["Grunge & Distressed"] },
        "distressed": { tags: ["Grunge & Distressed"] },
        "vintage": { tags: ["Retro & Vintage"] },
        "retro": { tags: ["Retro & Vintage"] },
        "graffiti": { tags: ["Graffiti & Street"] },
        "street": { tags: ["Graffiti & Street"] },
        "neon": { tags: ["Inline & Shaded"] },
        "glow": { tags: ["Inline & Shaded"] },
        "outline": { tags: ["Inline & Shaded"] },
        "inline": { tags: ["Inline & Shaded"] },
        "shaded": { tags: ["Inline & Shaded"] },
        "art deco": { tags: ["Art Deco"] },
        "gatsby": { tags: ["Art Deco"] },
        "sports": { tags: ["Sports & College"] },
        "college": { tags: ["Sports & College"] },
        "varsity": { tags: ["Sports & College"] },
        "rounded": { tags: ["Rounded & Soft"], subStyles: ["Rounded"] },
        "soft": { tags: ["Rounded & Soft"] },
        "stencil": { subStyles: ["Stencil"] },
        "pixel": { subStyles: ["Pixel"] },
        "arcade": { subStyles: ["Pixel"], tags: ["Tech & Futuristic"] },
        // Symbol & Icon
        "dingbat": { categories: ["Symbol & Icon"] },
        "pictogram": { categories: ["Symbol & Icon"] },
        "icon": { categories: ["Symbol & Icon"] },
        "ornament": { categories: ["Symbol & Icon"] },
        "symbol": { categories: ["Symbol & Icon"] },
        // Arabic Styles & Script Synonyms
        "kufic": { arabicStyles: ["kufi"] },
        "ruqaa": { arabicStyles: ["ruqah"] },
        "ruq'ah": { arabicStyles: ["ruqah"] },
        "naskh": { arabicStyles: ["naskh"] },
        "thuluth": { arabicStyles: ["thuluth"] },
        "diwani": { arabicStyles: ["diwani"] },
        "nastaliq": { arabicStyles: ["nastaliq"] },
        "maghribi": { arabicStyles: ["maghribi"] },
        "persian": { arTech: ["persian"] },
        "farsi": { arTech: ["persian"] },
        "urdu": { arTech: ["urdu"] },
        "kurdish": { arTech: ["kurdish"] },
    };

    function matchesSearchSynonym(f, syn) {
        if (!syn) return false;
        if (syn.categories && syn.categories.some((c) => f.catSet?.has(c))) return true;
        if (syn.tags && syn.tags.some((t) => f.tagSet?.has(t))) return true;
        if (syn.subStyles && f.subStyle && syn.subStyles.includes(f.subStyle)) return true;
        if (syn.arabicStyles && f.supports_arabic && syn.arabicStyles.some((a) => f.arSet?.has(a))) return true;
        if (syn.arTech && f.supports_arabic && syn.arTech.some((a) => f.arTechSet?.has(a))) return true;
        return false;
    }

    function normalizeCategories(rawList) {
        if (!Array.isArray(rawList) || rawList.length === 0) return [];
        const out = [];
        const seen = new Set();
        for (const raw of rawList) {
            const key = String(raw || "").trim().toLowerCase();
            if (!key || key === "variable") continue;
            const canonical = CATEGORY_ALIAS_MAP[key];
            if (canonical && !seen.has(canonical)) {
                seen.add(canonical);
                out.push(canonical);
            }
        }
        return out;
    }

    function normalizeArabicStyles(rawList, supportsArabic) {
        if (!supportsArabic || !Array.isArray(rawList) || rawList.length === 0) return [];
        const out = [];
        const seen = new Set();
        for (const raw of rawList) {
            const key = String(raw || "").trim().toLowerCase();
            if (!key) continue;
            const slug = ARABIC_STYLE_ALIAS_MAP[key];
            if (slug && !seen.has(slug)) {
                seen.add(slug);
                out.push(slug);
            }
        }
        return out;
    }

    function extractArabicTechFlags(rawObj, supportsArabic) {
        if (!supportsArabic || !rawObj) return [];
        const out = [];
        const seen = new Set();
        const add = (id) => {
            if (ARABIC_TECH_BY_ID.has(id) && !seen.has(id)) {
                seen.add(id);
                out.push(id);
            }
        };
        if (Array.isArray(rawObj.arTech)) rawObj.arTech.forEach((t) => add(String(t || "").trim().toLowerCase()));
        if (Array.isArray(rawObj.arabicTechFlags)) rawObj.arabicTechFlags.forEach((t) => add(String(t || "").trim().toLowerCase()));
        for (const spec of ARABIC_TECH_FLAGS) {
            if (rawObj[spec.field] || rawObj.capabilities?.[spec.field]) add(spec.id);
        }
        if (rawObj.nu || rawObj.capabilities?.supportsArabicIndicNumerals) add("arnum");
        return out;
    }

    function getXHeightBucket(f) {
        if (!f) return 0;
        const xh = Number(f.xHeight);
        if (xh === 1 || xh === 2 || xh === 3) return xh;
        const ratio = (typeof f.xHeightRatio === "number" && Number.isFinite(f.xHeightRatio) && f.xHeightRatio > 0 && f.xHeightRatio < 1)
            ? f.xHeightRatio
            : (Number.isFinite(xh) && xh > 0 && xh < 1 ? xh : 0);
        if (ratio > 0) {
            if (ratio < 0.48) return 1;
            if (ratio <= 0.54) return 2;
            return 3;
        }
        return 0;
    }

    function isTelegramFont(fam) {
        return Boolean(fam && (/telegram/i.test(String(fam.source || "")) || fam.tgMessageId));
    }

    function isIconFont(fam) {
        if (!fam) return false;
        if (fam.isIconFont || fam.script === "SYM") return true;
        const cats = fam.catSet || new Set(normalizeCategories(fam.categories || []));
        if (
            cats.has("Symbol & Icon") ||
            cats.has("icon") ||
            cats.has("icons") ||
            cats.has("dingbat") ||
            cats.has("dingbats") ||
            cats.has("symbol") ||
            cats.has("symbols") ||
            cats.has("ornament")
        ) {
            return true;
        }
        return /\b(icons?|dingbats?|ornaments?|symbols?|emojis?|glyphicons?|webdings|wingdings|font\s*awesome|material\s*icons|lucide|ionicons|libre\s*barcode|wavefont|linefont|yarndings|redacted|flow\s*(circular|rounded|block)|pictograms?|clipart|doodles?|silhouettes?)\b/i.test(
            String(fam.family || "")
        );
    }

    function makeFontFaceKey(baseId, weightSlot = "") {
        const cleanSlot = weightSlot ? `_${weightSlot}` : "";
        const maxBase = Math.max(1, 64 - cleanSlot.length);
        const cleanBase = String(baseId || "font").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, maxBase);
        return `${cleanBase}${cleanSlot}`;
    }

    function ensureFontFace(urlOrPath, key, isVar = false, weightSlot = "") {
        if (!urlOrPath) return "";
        const safeKey = weightSlot
            ? makeFontFaceKey(key, weightSlot)
            : String(key || "font").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
        const alias = `AFFont_${safeKey}`;
        const url = toFileUrl(urlOrPath);
        if (previewFileSizeCache.get(urlOrPath) === -2 || previewFileSizeCache.get(url) === -2) return "";
        if (state.registeredFonts.get(alias) === url) return alias;
        const isUpdate = state.registeredFonts.has(alias);
        state.registeredFonts.set(alias, url);

        const fmt = /\.woff2(\?.*)?$/i.test(url)
            ? ' format("woff2")'
            : /\.woff(\?.*)?$/i.test(url)
              ? ' format("woff")'
              : /\.ttf(\?.*)?$/i.test(url)
                ? ' format("truetype")'
                : /\.otf(\?.*)?$/i.test(url)
                  ? ' format("opentype")'
                  : "";
        const varCss = isVar ? " font-weight: 100 900; font-stretch: 50% 200%;" : "";
        const cssRules = [`@font-face { font-family: "${alias}"; src: url("${url}")${fmt};${varCss} font-display: swap; }`];
        // Fontsource CDN Latin subsets lack Arabic glyphs — register paired Arabic subset under same family alias
        const fsLatinMatch = url.match(/^(https:\/\/cdn\.jsdelivr\.net\/fontsource\/fonts\/[^/]+\/)latin-(\d+-normal\.woff2)(\?.*)?$/i);
        if (fsLatinMatch) {
            const cleanKey = String(key || "").replace(/^v8_/, "");
            const catFam = state.v8ById?.get(`v8_${cleanKey}`) || state.v8ById?.get(cleanKey) || null;
            const maybeAr = Boolean(catFam?.supports_arabic || catFam?.script === "AR" || catFam?.script === "AR/EN");
            if (maybeAr) {
                const arUrl = `${fsLatinMatch[1]}arabic-${fsLatinMatch[2]}${fsLatinMatch[3] || ""}`;
                cssRules.push(`@font-face { font-family: "${alias}"; src: url("${arUrl}") format("woff2");${varCss} unicode-range: U+0600-06FF, U+0750-077F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF; font-display: swap; }`);
            }
        }
        const cssRule = cssRules.join("\n");
        const dynStyle = $("af-dynamic-fonts");
        const existingNode = state.fontStyleNodes.get(alias);
        if (existingNode) {
            existingNode.textContent = cssRule;
            return alias;
        }
        // Never append <style> inside <style id="af-dynamic-fonts"> — insert rules into its sheet directly
        if (!isUpdate && dynStyle?.sheet) {
            try {
                for (const r of cssRules) dynStyle.sheet.insertRule(r, dynStyle.sheet.cssRules.length);
                return alias;
            } catch {}
        }
        const node = document.createElement("style");
        node.textContent = cssRule;
        document.head.appendChild(node);
        state.fontStyleNodes.set(alias, node);
        return alias;
    }

    // Viewport-only batched card font loader (prevents Skia decode freezes & skips corrupt/giant preview files on cards)
    const PREVIEW_MIN_BYTES = 512;
    const PREVIEW_MAX_BYTES = 512 * 1024;
    const previewFileSizeCache = new Map();
    const cardFontQueue = [];
    let cardFontFlushScheduled = false;
    let cardFontObserver = null;

    function isPreviewUrlBlockedForCard(urlOrPath) {
        if (!urlOrPath) return false;
        const size = previewFileSizeCache.get(urlOrPath);
        if (size === -2) return true; // unplayable WOFF2 header/table (K-08)
        if (typeof size !== "number" || size < 0) return false;
        return size < PREVIEW_MIN_BYTES || size > PREVIEW_MAX_BYTES;
    }

    async function flushCardFontQueue() {
        cardFontFlushScheduled = false;
        if (cardFontQueue.length === 0) return;
        const batch = cardFontQueue.splice(0, 4).filter((item) => item.spec.isConnected);
        if (batch.length > 0 && window.fontVault?.v8StatPreviewFiles) {
            const toStat = [];
            const seen = new Set();
            for (const item of batch) {
                if (item.url && !previewFileSizeCache.has(item.url) && !seen.has(item.url)) {
                    seen.add(item.url);
                    toStat.push(item.url);
                }
            }
            if (toStat.length > 0) {
                try {
                    const res = await window.fontVault.v8StatPreviewFiles(toStat);
                    if (res?.ok && res.sizes) {
                        for (const [k, v] of Object.entries(res.sizes)) {
                            previewFileSizeCache.set(k, v);
                        }
                    }
                } catch {}
            }
        }
        for (const item of batch) {
            if (!item.spec.isConnected || isPreviewUrlBlockedForCard(item.url)) continue;
            const alias = ensureFontFace(item.url, item.key, item.isVar);
            if (alias) item.spec.style.fontFamily = `"${alias}", sans-serif`;
        }
        if (cardFontQueue.length > 0 && !cardFontFlushScheduled) {
            cardFontFlushScheduled = true;
            requestAnimationFrame(flushCardFontQueue);
        }
    }

    function enqueueCardFont(spec, url, key, isVar) {
        if (!spec || !url) return;
        if (isPreviewUrlBlockedForCard(url)) return;
        cardFontQueue.push({ spec, url, key, isVar });
        if (!cardFontFlushScheduled) {
            cardFontFlushScheduled = true;
            requestAnimationFrame(flushCardFontQueue);
        }
    }

    function getCardFontObserver() {
        if (cardFontObserver || typeof IntersectionObserver === "undefined") return cardFontObserver;
        cardFontObserver = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (!entry.isIntersecting) continue;
                    const spec = entry.target;
                    cardFontObserver.unobserve(spec);
                    const url = spec.dataset.fontUrl;
                    const key = spec.dataset.fontKey;
                    const isVar = spec.dataset.fontVar === "1";
                    if (url) enqueueCardFont(spec, url, key, isVar);
                }
            },
            { rootMargin: "200px 0px", threshold: 0.01 }
        );
        return cardFontObserver;
    }

    function scheduleCardFontLoad(spec, url, key, isVar) {
        if (!spec || !url) return;
        const obs = getCardFontObserver();
        if (!obs) {
            enqueueCardFont(spec, url, key, isVar);
            return;
        }
        spec.dataset.fontUrl = url;
        spec.dataset.fontKey = key || "font";
        spec.dataset.fontVar = isVar ? "1" : "0";
        obs.observe(spec);
    }

    function getPrimaryPreviewUrl(fam) {
        if (!fam) return "";
        const isDownloaded = Boolean(fam.downloaded || fam.localVaultId || !fam.isSnapshotCatalog);
        if (isDownloaded && Array.isArray(fam.faces) && fam.faces.length > 0) {
            const varFace = fam.faces.find((f) => f.isVariable && f.file_path);
            if (varFace) return varFace.file_path;
            const regFace = fam.faces.find((f) => /regular|normal|roman/i.test(f.style || "") && f.file_path);
            if (regFace) return regFace.file_path;
            const anyFace = fam.faces.find((f) => f.file_path);
            if (anyFace) return anyFace.file_path;
        }
        if (fam.previewWoff2Url) return fam.previewWoff2Url;
        if (Array.isArray(fam.faces) && fam.faces.length > 0) {
            const pref = fam.faces.find((f) => /regular|normal|roman/i.test(f.style || "") && (f.file_path || f.previewUrl))
                || fam.faces.find((f) => f.file_path || f.previewUrl)
                || fam.faces[0];
            return pref?.file_path || pref?.previewUrl || "";
        }
        return "";
    }

    function pickBestFaceByWeight(faces, minW, maxW, targetW) {
        if (!Array.isArray(faces) || faces.length === 0) return null;
        let best = null;
        let bestItalic = true;
        let bestDist = Infinity;
        for (const fc of faces) {
            const fp = fc?.file_path || fc?.previewUrl;
            if (!fp || fc.isVariable) continue;
            const w = Number(fc.weightClass || fc.weight || 400);
            if (w < minW || w > maxW) continue;
            const isIt = /italic|oblique/i.test(`${fc.style || ""} ${fc.ps || ""} ${fp}`);
            const dist = Math.abs(w - targetW);
            if (!best || (bestItalic && !isIt) || (bestItalic === isIt && dist < bestDist)) {
                best = fc;
                bestItalic = isIt;
                bestDist = dist;
            }
        }
        return best;
    }

    function getPreviewSpecForWeight(fam, activeWeight = "") {
        const wMode = String(activeWeight || "").toLowerCase();
        const fallbackUrl = getPrimaryPreviewUrl(fam);
        if (!fam) {
            return { url: "", weightSlot: "r", fontWeight: "", fontVariationSettings: "", isVar: false };
        }
        const isDownloaded = Boolean(fam.downloaded || fam.localVaultId || !fam.isSnapshotCatalog);
        const faces = Array.isArray(fam.faces) ? fam.faces : [];
        const localVarFace = isDownloaded ? faces.find((fc) => fc?.isVariable && fc?.file_path) : null;

        if (wMode === "light") {
            if (isDownloaded) {
                const lf = pickBestFaceByWeight(faces, 1, 350, 300);
                if (lf?.file_path) {
                    return { url: lf.file_path, weightSlot: "l", fontWeight: "", fontVariationSettings: "", isVar: false };
                }
                if (localVarFace?.file_path) {
                    return { url: localVarFace.file_path, weightSlot: "l", fontWeight: "250", fontVariationSettings: '"wght" 250', isVar: true };
                }
            }
            if (fam.previewLightUrl) {
                return { url: fam.previewLightUrl, weightSlot: "l", fontWeight: "", fontVariationSettings: "", isVar: false };
            }
            const catLight = pickBestFaceByWeight(faces, 1, 350, 300);
            if (catLight) {
                return { url: catLight.file_path || catLight.previewUrl, weightSlot: "l", fontWeight: "", fontVariationSettings: "", isVar: false };
            }
            if (fam.isVariable) {
                return { url: fallbackUrl, weightSlot: "l", fontWeight: "250", fontVariationSettings: '"wght" 250', isVar: true };
            }
            return { url: fallbackUrl, weightSlot: "l", fontWeight: "", fontVariationSettings: "", isVar: false };
        }

        if (wMode === "regular") {
            if (isDownloaded) {
                const rf = pickBestFaceByWeight(faces, 360, 540, 400);
                if (rf?.file_path) {
                    return { url: rf.file_path, weightSlot: "r", fontWeight: "", fontVariationSettings: "", isVar: false };
                }
                if (localVarFace?.file_path) {
                    return { url: localVarFace.file_path, weightSlot: "r", fontWeight: "400", fontVariationSettings: '"wght" 400', isVar: true };
                }
            }
            return { url: fallbackUrl, weightSlot: "r", fontWeight: "", fontVariationSettings: "", isVar: Boolean(localVarFace) };
        }

        if (wMode === "heavy") {
            if (isDownloaded) {
                const bf = pickBestFaceByWeight(faces, 650, 1000, 750);
                if (bf?.file_path) {
                    return { url: bf.file_path, weightSlot: "b", fontWeight: "", fontVariationSettings: "", isVar: false };
                }
                if (localVarFace?.file_path) {
                    return { url: localVarFace.file_path, weightSlot: "b", fontWeight: "800", fontVariationSettings: '"wght" 800', isVar: true };
                }
            }
            if (fam.previewBoldUrl) {
                return { url: fam.previewBoldUrl, weightSlot: "b", fontWeight: "", fontVariationSettings: "", isVar: false };
            }
            const catBold = pickBestFaceByWeight(faces, 600, 1000, 700);
            if (catBold) {
                return { url: catBold.file_path || catBold.previewUrl, weightSlot: "b", fontWeight: "", fontVariationSettings: "", isVar: false };
            }
            if (fam.isVariable) {
                return { url: fallbackUrl, weightSlot: "b", fontWeight: "800", fontVariationSettings: '"wght" 800', isVar: true };
            }
            return { url: fallbackUrl, weightSlot: "b", fontWeight: "", fontVariationSettings: "", isVar: false };
        }

        return { url: fallbackUrl, weightSlot: "r", fontWeight: "", fontVariationSettings: "", isVar: Boolean(localVarFace || (fam.isVariable && !isDownloaded)) };
    }

    const DEAD_OR_BLOCKED_THUMB_RE = /fontsquirrel\.com|dafontfile\.org|elements-preview-images-0\.imgix\.net|blogger\.googleusercontent\.com|sun9-\d+\.userapi\.com|creativefabrica\.com\/wp-content\/uploads\/|unblast\.com/i;

    function getAllowedThumbs(fam) {
        if (!fam) return [];
        const out = [];
        const add = (u) => {
            if (!u) return;
            const s = String(u);
            if (/^https?:\/\//i.test(s)) {
                if (!DEAD_OR_BLOCKED_THUMB_RE.test(s)) out.push(s);
            } else if (/^file:\/\//i.test(s) && /\/poster_images_cache\//i.test(s)) {
                out.push(s);
            } else if (isTelegramFont(fam) && !/web_thumbnails|vault_snapshots|generated_thumbnails/i.test(s)) {
                out.push(s);
            }
        };
        const cachedUrls = state.posterCacheById.get(fam.id) || (fam.canonicalId ? state.posterCacheById.get(fam.canonicalId) : null);
        if (Array.isArray(cachedUrls)) cachedUrls.forEach(add);
        if (Array.isArray(fam.posterUrls)) fam.posterUrls.forEach(add);
        if (Array.isArray(fam.thumbnails)) fam.thumbnails.forEach(add);
        if (fam.posterPath) add(fam.posterPath);
        return [...new Set(out)];
    }

    function normalizeSearchText(str) {
        const s = String(str || "");
        if (!/[^\x00-\x7f]/.test(s)) return s.toLowerCase().replace(/\s+/g, " ").trim();
        return s
            .toLowerCase()
            .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
            .replace(/[أإآ]/g, "ا")
            .replace(/ة/g, "ه")
            .replace(/ى/g, "ي")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/\s+/g, " ")
            .trim();
    }

    function isJunkFamilyName(name) {
        const s = String(name || "").trim();
        if (!s) return true;
        return /^(updated|untitled|download|free\s*download|sample|demo)$/i.test(s);
    }

    function normalizeFoundryDisplay(raw) {
        let s = String(raw || "").trim();
        if (!s) return "";
        // Strip raw URL schemes / www prefixes so ugly URLs never appear on cards
        s = s.replace(/^https?:\/\/(www\.)?/i, "").replace(/^www\./i, "");
        if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(s) && !/\s/.test(s)) {
            s = s.split("/")[0].replace(/\.(com|net|org|io|co|me|design|studio|type|fonts)$/i, "");
        }
        return s.replace(/\/+$/, "").trim();
    }

    function isCleanFoundryName(raw) {
        const name = String(raw || "").trim();
        if (!name || name.length < 2 || name.length > 55) return false;
        if (/^(unknown|__designer__|designer)$/i.test(name)) return false;
        // Must start with a letter or digit (Latin, Arabic, or numeric studio name like 177Studio)
        if (!/^[A-Za-z0-9\u0600-\u06FF]/.test(name)) return false;
        // Reject emails, octal escapes, URLs/domains, conversation-like sentences, or release-title artifacts
        if (/\S+@\S+\.\S+|\\251|https?:\/\/|\bwww\./i.test(name)) return false;
        if (/\.(com|net|org|io|co|ru|ir|info|biz|me|shop|store|tv|cc|uk|de|fr)\b/i.test(name)) return false;
        // Reject dates ("23 Jun", "2024-01"), pure digits, style tokens ("160 Std"), hex tokens ("26A1"), or "2K22"
        if (/^\d{1,4}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(\s+\d{2,4})?$/i.test(name)) return false;
        if (/^\d{4}[-/.]\d{1,2}([-/.]\d{1,2})?$/.test(name)) return false;
        if (/^\d+$/.test(name)) return false;
        if (/^\d+\s*(std|pro|lt|pt|px|ot|tt|regular|bold|italic|light|medium|black|thin|vf)$/i.test(name)) return false;
        if (/^\d+[a-f]\d+$/i.test(name) || /^\d[kK]\d{2}$/.test(name)) return false;
        // Reject lowercase glued numeric-prefix spam ("10fourdesigngroup") while keeping "29LT", "7NTypes", "177Studio", "3Type"
        if (/^\d{2,}[a-z]{6,}$/.test(name)) return false;
        if (name.split(/\s+/).length >= 6) return false;
        if (/[?!|[\]{}]|\.\.\.|:\s/.test(name) || /^["'`]/.test(name)) return false;
        if (/\b(complete\s+family|upgrade|ver\.?\s*\d|beta\s*v?\d|a\s+big\s+pile|gift\s+for|thank\s+you|please|anyone|looking\s+for|help\s+me|free\s+for|pro\s+family|\d+x\s|ttf|otf|woff|font\s*\/|шрифт|download|free\s*font|updated|click\s+here|buy\s+now|all\s+rights|some\s+rights\s+reserved|rights\s+reserved|personal\s+use|demo\s+only|trial\s+only|font\s+by|noname\s*\/)\b/i.test(name)) {
            return false;
        }
        return true;
    }

    function getFoundryMonogram(name) {
        const clean = String(name || "").replace(/^[^A-Za-z0-9\u0600-\u06FF]+/, "").trim();
        return (clean.charAt(0) || "F").toUpperCase();
    }

    function buildInstantFontOverview(fam) {
        if (!fam) return "";
        const bits = [];
        const cats = (fam.categories || []).slice(0, 2).join(" / ");
        const styleDesc = cats ? `${cats.toLowerCase()} typeface` : "typeface";
        const byWho = fam.designer
            ? `designed by ${fam.designer}${fam.foundry && fam.foundry !== fam.designer ? ` and published by ${fam.foundry}` : ""}`
            : fam.foundry
              ? `published by ${fam.foundry}`
              : "";
        bits.push(`${fam.family} is a ${styleDesc}${byWho ? ` ${byWho}` : ""}.`);

        const stCount = fam.isVariable
            ? Math.max(fam.stylesCount || 1, Array.isArray(fam.faces) ? fam.faces.length : 0)
            : ((Array.isArray(fam.faces) && fam.faces.length > 0) ? fam.faces.length : (fam.stylesCount || 1));
        const wMin = fam.weightMin || 400;
        const wMax = fam.weightMax || wMin;
        const weightLine = wMax > wMin ? `spanning weights ${wMin}–${wMax}` : `at weight ${wMin}`;
        bits.push(
            `The family includes ${stCount} ${stCount === 1 ? "style" : "styles"} ${weightLine}${fam.isVariable ? " with variable font axis support" : ""}${fam.hasItalic ? " and matching italics" : ""}.`
        );

        const langs = Array.isArray(fam.languages) ? fam.languages.slice(0, 6) : [];
        if (langs.length > 0) {
            bits.push(`Language coverage includes ${langs.join(", ")}${fam.languages.length > 6 ? ` and ${fam.languages.length - 6} more` : ""}.`);
        }

        const tags = Array.isArray(fam.tags) ? fam.tags.slice(0, 5) : [];
        if (tags.length > 0) {
            bits.push(`Recommended for ${tags.join(", ")}.`);
        }
        return bits.join(" ");
    }

    function isActivated(fam) {
        if (!fam) return false;
        const nameKey = String(fam.family || "").toLowerCase();
        const rec = state.activationMap[nameKey];
        return Boolean(rec && rec.activePostscripts && rec.activePostscripts.length > 0);
    }

    function findFamily(id) {
        if (!id) return null;
        return state.localById.get(id) || state.v8ById.get(id) || state.v8ById.get(`v8_${id}`) || state.families.find((f) => f.id === id) || null;
    }

    // ==================== VIEWPORT-ONLY LAZY POSTER QUEUE ====================
    const posterQueue = {
        checked: new Set(),
        emptyAt: new Map(),
        queued: new Set(),
        queue: [],
        inFlight: 0,
        maxInFlight: 6,
        observer: null,
    };

    function revealPosterImg(img) {
        if (!img) return;
        if (img.complete && img.naturalWidth > 0) {
            img.style.visibility = "visible";
        }
    }

    function getObserver() {
        if (posterQueue.observer || typeof IntersectionObserver === "undefined") return posterQueue.observer;
        posterQueue.observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (!entry.isIntersecting) continue;
                    const el = entry.target;
                    const fid = el.dataset.fid;
                    posterQueue.observer.unobserve(el);
                    if (fid) enqueuePosterFetch(fid, false);
                }
            },
            { rootMargin: "900px 900px", threshold: 0.01 }
        );
        return posterQueue.observer;
    }

    function observeForPosters(el, fid) {
        if (!el || !fid || !window.fontVault?.v8FetchFontPosters) return;
        const obs = getObserver();
        if (obs) obs.observe(el);
    }

    function applyPostersToVisibleCards(fid, urls) {
        const esc = CSS.escape(fid);
        document.querySelectorAll(`[data-fid="${esc}"]`).forEach((card) => {
            // MyFonts-style horizontal poster strip ABOVE specimen in List mode
            if (state.viewMode === "list" && card.classList.contains("af-font-card")) {
                let strip = card.querySelector(".af-list-thumbs-strip");
                if (!strip) {
                    strip = document.createElement("div");
                    strip.className = "af-list-thumbs-strip";
                    card.insertBefore(strip, card.firstChild);
                }
                strip.innerHTML = "";
                urls.slice(0, 5).forEach((u) => {
                    const im = document.createElement("img");
                    im.decoding = "async";
                    im.style.visibility = "hidden";
                    im.onload = () => { im.style.visibility = "visible"; };
                    im.onerror = () => im.remove();
                    im.src = toFileUrl(u);
                    revealPosterImg(im);
                    strip.appendChild(im);
                });
                return;
            }

            const stage = card.querySelector(".af-fc-stage, .af-shelf-stage");
            if (!stage) return;
            if ((!state.showImages || stage.dataset.forceSpecimen === "1") && stage.classList.contains("af-fc-stage")) return;
            const prevImg = stage.querySelector("img");
            if (prevImg) prevImg.remove();
            const spec = stage.querySelector(".af-fc-specimen");
            const img = document.createElement("img");
            img.decoding = "async";
            img.style.background = "var(--bg)";
            img.style.visibility = "hidden";
            img.onload = () => { img.style.visibility = "visible"; };
            // Slide 0..N-1 are posters; last slide (index === urls.length) is the live text specimen
            let slide = 0;
            const totalSlides = urls.length + 1;
            const updateSlide = () => {
                if (slide < urls.length) {
                    img.style.display = "block";
                    img.src = toFileUrl(urls[slide]);
                    revealPosterImg(img);
                    if (spec) spec.style.display = "none";
                } else {
                    img.style.display = "none";
                    if (spec) spec.style.display = "";
                }
            };
            img.onerror = () => {
                slide++;
                if (slide < urls.length) img.src = toFileUrl(urls[slide]);
                else {
                    img.style.display = "none";
                    if (spec) spec.style.display = "";
                }
            };
            updateSlide();
            stage.insertBefore(img, stage.firstChild);
            stage.classList.add("has-img");

            if (stage.classList.contains("af-fc-stage")) {
                stage.querySelectorAll(".af-fc-arrow").forEach((b) => b.remove());
                const prev = document.createElement("button");
                prev.type = "button";
                prev.className = "af-fc-arrow prev";
                prev.textContent = "‹";
                prev.onclick = (ev) => {
                    ev.stopPropagation();
                    slide = (slide - 1 + totalSlides) % totalSlides;
                    updateSlide();
                };
                const next = document.createElement("button");
                next.type = "button";
                next.className = "af-fc-arrow next";
                next.textContent = "›";
                next.onclick = (ev) => {
                    ev.stopPropagation();
                    slide = (slide + 1) % totalSlides;
                    updateSlide();
                };
                stage.appendChild(prev);
                stage.appendChild(next);
            }
        });

        if (state.currentFamily && (state.currentFamily.id === fid || state.currentFamily.canonicalId === fid)) {
            renderFamilyPosters(state.currentFamily);
        }
    }

    function drainPosterQueue() {
        while (posterQueue.inFlight < posterQueue.maxInFlight && posterQueue.queue.length > 0) {
            const fid = posterQueue.queue.shift();
            posterQueue.queued.delete(fid);
            if (posterQueue.checked.has(fid)) continue;
            const fam = findFamily(fid);
            if (!fam || isIconFont(fam) || isTelegramFont(fam)) continue;
            posterQueue.checked.add(fid);
            posterQueue.inFlight++;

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
                    const cleanUrls = Array.isArray(res?.urls)
                        ? res.urls.filter((u) => u && !DEAD_OR_BLOCKED_THUMB_RE.test(String(u)))
                        : [];
                    if (res?.ok && cleanUrls.length > 0) {
                        posterQueue.emptyAt.delete(fid);
                        state.posterCacheById.set(fid, cleanUrls);
                        if (fam.canonicalId) state.posterCacheById.set(fam.canonicalId, cleanUrls);
                        fam.posterUrls = cleanUrls;
                        applyPostersToVisibleCards(fid, cleanUrls);
                    } else {
                        posterQueue.checked.delete(fid);
                        posterQueue.emptyAt.set(fid, Date.now());
                    }
                })
                .catch(() => {
                    posterQueue.checked.delete(fid);
                    posterQueue.emptyAt.set(fid, Date.now());
                })
                .finally(() => {
                    posterQueue.inFlight = Math.max(0, posterQueue.inFlight - 1);
                    drainPosterQueue();
                });
        }
    }

    function enqueuePosterFetch(fid, priority = false) {
        if (!fid || !window.fontVault?.v8FetchFontPosters) return;
        if (posterQueue.checked.has(fid) || posterQueue.queued.has(fid)) return;
        if (!priority) {
            const lastEmpty = posterQueue.emptyAt.get(fid) || 0;
            if (lastEmpty > 0 && Date.now() - lastEmpty < 60000) return;
        }
        const fam = findFamily(fid);
        if (!fam || isIconFont(fam) || isTelegramFont(fam)) return;
        if (getAllowedThumbs(fam).length >= 2) {
            posterQueue.checked.add(fid);
            return;
        }
        posterQueue.queued.add(fid);
        if (priority) posterQueue.queue.unshift(fid);
        else {
            posterQueue.queue.push(fid);
            if (posterQueue.queue.length > 80) {
                const drop = posterQueue.queue.shift();
                if (drop) posterQueue.queued.delete(drop);
            }
        }
        drainPosterQueue();
    }

    // ==================== ROUTING ====================
    function getScrollContainerForRoute(route) {
        if (route === "browse") return document.querySelector(".af-browse-main");
        return $(`page-${route}`);
    }

    function navigate(route, opts = {}) {
        perfMark("route:switch:start");
        const valid = ["home", "browse", "packs", "foundries", "recommendations", "about", "family", "pack", "foundry"];
        if (!valid.includes(route)) route = "browse";
        if (route === "family" && state.route !== "family") {
            const curScroller = getScrollContainerForRoute(state.route);
            state.prevView = {
                route: state.route,
                scrollTop: curScroller ? curScroller.scrollTop : 0,
                pack: state.activePack || null,
                packIdx: state.activePackIdx || 0,
                foundry: state.activeFoundry || "",
            };
        }
        if (route !== "family" && route !== "pack" && route !== "foundry") state.prevRoute = route;
        if (state.route === "family" && route !== "family") {
            try { window.KhototiFeatures?.opentypeLab?.cleanup?.(); } catch {}
        }
        state.route = route;

        document.querySelectorAll(".af-page").forEach((el) => el.classList.add("hidden"));
        $(`page-${route}`)?.classList.remove("hidden");

        const navKey = route === "family"
            ? (opts.fromGlobal && state.prevRoute === "recommendations" ? "browse" : state.prevRoute)
            : route === "pack" ? "packs" : route === "foundry" ? "foundries" : route;
        document.querySelectorAll(".af-nav-link").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.route === navKey);
        });

        const skipBrowseRerender =
            route === "browse" && opts.fromBack && ($("af-browse-cards")?.children?.length || 0) > 0;
        if (route === "home" && !opts.fromBack) renderHomePage();
        if (route === "browse" && !skipBrowseRerender) renderBrowsePage();
        if (route === "packs" && !opts.fromBack) renderPacksPage();
        if (route === "foundries" && !opts.fromBack) renderFoundriesPage();
        if (route === "recommendations") {
            if (opts.recMode) state.recMode = opts.recMode;
            renderRecommendationsPage();
        }
        if (route === "about" && !opts.fromBack) renderVaultPage();
        if (route === "pack" && opts.pack) openPackPage(opts.pack, opts.idx || 0);
        if (route === "foundry" && opts.foundry) openFoundryPage(opts.foundry);
        if (route === "family" && opts.family) openFamilyPage(opts.family);
        perfMark("route:switch:end");
        perfMeasure(`route:switch:${route}`, "route:switch:start", "route:switch:end");

        if (opts.restoreScroll != null) {
            const targetScroll = Number(opts.restoreScroll) || 0;
            requestAnimationFrame(() => {
                const scroller = getScrollContainerForRoute(route);
                if (scroller) scroller.scrollTop = targetScroll;
            });
        }
    }

    // ==================== CARD BUILDERS ====================
    function buildFontCard(fam, { compact = false, inVault = false, forceSpecimen = false, forceArabicSpecimen = false } = {}) {
        const card = document.createElement("div");
        card.className = "af-font-card";
        card.dataset.fid = fam.id;
        card.addEventListener("click", () => navigate("family", { family: fam }));

        const pvSpec = getPreviewSpecForWeight(fam, state.weight);
        const effectiveSample = (forceArabicSpecimen && fam.supports_arabic && !(state.samplePreset === "custom" && hasArabic(state.sampleText)))
            ? DEFAULT_ARABIC_SPECIMEN
            : state.sampleText;
        const specimen = getSpecimenTextAndDir(fam, effectiveSample);
        const thumbs = (!forceSpecimen && state.showImages) ? getAllowedThumbs(fam) : [];
        const isList = state.viewMode === "list";

        // MyFonts-style horizontal poster strip ABOVE specimen in List mode
        if (isList && thumbs.length > 0) {
            const strip = document.createElement("div");
            strip.className = "af-list-thumbs-strip";
            thumbs.slice(0, 5).forEach((u) => {
                const im = document.createElement("img");
                im.decoding = "async";
                im.style.visibility = "hidden";
                im.onload = () => { im.style.visibility = "visible"; };
                im.onerror = () => im.remove();
                im.src = toFileUrl(u);
                revealPosterImg(im);
                strip.appendChild(im);
            });
            card.appendChild(strip);
        }

        const stage = document.createElement("div");
        stage.className = "af-fc-stage" + (!isList && thumbs.length > 0 ? " has-img" : "");
        if (forceSpecimen) stage.dataset.forceSpecimen = "1";

        // Live specimen sits underneath posters and serves as the LAST carousel slide
        const spec = document.createElement("div");
        spec.className = "af-fc-specimen";
        const fontKey = makeFontFaceKey(fam.canonicalId || fam.id, pvSpec.weightSlot);
        const knownAlias = `AFFont_${fontKey}`;
        spec.dataset.fid = fam.id;
        spec.dataset.weightSlot = pvSpec.weightSlot;
        spec.dataset.fontUrl = pvSpec.url || "";
        if (pvSpec.fontWeight) spec.style.fontWeight = pvSpec.fontWeight;
        if (pvSpec.fontVariationSettings) spec.style.fontVariationSettings = pvSpec.fontVariationSettings;
        if (pvSpec.url && state.registeredFonts.get(knownAlias) === toFileUrl(pvSpec.url) && !isPreviewUrlBlockedForCard(pvSpec.url)) {
            spec.style.fontFamily = `"${knownAlias}", sans-serif`;
        } else if (pvSpec.url) {
            scheduleCardFontLoad(spec, pvSpec.url, fontKey, pvSpec.isVar);
        }
        spec.style.fontSize = `${state.fontSize}px`;
        spec.dir = specimen.dir;
        spec.textContent = specimen.text;
        stage.appendChild(spec);

        if (!isList && thumbs.length > 0) {
            const img = document.createElement("img");
            img.decoding = "async";
            img.style.background = "var(--bg)";
            img.style.visibility = "hidden";
            img.onload = () => { img.style.visibility = "visible"; };
            let slide = 0;
            const totalSlides = thumbs.length + 1;
            const updateSlide = () => {
                if (slide < thumbs.length) {
                    img.style.display = "block";
                    img.src = toFileUrl(thumbs[slide]);
                    revealPosterImg(img);
                    spec.style.display = "none";
                } else {
                    img.style.display = "none";
                    spec.style.display = "";
                }
            };
            img.onerror = () => {
                slide++;
                if (slide < thumbs.length) {
                    img.src = toFileUrl(thumbs[slide]);
                    revealPosterImg(img);
                } else {
                    img.style.display = "none";
                    spec.style.display = "";
                }
            };
            updateSlide();
            stage.insertBefore(img, spec);

            const prev = document.createElement("button");
            prev.type = "button";
            prev.className = "af-fc-arrow prev";
            prev.textContent = "‹";
            prev.onclick = (ev) => {
                ev.stopPropagation();
                slide = (slide - 1 + totalSlides) % totalSlides;
                updateSlide();
            };
            const next = document.createElement("button");
            next.type = "button";
            next.className = "af-fc-arrow next";
            next.textContent = "›";
            next.onclick = (ev) => {
                ev.stopPropagation();
                slide = (slide + 1) % totalSlides;
                updateSlide();
            };
            stage.appendChild(prev);
            stage.appendChild(next);
        }

        const meta = document.createElement("div");
        meta.className = "af-fc-meta";
        const metaLeft = document.createElement("div");
        const nameEl = document.createElement("div");
        nameEl.className = "af-fc-name";
        nameEl.textContent = fam.family;
        const fEl = document.createElement("div");
        fEl.className = "af-fc-foundry";
        const stylesN = fam.isVariable
            ? Math.max(fam.stylesCount || 1, Array.isArray(fam.faces) ? fam.faces.length : 0)
            : ((Array.isArray(fam.faces) && fam.faces.length > 0) ? fam.faces.length : (fam.stylesCount || 1));
        const cleanFoundry = normalizeFoundryDisplay(fam.foundry || "") || "Independent";
        fEl.textContent = `${cleanFoundry} · ${stylesN} ${stylesN === 1 ? "font" : "fonts"}`;
        fEl.title = fEl.textContent;
        metaLeft.appendChild(nameEl);
        metaLeft.appendChild(fEl);
        const chev = document.createElement("span");
        chev.className = "af-fc-chev";
        chev.textContent = "›";
        meta.appendChild(metaLeft);
        meta.appendChild(chev);

        const actions = document.createElement("div");
        actions.className = "af-fc-actions";
        const icons = document.createElement("div");
        icons.className = "af-fc-icons";
        const favBtn = document.createElement("button");
        favBtn.type = "button";
        const isFav = isFavorited(fam);
        favBtn.className = "af-icon-btn" + (isFav ? " is-fav" : "");
        favBtn.title = isFav ? "Remove favorite" : "Save to Favorites";
        favBtn.textContent = isFav ? "♥" : "♡";
        favBtn.onclick = (ev) => {
            ev.stopPropagation();
            const now = toggleFavorite(fam);
            favBtn.classList.toggle("is-fav", now);
            favBtn.textContent = now ? "♥" : "♡";
        };
        icons.appendChild(favBtn);

        const pinBtn = document.createElement("button");
        pinBtn.type = "button";
        const isPinned = Boolean(window.KhototiFeatures?.comparePair?.isPinned?.(fam.id));
        pinBtn.className = "kf-mini-btn kf-pin-btn" + (isPinned ? " active" : "");
        pinBtn.dataset.fid = fam.id;
        pinBtn.title = isPinned ? "Remove from Compare" : "Pin to Compare";
        pinBtn.textContent = "⇄";
        pinBtn.onclick = (ev) => {
            ev.stopPropagation();
            ev.preventDefault();
            window.KhototiFeatures?.comparePair?.togglePin?.(fam);
        };
        icons.appendChild(pinBtn);

        const colBtn = document.createElement("button");
        colBtn.type = "button";
        const colsForFam = window.KhototiFeatures?.collections?.getCollectionsForFont?.(fam.id) || [];
        const inCol = Array.isArray(colsForFam) && colsForFam.length > 0;
        colBtn.className = "kf-mini-btn kf-col-btn" + (inCol ? " is-in-collection active" : "");
        colBtn.dataset.fid = fam.id;
        colBtn.title = inCol
            ? `In ${colsForFam.length} ${colsForFam.length === 1 ? "project" : "projects"}`
            : "Add to Project Collection";
        colBtn.textContent = inCol ? "✓" : "+";
        colBtn.onclick = (ev) => {
            ev.stopPropagation();
            ev.preventDefault();
            window.KhototiFeatures?.collections?.openQuickAddPopover?.(fam, colBtn);
        };
        icons.appendChild(colBtn);

        const actBtn = document.createElement("button");
        actBtn.type = "button";
        const active = isActivated(fam);
        const isVaultOrLocal = Boolean(inVault || fam.localVaultId || fam.downloaded || !fam.isSnapshotCatalog);
        if (inVault) actBtn.dataset.inVault = "1";
        actBtn.className = "af-pill-outline" + (active ? " is-active" : "");
        actBtn.textContent = active ? "Active ✓" : (inVault ? "Activate" : (isVaultOrLocal ? "Add family" : "Download"));
        actBtn.onclick = async (ev) => {
            ev.stopPropagation();
            await toggleActivateFamily(fam, actBtn);
        };

        actions.appendChild(icons);
        actions.appendChild(actBtn);

        const footer = document.createElement("div");
        footer.className = "af-fc-footer";
        footer.appendChild(meta);
        if (!compact) footer.appendChild(actions);

        card.appendChild(stage);
        card.appendChild(footer);

        observeForPosters(card, fam.id);
        return card;
    }

    async function toggleActivateFamily(fam, btn) {
        if (!fam) return;
        const active = isActivated(fam);
        const targetLocalId = fam.localVaultId || (fam.isSnapshotCatalog ? null : fam.id);

        if (active && targetLocalId) {
            btn.disabled = true;
            const res = await window.fontVault.deactivateFont(targetLocalId);
            btn.disabled = false;
            if (res?.ok) {
                if (res.activationMap) state.activationMap = res.activationMap;
                btn.classList.remove("is-active");
                btn.textContent = btn.dataset.inVault === "1" ? "Activate" : "Add family";
                updateHeaderActiveBadge();
                toast(`Deactivated ${fam.family}`);
            }
            return;
        }

        if (targetLocalId) {
            btn.disabled = true;
            const res = await window.fontVault.activateFont(targetLocalId);
            btn.disabled = false;
            if (res?.ok) {
                if (res.activationMap) state.activationMap = res.activationMap;
                btn.classList.add("is-active");
                btn.textContent = "Active ✓";
                updateHeaderActiveBadge();
                toast(`Activated ${fam.family} in Adobe Creative Cloud`);
            } else {
                toast(res?.error || "Activation failed");
            }
            return;
        }

        if (fam.isSnapshotCatalog && window.fontVault.v8DownloadMirror) {
            const orig = btn.textContent;
            btn.disabled = true;
            btn.textContent = "Downloading…";
            const res = await window.fontVault.v8DownloadMirror({
                familyId: fam.canonicalId || fam.id,
                activateAfter: true,
            });
            btn.disabled = false;
            if (res?.ok) {
                fam.downloaded = true;
                fam.localVaultId = res.vaultFamilyId || fam.localVaultId;
                if (res.activationMap) state.activationMap = res.activationMap;
                btn.classList.add("is-active");
                btn.textContent = "Active ✓";
                updateHeaderActiveBadge();
                const mirrorNote = res.switchedMirror && res.mirrorUsed
                    ? ` (mirror: ${res.mirrorUsed.label || res.mirrorUsed.source})`
                    : "";
                toast(`Downloaded & activated ${fam.family}${mirrorNote}`);
            } else if (res?.externalOnly && res?.externalUrl) {
                btn.textContent = orig;
                window.fontVault.openExternalUrl(res.externalUrl);
                const hint = res.passwordHint ? ` (password: ${res.passwordHint})` : "";
                toast(`Opening ${res.mirror?.label || "source page"} in browser…${hint}`);
            } else {
                btn.textContent = orig;
                toast(res?.error || "No downloadable mirror available");
            }
        }
    }

    async function activateFamilyEnsure(fam) {
        if (!fam) return false;
        if (isActivated(fam)) return true;

        const targetLocalId = fam.localVaultId || (fam.isSnapshotCatalog ? null : fam.id);
        const syncCardButtons = () => {
            if (!fam.id) return;
            document.querySelectorAll(`.af-font-card[data-fid="${CSS.escape(fam.id)}"] .af-pill-outline`).forEach((b) => {
                if (b.textContent === "Add family" || b.textContent === "Activate" || b.textContent === "Download" || b.textContent === "Downloading…") {
                    b.classList.add("is-active");
                    b.textContent = "Active ✓";
                }
            });
        };

        if (targetLocalId) {
            const res = await window.fontVault.activateFont(targetLocalId);
            if (res?.ok) {
                if (res.activationMap) state.activationMap = res.activationMap;
                updateHeaderActiveBadge();
                syncCardButtons();
                toast(`Activated ${fam.family} in Adobe Creative Cloud`);
                return true;
            }
            toast(res?.error || "Activation failed");
            return false;
        }

        if (fam.isSnapshotCatalog && window.fontVault.v8DownloadMirror) {
            const res = await window.fontVault.v8DownloadMirror({
                familyId: fam.canonicalId || fam.id,
                activateAfter: true,
            });
            if (res?.ok) {
                fam.downloaded = true;
                fam.localVaultId = res.vaultFamilyId || fam.localVaultId;
                if (res.activationMap) state.activationMap = res.activationMap;
                updateHeaderActiveBadge();
                syncCardButtons();
                toast(`Downloaded & activated ${fam.family}`);
                return true;
            }
            toast(res?.error || "No downloadable mirror available");
            return false;
        }

        return isActivated(fam);
    }

    function syncCollectionMembershipBadges() {
        const colApi = window.KhototiFeatures?.collections;
        if (!colApi?.getCollectionsForFont) return;
        document.querySelectorAll(".kf-col-btn[data-fid]").forEach((btn) => {
            const cols = colApi.getCollectionsForFont(btn.dataset.fid) || [];
            const inCol = Array.isArray(cols) && cols.length > 0;
            btn.classList.toggle("is-in-collection", inCol);
            btn.classList.toggle("active", inCol);
            btn.textContent = inCol ? "✓" : "+";
            btn.title = inCol
                ? `In ${cols.length} ${cols.length === 1 ? "project" : "projects"}`
                : "Add to Project Collection";
        });
        const famColBtn = $("af-fam-col-btn");
        if (famColBtn && state.currentFamily) {
            const cols = colApi.getCollectionsForFont(state.currentFamily.id) || [];
            const inCol = Array.isArray(cols) && cols.length > 0;
            famColBtn.classList.toggle("is-in-collection", inCol);
            famColBtn.classList.toggle("is-fav", inCol);
            famColBtn.textContent = inCol ? `✓ Project (${cols.length})` : "+ Project";
        }
    }

    async function syncTopNavStudioBadges() {
        const pinCountEl = $("nav-compare-count");
        if (pinCountEl) {
            const pinned = window.KhototiFeatures?.comparePair?.getPinned?.() || [];
            const n = Array.isArray(pinned) ? pinned.length : 0;
            pinCountEl.textContent = String(n);
            pinCountEl.classList.toggle("hidden", n === 0);
        }
        const projCountEl = $("nav-projects-count");
        if (projCountEl) {
            let n = Array.isArray(state.collections) ? state.collections.length : 0;
            if (window.fontVault?.v9ListCollections) {
                try {
                    const res = await window.fontVault.v9ListCollections();
                    if (res?.ok && Array.isArray(res.collections)) {
                        state.collections = res.collections;
                        n = res.collections.length;
                    }
                } catch {}
            }
            projCountEl.textContent = String(n);
            projCountEl.classList.toggle("hidden", n === 0);
        }
    }

    function updateHeaderActiveBadge() {
        const count = Object.keys(state.activationMap || {}).length;
        const dot = $("af-active-pill-dot");
        const txt = $("af-active-pill-text");
        const ddMeta = $("af-dd-active-count");
        if (dot) dot.classList.toggle("hidden", count === 0);
        if (txt) txt.textContent = count > 0 ? `${count} Active` : "Menu";
        if (ddMeta) ddMeta.textContent = `${count} Active in Adobe`;
    }

    // ==================== ROUTE 1: HOME / DISCOVER ====================
    function renderHomePage() {
        const host = $("af-home-shelves");
        if (!host) return;
        host.innerHTML = "";
        const shelves = state.discover?.popularity?.shelves || state.discover?.shelves || {};
        const defs = [
            { key: "trendingGlobal", title: "Trending now", sub: "Trending and recently released typefaces", sort: "trending" },
            { key: "popularOverall", title: "Most popular", sub: "Globally recognized icons and web workhorses", sort: "popular" },
            { key: "trendingArabic", title: "Trending Arabic", sub: "Contemporary Arabic calligraphy and editorial families", sort: "trending" },
            { key: "popularArabic", title: "Top Arabic", sub: "Highest-ranked Arabic typefaces across the catalog", sort: "popular" },
            { key: "serifEditorial", title: "Editorial serifs", sub: "Expressive text and display serifs for books and magazines", sort: "featured" },
            { key: "displayHeadlines", title: "Display headlines", sub: "High-impact letterforms for titles and posters", sort: "featured" },
            { key: "sansSerif", title: "Sans serif essentials", sub: "Clean geometric and grotesque workhorses", sort: "featured" },
            { key: "variableFonts", title: "Variable fonts", sub: "Flexible weight and width axes for modern layouts", sort: "featured" },
        ];
        for (const def of defs) {
            const ids = Array.isArray(shelves[def.key]) ? shelves[def.key] : [];
            const fams = ids
                .map((cid) => state.v8ById.get(`v8_${cid}`) || state.v8ById.get(cid))
                .filter((f) => f && !isJunkFamilyName(f.family))
                .slice(0, 16);
            if (fams.length === 0) continue;

            const sec = document.createElement("div");
            sec.className = "af-shelf";
            const head = document.createElement("div");
            head.className = "af-shelf-head";
            head.innerHTML = `<div><h2 class="af-shelf-title">${def.title}</h2><p class="af-shelf-sub">${def.sub}</p></div>`;

            const headRight = document.createElement("div");
            headRight.className = "af-shelf-head-right";

            const moreBtn = document.createElement("button");
            moreBtn.type = "button";
            moreBtn.className = "af-pill-outline";
            moreBtn.textContent = "View more";
            moreBtn.onclick = () => {
                clearAllFilters();
                state.sort = def.sort || "featured";
                if ($("af-sort")) $("af-sort").value = state.sort;
                if (def.key === "trendingArabic" || def.key === "popularArabic") {
                    state.language = "AR";
                    if ($("flt-language")) $("flt-language").value = "AR";
                    syncSamplePresetForLanguage();
                }
                if (def.key === "variableFonts") state.techVar = true;
                if (def.key === "sansSerif") state.classes.add("Sans Serif");
                if (def.key === "serifEditorial") state.classes.add("Serif");
                if (def.key === "displayHeadlines") state.classes.add("Display");
                syncFilterButtons();
                navigate("browse");
            };

            const row = document.createElement("div");
            row.className = "af-shelf-row";

            const arrows = document.createElement("div");
            arrows.className = "af-scroll-arrows";
            const prevBtn = document.createElement("button");
            prevBtn.type = "button";
            prevBtn.className = "af-circle-arrow";
            prevBtn.textContent = "‹";
            prevBtn.setAttribute("aria-label", `Scroll ${def.title} left`);
            prevBtn.onclick = () => {
                row.scrollBy({ left: -Math.max(320, Math.round(row.clientWidth * 0.78)), behavior: "smooth" });
            };
            const nextBtn = document.createElement("button");
            nextBtn.type = "button";
            nextBtn.className = "af-circle-arrow";
            nextBtn.textContent = "›";
            nextBtn.setAttribute("aria-label", `Scroll ${def.title} right`);
            nextBtn.onclick = () => {
                row.scrollBy({ left: Math.max(320, Math.round(row.clientWidth * 0.78)), behavior: "smooth" });
            };
            arrows.appendChild(prevBtn);
            arrows.appendChild(nextBtn);

            headRight.appendChild(moreBtn);
            headRight.appendChild(arrows);
            head.appendChild(headRight);

            for (const f of fams) {
                const c = document.createElement("div");
                c.className = "af-shelf-card";
                c.dataset.fid = f.id;
                c.onclick = () => navigate("family", { family: f });

                const stage = document.createElement("div");
                stage.className = "af-shelf-stage";
                const sp = document.createElement("div");
                sp.className = "af-shelf-spec";
                const pUrl = getPrimaryPreviewUrl(f);
                const alias = ensureFontFace(pUrl, f.canonicalId || f.id, f.isVariable);
                if (alias) sp.style.fontFamily = `"${alias}", sans-serif`;
                if (f.supports_arabic) sp.dir = "rtl";
                sp.textContent = f.family;
                stage.appendChild(sp);
                const thumbs = getAllowedThumbs(f);
                if (thumbs.length > 0) {
                    const img = document.createElement("img");
                    img.src = toFileUrl(thumbs[0]);
                    img.loading = "lazy";
                    img.onerror = () => img.remove();
                    stage.insertBefore(img, sp);
                } else {
                    enqueuePosterFetch(f.id, true);
                }

                const foot = document.createElement("div");
                foot.className = "af-shelf-foot";
                foot.innerHTML = `<div style="min-width:0"><div class="af-shelf-name">${f.family}</div><div class="af-shelf-foundry">${f.foundry || "Independent"}</div></div><span class="af-shelf-view">View family</span>`;
                c.appendChild(stage);
                c.appendChild(foot);
                row.appendChild(c);
                observeForPosters(c, f.id);
            }

            sec.appendChild(head);
            sec.appendChild(row);
            host.appendChild(sec);
        }
    }

    // ==================== ROUTE 2: BROWSE ALL ====================
    function getFilteredFamilies() {
        const q = normalizeSearchText(state.search);
        const qSyn = q ? SEARCH_SYNONYM_MAP[q] : null;
        const queryRequestsIcons = Boolean(
            qSyn && Array.isArray(qSyn.categories) && qSyn.categories.includes("Symbol & Icon")
        );
        const packsList = state.discover?.popularity?.packs || state.discover?.packs || [];
        const pack = state.packId ? packsList.find((p) => p.id === state.packId) : null;
        const packSet = pack ? new Set(pack.fontIds || []) : null;
        const excludeArabicInDefault = Boolean(
            state.language === "ALL" &&
            !q &&
            state.arStyles.size === 0 &&
            state.arTech.size === 0 &&
            !pack &&
            !state.collectionId &&
            !state.foundry &&
            !state.favoritesOnly &&
            !state.activeOnly
        );
        const useArabicScores = Boolean(
            state.language === "AR" ||
            state.language === "AR/EN" ||
            state.arStyles.size > 0 ||
            state.arTech.size > 0 ||
            (pack && pack.script === "arabic")
        );

        const out = state.families.filter((f) => {
            if (isJunkFamilyName(f.family)) return false;
            const isIcon = isIconFont(f);
            if (state.iconsOnly) {
                if (!isIcon) return false;
            } else if (isIcon && !queryRequestsIcons) {
                return false;
            }
            if (state.favoritesOnly && !isFavorited(f)) return false;
            if (state.activeOnly && !isActivated(f)) return false;
            if (packSet && !packSet.has(f.canonicalId) && !packSet.has(f.slug)) return false;
            if (state.collectionFamilyIds) {
                const colSet = state.collectionFamilyIds;
                const hit =
                    colSet.has(String(f.id)) ||
                    (f.canonicalId && (colSet.has(String(f.canonicalId)) || colSet.has(`v8_${f.canonicalId}`))) ||
                    (f.localVaultId && colSet.has(String(f.localVaultId)));
                if (!hit) return false;
            }

            if (excludeArabicInDefault && (f.supports_arabic || (Array.isArray(f.arStyles) && f.arStyles.length > 0))) return false;

            if (state.language === "AR" && !f.supports_arabic) return false;
            if (state.language === "AR/EN" && f.script !== "AR/EN") return false;
            if (state.language === "EN" && f.script !== "EN" && f.script !== "AR/EN") return false;

            if (state.foundry && String(f.foundry || "").toLowerCase() !== state.foundry.toLowerCase()) return false;
            if (state.techVar && !f.isVariable) return false;
            if (state.techColor && !f.isColor) return false;
            if (state.italic === "yes" && !f.hasItalic) return false;
            if (state.italic === "no" && f.hasItalic) return false;
            if (state.capsonly === "caps" && !f.capsOnly) return false;
            if (state.capsonly === "std" && f.capsOnly) return false;

            if (state.stylescount === "1-3" && (f.stylesCount || 1) > 3) return false;
            if (state.stylescount === "4-10" && ((f.stylesCount || 1) < 4 || (f.stylesCount || 1) > 10)) return false;
            if (state.stylescount === "11+" && (f.stylesCount || 1) < 11) return false;

            if (state.weight === "light" && (f.weightMin || 400) > 300) return false;
            if (state.weight === "regular" && ((f.weightMin || 400) > 500 || (f.weightMax || 400) < 400)) return false;
            if (state.weight === "heavy" && (f.weightMax || 400) < 700) return false;

            if (state.width) {
                const wTarget = Number(state.width);
                const wMin = Number(f.widthMin || 2);
                const wMax = Number(f.widthMax || wMin);
                if (wTarget < wMin || wTarget > wMax) return false;
            }
            if (state.contrast && String(f.contrast || 0) !== state.contrast) return false;

            if (state.xheight) {
                const xhBucket = getXHeightBucket(f);
                if (state.xheight === "low" && xhBucket !== 1) return false;
                if (state.xheight === "mid" && xhBucket !== 2) return false;
                if (state.xheight === "high" && xhBucket !== 3) return false;
            }

            if (state.classes.size > 0) {
                let ok = false;
                for (const cls of state.classes) {
                    const canonCls = CATEGORY_ALIAS_MAP[String(cls || "").toLowerCase()] || cls;
                    if (f.catSet?.has(canonCls) || f.catSet?.has(cls)) {
                        ok = true;
                        break;
                    }
                }
                if (!ok) return false;
            }
            if (state.features.size > 0) {
                for (const fe of state.features) {
                    if (!f.featSet?.has(fe)) return false;
                }
            }
            if (state.arStyles.size > 0) {
                if (!f.supports_arabic) return false;
                let ok = false;
                for (const st of state.arStyles) {
                    if (f.arSet?.has(st)) {
                        ok = true;
                        break;
                    }
                }
                if (!ok) return false;
            }
            if (state.arTech.size > 0) {
                if (!f.supports_arabic) return false;
                for (const tf of state.arTech) {
                    if (!f.arTechSet?.has(tf)) return false;
                }
            }
            if (state.subStyles.size > 0) {
                if (!f.subStyle || !state.subStyles.has(f.subStyle)) return false;
            }
            if (state.tags.size > 0) {
                for (const tg of state.tags) {
                    if (!f.tagSet?.has(tg)) return false;
                }
            }
            if (q) {
                const hay = f._search || normalizeSearchText(`${f.family} ${f.foundry || ""} ${(f.tags || []).join(" ")} ${f.subStyle || ""}`);
                if (!hay.includes(q) && !matchesSearchSynonym(f, qSyn)) return false;
            }
            return true;
        });

        if (state.sort === "name") out.sort((a, b) => String(a.family).localeCompare(String(b.family)));
        else if (state.sort === "newest") out.sort((a, b) => {
            const ya = Number(a.releaseYear || a.addedAt || a.year || 0);
            const yb = Number(b.releaseYear || b.addedAt || b.year || 0);
            if (yb !== ya) return yb - ya;
            const ta = useArabicScores ? (a.arabicTrendingScore || a.trendingScore || 0) : (a.trendingScore || 0);
            const tb = useArabicScores ? (b.arabicTrendingScore || b.trendingScore || 0) : (b.trendingScore || 0);
            if (tb !== ta) return tb - ta;
            const fa = useArabicScores ? (a.arabicFeaturedScore || a.arabicScore || a.featuredScore || a.popScore || 0) : (a.featuredScore || a.popScore || 0);
            const fb = useArabicScores ? (b.arabicFeaturedScore || b.arabicScore || b.featuredScore || b.popScore || 0) : (b.featuredScore || b.popScore || 0);
            return fb - fa;
        });
        else if (state.sort === "styles") out.sort((a, b) => (b.stylesCount || 1) - (a.stylesCount || 1));
        else if (state.sort === "trending") out.sort((a, b) => {
            const ta = useArabicScores ? (a.arabicTrendingScore || a.trendingScore || 0) : (a.trendingScore || 0);
            const tb = useArabicScores ? (b.arabicTrendingScore || b.trendingScore || 0) : (b.trendingScore || 0);
            if (tb !== ta) return tb - ta;
            const fa = useArabicScores ? (a.arabicFeaturedScore || a.arabicScore || a.featuredScore || a.popScore || 0) : (a.featuredScore || a.popScore || 0);
            const fb = useArabicScores ? (b.arabicFeaturedScore || b.arabicScore || b.featuredScore || b.popScore || 0) : (b.featuredScore || b.popScore || 0);
            return fb - fa;
        });
        else if (state.sort === "popular") out.sort((a, b) => {
            const pa = useArabicScores ? (a.arabicScore || a.popScore || 0) : (a.popScore || 0);
            const pb = useArabicScores ? (b.arabicScore || b.popScore || 0) : (b.popScore || 0);
            if (pb !== pa) return pb - pa;
            const ta = useArabicScores ? (a.arabicTrendingScore || a.trendingScore || 0) : (a.trendingScore || 0);
            const tb = useArabicScores ? (b.arabicTrendingScore || b.trendingScore || 0) : (b.trendingScore || 0);
            return tb - ta;
        });
        else out.sort((a, b) => {
            const fa = useArabicScores ? (a.arabicFeaturedScore || a.arabicScore || a.featuredScore || a.popScore || 0) : (a.featuredScore || a.popScore || 0);
            const fb = useArabicScores ? (b.arabicFeaturedScore || b.arabicScore || b.featuredScore || b.popScore || 0) : (b.featuredScore || b.popScore || 0);
            if (fb !== fa) return fb - fa;
            const ta = useArabicScores ? (a.arabicTrendingScore || a.trendingScore || 0) : (a.trendingScore || 0);
            const tb = useArabicScores ? (b.arabicTrendingScore || b.trendingScore || 0) : (b.trendingScore || 0);
            if (tb !== ta) return tb - ta;
            const pa = useArabicScores ? (a.arabicScore || a.popScore || 0) : (a.popScore || 0);
            const pb = useArabicScores ? (b.arabicScore || b.popScore || 0) : (b.popScore || 0);
            if (pb !== pa) return pb - pa;
            return (b.stylesCount || 1) - (a.stylesCount || 1);
        });

        return out;
    }

    function hasActiveBrowseFilters() {
        return Boolean(
            (state.search && state.search.trim()) ||
            state.language !== "ALL" ||
            state.foundry ||
            state.packId ||
            state.collectionId ||
            state.classes.size > 0 ||
            state.features.size > 0 ||
            state.arStyles.size > 0 ||
            state.arTech.size > 0 ||
            state.subStyles.size > 0 ||
            state.tags.size > 0 ||
            state.weight ||
            state.width ||
            state.xheight ||
            state.contrast ||
            state.italic ||
            state.capsonly ||
            state.stylescount ||
            state.techVar ||
            state.techColor ||
            state.favoritesOnly ||
            state.activeOnly ||
            state.iconsOnly
        );
    }

    function syncBrowseToolbarState() {
        const filtered = hasActiveBrowseFilters();
        const featOpt = document.querySelector('#af-sort option[value="featured"]');
        if (featOpt) {
            const nextLabel = filtered ? "Best match" : "Featured";
            if (featOpt.textContent !== nextLabel) featOpt.textContent = nextLabel;
        }
        const imgChk = $("chk-show-images");
        const imgLbl = $("lbl-show-images");
        const disableImg = state.viewMode === "list";
        if (imgChk) imgChk.disabled = disableImg;
        if (imgLbl) {
            imgLbl.classList.toggle("is-disabled", disableImg);
            imgLbl.title = disableImg
                ? "Images toggle is available in Grid view"
                : "Show font poster images in Grid view";
        }
    }

    function renderActiveChips() {
        const host = $("af-active-chips");
        const clearBtn = $("btn-clear-filters");
        if (!host || !clearBtn) return;
        const chips = [];
        if (state.language !== "ALL") chips.push({ label: state.language, fn: () => { state.language = "ALL"; $("flt-language").value = "ALL"; syncSamplePresetForLanguage(); } });
        if (state.foundry) chips.push({ label: state.foundry, fn: () => { state.foundry = ""; if ($("flt-foundry-input")) $("flt-foundry-input").value = ""; } });
        if (state.packId) chips.push({ label: `Pack: ${state.packId}`, fn: () => { state.packId = ""; } });
        if (state.collectionId) {
            const colObj = (state.collections || []).find((c) => c && c.id === state.collectionId);
            chips.push({
                label: `Project: ${colObj ? colObj.name : state.collectionId}`,
                fn: () => {
                    state.collectionId = "";
                    state.collectionFamilyIds = null;
                    window.KhototiFeatures?.collections?.setActiveFilter?.("");
                },
            });
        }
        if (state.techVar) chips.push({ label: "Variable", fn: () => { state.techVar = false; $("flt-tech-var")?.classList.remove("active"); } });
        if (state.techColor) chips.push({ label: "Color", fn: () => { state.techColor = false; $("flt-tech-color")?.classList.remove("active"); } });
        if (state.favoritesOnly) chips.push({ label: "Favorites", fn: () => { state.favoritesOnly = false; } });
        if (state.activeOnly) chips.push({ label: "Active", fn: () => { state.activeOnly = false; } });
        if (state.iconsOnly) chips.push({ label: "Icon fonts only", fn: () => { state.iconsOnly = false; } });
        if (state.weight) chips.push({ label: `Weight: ${state.weight}`, fn: () => { state.weight = ""; syncFilterButtons(); } });
        if (state.width) {
            const wLbl = { "1": "Condensed", "2": "Normal", "3": "Expanded" }[state.width] || state.width;
            chips.push({ label: `Width: ${wLbl}`, fn: () => { state.width = ""; syncFilterButtons(); } });
        }
        if (state.xheight) chips.push({ label: `x-height: ${state.xheight}`, fn: () => { state.xheight = ""; syncFilterButtons(); } });
        if (state.contrast) {
            const cLbl = { "1": "Low", "2": "Medium", "3": "High" }[state.contrast] || state.contrast;
            chips.push({ label: `Contrast: ${cLbl}`, fn: () => { state.contrast = ""; syncFilterButtons(); } });
        }
        if (state.italic) chips.push({ label: `Italic: ${state.italic === "yes" ? "Yes" : "No"}`, fn: () => { state.italic = ""; syncFilterButtons(); } });
        if (state.capsonly) chips.push({ label: `Case: ${state.capsonly === "caps" ? "All caps" : "Standard"}`, fn: () => { state.capsonly = ""; syncFilterButtons(); } });
        if (state.stylescount) chips.push({ label: `Styles: ${state.stylescount}`, fn: () => { state.stylescount = ""; syncFilterButtons(); } });
        for (const s of state.arStyles) {
            const meta = ARABIC_STYLE_BY_ID.get(s);
            const lbl = meta ? `${meta.en} (${meta.ar})` : s;
            chips.push({ label: lbl, fn: () => { state.arStyles.delete(s); syncSamplePresetForLanguage(); syncFilterButtons(); } });
        }
        for (const tf of state.arTech) {
            const meta = ARABIC_TECH_BY_ID.get(tf);
            chips.push({ label: meta ? meta.label : tf, fn: () => { state.arTech.delete(tf); syncSamplePresetForLanguage(); syncFilterButtons(); } });
        }
        for (const ss of state.subStyles) chips.push({ label: `Sub-style: ${ss}`, fn: () => { state.subStyles.delete(ss); syncFilterButtons(); } });
        for (const c of state.classes) chips.push({ label: c, fn: () => { state.classes.delete(c); syncFilterButtons(); } });
        for (const f of state.features) chips.push({ label: f, fn: () => { state.features.delete(f); syncFilterButtons(); } });
        for (const t of state.tags) chips.push({ label: t, fn: () => { state.tags.delete(t); syncFilterButtons(); } });

        host.innerHTML = "";
        chips.forEach((ch) => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "af-chip";
            b.textContent = `${ch.label} ×`;
            b.onclick = () => {
                ch.fn();
                state.page = 1;
                renderBrowsePage();
            };
            host.appendChild(b);
        });
        clearBtn.classList.toggle("hidden", chips.length === 0 && !state.search);
    }

    function syncFilterButtons() {
        document.querySelectorAll(".af-m-tile").forEach((b) => b.classList.toggle("active", state.classes.has(b.dataset.class)));
        document.querySelectorAll(".af-ot-tile").forEach((b) => b.classList.toggle("active", state.features.has(b.dataset.feat)));
        document.querySelectorAll("#flt-tags .af-tag-pill").forEach((b) => b.classList.toggle("active", state.tags.has(b.dataset.val)));
        document.querySelectorAll("#flt-ar-styles .af-tag-pill").forEach((b) => b.classList.toggle("active", state.arStyles.has(b.dataset.val)));
        document.querySelectorAll("#flt-ar-tech .af-tag-pill").forEach((b) => b.classList.toggle("active", state.arTech.has(b.dataset.val)));
        document.querySelectorAll("#flt-substyles .af-tag-pill").forEach((b) => b.classList.toggle("active", state.subStyles.has(b.dataset.val)));
        document.querySelectorAll("[data-prop] button").forEach((b) => {
            const prop = b.parentElement?.dataset?.prop;
            if (prop) b.classList.toggle("active", state[prop] === b.dataset.val);
        });
        $("flt-tech-var")?.classList.toggle("active", Boolean(state.techVar));
        $("flt-tech-color")?.classList.toggle("active", Boolean(state.techColor));
    }

    function clearAllFilters() {
        state.search = "";
        state.language = "ALL";
        state.foundry = "";
        state.packId = "";
        state.collectionId = "";
        state.collectionFamilyIds = null;
        window.KhototiFeatures?.collections?.setActiveFilter?.("");
        state.classes.clear();
        state.features.clear();
        state.arStyles.clear();
        state.arTech.clear();
        state.subStyles.clear();
        state.tags.clear();
        state.weight = "";
        state.width = "";
        state.xheight = "";
        state.contrast = "";
        state.italic = "";
        state.capsonly = "";
        state.stylescount = "";
        state.techVar = false;
        state.techColor = false;
        state.favoritesOnly = false;
        state.activeOnly = false;
        state.iconsOnly = false;
        state.page = 1;
        if ($("af-top-search")) $("af-top-search").value = "";
        $("af-top-search-clear")?.classList.add("hidden");
        if ($("flt-language")) $("flt-language").value = "ALL";
        if ($("flt-foundry-input")) $("flt-foundry-input").value = "";
        document.querySelectorAll(".af-seg3 button, .af-seg2 button, .af-tech-pill").forEach((b) => b.classList.remove("active"));
        syncSamplePresetForLanguage();
        syncFilterButtons();
    }

    function renderBrowsePage() {
        const list = getFilteredFamilies();
        state.filtered = list;
        const countEl = $("af-results-count");
        if (countEl) countEl.textContent = `${list.length.toLocaleString()} ${list.length === 1 ? "font family" : "font families"}`;
        renderActiveChips();
        syncBrowseToolbarState();

        const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
        if (state.page > totalPages) state.page = totalPages;
        const start = (state.page - 1) * PAGE_SIZE;
        const slice = list.slice(start, start + PAGE_SIZE);

        const grid = $("af-browse-cards");
        if (!grid) return;
        grid.classList.toggle("is-list", state.viewMode === "list");
        grid.innerHTML = "";
        if (slice.length === 0) {
            const empty = document.createElement("div");
            empty.className = "af-empty-state";
            const msg = state.search
                ? `No font families matched "${state.search.trim()}".`
                : "No font families match the selected filters.";
            empty.innerHTML = `<div class="af-empty-title">No fonts found</div><p class="af-empty-sub"></p>`;
            empty.querySelector(".af-empty-sub").textContent = msg;
            const clr = document.createElement("button");
            clr.type = "button";
            clr.id = "btn-empty-clear-filters";
            clr.className = "af-pill-outline";
            clr.textContent = "Clear filters";
            clr.onclick = () => {
                clearAllFilters();
                renderBrowsePage();
            };
            empty.appendChild(clr);
            grid.appendChild(empty);
            renderPagination(1);
            return;
        }
        const frag = document.createDocumentFragment();
        for (const fam of slice) frag.appendChild(buildFontCard(fam));
        grid.appendChild(frag);

        renderPagination(totalPages);
    }

    function renderPagination(totalPages) {
        const host = $("af-pagination");
        if (!host) return;
        host.innerHTML = "";
        if (totalPages <= 1) return;

        const cur = state.page;
        const pages = new Set([1, totalPages, cur, cur - 1, cur + 1]);
        if (cur <= 3) [2, 3, 4].forEach((p) => pages.add(p));
        const sorted = [...pages].filter((p) => p >= 1 && p <= totalPages).sort((a, b) => a - b);

        if (cur > 1) {
            const prev = document.createElement("button");
            prev.type = "button";
            prev.className = "af-pill-outline";
            prev.textContent = "Prev";
            prev.onclick = () => {
                state.page--;
                renderBrowsePage();
                document.querySelector(".af-browse-main")?.scrollTo({ top: 0 });
            };
            host.appendChild(prev);
        }

        let last = 0;
        for (const p of sorted) {
            if (last && p - last > 1) {
                const ell = document.createElement("span");
                ell.textContent = "…";
                ell.style.padding = "0 4px";
                ell.style.color = "var(--ink-muted)";
                host.appendChild(ell);
            }
            const b = document.createElement("button");
            b.type = "button";
            b.className = "af-pg-num" + (p === cur ? " active" : "");
            b.textContent = String(p);
            b.onclick = () => {
                state.page = p;
                renderBrowsePage();
                document.querySelector(".af-browse-main")?.scrollTo({ top: 0 });
            };
            host.appendChild(b);
            last = p;
        }

        if (cur < totalPages) {
            const next = document.createElement("button");
            next.type = "button";
            next.className = "af-pill-outline";
            next.textContent = "Next";
            next.onclick = () => {
                state.page++;
                renderBrowsePage();
                document.querySelector(".af-browse-main")?.scrollTo({ top: 0 });
            };
            host.appendChild(next);
        }
    }

    // ==================== ROUTE 3: FONT PACKS ====================
    const PACK_COVER_PALETTES = {
        "poster-editorial": { bg: "linear-gradient(135deg, #f4f1ea, #e8e2d5)", fg: "#18181b" },
        "swiss-grid": { bg: "linear-gradient(135deg, #f8f8f7, #ececea)", fg: "#111111" },
        "bilingual-split": { bg: "linear-gradient(135deg, #1c1c1f, #2c2c32)", fg: "#f4f4f5" },
        "kinetic-display": { bg: "linear-gradient(135deg, #141416, #27272a)", fg: "#f4f4f5" },
        "calligraphy-folio": { bg: "linear-gradient(135deg, #1c1917, #292524)", fg: "#f5f0e6" },
        "collage-mosaic": { bg: "linear-gradient(135deg, #18181b, #27272a)", fg: "#fafafa" },
    };

    const PACK_THEMES = [
        { bg: "linear-gradient(135deg, #18181b, #27272a)", fg: "#fafafa", acc: "#d4d4d8" },
        { bg: "linear-gradient(135deg, #f4f1ea, #e7e1d3)", fg: "#1c1917", acc: "#57534e" },
        { bg: "linear-gradient(135deg, #1f2429, #2f363d)", fg: "#f4f4f5", acc: "#cbd5e1" },
        { bg: "linear-gradient(135deg, #ecebe6, #dedcd5)", fg: "#18181b", acc: "#52525b" },
        { bg: "linear-gradient(135deg, #1c1917, #292524)", fg: "#f5f0e6", acc: "#d6d3d1" },
        { bg: "linear-gradient(135deg, #222226, #323238)", fg: "#f8fafc", acc: "#d4d4d8" },
    ];

    function matchPackCategory(pk, cat) {
        if (!cat || cat === "all") return true;
        const c = String(cat).toLowerCase();
        const pkCat = String(pk.category || "").toLowerCase();
        const pkScript = String(pk.script || "").toLowerCase();
        const pkTag = String(pk.tag || "").toLowerCase();
        const hay = `${pk.id || ""} ${pk.name || ""} ${pk.title || ""} ${pk.description || ""} ${pkCat} ${pkTag}`.toLowerCase();
        if (c === "arabic") return pkScript === "arabic" || pkCat.includes("arabic") || hay.includes("bilingual");
        if (c === "editorial") return pkCat.includes("editorial") || pkCat.includes("serif") || hay.includes("editorial") || hay.includes("serif");
        if (c === "branding") return pkCat.includes("brand") || pkCat.includes("ui") || pkCat.includes("sans") || hay.includes("brand") || hay.includes("grotesk") || hay.includes("ui");
        if (c === "display") return pkCat.includes("display") || pkCat.includes("poster") || pkCat.includes("motion") || hay.includes("display") || hay.includes("poster") || hay.includes("kinetic");
        if (c === "trending") return pkTag.includes("smart") || pkCat.includes("trend") || hay.includes("trending") || hay.includes("popular") || hay.includes("smart-");
        return pkCat === c;
    }

    function buildPackCoverArtboard(pk, samples, idx) {
        const banner = document.createElement("div");
        banner.className = "af-pack-banner";
        const styleKey = pk.coverStyle || ["poster-editorial", "swiss-grid", "bilingual-split", "kinetic-display", "calligraphy-folio", "collage-mosaic"][idx % 6];
        const isArPack = pk.script === "arabic" || hasRtlText(pk.previewSample || "");
        const sampleText = pk.previewSample || (samples[0]?.family) || pk.name || pk.title || "Typography";
        const primaryFont = samples[0] || null;
        const secondFont = samples[1] || samples[0] || null;
        const thirdFont = samples[2] || samples[1] || samples[0] || null;
        const alias0 = primaryFont ? ensureFontFace(getPrimaryPreviewUrl(primaryFont), primaryFont.canonicalId || primaryFont.id, primaryFont.isVariable) : "";
        const alias1 = secondFont ? ensureFontFace(getPrimaryPreviewUrl(secondFont), secondFont.canonicalId || secondFont.id, secondFont.isVariable) : "";
        const alias2 = thirdFont ? ensureFontFace(getPrimaryPreviewUrl(thirdFont), thirdFont.canonicalId || thirdFont.id, thirdFont.isVariable) : "";
        const posters = Array.isArray(pk.posterUrls) ? pk.posterUrls.filter(Boolean) : [];
        const tagLbl = pk.tag || pk.category || "Font Pack";
        const countLbl = `${(pk.fontIds || []).length} fonts`;

        const art = document.createElement("div");
        art.className = `af-pack-art style-${styleKey}`;

        if (styleKey === "collage-mosaic") {
            const mGrid = document.createElement("div");
            mGrid.className = "af-pack-mosaic-grid";
            const mosaicFonts = [primaryFont, secondFont, thirdFont];
            const mosaicAliases = [alias0, alias1, alias2];
            for (let i = 0; i < 3; i++) {
                const cell = document.createElement("div");
                cell.className = "af-pack-mosaic-cell";
                const fb = document.createElement("span");
                fb.className = "af-pack-mosaic-fallback";
                if (mosaicAliases[i]) fb.style.fontFamily = `"${mosaicAliases[i]}", sans-serif`;
                const mf = mosaicFonts[i];
                const cellIsAr = Boolean(mf?.supports_arabic && (isArPack || mf?.script === "AR"));
                fb.dir = cellIsAr ? "rtl" : "ltr";
                fb.textContent = mf ? (cellIsAr ? "أبجد" : mf.family) : "Ag";
                cell.appendChild(fb);
                if (posters[i]) {
                    const im = document.createElement("img");
                    im.loading = "lazy";
                    im.decoding = "async";
                    im.referrerPolicy = "no-referrer";
                    im.alt = "";
                    im.src = posters[i];
                    im.onerror = () => im.remove();
                    cell.appendChild(im);
                }
                mGrid.appendChild(cell);
            }
            const ov = document.createElement("div");
            ov.className = "af-pack-mosaic-overlay";
            const k = document.createElement("div");
            k.className = "af-pack-kicker";
            k.innerHTML = `<span>${tagLbl}</span><span>${countLbl}</span>`;
            const main = document.createElement("div");
            main.className = "af-pack-sample-main";
            if (alias0) main.style.fontFamily = `"${alias0}", sans-serif`;
            main.dir = isArPack ? "rtl" : "ltr";
            main.textContent = sampleText;
            ov.appendChild(k);
            ov.appendChild(main);
            art.appendChild(mGrid);
            art.appendChild(ov);
        } else if (styleKey === "bilingual-split") {
            const arFont = samples.find((s) => s.supports_arabic) || primaryFont;
            const latFont = samples.find((s) => !s.supports_arabic) || secondFont || primaryFont;
            const arAl = arFont ? ensureFontFace(getPrimaryPreviewUrl(arFont), arFont.canonicalId || arFont.id, arFont.isVariable) : alias0;
            const latAl = latFont ? ensureFontFace(getPrimaryPreviewUrl(latFont), latFont.canonicalId || latFont.id, latFont.isVariable) : alias1;

            const left = document.createElement("div");
            left.className = "af-pack-bi-half is-light";
            left.innerHTML = `<div class="af-pack-kicker"><span>LATIN</span></div>`;
            const lGlyph = document.createElement("div");
            lGlyph.className = "af-pack-bi-glyph";
            if (latAl) lGlyph.style.fontFamily = `"${latAl}", sans-serif`;
            lGlyph.textContent = "Aa Bb";
            const lSub = document.createElement("div");
            lSub.className = "af-pack-kicker";
            lSub.textContent = latFont?.family || "Latin Pair";
            left.appendChild(lGlyph);
            left.appendChild(lSub);

            const right = document.createElement("div");
            right.className = "af-pack-bi-half is-dark";
            right.innerHTML = `<div class="af-pack-kicker" style="justify-content:flex-end;"><span>عربي</span></div>`;
            const rGlyph = document.createElement("div");
            rGlyph.className = "af-pack-bi-glyph";
            rGlyph.dir = "rtl";
            rGlyph.style.textAlign = "right";
            if (arAl) rGlyph.style.fontFamily = `"${arAl}", sans-serif`;
            rGlyph.textContent = "خطوط عربية";
            const rSub = document.createElement("div");
            rSub.className = "af-pack-kicker";
            rSub.style.justifyContent = "flex-end";
            rSub.textContent = arFont?.family || "Arabic Pair";
            right.appendChild(rGlyph);
            right.appendChild(rSub);

            art.appendChild(left);
            art.appendChild(right);
        } else if (styleKey === "calligraphy-folio") {
            const frame = document.createElement("div");
            frame.className = "af-pack-folio-frame";
            const k = document.createElement("div");
            k.className = "af-pack-kicker";
            k.innerHTML = `<span>${tagLbl}</span><span>${countLbl}</span>`;
            const main = document.createElement("div");
            main.className = "af-pack-sample-main";
            if (alias0) main.style.fontFamily = `"${alias0}", sans-serif`;
            main.dir = isArPack ? "rtl" : "ltr";
            main.textContent = sampleText;
            const sub = document.createElement("div");
            sub.className = "af-pack-sample-sub";
            sub.innerHTML = `<span>${samples.map((s) => s.family).slice(0, 3).join(" · ") || "Calligraphy"}</span>`;
            frame.appendChild(k);
            frame.appendChild(main);
            frame.appendChild(sub);
            art.appendChild(frame);
        } else if (styleKey === "poster-editorial") {
            const k = document.createElement("div");
            k.className = "af-pack-kicker";
            k.innerHTML = `<span>${tagLbl}</span><span>${countLbl}</span>`;
            art.appendChild(k);

            const main = document.createElement("div");
            main.className = "af-pack-sample-main";
            if (alias0) main.style.fontFamily = `"${alias0}", sans-serif`;
            main.dir = isArPack ? "rtl" : "ltr";
            main.textContent = sampleText;

            if (posters[0] && !isArPack) {
                const edGrid = document.createElement("div");
                edGrid.className = "af-pack-editorial-grid";
                edGrid.appendChild(main);
                const im = document.createElement("img");
                im.className = "af-pack-inset-img";
                im.loading = "lazy";
                im.decoding = "async";
                im.referrerPolicy = "no-referrer";
                im.alt = "";
                im.src = posters[0];
                im.onerror = () => {
                    im.remove();
                    edGrid.style.gridTemplateColumns = "1fr";
                };
                edGrid.appendChild(im);
                art.appendChild(edGrid);
            } else {
                art.appendChild(main);
            }

            const sub = document.createElement("div");
            sub.className = "af-pack-sample-sub";
            sub.innerHTML = `<span>${samples.map((s) => s.family).slice(0, 3).join(" · ") || "Editorial"}</span>`;
            art.appendChild(sub);
        } else {
            // swiss-grid & kinetic-display
            const k = document.createElement("div");
            k.className = "af-pack-kicker";
            k.innerHTML = `<span>${tagLbl}</span><span>${String(idx + 1).padStart(2, "0")} / ${countLbl}</span>`;
            const main = document.createElement("div");
            main.className = "af-pack-sample-main";
            if (alias0) main.style.fontFamily = `"${alias0}", sans-serif`;
            main.dir = isArPack ? "rtl" : "ltr";
            main.textContent = sampleText;
            const sub = document.createElement("div");
            sub.className = "af-pack-sample-sub";
            const names = samples.map((s) => s.family).slice(0, 3).join(" · ");
            sub.innerHTML = `<span>${names || (pk.category || "Curated Selection")}</span>`;
            art.appendChild(k);
            art.appendChild(main);
            art.appendChild(sub);
        }

        banner.appendChild(art);
        return banner;
    }

    function renderPacksPage() {
        const grid = $("af-packs-grid");
        if (!grid) return;
        grid.innerHTML = "";
        const allPacks = state.discover?.popularity?.packs || state.discover?.packs || [];
        const packs = allPacks.filter((pk) => matchPackCategory(pk, state.packCategory));

        document.querySelectorAll("#af-packs-filters [data-pack-cat]").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.packCat === (state.packCategory || "all"));
        });

        if (packs.length === 0) {
            const empty = document.createElement("div");
            empty.className = "af-empty-state";
            empty.style.gridColumn = "1 / -1";
            empty.innerHTML = `<div class="af-empty-title">No font packs in this category</div><p class="af-empty-sub">Try switching back to All font packs.</p>`;
            grid.appendChild(empty);
            return;
        }

        packs.forEach((pk, idx) => {
            const card = document.createElement("div");
            card.className = "af-pack-card";
            card.onclick = () => {
                navigate("pack", { pack: pk, idx });
            };

            const ids = Array.isArray(pk.fontIds) ? pk.fontIds : [];
            const samples = ids.map((id) => state.v8ById.get(`v8_${id}`) || state.v8ById.get(id)).filter(Boolean);
            const banner = buildPackCoverArtboard(pk, samples, idx);

            const packTitle = pk.title || pk.name || "Font Pack";
            const body = document.createElement("div");
            body.className = "af-pack-body";
            body.innerHTML = `<div class="af-pack-title">${packTitle}</div><div class="af-pack-desc">${pk.subtitle || pk.description || "Curated font pairing for Creative Cloud"}</div><div class="af-pack-count">${ids.length} fonts${pk.category ? ` · ${pk.category}` : ""}</div>`;
            const foot = document.createElement("div");
            foot.className = "af-pack-foot";
            foot.innerHTML = `<button type="button" class="af-pack-view-btn">View Pack</button>`;

            card.appendChild(banner);
            card.appendChild(body);
            card.appendChild(foot);
            grid.appendChild(card);
        });
    }

    // ==================== ROUTE 4: FOUNDRIES ====================
    // Calm editorial paper & ink palettes (Adobe Clean / Editorial Monochrome)
    const SPOT_META = [
        { key: "innovative", cat: "Innovative Ideas", blurb: "Contemporary takes on expressive typography", bg: "linear-gradient(135deg,#f4f1ea,#e7e2d7)", fg: "#18181b" },
        { key: "editorial", cat: "Editorial Classics", blurb: "Refined reading and headline systems", bg: "linear-gradient(135deg,#f5f5f4,#e7e5e4)", fg: "#1c1917" },
        { key: "arabic", cat: "Arabic & Multiscript", blurb: "Harmonized Arabic and Latin craft", bg: "linear-gradient(135deg,#18181b,#27272a)", fg: "#f4f4f5" },
        { key: "branding", cat: "Modern Branding", blurb: "Clean geometric brand workhorses", bg: "linear-gradient(135deg,#eef0ed,#dfe3de)", fg: "#18181b" },
        { key: "display", cat: "Display & Posters", blurb: "High-impact headline letterforms", bg: "linear-gradient(135deg,#1f2328,#2d333b)", fg: "#f4f4f5" },
        { key: "studio", cat: "Independent Studio", blurb: "Boutique type design craft", bg: "linear-gradient(135deg,#f1efe9,#e4e0d5)", fg: "#1c1917" },
        { key: "variable", cat: "Variable Systems", blurb: "Flexible axes for responsive layouts", bg: "linear-gradient(135deg,#eceef0,#dde1e6)", fg: "#111827" },
        { key: "fresh", cat: "Fresh Faces", blurb: "Distinctive modern silhouettes", bg: "linear-gradient(135deg,#211f1d,#312e2b)", fg: "#f5f0e6" },
    ];

    function clampAtWordBoundary(text, maxChars = 220) {
        const clean = String(text || "").replace(/\s+/g, " ").trim();
        if (clean.length <= maxChars) return { text: clean, truncated: false };
        let cut = clean.slice(0, maxChars);
        const lastSpace = cut.lastIndexOf(" ");
        if (lastSpace > Math.floor(maxChars * 0.5)) cut = cut.slice(0, lastSpace);
        cut = cut.replace(/[,;:\-–—(]+$/, "").trim();
        return { text: cut + "…", truncated: true };
    }

    function renderFoundriesPage() {
        const showcase = $("af-ff-showcase");
        const picker = $("af-ff-picker");
        const dirGrid = $("af-dir-grid");
        if (!dirGrid) return;

        const map = new Map();
        for (const f of state.families) {
            const name = String(f.foundry || "").trim();
            if (!name || /^unknown$/i.test(name)) continue;
            let rec = map.get(name);
            if (!rec) {
                rec = { name, count: 0, verified: false, fonts: [], arCount: 0, serifCount: 0, sansCount: 0, displayCount: 0, varCount: 0, popMax: 0 };
                map.set(name, rec);
            }
            rec.count++;
            if (f.verifiedFoundry) rec.verified = true;
            if (f.supports_arabic) rec.arCount++;
            if (f.catSet?.has("Serif") || f.catSet?.has("Slab Serif")) rec.serifCount++;
            if (f.catSet?.has("Sans Serif")) rec.sansCount++;
            if (f.catSet?.has("Display") || f.catSet?.has("Script")) rec.displayCount++;
            if (f.isVariable) rec.varCount++;
            const p = Number(f.featuredScore || f.popScore || 0);
            if (p > rec.popMax) rec.popMax = p;
            if (rec.fonts.length < 6) rec.fonts.push(f);
        }

        const isMarketplace = (nm) => /creative fabrica|dafont|fontspace|1001\s*fonts|envato|myfonts/i.test(String(nm || ""));
        const cleanFoundries = [...map.values()].filter((r) => isCleanFoundryName(r.name));
        const eligible = cleanFoundries.filter((r) => r.count >= 4 && !isMarketplace(r.name));
        const pool = eligible.length >= 8 ? eligible : cleanFoundries;
        const usedNames = new Set();

        const pickSpecialty = (scorer) => {
            let best = null;
            let bestScore = -Infinity;
            for (const r of pool) {
                if (usedNames.has(r.name)) continue;
                const sc = scorer(r);
                if (sc > bestScore) {
                    bestScore = sc;
                    best = r;
                }
            }
            if (best) usedNames.add(best.name);
            return best;
        };

        // Dynamic specialty matching across the 8 editorial slots (ensuring an authentic Arabic foundry in slot 2!)
        const slotPickers = [
            (r) => (r.verified ? 30 : 0) + Math.min(40, r.displayCount * 3) + r.popMax * 0.4 + Math.min(20, r.count),
            (r) => (r.verified ? 25 : 0) + Math.min(45, r.serifCount * 4) + (r.serifCount / Math.max(1, r.count)) * 30 + r.popMax * 0.3,
            (r) => (r.arCount >= 2 ? 120 : -100) + Math.min(60, r.arCount * 8) + (r.arCount / Math.max(1, r.count)) * 60 + (r.verified ? 20 : 0) + r.popMax * 0.4,
            (r) => (r.verified ? 25 : 0) + Math.min(40, r.sansCount * 3.5) + (r.sansCount / Math.max(1, r.count)) * 25 + r.popMax * 0.35,
            (r) => (r.displayCount >= 2 ? 40 : 0) + Math.min(45, r.displayCount * 4) + r.popMax * 0.3,
            (r) => (r.verified ? 35 : 0) + (r.count >= 4 && r.count <= 45 ? 30 : 5) + r.popMax * 0.4,
            (r) => (r.varCount >= 2 ? 50 : 0) + Math.min(50, r.varCount * 6) + r.popMax * 0.3,
            (r) => (r.verified ? 20 : 0) + r.popMax * 0.5 + Math.min(25, r.count * 2),
        ];

        const spots = [];
        for (const fn of slotPickers) {
            const picked = pickSpecialty(fn);
            if (picked) spots.push(picked);
        }
        if (state.spotlightIdx >= spots.length) state.spotlightIdx = 0;

        const drawSpotlight = (idx) => {
            if (!showcase || spots.length === 0) return;
            state.spotlightIdx = idx;
            const item = spots[idx];
            const meta = SPOT_META[idx % SPOT_META.length];
            const isArSlot = meta.key === "arabic";
            const sortedFonts = isArSlot
                ? [...item.fonts].sort((a, b) => Number(Boolean(b.supports_arabic)) - Number(Boolean(a.supports_arabic)))
                : item.fonts;
            const slides = sortedFonts.length > 0 ? sortedFonts : [{ family: item.name }];
            let sIdx = 0;

            showcase.innerHTML = "";
            const left = document.createElement("div");
            const stage = document.createElement("div");
            stage.className = "af-ff-stage";
            stage.style.background = meta.bg;
            stage.style.color = meta.fg;
            const samp = document.createElement("div");
            samp.className = "af-ff-sample";
            const sub = document.createElement("div");
            sub.className = "af-ff-sub";
            stage.appendChild(samp);
            stage.appendChild(sub);

            const foot = document.createElement("div");
            foot.className = "af-ff-foot";
            const dots = document.createElement("div");
            dots.className = "af-ff-dots";
            const visitFont = document.createElement("button");
            visitFont.type = "button";
            visitFont.className = "af-blue-link";

            const dotEls = slides.map((_, d) => {
                const b = document.createElement("button");
                b.type = "button";
                b.className = "af-ff-dot" + (d === 0 ? " active" : "");
                b.onclick = () => showSlide(d);
                dots.appendChild(b);
                return b;
            });

            const showSlide = (n) => {
                sIdx = n;
                const sf = slides[n];
                const alias = ensureFontFace(getPrimaryPreviewUrl(sf), sf.canonicalId || sf.id, sf.isVariable);
                samp.style.fontFamily = alias ? `"${alias}", sans-serif` : "";
                const showAr = Boolean(isArSlot && sf.supports_arabic);
                samp.dir = showAr ? "rtl" : "ltr";
                samp.textContent = showAr ? "الخط العربي المعاصر" : sf.family;
                const sc = sf.stylesCount || 1;
                sub.textContent = `${sf.family} · ${item.name} · ${sc} ${sc === 1 ? "style" : "styles"}`;
                visitFont.textContent = `Visit ${sf.family}`;
                visitFont.onclick = () => sf.id && navigate("family", { family: sf });
                stage.onclick = () => sf.id && navigate("family", { family: sf });
                dotEls.forEach((b, i) => b.classList.toggle("active", i === n));
            };
            showSlide(0);
            foot.appendChild(dots);
            foot.appendChild(visitFont);
            left.appendChild(stage);
            left.appendChild(foot);

            const right = document.createElement("div");
            right.innerHTML = `<div class="af-ff-eyebrow">${meta.cat}</div><h2 class="af-ff-name">${item.name}</h2><p class="af-ff-desc" id="ff-bio-txt"></p>`;
            const bioTxtEl = right.querySelector("#ff-bio-txt");
            if (bioTxtEl) bioTxtEl.classList.add("hidden");
            const actions = document.createElement("div");
            actions.className = "af-ff-actions";
            const rm = document.createElement("button");
            rm.type = "button";
            rm.className = "af-blue-link hidden";
            rm.textContent = "Read more";
            let isExpanded = false;
            let fullBio = "";
            let clampedBio = "";
            rm.onclick = () => {
                isExpanded = !isExpanded;
                if (bioTxtEl) bioTxtEl.textContent = isExpanded ? fullBio : clampedBio;
                rm.textContent = isExpanded ? "Read less" : "Read more";
            };
            const vb = document.createElement("button");
            vb.type = "button";
            vb.className = "af-pill-outline";
            vb.textContent = "Visit foundry";
            vb.onclick = () => {
                navigate("foundry", { foundry: item.name });
            };
            actions.appendChild(rm);
            actions.appendChild(vb);
            right.appendChild(actions);

            showcase.appendChild(left);
            showcase.appendChild(right);

            window.fontVault?.getFoundryProfile?.(item.name).then((r) => {
                if (state.spotlightIdx !== idx) return;
                const desc = String(r?.profile?.description || "").trim();
                if (r?.ok && desc && !r.profile?.isGeneric && bioTxtEl) {
                    fullBio = desc;
                    const clamped = clampAtWordBoundary(desc, 220);
                    clampedBio = clamped.text;
                    bioTxtEl.textContent = clampedBio;
                    bioTxtEl.dataset.fullBio = fullBio;
                    bioTxtEl.classList.remove("hidden");
                    rm.classList.toggle("hidden", !clamped.truncated);
                }
            }).catch(() => {});

            picker?.querySelectorAll(".af-spot").forEach((c, ci) => c.classList.toggle("active", ci === idx));
        };

        if (picker) {
            picker.innerHTML = "";
            spots.forEach((sp, i) => {
                const meta = SPOT_META[i % SPOT_META.length];
                const b = document.createElement("button");
                b.type = "button";
                b.className = "af-spot" + (i === state.spotlightIdx ? " active" : "");
                b.onclick = () => drawSpotlight(i);
                const img = document.createElement("div");
                img.className = "af-spot-img";
                img.style.background = meta.bg;
                img.style.color = meta.fg;
                const ff = (meta.key === "arabic" ? sp.fonts.find((f) => f.supports_arabic) : null) || sp.fonts[0];
                if (ff) {
                    const alias = ensureFontFace(getPrimaryPreviewUrl(ff), ff.canonicalId || ff.id, ff.isVariable);
                    if (alias) img.style.fontFamily = `"${alias}", sans-serif`;
                    const showAr = Boolean(meta.key === "arabic" && ff.supports_arabic);
                    if (showAr) img.dir = "rtl";
                    img.textContent = showAr ? "أبجد" : ff.family;
                } else {
                    img.textContent = sp.name;
                }
                b.appendChild(img);
                b.insertAdjacentHTML("beforeend", `<span class="af-spot-cat">${meta.cat}</span><span class="af-spot-name">${sp.name}</span>`);
                picker.appendChild(b);
            });
            drawSpotlight(state.spotlightIdx);
        }

        const sortMode = $("af-dir-sort")?.value || "name";
        const dirSearchQ = normalizeSearchText(state.foundrySearch || $("af-dir-search")?.value || "");
        const dirSection = document.querySelector(".af-dir-section");
        let azBar = $("af-az-bar");
        if (dirSection && !azBar) {
            azBar = document.createElement("div");
            azBar.id = "af-az-bar";
            azBar.className = "af-az-bar";
            const hdr = dirSection.querySelector(".af-dir-header");
            if (hdr) hdr.after(azBar);
        }
        if (!state.foundryLetter) state.foundryLetter = "ALL";
        if (azBar) {
            azBar.innerHTML = "";
            ["ALL", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")].forEach((ltr) => {
                const b = document.createElement("button");
                b.type = "button";
                b.className = "af-az-btn" + (state.foundryLetter === ltr ? " active" : "");
                b.textContent = ltr === "ALL" ? "All" : ltr;
                b.onclick = () => {
                    state.foundryLetter = ltr;
                    renderFoundriesPage();
                };
                azBar.appendChild(b);
            });
        }

        const dirList = [...map.values()]
            .filter((r) => {
                if (!isCleanFoundryName(r.name)) return false;
                if (dirSearchQ && !normalizeSearchText(r.name).includes(dirSearchQ)) return false;
                if (!state.foundryLetter || state.foundryLetter === "ALL") return true;
                return getFoundryMonogram(r.name) === state.foundryLetter;
            })
            .sort((a, b) => {
                const aVer = a.verified ? 1 : 0;
                const bVer = b.verified ? 1 : 0;
                if (bVer !== aVer) return bVer - aVer;
                return sortMode === "popular" ? b.count - a.count : a.name.localeCompare(b.name);
            });
        const applyDirLogo = (avEl, logoUrl) => {
            if (!avEl || !logoUrl) return;
            const im = document.createElement("img");
            im.loading = "lazy";
            im.decoding = "async";
            im.alt = "";
            im.src = logoUrl;
            im.onload = () => {
                avEl.textContent = "";
                avEl.appendChild(im);
            };
        };
        const logoObs = typeof IntersectionObserver !== "undefined" && window.fontVault?.getFoundryLogo
            ? new IntersectionObserver((entries) => {
                for (const ent of entries) {
                    if (!ent.isIntersecting) continue;
                    const av = ent.target;
                    logoObs.unobserve(av);
                    const fn = av.dataset.foundry;
                    if (!fn) continue;
                    if (state.foundryLogoCache?.has(fn)) {
                        applyDirLogo(av, state.foundryLogoCache.get(fn));
                        continue;
                    }
                    window.fontVault.getFoundryLogo(fn).then((r) => {
                        if (!state.foundryLogoCache) state.foundryLogoCache = new Map();
                        state.foundryLogoCache.set(fn, r?.logoUrl || null);
                        if (r?.ok && r.logoUrl) applyDirLogo(av, r.logoUrl);
                    }).catch(() => {});
                }
            }, { rootMargin: "320px 0px", threshold: 0.01 })
            : null;

        dirGrid.innerHTML = "";
        if (dirList.length === 0) {
            const empty = document.createElement("div");
            empty.className = "af-empty-state";
            empty.style.gridColumn = "1 / -1";
            empty.innerHTML = `<div class="af-empty-title">No foundries matched</div><p class="af-empty-sub">Try clearing the foundry search or selecting All.</p>`;
            dirGrid.appendChild(empty);
            return;
        }
        const frag = document.createDocumentFragment();
        const visibleDir = (dirSearchQ || (state.foundryLetter && state.foundryLetter !== "ALL")) ? dirList : dirList.slice(0, 400);
        for (const r of visibleDir) {
            const c = document.createElement("button");
            c.type = "button";
            c.className = "af-dir-card";
            c.onclick = () => {
                navigate("foundry", { foundry: r.name });
            };
            c.innerHTML = `<div class="af-dir-avatar">${getFoundryMonogram(r.name)}</div><div style="min-width:0"><div class="af-dir-name">${r.name}</div><div class="af-dir-cnt">${r.count} ${r.count === 1 ? "font family" : "font families"}</div></div>`;
            const av = c.querySelector(".af-dir-avatar");
            if (av && logoObs) {
                av.dataset.foundry = r.name;
                logoObs.observe(av);
            }
            frag.appendChild(c);
        }
        dirGrid.appendChild(frag);
    }

    // ==================== DEDICATED FONT PACK DETAIL PAGE ====================
    function openPackPage(pk, idx = 0) {
        state.activePack = pk;
        state.activePackIdx = idx;
        const pal = PACK_COVER_PALETTES[pk.coverStyle] || PACK_THEMES[idx % PACK_THEMES.length];
        const hero = $("af-pack-hero");
        if (hero) {
            hero.style.background = pal.bg;
            hero.style.color = pal.fg;
        }
        if ($("af-pack-back")) $("af-pack-back").onclick = () => navigate("packs");
        if ($("af-pack-hero-title")) $("af-pack-hero-title").textContent = pk.title || pk.name || "Font Pack";
        if ($("af-pack-title")) $("af-pack-title").textContent = pk.title || pk.name || "Font Pack";
        if ($("af-pack-curator")) {
            $("af-pack-curator").textContent = pk.curator ? `Curated by ${pk.curator}` : "Curated by Khototi Fonts";
            $("af-pack-curator").classList.remove("hidden");
        }
        if ($("af-pack-desc")) {
            $("af-pack-desc").textContent =
                pk.description ||
                pk.subtitle ||
                "A curated collection of typefaces selected for cohesive editorial, branding, and display pairing.";
        }

        const idSet = new Set((pk.fontIds || []).map(String));
        const packFonts = state.families.filter((f) => idSet.has(f.canonicalId) || idSet.has(f.slug) || idSet.has(f.id));
        const isArabicPack = pk.script === "arabic" || /arabic|calligraphy|naskh|kufi|ruqaa/i.test(`${pk.id || ""} ${pk.title || ""} ${pk.name || ""}`);
        if ($("af-pack-hero-kicker")) {
            $("af-pack-hero-kicker").textContent = `${pk.tag || "Font Pack"}${pk.category ? ` · ${pk.category}` : ""} · ${packFonts.length} fonts`;
        }
        if ($("af-pack-save-project")) {
            $("af-pack-save-project").onclick = async () => {
                if (!window.fontVault?.v9CreateCollection || !window.fontVault?.v9SetCollectionMember) {
                    toast("Projects feature unavailable");
                    return;
                }
                const btn = $("af-pack-save-project");
                btn.disabled = true;
                btn.textContent = "Saving…";
                try {
                    const packName = pk.title || pk.name || "Font Pack";
                    const created = await window.fontVault.v9CreateCollection(packName, pk.description || "Saved from Font Pack");
                    const colId = created?.collection?.id || created?.id;
                    if (!created?.ok || !colId) {
                        toast(created?.error || "Could not create project");
                        return;
                    }
                    let added = 0;
                    for (const f of packFonts) {
                        const r = await window.fontVault.v9SetCollectionMember(colId, f.id, true, "").catch(() => null);
                        if (r?.ok) added++;
                    }
                    await window.KhototiFeatures?.collections?.refresh?.();
                    toast(`Saved "${packName}" as a Project (${added} fonts) ✓`);
                } finally {
                    btn.disabled = false;
                    btn.textContent = "+ Save as Project";
                }
            };
        }

        const tilesHost = $("af-pack-tiles");
        if (tilesHost) {
            tilesHost.innerHTML = "";
            packFonts.slice(0, 14).forEach((f) => {
                const tile = document.createElement("button");
                tile.type = "button";
                tile.className = "af-pack-ag-tile";
                tile.onclick = () => navigate("family", { family: f });
                const alias = ensureFontFace(getPrimaryPreviewUrl(f), f.canonicalId || f.id, f.isVariable);
                const glyph = document.createElement("div");
                glyph.className = "af-pack-ag-glyph";
                if (alias) glyph.style.fontFamily = `"${alias}", sans-serif`;
                glyph.textContent = (f.supports_arabic && (f.script === "AR" || isArabicPack)) ? "أب" : "Ag";
                const nm = document.createElement("div");
                nm.className = "af-pack-ag-name";
                nm.textContent = f.family;
                const st = document.createElement("div");
                st.className = "af-pack-ag-style";
                st.textContent = f.foundry || "Regular";
                tile.appendChild(glyph);
                tile.appendChild(nm);
                tile.appendChild(st);
                tilesHost.appendChild(tile);
            });
        }

        if ($("pk-count-lbl")) $("pk-count-lbl").textContent = `${packFonts.length} ${packFonts.length === 1 ? "font" : "fonts"}`;
        const pkInputEl = $("pk-sample-input");
        if (pkInputEl) {
            pkInputEl.value = isArabicPack ? DEFAULT_ARABIC_SPECIMEN : DEFAULT_LATIN_SPECIMEN;
            pkInputEl.dir = isArabicPack ? "rtl" : "ltr";
        }
        let pkMode = "list";
        const renderPackList = () => {
            const host = $("af-pack-fonts-list");
            if (!host) return;
            const rawInput = pkInputEl?.value || (isArabicPack ? DEFAULT_ARABIC_SPECIMEN : DEFAULT_LATIN_SPECIMEN);
            if (pkInputEl) pkInputEl.dir = hasRtlText(rawInput) ? "rtl" : "ltr";
            const sz = Number($("pk-size-slider")?.value || 36);
            if ($("pk-size-val")) $("pk-size-val").textContent = String(sz);
            host.innerHTML = "";
            if (pkMode === "grid") {
                host.className = "af-cards-grid";
                const frag = document.createDocumentFragment();
                packFonts.forEach((f) => frag.appendChild(buildFontCard(f, { forceArabicSpecimen: isArabicPack })));
                host.appendChild(frag);
            } else {
                host.className = "af-pack-fonts-list";
                const frag = document.createDocumentFragment();
                packFonts.forEach((f) => {
                    const row = document.createElement("div");
                    row.className = "af-pack-spec-row";
                    row.onclick = () => navigate("family", { family: f });
                    const alias = ensureFontFace(getPrimaryPreviewUrl(f), f.canonicalId || f.id, f.isVariable);
                    const isAr = f.supports_arabic || f.script === "AR" || f.script === "AR/EN";
                    const txt = isAr && !hasArabic(rawInput) && isArabicPack ? DEFAULT_ARABIC_SPECIMEN : rawInput;
                    const dir = (hasRtlText(txt) || (isAr && isArabicPack)) ? "rtl" : "ltr";
                    row.innerHTML = `<div class="af-pack-spec-meta"><strong>${f.family}</strong><span>${f.foundry || ""}</span><span class="af-blue-link">View family</span></div><div class="af-pack-spec-sample" style="${alias ? `font-family:'${alias}', sans-serif;` : ""}font-size:${sz}px" dir="${dir}">${txt}</div>`;
                    frag.appendChild(row);
                });
                host.appendChild(frag);
            }
        };

        if ($("pk-mode-list")) {
            $("pk-mode-list").onclick = () => {
                pkMode = "list";
                $("pk-mode-list").classList.add("active");
                $("pk-mode-grid")?.classList.remove("active");
                renderPackList();
            };
        }
        if ($("pk-mode-grid")) {
            $("pk-mode-grid").onclick = () => {
                pkMode = "grid";
                $("pk-mode-grid").classList.add("active");
                $("pk-mode-list")?.classList.remove("active");
                renderPackList();
            };
        }
        if ($("pk-sample-input")) $("pk-sample-input").oninput = renderPackList;
        if ($("pk-size-slider")) $("pk-size-slider").oninput = renderPackList;
        if ($("af-pack-download-all")) {
            $("af-pack-download-all").onclick = async () => {
                if (!window.fontVault?.v8DownloadMirror) return;
                const btn = $("af-pack-download-all");
                btn.disabled = true;
                let ok = 0;
                for (const f of packFonts) {
                    if (f.downloaded) { ok++; continue; }
                    btn.textContent = `Downloading ${ok + 1}/${packFonts.length}…`;
                    const r = await window.fontVault.v8DownloadMirror({ familyId: f.canonicalId || f.id, activateAfter: false }).catch(() => null);
                    if (r?.ok) {
                        if (r.family) Object.assign(f, r.family);
                        f.downloaded = true;
                        ok++;
                    }
                }
                btn.disabled = false;
                btn.textContent = "Download font pack";
                toast(`Downloaded ${ok} of ${packFonts.length} fonts in pack`);
            };
        }
        renderPackList();
    }

    // ==================== DEDICATED FOUNDRY DETAIL PAGE ====================
    function openFoundryPage(foundryName) {
        const clean = String(foundryName || "").trim();
        if (!clean) return;
        state.activeFoundry = clean;
        if ($("af-foundry-back")) $("af-foundry-back").onclick = () => navigate("foundries");
        if ($("af-foundry-title")) $("af-foundry-title").textContent = clean;

        const fnFonts = state.families.filter((f) => String(f.foundry || "").toLowerCase() === clean.toLowerCase());
        const isVerified = fnFonts.some((f) => f.verifiedFoundry);
        if ($("af-foundry-meta-count")) $("af-foundry-meta-count").textContent = `${fnFonts.length} ${fnFonts.length === 1 ? "font family" : "font families"}`;
        if ($("af-foundry-meta-status")) $("af-foundry-meta-status").textContent = isVerified ? "Verified Foundry" : "Independent Studio";

        const bioEl = $("af-foundry-bio");
        const webLink = $("af-foundry-web-link");
        const bannerImg = $("af-foundry-banner-img");
        const logoBox = $("af-foundry-logo-box");
        if (bannerImg) {
            bannerImg.classList.add("hidden");
            bannerImg.removeAttribute("src");
        }
        if (logoBox) {
            logoBox.textContent = getFoundryMonogram(clean);
        }
        if (bioEl) bioEl.textContent = "";
        if (webLink) webLink.classList.add("hidden");

        window.fontVault?.getFoundryProfile?.(clean).then((r) => {
            if (r?.ok && r.profile) {
                if (bioEl && r.profile.description && !r.profile.isGeneric) bioEl.textContent = r.profile.description;
                if (webLink && r.profile.url) {
                    webLink.textContent = `Visit the ${clean} website ›`;
                    webLink.classList.remove("hidden");
                    webLink.onclick = () => window.fontVault.openExternalUrl(r.profile.url);
                }
                if (bannerImg && r.profile.bannerUrl) {
                    bannerImg.onload = () => bannerImg.classList.remove("hidden");
                    bannerImg.onerror = () => bannerImg.classList.add("hidden");
                    bannerImg.src = r.profile.bannerUrl;
                }
                if (logoBox && r.profile.logoUrl) {
                    const lImg = document.createElement("img");
                    lImg.alt = clean;
                    lImg.onload = () => {
                        logoBox.textContent = "";
                        logoBox.appendChild(lImg);
                    };
                    lImg.src = r.profile.logoUrl;
                }
            }
        }).catch(() => {});

        let fnMode = "grid";
        const renderFoundryGrid = () => {
            const host = $("af-foundry-cards");
            if (!host) return;
            const sortVal = $("fn-sort-dd")?.value || "featured";
            const sorted = fnFonts.slice().sort((a, b) => {
                if (sortVal === "az") return String(a.family || "").localeCompare(String(b.family || ""));
                if (sortVal === "styles") return (b.stylesCount || 1) - (a.stylesCount || 1);
                return (b.popScore || 0) - (a.popScore || 0);
            });
            const prevMode = state.viewMode;
            const prevSample = state.sampleText;
            const prevSize = state.fontSize;
            state.viewMode = fnMode;
            if ($("fn-sample-input")?.value) state.sampleText = $("fn-sample-input").value;
            if ($("fn-size-slider")?.value) {
                state.fontSize = Number($("fn-size-slider").value);
                if ($("fn-size-val")) $("fn-size-val").textContent = String(state.fontSize);
            }
            host.classList.toggle("is-list", fnMode === "list");
            host.innerHTML = "";
            const frag = document.createDocumentFragment();
            sorted.slice(0, 120).forEach((f) => frag.appendChild(buildFontCard(f)));
            host.appendChild(frag);
            state.viewMode = prevMode;
            state.sampleText = prevSample;
            state.fontSize = prevSize;
        };

        if ($("fn-mode-list")) {
            $("fn-mode-list").onclick = () => {
                fnMode = "list";
                $("fn-mode-list").classList.add("active");
                $("fn-mode-grid")?.classList.remove("active");
                renderFoundryGrid();
            };
        }
        if ($("fn-mode-grid")) {
            $("fn-mode-grid").onclick = () => {
                fnMode = "grid";
                $("fn-mode-grid").classList.add("active");
                $("fn-mode-list")?.classList.remove("active");
                renderFoundryGrid();
            };
        }
        if ($("fn-sample-input")) $("fn-sample-input").oninput = renderFoundryGrid;
        if ($("fn-size-slider")) $("fn-size-slider").oninput = renderFoundryGrid;
        if ($("fn-sort-dd")) $("fn-sort-dd").onchange = renderFoundryGrid;
        renderFoundryGrid();
    }

    // ==================== ROUTE 5: 4-MODE RECOMMENDATIONS HUB ====================
    const REC_PAGE_SIZE = 24;

    function fisherYatesShuffle(arr) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = a[i];
            a[i] = a[j];
            a[j] = tmp;
        }
        return a;
    }

    function matchesRecFilters(f) {
        if (!f || isJunkFamilyName(f.family) || isIconFont(f)) return false;
        if (state.recScript === "AR" && !f.supports_arabic) return false;
        if (state.recScript === "EN" && f.script === "AR") return false;
        if (state.recClass && state.recClass !== "ALL") {
            if (!f.catSet || !f.catSet.has(state.recClass)) return false;
        }
        return true;
    }

    function buildInspirationCandidates() {
        const pop = state.discover?.popularity || {};
        const shelves = pop.shelves || {};
        // Exclude top-25 overexposed defaults so Inspire Me surfaces genuinely fresh typefaces
        const overexposed = new Set([
            ...(Array.isArray(shelves.popularOverall) ? shelves.popularOverall.slice(0, 25) : []),
            ...(Array.isArray(shelves.popularArabic) ? shelves.popularArabic.slice(0, 12) : []),
        ]);
        const poolObj = pop.inspirationPool || {};
        const rawIds = [
            ...(Array.isArray(poolObj.global) ? poolObj.global : []),
            ...(Array.isArray(poolObj.arabic) ? poolObj.arabic : []),
        ];
        const out = [];
        const seen = new Set();
        for (const cid of rawIds) {
            if (!cid || overexposed.has(cid) || seen.has(cid)) continue;
            const fam = state.v8ById.get(`v8_${cid}`) || state.v8ById.get(cid);
            if (!fam || !matchesRecFilters(fam)) continue;
            seen.add(cid);
            out.push(fam);
        }
        // Enrich with verified/quality catalog fonts matching the active filter if pool is small
        if (out.length < 48) {
            for (const f of state.families) {
                const cid = f.canonicalId || f.id;
                if (!cid || overexposed.has(cid) || seen.has(cid)) continue;
                if (!matchesRecFilters(f)) continue;
                if (!getPrimaryPreviewUrl(f)) continue;
                if ((f.popScore || 0) < 12 && !f.verifiedFoundry) continue;
                seen.add(cid);
                out.push(f);
                if (out.length >= 240) break;
            }
        }
        return out;
    }

    function pushNewInspirationShuffle() {
        const candidates = buildInspirationCandidates();
        const entry = {
            ids: fisherYatesShuffle(candidates).map((f) => f.id),
            script: state.recScript || "ALL",
            cls: state.recClass || "ALL",
        };
        if (state.recHistoryIdx < state.recHistory.length - 1) {
            state.recHistory = state.recHistory.slice(0, state.recHistoryIdx + 1);
        }
        state.recHistory.push(entry);
        if (state.recHistory.length > 25) {
            state.recHistory.shift();
        }
        state.recHistoryIdx = state.recHistory.length - 1;
        state.recPage = 1;
    }

    function buildTrendingCandidates() {
        const shelves = state.discover?.popularity?.shelves || {};
        const boostGlobal = new Map((shelves.trendingGlobal || []).map((id, i) => [id, 1000 - i]));
        const boostArabic = new Map((shelves.trendingArabic || []).map((id, i) => [id, 1000 - i]));
        const useAr = state.recScript === "AR";
        const out = [];
        for (const f of state.families) {
            if (!matchesRecFilters(f)) continue;
            if (!getPrimaryPreviewUrl(f)) continue;
            const cid = f.canonicalId || "";
            const boost = useAr ? (boostArabic.get(cid) || 0) : (boostGlobal.get(cid) || (f.supports_arabic ? (boostArabic.get(cid) || 0) * 0.6 : 0));
            const tScore = useAr
                ? (Number(f.arabicTrendingScore || 0) * 1.4 + Number(f.arabicScore || 0) * 0.3)
                : (Number(f.trendingScore || 0) * 1.3 + Number(f.featuredScore || f.popScore || 0) * 0.25);
            if (boost <= 0 && tScore <= 5) continue;
            out.push({ f, s: boost + tScore });
        }
        out.sort((a, b) => b.s - a.s);
        return out.slice(0, 240).map((x) => x.f);
    }

    function collectUserSeedFamilies() {
        const seeds = [];
        const seen = new Set();
        const addFam = (f) => {
            if (!f || !f.id || seen.has(f.id)) return;
            seen.add(f.id);
            seeds.push(f);
        };
        for (const fid of state.favorites || []) {
            const f = findFamily(fid);
            if (f) addFam(f);
        }
        for (const k of Object.keys(state.activationMap || {})) {
            const f = findFamily(k) || state.families.find((x) => x.localVaultId === k || x.family?.toLowerCase() === k.toLowerCase());
            if (f) addFam(f);
        }
        for (const col of state.collections || []) {
            for (const fid of col.familyIds || []) {
                const f = findFamily(fid);
                if (f) addFam(f);
            }
        }
        return seeds;
    }

    let forYouReqToken = 0;

    async function computeForYouRecommendations(forceRefresh = false) {
        const token = ++forYouReqToken;
        const seeds = collectUserSeedFamilies();
        state.recForYouSeeds = seeds;
        const sumEl = $("af-rec-foryou-summary");
        if (seeds.length === 0) {
            state.recForYouIds = [];
            if (sumEl) sumEl.textContent = "Favorite, activate, or save fonts to a Project to unlock personalized picks";
            renderRecommendationsPage({ skipForYouFetch: true });
            return;
        }
        if (!forceRefresh && Array.isArray(state.recForYouIds) && state.recForYouIds.length > 0) {
            renderRecommendationsPage({ skipForYouFetch: true });
            return;
        }
        const pickedSeeds = seeds.slice(0, 4);
        if (sumEl) sumEl.textContent = `Finding recommendations based on ${pickedSeeds.map((s) => s.family).join(", ")}…`;

        const seedSet = new Set(seeds.map((s) => s.canonicalId || s.id));
        const buckets = [];
        const reqSeed = state.recForYouSeed || 0;

        await Promise.all(pickedSeeds.map(async (sf) => {
            const cid = sf.canonicalId || String(sf.id).replace(/^v8_/, "");
            const list = [];
            try {
                const sim = await window.fontVault?.v8GetSimilarFonts?.({ familyId: cid, limit: 12, offset: 0, seed: reqSeed });
                if (sim?.ok && Array.isArray(sim.matches)) {
                    for (const m of sim.matches) {
                        if (m?.family) {
                            if (!state.v8ById.has(m.family.id)) state.v8ById.set(m.family.id, m.family);
                            list.push(m.family);
                        }
                    }
                }
            } catch {}
            try {
                const pr = await window.fontVault?.v9GetPairings?.(sf.id, { limit: 6 });
                if (pr?.ok && Array.isArray(pr.pairings)) {
                    for (const p of pr.pairings) {
                        const pf = findFamily(p.id || p.familyId || (p.canonicalId ? `v8_${p.canonicalId}` : ""));
                        if (pf) list.push(pf);
                    }
                }
            } catch {}
            if (list.length) buckets.push(list);
        }));

        if (token !== forYouReqToken) return;
        // Interleave across seed buckets for balanced diversity
        const merged = [];
        const seen = new Set(seedSet);
        const maxLen = buckets.reduce((m, b) => Math.max(m, b.length), 0);
        for (let i = 0; i < maxLen; i++) {
            for (const b of buckets) {
                const item = b[i];
                if (!item) continue;
                const key = item.canonicalId || item.id;
                if (seen.has(key)) continue;
                seen.add(key);
                merged.push(item.id);
            }
        }
        state.recForYouIds = merged;
        if (sumEl) {
            const names = pickedSeeds.map((s) => s.family).join(", ");
            sumEl.textContent = `Based on your favorites, active fonts & projects: ${names}${seeds.length > 4 ? ` +${seeds.length - 4} more` : ""}`;
        }
        renderRecommendationsPage({ skipForYouFetch: true });
    }

    function renderRecsPagination(totalPages) {
        const host = $("af-recs-pagination");
        if (!host) return;
        host.innerHTML = "";
        if (totalPages <= 1) return;
        const cur = state.recPage;
        const pages = new Set([1, totalPages, cur, cur - 1, cur + 1]);
        if (cur <= 3) [2, 3, 4].forEach((p) => pages.add(p));
        const sorted = [...pages].filter((p) => p >= 1 && p <= totalPages).sort((a, b) => a - b);

        if (cur > 1) {
            const prev = document.createElement("button");
            prev.type = "button";
            prev.className = "af-pill-outline";
            prev.textContent = "Prev";
            prev.onclick = () => {
                state.recPage--;
                renderRecommendationsPage({ skipForYouFetch: true });
                $("page-recommendations")?.scrollTo({ top: 0 });
            };
            host.appendChild(prev);
        }
        let last = 0;
        for (const p of sorted) {
            if (last && p - last > 1) {
                const ell = document.createElement("span");
                ell.textContent = "…";
                ell.style.padding = "0 4px";
                ell.style.color = "var(--ink-muted)";
                host.appendChild(ell);
            }
            const b = document.createElement("button");
            b.type = "button";
            b.className = "af-pg-num" + (p === cur ? " active" : "");
            b.textContent = String(p);
            b.onclick = () => {
                state.recPage = p;
                renderRecommendationsPage({ skipForYouFetch: true });
                $("page-recommendations")?.scrollTo({ top: 0 });
            };
            host.appendChild(b);
            last = p;
        }
        if (cur < totalPages) {
            const next = document.createElement("button");
            next.type = "button";
            next.className = "af-pill-outline";
            next.textContent = "Next";
            next.onclick = () => {
                state.recPage++;
                renderRecommendationsPage({ skipForYouFetch: true });
                $("page-recommendations")?.scrollTo({ top: 0 });
            };
            host.appendChild(next);
        }
    }

    function renderRecommendationsPage({ skipForYouFetch = false } = {}) {
        const mode = state.recMode || "inspire";
        document.querySelectorAll("#af-recs-tabs .af-recs-tab").forEach((b) => {
            const act = b.dataset.recMode === mode;
            b.classList.toggle("active", act);
            b.setAttribute("aria-selected", act ? "true" : "false");
        });

        const discPanel = $("af-recs-discover-panel");
        const matchPanel = $("af-recs-match-panel");
        const isMatch = mode === "match";
        discPanel?.classList.toggle("hidden", isMatch);
        matchPanel?.classList.toggle("hidden", !isMatch);
        if (isMatch) return;

        $("af-rec-inspire-controls")?.classList.toggle("hidden", mode !== "inspire");
        $("af-rec-trending-controls")?.classList.toggle("hidden", mode !== "trending");
        $("af-rec-foryou-controls")?.classList.toggle("hidden", mode !== "foryou");

        document.querySelectorAll("#af-rec-script-pills [data-rec-script]").forEach((b) => {
            b.classList.toggle("active", b.dataset.recScript === state.recScript);
        });
        document.querySelectorAll("#af-rec-class-pills [data-rec-class]").forEach((b) => {
            b.classList.toggle("active", b.dataset.recClass === state.recClass);
        });

        const grid = $("af-recs-discover-grid");
        const countEl = $("af-recs-count");
        if (!grid) return;

        let list = [];
        let showForYouEmptyBanner = false;

        if (mode === "inspire") {
            if (state.recHistory.length === 0 || state.recHistoryIdx < 0) {
                pushNewInspirationShuffle();
            }
            const curEntry = state.recHistory[state.recHistoryIdx];
            const curIds = Array.isArray(curEntry) ? curEntry : (curEntry?.ids || []);
            list = curIds.map((id) => findFamily(id)).filter((f) => f && matchesRecFilters(f));
            const backBtn = $("af-rec-hist-back");
            const fwdBtn = $("af-rec-hist-fwd");
            const posEl = $("af-rec-hist-pos");
            if (backBtn) backBtn.disabled = state.recHistoryIdx <= 0;
            if (fwdBtn) fwdBtn.disabled = state.recHistoryIdx >= state.recHistory.length - 1;
            if (posEl) posEl.textContent = `Set ${Math.max(1, state.recHistoryIdx + 1)} / ${Math.max(1, state.recHistory.length)}`;
        } else if (mode === "trending") {
            list = buildTrendingCandidates();
        } else if (mode === "foryou") {
            if (!skipForYouFetch && state.recForYouIds === null) {
                computeForYouRecommendations(false);
                return;
            }
            const seeds = collectUserSeedFamilies();
            if (seeds.length === 0) {
                showForYouEmptyBanner = true;
                // Surface a curated starter selection below the calm invitation banner
                list = buildInspirationCandidates().slice(0, 24);
            } else {
                list = (state.recForYouIds || []).map((id) => findFamily(id)).filter((f) => f && matchesRecFilters(f));
            }
        }

        if (countEl) {
            countEl.textContent = `${list.length.toLocaleString()} ${list.length === 1 ? "font" : "fonts"}`;
        }

        const totalPages = Math.max(1, Math.ceil(list.length / REC_PAGE_SIZE));
        if (state.recPage > totalPages) state.recPage = totalPages;
        const start = (state.recPage - 1) * REC_PAGE_SIZE;
        const slice = list.slice(start, start + REC_PAGE_SIZE);

        grid.innerHTML = "";
        if (showForYouEmptyBanner) {
            const banner = document.createElement("div");
            banner.className = "af-recs-empty-banner";
            banner.innerHTML = `<div><h3>Personalize your feed</h3><p>Favorite fonts, activate them in Adobe, or add them to a Project to tailor this tab to your taste. Here are curated picks to get started.</p></div>`;
            const goInspire = document.createElement("button");
            goInspire.type = "button";
            goInspire.className = "af-pill-solid";
            goInspire.textContent = "Try Inspire Me";
            goInspire.onclick = () => {
                state.recMode = "inspire";
                renderRecommendationsPage();
            };
            banner.appendChild(goInspire);
            grid.appendChild(banner);
        }

        if (slice.length === 0) {
            const empty = document.createElement("div");
            empty.className = "af-empty-state";
            empty.style.gridColumn = "1 / -1";
            empty.innerHTML = `<div class="af-empty-title">No matching recommendations</div><p class="af-empty-sub">Try switching script or style filters to broaden results.</p>`;
            grid.appendChild(empty);
            renderRecsPagination(1);
            return;
        }

        const frag = document.createDocumentFragment();
        for (const fam of slice) {
            frag.appendChild(buildFontCard(fam, { forceSpecimen: state.recScript === "AR", forceArabicSpecimen: state.recScript === "AR" }));
        }
        grid.appendChild(frag);
        renderRecsPagination(totalPages);
    }

    // ==================== ROUTE 6: VAULT ====================
    function renderVaultPage() {
        const grid = $("af-vault-cards");
        const sum = $("vault-summary-lbl");
        const dropHint = $("af-vault-drop-hint");
        const linkedPanel = $("af-vault-linked-panel");
        if (!grid) return;

        const allLocal = [...state.localFamilies];
        const activeList = allLocal.filter((f) => isActivated(f));
        const downloadedList = allLocal.filter((f) => Boolean(f.downloaded || f.catalogId || f.source === "snapshot_mirror" || f.source === "mirror"));

        if ($("vault-cnt-all")) $("vault-cnt-all").textContent = String(allLocal.length);
        if ($("vault-cnt-active")) $("vault-cnt-active").textContent = String(activeList.length);
        if ($("vault-cnt-downloaded")) $("vault-cnt-downloaded").textContent = String(downloadedList.length);

        document.querySelectorAll("#vault-tabs .af-vault-tab").forEach((b) => {
            const act = b.dataset.vaultTab === (state.vaultTab || "all");
            b.classList.toggle("active", act);
            b.setAttribute("aria-selected", act ? "true" : "false");
        });

        if (sum) sum.textContent = `${allLocal.length} local · ${Object.keys(state.activationMap).length} active in Adobe`;

        const isLinkedTab = state.vaultTab === "linked";
        linkedPanel?.classList.toggle("hidden", !isLinkedTab);
        grid.classList.toggle("hidden", isLinkedTab);

        // Update linked folder count badge asynchronously
        window.fontVault?.listWatchedFolders?.().then((res) => {
            const folders = Array.isArray(res?.watchedFolders)
                ? res.watchedFolders
                : (Array.isArray(res?.folders) ? res.folders : []);
            if ($("vault-cnt-linked")) $("vault-cnt-linked").textContent = String(folders.length);
            if (isLinkedTab && linkedPanel) {
                linkedPanel.innerHTML = "";
                if (folders.length === 0) {
                    linkedPanel.innerHTML = `<div class="af-empty-state"><div class="af-empty-title">No linked folders yet</div><p class="af-empty-sub">Click "Import Folder" above to link a local font directory in place.</p></div>`;
                } else {
                    for (const fld of folders) {
                        const p = typeof fld === "string" ? fld : (fld.path || fld.folderPath || "");
                        const cnt = typeof fld === "object" && typeof fld.fontCount === "number" ? `${fld.fontCount} fonts` : "Watched folder";
                        const card = document.createElement("div");
                        card.className = "af-vault-folder-card";
                        card.innerHTML = `<div style="min-width:0"><div class="af-vault-folder-path">${p}</div><div class="af-vault-folder-meta">${cnt}</div></div>`;
                        const acts = document.createElement("div");
                        acts.style.display = "inline-flex";
                        acts.style.gap = "8px";
                        const rev = document.createElement("button");
                        rev.type = "button";
                        rev.className = "af-pill-outline";
                        rev.textContent = "Open folder";
                        rev.onclick = () => window.fontVault?.revealPath?.(p);
                        const rem = document.createElement("button");
                        rem.type = "button";
                        rem.className = "af-pill-outline";
                        rem.textContent = "Remove";
                        rem.onclick = async () => {
                            await window.fontVault?.removeWatchedFolder?.(p);
                            renderVaultPage();
                        };
                        acts.appendChild(rev);
                        acts.appendChild(rem);
                        card.appendChild(acts);
                        linkedPanel.appendChild(card);
                    }
                }
            }
        }).catch(() => {});

        if (isLinkedTab) {
            dropHint?.classList.add("hidden");
            return;
        }

        let list = state.vaultTab === "active"
            ? activeList
            : state.vaultTab === "downloaded"
                ? downloadedList
                : allLocal;

        const vq = normalizeSearchText(state.vaultSearch || $("vault-search")?.value || "");
        if (vq) {
            list = list.filter((f) => normalizeSearchText(`${f.family || ""} ${f.foundry || ""}`).includes(vq));
        }

        const vsort = state.vaultSort || $("vault-sort")?.value || "recent";
        list = [...list].sort((a, b) => {
            if (vsort === "name") return String(a.family || "").localeCompare(String(b.family || ""));
            if (vsort === "styles") return (b.stylesCount || (b.faces || []).length || 1) - (a.stylesCount || (a.faces || []).length || 1);
            const ta = Date.parse(b.addedAt || b.updatedAt || 0) || 0;
            const tb = Date.parse(a.addedAt || a.updatedAt || 0) || 0;
            return ta - tb;
        });

        // Show dropzone hint ONLY when the local vault is empty (or while dragging via CSS .af-vault-drop-active)
        if (dropHint) {
            dropHint.classList.toggle("hidden", allLocal.length > 0);
        }

        grid.innerHTML = "";
        if (list.length === 0) {
            const empty = document.createElement("div");
            empty.className = "af-empty-state";
            empty.style.gridColumn = "1 / -1";
            empty.innerHTML = `<div class="af-empty-title">${vq ? "No matching local fonts" : "No fonts in this view"}</div><p class="af-empty-sub">${vq ? "Try a different search term." : "Import fonts, download from the catalog, or activate fonts in Adobe Creative Cloud."}</p>`;
            grid.appendChild(empty);
            return;
        }
        const frag = document.createDocumentFragment();
        for (const f of list.slice(0, 300)) frag.appendChild(buildFontCard(f, { inVault: true }));
        grid.appendChild(frag);
    }

    // ==================== ROUTE 7: FULL-PAGE FAMILY VIEW ====================
    const OT_LABELS = {
        calt: { name: "Contextual Alternates", before: "1x2 ->", after: "1×2 →", arBefore: "بسم", arAfter: "بـسـم", beforeCss: "'calt' 0", afterCss: "'calt' 1" },
        dnom: { name: "Denominators", before: "1/4", after: "₁/₄", beforeCss: "'dnom' 0", afterCss: "'dnom' 1" },
        frac: { name: "Standard Fractions", before: "1/2", after: "½", beforeCss: "'frac' 0", afterCss: "'frac' 1" },
        numr: { name: "Numerators", before: "3/4", after: "³⁄4", beforeCss: "'numr' 0", afterCss: "'numr' 1" },
        sinf: { name: "Scientific Inferiors", before: "CO2", after: "CO₂", beforeCss: "'sinf' 0", afterCss: "'sinf' 1" },
        ss01: { name: "Stylistic Set 1", before: "Ag 14", after: "Ag 14", arBefore: "س", arAfter: "سـ", beforeCss: "'ss01' 0", afterCss: "'ss01' 1" },
        ss02: { name: "Stylistic Set 2", before: "a g 4", after: "a g 4", arBefore: "٤", arAfter: "۴", beforeCss: "'ss02' 0", afterCss: "'ss02' 1" },
        subs: { name: "Subscript", before: "H2O", after: "H₂O", beforeCss: "'subs' 0", afterCss: "'subs' 1" },
        sups: { name: "Superscript", before: "x2", after: "x²", beforeCss: "'sups' 0", afterCss: "'sups' 1" },
        liga: { name: "Standard Ligatures", before: "fi fl", after: "ﬁ ﬂ", arBefore: "ل ا", arAfter: "لا", beforeCss: "'liga' 0", afterCss: "'liga' 1" },
        dlig: { name: "Discretionary Ligatures", before: "c t  s t", after: "ct ﬆ", beforeCss: "'dlig' 0", afterCss: "'dlig' 1" },
        smcp: { name: "Small Caps", before: "Abcd", after: "ᴀʙᴄᴅ", beforeCss: "'smcp' 0", afterCss: "'smcp' 1" },
        c2sc: { name: "Caps to Small Caps", before: "ABCD", after: "ᴀʙᴄᴅ", beforeCss: "'c2sc' 0", afterCss: "'c2sc' 1" },
        onum: { name: "Oldstyle Figures", before: "01234", after: "01234", beforeCss: "'lnum' 1, 'onum' 0", afterCss: "'onum' 1, 'lnum' 0", beforeVariant: "lining-nums", afterVariant: "oldstyle-nums" },
        lnum: { name: "Lining Figures", before: "01234", after: "01234", beforeCss: "'onum' 1, 'lnum' 0", afterCss: "'lnum' 1, 'onum' 0", beforeVariant: "oldstyle-nums", afterVariant: "lining-nums" },
        tnum: { name: "Tabular Figures", before: "1111", after: "1111", beforeCss: "'pnum' 1, 'tnum' 0", afterCss: "'tnum' 1, 'pnum' 0", beforeVariant: "proportional-nums", afterVariant: "tabular-nums" },
        rlig: { name: "Required Ligatures", before: "ل ا", after: "ﻻ", beforeCss: "'rlig' 0", afterCss: "'rlig' 1" },
        init: { name: "Initial Forms", before: "س", after: "سـ", beforeCss: "'init' 0", afterCss: "'init' 1" },
        medi: { name: "Medial Forms", before: "س", after: "ـسـ", beforeCss: "'medi' 0", afterCss: "'medi' 1" },
        fina: { name: "Final Forms", before: "س", after: "ـس", beforeCss: "'fina' 0", afterCss: "'fina' 1" },
    };

    function isDuplicateDescription(a, b) {
        const norm = (s) =>
            String(s || "")
                .toLowerCase()
                .replace(/[^a-z0-9\u0600-\u06ff\s]+/g, " ")
                .replace(/\s+/g, " ")
                .trim();
        const na = norm(a);
        const nb = norm(b);
        if (!na || !nb) return false;
        if (na === nb || na.includes(nb) || nb.includes(na)) return true;
        const wa = new Set(na.split(" ").filter((w) => w.length >= 3));
        const wb = new Set(nb.split(" ").filter((w) => w.length >= 3));
        if (wa.size === 0 || wb.size === 0) return false;
        let overlap = 0;
        for (const w of wa) if (wb.has(w)) overlap++;
        return overlap / Math.min(wa.size, wb.size) >= 0.7;
    }

    const GLYPH_CATEGORIES = [
        {
            name: "Arabic",
            arOnly: true,
            isArabicRange: true,
            chars: "ابتثجحخدذرزسشصضطظعغفقكلمنهويىةءآأؤإئپچڈڑژگکڤںہۂۃےۓ٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹،؛؟٪٫٬٭﷼۞ـًٌٍَُِّْﻻﻷﻹﻵﷲ",
        },
        { name: "Uppercase", chars: "ABCDEFGHIJKLMNOPQRSTUVWXYZ" },
        { name: "Uppercase Extended", chars: "ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞĀĂĄĆĈĊČĎĐĒĔĖĘĚĜĞĠĢĤĦĨĪĬĮİĲĴĶĹĻĽĿŁŃŅŇŌŎŐŒŔŖŘŚŜŞŠŢŤŦŨŪŬŮŰŲŴŶŸŹŻŽ" },
        { name: "Lowercase", chars: "abcdefghijklmnopqrstuvwxyz" },
        { name: "Lowercase Extended", chars: "ßàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿāăąćĉċčďđēĕėęěĝğġģĥħĩīĭįıĳĵķĺļľŀłńņňōŏőœŕŗřśŝşšţťŧũūŭůűųŵŷźżž" },
        { name: "Numbers", chars: "0123456789" },
        { name: "Punctuation", chars: ".,:;!?¡¿'\"‘’“”‚„‹›«»-–—_\\/()[]{}·•…§¶†‡" },
        { name: "Symbols", chars: "@#&*~^`|¦©®™°′″" },
        { name: "Mathematics", chars: "+−×÷=≠≈<>≤≥±∞√∫∂∆∏∑µπΩ%" },
        { name: "Fractions", chars: "½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞‰" },
        { name: "Superscript & Subscript", chars: "⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉ªº" },
        { name: "Currency Symbols", chars: "$¢£¤¥€₡₣₤₦₩₪₫₭₮₹₿₽" },
        { name: "Arrows", chars: "←↑→↓↖↗↘↙↔↕" },
        { name: "Cyrillic", chars: "ЁЄІЇЎАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюяёєіїўҐґ" },
        { name: "Letterlike Symbols & Number Forms", chars: "ℓ№℗℠Ω℮" },
        { name: "Geometric Shapes", chars: "■□▪▫▲△▼▽◆◇○●◎◊" },
        { name: "Miscellaneous Symbols & Dingbats", chars: "★☆♠♣♥♦♪♫✓✔✕✖" },
        { name: "Armenian", chars: "ԱԲԳԴԵԶԷԸԹԺԻԼԽԾԿՀՁՂՃՄՅՆՇՈՉՊՋՌՍՎՏՐՑՒՓՔՕՖ" },
        {
            name: "OpenType feature glyphs",
            collapsible: true,
            initialCount: 36,
            chars: "ﬀﬁﬂﬃﬄﬅﬆ",
            arChars: "ﻵﻶﻷﻸﻹﻺﻻﻼﷲ",
        },
    ];

    const glyphSupportCanvas = document.createElement("canvas");
    glyphSupportCanvas.width = 28;
    glyphSupportCanvas.height = 28;
    const glyphSupportCtx = glyphSupportCanvas.getContext("2d", { willReadFrequently: true });
    function isCharSupportedInFont(fontAlias, ch) {
        if (!glyphSupportCtx || !fontAlias) return true;
        try {
            const cp = ch.codePointAt(0) || 0;
            const isArabic =
                (cp >= 0x0600 && cp <= 0x06ff) ||
                (cp >= 0x0750 && cp <= 0x077f) ||
                (cp >= 0x08a0 && cp <= 0x08ff) ||
                (cp >= 0xfb50 && cp <= 0xfdff) ||
                (cp >= 0xfe70 && cp <= 0xfeff);

            if (isArabic) {
                const differsFrom = (fallback) => {
                    glyphSupportCtx.clearRect(0, 0, 28, 28);
                    glyphSupportCtx.font = `18px "${fontAlias}", "${fallback}"`;
                    glyphSupportCtx.fillText(ch, 2, 20);
                    const withAlias = glyphSupportCtx.getImageData(0, 0, 28, 28).data;

                    glyphSupportCtx.clearRect(0, 0, 28, 28);
                    glyphSupportCtx.font = `18px "${fallback}"`;
                    glyphSupportCtx.fillText(ch, 2, 20);
                    const bare = glyphSupportCtx.getImageData(0, 0, 28, 28).data;

                    let ink = 0;
                    for (let i = 3; i < withAlias.length; i += 4) {
                        if (withAlias[i] > 10) ink++;
                        if (Math.abs(withAlias[i] - bare[i]) > 8) return ink > 0 || true;
                    }
                    return false;
                };
                return differsFrom("Tahoma") || differsFrom("Times New Roman");
            }

            glyphSupportCtx.clearRect(0, 0, 28, 28);
            glyphSupportCtx.font = `18px "${fontAlias}", monospace`;
            glyphSupportCtx.fillText(ch, 2, 20);
            const a = glyphSupportCtx.getImageData(0, 0, 28, 28).data;

            glyphSupportCtx.clearRect(0, 0, 28, 28);
            glyphSupportCtx.font = `18px "${fontAlias}", serif`;
            glyphSupportCtx.fillText(ch, 2, 20);
            const b = glyphSupportCtx.getImageData(0, 0, 28, 28).data;

            let ink = 0;
            for (let i = 3; i < a.length; i += 4) {
                if (a[i] > 10) ink++;
                if (Math.abs(a[i] - b[i]) > 18) return false;
            }
            return ink > 0;
        } catch {
            return true;
        }
    }

    const glyphInspectCache = new Map();

    function renderGlyphMapForFamily(fam, availableFaces) {
        const weightSel = $("af-glyph-weight-select");
        const cellsHost = $("af-glyph-cells");
        const bigEl = $("af-glyph-big");
        const utfEl = $("af-glyph-utf");
        const htmlEl = $("af-glyph-html");
        const copyBtn = $("af-glyph-copy-btn");
        if (!weightSel || !cellsHost || !bigEl) return;

        // Only show weights actually downloaded or available for live preview
        const validFaces = availableFaces.filter((fc) => Boolean(fc?.file_path || fc?.previewUrl));
        const menuFaces = validFaces.length > 0 ? validFaces : [{ style: "Preview", weightClass: fam.weightMin || 400, file_path: getPrimaryPreviewUrl(fam) }];

        const prevIdx = Math.min(Number(weightSel.value) || 0, Math.max(0, menuFaces.length - 1));
        weightSel.innerHTML = "";
        menuFaces.forEach((fc, idx) => {
            const o = document.createElement("option");
            o.value = String(idx);
            o.textContent = `${fam.family} ${fc.style || "Regular"}`;
            weightSel.appendChild(o);
        });
        weightSel.value = String(prevIdx);

        let selectedChar = fam.supports_arabic ? "أ" : "A";
        let otExpanded = false;
        let renderToken = 0;

        const updateInspector = (item, fontAlias, fc) => {
            const ch = typeof item === "string" ? item : (item?.char || "");
            selectedChar = ch || item?.name || "";
            if (typeof item === "object" && item?.pathData && !item?.char) {
                bigEl.innerHTML = `<svg viewBox="${item.viewBox}" style="width:72px;height:72px;"><path d="${item.pathData}" fill="currentColor"/></svg>`;
                if (utfEl) utfEl.textContent = `GID ${item.gid}`;
                if (htmlEl) htmlEl.textContent = item.features?.length ? item.features.slice(0, 3).join(", ") : item.name;
                return;
            }
            bigEl.textContent = ch;
            if (fontAlias) bigEl.style.fontFamily = `'${fontAlias}', sans-serif`;
            bigEl.style.fontVariationSettings = fc?._fvs || "";
            bigEl.style.fontWeight = fc?.weightClass ? String(fc.weightClass) : "";
            const cp = ch.codePointAt(0) || 65;
            if (utfEl) utfEl.textContent = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
            if (htmlEl) htmlEl.textContent = `&#${cp};`;
        };

        const renderCellsForFaceIdx = async (idx) => {
            perfMark("glyphmap:render:start");
            const myToken = ++renderToken;
            const prevScroll = cellsHost.scrollTop || 0;
            const fc = menuFaces[idx] || menuFaces[0];
            const srcPath = fc?.file_path || fc?.previewUrl || getPrimaryPreviewUrl(fam);
            const fa = ensureFontFace(srcPath, `${fam.canonicalId || fam.id}_gm_${idx}`, Boolean(fam.isVariable || fc?.isVariable));
            if (fa && document.fonts?.load) {
                await document.fonts.load(`20px "${fa}"`).catch(() => {});
            }

            let inspected = null;
            if (srcPath && /\.(ttf|otf)(\?.*)?$/i.test(srcPath) && window.fontVault?.inspectGlyphs) {
                if (glyphInspectCache.has(srcPath)) {
                    inspected = glyphInspectCache.get(srcPath);
                } else {
                    const res = await window.fontVault.inspectGlyphs(srcPath).catch(() => null);
                    if (res?.ok) {
                        inspected = res;
                        glyphInspectCache.set(srcPath, res);
                    }
                }
            }
            if (myToken !== renderToken) return;

            const supportedSet = inspected?.supportedUnicodes ? new Set(inspected.supportedUnicodes) : null;
            const isArFam = Boolean(fam.supports_arabic || fam.script === "AR" || fam.script === "AR/EN");
            const isArabicCp = (cp) =>
                (cp >= 0x0600 && cp <= 0x06ff) ||
                (cp >= 0x0750 && cp <= 0x077f) ||
                (cp >= 0x08a0 && cp <= 0x08ff) ||
                (cp >= 0xfb50 && cp <= 0xfdff) ||
                (cp >= 0xfe70 && cp <= 0xfeff);

            const frag = document.createDocumentFragment();
            const cats = GLYPH_CATEGORIES.filter((c) => !c.arOnly || isArFam);
            cats.forEach((cat) => {
                let items = [];
                if (cat.collapsible && inspected?.featureGlyphs?.length) {
                    items = inspected.featureGlyphs.map((g) => ({ ...g }));
                } else {
                    let charsList = [...(cat.chars + (isArFam && cat.arChars ? cat.arChars : ""))];
                    if (cat.isArabicRange && supportedSet) {
                        const existing = new Set(charsList.map((c) => c.codePointAt(0)));
                        for (const cp of inspected.supportedUnicodes) {
                            if (isArabicCp(cp) && !existing.has(cp)) {
                                existing.add(cp);
                                try { charsList.push(String.fromCodePoint(cp)); } catch {}
                            }
                        }
                    }
                    if (supportedSet) {
                        charsList = charsList.filter((ch) => supportedSet.has(ch.codePointAt(0)));
                    } else if (fa) {
                        charsList = charsList.filter((ch) => isCharSupportedInFont(fa, ch));
                    }
                    items = charsList;
                }
                if (items.length === 0) return;

                const block = document.createElement("div");
                block.className = "af-glyph-cat-block";
                const h = document.createElement("h4");
                h.className = "af-glyph-cat-title";
                h.textContent = cat.name;
                const grid = document.createElement("div");
                grid.className = "af-glyph-grid";

                const drawGrid = () => {
                    grid.innerHTML = "";
                    const slice = (!cat.collapsible || otExpanded) ? items : items.slice(0, cat.initialCount || 36);
                    for (const it of slice) {
                        const btn = document.createElement("button");
                        btn.type = "button";
                        const isObj = typeof it === "object";
                        const ch = isObj ? (it.char || "") : it;
                        btn.className = "af-glyph-cell" + (ch && ch === selectedChar ? " active" : "");
                        if (isObj && it.pathData && !it.char) {
                            btn.innerHTML = `<svg viewBox="${it.viewBox}" class="af-glyph-svg"><path d="${it.pathData}" fill="currentColor"/></svg>`;
                        } else {
                            if (fa) btn.style.fontFamily = `'${fa}', sans-serif`;
                            if (fc?._fvs) btn.style.fontVariationSettings = fc._fvs;
                            if (fc?.weightClass) btn.style.fontWeight = String(fc.weightClass);
                            if (cat.collapsible) btn.style.fontFeatureSettings = '"liga" 1, "dlig" 1, "calt" 1, "ss01" 1';
                            btn.textContent = ch;
                        }
                        btn.onmouseenter = () => updateInspector(it, fa, fc);
                        btn.onclick = () => {
                            cellsHost.querySelectorAll(".af-glyph-cell.active").forEach((x) => x.classList.remove("active"));
                            btn.classList.add("active");
                            updateInspector(it, fa, fc);
                        };
                        grid.appendChild(btn);
                    }
                };
                drawGrid();
                block.appendChild(h);
                block.appendChild(grid);
                if (cat.collapsible && items.length > (cat.initialCount || 36)) {
                    const toggleBtn = document.createElement("button");
                    toggleBtn.type = "button";
                    toggleBtn.className = "af-glyph-show-more";
                    toggleBtn.textContent = otExpanded ? "⌃ Show less" : "⌄ Show all";
                    toggleBtn.onclick = () => {
                        otExpanded = !otExpanded;
                        toggleBtn.textContent = otExpanded ? "⌃ Show less" : "⌄ Show all";
                        drawGrid();
                    };
                    block.appendChild(toggleBtn);
                }
                frag.appendChild(block);
            });
            cellsHost.innerHTML = "";
            cellsHost.appendChild(frag);
            if (prevScroll > 0) cellsHost.scrollTop = prevScroll;
            updateInspector(selectedChar, fa, fc);
            perfMark("glyphmap:render:end");
            perfMeasure("glyphmap:render", "glyphmap:render:start", "glyphmap:render:end");
        };

        weightSel.onchange = () => renderCellsForFaceIdx(Number(weightSel.value) || 0);
        if (copyBtn) {
            copyBtn.onclick = async () => {
                await navigator.clipboard.writeText(selectedChar).catch(() => {});
                toast(`Copied "${selectedChar}"`);
            };
        }
        renderCellsForFaceIdx(prevIdx);
    }

    const posterLbState = { items: [], idx: 0, title: "", wired: false };

    function renderPosterLightboxItem() {
        const lb = $("af-poster-lightbox");
        const imgEl = $("af-lb-img");
        const titleEl = $("af-lb-title");
        const countEl = $("af-lb-counter");
        const prevBtn = $("af-lb-prev");
        const nextBtn = $("af-lb-next");
        const extBtn = $("af-lb-open-ext");
        if (!lb || !imgEl || posterLbState.items.length === 0) return;

        const cur = posterLbState.items[posterLbState.idx];
        imgEl.src = cur.src;
        if (titleEl) titleEl.textContent = posterLbState.title || "";
        if (countEl) countEl.textContent = `${posterLbState.idx + 1} / ${posterLbState.items.length}`;
        const multi = posterLbState.items.length > 1;
        prevBtn?.classList.toggle("hidden", !multi);
        nextBtn?.classList.toggle("hidden", !multi);
        const isHttp = /^https?:\/\//i.test(cur.rawUrl || "");
        extBtn?.classList.toggle("hidden", !isHttp);
        if (extBtn) {
            extBtn.onclick = isHttp ? () => window.fontVault?.openExternalUrl?.(cur.rawUrl) : null;
        }
    }

    function closePosterLightbox() {
        $("af-poster-lightbox")?.classList.add("hidden");
    }

    function stepPosterLightbox(delta) {
        const len = posterLbState.items.length;
        if (len <= 1) return;
        posterLbState.idx = (posterLbState.idx + delta + len) % len;
        renderPosterLightboxItem();
    }

    function ensurePosterLightboxWired() {
        if (posterLbState.wired) return;
        posterLbState.wired = true;
        const lb = $("af-poster-lightbox");
        $("af-lb-close")?.addEventListener("click", closePosterLightbox);
        $("af-lb-prev")?.addEventListener("click", (e) => { e.stopPropagation(); stepPosterLightbox(-1); });
        $("af-lb-next")?.addEventListener("click", (e) => { e.stopPropagation(); stepPosterLightbox(1); });
        lb?.addEventListener("click", (e) => {
            if (e.target === lb || e.target.classList.contains("af-lb-stage")) closePosterLightbox();
        });
        document.addEventListener("keydown", (e) => {
            if (!lb || lb.classList.contains("hidden")) return;
            if (e.key === "Escape") closePosterLightbox();
            else if (e.key === "ArrowLeft") stepPosterLightbox(-1);
            else if (e.key === "ArrowRight") stepPosterLightbox(1);
        });
    }

    function openPosterLightbox(items, startIndex = 0, familyName = "") {
        if (!Array.isArray(items) || items.length === 0) return;
        ensurePosterLightboxWired();
        posterLbState.items = items;
        posterLbState.idx = Math.max(0, Math.min(startIndex, items.length - 1));
        posterLbState.title = familyName;
        renderPosterLightboxItem();
        $("af-poster-lightbox")?.classList.remove("hidden");
    }

    function renderFamilyPosters(fam) {
        const grid = $("af-fam-posters-grid");
        const sec = $("sec-posters");
        if (!grid || !sec) return;
        const thumbs = getAllowedThumbs(fam);
        grid.innerHTML = "";
        if (thumbs.length === 0) {
            grid.innerHTML = `<div class="af-muted" style="font-size:13px;">Fetching verified showcase posters…</div>`;
            return;
        }
        thumbs.forEach((u) => {
            const img = document.createElement("img");
            img.src = toFileUrl(u);
            img.dataset.rawUrl = u;
            img.title = "Click to view full image";
            img.onerror = () => img.remove();
            img.addEventListener("click", () => {
                const liveImgs = [...grid.querySelectorAll("img")];
                const liveItems = liveImgs.map((el) => ({ src: el.currentSrc || el.src, rawUrl: el.dataset.rawUrl || el.src }));
                const idx = Math.max(0, liveImgs.indexOf(img));
                openPosterLightbox(liveItems, idx, fam.family);
            });
            grid.appendChild(img);
        });
    }

    function openFamilyPage(fam) {
        perfMark("family:open:start");
        state.currentFamily = fam;
        if (fam.isSnapshotCatalog && !fam._detailsLoaded && window.fontVault?.v8GetFontDetails) {
            const cid = fam.canonicalId || String(fam.id).replace(/^v8_/, "");
            const prevContrast = fam.contrast;
            const prevArStyles = fam.arStyles;
            const prevArTech = fam.arTech;
            const prevSets = {
                catSet: fam.catSet,
                arSet: fam.arSet,
                arTechSet: fam.arTechSet,
                tagSet: fam.tagSet,
                featSet: fam.featSet,
            };
            const prevPosterUrls = Array.isArray(fam.posterUrls) ? fam.posterUrls : null;
            const prevThumbnails = Array.isArray(fam.thumbnails) ? fam.thumbnails : null;
            window.fontVault.v8GetFontDetails(cid).then((dRes) => {
                if (!dRes?.ok || !dRes.family) return;
                Object.assign(fam, dRes.family, { _detailsLoaded: true });
                if (prevPosterUrls && prevPosterUrls.length > 0 && (!Array.isArray(fam.posterUrls) || fam.posterUrls.length === 0)) {
                    fam.posterUrls = prevPosterUrls;
                }
                if (prevThumbnails && prevThumbnails.length > 0 && (!Array.isArray(fam.thumbnails) || fam.thumbnails.length === 0)) {
                    fam.thumbnails = prevThumbnails;
                }
                fam.contrastLabel = typeof dRes.family.contrast === "string" ? dRes.family.contrast : "";
                fam.contrast = typeof dRes.family.contrastNum === "number"
                    ? dRes.family.contrastNum
                    : (typeof prevContrast === "number" ? prevContrast : 0);
                fam.arStyles = prevArStyles || normalizeArabicStyles(dRes.family.arabicStyles, fam.supports_arabic);
                fam.arTech = prevArTech || dRes.family.arabicTechFlags || [];
                fam.catSet = prevSets.catSet || new Set(normalizeCategories(dRes.family.categories || []));
                fam.arSet = prevSets.arSet || new Set(fam.arStyles);
                fam.arTechSet = prevSets.arTechSet || new Set(fam.arTech);
                fam.tagSet = prevSets.tagSet || new Set(dRes.family.tags || []);
                fam.featSet = prevSets.featSet || new Set((dRes.family.features || []).map((x) => String(x).toLowerCase()));
                if (state.currentFamily?.id === fam.id) openFamilyPage(fam);
            }).catch(() => {});
        }
        $("af-fam-title").textContent = fam.family;
        $("af-fam-designer").textContent = fam.designer ? `Designed by ${fam.designer}. ` : "";
        const fl = $("af-fam-foundry-link");
        fl.textContent = fam.foundry ? `From ${fam.foundry}` : "";
        fl.onclick = () => {
            if (!fam.foundry) return;
            navigate("foundry", { foundry: fam.foundry });
        };
        const stCount = fam.isVariable
            ? Math.max(fam.stylesCount || 1, Array.isArray(fam.faces) ? fam.faces.length : 0)
            : ((Array.isArray(fam.faces) && fam.faces.length > 0) ? fam.faces.length : (fam.stylesCount || 1));
        $("af-fam-styles-count").textContent = `· ${stCount} ${stCount === 1 ? "font" : "fonts"}`;

        // Favorite button
        const favBtn = $("af-fam-fav-btn");
        const syncFav = () => {
            const on = isFavorited(fam);
            favBtn.classList.toggle("is-fav", on);
            favBtn.querySelector(".af-heart").textContent = on ? "♥" : "♡";
        };
        syncFav();
        favBtn.onclick = () => {
            toggleFavorite(fam);
            syncFav();
        };

        const famPinBtn = $("af-fam-pin-btn");
        if (famPinBtn) {
            const syncPin = () => {
                const pinned = Boolean(window.KhototiFeatures?.comparePair?.isPinned?.(fam.id));
                famPinBtn.classList.toggle("is-fav", pinned);
                famPinBtn.textContent = pinned ? "⇄ Pinned" : "⇄ Compare";
            };
            syncPin();
            famPinBtn.onclick = () => {
                window.KhototiFeatures?.comparePair?.togglePin?.(fam);
                syncPin();
            };
        }
        const famPairBtn = $("af-fam-pair-btn");
        if (famPairBtn) {
            famPairBtn.onclick = () => window.KhototiFeatures?.comparePair?.openPairingsFor?.(fam);
        }
        const famColBtn = $("af-fam-col-btn");
        if (famColBtn) {
            const colsForFam = window.KhototiFeatures?.collections?.getCollectionsForFont?.(fam.id) || [];
            const inCol = Array.isArray(colsForFam) && colsForFam.length > 0;
            famColBtn.classList.toggle("is-in-collection", inCol);
            famColBtn.classList.toggle("is-fav", inCol);
            famColBtn.textContent = inCol ? `✓ Project (${colsForFam.length})` : "+ Project";
            famColBtn.onclick = () => window.KhototiFeatures?.collections?.openQuickAddPopover?.(fam, famColBtn);
        }

        // Separate Download vs Activate in Adobe buttons (Download no longer auto-activates!)
        const dlBtn = $("af-fam-download-btn");
        const actBtn = $("af-fam-activate-btn");
        const syncActionButtons = () => {
            const isDownloaded = Boolean(fam.downloaded || fam.localVaultId || !fam.isSnapshotCatalog);
            const active = isActivated(fam);
            if (dlBtn) {
                dlBtn.classList.toggle("hidden", isDownloaded);
                dlBtn.disabled = false;
                dlBtn.textContent = "Download";
            }
            if (actBtn) {
                actBtn.disabled = !isDownloaded;
                actBtn.title = isDownloaded ? "Activate or deactivate in Adobe Creative Cloud" : "Download font first to activate in Adobe";
                actBtn.textContent = active ? "Deactivate in Adobe" : "Activate in Adobe";
            }
        };
        syncActionButtons();
        if (dlBtn) {
            dlBtn.onclick = async () => {
                if (!window.fontVault?.v8DownloadMirror) return;
                dlBtn.disabled = true;
                dlBtn.textContent = "Downloading…";
                const res = await window.fontVault.v8DownloadMirror({
                    familyId: fam.canonicalId || fam.id,
                    activateAfter: false,
                });
                dlBtn.disabled = false;
                if (res?.ok) {
                    if (res.family && typeof res.family === "object") {
                        Object.assign(fam, res.family);
                    } else {
                        fam.downloaded = true;
                        fam.localVaultId = res.vaultFamily?.id || res.vaultFamilyId || fam.localVaultId;
                        if (res.faces) fam.faces = res.faces;
                    }
                    fam.previewWoff2Url = "";
                    if (res.activationMap) state.activationMap = res.activationMap;
                    const mirrorNote = res.switchedMirror && res.mirrorUsed
                        ? ` (switched to ${res.mirrorUsed.label || res.mirrorUsed.source})`
                        : "";
                    toast(`Downloaded ${fam.family}${mirrorNote} — ready to activate`);
                    openFamilyPage(fam);
                } else if (res?.externalOnly && res?.externalUrl) {
                    dlBtn.textContent = "Download";
                    window.fontVault.openExternalUrl(res.externalUrl);
                    const hint = res.passwordHint ? ` (password: ${res.passwordHint})` : "";
                    toast(`Opening ${res.mirror?.label || "source page"} in browser…${hint}`);
                } else {
                    dlBtn.textContent = "Download";
                    toast(res?.error || "No downloadable mirror available");
                }
            };
        }
        if (actBtn) {
            actBtn.onclick = async () => {
                await toggleActivateFamily(fam, actBtn);
                syncActionButtons();
            };
        }

        // Sources / Mirrors
        const srcBtn = $("af-fam-sources-btn");
        const srcMenu = $("af-fam-sources-menu");
        const mirrors = Array.isArray(fam.mirrors) ? fam.mirrors : [];
        if (mirrors.length > 0) {
            srcBtn.classList.remove("hidden");
            srcBtn.textContent = `Sources (${mirrors.length}) ▾`;
            srcMenu.innerHTML = "";
            mirrors.forEach((m) => {
                const b = document.createElement("button");
                b.type = "button";
                b.textContent = `${m.sourceLabel || m.source || "Source"} ↗`;
                b.onclick = () => window.fontVault.openExternalUrl(m.pageUrl || m.url);
                srcMenu.appendChild(b);
            });
        } else {
            srcBtn.classList.add("hidden");
        }

        // Interactive Type Tester + Variable/Weight Slider (smooth for Arabic & working for English)
        const preview = $("af-tester-preview");
        const faces = Array.isArray(fam.faces) && fam.faces.length > 0 ? fam.faces : [{ style: "Regular", weightClass: fam.weightMin || 400, file_path: getPrimaryPreviewUrl(fam) }];
        const hasVariableFace = faces.some((fc) => fc.isVariable && fc.file_path);
        const alias = ensureFontFace(getPrimaryPreviewUrl(fam), fam.canonicalId || fam.id, Boolean(fam.isVariable || hasVariableFace));
        preview.style.fontFamily = alias ? `"${alias}", sans-serif` : "";
        preview.style.fontSize = `${$("af-tester-size").value}px`;
        preview.style.fontWeight = "";
        preview.style.fontVariationSettings = "";
        preview.dir = fam.supports_arabic ? "rtl" : "ltr";
        preview.textContent = fam.supports_arabic ? "أبجد هوز · حروفي" : "Handgloves";
        preview.oninput = () => {
            const val = String(preview.textContent || "");
            if (!val.trim()) preview.dir = fam.supports_arabic ? "rtl" : "ltr";
            else preview.dir = hasRtlText(val) ? "rtl" : "ltr";
        };

        const isDownloadedFamily = Boolean(fam.downloaded || fam.localVaultId || !fam.isSnapshotCatalog);
        const axesBox = $("af-tester-axes");
        const axesHost = $("af-axes-container");
        const copyCssBtn = $("af-copy-css-btn");
        if (axesHost) axesHost.innerHTML = "";
        const axisVals = {};
        // Show Variable Axes slider whenever the font is variable:
        // - Active when downloaded & an fvar variable font file is present
        // - Greyed out & disabled if undownloaded or if the downloaded mirror only has static weights
        const isVarFamily = Boolean(fam.isVariable || fam.capabilities?.isVariable || hasVariableFace);
        const canSlideVar = isDownloadedFamily && hasVariableFace;
        if (isVarFamily) {
            axesBox?.classList.remove("hidden");
            axesBox?.classList.toggle("is-disabled", !canSlideVar);
            const varFaceObj = faces.find((fc) => fc.isVariable && Array.isArray(fc.variableAxes));
            const wghtAxis = varFaceObj?.variableAxes?.find((ax) => String(ax.tag || "").toLowerCase() === "wght");
            let wMin = Number(wghtAxis?.minValue ?? fam.weightMin ?? 100);
            let wMax = Number(wghtAxis?.maxValue ?? fam.weightMax ?? 900);
            if (!Number.isFinite(wMin) || !Number.isFinite(wMax) || wMin >= wMax) {
                wMin = 100;
                wMax = 900;
            }
            axisVals.wght = Math.max(wMin, Math.min(wMax, 400));
            const row = document.createElement("label");
            row.className = "af-rail-field";
            row.innerHTML = `<span>Weight (<span id="af-ax-w-val">${axisVals.wght}</span>)</span><input type="range" min="${wMin}" max="${wMax}" step="10" value="${axisVals.wght}" ${canSlideVar ? "" : "disabled"} />`;
            const inp = row.querySelector("input");
            let rafId = 0;
            inp.oninput = () => {
                if (!canSlideVar) return;
                axisVals.wght = Number(inp.value);
                $("af-ax-w-val").textContent = String(axisVals.wght);
                if (rafId) return;
                rafId = requestAnimationFrame(() => {
                    rafId = 0;
                    const w = axisVals.wght;
                    preview.style.fontFamily = alias ? `"${alias}", sans-serif` : "";
                    preview.style.fontWeight = String(w);
                    preview.style.fontVariationSettings = `"wght" ${w}`;
                });
            };
            axesHost?.appendChild(row);
            if (!canSlideVar && axesHost) {
                const hint = document.createElement("div");
                hint.className = "af-axes-lock-hint";
                hint.textContent = isDownloadedFamily
                    ? "Downloaded archive has static weights only (no variable file)"
                    : "Download font to unlock variable axes";
                axesHost.appendChild(hint);
            }
            if (copyCssBtn) {
                copyCssBtn.disabled = !canSlideVar;
                copyCssBtn.onclick = async () => {
                    const css = `font-variation-settings: "wght" ${axisVals.wght}; font-weight: ${axisVals.wght};`;
                    await navigator.clipboard.writeText(css).catch(() => {});
                    toast(`Copied ${css}`);
                };
            }
        } else if (axesBox) {
            axesBox.classList.add("hidden");
            axesBox.classList.remove("is-disabled");
        }

        // Weights list: for downloaded variable fonts (like Fraunces with 2 variable .ttf files),
        // expand fvar named instances (or standard wght stops) so all weights render individually;
        // for undownloaded fonts, keep ready-to-preview weights on TOP and blur the rest below.
        const wList = $("af-weights-list");
        wList.innerHTML = "";
        let expandedFaces = faces;
        if (isDownloadedFamily && faces.some((fc) => fc.isVariable && fc.file_path)) {
            const expanded = [];
            const seenRow = new Set();
            const stdStops = [
                [100, "Thin"],
                [200, "ExtraLight"],
                [300, "Light"],
                [400, "Regular"],
                [500, "Medium"],
                [600, "SemiBold"],
                [700, "Bold"],
                [800, "ExtraBold"],
                [900, "Black"],
            ];
            for (const fc of faces) {
                if (fc.isVariable && fc.file_path) {
                    const isIt = /italic|oblique/i.test(`${fc.style || ""} ${fc.ps || ""} ${fc.file_path || ""}`);
                    if (Array.isArray(fc.variableInstances) && fc.variableInstances.length > 0) {
                        for (const inst of fc.variableInstances) {
                            const coords = inst.coordinates || {};
                            const wVal = Math.round(Number(coords.wght ?? fc.weightClass ?? 400));
                            const rawName = String(inst.name || "").trim() || `${wVal}`;
                            const styleLbl = isIt && !/italic|oblique/i.test(rawName) ? `${rawName} Italic` : rawName;
                            const k = `${styleLbl.toLowerCase()}|${wVal}`;
                            if (seenRow.has(k)) continue;
                            seenRow.add(k);
                            const fvs = Object.entries(coords).map(([t, v]) => `"${t}" ${v}`).join(", ");
                            expanded.push({ ...fc, style: styleLbl, weightClass: wVal, _fvs: fvs || `"wght" ${wVal}` });
                        }
                    } else {
                        const wAx = (fc.variableAxes || []).find((a) => String(a.tag || "").toLowerCase() === "wght");
                        const lo = Number(wAx?.minValue ?? 100);
                        const hi = Number(wAx?.maxValue ?? 900);
                        for (const [wVal, nm] of stdStops) {
                            if (wVal < lo || wVal > hi) continue;
                            const styleLbl = isIt ? `${nm} Italic` : nm;
                            const k = `${styleLbl.toLowerCase()}|${wVal}`;
                            if (seenRow.has(k)) continue;
                            seenRow.add(k);
                            expanded.push({ ...fc, style: styleLbl, weightClass: wVal, _fvs: `"wght" ${wVal}` });
                        }
                    }
                } else {
                    const k = `${String(fc.style || "Regular").toLowerCase()}|${Number(fc.weightClass || 400)}`;
                    if (!seenRow.has(k)) {
                        seenRow.add(k);
                        expanded.push(fc);
                    }
                }
            }
            if (expanded.length > 0) expandedFaces = expanded;
        }
        // Sort weights cleanly Light (100) -> Black (900), upright before italic
        const sortByWeight = (arr) =>
            arr.slice().sort((a, b) => {
                const wa = Number(a.weightClass || 400);
                const wb = Number(b.weightClass || 400);
                if (wa !== wb) return wa - wb;
                const ia = /italic|oblique/i.test(a.style || "") ? 1 : 0;
                const ib = /italic|oblique/i.test(b.style || "") ? 1 : 0;
                return ia - ib;
            });

        const dedupeFaces = (arr) => {
            const seen = new Set();
            const out = [];
            for (const fc of arr) {
                if (!fc) continue;
                const key = `${String(fc.style || "Regular").trim().toLowerCase()}|${Number(fc.weightClass || 400)}`;
                if (seen.has(key)) continue;
                seen.add(key);
                out.push(fc);
            }
            return out;
        };
        let activeFaces = dedupeFaces(sortByWeight(expandedFaces));
        let lockedFaces = [];
        if (!isDownloadedFamily) {
            activeFaces = dedupeFaces(sortByWeight(expandedFaces.filter((fc) => fc && fc.isPreviewReady !== false && Boolean(fc.file_path || fc.previewUrl))));
            if (activeFaces.length === 0) {
                const primaryFace =
                    expandedFaces.find((fc) => /^(regular|normal|roman)$/i.test(fc.style || "") && (fc.file_path || fc.previewUrl)) ||
                    expandedFaces.find((fc) => Boolean(fc?.file_path || fc?.previewUrl)) ||
                    expandedFaces[0];
                activeFaces = primaryFace ? [primaryFace] : [];
            }
            const activeKeys = new Set(activeFaces.map((fc) => `${String(fc.style || "Regular").trim().toLowerCase()}|${Number(fc.weightClass || 400)}`));
            lockedFaces = dedupeFaces(
                sortByWeight(
                    expandedFaces.filter((fc) => !activeKeys.has(`${String(fc.style || "Regular").trim().toLowerCase()}|${Number(fc.weightClass || 400)}`))
                )
            );
        }
        const totalDisplayedRows = Math.max(1, activeFaces.length + lockedFaces.length);
        const finalStylesCount = (!isDownloadedFamily && fam.isVariable)
            ? Math.max(stCount, totalDisplayedRows)
            : totalDisplayedRows;
        $("af-fam-styles-count").textContent = `· ${finalStylesCount} ${finalStylesCount === 1 ? "font" : "fonts"}`;

        const renderWeightRow = (fc, locked, idx = 0) => {
            const r = document.createElement("div");
            r.className = "af-weight-row" + (locked ? " is-locked" : "");
            const fa = locked
                ? ""
                : ensureFontFace(fc.file_path || fc.previewUrl || getPrimaryPreviewUrl(fam), `${fam.canonicalId || fam.id}_w_${idx}_${fc.style || "reg"}`, Boolean(fam.isVariable || fc.isVariable));
            const rightMeta = locked
                ? `<span class="af-weight-lock-badge">Download to preview</span>`
                : `<span>${fc.weightClass || 400}</span>`;
            const varStyle = fc._fvs ? `;font-variation-settings:${fc._fvs};font-weight:${fc.weightClass || 400}` : "";
            r.innerHTML = `<div class="af-weight-meta"><span>${fam.family} ${fc.style || "Regular"}</span>${rightMeta}</div><div class="af-weight-spec${locked ? " is-blurred" : ""}" style="${fa ? `font-family:'${fa}', sans-serif` : ""}${varStyle}" dir="${fam.supports_arabic ? "rtl" : "ltr"}">${fam.supports_arabic ? "ولما كان تناسي حقوق الإنسان" : "The quick brown fox jumps over the lazy dog"}</div>`;
            if (!locked && fa) {
                r.style.cursor = "pointer";
                r.title = `Preview ${fam.family} ${fc.style || "Regular"} in tester`;
                r.addEventListener("click", () => {
                    window.KhototiFeatures?.opentypeLab?.clearFontOverride?.();
                    preview.dataset.kfUserWeight = "1";
                    preview.style.fontFamily = `"${fa}", sans-serif`;
                    if (fc._fvs) {
                        preview.style.fontVariationSettings = fc._fvs;
                        preview.style.fontWeight = String(fc.weightClass || 400);
                    } else {
                        preview.style.fontVariationSettings = "";
                        preview.style.fontWeight = "";
                    }
                    wList.querySelectorAll(".af-weight-row.is-selected").forEach((el) => el.classList.remove("is-selected"));
                    r.classList.add("is-selected");
                });
            }
            wList.appendChild(r);
        };
        (activeFaces.length > 0 ? activeFaces : [{ style: "Regular", weightClass: fam.weightMin || 400, file_path: getPrimaryPreviewUrl(fam) }]).forEach((fc, i) => renderWeightRow(fc, false, i));
        lockedFaces.forEach((fc, i) => renderWeightRow(fc, true, i + activeFaces.length));

        // Glyph map (only downloaded/available preview weights!)
        renderGlyphMapForFamily(fam, activeFaces);

        // Posters (trigger high-priority fetch!)
        renderFamilyPosters(fam);
        enqueuePosterFetch(fam.id, true);

        // Full description: show clean overview immediately, upgrade via getFontBio()
        // and clean out Google boilerplate + excessive blank lines; also load Foundry description!
        const cleanBioText = (t) =>
            String(t || "")
                .replace(/\r\n/g, "\n")
                .replace(/[ \t]*\n[ \t]*/g, "\n")
                .replace(/\n{2,}/g, "\n\n")
                .trim();

        const bioEl = $("af-fam-bio");
        const bioSrc = $("af-fam-bio-source");
        const fallbackOverview = buildInstantFontOverview(fam);
        const initialBio = cleanBioText(fam.fontDescription || "");
        bioEl.textContent = (initialBio && !/published in the Google Fonts open-source library/i.test(initialBio))
            ? initialBio
            : fallbackOverview;
        bioSrc.textContent = fam.fontDescriptionSource && fam.fontDescriptionSource !== "Google Fonts"
            ? fam.fontDescriptionSource
            : "Khototi Typeface Metadata";

        window.fontVault?.getFontBio?.(fam.id).then((res) => {
            if (state.currentFamily?.id !== fam.id) return;
            const d = cleanBioText(res?.description || "");
            if (
                res?.ok &&
                d.length >= 60 &&
                !/published in the Google Fonts open-source library/i.test(d) &&
                (bioEl.textContent === fallbackOverview || d.length > bioEl.textContent.length || res.source !== "Google Fonts")
            ) {
                bioEl.textContent = d;
                bioSrc.textContent = res.source ? `Source: ${res.source}` : "";
            }
        }).catch(() => {});

        // Foundry Description inside About (only shown when a real bio exists & not duplicating font bio!)
        const fAboutWrap = $("af-fam-foundry-about");
        const fAboutTitle = $("af-fam-foundry-about-title");
        const fAboutBio = $("af-fam-foundry-bio");
        if (fAboutWrap && fAboutTitle && fAboutBio) {
            fAboutWrap.classList.add("hidden");
            if (fam.foundry && isCleanFoundryName(fam.foundry)) {
                window.fontVault?.getFoundryProfile?.(fam.foundry).then((pRes) => {
                    if (state.currentFamily?.id !== fam.id) return;
                    const desc = cleanBioText(pRes?.profile?.description || "");
                    if (
                        pRes?.ok &&
                        desc &&
                        !pRes.profile?.isGeneric &&
                        !isDuplicateDescription(desc, bioEl.textContent)
                    ) {
                        fAboutTitle.textContent = fam.foundry;
                        fAboutBio.textContent = desc;
                        fAboutWrap.classList.remove("hidden");
                    }
                }).catch(() => {});
            }
        }

        // Languages
        const langsEl = $("af-fam-langs");
        langsEl.innerHTML = "";
        const langs = Array.isArray(fam.languages) && fam.languages.length > 0 ? fam.languages : (fam.supports_arabic ? ["Arabic", "Latin"] : ["Latin"]);
        langs.forEach((l) => {
            const p = document.createElement("span");
            p.className = "af-lang-pill";
            p.textContent = l;
            langsEl.appendChild(p);
        });

        // OpenType cards rendered using the ACTUAL font family (only real features; script-aware; collapsible > 6)
        const otGrid = $("af-fam-ot-grid");
        const otSec = $("sec-opentype");
        otGrid.innerHTML = "";
        const oldMoreBtn = $("af-ot-show-more-btn");
        if (oldMoreBtn) oldMoreBtn.remove();
        let feats = [...new Set((fam.features || []).map((x) => String(x).toLowerCase()))].filter((x) => OT_LABELS[x]);
        if (fam.supports_arabic) {
            ["init", "medi", "fina", "rlig"].forEach((af) => {
                if (!feats.includes(af)) feats.push(af);
            });
        }
        if (otSec) otSec.classList.toggle("hidden", feats.length === 0);
        const OT_COLLAPSE_LIMIT = 6;
        let otShowAll = false;
        const renderOtCards = () => {
            otGrid.innerHTML = "";
            const shown = otShowAll ? feats : feats.slice(0, OT_COLLAPSE_LIMIT);
            shown.forEach((tag) => {
                const info = OT_LABELS[tag];
                const beforeTxt = fam.supports_arabic && info.arBefore ? info.arBefore : info.before;
                const afterTxt = fam.supports_arabic && info.arAfter ? info.arAfter : info.after;
                const beforeFfs = info.beforeCss || `'${tag}' 0`;
                const afterFfs = info.afterCss || `'${tag}' 1`;
                const beforeVar = info.beforeVariant ? `;font-variant-numeric:${info.beforeVariant}` : "";
                const afterVar = info.afterVariant ? `;font-variant-numeric:${info.afterVariant}` : "";
                const c = document.createElement("div");
                c.className = "af-ot-card";
                c.dataset.otTag = tag;
                const fontCss = alias ? `font-family:'${alias}', sans-serif;` : "";
                const isArOt = Boolean(fam.supports_arabic && (hasArabic(beforeTxt) || hasArabic(afterTxt)));
                c.innerHTML = `<div class="af-ot-card-head"><span>${info.name}</span><span class="af-ot-tag">${tag}</span></div><div class="af-ot-preview${isArOt ? " is-rtl" : ""}" style="${fontCss}"><span class="af-ot-before" dir="${isArOt ? "rtl" : "ltr"}" style="font-feature-settings:${beforeFfs}${beforeVar}">${beforeTxt}</span><span class="af-ot-arrow" aria-hidden="true">→</span><span class="af-ot-after" dir="${isArOt ? "rtl" : "ltr"}" style="font-feature-settings:${afterFfs}${afterVar}">${afterTxt}</span></div>`;
                otGrid.appendChild(c);
            });
        };
        renderOtCards();
        if (feats.length > OT_COLLAPSE_LIMIT && otSec) {
            const moreBtn = document.createElement("button");
            moreBtn.id = "af-ot-show-more-btn";
            moreBtn.type = "button";
            moreBtn.className = "af-pill-outline";
            moreBtn.style.marginTop = "14px";
            moreBtn.textContent = `Show more (${feats.length - OT_COLLAPSE_LIMIT} more)`;
            moreBtn.onclick = () => {
                otShowAll = !otShowAll;
                moreBtn.textContent = otShowAll ? "Show less" : `Show more (${feats.length - OT_COLLAPSE_LIMIT} more)`;
                renderOtCards();
            };
            otSec.appendChild(moreBtn);
        }

        // Recommendations (Similar fonts — 3-tier hybrid with Shuffle, Pagination & Arrows)
        const recsSec = $("sec-recs");
        const recsRow = $("af-fam-recs-row");
        recsRow.innerHTML = "";
        recsSec?.classList.add("hidden");
        const cid = fam.canonicalId || String(fam.id).replace(/^v8_/, "");
        let famRecsOffset = 0;
        let famRecsSeed = 0;
        let famRecsTotal = 0;
        const REC_BATCH = 12;

        const appendRecCards = (matches, replace = false) => {
            if (replace) recsRow.innerHTML = "";
            else recsRow.querySelector(".af-rec-load-more")?.remove();

            matches.forEach((m) => {
                const mf = m.family;
                if (!mf) return;
                if (!state.v8ById.has(mf.id)) state.v8ById.set(mf.id, mf);
                const c = document.createElement("button");
                c.type = "button";
                c.className = "af-rec-card";
                c.onclick = () => navigate("family", { family: mf });
                const al = ensureFontFace(getPrimaryPreviewUrl(mf), mf.canonicalId || mf.id, mf.isVariable);
                const fClean = normalizeFoundryDisplay(mf.foundry || "") || "Independent";
                c.innerHTML = `<div class="af-rec-spec" style="${al ? `font-family:'${al}', sans-serif` : ""}" dir="${mf.supports_arabic ? "rtl" : "ltr"}">${mf.supports_arabic ? "أبجد هوز" : "Champagne"}</div><div class="af-fc-name">${mf.family}</div><div class="af-fc-foundry">${fClean}</div>`;
                recsRow.appendChild(c);
            });

            if (famRecsOffset < famRecsTotal) {
                const moreCard = document.createElement("button");
                moreCard.type = "button";
                moreCard.className = "af-rec-load-more";
                moreCard.innerHTML = `<span>Load more</span><span style="font-size:11.5px;opacity:0.7;">${Math.max(0, famRecsTotal - famRecsOffset)} remaining</span>`;
                moreCard.onclick = () => fetchFamilyRecs({ append: true });
                recsRow.appendChild(moreCard);
            }
        };

        const fetchFamilyRecs = ({ append = false } = {}) => {
            if (!append) famRecsOffset = 0;
            const reqOff = famRecsOffset;
            const reqSeed = famRecsSeed;
            window.fontVault?.v8GetSimilarFonts?.({
                familyId: cid,
                limit: REC_BATCH,
                offset: reqOff,
                seed: reqSeed,
            }).then((res) => {
                if (state.currentFamily?.id !== fam.id || !res?.ok) return;
                const list = (res.matches || []).filter((m) => m?.family);
                famRecsTotal = Number(res.total || list.length);
                famRecsOffset = reqOff + list.length;
                if (!append && list.length === 0) {
                    recsSec?.classList.add("hidden");
                    return;
                }
                recsSec?.classList.remove("hidden");
                appendRecCards(list, !append);
                if (!append) recsRow.scrollTo({ left: 0, behavior: "smooth" });
            }).catch(() => {
                if (!append) recsSec?.classList.add("hidden");
            });
        };

        if ($("af-fam-recs-prev")) {
            $("af-fam-recs-prev").onclick = () => {
                recsRow.scrollBy({ left: -Math.max(280, Math.round(recsRow.clientWidth * 0.78)), behavior: "smooth" });
            };
        }
        if ($("af-fam-recs-next")) {
            $("af-fam-recs-next").onclick = () => {
                const nearEnd = recsRow.scrollLeft + recsRow.clientWidth >= recsRow.scrollWidth - 80;
                if (nearEnd && famRecsOffset < famRecsTotal) {
                    fetchFamilyRecs({ append: true });
                }
                recsRow.scrollBy({ left: Math.max(280, Math.round(recsRow.clientWidth * 0.78)), behavior: "smooth" });
            };
        }
        if ($("af-fam-recs-shuffle")) {
            $("af-fam-recs-shuffle").onclick = () => {
                famRecsSeed = (famRecsSeed === 0 ? Math.floor(Date.now() % 900000) + 1 : famRecsSeed + 7919);
                fetchFamilyRecs({ append: false });
            };
        }
        if ($("af-fam-recs-explore")) {
            $("af-fam-recs-explore").onclick = () => {
                clearAllFilters();
                if (fam.supports_arabic) {
                    state.language = "AR";
                    if ($("flt-language")) $("flt-language").value = "AR";
                    syncSamplePresetForLanguage();
                }
                const firstCat = Array.isArray(fam.categories) ? fam.categories.find((c) => c && c !== "Symbol & Icon") : "";
                if (firstCat) state.classes.add(firstCat);
                syncFilterButtons();
                navigate("browse");
            };
        }

        fetchFamilyRecs({ append: false });

        // Interactive OpenType, Variable Axes & Arabic QA Lab (v9)
        try {
            window.KhototiFeatures?.opentypeLab?.mountOnFamily?.(fam);
        } catch {}

        // Scroll page to top
        $("page-family").scrollTo({ top: 0 });
        perfMark("family:open:end");
        perfMeasure("family:open", "family:open:start", "family:open:end");
    }

    // ==================== HYDRATE DATA ====================
    function normalizeSlimRow(r, prefixes) {
        const ref = (val) => {
            if (!val) return "";
            if (val.startsWith("L:")) return (prefixes?.localPreview || "") + val.slice(2);
            if (val.startsWith("C:")) return (prefixes?.cachePreview || "") + val.slice(2);
            if (val.startsWith("R:")) return (prefixes?.r2Preview || "") + val.slice(2);
            return val;
        };
        const hasAr = (r.sc || []).some((s) => /arab/i.test(s));
        const hasEn = (r.sc || []).some((s) => /latin/i.test(s));
        const normCats = normalizeCategories(r.ct || []);
        const feats = (r.fe || []).map((x) => String(x).toLowerCase());
        const normArs = normalizeArabicStyles(r.ar || [], hasAr);
        const arTech = extractArabicTechFlags(r, hasAr);
        const tags = (r.tg || []).map((x) => String(x));
        const normFoundry = normalizeFoundryDisplay(r.fn || "");
        const xhBucket = getXHeightBucket({ xHeight: r.xh, xHeightRatio: r.xhr });
        return {
            id: `v8_${r.c}`,
            canonicalId: r.c,
            isSnapshotCatalog: true,
            family: r.f || r.s || r.c,
            slug: r.s,
            foundry: normFoundry,
            foundryTier: r.ft || 0,
            verifiedFoundry: Boolean(r.vf),
            script: hasAr && hasEn ? "AR/EN" : hasAr ? "AR" : "EN",
            supports_arabic: hasAr,
            languages: r.lg || [],
            stylesCount: r.st || 1,
            isVariable: Boolean(r.v),
            isColor: Boolean(r.cl),
            capsOnly: Boolean(r.cp),
            hasItalic: Boolean(r.it),
            weightMin: r.w0 || 400,
            weightMax: r.w1 || r.w0 || 400,
            visualWeight: typeof r.vw === "number" ? r.vw : null,
            widthMin: r.wd || 2,
            widthMax: r.wd1 || r.wd || 2,
            xHeight: xhBucket,
            xHeightRatio: typeof r.xhr === "number" ? r.xhr : null,
            xHeightBasis: r.xhb || null,
            contrast: r.cn || 0,
            contrastRatio: typeof r.cnr === "number" ? r.cnr : null,
            subStyle: r.ss || null,
            isBrokenOrSymbol: Boolean(r.bs),
            categories: normCats,
            catSet: new Set(normCats),
            features: r.fe || [],
            featSet: new Set(feats),
            arStyles: normArs,
            arSet: new Set(normArs),
            arTech,
            arTechSet: new Set(arTech),
            tags,
            tagSet: new Set(tags),
            popScore: r.p || 0,
            trendingScore: r.tr || 0,
            featuredScore: Number(r.fs ?? r.p ?? 0) || 0,
            arabicScore: Number(r.as ?? 0) || 0,
            arabicTrendingScore: Number(r.at ?? 0) || 0,
            arabicFeaturedScore: Number(r.af ?? 0) || 0,
            releaseYear: Number(r.yr ?? 0) || 0,
            previewWoff2Url: ref(r.pv),
            previewLightUrl: ref(r.pvL),
            previewBoldUrl: ref(r.pvB),
            previewWeight: r.pvW || 400,
            _search: normalizeSearchText(`${r.f || ""} ${normFoundry} ${r.fn || ""} ${tags.join(" ")} ${r.ss || ""}`),
        };
    }

    function populateDynamicFacets() {
        const foundryMeta = new Map();
        const arCounts = new Map();
        const arTechCounts = new Map();
        const subStyleCounts = new Map();
        const tagCounts = new Map();
        for (const f of state.families) {
            const rawFn = f.isSnapshotCatalog ? (f.foundry || "") : normalizeFoundryDisplay(f.foundry || "");
            if (rawFn) {
                const key = rawFn.toLowerCase();
                let entry = foundryMeta.get(key);
                if (!entry) {
                    entry = { display: rawFn, count: 0, trusted: false };
                    foundryMeta.set(key, entry);
                }
                entry.count += 1;
                if (f.verifiedFoundry || (f.foundryTier || 0) >= 3) entry.trusted = true;
            }
            if (f.supports_arabic) {
                (f.arStyles || []).forEach((s) => arCounts.set(s, (arCounts.get(s) || 0) + 1));
                (f.arTech || []).forEach((tf) => arTechCounts.set(tf, (arTechCounts.get(tf) || 0) + 1));
            }
            if (f.subStyle) subStyleCounts.set(f.subStyle, (subStyleCounts.get(f.subStyle) || 0) + 1);
            (f.tags || []).forEach((t) => tagCounts.set(t, (tagCounts.get(t) || 0) + 1));
        }

        // Searchable Foundries Combobox (trusted foundries first, then count desc, then A-Z)
        const cleanFoundries = [...foundryMeta.values()]
            .filter((e) => isCleanFoundryName(e.display))
            .sort((a, b) => {
                if (a.trusted !== b.trusted) return a.trusted ? -1 : 1;
                if (b.count !== a.count) return b.count - a.count;
                return a.display.localeCompare(b.display);
            })
            .map((e) => e.display);

        const comboInput = $("flt-foundry-input");
        const comboToggle = $("flt-foundry-toggle");
        const comboMenu = $("flt-foundry-menu");
        if (comboInput && comboMenu) {
            const renderComboOptions = (filterText = "") => {
                const q = normalizeSearchText(filterText);
                const list = cleanFoundries.filter((n) => !q || normalizeSearchText(n).includes(q)).slice(0, 120);
                comboMenu.innerHTML = "";
                const addOpt = (val, label) => {
                    const b = document.createElement("button");
                    b.type = "button";
                    const sel = state.foundry === val;
                    b.className = "af-combo-opt" + (sel ? " selected" : "");
                    const chk = document.createElement("span");
                    chk.className = "af-combo-check";
                    chk.textContent = sel ? "✓" : "";
                    const lbl = document.createElement("span");
                    lbl.textContent = label;
                    b.appendChild(chk);
                    b.appendChild(lbl);
                    b.onclick = (ev) => {
                        ev.stopPropagation();
                        state.foundry = val;
                        comboInput.value = val;
                        comboMenu.classList.add("hidden");
                        state.page = 1;
                        renderBrowsePage();
                    };
                    comboMenu.appendChild(b);
                };
                if (!q) addOpt("", "All foundries");
                list.forEach((n) => addOpt(n, n));
            };
            comboInput.onfocus = () => {
                renderComboOptions(comboInput.value);
                comboMenu.classList.remove("hidden");
            };
            comboInput.oninput = () => {
                renderComboOptions(comboInput.value);
                comboMenu.classList.remove("hidden");
            };
            if (comboToggle) {
                comboToggle.onclick = (ev) => {
                    ev.stopPropagation();
                    const open = !comboMenu.classList.contains("hidden");
                    if (open) comboMenu.classList.add("hidden");
                    else {
                        renderComboOptions("");
                        comboMenu.classList.remove("hidden");
                        comboInput.focus();
                    }
                };
            }
            document.addEventListener("click", (ev) => {
                if (!$("flt-foundry-combo")?.contains(ev.target)) {
                    comboMenu.classList.add("hidden");
                }
            });
        }

        const arHost = $("flt-ar-styles");
        if (arHost) {
            arHost.innerHTML = "";
            CANONICAL_ARABIC_STYLES.forEach((st) => {
                const count = arCounts.get(st.id) || 0;
                const b = document.createElement("button");
                b.type = "button";
                b.className = "af-ar-tile af-tag-pill" + (count === 0 ? " is-empty" : "") + (state.arStyles.has(st.id) ? " active" : "");
                b.dataset.val = st.id;
                b.dataset.count = String(count);
                b.title = `${st.en} · ${st.ar}`;
                const glyphBox = document.createElement("span");
                glyphBox.className = "af-ar-glyph-box";
                const glyph = document.createElement("span");
                glyph.className = `af-ar-glyph ar-g-${st.id}`;
                glyph.setAttribute("dir", "rtl");
                glyph.setAttribute("lang", "ar");
                glyph.textContent = st.arShort || st.ar;
                glyphBox.appendChild(glyph);
                const meta = document.createElement("span");
                meta.className = "af-ar-meta";
                const lbl = document.createElement("span");
                lbl.className = "af-ar-lbl";
                lbl.textContent = st.en;
                meta.appendChild(lbl);
                b.appendChild(glyphBox);
                b.appendChild(meta);
                b.onclick = () => {
                    if (state.arStyles.has(st.id)) state.arStyles.delete(st.id);
                    else state.arStyles.add(st.id);
                    b.classList.toggle("active", state.arStyles.has(st.id));
                    syncSamplePresetForLanguage();
                    state.page = 1;
                    renderBrowsePage();
                };
                arHost.appendChild(b);
            });
        }

        const arTechHost = $("flt-ar-tech");
        if (arTechHost) {
            arTechHost.innerHTML = "";
            ARABIC_TECH_FLAGS.forEach((flag) => {
                const count = arTechCounts.get(flag.id) || 0;
                const b = document.createElement("button");
                b.type = "button";
                b.className = "af-tag-pill" + (count === 0 ? " is-empty" : "") + (state.arTech.has(flag.id) ? " active" : "");
                b.dataset.val = flag.id;
                b.dataset.count = String(count);
                b.title = flag.title;
                const lbl = document.createElement("span");
                lbl.className = "af-pill-lbl";
                lbl.textContent = flag.label;
                b.appendChild(lbl);
                b.onclick = () => {
                    if (state.arTech.has(flag.id)) state.arTech.delete(flag.id);
                    else state.arTech.add(flag.id);
                    b.classList.toggle("active", state.arTech.has(flag.id));
                    syncSamplePresetForLanguage();
                    state.page = 1;
                    renderBrowsePage();
                };
                arTechHost.appendChild(b);
            });
        }

        const tagHost = $("flt-tags");
        if (tagHost) {
            tagHost.innerHTML = "";
            CANONICAL_TAGS.map((name) => [name, tagCounts.get(name) || 0])
                .sort((a, b) => b[1] - a[1])
                .forEach(([name, count]) => {
                    const b = document.createElement("button");
                    b.type = "button";
                    b.className = "af-tag-pill" + (count === 0 ? " is-empty" : "") + (state.tags.has(name) ? " active" : "");
                    b.dataset.val = name;
                    b.dataset.count = String(count);
                    b.title = name;
                    const lbl = document.createElement("span");
                    lbl.className = "af-pill-lbl";
                    lbl.textContent = name;
                    b.appendChild(lbl);
                    b.onclick = () => {
                        if (state.tags.has(name)) state.tags.delete(name);
                        else state.tags.add(name);
                        b.classList.toggle("active", state.tags.has(name));
                        state.page = 1;
                        renderBrowsePage();
                    };
                    tagHost.appendChild(b);
                });
        }
        const subStyleHost = $("flt-substyles");
        if (subStyleHost) {
            subStyleHost.innerHTML = "";
            const sortedSubs = [...subStyleCounts.entries()].sort((a, b) => b[1] - a[1]);
            sortedSubs.forEach(([name, count]) => {
                const b = document.createElement("button");
                b.type = "button";
                b.className = "af-tag-pill" + (state.subStyles.has(name) ? " active" : "");
                b.dataset.val = name;
                b.dataset.count = String(count);
                b.title = name;
                const lbl = document.createElement("span");
                lbl.className = "af-pill-lbl";
                lbl.textContent = name;
                b.appendChild(lbl);
                b.onclick = () => {
                    if (state.subStyles.has(name)) state.subStyles.delete(name);
                    else state.subStyles.add(name);
                    b.classList.toggle("active", state.subStyles.has(name));
                    state.page = 1;
                    renderBrowsePage();
                };
                subStyleHost.appendChild(b);
            });
        }
        syncFilterButtons();
    }

    async function boot() {
        perfMark("boot:start");
        try {
            window.fontVault?.signalFirstPaintReady?.();
        } catch {}
        perfMark("boot:first-paint");
        perfMeasure("boot:first-paint", "boot:start", "boot:first-paint");

        // Wire Navigation
        $("btn-home")?.addEventListener("click", () => navigate("home"));
        document.querySelectorAll(".af-nav-link").forEach((b) => b.addEventListener("click", () => navigate(b.dataset.route)));
        $("hero-go-recs")?.addEventListener("click", () => navigate("recommendations", { recMode: "match" }));
        $("hero-go-browse")?.addEventListener("click", () => navigate("browse"));
        $("af-top-cam-btn")?.addEventListener("click", () => navigate("recommendations", { recMode: "match" }));

        // Font Packs category filter pills
        document.querySelectorAll("#af-packs-filters [data-pack-cat]").forEach((btn) => {
            btn.addEventListener("click", () => {
                state.packCategory = btn.dataset.packCat || "all";
                renderPacksPage();
            });
        });

        // Foundries directory live search
        $("af-dir-search")?.addEventListener("input", (e) => {
            state.foundrySearch = e.target.value || "";
            renderFoundriesPage();
        });

        // 4-Mode Recommendations Hub listeners
        document.querySelectorAll("#af-recs-tabs .af-recs-tab").forEach((btn) => {
            btn.addEventListener("click", () => {
                state.recMode = btn.dataset.recMode || "inspire";
                state.recPage = 1;
                renderRecommendationsPage();
            });
        });
        $("af-rec-shuffle-btn")?.addEventListener("click", () => {
            pushNewInspirationShuffle();
            renderRecommendationsPage();
        });
        $("af-rec-hist-back")?.addEventListener("click", () => {
            if (state.recHistoryIdx > 0) {
                state.recHistoryIdx--;
                const entry = state.recHistory[state.recHistoryIdx];
                if (entry && !Array.isArray(entry)) {
                    state.recScript = entry.script || "ALL";
                    state.recClass = entry.cls || "ALL";
                }
                state.recPage = 1;
                renderRecommendationsPage();
            }
        });
        $("af-rec-hist-fwd")?.addEventListener("click", () => {
            if (state.recHistoryIdx < state.recHistory.length - 1) {
                state.recHistoryIdx++;
                const entry = state.recHistory[state.recHistoryIdx];
                if (entry && !Array.isArray(entry)) {
                    state.recScript = entry.script || "ALL";
                    state.recClass = entry.cls || "ALL";
                }
                state.recPage = 1;
                renderRecommendationsPage();
            }
        });
        $("af-rec-foryou-refresh")?.addEventListener("click", () => {
            state.recForYouSeed = (state.recForYouSeed === 0 ? Math.floor(Date.now() % 900000) + 1 : state.recForYouSeed + 7919);
            state.recPage = 1;
            computeForYouRecommendations(true);
        });
        document.querySelectorAll("#af-rec-script-pills [data-rec-script]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const nextScript = btn.dataset.recScript || "ALL";
                if (state.recScript === nextScript) return;
                state.recScript = nextScript;
                state.recPage = 1;
                if (state.recMode === "inspire") pushNewInspirationShuffle();
                renderRecommendationsPage({ skipForYouFetch: state.recMode === "foryou" && state.recForYouIds !== null });
            });
        });
        document.querySelectorAll("#af-rec-class-pills [data-rec-class]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const nextClass = btn.dataset.recClass || "ALL";
                if (state.recClass === nextClass) return;
                state.recClass = nextClass;
                state.recPage = 1;
                if (state.recMode === "inspire") pushNewInspirationShuffle();
                renderRecommendationsPage({ skipForYouFetch: state.recMode === "foryou" && state.recForYouIds !== null });
            });
        });

        // Vault Tabs, Search & Sort
        document.querySelectorAll("#vault-tabs .af-vault-tab").forEach((btn) => {
            btn.addEventListener("click", () => {
                state.vaultTab = btn.dataset.vaultTab || "all";
                renderVaultPage();
            });
        });
        $("vault-search")?.addEventListener("input", (e) => {
            state.vaultSearch = e.target.value || "";
            renderVaultPage();
        });
        $("vault-sort")?.addEventListener("change", (e) => {
            state.vaultSort = e.target.value || "recent";
            renderVaultPage();
        });

        // Settings Modal Tabs
        const setSettingsTab = (tabKey) => {
            state.settingsTab = tabKey || "general";
            document.querySelectorAll("#af-st-tabs .af-st-tab").forEach((b) => {
                const act = b.dataset.stTab === state.settingsTab;
                b.classList.toggle("active", act);
                b.setAttribute("aria-selected", act ? "true" : "false");
            });
            document.querySelectorAll("#af-settings-modal .af-st-pane").forEach((p) => {
                p.classList.toggle("hidden", p.dataset.stPane !== state.settingsTab);
            });
        };
        document.querySelectorAll("#af-st-tabs .af-st-tab").forEach((b) => {
            b.addEventListener("click", () => setSettingsTab(b.dataset.stTab));
        });
        $("af-fam-back")?.addEventListener("click", () => {
            const pv = state.prevView || { route: state.prevRoute || "browse", scrollTop: 0 };
            navigate(pv.route || "browse", {
                fromBack: true,
                restoreScroll: pv.scrollTop,
                pack: pv.pack,
                idx: pv.packIdx,
                foundry: pv.foundry,
            });
        });

        // Account / Menu dropdown
        const accBtn = $("af-account-btn");
        const accMenu = $("af-account-menu");
        accBtn?.addEventListener("click", (e) => {
            e.stopPropagation();
            accMenu?.classList.toggle("hidden");
        });
        document.addEventListener("click", () => {
            accMenu?.classList.add("hidden");
            $("af-fam-sources-menu")?.classList.add("hidden");
        });
        $("af-fam-sources-btn")?.addEventListener("click", (e) => {
            e.stopPropagation();
            $("af-fam-sources-menu")?.classList.toggle("hidden");
        });

        const syncThemeUiLabels = () => {
            const isDark = document.documentElement.dataset.theme === "dark";
            if ($("dd-toggle-theme")) $("dd-toggle-theme").textContent = isDark ? "Switch to Light Mode" : "Switch to Dark Mode";
            if ($("st-theme-label")) $("st-theme-label").textContent = isDark ? "Dark Mode" : "Light Mode";
        };
        syncThemeUiLabels();
        $("dd-toggle-theme")?.addEventListener("click", () => {
            const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
            document.documentElement.dataset.theme = next;
            localStorage.setItem("afv_theme", next);
            syncThemeUiLabels();
        });
        $("dd-filter-active")?.addEventListener("click", () => { clearAllFilters(); state.activeOnly = true; navigate("browse"); });
        $("dd-filter-favorites")?.addEventListener("click", () => { clearAllFilters(); state.favoritesOnly = true; navigate("browse"); });
        $("dd-toggle-icons")?.addEventListener("click", () => { clearAllFilters(); state.iconsOnly = true; navigate("browse"); });
        let baseCatalogRows = [];
        async function refreshLocalVaultState() {
            try {
                const st = await window.fontVault.getState();
                if (!st?.ok) return;
                state.localFamilies = st.families || [];
                state.activationMap = st.activationMap || {};
                state.localById.clear();
                state.localFamilies.forEach((f) => state.localById.set(f.id, f));
                updateHeaderActiveBadge();
                if (baseCatalogRows.length > 0) {
                    state.families = mergeLocalAndCatalog(baseCatalogRows);
                } else {
                    state.families = mergeLocalAndCatalog(state.families || []);
                }
                if (state.route === "about") renderVaultPage();
                if (state.route === "browse") renderBrowsePage();
            } catch {}
        }

        async function runLocalImport(mode) {
            try {
                toast(mode === "folder" ? "Select a folder to import…" : "Select font files or archives…");
                const res = await window.fontVault?.importLocalDialog?.(mode);
                if (!res || res.canceled) return res;
                await refreshLocalVaultState();
                const count = Number(res.parsedFaces || res.added || res.familiesAdded || 0);
                const skipped = Number(res.skippedFiles || 0);
                if (count > 0 && skipped > 0) {
                    toast(`Imported ${count} font face(s), skipped ${skipped} invalid file(s)`);
                } else if (count > 0) {
                    toast(`Imported ${count} font face(s) ✓`);
                } else if (skipped > 0) {
                    toast(`No valid fonts found — skipped ${skipped} invalid or empty file(s)`);
                } else if (mode === "folder") {
                    toast("Folder linked & scanned ✓");
                } else {
                    toast("No new font files imported");
                }
                return res;
            } catch (err) {
                toast("Import failed: " + (err?.message || "Unknown error"));
                return null;
            }
        }

        async function runWatchedSync() {
            toast("Syncing linked folders…");
            await window.fontVault?.refreshWatchedFolders?.();
            await refreshLocalVaultState();
            toast("Folders synced ✓");
        }

        $("dd-import-file")?.addEventListener("click", () => runLocalImport("files"));
        $("dd-import-folder")?.addEventListener("click", () => runLocalImport("folder"));
        $("dd-sync-folders")?.addEventListener("click", () => runWatchedSync());
        $("dd-open-data")?.addEventListener("click", () => window.fontVault?.openVaultDataFolder?.());
        $("vault-btn-import-file")?.addEventListener("click", () => runLocalImport("files"));
        $("vault-btn-import-folder")?.addEventListener("click", () => runLocalImport("folder"));
        $("vault-btn-sync")?.addEventListener("click", () => runWatchedSync());

        // Drag & drop import on the Vault window (folders, archives, font files, Telegram exports)
        const vaultPageEl = $("page-about");
        if (vaultPageEl) {
            let vaultDragDepth = 0;
            const clearDropHighlight = () => {
                vaultDragDepth = 0;
                vaultPageEl.classList.remove("af-vault-drop-active");
            };
            document.addEventListener("dragover", (e) => {
                if (state.route === "about") e.preventDefault();
            });
            document.addEventListener("drop", (e) => {
                if (state.route === "about" && !vaultPageEl.contains(e.target)) {
                    e.preventDefault();
                    clearDropHighlight();
                }
            });
            vaultPageEl.addEventListener("dragenter", (e) => {
                e.preventDefault();
                vaultDragDepth++;
                vaultPageEl.classList.add("af-vault-drop-active");
            });
            vaultPageEl.addEventListener("dragover", (e) => {
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
            });
            vaultPageEl.addEventListener("dragleave", (e) => {
                e.preventDefault();
                vaultDragDepth = Math.max(0, vaultDragDepth - 1);
                if (vaultDragDepth === 0) clearDropHighlight();
            });
            vaultPageEl.addEventListener("drop", async (e) => {
                e.preventDefault();
                clearDropHighlight();
                const files = Array.from(e.dataTransfer?.files || []);
                const pathsList = files
                    .map((f) => window.fontVault?.getPathForFile?.(f) || f.path || "")
                    .filter(Boolean);
                if (pathsList.length === 0) {
                    toast("Could not read dropped file or folder paths");
                    return;
                }
                try {
                    toast(`Importing ${pathsList.length} dropped item${pathsList.length === 1 ? "" : "s"}…`);
                    const res = await window.fontVault?.importLocalPaths?.(pathsList);
                    if (res?.ok && !res.canceled) {
                        const imp = Number(res.importedFamilies || 0);
                        const skip = Number(res.skippedFiles || 0);
                        if (imp > 0) {
                            toast(`Imported ${imp} font ${imp === 1 ? "family" : "families"}${skip > 0 ? ` (${skip} skipped)` : ""}`);
                        } else if (skip > 0) {
                            toast(`No fonts imported (${skip} unsupported or corrupt ${skip === 1 ? "file" : "files"} skipped)`);
                        } else {
                            toast("No new fonts found in dropped items");
                        }
                        await refreshLocalVaultState();
                    }
                } catch (err) {
                    toast(err?.message || "Drag-and-drop import failed");
                }
            });
        }

        // Search
        const topSearch = $("af-top-search");
        const topClear = $("af-top-search-clear");
        let sTimer = null;
        topSearch?.addEventListener("input", () => {
            topClear?.classList.toggle("hidden", !topSearch.value);
            clearTimeout(sTimer);
            sTimer = setTimeout(() => {
                state.search = topSearch.value;
                state.page = 1;
                if (state.route !== "browse") navigate("browse");
                else renderBrowsePage();
            }, 140);
        });
        $("af-top-search-form")?.addEventListener("submit", (e) => {
            e.preventDefault();
            clearTimeout(sTimer);
            state.search = topSearch.value;
            state.page = 1;
            navigate("browse");
        });
        topClear?.addEventListener("click", () => {
            clearTimeout(sTimer);
            topSearch.value = "";
            topClear.classList.add("hidden");
            state.search = "";
            state.page = 1;
            renderBrowsePage();
        });
        $("af-hero-form")?.addEventListener("submit", (e) => {
            e.preventDefault();
            state.search = $("af-hero-input").value.trim();
            topSearch.value = state.search;
            state.page = 1;
            navigate("browse");
        });

        // Sidebar collapse & Expand/Collapse all
        $("btn-collapse-sidebar")?.addEventListener("click", () => {
            $("af-sidebar")?.classList.add("hidden");
            $("btn-collapse-sidebar")?.setAttribute("aria-expanded", "false");
            $("btn-open-sidebar")?.classList.remove("hidden");
            $("btn-open-sidebar")?.setAttribute("aria-expanded", "false");
        });
        $("btn-open-sidebar")?.addEventListener("click", () => {
            $("af-sidebar")?.classList.remove("hidden");
            $("btn-collapse-sidebar")?.setAttribute("aria-expanded", "true");
            $("btn-open-sidebar")?.classList.add("hidden");
            $("btn-open-sidebar")?.setAttribute("aria-expanded", "true");
        });
        $("btn-expand-all")?.addEventListener("click", () => document.querySelectorAll("#af-sidebar .af-acc").forEach((d) => { d.open = true; }));
        $("btn-collapse-all")?.addEventListener("click", () => document.querySelectorAll("#af-sidebar .af-acc").forEach((d) => { d.open = false; }));

        // Filter bindings
        $("flt-language")?.addEventListener("change", (e) => {
            state.language = e.target.value;
            syncSamplePresetForLanguage();
            state.page = 1;
            renderBrowsePage();
        });
        document.querySelectorAll(".af-m-tile").forEach((b) => {
            b.addEventListener("click", () => {
                const k = b.dataset.class;
                if (state.classes.has(k)) state.classes.delete(k);
                else state.classes.add(k);
                b.classList.toggle("active", state.classes.has(k));
                state.page = 1;
                renderBrowsePage();
            });
        });
        document.querySelectorAll(".af-ot-tile").forEach((b) => {
            b.addEventListener("click", () => {
                const k = b.dataset.feat;
                if (state.features.has(k)) state.features.delete(k);
                else state.features.add(k);
                b.classList.toggle("active", state.features.has(k));
                state.page = 1;
                renderBrowsePage();
            });
        });
        document.querySelectorAll("[data-prop] button").forEach((b) => {
            b.addEventListener("click", () => {
                const group = b.parentElement;
                const prop = group.dataset.prop;
                const val = b.dataset.val;
                if (state[prop] === val) {
                    state[prop] = "";
                    b.classList.remove("active");
                } else {
                    state[prop] = val;
                    group.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
                }
                state.page = 1;
                renderBrowsePage();
            });
        });
        $("flt-tech-var")?.addEventListener("click", (e) => {
            state.techVar = !state.techVar;
            e.currentTarget.classList.toggle("active", state.techVar);
            state.page = 1;
            renderBrowsePage();
            document.querySelector(".af-browse-main")?.scrollTo({ top: 0 });
        });
        $("flt-tech-color")?.addEventListener("click", (e) => {
            state.techColor = !state.techColor;
            e.currentTarget.classList.toggle("active", state.techColor);
            state.page = 1;
            renderBrowsePage();
            document.querySelector(".af-browse-main")?.scrollTo({ top: 0 });
        });
        $("btn-clear-filters")?.addEventListener("click", () => { clearAllFilters(); renderBrowsePage(); });

        // Apply persisted Browse display defaults to toolbar controls on boot
        const syncBrowseDefaultControls = () => {
            $("btn-mode-list")?.classList.toggle("active", state.viewMode === "list");
            $("btn-mode-grid")?.classList.toggle("active", state.viewMode !== "list");
            const imgChk = $("chk-show-images");
            if (imgChk) imgChk.checked = Boolean(state.showImages);
            const szSlider = $("af-size-slider");
            if (szSlider) szSlider.value = String(state.fontSize);
            const szVal = $("af-size-val");
            if (szVal) szVal.textContent = String(state.fontSize);
        };
        syncBrowseDefaultControls();

        // View controls
        $("btn-mode-list")?.addEventListener("click", () => {
            state.viewMode = "list";
            $("btn-mode-list").classList.add("active");
            $("btn-mode-grid").classList.remove("active");
            renderBrowsePage();
        });
        $("btn-mode-grid")?.addEventListener("click", () => {
            state.viewMode = "grid";
            $("btn-mode-grid").classList.add("active");
            $("btn-mode-list").classList.remove("active");
            renderBrowsePage();
        });
        $("chk-show-images")?.addEventListener("change", (e) => {
            state.showImages = e.target.checked;
            renderBrowsePage();
        });
        $("af-sort")?.addEventListener("change", (e) => { state.sort = e.target.value; state.page = 1; renderBrowsePage(); });

        // Multi-preset Adobe Sample Text combobox (#af-sample-input preserved for QA tests)
        const sampleCombo = $("af-sample-combo");
        const sampleInput = $("af-sample-input");
        const sampleBadge = $("af-sample-preset-badge");
        const sampleToggle = $("af-sample-toggle");
        const sampleMenu = $("af-sample-menu");

        const updateSamplePresetBadge = () => {
            if (!sampleBadge) return;
            if (!state.sampleText.trim()) {
                sampleBadge.textContent = "Default";
                sampleBadge.title = "Native default specimen per font";
            } else if (state.samplePreset === "custom") {
                sampleBadge.textContent = "Custom";
                sampleBadge.title = "Custom sample text";
            } else {
                const p = SAMPLE_PRESET_BY_ID.get(state.samplePreset);
                sampleBadge.textContent = p ? p.label : "Custom";
                sampleBadge.title = p ? p.label : "Custom sample text";
            }
        };

        const applySampleTextToVisibleSpecimens = () => {
            document.querySelectorAll(".af-fc-specimen, .af-fc-hover-live").forEach((el) => {
                const fid = el.dataset.fid || el.closest("[data-fid]")?.dataset?.fid;
                const fam = fid ? findFamily(fid) : null;
                const specimen = getSpecimenTextAndDir(fam, state.sampleText);
                el.dir = specimen.dir;
                el.textContent = specimen.text;
            });
        };

        const closeSampleMenu = () => {
            if (!sampleMenu) return;
            sampleMenu.classList.add("hidden");
            sampleInput?.setAttribute("aria-expanded", "false");
            sampleToggle?.setAttribute("aria-expanded", "false");
        };

        const renderSampleMenu = () => {
            if (!sampleMenu) return;
            sampleMenu.innerHTML = "";
            const appendOption = (preset) => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.role = "option";
                const isSelected = preset.id === state.samplePreset && !preset.isCustomTrigger;
                btn.className = "af-sample-opt" + (isSelected ? " selected" : "");
                btn.dataset.presetId = preset.id;
                btn.setAttribute("aria-selected", isSelected ? "true" : "false");

                const check = document.createElement("span");
                check.className = "af-sample-opt-check";
                check.textContent = isSelected ? "✓" : "";

                const body = document.createElement("span");
                body.className = "af-sample-opt-body";
                const lbl = document.createElement("span");
                lbl.className = "af-sample-opt-lbl";
                lbl.textContent = preset.label;
                body.appendChild(lbl);

                if (!preset.isCustomTrigger && preset.text) {
                    const prev = document.createElement("span");
                    prev.className = "af-sample-opt-preview";
                    if (preset.rtl || hasRtlText(preset.text)) prev.dir = "rtl";
                    prev.textContent = preset.text;
                    body.appendChild(prev);
                }

                btn.appendChild(check);
                btn.appendChild(body);
                btn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    if (preset.isCustomTrigger) {
                        state.samplePreset = "custom";
                        updateSamplePresetBadge();
                        closeSampleMenu();
                        sampleInput?.focus();
                        sampleInput?.select();
                        return;
                    }
                    state.samplePreset = preset.id;
                    state.sampleText = preset.text;
                    if (sampleInput) sampleInput.value = preset.text;
                    updateSamplePresetBadge();
                    closeSampleMenu();
                    applySampleTextToVisibleSpecimens();
                });
                sampleMenu.appendChild(btn);
            };

            const appendGroup = (title, items) => {
                const hdr = document.createElement("div");
                hdr.className = "af-sample-group-lbl";
                hdr.textContent = title;
                sampleMenu.appendChild(hdr);
                items.forEach(appendOption);
            };

            const customItems = SAMPLE_PRESETS.filter((p) => p.group === "custom");
            const latinItems = SAMPLE_PRESETS.filter((p) => p.group === "latin");
            const arabicItems = SAMPLE_PRESETS.filter((p) => p.group === "arabic");
            const worldItems = SAMPLE_PRESETS.filter((p) => p.group === "world");

            customItems.forEach(appendOption);
            const sep0 = document.createElement("div");
            sep0.className = "af-sample-sep";
            sampleMenu.appendChild(sep0);

            appendGroup("Latin & Typography", latinItems);
            const sep1 = document.createElement("div");
            sep1.className = "af-sample-sep";
            sampleMenu.appendChild(sep1);

            appendGroup("Arabic (RTL)", arabicItems);
            const sep2 = document.createElement("div");
            sep2.className = "af-sample-sep";
            sampleMenu.appendChild(sep2);

            const worldToggle = document.createElement("button");
            worldToggle.type = "button";
            worldToggle.className = "af-sample-world-toggle";
            worldToggle.innerHTML = `<span>World scripts (${worldItems.length})</span><span>${state.sampleWorldExpanded ? "⌃" : "⌄"}</span>`;
            worldToggle.addEventListener("click", (ev) => {
                ev.stopPropagation();
                state.sampleWorldExpanded = !state.sampleWorldExpanded;
                renderSampleMenu();
            });
            sampleMenu.appendChild(worldToggle);
            if (state.sampleWorldExpanded) {
                worldItems.forEach(appendOption);
            }
        };

        const openSampleMenu = () => {
            if (!sampleMenu) return;
            renderSampleMenu();
            sampleMenu.classList.remove("hidden");
            sampleInput?.setAttribute("aria-expanded", "true");
            sampleToggle?.setAttribute("aria-expanded", "true");
        };

        sampleToggle?.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (!sampleMenu) return;
            if (sampleMenu.classList.contains("hidden")) openSampleMenu();
            else closeSampleMenu();
        });
        sampleMenu?.addEventListener("click", (ev) => ev.stopPropagation());
        sampleInput?.addEventListener("keydown", (ev) => {
            if (ev.key === "Escape") closeSampleMenu();
        });
        document.addEventListener("click", (ev) => {
            if (sampleCombo && !sampleCombo.contains(ev.target)) closeSampleMenu();
        });
        sampleInput?.addEventListener("input", (e) => {
            const val = e.target.value;
            state.sampleText = val;
            if (!val.trim()) {
                state.samplePreset = "";
            } else {
                const match = SAMPLE_PRESETS.find((p) => !p.isCustomTrigger && p.text === val);
                state.samplePreset = match ? match.id : "custom";
            }
            updateSamplePresetBadge();
            applySampleTextToVisibleSpecimens();
        });
        updateSamplePresetBadge();
        $("af-size-slider")?.addEventListener("input", (e) => {
            state.fontSize = Number(e.target.value);
            $("af-size-val").textContent = String(state.fontSize);
            document.querySelectorAll(".af-fc-specimen, .af-fc-hover-live").forEach((el) => { el.style.fontSize = `${state.fontSize}px`; });
        });
        $("af-dir-sort")?.addEventListener("change", () => renderFoundriesPage());

        // Family view controls
        $("af-tester-size")?.addEventListener("input", (e) => {
            $("af-tester-size-val").textContent = e.target.value;
            $("af-tester-preview").style.fontSize = `${e.target.value}px`;
        });
        $("af-tester-reset")?.addEventListener("click", () => {
            $("af-tester-size").value = "56";
            $("af-tester-size-val").textContent = "56";
            $("af-tester-preview").style.fontSize = "56px";
            $("af-tester-preview").textContent = state.currentFamily?.supports_arabic ? "أبجد هوز · حروفي" : "Handgloves";
        });
        document.querySelectorAll(".af-fam-tab").forEach((t) => {
            t.addEventListener("click", () => {
                document.querySelectorAll(".af-fam-tab").forEach((x) => x.classList.remove("active"));
                t.classList.add("active");
                $(t.dataset.sec)?.scrollIntoView({ behavior: "smooth", block: "start" });
            });
        });

        // Scroll-spy for Family Page tabs
        const famPageEl = $("page-family");
        const famTabs = Array.from(document.querySelectorAll(".af-fam-tab"));
        famPageEl?.addEventListener("scroll", () => {
            const atBottom = famPageEl.scrollTop + famPageEl.clientHeight >= famPageEl.scrollHeight - 24;
            const visibleTabs = famTabs.filter((tb) => {
                const sec = $(tb.dataset.sec);
                return sec && !sec.classList.contains("hidden");
            });
            let activeSec = visibleTabs[0]?.dataset.sec || famTabs[0]?.dataset.sec;
            if (atBottom && visibleTabs.length > 0) {
                activeSec = visibleTabs[visibleTabs.length - 1].dataset.sec;
            } else {
                const topEdge = famPageEl.getBoundingClientRect().top + 130;
                for (const tb of visibleTabs) {
                    const sec = $(tb.dataset.sec);
                    if (sec && sec.getBoundingClientRect().top <= topEdge) {
                        activeSec = tb.dataset.sec;
                    }
                }
            }
            famTabs.forEach((tb) => tb.classList.toggle("active", tb.dataset.sec === activeSec));
        }, { passive: true });

        $("af-glyph-metrics-chk")?.addEventListener("change", (e) => {
            $("af-glyph-metrics-lines")?.classList.toggle("hidden", !e.target.checked);
        });

        // Settings Gear Modal (Updates, General, Appearance, Catalog, Storage, Linked Folders, CC & Telegram)
        const stModal = $("af-settings-modal");
        let reloadCatalogIndex = null;

        const formatBytesMB = (bytes) => `${(Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(1)} MB`;

        function renderUpdateCard(info = state.latestUpdate) {
            const statusEl = $("af-settings-update-status");
            const notesEl = $("af-settings-update-notes");
            const installBtn = $("st-install-update");
            const dotEl = $("af-settings-update-dot");
            const hasUpdate = Boolean(info && info.ok && info.updateAvailable);
            dotEl?.classList.toggle("hidden", !hasUpdate);
            if (!statusEl) return;
            if (!info) {
                const verTxt = state.appVersion ? `v${state.appVersion}` : "current version";
                statusEl.textContent = `Running ${verTxt}. Click "Check for Updates" to check GitHub Releases.`;
                notesEl?.classList.add("hidden");
                installBtn?.classList.add("hidden");
                return;
            }
            if (!info.ok) {
                statusEl.textContent = `Update check failed: ${info.error || "Unable to reach GitHub Releases."}`;
                notesEl?.classList.add("hidden");
                installBtn?.classList.add("hidden");
                return;
            }
            if (info.updateAvailable) {
                const sizeHint = info.assetSize ? ` (${formatBytesMB(info.assetSize)})` : "";
                statusEl.textContent = `Update available: v${info.latestVersion} (you have v${info.currentVersion})${sizeHint}`;
                if (notesEl) {
                    if (info.releaseNotes && info.releaseNotes.trim()) {
                        notesEl.textContent = info.releaseNotes.trim();
                        notesEl.classList.remove("hidden");
                    } else {
                        notesEl.classList.add("hidden");
                    }
                }
                if (installBtn) {
                    installBtn.classList.toggle("hidden", !info.downloadUrl);
                    installBtn.disabled = state.isDownloadingUpdate;
                    installBtn.textContent = state.isDownloadingUpdate ? "Downloading…" : `Download & Install v${info.latestVersion}`;
                }
            } else {
                statusEl.textContent = `You're up to date (v${info.currentVersion || state.appVersion || ""}).`;
                notesEl?.classList.add("hidden");
                installBtn?.classList.add("hidden");
            }
        }

        function setCheckboxValue(id, val) {
            const el = $(id);
            if (el) el.checked = Boolean(val);
        }

        function syncSettingsControlsFromState(stRes, snapRes) {
            if (stRes?.appVersion) state.appVersion = stRes.appVersion;
            if (stRes?.savedConfigHint?.settings) state.settings = { ...stRes.savedConfigHint.settings };
            const s = state.settings || {};
            if ($("st-app-version") && state.appVersion) $("st-app-version").textContent = `v${state.appVersion}`;
            setCheckboxValue("st-auto-check-updates", s.autoCheckUpdates !== false);
            setCheckboxValue("st-launch-at-login", Boolean(s.launchAtLogin));
            setCheckboxValue("st-minimize-to-tray", s.minimizeToTray !== false);
            setCheckboxValue("st-start-minimized", Boolean(s.startMinimized));
            setCheckboxValue("st-auto-launch-adobe", s.autoLaunchWithAdobePlugin !== false);
            setCheckboxValue("st-auto-watch-folders", s.autoWatchImportedFolders !== false);
            setCheckboxValue("st-link-in-place", s.linkImportedFoldersInPlace !== false);
            syncThemeUiLabels();
            if ($("st-default-view")) $("st-default-view").value = (() => {
                try { return localStorage.getItem("afv_default_view") === "list" ? "list" : "grid"; } catch { return "grid"; }
            })();
            if ($("st-default-size")) {
                const sz = (() => {
                    try { return String(Number(localStorage.getItem("afv_default_font_size")) || 36); } catch { return "36"; }
                })();
                const sel = $("st-default-size");
                if ([...sel.options].some((o) => o.value === sz)) sel.value = sz;
                else sel.value = "36";
            }
            setCheckboxValue("st-default-show-images", (() => {
                try { return localStorage.getItem("afv_default_show_images") !== "0"; } catch { return true; }
            })());
            const catEl = $("af-settings-catalog-status");
            if (catEl) {
                const man = snapRes?.manifest || snapRes?.localManifest || null;
                const count = man?.counts?.canonicalFonts || baseCatalogRows.length || state.families.length || 0;
                const gen = man?.generatedAt ? new Date(man.generatedAt).toLocaleDateString() : "";
                catEl.textContent = count > 0
                    ? `${count.toLocaleString()} catalog fonts${gen ? ` · Snapshot updated ${gen}` : ""}`
                    : "Catalog snapshot not loaded yet.";
            }
            const rootEl = $("af-settings-root-path");
            if (rootEl) {
                const p = stRes?.rootConfig?.activeRoot || stRes?.vaultDataDir || "";
                rootEl.textContent = p || "Default AppData vault location";
                rootEl.title = p || "";
            }
            const adEl = $("af-settings-adobe-status");
            if (adEl && stRes) {
                const writable = Boolean(stRes.adobeCommonWritable);
                const activeCount = Object.values(stRes.activationMap || {}).filter(Boolean).length;
                adEl.textContent = `Creative Cloud: ${writable ? "Common Fonts writable" : "Read-only — click Unlock below"} · ${activeCount} active`;
            }
            renderUpdateCard();
        }

        async function refreshSettingsModal() {
            syncSettingsControlsFromState(null, null);
            const [stRes, snapRes, wfRes, tgRes] = await Promise.all([
                window.fontVault?.getState?.().catch(() => null),
                window.fontVault?.v8GetSnapshotState?.({ light: true }).catch(() => null),
                window.fontVault?.listWatchedFolders?.().catch(() => null),
                window.fontVault?.tgGetStatus?.().catch(() => null),
            ]);
            if (stRes?.ok) {
                state.activationMap = stRes.activationMap || state.activationMap;
                updateHeaderActiveBadge();
            }
            syncSettingsControlsFromState(stRes, snapRes);
            const fHost = $("af-settings-folders");
            if (fHost) {
                const list = wfRes?.watchedFolders || [];
                fHost.innerHTML = "";
                if (list.length === 0) {
                    fHost.innerHTML = `<div class="af-muted" style="font-size:12.5px;">No linked folders yet.</div>`;
                } else {
                    list.forEach((wf) => {
                        const fp = typeof wf === "string" ? wf : wf.path;
                        const row = document.createElement("div");
                        row.className = "af-folder-row";
                        const span = document.createElement("span");
                        span.className = "af-folder-path";
                        span.title = fp;
                        span.textContent = fp;
                        row.appendChild(span);
                        const rm = document.createElement("button");
                        rm.type = "button";
                        rm.className = "af-blue-link";
                        rm.textContent = "Remove";
                        rm.onclick = async () => {
                            await window.fontVault.removeWatchedFolder(fp);
                            refreshSettingsModal();
                        };
                        row.appendChild(rm);
                        fHost.appendChild(row);
                    });
                }
            }
            const tgEl = $("af-settings-tg-status");
            if (tgEl) {
                tgEl.textContent = tgRes?.authorized ? `Telegram connected (${tgRes.user?.firstName || "Active"})` : "Telegram not signed in";
            }
        }

        const bindSettingToggle = (id, key) => {
            $(id)?.addEventListener("change", async (e) => {
                const checked = Boolean(e.target.checked);
                state.settings = { ...(state.settings || {}), [key]: checked };
                try {
                    const r = await window.fontVault?.savePreferences?.({ settings: { [key]: checked } });
                    if (r?.saved?.settings) state.settings = { ...r.saved.settings };
                    toast("Setting saved");
                } catch {
                    toast("Failed to save setting");
                }
            });
        };
        bindSettingToggle("st-auto-check-updates", "autoCheckUpdates");
        bindSettingToggle("st-launch-at-login", "launchAtLogin");
        bindSettingToggle("st-minimize-to-tray", "minimizeToTray");
        bindSettingToggle("st-start-minimized", "startMinimized");
        bindSettingToggle("st-auto-launch-adobe", "autoLaunchWithAdobePlugin");
        bindSettingToggle("st-auto-watch-folders", "autoWatchImportedFolders");
        bindSettingToggle("st-link-in-place", "linkImportedFoldersInPlace");

        $("st-check-updates")?.addEventListener("click", async () => {
            const btn = $("st-check-updates");
            const statusEl = $("af-settings-update-status");
            if (btn) btn.disabled = true;
            if (statusEl) statusEl.textContent = "Checking GitHub Releases…";
            try {
                const res = await window.fontVault?.checkForUpdates?.();
                state.latestUpdate = res || { ok: false, error: "Update check unavailable." };
                renderUpdateCard(state.latestUpdate);
                if (res?.ok && res.updateAvailable) toast(`Update v${res.latestVersion} available`);
                else if (res?.ok) toast("You're up to date");
            } catch (err) {
                state.latestUpdate = { ok: false, error: err?.message || "Update check failed." };
                renderUpdateCard(state.latestUpdate);
            } finally {
                if (btn) btn.disabled = false;
            }
        });
        $("st-install-update")?.addEventListener("click", async () => {
            const info = state.latestUpdate;
            if (!info?.downloadUrl || state.isDownloadingUpdate) return;
            state.isDownloadingUpdate = true;
            const installBtn = $("st-install-update");
            const progWrap = $("af-update-progress-wrap");
            const progFill = $("af-update-progress-fill");
            const progLbl = $("af-update-progress-label");
            if (installBtn) { installBtn.disabled = true; installBtn.textContent = "Downloading…"; }
            progWrap?.classList.remove("hidden");
            if (progFill) progFill.style.width = "0%";
            if (progLbl) progLbl.textContent = "Starting download…";
            try {
                const res = await window.fontVault?.installAppUpdate?.({
                    downloadUrl: info.downloadUrl,
                    assetName: info.assetName,
                    silent: true,
                    relaunch: true,
                });
                if (res?.ok) {
                    if (progLbl) progLbl.textContent = "Installing silently…";
                    toast("Installing update silently — app will restart automatically…");
                } else {
                    throw new Error(res?.error || "Update download failed.");
                }
            } catch (err) {
                state.isDownloadingUpdate = false;
                if (installBtn) { installBtn.disabled = false; installBtn.textContent = `Download & Install v${info.latestVersion}`; }
                if ($("af-settings-update-status")) $("af-settings-update-status").textContent = `Update failed: ${err?.message || "Download error"}`;
                toast("Update download failed");
            }
        });
        $("st-open-releases")?.addEventListener("click", () => {
            const url = state.latestUpdate?.releaseUrl || "https://github.com/othman7071/khototi/releases";
            window.fontVault?.openExternalUrl?.(url);
        });

        $("st-default-view")?.addEventListener("change", (e) => {
            const v = e.target.value === "list" ? "list" : "grid";
            try { localStorage.setItem("afv_default_view", v); } catch {}
            state.viewMode = v;
            syncBrowseDefaultControls();
            if (state.route === "browse") renderBrowsePage();
            toast(`Default view set to ${v === "list" ? "List" : "Grid"}`);
        });
        $("st-default-size")?.addEventListener("change", (e) => {
            const n = Math.max(14, Math.min(120, Number(e.target.value) || 36));
            try { localStorage.setItem("afv_default_font_size", String(n)); } catch {}
            state.fontSize = n;
            syncBrowseDefaultControls();
            document.querySelectorAll(".af-fc-specimen, .af-fc-hover-live").forEach((el) => { el.style.fontSize = `${n}px`; });
            toast(`Default preview size set to ${n}px`);
        });
        $("st-default-show-images")?.addEventListener("change", (e) => {
            const checked = Boolean(e.target.checked);
            try { localStorage.setItem("afv_default_show_images", checked ? "1" : "0"); } catch {}
            state.showImages = checked;
            syncBrowseDefaultControls();
            if (state.route === "browse") renderBrowsePage();
            toast(checked ? "Poster images enabled by default" : "Poster images hidden by default");
        });
        $("st-reset-prefs")?.addEventListener("click", () => {
            try {
                localStorage.removeItem("afv_default_view");
                localStorage.removeItem("afv_default_font_size");
                localStorage.removeItem("afv_default_show_images");
            } catch {}
            state.viewMode = "grid";
            state.fontSize = 36;
            state.showImages = true;
            syncBrowseDefaultControls();
            if ($("st-default-view")) $("st-default-view").value = "grid";
            if ($("st-default-size")) $("st-default-size").value = "36";
            setCheckboxValue("st-default-show-images", true);
            if (state.route === "browse") renderBrowsePage();
            toast("Browse preferences reset to defaults");
        });

        $("st-sync-catalog")?.addEventListener("click", async () => {
            const btn = $("st-sync-catalog");
            if (btn) { btn.disabled = true; btn.textContent = "Syncing…"; }
            try {
                const res = await window.fontVault?.v8SyncSnapshots?.();
                if (res?.ok && res?.updated) {
                    const freshDiscover = await window.fontVault.v8GetDiscoverPayload();
                    if (freshDiscover?.ok) state.discover = freshDiscover;
                    if (typeof reloadCatalogIndex === "function") await reloadCatalogIndex();
                    toast("Catalog updated to latest snapshot");
                } else if (res?.ok) {
                    toast("Catalog is already up to date");
                } else {
                    toast(res?.error || "Catalog sync failed");
                }
                refreshSettingsModal();
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = "Sync Catalog Now"; }
            }
        });
        $("st-scan-system")?.addEventListener("click", async () => {
            const btn = $("st-scan-system");
            if (btn) { btn.disabled = true; btn.textContent = "Scanning…"; }
            try {
                const res = await window.fontVault?.scanSystemFonts?.();
                toast(res?.ok ? `System scan complete${typeof res.added === "number" ? ` (+${res.added})` : ""}` : (res?.error || "System scan failed"));
                scheduleVaultRefresh?.();
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = "Scan System Fonts"; }
            }
        });
        $("st-dedupe-vault")?.addEventListener("click", async () => {
            const btn = $("st-dedupe-vault");
            if (btn) { btn.disabled = true; btn.textContent = "Cleaning…"; }
            try {
                const res = await window.fontVault?.deduplicateFonts?.();
                toast(res?.ok ? `Deduplication complete${typeof res.removed === "number" ? ` (${res.removed} removed)` : ""}` : (res?.error || "Deduplication failed"));
                scheduleVaultRefresh?.();
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = "Deduplicate Vault"; }
            }
        });
        $("st-change-root")?.addEventListener("click", async () => {
            try {
                const pick = await window.fontVault?.pickCustomRootFolder?.();
                if (!pick?.ok || pick.canceled || !pick.path) return;
                const res = await window.fontVault?.changeRootFolder?.({ newRoot: pick.path, moveExisting: true });
                if (res?.ok) {
                    toast("Vault location updated");
                    refreshSettingsModal();
                } else {
                    toast(res?.error || "Could not change vault location");
                }
            } catch (err) {
                toast(err?.message || "Could not change vault location");
            }
        });

        $("af-settings-btn")?.addEventListener("click", () => {
            stModal?.classList.remove("hidden");
            refreshSettingsModal();
        });
        $("af-settings-close")?.addEventListener("click", () => stModal?.classList.add("hidden"));
        stModal?.addEventListener("click", (e) => { if (e.target === stModal) stModal.classList.add("hidden"); });
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && stModal && !stModal.classList.contains("hidden")) {
                stModal.classList.add("hidden");
            }
        });
        $("st-add-folder")?.addEventListener("click", async () => {
            await runLocalImport("folder");
            refreshSettingsModal();
        });
        $("st-import-files")?.addEventListener("click", async () => {
            await runLocalImport("files");
            refreshSettingsModal();
        });
        $("st-sync-folders")?.addEventListener("click", async () => {
            await runWatchedSync();
            refreshSettingsModal();
        });
        $("st-tg-sync")?.addEventListener("click", () => window.fontVault?.tgSyncHistory?.({}));
        $("st-adobe-grant")?.addEventListener("click", async () => {
            const r = await window.fontVault?.grantCommonFontsAccess?.();
            toast(r?.ok ? "Adobe Common Fonts unlocked ✓" : (r?.error || "Permission check failed"));
        });
        $("st-open-data")?.addEventListener("click", () => window.fontVault?.openVaultDataFolder?.());
        $("st-toggle-theme")?.addEventListener("click", () => $("dd-toggle-theme")?.click());
        $("st-toggle-icons")?.addEventListener("click", () => {
            stModal?.classList.add("hidden");
            clearAllFilters();
            state.iconsOnly = true;
            navigate("browse");
        });

        // Visual Recommendations / Phase 3 Offline Font Identifier (CNN + 58k embeddings)
        const identFile = $("af-ident-file");
        const dropZone = $("af-drop-zone");
        const identImg = $("af-ident-img");
        const identStatus = $("af-ident-status");
        const identResults = $("af-ident-results");
        const identSampleInput = $("af-ident-sample-input");
        let cachedCnnWeights = null;
        let identSkipAutoInvert = false;

        const applyIdentSampleText = () => {
            if (!identResults) return;
            const raw = String(identSampleInput?.value || "");
            const trimmed = raw.trim();
            if (!trimmed) {
                const scriptMode = $("af-ident-script")?.value || "ALL";
                identResults.querySelectorAll(".af-fc-specimen").forEach((sp) => {
                    const fam = findFamily(sp.dataset.fid);
                    const supportsAr = Boolean(fam && (fam.supports_arabic || fam.script === "AR" || fam.script === "AR/EN"));
                    if (scriptMode === "AR" && supportsAr) {
                        sp.dir = "rtl";
                        sp.textContent = "تصميم عربي معاصر — أبجد هوز";
                        return;
                    }
                    const def = getSpecimenTextAndDir(fam, state.sampleText);
                    sp.dir = def.dir;
                    sp.textContent = def.text;
                });
                return;
            }
            const dir = hasRtlText(trimmed) ? "rtl" : "ltr";
            identResults.querySelectorAll(".af-fc-specimen").forEach((sp) => {
                sp.dir = dir;
                sp.textContent = raw;
            });
        };

        identSampleInput?.addEventListener("input", applyIdentSampleText);

        const runVisualIdentify = async () => {
            if (!identImg || !identImg.src || !identImg.naturalWidth) return;
            perfMark("identify:run:start");
            if (!window.TypographicMatcher || !window.fontVault?.v8MatchFontEmbedding) {
                if (identStatus) identStatus.textContent = "Visual matcher bridge unavailable";
                return;
            }
            if (identStatus) identStatus.textContent = "Analyzing typography locally…";
            try {
                const maxDim = 900;
                const scale = Math.min(1, maxDim / Math.max(1, identImg.naturalWidth, identImg.naturalHeight));
                const cw = Math.max(16, Math.round(identImg.naturalWidth * scale));
                const ch = Math.max(16, Math.round(identImg.naturalHeight * scale));
                const cv = document.createElement("canvas");
                cv.width = cw;
                cv.height = ch;
                const ctx = cv.getContext("2d", { willReadFrequently: true });
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, cw, ch);
                ctx.drawImage(identImg, 0, 0, cw, ch);
                const imgData = ctx.getImageData(0, 0, cw, ch);

                const invertChecked = Boolean($("af-ident-invert")?.checked);
                const prep = window.TypographicMatcher.preprocessImageData(imgData.data, cw, ch, {
                    invert: invertChecked ? true : undefined,
                    skipAutoInvert: identSkipAutoInvert,
                });
                if (!prep || prep.inkW < 2 || prep.inkH < 2) {
                    if (identStatus) identStatus.textContent = "No text detected in this image — try editing the crop or toggling Invert";
                    if (identResults) identResults.innerHTML = "";
                    return;
                }

                if (!cachedCnnWeights && window.fontVault?.v8GetCnnWeights) {
                    const wRes = await window.fontVault.v8GetCnnWeights().catch(() => null);
                    if (wRes?.ok && wRes.weights) cachedCnnWeights = wRes.weights;
                }
                const emb = cachedCnnWeights
                    ? window.TypographicMatcher.extractCnnEmbeddingFromPrep(prep, cachedCnnWeights)
                    : window.TypographicMatcher.extractDescriptorFromNormalizedInk(prep);

                const script = $("af-ident-script")?.value || "ALL";
                const res = await window.fontVault.v8MatchFontEmbedding({
                    vector: Array.from(emb),
                    script,
                    topK: 16,
                });

                if (!res?.ok) {
                    if (identStatus) identStatus.textContent = res?.error || "Visual match failed";
                    return;
                }
                if (identStatus) {
                    identStatus.textContent = `${res.matches.length} matches across ${(res.totalIndexed || 0).toLocaleString()} indexed fonts (${res.latencyMs} ms)`;
                }
                const identPageSub = $("af-ident-page-sub");
                if (identPageSub && res.totalIndexed > 0) {
                    identPageSub.textContent = `Drop or upload any screenshot to find matching typefaces across ${res.totalIndexed.toLocaleString()} indexed fonts offline`;
                }
                if (identResults) {
                    identResults.innerHTML = "";
                    const frag = document.createDocumentFragment();
                    for (const m of res.matches || []) {
                        const fam = state.v8ById.get(m.id) || state.v8ById.get("v8_" + m.canonicalId) || m.family;
                        if (!fam) continue;
                        const card = buildFontCard(fam, { forceSpecimen: true });
                        const badge = document.createElement("span");
                        badge.className = "af-match-badge";
                        badge.textContent = `${m.similarityPct}% match`;
                        card.querySelector(".af-fc-meta")?.appendChild(badge);
                        frag.appendChild(card);
                    }
                    identResults.appendChild(frag);
                    applyIdentSampleText();
                    syncCollectionMembershipBadges();
                }
                perfMark("identify:run:end");
                perfMeasure("identify:run", "identify:run:start", "identify:run:end");
            } catch (err) {
                if (identStatus) identStatus.textContent = `Identify error: ${err?.message || err}`;
            }
        };

        const loadIdentFile = (file) => {
            if (!file || !file.type?.startsWith("image/")) {
                toast("Please select an image file (PNG, JPG, or WebP)");
                if (identStatus) identStatus.textContent = "Unsupported file — please choose a PNG, JPG, or WebP image";
                dropZone?.classList.add("hidden");
                $("af-ident-preview-wrap")?.classList.remove("hidden");
                if (identResults) identResults.innerHTML = "";
                return;
            }
            if (window.KhototiFeatures?.visualCrop?.openWithFile) {
                window.KhototiFeatures.visualCrop.openWithFile(file, {
                    scriptFilter: $("af-ident-script")?.value || "ALL",
                });
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                identSkipAutoInvert = false;
                identImg.onerror = () => {
                    if (identStatus) identStatus.textContent = "Could not decode image — try a valid PNG, JPG, or WebP";
                    if (identResults) identResults.innerHTML = "";
                    toast("Invalid or unreadable image file");
                };
                identImg.onload = () => runVisualIdentify();
                identImg.src = reader.result;
                dropZone?.classList.add("hidden");
                $("af-ident-preview-wrap")?.classList.remove("hidden");
                if (identStatus) identStatus.textContent = "Image loaded — identifying…";
            };
            reader.readAsDataURL(file);
        };

        $("af-ident-pick-btn")?.addEventListener("click", (e) => { e.stopPropagation(); identFile?.click(); });
        dropZone?.addEventListener("click", () => identFile?.click());
        dropZone?.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("is-dragover"); });
        dropZone?.addEventListener("dragleave", () => dropZone.classList.remove("is-dragover"));
        dropZone?.addEventListener("drop", (e) => {
            e.preventDefault();
            dropZone.classList.remove("is-dragover");
            const file = e.dataTransfer?.files?.[0];
            if (file) loadIdentFile(file);
        });
        $("af-ident-crop-btn")?.addEventListener("click", () => {
            const scriptFilter = $("af-ident-script")?.value || "ALL";
            if (window.KhototiFeatures?.visualCrop?.reopenLast?.({ scriptFilter })) return;
            if (!identImg?.src) return;
            window.KhototiFeatures?.visualCrop?.openWithDataUrl?.(identImg.src, {
                scriptFilter,
            });
        });
        const runVisualIdentifyFromDataUrl = async (payload) => {
            const isObj = payload && typeof payload === "object";
            const dataUrl = isObj ? payload.cropDataUrl : payload;
            if (!dataUrl) return;
            identSkipAutoInvert = Boolean(isObj && payload.skipAutoInvert);
            if (isObj && payload.scriptFilter && $("af-ident-script")) {
                $("af-ident-script").value = payload.scriptFilter;
            }
            if (identSkipAutoInvert && $("af-ident-invert")) {
                // Polarity was already manually baked into the cropped snippet — prevent double-invert
                $("af-ident-invert").checked = false;
            }
            navigate("recommendations", { recMode: "match" });
            identImg.onerror = () => {
                if (identStatus) identStatus.textContent = "Could not decode cropped image";
                toast("Could not decode cropped image");
            };
            identImg.onload = () => runVisualIdentify();
            identImg.src = dataUrl;
            dropZone?.classList.add("hidden");
            $("af-ident-preview-wrap")?.classList.remove("hidden");
            if (identStatus) identStatus.textContent = "Identifying cropped font…";
        };
        $("af-ident-run-btn")?.addEventListener("click", runVisualIdentify);
        $("af-ident-script")?.addEventListener("change", runVisualIdentify);
        $("af-ident-invert")?.addEventListener("change", () => {
            identSkipAutoInvert = false;
            runVisualIdentify();
        });
        $("af-ident-wtf-btn")?.addEventListener("click", () => window.fontVault?.openExternalUrl?.("https://www.myfonts.com/pages/whatthefont"));
        $("af-ident-reset-btn")?.addEventListener("click", () => {
            identSkipAutoInvert = false;
            $("af-ident-preview-wrap")?.classList.add("hidden");
            dropZone?.classList.remove("hidden");
            if (identResults) identResults.innerHTML = "";
            if (identFile) identFile.value = "";
            if (identSampleInput) identSampleInput.value = "";
        });
        identFile?.addEventListener("change", () => {
            const file = identFile.files?.[0];
            if (file) loadIdentFile(file);
        });

        function mergeLocalAndCatalog(catalogList) {
            const seenNames = new Set(catalogList.map((f) => String(f.family || "").trim().toLowerCase()));
            const merged = [...catalogList];
            const byName = new Map();
            for (const cf of catalogList) {
                const k = String(cf.family || "").trim().toLowerCase();
                if (k && !byName.has(k)) byName.set(k, cf);
            }
            for (const lf of state.localFamilies) {
                const lfHasAr = Boolean(lf.supports_arabic || lf.script === "AR" || lf.script === "AR/EN");
                const lfCats = normalizeCategories(lf.categories || lf.styles || []);
                const lfArStyles = normalizeArabicStyles(lf.arabicStyles || [], lfHasAr);
                const lfArTech = extractArabicTechFlags(lf, lfHasAr);
                lf.supports_arabic = lfHasAr;
                lf.isVariable = Boolean(lf.isVariable || lf.capabilities?.isVariable || (lf.faces || []).some((fc) => fc.isVariable));
                lf.categories = lfCats;
                lf.catSet = new Set(lfCats);
                lf.featSet = new Set((lf.features || []).map((x) => String(x).toLowerCase()));
                lf.arStyles = lfArStyles;
                lf.arSet = new Set(lfArStyles);
                lf.arTech = lfArTech;
                lf.arTechSet = new Set(lfArTech);
                lf.tagSet = new Set(lf.tags || []);
                lf.xHeight = getXHeightBucket(lf);
                lf.popScore = lf.popularity?.score || 30;
                lf.trendingScore = lf.popularity?.trendingScore || 20;
                lf.featuredScore = Number(lf.popularity?.featuredScore ?? lf.popScore ?? 30) || 30;
                lf.arabicScore = Number(lf.popularity?.arabicScore ?? (lfHasAr ? 25 : 0)) || 0;
                lf.arabicTrendingScore = Number(lf.popularity?.arabicTrendingScore ?? (lfHasAr ? 20 : 0)) || 0;
                lf.arabicFeaturedScore = Number(lf.popularity?.arabicFeaturedScore ?? (lfHasAr ? 25 : 0)) || 0;
                lf.releaseYear = Number(lf.popularity?.releaseYear || lf.releaseYear || 0) || 0;
                const k = String(lf.family || "").trim().toLowerCase();
                const match = byName.get(k);
                if (match) {
                    match.localVaultId = lf.id;
                    lf.catalogId = match.id;
                    match.downloaded = true;
                    if (isTelegramFont(lf)) {
                        match.source = lf.source;
                        match.tgMessageId = lf.tgMessageId;
                        if (Array.isArray(lf.thumbnails) && lf.thumbnails.length > 0) match.thumbnails = lf.thumbnails;
                    }
                    if (!match.faces?.length && lf.faces?.length) match.faces = lf.faces;
                } else if (!seenNames.has(k)) {
                    seenNames.add(k);
                    merged.push(lf);
                }
            }
            return merged;
        }

        // Load Local Vault State (including Telegram fonts & Adobe activation map)
        try {
            const st = await window.fontVault.getState();
            if (st?.ok) {
                state.localFamilies = st.families || [];
                state.activationMap = st.activationMap || {};
                if (st.appVersion) state.appVersion = st.appVersion;
                if (st.savedConfigHint?.settings) state.settings = { ...st.savedConfigHint.settings };
                state.localFamilies.forEach((f) => state.localById.set(f.id, f));
                updateHeaderActiveBadge();
                if ($("st-app-version") && state.appVersion) $("st-app-version").textContent = `v${state.appVersion}`;
            }
        } catch {}

        // App updater background notifications & download progress
        window.fontVault?.on?.("update-status", (info) => {
            if (!info) return;
            const prevAvail = Boolean(state.latestUpdate?.updateAvailable);
            state.latestUpdate = info;
            renderUpdateCard(info);
            if (info.ok && info.updateAvailable && !prevAvail) {
                toast(`Update v${info.latestVersion} available — downloading automatically…`);
            }
        });
        window.fontVault?.on?.("update-download-progress", (prog) => {
            if (!prog) return;
            const wrap = $("af-update-progress-wrap");
            const fill = $("af-update-progress-fill");
            const lbl = $("af-update-progress-label");
            wrap?.classList.remove("hidden");
            const pct = Math.max(0, Math.min(100, Number(prog.percent) || 0));
            if (fill) fill.style.width = `${pct}%`;
            if (lbl) {
                lbl.textContent = prog.totalBytes
                    ? `${pct}% · ${formatBytesMB(prog.downloadedBytes)} / ${formatBytesMB(prog.totalBytes)}`
                    : `${pct}%`;
            }
        });

        // Live Adobe Creative Cloud activation sync & local vault update listeners
        window.fontVault?.on?.("adobe-activation-changed", (payload) => {
            if (payload && typeof payload === "object") {
                const nextMap = (payload.map && typeof payload.map === "object" && ("master" in payload || "adobeCommonWritable" in payload))
                    ? payload.map
                    : payload;
                state.activationMap = nextMap;
                updateHeaderActiveBadge();
                if (state.route === "browse") renderBrowsePage();
                else if (state.route === "about") renderVaultPage();
            }
        });
        let vaultRefreshTimer = null;
        const scheduleVaultRefresh = () => {
            clearTimeout(vaultRefreshTimer);
            vaultRefreshTimer = setTimeout(() => refreshLocalVaultState(), 350);
        };
        window.fontVault?.on?.("vault-updated-batch", scheduleVaultRefresh);
        window.fontVault?.on?.("new-font-added", scheduleVaultRefresh);
        window.fontVault?.on?.("watched-folders-synced", scheduleVaultRefresh);

        // Stage 1: Fast Discover Payload (auto-sync from Cloudflare R2 if no local/cached snapshot exists)
        let dRes = null;
        try {
            dRes = await window.fontVault.v8GetDiscoverPayload();
            if (!dRes?.ok && window.fontVault.v8SyncSnapshots) {
                const syncRes = await window.fontVault.v8SyncSnapshots();
                if (syncRes?.ok) {
                    dRes = await window.fontVault.v8GetDiscoverPayload();
                }
            }
            if (dRes?.ok) {
                state.discover = dRes;
                const featList = Array.isArray(dRes.featuredFonts) ? dRes.featuredFonts : Object.values(dRes.families || {});
                featList.forEach((f) => {
                    const fHasAr = Boolean(f.supports_arabic || f.script === "AR" || f.script === "AR/EN");
                    const fCats = normalizeCategories(f.categories || []);
                    const fArStyles = normalizeArabicStyles(f.arabicStyles || [], fHasAr);
                    const fArTech = extractArabicTechFlags(f, fHasAr);
                    f.supports_arabic = fHasAr;
                    f.categories = fCats;
                    f.catSet = new Set(fCats);
                    f.featSet = new Set((f.features || []).map((x) => String(x).toLowerCase()));
                    f.arStyles = fArStyles;
                    f.arSet = new Set(fArStyles);
                    f.arTech = fArTech;
                    f.arTechSet = new Set(fArTech);
                    f.tagSet = new Set(f.tags || []);
                    f.xHeight = getXHeightBucket(f);
                    f.popScore = f.popularity?.score || 0;
                    f.trendingScore = f.popularity?.trendingScore || 0;
                    f.featuredScore = Number(f.popularity?.featuredScore ?? f.popularity?.score ?? f.popScore ?? 0) || 0;
                    f.arabicScore = Number(f.popularity?.arabicScore ?? 0) || 0;
                    f.arabicTrendingScore = Number(f.popularity?.arabicTrendingScore ?? 0) || 0;
                    f.arabicFeaturedScore = Number(f.popularity?.arabicFeaturedScore ?? 0) || 0;
                    f.releaseYear = Number(f.popularity?.releaseYear || f.releaseYear || 0) || 0;
                    state.v8ById.set(f.id, f);
                    state.v8ById.set(f.canonicalId, f);
                });
                state.families = mergeLocalAndCatalog(featList);
                renderBrowsePage();
            }
        } catch {}

        // Stage 2: Full 70,023 Catalog Index
        const loadFullCatalogIndex = async () => {
            try {
                const idxRes = await window.fontVault.v8GetCatalogIndex();
                if (idxRes?.ok && idxRes.json) {
                    const rows = JSON.parse(idxRes.json);
                    state.catalogPrefixes = idxRes.prefixes;
                    const full = new Array(rows.length);
                    const CHUNK = 10000;
                    for (let i = 0; i < rows.length; i += CHUNK) {
                        if (i > 0) await new Promise((r) => setTimeout(r, 0));
                        const end = Math.min(i + CHUNK, rows.length);
                        for (let j = i; j < end; j++) {
                            const f = normalizeSlimRow(rows[j], idxRes.prefixes);
                            full[j] = f;
                            state.v8ById.set(f.id, f);
                        }
                    }
                    await new Promise((r) => setTimeout(r, 0));
                    baseCatalogRows = full;
                    state.families = mergeLocalAndCatalog(full);
                    state.catalogLoaded = true;
                    perfMark("boot:catalog-loaded");
                    perfMeasure("boot:catalog-loaded", "boot:start", "boot:catalog-loaded");
                    await new Promise((r) => setTimeout(r, 0));
                    populateDynamicFacets();
                    if (state.route === "browse") renderBrowsePage();
                    if (state.route === "foundries") renderFoundriesPage();
                }
            } catch {}
        };
        reloadCatalogIndex = loadFullCatalogIndex;

        // Inject subtle v9.5 helper styles for collection membership badges & top-nav triggers
        if (!document.getElementById("kf-app-v95-styles")) {
            const v95Style = document.createElement("style");
            v95Style.id = "kf-app-v95-styles";
            v95Style.textContent = `
                .af-fc-icons .kf-col-btn.is-in-collection {
                    background: var(--solid-bg);
                    border-color: var(--solid-bg);
                    color: var(--solid-ink);
                    font-weight: 700;
                }
                .af-fc-icons .kf-col-btn.is-in-collection:hover {
                    opacity: 0.88;
                    color: var(--solid-ink);
                }
                #af-fam-col-btn.is-in-collection {
                    border-color: var(--ink);
                    background: var(--bg-pill-gray);
                    color: var(--ink);
                }
                #nav-compare-btn .kf-badge,
                #nav-projects-btn .kf-badge {
                    height: 17px;
                    min-width: 17px;
                    padding: 0 5px;
                    font-size: 10px;
                    justify-content: center;
                }
                .af-weight-row.is-selected {
                    outline: 1px solid var(--ink);
                    outline-offset: -1px;
                    background: var(--bg-subtle);
                }
            `;
            document.head.appendChild(v95Style);
        }

        // Wire Khototi v9 Modules (Compare/Pairing, Collections, Visual Crop, Type Lab, Ctrl+K)
        const closeDropdownMenu = () => $("af-account-menu")?.classList.add("hidden");
        $("af-cmdk-btn")?.addEventListener("click", () => window.KhototiFeatures?.commandPalette?.open?.());
        $("nav-compare-btn")?.addEventListener("click", () => window.KhototiFeatures?.comparePair?.openStudio?.("compare"));
        $("nav-projects-btn")?.addEventListener("click", () => window.KhototiFeatures?.collections?.openManager?.());
        $("dd-open-collections")?.addEventListener("click", () => {
            closeDropdownMenu();
            window.KhototiFeatures?.collections?.openManager?.();
        });
        $("dd-open-compare")?.addEventListener("click", () => {
            closeDropdownMenu();
            window.KhototiFeatures?.comparePair?.openStudio?.("compare");
        });

        const featureCtx = {
            state,
            $,
            toast,
            navigate,
            openFamilyPage: (fam) => {
                if (!fam) return;
                navigate("family", { family: fam, fromGlobal: true });
            },
            ensureFontLoaded: (fam) => ensureFontFace(getPrimaryPreviewUrl(fam), fam.canonicalId || fam.id, fam.isVariable),
            isActivated,
            activateFamily: activateFamilyEnsure,
            refreshVaultAndUi: async () => {
                await refreshLocalVaultState();
                if (state.route === "browse") renderBrowsePage();
            },
            runVisualIdentifyFromDataUrl,
            openSettings: () => {
                $("af-settings-modal")?.classList.remove("hidden");
                refreshSettingsModal();
            },
            toggleTheme: () => $("dd-toggle-theme")?.click(),
            applyBrowseFilter: (patch = {}) => {
                navigate("browse");
                clearAllFilters();
                if (patch.lang) {
                    state.language = patch.lang;
                    if ($("flt-language")) $("flt-language").value = patch.lang;
                    syncSamplePresetForLanguage();
                }
                if (patch.variableOnly) {
                    state.techVar = true;
                    $("flt-tech-var")?.classList.add("active");
                }
                if (patch.activeOnly) state.activeOnly = true;
                if (patch.favOnly) state.favoritesOnly = true;
                if (patch.collectionId) {
                    state.collectionId = String(patch.collectionId);
                    state.collectionFamilyIds = Array.isArray(patch.collectionFamilyIds)
                        ? new Set(patch.collectionFamilyIds.map(String))
                        : new Set();
                    window.KhototiFeatures?.collections?.setActiveFilter?.(state.collectionId);
                }
                renderBrowsePage();
            },
        };
        const kf = window.KhototiFeatures || {};
        for (const name of ["comparePair", "collections", "visualCrop", "opentypeLab", "commandPalette"]) {
            try { kf[name]?.init?.(featureCtx); } catch (e) { console.warn(`[kf:${name}] init failed:`, e); }
        }
        window.addEventListener("kf:pins-changed", () => {
            const cmp = window.KhototiFeatures?.comparePair;
            document.querySelectorAll(".kf-pin-btn").forEach((btn) => {
                const pinned = Boolean(cmp?.isPinned?.(btn.dataset.fid));
                btn.classList.toggle("active", pinned);
                btn.title = pinned ? "Remove from Compare" : "Pin to Compare";
            });
            const famPinBtn = $("af-fam-pin-btn");
            if (famPinBtn && state.currentFamily) {
                const pinned = Boolean(cmp?.isPinned?.(state.currentFamily.id));
                famPinBtn.classList.toggle("is-fav", pinned);
                famPinBtn.textContent = pinned ? "⇄ Pinned" : "⇄ Compare";
            }
            syncTopNavStudioBadges();
        });
        window.addEventListener("kf:collections-changed", () => {
            syncCollectionMembershipBadges();
            syncTopNavStudioBadges();
        });

        await loadFullCatalogIndex();
        // Cold-boot saved pins: refresh floating compare tray & studio badges once catalog is ready
        window.KhototiFeatures?.comparePair?.refreshTray?.();
        syncCollectionMembershipBadges();
        syncTopNavStudioBadges();

        // Background R2 delta-sync check so installed apps pick up new snapshots automatically
        if (dRes?.ok && window.fontVault.v8SyncSnapshots) {
            setTimeout(() => {
                window.fontVault.v8SyncSnapshots().then(async (syncRes) => {
                    if (syncRes?.ok && syncRes?.catalogUpdated) {
                        const freshDiscover = await window.fontVault.v8GetDiscoverPayload();
                        if (freshDiscover?.ok) state.discover = freshDiscover;
                        await loadFullCatalogIndex();
                    }
                }).catch(() => {});
            }, 2500);
        }
    }

    boot();
})();
