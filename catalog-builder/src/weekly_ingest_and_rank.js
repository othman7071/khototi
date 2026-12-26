#!/usr/bin/env node
"use strict";

/**
 * Weekly Incremental Ingest & New-Font-Only Ranker (4-source edition)
 *
 * Sources ONLY:
 *   1. vk_topic   (https://vk.ru/topic-178186634_39300099)
 *   2. dafontfile (https://dafontfile.org/wp-json/wp/v2/posts)
 *   3. fondfont   (https://fondfont.com/wp-json/wp/v2/posts)
 *   4. fontshub   (https://fontshub.pro/?page=N + detail pages)
 *
 * Strictly preserves existing font scores in `vault_snapshots/catalog_master.json.gz`
 * and never calls `snapshotWriter.writeSnapshotArtifacts()` (preserving `postersIndex`,
 * `prebakedPosters`, `embeddings`, `webpThumbs`, `woff2Previews`, and all v3 fields).
 *
 * Rebuilds `foundry_db.json.gz` deterministically via `buildFoundryDbPayload()`.
 *
 * Usage:
 *   node catalog-builder/src/weekly_ingest_and_rank.js --seed-cursor
 *   node catalog-builder/src/weekly_ingest_and_rank.js --dry-run [--limit=0] [--pull-r2]
 *   node catalog-builder/src/weekly_ingest_and_rank.js [--limit=0] [--pull-r2] [--upload-r2]
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const {
    USER_AGENT,
    writeFileAtomic,
    writeJsonGzAtomic,
    slugifyFamilyKey,
    normalizeFamilyDisplayName,
    normalizeCanonicalKey,
    isBlockedPromoUrl,
    isSecurityBlockHtml,
} = require("./utils");
const {
    isArabicCatalogFont,
    loadCachedRankingSignals,
    scoreSingleFontIncremental,
    buildLatinIconLookup,
} = require("./popularity");
const { buildCatalogMatchIndex } = require("./ranking/disambiguate");
const { isGarbageFoundry } = require("./verified_foundries");
const { buildFoundryDbPayload } = require("./foundryResolver");
const {
    pullSnapshotFromR2,
    uploadSnapshotDirToR2,
    uploadStateFilesToR2,
} = require("./upload_to_r2");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const BUILDER_DIR = path.resolve(__dirname, "..");
const SNAPSHOT_DIR = path.join(REPO_ROOT, "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOT_DIR, "catalog_master.json.gz");
const POP_PACKS_PATH = path.join(SNAPSHOT_DIR, "popularity_and_packs.json.gz");
const FOUNDRY_DB_PATH = path.join(SNAPSHOT_DIR, "foundry_db.json.gz");
const VERIFIED_FOUNDRIES_PATH = path.join(SNAPSHOT_DIR, "verified_foundries_index.json");
const MANIFEST_PATH = path.join(SNAPSHOT_DIR, "manifest.json");
const CURSOR_PATH = path.join(SNAPSHOT_DIR, "weekly_ingest_state.json");
const EXTERNAL_CACHE_DIR = path.join(BUILDER_DIR, "raw_cache", "external");
const CURATED_PACKS_PATH = path.join(BUILDER_DIR, "packs_curated.json");

const LOCAL_ELECTRON_BIN = path.join(
    REPO_ROOT,
    "font-vault",
    "node_modules",
    ".bin",
    process.platform === "win32" ? "electron.cmd" : "electron"
);

const VK_TOPIC_URL = "https://vk.ru/topic-178186634_39300099";
const DAFONTFILE_BASE_URL = "https://dafontfile.org/wp-json/wp/v2/posts";
const FONDFONT_BASE_URL = "https://fondfont.com/wp-json/wp/v2/posts";
const FONTSHUB_ORIGIN = "https://fontshub.pro";

const BLOCK_HTTP_STATUSES = new Set([401, 403, 406, 429, 503, 520, 521, 522, 523, 524]);

const VK_POLITE_DELAY_MS = 250;
const VK_MAX_PAGES_WITH_CURSOR = 500;
const VK_MAX_PAGES_NO_CURSOR = 5;

const DAFONTFILE_PER_PAGE = 50;
const DAFONTFILE_MAX_PAGES = 200;
const DAFONTFILE_POLITE_DELAY_MS = 250;

const FONDFONT_PER_PAGE = 100;
const FONDFONT_MAX_PAGES = 150;
const FONDFONT_POLITE_DELAY_MS = 250;

const FONTSHUB_MAX_PAGES = 200;
const FONTSHUB_LISTING_DELAY_MS = 250;
const FONTSHUB_DETAIL_CONCURRENCY = 3;
const FONTSHUB_DETAIL_DELAY_MS = 200;

function parseArgs(argv) {
    let limit = 0; // 0 = unlimited
    const limitArg = argv.find((a) => a.startsWith("--limit="));
    if (limitArg) {
        const parsed = Number(limitArg.split("=")[1]);
        if (Number.isFinite(parsed) && parsed >= 0) {
            limit = Math.floor(parsed);
        }
    }
    return {
        seedCursor: argv.includes("--seed-cursor"),
        dryRun: argv.includes("--dry-run"),
        pullR2: argv.includes("--pull-r2"),
        uploadR2: argv.includes("--upload-r2"),
        limit,
    };
}

function hasR2Creds() {
    return Boolean(
        process.env.R2_ACCOUNT_ID &&
            process.env.R2_BUCKET &&
            process.env.R2_ACCESS_KEY_ID &&
            process.env.R2_SECRET_ACCESS_KEY
    );
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function readJsonGz(filePath) {
    const buf = fs.readFileSync(filePath);
    return JSON.parse(zlib.gunzipSync(buf).toString("utf8"));
}

function readJsonIfExists(filePath) {
    if (!fs.existsSync(filePath)) return null;
    try {
        return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
        return null;
    }
}

function makeSnapshotId(iso) {
    return iso.replace(/[:.]/g, "-");
}

function sha256Hex(str) {
    return crypto.createHash("sha256").update(String(str ?? ""), "utf8").digest("hex");
}

function normalizeMirrorUrl(rawUrl) {
    if (!rawUrl) return "";
    return String(rawUrl).trim().replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
}

function hashMirrorUrl(rawUrl) {
    const norm = normalizeMirrorUrl(rawUrl);
    if (!norm) return "";
    return sha256Hex(norm).slice(0, 16);
}

function extractUrlPathname(rawUrl) {
    try {
        const u = new URL(rawUrl);
        return u.pathname.replace(/\/+$/, "").toLowerCase();
    } catch {
        return "";
    }
}

function extractVkPostId(pageUrl) {
    if (!pageUrl) return 0;
    const m = String(pageUrl).match(/[?&]post=(\d+)/i);
    return m ? Number(m[1]) : 0;
}

function extractFontshubSlug(rawUrl) {
    if (!rawUrl) return "";
    const p = extractUrlPathname(rawUrl) || String(rawUrl).trim().toLowerCase();
    const m = p.match(/\/font\/([a-z0-9-]+-download)\b/i);
    return m ? m[1].toLowerCase() : "";
}

function extractYearFromInput(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    if (typeof raw === "number" && raw >= 1800 && raw <= 2100) return Math.round(raw);
    const s = String(raw).trim();
    const m = s.match(/\b(19\d{2}|20\d{2})\b/);
    return m ? Number(m[1]) : null;
}

function decodeHtml(str = "") {
    return String(str)
        .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16)))
        .replace(/&#039;|&apos;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&ndash;|&mdash;/g, "-")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&nbsp;/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function cleanDafontFamily(rawTitle = "") {
    return decodeHtml(rawTitle)
        .replace(/\s*[-–—|]?\s*(?:Font\s+Family|Font\s+Free|Free\s+Font|Free\s+Download|Typeface|Font)\s*$/i, "")
        .trim();
}

function cleanFondfontFamily(rawTitle = "") {
    let s = decodeHtml(rawTitle);
    // Strip trailing promotional/download suffixes cleanly
    for (let i = 0; i < 2; i++) {
        s = s
            .replace(
                /\s*[-–—|]?\s*(?:free\s+download|font\s+download|download\s+free|font\s+family|typeface|free\s+font|font)\s*$/i,
                ""
            )
            .trim();
    }
    return s;
}

function cleanFontshubFamily(rawH1 = "", slug = "") {
    let s = decodeHtml(rawH1)
        .replace(/\s*[-–—|]?\s*(?:free\s+download|font\s+download|font\s+family|typeface|font)\s*$/i, "")
        .trim();
    if ((!s || s.length < 2) && slug) {
        s = slug
            .replace(/-download$/i, "")
            .replace(/-/g, " ")
            .replace(/\b\w/g, (c) => c.toUpperCase())
            .trim();
    }
    return s;
}

function detectCategoriesFromText(text = "") {
    const s = String(text || "");
    const cats = [];
    if (/slab[\s-]*serif/i.test(s)) cats.push("Slab Serif");
    if (/\bserif\b/i.test(s) && !/sans[\s-]*serif/i.test(s)) cats.push("Serif");
    if (/sans[\s-]*serif|\bgrotes(?:k|que)\b/i.test(s)) cats.push("Sans Serif");
    if (/script|handwrit|signature|brush|callig/i.test(s)) cats.push("Script");
    if (/display|poster|headline|retro|vintage|bold|heavy|stencil|decorative/i.test(s)) {
        cats.push("Display");
    }
    if (/mono(?:space|spaced)?|console|programming|ide\b/i.test(s)) cats.push("Monospace");
    return cats;
}

function isArabicText(text = "") {
    return /arabic|عرب|كوفي|نسخ|رقعة|ديواني|ثلث|[\u0600-\u06FF]/i.test(String(text || ""));
}

function mergeUniqueStrings(targetArr = [], additions = []) {
    const out = [];
    const seen = new Set();
    for (const item of [...targetArr, ...additions]) {
        const clean = String(item || "").trim();
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            out.push(clean);
        }
    }
    return out;
}

function countDistinctMirrors(font) {
    const mirrors = Array.isArray(font?.mirrors) ? font.mirrors : [];
    const seen = new Set();
    for (const m of mirrors) {
        if (m && m.source) seen.add(String(m.source).toLowerCase());
    }
    return seen.size;
}

function fingerprintPopularity(popularity) {
    return sha256Hex(JSON.stringify(popularity ?? null));
}

function isExtraChallengeHtml(text = "") {
    return /imunify360|bot-protection|access denied by/i.test(String(text || "").slice(0, 2000));
}

async function politeFetch(url, timeoutMs = 15000, accept = "text/html,application/json,*/*") {
    const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: accept },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (BLOCK_HTTP_STATUSES.has(res.status)) {
        const err = new Error(`HTTP ${res.status} (blocked/rate-limited)`);
        err.blocked = true;
        err.status = res.status;
        throw err;
    }
    const text = await res.text();
    if (isSecurityBlockHtml(text, res.status) || isExtraChallengeHtml(text)) {
        const err = new Error(`Security/bot challenge (HTTP ${res.status})`);
        err.blocked = true;
        err.status = res.status;
        throw err;
    }
    if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return { status: res.status, headers: res.headers, text };
}

