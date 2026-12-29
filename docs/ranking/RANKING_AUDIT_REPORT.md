# Ranking Audit Report (v9)

- **Generated at:** `2026-12-29T17:48:47.329Z`
- **Mode:** `live`
- **Engine:** `v9`
- **Catalog size:** `70508` total (`68869` non-Arabic, `1639` Arabic)
- **Adaptive recency window:** `18 months` (80 non-Arabic fonts qualified at trending >= 55)
- **Disambiguation summary:** `5056` total signals | `3797` matched | `1259` unmatched | `15` Arabic hard-rejects | `354` knockoffs blocked

## Signal Source Counts

| Source | Entries | Status | Matched | Unmatched | Arabic Hard-Rejects | Knockoffs Blocked | Fetched At |
| --- | ---: | --- | ---: | ---: | ---: | ---: | --- |
| `webUsage` | 2870 | ok | 2690 | 180 | 10 | 214 | `2026-12-26T12:19:00.243Z` |
| `designLists` | 1424 | ok | 698 | 726 | 2 | 86 | `2026-12-26T12:19:40.560Z` |
| `culturalNoise` | 494 | ok | 274 | 220 | 0 | 40 | `2026-12-26T12:20:08.503Z` |
| `arabicSignals` | 203 | ok | 72 | 131 | 3 | 9 | `2026-12-26T12:20:15.704Z` |
| `httpArchive` | 0 | missing | 0 | 0 | 0 | 0 | `—` |
| `editorialSocial` | 65 | ok | 63 | 2 | 0 | 5 | `2026-12-29T17:20:59.769Z` |

## Before vs After Zero-Score Distribution

Compared against: **Baseline Audit** (`2026-12-26T12:13:00.955Z`).

| Segment | Before Zero-Score | Before % | After Zero-Score | After % | Delta (pp) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `all` | 66996 / 70023 | 95.68% | 87 / 70508 | 0.12% | -95.56 |
| `nonArabic` | 65447 / 68403 | 95.68% | 80 / 68869 | 0.12% | -95.56 |
| `arabic` | 1549 / 1620 | 95.62% | 7 / 1639 | 0.43% | -95.19 |

## v3 Field Preservation Verification

| Field | Pre Defined | Post Defined | Pre Non-Null | Post Non-Null | Status |
| --- | ---: | ---: | ---: | ---: | --- |
| `weightManifest` | 60071 | 60071 | 60071 | 60071 | PASS |
| `posterUrlFallback` | 70508 | 70508 | 901 | 901 | PASS |
| `previewWoff2` | 70508 | 70508 | 70508 | 70508 | PASS |
| `arabicStyles` | 70508 | 70508 | 70508 | 70508 | PASS |
| `subStyle` | 50757 | 50757 | 50595 | 50595 | PASS |
| `tags` | 70392 | 70392 | 70392 | 70392 | PASS |
| `xHeight` | 61181 | 61181 | 61181 | 61181 | PASS |
| `xHeightRatio` | 61062 | 61062 | 61062 | 61062 | PASS |
| `xHeightBasis` | 61062 | 61062 | 61062 | 61062 | PASS |
| `contrast` | 61005 | 61005 | 61005 | 61005 | PASS |
| `contrastRatio` | 60934 | 60934 | 60934 | 60934 | PASS |
| `visualWeight` | 60934 | 60934 | 60934 | 60934 | PASS |
| `mirrors` | 70508 | 70508 | 70508 | 70508 | PASS |
| `posterUrls` | 420 | 420 | 420 | 420 | PASS |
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
| `foundryUrl` | 40428 | 40428 | 40428 | 40428 | PASS |
| `designer` | 27997 | 27997 | 27997 | 27997 | PASS |

## Benchmark Fonts Comparison (17 Fonts)

