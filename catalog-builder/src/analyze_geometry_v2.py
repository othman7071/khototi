#!/usr/bin/env python3
"""
Phase M1 — Layer 1 Offline Glyph Geometry & OpenType Deep Analyzer.

Persistent stdin/stdout JSON-lines worker that inspects local font files/archives
read-only using fontTools + cv2 + numpy (NO scipy/skimage/PIL.ImageDraw).

Extracts:
  - True multi-face & fvar weightMin/weightMax and width axes
  - Deterministic OpenType & Arabic technical flags (Section 5.2)
  - Real outline xHeightRatio + xHeightBasis ("latin" | "arabic")
  - Stroke contrastRatio via cv2.distanceTransform medial-axis ridge diameters
  - widthRatio / widthRatioMin / widthRatioMax
  - inkDensity & visualWeight (100..900)
  - isBrokenOrSymbol detection
  - Optional inline SVG outline preview (for pilot HTML review sheet)
"""
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
from xml.sax.saxutils import escape as xml_escape

import cv2
import numpy as np
from fontTools.pens.basePen import BasePen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTCollection, TTFont

SEVEN_ZIP_EXE = r"C:\Program Files\7-Zip\7z.exe"
FONT_MAGIC = (b"\x00\x01\x00\x00", b"OTTO", b"true", b"ttcf")

ARABIC_CORE_CPS = set(range(0x0621, 0x064B))  # ء..ي
TASHKEEL_CPS = (0x064E, 0x064F, 0x0650, 0x0651, 0x0652)
KASHIDA_CP = 0x0640
PERSIAN_CPS = (0x067E, 0x0686, 0x0698, 0x06AF)
URDU_CPS = (0x0679, 0x0688, 0x0691, 0x06D2)
KURDISH_CPS = (0x0695, 0x06B5, 0x06C6, 0x06CE)
ARABIC_NUM_CPS = tuple(range(0x0660, 0x066A))
LATIN_LETTER_CPS = list(range(0x0041, 0x005B)) + list(range(0x0061, 0x007B))

TRACKED_FEATURES = {
    "liga", "dlig", "smcp", "c2sc", "calt", "swsh", "cswh", "frac", "onum", "lnum", "kern"
}

LATIN_CONTRAST_CPS = (ord("O"), ord("H"), ord("n"), ord("e"))
ARABIC_CONTRAST_CPS = (0x0646, 0x0645, 0x0639, 0x0647, 0x0633, 0x0648)  # ن م ع ه س و
LATIN_WIDTH_CPS = (ord("H"), ord("O"), ord("n"), ord("o"), ord("a"), ord("e"))
ARABIC_WIDTH_CPS = (0x0628, 0x0633, 0x0645, 0x0639, 0x0647, 0x0627)  # ب س م ع ه ا
LATIN_CAP_CPS = (ord("H"), ord("I"), ord("E"), ord("T"))
ARABIC_BODY_CPS = (0x0633, 0x0647, 0x062F, 0x0645, 0x0628, 0x0646)  # س ه د م ب ن
ARABIC_ALEF_CPS = (0x0627, 0x0644)  # ا ل


class FlatteningPen(BasePen):
    """Converts TrueType/CFF vector outlines (with components) into polygon lists."""

    def __init__(self, glyph_set, curve_steps=10):
        super().__init__(glyph_set)
        self.curve_steps = curve_steps
        self.contours = []
        self._current = None
        self._last = (0.0, 0.0)

    def _moveTo(self, pt):
        if self._current and len(self._current) >= 3:
            self.contours.append(self._current)
        self._current = [(float(pt[0]), float(pt[1]))]
        self._last = self._current[0]

    def _lineTo(self, pt):
        p = (float(pt[0]), float(pt[1]))
        if self._current is None:
            self._current = [p]
        else:
            self._current.append(p)
        self._last = p

    def _qCurveToOne(self, p1, p2):
        x0, y0 = self._last
        x1, y1 = float(p1[0]), float(p1[1])
        x2, y2 = float(p2[0]), float(p2[1])
        steps = self.curve_steps
        if self._current is None:
            self._current = [(x0, y0)]
        for i in range(1, steps + 1):
            t = i / steps
            mt = 1.0 - t
            x = mt * mt * x0 + 2.0 * mt * t * x1 + t * t * x2
            y = mt * mt * y0 + 2.0 * mt * t * y1 + t * t * y2
            self._current.append((x, y))
        self._last = (x2, y2)

    def _curveToOne(self, p1, p2, p3):
        x0, y0 = self._last
        x1, y1 = float(p1[0]), float(p1[1])
        x2, y2 = float(p2[0]), float(p2[1])
        x3, y3 = float(p3[0]), float(p3[1])
        steps = self.curve_steps
        if self._current is None:
            self._current = [(x0, y0)]
        for i in range(1, steps + 1):
            t = i / steps
            mt = 1.0 - t
            mt2 = mt * mt
            t2 = t * t
            x = mt2 * mt * x0 + 3.0 * mt2 * t * x1 + 3.0 * mt * t2 * x2 + t2 * t * x3
            y = mt2 * mt * y0 + 3.0 * mt2 * t * y1 + 3.0 * mt * t2 * y2 + t2 * t * y3
            self._current.append((x, y))
        self._last = (x3, y3)

    def _closePath(self):
        if self._current and len(self._current) >= 3:
            self.contours.append(self._current)
        self._current = None

    def _endPath(self):
        if self._current and len(self._current) >= 3:
            self.contours.append(self._current)
        self._current = None


