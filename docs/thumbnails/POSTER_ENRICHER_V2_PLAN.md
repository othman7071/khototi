# Thumbnail & Promo Poster Enricher v2 Plan (Phase T1 + T2)

> Implementation plan for recovering and upgrading client-side font promo poster fetching in **Khototi Fonts** (`font-vault/`).
> Date: `2026-12-23` · Scope: **Phase T1 + T2 only** (Phase T3 pre-baked R2 index deferred).

---

## 1. Root-Cause Forensics (Why Thumbnails Broke in `v8.3.0`)

Live probing of `%APPDATA%\arabic-font-vault\poster_cache.json` and [posterEnricher.js](../../font-vault/src/main/posterEnricher.js) identified **four compounding bugs**:

1. **False-positive Behance ban (`isBrokenBehanceUrl`):**
   - `v8.3.0` rejected every URL matching `mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/<hash>.(jpg|jpeg|png)`.
   - Live `HEAD` probe proved that URL pattern is Behance's standard live CDN format returning **`HTTP 200 image/webp`** (whereas swapping `.jpg` → `.webp` returns `404`). This filter killed most valid Behance typeface posters.
2. **Cache wipe + thundering-herd burst:**
   - Bumping `CACHE_VERSION` from `4 → 5` dropped all prior valid hits immediately on launch.
   - `posterQueue.maxInFlight = 6` + `IntersectionObserver` `rootMargin: "900px 900px"` + `MAX_CONCURRENT = 6` × 2 parallel Bing queries spaced `40 ms` apart fired ~12 simultaneous Bing requests on first Browse load.
3. **Silent Bing soft-blocking (`HTTP 200` with `0` matches):**
   - Bing did **not** return `429`/`403`; it returned `HTTP 200` with `0` image matches (or unrelated fallback results).
   - Because `politeFetch()` only tripped `searchIndexDisabledForSession` on `429`/`403`, soft-blocks were treated as legitimate "no posters exist" responses.
4. **7-day miss poisoning + blocking `HEAD` storm:**
   - Running up to `10` parallel `HEAD` requests per font (`3.5 s` timeout) rejected valid hotlink-sensitive CDNs and added latency/timeouts.
   - Every soft-block or `HEAD` failure was cached as `urls: []` for **7 days** (`MISS_TTL_MS`). Live inspection showed **`6` hits vs `107` poisoned misses (95% empty)**.

---

## 2. Guardrails & Scope Boundaries

- **Included:** **Phase T1** (core recovery, cache migration, resilience) and **Phase T2** (multi-source direct + search provider waterfall).
- **Deferred:** **Phase T3** (offline pre-baked R2 `posters_index.json.gz`) is **out of scope** for this pass.
- **Poster-less fonts:** Keep the **default Adobe Fonts behavior** — fall back cleanly to the live `.woff2` specimen preview. Do **not** add generated editorial poster cards.
- **Excluded sites (strict):** **FontsInUse** (`fontsinuse.com`) and **Typewolf** (`typewolf.com`) must remain **strictly excluded** from all providers and extractors.
- **No anti-bot bypass:** Respect `429`/`403`/CAPTCHA/soft-blocks with per-provider cooldowns. Never attempt to solve or bypass challenges.
- **Preserve existing IPC contract:** Keep `v8:fetch-font-posters` returning `{ ok, urls, source, cached, ... }` (optional `fallbacks` map keyed by URL) so `preload.js` and `index.js` need zero breaking changes.
- **Do not** rebuild/reinstall the desktop app, upload to R2, or commit/push unless explicitly asked.

---

## 3. Phase T1 — Core Recovery, Cache Migration & Renderer Resilience

### 3.1 `font-vault/src/main/posterEnricher.js`

1. **Remove the `isBrokenBehanceUrl()` ban:**
   - Stop filtering out `mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/<hash>.(jpg|jpeg|png)` in `queryFontPromoIndex()` and anywhere else in the main process.
   - Export a small helper `getBehanceFallbackUrls(url)` (or share logic cleanly) if needed for tests.
2. **Non-destructive cache migration (`CACHE_VERSION = 6`):**
   - When loading `poster_cache.json`:
     - If `parsed.version === 6`, load normally.
     - If `parsed.version` is `4` or `5` (older cache), **migrate non-destructively**: keep every entry where `Array.isArray(entry.urls) && entry.urls.length > 0` (excluding FontsInUse/Typewolf URLs) and **drop all empty misses** (`urls.length === 0`) so poisoned entries recover immediately.
     - Preserve optional `fallbacks` object (`{ [primaryUrl]: [cdnThumbUrl, ...] }`) when present.
   - Add a small persistent `deadUrls` map (`{ [url]: checkedAt }`, 14-day expiry, capped at e.g. `2,000` entries) so URLs that genuinely fail to load in the renderer can be skipped on future lookups without ever banning an entire CDN pattern.
