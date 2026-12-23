#!/usr/bin/env python3
"""
Phase U1 — Streaming Vision Embedder (DINOv2-base + SigLIP2-SO400M-384, bf16)
           & Multi-Prompt Zero-Shot Scorer for all 24 Tags + 9 Categories.

Produces:
  - FP16 vision embeddings [N, 1920] = [dinov2_768 (L2-norm), siglip2_1152 (L2-norm)]
    stored as raw float16 binary (.bin) + companion _ids.json
  - SigLIP2 multi-prompt zero-shot cosine scores for all 24 tags & 9 categories (.json)
  - Optional interactive HTML audit sheet (docs/metadata/review_u1_siglip2.html)

Safety:
  - Defaults to local_files_only=True so HF weights are NEVER downloaded unless
    --allow-download is explicitly passed.
  - Supports both one-shot --manifest mode and persistent --worker JSON-lines mode
    (so full 61.4k streaming chunks load the models onto CUDA only ONCE).
"""
import argparse
from datetime import datetime, timezone
from html import escape as esc_html
import json
import math
import os
import sys
import time

import numpy as np
from PIL import Image

DINOV2_ID = "facebook/dinov2-base"
SIGLIP2_ID = "google/siglip2-so400m-patch14-384"
DINOV2_DIM = 768
SIGLIP2_DIM = 1152
TOTAL_DIM = DINOV2_DIM + SIGLIP2_DIM  # 1920

ALLOWED_CATEGORIES = [
    "Sans Serif", "Serif", "Slab Serif", "Display", "Script",
    "Handwritten", "Monospace", "Blackletter", "Symbol & Icon",
]

ALLOWED_TAGS = [
    "Body & Editorial", "Logo & Branding", "Headline & Poster", "UI & Minimal",
    "Luxury & Elegant", "Formal & Traditional", "Playful & Kids", "Rounded & Soft",
    "Retro & Vintage", "Tech & Futuristic", "Handcrafted & Organic", "Condensed & Compact",
    "Art Deco", "Brush & Marker", "Signature & Wedding", "Comic & Bubble",
    "Graffiti & Street", "Grunge & Distressed", "Horror & Dark", "Inline & Shaded",
    "Sports & College", "Western & Slab", "Decorative & Fantasy", "Typewriter & Code",
]

