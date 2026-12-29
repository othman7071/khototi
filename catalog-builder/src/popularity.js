"use strict";

const fs = require("fs");
const path = require("path");
const { slugifyFamilyKey } = require("./utils");
const { isArabicCatalogFont } = require("./ranking/arabic_policy");
const {
  buildCatalogMatchIndex,
  disambiguateAllSignals,
  extractMatchKeys,
  matchSignalToFonts,
  tokenizeFoundry,
  hasFoundryOverlap,
} = require("./ranking/disambiguate");

const DEFAULT_SIGNALS_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots", "ranking_signals");

const clamp = (v, min = 0, max = 100) => Math.max(min, Math.min(max, v));

function loadJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Loads cached R1 ranking signal files gracefully.
 */
function loadCachedRankingSignals(signalsDir = DEFAULT_SIGNALS_DIR) {
  const dir = signalsDir || DEFAULT_SIGNALS_DIR;
  return {
    webUsage: loadJsonIfExists(path.join(dir, "web_usage.json")),
    designLists: loadJsonIfExists(path.join(dir, "design_lists.json")),
    culturalNoise: loadJsonIfExists(path.join(dir, "cultural_noise.json")),
    arabicSignals: loadJsonIfExists(path.join(dir, "arabic_signals.json")),
    httpArchive: loadJsonIfExists(path.join(dir, "httparchive_fonts.json")),
    editorialSocial: loadJsonIfExists(path.join(dir, "editorial_social.json")),
  };
}

function isR1SignalBundle(signals) {
  if (!signals || typeof signals !== "object") return false;
  return Boolean(
    signals.webUsage ||
      signals.designLists ||
      signals.culturalNoise ||
      signals.arabicSignals ||
      signals.httpArchive ||
      signals.editorialSocial
  );
}

function countDistinctMirrors(font) {
  const mirrors = Array.isArray(font?.mirrors) ? font.mirrors : [];
  const seen = new Set();
  for (const m of mirrors) {
    if (m && m.source) seen.add(String(m.source).toLowerCase());
  }
  return seen.size;
}

/**
 * Craft Floor (0..15): objective technical quality independent of fame.
 */
function computeCraftFloor(f) {
  const stylesCount = Math.max(1, Number(f?.stylesCount) || 1);
  const stylePts = Math.min(7, Math.log2(stylesCount) * 1.4);
  const varPts = f?.isVariable ? 3 : 0;
  const featLen = Array.isArray(f?.features) ? f.features.length : 0;
  const featPts = featLen >= 3 ? 2 : featLen >= 1 ? 1 : 0;
  const woffPts = f?.previewWoff2 ? 1.5 : 0;
  const italicPts = f?.hasItalic ? 0.75 : 0;

  let extraPts = 0;
  if (isArabicCatalogFont(f)) {
    extraPts += f?.hasWorkingTashkeel ? 1.5 : f?.hasTashkeel ? 0.75 : 0;
    extraPts += f?.hasKashida ? 0.75 : 0;
  } else if (f?.weightMax && f?.weightMin && Number(f.weightMax) - Number(f.weightMin) >= 300) {
    extraPts += 0.75;
  }

  return clamp(stylePts + varPts + featPts + woffPts + italicPts + extraPts, 0, 15);
}

/**
 * Internal Cross-Mirror Consensus (0..15): counts DISTINCT mirror sources
 * (deduplicating duplicates like double dafontfile entries) + fontsInUseCount bonus.
 */
function computeInternalConsensus(f) {
  const distinct = countDistinctMirrors(f);
  let score = 0;
  if (distinct === 1) score = 3;
  else if (distinct === 2) score = 7;
  else if (distinct === 3) score = 11;
  else if (distinct >= 4) score = 15;

  if (Number(f?.fontsInUseCount) > 0) {
    score += 3;
  }
  return clamp(score, 0, 15);
}

