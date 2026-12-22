# Khototi Fonts

**Browse 70,000+ Arabic & Latin fonts, identify typefaces offline, and activate them live inside Adobe Photoshop, Illustrator, and After Effects without restarting.**

[![CI & Windows Release](https://github.com/othman7071/khototi/actions/workflows/ci-release.yml/badge.svg)](https://github.com/othman7071/khototi/actions/workflows/ci-release.yml)
[![Latest Release](https://img.shields.io/github/v/release/othman7071/khototi?label=release)](https://github.com/othman7071/khototi/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4)](https://github.com/othman7071/khototi/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Khototi Fonts pairs an Electron desktop font browser (**Arabic Font Vault**, `font-vault/`) with a unified **Adobe CEP Extension** (`cep/`) so Arabic and Latin designers can discover, organize, download, and apply fonts across Creative Cloud from one lightweight, monochrome workspace.

---

## Features & Architecture

- **70,000+ Font Catalog & Instant Sync** — Compressed Cloudflare R2 snapshots with chunked 10k-row hydration (**< 1.5 s** first paint, **~1.5–2 s** full interactive index on local cache), background delta sync, SHA-256 verification, and atomic writes.
- **Automatic Mirror Fallback** — Downloads automatically fall back across all downloadable mirrors sorted by priority if a primary mirror fails, returns an empty/corrupt archive, or times out, cleaning up partial files along the way.
- **Browse, Search & Deep Filters** — Grid and MyFonts-style List views, Arabic- and diacritic-aware search (`أ إ آ → ا`, `ة → ه`, `ى → ي`), trusted-first foundries combobox, removable filter chips (`Weight`, `Width`, `x-height`, `Contrast`, `Italics`, `Case`, `Arabic styles`, `Variable`, `Color`), and Icon Fonts Only mode.
- **Curated Discovery** — Bento Home/Discover hero, Font Packs with detail banners, and Featured Foundries spotlight carousel with A–Z directory and sorting.
- **Dedicated Font Family Page** — Sticky scroll-spy tabs (`Fonts`, `Posters`, `Recommendations`, `About`, `Details`, `Glyph map`, `OpenType features`), interactive Variable Font (`fvar`) axis sliders, `cmap`-verified glyph map, verified showcase posters with a **full-size poster lightbox viewer**, and WOFF2 pre-validation.
- **Separate Download vs. Activate** — Downloading a font caches it locally without automatically activating it inside Adobe apps.
- **Offline Visual Font Identifier** — Local CNN + 58k embeddings matcher supporting file picker, drag-and-drop, and clipboard paste (`Ctrl+V`) with Arabic/Latin filtering and invert toggle.
- **Local Vault, Linked Folders & Telegram** — Import fonts, folders, archives (`.zip`, `.rar`, `.7z`), or Telegram exports (`result.json` / HTML) with instant refresh. Link-in-place watched folders never move or delete your source files. Optional Telegram MTProto (GramJS) integration stores sessions with Windows DPAPI encryption.
- **Live Adobe Creative Cloud Bridge (`cep/`)** — Activates fonts into Windows User Fonts and `C:\Program Files\Common Files\Adobe\Fonts` (`AddFontResourceW` + `WM_FONTCHANGE`). The CEP panel resolves multi-face and variable PostScript names across Photoshop, Illustrator, and After Effects with normalized fallback lookup.
- **Editorial Monochrome Light & Dark Themes** — Zero-flicker boot theming, native dark-mode controls, and built-in GitHub Releases updater inside Settings.

```mermaid
flowchart LR
    R2["Cloudflare R2 Snapshots"] --> FV["Arabic Font Vault (font-vault/)"]
    TG["Telegram Exports / MTProto (optional)"] --> FV
    LF["Local & Linked Folders"] --> FV
    FV -->|"AddFontResourceW + WM_FONTCHANGE"| WIN["Windows User Fonts & Adobe Common Fonts"]
    FV -->|"master_favorites.json"| BRIDGE["%APPDATA%/AdobeFontSync/"]
    PY["sync_engine.py"] --> BRIDGE
    BRIDGE --> CEP["Adobe CEP Panel (cep/)"]
    CEP --> PS["Photoshop / Illustrator / After Effects"]
```

---

## Installation

### Prerequisites

| Requirement | Version / Notes |
| --- | --- |
| **OS** | Windows 10 / 11 (x64) |
| **Node.js** | 22+ (only needed to run from source or build) |
| **Python** | 3.11+ (only needed for `sync_engine.py` / syntax checks) |
| **Adobe Apps** | Optional — Photoshop, Illustrator, or After Effects CC for live CEP sync |

### Option 1 — Pre-built Installer (Recommended)

Download the latest `Arabic Font Vault Setup *.exe` from **[GitHub Releases](https://github.com/othman7071/khototi/releases/latest)** and run it.

### Option 2 — Run from Source

```powershell
git clone https://github.com/othman7071/khototi.git
cd khototi/font-vault
npm install
npm start
```

### Option 3 — Build the Windows NSIS Installer

```powershell
cd font-vault
npm run dist
```

> **Windows PATH note (`K-10`):** If `npm run dist` prints `'node' is not recognized` inside `cmd.exe`, invoke `electron-builder` directly from PowerShell:
>
> ```powershell
> cd font-vault
> node .\node_modules\electron-builder\cli.js --win nsis
> ```

### Option 4 — Install the Adobe CEP Extension

Run the standalone installer script to deploy `cep/` into `%APPDATA%\Adobe\CEP\extensions\`:

```powershell
.\install.bat
```

Restart or reopen the **FontsSync** panel in Photoshop, Illustrator, or After Effects after installing or updating.

---

## Usage & Examples

### Quick Start Workflow

1. Launch **Arabic Font Vault** (`npm start` or from the Start Menu).
2. Browse or search the catalog (try Arabic queries with or without diacritics, e.g. `القاهرة` or `Cairo`).
3. Open a font family page to preview weights, adjust variable axes, click a showcase poster thumbnail to open the lightbox, or download archives (automatic mirror fallback handles dead mirrors).
4. Click **Activate in Adobe** on a downloaded or vaulted font to register it live in Windows + Adobe Common Fonts and sync it to `%APPDATA%\AdobeFontSync\master_favorites.json`.
5. Open the **FontsSync** panel inside Photoshop, Illustrator, or After Effects, select a text layer, and click a font to apply it.

### Syntax & Sanity Checks (Same as CI)

```powershell
python -m py_compile sync_engine.py
node -c font-vault/src/main/snapshotSync.js
node -c font-vault/src/renderer/app-adobe.js
node -c cep/js/main.js
```

Expected output: exits with status `0` and no syntax errors.

### Running the Isolated QA Suite

```powershell
cd qa
npm install
node .\node_modules\@playwright\test\cli.js test
```

All Playwright-for-Electron tests run inside temporary profiles and never touch your real Vault, Telegram session, Adobe activations, or system font folders.

---

## Configuration & Environment Variables

| Name / Location | Purpose |
| --- | --- |
| `FONT_VAULT_TEST_PROFILE` | Optional env var to isolate app storage into a temporary directory (used by `qa/` tests). |
| `%APPDATA%\AdobeFontSync\master_favorites.json` | Real-time bridge file read by the Adobe CEP panel (`cep/js/main.js`) with synced families, PostScript names, and faces. |
| `%APPDATA%\AdobeFontSync\vault_launcher.json` | Dynamic launcher manifest written by the app so the CEP panel can launch the desktop app with zero hardcoded user paths. |
| **Telegram API (optional)** | Configure `api_id` and `api_hash` in **Settings → Telegram Account…** (create credentials at `my.telegram.org`). Sessions are encrypted locally with Windows DPAPI (`safeStorage`). No `.env` file or hardcoded secrets are required. |

---

## Project Structure & Docs

```text
├── font-vault/          # Electron desktop app (main process, snapshot sync, OpenType parser, UI)
├── cep/                 # Unified Adobe CEP Extension (Photoshop, Illustrator, After Effects)
├── catalog-builder/     # Offline catalog build scripts (not needed to run the app)
├── qa/                  # Playwright-for-Electron test suites, crawler, and read-only catalog audits
├── docs/qa/             # QA plan, bug log, and catalog audit reports
├── sync_engine.py       # Read-only native Adobe star extractor & sync helper
├── install.bat          # Standalone CEP extension installer script
├── launch_font_vault.bat
└── .github/workflows/   # Automated CI syntax checks & Windows NSIS Release workflow
```

- **QA Plan:** [docs/qa/QA_POLISH_PLAN.md](docs/qa/QA_POLISH_PLAN.md)
- **Bug Log:** [docs/qa/BUG_LOG.md](docs/qa/BUG_LOG.md)
- **Audit Reports:** [docs/qa/reports/](docs/qa/reports/)
- **CI & Release Pipeline:** [.github/workflows/ci-release.yml](.github/workflows/ci-release.yml)

---

## Roadmap & Known Issues

- **`K-10` (Open):** Running `npm run dist` inside `cmd.exe` can fail with `'node' is not recognized`; use `node .\node_modules\electron-builder\cli.js --win nsis` from PowerShell instead.
- **`Q-03` & `Q-30` (Deferred):** Catalog-wide metadata cleanup items pending the next offline catalog rebuild.
- **Planned:** Broader automated coverage for mirror-fallback edge cases and multi-face Adobe CEP font application.

---

## Contributing & Support

- **Report a bug or request a feature:** [Open an issue](https://github.com/othman7071/khototi/issues) with your app version, Windows version, and steps to reproduce. Check [docs/qa/BUG_LOG.md](docs/qa/BUG_LOG.md) first to avoid duplicates.
- **Pull requests:** Fork the repo, create a feature branch, run the syntax checks (and `qa/` suite if UI or data flows changed), and open a PR against `main`.

### Contributors

- **othman7071** — Creator & Lead Designer
- **Gemini** ([@gemini-code-assist](https://github.com/gemini-code-assist)) — AI Engineering Co-Author

---

## License

Released under the [MIT License](LICENSE).