function buildExistingSourcePaths(existingFonts, sourceName) {
    const paths = new Set();
    for (const f of existingFonts) {
        for (const m of f?.mirrors || []) {
            if (String(m?.source || "").toLowerCase() !== sourceName) continue;
            const p1 = extractUrlPathname(m.pageUrl);
            const p2 = extractUrlPathname(m.url);
            if (p1) paths.add(p1);
            if (p2) paths.add(p2);
        }
    }
    if (sourceName === "dafontfile") {
        const dfJson = readJsonIfExists(path.join(EXTERNAL_CACHE_DIR, "dafontfile.json"));
        for (const e of dfJson?.entries || []) {
            const p1 = extractUrlPathname(e?.pageUrl);
            const p2 = extractUrlPathname(e?.url);
            if (p1) paths.add(p1);
            if (p2) paths.add(p2);
        }
    }
    return paths;
}

function buildCursorStateFromCatalog(fonts, nowIso) {
    const canonicalSet = new Set();
    const mirrorHashSet = new Set();

    let vkCount = 0;
    let vkMaxPostId = 0;
    let vkLatestPageUrl = "";

    let dafontCount = 0;
    let dafontMaxPostId = 0;
    let dafontLatestUrl = "";
    const dafontPaths = new Set();

    let fondfontCount = 0;
    let fondfontMaxPostId = 0;
    let fondfontLatestUrl = "";
    const fondfontPaths = new Set();

    const fontshubSlugs = new Set();
    let fontshubCount = 0;
    let fontshubLatestSlug = "";
    let fontshubLatestUrl = "";

    const trackUrl = (rawUrl) => {
        const h = hashMirrorUrl(rawUrl);
        if (h) mirrorHashSet.add(h);
    };

    for (const f of fonts) {
        if (f?.canonicalId) canonicalSet.add(f.canonicalId);
        const mirrors = Array.isArray(f?.mirrors) ? f.mirrors : [];
        for (const m of mirrors) {
            if (!m) continue;
            const src = String(m.source || "unknown").toLowerCase();
            if (m.url) trackUrl(m.url);
            if (m.pageUrl) trackUrl(m.pageUrl);

            if (src === "vk_topic") {
                vkCount += 1;
                const pid = extractVkPostId(m.pageUrl || m.url);
                if (pid > vkMaxPostId) {
                    vkMaxPostId = pid;
                    vkLatestPageUrl = m.pageUrl || m.url || "";
                }
            } else if (src === "dafontfile") {
                dafontCount += 1;
                const p = extractUrlPathname(m.pageUrl || m.url);
                if (p) dafontPaths.add(p);
                if (!dafontLatestUrl && (m.pageUrl || m.url)) dafontLatestUrl = m.pageUrl || m.url;
            } else if (src === "fondfont") {
                fondfontCount += 1;
                const p = extractUrlPathname(m.pageUrl || m.url);
                if (p) fondfontPaths.add(p);
                if (!fondfontLatestUrl && (m.pageUrl || m.url)) fondfontLatestUrl = m.pageUrl || m.url;
            } else if (src === "fontshub") {
                fontshubCount += 1;
                const slug = extractFontshubSlug(m.pageUrl || m.url);
                if (slug) {
                    fontshubSlugs.add(slug);
                    if (!fontshubLatestSlug) {
                        fontshubLatestSlug = slug;
                        fontshubLatestUrl = m.pageUrl || m.url;
                    }
                }
            }
        }
    }

    // Enrich vk_topic & dafontfile cursors from optional local external cache metadata
    const vkState = readJsonIfExists(path.join(EXTERNAL_CACHE_DIR, "vk_state.json"));
    const vkVisited = Array.isArray(vkState?.visitedOffsets) ? vkState.visitedOffsets : [];
    const vkMaxOffset = vkVisited.length > 0 ? Math.max(...vkVisited) : 0;
    const vkTotalComments = Number(vkState?.totalComments || 0);

    const dafontJson = readJsonIfExists(path.join(EXTERNAL_CACHE_DIR, "dafontfile.json"));
    const dafontEntries = Array.isArray(dafontJson?.entries) ? dafontJson.entries : [];
    for (const e of dafontEntries) {
        const pid = Number(e?.postId || 0);
        if (pid > dafontMaxPostId) {
            dafontMaxPostId = pid;
            dafontLatestUrl = e.pageUrl || e.url || dafontLatestUrl;
        }
        const p = extractUrlPathname(e?.pageUrl || e?.url);
        if (p) dafontPaths.add(p);
        if (e?.url) trackUrl(e.url);
        if (e?.pageUrl) trackUrl(e.pageUrl);
    }

    const sortedCanonical = Array.from(canonicalSet).sort();
    const sortedMirrorHashes = Array.from(mirrorHashSet).sort();
    const sortedFontshubSlugs = Array.from(fontshubSlugs).sort();

    return {
        version: 2,
        seededAt: nowIso,
        lastRunAt: null,
        seenCanonicalIdsCount: sortedCanonical.length,
        seenCanonicalIds: sortedCanonical,
        seenMirrorUrls: {
            count: sortedMirrorHashes.length,
            algo: "sha256-16",
            hashes: sortedMirrorHashes,
        },
        sourceCursors: {
            vk_topic: {
                count: vkCount,
                maxPostId: vkMaxPostId,
                maxOffset: vkMaxOffset,
                totalComments: vkTotalComments,
                latestPageUrl: vkLatestPageUrl || null,
                cacheUpdatedAt: vkState?.updatedAt || null,
            },
            dafontfile: {
                count: Math.max(dafontCount, dafontEntries.length),
                maxPostId: dafontMaxPostId,
                latestUrl: dafontLatestUrl || null,
                knownPathsCount: dafontPaths.size,
                cacheFetchedAt: dafontJson?.fetchedAt || null,
            },
            fondfont: {
                count: fondfontCount,
                maxPostId: fondfontMaxPostId,
                latestUrl: fondfontLatestUrl || null,
                knownPathsCount: fondfontPaths.size,
            },
            fontshub: {
                count: fontshubCount,
                latestSlug: fontshubLatestSlug || null,
                latestUrl: fontshubLatestUrl || null,
                seenSlugsCount: sortedFontshubSlugs.length,
                seenSlugs: sortedFontshubSlugs,
            },
        },
    };
}

function hydrateCursorSets(cursor) {
    const seenCanonicalIds = new Set(Array.isArray(cursor?.seenCanonicalIds) ? cursor.seenCanonicalIds : []);
    const seenMirrorHashes = new Set(
        Array.isArray(cursor?.seenMirrorUrls?.hashes) ? cursor.seenMirrorUrls.hashes : []
    );
    const seenFontshubSlugs = new Set(
        Array.isArray(cursor?.sourceCursors?.fontshub?.seenSlugs)
            ? cursor.sourceCursors.fontshub.seenSlugs.map((s) => String(s).toLowerCase())
            : []
    );
    return { seenCanonicalIds, seenMirrorHashes, seenFontshubSlugs };
}

async function probeFondfontOnSeed(existingFondfontPaths, seenMirrorHashes) {
    const url = `${FONDFONT_BASE_URL}?per_page=${FONDFONT_PER_PAGE}&page=1&_fields=id,date,link,title`;
    const report = {
        status: "ok",
        postsChecked: 0,
        matchedByUrlOrPath: 0,
        unseenCount: 0,
        topPostId: 0,
        topPostUrl: null,
        error: null,
    };
    try {
        const res = await politeFetch(url, 15000, "application/json,*/*");
        let posts;
        try {
            posts = JSON.parse(res.text);
        } catch {
            report.status = "skipped_blocked";
            report.error = "Non-JSON response (possible challenge/protection)";
            return report;
        }
        if (!Array.isArray(posts)) {
            report.status = "error";
            report.error = "Non-array WP REST response";
            return report;
        }
        report.postsChecked = posts.length;
        for (const p of posts) {
            const pid = Number(p?.id || 0);
            if (pid > report.topPostId) {
                report.topPostId = pid;
                report.topPostUrl = p?.link || null;
            }
            const normHash = hashMirrorUrl(p?.link);
            const pPath = extractUrlPathname(p?.link);
            const matched =
                (normHash && seenMirrorHashes.has(normHash)) ||
                (pPath && existingFondfontPaths.has(pPath));
            if (matched) report.matchedByUrlOrPath += 1;
            else report.unseenCount += 1;
        }
    } catch (err) {
        report.status = err.blocked ? "skipped_blocked" : "error";
        report.error = err.message || String(err);
    }
    return report;
}

