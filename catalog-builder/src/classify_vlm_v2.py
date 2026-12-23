#!/usr/bin/env python3
"""
Phase M2 — Local VLM Typography Classifier (Qwen2.5-VL-3B-Instruct, torch.bfloat16).

Reads rendered Electron/HarfBuzz specimen PNGs from a manifest JSON,
classifies each typeface using the exact Section 7 prompt & closed taxonomy,
appends resumable JSONL records (Section 6.2), and generates docs/metadata/review_m2_vlm.html.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
from html import escape as esc_html
import json
import os
import re
import signal
import time

from PIL import Image
import torch
from transformers import AutoProcessor, Qwen2_5_VLForConditionalGeneration

stop_requested = False


def _handle_stop_signal(signum, frame):
    global stop_requested
    if stop_requested:
        print("\n[vlm-v2] Second interrupt received — exiting immediately.")
        os._exit(130)
    stop_requested = True
    print("\n[vlm-v2] Pause requested — finishing current batch and saving...")

MODEL_ID = "Qwen/Qwen2.5-VL-3B-Instruct"

ALLOWED_CATEGORIES = [
    "Sans Serif", "Serif", "Slab Serif", "Display", "Script",
    "Handwritten", "Monospace", "Blackletter", "Symbol & Icon",
]
ALLOWED_CATEGORIES_SET = set(ALLOWED_CATEGORIES)

ALLOWED_SUB_STYLES = [
    "Geometric", "Humanist", "Neo-Grotesque", "Transitional",
    "Didone", "Calligraphic", "Pixel", "Stencil", "Rounded",
]
ALLOWED_SUB_STYLES_SET = set(ALLOWED_SUB_STYLES)

ALLOWED_ARABIC_STYLES = [
    "naskh", "modern-sans", "kufi", "ruqah", "thuluth",
    "diwani", "nastaliq", "maghribi", "freehand", "display-arabic",
]
ALLOWED_ARABIC_STYLES_SET = set(ALLOWED_ARABIC_STYLES)

ALLOWED_TAGS = [
    "Body & Editorial", "Logo & Branding", "Headline & Poster", "UI & Minimal",
    "Luxury & Elegant", "Formal & Traditional", "Playful & Kids", "Rounded & Soft",
    "Retro & Vintage", "Tech & Futuristic", "Handcrafted & Organic", "Condensed & Compact",
    "Art Deco", "Brush & Marker", "Signature & Wedding", "Comic & Bubble",
    "Graffiti & Street", "Grunge & Distressed", "Horror & Dark", "Inline & Shaded",
    "Sports & College", "Western & Slab", "Decorative & Fantasy", "Typewriter & Code",
]
ALLOWED_TAGS_SET = set(ALLOWED_TAGS)

ALLOWED_CATEGORIES_MAP = {c.lower(): c for c in ALLOWED_CATEGORIES}
ALLOWED_CATEGORIES_MAP.update({
    "sans": "Sans Serif",
    "sans-serif": "Sans Serif",
    "slab": "Slab Serif",
    "slab-serif": "Slab Serif",
    "mono": "Monospace",
    "code": "Monospace",
    "handwriting": "Handwritten",
    "calligraphy": "Script",
    "symbols": "Symbol & Icon",
    "icon": "Symbol & Icon",
    "icons": "Symbol & Icon",
    "dingbat": "Symbol & Icon",
    "gothic": "Blackletter",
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
    "geometric": "kufi",
    "kufic": "kufi",
    "square kufi": "kufi",
    "naskhi": "naskh",
    "ruqaa": "ruqah",
    "ruq'ah": "ruqah",
    "riqaa": "ruqah",
    "riq'ah": "ruqah",
    "thulth": "thuluth",
    "sulus": "thuluth",
    "divani": "diwani",
    "farsi": "nastaliq",
    "persian": "nastaliq",
    "maghrebi": "maghribi",
    "handwritten": "freehand",
    "handwriting": "freehand",
    "brush": "freehand",
    "casual": "freehand",
    "freehand & brush": "freehand",
    "display": "display-arabic",
    "display arabic": "display-arabic",
    "display_arabic": "display-arabic",
    "display & poster": "display-arabic",
    "poster": "display-arabic",
    "headline": "display-arabic",
    "decorative": "display-arabic",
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
})

ALLOWED_TAGS_MAP = {t.lower(): t for t in ALLOWED_TAGS}

TAG_GROUPS_TEXT = """Allowed tags (pick 1 to 3 exact strings that genuinely match the visible letterforms — vary tags across styles):
- Clean & Screen: "UI & Minimal" (clean app/screen/geometric/grotesque sans), "Logo & Branding" (distinctive clean wordmark/branding), "Condensed & Compact" (narrow/tall proportions), "Body & Editorial" (ONLY classic book/magazine serifs & long-form humanist reading faces — NOT UI sans, monospace, script, or display)
- Tone & Era: "Formal & Traditional" (classical/serious/institutional), "Luxury & Elegant" (high-contrast refined fashion), "Retro & Vintage" (old-school/nostalgic), "Art Deco" (1920s geometric stepped lines), "Tech & Futuristic" (sci-fi/digital/pixel/angular), "Sports & College" (athletic block/slab jersey), "Western & Slab" (ONLY cowboy/Tuscan spurred slab serifs!)
- Soft & Playful: "Rounded & Soft" (smooth rounded corners/terminals), "Playful & Kids" (bouncy/cheerful/casual), "Comic & Bubble" (balloon/cartoon/comic-book), "Signature & Wedding" (flowing thin cursive signature/invitation)
- Expressive & Textured: "Headline & Poster" (bold heavy title impact), "Handcrafted & Organic" (natural/imperfect handmade), "Brush & Marker" (visible ink brush/felt-tip strokes), "Graffiti & Street" (urban tag/spray/street style), "Grunge & Distressed" (rough/worn/scratched texture), "Horror & Dark" (spooky/dripping/sharp eerie), "Inline & Shaded" (hollow/outlined/3D drop-shadow), "Decorative & Fantasy" (ONLY ornate/patterned/fairy-tale embellishments — NEVER plain Arabic or clean bold fonts!), "Typewriter & Code" (monospaced/typewriter/terminal)"""

SYSTEM_PROMPT_ARABIC = f"""You are a senior Arabic and Latin typography classifier.
Inspect the rendered font specimen image carefully and respond with a single valid JSON object ONLY (no markdown, no explanation).

