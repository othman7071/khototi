#!/usr/bin/env python3
"""
Incremental v3 Metadata Predictor (Delta Mode)

Uses the already-trained checkpoint `catalog-builder/cache/metadata_probes_v3.pt`
and exact helper functions from `train_predict_metadata_v3.py` to classify ONLY
newly added/backfilled fonts with zero retraining and 100% parity with the 70k v3 run.

Caches corpus-wide calibration stats under `<KHOTOTI_V3_CACHE_DIR>/`:
  - siglip2_zstats_v3.json (separate Latin/Arabic mean & std for SigLIP2 z-scores)
  - geo_cuts_v2.json (exact run_geometry_v2.js percentile cutoffs for 1/2/3 buckets)
"""
import argparse
import gzip
import json
import os
import sys
import time
from datetime import datetime, timezone

import numpy as np
import torch

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import train_predict_metadata_v3 as v3


def percentile(values, p):
    if not values:
        return None
    s = sorted(values)
    idx = (p / 100.0) * (len(s) - 1)
    lo = int(np.floor(idx))
    hi = int(np.ceil(idx))
    if lo == hi:
        return float(s[lo])
    frac = idx - lo
    return float(s[lo] * (1.0 - frac) + s[hi] * frac)


def round_or_null(val, digits=3):
    if val is None or not np.isfinite(val):
        return None
    return round(float(val), digits)


def bucket3(val, cut_lo, cut_hi):
    if val is None or not np.isfinite(val):
        return 0
    if cut_lo is None or cut_hi is None:
        return 2
    if val <= cut_lo:
        return 1
    if val >= cut_hi:
        return 3
    return 2


def load_or_build_geo_cuts(cache_path, metrics_v2_path):
    if cache_path and os.path.isfile(cache_path):
        with open(cache_path, "r", encoding="utf-8") as fp:
            return json.load(fp)
    print(f"[predict_delta_v3] Computing geo cutpoints cache -> {cache_path} ...", flush=True)
    with open(metrics_v2_path, "r", encoding="utf-8") as fp:
        m2_map = json.load(fp)
    ok_recs = [r for r in m2_map.values() if isinstance(r, dict) and r.get("ok")]
    latin_xh = [float(r["xHeightRatio"]) for r in ok_recs if r.get("xHeightBasis") == "latin" and isinstance(r.get("xHeightRatio"), (int, float))]
    arabic_xh = [float(r["xHeightRatio"]) for r in ok_recs if r.get("xHeightBasis") == "arabic" and isinstance(r.get("xHeightRatio"), (int, float))]
    contrasts = [float(r["contrastRatio"]) for r in ok_recs if isinstance(r.get("contrastRatio"), (int, float))]
    widths = [float(r["widthRatio"]) for r in ok_recs if isinstance(r.get("widthRatio"), (int, float))]
    cuts = {
        "xHeightLatin": {"p30": round_or_null(percentile(latin_xh, 30), 3), "p70": round_or_null(percentile(latin_xh, 70), 3), "n": len(latin_xh)},
        "xHeightArabic": {"p30": round_or_null(percentile(arabic_xh, 30), 3), "p70": round_or_null(percentile(arabic_xh, 70), 3), "n": len(arabic_xh)},
        "contrast": {"p35": round_or_null(percentile(contrasts, 35), 2), "p70": round_or_null(percentile(contrasts, 70), 2), "n": len(contrasts)},
        "width": {"p20": round_or_null(percentile(widths, 20), 3), "p80": round_or_null(percentile(widths, 80), 3), "n": len(widths)},
    }
    if cache_path:
        os.makedirs(os.path.dirname(os.path.abspath(cache_path)), exist_ok=True)
        tmp = cache_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fp:
            json.dump(cuts, fp, indent=2)
        os.replace(tmp, cache_path)
    return cuts


