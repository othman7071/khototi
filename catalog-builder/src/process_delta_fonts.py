#!/usr/bin/env python3
"""
E:-drive-only Delta Font Unpacker + Geometry + Mono/Symbol Patch + WOFF2 Preview Builder.

For each item in `--items-json` (`[{ cid, family, source, archivePath, isArabic }]`):
  1. Unpacks archive into `<tmp-root>/unpacked/<cid>/` (supports .zip/.rar/.7z via 7z.exe,
     .tgz/.tar.gz via stdlib tarfile, and direct .ttf/.otf/.woff2).
  2. If archive contains .woff2 files and no .ttf/.otf (e.g. Fontsource .tgz), picks up to
     12 preferred latin/arabic non-ext faces and converts them to temporary .ttf via fontTools + brotli.
  3. Runs `inspect_and_subset.process_dir()` -> writes Light/Regular/Bold .woff2 previews to
     `<previews-dir>` and produces `weightManifest[]` (with direct .woff2 copy fallback).
  4. Runs `analyze_geometry_v2.handle_job()` and `patch_mono_symbol_v3.handle_job()` in-process.
  5. Copies one best representative font file to `<tmp-root>/spec_fonts/<cid>.<ext>` for
     HarfBuzz specimen rendering, then deletes `<tmp-root>/unpacked/<cid>/` immediately so
     scratch disk usage on E: stays minimal.

Emits `PROG <json>` lines to stdout for real-time progress bar rendering in Node.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from concurrent.futures import ProcessPoolExecutor, as_completed

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

SEVEN_ZIP_EXE = r"C:\Program Files\7-Zip\7z.exe"
FONT_MAGIC = (b"\x00\x01\x00\x00", b"OTTO", b"true", b"ttcf")


def collect_ext(root_dir, exts):
    out = []
    for r, dirs, files in os.walk(root_dir):
        dirs[:] = [d for d in dirs if d.lower() != "__macosx"]
        for fn in files:
            if fn.startswith("._"):
                continue
            if fn.lower().endswith(exts):
                out.append(os.path.join(r, fn))
    return out


def score_woff2_face(fp):
    bn = os.path.basename(fp).lower()
    score = 50
    if "-latin-" in bn and "-ext-" not in bn:
        score -= 30
    elif "-arabic-" in bn:
        score -= 28
    elif "-ext-" in bn:
        score += 30
    elif any(x in bn for x in ("-cyrillic-", "-greek-", "-vietnamese-", "-hebrew-", "-devanagari-", "-thai-", "-japanese-", "-korean-", "-chinese-")):
        score += 40
    if "-normal." in bn:
        score -= 8
    if "-400-" in bn:
        score -= 6
    elif any(w in bn for w in ("-300-", "-500-", "-700-")):
        score -= 4
    return (score, bn)


def convert_woff2_to_ttf_dir(woff2_files, out_dir, max_faces=12):
    from fontTools.ttLib import TTFont

    os.makedirs(out_dir, exist_ok=True)
    ranked = sorted(woff2_files, key=score_woff2_face)
    chosen = []
    seen_slots = set()
    # Keep latin + arabic unique weight/style slots first
    for fp in ranked:
        bn = os.path.basename(fp).lower()
        m = re.search(r"-(latin|arabic|cyrillic|greek|vietnamese)-(\d+|variable)-(normal|italic)\.woff2$", bn)
        if m:
            subset_name, w_str, st = m.group(1), m.group(2), m.group(3)
            if subset_name not in ("latin", "arabic") and len(chosen) >= 1:
                continue
            slot = (subset_name, w_str, st)
            if slot in seen_slots:
                continue
            seen_slots.add(slot)
        chosen.append(fp)
        if len(chosen) >= max_faces:
            break
    if not chosen and ranked:
        chosen = ranked[:1]
    # Keep huge CJK/non-Latin webfont bundles fast (convert at most 2 large >1.5MB faces)
    if chosen and os.path.getsize(chosen[0]) > 1_500_000:
        chosen = chosen[:2]

    ttf_paths = []
    ttf_to_woff2 = {}
    for fp in chosen:
        stem = os.path.splitext(os.path.basename(fp))[0]
        dst = os.path.join(out_dir, stem + ".ttf")
        try:
            tt = TTFont(fp)
            tt.flavor = None
            tt.save(dst)
            tt.close()
            if os.path.isfile(dst) and os.path.getsize(dst) > 128:
                ttf_paths.append(dst)
                ttf_to_woff2[dst] = fp
        except Exception:
            pass
    return ttf_paths, chosen, ttf_to_woff2


def pick_primary_preview(weight_manifest):
    candidates = [w for w in (weight_manifest or []) if w.get("previewWoff2")]
    if not candidates:
        return ""
    reg = [w for w in candidates if "-regular.woff2" in str(w.get("previewWoff2", "")).lower()]
    if reg:
        return reg[0]["previewWoff2"]
    candidates.sort(key=lambda w: abs(int(w.get("weight") or 400) - 400))
    return candidates[0]["previewWoff2"]


def build_direct_woff2_previews(sub_mod, font_files, ttf_to_woff2, previews_dir, cid, prefer_arabic=False):
    faces = []
    for fp in font_files:
        orig_w2 = ttf_to_woff2.get(fp)
        if not orig_w2 or not os.path.isfile(orig_w2):
            continue
        try:
            face = sub_mod.inspect_face(fp)
            face["_origWoff2"] = orig_w2
            faces.append(face)
        except Exception:
            pass

    if not faces:
        return {"ok": False, "error": "no_valid_woff2_faces"}

    pick_pool = faces
    if prefer_arabic:
        ar_faces = [f for f in faces if f.get("supportsArabic")]
        if ar_faces:
            pick_pool = ar_faces
    else:
        non_ext_latin = [f for f in faces if "-latin-" in os.path.basename(f["_origWoff2"]).lower() and "-ext-" not in os.path.basename(f["_origWoff2"]).lower()]
        if non_ext_latin:
            pick_pool = non_ext_latin

    picked = sub_mod.pick_core_three(pick_pool)
    preview_map = {}
    os.makedirs(previews_dir, exist_ok=True)
    for slot, f in picked:
        orig_w2 = f["_origWoff2"]
        out_name = f"{cid}-{f['weight']}-{slot}.woff2"
        out_path = os.path.join(previews_dir, out_name)
        try:
            shutil.copy2(orig_w2, out_path)
            sz = os.path.getsize(out_path)
            if sz > 0:
                preview_map[f["path"]] = {"file": out_name, "bytes": sz, "slot": slot}
        except Exception:
            pass

    weight_manifest = []
    seen_styles = set()
    # Keep picked preview rows first when deduplicating weight/subfamily slots
    ordered_faces = sorted(
        faces,
        key=lambda x: (x["weight"], x["subfamily"], 0 if x["path"] in preview_map else 1),
    )
    for f in ordered_faces:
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
        "previewsGenerated": len(preview_map),
        "weightManifest": weight_manifest,
    }


def pick_best_face(paths_list):
    if not paths_list:
        return ""

    def key(p):
        b = os.path.basename(p).lower()
        s = 10
        if "latin" in b and "ext" not in b:
            s -= 3
        if "arabic" in b:
            s -= 4
        if "variable" in b or re.search(r"\bvf\b", b):
            s -= 3
        if any(w in b for w in ("regular", "roman", "normal", "book", "-400-")):
            s -= 4
        if "italic" in b or "oblique" in b:
            s += 6
        if any(w in b for w in ("thin", "hairline", "black", "heavy", "condensed")):
            s += 2
        return (s, len(p))

    return sorted(paths_list, key=key)[0]


def unpack_archive(archive_path, dest_dir, source=""):
    os.makedirs(dest_dir, exist_ok=True)
    low = archive_path.lower()
    if low.endswith((".ttf", ".otf", ".woff2")):
        dst = os.path.join(dest_dir, os.path.basename(archive_path))
        shutil.copy2(archive_path, dst)
        return True
    if low.endswith((".tgz", ".tar.gz")):
        try:
            with tarfile.open(archive_path, "r:gz") as tf:
                members = [m for m in tf.getmembers() if m.isfile() and not os.path.isabs(m.name) and ".." not in m.name.replace("\\", "/").split("/")]
                for m in members:
                    if m.name.lower().endswith((".ttf", ".otf", ".woff2")):
                        target = os.path.join(dest_dir, os.path.basename(m.name))
                        src_f = tf.extractfile(m)
                        if src_f is not None:
                            with open(target, "wb") as out_f:
                                out_f.write(src_f.read())
            return True
        except Exception:
            return False

    # .zip / .rar / .7z via 7-Zip
    with open(archive_path, "rb") as fp:
        hdr = fp.read(4)
    if hdr in FONT_MAGIC:
        dst = os.path.join(dest_dir, os.path.basename(archive_path) + ".ttf")
        shutil.copy2(archive_path, dst)
        return True

    pws = ["dafontfile.org", ""] if "dafontfile" in source.lower() else ["", "dafontfile.org"]
    for pw in pws:
        try:
            subprocess.run(
                [SEVEN_ZIP_EXE, "x", "-y", "-bd", f"-p{pw}", f"-o{dest_dir}", archive_path],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=90,
            )
        except Exception:
            continue
        if collect_ext(dest_dir, (".ttf", ".otf", ".woff2")):
            return True
    return False


def infer_script_hint(supports_arabic, has_latin):
    if supports_arabic and has_latin:
        return "Arabic + Latin"
    if supports_arabic:
        return "Arabic only"
    return "Latin"


def process_one(args_tuple):
    item, tmp_root, previews_dir, spec_fonts_dir = args_tuple
    os.environ["TEMP"] = tmp_root
    os.environ["TMP"] = tmp_root
    os.environ["TMPDIR"] = tmp_root
    tempfile.tempdir = tmp_root

    import analyze_geometry_v2 as geom
    import inspect_and_subset as sub
    import patch_mono_symbol_v3 as patcher

    cid = item["cid"]
    archive_path = item.get("archivePath") or ""
    source = item.get("source") or ""
    if not archive_path or not os.path.isfile(archive_path):
        return {"cid": cid, "ok": False, "error": "missing_archive"}

    unpacked = os.path.join(tmp_root, "unpacked", cid)
    shutil.rmtree(unpacked, ignore_errors=True)
    try:
        if not unpack_archive(archive_path, unpacked, source=source):
            return {"cid": cid, "ok": False, "error": "unpack_failed"}

        font_files = collect_ext(unpacked, (".ttf", ".otf"))
        woff2_files = []
        source_woff2_chosen = []
        ttf_to_woff2 = {}
        scan_dir = unpacked

        if not font_files:
            woff2_files = collect_ext(unpacked, (".woff2",))
            if not woff2_files:
                return {"cid": cid, "ok": False, "error": "no_font_files"}
            ttf_dir = os.path.join(unpacked, "_ttf")
            font_files, source_woff2_chosen, ttf_to_woff2 = convert_woff2_to_ttf_dir(woff2_files, ttf_dir, max_faces=12)
            scan_dir = ttf_dir
            if not font_files:
                return {"cid": cid, "ok": False, "error": "woff2_convert_failed"}

        # 1. Geometry v2
        m_res = geom.handle_job({
            "canonicalId": cid,
            "source": source,
            "archivePath": "",
            "fontPaths": font_files,
            "resolvedFrom": archive_path,
        })

        # 2. Deterministic Mono / Symbol patch
        p_res = patcher.handle_job({
            "canonicalId": cid,
            "source": source,
            "archivePath": "",
            "fontPaths": font_files,
            "resolvedFrom": archive_path,
        })

        # 3. Inspect & build WOFF2 previews
        #    For .woff2-only archives (e.g. Fontsource .tgz), copy original valid .woff2
        #    files directly instead of re-subsetting via inspect_and_subset.process_dir()
        #    which can strip glyphs and emit zero-length glyf tables.
        supports_ar_hint = bool(m_res.get("supportsArabic")) if (m_res and m_res.get("ok")) else bool(item.get("isArabic"))
        if source_woff2_chosen and ttf_to_woff2:
            sub_res = build_direct_woff2_previews(
                sub,
                font_files,
                ttf_to_woff2,
                previews_dir,
                cid,
                prefer_arabic=supports_ar_hint,
            )
        else:
            sub_res = sub.process_dir(scan_dir, previews_dir, cid)

        preview_rel = ""
        weight_manifest = []
        if sub_res and sub_res.get("ok"):
            weight_manifest = sub_res.get("weightManifest") or []
            preview_rel = pick_primary_preview(weight_manifest)
            # If subsetting failed for all faces but we have a source .woff2, copy directly
            if not preview_rel and source_woff2_chosen:
                best_w2 = pick_best_face(source_woff2_chosen)
                out_name = f"{cid}-400-regular.woff2"
                out_path = os.path.join(previews_dir, out_name)
                os.makedirs(previews_dir, exist_ok=True)
                shutil.copy2(best_w2, out_path)
                preview_rel = f"previews/{out_name}"
                if weight_manifest:
                    weight_manifest[0]["previewWoff2"] = preview_rel
                    weight_manifest[0]["previewBytes"] = os.path.getsize(out_path)
        elif source_woff2_chosen:
            best_w2 = pick_best_face(source_woff2_chosen)
            out_name = f"{cid}-400-regular.woff2"
            out_path = os.path.join(previews_dir, out_name)
            os.makedirs(previews_dir, exist_ok=True)
            shutil.copy2(best_w2, out_path)
            preview_rel = f"previews/{out_name}"
            weight_manifest = [{"style": "Regular", "weight": 400, "previewWoff2": preview_rel, "previewBytes": os.path.getsize(out_path)}]

        # 4. Copy representative face for HarfBuzz specimen rendering + extract OpenType metadata
        best_face = pick_best_face(font_files)
        spec_font_path = ""
        ot_meta = None
        if best_face and os.path.isfile(best_face):
            os.makedirs(spec_fonts_dir, exist_ok=True)
            ext = os.path.splitext(best_face)[1].lower() or ".ttf"
            spec_font_path = os.path.join(spec_fonts_dir, f"{cid}{ext}")
            shutil.copy2(best_face, spec_font_path)
            try:
                import extract_font_meta as efm
                ot_meta = efm.inspect_font_file(best_face)
            except Exception:
                ot_meta = None

        supports_ar = bool(m_res.get("supportsArabic")) if (m_res and m_res.get("ok")) else bool(item.get("isArabic"))
        has_latin = bool((p_res or {}).get("latinLetterCount", 0) >= 10) if (p_res and p_res.get("ok")) else True
        if not supports_ar and (p_res or {}).get("arabicLetterCount", 0) >= 15:
            supports_ar = True

        return {
            "cid": cid,
            "ok": bool((m_res and m_res.get("ok")) or preview_rel),
            "metrics": m_res,
            "patch": p_res,
            "previewWoff2": preview_rel,
            "weightManifest": weight_manifest,
            "stylesCount": int((sub_res or {}).get("stylesCount") or (m_res or {}).get("stylesCount") or len(weight_manifest) or 1),
            "isVariable": bool((sub_res or {}).get("isVariable") or (m_res or {}).get("isVariable")),
            "supportsArabic": supports_ar,
            "specimenFontPath": spec_font_path,
            "scriptHint": infer_script_hint(supports_ar, has_latin),
            "fontMeta": ot_meta,
        }
    except Exception as exc:
        return {"cid": cid, "ok": False, "error": str(exc)}
    finally:
        shutil.rmtree(unpacked, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--items-json", required=True)
    ap.add_argument("--tmp-root", required=True)
    ap.add_argument("--previews-dir", required=True)
    ap.add_argument("--out-json", required=True)
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()

    os.makedirs(args.tmp_root, exist_ok=True)
    os.makedirs(args.previews_dir, exist_ok=True)
    spec_fonts_dir = os.path.join(args.tmp_root, "spec_fonts")
    os.makedirs(spec_fonts_dir, exist_ok=True)

    with open(args.items_json, "r", encoding="utf-8") as fp:
        items = json.load(fp)

    results = {}
    ok_cnt = 0
    fail_cnt = 0
    done = 0
    total = len(items)
    tasks = [(it, args.tmp_root, args.previews_dir, spec_fonts_dir) for it in items]

    with ProcessPoolExecutor(max_workers=max(1, min(8, args.workers))) as ex:
        futs = [ex.submit(process_one, t) for t in tasks]
        for fut in as_completed(futs):
            res = fut.result()
            cid = res["cid"]
            results[cid] = res
            done += 1
            if res.get("ok"):
                ok_cnt += 1
            else:
                fail_cnt += 1
            print(
                f"PROG {json.dumps({'done': done, 'total': total, 'ok': ok_cnt, 'fail': fail_cnt, 'cid': cid})}",
                flush=True,
            )

    tmp_out = args.out_json + ".tmp"
    with open(tmp_out, "w", encoding="utf-8") as fp:
        json.dump(results, fp, ensure_ascii=False)
    os.replace(tmp_out, args.out_json)
    print(f"DONE ok={ok_cnt} fail={fail_cnt} total={total}", flush=True)


if __name__ == "__main__":
    main()