3. **Per-provider cooldown state machine (detect soft-blocks):**
   - Replace the single global `searchIndexDisabledForSession` boolean with a per-provider state map:
     ```js
     // provider: "adobe" | "foundry" | "ddg" | "yandex" | "bing"
     { disabledUntil: 0, consecutiveEmpty: 0, consecutiveErrors: 0, lastFetchAt: 0 }
     ```
   - Trip a **provider-specific cooldown** (e.g., `5 min` on silent soft-block, `15 min` on `429`/`403`, never killing the whole session for all providers):
     - `HTTP 429` or `HTTP 403` → mark that provider `throttled` for `15 min`.
     - `HTTP 200` with `0` raw image matches **twice in a row** (or HTML containing obvious challenge/captcha text) → mark that provider `throttled` for `5 min`.
     - Reset `consecutiveEmpty` / `consecutiveErrors` to `0` on any successful non-empty parse.
   - **Never poison the cache:**
     - Only write a **24-hour** miss (`MISS_TTL_MS = 24 * 60 * 60 * 1000`) when **at least one search provider succeeded normally without throttling/errors** and genuinely returned zero matching posters.
     - If all attempted search providers were throttled/errored, return `{ ok: true, urls: [], source: "deferred_throttled", cached: false }` and **do not persist** a long miss (or keep only a `15 min` retry backoff).
4. **Polite concurrency & spacing:**
   - Lower live-search concurrency to `MAX_CONCURRENT = 2` (direct authoritative lookups like Adobe Fonts can still run fast with gentle `150 ms` spacing).
   - Enforce per-provider minimum gaps:
     - `adobe`: `150 ms`
     - `foundry`: `250 ms`
     - `ddg`: `400 ms`
     - `yandex`: `500 ms`
     - `bing`: `500 ms`
   - Do **not** fire parallel double-queries to the same search engine for a single font.
5. **Remove blocking 10× `HEAD` storm:**
   - Do **not** block every font lookup on 10 parallel `HEAD` requests in main.
   - Return up to `GOAL_COUNT = 5` (plus up to 3 backup candidates, max `8`) ranked URLs along with `fallbacks: { [imgUrl]: fallbackThumbUrl }` when provided by DDG/Yandex.
   - Let the browser `<img>` tag load them natively with `referrerPolicy="no-referrer"` and step through fallbacks cleanly on failure.

### 3.2 `font-vault/src/renderer/app-adobe.js`

1. **Tone down burst queueing (`posterQueue`):**
   - Lower `posterQueue.maxInFlight` from `6 → 3`.
   - Narrow `IntersectionObserver` `rootMargin` from `"900px 900px"` → `"300px 200px"` so only cards near the viewport fetch posters.
2. **Add `getPosterUrlChain(url, fallbacks)` helper:**
   - Given a poster URL, return the ordered retry chain:
     - For `mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/<hash>.(jpg|jpeg|png)`:
       1. original URL (`max_3840_webp/<hash>.jpg`)
       2. `https://mir-s3-cdn-cf.behance.net/project_modules/1400/<hash>.jpg`
       3. `https://mir-s3-cdn-cf.behance.net/project_modules/fs/<hash>.jpg`
       4. `fallbacks[url]` (if present)
     - For all other URLs:
       1. original URL
       2. `fallbacks[url]` (if present)
   - Store returned `fallbacks` in a renderer map (`state.posterFallbacksById`) alongside `state.posterCacheById`.
3. **Apply resilient `<img referrerpolicy="no-referrer">` loading consistently in all 3 places:**
   - `applyPostersToVisibleCards()` (List strip & Grid carousel)
   - `buildFontCard()` (List strip & Grid carousel)
   - `renderFamilyPosters()` (Family Detail Posters tab)
   - For each `<img>`:
     - Set `img.referrerPolicy = "no-referrer"`.
     - In `onload`, verify `img.naturalWidth >= 120` (reject 1×1 tracking pixels or tiny broken placeholders); if too small, trigger the same retry step as `onerror`.
     - In `onerror`, advance through the current poster's retry chain first (`max_3840_webp` → `1400` → `fs` → search CDN thumbnail) before advancing to the next poster slide; if all posters fail, hide `<img>` cleanly and show the default live `.woff2` specimen.
     - In List view (`af-list-thumbs-strip`), try the retry chain per slot before removing the `<img>` element.

