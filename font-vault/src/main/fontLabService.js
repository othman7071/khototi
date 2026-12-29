const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const opentype = require("opentype.js");
const paths = require("./paths");
const vaultStore = require("./vaultStore");
const snapshotSync = require("./snapshotSync");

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
    KASH: "Kashida",
};

const OPENTYPE_FEATURE_META = {
    liga: { label: "Standard Ligatures", category: "Ligatures", sample: "fi fl ffi ffl لا" },
    dlig: { label: "Discretionary Ligatures", category: "Ligatures", sample: "ct st Th sp fi" },
    clig: { label: "Contextual Ligatures", category: "Ligatures", sample: "لا لله محمد" },
    rlig: { label: "Required Ligatures", category: "Ligatures", sample: "لا لأ لإ لآ" },
    hlig: { label: "Historical Ligatures", category: "Ligatures", sample: "st ct ſi" },
    calt: { label: "Contextual Alternates", category: "Alternates", sample: "بسم الله الرحمن — fi->fl" },
    salt: { label: "Stylistic Alternates", category: "Alternates", sample: "a g Q R & ك ه" },
    swsh: { label: "Swash Forms", category: "Alternates", sample: "Q R K M ن ي" },
    cswh: { label: "Contextual Swash", category: "Alternates", sample: "Quality Typography" },
    aalt: { label: "Access All Alternates", category: "Alternates", sample: "A a g 0 1 ك ه" },
    hist: { label: "Historical Forms", category: "Alternates", sample: "s t r f" },
    ornm: { label: "Ornaments", category: "Alternates", sample: "* • ✦ ❖" },
    locl: { label: "Localized Forms", category: "Localization", sample: "۴ ۵ ۶ گ چ پ ژ" },
    smcp: { label: "Small Capitals", category: "Capitals", sample: "Typography Specimen" },
    c2sc: { label: "Caps to Small Caps", category: "Capitals", sample: "KHOTOTI FONTS 2026" },
    pcap: { label: "Petite Capitals", category: "Capitals", sample: "Editorial Design" },
    c2pc: { label: "Caps to Petite Caps", category: "Capitals", sample: "EDITORIAL DESIGN" },
    case: { label: "Case-Sensitive Forms", category: "Capitals", sample: "(A-B) [C:D] «E»" },
    titl: { label: "Titling Alternates", category: "Capitals", sample: "HEADLINE TITLE" },
    cpsp: { label: "Capital Spacing", category: "Capitals", sample: "TYPOGRAPHY" },
    unic: { label: "Unicase", category: "Capitals", sample: "Unicase Display" },
    onum: { label: "Oldstyle Figures", category: "Figures", sample: "0123456789" },
    lnum: { label: "Lining Figures", category: "Figures", sample: "0123456789" },
    tnum: { label: "Tabular Figures", category: "Figures", sample: "1,234.56 / 7,890.12" },
    pnum: { label: "Proportional Figures", category: "Figures", sample: "11:45 — 2026" },
    zero: { label: "Slashed Zero", category: "Figures", sample: "0O 0123456789" },
    frac: { label: "Fractions", category: "Figures", sample: "1/2 3/4 5/8 7/16" },
    afrc: { label: "Alternative Fractions", category: "Figures", sample: "1/2 3/4 5/8" },
    sups: { label: "Superscript", category: "Figures", sample: "x2 m3 1st" },
    subs: { label: "Subscript", category: "Figures", sample: "H2O CO2" },
    ordn: { label: "Ordinals", category: "Figures", sample: "1st 2nd 3rd No" },
    numr: { label: "Numerators", category: "Figures", sample: "12345" },
    dnom: { label: "Denominators", category: "Figures", sample: "67890" },
    kern: { label: "Kerning", category: "Positioning", sample: "AV WA To Ty VA" },
    mark: { label: "Mark Positioning", category: "Arabic & Marks", sample: "بِسْمِ اللَّهِ الرَّحْمَٰنِ" },
    mkmk: { label: "Mark-to-Mark Positioning", category: "Arabic & Marks", sample: "شَدَّةٌ وَتَشْكِيلٌ" },
    curs: { label: "Cursive Attachment", category: "Arabic & Marks", sample: "خطوط عربية متصلة" },
    dist: { label: "Distances", category: "Positioning", sample: "أبجد هوز" },
    init: { label: "Initial Forms", category: "Arabic Shaping", sample: "بـ تـ سـ كـ مـ" },
    medi: { label: "Medial Forms", category: "Arabic Shaping", sample: "ـبـ ـتـ ـسـ ـكـ ـمـ" },
    fina: { label: "Final Forms", category: "Arabic Shaping", sample: "ـب ـت ـس ـك ـم" },
    isol: { label: "Isolated Forms", category: "Arabic Shaping", sample: "ب ت س ك م" },
    med2: { label: "Medial Forms #2", category: "Arabic Shaping", sample: "ـهـ ـيـ" },
    fin2: { label: "Terminal Forms #2", category: "Arabic Shaping", sample: "ـة ـي" },
    fin3: { label: "Terminal Forms #3", category: "Arabic Shaping", sample: "ـى ـئ" },
    ccmp: { label: "Glyph Composition", category: "Arabic & Marks", sample: "آ أ إ ئ ؤ" },
    stch: { label: "Stretching Glyph", category: "Arabic Shaping", sample: "كتــــابة" },
    mset: { label: "Mark Positioning via Sub", category: "Arabic & Marks", sample: "تَشْكِيلٌ" },
};

