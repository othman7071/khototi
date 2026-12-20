# Q3 Audit — Counts & Variable (`fvar`) Consistency

- **Generated:** 2026-12-20T14:21:14.932Z
- **Total catalog families:** 70,023
- **Preview `.woff2` files inspected for `fvar`:** 58,941
- **50-font mirror download check:** 50 downloaded & counted, 0 unreachable/skipped

## Summary Counts

| Rule | Count |
| :--- | ---: |
| `stylesCount <= 0` or missing | 0 |
| `stylesCount !== weightManifest.length` | 5,135 |
| `isVariable: true` but preview `.woff2` lacks `fvar` | 840 |
| `isVariable: false` but preview `.woff2` has `fvar` | 0 |
| Sampled download real faces != `stylesCount` (50-font sample) | 10 |

## `stylesCount <= 0` or missing (0)

_None found._

## `stylesCount !== weightManifest.length` (5,135)

1. `Advent Pro` (stylesCount=18, weightManifest=6)
2. `Afacad Flux` (stylesCount=10, weightManifest=1)
3. `Agrave Pro` (stylesCount=7, weightManifest=1)
4. `Akshar` (stylesCount=5, weightManifest=1)
5. `Alan Sans` (stylesCount=7, weightManifest=1)
6. `Albert Sans` (stylesCount=18, weightManifest=2)
7. `Alegreya` (stylesCount=12, weightManifest=10)
8. `Alegreya Sans` (stylesCount=25, weightManifest=14)
9. `Aleo` (stylesCount=18, weightManifest=6)
10. `Alexandria` (stylesCount=9, weightManifest=1)
11. `Allura` (stylesCount=4, weightManifest=1)
12. `Alumni Sans` (stylesCount=18, weightManifest=2)
13. `Alumni Sans SC` (stylesCount=18, weightManifest=2)
14. `Alyamama` (stylesCount=7, weightManifest=1)
15. `Amarna` (stylesCount=14, weightManifest=2)
16. `Anaheim` (stylesCount=5, weightManifest=1)
17. `Ancizar Sans` (stylesCount=20, weightManifest=2)
18. `Ancizar Serif` (stylesCount=14, weightManifest=2)
19. `Andada Pro` (stylesCount=10, weightManifest=2)
20. `Andika` (stylesCount=4, weightManifest=1)
21. `Anek Bangla` (stylesCount=8, weightManifest=1)
22. `Anek Devanagari` (stylesCount=8, weightManifest=1)
23. `Anek Gujarati` (stylesCount=8, weightManifest=1)
24. `Anek Gurmukhi` (stylesCount=8, weightManifest=1)
25. `Anek Kannada` (stylesCount=8, weightManifest=1)
26. `Anek Latin` (stylesCount=8, weightManifest=1)
27. `Anek Malayalam` (stylesCount=8, weightManifest=1)
28. `Anek Odia` (stylesCount=8, weightManifest=1)
29. `Anek Tamil` (stylesCount=8, weightManifest=1)
30. `Anek Telugu` (stylesCount=8, weightManifest=1)
31. `Antonio` (stylesCount=7, weightManifest=3)
32. `Anybody` (stylesCount=18, weightManifest=2)
33. `Archivo` (stylesCount=20, weightManifest=8)
34. `Arima` (stylesCount=7, weightManifest=1)
35. `Arsenal` (stylesCount=8, weightManifest=4)
36. `Asap` (stylesCount=18, weightManifest=8)
37. `Asap Condensed` (stylesCount=16, weightManifest=8)
38. `Assistant` (stylesCount=7, weightManifest=6)
39. `Atkinson Hyperlegible Mono` (stylesCount=14, weightManifest=2)
40. `Atkinson Hyperlegible Next` (stylesCount=14, weightManifest=2)
41. `Azeret Mono` (stylesCount=20, weightManifest=2)
42. `BIZ UDPMincho` (stylesCount=2, weightManifest=1)
43. `Baloo Bhai 2` (stylesCount=5, weightManifest=1)
44. `Baloo Bhaijaan 2` (stylesCount=5, weightManifest=1)
45. `Baloo Bhaina 2` (stylesCount=5, weightManifest=1)
46. `Baloo Chettan 2` (stylesCount=5, weightManifest=1)
47. `Baloo Paaji 2` (stylesCount=5, weightManifest=1)
48. `Baloo Tamma 2` (stylesCount=5, weightManifest=1)
49. `Baloo Tammudu 2` (stylesCount=5, weightManifest=1)
50. `Baskervville` (stylesCount=8, weightManifest=2)
- _…and 5,085 more._

## `isVariable: true` but preview `.woff2` lacks `fvar` (840)

