# Khototi Fonts — Arabic & Latin Font Vault + Adobe Creative Cloud Bridge

An **Adobe Fonts / MyFonts-inspired** Windows desktop typography browser (`font-vault/`) and unified **Adobe CEP Extension** (`cep/`) for **Photoshop**, **Illustrator**, and **After Effects**.

Explore **70,000+ Arabic & Latin font families**, import local folders, archives, or Telegram exports, identify fonts offline from any screenshot, activate fonts live inside Adobe apps without restarting, and keep favorites synced across Creative Cloud in real time.

---

## What's in v8.1.0

- **70,000+ Font Catalog & Instant Sync:**
  - Powered by compressed **Cloudflare R2** snapshots with chunked 10k-row hydration for responsive startup (**< 1.5 s** first paint, **~1.5–2 s** full catalog interactive on local cache).
  - Automatic background delta sync, SHA-256 verification, atomic `.tmp` + rename writes, and clean recovery from offline states or corrupted caches.
- **Browse, Search & Deep Typographic Filters:**
  - **Grid View** and **MyFonts-style List View** (poster filmstrips above specimen rows) with viewport-only lazy card font and poster loading.
  - **Arabic- & Diacritic-Aware Search** normalizing Arabic tashkeel, tatweel, hamza/alef variants (`أ إ آ → ا`, `ة → ه`, `ى → ي`), and Latin diacritics, with clean empty states and one-click filter reset.
  - **Trusted-First Searchable Foundries Combobox**, full removable filter chips across every property (`Weight`, `Width`, `x-height`, `Contrast`, `Italics`, `Case`, `Styles count`, `Arabic styles`, `Variable`, `Color`), **Variable Fonts** filtering, and dedicated **Icon Fonts Only** mode.
- **Curated Discovery:**
  - **Home / Discover** bento hero and curated shelves with full-bleed poster cards.
  - **Font Packs** centered grid with clean ellipsis, dedicated Pack Detail banners, and Arabic `أب` glyph tiles.
  - **Featured Foundries** spotlight carousel (word-boundary clamping with `Read more` / `Read less`), A–Z directory, sorting, and dedicated Foundry Detail pages.
- **Dedicated Font Family Page:**
  - Sticky scroll-spy tabs: **Fonts**, **Posters**, **Recommendations**, **About**, **Details**, **Glyph map**, and **OpenType features**.
  - Interactive **Variable Font Axes (`fvar`)** sliders, separate **Download** vs. **Activate in Adobe** buttons (downloading never auto-activates), and deduplicated style waterfall rows.
  - **`cmap`-Verified Glyph Map** showing only available weights and genuine font glyphs (no system Arabic fallback leakage) with live hover/click inspector.
  - **Script-Aware OpenType Features** with verified before/after CSS & glyph previews and collapsible long lists.
  - **Verified Showcase Posters** automatically filtering dead or cross-origin-blocked hosts, plus clean multi-source font & foundry descriptions with zero boilerplate.
  - **WOFF2 Header/Table Pre-Validation** blocking corrupt, empty, or zero-length-`glyf` preview fonts before Chromium decodes them.
- **Offline Visual Font Identifier:**
  - Local CNN + 58k embeddings matcher supporting **file picker**, **drag-and-drop**, and **clipboard paste (`Ctrl+V`)**.
  - Arabic/Latin script filtering, invert toggle, automatic downscaling for huge images (e.g. `8000×8000`), and graceful handling of blank/non-image files.
- **Local Vault, Linked Folders & Telegram Integration:**
  - Import fonts, folders, archives (`.zip`, `.rar`, `.7z`), or Telegram exports (`result.json` / HTML) from the Vault, Account dropdown, or Settings modal with **instant UI refresh** (no restart needed) and clear skipped/corrupt file counts.
  - **Link-in-Place Watched Folders:** Source files are **never moved or deleted**; live `fs.watch` and **Sync Linked Folders** keep the Vault updated, and removing a folder in Settings stops watching it.
  - **Synced Favorites** across local Vault and merged catalog families, persisting cleanly across restarts.
  - Optional **Telegram MTProto (GramJS)** integration with DPAPI-encrypted session storage and SOCKS5/MTProto proxy support.
- **Live Adobe Creative Cloud Bridge & CEP Extension (`cep/`):**
  - Activates fonts live into Windows User Fonts + `C:\Program Files\Common Files\Adobe\Fonts` (`AddFontResourceW` + `WM_FONTCHANGE`) and cleanly removes them on deactivation.
  - Real-time bidirectional sync with `%APPDATA%\AdobeFontSync\master_favorites.json` and background launcher manifest at `%APPDATA%\AdobeFontSync\vault_launcher.json` (zero hardcoded user paths).
- **Editorial Monochrome Light & Dark Themes:**
  - Zero-flicker boot theme script, native dark-mode control theming (`color-scheme`), and WCAG contrast-audited UI across all 9 routes.
  - Built-in **GitHub Releases** updater inside Settings.

---

## Repository Structure

```text
├── font-vault/          # Electron desktop app (main process, snapshot sync, OpenType parser, UI)
├── cep/                 # Unified Adobe CEP Extension (Photoshop, Illustrator, After Effects)
├── catalog-builder/     # Offline catalog build scripts (not needed to run the app)
├── qa/                  # Playwright-for-Electron test suites, crawler, and read-only catalog audits
├── docs/qa/             # QA plan, bug log (BUG_LOG.md), and audit reports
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

> **Windows PATH note:** If `npm run dist` reports `'node' is not recognized` inside `cmd.exe`, invoke `electron-builder` directly from PowerShell:
> ```powershell
> cd font-vault
> node .\node_modules\electron-builder\cli.js --win nsis
> ```

### Install Adobe CEP Extension (`cep`)

Run `install.bat` to deploy the CEP panel into `%APPDATA%\Adobe\CEP\extensions\`.

### Running the QA Suite

```powershell
cd qa
npm install
node .\node_modules\@playwright\test\cli.js test
```

All QA tests run inside isolated temporary profiles (`FONT_VAULT_TEST_PROFILE`) and never touch your real Vault, Telegram session, Adobe activations, or system font folders.

---

## Telegram API Setup (Optional)

1. Open **Settings → Telegram Account…**.
2. Create API credentials (`api_id`, `api_hash`) at `my.telegram.org` (or use the in-app portal with proxy support).
3. Enter your phone number & verification code once — your session is encrypted locally via Windows DPAPI (`safeStorage`).

---

## Contributors

- **othman7071** — Creator & Lead Designer
- **Gemini** ([@gemini-code-assist](https://github.com/gemini-code-assist)) — AI Engineering Co-Author

---

## License

[MIT](LICENSE)
