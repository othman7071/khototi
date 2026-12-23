#!/usr/bin/env python3
"""
Phase U2 — Focused Teacher Labeling via Ollama (qwen2.5vl:7b).

Uses focused task prompts (NO 24-tag distraction — SigLIP2 handles all 24 tags):
  - Arabic fonts: ONLY arabicStyles (1-2 from canonical 10 slugs, never empty) +
    categories (1, or 2 if hybrid) + confidence.
  - Latin fonts: ONLY categories (1, or 2 if hybrid) + subStyle (1 or null) + confidence.

Resumable JSONL checkpointing into vault_snapshots/vlm_labels_v3.jsonl (fsync per line).
Graceful stop on catalog-builder/cache/PAUSE_U2 or Ctrl+C.
Generates docs/metadata/review_u2_vlm7b.html with sample grids per category & Arabic style.
"""
import argparse
import base64
from collections import Counter, defaultdict
from datetime import datetime, timezone
from html import escape as esc_html
import json
import os
import re
import signal
import sys
import time
import urllib.error
import urllib.request

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

# Reuse canonical taxonomy & Arabic normalizer from classify_vlm_v2.py (without importing torch/transformers!)
ALLOWED_CATEGORIES = [
    "Sans Serif", "Serif", "Slab Serif", "Display", "Script",
    "Handwritten", "Monospace", "Blackletter", "Symbol & Icon",
]
ALLOWED_SUB_STYLES = [
    "Geometric", "Humanist", "Neo-Grotesque", "Transitional",
    "Didone", "Calligraphic", "Pixel", "Stencil", "Rounded",
]
ALLOWED_ARABIC_STYLES = [
    "naskh", "modern-sans", "kufi", "ruqah", "thuluth",
    "diwani", "nastaliq", "maghribi", "freehand", "display-arabic",
]

ALLOWED_CATEGORIES_MAP = {c.lower(): c for c in ALLOWED_CATEGORIES}
ALLOWED_CATEGORIES_MAP.update({
    "sans": "Sans Serif",
    "sans-serif": "Sans Serif",
    "sans_serif": "Sans Serif",
    "slab": "Slab Serif",
    "slab-serif": "Slab Serif",
    "slab_serif": "Slab Serif",
    "egyptian": "Slab Serif",
    "mono": "Monospace",
    "monospace": "Monospace",
    "fixed": "Monospace",
    "code": "Monospace",
    "typewriter": "Monospace",
    "handwriting": "Handwritten",
    "brush": "Handwritten",
    "marker": "Handwritten",
    "calligraphy": "Script",
    "cursive": "Script",
    "symbols": "Symbol & Icon",
    "symbol": "Symbol & Icon",
    "icon": "Symbol & Icon",
    "icons": "Symbol & Icon",
    "dingbat": "Symbol & Icon",
    "dingbats": "Symbol & Icon",
    "pictograms": "Symbol & Icon",
    "gothic": "Blackletter",
    "fraktur": "Blackletter",
    "old english": "Blackletter",
    "medieval": "Blackletter",
    "decorative": "Display",
    "novelty": "Display",
    "poster": "Display",
})

ALLOWED_SUB_STYLES_MAP = {s.lower(): s for s in ALLOWED_SUB_STYLES}
ALLOWED_SUB_STYLES_MAP.update({
    "neo grotesque": "Neo-Grotesque",
    "neogrotesque": "Neo-Grotesque",
    "grotesk": "Neo-Grotesque",
    "grotesque": "Neo-Grotesque",
    "modern": "Geometric",
    "calligraphy": "Calligraphic",
    "round": "Rounded",
    "bitmap": "Pixel",
    "pixelated": "Pixel",
    "slab": "Geometric",
    "none": None,
    "null": None,
})