Allowed categories (pick 1, or 2 only if hybrid):
["Sans Serif","Serif","Slab Serif","Display","Script","Handwritten","Monospace","Blackletter","Symbol & Icon"]

Allowed subStyle (pick 1 or null):
["Geometric","Humanist","Neo-Grotesque","Transitional","Didone","Calligraphic","Pixel","Stencil","Rounded"]

REQUIRED arabicStyles (pick 1 or 2 exact slugs — NEVER leave empty []):
- "modern-sans": clean uniform contemporary Arabic UI/branding sans (like Cairo, Alexandria, Tajawal, Almarai, Mada, IBM Plex Arabic)
- "naskh": traditional classical book/editorial Arabic hand with subtle pen contrast (like Amiri, Noto Naskh, Scheherazade)
- "kufi": squared, rectilinear, angular architectural Arabic with strong horizontal baseline (like Noto Kufi, Reem Kufi)
- "ruqah": compact slightly sloped everyday Arabic handwriting with short verticals (like Aref Ruqaa)
- "thuluth": tall formal monumental classical Arabic calligraphy with deep sweeping curves
- "diwani": ornate, tightly intertwined flowing Ottoman ceremonial calligraphy
- "nastaliq": strongly sloping/cascading Persian/Urdu calligraphy stepping down right-to-left
- "maghribi": North African/Andalusian hand with sweeping rounded sub-baseline bowls
- "freehand": playful, casual, brush, marker, or hand-drawn Arabic (like Marhey, Lemonada)
- "display-arabic": heavy blocky, stencil, pixel, retro, or advertising poster Arabic (like Badeen Display, Lalezar)

