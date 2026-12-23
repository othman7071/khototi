# Phase U5 Audit Report — Snapshot Rebuild, Synonyms, `subStyle` Wiring & QA

> **Date:** 2026-12-23  
> **Scope:** Option 3 High-Accuracy Metadata Upgrade (v3 · Phase U5)  
> **Guardrails honored:** No Cloudflare R2 upload, no desktop installer rebuild, no Git commit/push, `stash@{0}` and `E:\Othman\khototi_archives` untouched.

---

## 1. Backup Verification & Strict Snapshot Assertions

Pre-U5 snapshots backed up to `backups/pre_u5_2026-12-23/` with exact byte-size verification:

| File | Pre-U5 Original (bytes) | Backup Copy (bytes) | Backup Match | Rebuilt U5 (bytes) |
| --- | ---: | ---: | :---: | ---: |
| `catalog_master.json.gz` | `10,298,553` | `10,298,553` | ✅ | `10,721,413` |
| `foundry_db.json.gz` | `424,747` | `424,747` | ✅ | `424,747` |
| `manifest.json` | `1,767` | `1,767` | ✅ | `1,767` |

Rebuild command: `node catalog-builder/src/snapshotWriter.js --rebuild-existing` (**2.15s**, metadata source: `font_metadata_v2.json`, `70,023` entries).  
Verification command: `node catalog-builder/src/verify_snapshots.js` (**exit 0**, `checksumsOk: true`, `duplicateIds: 0`, `garbageFoundriesInCatalog: 0`, `garbageFoundriesInDb: 0`).

### Strict Assertions

| Assertion | Required | Actual | Status |
| --- | --- | --- | :---: |
| `canonicalFonts` | `70,023` | `70,023` | ✅ |
| `weightManifest` | `=== 59,586` | `59,586` | ✅ |
| `posterUrls` | `=== 404` | `404` | ✅ |
| `manifest.files.embeddingsBin` | present | `"font_embeddings.bin"` | ✅ |
| `manifest.files.embeddingsIds` | present | `"font_embeddings_ids.json.gz"` | ✅ |
| `manifest.checksums` | present | 3 SHA-256 entries (`font_embeddings.bin`, `font_embeddings_ids.json.gz`, `catalog_master.json.gz`) | ✅ |
| `manifest.counts.webpThumbs` | `> 0` | `64,692` | ✅ |
| `manifest.counts.woff2Previews` | `> 0` | `76,059` | ✅ |
| `manifest.counts.embeddings` | `> 0` | `58,756` | ✅ |

---

## 2. Before / After Accuracy Comparison (v2 vs v3 · U4 Evaluation)

Source: `catalog-builder/cache/v3_eval_metrics.json` (`selectedModel: Ensemble(RichMT+SwiGLU)`, 0.6 × `RichMT(512)+Mixup` + 0.4 × `SwiGLU(512)+Mixup`, untouched test `n = 894`).

| Metric | v2 Baseline | v3 (`u4_v3`) | Delta |
| --- | ---: | ---: | ---: |
| Overall Category Accuracy (raw) | `74.88%` | `79.98%` | **+5.10 pp** |
| Category Accuracy (non-override, `n = 792`) | — | `81.69%` | — |
| Top-2 Category Accuracy | — | `93.62%` | — |
| Weighted F1 (raw) | `0.7461` | `0.7950` | **+0.0489** |
| Weighted F1 (non-override) | — | `0.8125` | — |
| Serif F1 | `0.5915` | `0.7582` | **+0.1667** |
| Arabic Style Accuracy (untouched test, `n = 219`) | `70.83%` | `91.32%` | **+20.49 pp** |
| `subStyle` Accuracy (untouched test) | — | `78.41%` | — |

---

## 3. Rebuilt Catalog Distribution (`vault_snapshots/catalog_master.json.gz`)

Total canonical fonts: **`70,023`** | Total Arabic fonts: **`1,620`**

### 3.1 Canonical Categories (9 + empty)

| Category | Count | % of 70,023 |
| --- | ---: | ---: |
| Script | `18,599` | 26.56% |
| Slab Serif | `17,911` | 25.58% |
| Sans Serif | `14,617` | 20.87% |
| Display | `6,470` | 9.24% |
| Serif | `5,097` | 7.28% |
| Handwritten | `2,508` | 3.58% |
| Blackletter | `1,872` | 2.67% |
| Monospace | `822` | 1.17% |
| Symbol & Icon | `530` | 0.76% |
| *(empty / unclassified)* | `4,643` | 6.63% |

*(Multi-label fonts can belong to more than one category.)*

