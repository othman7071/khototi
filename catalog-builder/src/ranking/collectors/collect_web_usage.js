/**
 * Phase R1 — Subagent A: Web Usage Collector
 *
 * Collects bulk, polite web font adoption & velocity signals from:
 *   1. Google Fonts metadata API (popularity rank, trending rank, dateAdded, subsets, axes)
 *   2. Fontsource catalog API + npm registry search (@fontsource/* popularity/downloads)
 *   3. Polite single-package npm 90-day download range for top ~90 priority packages
 *      (last-30d downloads + 30d-vs-90d growth ratio; stops early on any HTTP 429)
 *   4. Optional HTTP Archive JSON ingestion (vault_snapshots/ranking_signals/httparchive_fonts.json)
 *
 * Writes normalized output to vault_snapshots/ranking_signals/web_usage.json.
 * Exports collectWebUsage({ force, cacheMaxAgeHours }).
 */

const fs = require("fs");
const path = require("path");
const {
    USER_AGENT,
    writeFileAtomic,
    slugifyFamilyKey,
    normalizeFamilyDisplayName,
    normalizeCanonicalKey,
    runWithConcurrency,
} = require("../../utils");

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const SIGNALS_DIR = path.join(REPO_ROOT, "vault_snapshots", "ranking_signals");
const OUTPUT_PATH = path.join(SIGNALS_DIR, "web_usage.json");
const HTTP_ARCHIVE_PATH = path.join(SIGNALS_DIR, "httparchive_fonts.json");

const GOOGLE_FONTS_META_URL = "https://fonts.google.com/metadata/fonts";
const FONTSOURCE_CATALOG_URL = "https://api.fontsource.org/v1/fonts";
const NPM_SEARCH_BASE_URL = "https://registry.npmjs.org/-/v1/search";
const NPM_DOWNLOADS_RANGE_BASE = "https://api.npmjs.org/downloads/range";
const NPM_DOWNLOADS_POINT_BASE = "https://api.npmjs.org/downloads/point/last-month";

const DEFAULT_TIMEOUT_MS = 18000;
const NPM_SEARCH_QUERY = "keywords:fontsource";
const NPM_SEARCH_PAGE_SIZE = 250;
const NPM_SEARCH_MAX_PAGES = 5;
const NPM_DETAIL_LIMIT = 18;
const NPM_DETAIL_CONCURRENCY = 1;
const NPM_DETAIL_DELAY_MS = 400;
const BETWEEN_SOURCE_DELAY_MS = 350;
const NPM_MIN_DOWNLOADS_FOR_GROWTH = 5000;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp01(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return 0;
    return Math.max(0, Math.min(1, x));
}

function round(n, digits = 4) {
    const f = Math.pow(10, digits);
    return Math.round(Number(n) * f) / f;
}

function mapCategory(raw) {
    const s = String(raw || "").toLowerCase();
    if (/slab/.test(s)) return "Slab Serif";
    if (/sans/.test(s)) return "Sans Serif";
    if (/serif/.test(s)) return "Serif";
    if (/mono/.test(s)) return "Monospace";
    if (/hand|script|callig/.test(s)) return "Script";
    if (/display|poster|blackletter|novel/.test(s)) return "Display";
    return "Sans Serif";
}

function extractReleaseYear(dateStr) {
    if (!dateStr) return null;
    const m = String(dateStr).match(/^(\d{4})/);
    if (!m) return null;
    const yr = Number(m[1]);
    return yr >= 1980 && yr <= 2035 ? yr : null;
}

function computeRecencyScore(dateStr, nowMs = Date.now()) {
    if (!dateStr) return 0;
    const ts = Date.parse(dateStr);
    if (!Number.isFinite(ts)) return 0;
    const ageDays = Math.max(0, (nowMs - ts) / 86400000);
    const ageMonths = ageDays / 30.4375;
    if (ageMonths <= 6) return 1.0;
    if (ageMonths <= 12) return round(1.0 - ((ageMonths - 6) / 6) * 0.2, 4); // 1.0 -> 0.80
    if (ageMonths <= 24) return round(0.8 - ((ageMonths - 12) / 12) * 0.25, 4); // 0.80 -> 0.55
    if (ageMonths <= 36) return round(0.55 - ((ageMonths - 24) / 12) * 0.25, 4); // 0.55 -> 0.30
    if (ageMonths <= 60) return round(0.3 - ((ageMonths - 36) / 24) * 0.2, 4); // 0.30 -> 0.10
    return 0.05;
}

/**
 * Smooth 0..1 rank signal blending linear percentile and log-rank so
 * top-10/top-100 fonts separate cleanly while long-tail decays smoothly.
 */
