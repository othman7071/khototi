# Adobe Fonts Public UI Parity Rescan (`fonts.adobe.com`)

## 1. Scan Metadata

- **Scan Date**: 2026-12-23
- **Target Scope**: Public routes on `https://fonts.adobe.com` corresponding to Khototi Fonts' existing desktop routes only. Excluded account/sign-in, web projects, billing/subscriptions, licensing/help/marketing, Adobe App Switcher, and footer mega-sitemaps.
- **Viewports Inspected**: `1440x900` (primary desktop), `1280x800` (standard desktop), `1024x768` / `1015x986` (responsive breakpoint behavior).
- **Pages Visited (all HTTP 200)**:
  1. `https://fonts.adobe.com/fonts` (Browse All — Grid view, List view, active filter state, Show images toggle, Sort & Sample Text dropdowns)
  2. `https://fonts.adobe.com/` (Home / Discover)
  3. `https://fonts.adobe.com/recommendations` (Visual Search / Recommendations)
  4. `https://fonts.adobe.com/collections` (Font Packs Index)
  5. `https://fonts.adobe.com/collections/laced-up` (Font Pack Detail)
  6. `https://fonts.adobe.com/foundries` (Foundries Index)
  7. `https://fonts.adobe.com/foundries/resistenza` (Foundry Detail)
  8. `https://fonts.adobe.com/fonts/montserrat` (Font Family Detail — Latin, 36 fonts)
  9. `https://fonts.adobe.com/fonts/ibm-plex-arabic` (Font Family Detail — Arabic/RTL, 8 fonts)
- **Login / Auth / CAPTCHA Notes**:
  - No CAPTCHAs encountered.
  - All browse, family detail, pack, and foundry pages rendered publicly without login, displaying a dismissible top gradient banner (`"Get started with Adobe Fonts · Add fonts directly to your apps or collect favorites for later"` + `Sign in` pill) on Family Detail pages.
  - `https://fonts.adobe.com/recommendations` rendered the public visual-search dropzone underneath (`"Turn your images into typographic inspiration"` + dashed drag-and-drop box + `"Browse files"` button), immediately overlaid by a `"Sign in or create an account"` modal when unauthenticated.
  - Action buttons (`Save to Favorites`, `Save to Library`, `Add to Web Project`, `Add family`, `Add font`, `Add font pack`) are publicly visible in their inactive/outline/dark-pill states.

---

## 2. Exact Sample Text Presets Table (`/fonts` Combobox)

The Sample Text control on `/fonts` is an editable combobox (`placeholder="Default text"`, `480x32px` at `1280px` viewport; dropdown listbox `500x290.4px`). Clicking the dropdown reveals `42` `<sp-menu-item role="option">` entries. Selecting `"Enter your own text..."` focuses the combobox for live typing; custom typed text persists across route navigation (e.g., to Foundry Detail and Family Detail). Clearing the custom input reverts cards/rows to each font family's native/default script specimen.

