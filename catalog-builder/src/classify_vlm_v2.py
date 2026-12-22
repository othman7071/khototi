#!/usr/bin/env python3
"""
Phase M2 — Local VLM Typography Classifier (Qwen2.5-VL-3B-Instruct, torch.bfloat16).

Reads rendered Electron/HarfBuzz specimen PNGs from a manifest JSON,
classifies each typeface using the exact Section 7 prompt & closed taxonomy,
appends resumable JSONL records (Section 6.2), and generates docs/metadata/review_m2_vlm.html.
"""
import argparse
from datetime import datetime, timezone
from html import escape as esc_html
import json
import os
import re
import time

from PIL import Image
import torch
from transformers import AutoProcessor, Qwen2_5_VLForConditionalGeneration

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
    "Luxury & Elegant", "Playful & Kids", "Tech & Futuristic", "Retro & Vintage",
    "Rounded & Soft", "Formal & Traditional", "Handcrafted & Organic", "Condensed & Compact",
]
ALLOWED_TAGS_SET = set(ALLOWED_TAGS)

SYSTEM_PROMPT = """You are a professional Arabic and Latin typography classifier.
Inspect the rendered font specimen image carefully and classify ONLY using the exact allowed values below.
Respond with a single valid JSON object and NO markdown, NO explanation, and NO extra text.

Allowed categories (pick 1, or 2 only if clearly hybrid):
["Sans Serif","Serif","Slab Serif","Display","Script","Handwritten","Monospace","Blackletter","Symbol & Icon"]

Allowed subStyle (pick 1 or null):
["Geometric","Humanist","Neo-Grotesque","Transitional","Didone","Calligraphic","Pixel","Stencil","Rounded"]

Allowed arabicStyles (ONLY if Arabic script is shown in the specimen; pick 1 or 2; otherwise []):
- "naskh": traditional balanced book/editorial Arabic hand
- "modern-sans": clean modern geometric/UI Arabic sans (e.g., Cairo, Tajawal, IBM Plex Arabic)
- "kufi": geometric, squared, architectural Arabic with strong horizontal baseline
- "ruqah": compact slightly sloped everyday Arabic handwriting with short verticals
- "thuluth": tall formal monumental classical Arabic calligraphy with deep curves
- "diwani": ornate, tightly intertwined flowing ceremonial calligraphy
- "nastaliq": diagonally cascading/sloping Persian/Urdu calligraphy
- "maghribi": North African/Andalusian hand with sweeping rounded sub-baseline bowls
- "freehand": casual brush/marker/ink handwritten Arabic
- "display-arabic": heavy advertising, decorative, stencil, pixel, or experimental Arabic display

Allowed tags (pick 1 to 3 exact strings):
["Body & Editorial","Logo & Branding","Headline & Poster","UI & Minimal","Luxury & Elegant","Playful & Kids","Tech & Futuristic","Retro & Vintage","Rounded & Soft","Formal & Traditional","Handcrafted & Organic","Condensed & Compact"]

Output JSON schema:
{"categories":[""],"subStyle":null,"arabicStyles":[],"tags":[""],"confidence":0.0}"""


def build_user_prompt(item):
    vw = item.get("visualWeight")
    cr = item.get("contrastRatio")
    wr = item.get("widthRatio")
    return (
        f'Font name: "{item.get("family", "")}"\n'
        f'Script hint: {item.get("scriptHint", "Latin only")} (Arabic + Latin / Arabic only / Latin only)\n'
        f"Geometry hints: visualWeight={vw if vw is not None else 'null'}, "
        f"contrastRatio={cr if cr is not None else 'null'}, "
        f"widthRatio={wr if wr is not None else 'null'}\n"
        f"Classify the typeface shown in this specimen image. Return JSON only."
    )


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

    cats = [c for c in (parsed.get("categories") or []) if c in ALLOWED_CATEGORIES_SET][:2]
    sub = parsed.get("subStyle")
    if sub not in ALLOWED_SUB_STYLES_SET:
        sub = None

    ar_styles = []
    if is_arabic:
        ar_styles = [a for a in (parsed.get("arabicStyles") or []) if a in ALLOWED_ARABIC_STYLES_SET][:2]

    tags = [t for t in (parsed.get("tags") or []) if t in ALLOWED_TAGS_SET][:3]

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


def infer_one(model, processor, img, item, deterministic=False):
    messages = [
        {"role": "system", "content": [{"type": "text", "text": SYSTEM_PROMPT}]},
        {
            "role": "user",
            "content": [
                {"type": "image"},
                {"type": "text", "text": build_user_prompt(item)},
            ],
        },
    ]
    prompt = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = processor(text=[prompt], images=[img], padding=True, return_tensors="pt").to(model.device)

    gen_kwargs = {
        "max_new_tokens": 180,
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


def is_model_cached(model_id):
    try:
        AutoProcessor.from_pretrained(model_id, local_files_only=True)
        Qwen2_5_VLForConditionalGeneration.from_pretrained(model_id, local_files_only=True)
        return True
    except Exception:
        return False


def generate_review_html(records, manifest_by_cid, out_html_path, stats):
    os.makedirs(os.path.dirname(out_html_path), exist_ok=True)
    html_dir = os.path.dirname(out_html_path)

    cards = []
    for rec in records:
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
  <p class="lead">Model: <code>{MODEL_ID}</code> · Generated {esc_html(datetime.now(timezone.utc).isoformat())}</p>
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
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--review-html", default="docs/metadata/review_m2_vlm.html")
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
    print(f"[vlm-v2] manifest={len(manifest)} | alreadyDone={len(existing)} | todo={len(todo)}")

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA GPU not available")

    local_only = not args.allow_download
    processor = AutoProcessor.from_pretrained(MODEL_ID, local_files_only=local_only)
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

    with open(args.output, "a", encoding="utf-8") as out_fp:
        for item in todo:
            cid = item["canonicalId"]
            img_path = item.get("absSpecimenPath") or item.get("specimenPath")
            is_ar = bool(item.get("isArabic"))
            img = Image.open(img_path).convert("RGB")

            validated = None
            valid = False
            try:
                raw1 = infer_one(model, processor, img, item, deterministic=False)
                parsed1 = strip_and_parse_json(raw1)
                validated, valid = validate_prediction(parsed1, is_ar)
            except Exception:
                valid = False

            if valid:
                first_try_ok += 1
            else:
                try:
                    raw2 = infer_one(model, processor, img, item, deterministic=True)
                    parsed2 = strip_and_parse_json(raw2)
                    validated, valid = validate_prediction(parsed2, is_ar)
                except Exception:
                    valid = False

            if valid and validated:
                final_ok += 1
            elif not validated:
                validated = {
                    "categories": ["Display"],
                    "subStyle": None,
                    "arabicStyles": ["display-arabic"] if is_ar else [],
                    "tags": [],
                    "confidence": 0.0,
                }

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
            out_fp.flush()
            existing[cid] = rec
            processed += 1
            if processed % 10 == 0 or processed == len(todo):
                elapsed = max(0.01, time.time() - t0)
                print(f"[vlm-v2] {processed}/{len(todo)} ({processed / elapsed:.2f} fonts/s)")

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
    print(json.dumps({"stats": stats, "output": args.output, "reviewHtml": args.review_html}, indent=2))


if __name__ == "__main__":
    main()
