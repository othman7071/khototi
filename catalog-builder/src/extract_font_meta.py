import json
import os
import shutil
import subprocess
import sys
import tempfile
from fontTools.ttLib import TTFont

SEVEN_ZIP_EXE = r"C:\Program Files\7-Zip\7z.exe"
FONT_MAGIC = (b"\x00\x01\x00\x00", b"OTTO", b"true", b"ttcf")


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


def inspect_font_file(font_path):
    tt = TTFont(font_path, lazy=True)
    try:
        name_tbl = tt["name"] if "name" in tt else None
        out = {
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
            out["family"] = read_name_record(name_tbl, 1)
            out["preferredFamily"] = read_name_record(name_tbl, 16)
            out["copyright"] = read_name_record(name_tbl, 0)
            out["manufacturer"] = read_name_record(name_tbl, 8)
            out["designer"] = read_name_record(name_tbl, 9)
            out["vendorUrl"] = read_name_record(name_tbl, 11)
            out["designerUrl"] = read_name_record(name_tbl, 12)
        if "OS/2" in tt:
            try:
                out["achVendID"] = str(tt["OS/2"].achVendID or "").replace("\x00", "").strip()
            except Exception:
                pass
        return out
    finally:
        tt.close()


def collect_fonts_in_dir(root_dir):
    found = []
    for r, _, files in os.walk(root_dir):
        for fn in files:
            low = fn.lower()
            if fn.startswith("._") or "__MACOSX" in r:
                continue
            if low.endswith((".ttf", ".otf")):
                found.append(os.path.join(r, fn))
    # Prefer Regular/Book or shorter path first so we inspect the primary style cleanly
    found.sort(key=lambda p: (0 if "regular" in os.path.basename(p).lower() else 1, len(os.path.basename(p))))
    return found


def handle_archive(archive_path, source_hint=""):
    if not os.path.isfile(archive_path) or os.path.getsize(archive_path) < 256:
        return {"ok": False, "error": "missing_or_tiny"}

    with open(archive_path, "rb") as fp:
        magic = fp.read(4)

    if magic in FONT_MAGIC:
        try:
            meta = inspect_font_file(archive_path)
            return {"ok": True, "meta": meta}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    tmp_dir = tempfile.mkdtemp(prefix="fmeta_")
    try:
        passwords = ["dafontfile.org", ""] if "dafontfile" in source_hint.lower() else ["", "dafontfile.org"]
        font_files = []
        for pw in passwords:
            cmd = [
                SEVEN_ZIP_EXE,
                "e",
                "-y",
                "-bd",
                f"-p{pw}",
                f"-o{tmp_dir}",
                archive_path,
                "*.ttf",
                "*.otf",
                "-r",
            ]
            try:
                subprocess.run(
                    cmd,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=14,
                )
            except subprocess.TimeoutExpired:
                continue
            font_files = collect_fonts_in_dir(tmp_dir)
            if font_files:
                break

        if not font_files:
            return {"ok": False, "error": "no_font_files"}

        merged = {}
        for fpath in font_files[:2]:
            try:
                m = inspect_font_file(fpath)
                for k, v in m.items():
                    if v and not merged.get(k):
                        merged[k] = v
                if merged.get("manufacturer") and (merged.get("vendorUrl") or merged.get("designer")):
                    break
            except Exception:
                continue

        if not merged:
            return {"ok": False, "error": "parse_failed"}
        return {"ok": True, "meta": merged}
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            res = handle_archive(req.get("path", ""), req.get("source", ""))
            res["id"] = req.get("id")
        except Exception as exc:
            res = {"ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