| Benchmark | Family | Before Score | Before Rank | After Score | Trend | Feat | Ar Score | Ar Trend | Ar Feat | Rank Overall | Rank Arabic | Signals | Year |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Inter | Inter | 100 | #6 | 99 | 61 | 77 | 0 | 0 | 0 | #1 | — | 3 | 2016 |
| Helvetica | Helvetica | 0 | #5372 | 88 | 51 | 67 | 0 | 0 | 0 | #49 | — | 2 | 1957 |
| Gotham | Gotham | 0 | #3097 | 81 | 12 | 39 | 0 | 0 | 0 | #97 | — | 2 | 2000 |
| Circular Std | Circular Std | 0 | #3862 | 80 | 2 | 36 | 0 | 0 | 0 | #107 | — | 2 | — |
| Proxima Nova | Proxima Nova | 0 | #3580 | 85 | 3 | 38 | 0 | 0 | 0 | #68 | — | 1 | — |
| Futura | Futura | 0 | #3641 | 85 | 48 | 63 | 0 | 0 | 0 | #63 | — | 2 | 1927 |
| Spotify Mix | Spotify Mix | 0 | #26812 | 14 | 0 | 12 | 0 | 0 | 0 | #5978 | — | 0 | — |
| Satoshi | Satoshi | 84 | #334 | 92 | 60 | 74 | 0 | 0 | 0 | #23 | — | 2 | 2021 |
| Clash Display | Clash Display | 82 | #427 | 77 | 62 | 66 | 0 | 0 | 0 | #133 | — | 2 | 2021 |
| Geist | Geist | 94 | #75 | 95 | 68 | 78 | 0 | 0 | 0 | #9 | — | 3 | 2023 |
| Bricolage Grotesque | Bricolage Grotesque | 93 | #83 | 94 | 68 | 79 | 0 | 0 | 0 | #12 | — | 2 | 2023 |
| Cairo | Cairo | 90 | #140 (ar #6) | 96 | 65 | 78 | 97 | 65 | 78 | — | #1 | 3 | 2016 |
| Alexandria | Alexandria | 90 | #139 (ar #5) | 94 | 69 | 80 | 95 | 70 | 81 | — | #3 | 4 | 2022 |
| IBM Plex Sans Arabic | IBM Plex Sans Arabic | 83 | #359 (ar #19) | 88 | 68 | 75 | 88 | 69 | 75 | — | #9 | 3 | 2021 |
| Lama Sans | Lama Sans | 0 | #26383 (ar #178) | 66 | 53 | 61 | 57 | 48 | 55 | — | #39 | 1 | — |
| Somar Sans | Somar Sans | 0 | #26398 (ar #183) | 64 | 52 | 59 | 55 | 46 | 53 | — | #42 | 1 | — |
| Proxima Nova Arabic | Proxima Nova Arabic | 0 | #54921 (ar #267) | 13 | 0 | 11 | 36 | 0 | 19 | — | #67 | 0 | — |

## Automated Page 1 QA Checks