const REQUIRED_FEATURE_TAGS = new Set([
    "ccmp", "locl", "mark", "mkmk", "rlig", "init", "medi", "fina", "isol", "curs", "kern", "dist", "mset",
]);

const ARABIC_CORE_CODEPOINTS = [
    0x0627, 0x0628, 0x062a, 0x062b, 0x062c, 0x062d, 0x062e,
    0x062f, 0x0630, 0x0631, 0x0632, 0x0633, 0x0634, 0x0635,
    0x0636, 0x0637, 0x0638, 0x0639, 0x063a, 0x0641, 0x0642,
    0x0643, 0x0644, 0x0645, 0x0646, 0x0647, 0x0648, 0x064a,
];
const LATIN_CORE_CODEPOINTS = [
    ...Array.from({ length: 26 }, (_, i) => 0x0041 + i),
    ...Array.from({ length: 26 }, (_, i) => 0x0061 + i),
];
const LATIN_EXT_SAMPLE_CHARS = "ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿ";
const LATIN_EXT_CODEPOINTS = Array.from(LATIN_EXT_SAMPLE_CHARS).map((ch) => ch.codePointAt(0));
const PERSIAN_CODEPOINTS = [0x067e, 0x0686, 0x0698, 0x06af, 0x06a9, 0x06cc]; // پ چ ژ گ ک ی
const URDU_CODEPOINTS = [0x0679, 0x0688, 0x0691, 0x06ba, 0x06c1, 0x06d2];    // ٹ ڈ ڑ ں ہ ے
const KURDISH_CODEPOINTS = [0x0695, 0x06b5, 0x06a4, 0x06ce, 0x06c6, 0x06d5]; // ڕ ڵ ڤ ێ ۆ ە
const TASHKEEL_CODEPOINTS = [0x064b, 0x064c, 0x064d, 0x064e, 0x064f, 0x0650, 0x0651, 0x0652];
const ARABIC_INDIC_DIGIT_CODEPOINTS = [0x0660, 0x0661, 0x0662, 0x0663, 0x0664, 0x0665, 0x0666, 0x0667, 0x0668, 0x0669];
const EXTENDED_ARABIC_PROBE_CODEPOINTS = [
    0x0670, 0x0671, 0x0679, 0x067e, 0x0686, 0x0688, 0x0691, 0x0698,
    0x06a4, 0x06a9, 0x06af, 0x06ba, 0x06be, 0x06c1, 0x06cc, 0x06d2, 0x06d5,
];

function readDownloadsStateSafe() {
    try {
        const vp = paths.getPaths();
        const fp = path.join(vp.VAULT_DATA_DIR, "v8_downloads_state.json");
        if (!fs.existsSync(fp)) return {};
        return JSON.parse(fs.readFileSync(fp, "utf8")) || {};
    } catch {
        return {};
    }
}

function toFileUrl(absPath) {
    if (!absPath) return "";
    try {
        return pathToFileURL(path.resolve(absPath)).href;
    } catch {
        return `file:///${String(absPath).replace(/\\/g, "/")}`;
    }
}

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

