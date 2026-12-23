"""Generate 10 tiny bundled .woff2 subsets for Arabic style calligraphic tiles.

Reads candidate fonts ONLY (never mutates E:\\Othman\\khototi_archives or
vault_snapshots/catalog_master.json.gz). Extracts zip archives into a temp
directory via 7z.exe and handles raw TTF/OTF files saved with a .zip extension
(e.g. vk_topic/am-thuluth.zip).

Usage:
    python catalog-builder/src/build_ar_style_subsets.py
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from fontTools import subset
from fontTools.ttLib import TTFont

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = REPO_ROOT / "font-vault" / "src" / "renderer" / "assets" / "ar-styles"
VAULT_DIR = Path(os.path.expandvars(r"%APPDATA%\AdobeFontVault\fonts"))
ARCHIVES_DIR = Path(r"E:\Othman\khototi_archives")
SEVENZ_CANDIDATES = [
    Path(r"C:\Program Files\7-Zip\7z.exe"),
    Path(r"C:\Program Files (x86)\7-Zip\7z.exe"),
]

# Arabic presentation forms range fallback check is optional; layout_closure=True
# with layout_features=['*'] keeps every GSUB/GPOS contextual glyph needed for shaping.
RAW_FONT_MAGIC = (
    b"\x00\x01\x00\x00",  # TTF
    b"OTTO",              # OTF (CFF)
    b"true",              # Apple TTF
    b"typ1",              # PostScript Type 1 sfnt
)


@dataclass(frozen=True)
class SourceSpec:
    kind: str  # "vault" | "archive_file" | "archive_zip"
    rel_path: str
    inner_name: Optional[str] = None
    display_name: str = ""


@dataclass(frozen=True)
class StyleTarget:
    slug: str
    css_family: str
    ar_word: str
    candidates: tuple[SourceSpec, ...]


TARGETS: tuple[StyleTarget, ...] = (
    StyleTarget(
        slug="naskh",
        css_family="ARStyle_naskh",
        ar_word="نسخ",
        candidates=(
            SourceSpec("vault", "amiri/Amiri Bold.ttf", display_name="Amiri Bold"),
            SourceSpec("vault", "noto-naskh-arabic/Noto Naskh Arabic Regular.ttf", display_name="Noto Naskh Arabic"),
            SourceSpec("archive_zip", "fontshub/amiri.zip", "Amiri-Bold.ttf", "Amiri Bold (archive)"),
        ),
    ),
    StyleTarget(
        slug="modern-sans",
        css_family="ARStyle_modern_sans",
        ar_word="عصري",
        candidates=(
            SourceSpec("vault", "alexandria/Alexandria Regular.ttf", display_name="Alexandria Regular"),
            SourceSpec("vault", "cairo/Cairo SemiBold.ttf", display_name="Cairo SemiBold"),
            SourceSpec("vault", "almarai/Almarai-Regular.ttf", display_name="Almarai Regular"),
        ),
    ),
    StyleTarget(
        slug="kufi",
        css_family="ARStyle_kufi",
        ar_word="كوفي",
        candidates=(
            SourceSpec("archive_zip", "fontshub/reem-kufi.zip", "ReemKufi-Regular.ttf", "Reem Kufi Regular"),
            SourceSpec("archive_zip", "fontshub/noto-kufi-arabic.zip", "NotoKufiArabic-Regular.ttf", "Noto Kufi Arabic Regular"),
            SourceSpec("vault", "noto-kufi-arabic/Noto Kufi Arabic Black.ttf", display_name="Noto Kufi Arabic Black"),
        ),
    ),
    StyleTarget(
        slug="ruqah",
        css_family="ARStyle_ruqah",
        ar_word="رقعة",
        candidates=(
            SourceSpec("vault", "aref-ruqaa/Aref Ruqaa Bold.ttf", display_name="Aref Ruqaa Bold"),
            SourceSpec("vault", "aref-ruqaa/Aref Ruqaa Regular.ttf", display_name="Aref Ruqaa Regular"),
            SourceSpec("archive_zip", "fontshub/aref-ruqaa.zip", "ArefRuqaa-Bold.ttf", "Aref Ruqaa Bold (archive)"),
        ),
    ),
    StyleTarget(
        slug="thuluth",
        css_family="ARStyle_thuluth",
        ar_word="ثلث",
        candidates=(
            # vk_topic/am-thuluth.zip is actually a raw TrueType font (AMoshref-Thulth)
            SourceSpec("archive_file", "vk_topic/am-thuluth.zip", display_name="AMoshref-Thulth (am-thuluth.zip)"),
        ),
    ),
    StyleTarget(
        slug="diwani",
        css_family="ARStyle_diwani",
        ar_word="ديواني",
        candidates=(
            SourceSpec("archive_zip", "vk_topic/dewani.zip", "THARWAT EMARA DEWANI.otf", "Tharwat Emara Dewani"),
            SourceSpec("vault", "diwani-new/Diwani new.ttf", display_name="Diwani new"),
            SourceSpec("vault", "diwani-letter/Diwani Letter.TTF", display_name="Diwani Letter"),
            SourceSpec("vault", "diwani-unicode/Diwain Unicode.ttf", display_name="Diwani Unicode"),
        ),
    ),
    StyleTarget(
        slug="nastaliq",
        css_family="ARStyle_nastaliq",
        ar_word="نستعليق",
        candidates=(
            SourceSpec("archive_zip", "fontshub/noto-nastaliq-urdu.zip", "NotoNastaliqUrdu-Regular.ttf", "Noto Nastaliq Urdu Regular"),
            SourceSpec("archive_zip", "fontshub/gulzar.zip", "Gulzar-Regular.ttf", "Gulzar Regular"),
            SourceSpec("vault", "irannastaliq-3-03/IranNastaliq-v303-Regular.ttf", display_name="IranNastaliq 3.03"),
        ),
    ),
    StyleTarget(
        slug="maghribi",
        css_family="ARStyle_maghribi",
        ar_word="مغربي",
        candidates=(
            # SIL Alkalami: authentic Kano/Maghribi reed-pen Arabic calligraphy.
            # (catalog entry 'andalus' has no local file, mirror, or preview.)
            SourceSpec("vault", "alkalami/Alkalami.ttf", display_name="Alkalami (Kano/Maghribi)"),
            SourceSpec("vault", "amiri/Amiri Bold.ttf", display_name="Amiri Bold (fallback)"),
        ),
    ),
    StyleTarget(
        slug="freehand",
        css_family="ARStyle_freehand",
        ar_word="حر",
        candidates=(
            SourceSpec("archive_zip", "fontshub/lemonada.zip", "Lemonada-Regular.ttf", "Lemonada Regular"),
            SourceSpec("vault", "marhey/Marhey Medium.ttf", display_name="Marhey Medium"),
        ),
    ),
    StyleTarget(
        slug="display-arabic",
        css_family="ARStyle_display_arabic",
        ar_word="عناوين",
        candidates=(
            SourceSpec("vault", "badeen-display/Badeen Display Regular.ttf", display_name="Badeen Display Regular"),
            SourceSpec("vault", "jomhuria/Jomhuria Regular.ttf", display_name="Jomhuria Regular"),
        ),
    ),
)


def find_7z() -> Optional[str]:
    for cand in SEVENZ_CANDIDATES:
        if cand.exists():
            return str(cand)
    return shutil.which("7z") or shutil.which("7z.exe")


def is_raw_sfnt(path: Path) -> bool:
    try:
        with path.open("rb") as fh:
            head = fh.read(4)
        return head in RAW_FONT_MAGIC
    except OSError:
        return False


def has_full_coverage(font_path: Path, word: str) -> bool:
    try:
        with TTFont(str(font_path), fontNumber=0) as tt:
            cmap = tt.getBestCmap() or {}
            return all(ord(ch) in cmap for ch in word)
    except Exception:
        return False


def resolve_candidate(spec: SourceSpec, temp_dir: Path, sevenz: Optional[str]) -> Optional[Path]:
    if spec.kind == "vault":
        p = VAULT_DIR / spec.rel_path
        return p if p.exists() else None

    if spec.kind == "archive_file":
        p = ARCHIVES_DIR / spec.rel_path
        if not p.exists():
            return None
        if is_raw_sfnt(p):
            # Copy to temp dir with proper extension so fontTools detects format cleanly
            with p.open("rb") as fh:
                head = fh.read(4)
            ext = ".otf" if head == b"OTTO" else ".ttf"
            dst = temp_dir / f"{p.stem}{ext}"
            shutil.copy2(p, dst)
            return dst
        return p

    if spec.kind == "archive_zip":
        zpath = ARCHIVES_DIR / spec.rel_path
        if not zpath.exists():
            return None
        if is_raw_sfnt(zpath):
            dst = temp_dir / f"{zpath.stem}.ttf"
            shutil.copy2(zpath, dst)
            return dst
        if not sevenz:
            return None
        extract_dir = temp_dir / zpath.stem
        extract_dir.mkdir(parents=True, exist_ok=True)
        res = subprocess.run(
            [sevenz, "x", "-y", f"-o{extract_dir}", str(zpath)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if res.returncode != 0:
            return None
        want_lower = (spec.inner_name or "").lower()
        found_fonts = [
            p for p in extract_dir.rglob("*")
            if p.is_file() and p.suffix.lower() in (".ttf", ".otf")
        ]
        if want_lower:
            for fp in found_fonts:
                if fp.name.lower() == want_lower:
                    return fp
        if found_fonts:
            return found_fonts[0]
        return None

    return None


def build_subset(src_font: Path, word: str, dst_woff2: Path) -> None:
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["*"]
    options.layout_closure = True
    options.desubroutinize = False
    options.hinting = False
    options.notdef_outline = False
    options.legacy_kern = False
    options.name_IDs = ["*"]
    options.name_languages = ["*"]

    # Include the Arabic word + spaces + tatweel if present in font so shaping never drops joiners
    text_chars = word + "\u200c\u200d"
    # Keep subsetter clean without failing on unused control chars
    with TTFont(str(src_font), fontNumber=0) as check_tt:
        cmap = check_tt.getBestCmap() or {}
        if all(ord(ch) not in cmap for ch in ("\u200c", "\u200d")):
            text_chars = word
        # Check if font uses CFF/OTF: avoid drop issues with desubroutinize=False
        is_cff = "CFF " in check_tt or "CFF2" in check_tt
        if is_cff:
            options.name_IDs = [0, 1, 2, 4, 6]

    font = subset.load_font(str(src_font), options, dontLoadGlyphNames=False)
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(text=text_chars)
    subsetter.subset(font)
    dst_woff2.parent.mkdir(parents=True, exist_ok=True)
    subset.save_font(font, str(dst_woff2), options)
    font.close()


def verify_woff2(path: Path, word: str) -> tuple[int, int, list[str]]:
    size = path.stat().st_size
    with TTFont(str(path)) as tt:
        cmap = tt.getBestCmap() or {}
        missing = [ch for ch in word if ord(ch) not in cmap]
        glyph_count = len(tt.getGlyphOrder())
    return size, glyph_count, missing


def main() -> int:
    # Ensure UTF-8 stdout on Windows consoles
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    sevenz = find_7z()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    results = []
    errors = []

    with tempfile.TemporaryDirectory(prefix="ar_style_subsets_") as tmp:
        temp_dir = Path(tmp)
        for target in TARGETS:
            chosen_spec: Optional[SourceSpec] = None
            chosen_path: Optional[Path] = None
            for spec in target.candidates:
                cand_path = resolve_candidate(spec, temp_dir, sevenz)
                if cand_path and has_full_coverage(cand_path, target.ar_word):
                    chosen_spec = spec
                    chosen_path = cand_path
                    break

            if not chosen_path or not chosen_spec:
                errors.append(f"FAILED to resolve font with full cmap coverage for {target.slug} ({target.ar_word})")
                continue

            out_file = OUT_DIR / f"{target.slug}.woff2"
            try:
                build_subset(chosen_path, target.ar_word, out_file)
                size, glyphs, missing = verify_woff2(out_file, target.ar_word)
                if size <= 500 or missing:
                    errors.append(
                        f"INVALID subset {target.slug}: size={size}, missing={missing}"
                    )
                results.append((
                    target.slug,
                    target.ar_word,
                    target.css_family,
                    chosen_spec.display_name or chosen_spec.rel_path,
                    glyphs,
                    size,
                ))
            except Exception as exc:
                errors.append(f"ERROR subsetting {target.slug} from {chosen_path}: {exc}")

    print("\n| slug | arabic word | css family | source font used | glyphs | bytes |")
    print("| --- | --- | --- | --- | ---: | ---: |")
    total = 0
    for slug, word, fam, src, glyphs, size in results:
        total += size
        print(f"| `{slug}` | {word} | `{fam}` | {src} | {glyphs} | {size:,} |")
    print(f"\nTotal bundled size: {total:,} bytes ({total / 1024:.1f} KB) across {len(results)} files")

    if errors:
        print("\nERRORS:")
        for e in errors:
            print("  -", e)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
