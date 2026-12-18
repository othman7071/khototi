const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const sharp = require("sharp");
const {
    USER_AGENT,
    BLOCKED_SHA1S,
    ensureDir,
    sha1Buffer,
    writeFileAtomic,
    isBlockedPromoUrl,
    runWithConcurrency,
} = require("./utils");

const execFileAsync = promisify(execFile);

// Perceptual 16x16 RGB signature matching promoBlocklist.js (Creative Market 300x250 promo banner)
const BLOCKED_PROMO_SIG = [113,138,197,113,138,197,117,141,199,111,137,195,111,137,196,119,142,199,116,139,198,111,136,195,117,140,199,113,138,196,110,137,195,118,141,199,112,137,196,112,138,196,119,142,200,112,137,196,110,136,195,115,140,198,111,137,196,111,137,196,115,139,197,117,141,199,112,137,196,112,138,196,120,141,199,112,137,196,112,137,194,115,129,160,111,136,193,115,139,197,119,141,199,111,137,196,111,137,196,116,140,198,111,137,196,117,140,199,112,138,196,116,140,198,111,137,196,116,140,198,117,140,199,112,137,196,127,143,173,175,165,101,127,142,166,118,141,199,115,139,197,111,137,196,118,141,199,113,138,197,111,137,196,120,143,199,163,179,215,114,139,197,111,137,196,119,141,200,114,139,197,116,137,180,147,154,152,207,192,111,141,147,144,120,139,182,112,138,195,111,137,196,120,142,200,112,137,196,111,137,196,142,162,207,177,190,220,112,137,196,111,137,196,118,141,199,190,199,219,178,171,127,176,166,113,175,164,109,169,159,108,171,163,119,194,203,219,110,135,192,125,146,201,132,153,202,133,153,203,132,152,204,132,153,203,131,153,201,132,153,202,124,147,200,212,218,232,241,242,239,239,240,238,238,239,237,238,239,237,239,240,237,219,223,230,83,93,120,124,145,201,133,155,202,140,160,205,148,166,209,130,152,202,134,155,204,133,154,203,132,153,203,212,218,232,197,208,220,206,216,225,189,202,217,196,208,220,198,210,221,216,219,225,85,95,123,120,142,200,126,149,202,145,165,207,145,165,206,162,177,211,158,175,212,139,158,206,119,142,200,210,217,230,185,200,215,199,211,221,181,196,212,178,195,211,178,195,211,211,213,217,92,104,140,121,143,200,135,155,205,141,160,206,136,155,205,139,158,206,139,158,206,136,156,205,117,142,197,205,214,227,198,221,222,204,224,225,220,227,230,206,225,226,219,232,231,204,206,206,100,116,159,116,140,197,138,158,205,137,157,205,130,151,202,135,156,204,137,156,206,134,155,203,123,146,200,203,213,226,200,222,223,197,220,222,194,218,221,193,218,220,200,222,223,186,190,189,108,126,175,112,137,196,103,128,184,101,127,183,101,126,182,101,127,183,105,130,185,101,127,183,107,133,190,208,215,227,202,222,223,198,220,222,207,224,226,217,230,230,229,236,234,166,167,169,113,134,187,107,133,191,102,125,170,125,144,181,122,141,179,119,138,177,122,142,179,103,125,169,104,128,183,209,216,227,236,239,236,219,224,228,221,226,229,219,224,227,233,235,233,138,141,145,112,135,192,112,137,195,97,122,177,99,124,178,101,125,179,99,124,178,98,123,177,100,124,178,109,133,190,207,214,225,241,241,236,241,241,236,240,241,236,240,241,235,240,241,235,115,119,128,110,135,194,118,141,199,111,136,195,115,139,198,120,142,200,113,138,197,113,138,196,116,140,198,111,136,195,149,166,203,162,176,205,164,177,206,161,175,204,165,178,207,164,176,205,90,99,120,114,139,197,114,139,197,111,137,196,119,141,199,115,140,198,110,136,196,116,140,198,111,137,196,113,138,197,116,140,199,112,137,196,114,139,197,111,136,196,119,141,199,114,138,196,99,121,171,119,141,199,111,137,196,112,138,196,116,140,198,111,136,195,113,138,196,116,140,198,110,136,195,118,141,199,115,139,197,113,138,196,112,137,196,112,137,196,120,142,200,112,137,196,112,137,196,119,141,200];

