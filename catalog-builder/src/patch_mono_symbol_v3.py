#!/usr/bin/env python3
"""
Phase U1 — Deterministic Layer 1 Patch: isMonospace & isSymbolOrIcon.

Persistent stdin/stdout JSON-lines worker that inspects local font files/archives
read-only using fontTools (lazy table loading — no glyf/CFF rasterization).

Rules (docs/metadata/UPGRADE_V3_PLAN.md §3 U1):
  - isSymbolOrIcon:
      < 15 usable Latin+Arabic letter codepoints in cmap
      OR > 60% PUA / dingbat / symbol codepoints among non-whitespace cmap entries
      OR Microsoft Symbol-only cmap (platformID=3, platEncID=0 with no usable letters)
  - isMonospace:
      NOT isSymbolOrIcon AND (
          post.isFixedPitch != 0
          OR advance-width CV (std/mean) < 0.03 across present Latin test glyphs
             (i, l, I, L, m, w, M, W, 0..9 — requiring >= 6 present, including at least
             one typically-narrow glyph and one typically-wide glyph)
      )
"""
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import unicodedata

from fontTools.ttLib import TTCollection, TTFont

SEVEN_ZIP_EXE = r"C:\Program Files\7-Zip\7z.exe"
FONT_MAGIC = (b"\x00\x01\x00\x00", b"OTTO", b"true", b"ttcf")

# Latin test glyphs for monospace advance-width CV check
MONO_TEST_CPS = [
    ord("i"), ord("l"), ord("I"), ord("L"),
    ord("m"), ord("w"), ord("M"), ord("W"),
    ord("0"), ord("1"), ord("2"), ord("3"), ord("4"),
    ord("5"), ord("6"), ord("7"), ord("8"), ord("9"),
]
MONO_NARROW_CPS = {ord("i"), ord("l"), ord("I"), ord("L"), ord("1")}
MONO_WIDE_CPS = {ord("m"), ord("w"), ord("M"), ord("W")}

# Usable Latin + Arabic letter codepoints
LATIN_LETTER_CPS = set(range(0x0041, 0x005B)) | set(range(0x0061, 0x007B))
ARABIC_LETTER_CPS = set(range(0x0621, 0x064B)) | {
    0x0679, 0x067E, 0x0686, 0x0688, 0x0691, 0x0695,
    0x0698, 0x06A9, 0x06AF, 0x06B5, 0x06BA, 0x06BE,
    0x06C1, 0x06C6, 0x06CC, 0x06CE, 0x06D2,
}
USABLE_LETTER_CPS = LATIN_LETTER_CPS | ARABIC_LETTER_CPS

# Ignorable whitespace / control codepoints when computing symbol/PUA share
WHITESPACE_CONTROL_CPS = set(range(0x0000, 0x0021)) | {0x007F, 0x00A0, 0x00AD, 0xFEFF}


def is_symbol_or_pua_cp(cp: int) -> bool:
    """Returns True if Unicode codepoint is in PUA, dingbats, arrows, math/box/geometric symbols, or emoji."""
    # Private Use Areas (BMP PUA + Supplementary PUA-A/B)
    if 0xE000 <= cp <= 0xF8FF or 0xF0000 <= cp <= 0xFFFFD or 0x100000 <= cp <= 0x10FFFD:
        return True
    # Arrows, Math Operators, Misc Technical, Control Pictures, OCR, Enclosed Alphanumerics,
    # Box Drawing, Block Elements, Geometric Shapes, Misc Symbols, Dingbats, Misc Math,
    # Supplemental Arrows, Braille, Misc Symbols & Arrows
    if 0x2190 <= cp <= 0x2BFF:
        return True
    # Supplemental Symbols, Mahjong, Domino, Playing Cards, Enclosed Ideographic/Alnum Supp,
    # Misc Symbols & Pictographs, Emoticons, Ornamental Dingbats, Transport/Map, Alchemical,
    # Geometric Shapes Extended, Supplemental Arrows-C, Symbols & Pictographs Extended-A
    if 0x1F000 <= cp <= 0x1FAFF:
        return True
    # Musical Symbols, Ancient Greek Musical, Byzantine Musical
    if 0x1D000 <= cp <= 0x1D24F:
        return True
    return False


