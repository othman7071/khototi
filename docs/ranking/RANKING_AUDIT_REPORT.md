# Ranking Audit Report (v9)

- **Generated at:** `2026-12-26T12:26:46.880Z`
- **Mode:** `live`
- **Engine:** `v9`
- **Catalog size:** `70023` total (`68403` non-Arabic, `1620` Arabic)
- **Adaptive recency window:** `48 months` (56 non-Arabic fonts qualified at trending >= 55)
- **Disambiguation summary:** `4991` total signals | `3310` matched | `1681` unmatched | `15` Arabic hard-rejects | `297` knockoffs blocked

## Signal Source Counts

| Source | Entries | Status | Matched | Unmatched | Arabic Hard-Rejects | Knockoffs Blocked | Fetched At |
| --- | ---: | --- | ---: | ---: | ---: | ---: | --- |
| `webUsage` | 2870 | ok | 2274 | 596 | 10 | 162 | `2026-12-26T12:19:00.243Z` |
| `designLists` | 1424 | ok | 698 | 726 | 2 | 86 | `2026-12-26T12:19:40.560Z` |
| `culturalNoise` | 494 | ok | 268 | 226 | 0 | 40 | `2026-12-26T12:20:08.503Z` |
| `arabicSignals` | 203 | ok | 70 | 133 | 3 | 9 | `2026-12-26T12:20:15.704Z` |
| `httpArchive` | 0 | missing | 0 | 0 | 0 | 0 | `—` |

## Before vs After Zero-Score Distribution

Compared against: **Baseline Audit** (`2026-12-26T12:13:00.955Z`).

| Segment | Before Zero-Score | Before % | After Zero-Score | After % | Delta (pp) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `all` | 66996 / 70023 | 95.68% | 87 / 70023 | 0.12% | -95.56 |
| `nonArabic` | 65447 / 68403 | 95.68% | 80 / 68403 | 0.12% | -95.56 |
| `arabic` | 1549 / 1620 | 95.62% | 7 / 1620 | 0.43% | -95.19 |

## v3 Field Preservation Verification

| Field | Pre Defined | Post Defined | Pre Non-Null | Post Non-Null | Status |
| --- | ---: | ---: | ---: | ---: | --- |
| `weightManifest` | 59586 | 59586 | 59586 | 59586 | PASS |
| `posterUrlFallback` | 70023 | 70023 | 416 | 416 | PASS |
| `previewWoff2` | 70023 | 70023 | 70023 | 70023 | PASS |
| `arabicStyles` | 70023 | 70023 | 70023 | 70023 | PASS |
| `subStyle` | 50272 | 50272 | 50272 | 50272 | PASS |
| `tags` | 69907 | 69907 | 69907 | 69907 | PASS |
| `xHeight` | 60696 | 60696 | 60696 | 60696 | PASS |
| `xHeightRatio` | 60589 | 60589 | 60589 | 60589 | PASS |
| `xHeightBasis` | 60589 | 60589 | 60589 | 60589 | PASS |
| `contrast` | 60520 | 60520 | 60520 | 60520 | PASS |
| `contrastRatio` | 60485 | 60485 | 60485 | 60485 | PASS |
| `visualWeight` | 60485 | 60485 | 60485 | 60485 | PASS |
| `mirrors` | 70023 | 70023 | 70023 | 70023 | PASS |
| `posterUrls` | 404 | 404 | 404 | 404 | PASS |
| `hasTashkeel` | 1420 | 1420 | 1420 | 1420 | PASS |
| `hasWorkingTashkeel` | 1014 | 1014 | 1014 | 1014 | PASS |
| `hasKashida` | 1447 | 1447 | 1447 | 1447 | PASS |
| `supportsPersian` | 862 | 862 | 862 | 862 | PASS |
| `supportsUrdu` | 588 | 588 | 588 | 588 | PASS |
| `supportsKurdish` | 261 | 261 | 261 | 261 | PASS |
| `hasArabicNumerals` | 1399 | 1399 | 1399 | 1399 | PASS |
| `isBilingualBalanced` | 717 | 717 | 717 | 717 | PASS |
| `fontsInUseCount` | 2282 | 2282 | 2282 | 2282 | PASS |
| `fontsInUseUrl` | 2282 | 2282 | 2282 | 2282 | PASS |
| `isBrokenOrSymbol` | 120 | 120 | 120 | 120 | PASS |
| `hasBackslant` | 160 | 160 | 160 | 160 | PASS |
| `isColor` | 1443 | 1443 | 1443 | 1443 | PASS |
| `capsOnly` | 170 | 170 | 170 | 170 | PASS |
| `behanceUrl` | 1922 | 1922 | 1922 | 1922 | PASS |
| `foundryUrl` | 40131 | 40131 | 40131 | 40131 | PASS |
| `designer` | 27980 | 27980 | 27980 | 27980 | PASS |

## Benchmark Fonts Comparison (17 Fonts)

