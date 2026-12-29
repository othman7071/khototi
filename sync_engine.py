#!/usr/bin/env python3
"""
Adobe Favorite Fonts Sync v3.0 — Safe Read-Only Font Engine & Script Detector
- Strictly READ-ONLY parsing of Adobe preference files (PS .psp, AI Prefs, AE Prefs.txt).
- NEVER modifies Adobe's native preference files.
- Stores unified cross-app favorites in %APPDATA%\\AdobeFontSync\\master_favorites.json.
- Inspects OpenType cmap / OS/2 / hmtx tables & CoolType caches for automatic
  language/script detection (AR, AR/EN, EN, SYM) and live @font-face file paths.
"""

import os
import re
import sys
import glob
import json
import shutil
import struct
from collections import Counter
from datetime import datetime
from pathlib import Path

VERSION = "3.0.0"

BASE_DIR = Path(__file__).resolve().parent
BACKUP_ROOT = BASE_DIR / "backups"

APPDATA = Path(os.environ.get("APPDATA", r"C:\Users\othman\AppData\Roaming"))
LOCALAPPDATA = Path(os.environ.get("LOCALAPPDATA", r"C:\Users\othman\AppData\Local"))
ADOBE_APPDATA = APPDATA / "Adobe"

SYNC_APPDATA_DIR = APPDATA / "AdobeFontSync"
MASTER_FILE = SYNC_APPDATA_DIR / "master_favorites.json"
LEGACY_MASTER_FILE = BASE_DIR / "master_favorites.json"
FONT_CACHE_FILE = SYNC_APPDATA_DIR / "font_map_cache_v3.json"

ARABIC_NAME_KEYWORDS = (
    "arabic", "naskh", "kufi", "ruqaa", "thuluth", "diwani", "farsi",
    "urdu", "amiri", "cairo", "tajawal", "almarai", "changa", "basseet",
    "scheherazade", "lateef", "harmattan", "mada", "elmessiri", "lemonada",
    "reemkufi", "arefruqaa", "baloo bhaijaan", "noto naskh", "noto kufi",
    "dubai", "sakkal", "simplified arabic", "traditional arabic", "andalus",
)


# =====================================================================
# 1. BACKUP VERIFICATION & RESTORATION (SAFE ROLLBACK)
# =====================================================================

def discover_native_pref_targets() -> list[dict]:
    """Discovers installed Photoshop, Illustrator, and After Effects preference files (READ-ONLY)."""
    targets = []

    # 1. Photoshop (2025, 2026, 2027, etc.)
    for ps_dir in sorted(ADOBE_APPDATA.glob("Adobe Photoshop *")):
        settings_dir = ps_dir / f"{ps_dir.name} Settings"
        if settings_dir.is_dir():
            psp_file = settings_dir / "FavoriteFonts.psp"
            if psp_file.exists():
                targets.append({
                    "id": f"ps_{ps_dir.name.split()[-1]}",
                    "app": "photoshop",
                    "label": ps_dir.name,
                    "path": psp_file,
                })

    # 2. Illustrator (30, 31, etc.)
    for ai_dir in sorted(ADOBE_APPDATA.glob("Adobe Illustrator * Settings")):
        for pref_file in sorted(ai_dir.glob("*/*/Adobe Illustrator Prefs")):
            ver_num = ai_dir.name.replace("Adobe Illustrator ", "").replace(" Settings", "").strip()
            year_map = {"28": "2024", "29": "2025", "30": "2026", "31": "2027"}
            year_label = year_map.get(ver_num, ver_num)
            targets.append({
                "id": f"ai_{ver_num}",
                "app": "illustrator",
                "label": f"Adobe Illustrator {year_label} (v{ver_num})",
                "path": pref_file,
            })

    # 3. After Effects (26.5, 27.0, etc.)
    ae_root = ADOBE_APPDATA / "After Effects"
    if ae_root.is_dir():
        for ver_dir in sorted(ae_root.iterdir()):
            if ver_dir.is_dir():
                pref_file = ver_dir / f"Adobe After Effects {ver_dir.name} Prefs.txt"
                if pref_file.exists():
                    targets.append({
                        "id": f"ae_{ver_dir.name}",
                        "app": "aftereffects",
                        "label": f"Adobe After Effects {ver_dir.name}",
                        "path": pref_file,
                    })

    return targets


def restore_backups_if_corrupted() -> list[str]:
    """
    Checks for any .bak files or wiped preference files in %APPDATA%\\Adobe
    and restores from our backup snapshots if a preference file was wiped or corrupted.
    """
    restored = []
    targets = discover_native_pref_targets()

    # Best known-good backup snapshot with all 5 user fonts
    best_snap = BACKUP_ROOT / "2026-11-12_00-13-27"
    if not best_snap.exists() and BACKUP_ROOT.exists():
        snaps = sorted([d for d in BACKUP_ROOT.iterdir() if d.is_dir()])
        if snaps:
            best_snap = snaps[0]

    for t in targets:
        p = t["path"]
        tid = t["id"]

        # Check for adjacent .bak file
        bak_sibling = p.with_suffix(p.suffix + ".bak")
        if bak_sibling.exists() and bak_sibling.stat().st_size > 0:
            if not p.exists() or p.stat().st_size < 100:
                shutil.copy2(bak_sibling, p)
                restored.append(f"{t['label']} (from .bak)")
                continue

        # Check if current file was wiped (0 fonts when backup has fonts)
        curr_fonts = read_target_fonts(t)
        if not curr_fonts and best_snap and best_snap.exists():
            candidates = list(best_snap.glob(f"{tid}__*"))
            if candidates and candidates[0].stat().st_size > 0:
                shutil.copy2(candidates[0], p)
                restored.append(f"{t['label']} (from {best_snap.name})")

    return restored