{TAG_GROUPS_TEXT}

CRITICAL RULES:
- For clean modern Arabic sans fonts (uniform strokes, open counters), choose "modern-sans" (NOT "naskh") and tags like "UI & Minimal", "Logo & Branding", or "Body & Editorial".
- Do NOT tag normal Arabic text as "Decorative & Fantasy". Reserve "Decorative & Fantasy" strictly for heavily ornamented, patterned, or fantasy letterforms.
- Do NOT use "Western & Slab" unless the glyphs literally have cowboy/Tuscan spurs.

Output JSON schema example:
{{"categories":["Sans Serif"],"subStyle":"Geometric","arabicStyles":["modern-sans"],"tags":["UI & Minimal","Logo & Branding"],"confidence":0.85}}"""

SYSTEM_PROMPT_LATIN = f"""You are a senior Latin typography classifier.
Inspect the rendered font specimen image carefully and respond with a single valid JSON object ONLY (no markdown, no explanation).

Allowed categories (pick 1, or 2 only if hybrid):
["Sans Serif","Serif","Slab Serif","Display","Script","Handwritten","Monospace","Blackletter","Symbol & Icon"]

Allowed subStyle (pick 1 or null):
["Geometric","Humanist","Neo-Grotesque","Transitional","Didone","Calligraphic","Pixel","Stencil","Rounded"]

{TAG_GROUPS_TEXT}

CRITICAL RULES:
- Do NOT default to "Body & Editorial". Reserve "Body & Editorial" strictly for classic book/editorial serifs and humanist text faces.
- For clean modern/geometric/grotesque sans fonts (e.g., Inter, Roboto, Montserrat, Google Sans), pick "UI & Minimal", "Logo & Branding", or "Headline & Poster" instead of "Body & Editorial".
- For Monospace fonts, ALWAYS include "Typewriter & Code" (and never "Body & Editorial").
- For Script or Handwritten fonts, pick from "Signature & Wedding", "Handcrafted & Organic", "Brush & Marker", "Playful & Kids", or "Luxury & Elegant" (never "Body & Editorial").
- For bold/heavy Display, Blackletter, or stylistic fonts, pick specific mood tags like "Headline & Poster", "Retro & Vintage", "Horror & Dark", "Graffiti & Street", "Grunge & Distressed", "Art Deco", "Tech & Futuristic", or "Condensed & Compact".
- Reserve "Decorative & Fantasy" strictly for heavily ornamented, patterned, or fantasy letterforms — NOT plain bold or clean display fonts.
- Do NOT use "Western & Slab" unless the glyphs literally have cowboy/Tuscan spurs.