| Benchmark | Family | Before Score | Before Rank | After Score | Trend | Feat | Ar Score | Ar Trend | Ar Feat | Rank Overall | Rank Arabic | Signals | Year |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Inter | Inter | 100 | #6 | 99 | 61 | 77 | 0 | 0 | 0 | #1 | — | 3 | 2016 |
| Helvetica | Helvetica | 0 | #5372 | 88 | 51 | 67 | 0 | 0 | 0 | #35 | — | 2 | 1957 |
| Gotham | Gotham | 0 | #3097 | 81 | 12 | 39 | 0 | 0 | 0 | #85 | — | 2 | 2000 |
| Circular Std | Circular Std | 0 | #3862 | 80 | 2 | 36 | 0 | 0 | 0 | #95 | — | 2 | — |
| Proxima Nova | Proxima Nova | 0 | #3580 | 85 | 3 | 38 | 0 | 0 | 0 | #55 | — | 1 | — |
| Futura | Futura | 0 | #3641 | 85 | 48 | 63 | 0 | 0 | 0 | #50 | — | 2 | 1927 |
| Spotify Mix | Spotify Mix | 0 | #26812 | 14 | 0 | 12 | 0 | 0 | 0 | #5961 | — | 0 | — |
| Satoshi | Satoshi | 84 | #334 | 92 | 54 | 71 | 0 | 0 | 0 | #18 | — | 1 | 2021 |
| Clash Display | Clash Display | 82 | #427 | 77 | 52 | 60 | 0 | 0 | 0 | #121 | — | 1 | 2021 |
| Geist | Geist | 94 | #75 | 92 | 67 | 77 | 0 | 0 | 0 | #17 | — | 2 | 2023 |
| Bricolage Grotesque | Bricolage Grotesque | 93 | #83 | 88 | 39 | 61 | 0 | 0 | 0 | #36 | — | 1 | 2023 |
| Cairo | Cairo | 90 | #140 (ar #6) | 84 | 38 | 59 | 94 | 47 | 68 | — | #2 | 2 | 2016 |
| Alexandria | Alexandria | 90 | #139 (ar #5) | 79 | 50 | 64 | 88 | 63 | 74 | — | #6 | 3 | 2022 |
| IBM Plex Sans Arabic | IBM Plex Sans Arabic | 83 | #359 (ar #19) | 75 | 46 | 58 | 83 | 59 | 68 | — | #10 | 2 | 2021 |
| Lama Sans | Lama Sans | 0 | #26383 (ar #178) | 17 | 0 | 15 | 17 | 0 | 15 | — | #129 | 0 | — |
| Somar Sans | Somar Sans | 0 | #26398 (ar #183) | 16 | 0 | 14 | 16 | 0 | 14 | — | #159 | 0 | — |
| Proxima Nova Arabic | Proxima Nova Arabic | 0 | #54921 (ar #267) | 13 | 0 | 11 | 36 | 0 | 19 | — | #62 | 0 | — |

## Automated Page 1 QA Checks

| Check | Requirement | Actual | Status |
| --- | --- | ---: | --- |
| Arabic fonts in Top 48 Featured | `0` | 0 | PASS |
| Unverified 1-weight junk (`stylesCount === 1 && signalCount === 0`) in Top 48 Featured | `0` | 0 | PASS |
| `isBrokenOrSymbol` fonts in Top 48 Featured | `0` | 0 | PASS |
| Recent (`releaseYear >= 2022`) & Trending (`trendingScore >= 50`) on Page 1 | Info | 23 / 48 | INFO |
| Strict shelf separation across all shelves | All PASS | 8 / 8 | PASS |

### Shelf Separation Audit

| Shelf | Expected Script | Items | Arabic | Non-Arabic | Broken/Symbol | Missing IDs | Status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `popularOverall` | non-arabic | 36 | 0 | 36 | 0 | 0 | PASS |
| `trendingGlobal` | non-arabic | 36 | 0 | 36 | 0 | 0 | PASS |
| `popularArabic` | arabic | 36 | 36 | 0 | 0 | 0 | PASS |
| `trendingArabic` | arabic | 36 | 36 | 0 | 0 | 0 | PASS |
| `displayHeadlines` | non-arabic | 36 | 0 | 36 | 0 | 0 | PASS |
| `sansSerif` | non-arabic | 36 | 0 | 36 | 0 | 0 | PASS |
| `serifEditorial` | non-arabic | 36 | 0 | 36 | 0 | 0 | PASS |
| `variableFonts` | non-arabic | 36 | 0 | 36 | 0 | 0 | PASS |

## Top 48 Default Page 1 (`Featured`, Non-Arabic)

