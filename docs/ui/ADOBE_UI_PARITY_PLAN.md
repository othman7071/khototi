# Adobe Fonts UI Parity & Filtering Polish Plan (`P1 → P5`)

> **Architecture:** One lightweight **Manager Agent** coordinates 5 focused subagents sequentially (fresh context per phase) so every UI, typography, and filtering change stays accurate without context drift.
>
> **Design skill reference:** Read `C:\Users\othman\.gemini\config\skills\editorial-monochrome-ui\SKILL.md` before any UI edit (calm grayscale visual hierarchy, zero-flicker boot, Light/Dark contrast discipline).

---

## 1. Goals (From User Request)

1. **Weight-accurate card/list previews:** Filtering by **Weight** (`Light`, `Regular`, `Heavy`) must **render each font card/row using that actual weight** (not just filter families that happen to contain it while still displaying Regular `400`).
2. **Adobe-matched Sample Text presets:** Replace the single hardcoded sample text input with a **multi-preset Adobe Fonts Sample Text dropdown + editable custom text** (Sentence, Alphabet, Paragraph, Numerals & Symbols, Headlines/Phrases, Custom — plus matching Arabic specimen presets when `AR` / `AR/EN` is active).
3. **Deep rescan & UI parity with Adobe Fonts:** Visit all public pages of `https://fonts.adobe.com` and tighten spacing, typography, navigation, card anatomy, Grid/List rows, filter panel, Packs, Foundries, and Family Detail page to match Adobe Fonts closely.
4. **Homogenize extra filters below the yellow arrow (keeping Foundries as-is):**
   - **Foundries** combobox stays unchanged (already matches Adobe Fonts).
   - **Arabic styles**, **Arabic features**, **Sub-styles**, and **Style & moods** must match the calm editorial monochrome Adobe tile/pill language — **zero `...` truncation**, compact counts (`1.3k`, `22.8k`), crisp Light/Dark states.
5. **Authentic calligraphic Arabic style tiles:** Each of the 10 Arabic style buttons (`Naskh · نسخ`, `Modern Sans · عصري`, `Kufi · كوفي`, `Ruq'ah · رقعة`, `Thuluth · ثلث`, `Diwani · ديواني`, `Nastaliq · نستعليق`, `Maghribi · مغربي`, `Freehand · حر`, `Display · عناوين`) renders its Arabic word in a **bundled, authentic matching typeface**!
6. **Strict page-scope rule (existing app features only):** ONLY match the UI of pages/features that already exist inside Khototi Fonts (**Home / Discover**, **Browse all**, **Recommendations / Image Identifier**, **Font packs + Pack detail**, **Foundries + Foundry detail**, **Font family detail**). Do **NOT** copy, add, or scaffold Adobe website pages or navigation items for unused functions — explicitly exclude **Account / Sign-in / Profile**, **Web Projects / Kit Manager**, **Billing / Subscriptions / Pricing / Cart**, **Licensing / Help / Marketing / Adobe App Switcher**, and **footer mega-sitemaps**.

---

## 2. Verified Codebase & Data Facts (Zero Guesswork)

- **Workspace:** `c:\Users\othman\Documents\AdobePlugins\FontsSync` (branch `main`, latest release **`v8.2.0`**).
- **Multi-weight R2 previews ALREADY exist in `vault_snapshots/catalog_master.json.gz` inside `weightManifest[]`:**
  - `hasLightPv` (`weight <= 350`): **`7,356`** families
  - `hasRegPv` (`350 < weight < 600`): **`57,443`** families
  - `hasBoldPv` (`weight >= 600`): **`10,531`** families
  - `multiPv` (`>= 2` preview weights): **`10,306`** families
  - **Current gap:** `font-vault/src/main/snapshotSync.js` (`getSlimIndexPayload`) only projects `pv` (Regular). Adding `pvL` and `pvB` immediately enables weight-accurate previews across 10k+ families with **zero snapshot rebuilds or R2 uploads!**
