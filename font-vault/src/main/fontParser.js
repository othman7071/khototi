const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const opentype = require("opentype.js");

const STYLE_RULES = [
    {
        id: "kufic",
        label: "كوفي / Kufic",
        patterns: [/kufi/i, /kufic/i, /كوفي/, /الكوفي/, /مربّ?ع/],
    },
    {
        id: "naskh",
        label: "نسخ / Naskh",
        patterns: [/naskh/i, /nasakh/i, /نسخ/, /النسخ/, /naskhi/i, /نستعليق/, /nastaliq/i],
    },
    {
        id: "ruqaa",
        label: "رقعة / Ruqaa",
        patterns: [/ruqaa/i, /riqaa/i, /roqaa/i, /رقعة/, /الرقعة/, /رقعه/],
    },
    {
        id: "diwani",
        label: "ديواني / Diwani",
        patterns: [/diwani/i, /dewani/i, /ديواني/, /الديواني/, /جلي/],
    },
    {
        id: "thuluth",
        label: "ثلث / Thuluth",
        patterns: [/thuluth/i, /sulus/i, /ثلث/, /الثلث/],
    },
    {
        id: "handwritten",
        label: "حر / يدوي",
        patterns: [/handwrit/i, /brush/i, /script/i, /callig/i, /حر/, /يدوي/, /شغل يد/, /فرشاة/, /توقيع/, /signature/i],
    },
    {
        id: "geometric",
        label: "هندسي / Geometric",
        patterns: [/geometr/i, /modern/i, /sans/i, /tech/i, /futur/i, /هندسي/, /عصري/, /حديث/, /موشن/, /تقني/],
    },
    {
        id: "display",
        label: "عناوين / Display",
        patterns: [/display/i, /headline/i, /title/i, /poster/i, /heavy/i, /black/i, /stencil/i, /عناوين/, /عنوان/, /عريض/, /إعلاني/, /اعلاني/, /شعارات/],
    },
    {
        id: "editorial",
        label: "مطبعي / Editorial",
        patterns: [/editorial/i, /serif/i, /book/i, /text/i, /magazine/i, /news/i, /quran/i, /amiri/i, /hadith/i, /مطبعي/, /طباعة/, /كتب/, /نصوص/, /صحفي/, /مقال/, /قرآن/, /مصحف/, /اميري/, /حديث/],
    },
    {
        id: "sans",
        label: "Sans Serif",
        patterns: [/\bsans\b/i, /grotes/i, /helvetica/i, /arial/i, /futura/i, /avenir/i, /proxima/i, /montserrat/i, /roboto/i, /inter\b/i, /gotham/i],
    },
    {
        id: "serif",
        label: "Serif",
        patterns: [/\bserif\b/i, /garamond/i, /baskerville/i, /bodoni/i, /didot/i, /palatino/i, /georgia/i, /caslon/i, /times/i, /antiqua/i],
    },
    {
        id: "slab",
        label: "Slab Serif",
        patterns: [/\bslab\b/i, /clarendon/i, /rockwell/i, /egyptian/i, /typewriter/i],
    },
    {
        id: "mono",
        label: "Monospace",
        patterns: [/\bmono\b/i, /monospac/i, /consol/i, /courier/i, /\bcode\b/i, /terminal/i, /fixed/i],
    },
    {
        id: "script",
        label: "Script",
        patterns: [/\bscript\b/i, /cursive/i, /brush/i, /callig/i, /handwrit/i, /signature/i],
    },
    {
        id: "blackletter",
        label: "Blackletter",
        patterns: [/blackletter/i, /fraktur/i, /old\s*english/i, /unzial/i, /black\s*letter/i],
    },
];

const AR_TEST_CHARS = [
    0x0627, 0x0628, 0x062A, 0x062B, 0x062C, 0x062D, 0x062E,
    0x062F, 0x0630, 0x0631, 0x0632, 0x0633, 0x0634, 0x0635,
    0x0636, 0x0637, 0x0638, 0x0639, 0x063A, 0x0641, 0x0642,
    0x0643, 0x0644, 0x0645, 0x0646, 0x0647, 0x0648, 0x064A,
];

const EN_TEST_CHARS = [];
for (let c = 0x41; c <= 0x5a; c++) EN_TEST_CHARS.push(c);
for (let c = 0x61; c <= 0x7a; c++) EN_TEST_CHARS.push(c);

const TASHKEEL_CHARS = [0x064b, 0x064c, 0x064d, 0x064e, 0x064f, 0x0650, 0x0651, 0x0652];
const INDIC_DIGIT_CHARS = [0x0660, 0x0661, 0x0662, 0x0663, 0x0664, 0x0665, 0x0666, 0x0667, 0x0668, 0x0669];
const CYRILLIC_TEST_CHARS = [0x0410, 0x0411, 0x0412, 0x0413, 0x0414, 0x0416, 0x0417, 0x0418, 0x041a, 0x041b];

function pickLocalizedName(nameObj) {
    if (!nameObj) return "";
    if (typeof nameObj === "string") return nameObj.trim();
    return (
        nameObj.en ||
        nameObj.ar ||
        nameObj["en-US"] ||
        Object.values(nameObj).find((v) => typeof v === "string" && v.trim()) ||
        ""
    ).trim();
}

