#!/usr/bin/env node
"use strict";

/**
 * Reusable OpenType + Verified-Foundry Enricher (and CLI backfill tool).
 *
 * Exports:
 *   - loadFoundryCaches()
 *   - resolveFoundryFromMeta({ fam, meta, masterCat, verifiedIndex, fiuCache })
 *   - applyFoundryEnrichmentToFont(font, rec)
 *
 * Standalone CLI (E:-drive-only temp usage):
 *   node catalog-builder/src/foundry_enricher.js --backfill-manifest="E:\...\download_manifest.json"
 */

const os = require("os");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { spawn } = require("child_process");

const { slugifyFamilyKey } = require("./utils");
const {
    loadMasterFoundryCatalog,
    resolveFoundryAndCatalogMeta,
    buildFoundryDbPayload,
} = require("./foundryResolver");
const {
    VEND_ID_MAP,
    isGarbageFoundry,
    cleanCopyrightOrEntity,
    extractBehanceUrl,
    extractUrlDomainFoundry,
    matchVerifiedFoundry,
} = require("./verified_foundries");
const {
    loadCachedRankingSignals,
    scoreSingleFontIncremental,
    buildLatinIconLookup,
    isArabicCatalogFont,
} = require("./popularity");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const SNAPSHOT_DIR = path.join(ROOT_DIR, "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOT_DIR, "catalog_master.json.gz");
const POP_PACKS_PATH = path.join(SNAPSHOT_DIR, "popularity_and_packs.json.gz");
const FOUNDRY_DB_PATH = path.join(SNAPSHOT_DIR, "foundry_db.json.gz");
const MANIFEST_PATH = path.join(SNAPSHOT_DIR, "manifest.json");
const VERIFIED_INDEX_PATH = path.join(SNAPSHOT_DIR, "verified_foundries_index.json");
const LOOKUP_CACHE_PATH = path.join(SNAPSHOT_DIR, "foundry_lookup_cache.json");
const VERIFY_JS = path.join(__dirname, "verify_snapshots.js");
const E_ARCHIVES = process.env.KHOTOTI_ARCHIVES_DIR || path.join(path.resolve(__dirname, "..", ".."), "local_archives");
const E_V3_CACHE = process.env.KHOTOTI_V3_CACHE_DIR || path.join(os.tmpdir(), "khototi_v3_cache");

function loadJsonSafe(filePath, fallback) {
    try {
        if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {}
    return fallback;
}

function loadFoundryCaches() {
    return {
        masterCat: loadMasterFoundryCatalog(),
        verifiedIndex: loadJsonSafe(VERIFIED_INDEX_PATH, null),
        fiuCache: loadJsonSafe(LOOKUP_CACHE_PATH, null),
    };
}

function extractUrlFromText(str) {
    if (!str) return "";
    const m = String(str).match(/https?:\/\/[^\s)\]>,"']+/i);
    if (!m) return "";
    return m[0].replace(/[.,;]+$/, "");
}

function cleanEntitySmart(raw) {
    if (!raw) return "";
    let s = String(raw).replace(/\r/g, "\n").trim();
    // Split multi-copyright strings and keep first clause
    const parts = s.split(/(?:\.\s+|\n)\s*copyright\b/i);
    if (parts.length > 0 && parts[0].trim()) s = parts[0].trim();
    // Strip parenthetical URLs / emails / aka notes
    s = s.replace(/\([^)]*(?:https?:\/\/|@|aka\.|www\.)[^)]*\)/gi, " ");
    // Strip trailing bracketed URLs
    s = s.replace(/\[[^\]]*https?:\/\/[^\]]*\]/gi, " ");
    // Strip bare URLs
    s = s.replace(/https?:\/\/[^\s)\]>,"']+/gi, " ");
    s = s.replace(/\bwww\.[^\s)\]>,"']+/gi, " ");
    s = s.replace(/\s+/g, " ").trim();
    return cleanCopyrightOrEntity(s);
}

function extractArchiveBehanceFromFam(fam) {
    if (!fam) return "";
    const blobs = [fam.description || "", fam.pageUrl || ""];
    if (Array.isArray(fam.mirrors)) {
        for (const m of fam.mirrors) {
            if (m?.pageUrl) blobs.push(m.pageUrl);
            if (m?.url) blobs.push(m.url);
        }
    }
    for (const b of blobs) {
        const found = extractBehanceUrl(b);
        if (found) return found;
    }
    return "";
}