def collect_fonts(root_dir):
    out = []
    for r, dirs, files in os.walk(root_dir):
        dirs[:] = [d for d in dirs if d.lower() != "__macosx"]
        for fn in files:
            if not fn.startswith("._") and fn.lower().endswith((".ttf", ".otf", ".ttc")):
                out.append(os.path.join(r, fn))
    return out


def prioritize_font_files(paths, limit=80):
    if len(paths) <= limit:
        return paths

    def rank(p):
        low = os.path.basename(p).lower()
        if any(k in low for k in ("regular", "roman", "normal", "book")):
            return (0, len(low))
        if any(k in low for k in ("thin", "hairline", "ultralight", "extralight", "light", "black", "heavy", "ultra", "extrabold")):
            return (1, len(low))
        if any(k in low for k in ("condensed", "narrow", "compressed", "extended", "expanded", "wide")):
            return (2, len(low))
        if any(k in low for k in ("bold", "medium", "semibold", "demi")):
            return (3, len(low))
        return (4, len(low))

    return sorted(paths, key=rank)[:limit]


def get_glyph_bounds(glyph_set, glyph_name):
    try:
        pen = BoundsPen(glyph_set)
        glyph_set[glyph_name].draw(pen)
        return pen.bounds
    except Exception:
        return None


def glyph_height(glyph_set, cmap, cp):
    gname = cmap.get(cp)
    if not gname or gname == ".notdef" or gname not in glyph_set:
        return None
    b = get_glyph_bounds(glyph_set, gname)
    if not b:
        return None
    h = float(b[3] - b[1])
    return h if h > 1e-3 else None


def rasterize_glyph(glyph_set, glyph_name, target_h=128, pad=12, max_w=384):
    """Rasterizes a single glyph outline to uint8 mask using cv2.fillPoly even-odd parity."""
    if not glyph_name or glyph_name == ".notdef" or glyph_name not in glyph_set:
        return None, None
    b = get_glyph_bounds(glyph_set, glyph_name)
    if not b:
        return None, None
    x0, y0, x1, y1 = b
    gw = float(x1 - x0)
    gh = float(y1 - y0)
    if gw <= 1e-3 or gh <= 1e-3:
        return None, None

    scale = float(target_h) / gh
    w_px = int(np.ceil(gw * scale))
    h_px = int(np.ceil(gh * scale))
    if w_px < 4 or h_px < 4:
        return None, None
    if w_px + pad * 2 > max_w:
        scale = float(max_w - pad * 2) / gw
        w_px = int(np.ceil(gw * scale))
        h_px = int(np.ceil(gh * scale))
        if w_px < 4 or h_px < 4:
            return None, None

    fpen = FlatteningPen(glyph_set, curve_steps=10)
    try:
        glyph_set[glyph_name].draw(fpen)
    except Exception:
        return None, None
    if not fpen.contours:
        return None, None

    polys = []
    for contour in fpen.contours:
        if len(contour) < 3:
            continue
        arr = np.empty((len(contour), 2), dtype=np.int32)
        for idx, (px, py) in enumerate(contour):
            arr[idx, 0] = int(round((px - x0) * scale + pad))
            arr[idx, 1] = int(round((y1 - py) * scale + pad))
        polys.append(arr)

    if not polys:
        return None, None

    canvas_h = h_px + pad * 2
    canvas_w = w_px + pad * 2
    mask = np.zeros((canvas_h, canvas_w), dtype=np.uint8)
    # Single fillPoly call applies even-odd parity rule across all contours, preserving counters.
    cv2.fillPoly(mask, polys, 255)
    filled = int(np.count_nonzero(mask))
    if filled < 16:
        return None, None
    return mask, (w_px, h_px, filled, scale)


