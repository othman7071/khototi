# Offline 70k Font Metadata & Filtering Overhaul Guide

> **High-Accuracy v3 Upgrade (Option 3):** For replacing `Qwen2.5-VL-3B` + the 57k CNN with `DINOv2` + `SigLIP2` + Ollama `qwen2.5vl:7b` + 5-min Arabic Anchor Picker (~90–96% target accuracy), see [UPGRADE_V3_PLAN.md](UPGRADE_V3_PLAN.md). This file remains the single schema & taxonomy reference (Sections 5–6).

> **Single Source of Truth:** Replace sparse, inconsistent font-header metadata with accurate, calibrated, 100% offline-generated typographic and visual metadata across all **70,023** fonts (with first-class support for all **1,619** Arabic fonts) — **zero downloads, zero paid APIs**. Every phase agent should read this file completely before making edits.

---

## 1. Executive Summary & Architecture

Professional font platforms (Adobe Fonts, MyFonts, Google Fonts) do **not** trust raw `OS/2` or `PANOSE` header fields because authors frequently leave them empty or set wrong defaults. They combine **glyph geometry**, **visual classification**, and **learned scaling**:

```mermaid
flowchart LR
    subgraph SOURCES["Local Font Assets (No Downloads)"]
        E["E:\\Othman\\khototi_archives (60,143 archives)"]
        V["%APPDATA%\\AdobeFontVault\\fonts (2,237 files)"]
        W["Windows System & User Fonts"]
        L["catalog-builder/raw_cache + cache/archives"]
        EMB["vault_snapshots/font_embeddings.bin (58k)"]
    end

    E & V & W & L --> L1["Layer 1: Geometry & OpenType Analyzer (fontTools + cv2)"]
    E & V & W & L --> REND["Headless Electron/Chromium Renderer (HarfBuzz + DirectWrite)"]
    REND --> L2["Layer 2: Local VLM Classifier (RTX 4070, Qwen2.5-VL-3B-Instruct bf16)"]
    L1 -->|"font_metrics_v2.json"| L3["Layer 3: PyTorch Multi-Head Classifier (RTX 4070)"]
    L2 -->|"vlm_labels_v2.jsonl (1,619 AR + 4,000 Latin)"| L3
    EMB --> L3
    L3 -->|"font_metadata_v2.json"| SW["snapshotWriter.js -> catalog_master.json.gz"]
    SW --> APP["font-vault UI & Calibrated Filters"]
```

- **Layer 1 (Deterministic Geometry & OpenType, ~\$0, local CPU):** Reads real glyph outlines and rendered stroke geometry via `fontTools` + `cv2.distanceTransform` (OpenCV) — replaces missing `sxHeight`, `bContrast`, `usWidthClass`, `weightMin`/`weightMax`, and adds deterministic Arabic technical checks (`hasWorkingTashkeel`, `hasKashida`, `supportsPersian`, `supportsUrdu`, `supportsKurdish`, `hasArabicNumerals`, `isBilingualBalanced`).
- **Layer 2 (Local Vision-Language Model, RTX 4070 12 GB, 100% offline):** Renders properly shaped Arabic + Latin specimen images via headless Electron/Chromium (native HarfBuzz + DirectWrite — **never** `PIL.ImageDraw`!) and classifies **100% of Arabic fonts (1,619)** + **4,000 stratified Latin fonts** using `Qwen2.5-VL-3B-Instruct` in `torch.bfloat16` (~6.5 GB VRAM, zero quantization libraries required).
- **Layer 3 (PyTorch Multi-Head Classifier, RTX 4070, scales to all 70,023 fonts):** Trains a compact PyTorch MLP/linear probe combining existing `font_embeddings.bin` (128-dim CNN vectors for 58k fonts) + Layer 1 continuous geometric features on the ~5,600 Layer 2 VLM labels, then predicts canonical categories, sub-styles, and mood/use-case tags for the remaining ~65k fonts with confidence gating.

---

## 2. Verified Environment & Local Assets

### Workspace & Hardware
- **Workspace:** `c:\Users\othman\Documents\AdobePlugins\FontsSync` (branch `main`, latest release `v8.1.1`)
- **GPU:** **NVIDIA GeForce RTX 4070 (12 GB VRAM / 12,282 MiB)** — CUDA verified (`torch 2.15.0+cu132`, `torch.cuda.is_available() == True`)
- **CPU / RAM:** **Intel Core i5-13400 (10 cores / 16 threads)**, **64 GB RAM** (`63.7 GB`)
- **Python:** **Python 3.15.2** (only installed Python via `py -0`)
- **Installed Python packages:**
  - `fontTools 4.69.1`
  - `PIL 13.0.0` (**CRITICAL: `PIL.features.check('raqm') == False`**)
  - `numpy 2.5.5`
  - `cv2 5.1.0` (OpenCV — use `cv2.distanceTransform` for stroke thickness/contrast instead of `scipy`)
  - `torch 2.15.0+cu132`, `torchvision 0.29.2+cpu`, `transformers 5.24.1`
  - `arabic_reshaper 3.1.0`, `bidi`