# Multi-prompt zero-shot ensembles (4 concrete visual typography specimen prompts each)
TAG_PROMPTS = {
    "Body & Editorial": [
        "classic book editorial reading typeface specimen with refined readable serif or humanist text proportions",
        "newspaper magazine long-form body text font specimen with balanced open counters and subtle contrast",
        "literary book publishing typography specimen with legible classic text letterforms",
        "traditional editorial text typeface designed for comfortable paragraph reading",
    ],
    "Logo & Branding": [
        "distinctive modern brand identity wordmark typeface specimen with clean polished geometric letterforms",
        "contemporary corporate branding and logo design font specimen with sharp memorable proportions",
        "sleek designer brand logotype typography with confident balanced strokes",
        "clean bespoke advertising and packaging branding font specimen",
    ],
    "Headline & Poster": [
        "bold heavy impactful headline and poster display typeface specimen with thick commanding strokes",
        "loud eye-catching advertising poster title font with massive dense black weight",
        "dramatic billboard display typography specimen made for large bold headlines",
        "ultra bold poster title lettering specimen with high visual impact",
    ],
    "UI & Minimal": [
        "clean minimalist sans serif user interface typeface specimen with uniform geometric or grotesque strokes",
        "modern digital app screen interface font with crisp neutral legibility and open apertures",
        "swiss minimalist neutral sans serif typography specimen with pure uncluttered letterforms",
        "simple clean contemporary web and mobile UI sans serif font specimen",
    ],
    "Luxury & Elegant": [
        "high-contrast luxury fashion magazine didone serif typeface specimen with razor thin hairlines and graceful curves",
        "refined upscale jewelry and perfume editorial typography with dramatic thick-thin stroke contrast",
        "sophisticated haute couture elegant display font with slender tall aristocratic proportions",
        "classy timeless luxury editorial lettering specimen with delicate serifs and refined poise",
    ],
    "Formal & Traditional": [
        "formal traditional classical serif or calligraphic typeface specimen with dignified historical proportions",
        "serious academic ceremonial institutional typography with timeless classical structure",
        "traditional classical book and diploma font specimen with conservative stately letterforms",
        "formal heritage classical calligraphy or old-style serif typeface specimen",
    ],
    "Playful & Kids": [
        "cheerful playful children storybook typeface specimen with bouncy quirky friendly letterforms",
        "fun whimsical kids toy packaging font with irregular joyful shapes and lively rhythm",
        "cute lighthearted elementary school and children book typography specimen",
        "happy energetic playful display font with bouncy upbeat letters",
    ],
    "Rounded & Soft": [
        "soft bubbly rounded letters with completely circular ball-end terminals and pillowy friendly curves",
        "cute chubby rounded lettering with smooth semicircular stroke ends and no sharp corners anywhere",
        "warm plump marshmallow rounded typography with soft bulbous curved letter endings",
        "friendly kid-safe rounded display lettering with thick smooth oval curves and rounded tips",
    ],
    "Retro & Vintage": [
        "nostalgic retro 1960s 1970s vintage signage typeface specimen with groovy flared or classic old-school curves",
        "vintage mid-century diner poster and vinyl record cover typography specimen",
        "old-fashioned antique nostalgic display lettering with classic retro proportions and warmth",
        "throwback 70s 80s retro advertising font specimen with nostalgic vintage character",
    ],
    "Tech & Futuristic": [
        "futuristic sci-fi cyberpunk digital typeface specimen with angular geometric cuts and squared techno shapes",
        "high-tech aerospace robotics and video game HUD display font with sharp modular geometry",
        "digital pixel cyberpunk and modern technology logo typography specimen",
        "sleek sci-fi space age futuristic lettering with sharp notched electronic strokes",
    ],
    "Handcrafted & Organic": [
        "natural organic hand-lettered craft typeface specimen with warm imperfect handmade pen strokes",
        "artisanal chalkboard coffee shop handwritten font with authentic human texture and slight irregularity",
        "organic hand-drawn indie craft typography specimen with raw natural lettering charm",
        "imperfect warm artisanal handmade script and print lettering font specimen",
    ],
    "Condensed & Compact": [
        "extremely narrow tall condensed skinny letters squeezed tightly together horizontally",
        "ultra compressed vertical skyscraper narrow poster lettering with tiny horizontal letter width",
        "tall skinny elongated narrow headline lettering packed tightly side by side",
        "very narrow condensed tall vertical alphabet with compressed tight letter proportions",
    ],
    "Art Deco": [
        "1920s art deco geometric display typeface specimen with tall stepped architectural lines and gatsby glamour",
        "roaring twenties art deco luxury poster lettering with symmetrical angular deco geometry and low crossbars",
        "vintage art deco theater marquee font specimen with stylized geometric capitals and double deco lines",
        "classic art deco ornamental geometric typography with sharp triangular chevrons and stepped strokes",
    ],
    "Brush & Marker": [
        "expressive wet ink brush and felt marker lettering typeface specimen with rough dry bristle strokes",
        "dynamic hand-painted calligraphy brush script font with visible textured ink brush sweeps",
        "bold thick felt-tip marker hand lettering typography with energetic painted strokes",
        "artistic dry-brush painted display font specimen with raw textured brush edges",
    ],
    "Signature & Wedding": [
        "delicate thin flowing cursive signature script typeface specimen for luxury wedding invitations",
        "graceful handwritten personal autograph calligraphy font with slender looping connected strokes",
        "romantic wedding stationery script typography with airy fine slanted cursive swashes",
        "elegant fine-line handwritten signature calligraphy font specimen with flowing ascenders",
    ],
    "Comic & Bubble": [
        "cartoon comic book bubble typeface specimen with chunky inflated puffy rounded lettering",
        "superhero comic strip speech balloon lettering font with bouncy bold cartoon shapes",
        "puffy balloon bubble graffiti-free cartoon display font specimen for comics and animation",
        "energetic comic book cover title typography with chubby exaggerated playful cartoon letters",
    ],
    "Graffiti & Street": [
        "urban street art spray paint graffiti tag typeface specimen with wildstyle angular drips and flares",
        "hip-hop street graffiti throw-up bubble and sharp tag lettering with aggressive urban energy",
        "streetwear graffiti marker tag typography specimen with edgy overlapping urban strokes",
        "subway wall spray-painted graffiti mural lettering font with sharp rebellious street flares",
    ],
    "Grunge & Distressed": [
        "grunge distressed weathered typeface specimen with rough scratched eroded ink speckles and decay",
        "worn battered vintage letterpress stamp font with noisy rough eroded texture and broken edges",
        "punk rock grunge destroyed display lettering with gritty worn scratches and distressed holes",
        "rough weathered distressed stencil or eroded grunge font specimen with grainy damaged strokes",
    ],
    "Horror & Dark": [
        "scary horror halloween typeface specimen with dripping blood jagged spooky eerie lettering",
        "creepy monster movie poster display font with sharp jagged cracked terrifying strokes",
        "sinister dark gothic horror title typography with thorny spooky ragged scratches",
        "eerie haunted house nightmare font specimen with dripping melting or jagged scary letters",
    ],
    "Inline & Shaded": [
        "hollow inline outlined typeface specimen with double-line white interior stripe and 3d drop shadow",
        "3d extruded shaded display font with engraved inline contour and bold cast shadow effect",
        "outlined hollow open-face letters typography with layered decorative inner stripe and shadow",
        "vintage shaded bevel and inline outline lettering font specimen with dimensional depth",
    ],
    "Sports & College": [
        "athletic varsity college jersey block slab typeface specimen with octagonal chamfered collegiate letters",
        "university letterman jacket and sports scoreboard typography with bold squared athletic corners",
        "american football baseball varsity team display font with heavy chamfered block slab serifs",
        "collegiate stadium sports jersey lettering specimen with strong angular block geometry",
    ],
    "Western & Slab": [
        "old west cowboy wanted poster tuscan slab serif typeface with spiked central mid-stem spurs",
        "vintage wild west saloon rodeo woodtype slab serif font with heavy bracketed ornamental spurs",
        "western frontier circus woodblock slab serif typography with forked tuscan terminals",
        "cowboy ranch country western display font specimen with thick spurred decorative slabs",
    ],
    "Decorative & Fantasy": [
        "ornate medieval fantasy decorative typeface specimen with elaborate baroque flourishes curls and filigree",
        "fairy tale magical storybook display font with intricate decorative curls and ornate embellishments",
        "highly ornamental patterned fantasy lettering typography with whimsical stylized swashes and detail",
        "elaborate enchanted fantasy gothic or ornamental display font specimen with rich decorative flourishes",
    ],
    "Typewriter & Code": [
        "fixed-width monospaced programming code and mechanical typewriter typeface specimen",
        "vintage mechanical courier typewriter font with uniform equal character spacing and slab terminals",
        "developer terminal coding monospace font specimen with identical character widths and clean punctuation",
        "technical tabular monospace typeface where every letter i and m occupies the exact same horizontal width",
    ],
}