def measure_glyph_geometry(mask, meta):
    """Returns (contrast_ratio, ridge_median_px, ink_density) from a binary glyph mask."""
    w_px, h_px, filled, _ = meta
    bbox_area = max(1, w_px * h_px)
    ink_density = float(filled) / float(bbox_area)

    dist = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    kernel = np.ones((3, 3), dtype=np.uint8)
    dilated = cv2.dilate(dist, kernel)
    ridge = dist[(mask > 0) & (dist >= dilated - 1e-4) & (dist >= 1.5)]
    if ridge.size < 8:
        ridge = dist[(mask > 0) & (dist >= 1.0)]
    if ridge.size < 6:
        return None, None, ink_density

    diameters = ridge * 2.0
    p15 = float(np.percentile(diameters, 15))
    p50 = float(np.percentile(diameters, 50))
    p90 = float(np.percentile(diameters, 90))
    contrast_ratio = float(np.clip(p90 / max(p15, 1.0), 1.0, 12.0))
    return contrast_ratio, p50, ink_density


def estimate_visual_weight(stroke_rel, ink_density):
    """Maps normalized stroke thickness & ink density monotonically to 100..900."""
    if stroke_rel is None and ink_density is None:
        return None
    score = 0.0
    if stroke_rel is not None and ink_density is not None:
        # Typical stroke_rel (median diameter / 128): ~0.04 (Thin) .. ~0.34 (Black)
        # Typical ink_density: ~0.12 (Thin) .. ~0.68 (Black)
        s_norm = float(np.clip((stroke_rel - 0.03) / 0.30, 0.0, 1.0))
        d_norm = float(np.clip((ink_density - 0.12) / 0.54, 0.0, 1.0))
        score = 0.70 * s_norm + 0.30 * d_norm
    elif stroke_rel is not None:
        score = float(np.clip((stroke_rel - 0.03) / 0.30, 0.0, 1.0))
    else:
        score = float(np.clip((ink_density - 0.12) / 0.54, 0.0, 1.0))
    val = int(round((100.0 + 800.0 * score) / 10.0) * 10)
    return int(np.clip(val, 100, 900))


def build_preview_svg(tt, glyph_set, cmap, supports_arabic):
    """Builds a compact inline SVG of measured glyphs directly from fontTools outlines."""
    if supports_arabic:
        sample_cps = [0x0627, 0x0633, 0x0645, 0x0646]  # ا س م ن
    else:
        sample_cps = [ord("H"), ord("x"), ord("O"), ord("a")]

    items = []
    for cp in sample_cps:
        gname = cmap.get(cp)
        if gname and gname != ".notdef" and gname in glyph_set:
            items.append((cp, gname))

    if len(items) < 2:
        # Fallback to first few mapped drawable glyphs (helps symbol/icon fonts render!)
        items = []
        for cp, gname in sorted(cmap.items()):
            if cp < 0x21 or gname == ".notdef" or gname not in glyph_set:
                continue
            b = get_glyph_bounds(glyph_set, gname)
            if b and (b[2] - b[0]) > 1 and (b[3] - b[1]) > 1:
                items.append((cp, gname))
                if len(items) >= 4:
                    break

    if not items:
        return ""

    hmtx = tt["hmtx"].metrics if "hmtx" in tt else {}
    head = tt["head"] if "head" in tt else None
    upm = float(getattr(head, "unitsPerEm", 1000) or 1000)

    paths = []
    cursor_x = 0.0
    gap = upm * 0.14
    min_y = 0.0
    max_y = upm * 0.85

    for _, gname in items:
        b = get_glyph_bounds(glyph_set, gname)
        if not b:
            continue
        spen = SVGPathPen(glyph_set)
        try:
            glyph_set[gname].draw(spen)
        except Exception:
            continue
        d = spen.getCommands()
        if not d:
            continue
        adv = float(hmtx.get(gname, (b[2] - b[0], 0))[0] or (b[2] - b[0]))
        gw = float(b[2] - b[0])
        dx = cursor_x - float(b[0]) if b[0] < 0 else cursor_x
        min_y = min(min_y, float(b[1]))
        max_y = max(max_y, float(b[3]))
        paths.append(f'<path d="{xml_escape(d)}" transform="translate({dx:.1f},0)"/>')
        cursor_x += max(adv, gw) + gap

    if not paths:
        return ""

    total_w = max(100.0, cursor_x - gap)
    pad_x = total_w * 0.06
    pad_y = (max_y - min_y) * 0.14
    vb_y = -max_y - pad_y
    vb_h = max(100.0, (max_y - min_y) + pad_y * 2.0)
    vb_x = -pad_x
    vb_w = total_w + pad_x * 2.0

    # Flip Y inside inner group because font Y grows upward
    inner = "".join(paths)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb_x:.1f} {vb_y:.1f} {vb_w:.1f} {vb_h:.1f}" '
        f'preserveAspectRatio="xMidYMid meet" role="img" aria-label="glyph outline preview">'
        f'<g transform="scale(1,-1)" fill="currentColor">{inner}</g></svg>'
    )


