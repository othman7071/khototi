#!/usr/bin/env python3
import json
import os
import shutil
import subprocess
import sys
import tempfile
from fontTools.ttLib import TTFont
from fontTools import subset

ARABIC_RANGE = set(range(0x0621, 0x064B))
FONT_MAGIC = (b"\x00\x01\x00\x00", b"OTTO", b"true", b"ttcf")
PREVIEW_UNICODES = (
    list(range(0x0020, 0x007F))
    + list(range(0x00A0, 0x0100))
    + list(range(0x0600, 0x06FF))
    + list(range(0xFB50, 0xFDFF))
    + list(range(0xFE70, 0xFEFF))
    + [0x200C, 0x200D, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D]
)


def read_name_record(name_table, name_id):
    for (plat, enc, lang) in ((3, 1, 0x0409), (3, 1, None), (1, 0, 0), (1, 0, None), (3, 10, 0x0409)):
        try:
            if lang is None:
                for rec in name_table.names:
                    if rec.nameID == name_id and rec.platformID == plat:
                        val = rec.toUnicode().replace("\x00", "").strip()
                        if val:
                            return val[:240]
            else:
                rec = name_table.getName(name_id, plat, enc, lang)
                if rec:
                    val = rec.toUnicode().replace("\x00", "").strip()
                    if val:
                        return val[:240]
        except Exception:
            continue
    return ""


def inspect_face(path):
    tt = TTFont(path, lazy=True)
    try:
        name_tbl = tt["name"] if "name" in tt else None
        family = ""
        subfamily = "Regular"
        meta = {
            "family": "",
            "preferredFamily": "",
            "copyright": "",
            "manufacturer": "",
            "designer": "",
            "vendorUrl": "",
            "designerUrl": "",
            "achVendID": "",
        }
        if name_tbl is not None:
            family = (name_tbl.getDebugName(16) or name_tbl.getDebugName(1) or "").strip()
            subfamily = (name_tbl.getDebugName(17) or name_tbl.getDebugName(2) or "Regular").strip()
            meta["family"] = read_name_record(name_tbl, 1)
            meta["preferredFamily"] = read_name_record(name_tbl, 16)
            meta["copyright"] = read_name_record(name_tbl, 0)
            meta["manufacturer"] = read_name_record(name_tbl, 8)
            meta["designer"] = read_name_record(name_tbl, 9)
            meta["vendorUrl"] = read_name_record(name_tbl, 11)
            meta["designerUrl"] = read_name_record(name_tbl, 12)
        weight = 400
        if "OS/2" in tt:
            weight = int(getattr(tt["OS/2"], "usWeightClass", 400) or 400)
            try:
                meta["achVendID"] = str(tt["OS/2"].achVendID or "").replace("\x00", "").strip()
            except Exception:
                pass
        is_var = "fvar" in tt
        cmap = tt.getBestCmap() or {}
        supports_arabic = sum(1 for cp in ARABIC_RANGE if cp in cmap) >= 15
        return {
            "path": path,
            "family": family,
            "subfamily": subfamily,
            "weight": weight,
            "isVariable": is_var,
            "supportsArabic": supports_arabic,
            "meta": meta,
        }
    finally:
        tt.close()


def pick_core_three(faces):
    if not faces:
        return []
    non_italic = [f for f in faces if "italic" not in f["subfamily"].lower() and "oblique" not in f["subfamily"].lower()]
    pool = sorted(non_italic if non_italic else faces, key=lambda x: abs(x["weight"] - 400))
    picked = [("regular", pool[0])]
    used = {pool[0]["path"]}
    lights = [f for f in pool if f["weight"] <= 350 and f["path"] not in used]
    if lights:
        lt = sorted(lights, key=lambda x: abs(x["weight"] - 300))[0]
        picked.append(("light", lt))
        used.add(lt["path"])
    bolds = [f for f in pool if f["weight"] >= 600 and f["path"] not in used]
    if bolds:
        bd = sorted(bolds, key=lambda x: abs(x["weight"] - 700))[0]
        picked.append(("bold", bd))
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


def collect_fonts(root_dir):
    out = []
    for r, dirs, files in os.walk(root_dir):
        dirs[:] = [d for d in dirs if d.lower() != "__macosx"]
        for fn in files:
            if not fn.startswith("._") and fn.lower().endswith((".ttf", ".otf")):
                out.append(os.path.join(r, fn))
    return out


def process_archive(archive_path, out_dir, canonical_id):
    tmp_dir = tempfile.mkdtemp(prefix="rworker_")
    try:
        with open(archive_path, "rb") as fp:
            hdr = fp.read(4)
        if hdr in FONT_MAGIC:
            ext = ".otf" if hdr == b"OTTO" else ".ttf"
            shutil.copy2(archive_path, os.path.join(tmp_dir, f"{canonical_id}{ext}"))
        else:
            for tool_cmd in (
                ["7zz", "x", "-y", "-bd", "-p", f"-o{tmp_dir}", archive_path],
                ["7z", "x", "-y", "-bd", "-p", f"-o{tmp_dir}", archive_path],
                ["unar", "-q", "-f", "-o", tmp_dir, archive_path],
            ):
                if shutil.which(tool_cmd[0]) is None:
                    continue
                try:
                    subprocess.run(tool_cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=25)
                except Exception:
                    pass
                if collect_fonts(tmp_dir):
                    break

        font_files = collect_fonts(tmp_dir)
        faces = []
        for fp in font_files:
            try:
                faces.append(inspect_face(fp))
            except Exception:
                pass
        if not faces:
            return {"ok": False, "error": "no_valid_fonts"}

        merged_meta = {}
        for f in faces:
            for k, v in (f.get("meta") or {}).items():
                if v and not merged_meta.get(k):
                    merged_meta[k] = v

        picked = pick_core_three(faces)
        preview_map = {}
        for slot, f in picked:
            out_name = f"{canonical_id}-{f['weight']}-{slot}.woff2"
            out_path = os.path.join(out_dir, out_name)
            try:
                sz = subset_to_woff2(f["path"], out_path)
                preview_map[f["path"]] = {"file": out_name, "bytes": sz}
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
            "weightManifest": weight_manifest,
            "woff2Files": [v["file"] for v in preview_map.values()],
            "meta": merged_meta,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            job = json.loads(line)
            res = process_archive(job["archivePath"], job["outDir"], job["canonicalId"])
            res["id"] = job.get("id")
        except Exception as exc:
            res = {"ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