// ---------------------------------------------------------------------------
// Source 1: vk_topic (backward paginated delta walk)
// ---------------------------------------------------------------------------
function parseVkCommentToEntries(comment) {
    const atts = Array.isArray(comment?.attachments) ? comment.attachments : [];
    const docs = atts.filter(
        (a) =>
            a.type === "doc" &&
            a.doc?.url &&
            /\.(?:zip|rar|7z|otf|ttf)$/i.test(a.doc.title || a.doc.ext || "")
    );
    if (docs.length === 0) return [];

    const photos = atts
        .filter((a) => a.type === "photo" && a.photo?.orig_photo?.url)
        .map((a) => a.photo.orig_photo.url);

    const rawText = String(comment.text || "").trim();
    const firstLine = rawText.split(/\r?\n/)[0] || "";
    const foundryMatch = rawText.match(/(?:\(c\)|©|by)\s*([^\n(·|—-]+)/i);
    let foundry = foundryMatch ? foundryMatch[1].replace(/\s*[-—].*$/, "").trim().slice(0, 48) : "";
    const byMatch = !foundry ? firstLine.match(/\s+by\s+(.+)$/i) : null;
    if (byMatch) foundry = byMatch[1].replace(/\.$/, "").trim().slice(0, 48);
    if (isGarbageFoundry(foundry)) foundry = "";

    const stylesMatch = rawText.match(/(\d+)\s*x\s*(?:OTF|TTF|WOFF)/i);
    const stylesCount = stylesMatch ? Number(stylesMatch[1]) : 1;
    const commentDateYear = comment.date ? new Date(comment.date * 1000).getUTCFullYear() : null;

    const out = [];
    for (const d of docs) {
        const doc = d.doc;
        let family = firstLine
            .replace(/(?:\(c\)|©|\(o\)).*$/i, "")
            .replace(/\s+by\s+.+$/i, "")
            .replace(/\s*(?:Font\s+Family|Typeface|Font\s+Set|Font\s+Pair)$/i, "")
            .trim();
        if (!family || family.length < 2) {
            family = String(doc.title || "")
                .replace(/\.(?:zip|rar|7z|otf|ttf)$/i, "")
                .replace(/[._]+/g, " ")
                .trim();
        }
        if (family.length > 50 && /,/.test(family)) {
            const beforeComma = family.split(",")[0].trim();
            if (beforeComma.length >= 2 && beforeComma.length <= 48) {
                family = beforeComma;
            }
        }
        if (/bundle|pack\s+\d+|collection/i.test(family) && family.length > 60) {
            family = family.slice(0, 72);
        } else if (family.length > 64) {
            const fromDoc = String(doc.title || "")
                .replace(/\.(?:zip|rar|7z|otf|ttf)$/i, "")
                .replace(/[._-]+/g, " ")
                .trim();
            family = fromDoc.length >= 2 && fromDoc.length <= 64 ? fromDoc : family.slice(0, 64).trim();
        }
        if (!family || family.length < 2) continue;

        const isArabic = isArabicText(`${family} ${rawText}`);
        const cats = detectCategoriesFromText(rawText);

        const pageUrl = `${VK_TOPIC_URL}?post=${comment.id}`;
        out.push({
            family,
            foundry,
            scripts: isArabic ? ["Arabic", "Latin"] : ["Latin"],
            languages: isArabic ? ["Arabic", "Latin"] : ["Latin"],
            categories: cats,
            arabicStyles: [],
            stylesCount: Math.max(1, stylesCount),
            isVariable: /variable/i.test(`${family} ${rawText}`),
            releaseYear: commentDateYear,
            posterUrls: photos,
            previewWoff2: "",
            source: "vk_topic",
            postId: Number(comment.id || 0),
            mirror: {
                source: "vk_topic",
                label: "VK FONToMASS",
                priority: 2,
                downloadType: "direct_archive",
                url: doc.url,
                pageUrl,
                passwordHint: null,
                stylesCount: Math.max(1, stylesCount),
                fileBytes: Number(doc.size || 0),
            },
        });
    }
    return out;
}

async function fetchVkDelta(vkCursor, seenMirrorHashes, maxItems) {
    const result = {
        source: "vk_topic",
        status: "ok",
        pagesFetched: 0,
        stoppedAtCursor: false,
        hitSafetyGuard: false,
        totalComments: vkCursor?.totalComments || 0,
        newMaxPostId: vkCursor?.maxPostId || 0,
        newMaxOffset: vkCursor?.maxOffset || 0,
        newLatestPageUrl: vkCursor?.latestPageUrl || null,
        candidates: [],
        error: null,
    };
    if (maxItems <= 0) {
        result.status = "skipped_limit";
        return result;
    }

    const maxPostId = Number(vkCursor?.maxPostId || 0);
    const maxPages = maxPostId > 0 ? VK_MAX_PAGES_WITH_CURSOR : VK_MAX_PAGES_NO_CURSOR;
    const probeOffset = Math.max(0, Number(vkCursor?.maxOffset || 0));
    const pageCache = new Map();

    const fetchPage = async (offset) => {
        if (pageCache.has(offset)) return pageCache.get(offset);
        const res = await politeFetch(`${VK_TOPIC_URL}?offset=${offset}`, 15000);
        const m = res.text.match(/window\.cur\.apiPrefetchCache\s*=\s*(\[\{[\s\S]*?\}\]);/);
        if (!m) {
            const err = new Error(`VK offset ${offset}: missing apiPrefetchCache`);
            err.blocked = true;
            throw err;
        }
        const cache = JSON.parse(m[1]);
        const commentsCall = cache.find((x) => x.method === "board.getComments");
        const parsed = {
            totalCount: Number(commentsCall?.response?.count || 0),
            items: Array.isArray(commentsCall?.response?.items) ? commentsCall.response.items : [],
        };
        pageCache.set(offset, parsed);
        result.pagesFetched += 1;
        return parsed;
    };

    try {
        const probe = await fetchPage(probeOffset);
        if (probe.totalCount > 0) result.totalComments = probe.totalCount;

        const newestOffset =
            probe.totalCount > 0
                ? Math.floor(Math.max(0, probe.totalCount - 1) / 20) * 20
                : probeOffset;
        result.newMaxOffset = Math.max(probeOffset, newestOffset);

        let walkedPages = 0;
        outer: for (let offset = newestOffset; offset >= 0; offset -= 20) {
            if (walkedPages >= maxPages) {
                result.hitSafetyGuard = true;
                if (maxPostId > 0) {
                    console.warn(
                        `[weekly_ingest_and_rank] WARNING: vk_topic hit safety guard (${maxPages} pages) without reaching maxPostId=${maxPostId}`
                    );
                }
                break;
            }
            if (!pageCache.has(offset)) {
                await sleep(VK_POLITE_DELAY_MS);
            }
            const page = await fetchPage(offset);
            walkedPages += 1;
            const items = page.items;
            if (items.length === 0) continue;

            // Scan newest -> oldest inside each page
            for (let i = items.length - 1; i >= 0; i--) {
                const c = items[i];
                const cid = Number(c?.id || 0);
                if (cid <= 0) continue;
                const pageUrl = `${VK_TOPIC_URL}?post=${cid}`;

                if (maxPostId > 0 && cid <= maxPostId) {
                    result.stoppedAtCursor = true;
                    break outer;
                }
                if (seenMirrorHashes.has(hashMirrorUrl(pageUrl))) {
                    result.stoppedAtCursor = true;
                    break outer;
                }

                if (cid > result.newMaxPostId) {
                    result.newMaxPostId = cid;
                    result.newLatestPageUrl = pageUrl;
                }

                const parsedEntries = parseVkCommentToEntries(c);
                for (const entry of parsedEntries) {
                    if (result.candidates.length >= maxItems) break outer;
                    result.candidates.push(entry);
                }
            }
        }
    } catch (err) {
        result.status = err.blocked ? "skipped_blocked" : "error";
        const causeMsg = err?.cause?.code || err?.cause?.message || "";
        result.error = causeMsg ? `${err.message || String(err)} (${causeMsg})` : err.message || String(err);
    }

    return result;
}

// ---------------------------------------------------------------------------
// Source 2: dafontfile (WP REST paginated walk, clean skip on HTTP 520)
// ---------------------------------------------------------------------------
async function fetchDafontfileDelta(dafontCursor, seenMirrorHashes, existingDafontPaths, maxItems) {
    const electronAvailable = fs.existsSync(LOCAL_ELECTRON_BIN);
    const result = {
        source: "dafontfile",
        status: "ok",
        pagesFetched: 0,
        stoppedAtCursor: false,
        hitSafetyGuard: false,
        electronAvailable,
        newMaxPostId: dafontCursor?.maxPostId || 0,
        newLatestUrl: dafontCursor?.latestUrl || null,
        candidates: [],
        error: null,
    };
    if (maxItems <= 0) {
        result.status = "skipped_limit";
        return result;
    }

    const maxPostId = Number(dafontCursor?.maxPostId || 0);
    try {
        let totalPages = DAFONTFILE_MAX_PAGES;
        outer: for (let page = 1; page <= totalPages; page++) {
            if (page > DAFONTFILE_MAX_PAGES) {
                result.hitSafetyGuard = true;
                console.warn(
                    `[weekly_ingest_and_rank] WARNING: dafontfile hit safety guard (${DAFONTFILE_MAX_PAGES} pages)`
                );
                break;
            }
            if (page > 1) await sleep(DAFONTFILE_POLITE_DELAY_MS);
            const url = `${DAFONTFILE_BASE_URL}?per_page=${DAFONTFILE_PER_PAGE}&page=${page}&_fields=id,link,title,content,date`;
            const res = await politeFetch(url, 12000, "application/json,*/*");
            result.pagesFetched += 1;

            const hdrPages = Number(res.headers.get("x-wp-totalpages") || 0);
            if (hdrPages > 0) totalPages = Math.min(hdrPages, DAFONTFILE_MAX_PAGES);

            let posts;
            try {
                posts = JSON.parse(res.text);
            } catch {
                result.status = "skipped_blocked";
                result.error = "Non-JSON WP REST response (possible challenge)";
                break;
            }
            if (!Array.isArray(posts)) {
                result.status = "error";
                result.error = "Non-array WP REST response";
                break;
            }
            if (posts.length === 0) break;

            for (const p of posts) {
                if (!p?.id || !p?.link) continue;
                const pid = Number(p.id);
                const pPath = extractUrlPathname(p.link);

                if (maxPostId > 0 && pid <= maxPostId) {
                    result.stoppedAtCursor = true;
                    break outer;
                }
                if (
                    seenMirrorHashes.has(hashMirrorUrl(p.link)) ||
                    (pPath && existingDafontPaths.has(pPath))
                ) {
                    result.stoppedAtCursor = true;
                    break outer;
                }
                if (pid > result.newMaxPostId) {
                    result.newMaxPostId = pid;
                    result.newLatestUrl = p.link;
                }

                const html = p.content?.rendered || "";
                const title = decodeHtml(p.title?.rendered || "");
                const family = cleanDafontFamily(title);
                if (!family || family.length < 2) continue;

                const img = html.match(/<img[^>]+src="([^"]+)"/i)?.[1] || "";
                const rawDesigner =
                    html
                        .match(/Designer Name[\s\S]{0,160}?<td[^>]*>([\s\S]*?)<\/td>/i)?.[1]
                        ?.replace(/<[^>]+>/g, "")
                        .trim() || "";
                const designer = isGarbageFoundry(rawDesigner) ? "" : rawDesigner;
                const isArabic = isArabicText(title);
                const cats = detectCategoriesFromText(title);

                result.candidates.push({
                    family,
                    foundry: designer,
                    scripts: isArabic ? ["Arabic", "Latin"] : ["Latin"],
                    languages: isArabic ? ["Arabic", "Latin"] : ["Latin"],
                    categories: cats,
                    arabicStyles: [],
                    stylesCount: 1,
                    isVariable: /variable/i.test(title),
                    releaseYear: extractYearFromInput(p.date || p.date_gmt),
                    posterUrls: img && !isBlockedPromoUrl(img) ? [img] : [],
                    previewWoff2: "",
                    source: "dafontfile",
                    postId: pid,
                    mirror: {
                        source: "dafontfile",
                        label: "DafontFile",
                        priority: 5,
                        downloadType: "external_page",
                        url: p.link,
                        pageUrl: p.link,
                        passwordHint: "dafontfile.org",
                    },
                });

                if (result.candidates.length >= maxItems) break outer;
            }
        }
    } catch (err) {
        if (err.status === 520) {
            result.status = "skipped_520";
            result.error = electronAvailable
                ? "HTTP 520 on plain Node fetch (local Electron exists; skipped cleanly without browser hack)"
                : "HTTP 520 on plain Node fetch (no local Electron binary; skipped cleanly)";
        } else {
            result.status = err.blocked ? "skipped_blocked" : "error";
            result.error = err.message || String(err);
        }
    }

    return result;
}