| Check | Requirement | Actual | Status |
| --- | --- | ---: | --- |
| Arabic fonts in Top 48 Featured | `0` | 0 | PASS |
| Unverified 1-weight junk (`stylesCount === 1 && signalCount === 0`) in Top 48 Featured | `0` | 0 | PASS |
| `isBrokenOrSymbol` fonts in Top 48 Featured | `0` | 0 | PASS |
| Recent (`releaseYear >= 2022`) & Trending (`trendingScore >= 50`) on Page 1 | Info | 25 / 48 | INFO |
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
| 1 | Big Shoulders Display | Patric King | 85 | 97 | 73 | 9 | Yes | 2026 | 2 | Trending, New, Variable |
| 2 | Google Sans Flex | Google Fonts | 80 | 75 | 89 | 11 | Yes | 2025 | 2 | Popular, Trending, Variable |
| 3 | Bricolage Grotesque | Mathieu Triay | 79 | 68 | 94 | 21 | Yes | 2023 | 2 | Popular, Trending, Variable |
| 4 | Mona Sans | Tobias Bjerrome Ahlin | 79 | 67 | 95 | 16 | Yes | 2022 | 3 | Popular, Trending, Variable |
| 5 | Geist | Andrés Briganti | 78 | 68 | 95 | 18 | Yes | 2023 | 3 | Popular, Trending, Variable |
| 6 | Fraunces | Undercase Type | 78 | 64 | 96 | 18 | Yes | 2020 | 3 | Popular, Trending, Variable |
| 7 | Onest | Dmitri Voloshin | 77 | 67 | 91 | 10 | Yes | 2023 | 2 | Popular, Trending, Variable |
| 8 | Instrument Sans | — | 77 | 67 | 89 | 24 | Yes | 2023 | 2 | Popular, Trending, Variable |
| 9 | Inter | Rasmus Andersson | 77 | 61 | 99 | 18 | Yes | 2016 | 3 | Popular, Trending, Variable |
| 10 | Libre Caslon Condensed | Pablo Impallari | 76 | 90 | 53 | 8 | Yes | 2026 | 1 | Trending, New, Variable |
| 11 | Schibsted Grotesk | Bakken & Bæck | 76 | 67 | 88 | 12 | Yes | 2023 | 2 | Popular, Trending, Variable |
| 12 | JetBrains Mono | Indian Type Foundry | 76 | 65 | 95 | 18 | Yes | 2019 | 4 | Popular, Trending, Variable |
| 13 | Space Grotesk | Indian Type Foundry | 76 | 65 | 95 | 6 | Yes | 2017 | 4 | Popular, Trending, Variable |
| 14 | Epilogue | Indian Type Foundry | 76 | 63 | 92 | 20 | Yes | 2020 | 3 | Popular, Trending, Variable |
| 15 | Red Hat Display | Indian Type Foundry | 76 | 62 | 94 | 20 | Yes | 2019 | 3 | Popular, Trending, Variable |
| 16 | Geist Mono | Andrés Briganti | 75 | 65 | 89 | 18 | Yes | 2024 | 2 | Popular, Trending, Variable |
| 17 | Hubot Sans | Tobias Bjerrome Ahlin | 75 | 65 | 89 | 16 | Yes | 2022 | 3 | Popular, Trending, Variable |
| 18 | Cormorant Garamond | — | 75 | 63 | 90 | 10 | Yes | 2016 | 2 | Popular, Trending, Variable |
| 19 | Gabarito | Naipe Foundry | 74 | 67 | 85 | 7 | Yes | 2023 | 2 | Popular, Trending, Variable |
| 20 | Unbounded | NaN | 74 | 67 | 85 | 8 | Yes | 2022 | 2 | Popular, Trending, Variable |
| 21 | Syne | Bonjour Monde | 74 | 64 | 91 | 5 | Yes | 2020 | 3 | Popular, Trending, Variable |
| 22 | Satoshi | Indian Type Foundry | 74 | 60 | 92 | 15 | Yes | 2021 | 2 | Popular, Trending, Variable |
| 23 | Funnel Display | NORD ID | 73 | 65 | 84 | 7 | Yes | 2024 | 2 | Popular, Trending, Variable |
| 24 | Newsreader | Production Type | 73 | 63 | 90 | 14 | Yes | 2020 | 2 | Popular, Trending, Variable |
| 25 | Kripa | Kedar Gadge | 71 | 94 | 35 | 9 | Yes | 2026 | 1 | Trending, New, Variable |
| 26 | Inclusive Sans | Olivia King | 70 | 64 | 79 | 10 | Yes | 2023 | 2 | Popular, Trending, Variable |
| 27 | Bespoke Serif | Indian Type Foundry | 70 | 60 | 82 | 12 | Yes | 2021 | 2 | Popular, Trending, Variable |
| 28 | Atkinson Hyperlegible Next | Braille Institute | 70 | 58 | 88 | 14 | Yes | 2019 | 3 | Popular, Trending, Variable |
| 29 | Arimo | Steve Matteson | 70 | 56 | 89 | 10 | Yes | 2026 | 1 | Popular, Trending, New, Variable |
| 30 | Young Serif | Bastien Sozeau | 69 | 69 | 83 | 1 | No | 2013 | 4 | Popular, Trending |
| 31 | Intel One Mono | Frere-Jones Type | 69 | 66 | 71 | 10 | Yes | 2025 | 2 | Trending, Variable |
| 32 | Bodoni Moda | Owen Earl | 69 | 61 | 84 | 12 | Yes | 2020 | 2 | Popular, Trending, Variable |
| 33 | Space Mono | Colophon Foundry | 69 | 57 | 92 | 4 | No | 2016 | 3 | Popular, Trending |
| 34 | Public Sans | Indian Type Foundry | 69 | 54 | 93 | 20 | Yes | 2016 | 3 | Popular, Variable |
| 35 | Instrument Serif | Rodrigo Fuenzalida | 68 | 67 | 81 | 2 | No | 2023 | 2 | Popular, Trending |
| 36 | Hubot Sans FREE font | Tobias Bjerrome Ahlin | 68 | 57 | 75 | 65 | Yes | 2022 | 3 | Popular, Trending, Variable |
| 37 | Clarity City | VMware | 67 | 84 | 37 | 18 | Yes | 2026 | 1 | Trending, New, Variable |
| 38 | Finlandica Text | Helsinki Type Studio | 67 | 74 | 49 | 18 | Yes | 2026 | 1 | Trending, New, Variable |
| 39 | Helvetica | Linotype | 67 | 51 | 88 | 65 | No | 1957 | 2 | Popular |
| 40 | Clash Display | Indian Type Foundry | 66 | 62 | 77 | 7 | Yes | 2021 | 2 | Popular, Trending, Variable |
| 41 | Cabinet Grotesk | Indian Type Foundry | 66 | 61 | 78 | 9 | Yes | 2021 | 2 | Popular, Trending, Variable |
| 42 | Computer Modern | Converted by Andrey V. Panov from TeX fonts | 66 | 60 | 73 | 29 | No | 1985 | 2 | Trending |
| 43 | General Sans | Indian Type Foundry | 66 | 59 | 79 | 14 | Yes | 2021 | 2 | Popular, Trending, Variable |
| 44 | Schibsted Grotesk (Open Sourced) | Bakken & Bæck | 66 | 58 | 72 | 14 | Yes | 2023 | 2 | Trending, Variable |
| 45 | Gill Sans | Monotype | 66 | 51 | 87 | 30 | No | 1928 | 2 | Popular |
| 46 | BDO Grotesk | BDO Grotesk | 64 | 88 | 44 | 1 | No | 2026 | 2 | Trending, New |
| 47 | Dela Gothic One | artakana | 64 | 65 | 74 | 1 | No | 2020 | 2 | Trending |
| 48 | Tinos | Steve Matteson | 64 | 61 | 73 | 4 | No | 2026 | 1 | Trending, New |

