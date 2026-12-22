# Phase M4 Audit Report (Temporary Layer 1 + Pilot VLM Rollout)

> **Date:** 2026-12-22  
> **Snapshot ID:** `2026-12-22T16-04-22-838Z`  
> **Metadata Source:** `font_metrics_v2.json` (61,410 resolved / 60,799 ok) + `vlm_labels_v2_pilot.jsonl` (40 pilot fonts) + normalized legacy categories/arabicStyles.  
> **Note:** Full Phase M2 (`5,619` VLM fonts) and Phase M3 (PyTorch 70k classifier) are postponed until tonight; `snapshotWriter.js` will automatically prefer `vault_snapshots/font_metadata_v2.json` once generated.

---

## 1. Snapshot Integrity (`verify_snapshots.js`)
- `checksumsOk`: **`true`**
- `canonicalFonts`: **`70,023`** | `arabicFonts`: **`1,620`**
- `duplicateIds`: **`0`**
- `garbageFoundriesInCatalog`: **`0`** | `garbageFoundriesInDb`: **`0`**
- `catalog_master.json.gz`: `8,783,901` bytes (`8.38 MiB`, down from `9.11 MiB` before deduplication & stripping bogus Latin `arabicStyles`)
  - SHA-256: `28002bf16105e517c40a15df7d726eff988cf93dccfe4d50e5399845cadc02f5`
- `foundry_db.json.gz`: `424,747` bytes | `popularity_and_packs.json.gz`: `2,535` bytes

---

## 2. Defect Fixes Verified
| Check | Before (Baseline) | After (Temp M4) | Status |
| --- | --- | --- | --- |
| Non-Arabic fonts carrying `arabicStyles` | `8,840` | **`0`** | ✅ Fixed |
| Non-Arabic fonts carrying Arabic tech flags | `—` | **`0`** | ✅ Clean |
| Duplicate category casings / `"Variable"` in categories | `sans`/`Sans Serif`, `Variable: 696` | **`0` / `0`** | ✅ Fixed |
| `Alan Sans` `weightMin` / `weightMax` / `stylesCount` | `300 / 300 / 7` | **`300 / 900 / 8`** (`isVariable: true`, `arabicStyles: ["modern-sans"]`, `hasWorkingTashkeel: true`) | ✅ Fixed |
| `xHeight` filter buckets (`1 / 2 / 3`) | UI returned `0 / 0 / 58,091` | **`18,319 / 24,101 / 18,276`** (`0=9,327`, ~30/40/30 calibrated) | ✅ Fixed |
| `contrast` coverage (overall) | `4,862 / 70,023` (`6.9%`) | **`60,520 / 70,023` (`86.4%`)** | ✅ Fixed |
| `contrast` coverage (Arabic) | `115 / 1,619` (`7.1%`) | **`1,579 / 1,620` (`97.5%`)** | ✅ Fixed |
| `visualWeight` coverage | `0` | **`60,485`** | ✅ Added |
| `isBrokenOrSymbol` flagged | `0` | **`120`** | ✅ Added |

---

## 3. Complete Filter Option Counts (`70,023` total / `1,620` Arabic)

### Properties & Technical Flags
| Filter | Count |
| --- | ---: |
| `xHeight = 1` (Low) | `18,319` |
| `xHeight = 2` (Mid) | `24,101` |
| `xHeight = 3` (High) | `18,276` |
| `xHeight = 0` (Unknown) | `9,327` |
| `contrast = 1` (Low / Monoline) | `21,523` |
| `contrast = 2` (Medium) | `20,679` |
| `contrast = 3` (High) | `18,318` |
| `contrast = 0` (Unknown) | `9,503` |
| `widthMin = 1` (Condensed) | `13,485` |
| `widthMin = 2` (Normal) | `36,643` |
| `widthMin = 3` (Extended) | `10,672` |
| `widthMin = 0` (Unknown) | `9,223` |
| `isVariable` | `1,483` |
| `hasItalic` | `11,090` |
| `isColor` | `1,443` |
| `capsOnly` | `170` |
| `isBrokenOrSymbol` | `120` |
| `features` non-empty | `54,003` |
| `tags` non-empty | `45,109` |

### Canonical Categories (Deduplicated Title Case)
| Category | Total | Arabic |
| --- | ---: | ---: |
| `Sans Serif` | `26,996` | `454` |
| `Script` | `10,644` | `126` |
| `Display` | `6,721` | `401` |
| `Serif` | `5,542` | `228` |
| `Monospace` | `1,394` | `34` |
| `Slab Serif` | `591` | `32` |
| `Handwritten` | `383` | `4` |
| `Blackletter` | `154` | `2` |
| `Symbol & Icon` | `0` *(populated after M2/M3)* | `0` |

### Canonical Arabic Styles (Arabic-only, `0` Latin leakage)
| Slug | Count |
| --- | ---: |
| `display-arabic` | `77` |
| `modern-sans` | `26` |
| `naskh` | `17` |
| `freehand` | `13` |
| `kufi` | `3` |
| `ruqah` | `2` |
| `nastaliq` | `1` |
| `thuluth` | `0` *(populated after M2)* |
| `diwani` | `0` *(populated after M2)* |
| `maghribi` | `0` *(populated after M2)* |

### Deterministic Arabic Technical Flags (`1,620` Arabic fonts, `0` Latin leakage)
| Flag | Count | % of Arabic |
| --- | ---: | ---: |
| `hasKashida` | `1,447` | `89.3%` |
| `hasTashkeel` | `1,420` | `87.7%` |
| `hasArabicNumerals` | `1,399` | `86.4%` |
| `hasWorkingTashkeel` (GPOS `mark`/`mkmk`) | `1,014` | `62.6%` |
| `supportsPersian` | `862` | `53.2%` |
| `isBilingualBalanced` | `717` | `44.3%` |
| `supportsUrdu` | `588` | `36.3%` |
| `supportsKurdish` | `261` | `16.1%` |

---

## 4. `subStyle` (Pilot VLM Only)
- `Humanist`: `28`, `Geometric`: `3`, `Calligraphic`: `1` (expected to expand across all ~70k fonts after M2+M3).
