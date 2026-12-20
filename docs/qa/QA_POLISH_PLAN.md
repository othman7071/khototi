# Khototi Fonts — Deep QA & Polish Plan (handoff document)

> **For the next model:** this file is self-contained. Read it fully before you touch code.
> It covers the project context, the user's hard rules, the agreed decisions, the test strategy,
> the known bugs, and a dedicated **Experimentation Room** (section 12) where you have freedom.
> Keep the bug log (`docs/qa/BUG_LOG.md`) and experiment log (`docs/qa/EXPERIMENTS.md`) up to date as you go.

---

## 0. Status at handoff

| Item | Value |
| :--- | :--- |
| App | **Khototi Fonts** (package name `arabic-font-vault`, product name "Arabic Font Vault"), Electron 35 |
| Released version | **v8.0.1**, tagged and published at https://github.com/othman7071/khototi/releases/tag/v8.0.1 |
| `main` | `f53d5d4` (pushed). Includes the import-folder refresh fix `e81c999`. |
| QA branch | **`qa/polish`**, created from `main`. **All QA work goes here.** |
| Cloud catalog | Cloudflare R2, public read-only base URL `https://pub-8e6672a32a1c4bd0a685fdab126b8148.r2.dev/snapshots/v8` (76,065 objects, about 2.9 GB) |
| Local catalog (dev) | `vault_snapshots/` in the repo root: `manifest.json`, `catalog_master.json.gz` (70,023 fonts), `popularity_and_packs.json.gz`, `foundry_db.json.gz`, `font_embeddings.bin`, `font_embeddings_ids.json.gz`, `previews/*.woff2` (76,059 files) |
| Old stash | `stash@{0}` "pre-main-merge" holds old unrelated working-tree edits. **Do not pop or drop it** without asking the user. |

---

## 1. Project map

### 1.1 Repository layout
| Path | Role |
| :--- | :--- |
| `font-vault/` | The Electron desktop app (what we are testing) |
| `font-vault/src/main/index.js` | Main process: window, ~85 `ipcMain.handle` IPCs, folder watchers, and the audit hooks `FONT_VAULT_ADOBE_AUDIT` / `FONT_VAULT_SMOKE_TEST` |
| `font-vault/src/main/preload.js` | `window.fontVault` bridge (IPC allow-list; event channels at the bottom) |
| `font-vault/src/main/snapshotSync.js` | Catalog loader (local dev dir, then cache, then R2), `getDiscoverBootPayload`, `getSlimCatalogIndexJson`, `syncSnapshotsFromRemote`, mirror downloads (`downloadMirrorForFont`) |
| `font-vault/src/main/vaultStore.js` | Local vault DB, `importLocalSources` (folders, files, archives, Telegram exports), activation, dedup |
| `font-vault/src/main/foundryService.js` | **Runtime** description + foundry logo/banner fetcher (MyFonts `suggest.json`, Typewolf, FontsInUse, Wikipedia, Google Fonts, Adobe Fonts, Bing images). Cache file `foundry_cache.json`, `CACHE_VERSION = 7` |
| `font-vault/src/main/fontParser.js` | opentype.js parsing: faces, `cmap`, glyph outlines, features, `fvar` |
| `font-vault/src/main/paths.js` | All on-disk locations (see 1.3) |
| `font-vault/src/main/posterEnricher.js` | Thumbnail/poster enrichment |
| `font-vault/src/renderer/index.html`, `app-adobe.js` (~2,950 lines), `adobe-clean.css` | The Adobe-Fonts-style UI |
| `font-vault/src/shared/visualDescriptor.js`, `font_cnn_weights.json` | Offline image-to-font identifier (CNN + 58,756 embeddings) |
| `cep/` | Adobe CEP panel (`index.html`, `js/main.js`, `CSXS/manifest.xml`). Installed copy: `%APPDATA%\Adobe\CEP\extensions\com.fontssync.adobe` |
| `catalog-builder/` | Offline pipeline that builds `vault_snapshots/` and uploads to R2 (`src/upload_to_r2.js`). **Out of scope for QA**, except read-only audits. |

