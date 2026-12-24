/**
 * Lightweight Local Poster URL + Image Disk Cache for Khototi Fonts.
 *
 * - Permanently persists verified poster URLs per canonicalId in
 *   `%APPDATA%/arabic-font-vault/saved_posters.json` so good hits never expire
 *   after 30 days or get wiped by cache version bumps.
 * - Lazily downloads poster image files into
 *   `%APPDATA%/arabic-font-vault/poster_images_cache/` in the background
 *   (never blocks UI rendering) and serves `file:///` URLs on subsequent loads.
 * - Enforces a strict 150 MB disk cap with automatic LRU eviction.
 * - Rejects HTTP errors, non-image responses, tiny < 2 KB placeholders, and
 *   both exact Behance empty-placeholder PNG fingerprints.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pathToFileURL } = require("url");
const { app } = require("electron");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MAX_CACHE_BYTES = 150 * 1024 * 1024; // 150 MB hard cap
const MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024; // 5 MB max per poster
const MIN_VALID_IMAGE_BYTES = 2048; // skip 1x1 pixels / empty responses
const MAX_CONCURRENT_DOWNLOADS = 8;

const BEHANCE_PLACEHOLDER_FINGERPRINTS = [
    { bytes: 6243, sha256: "b93335f60b26a80be66daf25144033e4b09b1abeee9812c56dbdcb2cb334952c" },
    { bytes: 3727, sha256: "cca810ed1fdc92fafb262e6fd9296a6e2675343c9d69e556e139d72bbd009358" },
];

const CT_EXT_MAP = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/avif": ".avif",
};

let initialized = false;
let storePath = null;
let imgDir = null;
let store = { version: 1, byFont: {}, byUrl: {}, deadUrls: {} };
let saveTimer = null;

let dlActive = 0;
const dlQueue = [];
const dlQueuedSet = new Set();

function ensureInit() {
    if (initialized) return;
    initialized = true;
    try {
        const userData = app.getPath("userData");
        storePath = path.join(userData, "saved_posters.json");
        imgDir = path.join(userData, "poster_images_cache");
        if (!fs.existsSync(imgDir)) fs.mkdirSync(imgDir, { recursive: true });
        if (fs.existsSync(storePath)) {
            const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
            if (parsed && typeof parsed === "object") {
                store = {
                    version: 1,
                    byFont: parsed.byFont && typeof parsed.byFont === "object" ? parsed.byFont : {},
                    byUrl: parsed.byUrl && typeof parsed.byUrl === "object" ? parsed.byUrl : {},
                    deadUrls: parsed.deadUrls && typeof parsed.deadUrls === "object" ? parsed.deadUrls : {},
                };
            }
        }
    } catch {
        store = { version: 1, byFont: {}, byUrl: {} };
    }
}

function scheduleSave() {
    if (saveTimer || !storePath) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        flushSave();
    }, 800);
    if (typeof saveTimer.unref === "function") saveTimer.unref();
}

function flushSave() {
    if (!storePath) return;
    try {
        const dir = path.dirname(storePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = `${storePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(store));
        fs.renameSync(tmp, storePath);
    } catch {
        // ignore write errors
    }
}

function normalizeId(raw) {
    return String(raw || "").replace(/^v8_/, "").trim();
}

function hashUrl(url) {
    return crypto.createHash("sha256").update(String(url)).digest("hex").slice(0, 32);
}

function toFileUrl(absPath) {
    try {
        return pathToFileURL(absPath).href;
    } catch {
        return "file:///" + String(absPath).replace(/\\/g, "/");
    }
}

function getCachedUrls(canonicalIdRaw) {
    ensureInit();
    const id = normalizeId(canonicalIdRaw);
    if (!id) return null;
    const rec = store.byFont[id];
    if (!rec || !Array.isArray(rec.urls) || rec.urls.length === 0) return null;
    return {
        urls: rec.urls,
        source: rec.source || "saved_local",
        updatedAt: Number(rec.updatedAt || rec.savedAt || 0),
    };
}

function touchUpdatedAt(canonicalIdRaw) {
    ensureInit();
    const id = normalizeId(canonicalIdRaw);
    if (!id || !store.byFont[id]) return;
    store.byFont[id].updatedAt = Date.now();
    scheduleSave();
}

function isUrlReferencedByOtherFont(url, skipId) {
    for (const [fid, rec] of Object.entries(store.byFont)) {
        if (fid === skipId) continue;
        if (Array.isArray(rec?.urls) && rec.urls.includes(url)) return true;
    }
    return false;
}

function deleteCachedImageForUrl(url) {
    const meta = store.byUrl[url];
    if (!meta) return;
    if (imgDir && meta.file) {
        try {
            const abs = path.join(imgDir, meta.file);
            if (fs.existsSync(abs)) fs.unlinkSync(abs);
        } catch {}
    }
    delete store.byUrl[url];
}

function saveUrls(canonicalIdRaw, urls, source = "promo_color") {
    ensureInit();
    const id = normalizeId(canonicalIdRaw);
    if (!id || !Array.isArray(urls)) return { added: [], removed: [] };
    const clean = urls.filter((u) => typeof u === "string" && /^https?:\/\//i.test(u));
    if (clean.length === 0) return { added: [], removed: [] };

    const nextUrls = [...new Set(clean)].slice(0, 5);
    const nextSet = new Set(nextUrls);
    const prevRec = store.byFont[id];
    const prevUrls = Array.isArray(prevRec?.urls) ? prevRec.urls : [];
    const prevSet = new Set(prevUrls);

    const added = nextUrls.filter((u) => !prevSet.has(u));
    const removed = prevUrls.filter((u) => !nextSet.has(u));

    store.byFont[id] = {
        urls: nextUrls,
        source: String(source || "promo_color"),
        savedAt: prevRec?.savedAt || Date.now(),
        updatedAt: Date.now(),
    };

    for (const oldUrl of removed) {
        if (!isUrlReferencedByOtherFont(oldUrl, id)) {
            deleteCachedImageForUrl(oldUrl);
        }
    }

    scheduleSave();
    return { added, removed };
}

function resolveCachedFileUrls(urls) {
    ensureInit();
    if (!Array.isArray(urls) || !imgDir) return [];
    const now = Date.now();
    let touched = false;
    const out = urls.map((u) => {
        if (typeof u !== "string" || !/^https?:\/\//i.test(u)) return u;
        const meta = store.byUrl[u];
        if (!meta || !meta.file) return u;
        const abs = path.join(imgDir, meta.file);
        if (!fs.existsSync(abs)) {
            delete store.byUrl[u];
            touched = true;
            return u;
        }
        meta.lastUsedAt = now;
        touched = true;
        return toFileUrl(abs);
    });
    if (touched) scheduleSave();
    return out;
}

function enforceDiskCap() {
    if (!imgDir) return;
    let totalBytes = 0;
    const entries = [];
    for (const [url, meta] of Object.entries(store.byUrl)) {
        if (!meta || !meta.file) continue;
        const b = Number(meta.bytes || 0);
        totalBytes += b;
        entries.push({ url, meta, bytes: b });
    }
    if (totalBytes <= MAX_CACHE_BYTES) return;
    entries.sort((a, b) => (Number(a.meta.lastUsedAt || 0) - Number(b.meta.lastUsedAt || 0)));
    for (const e of entries) {
        if (totalBytes <= MAX_CACHE_BYTES * 0.85) break;
        try {
            const abs = path.join(imgDir, e.meta.file);
            if (fs.existsSync(abs)) fs.unlinkSync(abs);
        } catch {}
        delete store.byUrl[e.url];
        totalBytes -= e.bytes;
    }
    scheduleSave();
}

function isBehancePlaceholder(buf, url) {
    if (!/^https:\/\/mir-s3-cdn-cf\.behance\.net\//i.test(url)) return false;
    if (!BEHANCE_PLACEHOLDER_FINGERPRINTS.some((fp) => fp.bytes === buf.length)) return false;
    const sha = crypto.createHash("sha256").update(buf).digest("hex");
    return BEHANCE_PLACEHOLDER_FINGERPRINTS.some((fp) => fp.bytes === buf.length && fp.sha256 === sha);
}

async function downloadOneImage(url) {
    ensureInit();
    if (!imgDir || !url || !/^https?:\/\//i.test(url)) return false;
    const existing = store.byUrl[url];
    if (existing?.file && fs.existsSync(path.join(imgDir, existing.file))) {
        return true;
    }
    try {
        const res = await fetch(url, {
            headers: { "User-Agent": USER_AGENT, Accept: "image/*,*/*" },
            redirect: "follow",
            signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return false;
        const ct = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (!ct.startsWith("image/")) return false;
        const cl = Number(res.headers.get("content-length") || 0);
        if (cl > MAX_SINGLE_FILE_BYTES) return false;

        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < MIN_VALID_IMAGE_BYTES || buf.length > MAX_SINGLE_FILE_BYTES) return false;
        if (isBehancePlaceholder(buf, url)) return false;

        const ext = CT_EXT_MAP[ct] || ".img";
        const file = `${hashUrl(url)}${ext}`;
        const abs = path.join(imgDir, file);
        const tmp = `${abs}.tmp`;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, abs);

        store.byUrl[url] = {
            file,
            bytes: buf.length,
            lastUsedAt: Date.now(),
        };
        enforceDiskCap();
        scheduleSave();
        return true;
    } catch {
        return false;
    }
}