- **Missing Python packages / CLIs (do NOT assume or require them):** `scipy`, `sklearn`, `uharfbuzz`, `skimage`, `lightgbm`, `onnxruntime`, `open_clip`, `timm`, `llama_cpp`, `ollama` CLI.

### Local Font Sources (Zero Downloads Needed)
1. `E:\Othman\khototi_archives` — **60,143 archive files** across 3 subdirectories:
   - `vk_topic`: `49,487` files
   - `fontshub`: `8,943` files
   - `dafontfile`: `1,713` files
   - Matches **60,113** catalog fonts directly by `<canonicalId>.<ext>` (**506** Arabic).
   - Note: `dafontfile` archives may use password `dafontfile.org` (see `catalog-builder/src/extract_advanced_metrics.py` line 189) and require `C:\Program Files\7-Zip\7z.exe` for `.rar`/`.7z`.
2. `%APPDATA%\AdobeFontVault\fonts` (+ `%APPDATA%\AdobeFontVault\vault_db.json`) — **2,237 local font files** covering the majority of the **1,070 `no_mirror` Arabic fonts** ingested via `--include-vault`.
3. `C:\Windows\Fonts` & `%LOCALAPPDATA%\Microsoft\Windows\Fonts` — Microsoft/system Arabic fonts (`Aldhabi`, `Andalus`, etc.).
4. `catalog-builder/raw_cache/local_ingested.json` + `catalog-builder/cache/archives` — additional local ingested archives.
5. `vault_snapshots/font_embeddings.bin` + `vault_snapshots/font_embeddings_ids.json.gz` — precomputed 128-dim CNN visual embeddings (58k fonts) built by `catalog-builder/src/build_embeddings.js` + `catalog-builder/src/train_font_cnn.py`.

---

## 3. Verified Catalog Baseline (`vault_snapshots/catalog_master.json.gz`)

Total fonts: **70,023** | Arabic fonts: **1,619**

| Field | Current Defect | Exact Verified Numbers |
| --- | --- | --- |
| `xHeight` | **Format mismatch bug.** Extractor writes bucket integers (`1`, `2`, `3`), while `font-vault/src/renderer/app-adobe.js` lines 1005–1007 check decimal ratios (`< 0.48`, `0.48..0.54`, `> 0.54`). | `{ '1': 10,523, '2': 26,431, '3': 21,137, undefined: 11,932 }`. UI returns **Low: 0**, **Mid: 0**, **High: 58,091**. |
| `contrast` | Only reads `OS/2.panose.bContrast`, which most authors leave blank. | `0` (missing) for **65,161 / 70,023 (93%)**. Only **115 / 1,619** Arabic fonts populated. |
| `widthMin` | Only reads `OS/2.usWidthClass`, usually left at default `Normal`. | `2` (default): **58,000**; `undefined`: **10,523**; condensed (`1`): **1,357**; extended (`3`): **143**. |
| `arabicStyles` | Sparse for Arabic, polluted by Latin fonts, fragmented Arabic/English duplicates. | Only **131 / 1,619 (8%)** Arabic fonts populated; **8,840 non-Arabic Latin fonts** wrongly carry `"handwritten"` (`6,360`) or `"display"` (`2,783`). Fragmented labels: `"هندسي": 31`, `"نسخ": 15`, `"عناوين": 13`, `"kufic": 4`, `"ruqaa": 2`, `"naskh": 1`, `"display": 80`, `"handwritten": 13`. |
| `categories` | Nearly half missing; inconsistent casing duplicates filter counts. | **33,237 / 70,023 (47%)** missing (660 / 1,619 Arabic). Duplicates: `sans` vs `Sans Serif`, `serif` vs `Serif`, `display` vs `Display`, `mono` vs `Monospace`, `handwritten` vs `Script`. |
| `weightMin` / `weightMax` | Incomplete multi-face / `fvar` extraction. | Example: `Alan Sans` (`stylesCount: 7`, `isVariable: true`) has `weightMin: 300, weightMax: 300`. |

---

## 4. Existing Pipeline Files to Reuse & Wire Into

- `catalog-builder/src/extract_advanced_metrics.py` & `catalog-builder/src/post_process_filters.js` (archive extraction, `7z.exe`, `dafontfile.org` password, resumable worker pattern)
- `catalog-builder/src/embed_worker_app/` & `catalog-builder/src/build_embeddings.js` (headless Electron/Chromium native HarfBuzz + DirectWrite font rendering pattern)
- `catalog-builder/src/snapshotWriter.js` & `catalog-builder/src/verify_snapshots.js` (atomic catalog serialization & SHA-256 verification)
- `font-vault/src/main/snapshotSync.js` (compact projection keys `xh`, `cn`, `ar`, etc. and renderer hydration)
- `font-vault/src/renderer/app-adobe.js` & `font-vault/src/renderer/index.html` (filter predicates, chips, UI controls)

---

## 5. Schema & Taxonomy Specification (v2)

All scripts in Phases **M0 → M4** must read and emit the exact IDs, labels, types, and vocabularies below. Do **not** invent ad-hoc aliases or free-form labels.

### 5.1 Standardized Arabic Styles (10 Canonical Slugs)

Only assign `arabicStyles[]` to fonts where `supportsArabic === true` (never to Latin-only fonts).