ALLOWED_ARABIC_STYLES_MAP = {a: a for a in ALLOWED_ARABIC_STYLES}
ALLOWED_ARABIC_STYLES_MAP.update({
    "modern sans": "modern-sans",
    "modernsans": "modern-sans",
    "modern_sans": "modern-sans",
    "arabic sans": "modern-sans",
    "sans": "modern-sans",
    "sans serif": "modern-sans",
    "geometric sans": "modern-sans",
    "contemporary": "modern-sans",
    "geometric": "kufi",
    "kufic": "kufi",
    "square kufi": "kufi",
    "angular": "kufi",
    "naskhi": "naskh",
    "traditional": "naskh",
    "book": "naskh",
    "ruqaa": "ruqah",
    "ruq'ah": "ruqah",
    "riqaa": "ruqah",
    "riq'ah": "ruqah",
    "roqa": "ruqah",
    "thulth": "thuluth",
    "sulus": "thuluth",
    "sols": "thuluth",
    "divani": "diwani",
    "dewani": "diwani",
    "ottoman": "diwani",
    "farsi": "nastaliq",
    "persian": "nastaliq",
    "urdu": "nastaliq",
    "talik": "nastaliq",
    "maghrebi": "maghribi",
    "andalusi": "maghribi",
    "andalusian": "maghribi",
    "handwritten": "freehand",
    "handwriting": "freehand",
    "brush": "freehand",
    "marker": "freehand",
    "casual": "freehand",
    "freehand & brush": "freehand",
    "freehand-brush": "freehand",
    "display": "display-arabic",
    "display arabic": "display-arabic",
    "display_arabic": "display-arabic",
    "display & poster": "display-arabic",
    "poster": "display-arabic",
    "headline": "display-arabic",
    "decorative": "display-arabic",
    "stencil": "display-arabic",
    "pixel": "display-arabic",
    "retro": "display-arabic",
    "هندسي": "modern-sans",
    "عصري مبسط": "modern-sans",
    "نسخ": "naskh",
    "كوفي": "kufi",
    "رقعة": "ruqah",
    "ثلث": "thuluth",
    "ديواني": "diwani",
    "نستعليق": "nastaliq",
    "مغربي": "maghribi",
    "عناوين": "display-arabic",
    "حر": "freehand",
    "يدوي": "freehand",
})

SYSTEM_PROMPT_ARABIC = """You are a master Arabic calligrapher and typographer.
Classify ONLY the Arabic script style and broad category visible in this font specimen image.
Respond with ONE valid JSON object ONLY (no markdown, no explanation).

First determine the broad "categories" (pick 1, or 2 only if genuinely hybrid):
["Sans Serif","Serif","Slab Serif","Display","Script","Handwritten","Monospace","Blackletter","Symbol & Icon"]

Then determine "arabicStyles" (1 or 2 exact slugs — NEVER empty []):
- "modern-sans": clean, uniform-stroke contemporary UI/corporate/branding Arabic sans with open counters and NO calligraphic pen nib modulation (Cairo, Tajawal, Almarai, IBM Plex Sans Arabic, Alexandria, Changa, Readex Pro).
- "display-arabic": bold, heavy, chunky poster/headline/advertising, stencil, pixel, retro, outline, 3D, or experimental decorative Arabic (Lalezar, Rakkas, Jomhuria, Badeen Display).
- "kufi": squared, rectilinear, angular, architectural/modular Arabic with strong horizontal baseline and geometric corners (Noto Kufi Arabic, Reem Kufi).
- "ruqah": compact, slightly slanted everyday Arabic handwriting with short vertical stems (alef/lam), flat/closed loops, quick clipped strokes (Aref Ruqaa).
- "nastaliq": strongly cascading/sloping Persian/Urdu calligraphy stepping diagonally downward right-to-left (Noto Nastaliq Urdu, Gulzar).
- "thuluth": tall, monumental classical Arabic calligraphy with elongated verticals and deep sweeping curves with strong pen-angle contrast.
- "diwani": ornate, tightly intertwined, flowing Ottoman ceremonial calligraphy with curled terminals and swirling ligatures.
- "maghribi": North African/Andalusian hand with sweeping rounded sub-baseline bowls, lighter contrast, distinctive curves.
- "freehand": playful, bouncy, casual, brush, marker, felt-tip, or hand-drawn expressive Arabic lettering (Marhey, Lemonada).
- "naskh": STRICTLY traditional classical book/editorial Arabic calligraphy with visible pen-nib stroke contrast, classic teardrop terminals, and balanced curves (Amiri, Noto Naskh Arabic, Scheherazade New).

CRITICAL CONSISTENCY RULES:
- If you classify an Arabic font as "Sans Serif" with clean uniform strokes -> use "modern-sans" (NOT "naskh")!
- If you classify an Arabic font as "Display" (heavy, bold, poster, decorative, blocky, condensed headline) -> use "display-arabic" or "kufi" or "nastaliq" (NOT "naskh")!
- If you classify an Arabic font as "Handwritten" that is bouncy, thick, marker, or playful -> use "freehand" (use "ruqah" ONLY for traditional compact slanted Ruq'ah calligraphy).
- Only choose "naskh" when the specimen genuinely looks like classical book/Quranic Naskh calligraphy with pen-nib contrast.
- Base your judgment strictly on the visual letterforms AND font name cue. Do not default blindly to "naskh".

Output JSON schema:
{"categories":["Sans Serif"],"arabicStyles":["modern-sans"],"confidence":0.88}"""