CATEGORY_PROMPTS = {
    "Sans Serif": [
        "clean sans serif typeface specimen with no serifs at stroke endings",
        "modern geometric humanist or grotesque sans serif font specimen",
        "smooth straight-ended sans serif typography without decorative feet",
        "contemporary clean sans serif alphabet and numbers specimen",
    ],
    "Serif": [
        "classic serif typeface specimen with refined tapered serifs and feet on letter terminals",
        "traditional book editorial old-style transitional or didone serif font specimen",
        "elegant serif typography with sculpted bracketed or hairline serifs",
        "classical serif lettering specimen with clear stroke contrast and terminal serifs",
    ],
    "Slab Serif": [
        "thick blocky slab serif typeface specimen with heavy rectangular unbracketed squared serifs",
        "egyptian woodtype heavy slab serif font with bold geometric block feet",
        "sturdy clarendon or mechanical slab serif typography with chunky horizontal bar serifs",
        "bold slab serif lettering specimen with thick rectangular terminal blocks",
    ],
    "Display": [
        "stylized ornamental creative display title typeface specimen designed for large headlines and posters",
        "expressive novelty decorative or experimental display lettering font specimen",
        "bold stylized graphic poster display typography with unusual artistic letterforms",
        "artistic headline display font specimen not meant for small body paragraphs",
    ],
    "Script": [
        "flowing connected cursive calligraphic script typeface specimen with slanted joining strokes",
        "formal or brush calligraphy script font with graceful swashes and continuous connected letters",
        "elegant cursive script lettering typography imitating pointed nib or brush pen calligraphy",
        "connected flowing cursive script font specimen with decorative loops and flourishes",
    ],
    "Handwritten": [
        "casual informal handwritten print typeface specimen written with a pen pencil or marker",
        "natural personal handwriting font with irregular human letterforms and organic spacing",
        "hand-printed notebook doodle or chalkboard handwritten typography specimen",
        "authentic casual hand-drawn lettering font specimen without formal calligraphy polish",
    ],
    "Monospace": [
        "fixed-width monospaced coding and typewriter typeface specimen with identical advance width for every character",
        "programming terminal monospace font where narrow letters like i and wide letters like m align in strict columns",
        "mechanical typewriter courier monospace typography with uniform fixed character grid",
        "tabular fixed-pitch developer code monospace font specimen",
    ],
    "Blackletter": [
        "old english blackletter fraktur gothic calligraphy with dense broken angular vertical strokes",
        "medieval german fraktur blackletter script with sharp spiky diamond serifs and heavy fractured arches",
        "historic textura blackletter gothic book hand with steep jagged calligraphic strokes",
        "dark medieval blackletter fraktur alphabet with thick fractured vertical stems and pointed terminals",
    ],
    "Symbol & Icon": [
        "pictorial dingbat icons, cartoons, hearts, stars, silhouettes, and graphic drawings instead of text",
        "non-letter symbol pictograms, floral ornaments, emojis, and vector icon shapes with no readable words",
        "picture dingbats and decorative graphic illustrations, borders, badges, and icon silhouettes",
        "collection of little black icon drawings, symbols, pictograms, and ornament graphics instead of an alphabet",
    ],
}