function inferWeightClass(styleName, os2Weight) {
    const s = (styleName || "").toLowerCase();
    if (/thin|hairline/.test(s)) return 100;
    if (/extra\s*light|ultra\s*light/.test(s)) return 200;
    if (/light/.test(s)) return 300;
    if (/medium/.test(s)) return 500;
    if (/semi\s*bold|demi\s*bold/.test(s)) return 600;
    if (/extra\s*bold|ultra\s*bold/.test(s)) return 800;
    if (/black|heavy/.test(s)) return 900;
    if (/bold/.test(s)) return 700;
    if (typeof os2Weight === "number" && os2Weight >= 100 && os2Weight <= 1000) {
        return os2Weight;
    }
    return 400;
}

function inferWidthProportion(font, styleName, familyName) {
    const combined = `${familyName || ""} ${styleName || ""}`.toLowerCase();
    if (/condens|narrow|compres|compact/.test(combined)) return "condensed";
    if (/extend|expan|wide/.test(combined)) return "extended";

    const os2Width = font.tables?.os2?.usWidthClass;
    if (typeof os2Width === "number" && os2Width >= 1 && os2Width <= 9) {
        if (os2Width <= 3) return "condensed";
        if (os2Width >= 7) return "extended";
        if (os2Width === 5) {
            // Calibrated against empirical vault quantiles (p10=0.457, p90=0.856)
            const sample = ["ب", "ت", "س", "م", "ن"];
            const upm = font.unitsPerEm || 1000;
            const advs = sample
                .map((ch) => font.charToGlyph(ch)?.advanceWidth || 0)
                .filter((w) => w > 0);
            if (advs.length >= 3) {
                const avgRatio = advs.reduce((a, b) => a + b, 0) / advs.length / upm;
                if (avgRatio < 0.48) return "condensed";
                if (avgRatio > 0.84) return "extended";
            }
        }
        return "normal";
    }
    return "normal";
}

function inferPanoseContrast(font) {
    const panose = font.tables?.os2?.panose;
    if (Array.isArray(panose) && panose.length >= 5) {
        const contrastVal = panose[4];
        if (contrastVal >= 2 && contrastVal <= 4) return "low";
        if (contrastVal === 5 || contrastVal === 6) return "medium";
        if (contrastVal >= 7 && contrastVal <= 9) return "high";
    }
    return null;
}

function detectFontLanguages(font, script) {
    const langs = new Set();
    const hasCp = (cp) => {
        try {
            return (font.charToGlyphIndex(String.fromCodePoint(cp)) || 0) > 0;
        } catch {
            return false;
        }
    };
    const countRange = (cps) => cps.reduce((acc, cp) => acc + (hasCp(cp) ? 1 : 0), 0);

    if (script === "AR" || script === "AR/EN") langs.add("Arabic");
    if (script === "EN" || script === "AR/EN") langs.add("Latin");
    if (countRange([0x00c0, 0x00e9, 0x00fc, 0x0104, 0x011e, 0x0141, 0x015e, 0x017c]) >= 4) {
        langs.add("Latin Extended");
    }
    if (countRange([0x0410, 0x0411, 0x0414, 0x0416, 0x0418, 0x042f, 0x0430, 0x044f]) >= 6) {
        langs.add("Cyrillic");
    }
    if (countRange([0x0391, 0x0393, 0x0394, 0x03a9, 0x03b1, 0x03b2, 0x03c0, 0x03c9]) >= 6) {
        langs.add("Greek");
    }
    if (countRange([0x05d0, 0x05d1, 0x05d2, 0x05d3, 0x05de, 0x05e9, 0x05ea]) >= 5) {
        langs.add("Hebrew");
    }
    if (countRange([0x1ea0, 0x1ea2, 0x1eb8, 0x1ec6, 0x1ed0, 0x1ee4, 0x1ef2]) >= 4) {
        langs.add("Vietnamese");
    }
    if (countRange([0x0905, 0x0915, 0x0917, 0x0924, 0x092a, 0x0930, 0x0938]) >= 5) {
        langs.add("Devanagari");
    }
    if (countRange([0x0e01, 0x0e02, 0x0e07, 0x0e14, 0x0e21, 0x0e2a]) >= 4) {
        langs.add("Thai");
    }
    if (countRange([0x3042, 0x304b, 0x3055, 0x30a2, 0x30ab, 0x30b5]) >= 4) {
        langs.add("Japanese");
    }
    if (countRange([0xac00, 0xb098, 0xb2e4, 0xc774, 0xd55c]) >= 3) {
        langs.add("Korean");
    }
    if (countRange([0x4e00, 0x4e2d, 0x56fd, 0x6587, 0x5b57, 0x4eba]) >= 4) {
        langs.add("Chinese");
    }
    if (countRange([0x10d0, 0x10d1, 0x10d2, 0x10d8, 0x10e1]) >= 4) {
        langs.add("Georgian");
    }
    if (countRange([0x0531, 0x0532, 0x0561, 0x0574, 0x057d]) >= 4) {
        langs.add("Armenian");
    }
    return Array.from(langs);
}