def collect_fonts(root_dir: str):
    out = []
    for r, dirs, files in os.walk(root_dir):
        dirs[:] = [d for d in dirs if d.lower() != "__macosx"]
        for fn in files:
            if not fn.startswith("._") and fn.lower().endswith((".ttf", ".otf", ".ttc")):
                out.append(os.path.join(r, fn))
    return out


def prioritize_faces(paths, limit=8):
    """Pick up to `limit` representative files, favoring Variable/Regular/Normal upright faces."""
    if len(paths) <= limit:
        return paths

    def rank(p):
        low = os.path.basename(p).lower()
        score = 10
        if "variable" in low or "vf." in low or "-vf" in low:
            score -= 5
        if any(k in low for k in ("regular", "roman", "normal", "book")):
            score -= 4
        if any(k in low for k in ("italic", "oblique")):
            score += 4
        if any(k in low for k in ("bold", "medium")):
            score -= 1
        return (score, len(low))

    return sorted(paths, key=rank)[:limit]


def inspect_single_ttfont(tt: TTFont):
    """Extracts deterministic monospace and symbol/icon signals from one TTFont."""
    # 1. Cmap inspection
    best_cmap = {}
    has_symbol_subtable = False
    try:
        best_cmap = tt.getBestCmap() or {}
    except Exception:
        best_cmap = {}

    if "cmap" in tt:
        try:
            for sub in tt["cmap"].tables:
                if sub.platformID == 3 and sub.platEncID == 0 and getattr(sub, "cmap", None):
                    has_symbol_subtable = True
                    if not best_cmap:
                        best_cmap = dict(sub.cmap)
        except Exception:
            pass

    non_ws_cps = [
        cp for cp, gname in best_cmap.items()
        if gname and gname != ".notdef" and cp not in WHITESPACE_CONTROL_CPS
    ]
    total_non_ws = len(non_ws_cps)
    # Use Unicode General Category L* (Lu, Ll, Lt, Lm, Lo) so legitimate non-Latin/non-Arabic
    # writing scripts (Japanese, Hebrew, Khmer, Cyrillic, Greek, Devanagari, etc.) are NOT
    # misclassified as Symbol & Icon.
    usable_letters = sum(1 for cp in non_ws_cps if unicodedata.category(chr(cp)).startswith("L"))
    latin_letters = sum(1 for cp in non_ws_cps if cp in LATIN_LETTER_CPS)
    arabic_letters = sum(1 for cp in non_ws_cps if cp in ARABIC_LETTER_CPS)
    latin_arabic_letters = latin_letters + arabic_letters
    pua_symbol_count = sum(1 for cp in non_ws_cps if is_symbol_or_pua_cp(cp))
    symbol_pua_ratio = (float(pua_symbol_count) / float(total_non_ws)) if total_non_ws > 0 else 1.0

    # Symbol/Icon decision
    symbol_reasons = []
    if usable_letters < 15:
        symbol_reasons.append(f"low_letters({usable_letters})")
    if symbol_pua_ratio > 0.60:
        symbol_reasons.append(f"pua_sym({symbol_pua_ratio:.2f})")
    if has_symbol_subtable and usable_letters < 15:
        symbol_reasons.append("ms_symbol_cmap")
    is_symbol = bool(usable_letters < 15 or symbol_pua_ratio > 0.60)

    # 2. Monospace inspection: post.isFixedPitch + hmtx advance-width CV
    is_fixed_pitch = False
    try:
        if "post" in tt:
            is_fixed_pitch = int(getattr(tt["post"], "isFixedPitch", 0) or 0) != 0
    except Exception:
        is_fixed_pitch = False

    panose_mono = False
    try:
        if "OS/2" in tt and hasattr(tt["OS/2"], "panose") and tt["OS/2"].panose is not None:
            panose_mono = int(getattr(tt["OS/2"].panose, "bProportion", 0) or 0) == 9
    except Exception:
        panose_mono = False

    upm = 1000.0
    try:
        if "head" in tt and getattr(tt["head"], "unitsPerEm", 0):
            upm = float(tt["head"].unitsPerEm)
    except Exception:
        upm = 1000.0

    adv_cv = None
    adv_sample_n = 0
    adv_digit_n = 0
    mean_adv_upm = None
    has_narrow_and_wide = False
    try:
        if "hmtx" in tt:
            hmtx = tt["hmtx"].metrics
            widths = []
            present_narrow = False
            present_wide = False
            for cp in MONO_TEST_CPS:
                gname = best_cmap.get(cp)
                if not gname or gname == ".notdef" or gname not in hmtx:
                    continue
                adv = hmtx[gname][0]
                if adv is not None and adv > 0:
                    widths.append(float(adv))
                    if cp in MONO_NARROW_CPS:
                        present_narrow = True
                    if cp in MONO_WIDE_CPS:
                        present_wide = True
                    if ord("0") <= cp <= ord("9"):
                        adv_digit_n += 1
            adv_sample_n = len(widths)
            has_narrow_and_wide = present_narrow and present_wide
            if adv_sample_n >= 6 and has_narrow_and_wide:
                mean_w = sum(widths) / adv_sample_n
                if mean_w > 0:
                    var = sum((w - mean_w) ** 2 for w in widths) / adv_sample_n
                    adv_cv = math.sqrt(var) / mean_w
                    mean_adv_upm = mean_w / max(1.0, upm)
    except Exception:
        adv_cv = None

    # When post.isFixedPitch is unset, require digits (0..9) and realistic monospace cell
    # aspect (0.35..0.78 em) so decorative square monogram frames (0.80..1.20 em) don't trigger.
    cv_mono_hit = (
        adv_cv is not None
        and adv_cv < 0.03
        and adv_digit_n >= 8
        and mean_adv_upm is not None
        and (0.35 <= mean_adv_upm <= 0.78)
    )

    mono_reasons = []
    if is_fixed_pitch:
        mono_reasons.append("post.isFixedPitch")
    if cv_mono_hit:
        mono_reasons.append(f"adv_cv({adv_cv:.4f},em={mean_adv_upm:.2f})")

    # Never classify a symbol/icon font (e.g. uniform 1000em icon boxes) as Monospace
    is_mono = (not is_symbol) and bool(is_fixed_pitch or cv_mono_hit)

    # Weight & italic hint for picking representative face
    weight = 400
    is_italic = False
    try:
        if "OS/2" in tt:
            weight = int(getattr(tt["OS/2"], "usWeightClass", 400) or 400)
            fs_sel = int(getattr(tt["OS/2"], "fsSelection", 0) or 0)
            is_italic = bool(fs_sel & 0x01)
    except Exception:
        pass

    return {
        "isMonospace": is_mono,
        "isSymbolOrIcon": is_symbol,
        "isFixedPitch": is_fixed_pitch,
        "panoseMono": panose_mono,
        "advWidthCv": round(adv_cv, 5) if adv_cv is not None else None,
        "advSampleCount": adv_sample_n,
        "usableLetterCount": usable_letters,
        "latinLetterCount": latin_letters,
        "arabicLetterCount": arabic_letters,
        "totalNonWsCmap": total_non_ws,
        "symbolPuaRatio": round(symbol_pua_ratio, 4),
        "monoReason": ",".join(mono_reasons) if is_mono else "",
        "symbolReason": ",".join(symbol_reasons) if is_symbol else "",
        "_weight": weight,
        "_isItalic": is_italic,
    }


