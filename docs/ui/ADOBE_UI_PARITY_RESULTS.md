# Adobe Fonts UI Parity & Filtering Polish — Results Report (`P1 → P5`)

> Execution summary for [ADOBE_UI_PARITY_PLAN.md](./ADOBE_UI_PARITY_PLAN.md) (`2026-12-23`).
> Related docs: [ADOBE_FONTS_RESCAN.md](./ADOBE_FONTS_RESCAN.md) · [PARITY_QA_INVESTIGATION_REPORT.md](./PARITY_QA_INVESTIGATION_REPORT.md) · [screenshots/](./screenshots/)

---

## 1. Executive Summary

All 5 phases (`P1 → P5`) executed cleanly against Khototi Fonts' existing routes (`Home / Discover`, `Browse all`, `Recommendations / Visual Identifier`, `Font packs + Pack detail`, `Foundries + Foundry detail`, `Font family detail`). No unused Adobe website pages or nav items (Account/Sign-in/Profile, Web Projects/Kit Manager, Billing/Pricing/Cart, Licensing/Help/Marketing, App Switcher, or footer mega-sitemaps) were added.

| Phase | Scope | Status | Key Metric / Result |
| --- | --- | --- | --- |
| **P1** | Live Adobe Fonts public UI rescan | Done | 9 routes scanned (`HTTP 200`, 0 CAPTCHAs), 42 verbatim Sample Text presets |
| **P2** | Weight-aware previews & multi-preset Sample Text | Done | `pvL`: `7,356` · `pvB`: `10,531` · `1,582` upgraded to regular · `49` presets |
| **P3** | Calligraphic Arabic style tiles & homogenized filters | Done | 10/10 `.woff2` subsets (`46.1 KB`, `100%` `cmap`), zero ellipsis clipping |
| **P4** | Full-app `P0`/`P1` Adobe Fonts UI parity polish | Done | `node -c` exit `0`, CSS braces `519 / 519`, all existing QA selectors preserved |
| **P5** | Parity E2E spec, screenshots & full QA suite | Done | `p5-adobe-ui-parity`: **`4 / 4`** · Full `qa/` suite: **`45 / 45`** · 11 screenshots |

**Guardrails confirmed:**
- `E:\Othman\khototi_archives`, `vault_snapshots/catalog_master.json.gz`, and `stash@{0}` untouched.
- **Foundries** combobox (`#flt-foundry-combo`) left unchanged.
- No NSIS installer rebuild, no Cloudflare R2 upload, and no `git commit`/`push` performed.

---

## 2. Phase-by-Phase Results

### Phase P1 — Live Adobe Fonts Rescan
- Scanned 9 public routes on `https://fonts.adobe.com` (all `HTTP 200`, no CAPTCHAs):
  - Browse All (`/fonts` — Grid & List views, active filters, Show images, Sort & Sample Text dropdowns)
  - Home / Discover (`/`), Recommendations (`/recommendations`)
  - Font Packs (`/collections` + `/collections/laced-up`)
  - Foundries (`/foundries` + `/foundries/resistenza`)
  - Family Detail (`/fonts/montserrat` + `/fonts/ibm-plex-arabic`)
- Saved verbatim `42`-entry Sample Text combobox list (`Enter your own text...` + 41 script strings), exact Sort options (`Featured` / `Best match`, `Name`, `Newest`), measured geometry/typography table, and prioritized `P0`/`P1`/`P2` checklist to [ADOBE_FONTS_RESCAN.md](./ADOBE_FONTS_RESCAN.md).

### Phase P2 — Weight-Aware Live Previews & Multi-Preset Sample Text
- **[snapshotSync.js](../../font-vault/src/main/snapshotSync.js):**
  - Added `inferWeightFromPreviewPath()` and `pickWeightManifestPreviews()` scanning `f.weightManifest[]` (preferring upright over italic).
  - Emits optional compressed `pvL` (best Light `<= 350`), `pvB` (best Bold/Heavy `>= 600`), and `pvW` (when primary preview weight `!== 400`).
  - Projection stats against `catalog_master.json.gz` (`70,023` families, `59,778` with `pv`):
    - `pvL`: **`7,356`** families
    - `pvB`: **`10,531`** families
    - `pvW !== 400`: **`2,486`** families
    - Upgraded non-regular default `pv` to regular: **`1,582`** families (e.g., `advent-pro`)
  - Updated `projectSnapshotFontForRenderer()` to expose `previewLightUrl`, `previewBoldUrl`, and `previewWeight`.
