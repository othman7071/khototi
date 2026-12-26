"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const {
  buildCatalogMatchIndex,
  computeIdentityConfidence,
  matchSignalToFonts,
  isArabicCatalogFont,
} = require("./disambiguate");
const {
  loadCachedRankingSignals,
  computeCompositePopularity,
  buildPopularityAndPacks,
  scoreSingleFontIncremental,
  buildLatinIconLookup,
} = require("../popularity");

const ROOT_DIR = path.resolve(__dirname, "..", "..", "..");
const CATALOG_PATH = path.join(ROOT_DIR, "vault_snapshots", "catalog_master.json.gz");
const SIGNALS_DIR = path.join(ROOT_DIR, "vault_snapshots", "ranking_signals");
const BUILDER_DIR = path.join(ROOT_DIR, "catalog-builder");

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(`      ${err.message}`);
  }
}

function loadCatalogFonts() {
  const buf = fs.readFileSync(CATALOG_PATH);
  const parsed = JSON.parse(zlib.gunzipSync(buf).toString("utf8"));
  return parsed.fonts || [];
}

function run() {
  console.log("Loading catalog and cached R1 signals...");
  const t0 = Date.now();
  const realFonts = loadCatalogFonts();
  const cachedSignals = loadCachedRankingSignals(SIGNALS_DIR);
  console.log(
    `Loaded ${realFonts.length} fonts in ${Date.now() - t0}ms | signals: ` +
      `web=${cachedSignals.webUsage?.entries?.length || 0}, ` +
      `design=${cachedSignals.designLists?.entries?.length || 0}, ` +
      `cultural=${cachedSignals.culturalNoise?.entries?.length || 0}, ` +
      `arabic=${cachedSignals.arabicSignals?.entries?.length || 0}`
  );

  // Clone lightly for non-destructive testing
  const fonts = realFonts.map((f) => ({ ...f, popularity: f.popularity ? { ...f.popularity } : undefined }));
  const index = buildCatalogMatchIndex(fonts);

  console.log("\n--- Unit & Disambiguation Tests ---");

  // 1. "Circular" and "LL Circular" match Circular Std (NOT Flow Circular)
  check('1a. "Circular" matches Circular Std (not Flow Circular)', () => {
    const res = matchSignalToFonts(
      { name: "Circular", slug: "circular", category: "Sans Serif", isArabic: false },
      index
    );
    const ids = res.assignments.map((a) => a.canonicalId);
    assert.ok(ids.includes("circular-std"), `Expected circular-std, got: ${JSON.stringify(ids)}`);
    assert.ok(!ids.includes("flow-circular"), `Flow Circular must NOT match "Circular"`);
    assert.strictEqual(res.assignments[0].canonicalId, "circular-std");
  });

  check('1b. "LL Circular" matches Circular Std (not Flow Circular)', () => {
    const res = matchSignalToFonts(
      { name: "LL Circular", slug: "ll-circular", category: null, isArabic: false },
      index
    );
    const ids = res.assignments.map((a) => a.canonicalId);
    assert.ok(ids.includes("circular-std"), `Expected circular-std, got: ${JSON.stringify(ids)}`);
    assert.ok(!ids.includes("flow-circular"), `Flow Circular must NOT match "LL Circular"`);
    assert.strictEqual(res.assignments[0].canonicalId, "circular-std");
  });

  // 2. "Cairo" matches Cairo (NOT Cairo stories and tales or Cairo Play)
  check('2. "Cairo" matches Cairo (not Cairo stories and tales / Cairo Play)', () => {
    const res = matchSignalToFonts(
      { name: "Cairo", slug: "cairo", category: "Sans Serif", isArabic: true },
      index
    );
    const ids = res.assignments.map((a) => a.canonicalId);
    assert.ok(ids.includes("cairo"), `Expected cairo, got: ${JSON.stringify(ids)}`);
    assert.ok(!ids.includes("cairo-stories-and-tales"), "Cairo stories and tales must NOT match");
    assert.ok(!ids.includes("cairo-play"), "Cairo Play must NOT match");
    assert.strictEqual(res.assignments[0].canonicalId, "cairo");
  });

  // 3. "Alexandria" matches Alexandria (NOT Alexandrian or Alexandria Whitehouse Font)
  check('3. "Alexandria" matches Alexandria (not Alexandrian / Alexandria Whitehouse Font)', () => {
    const res = matchSignalToFonts(
      { name: "Alexandria", slug: "alexandria", category: "Sans Serif", isArabic: true },
      index
    );
    const ids = res.assignments.map((a) => a.canonicalId);
    assert.ok(ids.includes("alexandria"), `Expected alexandria, got: ${JSON.stringify(ids)}`);
    assert.ok(!ids.includes("alexandrian"), "Alexandrian must NOT match");
    assert.ok(!ids.includes("alexandria-whitehouse"), "Alexandria Whitehouse Font must NOT match");
    assert.strictEqual(res.assignments[0].canonicalId, "alexandria");
  });

  // 3b. "Proxima Nova" matches Proxima Nova (NOT Proxima Nova Alt or Proxima Nova Soft)
  check('3b. "Proxima Nova" matches Proxima Nova (not Alt / Soft)', () => {
    const res = matchSignalToFonts(
      { name: "Proxima Nova", slug: "proxima-nova", category: "Sans Serif", isArabic: false },
      index
    );
    const ids = res.assignments.map((a) => a.canonicalId);
    assert.ok(ids.includes("proxima-nova"), `Expected proxima-nova, got: ${JSON.stringify(ids)}`);
    assert.ok(!ids.includes("proxima-nova-alt"), "Proxima Nova Alt must NOT match");
    assert.ok(!ids.includes("proxima-nova-soft"), "Proxima Nova Soft must NOT match");
    assert.strictEqual(res.assignments[0].canonicalId, "proxima-nova");
  });

  // 4. Synthetic 1-weight knockoffs receive 0 external signal and lose decisively to real families
  check("4. Synthetic 1-weight knockoffs get 0 external signal", () => {
    const knockoffSpecs = [
      { name: "Helvetica", slug: "helvetica", category: "Sans Serif", isArabic: false, realId: "helvetica" },
      { name: "Gotham", slug: "gotham", category: "Sans Serif", isArabic: false, realId: "gotham" },
      { name: "Proxima Nova", slug: "proxima-nova", category: "Sans Serif", isArabic: false, realId: "proxima-nova" },
      { name: "Spotify Mix", slug: "spotify-mix", category: "Sans Serif", isArabic: false, realId: "spotify-mix" },
      { name: "Satoshi", slug: "satoshi", category: "Sans Serif", isArabic: false, realId: "satoshi" },
      { name: "Cairo", slug: "cairo", category: "Sans Serif", isArabic: true, realId: "cairo" },
    ];

    const knockoffs = knockoffSpecs.map((k, i) => ({
      canonicalId: `knockoff-${k.slug}-${i}`,
      slug: `${k.slug}-knockoff-${i}`,
      family: k.name,
      foundry: "Unknown",
      stylesCount: 1,
      isVariable: false,
      categories: ["Sans Serif"],
      scripts: k.isArabic ? ["Arabic", "Latin"] : ["Latin"],
      features: [],
      mirrors: [{ source: "vk_topic" }],
    }));

    const combinedIndex = buildCatalogMatchIndex([...fonts, ...knockoffs]);
    for (let i = 0; i < knockoffSpecs.length; i++) {
      const spec = knockoffSpecs[i];
      const kf = knockoffs[i];
      const res = matchSignalToFonts(
        { name: spec.name, slug: spec.slug, category: spec.category, isArabic: spec.isArabic },
        combinedIndex
      );
      const assignedIds = res.assignments.map((a) => a.canonicalId);
      assert.ok(
        !assignedIds.includes(kf.canonicalId),
        `Knockoff ${kf.canonicalId} must NOT receive signal! Assigned: ${JSON.stringify(assignedIds)}`
      );
      assert.strictEqual(
        res.assignments[0]?.canonicalId,
        spec.realId,
        `Real ${spec.realId} must win over knockoff, got ${res.assignments[0]?.canonicalId}`
      );
    }
  });

  // 5. Arabic-only signals are hard-rejected on Latin-only fonts
  check("5. Arabic-only signals hard-rejected on Latin-only fonts", () => {
    const latinFont = {
      canonicalId: "test-latin-inter",
      slug: "inter",
      family: "Inter",
      foundry: "Rasmus Andersson",
      stylesCount: 18,
      isVariable: true,
      categories: ["Sans Serif"],
      scripts: ["Latin"],
      features: ["kern", "liga", "calt"],
      mirrors: [{ source: "google_fonts" }],
    };
    const c1 = computeIdentityConfidence(latinFont, {
      name: "Inter",
      slug: "inter",
      category: "Sans Serif",
      isArabic: true,
    });
    assert.strictEqual(c1, null, "isArabic=true must hard-reject Latin-only font");

    const c2 = computeIdentityConfidence(latinFont, {
      name: "Inter",
      slug: "inter",
      sourceBucket: "arabic_signals",
      isArabic: false,
    });
    assert.strictEqual(c2, null, "strictly Arabic portal signal must hard-reject Latin-only font");
  });

  // 6. Incompatible category candidates receive -35 penalty
  check("6. Incompatible category candidates receive -35 penalty", () => {
    const baseFont = {
      canonicalId: "cat-test",
      slug: "cat-test",
      family: "TestName",
      foundry: "",
      stylesCount: 4,
      isVariable: false,
      scripts: ["Latin"],
      features: [],
      mirrors: [{ source: "fontshub" }],
    };
    const sansScore = computeIdentityConfidence(
      { ...baseFont, categories: ["Sans Serif"] },
      { name: "TestName", slug: "cat-test", category: "Sans Serif", isArabic: false },
      "exact"
    );
    const scriptScore = computeIdentityConfidence(
      { ...baseFont, categories: ["Script"] },
      { name: "TestName", slug: "cat-test", category: "Sans Serif", isArabic: false },
      "exact"
    );
    const symbolScore = computeIdentityConfidence(
      { ...baseFont, categories: ["Symbol & Icon"] },
      { name: "TestName", slug: "cat-test", category: "Sans Serif", isArabic: false },
      "exact"
    );
    // Compatible (+20) vs Incompatible (-35) => exact delta of 55 pts (unless clamped at 0)
    assert.strictEqual(sansScore - scriptScore, 55, `Expected +20 vs -35 delta (55), got ${sansScore} - ${scriptScore}`);
    assert.strictEqual(sansScore - symbolScore, 55, `Expected +20 vs -35 delta (55), got ${sansScore} - ${symbolScore}`);
  });

  // 6b. Latin-only signal hitting Arabic-only font gets -25 penalty
  check("6b. Latin-only signal hitting Arabic-only font gets -25 penalty", () => {
    const base = {
      canonicalId: "script-test",
      slug: "script-test",
      family: "ScriptName",
      foundry: "",
      stylesCount: 8,
      isVariable: false,
      categories: ["Sans Serif"],
      features: ["kern"],
      mirrors: [{ source: "fontshub" }],
    };
    const latinScore = computeIdentityConfidence(
      { ...base, scripts: ["Latin"] },
      { name: "ScriptName", slug: "script-test", category: "Sans Serif", isArabic: false },
      "exact"
    );
    const arOnlyScore = computeIdentityConfidence(
      { ...base, scripts: ["Arabic"] },
      { name: "ScriptName", slug: "script-test", category: "Sans Serif", isArabic: false },
      "exact"
    );
    // +15 vs -25 => 40 pt difference
    assert.strictEqual(latinScore - arOnlyScore, 40, `Expected +15 vs -25 delta (40), got ${latinScore} - ${arOnlyScore}`);
  });

  // 7. Foundry-agnostic test: complete multi-weight unknown-foundry font passes >= 45
  check("7. Foundry-agnostic complete unknown-foundry font passes >= 45", () => {
    const unknownFoundryFont = {
      canonicalId: "mystery-sans",
      slug: "mystery-sans",
      family: "Mystery Sans",
      foundry: "",
      stylesCount: 8,
      isVariable: false,
      categories: ["Sans Serif"],
      scripts: ["Latin"],
      features: ["kern", "liga", "dlig"],
      mirrors: [{ source: "fontshub" }],
    };
    const conf = computeIdentityConfidence(
      unknownFoundryFont,
      { name: "Mystery Sans", slug: "mystery-sans", category: "Sans Serif", foundry: "Some Famous Studio", isArabic: false },
      "exact"
    );
    assert.ok(conf >= 45, `Expected confidence >= 45 without foundry overlap, got ${conf}`);
  });

  // Full scoring run via buildPopularityAndPacks
  console.log("\n--- Running Full v9 Scoring Pipeline ---");
  const t1 = Date.now();
  const packResult = buildPopularityAndPacks({
    canonicalFonts: fonts,
    signals: cachedSignals,
    builderDir: BUILDER_DIR,
    nowIso: "2026-12-26T12:00:00.000Z",
  });
  console.log(`Scored ${fonts.length} fonts in ${Date.now() - t1}ms`);

  const meta = packResult.rankingMeta;
  console.log("\nRanking Meta:", JSON.stringify({
    adaptiveWindowMonths: meta.adaptiveWindowMonths,
    trendingQualifiedCount: meta.trendingQualifiedCount,
    nonArabicCount: meta.nonArabicCount,
    arabicCount: meta.arabicCount,
    zeroScoreBeforeCount: meta.zeroScoreBeforeCount,
    zeroScoreAfterCount: meta.zeroScoreAfterCount,
    zeroScoreAfterPct: meta.zeroScoreAfterPct,
    disambiguation: {
      totalSignals: meta.disambiguation.totalSignals,
      matchedSignals: meta.disambiguation.matchedSignals,
      unmatchedSignals: meta.disambiguation.unmatchedSignals,
      arabicHardRejected: meta.disambiguation.arabicHardRejected,
      knockoffsBlocked: meta.disambiguation.knockoffsBlocked,
      bySource: meta.disambiguation.bySource,
    },
  }, null, 2));

  // 8. Benchmark table for all 17 benchmarks
  const benchmarkIds = [
    ["Inter", "inter"],
    ["Helvetica", "helvetica"],
    ["Gotham", "gotham"],
    ["Circular Std", "circular-std"],
    ["Proxima Nova", "proxima-nova"],
    ["Futura", "futura"],
    ["Spotify Mix", "spotify-mix"],
    ["Satoshi", "satoshi"],
    ["Clash Display", "clash-display"],
    ["Geist", "geist"],
    ["Bricolage Grotesque", "bricolage-grotesque"],
    ["Cairo", "cairo"],
    ["Alexandria", "alexandria"],
    ["IBM Plex Sans Arabic", "ibm-plex-sans-arabic"],
    ["Lama Sans", "lama-sans"],
    ["Somar Sans", "somar-sans"],
    ["Proxima Nova Arabic", "proxima-nova-arabic"],
  ];

  const byId = new Map(fonts.map((f) => [f.canonicalId, f]));
  console.log("\n=== 17 BENCHMARK SCORES ===");
  console.log(
    "Font".padEnd(22) +
      "score".padStart(6) +
      "trend".padStart(6) +
      "feat".padStart(6) +
      "arSc".padStart(6) +
      "arTr".padStart(6) +
      "arFt".padStart(6) +
      "rkAll".padStart(7) +
      "rkAr".padStart(6) +
      "sigs".padStart(6) +
      "year".padStart(6)
  );
  console.log("-".repeat(83));
  for (const [label, id] of benchmarkIds) {
    const f = byId.get(id);
    if (!f) {
      console.log(`${label.padEnd(22)} (NOT FOUND: ${id})`);
      continue;
    }
    const p = f.popularity;
    console.log(
      label.padEnd(22) +
        String(p.score).padStart(6) +
        String(p.trendingScore).padStart(6) +
        String(p.featuredScore).padStart(6) +
        String(p.arabicScore).padStart(6) +
        String(p.arabicTrendingScore).padStart(6) +
        String(p.arabicFeaturedScore).padStart(6) +
        String(p.rankOverall ?? "-").padStart(7) +
        String(p.rankArabic ?? "-").padStart(6) +
        String(p.signalCount).padStart(6) +
        String(p.releaseYear ?? "-").padStart(6)
    );
  }

  // 9. Verify required >= 75 scores for the 10 key Latin benchmarks
  const mustPass75 = [
    "circular-std",
    "helvetica",
    "gotham",
    "proxima-nova",
    "satoshi",
    "clash-display",
    "geist",
    "bricolage-grotesque",
    "inter",
    "futura",
  ];
  check("9. All 10 key Latin benchmarks score >= 75", () => {
    const failures = [];
    for (const id of mustPass75) {
      const f = byId.get(id);
      if (!f || f.popularity.score < 75) {
        failures.push(`${id}=${f ? f.popularity.score : "MISSING"}`);
      }
    }
    assert.strictEqual(failures.length, 0, `Benchmarks below 75: ${failures.join(", ")}`);
  });

  // 10. Verify strict shelf separation
  check("10. Strict Arabic/Non-Arabic shelf separation", () => {
    const globalShelves = [
      "popularOverall",
      "trendingGlobal",
      "sansSerif",
      "displayHeadlines",
      "serifEditorial",
      "variableFonts",
    ];
    for (const sName of globalShelves) {
      const ids = packResult.shelves[sName] || [];
      assert.ok(ids.length > 0, `Shelf ${sName} should not be empty`);
      for (const id of ids) {
        const f = byId.get(id);
        assert.ok(f && !isArabicCatalogFont(f), `Arabic font ${id} leaked into global shelf ${sName}`);
      }
    }

    const arShelves = ["popularArabic", "trendingArabic"];
    for (const sName of arShelves) {
      const ids = packResult.shelves[sName] || [];
      assert.ok(ids.length > 0, `Shelf ${sName} should not be empty`);
      for (const id of ids) {
        const f = byId.get(id);
        assert.ok(f && isArabicCatalogFont(f), `Non-Arabic font ${id} leaked into Arabic shelf ${sName}`);
      }
    }
  });

  // 11. Verify scoreSingleFontIncremental
  check("11. scoreSingleFontIncremental (high-craft new font + 1-weight junk cap <= 40)", () => {
    const latinIconByKey = buildLatinIconLookup(fonts);
    const highCraftNew = {
      canonicalId: "brand-new-pro",
      slug: "brand-new-pro",
      family: "Brand New Pro",
      foundry: "Indie Lab",
      stylesCount: 18,
      isVariable: true,
      hasItalic: true,
      weightMin: 100,
      weightMax: 900,
      previewWoff2: "previews/brand-new.woff2",
      features: ["kern", "liga", "dlig", "calt"],
      categories: ["Sans Serif"],
      scripts: ["Latin"],
      mirrors: [{ source: "fontshub" }, { source: "fontshare" }, { source: "google_fonts" }],
      firstSeenAt: "2026-12-20T00:00:00.000Z",
    };
    const junkNew = {
      canonicalId: "random-junk-one",
      slug: "random-junk-one",
      family: "Random Junk One ZZZ",
      foundry: "Unknown",
      stylesCount: 1,
      isVariable: false,
      categories: ["Display"],
      scripts: ["Latin"],
      features: [],
      mirrors: [{ source: "vk_topic" }],
      firstSeenAt: "2026-12-20T00:00:00.000Z",
    };

    const hcPop = scoreSingleFontIncremental({
      font: highCraftNew,
      cachedSignals,
      nowIso: "2026-12-26T12:00:00.000Z",
      existingIconByKey: latinIconByKey,
    });
    const junkPop = scoreSingleFontIncremental({
      font: junkNew,
      cachedSignals,
      nowIso: "2026-12-26T12:00:00.000Z",
      existingIconByKey: latinIconByKey,
    });

    assert.ok(hcPop.score > junkPop.score, `High-craft (${hcPop.score}) must beat junk (${junkPop.score})`);
    assert.ok(junkPop.trendingScore <= 35, `1-weight junk trendingScore must be <= 35, got ${junkPop.trendingScore}`);
    assert.ok(junkPop.featuredScore <= 40, `1-weight junk featuredScore must be <= 40, got ${junkPop.featuredScore}`);
    assert.ok(hcPop.badges.includes("New"), "High-craft recent font should get New badge");
    console.log(
      `      incremental highCraft=${JSON.stringify({ score: hcPop.score, trend: hcPop.trendingScore, feat: hcPop.featuredScore, badges: hcPop.badges })}`
    );
    console.log(
      `      incremental junk=${JSON.stringify({ score: junkPop.score, trend: junkPop.trendingScore, feat: junkPop.featuredScore, badges: junkPop.badges })}`
    );
  });

  // Page 1 preview: top 20 non-Arabic by featuredScore
  console.log("\n=== PAGE 1 PREVIEW: TOP 20 NON-ARABIC BY featuredScore ===");
  const top20 = packResult.shelves.trendingGlobal.slice(0, 20);
  top20.forEach((id, i) => {
    const f = byId.get(id);
    const p = f.popularity;
    console.log(
      `${String(i + 1).padStart(2)}. ${f.family.padEnd(26)} feat=${String(p.featuredScore).padStart(2)} tr=${String(p.trendingScore).padStart(2)} sc=${String(p.score).padStart(2)} sig=${String(p.signalCount).padStart(2)} st=${String(f.stylesCount).padStart(2)} var=${f.isVariable ? "Y" : "N"} yr=${p.releaseYear ?? "-"}`
    );
  });

  // Top 10 Arabic preview
  console.log("\n=== TOP 10 ARABIC BY arabicScore ===");
  packResult.shelves.popularArabic.slice(0, 10).forEach((id, i) => {
    const f = byId.get(id);
    const p = f.popularity;
    console.log(
      `${String(i + 1).padStart(2)}. ${f.family.padEnd(26)} arSc=${String(p.arabicScore).padStart(2)} arTr=${String(p.arabicTrendingScore).padStart(2)} arFt=${String(p.arabicFeaturedScore).padStart(2)} sig=${String(p.signalCount).padStart(2)} st=${String(f.stylesCount).padStart(2)} var=${f.isVariable ? "Y" : "N"}`
    );
  });

  console.log(`\nSample collisions (${meta.disambiguation.collisionSamples.length} recorded):`);
  for (const col of meta.disambiguation.collisionSamples.slice(0, 5)) {
    console.log(
      `  [${col.source}] "${col.signalName}" -> winner=${col.winner.canonicalId}(${col.winner.confidence},${col.winner.matchType}) | ` +
        `sec=${col.secondary.map((s) => `${s.canonicalId}(${s.confidence})`).join(",") || "none"} | ` +
        `blocked=${col.blocked.map((b) => `${b.canonicalId}:${b.reason}`).join(", ")}`
    );
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run();