SYSTEM_PROMPT_LATIN = """You are a senior Latin typeface historian and classifier.
Classify ONLY the broad typographic category and optional subStyle visible in this font specimen image.
Respond with ONE valid JSON object ONLY (no markdown, no explanation).

Allowed "categories" (pick 1 primary, or 2 only if genuinely hybrid):
- "Sans Serif": no serifs, clean modern/geometric/humanist/grotesque text or UI sans
- "Serif": tapered/bracketed/hairline/wedge serifs for editorial or classic reading
- "Slab Serif": thick, blocky, rectangular or square unbracketed/heavy serifs (Rockwell, Arvo, Roboto Slab, Courier-like slab)
- "Display": novelty, poster, decorative, ultra-condensed/heavy headline, inline/outline, 3D, grunge, horror, art deco, pixel, stencil, comic, sci-fi
- "Script": connected/flowing cursive, calligraphic, formal wedding/invitation, brush script
- "Handwritten": casual unconnected or semi-connected pen, marker, pencil, chalk, doodle, informal handwriting
- "Monospace": fixed-width characters where narrow letters (i, l) occupy the same horizontal width as wide letters (m, w), typewriter/code style
- "Blackletter": medieval Gothic, Fraktur, Old English, broken angular diamond-tipped calligraphic strokes
- "Symbol & Icon": mostly icons, pictograms, dingbats, arrows, ornaments, silhouettes, or non-alphabetic glyphs

Allowed "subStyle" (OPTIONAL — pick 1 exact string, or null when none clearly fits):
["Geometric","Humanist","Neo-Grotesque","Transitional","Didone","Calligraphic","Pixel","Stencil","Rounded"]

CRITICAL DISTINCTION TIPS:
- Look closely at stroke terminals: thick rectangular block feet = "Slab Serif" (NOT "Serif" or "Sans Serif").
- Angular medieval broken-pen gothic strokes = "Blackletter" (NOT "Display" or "Script").
- Uniform character spacing where 'i' and 'l' look wide = "Monospace".
- Mostly icons/shapes/dingbats instead of normal letters = "Symbol & Icon".
- Casual pen/marker/chalk printing = "Handwritten"; flowing connected calligraphy/cursive = "Script".
- Unusual/poster/themed/distressed/stencil/bubble/outlined/3D letterforms = "Display".
- Use "Pixel" ONLY if letters are literally made of square bitmap/8-bit grid pixels! For normal Display, vintage, or icon fonts, return "subStyle": null.

Output JSON schema:
{"categories":["Slab Serif"],"subStyle":"Geometric","confidence":0.87}"""

stop_requested = False


def _handle_stop_signal(signum, frame):
    global stop_requested
    if stop_requested:
        print("\n[vlm-v3] Second interrupt — exiting immediately.")
        os._exit(130)
    stop_requested = True
    print("\n[vlm-v3] Pause requested — finishing current font and saving...")


def normalize_arabic_style_token(tok):
    raw = str(tok or "").strip().lower()
    if not raw:
        return None
    if raw in ALLOWED_ARABIC_STYLES_MAP:
        return ALLOWED_ARABIC_STYLES_MAP[raw]
    slug = re.sub(r"[\s_]+", "-", raw).strip("-")
    if slug in ALLOWED_ARABIC_STYLES_MAP:
        return ALLOWED_ARABIC_STYLES_MAP[slug]
    compact = re.sub(r"[^a-z\u0600-\u06ff]+", "", raw)
    for k, v in ALLOWED_ARABIC_STYLES_MAP.items():
        if re.sub(r"[^a-z\u0600-\u06ff]+", "", k) == compact and compact:
            return v
    return None