- **[app-adobe.js](../../font-vault/src/renderer/app-adobe.js):**
  - Hydrated `previewLightUrl`, `previewBoldUrl`, and `previewWeight` in `normalizeSlimRow()`.
  - Added `makeFontFaceKey(baseId, weightSlot)` and `ensureFontFace(urlOrPath, key, isVar, weightSlot)` using `_l` / `_r` / `_b` cache keys (safe past 64 chars).
  - Added `pickBestFaceByWeight()` and `getPreviewSpecForWeight(fam, activeWeight)` (downloaded static face → downloaded variable `wght` `250`/`400`/`800` → `pvL`/`pvB` → primary preview) and applied consistently across Browse Grid cards and List rows.
  - Added `SAMPLE_PRESETS` (**49 presets**: `1` Custom, `5` Latin, `4` Arabic, `39` collapsible verbatim Adobe world scripts), `hasRtlText()`, `getSpecimenTextAndDir()`, `applySampleTextToVisibleSpecimens()`, and `updateSamplePresetBadge()`.
  - Smart Arabic/Latin fallback prevents tofu on single-script cards and right-aligns RTL specimens; clearing reverts to each family's native default specimen.
- **[index.html](../../font-vault/src/renderer/index.html) & [adobe-clean.css](../../font-vault/src/renderer/adobe-clean.css):**
  - Upgraded `.af-controls-row2` into `#af-sample-combo` while preserving **`#af-sample-input`** (required by existing QA tests).
  - Added editorial monochrome Light/Dark styling for `.af-sample-combo*`, `.af-sample-menu`, `.af-sample-opt*`, and `[dir="rtl"]` / `[dir="ltr"]` specimen alignment.

### Phase P3 — Calligraphic Arabic Style Tiles & Homogenized Extra Filters
- Created [build_ar_style_subsets.py](../../catalog-builder/src/build_ar_style_subsets.py) (read-only against `%APPDATA%\AdobeFontVault\fonts` and `E:\Othman\khototi_archives`; extracts zips via `7z.exe` to temp dir and handles raw TTFs saved as `.zip`). Used `fontTools.subset` (`flavor="woff2"`, `layout_features=["*"]`, `layout_closure=True`, `desubroutinize=False`, `hinting=False`).
- Generated **10 bundled `.woff2` subsets (`46.1 KB` total)** under `font-vault/src/renderer/assets/ar-styles/`, each verified `> 500` bytes with `0` missing Unicode codepoints in `cmap` and intact `GSUB`/`GPOS`:

| Slug | Arabic | CSS `@font-face` | Source Font Used | Glyphs | GSUB / GPOS | Bytes |
| --- | --- | --- | --- | ---: | ---: | ---: |
| `naskh` | نسخ | `ARStyle_naskh` | Amiri Bold | 79 | 21 / 1 | 5,020 |
| `modern-sans` | عصري | `ARStyle_modern_sans` | Alexandria Regular | 24 | 6 / 1 | 2,236 |
| `kufi` | كوفي | `ARStyle_kufi` | Reem Kufi Regular (`reem-kufi.zip`) | 27 | 15 / 2 | 1,680 |
| `ruqah` | رقعة | `ARStyle_ruqah` | Aref Ruqaa Bold | 57 | 27 / 9 | 8,196 |
| `thuluth` | ثلث | `ARStyle_thuluth` | AMoshref-Thulth (`vk_topic/am-thuluth.zip`, raw TTF) | 13 | 7 / 1 | 3,968 |
| `diwani` | ديواني | `ARStyle_diwani` | Tharwat Emara Dewani (`vk_topic/dewani.zip`) | 39 | 11 / 0 | 5,668 |
| `nastaliq` | نستعليق | `ARStyle_nastaliq` | Noto Nastaliq Urdu Regular | 135 | 44 / 8 | 12,636 |
| `maghribi` | مغربي | `ARStyle_maghribi` | Alkalami (SIL Kano/Maghribi reed-pen script) | 50 | 9 / 1 | 5,280 |
| `freehand` | حر | `ARStyle_freehand` | Lemonada Regular (`lemonada.zip`) | 7 | 5 / 1 | 1,212 |
| `display-arabic` | عناوين | `ARStyle_display_arabic` | Badeen Display Regular | 25 | 5 / 0 | 1,344 |

