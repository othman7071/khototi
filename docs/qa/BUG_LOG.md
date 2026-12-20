# Khototi Fonts — QA Bug Log

> Running log for the `qa/polish` branch. Never delete rows; mark them `Fixed`, `Deferred`, or `Won't Fix`.
> Prefix `K-` = known at handoff; prefix `Q-` = newly discovered during QA rounds.

| ID | Sev | Area | Title | Repro (steps / test name) | Evidence (screenshot/log path) | Status | Fix commit |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| K-01 | P2 | Code | `FONT_VAULT_ADOBE_AUDIT` writes screenshots to a hard-coded conversation path in `index.js` (~line 268) | Inspect `font-vault/src/main/index.js` `outDir` | `font-vault/src/main/index.js#L268` | Fixed | `ff1eb59` |
| K-02 | P3 | QA | `FONT_VAULT_SMOKE_TEST` targets obsolete v7 DOM (`#btn-tab-discover`, `.discover-font-card`) | Inspect `font-vault/src/main/index.js#L367-L836` | `font-vault/src/main/index.js#L367` | Open | — |
| K-03 | P2 | Descriptions | Typewolf site boilerplate ("Just Google 'typewolf'...", "Typewolf is an independent typography resource...") appended to font descriptions | Open Raleway or Montserrat → About section | User screenshots / `foundryService.js` | Open | — |
| K-04 | P2 | Font page | Foundry block repeats the font description (Inter → "Rasmus Andersson") | Open Inter → About → Foundry section | User screenshot / `foundryService.js` | Open | — |
| K-05 | P2 | OpenType | Wrong or identical OpenType samples (`calt fB→fB`, `dlig ct st→ct st`, `frac 0/0→%`, `onum/lnum/tnum` identical) | Open Inter → OpenType features | `font-vault/src/renderer/app-adobe.js#L1559` | Open | — |
| K-06 | P2 | Filters | Junk foundry names in filter (`23 Jun`, `160 Std`, `10fourdesigngroup`, `177Studio` + `177Studio.com`, `26A1`) | Open Browse → Foundry filter / Foundries list | Previous audit `foundrySample` | Open | — |
| K-07 | P3 | Foundries | Featured Foundries spotlight text cut mid-word ("We create stunnin…", "Creating Keepsakes font…") | Open Foundries → Featured Foundries spotlight | User screenshots | Open | — |
| K-08 | P1 | Previews | `allkin-400-regular.woff2` fails to decode (OTS: `glyf: zero-length table`); likely more broken previews | Run `FONT_VAULT_ADOBE_AUDIT=1` or inspect `previews/*.woff2` | Console: `OTS parsing error: glyf: zero-length table` | Open | — |
| K-09 | P2 | Thumbnails | Dead Font Squirrel thumbnail URLs (`cdn2/cdn3.fontsquirrel.com/fnt_imgs/...`) | Run Browse grid audit | Audit `brokenImgs` | Open | — |
| K-10 | P3 | Build | `npm run dist` fails (`"node"` not recognized inside npm scripts on Windows) | Run `npm --prefix font-vault run dist` | Previous build log | Open | — |
| K-11 | P3 | Data | Junk family names can appear in catalog / Discover shelves (e.g. `UPDATED`) | Inspect `catalog_master.json.gz` / Discover shelves | Phase 4 test output | Open | — |
| Q-01 | P1 | Sync/Cache | Truncated `snapshot_cache/catalog_master.json.gz` throws unhandled `zlib.gunzipSync` (`invalid block type`) in `v8:get-discover-payload` and `v8:get-catalog-index` instead of recovering | `qa/tests/q0-isolation-scenarios.spec.js` (`corrupt-cache`) | `qa/test-results/signals/q0-scenario-corrupt-cache.json` | Open | — |
| Q-02 | P2 | Sync/Offline | `v8:sync-snapshots` throws unhandled `TypeError: fetch failed` when offline instead of returning `{ ok: false, error }` cleanly | `qa/tests/q0-isolation-scenarios.spec.js` (`offline`) | `qa/test-results/signals/q0-scenario-offline.json` | Open | — |
| Q-03 | P2 | Data/Foundries | Popular Latin families (`Montserrat`, `Nunito`, `Plus Jakarta Sans`, `Outfit`, `Poppins`, `Public Sans`) misattributed to `Indian Type Foundry` | Open Browse / Home on `dev-local` | `qa/screenshots/q0/01-browse-grid.png`, `03-home-discover.png` | Open | — |
| Q-04 | P3 | Home | Home shelf card poster does not cover full stage width on `Montserrat`/`Poppins`, letting fallback specimen text (`M...`, `Po...`) bleed on the right | Open Home / Discover → Trending now | `qa/screenshots/q0/03-home-discover.png` | Open | — |
| Q-05 | P3 | Packs | Font Pack card description text clips abruptly at right border without wrapping or ellipsis | Open Font packs route | `qa/screenshots/q0/05-packs.png` | Open | — |
| Q-06 | P2 | Thumbnails | Dead Behance poster URLs return HTTP 404 (`mir-cdn.behance.net/...`), leaving blank gaps in Browse List thumbnail strips | `qa/tests/q0-routes-smoke.spec.js` (Browse Grid & List) | `qa/test-results/signals/q0-routes-smoke.json`, `02-browse-list.png` | Open | — |