function rankToSignal(rank, total) {
    const r = Number(rank);
    const t = Math.max(2, Number(total) || 2);
    if (!Number.isFinite(r) || r <= 0) return 0;
    const clampedRank = Math.max(1, Math.min(r, t));
    const linear = 1 - (clampedRank - 1) / (t - 1);
    const logScore = 1 - Math.log(clampedRank) / Math.log(t);
    return clamp01(round(0.5 * linear + 0.5 * logScore, 4));
}

function formatUtcDate(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Create a polite HTTP fetcher that tracks requestCount, http429Count,
 * uses a realistic User-Agent, enforces 18s timeouts, and never retries aggressively.
 */
function createPoliteClient(stats) {
    return {
        async getJson(url, { timeoutMs = DEFAULT_TIMEOUT_MS, stripXssi = false } = {}) {
            stats.requestCount += 1;
            let res;
            try {
                res = await fetch(url, {
                    headers: {
                        "User-Agent": USER_AGENT,
                        Accept: "application/json, text/plain, */*",
                        "Accept-Language": "en-US,en;q=0.9",
                    },
                    redirect: "follow",
                    signal: AbortSignal.timeout(timeoutMs),
                });
            } catch (err) {
                return { ok: false, status: 0, rateLimited: false, error: err?.message || String(err) };
            }

            if (res.status === 429) {
                stats.http429Count += 1;
                return { ok: false, status: 429, rateLimited: true, error: `HTTP 429 Too Many Requests` };
            }

            if (!res.ok) {
                return { ok: false, status: res.status, rateLimited: false, error: `HTTP ${res.status}` };
            }

            let text;
            try {
                text = await res.text();
            } catch (err) {
                return { ok: false, status: res.status, rateLimited: false, error: err?.message || String(err) };
            }

            if (stripXssi) {
                text = text.replace(/^\)\]\}'\s*\n?/, "");
            }

            try {
                return { ok: true, status: res.status, rateLimited: false, data: JSON.parse(text) };
            } catch (err) {
                return { ok: false, status: res.status, rateLimited: false, error: `JSON parse error: ${err.message}` };
            }
        },
    };
}

function readCachedResult(maxAgeHours) {
    try {
        if (!fs.existsSync(OUTPUT_PATH)) return null;
        const raw = fs.readFileSync(OUTPUT_PATH, "utf8");
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.fetchedAt || !Array.isArray(parsed.entries)) return null;
        const ageMs = Date.now() - Date.parse(parsed.fetchedAt);
        if (!Number.isFinite(ageMs) || ageMs < 0) return null;
        if (ageMs < maxAgeHours * 3600 * 1000) {
            return parsed;
        }
    } catch {
        return null;
    }
    return null;
}

async function fetchGoogleFonts(client, notes) {
    const res = await client.getJson(GOOGLE_FONTS_META_URL, { timeoutMs: 20000, stripXssi: true });
    if (!res.ok) {
        notes.push(`google_fonts failed: ${res.error}`);
        return { ok: false, rateLimited: res.rateLimited, total: 0, items: [] };
    }

    const rawList = Array.isArray(res.data?.familyMetadataList) ? res.data.familyMetadataList : [];
    const total = rawList.length;
    if (!total) {
        notes.push("google_fonts returned empty familyMetadataList");
        return { ok: false, rateLimited: false, total: 0, items: [] };
    }

    // Google Fonts popularity/trending ranks can exceed list.length when deprecated/hidden families leave gaps.
    let maxPopularityRank = total;
    let maxTrendingRank = total;
    for (const item of rawList) {
        const p = Number(item?.popularity);
        const t = Number(item?.trending);
        if (Number.isFinite(p) && p > maxPopularityRank) maxPopularityRank = p;
        if (Number.isFinite(t) && t > maxTrendingRank) maxTrendingRank = t;
    }

    const items = [];
    for (let i = 0; i < rawList.length; i++) {
        const item = rawList[i];
        if (!item?.family) continue;
        const name = normalizeFamilyDisplayName(item.family);
        const slug = slugifyFamilyKey(name);
        if (!slug) continue;

        const subsets = Array.isArray(item.subsets) ? item.subsets : [];
        const designers = Array.isArray(item.designers) ? item.designers : [];
        const axes = Array.isArray(item.axes) ? item.axes : [];
        const stylesCount = item.fonts ? Object.keys(item.fonts).length : 0;
        const dateAdded = item.dateAdded || null;
        const popularityRank = Number.isFinite(Number(item.popularity)) ? Number(item.popularity) : maxPopularityRank;
        const trendingRank = Number.isFinite(Number(item.trending)) ? Number(item.trending) : maxTrendingRank;

        items.push({
            name,
            slug,
            canonicalKey: normalizeCanonicalKey(name),
            foundry: designers[0] || "Google Fonts",
            designers,
            category: mapCategory(item.category),
            rawCategory: item.category || null,
            subsets,
            isArabic: subsets.includes("arabic"),
            dateAdded,
            releaseYear: extractReleaseYear(dateAdded),
            isVariable: axes.length > 0,
            axesCount: axes.length,
            stylesCount,
            popularityRank,
            trendingRank,
            maxPopularityRank,
            maxTrendingRank,
            totalFamilies: total,
        });
    }

    notes.push(`google_fonts ok: ${items.length} families`);
    return { ok: true, rateLimited: false, total, items };
}