function resolveFoundryFromMeta({ fam, meta, masterCat, verifiedIndex, fiuCache }) {
    const out = {
        foundry: "",
        foundryTier: 0,
        verifiedFoundry: false,
        foundrySource: "",
        designer: "",
        foundryUrl: "",
        behanceUrl: extractArchiveBehanceFromFam(fam),
        fontsInUseCount: 0,
        fontsInUseUrl: "",
        internalFamily: meta?.preferredFamily || meta?.family || "",
    };

    const copyrightUrl = meta ? extractUrlFromText(meta.copyright) : "";
    const famFoundryUrl = extractUrlFromText(fam?.foundry);

    if (meta) {
        for (const fld of [meta.vendorUrl, meta.designerUrl, meta.copyright]) {
            const b = extractBehanceUrl(fld);
            if (b) {
                out.behanceUrl = out.behanceUrl || b;
                break;
            }
        }
        const rawUrl =
            extractUrlFromText(meta.vendorUrl) ||
            extractUrlFromText(meta.designerUrl) ||
            (/^www\./i.test(meta.vendorUrl || "") ? `https://${String(meta.vendorUrl).trim()}` : "") ||
            (/^www\./i.test(meta.designerUrl || "") ? `https://${String(meta.designerUrl).trim()}` : "") ||
            copyrightUrl;
        if (rawUrl) out.foundryUrl = rawUrl;
    }
    if (!out.foundryUrl && famFoundryUrl) out.foundryUrl = famFoundryUrl;

    // 1. Check verified catalog / curated dictionaries / Fontshare
    const namesToTry = [];
    if (fam?.family) namesToTry.push(fam.family);
    if (out.internalFamily && slugifyFamilyKey(out.internalFamily) !== slugifyFamilyKey(fam?.family || "")) {
        namesToTry.push(out.internalFamily);
    }

    for (const nm of namesToTry) {
        const nmSlug = slugifyFamilyKey(nm);
        const fsHit = verifiedIndex?.fontshareBySlug?.[nmSlug];
        if (fsHit && fsHit.foundry) {
            out.foundry = fsHit.foundry;
            out.foundryTier = 3;
            out.verifiedFoundry = true;
            out.foundrySource = "Fontshare";
            break;
        }
        const resolved = resolveFoundryAndCatalogMeta(nm, masterCat);
        if (resolved.foundry && !isGarbageFoundry(resolved.foundry)) {
            const vf = matchVerifiedFoundry(resolved.foundry, verifiedIndex);
            out.foundry = vf ? vf.name : resolved.foundry;
            out.foundryTier = 3;
            out.verifiedFoundry = true;
            out.foundrySource = "CatalogRegistry";
            if (!out.foundryUrl && vf?.url) out.foundryUrl = vf.url;
            break;
        }
    }

    // 2. Cached FontsInUse hit (read-only lookup)
    const fiuSlug = slugifyFamilyKey(fam?.family || "");
    const fiuHit = fiuSlug ? fiuCache?.fiu?.[fiuSlug] : null;
    if (fiuHit && fiuHit.status === "hit") {
        if (fiuHit.usesCount) out.fontsInUseCount = Number(fiuHit.usesCount) || 1;
        if (fiuHit.url) out.fontsInUseUrl = fiuHit.url;
        if (!out.designer && fiuHit.designer && !isGarbageFoundry(fiuHit.designer)) {
            out.designer = fiuHit.designer;
        }
        if (!out.foundry && fiuHit.foundry && !isGarbageFoundry(fiuHit.foundry)) {
            const vf = matchVerifiedFoundry(fiuHit.foundry, verifiedIndex);
            out.foundry = vf ? vf.name : fiuHit.foundry;
            out.foundryTier = 3;
            out.verifiedFoundry = true;
            out.foundrySource = "FontsInUse";
            if (!out.foundryUrl && (vf?.url || fiuHit.url)) out.foundryUrl = vf?.url || fiuHit.url;
        }
    }

    // 3. OpenType internal metadata (highest per-binary signal)
    if (meta) {
        const cleanDes = cleanEntitySmart(meta.designer);
        if (!out.designer && cleanDes) out.designer = cleanDes;

        if (!out.foundry) {
            const vend = String(meta.achVendID || "").trim().toUpperCase();
            if (vend && VEND_ID_MAP[vend]) {
                out.foundry = VEND_ID_MAP[vend];
                out.foundryTier = 3;
                out.verifiedFoundry = true;
                out.foundrySource = "OpenTypeVendID";
            }
        }

        if (!out.foundry) {
            const domFoundry =
                extractUrlDomainFoundry(meta.vendorUrl) ||
                extractUrlDomainFoundry(meta.designerUrl) ||
                extractUrlDomainFoundry(copyrightUrl);
            if (domFoundry) {
                out.foundry = domFoundry;
                out.foundryTier = 3;
                out.verifiedFoundry = true;
                out.foundrySource = "OpenTypeDomain";
            }
        }

        const cleanMfg = cleanEntitySmart(meta.manufacturer);
        const cleanCopy = cleanEntitySmart(meta.copyright);

        for (const [cand, srcLabel] of [
            [cleanMfg, "OpenTypeMfg"],
            [cleanCopy, "OpenTypeCopyright"],
            [cleanDes, "OpenTypeDesigner"],
        ]) {
            if (!cand || isGarbageFoundry(cand)) continue;
            const vf = matchVerifiedFoundry(cand, verifiedIndex);
            if (vf) {
                if (out.foundryTier < 3) {
                    out.foundry = vf.name;
                    out.foundryTier = 3;
                    out.verifiedFoundry = true;
                    out.foundrySource = `${srcLabel}+Verified`;
                }
                if (!out.foundryUrl && vf.url) out.foundryUrl = vf.url;
                break;
            } else if (!out.foundry) {
                out.foundry = cand;
                out.foundryTier = 2;
                out.verifiedFoundry = false;
                out.foundrySource = srcLabel;
            }
        }
    }

    // 4. Fallback to cleaned catalog/post foundry string (also strips raw URLs like VK posts)
    if (!out.foundry && fam?.foundry) {
        const cleaned = cleanEntitySmart(fam.foundry);
        if (cleaned && !isGarbageFoundry(cleaned)) {
            const vf = matchVerifiedFoundry(cleaned, verifiedIndex);
            if (vf) {
                out.foundry = vf.name;
                out.foundryTier = 3;
                out.verifiedFoundry = true;
                out.foundrySource = "SourceFoundry+Verified";
                if (!out.foundryUrl && vf.url) out.foundryUrl = vf.url;
            } else {
                out.foundry = cleaned;
                out.foundryTier = cleaned.includes(" ") || cleaned.length >= 5 ? 2 : 1;
                out.verifiedFoundry = false;
                out.foundrySource = "SourcePost";
            }
        }
    }

    if (!out.foundryUrl && out.behanceUrl) {
        out.foundryUrl = out.behanceUrl;
    }
    return out;
}