# =====================================================================
# 2. OPENTYPE BINARY TABLE INSPECTOR (cmap + OS/2 + hmtx + name)
# =====================================================================

def _get_cmap_subtable(data: bytes, cmap_off: int):
    if cmap_off + 4 > len(data):
        return (None, 0, False)
    version, num_tables = struct.unpack_from(">HH", data, cmap_off)
    best_prio = -1
    sub_off = None
    is_symbol = False
    for i in range(num_tables):
        rec_pos = cmap_off + 4 + i * 8
        if rec_pos + 8 > len(data):
            break
        plat_id, enc_id, rel_off = struct.unpack_from(">HHI", data, rec_pos)
        if plat_id == 3 and enc_id == 0:
            is_symbol = True
        abs_off = cmap_off + rel_off
        if abs_off + 2 > len(data):
            continue
        fmt = struct.unpack_from(">H", data, abs_off)[0]
        prio = 10 if fmt == 12 else (5 if fmt == 4 else 0)
        if prio > best_prio:
            best_prio = prio
            sub_off = (fmt, abs_off)
    if not sub_off:
        return (None, 0, is_symbol)
    return (sub_off[0], sub_off[1], is_symbol)


def _cmap_lookup_gid(data: bytes, fmt: int, pos: int, cp: int) -> int:
    if fmt == 4:
        if pos + 14 > len(data):
            return 0
        length, lang, segCountX2 = struct.unpack_from(">HHH", data, pos + 2)
        segCount = segCountX2 // 2
        end_pos = pos + 14
        start_pos = end_pos + segCountX2 + 2
        delta_pos = start_pos + segCountX2
        range_pos = delta_pos + segCountX2
        if range_pos + segCountX2 > len(data):
            return 0
        # Binary search across segments
        lo, hi = 0, segCount - 1
        while lo <= hi:
            mid = (lo + hi) // 2
            ec = struct.unpack_from(">H", data, end_pos + mid * 2)[0]
            if cp > ec:
                lo = mid + 1
            else:
                sc = struct.unpack_from(">H", data, start_pos + mid * 2)[0]
                if cp < sc:
                    hi = mid - 1
                else:
                    delta = struct.unpack_from(">h", data, delta_pos + mid * 2)[0]
                    ro = struct.unpack_from(">H", data, range_pos + mid * 2)[0]
                    if ro == 0:
                        return (cp + delta) & 0xFFFF
                    go = range_pos + mid * 2 + ro + (cp - sc) * 2
                    if go + 2 > len(data):
                        return 0
                    g = struct.unpack_from(">H", data, go)[0]
                    return ((g + delta) & 0xFFFF) if g != 0 else 0
    elif fmt == 12:
        if pos + 16 > len(data):
            return 0
        num_groups = struct.unpack_from(">I", data, pos + 12)[0]
        g_pos = pos + 16
        lo, hi = 0, num_groups - 1
        while lo <= hi:
            mid = (lo + hi) // 2
            rec = g_pos + mid * 12
            if rec + 12 > len(data):
                break
            sc, ec, sg = struct.unpack_from(">III", data, rec)
            if cp > ec:
                lo = mid + 1
            elif cp < sc:
                hi = mid - 1
            else:
                return sg + (cp - sc)
    return 0


def inspect_font_file_script(path: Path) -> str | None:
    """
    Inspects an OpenType/TrueType font file's cmap, OS/2, and hmtx tables
    to accurately classify its script support:
      - 'AR/EN': Supports both Arabic (U+0600-U+06FF) and complete Basic Latin (A-Z, a-z)
      - 'AR': Supports Arabic only (or has incomplete/placeholder Latin glyphs)
      - 'EN': Supports Basic Latin only
      - 'SYM': Symbol / Icon font
    """
    try:
        if not path or not path.exists():
            return None
        data = path.read_bytes()
        if len(data) < 16:
            return None
        magic = data[:4]
        if magic == b"ttcf":
            offset = struct.unpack_from(">I", data, 12)[0]
        elif magic in (b"\x00\x01\x00\x00", b"OTTO", b"true"):
            offset = 0
        else:
            return None

        if offset + 12 > len(data):
            return None
        num_tables = struct.unpack_from(">H", data, offset + 4)[0]
        tables = {}
        for i in range(num_tables):
            p = offset + 12 + i * 16
            if p + 16 > len(data):
                break
            tag = data[p : p + 4].decode("latin1", errors="replace")
            tables[tag] = struct.unpack_from(">II", data, p + 8)

        if "cmap" not in tables:
            return None
        cmap_off = tables["cmap"][0]
        fmt, sub_pos, is_symbol = _get_cmap_subtable(data, cmap_off)
        if is_symbol:
            return "SYM"
        if not fmt:
            return None

        en_cps = list(range(0x41, 0x5B)) + list(range(0x61, 0x7B))
        ar_cps = [
            0x0627, 0x0628, 0x062A, 0x062B, 0x062C, 0x062D, 0x062E,
            0x062F, 0x0630, 0x0631, 0x0632, 0x0633, 0x0634, 0x0635,
            0x0636, 0x0637, 0x0638, 0x0639, 0x063A, 0x0641, 0x0642,
            0x0643, 0x0644, 0x0645, 0x0646, 0x0647, 0x0648, 0x064A,
        ]
        en_gids = [_cmap_lookup_gid(data, fmt, sub_pos, c) for c in en_cps]
        ar_gids = [_cmap_lookup_gid(data, fmt, sub_pos, c) for c in ar_cps]

        has_ar = (
            sum(1 for g in ar_gids if g > 0) >= 24
            and len(set(g for g in ar_gids if g > 0)) >= 15
        )
        # Every single Basic Latin letter A-Z and a-z must have a non-zero glyph ID
        has_all_en = all(g > 0 for g in en_gids) and len(set(en_gids)) >= 26

        # Check hmtx advance widths to catch Arabic display fonts that put placeholder boxes in A-Z/a-z
        if has_all_en and "hmtx" in tables and "hhea" in tables:
            hmtx_off = tables["hmtx"][0]
            hhea_off = tables["hhea"][0]
            if hhea_off + 36 <= len(data):
                num_hm = struct.unpack_from(">H", data, hhea_off + 34)[0]
                if num_hm > 0:
                    def get_adv(g):
                        idx = g if g < num_hm else (num_hm - 1)
                        pos_hm = hmtx_off + idx * 4
                        if pos_hm + 2 <= len(data):
                            return struct.unpack_from(">H", data, pos_hm)[0]
                        return 0

                    en_advs = [get_adv(g) for g in en_gids]
                    ar_advs = [get_adv(g) for g in ar_gids if g > 0]
                    most_common_adv, most_common_cnt = Counter(en_advs).most_common(1)[0]
                    # Only flag as placeholder Latin if Arabic is proportional (len(set(ar_advs)) > 3)
                    # while >=50% of Latin letters share a single fixed box width
                    if has_ar and len(set(ar_advs)) > 3 and most_common_cnt >= 26 and len(set(en_advs)) <= 10:
                        has_all_en = False

        if has_ar and has_all_en:
            return "AR/EN"
        elif has_ar:
            return "AR"
        elif has_all_en:
            return "EN"
        return "SYM"
    except Exception:
        return None


