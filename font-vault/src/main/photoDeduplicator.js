const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

let electronNativeImage = null;
try {
    const el = require("electron");
    if (el && el.nativeImage && typeof el.nativeImage.createFromPath === "function") {
        electronNativeImage = el.nativeImage;
    }
} catch {}

const FAST_W = 16;
const FAST_H = 16;
const FINE_W = 64;
const FINE_H = 64;
const FP_CACHE = new Map(); // cacheKey -> fingerprint

function getFileSha256(filePath) {
    const buf = fs.readFileSync(filePath);
    return crypto.createHash("sha256").update(buf).digest("hex");
}

function computePhotoFingerprint(filePath) {
    if (!filePath || !fs.existsSync(filePath)) return null;
    let stat;
    try {
        stat = fs.statSync(filePath);
    } catch {
        return null;
    }
    if (!stat.isFile() || stat.size === 0) return null;

    const resolved = path.resolve(filePath);
    const cacheKey = `${resolved}|${stat.size}|${Math.round(stat.mtimeMs)}`;
    if (FP_CACHE.has(cacheKey)) return FP_CACHE.get(cacheKey);

    let sha256 = "";
    try {
        sha256 = getFileSha256(resolved);
    } catch {
        return null;
    }

    let origW = 0;
    let origH = 0;
    let rgb = null; // 16x16 RGB fast pre-filter

    if (electronNativeImage) {
        try {
            const img = electronNativeImage.createFromPath(resolved);
            if (img && !img.isEmpty()) {
                const sz = img.getSize();
                origW = sz.width || 0;
                origH = sz.height || 0;
                const resized = img.resize({ width: FAST_W, height: FAST_H, quality: "good" });
                const bmp = resized.toBitmap();
                if (bmp && bmp.length >= FAST_W * FAST_H * 4) {
                    rgb = new Uint8Array(FAST_W * FAST_H * 3);
                    for (let i = 0; i < FAST_W * FAST_H; i++) {
                        rgb[i * 3] = bmp[i * 4 + 2];
                        rgb[i * 3 + 1] = bmp[i * 4 + 1];
                        rgb[i * 3 + 2] = bmp[i * 4];
                    }
                }
            }
        } catch {}
    }

    const fp = {
        path: resolved,
        size: stat.size,
        origW,
        origH,
        pixels: origW * origH,
        sha256,
        rgb,
        _fineRgb: null, // Computed lazily ONLY when 16x16 passes
    };
    if (FP_CACHE.size > 8000) FP_CACHE.clear();
    FP_CACHE.set(cacheKey, fp);
    return fp;
}

function getFineRgb(fp) {
    if (!fp || !electronNativeImage) return null;
    if (fp._fineRgb) return fp._fineRgb;
    try {
        const img = electronNativeImage.createFromPath(fp.path);
        if (!img || img.isEmpty()) return null;
        const resized = img.resize({ width: FINE_W, height: FINE_H, quality: "good" });
        const bmp = resized.toBitmap();
        if (!bmp || bmp.length < FINE_W * FINE_H * 4) return null;
        const out = new Uint8Array(FINE_W * FINE_H * 3);
        for (let i = 0; i < FINE_W * FINE_H; i++) {
            out[i * 3] = bmp[i * 4 + 2];
            out[i * 3 + 1] = bmp[i * 4 + 1];
            out[i * 3 + 2] = bmp[i * 4];
        }
        fp._fineRgb = out;
        return out;
    } catch {
        return null;
    }
}

function arePhotosDuplicate(fpA, fpB) {
    if (!fpA || !fpB) return false;
    // 1. Exact byte-for-byte duplicate (different filename, identical content)
    if (fpA.sha256 && fpB.sha256 && fpA.sha256 === fpB.sha256) return true;

    // 2. Fast 16x16 perceptual gate (rejects 99%+ of non-duplicates instantly)
    if (!fpA.rgb || !fpB.rgb || !fpA.origW || !fpA.origH || !fpB.origW || !fpB.origH) {
        return false;
    }

    const arA = fpA.origW / fpA.origH;
    const arB = fpB.origW / fpB.origH;
    const arDiff = Math.abs(arA - arB) / Math.max(arA, arB);
    if (arDiff > 0.045) return false;

    let fastSum = 0;
    for (let i = 0; i < fpA.rgb.length; i++) {
        fastSum += Math.abs(fpA.rgb[i] - fpB.rgb[i]);
    }
    if (fastSum / fpA.rgb.length > 10.0) return false;

    // 3. High-resolution 64x64 verification (prevents text/layout false positives like Regular vs Bold slides)
    const fineA = getFineRgb(fpA);
    const fineB = getFineRgb(fpB);
    if (!fineA || !fineB) return false;

    let fineSum = 0;
    let outlierPixels = 0;
    const totalPixels = FINE_W * FINE_H;
    for (let p = 0; p < totalPixels; p++) {
        const base = p * 3;
        const dr = Math.abs(fineA[base] - fineB[base]);
        const dg = Math.abs(fineA[base + 1] - fineB[base + 1]);
        const db = Math.abs(fineA[base + 2] - fineB[base + 2]);
        const pxDiff = (dr + dg + db) / 3;
        fineSum += pxDiff;
        if (pxDiff > 28) outlierPixels++;
    }

    const fineMAD = fineSum / totalPixels;
    const outlierRatio = outlierPixels / totalPixels;
    // Allow minor JPEG compression artifacts (< 2.5% shifted pixels and overall MAD <= 6.5)
    if (fineMAD > 6.5 || outlierRatio > 0.025) return false;

    // Local 8x8 tile MAD across 64x64 grid catches single-word differences on clean backgrounds
    for (let ty = 0; ty < 8; ty++) {
        for (let tx = 0; tx < 8; tx++) {
            let tileSum = 0;
            for (let py = 0; py < 8; py++) {
                for (let px = 0; px < 8; px++) {
                    const base = ((ty * 8 + py) * FINE_W + (tx * 8 + px)) * 3;
                    tileSum +=
                        (Math.abs(fineA[base] - fineB[base]) +
                            Math.abs(fineA[base + 1] - fineB[base + 1]) +
                            Math.abs(fineA[base + 2] - fineB[base + 2])) /
                        3;
                }
            }
            if (tileSum / 64 > 14.0) return false;
        }
    }

    return true;
}