def infer_fallback_arabic_style(cats, item):
    fam = str((item or {}).get("family", "")).lower()
    if "kufi" in fam:
        return "kufi"
    if "ruqa" in fam or "riqa" in fam:
        return "ruqah"
    if "nastaliq" in fam:
        return "nastaliq"
    if "thuluth" in fam:
        return "thuluth"
    if "diwani" in fam:
        return "diwani"
    if "maghrib" in fam:
        return "maghribi"
    if "naskh" in fam:
        return "naskh"
    cat_set = set(cats or [])
    if "Display" in cat_set:
        return "display-arabic"
    if "Handwritten" in cat_set or "Script" in cat_set:
        return "freehand"
    if "Serif" in cat_set:
        return "naskh"
    return "modern-sans"


def build_user_prompt(item, force_arabic=False):
    vw = item.get("visualWeight")
    cr = item.get("contrastRatio")
    wr = item.get("widthRatio")
    hints = (
        f'Font name: "{item.get("family", "")}"\n'
        f'Script: {item.get("scriptHint", "Latin only")}\n'
        f"Metrics: visualWeight={vw if vw is not None else 'null'}, "
        f"contrastRatio={cr if cr is not None else 'null'}, "
        f"widthRatio={wr if wr is not None else 'null'}\n"
    )
    if force_arabic:
        return (
            hints
            + 'REQUIRED: Pick 1 or 2 exact slugs for "arabicStyles" from '
            '["naskh","modern-sans","kufi","ruqah","thuluth","diwani","nastaliq","maghribi","freehand","display-arabic"]. '
            'Never leave "arabicStyles" empty. Return JSON only.'
        )
    if item.get("isArabic"):
        return hints + 'Classify this Arabic specimen image into "arabicStyles" and "categories". Return JSON only.'
    return hints + 'Classify this Latin specimen image into "categories" and "subStyle". Return JSON only.'


def strip_and_parse_json(raw_text):
    txt = (raw_text or "").strip()
    txt = re.sub(r"^```(?:json)?\s*", "", txt, flags=re.IGNORECASE)
    txt = re.sub(r"\s*```$", "", txt).strip()
    m = re.search(r"\{.*\}", txt, flags=re.DOTALL)
    if m:
        txt = m.group(0)
    return json.loads(txt)


def validate_prediction(parsed, is_arabic):
    if not isinstance(parsed, dict):
        return None, False

    cats = []
    raw_cats = parsed.get("categories")
    if isinstance(raw_cats, str):
        raw_cats = [raw_cats]
    for raw_c in (raw_cats or []):
        ck = ALLOWED_CATEGORIES_MAP.get(str(raw_c or "").strip().lower())
        if ck and ck not in cats:
            cats.append(ck)
        if len(cats) >= 2:
            break

    sub = None
    if not is_arabic:
        raw_sub = str(parsed.get("subStyle") or "").strip().lower()
        if raw_sub and raw_sub not in ("null", "none"):
            sub = ALLOWED_SUB_STYLES_MAP.get(raw_sub)

    ar_styles = []
    if is_arabic:
        raw_ars = parsed.get("arabicStyles")
        if isinstance(raw_ars, str):
            raw_ars = [raw_ars]
        for raw_a in (raw_ars or []):
            ak = normalize_arabic_style_token(raw_a)
            if ak and ak not in ar_styles:
                ar_styles.append(ak)
            if len(ar_styles) >= 2:
                break

    try:
        conf = float(parsed.get("confidence", 0.0))
    except Exception:
        conf = 0.0
    conf = max(0.0, min(1.0, round(conf, 3)))

    valid = len(cats) > 0 and (not is_arabic or len(ar_styles) > 0)
    return {
        "categories": cats,
        "subStyle": sub,
        "arabicStyles": ar_styles if is_arabic else [],
        "confidence": conf,
    }, valid