| # | `id` / `value` attr | Exact Verbatim String | Notes |
|---:|---|---|---|
| 0 | `Enter your own text...` | `Enter your own text...` | Focuses combobox for custom user input; updates specimen previews live |
| 1 | `en` | `The quick brown fox jumps over the lazy dog` | English / Latin pangram |
| 2 | `ru` | `Съешь ещё этих мягких французских булок, да выпей же чаю.` | Russian / Cyrillic |
| 3 | `ar` | `على غرار الكلمات والجمل، تتميز أشكال الأحرف بنبرة ولون وأسلوب.` | Arabic (RTL; also default specimen for Arabic families) |
| 4 | `Deva` | `शब्दों और वाक्यों की तरह ही अक्षराकृतियों के भी स्वर, ध्वनि और व्यक्तित्व होते हैं ।` | Devanagari |
| 5 | `el` | `Προχωρούσαμε αμίλητοι μέσα από τα στενά δρομάκια του χωριού` | Greek |
| 6 | `gu` | `શબ્દો તથા વાક્યોની જેમ જ, લેટરફૉર્મ્સના ટોન, સ્વર અને લાક્ષણિકતાઓ હોય છે.` | Gujarati |
| 7 | `Guru` | `ਕਿਸੇ ਅੱਖਰ ਦੇ ਆਕਾਰ ਵਿੱਚ ਲਹਿਜਾ, ਲੈਅ ਅਤੇ ਗੁਣ ਹੁੰਦੇ ਹਨ ਜਿਵੇਂ ਕਿ ਸ਼ਬਦਾਂ ਅਤੇ ਵਾਕਾਂ ਵਿੱਚ ਹੁੰਦੇ ਹਨ।` | Gurmukhi |
| 8 | `he` | `עטלף אבק נס דרך מזגן שהתפוצץ כי חם` | Hebrew (RTL) |
| 9 | `HK` | `這句話後來演變成「飲水思源」這個成語，意為喝水的時候想一想流水的源頭，比喻不忘本。` | Traditional Chinese (Hong Kong) |
| 10 | `ja` | `新しい時代のこころを映すタイプフェイスデザイン` | Japanese |
| 11 | `ko` | `동해 물과 백두산이 마르고 닳도록 하느님이 보우하사 우리나라 만세.` | Korean |
| 12 | `ta` | `எழுத்து வடிவங்களுக்கு வார்த்தைகள் மற்றும் வாக்கியங்கள் போலவே தொனி, ஒலி பண்பு, தன்மை உண்டு.` | Tamil |
| 13 | `zh-Hant` | `這句話後來演變成「飲水思源」這個成語，意為喝水的時候想一想流水的源頭，比喻不忘本。` | Traditional Chinese |
| 14 | `zh-Hans` | `这句话后来演变成“饮水思源”这个成语，意为喝水的时候想一想流水的源头，比喻不忘本。` | Simplified Chinese |
| 15 | `bn` | `লেটারফর্মগুলিতে টোন, টিম্বার, অক্ষর থাকে ঠিক শব্দ এবং বাক্যগুলির মতো৷` | Bengali |
| 16 | `kn` | `ಶಬ್ದ ಮತ್ತು ವಾಕ್ಯಗಳಂತೆಯೇ ಲೆಟರ್ಫಾರ್ಮ್ಗಳು ಕೂಡ ತಮ್ಮದೇ ಆದ ಟೋನ್, ಲಹರಿ ಮತ್ತು ವಿಶೇಷ ಗುಣಗಳನ್ನು ಹೊಂದಿರುತ್ತವೆ.` | Kannada |
| 17 | `chr` | `ᏌᏇᏃ ᏳᏩᎩᏘ ᎯᎠ ᎠᏂᏧᏣ ᎠᎾᎢᏎ ᎭᏫᏂ ᏚᎨᏓᎵᏴ ᎤᏲᏍᏛ ᎠᎴ ᏅᏲᎯ ᎨᏒ, ᎤᎾᏃ ᎠᎾᎢᎡ ᏧᏔᎾ ᏘᎪᏍᏓᏯ ᏅᏯ ᏕᎦᎳᎨᏴ ᏅᏲᏩᏛᎮ ᎢᎾᏓ ᎤᏔᎾ ᎦᏂᎬ ᏅᏲ ᎦᏚᎢ.` | Cherokee |
| 18 | `th` | `ลักษณะของตัวพิมพ์แต่ละตัวสามารถแสดงออกได้ถึงระดับเสียง` | Thai |
| 19 | `hy` | `Բել դղյակի ձախ ժամն օֆ ազգությանը ցպահանջ չճշտած վնաս էր և փառք` | Armenian |
| 20 | `te` | `లెటర్ఫారమ్లు పదాలు మరియు వాక్యాలు వలె టోన్, స్వరం, అక్షరాలను కలిగి ఉంటాయి.` | Telugu |
| 21 | `ml` | `അജവും ആനയും ഐരാവതവും ഗരുഡനും കഠോര സ്വരം പൊഴിക്കെ ഹാരവും ഒഢ്യാണവും ഫാലത്തില് മഞ്ഞളും` | Malayalam |
| 22 | `vai` | `ꕪꔤ ꗏꗒ ꕎ ꗪ ꕇ ꕚꕌꕯ ꕚꕌꘂ ꗏ ꕉꖷ ꕉ ꗃꕎꘋꕡ ꕢꕨ ꕒ ꗏ. ꕉꕌ ꕚꕌ ꕉꖸ ꗪ ꕞꕌ ꗃꕯ ꖸ. ꕉꕡ ꕇꔧ ꕘꕌ ꕉ ꗏ ꕴ ꘋ ꖺ ꕉ ꖴꘋꗣ ꕞ ꘋꗫ ꕉ ꕢꘋ. ꕉꖷ ꕉꕡꕌ ꗛ. ꕉꖷ ꕉꕌ ꔬ ꕉ ꕚꕌ ꕪ ꕪ ꕉꖷ ꔞꕩ ꕸꖃ ꗏ. ꕉꖷ ꕉꕌ ꕇꔧꘊ ꖴꘋꗣ ꔬ ꕉꕌ ꔻꔤ ꕸꖃꔀ ꕧ. ꕉꖷ ꕉꕌ ꗞ ꖸ ꗱꗡ ꔇꔀꕯ ꕉ ꗏ ꕉꕌ ꕇꔧꘊ ꕎ ꕔꔳꕩ ꕸꖃꔀ ꗏ. "ꕴ ꕯ ꕴꔤ ꕒꕢ ꘋꕡ ꖷ ꕩꕌ ꗃ ꖸ." ꕉꗒ, "ꖏ ꗪꗡ ꖷ." ꕉꖷ ꕉꕡ ꕸꖃ ꖝꘋ` | Vai |
| 23 | `so-Osma` | `𐒚𐒁𐒖𐒄 𐒚𐒐 𐒚 𐒎𐒚𐒍𐒚𐒐 𐒑𐒚𐒒𐒆𐒚𐒐 𐒎𐒚𐒑𐒁𐒗 𐒚𐒁𐒖𐒄 𐒚𐒌𐒖𐒄 𐒚𐒁𐒖𐒄𐒖 𐒚 𐒌𐒜. 𐒎𐒚𐒍𐒚𐒐𐒏𐒖 𐒍𐒚𐒇 𐒎𐒚𐒆𐒆𐒖𐒔𐒖 𐒏𐒜𐒒. 𐒆𐒚𐒁𐒁𐒖 𐒋𐒚𐒐𐒚𐒈. 𐒙𐒇𐒌𐒘 𐒕𐒖𐒇. 𐒙𐒆𐒖𐒕 𐒕𐒙𐒆𐒖𐒒. 𐒔𐒖𐒐𐒊𐒛 𐒌𐒙𐒇𐒙𐒕𐒙. 𐒙𐒒𐒏𐒙𐒆 𐒘𐒕𐒙 𐒚𐒐𐒙𐒐. 𐒊𐒗𐒇` | Osmanya (Somali) |
| 24 | `am` | `በአንድ ወቅት ላም ያላት ሰጎንና በሬ ያለው አንበሣ ነበሩ፡፡ አንበሳውም ሰጎኗን እንዲህ አላት፡፡ "አንቺም ላምሽን እኔም በሬዬን ለምን አብረን ወደ ግጦሽ አንወስዳቸውም? እንዲህ ካደረግን ሁለታችንም እረኝነት ከምንውል አንድ ቀን አንድ ቀን ደግሞ እኔ እየተፈራረቅን እንጠብቃቸዋለን፡፡" አላት፡፡ በዚህ ሁኔታ በኑሮዋቸው ተደስተው ለሁለት ወራት ከኖሩ በኋላ ላሚቷ ታረግዛለች፡፡` | Amharic / Ethiopic |
| 25 | `shi` | `ⵃⵉⵏⴰ ⴳ ⵉⵣⵎⴰⵣ ⵉⵖⵎⴰⵏ ⵙ ⵓⵎⴹⴰⵢ ⵉⵕⵥⴰⴳⵏ ⵏ ⵓⵍⵉⵍⵉ, ⴹⴼⴰⵕⵏⵜ ⴰⴱⵔⵉⴷ ⵉⵎⵎⵔⴰⵏ ⵏⵏⴰ ⵢⵉⵡⵉⵏ ⵜⴰⵚⴰⴹⵜ ⵖⵔ ⵓⵣⵏⵣⵓ ⵙⴳ ⵓⵣⴰⴳⵍⵓ ⵏ ⵉⵥⵉⵍⵉⵟⵏ ⴷⴰ ⵉⵜⵜⴱⴰⵙⴰⵍⵏ, ⴰⵔ ⵙⵙⵉⵡⵉⴷⵏ, ⴰⵔ ⵙⴷⵉⴷⴷⵉⵢⵏ, ⴰⵔ ⵜⵜⵓⴷⴰⵏ ⵉⵡⴷⴰⵏ ⵉⴼⴼⵓⴷⵏ ⵜⵉⵍⴻⵍⵍⵉ… ⵓⵎⵉ ⵜⵎⵎⵓⵎⵎⵉ ⵜⴰⵏⵉⵜ ⵜⵉⵍⴰⵡⵜ ⵜⴰⴷⴰⵎⵙⴰⵏⵜ ⵜⴰⵎⴰⵢⵏⵓⵜ ⴷ ⵓⵣⴷⴰⵢ ⵏⵏⴰ ⴳⵔⴰⵏ ⴷ ⵜⵎⵉⵣⴰⵔ ⵍⵍⵉ ⴷ` | Tachelhit / Tifinagh |
| 26 | `nqo` | `ߤߘߊߡߊߘߋ߲ ߘߋ߲ߓߦߊ ߛߌ߲߬ߝߏ߲ ߓߍ߯ ߟߊ߫ ߘߊ߲߬ߠߊ߬ߕߊ߬ߡߌ߲߬ߠߊ߫ ߓߐߣߍ߲ߢߐ߲߰ߡߊ ߟߊߟߐ߲ߠߌ߲ ߠߋ߬ ߸ ߏ߬ ߟߋ ߞߊ߲ߠߊߓߌߟߊ ߣߌ߫ ߕߋߟߋ߲ߓߊ߯ߦߊ ߣߌ߫ ߖߐ ߖߎ߬ߓߌߟߊ ߘߌ߫ ߘߎߢߊ߫ ߞߣߐ߫،` | N'Ko (RTL) |
| 27 | `ff-Adlm` | `𞤑𞤵𞥅𞤤𞤢𞤤 𞤺𞤢𞤣𞤢𞤲𞤢𞤤 𞤋𞤲𞥆𞤢𞤥𞤢 𞤢𞥄𞤣𞤫𞥅𞤶𞤭 𞤬𞤮𞤬 𞤨𞤮𞤼𞤭⹁ 𞤲𞥋𞤣𞤭𞤥𞤯𞤭𞤣𞤭 𞤫 𞤶𞤭𞤦𞤭𞤲𞤢𞤲𞥆𞤣𞤫 𞤼𞤮 𞤦𞤢𞤲𞥆𞤺𞤫 𞤸𞤢𞤳𞥆𞤫𞥅𞤶𞤭. 𞤉𞤩𞤫 𞤲'𞤺𞤮𞥅𞤣𞤭 𞤥𞤭𞥅𞤶𞤮 𞤫 𞤸𞤢𞤳𞥆𞤭𞤤𞤢𞤲𞤼𞤢𞥄𞤺𞤢𞤤 𞤫𞤼𞤫 𞤫𞤩𞤫 𞤨𞤮𞤼𞤭 𞤸𞤵𞥅𞤬𞤮 𞤲𞥋𞤣𞤭𞤪𞤣𞤫 𞤫 𞤲𞥋𞤣𞤫𞤪 𞤩 𞤭𞤴𞤲𞤺𞤵𞤴𞤵𞤥𞥆𞤢𞥄𞤺𞤵.` | Fulah / Adlam (RTL) |
| 28 | `ka` | `მიჯნურს ძღვნად ხვანჭკარა და ტყლაპი უბოძა.` | Georgian |
| 29 | `km` | `ដោយយល់ឃើញថា ការទទួលស្គាល់សេចក្ដីថ្លៃថ្នូរជាប់ពីកំណើត និងសិទ្ធិស្មើភាពគ្នា` | Khmer |
| 30 | `lo` | `ມະນຸດເກີດມາມີສິດເສລີພາບ ແລະ ສະເໝີໜ້າກັນໃນທາງກຽດຕິສັກ` | Lao |
| 31 | `or` | `ସବୁ ମନୁଷ୍ୟ ଜନ୍ମକାଳରୁ ସ୍ୱାଧୀନ. ସେମାନଙ୍କର ମର୍ଯ୍ୟାଦା ଓ ଅଧିକାର ସମାନ.` | Odia |
| 32 | `si` | `ලෝකයේ පවත්නා නිදහස, යුක්තිය සහ සාමය යන්නෙහි පදනම මිනිස් පවුලේ` | Sinhala |
| 33 | `bg` | `Под южно дърво, цъфтящо в синьо, бягаше малко пухкаво зайче.` | Bulgarian |
| 34 | `Phag` | `ꡀꡁꡂꡃꡄꡅꡆꡇꡈꡉꡊꡋꡌꡍꡎꡏꡐꡑꡒꡓꡔꡕꡖꡗꡘꡙꡚꡛꡜꡝꡞꡟꡠꡡꡢꡣꡤꡥꡦꡧꡨꡩꡪꡫꡬꡭꡮꡯ` | Phags-pa |
| 35 | `dv` | `ހުރިހާ އިންސާނުންވެސް ދުނިޔެއަށް އުފަންވަނީ، މިނިވަންކަމުގައި، ހަމަހަމަ ޙައްޤުތަކަކާއެކު، ހަމަހަމަ ދަރަޖައެއްގައި ކަމޭހިތެވިގެންވާ ބައެއްގެ ގޮތުގައެވެ` | Thaana / Divehi (RTL) |
| 36 | `jv` | `꧋ꦱꦧꦼꦤ꧀ꦲꦸꦮꦺꦴꦁꦏꦭꦲꦶꦂꦫꦏꦺꦏꦤ꧀ꦛꦶꦩꦂꦢꦶꦏꦭꦤ꧀ꦢꦂꦧꦺꦩꦂꦠꦧꦠ꧀ꦭꦤ꧀ꦲꦏ꧀ꦲꦏ꧀ꦏꦁꦥꦝ꧉` | Javanese |
| 37 | `khb` | `ᦅᧄᦔᦱᧅᦟᦲᧅᦷᦎ ᦗᦸᧇᦵᦣᧃᦟᦴᧅᦀᦸᧃᧈᦗᦱᧃᧈᦓᦾᧉ ᦐᦽᧈᦒᦲ᧒` | New Tai Lue |
| 38 | `my` | `လူတိုင်းသည် တူညီ လွတ်လပ်သော ဂုဏ်သိက္ခာဖြင့် လည်းကောင်း၊ တူညီလွတ်လပ်သော အခွင့်အရေးများဖြင့် လည်းကောင်း၊ မွေးဖွားလာသူများ` | Myanmar / Burmese |
| 39 | `tdd` | `ᥑᥣᥛᥰ ᥖᥭᥰ ᥘᥫᥴ，ᥖᥤ ᥖᥒᥰ ᥘᥣᥭᥴ ᥞᥧᥳ ᥓᥐᥴ ᥘᥛᥴ ᥑᥣᥛᥰ ᥖᥭᥰ ᥘᥫᥴ、ᥑᥣᥛᥰ ᥖᥭᥰ ᥖᥬᥲ ᥑᥨᥒᥰ，ᥙᥥᥢ ᥟᥣ ᥛᥥᥝᥰ ᥖᥭᥰ ᥖᥬᥲ ᥑᥨᥒᥰᥚᥣᥱ ᥔᥣᥱ ᥑᥣᥛᥰ ᥐᥨᥢᥰ` | Tai Le |
| 40 | `uz` | `Барча одамлар эркин, қадр‐қиммат ва ҳуқуқларда тенг бўлиб туғиладилар` | Uzbek (Cyrillic) |
| 41 | `mr` | `शब्दों और वाक्यों की तरह ही अक्षराकृतियों के भी स्वर, ध्वनि और व्यक्तित्व होते हैं ।` | Marathi (Devanagari) |