function applyFoundryEnrichmentToFont(font, rec) {
    if (!font || !rec) return false;
    let changed = false;

    const existingFoundry = String(font.foundry || "").trim();
    const existingPolluted = /https?:\/\/|www\./i.test(existingFoundry);
    const existingTier = Number(font.foundryTier || 0);

    if (rec.foundry && !isGarbageFoundry(rec.foundry)) {
        const shouldReplaceFoundry =
            !existingFoundry ||
            isGarbageFoundry(existingFoundry) ||
            existingPolluted ||
            Number(rec.foundryTier || 0) >= existingTier;
        if (shouldReplaceFoundry) {
            if (
                font.foundry !== rec.foundry ||
                Number(font.foundryTier || 0) !== Number(rec.foundryTier || 0) ||
                Boolean(font.verifiedFoundry) !== Boolean(rec.verifiedFoundry)
            ) {
                font.foundry = rec.foundry;
                font.foundryTier = Number(rec.foundryTier || 0);
                font.verifiedFoundry = Boolean(rec.verifiedFoundry);
                if (rec.foundrySource) font.foundrySource = rec.foundrySource;
                changed = true;
            }
        }
    }

    if (!font.designer && rec.designer && !isGarbageFoundry(rec.designer)) {
        font.designer = rec.designer;
        changed = true;
    }
    if (!font.foundryUrl && rec.foundryUrl) {
        font.foundryUrl = rec.foundryUrl;
        changed = true;
    }
    if (!font.behanceUrl && rec.behanceUrl) {
        font.behanceUrl = rec.behanceUrl;
        changed = true;
    }
    if (rec.fontsInUseUrl && !font.fontsInUseUrl) {
        font.fontsInUseUrl = rec.fontsInUseUrl;
        if (rec.fontsInUseCount) font.fontsInUseCount = Number(rec.fontsInUseCount);
        changed = true;
    }

    return changed;
}