| Slug (ID) | English Label | Arabic Label | Visual Definition & Examples |
| --- | --- | --- | --- |
| `naskh` | Naskh | نسخ | Traditional, legible calligraphic book/editorial hand with balanced curves and subtle pen contrast (e.g., Amiri, Noto Naskh Arabic, Scheherazade). |
| `modern-sans` | Modern Sans | عصري مبسط | Clean, contemporary UI/corporate/branding sans with minimal modulation and open counters (e.g., Cairo, Tajawal, IBM Plex Sans Arabic, Readex Pro). |
| `kufi` | Kufi | كوفي | Geometric, rectilinear, or architectural forms with strong horizontal baseline emphasis and squared/modular terminals (e.g., Noto Kufi Arabic, Reem Kufi). |
| `ruqah` | Ruq'ah | رقعة | Compact, slightly sloped everyday/headline handwriting with short verticals, simplified curves, and connected strokes (e.g., Aref Ruqaa). |
| `thuluth` | Thuluth | ثلث | Formal, tall, monumental classical calligraphy with deep sweeping curves and strong pen-angle contrast. |
| `diwani` | Diwani | ديواني | Ornate, tightly intertwined, flowing Ottoman-style ceremonial calligraphy with curled terminals and high decorative flair. |
| `nastaliq` | Nastaliq | نستعليق | Strongly cascading/sloping Persian/Urdu calligraphic style stepping diagonally downward from right to left (e.g., Noto Nastaliq Urdu). |
| `maghribi` | Maghribi | مغربي | North African / Andalusian hand with sweeping rounded sub-baseline bowls, lighter contrast, and distinctive `ف`/`ق` dot placement. |
| `freehand` | Freehand & Brush | حر ويدوي | Casual handwritten, marker, brush, ink, or expressive personal lettering that is not classical Naskh/Ruq'ah. |
| `display-arabic` | Display & Poster | عناوين وزخرفي | Heavy advertising, experimental, stencil, pixelated, retro, 3D, or decorative display lettering meant for titles and posters. |

#### Legacy `arabicStyles` Normalization Map (for Phase M0)
| Legacy Value | Canonical Slug |
| --- | --- |
| `هندسي` | `modern-sans` |
| `نسخ`, `naskh` | `naskh` |
| `عناوين`, `display` | `display-arabic` |
| `kufic`, `kufi` | `kufi` |
| `ruqaa`, `ruqah` | `ruqah` |
| `handwritten` | `freehand` |
| *(any value on non-Arabic font)* | *(drop — empty array `[]`)* |

### 5.2 Deterministic Arabic Technical Flags (Layer 1 — `fontTools`)

All booleans are extracted deterministically from OpenType tables (`cmap`, `GPOS`, `GSUB`) and outline geometry — **never** guessed by a VLM.

| Field | Type | Detection Rule |
| --- | --- | --- |
| `hasTashkeelGlyphs` | `boolean` | `supportsArabic` AND all core harakat (`U+064E, U+064F, U+0650, U+0651, U+0652`) exist in `cmap`. |
| `hasWorkingTashkeel` | `boolean` | `hasTashkeelGlyphs` AND `GPOS` table contains `mark` or `mkmk` FeatureTag with non-empty LookupListIndex. |
| `hasKashida` | `boolean` | `supportsArabic` AND Tatweel `U+0640` exists in `cmap` (with joining/contextual support if `GSUB` `init`/`medi`/`fina` present). |
| `supportsPersian` | `boolean` | All 4 Persian letters (`پ چ ژ گ`: `U+067E, U+0686, U+0698, U+06AF`) exist in `cmap`. |
| `supportsUrdu` | `boolean` | All 4 Urdu letters (`ٹ ڈ ڑ ے`: `U+0679, U+0688, U+0691, U+06D2`) exist in `cmap`. |
| `supportsKurdish` | `boolean` | All 4 Sorani Kurdish letters (`ڕ ڵ ۆ ێ`: `U+0695, U+06B5, U+06C6, U+06CE`) exist in `cmap`. |
| `hasArabicNumerals` | `boolean` | At least 8 of the 10 Arabic-Indic digits (`٠–٩`: `U+0660..U+0669`) exist in `cmap`. |
| `isBilingualBalanced` | `boolean` | Both Arabic (`>= 15` core letters) and Latin (`>= 20` A–Z/a–z) exist AND optical height ratio (`arabicAlefHeight / latinCapHeight`) is within `[0.75, 1.35]`. |

### 5.3 Canonical Latin Categories (9 Classes) + Optional Sub-Style

Every font gets 1 primary category (and optionally 1 secondary only when clearly hybrid, e.g., `Display` + `Script`). Use exact Title Case strings below.

| Canonical Category | Legacy Aliases to Map |
| --- | --- |
| `Sans Serif` | `sans`, `sans-serif`, `Sans` |
| `Serif` | `serif` |
| `Slab Serif` | `slab`, `slab-serif` |
| `Display` | `display` |
| `Script` | `script`, `calligraphy` |
| `Handwritten` | `handwritten`, `handwriting`, `brush` |
| `Monospace` | `mono`, `monospace`, `code` |
| `Blackletter` | `blackletter`, `gothic` |
| `Symbol & Icon` | `symbol`, `icon`, `dingbat`, `dingbats` |

