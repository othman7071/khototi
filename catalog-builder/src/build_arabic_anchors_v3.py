#!/usr/bin/env python3
"""
Phase U3 — Build high-confidence automated starter anchors for the 10 canonical
Arabic styles using strict consensus:
  1. Verified canonical Arabic reference families (present in font_metrics_v2.json
     with supportsArabic=True AND in vision_embeddings_v3_ids.json).
  2. High-confidence Ollama qwen2.5vl:7b labels (vlm_labels_v3.jsonl, conf >= 0.80)
     and cross-agreement with Qwen2.5-VL-3B labels (vlm_labels_v2.jsonl).
  3. DINOv2 (emb[0:768]) medoid cosine consistency check to reject visual outliers.

Output:
  vault_snapshots/arabic_anchors_v3.json
"""

from __future__ import annotations

import gzip
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
METRICS_PATH = ROOT / "vault_snapshots" / "font_metrics_v2.json"
VLM_V3_PATH = ROOT / "vault_snapshots" / "vlm_labels_v3.jsonl"
VLM_V2_PATH = ROOT / "vault_snapshots" / "vlm_labels_v2.jsonl"
CATALOG_PATH = ROOT / "vault_snapshots" / "catalog_master.json.gz"
EMB_BIN_PATH = Path(r"E:\Othman\khototi_v3_cache\vision_embeddings_v3.bin")
EMB_IDS_PATH = Path(r"E:\Othman\khototi_v3_cache\vision_embeddings_v3_ids.json")
OUT_PATH = ROOT / "vault_snapshots" / "arabic_anchors_v3.json"

STYLES = [
    "naskh",
    "modern-sans",
    "kufi",
    "ruqah",
    "thuluth",
    "diwani",
    "nastaliq",
    "maghribi",
    "freehand",
    "display-arabic",
]

MAX_PER_STYLE = 15

# Strict, verified canonical seed patterns (word/phrase level, case-insensitive).
# Every match is still verified against supportsArabic=True, embedding cache, and DINOv2 medoid.
CANONICAL_PATTERNS: Dict[str, List[str]] = {
    "naskh": [
        r"\bamiri\b",
        r"\bnoto\s*naskh\b",
        r"\bscheherazade\b",
        r"\bmarkazi\b",
        r"\blateef\b",
        r"\bharmattan\b",
        r"\bmirza\b",
        r"\btraditional\s*arabic\b",
        r"\bsimplified\s*arabic\b",
        r"\bsakkal\s*majalla\b",
        r"\bdroid\s*arabic\s*naskh\b",
        r"\badobe\s*naskh\b",
        r"\bdecotype\s*naskh\b",
        r"\bharmonyos\s*sans\s*naskh\b",
        r"\bah[- ]naskh\b",
        r"\baka?\s*al[- ]naskh\b",
        r"\bka\s*books\s*(?:simple\s*)?naskh\b",
        r"\bam?oshref[- ]naskh\b",
        r"\baref[_ ]naskh\b",
        r"\baxtnaskhi\b",
        r"\bal[- ]qalam\s*quran\b",
        r"\bal\s*majeed\s*quranic\b",
        r"\bmuhammadi\s*quranic\b",
    ],
    "modern-sans": [
        r"\bcairo\b",
        r"\balexandria\b",
        r"\btajawal\b",
        r"\balmarai\b",
        r"\bibm\s*plex\s*sans\s*arabic\b",
        r"\bmada\b",
        r"\breadex\s*pro\b",
        r"\bvazirmatn\b",
        r"\bnoto\s*sans\s*arabic\b",
        r"\brubik\b",
        r"\bel\s*messiri\b",
        r"\bchanga\b",
        r"\bbaloo\s*bhaijaan\b",
        r"\bdin\s*next\s*arabic\b",
        r"\bfrutiger\s*arabic\b",
        r"\bge\s*ss\b",
        r"\bsomar\s*sans\b",
        r"\bal[- ]?jazeera(?:\s*arabic)?\b",
        r"\bdubai\b",
    ],
    "kufi": [
        r"\bnoto\s*kufi\b",
        r"\breem\s*kufi\b",
        r"\bdroid\s*arabic\s*kufi\b",
        r"\bkufam\b",
        r"\bkufigraph\b",
        r"\bmonaco[- ]kufi\b",
        r"\bah[- ]kufi\b",
        r"\bts\s*kufidia\b",
        r"\baxtkoufi\b",
        r"\baxtkufilayout\b",
        r"\bkufic\b",
        r"كوفي",
    ],
    "ruqah": [
        r"\baref\s*ruqaa\b",
        r"\bruqaa\b",
        r"\bruqah\b",
        r"\briqaa\b",
        r"\breqaa\b",
        r"\briqqa\b",
        r"rukaam",
        r"رقعة",
        r"رقعه",
    ],
    "thuluth": [
        r"thuluth",
        r"thulth",
        r"\bsulus\b",
        r"\btholoth\b",
        r"ثلث",
    ],
    "diwani": [
        r"\bdiwani\b",
        r"\bdiwany\b",
        r"\bdivani\b",
        r"\bdewani\b",
        r"ديواني",
    ],
    "nastaliq": [
        r"\bnoto\s*nastaliq\s*urdu\b",
        r"\bawami\s*nastaliq\b",
        r"\birannastaliq\b",
        r"\bjameel\s*noori\b",
        r"\bnastaliq\b",
        r"\bgulzar\b",
        r"\baxtgaberfarsy\b",
        r"نستعليق",
    ],
    "maghribi": [
        r"\bmaghribi\b",
        r"\bmaghrebi\b",
        r"\bandalusi\b",
        r"\bandalus\b",
        r"\bqairawan\b",
        r"مغربي",
        r"أندلس",
    ],
    "freehand": [
        r"\bmarhey\b",
        r"\blemonada\b",
        r"\bdancing\s*brush\b",
        r"\bink\s*brush\b",
        r"\blemon\s*brush\b",
        r"\bnestle\s*brush\b",
        r"\bocean\s*brush\b",
        r"\bretro\s*brush\b",
        r"\bbrush\b",
        r"\bhand\b",
        r"\bmarker\b",
        r"\bcasual\b",
        r"\bsketch\b",
        r"\bdoodle\b",
    ],
    "display-arabic": [
        r"\bbadeen\s*display\b",
        r"\blalezar\b",
        r"\bjomhuria\b",
        r"\brakkas\b",
        r"\bkatibeh\b",
        r"\bqahiri\b",
        r"\bblaka\b",
        r"\boi\b",
        r"\bmilan\s*display\b",
        r"\bsetabr\s*display\b",
        r"\bsultan\s*display\b",
        r"\bdisplay\b",
        r"\bposter\b",
    ],
}