function describeOpenTypeFeature(tagRaw) {
    const tag = String(tagRaw || "").trim();
    if (!tag || tag.length !== 4) return null;

    if (OPENTYPE_FEATURE_META[tag]) {
        return { tag, ...OPENTYPE_FEATURE_META[tag] };
    }
    const ssMatch = tag.match(/^ss(\d{2})$/);
    if (ssMatch) {
        const num = Number(ssMatch[1]);
        if (num >= 1 && num <= 20) {
            return {
                tag,
                label: `Stylistic Set ${num}`,
                category: "Stylistic Sets",
                sample: "Aa Bb Gg Qq Rr 0123 أبجد",
            };
        }
    }
    const cvMatch = tag.match(/^cv(\d{2})$/);
    if (cvMatch) {
        const num = Number(cvMatch[1]);
        if (num >= 1 && num <= 99) {
            return {
                tag,
                label: `Character Variant ${num}`,
                category: "Stylistic Sets",
                sample: "Aa Bb Gg 0123 أبجد",
            };
        }
    }
    return {
        tag,
        label: tag.toUpperCase(),
        category: "Other",
        sample: "Aa Bb Cc 0123 أبجد",
    };
}

function extractAxesFromFont(font) {
    const rawAxes = font?.tables?.fvar?.axes;
    if (!Array.isArray(rawAxes) || rawAxes.length === 0) return [];
    const out = [];
    for (const ax of rawAxes) {
        if (!ax || !ax.tag) continue;
        const tag = String(ax.tag).slice(0, 4);
        const minValue = Number(ax.minValue);
        const defaultValue = Number(ax.defaultValue);
        const maxValue = Number(ax.maxValue);
        if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) continue;
        const name = pickLocalizedName(ax.name) || STANDARD_AXIS_NAMES[tag] || tag.toUpperCase();
        out.push({
            tag,
            name,
            minValue,
            defaultValue: Number.isFinite(defaultValue) ? defaultValue : minValue,
            maxValue,
        });
    }
    return out;
}

function extractInstancesFromFont(font) {
    const rawInstances = font?.tables?.fvar?.instances;
    if (!Array.isArray(rawInstances) || rawInstances.length === 0) return [];
    const out = [];
    const seen = new Set();
    for (const inst of rawInstances) {
        if (!inst || !inst.coordinates || typeof inst.coordinates !== "object") continue;
        const coords = {};
        for (const [k, v] of Object.entries(inst.coordinates)) {
            const num = Number(v);
            if (Number.isFinite(num)) coords[String(k).slice(0, 4)] = num;
        }
        if (Object.keys(coords).length === 0) continue;
        const name =
            pickLocalizedName(inst.name) ||
            Object.entries(coords).map(([k, v]) => `${k} ${v}`).join(" · ");
        if (seen.has(name)) continue;
        seen.add(name);
        out.push({ name, coordinates: coords });
    }
    return out;
}

function extractFeaturesFromFont(font) {
    const tagSet = new Set();
    const tables = [font?.tables?.gsub, font?.tables?.gpos];
    for (const tbl of tables) {
        const list = tbl?.features;
        if (!Array.isArray(list)) continue;
        for (const feat of list) {
            const tag = String(feat?.tag || "").trim();
            if (tag.length === 4) tagSet.add(tag);
        }
    }
    const ordered = Array.from(tagSet).sort();
    const out = [];
    for (const tag of ordered) {
        const desc = describeOpenTypeFeature(tag);
        if (desc) out.push(desc);
    }
    return out;
}

function hasGlyphForCodepoint(font, cp) {
    try {
        return font.charToGlyphIndex(String.fromCodePoint(cp)) > 0;
    } catch {
        return false;
    }
}

function splitFeatures(featuresList) {
    const requiredFeatures = [];
    const optionalFeatures = [];
    for (const f of Array.isArray(featuresList) ? featuresList : []) {
        if (!f || !f.tag) continue;
        const isReq = REQUIRED_FEATURE_TAGS.has(f.tag);
        if (isReq) {
            requiredFeatures.push({ ...f, required: true, isCatchAll: false });
        } else {
            optionalFeatures.push({ ...f, required: false, isCatchAll: f.tag === "aalt" });
        }
    }
    return { requiredFeatures, optionalFeatures };
}