def load_or_build_siglip_stats(cache_path, siglip2_path, metrics_v2_path, catalog_path):
    if cache_path and os.path.isfile(cache_path):
        with open(cache_path, "r", encoding="utf-8") as fp:
            raw = json.load(fp)
        return {k: np.asarray(val, dtype=np.float32) for k, val in raw.items()}

    print(f"[predict_delta_v3] Computing SigLIP2 z-stats cache -> {cache_path} ...", flush=True)
    sig_scores, _ = v3.load_siglip2_scores(siglip2_path)
    with open(metrics_v2_path, "r", encoding="utf-8") as fp:
        m2_map = json.load(fp)
    with gzip.open(catalog_path, "rt", encoding="utf-8") as fp:
        cat_data = json.load(fp)
    cat_fonts = cat_data["fonts"] if isinstance(cat_data, dict) else cat_data
    cat_map = {f["canonicalId"]: f for f in cat_fonts}
    emb_ids = list(sig_scores.keys())
    stats = v3.compute_script_siglip_stats(emb_ids, sig_scores, m2_map, cat_map)
    if cache_path:
        os.makedirs(os.path.dirname(os.path.abspath(cache_path)), exist_ok=True)
        serial = {k: val.tolist() if isinstance(val, np.ndarray) else val for k, val in stats.items()}
        tmp = cache_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fp:
            json.dump(serial, fp)
        os.replace(tmp, cache_path)
    return stats


def load_delta_vision_embeddings(bin_path, ids_path):
    if not bin_path or not ids_path or not os.path.isfile(bin_path) or not os.path.isfile(ids_path):
        return np.zeros((0, 1920), dtype=np.float32), {}, []
    with open(ids_path, "r", encoding="utf-8") as fp:
        meta = json.load(fp)
    ids = meta.get("ids") or meta.get("canonicalIds") or []
    dim = int(meta.get("dim") or 1920)
    if not ids:
        return np.zeros((0, dim), dtype=np.float32), {}, []
    arr = np.fromfile(bin_path, dtype=np.float16).reshape(len(ids), dim).astype(np.float32)
    idx = {cid: i for i, cid in enumerate(ids)}
    return arr, idx, ids


def load_delta_siglip2(path):
    if not path or not os.path.isfile(path):
        return {}
    sig_scores, _ = v3.load_siglip2_scores(path)
    return sig_scores


def build_cat_pack_from_ckpt(ck, geo_dim=None, sig_dim=None, emb_dim=1920):
    if sig_dim is None:
        sig_dim = int(ck["catScalers"][0]["sm"].shape[0])
    if geo_dim is None:
        aux_in = int(ck["catFolds"]["RichMT(512)+Mixup"][0][0]["aux_proj.0.weight"].shape[1])
        geo_dim = aux_in - sig_dim
    flat_dim = emb_dim + geo_dim + sig_dim
    return {
        "bestName": ck["catBestName"],
        "bestWeights": ck["catBestWeights"],
        "savedScalers": ck["catScalers"],
        "savedFolds": ck["catFolds"],
        "geoDim": geo_dim,
        "sigDim": sig_dim,
        "flatDim": flat_dim,
    }


def build_ar_pack_from_ckpt(ck):
    w0 = ck["arModels"][0][0]["net.0.weight"]
    return {
        "savedScalers": ck["arScalers"],
        "savedModels": ck["arModels"],
        "inDim": int(w0.shape[1]),
    }


def calibrate_delta_metric(m, cuts):
    out = dict(m)
    xh_basis = out.get("xHeightBasis")
    xh_ratio = out.get("xHeightRatio")
    if xh_basis == "latin" and isinstance(xh_ratio, (int, float)):
        out["xHeight"] = bucket3(float(xh_ratio), cuts["xHeightLatin"]["p30"], cuts["xHeightLatin"]["p70"])
    elif xh_basis == "arabic" and isinstance(xh_ratio, (int, float)):
        out["xHeight"] = bucket3(float(xh_ratio), cuts["xHeightArabic"]["p30"], cuts["xHeightArabic"]["p70"])
    else:
        out["xHeight"] = 0

    cr = out.get("contrastRatio")
    if isinstance(cr, (int, float)):
        out["contrast"] = bucket3(float(cr), cuts["contrast"]["p35"], cuts["contrast"]["p70"])
    else:
        out["contrast"] = 0

    w_min = out.get("widthRatioMin")
    w_max = out.get("widthRatioMax")
    w_r = out.get("widthRatio")
    if isinstance(w_min, (int, float)) and isinstance(w_max, (int, float)):
        out["widthMin"] = bucket3(float(w_min), cuts["width"]["p20"], cuts["width"]["p80"])
        out["widthMax"] = bucket3(float(w_max), cuts["width"]["p20"], cuts["width"]["p80"])
    elif isinstance(w_r, (int, float)):
        b = bucket3(float(w_r), cuts["width"]["p20"], cuts["width"]["p80"])
        out["widthMin"] = b
        out["widthMax"] = b
    return out