function drainQueue() {
    while (dlActive < MAX_CONCURRENT_DOWNLOADS && dlQueue.length > 0) {
        const url = dlQueue.shift();
        dlQueuedSet.delete(url);
        dlActive++;
        downloadOneImage(url)
            .catch(() => {})
            .finally(() => {
                dlActive = Math.max(0, dlActive - 1);
                drainQueue();
            });
    }
}

function warmImagesInBackground(urls, maxPerFont = 3) {
    ensureInit();
    if (!Array.isArray(urls)) return;
    let added = 0;
    for (const u of urls) {
        if (added >= maxPerFont) break;
        if (typeof u !== "string" || !/^https?:\/\//i.test(u)) continue;
        if (store.byUrl[u]?.file && imgDir && fs.existsSync(path.join(imgDir, store.byUrl[u].file))) continue;
        if (dlQueuedSet.has(u)) continue;
        if (dlQueue.length >= 120) break;
        dlQueuedSet.add(u);
        dlQueue.push(u);
        added++;
    }
    if (added > 0) drainQueue();
}

function getCacheStats() {
    ensureInit();
    let totalBytes = 0;
    let fileCount = 0;
    for (const meta of Object.values(store.byUrl)) {
        if (meta?.file) {
            fileCount++;
            totalBytes += Number(meta.bytes || 0);
        }
    }
    return {
        savedFonts: Object.keys(store.byFont).length,
        cachedImages: fileCount,
        totalMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
        maxMB: Number((MAX_CACHE_BYTES / (1024 * 1024)).toFixed(0)),
    };
}

function isBehanceCdnUrl(url) {
    return /^https:\/\/mir-s3-cdn-cf\.behance\.net\//i.test(String(url || ""));
}

async function isBehancePlaceholderOrDead(url) {
    ensureInit();
    if (!isBehanceCdnUrl(url)) return false;
    if (store.deadUrls?.[url]) return true;
    try {
        const hr = await fetch(url, {
            method: "HEAD",
            headers: { "User-Agent": USER_AGENT },
            redirect: "follow",
            signal: AbortSignal.timeout(2500),
        });
        if (hr.status === 404 || hr.status === 410) {
            store.deadUrls[url] = Date.now();
            scheduleSave();
            return true;
        }
        const ct = String(hr.headers.get("content-type") || "").toLowerCase();
        const cl = Number(hr.headers.get("content-length") || 0);
        if (ct.includes("image/png") && BEHANCE_PLACEHOLDER_FINGERPRINTS.some((fp) => fp.bytes === cl)) {
            const gr = await fetch(url, {
                headers: { "User-Agent": USER_AGENT },
                redirect: "follow",
                signal: AbortSignal.timeout(3000),
            });
            const buf = Buffer.from(await gr.arrayBuffer());
            if (isBehancePlaceholder(buf, url)) {
                store.deadUrls[url] = Date.now();
                scheduleSave();
                return true;
            }
        }
        return false;
    } catch {
        return false; // keep on transient network error
    }
}

async function filterOutBehancePlaceholders(urls, canonicalIdRaw = "") {
    ensureInit();
    if (!Array.isArray(urls) || urls.length === 0) return [];
    const checks = await Promise.all(urls.map(async (u) => ({ u, bad: await isBehancePlaceholderOrDead(u) })));
    const kept = checks.filter((c) => !c.bad).map((c) => c.u);
    const id = normalizeId(canonicalIdRaw);
    if (id && store.byFont[id] && kept.length !== urls.length) {
        if (kept.length > 0) {
            store.byFont[id].urls = kept;
            store.byFont[id].updatedAt = Date.now();
        } else {
            delete store.byFont[id];
        }
        scheduleSave();
    }
    return kept;
}

module.exports = {
    getCachedUrls,
    saveUrls,
    touchUpdatedAt,
    resolveCachedFileUrls,
    warmImagesInBackground,
    filterOutBehancePlaceholders,
    getCacheStats,
    flushSave,
    MAX_CACHE_BYTES,
};