function measureCodepointSet(font, id, label, codepoints) {
    const total = codepoints.length;
    let supported = 0;
    for (const cp of codepoints) {
        if (hasGlyphForCodepoint(font, cp)) supported++;
    }
    const percent = total > 0 ? Math.round((supported / total) * 100) : 0;
    return { id, label, percent, supported, total };
}

function computeCoverageFromFont(font) {
    return [
        measureCodepointSet(font, "latin", "Latin (A–Z, a–z)", LATIN_CORE_CODEPOINTS),
        measureCodepointSet(font, "latinExt", "Latin Extended", LATIN_EXT_CODEPOINTS),
        measureCodepointSet(font, "arabicCore", "Arabic Core", ARABIC_CORE_CODEPOINTS),
        measureCodepointSet(font, "persian", "Persian", PERSIAN_CODEPOINTS),
        measureCodepointSet(font, "urdu", "Urdu", URDU_CODEPOINTS),
        measureCodepointSet(font, "kurdish", "Kurdish", KURDISH_CODEPOINTS),
        measureCodepointSet(font, "tashkeel", "Tashkeel", TASHKEEL_CODEPOINTS),
        measureCodepointSet(font, "arabicNumerals", "Arabic Numerals", ARABIC_INDIC_DIGIT_CODEPOINTS),
    ];
}

function computeFallbackCoverage(vaultFam, canon, arabicQa, hasLatinFlag) {
    const mk = (id, label, total, ratio) => {
        const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
        const supported = Math.round(total * clamped);
        const percent = total > 0 ? Math.round((supported / total) * 100) : 0;
        return { id, label, percent, supported, total };
    };
    const langs = Array.isArray(canon?.languages) ? canon.languages : [];
    const hasLatExtHint = hasLatinFlag && (langs.length >= 2 || (Array.isArray(canon?.features) && canon.features.length > 0));
    return [
        mk("latin", "Latin (A–Z, a–z)", LATIN_CORE_CODEPOINTS.length, hasLatinFlag ? 1 : 0),
        mk("latinExt", "Latin Extended", LATIN_EXT_CODEPOINTS.length, hasLatExtHint ? 0.85 : (hasLatinFlag ? 0.45 : 0)),
        mk("arabicCore", "Arabic Core", ARABIC_CORE_CODEPOINTS.length, arabicQa.hasArabic ? 1 : 0),
        mk("persian", "Persian", PERSIAN_CODEPOINTS.length, (canon?.supportsPersian || vaultFam?.capabilities?.supportsPersian) ? 1 : 0),
        mk("urdu", "Urdu", URDU_CODEPOINTS.length, (canon?.supportsUrdu || vaultFam?.capabilities?.supportsUrdu) ? 1 : 0),
        mk("kurdish", "Kurdish", KURDISH_CODEPOINTS.length, (canon?.supportsKurdish || vaultFam?.capabilities?.supportsKurdish) ? 1 : 0),
        mk("tashkeel", "Tashkeel", TASHKEEL_CODEPOINTS.length, arabicQa.hasTashkeel ? 1 : 0),
        mk("arabicNumerals", "Arabic Numerals", ARABIC_INDIC_DIGIT_CODEPOINTS.length, arabicQa.hasArabicIndicDigits ? 1 : 0),
    ];
}

function buildNaturalSummary({ isVariable, axes, features, optionalFeatures, arabicQa, coverage }) {
    const parts = [];
    if (isVariable && Array.isArray(axes) && axes.length > 0) {
        const axisNames = axes.slice(0, 4).map((a) => a.name || a.tag).join(", ");
        const axisLabel = axes.length === 1 ? "1 axis" : `${axes.length} axes`;
        parts.push(`Variable family with ${axisLabel} (${axisNames})`);
    } else if (isVariable) {
        parts.push("Variable font family");
    } else {
        parts.push("Static font family");
    }

    const totalFeat = Array.isArray(features) ? features.length : 0;
    const optCount = Array.isArray(optionalFeatures) ? optionalFeatures.length : 0;
    if (totalFeat > 0) {
        parts.push(`${totalFeat} OpenType ${totalFeat === 1 ? "feature" : "features"}`);
    } else if (optCount > 0) {
        parts.push(`${optCount} optional OpenType ${optCount === 1 ? "feature" : "features"}`);
    } else {
        parts.push("basic OpenType shaping");
    }

    const covMap = new Map((Array.isArray(coverage) ? coverage : []).map((c) => [c.id, c]));
    const scriptBits = [];
    const hasLatin = (covMap.get("latin")?.percent || 0) >= 80;
    if (arabicQa?.hasArabic) {
        const arExtras = [];
        if (arabicQa.hasTashkeel) arExtras.push("Tashkeel");
        if ((covMap.get("persian")?.percent || 0) >= 80) arExtras.push("Persian");
        if ((covMap.get("urdu")?.percent || 0) >= 80) arExtras.push("Urdu");
        if ((covMap.get("kurdish")?.percent || 0) >= 80) arExtras.push("Kurdish");
        if (arExtras.length > 0) {
            scriptBits.push(`Arabic + ${arExtras.join(", ")}`);
        } else {
            scriptBits.push("Arabic");
        }
    }
    if (hasLatin && !arabicQa?.hasArabic) scriptBits.push("Latin");
    else if (hasLatin && arabicQa?.hasArabic) scriptBits.unshift("Latin");

    const scriptClause = scriptBits.length > 0 ? `${scriptBits.join(" & ")} support` : "core script support";

    if (parts.length === 2) {
        return `${parts[0]}, ${parts[1]}, and ${scriptClause}.`;
    }
    return `${parts.join(", ")} with ${scriptClause}.`;
}