- Redesigned `#flt-ar-styles` into a 2-column calligraphic tile grid (`.af-ar-tile-grid` / `.af-ar-tile`, matching `af-m-tile` & `af-ot-tile`, generous per-style `line-height` so ascenders/descenders never clip, **zero ellipsis truncation**).
- Added `formatCompactCount(n)` (`1308` → `1.3k`, `22827` → `22.8k`, `84` → `84`) and homogenized `#flt-ar-tech`, `#flt-substyles`, and `#flt-tags` in Light & Dark mode. Kept `.af-tag-pill` / `data-val` / `data-count` and left the **Foundries** combobox untouched.

### Phase P4 — Full-App `P0`/`P1` UI Parity Polish
Applied across [index.html](../../font-vault/src/renderer/index.html), [adobe-clean.css](../../font-vault/src/renderer/adobe-clean.css), and [app-adobe.js](../../font-vault/src/renderer/app-adobe.js):
- **Header / Nav (`56px`):** `2px` active underline, `32px` search pill, `#af-top-cam-btn` (`28×28px`), compact `@media (max-width: 960px)` layout for zero overflow at `900×600`.
- **Browse All:** `#af-sort` (`Featured` / dynamic `Best match` when filtered, `Name`, `Newest`), monochrome `#btn-clear-filters` pill & `.af-chip` bar, ~`150px` full-width specimen List rows (`.af-fc-footer`), `32×32px` View toggles, `#chk-show-images` auto-disabled in List/filtered states, `#af-size-slider` `14–120px` (default `36`), `360px` sidebar with `24×24px` collapse chevron and pinned `Expand all` / `Collapse all` footer pills, Grid `.af-fc-stage` `168px`.
- **Home / Discover:** Bento hero (`min-height: 320px`), `160px` shelf stages, responsive stacking `<= 960px`.
- **Recommendations / Visual Identifier:** Dashed dropzone (`1.5px dashed var(--border-strong)`) and copy (`PNG, JPG, GIF, WebP`).
- **Font Packs & Pack Detail:** `16:9` cover artwork cards, 2-line descriptions, light-weight detail heading, `96px` `Ag` mini-cards, `#pk-size-slider` `14–120` (default `36`), RTL specimen alignment.
- **Foundries & Foundry Detail:** `3`-column directory (`2` at `<= 960px`), `184px` hero banner, `104×104px` overlapping square logo, light-weight heading, `#fn-size-slider` `14–120` (default `36`).
- **Font Family Detail:** Light-weight `clamp(36px, 4.2vw, 56px)` title, sticky `46px` tab bar (`7` tabs preserved), RTL specimen alignment across tester & waterfall rows (with live `oninput` direction detection), `280px` sticky 2-column Glyph Map, `3`-column OpenType feature cards. Posters lightbox and `#af-tester-axes` preserved.

### Phase P5 — Automated Parity Tests, Full QA Suite & Screenshots
- **Static checks:**
  - `node -c font-vault/src/main/snapshotSync.js`: **exit `0`**
  - `node -c font-vault/src/renderer/app-adobe.js`: **exit `0`**
  - CSS brace balance on `font-vault/src/renderer/adobe-clean.css`: **`519 / 519`** (`DIFF=0`)