- **Local Arabic showcase font candidates (already on disk in `%APPDATA%\AdobeFontVault\fonts` or `E:\Othman\khototi_archives`):**
  - `naskh`: `amiri` (`previews/amiri-400-regular.woff2`) / `noto-naskh-arabic`
  - `modern-sans`: `alexandria` / `cairo` / `almarai`
  - `kufi`: `noto-kufi-arabic` / `reem-kufi`
  - `ruqah`: `aref-ruqaa`
  - `thuluth`: `am-thuluth`
  - `diwani`: `dewani`
  - `nastaliq`: `noto-nastaliq-urdu`
  - `freehand`: `lemonada` / `marhey`
  - `display-arabic`: `badeen-display` / `jomhuria`
  - `maghribi`: check local vault / `E:\Othman\khototi_archives` for the `maghribi`-tagged font(s) (or fallback gracefully to a clean Maghribi/Amiri specimen if unresolvable).
  - **Bundling strategy:** Subset each font to just its short Arabic word + joining forms + `GSUB`/`GPOS` via `fontTools.subset` (`flavor="woff2"`, `layout_features=["*"]`) → 10 tiny ~2–5 KB files (~35 KB total) under **`font-vault/src/renderer/assets/ar-styles/<slug>.woff2`** (automatically included by `font-vault/package.json` `build.files: ["src/**/*"]`). 100% offline, instant paint!
- **Key files:**
  - `font-vault/src/main/snapshotSync.js` (`getSlimIndexPayload`, line ~625–715)
  - `font-vault/src/renderer/index.html` (filters lines ~140–380, sample text bar, all routes)
  - `font-vault/src/renderer/adobe-clean.css` (Light & Dark tokens, tile grids, sidebar, cards, family page)
  - `font-vault/src/renderer/app-adobe.js` (`getFilteredFamilies`, `renderBrowsePage`, `buildFontCard`, `populateDynamicFacets`, `ensureFontFace`, `openFamilyPage`)
  - `qa/tests/` (Playwright-for-Electron E2E suite; latest run **`41 / 41`** passing)

---

## 3. Five-Phase Execution Plan (`P1 → P5`)

### Phase P1 — Deep Live Rescan of All Adobe Fonts Pages
- **Subagent:** `browser` (`Model: "flash"`)
- **Task:** Browse all public pages of `https://fonts.adobe.com`:
  1. **Browse All** (`https://fonts.adobe.com/fonts`) — capture Grid & List view anatomy, toolbar layout, **exact Sample Text preset dropdown items** (every option label & string!), Sort options, font size slider, card metadata layout, active/hover states, and left filter sidebar geometry (Classification tiles, Properties scales, OpenType tiles, Foundries).
  2. **Home / Discover** (`https://fonts.adobe.com/`) — hero layout, shelves, spacing, typography scale.
  3. **Visual Search / Recommendations** (if publicly visible) — trigger/modal/layout.
  4. **Font Packs** (`https://fonts.adobe.com/collections` + 1 Pack Detail page).
  5. **Foundries** (`https://fonts.adobe.com/foundries` + 1 Foundry Detail page).
  6. **Font Family Detail** (`https://fonts.adobe.com/fonts/montserrat` + 1 Arabic family e.g. `https://fonts.adobe.com/fonts/ibm-plex-arabic` or `noto-naskh-arabic`).
- **Deliverable:** **`docs/ui/ADOBE_FONTS_RESCAN.md`** — concise visual & structural comparison table (Adobe Fonts vs Khototi Fonts) listing:
  - Exact Sample Text preset names & sample strings (verbatim)
  - Exact font sizes, padding, border radii, button heights, card proportions, and nav heights
  - Prioritized parity gap checklist (`P0` obvious mismatch, `P1` polish, `P2` nice-to-have) for Phase P4.
- **Guardrail:** If any page requires login or shows a CAPTCHA, stop on that page and note what was publicly visible — never bypass. **Skip unused Adobe website pages** (Account/Sign-in/Profile, Web Projects, Billing/Pricing/Cart, Licensing/Help/Marketing, Adobe App Switcher, footer mega-sitemaps) so they are never documented as parity targets.