---

## 3. Exact Sort Options (Verbatim)

- **Browse All (`/fonts`) — Default (no active filters)**:
  - `Featured` *(default selected)*
  - `Name`
  - `Newest`
- **Browse All (`/fonts`) — With active search or filter (e.g., `Sans serif` selected)**:
  - `Best match` *(replaces `Featured` as default selected)*
  - `Name`
  - `Newest`
- **Foundries Index (`/foundries` — "All foundries" directory)**:
  - `Name` *(default selected)*
  - `Newest`

---

## 4. Measured Geometry & Typography Table

All pixel values measured directly via Playwright `boundingBox()` and DOM attribute inspection at `1280x800` and `1440x900`.

| Area | Element | Adobe Fonts Measured Value / Behavior | Notes |
|---|---|---|---|
| **Global Header** | Banner bar | `height: 56px`, `width: 100%` (`1280px` / `1440px`) | Sticky/top white bar with hairline bottom border (`#EAEAEA`) |
| Global Header | Logo + Home link | `114.3 x 56px`, `x: 16px` | `28x28px` rounded-square dark `"f"` badge + `"Adobe Fonts"` |
| Global Header | Nav items | `Browse all` (`New` blue dot), `Recommendations` (`New` blue dot), `Font packs`, `Foundries`, `About` | `height: 56px`, active tab has `2px` dark bottom underline |
| Global Header | Header search input | `467.5 x 32px` (at `1280px`), pill border-radius | Magnifying glass icon inside left; collapses to `Search` link on `<1024px` |
| Global Header | Visual search trigger | `35.6 x 32px` camera icon button inside right edge of search pill | Tooltip: `"Upload a photo to scan for similar fonts."` |
| **Browse Sidebar** | Sidebar container | `width: 380px` (`380.8px` outer with scrollbar at `1440x900`) | Independent scroll region; footer action bar pinned at bottom |
| Browse Sidebar | Header + collapse button | `"Filters"` (`20px` height); `<<` icon button `24 x 24px` at right | `aria-label="Close filters sidebar"`, `aria-expanded="true"` |
| Browse Sidebar | Section accordions | Chevron `v` left of `<h3>` label: `Languages & writing systems`, `Classification`, `Properties`, `OpenType features`, `Foundries & designers`, `Style & effects`, `Genre & aesthetic`, `Intended use`, `Non-letters` | All collapsible |
| Browse Sidebar | Comboboxes (`Languages`, `Foundries`, `Designers`) | `337.6 x 37.6px` | Searchable dropdowns (`All languages`, `Search foundries`, `Search designers`) |
| Browse Sidebar | Classification tiles | `4 x 2` grid (`2 x 4` at `<=1015px`), tile `78.4 x 77.6px` | Specimen `"M"` / `"m"` above label (`Sans serif`, `Serif`, `Slab serif`, `Script`, `Monospaced`, `Handwriting`, `Blackletter`, `Decorative`); active = solid `#1E1E1E` fill + white text |
| Browse Sidebar | Properties segmented scales | `Weight` (3-seg `G`), `Width` (3-seg `A`), `x-height` (3-seg `Hx`), `Contrast` (3-seg `a`), `Italics or backslant` (2-seg `in`), `Standard or caps-only` (2-seg `Aa / AA`), `Double or single-story` (2-seg `a`), `Lining or oldstyle figures` (2-seg `136`) | Segmented pill buttons (`~36px` tall), visual glyph specimen per option |
| Browse Sidebar | Family size & Tech pills | `1-3`, `4-10`, `11+`; `Variable fonts`, `Color fonts` | Rounded pill/tile toggles |
| Browse Sidebar | OpenType feature tiles | `2`-column grid, `107.2 x 57.6px` per tile | `Contextual alts`, `Ligatures`, `Small caps`, `Stylistic alts`, `Stylistic sets`, `Swashes` |
| Browse Sidebar | Sidebar footer controls | `Expand all` (`93 x 32px`) + `Collapse all` (`99.2 x 32px`) | Rounded pill outline buttons centered at sidebar bottom |
| **Browse Toolbar** | Result count & active chips | `"5527 font families"` (`"1464 font families"` when filtered) + `Clear Filters` pill (`32px` tall) + removable filter chip (`Sans serif x`, `24px` tall) | Shown in top sub-header row above toolbar divider |
| Browse Toolbar | View toggle (`List` / `Grid`) | `32 x 32px` icon buttons (`List` at `x: 369.6`, `Grid` at `x: 409.6`) | Active view = solid dark `#1E1E1E` square with white icon |
| Browse Toolbar | `Show images` toggle | Switch + label + `(i)` info button | Enabled only in Grid view when no filter/custom text is active; disabled in List view or when filtered |
| Browse Toolbar | `Sort` dropdown | `192 x 32px` | `Featured` / `Best match`, `Name`, `Newest` |
| Browse Toolbar | `Sample text` combobox | `480 x 32px` (`1280px`) | Placeholder `"Default text"`, 42 options |
| Browse Toolbar | `Font size` slider | `min="14"`, `max="120"`, `step="1"`, default `"36"`, thumb `16 x 16px`, numeric readout `36` right of track | Track `~140-202px` |
| **Browse Grid Card** | Card container | `422 x 390px` (2-col at `1280px` & `1024px` -> `327.3 x 342.7px` when sidebar open at `1015px`; `8px` grid gap), `24` cards per page | Rounded card with hairline border (`1px solid #EAEAEA`), white background |
| Browse Grid Card | Specimen / Poster upper zone | Upper `~55%` of card (`~215px`) | Live rendered sample text at selected `Font size` (or promotional poster image when `Show images` is ON) |
| Browse Grid Card | Metadata & Footer | Family name (bold), `>` chevron right-aligned, Foundry name, `<N> fonts`, hairline divider, bottom row: `Heart` + `Library` + `</>` icon buttons left, `Add family` pill (`116.8 x 32px`) right | `Add family` is outline pill with cloud/chain icon |
| **Browse List Row** | Row container | Full-width (`662.7 x 151.4px` at `1280px`, `1012 x 149.8-153px` at `1440px`), `8px` vertical gap | Rounded card/row container |
| Browse List Row | Layout anatomy | Top: large live specimen across full row width. Bottom inline bar: `Family Name` + `Foundry · N fonts` on left; `Heart` + `Library` + `</>` + `Add family` pill on right | Clean 2-band horizontal row |
| **Home (`/`)** | Hero bento grid | Left hero card (`~480 x 490px`, pink-coral gradient, rounded): `"Every font you need, everywhere you need it"`, `"Find the perfect font"`, white pill search bar (`input 301.7 x 40px` + blue `"Search"` pill `84.7 x 40px`). Right column: 2 stacked promo cards (`464 x 232.2px` Recommendations, `464 x 233.8px` Glyph Finder) | Asymmetric 2-column bento layout |
| Home (`/`) | Discovery shelves | Section title + subtitle (`"New releases"`, `"Trending now"`, `"Hidden gems"`) + `"View more"` outline pill on right; horizontal shelf of `301.6 x 212.4px` artwork cards (`20px` gap) | 3-4 visible cards + peek of next card |
| **Recommendations** | Dropzone UI | Centered H1 `"Turn your images into typographic inspiration"`, dashed rounded dropzone (`Choose up to 10 images (PNG, JPG, GIF, WEBP), max 20 MB each`), `"Browse files"` button | Auth modal overlays when signed out |
| **Font Packs** | Index (`/collections`) | Centered H1 (`60px` tall) + subtitle; `3`-column card grid (`309.3 x 379.5px`, `24px` gap), `18` packs/page + pagination | Card: `307.7 x 179.1px` (`~16:9` / `1.72:1`) cover artwork top, hairline divider, title + truncated 2-line description + `<N> fonts` + bottom-right `"View Pack"` gray pill |
| Font Packs | Pack Detail (`/collections/laced-up`) | Full-bleed cover banner with overlapping `"Ag"` style mini-card carousel (`100 x 130px` cards); centered H1 (`60px` tall), `"Curated by..."`, description; `"Fonts in this pack"` + solid black `"Add font pack"` pill (`138.9 x 32px`); `View / Sample Text / Text Size / 15 fonts` toolbar; List/Grid rows with `"Style Name"` + `"View family"` blue link above specimen | `30` mini-cards in carousel; List rows show `View family` link |
| **Foundries** | Index (`/foundries`) | Centered H1 (`60px` tall); 2-col Featured Foundries spotlight carousel + 4x2 grid of 8 switcher cards; `"All foundries"` 3-column directory (`293` entries, `16.8px` link rows with foundry name, `<N> font families`, city/country) + `Sort` (`Name`, `Newest`) | Clean editorial showcase + dense directory |
| Foundries | Detail (`/foundries/resistenza`) | Full-bleed dark banner + overlapping square white-framed foundry logo (`~128x128px`); light-weight H1 (`75px` tall) + social icons; 2-col bio + website link (left) & `HEADQUARTERS` (right); legacy toolbar (`View / Images checkbox / Sample Text / Text Size / Sort`) + paginated family grid | `81` families on Resistenza |
| **Family Detail** | Hero (`/fonts/montserrat`) | Light-weight H2 (`60px` tall), H3 `"Designed by ... From ..."` (`24px` tall), action icons (`Heart`, `Library`, `</>`) left + solid black `"Add family"` pill (`120.8 x 32px`) right; optional 2-col specimen promo banners | Clean generous whitespace |
| Family Detail | Sticky Tab Bar | `7` tabs on Montserrat (`Fonts`, `Recommendations`, `About`, `Licensing`, `Details`, `Glyph map [New]`, `OpenType features [New]`); `6` tabs on IBM Plex Sans Arabic (no `Recommendations`); each `46px` tall with `2px` black underline on active tab | Sticks under global nav on scroll |
| Family Detail | Type Tester Toolbar | `View` (`List` / `Grid`), `Sample Text` (`placeholder="Choose sample text..."`), `Text Size` slider (`min="14"`, `max="120"`, `step="1"`, default `36`, `202px` track) | Note: no line-height, tracking, alignment, or dark/light toggle controls exist on Adobe Fonts |
| Family Detail | Font Style Rows / Cards | **List**: `942 x 147px` (`145.4px` on Arabic); top bar has style name + `Heart / Library / </></>` icons left, outline `"Add font"` pill right; live specimen below (`71.8px` tall at `36px`). **Grid**: `296 x 374.6px` (3-col), style name top, specimen middle, actions bottom | `36` styles on Montserrat; `8` styles on IBM Plex Sans Arabic |
| Family Detail | Glyph Map | 2-column split: Left = `"Select weight / style"` dropdown + large zoomed glyph inspector box; Right = categorized square glyph grid (`Uppercase`, `Uppercase Extended`, etc.) with shaded active cell; preceded by Language Support & Filters pill tags | Interactive click-to-inspect glyph preview |
| Family Detail | OpenType Features | Section header + `"More features may be available than those shown below"`; 3-column grid of cards, each showing `Feature Name` (left) + monospace 4-char tag (right, e.g. `c2sc`, `liga`, `calt`, `salt`) over a `#F8F8F8` rounded preview box with `Before -> After` where the transformed glyph is highlighted in teal-green | Lazy-loads when scrolled/tabbed into view |
| Family Detail | Arabic / RTL Adjustments (`/fonts/ibm-plex-arabic`) | Document `<html dir="ltr">` and UI chrome remain LTR; **specimen text inside List rows is right-aligned** (`text-align: right`) when displaying Arabic default/custom text; OpenType features surface Arabic-specific cards (`Contextual Alternates calt: رج -> رج`, `Stylistic Alternates salt: ﻚ -> ﻚ`, `ss06: ﻚ -> ﻚ`) | Style names & action buttons stay LTR; only Arabic specimen stream aligns right |