async function fetchFontsourceCatalog(client, notes) {
    const res = await client.getJson(FONTSOURCE_CATALOG_URL, { timeoutMs: 20000 });
    if (!res.ok) {
        notes.push(`fontsource catalog failed: ${res.error}`);
        return { ok: false, rateLimited: res.rateLimited, items: [] };
    }

    const list = Array.isArray(res.data) ? res.data : [];
    const items = [];
    for (const item of list) {
        if (!item?.id || !item?.family) continue;
        const name = normalizeFamilyDisplayName(item.family);
        const slug = slugifyFamilyKey(name);
        if (!slug) continue;
        const subsets = Array.isArray(item.subsets) ? item.subsets : [];
        const weights = Array.isArray(item.weights) ? item.weights : [];
        const styles = Array.isArray(item.styles) ? item.styles : [];
        items.push({
            id: String(item.id).trim(),
            name,
            slug,
            canonicalKey: normalizeCanonicalKey(name),
            category: mapCategory(item.category),
            rawCategory: item.category || null,
            subsets,
            isArabic: subsets.includes("arabic"),
            weightsCount: weights.length,
            stylesCount: Math.max(1, weights.length * Math.max(1, styles.length)),
            isVariable: Boolean(item.variable),
            lastModified: item.lastModified || null,
            releaseYear: extractReleaseYear(item.lastModified),
        });
    }

    notes.push(`fontsource catalog ok: ${items.length} families`);
    return { ok: true, rateLimited: false, items };
}

async function fetchNpmFontsourceSearch(client, notes) {
    const byId = new Map();
    let pagesFetched = 0;
    let rateLimited = false;
    let rawMatched = 0;

    for (let page = 0; page < NPM_SEARCH_MAX_PAGES; page++) {
        const from = page * NPM_SEARCH_PAGE_SIZE;
        const url = `${NPM_SEARCH_BASE_URL}?text=${encodeURIComponent(NPM_SEARCH_QUERY)}&size=${NPM_SEARCH_PAGE_SIZE}&from=${from}`;
        const res = await client.getJson(url, { timeoutMs: DEFAULT_TIMEOUT_MS });
        if (!res.ok) {
            notes.push(`npm search page ${page + 1} (from=${from}) stopped: ${res.error}`);
            if (res.rateLimited) rateLimited = true;
            break;
        }

        pagesFetched += 1;
        const objects = Array.isArray(res.data?.objects) ? res.data.objects : [];
        if (!objects.length) break;

        for (const obj of objects) {
            const pkg = obj?.package;
            const pkgName = String(pkg?.name || "");
            let id = null;
            let isVarPkg = false;
            if (pkgName.startsWith("@fontsource/")) {
                id = pkgName.slice("@fontsource/".length).trim();
            } else if (pkgName.startsWith("@fontsource-variable/")) {
                id = pkgName.slice("@fontsource-variable/".length).trim();
                isVarPkg = true;
            } else {
                continue;
            }
            if (!id) continue;
            rawMatched += 1;

            const searchPopularity = Number(obj?.score?.detail?.popularity);
            const searchFinal = Number(obj?.score?.final);
            const monthlyDl = Number(obj?.downloads?.monthly);
            const weeklyDl = Number(obj?.downloads?.weekly);

            const prev = byId.get(id) || {
                id,
                packageName: `@fontsource/${id}`,
                packages: [],
                searchPopularity: null,
                searchScore: null,
                staticMonthlyDownloads: 0,
                staticWeeklyDownloads: 0,
                variableMonthlyDownloads: 0,
                variableWeeklyDownloads: 0,
                searchMonthlyDownloads: 0,
                searchWeeklyDownloads: 0,
                publishedAt: null,
            };

            if (!prev.packages.includes(pkgName)) prev.packages.push(pkgName);
            if (!isVarPkg) prev.packageName = pkgName;
            if (Number.isFinite(searchPopularity)) {
                prev.searchPopularity = Math.max(prev.searchPopularity || 0, round(searchPopularity, 4));
            }
            if (Number.isFinite(searchFinal)) {
                prev.searchScore = Math.max(prev.searchScore || 0, round(searchFinal, 4));
            }
            if (Number.isFinite(monthlyDl) && monthlyDl > 0) {
                if (isVarPkg) prev.variableMonthlyDownloads += monthlyDl;
                else prev.staticMonthlyDownloads += monthlyDl;
                prev.searchMonthlyDownloads = prev.staticMonthlyDownloads + prev.variableMonthlyDownloads;
            }
            if (Number.isFinite(weeklyDl) && weeklyDl > 0) {
                if (isVarPkg) prev.variableWeeklyDownloads += weeklyDl;
                else prev.staticWeeklyDownloads += weeklyDl;
                prev.searchWeeklyDownloads = prev.staticWeeklyDownloads + prev.variableWeeklyDownloads;
            }
            if (pkg?.date && (!prev.publishedAt || String(pkg.date) > String(prev.publishedAt))) {
                prev.publishedAt = pkg.date;
            }

            byId.set(id, prev);
        }

        if (objects.length < NPM_SEARCH_PAGE_SIZE) break;
        if (page + 1 < NPM_SEARCH_MAX_PAGES) await sleep(300);
    }

    // Derive 7d-vs-30d velocity ratio directly from npm search download counters (zero extra requests)
    for (const rec of byId.values()) {
        if (rec.searchMonthlyDownloads > 0 && rec.searchWeeklyDownloads > 0) {
            const annualizedMonthly = (rec.searchWeeklyDownloads * 30) / 7;
            rec.searchGrowthRatio = round(annualizedMonthly / rec.searchMonthlyDownloads, 3);
        } else {
            rec.searchGrowthRatio = null;
        }
    }

    notes.push(`npm search (${NPM_SEARCH_QUERY}) ok: ${byId.size} families (${rawMatched} packages) across ${pagesFetched} page(s)`);
    return { ok: byId.size > 0, rateLimited, byId };
}