### Phase P2 — Weight-Aware Live Previews & Multi-Preset Adobe Sample Text
- **Subagent:** `self` (`Model: "inherit"`)
- **Scope:**
  1. **`font-vault/src/main/snapshotSync.js` (`getSlimIndexPayload`):**
     - Scan `f.weightManifest[]` for the best Light (`weight <= 350`, closest to `300`) and Heavy/Bold (`weight >= 600`, closest to `700`/`800`) preview `.woff2` entries.
     - Encode using the exact same `L:` / `C:` / `R:` / URL prefix compression as `pv` into optional `rowObj.pvL` and `rowObj.pvB` (omit when absent so slim payload stays compact).
     - Also emit `pvW` (numeric weight of `pv`, if helpful).
  2. **`font-vault/src/renderer/app-adobe.js`:**
     - Hydrate `previewLightUrl: ref(r.pvL)` and `previewBoldUrl: ref(r.pvB)`.
     - Add `getPreviewSpecForWeight(fam, activeWeight)`:
       - When `activeWeight === "light"` → target `300`: prefer downloaded local face `<= 350`, else variable font (`font-weight: 250; font-variation-settings: "wght" 250`), else `fam.previewLightUrl`, else primary preview + synthetic CSS `font-weight: 300` ONLY when variable.
       - When `activeWeight === "regular"` → target `400`: prefer local face `360..540`, else variable `wght 400`, else primary `previewWoff2Url`.
       - When `activeWeight === "heavy"` → target `700`/`800`: prefer local face `>= 650`, else variable `wght 800`, else `fam.previewBoldUrl`, else primary preview.
       - Always track `weightSlot` (`l`/`r`/`b`) in `ensureFontFace()` cache key (`${id}_${weightSlot}`) so switching between `Light`, `Regular`, and `Heavy` cleanly reloads the exact weight without cache collisions!
     - Apply `getPreviewSpecForWeight(fam, state.weight)` consistently across **Browse Grid cards**, **Browse List rows**, and **specimen CSS styles** (`fontWeight`, `fontVariationSettings`).
  3. **Multi-preset Sample Text bar (`index.html`, `adobe-clean.css`, `app-adobe.js`):**
     - Upgrade the single hardcoded input into an **Adobe Fonts-matched Sample Text control**:
       - Preset selector dropdown containing the exact Adobe presets captured in `docs/ui/ADOBE_FONTS_RESCAN.md` (e.g., Sentence / Alphabet / Paragraph / Numerals & Symbols / Headlines / Custom) **plus matching Arabic presets** (`AR` / `AR/EN` automatically or selectable in the same menu).
       - Editable custom text input synced live across Grid cards AND List rows (changing preset updates the input & re-renders; typing manually switches preset to `Custom`).
       - Keep **Arabic specimen fallback** smart so Latin-only cards never show empty boxes and Arabic cards show Arabic when appropriate.
- **Verification:** `node -c` on `snapshotSync.js` and `app-adobe.js`. Confirm switching Weight filter (`Light` → `Regular` → `Heavy`) swaps `.woff2` URLs / `font-variation-settings` on visible cards.

