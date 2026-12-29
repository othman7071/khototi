"use strict";

/**
 * Foundry-agnostic, winner-takes-most signal disambiguator for v9 ranking.
 *
 * Design guarantees:
 * - Never strips distinct sub-family words (flow, mono, serif, sans, condensed,
 *   expanded, rounded, soft, arabic, play, pixel, renner, whitehouse, tight,
 *   intertype, stories, tales, alt, now, display, text, micro, neue, etc.).
 * - Never gates matching on a famous/known foundry (foundry overlap is a bonus only).
 * - Hard-rejects Arabic-only signals hitting Latin-only fonts.
 * - Penalizes incompatible categories (-35) and Latin-only signals hitting Arabic-only fonts (-25).
 * - Assigns 1.0 to winner (>= 45), 0.75 to verified sub-family variants sharing foundry +
 *   compatible category + (>=2 styles or variable) within 20 pts of winner, and 0 to all others.
 */

const { isArabicCatalogFont, normalizeArabicFontName } = require("./arabic_policy");

const ARABIC_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;

const STRICT_ARABIC_SOURCES = new Set([
  "arabic_signals",
  "google_fonts_arabic",
  "arbfonts",
  "arabfonts_net",
  "alfont",
  "fontface_me",
  "fontsinuse_arabic",
  "github_arabic",
  "adobe_arabic",
]);

// Pure trailing edition / format / metadata tokens safe to strip for matching keys.
// Carefully ordered multi-word phrases first, then single tokens.
const TRAILING_EDITION_PHRASES = [
  "lt pro",
  "lt std",
  "std",
  "pro",
  "pt",
  "lt",
  "mt",
  "urw",
  "bq",
  "ef",
  "ff",
  "itc",
  "vf",
  "variable",
  "font",
  "fonts",
  "family",
  "typeface",
  "complete",
  "full",
  "webfont",
  "web",
  "free",
  "2.0",
  "2 0",
  "v2",
  "next",
];

// Leading pure foundry prefixes. Always registered at lower confidence (`prefix_stripped`)
// so verbatim names (e.g. `GT America`) always outrank stripped keys (`America`).
const LEADING_FOUNDRY_PREFIXES = [
  "linotype ",
  "monotype ",
  "urw ",
  "itc ",
  "ll ",
  "ff ",
  "pf ",
  "gt ",
];

const FOUNDRY_STOP_WORDS = new Set([
  "foundry",
  "type",
  "typeface",
  "typefaces",
  "font",
  "fonts",
  "studio",
  "studios",
  "design",
  "designs",
  "designer",
  "press",
  "co",
  "inc",
  "llc",
  "ltd",
  "gmbh",
  "corp",
  "corporation",
  "the",
  "and",
  "of",
  "by",
  "for",
  "unknown",
  "custom",
  "test",
  "digital",
  "creative",
  "graphics",
  "graphic",
  "project",
  "authors",
  "team",
  "group",
  "workshop",
  "works",
  "lab",
  "labs",
  "collective",
]);

const MATCH_RANK = {
  exact: 3,
  edition_stripped: 2,
  prefix_stripped: 1,
};

const MATCH_POINTS = {
  exact: 30,
  edition_stripped: 22,
  prefix_stripped: 18,
};