def call_ollama_chat(endpoint, model, system_prompt, user_prompt, image_path, timeout=90):
    with open(image_path, "rb") as fp:
        img_b64 = base64.b64encode(fp.read()).decode("ascii")

    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt, "images": [img_b64]},
        ],
        "format": "json",
        "stream": False,
        "keep_alive": "30m",
        "options": {
            "temperature": 0.0,
            "num_predict": 160,
        },
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    msg = body.get("message") or {}
    return str(msg.get("content") or "")


def print_health_summary(records):
    if not records:
        return
    ar_recs = [r for r in records if r.get("isArabic")]
    lat_recs = [r for r in records if not r.get("isArabic")]
    ar_empty = sum(1 for r in ar_recs if not (r.get("arabicStyles") or []))
    ar_pct = round((ar_empty / len(ar_recs)) * 100.0, 1) if ar_recs else 0.0
    ar_counts = Counter(a for r in ar_recs for a in (r.get("arabicStyles") or []))
    cat_counts = Counter(c for r in records for c in (r.get("categories") or []))
    lat_cat_counts = Counter(c for r in lat_recs for c in (r.get("categories") or []))
    sub_counts = Counter(r.get("subStyle") for r in lat_recs if r.get("subStyle"))
    fb_count = sum(1 for r in records if r.get("fallbackUsed"))
    print(
        f"[vlm-v3][HEALTH] n={len(records)} (ar={len(ar_recs)}, lat={len(lat_recs)}) | "
        f"arEmpty={ar_empty} ({ar_pct}%) | fallbacks={fb_count}"
    )
    print(f"[vlm-v3][HEALTH] arStyles={dict(ar_counts.most_common())}")
    print(f"[vlm-v3][HEALTH] latCats={dict(lat_cat_counts.most_common())}")
    print(f"[vlm-v3][HEALTH] allCats={dict(cat_counts.most_common())} | subStyles={dict(sub_counts.most_common(10))}")


def generate_review_html(records, manifest_by_cid, out_html_path, stats):
    os.makedirs(os.path.dirname(os.path.abspath(out_html_path)), exist_ok=True)
    html_dir = os.path.dirname(os.path.abspath(out_html_path))

    def _card(rec):
        cid = rec["canonicalId"]
        m = manifest_by_cid.get(cid, {})
        abs_img = m.get("absSpecimenPath") or os.path.abspath(rec.get("specimenPath", ""))
        rel_img = os.path.relpath(abs_img, html_dir).replace("\\", "/") if abs_img else ""
        cats = ", ".join(rec.get("categories") or []) or "—"
        sub = rec.get("subStyle") or "—"
        ars = ", ".join(rec.get("arabicStyles") or []) or ("(non-Arabic)" if not rec.get("isArabic") else "—")
        conf = rec.get("confidence", 0.0)
        fb = " · FALLBACK" if rec.get("fallbackUsed") else ""
        return (
            f'<div class="card">'
            f'<div class="img-wrap"><img src="{esc_html(rel_img)}" loading="lazy" alt="{esc_html(cid)}" /></div>'
            f'<div class="meta">'
            f'<div class="title">{esc_html(m.get("family", cid))} <span class="badge">{esc_html(m.get("scriptHint", ""))}</span></div>'
            f'<div class="row"><b>Cat:</b> {esc_html(cats)} · <b>Sub:</b> {esc_html(sub)}</div>'
            f'<div class="row"><b>Arabic:</b> {esc_html(ars)}</div>'
            f'<div class="row"><b>Conf:</b> {conf:.2f}{esc_html(fb)}</div>'
            f'</div></div>'
        )

    ar_recs = [r for r in records if r.get("isArabic")]
    lat_recs = [r for r in records if not r.get("isArabic")]

    ar_by_style = defaultdict(list)
    for r in ar_recs:
        for a in (r.get("arabicStyles") or []):
            ar_by_style[a].append(r)

    lat_by_cat = defaultdict(list)
    for r in lat_recs:
        for c in (r.get("categories") or []):
            lat_by_cat[c].append(r)

    sections = []
    # Arabic styles sections
    ar_summary_rows = []
    for style in ALLOWED_ARABIC_STYLES:
        items = ar_by_style.get(style, [])
        ar_summary_rows.append(f"<tr><td><code>{esc_html(style)}</code></td><td>{len(items)}</td></tr>")
        if not items:
            continue
        sample = sorted(items, key=lambda x: -float(x.get("confidence", 0)))[:18]
        sections.append(
            f'<section><h2>Arabic Style: <code>{esc_html(style)}</code> ({len(items)})</h2>'
            f'<div class="cards">{"".join(_card(r) for r in sample)}</div></section>'
        )

    # Latin category sections
    lat_summary_rows = []
    for cat in ALLOWED_CATEGORIES:
        items = lat_by_cat.get(cat, [])
        lat_summary_rows.append(f"<tr><td>{esc_html(cat)}</td><td>{len(items)}</td></tr>")
        if not items:
            continue
        sample = sorted(items, key=lambda x: -float(x.get("confidence", 0)))[:18]
        sections.append(
            f'<section><h2>Latin Category: {esc_html(cat)} ({len(items)})</h2>'
            f'<div class="cards">{"".join(_card(r) for r in sample)}</div></section>'
        )

    html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Phase U2 — Ollama qwen2.5vl:7b Focused Teacher Review</title>
