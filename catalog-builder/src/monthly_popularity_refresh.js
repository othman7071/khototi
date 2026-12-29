"use strict";

/**
 * Phase R3 — Monthly Popularity & Trending Refresh (safe in-place patcher)
 *
 * Patches ONLY `popularity` (and newly discovered `releaseYear`/`firstSeenAt` inside
 * `popularity`) on shallow-cloned font objects from `vault_snapshots/catalog_master.json.gz`.
 * Never calls `snapshotWriter.writeSnapshotArtifacts()`, preserving 100% of v3 fields and
 * all non-ranking manifest metadata (`postersIndex`, `prebakedPosters`, `embeddings`,
 * `foundryDb`, `webpThumbs`, `woff2Previews`, `statsBySource`, `thumbStats`, checksums).
 *
 * Usage:
 *   node catalog-builder/src/monthly_popularity_refresh.js [--skip-collect] [--dry-run] [--upload-r2]
 *
 * Exit codes:
 *   0 — success
 *   1 — fatal error or v3 field preservation assertion failure
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { execFileSync } = require("child_process");

const { ensureDir, writeFileAtomic, writeJsonGzAtomic } = require("./utils");
const {
  isArabicCatalogFont,
  loadCachedRankingSignals,
  buildPopularityAndPacks,
} = require("./popularity");
const { collectAllSignals } = require("./ranking/collect_all_signals");
const { pullSnapshotFromR2, uploadSnapshotDirToR2, uploadStateFilesToR2 } = require("./upload_to_r2");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const BUILDER_DIR = path.resolve(__dirname, "..");
const SNAPSHOT_DIR = path.join(REPO_ROOT, "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOT_DIR, "catalog_master.json.gz");
const POP_PACKS_PATH = path.join(SNAPSHOT_DIR, "popularity_and_packs.json.gz");
const MANIFEST_PATH = path.join(SNAPSHOT_DIR, "manifest.json");
const BASELINE_PATH = path.join(REPO_ROOT, "docs", "ranking", "baseline_audit.json");
const RANKING_DOCS_DIR = path.join(REPO_ROOT, "docs", "ranking");
const REPORT_PATH = path.join(RANKING_DOCS_DIR, "RANKING_AUDIT_REPORT.md");
const TEMPLATE_PATH = path.join(RANKING_DOCS_DIR, "CLOUD_SCHEDULES_TEMPLATE.md");
const UPLOAD_SCRIPT = path.join(__dirname, "upload_to_r2.js");

const V3_FIELDS = [
  "weightManifest",
  "posterUrlFallback",
  "previewWoff2",
  "arabicStyles",
  "subStyle",
  "tags",
  "xHeight",
  "xHeightRatio",
  "xHeightBasis",
  "contrast",
  "contrastRatio",
  "visualWeight",
  "mirrors",
  "posterUrls",
  "hasTashkeel",
  "hasWorkingTashkeel",
  "hasKashida",
  "supportsPersian",
  "supportsUrdu",
  "supportsKurdish",
  "hasArabicNumerals",
  "isBilingualBalanced",
  "fontsInUseCount",
  "fontsInUseUrl",
  "isBrokenOrSymbol",
  "hasBackslant",
  "isColor",
  "capsOnly",
  "behanceUrl",
  "foundryUrl",
  "designer",
];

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

const ARABIC_SHELVES = new Set(["popularArabic", "trendingArabic"]);

function parseArgs(argv) {
  return {
    skipCollect: argv.includes("--skip-collect"),
    dryRun: argv.includes("--dry-run"),
    uploadR2: argv.includes("--upload-r2"),
    pullR2: argv.includes("--pull-r2"),
  };
}

function makeSnapshotId(iso) {
  return iso.replace(/[:.]/g, "-");
}

function readJsonGz(filePath) {
  const buf = fs.readFileSync(filePath);
  return JSON.parse(zlib.gunzipSync(buf).toString("utf8"));
}

function countV3Fields(fonts) {
  const counts = {};
  for (const field of V3_FIELDS) {
    let defined = 0;
    let nonNull = 0;
    for (const f of fonts) {
      if (f && Object.prototype.hasOwnProperty.call(f, field) && f[field] !== undefined) {
        defined += 1;
        if (f[field] !== null) nonNull += 1;
      }
    }
    counts[field] = { defined, nonNull };
  }
  return counts;
}

function assertV3Preserved(preCounts, postCounts) {
  const mismatches = [];
  for (const field of V3_FIELDS) {
    const pre = preCounts[field];
    const post = postCounts[field];
    if (pre.defined !== post.defined || pre.nonNull !== post.nonNull) {
      mismatches.push({ field, pre, post });
    }
  }
  if (mismatches.length > 0) {
    const details = mismatches
      .map(
        (m) =>
          `${m.field}: defined ${m.pre.defined}->${m.post.defined}, nonNull ${m.pre.nonNull}->${m.post.nonNull}`
      )
      .join("; ");
    throw new Error(`v3 field preservation assertion FAILED: ${details}`);
  }
}

function computeZeroScoreStats(fonts) {
  const bucket = (list) => {
    const total = list.length;
    const count = list.filter((f) => (Number(f?.popularity?.score) || 0) <= 0).length;
    const pct = total > 0 ? Number(((count / total) * 100).toFixed(2)) : 0;
    return { count, total, pct };
  };
  const nonArabic = fonts.filter((f) => !isArabicCatalogFont(f));
  const arabic = fonts.filter((f) => isArabicCatalogFont(f));
  return {
    all: bucket(fonts),
    nonArabic: bucket(nonArabic),
    arabic: bucket(arabic),
  };
}

function slugifyQuery(q) {
  return String(q || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function findBenchmarkFont(fonts, query) {
  const qLower = query.trim().toLowerCase();
  const qSlug = slugifyQuery(query);
  let hit = fonts.find((f) => {
    const fam = String(f?.family || "").trim().toLowerCase();
    const cid = String(f?.canonicalId || "").trim().toLowerCase();
    return fam === qLower || (qSlug && cid === qSlug);
  });
  if (hit) return hit;
  return (
    fonts.find((f) => {
      const fam = String(f?.family || "").trim().toLowerCase();
      const cid = String(f?.canonicalId || "").trim().toLowerCase();
      return fam.includes(qLower) || (qSlug && cid.includes(qSlug));
    }) || null
  );
}

function mdCell(val) {
  if (val === null || val === undefined || val === "") return "—";
  return String(val).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function formatSignalSummary(cachedSignals) {
  const rows = [];
  for (const [key, payload] of Object.entries(cachedSignals || {})) {
    if (!payload) {
      rows.push({ source: key, entries: 0, status: "missing", fetchedAt: "—" });
      continue;
    }
    const entries = Array.isArray(payload)
      ? payload.length
      : Array.isArray(payload.entries)
      ? payload.entries.length
      : 0;
    rows.push({
      source: key,
      entries,
      status: payload.status || "ok",
      fetchedAt: payload.fetchedAt || "—",
    });
  }
  return rows;
}

function sortByFeatured(list) {
  return [...list].sort(
    (a, b) =>
      (b.popularity?.featuredScore || 0) - (a.popularity?.featuredScore || 0) ||
      (b.popularity?.trendingScore || 0) - (a.popularity?.trendingScore || 0) ||
      (b.popularity?.score || 0) - (a.popularity?.score || 0)
  );
}

function sortByTrending(list) {
  return [...list].sort(
    (a, b) =>
      (b.popularity?.trendingScore || 0) - (a.popularity?.trendingScore || 0) ||
      (b.popularity?.featuredScore || 0) - (a.popularity?.featuredScore || 0) ||
      (b.popularity?.score || 0) - (a.popularity?.score || 0)
  );
}

function sortByPopular(list) {
  return [...list].sort(
    (a, b) =>
      (a.popularity?.rankOverall || Infinity) - (b.popularity?.rankOverall || Infinity) ||
      (b.popularity?.score || 0) - (a.popularity?.score || 0)
  );
}

function sortByArabicScore(list) {
  return [...list].sort(
    (a, b) =>
      (a.popularity?.rankArabic || Infinity) - (b.popularity?.rankArabic || Infinity) ||
      (b.popularity?.arabicScore || 0) - (a.popularity?.arabicScore || 0)
  );
}

function sortByArabicTrending(list) {
  return [...list].sort(
    (a, b) =>
      (b.popularity?.arabicTrendingScore || 0) - (a.popularity?.arabicTrendingScore || 0) ||
      (b.popularity?.arabicFeaturedScore || 0) - (a.popularity?.arabicFeaturedScore || 0) ||
      (b.popularity?.arabicScore || 0) - (a.popularity?.arabicScore || 0)
  );
}

function runPage1AndShelfQa({ fonts, popularityAndPacks }) {
  const byId = new Map(fonts.map((f) => [f.canonicalId, f]));
  const nonArabicAll = fonts.filter((f) => !isArabicCatalogFont(f));
  const top48Featured = sortByFeatured(nonArabicAll).slice(0, 48);

  const arabicInTop48 = top48Featured.filter((f) => isArabicCatalogFont(f));
  const unverifiedOneWeightInTop48 = top48Featured.filter(
    (f) => (Number(f.stylesCount) || 1) === 1 && (Number(f.popularity?.signalCount) || 0) === 0
  );
  const brokenOrSymbolInTop48 = top48Featured.filter((f) => Boolean(f.isBrokenOrSymbol));
  const recentTrendingInTop48 = top48Featured.filter(
    (f) =>
      Number(f.popularity?.releaseYear || 0) >= 2022 &&
      Number(f.popularity?.trendingScore || 0) >= 50
  );

  // Strict shelf separation check across every shelf in popularity_and_packs
  const shelfChecks = [];
  const shelves = popularityAndPacks?.shelves || {};
  for (const [shelfName, ids] of Object.entries(shelves)) {
    const isArShelf = ARABIC_SHELVES.has(shelfName);
    let arabicCount = 0;
    let nonArabicCount = 0;
    let brokenCount = 0;
    let missingCount = 0;
    for (const id of ids || []) {
      const f = byId.get(id);
      if (!f) {
        missingCount += 1;
        continue;
      }
      if (isArabicCatalogFont(f)) arabicCount += 1;
      else nonArabicCount += 1;
      if (f.isBrokenOrSymbol) brokenCount += 1;
    }
    const leakCount = isArShelf ? nonArabicCount : arabicCount;
    const pass = leakCount === 0 && brokenCount === 0 && missingCount === 0;
    shelfChecks.push({
      shelfName,
      expectedScript: isArShelf ? "arabic" : "non-arabic",
      total: (ids || []).length,
      arabicCount,
      nonArabicCount,
      brokenCount,
      missingCount,
      pass,
    });
  }

  return {
    top48Featured,
    arabicInTop48Count: arabicInTop48.length,
    unverifiedOneWeightInTop48Count: unverifiedOneWeightInTop48.length,
    brokenOrSymbolInTop48Count: brokenOrSymbolInTop48.length,
    recentTrendingInTop48Count: recentTrendingInTop48.length,
    shelfChecks,
    allShelvesPass: shelfChecks.every((s) => s.pass),
    strictPass:
      arabicInTop48.length === 0 &&
      unverifiedOneWeightInTop48.length === 0 &&
      brokenOrSymbolInTop48.length === 0 &&
      shelfChecks.every((s) => s.pass),
  };
}

function buildAuditReport({
  nowIso,
  mode,
  rankingMeta,
  cachedSignals,
  baseline,
  zeroBefore,
  zeroAfter,
  preV3,
  postV3,
  patchedFonts,
  popularityAndPacks,
  qa,
}) {
  const lines = [];
  const push = (s = "") => lines.push(s);

  const nonArabic = patchedFonts.filter((f) => !isArabicCatalogFont(f));
  const arabic = patchedFonts.filter((f) => isArabicCatalogFont(f));
  const top30TrendingGlobal = sortByTrending(nonArabic.filter((f) => !f.isBrokenOrSymbol)).slice(0, 30);
  const top30PopularOverall = sortByPopular(nonArabic).slice(0, 30);
  const top30Arabic = sortByArabicScore(arabic).slice(0, 30);
  const top30TrendingArabic = sortByArabicTrending(arabic.filter((f) => !f.isBrokenOrSymbol)).slice(0, 30);

  const disamb = rankingMeta?.disambiguation || {};
  const sigRows = formatSignalSummary(cachedSignals);

  push("# Ranking Audit Report (v9)");
  push();
  push(`- **Generated at:** \`${nowIso}\``);
  push(`- **Mode:** \`${mode}\``);
  push(`- **Engine:** \`${rankingMeta?.mode || "v9"}\``);
  push(`- **Catalog size:** \`${patchedFonts.length}\` total (\`${nonArabic.length}\` non-Arabic, \`${arabic.length}\` Arabic)`);
  push(`- **Adaptive recency window:** \`${rankingMeta?.adaptiveWindowMonths ?? "—"} months\` (${rankingMeta?.trendingQualifiedCount ?? "—"} non-Arabic fonts qualified at trending >= 55)`);
  push(
    `- **Disambiguation summary:** \`${disamb.totalSignals ?? 0}\` total signals | \`${disamb.matchedSignals ?? 0}\` matched | \`${disamb.unmatchedSignals ?? 0}\` unmatched | \`${disamb.arabicHardRejected ?? 0}\` Arabic hard-rejects | \`${disamb.knockoffsBlocked ?? 0}\` knockoffs blocked`
  );
  push();

  push("## Signal Source Counts");
  push();
  push("| Source | Entries | Status | Matched | Unmatched | Arabic Hard-Rejects | Knockoffs Blocked | Fetched At |");
  push("| --- | ---: | --- | ---: | ---: | ---: | ---: | --- |");
  for (const r of sigRows) {
    const srcStat = disamb.bySource?.[r.source] || {};
    push(
      `| \`${r.source}\` | ${r.entries} | ${mdCell(r.status)} | ${srcStat.matched ?? 0} | ${srcStat.unmatched ?? 0} | ${srcStat.arabicHardRejected ?? 0} | ${srcStat.knockoffsBlocked ?? 0} | \`${mdCell(r.fetchedAt)}\` |`
    );
  }
  push();

  push("## Before vs After Zero-Score Distribution");
  push();
  const baseZero = baseline?.zeroScore || zeroBefore;
  const zeroLabel = baseline?.zeroScore ? "Baseline Audit" : "Pre-Patch Snapshot";
  push(`Compared against: **${zeroLabel}**${baseline?.generatedAt ? ` (\`${baseline.generatedAt}\`)` : ""}.`);
  push();
  push("| Segment | Before Zero-Score | Before % | After Zero-Score | After % | Delta (pp) |");
  push("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const seg of ["all", "nonArabic", "arabic"]) {
    const b = baseZero[seg] || { count: 0, total: 0, pct: 0 };
    const a = zeroAfter[seg] || { count: 0, total: 0, pct: 0 };
    const delta = (a.pct - b.pct).toFixed(2);
    push(
      `| \`${seg}\` | ${b.count} / ${b.total} | ${b.pct.toFixed(2)}% | ${a.count} / ${a.total} | ${a.pct.toFixed(2)}% | ${delta > 0 ? "+" : ""}${delta} |`
    );
  }
  push();

  push("## v3 Field Preservation Verification");
  push();
  push("| Field | Pre Defined | Post Defined | Pre Non-Null | Post Non-Null | Status |");
  push("| --- | ---: | ---: | ---: | ---: | --- |");
  for (const field of V3_FIELDS) {
    const pre = preV3[field];
    const post = postV3[field];
    const ok = pre.defined === post.defined && pre.nonNull === post.nonNull;
    push(`| \`${field}\` | ${pre.defined} | ${post.defined} | ${pre.nonNull} | ${post.nonNull} | ${ok ? "PASS" : "FAIL"} |`);
  }
  push();

  push("## Benchmark Fonts Comparison (17 Fonts)");
  push();
  push("| Benchmark | Family | Before Score | Before Rank | After Score | Trend | Feat | Ar Score | Ar Trend | Ar Feat | Rank Overall | Rank Arabic | Signals | Year |");
  push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  const baselineByQuery = new Map((baseline?.benchmarks || []).map((b) => [b.query, b]));
  for (const q of BENCHMARK_FONTS) {
    const b = baselineByQuery.get(q);
    const f = findBenchmarkFont(patchedFonts, q);
    const beforeScore = b?.found ? b.score : "—";
    const beforeRank = b?.found
      ? `${b.rankOverall != null ? `#${b.rankOverall}` : "—"}${b.isArabic && b.rankArabic != null ? ` (ar #${b.rankArabic})` : ""}`
      : "—";
    if (!f) {
      push(`| ${mdCell(q)} | NOT FOUND | ${beforeScore} | ${beforeRank} | — | — | — | — | — | — | — | — | — | — |`);
      continue;
    }
    const p = f.popularity || {};
    push(
      `| ${mdCell(q)} | ${mdCell(f.family)} | ${beforeScore} | ${beforeRank} | ${p.score ?? 0} | ${p.trendingScore ?? 0} | ${p.featuredScore ?? 0} | ${p.arabicScore ?? 0} | ${p.arabicTrendingScore ?? 0} | ${p.arabicFeaturedScore ?? 0} | ${p.rankOverall != null ? `#${p.rankOverall}` : "—"} | ${p.rankArabic != null ? `#${p.rankArabic}` : "—"} | ${p.signalCount ?? 0} | ${p.releaseYear ?? "—"} |`
    );
  }
  push();

  push("## Automated Page 1 QA Checks");
  push();
  push("| Check | Requirement | Actual | Status |");
  push("| --- | --- | ---: | --- |");
  push(`| Arabic fonts in Top 48 Featured | \`0\` | ${qa.arabicInTop48Count} | ${qa.arabicInTop48Count === 0 ? "PASS" : "FAIL"} |`);
  push(`| Unverified 1-weight junk (\`stylesCount === 1 && signalCount === 0\`) in Top 48 Featured | \`0\` | ${qa.unverifiedOneWeightInTop48Count} | ${qa.unverifiedOneWeightInTop48Count === 0 ? "PASS" : "FAIL"} |`);
  push(`| \`isBrokenOrSymbol\` fonts in Top 48 Featured | \`0\` | ${qa.brokenOrSymbolInTop48Count} | ${qa.brokenOrSymbolInTop48Count === 0 ? "PASS" : "FAIL"} |`);
  push(`| Recent (\`releaseYear >= 2022\`) & Trending (\`trendingScore >= 50\`) on Page 1 | Info | ${qa.recentTrendingInTop48Count} / 48 | INFO |`);
  push(`| Strict shelf separation across all shelves | All PASS | ${qa.shelfChecks.filter((s) => s.pass).length} / ${qa.shelfChecks.length} | ${qa.allShelvesPass ? "PASS" : "FAIL"} |`);
  push();

  push("### Shelf Separation Audit");
  push();
  push("| Shelf | Expected Script | Items | Arabic | Non-Arabic | Broken/Symbol | Missing IDs | Status |");
  push("| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const s of qa.shelfChecks) {
    push(
      `| \`${s.shelfName}\` | ${s.expectedScript} | ${s.total} | ${s.arabicCount} | ${s.nonArabicCount} | ${s.brokenCount} | ${s.missingCount} | ${s.pass ? "PASS" : "FAIL"} |`
    );
  }
  push();

  push("## Top 48 Default Page 1 (`Featured`, Non-Arabic)");
  push();
  push("| Rank | Family | Foundry | Featured | Trending | Score | Styles | Variable | Year | Signals | Badges |");
  push("| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |");
  qa.top48Featured.forEach((f, idx) => {
    const p = f.popularity || {};
    push(
      `| ${idx + 1} | ${mdCell(f.family)} | ${mdCell(f.foundry)} | ${p.featuredScore ?? 0} | ${p.trendingScore ?? 0} | ${p.score ?? 0} | ${f.stylesCount ?? 1} | ${f.isVariable ? "Yes" : "No"} | ${p.releaseYear ?? "—"} | ${p.signalCount ?? 0} | ${mdCell((p.badges || []).join(", "))} |`
    );
  });
  push();

  // Automated anomaly check for suspiciously recent releaseYear on established Google Fonts
  const suspiciousRecent = qa.top48Featured.filter((f) => {
    const yr = Number(f.popularity?.releaseYear || 0);
    return yr >= 2025;
  });
  if (suspiciousRecent.length > 0) {
    push("### Page 1 `releaseYear >= 2025` Watchlist");
    push();
    push("Fonts on Page 1 with `releaseYear >= 2025` (verify whether Google Fonts `dateAdded` reflects original release vs. catalog re-add/variable upgrade):");
    push();
    for (const f of suspiciousRecent) {
      push(`- **${f.family}** (${mdCell(f.foundry)}): year=\`${f.popularity?.releaseYear}\`, featured=\`${f.popularity?.featuredScore}\`, trending=\`${f.popularity?.trendingScore}\`, score=\`${f.popularity?.score}\`, styles=\`${f.stylesCount}\`, variable=\`${Boolean(f.isVariable)}\``);
    }
    push();
  }

  push("## Top 30 Trending Global (Non-Arabic)");
  push();
  push("| Rank | Family | Foundry | Trending | Featured | Score | Styles | Variable | Year | Signals |");
  push("| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |");
  top30TrendingGlobal.forEach((f, idx) => {
    const p = f.popularity || {};
    push(
      `| ${idx + 1} | ${mdCell(f.family)} | ${mdCell(f.foundry)} | ${p.trendingScore ?? 0} | ${p.featuredScore ?? 0} | ${p.score ?? 0} | ${f.stylesCount ?? 1} | ${f.isVariable ? "Yes" : "No"} | ${p.releaseYear ?? "—"} | ${p.signalCount ?? 0} |`
    );
  });
  push();

  push("## Top 30 Popular Overall (Non-Arabic)");
  push();
  push("| Rank | Family | Foundry | Score | Featured | Trending | Styles | Variable | Year | Signals |");
  push("| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |");
  top30PopularOverall.forEach((f, idx) => {
    const p = f.popularity || {};
    push(
      `| ${idx + 1} | ${mdCell(f.family)} | ${mdCell(f.foundry)} | ${p.score ?? 0} | ${p.featuredScore ?? 0} | ${p.trendingScore ?? 0} | ${f.stylesCount ?? 1} | ${f.isVariable ? "Yes" : "No"} | ${p.releaseYear ?? "—"} | ${p.signalCount ?? 0} |`
    );
  });
  push();

  push("## Top 30 Top Arabic (`arabicScore`)");
  push();
  push("| Rank | Family | Foundry | Arabic Score | Ar Trend | Ar Feat | Global Score | Styles | Variable | Year | Signals |");
  push("| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |");
  top30Arabic.forEach((f, idx) => {
    const p = f.popularity || {};
    push(
      `| ${idx + 1} | ${mdCell(f.family)} | ${mdCell(f.foundry)} | ${p.arabicScore ?? 0} | ${p.arabicTrendingScore ?? 0} | ${p.arabicFeaturedScore ?? 0} | ${p.score ?? 0} | ${f.stylesCount ?? 1} | ${f.isVariable ? "Yes" : "No"} | ${p.releaseYear ?? "—"} | ${p.signalCount ?? 0} |`
    );
  });
  push();

  push("## Top 30 Trending Arabic (`arabicTrendingScore`)");
  push();
  push("| Rank | Family | Foundry | Ar Trend | Ar Feat | Arabic Score | Styles | Variable | Year | Signals |");
  push("| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |");
  top30TrendingArabic.forEach((f, idx) => {
    const p = f.popularity || {};
    push(
      `| ${idx + 1} | ${mdCell(f.family)} | ${mdCell(f.foundry)} | ${p.arabicTrendingScore ?? 0} | ${p.arabicFeaturedScore ?? 0} | ${p.arabicScore ?? 0} | ${f.stylesCount ?? 1} | ${f.isVariable ? "Yes" : "No"} | ${p.releaseYear ?? "—"} | ${p.signalCount ?? 0} |`
    );
  });
  push();

  push("## Collision & Disambiguation Audit");
  push();
  const samples = Array.isArray(disamb.collisionSamples) ? disamb.collisionSamples : [];
  const blockedKnockoffs = [];
  const arabicHardRejects = [];
  const verifiedSecondary = [];

  for (const s of samples) {
    if (Array.isArray(s.secondary) && s.secondary.length > 0) {
      verifiedSecondary.push(s);
    }
    for (const b of s.blocked || []) {
      if (b.reason === "arabic_hard_reject") {
        arabicHardRejects.push({ ...s, blockedEntry: b });
      } else {
        blockedKnockoffs.push({ ...s, blockedEntry: b });
      }
    }
  }

  push(`Totals across run: **${disamb.knockoffsBlocked ?? 0}** knockoffs blocked, **${disamb.arabicHardRejected ?? 0}** Arabic hard-rejects. Below are sampled collisions captured by the disambiguator (${samples.length} sampled events).`);
  push();

  push("### Sample Blocked Knockoffs");
  push();
  if (blockedKnockoffs.length === 0) {
    push("_None in sampled collision window._");
  } else {
    push("| Source | Signal Name | Winner (Conf / Tier) | Blocked Candidate (Conf / Tier) | Reason |");
    push("| --- | --- | --- | --- | --- |");
    for (const item of blockedKnockoffs.slice(0, 20)) {
      const w = item.winner;
      const b = item.blockedEntry;
      push(
        `| \`${item.source}\` | ${mdCell(item.signalName)} | ${mdCell(w.family)} (\`${w.confidence}\` / \`${w.matchType}\`) | ${mdCell(b.family)} (\`${b.confidence ?? "null"}\` / \`${b.matchType}\`) | \`${mdCell(b.reason)}\` |`
      );
    }
  }
  push();

  push("### Sample Arabic Hard-Rejects");
  push();
  if (arabicHardRejects.length === 0) {
    push("_None in the first 30 sampled collision events (check source-level Arabic Hard-Rejects count above for full-run total)._");
  } else {
    push("| Source | Signal Name | Winner (Conf) | Rejected Latin Candidate | Reason |");
    push("| --- | --- | --- | --- | --- |");
    for (const item of arabicHardRejects.slice(0, 20)) {
      push(
        `| \`${item.source}\` | ${mdCell(item.signalName)} | ${mdCell(item.winner.family)} (\`${item.winner.confidence}\`) | ${mdCell(item.blockedEntry.family)} (\`${item.blockedEntry.canonicalId}\`) | \`${item.blockedEntry.reason}\` |`
      );
    }
  }
  push();

  push("### Sample Verified Secondary Matches");
  push();
  if (verifiedSecondary.length === 0) {
    push("_None in the first 30 sampled collision events._");
  } else {
    push("| Source | Signal Name | Winner (Conf) | Secondary Matches (Conf / Weight) |");
    push("| --- | --- | --- | --- |");
    for (const item of verifiedSecondary.slice(0, 20)) {
      const sec = item.secondary
        .map((x) => `${x.family} (${x.confidence} / w=${x.weight})`)
        .join(", ");
      push(
        `| \`${item.source}\` | ${mdCell(item.signalName)} | ${mdCell(item.winner.family)} (\`${item.winner.confidence}\`) | ${mdCell(sec)} |`
      );
    }
  }
  push();

  return lines.join("\n") + "\n";
}

function buildCloudSchedulesTemplate() {
  return `# Cloud Schedules Template — Ranking & Ingestion Automation

> **TEMPLATE ONLY — NOT DEPLOYED**
> Do **not** commit these workflows to \`.github/workflows/\` or provision Railway cron services until local dry-run & live snapshot QA have been approved and R2 secrets are configured.

## Jobs Overview

| Job | Recommended Schedule (UTC) | Command | Purpose |
| --- | --- | --- | --- |
| **Monthly Popularity Refresh** | \`0 3 1 * *\` (1st of each month, 03:00 UTC) | \`node catalog-builder/src/monthly_popularity_refresh.js --upload-r2\` | Refreshes all R1 external signals, recomputes v9 scores in memory while preserving 100% of v3 fields and manifest metadata, writes audit report, writes snapshots atomically, and uploads to R2. |
| **Weekly Ingest & Rank** | \`0 4 * * 1\` (Mondays, 04:00 UTC) | \`node catalog-builder/src/weekly_ingest_and_rank.js --upload-r2\` | Ingests newly released fonts, scores new entries incrementally against cached R1 signals, updates snapshots atomically, and uploads to R2. *(Script planned for future phase.)* |

## Required Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| \`R2_ACCOUNT_ID\` | Yes (with \`--upload-r2\`) | Cloudflare account ID used to build \`<accountId>.r2.cloudflarestorage.com\`. |
| \`R2_ACCESS_KEY_ID\` | Yes (with \`--upload-r2\`) | R2 S3-compatible access key with PUT/HEAD access to the target bucket. |
| \`R2_SECRET_ACCESS_KEY\` | Yes (with \`--upload-r2\`) | R2 S3-compatible secret key. |
| \`R2_BUCKET\` | Yes (with \`--upload-r2\`) | Target Cloudflare R2 bucket name. |
| \`R2_PREFIX\` | Optional | Key prefix inside the bucket (defaults to \`snapshots/v8\` in \`upload_to_r2.js\`). |

Optional tuning:
- \`R2_CONCURRENCY\` (defaults to \`16\`, range \`1..32\`).

## CLI Flags (\`monthly_popularity_refresh.js\`)

- \`--skip-collect\` — Skip live R1 signal collection and reuse cached JSON under \`vault_snapshots/ranking_signals/\`.
- \`--dry-run\` — Compute scores, verify v3 field preservation, and write \`docs/ranking/RANKING_AUDIT_REPORT.md\` without modifying \`catalog_master.json.gz\`, \`popularity_and_packs.json.gz\`, or \`manifest.json\`.
- \`--upload-r2\` — After atomic local writes succeed (ignored in \`--dry-run\`), invoke \`node catalog-builder/src/upload_to_r2.js\`, which uploads data files first and \`manifest.json\` strictly last.

## Exit Codes

| Code | Meaning |
| ---: | --- |
| \`0\` | Completed successfully (all v3 preservation checks passed, snapshots written/uploaded if live). |
| \`1\` | Fatal error, collector failure, v3 field preservation assertion failure, or R2 upload error. |

## GitHub Actions Template (NOT DEPLOYED)

\`\`\`yaml
name: Monthly Popularity Refresh

on:
  schedule:
    - cron: "0 3 1 * *"
  workflow_dispatch:
    inputs:
      dry_run:
        description: "Run in dry-run mode (no snapshot writes or R2 upload)"
        type: boolean
        default: true

jobs:
  refresh-popularity:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    env:
      R2_ACCOUNT_ID: \${{ secrets.R2_ACCOUNT_ID }}
      R2_ACCESS_KEY_ID: \${{ secrets.R2_ACCESS_KEY_ID }}
      R2_SECRET_ACCESS_KEY: \${{ secrets.R2_SECRET_ACCESS_KEY }}
      R2_BUCKET: \${{ secrets.R2_BUCKET }}
      R2_PREFIX: \${{ secrets.R2_PREFIX }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Run monthly popularity refresh
        run: |
          if [ "\${{ inputs.dry_run }}" = "true" ]; then
            node catalog-builder/src/monthly_popularity_refresh.js --dry-run
          else
            node catalog-builder/src/monthly_popularity_refresh.js --upload-r2
          fi
      - name: Upload audit report artifact
        uses: actions/upload-artifact@v4
        with:
          name: ranking-audit-report
          path: docs/ranking/RANKING_AUDIT_REPORT.md
\`\`\`

### Weekly Ingest & Rank (GitHub Actions Template — NOT DEPLOYED)

\`\`\`yaml
name: Weekly Ingest and Rank

on:
  schedule:
    - cron: "0 4 * * 1"
  workflow_dispatch:

jobs:
  weekly-ingest:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    env:
      R2_ACCOUNT_ID: \${{ secrets.R2_ACCOUNT_ID }}
      R2_ACCESS_KEY_ID: \${{ secrets.R2_ACCESS_KEY_ID }}
      R2_SECRET_ACCESS_KEY: \${{ secrets.R2_SECRET_ACCESS_KEY }}
      R2_BUCKET: \${{ secrets.R2_BUCKET }}
      R2_PREFIX: \${{ secrets.R2_PREFIX }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Run weekly ingest and incremental ranking
        run: node catalog-builder/src/weekly_ingest_and_rank.js --upload-r2
\`\`\`

## Railway Cron Template (NOT DEPLOYED)

1. **Service: \`fontssync-monthly-rank\`**
   - **Cron schedule:** \`0 3 1 * *\`
   - **Start command:** \`node catalog-builder/src/monthly_popularity_refresh.js --upload-r2\`
   - **Env vars:** \`R2_ACCOUNT_ID\`, \`R2_ACCESS_KEY_ID\`, \`R2_SECRET_ACCESS_KEY\`, \`R2_BUCKET\`, \`R2_PREFIX\`
   - **Restart policy:** \`Never\` (alert on non-zero exit code)

2. **Service: \`fontssync-weekly-ingest\`**
   - **Cron schedule:** \`0 4 * * 1\`
   - **Start command:** \`node catalog-builder/src/weekly_ingest_and_rank.js --upload-r2\`
   - **Env vars:** \`R2_ACCOUNT_ID\`, \`R2_ACCESS_KEY_ID\`, \`R2_SECRET_ACCESS_KEY\`, \`R2_BUCKET\`, \`R2_PREFIX\`
   - **Restart policy:** \`Never\`

## Rollback Procedure

Because \`upload_to_r2.js\` publishes \`manifest.json\` strictly **last** and local writers use atomic \`.tmp\` + rename:

1. **Before switching live**, retain a backup copy of the previous \`vault_snapshots/catalog_master.json.gz\`, \`vault_snapshots/popularity_and_packs.json.gz\`, and \`vault_snapshots/manifest.json\` (or enable Cloudflare R2 object versioning / versioned prefixes such as \`snapshots/v8-YYYYMMDD\`).
2. **If a bad snapshot is published locally:** restore the backed-up \`catalog_master.json.gz\`, \`popularity_and_packs.json.gz\`, and \`manifest.json\`, verify checksums match \`manifest.json\`, and re-run \`node catalog-builder/src/monthly_popularity_refresh.js --skip-collect --dry-run\` to inspect the audit report.
3. **If a bad snapshot is published to R2:** restore the previous object versions in R2 (or upload the backed-up files via \`node catalog-builder/src/upload_to_r2.js --force\`), keeping \`manifest.json\` published strictly last so clients atomically revert on their next manifest check.
4. **If v3 field preservation fails (exit code \`1\`):** no snapshot files are written; inspect the error message listing the mismatched field counts and fix the patch logic before retrying.
`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.dryRun ? "dry-run" : "live";
  const nowIso = new Date().toISOString();

  console.log(`[monthly_popularity_refresh] Starting (${mode}, skipCollect=${args.skipCollect}, pullR2=${args.pullR2}, uploadR2=${args.uploadR2})`);

  const hasR2Env = Boolean(
    process.env.R2_ACCOUNT_ID &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY &&
      process.env.R2_BUCKET
  );
  if (args.pullR2 || (!fs.existsSync(CATALOG_PATH) && hasR2Env)) {
    console.log("[monthly_popularity_refresh] Pulling latest snapshot & state from Cloudflare R2...");
    const pullRes = await pullSnapshotFromR2(SNAPSHOT_DIR);
    console.log(
      `[monthly_popularity_refresh] R2 pull complete (snapshotId=${pullRes.snapshotId}, downloaded=${pullRes.downloaded.length}, skipped=${pullRes.skipped.length}, state=${pullRes.pulledState.length})`
    );
  }

  // 1. Signal collection
  if (!args.skipCollect) {
    console.log("[monthly_popularity_refresh] Collecting R1 signals...");
    const summary = await collectAllSignals();
    console.log(
      `[monthly_popularity_refresh] Signals collected: ${summary.totalEntries} entries, ${summary.totalRequests} requests, ${summary.total429} HTTP 429s, ${summary.totalElapsedSec}s`
    );
    if (!summary.ok) {
      const failed = summary.results.filter((r) => r.status === "error");
      throw new Error(
        `Signal collection failed for: ${failed.map((f) => `${f.name} (${f.error})`).join(", ")}`
      );
    }
  } else {
    console.log("[monthly_popularity_refresh] Skipping signal collection (--skip-collect).");
  }

  // 2. Load catalog_master.json.gz, manifest.json, and baseline_audit.json
  if (!fs.existsSync(CATALOG_PATH)) {
    throw new Error(`Missing catalog snapshot: ${CATALOG_PATH}`);
  }
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error(`Missing manifest: ${MANIFEST_PATH}`);
  }

  const rawCatalog = readJsonGz(CATALOG_PATH);
  const isEnvelope = !Array.isArray(rawCatalog) && Array.isArray(rawCatalog?.fonts);
  const rawFonts = isEnvelope ? rawCatalog.fonts : rawCatalog;
  if (!Array.isArray(rawFonts) || rawFonts.length === 0) {
    throw new Error("Loaded catalog_master.json.gz contains no fonts.");
  }

  const prevManifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const baseline = fs.existsSync(BASELINE_PATH)
    ? JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"))
    : null;

  // 3. Snapshot pre-patch v3 field presence counts and pre-patch zero-score stats
  const preV3 = countV3Fields(rawFonts);
  const zeroBefore = computeZeroScoreStats(rawFonts);

  // 4. Load cached ranking signals
  const cachedSignals = loadCachedRankingSignals();
  const hasAnySignal = Object.values(cachedSignals).some(Boolean);
  if (!hasAnySignal) {
    throw new Error("No cached ranking signals found under vault_snapshots/ranking_signals/.");
  }

  // 5. Shallow-clone each font object and patch ONLY popularity via buildPopularityAndPacks
  const patchedFonts = rawFonts.map((f) => ({ ...f }));
  const popularityAndPacks = buildPopularityAndPacks({
    canonicalFonts: patchedFonts,
    signals: cachedSignals,
    builderDir: BUILDER_DIR,
    nowIso,
  });
  const rankingMeta = popularityAndPacks.rankingMeta;

  // 6. Verify 100% v3 field preservation (throw & exit 1 if ANY field changed)
  const postV3 = countV3Fields(patchedFonts);
  assertV3Preserved(preV3, postV3);
  console.log(`[monthly_popularity_refresh] v3 field preservation PASSED (${V3_FIELDS.length}/${V3_FIELDS.length} fields identical).`);

  const zeroAfter = computeZeroScoreStats(patchedFonts);
  const qa = runPage1AndShelfQa({ fonts: patchedFonts, popularityAndPacks });

  // 7. Generate docs/ranking/RANKING_AUDIT_REPORT.md
  ensureDir(RANKING_DOCS_DIR);
  const reportMd = buildAuditReport({
    nowIso,
    mode,
    rankingMeta,
    cachedSignals,
    baseline,
    zeroBefore,
    zeroAfter,
    preV3,
    postV3,
    patchedFonts,
    popularityAndPacks,
    qa,
  });
  writeFileAtomic(REPORT_PATH, reportMd);
  console.log(`[monthly_popularity_refresh] Wrote report: ${REPORT_PATH}`);

  // 8. Generate docs/ranking/CLOUD_SCHEDULES_TEMPLATE.md
  writeFileAtomic(TEMPLATE_PATH, buildCloudSchedulesTemplate());
  console.log(`[monthly_popularity_refresh] Wrote template: ${TEMPLATE_PATH}`);

  // 9. Atomic writes when NOT --dry-run
  if (!args.dryRun) {
    const outCatalog = isEnvelope
      ? {
          ...rawCatalog,
          generatedAt: nowIso,
          totalFonts: patchedFonts.length,
          fonts: patchedFonts,
        }
      : patchedFonts;

    const catalogMeta = writeJsonGzAtomic(CATALOG_PATH, outCatalog);
    const popPacksMeta = writeJsonGzAtomic(POP_PACKS_PATH, popularityAndPacks);

    const prevFiles = prevManifest.files || {};
    const prevCatalogFile =
      prevFiles.catalogMaster && typeof prevFiles.catalogMaster === "object"
        ? prevFiles.catalogMaster
        : {};
    const prevCounts = prevManifest.counts || {};
    const prevChecksums = prevManifest.checksums || {};

    const nextFiles = {
      ...prevFiles,
      catalogMaster: {
        ...prevCatalogFile,
        file: catalogMeta.file,
        bytes: catalogMeta.bytes,
        rawBytes: catalogMeta.rawBytes,
        sha256: catalogMeta.sha256,
      },
      popularityAndPacks: {
        file: popPacksMeta.file,
        bytes: popPacksMeta.bytes,
        rawBytes: popPacksMeta.rawBytes,
        sha256: popPacksMeta.sha256,
      },
    };
    const nextChecksums = {
      ...prevChecksums,
      "catalog_master.json.gz": catalogMeta.sha256,
      "popularity_and_packs.json.gz": popPacksMeta.sha256,
    };

    const pairingsGraphPath = path.join(SNAPSHOT_DIR, "pairings_graph.json.gz");
    if (fs.existsSync(pairingsGraphPath)) {
      const pgBuf = fs.readFileSync(pairingsGraphPath);
      const pgSha = require("crypto").createHash("sha256").update(pgBuf).digest("hex");
      nextFiles.pairingsGraph = {
        ...(prevFiles.pairingsGraph && typeof prevFiles.pairingsGraph === "object" ? prevFiles.pairingsGraph : {}),
        file: "pairings_graph.json.gz",
        bytes: pgBuf.length,
        sha256: pgSha,
      };
      nextChecksums["pairings_graph.json.gz"] = pgSha;
    }

    const nextManifest = {
      ...prevManifest,
      snapshotId: makeSnapshotId(nowIso),
      generatedAt: nowIso,
      counts: {
        ...prevCounts,
        canonicalFonts: patchedFonts.length,
        arabicFonts: patchedFonts.filter((f) => isArabicCatalogFont(f)).length,
        packs: Array.isArray(popularityAndPacks.packs) ? popularityAndPacks.packs.length : prevCounts.packs,
      },
      files: nextFiles,
      checksums: nextChecksums,
    };

    writeFileAtomic(MANIFEST_PATH, JSON.stringify(nextManifest, null, 2));
    console.log(`[monthly_popularity_refresh] Atomically updated catalog_master.json.gz, popularity_and_packs.json.gz, and manifest.json.`);

    if (args.uploadR2) {
      console.log("[monthly_popularity_refresh] Uploading snapshot & ranking signals state to Cloudflare R2...");
      const upRes = await uploadSnapshotDirToR2(SNAPSHOT_DIR);
      console.log(`[monthly_popularity_refresh] R2 snapshot uploaded: ${upRes.uploaded} uploaded, ${upRes.skipped} skipped`);
      const stRes = await uploadStateFilesToR2(SNAPSHOT_DIR);
      console.log(`[monthly_popularity_refresh] R2 state uploaded: ${stRes.uploadedStateFiles} files`);
    }
  } else {
    console.log("[monthly_popularity_refresh] --dry-run active: vault_snapshots NOT modified.");
  }

  // Console QA summary
  console.log("\n=== Phase R3 Summary ===");
  console.log(`Mode: ${mode} | Adaptive Window: ${rankingMeta.adaptiveWindowMonths}m | Trending Qualified: ${rankingMeta.trendingQualifiedCount}`);
  console.log(`Zero-score: all ${zeroAfter.all.pct}% | nonArabic ${zeroAfter.nonArabic.pct}% | arabic ${zeroAfter.arabic.pct}%`);
  console.log(
    `Page 1 QA: arabicInTop48=${qa.arabicInTop48Count}, unverified1W=${qa.unverifiedOneWeightInTop48Count}, brokenOrSymbol=${qa.brokenOrSymbolInTop48Count}, recentTrending(>=2022,>=50)=${qa.recentTrendingInTop48Count}/48, allShelvesPass=${qa.allShelvesPass}`
  );
  console.log(`Strict QA: ${qa.strictPass ? "PASS" : "FAIL"}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("[monthly_popularity_refresh] ERROR:", err?.message || err);
    process.exit(1);
  });
}

module.exports = {
  V3_FIELDS,
  countV3Fields,
  assertV3Preserved,
  runPage1AndShelfQa,
  buildAuditReport,
  buildCloudSchedulesTemplate,
};