function parseDateMs(raw) {
  if (!raw) return null;
  if (typeof raw === "number" && raw >= 1800 && raw <= 2100) {
    return Date.UTC(raw, 6, 1);
  }
  const s = String(raw).trim();
  if (/^\d{4}$/.test(s)) {
    return Date.UTC(Number(s), 6, 1);
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function ageMonths(dateMs, nowMs) {
  if (!dateMs || !nowMs) return Infinity;
  return Math.max(0, (nowMs - dateMs) / (1000 * 60 * 60 * 24 * 30.4375));
}

/**
 * Exact recency decay buckets:
 * 0-6m = 1.00x, 6-12m = 0.80x, 12-24m = 0.55x, 24-36m = 0.30x, >36m revival max = 0.45x
 */
function computeRecencyDecay(months, hasActiveRevival = false, widenedWindowMonths = 18) {
  if (!Number.isFinite(months)) {
    return hasActiveRevival ? 0.45 : 0.0;
  }
  if (months <= 6) return 1.0;
  if (months <= 12) return 0.8;
  if (months <= 24) return 0.55;
  if (months <= 36) {
    if (widenedWindowMonths >= 30 && months <= widenedWindowMonths) {
      return 0.65;
    }
    return 0.3;
  }
  if (widenedWindowMonths >= 48 && months <= widenedWindowMonths) {
    return 0.52;
  }
  return hasActiveRevival ? 0.45 : 0.1;
}

/**
 * Aggregates matched signals for a single font into the 3 authority pillars,
 * velocity/trending signals, releaseYear, live revival flag, and signal count.
 */
function aggregateFontSignals(matches) {
  const safe = matches || {
    webUsage: [],
    designLists: [],
    culturalNoise: [],
    arabicSignals: [],
    httpArchive: [],
    editorialSocial: [],
  };

  let signalCount = 0;
  let releaseYear = null;
  let fallbackReleaseYear = null;
  let latestAddedMs = null;
  let latestActivityMs = null;
  let hasActiveVelocity = false;

  const trackDate = (yr, dateStr, isActivity = false, isVerifiedRelease = true) => {
    const y = Number(yr);
    if (Number.isFinite(y) && y >= 1450 && y <= 2030) {
      const rounded = Math.round(y);
      if (isVerifiedRelease) {
        // Keep earliest verified original release year when comparing distinct sources
        // (avoids GitHub forks or npm repackages clobbering true release year)
        if (releaseYear === null || rounded < releaseYear) releaseYear = rounded;
      } else if (fallbackReleaseYear === null || rounded < fallbackReleaseYear) {
        fallbackReleaseYear = rounded;
      }
    }
    const ms = parseDateMs(dateStr);
    if (ms) {
      if (isActivity) {
        if (latestActivityMs === null || ms > latestActivityMs) latestActivityMs = ms;
      } else if (isVerifiedRelease) {
        if (latestAddedMs === null || ms > latestAddedMs) latestAddedMs = ms;
      }
    }
  };

  // --- Pillar 1: Web Usage (web_usage + optional httpArchive) ---
  let webPopBest = 0;
  let webPopCombinedInv = 1;
  let webTrendBest = 0;
  let hasGf = false;
  let maxNpm30d = 0;
  let gfTrendRank = Infinity;

  for (const m of [...(safe.webUsage || []), ...(safe.httpArchive || [])]) {
    const s = m.signal;
    const w = m.weight || 1;
    signalCount += 1;
    const srcs = Array.isArray(s.metrics?.sources) ? s.metrics.sources : [];
    const hasEntryGf = srcs.includes("google_fonts") || Boolean(s.metrics?.googleFonts);
    const hasRange90 = s.metrics?.npmGrowthSource === "range_90d";
    const npm30 = Number(s.metrics?.npmDownloads30d || s.metrics?.npmSearch?.monthlyDownloads || 0);
    const npmGrowth = Number(s.metrics?.npmGrowthRatio || 0);

    if (hasEntryGf) hasGf = true;
    if (npm30 > maxNpm30d) maxNpm30d = npm30;

    // Damp noisy weekly-spike trending signals from Fontsource-only packages without
    // Google Fonts presence or real 90-day npm history.
    let trendCredibility = 1.0;
    if (!hasEntryGf && !hasRange90) {
      if (npm30 >= 500000) trendCredibility = 0.72;
      else if (npm30 >= 100000) trendCredibility = 0.56;
      else if (npm30 >= 25000) trendCredibility = 0.34;
      else trendCredibility = 0.22;
    }

    const p = clamp(Number(s.popularitySignal) || 0, 0, 1) * w;
    const t = clamp(Number(s.trendingSignal) || 0, 0, 1) * w * trendCredibility;
    if (p > webPopBest) webPopBest = p;
    webPopCombinedInv *= 1 - p * 0.92;
    if (t > webTrendBest) webTrendBest = t;

    if (npmGrowth >= 1.15 && (npm30 >= 100000 || (hasEntryGf && npm30 >= 50000))) {
      hasActiveVelocity = true;
    }

    const gtr = Number(s.metrics?.googleFonts?.trendingRank);
    if (Number.isFinite(gtr) && gtr > 0 && gtr < gfTrendRank) gfTrendRank = gtr;
    if (gtr > 0 && gtr <= 500) hasActiveVelocity = true;

    // Only treat releaseYear/dateAdded as verified release date when backed by Google Fonts
    // (Fontsource lastModified timestamps reflect npm repackaging, not original release).
    if (hasEntryGf) {
      trackDate(s.releaseYear, s.metrics?.googleFonts?.dateAdded, false, true);
    } else {
      trackDate(s.releaseYear, null, false, false);
    }
    if (s.metrics?.fontsource?.lastModified) {
      trackDate(null, s.metrics.fontsource.lastModified, true, false);
    }
  }

  let webAgreementBonus = 0;
  if (hasGf && maxNpm30d >= 1000000) webAgreementBonus = 0.14;
  else if (hasGf && maxNpm30d >= 100000) webAgreementBonus = 0.09;
  else if (hasGf && maxNpm30d >= 10000) webAgreementBonus = 0.05;
  const webStrength = clamp(Math.max(webPopBest, 1 - webPopCombinedInv) + webAgreementBonus, 0, 1);
  const webAdoption = webStrength * 40;

  // --- Pillar 2: Design Lists (FontsInUse, Typewolf, Fontshare, Adobe) ---
  let designPopBest = 0;
  let designPopNoisyInv = 1;
  let designTrendBest = 0;
  const designListsSet = new Set();
  let hasFontshareTop = false;
  let hasFontshareHot = false;
  let hasFontshareNew = false;

  for (const m of [...(safe.designLists || []), ...(safe.editorialSocial || [])]) {
    const s = m.signal;
    const w = m.weight || 1;
    signalCount += 1;
    const p = clamp(Number(s.popularitySignal) || 0, 0, 1) * w;
    const t = clamp(Number(s.trendingSignal) || 0, 0, 1) * w;
    if (p > designPopBest) designPopBest = p;
    designPopNoisyInv *= 1 - p;
    if (t > designTrendBest) designTrendBest = t;

    const lists = Array.isArray(s.metrics?.lists) ? s.metrics.lists : [];
    for (const l of lists) {
      if (w >= 0.5) designListsSet.add(l);
      if (l === "fontshare_top") hasFontshareTop = true;
      if (l === "fontshare_hot") hasFontshareHot = true;
      if (
        l === "fontsinuse_recent" ||
        l === "fontsinuse_staff_picks" ||
        l === "typewolf_recent" ||
        l === "instagram_editorial" ||
        l === "typographica_editorial" ||
        l === "ilt_editorial" ||
        l === "google_fonts_recent" ||
        l === "editorial_poster_curated" ||
        l === "editorial_arabic_curated"
      ) {
        hasActiveVelocity = true;
      }
    }
    if (s.metrics?.fontshareIsTop) hasFontshareTop = true;
    if (s.metrics?.fontshareIsHot) {
      hasFontshareHot = true;
      hasActiveVelocity = true;
    }
    if (s.metrics?.fontshareIsNew) {
      hasFontshareNew = true;
      hasActiveVelocity = true;
    }

    trackDate(s.releaseYear, s.metrics?.fiuLatestUseDate || s.metrics?.latestMentionDate, true);
    const twPeak = Number(s.metrics?.typewolfPeakYear);
    if (Number.isFinite(twPeak) && twPeak >= 2023) hasActiveVelocity = true;
  }

  const listCount = designListsSet.size;
  let listBonus = 0;
  if (listCount >= 5) listBonus = 0.2;
  else if (listCount >= 4) listBonus = 0.16;
  else if (listCount >= 3) listBonus = 0.12;
  else if (listCount >= 2) listBonus = 0.06;
  if (hasFontshareTop && (hasFontshareHot || hasFontshareNew)) {
    listBonus = Math.max(listBonus, 0.28);
  }
  const designCombinedRaw = Math.max(designPopBest, 1 - designPopNoisyInv);
  const designStrength = clamp(designCombinedRaw + listBonus, 0, 1);
  const designRecognition = designStrength * 48;

  // --- Pillar 3: Cultural Noise (Wikidata, Wikimedia, GitHub, HN) ---
  let culturalPopBest = 0;
  let culturalPopNoisyInv = 1;
  let culturalTrendBest = 0;
  const culturalSources = new Set();

  for (const m of safe.culturalNoise || []) {
    const s = m.signal;
    const w = m.weight || 1;
    signalCount += 1;
    const p = clamp(Number(s.popularitySignal) || 0, 0, 1) * w;
    const t = clamp(Number(s.trendingSignal) || 0, 0, 1) * w;
    if (p > culturalPopBest) culturalPopBest = p;
    culturalPopNoisyInv *= 1 - p * 0.85;
    if (t > culturalTrendBest) culturalTrendBest = t;

    const srcs = Array.isArray(s.metrics?.sources) ? s.metrics.sources : [];
    for (const src of srcs) {
      culturalSources.add(src);
      if (src === "hn") hasActiveVelocity = true;
    }
    if (s.metrics?.githubPushedAt) {
      trackDate(null, s.metrics.githubPushedAt, true);
      hasActiveVelocity = true;
    }
    if (s.metrics?.hnDate) {
      trackDate(null, s.metrics.hnDate, true);
    }
    if (Number(s.metrics?.wikiMomentum) >= 1.2) hasActiveVelocity = true;
    trackDate(s.releaseYear, null, false);
  }

  const culturalBonus = culturalSources.size >= 2 ? 0.08 : 0;
  const culturalStrength = clamp(
    Math.max(culturalPopBest, 1 - culturalPopNoisyInv) + culturalBonus,
    0,
    1
  );
  const culturalAuthority = culturalStrength * 38;

  // --- Arabic-specific signal bundle ---
  let arabicPopBest = 0;
  let arabicPopNoisyInv = 1;
  let arabicTrendBest = 0;
  const arabicSources = new Set();
  for (const m of safe.arabicSignals || []) {
    const s = m.signal;
    const w = m.weight || 1;
    signalCount += 1;
    const p = clamp(Number(s.popularitySignal) || 0, 0, 1) * w;
    const t = clamp(Number(s.trendingSignal) || 0, 0, 1) * w;
    if (p > arabicPopBest) arabicPopBest = p;
    arabicPopNoisyInv *= 1 - p * 0.9;
    if (t > arabicTrendBest) arabicTrendBest = t;

    const srcs = Array.isArray(s.metrics?.sources) ? s.metrics.sources : [];
    for (const src of srcs) arabicSources.add(src);
    if (s.metrics?.githubPushedAt) {
      trackDate(null, s.metrics.githubPushedAt, true);
      hasActiveVelocity = true;
    }
    trackDate(s.releaseYear, s.metrics?.dateAdded, false);
    if (s.metrics?.lastModified) trackDate(null, s.metrics.lastModified, true);
  }
  const arSourceBonus =
    arabicSources.size >= 3 ? 0.14 : arabicSources.size >= 2 ? 0.08 : 0;
  const arabicSignalStrength = clamp(
    Math.max(arabicPopBest, 1 - arabicPopNoisyInv) + arSourceBonus,
    0,
    1
  );

  // Diminishing-returns External Authority (0..70)
  // Both multi-pillar icons AND single-pillar icons with strong authority land cleanly in 75-98.
  const uWeb = clamp(webAdoption / 40, 0, 1);
  const uDes = clamp(designRecognition / 48, 0, 1);
  const uCul = clamp(culturalAuthority / 38, 0, 1);
  const combinedNoisyOr =
    1 - (1 - uWeb * 0.93) * (1 - uDes * 0.96) * (1 - uCul * 0.85);
  const externalAuthority = 70 * combinedNoisyOr;

  // Velocity combined (0..1) via noisy-OR of pillar trending signals
  const velocityGlobal =
    1 - (1 - webTrendBest * 0.95) * (1 - designTrendBest * 0.95) * (1 - culturalTrendBest * 0.8);
  const velocityArabic =
    1 -
    (1 - arabicTrendBest * 0.95) *
      (1 - webTrendBest * 0.9) *
      (1 - designTrendBest * 0.85) *
      (1 - culturalTrendBest * 0.75);

  return {
    signalCount,
    releaseYear: releaseYear ?? fallbackReleaseYear,
    latestAddedMs,
    latestActivityMs,
    hasActiveVelocity,
    webStrength,
    webAdoption,
    designStrength,
    designRecognition,
    culturalStrength,
    culturalAuthority,
    externalAuthority,
    arabicSignalStrength,
    arabicSourceCount: arabicSources.size,
    velocityGlobal,
    velocityArabic,
    designListCount: listCount,
    hasFontshareHot,
    hasFontshareNew,
  };
}

function computeTrendingValue({
  velocity,
  releaseDateMs,
  firstSeenMs,
  nowMs,
  hasActiveVelocity,
  widenedWindowMonths = 18,
  stylesCount = 1,
  signalCount = 0,
  isBrokenOrSymbol = false,
}) {
  if (isBrokenOrSymbol) return 0;

  // Best release/ingestion timestamp for recency decay
  const refMs = releaseDateMs || firstSeenMs || null;
  const monthsSinceRelease = ageMonths(refMs, nowMs);
  const decay = computeRecencyDecay(monthsSinceRelease, hasActiveVelocity, widenedWindowMonths);

  // Freshness boost for newly ingested fonts (0-6m = up to 18 pts, decayed cleanly)
  let recencyBoost = 0;
  if (firstSeenMs && ageMonths(firstSeenMs, nowMs) <= 18) {
    recencyBoost = Math.max(recencyBoost, 18 * computeRecencyDecay(ageMonths(firstSeenMs, nowMs), false, widenedWindowMonths));
  }
  if (releaseDateMs && Number.isFinite(monthsSinceRelease)) {
    recencyBoost = Math.max(recencyBoost, 18 * decay);
  }

  // Live velocity momentum contributes directly, modulated modestly by decay so recent hits
  // lead over older revivals while actively used classics (FontsInUse RSS / Typewolf / Fontshare hot)
  // remain genuinely trending.
  const momentumFactor = hasActiveVelocity ? Math.max(0.75, 0.55 + 0.45 * decay) : 0.45 + 0.55 * decay;
  const liveVelocityPts = velocity * 86 * momentumFactor;

  let trending = Math.round(clamp(liveVelocityPts + recencyBoost, 0, 100));

  // Quality guard: 1-weight unverified font capped <= 35
  if (stylesCount <= 1 && signalCount === 0) {
    trending = Math.min(trending, 35);
  }
  return trending;
}

function buildBadges({
  isArabic,
  score,
  trendingScore,
  featuredScore,
  arabicScore,
  arabicTrendingScore,
  releaseDateMs,
  firstSeenMs,
  nowMs,
  isVariable,
  rankArabic,
}) {
  const badges = [];
  const effectivePop = isArabic ? arabicScore : score;
  const effectiveTrend = isArabic ? arabicTrendingScore : trendingScore;

  if (effectivePop >= 75) badges.push("Popular");
  if (effectiveTrend >= 55 || (!isArabic && featuredScore >= 72)) badges.push("Trending");

  const refNewMs = firstSeenMs || releaseDateMs;
  if (refNewMs && ageMonths(refNewMs, nowMs) <= 12) {
    badges.push("New");
  }
  if (isVariable && (effectivePop > 0 || score > 0)) {
    badges.push("Variable");
  }
  if (isArabic && rankArabic !== null && rankArabic <= 25) {
    badges.push("Top Arabic");
  }
  return badges;
}

const ARABIC_SUFFIX_RE = /\s+(?:arabic|arab|ar)$/i;

function extractBilingualBaseKey(family) {
  if (!family) return null;
  const keys = extractMatchKeys(family);
  for (const [k] of keys.entries()) {
    if (ARABIC_SUFFIX_RE.test(k)) {
      const base = k.replace(ARABIC_SUFFIX_RE, "").trim();
      if (base.length >= 3) return base;
    }
  }
  return null;
}

function buildLatinIconLookup(canonicalFonts) {
  const byBaseKey = new Map();
  for (const f of canonicalFonts) {
    if (isArabicCatalogFont(f)) continue;
    const sc = Number(f.popularity?.score || 0);
    if (sc < 70) continue;
    const fTokens = tokenizeFoundry(f.foundry);
    if (fTokens.size === 0) continue;
    const keys = extractMatchKeys(f.family, f.slug);
    for (const [k] of keys.entries()) {
      let arr = byBaseKey.get(k);
      if (!arr) {
        arr = [];
        byBaseKey.set(k, arr);
      }
      arr.push({ canonicalId: f.canonicalId, family: f.family, score: sc, foundryTokens: fTokens });
    }
  }
  return byBaseKey;
}

function findBilingualCounterpartScore(arabicFont, latinIconByKey) {
  if (!latinIconByKey) return 0;
  const baseKey = extractBilingualBaseKey(arabicFont?.family);
  if (!baseKey) return 0;
  const candidates = latinIconByKey.get(baseKey);
  if (!candidates || candidates.length === 0) return 0;
  const arTokens = tokenizeFoundry(arabicFont.foundry);
  if (arTokens.size === 0) return 0;

  let bestScore = 0;
  for (const cand of candidates) {
    if (hasFoundryOverlap(arTokens, cand.foundryTokens)) {
      if (cand.score > bestScore) bestScore = cand.score;
    }
  }
  return bestScore;
}

function computeRawArabicAuthority(agg, counterpartLatinScore = 0) {
  const arSig = agg.arabicSignalStrength;
  const webSig = agg.webStrength;
  const desSig = agg.designStrength;
  const culSig = agg.culturalStrength;
  // Modest verified bilingual counterpart bonus (capped so native Arabic icons stay ahead)
  const counterpartSig = counterpartLatinScore >= 70 ? Math.min(0.45, (counterpartLatinScore / 100) * 0.45) : 0;

  const combined =
    1 -
    (1 - arSig * 0.94) *
      (1 - webSig * 0.88) *
      (1 - desSig * 0.78) *
      (1 - culSig * 0.65) *
      (1 - counterpartSig * 0.85);
  return 70 * combined;
}

function buildLegacyPopularity(canonicalFonts, signals) {
  const googleSignals = signals.googleSignals instanceof Map ? signals.googleSignals : new Map();
  const fontshareSignals = signals.fontshareSignals instanceof Map ? signals.fontshareSignals : new Map();
  const FILE_ONLY = new Set([
    "fontshub", "fondfont", "vault_archive", "dafontfile", "psdly", "vk_topic",
    "softarchive", "gfxhub", "gfxtra", "photoshablon", "freepsdvn", "photoshopvip", "desirefx",
  ]);

  for (const f of canonicalFonts) {
    const gf = googleSignals.get(f.slug) || googleSignals.get(f.canonicalId);
    const fsSig = fontshareSignals.get(f.slug) || fontshareSignals.get(f.canonicalId);
    const isAr = isArabicCatalogFont(f);

    let webUsageScore = 0;
    let trendingBoost = 0;
    if (gf) {
      const popNorm = Math.max(0, 1 - (gf.popularityRank - 1) / Math.max(1, gf.totalFamilies));
      const trendNorm = Math.max(0, 1 - (gf.trendingRank - 1) / Math.max(1, gf.totalFamilies));
      webUsageScore = Math.max(webUsageScore, popNorm * 55);
      trendingBoost = Math.max(trendingBoost, trendNorm * 50);
    }
    if (fsSig) {
      const fsScore =
        (fsSig.isTop ? 38 : 0) +
        (fsSig.isHot ? 14 : 0) +
        Math.min(18, Math.log10(Math.max(10, fsSig.views || 10)) * 3.5);
      webUsageScore = Math.max(webUsageScore, Math.min(55, fsScore));
      if (fsSig.isHot || fsSig.isNew) {
        trendingBoost = Math.max(trendingBoost, fsSig.isHot ? 44 : 30);
      }
    }

    const eligibleMirrors = (f.mirrors || []).filter((m) => !FILE_ONLY.has(m.source));
    const mirrorScore = eligibleMirrors.length > 0 ? Math.min(20, (eligibleMirrors.length - 1) * 6 + 8) : 0;
    const completenessScore =
      eligibleMirrors.length > 0 || gf || fsSig
        ? Math.min(10, Math.log2(Math.max(1, f.stylesCount || 1)) * 2.5) +
          (f.isVariable ? 5 : 0) +
          (f.previewWoff2 ? 3 : 0)
        : 0;
    const metaScore = (gf || fsSig || eligibleMirrors.length > 0) && f.foundry ? 7 : 0;

    const rawScore = Math.round(clamp(webUsageScore + mirrorScore + completenessScore + metaScore, 0, 100));
    const rawTrend = Math.round(clamp(trendingBoost, 0, 100));
    const craft = computeCraftFloor(f);
    const featured = Math.round(clamp(0.55 * rawTrend + 0.35 * rawScore + 0.1 * ((craft / 15) * 100), 0, 100));

    const badges = [];
    if (rawScore >= 75) badges.push("Popular");
    if (rawTrend >= 32) badges.push("Trending");
    if (f.isVariable && rawScore > 0) badges.push("Variable");

    f.popularity = {
      score: rawScore,
      trendingScore: rawTrend,
      featuredScore: featured,
      arabicScore: isAr ? rawScore : 0,
      arabicTrendingScore: isAr ? rawTrend : 0,
      arabicFeaturedScore: isAr ? featured : 0,
      releaseYear: f.popularity?.releaseYear || null,
      firstSeenAt: f.popularity?.firstSeenAt || f.firstSeenAt || null,
      rankOverall: isAr ? null : 0,
      rankArabic: isAr ? 0 : null,
      badges,
      signalCount: (gf ? 1 : 0) + (fsSig ? 1 : 0),
    };
  }

  const nonArabic = canonicalFonts
    .filter((f) => !isArabicCatalogFont(f))
    .sort((a, b) => b.popularity.score - a.popularity.score || (b.mirrors?.length || 0) - (a.mirrors?.length || 0));
  nonArabic.forEach((f, idx) => {
    f.popularity.rankOverall = idx + 1;
  });

  const arabicOnly = canonicalFonts
    .filter((f) => isArabicCatalogFont(f))
    .sort((a, b) => b.popularity.arabicScore - a.popularity.arabicScore || (b.mirrors?.length || 0) - (a.mirrors?.length || 0));
  arabicOnly.forEach((f, idx) => {
    f.popularity.rankArabic = idx + 1;
    if (idx < 25 && !f.popularity.badges.includes("Top Arabic")) {
      f.popularity.badges.push("Top Arabic");
    }
  });

  return {
    sortedOverall: nonArabic,
    arabicOnly,
    rankingMeta: { mode: "legacy", adaptiveWindowMonths: 18 },
  };
}

/**
 * Computes v9 composite popularity scores across canonicalFonts using R1 signal bundle.
 * Auto-falls back to legacy { googleSignals, fontshareSignals } if passed.
 */
function computeCompositePopularity(canonicalFonts = [], signals = {}, options = {}) {
  const effectiveSignals = signals && isR1SignalBundle(signals) ? signals : signals;
  if (!isR1SignalBundle(effectiveSignals)) {
    if (
      (effectiveSignals?.googleSignals instanceof Map && effectiveSignals.googleSignals.size > 0) ||
      (effectiveSignals?.fontshareSignals instanceof Map && effectiveSignals.fontshareSignals.size > 0)
    ) {
      return buildLegacyPopularity(canonicalFonts, effectiveSignals);
    }
  }

  const nowMs = parseDateMs(options.nowIso) || Date.now();
  const { matchesByFontId, index, stats } = disambiguateAllSignals(
    canonicalFonts,
    effectiveSignals || {},
    options.catalogIndex || null
  );

  // Precompute per-font intermediates
  const metaByFont = new Map();
  let zeroScoreBeforeCount = 0;

  for (const f of canonicalFonts) {
    if ((f.popularity?.score || 0) === 0) zeroScoreBeforeCount += 1;

    const isAr = isArabicCatalogFont(f);
    const matches = matchesByFontId.get(f.canonicalId) || null;
    const agg = aggregateFontSignals(matches);
    const craftFloor = computeCraftFloor(f);
    const internalConsensus = computeInternalConsensus(f);
    const firstSeenAt = f.popularity?.firstSeenAt || f.firstSeenAt || null;
    const firstSeenMs = parseDateMs(firstSeenAt);
    const releaseDateMs =
      agg.latestAddedMs || (agg.releaseYear ? Date.UTC(agg.releaseYear, 6, 1) : null);

    let score = Math.round(clamp(agg.externalAuthority + internalConsensus + craftFloor, 0, 100));
    if (f.isBrokenOrSymbol) {
      score = Math.min(score, 15);
    }

    metaByFont.set(f.canonicalId, {
      isAr,
      agg,
      craftFloor,
      internalConsensus,
      firstSeenAt,
      firstSeenMs,
      releaseDateMs,
      score,
    });
  }

  // Assign provisional score so buildLatinIconLookup sees live scores
  for (const f of canonicalFonts) {
    const m = metaByFont.get(f.canonicalId);
    f.popularity = { ...(f.popularity || {}), score: m.score };
  }

  // Adaptive Recency Window safety net for non-Arabic Trending
  const countPassingTrending = (windowMonths) => {
    let pass = 0;
    for (const f of canonicalFonts) {
      const m = metaByFont.get(f.canonicalId);
      if (m.isAr || f.isBrokenOrSymbol) continue;
      const tr = computeTrendingValue({
        velocity: m.agg.velocityGlobal,
        releaseDateMs: m.releaseDateMs,
        firstSeenMs: m.firstSeenMs,
        nowMs,
        hasActiveVelocity: m.agg.hasActiveVelocity,
        widenedWindowMonths: windowMonths,
        stylesCount: Math.max(1, Number(f.stylesCount) || 1),
        signalCount: m.agg.signalCount,
        isBrokenOrSymbol: Boolean(f.isBrokenOrSymbol),
      });
      const meetsQuality = (Number(f.stylesCount) || 1) >= 2 || Boolean(f.isVariable) || m.agg.signalCount >= 2;
      if (tr >= 55 && meetsQuality) pass += 1;
    }
    return pass;
  };

  let adaptiveWindowMonths = 18;
  let passingCount = countPassingTrending(18);
  if (passingCount < 80) {
    adaptiveWindowMonths = 30;
    passingCount = countPassingTrending(30);
  }
  if (passingCount < 80) {
    adaptiveWindowMonths = 48;
    passingCount = countPassingTrending(48);
  }

  // Build verified bilingual Latin icon lookup for Arabic counterpart boost
  const latinIconByKey = buildLatinIconLookup(canonicalFonts);

  // Compute raw Arabic scores for pool-relative normalization
  const arabicRawScores = [];
  const arabicRawMap = new Map();
  for (const f of canonicalFonts) {
    const m = metaByFont.get(f.canonicalId);
    if (!m.isAr) continue;
    const counterpartScore = findBilingualCounterpartScore(f, latinIconByKey);
    const arAuth = computeRawArabicAuthority(m.agg, counterpartScore);
    const rawArScore = f.isBrokenOrSymbol
      ? Math.min(15, arAuth + m.internalConsensus + m.craftFloor)
      : clamp(arAuth + m.internalConsensus + m.craftFloor, 0, 100);
    arabicRawMap.set(f.canonicalId, { rawArScore, arAuth, counterpartScore });
    arabicRawScores.push(rawArScore);
  }
  const maxRawAr = arabicRawScores.length > 0 ? Math.max(...arabicRawScores) : 100;

  // Finalize f.popularity for every font
  let zeroScoreAfterCount = 0;
  for (const f of canonicalFonts) {
    const m = metaByFont.get(f.canonicalId);
    const stylesCount = Math.max(1, Number(f.stylesCount) || 1);
    const isBroken = Boolean(f.isBrokenOrSymbol);

    const trendingScore = computeTrendingValue({
      velocity: m.agg.velocityGlobal,
      releaseDateMs: m.releaseDateMs,
      firstSeenMs: m.firstSeenMs,
      nowMs,
      hasActiveVelocity: m.agg.hasActiveVelocity,
      widenedWindowMonths: adaptiveWindowMonths,
      stylesCount,
      signalCount: m.agg.signalCount,
      isBrokenOrSymbol: isBroken,
    });

    let featuredScore = Math.round(
      clamp(0.55 * trendingScore + 0.35 * m.score + 0.1 * ((m.craftFloor / 15) * 100), 0, 100)
    );
    if (stylesCount === 1 && m.agg.signalCount === 0) {
      featuredScore = Math.min(featuredScore, 40);
    }
    if (isBroken) {
      featuredScore = Math.min(featuredScore, 15);
    }

    let arabicScore = 0;
    let arabicTrendingScore = 0;
    let arabicFeaturedScore = 0;

    if (m.isAr) {
      const arInfo = arabicRawMap.get(f.canonicalId);
      // Scale smoothly within the Arabic pool anchored on maxRawAr so top Arabic icons land in ~78-98
      // while low/0-signal fonts are NOT inflated.
      if (maxRawAr > 0 && arInfo.rawArScore > 0) {
        const scale = maxRawAr >= 95 ? 1.0 : Math.min(1.18, 96 / maxRawAr);
        // Only apply pool boost proportionally to signal strength + craft so 0-signal stays modest
        const scaled = arInfo.rawArScore * (m.agg.signalCount > 0 || arInfo.counterpartScore >= 70 ? scale : 1.0);
        arabicScore = Math.round(clamp(scaled, 0, 100));
      }
      if (isBroken) arabicScore = Math.min(arabicScore, 15);

      arabicTrendingScore = computeTrendingValue({
        velocity: m.agg.velocityArabic,
        releaseDateMs: m.releaseDateMs,
        firstSeenMs: m.firstSeenMs,
        nowMs,
        hasActiveVelocity: m.agg.hasActiveVelocity,
        widenedWindowMonths: adaptiveWindowMonths,
        stylesCount,
        signalCount: m.agg.signalCount + (arInfo.counterpartScore >= 70 ? 1 : 0),
        isBrokenOrSymbol: isBroken,
      });

      arabicFeaturedScore = Math.round(
        clamp(
          0.55 * arabicTrendingScore + 0.35 * arabicScore + 0.1 * ((m.craftFloor / 15) * 100),
          0,
          100
        )
      );
      if (stylesCount === 1 && m.agg.signalCount === 0 && arInfo.counterpartScore < 70) {
        arabicFeaturedScore = Math.min(arabicFeaturedScore, 40);
      }
      if (isBroken) arabicFeaturedScore = Math.min(arabicFeaturedScore, 15);
    }

    if (m.score === 0) zeroScoreAfterCount += 1;

    f.popularity = {
      score: m.score,
      trendingScore,
      featuredScore,
      arabicScore,
      arabicTrendingScore,
      arabicFeaturedScore,
      releaseYear: m.agg.releaseYear || null,
      firstSeenAt: m.firstSeenAt,
      rankOverall: null,
      rankArabic: null,
      badges: [],
      signalCount: m.agg.signalCount,
    };
  }

  // Assign Overall Ranks strictly to non-Arabic fonts
  const sortedOverall = canonicalFonts
    .filter((f) => !isArabicCatalogFont(f))
    .sort((a, b) => {
      if (b.popularity.score !== a.popularity.score) return b.popularity.score - a.popularity.score;
      if (b.popularity.featuredScore !== a.popularity.featuredScore) {
        return b.popularity.featuredScore - a.popularity.featuredScore;
      }
      return countDistinctMirrors(b) - countDistinctMirrors(a);
    });
  sortedOverall.forEach((f, idx) => {
    f.popularity.rankOverall = idx + 1;
  });

  // Assign Arabic Ranks strictly to Arabic fonts
  const arabicOnly = canonicalFonts
    .filter((f) => isArabicCatalogFont(f))
    .sort((a, b) => {
      if (b.popularity.arabicScore !== a.popularity.arabicScore) {
        return b.popularity.arabicScore - a.popularity.arabicScore;
      }
      if (b.popularity.arabicFeaturedScore !== a.popularity.arabicFeaturedScore) {
        return b.popularity.arabicFeaturedScore - a.popularity.arabicFeaturedScore;
      }
      return countDistinctMirrors(b) - countDistinctMirrors(a);
    });
  arabicOnly.forEach((f, idx) => {
    f.popularity.rankArabic = idx + 1;
  });

  // Populate badges after ranks are finalized
  for (const f of canonicalFonts) {
    const m = metaByFont.get(f.canonicalId);
    f.popularity.badges = buildBadges({
      isArabic: m.isAr,
      score: f.popularity.score,
      trendingScore: f.popularity.trendingScore,
      featuredScore: f.popularity.featuredScore,
      arabicScore: f.popularity.arabicScore,
      arabicTrendingScore: f.popularity.arabicTrendingScore,
      releaseDateMs: m.releaseDateMs,
      firstSeenMs: m.firstSeenMs,
      nowMs,
      isVariable: Boolean(f.isVariable),
      rankArabic: f.popularity.rankArabic,
    });
  }

  const rankingMeta = {
    mode: "v9",
    generatedAt: new Date(nowMs).toISOString(),
    adaptiveWindowMonths,
    trendingQualifiedCount: passingCount,
    totalFonts: canonicalFonts.length,
    nonArabicCount: sortedOverall.length,
    arabicCount: arabicOnly.length,
    zeroScoreBeforeCount,
    zeroScoreAfterCount,
    zeroScoreAfterPct:
      canonicalFonts.length > 0
        ? Math.round((zeroScoreAfterCount / canonicalFonts.length) * 10000) / 100
        : 0,
    disambiguation: {
      totalSignals: stats.totalSignals,
      matchedSignals: stats.matchedSignals,
      unmatchedSignals: stats.unmatchedSignals,
      arabicHardRejected: stats.arabicHardRejected,
      knockoffsBlocked: stats.knockoffsBlocked,
      bySource: stats.bySource,
      collisionSamples: stats.collisionSamples,
    },
  };

  return { sortedOverall, arabicOnly, index, rankingMeta };
}

/**
 * Scores a single newly ingested font incrementally against cached R1 signals
 * without rescoring or mutating existing catalog fonts.
 */
function scoreSingleFontIncremental({
  font,
  cachedSignals = {},
  catalogIndex = null,
  nowIso = null,
  existingIconByKey = null,
  adaptiveWindowMonths = 18,
}) {
  if (!font) return null;
  const nowMs = parseDateMs(nowIso) || Date.now();
  const isAr = isArabicCatalogFont(font);
  const stylesCount = Math.max(1, Number(font.stylesCount) || 1);
  const isBroken = Boolean(font.isBrokenOrSymbol);

  const singleIndex = buildCatalogMatchIndex([font]);
  const buckets = [
    ["webUsage", cachedSignals?.webUsage, false],
    ["designLists", cachedSignals?.designLists, false],
    ["culturalNoise", cachedSignals?.culturalNoise, false],
    ["arabicSignals", cachedSignals?.arabicSignals, true],
    ["httpArchive", cachedSignals?.httpArchive, false],
    ["editorialSocial", cachedSignals?.editorialSocial, false],
  ];

  const matches = {
    webUsage: [],
    designLists: [],
    culturalNoise: [],
    arabicSignals: [],
    httpArchive: [],
    editorialSocial: [],
  };

  for (const [bucketName, payload, forceArabic] of buckets) {
    const entries = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.entries)
      ? payload.entries
      : [];
    for (const rawEntry of entries) {
      const entry = forceArabic
        ? { ...rawEntry, sourceBucket: "arabic_signals", isArabic: true }
        : { ...rawEntry, sourceBucket: bucketName };
      const res = matchSignalToFonts(entry, singleIndex);
      if (res.assignments.length > 0) {
        const a = res.assignments[0];
        matches[bucketName].push({
          signal: rawEntry,
          weight: a.weight,
          confidence: a.confidence,
          matchType: a.matchType,
        });
      }
    }
  }

  const agg = aggregateFontSignals(matches);
  const craftFloor = computeCraftFloor(font);
  const internalConsensus = computeInternalConsensus(font);

  const firstSeenAt = font.popularity?.firstSeenAt || font.firstSeenAt || new Date(nowMs).toISOString();
  const firstSeenMs = parseDateMs(firstSeenAt);
  const releaseDateMs =
    agg.latestAddedMs || (agg.releaseYear ? Date.UTC(agg.releaseYear, 6, 1) : null);

  let score = Math.round(clamp(agg.externalAuthority + internalConsensus + craftFloor, 0, 100));
  if (isBroken) score = Math.min(score, 15);

  const trendingScore = computeTrendingValue({
    velocity: agg.velocityGlobal,
    releaseDateMs,
    firstSeenMs,
    nowMs,
    hasActiveVelocity: agg.hasActiveVelocity,
    widenedWindowMonths: adaptiveWindowMonths,
    stylesCount,
    signalCount: agg.signalCount,
    isBrokenOrSymbol: isBroken,
  });

  let featuredScore = Math.round(
    clamp(0.55 * trendingScore + 0.35 * score + 0.1 * ((craftFloor / 15) * 100), 0, 100)
  );
  if (stylesCount === 1 && agg.signalCount === 0) featuredScore = Math.min(featuredScore, 40);
  if (isBroken) featuredScore = Math.min(featuredScore, 15);

  let arabicScore = 0;
  let arabicTrendingScore = 0;
  let arabicFeaturedScore = 0;
  if (isAr) {
    const counterpartScore = findBilingualCounterpartScore(font, existingIconByKey);
    const arAuth = computeRawArabicAuthority(agg, counterpartScore);
    arabicScore = Math.round(clamp(arAuth + internalConsensus + craftFloor, 0, 100));
    if (isBroken) arabicScore = Math.min(arabicScore, 15);

    arabicTrendingScore = computeTrendingValue({
      velocity: agg.velocityArabic,
      releaseDateMs,
      firstSeenMs,
      nowMs,
      hasActiveVelocity: agg.hasActiveVelocity,
      widenedWindowMonths: adaptiveWindowMonths,
      stylesCount,
      signalCount: agg.signalCount + (counterpartScore >= 70 ? 1 : 0),
      isBrokenOrSymbol: isBroken,
    });
    arabicFeaturedScore = Math.round(
      clamp(0.55 * arabicTrendingScore + 0.35 * arabicScore + 0.1 * ((craftFloor / 15) * 100), 0, 100)
    );
    if (stylesCount === 1 && agg.signalCount === 0 && counterpartScore < 70) {
      arabicFeaturedScore = Math.min(arabicFeaturedScore, 40);
    }
    if (isBroken) arabicFeaturedScore = Math.min(arabicFeaturedScore, 15);
  }

  return {
    score,
    trendingScore,
    featuredScore,
    arabicScore,
    arabicTrendingScore,
    arabicFeaturedScore,
    releaseYear: agg.releaseYear || null,
    firstSeenAt,
    rankOverall: null,
    rankArabic: null,
    badges: buildBadges({
      isArabic: isAr,
      score,
      trendingScore,
      featuredScore,
      arabicScore,
      arabicTrendingScore,
      releaseDateMs,
      firstSeenMs,
      nowMs,
      isVariable: Boolean(font.isVariable),
      rankArabic: null,
    }),
    signalCount: agg.signalCount,
  };
}

function buildPopularityAndPacks({ canonicalFonts, signals, builderDir, nowIso }) {
  const effectiveSignals = signals && Object.keys(signals).length > 0 ? signals : loadCachedRankingSignals();
  const { sortedOverall, arabicOnly, rankingMeta } = computeCompositePopularity(
    canonicalFonts,
    effectiveSignals,
    { nowIso }
  );

  const byKey = new Map();
  for (const f of canonicalFonts) {
    byKey.set(f.canonicalId, f);
    byKey.set(f.slug, f);
    byKey.set(slugifyFamilyKey(f.family), f);
  }

  // Strictly exclude Arabic fonts and broken/symbol fonts from global Discover shelves
  const nonArabicClean = sortedOverall.filter((f) => !isArabicCatalogFont(f) && !f.isBrokenOrSymbol);
  const arabicClean = arabicOnly.filter((f) => isArabicCatalogFont(f) && !f.isBrokenOrSymbol);

  const pickIds = (arr, limit = 36) => arr.slice(0, limit).map((f) => f.canonicalId);
  const pickDedupedIds = (arr, excludeSet, limit = 36) => {
    const out = [];
    const seen = new Set();
    for (const f of arr) {
      if (out.length >= limit) break;
      if (excludeSet && excludeSet.has(f.canonicalId)) continue;
      if (seen.has(f.canonicalId)) continue;
      seen.add(f.canonicalId);
      out.push(f.canonicalId);
    }
    if (out.length < limit) {
      for (const f of arr) {
        if (out.length >= limit) break;
        if (seen.has(f.canonicalId)) continue;
        seen.add(f.canonicalId);
        out.push(f.canonicalId);
      }
    }
    return out;
  };

  const popularOverallIds = pickIds(nonArabicClean, 36);
  const trendingGlobalSorted = [...nonArabicClean].sort(
    (a, b) =>
      b.popularity.trendingScore - a.popularity.trendingScore ||
      b.popularity.featuredScore - a.popularity.featuredScore ||
      b.popularity.score - a.popularity.score
  );
  const trendingGlobalIds = pickIds(trendingGlobalSorted, 36);

  // Deduplicate top-visible items across popularOverall, sansSerif, and variableFonts
  const seenPopularTop = new Set(popularOverallIds.slice(0, 14));
  const sansSerifIds = pickDedupedIds(
    nonArabicClean.filter((f) => (f.categories || []).some((c) => /sans/i.test(c))),
    seenPopularTop,
    36
  );
  const seenPopularAndSans = new Set([...seenPopularTop, ...sansSerifIds.slice(0, 10)]);
  const variableFontsIds = pickDedupedIds(
    nonArabicClean.filter((f) => f.isVariable),
    seenPopularAndSans,
    36
  );

  const shelves = {
    popularOverall: popularOverallIds,
    trendingGlobal: trendingGlobalIds,
    popularArabic: pickIds(arabicClean, 36),
    trendingArabic: pickIds(
      [...arabicClean].sort(
        (a, b) =>
          b.popularity.arabicTrendingScore - a.popularity.arabicTrendingScore ||
          b.popularity.arabicFeaturedScore - a.popularity.arabicFeaturedScore ||
          b.popularity.arabicScore - a.popularity.arabicScore
      ),
      36
    ),
    displayHeadlines: pickIds(
      nonArabicClean.filter((f) => (f.categories || []).some((c) => /display/i.test(c))),
      36
    ),
    sansSerif: sansSerifIds,
    serifEditorial: pickIds(
      nonArabicClean.filter((f) => (f.categories || []).some((c) => /serif/i.test(c) && !/sans/i.test(c))),
      36
    ),
    variableFonts: variableFontsIds,
  };

  // Build quality-gated serendipitous Inspiration Pool (excludes top-25 overexposed defaults)
  const OVEREXPOSED_SLUGS = new Set([
    ...popularOverallIds.slice(0, 25),
    "inter",
    "roboto",
    "open-sans",
    "montserrat",
    "poppins",
    "lato",
    "oswald",
    "raleway",
    "nunito",
    "ubuntu",
    "merriweather",
    "pt-sans",
    "roboto-condensed",
    "roboto-mono",
    "noto-sans",
    "work-sans",
    "arial",
    "helvetica",
    "times-new-roman",
  ]);
  const JUNK_INSP_RE = /\b(font\s+cyrillic|cyrillic\s+free|free\s+font|\(\d+x?(?:otf|ttf|woff)\)|bundle|megapack|superpack|dingbat|icon\s+font)\b/i;

  const isQualityInspCandidate = (f) => {
    if (!f || f.isBrokenOrSymbol) return false;
    const fam = String(f.family || "").trim();
    if (!fam || fam.length < 3 || fam.length > 40 || JUNK_INSP_RE.test(fam)) return false;
    const cats = Array.isArray(f.categories) ? f.categories : [];
    if (cats.some((c) => /symbol|icon|dingbat|emoji|ornament/i.test(String(c || "")))) return false;
    const styles = Number(f.stylesCount || 1);
    return Boolean(f.previewWoff2) && (styles >= 2 || f.isVariable || (f.popularity?.signalCount || 0) >= 1);
  };

  // Stratify global inspiration pool across categories so shuffling inspires diverse styles
  const globalInspCandidates = nonArabicClean.filter(
    (f) => !OVEREXPOSED_SLUGS.has(f.canonicalId) && isQualityInspCandidate(f)
  );
  const globalByCat = new Map();
  for (const f of globalInspCandidates) {
    const primaryCat = String((f.categories || [])[0] || "Other");
    if (!globalByCat.has(primaryCat)) globalByCat.set(primaryCat, []);
    globalByCat.get(primaryCat).push(f);
  }
  const inspGlobal = [];
  const inspGlobalSeen = new Set();
  const catLists = [...globalByCat.values()];
  let roundIdx = 0;
  while (inspGlobal.length < 400 && catLists.some((arr) => roundIdx < arr.length)) {
    for (const arr of catLists) {
      if (inspGlobal.length >= 400) break;
      if (roundIdx < arr.length) {
        const f = arr[roundIdx];
        if (!inspGlobalSeen.has(f.canonicalId)) {
          inspGlobalSeen.add(f.canonicalId);
          inspGlobal.push(f.canonicalId);
        }
      }
    }
    roundIdx += 1;
  }

  const topArabicDefaultSet = new Set(shelves.popularArabic.slice(0, 8));
  const inspArabic = [];
  const inspArabicSeen = new Set();
  for (const f of arabicClean) {
    if (inspArabic.length >= 200) break;
    if (topArabicDefaultSet.has(f.canonicalId)) continue;
    if (!isQualityInspCandidate(f)) continue;
    if (!inspArabicSeen.has(f.canonicalId)) {
      inspArabicSeen.add(f.canonicalId);
      inspArabic.push(f.canonicalId);
    }
  }
  if (inspArabic.length < 200) {
    for (const f of arabicClean) {
      if (inspArabic.length >= 200) break;
      if (inspArabicSeen.has(f.canonicalId)) continue;
      if (f.previewWoff2 && !f.isBrokenOrSymbol) {
        inspArabicSeen.add(f.canonicalId);
        inspArabic.push(f.canonicalId);
      }
    }
  }

  const inspirationPool = {
    global: inspGlobal,
    arabic: inspArabic,
  };

  // Optional posters_index.json.gz lookup to enrich packs with real showcase photography
  let postersIndexMap = {};
  try {
    const zlib = require("zlib");
    const piPath = path.resolve(builderDir, "..", "vault_snapshots", "posters_index.json.gz");
    if (fs.existsSync(piPath)) {
      const parsedPi = JSON.parse(zlib.gunzipSync(fs.readFileSync(piPath)).toString("utf8"));
      if (parsedPi && typeof parsedPi.posters === "object" && parsedPi.posters) {
        postersIndexMap = parsedPi.posters;
      }
    }
  } catch {}

  const harvestPackPosters = (fontIds) => {
    const showcase = [];
    const fallback = [];
    const seenUrl = new Set();
    for (const fid of fontIds || []) {
      const f = byKey.get(fid);
      const urls = [];
      if (Array.isArray(f?.posterUrls)) urls.push(...f.posterUrls);
      const pi = postersIndexMap[fid];
      if (Array.isArray(pi?.urls)) urls.push(...pi.urls);
      for (const u of urls) {
        if (!u || typeof u !== "string" || seenUrl.has(u)) continue;
        seenUrl.add(u);
        if (/use-media-items|behance|dribbble|myfonts/i.test(u)) showcase.push(u);
        else fallback.push(u);
      }
    }
    return [...showcase, ...fallback].slice(0, 3);
  };

  // Load Curated Packs from packs_curated.json
  const curatedPath = path.join(builderDir, "packs_curated.json");
  const resolvedPacks = [];
  if (fs.existsSync(curatedPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(curatedPath, "utf8"));
      for (const pack of parsed?.packs || []) {
        const matchedIds = [];
        const seen = new Set();
        for (const seed of pack.seedSlugs || []) {
          const hit = byKey.get(seed) || byKey.get(slugifyFamilyKey(seed));
          if (hit && !seen.has(hit.canonicalId)) {
            seen.add(hit.canonicalId);
            matchedIds.push(hit.canonicalId);
          }
        }
        const target = Number(pack.targetCount || 14);
        const pool = pack.script === "arabic" ? arabicClean : nonArabicClean;
        for (const candidate of pool) {
          if (matchedIds.length >= target) break;
          if (!seen.has(candidate.canonicalId)) {
            seen.add(candidate.canonicalId);
            matchedIds.push(candidate.canonicalId);
          }
        }

        if (matchedIds.length > 0) {
          resolvedPacks.push({
            id: pack.id,
            name: pack.name,
            tag: pack.tag || "Curated Pack",
            category: pack.category || (pack.script === "arabic" ? "Arabic" : "Editorial"),
            coverStyle: pack.coverStyle || "poster-editorial",
            script: pack.script || "all",
            description: pack.description || "",
            previewSample: pack.previewSample || "",
            posterUrls: harvestPackPosters(matchedIds),
            fontCount: matchedIds.length,
            fontIds: matchedIds,
          });
        }
      }
    } catch {}
  }

  const smartPacks = [
    {
      id: "smart-trending-global-week",
      name: "Trending Global This Week",
      tag: "Smart Pack",
      category: "Trending",
      coverStyle: "collage-mosaic",
      script: "latin",
      description: "Fastest-rising contemporary releases and design community favorites across posters, web, and studios.",
      previewSample: "Trending Typefaces 2026",
      fontIds: shelves.trendingGlobal.slice(0, 24),
    },
    {
      id: "smart-top-25-trending-arabic",
      name: "Top 25 Trending Arabic",
      tag: "Smart Pack",
      category: "Trending",
      coverStyle: "calligraphy-folio",
      script: "arabic",
      description: "Automatically ranked Arabic typefaces with the highest recent momentum across design catalogs & releases.",
      previewSample: "أبرز الخطوط العربية الرائجة",
      fontIds: shelves.trendingArabic.slice(0, 25),
    },
    {
      id: "smart-top-25-popular-global",
      name: "Top 25 Popular Worldwide",
      tag: "Smart Pack",
      category: "Branding",
      coverStyle: "swiss-grid",
      script: "latin",
      description: "Most widely adopted open & commercial-grade families ranked across global web & branding sources.",
      previewSample: "Global Typography Benchmarks",
      fontIds: shelves.popularOverall.slice(0, 25),
    },
    {
      id: "smart-variable-power-kit",
      name: "Variable Font Power Kit",
      tag: "Smart Pack",
      category: "Editorial",
      coverStyle: "kinetic-display",
      script: "all",
      description: "Highest-scoring variable font families with continuous weight, width, and optical axes.",
      previewSample: "Weight × Width × Optical",
      fontIds: shelves.variableFonts.slice(0, 25),
    },
  ];

  for (const sp of smartPacks) {
    if (sp.fontIds.length > 0) {
      resolvedPacks.push({
        ...sp,
        posterUrls: harvestPackPosters(sp.fontIds),
        fontCount: sp.fontIds.length,
      });
    }
  }

  return {
    version: 3,
    generatedAt: new Date(parseDateMs(nowIso) || Date.now()).toISOString(),
    rankingMeta,
    shelves,
    inspirationPool,
    packs: resolvedPacks,
  };
}

module.exports = {
  isArabicCatalogFont,
  loadCachedRankingSignals,
  scoreSingleFontIncremental,
  computeCompositePopularity,
  buildPopularityAndPacks,
  buildLatinIconLookup,
};