Output JSON schema example:
{{"categories":["Sans Serif"],"subStyle":"Geometric","tags":["UI & Minimal","Logo & Branding"],"confidence":0.85}}"""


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


def infer_fallback_arabic_style(cats, sub_style, item):
    cat_set = set(cats or [])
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
    if "maghribi" in fam:
        return "maghribi"
    if "naskh" in fam:
        return "naskh"
    if "Display" in cat_set:
        return "display-arabic"
    if "Handwritten" in cat_set or "Script" in cat_set:
        return "freehand"
    if "Serif" in cat_set and sub_style != "Geometric":
        return "naskh"
    return "modern-sans"


def get_system_prompt(is_arabic):
    return SYSTEM_PROMPT_ARABIC if is_arabic else SYSTEM_PROMPT_LATIN


def build_user_prompt(item, force_arabic=False):
    vw = item.get("visualWeight")
    cr = item.get("contrastRatio")
    wr = item.get("widthRatio")
    base = (
        f'Font name: "{item.get("family", "")}"\n'
        f'Script hint: {item.get("scriptHint", "Latin only")}\n'
        f"Geometry hints: visualWeight={vw if vw is not None else 'null'}, "
        f"contrastRatio={cr if cr is not None else 'null'}, "
        f"widthRatio={wr if wr is not None else 'null'}\n"
    )
    if force_arabic:
        base += (
            'IMPORTANT: This font supports Arabic script. You MUST include 1 or 2 exact slugs in "arabicStyles" '
            'from ["modern-sans","naskh","kufi","ruqah","thuluth","diwani","nastaliq","maghribi","freehand","display-arabic"]. '
            "Do NOT leave arabicStyles empty. Return JSON only."
        )
    else:
        base += "Classify the typeface shown in this specimen image. Return JSON only."
    return base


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
    for raw_c in (parsed.get("categories") or []):
        ck = ALLOWED_CATEGORIES_MAP.get(str(raw_c or "").strip().lower())
        if ck and ck not in cats:
            cats.append(ck)
        if len(cats) >= 2:
            break

    raw_sub = str(parsed.get("subStyle") or "").strip().lower()
    sub = ALLOWED_SUB_STYLES_MAP.get(raw_sub) if raw_sub and raw_sub != "null" else None

    ar_styles = []
    if is_arabic:
        for raw_a in (parsed.get("arabicStyles") or []):
            ak = normalize_arabic_style_token(raw_a)
            if ak and ak not in ar_styles:
                ar_styles.append(ak)
            if len(ar_styles) >= 2:
                break

    tags = []
    for raw_t in (parsed.get("tags") or []):
        tk = ALLOWED_TAGS_MAP.get(str(raw_t or "").strip().lower())
        if tk and tk not in tags:
            tags.append(tk)
        if len(tags) >= 4:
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
        "tags": tags,
        "confidence": conf,
    }, valid


def infer_one(model, processor, img, item, deterministic=True, max_new_tokens=150, force_arabic=False):
    is_ar = bool(item.get("isArabic"))
    messages = [
        {"role": "system", "content": [{"type": "text", "text": get_system_prompt(is_ar)}]},
        {
            "role": "user",
            "content": [
                {"type": "image"},
                {"type": "text", "text": build_user_prompt(item, force_arabic=force_arabic)},
            ],
        },
    ]
    prompt = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = processor(text=[prompt], images=[img], padding=True, return_tensors="pt").to(model.device)

    gen_kwargs = {
        "max_new_tokens": max_new_tokens,
        "do_sample": not deterministic,
    }
    if not deterministic:
        gen_kwargs["temperature"] = 0.2
        gen_kwargs["top_p"] = 0.9

    with torch.inference_mode():
        out_ids = model.generate(**inputs, **gen_kwargs)

    in_len = inputs["input_ids"].shape[1]
    trimmed = out_ids[:, in_len:]
    text = processor.batch_decode(trimmed, skip_special_tokens=True, clean_up_tokenization_spaces=False)[0]
    return text


def infer_batch(model, processor, imgs, items, max_new_tokens=128):
    if len(imgs) == 1:
        return [infer_one(model, processor, imgs[0], items[0], deterministic=True, max_new_tokens=max_new_tokens)]
    # Split mixed Arabic/Latin batches so each sub-batch gets its dedicated system prompt
    ar_idxs = [i for i, it in enumerate(items) if bool(it.get("isArabic"))]
    lat_idxs = [i for i, it in enumerate(items) if not bool(it.get("isArabic"))]
    if ar_idxs and lat_idxs:
        out = [None] * len(items)
        for grp in (ar_idxs, lat_idxs):
            grp_imgs = [imgs[i] for i in grp]
            grp_items = [items[i] for i in grp]
            grp_outs = infer_batch(model, processor, grp_imgs, grp_items, max_new_tokens=max_new_tokens)
            for i, txt in zip(grp, grp_outs):
                out[i] = txt
        return out

    is_ar = bool(items[0].get("isArabic"))
    sys_prompt = get_system_prompt(is_ar)
    prompts = []
    for item in items:
        messages = [
            {"role": "system", "content": [{"type": "text", "text": sys_prompt}]},
            {
                "role": "user",
                "content": [
                    {"type": "image"},
                    {"type": "text", "text": build_user_prompt(item)},
                ],
            },
        ]
        prompts.append(processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True))
    inputs = processor(text=prompts, images=imgs, padding=True, return_tensors="pt").to(model.device)
    with torch.inference_mode():
        out_ids = model.generate(**inputs, max_new_tokens=max_new_tokens, do_sample=False)
    in_len = inputs["input_ids"].shape[1]
    trimmed = out_ids[:, in_len:]
    return processor.batch_decode(trimmed, skip_special_tokens=True, clean_up_tokenization_spaces=False)


def print_health_summary(records):
    if not records:
        return
    ar_recs = [r for r in records if r.get("isArabic")]
    ar_empty = sum(1 for r in ar_recs if not (r.get("arabicStyles") or []))
    ar_pct = round((ar_empty / len(ar_recs)) * 100.0, 1) if ar_recs else 0.0
    ar_counts = Counter(a for r in ar_recs for a in (r.get("arabicStyles") or []))
    tag_counts = Counter(t for r in records for t in (r.get("tags") or []))
    top_tags = []
    collapse_warn = []
    for tag, cnt in tag_counts.most_common(6):
        pct = round((cnt / len(records)) * 100.0, 1)
        top_tags.append(f"{tag}:{pct}%")
        if len(records) >= 20 and pct > 65.0:
            collapse_warn.append(f"{tag}={pct}%")
    print(
        f"[vlm-v2][HEALTH] n={len(records)} | arEmpty={ar_empty}/{len(ar_recs)} ({ar_pct}%) | "
        f"arStyles={dict(ar_counts)} | topTags={', '.join(top_tags)}"
    )
    if collapse_warn:
        print(f"[vlm-v2][HEALTH][WARN] tag collapse detected: {', '.join(collapse_warn)}")


def is_model_cached(model_id):
    try:
        AutoProcessor.from_pretrained(model_id, local_files_only=True)
        Qwen2_5_VLForConditionalGeneration.from_pretrained(model_id, local_files_only=True)
        return True
    except Exception:
        return False


def sample_review_records(records, max_cards=200):
    if len(records) <= max_cards:
        return records
    ar = [r for r in records if r.get("isArabic")]
    lat = [r for r in records if not r.get("isArabic")]
    ar_cap = min(len(ar), max_cards // 2)
    lat_cap = min(len(lat), max_cards - ar_cap)
    if ar_cap + lat_cap < max_cards:
        ar_cap = min(len(ar), max_cards - lat_cap)

    def _even_pick(lst, n):
        if n <= 0 or not lst:
            return []
        if len(lst) <= n:
            return lst
        step = len(lst) / float(n)
        return [lst[min(len(lst) - 1, int(i * step))] for i in range(n)]

    return _even_pick(ar, ar_cap) + _even_pick(lat, lat_cap)


def generate_review_html(records, manifest_by_cid, out_html_path, stats):
    os.makedirs(os.path.dirname(out_html_path), exist_ok=True)
    html_dir = os.path.dirname(out_html_path)
    shown = sample_review_records(records, max_cards=200)

    cards = []
    for rec in shown:
        cid = rec["canonicalId"]
        m = manifest_by_cid.get(cid, {})
        abs_img = m.get("absSpecimenPath") or os.path.abspath(rec.get("specimenPath", ""))
        rel_img = os.path.relpath(abs_img, html_dir).replace("\\", "/") if abs_img else ""
        cats = ", ".join(rec.get("categories") or []) or "—"
        sub = rec.get("subStyle") or "—"
        ars = ", ".join(rec.get("arabicStyles") or []) or ("(non-Arabic)" if not rec.get("isArabic") else "—")
        tags = ", ".join(rec.get("tags") or []) or "—"
        conf = rec.get("confidence", 0.0)
        cards.append(
            f'<div class="card">'
            f'<div class="img-wrap"><img src="{esc_html(rel_img)}" loading="lazy" alt="{esc_html(cid)}" /></div>'
            f'<div class="meta">'
            f'<div class="title">{esc_html(m.get("family", cid))} <span class="badge">{esc_html(m.get("scriptHint", ""))}</span></div>'
            f'<div class="row"><b>Cat:</b> {esc_html(cats)} · <b>Sub:</b> {esc_html(sub)}</div>'
            f'<div class="row"><b>Arabic:</b> {esc_html(ars)}</div>'
            f'<div class="row"><b>Tags:</b> {esc_html(tags)}</div>'
            f'<div class="row"><b>Conf:</b> {conf:.2f}</div>'
            f"</div></div>"
        )

    html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Phase M2 — Qwen2.5-VL-3B-Instruct Pilot Review</title>
<style>
  body {{ margin:0; padding:28px 32px 64px; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:#fafafa; color:#141414; font-size:13px; }}
  h1 {{ margin:0 0 6px; font-size:22px; }}
  .lead {{ color:#666; margin:0 0 18px; }}
  .stats {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:10px; margin-bottom:20px; }}
  .stat {{ background:#fff; border:1px solid #e4e4e4; border-radius:8px; padding:10px 12px; }}
  .stat .k {{ font-size:11px; color:#666; text-transform:uppercase; }}
  .stat .v {{ font-size:18px; font-weight:700; margin-top:2px; }}
  .cards {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(340px,1fr)); gap:14px; }}
  .card {{ background:#fff; border:1px solid #e4e4e4; border-radius:8px; overflow:hidden; display:flex; flex-direction:column; }}
  .img-wrap {{ background:#fff; border-bottom:1px solid #e4e4e4; padding:8px; display:flex; align-items:center; justify-content:center; }}
  .img-wrap img {{ width:100%; height:auto; display:block; }}
  .meta {{ padding:10px 12px; display:flex; flex-direction:column; gap:4px; }}
  .title {{ font-weight:700; font-size:14px; display:flex; justify-content:space-between; gap:8px; }}
  .badge {{ font-size:10px; background:#efefef; padding:2px 6px; border-radius:4px; font-weight:600; }}
  .row {{ font-size:12px; color:#333; }}
</style>
</head>
<body>
  <h1>Phase M2 — Qwen2.5-VL-3B-Instruct (bf16) Review</h1>
  <p class="lead">Model: <code>{MODEL_ID}</code> · Showing {len(shown)} / {len(records)} cards · Generated {esc_html(datetime.now(timezone.utc).isoformat())}</p>
  <div class="stats">
    <div class="stat"><div class="k">Classified</div><div class="v">{stats['classified']} / {stats['total']}</div></div>
    <div class="stat"><div class="k">JSON Valid (1st Try)</div><div class="v">{stats['firstTryPct']}%</div></div>
    <div class="stat"><div class="k">JSON Valid (Final)</div><div class="v">{stats['finalValidPct']}%</div></div>
    <div class="stat"><div class="k">Throughput</div><div class="v">{stats['fontsPerSec']} /s</div></div>
    <div class="stat"><div class="k">Peak VRAM</div><div class="v">{stats['peakVramGb']} GB</div></div>
    <div class="stat"><div class="k">Est. 5.6k ETA</div><div class="v">{esc_html(stats['eta5600'])}</div></div>
  </div>
  <div class="cards">{''.join(cards)}</div>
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
    parser.add_argument("--output", required=True)
    parser.add_argument("--review-html", default="docs/metadata/review_m2_vlm.html")
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--pause-file", default=os.path.join("catalog-builder", "cache", "PAUSE_M2"))
    parser.add_argument("--seed-from", default="")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--allow-download", action="store_true")
    parser.add_argument("--check-cache-only", action="store_true")
    args = parser.parse_args()

    if args.check_cache_only:
        cached = is_model_cached(MODEL_ID)
        print(json.dumps({"model": MODEL_ID, "cached": cached}))
        return

    with open(args.manifest, "r", encoding="utf-8") as fp:
        manifest = json.load(fp)
    manifest_by_cid = {m["canonicalId"]: m for m in manifest}

    # Seed --output from pilot JSONL if --output doesn't exist yet
    if not os.path.isfile(args.output) and args.seed_from and os.path.isfile(args.seed_from):
        os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
        seeded = 0
        with open(args.seed_from, "r", encoding="utf-8") as src_fp, open(args.output, "w", encoding="utf-8") as dst_fp:
            for line in src_fp:
                s = line.strip()
                if not s:
                    continue
                try:
                    rec = json.loads(s)
                    if rec.get("canonicalId"):
                        dst_fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
                        seeded += 1
                except Exception:
                    pass
            dst_fp.flush()
            os.fsync(dst_fp.fileno())
        print(f"[vlm-v2] Seeded {seeded} pilot records from {args.seed_from} -> {args.output}")

    existing = {}
    if os.path.isfile(args.output):
        with open(args.output, "r", encoding="utf-8") as fp:
            for line in fp:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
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

    print(f"[vlm-v2] manifest={len(manifest)} | alreadyDone={len(existing)} | todo={len(todo)} | batchSize={max(1, args.batch_size)}")

    if not todo:
        all_recs = [existing[m["canonicalId"]] for m in manifest if m["canonicalId"] in existing]
        stats = {
            "total": len(manifest),
            "classified": len(all_recs),
            "firstTryPct": 100.0,
            "finalValidPct": 100.0,
            "fontsPerSec": 0.0,
            "peakVramGb": 0.0,
            "eta5600": "done",
        }
        generate_review_html(all_recs, manifest_by_cid, args.review_html, stats)
        print(json.dumps({"stats": stats, "output": args.output, "reviewHtml": args.review_html}, indent=2))
        return

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA GPU not available")

    local_only = not args.allow_download
    processor = AutoProcessor.from_pretrained(
        MODEL_ID,
        local_files_only=local_only,
        min_pixels=128 * 28 * 28,
        max_pixels=300 * 28 * 28,
    )
    processor.tokenizer.padding_side = "left"
    model = Qwen2_5_VLForConditionalGeneration.from_pretrained(
        MODEL_ID,
        torch_dtype=torch.bfloat16,
        device_map="auto",
        local_files_only=local_only,
    )
    model.eval()
    torch.cuda.reset_peak_memory_stats()

    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    t0 = time.time()
    first_try_ok = 0
    final_ok = 0
    processed = 0
    paused = False
    batch_size = max(1, int(args.batch_size))
    idx = 0
    total_target = len(manifest)

    with open(args.output, "a", encoding="utf-8") as out_fp:
        while idx < len(todo):
            if stop_requested or (args.pause_file and os.path.exists(args.pause_file)):
                paused = True
                break

            batch_items = todo[idx:idx + batch_size]
            batch_imgs = [Image.open(it.get("absSpecimenPath") or it.get("specimenPath")).convert("RGB") for it in batch_items]

            try:
                raw_outputs = infer_batch(model, processor, batch_imgs, batch_items, max_new_tokens=128)
            except torch.cuda.OutOfMemoryError:
                torch.cuda.empty_cache()
                if batch_size > 1:
                    print(f"[vlm-v2] CUDA OOM at batch_size={batch_size}; reducing batch_size to 1 and retrying.")
                    batch_size = 1
                    continue
                raise

            for item, img, raw1 in zip(batch_items, batch_imgs, raw_outputs):
                cid = item["canonicalId"]
                is_ar = bool(item.get("isArabic"))
                validated = None
                valid = False
                try:
                    parsed1 = strip_and_parse_json(raw1)
                    validated, valid = validate_prediction(parsed1, is_ar)
                except Exception:
                    valid = False

                if valid:
                    first_try_ok += 1
                else:
                    try:
                        need_ar = is_ar and (not validated or not validated.get("arabicStyles"))
                        raw2 = infer_one(
                            model, processor, img, item,
                            deterministic=True, max_new_tokens=150, force_arabic=need_ar,
                        )
                        parsed2 = strip_and_parse_json(raw2)
                        validated2, valid2 = validate_prediction(parsed2, is_ar)
                        if validated2:
                            validated = validated2
                            valid = valid2
                    except Exception:
                        valid = False

                if valid and validated:
                    final_ok += 1
                elif not validated:
                    fb_ar = infer_fallback_arabic_style(["Display"], None, item) if is_ar else None
                    validated = {
                        "categories": ["Display"],
                        "subStyle": None,
                        "arabicStyles": [fb_ar] if is_ar else [],
                        "tags": [],
                        "confidence": 0.25,
                    }
                elif is_ar and not validated.get("arabicStyles"):
                    fb_ar = infer_fallback_arabic_style(validated.get("categories"), validated.get("subStyle"), item)
                    validated["arabicStyles"] = [fb_ar]
                    validated["confidence"] = round(min(float(validated.get("confidence", 0.5)), 0.45), 3)

                rec = {
                    "canonicalId": cid,
                    "isArabic": is_ar,
                    "categories": validated["categories"],
                    "subStyle": validated["subStyle"],
                    "arabicStyles": validated["arabicStyles"],
                    "tags": validated["tags"],
                    "confidence": validated["confidence"],
                    "model": MODEL_ID,
                    "specimenPath": item.get("specimenPath", ""),
                    "ts": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                }
                out_fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
                existing[cid] = rec
                processed += 1

            out_fp.flush()
            os.fsync(out_fp.fileno())
            idx += len(batch_items)

            if processed % 10 == 0 or idx >= len(todo) or len(batch_items) >= 4:
                elapsed = max(0.01, time.time() - t0)
                fps = processed / elapsed
                rem = max(0, len(todo) - idx)
                eta_min = (rem / fps) / 60.0 if fps > 0 else 0.0
                print(
                    f"[vlm-v2] {len(existing)}/{total_target} "
                    f"(session {processed}/{len(todo)}, {fps:.2f} fonts/s, ETA ~{eta_min:.1f} min)"
                )
            if processed > 0 and (processed // 100) != ((processed - len(batch_items)) // 100):
                print_health_summary([existing[m["canonicalId"]] for m in manifest if m["canonicalId"] in existing])

    elapsed = max(0.01, time.time() - t0)
    fps = processed / elapsed if processed > 0 else 0.0
    peak_vram_gb = round(torch.cuda.max_memory_allocated() / (1024 ** 3), 2)
    eta_sec = (5619.0 / fps) if fps > 0 else 0.0
    eta_min = round(eta_sec / 60.0, 1)

    all_recs = [existing[m["canonicalId"]] for m in manifest if m["canonicalId"] in existing]
    stats = {
        "total": len(manifest),
        "classified": len(all_recs),
        "firstTryPct": round((first_try_ok / max(1, processed)) * 100.0, 1) if processed else 100.0,
        "finalValidPct": round((final_ok / max(1, processed)) * 100.0, 1) if processed else 100.0,
        "fontsPerSec": round(fps, 2),
        "peakVramGb": peak_vram_gb,
        "eta5600": f"~{eta_min} min" if fps > 0 else "n/a",
    }
    generate_review_html(all_recs, manifest_by_cid, args.review_html, stats)
    print_health_summary(all_recs)
    if paused:
        print(f"[vlm-v2] PAUSED cleanly — saved {len(all_recs)} / {len(manifest)} fonts to {args.output}. Safe to resume anytime.")
    print(json.dumps({"paused": paused, "stats": stats, "output": args.output, "reviewHtml": args.review_html}, indent=2))


if __name__ == "__main__":
    main()