// ---------------------------------------------------------------------------
// Source 3: fondfont (WP REST paginated walk, clean skip on 403/Imunify360)
// ---------------------------------------------------------------------------
async function fetchFondfontDelta(fondfontCursor, seenMirrorHashes, existingFondfontPaths, maxItems) {
    const result = {
        source: "fondfont",
        status: "ok",
        pagesFetched: 0,
        stoppedAtCursor: false,
        hitSafetyGuard: false,
        newMaxPostId: fondfontCursor?.maxPostId || 0,
        newLatestUrl: fondfontCursor?.latestUrl || null,
        candidates: [],
        error: null,
    };
    if (maxItems <= 0) {
        result.status = "skipped_limit";
        return result;
    }

    const maxPostId = Number(fondfontCursor?.maxPostId || 0);
    try {
        let totalPages = FONDFONT_MAX_PAGES;
        outer: for (let page = 1; page <= totalPages; page++) {
            if (page > FONDFONT_MAX_PAGES) {
                result.hitSafetyGuard = true;
                console.warn(
                    `[weekly_ingest_and_rank] WARNING: fondfont hit safety guard (${FONDFONT_MAX_PAGES} pages)`
                );
                break;
            }
            if (page > 1) await sleep(FONDFONT_POLITE_DELAY_MS);
            const url = `${FONDFONT_BASE_URL}?per_page=${FONDFONT_PER_PAGE}&page=${page}&_fields=id,date,link,title,content,categories`;
            const res = await politeFetch(url, 15000, "application/json,*/*");
            result.pagesFetched += 1;

            const hdrPages = Number(res.headers.get("x-wp-totalpages") || 0);
            if (hdrPages > 0) totalPages = Math.min(hdrPages, FONDFONT_MAX_PAGES);

            let posts;
            try {
                posts = JSON.parse(res.text);
            } catch {
                result.status = "skipped_blocked";
                result.error = "Non-JSON WP REST response (possible bot protection/challenge)";
                break;
            }
            if (!Array.isArray(posts)) {
                result.status = "error";
                result.error = "Non-array WP REST response";
                break;
            }
            if (posts.length === 0) break;

            for (const p of posts) {
                if (!p?.id || !p?.link) continue;
                const pid = Number(p.id);
                const pPath = extractUrlPathname(p.link);

                if (maxPostId > 0 && pid <= maxPostId) {
                    result.stoppedAtCursor = true;
                    break outer;
                }
                if (
                    seenMirrorHashes.has(hashMirrorUrl(p.link)) ||
                    (pPath && existingFondfontPaths.has(pPath))
                ) {
                    result.stoppedAtCursor = true;
                    break outer;
                }
                if (pid > result.newMaxPostId) {
                    result.newMaxPostId = pid;
                    result.newLatestUrl = p.link;
                }

                const html = p.content?.rendered || "";
                const rawTitle = decodeHtml(p.title?.rendered || "");
                const family = cleanFondfontFamily(rawTitle);
                if (!family || family.length < 2) continue;

                const img = html.match(/<img[^>]+src="([^"]+)"/i)?.[1] || "";
                const isArabic = isArabicText(`${rawTitle} ${p.link}`);
                const cats = detectCategoriesFromText(`${rawTitle} ${p.link}`);

                result.candidates.push({
                    family,
                    foundry: "",
                    scripts: isArabic ? ["Arabic", "Latin"] : ["Latin"],
                    languages: isArabic ? ["Arabic", "Latin"] : ["Latin"],
                    categories: cats,
                    arabicStyles: [],
                    stylesCount: 1,
                    isVariable: /variable/i.test(rawTitle),
                    releaseYear: extractYearFromInput(p.date || p.date_gmt),
                    posterUrls: img && !isBlockedPromoUrl(img) ? [img] : [],
                    previewWoff2: "",
                    source: "fondfont",
                    postId: pid,
                    mirror: {
                        source: "fondfont",
                        label: "FondFont.com",
                        priority: 3,
                        downloadType: "external_page",
                        url: p.link,
                        pageUrl: p.link,
                        passwordHint: null,
                    },
                });

                if (result.candidates.length >= maxItems) break outer;
            }
        }
    } catch (err) {
        result.status = err.blocked ? "skipped_blocked" : "error";
        const causeMsg = err?.cause?.code || err?.cause?.message || "";
        result.error = causeMsg ? `${err.message || String(err)} (${causeMsg})` : err.message || String(err);
    }

    return result;
}

// ---------------------------------------------------------------------------
// Source 4: fontshub (listing pagination check + detail fetch for unseen only)
// ---------------------------------------------------------------------------
function absoluteFontshubUrl(rawUrl = "") {
    const s = String(rawUrl || "").trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith("//")) return `https:${s}`;
    if (s.startsWith("/")) return `${FONTSHUB_ORIGIN}${s}`;
    return `${FONTSHUB_ORIGIN}/${s}`;
}

function mapFontshubCategory(catSlug = "", catLabel = "") {
    const s = `${catSlug} ${catLabel}`.toLowerCase();
    if (s.includes("slab-serif") || s.includes("slab serif")) return "Slab Serif";
    if (s.includes("sans-serif") || s.includes("sans serif") || s.includes("grotesque")) return "Sans Serif";
    if (s.includes("with-serif") || /\bserif\b/.test(s)) return "Serif";
    if (s.includes("monospaced") || s.includes("monospace") || s.includes("ide-console")) return "Monospace";
    if (s.includes("handwritten") || s.includes("script") || s.includes("calligraphic") || s.includes("brush")) {
        return "Script";
    }
    if (
        s.includes("display") ||
        s.includes("decorative") ||
        s.includes("posters") ||
        s.includes("vintage") ||
        s.includes("graffiti") ||
        s.includes("western") ||
        s.includes("comic")
    ) {
        return "Display";
    }
    return "";
}

function parseFontshubDetailPage(html, pageUrl, slug) {
    const h1 =
        (html.match(/<h1[^>]*class="font-h1"[^>]*>([\s\S]*?)<\/h1>/i) ||
            html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) ||
            [])[1] || "";
    const family = cleanFontshubFamily(h1, slug);
    if (!family || family.length < 2) return null;

    const dataId =
        (html.match(/id="fontPage"[^>]*data-id="([a-f0-9]{16,32})"/i) ||
            html.match(/data-id="([a-f0-9]{16,32})"/i) ||
            html.match(/\/font\/download-full\/([a-f0-9]{16,32})/i) ||
            [])[1] || "";

    const directZipUrl = dataId ? `${FONTSHUB_ORIGIN}/f-files/${dataId}/font.zip` : "";

    // Note: FontsHub uses Cyrillic 'С' in 'Сategories', so match via .font-desc-box + /category/ links
    const descBox = (html.match(/<div[^>]*class="font-desc-box"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "";
    const rawFoundry =
        decodeHtml(
            (descBox.match(/<span>\s*(?:Foundry|Designer|Author|Publisher)\s*:?\s*<\/span>\s*([^<]+)/i) || [])[1] ||
                ""
        ).trim();
    const foundry = isGarbageFoundry(rawFoundry) ? "" : rawFoundry;

    const catSlugs = [];
    const cats = [];
    for (const m of descBox.matchAll(/href="\/category\/([^"#?]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
        const cSlug = String(m[1] || "").trim().toLowerCase();
        const cLabel = decodeHtml(m[2] || "");
        catSlugs.push(cSlug);
        const mapped = mapFontshubCategory(cSlug, cLabel);
        if (mapped && !cats.includes(mapped)) cats.push(mapped);
    }

    const isArabic =
        catSlugs.includes("arabic") || isArabicText(`${family} ${slug} ${catSlugs.join(" ")}`);

    const weightMatches = html.match(/class="font-weight-box"/gi);
    const stylesCount = weightMatches ? Math.max(1, weightMatches.length) : 1;

    const sliderBlock = (html.match(/<div[^>]*class="my-slider"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i) || [])[1] || "";
    const rawPoster =
        (sliderBlock.match(/<img[^>]+src="([^"]+)"/i) ||
            html.match(/<img[^>]+src="(\/f-images\/[^"]+)"/i) ||
            [])[1] || "";
    const posterUrl =
        rawPoster && !/\/images\/(?:share\.png|logo|cat\.png)/i.test(rawPoster)
            ? absoluteFontshubUrl(rawPoster)
            : "";

    const rawWoff2 =
        (html.match(/@font-face[\s\S]{0,600}?url\(['"]?([^'")\s]+\.woff2)['"]?\)/i) || [])[1] || "";
    const previewWoff2 = rawWoff2 ? absoluteFontshubUrl(rawWoff2) : "";

    const dateMatch =
        html.match(/icon-date[\s\S]{0,200}?<i>\s*(\d{2}\.\d{2}\.(\d{4}))\s*<\/i>/i) ||
        html.match(/<i>\s*\d{2}\.\d{2}\.((?:19|20)\d{2})\s*<\/i>/i);
    const releaseYear = dateMatch ? Number(dateMatch[2] || dateMatch[1]) : null;

    const fallbackCats = cats.length > 0 ? cats : detectCategoriesFromText(`${family} ${slug}`);

    return {
        family,
        foundry,
        scripts: isArabic ? ["Arabic", "Latin"] : ["Latin"],
        languages: isArabic ? ["Arabic", "Latin"] : ["Latin"],
        categories: fallbackCats,
        arabicStyles: [],
        stylesCount,
        isVariable: /variable/i.test(`${family} ${slug}`),
        releaseYear: releaseYear && releaseYear >= 1900 && releaseYear <= 2100 ? releaseYear : null,
        posterUrls: posterUrl && !isBlockedPromoUrl(posterUrl) ? [posterUrl] : [],
        previewWoff2,
        source: "fontshub",
        slug,
        mirror: directZipUrl
            ? {
                  source: "fontshub",
                  label: "FontsHub.pro",
                  priority: 2,
                  downloadType: "direct_archive",
                  url: directZipUrl,
                  pageUrl,
                  passwordHint: null,
                  stylesCount,
              }
            : {
                  source: "fontshub",
                  label: "FontsHub.pro",
                  priority: 3,
                  downloadType: "external_page",
                  url: pageUrl,
                  pageUrl,
                  passwordHint: null,
                  stylesCount,
              },
    };
}

