const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const BLOCKED_SHA1S = new Set(["3883c18b815cc5ba4722ffe9ee4fec53ae383d32"]);

const BLOCKED_URL_PATTERNS = [
    /300x250-banner/i,
    /unique-fonts-by-sellers/i,
    /explore-fonts-banner/i,
    /creative-market-banner/i,
    /(?:^|[/_-])banner-ad(?:[._-]|$)/i,
];

function ensureDir(dir) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function sha256Buffer(buf) {
    return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha1Buffer(buf) {
    return crypto.createHash("sha1").update(buf).digest("hex");
}

function writeFileAtomic(filePath, contentBufferOrString) {
    ensureDir(path.dirname(filePath));
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, contentBufferOrString);
    fs.renameSync(tmp, filePath);
}

function writeJsonGzAtomic(filePath, obj) {
    const json = JSON.stringify(obj);
    const gz = zlib.gzipSync(Buffer.from(json, "utf8"), { level: 6 });
    writeFileAtomic(filePath, gz);
    return {
        file: path.basename(filePath),
        bytes: gz.length,
        rawBytes: Buffer.byteLength(json, "utf8"),
        sha256: sha256Buffer(gz),
    };
}

function slugifyFamilyKey(name) {
    return String(name || "")
        .toLowerCase()
        .replace(/&/g, "and")
        .replace(/['’]/g, "")
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function normalizeFamilyDisplayName(name) {
    return String(name || "")
        .replace(/\b(otf|ttf|woff2?|zip|rar)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * Normalizes a font family name into a deduplication key so identical fonts
 * across Google Fonts, Fontsource, Fontshare, FontsHub, FondFont, and external
 * mirrors collapse cleanly onto one canonicalId without merging genuinely
 * different families (e.g., "IBM Plex Sans" vs "IBM Plex Sans Arabic").
 */
function normalizeCanonicalKey(name) {
    let clean = String(name || "")
        .replace(/\b(?:free\s+download|full\s+family|font\s+family|typeface)\b/gi, " ")
        .replace(/\s*\([^)]*(?:free|otf|ttf|woff2?|arabic|latin|cyrillic|v\d[\d.]*)[^)]*\)/gi, " ")
        .replace(/\b(?:variable\s*font|vf|pro\s+family|complete\s+family)\b/gi, " ")
        .replace(/\bv\d+(?:\.\d+)*\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();

    let slug = slugifyFamilyKey(clean);
    slug = slug.replace(/-(?:font|fonts|typeface|family|free|otf|ttf|vf|variable)$/g, "");
    return slug || slugifyFamilyKey(name);
}

function isBlockedPromoUrl(url) {
    if (!url) return false;
    const str = String(url);
    return BLOCKED_URL_PATTERNS.some((rx) => rx.test(str));
}

function isSecurityBlockHtml(text, status) {
    if ([401, 403, 406, 429, 503].includes(status)) return true;
    if (
        text &&
        /cf-browser-verification|challenges\.cloudflare|turnstile|Just a moment\.\.\.|Access denied \| .*cloudflare|Attention Required! \| Cloudflare|Wordfence|Too Many Requests/i.test(
            text.slice(0, 4000)
        )
    ) {
        return true;
    }
    return false;
}

async function fetchJsonSafe(url, { timeoutMs = 20000, headers = {} } = {}) {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, ...headers },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if ([401, 403, 406, 429, 503].includes(res.status)) {
        const err = new Error(`HTTP ${res.status} rate/security limit for ${url}`);
        err.isSecurityBlock = true;
        err.status = res.status;
        throw err;
    }
    const text = await res.text();
    if (isSecurityBlockHtml(text, res.status)) {
        const err = new Error(`Security challenge for ${url}`);
        err.isSecurityBlock = true;
        err.status = res.status;
        throw err;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return JSON.parse(text);
}

async function fetchTextSafe(url, { timeoutMs = 15000, headers = {} } = {}) {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, ...headers },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if ([401, 403, 406, 429, 503].includes(res.status)) {
        const err = new Error(`HTTP ${res.status} rate/security limit for ${url}`);
        err.isSecurityBlock = true;
        err.status = res.status;
        throw err;
    }
    const text = await res.text();
    if (isSecurityBlockHtml(text, res.status)) {
        const err = new Error(`Security challenge for ${url}`);
        err.isSecurityBlock = true;
        err.status = res.status;
        throw err;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return text;
}

async function runWithConcurrency(items, concurrency, worker) {
    const conc = Math.max(1, Number(concurrency) || 4);
    let idx = 0;
    const workers = Array.from({ length: Math.min(conc, items.length) }, async () => {
        while (idx < items.length) {
            const cur = idx++;
            await worker(items[cur], cur);
        }
    });
    await Promise.all(workers);
}

function shardBucket(key, total) {
    if (!total || total <= 1) return 0;
    let h = 2166136261;
    const s = String(key || "");
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0) % total;
}

module.exports = {
    USER_AGENT,
    BLOCKED_SHA1S,
    ensureDir,
    sha256Buffer,
    sha1Buffer,
    writeFileAtomic,
    writeJsonGzAtomic,
    slugifyFamilyKey,
    normalizeFamilyDisplayName,
    normalizeCanonicalKey,
    shardBucket,
    isBlockedPromoUrl,
    isSecurityBlockHtml,
    fetchJsonSafe,
    fetchTextSafe,
    runWithConcurrency,
};