### Phase P3 — Authentic Calligraphic Arabic Style Tiles & Homogenized Extra Filters
- **Subagent:** `self` (`Model: "inherit"`)
- **Scope:**
  1. **Generate 10 bundled Arabic style `.woff2` subsets:**
     - Create `catalog-builder/src/build_ar_style_subsets.py` using `fontTools.subset` (`flavor="woff2"`, `layout_features=["*"]`, `desubroutinize=False`) — resolves each style's best representative font from `%APPDATA%\AdobeFontVault\fonts` or `E:\Othman\khototi_archives` (using `7z.exe` if archived), subsets it to the exact style label characters + joining forms, and writes **`font-vault/src/renderer/assets/ar-styles/<slug>.woff2`**:
       - `naskh` → `نسخ` (`amiri` / `noto-naskh-arabic`)
       - `modern-sans` → `عصري` (`alexandria` / `cairo`)
       - `kufi` → `كوفي` (`noto-kufi-arabic` / `reem-kufi`)
       - `ruqah` → `رقعة` (`aref-ruqaa`)
       - `thuluth` → `ثلث` (`am-thuluth`)
       - `diwani` → `ديواني` (`dewani`)
       - `nastaliq` → `نستعليق` (`noto-nastaliq-urdu`)
       - `maghribi` → `مغربي` (inspect `maghribi`-tagged font in catalog/vault first!)
       - `freehand` → `حر` (`lemonada` / `marhey`)
       - `display-arabic` → `عناوين` (`badeen-display` / `jomhuria`)
     - Verify every generated `.woff2` exists, is valid (`> 500` bytes), and contains the exact Unicode chars for its Arabic word.
  2. **Redesign `#flt-ar-styles` into Adobe-style 2-column calligraphic tiles (`af-ar-tile`):**
     - Declare `@font-face` rules for `ARStyle_naskh` .. `ARStyle_display_arabic` in `adobe-clean.css` (pointing to `./assets/ar-styles/<slug>.woff2`).
     - Match the exact proportions, borders, hover, and active ink states of `af-m-tile` (Classification) and `af-ot-tile` (OpenType features) above the yellow arrow:
       - Top: large crisp **Arabic word** rendered in its **matching calligraphic font** (`dir="rtl"`).
       - Bottom: clean English label (`Modern Sans`, `Naskh`, `Kufi`, `Ruq'ah`, `Thuluth`, `Diwani`, `Nastaliq`, `Maghribi`, `Freehand`, `Display`) + subtle compact count (`1.3k`, `84`, `61`) — **zero `...` truncation!**
  3. **Homogenize the other extra sections below the yellow arrow (leave Foundries combobox untouched!):**
     - Add a `formatCompactCount(n)` helper (`1,308` → `1.3k`, `22,827` → `22.8k`, `84` → `84`).
     - Restyle **`Arabic features` (`#flt-ar-tech`)**, **`Sub-styles` (`#flt-substyles`)**, and **`Style & moods` (`#flt-tags`)** to harmonize seamlessly with Adobe Fonts' clean grayscale aesthetic: consistent border radius, subtle monochrome count badge, balanced padding, clean `active` inversion in **both Light and Dark mode**, no cramped wrapping or ellipsis clipping.
- **Verification:** `node -c` on `app-adobe.js`, confirm all 10 `.woff2` files exist under `font-vault/src/renderer/assets/ar-styles/` with valid sizes, and zero ellipsis clipping in the sidebar.

### Phase P4 — Full-App Adobe Fonts UI Parity Pass
- **Subagent:** `self` (`Model: "inherit"`)
- **Scope:** Work through the prioritized `P0` / `P1` parity checklist in `docs/ui/ADOBE_FONTS_RESCAN.md` across all pages (`index.html`, `adobe-clean.css`, `app-adobe.js`):
  - Header / Nav bar (spacing, active underline/indicator, search bar & icon-identifier button)
  - Browse All (toolbar alignment, Show images toggle, Grid cards, List filmstrip rows, filter sidebar collapse/expand, `Expand all` / `Collapse all` footer)
  - Home / Discover (hero typography, shelf headers & card proportions)
  - Recommendations / Image Identifier
  - Font Packs & Pack Detail
  - Foundries & Foundry Detail
  - Font Family Detail (sticky scroll-spy tab bar, type tester rail, weight waterfall rows, glyph map, OpenType cards, posters lightbox, About/Details)
