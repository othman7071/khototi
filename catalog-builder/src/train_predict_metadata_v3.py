#!/usr/bin/env python3
"""
Phase U4 — Pure-PyTorch CUDA Vision Probe Training, 70k Inference, Hybrid 24-Tag
Ensemble, and Accuracy Audit for Option 3 Metadata Upgrade (v3).

Inputs (all read-only):
  - E:\\Othman\\khototi_v3_cache\\vision_embeddings_v3.bin (60,014 x 1,920 FP16)
  - E:\\Othman\\khototi_v3_cache\\vision_embeddings_v3_ids.json
  - vault_snapshots/siglip2_scores_v3.json (60,014 x (24 tags + 9 categories))
  - vault_snapshots/font_metrics_v2.json (Layer 1 geometry & OpenType flags)
  - vault_snapshots/font_metrics_v3_patch.json (deterministic isMonospace/isSymbolOrIcon)
  - vault_snapshots/vlm_labels_v3.jsonl (5,941 qwen2.5vl:7b labels)
  - vault_snapshots/arabic_anchors_v3.json (97 verified Arabic anchors, 10 styles)
  - vault_snapshots/catalog_master.json.gz (70,023 total fonts)
  - catalog-builder/cache/m3_eval_metrics.json (optional v2 baseline comparison)

Outputs:
  - vault_snapshots/font_metadata_v2.json (70,023 fonts, Section 6.3 + snapshotWriter.js compatible)
  - catalog-builder/cache/v3_eval_metrics.json (CV + untouched 15% test metrics, distributions, audits)
  - catalog-builder/cache/metadata_probes_v3.pt (trained PyTorch ensemble weights)
  - docs/metadata/review_u4_accuracy.html (v2 vs v3 side-by-side + 20 random PNG cards/group)

Pure PyTorch CUDA + NumPy only (no sklearn, scipy, or lightgbm).
Never mutates catalog_master.json.gz, E:\\Othman\\khototi_archives, or specimen PNGs.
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
# Section 5 Canonical Taxonomy (docs/metadata/README.md)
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

OT_FEATURES = ["kern", "liga", "ss", "frac", "dlig", "calt", "onum", "lnum", "swsh", "smcp"]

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

FLAGSHIP_ARABIC_EXPECTATIONS = [
    ("cairo", "modern-sans"),
    ("alexandria", "modern-sans"),
    ("tajawal", "modern-sans"),
    ("almarai", "modern-sans"),
    ("amiri", "naskh"),
    ("noto-naskh-arabic", "naskh"),
    ("scheherazade-new", "naskh"),
    ("noto-kufi-arabic", "kufi"),
    ("reem-kufi", "kufi"),
    ("kufam", "kufi"),
    ("aref-ruqaa", "ruqah"),
    ("noto-nastaliq-urdu", "nastaliq"),
    ("gulzar", "nastaliq"),
    ("marhey", "freehand"),
    ("lemonada", "freehand"),
    ("lalezar", "display-arabic"),
    ("jomhuria", "display-arabic"),
    ("blaka", "display-arabic"),
]

ARABIC_NAME_HINTS = [
    (re.compile(r"(kufi|kufic|كوفي)", re.I), "kufi"),
    (re.compile(r"(nastaliq|nasta'liq|urdu|نستعليق)", re.I), "nastaliq"),
    (re.compile(r"(ruqaa|ruqah|riqaa|رقعة|رقعه)", re.I), "ruqah"),
    (re.compile(r"(thuluth|sulus|ثلث)", re.I), "thuluth"),
    (re.compile(r"(diwani|divani|ديواني)", re.I), "diwani"),
    (re.compile(r"(maghrib|andalus|مغربي|أندلس)", re.I), "maghribi"),
    (re.compile(r"(naskh|نسخ|quran|mushaf|hadith|amiri)", re.I), "naskh"),
    (re.compile(r"(freehand|brush|hand|خط\s*حر)", re.I), "freehand"),
    (re.compile(r"(display|poster|blaka|lalezar|jomhuria|عناوين|زخرف)", re.I), "display-arabic"),
]

PATCH_KEYS = ("isMonospace", "isSymbolOrIcon", "advWidthCv", "symbolPuaRatio", "usableLetterCount")

CAT2I = {c: i for i, c in enumerate(ALLOWED_CATEGORIES)}
SUB2I = {s: i for i, s in enumerate(ALLOWED_SUB_STYLES)}
AR2I = {a: i for i, a in enumerate(ALLOWED_ARABIC_STYLES)}
TAG2I = {t: i for i, t in enumerate(ALLOWED_TAGS)}


# =============================================================================
# Normalizers & Data Loaders
# =============================================================================

def normalize_legacy_categories(raw_list):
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
    if len(out) > 1 and "Sans Serif" in out and (("Serif" in out) or ("Slab Serif" in out)):
        out = [c for c in out if c != "Sans Serif"]
    if len(out) > 2:
        non_sans = [c for c in out if c != "Sans Serif"]
        out = non_sans[:2] if len(non_sans) >= 2 else out[:2]
    return out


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
    return out[:2]


def normalize_v3_tags(raw_list):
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


def arabic_name_fallback(family, cid, legacy_cats=None):
    text = f"{family or ''} {(cid or '').replace('-', ' ')}"
    for rx, slug in ARABIC_NAME_HINTS:
        if rx.search(text):
            return slug
    if legacy_cats:
        if "Display" in legacy_cats:
            return "display-arabic"
        if "Handwritten" in legacy_cats or "Script" in legacy_cats:
            return "freehand"
        if "Serif" in legacy_cats:
            return "naskh"
    return "modern-sans"


def load_vlm_jsonl(path):
    records = {}
    lines_cnt = 0
    with open(path, "r", encoding="utf-8") as fp:
        for line in fp:
            line = line.strip()
            if not line:
                continue
            lines_cnt += 1
            rec = json.loads(line)
            cid = rec.get("canonicalId")
            if cid:
                records[cid] = rec
    return records, lines_cnt


def load_vision_embeddings(bin_path, ids_path):
    with open(ids_path, "r", encoding="utf-8") as fp:
        meta = json.load(fp)
    ids = meta["ids"]
    count = int(meta["count"])
    dim = int(meta["dim"])
    assert len(ids) == count, f"ids length mismatch: {len(ids)} vs {count}"
    raw = np.fromfile(bin_path, dtype=np.float16)
    expected = count * dim
    if raw.size != expected:
        raise ValueError(f"vision_embeddings_v3.bin mismatch: got {raw.size}, expected {expected}")
    mat = raw.reshape(count, dim)
    if not np.isfinite(mat).all():
        raise ValueError("vision_embeddings_v3.bin contains NaN or Inf!")
    id_to_row = {cid: i for i, cid in enumerate(ids)}
    return mat, id_to_row, ids, dim, meta


def load_siglip2_scores(path):
    with open(path, "r", encoding="utf-8") as fp:
        data = json.load(fp)
    tags = data["tags"]
    cats = data["categories"]
    if tags != ALLOWED_TAGS:
        raise ValueError(f"SigLIP2 tag order mismatch: {tags}")
    if cats != ALLOWED_CATEGORIES:
        raise ValueError(f"SigLIP2 category order mismatch: {cats}")
    return data["scores"], data.get("meta", {})


# =============================================================================
# Feature Extraction & Fold-Safe Scaling (Zero Leakage)
# =============================================================================

CONT_FEATURE_COUNT = 16
BIN_FEATURE_COUNT = 12 + len(OT_FEATURES)
SIG_FEATURE_COUNT = 24 + 9


def extract_geo_raw(m, p):
    mo = bool(m and m.get("ok"))
    po = bool(p and p.get("ok"))

    def mv(k):
        if not mo:
            return np.nan
        v = m.get(k)
        return float(v) if v is not None else np.nan

    def pv(k):
        if not po:
            return np.nan
        v = p.get(k)
        return float(v) if v is not None else np.nan

    c_ratio = m.get("contrastRatio") if mo else None
    sc_val = mv("stylesCount")
    adv = pv("advWidthCv")
    ulc = pv("usableLetterCount")

    cont = [
        mv("weightMin"),
        mv("weightMax"),
        mv("visualWeight"),
        mv("inkDensity"),
        mv("xHeightRatio"),
        math.log1p(max(0.0, float(c_ratio))) if c_ratio is not None else np.nan,
        mv("widthRatio"),
        mv("widthRatioMin"),
        mv("widthRatioMax"),
        math.log1p(max(0.0, float(sc_val))) if not np.isnan(sc_val) else np.nan,
        math.log1p(max(0.0, float(adv))) if not np.isnan(adv) else np.nan,
        pv("symbolPuaRatio"),
        math.log1p(max(0.0, float(ulc))) if not np.isnan(ulc) else np.nan,
        mv("xHeight"),
        mv("contrast"),
        mv("widthMin"),
    ]
    bins = [
        float(bool(m.get("isVariable"))) if mo else 0.0,
        float(bool(m.get("hasItalic"))) if mo else 0.0,
        float(bool(m.get("isColor"))) if mo else 0.0,
        float(bool(m.get("capsOnly"))) if mo else 0.0,
        float(bool(m.get("supportsArabic"))) if mo else 0.0,
        float(bool(m.get("hasWorkingTashkeel"))) if mo else 0.0,
        float(bool(m.get("hasKashida"))) if mo else 0.0,
        float(bool(p.get("isMonospace"))) if po else 0.0,
        float(bool(p.get("isSymbolOrIcon"))) if po else 0.0,
        float(bool(p.get("isFixedPitch"))) if po else 0.0,
        float(bool(p.get("panoseMono"))) if po else 0.0,
        float(m.get("xHeightBasis") == "arabic") if mo else 0.0,
    ]
    fset = set(m.get("features") or []) if mo else set()
    ots = [1.0 if ft in fset else 0.0 for ft in OT_FEATURES]
    return np.array(cont, dtype=np.float32), np.array(bins + ots, dtype=np.float32)


def build_raw_matrices(cids, emb_mat, emb_idx, sig_scores, m2_map, patch_map):
    n = len(cids)
    dim = emb_mat.shape[1]
    X_emb = np.zeros((n, dim), dtype=np.float32)
    X_cont = np.full((n, CONT_FEATURE_COUNT), np.nan, dtype=np.float32)
    X_bin = np.zeros((n, BIN_FEATURE_COUNT), dtype=np.float32)
    X_sig = np.zeros((n, SIG_FEATURE_COUNT), dtype=np.float32)
    for i, cid in enumerate(cids):
        er = emb_idx.get(cid)
        if er is not None:
            X_emb[i] = emb_mat[er].astype(np.float32)
        X_cont[i], X_bin[i] = extract_geo_raw(m2_map.get(cid), patch_map.get(cid))
        sc = sig_scores.get(cid)
        if sc is not None:
            X_sig[i, :24] = sc["t"]
            X_sig[i, 24:] = sc["c"]
    return X_emb, X_cont, X_bin, X_sig


def fit_scaler(X_cont_tr, X_sig_tr):
    cm = np.nanmean(X_cont_tr, axis=0)
    cs = np.nanstd(X_cont_tr, axis=0)
    cs = np.where((cs < 1e-6) | np.isnan(cs), 1.0, cs)
    cm = np.where(np.isnan(cm), 0.0, cm)

    sm = X_sig_tr.mean(axis=0)
    ss = X_sig_tr.std(axis=0)
    ss = np.where(ss < 1e-6, 1.0, ss)
    return {
        "cm": cm.astype(np.float32),
        "cs": cs.astype(np.float32),
        "sm": sm.astype(np.float32),
        "ss": ss.astype(np.float32),
    }


def apply_scaler(X_cont, X_bin, X_sig, scaler):
    mask = (~np.isnan(X_cont)).astype(np.float32)
    zc = np.where(
        np.isnan(X_cont), 0.0, np.clip((X_cont - scaler["cm"]) / scaler["cs"], -5.0, 5.0)
    ).astype(np.float32)
    geo = np.concatenate([zc, mask, X_bin], axis=1).astype(np.float32)
    sig_z = np.clip((X_sig - scaler["sm"]) / scaler["ss"], -5.0, 5.0).astype(np.float32)
    return geo, sig_z


# =============================================================================
# Pure-NumPy Stratified Splits & Metrics
# =============================================================================

def stratified_split(keys, val_frac=0.15, seed=42):
    rng = np.random.default_rng(seed)
    strata = {}
    for i, k in enumerate(keys):
        strata.setdefault(k, []).append(i)
    tr, va = [], []
    for k in sorted(strata.keys()):
        idxs = list(strata[k])
        rng.shuffle(idxs)
        if len(idxs) >= 2:
            nv = max(1, min(len(idxs) - 1, int(round(val_frac * len(idxs)))))
            va.extend(idxs[:nv])
            tr.extend(idxs[nv:])
        else:
            tr.extend(idxs)
    return np.array(sorted(tr), dtype=np.int64), np.array(sorted(va), dtype=np.int64)


def stratified_kfolds(keys, k=5, seed=42):
    rng = np.random.default_rng(seed)
    strata = {}
    for i, k_val in enumerate(keys):
        strata.setdefault(k_val, []).append(i)
    buckets = [[] for _ in range(k)]
    for k_val in sorted(strata.keys()):
        idxs = list(strata[k_val])
        rng.shuffle(idxs)
        for j, idx in enumerate(idxs):
            buckets[j % k].append(idx)
    n = len(keys)
    all_idx = np.arange(n, dtype=np.int64)
    folds = []
    for f in range(k):
        va = np.array(sorted(buckets[f]), dtype=np.int64)
        mask = np.ones(n, dtype=bool)
        mask[va] = False
        folds.append((all_idx[mask], va))
    return folds


def eval_multiclass(yt, yp, labels, mask=None):
    if mask is not None:
        yt = yt[mask]
        yp = yp[mask]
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


def compute_confusion_matrix(yt, yp, n_classes):
    cm = np.zeros((n_classes, n_classes), dtype=np.int64)
    for t, p in zip(yt, yp):
        cm[int(t), int(p)] += 1
    return cm.tolist()


def compute_class_weights(y, num_classes, alpha=0.0, max_w=6.0, device="cuda"):
    counts = np.bincount(y, minlength=num_classes).astype(np.float64)
    w = np.ones(num_classes, dtype=np.float32)
    nz = counts > 0
    if alpha > 0 and nz.any():
        w[nz] = np.power(counts.sum() / (nz.sum() * counts[nz]), alpha)
        w = np.clip(w, 0.4, max_w)
    w[~nz] = 0.0
    return torch.tensor(w, dtype=torch.float32, device=device)


def make_wd_groups(model, wd):
    decay, nodecay = [], []
    for nm, p in model.named_parameters():
        if p.ndim >= 2 and "ln" not in nm.lower() and "norm" not in nm.lower():
            decay.append(p)
        else:
            nodecay.append(p)
    return [{"params": decay, "weight_decay": wd}, {"params": nodecay, "weight_decay": 0.0}]


# =============================================================================
# Pure-PyTorch Vision Probe Architectures
# =============================================================================

class LinearProbe(nn.Module):
    def __init__(self, in_dim, out_dim, drop=0.15):
        super().__init__()
        self.drop = nn.Dropout(drop)
        self.fc = nn.Linear(in_dim, out_dim)

    def forward(self, x):
        return self.fc(self.drop(x))


class MLPProbe(nn.Module):
    def __init__(self, in_dim, out_dim, hidden=256, drop=0.35):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, hidden),
            nn.LayerNorm(hidden),
            nn.GELU(),
            nn.Dropout(drop),
            nn.Linear(hidden, out_dim),
        )

    def forward(self, x):
        return self.net(x)


class ResBlock(nn.Module):
    def __init__(self, dim, drop=0.35):
        super().__init__()
        self.net = nn.Sequential(
            nn.LayerNorm(dim),
            nn.GELU(),
            nn.Dropout(drop),
            nn.Linear(dim, dim),
            nn.LayerNorm(dim),
            nn.GELU(),
            nn.Dropout(drop),
            nn.Linear(dim, dim),
        )

    def forward(self, x):
        return x + self.net(x)


class RichMultiTaskNet(nn.Module):
    """Dual-branch LayerNorm fusion (DINOv2 768 + SigLIP2 1152 + L1 geo + SigLIP2 z-scores) -> (category, subStyle)."""
    def __init__(self, geo_dim, sig_dim, n_cat=9, n_sub=10, hidden=512, drop=0.38):
        super().__init__()
        self.dino_ln = nn.LayerNorm(768)
        self.sig_ln = nn.LayerNorm(1152)
        self.dino_proj = nn.Sequential(nn.Linear(768, 256), nn.LayerNorm(256), nn.GELU(), nn.Dropout(drop))
        self.sig_proj = nn.Sequential(nn.Linear(1152, 256), nn.LayerNorm(256), nn.GELU(), nn.Dropout(drop))
        self.aux_proj = nn.Sequential(nn.Linear(geo_dim + sig_dim, 96), nn.LayerNorm(96), nn.GELU(), nn.Dropout(drop * 0.6))
        self.in_proj = nn.Linear(256 + 256 + 96, hidden)
        self.blk = ResBlock(hidden, drop=drop)
        self.out_ln = nn.LayerNorm(hidden)
        self.cat_head = nn.Linear(hidden, n_cat)
        self.sub_head = nn.Linear(hidden, n_sub)

    def forward(self, emb, aux):
        d = self.dino_proj(self.dino_ln(emb[:, :768]))
        s = self.sig_proj(self.sig_ln(emb[:, 768:1920]))
        a = self.aux_proj(aux)
        h = self.in_proj(torch.cat([d, s, a], dim=1))
        h = self.out_ln(self.blk(h))
        return self.cat_head(h), self.sub_head(h)


class SwiGLUMLP(nn.Module):
    def __init__(self, in_dim, out_dim, hidden=512, drop=0.38):
        super().__init__()
        self.in_drop = nn.Dropout(0.15)
        self.proj = nn.Linear(in_dim, hidden * 2)
        self.ln = nn.LayerNorm(hidden)
        self.drop = nn.Dropout(drop)
        self.fc2 = nn.Linear(hidden, out_dim)

    def forward(self, x):
        a, b = self.proj(self.in_drop(x)).chunk(2, dim=-1)
        h = self.ln(F.silu(a) * b)
        return self.fc2(self.drop(h))


class FlatMLP2L(nn.Module):
    def __init__(self, in_dim, out_dim, hidden=512, drop=0.38):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, hidden),
            nn.LayerNorm(hidden),
            nn.GELU(),
            nn.Dropout(drop),
            nn.Linear(hidden, hidden // 2),
            nn.LayerNorm(hidden // 2),
            nn.GELU(),
            nn.Dropout(drop * 0.7),
            nn.Linear(hidden // 2, out_dim),
        )

    def forward(self, x):
        return self.net(x)


# =============================================================================
# Training Routines (Strict 5-Fold CV inside 85% Train; 15% Outer Test Untouched)
# =============================================================================

def train_and_eval_category_models(
    X_emb, X_cont, X_bin, X_sig, y_cat, y_sub, strata_keys,
    tr_outer, va_outer, device, seed=42
):
    """Compares candidate model families on 5-fold stratified CV inside tr_outer,
    picks the best ensemble, and evaluates ONCE on untouched va_outer."""
    folds = stratified_kfolds([strata_keys[i] for i in tr_outer], k=5, seed=seed)
    n_tr = len(tr_outer)
    n_va = len(va_outer)

    Emb_tr, Cont_tr, Bin_tr, Sig_tr = X_emb[tr_outer], X_cont[tr_outer], X_bin[tr_outer], X_sig[tr_outer]
    ycat_tr, ysub_tr = y_cat[tr_outer], y_sub[tr_outer]

    Emb_va, Cont_va, Bin_va, Sig_va = X_emb[va_outer], X_cont[va_outer], X_bin[va_outer], X_sig[va_outer]
    ycat_va, ysub_va = y_cat[va_outer], y_sub[va_outer]

    # Candidate definitions (5-fold CV benchmarking)
    candidates = ["LinearProbe(1920+geo+sig)", "MLP-2L(512)", "SwiGLU(512)+Mixup", "RichMT(512)+Mixup"]
    oof_cat = {nm: np.zeros((n_tr, len(ALLOWED_CATEGORIES)), dtype=np.float64) for nm in candidates}
    val_cat = {nm: np.zeros((n_va, len(ALLOWED_CATEGORIES)), dtype=np.float64) for nm in candidates}
    oof_sub_mt = np.zeros((n_tr, len(ALLOWED_SUB_STYLES)), dtype=np.float64)
    val_sub_mt = np.zeros((n_va, len(ALLOWED_SUB_STYLES)), dtype=np.float64)

    saved_folds = {nm: [] for nm in candidates}
    saved_scalers = []

    print(f"[u4][cat] Running 5-fold stratified CV across {len(candidates)} architectures (train={n_tr}, untouched_test={n_va})...")
    for f, (ti, vi) in enumerate(folds):
        scaler = fit_scaler(Cont_tr[ti], Sig_tr[ti])
        saved_scalers.append(scaler)
        g_tr, s_tr = apply_scaler(Cont_tr[ti], Bin_tr[ti], Sig_tr[ti], scaler)
        g_iva, s_iva = apply_scaler(Cont_tr[vi], Bin_tr[vi], Sig_tr[vi], scaler)
        g_ova, s_ova = apply_scaler(Cont_va, Bin_va, Sig_va, scaler)

        e_tr_t = torch.tensor(Emb_tr[ti], device=device)
        e_iva_t = torch.tensor(Emb_tr[vi], device=device)
        e_ova_t = torch.tensor(Emb_va, device=device)

        a_tr_t = torch.tensor(np.concatenate([g_tr, s_tr], axis=1), device=device)
        a_iva_t = torch.tensor(np.concatenate([g_iva, s_iva], axis=1), device=device)
        a_ova_t = torch.tensor(np.concatenate([g_ova, s_ova], axis=1), device=device)

        # Flat concatenated tensors (scaled aux so L2-normed embeddings dominate cleanly)
        flat_tr_t = torch.tensor(np.concatenate([Emb_tr[ti], g_tr * 0.35, s_tr * 0.22], axis=1), device=device)
        flat_iva_t = torch.tensor(np.concatenate([Emb_tr[vi], g_iva * 0.35, s_iva * 0.22], axis=1), device=device)
        flat_ova_t = torch.tensor(np.concatenate([Emb_va, g_ova * 0.35, s_ova * 0.22], axis=1), device=device)

        yc_tr_t = torch.tensor(ycat_tr[ti], device=device)
        ys_tr_t = torch.tensor(ysub_tr[ti], device=device)
        yc_iva_np = ycat_tr[vi]
        yc_iva_t = torch.tensor(yc_iva_np, device=device)
        w_cat_mild = compute_class_weights(ycat_tr[ti], len(ALLOWED_CATEGORIES), alpha=0.15, max_w=4.0, device=device)

        # 1) LinearProbe
        torch.manual_seed(seed + f * 101)
        m_lin = LinearProbe(flat_tr_t.shape[1], len(ALLOWED_CATEGORIES), drop=0.15).to(device)
        opt = torch.optim.AdamW(m_lin.parameters(), lr=3e-3, weight_decay=1e-2)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=60)
        best_sc, best_st = -1.0, None
        for ep in range(60):
            m_lin.train()
            perm = torch.randperm(len(ti), device=device)
            for b0 in range(0, len(ti), 256):
                idx = perm[b0:b0 + 256]
                loss = F.cross_entropy(m_lin(flat_tr_t[idx]), yc_tr_t[idx], label_smoothing=0.02)
                opt.zero_grad(); loss.backward(); opt.step()
            sched.step()
            if (ep + 1) >= 20 and ((ep + 1) % 4 == 0 or ep == 59):
                m_lin.eval()
                with torch.no_grad():
                    lv = m_lin(flat_iva_t)
                    pv = F.softmax(lv, dim=1).cpu().numpy()
                    ev = eval_multiclass(yc_iva_np, pv.argmax(1), ALLOWED_CATEGORIES)
                    sc = ev["accuracy"] + 0.3 * ev["weightedF1"]
                    if sc > best_sc:
                        best_sc = sc
                        best_st = {k: v.detach().cpu().clone() for k, v in m_lin.state_dict().items()}
        m_lin.load_state_dict(best_st); m_lin.eval()
        with torch.no_grad():
            oof_cat["LinearProbe(1920+geo+sig)"][vi] = F.softmax(m_lin(flat_iva_t), dim=1).cpu().numpy()
            val_cat["LinearProbe(1920+geo+sig)"] += F.softmax(m_lin(flat_ova_t), dim=1).cpu().numpy() / len(folds)
        saved_folds["LinearProbe(1920+geo+sig)"].append(best_st)

        # 2) Flat MLP-2L(512) with mild class weighting (alpha=0.15)
        torch.manual_seed(seed + 1000 + f * 101)
        m_mlp = FlatMLP2L(flat_tr_t.shape[1], len(ALLOWED_CATEGORIES), hidden=512, drop=0.38).to(device)
        opt = torch.optim.AdamW(make_wd_groups(m_mlp, 4e-2), lr=9e-4)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=60)
        best_sc, best_st = -1.0, None
        for ep in range(60):
            m_mlp.train()
            perm = torch.randperm(len(ti), device=device)
            for b0 in range(0, len(ti), 256):
                idx = perm[b0:b0 + 256]
                loss = F.cross_entropy(m_mlp(flat_tr_t[idx]), yc_tr_t[idx], weight=w_cat_mild, label_smoothing=0.04)
                opt.zero_grad(); loss.backward(); torch.nn.utils.clip_grad_norm_(m_mlp.parameters(), 2.0); opt.step()
            sched.step()
            if (ep + 1) >= 18 and ((ep + 1) % 3 == 0 or ep == 59):
                m_mlp.eval()
                with torch.no_grad():
                    lv = m_mlp(flat_iva_t)
                    ll = float(F.cross_entropy(lv, yc_iva_t).item())
                    pv = F.softmax(lv, dim=1).cpu().numpy()
                    ev = eval_multiclass(yc_iva_np, pv.argmax(1), ALLOWED_CATEGORIES)
                    sc = ev["accuracy"] + 0.3 * ev["weightedF1"] - 0.1 * ll
                    if sc > best_sc:
                        best_sc = sc
                        best_st = {k: v.detach().cpu().clone() for k, v in m_mlp.state_dict().items()}
        m_mlp.load_state_dict(best_st); m_mlp.eval()
        with torch.no_grad():
            oof_cat["MLP-2L(512)"][vi] = F.softmax(m_mlp(flat_iva_t), dim=1).cpu().numpy()
            val_cat["MLP-2L(512)"] += F.softmax(m_mlp(flat_ova_t), dim=1).cpu().numpy() / len(folds)
        saved_folds["MLP-2L(512)"].append(best_st)

        # 3) SwiGLU(512) + Mixup(0.2)
        torch.manual_seed(seed + 2000 + f * 101)
        np.random.seed(seed + 2000 + f * 101)
        m_sw = SwiGLUMLP(flat_tr_t.shape[1], len(ALLOWED_CATEGORIES), hidden=512, drop=0.38).to(device)
        opt = torch.optim.AdamW(make_wd_groups(m_sw, 4e-2), lr=9e-4)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=65)
        best_sc, best_st = -1.0, None
        for ep in range(65):
            m_sw.train()
            perm = torch.randperm(len(ti), device=device)
            for b0 in range(0, len(ti), 256):
                idx = perm[b0:b0 + 256]
                bx, by = flat_tr_t[idx], yc_tr_t[idx]
                if ep < 55:
                    lam = float(np.random.beta(0.2, 0.2))
                    p2 = torch.randperm(len(idx), device=device)
                    bx = lam * bx + (1.0 - lam) * bx[p2]
                    lv = m_sw(bx)
                    loss = lam * F.cross_entropy(lv, by, label_smoothing=0.03) + (1.0 - lam) * F.cross_entropy(lv, by[p2], label_smoothing=0.03)
                else:
                    loss = F.cross_entropy(m_sw(bx), by, label_smoothing=0.03)
                opt.zero_grad(); loss.backward(); torch.nn.utils.clip_grad_norm_(m_sw.parameters(), 2.0); opt.step()
            sched.step()
            if (ep + 1) >= 18 and ((ep + 1) % 3 == 0 or ep == 64):
                m_sw.eval()
                with torch.no_grad():
                    lv = m_sw(flat_iva_t)
                    ll = float(F.cross_entropy(lv, yc_iva_t).item())
                    pv = F.softmax(lv, dim=1).cpu().numpy()
                    ev = eval_multiclass(yc_iva_np, pv.argmax(1), ALLOWED_CATEGORIES)
                    sc = ev["accuracy"] + 0.3 * ev["weightedF1"] - 0.1 * ll
                    if sc > best_sc:
                        best_sc = sc
                        best_st = {k: v.detach().cpu().clone() for k, v in m_sw.state_dict().items()}
        m_sw.load_state_dict(best_st); m_sw.eval()
        with torch.no_grad():
            oof_cat["SwiGLU(512)+Mixup"][vi] = F.softmax(m_sw(flat_iva_t), dim=1).cpu().numpy()
            val_cat["SwiGLU(512)+Mixup"] += F.softmax(m_sw(flat_ova_t), dim=1).cpu().numpy() / len(folds)
        saved_folds["SwiGLU(512)+Mixup"].append(best_st)

        # 4) RichMultiTaskNet(512) + Mixup(0.2) (2 seeds per fold for extra stability)
        mt_states = []
        fold_oof_c = np.zeros((len(vi), len(ALLOWED_CATEGORIES)), dtype=np.float64)
        fold_oof_s = np.zeros((len(vi), len(ALLOWED_SUB_STYLES)), dtype=np.float64)
        fold_val_c = np.zeros((n_va, len(ALLOWED_CATEGORIES)), dtype=np.float64)
        fold_val_s = np.zeros((n_va, len(ALLOWED_SUB_STYLES)), dtype=np.float64)
        mt_seeds = (seed + 3000 + f * 101, seed + 4000 + f * 101)
        for ms in mt_seeds:
            torch.manual_seed(ms)
            np.random.seed(ms)
            m_mt = RichMultiTaskNet(g_tr.shape[1], s_tr.shape[1], n_cat=len(ALLOWED_CATEGORIES), n_sub=len(ALLOWED_SUB_STYLES), hidden=512, drop=0.38).to(device)
            opt = torch.optim.AdamW(make_wd_groups(m_mt, 4e-2), lr=7e-4)
            sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=65)
            best_sc, best_st = -1.0, None
            for ep in range(65):
                m_mt.train()
                perm = torch.randperm(len(ti), device=device)
                for b0 in range(0, len(ti), 256):
                    idx = perm[b0:b0 + 256]
                    be, ba, by, bs = e_tr_t[idx], a_tr_t[idx], yc_tr_t[idx], ys_tr_t[idx]
                    if ep < 55:
                        lam = float(np.random.beta(0.2, 0.2))
                        p2 = torch.randperm(len(idx), device=device)
                        be = lam * be + (1.0 - lam) * be[p2]
                        ba = lam * ba + (1.0 - lam) * ba[p2]
                        lc, lsub = m_mt(be, ba)
                        loss_c = lam * F.cross_entropy(lc, by, label_smoothing=0.03) + (1.0 - lam) * F.cross_entropy(lc, by[p2], label_smoothing=0.03)
                        loss_s = lam * F.cross_entropy(lsub, bs, label_smoothing=0.03) + (1.0 - lam) * F.cross_entropy(lsub, bs[p2], label_smoothing=0.03)
                    else:
                        lc, lsub = m_mt(be, ba)
                        loss_c = F.cross_entropy(lc, by, label_smoothing=0.03)
                        loss_s = F.cross_entropy(lsub, bs, label_smoothing=0.03)
                    loss = loss_c + 0.25 * loss_s
                    opt.zero_grad(); loss.backward(); torch.nn.utils.clip_grad_norm_(m_mt.parameters(), 2.0); opt.step()
                sched.step()
                if (ep + 1) >= 18 and ((ep + 1) % 3 == 0 or ep == 64):
                    m_mt.eval()
                    with torch.no_grad():
                        lv, _ = m_mt(e_iva_t, a_iva_t)
                        ll = float(F.cross_entropy(lv, yc_iva_t).item())
                        pv = F.softmax(lv, dim=1).cpu().numpy()
                        ev = eval_multiclass(yc_iva_np, pv.argmax(1), ALLOWED_CATEGORIES)
                        sc = ev["accuracy"] + 0.3 * ev["weightedF1"] - 0.1 * ll
                        if sc > best_sc:
                            best_sc = sc
                            best_st = {k: v.detach().cpu().clone() for k, v in m_mt.state_dict().items()}
            m_mt.load_state_dict(best_st); m_mt.eval()
            mt_states.append(best_st)
            with torch.no_grad():
                olc, ols = m_mt(e_iva_t, a_iva_t)
                fold_oof_c += F.softmax(olc, dim=1).cpu().numpy() / len(mt_seeds)
                fold_oof_s += F.softmax(ols, dim=1).cpu().numpy() / len(mt_seeds)
                vlc, vls = m_mt(e_ova_t, a_ova_t)
                fold_val_c += F.softmax(vlc, dim=1).cpu().numpy() / len(mt_seeds)
                fold_val_s += F.softmax(vls, dim=1).cpu().numpy() / len(mt_seeds)
        oof_cat["RichMT(512)+Mixup"][vi] = fold_oof_c
        oof_sub_mt[vi] = fold_oof_s
        val_cat["RichMT(512)+Mixup"] += fold_val_c / len(folds)
        val_sub_mt += fold_val_s / len(folds)
        saved_folds["RichMT(512)+Mixup"].append(mt_states)

        print(f"  [cat] fold {f+1}/5 done")

    cv_results = {}
    for nm in candidates:
        ev = eval_multiclass(ycat_tr, oof_cat[nm].argmax(1), ALLOWED_CATEGORIES)
        serif_f1 = next(r["f1"] for r in ev["perClass"] if r["label"] == "Serif")
        cv_results[nm] = ev
        print(f"  [cat][CV] {nm:26s} | acc={ev['accuracy']:.4f} wF1={ev['weightedF1']:.4f} mF1={ev['macroF1']:.4f} Serif={serif_f1:.4f}")

    # Evaluate ensemble combination strictly on OOF CV (never touching va_outer!)
    ens_options = {
        "Ensemble(RichMT+SwiGLU+MLP2L)": {"RichMT(512)+Mixup": 0.40, "SwiGLU(512)+Mixup": 0.25, "MLP-2L(512)": 0.35},
        "Ensemble(RichMT+SwiGLU+MLP2L+Lin)": {"RichMT(512)+Mixup": 0.38, "SwiGLU(512)+Mixup": 0.24, "MLP-2L(512)": 0.28, "LinearProbe(1920+geo+sig)": 0.10},
        "Ensemble(RichMT+SwiGLU)": {"RichMT(512)+Mixup": 0.60, "SwiGLU(512)+Mixup": 0.40},
        "MLP-2L(512)": {"MLP-2L(512)": 1.0},
        "RichMT(512)+Mixup": {"RichMT(512)+Mixup": 1.0},
    }
    best_name, best_weights, best_cv_sc = None, None, -1.0
    for enam, ews in ens_options.items():
        po = sum(w * oof_cat[m] for m, w in ews.items())
        ev = eval_multiclass(ycat_tr, po.argmax(1), ALLOWED_CATEGORIES)
        cv_results[enam] = ev
        serif_f1 = next(r["f1"] for r in ev["perClass"] if r["label"] == "Serif")
        sc = ev["accuracy"] + 0.35 * ev["weightedF1"] + 0.15 * serif_f1
        print(f"  [cat][CV] {enam:34s} | acc={ev['accuracy']:.4f} wF1={ev['weightedF1']:.4f} mF1={ev['macroF1']:.4f} Serif={serif_f1:.4f}")
        if sc > best_cv_sc:
            best_cv_sc, best_name, best_weights = sc, enam, ews

    print(f"[u4][cat] Selected on 5-fold CV: {best_name} weights={best_weights}")
    val_probs = sum(w * val_cat[m] for m, w in best_weights.items())
    oof_sub_ev = eval_multiclass(ysub_tr, oof_sub_mt.argmax(1), ALLOWED_SUB_STYLES)
    val_sub_ev = eval_multiclass(ysub_va, val_sub_mt.argmax(1), ALLOWED_SUB_STYLES)

    return {
        "bestName": best_name,
        "bestWeights": best_weights,
        "cvResults": cv_results,
        "valProbs": val_probs,
        "valSubProbs": val_sub_mt,
        "oofSubEval": oof_sub_ev,
        "valSubEval": val_sub_ev,
        "savedFolds": saved_folds,
        "savedScalers": saved_scalers,
        "geoDim": g_tr.shape[1],
        "sigDim": s_tr.shape[1],
        "flatDim": flat_tr_t.shape[1],
    }


def train_and_eval_arabic_probe(
    X_emb, X_cont, X_bin, X_sig, ar_all_idx, ar_y_all, ar_is_anc_all,
    tr_pos_in_ar, va_pos_in_ar, device, seed=42
):
    """Dedicated 10-style Arabic probe: 4x sample weight on arabic_anchors_v3.json + 1x on VLM7b."""
    n_tr = len(tr_pos_in_ar)
    n_va = len(va_pos_in_ar)
    gi_tr = ar_all_idx[tr_pos_in_ar]
    gi_va = ar_all_idx[va_pos_in_ar]
    y_tr = ar_y_all[tr_pos_in_ar]
    y_va = ar_y_all[va_pos_in_ar]
    anc_tr = ar_is_anc_all[tr_pos_in_ar]
    anc_va = ar_is_anc_all[va_pos_in_ar]
    sw_tr = np.where(anc_tr, 4.0, 1.0).astype(np.float32)

    folds = stratified_kfolds([ALLOWED_ARABIC_STYLES[yy] for yy in y_tr], k=5, seed=seed)
    oof_probs = np.zeros((n_tr, len(ALLOWED_ARABIC_STYLES)), dtype=np.float64)
    val_probs = np.zeros((n_va, len(ALLOWED_ARABIC_STYLES)), dtype=np.float64)
    saved_models = []
    saved_scalers = []

    print(f"[u4][ar] Training 5-fold x 3-seed Arabic 10-style probe (train={n_tr}, anchors_tr={anc_tr.sum()}, untouched_test={n_va}, anchors_test={anc_va.sum()})...")
    for f, (ti, vi) in enumerate(folds):
        scaler = fit_scaler(X_cont[gi_tr[ti]], X_sig[gi_tr[ti]])
        saved_scalers.append(scaler)
        g_tr, _ = apply_scaler(X_cont[gi_tr[ti]], X_bin[gi_tr[ti]], X_sig[gi_tr[ti]], scaler)
        g_iva, _ = apply_scaler(X_cont[gi_tr[vi]], X_bin[gi_tr[vi]], X_sig[gi_tr[vi]], scaler)
        g_ova, _ = apply_scaler(X_cont[gi_va], X_bin[gi_va], X_sig[gi_va], scaler)

        Xtr_t = torch.tensor(np.concatenate([X_emb[gi_tr[ti]], g_tr * 0.20], axis=1), device=device)
        Xiva_t = torch.tensor(np.concatenate([X_emb[gi_tr[vi]], g_iva * 0.20], axis=1), device=device)
        Xova_t = torch.tensor(np.concatenate([X_emb[gi_va], g_ova * 0.20], axis=1), device=device)

        yt_t = torch.tensor(y_tr[ti], device=device)
        sw_t = torch.tensor(sw_tr[ti], device=device)
        wc_ar = compute_class_weights(y_tr[ti], len(ALLOWED_ARABIC_STYLES), alpha=0.45, max_w=4.5, device=device)
        yiva_np = y_tr[vi]

        fold_seeds = (seed + 5000 + f * 73, seed + 6000 + f * 73, seed + 7000 + f * 73)
        fold_oof = np.zeros((len(vi), len(ALLOWED_ARABIC_STYLES)), dtype=np.float64)
        fold_val = np.zeros((n_va, len(ALLOWED_ARABIC_STYLES)), dtype=np.float64)
        fold_states = []

        for sd in fold_seeds:
            torch.manual_seed(sd)
            model = MLPProbe(Xtr_t.shape[1], len(ALLOWED_ARABIC_STYLES), hidden=256, drop=0.35).to(device)
            opt = torch.optim.AdamW(make_wd_groups(model, 3e-2), lr=1.5e-3)
            sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=80)
            best_sc, best_st = -1.0, None
            for ep in range(80):
                model.train()
                perm = torch.randperm(len(ti), device=device)
                for b0 in range(0, len(ti), 128):
                    idx = perm[b0:b0 + 128]
                    loss = (F.cross_entropy(model(Xtr_t[idx]), yt_t[idx], weight=wc_ar, label_smoothing=0.02, reduction="none") * sw_t[idx]).mean()
                    opt.zero_grad(); loss.backward(); opt.step()
                sched.step()
                if (ep + 1) >= 25 and ((ep + 1) % 5 == 0 or ep == 79):
                    model.eval()
                    with torch.no_grad():
                        pv = F.softmax(model(Xiva_t), dim=1).cpu().numpy()
                        ev = eval_multiclass(yiva_np, pv.argmax(1), ALLOWED_ARABIC_STYLES)
                        sc = 0.40 * ev["accuracy"] + 0.40 * ev["weightedF1"] + 0.20 * ev["macroF1"]
                        if sc > best_sc:
                            best_sc = sc
                            best_st = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            model.load_state_dict(best_st); model.eval()
            fold_states.append(best_st)
            with torch.no_grad():
                fold_oof += F.softmax(model(Xiva_t), dim=1).cpu().numpy() / len(fold_seeds)
                fold_val += F.softmax(model(Xova_t), dim=1).cpu().numpy() / len(fold_seeds)

        oof_probs[vi] = fold_oof
        val_probs += fold_val / len(folds)
        saved_models.append(fold_states)

    cv_ev = eval_multiclass(y_tr, oof_probs.argmax(1), ALLOWED_ARABIC_STYLES)
    anc_cv_ev = eval_multiclass(y_tr[anc_tr], oof_probs[anc_tr].argmax(1), ALLOWED_ARABIC_STYLES)
    val_ev = eval_multiclass(y_va, val_probs.argmax(1), ALLOWED_ARABIC_STYLES)
    anc_val_ev = eval_multiclass(y_va[anc_va], val_probs[anc_va].argmax(1), ALLOWED_ARABIC_STYLES) if anc_va.any() else None
    print(f"  [ar][CV] ALL acc={cv_ev['accuracy']:.4f} wF1={cv_ev['weightedF1']:.4f} mF1={cv_ev['macroF1']:.4f} | Anchors CV({anc_tr.sum()}) acc={anc_cv_ev['accuracy']:.4f} mF1={anc_cv_ev['macroF1']:.4f}")
    print(f"  [ar][TEST] ALL acc={val_ev['accuracy']:.4f} wF1={val_ev['weightedF1']:.4f} mF1={val_ev['macroF1']:.4f}" + (f" | Anchors TEST({anc_va.sum()}) acc={anc_val_ev['accuracy']:.4f}" if anc_val_ev else ""))

    return {
        "cvEval": cv_ev,
        "ancCvEval": anc_cv_ev,
        "valEval": val_ev,
        "ancValEval": anc_val_ev,
        "valProbs": val_probs,
        "savedModels": saved_models,
        "savedScalers": saved_scalers,
        "inDim": Xtr_t.shape[1],
    }


@torch.no_grad()
def predict_all_embedded(cat_pack, ar_pack, X_emb_all, X_cont_all, X_bin_all, X_sig_all, is_ar_all, device, batch_size=2048):
    n = len(X_emb_all)
    p_cat = np.zeros((n, len(ALLOWED_CATEGORIES)), dtype=np.float32)
    p_sub = np.zeros((n, len(ALLOWED_SUB_STYLES)), dtype=np.float32)
    weights = cat_pack["bestWeights"]
    n_folds = len(cat_pack["savedScalers"])

    for f in range(n_folds):
        scaler = cat_pack["savedScalers"][f]
        g_all, s_all = apply_scaler(X_cont_all, X_bin_all, X_sig_all, scaler)
        aux_all = np.concatenate([g_all, s_all], axis=1)
        flat_all = np.concatenate([X_emb_all, g_all * 0.35, s_all * 0.22], axis=1)

        active_models = []
        for mname, mw in weights.items():
            if mname == "LinearProbe(1920+geo+sig)":
                m = LinearProbe(cat_pack["flatDim"], len(ALLOWED_CATEGORIES), drop=0.0).to(device)
                m.load_state_dict(cat_pack["savedFolds"][mname][f]); m.eval()
                active_models.append(("flat", mw, m))
            elif mname == "MLP-2L(512)":
                m = FlatMLP2L(cat_pack["flatDim"], len(ALLOWED_CATEGORIES), hidden=512, drop=0.0).to(device)
                m.load_state_dict(cat_pack["savedFolds"][mname][f]); m.eval()
                active_models.append(("flat", mw, m))
            elif mname == "SwiGLU(512)+Mixup":
                m = SwiGLUMLP(cat_pack["flatDim"], len(ALLOWED_CATEGORIES), hidden=512, drop=0.0).to(device)
                m.load_state_dict(cat_pack["savedFolds"][mname][f]); m.eval()
                active_models.append(("flat", mw, m))
            elif mname == "RichMT(512)+Mixup":
                mts = []
                for st in cat_pack["savedFolds"][mname][f]:
                    m = RichMultiTaskNet(cat_pack["geoDim"], cat_pack["sigDim"], len(ALLOWED_CATEGORIES), len(ALLOWED_SUB_STYLES), hidden=512, drop=0.0).to(device)
                    m.load_state_dict(st); m.eval()
                    mts.append(m)
                active_models.append(("mt", mw, mts))

        inv_f = 1.0 / n_folds
        for b0 in range(0, n, batch_size):
            b1 = min(n, b0 + batch_size)
            be = torch.tensor(X_emb_all[b0:b1], device=device)
            ba = torch.tensor(aux_all[b0:b1], device=device)
            bf = torch.tensor(flat_all[b0:b1], device=device)
            pc_acc = torch.zeros((b1 - b0, len(ALLOWED_CATEGORIES)), device=device)
            ps_acc = torch.zeros((b1 - b0, len(ALLOWED_SUB_STYLES)), device=device)
            for kind, mw, obj in active_models:
                if kind == "flat":
                    pc_acc += mw * F.softmax(obj(bf), dim=1)
                else:
                    inv_s = 1.0 / len(obj)
                    for m in obj:
                        lc, ls = m(be, ba)
                        pc_acc += (mw * inv_s) * F.softmax(lc, dim=1)
                        ps_acc += inv_s * F.softmax(ls, dim=1)
            p_cat[b0:b1] += (pc_acc * inv_f).cpu().numpy()
            p_sub[b0:b1] += (ps_acc * inv_f).cpu().numpy()

    # Dedicated Arabic inference only on Arabic indices
    p_ar = np.zeros((n, len(ALLOWED_ARABIC_STYLES)), dtype=np.float32)
    ar_rows = np.where(is_ar_all)[0]
    if len(ar_rows) > 0:
        n_af = len(ar_pack["savedScalers"])
        inv_af = 1.0 / n_af
        ar_probs_sub = np.zeros((len(ar_rows), len(ALLOWED_ARABIC_STYLES)), dtype=np.float32)
        for f in range(n_af):
            g_ar, _ = apply_scaler(X_cont_all[ar_rows], X_bin_all[ar_rows], X_sig_all[ar_rows], ar_pack["savedScalers"][f])
            Xar = torch.tensor(np.concatenate([X_emb_all[ar_rows], g_ar * 0.20], axis=1), device=device)
            f_states = ar_pack["savedModels"][f]
            inv_s = 1.0 / len(f_states)
            pa_acc = torch.zeros((len(ar_rows), len(ALLOWED_ARABIC_STYLES)), device=device)
            for st in f_states:
                m = MLPProbe(ar_pack["inDim"], len(ALLOWED_ARABIC_STYLES), hidden=256, drop=0.0).to(device)
                m.load_state_dict(st); m.eval()
                pa_acc += inv_s * F.softmax(m(Xar), dim=1)
            ar_probs_sub += (pa_acc * inv_af).cpu().numpy()
        p_ar[ar_rows] = ar_probs_sub

    return p_cat, p_sub, p_ar


# =============================================================================
# Hybrid 24-Tag Ensemble (Separate Latin/Arabic Z-Score Calibration + Guards)
# =============================================================================

# Calibrated z-score thresholds (Latin baseline; Arabic uses stricter niche guards to avoid spam)
TAG_Z_THRESH_LATIN = {
    "Body & Editorial": 0.72,
    "Logo & Branding": 0.72,
    "Headline & Poster": 0.76,
    "UI & Minimal": 0.76,
    "Luxury & Elegant": 1.25,
    "Formal & Traditional": 1.20,
    "Playful & Kids": 1.32,
    "Rounded & Soft": 1.55,
    "Retro & Vintage": 1.28,
    "Tech & Futuristic": 1.45,
    "Handcrafted & Organic": 1.08,
    "Condensed & Compact": 0.50,    # paired with STRICT widthRatio <= 0.52 geometry guard
    "Art Deco": 1.85,
    "Brush & Marker": 1.50,
    "Signature & Wedding": 1.30,
    "Comic & Bubble": 1.70,
    "Graffiti & Street": 1.80,
    "Grunge & Distressed": 1.75,
    "Horror & Dark": 1.85,
    "Inline & Shaded": 1.85,
    "Sports & College": 1.75,
    "Western & Slab": 1.65,
    "Decorative & Fantasy": 1.55,
    "Typewriter & Code": 2.65,      # non-mono extreme only; Monospace ALWAYS gets it
}

BROAD_TAGS_FALLBACK = [
    "Logo & Branding", "Headline & Poster", "Body & Editorial",
    "UI & Minimal", "Handcrafted & Organic", "Formal & Traditional",
]


def compute_script_siglip_stats(emb_ids, sig_scores, m2_map, cat_map):
    t_lat, t_ar, c_all = [], [], []
    for cid in emb_ids:
        sc = sig_scores.get(cid)
        if sc is None:
            continue
        c_all.append(sc["c"])
        m = m2_map.get(cid)
        is_ar = bool(m.get("supportsArabic")) if (m and m.get("ok")) else any(
            "arab" in str(s).lower() for s in (cat_map.get(cid, {}).get("scripts") or [])
        )
        if is_ar:
            t_ar.append(sc["t"])
        else:
            t_lat.append(sc["t"])
    t_lat = np.array(t_lat, dtype=np.float32)
    t_ar = np.array(t_ar, dtype=np.float32)
    c_all = np.array(c_all, dtype=np.float32)
    return {
        "lat_mean": t_lat.mean(axis=0),
        "lat_std": np.maximum(t_lat.std(axis=0), 1e-5),
        "ar_mean": t_ar.mean(axis=0),
        "ar_std": np.maximum(t_ar.std(axis=0), 1e-5),
        "cat_mean": c_all.mean(axis=0),
        "cat_std": np.maximum(c_all.std(axis=0), 1e-5),
    }


def assign_hybrid_tags(
    raw_t, sig_stats, primary_cat, ar_style, is_arabic, is_mono, is_sym,
    width_ratio, adv_cv, cats_set
):
    """Assigns up to 4 visually clean, geometry-guarded tags from the 24-tag taxonomy."""
    if is_arabic:
        z = (np.asarray(raw_t, dtype=np.float32) - sig_stats["ar_mean"]) / sig_stats["ar_std"]
    else:
        z = (np.asarray(raw_t, dtype=np.float32) - sig_stats["lat_mean"]) / sig_stats["lat_std"]

    z_inline = float(z[TAG2I["Inline & Shaded"]])
    z_horror = float(z[TAG2I["Horror & Dark"]])
    z_grunge = float(z[TAG2I["Grunge & Distressed"]])
    z_rounded = float(z[TAG2I["Rounded & Soft"]])

    scored = []
    forced_mono_tag = bool(is_mono or primary_cat == "Monospace")

    for j, tag in enumerate(ALLOWED_TAGS):
        zj = float(z[j])
        th = TAG_Z_THRESH_LATIN[tag]

        # Strict script-safe guards for Arabic fonts (prevents Latin-style tag spam)
        if is_arabic:
            if tag in ("Art Deco", "Comic & Bubble", "Graffiti & Street", "Grunge & Distressed",
                       "Horror & Dark", "Inline & Shaded", "Sports & College", "Western & Slab"):
                th = max(th, 2.35)
            elif tag == "Decorative & Fantasy":
                th = 1.45 if ar_style in ("display-arabic", "diwani") else 2.25
            elif tag == "Formal & Traditional":
                th = 0.65 if ar_style in ("naskh", "thuluth", "diwani", "nastaliq", "maghribi") else 1.50
            elif tag == "Luxury & Elegant":
                th = 0.90 if ar_style in ("diwani", "thuluth", "nastaliq") else 1.55
            elif tag == "UI & Minimal":
                th = 0.60 if ar_style in ("modern-sans", "kufi") else 1.65
            elif tag == "Body & Editorial":
                th = 0.65 if ar_style in ("naskh", "modern-sans") else 1.60
            elif tag == "Handcrafted & Organic":
                th = 0.65 if ar_style in ("freehand", "ruqah") else 1.65
            elif tag == "Brush & Marker":
                th = 1.15 if ar_style == "freehand" else 2.15
            elif tag == "Headline & Poster":
                th = 0.65 if ar_style in ("display-arabic", "kufi", "thuluth") else 1.35
            elif tag == "Playful & Kids":
                th = 2.10 if ar_style in ("naskh", "thuluth", "diwani", "nastaliq") else 1.35
            elif tag == "Signature & Wedding":
                th = 1.45 if ar_style in ("diwani", "ruqah", "freehand") else 2.30

        # Deterministic & compatibility guards
        if tag == "Typewriter & Code":
            if forced_mono_tag:
                scored.append((10.0, tag, zj))
                continue
            # Non-mono only if ultra-strong visual typewriter signal + low-ish width variance + compatible cat
            if primary_cat not in ("Slab Serif", "Sans Serif", "Display"):
                continue
            if adv_cv is not None and adv_cv > 0.16:
                continue
            if zj < th:
                continue
            scored.append((zj - th, tag, zj))
            continue

        if tag == "Condensed & Compact":
            if width_ratio is not None:
                if width_ratio > 0.52:
                    continue  # HARD GUARD: never tag normal/wide fonts!
                bonus = 0.35 if width_ratio <= 0.42 else 0.0
                if zj + bonus >= th:
                    scored.append((zj - th + bonus + (0.6 if width_ratio <= 0.45 and zj >= 1.2 else 0.0), tag, zj))
                continue
            else:
                if zj >= 2.20:
                    scored.append((zj - 2.20, tag, zj))
                continue

        if tag == "Rounded & Soft":
            if primary_cat in ("Blackletter", "Symbol & Icon"):
                continue
            # Guard against hollow/inline/grunge/spiky horror display fonts
            if z_inline >= 0.70 or z_horror >= 0.70 or z_grunge >= 1.10:
                continue
            if z_inline > z_rounded - 0.50 or z_horror > z_rounded - 0.50:
                continue
            if zj >= th:
                scored.append((zj - th, tag, zj))
            continue

        if tag == "UI & Minimal":
            if primary_cat in ("Blackletter", "Symbol & Icon", "Script", "Handwritten"):
                continue
        elif tag == "Body & Editorial":
            if primary_cat in ("Blackletter", "Symbol & Icon"):
                continue
            if primary_cat == "Display" and zj < 1.65:
                continue
        elif tag == "Handcrafted & Organic":
            if primary_cat in ("Script", "Handwritten") and not is_arabic:
                th = 0.65
            elif primary_cat == "Monospace":
                th = 2.00
        elif tag == "Signature & Wedding":
            if primary_cat not in ("Script", "Handwritten", "Serif") and zj < 2.25:
                continue
            if primary_cat in ("Monospace", "Blackletter", "Symbol & Icon"):
                continue
        elif tag == "Brush & Marker":
            if primary_cat in ("Monospace", "Blackletter", "Symbol & Icon"):
                continue
            if primary_cat in ("Script", "Handwritten") and not is_arabic:
                th = 1.15
        elif tag == "Western & Slab":
            if primary_cat in ("Script", "Handwritten", "Monospace", "Symbol & Icon"):
                continue
            if primary_cat == "Slab Serif" and not is_arabic:
                th = 1.40
        elif tag == "Art Deco":
            if primary_cat in ("Script", "Handwritten", "Blackletter", "Symbol & Icon"):
                continue
        elif tag == "Comic & Bubble":
            if primary_cat in ("Blackletter", "Serif", "Symbol & Icon"):
                continue
        elif tag == "Graffiti & Street":
            if primary_cat in ("Serif", "Monospace", "Symbol & Icon"):
                continue
        elif tag == "Sports & College":
            if primary_cat in ("Script", "Handwritten", "Symbol & Icon"):
                continue
        elif tag == "Tech & Futuristic":
            if primary_cat in ("Script", "Handwritten", "Blackletter", "Symbol & Icon"):
                continue
        elif tag == "Playful & Kids":
            if primary_cat in ("Blackletter", "Symbol & Icon"):
                continue
        elif tag == "Logo & Branding" or tag == "Headline & Poster":
            if is_sym:
                continue

        if zj >= th:
            scored.append((zj - th, tag, zj))

    scored.sort(key=lambda x: -x[0])
    chosen = [t for _, t, _ in scored[:4]]
    chosen_zs = [zj for _, _, zj in scored[:4]]

    if not chosen and not is_sym:
        # Neutral non-empty fallback ranked by calibrated z-score + category affinity
        priors = {
            "Sans Serif": {"UI & Minimal": 0.4, "Logo & Branding": 0.35, "Body & Editorial": 0.2},
            "Serif": {"Body & Editorial": 0.45, "Formal & Traditional": 0.35, "Luxury & Elegant": 0.15},
            "Slab Serif": {"Headline & Poster": 0.4, "Logo & Branding": 0.3},
            "Display": {"Headline & Poster": 0.5, "Logo & Branding": 0.3},
            "Script": {"Handcrafted & Organic": 0.5, "Signature & Wedding": 0.25},
            "Handwritten": {"Handcrafted & Organic": 0.55},
            "Monospace": {"Typewriter & Code": 10.0},
            "Blackletter": {"Headline & Poster": 0.5, "Formal & Traditional": 0.25},
        }.get(primary_cat, {})
        best_fb = max(
            BROAD_TAGS_FALLBACK,
            key=lambda t: float(z[TAG2I[t]]) + priors.get(t, 0.0)
        )
        if is_arabic and ar_style == "modern-sans":
            best_fb = max(["UI & Minimal", "Logo & Branding", "Body & Editorial"], key=lambda t: float(z[TAG2I[t]]))
        elif is_arabic and ar_style in ("naskh", "thuluth", "diwani", "nastaliq"):
            best_fb = max(["Formal & Traditional", "Body & Editorial"], key=lambda t: float(z[TAG2I[t]]))
        elif is_arabic and ar_style == "freehand":
            best_fb = "Handcrafted & Organic"
        elif is_arabic and ar_style == "display-arabic":
            best_fb = "Headline & Poster"
        chosen = [best_fb]
        chosen_zs = [float(z[TAG2I[best_fb]])]

    conf = float(1.0 / (1.0 + math.exp(-0.8 * float(np.mean(chosen_zs))))) if chosen_zs else 0.0
    return chosen, round(max(0.35, min(0.96, conf)), 4)


def fallback_tags_no_emb(primary_cat, is_mono, is_sym, width_ratio, width_min, legacy_tags, ar_style=None):
    tags = normalize_v3_tags(legacy_tags)
    if width_ratio is not None and width_ratio > 0.52 and "Condensed & Compact" in tags:
        tags = [t for t in tags if t != "Condensed & Compact"]
    if (is_mono or primary_cat == "Monospace") and "Typewriter & Code" not in tags:
        tags = ["Typewriter & Code"] + tags
    if (width_ratio is not None and width_ratio <= 0.52) or (width_ratio is None and width_min == 1):
        if "Condensed & Compact" not in tags and len(tags) < 4:
            tags.append("Condensed & Compact")
    tags = tags[:4]
    if not tags and not is_sym:
        if ar_style in ("naskh", "thuluth", "diwani", "nastaliq", "maghribi"):
            tags = ["Formal & Traditional", "Body & Editorial"]
        elif ar_style == "freehand":
            tags = ["Handcrafted & Organic"]
        elif ar_style == "display-arabic":
            tags = ["Headline & Poster"]
        elif primary_cat == "Sans Serif":
            tags = ["UI & Minimal", "Logo & Branding"]
        elif primary_cat == "Serif":
            tags = ["Body & Editorial"]
        elif primary_cat in ("Script", "Handwritten"):
            tags = ["Handcrafted & Organic"]
        elif primary_cat == "Monospace":
            tags = ["Typewriter & Code"]
        elif primary_cat in ("Display", "Blackletter", "Slab Serif"):
            tags = ["Headline & Poster"]
        else:
            tags = ["Logo & Branding"]
    return tags[:4]


# =============================================================================
# HTML Accuracy Audit Report (docs/metadata/review_u4_accuracy.html)
# =============================================================================

def build_png_map():
    """Indexes on-disk rendered HarfBuzz PNGs across u2, v2, and u1_pilot dirs."""
    dirs = [
        ("catalog-builder/cache/specimens_u2", "../../catalog-builder/cache/specimens_u2"),
        ("catalog-builder/cache/specimens", "../../catalog-builder/cache/specimens"),
        ("catalog-builder/cache/specimens_u1_pilot", "../../catalog-builder/cache/specimens_u1_pilot"),
    ]
    png_map = {}
    for disk_dir, rel_prefix in dirs:
        if not os.path.isdir(disk_dir):
            continue
        for fn in os.listdir(disk_dir):
            if fn.endswith(".png"):
                cid = fn[:-4]
                if cid not in png_map:
                    png_map[cid] = f"{rel_prefix}/{fn}"
    return png_map


def _bar_rows(pairs, total):
    if not pairs:
        return "<tr><td colspan='4' class='muted'>No data</td></tr>"
    mv = max((v for _, v in pairs), default=1) or 1
    out = []
    for label, cnt in pairs:
        pct = (cnt / total * 100.0) if total > 0 else 0.0
        w = min(100.0, (cnt / mv * 100.0)) if mv > 0 else 0.0
        out.append(
            f"<tr>"
            f"<td class='lbl-col'>{esc_html(str(label))}</td>"
            f"<td class='num'>{cnt:,}</td>"
            f"<td class='num muted'>{pct:.2f}%</td>"
            f"<td class='bar-col'><div class='bar-bg'><div class='bar-fg' style='width:{w:.1f}%'></div></div></td>"
            f"</tr>"
        )
    return "".join(out)


def _render_card(cid, rec, cat_font, png_rel):
    fam = cat_font.get("family") or cid
    m = rec.get("metrics") or {}
    msrc = rec.get("metadataSource", "unknown")
    if png_rel:
        media = (
            f"<div class='img-wrap'>"
            f"<img src='{esc_html(png_rel)}' loading='lazy' alt='{esc_html(cid)}' />"
            f"</div>"
        )
    else:
        media = (
            f"<div class='geo-card'>"
            f"<div class='geo-head'>{esc_html(fam)}</div>"
            f"<div class='muted' style='font-size:11px'>No cached PNG · wR={m.get('widthRatio')} · xH={m.get('xHeightRatio')} · cr={m.get('contrastRatio')}</div>"
            f"</div>"
        )
    cats = ", ".join(rec.get("categories") or []) or "—"
    ars = ", ".join(rec.get("arabicStyles") or [])
    tags = ", ".join(rec.get("tags") or []) or "—"
    sub = rec.get("subStyle") or "—"
    wr = m.get("widthRatio")
    wr_str = f"{wr:.2f}" if isinstance(wr, (int, float)) else "—"
    mono_f = " MONO" if m.get("isMonospace") else ""
    sym_f = " SYM" if m.get("isSymbolOrIcon") else ""
    badge_cls = f"badge-{msrc}"
    badge_txt = {
        "v3_anchor": "ANCHOR",
        "v3_vlm7b_direct": "VLM7B",
        "v3_vision_probe": "PROBE",
        "v3_l1_legacy_fallback": "LEGACY",
    }.get(msrc, msrc)
    ar_row = f"<div class='row'><b>AR:</b> {esc_html(ars)} ({rec['confidence'].get('arabicStyles', 0):.2f})</div>" if ars else ""
    return (
        f"<div class='card'>"
        f"{media}"
        f"<div class='meta'>"
        f"<div class='title'><span class='fname' title='{esc_html(cid)}'>{esc_html(fam)}</span><span class='badge {esc_html(badge_cls)}'>{esc_html(badge_txt)}</span></div>"
        f"<div class='row'><b>Cat:</b> {esc_html(cats)} · <b>Sub:</b> {esc_html(sub)}</div>"
        f"{ar_row}"
        f"<div class='row'><b>Tags:</b> {esc_html(tags)}</div>"
        f"<div class='row muted'>wR={wr_str} · xH={m.get('xHeight', 0)} · cn={m.get('contrast', 0)} · vw={m.get('visualWeight', '—')}{mono_f}{sym_f}</div>"
        f"</div>"
        f"</div>"
    )


def generate_audit_html(out_path, merged, cat_map, png_map, eval_json, v2_eval, seed=42):
    rng = np.random.default_rng(seed)
    all_cids = list(merged.keys())
    total = len(all_cids)

    def pick20(pool):
        if not pool:
            return []
        with_png = [c for c in pool if c in png_map]
        without_png = [c for c in pool if c not in png_map]
        rng.shuffle(with_png)
        rng.shuffle(without_png)
        if len(with_png) >= 20:
            return with_png[:20]
        return (with_png + without_png)[:20]

    # v2 vs v3 category table
    v2_cat = (v2_eval or {}).get("categories", {})
    v2_by_lbl = {r["label"]: r for r in v2_cat.get("perClass", [])}
    v3_cat = eval_json["categoryEvaluation"]["untouchedTestAll"]
    v3_noov = eval_json["categoryEvaluation"]["untouchedTestNonOverride"]
    cat_cmp_rows = []
    for r3 in v3_cat["perClass"]:
        lbl = r3["label"]
        r2 = v2_by_lbl.get(lbl, {"support": 0, "precision": 0.0, "recall": 0.0, "f1": 0.0})
        df1 = r3["f1"] - r2["f1"]
        dcls = "pos" if df1 > 0.005 else ("neg" if df1 < -0.005 else "muted")
        cat_cmp_rows.append(
            f"<tr>"
            f"<td><b>{esc_html(lbl)}</b></td>"
            f"<td class='num'>{r2['support']}</td>"
            f"<td class='num'>{r2['f1']:.3f}</td>"
            f"<td class='num'>{r3['support']}</td>"
            f"<td class='num'>{r3['precision']:.3f}</td>"
            f"<td class='num'>{r3['recall']:.3f}</td>"
            f"<td class='num'><b>{r3['f1']:.3f}</b></td>"
            f"<td class='num {dcls}'>{df1:+.3f}</td>"
            f"</tr>"
        )

    # Confusion matrix HTML
    cm = eval_json["categoryEvaluation"]["confusionMatrixAll"]
    cm_hdr = "".join(f"<th class='num'>{esc_html(c[:6])}</th>" for c in ALLOWED_CATEGORIES)
    cm_rows = []
    for i, c in enumerate(ALLOWED_CATEGORIES):
        tds = []
        for j in range(len(ALLOWED_CATEGORIES)):
            val = cm[i][j]
            cls = "cm-diag" if i == j and val > 0 else ("cm-hot" if val >= 20 else ("muted" if val == 0 else ""))
            tds.append(f"<td class='num {cls}'>{val}</td>")
        cm_rows.append(f"<tr><td><b>{esc_html(c)}</b></td>{''.join(tds)}</tr>")

    # Arabic flagship table
    fs_rows = []
    for row in eval_json["arabicFlagshipCheck"]:
        ok_cls = "pill-ok" if row["match"] else "pill-miss"
        fs_rows.append(
            f"<tr>"
            f"<td><b>{esc_html(row['canonicalId'])}</b></td>"
            f"<td>{esc_html(row['expected'])}</td>"
            f"<td>{esc_html(', '.join(row['predicted']))}</td>"
            f"<td>{esc_html(row['source'])}</td>"
            f"<td><span class='pill {ok_cls}'>{'PASS' if row['match'] else 'CHECK'}</span></td>"
            f"</tr>"
        )

    # Distributions
    cat_dist = eval_json["coverage"]["categoryPrimaryDistribution"]
    ar_dist = eval_json["coverage"]["arabicStyleDistribution"]
    tag_dist = eval_json["coverage"]["tagDistribution"]
    src_dist = eval_json["coverage"]["metadataSourceBreakdown"]
    v2_tag_dist = (v2_eval or {}).get("coverage", {}).get("tagDistribution", {})

    tag_cmp_rows = []
    for t in ALLOWED_TAGS:
        cnt3 = tag_dist.get(t, 0)
        cnt2 = v2_tag_dist.get(t, 0)
        pct3 = cnt3 / total * 100.0
        tag_cmp_rows.append(
            f"<tr>"
            f"<td><b>{esc_html(t)}</b></td>"
            f"<td class='num muted'>{cnt2:,}</td>"
            f"<td class='num'><b>{cnt3:,}</b></td>"
            f"<td class='num'>{pct3:.2f}%</td>"
            f"</tr>"
        )

    def make_group_section(sec_id, title, groups):
        parts = [f"<section id='{esc_html(sec_id)}'><h2>{esc_html(title)}</h2>"]
        for g_label, pool in groups:
            chosen = pick20(pool)
            cards = "".join(_render_card(c, merged[c], cat_map[c], png_map.get(c)) for c in chosen)
            parts.append(
                f"<details>"
                f"<summary><span>{esc_html(g_label)}</span><span class='cnt'>{len(pool):,} fonts · showing {len(chosen)}</span></summary>"
                f"<div class='cards'>{cards or '<p class=muted>No fonts.</p>'}</div>"
                f"</details>"
            )
        parts.append("</section>")
        return "".join(parts)

    cat_groups = [(cat, [c for c in all_cids if (merged[c]["categories"] or [""])[0] == cat]) for cat in ALLOWED_CATEGORIES]
    ar_groups = [(f"{a} ({ARABIC_STYLE_LABELS[a]})", [c for c in all_cids if a in merged[c]["arabicStyles"]]) for a in ALLOWED_ARABIC_STYLES]
    tag_groups = [(t, [c for c in all_cids if t in merged[c]["tags"]]) for t in ALLOWED_TAGS]

    v2_acc = v2_cat.get("accuracy", 0.7488)
    v2_wf1 = v2_cat.get("weightedF1", 0.7461)
    v2_mf1 = v2_cat.get("macroF1", 0.6125)
    v2_ar = (v2_eval or {}).get("arabicStyles", {})
    v3_ar = eval_json["arabicEvaluation"]["untouchedTestAll"]
    v3_ar_anc = eval_json["arabicEvaluation"]["anchor5FoldCV"]

    html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Phase U4 — v3 Vision Probe Accuracy Audit &amp; 70,023-Font Review</title>
<style>
  :root {{ --bg:#f7f7f5; --card:#ffffff; --ink:#141414; --muted:#636360; --line:#e3e3de; --bar:#1a1a18; --ok:#15803d; --miss:#b91c1c; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; padding:26px 32px 72px; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); font-size:13px; line-height:1.45; }}
  h1 {{ margin:0 0 4px; font-size:22px; letter-spacing:-0.02em; }}
  h2 {{ margin:28px 0 10px; font-size:15px; border-bottom:1px solid var(--line); padding-bottom:6px; }}
  h3 {{ margin:16px 0 8px; font-size:12px; text-transform:uppercase; letter-spacing:0.04em; color:var(--muted); }}
  .lead {{ color:var(--muted); margin:0 0 14px; }}
  .nav {{ display:flex; flex-wrap:wrap; gap:8px; margin-bottom:18px; }}
  .nav a {{ text-decoration:none; color:var(--ink); background:var(--card); border:1px solid var(--line); padding:5px 10px; border-radius:6px; font-size:12px; font-weight:600; }}
  .stats {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:10px; margin-bottom:18px; }}
  .stat {{ background:var(--card); border:1px solid var(--line); border-radius:8px; padding:11px 13px; }}
  .stat .k {{ font-size:10.5px; color:var(--muted); text-transform:uppercase; letter-spacing:0.04em; }}
  .stat .v {{ font-size:18px; font-weight:700; margin-top:2px; font-variant-numeric:tabular-nums; }}
  .stat .s {{ font-size:11px; color:var(--muted); margin-top:2px; }}
  .grid-2 {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(420px,1fr)); gap:16px; }}
  table {{ width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--line); font-size:12px; margin-bottom:12px; }}
  th, td {{ padding:6px 9px; border-bottom:1px solid var(--line); text-align:left; }}
  th {{ background:#f1f1ed; font-weight:600; font-size:11px; text-transform:uppercase; letter-spacing:0.03em; }}
  .num {{ text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }}
  .muted {{ color:var(--muted); }}
  .pos {{ color:var(--ok); font-weight:700; }}
  .neg {{ color:var(--miss); font-weight:700; }}
  .cm-diag {{ background:#dcfce7; font-weight:700; }}
  .cm-hot {{ background:#fee2e2; color:var(--miss); font-weight:600; }}
  .bar-bg {{ height:8px; background:#ecece8; border-radius:4px; overflow:hidden; }}
  .bar-fg {{ height:100%; background:var(--bar); border-radius:4px; }}
  .lbl-col {{ width:42%; }} .bar-col {{ width:32%; }}
  details {{ background:var(--card); border:1px solid var(--line); border-radius:8px; margin-bottom:10px; overflow:hidden; }}
  summary {{ cursor:pointer; padding:10px 14px; font-weight:700; font-size:13px; display:flex; justify-content:space-between; align-items:center; background:#fcfcfb; list-style:none; }}
  details[open] summary {{ border-bottom:1px solid var(--line); }}
  .cnt {{ font-size:11px; font-weight:600; background:#ecece8; padding:2px 8px; border-radius:999px; }}
  .cards {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(310px,1fr)); gap:12px; padding:12px; }}
  .card {{ background:var(--card); border:1px solid var(--line); border-radius:8px; overflow:hidden; display:flex; flex-direction:column; }}
  .img-wrap {{ background:#fff; border-bottom:1px solid var(--line); padding:6px; min-height:74px; display:flex; align-items:center; justify-content:center; }}
  .img-wrap img {{ width:100%; height:auto; display:block; }}
  .geo-card {{ background:#fafaf8; border-bottom:1px solid var(--line); padding:10px 12px; min-height:60px; }}
  .geo-head {{ font-weight:700; font-size:13px; }}
  .meta {{ padding:9px 11px; display:flex; flex-direction:column; gap:3px; }}
  .title {{ font-weight:700; font-size:13px; display:flex; justify-content:space-between; align-items:center; gap:6px; }}
  .fname {{ white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }}
  .badge {{ font-size:9.5px; padding:1px 6px; border-radius:4px; font-weight:700; flex-shrink:0; }}
  .badge-v3_anchor {{ background:#166534; color:#fff; }}
  .badge-v3_vlm7b_direct {{ background:#1c1c1a; color:#fff; }}
  .badge-v3_vision_probe {{ background:#e4e4e0; color:#111; }}
  .badge-v3_l1_legacy_fallback {{ background:#f5f5f2; color:#666; border:1px solid #ddd; }}
  .row {{ font-size:11.5px; color:#2a2a28; }}
  .pill {{ font-size:10px; font-weight:700; padding:1px 6px; border-radius:4px; }}
  .pill-ok {{ background:#dcfce7; color:var(--ok); }}
  .pill-miss {{ background:#fee2e2; color:var(--miss); }}
  .note {{ background:#fffbeb; border:1px solid #fde68a; border-radius:8px; padding:10px 14px; margin:12px 0; font-size:12px; }}
</style>
</head>
<body>
  <h1>Phase U4 — v3 Vision Probe Accuracy Audit (v2 vs v3)</h1>
  <p class="lead">DINOv2 (768) + SigLIP2 (1152) + Layer 1 Geometry + SigLIP2 Z-Scores · Selected model: <b>{esc_html(eval_json['categoryEvaluation']['selectedModel'])}</b> · Untouched 15% test split (N={v3_cat['n']:,}). Generated {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')}.</p>

  <div class="nav">
    <a href="#sec-cmp">v2 vs v3 Metrics</a>
    <a href="#sec-cm">Confusion Matrix</a>
    <a href="#sec-ar-check">Arabic Flagships</a>
    <a href="#sec-dist">70k Distributions</a>
    <a href="#sec-cats">Categories (20/ea)</a>
    <a href="#sec-arabic">Arabic Styles (20/ea)</a>
    <a href="#sec-tags">24 Tags (20/ea)</a>
  </div>

  <div class="stats">
    <div class="stat"><div class="k">Category Acc (v2 → v3)</div><div class="v">{v2_acc*100:.2f}% → {v3_cat['accuracy']*100:.2f}%</div><div class="s">Δ {(v3_cat['accuracy']-v2_acc)*100:+.2f} pts · Top-2: {eval_json['categoryEvaluation']['top2Accuracy']*100:.2f}%</div></div>
    <div class="stat"><div class="k">Category wF1 / mF1</div><div class="v">{v3_cat['weightedF1']:.3f} / {v3_cat['macroF1']:.3f}</div><div class="s">vs v2 wF1 {v2_wf1:.3f} / mF1 {v2_mf1:.3f} · Non-override acc: {v3_noov['accuracy']*100:.2f}%</div></div>
    <div class="stat"><div class="k">Arabic Probe (Test / Anchor CV)</div><div class="v">{v3_ar['accuracy']*100:.2f}% / {v3_ar_anc['accuracy']*100:.2f}%</div><div class="s">vs v2 {v2_ar.get('accuracy', 0.7083)*100:.2f}% · arEmpty = {eval_json['coverage']['arabicEmptyCount']}</div></div>
    <div class="stat"><div class="k">24-Tag Health (70,023)</div><div class="v">{eval_json['coverage']['aliveTags']}/24 alive</div><div class="s">Max share: {eval_json['coverage']['maxTagPct']:.1f}% · Avg/font: {eval_json['coverage']['avgTagsPerFont']:.2f}</div></div>
    <div class="stat"><div class="k">metadataSource Total</div><div class="v">{sum(src_dist.values()):,}</div><div class="s">Anchor {src_dist.get('v3_anchor',0):,} · VLM7b {src_dist.get('v3_vlm7b_direct',0):,} · Probe {src_dist.get('v3_vision_probe',0):,} · Legacy {src_dist.get('v3_l1_legacy_fallback',0):,}</div></div>
  </div>

  <div class="note">
    <b>Teacher Noise Diagnosis (Untouched 15% Test Kept Honest):</b> <code>qwen2.5vl:7b</code> in <code>vlm_labels_v3.jsonl</code> used <code>Slab Serif</code> as a catch-all bucket (~217 Blackletter/Fraktur, ~257 Display, ~92 Monospace fonts), disagreed with deterministic <code>fontTools</code> on 290/292 <code>isSymbolOrIcon</code> and 167/375 <code>isMonospace</code> fonts, and defaulted 1,413/1,451 Arabic fonts to <code>Sans Serif</code>. Top-2 accuracy is <b>{eval_json['categoryEvaluation']['top2Accuracy']*100:.2f}%</b>, and non-override accuracy is <b>{v3_noov['accuracy']*100:.2f}%</b>. All deterministic overrides (<code>isMonospace</code>&rarr;<code>Monospace</code>, <code>isSymbolOrIcon</code>&rarr;<code>Symbol &amp; Icon</code>) plus conservative SigLIP2 consistency guards are applied cleanly at inference.
  </div>

  <section id="sec-cmp">
    <h2>1. Per-Class Side-by-Side Comparison (v2 vs v3 Untouched 15% Test)</h2>
    <table>
      <thead><tr><th>Category</th><th class="num">v2 Sup</th><th class="num">v2 F1</th><th class="num">v3 Sup</th><th class="num">v3 Prec</th><th class="num">v3 Rec</th><th class="num">v3 F1</th><th class="num">Δ F1</th></tr></thead>
      <tbody>{''.join(cat_cmp_rows)}</tbody>
    </table>
  </section>

  <section id="sec-cm">
    <h2>2. Confusion Matrix — v3 Untouched 15% Test (Raw VLM7b Ground Truth, N={v3_cat['n']})</h2>
    <table>
      <thead><tr><th>True \\ Pred</th>{cm_hdr}</tr></thead>
      <tbody>{''.join(cm_rows)}</tbody>
    </table>
  </section>

  <section id="sec-ar-check">
    <h2>3. Flagship Arabic Sanity Check (18 Families)</h2>
    <table>
      <thead><tr><th>canonicalId</th><th>Expected</th><th>Predicted</th><th>metadataSource</th><th>Check</th></tr></thead>
      <tbody>{''.join(fs_rows)}</tbody>
    </table>
  </section>

  <section id="sec-dist">
    <h2>4. Full 70,023-Font Distributions (v2 vs v3 Tags &amp; Breakdown)</h2>
    <div class="grid-2">
      <div>
        <h3>Primary Categories (70,023)</h3>
        <table><tbody>{_bar_rows([(c, cat_dist.get(c, 0)) for c in ALLOWED_CATEGORIES], total)}</tbody></table>
        <h3>Arabic Styles ({eval_json['coverage']['arabicTotal']:,} Arabic Fonts · arEmpty={eval_json['coverage']['arabicEmptyCount']})</h3>
        <table><tbody>{_bar_rows([(f"{a} ({ARABIC_STYLE_LABELS[a]})", ar_dist.get(a, 0)) for a in ALLOWED_ARABIC_STYLES], max(1, eval_json['coverage']['arabicTotal']))}</tbody></table>
        <h3>metadataSource Breakdown (70,023)</h3>
        <table><tbody>{_bar_rows(list(src_dist.items()), total)}</tbody></table>
      </div>
      <div>
        <h3>24 Mood &amp; Use-Case Tags (v2 vs v3 Counts)</h3>
        <table>
          <thead><tr><th>Tag</th><th class="num">v2 Count</th><th class="num">v3 Count</th><th class="num">v3 % of 70k</th></tr></thead>
          <tbody>{''.join(tag_cmp_rows)}</tbody>
        </table>
      </div>
    </div>
  </section>

  {make_group_section('sec-cats', '5. Canonical Categories — 20 Random Cards per Category', cat_groups)}
  {make_group_section('sec-arabic', '6. Arabic Styles — 20 Random Cards per Style', ar_groups)}
  {make_group_section('sec-tags', '7. Mood & Use-Case Tags — 20 Random Cards per Tag', tag_groups)}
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
    parser = argparse.ArgumentParser(description="Phase U4: Pure-PyTorch Vision Probe Training & 70k Inference (v3)")
    parser.add_argument("--emb-bin", default=r"E:\Othman\khototi_v3_cache\vision_embeddings_v3.bin")
    parser.add_argument("--emb-ids", default=r"E:\Othman\khototi_v3_cache\vision_embeddings_v3_ids.json")
    parser.add_argument("--siglip2", default="vault_snapshots/siglip2_scores_v3.json")
    parser.add_argument("--metrics", default="vault_snapshots/font_metrics_v2.json")
    parser.add_argument("--patch", default="vault_snapshots/font_metrics_v3_patch.json")
    parser.add_argument("--vlm", default="vault_snapshots/vlm_labels_v3.jsonl")
    parser.add_argument("--anchors", default="vault_snapshots/arabic_anchors_v3.json")
    parser.add_argument("--catalog", default="vault_snapshots/catalog_master.json.gz")
    parser.add_argument("--v2-eval", default="catalog-builder/cache/m3_eval_metrics.json")
    parser.add_argument("--out-metadata", default="vault_snapshots/font_metadata_v2.json")
    parser.add_argument("--out-eval", default="catalog-builder/cache/v3_eval_metrics.json")
    parser.add_argument("--out-ckpt", default="catalog-builder/cache/metadata_probes_v3.pt")
    parser.add_argument("--out-html", default="docs/metadata/review_u4_accuracy.html")
    parser.add_argument("--sym-z-gate", type=float, default=4.2)
    parser.add_argument("--sym-max-letters", type=int, default=160)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    t0 = time.time()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[u4] Device: {device}" + (f" ({torch.cuda.get_device_name(0)})" if torch.cuda.is_available() else ""))

    # 1. Load all inputs (read-only)
    print("[u4] Loading catalog, vision embeddings, SigLIP2 scores, Layer 1 metrics, patch, VLM7b, anchors...")
    with gzip.open(args.catalog, "rt", encoding="utf-8") as fp:
        cat_data = json.load(fp)
    cat_fonts = cat_data["fonts"] if isinstance(cat_data, dict) else cat_data
    cat_map = {f["canonicalId"]: f for f in cat_fonts}
    all_cids = [f["canonicalId"] for f in cat_fonts]

    emb_mat, emb_idx, emb_ids, emb_dim, emb_meta = load_vision_embeddings(args.emb_bin, args.emb_ids)
    sig_scores, sig_meta = load_siglip2_scores(args.siglip2)
    with open(args.metrics, "r", encoding="utf-8") as fp:
        m2_map = json.load(fp)
    with open(args.patch, "r", encoding="utf-8") as fp:
        patch_map = json.load(fp)
    vlm_map, vlm_lines = load_vlm_jsonl(args.vlm)
    with open(args.anchors, "r", encoding="utf-8") as fp:
        anc_data = json.load(fp)
    anchor_map = anc_data["anchors"]
    v2_eval = None
    if os.path.exists(args.v2_eval):
        with open(args.v2_eval, "r", encoding="utf-8") as fp:
            v2_eval = json.load(fp)

    print(
        f"[u4] Loaded: catalog={len(all_cids):,}, emb={len(emb_ids):,}x{emb_dim}, "
        f"siglip2={len(sig_scores):,}, m2_ok={sum(1 for v in m2_map.values() if v.get('ok')):,}, "
        f"patch_ok={sum(1 for v in patch_map.values() if v.get('ok')):,} "
        f"(mono={sum(1 for v in patch_map.values() if v.get('isMonospace'))}, "
        f"sym={sum(1 for v in patch_map.values() if v.get('isSymbolOrIcon'))}), "
        f"vlm={len(vlm_map):,} ({vlm_lines:,} lines), anchors={len(anchor_map)}"
    )

    # 2. Build labeled dataset & strict untouched 15% stratified holdout BEFORE any tuning
    vlm_cids = sorted(c for c in vlm_map if c in cat_map and c in emb_idx)
    strata_keys = []
    for c in vlm_cids:
        r = vlm_map[c]
        if r.get("isArabic") and r.get("arabicStyles"):
            st = anchor_map[c]["arabicStyle"] if c in anchor_map else r["arabicStyles"][0]
            strata_keys.append(("ar", st))
        else:
            strata_keys.append(("lat", (r.get("categories") or ["Display"])[0]))

    tr_outer, va_outer = stratified_split(strata_keys, val_frac=0.15, seed=args.seed)
    print(f"[u4] Stratified split (leak-free): train_cv={len(tr_outer):,}, untouched_test={len(va_outer):,} ({len(va_outer)/len(vlm_cids)*100:.2f}%)")

    X_emb_vlm, X_cont_vlm, X_bin_vlm, X_sig_vlm = build_raw_matrices(vlm_cids, emb_mat, emb_idx, sig_scores, m2_map, patch_map)
    y_cat_vlm = np.array([CAT2I[(vlm_map[c].get("categories") or ["Display"])[0]] for c in vlm_cids], dtype=np.int64)
    y_sub_vlm = np.array([SUB2I.get(vlm_map[c].get("subStyle"), 0) for c in vlm_cids], dtype=np.int64)
    is_ar_vlm = np.array([bool(vlm_map[c].get("isArabic")) for c in vlm_cids], dtype=bool)
    is_mono_vlm = np.array([bool(patch_map.get(c, {}).get("isMonospace")) for c in vlm_cids], dtype=bool)
    is_sym_vlm = np.array([bool(patch_map.get(c, {}).get("isSymbolOrIcon")) for c in vlm_cids], dtype=bool)

    # 3. Train & CV-select Category + SubStyle Vision Probe Ensemble
    cat_pack = train_and_eval_category_models(
        X_emb_vlm, X_cont_vlm, X_bin_vlm, X_sig_vlm,
        y_cat_vlm, y_sub_vlm, strata_keys, tr_outer, va_outer, device, seed=args.seed
    )

    # Evaluate untouched 15% test metrics (honest raw VLM7b + non-override + Latin-only + top-2)
    yv_cat = y_cat_vlm[va_outer]
    vp_cat = cat_pack["valProbs"]
    yp_cat = vp_cat.argmax(1)
    ev_test_all = eval_multiclass(yv_cat, yp_cat, ALLOWED_CATEGORIES)
    non_ov_va = (~is_mono_vlm[va_outer]) & (~is_sym_vlm[va_outer])
    ev_test_noov = eval_multiclass(yv_cat, yp_cat, ALLOWED_CATEGORIES, mask=non_ov_va)
    clean_lat_va = (~is_ar_vlm[va_outer]) & non_ov_va
    ev_test_clat = eval_multiclass(yv_cat, yp_cat, ALLOWED_CATEGORIES, mask=clean_lat_va)
    top2_acc = float(sum(1 for i in range(len(yv_cat)) if yv_cat[i] in np.argsort(-vp_cat[i])[:2]) / len(yv_cat))
    cm_test_all = compute_confusion_matrix(yv_cat, yp_cat, len(ALLOWED_CATEGORIES))

    print(f"[u4][cat][UNTOUCHED TEST ALL  N={ev_test_all['n']}] acc={ev_test_all['accuracy']:.4f} wF1={ev_test_all['weightedF1']:.4f} mF1={ev_test_all['macroF1']:.4f} top2={top2_acc:.4f}")
    print(f"[u4][cat][UNTOUCHED TEST noOV N={ev_test_noov['n']}] acc={ev_test_noov['accuracy']:.4f} wF1={ev_test_noov['weightedF1']:.4f} mF1={ev_test_noov['macroF1']:.4f}")
    print(f"[u4][cat][UNTOUCHED TEST cLat N={ev_test_clat['n']}] acc={ev_test_clat['accuracy']:.4f} wF1={ev_test_clat['weightedF1']:.4f} mF1={ev_test_clat['macroF1']:.4f}")
    for r in ev_test_all["perClass"]:
        print(f"    {r['label']:15s} sup={r['support']:3d} pred={r['predicted']:3d} P={r['precision']:.4f} R={r['recall']:.4f} F1={r['f1']:.4f}")

    # 4. Train Dedicated 10-Style Arabic Probe (4x anchors + 1x VLM7b) using same outer split!
    ar_all_idx = np.where(is_ar_vlm)[0]
    ar_cids = [vlm_cids[i] for i in ar_all_idx]
    ar_y_all = np.array([AR2I[anchor_map[c]["arabicStyle"]] if c in anchor_map else AR2I[vlm_map[c]["arabicStyles"][0]] for c in ar_cids], dtype=np.int64)
    ar_is_anc_all = np.array([c in anchor_map for c in ar_cids], dtype=bool)
    va_outer_set = set(va_outer.tolist())
    ar_tr_pos = np.array([pos for pos, gi in enumerate(ar_all_idx) if gi not in va_outer_set], dtype=np.int64)
    ar_va_pos = np.array([pos for pos, gi in enumerate(ar_all_idx) if gi in va_outer_set], dtype=np.int64)

    ar_pack = train_and_eval_arabic_probe(
        X_emb_vlm, X_cont_vlm, X_bin_vlm, X_sig_vlm,
        ar_all_idx, ar_y_all, ar_is_anc_all, ar_tr_pos, ar_va_pos, device, seed=args.seed
    )

    # Save trained probe checkpoint
    os.makedirs(os.path.dirname(os.path.abspath(args.out_ckpt)), exist_ok=True)
    torch.save({
        "version": "u4_v3",
        "catBestName": cat_pack["bestName"],
        "catBestWeights": cat_pack["bestWeights"],
        "catScalers": cat_pack["savedScalers"],
        "catFolds": cat_pack["savedFolds"],
        "arScalers": ar_pack["savedScalers"],
        "arModels": ar_pack["savedModels"],
    }, args.out_ckpt)

    # 5. Compute corpus-wide SigLIP2 z-score stats (separate Latin vs Arabic over all 60,014 fonts)
    print("[u4] Computing separate Latin/Arabic SigLIP2 z-score calibration stats over 60,014 fonts...")
    sig_stats = compute_script_siglip_stats(emb_ids, sig_scores, m2_map, cat_map)
    sym_cat_i = CAT2I["Symbol & Icon"]

    # 6. Batched CUDA inference across all 60,014 embedded fonts
    print(f"[u4] Running batched CUDA ensemble inference across {len(emb_ids):,} embedded fonts...")
    X_emb_e, X_cont_e, X_bin_e, X_sig_e = build_raw_matrices(emb_ids, emb_mat, emb_idx, sig_scores, m2_map, patch_map)
    is_ar_e = np.array([
        bool(m2_map[c].get("supportsArabic")) if (c in m2_map and m2_map[c].get("ok"))
        else any("arab" in str(s).lower() for s in (cat_map.get(c, {}).get("scripts") or []))
        for c in emb_ids
    ], dtype=bool)
    p_cat_e, p_sub_e, p_ar_e = predict_all_embedded(
        cat_pack, ar_pack, X_emb_e, X_cont_e, X_bin_e, X_sig_e, is_ar_e, device=device
    )
    emb_row_by_cid = {c: i for i, c in enumerate(emb_ids)}

    # 7. Merge ALL 70,023 catalog fonts into font_metadata_v2.json (Section 6.3 + snapshotWriter.js compatible)
    print("[u4] Merging all 70,023 catalog fonts with deterministic overrides & hybrid 24-tag ensemble...")
    merged = {}
    sig_sym_gated_extra = 0
    for cid in all_cids:
        cf = cat_map[cid]
        m2_raw = m2_map.get(cid)
        m2_ok = bool(m2_raw and m2_raw.get("ok"))
        p_raw = patch_map.get(cid)
        p_ok = bool(p_raw and p_raw.get("ok"))

        # Merge deterministic patch fields into metrics when Layer 1 geometry is ok
        if m2_ok:
            metrics_out = dict(m2_raw)
            if p_ok:
                for pk in PATCH_KEYS:
                    if pk in p_raw:
                        metrics_out[pk] = p_raw[pk]
            prov_geo = "layer1_direct"
        else:
            metrics_out = None
            prov_geo = "none"

        is_mono = bool(p_ok and p_raw.get("isMonospace"))
        is_sym_det = bool(p_ok and p_raw.get("isSymbolOrIcon"))
        width_ratio = m2_raw.get("widthRatio") if (m2_ok and isinstance(m2_raw.get("widthRatio"), (int, float))) else None
        width_min = m2_raw.get("widthMin") if m2_ok else None
        adv_cv = p_raw.get("advWidthCv") if (p_ok and isinstance(p_raw.get("advWidthCv"), (int, float))) else None
        usable_letters = p_raw.get("usableLetterCount") if (p_ok and isinstance(p_raw.get("usableLetterCount"), (int, float))) else None

        is_arabic = bool(m2_raw.get("supportsArabic")) if m2_ok else any(
            "arab" in str(s).lower() for s in (cf.get("scripts") or [])
        )

        vlm = vlm_map.get(cid)
        anc = anchor_map.get(cid)
        erow = emb_row_by_cid.get(cid)
        sc = sig_scores.get(cid)

        # Determine metadataSource cleanly (exact 4-way partition summing to 70,023)
        if anc is not None:
            meta_source = "v3_anchor"
        elif vlm is not None and erow is not None:
            meta_source = "v3_vlm7b_direct"
        elif erow is not None:
            meta_source = "v3_vision_probe"
        else:
            meta_source = "v3_l1_legacy_fallback"

        # Conservative SigLIP2 Symbol & Icon gate for ASCII-mapped dingbats/doodles
        is_sym_siglip = False
        if (not is_sym_det) and (not is_mono) and (not is_arabic) and sc is not None:
            sym_z = (float(sc["c"][sym_cat_i]) - float(sig_stats["cat_mean"][sym_cat_i])) / float(sig_stats["cat_std"][sym_cat_i])
            if sym_z >= args.sym_z_gate and (usable_letters is None or usable_letters <= args.sym_max_letters):
                is_sym_siglip = True
                sig_sym_gated_extra += 1
        is_sym = is_sym_det or is_sym_siglip

        # --- Categories & subStyle ---
        if erow is not None and vlm is not None and vlm.get("categories"):
            cats = [c for c in vlm["categories"] if c in ALLOWED_CATEGORIES_SET][:2]
            if not cats:
                cats = normalize_legacy_categories(vlm["categories"])
            sub_style = vlm.get("subStyle") if vlm.get("subStyle") in ALLOWED_SUB_STYLES_SET else None
            conf_cat = round(min(1.0, max(0.0, float(vlm.get("confidence") or 0.88))), 4)
            prov_cat = "layer2_vlm"
        elif erow is not None:
            pc = p_cat_e[erow]
            top_c = int(pc.argmax())
            top_cp = float(pc[top_c])
            cats = [ALLOWED_CATEGORIES[top_c]]
            # Conservative SigLIP2 consistency guard for probe Slab Serif misclassifications (Blackletter/Fraktur & Display)
            if cats[0] == "Slab Serif" and top_cp < 0.85 and sc is not None:
                zc = (np.asarray(sc["c"], dtype=np.float32) - sig_stats["cat_mean"]) / sig_stats["cat_std"]
                slab_idx = CAT2I["Slab Serif"]
                best_sig_i = int(np.argmax(zc))
                best_sig_cat = ALLOWED_CATEGORIES[best_sig_i]
                if (
                    float(zc[slab_idx]) < 0.60
                    and (float(zc[best_sig_i]) - float(zc[slab_idx])) >= 1.20
                    and best_sig_cat in ("Blackletter", "Display", "Serif", "Sans Serif")
                ):
                    cats = [best_sig_cat]
            # Optional secondary category only if very close/high confidence
            top2_idx = int(np.argsort(-pc)[1])
            if float(pc[top2_idx]) >= 0.36 and top_cp < 0.62 and ALLOWED_CATEGORIES[top2_idx] != cats[0]:
                # Avoid contradictory Sans Serif + Serif/Slab Serif
                pair = {cats[0], ALLOWED_CATEGORIES[top2_idx]}
                if not ("Sans Serif" in pair and (("Serif" in pair) or ("Slab Serif" in pair))):
                    cats.append(ALLOWED_CATEGORIES[top2_idx])
            ps = p_sub_e[erow]
            top_s = int(ps.argmax())
            sub_style = ALLOWED_SUB_STYLES[top_s] if (top_s != 0 and float(ps[top_s]) >= 0.48) else None
            conf_cat = round(top_cp, 4)
            prov_cat = "layer3_mlp"
        else:
            cats = normalize_legacy_categories(cf.get("categories"))
            sub_style = cf.get("subStyle") if cf.get("subStyle") in ALLOWED_SUB_STYLES_SET else None
            if cats:
                prov_cat = "legacy_fallback"
                conf_cat = 0.50
            else:
                prov_cat = "none"
                conf_cat = 0.0

        # Deterministic overrides (exact fontTools math ALWAYS wins primary slot!)
        if is_sym:
            cats = ["Symbol & Icon"]
            sub_style = None
            prov_cat = "layer1_direct" if is_sym_det else "layer3_mlp"
            conf_cat = 0.99 if is_sym_det else 0.86
        elif is_mono:
            rest = [c for c in cats if c not in ("Monospace", "Sans Serif")][:1]
            cats = ["Monospace"] + rest
            prov_cat = "layer1_direct"
            conf_cat = 0.99

        primary_cat = cats[0] if cats else ""

        # --- Arabic Styles (strictly gated by is_arabic; NEVER empty when Arabic!) ---
        if not is_arabic:
            ar_styles = []
            prov_ar = "none"
            conf_ar = 0.0
        elif anc is not None:
            ar_styles = [anc["arabicStyle"]]
            prov_ar = "human_anchor"
            conf_ar = round(float(anc.get("confidence") or 0.95), 4)
        elif erow is not None:
            pa = p_ar_e[erow]
            top_a = int(pa.argmax())
            top_ap = float(pa[top_a])
            top_style = ALLOWED_ARABIC_STYLES[top_a]
            vlm_ar = (vlm.get("arabicStyles") or []) if vlm else []
            # Keep VLM7b rare (non-modern-sans) labels directly; allow class-balanced 4x-anchor probe
            # to rescue collapsed VLM7b modern-sans fonts when probe strongly favors a specific style.
            if vlm_ar and vlm_ar[0] in ALLOWED_ARABIC_STYLES_SET and vlm_ar[0] != "modern-sans":
                ar_styles = [vlm_ar[0]]
                prov_ar = "layer2_vlm"
                conf_ar = round(float(vlm.get("confidence") or 0.88), 4)
            elif top_style != "modern-sans" and top_ap >= 0.45:
                ar_styles = [top_style]
                prov_ar = "layer3_mlp"
                conf_ar = round(top_ap, 4)
            else:
                ar_styles = ["modern-sans"] if top_style != "modern-sans" else [top_style]
                prov_ar = "layer3_mlp"
                conf_ar = round(float(pa[AR2I[ar_styles[0]]]), 4)
        else:
            leg_ar = normalize_legacy_arabic_styles(cf.get("arabicStyles"), True)
            if leg_ar:
                ar_styles = leg_ar
                prov_ar = "legacy_fallback"
                conf_ar = 0.50
            else:
                ar_styles = [arabic_name_fallback(cf.get("family"), cid, cats)]
                prov_ar = "legacy_fallback"
                conf_ar = 0.40

        primary_ar = ar_styles[0] if ar_styles else None

        # --- Hybrid 24-Tag Ensemble ---
        if sc is not None:
            tags, conf_tag = assign_hybrid_tags(
                sc["t"], sig_stats, primary_cat, primary_ar, is_arabic,
                is_mono, is_sym, width_ratio, adv_cv, set(cats)
            )
            prov_tag = "layer3_mlp"
        else:
            tags = fallback_tags_no_emb(
                primary_cat, is_mono, is_sym, width_ratio, width_min,
                cf.get("tags"), ar_style=primary_ar
            )
            prov_tag = "legacy_fallback"
            conf_tag = 0.45

        merged[cid] = {
            "metrics": metrics_out,
            "categories": cats,
            "subStyle": sub_style,
            "arabicStyles": ar_styles,
            "tags": tags,
            "metadataSource": meta_source,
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

    # 8. Sanity & Coverage Audits
    src_cnt = Counter(r["metadataSource"] for r in merged.values())
    cat_prim_cnt = Counter((r["categories"][0] if r["categories"] else "(Empty)") for r in merged.values())
    ar_total = 0
    ar_empty = 0
    latin_ar_leak = 0
    ar_dist = Counter()
    tag_dist = Counter()
    max_tags_seen = 0
    tag_sum = 0
    for cid, r in merged.items():
        m = r["metrics"]
        is_ar = bool(m.get("supportsArabic")) if m else any("arab" in str(s).lower() for s in (cat_map[cid].get("scripts") or []))
        if is_ar:
            ar_total += 1
            if not r["arabicStyles"]:
                ar_empty += 1
        elif r["arabicStyles"]:
            latin_ar_leak += 1
        for a in r["arabicStyles"]:
            ar_dist[a] += 1
        ts = r["tags"]
        max_tags_seen = max(max_tags_seen, len(ts))
        tag_sum += len(ts)
        for t in ts:
            tag_dist[t] += 1

    alive_tags = sum(1 for t in ALLOWED_TAGS if tag_dist.get(t, 0) > 0)
    max_tag_cnt = max(tag_dist.values()) if tag_dist else 0
    max_tag_pct = max_tag_cnt / len(merged) * 100.0
    avg_tags = tag_sum / len(merged)

    # Verify flagship Arabic families
    flagship_rows = []
    for fid, expected in FLAGSHIP_ARABIC_EXPECTATIONS:
        rec = merged.get(fid)
        pred = rec["arabicStyles"] if rec else []
        src = rec["metadataSource"] if rec else "MISSING"
        flagship_rows.append({
            "canonicalId": fid,
            "expected": expected,
            "predicted": pred,
            "source": src,
            "match": expected in pred,
        })

    # Clean Latin sanity checks
    clean_latin_checks = {}
    for fid in ("roboto", "nunito", "inter", "open-sans", "merriweather", "playfair-display", "roboto-slab", "fira-code", "courier-prime", "jetbrains-mono"):
        if fid in merged:
            r = merged[fid]
            clean_latin_checks[fid] = {"categories": r["categories"], "tags": r["tags"], "source": r["metadataSource"]}

    # Condensed & Compact geometry audit
    cond_with_wr = [
        merged[c]["metrics"]["widthRatio"]
        for c in all_cids
        if "Condensed & Compact" in merged[c]["tags"]
        and merged[c]["metrics"]
        and isinstance(merged[c]["metrics"].get("widthRatio"), (int, float))
    ]
    cond_bad_080 = sum(1 for w in cond_with_wr if w >= 0.80)

    eval_json = {
        "version": "u4_v3",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "runtimeSeconds": round(time.time() - t0, 2),
        "split": {
            "totalVlm": len(vlm_cids),
            "trainCV": int(len(tr_outer)),
            "untouchedTest": int(len(va_outer)),
            "untouchedTestLatin": int((~is_ar_vlm[va_outer]).sum()),
            "untouchedTestArabic": int(is_ar_vlm[va_outer].sum()),
            "untouchedTestNonOverride": int(non_ov_va.sum()),
        },
        "v2Baseline": {
            "accuracy": v2_eval["categories"]["accuracy"] if v2_eval else 0.7488,
            "weightedF1": v2_eval["categories"]["weightedF1"] if v2_eval else 0.7461,
            "macroF1": v2_eval["categories"]["macroF1"] if v2_eval else 0.6125,
            "serifF1": next((r["f1"] for r in v2_eval["categories"]["perClass"] if r["label"] == "Serif"), 0.5915) if v2_eval else 0.5915,
            "arabicAccuracy": v2_eval["arabicStyles"]["accuracy"] if v2_eval else 0.7083,
        },
        "categoryEvaluation": {
            "selectedModel": cat_pack["bestName"],
            "selectedWeights": cat_pack["bestWeights"],
            "cv5Fold": cat_pack["cvResults"],
            "untouchedTestAll": ev_test_all,
            "untouchedTestNonOverride": ev_test_noov,
            "untouchedTestCleanLatin": ev_test_clat,
            "top2Accuracy": round(top2_acc, 4),
            "confusionMatrixAll": cm_test_all,
            "subStyleCV": cat_pack["oofSubEval"],
            "subStyleUntouchedTest": cat_pack["valSubEval"],
        },
        "arabicEvaluation": {
            "probeArchitecture": "MLPProbe(hidden=256, LayerNorm, GELU, Dropout=0.35), 5-fold x 3-seed, 4x anchor weight + 1x VLM7b, classWeightAlpha=0.45 (max_w=4.5)",
            "cv5Fold": ar_pack["cvEval"],
            "anchor5FoldCV": ar_pack["ancCvEval"],
            "untouchedTestAll": ar_pack["valEval"],
            "anchorUntouchedTest": ar_pack["ancValEval"],
        },
        "arabicFlagshipCheck": flagship_rows,
        "cleanLatinChecks": clean_latin_checks,
        "siglip2SymbolGate": {
            "zThreshold": args.sym_z_gate,
            "maxUsableLetters": args.sym_max_letters,
            "extraFontsCaught": sig_sym_gated_extra,
        },
        "tagThresholdsLatin": TAG_Z_THRESH_LATIN,
        "coverage": {
            "totalFonts": len(merged),
            "metadataSourceBreakdown": dict(src_cnt),
            "categoryPrimaryDistribution": dict(cat_prim_cnt),
            "arabicTotal": ar_total,
            "arabicEmptyCount": ar_empty,
            "latinArabicLeak": latin_ar_leak,
            "arabicStyleDistribution": dict(ar_dist),
            "tagDistribution": dict(tag_dist),
            "aliveTags": alive_tags,
            "maxTagsPerFont": max_tags_seen,
            "maxTagPct": round(max_tag_pct, 2),
            "avgTagsPerFont": round(avg_tags, 3),
            "tagsNonEmpty": sum(1 for r in merged.values() if r["tags"]),
            "condensedWithWidthRatio": len(cond_with_wr),
            "condensedNormalWidthViolations": cond_bad_080,
            "condensedMaxWidthRatio": round(max(cond_with_wr), 3) if cond_with_wr else None,
        },
    }

    # Atomic writes
    os.makedirs(os.path.dirname(os.path.abspath(args.out_metadata)), exist_ok=True)
    tmp_meta = args.out_metadata + ".tmp"
    with open(tmp_meta, "w", encoding="utf-8") as fp:
        json.dump(merged, fp, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_meta, args.out_metadata)
    print(f"[u4] Wrote {args.out_metadata} ({len(merged):,} fonts, {os.path.getsize(args.out_metadata)/(1024*1024):.2f} MiB)")

    os.makedirs(os.path.dirname(os.path.abspath(args.out_eval)), exist_ok=True)
    tmp_eval = args.out_eval + ".tmp"
    with open(tmp_eval, "w", encoding="utf-8") as fp:
        json.dump(eval_json, fp, ensure_ascii=False, indent=2)
    os.replace(tmp_eval, args.out_eval)
    print(f"[u4] Wrote {args.out_eval}")

    png_map = build_png_map()
    print(f"[u4] Generating {args.out_html} using {len(png_map):,} cached HarfBuzz PNGs...")
    generate_audit_html(args.out_html, merged, cat_map, png_map, eval_json, v2_eval, seed=args.seed)
    print(f"[u4] Wrote {args.out_html} ({os.path.getsize(args.out_html)/1024:.1f} KiB)")

    # Print concise final summary
    print("\n================ PHASE U4 SUMMARY ================")
    print(f"Total runtime: {time.time() - t0:.1f}s")
    print(f"metadataSource ({sum(src_cnt.values()):,}): {dict(src_cnt)}")
    print(f"Arabic total={ar_total:,} arEmpty={ar_empty} latinLeak={latin_ar_leak}")
    print(f"Arabic dist: {dict(ar_dist)}")
    print(f"Flagships matched: {sum(1 for r in flagship_rows if r['match'])}/{len(flagship_rows)}")
    print(f"Categories primary: {dict(cat_prim_cnt)}")
    print(f"Tags alive={alive_tags}/24 maxPct={max_tag_pct:.2f}% avg={avg_tags:.2f} maxPerFont={max_tags_seen} condViolations={cond_bad_080}")
    print(f"Tag counts sorted: {sorted(tag_dist.items(), key=lambda x: -x[1])}")
    print(f"SigLIP2 extra symbol caught: {sig_sym_gated_extra}")
    print("Clean Latin checks:", json.dumps({k: v["categories"] for k, v in clean_latin_checks.items()}))


if __name__ == "__main__":
    main()