### 1.2 UI routes (in `app-adobe.js`)
`navigate(route)` at about line 423. Top nav: `browse`, `recommendations`, `packs`, `foundries`, `about` (labelled **Vault**). Other views: Font (family) page, Pack detail, Foundry detail, Settings modal (gear icon), Account dropdown (`dd-*` buttons).
Render functions: `renderHomePage`, `renderBrowsePage`, `renderPacksPage`, `renderFoundriesPage`, `renderVaultPage`, and the family page renderer (search for `af-fam-`).
Boot sequence (`boot()`, near the end of the file): local vault state → Stage 1 discover payload (auto R2 sync if no snapshot) → Stage 2 full catalog index → background R2 delta check.

### 1.3 Where the app writes on disk (from `paths.js`)
| Constant | Default location | Test-mode requirement |
| :--- | :--- | :--- |
| `DEFAULT_VAULT_DATA_DIR` | `%APPDATA%\AdobeFontVault` (`vault_db.json`, `config.json`, `snapshot_cache/`, `v8_fonts/`, `v8_archives/`, `foundry_cache.json`, `fonts/`, `downloads/`, `posters/`) | Redirect into the sandbox |
| Electron `userData` | `%APPDATA%\arabic-font-vault` (Chromium caches, `poster_cache.json`, Local Storage) | Redirect with `app.setPath("userData", …)` **before** `app.ready` |
| `ADOBE_SYNC_DIR` | `%APPDATA%\AdobeFontSync` (`master_favorites.json`, `vault_launcher.json`, used by the CEP panel) | Redirect |
| `ADOBE_COMMON_FONTS_DIR` | `C:\Program Files\Common Files\Adobe\Fonts` | **Never write here in tests.** Redirect. |
| `USER_WIN_FONTS_DIR` | `%LOCALAPPDATA%\Microsoft\Windows\Fonts` | **Never write here in tests.** Redirect. |
| `ADOBE_CORESYNC_DIR` | `%APPDATA%\Adobe\CoreSync\plugins\livetype` | Read-only in tests |

> [!CAUTION]
> Activation currently writes real font files into Windows/Adobe font folders. A test run that clicks "Activate" **without** the redirect would install fonts on the user's real system. Q0 must add the guard **before** any crawler runs.