function detectScriptSupport(font) {
    try {
        const arGids = AR_TEST_CHARS.map((cp) => font.charToGlyphIndex(String.fromCodePoint(cp)));
        const enGids = EN_TEST_CHARS.map((cp) => font.charToGlyphIndex(String.fromCodePoint(cp)));

        const validAr = arGids.filter((g) => g > 0);
        const hasAr = validAr.length >= 22 && new Set(validAr).size >= 14;
        let hasAllEn = enGids.every((g) => g > 0) && new Set(enGids).size >= 26;

        if (hasAr && hasAllEn && font.glyphs) {
            const arAdvs = validAr.map((g) => font.glyphs.get(g)?.advanceWidth || 0);
            const enAdvs = enGids.map((g) => font.glyphs.get(g)?.advanceWidth || 0);
            const advCounts = new Map();
            for (const w of enAdvs) advCounts.set(w, (advCounts.get(w) || 0) + 1);
            let maxCnt = 0;
            for (const c of advCounts.values()) {
                if (c > maxCnt) maxCnt = c;
            }
            if (new Set(arAdvs).size > 3 && maxCnt >= 26 && new Set(enAdvs).size <= 10) {
                hasAllEn = false;
            }
        }

        if (hasAr && hasAllEn) return "AR/EN";
        if (hasAr) return "AR";
        if (hasAllEn) return "EN";
        return "SYM";
    } catch {
        return "EN";
    }
}

function detectIconOrSymbolPack({ familyName = "", caption = "", script = "EN", puaCount = 0, enLetterCount = 0 }) {
    if (script === "SYM") return true;

    const fam = String(familyName || "");
    const cap = String(caption || "");

    const strictIconNameRx = /\b(icons?|icon\s*pack|doodle|dingbats?|symbols?|mdl2\s*assets|fluent\s*icons|emoji|wingdings|webdings|marlett|ornaments?|fontawesome|icomoon|material\s*icons|feather|bootstrap\s*icons|ionicons|boxicons|remixicon|phosphor|lucide|heroicons|tabler|octicons|typicons|weather\s*icons)\b/i;
    const iconCaptionRx = /#رموز_اشكال|#خط_اشكال|الايقونات|أيقونات|ايقونات|الرموز تظهر بالاحرف|الاشكال تظهر بالاحرف|الأشكال تظهر بالاحرف|رموز تسطير|رموز أغصان|رموز لزخرفة|اشكال قلوب|اشكال خواتم|اشكال لمناسباتكم/i;

    // Preserve legitimate Arabic & bilingual calligraphy fonts that happen to include swash alternates
    if (script === "AR" || script === "AR/EN") {
        if (strictIconNameRx.test(fam) && puaCount >= 12) return true;
        return false;
    }

    // PUA-heavy icon/symbol fonts (FontAwesome, Material Icons, IcoMoon, Segoe MDL2 Assets, etc.)
    if (puaCount >= 12 && enLetterCount < 20) return true;

    if (strictIconNameRx.test(fam)) return true;
    if (iconCaptionRx.test(cap) && (enLetterCount < 20 || puaCount >= 8)) return true;

    return false;
}

function detectCapabilities(font, script, styleName = "") {
    const isVariable = Boolean(font.tables?.fvar);
    const fsSel = font.tables?.os2?.fsSelection || 0;
    const italicAngle = font.tables?.post?.italicAngle || 0;
    const hasItalic = Boolean((fsSel & 1) !== 0 || Math.abs(italicAngle) >= 2 || /italic|oblique/i.test(styleName));
    const panose = font.tables?.os2?.panose || [];
    const isMonospace = Boolean(font.tables?.post?.isFixedPitch === 1 || panose[3] === 9);

    let tashkeelHits = 0;
    for (const cp of TASHKEEL_CHARS) {
        try {
            if (font.charToGlyphIndex(String.fromCodePoint(cp)) > 0) tashkeelHits++;
        } catch {}
    }
    let indicHits = 0;
    for (const cp of INDIC_DIGIT_CHARS) {
        try {
            if (font.charToGlyphIndex(String.fromCodePoint(cp)) > 0) indicHits++;
        } catch {}
    }
    let cyrillicHits = 0;
    for (const cp of CYRILLIC_TEST_CHARS) {
        try {
            if (font.charToGlyphIndex(String.fromCodePoint(cp)) > 0) cyrillicHits++;
        } catch {}
    }
    let puaCount = 0;
    for (let cp = 0xe000; cp <= 0xe0ff; cp += 4) {
        try {
            if (font.charToGlyphIndex(String.fromCodePoint(cp)) > 0) puaCount++;
        } catch {}
    }
    let enLetterCount = 0;
    for (const cp of EN_TEST_CHARS) {
        try {
            if (font.charToGlyphIndex(String.fromCodePoint(cp)) > 0) enLetterCount++;
        } catch {}
    }
    return {
        isVariable,
        supportsTashkeel: tashkeelHits >= 4,
        supportsArabicIndicNumerals: indicHits >= 8,
        supportsCyrillic: cyrillicHits >= 8,
        hasItalic,
        isMonospace,
        isBilingual: script === "AR/EN",
        puaCount,
        enLetterCount,
    };
}

/**
 * Classifies English/Latin fonts into Sans Serif, Serif, Slab Serif, Monospace,
 * Script, Blackletter, and Display using OS/2 sFamilyClass, PANOSE, post.isFixedPitch,
 * uppercase "I" glyph contour geometry, and name keywords.
 */