function fmtEta(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "--:--";
    const s = Math.round(sec);
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function renderProgressBar(label, done, total, startMs, detail = "") {
    const width = 26;
    const safeTotal = Math.max(1, total);
    const pct = Math.min(1, done / safeTotal);
    const filled = Math.round(pct * width);
    const bar = "█".repeat(filled) + "░".repeat(width - filled);
    const elapsed = Math.max(0.1, (Date.now() - startMs) / 1000);
    const rate = done / elapsed;
    const eta = done > 0 && done < safeTotal ? fmtEta((safeTotal - done) / Math.max(0.01, rate)) : "00:00";
    const tail = detail ? ` | ${String(detail).slice(0, 26)}` : "";
    process.stdout.write(
        `\r${label} [${bar}] ${String(Math.round(pct * 100)).padStart(3)}% (${done}/${total}) ${rate.toFixed(1)}/s ETA ${eta}${tail}   `
    );
    if (done >= total) process.stdout.write("\n");
}

function readJsonGz(filePath) {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
}

function writeJsonGzAtomic(filePath, obj) {
    const raw = Buffer.from(JSON.stringify(obj), "utf8");
    const gz = zlib.gzipSync(raw);
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, gz);
    fs.renameSync(tmp, filePath);
    return {
        file: path.basename(filePath),
        bytes: gz.length,
        rawBytes: raw.length,
        sha256: crypto.createHash("sha256").update(gz).digest("hex"),
    };
}

function makeSnapshotId(iso) {
    return String(iso || new Date().toISOString()).replace(/[:.]/g, "-");
}

function rebuildShelvesAndPacksInPlace(allFonts, prevPopPacks, nowIso) {
    const nonArabic = allFonts.filter((f) => !isArabicCatalogFont(f));
    const arabicOnly = allFonts.filter((f) => isArabicCatalogFont(f));

    const sortFeat = [...nonArabic].sort(
        (a, b) => (b.popularity?.featuredScore || 0) - (a.popularity?.featuredScore || 0) || (b.popularity?.score || 0) - (a.popularity?.score || 0)
    );
    const sortPop = [...nonArabic].sort((a, b) => (b.popularity?.score || 0) - (a.popularity?.score || 0));
    const sortTrend = [...nonArabic].sort(
        (a, b) => (b.popularity?.trendingScore || 0) - (a.popularity?.trendingScore || 0) || (b.popularity?.score || 0) - (a.popularity?.score || 0)
    );
    const sortArPop = [...arabicOnly].sort((a, b) => (b.popularity?.arabicScore || 0) - (a.popularity?.arabicScore || 0));
    const sortArTrend = [...arabicOnly].sort(
        (a, b) => (b.popularity?.arabicTrendingScore || 0) - (a.popularity?.arabicTrendingScore || 0) || (b.popularity?.arabicScore || 0) - (a.popularity?.arabicScore || 0)
    );

    const pickIds = (arr, n = 36) => arr.slice(0, n).map((f) => f.canonicalId);
    const hasCat = (f, re) => (f.categories || []).some((c) => re.test(String(c)));

    const shelves = {
        ...(prevPopPacks?.shelves || {}),
        popularOverall: pickIds(sortPop, 36),
        trendingGlobal: pickIds(sortTrend, 36),
        featuredGlobal: pickIds(sortFeat, 36),
        popularArabic: pickIds(sortArPop, 36),
        trendingArabic: pickIds(sortArTrend, 36),
        displayHeadlines: pickIds(sortPop.filter((f) => hasCat(f, /display/i)), 36),
        sansSerif: pickIds(sortPop.filter((f) => hasCat(f, /^sans/i)), 36),
        serifEditorial: pickIds(sortPop.filter((f) => hasCat(f, /^serif/i)), 36),
        variableFonts: pickIds(sortPop.filter((f) => f.isVariable), 36),
    };

    const packs = Array.isArray(prevPopPacks?.packs)
        ? prevPopPacks.packs.map((pk) => {
              if (pk.id === "smart-top-25-trending-arabic") return { ...pk, fontIds: shelves.trendingArabic.slice(0, 25), fontCount: Math.min(25, shelves.trendingArabic.length) };
              if (pk.id === "smart-top-25-popular-global") return { ...pk, fontIds: shelves.popularOverall.slice(0, 25), fontCount: Math.min(25, shelves.popularOverall.length) };
              if (pk.id === "smart-variable-power-kit") return { ...pk, fontIds: shelves.variableFonts.slice(0, 25), fontCount: Math.min(25, shelves.variableFonts.length) };
              return pk;
          })
        : [];

    return {
        ...(prevPopPacks || { version: 1 }),
        generatedAt: nowIso,
        shelves,
        packs,
    };
}