function inspectArabicQaFromFont(font) {
    let arHits = 0;
    const arGids = new Set();
    for (const cp of ARABIC_CORE_CODEPOINTS) {
        try {
            const gid = font.charToGlyphIndex(String.fromCodePoint(cp));
            if (gid > 0) {
                arHits++;
                arGids.add(gid);
            }
        } catch {}
    }

    let tashkeelHits = 0;
    for (const cp of TASHKEEL_CODEPOINTS) {
        if (hasGlyphForCodepoint(font, cp)) tashkeelHits++;
    }

    const hasKashida = hasGlyphForCodepoint(font, 0x0640);

    let indicDigitsHits = 0;
    for (const cp of ARABIC_INDIC_DIGIT_CODEPOINTS) {
        if (hasGlyphForCodepoint(font, cp)) indicDigitsHits++;
    }

    let extArHits = 0;
    for (const cp of EXTENDED_ARABIC_PROBE_CODEPOINTS) {
        if (hasGlyphForCodepoint(font, cp)) extArHits++;
    }
    if (extArHits === 0) {
        for (let cp = 0x0670; cp <= 0x06d5; cp++) {
            if (hasGlyphForCodepoint(font, cp)) {
                extArHits++;
                if (extArHits >= 4) break;
            }
        }
    }

    const hasArabicIndicDigits = indicDigitsHits >= 8;
    return {
        hasArabic: arHits >= 20 && arGids.size >= 14,
        hasTashkeel: tashkeelHits >= 4,
        hasKashida,
        hasArabicIndicDigits,
        hasArabicNumerals: hasArabicIndicDigits,
        hasExtendedArabic: extArHits >= 4,
        glyphCount: Number(font.numGlyphs || font.glyphs?.length || 0),
    };
}

function pickPrimaryLocalFace(localFaces) {
    if (!Array.isArray(localFaces) || localFaces.length === 0) return null;
    const varFace = localFaces.find((fc) => fc.isVariable);
    if (varFace) return varFace;

    const regularUpright = localFaces.find(
        (fc) => /^(regular|normal|roman|book)$/i.test(String(fc.style || "").trim())
    );
    if (regularUpright) return regularUpright;

    const weight400 = localFaces.find(
        (fc) => Number(fc.weight) === 400 && !/italic|oblique/i.test(String(fc.style || ""))
    );
    if (weight400) return weight400;

    return localFaces[0];
}