function classifyLatinStyle(font, familyName = "", styleName = "", capabilities = {}) {
    const out = new Set();
    const combined = `${familyName} ${styleName}`;
    const panose = font.tables?.os2?.panose || [];
    const sFamClass = font.tables?.os2?.sFamilyClass || 0;
    const classId = (sFamClass >> 8) & 0xff;

    if (capabilities.isMonospace || /\b(mono|monospac|consol|courier|code|fixed)\b/i.test(combined)) {
        out.add("mono");
    }
    if (/\b(blackletter|fraktur|old\s*english|unzial)\b/i.test(combined)) {
        out.add("blackletter");
    }
    if (/\b(slab|clarendon|rockwell|egyptian|typewriter)\b/i.test(combined) || classId === 5 || panose[1] === 5 || panose[1] === 6) {
        out.add("slab");
    }
    if (
        panose[0] === 3 ||
        classId === 10 ||
        /\b(script|cursive|brush|handwrit|callig|signature)\b/i.test(combined)
    ) {
        out.add("script");
    }
    if (
        panose[0] === 4 ||
        classId === 9 ||
        /\b(display|poster|headline|stencil|ornament|rough|vintage|retro)\b/i.test(combined)
    ) {
        out.add("display");
    }

    // Serif vs Sans Serif detection
    const explicitSerifName = /\b(serif|garamond|baskerville|bodoni|didot|palatino|georgia|caslon|times|antiqua)\b/i.test(combined) && !/sans\s*serif/i.test(combined);
    const explicitSansName = /\b(sans|grotes|helvetica|arial|futura|avenir|proxima|montserrat|roboto|inter|gotham)\b/i.test(combined);

    if (explicitSerifName || (classId >= 1 && classId <= 4) || (panose[1] >= 2 && panose[1] <= 4) || (panose[1] >= 7 && panose[1] <= 10)) {
        if (!out.has("slab")) out.add("serif");
    } else if (explicitSansName || classId === 8 || (panose[1] >= 11 && panose[1] <= 13)) {
        out.add("sans");
    } else if (!out.has("script") && !out.has("blackletter") && !out.has("slab") && !out.has("mono")) {
        // Fallback: inspect uppercase "I" glyph path commands cleanly
        try {
            const gI = font.charToGlyph("I");
            const cmds = gI?.path?.commands || [];
            if (cmds.length > 0 && cmds.length <= 7) {
                out.add("sans");
            } else if (cmds.length >= 9 && cmds.length <= 36) {
                const curves = cmds.filter((c) => c.type === "C" || c.type === "Q").length;
                if (curves >= 4) out.add("serif");
                else if (cmds.length >= 12) out.add("slab");
                else out.add("sans");
            }
        } catch {}
    }

    return Array.from(out);
}

function extractSupportedGlyphSample(font) {
    const arChars = "أبتثجحخدذرزسشصضطظعغفقكلمنهويءآأؤإئ٠١٢٣٤٥٦٧٨٩";
    const enChars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%&";
    const supportedAr = [];
    const supportedEn = [];

    for (const ch of arChars) {
        try {
            if (font.charToGlyphIndex(ch) > 0) supportedAr.push(ch);
        } catch {}
    }
    for (const ch of enChars) {
        try {
            if (font.charToGlyphIndex(ch) > 0) supportedEn.push(ch);
        } catch {}
    }

    const supportedSym = [];
    if (supportedAr.length < 10 && supportedEn.length < 20 && font.glyphs) {
        for (let cp = 0xe000; cp <= 0xf8ff && supportedSym.length < 36; cp++) {
            try {
                const ch = String.fromCodePoint(cp);
                if (font.charToGlyphIndex(ch) > 0) supportedSym.push(ch);
            } catch {}
        }
        if (supportedSym.length < 12) {
            for (let cp = 0xf020; cp <= 0xf0ff && supportedSym.length < 36; cp++) {
                try {
                    const ch = String.fromCodePoint(cp);
                    if (font.charToGlyphIndex(ch) > 0 && !supportedSym.includes(ch)) supportedSym.push(ch);
                } catch {}
            }
        }
    }

    return { ar: supportedAr, en: supportedEn, sym: supportedSym };
}

const ARABIC_ONLY_STYLE_IDS = new Set(["kufic", "naskh", "ruqaa", "diwani", "thuluth"]);

function autoTagFontStyles({
    familyName = "",
    caption = "",
    weightClass = 400,
    contrast = "medium",
    supportsArabic = true,
    latinClasses = [],
}) {
    const combined = `${familyName} ${caption}`;
    const tags = new Set(Array.isArray(latinClasses) ? latinClasses : []);
    for (const rule of STYLE_RULES) {
        if (!supportsArabic && ARABIC_ONLY_STYLE_IDS.has(rule.id)) continue;
        if (rule.patterns.some((rx) => rx.test(combined))) {
            tags.add(rule.id);
        }
    }
    if (tags.size === 0) {
        if (weightClass >= 700) {
            tags.add("display");
        } else if (supportsArabic && contrast === "high") {
            tags.add("naskh");
        } else if (!supportsArabic) {
            tags.add("sans");
        } else {
            tags.add("geometric");
        }
    }
    return Array.from(tags);
}

const STANDARD_AXIS_NAMES = {
    wght: "Weight",
    wdth: "Width",
    slnt: "Slant",
    ital: "Italic",
    opsz: "Optical Size",
    GRAD: "Grade",
    CASL: "Casual",
    CRSV: "Cursive",
    MONO: "Monospace",
    SOFT: "Softness",
    WONK: "Wonky",
    XOPQ: "Thick Stroke",
    YOPQ: "Thin Stroke",
    XTRA: "Counter Width",
    YTAS: "Ascender Height",
    YTDE: "Descender Depth",
    YTLC: "Lowercase Height",
    YTUC: "Uppercase Height",
};