function buildPythonExtractorSource() {
    return `
import io, json, os, shutil, subprocess, sys, tarfile, tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed

sys.path.insert(0, sys.argv[2])
import extract_font_meta as efm
from fontTools.ttLib import TTFont

SEVEN_ZIP_EXE = r"C:\\Program Files\\7-Zip\\7z.exe"
FONT_MAGIC = (b"\\x00\\x01\\x00\\x00", b"OTTO", b"true", b"ttcf")

def inspect_woff2_bytes(data):
    tt = TTFont(io.BytesIO(data), lazy=True)
    try:
        nt = tt["name"] if "name" in tt else None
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
        if nt is not None:
            out["family"] = efm.read_name_record(nt, 1)
            out["preferredFamily"] = efm.read_name_record(nt, 16)
            out["copyright"] = efm.read_name_record(nt, 0)
            out["manufacturer"] = efm.read_name_record(nt, 8)
            out["designer"] = efm.read_name_record(nt, 9)
            out["vendorUrl"] = efm.read_name_record(nt, 11)
            out["designerUrl"] = efm.read_name_record(nt, 12)
        if "OS/2" in tt:
            try:
                out["achVendID"] = str(tt["OS/2"].achVendID or "").replace("\\x00", "").strip()
            except Exception:
                pass
        return out
    finally:
        tt.close()

def pick_member(names):
    def score(n):
        b = os.path.basename(n).lower()
        s = 20
        if "-latin-" in b and "-ext-" not in b: s -= 10
        elif "-arabic-" in b: s -= 8
        elif "-ext-" in b: s += 10
        if "-400-" in b or "regular" in b: s -= 5
        if "-normal." in b: s -= 3
        if "italic" in b: s += 4
        return (s, len(b))
    return sorted(names, key=score)

def handle_item(item, tmp_root):
    cid = item["cid"]
    arc = item["archivePath"]
    source = item.get("source") or ""
    if not arc or not os.path.isfile(arc):
        return cid, None
    low = arc.lower()
    if low.endswith((".tgz", ".tar.gz")):
        try:
            with tarfile.open(arc, "r:gz") as tf:
                font_members = [m for m in tf.getmembers() if m.isfile() and m.name.lower().endswith((".ttf", ".otf", ".woff2"))]
                if not font_members:
                    return cid, None
                ordered = sorted(font_members, key=lambda m: (0 if "-latin-" in m.name.lower() and "-ext-" not in m.name.lower() else (1 if "-arabic-" in m.name.lower() else 2), 0 if "-400-" in m.name.lower() or "regular" in m.name.lower() else 1, 0 if "-normal." in m.name.lower() else 1, len(m.name)))
                for m in ordered[:3]:
                    src_f = tf.extractfile(m)
                    if src_f is None:
                        continue
                    data = src_f.read()
                    if len(data) < 128:
                        continue
                    try:
                        return cid, inspect_woff2_bytes(data)
                    except Exception:
                        continue
        except Exception:
            return cid, None
        return cid, None

    if low.endswith((".ttf", ".otf", ".woff2")):
        try:
            if low.endswith(".woff2"):
                with open(arc, "rb") as fp:
                    return cid, inspect_woff2_bytes(fp.read())
            return cid, efm.inspect_font_file(arc)
        except Exception:
            return cid, None

    # .zip / .rar / .7z on E:
    with open(arc, "rb") as fp:
        hdr = fp.read(4)
    if hdr in FONT_MAGIC:
        try:
            return cid, efm.inspect_font_file(arc)
        except Exception:
            return cid, None

    unp = os.path.join(tmp_root, "unp_" + cid)
    os.makedirs(unp, exist_ok=True)
    try:
        pws = ["dafontfile.org", ""] if "dafontfile" in source.lower() else ["", "dafontfile.org"]
        for pw in pws:
            subprocess.run([SEVEN_ZIP_EXE, "e", "-y", "-bd", f"-p{pw}", f"-o{unp}", arc, "*.ttf", "*.otf", "*.woff2", "-r"],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
            files = []
            for r, _, fns in os.walk(unp):
                if "__MACOSX" in r: continue
                for fn in fns:
                    if fn.startswith("._"): continue
                    if fn.lower().endswith((".ttf", ".otf", ".woff2")):
                        files.append(os.path.join(r, fn))
            if files:
                files.sort(key=lambda p: (0 if "regular" in os.path.basename(p).lower() else 1, 0 if p.lower().endswith((".ttf", ".otf")) else 1, len(os.path.basename(p))))
                for fp in files[:3]:
                    try:
                        if fp.lower().endswith(".woff2"):
                            with open(fp, "rb") as bf:
                                return cid, inspect_woff2_bytes(bf.read())
                        return cid, efm.inspect_font_file(fp)
                    except Exception:
                        continue
                break
        return cid, None
    finally:
        shutil.rmtree(unp, ignore_errors=True)

def main():
    items_path = sys.argv[1]
    out_path = sys.argv[3]
    tmp_root = sys.argv[4]
    os.environ["TEMP"] = tmp_root
    os.environ["TMP"] = tmp_root
    os.environ["TMPDIR"] = tmp_root
    tempfile.tempdir = tmp_root
    with open(items_path, "r", encoding="utf-8") as fp:
        items = json.load(fp)
    res = {}
    done = 0
    ok = 0
    total = len(items)
    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(handle_item, it, tmp_root) for it in items]
        for fut in as_completed(futs):
            cid, meta = fut.result()
            done += 1
            if meta:
                res[cid] = meta
                ok += 1
            print("PROG " + json.dumps({"done": done, "total": total, "ok": ok, "cid": cid}), flush=True)
    with open(out_path, "w", encoding="utf-8") as fp:
        json.dump(res, fp, ensure_ascii=False)

if __name__ == "__main__":
    main()
`;
}