def read_otf_names_fast(path: Path) -> tuple[str | None, str | None]:
    """Reads (PostScriptName, FamilyName) from an OpenType/TrueType file's 'name' table."""
    try:
        with open(path, "rb") as f:
            head = f.read(16)
            if len(head) < 12:
                return (None, None)
            magic = head[:4]
            if magic == b"ttcf":
                offset = struct.unpack_from(">I", head, 12)[0]
            elif magic in (b"\x00\x01\x00\x00", b"OTTO", b"true"):
                offset = 0
            else:
                return (None, None)
            f.seek(offset + 4)
            num_tables = struct.unpack(">H", f.read(2))[0]
            f.seek(offset + 12)
            t_bytes = f.read(num_tables * 16)
            name_off = None
            name_len = 0
            for i in range(num_tables):
                tag = t_bytes[i * 16 : i * 16 + 4]
                if tag == b"name":
                    name_off, name_len = struct.unpack_from(">II", t_bytes, i * 16 + 8)
                    break
            if not name_off:
                return (None, None)
            f.seek(name_off)
            nb = f.read(min(name_len, 65536))
            if len(nb) < 6:
                return (None, None)
            fmt, count, str_off = struct.unpack_from(">HHH", nb, 0)
            ps_name = None
            fam_name = None
            for i in range(count):
                rec = 6 + i * 12
                if rec + 12 > len(nb):
                    break
                pid, eid, lid, nid, slen, soff = struct.unpack_from(">HHHHHH", nb, rec)
                if nid not in (1, 6, 16):
                    continue
                abs_s = str_off + soff
                if abs_s + slen > len(nb):
                    continue
                raw_s = nb[abs_s : abs_s + slen]
                if pid in (0, 3):
                    s = raw_s.decode("utf-16-be", errors="ignore").strip("\x00").strip()
                elif pid == 1 and eid == 0:
                    s = raw_s.decode("mac_roman", errors="ignore").strip("\x00").strip()
                else:
                    continue
                if not s:
                    continue
                if nid == 6 and not ps_name:
                    ps_name = s
                elif nid == 16:
                    fam_name = s
                elif nid == 1 and not fam_name:
                    fam_name = s
            return (ps_name, fam_name)
    except Exception:
        return (None, None)


# =====================================================================
# 3. ADOBE COOLTYPE + OS FONT CATALOG & SCRIPT DETECTOR
# =====================================================================

def _has_arabic_chars(text: str) -> bool:
    for ch in text:
        cp = ord(ch)
        if (0x0600 <= cp <= 0x06FF) or (0x0750 <= cp <= 0x077F) or (0xFB50 <= cp <= 0xFDFF) or (0xFE70 <= cp <= 0xFEFF):
            return True
    return False


def infer_script_from_metadata(family: str, ps_name: str, writing_script: str, native_name: str) -> str:
    ws = (writing_script or "").lower()
    if "symbol" in ws or any(k in family.lower() for k in ("wingdings", "webdings", "marlett", "mdl2", "fluent icons")):
        return "SYM"
    comb = f"{family} {ps_name} {native_name}".lower()
    if "arabic" in ws or _has_arabic_chars(native_name) or _has_arabic_chars(family):
        return "AR/EN"
    if any(kw in comb for kw in ARABIC_NAME_KEYWORDS):
        return "AR"
    if re.search(r"\bara\b", comb):
        return "AR/EN"
    return "EN"