function extractVariableAxes(font) {
    const rawAxes = font?.tables?.fvar?.axes;
    if (!Array.isArray(rawAxes) || rawAxes.length === 0) return [];
    const axes = [];
    for (const ax of rawAxes) {
        if (!ax || !ax.tag) continue;
        const tag = String(ax.tag).slice(0, 4);
        const minValue = Number(ax.minValue);
        const defaultValue = Number(ax.defaultValue);
        const maxValue = Number(ax.maxValue);
        if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) continue;
        const axisName =
            pickLocalizedName(ax.name) ||
            STANDARD_AXIS_NAMES[tag] ||
            tag.toUpperCase();
        axes.push({
            tag,
            name: axisName,
            minValue,
            defaultValue: Number.isFinite(defaultValue) ? defaultValue : minValue,
            maxValue,
        });
    }
    return axes;
}

function extractVariableInstances(font) {
    const rawInstances = font?.tables?.fvar?.instances;
    if (!Array.isArray(rawInstances) || rawInstances.length === 0) return [];
    const out = [];
    const seen = new Set();
    for (const inst of rawInstances) {
        if (!inst || !inst.coordinates || typeof inst.coordinates !== "object") continue;
        const name = pickLocalizedName(inst.name) || "";
        const coords = {};
        for (const [k, v] of Object.entries(inst.coordinates)) {
            const num = Number(v);
            if (Number.isFinite(num)) coords[String(k).slice(0, 4)] = num;
        }
        if (Object.keys(coords).length === 0) continue;
        const label = name || Object.entries(coords).map(([k, v]) => `${k}:${v}`).join(" ");
        if (seen.has(label)) continue;
        seen.add(label);
        out.push({ name: label, coordinates: coords });
    }
    return out;
}

function cleanNameTableStr(nameObj) {
    if (!nameObj) return "";
    return String(nameObj.en || Object.values(nameObj)[0] || "").replace(/\s+/g, " ").trim();
}

const FOUNDRY_PREFIX_RULES = [
    [/^(?:the\s+)?monotype\b|agfa monotype/i, "Monotype"],
    [/^(?:the\s+)?itc\b|international typeface/i, "ITC"],
    [/^(urw|urw\+\+|urw type foundry|urw studio)/i, "URW Type Foundry"],
    [/^(adobe|adobe systems|adobe originals)/i, "Adobe"],
    [/^(linotype|linotype library|linotype gmbh)/i, "Linotype"],
    [/^(microsoft|microsoft corporation)/i, "Microsoft"],
    [/^(google|google inc|google llc)/i, "Google Fonts"],
    [/^(the font bureau|font bureau)/i, "Font Bureau"],
    [/^(fontfont|ff )/i, "FontFont"],
    [/^(29lt|29letters)/i, "29LT"],
    [/^(zetafonts)/i, "Zetafonts"],
    [/^(grilli type|\bgt )/i, "Grilli Type"],
    [/^(dinamo|abcdinamo)/i, "Dinamo"],
    [/^(pangram pangram|\bpp )/i, "Pangram Pangram"],
    [/^(commercial type)/i, "Commercial Type"],
    [/^(dalton maag)/i, "Dalton Maag"],
    [/^(tptq arabic|typotheque)/i, "Typotheque"],
    [/^(sakkal design|mamoun sakkal)/i, "Sakkal Design"],
    [/^(arabictype|arabic type|boutros)/i, "Boutros"],
    [/^(diwan|diwan software)/i, "Diwan"],
    [/^(alfont|khaled hosny)/i, "Khaled Hosny"],
    [/^(paratype)/i, "ParaType"],
    [/^(bitstream)/i, "Bitstream"],
    [/^(emigre)/i, "Emigre"],
    [/^(berthold)/i, "Berthold"],
    [/^(house industries)/i, "House Industries"],
    [/^(klim type foundry|\bklim )/i, "Klim Type Foundry"],
    [/^(hoefler & co|hoefler|h&fj)/i, "Hoefler & Co."],
    [/^(sudtipos)/i, "Sudtipos"],
    [/^(exljbris|jos buivenga)/i, "exljbris"],
    [/^(atipo)/i, "Atipo Foundry"],
    [/^(indian type foundry|\bitf )/i, "Indian Type Foundry"],
    [/^(typesupply|type supply)/i, "Type Supply"],
    [/^(fathom|type-ø-tones)/i, "Type-Ø-Tones"],
    [/^(fontsmith)/i, "Fontsmith"],
    [/^(mark simonson)/i, "Mark Simonson"],
    [/^(latinotype)/i, "Latinotype"],
    [/^(dejavu)/i, "DejaVu"],
];

const VEND_ID_MAP = {
    MTI: "Monotype",
    TMC: "Monotype",
    ADBE: "Adobe",
    LINO: "Linotype",
    MSFT: "Microsoft",
    GOOG: "Google Fonts",
    ITC: "ITC",
    URW: "URW Type Foundry",
    "URW+": "URW Type Foundry",
    FB: "Font Bureau",
    "29LT": "29LT",
    ZETA: "Zetafonts",
    GT: "Grilli Type",
    DNMO: "Dinamo",
    PPF: "Pangram Pangram",
    CLMT: "Commercial Type",
    DLTM: "Dalton Maag",
    PARA: "ParaType",
    BSTR: "Bitstream",
    HTF: "Hoefler & Co.",
    KTF: "Klim Type Foundry",
    SIL: "SIL International",
};

