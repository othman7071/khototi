# Disappearing Thumbnails on Page / Family-Detail Navigation — Investigation & Fix Plan

> Problem reported by user on `v8.4.7` (`05c718e`):
> *"switching between pages, getting into font details page etc make thumbnails disappear till next startup"*

---

## 1. What Was Already Tried (and Did NOT Fully Fix It)

Commit **`05c718e` (`v8.4.7`)** already applied these 3 changes in [app-adobe.js](../../font-vault/src/renderer/app-adobe.js):
1. Added `revealPosterImg(img)` checking `img.complete && img.naturalWidth > 0` and removed `loading="lazy"` on `buildFontCard()` and `applyPostersToVisibleCards()` card/strip `<img>` elements.
2. Preserved `prevPosterUrls` and `prevThumbnails` across `Object.assign(fam, dRes.family)` in `openFamilyPage()`.
3. Stopped permanently adding empty responses to `posterQueue.checked` (added `posterQueue.emptyAt` 60-second cooldown).

**Do NOT assume those were the root cause — reproduce the exact failure live first!**

---

## 2. Exact Suspects to Check (Ranked by Likelihood)

1. **`posterImageCache.resolveCachedFileUrls()` returning `file:///` URLs blocked or failing on re-render / CSP / Chromium cache:**
   - Check [posterImageCache.js](../../font-vault/src/main/posterImageCache.js) and [index.js](../../font-vault/src/main/index.js) (`v8:fetch-font-posters`).
   - Log the exact `res.urls` returned on **first load** vs **after navigating away & back**.
   - Check if `img.onerror` fires on `file:///C:/Users/.../poster_images_cache/...` (spaces, hash mismatch, `.tmp` rename race, `Content-Type` saved as `.img`, or `0`-byte/corrupt file).
2. **`img.onerror` permanently hiding the card or removing `<img>` + switching `spec.style.display = ""`:**
   - In `buildFontCard()` and `applyPostersToVisibleCards()`: trace every `onerror` firing and capture `img.src`, `img.naturalWidth`, `img.naturalHeight`, `img.complete`, and `img.style.visibility` / `img.style.display` **before and after** route switch.
3. **`getAllowedThumbs(fam)` vs `state.posterCacheById` vs `state.families` object replacement:**
   - Check whether `mergeLocalAndCatalog()`, `refreshLocalVaultState()`, `loadFullCatalogIndex()`, or background `v8SyncSnapshots()` replaces `fam` objects in `state.families` / `state.v8ById` with fresh objects that have empty `posterUrls: []` / `thumbnails: []`, AND check whether `id` vs `canonicalId` mismatch (`v8_montserrat` vs `montserrat`) makes `state.posterCacheById.get(fam.id)` miss!
4. **List vs Grid / `showImages` / `hasActiveBrowseFilters()` / CSS rule hiding `.af-fc-stage img`:**
   - Check `syncBrowseToolbarState()` and `adobe-clean.css` for `.af-fc-stage.has-img`, `.af-fc-stage img`, `.af-fc-specimen`, `opacity`, `visibility`, `z-index`, `display`, and `object-fit`.
5. **Re-opening `page-family` (`openFamilyPage`) & returning via `#af-fam-back` (`opts.fromBack`):**
   - Notice `navigate("browse", { fromBack: true })` sets `skipBrowseRerender = true` — check if `applyPostersToVisibleCards()` or `openFamilyPage()` mutated the DOM of `#af-browse-cards` while `#page-browse` was hidden (`display: none`), OR if `IntersectionObserver` stopped observing cards after navigating away!

---

## 3. Step-by-Step Debugging & Fix Workflow

1. **Reproduce deterministically in Playwright (`qa/`):**
   - Launch the app with the user's real poster URLs (or seeded local HTTP/file images).
   - Capture console errors, `img` `error` events, and DOM snapshots (`data-fid`, `img.src`, `img.complete`, `img.naturalWidth`, computed `display`/`visibility`/`opacity`, `spec.style.display`, `state.posterCacheById.size`, `posterQueue.checked.size`, `posterQueue.inFlight`) at each step:
     1. Initial Browse page (wait until thumbnails are visibly rendered with `naturalWidth > 0`).
     2. Click into **Home** → back to **Browse**.
     3. Click into **Font Packs** or **Foundries** → back to **Browse**.
     4. Click a font card into **Font Details (`page-family`)** → wait 1.5s for `v8GetFontDetails` → click **Back**.
     5. Switch **Browse** page 1 → page 2 → page 1.
     6. Toggle **Grid ↔ List**.
   - **Stop as soon as a single thumbnail count drops or turns blank/hidden — inspect the exact DOM + IPC event that caused it!**
2. **Apply the minimal root-cause fix:**
   - Fix ONLY the proven root cause(s) in `font-vault/src/renderer/app-adobe.js`, `font-vault/src/main/posterImageCache.js`, `font-vault/src/main/index.js`, or `font-vault/src/renderer/adobe-clean.css`.
   - Do **not** rewrite `posterEnricher.js`.
3. **Add a permanent Playwright regression test** in `qa/tests/` proving that across ALL 5 navigation transitions above, **every font that had a rendered thumbnail (`naturalWidth > 0`) still has a visibly rendered thumbnail after returning** (zero drops, zero `visibility: hidden` stuck images, zero `naturalWidth === 0`).
4. **Verify syntax & run the regression test:**
   - `node -c` on all modified JS files.
   - Run Playwright via `node .\node_modules\@playwright\test\cli.js` inside `qa/`.
5. **Report the exact root cause with before/after evidence** before bumping/pushing/reinstalling (unless asked to ship).