| Rank | Family | Foundry | Featured | Trending | Score | Styles | Variable | Year | Signals | Badges |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| 1 | Geist | Andrés Briganti | 77 | 67 | 92 | 18 | Yes | 2023 | 2 | Popular, Trending, Variable |
| 2 | Inter | Rasmus Andersson | 77 | 61 | 99 | 18 | Yes | 2016 | 3 | Popular, Trending, Variable |
| 3 | Libre Caslon Condensed | Pablo Impallari | 76 | 90 | 53 | 8 | Yes | 2026 | 1 | Trending, New, Variable |
| 4 | Mona Sans | Tobias Bjerrome Ahlin | 76 | 67 | 87 | 16 | Yes | 2022 | 2 | Popular, Trending, Variable |
| 5 | Kripa | Kedar Gadge | 71 | 94 | 35 | 9 | Yes | 2026 | 1 | Trending, New, Variable |
| 6 | Satoshi | Indian Type Foundry | 71 | 54 | 92 | 15 | Yes | 2021 | 1 | Popular, Variable |
| 7 | Atkinson Hyperlegible Next | Braille Institute | 70 | 58 | 88 | 14 | Yes | 2019 | 3 | Popular, Trending, Variable |
| 8 | Arimo | Steve Matteson | 70 | 56 | 89 | 10 | Yes | 2026 | 1 | Popular, Trending, New, Variable |
| 9 | Intel One Mono | Frere-Jones Type | 69 | 66 | 71 | 10 | Yes | 2025 | 2 | Trending, Variable |
| 10 | Public Sans | Indian Type Foundry | 69 | 54 | 93 | 20 | Yes | 2016 | 3 | Popular, Variable |
| 11 | Google Sans Flex | Google Fonts | 68 | 62 | 74 | 11 | Yes | 2025 | 1 | Trending, Variable |
| 12 | Hubot Sans | Tobias Bjerrome Ahlin | 68 | 59 | 77 | 16 | Yes | 2022 | 2 | Popular, Trending, Variable |
| 13 | Clarity City | VMware | 67 | 84 | 37 | 18 | Yes | 2026 | 1 | Trending, New, Variable |
| 14 | Finlandica Text | Helsinki Type Studio | 67 | 74 | 49 | 18 | Yes | 2026 | 1 | Trending, New, Variable |
| 15 | Helvetica | Linotype | 67 | 51 | 88 | 65 | No | 1957 | 2 | Popular |
| 16 | Gill Sans | Monotype | 66 | 51 | 87 | 30 | No | 1928 | 2 | Popular |
| 17 | Big Shoulders Display | Patric King | 65 | 73 | 55 | 9 | Yes | 2026 | 1 | Trending, New, Variable |
| 18 | Atkinson Hyperlegible Mono | Braille Institute | 65 | 62 | 67 | 14 | Yes | 2024 | 1 | Trending, Variable |
| 19 | Schibsted Grotesk | Bakken & Bæck | 65 | 51 | 81 | 12 | Yes | 2023 | 1 | Popular, Variable |
| 20 | Tinos | Steve Matteson | 64 | 61 | 73 | 4 | No | 2026 | 1 | Trending, New |
| 21 | TikTok Sans | missing | 64 | 60 | 66 | 7 | Yes | 2025 | 1 | Trending, Variable |
| 22 | Host Grotesk | Element Type | 64 | 54 | 73 | 14 | Yes | 2024 | 1 | Variable |
| 23 | Onest | Dmitri Voloshin | 64 | 49 | 83 | 10 | Yes | 2023 | 1 | Popular, Variable |
| 24 | Plus Jakarta Sans | Indian Type Foundry | 64 | 41 | 94 | 16 | Yes | 2020 | 3 | Popular, Variable |
| 25 | LXGW WenKai TC | LXGW | 63 | 67 | 67 | 3 | No | 2021 | 2 | Trending |
| 26 | Lilex | Mike Abbink | 63 | 56 | 67 | 14 | Yes | 2019 | 2 | Trending, Variable |
| 27 | Futura | URW Type Foundry | 63 | 48 | 85 | 20 | No | 1927 | 2 | Popular |
| 28 | Univers | Adrian Frutiger | 63 | 47 | 86 | 27 | No | 1957 | 2 | Popular |
| 29 | Fira Code | The Mozilla Foundation | 63 | 44 | 90 | 5 | Yes | 2014 | 2 | Popular, Variable |
| 30 | Roboto Mono | Christian Robertson | 63 | 43 | 90 | 14 | Yes | 2025 | 2 | Popular, Variable |
| 31 | Sora | Indian Type Foundry | 63 | 42 | 90 | 18 | Yes | 2020 | 3 | Popular, Variable |
| 32 | Valley Sans | Niklas Ekholm | 62 | 74 | 34 | 18 | Yes | 2026 | 1 | Trending, New, Variable |
| 33 | Strichpunkt Sans | René Bieder | 62 | 70 | 47 | 6 | Yes | 2026 | 1 | Trending, New, Variable |
| 34 | Martian Mono | Roman Shamin | 62 | 50 | 73 | 42 | Yes | 2022 | 1 | Variable |
| 35 | Geist Mono | Andrés Briganti | 62 | 46 | 82 | 18 | Yes | 2024 | 1 | Popular, Variable |
| 36 | Space Grotesk | Indian Type Foundry | 62 | 41 | 93 | 6 | Yes | 2017 | 3 | Popular, Variable |
| 37 | Archivo | Indian Type Foundry | 62 | 35 | 94 | 20 | Yes | 2012 | 3 | Popular, Variable |
| 38 | DM Sans | Colophon Foundry | 62 | 35 | 94 | 20 | Yes | 2019 | 2 | Popular, Variable |
| 39 | Poppins | Indian Type Foundry | 62 | 33 | 98 | 24 | Yes | 2015 | 2 | Popular, Variable |
| 40 | Tiny5 | Stefan Schmidt | 61 | 63 | 55 | 18 | Yes | 2024 | 1 | Trending, Variable |
| 41 | Special Gothic | Alistair McCready | 61 | 62 | 58 | 4 | Yes | 2025 | 1 | Trending, Variable |
| 42 | Pixelify Sans | Stefie Justprince | 61 | 54 | 70 | 5 | Yes | 2023 | 1 | Variable |
| 43 | General Sans | Indian Type Foundry | 61 | 51 | 78 | 14 | Yes | 2021 | 1 | Popular, Variable |
| 44 | Switzer | Indian Type Foundry | 61 | 50 | 79 | 20 | Yes | 2021 | 1 | Popular, Variable |
| 45 | Golos Text | Alexandra Korolkova | 61 | 50 | 74 | 6 | Yes | 2023 | 1 | Variable |
| 46 | Caslon | Adobe | 61 | 47 | 78 | 8 | Yes | 1734 | 2 | Popular, Variable |
| 47 | ITC Garamond | Adobe | 61 | 46 | 79 | 24 | No | 1530 | 4 | Popular |
| 48 | Instrument Sans | — | 61 | 43 | 82 | 24 | Yes | 2023 | 1 | Popular, Variable |

