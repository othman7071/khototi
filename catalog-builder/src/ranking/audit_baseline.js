"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { isArabicCatalogFont } = require("./arabic_policy");

const CATALOG_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "vault_snapshots",
  "catalog_master.json.gz"
);

const OUTPUT_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "docs",
  "ranking",
  "baseline_audit.json"
);

const BENCHMARK_FONTS = [
  "Inter",
  "Helvetica",
  "Gotham",
  "Circular Std",
  "Proxima Nova",
  "Futura",
  "Spotify Mix",
  "Satoshi",
  "Clash Display",
  "Geist",
  "Bricolage Grotesque",
  "Cairo",
  "Alexandria",
  "IBM Plex Sans Arabic",
  "Lama Sans",
  "Somar Sans",
  "Proxima Nova Arabic",
];

function getScore(f) {
  const n = Number(f?.popularity?.score);
  return Number.isFinite(n) ? n : 0;
}

function getTrendingScore(f) {
  const n = Number(f?.popularity?.trendingScore);
  return Number.isFinite(n) ? n : 0;
}

function getMirrorSources(f) {
  if (!Array.isArray(f?.mirrors)) return [];
  return f.mirrors.map((m) => (typeof m === "string" ? m : m?.source || "unknown"));
}

function compareByBaselineRank(a, b) {
  const scoreDiff = getScore(b) - getScore(a);
  if (scoreDiff !== 0) return scoreDiff;
  const mirrorsDiff =
    (Array.isArray(b?.mirrors) ? b.mirrors.length : 0) -
    (Array.isArray(a?.mirrors) ? a.mirrors.length : 0);
  if (mirrorsDiff !== 0) return mirrorsDiff;
  const idA = String(a?.canonicalId || a?.family || "");
  const idB = String(b?.canonicalId || b?.family || "");
  return idA.localeCompare(idB);
}

function computeZeroScoreStat(items) {
  const total = items.length;
  let count = 0;
  for (const f of items) {
    if (getScore(f) <= 0) count += 1;
  }
  const pct = total > 0 ? Number(((count / total) * 100).toFixed(2)) : 0;
  return { count, total, pct };
}

function formatTopEntry(f, rank) {
  const mirrors = getMirrorSources(f);
  return {
    rank,
    canonicalId: f?.canonicalId ?? null,
    family: f?.family ?? null,
    foundry: f?.foundry ?? null,
    isArabic: isArabicCatalogFont(f),
    score: getScore(f),
    trendingScore: getTrendingScore(f),
    stylesCount: typeof f?.stylesCount === "number" ? f.stylesCount : null,
    isVariable: Boolean(f?.isVariable),
    mirrorsCount: mirrors.length,
    mirrors,
  };
}