def load_faces_from_path(fp: str):
    faces = []
    if fp.lower().endswith(".ttc"):
        try:
            ttc = TTCollection(fp, lazy=True)
            for tt in ttc.fonts[:4]:
                try:
                    faces.append(inspect_single_ttfont(tt))
                except Exception:
                    pass
                finally:
                    try:
                        tt.close()
                    except Exception:
                        pass
        except Exception:
            pass
    else:
        tt = None
        try:
            tt = TTFont(fp, lazy=True)
            faces.append(inspect_single_ttfont(tt))
        except Exception:
            pass
        finally:
            if tt is not None:
                try:
                    tt.close()
                except Exception:
                    pass
    return faces


def handle_job(req):
    archive_path = req.get("archivePath") or ""
    font_paths = req.get("fontPaths") or []
    canonical_id = req.get("canonicalId") or ""
    source = req.get("source") or ""
    resolved_from = req.get("resolvedFrom") or archive_path or (font_paths[0] if font_paths else "")

    tmp_dir = None
    try:
        direct_files = [p for p in font_paths if p and os.path.isfile(p)] if font_paths else []
        archive_files = []

        # If direct_files exist, inspect them first; only extract archive if direct_files missing/unreadable
        scan_files = prioritize_faces(direct_files, limit=6) if direct_files else []
        faces = []
        for fp in scan_files:
            faces.extend(load_faces_from_path(fp))

        if not faces and archive_path and os.path.isfile(archive_path) and os.path.getsize(archive_path) >= 256:
            with open(archive_path, "rb") as fp:
                hdr = fp.read(4)
            if hdr in FONT_MAGIC:
                archive_files = [archive_path]
            else:
                tmp_dir = tempfile.mkdtemp(prefix="patchv3_")
                pws = ["dafontfile.org", ""] if "dafontfile" in source.lower() else ["", "dafontfile.org"]
                for pw in pws:
                    cmd = [SEVEN_ZIP_EXE, "x", "-y", "-bd", f"-p{pw}", f"-o{tmp_dir}", archive_path]
                    try:
                        subprocess.run(
                            cmd,
                            stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            timeout=60,
                        )
                    except Exception:
                        continue
                    found = collect_fonts(tmp_dir)
                    if found:
                        archive_files = found
                        break
            for fp in prioritize_faces(archive_files, limit=6):
                faces.extend(load_faces_from_path(fp))

        if not faces:
            return {
                "ok": False,
                "canonicalId": canonical_id,
                "error": "no_valid_fonts",
                "resolvedFrom": resolved_from,
            }

        # Pick representative upright regular non-symbol face (if any) for diagnostics
        rep = sorted(
            faces,
            key=lambda f: (
                1 if f["isSymbolOrIcon"] else 0,
                1 if f["_isItalic"] else 0,
                abs(f["_weight"] - 400),
            ),
        )[0]

        # Family-level aggregation:
        # - isSymbolOrIcon: True only if ALL scanned faces are symbol/icon (so a family with a
        #   companion dingbat/ornament face alongside real text faces stays a text family)
        # - isMonospace: True if NOT family-symbol AND representative face (or majority of non-symbol
        #   faces) is monospace
        family_is_symbol = all(f["isSymbolOrIcon"] for f in faces)
        non_sym_faces = [f for f in faces if not f["isSymbolOrIcon"]]
        if family_is_symbol or not non_sym_faces:
            family_is_mono = False
        else:
            mono_votes = sum(1 for f in non_sym_faces if f["isMonospace"])
            family_is_mono = bool(rep["isMonospace"] or (mono_votes * 2 >= len(non_sym_faces)))

        return {
            "ok": True,
            "canonicalId": canonical_id,
            "isMonospace": family_is_mono,
            "isSymbolOrIcon": family_is_symbol,
            "isFixedPitch": any(f["isFixedPitch"] for f in non_sym_faces) if non_sym_faces else rep["isFixedPitch"],
            "panoseMono": any(f["panoseMono"] for f in non_sym_faces) if non_sym_faces else rep["panoseMono"],
            "advWidthCv": rep["advWidthCv"],
            "advSampleCount": rep["advSampleCount"],
            "usableLetterCount": max(f["usableLetterCount"] for f in faces),
            "latinLetterCount": max(f["latinLetterCount"] for f in faces),
            "arabicLetterCount": max(f["arabicLetterCount"] for f in faces),
            "totalNonWsCmap": rep["totalNonWsCmap"],
            "symbolPuaRatio": min(f["symbolPuaRatio"] for f in faces) if not family_is_symbol else rep["symbolPuaRatio"],
            "monoReason": rep["monoReason"] if family_is_mono else "",
            "symbolReason": rep["symbolReason"] if family_is_symbol else "",
            "facesChecked": len(faces),
        }
    finally:
        if tmp_dir:
            shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = None
        try:
            req = json.loads(line)
            res = handle_job(req)
            res["id"] = req.get("id")
        except Exception as exc:
            res = {
                "ok": False,
                "error": str(exc),
                "id": req.get("id") if isinstance(req, dict) else None,
            }
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