### Page 1 `releaseYear >= 2025` Watchlist

Fonts on Page 1 with `releaseYear >= 2025` (verify whether Google Fonts `dateAdded` reflects original release vs. catalog re-add/variable upgrade):

- **Big Shoulders Display** (Patric King): year=`2026`, featured=`85`, trending=`97`, score=`73`, styles=`9`, variable=`true`
- **Google Sans Flex** (Google Fonts): year=`2025`, featured=`80`, trending=`75`, score=`89`, styles=`11`, variable=`true`
- **Libre Caslon Condensed** (Pablo Impallari): year=`2026`, featured=`76`, trending=`90`, score=`53`, styles=`8`, variable=`true`
- **Kripa** (Kedar Gadge): year=`2026`, featured=`71`, trending=`94`, score=`35`, styles=`9`, variable=`true`
- **Arimo** (Steve Matteson): year=`2026`, featured=`70`, trending=`56`, score=`89`, styles=`10`, variable=`true`
- **Intel One Mono** (Frere-Jones Type): year=`2025`, featured=`69`, trending=`66`, score=`71`, styles=`10`, variable=`true`
- **Clarity City** (VMware): year=`2026`, featured=`67`, trending=`84`, score=`37`, styles=`18`, variable=`true`
- **Finlandica Text** (Helsinki Type Studio): year=`2026`, featured=`67`, trending=`74`, score=`49`, styles=`18`, variable=`true`
- **BDO Grotesk** (BDO Grotesk): year=`2026`, featured=`64`, trending=`88`, score=`44`, styles=`1`, variable=`false`
- **Tinos** (Steve Matteson): year=`2026`, featured=`64`, trending=`61`, score=`73`, styles=`4`, variable=`false`