def has_gpos_working_tashkeel(tt):
    if "GPOS" not in tt:
        return False
    try:
        fl = tt["GPOS"].table.FeatureList
        if not fl or not fl.FeatureRecord:
            return False
        for rec in fl.FeatureRecord:
            if rec.FeatureTag in ("mark", "mkmk"):
                feat = rec.Feature
                if feat and getattr(feat, "LookupListIndex", None):
                    if len(feat.LookupListIndex) > 0:
                        return True
    except Exception:
        return False
    return False


def is_pua_or_symbol_cp(cp):
    return (
        (0xE000 <= cp <= 0xF8FF)
        or (0xF0000 <= cp <= 0xFFFFD)
        or (0x100000 <= cp <= 0x10FFFD)
        or (0x2190 <= cp <= 0x2BFF)
        or (0x1F000 <= cp <= 0x1FAFF)
    )


def inspect_single_ttfont(tt, file_path):
    name_tbl = tt["name"] if "name" in tt else None
    subfamily = "Regular"
    if name_tbl:
        subfamily = (name_tbl.getDebugName(17) or name_tbl.getDebugName(2) or "Regular").strip()

    os2 = tt["OS/2"] if "OS/2" in tt else None
    post = tt["post"] if "post" in tt else None
    head = tt["head"] if "head" in tt else None

    weight_raw = int(getattr(os2, "usWeightClass", 400) or 400) if os2 else 400
    weight = int(np.clip(weight_raw, 100, 900))
    w_min, w_max = weight, weight

    width_raw = int(getattr(os2, "usWidthClass", 5) or 5) if os2 else 5
    width_bucket_os2 = 1 if width_raw <= 3 else (3 if width_raw >= 7 else 2)

    is_var = "fvar" in tt
    fvar_instances_count = 0
    wdth_axis_range = None
    if is_var:
        try:
            fvar = tt["fvar"]
            fvar_instances_count = len(getattr(fvar, "instances", []) or [])
            for ax in fvar.axes:
                if ax.axisTag == "wght":
                    ax_min = int(np.clip(round(float(ax.minValue)), 100, 900))
                    ax_max = int(np.clip(round(float(ax.maxValue)), 100, 900))
                    w_min = min(w_min, ax_min, ax_max)
                    w_max = max(w_max, ax_min, ax_max)
                elif ax.axisTag == "wdth":
                    wdth_axis_range = (float(ax.minValue), float(ax.maxValue), float(ax.defaultValue or 100.0))
        except Exception:
            pass

    italic_angle = float(getattr(post, "italicAngle", 0.0) or 0.0) if post else 0.0
    sub_low = subfamily.lower()
    has_italic = italic_angle < -1.0 or "italic" in sub_low or "oblique" in sub_low
    has_backslant = italic_angle > 1.0 or "backslant" in sub_low
    is_color = any(t in tt for t in ("COLR", "CPAL", "SVG ", "CBDT", "sbix"))

    cmap = tt.getBestCmap() or {}
    upper_cnt = sum(1 for cp in range(0x41, 0x5B) if cp in cmap)
    lower_cnt = sum(1 for cp in range(0x61, 0x7B) if cp in cmap)
    latin_cnt = upper_cnt + lower_cnt
    caps_only = upper_cnt >= 20 and lower_cnt == 0

    arabic_cnt = sum(1 for cp in ARABIC_CORE_CPS if cp in cmap)
    supports_arabic = arabic_cnt >= 15
    has_tashkeel_glyphs = supports_arabic and all(cp in cmap for cp in TASHKEEL_CPS)
    has_working_tashkeel = has_tashkeel_glyphs and has_gpos_working_tashkeel(tt)
    kashida_gname = cmap.get(KASHIDA_CP) if supports_arabic else None
    has_kashida = bool(kashida_gname and kashida_gname != ".notdef")
    supports_persian = supports_arabic and all(cp in cmap for cp in PERSIAN_CPS)
    supports_urdu = supports_arabic and all(cp in cmap for cp in URDU_CPS)
    supports_kurdish = supports_arabic and all(cp in cmap for cp in KURDISH_CPS)
    has_arabic_num = supports_arabic and sum(1 for cp in ARABIC_NUM_CPS if cp in cmap) >= 8

    # Broken/symbol detection
    mapped_cps = [cp for cp, gname in cmap.items() if gname and gname != ".notdef" and cp >= 0x21]
    total_mapped = len(mapped_cps)
    pua_sym_cnt = sum(1 for cp in mapped_cps if is_pua_or_symbol_cp(cp))
    usable_letters = latin_cnt + arabic_cnt
    is_broken_or_symbol = bool(
        usable_letters < 10
        or (total_mapped > 0 and (pua_sym_cnt / float(total_mapped)) > 0.70 and usable_letters < 15)
    )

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

    # Vector outline measurements (safe fallback if glyphSet fails)
    x_ratio = None
    x_basis = None
    width_ratio = None
    alef_cap_ratio = None
    is_bilingual_balanced = False
    ref_h = None

    try:
        glyph_set = tt.getGlyphSet()
    except Exception:
        glyph_set = None

    hmtx = tt["hmtx"].metrics if "hmtx" in tt else {}

    if glyph_set:
        cap_h = None
        for cp in LATIN_CAP_CPS:
            h = glyph_height(glyph_set, cmap, cp)
            if h:
                cap_h = h
                break

        x_h = glyph_height(glyph_set, cmap, ord("x"))
        if x_h and cap_h:
            r = x_h / cap_h
            if 0.20 <= r <= 1.15:
                x_ratio = r
                x_basis = "latin"

        alef_h = None
        for cp in ARABIC_ALEF_CPS:
            h = glyph_height(glyph_set, cmap, cp)
            if h:
                alef_h = h
                break

        if x_ratio is None and supports_arabic and alef_h:
            body_hs = [glyph_height(glyph_set, cmap, cp) for cp in ARABIC_BODY_CPS]
            body_hs = [h for h in body_hs if h]
            if body_hs:
                r = statistics.median(body_hs) / alef_h
                if 0.15 <= r <= 1.10:
                    x_ratio = r
                    x_basis = "arabic"

        if supports_arabic and latin_cnt >= 20 and alef_h and cap_h:
            alef_cap_ratio = alef_h / cap_h
            is_bilingual_balanced = bool(0.75 <= alef_cap_ratio <= 1.35)

        ref_h = cap_h or alef_h
        if not ref_h and os2:
            sc = float(getattr(os2, "sCapHeight", 0) or 0)
            if sc > 0:
                ref_h = sc
        if not ref_h and head:
            upm = float(getattr(head, "unitsPerEm", 0) or 0)
            if upm > 0:
                ref_h = upm * 0.7

        if ref_h and ref_h > 1e-3:
            w_candidates = LATIN_WIDTH_CPS if latin_cnt >= 10 else ARABIC_WIDTH_CPS
            w_vals = []
            for cp in w_candidates:
                gname = cmap.get(cp)
                if not gname or gname == ".notdef" or gname not in glyph_set:
                    continue
                adv = hmtx.get(gname, (0, 0))[0]
                if adv and adv > 0:
                    val = float(adv) / float(ref_h)
                    if 0.15 <= val <= 3.0:
                        w_vals.append(val)
            if w_vals:
                width_ratio = float(statistics.median(w_vals))

    # Fallback to OS/2 sxHeight / sCapHeight only if outline bbox unavailable
    if x_ratio is None and os2:
        sx = float(getattr(os2, "sxHeight", 0) or 0)
        cap = float(getattr(os2, "sCapHeight", 0) or 0)
        if sx > 0 and cap > 0:
            r = sx / cap
            if 0.20 <= r <= 1.15:
                x_ratio = r
                x_basis = "latin"

    width_ratio_min = width_ratio
    width_ratio_max = width_ratio
    if width_ratio is not None and wdth_axis_range is not None:
        wd_min, wd_max, wd_def = wdth_axis_range
        if wd_def > 10.0:
            width_ratio_min = width_ratio * (wd_min / wd_def)
            width_ratio_max = width_ratio * (wd_max / wd_def)

    return {
        "path": file_path,
        "subfamily": subfamily,
        "weight": weight,
        "wMin": w_min,
        "wMax": w_max,
        "widthBucketOs2": width_bucket_os2,
        "wdthAxisRange": wdth_axis_range,
        "widthRatio": width_ratio,
        "widthRatioMin": width_ratio_min,
        "widthRatioMax": width_ratio_max,
        "xHeightRatio": x_ratio,
        "xHeightBasis": x_basis,
        "alefCapRatio": alef_cap_ratio,
        "isVariable": is_var,
        "fvarInstancesCount": fvar_instances_count,
        "hasItalic": has_italic,
        "hasBackslant": has_backslant,
        "isColor": is_color,
        "capsOnly": caps_only,
        "supportsArabic": supports_arabic,
        "hasTashkeelGlyphs": has_tashkeel_glyphs,
        "hasWorkingTashkeel": has_working_tashkeel,
        "hasKashida": has_kashida,
        "supportsPersian": supports_persian,
        "supportsUrdu": supports_urdu,
        "supportsKurdish": supports_kurdish,
        "hasArabicNumerals": has_arabic_num,
        "isBilingualBalanced": is_bilingual_balanced,
        "isBrokenOrSymbol": is_broken_or_symbol,
        "features": sorted(feats),
    }


