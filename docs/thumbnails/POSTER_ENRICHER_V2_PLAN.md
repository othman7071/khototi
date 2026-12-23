# Thumbnail & Promo Poster Enricher v2.1 Plan — Quality, Trust-Tiering & Recovery

> Updated implementation plan for **Khototi Fonts** (`font-vault/`) after live screenshot + cache forensics on `v8.4.1`.
> Date: `2026-12-23` · Scope: **Phase T1 + T2 (v2.1 patch)** · Phase T3 (pre-baked R2 index) remains deferred.

---

## 1. v2.1 Forensics (Exact Bugs Proven in `v8.4.1`)

Inspecting `%APPDATA%\arabic-font-vault\poster_cache.json` (`v6`, `61` entries: `30` empty misses, `18` `adobe_direct`, `7` `promo_color`, `6` `yandex_search`, **`0` `ddg_search`**, **`0` `bing_color`**) plus live HTML/CDN probes proved **four exact bugs**:

1. **Designer Headshots Scraped as Font Posters (`Exo`, `Catamaran`, `Cairo`, `IBM Plex Arabic`, 4th slide of `Arimo`):**
   - `parseAdobeFontsAssets()` in [posterProviders.js](../../font-vault/src/main/posterProviders.js#L678) used a page-wide regex for `https://assets.fonts.adobe.com/...`.
   - When a font had no specimen images, it grabbed `"profile_image_url"` (the designer's portrait):
     - `Exo` → `https://assets.fonts.adobe.com/EN1uJYZoNKr38ytV8LvwzxnE.webp` (`"profile_image_url"`)
     - `Catamaran` → `https://assets.fonts.adobe.com/0ox9fiw4ykbbet0x0nks6zsivxj3.webp` (`"profile_image_url"`)
     - `Arimo` slide #4 → `https://assets.fonts.adobe.com/4ugd3hzy5p1rdlzm38rle5eiht5o.webp` (`"profile_image_url"`)
   - **Real fix:** Authentic Adobe Fonts promo posters live **strictly** inside the JSON array `"specimen_images_data":[...]` (e.g., `arimo`: 3, `montserrat`: 2, `josefin-sans`: 5, `oswald`: 5, `quicksand`: 4; `exo`/`catamaran`/`rubik`/`work-sans`/`cairo`/`ibm-plex-arabic`: `0`).

2. **Behance Empty Placeholder PNGs (Exact Fingerprints Verified Live):**
   - Saving and matching the Behance placeholder fingerprint **is a great idea** — dead Behance module URLs serve two **exact constant PNGs** with fixed byte lengths and SHA-256 hashes:

   | Behance Path | HTTP | Content-Type | Dims | Exact Bytes | Full SHA-256 |
   | --- | --- | --- | --- | ---: | --- |
   | `max_3840_webp/*` & `1400/*` | `404` | `image/png` | `1400×500` | `6243` | `b93335f60b26a80be66daf25144033e4b09b1abeee9812c56dbdcb2cb334952c` |
   | `fs/*` | `404` | `image/png` | `600×343` | `3727` | `cca810ed1fdc92fafb262e6fd9296a6e2675343c9d69e556e139d72bbd009358` |

3. **Why `v8.4.1` Had Worse Coverage (`30 / 61` Empty) Than Original `v4` (`fd658eb`):**
   - **DDG throttled immediately:** With a `400 ms` gap, DDG returned `r1: 202` / `r2: 403` after 1–2 rapid fonts and tripped a **15-minute** cooldown (`ddg_search: 0` in the user's cache!).
   - **Yandex poisoned 30 fonts as 24-hour empty misses:** Yandex returned `rawCount: 30, candidates: 0`, which set `anySearchSucceeded = true`. So `posterEnricher.js` persisted `urls: []` for **24 hours** on `Montserrat`, `Poppins`, `Rubik`, `Work Sans`, `Karla`, `Outfit`, `Exo 2`, etc. — even while DDG and Bing never got a fair shot!
   - **Bing got demoted from #1 to #5 with only 1 query:** Original `v4` (`fd658eb`) ran **quoted, color-filtered (`qft=+filterui:color2-color`) multi-pass Bing queries**:
     1. `"${family}" ${rawFoundry} font`
     2. `"${family}" font family behance` (Arabic) or `"${family}" type specimen` (Latin)
     3. `"${family}" font family`
     *(Live check confirmed `"Montserrat" type specimen` returned `24` matches while unquoted `Montserrat font type specimen` returned `0`!)*

4. **Review Blogs & Unfiltered B&W Glyph Tables Outranked Trusted Color Posters (`Public Sans`, `Manrope`):**
   - `typographica.org` and `ilovetypography.com` were inside `TIER1_PROMO_HOSTS` at equal priority to MyFonts/Fontspring/YouWorkForThem/CreativeMarket — producing comparison overlays like `typographica.org/wp-content/uploads/2020/12/public-overlay-libre-franklin.png`.
   - Unfiltered Yandex B&W glyph tables were accepted with no penalty and no color-source preference.

---

## 2. Guardrails & Scope

- **Keep** FontsInUse (`fontsinuse.com`) and Typewolf (`typewolf.com`) **strictly excluded**.
- **Keep** Pinterest excluded to avoid unrelated pin noise.
- **Keep** poster-less fonts falling back cleanly to the live `.woff2` specimen preview.
- **Keep** `v8:fetch-font-posters` IPC signature compatible (`{ ok, urls, fallbacks, source, cached }`).
- **Keep** Behance `max_3840_webp/<hash>.jpg` allowed (it returns `200 image/webp` when valid); only reject confirmed `404`/`410` or placeholder fingerprint matches.
- **Do NOT** rebuild/reinstall the desktop app, upload to R2, or commit/push unless explicitly asked.
- **Never** bypass CAPTCHAs or anti-bot gates.

---

## 3. Concrete v2.1 Fixes

### Fix 1 — Strict Adobe Fonts `specimen_images_data` Parser (`font-vault/src/main/posterProviders.js`)
- Replace the page-wide `assets.fonts.adobe.com` regex in `parseAdobeFontsAssets()` with strict JSON parsing of `"specimen_images_data":[...]`:
  - Extract the array with a balanced-bracket parser (or targeted JSON regex + `JSON.parse`).
  - **Never** read `"profile_image_url"`, `"logo_url"`, or any URL outside `specimen_images_data`.
  - For each entry `{ key, type, url, thumbnail_url }`, prefer `https://assets.fonts.adobe.com/800x400/${key}.webp` (or `thumbnail_url`) as primary and full `url` as fallback in `fallbacks[primary]`.
  - Validate page `<title>` matches the requested family via `hasStrictFontTitleMatch`.
  - When `specimen_images_data` is empty (`[]`) — e.g. `exo`, `catamaran`, `rubik`, `work-sans`, `cairo`, `ibm-plex-arabic` — return **`0` Adobe candidates** so the waterfall proceeds cleanly to trusted promo search.

### Fix 2 — Exact Behance Placeholder Fingerprint Verification (`posterProviders.js` + `posterEnricher.js`)
- Export `BEHANCE_PLACEHOLDER_FINGERPRINTS`:
  ```js
  const BEHANCE_PLACEHOLDER_FINGERPRINTS = [
      { bytes: 6243, sha256: "b93335f60b26a80be66daf25144033e4b09b1abeee9812c56dbdcb2cb334952c" },
      { bytes: 3727, sha256: "cca810ed1fdc92fafb262e6fd9296a6e2675343c9d69e556e139d72bbd009358" },
  ];
  ```
- Export `verifyBehanceCandidateUrl(url, { fetchFn, timeoutMs = 2500 })`, invoked **ONLY** on `mir-s3-cdn-cf.behance.net` URLs (never non-Behance CDNs!):
  1. Send a fast `HEAD` (`2.5 s` timeout).
  2. If `status === 404` or `status === 410` → return `{ ok: false, reason: "http_404" }` (add to `deadUrls`).
  3. If `content-type` includes `image/png` AND `content-length` matches `6243` or `3727` (**even on `HTTP 200`**!) → `GET` the tiny 4–6 KB body, compute SHA-256, and reject with `{ ok: false, reason: "behance_placeholder" }` if it matches either fingerprint (add to `deadUrls`).
  4. If a `max_3840_webp/<hash>.jpg` candidate fails, automatically check its `1400/<hash>.jpg` and `fs/<hash>.jpg` siblings via `getBehanceFallbackUrls()` before discarding.
  5. If `HEAD` times out or throws a transient network error (not `404`/placeholder), **keep the URL** so slow networks never cause false rejections.

### Fix 3 — Explicit 5-Tier Trust Hierarchy & Anti-Noise Filtering (`posterProviders.js`)
Replace flat host scoring with clear, non-overlapping trust tiers so trusted sources **always** outrank less-trusted sources:

| Tier | Score Band | Sources |
| :---: | :---: | --- |
| **Tier 0** | **`140–155`** | Adobe Fonts `specimen_images_data` (`150`), Official Foundry direct (`foundry_direct` / `ctx.foundryHost` match, e.g. `rsms.me/inter/res/share.png`, `140`) |
| **Tier 1** | **`105–130`** | Official Commercial Font Stores & Major Foundries (`myfonts.com` `+12` for `/images/pim/`, `youworkforthem.com`, `fontspring.com`, `creativemarket.com`, `fontshare.com`, `futurefonts.xyz`, `typenetwork.com`, `linotype.com`, `monotype.com`, `elements.envato.com`, `graphicriver.net`, `designcuts.com`, `29lt.com`, `boutrosfonts.com`, `pangrampangram.com`, `dinamo.ch`, `klim.co.nz`, `commercialtype.com`, `type-together.com`, `indiantypefoundry.com`, `fontfabric.com`, `arabictype.com`, `tptq-arabic.com`, `khatt.net`, `sakkal.com`, etc.) |
| **Tier 2** | **`75–95`** | Dedicated Behance Typeface Presentations (`behance.net`, verified non-placeholder, `+10` if color-filtered, `-15` penalty if URL/title suggests a plain glyph table / character map) |
| **Tier 3** | **`50–65`** | Craft Marketplaces (`creativefabrica.com`, `fontbundles.net`, `fontspace.com` — strict foundry match or Arabic signal required) |

- **Remove review blogs from `TIER1_PROMO_HOSTS`:** Remove `typographica.org` and `ilovetypography.com` (they produce comparison overlays like `public-overlay-libre-franklin.png` and author headshots).
- **Expand `isBadImageUrl()`** to block designer portraits/headshots, comparison overlays, and raw glyph tables:
  ```
  profile_image|headshot|portrait|author[-_]|designer[-_]|team[-_]|bio[-_]|-overlay-|-vs-|comparison|charmap|glyph[-_]?table|character[-_]?map
  ```
- **Color-source preference:** Add `+15` bonus for color-verified sources (`adobe_direct`, `foundry_direct`, `bing_color`, `ddg_search`) over unfiltered `yandex_search` and `bing_bw_fallback`.

### Fix 4 — Restore Original `v4` Bing Multi-Pass Color Quality + Smart Waterfall Order & Anti-Poisoning (`posterEnricher.js` + `posterProviders.js`)
Re-order the waterfall to combine the **original `v4` quality** with **new trusted sources**:

1. **Adobe Fonts Direct** (`specimen_images_data` only — Tier 0, 0 search quota).
2. **Foundry Direct** (`payload.foundryUrl`, excluding FontsInUse/Typewolf/blogs/social — Tier 0, 0 search quota).
3. **Bing Color — restored original `v4` quoted multi-pass** (spaced politely `MIN_GAP_MS = 350 ms`):
   - Pass A (if `ctx.hasRealFoundry`): `"${family}" ${rawFoundry} font`
   - Pass B (if `< 3` unique posters): `"${family}" font family behance` (Arabic) or `"${family}" type specimen` (Latin)
   - Pass C (if `< 2` unique posters): `"${family}" font family`
4. **DuckDuckGo Images JSON** (only if `< 3` unique high-trust posters so far):
   - Polite `MIN_GAP_MS = 2000 ms`.
   - Treat `r1.status === 202` (challenge/anti-burst page) as throttled **immediately** without wasting `r2`.
   - Shorter cooldown: `2 min` initial (escalating to `5 min` max), NOT `15 min`.
5. **Yandex Images** (only if `< 2` unique posters so far; never allowed to outrank Tier 0/1 color posters).
6. **Bing B&W Fallback** (only if `0` posters found across all prior providers).

- **Early-stop rule:** Stop early **only** when `>= 3` unique verified posters are collected **AND** at least `1` is Tier 0/1 (or `>= 3` are verified Tier 2 color posters).
- **Behance verification step:** Before returning final ranked URLs, run `verifyBehanceCandidateUrl()` **only** on any Behance URLs in the top candidates (non-Behance URLs pass straight through untouched).
- **Anti-poisoning miss guard:** Only persist a `24h` empty miss when **Bing Color AND DDG** (or at least 2 search providers including Bing Color) **both** completed unthrottled with real search results (`rawCount >= 5`) and returned `0` valid posters. If either was throttled/cooling/empty, return `source: "deferred_throttled"` with only a `2 min` in-memory retry backoff — **never** write a 24-hour miss.

### Fix 5 — Non-Destructive `v6 → v7` Cache Cleanup Migration (`posterEnricher.js`)
- Bump `CACHE_VERSION = 7`.
- When migrating from `v4`, `v5`, or `v6`:
  - **Keep** valid `promo_color`, `bing_color`, `ddg_search`, `foundry_direct`, and `adobe_direct` entries that contain `/800x400/` specimen URLs (keeps `Josefin Sans`, `Oswald`, `Quicksand`, `Inter`, `Epilogue`, etc.).
  - **Purge** any `adobe_direct` URL that does **not** include `/800x400/` (immediately removes all designer headshots like `Exo`, `Catamaran`, `Cairo`, `IBM Plex Arabic`, and Arimo's 4th slide!).
  - **Purge** any URL from `typographica.org`, `ilovetypography.com`, `fontsinuse.com`, `typewolf.com`, or matching the expanded `isBadImageUrl()`.
  - **Purge** all empty `urls: []` misses so all 30 previously poisoned fonts (`Montserrat`, `Poppins`, `Rubik`, `Work Sans`, `Karla`, `Outfit`, `Exo 2`, etc.) immediately re-fetch cleanly.

---

## 4. Verification & QA Checklist

1. **Syntax check:** `node -c` on `posterProviders.js`, `posterEnricher.js`, and `app-adobe.js`.
2. **Unit tests in `qa/tests/p5-adobe-ui-parity.spec.js`:**
   - `parseAdobeFontsAssets()` extracts **only** `specimen_images_data` and **rejects** `profile_image_url` headshots (even when `specimen_images_data` is `[]`).
   - `verifyBehanceCandidateUrl()` rejects **both** exact Behance placeholder PNGs (`6243 B` SHA-256 `b93335f6...` and `3727 B` SHA-256 `cca810ed...`), even on `HTTP 200`, rejects `404`, keeps valid `max_3840_webp` posters, and keeps URLs on transient timeout/network error.
   - 5-tier trust sorting guarantees **Tier 0 (Adobe/Foundry) > Tier 1 (MyFonts/Fontspring/YWFT/CM) > Tier 2 (Behance) > Tier 3 (Craft)**, and `typographica.org` / `ilovetypography.com` / `fontsinuse.com` / `typewolf.com` are all rejected.
   - Anti-poisoning guard verifies Yandex alone returning `rawCount: 30, candidates: 0` does **not** cache a 24h miss when Bing/DDG are throttled.
   - `v6 → v7` cache migration drops `adobe_direct` non-`800x400` headshots, `typographica.org` overlays, and all empty misses while preserving valid hits (`Josefin Sans`, `Oswald`, `Inter`, `Epilogue`).
3. **Live 16-font Node benchmark (isolated temp cache):**
   - Test: `Inter`, `Montserrat`, `Poppins`, `Rubik`, `Work Sans`, `Karla`, `Outfit`, `Exo`, `Catamaran`, `Arimo`, `Public Sans`, `Manrope`, `Josefin Sans`, `Oswald`, `Cairo`, `IBM Plex Sans Arabic`.
   - Print hit count, primary `source`, trust tier, and top URL per font.
   - Confirm: **`0` designer portraits**, **`0` Behance placeholders**, **`0` FontsInUse/Typewolf/Typographica overlays**, and strong poster coverage on previously empty fonts (`Montserrat`, `Poppins`, `Rubik`, `Work Sans`, `Karla`, `Outfit`).
4. **Playwright E2E tests** (via `node .\node_modules\@playwright\test\cli.js` inside `qa/`):
   - `tests/p5-adobe-ui-parity.spec.js`, `tests/q2-browse-filters.spec.js`, and `tests/q2-font-page.spec.js`.
