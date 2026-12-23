# Parity QA Investigation Report — Points 4, 2 & 5

> Follow-up investigation on minor visual review items from the Adobe Fonts UI Parity & Filtering Polish Pass (`P1 → P5`).
> Related docs: [ADOBE_UI_PARITY_PLAN.md](./ADOBE_UI_PARITY_PLAN.md) · [ADOBE_FONTS_RESCAN.md](./ADOBE_FONTS_RESCAN.md) · [screenshots/](./screenshots/)

---

## Report 1 — Point 4: Font Count Discrepancy (`Montserrat · 20 fonts` on Browse vs. `18 fonts` on Family Detail)

### Root Cause
The Browse card and the Family Detail page compute the font count from two different rules for **undownloaded variable fonts**:

1. **Catalog source data (`vault_snapshots/catalog_master.json.gz`):**
   - `montserrat` has `isVariable: true`, `stylesCount: 20` (reflecting the 18 static weights + 2 variable font files), and `weightManifest.length === 18` (`Thin` through `Black Italic`, 9 weights × upright/italic).
2. **Browse card (`20 fonts`):**
   - [snapshotSync.js](../../font-vault/src/main/snapshotSync.js#L748-L750) projects slim-index `st` for variable fonts using `Math.max(stylesCount, weightManifest.length)` → `Math.max(20, 18) = 20`.
   - [app-adobe.js](../../font-vault/src/renderer/app-adobe.js#L1275-L1278) (`buildFontCard`) renders `stylesN = Math.max(fam.stylesCount || 1, fam.faces?.length || 0)` → **`20 fonts`**.
3. **Family Detail header (`18 fonts`):**
   - [app-adobe.js](../../font-vault/src/renderer/app-adobe.js#L2890-L2893) (`openFamilyPage`) initially computes the exact same `stCount = 20` and sets `#af-fam-styles-count` to `· 20 fonts`.
   - However, later in [app-adobe.js](../../font-vault/src/renderer/app-adobe.js#L3162-L3163), after building the waterfall rows from `fam.faces` (which comes from the 18 `weightManifest` entries: `3` preview-ready + `15` locked), it **overwrites** `#af-fam-styles-count`:
     ```js
     const totalDisplayedRows = Math.max(1, activeFaces.length + lockedFaces.length);
     $("af-fam-styles-count").textContent = `· ${totalDisplayedRows} ${totalDisplayedRows === 1 ? "font" : "fonts"}`;
     ```
     This replaces `20 fonts` with **`18 fonts`**.

### Scope Across Catalog
- Affects **`877` variable families** in `catalog_master.json.gz` whenever undownloaded (where `isVariable === true` and `stylesCount > weightManifest.length`), e.g.:
  - `Montserrat`: `20` (Browse) vs `18` (Detail)
  - `Advent Pro`: `18` vs `6`
  - `Albert Sans`: `18` vs `2`
  - `Afacad Flux`: `10` vs `1`
  - `AR One Sans`: `5` vs `4`
  - `Afacad`: `10` vs `8`
  - `Agrave Pro`: `7` vs `1`
  - `Akshar`: `5` vs `1`
  - `Alan Sans`: `8` vs `1`
  - `Alegreya`: `12` vs `10`
- Non-variable families are unaffected because [snapshotSync.js](../../font-vault/src/main/snapshotSync.js#L750) already prefers `weightManifest.length` for non-variable entries.

### Recommended Fix (when ready)
Choose one single source of truth so Browse and Family Detail always agree:
- **Option A (recommended — match rendered weight rows):** In [snapshotSync.js](../../font-vault/src/main/snapshotSync.js#L578-L580) and [snapshotSync.js](../../font-vault/src/main/snapshotSync.js#L748-L750) (and [app-adobe.js](../../font-vault/src/renderer/app-adobe.js#L1275-L1277)), when `weightManifest.length > 0` and the font isn't locally downloaded with expanded variable instances, prefer `weightManifest.length` (or only override `#af-fam-styles-count` on line 3163 when `isDownloadedFamily` expands `fvar` named instances).
- **Option B (match catalog total):** On [app-adobe.js](../../font-vault/src/renderer/app-adobe.js#L3162-L3163), use `Math.max(stCount, totalDisplayedRows)` for undownloaded variable families so both screens show `20 fonts`.

---

## Report 2 — Point 2: Unloaded / Gray Placeholder Thumbnail in Montserrat's List Filmstrip Slot 2

### Root Cause (Two Compounding Bugs)
Inspecting `poster_cache.json` (`qa/.profiles/.../electron/poster_cache.json`) shows Montserrat cached 5 Behance URLs from Bing Images via [posterEnricher.js](../../font-vault/src/main/posterEnricher.js#L378-L452):

| Slot | URL | HTTP Status | Content-Type | Size |
|---:|---|---:|---|---:|
| 1 | `https://mir-s3-cdn-cf.behance.net/project_modules/fs/bd0555167941841.646255ba5f412.jpg` | `200` | `image/jpeg` | `205,901 B` |
| **2** | **`https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/9c8676130165747.617a346929d69.jpg`** | **`404`** | **`image/png`** | **`6,243 B`** |
| 3 | `https://mir-s3-cdn-cf.behance.net/project_modules/1400/007c2a112778101.601acce47cf6f.jpg` | `200` | `image/jpeg` | `76,287 B` |
| 4 | `https://mir-s3-cdn-cf.behance.net/project_modules/1400/b11e8a167941841.646255badc55e.jpg` | `200` | `image/jpeg` | `188,731 B` |
| 5 | `https://mir-s3-cdn-cf.behance.net/project_modules/1400/4dd3e8167941841.64627578b4f8e.gif` | `200` | `image/gif` | `734,022 B` |

1. **Behance CloudFront 404 returns a valid `image/png` placeholder (`onload` fires instead of `onerror`):**
   - [posterEnricher.js](../../font-vault/src/main/posterEnricher.js#L394-L448) caches image URLs scraped from Bing without issuing a `HEAD` status check.
   - For broken `max_3840_webp/*.jpg` URLs, Behance's CloudFront (`x-cache: Error from cloudfront`) responds with **HTTP `404`**, **but with `Content-Type: image/png` and a valid `6,243`-byte `1400×500` light-gray placeholder PNG** containing a faint centered broken-image icon.
   - Because the response body decodes as a valid PNG, Electron/Chromium fires `im.onload` rather than `im.onerror` in [app-adobe.js](../../font-vault/src/renderer/app-adobe.js#L1185-L1186) and [app-adobe.js](../../font-vault/src/renderer/app-adobe.js#L980-L981), so `im.onerror = () => im.remove()` never removes it.
   - Across the QA `poster_cache.json`, **`5 / 53` cached Behance URLs** returned `404` (`4` returned `application/json`, which `onerror` did remove; `1` returned Behance's `404 image/png` placeholder, which slipped through).
2. **Secondary CSS layout quirk (why slot 2 stretched extra wide in [browse-list-view.png](./screenshots/browse-list-view.png)):**
   - [adobe-clean.css](../../font-vault/src/renderer/adobe-clean.css#L1811-L1818) sets `flex: 0 0 144px; height: 84px;` on `.af-list-thumbs-strip img` without an explicit `width: 144px` or `min-width: 144px`.
   - Because Flexbox's default `min-width: auto` on `<img>` uses the transferred aspect-ratio width, Behance's `1400×500` (`2.8:1`) placeholder PNG expanded slot 2 to **`235px`** (`84 × 2.8`), overriding `flex-basis: 144px`.

### Recommended Fix (when ready)
1. **In [posterEnricher.js](../../font-vault/src/main/posterEnricher.js#L454-L465):** Run a quick parallel `HEAD` verification (with short timeout) on the final top `<= 5` candidate URLs before caching them, rejecting any URL where `res.status !== 200` (optionally also rejecting `project_modules/max_3840_webp/*.jpg` mismatches and bumping `CACHE_VERSION` from `4` to `5` to flush stale 404 entries).
2. **In [adobe-clean.css](../../font-vault/src/renderer/adobe-clean.css#L1811-L1818):** Add `width: 144px; min-width: 144px;` to `.af-list-thumbs-strip img` so ultra-wide images never stretch beyond the uniform `144×84px` filmstrip cell width.

---

## Note (Point 5 — `.gitignore` & Bundled Arabic Style `.woff2` Files)

- Line 34 of [.gitignore](../../.gitignore#L34) has a global `*.woff2` ignore rule (`# Installers, Packages & Large Font Archives`).
- Because of that rule, the 10 new tiny calligraphic subset files (`46.1 KB` total) under `font-vault/src/renderer/assets/ar-styles/*.woff2` are currently **untracked and ignored by Git** (though `electron-builder` will still package them locally via `build.files: ["src/**/*"]`).
- **Action needed before committing/pushing:** Add the negation rule below directly after `*.woff2` in [.gitignore](../../.gitignore#L34) so all 10 bundled Arabic style subsets are tracked in Git:
  ```gitignore
  *.woff2
  !font-vault/src/renderer/assets/ar-styles/*.woff2
  ```