function selectPriorityFontsourceIds(fontsourceItems, gfBySlug, npmSearchById, limit = NPM_DETAIL_LIMIT) {
    const fsById = new Map(fontsourceItems.map((it) => [it.id, it]));
    const selected = new Set();

    const addIfValid = (id) => {
        if (selected.size >= limit) return;
        const entry = npmSearchById.get(id);
        if (id && fsById.has(id) && (!entry || entry.staticMonthlyDownloads > 0 || !entry.packages?.length)) {
            selected.add(id);
        }
    };

    // High-signal benchmark & Arabic families first (if present in Fontsource)
    [
        "inter",
        "roboto",
        "geist",
        "bricolage-grotesque",
        "plus-jakarta-sans",
        "dm-sans",
        "space-grotesk",
        "montserrat",
        "poppins",
        "open-sans",
        "cairo",
        "alexandria",
        "ibm-plex-sans-arabic",
        "tajawal",
        "readex-pro",
    ].forEach(addIfValid);

    // Fill remaining slots by highest Google Fonts popularity rank
    const gfPopMatches = fontsourceItems
        .filter((it) => gfBySlug.has(it.slug) || gfBySlug.has(it.id))
        .map((it) => {
            const gf = gfBySlug.get(it.slug) || gfBySlug.get(it.id);
            return { id: it.id, rank: gf.popularityRank, trend: gf.trendingRank, isArabic: it.isArabic || gf.isArabic };
        })
        .sort((a, b) => a.rank - b.rank);

    for (const m of gfPopMatches) {
        if (selected.size >= limit) break;
        addIfValid(m.id);
    }

    // Fill any leftover slots from top npm search downloads
    const npmRanked = Array.from(npmSearchById.values())
        .filter((n) => fsById.has(n.id))
        .sort((a, b) => (b.searchMonthlyDownloads || 0) - (a.searchMonthlyDownloads || 0));

    for (const n of npmRanked) {
        if (selected.size >= limit) break;
        addIfValid(n.id);
    }

    return Array.from(selected);
}