### Page 1 `releaseYear >= 2025` Watchlist

Fonts on Page 1 with `releaseYear >= 2025` (verify whether Google Fonts `dateAdded` reflects original release vs. catalog re-add/variable upgrade):

- **Libre Caslon Condensed** (Pablo Impallari): year=`2026`, featured=`76`, trending=`90`, score=`53`, styles=`8`, variable=`true`
- **Kripa** (Kedar Gadge): year=`2026`, featured=`71`, trending=`94`, score=`35`, styles=`9`, variable=`true`
- **Arimo** (Steve Matteson): year=`2026`, featured=`70`, trending=`56`, score=`89`, styles=`10`, variable=`true`
- **Intel One Mono** (Frere-Jones Type): year=`2025`, featured=`69`, trending=`66`, score=`71`, styles=`10`, variable=`true`
- **Google Sans Flex** (Google Fonts): year=`2025`, featured=`68`, trending=`62`, score=`74`, styles=`11`, variable=`true`
- **Clarity City** (VMware): year=`2026`, featured=`67`, trending=`84`, score=`37`, styles=`18`, variable=`true`
- **Finlandica Text** (Helsinki Type Studio): year=`2026`, featured=`67`, trending=`74`, score=`49`, styles=`18`, variable=`true`
- **Big Shoulders Display** (Patric King): year=`2026`, featured=`65`, trending=`73`, score=`55`, styles=`9`, variable=`true`
- **Tinos** (Steve Matteson): year=`2026`, featured=`64`, trending=`61`, score=`73`, styles=`4`, variable=`false`
- **TikTok Sans** (missing): year=`2025`, featured=`64`, trending=`60`, score=`66`, styles=`7`, variable=`true`
- **Roboto Mono** (Christian Robertson): year=`2025`, featured=`63`, trending=`43`, score=`90`, styles=`14`, variable=`true`
- **Valley Sans** (Niklas Ekholm): year=`2026`, featured=`62`, trending=`74`, score=`34`, styles=`18`, variable=`true`
- **Strichpunkt Sans** (René Bieder): year=`2026`, featured=`62`, trending=`70`, score=`47`, styles=`6`, variable=`true`
- **Special Gothic** (Alistair McCready): year=`2025`, featured=`61`, trending=`62`, score=`58`, styles=`4`, variable=`true`

## Top 30 Trending Global (Non-Arabic)

