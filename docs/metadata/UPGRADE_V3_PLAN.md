# Option 3 High-Accuracy Local Metadata Upgrade Plan (v3 · `U1 → U5`)

> **Goal:** Upgrade Khototi Fonts metadata accuracy from **~75%** (v2: `Qwen2.5-VL-3B` + 57k CNN) to **~90–96%** — **100% locally on your RTX 4070 (12 GB)**, zero paid APIs, zero archive downloads. Keep [docs/metadata/README.md](README.md) as the single schema/taxonomy reference (10 Arabic styles, 9 canonical categories, 24 tags, 7 Arabic technical flags).

---

## 1. Exact v2 Failure Diagnosis (Verified Hard Numbers)

| Bottleneck | What Actually Happened in v2 | Exact Numbers |
| --- | --- | --- |
| **Arabic teacher collapse** (`Qwen2.5-VL-3B`) | 96% of Arabic fonts collapsed into just 2 styles; rare calligraphy/display nearly vanished. | `modern-sans`: **969**, `naskh`: **423** vs `kufi`: **8**, `ruqah`: **8**, `freehand`: **8**, `display-arabic`: **1**, `maghribi`: **0** (out of `1,451` Arabic). |
| **Latin teacher collapse** (`Qwen2.5-VL-3B`) | Dumped almost everything into 3 buckets, starving rare categories. | `Script`: **1,679**, `Sans Serif`: **1,306**, `Serif`: **870** vs `Display`: **42**, `Handwritten`: **18**, `Slab Serif`: **3** (out of `3,945` Latin). |
| **Dead mood tags** | 15 of 24 tags got almost zero VLM positives, forcing M3 to disable them (`threshold: 1.01`). | `Art Deco`: **2**, `Tech & Futuristic`: **1**, `Graffiti`: **1**, `Horror`: **0**, `Inline & Shaded`: **0**, `Sports`: **0**. |
| **Weak visual encoder** (`font_embeddings.bin`) | Tiny **57k-param CNN** trained for exact font-ID lookup (and missing ~11k fonts) couldn't separate subtle serifs, slabs, brush strokes, or Kufi vs Naskh. | M3 held-out category accuracy capped at **74.88%** (`Serif` F1 = **`0.59`**). |

---

## 2. Option 3 Architecture & Exact Local AI Model Stack

