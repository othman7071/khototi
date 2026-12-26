# Popularity, Trending & Weekly New-Font Ingestion Plan (v9 Ranking Overhaul)

> **Status:** Planning document for execution by a Manager Agent + Subagents.  
> **Scope:** Offline batch scripts (`catalog-builder/`) + App sort/shelf wiring (`font-vault/`).  
> **Cloud Automation Note:** Design both scripts to be cloud-cron-ready (stateless env vars, exit codes, R2 upload flag), **but do NOT deploy or enable any GitHub Actions / Railway cron schedule in this milestone** — run and verify locally first.

---

## 0. Current Baseline & Problems to Solve

Audit of `vault_snapshots/catalog_master.json.gz` (`70,023` canonical fonts) and `catalog-builder/src/popularity.js`:

- **95.7% stuck at `score = 0`:** `66,996 / 70,023` fonts have `popularity.score === 0` because `popularity.js` only scores Google Fonts (`1,961`), Fontshare (`100`), Fontsource (`2,381`), and FontSquirrel (`1,036`).
- **95.6% of Arabic fonts stuck at `0`:** `1,549 / 1,620` Arabic fonts have `score = 0`.
- **Icons buried at `0`:** `Helvetica` (rank 5,372), `Gotham` (3,097), `Circular Std` (3,862), `Proxima Nova` (3,580), `Futura` (3,641), and `Spotify Mix` (26,812) all currently have `score = 0`.
- **Hard requirements:**
  1. **Foundry-independent verification:** Do not require famous foundries or MyFonts presence to rank well, and prevent name collisions (e.g., knockoff 1-weight fonts sharing a popular font's name) from stealing scores.
  2. **Zero IP-blocking:** Never query Google/Bing search counts 70,000 times. Pull bulk lists & official public APIs (~100–300 total requests) and match inward onto the 70k catalog.
  3. **Trending-first Page 1 (especially recently released fonts):** Default Browse (`Featured`) Page 1 should lead with **trending and recently released high-craft fonts**, using an **adaptive recency window** (rolling 18–24 months, auto-widening up to 36–48 months if needed) + a quality floor so Page 1 never degrades into obscure 1-weight spam.
  4. **Strict Arabic placement rule:** Arabic fonts must **only** appear in **Top Arabic / Trending Arabic** shelves, Arabic packs, when `Language = Arabic` (or an Arabic filter) is selected, or when explicitly searched by name — **never** on the default global `Featured` Page 1.
  5. **Two-cadence pipeline:**
     - **Weekly script (`weekly_ingest_and_rank.js`):** Fetches **only new fonts** from existing catalog sources (`adapter_open_catalogs.js`, `adapter_external_tier2.js`, `fetch_vk_topic.js`, `fetch_psdly.js`, `fetch_dafontfile.js`) since the last cursor, adds them to the catalog, and **ranks only those newly added fonts** incrementally.
     - **Monthly script (`monthly_popularity_refresh.js`):** Full multi-source popularity & trending refresh across all 70k+ fonts (cloud-ready for future monthly scheduling; local manual execution for now).

---

## 1. Data Schema Contract (`popularity` object per font)

Extend each font's `popularity` object in `catalog_master.json.gz` (preserving all existing fields: `weightManifest`, `posterUrlFallback`, `previewWoff2`, `mirrors`, embeddings, and v3 metadata):

```json
{
  "score": 88,
  "trendingScore": 91,
  "featuredScore": 89,
  "arabicScore": 0,
  "arabicTrendingScore": 0,
  "arabicFeaturedScore": 0,
  "releaseYear": 2025,
  "firstSeenAt": "2026-12-26T00:00:00.000Z",
  "rankOverall": 4,
  "rankArabic": null,
  "badges": ["Trending", "New", "Popular", "Variable"],
  "signalCount": 5
}
```

### Slim Catalog Index Fields (`font-vault/src/main/snapshotSync.js` -> `app-adobe.js`)
Add short numeric keys alongside existing `p` (`score`) and `tr` (`trendingScore`):
- `fs`: `featuredScore` (0–100)
- `as`: `arabicScore` (0–100)
- `at`: `arabicTrendingScore` (0–100)
- `af`: `arabicFeaturedScore` (0–100)
- `yr`: `releaseYear` (integer or `0`)

---

## 2. Execution Phases (R0 -> R5)

### Phase R0 — Baseline Audit & Arabic Placement Spec
**Goal:** Capture baseline ranking metrics and lock the strict Arabic placement predicate before modifying any scoring logic.
- **Tasks:**
  1. Write `catalog-builder/src/ranking/audit_baseline.js` (read-only) to record current top-50 global, top-30 Arabic, zero-score percentages, and benchmark font ranks (`Inter`, `Helvetica`, `Gotham`, `Circular Std`, `Proxima Nova`, `Futura`, `Spotify Mix`, `Satoshi`, `Clash Display`, `Geist`, `Bricolage Grotesque`, `Cairo`, `Alexandria`, `IBM Plex Sans Arabic`, `Lama Sans`, `Somar Sans`, `Proxima Nova Arabic`) into `docs/ranking/baseline_audit.json`.
  2. Lock `isArabicCatalogFont(f)`: returns `true` when `(f.scripts || []).includes("Arabic")` or `(f.arabicStyles || []).length > 0`. These fonts are routed exclusively to Arabic surfaces (`popularArabic`, `trendingArabic`, Arabic packs, `Language: Arabic`, Arabic filters, and explicit text search) and excluded from default global `Featured` / `popularOverall` / `trendingGlobal`.
- **Exit Criteria:** `docs/ranking/baseline_audit.json` generated and verified.

### Phase R1 — Bulk External Signal Collectors (`catalog-builder/src/ranking/collectors/`)
**Goal:** Collect real-world web usage, design-world curation, cultural/tech buzz, and Arabic signals via bulk/public APIs and small paginated lists only (never 70k search queries). Cache each source's output in `vault_snapshots/ranking_signals/<source>.json` with `fetchedAt`, polite delays, timeouts, and graceful fallback if a source fails.
- **Collectors to build:**
  1. `collect_web_usage.js` — Google Fonts API (`popularity` + `trending` + `dateAdded`), npm/Fontsource bulk downloads API (monthly downloads + 30d-vs-90d growth for `@fontsource/*`), and optional ingestion of `vault_snapshots/ranking_signals/httparchive_fonts.json` (plus documented 1-query BigQuery SQL to refresh HTTP Archive web font usage).
  2. `collect_design_lists.js` — FontsInUse (paginated top total uses + recent 12–24m uses), Fontshare API (`isTop`, `isHot`, `isNew`, `views`), Adobe Fonts (`popular` + `newest` paginated lists), Typewolf (most-popular & trending lists), and MyFonts (`Best Sellers`, `Hot New Fonts`, `Rising Stars` — optional boost only, never required).
  3. `collect_cultural_noise.js` — Wikidata SPARQL (`instance of: typeface` `Q17451`) + Wikimedia REST Pageviews API (90d & 12m views — zero word-collision noise), GitHub open-source font repos (stars + recent releases), and Hacker News Algolia API (`hn.algolia.com/api/v1/search_by_date` for last-24m font launches).
  4. `collect_arabic_signals.js` — Top/most-downloaded/featured/newest lists from Arabic font portals (e.g., ArbFonts) + Arabic slices of Google Fonts, Adobe Fonts Arabic, and FontsInUse Arabic, with Arabic name normalization (`أ/إ/آ->ا`, `ى->ي`, `ة->ه`, strip tashkeel & `خط`/`font` prefixes).
  5. `collect_all_signals.js` — Orchestrator running all 4 collectors with `--only=<name>` and `--force` flags.
- **Exit Criteria:** `node catalog-builder/src/ranking/collect_all_signals.js` finishes cleanly in <3 minutes with zero 429/IP blocks and populated JSON files in `vault_snapshots/ranking_signals/`.

### Phase R2 — Foundry-Agnostic Disambiguation & Dual Scoring Engine
**Goal:** Map external signals onto `catalog_master.json.gz` without name collisions or foundry gating, and compute `score`, `trendingScore`, `featuredScore`, and Arabic-pool scores.
- **Files:** `catalog-builder/src/ranking/disambiguate.js`, `catalog-builder/src/popularity.js`, `catalog-builder/src/ranking/test_disambiguate.js`.
- **1. Winner-Takes-Most Disambiguator (`disambiguate.js`):**
  - Multi-key index over `catalog_master.json.gz` (`canonicalId`, `slug`, normalized family name, suffix-stripped base name).
  - Score each matching candidate's **Identity Confidence (0..100)** *without* requiring a famous foundry:
    - Exact name match (`+30`) vs suffix-stripped match (`+18`)
    - Category/classification match (`+20`; `-35` penalty if incompatible e.g. `Script` vs `Sans-Serif`)
    - Script compatibility (`+15`; hard reject if Arabic signal hits Latin-only font)
    - Family completeness (`+0..20` via `log2(stylesCount)` + `isVariable` + OpenType richness)
    - Cross-mirror consensus (`+0..10`)
    - Foundry/designer token match (`+15` bonus only — never a gate)
  - Only the highest-confidence winner `>= 45` gets the external signal; 1-weight namesakes/knockoffs get `0` (verified sub-family variants sharing foundry & category may receive `0.75x`).
- **2. Scoring Formulas (`popularity.js`):**
  - **`score` (0..100, All-Time Authority — Log-Scaled):**
    - Real Web Adoption (`0..35`) + Design-World Recognition (`0..35`) + Internal Cross-Mirror Consensus (`0..15`, now using `vk_topic`, `fontshub`, `psdly`, `dafontfile`, `fondfont`, `google_fonts`, `fontshare`, `fontsource`, `fontsquirrel`) + Craft Floor (`0..15`: `stylesCount`, `isVariable`, OpenType features, `previewWoff2`, Arabic Tashkeel/Kashida).
  - **`trendingScore` (0..100, Making Noise Right Now — Adaptive Recency Window):**
    - Recent/velocity signals (FontsInUse 12–24m uses, Google Fonts `trending` + `dateAdded`, Fontshare `isHot`/`isNew`, MyFonts `Hot New`/`Rising Stars`, Adobe `newest`, Typewolf recent, GitHub recent releases, HN Algolia 24m launches, weekly `firstSeenAt` freshness).
    - Recency decay: `0–6m = 1.00x`, `6–12m = 0.80x`, `12–24m = 0.55x`, `24–36m = 0.30x`, `>36m revival = max 0.45x`.
    - **Adaptive widening safety net:** If fewer than `80` non-Arabic fonts pass `trendingScore >= 55` AND the quality floor (`stylesCount >= 2` or `isVariable` or `signalCount >= 2`), auto-widen the high-boost window from `18m -> 30m -> 48m` so Page 1 is always rich and high-craft.
  - **`featuredScore` (0..100, Default Browse Page 1):**
    - `round(0.55 * trendingScore + 0.35 * score + 0.10 * craftFloor)`
    - Quality guard: fonts with `stylesCount === 1` AND `signalCount === 0` are capped at `featuredScore <= 40`.
  - **Arabic-Pool Normalization (`arabicScore`, `arabicTrendingScore`, `arabicFeaturedScore`, `rankArabic`):**
    - Normalized strictly within the Arabic pool (`0..100`).
  - **Strict Shelf Separation:**
    - `popularOverall` & `trendingGlobal`: non-Arabic fonts only.
    - `popularArabic` & `trendingArabic`: Arabic fonts only.
- **Exit Criteria:** `node catalog-builder/src/ranking/test_disambiguate.js` passes 100% (`Circular Std` beats `Flow Circular`; `Helvetica`, `Gotham`, `Proxima Nova`, `Spotify Mix`, `Satoshi` score >= 75; knockoffs stay low).

### Phase R3 — Monthly Full Popularity Refresh Script (`catalog-builder/src/monthly_popularity_refresh.js`)
**Goal:** One-command monthly batch script that refreshes all signals, re-ranks all 70k+ fonts while preserving all v3 metadata/posters/embeddings, and outputs a QA audit report.
- **Flags:** `--skip-collect`, `--dry-run`, `--upload-r2`.
- **Preservation Guarantee:** Only patch `f.popularity` (and `releaseYear`/`firstSeenAt` if newly discovered) on existing records in `catalog_master.json.gz`; never drop `weightManifest`, `posterUrlFallback`, `previewWoff2`, `arabicStyles`, `subStyle`, `tags`, `xHeight`, `contrast`, `visualWeight`, or `mirrors`.
- **Output Audit:** Writes `docs/ranking/RANKING_AUDIT_REPORT.md` showing before/after zero-score counts, Top 48 Default Page 1 (`Featured`), Top 30 Trending, Top 30 Popular, Top 30 Top Arabic, Top 30 Trending Arabic, and collision checks.
- **Cloud Blueprint (NOT deployed yet):** Writes `docs/ranking/CLOUD_SCHEDULES_TEMPLATE.md` documenting how to enable the monthly GitHub Actions / Railway cron later.
- **Exit Criteria:** `--dry-run` audit reviewed and verified clean (Page 1 has 0 Arabic fonts, 0 1-weight unverified junk, strong mix of trending/recent hits + modern icons), then full local write succeeds and passes `verify_snapshots.js`.

### Phase R4 — Weekly New-Font Fetcher & Incremental Ranker (`catalog-builder/src/weekly_ingest_and_rank.js`)
**Goal:** Fetch **only new fonts** posted since the last cursor across existing sources (`adapter_open_catalogs.js`, `adapter_external_tier2.js`, `fetch_vk_topic.js`, `fetch_psdly.js`, `fetch_dafontfile.js`), add them to the catalog, and **rank only those newly added fonts** incrementally.
- **Cursor State:** `vault_snapshots/weekly_ingest_state.json` tracking per-source seen slugs/URLs/IDs and `lastRunAt`.
- **Flags:** `--seed-cursor` (initializes cursor from current `catalog_master.json.gz` without re-scraping 70k fonts), `--dry-run`, `--limit=N`, `--upload-r2`.
- **Incremental Flow:**
  1. Delta-fetch new entries per source stopping at the first already-seen cursor.
  2. Deduplicate against `catalog_master.json.gz`: existing fonts only receive newly discovered mirrors; genuinely new fonts get `firstSeenAt = now`, lightweight metadata/geometry extraction, and `releaseYear`.
  3. **Incremental Ranking (New Fonts Only):** Score ONLY newly added fonts against cached `vault_snapshots/ranking_signals/*.json` + `0–6m` freshness boost (gated by the quality floor so 1-weight junk doesn't hijack Page 1) + Arabic routing (new Arabic fonts go straight to Top Arabic / Trending Arabic only). Existing fonts keep their monthly scores untouched.
  4. Recompute `rankOverall` / `rankArabic`, regenerate `popularity_and_packs.json.gz` + `manifest.json`, and save `weekly_ingest_state.json`.
- **Exit Criteria:** `--seed-cursor` succeeds, and `--dry-run --limit=20` verifies incremental ingestion & new-font-only ranking without modifying existing font scores.

### Phase R5 — App Wiring (`font-vault`) & Playwright Verification
**Goal:** Wire the new scores and strict Arabic placement rule into the desktop app and verify end-to-end.
- **`font-vault/src/main/snapshotSync.js`:** Emit `fs`, `as`, `at`, `af`, `yr` in `getSlimCatalogIndexJson()` with backward-compatible fallbacks.
- **`font-vault/src/renderer/app-adobe.js`:**
  - Hydrate `featuredScore`, `arabicScore`, `arabicTrendingScore`, `arabicFeaturedScore`, `releaseYear` in `normalizeSlimRow()` and `boot()`.
  - In `getFilteredBrowse()`:
    - When `state.language === "ALL"` and no search query (`!state.search.trim()`) and no Arabic filter (`state.arStyles.size === 0 && state.arTech.size === 0`) and not viewing an Arabic pack/foundry: exclude Arabic fonts (`!f.supports_arabic`) so Arabic fonts appear only in **Top Arabic / Trending Arabic**, Arabic packs, `Language: Arabic`, or explicit search.
    - Default `Featured` sort uses `arabicFeaturedScore` when Arabic is active, otherwise `featuredScore` (trending + recently released first).
    - `Popular` / `Trending` / `Newest` sorts use Arabic-pool scores when Arabic is active.
- **Verification (`qa/tests/q2-ranking-order.spec.js`):**
  - Assert default Browse Page 1 has 0 Arabic fonts, 0 unverified 1-weight junk, and trending/recent fonts at the top.
  - Assert `Language: Arabic` / `Top Arabic` shelf shows top Arabic fonts cleanly.
  - Assert explicit search for `"Cairo"` from `All languages` still finds it immediately.
  - Run `node -c` on all modified JS files and run `qa/tests/q2-ranking-order.spec.js` via `cd qa; node .\node_modules\@playwright\test\cli.js test tests/q2-ranking-order.spec.js`.

---

## 3. Hard Constraints & Pitfalls
- **Windows PowerShell 5.1:** Never use `&&` or `||`; use `;` and check `$LASTEXITCODE`.
- **Never commit secrets or `vault_snapshots/` binaries.**
- **Never touch `stash@{0}`, `E:\Othman\khototi_archives`, or drop v3 catalog metadata fields when patching `catalog_master.json.gz`.**
- **Do NOT deploy or enable any cloud cron schedules yet** (write local scripts + `docs/ranking/CLOUD_SCHEDULES_TEMPLATE.md` only).
- **Do NOT push to GitHub or upload to R2 without explicit user confirmation.**