---

## 5. Visual & Structural Comparison Notes (Adobe Fonts vs. Desktop Monochrome Baseline)

1. **Chrome & Hierarchy**: Adobe Fonts uses a high-clarity `#FFFFFF` canvas with `#F5F5F5` / `#F8F8F8` subtle surface fills, `#1E1E1E` solid dark accents (active View toggle, selected Filter tiles, primary `"Add family"` / `"Add font pack"` pills), and `#1473E6` Adobe Spectrum blue exclusively for text links and `"New"` indicator dots.
2. **Browse All (`/fonts`)**:
   - The **380px left filter sidebar** is distinctly visual rather than text-only: Classification (`4x2` tiles) and Properties (`Weight`, `Width`, `x-height`, `Contrast`, `Italics`, `Caps`, `Story`, `Figures`) use typographic mini-specimens (`M`, `G`, `A`, `Hx`, `a`, `in`, `Aa`, `136`) inside bordered boxes so users judge visual traits immediately.
   - **List View** on Adobe Fonts is NOT a compact table—it is a stack of full-width **specimen cards (`~150px` tall)** where the live typeface spans `100%` of the card width above a single compact metadata + action footer line.
   - **Active Filter Feedback** immediately surfaces a removable chip bar (`"1464 font families · Clear Filters · [Sans serif x]"`) and dynamically switches the Sort default from `Featured` to `Best match`.