<style>
  body {{ margin:0; padding:28px 32px 64px; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:#fafafa; color:#141414; font-size:13px; }}
  h1 {{ margin:0 0 6px; font-size:22px; }}
  h2 {{ margin:28px 0 12px; font-size:17px; border-bottom:1px solid #e4e4e4; padding-bottom:6px; }}
  .lead {{ color:#666; margin:0 0 18px; }}
  .stats {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:10px; margin-bottom:20px; }}
  .stat {{ background:#fff; border:1px solid #e4e4e4; border-radius:8px; padding:10px 12px; }}
  .stat .k {{ font-size:11px; color:#666; text-transform:uppercase; }}
  .stat .v {{ font-size:18px; font-weight:700; margin-top:2px; }}
  .tables {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:16px; margin-bottom:24px; }}
  table {{ width:100%; border-collapse:collapse; background:#fff; border:1px solid #e4e4e4; border-radius:8px; overflow:hidden; }}
  th, td {{ padding:6px 10px; border-bottom:1px solid #efefef; text-align:left; font-size:12px; }}
  th {{ background:#f3f3f3; font-weight:600; }}
  .cards {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(320px,1fr)); gap:12px; }}
  .card {{ background:#fff; border:1px solid #e4e4e4; border-radius:8px; overflow:hidden; display:flex; flex-direction:column; }}
  .img-wrap {{ background:#fff; border-bottom:1px solid #e4e4e4; padding:8px; display:flex; align-items:center; justify-content:center; }}
  .img-wrap img {{ width:100%; height:auto; display:block; }}
  .meta {{ padding:9px 11px; display:flex; flex-direction:column; gap:3px; }}
  .title {{ font-weight:700; font-size:13px; display:flex; justify-content:space-between; gap:8px; }}
  .badge {{ font-size:10px; background:#efefef; padding:2px 6px; border-radius:4px; font-weight:600; }}
  .row {{ font-size:12px; color:#333; }}
</style>
</head>
<body>
  <h1>Phase U2 — Ollama <code>{esc_html(stats['model'])}</code> Focused Teacher Review</h1>
  <p class="lead">Generated {esc_html(datetime.now(timezone.utc).isoformat())} · Focused prompts (no 24-tag distraction) · Showing up to 18 samples per class</p>
  <div class="stats">
    <div class="stat"><div class="k">Classified</div><div class="v">{stats['classified']} / {stats['total']}</div></div>
    <div class="stat"><div class="k">Arabic / Latin</div><div class="v">{stats['arabicCount']} / {stats['latinCount']}</div></div>
    <div class="stat"><div class="k">arEmpty</div><div class="v">{stats['arEmpty']} ({stats['arEmptyPct']}%)</div></div>
    <div class="stat"><div class="k">Valid (1st Try)</div><div class="v">{stats['firstTryPct']}%</div></div>
    <div class="stat"><div class="k">Fallbacks</div><div class="v">{stats['fallbacks']}</div></div>
    <div class="stat"><div class="k">Throughput</div><div class="v">{stats['fontsPerSec']} /s</div></div>
  </div>
  <div class="tables">
    <table><thead><tr><th>Arabic Style</th><th>Count</th></tr></thead><tbody>{''.join(ar_summary_rows)}</tbody></table>
    <table><thead><tr><th>Latin Category</th><th>Count</th></tr></thead><tbody>{''.join(lat_summary_rows)}</tbody></table>
  </div>
  {''.join(sections)}
</body>
</html>"""
    with open(out_html_path, "w", encoding="utf-8") as fp:
        fp.write(html)


def main():
    global stop_requested
    signal.signal(signal.SIGINT, _handle_stop_signal)
    signal.signal(signal.SIGTERM, _handle_stop_signal)

    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--output", default="vault_snapshots/vlm_labels_v3.jsonl")
    parser.add_argument("--review-html", default="docs/metadata/review_u2_vlm7b.html")
    parser.add_argument("--model", default="qwen2.5vl:7b")
    parser.add_argument("--endpoint", default="http://127.0.0.1:11434/api/chat")
    parser.add_argument("--pause-file", default=os.path.join("catalog-builder", "cache", "PAUSE_U2"))
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--timeout", type=int, default=90)
    args = parser.parse_args()

    with open(args.manifest, "r", encoding="utf-8") as fp:
        manifest = json.load(fp)
    manifest_by_cid = {m["canonicalId"]: m for m in manifest}

    existing = {}
    if os.path.isfile(args.output):
        with open(args.output, "r", encoding="utf-8") as fp:
            for line in fp:
                s = line.strip()
                if not s:
                    continue
                try:
                    rec = json.loads(s)
                    if rec.get("canonicalId"):
                        existing[rec["canonicalId"]] = rec
                except Exception:
                    pass

    todo = [
        m for m in manifest
        if m["canonicalId"] not in existing
        and os.path.isfile(m.get("absSpecimenPath") or m.get("specimenPath", ""))
    ]
    if args.limit and args.limit > 0:
        todo = todo[:args.limit]

    print(
        f"[vlm-v3] model={args.model} | manifest={len(manifest)} | alreadyDone={len(existing)} | todo={len(todo)}"
    )

    t0 = time.time()
    first_try_ok = 0
    final_ok = 0
    fallbacks_session = 0
    errors_session = 0
    processed = 0
    paused = False

    if todo:
        os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
        with open(args.output, "a", encoding="utf-8") as out_fp:
            for idx, item in enumerate(todo):
                if stop_requested or (args.pause_file and os.path.exists(args.pause_file)):
                    paused = True
                    break

                cid = item["canonicalId"]
                is_ar = bool(item.get("isArabic"))
                img_path = item.get("absSpecimenPath") or item.get("specimenPath", "")
                sys_prompt = SYSTEM_PROMPT_ARABIC if is_ar else SYSTEM_PROMPT_LATIN

                validated = None
                valid = False
                fb_used = False

                # Attempt 1 (with quick HTTP retry on transient Ollama glitch)
                raw1 = ""
                for net_try in range(3):
                    try:
                        raw1 = call_ollama_chat(
                            args.endpoint, args.model, sys_prompt,
                            build_user_prompt(item, force_arabic=False),
                            img_path, timeout=args.timeout,
                        )
                        break
                    except (urllib.error.URLError, TimeoutError, OSError) as exc:
                        if net_try == 2:
                            errors_session += 1
                            print(f"[vlm-v3][ERR] {cid} attempt 1 HTTP failed: {exc}")
                        else:
                            time.sleep(2.0 * (net_try + 1))

                if raw1:
                    try:
                        parsed1 = strip_and_parse_json(raw1)
                        validated, valid = validate_prediction(parsed1, is_ar)
                    except Exception:
                        valid = False

                if valid and validated:
                    first_try_ok += 1
                else:
                    # Attempt 2 (targeted retry)
                    need_ar = is_ar and (not validated or not validated.get("arabicStyles"))
                    try:
                        raw2 = call_ollama_chat(
                            args.endpoint, args.model, sys_prompt,
                            build_user_prompt(item, force_arabic=need_ar),
                            img_path, timeout=args.timeout,
                        )
                        parsed2 = strip_and_parse_json(raw2)
                        validated2, valid2 = validate_prediction(parsed2, is_ar)
                        if validated2:
                            validated = validated2
                            valid = valid2
                    except Exception as exc:
                        print(f"[vlm-v3][WARN] {cid} retry failed: {exc}")

                if valid and validated:
                    final_ok += 1
                elif not validated:
                    fb_used = True
                    fallbacks_session += 1
                    fb_ar = infer_fallback_arabic_style(["Display"], item) if is_ar else None
                    validated = {
                        "categories": ["Display"],
                        "subStyle": None,
                        "arabicStyles": [fb_ar] if is_ar else [],
                        "confidence": 0.25,
                    }
                elif is_ar and not validated.get("arabicStyles"):
                    fb_used = True
                    fallbacks_session += 1
                    fb_ar = infer_fallback_arabic_style(validated.get("categories"), item)
                    validated["arabicStyles"] = [fb_ar]
                    validated["confidence"] = round(min(float(validated.get("confidence", 0.5)), 0.45), 3)
                elif not validated.get("categories"):
                    fb_used = True
                    fallbacks_session += 1
                    validated["categories"] = ["Display"]
                    validated["confidence"] = round(min(float(validated.get("confidence", 0.5)), 0.4), 3)

                rec = {
                    "canonicalId": cid,
                    "isArabic": is_ar,
                    "categories": validated["categories"],
                    "subStyle": validated["subStyle"],
                    "arabicStyles": validated["arabicStyles"],
                    "confidence": validated["confidence"],
                    "fallbackUsed": fb_used,
                    "model": f"ollama:{args.model}",
                    "specimenPath": item.get("specimenPath", ""),
                    "ts": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                }
                out_fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
                out_fp.flush()
                os.fsync(out_fp.fileno())
                existing[cid] = rec
                processed += 1

                if processed % 20 == 0 or processed == len(todo):
                    elapsed = max(0.01, time.time() - t0)
                    fps = processed / elapsed
                    rem = max(0, len(todo) - processed)
                    eta_min = (rem / fps) / 60.0 if fps > 0 else 0.0
                    print(
                        f"[vlm-v3] {len(existing)}/{len(manifest)} "
                        f"(session {processed}/{len(todo)}, {fps:.2f} fonts/s, ETA ~{eta_min:.1f} min, errors={errors_session})"
                    )
                if processed % 100 == 0:
                    all_now = [existing[m["canonicalId"]] for m in manifest if m["canonicalId"] in existing]
                    print_health_summary(all_now)

    elapsed = max(0.01, time.time() - t0)
    fps = processed / elapsed if processed > 0 else 0.0
    all_recs = [existing[m["canonicalId"]] for m in manifest if m["canonicalId"] in existing]
    ar_recs = [r for r in all_recs if r.get("isArabic")]
    lat_recs = [r for r in all_recs if not r.get("isArabic")]
    ar_empty = sum(1 for r in ar_recs if not (r.get("arabicStyles") or []))
    total_fallbacks = sum(1 for r in all_recs if r.get("fallbackUsed"))

    stats = {
        "model": args.model,
        "total": len(manifest),
        "classified": len(all_recs),
        "arabicCount": len(ar_recs),
        "latinCount": len(lat_recs),
        "arEmpty": ar_empty,
        "arEmptyPct": round((ar_empty / len(ar_recs)) * 100.0, 2) if ar_recs else 0.0,
        "firstTryPct": round((first_try_ok / max(1, processed)) * 100.0, 1) if processed else 100.0,
        "finalValidPct": round((final_ok / max(1, processed)) * 100.0, 1) if processed else 100.0,
        "fallbacks": total_fallbacks,
        "errorsSession": errors_session,
        "fontsPerSec": round(fps, 2),
        "elapsedSec": round(elapsed, 1),
    }

    generate_review_html(all_recs, manifest_by_cid, args.review_html, stats)
    print_health_summary(all_recs)
    if paused:
        print(f"[vlm-v3] PAUSED cleanly — saved {len(all_recs)}/{len(manifest)} to {args.output}")
    print(json.dumps({"paused": paused, "stats": stats, "output": args.output, "reviewHtml": args.review_html}, indent=2))


if __name__ == "__main__":
    main()