- **New Parity Spec — [p5-adobe-ui-parity.spec.js](../../qa/tests/p5-adobe-ui-parity.spec.js):** **`4 / 4` passed** (`53.0s`, isolated `dev-local` profile, `0` page errors, `0` renderProcessGone):
  - Weight-aware previews across 48 visible cards: `lightVsRegDistinct=31`, `heavyVsRegDistinct=42`, `lightVsHeavyDistinct=34` (e.g., `Montserrat` switched `_l`/`_r`/`_b` `.woff2` files; variable `Noto Sans` set `"wght" 250` on Light).
  - Sample Text dropdown (`#af-sample-toggle` / `#af-sample-menu`): lists Latin + Arabic presets, updates `#af-sample-input` and live specimens in Grid & List views, manual typing switches badge to `Custom`.
  - All `10` `ARStyle_*` `@font-face` entries report `status === "loaded"` with `scrollWidth <= clientWidth + 1` and zero `ellipsis` truncation.
  - Extra filters (`#flt-ar-styles`: 10, `#flt-ar-tech`: 7, `#flt-substyles`: 8, `#flt-tags`: 24) display compact `k` counts with zero horizontal overflow in Light & Dark modes across default, `900×600`, `1400×900`, and `1920×1080`.
- **Full `qa/` Playwright Suite:** **`45 / 45` passed** (`9.6m`, exit `0`, `0` failures, `0` regressions):
  - Includes `0px` horizontal overflow across `900×600` and `3840×2160` on all 6 routes.
  - Performance benchmarks (`q5-perf-benchmarks.spec.js`): `firstPaintMs=1100`, `catalogLoadedMs=1507`, `maxRouteSwitchMs=35.4`, `scrollMaxLongTaskMs=0`, `pageErrors=0`.

#### Captured Screenshots ([screenshots/](./screenshots/))

| # | File | Size |
| ---: | --- | ---: |
| 1 | [browse-light-grid.png](./screenshots/browse-light-grid.png) | `294,139 B` |
| 2 | [browse-dark-grid.png](./screenshots/browse-dark-grid.png) | `296,092 B` |
| 3 | [browse-weight-heavy.png](./screenshots/browse-weight-heavy.png) | `178,140 B` |
| 4 | [browse-sample-dropdown.png](./screenshots/browse-sample-dropdown.png) | `192,721 B` |
| 5 | [browse-extra-filters-expanded.png](./screenshots/browse-extra-filters-expanded.png) | `195,313 B` |
| 6 | [browse-list-view.png](./screenshots/browse-list-view.png) | `172,987 B` |
| 7 | [home.png](./screenshots/home.png) | `324,548 B` |
| 8 | [packs.png](./screenshots/packs.png) | `260,188 B` |
| 9 | [foundries.png](./screenshots/foundries.png) | `227,865 B` |
| 10 | [family-montserrat.png](./screenshots/family-montserrat.png) | `86,833 B` |
| 11 | [family-arabic.png](./screenshots/family-arabic.png) | `80,583 B` |

---

## 3. Follow-Up Investigation Notes & Release Checklist

See [PARITY_QA_INVESTIGATION_REPORT.md](./PARITY_QA_INVESTIGATION_REPORT.md) for full root-cause analysis and recommended fixes for:
1. **Point 4 — Font count discrepancy (`Montserrat · 20 fonts` vs `18 fonts`):** Affects `877` undownloaded variable families where Family Detail overwrites `#af-fam-styles-count` with `weightManifest.length`.
2. **Point 2 — Montserrat List filmstrip slot 2 placeholder:** Behance CloudFront HTTP `404` returning a valid `1400×500` `image/png` placeholder (bypassing `onerror`), compounded by missing `width: 144px; min-width: 144px;` on `.af-list-thumbs-strip img`.
3. **Point 5 — `.gitignore` before committing:** Line 34 of [../../.gitignore](../../.gitignore#L34) globally ignores `*.woff2`. Add `!font-vault/src/renderer/assets/ar-styles/*.woff2` directly beneath it before committing so all 10 bundled Arabic calligraphic subsets are tracked in Git.
