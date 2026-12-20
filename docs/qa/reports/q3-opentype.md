# Q3 Audit — OpenType Feature Samples (`OT_LABELS`)

- **Generated:** 2026-12-20T14:20:00.998Z
- **Source:** `font-vault/src/renderer/app-adobe.js`
- **Total entries checked:** 20
- **Issues found:** 0

| Tag | Name | Before | After | AR Before → After | Text Diff | CSS Diff | Status |
| :--- | :--- | :--- | :--- | :--- | :---: | :---: | :---: |
| `calt` | Contextual Alternates | `1x2 ->` | `1×2 →` | `بسم` → `بـسـم` | Yes | Yes | OK |
| `dnom` | Denominators | `1/4` | `₁/₄` | — | Yes | Yes | OK |
| `frac` | Standard Fractions | `1/2` | `½` | — | Yes | Yes | OK |
| `numr` | Numerators | `3/4` | `³⁄4` | — | Yes | Yes | OK |
| `sinf` | Scientific Inferiors | `CO2` | `CO₂` | — | Yes | Yes | OK |
| `ss01` | Stylistic Set 1 | `Ag 14` | `Ag 14` | `س` → `سـ` | No | Yes | OK |
| `ss02` | Stylistic Set 2 | `a g 4` | `a g 4` | `٤` → `۴` | No | Yes | OK |
| `subs` | Subscript | `H2O` | `H₂O` | — | Yes | Yes | OK |
| `sups` | Superscript | `x2` | `x²` | — | Yes | Yes | OK |
| `liga` | Standard Ligatures | `fi fl` | `ﬁ ﬂ` | `ل ا` → `لا` | Yes | Yes | OK |
| `dlig` | Discretionary Ligatures | `c t  s t` | `ct ﬆ` | — | Yes | Yes | OK |
| `smcp` | Small Caps | `Abcd` | `ᴀʙᴄᴅ` | — | Yes | Yes | OK |
| `c2sc` | Caps to Small Caps | `ABCD` | `ᴀʙᴄᴅ` | — | Yes | Yes | OK |
| `onum` | Oldstyle Figures | `01234` | `01234` | — | No | Yes | OK |
| `lnum` | Lining Figures | `01234` | `01234` | — | No | Yes | OK |
| `tnum` | Tabular Figures | `1111` | `1111` | — | No | Yes | OK |
| `rlig` | Required Ligatures | `ل ا` | `ﻻ` | — | Yes | Yes | OK |
| `init` | Initial Forms | `س` | `سـ` | — | Yes | Yes | OK |
| `medi` | Medial Forms | `س` | `ـسـ` | — | Yes | Yes | OK |
| `fina` | Final Forms | `س` | `ـس` | — | Yes | Yes | OK |