function normalizeFoundryName(rawMfg = "", rawDesigner = "", achVendID = "", familyName = "") {
    const cleanMfg = String(rawMfg || "")
        .replace(/\(c\)|©|®|™/gi, "")
        .replace(/^(copyright\s+\d{4}(?:-\d{4})?\s+by\s+)/i, "")
        .replace(/,?\s+(inc\.?|llc\.?|ltd\.?|corp\.?|corporation|gmbh|co\.?|srl|sas|limited)\b\.?/gi, "")
        .replace(/\s+/g, " ")
        .trim();
    const cleanDes = String(rawDesigner || "").replace(/\s+/g, " ").trim();
    const vend = String(achVendID || "").trim().toUpperCase();

    for (const [rx, label] of FOUNDRY_PREFIX_RULES) {
        if (cleanMfg && rx.test(cleanMfg)) return label;
    }
    if (cleanMfg && !/^(unknown|none|default|font|author|user|me|trial|demo)$/i.test(cleanMfg) && cleanMfg.length >= 2 && cleanMfg.length <= 48) {
        return cleanMfg;
    }
    if (vend && VEND_ID_MAP[vend]) return VEND_ID_MAP[vend];
    for (const [rx, label] of FOUNDRY_PREFIX_RULES) {
        if (cleanDes && rx.test(cleanDes)) return label;
    }
    if (/^29lt\b/i.test(familyName)) return "29LT";
    if (/^itc\b/i.test(familyName)) return "ITC";
    if (/^ff\s+[a-z]/i.test(familyName)) return "FontFont";
    if (/^urw\b/i.test(familyName)) return "URW Type Foundry";
    if (/^gt\s+[a-z]/i.test(familyName)) return "Grilli Type";
    if (/^pp\s+[a-z]/i.test(familyName)) return "Pangram Pangram";
    if (cleanDes && cleanDes.length >= 2 && cleanDes.length <= 44 && !/^(unknown|none|various)$/i.test(cleanDes)) {
        return cleanDes;
    }
    return "";
}

function extractFoundryMetadata(font, familyName = "") {
    const names = font?.names || {};
    const rawMfg = cleanNameTableStr(names.manufacturer);
    const rawDesigner = cleanNameTableStr(names.designer);
    const rawDesc = cleanNameTableStr(names.description);
    const achVendID = String(font?.tables?.os2?.achVendID || "").trim();
    const foundry = normalizeFoundryName(rawMfg, rawDesigner, achVendID, familyName);
    const fontDescription = rawDesc && rawDesc.length >= 12 ? rawDesc.slice(0, 600) : "";
    return {
        foundry,
        designer: rawDesigner,
        achVendID,
        fontDescription,
    };
}

function extractFoundryMetadataFromFile(filePath, familyName = "") {
    if (!filePath || !fs.existsSync(filePath)) return null;
    try {
        const buf = fs.readFileSync(filePath);
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        const font = opentype.parse(ab);
        return extractFoundryMetadata(font, familyName || cleanNameTableStr(font?.names?.fontFamily));
    } catch {
        return null;
    }
}

function parseFontBuffer(buf, hintName = "font.ttf") {
    const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const font = opentype.parse(ab);

    const names = font.names || {};
    const familyRaw =
        pickLocalizedName(names.preferredFamily) ||
        pickLocalizedName(names.fontFamily) ||
        path.basename(hintName, path.extname(hintName));

    const styleRaw =
        pickLocalizedName(names.preferredSubfamily) ||
        pickLocalizedName(names.fontSubfamily) ||
        "Regular";

    let psRaw = pickLocalizedName(names.postScriptName);
    if (!psRaw) {
        psRaw = `${familyRaw}-${styleRaw}`.replace(/[^a-zA-Z0-9_-]/g, "");
    }

    const weightClass = inferWeightClass(styleRaw, font.tables?.os2?.usWeightClass);
    const widthProportion = inferWidthProportion(font, styleRaw, familyRaw);
    const panoseContrast = inferPanoseContrast(font);
    const script = detectScriptSupport(font);
    const capabilities = detectCapabilities(font, script, styleRaw);
    const latinClasses = script === "EN" || script === "AR/EN"
        ? classifyLatinStyle(font, familyRaw, styleRaw, capabilities)
        : [];
    const isIconFont = detectIconOrSymbolPack({
        familyName: familyRaw,
        caption: "",
        script,
        puaCount: capabilities.puaCount || 0,
        enLetterCount: capabilities.enLetterCount || 0,
    });
    const glyphSample = extractSupportedGlyphSample(font);
    const variableAxes = extractVariableAxes(font);
    const variableInstances = extractVariableInstances(font);
    if (variableAxes.length > 0) {
        capabilities.isVariable = true;
    }
    const foundryMeta = extractFoundryMetadata(font, familyRaw);
    const languages = detectFontLanguages(font, script);

    return {
        family: familyRaw,
        style: styleRaw,
        postscript: psRaw,
        foundry: foundryMeta.foundry,
        designer: foundryMeta.designer,
        achVendID: foundryMeta.achVendID,
        fontDescription: foundryMeta.fontDescription,
        weightClass,
        widthProportion,
        contrast: panoseContrast || "medium",
        capabilities,
        latinClasses,
        languages,
        isIconFont,
        script,
        supports_arabic: script === "AR" || script === "AR/EN",
        supports_latin: script === "EN" || script === "AR/EN",
        glyphCount: font.numGlyphs || 0,
        glyphSample,
        variableAxes,
        variableInstances,
        fileHash: hash,
        ext: path.extname(hintName).toLowerCase(),
        fileSize: buf.length,
    };
}