async function computePerceptualRgb16(inputBuffer) {
    const raw = await sharp(inputBuffer)
        .resize(16, 16, { fit: "fill" })
        .removeAlpha()
        .raw()
        .toBuffer();
    if (raw.length < 768) return null;

    // Check against promo banner signature
    let diff = 0;
    for (let i = 0; i < 768; i++) {
        diff += Math.abs(raw[i] - BLOCKED_PROMO_SIG[i]);
    }
    if (diff / 768 < 12) return { isPromo: true, pHashKey: null };

    // Build quantized 4-bit-per-channel perceptual key for visual duplicate collapsing
    const quantized = Buffer.alloc(384);
    for (let i = 0; i < 384; i++) {
        const hi = raw[i * 2] >> 4;
        const lo = raw[i * 2 + 1] >> 4;
        quantized[i] = (hi << 4) | lo;
    }
    const pHashKey = sha1Buffer(quantized).slice(0, 14);
    return { isPromo: false, pHashKey };
}

async function loadImageBufferFromCandidate(candidate) {
    if (!candidate || isBlockedPromoUrl(candidate)) return null;
    if (/^https?:\/\//i.test(candidate)) {
        try {
            const res = await fetch(candidate, {
                headers: { "User-Agent": USER_AGENT },
                redirect: "follow",
                signal: AbortSignal.timeout(18000),
            });
            if (res.ok) {
                const ct = res.headers.get("content-type") || "";
                // Accept image/* as well as application/octet-stream (used by FontsHub .jfif files); reject HTML/JSON
                if (ct && !/image\/|octet-stream/i.test(ct)) {
                    return { transient: false, buf: null };
                }
                const buf = Buffer.from(await res.arrayBuffer());
                if (buf.length >= 256) return { transient: false, buf };
                return { transient: false, buf: null };
            }
            if (res.status === 404 || res.status === 410) {
                return { transient: false, buf: null };
            }
            if (res.status < 500 && res.status !== 429 && res.status !== 403) {
                return { transient: false, buf: null };
            }
            return { transient: true, buf: null };
        } catch {
            // Transient timeout or socket reset: do NOT permanently blacklist
            if (!/dafontfile\.org/i.test(candidate)) {
                return { transient: true, buf: null };
            }
        }

        // Fallback via Schannel curl.exe for Cloudflare TLS-sensitive hosts (e.g., dafontfile.org)
        if (/dafontfile\.org/i.test(candidate)) {
            try {
                const { stdout } = await execFileAsync(
                    "curl.exe",
                    ["-sSL", "-f", "-m", "15", "-A", USER_AGENT, candidate],
                    { encoding: "buffer", maxBuffer: 15 * 1024 * 1024 }
                );
                if (stdout && stdout.length >= 256 && !/^</.test(stdout.slice(0, 10).toString("utf8").trim())) {
                    return { transient: false, buf: stdout };
                }
            } catch {}
        }
        return { transient: true, buf: null };
    }
    if (fs.existsSync(candidate)) {
        const buf = fs.readFileSync(candidate);
        return { blockedOrRateLimited: false, buf: buf.length >= 256 ? buf : null };
    }
    return null;
}

/**
 * Processes verified poster candidates into perceptually deduplicated,
 * compressed 480px WebP thumbnails in `thumbsDir`, maintaining incremental
 * state in `builderState.posters`.
 */