function runCmd(cmd, args, env, { onStdoutLine = null, stream = false } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"] });
        let buf = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
            const txt = chunk.toString("utf8");
            if (stream) process.stdout.write(txt);
            if (onStdoutLine) {
                buf += txt;
                let idx;
                while ((idx = buf.indexOf("\n")) >= 0) {
                    const line = buf.slice(0, idx).trim();
                    buf = buf.slice(idx + 1);
                    if (line) onStdoutLine(line);
                }
            }
        });
        child.stderr.on("data", (chunk) => {
            const txt = chunk.toString("utf8");
            stderr += txt;
            if (stream) process.stderr.write(txt);
        });
        child.on("error", reject);
        child.on("close", (code) => {
            if (onStdoutLine && buf.trim()) onStdoutLine(buf.trim());
            if (code !== 0) reject(new Error(`${path.basename(cmd)} exited ${code}: ${stderr.slice(-600)}`));
            else resolve();
        });
    });
}

async function runBackfillManifest(manifestPath) {
    if (!fs.existsSync(manifestPath)) {
        throw new Error(`Manifest not found: ${manifestPath}`);
    }
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const runTmp = path.join(E_V3_CACHE, "tmp_pipeline", `foundry_bf_${ts}`);
    fs.mkdirSync(runTmp, { recursive: true });
    const eEnv = { ...process.env, TEMP: runTmp, TMP: runTmp, TMPDIR: runTmp };
    process.env.TEMP = runTmp;
    process.env.TMP = runTmp;
    process.env.TMPDIR = runTmp;

    try {
        const dl = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        const baseRoot = dl.outputRoot || path.dirname(manifestPath);
        const items = [];
        for (const e of dl.files || []) {
            const cid = e.canonicalId || e.cid;
            if (!cid) continue;
            const rel = e.file || e.destPath || "";
            const cands = [
                e.archivePath,
                path.isAbsolute(rel) ? rel : path.join(baseRoot, rel),
                path.join(E_ARCHIVES, rel),
            ].filter(Boolean);
            const found = cands.find((p) => fs.existsSync(p));
            if (found) items.push({ cid, source: e.source || "", archivePath: found });
        }
        console.log(`[foundry_enricher] Extracting OpenType metadata for ${items.length} archives on E:...`);
        const itemsPath = path.join(runTmp, "items.json");
        const metaOutPath = path.join(runTmp, "ot_meta.json");
        const pyPath = path.join(runTmp, "extract_batch_meta.py");
        fs.writeFileSync(itemsPath, JSON.stringify(items));
        fs.writeFileSync(pyPath, buildPythonExtractorSource());

        const t0 = Date.now();
        await runCmd("python", [pyPath, itemsPath, __dirname, metaOutPath, runTmp], eEnv, {
            onStdoutLine: (line) => {
                if (line.startsWith("PROG ")) {
                    try {
                        const p = JSON.parse(line.slice(5));
                        renderProgressBar("  [OT Meta]", p.done, p.total, t0, `${p.cid} (ok:${p.ok})`);
                    } catch {}
                }
            },
        });

        const otMetaMap = JSON.parse(fs.readFileSync(metaOutPath, "utf8"));
        const { masterCat, verifiedIndex, fiuCache } = loadFoundryCaches();
        const rawCatalog = readJsonGz(CATALOG_PATH);
        const isEnvelope = !Array.isArray(rawCatalog) && Array.isArray(rawCatalog.fonts);
        const allFonts = isEnvelope ? rawCatalog.fonts : rawCatalog;
        const deltaSet = new Set(items.map((it) => it.cid));

        const nonDeltaPopBefore = new Map();
        for (const f of allFonts) {
            if (!deltaSet.has(f.canonicalId)) {
                nonDeltaPopBefore.set(f.canonicalId, JSON.stringify(f.popularity || {}));
            }
        }

        let enrichedChanged = 0;
        for (const f of allFonts) {
            if (!deltaSet.has(f.canonicalId)) continue;
            const meta = otMetaMap[f.canonicalId] || null;
            const rec = resolveFoundryFromMeta({ fam: f, meta, masterCat, verifiedIndex, fiuCache });
            if (applyFoundryEnrichmentToFont(f, rec)) enrichedChanged++;
        }

        // Re-score ONLY delta fonts incrementally so foundry tier boosts take effect
        const nowIso = new Date().toISOString();
        const cachedSignals = loadCachedRankingSignals();
        const existingIconByKey = buildLatinIconLookup(allFonts.filter((f) => !deltaSet.has(f.canonicalId)));
        let reranked = 0;
        for (const f of allFonts) {
            if (!deltaSet.has(f.canonicalId)) continue;
            const scored = scoreSingleFontIncremental({
                font: f,
                cachedSignals,
                nowIso,
                existingIconByKey,
                adaptiveWindowMonths: 48,
            });
            if (scored) {
                f.popularity = { ...scored, firstSeenAt: f.popularity?.firstSeenAt || nowIso };
                reranked++;
            }
        }

        for (const f of allFonts) {
            if (deltaSet.has(f.canonicalId)) continue;
            if (nonDeltaPopBefore.get(f.canonicalId) !== JSON.stringify(f.popularity || {})) {
                throw new Error(`CRITICAL: Non-delta font ${f.canonicalId} popularity mutated!`);
            }
        }

        // Recompute rankOverall and rankArabic cleanly
        const nonArabicSorted = allFonts
            .filter((f) => !isArabicCatalogFont(f))
            .sort((a, b) => (b.popularity?.featuredScore || 0) - (a.popularity?.featuredScore || 0) || (b.popularity?.score || 0) - (a.popularity?.score || 0));
        nonArabicSorted.forEach((f, idx) => {
            if (!f.popularity) f.popularity = {};
            f.popularity.rankOverall = idx + 1;
            f.popularity.rankArabic = null;
        });
        const arabicSorted = allFonts
            .filter((f) => isArabicCatalogFont(f))
            .sort((a, b) => (b.popularity?.arabicFeaturedScore || 0) - (a.popularity?.arabicFeaturedScore || 0) || (b.popularity?.arabicScore || 0) - (a.popularity?.arabicScore || 0));
        arabicSorted.forEach((f, idx) => {
            if (!f.popularity) f.popularity = {};
            f.popularity.rankArabic = idx + 1;
        });

        const prevPopPacks = fs.existsSync(POP_PACKS_PATH) ? readJsonGz(POP_PACKS_PATH) : { version: 1, shelves: {}, packs: [] };
        const nextPopPacks = rebuildShelvesAndPacksInPlace(allFonts, prevPopPacks, nowIso);
        const nextFoundryDb = buildFoundryDbPayload(allFonts, verifiedIndex);

        const catalogMeta = writeJsonGzAtomic(CATALOG_PATH, isEnvelope ? { ...rawCatalog, generatedAt: nowIso, totalFonts: allFonts.length, fonts: allFonts } : allFonts);
        const popPacksMeta = writeJsonGzAtomic(POP_PACKS_PATH, nextPopPacks);
        const foundryDbMeta = writeJsonGzAtomic(FOUNDRY_DB_PATH, nextFoundryDb);

        const prevManifest = fs.existsSync(MANIFEST_PATH) ? JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) : {};
        const nextManifest = {
            ...prevManifest,
            snapshotId: makeSnapshotId(nowIso),
            generatedAt: nowIso,
            counts: {
                ...(prevManifest.counts || {}),
                canonicalFonts: allFonts.length,
                arabicFonts: arabicSorted.length,
                foundries: nextFoundryDb.totalFoundries,
                packs: Array.isArray(nextPopPacks.packs) ? nextPopPacks.packs.length : (prevManifest.counts?.packs || 0),
            },
            files: {
                ...(prevManifest.files || {}),
                catalogMaster: {
                    ...((prevManifest.files && prevManifest.files.catalogMaster) || {}),
                    file: catalogMeta.file,
                    bytes: catalogMeta.bytes,
                    rawBytes: catalogMeta.rawBytes,
                    sha256: catalogMeta.sha256,
                },
                popularityAndPacks: {
                    file: popPacksMeta.file,
                    bytes: popPacksMeta.bytes,
                    rawBytes: popPacksMeta.rawBytes,
                    sha256: popPacksMeta.sha256,
                },
                foundryDb: {
                    file: foundryDbMeta.file,
                    bytes: foundryDbMeta.bytes,
                    rawBytes: foundryDbMeta.rawBytes,
                    sha256: foundryDbMeta.sha256,
                },
            },
            checksums: {
                ...(prevManifest.checksums || {}),
                "catalog_master.json.gz": catalogMeta.sha256,
                "popularity_and_packs.json.gz": popPacksMeta.sha256,
                "foundry_db.json.gz": foundryDbMeta.sha256,
            },
        };
        const manTmp = `${MANIFEST_PATH}.tmp`;
        fs.writeFileSync(manTmp, JSON.stringify(nextManifest, null, 2));
        fs.renameSync(manTmp, MANIFEST_PATH);

        console.log(`[foundry_enricher] Updated ${enrichedChanged}/${items.length} fonts | re-ranked=${reranked} | non-delta untouched=${nonDeltaPopBefore.size} | totalFoundries=${nextFoundryDb.totalFoundries}`);
        await runCmd(process.execPath, [VERIFY_JS], eEnv, { stream: true });
    } finally {
        try {
            fs.rmSync(runTmp, { recursive: true, force: true });
        } catch {}
    }
}

if (require.main === module) {
    const arg = process.argv.slice(2).find((a) => a.startsWith("--backfill-manifest="));
    if (!arg) {
        console.error("Usage: node catalog-builder/src/foundry_enricher.js --backfill-manifest=<path>");
        process.exit(1);
    }
    const manifestPath = arg.slice("--backfill-manifest=".length).replace(/^["']|["']$/g, "");
    runBackfillManifest(manifestPath).catch((err) => {
        console.error("[foundry_enricher] FATAL:", err?.message || err);
        process.exit(1);
    });
}

module.exports = {
    loadFoundryCaches,
    resolveFoundryFromMeta,
    applyFoundryEnrichmentToFont,
};