def main():
    ap = argparse.ArgumentParser(description="Incremental v3 metadata predictor using metadata_probes_v3.pt")
    ap.add_argument("--delta-ids", required=True)
    ap.add_argument("--delta-metrics", required=True)
    ap.add_argument("--delta-patch", required=True)
    ap.add_argument("--delta-emb-bin", default="")
    ap.add_argument("--delta-emb-ids", default="")
    ap.add_argument("--delta-siglip2", default="")
    ap.add_argument("--catalog", default="vault_snapshots/catalog_master.json.gz")
    ap.add_argument("--metrics-v2", default="vault_snapshots/font_metrics_v2.json")
    ap.add_argument("--siglip2-v3", default="vault_snapshots/siglip2_scores_v3.json")
    ap.add_argument("--ckpt", default="catalog-builder/cache/metadata_probes_v3.pt")
    ap.add_argument("--zstats-cache", default=os.path.join(os.environ.get("KHOTOTI_V3_CACHE_DIR", "catalog-builder/cache"), "siglip2_zstats_v3.json"))
    ap.add_argument("--geo-cuts-cache", default=os.path.join(os.environ.get("KHOTOTI_V3_CACHE_DIR", "catalog-builder/cache"), "geo_cuts_v2.json"))
    ap.add_argument("--sym-z-gate", type=float, default=4.2)
    ap.add_argument("--sym-max-letters", type=int, default=160)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    t0 = time.time()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[predict_delta_v3] Device={device}" + (f" ({torch.cuda.get_device_name(0)})" if torch.cuda.is_available() else ""), flush=True)

    with open(args.delta_ids, "r", encoding="utf-8") as fp:
        delta_ids = json.load(fp)
    with open(args.delta_metrics, "r", encoding="utf-8") as fp:
        m2_raw_map = json.load(fp)
    with open(args.delta_patch, "r", encoding="utf-8") as fp:
        patch_map = json.load(fp)
    with gzip.open(args.catalog, "rt", encoding="utf-8") as fp:
        cat_data = json.load(fp)
    cat_fonts = cat_data["fonts"] if isinstance(cat_data, dict) else cat_data
    cat_map = {f["canonicalId"]: f for f in cat_fonts}

    # Load or build E:-drive caches
    geo_cuts = load_or_build_geo_cuts(args.geo_cuts_cache, args.metrics_v2)
    sig_stats = load_or_build_siglip_stats(args.zstats_cache, args.siglip2_v3, args.metrics_v2, args.catalog)

    # Calibrate delta metrics with corpus-wide cutoffs
    m2_map = {}
    for cid in delta_ids:
        raw = m2_raw_map.get(cid)
        if isinstance(raw, dict) and raw.get("ok"):
            m2_map[cid] = calibrate_delta_metric(raw, geo_cuts)
        elif raw is not None:
            m2_map[cid] = raw

    emb_mat, emb_idx, emb_ids = load_delta_vision_embeddings(args.delta_emb_bin, args.delta_emb_ids)
    sig_scores = load_delta_siglip2(args.delta_siglip2)

    p_cat_e = None
    p_sub_e = None
    p_ar_e = None
    emb_row_by_cid = {c: i for i, c in enumerate(emb_ids)}

    if len(emb_ids) > 0:
        ck = torch.load(args.ckpt, map_location="cpu", weights_only=False)
        X_emb_e, X_cont_e, X_bin_e, X_sig_e = v3.build_raw_matrices(
            emb_ids, emb_mat, emb_idx, sig_scores, m2_map, patch_map
        )
        cat_pack = build_cat_pack_from_ckpt(
            ck,
            geo_dim=int(X_cont_e.shape[1] * 2 + X_bin_e.shape[1]),
            sig_dim=int(X_sig_e.shape[1]),
            emb_dim=int(X_emb_e.shape[1]),
        )
        ar_pack = build_ar_pack_from_ckpt(ck)
        is_ar_e = np.array([
            bool(m2_map[c].get("supportsArabic")) if (c in m2_map and m2_map[c].get("ok"))
            else any("arab" in str(s).lower() for s in (cat_map.get(c, {}).get("scripts") or []))
            for c in emb_ids
        ], dtype=bool)
        p_cat_e, p_sub_e, p_ar_e = v3.predict_all_embedded(
            cat_pack, ar_pack, X_emb_e, X_cont_e, X_bin_e, X_sig_e, is_ar_e, device=device
        )

    sym_cat_i = v3.CAT2I["Symbol & Icon"]
    results = {}
    stats = {"total": len(delta_ids), "visionProbe": 0, "legacyFallback": 0, "arabic": 0, "mono": 0, "symbol": 0}

    for cid in delta_ids:
        cf = cat_map.get(cid, {"canonicalId": cid})
        m2_raw = m2_map.get(cid)
        m2_ok = bool(m2_raw and m2_raw.get("ok"))
        p_raw = patch_map.get(cid)
        p_ok = bool(p_raw and p_raw.get("ok"))

        is_mono = bool(p_ok and p_raw.get("isMonospace"))
        is_sym_det = bool(p_ok and p_raw.get("isSymbolOrIcon"))
        width_ratio = m2_raw.get("widthRatio") if (m2_ok and isinstance(m2_raw.get("widthRatio"), (int, float))) else None
        width_min = m2_raw.get("widthMin") if m2_ok else None
        adv_cv = p_raw.get("advWidthCv") if (p_ok and isinstance(p_raw.get("advWidthCv"), (int, float))) else None
        usable_letters = p_raw.get("usableLetterCount") if (p_ok and isinstance(p_raw.get("usableLetterCount"), (int, float))) else None

        is_arabic = bool(m2_raw.get("supportsArabic")) if m2_ok else any(
            "arab" in str(s).lower() for s in (cf.get("scripts") or [])
        )
        erow = emb_row_by_cid.get(cid)
        sc = sig_scores.get(cid)

        # Conservative SigLIP2 Symbol & Icon gate for ASCII-mapped dingbats
        is_sym_siglip = False
        if (not is_sym_det) and (not is_mono) and (not is_arabic) and sc is not None:
            sym_z = (float(sc["c"][sym_cat_i]) - float(sig_stats["cat_mean"][sym_cat_i])) / float(sig_stats["cat_std"][sym_cat_i])
            if sym_z >= args.sym_z_gate and (usable_letters is None or usable_letters <= args.sym_max_letters):
                is_sym_siglip = True
        is_sym = is_sym_det or is_sym_siglip

        # Categories & subStyle
        if erow is not None:
            pc = p_cat_e[erow]
            top_c = int(pc.argmax())
            top_cp = float(pc[top_c])
            cats = [v3.ALLOWED_CATEGORIES[top_c]]
            if cats[0] == "Slab Serif" and top_cp < 0.85 and sc is not None:
                zc = (np.asarray(sc["c"], dtype=np.float32) - sig_stats["cat_mean"]) / sig_stats["cat_std"]
                slab_idx = v3.CAT2I["Slab Serif"]
                best_sig_i = int(np.argmax(zc))
                best_sig_cat = v3.ALLOWED_CATEGORIES[best_sig_i]
                if (
                    float(zc[slab_idx]) < 0.60
                    and (float(zc[best_sig_i]) - float(zc[slab_idx])) >= 1.20
                    and best_sig_cat in ("Blackletter", "Display", "Serif", "Sans Serif")
                ):
                    cats = [best_sig_cat]
            top2_idx = int(np.argsort(-pc)[1])
            if float(pc[top2_idx]) >= 0.36 and top_cp < 0.62 and v3.ALLOWED_CATEGORIES[top2_idx] != cats[0]:
                pair = {cats[0], v3.ALLOWED_CATEGORIES[top2_idx]}
                if not ("Sans Serif" in pair and (("Serif" in pair) or ("Slab Serif" in pair))):
                    cats.append(v3.ALLOWED_CATEGORIES[top2_idx])
            ps = p_sub_e[erow]
            top_s = int(ps.argmax())
            sub_style = v3.ALLOWED_SUB_STYLES[top_s] if (top_s != 0 and float(ps[top_s]) >= 0.48) else None
            conf_cat = round(top_cp, 4)
            meta_source = "v3_vision_probe"
            stats["visionProbe"] += 1
        else:
            cats = v3.normalize_legacy_categories(cf.get("categories")) or ["Display"]
            sub_style = cf.get("subStyle") if cf.get("subStyle") in v3.ALLOWED_SUB_STYLES_SET else None
            conf_cat = 0.50
            meta_source = "v3_l1_legacy_fallback"
            stats["legacyFallback"] += 1

        if is_sym:
            cats = ["Symbol & Icon"]
            sub_style = None
            conf_cat = 0.99 if is_sym_det else 0.86
            stats["symbol"] += 1
        elif is_mono:
            rest = [c for c in cats if c not in ("Monospace", "Sans Serif")][:1]
            cats = ["Monospace"] + rest
            conf_cat = 0.99
            stats["mono"] += 1

        primary_cat = cats[0] if cats else "Display"

        # Arabic styles (strictly gated by is_arabic)
        if not is_arabic:
            ar_styles = []
            conf_ar = 0.0
        elif erow is not None:
            stats["arabic"] += 1
            pa = p_ar_e[erow]
            top_a = int(pa.argmax())
            top_ap = float(pa[top_a])
            top_style = v3.ALLOWED_ARABIC_STYLES[top_a]
            if top_style != "modern-sans" and top_ap >= 0.45:
                ar_styles = [top_style]
                conf_ar = round(top_ap, 4)
            else:
                ar_styles = ["modern-sans"]
                conf_ar = round(float(pa[v3.AR2I["modern-sans"]]), 4)
        else:
            stats["arabic"] += 1
            leg_ar = v3.normalize_legacy_arabic_styles(cf.get("arabicStyles"), True)
            ar_styles = leg_ar if leg_ar else [v3.arabic_name_fallback(cf.get("family"), cid, cats)]
            conf_ar = 0.45

        primary_ar = ar_styles[0] if ar_styles else None

        # Hybrid 24-tag ensemble
        if sc is not None:
            tags, conf_tag = v3.assign_hybrid_tags(
                sc["t"], sig_stats, primary_cat, primary_ar, is_arabic,
                is_mono, is_sym, width_ratio, adv_cv, set(cats)
            )
        else:
            tags = v3.fallback_tags_no_emb(
                primary_cat, is_mono, is_sym, width_ratio, width_min,
                cf.get("tags"), ar_style=primary_ar
            )
            conf_tag = 0.45

        rec = {
            "categories": cats,
            "subStyle": sub_style,
            "arabicStyles": ar_styles,
            "tags": tags,
            "metadataSource": meta_source,
            "confidence": {
                "categories": conf_cat,
                "arabicStyles": conf_ar,
                "tags": conf_tag,
            },
        }
        if m2_ok:
            for k in (
                "xHeight", "xHeightRatio", "xHeightBasis",
                "contrast", "contrastRatio", "visualWeight",
                "weightMin", "weightMax", "widthMin", "widthMax",
                "stylesCount", "isVariable", "hasItalic", "features",
                "supportsArabic", "hasWorkingTashkeel", "hasKashida",
                "supportsPersian", "supportsUrdu", "supportsKurdish",
                "hasArabicNumerals", "isBilingualBalanced",
            ):
                if k in m2_raw:
                    rec[k] = m2_raw[k]
        results[cid] = rec

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    tmp = args.out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fp:
        json.dump(results, fp, ensure_ascii=False, indent=2)
    os.replace(tmp, args.out)
    print(
        f"[predict_delta_v3] DONE in {time.time()-t0:.2f}s | {json.dumps(stats)}",
        flush=True,
    )


if __name__ == "__main__":
    main()