function collectLocalFaces(vaultFam, dlRec) {
    const rawLists = [];
    if (Array.isArray(vaultFam?.faces)) rawLists.push(...vaultFam.faces);
    if (Array.isArray(dlRec?.faces)) rawLists.push(...dlRec.faces);

    const out = [];
    const seenPaths = new Set();
    for (const fc of rawLists) {
        if (!fc || !fc.file_path) continue;
        const fp = String(fc.file_path);
        if (/^https?:\/\//i.test(fp) || /^file:\/\//i.test(fp)) continue;
        if (!fs.existsSync(fp)) continue;
        const key = path.resolve(fp).toLowerCase();
        if (seenPaths.has(key)) continue;
        seenPaths.add(key);

        out.push({
            style: String(fc.style || "Regular").trim() || "Regular",
            weight: Number(fc.weightClass || fc.weight || 400),
            isVariable: Boolean(fc.isVariable || (Array.isArray(fc.variableAxes) && fc.variableAxes.length > 0)),
            postscript: String(fc.ps || ""),
            filePath: fp,
            fileUrl: toFileUrl(fp),
        });
    }

    out.sort((a, b) => (Number(b.isVariable) - Number(a.isVariable)) || (a.weight - b.weight));
    return out;
}

function buildFallbackData(vaultFam, canon) {
    const isVariable = Boolean(
        canon?.isVariable ||
        vaultFam?.capabilities?.isVariable ||
        (Array.isArray(vaultFam?.variableAxes) && vaultFam.variableAxes.length > 0)
    );

    let axes = [];
    if (Array.isArray(vaultFam?.variableAxes) && vaultFam.variableAxes.length > 0) {
        axes = vaultFam.variableAxes.map((ax) => ({
            tag: String(ax.tag || "wght").slice(0, 4),
            name: String(ax.name || STANDARD_AXIS_NAMES[ax.tag] || ax.tag || "Weight"),
            minValue: Number(ax.minValue ?? 100),
            defaultValue: Number(ax.defaultValue ?? 400),
            maxValue: Number(ax.maxValue ?? 900),
        }));
    } else if (isVariable) {
        const wMin = Number(canon?.weightMin || vaultFam?.weightMin || 100);
        const wMax = Number(canon?.weightMax || vaultFam?.weightMax || 900);
        const minVal = Math.min(wMin, wMax);
        const maxVal = Math.max(wMin, wMax, minVal === 400 ? 900 : wMax);
        const defVal = 400 >= minVal && 400 <= maxVal ? 400 : minVal;
        axes = [{ tag: "wght", name: "Weight", minValue: minVal, defaultValue: defVal, maxValue: maxVal }];
    }

    const instances = Array.isArray(vaultFam?.variableInstances) ? vaultFam.variableInstances : [];

    const rawFeatTags = Array.isArray(canon?.features) ? canon.features : [];
    const seenFeats = new Set();
    const features = [];
    for (const rawTag of rawFeatTags) {
        const tag = String(rawTag || "").trim();
        if (!tag || seenFeats.has(tag)) continue;
        seenFeats.add(tag);
        const desc = describeOpenTypeFeature(tag);
        if (desc) features.push(desc);
    }

    const scripts = Array.isArray(canon?.scripts)
        ? canon.scripts
        : Array.isArray(vaultFam?.scripts)
            ? vaultFam.scripts
            : [];
    const hasArabic = Boolean(
        vaultFam?.supports_arabic ||
        scripts.some((s) => /arab/i.test(String(s || ""))) ||
        (Array.isArray(canon?.arabicStyles) && canon.arabicStyles.length > 0)
    );

    const hasArabicIndicDigits = Boolean(
        canon?.hasArabicNumerals ||
        vaultFam?.capabilities?.supportsArabicIndicNumerals
    );
    const hasLatin = Boolean(
        vaultFam?.supports_latin ||
        scripts.some((s) => /latin/i.test(String(s || ""))) ||
        !hasArabic
    );

    const arabicQa = {
        hasArabic,
        hasTashkeel: Boolean(
            canon?.hasWorkingTashkeel ||
            canon?.hasTashkeel ||
            canon?.hasTashkeelGlyphs ||
            vaultFam?.capabilities?.supportsTashkeel
        ),
        hasKashida: Boolean(canon?.hasKashida),
        hasArabicIndicDigits,
        hasArabicNumerals: hasArabicIndicDigits,
        hasExtendedArabic: Boolean(
            canon?.supportsPersian ||
            canon?.supportsUrdu ||
            canon?.supportsKurdish
        ),
        glyphCount: Number(vaultFam?.glyphCount || 0),
    };

    const coverage = computeFallbackCoverage(vaultFam, canon, arabicQa, hasLatin);

    return { isVariable, axes, instances, features, arabicQa, coverage };
}

async function inspectFontLab(familyIdRaw) {
    const rawId = String(familyIdRaw || "").trim();
    const emptyQa = {
        hasArabic: false,
        hasTashkeel: false,
        hasKashida: false,
        hasArabicIndicDigits: false,
        hasArabicNumerals: false,
        hasExtendedArabic: false,
        glyphCount: 0,
    };

    if (!rawId) {
        return {
            ok: false,
            error: "Font ID is required.",
            familyId: "",
            isLocal: false,
            isVariable: false,
            axes: [],
            instances: [],
            features: [],
            requiredFeatures: [],
            optionalFeatures: [],
            coverage: [],
            naturalSummary: "",
            arabicQa: emptyQa,
            localFaces: [],
        };
    }

    const cid = rawId.replace(/^v8_/, "");
    const snap = snapshotSync.loadSnapshotData(false);
    const canon = snap?.canonicalById?.get(cid) || null;
    const downloadsState = readDownloadsStateSafe();
    const dlRec = downloadsState[cid] || null;

    let vaultFam = null;
    try {
        const db = vaultStore.loadVaultDb();
        const families = Array.isArray(db?.families) ? db.families : [];
        vaultFam =
            families.find((f) => f && (f.id === rawId || f.id === `v8_${cid}` || f.canonicalId === cid)) ||
            (dlRec?.vaultFamilyId ? families.find((f) => f && f.id === dlRec.vaultFamilyId) : null) ||
            (canon?.family
                ? families.find(
                      (f) => f && String(f.family || "").trim().toLowerCase() === String(canon.family).trim().toLowerCase()
                  )
                : null) ||
            null;
    } catch {}

    if (!vaultFam && !dlRec && !canon) {
        return {
            ok: false,
            error: "Font not found in local vault or catalog.",
            familyId: rawId,
            isLocal: false,
            isVariable: false,
            axes: [],
            instances: [],
            features: [],
            requiredFeatures: [],
            optionalFeatures: [],
            coverage: [],
            naturalSummary: "",
            arabicQa: emptyQa,
            localFaces: [],
        };
    }

    const localFacesRaw = collectLocalFaces(vaultFam, dlRec);
    const isLocal = localFacesRaw.length > 0;
    const fallback = buildFallbackData(vaultFam, canon);

    let isVariable = fallback.isVariable;
    let axes = fallback.axes;
    let instances = fallback.instances;
    let features = fallback.features;
    let arabicQa = fallback.arabicQa;
    let coverage = fallback.coverage;

    if (isLocal) {
        const primary = pickPrimaryLocalFace(localFacesRaw);
        if (primary && primary.filePath && fs.existsSync(primary.filePath)) {
            try {
                const buf = fs.readFileSync(primary.filePath);
                const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
                const font = opentype.parse(ab);

                const parsedAxes = extractAxesFromFont(font);
                const parsedInstances = extractInstancesFromFont(font);
                const parsedFeatures = extractFeaturesFromFont(font);
                const parsedQa = inspectArabicQaFromFont(font);
                const parsedCoverage = computeCoverageFromFont(font);

                isVariable = Boolean(font.tables?.fvar || parsedAxes.length > 0 || primary.isVariable);
                axes = parsedAxes;
                instances = parsedInstances;
                features = parsedFeatures.length > 0 ? parsedFeatures : fallback.features;
                arabicQa = parsedQa;
                coverage = parsedCoverage;
            } catch {
                // Keep graceful fallback metadata if opentype.js fails on this binary
            }
        }
    }

    const { requiredFeatures, optionalFeatures } = splitFeatures(features);
    const decoratedFeatures = features.map((f) => ({
        ...f,
        required: REQUIRED_FEATURE_TAGS.has(f.tag),
        isCatchAll: f.tag === "aalt",
    }));
    const naturalSummary = buildNaturalSummary({
        isVariable,
        axes,
        features: decoratedFeatures,
        optionalFeatures,
        arabicQa,
        coverage,
    });

    const localFaces = localFacesRaw.map((fc) => ({
        style: fc.style,
        weight: fc.weight,
        isVariable: fc.isVariable,
        postscript: fc.postscript,
        fileUrl: fc.fileUrl,
    }));

    return {
        ok: true,
        familyId: rawId,
        family: vaultFam?.family || dlRec?.family || canon?.family || rawId,
        isLocal,
        isVariable,
        axes,
        instances,
        features: decoratedFeatures,
        requiredFeatures,
        optionalFeatures,
        coverage,
        naturalSummary,
        arabicQa,
        localFaces,
    };
}

module.exports = {
    inspectFontLab,
};
