#!/usr/bin/env python3
"""
Inspects all .ttf/.otf font files inside an unpacked directory, builds a full
weightManifest[], selects up to 3 representative weights (Light, Regular, Bold),
and writes subsetted .woff2 previews to out_dir.

Usage:
  python inspect_and_subset.py <unpacked_dir> <out_previews_dir> <canonical_id>
"""
import json
import os
import sys
from fontTools.ttLib import TTFont
from fontTools import subset

ARABIC_RANGE = set(range(0x0621, 0x064B))
PREVIEW_UNICODES = (
    list(range(0x0020, 0x007F))  # Basic Latin + ASCII punctuation/digits
    + list(range(0x00A0, 0x0100))  # Latin-1 supplement
    + list(range(0x0600, 0x06FF))  # Arabic + Arabic-Indic digits + diacritics
    + list(range(0xFB50, 0xFDFF))  # Arabic Presentation Forms-A
    + list(range(0xFE70, 0xFEFF))  # Arabic Presentation Forms-B
    + [0x200C, 0x200D, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D]
)


def inspect_face(path):
    tt = TTFont(path, lazy=True)
    name_tbl = tt["name"] if "name" in tt else None
    family = ""
    subfamily = "Regular"
    if name_tbl:
        family = (
            name_tbl.getDebugName(16)
            or name_tbl.getDebugName(1)
            or ""
        ).strip()
        subfamily = (
            name_tbl.getDebugName(17)
            or name_tbl.getDebugName(2)
            or "Regular"
        ).strip()

    weight = 400
    if "OS/2" in tt:
        weight = int(getattr(tt["OS/2"], "usWeightClass", 400) or 400)

    is_var = "fvar" in tt
    cmap = tt.getBestCmap() or {}
    ar_hits = sum(1 for cp in ARABIC_RANGE if cp in cmap)
    supports_arabic = ar_hits >= 15
    tt.close()
    return {
        "path": path,
        "family": family,
        "subfamily": subfamily,
        "weight": weight,
        "isVariable": is_var,
        "supportsArabic": supports_arabic,
        "glyphCount": len(cmap),
    }


def pick_core_three(faces):
    if not faces:
        return []
    # Prefer non-italic styles first when picking preview faces
    non_italic = [f for f in faces if "italic" not in f["subfamily"].lower() and "oblique" not in f["subfamily"].lower()]
    pool = non_italic if non_italic else faces
    pool = sorted(pool, key=lambda x: abs(x["weight"] - 400))

    picked = []
    used_paths = set()

    # 1. Regular (closest to 400)
    reg = pool[0]
    picked.append(("regular", reg))
    used_paths.add(reg["path"])

    # 2. Light (lowest <= 350)
    lights = [f for f in pool if f["weight"] <= 350 and f["path"] not in used_paths]
    if lights:
        lt = sorted(lights, key=lambda x: abs(x["weight"] - 300))[0]
        picked.append(("light", lt))
        used_paths.add(lt["path"])

    # 3. Bold (closest to 700, >= 600)
    bolds = [f for f in pool if f["weight"] >= 600 and f["path"] not in used_paths]
    if bolds:
        bd = sorted(bolds, key=lambda x: abs(x["weight"] - 700))[0]
        picked.append(("bold", bd))
        used_paths.add(bd["path"])

    return picked


def subset_to_woff2(src_path, dest_path):
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = ["*"]
    opts.name_IDs = [1, 2, 4, 6, 16, 17]
    opts.drop_tables += ["DSIG"]
    font = subset.load_font(src_path, opts)
    subsetter = subset.Subsetter(opts)
    subsetter.populate(unicodes=PREVIEW_UNICODES)
    subsetter.subset(font)
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    tmp = dest_path + ".tmp"
    subset.save_font(font, tmp, opts)
    font.close()
    os.replace(tmp, dest_path)
    return os.path.getsize(dest_path)


def process_dir(unpacked_dir, out_dir, canonical_id):
    font_files = []
    for root, dirs, files in os.walk(unpacked_dir):
        dirs[:] = [d for d in dirs if d.lower() != "__macosx"]
        for fn in files:
            if fn.startswith("._"):
                continue
            if fn.lower().endswith((".ttf", ".otf")):
                font_files.append(os.path.join(root, fn))

    faces = []
    for fp in font_files:
        try:
            faces.append(inspect_face(fp))
        except Exception:
            pass

    if not faces:
        return {"ok": False, "error": "no valid fonts in archive", "filesFound": len(font_files)}

    picked = pick_core_three(faces)
    preview_map = {}
    for slot, f in picked:
        out_name = f"{canonical_id}-{f['weight']}-{slot}.woff2"
        out_path = os.path.join(out_dir, out_name)
        try:
            sz = subset_to_woff2(f["path"], out_path)
            preview_map[f["path"]] = {"file": out_name, "bytes": sz, "slot": slot}
        except Exception:
            pass

    weight_manifest = []
    seen_styles = set()
    for f in sorted(faces, key=lambda x: (x["weight"], x["subfamily"])):
        key = f"{f['subfamily']}::{f['weight']}"
        if key in seen_styles:
            continue
        seen_styles.add(key)
        pv = preview_map.get(f["path"])
        weight_manifest.append({
            "style": f["subfamily"],
            "weight": f["weight"],
            "previewWoff2": f"previews/{pv['file']}" if pv else None,
            "previewBytes": pv["bytes"] if pv else 0,
        })

    return {
        "ok": True,
        "stylesCount": len(weight_manifest),
        "isVariable": any(f["isVariable"] for f in faces),
        "supportsArabic": any(f["supportsArabic"] for f in faces),
        "detectedFamilies": sorted(set(f["family"] for f in faces if f["family"]))[:8],
        "previewsGenerated": len(preview_map),
        "weightManifest": weight_manifest,
    }


def main():
    if "--worker" in sys.argv:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                job = json.loads(line)
                res = process_dir(job["unpackedDir"], job["outDir"], job["canonicalId"])
            except Exception as exc:
                res = {"ok": False, "error": str(exc)}
            sys.stdout.write(json.dumps(res) + "\n")
            sys.stdout.flush()
        return 0

    if len(sys.argv) < 4:
        print(json.dumps({"ok": False, "error": "missing args"}))
        return 1

    print(json.dumps(process_dir(sys.argv[1], sys.argv[2], sys.argv[3])))
    return 0


if __name__ == "__main__":
    sys.exit(main())
