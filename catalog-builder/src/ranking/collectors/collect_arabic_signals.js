"use strict";

const fs = require("fs");
const path = require("path");
const { normalizeArabicFontName } = require("../arabic_policy");

const OUTPUT_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "vault_snapshots",
  "ranking_signals",
  "arabic_signals.json"
);

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const REQUEST_TIMEOUT_MS = 18000;
const MIN_DELAY_MS = 350;
const DEFAULT_CACHE_MAX_AGE_HOURS = 24;

const ARABIC_INDIC_MAP = {
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
  "۰": "0",
  "۱": "1",
  "۲": "2",
  "۳": "3",
  "۴": "4",
  "۵": "5",
  "۶": "6",
  "۷": "7",
  "۸": "8",
  "۹": "9",
};

const WEIGHT_SUFFIX_RE =
  /(?:[\s\-_]+)(?:extra\s*light|ultra\s*light|semi\s*bold|demi\s*bold|extra\s*bold|ultra\s*bold|hairline|thin|light|regular|normal|book|roman|medium|bold|black|heavy|italic|oblique|condensed|expanded|narrow|wide|variable|vf|\d{3})+$/i;

const GITHUB_EXCLUDE_RE =
  /\b(?:pdf|generator|converter|laravel|php\s+pdf|reshaper|reshaping|chrome\s+extension|browser\s+extension|magisk|kernelsu|systemless|font-module|spinner|claude|firmware|e-?reader|awesome-|curated\s+list|classification|ocr|dataset|test-arabic-fonts|testing\s+arabic\s+fonts|photo\s+text|installation\s+for\s+android|unicode\s+solutions?|quran-data|web-?font\s+helper|text[-_\s]?renderer)\b|\/unicode\b|统一码|تجميعة|ملحق|إضافة|تحويل|تطبيق|مكتبة/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp01(n) {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function round4(n) {
  return Math.round(clamp01(n) * 10000) / 10000;
}

function decodeHtmlEntities(str) {
  if (!str) return "";
  return String(str)
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#039;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&rsquo;/g, "'")
    .replace(/&lsquo;/g, "'")
    .replace(/&ndash;|&mdash;/g, "-");
}

function parseArabicNumber(str) {
  if (str == null) return null;
  const converted = String(str)
    .replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_INDIC_MAP[ch] || ch)
    .replace(/[,٬\s]/g, "");
  const match = converted.match(/\d+/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

function hasArabicScript(str) {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(String(str || ""));
}

function slugify(str) {
  const cleaned = String(str || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "unknown";
}

function cleanPortalFontName(raw) {
  let s = decodeHtmlEntities(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // Strip common download/noise prefixes & suffixes found on Arabic portals
  s = s
    .replace(/^(?:تحميل\s+)?(?:خط\s+)+/i, "")
    .replace(/\s+(?:free\s+font|arabic\s+font|download|تحميل|للتحميل)$/i, "")
    .replace(/\s*[-?؟]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  // Deduplicate exact repeated titles like "(A) Arslan Wessam B (A) Arslan Wessam B"
  const tokens = s.split(" ");
  if (tokens.length >= 2 && tokens.length % 2 === 0) {
    const half = tokens.length / 2;
    const first = tokens.slice(0, half).join(" ");
    const second = tokens.slice(half).join(" ");
    if (first.toLowerCase() === second.toLowerCase()) {
      s = first;
    }
  }
  return s;
}

function stripWeightSuffix(name) {
  let s = String(name || "").trim();
  for (let i = 0; i < 3; i++) {
    const next = s.replace(WEIGHT_SUFFIX_RE, "").trim();
    if (next === s || next.length < 3) break;
    s = next;
  }
  return s;
}

function buildMergeKey(name) {
  const cleaned = cleanPortalFontName(name);
  const base = stripWeightSuffix(cleaned);
  // Also normalize common CamelCase / hyphenated Arabic portal family labels
  const normalized = normalizeArabicFontName(base)
    .toLowerCase()
    .replace(/[()[\]{}'’".,:?!/\\]+/g, " ")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.replace(/\s+/g, "");
}

function cleanGithubRepoName(repoName) {
  let s = String(repoName || "").trim();
  s = s
    .replace(/^font[-_]+/i, "")
    .replace(/[-_]+font$/i, "")
    .replace(/Font$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return repoName;
  // Title-case purely lowercase names while keeping mixed-case names intact
  if (s === s.toLowerCase()) {
    s = s.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
  }
  return s;
}

function parseReleaseYear(dateStr) {
  if (!dateStr) return null;
  const m = String(dateStr).match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

function isCloudflareChallenge(text, status) {
  const head = String(text || "").slice(0, 6000);
  if (
    /just a moment\.\.\.|checking your browser|cf-browser-verification|challenge-platform\/h\/|attention required!\s*\|\s*cloudflare|enable javascript and cookies to continue/i.test(
      head
    )
  ) {
    return true;
  }
  return (status === 403 || status === 503) && /cloudflare|cf-ray/i.test(head);
}

function createHttpClient(notes) {
  const state = {
    requestCount: 0,
    http429Count: 0,
    lastRequestAt: 0,
  };

  async function politeFetch(url, { accept = "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8", label = url } = {}) {
    const elapsed = Date.now() - state.lastRequestAt;
    if (state.lastRequestAt > 0 && elapsed < MIN_DELAY_MS) {
      await sleep(MIN_DELAY_MS - elapsed);
    }
    state.lastRequestAt = Date.now();
    state.requestCount += 1;

    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: accept,
          "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
          "Cache-Control": "no-cache",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (res.status === 429) {
        state.http429Count += 1;
        notes.push(`${label}: HTTP 429 rate-limited (skipped without retry)`);
        return { ok: false, status: 429, url: res.url, text: "", blocked: true };
      }

      const text = await res.text();

      if (isCloudflareChallenge(text, res.status)) {
        notes.push(`${label}: Cloudflare/anti-bot challenge detected (HTTP ${res.status}, skipped cleanly)`);
        return { ok: false, status: res.status, url: res.url, text, blocked: true };
      }

      if (!res.ok) {
        notes.push(`${label}: HTTP ${res.status}`);
        return { ok: false, status: res.status, url: res.url, text, blocked: false };
      }

      return { ok: true, status: res.status, url: res.url, text, blocked: false };
    } catch (err) {
      notes.push(`${label}: request error (${err.name || "Error"}: ${err.message})`);
      return { ok: false, status: 0, url, text: "", blocked: false };
    }
  }

  return { politeFetch, state };
}

// ---------------------------------------------------------------------------
// Source 1: Google Fonts Arabic slice
// ---------------------------------------------------------------------------
async function collectGoogleFontsArabic(client, notes) {
  const url = "https://fonts.google.com/metadata/fonts";
  const res = await client.politeFetch(url, {
    accept: "application/json,text/plain,*/*",
    label: "google_fonts_arabic",
  });
  if (!res.ok) return [];

  let data;
  try {
    const cleaned = res.text.replace(/^\)\]\}'\s*/, "");
    data = JSON.parse(cleaned);
  } catch (err) {
    notes.push(`google_fonts_arabic: JSON parse error (${err.message})`);
    return [];
  }

  const allFonts = Array.isArray(data?.familyMetadataList)
    ? data.familyMetadataList
    : [];
  const arabicFonts = allFonts.filter(
    (f) => Array.isArray(f?.subsets) && f.subsets.includes("arabic")
  );

  if (arabicFonts.length === 0) {
    notes.push("google_fonts_arabic: 0 Arabic entries found in metadata");
    return [];
  }

  const n = arabicFonts.length;
  const popSorted = [...arabicFonts].sort(
    (a, b) => (Number(a.popularity) || 99999) - (Number(b.popularity) || 99999)
  );
  const trendSorted = [...arabicFonts].sort(
    (a, b) => (Number(a.trending) || 99999) - (Number(b.trending) || 99999)
  );

  const popRankMap = new Map();
  popSorted.forEach((f, idx) => popRankMap.set(f.family, idx + 1));

  const trendRankMap = new Map();
  trendSorted.forEach((f, idx) => trendRankMap.set(f.family, idx + 1));

  const popVals = arabicFonts.map((f) => Number(f.popularity) || 1);
  const minPopLog = Math.log(Math.max(1, Math.min(...popVals)));
  const maxPopLog = Math.log(Math.max(2, Math.max(...popVals)));
  const popLogSpan = Math.max(0.0001, maxPopLog - minPopLog);

  const trendVals = arabicFonts.map((f) => Number(f.trending) || 1);
  const minTrendLog = Math.log(Math.max(1, Math.min(...trendVals)));
  const maxTrendLog = Math.log(Math.max(2, Math.max(...trendVals)));
  const trendLogSpan = Math.max(0.0001, maxTrendLog - minTrendLog);

  notes.push(
    `google_fonts_arabic: collected ${arabicFonts.length} Arabic families (from ${allFonts.length} total)`
  );

  return popSorted.map((f) => {
    const gfArabicRank = popRankMap.get(f.family);
    const gfArabicTrendRank = trendRankMap.get(f.family);
    const gfPopularityRank = Number.isFinite(Number(f.popularity))
      ? Number(f.popularity)
      : null;
    const gfTrendingRank = Number.isFinite(Number(f.trending))
      ? Number(f.trending)
      : null;

    const popPoolPct = n > 1 ? 1 - (gfArabicRank - 1) / (n - 1) : 1;
    const popLogNorm = gfPopularityRank
      ? clamp01((maxPopLog - Math.log(Math.max(1, gfPopularityRank))) / popLogSpan)
      : 0;
    const gfPopularitySignal = round4(0.6 * popPoolPct + 0.4 * popLogNorm);

    const trendPoolPct = n > 1 ? 1 - (gfArabicTrendRank - 1) / (n - 1) : 1;
    const trendLogNorm = gfTrendingRank
      ? clamp01(
          (maxTrendLog - Math.log(Math.max(1, gfTrendingRank))) / trendLogSpan
        )
      : 0;
    const gfTrendingSignal = round4(0.55 * trendPoolPct + 0.45 * trendLogNorm);

    const designers = Array.isArray(f.designers) ? f.designers.filter(Boolean) : [];

    return {
      sourceName: "google_fonts_arabic",
      name: String(f.family || "").trim(),
      arabicName: null,
      foundry: designers.length > 0 ? designers.join(", ") : null,
      category: f.category || null,
      releaseYear: parseReleaseYear(f.dateAdded),
      popularitySignal: gfPopularitySignal,
      trendingSignal: gfTrendingSignal,
      metrics: {
        dateAdded: f.dateAdded || null,
        lastModified: f.lastModified || null,
        gfPopularityRank,
        gfTrendingRank,
        gfArabicRank,
        gfArabicTrendRank,
        gfArabicPoolSize: n,
        gfPopularitySignal,
        gfTrendingSignal,
        designers,
        category: f.category || null,
        isNoto: Boolean(f.isNoto),
        isBrandFont: Boolean(f.isBrandFont),
        primaryScript: f.primaryScript || null,
        primaryLanguage: f.primaryLanguage || null,
        subsets: Array.isArray(f.subsets) ? f.subsets : [],
        axes: Array.isArray(f.axes) ? f.axes.map((a) => a.tag).filter(Boolean) : [],
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Source 2a: arbfonts.com (top, new, home)
// ---------------------------------------------------------------------------
function parseArbfontsCards(html) {
  const results = [];
  const cardRe =
    /<a[^>]+class="card-header[^"]*"[^>]+href="([^"]+)"[^>]*>[\s\S]*?<h1[^>]*>([\s\S]*?)<\/h1>/gi;
  let m;
  while ((m = cardRe.exec(html)) !== null) {
    const url = decodeHtmlEntities(m[1]).trim();
    const rawTitle = cleanPortalFontName(m[2]);
    if (!rawTitle || rawTitle.length < 2) continue;
    results.push({ name: rawTitle, url });
  }
  return results;
}

async function collectArbfonts(client, notes) {
  const endpoints = [
    { url: "https://arbfonts.com/top-arabic-fonts", list: "top", pageOffset: 0 },
    { url: "https://arbfonts.com/top-arabic-fonts/page/2", list: "top", pageOffset: 30 },
    { url: "https://arbfonts.com/top-arabic-fonts/page/3", list: "top", pageOffset: 60 },
    { url: "https://arbfonts.com/new-arabic-fonts", list: "new", pageOffset: 0 },
    { url: "https://arbfonts.com/", list: "home", pageOffset: 0 },
  ];

  const collected = [];
  let topCount = 0;
  let newCount = 0;
  let homeCount = 0;

  for (const ep of endpoints) {
    const res = await client.politeFetch(ep.url, {
      label: `arbfonts:${ep.list}${ep.pageOffset ? `:p${ep.pageOffset / 30 + 1}` : ""}`,
    });
    if (!res.ok) continue;
    const cards = parseArbfontsCards(res.text);
    cards.forEach((card, idx) => {
      const rank = ep.pageOffset + idx + 1;
      const isTop = ep.list === "top";
      const isNew = ep.list === "new";
      if (isTop) topCount += 1;
      else if (isNew) newCount += 1;
      else homeCount += 1;

      collected.push({
        sourceName: "arbfonts",
        name: card.name,
        arabicName: hasArabicScript(card.name) ? card.name : null,
        foundry: null,
        category: null,
        releaseYear: isNew ? new Date().getUTCFullYear() : null,
        popularitySignal: isTop ? round4(Math.max(0.15, 1 - (rank - 1) / 100)) : 0.35,
        trendingSignal: isNew ? round4(Math.max(0.4, 1 - idx / Math.max(1, cards.length))) : isTop ? round4(Math.max(0.2, 0.7 - (rank - 1) / 120)) : 0.3,
        metrics: {
          arbfontsUrl: card.url,
          arbfontsList: ep.list,
          arbfontsTopRank: isTop ? rank : null,
          arbfontsNewRank: isNew ? rank : null,
        },
      });
    });
  }

  notes.push(
    `arbfonts: parsed ${collected.length} items (top=${topCount}, new=${newCount}, home=${homeCount})`
  );
  return collected;
}

// ---------------------------------------------------------------------------
// Source 2b: arabfonts.net (mostdownloaded, toprated, all)
// ---------------------------------------------------------------------------
function parseArabfontsNetRows(html) {
  const results = [];
  const rowRe = /<a[^>]+class="font-row"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = rowRe.exec(html)) !== null) {
    const href = m[1].trim();
    const inner = m[2];
    const nameMatch = inner.match(/<b>([\s\S]*?)<\/b>/i);
    if (!nameMatch) continue;
    const rawName = cleanPortalFontName(nameMatch[1]);
    if (!rawName || rawName.length < 2) continue;

    const rankMatch = inner.match(/class="rank"[^>]*>([\s\S]*?)<\/span>/i);
    const rank = rankMatch ? parseArabicNumber(rankMatch[1]) : null;

    const dlMatch = inner.match(/([0-9٠-٩۰-۹,٬]+)\s*(?:تنزيلًا|تنزيلات|تنزيل|تحميل)/);
    const downloads = dlMatch ? parseArabicNumber(dlMatch[1]) : null;

    const pctMatch = inner.match(/--pct:\s*(\d+(?:\.\d+)?)%/i);
    const ratingPct = pctMatch ? Number(pctMatch[1]) : null;

    results.push({
      name: rawName,
      url: href.startsWith("http") ? href : `https://arabfonts.net${href}`,
      rank,
      downloads,
      ratingPct,
    });
  }
  return results;
}

async function collectArabfontsNet(client, notes) {
  const endpoints = [
    { url: "https://arabfonts.net/fonts/mostdownloaded", list: "mostdownloaded" },
    { url: "https://arabfonts.net/fonts/toprated", list: "toprated" },
    { url: "https://arabfonts.net/fonts", list: "catalog" },
  ];

  const rawItems = [];
  for (const ep of endpoints) {
    const res = await client.politeFetch(ep.url, { label: `arabfonts_net:${ep.list}` });
    if (!res.ok) continue;
    const rows = parseArabfontsNetRows(res.text);
    rows.forEach((row, idx) => {
      rawItems.push({ ...row, list: ep.list, posRank: row.rank || idx + 1 });
    });
  }

  const maxDownloads = Math.max(
    1,
    ...rawItems.map((it) => (Number.isFinite(it.downloads) ? it.downloads : 0))
  );
  const maxLogDl = Math.log1p(maxDownloads);

  const items = rawItems.map((it) => {
    const dlNorm =
      Number.isFinite(it.downloads) && it.downloads > 0
        ? clamp01(Math.log1p(it.downloads) / Math.max(0.0001, maxLogDl))
        : 0;
    const rankNorm =
      it.list === "mostdownloaded"
        ? clamp01(1 - (it.posRank - 1) / 20)
        : it.list === "toprated"
        ? clamp01(0.85 - (it.posRank - 1) / 25)
        : 0.35;
    const pop = round4(
      dlNorm > 0 ? 0.65 * dlNorm + 0.35 * rankNorm : rankNorm
    );
    const ratingNorm =
      Number.isFinite(it.ratingPct) && it.ratingPct > 0
        ? clamp01(it.ratingPct / 100)
        : null;

    return {
      sourceName: "arabfonts_net",
      name: it.name,
      arabicName: hasArabicScript(it.name) ? it.name : null,
      foundry: null,
      category: null,
      releaseYear: null,
      popularitySignal: pop,
      trendingSignal: it.list === "mostdownloaded" ? round4(0.6 * pop) : round4(0.35 * pop),
      metrics: {
        arabfontsNetUrl: it.url,
        arabfontsNetList: it.list,
        arabfontsNetRank: it.posRank,
        arabfontsNetDownloads: it.downloads,
        arabfontsNetRating: ratingNorm != null ? round4(ratingNorm * 5) : null,
      },
    };
  });

  notes.push(`arabfonts_net: parsed ${items.length} items (maxDownloads=${maxDownloads})`);
  return items;
}

// ---------------------------------------------------------------------------
// Source 2c: alfont.com (home, new, page/2)
// ---------------------------------------------------------------------------
function parseAlfontCards(html) {
  const results = [];
  const cardRe =
    /<a[^>]+class="card-header[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = cardRe.exec(html)) !== null) {
    const url = decodeHtmlEntities(m[1]).trim();
    const rawTitle = cleanPortalFontName(m[2]);
    if (!rawTitle || rawTitle.length < 2) continue;
    results.push({ name: rawTitle, url });
  }
  return results;
}

function parseAlfontFeaturedStrip(html) {
  const results = [];
  const stripRe =
    /<a[^>]+class="[^"]*\bmx-2\b[^"]*"[^>]+href="(https?:\/\/alfont\.com\/[^"]*font-download\.html)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = stripRe.exec(html)) !== null) {
    const url = decodeHtmlEntities(m[1]).trim();
    const rawTitle = cleanPortalFontName(m[2]);
    if (!rawTitle || rawTitle.length < 2) continue;
    results.push({ name: rawTitle, url });
  }
  return results;
}

async function collectAlfont(client, notes) {
  const endpoints = [
    { url: "https://alfont.com/", list: "home" },
    { url: "https://alfont.com/new-arabic-fonts", list: "new" },
    { url: "https://alfont.com/page/2", list: "page2" },
  ];

  const items = [];
  const seenUrls = new Set();

  for (const ep of endpoints) {
    const res = await client.politeFetch(ep.url, { label: `alfont:${ep.list}` });
    if (!res.ok) continue;

    if (ep.list === "home") {
      const featured = parseAlfontFeaturedStrip(res.text);
      featured.forEach((f, idx) => {
        if (seenUrls.has(f.url)) return;
        seenUrls.add(f.url);
        items.push({
          sourceName: "alfont",
          name: f.name,
          arabicName: hasArabicScript(f.name) ? f.name : null,
          foundry: null,
          category: null,
          releaseYear: null,
          popularitySignal: round4(Math.max(0.55, 0.9 - idx * 0.05)),
          trendingSignal: 0.45,
          metrics: {
            alfontUrl: f.url,
            alfontList: "featured",
            alfontRank: idx + 1,
          },
        });
      });
    }

    const cards = parseAlfontCards(res.text);
    cards.forEach((card, idx) => {
      if (seenUrls.has(card.url)) return;
      seenUrls.add(card.url);
      const isNew = ep.list === "new";
      items.push({
        sourceName: "alfont",
        name: card.name,
        arabicName: hasArabicScript(card.name) ? card.name : null,
        foundry: null,
        category: null,
        releaseYear: isNew ? new Date().getUTCFullYear() : null,
        popularitySignal: ep.list === "home" ? 0.42 : 0.35,
        trendingSignal: isNew ? round4(Math.max(0.45, 0.85 - idx * 0.04)) : 0.3,
        metrics: {
          alfontUrl: card.url,
          alfontList: ep.list,
          alfontRank: idx + 1,
        },
      });
    });
  }

  notes.push(`alfont: parsed ${items.length} unique items`);
  return items;
}

// ---------------------------------------------------------------------------
// Source 2d: fontface.me (/fonts)
// ---------------------------------------------------------------------------
async function collectFontfaceMe(client, notes) {
  const res = await client.politeFetch("https://fontface.me/fonts", {
    label: "fontface_me:fonts",
  });
  if (!res.ok) return [];

  const items = [];
  const seen = new Set();

  // Extract paired Arabic display name + CSS font-family slug from SSR cards
  const cardRe =
    /<div>الخط:<\/div><div>([^<]+)<\/div>[\s\S]{0,1200}?href="\/fonts\/info\/([^"]+)"/gi;
  let m;
  let idx = 0;
  while ((m = cardRe.exec(res.text)) !== null) {
    const arName = cleanPortalFontName(m[1]);
    const familyId = decodeHtmlEntities(m[2]).trim();
    if (!familyId || seen.has(familyId)) continue;
    seen.add(familyId);
    idx += 1;
    const displayName = familyId.replace(/[-_]+/g, " ").trim();
    items.push({
      sourceName: "fontface_me",
      name: displayName,
      arabicName: arName || null,
      foundry: null,
      category: null,
      releaseYear: null,
      popularitySignal: round4(Math.max(0.45, 0.8 - (idx - 1) * 0.025)),
      trendingSignal: 0.35,
      metrics: {
        fontfaceUrl: `https://fontface.me/fonts/info/${familyId}`,
        fontfaceFamilyId: familyId,
        fontfaceArabicName: arName || null,
        fontfaceRank: idx,
      },
    });
  }

  // Fallback parser if React comments sit between adjacent elements
  if (items.length === 0) {
    const infoRe =
      /font-family:([A-Za-z0-9\-_]+)[\s\S]{0,900}?href="\/fonts\/info\/([^"]+)"/gi;
    let m2;
    while ((m2 = infoRe.exec(res.text)) !== null) {
      const familyId = decodeHtmlEntities(m2[2]).trim();
      if (!familyId || seen.has(familyId)) continue;
      seen.add(familyId);
      idx += 1;
      const arMatch = res.text
        .slice(Math.max(0, m2.index - 400), m2.index)
        .match(/الخط:(?:<!--\s*-->|\s)*<[^>]+>([^<]+)</);
      const arName = arMatch ? cleanPortalFontName(arMatch[1]) : null;
      items.push({
        sourceName: "fontface_me",
        name: familyId.replace(/[-_]+/g, " ").trim(),
        arabicName: arName,
        foundry: null,
        category: null,
        releaseYear: null,
        popularitySignal: round4(Math.max(0.45, 0.8 - (idx - 1) * 0.025)),
        trendingSignal: 0.35,
        metrics: {
          fontfaceUrl: `https://fontface.me/fonts/info/${familyId}`,
          fontfaceFamilyId: familyId,
          fontfaceArabicName: arName,
          fontfaceRank: idx,
        },
      });
    }
  }

  // Final Next.js RSC JSON fallback
  if (items.length === 0) {
    const rscRe =
      /\\?"name\\?":\\?"([^"\\]{2,60})\\?"[\s\S]{0,200}?\\?"(?:slug|family|fontFamily|id)\\?":\\?"([A-Za-z0-9\-_]+)\\?"/g;
    let m3;
    while ((m3 = rscRe.exec(res.text)) !== null) {
      const arName = cleanPortalFontName(m3[1]);
      const familyId = m3[2].trim();
      if (!familyId || /^(?:viewport|description|twitter|robots)$/i.test(arName)) continue;
      if (seen.has(familyId)) continue;
      seen.add(familyId);
      idx += 1;
      items.push({
        sourceName: "fontface_me",
        name: familyId.replace(/[-_]+/g, " ").trim(),
        arabicName: hasArabicScript(arName) ? arName : null,
        foundry: null,
        category: null,
        releaseYear: null,
        popularitySignal: round4(Math.max(0.45, 0.8 - (idx - 1) * 0.025)),
        trendingSignal: 0.35,
        metrics: {
          fontfaceUrl: `https://fontface.me/fonts/info/${familyId}`,
          fontfaceFamilyId: familyId,
          fontfaceArabicName: hasArabicScript(arName) ? arName : null,
          fontfaceRank: idx,
        },
      });
    }
  }

  notes.push(`fontface_me: parsed ${items.length} curated webfont entries`);
  return items;
}