function parseFontFile(filePath) {
    const buf = fs.readFileSync(filePath);
    return parseFontBuffer(buf, path.basename(filePath));
}

function expandCoverageGlyphs(cov) {
    if (!cov) return [];
    if (Array.isArray(cov.glyphs)) return cov.glyphs;
    if (Array.isArray(cov.ranges)) {
        const out = [];
        for (const r of cov.ranges) {
            const start = Number(r.start) || 0;
            const end = Number(r.end) || start;
            for (let g = start; g <= end && out.length < 4096; g++) out.push(g);
        }
        return out;
    }
    return [];
}

function buildGsubFeatureMap(font) {
    const map = new Map();
    const availableFeatures = new Set();
    const gsub = font?.tables?.gsub;
    if (!gsub || !Array.isArray(gsub.features) || !Array.isArray(gsub.lookups)) {
        return { map, availableFeatures: [] };
    }

    const addTag = (gid, tag) => {
        if (typeof gid !== "number" || gid <= 0 || !Number.isFinite(gid)) return;
        let set = map.get(gid);
        if (!set) {
            set = new Set();
            map.set(gid, set);
        }
        set.add(tag);
    };

    for (const feat of gsub.features) {
        const tag = String(feat?.tag || "").trim();
        if (!tag) continue;
        availableFeatures.add(tag);
        const lookupIndexes = feat?.feature?.lookupListIndexes || [];
        for (const lIdx of lookupIndexes) {
            const lookup = gsub.lookups[lIdx];
            if (!lookup || !Array.isArray(lookup.subtables)) continue;
            for (const rawSub of lookup.subtables) {
                const sub = rawSub?.extension || rawSub;
                if (!sub) continue;
                try {
                    if (typeof sub.deltaGlyphId === "number" && sub.coverage) {
                        for (const g of expandCoverageGlyphs(sub.coverage)) {
                            addTag((g + sub.deltaGlyphId) & 0xffff, tag);
                        }
                    } else if (Array.isArray(sub.substitute)) {
                        for (const g of sub.substitute) addTag(g, tag);
                    } else if (Array.isArray(sub.alternateSets)) {
                        for (const set of sub.alternateSets) {
                            for (const g of set || []) addTag(g, tag);
                        }
                    } else if (Array.isArray(sub.alternates)) {
                        for (const set of sub.alternates) {
                            for (const g of set || []) addTag(g, tag);
                        }
                    } else if (Array.isArray(sub.sequences)) {
                        for (const seq of sub.sequences) {
                            for (const g of seq || []) addTag(g, tag);
                        }
                    } else if (Array.isArray(sub.ligatureSets)) {
                        for (const ligSet of sub.ligatureSets) {
                            for (const lig of ligSet || []) {
                                if (typeof lig?.ligGlyph === "number") addTag(lig.ligGlyph, tag);
                            }
                        }
                    }
                } catch {}
            }
        }
    }
    return { map, availableFeatures: Array.from(availableFeatures).sort() };
}

function glyphPriorityUnicode(cp) {
    if (cp >= 0x0600 && cp <= 0x06ff) return 0; // Arabic core
    if (cp >= 0xfb50 && cp <= 0xfdff) return 1; // Arabic Presentation Forms-A
    if (cp >= 0xfe70 && cp <= 0xfeff) return 1; // Arabic Presentation Forms-B
    if (cp >= 0xe000 && cp <= 0xf8ff) return 2; // PUA icons/ornaments
    if (cp >= 0x0021 && cp <= 0x007e) return 3; // Basic Latin
    return 4;
}

const FEATURE_PRIORITY_TAGS = new Set([
    "swsh", "cswh", "salt", "ornm", "titl", "dlig", "liga", "aalt",
    "ss01", "ss02", "ss03", "ss04", "ss05", "ss06", "ss07", "ss08",
    "ss09", "ss10", "ss11", "ss12", "ss13", "ss14", "ss15", "ss16",
    "ss17", "ss18", "ss19", "ss20", "frac", "calt", "rlig",
]);