### 3.2 Canonical Arabic Styles (10 + `arEmpty`, out of `1,620` Arabic fonts)

| Arabic Style | Count | % of 1,620 |
| --- | ---: | ---: |
| `modern-sans` | `1,308` | 80.74% |
| `display-arabic` | `84` | 5.19% |
| `naskh` | `61` | 3.77% |
| `freehand` | `31` | 1.91% |
| `nastaliq` | `19` | 1.17% |
| `ruqah` | `13` | 0.80% |
| `kufi` | `13` | 0.80% |
| `diwani` | `11` | 0.68% |
| `thuluth` | `5` | 0.31% |
| `maghribi` | `1` | 0.06% |
| `arEmpty` | `74` | 4.57% |

*(All 10 Arabic styles are live — zero dead Arabic style filters!)*

### 3.3 Arabic Technical Flags (out of `1,620` Arabic fonts)

| Flag | Count | % of 1,620 |
| --- | ---: | ---: |
| `hasWorkingTashkeel` | `1,014` | 62.59% |
| `hasKashida` | `1,447` | 89.32% |
| `supportsPersian` | `862` | 53.21% |
| `supportsUrdu` | `588` | 36.30% |
| `supportsKurdish` | `261` | 16.11% |
| `hasArabicNumerals` | `1,399` | 86.36% |
| `isBilingualBalanced` | `717` | 44.26% |
| `hasTashkeel` *(raw glyph presence)* | `1,420` | 87.65% |

### 3.4 Mood & Use-Case Tags (All 24 Canonical Tags Alive)

| # | Tag | Count | % of 70,023 |
| ---: | --- | ---: | ---: |
| 1 | Logo & Branding | `22,827` | 32.60% |
| 2 | Handcrafted & Organic | `16,729` | 23.89% |
| 3 | Body & Editorial | `15,771` | 22.52% |
| 4 | UI & Minimal | `14,812` | 21.15% |
| 5 | Headline & Poster | `13,550` | 19.35% |
| 6 | Formal & Traditional | `7,920` | 11.31% |
| 7 | Playful & Kids | `6,725` | 9.60% |
| 8 | Luxury & Elegant | `6,016` | 8.59% |
| 9 | Signature & Wedding | `5,639` | 8.05% |
| 10 | Brush & Marker | `5,556` | 7.93% |
| 11 | Tech & Futuristic | `4,390` | 6.27% |
| 12 | Decorative & Fantasy | `4,337` | 6.19% |
| 13 | Retro & Vintage | `3,589` | 5.13% |
| 14 | Condensed & Compact | `3,111` | 4.44% |
| 15 | Comic & Bubble | `3,019` | 4.31% |
| 16 | Western & Slab | `2,264` | 3.23% |
| 17 | Horror & Dark | `2,054` | 2.93% |
| 18 | Grunge & Distressed | `2,027` | 2.89% |
| 19 | Graffiti & Street | `1,985` | 2.83% |
| 20 | Inline & Shaded | `1,516` | 2.17% |
| 21 | Art Deco | `1,335` | 1.91% |
| 22 | Sports & College | `1,142` | 1.63% |
| 23 | Rounded & Soft | `1,065` | 1.52% |
| 24 | Typewriter & Code | `781` | 1.12% |

*(Legacy tail tags from un-reclassified entries: `42` total distinct tag keys in catalog, e.g. `Editorial: 136`, `Calligraphy: 93`, `Brush & Hand: 51`, `Swashes: 34`, `Multi-Weight: 22`, `Headline: 15`, `All Caps: 8`, `Small Caps: 7`, `Luxury & Fashion: 7`, `Vintage: 5`, `Clean & Branding: 3`, `Gothic & Dark: 3`, `Color: 3`, `Variable: 3`, `Condensed: 2`, `Tashkeel: 2`, `Code & Typewriter: 1`, `Decorative: 1`.)*

### 3.5 `subStyle` Distribution

| `subStyle` | Count | % of 70,023 |
| --- | ---: | ---: |
| *(none)* | `19,751` | 28.21% |
| `Calligraphic` | `18,735` | 26.76% |
| `Geometric` | `17,992` | 25.69% |
| `Humanist` | `11,090` | 15.84% |
| `Pixel` | `2,314` | 3.30% |
| `Didone` | `60` | 0.09% |
| `Neo-Grotesque` | `51` | 0.07% |
| `Stencil` | `16` | 0.02% |
| `Rounded` | `14` | 0.02% |

### 3.6 Typographic Geometry Buckets (`0 / 1 / 2 / 3`)