// ---------------------------------------------------------------------------
// Source 3: FontsInUse Arabic (graceful fallback if 500/gated)
// ---------------------------------------------------------------------------
function parseFontsInUseTypefaces(html) {
  const results = [];
  const seen = new Set();
  const itemRe =
    /<a[^>]+href="\/typefaces\/(\d+)\/([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  let idx = 0;
  while ((m = itemRe.exec(html)) !== null) {
    const id = m[1];
    if (seen.has(id)) continue;
    const rawName = cleanPortalFontName(m[3]);
    if (!rawName || rawName.length < 2) continue;
    seen.add(id);
    idx += 1;
    const snippet = html.slice(m.index, m.index + 500);
    const usesMatch = snippet.match(/(\d+)\s+uses?/i);
    const uses = usesMatch ? Number(usesMatch[1]) : null;
    results.push({
      id,
      slug: m[2],
      name: rawName,
      uses,
      rank: idx,
    });
  }
  return results;
}

async function collectFontsInUseArabic(client, notes) {
  const endpoints = [
    "https://fontsinuse.com/typefaces?script=arabic",
    "https://fontsinuse.com/uses?script=arabic",
  ];

  const items = [];
  const seen = new Set();

  for (const url of endpoints) {
    const res = await client.politeFetch(url, { label: `fontsinuse:${url.includes("/uses") ? "uses" : "typefaces"}` });
    if (!res.ok) continue;
    const parsed = parseFontsInUseTypefaces(res.text);
    for (const p of parsed) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      items.push({
        sourceName: "fontsinuse_arabic",
        name: p.name,
        arabicName: null,
        foundry: null,
        category: null,
        releaseYear: null,
        popularitySignal: round4(
          p.uses != null
            ? clamp01(Math.log1p(p.uses) / Math.log1p(50))
            : Math.max(0.3, 0.8 - (p.rank - 1) * 0.03)
        ),
        trendingSignal: 0.4,
        metrics: {
          fiuTypefaceId: p.id,
          fiuUsesCount: p.uses,
          fiuRank: p.rank,
        },
      });
    }
  }

  if (items.length === 0) {
    notes.push("fontsinuse_arabic: unavailable or returned no parseable Arabic typeface entries (fallback skipped cleanly)");
  } else {
    notes.push(`fontsinuse_arabic: parsed ${items.length} Arabic typefaces`);
  }
  return items;
}