function glyphToVectorRecord(glyph, gid, features) {
    if (!glyph) return null;
    try {
        const pathObj = glyph.getPath(0, 0, 100);
        const cmds = pathObj?.commands;
        if (!cmds || cmds.length === 0) return null;
        const bb = pathObj.getBoundingBox();
        const bw = bb.x2 - bb.x1;
        const bh = bb.y2 - bb.y1;
        if (!Number.isFinite(bw) || !Number.isFinite(bh) || bw <= 0.1 || bh <= 0.1) {
            return null;
        }
        const pad = Math.max(4, Math.round(Math.max(bw, bh) * 0.12));
        const viewBox = `${(bb.x1 - pad).toFixed(1)} ${(bb.y1 - pad).toFixed(1)} ${(bw + pad * 2).toFixed(1)} ${(bh + pad * 2).toFixed(1)}`;
        const pathData = pathObj.toPathData(2);
        if (!pathData) return null;

        const hasUnicode = typeof glyph.unicode === "number" && Number.isFinite(glyph.unicode) && glyph.unicode >= 0x20;
        let charStr = "";
        if (hasUnicode) {
            try { charStr = String.fromCodePoint(glyph.unicode); } catch {}
        }
        return {
            gid,
            name: glyph.name || `gid_${gid}`,
            unicode: hasUnicode ? glyph.unicode : null,
            unicodeHex: hasUnicode ? `U+${glyph.unicode.toString(16).toUpperCase().padStart(4, "0")}` : null,
            char: charStr,
            features: features || [],
            viewBox,
            pathData,
        };
    } catch {
        return null;
    }
}

function inspectFontGlyphs(filePath, opts = {}) {
    const unicodeLimit = opts.unicodeLimit || 220;
    const featureLimit = opts.featureLimit || 320;
    const buf = fs.readFileSync(filePath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const font = opentype.parse(ab);

    const { map: gsubMap, availableFeatures } = buildGsubFeatureMap(font);
    const totalGlyphs = font.glyphs?.length || 0;

    const unicodeCandidates = [];
    const featureCandidates = [];
    const supportedSet = new Set();

    for (let gid = 1; gid < totalGlyphs; gid++) {
        const glyph = font.glyphs.get(gid);
        if (!glyph) continue;
        const tags = gsubMap.has(gid) ? Array.from(gsubMap.get(gid)) : [];
        const hasUnicode = typeof glyph.unicode === "number" && glyph.unicode >= 0x20;
        const hasPriorityFeature = tags.some((t) => FEATURE_PRIORITY_TAGS.has(t));

        if (hasUnicode) {
            supportedSet.add(glyph.unicode);
            unicodeCandidates.push({ glyph, gid, tags, prio: glyphPriorityUnicode(glyph.unicode) });
        }
        if (!hasUnicode || hasPriorityFeature) {
            const nameLower = String(glyph.name || "").toLowerCase();
            if (/^(\.null|nonmarkingreturn|space|uni00a0|cr)$/i.test(nameLower)) continue;
            const featScore =
                (tags.some((t) => /^(swsh|cswh|salt|ornm|titl|ss\d+|dlig)$/.test(t)) ? 0 :
                    tags.some((t) => /^(liga|rlig|calt|aalt)$/.test(t)) ? 1 :
                        tags.length > 0 ? 2 : 3);
            featureCandidates.push({ glyph, gid, tags, prio: featScore });
        }
    }

    unicodeCandidates.sort((a, b) => a.prio - b.prio || a.glyph.unicode - b.glyph.unicode);
    featureCandidates.sort((a, b) => a.prio - b.prio || a.gid - b.gid);

    const unicodeGlyphs = [];
    for (const c of unicodeCandidates) {
        if (unicodeGlyphs.length >= unicodeLimit) break;
        const rec = glyphToVectorRecord(c.glyph, c.gid, c.tags);
        if (rec) unicodeGlyphs.push(rec);
    }

    const featureGlyphs = [];
    for (const c of featureCandidates) {
        if (featureGlyphs.length >= featureLimit) break;
        const rec = glyphToVectorRecord(c.glyph, c.gid, c.tags);
        if (rec) featureGlyphs.push(rec);
    }

    return {
        ok: true,
        totalGlyphs,
        unicodeTotal: unicodeCandidates.length,
        featureTotal: featureCandidates.length,
        availableFeatures,
        supportedUnicodes: Array.from(supportedSet),
        unicodeGlyphs,
        featureGlyphs,
        variableAxes: extractVariableAxes(font),
        variableInstances: extractVariableInstances(font),
    };
}

function renderSpecimenSvg(filePath, text, fontSize = 72) {
    if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: "Font file not found." };
    const cleanText = String(text || "").trim();
    if (!cleanText) return { ok: false, error: "Preview text is empty." };
    const buf = fs.readFileSync(filePath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const font = opentype.parse(ab);
    const size = Math.max(24, Math.min(240, Number(fontSize) || 72));
    const pathObj = font.getPath(cleanText, 0, size, size, { kerning: true });
    const bb = pathObj.getBoundingBox();
    const w = Math.max(10, bb.x2 - bb.x1);
    const h = Math.max(10, bb.y2 - bb.y1);
    const pad = Math.round(size * 0.18);
    const viewBox = `${(bb.x1 - pad).toFixed(1)} ${(bb.y1 - pad).toFixed(1)} ${(w + pad * 2).toFixed(1)} ${(h + pad * 2).toFixed(1)}`;
    const pathData = pathObj.toPathData(2);
    if (!pathData) return { ok: false, error: "Could not vectorize specimen text." };
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${Math.round(w + pad * 2)}" height="${Math.round(h + pad * 2)}"><path d="${pathData}" fill="currentColor"/></svg>`;
    return { ok: true, svg };
}

module.exports = {
    STYLE_RULES,
    parseFontFile,
    parseFontBuffer,
    autoTagFontStyles,
    inferWeightClass,
    detectIconOrSymbolPack,
    inspectFontGlyphs,
    extractVariableAxes,
    extractVariableInstances,
    renderSpecimenSvg,
    normalizeFoundryName,
    extractFoundryMetadataFromFile,
};