def load_faces_from_path(fp):
    faces = []
    if fp.lower().endswith(".ttc"):
        try:
            ttc = TTCollection(fp, lazy=True)
            for idx, tt in enumerate(ttc.fonts):
                try:
                    info = inspect_single_ttfont(tt, fp)
                    info["ttcIndex"] = idx
                    faces.append(info)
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
            faces.append(inspect_single_ttfont(tt, fp))
        except Exception:
            pass
        finally:
            if tt is not None:
                try:
                    tt.close()
                except Exception:
                    pass
    return faces


def compute_representative_geometry(face_info, include_preview_svg=False):
    """Opens the representative face non-lazy to run OpenCV distanceTransform & SVG preview."""
    fp = face_info["path"]
    ttc_idx = face_info.get("ttcIndex")
    tt = None
    try:
        if ttc_idx is not None:
            tt = TTFont(fp, fontNumber=ttc_idx, lazy=False)
        else:
            tt = TTFont(fp, lazy=False)
        cmap = tt.getBestCmap() or {}
        glyph_set = tt.getGlyphSet()
        supports_arabic = face_info["supportsArabic"]

        sample_cps = list(LATIN_CONTRAST_CPS)
        if supports_arabic:
            # Put Arabic glyphs first when Latin isn't strongly present, otherwise measure both
            has_strong_latin = sum(1 for cp in LATIN_CONTRAST_CPS if cp in cmap) >= 3
            if not has_strong_latin:
                sample_cps = list(ARABIC_CONTRAST_CPS)
            else:
                sample_cps = list(LATIN_CONTRAST_CPS[:2]) + list(ARABIC_CONTRAST_CPS[:2])

        contrasts = []
        ridges = []
        densities = []
        measured = 0
        for cp in sample_cps:
            gname = cmap.get(cp)
            if not gname or gname == ".notdef" or gname not in glyph_set:
                continue
            mask, meta = rasterize_glyph(glyph_set, gname, target_h=128, pad=12, max_w=384)
            if mask is None:
                continue
            c_ratio, r_med, ink_d = measure_glyph_geometry(mask, meta)
            if c_ratio is not None:
                contrasts.append(c_ratio)
            if r_med is not None:
                ridges.append(r_med / 128.0)
            if ink_d is not None:
                densities.append(ink_d)
            measured += 1
            if measured >= 4:
                break

        # If we tried Arabic/Latin mix and got <2 valid glyphs, try the other script
        if measured < 2:
            fallback_cps = list(ARABIC_CONTRAST_CPS) if sample_cps[0] < 0x100 else list(LATIN_CONTRAST_CPS)
            for cp in fallback_cps:
                gname = cmap.get(cp)
                if not gname or gname == ".notdef" or gname not in glyph_set:
                    continue
                mask, meta = rasterize_glyph(glyph_set, gname, target_h=128, pad=12, max_w=384)
                if mask is None:
                    continue
                c_ratio, r_med, ink_d = measure_glyph_geometry(mask, meta)
                if c_ratio is not None:
                    contrasts.append(c_ratio)
                if r_med is not None:
                    ridges.append(r_med / 128.0)
                if ink_d is not None:
                    densities.append(ink_d)
                measured += 1
                if measured >= 4:
                    break

        contrast_ratio = round(float(statistics.median(contrasts)), 2) if contrasts else None
        stroke_rel = float(statistics.median(ridges)) if ridges else None
        ink_density = round(float(statistics.median(densities)), 3) if densities else None
        visual_weight = estimate_visual_weight(stroke_rel, ink_density)

        preview_svg = ""
        if include_preview_svg:
            try:
                preview_svg = build_preview_svg(tt, glyph_set, cmap, supports_arabic)
            except Exception:
                preview_svg = ""

        return contrast_ratio, ink_density, visual_weight, preview_svg
    except Exception:
        return None, None, None, ""
    finally:
        if tt is not None:
            try:
                tt.close()
            except Exception:
                pass


