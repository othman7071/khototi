#!/usr/bin/env python3
"""
Persistent stdin/stdout JSON-lines worker that inspects downloaded font archives on E:
and extracts Adobe Fonts + MyFonts filtering attributes from OpenType tables:
  - weightMin / weightMax (OS/2.usWeightClass + fvar wght)
  - widthClass (1=Condensed, 2=Normal, 3=Extended via OS/2.usWidthClass)
  - xHeightBucket (1=Low, 2=Regular, 3=High via OS/2.sxHeight / sCapHeight)
  - contrastHint (1..3 via OS/2.sFamilyClass / Panose bProportion/bContrast if present)
  - hasItalic / hasBackslant / capsOnly / isColor
  - features[] (liga, dlig, smcp, calt, swsh, frac, onum, lnum, kern, ss)
  - supportsArabic / hasTashkeel / hasArabicNumerals
  - Optional: generates missing .woff2 previews (fixing Linux RAR5 / path issues cleanly on Windows)
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from fontTools.ttLib import TTFont
from fontTools import subset

SEVEN_ZIP_EXE = r"C:\Program Files\7-Zip\7z.exe"
FONT_MAGIC = (b"\x00\x01\x00\x00", b"OTTO", b"true", b"ttcf")
ARABIC_RANGE = set(range(0x0621, 0x064B))
TASHKEEL_CPS = (0x064E, 0x064F, 0x0650, 0x0651, 0x0652)
ARABIC_NUM_CPS = tuple(range(0x0660, 0x066A))
TRACKED_FEATURES = {"liga", "dlig", "smcp", "c2sc", "calt", "swsh", "cswh", "frac", "onum", "lnum", "kern"}
PREVIEW_UNICODES = (
    list(range(0x0020, 0x007F))
    + list(range(0x00A0, 0x0100))
    + list(range(0x0600, 0x06FF))
    + list(range(0xFB50, 0xFDFF))
    + list(range(0xFE70, 0xFEFF))
    + [0x200C, 0x200D, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D]
)


def collect_fonts(root_dir):
    out = []
    for r, dirs, files in os.walk(root_dir):
        dirs[:] = [d for d in dirs if d.lower() != "__macosx"]
        for fn in files:
            if not fn.startswith("._") and fn.lower().endswith((".ttf", ".otf")):
                out.append(os.path.join(r, fn))
    return out


def inspect_face_metrics(fp):
    tt = TTFont(fp, lazy=True)
    try:
        name_tbl = tt["name"] if "name" in tt else None
        subfamily = "Regular"
        if name_tbl:
            subfamily = (name_tbl.getDebugName(17) or name_tbl.getDebugName(2) or "Regular").strip()

        os2 = tt["OS/2"] if "OS/2" in tt else None
        post = tt["post"] if "post" in tt else None
        head = tt["head"] if "head" in tt else None

        weight = int(getattr(os2, "usWeightClass", 400) or 400) if os2 else 400
        w_min, w_max = weight, weight

        width_raw = int(getattr(os2, "usWidthClass", 5) or 5) if os2 else 5
        width_bucket = 1 if width_raw <= 3 else (3 if width_raw >= 7 else 2)

        is_var = "fvar" in tt
        if is_var:
            try:
                for ax in tt["fvar"].axes:
                    if ax.axisTag == "wght":
                        w_min = min(w_min, int(ax.minValue))
                        w_max = max(w_max, int(ax.maxValue))
            except Exception:
                pass

        # x-height bucket from OS/2 sxHeight / sCapHeight
        x_bucket = 0
        if os2:
            sx = int(getattr(os2, "sxHeight", 0) or 0)
            cap = int(getattr(os2, "sCapHeight", 0) or 0)
            if sx > 0 and cap > 0:
                ratio = sx / float(cap)
                x_bucket = 1 if ratio < 0.62 else (3 if ratio > 0.73 else 2)
            elif sx > 0 and head and getattr(head, "unitsPerEm", 0) > 0:
                ratio = sx / float(head.unitsPerEm)
                x_bucket = 1 if ratio < 0.44 else (3 if ratio > 0.53 else 2)

        # Contrast hint from Panose bContrast if populated (values 2..9 in OpenType PANOSE)
        contrast_bucket = 0
        if os2 and hasattr(os2, "panose"):
            bc = int(getattr(os2.panose, "bContrast", 0) or 0)
            if bc >= 2:
                contrast_bucket = 1 if bc <= 4 else (3 if bc >= 7 else 2)

        italic_angle = float(getattr(post, "italicAngle", 0.0) or 0.0) if post else 0.0
        has_italic = italic_angle < -1.0 or "italic" in subfamily.lower() or "oblique" in subfamily.lower()
        has_backslant = italic_angle > 1.0 or "backslant" in subfamily.lower()

        is_color = any(t in tt for t in ("COLR", "CPAL", "SVG ", "CBDT", "sbix"))

        cmap = tt.getBestCmap() or {}
        upper_cnt = sum(1 for cp in range(0x41, 0x5B) if cp in cmap)
        lower_cnt = sum(1 for cp in range(0x61, 0x7B) if cp in cmap)
        caps_only = upper_cnt >= 20 and lower_cnt == 0

        supports_arabic = sum(1 for cp in ARABIC_RANGE if cp in cmap) >= 15
        has_tashkeel = supports_arabic and all(cp in cmap for cp in TASHKEEL_CPS)
        has_arabic_num = supports_arabic and sum(1 for cp in ARABIC_NUM_CPS if cp in cmap) >= 8

        feats = set()
        for tbl_tag in ("GSUB", "GPOS"):
            if tbl_tag in tt:
                try:
                    fl = tt[tbl_tag].table.FeatureList
                    if fl and fl.FeatureRecord:
                        for rec in fl.FeatureRecord:
                            tag = rec.FeatureTag
                            if tag in TRACKED_FEATURES:
                                feats.add("smcp" if tag == "c2sc" else ("swsh" if tag == "cswh" else tag))
                            elif tag.startswith("ss") and len(tag) == 4 and tag[2:].isdigit():
                                feats.add("ss")
                except Exception:
                    pass

        return {
            "path": fp,
            "subfamily": subfamily,
            "weight": weight,
            "wMin": w_min,
            "wMax": w_max,
            "widthBucket": width_bucket,
            "xBucket": x_bucket,
            "contrastBucket": contrast_bucket,
            "isVariable": is_var,
            "hasItalic": has_italic,
            "hasBackslant": has_backslant,
            "isColor": is_color,
            "capsOnly": caps_only,
            "supportsArabic": supports_arabic,
            "hasTashkeel": has_tashkeel,
            "hasArabicNumerals": has_arabic_num,
            "features": sorted(feats),
        }
    finally:
        tt.close()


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


def safe_preview_slug(canonical_id):
    # Clamp long slugs to prevent Windows MAX_PATH ENOENT failures
    return canonical_id[:110] if len(canonical_id) > 110 else canonical_id


def handle_job(req):
    archive_path = req.get("archivePath", "")
    canonical_id = req.get("canonicalId", "")
    recover_dir = req.get("recoverDir", "")
    source = req.get("source", "")

    if not os.path.isfile(archive_path) or os.path.getsize(archive_path) < 256:
        return {"ok": False, "error": "missing_or_tiny"}

    tmp_dir = tempfile.mkdtemp(prefix="advmeta_")
    try:
        with open(archive_path, "rb") as fp:
            hdr = fp.read(4)
        if hdr in FONT_MAGIC:
            ext = ".otf" if hdr == b"OTTO" else ".ttf"
            shutil.copy2(archive_path, os.path.join(tmp_dir, f"{safe_preview_slug(canonical_id)}{ext}"))
        else:
            pws = ["dafontfile.org", ""] if "dafontfile" in source.lower() else ["", "dafontfile.org"]
            for pw in pws:
                cmd = [SEVEN_ZIP_EXE, "x", "-y", "-bd", f"-p{pw}", f"-o{tmp_dir}", archive_path]
                try:
                    subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
                except Exception:
                    continue
                if collect_fonts(tmp_dir):
                    break

        font_files = collect_fonts(tmp_dir)
        total_font_files = len(font_files)
        if total_font_files > 60:
            font_files = sorted(font_files, key=lambda p: (0 if "regular" in p.lower() else (1 if "bold" in p.lower() else 2), len(p)))[:60]
        faces = []
        for fp in font_files:
            try:
                faces.append(inspect_face_metrics(fp))
            except Exception:
                pass
        if not faces:
            return {"ok": False, "error": "no_valid_fonts"}

        all_feats = sorted(set(ft for f in faces for ft in f["features"]))
        widths = sorted(set(f["widthBucket"] for f in faces))
        x_vals = [f["xBucket"] for f in faces if f["xBucket"] > 0]
        c_vals = [f["contrastBucket"] for f in faces if f["contrastBucket"] > 0]

        out = {
            "ok": True,
            "stylesCount": max(len(faces), total_font_files),
            "weightMin": min(f["wMin"] for f in faces),
            "weightMax": max(f["wMax"] for f in faces),
            "widthMin": min(widths),
            "widthMax": max(widths),
            "xHeight": round(sum(x_vals) / len(x_vals)) if x_vals else 0,
            "contrast": round(sum(c_vals) / len(c_vals)) if c_vals else 0,
            "isVariable": any(f["isVariable"] for f in faces),
            "hasItalic": any(f["hasItalic"] for f in faces),
            "hasBackslant": any(f["hasBackslant"] for f in faces),
            "isColor": any(f["isColor"] for f in faces),
            "capsOnly": all(f["capsOnly"] for f in faces),
            "supportsArabic": any(f["supportsArabic"] for f in faces),
            "hasTashkeel": any(f["hasTashkeel"] for f in faces),
            "hasArabicNumerals": any(f["hasArabicNumerals"] for f in faces),
            "features": all_feats,
        }

        if recover_dir:
            non_italic = [f for f in faces if not f["hasItalic"]]
            pool = sorted(non_italic if non_italic else faces, key=lambda x: abs(x["weight"] - 400))
            picked = [("regular", pool[0])]
            used = {pool[0]["path"]}
            lights = [f for f in pool if f["weight"] <= 350 and f["path"] not in used]
            if lights:
                picked.append(("light", sorted(lights, key=lambda x: abs(x["weight"] - 300))[0]))
                used.add(picked[-1][1]["path"])
            bolds = [f for f in pool if f["weight"] >= 600 and f["path"] not in used]
            if bolds:
                picked.append(("bold", sorted(bolds, key=lambda x: abs(x["weight"] - 700))[0]))

            slug = safe_preview_slug(canonical_id)
            pv_map = {}
            for slot, f in picked:
                out_name = f"{slug}-{f['weight']}-{slot}.woff2"
                try:
                    sz = subset_to_woff2(f["path"], os.path.join(recover_dir, out_name))
                    pv_map[f["path"]] = {"file": out_name, "bytes": sz}
                except Exception:
                    pass
            if pv_map:
                wm = []
                seen = set()
                for f in sorted(faces, key=lambda x: (x["weight"], x["subfamily"])):
                    k = f"{f['subfamily']}::{f['weight']}"
                    if k in seen:
                        continue
                    seen.add(k)
                    pv = pv_map.get(f["path"])
                    wm.append({
                        "style": f["subfamily"],
                        "weight": f["weight"],
                        "previewWoff2": f"previews/{pv['file']}" if pv else None,
                        "previewBytes": pv["bytes"] if pv else 0,
                    })
                out["recoveredWeightManifest"] = wm
        return out
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            res = handle_job(req)
            res["id"] = req.get("id")
        except Exception as exc:
            res = {"ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