---

## 4. Phase T2 — Multi-Source Direct & Search Provider Waterfall

Execute providers in order from **fastest/authoritative/zero-rate-limit** to **broadest search coverage**, stopping as soon as we collect `>= 3` unique high-quality posters (capped at `GOAL_COUNT = 5` returned, up to `8` candidates with fallbacks).

Keep all parsing modular — either well-organized sections inside `font-vault/src/main/posterEnricher.js` or a companion `font-vault/src/main/posterProviders.js` imported by `posterEnricher.js`.

### Provider 1 — Adobe Fonts Direct (`fonts.adobe.com/fonts/<slug>`)
- **Verified live (`HTTP 200`, `0` search rate limits):** Official `800×400` `.webp` posters (`montserrat`: 4, `playfair-display`: 10, `bebas-neue`: 7, `ibm-plex-arabic`: 4, `cairo`: 1, `roboto`: 6, `futura-pt`: 12, `din-2014`: 11).
- **Slug candidates** (try in order, stop on first valid match):
  1. `payload.slug` (normalized lowercase kebab-case)
  2. Slugified `payload.family` (e.g. `IBM Plex Sans Arabic` → `ibm-plex-sans-arabic`)
  3. Arabic shorthand variant: replace `-sans-arabic` → `-arabic` (e.g. `ibm-plex-arabic`!)
- **Validation:**
  - Verify `<title>` matches the requested family via `hasStrictFontTitleMatch` so unrelated pages never leak.
  - Extract `https://assets.fonts.adobe.com/[^\s"'<>]+\.(?:webp|jpg|jpeg|png)`.
  - Filter out UI chrome (`susi_light_modal_bg`, `afwebcdn.fonts.adobe.com`).
  - Deduplicate `800x400/<id>.webp` vs `<id>.webp` by basename `<id>`, preferring `800x400/<id>.webp` for fast Browse card loading (or full URL on Family Detail).
  - Source tag: `"adobe_direct"`.

### Provider 2 — Direct Foundry & Arabic Gallery Extractors
- **`payload.foundryUrl` extractor** (`40,131` fonts in `catalog_master.json.gz` already have one):
  - Skip if host is in `EXCLUDED_FOUNDRY_HOSTS` (`fontsinuse.com`, `typewolf.com`, social media, Wikipedia) or generic homepages that aren't font-specific unless the `<title>` / `og:title` strictly matches the family name.
  - Fetch a single HTML page (timeout `6 s`), extract `og:image`, `twitter:image`, and high-signal `<img src>` candidates matching the family slug/title.
  - Reject `isBadImageUrl()` (logos, favicons, avatars, opengraph defaults).
- **Arabic font direct boost** (when `/ar/i.test(payload.script)`):
  - If fewer than 2 posters after Adobe Direct + Foundry URL, allow polite lookup against verified Arabic type foundry/gallery domains (e.g., `29lt.com`, `boutrosfonts.com`, `arabictype.com`, `tptq-arabic.com`, `khatt.net`, `sakkal.com`) via search providers or direct page match — strictly title-verified.
  - Source tag: `"foundry_direct"`.

### Provider 3 — DuckDuckGo Images JSON (`duckduckgo.com/i.js`) *(Primary Search)*
- **Verified live (`HTTP 200`, `60 KB` structured JSON):**
  1. Fetch `https://duckduckgo.com/?q=<query>&iax=images&ia=images` and extract `vqd` token (`vqd=['"]?([0-9a-zA-Z_-]+)`).
  2. Fetch `https://duckduckgo.com/i.js?l=us-en&o=json&q=<query>&vqd=<vqd>&f=,,,&p=1` with `Referer: https://duckduckgo.com/` and `Accept: application/json`.
- **Exact verified JSON schema (`j.results[]`):**
  - `title` (string)
  - `url` (source page URL)
  - `image` (full-size image URL)
  - `thumbnail` (Bing/DDG CDN mirror URL — **store in `fallbacks[image]`!**)
  - `width`, `height` (numbers)
  - `encoding_format` (string)
