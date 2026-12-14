# Khototi — Arabic Font Vault & Adobe Creative Cloud Fonts Bridge

An **Adobe Fonts / MyFonts-inspired** Windows desktop typography browser (`font-vault/`) and unified **Adobe CEP Extension** (`cep/`) for **Photoshop**, **Illustrator**, and **After Effects 2026**.

Connect directly to Telegram via **MTProto (GramJS)** or import local font folders/archives (`.zip`, `.rar`, `.ttf`, `.otf`), browse Arabic & English font families with deep typographic filtering, activate fonts live in Adobe apps without restarting, and sync favorites across all three Creative Cloud applications in real time.

---

## Features

- **Multi-Source Catalogs, Foundry Pages & Smart Filtering (`v7.0`):**
  - **FondFont.com & FontsHub.pro Catalog Browser:** Stream & search full web font catalogs (500+ FondFont & 26,000+ FontsHub entries) with live remote `@font-face` specimen previewing, one-click archive/GitHub download & Adobe activation, resumable rate-limit protection, and promo banner filtering.
  - **Downloadable Master Foundry & Multi-Language Database (`Sync Foundry DB`):** Automatically indexes **Google Fonts**, **Fontsource**, **FontSquirrel**, **Wikidata**, and **MyFonts** commercial collection catalogs (when available) alongside OpenType naming rules to populate foundry attributions and **20+ script languages** (`Arabic`, `Latin`, `Latin Extended`, `Cyrillic`, `Greek`, `Hebrew`, `Vietnamese`, `Devanagari`, `Japanese`, `Korean`, `Chinese`, etc.).
  - **MyFonts-Style `Foundries` & `Languages` Accordions + In-App Foundry Pages:** Searchable sidebar checkboxes with live counts scoped to your active source (`FontsHub`, `FondFont`, or Vault), plus clickable **`By <Foundry>`** links inside the Family Drawer opening dedicated in-app foundry showcase banners.
  - **Strict True-Arabic Verification:** Inspects `.ttf` binary glyph tables (`U+0621–U+064A`) and open catalog subsets so Arabic-styled Latin display fonts never pollute Arabic language filters while genuine Arabic families remain searchable.
  - **Fetch Missing Metadata & Full Trusted Bios:** Enriches fonts missing posters and/or descriptions with full multi-paragraph foundry and font bios from **MyFonts**, **FontsInUse**, **Wikipedia**, and **Google Fonts** (preferring trusted web descriptions over short local tags).
  - **Decluttered UI & Variable/Phrase Polish:** Consolidated Telegram & watched folders into **Sources**, moved **Vault Root Location** and **Card Thumbnail Height** into **General Settings**, trimmed duplicate Developer Mode & sidebar checkboxes, added removable saved custom phrases (`× Delete`), and fixed English variable font sliders (`font-variation-settings`).

- **MyFonts & Adobe Fonts Inspired UI (`v6.6`):**
  - **Custom Thumbnails & Interactive Web Picker:** Attach showcase images directly from User Mode via `+ Image`, drag-and-drop, or `Ctrl+V` clipboard paste; promote any poster with `Set Cover`; or browse verified web candidates across Wikipedia Specimen, Alfont, FontsInUse, Google Fonts, MyFonts, HarfLibrary, and ArFonts with scoped batch lookup (`Current Filtered View` / `Retry Unfound`).
  - **Project Collections, Specimen Copy (PNG/SVG) & Live OpenType Features:** Organize fonts into reusable project kits (`Activate Set`, `Export .zip`), package families as `.zip`, copy transparent `2x` specimen PNGs or editable vector SVGs, toggle live `GSUB` OpenType features (`salt`, `liga`, `swsh`, `ss01`–`ss20`), relocate moved watch folders, and merge split families.
  - **Interactive Variable Font Axes (`fvar`):** Automatically extracts OpenType `fvar` axes (`wght`, `wdth`, `slnt`, `opsz`, etc.) and named instances, rendering live interactive axis sliders inside the Family Detail Drawer that update `font-variation-settings` in real time.
  - **Strict Missing-Only & Language-Verified Multi-Thumbnail Web Lookup:** Searches only non-default, non-icon fonts missing thumbnails; validates Arabic vs. Latin script compatibility before downloading posters; downloads multiple verified showcase posters across catalogs with perceptual deduplication; and supports instant cancellation via the **Stop** button.
  - **Clean System/Installed Font Referencing:** Never duplicates Windows/User/CoreSync installed fonts into Vault `fonts/`, automatically relocates existing system font copies back to their OS paths, and fixes Light/Dark checkbox visibility.
  - **Smart Duplicate Photo Detection & Cleanup:** Automatically detects and removes both byte-identical renamed copies and visually identical re-encoded/resized duplicate photos (JPG vs PNG, different compression or size) via two-stage `16×16` + `64×64` perceptual pixel verification, preserving the highest-resolution local copy and freeing orphaned cache files.
  - **Multi-Source Library Manager (`Sources`):** Connect multiple local/cloud folders (`multiSelections`, live `fs.watch`, fast size+mtimeMs delta sync, Reference-in-Place), multiple Telegram channels simultaneously, and Windows/Adobe CoreSync installed fonts in one place.
  - **Effortless Usability:** Guided 3-step Welcome Screen, Drag & Drop Single-Font Tagging Modal (Auto-Detect vs. Custom Tags), Right-Click Card Context Menu, Side-by-Side Font Compare Bar/Modal, Keyboard Navigation (`Ctrl+K`, `/`, Arrows, `Enter`, `Space`, `Esc`), Clickable Adobe Creative Cloud Guide Pill, Drawer `⋯` Actions in User Mode, and **English / العربية** UI switch.
  - **OpenType Feature Glyphs Inspector & Specimen Presets:** Vector SVG `<path>` rendering for unencoded GSUB alternates/swashes/ligatures (`Copy character` / `Copy SVG`), Google Fonts Arabic specimen default & presets, and Developer manual metadata override (`manualOverride` lock).
  - Zero-flicker startup with inline synchronous pre-paint theme initialization (`<head>` inline script + `ready-to-show`).
  - Clean `300px` collapsible accordion filter sidebar (`Writing System & Language`, `Calligraphy & Styles`, `Visual Properties`, `English Classification`, `Advanced Typography & Features`) with `60px` monochrome Arabic specimen cards (`20px` connected calligraphy) and neutral range sliders for **Weight**, **Width**, and **Contrast**.
  - Dedicated **Icon Fonts** browse category separating symbol, dingbat, and PUA icon fonts out of normal font filtration while preserving clean glyph rendering.
  - **Specimen Grid Mode**, **MyFonts Type Tester Mode** (full-width live RTL/LTR rows + sequential poster filmstrips), and **Family Detail Drawer** with full weight waterfall & glyph map.