| Rank | Family | Foundry | Trending | Featured | Score | Styles | Variable | Year | Signals |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 1 | Kripa | Kedar Gadge | 94 | 71 | 35 | 9 | Yes | 2026 | 1 |
| 2 | Libre Caslon Condensed | Pablo Impallari | 90 | 76 | 53 | 8 | Yes | 2026 | 1 |
| 3 | Clarity City | VMware | 84 | 67 | 37 | 18 | Yes | 2026 | 1 |
| 4 | Caacupe One | Magdalena Alonso Rebollo | 83 | 51 | 11 | 1 | No | 2026 | 1 |
| 5 | Gveret Levin | AlefAlefAlef | 77 | 58 | 39 | 1 | No | 2026 | 1 |
| 6 | Datatype | Frank Tisellano | 76 | 58 | 28 | 9 | Yes | 2026 | 1 |
| 7 | Geomini | FontBob | 75 | 59 | 31 | 8 | Yes | 2026 | 1 |
| 8 | Finlandica Text | Helsinki Type Studio | 74 | 67 | 49 | 18 | Yes | 2026 | 1 |
| 9 | Valley Sans | Niklas Ekholm | 74 | 62 | 34 | 18 | Yes | 2026 | 1 |
| 10 | Scoutie Sans | Tyler Finck | 74 | 60 | 29 | 14 | Yes | 2026 | 1 |
| 11 | Big Shoulders Display | Patric King | 73 | 65 | 55 | 9 | Yes | 2026 | 1 |
| 12 | Bpmf Iansui | But Ko | 73 | 46 | 14 | 1 | No | 2026 | 1 |
| 13 | Playwrite FR Trad Guides | TypeTogether | 71 | 47 | 19 | 1 | No | 2024 | 1 |
| 14 | Strichpunkt Sans | René Bieder | 70 | 62 | 47 | 6 | Yes | 2026 | 1 |
| 15 | Alien Block | Kensuke Uchida | 70 | 45 | 15 | 1 | No | 2026 | 1 |
| 16 | Geist | Andrés Briganti | 67 | 77 | 92 | 18 | Yes | 2023 | 2 |
| 17 | Mona Sans | Tobias Bjerrome Ahlin | 67 | 76 | 87 | 16 | Yes | 2022 | 2 |
| 18 | LXGW WenKai TC | LXGW | 67 | 63 | 67 | 3 | No | 2021 | 2 |
| 19 | Jersey 15 | Sarah Cadigan-Fried | 67 | 55 | 49 | 1 | No | 2024 | 1 |
| 20 | Playwrite AU VIC Guides | TypeTogether | 67 | 45 | 20 | 1 | No | 2024 | 1 |
| 21 | Playwrite NZ Guides | TypeTogether | 67 | 45 | 19 | 1 | No | 2024 | 1 |
| 22 | Intel One Mono | Frere-Jones Type | 66 | 69 | 71 | 10 | Yes | 2025 | 2 |
| 23 | SN Pro | Tobias Whetton | 65 | 59 | 41 | 16 | Yes | 2026 | 1 |
| 24 | Geist Pixel | Andrés Briganti | 65 | 54 | 41 | 1 | Yes | 2026 | 1 |
| 25 | Saira Stencil One | Omnibus-Type | 64 | 54 | 47 | 1 | No | 2026 | 1 |
| 26 | Tiny5 | Stefan Schmidt | 63 | 61 | 55 | 18 | Yes | 2024 | 1 |
| 27 | Departure Mono | — | 63 | 59 | 66 | 1 | No | 2024 | 2 |
| 28 | LINE Seed JP | LY | 63 | 59 | 62 | 4 | No | 2026 | 1 |
| 29 | Edu VIC WA NT Hand | Tina Anderson | 63 | 51 | 30 | 4 | Yes | 2025 | 1 |
| 30 | WDXL Lubrifont TC | NightFurySL2001 | 63 | 50 | 36 | 1 | No | 2025 | 1 |

## Top 30 Popular Overall (Non-Arabic)

| Rank | Family | Foundry | Score | Featured | Trending | Styles | Variable | Year | Signals |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 1 | Inter | Rasmus Andersson | 99 | 77 | 61 | 18 | Yes | 2016 | 3 |
| 2 | Poppins | Indian Type Foundry | 98 | 62 | 33 | 24 | Yes | 2015 | 2 |
| 3 | Montserrat | Indian Type Foundry | 98 | 61 | 31 | 20 | Yes | 2010 | 3 |
| 4 | Roboto | Christian Robertson | 98 | 61 | 32 | 18 | Yes | 2011 | 3 |
| 5 | Work Sans | Indian Type Foundry | 97 | 60 | 31 | 20 | Yes | 2014 | 3 |
| 6 | Open Sans | Steve Matteson | 97 | 60 | 31 | 12 | Yes | 2010 | 3 |
| 7 | Plus Jakarta Sans | Indian Type Foundry | 94 | 64 | 41 | 16 | Yes | 2020 | 3 |
| 8 | Archivo | Indian Type Foundry | 94 | 62 | 35 | 20 | Yes | 2012 | 3 |
| 9 | DM Sans | Colophon Foundry | 94 | 62 | 35 | 20 | Yes | 2019 | 2 |
| 10 | Public Sans | Indian Type Foundry | 93 | 69 | 54 | 20 | Yes | 2016 | 3 |
| 11 | Space Grotesk | Indian Type Foundry | 93 | 62 | 41 | 6 | Yes | 2017 | 3 |
| 12 | JetBrains Mono | Indian Type Foundry | 93 | 61 | 40 | 18 | Yes | 2019 | 3 |
| 13 | Lato | Łukasz Dziedzic | 93 | 60 | 37 | 18 | No | 2010 | 3 |
| 14 | Noto Sans | Google Fonts | 93 | 60 | 31 | 72 | Yes | 2013 | 2 |
| 15 | EB Garamond | — | 93 | 58 | 31 | 10 | Yes | 2010 | 3 |
| 16 | Playfair Display | Claus Eggers Sørensen | 93 | 58 | 30 | 12 | Yes | 2011 | 2 |
| 17 | Geist | Andrés Briganti | 92 | 77 | 67 | 18 | Yes | 2023 | 2 |
| 18 | Satoshi | Indian Type Foundry | 92 | 71 | 54 | 15 | Yes | 2021 | 1 |
| 19 | Outfit | Indian Type Foundry | 92 | 61 | 39 | 10 | Yes | 2021 | 2 |
| 20 | Nunito | Indian Type Foundry | 92 | 59 | 32 | 20 | Yes | 2012 | 2 |
| 21 | Raleway | Matt McInerney | 92 | 49 | 14 | 22 | Yes | 2012 | 2 |
| 22 | Manrope | Indian Type Foundry | 91 | 57 | 32 | 8 | Yes | 2019 | 2 |
| 23 | Lora | Indian Type Foundry | 91 | 57 | 31 | 10 | Yes | 2011 | 2 |
| 24 | Oswald | Indian Type Foundry | 91 | 48 | 15 | 7 | Yes | 2012 | 2 |
| 25 | Fira Code | The Mozilla Foundation | 90 | 63 | 44 | 5 | Yes | 2014 | 2 |
| 26 | Sora | Indian Type Foundry | 90 | 63 | 42 | 18 | Yes | 2020 | 3 |
| 27 | Roboto Mono | Christian Robertson | 90 | 63 | 43 | 14 | Yes | 2025 | 2 |
| 28 | Merriweather | Sorkin Type | 90 | 59 | 33 | 14 | Yes | 2011 | 2 |
| 29 | Source Code Pro | Adobe | 90 | 47 | 12 | 19 | Yes | 2012 | 3 |
| 30 | Arimo | Steve Matteson | 89 | 70 | 56 | 10 | Yes | 2026 | 1 |