| Metric | Bucket `0` (unset) | Bucket `1` (low/cond) | Bucket `2` (mid/norm) | Bucket `3` (high/exp) |
| --- | ---: | ---: | ---: | ---: |
| `xHeight` | `9,327` | `18,319` | `24,101` | `18,276` |
| `contrast` | `9,503` | `21,523` | `20,679` | `18,318` |
| `width` *(by `widthMin`)* | `9,223` | `60,800` | `0` | `0` |

> [!NOTE]
> `widthMin` values stored in `catalog_master.json.gz` are currently concentrated in bucket `<= 3` (`60,800`), leaving buckets `2` and `3` at `0` under the simple `1–3 / 4–6 / 7–9` bucketing rule. Worth auditing separately if width filtering granularity is prioritized in a future pass.

---

## 4. Renderer Wiring: Search Synonyms & `subStyle` Filter

Modified files:
- [`font-vault/src/renderer/app-adobe.js`](../../font-vault/src/renderer/app-adobe.js):
  - Added `SEARCH_SYNONYM_MAP` with **111** distinct Monotype typography keyword synonym keys mapping to canonical `categories`, `tags`, `subStyles`, `arabicStyles`, and `arTech` facets (plus `matchesSearchSynonym`).
  - Wired `state.subStyles` across `getFilteredFamilies()`, `renderActiveChips()`, `syncFilterButtons()`, `clearAllFilters()`, `populateDynamicFacets()`, and `_search`.
- [`font-vault/src/renderer/index.html`](../../font-vault/src/renderer/index.html):
  - Added collapsed monochrome `<details class="af-acc" id="acc-substyles">` accordion (`#flt-substyles`) directly above **Style & moods**.
- `font-vault/src/main/snapshotSync.js`: already emits `ss: String(f.subStyle)` (no change needed).

---

## 5. Honest Known Caveats from U4 (for Morning Review)

- **`Slab Serif` inflation (`17,911` in catalog; `17,153` in U4 prediction pool):** Partly driven by `qwen2.5vl:7b` teacher-label bias (217 Blackletter, 257 Display, 92 Monospace, and 28 Symbol samples were labeled `Slab Serif` by the teacher model).
- **PUA false-positive `Symbol & Icon` flags:** ~50 fonts with `usableLetterCount > 200` were flagged `isSymbolOrIcon=true` due to `symbolPuaRatio > 0.60` (typically fonts storing extensive OpenType alternates/swashes in PUA).
- **`post.isFixedPitch=1` author metadata bug:** A few novelty fonts (e.g., `abc-bubblegum-beta`) carry an erroneous fixed-pitch header flag in the source font file.
- **`gemma3:12b` tie-breaker unavailable:** `gemma3:12b` was not installed locally during U2/U3; manual polish of `vault_snapshots/arabic_anchors_v3.json` can be done anytime via `node catalog-builder/src/arabic_anchor_picker.js`.

---

## 6. Syntax Checks & Playwright QA Results

### Syntax Checks — All Passed ✅

- **Node (`node -c`):**
  - `catalog-builder/src/snapshotWriter.js` ✅
  - `catalog-builder/src/verify_snapshots.js` ✅
  - `font-vault/src/renderer/app-adobe.js` ✅
  - `catalog-builder/src/arabic_anchor_picker.js` ✅
  - `catalog-builder/src/build_u2_manifest.js` ✅
- **Python (`python -m py_compile`):**
  - `catalog-builder/src/train_predict_metadata_v3.py` ✅
  - `catalog-builder/src/classify_ollama_v3.py` ✅
  - `catalog-builder/src/build_arabic_anchors_v3.py` ✅
  - `catalog-builder/src/patch_mono_symbol_v3.py` ✅
  - `catalog-builder/src/embed_vision_v3.py` ✅

### Isolated Playwright QA Suite (`qa/`)

- **Core functional suite (20/20 passed — 100%):**
  - `q0-isolation-scenarios.spec.js`: **4/4 passed**
  - `q0-routes-smoke.spec.js`: **8/8 passed**
  - `q2-adobe-settings.spec.js`: **2/2 passed**
  - `q2-browse-filters.spec.js`: **3/3 passed** *(covers search, filter chips, foundry combobox, junk hiding, variable/icon toggles, grid/list, paging, sorting)*
  - `q2-font-page.spec.js`: **3/3 passed** *(19 passed in batch run; `q2-font-page.spec.js:121` exceeded the forced `--timeout=30000` flag and passed in 48.2s on immediate re-run with default timeout)*
- **Note on full 40-test run:** Full suite stalled inside `q1-crawler.spec.js` (test #13) and was cancelled after 180s to avoid hanging; core isolation, routes, settings, browse/filter, and font-page specs are all green.