- **Authentic Poster Resolution & Web Lookup:**
  - Strict priority pairing (`Local Telegram/Folder Photos` -> `Verified Official Web Thumbnails` -> `Live @font-face Specimen Preview`).
  - Multi-image carousel arrows on Grid cards and Developer Mode tools (`🔍 Find Web Images`, `× Remove Image`, library deduplication, root storage switcher, OpenType/Canvas visual recalibration).
- **Telegram MTProto Integration:**
  - In-app DPAPI-encrypted login, built-in `SoliSpirit/mtproto` / SOCKS5 proxy support, history backfill with progress bar, and live `NewMessage` listener.
- **Live Adobe Creative Cloud Bridge:**
  - Instant font installation into Windows User Fonts + `C:\Program Files\Common Files\Adobe\Fonts` (`AddFontResourceW` + `WM_FONTCHANGE`).
  - Real-time bidirectional sync with `%APPDATA%\AdobeFontSync\master_favorites.json` watched by the CEP panel (`cep/`).
- **Built-in GitHub Releases Updater:**
  - Optional quiet startup check and one-click **Check Now / Download & Install** inside **General Settings** backed by GitHub Releases.

---

## Repository Structure

```text
├── font-vault/          # Electron desktop app (main process, MTProto, OpenType parser, UI)
├── cep/                 # Unified Adobe CEP Extension (PHXS, ILST, AEFT)
├── sync_engine.py       # Read-only native Adobe star extractor & sync helper
├── install.bat          # Standalone CEP extension installer script
├── launch_font_vault.bat
└── .github/workflows/   # Automated syntax CI & Windows NSIS Release workflow
```

---

## Running from Source

```powershell
git clone https://github.com/othman7071/khototi.git
cd khototi/font-vault
npm install
npm start
```

Or download the latest pre-built Windows installer (`Arabic Font Vault Setup *.exe`) directly from **[GitHub Releases](https://github.com/othman7071/khototi/releases)**.

### Build Windows Installer (`.exe`)
```powershell
cd font-vault
npm run dist
```

### Install Adobe CEP Extension (`cep`)
Run `install.bat` as needed to deploy the CEP panel into Adobe Creative Cloud extensions (`%APPDATA%\Adobe\CEP\extensions\`).

---

## Telegram API Setup

1. Open **Sources → Telegram Account…** (top toolbar).
2. Create API credentials (`api_id`, `api_hash`) at `my.telegram.org` (or use the built-in **Create API Key In-App** portal with SOCKS5/WARP support).
3. Enter your phone number & verification code once — your session is encrypted locally via Windows DPAPI (`safeStorage`).

---

## Contributors

- **othman7071** — Creator & Lead Designer
- **Gemini** ([@gemini-code-assist](https://github.com/gemini-code-assist)) — AI Engineering Co-Author

---

## License

[MIT](LICENSE)