/**
 * Scores a thumbnail path so when duplicates exist, the highest-resolution,
 * local-first copy is always preserved.
 */
function scoreThumbnailCandidate(fp, filePath) {
    const low = String(filePath || "").toLowerCase();
    const isWeb = low.includes("web_thumbnails");
    const isTelegram = path.basename(low).startsWith("tg_");
    const isLossless = low.endsWith(".png") || low.endsWith(".webp");
    let score = 0;
    if (!isWeb) score += 1e12;
    if (isTelegram) score += 5e11;
    score += (fp?.pixels || 0) * 1000;
    if (isLossless) score += 1e8;
    score += fp?.size || 0;
    return score;
}

/**
 * Deduplicates thumbnails within a single font family object, returning list of
 * removed duplicate paths so orphaned cache files can be cleaned up safely.
 */
function deduplicateFamilyThumbnails(fam) {
    const raw = [];
    if (Array.isArray(fam.thumbnails)) raw.push(...fam.thumbnails);
    if (fam.posterPath && !raw.includes(fam.posterPath)) raw.push(fam.posterPath);

    const uniquePaths = Array.from(new Set(raw.filter((tp) => tp && fs.existsSync(tp))));
    if (uniquePaths.length <= 1) {
        const clean = uniquePaths;
        const changed = (fam.thumbnails || []).length !== clean.length || (clean[0] || "") !== (fam.posterPath || "");
        fam.thumbnails = clean;
        fam.posterPath = clean[0] || "";
        return { removedPaths: [], changed };
    }

    const entries = uniquePaths
        .map((tp) => {
            const fp = computePhotoFingerprint(tp);
            return {
                path: tp,
                fp,
                score: scoreThumbnailCandidate(fp, tp),
            };
        })
        .sort((a, b) => b.score - a.score);

    const kept = [];
    const removedPaths = [];

    for (const item of entries) {
        const dupOf = kept.find((k) => k.path === item.path || arePhotosDuplicate(k.fp, item.fp));
        if (dupOf) {
            removedPaths.push(item.path);
        } else {
            kept.push(item);
        }
    }

    const keptSet = new Set(kept.map((k) => k.path));
    const orderedKept = uniquePaths.filter((p) => keptSet.has(p));

    const changed =
        removedPaths.length > 0 ||
        orderedKept.length !== (fam.thumbnails || []).length ||
        (orderedKept[0] || "") !== (fam.posterPath || "");

    fam.thumbnails = orderedKept;
    fam.posterPath = orderedKept[0] || "";
    return { removedPaths, changed };
}

function isInsideVaultThumbCache(targetPath, vaultDataDir) {
    if (!targetPath || !vaultDataDir) return false;
    try {
        const resTarget = path.resolve(targetPath).toLowerCase();
        const postersDir = (path.join(path.resolve(vaultDataDir), "posters") + path.sep).toLowerCase();
        const webDir = (path.join(path.resolve(vaultDataDir), "web_thumbnails") + path.sep).toLowerCase();
        return resTarget.startsWith(postersDir) || resTarget.startsWith(webDir);
    } catch {
        return false;
    }
}

/**
 * Scans all families in vault_db.json, removes exact & visually identical
 * duplicate photos inside each family, deletes orphaned cache files in
 * posters/ or web_thumbnails/, and returns exact counts.
 */
function deduplicateDatabasePhotos(db, vaultDataDir) {
    let touchedFamilies = 0;
    let removedCount = 0;
    const candidateOrphans = new Set();

    for (const fam of db.families || []) {
        const res = deduplicateFamilyThumbnails(fam);
        if (res.changed) touchedFamilies++;
        if (res.removedPaths.length > 0) {
            removedCount += res.removedPaths.length;
            for (const p of res.removedPaths) {
                candidateOrphans.add(p);
            }
        }
    }

    const activeRefs = new Set();
    for (const fam of db.families || []) {
        for (const tp of fam.thumbnails || []) {
            if (tp) activeRefs.add(path.resolve(tp).toLowerCase());
        }
        if (fam.posterPath) activeRefs.add(path.resolve(fam.posterPath).toLowerCase());
        if (fam.packPosterPath) activeRefs.add(path.resolve(fam.packPosterPath).toLowerCase());
    }

    let deletedOrphanFiles = 0;
    for (const orphan of candidateOrphans) {
        if (!isInsideVaultThumbCache(orphan, vaultDataDir)) continue;
        if (activeRefs.has(path.resolve(orphan).toLowerCase())) continue;
        try {
            if (fs.existsSync(orphan)) {
                fs.unlinkSync(orphan);
                deletedOrphanFiles++;
            }
        } catch {}
    }

    return {
        touchedFamilies,
        removedCount,
        deletedOrphanFiles,
    };
}

module.exports = {
    computePhotoFingerprint,
    arePhotosDuplicate,
    deduplicateFamilyThumbnails,
    deduplicateDatabasePhotos,
};