## Top 30 Top Arabic (`arabicScore`)

| Rank | Family | Foundry | Arabic Score | Ar Trend | Ar Feat | Global Score | Styles | Variable | Year | Signals |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 1 | Rubik | Hubert and Fischer | 97 | 39 | 65 | 92 | 14 | Yes | 2015 | 3 |
| 2 | Cairo | Mohamed Gaber | 94 | 47 | 68 | 84 | 9 | Yes | 2016 | 2 |
| 3 | Google Sans | Google Fonts | 91 | 53 | 69 | 86 | 8 | Yes | 2025 | 3 |
| 4 | Vazirmatn | Saber Rastikerdar | 90 | 50 | 68 | 85 | 10 | Yes | 2015 | 3 |
| 5 | Noto Sans Arabic | Google Fonts | 90 | 26 | 55 | 79 | 9 | Yes | 2020 | 2 |
| 6 | Alexandria | Mohamed Gaber | 88 | 63 | 74 | 79 | 9 | Yes | 2022 | 3 |
| 7 | Mada | Khaled Hosny | 88 | 57 | 71 | 73 | 8 | Yes | 2011 | 3 |
| 8 | Tajawal | Mohamed Gaber | 87 | 54 | 67 | 72 | 12 | No | 2018 | 2 |
| 9 | Noto Kufi Arabic | Google Fonts | 85 | 43 | 62 | 71 | 9 | Yes | 2020 | 2 |
| 10 | IBM Plex Sans Arabic | Mike Abbink | 83 | 59 | 68 | 75 | 7 | No | 2021 | 2 |
| 11 | Noto Naskh Arabic | Google Fonts | 83 | 46 | 62 | 74 | 4 | Yes | 2020 | 2 |
| 12 | Changa | Eduardo Tunni | 83 | 35 | 57 | 71 | 8 | Yes | 2016 | 2 |
| 13 | Readex Pro | Thomas Jockin | 82 | 53 | 66 | 71 | 6 | Yes | 2021 | 2 |
| 14 | El Messiri | Mohamed Gaber | 82 | 47 | 63 | 71 | 5 | Yes | 2016 | 2 |
| 15 | Reem Kufi | Khaled Hosny | 79 | 47 | 61 | 64 | 4 | Yes | 2016 | 2 |
| 16 | Almarai | Boutros | 79 | 44 | 58 | 67 | 4 | No | 2019 | 2 |
| 17 | Noto Nastaliq Urdu | Google Fonts | 78 | 46 | 59 | 67 | 4 | Yes | 2020 | 2 |
| 18 | Baloo Bhaijaan 2 | Ek Type | 77 | 62 | 69 | 65 | 6 | Yes | 2021 | 2 |
| 19 | Lalezar | Borna Izadpanah | 75 | 36 | 50 | 64 | 1 | No | 2016 | 2 |
| 20 | Arial | Robin Nicholas | 74 | 33 | 52 | 81 | 12 | No | 1982 | 2 |
| 21 | Markazi Text | Borna Izadpanah | 73 | 62 | 67 | 62 | 4 | Yes | 2018 | 2 |
| 22 | Lemonada | Mohamed Gaber | 73 | 59 | 66 | 60 | 5 | Yes | 2016 | 2 |
| 23 | Fustat | Mohamed Gaber | 71 | 51 | 61 | 59 | 7 | Yes | 2024 | 2 |
| 24 | Lateef | SIL International | 70 | 63 | 66 | 57 | 7 | No | 2015 | 2 |
| 25 | Handjet | Rosetta | 68 | 64 | 68 | 59 | 9 | Yes | 2020 | 2 |
| 26 | Kufam | Original Type | 67 | 33 | 52 | 57 | 18 | Yes | 2020 | 2 |
| 27 | Estedad | Amin Abedi | 66 | 63 | 67 | 67 | 12 | Yes | 2017 | 3 |
| 28 | Cascadia Code | Aaron Bell | 66 | 48 | 57 | 64 | 12 | Yes | 2025 | 3 |
| 29 | Graphik Arabic | Commercial Type | 66 | 7 | 34 | 17 | 9 | No | — | 1 |
| 30 | Zain | Boutros | 65 | 64 | 65 | 54 | 12 | No | 2024 | 2 |

