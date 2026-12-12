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

function parseFontFile(filePath) {
    const buf = fs.readFileSync(filePath);
    const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const font = opentype.parse(ab);

    const names = font.names || {};
    const familyRaw =
        pickLocalizedName(names.preferredFamily) ||
        pickLocalizedName(names.fontFamily) ||
        path.basename(filePath, path.extname(filePath));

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

    return {
        family: familyRaw,
        style: styleRaw,
        postscript: psRaw,
        weightClass,
        widthProportion,
        contrast: panoseContrast || "medium",
        capabilities,
        latinClasses,
        isIconFont,
        script,
        supports_arabic: script === "AR" || script === "AR/EN",
        supports_latin: script === "EN" || script === "AR/EN",
        glyphCount: font.numGlyphs || 0,
        glyphSample,
        fileHash: hash,
        ext: path.extname(filePath).toLowerCase(),
        fileSize: buf.length,
    };
}

module.exports = {
    STYLE_RULES,
    parseFontFile,
    autoTagFontStyles,
    inferWeightClass,
    detectIconOrSymbolPack,
};