3. **Sample Text Control**: Adobe Fonts uses a unified **combobox** (single control combining free-text input with a 42-script native-language preset dropdown) rather than separate preset dropdown + text input fields.
4. **Home (`/`)**: Uses an asymmetric bento hero (primary search gradient card left + 2 utility promo cards right) followed by horizontal artwork shelves with `"View more"` pills, rather than plain text lists.
5. **Font Packs & Foundries**: Packs emphasize visual moodboard artwork (`16:9` cover thumbnails) and an overlapping `"Ag"` style-preview carousel on Pack Detail. Foundries pairs an editorial spotlight showcase (`2x4` switcher grid) with a clean 3-column index.
6. **Family Detail**: Minimalist light-weight typography (`60px` H2), sticky `46px` section-jump tabs with a `2px` underline, a single clean `List/Grid + Sample Text + Text Size (14-120)` bar (no cluttered sliders for tracking/leading), interactive 2-column Glyph Map, and visual `Before -> After` OpenType feature cards with teal-green transformation highlights. On Arabic families, Arabic specimens align right cleanly without flipping app chrome to RTL.

---

## 6. Prioritized Parity Gap Checklist (Existing Khototi Routes Only)

### `P0` — Obvious Structural & Functional Parity Gaps
- [ ] **Browse All (`/fonts`) — Full-Width Specimen List Rows**: Ensure List View renders `~150px` tall full-width specimen rows (large live specimen across top + compact inline `Family · Foundry · N fonts` and actions footer bar) rather than cramped metadata-first table rows.
- [ ] **Browse All — Complete 41-Script Sample Text Presets + Unified Combobox**: Populate the Sample Text selector with all 41 script/language verbatim strings (plus `"Enter your own text..."` live-typing behavior and persistence across routes, clearing back to family-native default script).
- [ ] **Browse All — Exact Sort Modes & Dynamic `Best match`**: Match exact Sort labels (`Featured`, `Name`, `Newest`), dynamically swapping `Featured` -> `Best match` whenever search or filter chips are active.
- [ ] **Browse All — Active Filter Chip Bar & Clear Filters**: Render total result count (`"<N> font families"`) alongside `Clear Filters` pill and individual removable filter chips (`"Sans serif x"`) at the top of the results column.
- [ ] **Family Detail — RTL Specimen Alignment for Arabic/RTL Scripts**: Detect RTL/Arabic sample text or Arabic-primary families and right-align specimen previews cleanly inside List/Grid rows while keeping metadata and action buttons LTR.
- [ ] **Family Detail — Interactive 2-Column Glyph Map**: Provide `Select weight / style` dropdown + large left-hand glyph inspector card paired with a categorized square glyph grid on the right.
- [ ] **Family Detail — Visual `Before -> After` OpenType Feature Cards**: Render 3-column OpenType feature cards showing `Feature Name` + monospace `tag` (`liga`, `smcp`, `calt`, `salt`, etc.) over a muted preview well with `Before -> After` color-highlighted glyph transformation.