# Explicit exclusions for ambiguous names (e.g. non-freehand Naskh, Serif wrongly flagged).
STYLE_EXCLUDE_IDS: Dict[str, Set[str]] = {
    "naskh": set(),
    "modern-sans": {"dubai-summer-cyrillic", "cairo-stories-and-tales"},
    "kufi": set(),
    "ruqah": set(),
    "thuluth": set(),
    "diwani": {"diwan-damascus"},
    "nastaliq": {"kfgqpc-hafs-uthmanic-script", "thmanyah-serif-display"},
    "maghribi": set(),
    "freehand": {"ka-hand-naskh", "ka-hand-naskh-mob-fixed"},
    "display-arabic": {"thmanyah-serif-display"},
}

COMPILED_PATTERNS = {
    style: [re.compile(p, re.IGNORECASE) for p in pats]
    for style, pats in CANONICAL_PATTERNS.items()
}


def load_jsonl_map(path: Path) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    if not path.exists():
        return out
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            cid = obj.get("canonicalId")
            if cid:
                out[cid] = obj
    return out


def load_family_names(path: Path) -> Dict[str, str]:
    out: Dict[str, str] = {}
    if not path.exists():
        return out
    with gzip.open(path, "rt", encoding="utf-8") as f:
        cat = json.load(f)
    fonts = cat["fonts"] if isinstance(cat, dict) and "fonts" in cat else cat
    if isinstance(fonts, list):
        for row in fonts:
            cid = row.get("canonicalId") or row.get("id")
            if cid:
                out[cid] = row.get("family") or row.get("name") or cid
    elif isinstance(fonts, dict):
        for cid, row in fonts.items():
            out[cid] = row.get("family") or row.get("name") or cid
    return out


def is_canonical_match(style: str, cid: str, family: str) -> bool:
    if cid in STYLE_EXCLUDE_IDS.get(style, set()):
        return False
    norm_cid = cid.replace("-", " ").replace("_", " ")
    norm_fam = family.replace("_", " ")
    for rx in COMPILED_PATTERNS[style]:
        if rx.search(norm_fam) or rx.search(norm_cid):
            return True
    return False


def l2_normalize(x: np.ndarray) -> np.ndarray:
    n = np.linalg.norm(x, axis=-1, keepdims=True)
    return x / np.maximum(n, 1e-8)