async function fetchFontshubDelta(fontshubCursor, seenMirrorHashes, seenFontshubSlugs, maxItems) {
    const result = {
        source: "fontshub",
        status: "ok",
        pagesFetched: 0,
        detailPagesFetched: 0,
        detailErrors: 0,
        stoppedAtCursor: false,
        paginationRepeated: false,
        hitSafetyGuard: false,
        newLatestSlug: fontshubCursor?.latestSlug || null,
        newLatestUrl: fontshubCursor?.latestUrl || null,
        newSlugsFound: [],
        candidates: [],
        error: null,
    };
    if (maxItems <= 0) {
        result.status = "skipped_limit";
        return result;
    }

    const listingSlugsSeen = new Set();
    const unseenSlugs = [];
    let capturedTopSlug = false;

    try {
        outer: for (let page = 1; page <= FONTSHUB_MAX_PAGES; page++) {
            if (page > 1) await sleep(FONTSHUB_LISTING_DELAY_MS);
            const url = `${FONTSHUB_ORIGIN}/?page=${page}`;
            const res = await politeFetch(url, 20000);
            result.pagesFetched += 1;

            const pageSlugs = [];
            const pageSeenLocal = new Set();
            for (const m of res.text.matchAll(/href="(?:https?:\/\/fontshub\.pro)?\/font\/([a-z0-9-]+-download)"/gi)) {
                const slug = String(m[1] || "").toLowerCase();
                if (!slug || pageSeenLocal.has(slug)) continue;
                pageSeenLocal.add(slug);
                pageSlugs.push(slug);
            }

            if (pageSlugs.length === 0) break;

            let addedFromPage = 0;
            for (const slug of pageSlugs) {
                if (listingSlugsSeen.has(slug)) continue;
                listingSlugsSeen.add(slug);
                addedFromPage += 1;

                const pageUrl = `${FONTSHUB_ORIGIN}/font/${slug}`;
                if (!capturedTopSlug) {
                    capturedTopSlug = true;
                    result.newLatestSlug = slug;
                    result.newLatestUrl = pageUrl;
                }

                if (seenFontshubSlugs.has(slug) || seenMirrorHashes.has(hashMirrorUrl(pageUrl))) {
                    result.stoppedAtCursor = true;
                    break outer;
                }

                unseenSlugs.push(slug);
                if (unseenSlugs.length >= maxItems) break outer;
            }

            if (page > 1 && addedFromPage === 0) {
                result.paginationRepeated = true;
                console.log(
                    `[weekly_ingest_and_rank] fontshub ?page=${page} repeated previous page (${pageSlugs.length} slugs); stopping cleanly after page 1.`
                );
                break;
            }

            if (page === FONTSHUB_MAX_PAGES) {
                result.hitSafetyGuard = true;
                console.warn(
                    `[weekly_ingest_and_rank] WARNING: fontshub hit safety guard (${FONTSHUB_MAX_PAGES} pages)`
                );
            }
        }

        // Fetch detail pages ONLY for newly unseen slugs (polite concurrency 3, 200ms delay)
        if (unseenSlugs.length > 0 && result.status === "ok") {
            let idx = 0;
            let blockedErr = null;
            const workerCount = Math.min(FONTSHUB_DETAIL_CONCURRENCY, unseenSlugs.length);
            const workers = Array.from({ length: workerCount }, async () => {
                while (!blockedErr) {
                    const current = idx++;
                    if (current >= unseenSlugs.length) break;
                    if (current > 0) await sleep(FONTSHUB_DETAIL_DELAY_MS);
                    const slug = unseenSlugs[current];
                    const pageUrl = `${FONTSHUB_ORIGIN}/font/${slug}`;
                    try {
                        const res = await politeFetch(pageUrl, 20000);
                        result.detailPagesFetched += 1;
                        const entry = parseFontshubDetailPage(res.text, pageUrl, slug);
                        if (entry) {
                            result.candidates.push(entry);
                            result.newSlugsFound.push(slug);
                        }
                    } catch (err) {
                        if (err.blocked) {
                            blockedErr = err;
                            break;
                        }
                        result.detailErrors += 1;
                    }
                }
            });
            await Promise.all(workers);

            if (blockedErr) {
                result.status = "skipped_blocked";
                result.error = blockedErr.message || String(blockedErr);
            }
        }
    } catch (err) {
        result.status = err.blocked ? "skipped_blocked" : "error";
        const causeMsg = err?.cause?.code || err?.cause?.message || "";
        result.error = causeMsg ? `${err.message || String(err)} (${causeMsg})` : err.message || String(err);
    }

    return result;
}

// ---------------------------------------------------------------------------
// Deduplication, Mirror Merging & Shelf/Pack Rebuilding
// ---------------------------------------------------------------------------
function appendMirrorIfNew(mirrors, newMirror) {
    if (!newMirror || !newMirror.url) return false;
    const src = String(newMirror.source || "unknown").toLowerCase();
    const urlKey = `${src}::${normalizeMirrorUrl(newMirror.url)}`;
    const pageKey = newMirror.pageUrl ? `${src}::${normalizeMirrorUrl(newMirror.pageUrl)}` : "";

    for (const existing of mirrors) {
        if (!existing) continue;
        const exSrc = String(existing.source || "unknown").toLowerCase();
        if (exSrc !== src) continue;
        if (existing.url && `${exSrc}::${normalizeMirrorUrl(existing.url)}` === urlKey) return false;
        if (pageKey && existing.pageUrl && `${exSrc}::${normalizeMirrorUrl(existing.pageUrl)}` === pageKey) {
            return false;
        }
    }

    mirrors.push({
        source: src,
        label: newMirror.label || src,
        priority: Number(newMirror.priority || 5),
        downloadType: newMirror.downloadType || "external_page",
        url: newMirror.url,
        pageUrl: newMirror.pageUrl || newMirror.url,
        passwordHint: newMirror.passwordHint ?? null,
        ...(newMirror.stylesCount ? { stylesCount: Number(newMirror.stylesCount) } : {}),
        ...(newMirror.fileBytes ? { fileBytes: Number(newMirror.fileBytes) } : {}),
    });
    return true;
}

function createNewFontRecord(candidate, canonicalId, nowIso) {
    const cleanFamily = normalizeFamilyDisplayName(candidate.family);
    const currentYear = new Date(nowIso).getUTCFullYear();
    const releaseYear = extractYearFromInput(candidate.releaseYear) || currentYear;
    const posterUrls = [];
    for (const p of candidate.posterUrls || []) {
        if (p && !isBlockedPromoUrl(p) && !posterUrls.includes(p)) posterUrls.push(p);
    }
    const mirrors = [];
    if (candidate.mirror) appendMirrorIfNew(mirrors, candidate.mirror);

    const scripts = mergeUniqueStrings([], candidate.scripts || []);
    if (!scripts.length) scripts.push("Latin");

    const rawFoundry = String(candidate.foundry || "").trim();
    const cleanFoundry = rawFoundry && !isGarbageFoundry(rawFoundry) ? rawFoundry : "";

    return {
        canonicalId,
        family: cleanFamily,
        slug: slugifyFamilyKey(cleanFamily),
        foundry: cleanFoundry,
        foundryTier: cleanFoundry ? 2 : 0,
        verifiedFoundry: false,
        foundrySource: candidate.source || "weekly_ingest",
        scripts,
        languages: mergeUniqueStrings([], candidate.languages || scripts),
        categories: mergeUniqueStrings([], candidate.categories || []),
        arabicStyles: mergeUniqueStrings([], candidate.arabicStyles || []),
        stylesCount: Math.max(1, Number(candidate.stylesCount || 1)),
        isVariable: Boolean(candidate.isVariable),
        hasItalic: Boolean(candidate.hasItalic),
        features: Array.isArray(candidate.features) ? candidate.features : [],
        tags: [],
        firstSeenAt: nowIso,
        releaseYear,
        thumbHash: null,
        posterUrlFallback: posterUrls[0] || "",
        ...(posterUrls.length ? { posterUrls } : {}),
        previewWoff2: candidate.previewWoff2 || "",
        weightManifest: [],
        mirrors,
        popularity: null,
    };
}