async function fetchNpmPackageDownloads(client, packageIds, notes) {
    const results = new Map();
    if (!packageIds.length) return { ok: false, rateLimited: false, results };

    const nowMs = Date.now();
    // End at yesterday UTC (npm downloads API lags ~1 day)
    const endMs = nowMs - 86400000;
    const startMs = endMs - 89 * 86400000; // 90-day inclusive window
    const startDate = formatUtcDate(startMs);
    const endDate = formatUtcDate(endMs);

    let rateLimited = false;
    let okCount = 0;
    let failCount = 0;

    await runWithConcurrency(packageIds, NPM_DETAIL_CONCURRENCY, async (id) => {
        if (rateLimited) return;

        const pkgEncoded = encodeURIComponent(`@fontsource/${id}`);
        const rangeUrl = `${NPM_DOWNLOADS_RANGE_BASE}/${startDate}:${endDate}/${pkgEncoded}`;
        const res = await client.getJson(rangeUrl, { timeoutMs: DEFAULT_TIMEOUT_MS });

        if (res.rateLimited) {
            rateLimited = true;
            notes.push(`npm downloads stopped early on HTTP 429 at @fontsource/${id} after ${okCount} ok responses`);
            return;
        }

        if (res.ok && Array.isArray(res.data?.downloads) && res.data.downloads.length > 0) {
            const days = res.data.downloads;
            const totalDays = days.length;
            const splitIdx = Math.max(0, totalDays - 30);
            let last30d = 0;
            let prevSum = 0;
            for (let i = 0; i < totalDays; i++) {
                const count = Number(days[i]?.downloads) || 0;
                if (i >= splitIdx) last30d += count;
                else prevSum += count;
            }
            const prevDays = splitIdx;
            const total90d = last30d + prevSum;
            const prev30dAvg = prevDays > 0 ? prevSum / (prevDays / 30) : 0;
            const growthRatio = prev30dAvg > 0 ? round(last30d / prev30dAvg, 3) : null;

            results.set(id, {
                npmDownloads30d: last30d,
                npmDownloads90d: total90d,
                npmPrev30dAvg: Math.round(prev30dAvg),
                npmGrowthRatio: growthRatio,
                rangeDays: totalDays,
                source: "range_90d",
            });
            okCount += 1;
        } else if (!rateLimited && res.status === 404) {
            // Package might be newly renamed/missing; skip silently
            failCount += 1;
        } else if (!rateLimited) {
            // One gentle point-endpoint fallback if range endpoint returned an unexpected error
            const pointUrl = `${NPM_DOWNLOADS_POINT_BASE}/${pkgEncoded}`;
            const pRes = await client.getJson(pointUrl, { timeoutMs: DEFAULT_TIMEOUT_MS });
            if (pRes.rateLimited) {
                rateLimited = true;
                notes.push(`npm downloads point fallback stopped early on HTTP 429 at @fontsource/${id}`);
                return;
            }
            if (pRes.ok && Number.isFinite(Number(pRes.data?.downloads))) {
                results.set(id, {
                    npmDownloads30d: Number(pRes.data.downloads),
                    npmDownloads90d: null,
                    npmPrev30dAvg: null,
                    npmGrowthRatio: null,
                    rangeDays: 30,
                    source: "point_30d",
                });
                okCount += 1;
            } else {
                failCount += 1;
            }
        }

        if (!rateLimited) await sleep(NPM_DETAIL_DELAY_MS);
    });

    notes.push(`npm downloads ok: ${okCount}/${packageIds.length} packages (${startDate}..${endDate}, fails=${failCount})`);
    return { ok: okCount > 0, rateLimited, results };
}

function loadOptionalHttpArchive(notes) {
    if (!fs.existsSync(HTTP_ARCHIVE_PATH)) {
        notes.push("httparchive_fonts.json not present (optional — skipped)");
        return [];
    }
    try {
        const raw = JSON.parse(fs.readFileSync(HTTP_ARCHIVE_PATH, "utf8"));
        const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.entries) ? raw.entries : [];
        const clean = [];
        for (const row of rows) {
            const name = normalizeFamilyDisplayName(row?.name || row?.family || "");
            const slug = slugifyFamilyKey(row?.slug || name);
            if (!name || !slug) continue;
            const origins = Number(row?.httpArchiveOrigins ?? row?.origins ?? row?.originCount ?? 0);
            const pct = Number(row?.httpArchivePct ?? row?.pct ?? row?.originPct ?? 0);
            if (origins <= 0 && pct <= 0) continue;
            clean.push({
                name,
                slug,
                httpArchiveOrigins: Math.max(0, Math.round(origins)),
                httpArchivePct: pct > 0 ? round(pct, 4) : 0,
            });
        }
        notes.push(`httparchive_fonts.json loaded: ${clean.length} entries`);
        return clean;
    } catch (err) {
        notes.push(`httparchive_fonts.json parse failed: ${err.message}`);
        return [];
    }
}

function computeNpmTrendScore(dl30d, growthRatio) {
    if (!Number.isFinite(dl30d) || dl30d <= 0) return 0;
    if (!Number.isFinite(growthRatio) || growthRatio <= 0) return 0;
    // Prevent tiny packages from spoofing massive velocity
    if (dl30d < NPM_MIN_DOWNLOADS_FOR_GROWTH) {
        return clamp01(round(((growthRatio - 0.9) / 1.0) * (dl30d / NPM_MIN_DOWNLOADS_FOR_GROWTH) * 0.5, 4));
    }
    // growthRatio: 0.7 -> 0, 1.0 -> 0.43, 1.3 -> 0.86, 1.4+ -> 1.0
    return clamp01(round((growthRatio - 0.7) / 0.7, 4));
}