function slugifyQuery(q) {
  return String(q)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function run() {
  if (!fs.existsSync(CATALOG_PATH)) {
    throw new Error(`Catalog snapshot not found: ${CATALOG_PATH}`);
  }

  const rawGz = fs.readFileSync(CATALOG_PATH);
  const catalog = JSON.parse(zlib.gunzipSync(rawGz).toString("utf8"));
  const fonts = Array.isArray(catalog) ? catalog : catalog?.fonts || [];

  const arabicFonts = [];
  const nonArabicFonts = [];
  for (const f of fonts) {
    if (isArabicCatalogFont(f)) {
      arabicFonts.push(f);
    } else {
      nonArabicFonts.push(f);
    }
  }

  const sortedGlobal = [...fonts].sort(compareByBaselineRank);
  const sortedArabic = [...arabicFonts].sort(compareByBaselineRank);

  const globalRankMap = new Map();
  for (let i = 0; i < sortedGlobal.length; i++) {
    globalRankMap.set(sortedGlobal[i], i + 1);
  }

  const arabicRankMap = new Map();
  for (let i = 0; i < sortedArabic.length; i++) {
    arabicRankMap.set(sortedArabic[i], i + 1);
  }

  const top50Global = sortedGlobal.slice(0, 50).map((f, idx) => formatTopEntry(f, idx + 1));
  const top30Arabic = sortedArabic.slice(0, 30).map((f, idx) => formatTopEntry(f, idx + 1));

  const benchmarks = BENCHMARK_FONTS.map((query) => {
    const qLower = query.trim().toLowerCase();
    const qSlug = slugifyQuery(query);

    let matchType = "none";
    let matched = sortedGlobal.find((f) => {
      const fam = String(f?.family || "").trim().toLowerCase();
      const cid = String(f?.canonicalId || "").trim().toLowerCase();
      return fam === qLower || (qSlug && cid === qSlug);
    });

    if (matched) {
      matchType = "exact";
    } else {
      matched = sortedGlobal.find((f) => {
        const fam = String(f?.family || "").trim().toLowerCase();
        const cid = String(f?.canonicalId || "").trim().toLowerCase();
        return fam.includes(qLower) || (qSlug && cid.includes(qSlug));
      });
      if (matched) matchType = "substring";
    }

    if (!matched) {
      return {
        query,
        found: false,
        canonicalId: null,
        family: null,
        foundry: null,
        isArabic: null,
        rankOverall: null,
        rankArabic: null,
        score: null,
        trendingScore: null,
        stylesCount: null,
        isVariable: null,
        fontsInUseCount: null,
        mirrors: [],
        matchType: "none",
      };
    }

    const isArabic = isArabicCatalogFont(matched);
    const storedRankOverall = matched?.popularity?.rankOverall;
    const storedRankArabic = matched?.popularity?.rankArabic;

    return {
      query,
      found: true,
      canonicalId: matched?.canonicalId ?? null,
      family: matched?.family ?? null,
      foundry: matched?.foundry ?? null,
      isArabic,
      rankOverall:
        typeof storedRankOverall === "number"
          ? storedRankOverall
          : globalRankMap.get(matched) ?? null,
      rankArabic: isArabic
        ? typeof storedRankArabic === "number"
          ? storedRankArabic
          : arabicRankMap.get(matched) ?? null
        : null,
      score: getScore(matched),
      trendingScore: getTrendingScore(matched),
      stylesCount: typeof matched?.stylesCount === "number" ? matched.stylesCount : null,
      isVariable: Boolean(matched?.isVariable),
      fontsInUseCount:
        typeof matched?.fontsInUseCount === "number" ? matched.fontsInUseCount : 0,
      mirrors: getMirrorSources(matched),
      matchType,
    };
  });

  const report = {
    generatedAt: new Date().toISOString(),
    counts: {
      total: fonts.length,
      nonArabic: nonArabicFonts.length,
      arabic: arabicFonts.length,
    },
    zeroScore: {
      all: computeZeroScoreStat(fonts),
      nonArabic: computeZeroScoreStat(nonArabicFonts),
      arabic: computeZeroScoreStat(arabicFonts),
    },
    top50Global,
    top30Arabic,
    benchmarks,
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(report, null, 2) + "\n", "utf8");

  console.log("=== Baseline Ranking Audit Summary ===");
  console.log(`Generated at: ${report.generatedAt}`);
  console.log(`Output: ${OUTPUT_PATH}`);
  console.log(
    `Counts: total=${report.counts.total}, nonArabic=${report.counts.nonArabic}, arabic=${report.counts.arabic}`
  );
  console.log(
    `Zero-score: all=${report.zeroScore.all.count}/${report.zeroScore.all.total} (${report.zeroScore.all.pct}%), ` +
      `nonArabic=${report.zeroScore.nonArabic.count}/${report.zeroScore.nonArabic.total} (${report.zeroScore.nonArabic.pct}%), ` +
      `arabic=${report.zeroScore.arabic.count}/${report.zeroScore.arabic.total} (${report.zeroScore.arabic.pct}%)`
  );
  console.log("\nBenchmarks:");
  for (const b of benchmarks) {
    if (!b.found) {
      console.log(`  - ${b.query}: NOT FOUND`);
    } else {
      const arLabel = b.isArabic ? `, arRank=#${b.rankArabic}` : "";
      console.log(
        `  - ${b.query} -> "${b.family}" (${b.matchType}): rank=#${b.rankOverall}${arLabel}, score=${b.score}, trending=${b.trendingScore}, fiu=${b.fontsInUseCount}, mirrors=[${b.mirrors.join(", ")}]`
      );
    }
  }
}

run();