function rebuildShelvesAndPacksWithoutRescoring(allFonts, prevPopPacks, nowIso) {
    const byKey = new Map();
    for (const f of allFonts) {
        if (f.canonicalId) byKey.set(f.canonicalId, f);
        if (f.slug) byKey.set(f.slug, f);
        const fk = slugifyFamilyKey(f.family);
        if (fk) byKey.set(fk, f);
    }

    const nonArabicClean = allFonts
        .filter((f) => !isArabicCatalogFont(f) && !f.isBrokenOrSymbol)
        .sort((a, b) => {
            const pa = a.popularity || {};
            const pb = b.popularity || {};
            if ((pb.score || 0) !== (pa.score || 0)) return (pb.score || 0) - (pa.score || 0);
            if ((pb.featuredScore || 0) !== (pa.featuredScore || 0)) {
                return (pb.featuredScore || 0) - (pa.featuredScore || 0);
            }
            return countDistinctMirrors(b) - countDistinctMirrors(a);
        });

    const arabicClean = allFonts
        .filter((f) => isArabicCatalogFont(f) && !f.isBrokenOrSymbol)
        .sort((a, b) => {
            const pa = a.popularity || {};
            const pb = b.popularity || {};
            if ((pb.arabicScore || 0) !== (pa.arabicScore || 0)) {
                return (pb.arabicScore || 0) - (pa.arabicScore || 0);
            }
            if ((pb.arabicFeaturedScore || 0) !== (pa.arabicFeaturedScore || 0)) {
                return (pb.arabicFeaturedScore || 0) - (pa.arabicFeaturedScore || 0);
            }
            return countDistinctMirrors(b) - countDistinctMirrors(a);
        });

    const pickIds = (arr, limit = 36) => arr.slice(0, limit).map((f) => f.canonicalId);

    const shelves = {
        popularOverall: pickIds(nonArabicClean, 36),
        trendingGlobal: pickIds(
            [...nonArabicClean].sort(
                (a, b) =>
                    (b.popularity?.featuredScore || 0) - (a.popularity?.featuredScore || 0) ||
                    (b.popularity?.trendingScore || 0) - (a.popularity?.trendingScore || 0) ||
                    (b.popularity?.score || 0) - (a.popularity?.score || 0)
            ),
            36
        ),
        popularArabic: pickIds(arabicClean, 36),
        trendingArabic: pickIds(
            [...arabicClean].sort(
                (a, b) =>
                    (b.popularity?.arabicTrendingScore || 0) - (a.popularity?.arabicTrendingScore || 0) ||
                    (b.popularity?.arabicFeaturedScore || 0) - (a.popularity?.arabicFeaturedScore || 0) ||
                    (b.popularity?.arabicScore || 0) - (a.popularity?.arabicScore || 0)
            ),
            36
        ),
        displayHeadlines: pickIds(
            nonArabicClean.filter((f) => (f.categories || []).some((c) => /display/i.test(c))),
            36
        ),
        sansSerif: pickIds(
            nonArabicClean.filter((f) => (f.categories || []).some((c) => /sans/i.test(c))),
            36
        ),
        serifEditorial: pickIds(
            nonArabicClean.filter((f) =>
                (f.categories || []).some((c) => /serif/i.test(c) && !/sans/i.test(c))
            ),
            36
        ),
        variableFonts: pickIds(nonArabicClean.filter((f) => f.isVariable), 36),
    };

    const resolvedPacks = [];
    const curated = readJsonIfExists(CURATED_PACKS_PATH);
    for (const pack of curated?.packs || []) {
        const matchedIds = [];
        const seen = new Set();
        for (const seed of pack.seedSlugs || []) {
            const hit = byKey.get(seed) || byKey.get(slugifyFamilyKey(seed));
            if (hit && !seen.has(hit.canonicalId)) {
                seen.add(hit.canonicalId);
                matchedIds.push(hit.canonicalId);
            }
        }
        const target = Number(pack.targetCount || 14);
        const pool = pack.script === "arabic" ? arabicClean : nonArabicClean;
        for (const cand of pool) {
            if (matchedIds.length >= target) break;
            if (!seen.has(cand.canonicalId)) {
                seen.add(cand.canonicalId);
                matchedIds.push(cand.canonicalId);
            }
        }
        if (matchedIds.length > 0) {
            resolvedPacks.push({
                id: pack.id,
                name: pack.name,
                tag: pack.tag || "Curated Pack",
                script: pack.script || "all",
                description: pack.description || "",
                previewSample: pack.previewSample || "",
                fontCount: matchedIds.length,
                fontIds: matchedIds,
            });
        }
    }

    const smartPacks = [
        {
            id: "smart-top-25-trending-arabic",
            name: "Top 25 Trending Arabic",
            tag: "Smart Pack",
            script: "arabic",
            description:
                "Automatically ranked Arabic typefaces with the highest recent momentum across Google Fonts & catalogs.",
            previewSample: "أبرز الخطوط العربية الرائجة",
            fontIds: shelves.trendingArabic.slice(0, 25),
        },
        {
            id: "smart-top-25-popular-global",
            name: "Top 25 Popular Worldwide",
            tag: "Smart Pack",
            script: "all",
            description:
                "Most widely adopted open & commercial-grade families ranked across global web & branding sources.",
            previewSample: "Global Typography Benchmarks",
            fontIds: shelves.popularOverall.slice(0, 25),
        },
        {
            id: "smart-variable-power-kit",
            name: "Variable Font Power Kit",
            tag: "Smart Pack",
            script: "all",
            description: "Highest-scoring variable font families with continuous weight, width, and optical axes.",
            previewSample: "Weight × Width × Optical",
            fontIds: shelves.variableFonts.slice(0, 25),
        },
    ];
    for (const sp of smartPacks) {
        if (sp.fontIds.length > 0) {
            resolvedPacks.push({ ...sp, fontCount: sp.fontIds.length });
        }
    }

    const zeroAfter = allFonts.filter((f) => (Number(f?.popularity?.score) || 0) <= 0).length;
    const prevMeta = prevPopPacks?.rankingMeta || {};

    return {
        version: prevPopPacks?.version || 2,
        generatedAt: nowIso,
        rankingMeta: {
            ...prevMeta,
            generatedAt: nowIso,
            totalFonts: allFonts.length,
            nonArabicCount: allFonts.filter((f) => !isArabicCatalogFont(f)).length,
            arabicCount: allFonts.filter((f) => isArabicCatalogFont(f)).length,
            zeroScoreAfterCount: zeroAfter,
            zeroScoreAfterPct:
                allFonts.length > 0 ? Math.round((zeroAfter / allFonts.length) * 10000) / 100 : 0,
            lastIncrementalIngestAt: nowIso,
        },
        shelves,
        packs: resolvedPacks,
    };
}