def main() -> None:
    print("[u3-anchors] Loading metrics, VLM labels, catalog names, and DINOv2 embeddings...")
    with METRICS_PATH.open("r", encoding="utf-8") as f:
        metrics = json.load(f)
    with EMB_IDS_PATH.open("r", encoding="utf-8") as f:
        emb_meta = json.load(f)

    ids: List[str] = emb_meta["ids"]
    dim = int(emb_meta["dim"])
    dino_dim = int(emb_meta["dinov2Dim"])
    id_to_idx = {cid: i for i, cid in enumerate(ids)}

    v3_map = load_jsonl_map(VLM_V3_PATH)
    v2_map = load_jsonl_map(VLM_V2_PATH)
    family_map = load_family_names(CATALOG_PATH)

    # Filter to verified Arabic fonts with embeddings.
    ar_ids = sorted(
        cid for cid, m in metrics.items()
        if m.get("supportsArabic") is True and cid in id_to_idx
    )
    print(f"[u3-anchors] Verified Arabic fonts with DINOv2+SigLIP2 embeddings: {len(ar_ids)}")

    # Read DINOv2 slice [0:768] via memmap (read-only).
    mm = np.memmap(EMB_BIN_PATH, dtype=np.float16, mode="r", shape=(len(ids), dim))
    ar_indices = np.array([id_to_idx[cid] for cid in ar_ids], dtype=np.int64)
    dino_ar = np.asarray(mm[ar_indices, :dino_dim], dtype=np.float32)
    dino_ar = l2_normalize(dino_ar)
    ar_pos = {cid: i for i, cid in enumerate(ar_ids)}

    # Build candidate pools per style.
    # Each entry: dict(cid, family, style, source, priority, conf, canonical)
    pools: Dict[str, List[Dict[str, Any]]] = {s: [] for s in STYLES}

    for cid in ar_ids:
        fam = family_map.get(cid, cid)
        r3 = v3_map.get(cid, {})
        r2 = v2_map.get(cid, {})
        s3 = set(r3.get("arabicStyles") or [])
        s2 = set(r2.get("arabicStyles") or [])
        c3 = float(r3.get("confidence") or 0.0)
        c2 = float(r2.get("confidence") or 0.0)
        fallback3 = bool(r3.get("fallbackUsed"))

        for style in STYLES:
            if cid in STYLE_EXCLUDE_IDS.get(style, set()):
                continue
            canon = is_canonical_match(style, cid, fam)
            in_v3 = (style in s3) and (not fallback3) and (c3 >= 0.80)
            in_v2 = (style in s2) and (c2 >= 0.70)

            # Strict consensus rules per style
            if style in ("freehand", "display-arabic"):
                # Require VLM agreement so random display/serif names never slip in.
                if canon and in_v3 and in_v2:
                    source, priority, conf = "canonical+vlm7b+vlm3b", 5, max(c3, 0.94)
                elif canon and in_v3:
                    source, priority, conf = "canonical+vlm7b", 4, c3
                elif canon and in_v2:
                    source, priority, conf = "canonical+vlm3b", 3, round(max(c2, 0.80), 3)
                elif in_v3 and in_v2:
                    source, priority, conf = "vlm7b+vlm3b", 2, c3
                else:
                    continue
            else:
                if canon and in_v3 and in_v2:
                    source, priority, conf = "canonical+vlm7b+vlm3b", 5, max(c3, 0.95)
                elif canon and in_v3:
                    source, priority, conf = "canonical+vlm7b", 4, c3
                elif canon and (
                    style in ("maghribi", "thuluth", "kufi", "ruqah", "diwani", "nastaliq")
                    or (style == "modern-sans" and c3 >= 0.80 and "modern-sans" in s3)
                    or (style == "naskh" and in_v2)
                ):
                    source, priority, conf = "canonical", 3, round(0.88 if in_v2 else 0.82, 3)
                elif in_v3 and in_v2 and style not in ("modern-sans",):
                    source, priority, conf = "vlm7b+vlm3b", 2, c3
                else:
                    continue

            pools[style].append({
                "cid": cid,
                "family": fam,
                "style": style,
                "source": source,
                "priority": priority,
                "confidence": round(min(0.99, conf), 3),
                "canonical": canon,
            })

    # DINOv2 medoid consistency check + conflict resolution (if a font matched 2 styles, highest priority wins).
    assigned: Dict[str, Dict[str, Any]] = {}
    counts: Dict[str, int] = {s: 0 for s in STYLES}
    style_summary: Dict[str, Any] = {}

    # Process rarest styles first so canonical rare fonts aren't stolen by modern-sans/naskh.
    process_order = [
        "maghribi",
        "thuluth",
        "ruqah",
        "kufi",
        "nastaliq",
        "diwani",
        "freehand",
        "display-arabic",
        "naskh",
        "modern-sans",
    ]

    for style in process_order:
        cands = [c for c in pools[style] if c["cid"] not in assigned]
        if not cands:
            style_summary[style] = {"candidates": 0, "accepted": 0, "rejectedOutliers": 0, "medoidMinSim": None}
            continue

        # Compute seed centroid from highest-priority canonical anchors (or all if <2 canonical).
        canon_seeds = [c for c in cands if c["canonical"] and c["priority"] >= 3]
        seed_pool = canon_seeds if len(canon_seeds) >= 2 else cands
        seed_vecs = np.stack([dino_ar[ar_pos[c["cid"]]] for c in seed_pool], axis=0)
        centroid = l2_normalize(seed_vecs.mean(axis=0))

        # Score cosine similarity to the style centroid.
        for c in cands:
            sim = float(np.dot(dino_ar[ar_pos[c["cid"]]], centroid))
            c["dinoSim"] = round(sim, 4)

        sims = np.array([c["dinoSim"] for c in cands], dtype=np.float32)
        med_sim = float(np.median(sims))

        # Reject extreme outliers while keeping genuine small/rare seed pools intact.
        rejected = 0
        kept: List[Dict[str, Any]] = []
        if len(cands) <= 2:
            kept = cands
            cutoff = 0.0
        else:
            cutoff = max(0.45, med_sim - 0.18) if len(cands) >= 6 else 0.45
            for c in cands:
                # Never drop a verified canonical+vlm7b+vlm3b anchor unless completely broken (<0.35).
                if c["priority"] == 5 and c["dinoSim"] >= 0.35:
                    kept.append(c)
                elif c["dinoSim"] >= cutoff:
                    kept.append(c)
                else:
                    rejected += 1

        # Rank: priority desc, confidence desc, dinoSim desc.
        kept.sort(key=lambda c: (c["priority"], c["confidence"], c["dinoSim"]), reverse=True)

        # Select up to MAX_PER_STYLE, preferring distinct root prefixes when > MAX_PER_STYLE exist.
        selected: List[Dict[str, Any]] = []
        if len(kept) <= MAX_PER_STYLE:
            selected = kept
        else:
            seen_roots: Set[str] = set()
            overflow: List[Dict[str, Any]] = []
            for c in kept:
                root = c["cid"].split("-")[0]
                if root not in seen_roots and len(selected) < MAX_PER_STYLE:
                    selected.append(c)
                    seen_roots.add(root)
                else:
                    overflow.append(c)
            for c in overflow:
                if len(selected) >= MAX_PER_STYLE:
                    break
                selected.append(c)

        for c in selected:
            assigned[c["cid"]] = {
                "arabicStyle": style,
                "source": c["source"],
                "confidence": c["confidence"],
                "dinoSim": c["dinoSim"],
                "family": c["family"],
            }
            counts[style] += 1

        style_summary[style] = {
            "candidates": len(cands),
            "accepted": len(selected),
            "rejectedOutliers": rejected,
            "medoidMedianSim": round(med_sim, 4),
            "cutoff": round(cutoff, 4),
        }

    # Build deterministic, clean JSON output.
    ordered_anchors = {k: assigned[k] for k in sorted(assigned.keys())}
    payload = {
        "version": "u3_v1",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "styles": STYLES,
        "counts": counts,
        "total": len(ordered_anchors),
        "diagnostics": style_summary,
        "anchors": ordered_anchors,
    }

    tmp_path = OUT_PATH.with_suffix(".json.tmp")
    with tmp_path.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp_path, OUT_PATH)

    print(f"\n[u3-anchors] Wrote {OUT_PATH} ({len(ordered_anchors)} total anchors)")
    for s in STYLES:
        diag = style_summary[s]
        examples = [v["family"] for v in ordered_anchors.values() if v["arabicStyle"] == s][:5]
        print(
            f"  {s:15s}: {counts[s]:2d} "
            f"(cands={diag['candidates']}, rejected={diag['rejectedOutliers']}, "
            f"cutoff={diag['cutoff']}) | e.g. {', '.join(examples)}"
        )


if __name__ == "__main__":
    main()