*(Note: legacy category `"Variable"` is a technology flag `isVariable: true`, NOT a typographic category.)*

**Optional `subStyle` (single string or `null`):** `Geometric`, `Humanist`, `Neo-Grotesque`, `Transitional`, `Didone`, `Calligraphic`, `Pixel`, `Stencil`, `Rounded`

### 5.4 Controlled Mood & Use-Case Tags (24 Tags, Max 4 per Font)

Exact strings only (expanded from the core 12 to cover visually distinct Monotype tag gaps without noisy synonym duplication):
1. `Body & Editorial`
2. `Logo & Branding`
3. `Headline & Poster`
4. `UI & Minimal`
5. `Luxury & Elegant`
6. `Formal & Traditional`
7. `Playful & Kids`
8. `Rounded & Soft`
9. `Retro & Vintage`
10. `Tech & Futuristic`
11. `Handcrafted & Organic`
12. `Condensed & Compact`
13. `Art Deco`
14. `Brush & Marker`
15. `Signature & Wedding`
16. `Comic & Bubble`
17. `Graffiti & Street`
18. `Grunge & Distressed`
19. `Horror & Dark`
20. `Inline & Shaded`
21. `Sports & College`
22. `Western & Slab`
23. `Decorative & Fantasy`
24. `Typewriter & Code`

### 5.5 Continuous Geometric Metrics & Calibrated `1 / 2 / 3` Buckets

Always store **both** the raw continuous measurement (float) and the percentile-calibrated discrete bucket (`0` = unmeasurable/unknown, `1` = low, `2` = medium/normal, `3` = high/extended).

| Continuous Field | Discrete Bucket | Definition & Percentile Calibration Target |
| --- | --- | --- |
| `xHeightRatio` (`float \| null`) | `xHeight` (`0\|1\|2\|3`) | **Latin basis (`xHeightBasis: "latin"`):** outline bbox height of `x` ÷ `H`. **Arabic basis (`xHeightBasis: "arabic"`):** tooth/body height (`ب`/`س`/`م`) ÷ `Alef` (`ا`) height. Calibrate `1`/`2`/`3` separately per basis around `~30% / 40% / 30%`. |
| `contrastRatio` (`float \| null`) | `contrast` (`0\|1\|2\|3`) | `p90 / p15` of interior stroke diameters computed via `cv2.distanceTransform` on normalized rendered outline masks of representative glyphs (`O`, `H`, `n`, `ن`, `م`, `ع`). Calibrate `1` (Low/Monoline) / `2` (Medium) / `3` (High) from empirical distribution (~35% / 35% / 30%). |
| `widthRatio` (`float \| null`) | `widthMin` / `widthMax` (`0\|1\|2\|3`) | Rendered advance width ÷ cap/alef height averaged over representative glyphs (across all faces for min/max). `1` = Condensed, `2` = Normal, `3` = Extended (~20% / 60% / 20%). |
| `inkDensity` (`float \| null`) | `visualWeight` (`100..900 \| null`) | Filled-pixel fraction inside tight glyph bounding box mapped monotonically to approximate optical weight (`100..900`). |
| `weightMin` / `weightMax` (`100..900`) | *(integer)* | True min/max across **all** font files in the family archive (`OS/2.usWeightClass`) AND `fvar` `wght` axis bounds when variable. |
| `isBrokenOrSymbol` (`boolean`) | *(boolean)* | `true` if font fails outline parsing, has `< 10` usable Latin+Arabic glyphs, or is predominantly PUA/dingbat/icon shapes. |

> **Compatibility rule for `app-adobe.js`:** `xHeight` filter buttons (`low`, `mid`, `high`) map cleanly to integer buckets `1`, `2`, `3` (NOT decimal ratios `0.48`/`0.54`).

---

## 6. Artifact JSON Schemas

### 6.1 Layer 1 Output — `vault_snapshots/font_metrics_v2.json`
Map keyed by `canonicalId`:
```json
{
  "alan-sans": {
    "ok": true,
    "resolvedFrom": "E:\\Othman\\khototi_archives\\vk_topic\\alan-sans.zip",
    "stylesCount": 7,
    "isVariable": true,
    "weightMin": 300,
    "weightMax": 900,
    "visualWeight": 420,
    "inkDensity": 0.241,
    "xHeightBasis": "latin",
    "xHeightRatio": 0.728,
    "xHeight": 3,
    "contrastRatio": 1.18,
    "contrast": 1,
    "widthRatio": 0.81,
    "widthMin": 2,
    "widthMax": 2,
    "hasItalic": false,
    "hasBackslant": false,
    "isColor": false,
    "capsOnly": false,
    "isBrokenOrSymbol": false,
    "supportsArabic": true,
    "hasTashkeelGlyphs": true,
    "hasWorkingTashkeel": true,
    "hasKashida": true,
    "supportsPersian": true,
    "supportsUrdu": false,
    "supportsKurdish": true,
    "hasArabicNumerals": true,
    "isBilingualBalanced": true,
    "features": ["kern", "liga", "lnum", "onum", "ss"]
  }
}
```