function cleanText(raw) {
  if (raw == null) return "";
  return String(raw)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // combining Latin accents (keep Arabic below)
    .replace(/['’`"“”]/g, "")
    .replace(/[-_/+.,:;!?&]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanTextPreserveArabic(raw) {
  if (raw == null) return "";
  const s = String(raw);
  if (ARABIC_SCRIPT_RE.test(s)) {
    return normalizeArabicFontName(s)
      .toLowerCase()
      .replace(/['’`"“”]/g, "")
      .replace(/[-_/+.,:;!?&]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return cleanText(s);
}

function stripParentheticals(raw) {
  if (raw == null) return "";
  return String(raw)
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTrailingEditions(normKey) {
  let current = normKey.trim();
  if (!current) return "";

  let changed = true;
  let guard = 0;
  while (changed && guard < 8) {
    changed = false;
    guard += 1;
    for (const phrase of TRAILING_EDITION_PHRASES) {
      const normalizedPhrase = phrase.replace(/\./g, " ").replace(/\s+/g, " ").trim();
      const suffix = ` ${normalizedPhrase}`;
      if (current.length > suffix.length && current.endsWith(suffix)) {
        current = current.slice(0, -suffix.length).trim();
        changed = true;
        break;
      }
    }
  }
  return current;
}

function stripLeadingFoundryPrefix(normKey) {
  let current = normKey.trim();
  if (!current) return null;
  for (const prefix of LEADING_FOUNDRY_PREFIXES) {
    if (current.length > prefix.length && current.startsWith(prefix)) {
      const stripped = current.slice(prefix.length).trim();
      if (stripped.length >= 2) {
        return stripped;
      }
    }
  }
  return null;
}

/**
 * Generates normalized match keys with their weakest transformation tier.
 * Keeps `exact`, `edition_stripped`, and `prefix_stripped` distinct.
 */
function extractMatchKeys(rawName, extraSlug = null, extraArabic = null) {
  const keys = new Map(); // key -> bestTier ('exact' | 'edition_stripped' | 'prefix_stripped')

  const put = (key, tier) => {
    const k = (key || "").trim();
    if (!k || k.length < 2) return;
    const prev = keys.get(k);
    if (!prev || MATCH_RANK[tier] > MATCH_RANK[prev]) {
      keys.set(k, tier);
    }
  };

  // Exact keys from raw name, slug, normalized Arabic name
  const exactRaw = cleanTextPreserveArabic(rawName);
  if (exactRaw) put(exactRaw, "exact");

  if (extraSlug) {
    const slugKey = cleanTextPreserveArabic(String(extraSlug).replace(/-/g, " "));
    if (slugKey) put(slugKey, "exact");
    const slugLiteral = String(extraSlug).toLowerCase().trim();
    if (slugLiteral) put(slugLiteral, "exact");
  }

  if (extraArabic) {
    const arKey = cleanTextPreserveArabic(extraArabic);
    if (arKey) put(arKey, "exact");
  }

  // Edition-stripped keys (parentheticals + pure trailing editions)
  if (rawName != null) {
    const noParensRaw = stripParentheticals(rawName);
    const noParensNorm = cleanTextPreserveArabic(noParensRaw);
    if (noParensNorm) {
      if (noParensNorm !== exactRaw) {
        put(noParensNorm, "edition_stripped");
      }
      const edStripped = stripTrailingEditions(noParensNorm);
      if (edStripped && edStripped !== exactRaw) {
        put(edStripped, "edition_stripped");
      }

      // Leading foundry prefix stripping (on both noParens and edition-stripped)
      const pref1 = stripLeadingFoundryPrefix(noParensNorm);
      if (pref1) {
        put(pref1, "prefix_stripped");
        const pref1Ed = stripTrailingEditions(pref1);
        if (pref1Ed) put(pref1Ed, "prefix_stripped");
      }
      if (edStripped) {
        const pref2 = stripLeadingFoundryPrefix(edStripped);
        if (pref2) put(pref2, "prefix_stripped");
      }
    }
  }

  return keys;
}

function combineMatchTier(signalTier, fontTier) {
  const rank = Math.min(MATCH_RANK[signalTier] || 1, MATCH_RANK[fontTier] || 1);
  if (rank === 3) return "exact";
  if (rank === 2) return "edition_stripped";
  return "prefix_stripped";
}

function tokenizeFoundry(raw) {
  if (!raw) return new Set();
  const list = Array.isArray(raw) ? raw : [raw];
  const tokens = new Set();
  for (const item of list) {
    const cleaned = cleanText(item);
    if (!cleaned) continue;
    for (const tok of cleaned.split(" ")) {
      if (tok.length >= 3 && !FOUNDRY_STOP_WORDS.has(tok)) {
        tokens.add(tok);
      }
    }
  }
  return tokens;
}

function hasFoundryOverlap(fontTokens, signalTokens) {
  if (!fontTokens || !signalTokens || fontTokens.size === 0 || signalTokens.size === 0) {
    return false;
  }
  for (const tok of fontTokens) {
    if (signalTokens.has(tok)) return true;
  }
  return false;
}

function canonicalizeCategory(cat) {
  const c = String(cat || "").toLowerCase().trim();
  if (!c) return null;
  if (/symbol|icon|dingbat|emoji/.test(c)) return "symbol";
  if (/blackletter|gothic|fraktur/.test(c)) return "blackletter";
  if (/handwrit|hand\b/.test(c)) return "handwritten";
  if (/script|calligraph|brush/.test(c)) return "script";
  if (/mono|fixed|code|typewriter/.test(c)) return "mono";
  if (/sans/.test(c)) return "sans";
  if (/slab/.test(c)) return "slab";
  if (/serif/.test(c)) return "serif";
  if (/display|poster|decorative|headline/.test(c)) return "display";
  return null;
}

function extractCategories(rawCats) {
  const out = new Set();
  if (!rawCats) return out;
  const arr = Array.isArray(rawCats) ? rawCats : [rawCats];
  for (const item of arr) {
    const canon = canonicalizeCategory(item);
    if (canon) out.add(canon);
  }
  return out;
}

const CALLIGRAPHIC_OR_SYMBOL = new Set(["script", "handwritten", "blackletter", "symbol"]);
const TEXT_STRUCTURAL = new Set(["sans", "serif", "slab", "mono"]);

/**
 * Evaluates category compatibility between font and signal.
 * Returns: +20 (compatible), -35 (incompatible), or 0 (missing / neutral Display overlap).
 */
function scoreCategoryCompatibility(fontCats, signalCats) {
  if (!fontCats || !signalCats || fontCats.size === 0 || signalCats.size === 0) {
    return 0;
  }
  // Direct overlap
  for (const c of signalCats) {
    if (fontCats.has(c)) return 20;
  }
  // Slab Serif <-> Serif compatibility
  if (
    (fontCats.has("slab") && signalCats.has("serif")) ||
    (fontCats.has("serif") && signalCats.has("slab"))
  ) {
    return 20;
  }

  // Hard incompatibility checks
  const fHasCallig = [...fontCats].some((c) => CALLIGRAPHIC_OR_SYMBOL.has(c));
  const sHasCallig = [...signalCats].some((c) => CALLIGRAPHIC_OR_SYMBOL.has(c));
  const fHasStruct = [...fontCats].some((c) => TEXT_STRUCTURAL.has(c));
  const sHasStruct = [...signalCats].some((c) => TEXT_STRUCTURAL.has(c));

  if ((fHasCallig && sHasStruct) || (sHasCallig && fHasStruct)) return -35;
  if (fontCats.has("symbol") && !signalCats.has("symbol")) return -35;
  if (signalCats.has("symbol") && !fontCats.has("symbol")) return -35;
  if (fontCats.has("mono") && !signalCats.has("mono") && (signalCats.has("sans") || signalCats.has("serif") || signalCats.has("slab"))) {
    return -35;
  }
  if (signalCats.has("mono") && !fontCats.has("mono") && (fontCats.has("sans") || fontCats.has("serif") || fontCats.has("slab"))) {
    return -35;
  }
  if (
    (fontCats.has("sans") && signalCats.has("serif") && !fontCats.has("serif")) ||
    (signalCats.has("sans") && fontCats.has("serif") && !signalCats.has("serif"))
  ) {
    return -35;
  }
  return 0;
}

function fontHasLatin(font) {
  const scripts = Array.isArray(font?.scripts) ? font.scripts : [];
  if (scripts.length === 0) return !isArabicCatalogFont(font);
  return scripts.some((s) => /latin/i.test(String(s)));
}

function countDistinctMirrors(font) {
  const mirrors = Array.isArray(font?.mirrors) ? font.mirrors : [];
  const sources = new Set();
  for (const m of mirrors) {
    if (m && m.source) sources.add(String(m.source).toLowerCase());
  }
  return sources.size;
}

function isStrictArabicSignal(signal) {
  if (!signal) return false;
  if (signal.sourceBucket && STRICT_ARABIC_SOURCES.has(signal.sourceBucket)) return true;
  if (signal.source && STRICT_ARABIC_SOURCES.has(signal.source)) return true;
  const sources = Array.isArray(signal.metrics?.sources) ? signal.metrics.sources : [];
  if (sources.length > 0 && sources.every((s) => STRICT_ARABIC_SOURCES.has(s))) return true;
  const lists = Array.isArray(signal.metrics?.lists) ? signal.metrics.lists : [];
  if (lists.length > 0 && lists.every((l) => STRICT_ARABIC_SOURCES.has(l))) return true;
  return false;
}

function buildSignalFoundryTokens(signal) {
  const parts = [];
  if (signal?.foundry) parts.push(signal.foundry);
  if (Array.isArray(signal?.metrics?.designers)) parts.push(...signal.metrics.designers);
  if (Array.isArray(signal?.metrics?.googleFonts?.designers)) {
    parts.push(...signal.metrics.googleFonts.designers);
  }
  if (signal?.metrics?.wikidataDesigner) parts.push(signal.metrics.wikidataDesigner);
  return tokenizeFoundry(parts);
}

/**
 * Computes Identity Confidence (0..100) for a (font, signal, matchType) pair.
 * Returns `null` when hard-rejected (e.g. Arabic-only signal hitting Latin-only font).
 */
function computeIdentityConfidence(font, signal, matchType = "exact") {
  if (!font || !signal) return null;

  const fontIsArabic = isArabicCatalogFont(font);
  const fontLatin = fontHasLatin(font);
  const signalArabic = signal.isArabic === true;
  const signalStrictArabic = isStrictArabicSignal(signal);

  // Hard reject: Arabic signal or strictly Arabic portal signal hitting Latin-only font
  if ((signalArabic || signalStrictArabic) && !fontIsArabic) {
    return null;
  }

  let score = MATCH_POINTS[matchType] || MATCH_POINTS.prefix_stripped;

  // Category/classification match
  const fontCats = extractCategories(font.categories);
  const signalCats = extractCategories(signal.category || signal.metrics?.category);
  score += scoreCategoryCompatibility(fontCats, signalCats);

  // Script compatibility
  if (signalArabic || signalStrictArabic) {
    if (fontIsArabic) score += 15;
  } else if (signal.isArabic === false) {
    if (fontIsArabic && !fontLatin) {
      // Latin-only signal hitting Arabic-only font -> strong penalty
      score -= 25;
    } else if (fontLatin) {
      score += 15;
    }
  } else {
    // Unknown signal script -> modest compatible bonus if font has Latin
    if (fontLatin) score += 10;
  }

  // Family completeness (0..20)
  const stylesCount = Math.max(1, Number(font.stylesCount) || 1);
  const completeness = Math.min(
    20,
    Math.min(14, Math.log2(stylesCount) * 3) +
      (font.isVariable ? 4 : 0) +
      (Array.isArray(font.features) && font.features.length >= 3 ? 2 : 0)
  );
  score += completeness;

  // Cross-mirror consensus (0..10)
  const mirrorBonus = Math.min(10, countDistinctMirrors(font) * 3.5);
  score += mirrorBonus;

  // Foundry/designer token overlap (+15 bonus ONLY — never a gate)
  const fontTokens = font._foundryTokens || tokenizeFoundry(font.foundry);
  const signalTokens = signal._foundryTokens || buildSignalFoundryTokens(signal);
  if (hasFoundryOverlap(fontTokens, signalTokens)) {
    score += 15;
  }

  return Math.max(0, Math.min(100, Math.round(score * 100) / 100));
}

/**
 * Builds a multi-key lookup index over canonicalFonts.
 */
function buildCatalogMatchIndex(canonicalFonts = []) {
  const buckets = new Map(); // key -> Array<{ font, tier }>
  const byId = new Map();

  const addEntry = (key, font, tier) => {
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    // Deduplicate per font in the same key bucket, keeping highest match tier
    for (let i = 0; i < arr.length; i++) {
      if (arr[i].font.canonicalId === font.canonicalId) {
        if (MATCH_RANK[tier] > MATCH_RANK[arr[i].tier]) {
          arr[i].tier = tier;
        }
        return;
      }
    }
    arr.push({ font, tier });
  };

  for (const f of canonicalFonts) {
    if (!f || !f.canonicalId) continue;
    byId.set(f.canonicalId, f);

    const fontTokens = tokenizeFoundry(f.foundry);
    const fontCats = extractCategories(f.categories);
    // Attach lightweight non-enumerable cached metadata? Use WeakMap instead to keep catalog clean.
    const keys = new Map();
    const mergeKey = (k, t) => {
      if (!k || k.length < 2) return;
      const prev = keys.get(k);
      if (!prev || MATCH_RANK[t] > MATCH_RANK[prev]) keys.set(k, t);
    };

    // Direct canonicalId & slug
    const idKey = String(f.canonicalId).toLowerCase().trim();
    mergeKey(idKey, "exact");
    mergeKey(cleanTextPreserveArabic(idKey.replace(/-/g, " ")), "exact");

    if (f.slug) {
      const slugKey = String(f.slug).toLowerCase().trim();
      mergeKey(slugKey, "exact");
      mergeKey(cleanTextPreserveArabic(slugKey.replace(/-/g, " ")), "exact");
    }

    // Normalized family name + edition-stripped + leading-prefix-stripped
    const famKeys = extractMatchKeys(f.family, f.slug, isArabicCatalogFont(f) ? f.family : null);
    for (const [k, t] of famKeys.entries()) {
      mergeKey(k, t);
    }

    for (const [k, t] of keys.entries()) {
      addEntry(k, f, t);
    }

    // Store precomputed lookups on side maps
    if (!buckets._fontMeta) buckets._fontMeta = new WeakMap();
    buckets._fontMeta.set(f, {
      foundryTokens: fontTokens,
      categories: fontCats,
      isArabic: isArabicCatalogFont(f),
      hasLatin: fontHasLatin(f),
      distinctMirrors: countDistinctMirrors(f),
    });
  }

  return {
    buckets,
    byId,
    fontMeta: buckets._fontMeta || new WeakMap(),
    size: canonicalFonts.length,
  };
}

function getSignalKeys(signal) {
  const arabicName = signal?.normalizedArabic || signal?.metrics?.arabicName || signal?.metrics?.fontfaceArabicName || null;
  const keys = extractMatchKeys(signal?.name, signal?.slug, arabicName);
  // If signal has an explicit separate arabicName in metrics, index it too
  if (signal?.metrics?.arabicName && signal.metrics.arabicName !== arabicName) {
    const arExtra = cleanTextPreserveArabic(signal.metrics.arabicName);
    if (arExtra && !keys.has(arExtra)) keys.set(arExtra, "exact");
  }
  return keys;
}

/**
 * Matches a single signal entry against the catalog index using winner-takes-most rules.
 *
 * Returns:
 * {
 *   assignments: Array<{ font, canonicalId, confidence, weight, matchType }>,
 *   arabicHardRejected: number,
 *   knockoffsBlocked: number,
 *   rejectedCandidates: Array<{ canonicalId, family, confidence, matchType, reason }>
 * }
 */
function matchSignalToFonts(signal, index, options = {}) {
  const minConfidence = options.minConfidence ?? 45;
  const secondaryMargin = options.secondaryMargin ?? 20;

  const signalKeys = getSignalKeys(signal);
  const candidateMap = new Map(); // canonicalId -> { font, matchType, rank }

  for (const [sKey, sTier] of signalKeys.entries()) {
    const hits = index.buckets.get(sKey);
    if (!hits) continue;
    for (const hit of hits) {
      const combined = combineMatchTier(sTier, hit.tier);
      const rank = MATCH_RANK[combined];
      const existing = candidateMap.get(hit.font.canonicalId);
      if (!existing || rank > existing.rank) {
        candidateMap.set(hit.font.canonicalId, {
          font: hit.font,
          matchType: combined,
          rank,
        });
      }
    }
  }

  if (candidateMap.size === 0) {
    return {
      assignments: [],
      arabicHardRejected: 0,
      knockoffsBlocked: 0,
      rejectedCandidates: [],
    };
  }

  // Score every candidate
  const signalTokens = buildSignalFoundryTokens(signal);
  const scoredSignal = {
    ...signal,
    _foundryTokens: signalTokens,
  };

  let arabicHardRejected = 0;
  const scored = [];
  const rejectedCandidates = [];

  for (const entry of candidateMap.values()) {
    const meta = index.fontMeta.get(entry.font);
    const fProxy = meta
      ? Object.assign({}, entry.font, { _foundryTokens: meta.foundryTokens })
      : entry.font;
    const confidence = computeIdentityConfidence(fProxy, scoredSignal, entry.matchType);
    if (confidence === null) {
      arabicHardRejected += 1;
      rejectedCandidates.push({
        canonicalId: entry.font.canonicalId,
        family: entry.font.family,
        confidence: null,
        matchType: entry.matchType,
        reason: "arabic_hard_reject",
      });
      continue;
    }
    scored.push({
      font: entry.font,
      canonicalId: entry.font.canonicalId,
      family: entry.font.family,
      confidence,
      matchType: entry.matchType,
      foundryTokens: meta ? meta.foundryTokens : tokenizeFoundry(entry.font.foundry),
      categories: meta ? meta.categories : extractCategories(entry.font.categories),
    });
  }

  if (scored.length === 0) {
    return {
      assignments: [],
      arabicHardRejected,
      knockoffsBlocked: 0,
      rejectedCandidates,
    };
  }

  // Sort by confidence desc, then match quality desc, then stylesCount desc, then distinct mirrors desc
  scored.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    const mr = MATCH_RANK[b.matchType] - MATCH_RANK[a.matchType];
    if (mr !== 0) return mr;
    const st = (Number(b.font.stylesCount) || 1) - (Number(a.font.stylesCount) || 1);
    if (st !== 0) return st;
    return countDistinctMirrors(b.font) - countDistinctMirrors(a.font);
  });

  // Prefer canonical exact multi-mirror families over single-mirror stripped-title copies
  // (e.g. `Instrument Sans` on 3 mirrors vs `Instrument Sans font FREE` on 1 mirror)
  // when the exact family is complete and within 10 confidence points.
  if (scored.length > 1 && scored[0].matchType !== "exact" && countDistinctMirrors(scored[0].font) <= 1) {
    const topConf = scored[0].confidence;
    for (let i = 1; i < scored.length; i++) {
      const cand = scored[i];
      if (cand.matchType !== "exact") continue;
      if (topConf - cand.confidence > 10) continue;
      const candMirrors = countDistinctMirrors(cand.font);
      const candComplete = (Number(cand.font.stylesCount) || 1) >= 4 || Boolean(cand.font.isVariable);
      if (candMirrors >= 2 && candComplete && cand.confidence >= minConfidence) {
        scored.splice(i, 1);
        scored.unshift(cand);
        break;
      }
    }
  }

  const winner = scored[0];
  if (winner.confidence < minConfidence) {
    return {
      assignments: [],
      arabicHardRejected,
      knockoffsBlocked: scored.length,
      rejectedCandidates: rejectedCandidates.concat(
        scored.map((c) => ({
          canonicalId: c.canonicalId,
          family: c.family,
          confidence: c.confidence,
          matchType: c.matchType,
          reason: "below_threshold",
        }))
      ),
    };
  }

  const assignments = [
    {
      font: winner.font,
      canonicalId: winner.canonicalId,
      confidence: winner.confidence,
      weight: 1.0,
      matchType: winner.matchType,
    },
  ];

  let knockoffsBlocked = 0;

  for (let i = 1; i < scored.length; i++) {
    const cand = scored[i];
    const withinMargin = winner.confidence - cand.confidence <= secondaryMargin;
    const sharesFoundry = hasFoundryOverlap(winner.foundryTokens, cand.foundryTokens);
    const catScore =
      winner.categories.size === 0 || cand.categories.size === 0
        ? 0
        : scoreCategoryCompatibility(winner.categories, cand.categories);
    const compatibleCategory = catScore >= 0;
    const isComplete = (Number(cand.font.stylesCount) || 1) >= 2 || Boolean(cand.font.isVariable);

    if (cand.confidence >= minConfidence && withinMargin && sharesFoundry && compatibleCategory && isComplete) {
      assignments.push({
        font: cand.font,
        canonicalId: cand.canonicalId,
        confidence: cand.confidence,
        weight: 0.75,
        matchType: cand.matchType,
      });
    } else {
      knockoffsBlocked += 1;
      const reasons = [];
      if (cand.confidence < minConfidence) reasons.push("below_threshold");
      if (!withinMargin) reasons.push("outside_margin");
      if (!sharesFoundry) reasons.push("foundry_mismatch");
      if (!compatibleCategory) reasons.push("category_mismatch");
      if (!isComplete) reasons.push("single_weight_knockoff");
      rejectedCandidates.push({
        canonicalId: cand.canonicalId,
        family: cand.family,
        confidence: cand.confidence,
        matchType: cand.matchType,
        reason: reasons.join("+") || "lost_to_winner",
      });
    }
  }

  return {
    assignments,
    arabicHardRejected,
    knockoffsBlocked,
    rejectedCandidates,
  };
}

/**
 * Disambiguates all R1 signal sources onto canonicalFonts.
 *
 * signalSources: { webUsage, designLists, culturalNoise, arabicSignals, httpArchive? }
 * Each source may be either the raw JSON object ({ entries: [...] }) or an array of entries.
 */
function disambiguateAllSignals(canonicalFonts = [], signalSources = {}, existingIndex = null) {
  const index = existingIndex || buildCatalogMatchIndex(canonicalFonts);

  const buckets = [
    ["webUsage", signalSources.webUsage, false],
    ["designLists", signalSources.designLists, false],
    ["culturalNoise", signalSources.culturalNoise, false],
    ["arabicSignals", signalSources.arabicSignals, true],
    ["httpArchive", signalSources.httpArchive, false],
    ["editorialSocial", signalSources.editorialSocial, false],
  ];

  // Map<canonicalId, { webUsage: [], designLists: [], culturalNoise: [], arabicSignals: [], httpArchive: [] }>
  const matchesByFontId = new Map();
  const stats = {
    totalSignals: 0,
    matchedSignals: 0,
    unmatchedSignals: 0,
    arabicHardRejected: 0,
    knockoffsBlocked: 0,
    bySource: {},
    collisionSamples: [],
  };

  for (const [bucketName, payload, forceArabicBucket] of buckets) {
    const entries = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.entries)
      ? payload.entries
      : [];
    if (entries.length === 0) {
      stats.bySource[bucketName] = { total: 0, matched: 0, unmatched: 0, arabicHardRejected: 0, knockoffsBlocked: 0 };
      continue;
    }

    const srcStats = { total: entries.length, matched: 0, unmatched: 0, arabicHardRejected: 0, knockoffsBlocked: 0 };
    stats.bySource[bucketName] = srcStats;

    for (const rawEntry of entries) {
      stats.totalSignals += 1;
      const entry = forceArabicBucket
        ? { ...rawEntry, sourceBucket: "arabic_signals", isArabic: true }
        : { ...rawEntry, sourceBucket: bucketName };

      const result = matchSignalToFonts(entry, index);
      stats.arabicHardRejected += result.arabicHardRejected;
      stats.knockoffsBlocked += result.knockoffsBlocked;
      srcStats.arabicHardRejected += result.arabicHardRejected;
      srcStats.knockoffsBlocked += result.knockoffsBlocked;

      if (result.assignments.length > 0) {
        stats.matchedSignals += 1;
        srcStats.matched += 1;

        for (const a of result.assignments) {
          let record = matchesByFontId.get(a.canonicalId);
          if (!record) {
            record = {
              webUsage: [],
              designLists: [],
              culturalNoise: [],
              arabicSignals: [],
              httpArchive: [],
              editorialSocial: [],
            };
            matchesByFontId.set(a.canonicalId, record);
          }
          record[bucketName].push({
            signal: rawEntry,
            weight: a.weight,
            confidence: a.confidence,
            matchType: a.matchType,
          });
        }
      } else {
        stats.unmatchedSignals += 1;
        srcStats.unmatched += 1;
      }

      if (
        stats.collisionSamples.length < 30 &&
        result.assignments.length > 0 &&
        (result.rejectedCandidates.length > 0 || result.assignments.length > 1)
      ) {
        stats.collisionSamples.push({
          source: bucketName,
          signalName: rawEntry.name,
          winner: {
            canonicalId: result.assignments[0].canonicalId,
            family: result.assignments[0].font.family,
            confidence: result.assignments[0].confidence,
            matchType: result.assignments[0].matchType,
          },
          secondary: result.assignments.slice(1).map((x) => ({
            canonicalId: x.canonicalId,
            family: x.font.family,
            confidence: x.confidence,
            weight: x.weight,
          })),
          blocked: result.rejectedCandidates.slice(0, 4),
        });
      }
    }
  }

  return {
    matchesByFontId,
    index,
    stats,
  };
}

module.exports = {
  buildCatalogMatchIndex,
  computeIdentityConfidence,
  matchSignalToFonts,
  disambiguateAllSignals,
  assignSignalsToFonts: disambiguateAllSignals,
  extractMatchKeys,
  tokenizeFoundry,
  hasFoundryOverlap,
  scoreCategoryCompatibility,
  isArabicCatalogFont,
  normalizeArabicFontName,
};