## Top 30 Trending Arabic (`arabicTrendingScore`)

| Rank | Family | Foundry | Ar Trend | Ar Feat | Arabic Score | Styles | Variable | Year | Signals |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 1 | Beiruti | Boutros | 79 | 71 | 54 | 8 | Yes | 2024 | 2 |
| 2 | Playpen Sans Arabic | TypeTogether | 70 | 67 | 57 | 8 | Yes | 2025 | 2 |
| 3 | Harmattan | SIL International | 66 | 63 | 60 | 4 | No | 2020 | 2 |
| 4 | Handjet | Rosetta | 64 | 68 | 68 | 9 | Yes | 2020 | 2 |
| 5 | Zain | Boutros | 64 | 65 | 65 | 12 | No | 2024 | 2 |
| 6 | Alexandria | Mohamed Gaber | 63 | 74 | 88 | 9 | Yes | 2022 | 3 |
| 7 | Estedad | Amin Abedi | 63 | 67 | 66 | 12 | Yes | 2017 | 3 |
| 8 | Lateef | SIL International | 63 | 66 | 70 | 7 | No | 2015 | 2 |
| 9 | Baloo Bhaijaan 2 | Ek Type | 62 | 69 | 77 | 6 | Yes | 2021 | 2 |
| 10 | Markazi Text | Borna Izadpanah | 62 | 67 | 73 | 4 | Yes | 2018 | 2 |
| 11 | Rakkas | Zeynep Akay | 60 | 59 | 62 | 1 | No | 2016 | 2 |
| 12 | IBM Plex Sans Arabic | Mike Abbink | 59 | 68 | 83 | 7 | No | 2021 | 2 |
| 13 | Lemonada | Mohamed Gaber | 59 | 66 | 73 | 5 | Yes | 2016 | 2 |
| 14 | Katibeh | KB Studio | 59 | 54 | 52 | 1 | No | 2016 | 2 |
| 15 | Marhey | Nur Syamsi | 58 | 61 | 59 | 5 | Yes | 2022 | 2 |
| 16 | Mada | Khaled Hosny | 57 | 71 | 88 | 8 | Yes | 2011 | 3 |
| 17 | Parastoo | Saber Rastikerdar | 55 | 50 | 34 | 4 | Yes | 2025 | 2 |
| 18 | Tajawal | Mohamed Gaber | 54 | 67 | 87 | 12 | No | 2018 | 2 |
| 19 | DejaVu Sans | DejaVu | 54 | 58 | 56 | 21 | No | 2026 | 1 |
| 20 | Google Sans | Google Fonts | 53 | 69 | 91 | 8 | Yes | 2025 | 3 |
| 21 | Readex Pro | Thomas Jockin | 53 | 66 | 82 | 6 | Yes | 2021 | 2 |
| 22 | Cascadia Mono | Aaron Bell | 53 | 59 | 57 | 12 | Yes | 2025 | 2 |
| 23 | Fustat | Mohamed Gaber | 51 | 61 | 71 | 7 | Yes | 2024 | 2 |
| 24 | Blaka Hollow | Mohamed Gaber | 51 | 37 | 19 | 1 | No | 2022 | 2 |
| 25 | Vazirmatn | Saber Rastikerdar | 50 | 68 | 90 | 10 | Yes | 2015 | 3 |
| 26 | Cascadia Code | Aaron Bell | 48 | 57 | 66 | 12 | Yes | 2025 | 3 |
| 27 | Alyamama | Yazeed Omar | 48 | 53 | 51 | 7 | Yes | 2026 | 2 |
| 28 | Cairo | Mohamed Gaber | 47 | 68 | 94 | 9 | Yes | 2016 | 2 |
| 29 | El Messiri | Mohamed Gaber | 47 | 63 | 82 | 5 | Yes | 2016 | 2 |
| 30 | Reem Kufi | Khaled Hosny | 47 | 61 | 79 | 4 | Yes | 2016 | 2 |

## Collision & Disambiguation Audit

Totals across run: **297** knockoffs blocked, **15** Arabic hard-rejects. Below are sampled collisions captured by the disambiguator (30 sampled events).

### Sample Blocked Knockoffs

