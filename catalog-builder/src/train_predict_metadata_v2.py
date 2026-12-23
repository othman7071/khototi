#!/usr/bin/env python3
"""
Phase M3 — Layer 3 Pure-PyTorch Multi-Head Classifier & Full 70k Metadata Merge.

Trains a pure-PyTorch CUDA multi-head MLP ensemble combining:
  - vault_snapshots/font_embeddings.bin + font_embeddings_ids.json.gz (58k x 128 Int8 CNN vectors)
  - vault_snapshots/font_metrics_v2.json (Layer 1 deterministic geometry & OpenType flags)
  - Lightweight typographic lexical cues from family name (matching VLM prompt hints)
on the Layer 2 VLM labels (vault_snapshots/vlm_labels_v2.jsonl) with a pure-NumPy
stratified 85/15 train/validation split, modality dropout, and validation-tuned
precision-oriented confidence thresholds.

Outputs:
  - vault_snapshots/font_metadata_v2.json (all 70,023 catalog fonts, Section 6.3 schema)
  - docs/metadata/review_m3_coverage.html (F1/precision/recall, histograms, 20 specimen cards/group)
  - catalog-builder/cache/m3_eval_metrics.json (machine-readable evaluation summary)

Zero external ML dependencies (no sklearn/scipy/lightgbm). Zero mutations to
catalog_master.json.gz or E:\\Othman\\khototi_archives.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import gzip
from html import escape as esc_html
import json
import math
import os
import re
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

# =============================================================================
# Section 5 Closed Taxonomy Constants (docs/metadata/README.md)
# =============================================================================

ALLOWED_CATEGORIES = [
    "Sans Serif", "Serif", "Slab Serif", "Display", "Script",
    "Handwritten", "Monospace", "Blackletter", "Symbol & Icon",
]
ALLOWED_CATEGORIES_SET = set(ALLOWED_CATEGORIES)

ALLOWED_SUB_STYLES = [
    None, "Geometric", "Humanist", "Neo-Grotesque", "Transitional",
    "Didone", "Calligraphic", "Pixel", "Stencil", "Rounded",
]
ALLOWED_SUB_STYLES_SET = set(s for s in ALLOWED_SUB_STYLES if s is not None)

ALLOWED_ARABIC_STYLES = [
    "naskh", "modern-sans", "kufi", "ruqah", "thuluth",
    "diwani", "nastaliq", "maghribi", "freehand", "display-arabic",
]
ALLOWED_ARABIC_STYLES_SET = set(ALLOWED_ARABIC_STYLES)

ARABIC_STYLE_LABELS = {
    "naskh": "Naskh · نسخ",
    "modern-sans": "Modern Sans · عصري مبسط",
    "kufi": "Kufi · كوفي",
    "ruqah": "Ruq'ah · رقعة",
    "thuluth": "Thuluth · ثلث",
    "diwani": "Diwani · ديواني",
    "nastaliq": "Nastaliq · نستعليق",
    "maghribi": "Maghribi · مغربي",
    "freehand": "Freehand & Brush · حر ويدوي",
    "display-arabic": "Display & Poster · عناوين وزخرفي",
}

ALLOWED_TAGS = [
    "Body & Editorial", "Logo & Branding", "Headline & Poster", "UI & Minimal",
    "Luxury & Elegant", "Formal & Traditional", "Playful & Kids", "Rounded & Soft",
    "Retro & Vintage", "Tech & Futuristic", "Handcrafted & Organic", "Condensed & Compact",
    "Art Deco", "Brush & Marker", "Signature & Wedding", "Comic & Bubble",
    "Graffiti & Street", "Grunge & Distressed", "Horror & Dark", "Inline & Shaded",
    "Sports & College", "Western & Slab", "Decorative & Fantasy", "Typewriter & Code",
]
ALLOWED_TAGS_SET = set(ALLOWED_TAGS)

CATEGORY_ALIAS_MAP = {
    "sans": "Sans Serif",
    "sans-serif": "Sans Serif",
    "sans serif": "Sans Serif",
    "serif": "Serif",
    "slab": "Slab Serif",
    "slab-serif": "Slab Serif",
    "slab serif": "Slab Serif",
    "display": "Display",
    "decorative": "Display",
    "script": "Script",
    "calligraphy": "Script",
    "handwritten": "Handwritten",
    "handwriting": "Handwritten",
    "brush": "Handwritten",
    "mono": "Monospace",
    "monospace": "Monospace",
    "code": "Monospace",
    "blackletter": "Blackletter",
    "gothic": "Blackletter",
    "symbol": "Symbol & Icon",
    "symbols": "Symbol & Icon",
    "icon": "Symbol & Icon",
    "icons": "Symbol & Icon",
    "dingbat": "Symbol & Icon",
    "dingbats": "Symbol & Icon",
    "ornament": "Symbol & Icon",
    "symbol & icon": "Symbol & Icon",
}

ARABIC_STYLE_ALIAS_MAP = {
    "naskh": "naskh",
    "نسخ": "naskh",
    "modern-sans": "modern-sans",
    "modern sans": "modern-sans",
    "هندسي": "modern-sans",
    "geometric": "modern-sans",
    "عصري مبسط": "modern-sans",
    "kufi": "kufi",
    "kufic": "kufi",
    "كوفي": "kufi",
    "ruqah": "ruqah",
    "ruqaa": "ruqah",
    "ruq'ah": "ruqah",
    "رقعة": "ruqah",
    "thuluth": "thuluth",
    "ثلث": "thuluth",
    "diwani": "diwani",
    "ديواني": "diwani",
    "nastaliq": "nastaliq",
    "نستعليق": "nastaliq",
    "maghribi": "maghribi",
    "مغربي": "maghribi",
    "freehand": "freehand",
    "handwritten": "freehand",
    "brush": "freehand",
    "حر": "freehand",
    "حر ويدوي": "freehand",
    "display-arabic": "display-arabic",
    "display": "display-arabic",
    "عناوين": "display-arabic",
    "عناوين وزخرفي": "display-arabic",
}

OT_FEATURES = ["kern", "liga", "ss", "frac", "dlig", "calt", "onum", "lnum", "swsh", "smcp"]

NAME_PATTERNS = [
    r"\bsans\b",
    r"\bserif\b",
    r"\bslab\b",
    r"\b(mono|monospace|code|console|terminal|typewriter)\b",
    r"\b(script|cursive|calligraph|signature|wedding)\b",
    r"\b(hand|handwrit|brush|marker|sketch)\b",
    r"\b(display|poster|headline|title|banner)\b",
    r"\b(blackletter|gothic|fraktur|medieval|old\s*english)\b",
    r"\b(symbol|icon|dingbat|emoji|ornament)\b",
    r"\b(round|rounded|soft)\b",
    r"\b(comic|bubble|cartoon)\b",
    r"\b(pixel|bitmap|8bit|arcade)\b",
    r"\b(retro|vintage|classic)\b",
    r"\b(stencil|army|military)\b",
    r"\b(cond|condensed|narrow|compact|tall)\b",
    r"\b(wide|extended|expanded)\b",
    r"\b(geo|geometric|grotesk|grotesque|neo|modern|ui)\b",
    r"\b(grunge|distress|rough|textured)\b",
    r"\b(horror|scary|creepy|blood)\b",
    r"\b(graffiti|street|urban)\b",
    r"(naskh|نسخ)",
    r"(kufi|kufic|كوفي)",
    r"(ruqaa|ruqah|riqaa|رقعة|رقعه)",
    r"(thuluth|sulus|ثلث)",
    r"(diwani|divani|ديواني)",
    r"(nastaliq|farsi|urdu|نستعليق)",
    r"(maghribi|مغربي)",
    r"(freehand|خط\s*حر|حرة)",
]
NAME_RES = [re.compile(p, re.I) for p in NAME_PATTERNS]

# Compatible Layer 3 (primary_category -> allowed subStyles) guard.
# Layer 2 VLM records are always preserved verbatim per strict precedence rules.
L3_COMPATIBLE_SUBSTYLES = {
    "Sans Serif": {"Geometric", "Humanist", "Neo-Grotesque", "Rounded", "Pixel", "Stencil"},
    "Serif": {"Humanist", "Transitional", "Didone", "Rounded", "Stencil"},
    "Slab Serif": {"Geometric", "Humanist", "Transitional", "Rounded", "Stencil"},
    "Display": {"Geometric", "Humanist", "Didone", "Calligraphic", "Pixel", "Stencil", "Rounded"},
    "Script": {"Calligraphic", "Humanist", "Rounded"},
    "Handwritten": {"Calligraphic", "Rounded", "Humanist"},
    "Monospace": {"Geometric", "Humanist", "Neo-Grotesque", "Pixel", "Rounded"},
    "Blackletter": {"Calligraphic", "Stencil"},
    "Symbol & Icon": set(),
}

CAT2I = {c: i for i, c in enumerate(ALLOWED_CATEGORIES)}
SUB2I = {s: i for i, s in enumerate(ALLOWED_SUB_STYLES)}
AR2I = {a: i for i, a in enumerate(ALLOWED_ARABIC_STYLES)}
TAG2I = {t: i for i, t in enumerate(ALLOWED_TAGS)}

# Omitted-confidence valid VLM records (563 Arabic records in Phase M2) receive
# a calibrated nominal confidence instead of 0.0 so downstream filters don't misread them.
OMITTED_VLM_CONFIDENCE_IMPUTE = 0.85


# =============================================================================
# Normalizers & Data Loading
# =============================================================================

def normalize_legacy_categories(raw_list, l3_probs=None):
    """Normalizes legacy categories, resolves Sans/Serif contradictions, and enforces Section 5.3 max-2 cap."""
    if not isinstance(raw_list, list):
        return []
    out, seen = [], set()
    for raw in raw_list:
        key = str(raw or "").strip().lower()
        if not key or key == "variable":
            continue
        canon = CATEGORY_ALIAS_MAP.get(key)
        if canon and canon not in seen:
            seen.add(canon)
            out.append(canon)
    if len(out) <= 1:
        return out

    # Resolve mutually contradictory Sans Serif + (Serif / Slab Serif)
    has_sans = "Sans Serif" in out
    has_serif = ("Serif" in out) or ("Slab Serif" in out)
    if has_sans and has_serif:
        if l3_probs is not None:
            p_sans = float(l3_probs[CAT2I["Sans Serif"]])
            p_serif = max(
                float(l3_probs[CAT2I["Serif"]]) if "Serif" in out else -1.0,
                float(l3_probs[CAT2I["Slab Serif"]]) if "Slab Serif" in out else -1.0,
            )
            if p_sans > p_serif:
                out = [c for c in out if c not in ("Serif", "Slab Serif")]
            else:
                out = [c for c in out if c != "Sans Serif"]
        else:
            # Empirically on VLM ground truth, legacy Sans Serif + Serif pairs are Serif ~65-70% of the time
            out = [c for c in out if c != "Sans Serif"]

    # Enforce Section 5.3 cap: max 2 categories (1 primary + optional 1 secondary)
    if len(out) > 2:
        if l3_probs is not None:
            out.sort(key=lambda c: -float(l3_probs[CAT2I[c]]))
            out = out[:2]
        else:
            # Drop generic "Sans Serif" scraper fallback first when more specific categories exist
            non_sans = [c for c in out if c != "Sans Serif"]
            out = non_sans[:2] if len(non_sans) >= 2 else out[:2]
    return out


def is_compatible_l3_substyle(primary_cat, sub_style):
    if not primary_cat or not sub_style:
        return False
    return sub_style in L3_COMPATIBLE_SUBSTYLES.get(primary_cat, set())


def normalize_legacy_arabic_styles(raw_list, is_arabic):
    if not is_arabic or not isinstance(raw_list, list):
        return []
    out, seen = [], set()
    for raw in raw_list:
        key = str(raw or "").strip().lower()
        if not key:
            continue
        slug = ARABIC_STYLE_ALIAS_MAP.get(key)
        if slug and slug not in seen:
            seen.add(slug)
            out.append(slug)
    return out


def normalize_v2_tags(raw_list):
    if not isinstance(raw_list, list):
        return []
    out, seen = [], set()
    for raw in raw_list:
        t = str(raw or "").strip()
        if t in ALLOWED_TAGS_SET and t not in seen:
            seen.add(t)
            out.append(t)
            if len(out) >= 4:
                break
    return out


def load_vlm_jsonl(path):
    records = {}
    total_lines = 0
    with open(path, "r", encoding="utf-8") as fp:
        for line in fp:
            line = line.strip()
            if not line:
                continue
            total_lines += 1
            rec = json.loads(line)
            cid = rec.get("canonicalId")
            if cid:
                records[cid] = rec
    return records, total_lines


def load_embeddings(bin_path, ids_path):
    with gzip.open(ids_path, "rt", encoding="utf-8") as fp:
        meta = json.load(fp)
    count = int(meta["count"])
    dim = int(meta["dim"])
    raw = np.fromfile(bin_path, dtype=np.int8)
    expected = count * dim
    if raw.size != expected:
        raise ValueError(f"font_embeddings.bin size mismatch: got {raw.size}, expected {expected}")
    mat = raw.reshape(count, dim).astype(np.float32) / 127.0
    id_to_row = {row["c"]: idx for idx, row in enumerate(meta["rows"])}
    return mat, id_to_row, dim


def extract_raw_geo_row(m):
    if not m or not m.get("ok"):
        return None
    def val(k, default=np.nan):
        v = m.get(k)
        return float(v) if v is not None else default

    c_ratio = m.get("contrastRatio")
    w_min = m.get("weightMin")
    w_max = m.get("weightMax")
    cont = [
        val("xHeightRatio"),
        math.log1p(float(c_ratio)) if c_ratio is not None else np.nan,
        val("widthRatio"),
        val("widthRatioMin"),
        val("widthRatioMax"),
        val("inkDensity"),
        val("visualWeight"),
        val("weightMin"),
        val("weightMax"),
        (float(w_max) - float(w_min)) if (w_max is not None and w_min is not None) else np.nan,
        math.log1p(val("stylesCount", 1.0)),
        math.log1p(val("facesScanned", 1.0)),
        val("xHeight", 0.0),
        val("contrast", 0.0),
        val("widthMin", 0.0),
        val("widthMax", 0.0),
    ]
    bins = [
        float(bool(m.get("isVariable"))),
        float(bool(m.get("hasItalic"))),
        float(bool(m.get("hasBackslant"))),
        float(bool(m.get("isColor"))),
        float(bool(m.get("capsOnly"))),
        float(bool(m.get("isBrokenOrSymbol"))),
        float(bool(m.get("supportsArabic"))),
        float(bool(m.get("hasTashkeelGlyphs"))),
        float(bool(m.get("hasWorkingTashkeel"))),
        float(bool(m.get("hasKashida"))),
        float(bool(m.get("supportsPersian"))),
        float(bool(m.get("supportsUrdu"))),
        float(bool(m.get("supportsKurdish"))),
        float(bool(m.get("hasArabicNumerals"))),
        float(bool(m.get("isBilingualBalanced"))),
        float(m.get("xHeightBasis") == "arabic"),
    ]
    fset = set(m.get("features") or [])
    ots = [1.0 if ft in fset else 0.0 for ft in OT_FEATURES]
    return np.array(cont, dtype=np.float32), np.array(bins + ots, dtype=np.float32)


def extract_name_features(family, cid):
    text = f"{family or ''} {(cid or '').replace('-', ' ')}"
    vec = np.zeros(len(NAME_RES), dtype=np.float32)
    for j, rx in enumerate(NAME_RES):
        if rx.search(text):
            vec[j] = 1.0
    return vec


def build_feature_arrays(cids, cat_map, emb_mat, emb_idx, emb_dim, metrics_map, scaler=None):
    n = len(cids)
    n_cont = 16
    n_bin = 16 + len(OT_FEATURES)
    n_name = len(NAME_RES)

    X_emb = np.zeros((n, emb_dim), dtype=np.float32)
    has_emb = np.zeros(n, dtype=np.float32)
    raw_cont = np.full((n, n_cont), np.nan, dtype=np.float32)
    raw_bin = np.zeros((n, n_bin), dtype=np.float32)
    has_geo = np.zeros(n, dtype=np.float32)
    X_name = np.zeros((n, n_name), dtype=np.float32)
    has_name = np.zeros(n, dtype=np.float32)

    for i, cid in enumerate(cids):
        erow = emb_idx.get(cid)
        if erow is not None:
            X_emb[i] = emb_mat[erow]
            has_emb[i] = 1.0
        g = extract_raw_geo_row(metrics_map.get(cid))
        if g is not None:
            raw_cont[i], raw_bin[i] = g
            has_geo[i] = 1.0
        fam = cat_map.get(cid, {}).get("family", "")
        nv = extract_name_features(fam, cid)
        if nv.any():
            X_name[i] = nv
            has_name[i] = 1.0

    if scaler is None:
        means = np.nanmean(raw_cont, axis=0)
        stds = np.nanstd(raw_cont, axis=0)
        stds = np.where((stds < 1e-6) | np.isnan(stds), 1.0, stds)
        means = np.where(np.isnan(means), 0.0, means)
        scaler = (means.astype(np.float32), stds.astype(np.float32))
    else:
        means, stds = scaler

    present_mask = (~np.isnan(raw_cont)).astype(np.float32)
    norm_cont = np.where(np.isnan(raw_cont), 0.0, np.clip((raw_cont - means) / stds, -5.0, 5.0)).astype(np.float32)
    X_geo = np.concatenate([norm_cont, present_mask, raw_bin], axis=1)
    return X_emb, has_emb, X_geo, has_geo, X_name, has_name, scaler


# =============================================================================
# Stratified 85/15 Split (Pure NumPy)
# =============================================================================

def stratified_split(cids, vlm_map, val_frac=0.15, seed=42):
    rng = np.random.default_rng(seed)
    strata = {}
    for i, cid in enumerate(cids):
        r = vlm_map[cid]
        if r.get("isArabic") and r.get("arabicStyles"):
            key = ("ar", r["arabicStyles"][0])
        else:
            cats = r.get("categories") or ["Display"]
            key = ("lat", cats[0])
        strata.setdefault(key, []).append(i)

    train_idx, val_idx = [], []
    for key in sorted(strata.keys()):
        idxs = list(strata[key])
        rng.shuffle(idxs)
        if len(idxs) >= 2:
            n_val = max(1, min(len(idxs) - 1, int(round(val_frac * len(idxs)))))
            val_idx.extend(idxs[:n_val])
            train_idx.extend(idxs[n_val:])
        else:
            train_idx.extend(idxs)
    return np.array(sorted(train_idx), dtype=np.int64), np.array(sorted(val_idx), dtype=np.int64)


def stratified_kfolds(indices, cids, vlm_map, k=5, seed=42):
    """Pure-NumPy stratified K-fold split inside train_idx (zero access to outer val_idx)."""
    rng = np.random.default_rng(seed)
    strata = {}
    for pos, orig_i in enumerate(indices):
        r = vlm_map[cids[orig_i]]
        if r.get("isArabic") and r.get("arabicStyles"):
            key = ("ar", r["arabicStyles"][0])
        else:
            cats = r.get("categories") or ["Display"]
            key = ("lat", cats[0])
        strata.setdefault(key, []).append(pos)

    fold_buckets = [[] for _ in range(k)]
    for key in sorted(strata.keys()):
        items = list(strata[key])
        rng.shuffle(items)
        for j, pos in enumerate(items):
            fold_buckets[j % k].append(pos)

    n = len(indices)
    all_pos = np.arange(n, dtype=np.int64)
    folds = []
    for f in range(k):
        va_pos = np.array(sorted(fold_buckets[f]), dtype=np.int64)
        mask = np.ones(n, dtype=bool)
        mask[va_pos] = False
        tr_pos = all_pos[mask]
        folds.append((tr_pos, va_pos))
    return folds


# =============================================================================
# Pure-PyTorch Multi-Head Classifier
# =============================================================================

class MultiHeadFontMLP(nn.Module):
    def __init__(self, emb_dim, geo_dim, name_dim, hidden=256, drop=0.30):
        super().__init__()
        self.emb_net = nn.Sequential(
            nn.Linear(emb_dim, 192),
            nn.LayerNorm(192),
            nn.GELU(),
            nn.Dropout(drop),
            nn.Linear(192, 128),
            nn.LayerNorm(128),
            nn.GELU(),
        )
        self.geo_net = nn.Sequential(
            nn.Linear(geo_dim, 96),
            nn.LayerNorm(96),
            nn.GELU(),
            nn.Dropout(drop * 0.65),
            nn.Linear(96, 64),
            nn.LayerNorm(64),
            nn.GELU(),
        )
        self.name_net = nn.Sequential(
            nn.Linear(name_dim, 32),
            nn.LayerNorm(32),
            nn.GELU(),
            nn.Dropout(drop),
            nn.Linear(32, 24),
            nn.LayerNorm(24),
            nn.GELU(),
        )
        fused_dim = 128 + 64 + 24 + 3
        self.in_proj = nn.Linear(fused_dim, hidden)
        self.block1 = nn.Sequential(
            nn.LayerNorm(hidden),
            nn.GELU(),
            nn.Dropout(drop),
            nn.Linear(hidden, hidden),
            nn.LayerNorm(hidden),
            nn.GELU(),
            nn.Dropout(drop * 0.8),
        )
        self.cat_head = nn.Linear(hidden, len(ALLOWED_CATEGORIES))
        self.sub_head = nn.Linear(hidden, len(ALLOWED_SUB_STYLES))
        self.tag_head = nn.Linear(hidden, len(ALLOWED_TAGS))
        self.ar_head = nn.Linear(hidden, len(ALLOWED_ARABIC_STYLES))

    def forward(self, emb, geo, name, h_emb, h_geo, h_name):
        e = self.emb_net(emb) * h_emb.unsqueeze(1)
        g = self.geo_net(geo) * h_geo.unsqueeze(1)
        nm = self.name_net(name) * h_name.unsqueeze(1)
        fused = torch.cat(
            [e, g, nm, h_emb.unsqueeze(1), h_geo.unsqueeze(1), h_name.unsqueeze(1)],
            dim=1,
        )
        h = self.in_proj(fused)
        h = h + self.block1(h)
        return self.cat_head(h), self.sub_head(h), self.tag_head(h), self.ar_head(h)


def compute_class_weights(y, num_classes, alpha=0.35, max_w=6.0, device="cuda"):
    counts = np.bincount(y, minlength=num_classes).astype(np.float64)
    w = np.ones(num_classes, dtype=np.float32)
    nz = counts > 0
    if nz.any():
        w[nz] = np.power(counts.sum() / (nz.sum() * counts[nz]), alpha)
        w = np.clip(w, 0.4, max_w)
    w[~nz] = 0.0
    return torch.tensor(w, dtype=torch.float32, device=device)


# =============================================================================
# Pure-NumPy Metrics & Threshold Calibration
# =============================================================================

def eval_multiclass(y_true, y_pred, labels, mask=None):
    """Computes per-class P/R/F1/support and macro/weighted F1 + accuracy."""
    if mask is not None:
        yt = y_true[mask]
        yp = y_pred[mask]
    else:
        yt = y_true
        yp = y_pred
    rows = []
    for c, name in enumerate(labels):
        tp = int(((yt == c) & (yp == c)).sum())
        fp = int(((yt != c) & (yp == c)).sum())
        fn = int(((yt == c) & (yp != c)).sum())
        sup = tp + fn
        pred_cnt = tp + fp
        p = tp / pred_cnt if pred_cnt > 0 else 0.0
        r = tp / sup if sup > 0 else 0.0
        f1 = (2 * p * r / (p + r)) if (p + r) > 0 else 0.0
        rows.append({
            "label": "None" if name is None else str(name),
            "support": sup,
            "predicted": pred_cnt,
            "tp": tp,
            "precision": round(p, 4),
            "recall": round(r, 4),
            "f1": round(f1, 4),
        })
    active = [r for r in rows if r["support"] > 0]
    macro_p = float(np.mean([r["precision"] for r in active])) if active else 0.0
    macro_r = float(np.mean([r["recall"] for r in active])) if active else 0.0
    macro_f1 = float(np.mean([r["f1"] for r in active])) if active else 0.0
    tot_sup = sum(r["support"] for r in active)
    weighted_f1 = float(sum(r["f1"] * r["support"] for r in active) / tot_sup) if tot_sup > 0 else 0.0
    acc = float((yt == yp).mean()) if len(yt) > 0 else 0.0
    return {
        "n": int(len(yt)),
        "accuracy": round(acc, 4),
        "macroPrecision": round(macro_p, 4),
        "macroRecall": round(macro_r, 4),
        "macroF1": round(macro_f1, 4),
        "weightedF1": round(weighted_f1, 4),
        "perClass": rows,
    }


def eval_multiclass_gated(y_true, probs, threshold, labels, ignore_class=None):
    """Evaluates confidence-gated multiclass predictions (abstaining when max_p < threshold)."""
    preds = probs.argmax(axis=1)
    confs = probs.max(axis=1)
    if ignore_class is not None:
        emit = (preds != ignore_class) & (confs >= threshold)
    else:
        emit = confs >= threshold
    n = len(y_true)
    cov = float(emit.mean()) if n > 0 else 0.0
    if emit.sum() == 0:
        return {"threshold": round(float(threshold), 3), "coverage": 0.0, "emitted": 0, "precision": 0.0, "macroF1": 0.0, "weightedF1": 0.0}
    prec = float((preds[emit] == y_true[emit]).mean())
    # Overall F1 counting abstentions as FN for the true class
    yp_full = np.where(emit, preds, -1)
    f1s = []
    for c, name in enumerate(labels):
        if ignore_class is not None and c == ignore_class:
            continue
        tp = int(((y_true == c) & (yp_full == c)).sum())
        fp = int(((y_true != c) & (yp_full == c)).sum())
        fn = int(((y_true == c) & (yp_full != c)).sum())
        sup = tp + fn
        if sup == 0:
            continue
        p = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        r = tp / sup
        f1 = (2 * p * r / (p + r)) if (p + r) > 0 else 0.0
        f1s.append((f1, sup))
    macro_f1 = float(np.mean([x[0] for x in f1s])) if f1s else 0.0
    tot_sup = sum(x[1] for x in f1s)
    weighted_f1 = float(sum(f * s for f, s in f1s) / tot_sup) if tot_sup > 0 else 0.0
    return {
        "threshold": round(float(threshold), 3),
        "coverage": round(cov, 4),
        "emitted": int(emit.sum()),
        "precision": round(prec, 4),
        "macroF1": round(macro_f1, 4),
        "weightedF1": round(weighted_f1, 4),
    }


def tune_multiclass_threshold(y_true, probs, labels, target_precision=0.84, min_coverage=0.55, ignore_class=None):
    grid = [round(0.35 + 0.025 * i, 3) for i in range(23)]  # 0.35 .. 0.90
    curve = [eval_multiclass_gated(y_true, probs, t, labels, ignore_class=ignore_class) for t in grid]
    # Pick lowest threshold achieving target_precision while maintaining >= min_coverage
    valid = [c for c in curve if c["precision"] >= target_precision and c["coverage"] >= min_coverage]
    if valid:
        chosen = max(valid, key=lambda c: (c["weightedF1"], c["coverage"]))
    else:
        # Fallback: maximize weightedF1 among thresholds with precision >= target_precision - 0.06
        valid2 = [c for c in curve if c["precision"] >= max(0.70, target_precision - 0.06) and c["emitted"] > 0]
        if valid2:
            chosen = max(valid2, key=lambda c: (c["weightedF1"], c["precision"]))
        else:
            chosen = max(curve, key=lambda c: (c["weightedF1"], c["precision"]))
    return chosen["threshold"], chosen, curve


def eval_multilabel_at_thresholds(y_true, probs, thresholds_by_label, labels, train_pos_counts=None, mask=None):
    """Evaluates multi-label predictions at fixed pre-tuned thresholds (with max-4 cap)."""
    if mask is not None:
        yt_all = y_true[mask]
        pr_all = probs[mask]
    else:
        yt_all = y_true
        pr_all = probs

    per_class = []
    for c, name in enumerate(labels):
        t = float(thresholds_by_label[name])
        yt = yt_all[:, c] > 0.5
        yp = pr_all[:, c] >= t
        sup = int(yt.sum())
        tp = int((yt & yp).sum())
        fp = int(((~yt) & yp).sum())
        p = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        r = tp / sup if sup > 0 else 0.0
        f1 = (2 * p * r / (p + r)) if (p + r) > 0 else 0.0
        row = {
            "label": name,
            "support": sup,
            "predicted": tp + fp,
            "tp": tp,
            "threshold": round(t, 3),
            "precision": round(p, 4),
            "recall": round(r, 4),
            "f1": round(f1, 4),
        }
        if train_pos_counts is not None:
            row["trainPos"] = int(train_pos_counts[c])
        per_class.append(row)

    active = [r for r in per_class if r["support"] > 0]
    macro_p = float(np.mean([r["precision"] for r in active])) if active else 0.0
    macro_r = float(np.mean([r["recall"] for r in active])) if active else 0.0
    macro_f1 = float(np.mean([r["f1"] for r in active])) if active else 0.0
    tot_sup = sum(r["support"] for r in active)
    weighted_f1 = float(sum(r["f1"] * r["support"] for r in active) / tot_sup) if tot_sup > 0 else 0.0

    # Micro precision/recall/F1 across all tags (with max-4 cap applied)
    tp_all = fp_all = fn_all = 0
    non_empty = 0
    for i in range(len(yt_all)):
        sel = [c for c, nm in enumerate(labels) if pr_all[i, c] >= thresholds_by_label[nm]]
        sel.sort(key=lambda c: -pr_all[i, c])
        sel = sel[:4]
        if sel:
            non_empty += 1
        pred_set = set(sel)
        true_set = set(np.where(yt_all[i] > 0.5)[0].tolist())
        tp_all += len(pred_set & true_set)
        fp_all += len(pred_set - true_set)
        fn_all += len(true_set - pred_set)
    micro_p = tp_all / (tp_all + fp_all) if (tp_all + fp_all) > 0 else 0.0
    micro_r = tp_all / (tp_all + fn_all) if (tp_all + fn_all) > 0 else 0.0
    micro_f1 = (2 * micro_p * micro_r / (micro_p + micro_r)) if (micro_p + micro_r) > 0 else 0.0

    return {
        "n": int(len(yt_all)),
        "macroPrecision": round(macro_p, 4),
        "macroRecall": round(macro_r, 4),
        "macroF1": round(macro_f1, 4),
        "weightedF1": round(weighted_f1, 4),
        "microPrecision": round(micro_p, 4),
        "microRecall": round(micro_r, 4),
        "microF1": round(micro_f1, 4),
        "nonEmptyCoverage": round(non_empty / max(1, len(yt_all)), 4),
        "perClass": per_class,
    }


def tune_multilabel_thresholds(
    y_true, probs, labels,
    target_precision=0.68, min_precision=0.55,
    min_threshold=0.45, min_oof_pos=8, min_tp=3
):
    """Tunes per-tag thresholds strictly on OOF predictions with precision/support guards."""
    grid = [round(min_threshold + 0.05 * i, 2) for i in range(int(round((0.95 - min_threshold) / 0.05)) + 1)]
    thresholds = {}
    for c, name in enumerate(labels):
        yt = y_true[:, c] > 0.5
        sup = int(yt.sum())
        if sup < 5:
            # Too few OOF positives to calibrate reliably -> abstain in Layer 3
            best_t = 1.01
        elif sup < min_oof_pos:
            # Tiny support (5..7 OOF positives): allow only high-confidence (>=0.80) high-precision (>=0.75, tp>=2)
            hi_cands = []
            for t in [t for t in grid if t >= 0.80]:
                yp = probs[:, c] >= t
                tp = int((yt & yp).sum())
                fp = int(((~yt) & yp).sum())
                p = tp / (tp + fp) if (tp + fp) > 0 else 0.0
                r = tp / sup
                f1 = (2 * p * r / (p + r)) if (p + r) > 0 else 0.0
                if p >= 0.75 and tp >= 2:
                    hi_cands.append((t, p, r, f1, tp))
            best_t = max(hi_cands, key=lambda x: (x[3], x[1], -x[0]))[0] if hi_cands else 1.01
        else:
            cands = []
            for t in grid:
                yp = probs[:, c] >= t
                tp = int((yt & yp).sum())
                fp = int(((~yt) & yp).sum())
                p = tp / (tp + fp) if (tp + fp) > 0 else 0.0
                r = tp / sup if sup > 0 else 0.0
                f1 = (2 * p * r / (p + r)) if (p + r) > 0 else 0.0
                cands.append((t, p, r, f1, tp, tp + fp))
            good = [x for x in cands if x[1] >= target_precision and x[4] >= min_tp]
            if good:
                best_t = max(good, key=lambda x: (x[3], x[1], -x[0]))[0]
            else:
                ok_floor = [x for x in cands if x[1] >= min_precision and x[4] >= min_tp]
                if ok_floor:
                    best_t = max(ok_floor, key=lambda x: (x[1], x[3], x[0]))[0]
                else:
                    best_t = 1.01
        thresholds[name] = round(float(best_t), 3)
    return thresholds


# =============================================================================
# Training & Inference (Leak-Free 5-Fold CV Inside 85% Train Split)
# =============================================================================

def train_cv_ensemble(
    X_emb, has_emb, X_geo, has_geo, X_name, has_name,
    y_cat, y_sub, y_tags, y_ar, tag_valid,
    train_idx, val_idx, vlm_cids, vlm_map,
    device, seeds=(42, 143, 244, 345, 446), epochs=75, batch_size=256, alpha=0.35
):
    """
    Trains K=len(seeds) stratified CV fold models strictly inside train_idx.
    - Early stopping uses each fold's internal 20% slice (ZERO access to outer val_idx).
    - Produces leak-free out-of-fold (OOF) predictions across all train_idx for threshold tuning.
    - Produces clean ensemble predictions & matched-subset modality ablations on untouched val_idx.
    """
    k_folds = len(seeds)
    folds = stratified_kfolds(train_idx, vlm_cids, vlm_map, k=k_folds, seed=seeds[0])

    va_emb = torch.tensor(X_emb[val_idx], device=device)
    va_geo = torch.tensor(X_geo[val_idx], device=device)
    va_nam = torch.tensor(X_name[val_idx], device=device)
    va_he = torch.tensor(has_emb[val_idx], device=device)
    va_hg = torch.tensor(has_geo[val_idx], device=device)
    va_hn = torch.tensor(has_name[val_idx], device=device)

    n_tr_all = len(train_idx)
    oof_probs = {
        "cat": np.zeros((n_tr_all, len(ALLOWED_CATEGORIES)), dtype=np.float64),
        "sub": np.zeros((n_tr_all, len(ALLOWED_SUB_STYLES)), dtype=np.float64),
        "tag": np.zeros((n_tr_all, len(ALLOWED_TAGS)), dtype=np.float64),
        "ar": np.zeros((n_tr_all, len(ALLOWED_ARABIC_STYLES)), dtype=np.float64),
    }
    val_probs = {
        "cat": np.zeros((len(val_idx), len(ALLOWED_CATEGORIES)), dtype=np.float64),
        "sub": np.zeros((len(val_idx), len(ALLOWED_SUB_STYLES)), dtype=np.float64),
        "tag": np.zeros((len(val_idx), len(ALLOWED_TAGS)), dtype=np.float64),
        "ar": np.zeros((len(val_idx), len(ALLOWED_ARABIC_STYLES)), dtype=np.float64),
        # True matched-subset ablations (without name_net leakage)
        "cat_emb_geo_noname": np.zeros((len(val_idx), len(ALLOWED_CATEGORIES)), dtype=np.float64),
        "cat_geo_only_noname": np.zeros((len(val_idx), len(ALLOWED_CATEGORIES)), dtype=np.float64),
        "cat_emb_only_noname": np.zeros((len(val_idx), len(ALLOWED_CATEGORIES)), dtype=np.float64),
    }

    models = []
    for f_idx, (seed, (tr_pos, in_va_pos)) in enumerate(zip(seeds, folds)):
        f_tr_idx = train_idx[tr_pos]
        f_va_idx = train_idx[in_va_pos]

        tr_emb = torch.tensor(X_emb[f_tr_idx], device=device)
        tr_geo = torch.tensor(X_geo[f_tr_idx], device=device)
        tr_nam = torch.tensor(X_name[f_tr_idx], device=device)
        tr_he = torch.tensor(has_emb[f_tr_idx], device=device)
        tr_hg = torch.tensor(has_geo[f_tr_idx], device=device)
        tr_hn = torch.tensor(has_name[f_tr_idx], device=device)
        tr_cat = torch.tensor(y_cat[f_tr_idx], device=device)
        tr_sub = torch.tensor(y_sub[f_tr_idx], device=device)
        tr_ar = torch.tensor(y_ar[f_tr_idx], device=device)
        tr_tags = torch.tensor(y_tags[f_tr_idx], device=device)
        tr_tv = torch.tensor(tag_valid[f_tr_idx], device=device)

        iva_emb = torch.tensor(X_emb[f_va_idx], device=device)
        iva_geo = torch.tensor(X_geo[f_va_idx], device=device)
        iva_nam = torch.tensor(X_name[f_va_idx], device=device)
        iva_he = torch.tensor(has_emb[f_va_idx], device=device)
        iva_hg = torch.tensor(has_geo[f_va_idx], device=device)
        iva_hn = torch.tensor(has_name[f_va_idx], device=device)

        w_cat = compute_class_weights(y_cat[f_tr_idx], len(ALLOWED_CATEGORIES), alpha=alpha, max_w=6.0, device=device)
        w_sub = compute_class_weights(y_sub[f_tr_idx], len(ALLOWED_SUB_STYLES), alpha=alpha, max_w=5.0, device=device)
        ar_tr_y = y_ar[f_tr_idx][y_ar[f_tr_idx] >= 0]
        w_ar = compute_class_weights(ar_tr_y, len(ALLOWED_ARABIC_STYLES), alpha=alpha, max_w=6.0, device=device)

        tv_np = tag_valid[f_tr_idx]
        pos_cnt = y_tags[f_tr_idx][tv_np].sum(axis=0)
        neg_cnt = int(tv_np.sum()) - pos_cnt
        pw = np.ones(len(ALLOWED_TAGS), dtype=np.float32)
        nz = pos_cnt > 0
        pw[nz] = np.clip(np.power(neg_cnt[nz] / pos_cnt[nz], alpha), 1.0, 4.5)
        pos_w = torch.tensor(pw, dtype=torch.float32, device=device)

        torch.manual_seed(seed)
        np.random.seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)

        model = MultiHeadFontMLP(X_emb.shape[1], X_geo.shape[1], X_name.shape[1], hidden=256, drop=0.30).to(device)
        opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=2e-2)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)

        best_score = -1.0
        best_state = None
        n_tr = len(f_tr_idx)

        for ep in range(epochs):
            model.train()
            perm = torch.randperm(n_tr, device=device)
            for b0 in range(0, n_tr, batch_size):
                idx = perm[b0:b0 + batch_size]
                be = tr_emb[idx]
                bg = tr_geo[idx]
                bn = tr_nam[idx]
                bhe = tr_he[idx].clone()
                bhg = tr_hg[idx].clone()
                bhn = tr_hn[idx].clone()

                # Modality dropout: preserve at least one of (emb, geo)
                both = (bhe > 0.5) & (bhg > 0.5)
                u = torch.rand(len(idx), device=device)
                bhe = torch.where(both & (u < 0.20), torch.zeros_like(bhe), bhe)
                bhg = torch.where(both & (u >= 0.20) & (u < 0.35), torch.zeros_like(bhg), bhg)
                # Stronger independent name-cue dropout (35%) so visual + geo features dominate
                u_n = torch.rand(len(idx), device=device)
                bhn = torch.where(u_n < 0.35, torch.zeros_like(bhn), bhn)

                lc, ls, lt, la = model(be, bg, bn, bhe, bhg, bhn)
                loss_c = F.cross_entropy(lc, tr_cat[idx], weight=w_cat, label_smoothing=0.02)
                loss_s = F.cross_entropy(ls, tr_sub[idx], weight=w_sub, label_smoothing=0.02)
                tv_b = tr_tv[idx]
                if tv_b.any():
                    loss_t = F.binary_cross_entropy_with_logits(lt[tv_b], tr_tags[idx][tv_b], pos_weight=pos_w)
                else:
                    loss_t = torch.tensor(0.0, device=device)
                am = tr_ar[idx] >= 0
                if am.any():
                    loss_a = F.cross_entropy(la[am], tr_ar[idx][am], weight=w_ar, label_smoothing=0.02)
                else:
                    loss_a = torch.tensor(0.0, device=device)

                loss = loss_c + 0.6 * loss_s + 1.5 * loss_t + 0.8 * loss_a
                opt.zero_grad()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
                opt.step()
            sched.step()

            if (ep + 1) >= 25 and ((ep + 1) % 3 == 0 or ep == epochs - 1):
                model.eval()
                with torch.no_grad():
                    lc, ls, lt, la = model(iva_emb, iva_geo, iva_nam, iva_he, iva_hg, iva_hn)
                    cm = eval_multiclass(y_cat[f_va_idx], lc.argmax(1).cpu().numpy(), ALLOWED_CATEGORIES)
                    amask = y_ar[f_va_idx] >= 0
                    am_ev = eval_multiclass(y_ar[f_va_idx], la.argmax(1).cpu().numpy(), ALLOWED_ARABIC_STYLES, mask=amask)
                    pt = torch.sigmoid(lt).cpu().numpy()
                    tv_va = tag_valid[f_va_idx]
                    tf1s = []
                    for tc in range(len(ALLOWED_TAGS)):
                        yt = y_tags[f_va_idx][tv_va, tc] > 0.5
                        sup = int(yt.sum())
                        if sup == 0:
                            continue
                        yp = pt[tv_va, tc] >= 0.5
                        tp = int((yt & yp).sum())
                        fp = int(((~yt) & yp).sum())
                        p = tp / (tp + fp) if (tp + fp) else 0.0
                        r = tp / sup
                        tf1s.append((2 * p * r / (p + r) if (p + r) else 0.0, sup))
                    tw = sum(f * s for f, s in tf1s) / max(1, sum(s for _, s in tf1s))
                score = 0.35 * cm["weightedF1"] + 0.25 * cm["macroF1"] + 0.25 * tw + 0.15 * am_ev["weightedF1"]
                if score > best_score:
                    best_score = score
                    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        model.load_state_dict(best_state)
        model.eval()
        models.append(model)
        with torch.no_grad():
            # Out-of-fold predictions on this fold's internal validation slice
            olc, ols, olt, ola = model(iva_emb, iva_geo, iva_nam, iva_he, iva_hg, iva_hn)
            oof_probs["cat"][in_va_pos] = F.softmax(olc, dim=1).cpu().numpy()
            oof_probs["sub"][in_va_pos] = F.softmax(ols, dim=1).cpu().numpy()
            oof_probs["tag"][in_va_pos] = torch.sigmoid(olt).cpu().numpy()
            oof_probs["ar"][in_va_pos] = F.softmax(ola, dim=1).cpu().numpy()

            # Ensemble accumulation on untouched outer val_idx
            lc, ls, lt, la = model(va_emb, va_geo, va_nam, va_he, va_hg, va_hn)
            val_probs["cat"] += F.softmax(lc, dim=1).cpu().numpy() / k_folds
            val_probs["sub"] += F.softmax(ls, dim=1).cpu().numpy() / k_folds
            val_probs["tag"] += torch.sigmoid(lt).cpu().numpy() / k_folds
            val_probs["ar"] += F.softmax(la, dim=1).cpu().numpy() / k_folds

            z_emb = torch.zeros_like(va_emb)
            z_geo = torch.zeros_like(va_geo)
            z_nam = torch.zeros_like(va_nam)
            z_he = torch.zeros_like(va_he)
            z_hg = torch.zeros_like(va_hg)
            z_hn = torch.zeros_like(va_hn)

            lc_eg, _, _, _ = model(va_emb, va_geo, z_nam, va_he, va_hg, z_hn)
            val_probs["cat_emb_geo_noname"] += F.softmax(lc_eg, dim=1).cpu().numpy() / k_folds
            lc_go, _, _, _ = model(z_emb, va_geo, z_nam, z_he, va_hg, z_hn)
            val_probs["cat_geo_only_noname"] += F.softmax(lc_go, dim=1).cpu().numpy() / k_folds
            lc_eo, _, _, _ = model(va_emb, z_geo, z_nam, va_he, z_hg, z_hn)
            val_probs["cat_emb_only_noname"] += F.softmax(lc_eo, dim=1).cpu().numpy() / k_folds

        print(f"  [train] fold={f_idx+1}/{k_folds} seed={seed} (tr={len(f_tr_idx)}, in_val={len(f_va_idx)}) best_in_fold_composite={best_score:.4f}")

    return models, oof_probs, val_probs


@torch.no_grad()
def predict_ensemble(models, X_emb, has_emb, X_geo, has_geo, X_name, has_name, device, batch_size=2048):
    n = len(X_emb)
    p_cat = np.zeros((n, len(ALLOWED_CATEGORIES)), dtype=np.float32)
    p_sub = np.zeros((n, len(ALLOWED_SUB_STYLES)), dtype=np.float32)
    p_tag = np.zeros((n, len(ALLOWED_TAGS)), dtype=np.float32)
    p_ar = np.zeros((n, len(ALLOWED_ARABIC_STYLES)), dtype=np.float32)

    for m in models:
        m.eval()

    inv_m = 1.0 / len(models)
    for b0 in range(0, n, batch_size):
        b1 = min(n, b0 + batch_size)
        be = torch.tensor(X_emb[b0:b1], device=device)
        bg = torch.tensor(X_geo[b0:b1], device=device)
        bn = torch.tensor(X_name[b0:b1], device=device)
        bhe = torch.tensor(has_emb[b0:b1], device=device)
        bhg = torch.tensor(has_geo[b0:b1], device=device)
        bhn = torch.tensor(has_name[b0:b1], device=device)

        sc = ss = st = sa = None
        for m in models:
            lc, ls, lt, la = m(be, bg, bn, bhe, bhg, bhn)
            pc = F.softmax(lc, dim=1)
            ps = F.softmax(ls, dim=1)
            pt = torch.sigmoid(lt)
            pa = F.softmax(la, dim=1)
            if sc is None:
                sc, ss, st, sa = pc, ps, pt, pa
            else:
                sc += pc
                ss += ps
                st += pt
                sa += pa
        p_cat[b0:b1] = (sc * inv_m).cpu().numpy()
        p_sub[b0:b1] = (ss * inv_m).cpu().numpy()
        p_tag[b0:b1] = (st * inv_m).cpu().numpy()
        p_ar[b0:b1] = (sa * inv_m).cpu().numpy()

    return p_cat, p_sub, p_tag, p_ar


# =============================================================================
# HTML Review Sheet Generator (docs/metadata/review_m3_coverage.html)
# =============================================================================

def _bar_rows(counter_pairs, total, max_val=None):
    if not counter_pairs:
        return "<tr><td colspan='4' class='muted'>No data</td></tr>"
    mv = max_val or max((v for _, v in counter_pairs), default=1) or 1
    out = []
    for label, cnt in counter_pairs:
        pct = (cnt / total * 100.0) if total > 0 else 0.0
        w = min(100.0, (cnt / mv * 100.0)) if mv > 0 else 0.0
        out.append(
            f"<tr>"
            f"<td class='lbl-col'>{esc_html(str(label))}</td>"
            f"<td class='num'>{cnt:,}</td>"
            f"<td class='num muted'>{pct:.1f}%</td>"
            f"<td class='bar-col'><div class='bar-bg'><div class='bar-fg' style='width:{w:.1f}%'></div></div></td>"
            f"</tr>"
        )
    return "".join(out)


def _metric_table_rows(per_class, show_thresh=False):
    out = []
    for r in per_class:
        cls_attr = " class='zero-row'" if r["support"] == 0 else ""
        th_td = f"<td class='num'>{r['threshold']:.2f}</td>" if show_thresh else ""
        out.append(
            f"<tr{cls_attr}>"
            f"<td><b>{esc_html(r['label'])}</b></td>"
            f"<td class='num'>{r['support']}</td>"
            f"<td class='num'>{r['predicted']}</td>"
            f"{th_td}"
            f"<td class='num'>{r['precision']:.3f}</td>"
            f"<td class='num'>{r['recall']:.3f}</td>"
            f"<td class='num'><b>{r['f1']:.3f}</b></td>"
            f"</tr>"
        )
    return "".join(out)


def _render_card(cid, rec, cat_font, spec_exists, val_truth=None):
    fam = cat_font.get("family") or cid
    m = rec.get("metrics") or {}
    prov = rec.get("provenance") or {}
    conf = rec.get("confidence") or {}

    if spec_exists:
        media_html = (
            f"<div class='img-wrap'>"
            f"<img src='../../catalog-builder/cache/specimens/{esc_html(cid)}.png' loading='lazy' alt='{esc_html(cid)}' />"
            f"</div>"
        )
    else:
        vw = m.get("visualWeight")
        xh = m.get("xHeightRatio")
        cr = m.get("contrastRatio")
        wr = m.get("widthRatio")
        wmin = m.get("weightMin")
        wmax = m.get("weightMax")
        vw_pct = min(100, max(5, int((vw or 400) / 9))) if vw else 0
        cr_pct = min(100, max(5, int((min(cr or 1.0, 6.0) / 6.0) * 100))) if cr else 0
        xh_pct = min(100, max(5, int((xh or 0.5) * 100))) if xh else 0
        media_html = (
            f"<div class='geo-card'>"
            f"<div class='geo-head'>{esc_html(fam)}</div>"
            f"<div class='geo-bars'>"
            f"<div><span>Weight {vw or '—'} ({wmin or '?'}–{wmax or '?'})</span><div class='mbar'><div style='width:{vw_pct}%'></div></div></div>"
            f"<div><span>Contrast b{m.get('contrast', 0)} ({cr if cr is not None else '—'})</span><div class='mbar'><div style='width:{cr_pct}%'></div></div></div>"
            f"<div><span>xHeight b{m.get('xHeight', 0)} ({xh if xh is not None else '—'}) · Width b{m.get('widthMin', 0)} ({wr if wr is not None else '—'})</span><div class='mbar'><div style='width:{xh_pct}%'></div></div></div>"
            f"</div>"
            f"</div>"
        )

    cats = ", ".join(rec.get("categories") or []) or "—"
    sub = rec.get("subStyle") or "—"
    ars = ", ".join(rec.get("arabicStyles") or [])
    tags = ", ".join(rec.get("tags") or []) or "—"
    prov_cat = prov.get("categories", "none")
    prov_badge = {
        "layer2_vlm": "L2 VLM",
        "layer3_mlp": "L3 MLP",
        "legacy_fallback": "Legacy",
        "none": "None",
    }.get(prov_cat, prov_cat)

    ar_row = f"<div class='row'><b>Arabic:</b> {esc_html(ars)} <span class='muted'>({esc_html(prov.get('arabicStyles',''))}, {conf.get('arabicStyles',0):.2f})</span></div>" if ars else ""
    val_row = ""
    card_cls = "card"
    if val_truth is not None:
        gt_cat = ", ".join(val_truth["gt_cat"])
        pr_cat = ", ".join(val_truth["pred_cat"]) or "—"
        ok = val_truth["match"]
        card_cls = "card card-ok" if ok else "card card-miss"
        ar_diff = ""
        if val_truth.get("gt_ar"):
            pr_ar = ", ".join(val_truth.get("pred_ar") or []) or "—"
            ar_diff = f"<br/><b>AR GT:</b> {esc_html(', '.join(val_truth['gt_ar']))} · <b>L3 AR:</b> {esc_html(pr_ar)} ({val_truth.get('pred_ar_conf', 0.0):.2f})"
        pr_tags = ", ".join(val_truth.get("pred_tags") or []) or "—"
        val_row = (
            f"<div class='val-diff'>"
            f"<b>Val GT:</b> {esc_html(gt_cat)} · <b>L3 Pred:</b> {esc_html(pr_cat)} ({val_truth['pred_conf']:.2f}) "
            f"<span class='tag-pill {'pill-ok' if ok else 'pill-miss'}'>{'MATCH' if ok else 'DIFF'}</span>"
            f"{ar_diff}"
            f"<br/><b>L3 Tags:</b> {esc_html(pr_tags)}"
            f"</div>"
        )

    return (
        f"<div class='{card_cls}'>"
        f"{media_html}"
        f"<div class='meta'>"
        f"<div class='title'><span class='fname' title='{esc_html(cid)}'>{esc_html(fam)}</span><span class='badge badge-{esc_html(prov_cat)}'>{esc_html(prov_badge)}</span></div>"
        f"{val_row}"
        f"<div class='row'><b>Cat:</b> {esc_html(cats)} ({conf.get('categories', 0):.2f}) · <b>Sub:</b> {esc_html(sub)}</div>"
        f"{ar_row}"
        f"<div class='row'><b>Tags:</b> {esc_html(tags)}</div>"
        f"<div class='row muted'>xH={m.get('xHeight', 0)} · cn={m.get('contrast', 0)} · wd={m.get('widthMin', 0)} · vw={m.get('visualWeight', '—')}</div>"
        f"</div>"
        f"</div>"
    )


def generate_review_html(
    out_path,
    merged,
    cat_map,
    specimens_dir,
    eval_summary,
    val_spot_records,
    seed=42,
):
    rng = np.random.default_rng(seed)
    all_cids = list(merged.keys())
    total_fonts = len(all_cids)
    spec_set = set()
    if os.path.isdir(specimens_dir):
        for fn in os.listdir(specimens_dir):
            if fn.endswith(".png"):
                spec_set.add(fn[:-4])

    # Aggregate histograms across all 70,023 merged records
    prov_counts = {k: Counter() for k in ("geometry", "categories", "arabicStyles", "tags")}
    xh_cnt = Counter()
    cn_cnt = Counter()
    wd_cnt = Counter()
    vw_cnt = Counter()
    cat_cnt = Counter()
    sub_cnt = Counter()
    ar_cnt = Counter()
    tag_cnt = Counter()
    ar_total_verified = 0
    ar_non_empty = 0
    latin_ar_leak = 0

    for cid, rec in merged.items():
        p = rec["provenance"]
        for k in prov_counts:
            prov_counts[k][p.get(k, "none")] += 1
        m = rec.get("metrics") or {}
        xh_cnt[m.get("xHeight", 0)] += 1
        cn_cnt[m.get("contrast", 0)] += 1
        wd_cnt[m.get("widthMin", 0)] += 1
        vw = m.get("visualWeight")
        if vw is None:
            vw_cnt["Unknown"] += 1
        else:
            b = int(min(900, max(100, round(vw / 100.0) * 100)))
            vw_cnt[f"{b}"] += 1

        if rec["categories"]:
            for c in rec["categories"]:
                cat_cnt[c] += 1
        else:
            cat_cnt["(Empty / Unclassified)"] += 1
        sub_cnt[rec.get("subStyle") or "(None)"] += 1

        is_ar_flag = bool(m.get("supportsArabic")) if m else any("arab" in s.lower() for s in (cat_map[cid].get("scripts") or []))
        if is_ar_flag:
            ar_total_verified += 1
            if rec["arabicStyles"]:
                ar_non_empty += 1
        else:
            if rec["arabicStyles"]:
                latin_ar_leak += 1
        for a in rec["arabicStyles"]:
            ar_cnt[a] += 1
        for t in rec["tags"]:
            tag_cnt[t] += 1

    def sample_cards(pool, k=20):
        if not pool:
            return []
        with_spec = [c for c in pool if c in spec_set]
        without_spec = [c for c in pool if c not in spec_set]
        rng.shuffle(with_spec)
        rng.shuffle(without_spec)
        # Prioritize visual HarfBuzz specimens (up to 14 if unseen Layer 3 exist, or 20 if all have specs)
        if without_spec and len(with_spec) >= 12:
            chosen = with_spec[:12] + without_spec[:min(k - 12, len(without_spec))]
            if len(chosen) < k:
                chosen += with_spec[12:12 + (k - len(chosen))]
        else:
            chosen = (with_spec + without_spec)[:k]
        return chosen

    sections_html = []

    def add_group_section(sec_id, title, groups):
        parts = [f"<section id='{esc_html(sec_id)}' class='sec'><h2>{esc_html(title)}</h2>"]
        for g_label, pool in groups:
            chosen = sample_cards(pool, 20)
            cards_html = "".join(
                _render_card(c, merged[c], cat_map[c], c in spec_set)
                for c in chosen
            )
            open_attr = " open" if len(groups) <= 4 else ""
            parts.append(
                f"<details{open_attr}>"
                f"<summary><span>{esc_html(g_label)}</span><span class='cnt'>{len(pool):,} fonts · showing {len(chosen)}</span></summary>"
                f"<div class='cards'>{cards_html or '<p class=muted>No fonts in this group.</p>'}</div>"
                f"</details>"
            )
        parts.append("</section>")
        sections_html.append("".join(parts))

    # 1. Held-out Validation Spot-Check Cards (40 random val fonts with HarfBuzz PNG + GT vs L3 pred)
    val_sample = list(val_spot_records)
    rng.shuffle(val_sample)
    val_sample = val_sample[:40]
    val_cards_html = "".join(
        _render_card(vr["cid"], merged[vr["cid"]], cat_map[vr["cid"]], vr["cid"] in spec_set, val_truth=vr)
        for vr in val_sample
    )
    sections_html.append(
        f"<section id='sec-val-spot' class='sec'>"
        f"<h2>Held-Out 15% Validation Spot-Check (Unseen by MLP · Ground Truth vs Layer 3 Prediction) <span class='cnt'>{len(val_spot_records)} val fonts · showing {len(val_sample)}</span></h2>"
        f"<div class='cards'>{val_cards_html}</div>"
        f"</section>"
    )

    # 2. 20 random specimen cards per Arabic style
    ar_groups = [
        (f"{a} ({ARABIC_STYLE_LABELS.get(a, a)})", [c for c in all_cids if a in merged[c]["arabicStyles"]])
        for a in ALLOWED_ARABIC_STYLES
    ]
    add_group_section("sec-arabic", "Arabic Styles — 20 Random Specimen Cards per Style", ar_groups)

    # 3. 20 random specimen cards per Latin category
    cat_groups = [
        (cat, [c for c in all_cids if cat in merged[c]["categories"]])
        for cat in ALLOWED_CATEGORIES
    ]
    add_group_section("sec-categories", "Canonical Categories — 20 Random Specimen Cards per Category", cat_groups)

    # 4. 20 random specimen cards per contrast bucket & xHeight bucket
    bucket_groups = [
        ("xHeight = 1 (Low)", [c for c in all_cids if (merged[c].get("metrics") or {}).get("xHeight") == 1]),
        ("xHeight = 2 (Medium)", [c for c in all_cids if (merged[c].get("metrics") or {}).get("xHeight") == 2]),
        ("xHeight = 3 (High)", [c for c in all_cids if (merged[c].get("metrics") or {}).get("xHeight") == 3]),
        ("Contrast = 1 (Low / Monoline)", [c for c in all_cids if (merged[c].get("metrics") or {}).get("contrast") == 1]),
        ("Contrast = 2 (Medium)", [c for c in all_cids if (merged[c].get("metrics") or {}).get("contrast") == 2]),
        ("Contrast = 3 (High)", [c for c in all_cids if (merged[c].get("metrics") or {}).get("contrast") == 3]),
    ]
    add_group_section("sec-buckets", "Geometry Buckets (xHeight & Contrast) — 20 Random Specimen Cards per Bucket", bucket_groups)

    # 5. 20 random specimen cards per mood tag
    tag_groups = [
        (t, [c for c in all_cids if t in merged[c]["tags"]])
        for t in ALLOWED_TAGS
    ]
    add_group_section("sec-tags", "Mood & Use-Case Tags — 20 Random Specimen Cards per Tag", tag_groups)

    ev_cat = eval_summary["categories"]
    ev_cat_g = eval_summary["categoriesGated"]
    ev_cat_lat = eval_summary["categoriesLatin"]
    ev_cat_lat_g = eval_summary["categoriesLatinGated"]
    ev_sub = eval_summary["subStyle"]
    ev_sub_g = eval_summary["subStyleGated"]
    ev_ar = eval_summary["arabicStyles"]
    ev_ar_g = eval_summary["arabicStylesGated"]
    ev_tag = eval_summary["tagsLatin"]
    ev_tag_all = eval_summary["tagsAll"]
    ev_mod = eval_summary["modalityAblation"]

    cat_cov_all = sum(1 for r in merged.values() if r["categories"])
    tag_cov_all = sum(1 for r in merged.values() if r["tags"])
    sub_cov_all = sum(1 for r in merged.values() if r.get("subStyle"))
    geo_cov_all = sum(1 for r in merged.values() if r["provenance"]["geometry"] == "layer1_direct")

    prov_rows = []
    for field_name in ("geometry", "categories", "arabicStyles", "tags"):
        pc = prov_counts[field_name]
        prov_rows.append(
            f"<tr>"
            f"<td><b>{field_name}</b></td>"
            f"<td class='num'>{pc.get('layer1_direct', 0):,}</td>"
            f"<td class='num'>{pc.get('layer2_vlm', 0):,}</td>"
            f"<td class='num'>{pc.get('layer3_mlp', 0):,}</td>"
            f"<td class='num'>{pc.get('legacy_fallback', 0):,}</td>"
            f"<td class='num muted'>{pc.get('none', 0):,}</td>"
            f"</tr>"
        )

    vw_order = ["100", "200", "300", "400", "500", "600", "700", "800", "900", "Unknown"]
    html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Phase M3 — PyTorch Multi-Head Classifier &amp; 70k Coverage Review</title>
<style>
  :root {{ --bg:#f8f8f7; --card:#ffffff; --ink:#141414; --muted:#636360; --line:#e4e4e0; --bar:#1c1c1a; --ok:#15803d; --miss:#b91c1c; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; padding:28px 34px 72px; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); font-size:13px; line-height:1.45; }}
  h1 {{ margin:0 0 4px; font-size:22px; letter-spacing:-0.02em; }}
  h2 {{ margin:30px 0 10px; font-size:15px; border-bottom:1px solid var(--line); padding-bottom:6px; display:flex; align-items:center; gap:8px; }}
  h3 {{ margin:18px 0 8px; font-size:13px; text-transform:uppercase; letter-spacing:0.04em; color:var(--muted); }}
  .lead {{ color:var(--muted); margin:0 0 16px; }}
  .nav {{ display:flex; flex-wrap:wrap; gap:8px; margin:0 0 20px; }}
  .nav a {{ text-decoration:none; color:var(--ink); background:var(--card); border:1px solid var(--line); padding:5px 10px; border-radius:6px; font-size:12px; font-weight:600; }}
  .nav a:hover {{ background:#efefec; }}
  .stats {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:10px; margin-bottom:18px; }}
  .stat {{ background:var(--card); border:1px solid var(--line); border-radius:8px; padding:10px 12px; }}
  .stat .k {{ font-size:10.5px; color:var(--muted); text-transform:uppercase; letter-spacing:0.04em; }}
  .stat .v {{ font-size:18px; font-weight:700; margin-top:2px; font-variant-numeric:tabular-nums; }}
  .stat .s {{ font-size:11px; color:var(--muted); margin-top:2px; }}
  .grid-2 {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(420px,1fr)); gap:16px; margin-bottom:18px; }}
  table {{ width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--line); font-size:12px; margin-bottom:12px; }}
  th, td {{ padding:6px 9px; border-bottom:1px solid var(--line); text-align:left; }}
  th {{ background:#f2f2ef; font-weight:600; font-size:11px; text-transform:uppercase; letter-spacing:0.03em; }}
  .num {{ text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }}
  .muted {{ color:var(--muted); }}
  .zero-row {{ opacity:0.5; }}
  .lbl-col {{ width:38%; }}
  .bar-col {{ width:34%; }}
  .bar-bg {{ height:8px; background:#ecece8; border-radius:4px; overflow:hidden; }}
  .bar-fg {{ height:100%; background:var(--bar); border-radius:4px; }}
  details {{ background:var(--card); border:1px solid var(--line); border-radius:8px; margin-bottom:10px; overflow:hidden; }}
  summary {{ cursor:pointer; padding:10px 14px; font-weight:700; font-size:13px; display:flex; justify-content:space-between; align-items:center; background:#fcfcfb; border-bottom:1px solid transparent; list-style:none; }}
  details[open] summary {{ border-bottom-color:var(--line); }}
  .cnt {{ font-size:11px; font-weight:600; background:#ecece8; padding:2px 8px; border-radius:999px; color:#222; }}
  .cards {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(310px,1fr)); gap:12px; padding:12px; }}
  .card {{ background:var(--card); border:1px solid var(--line); border-radius:8px; overflow:hidden; display:flex; flex-direction:column; }}
  .card-ok {{ border-color:#86efac; }}
  .card-miss {{ border-color:#fca5a5; }}
  .img-wrap {{ background:#fff; border-bottom:1px solid var(--line); padding:6px; min-height:74px; display:flex; align-items:center; justify-content:center; }}
  .img-wrap img {{ width:100%; height:auto; display:block; }}
  .geo-card {{ background:#fafaf8; border-bottom:1px solid var(--line); padding:10px 12px; min-height:74px; display:flex; flex-direction:column; gap:6px; }}
  .geo-head {{ font-weight:700; font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }}
  .geo-bars {{ display:flex; flex-direction:column; gap:4px; font-size:10.5px; color:var(--muted); }}
  .mbar {{ height:5px; background:#e6e6e2; border-radius:3px; overflow:hidden; margin-top:2px; }}
  .mbar div {{ height:100%; background:#333; }}
  .meta {{ padding:9px 11px; display:flex; flex-direction:column; gap:3px; }}
  .title {{ font-weight:700; font-size:13px; display:flex; justify-content:space-between; align-items:center; gap:6px; }}
  .fname {{ white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }}
  .badge {{ font-size:10px; padding:1px 6px; border-radius:4px; font-weight:600; flex-shrink:0; background:#efefef; color:#222; }}
  .badge-layer2_vlm {{ background:#1c1c1a; color:#fff; }}
  .badge-layer3_mlp {{ background:#e5e5e0; color:#111; }}
  .badge-legacy_fallback {{ background:#f5f5f2; color:#666; border:1px solid #ddd; }}
  .row {{ font-size:11.5px; color:#2a2a28; }}
  .val-diff {{ font-size:11px; padding:4px 6px; background:#f6f6f3; border-radius:4px; margin-bottom:2px; }}
  .tag-pill {{ font-size:9.5px; font-weight:700; padding:1px 5px; border-radius:3px; margin-left:4px; }}
  .pill-ok {{ background:#dcfce7; color:var(--ok); }}
  .pill-miss {{ background:#fee2e2; color:var(--miss); }}
</style>
</head>
<body>
  <h1>Phase M3 — PyTorch Multi-Head Classifier &amp; 70,023-Font Coverage Review</h1>
  <p class="lead">Pure PyTorch CUDA (5-fold CV ensemble inside 85% train; zero-leakage OOF threshold calibration evaluated once on untouched 15% val: {eval_summary['split']['train']:,} train / {eval_summary['split']['val']:,} val [{eval_summary['split']['valLatin']:,} Latin, {eval_summary['split']['valArabic']:,} Arabic]). Generated {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')}.</p>

  <div class="nav">
    <a href="#sec-metrics">Validation F1</a>
    <a href="#sec-histograms">70k Histograms</a>
    <a href="#sec-val-spot">Val Spot-Check</a>
    <a href="#sec-arabic">Arabic Styles (20/ea)</a>
    <a href="#sec-categories">Categories (20/ea)</a>
    <a href="#sec-buckets">xHeight &amp; Contrast (20/ea)</a>
    <a href="#sec-tags">Mood Tags (20/ea)</a>
  </div>

  <div class="stats">
    <div class="stat"><div class="k">Total Merged Fonts</div><div class="v">{total_fonts:,}</div><div class="s">Layer 1 geometry: {geo_cov_all:,} ({geo_cov_all/total_fonts*100:.1f}%)</div></div>
    <div class="stat"><div class="k">Categories Coverage</div><div class="v">{cat_cov_all:,} ({cat_cov_all/total_fonts*100:.1f}%)</div><div class="s">L2 VLM: {prov_counts['categories']['layer2_vlm']:,} · L3 MLP: {prov_counts['categories']['layer3_mlp']:,} · Legacy: {prov_counts['categories']['legacy_fallback']:,}</div></div>
    <div class="stat"><div class="k">Arabic Style Coverage</div><div class="v">{ar_non_empty:,} / {ar_total_verified:,} ({ar_non_empty/max(1,ar_total_verified)*100:.1f}%)</div><div class="s">Latin leakage: {latin_ar_leak} (0 required)</div></div>
    <div class="stat"><div class="k">Tags Coverage (Max 4)</div><div class="v">{tag_cov_all:,} ({tag_cov_all/total_fonts*100:.1f}%)</div><div class="s">subStyle populated: {sub_cov_all:,} ({sub_cov_all/total_fonts*100:.1f}%)</div></div>
    <div class="stat"><div class="k">Val Categories (Latin / All)</div><div class="v">wF1 {ev_cat_lat['weightedF1']:.3f} / {ev_cat['weightedF1']:.3f}</div><div class="s">OOF &tau;={ev_cat_lat_g['threshold']:.2f} &rarr; Latin prec {ev_cat_lat_g['precision']:.3f}, cov {ev_cat_lat_g['coverage']*100:.1f}%</div></div>
    <div class="stat"><div class="k">Val Tags (Latin Target)</div><div class="v">wF1 {ev_tag['weightedF1']:.3f} / microF1 {ev_tag['microF1']:.3f}</div><div class="s">Latin P={ev_tag['microPrecision']:.3f} R={ev_tag['microRecall']:.3f} · All microF1={ev_tag_all['microF1']:.3f}</div></div>
    <div class="stat"><div class="k">Val Arabic Style F1</div><div class="v">wF1 {ev_ar['weightedF1']:.3f} / mF1 {ev_ar['macroF1']:.3f}</div><div class="s">OOF &tau;={ev_ar_g['threshold']:.2f} &rarr; prec {ev_ar_g['precision']:.3f}, cov {ev_ar_g['coverage']*100:.1f}%</div></div>
    <div class="stat"><div class="k">Matched Ablation (N={ev_mod['n']})</div><div class="v">{ev_mod['embGeoNameWeightedF1']:.3f} / {ev_mod['embGeoNoNameWeightedF1']:.3f} / {ev_mod['geoOnlyNoNameWeightedF1']:.3f} / {ev_mod['embOnlyNoNameWeightedF1']:.3f}</div><div class="s">E+G+N / E+G / Geo / Emb (Cat wF1)</div></div>
  </div>

  <section id="sec-metrics">
    <h2>1. Provenance Matrix &amp; Leak-Free Held-Out 15% Validation Metrics</h2>
    <table>
      <thead><tr><th>Metadata Field</th><th class="num">layer1_direct</th><th class="num">layer2_vlm</th><th class="num">layer3_mlp</th><th class="num">legacy_fallback</th><th class="num">none</th></tr></thead>
      <tbody>{''.join(prov_rows)}</tbody>
    </table>

    <div class="grid-2">
      <div>
        <h3>Canonical Categories — All Val (N={ev_cat['n']} · Acc={ev_cat['accuracy']:.3f} · OOF &tau;={ev_cat_g['threshold']:.2f} &rarr; Prec={ev_cat_g['precision']:.3f}, Latin Prec={ev_cat_lat_g['precision']:.3f})</h3>
        <table>
          <thead><tr><th>Category</th><th class="num">Support</th><th class="num">Pred</th><th class="num">Prec</th><th class="num">Recall</th><th class="num">F1</th></tr></thead>
          <tbody>{_metric_table_rows(ev_cat['perClass'])}</tbody>
        </table>

        <h3>Arabic Styles — Arabic Val (N={ev_ar['n']} · Acc={ev_ar['accuracy']:.3f} · OOF &tau;={ev_ar_g['threshold']:.2f} &rarr; Prec={ev_ar_g['precision']:.3f})</h3>
        <table>
          <thead><tr><th>Arabic Style</th><th class="num">Support</th><th class="num">Pred</th><th class="num">Prec</th><th class="num">Recall</th><th class="num">F1</th></tr></thead>
          <tbody>{_metric_table_rows(ev_ar['perClass'])}</tbody>
        </table>

        <h3>Optional SubStyle — All Val (N={ev_sub['n']} · Acc={ev_sub['accuracy']:.3f} · OOF &tau;={ev_sub_g['threshold']:.2f} &rarr; Prec={ev_sub_g['precision']:.3f})</h3>
        <table>
          <thead><tr><th>SubStyle</th><th class="num">Support</th><th class="num">Pred</th><th class="num">Prec</th><th class="num">Recall</th><th class="num">F1</th></tr></thead>
          <tbody>{_metric_table_rows(ev_sub['perClass'])}</tbody>
        </table>
      </div>

      <div>
        <h3>Mood &amp; Use-Case Tags — Latin Held-Out Val (N={ev_tag['n']} · OOF-Calibrated Thresholds, Max 4)</h3>
        <table>
          <thead><tr><th>Tag</th><th class="num">Support</th><th class="num">Pred</th><th class="num">&tau;<sub>lat</sub></th><th class="num">Prec</th><th class="num">Recall</th><th class="num">F1</th></tr></thead>
          <tbody>{_metric_table_rows(ev_tag['perClass'], show_thresh=True)}</tbody>
        </table>
      </div>
    </div>
  </section>

  <section id="sec-histograms">
    <h2>2. Full 70,023-Font Distributions &amp; Bucket Histograms</h2>
    <div class="grid-2">
      <div>
        <h3>xHeight Buckets (All 70,023)</h3>
        <table><tbody>{_bar_rows([(f"Bucket {k} ({['Unknown','Low','Mid','High'][k]})", xh_cnt[k]) for k in (1,2,3,0)], total_fonts)}</tbody></table>
        <h3>Contrast Buckets (All 70,023)</h3>
        <table><tbody>{_bar_rows([(f"Bucket {k} ({['Unknown','Low / Monoline','Medium','High'][k]})", cn_cnt[k]) for k in (1,2,3,0)], total_fonts)}</tbody></table>
        <h3>Width (widthMin) Buckets (All 70,023)</h3>
        <table><tbody>{_bar_rows([(f"Bucket {k} ({['Unknown','Condensed','Normal','Extended'][k]})", wd_cnt[k]) for k in (1,2,3,0)], total_fonts)}</tbody></table>
        <h3>Visual Weight Distribution (All 70,023)</h3>
        <table><tbody>{_bar_rows([(k, vw_cnt[k]) for k in vw_order], total_fonts)}</tbody></table>
      </div>
      <div>
        <h3>Canonical Categories (All 70,023)</h3>
        <table><tbody>{_bar_rows([(c, cat_cnt[c]) for c in ALLOWED_CATEGORIES] + [("(Empty / Unclassified)", cat_cnt["(Empty / Unclassified)"])], total_fonts)}</tbody></table>
        <h3>Canonical Arabic Styles (Arabic-Only: {ar_total_verified:,} verified)</h3>
        <table><tbody>{_bar_rows([(f"{a} ({ARABIC_STYLE_LABELS[a]})", ar_cnt[a]) for a in ALLOWED_ARABIC_STYLES], max(1, ar_total_verified))}</tbody></table>
        <h3>Mood &amp; Use-Case Tags (All 70,023)</h3>
        <table><tbody>{_bar_rows([(t, tag_cnt[t]) for t in ALLOWED_TAGS], total_fonts)}</tbody></table>
      </div>
    </div>
  </section>

  {''.join(sections_html)}
</body>
</html>
"""
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    tmp = out_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fp:
        fp.write(html)
    os.replace(tmp, out_path)