## Top 30 Trending Global (Non-Arabic)

| Rank | Family | Foundry | Trending | Featured | Score | Styles | Variable | Year | Signals |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 1 | Big Shoulders Display | Patric King | 97 | 85 | 73 | 9 | Yes | 2026 | 2 |
| 2 | Kripa | Kedar Gadge | 94 | 71 | 35 | 9 | Yes | 2026 | 1 |
| 3 | Libre Caslon Condensed | Pablo Impallari | 90 | 76 | 53 | 8 | Yes | 2026 | 1 |
| 4 | BDO Grotesk | BDO Grotesk | 88 | 64 | 44 | 1 | No | 2026 | 2 |
| 5 | Clarity City | VMware | 84 | 67 | 37 | 18 | Yes | 2026 | 1 |
| 6 | Caacupe One | Magdalena Alonso Rebollo | 83 | 51 | 11 | 1 | No | 2026 | 1 |
| 7 | Gveret Levin | AlefAlefAlef | 77 | 58 | 39 | 1 | No | 2026 | 1 |
| 8 | Datatype | Frank Tisellano | 76 | 58 | 28 | 9 | Yes | 2026 | 1 |
| 9 | Google Sans Flex | Google Fonts | 75 | 80 | 89 | 11 | Yes | 2025 | 2 |
| 10 | Geomini | FontBob | 75 | 59 | 31 | 8 | Yes | 2026 | 1 |
| 11 | Finlandica Text | Helsinki Type Studio | 74 | 67 | 49 | 18 | Yes | 2026 | 1 |
| 12 | Valley Sans | Niklas Ekholm | 74 | 62 | 34 | 18 | Yes | 2026 | 1 |
| 13 | Scoutie Sans | Tyler Finck | 74 | 60 | 29 | 14 | Yes | 2026 | 1 |
| 14 | Bpmf Iansui | But Ko | 73 | 46 | 14 | 1 | No | 2026 | 1 |
| 15 | Strichpunkt Sans | René Bieder | 70 | 62 | 47 | 6 | Yes | 2026 | 1 |
| 16 | Alien Block | Kensuke Uchida | 70 | 45 | 15 | 1 | No | 2026 | 1 |
| 17 | Young Serif | Bastien Sozeau | 69 | 69 | 83 | 1 | No | 2013 | 4 |
| 18 | OpenMono | Renzhi Li | 69 | 58 | 38 | 12 | No | 2026 | 2 |
| 19 | Bricolage Grotesque | Mathieu Triay | 68 | 79 | 94 | 21 | Yes | 2023 | 2 |
| 20 | Geist | Andrés Briganti | 68 | 78 | 95 | 18 | Yes | 2023 | 3 |
| 21 | Mona Sans | Tobias Bjerrome Ahlin | 67 | 79 | 95 | 16 | Yes | 2022 | 3 |
| 22 | Onest | Dmitri Voloshin | 67 | 77 | 91 | 10 | Yes | 2023 | 2 |
| 23 | Instrument Sans | — | 67 | 77 | 89 | 24 | Yes | 2023 | 2 |
| 24 | Schibsted Grotesk | Bakken & Bæck | 67 | 76 | 88 | 12 | Yes | 2023 | 2 |
| 25 | Gabarito | Naipe Foundry | 67 | 74 | 85 | 7 | Yes | 2023 | 2 |
| 26 | Unbounded | NaN | 67 | 74 | 85 | 8 | Yes | 2022 | 2 |
| 27 | Instrument Serif | Rodrigo Fuenzalida | 67 | 68 | 81 | 2 | No | 2023 | 2 |
| 28 | Departure Mono | — | 67 | 63 | 73 | 1 | No | 2024 | 3 |
| 29 | Intel One Mono | Frere-Jones Type | 66 | 69 | 71 | 10 | Yes | 2025 | 2 |
| 30 | JetBrains Mono | Indian Type Foundry | 65 | 76 | 95 | 18 | Yes | 2019 | 4 |