def handle_job(req):
    archive_path = req.get("archivePath") or ""
    font_paths = req.get("fontPaths") or []
    canonical_id = req.get("canonicalId") or ""
    source = req.get("source") or ""
    resolved_from = req.get("resolvedFrom") or archive_path or (font_paths[0] if font_paths else "")
    include_preview_svg = bool(req.get("includePreviewSvg"))

    tmp_dir = None
    try:
        direct_files = [p for p in font_paths if p and os.path.isfile(p)] if font_paths else []
        archive_files = []
        if archive_path and os.path.isfile(archive_path) and os.path.getsize(archive_path) >= 256:
            with open(archive_path, "rb") as fp:
                hdr = fp.read(4)
            if hdr in FONT_MAGIC:
                archive_files = [archive_path]
            else:
                tmp_dir = tempfile.mkdtemp(prefix="geomv2_")
                pws = ["dafontfile.org", ""] if "dafontfile" in source.lower() else ["", "dafontfile.org"]
                for pw in pws:
                    cmd = [SEVEN_ZIP_EXE, "x", "-y", "-bd", f"-p{pw}", f"-o{tmp_dir}", archive_path]
                    try:
                        subprocess.run(
                            cmd,
                            stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            timeout=90,
                        )
                    except Exception:
                        continue
                    found = collect_fonts(tmp_dir)
                    if found:
                        archive_files = found
                        break

        if not direct_files and not archive_files:
            if not archive_path and not font_paths:
                return {"ok": False, "error": "no_source", "resolvedFrom": resolved_from}
            if archive_path and (not os.path.isfile(archive_path) or os.path.getsize(archive_path) < 256):
                return {"ok": False, "error": "missing_or_tiny", "resolvedFrom": resolved_from}
            return {"ok": False, "error": "no_font_files", "resolvedFrom": resolved_from}

        # Keep direct_files (vault_db) prioritized ahead of archive_files when truncating at 80
        combined_files = direct_files + archive_files
        if len(combined_files) > 80:
            keep_direct = direct_files[:80]
            rem = max(0, 80 - len(keep_direct))
            scan_files = keep_direct + (prioritize_font_files(archive_files, limit=rem) if rem > 0 else [])
        else:
            scan_files = combined_files

        faces = []
        for fp in scan_files:
            faces.extend(load_faces_from_path(fp))

        if not faces:
            return {"ok": False, "error": "no_valid_fonts", "resolvedFrom": resolved_from}

        # Deduplicate faces across merged vault_db + archive sources for accurate stylesCount
        dedup_keys = set()
        for f in faces:
            dedup_keys.add((
                f["subfamily"].lower(),
                int(f["weight"]),
                bool(f["isVariable"]),
                bool(f["supportsArabic"]),
                bool(f["hasItalic"]),
            ))
        unique_faces_count = len(dedup_keys)

        # Pick representative regular face: prefer Arabic-capable when family supports Arabic
        family_has_arabic = any(f["supportsArabic"] for f in faces)
        rep = sorted(
            faces,
            key=lambda f: (
                1 if f["isBrokenOrSymbol"] else 0,
                0 if (not family_has_arabic or f["supportsArabic"]) else 1,
                1 if f["hasItalic"] else 0,
                abs(f["weight"] - 400),
                0 if "regular" in f["subfamily"].lower() else 1,
            ),
        )[0]

        contrast_ratio, ink_density, visual_weight, preview_svg = compute_representative_geometry(
            rep, include_preview_svg=include_preview_svg
        )

        is_var = any(f["isVariable"] for f in faces)
        max_fvar_inst = max((f["fvarInstancesCount"] for f in faces), default=0)
        if is_var and unique_faces_count == 1:
            styles_count = max(unique_faces_count, max_fvar_inst, 1)
        else:
            styles_count = unique_faces_count

        all_feats = sorted(set(ft for f in faces for ft in f["features"]))
        os2_widths = [f["widthBucketOs2"] for f in faces]

        x_ratio_vals = [f["xHeightRatio"] for f in faces if f["xHeightRatio"] is not None]
        if rep["xHeightRatio"] is not None:
            x_ratio = round(float(rep["xHeightRatio"]), 3)
            x_basis = rep["xHeightBasis"]
        elif x_ratio_vals:
            x_ratio = round(float(statistics.median(x_ratio_vals)), 3)
            x_basis = next((f["xHeightBasis"] for f in faces if f["xHeightBasis"]), None)
        else:
            x_ratio = None
            x_basis = None

        w_ratio_list = [f["widthRatio"] for f in faces if f["widthRatio"] is not None]
        w_ratio_min_list = [f["widthRatioMin"] for f in faces if f["widthRatioMin"] is not None]
        w_ratio_max_list = [f["widthRatioMax"] for f in faces if f["widthRatioMax"] is not None]
        if rep["widthRatio"] is not None:
            width_ratio = round(float(rep["widthRatio"]), 3)
        elif w_ratio_list:
            width_ratio = round(float(statistics.median(w_ratio_list)), 3)
        else:
            width_ratio = None

        width_ratio_min = round(float(min(w_ratio_min_list)), 3) if w_ratio_min_list else width_ratio
        width_ratio_max = round(float(max(w_ratio_max_list)), 3) if w_ratio_max_list else width_ratio

        supports_arabic = any(f["supportsArabic"] for f in faces)
        out = {
            "ok": True,
            "canonicalId": canonical_id,
            "resolvedFrom": resolved_from,
            "stylesCount": styles_count,
            "facesScanned": len(faces),
            "isVariable": is_var,
            "weightMin": int(min(f["wMin"] for f in faces)),
            "weightMax": int(max(f["wMax"] for f in faces)),
            "visualWeight": visual_weight,
            "inkDensity": ink_density,
            "xHeightBasis": x_basis,
            "xHeightRatio": x_ratio,
            "xHeight": 0,  # Calibrated in run_geometry_v2.js
            "contrastRatio": contrast_ratio,
            "contrast": 0,  # Calibrated in run_geometry_v2.js
            "widthRatio": width_ratio,
            "widthRatioMin": width_ratio_min,
            "widthRatioMax": width_ratio_max,
            "widthMin": int(min(os2_widths)),  # Re-calibrated if widthRatio available
            "widthMax": int(max(os2_widths)),
            "hasItalic": any(f["hasItalic"] for f in faces),
            "hasBackslant": any(f["hasBackslant"] for f in faces),
            "isColor": any(f["isColor"] for f in faces),
            "capsOnly": all(f["capsOnly"] for f in faces),
            "isBrokenOrSymbol": all(f["isBrokenOrSymbol"] for f in faces),
            "supportsArabic": supports_arabic,
            "hasTashkeelGlyphs": supports_arabic and any(f["hasTashkeelGlyphs"] for f in faces),
            "hasWorkingTashkeel": supports_arabic and any(f["hasWorkingTashkeel"] for f in faces),
            "hasKashida": supports_arabic and any(f["hasKashida"] for f in faces),
            "supportsPersian": supports_arabic and any(f["supportsPersian"] for f in faces),
            "supportsUrdu": supports_arabic and any(f["supportsUrdu"] for f in faces),
            "supportsKurdish": supports_arabic and any(f["supportsKurdish"] for f in faces),
            "hasArabicNumerals": supports_arabic and any(f["hasArabicNumerals"] for f in faces),
            "isBilingualBalanced": supports_arabic and any(f["isBilingualBalanced"] for f in faces),
            "features": all_feats,
        }
        if include_preview_svg:
            out["previewSvg"] = preview_svg
        return out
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
            res = {"ok": False, "error": str(exc), "id": req.get("id") if isinstance(req, dict) else None}
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