# =============================================================================
# Main Pipeline
# =============================================================================

def main():
    parser = argparse.ArgumentParser(description="Phase M3: Pure-PyTorch Multi-Head Classifier & 70k Merge")
    parser.add_argument("--catalog", default="vault_snapshots/catalog_master.json.gz")
    parser.add_argument("--embeddings-bin", default="vault_snapshots/font_embeddings.bin")
    parser.add_argument("--embeddings-ids", default="vault_snapshots/font_embeddings_ids.json.gz")
    parser.add_argument("--metrics", default="vault_snapshots/font_metrics_v2.json")
    parser.add_argument("--vlm", default="vault_snapshots/vlm_labels_v2.jsonl")
    parser.add_argument("--specimens-dir", default="catalog-builder/cache/specimens")
    parser.add_argument("--out-metadata", default="vault_snapshots/font_metadata_v2.json")
    parser.add_argument("--out-html", default="docs/metadata/review_m3_coverage.html")
    parser.add_argument("--out-eval", default="catalog-builder/cache/m3_eval_metrics.json")
    parser.add_argument("--out-ckpt", default="catalog-builder/cache/metadata_mlp_v2.pt")
    parser.add_argument("--epochs", type=int, default=75)
    parser.add_argument("--batch-size", type=int, default=256)
    parser.add_argument("--alpha", type=float, default=0.35)
    parser.add_argument("--seeds", default="42,143,244,345,446")
    args = parser.parse_args()

    t0 = time.time()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[m3] Device: {device}" + (f" ({torch.cuda.get_device_name(0)})" if torch.cuda.is_available() else ""))

    # 1. Load all inputs (read-only)
    print("[m3] Loading catalog, embeddings, Layer 1 metrics, and Layer 2 VLM labels...")
    with gzip.open(args.catalog, "rt", encoding="utf-8") as fp:
        cat_data = json.load(fp)
    cat_fonts = cat_data["fonts"] if isinstance(cat_data, dict) else cat_data
    cat_map = {f["canonicalId"]: f for f in cat_fonts}
    all_cids = [f["canonicalId"] for f in cat_fonts]

    emb_mat, emb_idx, emb_dim = load_embeddings(args.embeddings_bin, args.embeddings_ids)
    with open(args.metrics, "r", encoding="utf-8") as fp:
        metrics_map = json.load(fp)
    vlm_map, vlm_lines = load_vlm_jsonl(args.vlm)

    print(
        f"[m3] Loaded: catalog={len(all_cids):,}, embeddings={len(emb_idx):,}x{emb_dim}, "
        f"metrics={len(metrics_map):,} (ok={sum(1 for v in metrics_map.values() if v.get('ok')):,}), "
        f"vlm={len(vlm_map):,} unique ({vlm_lines:,} lines)"
    )

    # 2. Build labeled training/val arrays from VLM records present in catalog
    vlm_cids = sorted(cid for cid in vlm_map if cid in cat_map)
    train_idx, val_idx = stratified_split(vlm_cids, vlm_map, val_frac=0.15, seed=42)
    print(f"[m3] Stratified split: train={len(train_idx):,}, val={len(val_idx):,} ({len(val_idx)/len(vlm_cids)*100:.2f}%)")

    # Fit scaler strictly on train_idx only
    train_cids_only = [vlm_cids[i] for i in train_idx]
    _, _, _, _, _, _, scaler = build_feature_arrays(
        train_cids_only, cat_map, emb_mat, emb_idx, emb_dim, metrics_map, scaler=None
    )
    X_emb, has_emb, X_geo, has_geo, X_name, has_name, _ = build_feature_arrays(
        vlm_cids, cat_map, emb_mat, emb_idx, emb_dim, metrics_map, scaler=scaler
    )

    n_vlm = len(vlm_cids)
    y_cat = np.zeros(n_vlm, dtype=np.int64)
    y_sub = np.zeros(n_vlm, dtype=np.int64)
    y_ar = np.full(n_vlm, -1, dtype=np.int64)
    y_tags = np.zeros((n_vlm, len(ALLOWED_TAGS)), dtype=np.float32)

    for i, cid in enumerate(vlm_cids):
        r = vlm_map[cid]
        cats = r.get("categories") or ["Display"]
        y_cat[i] = CAT2I.get(cats[0], CAT2I["Display"])
        y_sub[i] = SUB2I.get(r.get("subStyle"), 0)
        if r.get("isArabic") and r.get("arabicStyles"):
            ars = r["arabicStyles"][0]
            if ars in AR2I:
                y_ar[i] = AR2I[ars]
        for t in r.get("tags") or []:
            if t in TAG2I:
                y_tags[i, TAG2I[t]] = 1.0

    # Mask out empty-tag VLM records (63 Latin records where M2 stripped non-canonical tags)
    # so they do not inject false-negative gradients into the tag head.
    tag_valid = y_tags.sum(axis=1) > 0.5
    print(f"[m3] Tag supervision valid on {int(tag_valid.sum()):,}/{n_vlm:,} VLM fonts (masked {int((~tag_valid).sum())} empty-tag records)")

    # 3. Train Leak-Free 5-Fold CV Pure-PyTorch Ensemble (strictly inside 85% train_idx)
    seeds = [int(s.strip()) for s in args.seeds.split(",") if s.strip()]
    print(f"[m3] Training {len(seeds)}-fold CV MultiHeadFontMLP ensemble (epochs={args.epochs}, alpha={args.alpha})...")
    models, oof, vp = train_cv_ensemble(
        X_emb, has_emb, X_geo, has_geo, X_name, has_name,
        y_cat, y_sub, y_tags, y_ar, tag_valid,
        train_idx, val_idx, vlm_cids, vlm_map,
        device=device, seeds=seeds, epochs=args.epochs, batch_size=args.batch_size, alpha=args.alpha,
    )

    # Save PyTorch checkpoint bundle
    os.makedirs(os.path.dirname(os.path.abspath(args.out_ckpt)), exist_ok=True)
    torch.save({
        "seeds": seeds,
        "emb_dim": emb_dim,
        "geo_dim": X_geo.shape[1],
        "name_dim": X_name.shape[1],
        "scaler_mean": scaler[0],
        "scaler_std": scaler[1],
        "state_dicts": [{k: v.cpu() for k, v in m.state_dict().items()} for m in models],
    }, args.out_ckpt)

    # 4. Tune Confidence Thresholds STRICTLY on 85% OOF (Population-Matched: Latin OOF for Latin, Arabic OOF for Arabic)
    yt_cat = y_cat[train_idx]
    yt_sub = y_sub[train_idx]
    yt_tags = y_tags[train_idx]
    yt_ar = y_ar[train_idx]
    yt_tv = tag_valid[train_idx]
    ar_tr_mask = yt_ar >= 0
    lat_tr_mask = ~ar_tr_mask

    tau_cat, _, _ = tune_multiclass_threshold(
        yt_cat[lat_tr_mask], oof["cat"][lat_tr_mask], ALLOWED_CATEGORIES, target_precision=0.84, min_coverage=0.58
    )
    tau_sub, _, _ = tune_multiclass_threshold(
        yt_sub[lat_tr_mask], oof["sub"][lat_tr_mask], ALLOWED_SUB_STYLES, target_precision=0.82, min_coverage=0.55, ignore_class=0
    )
    tau_ar, _, _ = tune_multiclass_threshold(
        yt_ar[ar_tr_mask], oof["ar"][ar_tr_mask], ALLOWED_ARABIC_STYLES, target_precision=0.78, min_coverage=0.55
    )
    tau_tags_lat = tune_multilabel_thresholds(
        yt_tags[lat_tr_mask & yt_tv], oof["tag"][lat_tr_mask & yt_tv], ALLOWED_TAGS,
        target_precision=0.68, min_precision=0.55, min_threshold=0.45, min_oof_pos=8, min_tp=3
    )
    tau_tags_ar = tune_multilabel_thresholds(
        yt_tags[ar_tr_mask & yt_tv], oof["tag"][ar_tr_mask & yt_tv], ALLOWED_TAGS,
        target_precision=0.70, min_precision=0.58, min_threshold=0.45, min_oof_pos=8, min_tp=3
    )

    # 5. Evaluate ONCE, Leak-Free, on Untouched 15% Held-Out Validation Split
    yv_cat = y_cat[val_idx]
    yv_sub = y_sub[val_idx]
    yv_tags = y_tags[val_idx]
    yv_ar = y_ar[val_idx]
    yv_tv = tag_valid[val_idx]
    ar_val_mask = yv_ar >= 0
    lat_val_mask = ~ar_val_mask

    ev_cat = eval_multiclass(yv_cat, vp["cat"].argmax(1), ALLOWED_CATEGORIES)
    ev_cat_gated = eval_multiclass_gated(yv_cat, vp["cat"], tau_cat, ALLOWED_CATEGORIES)
    ev_cat_lat = eval_multiclass(yv_cat, vp["cat"].argmax(1), ALLOWED_CATEGORIES, mask=lat_val_mask)
    ev_cat_lat_gated = eval_multiclass_gated(yv_cat[lat_val_mask], vp["cat"][lat_val_mask], tau_cat, ALLOWED_CATEGORIES)
    ev_cat_ar = eval_multiclass(yv_cat, vp["cat"].argmax(1), ALLOWED_CATEGORIES, mask=ar_val_mask)

    ev_sub = eval_multiclass(yv_sub, vp["sub"].argmax(1), ALLOWED_SUB_STYLES)
    ev_sub_gated = eval_multiclass_gated(yv_sub, vp["sub"], tau_sub, ALLOWED_SUB_STYLES, ignore_class=0)
    ev_sub_lat_gated = eval_multiclass_gated(yv_sub[lat_val_mask], vp["sub"][lat_val_mask], tau_sub, ALLOWED_SUB_STYLES, ignore_class=0)

    ev_ar = eval_multiclass(yv_ar, vp["ar"].argmax(1), ALLOWED_ARABIC_STYLES, mask=ar_val_mask)
    ev_ar_gated = eval_multiclass_gated(yv_ar[ar_val_mask], vp["ar"][ar_val_mask], tau_ar, ALLOWED_ARABIC_STYLES)

    ev_tags_lat = eval_multilabel_at_thresholds(
        yv_tags, vp["tag"], tau_tags_lat, ALLOWED_TAGS,
        train_pos_counts=yt_tags[lat_tr_mask & yt_tv].sum(axis=0),
        mask=(lat_val_mask & yv_tv),
    )
    ev_tags_ar = eval_multilabel_at_thresholds(
        yv_tags, vp["tag"], tau_tags_ar, ALLOWED_TAGS,
        train_pos_counts=yt_tags[ar_tr_mask & yt_tv].sum(axis=0),
        mask=(ar_val_mask & yv_tv),
    )
    # Combined held-out tag eval using the exact population-matched threshold per font (Latin vs Arabic)
    tp_all = fp_all = fn_all = non_empty_all = 0
    valid_val_rows = np.where(yv_tv)[0]
    for vi_local in valid_val_rows:
        tmap = tau_tags_ar if ar_val_mask[vi_local] else tau_tags_lat
        sel = [c for c, nm in enumerate(ALLOWED_TAGS) if vp["tag"][vi_local, c] >= tmap[nm]]
        sel.sort(key=lambda c: -vp["tag"][vi_local, c])
        sel = sel[:4]
        if sel:
            non_empty_all += 1
        ps = set(sel)
        ts = set(np.where(yv_tags[vi_local] > 0.5)[0].tolist())
        tp_all += len(ps & ts)
        fp_all += len(ps - ts)
        fn_all += len(ts - ps)
    mp_all = tp_all / (tp_all + fp_all) if (tp_all + fp_all) else 0.0
    mr_all = tp_all / (tp_all + fn_all) if (tp_all + fn_all) else 0.0
    mf1_all = (2 * mp_all * mr_all / (mp_all + mr_all)) if (mp_all + mr_all) else 0.0
    ev_tags_all = {
        "n": int(len(valid_val_rows)),
        "microPrecision": round(mp_all, 4),
        "microRecall": round(mr_all, 4),
        "microF1": round(mf1_all, 4),
        "nonEmptyCoverage": round(non_empty_all / max(1, len(valid_val_rows)), 4),
    }

    # True matched-subset modality ablation on val samples that have BOTH emb and geo
    both_val_mask = (has_emb[val_idx] > 0.5) & (has_geo[val_idx] > 0.5)
    ev_egn = eval_multiclass(yv_cat, vp["cat"].argmax(1), ALLOWED_CATEGORIES, mask=both_val_mask)
    ev_eg = eval_multiclass(yv_cat, vp["cat_emb_geo_noname"].argmax(1), ALLOWED_CATEGORIES, mask=both_val_mask)
    ev_go = eval_multiclass(yv_cat, vp["cat_geo_only_noname"].argmax(1), ALLOWED_CATEGORIES, mask=both_val_mask)
    ev_eo = eval_multiclass(yv_cat, vp["cat_emb_only_noname"].argmax(1), ALLOWED_CATEGORIES, mask=both_val_mask)

    eval_summary = {
        "calibrationProtocol": "5-fold stratified CV inside 85% train; all early stopping and population-matched thresholds tuned strictly on OOF; evaluated once leak-free on untouched 15% val.",
        "split": {
            "totalVlm": len(vlm_cids),
            "train": int(len(train_idx)),
            "val": int(len(val_idx)),
            "valArabic": int(ar_val_mask.sum()),
            "valLatin": int(lat_val_mask.sum()),
            "valTagValid": int(yv_tv.sum()),
        },
        "hyperparams": {
            "seeds": seeds,
            "epochs": args.epochs,
            "batchSize": args.batch_size,
            "classWeightAlpha": args.alpha,
        },
        "thresholds": {
            "categories": tau_cat,
            "subStyle": tau_sub,
            "arabicStyles": tau_ar,
            "tagsLatin": tau_tags_lat,
            "tagsArabic": tau_tags_ar,
        },
        "categories": ev_cat,
        "categoriesGated": ev_cat_gated,
        "categoriesLatin": ev_cat_lat,
        "categoriesLatinGated": ev_cat_lat_gated,
        "categoriesArabic": ev_cat_ar,
        "subStyle": ev_sub,
        "subStyleGated": ev_sub_gated,
        "subStyleLatinGated": ev_sub_lat_gated,
        "arabicStyles": ev_ar,
        "arabicStylesGated": ev_ar_gated,
        "tagsLatin": ev_tags_lat,
        "tagsArabic": ev_tags_ar,
        "tagsAll": ev_tags_all,
        "modalityAblation": {
            "n": int(both_val_mask.sum()),
            "embGeoNameAccuracy": ev_egn["accuracy"],
            "embGeoNameWeightedF1": ev_egn["weightedF1"],
            "embGeoNameMacroF1": ev_egn["macroF1"],
            "embGeoNoNameAccuracy": ev_eg["accuracy"],
            "embGeoNoNameWeightedF1": ev_eg["weightedF1"],
            "embGeoNoNameMacroF1": ev_eg["macroF1"],
            "geoOnlyNoNameAccuracy": ev_go["accuracy"],
            "geoOnlyNoNameWeightedF1": ev_go["weightedF1"],
            "embOnlyNoNameAccuracy": ev_eo["accuracy"],
            "embOnlyNoNameWeightedF1": ev_eo["weightedF1"],
        },
    }

    print(
        f"[m3] VAL CAT (All/Lat): acc={ev_cat['accuracy']:.3f}/{ev_cat_lat['accuracy']:.3f} "
        f"wF1={ev_cat['weightedF1']:.3f}/{ev_cat_lat['weightedF1']:.3f} mF1={ev_cat['macroF1']:.3f}/{ev_cat_lat['macroF1']:.3f} "
        f"| OOF-Gated(tau={tau_cat:.3f}): All prec={ev_cat_gated['precision']:.3f} cov={ev_cat_gated['coverage']*100:.1f}%, "
        f"Lat prec={ev_cat_lat_gated['precision']:.3f} cov={ev_cat_lat_gated['coverage']*100:.1f}%"
    )
    print(
        f"[m3] VAL SUB (All/Lat): acc={ev_sub['accuracy']:.3f} wF1={ev_sub['weightedF1']:.3f} "
        f"| OOF-Gated(tau={tau_sub:.3f}): All prec={ev_sub_gated['precision']:.3f} cov={ev_sub_gated['coverage']*100:.1f}%, "
        f"Lat prec={ev_sub_lat_gated['precision']:.3f} cov={ev_sub_lat_gated['coverage']*100:.1f}%"
    )
    print(
        f"[m3] VAL AR           : acc={ev_ar['accuracy']:.3f} wF1={ev_ar['weightedF1']:.3f} mF1={ev_ar['macroF1']:.3f} "
        f"| OOF-Gated(tau={tau_ar:.3f}): prec={ev_ar_gated['precision']:.3f} cov={ev_ar_gated['coverage']*100:.1f}%"
    )
    print(
        f"[m3] VAL TAG (Latin)  : wF1={ev_tags_lat['weightedF1']:.3f} mF1={ev_tags_lat['macroF1']:.3f} "
        f"microP={ev_tags_lat['microPrecision']:.3f} microR={ev_tags_lat['microRecall']:.3f} microF1={ev_tags_lat['microF1']:.3f} "
        f"cov={ev_tags_lat['nonEmptyCoverage']*100:.1f}%"
    )
    print(
        f"[m3] VAL TAG (Arabic) : wF1={ev_tags_ar['weightedF1']:.3f} microP={ev_tags_ar['microPrecision']:.3f} "
        f"microR={ev_tags_ar['microRecall']:.3f} microF1={ev_tags_ar['microF1']:.3f} | All microF1={ev_tags_all['microF1']:.3f}"
    )
    print(
        f"[m3] ABLATION (N={both_val_mask.sum()}, Cat wF1): "
        f"E+G+N={ev_egn['weightedF1']:.3f} | E+G={ev_eg['weightedF1']:.3f} | Geo={ev_go['weightedF1']:.3f} | Emb={ev_eo['weightedF1']:.3f}"
    )

    # Prepare validation spot-check records for review_m3_coverage.html
    val_spot_records = []
    for k, vi in enumerate(val_idx):
        cid = vlm_cids[vi]
        r_vlm = vlm_map[cid]
        p_c = vp["cat"][k]
        top_c = int(p_c.argmax())
        top_p = float(p_c[top_c])
        pred_cat = [ALLOWED_CATEGORIES[top_c]] if top_p >= tau_cat else []
        gt_cat = r_vlm["categories"]

        is_ar_v = bool(ar_val_mask[k])
        tmap = tau_tags_ar if is_ar_v else tau_tags_lat
        pt_row = vp["tag"][k]
        t_hits = [c for c, nm in enumerate(ALLOWED_TAGS) if pt_row[c] >= tmap[nm]]
        t_hits.sort(key=lambda c: -pt_row[c])
        pred_tags = [ALLOWED_TAGS[c] for c in t_hits[:4]]

        gt_ar = r_vlm.get("arabicStyles") or [] if is_ar_v else []
        pred_ar = []
        pred_ar_conf = 0.0
        if is_ar_v:
            p_a = vp["ar"][k]
            top_a = int(p_a.argmax())
            pred_ar_conf = float(p_a[top_a])
            if pred_ar_conf >= tau_ar:
                pred_ar = [ALLOWED_ARABIC_STYLES[top_a]]

        val_spot_records.append({
            "cid": cid,
            "gt_cat": gt_cat,
            "pred_cat": pred_cat,
            "pred_conf": top_p,
            "match": bool(pred_cat and pred_cat[0] in gt_cat),
            "gt_ar": gt_ar,
            "pred_ar": pred_ar,
            "pred_ar_conf": pred_ar_conf,
            "pred_tags": pred_tags,
        })

    # 6. Predict across all 70,023 fonts that have at least one real visual/geometric signal
    print("[m3] Running batched CUDA inference across all 70,023 catalog fonts...")
    X_emb_all, h_emb_all, X_geo_all, h_geo_all, X_name_all, h_name_all, _ = build_feature_arrays(
        all_cids, cat_map, emb_mat, emb_idx, emb_dim, metrics_map, scaler=scaler
    )
    p_cat_all, p_sub_all, p_tag_all, p_ar_all = predict_ensemble(
        models, X_emb_all, h_emb_all, X_geo_all, h_geo_all, X_name_all, h_name_all, device=device
    )

    # 7. Merge Layers 1 + 2 + 3 + Legacy Fallback with strict precedence rules (Section 6.3)
    print("[m3] Merging all 70,023 fonts into unified font_metadata_v2.json...")
    merged = {}
    omitted_vlm_conf_count = 0
    tag_thresh_lat_vec = np.array([tau_tags_lat[t] for t in ALLOWED_TAGS], dtype=np.float32)
    tag_thresh_ar_vec = np.array([tau_tags_ar[t] for t in ALLOWED_TAGS], dtype=np.float32)

    for i, cid in enumerate(all_cids):
        cf = cat_map[cid]
        m1_raw = metrics_map.get(cid)
        m1 = m1_raw if (m1_raw and m1_raw.get("ok")) else None
        vlm = vlm_map.get(cid)
        has_signal = bool(h_emb_all[i] > 0.5 or h_geo_all[i] > 0.5)

        # Deterministic Arabic gating: prefer Layer 1 cmap fact whenever ok; else catalog script
        if m1 is not None:
            is_arabic = bool(m1.get("supportsArabic"))
        else:
            is_arabic = any("arab" in str(s).lower() for s in (cf.get("scripts") or []))

        prov_geo = "layer1_direct" if m1 is not None else "none"

        # --- Categories & subStyle ---
        if vlm is not None and vlm.get("categories"):
            cats = [c for c in vlm["categories"] if c in ALLOWED_CATEGORIES_SET][:2]
            if not cats:
                cats = normalize_legacy_categories(vlm["categories"])
            sub_style = vlm.get("subStyle") if vlm.get("subStyle") in ALLOWED_SUB_STYLES_SET else None
            raw_conf = float(vlm.get("confidence") or 0.0)
            if raw_conf <= 0.0:
                omitted_vlm_conf_count += 1
                vlm_conf = OMITTED_VLM_CONFIDENCE_IMPUTE
            else:
                vlm_conf = round(min(1.0, raw_conf), 4)
            prov_cat = "layer2_vlm"
            conf_cat = vlm_conf
        else:
            cats = []
            sub_style = None
            prov_cat = "none"
            conf_cat = 0.0
            if has_signal:
                top_c = int(p_cat_all[i].argmax())
                top_cp = float(p_cat_all[i, top_c])
                if top_cp >= tau_cat:
                    cats = [ALLOWED_CATEGORIES[top_c]]
                    prov_cat = "layer3_mlp"
                    conf_cat = round(top_cp, 4)
                    # Only emit Layer 3 subStyle when Layer 3 also emitted a category, AND check compatibility
                    top_s = int(p_sub_all[i].argmax())
                    top_sp = float(p_sub_all[i, top_s])
                    cand_sub = ALLOWED_SUB_STYLES[top_s] if top_s != 0 else None
                    if cand_sub and top_sp >= tau_sub and is_compatible_l3_substyle(cats[0], cand_sub):
                        sub_style = cand_sub
            if not cats:
                leg_cats = normalize_legacy_categories(
                    cf.get("categories"),
                    l3_probs=p_cat_all[i] if has_signal else None,
                )
                if leg_cats:
                    cats = leg_cats
                    prov_cat = "legacy_fallback"
                    conf_cat = 0.5
                    if cf.get("subStyle") in ALLOWED_SUB_STYLES_SET:
                        sub_style = cf.get("subStyle")

        # --- Arabic Styles (strictly gated by is_arabic) ---
        if not is_arabic:
            ar_styles = []
            prov_ar = "none"
            conf_ar = 0.0
        elif vlm is not None and vlm.get("isArabic") and vlm.get("arabicStyles"):
            ar_styles = [a for a in vlm["arabicStyles"] if a in ALLOWED_ARABIC_STYLES_SET][:2]
            raw_conf = float(vlm.get("confidence") or 0.0)
            vlm_conf = OMITTED_VLM_CONFIDENCE_IMPUTE if raw_conf <= 0.0 else round(min(1.0, raw_conf), 4)
            prov_ar = "layer2_vlm"
            conf_ar = vlm_conf
        else:
            ar_styles = []
            prov_ar = "none"
            conf_ar = 0.0
            if has_signal:
                top_a = int(p_ar_all[i].argmax())
                top_ap = float(p_ar_all[i, top_a])
                if top_ap >= tau_ar:
                    ar_styles = [ALLOWED_ARABIC_STYLES[top_a]]
                    prov_ar = "layer3_mlp"
                    conf_ar = round(top_ap, 4)
            if not ar_styles:
                leg_ar = normalize_legacy_arabic_styles(cf.get("arabicStyles"), True)
                if leg_ar:
                    ar_styles = leg_ar
                    prov_ar = "legacy_fallback"
                    conf_ar = 0.5

        # --- Mood & Use-Case Tags (max 4, controlled 24-tag vocabulary only) ---
        # Preserve non-empty Layer 2 VLM tags verbatim; if VLM returned empty tags (63 stripped Latin records),
        # allow Layer 3 fallback without overwriting any Layer 2 label.
        vlm_tags = normalize_v2_tags(vlm.get("tags")) if vlm is not None else []
        if vlm_tags:
            tags = vlm_tags
            raw_conf = float(vlm.get("confidence") or 0.0)
            vlm_conf = OMITTED_VLM_CONFIDENCE_IMPUTE if raw_conf <= 0.0 else round(min(1.0, raw_conf), 4)
            prov_tag = "layer2_vlm"
            conf_tag = vlm_conf
        else:
            tags = []
            prov_tag = "none"
            conf_tag = 0.0
            if has_signal:
                probs_t = p_tag_all[i]
                tvec = tag_thresh_ar_vec if is_arabic else tag_thresh_lat_vec
                hits = np.where(probs_t >= tvec)[0]
                if hits.size > 0:
                    order = hits[np.argsort(-probs_t[hits])][:4]
                    tags = [ALLOWED_TAGS[int(j)] for j in order]
                    prov_tag = "layer3_mlp"
                    conf_tag = round(float(np.mean(probs_t[order])), 4)
            if not tags:
                leg_tags = normalize_v2_tags(cf.get("tags"))
                if leg_tags:
                    tags = leg_tags
                    prov_tag = "legacy_fallback"
                    conf_tag = 0.5

        merged[cid] = {
            "metrics": m1,
            "categories": cats,
            "subStyle": sub_style,
            "arabicStyles": ar_styles,
            "tags": tags,
            "provenance": {
                "geometry": prov_geo,
                "categories": prov_cat,
                "arabicStyles": prov_ar,
                "tags": prov_tag,
            },
            "confidence": {
                "categories": conf_cat,
                "arabicStyles": conf_ar,
                "tags": conf_tag,
            },
        }

    # 7. Atomic writes for font_metadata_v2.json, m3_eval_metrics.json, and review_m3_coverage.html
    os.makedirs(os.path.dirname(os.path.abspath(args.out_metadata)), exist_ok=True)
    tmp_meta = args.out_metadata + ".tmp"
    with open(tmp_meta, "w", encoding="utf-8") as fp:
        json.dump(merged, fp, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_meta, args.out_metadata)
    meta_mb = os.path.getsize(args.out_metadata) / (1024 * 1024)
    print(f"[m3] Wrote {args.out_metadata} ({len(merged):,} fonts, {meta_mb:.2f} MiB)")

    # Compute final coverage stats to embed in m3_eval_metrics.json
    prov_summary = {
        k: dict(Counter(r["provenance"][k] for r in merged.values()))
        for k in ("geometry", "categories", "arabicStyles", "tags")
    }
    eval_summary["coverage"] = {
        "totalFonts": len(merged),
        "omittedVlmConfidenceImputed": omitted_vlm_conf_count,
        "categoriesNonEmpty": sum(1 for r in merged.values() if r["categories"]),
        "subStyleNonEmpty": sum(1 for r in merged.values() if r.get("subStyle")),
        "tagsNonEmpty": sum(1 for r in merged.values() if r["tags"]),
        "arabicStylesNonEmpty": sum(1 for r in merged.values() if r["arabicStyles"]),
        "provenance": prov_summary,
        "categoryDistribution": dict(Counter(c for r in merged.values() for c in r["categories"])),
        "arabicStyleDistribution": dict(Counter(a for r in merged.values() for a in r["arabicStyles"])),
        "tagDistribution": dict(Counter(t for r in merged.values() for t in r["tags"])),
    }

    os.makedirs(os.path.dirname(os.path.abspath(args.out_eval)), exist_ok=True)
    tmp_eval = args.out_eval + ".tmp"
    with open(tmp_eval, "w", encoding="utf-8") as fp:
        json.dump(eval_summary, fp, ensure_ascii=False, indent=2)
    os.replace(tmp_eval, args.out_eval)

    print(f"[m3] Generating {args.out_html}...")
    generate_review_html(
        args.out_html, merged, cat_map, args.specimens_dir, eval_summary, val_spot_records, seed=42
    )
    html_kb = os.path.getsize(args.out_html) / 1024.0
    print(f"[m3] Wrote {args.out_html} ({html_kb:.1f} KiB) in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