- **Filtering & scoring:**
  - Apply the **exact same** `isBadImageUrl()`, dimension checks (`w >= 240`, `h >= 150`, sane aspect ratio), strict FontsInUse/Typewolf exclusion, Tier-1/Tier-2 host whitelist (plus `foundryHost`), `isFontPresentationPage()`, and `hasStrictFontTitleMatch()`.
  - **Note on Pinterest (`pinterest.com` / `i.pinimg.com`):** DDG returns many Pinterest font posters. Do **not** blindly allow all Pinterest (to avoid random unrelated pins); keep it **excluded** by default unless explicitly opted in, keeping Tier-1/Tier-2 + Behance typeface projects as the quality bar.
  - Source tag: `"ddg_search"`.

### Provider 4 — Yandex Images (`yandex.com/images/search`) *(Secondary Search)*
- **Verified live (`HTTP 200`, `456 KB`):** Rich in Tier-1 Behance, MyFonts, and CreativeMarket font posters with built-in `dups` mirrors and `thumb` CDN URLs.
- **Extraction:**
  - Parse HTML-unescaped JSON blocks / `serp-item` data for candidate `{ imgUrl, pageUrl, title, w, h, thumbUrl, dupUrls }`.
  - Apply the same strict host whitelist (excluding FontsInUse/Typewolf), `isFontPresentationPage()`, `hasStrictFontTitleMatch()`, and `isBadImageUrl()`.
  - Prefer full-res Tier-1 URLs with `dupUrls[0]` or `thumbUrl` (normalized `https://`) attached as `fallbacks[imgUrl]`.
  - Notice `yandex.com` can return empty structured blocks on certain queries; treat 2 consecutive `0`-result parses as a `5 min` Yandex cooldown.
  - Source tag: `"yandex_search"`.

### Provider 5 — Bing Images (Polite Last-Resort Fallback)
- Keep existing `queryFontPromoIndex()` logic as the final fallback **without** `isBrokenBehanceUrl()` and **without** the 10× `HEAD` storm.
- Enforce `MIN_GAP_MS = 500` and single query per pass (`colorOnly = true`, then optional `colorOnly = false` only if `0` posters found across **all** prior providers).
- Attach Bing's soft-block cooldown detector (`HTTP 200` with `0` raw `m="{...}"` matches × 2 → `5 min` cooldown).
- Source tag: `"bing_color"` / `"bing_bw_fallback"`.

---

## 5. Verification & QA Checklist

1. **Syntax & static checks:**
   - `node -c font-vault/src/main/posterEnricher.js`
   - `node -c font-vault/src/main/posterProviders.js` (if created)
   - `node -c font-vault/src/renderer/app-adobe.js`
2. **Update unit tests in `qa/tests/p5-adobe-ui-parity.spec.js`:**
   - Remove/replace the obsolete `isBrokenBehanceUrl` test expecting `max_3840_webp/*.jpg` to be rejected.
   - Add targeted unit tests verifying:
     - `CACHE_VERSION = 6` migration preserves non-empty v4/v5 hits and drops empty misses (and strips any FontsInUse/Typewolf URLs).
     - `getBehanceFallbackUrls` produces `max_3840_webp` → `1400` → `fs` in order.
     - Per-provider cooldown trips after `429`/`403` or 2× empty `HTTP 200` soft-blocks without killing other providers, and throttled empties are **not** cached for 24h/7d.
     - Strict exclusion of `fontsinuse.com` and `typewolf.com` across all providers.
     - Adobe Fonts asset deduplication (`800x400/<id>.webp` vs `<id>.webp`) and DDG `results[]` parsing (preserving `thumbnail` fallback).
3. **Live 12-font benchmark script (Node, read-only, isolated temp cache):**
   - Test: `Inter`, `Montserrat`, `Poppins`, `Roboto`, `Playfair Display`, `Bebas Neue`, `Futura PT`, `Cairo`, `IBM Plex Sans Arabic`, `Amiri`, `Changa`, `Tajawal`.
   - Print per-font: hit count, provider `source`, sample URL(s), and confirm **`0` FontsInUse/Typewolf URLs** and clear hit-rate improvement over the broken `6 / 113` baseline.
4. **Playwright E2E tests (via `node .\node_modules\@playwright\test\cli.js` inside `qa/`):**
   - Run `tests/p5-adobe-ui-parity.spec.js`, `tests/q2-browse-filters.spec.js`, and `tests/q2-font-page.spec.js`.
   - Confirm Browse Grid, Browse List filmstrip, and Family Detail Posters tab load real posters cleanly with graceful live `.woff2` fallback when a font has none.

---

## 6. Single Implementation Prompt (Copy & Paste)

See the chat reply for the ready-to-send single prompt referencing this plan.