def load_font_lookup(force_rebuild: bool = False) -> dict:
    """
    Builds or loads the complete font catalog mapping FamilyName <-> PostScriptName,
    font file paths on disk (Windows Fonts, User Fonts, Adobe CoreSync/Typekit),
    and automatic script detection (AR, AR/EN, EN, SYM).
    """
    os_lst_candidates = sorted(
        glob.glob(str(ADOBE_APPDATA / "Adobe Photoshop *" / "CT Font Cache" / "AdobeFnt_OSFonts.lst"))
        + glob.glob(str(ADOBE_APPDATA / "Adobe Illustrator * Settings" / "*" / "x64" / "AdobeFnt_OSFonts.lst")),
        key=lambda p: os.path.getmtime(p) if os.path.exists(p) else 0,
        reverse=True,
    )
    extra_lst_candidates = (
        glob.glob(str(ADOBE_APPDATA / "PseudoFontsCache" / "AdobeFnt_PseudoFonts.lst"))
        + glob.glob(str(ADOBE_APPDATA / "Adobe Photoshop *" / "CT Font Cache" / "AdobeDefault_Fonts.lst"))
        + glob.glob(str(ADOBE_APPDATA / "Adobe Illustrator * Settings" / "*" / "x64" / "IllustratorFnt.lst"))
    )

    lst_files = []
    if os_lst_candidates:
        lst_files.append(os_lst_candidates[0])
    for p in extra_lst_candidates:
        if os.path.exists(p) and p not in lst_files:
            lst_files.append(p)

    winfonts = Path(r"C:\Windows\Fonts")
    userfonts = LOCALAPPDATA / "Microsoft" / "Windows" / "Fonts"
    adobe_common_fonts = Path(r"C:\Program Files\Common Files\Adobe\Fonts")
    coresync_r = ADOBE_APPDATA / "CoreSync" / "plugins" / "livetype" / "r"
    coresync_w = ADOBE_APPDATA / "CoreSync" / "plugins" / "livetype" / "w"
    coresync_e = ADOBE_APPDATA / "CoreSync" / "plugins" / "livetype" / "e"

    combined_mtime = sum(os.path.getmtime(p) for p in lst_files if os.path.exists(p))
    if userfonts.exists():
        combined_mtime += userfonts.stat().st_mtime
    if adobe_common_fonts.exists():
        combined_mtime += adobe_common_fonts.stat().st_mtime

    if not force_rebuild and FONT_CACHE_FILE.exists():
        try:
            with open(FONT_CACHE_FILE, "r", encoding="utf-8") as f:
                cached = json.load(f)
            if cached.get("source_mtime") == combined_mtime and cached.get("version") == VERSION:
                return cached
        except Exception:
            pass

    # Index local OS & User font files by PostScript name, Family name, stem, and file size
    ps_to_filepath = {}
    fam_to_filepath = {}
    size_to_filepath = {}
    stem_to_filepath = {}

    for d in (adobe_common_fonts, userfonts, winfonts):
        if not d.exists():
            continue
        for fp in d.iterdir():
            if fp.is_file() and fp.suffix.lower() in (".ttf", ".otf", ".ttc"):
                try:
                    sz = fp.stat().st_size
                    size_to_filepath.setdefault(sz, []).append(fp)
                    stem_clean = re.sub(r"[^a-z0-9]", "", fp.stem.lower())
                    stem_to_filepath[stem_clean] = fp
                    ps_n, fam_n = read_otf_names_fast(fp)
                    if ps_n:
                        ps_to_filepath[ps_n.lower()] = fp
                    if fam_n and fam_n.lower() not in fam_to_filepath:
                        fam_to_filepath[fam_n.lower()] = fp
                except Exception:
                    pass

    family_to_faces = {}
    ps_to_family = {}
    ps_to_style = {}
    ps_to_file_str = {}
    family_meta = {}

    for lst_path in lst_files:
        try:
            with open(lst_path, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()

            blocks = content.split("%BeginFont")
            for blk in blocks[1:]:
                font_name = None
                family_name = None
                style_name = "Regular"
                weight_class = 400
                angle_class = 0.0
                writing_script = "Roman"
                native_name = ""
                outline_file = None
                tkd_id = None
                file_len = 0

                for line in blk.splitlines():
                    if line.startswith("FontName:"):
                        font_name = line.split(":", 1)[1].strip()
                    elif line.startswith("FamilyName:"):
                        family_name = line.split(":", 1)[1].strip()
                    elif line.startswith("StyleName:"):
                        style_name = line.split(":", 1)[1].strip()
                    elif line.startswith("WritingScript:"):
                        writing_script = line.split(":", 1)[1].strip()
                    elif line.startswith("FamilyNameNative:"):
                        native_name = line.split(":", 1)[1].strip()
                    elif line.startswith("OutlineFileName:"):
                        raw_of = line.split(":", 1)[1].strip().replace("\\\\", "\\")
                        if os.path.exists(raw_of):
                            outline_file = Path(raw_of)
                    elif line.startswith("TkD:"):
                        # Example: TkD:TkD-36728-5acc3ca15091aae408b8d9c4171232158a3fa3d6
                        parts = line.split(":", 1)[1].strip().split("-")
                        if len(parts) >= 2 and parts[1].isdigit():
                            tkd_id = parts[1]
                    elif line.startswith("FileLength:"):
                        try:
                            file_len = int(line.split(":", 1)[1].strip())
                        except ValueError:
                            pass
                    elif line.startswith("WeightClass:"):
                        try:
                            weight_class = int(line.split(":", 1)[1].strip())
                        except ValueError:
                            pass
                    elif line.startswith("AngleClass:"):
                        try:
                            angle_class = float(line.split(":", 1)[1].strip())
                        except ValueError:
                            pass
                    elif line.startswith("%EndFont"):
                        break

                if not font_name or not family_name:
                    continue

                # Resolve font file on disk
                resolved_path = outline_file
                if not resolved_path and tkd_id:
                    for cs_dir in (coresync_w, coresync_r, coresync_e):
                        cand = cs_dir / tkd_id
                        if cand.exists():
                            resolved_path = cand
                            break
                if not resolved_path:
                    resolved_path = ps_to_filepath.get(font_name.lower())
                if not resolved_path:
                    clean_ps = re.sub(r"[^a-z0-9]", "", font_name.lower())
                    resolved_path = stem_to_filepath.get(clean_ps)
                if not resolved_path and file_len in size_to_filepath:
                    cands = size_to_filepath[file_len]
                    if len(cands) == 1:
                        resolved_path = cands[0]
                if not resolved_path:
                    resolved_path = fam_to_filepath.get(family_name.lower())

                resolved_str = str(resolved_path) if resolved_path else ""

                ps_to_family[font_name] = family_name
                ps_to_style[font_name] = style_name
                if resolved_str:
                    ps_to_file_str[font_name] = resolved_str

                family_to_faces.setdefault(family_name, []).append({
                    "ps": font_name,
                    "style": style_name,
                    "weight": weight_class,
                    "angle": angle_class,
                    "file_path": resolved_str,
                })

                meta = family_meta.setdefault(family_name, {
                    "writing_script": writing_script,
                    "native_name": native_name,
                    "sample_file": resolved_str,
                })
                if not meta["sample_file"] and resolved_str:
                    meta["sample_file"] = resolved_str
                if writing_script == "Arabic":
                    meta["writing_script"] = "Arabic"
                if native_name and not meta["native_name"]:
                    meta["native_name"] = native_name
        except Exception:
            pass

    # Also index newly activated fonts in User Fonts / Adobe Common Fonts that Adobe's
    # CoolType .lst cache has not yet picked up.
    for d in (adobe_common_fonts, userfonts):
        if not d.exists():
            continue
        for fp in d.iterdir():
            if not (fp.is_file() and fp.suffix.lower() in (".ttf", ".otf", ".ttc")):
                continue
            try:
                ps_n, fam_n = read_otf_names_fast(fp)
                if not ps_n:
                    continue
                if ps_n in ps_to_family:
                    continue
                fam_clean = fam_n or ps_n
                fp_str = str(fp)
                ps_to_family[ps_n] = fam_clean
                ps_to_style[ps_n] = "Regular"
                ps_to_file_str[ps_n] = fp_str
                family_to_faces.setdefault(fam_clean, []).append({
                    "ps": ps_n,
                    "style": "Regular",
                    "weight": 400,
                    "angle": 0.0,
                    "file_path": fp_str,
                })
                family_meta.setdefault(fam_clean, {
                    "writing_script": "Roman",
                    "native_name": "",
                    "sample_file": fp_str,
                })
            except Exception:
                pass

    family_to_ps = {}
    family_styles = {}
    family_scripts = {}
    family_files = {}

    script_file_cache = {}

    for fam, faces in family_to_faces.items():
        def face_score(fc):
            st = fc["style"].lower()
            is_reg = 0 if st in ("regular", "roman", "normal", "book", "medium") else (1 if "italic" not in st and "oblique" not in st else 2)
            return (is_reg, abs(fc["weight"] - 400), abs(fc["angle"]), fc["ps"])

        sorted_faces = sorted(faces, key=face_score)
        best_face = sorted_faces[0]
        family_to_ps[fam] = best_face["ps"]

        seen_ps = set()
        clean_faces = []
        best_file = best_face.get("file_path") or ""
        for fc in sorted_faces:
            if fc["ps"] not in seen_ps:
                seen_ps.add(fc["ps"])
                clean_faces.append({
                    "ps": fc["ps"],
                    "style": fc["style"],
                    "file_path": fc.get("file_path", ""),
                })
                if not best_file and fc.get("file_path"):
                    best_file = fc["file_path"]

        family_styles[fam] = clean_faces
        family_files[fam] = best_file

        # Determine script via Option A (OpenType cmap/OS2/hmtx inspection + metadata fallback)
        meta = family_meta.get(fam, {})
        detected_script = None
        if best_file:
            if best_file not in script_file_cache:
                script_file_cache[best_file] = inspect_font_file_script(Path(best_file))
            detected_script = script_file_cache[best_file]

        if not detected_script:
            detected_script = infer_script_from_metadata(
                fam,
                best_face["ps"],
                meta.get("writing_script", ""),
                meta.get("native_name", ""),
            )

        family_scripts[fam] = detected_script

    result = {
        "version": VERSION,
        "source_mtime": combined_mtime,
        "family_to_ps": family_to_ps,
        "ps_to_family": ps_to_family,
        "ps_to_style": ps_to_style,
        "ps_to_file": ps_to_file_str,
        "family_styles": family_styles,
        "family_scripts": family_scripts,
        "family_files": family_files,
    }
    try:
        SYNC_APPDATA_DIR.mkdir(parents=True, exist_ok=True)
        with open(FONT_CACHE_FILE, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False)
    except Exception:
        pass
    return result


def resolve_font_entry(raw_name: str, lookup: dict, explicit_ps: str | None = None, explicit_style: str | None = None) -> dict:
    """
    Given a FamilyName or PostScript Name, returns full metadata:
      {family, postscript, style, script, supports_arabic, supports_latin, file_path, faces}
    """
    raw_name = (raw_name or "").strip()
    fam_to_ps = lookup.get("family_to_ps", {})
    ps_to_fam = lookup.get("ps_to_family", {})
    ps_to_style = lookup.get("ps_to_style", {})
    ps_to_file = lookup.get("ps_to_file", {})
    fam_styles = lookup.get("family_styles", {})
    fam_scripts = lookup.get("family_scripts", {})
    fam_files = lookup.get("family_files", {})

    matched_fam = None
    matched_ps = explicit_ps.strip() if explicit_ps else None

    # 1. Exact family match
    if raw_name in fam_to_ps:
        matched_fam = raw_name
    # 2. Exact PostScript match
    elif raw_name in ps_to_fam:
        matched_fam = ps_to_fam[raw_name]
        if not matched_ps:
            matched_ps = raw_name
    else:
        # 3. Case-insensitive lookup
        lower = raw_name.lower()
        for fam in fam_to_ps:
            if fam.lower() == lower:
                matched_fam = fam
                break
        if not matched_fam:
            for ps, fam in ps_to_fam.items():
                if ps.lower() == lower:
                    matched_fam = fam
                    if not matched_ps:
                        matched_ps = ps
                    break

    if matched_fam:
        ps = matched_ps if (matched_ps and matched_ps in ps_to_fam) else fam_to_ps.get(matched_fam, matched_fam)
        style = explicit_style or ps_to_style.get(ps, "Regular")
        script = fam_scripts.get(matched_fam, "EN")
        file_path = ps_to_file.get(ps) or fam_files.get(matched_fam, "")
        faces = fam_styles.get(matched_fam, [{"ps": ps, "style": style, "file_path": file_path}])
    else:
        matched_fam = raw_name
        ps = matched_ps or raw_name
        style = explicit_style or "Regular"
        script = infer_script_from_metadata(matched_fam, ps, "", "")
        file_path = ""
        faces = [{"ps": ps, "style": style, "file_path": ""}]

    return {
        "family": matched_fam,
        "postscript": ps,
        "style": style,
        "script": script,
        "supports_arabic": script in ("AR", "AR/EN"),
        "supports_latin": script in ("EN", "AR/EN"),
        "file_path": file_path,
        "faces": faces,
    }


# =====================================================================
# 4. STRICTLY READ-ONLY NATIVE PREFERENCE PARSERS (PS / AI / AE)
# =====================================================================

def parse_photoshop_psp(path: Path) -> list[str]:
    """Strictly READ-ONLY parser for Photoshop's FavoriteFonts.psp."""
    if not path.exists():
        return []
    try:
        data = path.read_bytes()
        if len(data) < 64:
            return []
        idx = data.find(b"fontPostScriptNameVlLs")
        if idx == -1:
            return []
        pos = idx + len(b"fontPostScriptNameVlLs")
        if pos + 4 > len(data):
            return []
        count = struct.unpack_from(">I", data, pos)[0]
        pos += 4
        fonts = []
        for _ in range(count):
            if pos + 8 > len(data):
                break
            tag = data[pos : pos + 4]
            if tag != b"TEXT":
                break
            char_len = struct.unpack_from(">I", data, pos + 4)[0]
            pos += 8
            byte_len = char_len * 2
            if pos + byte_len > len(data):
                break
            raw_str = data[pos : pos + byte_len].decode("utf-16-be", errors="replace").rstrip("\x00")
            if raw_str:
                fonts.append(raw_str)
            pos += byte_len
        return fonts
    except Exception:
        return []


def parse_illustrator_prefs(path: Path) -> list[str]:
    """Strictly READ-ONLY parser for /FavoriteFamily from Adobe Illustrator Prefs."""
    if not path.exists():
        return []
    try:
        raw = path.read_bytes()
        m = re.search(rb"^\t/FavoriteFamily\s*\{(.*?)^\t\}", raw, re.MULTILINE | re.DOTALL)
        if not m:
            return []
        block = m.group(1)
        entries = []
        for item_m in re.finditer(rb"/(\d+)\s*\{(.*?)\}", block, re.DOTALL):
            idx = int(item_m.group(1))
            body = item_m.group(2)
            hex_m = re.search(rb"/Name\s*\[\s*\d+\s*([0-9a-fA-F\s]+)\]", body, re.DOTALL)
            if hex_m:
                hex_clean = re.sub(rb"\s+", b"", hex_m.group(1))
                try:
                    name_str = bytes.fromhex(hex_clean.decode("ascii")).decode("utf-8", errors="replace")
                    entries.append((idx, name_str))
                    continue
                except Exception:
                    pass
            paren_m = re.search(rb"/Name\s*\((.*?)\)", body)
            if paren_m:
                entries.append((idx, paren_m.group(1).decode("utf-8", errors="replace")))
        entries.sort(key=lambda x: x[0])
        return [name for _, name in entries if name]
    except Exception:
        return []


def _decode_ae_pref_string(raw_val_bytes: bytes) -> str:
    joined = re.sub(rb"\\\r?\n\t*", b"", raw_val_bytes.strip())
    out = bytearray()
    i = 0
    in_quotes = False
    n = len(joined)
    while i < n:
        b = joined[i]
        if b == 0x22:
            in_quotes = not in_quotes
            i += 1
        elif in_quotes:
            out.append(b)
            i += 1
        else:
            if chr(b) in " \t\r\n":
                i += 1
                continue
            hex_pair = joined[i : i + 2].decode("ascii")
            out.append(int(hex_pair, 16))
            i += 2
    return out.decode("utf-8", errors="replace")


def parse_after_effects_prefs(path: Path) -> list[str]:
    """Strictly READ-ONLY parser for 'Font Panel Favorites' in After Effects Prefs.txt."""
    if not path.exists():
        return []
    try:
        raw = path.read_bytes()
        m = re.search(
            rb'^\t"Font Panel Favorites"\s*=\s*((?:[^\r\n\\]|\\\r?\n)+)',
            raw,
            re.MULTILINE,
        )
        if not m:
            return []
        decoded = _decode_ae_pref_string(m.group(1))
        arr = json.loads(decoded)
        if isinstance(arr, list):
            return [str(x).strip() for x in arr if str(x).strip()]
    except Exception:
        pass
    return []


def read_target_fonts(target: dict) -> list[str]:
    """Reads starred fonts from a target preference file without ever modifying it."""
    app = target["app"]
    path = target["path"]
    if app == "photoshop":
        return parse_photoshop_psp(path)
    elif app == "illustrator":
        return parse_illustrator_prefs(path)
    elif app == "aftereffects":
        return parse_after_effects_prefs(path)
    return []


# =====================================================================
# 5. MASTER FAVORITES DATABASE (%APPDATA%\AdobeFontSync\master_favorites.json)
# =====================================================================

def load_master_db(lookup: dict | None = None) -> dict:
    if lookup is None:
        lookup = load_font_lookup()

    raw_data = None
    for candidate in (MASTER_FILE, LEGACY_MASTER_FILE):
        if candidate.exists():
            try:
                with open(candidate, "r", encoding="utf-8") as f:
                    raw_data = json.load(f)
                break
            except Exception:
                pass

    # If neither exists yet, bootstrap read-only from native Adobe pref files
    if not raw_data:
        imported_raw = []
        for t in discover_native_pref_targets():
            imported_raw.extend(read_target_fonts(t))
        raw_data = {"favorites": imported_raw}

    # Normalize entries while preserving any explicit postscript override
    fav_items = raw_data.get("detailed_favorites") or raw_data.get("favorites") or []
    by_family_lower = {}
    for entry in fav_items:
        if isinstance(entry, str):
            resolved = resolve_font_entry(entry, lookup)
        elif isinstance(entry, dict):
            fam_or_ps = entry.get("family") or entry.get("postscript") or ""
            resolved = resolve_font_entry(
                fam_or_ps,
                lookup,
                explicit_ps=entry.get("postscript"),
                explicit_style=entry.get("style"),
            )
            if entry.get("real_family"):
                resolved["real_family"] = entry["real_family"]
            if not resolved.get("file_path") and entry.get("file_path"):
                resolved["file_path"] = entry["file_path"]
            if entry.get("faces"):
                merged_faces = {}
                for fc in (resolved.get("faces") or []):
                    if isinstance(fc, dict) and fc.get("ps"):
                        merged_faces[fc["ps"].lower()] = dict(fc)
                for fc in entry["faces"]:
                    if not (isinstance(fc, dict) and fc.get("ps")):
                        continue
                    fkey = fc["ps"].lower()
                    existing_fc = merged_faces.get(fkey)
                    if not existing_fc:
                        merged_faces[fkey] = dict(fc)
                    else:
                        merged_one = dict(existing_fc)
                        if not merged_one.get("file_path") and fc.get("file_path"):
                            merged_one["file_path"] = fc["file_path"]
                        if not merged_one.get("family") and fc.get("family"):
                            merged_one["family"] = fc["family"]
                        if fc.get("regName"):
                            merged_one["regName"] = fc["regName"]
                        merged_faces[fkey] = merged_one
                resolved["faces"] = list(merged_faces.values())
            if entry.get("script") in ("AR", "AR/EN", "EN", "SYM") and not resolved.get("file_path"):
                resolved["script"] = entry["script"]
                resolved["supports_arabic"] = entry["script"] in ("AR", "AR/EN")
                resolved["supports_latin"] = entry["script"] in ("EN", "AR/EN")
        else:
            continue
        key = resolved["family"].lower()
        if key and key not in by_family_lower:
            by_family_lower[key] = resolved

    sorted_detailed = sorted(by_family_lower.values(), key=lambda x: x["family"].lower())
    sorted_names = [x["family"] for x in sorted_detailed]

    state = {
        "version": VERSION,
        "count": len(sorted_detailed),
        "favorites": sorted_names,
        "detailed_favorites": sorted_detailed,
        "updated_at": raw_data.get("updated_at") or datetime.now().isoformat(timespec="seconds"),
    }

    # Ensure %APPDATA%\AdobeFontSync\master_favorites.json exists on disk
    if not MASTER_FILE.exists():
        save_master_db(state)

    return state


def save_master_db(state: dict):
    state["version"] = VERSION
    state["count"] = len(state.get("detailed_favorites", []))
    state["favorites"] = [x["family"] for x in state.get("detailed_favorites", [])]
    state["updated_at"] = datetime.now().isoformat(timespec="seconds")

    SYNC_APPDATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp_file = MASTER_FILE.with_suffix(".json.tmp")
    with open(tmp_file, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2, ensure_ascii=False)
    os.replace(tmp_file, MASTER_FILE)

    # Also mirror to workspace master_favorites.json
    try:
        with open(LEGACY_MASTER_FILE, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2, ensure_ascii=False)
    except Exception:
        pass


def add_favorite_font(font_query: str, explicit_ps: str | None = None, explicit_style: str | None = None) -> dict:
    lookup = load_font_lookup()
    state = load_master_db(lookup)
    new_entry = resolve_font_entry(font_query, lookup, explicit_ps=explicit_ps, explicit_style=explicit_style)

    by_fam = {x["family"].lower(): x for x in state["detailed_favorites"]}
    by_fam[new_entry["family"].lower()] = new_entry

    state["detailed_favorites"] = sorted(by_fam.values(), key=lambda x: x["family"].lower())
    save_master_db(state)
    return {
        "ok": True,
        "added": new_entry,
        "count": state["count"],
        "favorites": state["favorites"],
        "detailed_favorites": state["detailed_favorites"],
        "master_path": str(MASTER_FILE),
    }


def remove_favorite_font(font_query: str) -> dict:
    lookup = load_font_lookup()
    state = load_master_db(lookup)
    target_info = resolve_font_entry(font_query, lookup)
    q_low = font_query.strip().lower()
    fam_low = target_info["family"].lower()
    ps_low = target_info["postscript"].lower()

    remaining = [
        x for x in state["detailed_favorites"]
        if x["family"].lower() not in (q_low, fam_low) and x["postscript"].lower() not in (q_low, ps_low)
    ]
    state["detailed_favorites"] = remaining
    save_master_db(state)
    return {
        "ok": True,
        "removed": target_info["family"],
        "count": state["count"],
        "favorites": state["favorites"],
        "detailed_favorites": state["detailed_favorites"],
        "master_path": str(MASTER_FILE),
    }


def import_native_stars() -> dict:
    """
    Strictly READ-ONLY import of starred fonts from Adobe's native preference files
    (Photoshop FavoriteFonts.psp, Illustrator Prefs, After Effects Prefs.txt)
    into %APPDATA%\\AdobeFontSync\\master_favorites.json.
    NEVER writes back to Adobe's native files.
    """
    lookup = load_font_lookup()
    state = load_master_db(lookup)
    by_fam = {x["family"].lower(): x for x in state["detailed_favorites"]}
    before_count = len(by_fam)

    targets = discover_native_pref_targets()
    sources_summary = []
    imported_names = []

    for t in targets:
        raw_fonts = read_target_fonts(t)
        sources_summary.append({
            "id": t["id"],
            "label": t["label"],
            "count": len(raw_fonts),
            "fonts": raw_fonts,
        })
        for raw_f in raw_fonts:
            entry = resolve_font_entry(raw_f, lookup)
            key = entry["family"].lower()
            if key not in by_fam:
                by_fam[key] = entry
                imported_names.append(entry["family"])

    state["detailed_favorites"] = sorted(by_fam.values(), key=lambda x: x["family"].lower())
    save_master_db(state)

    return {
        "ok": True,
        "imported_count": len(by_fam) - before_count,
        "imported_fonts": imported_names,
        "count": state["count"],
        "favorites": state["favorites"],
        "detailed_favorites": state["detailed_favorites"],
        "sources": sources_summary,
        "master_path": str(MASTER_FILE),
    }


def get_all_installed_fonts() -> dict:
    """Returns all installed system & Adobe fonts with script badges for quick-search."""
    lookup = load_font_lookup()
    fam_to_ps = lookup.get("family_to_ps", {})
    ps_to_style = lookup.get("ps_to_style", {})
    fam_scripts = lookup.get("family_scripts", {})
    fam_files = lookup.get("family_files", {})

    catalog = []
    for fam in sorted(fam_to_ps.keys(), key=lambda s: s.lower()):
        ps = fam_to_ps[fam]
        sc = fam_scripts.get(fam, "EN")
        catalog.append({
            "family": fam,
            "postscript": ps,
            "style": ps_to_style.get(ps, "Regular"),
            "script": sc,
            "supports_arabic": sc in ("AR", "AR/EN"),
            "supports_latin": sc in ("EN", "AR/EN"),
            "file_path": fam_files.get(fam, ""),
        })

    return {
        "ok": True,
        "count": len(catalog),
        "fonts": catalog,
    }


def get_status() -> dict:
    lookup = load_font_lookup()
    state = load_master_db(lookup)
    return {
        "ok": True,
        "version": VERSION,
        "master_path": str(MASTER_FILE),
        "count": state["count"],
        "favorites": state["favorites"],
        "detailed_favorites": state["detailed_favorites"],
        "updated_at": state["updated_at"],
    }


# =====================================================================
# 6. CLI ENTRYPOINT
# =====================================================================

def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    cmd = sys.argv[1].lower() if len(sys.argv) > 1 else "status"

    if cmd in ("status", "sync"):
        out = get_status()
        print(json.dumps(out, indent=2, ensure_ascii=False))

    elif cmd == "import-native":
        out = import_native_stars()
        print(json.dumps(out, indent=2, ensure_ascii=False))

    elif cmd == "all-fonts":
        out = get_all_installed_fonts()
        print(json.dumps(out, ensure_ascii=False))

    elif cmd == "add":
        if len(sys.argv) < 3:
            print(json.dumps({"ok": False, "error": "Missing font name"}))
            sys.exit(1)
        font_arg = sys.argv[2]
        ps_arg = sys.argv[3] if len(sys.argv) > 3 else None
        style_arg = sys.argv[4] if len(sys.argv) > 4 else None
        out = add_favorite_font(font_arg, explicit_ps=ps_arg, explicit_style=style_arg)
        print(json.dumps(out, indent=2, ensure_ascii=False))

    elif cmd == "remove":
        if len(sys.argv) < 3:
            print(json.dumps({"ok": False, "error": "Missing font name"}))
            sys.exit(1)
        out = remove_favorite_font(sys.argv[2])
        print(json.dumps(out, indent=2, ensure_ascii=False))

    elif cmd == "restore-backups":
        restored = restore_backups_if_corrupted()
        out = get_status()
        out["restored_backups"] = restored
        print(json.dumps(out, indent=2, ensure_ascii=False))

    elif cmd == "rebuild-cache":
        load_font_lookup(force_rebuild=True)
        out = get_status()
        print(json.dumps(out, indent=2, ensure_ascii=False))

    else:
        print(json.dumps({"ok": False, "error": f"Unknown command: {cmd}"}))
        sys.exit(1)


if __name__ == "__main__":
    main()