1. `Advent Pro` (`previews/advent-pro-300-light.woff2`)
2. `Agrave Pro` (`previews/agrave-pro-100-regular.woff2`)
3. `Agu Display` (`previews/agu-display-400-regular.woff2`)
4. `Akshar` (`previews/akshar-300-regular.woff2`)
5. `Akt` (`previews/akt-400-regular.woff2`)
6. `Alegreya` (`previews/alegreya-400-regular.woff2`)
7. `Aleo` (`previews/aleo-400-regular.woff2`)
8. `Alexandria` (`previews/alexandria-400-regular.woff2`)
9. `Alkatra` (`previews/alkatra-400-regular.woff2`)
10. `Amarna` (`previews/amarna-400-regular.woff2`)
11. `Anaheim` (`previews/anaheim-400-regular.woff2`)
12. `Andada Pro` (`previews/andada-pro-400-regular.woff2`)
13. `Anek Devanagari` (`previews/anek-devanagari-500-regular.woff2`)
14. `Anek Kannada` (`previews/anek-kannada-500-regular.woff2`)
15. `Antonio` (`previews/antonio-400-regular.woff2`)
16. `Anuphan` (`previews/anuphan-400-regular.woff2`)
17. `Anybody` (`previews/anybody-100-regular.woff2`)
18. `Archivo` (`previews/archivo-400-regular.woff2`)
19. `Archivo Narrow` (`previews/archivo-narrow-400-regular.woff2`)
20. `Arimo` (`previews/arimo-400-regular.woff2`)
21. `Asap` (`previews/asap-400-regular.woff2`)
22. `Asap Sharp` (`previews/asap-sharp-400-regular.woff2`)
23. `Assistant` (`previews/assistant-300-light.woff2`)
24. `Asta Sans` (`previews/asta-sans-400-regular.woff2`)
25. `Atkinson Hyperlegible Mono` (`previews/atkinson-hyperlegible-mono-200-regular.woff2`)
26. `Azeret Mono` (`previews/azeret-mono-100-regular.woff2`)
27. `Ballet` (`previews/ballet-400-regular.woff2`)
28. `Baloo 2` (`previews/baloo-2-400-regular.woff2`)
29. `Baloo Bhai 2` (`previews/baloo-bhai-2-400-regular.woff2`)
30. `Baloo Chettan 2` (`previews/baloo-chettan-2-400-regular.woff2`)
31. `Baloo Da 2` (`previews/baloo-da-2-400-regular.woff2`)
32. `Baloo Tammudu 2` (`previews/baloo-tammudu-2-400-regular.woff2`)
33. `Baloo Thambi 2` (`previews/baloo-thambi-2-400-regular.woff2`)
34. `Baskervville` (`previews/baskervville-400-regular.woff2`)
35. `Baskervville SC` (`previews/baskervville-sc-400-regular.woff2`)
36. `Be Vietnam Pro` (`previews/be-vietnam-pro-400-regular.woff2`)
37. `Beiruti` (`previews/beiruti-400-regular.woff2`)
38. `Besley` (`previews/besley-400-regular.woff2`)
39. `BioRhyme` (`previews/biorhyme-400-regular.woff2`)
40. `Bitcount` (`previews/bitcount-400-regular.woff2`)
41. `Bitcount Grid Double` (`previews/bitcount-grid-double-400-regular.woff2`)
42. `Bitcount Grid Double Ink` (`previews/bitcount-grid-double-ink-400-regular.woff2`)
43. `Bitcount Grid Single` (`previews/bitcount-grid-single-400-regular.woff2`)
44. `Bitcount Grid Single Ink` (`previews/bitcount-grid-single-ink-400-regular.woff2`)
45. `Bitcount Ink` (`previews/bitcount-ink-400-regular.woff2`)
46. `Bitcount Prop Double` (`previews/bitcount-prop-double-400-regular.woff2`)
47. `Bitcount Prop Double Ink` (`previews/bitcount-prop-double-ink-400-regular.woff2`)
48. `Bitcount Prop Single` (`previews/bitcount-prop-single-400-regular.woff2`)
49. `Bitcount Prop Single Ink` (`previews/bitcount-prop-single-ink-400-regular.woff2`)
50. `Bitcount Single` (`previews/bitcount-single-400-regular.woff2`)
- _…and 790 more._

## `isVariable: false` but preview `.woff2` has `fvar` (0)

_None found._

## Sampled download real faces != `stylesCount` (50-font sample) (10)

1. `Advent Pro`: catalog=18, downloaded=7 (`https://fontshub.pro/f-files/5ca8aac9949620047003fc77/font.zip`)
2. `Afacad Flux`: catalog=10, downloaded=1 (`https://fontshub.pro/f-files/6736e5258c6bcd5941c89f53/font.zip`)
3. `Agrave Pro`: catalog=7, downloaded=1 (`https://fontshub.pro/f-files/6afd74639fd946a3f5748edc/font.zip`)
4. `Akshar`: catalog=5, downloaded=1 (`https://fontshub.pro/f-files/62a901996606e335d631d0cb/font.zip`)
5. `Alan Sans`: catalog=7, downloaded=1 (`https://fontshub.pro/f-files/69073cabe82569141faf2ec3/font.zip`)
6. `Albert Sans`: catalog=18, downloaded=2 (`https://fontshub.pro/f-files/62c81e63600e559dd839c032/font.zip`)
7. `Alexandria`: catalog=9, downloaded=1 (`https://fontshub.pro/f-files/637bf9712f0da03f3c92ec14/font.zip`)
8. `Aleo`: catalog=18, downloaded=6 (`https://fontshub.pro/f-files/5d33431a0e4b73046028c9d4/font.zip`)
9. `Allura`: catalog=4, downloaded=1 (`https://fontshub.pro/f-files/5ca3103e949620047003fc48/font.zip`)
10. `Alegreya`: catalog=12, downloaded=10 (`https://fontshub.pro/f-files/5d5d893a24676b0465a4982e/font.zip`)