## Top 30 Popular Overall (Non-Arabic)

| Rank | Family | Foundry | Score | Featured | Trending | Styles | Variable | Year | Signals |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 1 | Inter | Rasmus Andersson | 99 | 77 | 61 | 18 | Yes | 2016 | 3 |
| 2 | Poppins | Indian Type Foundry | 98 | 62 | 33 | 24 | Yes | 2015 | 2 |
| 3 | Montserrat | Indian Type Foundry | 98 | 61 | 31 | 20 | Yes | 2010 | 3 |
| 4 | Roboto | Christian Robertson | 98 | 61 | 32 | 18 | Yes | 2011 | 3 |
| 5 | Work Sans | Indian Type Foundry | 97 | 60 | 31 | 20 | Yes | 2014 | 3 |
| 6 | Open Sans | Steve Matteson | 97 | 60 | 31 | 12 | Yes | 2010 | 3 |
| 7 | Fraunces | Undercase Type | 96 | 78 | 64 | 18 | Yes | 2020 | 3 |
| 8 | Mona Sans | Tobias Bjerrome Ahlin | 95 | 79 | 67 | 16 | Yes | 2022 | 3 |
| 9 | Geist | Andrés Briganti | 95 | 78 | 68 | 18 | Yes | 2023 | 3 |
| 10 | JetBrains Mono | Indian Type Foundry | 95 | 76 | 65 | 18 | Yes | 2019 | 4 |
| 11 | Space Grotesk | Indian Type Foundry | 95 | 76 | 65 | 6 | Yes | 2017 | 4 |
| 12 | Bricolage Grotesque | Mathieu Triay | 94 | 79 | 68 | 21 | Yes | 2023 | 2 |
| 13 | Red Hat Display | Indian Type Foundry | 94 | 76 | 62 | 20 | Yes | 2019 | 3 |
| 14 | Plus Jakarta Sans | Indian Type Foundry | 94 | 64 | 41 | 16 | Yes | 2020 | 3 |
| 15 | Archivo | Indian Type Foundry | 94 | 62 | 35 | 20 | Yes | 2012 | 3 |
| 16 | DM Sans | Colophon Foundry | 94 | 62 | 35 | 20 | Yes | 2019 | 2 |
| 17 | Public Sans | Indian Type Foundry | 93 | 69 | 54 | 20 | Yes | 2016 | 3 |
| 18 | Lato | Łukasz Dziedzic | 93 | 60 | 37 | 18 | No | 2010 | 3 |
| 19 | Noto Sans | Google Fonts | 93 | 60 | 31 | 72 | Yes | 2013 | 2 |
| 20 | EB Garamond | — | 93 | 58 | 31 | 10 | Yes | 2010 | 3 |
| 21 | Playfair Display | Claus Eggers Sørensen | 93 | 58 | 30 | 12 | Yes | 2011 | 2 |
| 22 | Epilogue | Indian Type Foundry | 92 | 76 | 63 | 20 | Yes | 2020 | 3 |
| 23 | Satoshi | Indian Type Foundry | 92 | 74 | 60 | 15 | Yes | 2021 | 2 |
| 24 | Space Mono | Colophon Foundry | 92 | 69 | 57 | 4 | No | 2016 | 3 |
| 25 | Outfit | Indian Type Foundry | 92 | 61 | 39 | 10 | Yes | 2021 | 2 |
| 26 | Nunito | Indian Type Foundry | 92 | 59 | 32 | 20 | Yes | 2012 | 2 |
| 27 | Raleway | Matt McInerney | 92 | 49 | 14 | 22 | Yes | 2012 | 2 |
| 28 | Onest | Dmitri Voloshin | 91 | 77 | 67 | 10 | Yes | 2023 | 2 |
| 29 | Syne | Bonjour Monde | 91 | 74 | 64 | 5 | Yes | 2020 | 3 |
| 30 | Manrope | Indian Type Foundry | 91 | 57 | 32 | 8 | Yes | 2019 | 2 |

## Top 30 Top Arabic (`arabicScore`)