function runSyntheticSelfCheck({ cachedSignals, catalogIndex, existingIconByKey, adaptiveWindowMonths, nowIso }) {
    const syntheticFonts = [
        {
            label: "high_craft_latin_variable",
            font: {
                canonicalId: "synthetic-r4-multivar-sans-zzq9",
                family: "Synthetic R4 Multivar Sans ZZQ9",
                slug: "synthetic-r4-multivar-sans-zzq9",
                foundry: "Test Foundry Lab",
                scripts: ["Latin"],
                languages: ["Latin"],
                categories: ["Sans Serif", "Variable"],
                arabicStyles: [],
                stylesCount: 12,
                isVariable: true,
                weightMin: 100,
                weightMax: 900,
                hasItalic: true,
                features: ["kern", "liga", "ss01", "tnum"],
                previewWoff2: "https://example.invalid/synthetic-r4-multivar.woff2",
                firstSeenAt: nowIso,
                releaseYear: new Date(nowIso).getUTCFullYear(),
                mirrors: [
                    { source: "vk_topic", url: "https://example.invalid/vk/synthetic-r4" },
                    { source: "fontshub", url: "https://example.invalid/fh/synthetic-r4" },
                ],
            },
        },
        {
            label: "one_weight_junk",
            font: {
                canonicalId: "synthetic-r4-junk-oneweight-zzq9",
                family: "Synthetic R4 Junk Oneweight ZZQ9",
                slug: "synthetic-r4-junk-oneweight-zzq9",
                foundry: "",
                scripts: ["Latin"],
                languages: ["Latin"],
                categories: ["Display"],
                arabicStyles: [],
                stylesCount: 1,
                isVariable: false,
                hasItalic: false,
                features: [],
                previewWoff2: "",
                firstSeenAt: nowIso,
                releaseYear: new Date(nowIso).getUTCFullYear(),
                mirrors: [{ source: "dafontfile", url: "https://example.invalid/df/synthetic-r4-junk" }],
            },
        },
        {
            label: "new_arabic_variable",
            font: {
                canonicalId: "synthetic-r4-arabic-sans-zzq9",
                family: "Synthetic R4 Arabic Sans ZZQ9",
                slug: "synthetic-r4-arabic-sans-zzq9",
                foundry: "Test Arabic Studio",
                scripts: ["Arabic", "Latin"],
                languages: ["Arabic", "Latin"],
                categories: ["Sans Serif", "Variable"],
                arabicStyles: ["هندسي"],
                stylesCount: 8,
                isVariable: true,
                hasItalic: false,
                hasWorkingTashkeel: true,
                hasKashida: true,
                features: ["kern", "liga", "calt"],
                previewWoff2: "https://example.invalid/synthetic-r4-arabic.woff2",
                firstSeenAt: nowIso,
                releaseYear: new Date(nowIso).getUTCFullYear(),
                mirrors: [
                    { source: "fondfont", url: "https://example.invalid/ff/synthetic-r4-ar" },
                    { source: "fontshub", url: "https://example.invalid/fh/synthetic-r4-ar" },
                ],
            },
        },
    ];

    const results = syntheticFonts.map(({ label, font }) => {
        const pop = scoreSingleFontIncremental({
            font,
            cachedSignals,
            catalogIndex,
            nowIso,
            existingIconByKey,
            adaptiveWindowMonths,
        });
        return {
            label,
            canonicalId: font.canonicalId,
            isArabic: isArabicCatalogFont(font),
            stylesCount: font.stylesCount,
            isVariable: font.isVariable,
            popularity: pop,
        };
    });

    const junk = results.find((r) => r.label === "one_weight_junk");
    const high = results.find((r) => r.label === "high_craft_latin_variable");
    const arab = results.find((r) => r.label === "new_arabic_variable");

    const assertions = {
        junkFeaturedCappedLe40: (junk?.popularity?.featuredScore ?? 999) <= 40,
        junkTrendingCappedLe35: (junk?.popularity?.trendingScore ?? 999) <= 35,
        highCraftBeatsJunk: (high?.popularity?.score ?? 0) > (junk?.popularity?.score ?? 0),
        arabicRoutedToArabicScore: (arab?.popularity?.arabicScore ?? 0) > 0 && arab?.isArabic === true,
        latinNotRoutedToArabicScore: (high?.popularity?.arabicScore ?? -1) === 0 && high?.isArabic === false,
    };

    return {
        isolatedInMemoryOnly: true,
        passedAllAssertions: Object.values(assertions).every(Boolean),
        assertions,
        samples: results,
    };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const nowIso = new Date().toISOString();

    // Optional / auto R2 snapshot pull
    let r2PullReport = null;
    if (args.pullR2 || (!fs.existsSync(CATALOG_PATH) && hasR2Creds())) {
        console.log("[weekly_ingest_and_rank] Pulling snapshot & state from Cloudflare R2...");
        r2PullReport = await pullSnapshotFromR2(SNAPSHOT_DIR);
    }

    if (!fs.existsSync(CATALOG_PATH)) {
        throw new Error(`Missing catalog snapshot: ${CATALOG_PATH}`);
    }

    const rawCatalog = readJsonGz(CATALOG_PATH);
    const isEnvelope = !Array.isArray(rawCatalog) && Array.isArray(rawCatalog?.fonts);
    const existingFonts = isEnvelope ? rawCatalog.fonts : rawCatalog;
    if (!Array.isArray(existingFonts) || existingFonts.length === 0) {
        throw new Error("catalog_master.json.gz contains no fonts.");
    }

    // ---- Mode 1: --seed-cursor ----
    if (args.seedCursor) {
        const cursor = buildCursorStateFromCatalog(existingFonts, nowIso);
        const { seenMirrorHashes } = hydrateCursorSets(cursor);
        const existingFondfontPaths = buildExistingSourcePaths(existingFonts, "fondfont");
        const fondfontProbe = await probeFondfontOnSeed(existingFondfontPaths, seenMirrorHashes);
        if (fondfontProbe.status === "ok" && fondfontProbe.topPostId > 0) {
            cursor.sourceCursors.fondfont.maxPostId = Math.max(
                Number(cursor.sourceCursors.fondfont.maxPostId || 0),
                fondfontProbe.topPostId
            );
            if (fondfontProbe.topPostUrl) {
                cursor.sourceCursors.fondfont.latestUrl = fondfontProbe.topPostUrl;
            }
        }

        writeFileAtomic(CURSOR_PATH, JSON.stringify(cursor));
        const summary = {
            mode: "seed-cursor",
            cursorFile: CURSOR_PATH,
            seededAt: cursor.seededAt,
            existingFonts: existingFonts.length,
            seenCanonicalIdsCount: cursor.seenCanonicalIdsCount,
            seenMirrorUrlsCount: cursor.seenMirrorUrls.count,
            sourceCursors: {
                vk_topic: cursor.sourceCursors.vk_topic,
                dafontfile: cursor.sourceCursors.dafontfile,
                fondfont: cursor.sourceCursors.fondfont,
                fontshub: {
                    count: cursor.sourceCursors.fontshub.count,
                    latestSlug: cursor.sourceCursors.fontshub.latestSlug,
                    latestUrl: cursor.sourceCursors.fontshub.latestUrl,
                    seenSlugsCount: cursor.sourceCursors.fontshub.seenSlugsCount,
                },
            },
            fondfontLivePage1Check: fondfontProbe,
            ...(r2PullReport ? { r2PullReport } : {}),
        };
        console.log(JSON.stringify(summary, null, 2));
        return;
    }

    // ---- Mode 2: Incremental Delta Fetch + Dedup + Incremental Rank ----
    let cursor = readJsonIfExists(CURSOR_PATH);
    if (!cursor) {
        console.log("[weekly_ingest_and_rank] No cursor file found; building initial cursor in memory.");
        cursor = buildCursorStateFromCatalog(existingFonts, nowIso);
    }

    const { seenCanonicalIds, seenMirrorHashes, seenFontshubSlugs } = hydrateCursorSets(cursor);
    const existingById = new Map();
    const prePopFingerprints = new Map();
    for (const f of existingFonts) {
        existingById.set(f.canonicalId, f);
        prePopFingerprints.set(f.canonicalId, fingerprintPopularity(f.popularity));
    }

    const existingDafontPaths = buildExistingSourcePaths(existingFonts, "dafontfile");
    const existingFondfontPaths = buildExistingSourcePaths(existingFonts, "fondfont");
    const prevPopPacks = fs.existsSync(POP_PACKS_PATH) ? readJsonGz(POP_PACKS_PATH) : null;
    const adaptiveWindowMonths = Number(prevPopPacks?.rankingMeta?.adaptiveWindowMonths || 18);

    const unlimited = args.limit === 0;
    let remaining = unlimited ? Infinity : args.limit;
    const collectedCandidates = [];
    const sourceResults = {};

    // 1. vk_topic
    const vkDelta = await fetchVkDelta(cursor.sourceCursors?.vk_topic, seenMirrorHashes, remaining);
    collectedCandidates.push(...vkDelta.candidates);
    if (!unlimited) remaining = Math.max(0, remaining - vkDelta.candidates.length);
    sourceResults.vk_topic = {
        status: vkDelta.status,
        pagesFetched: vkDelta.pagesFetched,
        stoppedAtCursor: vkDelta.stoppedAtCursor,
        hitSafetyGuard: vkDelta.hitSafetyGuard,
        totalComments: vkDelta.totalComments,
        newMaxPostId: vkDelta.newMaxPostId,
        unseenAccepted: vkDelta.candidates.length,
        ...(vkDelta.error ? { error: vkDelta.error } : {}),
    };

    // 2. dafontfile
    const dafontDelta = await fetchDafontfileDelta(
        cursor.sourceCursors?.dafontfile,
        seenMirrorHashes,
        existingDafontPaths,
        remaining
    );
    collectedCandidates.push(...dafontDelta.candidates);
    if (!unlimited) remaining = Math.max(0, remaining - dafontDelta.candidates.length);
    sourceResults.dafontfile = {
        status: dafontDelta.status,
        pagesFetched: dafontDelta.pagesFetched,
        stoppedAtCursor: dafontDelta.stoppedAtCursor,
        hitSafetyGuard: dafontDelta.hitSafetyGuard,
        electronAvailable: dafontDelta.electronAvailable,
        newMaxPostId: dafontDelta.newMaxPostId,
        unseenAccepted: dafontDelta.candidates.length,
        ...(dafontDelta.error ? { error: dafontDelta.error } : {}),
    };

    // 3. fondfont
    const fondfontDelta = await fetchFondfontDelta(
        cursor.sourceCursors?.fondfont,
        seenMirrorHashes,
        existingFondfontPaths,
        remaining
    );
    collectedCandidates.push(...fondfontDelta.candidates);
    if (!unlimited) remaining = Math.max(0, remaining - fondfontDelta.candidates.length);
    sourceResults.fondfont = {
        status: fondfontDelta.status,
        pagesFetched: fondfontDelta.pagesFetched,
        stoppedAtCursor: fondfontDelta.stoppedAtCursor,
        hitSafetyGuard: fondfontDelta.hitSafetyGuard,
        newMaxPostId: fondfontDelta.newMaxPostId,
        unseenAccepted: fondfontDelta.candidates.length,
        ...(fondfontDelta.error ? { error: fondfontDelta.error } : {}),
    };

    // 4. fontshub
    const fontshubDelta = await fetchFontshubDelta(
        cursor.sourceCursors?.fontshub,
        seenMirrorHashes,
        seenFontshubSlugs,
        remaining
    );
    collectedCandidates.push(...fontshubDelta.candidates);
    if (!unlimited) remaining = Math.max(0, remaining - fontshubDelta.candidates.length);
    sourceResults.fontshub = {
        status: fontshubDelta.status,
        pagesFetched: fontshubDelta.pagesFetched,
        detailPagesFetched: fontshubDelta.detailPagesFetched,
        detailErrors: fontshubDelta.detailErrors,
        stoppedAtCursor: fontshubDelta.stoppedAtCursor,
        paginationRepeated: fontshubDelta.paginationRepeated,
        hitSafetyGuard: fontshubDelta.hitSafetyGuard,
        latestSlug: fontshubDelta.newLatestSlug,
        unseenAccepted: fontshubDelta.candidates.length,
        ...(fontshubDelta.error ? { error: fontshubDelta.error } : {}),
    };

    // ---- Deduplication (NEVER touch existing.popularity!) ----
    let mirrorsAddedToExisting = 0;
    const modifiedExistingMirrors = new Map(); // canonicalId -> cloned mirrors array
    const newFontsById = new Map();

    for (const candidate of collectedCandidates) {
        if (!candidate?.family) continue;
        const cleanFamily = normalizeFamilyDisplayName(candidate.family);
        const canonicalId = normalizeCanonicalKey(cleanFamily);
        if (!canonicalId) continue;

        const existing = existingById.get(canonicalId);
        if (existing) {
            if (candidate.mirror) {
                const clonedMirrors =
                    modifiedExistingMirrors.get(canonicalId) ||
                    (Array.isArray(existing.mirrors) ? existing.mirrors.map((m) => ({ ...m })) : []);
                if (appendMirrorIfNew(clonedMirrors, candidate.mirror)) {
                    modifiedExistingMirrors.set(canonicalId, clonedMirrors);
                    mirrorsAddedToExisting += 1;
                }
            }
            continue;
        }

        const pending = newFontsById.get(canonicalId);
        if (!pending) {
            newFontsById.set(canonicalId, createNewFontRecord(candidate, canonicalId, nowIso));
        } else {
            if (candidate.mirror) appendMirrorIfNew(pending.mirrors, candidate.mirror);
            pending.scripts = mergeUniqueStrings(pending.scripts, candidate.scripts || []);
            pending.languages = mergeUniqueStrings(pending.languages, candidate.languages || []);
            pending.categories = mergeUniqueStrings(pending.categories, candidate.categories || []);
            pending.arabicStyles = mergeUniqueStrings(pending.arabicStyles, candidate.arabicStyles || []);
            pending.stylesCount = Math.max(pending.stylesCount || 1, Number(candidate.stylesCount || 1));
            pending.isVariable = Boolean(pending.isVariable || candidate.isVariable);
            const candFoundry = String(candidate.foundry || "").trim();
            if (!pending.foundry && candFoundry && !isGarbageFoundry(candFoundry)) {
                pending.foundry = candFoundry;
                pending.foundryTier = 2;
            }
            if (!pending.previewWoff2 && candidate.previewWoff2) pending.previewWoff2 = candidate.previewWoff2;
            const cy = extractYearFromInput(candidate.releaseYear);
            if (cy && (!pending.releaseYear || cy < pending.releaseYear)) pending.releaseYear = cy;
        }
    }

    const newFonts = Array.from(newFontsById.values());

    // ---- Incremental Ranking (NEW FONTS ONLY) ----
    const cachedSignals = loadCachedRankingSignals();
    const catalogIndex = buildCatalogMatchIndex(existingFonts);
    const existingIconByKey = buildLatinIconLookup(existingFonts);

    const newlyRankedSamples = [];
    for (const nf of newFonts) {
        const pop = scoreSingleFontIncremental({
            font: nf,
            cachedSignals,
            catalogIndex,
            nowIso,
            existingIconByKey,
            adaptiveWindowMonths,
        });
        nf.popularity = {
            ...pop,
            releaseYear: pop.releaseYear ?? nf.releaseYear ?? null,
            firstSeenAt: nowIso,
        };
        if (newlyRankedSamples.length < 10) {
            newlyRankedSamples.push({
                canonicalId: nf.canonicalId,
                family: nf.family,
                source: nf.foundrySource,
                isArabic: isArabicCatalogFont(nf),
                stylesCount: nf.stylesCount,
                mirrorsCount: nf.mirrors.length,
                score: nf.popularity.score,
                trendingScore: nf.popularity.trendingScore,
                featuredScore: nf.popularity.featuredScore,
                arabicScore: nf.popularity.arabicScore,
                arabicTrendingScore: nf.popularity.arabicTrendingScore,
                badges: nf.popularity.badges,
            });
        }
    }

    // Verify 0 existing font popularity objects were mutated
    let existingScoresUntouched = 0;
    let existingScoresMutated = 0;
    for (const f of existingFonts) {
        const afterFp = fingerprintPopularity(f.popularity);
        if (afterFp === prePopFingerprints.get(f.canonicalId)) {
            existingScoresUntouched += 1;
        } else {
            existingScoresMutated += 1;
        }
    }
    if (existingScoresMutated > 0) {
        throw new Error(
            `CRITICAL: ${existingScoresMutated} existing font popularity objects were mutated!`
        );
    }

    // Synthetic in-memory self-check when dry-run finds 0 new fonts
    let selfCheck = null;
    if (args.dryRun && newFonts.length === 0) {
        selfCheck = runSyntheticSelfCheck({
            cachedSignals,
            catalogIndex,
            existingIconByKey,
            adaptiveWindowMonths,
            nowIso,
        });
    }

    // ---- Persist (ONLY when NOT --dry-run) ----
    let persisted = false;
    let r2UploadReport = null;
    let r2StateUploadReport = null;
    if (!args.dryRun) {
        const updatedExisting = existingFonts.map((f) => {
            const newMirrors = modifiedExistingMirrors.get(f.canonicalId);
            return newMirrors
                ? { ...f, mirrors: newMirrors, popularity: { ...(f.popularity || {}) } }
                : { ...f, popularity: { ...(f.popularity || {}) } };
        });
        const allFonts = [...updatedExisting, ...newFonts];

        // Update ONLY rankOverall / rankArabic cleanly without altering any score field!
        const nonArabicSorted = allFonts
            .filter((f) => !isArabicCatalogFont(f))
            .sort((a, b) => {
                const pa = a.popularity || {};
                const pb = b.popularity || {};
                if ((pb.score || 0) !== (pa.score || 0)) return (pb.score || 0) - (pa.score || 0);
                if ((pb.featuredScore || 0) !== (pa.featuredScore || 0)) {
                    return (pb.featuredScore || 0) - (pa.featuredScore || 0);
                }
                return countDistinctMirrors(b) - countDistinctMirrors(a);
            });
        nonArabicSorted.forEach((f, idx) => {
            f.popularity.rankOverall = idx + 1;
            f.popularity.rankArabic = null;
        });

        const arabicSorted = allFonts
            .filter((f) => isArabicCatalogFont(f))
            .sort((a, b) => {
                const pa = a.popularity || {};
                const pb = b.popularity || {};
                if ((pb.arabicScore || 0) !== (pa.arabicScore || 0)) {
                    return (pb.arabicScore || 0) - (pa.arabicScore || 0);
                }
                if ((pb.arabicFeaturedScore || 0) !== (pa.arabicFeaturedScore || 0)) {
                    return (pb.arabicFeaturedScore || 0) - (pa.arabicFeaturedScore || 0);
                }
                return countDistinctMirrors(b) - countDistinctMirrors(a);
            });
        arabicSorted.forEach((f, idx) => {
            f.popularity.rankArabic = idx + 1;
            f.popularity.rankOverall = null;
        });

        // Assert ALL 6 score fields on every existing font are strictly untouched
        for (let i = 0; i < existingFonts.length; i++) {
            const before = existingFonts[i].popularity || {};
            const after = updatedExisting[i].popularity || {};
            for (const key of [
                "score",
                "trendingScore",
                "featuredScore",
                "arabicScore",
                "arabicTrendingScore",
                "arabicFeaturedScore",
            ]) {
                if (before[key] !== after[key]) {
                    throw new Error(
                        `CRITICAL: Existing score field ${key} changed on ${existingFonts[i].canonicalId} (${before[key]} -> ${after[key]})`
                    );
                }
            }
        }

        const nextPopPacks = rebuildShelvesAndPacksWithoutRescoring(allFonts, prevPopPacks, nowIso);
        const verifiedIndex = readJsonIfExists(VERIFIED_FOUNDRIES_PATH);
        const nextFoundryDb = buildFoundryDbPayload(allFonts, verifiedIndex);

        const outCatalog = isEnvelope
            ? {
                  ...rawCatalog,
                  generatedAt: nowIso,
                  totalFonts: allFonts.length,
                  fonts: allFonts,
              }
            : allFonts;

        const catalogMeta = writeJsonGzAtomic(CATALOG_PATH, outCatalog);
        const popPacksMeta = writeJsonGzAtomic(POP_PACKS_PATH, nextPopPacks);
        const foundryDbMeta = writeJsonGzAtomic(FOUNDRY_DB_PATH, nextFoundryDb);

        const prevManifest = readJsonIfExists(MANIFEST_PATH) || {};
        const prevFiles = prevManifest.files || {};
        const prevCatalogFile =
            prevFiles.catalogMaster && typeof prevFiles.catalogMaster === "object"
                ? prevFiles.catalogMaster
                : {};
        const prevCounts = prevManifest.counts || {};
        const prevChecksums = prevManifest.checksums || {};

        const nextManifest = {
            ...prevManifest,
            snapshotId: makeSnapshotId(nowIso),
            generatedAt: nowIso,
            counts: {
                ...prevCounts,
                canonicalFonts: allFonts.length,
                arabicFonts: arabicSorted.length,
                foundries: nextFoundryDb.totalFoundries,
                packs: Array.isArray(nextPopPacks.packs) ? nextPopPacks.packs.length : prevCounts.packs,
            },
            files: {
                ...prevFiles,
                catalogMaster: {
                    ...prevCatalogFile,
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
                ...prevChecksums,
                "catalog_master.json.gz": catalogMeta.sha256,
            },
        };
        writeFileAtomic(MANIFEST_PATH, JSON.stringify(nextManifest, null, 2));

        // Update weekly_ingest_state.json cursor
        for (const nf of newFonts) {
            seenCanonicalIds.add(nf.canonicalId);
            for (const m of nf.mirrors || []) {
                if (m.url) seenMirrorHashes.add(hashMirrorUrl(m.url));
                if (m.pageUrl) seenMirrorHashes.add(hashMirrorUrl(m.pageUrl));
            }
        }
        for (const mirrors of modifiedExistingMirrors.values()) {
            for (const m of mirrors) {
                if (m.url) seenMirrorHashes.add(hashMirrorUrl(m.url));
                if (m.pageUrl) seenMirrorHashes.add(hashMirrorUrl(m.pageUrl));
            }
        }
        for (const slug of fontshubDelta.newSlugsFound) {
            seenFontshubSlugs.add(slug);
        }

        const nextCanonical = Array.from(seenCanonicalIds).sort();
        const nextMirrorHashes = Array.from(seenMirrorHashes).sort();
        const nextFontshubSlugs = Array.from(seenFontshubSlugs).sort();

        const nextCursor = {
            version: 2,
            seededAt: cursor.seededAt || nowIso,
            lastRunAt: nowIso,
            seenCanonicalIdsCount: nextCanonical.length,
            seenCanonicalIds: nextCanonical,
            seenMirrorUrls: {
                count: nextMirrorHashes.length,
                algo: "sha256-16",
                hashes: nextMirrorHashes,
            },
            sourceCursors: {
                vk_topic: {
                    ...(cursor.sourceCursors?.vk_topic || {}),
                    maxPostId: Math.max(
                        Number(cursor.sourceCursors?.vk_topic?.maxPostId || 0),
                        vkDelta.newMaxPostId || 0
                    ),
                    maxOffset: Math.max(
                        Number(cursor.sourceCursors?.vk_topic?.maxOffset || 0),
                        vkDelta.newMaxOffset || 0
                    ),
                    totalComments: Math.max(
                        Number(cursor.sourceCursors?.vk_topic?.totalComments || 0),
                        vkDelta.totalComments || 0
                    ),
                    latestPageUrl:
                        vkDelta.newLatestPageUrl || cursor.sourceCursors?.vk_topic?.latestPageUrl || null,
                },
                dafontfile: {
                    ...(cursor.sourceCursors?.dafontfile || {}),
                    maxPostId: Math.max(
                        Number(cursor.sourceCursors?.dafontfile?.maxPostId || 0),
                        dafontDelta.newMaxPostId || 0
                    ),
                    latestUrl:
                        dafontDelta.newLatestUrl || cursor.sourceCursors?.dafontfile?.latestUrl || null,
                },
                fondfont: {
                    ...(cursor.sourceCursors?.fondfont || {}),
                    maxPostId: Math.max(
                        Number(cursor.sourceCursors?.fondfont?.maxPostId || 0),
                        fondfontDelta.newMaxPostId || 0
                    ),
                    latestUrl:
                        fondfontDelta.newLatestUrl || cursor.sourceCursors?.fondfont?.latestUrl || null,
                },
                fontshub: {
                    count: nextFontshubSlugs.length,
                    latestSlug:
                        fontshubDelta.newLatestSlug || cursor.sourceCursors?.fontshub?.latestSlug || null,
                    latestUrl:
                        fontshubDelta.newLatestUrl || cursor.sourceCursors?.fontshub?.latestUrl || null,
                    seenSlugsCount: nextFontshubSlugs.length,
                    seenSlugs: nextFontshubSlugs,
                },
            },
        };
        writeFileAtomic(CURSOR_PATH, JSON.stringify(nextCursor));
        persisted = true;

        if (args.uploadR2) {
            console.log("[weekly_ingest_and_rank] Uploading snapshot & state to Cloudflare R2...");
            r2UploadReport = await uploadSnapshotDirToR2(SNAPSHOT_DIR);
            r2StateUploadReport = await uploadStateFilesToR2(SNAPSHOT_DIR);
        }
    }

    const summary = {
        mode: args.dryRun ? "dry-run" : "apply",
        runAt: nowIso,
        limit: args.limit,
        existingCount: existingFonts.length,
        candidatesCollected: collectedCandidates.length,
        newFontsAdded: newFonts.length,
        mirrorsAddedToExisting,
        newlyRankedCount: newFonts.length,
        existingScoresUntouched,
        persisted,
        sourceResults,
        ...(newlyRankedSamples.length > 0 ? { newlyRankedSamples } : {}),
        ...(selfCheck ? { selfCheck } : {}),
        ...(r2PullReport ? { r2PullReport } : {}),
        ...(r2UploadReport ? { r2UploadReport } : {}),
        ...(r2StateUploadReport ? { r2StateUploadReport } : {}),
    };

    console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) {
    main().catch((err) => {
        console.error("[weekly_ingest_and_rank] ERROR:", err?.message || err);
        process.exit(1);
    });
}

module.exports = {
    buildCursorStateFromCatalog,
    runSyntheticSelfCheck,
    createNewFontRecord,
    appendMirrorIfNew,
    parseFontshubDetailPage,
};