### 6.2 Layer 2 Output — `vault_snapshots/vlm_labels_v2.jsonl`
One JSON object per line (resumable append; dedup by `canonicalId` taking latest line):
```json
{"canonicalId":"cairo","isArabic":true,"categories":["Sans Serif"],"subStyle":"Geometric","arabicStyles":["modern-sans"],"tags":["UI & Minimal","Logo & Branding","Body & Editorial"],"confidence":0.93,"model":"Qwen/Qwen2.5-VL-3B-Instruct","specimenPath":"catalog-builder/cache/specimens/cairo.png","ts":"2026-12-22T18:00:00Z"}
```

### 6.3 Merged Output — `vault_snapshots/font_metadata_v2.json`
Map keyed by `canonicalId`, combining Layer 1 + Layer 2 + Layer 3 with provenance:
```json
{
  "cairo": {
    "metrics": { "...Layer 1 fields..." },
    "categories": ["Sans Serif"],
    "subStyle": "Geometric",
    "arabicStyles": ["modern-sans"],
    "tags": ["UI & Minimal", "Logo & Branding", "Body & Editorial"],
    "provenance": {
      "geometry": "layer1_direct",
      "categories": "layer2_vlm",
      "arabicStyles": "layer2_vlm",
      "tags": "layer2_vlm"
    },
    "confidence": {
      "categories": 0.93,
      "arabicStyles": 0.93,
      "tags": 0.88
    }
  }
}
```
Provenance enum: `"layer1_direct"`, `"layer2_vlm"`, `"layer3_mlp"`, `"legacy_fallback"`, `"none"`.

### 6.4 Compact `catalog_master.json.gz` & `snapshotSync.js` Projection Keys
To keep startup fast and snapshot size compact, extend existing font objects in `catalog_master.json.gz` and `snapshotSync.js` with:
- Existing keys kept intact: `categories`, `arabicStyles`, `stylesCount`, `isVariable`, `weightMin`, `weightMax`, `widthMin`, `widthMax`, `xHeight` (`0|1|2|3`), `contrast` (`0|1|2|3`), `hasItalic`, `capsOnly`, `isColor`, `features`, `tags`.
- New fields:
  - `subStyle` (string, optional)
  - `xHeightRatio` (rounded 3 decimals, optional), `xHeightBasis` (`"latin" | "arabic"`, optional)
  - `contrastRatio` (rounded 2 decimals, optional)
  - `visualWeight` (integer `100..900`, optional)
  - `hasWorkingTashkeel`, `hasKashida`, `supportsPersian`, `supportsUrdu`, `supportsKurdish`, `hasArabicNumerals`, `isBilingualBalanced` (booleans, emitted when `true` to keep JSON compact)
  - `isBrokenOrSymbol` (boolean, emitted when `true`)
- In `snapshotSync.js` compact index row projection:
  - `xh`: `xHeight` (`0|1|2|3`)
  - `cn`: `contrast` (`0|1|2|3`)
  - `ar`: `arabicStyles` (canonical slug array, empty for non-Arabic)
  - `arTech`: compact string array of active Arabic tech flags (e.g. `["tashkeel","kashida","persian","kurdish","arnum","balanced"]`)
  - `ss`: `subStyle` (optional string)
  - `vw`: `visualWeight` (optional int)
  - `bs`: `isBrokenOrSymbol ? 1 : 0`

---

## 7. Exact VLM Prompt & Output Contract (Phase M2 — `Qwen2.5-VL-3B-Instruct`)

`catalog-builder/src/classify_vlm_v2.py` uses **two split system prompts** (`SYSTEM_PROMPT_ARABIC` and `SYSTEM_PROMPT_LATIN`) so mixed batches never leak empty `"arabicStyles": []` into Arabic predictions, and groups the 24 allowed tags into 4 visual buckets to avoid catch-all tag collapse (`"Decorative & Fantasy"` / `"Western & Slab"`).

- **Arabic prompt (`isArabic === true`):** Explicitly requires 1–2 exact `arabicStyles` slugs (schema example shows `"arabicStyles":["modern-sans"]`, NEVER `[]`), includes concrete visual cues distinguishing `modern-sans` vs `naskh` vs `kufi` vs `display-arabic` vs `freehand`, and forbids tagging normal Arabic text as `"Decorative & Fantasy"`.
- **Latin prompt (`isArabic === false`):** Omits `arabicStyles` entirely (Python forces `arabicStyles: []`) and focuses on `categories`, `subStyle`, and grouped 24 tags.
- **Mixed batches:** `infer_batch` automatically splits any boundary batch containing both Arabic and Latin items so each sub-batch receives its matching system prompt.

### User Prompt Template
```text
Font name: "{family}"
Script hint: {scriptHint}
Geometry hints: visualWeight={visualWeight}, contrastRatio={contrastRatio}, widthRatio={widthRatio}
Classify the typeface shown in this specimen image. Return JSON only.
```