- **Strict preservation rules:**
  - **Do NOT add unused Adobe pages or chrome:** never add Account/Sign-in/Profile pages, Web Projects/Kit Managers, Billing/Pricing/Cart, Licensing/Help/Marketing pages, Adobe App Switchers, or footer mega-sitemaps. Only polish pages and controls that Khototi actually uses.
  - Do **NOT** break or remove: Local Vault, Linked Folders, Telegram integration, Showcase Poster Lightbox, Separate Download vs Activate, Live Adobe Activation, Dark Mode zero-flicker boot, `v8.2.0` v3 filters/synonyms.
  - Zero horizontal overflow at `900×600`, `1920×1080`, and `3840×2160`.
  - Keep Light **and** Dark mode WCAG contrast crisp on every modified control.

### Phase P5 — Automated Parity Tests, Screenshot Audit & Full QA Suite
- **Subagent:** `self` (`Model: "inherit"`)
- **Scope:**
  1. Run `node -c` on all modified JS files (`snapshotSync.js`, `app-adobe.js`, etc.).
  2. Create **`qa/tests/p5-adobe-ui-parity.spec.js`** (isolated `dev-local` profile) asserting:
     - **Weight-aware previews:** switching Weight filter between `Light`, `Regular`, and `Heavy` updates card font-face URLs / `font-variation-settings` / rendered weight (with at least several families switching to a distinct `pvL` / `pvB` preview URL or variable `wght`).
     - **Sample Text presets:** preset dropdown opens, lists multiple Adobe presets + Arabic presets, selecting a preset updates `#af-sample-text` and live card text in both Grid and List views, manual typing switches to `Custom`.
     - **10 Arabic style calligraphic tiles:** all 10 `ARStyle_*` `@font-face` entries report `status === "loaded"` in `document.fonts`, and zero tile labels overflow/truncate (`scrollWidth <= clientWidth`).
     - **Extra filters homogenized:** `#flt-ar-styles`, `#flt-ar-tech`, `#flt-substyles`, `#flt-tags` render cleanly with compact counts and zero horizontal overflow in both Light and Dark mode.
  3. Capture visual screenshots into `docs/ui/screenshots/`:
     - `browse-light-grid.png`, `browse-dark-grid.png`, `browse-weight-heavy.png`, `browse-sample-dropdown.png`, `browse-extra-filters-expanded.png`, `browse-list-view.png`, `home.png`, `packs.png`, `foundries.png`, `family-montserrat.png`, `family-arabic.png`.
  4. Run the **full Playwright QA suite** (`qa/`) and report exact pass/fail counts + links to screenshots.
- **STOP Guardrail:** Do **NOT** rebuild the NSIS installer, upload to R2, or commit/push to GitHub until the user visually reviews and approves the screenshots!

---

## 4. Manager + Subagents Model & Slash Command Matrix

| Role / Phase | Subagent Type | Recommended Model | Slash Command |
| --- | --- | --- | --- |
| **Manager (new chat)** | Coordinator | **Gemini 4 Neon (High)** | **`/goal`** |
| **P1 — Adobe Fonts Rescan** | `browser` | `"flash"` *(default for browser)* | — |
| **P2 — Weight Previews & Sample Text** | `self` | `"inherit"` *(Neon High)* | — |
| **P3 — Calligraphic Tiles & Filter Polish** | `self` | `"inherit"` *(Neon High)* | — |
| **P4 — Full-App UI Parity Pass** | `self` | `"inherit"` *(Neon High)* | — |
| **P5 — Parity Tests, Screenshots & QA** | `self` | `"inherit"` *(Neon High)* | — |

---

## 5. Critical Guardrails
- **Existing app features only:** NEVER copy or add unused Adobe website pages/nav items (Account/Profile/Sign-in, Web Projects, Billing/Pricing/Cart, Licensing/Help/Marketing, App Switcher, footer mega-sitemaps).
- Keep **Foundries** combobox behavior and layout unchanged.
- Never mutate `E:\Othman\khototi_archives`, `vault_snapshots/catalog_master.json.gz`, or `stash@{0}`.
- Never upload to Cloudflare R2, rebuild the installer, or commit/push to GitHub before the user reviews P5 screenshots.
- Respect Windows PowerShell 5.1 syntax (`;` not `&&`) and `K-10` build workaround if later asked to rebuild.