| Source | Signal Name | Winner (Conf / Tier) | Blocked Candidate (Conf / Tier) | Reason |
| --- | --- | --- | --- | --- |
| `webUsage` | Bebas Neue | Bebas Neue (`81.97` / `exact`) | Bebas Neue Pro (`76.5` / `edition_stripped`) | `foundry_mismatch` |
| `webUsage` | Instrument Sans | Instrument Sans (`92.75` / `exact`) | Instrument Sans font FREE (`95.5` / `edition_stripped`) | `foundry_mismatch` |
| `webUsage` | Hanken Grotesk | Hanken Grotesk (`100` / `exact`) | Hanken Grotesk ( HK Grotesk ) font FREE (`94.47` / `edition_stripped`) | `foundry_mismatch` |
| `webUsage` | Pacifico | Pacifico (`92` / `exact`) | Pacifico Pro (`30.75` / `edition_stripped`) | `below_threshold+outside_margin+category_mismatch` |
| `webUsage` | Be Vietnam Pro | Be Vietnam Pro (`93.97` / `exact`) | Be Vietnam (`92.42` / `edition_stripped`) | `foundry_mismatch` |
| `webUsage` | Crimson Pro | Crimson Pro (`93.51` / `exact`) | Crimson (`76.51` / `edition_stripped`) | `foundry_mismatch` |
| `webUsage` | Comic Neue | Comic Neue (`45.75` / `exact`) | [Free for limited time] Comic Neue (`5.5` / `edition_stripped`) | `below_threshold+outside_margin+foundry_mismatch+single_weight_knockoff` |
| `webUsage` | Sacramento | Sacramento (`92` / `exact`) | Sacramento Pro (`70.75` / `edition_stripped`) | `outside_margin+foundry_mismatch` |
| `webUsage` | Satisfy | Satisfy (`90` / `exact`) | Satisfy Pro (`60.5` / `edition_stripped`) | `outside_margin+foundry_mismatch+single_weight_knockoff` |
| `webUsage` | Mona Sans | Mona Sans (`100` / `exact`) | Mona Sans 2.0 FREE font (`89.5` / `edition_stripped`) | `foundry_mismatch` |
| `webUsage` | Audiowide | Audiowide (`72` / `exact`) | Audiowide Pro (`42.5` / `edition_stripped`) | `below_threshold+outside_margin+foundry_mismatch+single_weight_knockoff` |
| `webUsage` | Bree Serif | Bree Serif (`90` / `exact`) | BREE SERIF FONT FAMILY (12 STYLE) (`60.5` / `edition_stripped`) | `outside_margin+foundry_mismatch+single_weight_knockoff` |
| `webUsage` | Istok Web | Istok Web (`96` / `exact`) | Istok (`75.5` / `edition_stripped`) | `outside_margin+single_weight_knockoff` |
| `webUsage` | Chewy | Chewy (`70` / `exact`) | Chewy Pro (`40.5` / `edition_stripped`) | `below_threshold+outside_margin+foundry_mismatch+single_weight_knockoff` |
| `webUsage` | Ultra | Ultra (`90` / `exact`) | GT Ultra (`71.5` / `prefix_stripped`) | `single_weight_knockoff` |
| `webUsage` | Ultra | Ultra (`90` / `exact`) | Ultra Pro (`13.75` / `edition_stripped`) | `below_threshold+outside_margin+foundry_mismatch` |
| `webUsage` | Kantumruy Pro | Kantumruy Pro (`100` / `exact`) | Kantumruy (`68.75` / `edition_stripped`) | `outside_margin+foundry_mismatch` |
| `webUsage` | Anonymous Pro | Anonymous Pro (`96` / `exact`) | Anonymous (`79` / `edition_stripped`) | `single_weight_knockoff` |
| `webUsage` | Cal Sans | Cal Sans (`92` / `exact`) | Cal Sans FREE font (`77.5` / `edition_stripped`) | `single_weight_knockoff` |
| `webUsage` | Sofia | Sofia (`51` / `exact`) | Sofia Pro (`23` / `edition_stripped`) | `below_threshold+outside_margin+foundry_mismatch` |

### Sample Arabic Hard-Rejects

_None in the first 30 sampled collision events (check source-level Arabic Hard-Rejects count above for full-run total)._

### Sample Verified Secondary Matches

| Source | Signal Name | Winner (Conf) | Secondary Matches (Conf / Weight) |
| --- | --- | --- | --- |
| `webUsage` | Instrument Serif | Instrument Serif (`93`) | Instrument Serif font FREE (80.5 / w=0.75), Instrument Serif (Open Sourced) (78.5 / w=0.75) |
| `webUsage` | Schibsted Grotesk | Schibsted Grotesk (`100`) | Schibsted Grotesk (Open Sourced) (92.92 / w=0.75) |
| `webUsage` | PT Sans | PT Sans (`98`) | PT Sans Pro (91.5 / w=0.75) |
| `webUsage` | PT Serif | PT Serif (`98`) | PT Serif Pro (91.5 / w=0.75) |
| `webUsage` | Titillium Web | Titillium Web (`100`) | Titillium (91 / w=0.75) |
| `webUsage` | Atkinson Hyperlegible | Atkinson Hyperlegible Next (`97.42`) | Atkinson Hyperlegible (96 / w=0.75) |
| `webUsage` | Atkinson Hyperlegible Next | Atkinson Hyperlegible Next (`100`) | Atkinson Hyperlegible (88 / w=0.75) |
| `webUsage` | IM Fell English | IM Fell English (`95`) | IM FELL English PRO (84 / w=0.75) |
| `webUsage` | Style Script | Style Script (`92`) | Style Script (Style ROB) (87.01 / w=0.75) |