### Validation, Normalization & Health Watchdog (in `classify_vlm_v2.py`)
1. Strip any accidental ` ```json ` fences and parse with `json.loads`.
2. Normalize case/spacing/aliases for `categories`, `subStyle`, `arabicStyles` (`"Modern Sans"` → `"modern-sans"`, `"Display"` → `"display-arabic"`, `"Kufic"` → `"kufi"`, `"Ruqaa"` → `"ruqah"`, `"Handwritten"` → `"freehand"`, etc.), and `tags`.
3. Force `arabicStyles = []` whenever `isArabic === false`, regardless of model output.
4. For Arabic fonts returning empty `arabicStyles`, retry once with a targeted `force_arabic=True` prompt; if still empty, apply a category/name fallback with lowered confidence (`<= 0.45`) so **0%** of Arabic fonts are saved with empty `arabicStyles`.
5. Clamp `tags` to max `4` items and `confidence` to `[0.0, 1.0]`.
6. Every 100 fonts (and on pause/completion), print `[vlm-v2][HEALTH]` showing `arEmpty`, `arabicStyles` distribution, top 6 tags with percentage share, and `[WARN] tag collapse` if any single tag exceeds `65%`.

---

## 8. Five-Phase Execution Plan (M0 → M4)

Every phase has an explicit **input → output → verification gate** so a fresh agent chat can finish cleanly, pause for human visual approval when needed, and hand off to the next phase without wasting compute or breaking the live catalog.

### Phase M0 — Immediate App-Side Filter Fixes & UI Preparation
- **Objective:** Fix broken filter logic immediately and prepare the UI for the new schema without waiting for the 70k rebuild.
- **Files touched:** `font-vault/src/main/snapshotSync.js`, `font-vault/src/renderer/app-adobe.js`, `font-vault/src/renderer/index.html` (and CSS if needed for filter chips).
- **Changes:**
  1. Fix `xHeight` filter mismatch in `app-adobe.js` lines 1005–1007 to support integer buckets `1/2/3` cleanly (while remaining forward-compatible if raw `xHeightRatio` is also present).
  2. Normalize and deduplicate legacy `categories` aliases (`sans` → `Sans Serif`, `serif` → `Serif`, `display` → `Display`, `mono` → `Monospace`, `handwritten` → `Handwritten`, drop `"Variable"` from categories) during hydration in `snapshotSync.js` / `app-adobe.js`.
  3. Gate `arabicStyles` strictly behind `supports_arabic` so the 8,840 non-Arabic Latin fonts never pollute Arabic style filters; map legacy duplicate tokens using Section 5.1.
  4. Add UI controls/hooks (gracefully handling zero-count until M4 rebuild) for the **10 canonical Arabic styles** and **7 Arabic technical flags** (`hasWorkingTashkeel`, `hasKashida`, `supportsPersian`, `supportsUrdu`, `supportsKurdish`, `hasArabicNumerals`, `isBilingualBalanced`).
- **Gate / Acceptance:** Syntax checks pass (`node -c`), existing `xHeight` buckets return non-zero counts (`low: 10,523`, `mid: 26,431`, `high: 21,137` on current catalog), no Latin fonts appear under Arabic styles, no duplicate category casing.

### Phase M1 — Layer 1 Offline Glyph Geometry & OpenType Deep Analyzer
- **Objective:** Extract accurate, real-shape geometric metrics and deterministic Arabic/Latin OpenType flags for every locally resolvable font (~62k+ fonts across all local sources).
- **Input:** `E:\Othman\khototi_archives`, `%APPDATA%\AdobeFontVault\fonts` (+ `vault_db.json`), `C:\Windows\Fonts`, `%LOCALAPPDATA%\Microsoft\Windows\Fonts`, `catalog-builder/raw_cache/local_ingested.json` + `catalog-builder/cache/archives`, `vault_snapshots/catalog_master.json.gz`.
- **New/Updated files:** e.g. `catalog-builder/src/analyze_geometry_v2.py` (or worker module) + `catalog-builder/src/run_geometry_v2.js` (parallel resumable driver).
- **Outputs:**
  - `vault_snapshots/font_metrics_v2.json` (raw continuous metrics + percentile-calibrated `1/2/3` buckets + technical flags, matching Section 6.1)
  - `docs/metadata/review_m1_geometry.html` (visual verification sheet showing 20 sample fonts per bucket for `xHeight`, `contrast`, `width`, `visualWeight`, and Arabic technical flags)
- **Key Implementation Requirements:**
  - Multi-face & `fvar` fix: scan ALL font faces in each archive and `fvar` axes (`wght`, `wdth`, etc.) to compute true `weightMin`/`weightMax` and `widthMin`/`widthMax` (verify `Alan Sans` no longer reports `300..300`).
  - Geometry via `fontTools` + `cv2.fillPoly` + `cv2.distanceTransform` (NOT `scipy` or `skimage`, NOT `PIL.ImageDraw` for Arabic text):
    - `xHeightRatio`: Latin outline `x`/`H` bounding-box ratio; Arabic tooth/body (`ب`/`س`/`م`) ÷ `Alef` (`ا`) ratio when Latin is absent (store script basis in `xHeightBasis`).
    - `contrastRatio`: `p90 / p15` of interior stroke diameters from `cv2.distanceTransform` on normalized rendered single-glyph masks (`O`, `H`, `n`, `ن`, `م`, `ع`). Isolated single-glyph outline rasterization via `fontTools` + `cv2.fillPoly` works cleanly **without** HarfBuzz/Raqm.
    - `widthRatio`: rendered glyph/advance width ÷ cap/alef height.
    - `inkDensity` & `visualWeight` (`100..900` calibrated optical weight).
    - `isBrokenOrSymbol`: detect empty/corrupt/PUA/dingbat-only fonts.
  - Deterministic Arabic checks (`hasTashkeelGlyphs`, `hasWorkingTashkeel` requiring both diacritic codepoints AND `GPOS` `mark`/`mkmk` anchors, `hasKashida`, `supportsPersian`, `supportsUrdu`, `supportsKurdish`, `hasArabicNumerals`, `isBilingualBalanced`).
  - Resumable checkpointing every 200–500 fonts using atomic writes.
- **Mandatory Pilot Gate:** Run a **100-font pilot** (50 diverse Arabic + 50 diverse Latin including `Alan Sans`, variable fonts, condensed/extended, thin/black, high/low contrast, and symbol fonts), generate `docs/metadata/review_m1_geometry.html`, report exact resolution rate, `Alan Sans` fix, metric distributions, and estimated full-run time, and **STOP for user approval** before running the full ~62k+ sweep.

### Phase M2 — HarfBuzz Specimen Renderer + Local VLM Classifier (RTX 4070)
- **Objective:** Produce accurate visual style, category, and mood/use-case labels offline for **100% of Arabic fonts (1,619)** + **4,000 stratified Latin fonts** (spanning popularity tiers, sources, and geometric clusters from `font_metrics_v2.json`).
- **Input:** Local font files resolved in M1, `vault_snapshots/font_metrics_v2.json`, Section 7 of this file (exact taxonomy + VLM prompt).
- **New files:**
  - Headless Electron/Chromium specimen renderer reusing `catalog-builder/src/embed_worker_app/` pattern → `catalog-builder/cache/specimens/<canonicalId>.png`
  - Local VLM runner (`catalog-builder/src/classify_vlm_v2.py`) running **`Qwen2.5-VL-3B-Instruct` in `torch.bfloat16`** (~6.5 GB VRAM on RTX 4070 12 GB, no `bitsandbytes` needed)
- **Outputs:**
  - `vault_snapshots/vlm_labels_v2.jsonl` (one JSON record per font, resumable append + skip already-classified IDs on restart)
  - `docs/metadata/review_m2_vlm.html` (visual contact sheet showing rendered specimen + VLM prediction for every pilot font, and sampled per-class verification grids after the full run)
- **Key Implementation Requirements:**
  - **Arabic shaping rule:** NEVER render Arabic text using `PIL.ImageDraw`. Use headless Electron/Chromium (native HarfBuzz + DirectWrite) with crisp black-on-white PNG strips containing properly shaped Arabic phrase with ligatures, diacritics, and numerals (e.g., `أبجد هوز حطي كلمن — خطوط عربية ١٢٣`) plus Latin sample for bilingual/Latin fonts.
  - Strict closed-vocabulary JSON parsing + validation against Section 7 with automatic retry once at temperature `0.0` on malformed output; force `arabicStyles = []` for non-Arabic fonts.
  - Check if `Qwen/Qwen2.5-VL-3B-Instruct` weights are already cached locally first; if not, report download size and confirm with user before downloading once from Hugging Face (inference itself is 100% offline).
- **Mandatory Pilot Gate:** Render & classify a **40-font pilot** (25 diverse Arabic spanning Naskh/Modern Sans/Kufi/Ruq'ah/Thuluth/Diwani/Freehand/Display + 15 diverse Latin), generate `docs/metadata/review_m2_vlm.html`, report VRAM usage, throughput (fonts/sec), JSON validity rate, and estimated total time for ~5,600 fonts, and **STOP for user visual approval** before launching the full batch.

### Phase M3 — Layer 3 PyTorch Classifier & Full 70k Metadata Merge
- **Objective:** Scale Layer 2 visual understanding to all **70,023** fonts locally in minutes and merge Layers 1 + 2 + 3 into a single canonical metadata artifact.
- **Input:** `vault_snapshots/font_embeddings.bin` + `font_embeddings_ids.json.gz` (58k 128-dim CNN vectors), `vault_snapshots/font_metrics_v2.json` (Layer 1), `vault_snapshots/vlm_labels_v2.jsonl` (Layer 2).
- **New files:** `catalog-builder/src/train_predict_metadata_v2.py` (pure PyTorch CUDA — **no `sklearn`/`scipy`/`lightgbm`**).
- **Outputs:**
  - `vault_snapshots/font_metadata_v2.json` (unified record for all 70,023 fonts, with `provenance` and `confidence` per predicted field, matching Section 6.3)
  - `docs/metadata/review_m3_coverage.html` (per-class precision/recall/F1 summary, bucket histograms, and 20 random specimen cards per Arabic style, Latin category, contrast/xHeight bucket, and mood tag)
- **Key Implementation Requirements:**
  - Align `font_embeddings.bin` + standardized Layer 1 geometric features (handling missing embeddings cleanly with a geometry-only head or masked embedding input).
  - Stratified 85/15 train/validation split implemented in pure `numpy`/`torch`.
  - Train multi-head PyTorch MLP (dropout, weight decay, class-weighted BCE/CE loss) predicting:
    - Canonical Latin category (9 classes) + optional `subStyle`
    - Mood/use-case tags (24 multi-label classes, max 4 per font)
    - Arabic style fallback only for any Arabic font missing a direct Layer 2 VLM label
  - Tune explicit **confidence thresholds** on the validation split so precision stays high (leave low-confidence tags blank rather than polluting filters).
  - Precedence rule: never overwrite a Layer 1 deterministic fact or Layer 2 direct VLM Arabic label with a Layer 3 prediction.
- **Gate / Acceptance:** Report macro-F1 & per-class precision/recall on the held-out 15% split, confidence thresholds, and final non-empty coverage across all 70,023 fonts and all 1,619 Arabic fonts, and **STOP for user review** of `docs/metadata/review_m3_coverage.html` before Phase M4 touches `catalog_master.json.gz`.

### Phase M4 — Catalog Rebuild, Verification & App Rollout
- **Objective:** Wire `font_metadata_v2.json` into the live catalog builder, rebuild gzipped snapshots, verify zero dead filters, and update UI/QA.
- **Files touched:** `catalog-builder/src/snapshotWriter.js`, `catalog-builder/src/verify_snapshots.js`, `font-vault/src/main/snapshotSync.js`, `font-vault/src/renderer/app-adobe.js`, `font-vault/src/renderer/index.html`, `docs/metadata/review_m4_audit.md`.
- **Steps:**
  1. Back up current `vault_snapshots/catalog_master.json.gz`, `foundry_db.json.gz`, and `manifest.json` before overwriting.
  2. Update `snapshotWriter.js` to consume `font_metadata_v2.json` and emit the v2 fields defined in Section 6.4 (preserving compact snapshot size and atomic `manifest.json` publish).
  3. Run snapshot rebuild and `catalog-builder/src/verify_snapshots.js` (SHA-256 + schema integrity checks).
  4. Confirm `snapshotSync.js`, `app-adobe.js`, and `index.html` project and filter every new field cleanly (10 Arabic styles, 7 Arabic tech flags, 9 canonical categories, 24 mood tags, calibrated `xHeight`/`contrast`/`width`/`visualWeight`, broken/symbol filtering).
  5. Write `docs/metadata/review_m4_audit.md` containing a complete zero-dead-filter audit:
     - Exact count returned by every filter option (total & Arabic-only)
     - Confirm zero Latin fonts under `arabicStyles`
     - Confirm `Alan Sans` `weightMin`/`weightMax` fixed
     - Confirm `xHeight` Low/Mid/High balanced (`~30/40/30`)
     - Confirm `contrast` coverage jumped from `~7%` to `~85%+`
  6. Run syntax checks (`node -c`, `python -m py_compile`) and the isolated Playwright QA suite under `qa/`.
  7. **STOP and ask the user before** rebuilding/reinstalling the desktop app (`node .\node_modules\electron-builder\cli.js --win nsis` inside `font-vault/` — `K-10`), pushing to GitHub, creating a release, or uploading snapshots to Cloudflare R2.

---

## 9. Critical Pitfalls & Rules

1. **NEVER use `PIL.ImageDraw.text()` for Arabic text.** `PIL.features.check('raqm')` is `False` on Windows, which renders disconnected, reversed Arabic letters. Always use headless Electron/Chromium (native HarfBuzz + DirectWrite) for specimen PNGs. (For Layer 1 single-glyph geometric measurements, rasterize vector outlines directly via `fontTools` + `cv2.fillPoly`.)
2. **Respect Python 3.15 compatibility.** Do **not** depend on `bitsandbytes`, `scipy`, `sklearn`, `uharfbuzz`, `skimage`, `lightgbm`, `onnxruntime`, `open_clip`, `timm`, or `llama_cpp`. Use installed `fontTools`, `cv2`, `numpy`, `PIL`, `torch` (CUDA), and `transformers`.
3. **Use `torch.bfloat16` for local VLM.** `Qwen2.5-VL-3B-Instruct` in `bf16` fits comfortably in ~6.5 GB of the RTX 4070's 12 GB VRAM with zero quantization packages. Only consider a 7B quantized model if the user installs a compatible runtime later.
4. **Zero source mutation & zero archive downloads.** Never modify, move, or delete anything in `E:\Othman\khototi_archives`, `%APPDATA%\AdobeFontVault`, or system font folders. Never download font archives from the internet.
5. **Checkpointed & resumable always.** Every long script must atomically checkpoint every 200–500 items so it resumes cleanly after interruption.
6. **Mandatory pilot + visual HTML review gates.** Never launch a 60k–70k or 5,600-font batch without first passing the pilot batch and getting user approval on its generated HTML review sheet.
7. **Windows PowerShell 5.1 & build rules.** Use `;` (not `&&`) in PowerShell 5.1. For desktop builds (`K-10`), run `node .\node_modules\electron-builder\cli.js --win nsis` inside `font-vault/`. Never touch `stash@{0}`.
8. **No unrequested pushes or uploads.** Do not upload to Cloudflare R2, push to GitHub, or create releases unless explicitly requested.