| Rank | Family | Foundry | Arabic Score | Ar Trend | Ar Feat | Global Score | Styles | Variable | Year | Signals |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 1 | Cairo | Mohamed Gaber | 97 | 65 | 78 | 96 | 9 | Yes | 2016 | 3 |
| 2 | Rubik | Hubert and Fischer | 97 | 39 | 65 | 92 | 14 | Yes | 2015 | 3 |
| 3 | Alexandria | Mohamed Gaber | 95 | 70 | 81 | 94 | 9 | Yes | 2022 | 4 |
| 4 | Vazirmatn | Saber Rastikerdar | 93 | 66 | 78 | 93 | 10 | Yes | 2015 | 4 |
| 5 | Google Sans | Google Fonts | 92 | 71 | 79 | 92 | 8 | Yes | 2025 | 4 |
| 6 | El Messiri | Mohamed Gaber | 91 | 64 | 75 | 90 | 5 | Yes | 2016 | 3 |
| 7 | Noto Sans Arabic | Google Fonts | 90 | 26 | 55 | 79 | 9 | Yes | 2020 | 2 |
| 8 | Readex Pro | Thomas Jockin | 89 | 67 | 76 | 88 | 6 | Yes | 2021 | 3 |
| 9 | IBM Plex Sans Arabic | Mike Abbink | 88 | 69 | 75 | 88 | 7 | No | 2021 | 3 |
| 10 | Mada | Khaled Hosny | 88 | 57 | 71 | 73 | 8 | Yes | 2011 | 3 |
| 11 | Reem Kufi | Khaled Hosny | 87 | 65 | 74 | 86 | 4 | Yes | 2016 | 3 |
| 12 | Tajawal | Mohamed Gaber | 87 | 54 | 67 | 72 | 12 | No | 2018 | 2 |
| 13 | Baloo Bhaijaan 2 | Ek Type | 86 | 69 | 76 | 85 | 6 | Yes | 2021 | 3 |
| 14 | Noto Kufi Arabic | Google Fonts | 85 | 43 | 62 | 71 | 9 | Yes | 2020 | 2 |
| 15 | Lalezar | Borna Izadpanah | 84 | 62 | 67 | 83 | 1 | No | 2016 | 3 |
| 16 | Kufam | Original Type | 83 | 67 | 76 | 83 | 18 | Yes | 2020 | 3 |
| 17 | Fustat | Mohamed Gaber | 83 | 62 | 72 | 81 | 7 | Yes | 2024 | 3 |
| 18 | Noto Naskh Arabic | Google Fonts | 83 | 46 | 62 | 74 | 4 | Yes | 2020 | 2 |
| 19 | Changa | Eduardo Tunni | 83 | 35 | 57 | 71 | 8 | Yes | 2016 | 2 |
| 20 | Zain | Boutros | 80 | 66 | 71 | 81 | 12 | No | 2024 | 3 |
| 21 | Almarai | Boutros | 79 | 44 | 58 | 67 | 4 | No | 2019 | 2 |
| 22 | Beiruti | Boutros | 78 | 69 | 74 | 80 | 8 | Yes | 2024 | 3 |
| 23 | Times New Roman | Monotype | 78 | 58 | 67 | 85 | 16 | No | 1931 | 2 |
| 24 | Noto Nastaliq Urdu | Google Fonts | 78 | 46 | 59 | 67 | 4 | Yes | 2020 | 2 |
| 25 | Marhey | Nur Syamsi | 77 | 69 | 73 | 79 | 5 | Yes | 2022 | 3 |
| 26 | Playpen Sans Arabic | TypeTogether | 76 | 76 | 77 | 78 | 8 | Yes | 2025 | 3 |
| 27 | Arial | Robin Nicholas | 74 | 33 | 52 | 81 | 12 | No | 1982 | 2 |
| 28 | Markazi Text | Borna Izadpanah | 73 | 62 | 67 | 62 | 4 | Yes | 2018 | 2 |
| 29 | Lemonada | Mohamed Gaber | 73 | 59 | 66 | 60 | 5 | Yes | 2016 | 2 |
| 30 | Lateef | SIL International | 70 | 63 | 66 | 57 | 7 | No | 2015 | 2 |