### Hardware & Disk Headroom (Verified)
- **GPU:** NVIDIA GeForce RTX 4070 (**12 GB VRAM**), CUDA verified (`torch 2.15.0+cu132`, `transformers 5.24.1`)
- **CPU / RAM:** Intel Core i5-13400 (10C/16T), **64 GB RAM**
- **Free Disk:** **`75.5 GB`** free on `C:` | **`307.7 GB`** free on `E:` (store large FP16 embedding caches on `E:\Othman\khototi_v3_cache\`!)
- **Python:** Python `3.15.2` — **NO** `bitsandbytes`, `scipy`, `sklearn`, `lightgbm`, `uharfbuzz`, `skimage`. Use `torch`, `transformers`, `numpy`, `cv2`, `fontTools`, `PIL` (**`raqm=False` — NEVER render Arabic with `PIL.ImageDraw`!**).

```mermaid
flowchart LR
    subgraph L1["Deterministic Layer 1 (fontTools)"]
        GEO["font_metrics_v2.json + isMonospace / isSymbolOrIcon patch"]
    end

    subgraph VENC["Modern Pretrained Vision Encoders (RTX 4070, bf16)"]
        DINO["facebook/dinov2-base (768-dim, shape & stroke geometry)"]
        SIG["google/siglip2-so400m-patch14-384 (1152-dim + zero-shot 24 tags & 9 cats)"]
    end

    subgraph TEACH["Higher-Accuracy Labels (Option 3)"]
        OL["Ollama qwen2.5vl:7b (Q4, focused prompts — NO 24-tag distraction!)"]
        ANC["5-Min Arabic Anchor Picker (100-150 human clicks across 10 Arabic styles)"]
    end

    subgraph MERGE["Phase U4 Pure-PyTorch CUDA Probes"]
        MLP["1,920-dim (DINOv2 + SigLIP2) + Layer 1 Multi-Head Ensemble"]
    end

    GEO & DINO & SIG --> TEACH
    DINO & SIG & GEO & OL & ANC --> MLP
    MLP --> OUT["vault_snapshots/font_metadata_v2.json -> snapshotWriter.js"]
```

### Exact Local AI Models Used

| Role | Exact Model | Runtime / Precision | Peak VRAM | Why It's Chosen |
| --- | --- | --- | --- | --- |
| **Shape & Stroke Encoder** | `facebook/dinov2-base` | `transformers` (`torch.bfloat16`) | ~0.4 GB | Best-in-class 768-dim visual geometry (serif feet, slabs, Kufi angles, brush edges, hollow/inline strokes). |
| **Semantic & Zero-Shot Tag Encoder** | `google/siglip2-so400m-patch14-384` *(fallback: `google/siglip2-base-patch16-384`)* | `transformers` (`torch.bfloat16`) | ~1.8 GB | 1152-dim semantics + **zero-shot multi-prompt scoring for ALL 24 tags & 9 categories** across all ~61.4k fonts — revives all 15 dead tags immediately! |
| **Focused VLM Teacher** | `qwen2.5vl:7b` *(optional tie-breaker: `gemma3:12b`)* | **Ollama** (`Q4_K_M`, HTTP `127.0.0.1:11434/api/chat` via stdlib `urllib`) | ~6.0 GB *(~8.1 GB for `gemma3:12b`)* | Much sharper Arabic + rare Latin discrimination than 3B, zero `bitsandbytes` needed on Python 3.15, and freed from the 24-tag prompt distraction! |
| **70k Classifier** | Custom Pure-PyTorch Multi-Head MLP + Linear Probes | `torch` CUDA (`RTX 4070`) | < 0.5 GB | Trained on 1,920-dim (`DINOv2 + SigLIP2`) + Layer 1 geometry; trains & infers all 70k fonts in ~1–2 min. |

---

## 3. Five-Phase Execution Plan (`U1 → U5`)

Every phase has a **pilot gate**, **resumable checkpointing**, and clear outputs. Keep existing `catalog-builder/cache/specimens/` PNGs (~5,410 files) intact!

### Phase U1 — Vision Embeddings (`DINOv2` + `SigLIP2`) + Zero-Shot 24 Tags + Deterministic `Monospace`/`Symbol` Patch
- **Objective:** Replace the weak 57k CNN with 1,920-dim `DINOv2 + SigLIP2` embeddings for all ~61,410 locally resolvable fonts, generate calibrated zero-shot scores for **all 24 tags + 9 categories**, and add deterministic `fontTools` `isMonospace` / `isSymbolOrIcon` flags.
- **Deterministic Layer 1 Patch (`fontTools`):**
  - `isMonospace`: `post.isFixedPitch == 1` OR advance-width coefficient of variation `< 0.03` across present Latin test glyphs (`i, l, m, w, M, W, 0..9`).
  - `isSymbolOrIcon`: `< 15` usable Latin+Arabic codepoints OR `> 60%` PUA/dingbat/symbol codepoints.
  - Save to `vault_snapshots/font_metrics_v3_patch.json` (never mutate `font_metrics_v2.json` destructively).
- **Streaming Render + Embed Pipeline:**
  - Reuse existing `catalog-builder/src/render_specimens_v2.js` Electron/HarfBuzz worker pattern (native DirectWrite Arabic shaping — **never `PIL.ImageDraw`!**).
  - Process pending fonts in resumable chunks of **1,000** (`PAUSE_U1` / `Ctrl+C` pause support): keep the existing 5,410 PNGs in `catalog-builder/cache/specimens/`, delete temporary chunk PNGs right after embedding so `C:` disk stays clean.
  - Embed each chunk with **`facebook/dinov2-base`** (768-dim, L2-normalized) + **`google/siglip2-so400m-patch14-384`** (1152-dim, L2-normalized) at `batch_size=32`, `bf16` (~30–60 min total for 61.4k fonts on RTX 4070).
  - Compute **multi-prompt zero-shot SigLIP2 cosine scores** (3–5 rich descriptive typography prompts averaged per tag!) for all **24 tags** and all **9 categories**.
- **Outputs:**
  - `E:\Othman\khototi_v3_cache\vision_embeddings_v3.bin` (FP16 `[N, 1920]`: `[dinov2(768), siglip2(1152)]`) + `vision_embeddings_v3_ids.json`
  - `vault_snapshots/siglip2_scores_v3.json` (zero-shot 24-tag + 9-category scores per `canonicalId`)
  - `vault_snapshots/font_metrics_v3_patch.json` (`isMonospace`, `isSymbolOrIcon`)
  - `docs/metadata/review_u1_siglip2.html` (top-15 sample fonts per tag for ALL 24 tags + Monospace/Symbol verification!)
- **Mandatory Pilot Gate (200 fonts):** First run on 200 diverse fonts (incl. known Mono, Symbol, Arabic, Art Deco, Horror, Graffiti, Inline, Comic, Slab, Blackletter), report VRAM/speed/ETA for 61.4k, verify `review_u1_siglip2.html`, and **STOP** before running the full 61.4k sweep. *(Confirm Hugging Face download size before downloading `dinov2-base` / `siglip2-so400m-patch14-384` once.)*

### Phase U2 — Ollama `qwen2.5vl:7b` Focused Teacher Labeling (~6,000 Fonts)
- **Objective:** Replace collapsed 3B labels with sharp, balanced **focused** `qwen2.5vl:7b` labels (NO 24-tag distraction — SigLIP2 handles all 24 tags!).
- **Setup:** Check if Ollama is installed & running (`http://127.0.0.1:11434`). If missing, stop and tell the user to install Ollama (`winget install Ollama.Ollama`) and pull `ollama pull qwen2.5vl:7b` (~6.0 GB). *(Optional tie-breaker on uncertain Arabic: `ollama pull gemma3:12b`.)*
- **Smart Stratified Selection (~6,000 fonts total):**
  - **100% locally resolvable Arabic fonts** (~1,451–1,619).
  - **~4,500 SigLIP2-stratified Latin fonts** — deliberately oversampling rare classes using U1 SigLIP2 scores so the model sees plenty of every class: `>= 300` `Slab Serif`, `>= 400` `Display`, `>= 350` `Handwritten`, `>= 250` `Monospace`, `>= 250` `Blackletter`, `>= 150` `Symbol & Icon`, plus balanced `Sans Serif`, `Serif`, and `Script`.
- **Focused Prompts (NO 24 tags in prompt!):**
  - **Arabic prompt:** asks ONLY for `categories` (1), `arabicStyles` (1–2 exact slugs from the 10 canonical styles, never empty), and `confidence`.
  - **Latin prompt:** asks ONLY for `categories` (1–2), `subStyle` (1 or null), and `confidence`.
- **Outputs:**
  - `vault_snapshots/vlm_labels_v3.jsonl` (resumable, `PAUSE_U2` / `Ctrl+C`, `fsync` per line, `[vlm-v3][HEALTH]` every 100 fonts)
  - `docs/metadata/review_u2_vlm7b.html` (visual sample grid across every category & Arabic style)
- **Mandatory Pilot Gate (40 fonts: 20 diverse Arabic + 20 rare/diverse Latin):** Verify speed (fonts/s), VRAM, real recall on `kufi`/`ruqah`/`display-arabic`/`freehand` and `Slab Serif`/`Handwritten`/`Display`/`Blackletter`, and **STOP** for approval before launching the full ~6,000 batch.

### Phase U3 — 5-Minute Local Arabic Anchor Picker (Human-in-the-Loop Boost to ~95%)
- **Objective:** Give the Arabic style classifier rock-solid human ground truth across all **10 Arabic styles** in **~5 minutes** (~100–150 clicks total).
- **Deliverable:** Lightweight local Node + HTML tool `catalog-builder/src/arabic_anchor_picker.js` serving `http://127.0.0.1:4177`:
  - Uses DINOv2 embeddings + `vlm_labels_v3.jsonl` to surface diverse candidate clusters (prioritizing underrepresented styles like `kufi`, `ruqah`, `thuluth`, `diwani`, `nastaliq`, `maghribi`, `freehand`, `display-arabic`).
  - Displays crisp rendered HarfBuzz PNGs with instant 1-click keyboard/button labels (`1–9, 0` for the 10 Arabic styles, `S` to skip/unclear).
  - Auto-saves every click to `vault_snapshots/arabic_anchors_v3.json` (resumable; live counter per style showing `target 10–15` each).
  - **STOP** when the user clicks "Done" and reports counts per style.

### Phase U4 — Pure-PyTorch 1,920-dim Probes + Calibrated 24-Tag Ensemble → `vault_snapshots/font_metadata_v2.json`
- **Objective:** Train high-accuracy pure-PyTorch CUDA classifiers on **`DINOv2 (768) + SigLIP2 (1152) + Layer 1 geometry`** and merge everything into `vault_snapshots/font_metadata_v2.json` (preserving the exact Section 6.3 schema so `snapshotWriter.js` works cleanly!).
- **Modeling Rules (`catalog-builder/src/train_predict_metadata_v3.py`, NO `sklearn`/`scipy`):**
  1. **5-fold stratified CV + untouched 15% validation split** (leak-free comparison vs v2's `74.88%` accuracy / `Serif F1 = 0.59`).
  2. **Deterministic Overrides:** `isMonospace === true` → `Monospace`; `isSymbolOrIcon === true` → `Symbol & Icon` (never let a neural head override exact glyph math!).
  3. **Arabic Style Classifier (10 classes):** Trained on `arabic_anchors_v3.json` (**4× sample weight**) + `vlm_labels_v3.jsonl` (1× weight). Human anchors always win verbatim (`provenance: "human_anchor"`).
  4. **Latin Category & subStyle Classifier (9 classes + 9 subStyles):** Trained on balanced `vlm_labels_v3.jsonl` (class-balanced loss, dropout, weight decay, 5-seed ensemble).
  5. **Hybrid 24-Tag Calibrated Ensemble:** Z-score normalized **SigLIP2 multi-prompt zero-shot scores** calibrated against visual percentiles + compatibility guards (e.g., `Typewriter & Code` only on Monospace/Slab-mono, `Western & Slab` guarded by slab/serif visual score, `Arabic`-safe suppression so normal Arabic doesn't collapse onto `Decorative & Fantasy`). Keep **ALL 24 tags alive**, max **4 tags/font**, calibrated confidence thresholds.
- **Outputs:**
  - `vault_snapshots/font_metadata_v2.json` (all 70,023 fonts, Section 6.3 compatible)
  - `catalog-builder/cache/v3_eval_metrics.json`
  - `docs/metadata/review_u4_accuracy.html` (side-by-side v2 vs v3 F1/accuracy table + **20 random font cards per category, per Arabic style, and per tag**!)
- **Mandatory Review Gate:** Report exact held-out accuracy & F1 improvement over v2 (`74.88%`), distribution of all 9 categories / 10 Arabic styles / 24 tags, and **STOP** for user visual review of `review_u4_accuracy.html`.

### Phase U5 — Catalog Rebuild, Monotype Search Synonyms, Audit, R2 & Release
- **Steps:**
  1. Back up current `vault_snapshots/catalog_master.json.gz`, `foundry_db.json.gz`, `manifest.json` to `backups\pre_u5_<date>\`.
  2. Run `node catalog-builder/src/snapshotWriter.js --rebuild-existing` (**verifying `weightManifest: 59,586`, `posterUrls: 404`, and `manifest.json` embeddings/checksums are ALL preserved!**).
  3. Run `node catalog-builder/src/verify_snapshots.js`.
  4. Add the **60 Monotype keyword search synonyms** inside `font-vault/src/renderer/app-adobe.js` (e.g. `classy`/`sophisticated`/`fashion` → `Luxury & Elegant`, `cartoon`/`bubble` → `Comic & Bubble`, `scary`/`spooky` → `Horror & Dark`, `wedding`/`bridal` → `Signature & Wedding`, `neon`/`glow`/`outline` → `Inline & Shaded`, etc.) and expose `subStyle` (`Rounded`, `Stencil`, `Pixel`, `Geometric`, etc.) cleanly in filter chips.
  5. Write `docs/metadata/review_u5_audit.md` (zero-dead-filter audit across all 10 Arabic styles, 7 Arabic tech flags, 9 categories, 24 tags, `xHeight`/`contrast`/`width`) + run `node -c`, `python -m py_compile`, and `qa/` Playwright tests.
  6. **STOP and ask before** uploading to Cloudflare R2 (`upload_to_r2.js`), rebuilding/reinstalling the desktop app (`node .\node_modules\electron-builder\cli.js --win nsis` per `K-10`), or pushing/releasing on GitHub.

---

## 4. Antigravity Model & Command Cheat Sheet

| Phase | Local GPU Model (RTX 4070) | Recommended Antigravity Model | Slash Command |
| --- | --- | --- | --- |
| **U1 Pilot** (200 fonts) | `dinov2-base` + `siglip2-so400m-patch14-384` | **Gemini 4 Neon (High)** | Plain prompt *(stops for review)* |
| **U1 Full** (61.4k sweep) | `dinov2-base` + `siglip2-so400m-patch14-384` | **Gemini 4 Hydrogen (Medium)** | **`/goal`** |
| **U2 Pilot** (40 fonts) | Ollama `qwen2.5vl:7b` | **Gemini 4 Neon (High)** | Plain prompt *(stops for review)* |
| **U2 Full** (~6,000 batch) | Ollama `qwen2.5vl:7b` | **Gemini 4 Hydrogen (Medium)** | **`/goal`** |
| **U3 Anchor Picker** (5 min) | Local HTML + DINOv2 clusters | **Orchestrator (Neon)** | Plain prompt *(interactive)* |
| **U4 Train & Merge** | Custom PyTorch CUDA MLP | **Gemini 4 Neon (High)** | **`/boost`** |
| **U5 Rebuild & Audit** | None (Node + Playwright) | **Orchestrator (Neon)** | **`/goal`** |

---

## 5. Critical Guardrails
- **NEVER use `PIL.ImageDraw` for Arabic text** (`raqm=False` on Windows) — always use the headless Electron/HarfBuzz worker.
- **Keep `E:\Othman\khototi_archives` untouched** (read-only) and keep the existing ~5,410 PNGs in `catalog-builder/cache/specimens/`.
- **Put huge caches on `E:\Othman\khototi_v3_cache\`** (`307.7 GB` free) rather than filling `C:`.
- **Never commit** `.bin` embeddings, `.jsonl`, `font_metadata_v2.json`, backups, or R2 credentials to Git. Never touch `stash@{0}`.
- **Always preserve `weightManifest` (`59,586`), `posterUrls` (`404`), and `manifest.json` `checksums`/`embeddings`** on every `snapshotWriter.js` rebuild.