// ---------------------------------------------------------------------------
// Source 4: GitHub Arabic Typeface Repos (2 polite queries)
// ---------------------------------------------------------------------------
async function collectGitHubArabicRepos(client, notes) {
  const queries = [
    "https://api.github.com/search/repositories?q=(arabic+typeface+OR+arabic+font)+stars:%3E30&sort=stars&per_page=100",
    "https://api.github.com/search/repositories?q=topic:arabic-font+stars:%3E10&sort=stars&per_page=100",
  ];

  const repoMap = new Map();
  let rawCount = 0;
  let excludedCount = 0;

  for (let i = 0; i < queries.length; i++) {
    const res = await client.politeFetch(queries[i], {
      accept: "application/vnd.github+json",
      label: `github_arabic:q${i + 1}`,
    });
    if (!res.ok) {
      if (res.status === 403 || res.status === 429) {
        notes.push(`github_arabic: stopping remaining queries after HTTP ${res.status}`);
        break;
      }
      continue;
    }

    let data;
    try {
      data = JSON.parse(res.text);
    } catch (err) {
      notes.push(`github_arabic:q${i + 1}: JSON parse error (${err.message})`);
      continue;
    }

    const items = Array.isArray(data?.items) ? data.items : [];
    rawCount += items.length;
    for (const repo of items) {
      if (!repo) continue;
      const fullName = String(repo.full_name || "");
      const desc = String(repo.description || "");
      const topics = Array.isArray(repo.topics) ? repo.topics.join(" ") : "";
      const hay = `${fullName} ${desc} ${topics}`;

      if (GITHUB_EXCLUDE_RE.test(hay)) {
        excludedCount += 1;
        continue;
      }

      const existing = repoMap.get(fullName.toLowerCase());
      if (!existing || (repo.stargazers_count || 0) > (existing.stargazers_count || 0)) {
        repoMap.set(fullName.toLowerCase(), repo);
      }
    }
  }

  // Deduplicate identical cleaned font names (e.g. MohamadDarvishi/Arad vs MDarvishi5124/Arad) keeping max stars
  const byFontKey = new Map();
  for (const repo of repoMap.values()) {
    const displayName = cleanGithubRepoName(repo.name);
    const key = buildMergeKey(displayName);
    const stars = Number(repo.stargazers_count || 0);
    const prev = byFontKey.get(key);
    if (!prev || stars > Number(prev.stargazers_count || 0)) {
      byFontKey.set(key, repo);
    }
  }

  const kept = [...byFontKey.values()].sort(
    (a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0)
  );
  const maxStars = Math.max(1, ...kept.map((r) => Number(r.stargazers_count || 0)));
  const maxLogStars = Math.log1p(maxStars);
  const nowMs = Date.now();

  notes.push(
    `github_arabic: kept ${kept.length} typeface repos (raw=${rawCount}, excludedNonTypeface=${excludedCount})`
  );

  return kept.map((repo) => {
    const displayName = cleanGithubRepoName(repo.name);
    const stars = Number(repo.stargazers_count || 0);
    const starNorm = clamp01(Math.log1p(stars) / Math.max(0.0001, maxLogStars));
    const pushedAt = repo.pushed_at || null;
    let recencyNorm = 0.1;
    if (pushedAt) {
      const ageDays = Math.max(0, (nowMs - Date.parse(pushedAt)) / 86400000);
      recencyNorm = clamp01(Math.exp(-ageDays / 420));
    }
    const ghTrend = round4(0.5 * starNorm + 0.5 * recencyNorm);

    return {
      sourceName: "github_arabic",
      name: displayName,
      arabicName: null,
      foundry: repo.owner?.login || null,
      category: null,
      releaseYear: parseReleaseYear(repo.created_at),
      popularitySignal: round4(starNorm),
      trendingSignal: ghTrend,
      metrics: {
        githubRepo: repo.full_name,
        githubStars: stars,
        githubForks: Number(repo.forks_count || 0),
        githubPushedAt: pushedAt,
        githubCreatedAt: repo.created_at || null,
        githubDescription: repo.description || null,
        githubPopularitySignal: round4(starNorm),
        githubTrendingSignal: ghTrend,
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Merge & composite scoring
// ---------------------------------------------------------------------------
function mergeSignals(allRawItems) {
  const byKey = new Map();

  for (const item of allRawItems) {
    const key = buildMergeKey(item.name);
    if (!key || key.length < 2) continue;

    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        key,
        name: item.name,
        arabicName: item.arabicName || null,
        foundry: item.foundry || null,
        category: item.category || null,
        releaseYear: item.releaseYear || null,
        sourceSignals: {},
        sourceNames: new Set(),
        variants: new Set(),
        metrics: {},
      };
      byKey.set(key, entry);
    }

    // Prefer clean Google Fonts / Latin canonical name over weight-suffixed portal labels
    if (item.sourceName === "google_fonts_arabic") {
      entry.name = item.name;
      if (item.foundry) entry.foundry = item.foundry;
      if (item.category) entry.category = item.category;
      if (item.releaseYear) entry.releaseYear = item.releaseYear;
    } else {
      if (!entry.foundry && item.foundry) entry.foundry = item.foundry;
      if (!entry.category && item.category) entry.category = item.category;
      if (!entry.releaseYear && item.releaseYear) entry.releaseYear = item.releaseYear;
      if (!entry.sourceNames.has("google_fonts_arabic")) {
        const stripped = stripWeightSuffix(item.name);
        if (stripped.length >= 3 && stripped.length < entry.name.length) {
          entry.name = stripped;
        }
      }
    }

    if (!entry.arabicName && item.arabicName) entry.arabicName = item.arabicName;
    if (item.name && item.name !== entry.name) entry.variants.add(item.name);

    entry.sourceNames.add(item.sourceName);

    const prevSig = entry.sourceSignals[item.sourceName];
    entry.sourceSignals[item.sourceName] = {
      pop: Math.max(prevSig?.pop || 0, item.popularitySignal || 0),
      trend: Math.max(prevSig?.trend || 0, item.trendingSignal || 0),
    };

    // Merge metrics carefully (preserve best ranks, sum downloads when distinct variants)
    const m = item.metrics || {};
    if (item.sourceName === "google_fonts_arabic") {
      Object.assign(entry.metrics, m);
    } else if (item.sourceName === "arabfonts_net") {
      if (m.arabfontsNetDownloads != null) {
        entry.metrics.arabfontsNetDownloads =
          (entry.metrics.arabfontsNetDownloads || 0) + m.arabfontsNetDownloads;
      }
      if (m.arabfontsNetRank != null) {
        entry.metrics.arabfontsNetRank =
          entry.metrics.arabfontsNetRank == null
            ? m.arabfontsNetRank
            : Math.min(entry.metrics.arabfontsNetRank, m.arabfontsNetRank);
      }
      if (m.arabfontsNetRating != null) {
        entry.metrics.arabfontsNetRating = Math.max(
          entry.metrics.arabfontsNetRating || 0,
          m.arabfontsNetRating
        );
      }
      if (!entry.metrics.arabfontsNetUrl && m.arabfontsNetUrl) {
        entry.metrics.arabfontsNetUrl = m.arabfontsNetUrl;
      }
      if (m.arabfontsNetList) {
        const lists = new Set(entry.metrics.arabfontsNetLists || []);
        lists.add(m.arabfontsNetList);
        entry.metrics.arabfontsNetLists = [...lists];
      }
    } else if (item.sourceName === "arbfonts") {
      if (m.arbfontsTopRank != null) {
        entry.metrics.arbfontsTopRank =
          entry.metrics.arbfontsTopRank == null
            ? m.arbfontsTopRank
            : Math.min(entry.metrics.arbfontsTopRank, m.arbfontsTopRank);
      }
      if (m.arbfontsNewRank != null) {
        entry.metrics.arbfontsNewRank =
          entry.metrics.arbfontsNewRank == null
            ? m.arbfontsNewRank
            : Math.min(entry.metrics.arbfontsNewRank, m.arbfontsNewRank);
      }
      if (!entry.metrics.arbfontsUrl && m.arbfontsUrl) {
        entry.metrics.arbfontsUrl = m.arbfontsUrl;
      }
      const lists = new Set(entry.metrics.arbfontsLists || []);
      if (m.arbfontsList) lists.add(m.arbfontsList);
      entry.metrics.arbfontsLists = [...lists];
    } else if (item.sourceName === "alfont") {
      if (m.alfontRank != null) {
        entry.metrics.alfontRank =
          entry.metrics.alfontRank == null
            ? m.alfontRank
            : Math.min(entry.metrics.alfontRank, m.alfontRank);
      }
      if (!entry.metrics.alfontUrl && m.alfontUrl) {
        entry.metrics.alfontUrl = m.alfontUrl;
      }
      const lists = new Set(entry.metrics.alfontLists || []);
      if (m.alfontList) lists.add(m.alfontList);
      entry.metrics.alfontLists = [...lists];
    } else if (item.sourceName === "fontface_me") {
      Object.assign(entry.metrics, m);
    } else if (item.sourceName === "fontsinuse_arabic") {
      Object.assign(entry.metrics, m);
    } else if (item.sourceName === "github_arabic") {
      if ((m.githubStars || 0) >= (entry.metrics.githubStars || 0)) {
        Object.assign(entry.metrics, m);
      }
    }
  }

  // Re-normalize summed arabfonts.net downloads gently across merged families
  const entries = [...byKey.values()].map((entry) => {
    const ss = entry.sourceSignals;
    const sources = [...entry.sourceNames].sort();
    const extraSources = Math.max(0, sources.length - 1);

    const gfPop = ss.google_fonts_arabic?.pop ?? null;
    const gfTrend = ss.google_fonts_arabic?.trend ?? null;
    const afnPop = ss.arabfonts_net?.pop || 0;
    const afnTrend = ss.arabfonts_net?.trend || 0;
    const arbPop = ss.arbfonts?.pop || 0;
    const arbTrend = ss.arbfonts?.trend || 0;
    const alfPop = ss.alfont?.pop || 0;
    const alfTrend = ss.alfont?.trend || 0;
    const ffPop = ss.fontface_me?.pop || 0;
    const ffTrend = ss.fontface_me?.trend || 0;
    const fiuPop = ss.fontsinuse_arabic?.pop || 0;
    const fiuTrend = ss.fontsinuse_arabic?.trend || 0;
    const ghPop = ss.github_arabic?.pop || 0;
    const ghTrend = ss.github_arabic?.trend || 0;

    let popularitySignal;
    if (gfPop != null) {
      const secondaryBonus =
        0.08 * afnPop +
        0.07 * ghPop +
        0.04 * arbPop +
        0.03 * ffPop +
        0.02 * alfPop +
        0.08 * fiuPop +
        Math.min(0.06, extraSources * 0.025);
      popularitySignal = round4(0.92 * gfPop + Math.min(0.16, secondaryBonus));
    } else {
      const noisyOr =
        1 -
        (1 - 0.62 * afnPop) *
          (1 - 0.58 * ghPop) *
          (1 - 0.5 * arbPop) *
          (1 - 0.34 * alfPop) *
          (1 - 0.32 * ffPop) *
          (1 - 0.65 * fiuPop);
      popularitySignal = round4(noisyOr);
    }

    let trendingSignal;
    if (gfTrend != null) {
      const secondaryTrend = Math.max(ghTrend, arbTrend, fiuTrend, afnTrend, alfTrend, ffTrend);
      const recencyBoost =
        entry.releaseYear && entry.releaseYear >= 2024 ? 0.06 : entry.releaseYear >= 2021 ? 0.03 : 0;
      trendingSignal = round4(0.8 * gfTrend + 0.18 * secondaryTrend + recencyBoost);
    } else {
      const noisyOrTrend =
        1 -
        (1 - 0.6 * ghTrend) *
          (1 - 0.48 * arbTrend) *
          (1 - 0.36 * alfTrend) *
          (1 - 0.35 * afnTrend) *
          (1 - 0.28 * ffTrend) *
          (1 - 0.6 * fiuTrend);
      trendingSignal = round4(noisyOrTrend);
    }

    const normalizedArabic = normalizeArabicFontName(entry.name).toLowerCase();

    const metrics = {
      ...entry.metrics,
      sources,
      sourceCount: sources.length,
    };
    if (entry.arabicName && entry.arabicName !== entry.name) {
      metrics.arabicName = entry.arabicName;
    }
    if (entry.variants.size > 0) {
      metrics.variants = [...entry.variants].sort();
    }

    return {
      name: entry.name,
      slug: slugify(entry.name),
      normalizedArabic,
      foundry: entry.foundry,
      category: entry.category,
      isArabic: true,
      releaseYear: entry.releaseYear,
      popularitySignal,
      trendingSignal,
      metrics,
    };
  });

  entries.sort(
    (a, b) =>
      b.popularitySignal - a.popularitySignal ||
      b.trendingSignal - a.trendingSignal ||
      a.name.localeCompare(b.name)
  );

  return entries;
}

// ---------------------------------------------------------------------------
// Cache & Main Entrypoint
// ---------------------------------------------------------------------------
function readValidCache(cacheMaxAgeHours) {
  try {
    if (!fs.existsSync(OUTPUT_PATH)) return null;
    const raw = fs.readFileSync(OUTPUT_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.fetchedAt || !Array.isArray(parsed.entries)) return null;
    const ageMs = Date.now() - Date.parse(parsed.fetchedAt);
    const maxAgeMs = cacheMaxAgeHours * 3600 * 1000;
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < maxAgeMs) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function collectArabicSignals({
  force = false,
  cacheMaxAgeHours = DEFAULT_CACHE_MAX_AGE_HOURS,
} = {}) {
  if (!force) {
    const cached = readValidCache(cacheMaxAgeHours);
    if (cached) {
      return cached;
    }
  }

  const startedAt = Date.now();
  const notes = [];
  const client = createHttpClient(notes);

  const sourceCounts = {};

  const gfItems = await collectGoogleFontsArabic(client, notes);
  sourceCounts.google_fonts_arabic = gfItems.length;

  const arbItems = await collectArbfonts(client, notes);
  sourceCounts.arbfonts = arbItems.length;

  const afnItems = await collectArabfontsNet(client, notes);
  sourceCounts.arabfonts_net = afnItems.length;

  const alfItems = await collectAlfont(client, notes);
  sourceCounts.alfont = alfItems.length;

  const ffItems = await collectFontfaceMe(client, notes);
  sourceCounts.fontface_me = ffItems.length;

  const fiuItems = await collectFontsInUseArabic(client, notes);
  sourceCounts.fontsinuse_arabic = fiuItems.length;

  const ghItems = await collectGitHubArabicRepos(client, notes);
  sourceCounts.github_arabic = ghItems.length;

  const allRaw = [
    ...gfItems,
    ...arbItems,
    ...afnItems,
    ...alfItems,
    ...ffItems,
    ...fiuItems,
    ...ghItems,
  ];

  const entries = mergeSignals(allRaw);

  const workingSources = Object.values(sourceCounts).filter((c) => c > 0).length;
  let status = "fallback";
  if (gfItems.length > 0 && workingSources >= 4) {
    status = "ok";
  } else if (entries.length > 0) {
    status = "partial";
  }

  const elapsedMs = Date.now() - startedAt;
  notes.push(
    `summary: merged ${entries.length} unique Arabic entries from ${workingSources}/7 sources in ${elapsedMs}ms (${JSON.stringify(sourceCounts)})`
  );

  const payload = {
    source: "arabic_signals",
    fetchedAt: new Date().toISOString(),
    status,
    requestCount: client.state.requestCount,
    http429Count: client.state.http429Count,
    notes,
    entries,
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload, null, 2), "utf8");

  return payload;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const started = Date.now();
  collectArabicSignals({ force })
    .then((res) => {
      const elapsedSec = ((Date.now() - started) / 1000).toFixed(2);
      console.log(
        `[arabic_signals] status=${res.status} entries=${res.entries.length} requests=${res.requestCount} http429=${res.http429Count} elapsed=${elapsedSec}s`
      );
      for (const n of res.notes) console.log(`  - ${n}`);
      console.log("\nTop 20 Arabic entries:");
      res.entries.slice(0, 20).forEach((e, i) => {
        const srcs = (e.metrics?.sources || []).join(",");
        const gf = e.metrics?.gfArabicRank ? `gf#${e.metrics.gfArabicRank}` : "";
        const gh = e.metrics?.githubStars ? `gh★${e.metrics.githubStars}` : "";
        const dl = e.metrics?.arabfontsNetDownloads
          ? `dl:${e.metrics.arabfontsNetDownloads}`
          : "";
        const extra = [gf, gh, dl].filter(Boolean).join(" ");
        console.log(
          `${String(i + 1).padStart(2)}. ${e.name.padEnd(26)} pop=${e.popularitySignal.toFixed(4)} trend=${e.trendingSignal.toFixed(4)} [${srcs}] ${extra}`
        );
      });
    })
    .catch((err) => {
      console.error("[arabic_signals] fatal error:", err);
      process.exitCode = 1;
    });
}

module.exports = {
  collectArabicSignals,
};