## Top 30 Trending Arabic (`arabicTrendingScore`)

| Rank | Family | Foundry | Ar Trend | Ar Feat | Arabic Score | Styles | Variable | Year | Signals |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 1 | Playpen Sans Arabic | TypeTogether | 76 | 77 | 76 | 8 | Yes | 2025 | 3 |
| 2 | Google Sans | Google Fonts | 71 | 79 | 92 | 8 | Yes | 2025 | 4 |
| 3 | Alexandria | Mohamed Gaber | 70 | 81 | 95 | 9 | Yes | 2022 | 4 |
| 4 | Baloo Bhaijaan 2 | Ek Type | 69 | 76 | 86 | 6 | Yes | 2021 | 3 |
| 5 | IBM Plex Sans Arabic | Mike Abbink | 69 | 75 | 88 | 7 | No | 2021 | 3 |
| 6 | Beiruti | Boutros | 69 | 74 | 78 | 8 | Yes | 2024 | 3 |
| 7 | Marhey | Nur Syamsi | 69 | 73 | 77 | 5 | Yes | 2022 | 3 |
| 8 | Readex Pro | Thomas Jockin | 67 | 76 | 89 | 6 | Yes | 2021 | 3 |
| 9 | Kufam | Original Type | 67 | 76 | 83 | 18 | Yes | 2020 | 3 |
| 10 | Vazirmatn | Saber Rastikerdar | 66 | 78 | 93 | 10 | Yes | 2015 | 4 |
| 11 | Zain | Boutros | 66 | 71 | 80 | 12 | No | 2024 | 3 |
| 12 | Harmattan | SIL International | 66 | 63 | 60 | 4 | No | 2020 | 2 |
| 13 | Cairo | Mohamed Gaber | 65 | 78 | 97 | 9 | Yes | 2016 | 3 |
| 14 | Reem Kufi | Khaled Hosny | 65 | 74 | 87 | 4 | Yes | 2016 | 3 |
| 15 | El Messiri | Mohamed Gaber | 64 | 75 | 91 | 5 | Yes | 2016 | 3 |
| 16 | Handjet | Rosetta | 64 | 68 | 68 | 9 | Yes | 2020 | 2 |
| 17 | Estedad | Amin Abedi | 63 | 67 | 66 | 12 | Yes | 2017 | 3 |
| 18 | Lateef | SIL International | 63 | 66 | 70 | 7 | No | 2015 | 2 |
| 19 | Fustat | Mohamed Gaber | 62 | 72 | 83 | 7 | Yes | 2024 | 3 |
| 20 | Lalezar | Borna Izadpanah | 62 | 67 | 84 | 1 | No | 2016 | 3 |
| 21 | Markazi Text | Borna Izadpanah | 62 | 67 | 73 | 4 | Yes | 2018 | 2 |
| 22 | Arad | The Arad Project Authors | 62 | 56 | 47 | 12 | No | 2025 | 3 |
| 23 | Rakkas | Zeynep Akay | 60 | 59 | 62 | 1 | No | 2016 | 2 |
| 24 | Lemonada | Mohamed Gaber | 59 | 66 | 73 | 5 | Yes | 2016 | 2 |
| 25 | Katibeh | KB Studio | 59 | 54 | 52 | 1 | No | 2016 | 2 |
| 26 | Times New Roman | Monotype | 58 | 67 | 78 | 16 | No | 1931 | 2 |
| 27 | Mada | Khaled Hosny | 57 | 71 | 88 | 8 | Yes | 2011 | 3 |
| 28 | Parastoo | Saber Rastikerdar | 55 | 50 | 34 | 4 | Yes | 2025 | 2 |
| 29 | Tajawal | Mohamed Gaber | 54 | 67 | 87 | 12 | No | 2018 | 2 |
| 30 | DejaVu Sans | DejaVu | 54 | 58 | 56 | 21 | No | 2026 | 1 |

## Collision & Disambiguation Audit

Totals across run: **354** knockoffs blocked, **15** Arabic hard-rejects. Below are sampled collisions captured by the disambiguator (30 sampled events).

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