async function collectWebUsage({ force = false, cacheMaxAgeHours = 24 } = {}) {
    if (!force) {
        const cached = readCachedResult(cacheMaxAgeHours);
        if (cached) {
            return cached;
        }
    }

    const nowMs = Date.now();
    const fetchedAt = new Date(nowMs).toISOString();
    const stats = { requestCount: 0, http429Count: 0 };
    const notes = [];
    const client = createPoliteClient(stats);

    // 1. Google Fonts Metadata
    const gf = await fetchGoogleFonts(client, notes);
    await sleep(BETWEEN_SOURCE_DELAY_MS);

    // 2. Fontsource Catalog
    const fsCat = await fetchFontsourceCatalog(client, notes);
    await sleep(BETWEEN_SOURCE_DELAY_MS);

    // 3. npm Registry Search for @fontsource/*
    const npmSearch = await fetchNpmFontsourceSearch(client, notes);

    const gfBySlug = new Map();
    const gfByCanonical = new Map();
    for (const item of gf.items) {
        gfBySlug.set(item.slug, item);
        if (item.canonicalKey && !gfByCanonical.has(item.canonicalKey)) {
            gfByCanonical.set(item.canonicalKey, item);
        }
    }

    // 4. Polite single-package npm downloads for top ~90 priority packages
    let npmDownloads = { ok: false, rateLimited: false, results: new Map() };
    if (fsCat.ok && !npmSearch.rateLimited) {
        const priorityIds = selectPriorityFontsourceIds(fsCat.items, gfBySlug, npmSearch.byId, NPM_DETAIL_LIMIT);
        notes.push(`npm downloads selected ${priorityIds.length} priority packages`);
        await sleep(BETWEEN_SOURCE_DELAY_MS);
        npmDownloads = await fetchNpmPackageDownloads(client, priorityIds, notes);
    } else if (npmSearch.rateLimited) {
        notes.push("npm downloads skipped due to earlier HTTP 429 on npm search");
    }

    // 5. Optional HTTP Archive ingestion
    const httpArchiveRows = loadOptionalHttpArchive(notes);

    // 6. Merge all sources into unified map keyed by slug
    const merged = new Map();

    const ensureEntry = (slug, seed) => {
        if (!merged.has(slug)) {
            merged.set(slug, {
                name: seed.name,
                slug,
                foundry: seed.foundry || "",
                category: seed.category || "Sans Serif",
                isArabic: Boolean(seed.isArabic),
                releaseYear: seed.releaseYear || null,
                _gf: null,
                _fs: null,
                _npmSearch: null,
                _npmDl: null,
                _ha: null,
                _sources: new Set(),
            });
        }
        return merged.get(slug);
    };

    for (const item of gf.items) {
        const rec = ensureEntry(item.slug, item);
        rec._gf = item;
        rec._sources.add("google_fonts");
        if (item.foundry) rec.foundry = item.foundry;
        if (item.isArabic) rec.isArabic = true;
        if (item.releaseYear && !rec.releaseYear) rec.releaseYear = item.releaseYear;
    }

    // Map canonicalKey -> slug for clean merging
    const canonicalToSlug = new Map();
    for (const [slug, rec] of merged.entries()) {
        const ck = normalizeCanonicalKey(rec.name);
        if (ck && !canonicalToSlug.has(ck)) canonicalToSlug.set(ck, slug);
    }

    for (const item of fsCat.items) {
        let targetSlug = merged.has(item.slug)
            ? item.slug
            : merged.has(item.id)
              ? item.id
              : canonicalToSlug.get(item.canonicalKey) || item.slug;

        const rec = ensureEntry(targetSlug, item);
        rec._fs = item;
        rec._sources.add("fontsource");
        if (item.isArabic) rec.isArabic = true;
        if (!rec.category && item.category) rec.category = item.category;
        if (!rec.releaseYear && item.releaseYear) rec.releaseYear = item.releaseYear;

        const ns = npmSearch.byId.get(item.id);
        if (ns) {
            rec._npmSearch = ns;
            rec._sources.add("npm_search");
        }
        const nd = npmDownloads.results.get(item.id);
        if (nd) {
            rec._npmDl = nd;
            rec._sources.add("npm_downloads");
        }
    }

    // Include any npm search entries not present in Fontsource catalog
    for (const [id, ns] of npmSearch.byId.entries()) {
        const slug = slugifyFamilyKey(id);
        if (merged.has(slug)) {
            const existing = merged.get(slug);
            if (!existing._npmSearch) {
                existing._npmSearch = ns;
                existing._sources.add("npm_search");
            }
        }
    }

    for (const ha of httpArchiveRows) {
        const ck = normalizeCanonicalKey(ha.name);
        const targetSlug = merged.has(ha.slug) ? ha.slug : canonicalToSlug.get(ck) || ha.slug;
        const rec = ensureEntry(targetSlug, { name: ha.name, category: "Sans Serif" });
        rec._ha = ha;
        rec._sources.add("httparchive");
    }

    // 7. Compute global normalization denominators
    let maxNpmDl = 0;
    let maxHaOrigins = 0;
    for (const rec of merged.values()) {
        const dl = Math.max(rec._npmDl?.npmDownloads30d ?? 0, rec._npmSearch?.searchMonthlyDownloads ?? 0);
        if (dl > maxNpmDl) maxNpmDl = dl;
        const haOrig = rec._ha?.httpArchiveOrigins ?? 0;
        if (haOrig > maxHaOrigins) maxHaOrigins = haOrig;
    }
    const logMaxNpmDl = maxNpmDl > 0 ? Math.log10(maxNpmDl + 1) : 1;
    const logMaxHaOrigins = maxHaOrigins > 0 ? Math.log10(maxHaOrigins + 1) : 1;

    // 8. Build final normalized entries array
    const entries = [];
    for (const rec of merged.values()) {
        const gfItem = rec._gf;
        const fsItem = rec._fs;
        const ns = rec._npmSearch;
        const nd = rec._npmDl;
        const ha = rec._ha;

        const gfPop = gfItem ? rankToSignal(gfItem.popularityRank, gfItem.maxPopularityRank) : null;
        const gfTrend = gfItem ? rankToSignal(gfItem.trendingRank, gfItem.maxTrendingRank) : null;
        const dateAdded = gfItem?.dateAdded || fsItem?.lastModified || null;
        const recencyScore = computeRecencyScore(gfItem?.dateAdded || null, nowMs);

        // Prefer combined static+variable monthly downloads from npm search when larger than single static package
        const npmDl30dRaw = Math.max(nd?.npmDownloads30d ?? 0, ns?.searchMonthlyDownloads ?? 0);
        const npmDl30d = npmDl30dRaw > 0 ? npmDl30dRaw : null;
        const npmGrowthRatio = nd?.npmGrowthRatio ?? ns?.searchGrowthRatio ?? null;
        const npmGrowthSource = nd?.npmGrowthRatio != null ? "range_90d" : ns?.searchGrowthRatio != null ? "search_7d_vs_30d" : null;

        let npmPop = null;
        if (Number.isFinite(npmDl30d) && npmDl30d > 0) {
            npmPop = clamp01(round(Math.log10(npmDl30d + 1) / logMaxNpmDl, 4));
        } else if (Number.isFinite(ns?.searchPopularity) && ns.searchPopularity > 0) {
            npmPop = clamp01(ns.searchPopularity);
        }

        const npmTrend =
            Number.isFinite(npmGrowthRatio) && Number.isFinite(npmDl30d)
                ? computeNpmTrendScore(npmDl30d, npmGrowthRatio)
                : null;

        let popularitySignal = 0;
        if (gfPop !== null && npmPop !== null) {
            popularitySignal = clamp01(0.65 * gfPop + 0.35 * npmPop);
        } else if (gfPop !== null) {
            popularitySignal = gfPop;
        } else if (npmPop !== null) {
            popularitySignal = clamp01(0.8 * npmPop);
        }

        let trendingSignal = 0;
        if (gfTrend !== null && npmTrend !== null) {
            trendingSignal = clamp01(0.45 * gfTrend + 0.35 * npmTrend + 0.2 * recencyScore);
        } else if (gfTrend !== null) {
            trendingSignal = clamp01(0.7 * gfTrend + 0.3 * recencyScore);
        } else if (npmTrend !== null) {
            trendingSignal = clamp01(0.75 * npmTrend + 0.25 * computeRecencyScore(fsItem?.lastModified || null, nowMs));
        } else if (fsItem?.lastModified) {
            trendingSignal = clamp01(0.25 * computeRecencyScore(fsItem.lastModified, nowMs));
        }

        if (ha) {
            const haSignal =
                ha.httpArchiveOrigins > 0
                    ? clamp01(Math.log10(ha.httpArchiveOrigins + 1) / logMaxHaOrigins)
                    : clamp01(ha.httpArchivePct / 5);
            if (popularitySignal > 0) {
                popularitySignal = clamp01(Math.max(popularitySignal, 0.7 * popularitySignal + 0.3 * haSignal));
            } else {
                popularitySignal = haSignal;
            }
        }

        const metrics = {
            sources: Array.from(rec._sources),
        };
        if (gfItem) {
            metrics.googleFonts = {
                popularityRank: gfItem.popularityRank,
                trendingRank: gfItem.trendingRank,
                maxPopularityRank: gfItem.maxPopularityRank,
                maxTrendingRank: gfItem.maxTrendingRank,
                totalFamilies: gfItem.totalFamilies,
                dateAdded: gfItem.dateAdded,
                subsets: gfItem.subsets,
                axesCount: gfItem.axesCount,
                isVariable: gfItem.isVariable,
                stylesCount: gfItem.stylesCount,
                designers: gfItem.designers,
            };
        }
        if (fsItem) {
            metrics.fontsource = {
                id: fsItem.id,
                subsets: fsItem.subsets,
                weightsCount: fsItem.weightsCount,
                stylesCount: fsItem.stylesCount,
                isVariable: fsItem.isVariable,
                lastModified: fsItem.lastModified,
            };
        }
        if (ns) {
            metrics.npmSearch = {
                packages: ns.packages,
                popularity: ns.searchPopularity,
                score: ns.searchScore,
                staticMonthlyDownloads: ns.staticMonthlyDownloads,
                variableMonthlyDownloads: ns.variableMonthlyDownloads,
                monthlyDownloads: ns.searchMonthlyDownloads,
                weeklyDownloads: ns.searchWeeklyDownloads,
            };
        }
        if (npmDl30d !== null) {
            metrics.npmDownloads30d = npmDl30d;
        }
        if (nd?.npmDownloads90d !== undefined && nd?.npmDownloads90d !== null) {
            metrics.npmDownloads90d = nd.npmDownloads90d;
        }
        if (npmGrowthRatio !== null) {
            metrics.npmGrowthRatio = npmGrowthRatio;
            metrics.npmGrowthSource = npmGrowthSource;
        }
        if (dateAdded && !gfItem) {
            metrics.dateAdded = dateAdded;
        }
        if (ha) {
            metrics.httpArchiveOrigins = ha.httpArchiveOrigins;
            metrics.httpArchivePct = ha.httpArchivePct;
        }

        entries.push({
            name: rec.name,
            slug: rec.slug,
            foundry: rec.foundry || "",
            category: rec.category,
            isArabic: rec.isArabic,
            releaseYear: rec.releaseYear || null,
            popularitySignal: round(popularitySignal, 4),
            trendingSignal: round(trendingSignal, 4),
            metrics,
        });
    }

    entries.sort((a, b) => b.popularitySignal - a.popularitySignal || b.trendingSignal - a.trendingSignal || a.name.localeCompare(b.name));

    let status = "fallback";
    if (gf.ok && fsCat.ok && !npmSearch.rateLimited && !npmDownloads.rateLimited) {
        status = "ok";
    } else if (gf.ok || fsCat.ok || httpArchiveRows.length > 0) {
        status = "partial";
    }

    const result = {
        source: "web_usage",
        fetchedAt,
        status,
        requestCount: stats.requestCount,
        http429Count: stats.http429Count,
        notes,
        entries,
    };

    writeFileAtomic(OUTPUT_PATH, JSON.stringify(result, null, 2));
    return result;
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const force = args.includes("--force");
    const maxAgeArg = args.find((a) => a.startsWith("--max-age-hours="));
    const cacheMaxAgeHours = maxAgeArg ? Number(maxAgeArg.split("=")[1]) || 24 : 24;

    const t0 = Date.now();
    collectWebUsage({ force, cacheMaxAgeHours })
        .then((res) => {
            const elapsedSec = ((Date.now() - t0) / 1000).toFixed(2);
            const samples = ["inter", "geist", "bricolage-grotesque", "cairo", "ibm-plex-sans-arabic", "roboto"]
                .map((slug) => res.entries.find((e) => e.slug === slug))
                .filter(Boolean)
                .map((e) => ({
                    name: e.name,
                    slug: e.slug,
                    isArabic: e.isArabic,
                    releaseYear: e.releaseYear,
                    popularitySignal: e.popularitySignal,
                    trendingSignal: e.trendingSignal,
                    gfPopRank: e.metrics?.googleFonts?.popularityRank ?? null,
                    gfTrendRank: e.metrics?.googleFonts?.trendingRank ?? null,
                    npmDownloads30d: e.metrics?.npmDownloads30d ?? null,
                    npmGrowthRatio: e.metrics?.npmGrowthRatio ?? null,
                    npmGrowthSource: e.metrics?.npmGrowthSource ?? null,
                    sources: e.metrics?.sources || [],
                }));

            console.log(
                JSON.stringify(
                    {
                        outputPath: OUTPUT_PATH,
                        status: res.status,
                        entryCount: res.entries.length,
                        arabicEntryCount: res.entries.filter((e) => e.isArabic).length,
                        withNpmDownloads30d: res.entries.filter((e) => e.metrics?.npmDownloads30d > 0).length,
                        withNpmGrowthRatio: res.entries.filter((e) => Number.isFinite(e.metrics?.npmGrowthRatio)).length,
                        requestCount: res.requestCount,
                        http429Count: res.http429Count,
                        elapsedSec: Number(elapsedSec),
                        notes: res.notes,
                        samples,
                    },
                    null,
                    2
                )
            );
        })
        .catch((err) => {
            console.error("[collect_web_usage] Fatal error:", err);
            process.exit(1);
        });
}

module.exports = {
    collectWebUsage,
    OUTPUT_PATH,
    HTTP_ARCHIVE_PATH,
};