async function processThumbnails({
    canonicalFonts = [],
    thumbsDir,
    builderState,
    thumbsLimit = 0,
    skipDownload = false,
    concurrency = 12,
    hostFilter = "all",
    onProgress = null,
} = {}) {
    ensureDir(thumbsDir);
    if (!builderState.posters) builderState.posters = {};
    if (!builderState.pHashToFile) builderState.pHashToFile = {};

    const stats = {
        reusedFromState: 0,
        newlyEncoded: 0,
        perceptualDeduped: 0,
        promoBlocked: 0,
        failed: 0,
        skippedCap: 0,
    };

    // Prioritize fast CDNs (VK, Psdly, DafontFile, local) before throttled FontsHub URLs
    const isSlowFontsHubOnly = (f) => f.posterCandidates.every((u) => /fontshub\.pro/i.test(String(u)));
    const workQueue = [...canonicalFonts]
        .filter((f) => Array.isArray(f.posterCandidates) && f.posterCandidates.length > 0)
        .sort((a, b) => {
            const slowDiff = Number(isSlowFontsHubOnly(a)) - Number(isSlowFontsHubOnly(b));
            if (slowDiff !== 0) return slowDiff;
            return (b.popularity?.score || 0) - (a.popularity?.score || 0);
        });

    let fetchedCount = 0;
    let lastProgressSent = 0;
    const maybeEmitProgress = () => {
        if (!onProgress) return;
        const totalDone = stats.newlyEncoded + stats.perceptualDeduped + stats.failed;
        if (totalDone - lastProgressSent >= 100) {
            lastProgressSent = totalDone;
            onProgress({ ...stats, totalTargets: targets.length });
        }
    };

    // Step A: Immediately assign any already-cached poster from incremental state
    const remaining = [];
    for (const fam of workQueue) {
        let assigned = false;
        for (const cand of fam.posterCandidates) {
            const cached = builderState.posters[cand];
            if (cached && cached.status === "ok" && cached.hash) {
                const webpPath = path.join(thumbsDir, `${cached.hash}.webp`);
                if (fs.existsSync(webpPath)) {
                    fam.thumbHash = cached.hash;
                    stats.reusedFromState++;
                    assigned = true;
                    break;
                }
            }
        }
        if (!assigned && !skipDownload) {
            if (hostFilter === "vk") {
                const hasVk = fam.posterCandidates.some((u) => /userapi\.com|vk\.com|vk\.ru/i.test(String(u)));
                if (hasVk) remaining.push(fam);
            } else if (hostFilter === "nonvk") {
                const hasNonVk = fam.posterCandidates.some((u) => !/userapi\.com|vk\.com|vk\.ru/i.test(String(u)));
                if (hasNonVk) remaining.push(fam);
            } else {
                remaining.push(fam);
            }
        }
    }

    const targets = thumbsLimit > 0 ? remaining.slice(0, thumbsLimit) : remaining;
    if (thumbsLimit > 0 && remaining.length > thumbsLimit) {
        stats.skippedCap = remaining.length - thumbsLimit;
    }

    await runWithConcurrency(targets, Math.max(1, Number(concurrency) || 12), async (fam) => {
        const candidates = fam.posterCandidates.filter((u) => {
            if (hostFilter === "vk") return /userapi\.com|vk\.com|vk\.ru/i.test(String(u));
            if (hostFilter === "nonvk") return !/userapi\.com|vk\.com|vk\.ru/i.test(String(u));
            return true;
        });
        for (const cand of candidates) {
            const existing = builderState.posters[cand];
            if (existing && (existing.status === "blocked" || existing.status === "failed")) {
                continue;
            }
            const loaded = await loadImageBufferFromCandidate(cand);
            if (!loaded || !loaded.buf) {
                if (loaded && !loaded.transient) {
                    builderState.posters[cand] = { status: "failed" };
                }
                stats.failed++;
                continue;
            }

            if (BLOCKED_SHA1S.has(sha1Buffer(loaded.buf))) {
                builderState.posters[cand] = { status: "blocked" };
                stats.promoBlocked++;
                continue;
            }

            try {
                const sig = await computePerceptualRgb16(loaded.buf);
                if (!sig) {
                    stats.failed++;
                    continue;
                }
                if (sig.isPromo) {
                    builderState.posters[cand] = { status: "blocked" };
                    stats.promoBlocked++;
                    continue;
                }

                let hash = builderState.pHashToFile[sig.pHashKey];
                if (hash && fs.existsSync(path.join(thumbsDir, `${hash}.webp`))) {
                    fam.thumbHash = hash;
                    builderState.posters[cand] = { status: "ok", hash };
                    stats.perceptualDeduped++;
                    return;
                }

                const webpBuf = await sharp(loaded.buf)
                    .resize({ width: 480, withoutEnlargement: true })
                    .webp({ quality: 80, effort: 4 })
                    .toBuffer();

                hash = sha1Buffer(webpBuf).slice(0, 12);
                const outFile = path.join(thumbsDir, `${hash}.webp`);
                writeFileAtomic(outFile, webpBuf);

                builderState.pHashToFile[sig.pHashKey] = hash;
                builderState.posters[cand] = { status: "ok", hash, bytes: webpBuf.length };
                fam.thumbHash = hash;
                stats.newlyEncoded++;
                fetchedCount++;
                maybeEmitProgress();
                return;
            } catch {
                builderState.posters[cand] = { status: "failed" };
                stats.failed++;
            }
        }
        maybeEmitProgress();
    });

    return stats;
}

module.exports = { processThumbnails };