def pad_to_square_white(img: Image.Image) -> Image.Image:
    """Composites RGBA onto white and letterbox-pads to a centered white square (preserves aspect ratio & all glyphs)."""
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        bg.alpha_composite(rgba)
        rgb = bg.convert("RGB")
    else:
        rgb = img.convert("RGB")
    w, h = rgb.size
    if w == h:
        return rgb
    side = max(w, h)
    canvas = Image.new("RGB", (side, side), (255, 255, 255))
    canvas.paste(rgb, ((side - w) // 2, (side - h) // 2))
    return canvas


def extract_pooled_tensor(out):
    """Transformers 4.x/5.x safe extractor for pooled feature tensor."""
    import torch

    if isinstance(out, torch.Tensor):
        return out
    if hasattr(out, "pooler_output") and out.pooler_output is not None:
        return out.pooler_output
    if hasattr(out, "last_hidden_state") and out.last_hidden_state is not None:
        return out.last_hidden_state[:, 0]
    if isinstance(out, (tuple, list)) and len(out) > 0:
        return out[1] if len(out) > 1 and isinstance(out[1], torch.Tensor) else out[0]
    raise TypeError(f"Unsupported model output type: {type(out)}")


def atomic_write_json(path_str: str, obj):
    os.makedirs(os.path.dirname(os.path.abspath(path_str)), exist_ok=True)
    tmp = path_str + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False)
    os.replace(tmp, path_str)


class VisionStore:
    """Crash-safe resumable storage for FP16 [N, 1920] embeddings + SigLIP2 scores."""

    def __init__(self, bin_path: str, ids_path: str, scores_path: str):
        self.bin_path = bin_path
        self.ids_path = ids_path
        self.scores_path = scores_path
        self.ids = []
        self.id_set = set()
        self.scores = {}
        self.meta = {}

        os.makedirs(os.path.dirname(os.path.abspath(bin_path)), exist_ok=True)
        os.makedirs(os.path.dirname(os.path.abspath(ids_path)), exist_ok=True)
        os.makedirs(os.path.dirname(os.path.abspath(scores_path)), exist_ok=True)

        if os.path.isfile(ids_path) and os.path.isfile(bin_path):
            with open(ids_path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            self.ids = list(raw.get("ids", []))
            self.id_set = set(self.ids)
            expected_bytes = len(self.ids) * TOTAL_DIM * 2
            actual_bytes = os.path.getsize(bin_path)
            if actual_bytes > expected_bytes:
                # Truncate any partial trailing write from an interrupted run
                with open(bin_path, "r+b") as bf:
                    bf.truncate(expected_bytes)
            elif actual_bytes < expected_bytes:
                valid_n = actual_bytes // (TOTAL_DIM * 2)
                self.ids = self.ids[:valid_n]
                self.id_set = set(self.ids)
                with open(bin_path, "r+b") as bf:
                    bf.truncate(valid_n * TOTAL_DIM * 2)

        if os.path.isfile(scores_path):
            try:
                with open(scores_path, "r", encoding="utf-8") as f:
                    sraw = json.load(f)
                self.scores = sraw.get("scores", {})
                self.meta = sraw.get("meta", {})
            except Exception:
                self.scores = {}

    def append(self, new_ids, emb_fp16: np.ndarray, tag_scores: np.ndarray, cat_scores: np.ndarray, extra_meta=None):
        assert emb_fp16.dtype == np.float16 and emb_fp16.shape == (len(new_ids), TOTAL_DIM)
        if not new_ids:
            return
        with open(self.bin_path, "ab") as bf:
            bf.write(emb_fp16.tobytes(order="C"))
            bf.flush()
            os.fsync(bf.fileno())

        for i, cid in enumerate(new_ids):
            self.ids.append(cid)
            self.id_set.add(cid)
            self.scores[cid] = {
                "t": [round(float(x), 5) for x in tag_scores[i]],
                "c": [round(float(x), 5) for x in cat_scores[i]],
            }

        if extra_meta:
            self.meta.update(extra_meta)

        atomic_write_json(
            self.ids_path,
            {
                "version": "u1_v3",
                "dim": TOTAL_DIM,
                "dinov2Dim": DINOV2_DIM,
                "siglip2Dim": SIGLIP2_DIM,
                "dtype": "float16",
                "models": [DINOV2_ID, SIGLIP2_ID],
                "count": len(self.ids),
                "updatedAt": datetime.now(timezone.utc).isoformat(),
                "ids": self.ids,
            },
        )
        atomic_write_json(
            self.scores_path,
            {
                "version": "u1_v3",
                "model": SIGLIP2_ID,
                "tags": ALLOWED_TAGS,
                "categories": ALLOWED_CATEGORIES,
                "count": len(self.scores),
                "updatedAt": datetime.now(timezone.utc).isoformat(),
                "meta": self.meta,
                "scores": self.scores,
            },
        )


class DualVisionEmbedder:
    """Loads DINOv2-base + SigLIP2-SO400M-384 in bf16 on CUDA and computes embeddings + zero-shot scores."""

    def __init__(self, allow_download=False, batch_size=32, device="cuda"):
        import torch
        import torch.nn.functional as F
        from transformers import AutoImageProcessor, AutoModel, AutoProcessor

        self.torch = torch
        self.F = F
        self.batch_size = max(1, int(batch_size))
        self.device = device if (device == "cuda" and torch.cuda.is_available()) else "cpu"
        self.dtype = torch.bfloat16 if self.device == "cuda" else torch.float32
        local_only = not allow_download

        if self.device == "cuda":
            torch.cuda.reset_peak_memory_stats()

        t0 = time.perf_counter()
        print(
            f"[u1-vision] Loading {DINOV2_ID} + {SIGLIP2_ID} on {self.device} ({self.dtype}, local_files_only={local_only})...",
            file=sys.stderr,
            flush=True,
        )

        self.dino_proc = AutoImageProcessor.from_pretrained(DINOV2_ID, local_files_only=local_only)
        self.dino_model = AutoModel.from_pretrained(
            DINOV2_ID,
            dtype=self.dtype,
            local_files_only=local_only,
        ).to(self.device)
        self.dino_model.eval()

        self.siglip_proc = AutoProcessor.from_pretrained(SIGLIP2_ID, local_files_only=local_only)
        self.siglip_model = AutoModel.from_pretrained(
            SIGLIP2_ID,
            dtype=self.dtype,
            local_files_only=local_only,
        ).to(self.device)
        self.siglip_model.eval()

        self.load_sec = time.perf_counter() - t0
        self.logit_scale = None
        self.logit_bias = None
        if hasattr(self.siglip_model, "logit_scale") and self.siglip_model.logit_scale is not None:
            self.logit_scale = float(self.siglip_model.logit_scale.detach().float().exp().item())
        if hasattr(self.siglip_model, "logit_bias") and self.siglip_model.logit_bias is not None:
            self.logit_bias = float(self.siglip_model.logit_bias.detach().float().item())

        # Precompute multi-prompt L2-normalized SigLIP2 text prototypes
        self.tag_protos = self._build_text_prototypes(ALLOWED_TAGS, TAG_PROMPTS)
        self.cat_protos = self._build_text_prototypes(ALLOWED_CATEGORIES, CATEGORY_PROMPTS)

        vram_gb = (torch.cuda.memory_allocated() / (1024 ** 3)) if self.device == "cuda" else 0.0
        print(
            f"[u1-vision] Ready in {self.load_sec:.1f}s | VRAM allocated={vram_gb:.2f} GB | logit_scale={self.logit_scale} | logit_bias={self.logit_bias}",
            file=sys.stderr,
            flush=True,
        )

    def _encode_texts(self, prompts):
        torch = self.torch
        F = self.F
        tokenizer = getattr(self.siglip_proc, "tokenizer", self.siglip_proc)
        inputs = tokenizer(
            prompts,
            padding="max_length",
            max_length=64,
            truncation=True,
            return_tensors="pt",
        )
        inputs = {k: v.to(self.device) for k, v in inputs.items()}
        with torch.inference_mode():
            out = self.siglip_model.get_text_features(**inputs)
            feats = extract_pooled_tensor(out).float()
            feats = F.normalize(feats, p=2, dim=-1)
        return feats

    def _build_text_prototypes(self, ordered_labels, prompts_dict):
        F = self.F
        torch = self.torch
        protos = []
        for label in ordered_labels:
            plist = prompts_dict[label]
            embs = self._encode_texts(plist)  # [P, 1152]
            avg = F.normalize(embs.mean(dim=0, keepdim=True), p=2, dim=-1)
            protos.append(avg)
        return torch.cat(protos, dim=0)  # [L, 1152] float32 on device

    def embed_items(self, items):
        """
        items: list of dicts with {"canonicalId": ..., "absSpecimenPath": ...}
        Returns: (ok_ids, emb_fp16[M, 1920], tag_scores[M, 24], cat_scores[M, 9], failed_ids)
        """
        torch = self.torch
        F = self.F
        ok_ids = []
        failed_ids = []
        emb_chunks = []
        tag_chunks = []
        cat_chunks = []

        # Load & square-pad PIL images in mini-batches so memory stays bounded
        bs = self.batch_size
        for start in range(0, len(items), bs):
            batch_items = items[start : start + bs]
            imgs = []
            batch_ids = []
            for it in batch_items:
                cid = it["canonicalId"]
                img_path = it.get("absSpecimenPath") or it.get("specimenPath") or ""
                if not img_path or not os.path.isfile(img_path):
                    failed_ids.append(cid)
                    continue
                try:
                    with Image.open(img_path) as im:
                        imgs.append(pad_to_square_white(im))
                        batch_ids.append(cid)
                except Exception:
                    failed_ids.append(cid)

            if not imgs:
                continue

            # DINOv2-base forward (square images -> exact 224x224 without cropping)
            dino_inputs = self.dino_proc(
                images=imgs,
                do_center_crop=False,
                size={"height": 224, "width": 224},
                return_tensors="pt",
            )
            dino_inputs = {
                k: v.to(self.device, dtype=self.dtype) if v.is_floating_point() else v.to(self.device)
                for k, v in dino_inputs.items()
            }

            # SigLIP2-SO400M-384 forward
            sig_inputs = self.siglip_proc(images=imgs, return_tensors="pt")
            sig_inputs = {
                k: v.to(self.device, dtype=self.dtype) if v.is_floating_point() else v.to(self.device)
                for k, v in sig_inputs.items()
            }

            with torch.inference_mode():
                dino_out = self.dino_model(**dino_inputs)
                dino_feat = extract_pooled_tensor(dino_out).float()
                dino_norm = F.normalize(dino_feat, p=2, dim=-1)  # [B, 768]

                sig_out = self.siglip_model.get_image_features(**sig_inputs)
                sig_feat = extract_pooled_tensor(sig_out).float()
                sig_norm = F.normalize(sig_feat, p=2, dim=-1)  # [B, 1152]

                # Cosine similarities against text prototypes
                t_sim = sig_norm @ self.tag_protos.T  # [B, 24]
                c_sim = sig_norm @ self.cat_protos.T  # [B, 9]

                fused = torch.cat([dino_norm, sig_norm], dim=-1).to(torch.float16).cpu().numpy()

            ok_ids.extend(batch_ids)
            emb_chunks.append(fused)
            tag_chunks.append(t_sim.cpu().numpy())
            cat_chunks.append(c_sim.cpu().numpy())

        if not ok_ids:
            return [], np.zeros((0, TOTAL_DIM), dtype=np.float16), np.zeros((0, len(ALLOWED_TAGS))), np.zeros((0, len(ALLOWED_CATEGORIES))), failed_ids

        return (
            ok_ids,
            np.concatenate(emb_chunks, axis=0),
            np.concatenate(tag_chunks, axis=0),
            np.concatenate(cat_chunks, axis=0),
            failed_ids,
        )

    def peak_vram_gb(self) -> float:
        if self.device != "cuda":
            return 0.0
        return float(self.torch.cuda.max_memory_allocated() / (1024 ** 3))


def generate_review_html(
    review_html_path: str,
    manifest: list,
    scores_obj: dict,
    patch_obj: dict,
    stats: dict,
    root_dir: str,
):
    """Generates docs/metadata/review_u1_siglip2.html with Top-15 per tag for ALL 24 tags + Mono/Symbol audit."""
    out_dir = os.path.dirname(os.path.abspath(review_html_path))
    os.makedirs(out_dir, exist_ok=True)

    scores_map = scores_obj.get("scores", {})
    tags = scores_obj.get("tags", ALLOWED_TAGS)
    cats = scores_obj.get("categories", ALLOWED_CATEGORIES)
    logit_scale = scores_obj.get("meta", {}).get("logitScale")
    logit_bias = scores_obj.get("meta", {}).get("logitBias")

    by_cid = {m["canonicalId"]: m for m in manifest}
    scored_cids = [m["canonicalId"] for m in manifest if m["canonicalId"] in scores_map]

    def rel_img(cid: str) -> str:
        rec = by_cid.get(cid, {})
        abs_p = rec.get("absSpecimenPath") or ""
        if not abs_p:
            sp = rec.get("specimenPath") or ""
            abs_p = os.path.join(root_dir, sp) if sp else ""
        if abs_p and os.path.isfile(abs_p):
            return os.path.relpath(abs_p, out_dir).replace("\\", "/")
        return ""

    def sig_prob(cos_val: float):
        if logit_scale is None or logit_bias is None:
            return None
        z = cos_val * float(logit_scale) + float(logit_bias)
        z = max(-30.0, min(30.0, z))
        return 1.0 / (1.0 + math.exp(-z))

    # Build z-score normalization per tag and category across pilot for diagnostic clarity
    tag_mat = np.array([scores_map[cid]["t"] for cid in scored_cids], dtype=np.float32) if scored_cids else np.zeros((0, len(tags)))
    tag_mean = tag_mat.mean(axis=0) if len(scored_cids) else np.zeros(len(tags))
    tag_std = np.maximum(tag_mat.std(axis=0), 1e-6) if len(scored_cids) else np.ones(len(tags))
    cat_mat = np.array([scores_map[cid]["c"] for cid in scored_cids], dtype=np.float32) if scored_cids else np.zeros((0, len(cats)))
    cat_mean = cat_mat.mean(axis=0) if len(scored_cids) else np.zeros(len(cats))
    cat_std = np.maximum(cat_mat.std(axis=0), 1e-6) if len(scored_cids) else np.ones(len(cats))

    # Monospace & Symbol audit sets
    mono_detected = []
    sym_detected = []
    mono_missed = []
    sym_missed = []
    for m in manifest:
        cid = m["canonicalId"]
        pr = patch_obj.get(cid, {})
        bucket = m.get("pilotBucket", "")
        if pr.get("isMonospace"):
            mono_detected.append((m, pr))
        elif bucket == "known_mono":
            mono_missed.append((m, pr))
        if pr.get("isSymbolOrIcon"):
            sym_detected.append((m, pr))
        elif bucket == "known_symbol":
            sym_missed.append((m, pr))

    # HTML builders
    def card_html(cid: str, badge_text: str, sub_lines: list) -> str:
        m = by_cid.get(cid, {})
        fam = esc_html(m.get("family") or cid)
        img_src = rel_img(cid)
        bucket = esc_html(m.get("pilotBucket") or "")
        legacy_cats = esc_html(", ".join(m.get("legacyCategories") or []))
        img_tag = (
            f'<img src="{esc_html(img_src)}" alt="{fam}" loading="lazy" />'
            if img_src
            else '<div class="no-img">No PNG</div>'
        )
        subs = "".join(f'<div class="sub">{esc_html(s)}</div>' for s in sub_lines if s)
        return (
            f'<div class="card">'
            f'  <div class="img-wrap">{img_tag}</div>'
            f'  <div class="meta">'
            f'    <div class="row"><strong title="{esc_html(cid)}">{fam}</strong><span class="badge">{esc_html(badge_text)}</span></div>'
            f'    <div class="sub muted">{bucket} · {legacy_cats}</div>'
            f'    {subs}'
            f'  </div>'
            f'</div>'
        )

    # 24 Tag sections
    tag_nav_links = []
    tag_sections = []
    for ti, tag in enumerate(tags):
        anchor = f"tag-{ti}"
        tag_nav_links.append(f'<a href="#{anchor}">{esc_html(tag)}</a>')
        ranked = sorted(scored_cids, key=lambda c: scores_map[c]["t"][ti], reverse=True)[:15]
        cards = []
        for rank_idx, cid in enumerate(ranked, start=1):
            cos_v = scores_map[cid]["t"][ti]
            z_v = (cos_v - float(tag_mean[ti])) / float(tag_std[ti])
            p_v = sig_prob(cos_v)
            p_str = f" · p={p_v*100:.1f}%" if p_v is not None else ""
            # Also show top-2 tags for this font
            all_t = scores_map[cid]["t"]
            top2_idx = sorted(range(len(tags)), key=lambda j: all_t[j], reverse=True)[:2]
            top2_str = "Top tags: " + ", ".join(f"{tags[j]} ({all_t[j]:.3f})" for j in top2_idx)
            cards.append(card_html(cid, f"#{rank_idx} · {cos_v:.4f}", [f"z={z_v:+.2f}{p_str}", top2_str]))
        tag_sections.append(
            f'<section id="{anchor}" class="tag-sec">'
            f'  <h2>{ti+1}. {esc_html(tag)} <span class="sec-sub">(Top 15 / {len(scored_cids)} · mean={tag_mean[ti]:.4f}, max={tag_mat[:, ti].max() if len(scored_cids) else 0:.4f})</span></h2>'
            f'  <div class="grid">{"".join(cards)}</div>'
            f'</section>'
        )

    # 9 Category sections
    cat_sections = []
    for ci, cat in enumerate(cats):
        ranked = sorted(scored_cids, key=lambda c: scores_map[c]["c"][ci], reverse=True)[:10]
        cards = []
        for rank_idx, cid in enumerate(ranked, start=1):
            cos_v = scores_map[cid]["c"][ci]
            z_v = (cos_v - float(cat_mean[ci])) / float(cat_std[ci])
            cards.append(card_html(cid, f"#{rank_idx} · {cos_v:.4f}", [f"z={z_v:+.2f}"]))
        cat_sections.append(
            f'<section id="cat-{ci}" class="tag-sec">'
            f'  <h3>Category: {esc_html(cat)} <span class="sec-sub">(Top 10 · mean={cat_mean[ci]:.4f}, max={cat_mat[:, ci].max() if len(scored_cids) else 0:.4f})</span></h3>'
            f'  <div class="grid">{"".join(cards)}</div>'
            f'</section>'
        )

    # Mono & Symbol cards
    mono_cards = [
        card_html(
            m["canonicalId"],
            f"MONO · CV={pr.get('advWidthCv')}",
            [f"fixedPitch={pr.get('isFixedPitch')} · reason={pr.get('monoReason') or '-'}"],
        )
        for m, pr in mono_detected
    ]
    mono_missed_cards = [
        card_html(
            m["canonicalId"],
            f"NOT MONO · CV={pr.get('advWidthCv')}",
            [f"fixedPitch={pr.get('isFixedPitch')} · sym={pr.get('isSymbolOrIcon')} · err={pr.get('error') or '-'}"],
        )
        for m, pr in mono_missed
    ]
    sym_cards = [
        card_html(
            m["canonicalId"],
            f"SYM · letters={pr.get('usableLetterCount')}",
            [f"puaRatio={pr.get('symbolPuaRatio')} · reason={pr.get('symbolReason') or '-'}"],
        )
        for m, pr in sym_detected
    ]
    sym_missed_cards = [
        card_html(
            m["canonicalId"],
            f"NOT SYM · letters={pr.get('usableLetterCount')}",
            [f"puaRatio={pr.get('symbolPuaRatio')} · totalCmap={pr.get('totalNonWsCmap')} · err={pr.get('error') or '-'}"],
        )
        for m, pr in sym_missed
    ]

    vram_str = f"{stats.get('peakVramGb', 0):.2f} GB"
    embed_fps = float(stats.get("embedFps", 0) or 0)
    render_fps = float(stats.get("renderFps", 0) or 0)
    eta_61k_min = float(stats.get("eta61kMinutes", 0) or 0)

    html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Phase U1 Pilot Audit — DINOv2 + SigLIP2 (24 Tags) &amp; Monospace/Symbol</title>
<style>
  :root {{
    --bg: #f6f6f5; --card: #ffffff; --ink: #161616; --muted: #666666;
    --line: #e2e2df; --accent: #111111; --pill: #ecece9;
  }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.4; }}
  header {{ background: #141414; color: #f4f4f2; padding: 24px 32px; border-bottom: 1px solid #2c2c2c; }}
  header h1 {{ margin: 0 0 6px; font-size: 22px; font-weight: 600; }}
  header p {{ margin: 0; color: #bdbdb8; font-size: 13px; }}
  main {{ max-width: 1600px; margin: 0 auto; padding: 24px 32px 64px; }}
  .kpis {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 12px; margin-bottom: 24px; }}
  .kpi {{ background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; }}
  .kpi .lbl {{ font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }}
  .kpi .val {{ font-size: 22px; font-weight: 600; margin-top: 4px; }}
  .nav {{ position: sticky; top: 0; z-index: 10; background: rgba(246,246,245,.95); backdrop-filter: blur(6px); border-bottom: 1px solid var(--line); padding: 10px 0; margin-bottom: 24px; display: flex; flex-wrap: wrap; gap: 6px; }}
  .nav a {{ text-decoration: none; color: var(--ink); background: var(--card); border: 1px solid var(--line); border-radius: 999px; padding: 4px 10px; font-size: 12px; }}
  .nav a:hover {{ background: var(--accent); color: #fff; border-color: var(--accent); }}
  .tag-sec {{ margin-bottom: 36px; scroll-margin-top: 90px; }}
  .tag-sec h2 {{ font-size: 18px; margin: 0 0 12px; border-bottom: 1px solid var(--line); padding-bottom: 6px; }}
  .tag-sec h3 {{ font-size: 15px; margin: 0 0 10px; border-bottom: 1px solid var(--line); padding-bottom: 4px; }}
  .sec-sub {{ font-weight: 400; font-size: 13px; color: var(--muted); }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 12px; }}
  .card {{ background: var(--card); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; display: flex; flex-direction: column; }}
  .img-wrap {{ background: #fff; border-bottom: 1px solid var(--line); padding: 6px; display: flex; align-items: center; justify-content: center; height: 120px; }}
  .img-wrap img {{ max-width: 100%; max-height: 100%; object-fit: contain; }}
  .no-img {{ color: var(--muted); font-size: 12px; }}
  .meta {{ padding: 10px 12px; font-size: 12px; }}
  .row {{ display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 4px; }}
  .row strong {{ font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
  .badge {{ background: var(--pill); color: var(--ink); border-radius: 4px; padding: 2px 6px; font-family: ui-monospace, Consolas, monospace; font-size: 11px; white-space: nowrap; }}
  .sub {{ font-size: 11px; color: #333; margin-top: 2px; word-break: break-word; }}
  .muted {{ color: var(--muted); }}
  details {{ margin-top: 12px; }}
  summary {{ cursor: pointer; font-weight: 600; font-size: 13px; padding: 6px 0; }}
</style>
</head>
<body>
<header>
  <h1>Phase U1 Pilot Audit — DINOv2-base + SigLIP2-SO400M-384 &amp; Deterministic Monospace/Symbol</h1>
  <p>Generated {esc_html(datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"))} · Pilot fonts: {len(scored_cids)}/{len(manifest)} embedded · Embedding dim: 1920 (768 DINOv2 + 1152 SigLIP2, FP16)</p>
</header>
<main>
  <div class="kpis">
    <div class="kpi"><div class="lbl">Pilot Embedded</div><div class="val">{len(scored_cids)} / {len(manifest)}</div></div>
    <div class="kpi"><div class="lbl">Peak CUDA VRAM</div><div class="val">{esc_html(vram_str)}</div></div>
    <div class="kpi"><div class="lbl">GPU Embed Speed</div><div class="val">{embed_fps:.1f} fonts/s</div></div>
    <div class="kpi"><div class="lbl">Render Speed (new)</div><div class="val">{render_fps:.1f} fonts/s</div></div>
    <div class="kpi"><div class="lbl">Est. 61.4k ETA</div><div class="val">{eta_61k_min:.1f} min</div></div>
    <div class="kpi"><div class="lbl">isMonospace Flagged</div><div class="val">{len(mono_detected)}</div></div>
    <div class="kpi"><div class="lbl">isSymbolOrIcon Flagged</div><div class="val">{len(sym_detected)}</div></div>
  </div>

  <nav class="nav">
    <a href="#mono-audit"><strong>Monospace Audit</strong></a>
    <a href="#symbol-audit"><strong>Symbol/Icon Audit</strong></a>
    {"".join(tag_nav_links)}
    <a href="#cat-section"><strong>9 Categories</strong></a>
  </nav>

  <section id="mono-audit" class="tag-sec">
    <h2>Deterministic Patch Audit: isMonospace <span class="sec-sub">({len(mono_detected)} flagged · {len(mono_missed)} known_mono bucket NOT flagged)</span></h2>
    <div class="grid">{"".join(mono_cards) or '<div class="muted">None flagged</div>'}</div>
    {f'<details open><summary>Known-mono bucket NOT flagged ({len(mono_missed)})</summary><div class="grid">{"".join(mono_missed_cards)}</div></details>' if mono_missed_cards else ''}
  </section>

  <section id="symbol-audit" class="tag-sec">
    <h2>Deterministic Patch Audit: isSymbolOrIcon <span class="sec-sub">({len(sym_detected)} flagged · {len(sym_missed)} known_symbol bucket NOT flagged)</span></h2>
    <div class="grid">{"".join(sym_cards) or '<div class="muted">None flagged</div>'}</div>
    {f'<details open><summary>Known-symbol bucket NOT flagged ({len(sym_missed)})</summary><div class="grid">{"".join(sym_missed_cards)}</div></details>' if sym_missed_cards else ''}
  </section>

  {"".join(tag_sections)}

  <section id="cat-section" class="tag-sec">
    <h2>SigLIP2 Zero-Shot Audit: All 9 Categories <span class="sec-sub">(Top 10 each)</span></h2>
    {"".join(cat_sections)}
  </section>
</main>
</body>
</html>
"""
    with open(review_html_path, "w", encoding="utf-8") as f:
        f.write(html_doc)


def run_worker_mode(embedder: DualVisionEmbedder, store: VisionStore):
    """Persistent stdin/stdout JSON-lines worker for streaming chunks."""
    # Emit ready handshake on stdout
    sys.stdout.write(json.dumps({
        "ready": True,
        "loadSec": round(embedder.load_sec, 2),
        "peakVramGb": round(embedder.peak_vram_gb(), 3),
        "cachedCount": len(store.ids),
    }) + "\n")
    sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            action = req.get("action")
            if action == "shutdown":
                sys.stdout.write(json.dumps({"ok": True, "action": "shutdown"}) + "\n")
                sys.stdout.flush()
                break
            elif action == "embed_chunk":
                items = req.get("items") or []
                pending = [it for it in items if it.get("canonicalId") not in store.id_set]
                t0 = time.perf_counter()
                ok_ids, emb_fp16, tag_scores, cat_scores, failed_ids = embedder.embed_items(pending)
                if ok_ids:
                    store.append(
                        ok_ids,
                        emb_fp16,
                        tag_scores,
                        cat_scores,
                        extra_meta={
                            "logitScale": embedder.logit_scale,
                            "logitBias": embedder.logit_bias,
                        },
                    )
                dt = max(1e-4, time.perf_counter() - t0)
                sys.stdout.write(json.dumps({
                    "ok": True,
                    "embedded": len(ok_ids),
                    "skippedCached": len(items) - len(pending),
                    "failed": len(failed_ids),
                    "failedIds": failed_ids[:20],
                    "elapsedSec": round(dt, 3),
                    "fps": round(len(ok_ids) / dt, 2) if ok_ids else 0.0,
                    "totalStored": len(store.ids),
                    "peakVramGb": round(embedder.peak_vram_gb(), 3),
                }) + "\n")
                sys.stdout.flush()
            else:
                sys.stdout.write(json.dumps({"ok": False, "error": f"unknown_action:{action}"}) + "\n")
                sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
            sys.stdout.flush()


def main():
    ap = argparse.ArgumentParser(description="Phase U1 DINOv2 + SigLIP2 embedder & zero-shot scorer")
    ap.add_argument("--bin-out", required=True, help="Output FP16 binary embeddings path")
    ap.add_argument("--ids-out", required=True, help="Output companion IDs JSON path")
    ap.add_argument("--scores-out", required=True, help="Output SigLIP2 zero-shot scores JSON path")
    ap.add_argument("--manifest", default="", help="One-shot manifest JSON path")
    ap.add_argument("--patch-json", default="", help="Optional font_metrics_v3_patch JSON for HTML review")
    ap.add_argument("--review-html", default="", help="Optional review HTML output path")
    ap.add_argument("--batch-size", type=int, default=32, help="CUDA batch size (default 32)")
    ap.add_argument("--allow-download", action="store_true", help="Allow HF model download (otherwise local_files_only=True)")
    ap.add_argument("--worker", action="store_true", help="Run persistent JSON-lines streaming worker")
    ap.add_argument("--review-only", action="store_true", help="Only regenerate HTML review from existing scores")
    ap.add_argument("--render-fps", type=float, default=0.0, help="Measured render speed (fonts/sec) for ETA display")
    ap.add_argument("--embed-fps", type=float, default=0.0, help="Override embed speed (fonts/sec) in --review-only")
    ap.add_argument("--peak-vram-gb", type=float, default=0.0, help="Override peak VRAM in --review-only")
    ap.add_argument("--root-dir", default=os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
    args = ap.parse_args()

    store = VisionStore(args.bin_out, args.ids_out, args.scores_out)

    if args.review_only:
        if not args.manifest or not args.review_html:
            raise SystemExit("--review-only requires --manifest and --review-html")
        with open(args.manifest, "r", encoding="utf-8") as f:
            manifest = json.load(f)
        patch_obj = {}
        if args.patch_json and os.path.isfile(args.patch_json):
            with open(args.patch_json, "r", encoding="utf-8") as f:
                patch_obj = json.load(f)
        with open(args.scores_out, "r", encoding="utf-8") as f:
            scores_obj = json.load(f)
        render_fps = args.render_fps or float(scores_obj.get("meta", {}).get("renderFps", 0) or 0)
        embed_fps = args.embed_fps or float(scores_obj.get("meta", {}).get("embedFps", 0) or 0)
        peak_vram = args.peak_vram_gb or float(scores_obj.get("meta", {}).get("peakVramGb", 0) or 0)
        # Estimate 61.4k ETA: 56,000 new renders + 61,400 GPU embeddings (serialized streaming)
        render_sec_est = (56000.0 / render_fps) if render_fps > 0 else 0.0
        embed_sec_est = (61400.0 / embed_fps) if embed_fps > 0 else 0.0
        eta_min = (render_sec_est + embed_sec_est) / 60.0
        generate_review_html(
            args.review_html,
            manifest,
            scores_obj,
            patch_obj,
            {
                "peakVramGb": peak_vram,
                "embedFps": embed_fps,
                "renderFps": render_fps,
                "eta61kMinutes": eta_min,
            },
            args.root_dir,
        )
        print(f"[u1-vision] Review HTML generated -> {args.review_html}")
        return

    embedder = DualVisionEmbedder(
        allow_download=args.allow_download,
        batch_size=args.batch_size,
    )

    if args.worker:
        run_worker_mode(embedder, store)
        return

    if not args.manifest:
        raise SystemExit("Provide either --worker or --manifest")

    with open(args.manifest, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    pending = [it for it in manifest if it["canonicalId"] not in store.id_set]
    print(
        f"[u1-vision] Manifest={len(manifest)} | cached={len(manifest)-len(pending)} | pending={len(pending)} | batch_size={args.batch_size}",
        flush=True,
    )

    t0 = time.perf_counter()
    ok_ids, emb_fp16, tag_scores, cat_scores, failed_ids = embedder.embed_items(pending)
    embed_sec = max(1e-4, time.perf_counter() - t0)
    embed_fps = (len(ok_ids) / embed_sec) if ok_ids else float(store.meta.get("embedFps", 0) or 0)
    peak_vram = embedder.peak_vram_gb()

    if ok_ids:
        store.append(
            ok_ids,
            emb_fp16,
            tag_scores,
            cat_scores,
            extra_meta={
                "logitScale": embedder.logit_scale,
                "logitBias": embedder.logit_bias,
                "embedFps": round(embed_fps, 2),
                "renderFps": round(args.render_fps, 2) if args.render_fps else store.meta.get("renderFps", 0),
                "peakVramGb": round(peak_vram, 3),
            },
        )

    render_fps = args.render_fps or float(store.meta.get("renderFps", 0) or 0)
    render_sec_est = (56000.0 / render_fps) if render_fps > 0 else 0.0
    embed_sec_est = (61400.0 / embed_fps) if embed_fps > 0 else 0.0
    eta_min = (render_sec_est + embed_sec_est) / 60.0

    print(
        f"[u1-vision] DONE | embedded={len(ok_ids)} | failed={len(failed_ids)} | time={embed_sec:.2f}s | speed={embed_fps:.2f} fonts/s | peakVRAM={peak_vram:.2f} GB | est61.4kETA={eta_min:.1f} min",
        flush=True,
    )

    if args.review_html:
        patch_obj = {}
        if args.patch_json and os.path.isfile(args.patch_json):
            with open(args.patch_json, "r", encoding="utf-8") as f:
                patch_obj = json.load(f)
        with open(args.scores_out, "r", encoding="utf-8") as f:
            scores_obj = json.load(f)
        generate_review_html(
            args.review_html,
            manifest,
            scores_obj,
            patch_obj,
            {
                "peakVramGb": peak_vram,
                "embedFps": embed_fps,
                "renderFps": render_fps,
                "eta61kMinutes": eta_min,
            },
            args.root_dir,
        )
        print(f"[u1-vision] Review HTML generated -> {args.review_html}", flush=True)


if __name__ == "__main__":
    main()