### `P1` — Visual Craft, Proportions & Interaction Polish
- [ ] **Browse Sidebar — `380px` Visual Filter Tiles & Specimen Pills**: Upgrade Classification (`4x2` `~78x78px` specimen tiles with solid `#1E1E1E` active state) and Properties (`Weight`, `Width`, `x-height`, `Contrast`, etc.) to visual mini-glyph segmented controls, plus pinned `Expand all` / `Collapse all` footer pills and `24x24px` collapse chevron (`<<`).
- [ ] **Browse Toolbar — Exact Control Proportions**: Match `56px` top nav height, `32x32px` View toggle buttons (solid dark active square), `14-120px` (`step=1`, default `36px`) Text Size slider with numeric readout, and `Show images` switch (auto-disabled in List view or when filtered).
- [ ] **Family Detail — Hero & Sticky `46px` Tab Bar**: Use light-weight `60px` family title, `Designed by ... From ...` subtitle, single-row action bar + solid dark `"Add family"` pill, and `46px` sticky tab bar with `2px` active underline.
- [ ] **Font Packs Index & Detail**: Match `3`-column card layout (`16:9` cover artwork, hairline divider, title + 2-line description + font count + `"View Pack"` pill) and Pack Detail hero (`Ag` mini-card strip + `"Fonts in this pack"` + `"View family"` link on rows).
- [ ] **Foundries Index & Detail**: Match Featured Foundries spotlight + 3-column `"All foundries"` directory (`Name` / `Newest` sort) and Foundry Detail overlapping square logo + 2-column bio/HQ header.

### `P2` — Nice-to-Have Refinements
- [ ] **Home / Discover Bento & Horizontal Shelves**: Adopt the asymmetric 2-column hero (search card + Quick Action cards like Visual Search / Glyph Finder) and horizontal scrolling shelves with `"View more"` pills.
- [ ] **Visual Search Dropzone Polish**: Match the `"Turn your images into typographic inspiration"` dashed dropzone styling and file-constraint copy (`PNG, JPG, GIF, WEBP`) if Visual Search is exposed locally.
- [ ] **Global Header Search Pill & Visual Search Icon**: Embed the camera/visual-search trigger icon inside the right edge of the `32px`-tall header search pill and collapse search cleanly at `<1024px` breakpoints.