### 1.4 Commands (Windows PowerShell 5.1; there is no `&&`, use `;` and `if ($?) { … }`)
| Task | Command |
| :--- | :--- |
| Run the app (dev) | `node .\font-vault\node_modules\electron\cli.js .\font-vault` |
| Existing v8 audit | `$env:FONT_VAULT_ADOBE_AUDIT="1"; node .\font-vault\node_modules\electron\cli.js .\font-vault` (prints `ADOBE_AUDIT_OK {json}`) |
| Syntax check | `node -c <file.js>` |
| Build installer | `Push-Location font-vault; node .\node_modules\electron-builder\cli.js --win nsis; Pop-Location` (`npm run dist` **fails**, because npm scripts can't find `node` on this machine) |
| GitHub CLI | Always pass `--repo othman7071/khototi` (`gh` can't find `git` on PATH) |
| Search code | `rg` is **not installed**. Use `Select-String` or `git grep`. |

---

## 2. Hard rules from the user (non-negotiable)

1. **Ask before guessing.** When a request is vague, or there are several valid routes, ask the user (multiple-choice questions). The user explicitly wants this: "you are the professional, always ask."
2. **Fix policy:** auto-fix **clear bugs** (crashes, freezes, broken features, wrong data). **Ask first** before changing design or behaviour, or removing any feature, file or data.
3. **Isolated test profile only.** Never touch the real vault, Telegram data, Adobe activations, or system font folders.
4. **No releases, no version bumps, no pushes to `main`, no R2 uploads, no tags.** Work stays on the local `qa/polish` branch until the user reviews it. Ask before pushing `qa/polish` to GitHub.
5. **Phased work.** Start each phase with a short plan, run one phase per user turn, and finish with a report. The user found that bundling many requests into one turn led to half-done features.
6. **Verify every change:** run `node -c` on edited JS, re-run the relevant automated test, and re-run the full suite at the end of each round.
7. **Commits** go on `qa/polish`, one logical fix per commit, with a message like `fix(area): …`, ending with the trailer
   `Co-authored-by: Gemini <200291788+gemini-code-assist@users.noreply.github.com>`.
8. **Secrets:** never commit R2 access keys, Telegram `API_HASH`/session strings, or tokens. Run `git grep` for secrets before every push.
9. **No hard-coded machine/conversation paths** in shipped code (see bug K-01).
10. **Don't kill the user's running app instances** without saying so. Use your own test instances.

---

## 3. Agreed decisions

| Topic | Decision |
| :--- | :--- |
| Fixing | Auto-fix clear bugs; ask before design/behaviour changes or removals |
| Test data | Isolated profile only |
| Priority order | 1. Font page → 2. Descriptions & foundry data → 3. Vault / import / Telegram → 4. Browse & filters → 5. Speed & freezes → 6. Recommendations (identify) → 7. Packs & Foundries → 8. Adobe plugin |
| Adobe panel | Test the app-side bridge automatically, and give the user a manual Photoshop checklist (section 13) |
| Releases | None. Keep everything on `qa/polish` for review |

---

## 4. Process: the test → triage → fix → re-test loop

```mermaid
flowchart LR
    A["Run suite"] --> B["Triage into BUG_LOG"]
    B --> C["Fix one group (P0 first)"]
    C --> D["Re-run affected tests + full suite"]
    D --> A
    D -->|"round clean"| E["Round report to user"]
```

**Severity**
| Level | Meaning | Examples |
| :--- | :--- | :--- |
| **P0** | Crash, freeze, data loss, or touching the real system | Window hangs; import deletes source files; test writes to `C:\Windows\Fonts` |
| **P1** | Feature broken | Variable slider does nothing; filter returns wrong set; button does nothing |
| **P2** | Wrong or misleading data | Description from another font; junk foundry name; wrong style count |
| **P3** | Cosmetic / polish | Text cut mid-word, misalignment, inconsistent spacing |

**`docs/qa/BUG_LOG.md` format** (one row per bug, never delete rows; mark them fixed or won't-fix):

| ID | Sev | Area | Title | Repro (steps / test name) | Evidence (screenshot/log path) | Status | Fix commit |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |

Use the prefix `K-` for known bugs (section 10) and `Q-` for newly found ones.

**Round report** (to the user, end of each phase): what was tested, pass/fail counts, bugs found and fixed by severity, open questions, and screenshots of visible changes.

---

## 5. Q0 — Test harness (do this first)

### 5.1 Goals
- Drive the **real** Electron app automatically (click, type, scroll, keyboard, screenshots).
- Start from a guaranteed **clean, isolated profile** on every run.
- Collect signals automatically: console errors/warnings, `pageerror`, unhandled rejections, failed requests/fonts/images, main-thread freezes, renderer crashes, memory.

### 5.2 Recommended stack
- **Playwright for Electron** (`playwright` package, `_electron.launch`) in a **separate folder** `qa/` at the repo root with its own `package.json`, so it never ends up inside the installer (electron-builder only packs `font-vault/src/**`).
- Use `@playwright/test` as the runner, with HTML report, traces on failure, and screenshots on failure.
- Fall back to the existing `webContents.executeJavaScript` style only if Playwright can't attach.

### 5.3 App changes needed for testability (small, guarded by env vars)
| Env var | Effect | Exists? |
| :--- | :--- | :--- |
| `FONT_VAULT_TEST_PROFILE=<dir>` | `app.setPath("userData", <dir>/electron)`; `paths.js` uses `<dir>/AppData/...` for **all** constants in 1.3, including the Adobe/Windows font dirs (redirected to `<dir>/fake-system-fonts/...`) | **No — add it** |
| `FONT_VAULT_DISABLE_LOCAL_SNAPSHOTS=1` | `getLocalDevSnapshotsDir()` returns `null`, to simulate a real first-time user who has no `vault_snapshots/` | **No — add it** |
| `FONT_VAULT_SNAPSHOT_URL=<url>` | Overrides the R2 base URL (use `http://127.0.0.1:9` to simulate offline) | **Yes** (`snapshotSync.js`) |
| `FONT_VAULT_DISABLE_TELEGRAM=1` | Never contact Telegram in tests | **No — add it** (check how Telegram auto-connects in `index.js`) |
| `FONT_VAULT_AUDIT_OUT=<dir>` | Where the audit writes screenshots | **No.** Replaces the hard-coded path (K-01) |

Also:
- Retire or rewrite the stale `FONT_VAULT_SMOKE_TEST` block in `index.js` (K-02). It targets v7 DOM ids.
- Consider moving audit/smoke code out of shipped `index.js` into `qa/`, or at least make sure it's inert without the env var (it is today, but it bloats the main file). **Ask before deleting.**

### 5.4 Test scenarios (profiles)
| Scenario | Setup |
| :--- | :--- |
| `dev-local` | Test profile + local `vault_snapshots/` (fast, deterministic) |
| `first-run-r2` | Test profile + `FONT_VAULT_DISABLE_LOCAL_SNAPSHOTS=1` (real R2 download path) |
| `offline` | Test profile + no local snapshots + `FONT_VAULT_SNAPSHOT_URL=http://127.0.0.1:9` |
| `returning-user` | Re-launch an existing test profile (cache hit + background delta check) |
| `corrupt-cache` | Truncate `snapshot_cache/catalog_master.json.gz` in the test profile, then launch |

### 5.5 Fixtures (`qa/fixtures/`; downloaded fonts go in the git-ignored `qa/fixtures/.cache/`)
Use **open-licence (OFL) fonts only**, downloaded at fixture-build time, never committed:
- Latin static: Inter (several weights), Roboto
- Arabic static: Cairo, Amiri, Noto Naskh Arabic
- Bilingual: IBM Plex Sans Arabic
- Variable: Roboto Flex or Inter variable (`wght` + other axes); Cairo variable
- Corrupt: zero-byte `.ttf`, truncated `.otf`, a `.ttf` that is actually a PNG
- Archives: `.zip` with nested folders, `.rar`, `.7z`, password-protected `.zip`, archive containing no fonts
- Paths: Arabic folder name (`خطوط تجريبية`), emoji, spaces, a 200+ character path
- A mini **Telegram export**: `result.json` + `files/` with font archives + photos (copy the structure that `parseTelegramJsonExport` / `loadTelegramExportFromDir` expects in `vaultStore.js`)
- Bulk: a generated folder with about 2,000 font copies (renamed) for stress tests

### 5.6 Automatic signals to collect on every test
- `page.on("console")` at level error/warning; `page.on("pageerror")`; Electron `render-process-gone`; main-process stderr.
- `page.on("requestfailed")` and HTTP ≥ 400 responses for images/fonts.
- **Freeze detector:** inject a `PerformanceObserver` for `longtask` entries over 200 ms, plus a heartbeat (`setInterval` 250 ms). Flag gaps over 1 s.
- `document.fonts` load failures (OTS errors appear in the console as "Failed to decode downloaded font").
- Memory: `process.memoryUsage()` of main + `performance.memory` of the renderer, sampled every 30 s.

---

## 6. Q1 — Auto-clicker crawler

For each route and sub-view (Browse, Recommendations, Packs, Pack detail, Foundries, Foundry detail, Font page for 10 sample fonts — Latin, Arabic, bilingual, variable, Telegram/local, not-downloaded, downloaded — Vault, Settings modal, Account dropdown):
1. Collect every visible interactive element (`button, a, [role=button], [role=tab], input, select, [onclick], .af-*` cards, chips, carousel arrows).
2. Click each one (skip external-link openers, but assert they call `openExternalUrl` with a valid `https` URL). After each click, record: DOM mutation count, URL/route change, new console errors, longtask over 200 ms, and a screenshot on anomaly.
3. **Dead-button rule:** a click causing zero DOM mutations, no route change, and no IPC call counts as a P1 suspect. Verify manually before logging.
4. Stress variants: double-click, 10 rapid clicks, click during the catalog-loading phase, Back right after a click, resizing the window to 900×600 and 1920×1080.
5. **Guard:** stub destructive IPCs in crawl mode (delete, uninstall, clear cache, sign-out) unless the test explicitly targets them.

---

## 7. Q2 — Scripted feature tests (in priority order)

Each bullet is a check with an expected result. Items marked **(history)** are bugs the user reported in earlier sessions. Confirm they are really fixed. Regressions here matter most to the user.

### 7.1 Font page (priority 1)
- Opening a font from any card (Browse grid, Browse list, pack, foundry, Vault, identify results) opens the **same** family page, and Back returns to the exact previous route and scroll position.
- Sticky tabs **Fonts / Posters / Recommendations / About / Details / Glyph map / OpenType features**: clicking scrolls to the section; scrolling updates the active tab (scroll-spy) **(history)**.
- **Styles list:** no duplicated weights **(history)**. For a not-downloaded font, only real preview styles appear first and stay crisp, and the remaining styles are greyed/blurred with a "Download to preview" message **(history)**. Ready-to-preview styles must **not** be blurred **(history)**.
- **Download** fetches from the font's mirrors, extracts archives, and uses the fonts **inside** the archive. Afterwards the style list shows the **real** downloaded faces **(history)**.
- **Activate** is a separate button next to Download. It's disabled until downloaded, and downloading does **not** auto-activate **(history)**.
- **Variable slider:** shown only for real variable fonts (`fvar` present). Greyed out when not downloaded. Works smoothly on Latin **and** Arabic fonts (no choppy jumps) **(history)**. Not shown for static families **(history)**. The variable filter in Browse must match the same definition **(history)**.
- **Glyph map:** the weight dropdown lists **only downloaded/available weights** **(history)**. Switching weight re-renders the same category **without collapsing** the map **(history)**. Categories follow Adobe's set (Uppercase, Uppercase Extended, Lowercase, …, Arabic) **(history)**. Only glyphs present in the font's `cmap` are shown. Arabic glyphs must come from **this** font, not a fallback font **(history)**. The large preview cell updates on hover/click.
- **OpenType features:** only features the font really has. Before/after samples must visibly differ and be correct (see K-05). Arabic fonts show Arabic features (`init`, `medi`, `fina`, `rlig`, `ss0x`, …). A "Show more" button collapses long lists **(history)**.
- **Posters:** no preview text drawn over thumbnails **(history)**. Hovering a thumbnail does nothing (no preview-text overlay) **(history)**. Thumbnails belong to the font (not random) **(history)**.
- **About:** description reads cleanly (no promo boilerplate (K-03), no stacked blank lines **(history)**, no unfinished sentences). The foundry block shows the **foundry's** description, not a copy of the font description (K-04). A short Google Fonts sentence must not replace a richer description **(history)**.
- **Details:** style count equals real faces **(history: "some fonts say they have more fonts than they have")**, plus languages, designer, foundry link.

### 7.2 Descriptions & foundry data (priority 2) — see Q3 for the catalog-wide audit
- Sample at least 300 fonts (top-popular 100, Arabic 100, random 100). For each, call the real `foundryService` path in the test profile (cold cache) and store the raw source plus the final text.
- Re-check the user's reference fonts: **Raleway, Montserrat, Inter, Asap, Rousseau Deco, Allkin, Excrallik**, and foundries **Pangram Pangram, Zeta Fonts, Monotype, Indian Type Foundry, Linotype, Adobe, Denustudio, Illustration Ink**.
- Cache health: delete `foundry_cache.json`, fetch, re-fetch (must hit the cache), then bump the version (must invalidate). Truncated cached text must never be served **(history: "unfinished sentences … cached descriptions interfering")**.

### 7.3 Vault, import & Telegram (priority 3)
- Import files / folder / archives / Telegram export from **every** entry point (Vault buttons, Account dropdown, Settings modal). New families appear **without restarting** (fix `e81c999`; verify), and the toast reports the right count.
- Corrupt files are skipped with a clear message (no crash, no infinite spinner).
- Source files are **never moved or deleted** (default `linkImportedFoldersInPlace`). Verify by hashing the source folder before and after.
- Linked-folder watcher: add/remove a font in a linked folder → the Vault updates. "Sync folders" works. Removing a linked folder in Settings stops watching it.
- Duplicate import (same folder twice) creates no duplicate families.
- Telegram fonts are displayed and merged with catalog entries **(history)**. Telegram is disabled in tests, so only the export-import path is tested.
- Favourites and activation state persist across restarts.

### 7.4 Browse, search & filters (priority 4)
- Search in Latin and Arabic, partial words, diacritics, and queries with no results (empty state). Clearing search restores the list.
- Every filter group: selecting an option shows the **selected state** on that option **(history)**, adds a chip, and updates the count. Removing the chip or "clear all" restores everything.
- Foundry filter works as **search + dropdown** **(history)**, lists **all letters** (not only "A") **(history)**, puts trusted foundries first and the rest after **(history)**, and contains no junk names (K-06).
- The Variable filter really filters **(history)**. Icon fonts are hidden by default and shown only via the "icons only" option **(history)**.
- Grid/list switch: list mode shows thumbnails above fonts (MyFonts-style; the one approved deviation from Adobe) **(history)**. Thumbnails keep loading after a mode switch **(history)**.
- Paging (not infinite scroll) **(history)**, sort options, preview-text input and size slider apply to every card, and card size stays consistent across window sizes **(history)**.
- Lazy thumbnail loading only for the viewport plus a margin **(history)**.

### 7.5 Speed & freezes (priority 5) — see Q5 for targets

### 7.6 Recommendations / image identify (priority 6)
- Paste, drag-and-drop and file-picker input; Arabic/Latin script switch; invert option; reset.
- Huge image (8000×8000), tiny image, transparent PNG, non-image file, and an image with no text. None of these may hang the window.
- Clicking a result opens the right font page.

### 7.7 Packs & Foundries (priority 7)
- The packs grid is centred; Arabic packs show `أب` tiles **(history)**; pack detail shows the banner, the description below it, and font tiles **(history)**.
- Foundries page: the spotlight carousel (dots, arrows, "Read more" with no mid-word cut, K-07), the "All foundries" list, sort, the foundry detail page (list/grid toggle, preview text, size, sort), and "Visit website" links.
- Foundry **logos and banners** belong to *Phase 2D (saved for later)*. Log bugs only, and don't redesign them.

### 7.8 Adobe plugin (priority 8)
- App side: activation writes to the (redirected) Adobe/Windows font dirs plus `ADOBE_SYNC_DIR` files; the `adobe-activation-changed` event updates the header "N Active" badge; deactivation removes files cleanly; favourites go to `master_favorites.json`.
- CEP panel files (`cep/js/main.js`): static review for errors, and a check that it reads the same `vault_launcher.json` / `master_favorites.json` schema the app writes.
- Manual Photoshop part: section 13.

### 7.9 Settings, theme & misc
- Every Settings button; theme toggle on **every** page (no unreadable dark-on-dark text); "Open data folder"; Adobe Common Fonts permission flow (stub in tests); the active-count badge.

---

## 8. Q3 — Catalog-wide data-quality audit (read-only scripts in `qa/audits/`)

Inputs: `vault_snapshots/catalog_master.json.gz`, `foundry_db.json.gz`, `popularity_and_packs.json.gz`, plus the runtime description samples from 7.2. Output: `docs/qa/reports/<audit>.md` with counts and the first 50 examples for each rule.

| Audit | Rules (start here; extend freely) |
| :--- | :--- |
| **Descriptions** | Promo/boilerplate phrases (`typewolf`, "consider supporting", "subscribe", "cookie", "click here", "free download", "all rights reserved"); text mentions a different family name than the font; foundry text equal or 80% similar to the font text; 3+ consecutive newlines; ends mid-word or without terminal punctuation; under 60 characters while a longer source exists; mixed languages in one sentence (scraper junk) |
| **Foundry names** | Dates (`23 Jun`), version/style tokens (`160 Std`), digits-only, URLs or domains (`177Studio.com`), sentence-like (more than 5 words, or contains verbs like "download"), case/punctuation duplicates (`177Studio` vs `177Studio.com`), single characters |
| **Counts** | `stylesCount` vs `weightManifest.length` vs real faces after download (sample 50 downloads); `isVariable` vs presence of `fvar` in the preview `.woff2` |
| **Previews** | Decode **every** `previews/*.woff2` with fontkit/opentype.js; flag zero-length `glyf`, missing `cmap`, empty files (K-08 `allkin-400-regular.woff2`) |
| **Thumbnails** | HEAD-check a stratified 2,000-URL sample of `posterUrlFallback`/poster candidates; list dead domains (K-09 Font Squirrel) |
| **OpenType samples** | Check every entry in `OT_LABELS` (`app-adobe.js` ≈ line 1559): `before !== after` visually and semantically (K-05) |
| **Families** | Junk family names (`UPDATED`, `Download`, `Free`), duplicate families differing only by case/suffix, empty `scripts` |

> [!IMPORTANT]
> Audits are **read-only** against `vault_snapshots/`. If a fix needs catalog data changes (for example, cleaning junk foundry names), make it in the **app** (display-time filtering) or propose a catalog-builder change. Rebuilding or re-uploading the catalog needs the user's approval (no R2 uploads in this phase).

---

## 9. Q4 robustness and Q5 performance

### Q4 — robustness checklist
Offline start; R2 slow (throttle) or 404 for one file; corrupt cache; 2,000-font folder import; corrupt/zero-byte fonts; 200+ character and Arabic/emoji paths; RTL text in every input (search, preview text); window at 900×600 and 4K; dark mode on every page; 30-minute crawler session (memory growth); closing the window mid-download or mid-import, then relaunching (no corrupt state).

### Q5 — performance targets (measure first, then tune; report before/after)
| Metric | Target |
| :--- | :--- |
| Cold start to first paint | < 2 s |
| Full 70k catalog interactive (`state.catalogLoaded`) | < 6 s (dev-local) |
| Route switch | < 300 ms |
| Open family page | < 800 ms |
| Glyph map first render (large CJK/Arabic font) | < 1 s, no longtask > 500 ms |
| Browse scroll | No longtask > 200 ms while scrolling 5 pages |
| Image identify | < 1 s on a 1080p image |
| Memory growth over 30-min crawl | < 150 MB |

Tools: Playwright tracing, `contentTracing` in Electron, the `longtask` observer, and `performance.mark/measure` added behind a `FONT_VAULT_PERF=1` flag.

---

## 10. Known issues at handoff (seed the bug log with these)

| ID | Sev | Area | Issue | Hint |
| :--- | :--- | :--- | :--- | :--- |
| K-01 | P2 | Code | `FONT_VAULT_ADOBE_AUDIT` writes screenshots to a hard-coded path from an old AI conversation (`C:\Users\othman\.gemini\antigravity\brain\...\scratch`) inside shipped `index.js` (≈ line 268) | Use `FONT_VAULT_AUDIT_OUT` or `os.tmpdir()` |
| K-02 | P3 | QA | `FONT_VAULT_SMOKE_TEST` targets v7 DOM (`#btn-tab-discover`, `.discover-font-card`) and gives false confidence | Replace with the Q0 harness |
| K-03 | P2 | Descriptions | Typewolf site boilerplate ("Just Google 'typewolf' followed by…", "Typewolf is an independent typography resource…") appended to font descriptions (seen on Raleway, Montserrat) | `foundryService.js` Typewolf extractor |
| K-04 | P2 | Font page | Foundry block repeats the font description (Inter → "Rasmus Andersson") | Foundry text must come from the foundry source |
| K-05 | P2 | OpenType | Wrong or identical samples: `calt fB→fB`, `dlig ct st→ct st`, `frac 0/0→%` (should be `1/2→½`), `onum/lnum/tnum` identical | `OT_LABELS` in `app-adobe.js`; render "after" with `font-feature-settings` |
| K-06 | P2 | Filters | Junk foundry names: `23 Jun`, `160 Std`, `10fourdesigngroup`, `177Studio` + `177Studio.com`, `26A1` | Extend `isGarbageFoundry` / display-time filter |
| K-07 | P3 | Foundries | Featured Foundries text cut mid-word ("We create stunnin…", "Creating Keepsakes font…") | Clamp at a word or sentence boundary |
| K-08 | P1 | Previews | `allkin-400-regular.woff2` fails to decode (OTS: `glyf: zero-length table`). Likely more. | Q3 preview audit; fall back gracefully in the UI |
| K-09 | P2 | Thumbnails | Dead Font Squirrel thumbnail URLs (`cdn2/cdn3.fontsquirrel.com/fnt_imgs/...`) | Skip dead domains, try the next candidate |
| K-10 | P3 | Build | `npm run dist` fails ("node" not recognised inside npm scripts) | Document or fix the PATH in the script |
| K-11 | P3 | Data | Junk family names reached Discover shelves (for example `UPDATED`) | Display-time filter |

---

## 11. Out of scope (saved for later; log bugs, don't build)
- **Phase 2D:** foundry logo/banner coverage and placement polish.
- **Phase 2E:** data-driven Tier-4 "iconic" fonts and foundries ranking.
- **Phase 3 (further):** extra Font Packs polish.
- **Phase 4:** live editorial refresh of Discover/Packs. It was implemented and **reverted** at the user's request.
- Catalog rebuilds, R2 uploads, releases, version bumps.

---

## 12. Experimentation Room

You have explicit room to try things that aren't in this plan. Budget: roughly **20%** of effort, time-boxed per experiment.

**Rules**
- Experiment on throwaway branches `qa/exp-<name>` (or inside `qa/experiments/`). Don't put experimental changes in `qa/polish` until they prove themselves.
- Record every experiment in `docs/qa/EXPERIMENTS.md`: goal, method, result, keep/drop, and a link to the branch.
- Anything that changes **visible design or behaviour** needs the user's OK before it merges (rule 2). Tooling, test and diagnostics experiments can merge freely once they work.
- Rules 3, 4 and 8 still apply (isolation, no releases/uploads, no secrets).

**Ideas worth trying (pick any, or invent better ones)**
1. **Visual regression:** baseline screenshots per route plus pixel-diff (`pixelmatch`) on every run, to catch layout breaks automatically.
2. **Side-by-side with Adobe Fonts:** use a browser agent to capture matching Adobe Fonts pages and diff the structure and spacing. The user wants Adobe parity.
3. **Accessibility pass** with `axe-core`, which often reveals real bugs (unlabelled buttons, focus traps, keyboard dead-ends).
4. **Input fuzzing:** random Unicode/RTL/emoji/very long strings in every text input; random filter combinations and paging.
5. **Property-based checks on the catalog:** for any filter combination, the count must be ≥ 0, chips must match the state, and the results must satisfy every active filter.
6. **Font-file fuzzing:** mutate valid TTF/OTF bytes and import them, to harden `fontParser.js` against crashes.
7. **Description quality scoring:** a small heuristic or embedding similarity between description and family/foundry name to auto-flag mismatches at scale.
8. **Startup profiling:** Chrome trace of boot, to find what blocks first paint (gunzip of `catalog_master.json.gz`, JSON parse, slim index build) and try worker threads or streaming.
9. **Chaos testing of sync:** randomly fail or slow R2 responses and confirm the app always ends in a usable state.
10. **Memory-leak hunting:** heap snapshots before and after 100 route switches; look for detached DOM nodes from cards and carousels.

---

## 13. Manual Photoshop checklist (deliverable for the user)
Provide this to the user after the automated Adobe bridge tests pass (adjust it to what you actually changed):
1. Open Photoshop → *Window → Extensions* → open the Khototi/FontsSync panel. It loads without errors and matches the app's monochrome style.
2. In the app, download and **Activate** one Latin and one Arabic font. Within about 5 s, both appear in Photoshop's font menu and in the panel's active list.
3. Type Arabic text with the Arabic font: letters join correctly and diacritics render.
4. Use a variable font: Photoshop's *Variable Fonts* sliders appear.
5. Deactivate from the **panel**: the app's "N Active" badge decreases.
6. Favourite a font in the app: it shows as a favourite in the panel.
7. Restart Photoshop: activation state persists.
8. Report anything odd, with a screenshot.

---

## 14. Definition of done
- Harness runs every scenario in 5.4 end to end with **zero** P0/P1 open.
- The crawler visits every route with zero unexplained console errors and zero freezes over 1 s.
- All **(history)** checks in section 7 pass.
- Q3 reports are generated; P2 data issues are fixed or explicitly deferred with user approval.
- Q5 metrics are measured and meet the targets, or have a written justification.
- `BUG_LOG.md`, `EXPERIMENTS.md` and the round reports are up to date; `qa/polish` is ready for the user's review (pushed only if the user agreed). No merge to `main` and no release.

---

## 15. Suggested first session
1. Check out `qa/polish`. Create `docs/qa/BUG_LOG.md` seeded with K-01…K-11 and an empty `docs/qa/EXPERIMENTS.md`.
2. Q0: add the env hooks (5.3), with the **system-font-dir redirect first**. Scaffold `qa/` with Playwright for Electron, and write one smoke test per route on the `dev-local` scenario.
3. Show the user the harness running (a short report with screenshots) **before** starting the Q1/Q2 rounds.
