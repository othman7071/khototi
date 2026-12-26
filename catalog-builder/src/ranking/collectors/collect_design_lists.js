"use strict";

const fs = require("fs");
const path = require("path");

const CACHE_PATH = path.resolve(
  __dirname,
  "../../../../vault_snapshots/ranking_signals/design_lists.json"
);

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const REQUEST_TIMEOUT_MS = 18000;
const DEFAULT_DELAY_MS = 350;

const TYPEWOLF_CURATED_PAGES = [
  { path: "/top-10-sans-serif-fonts", listTag: "typewolf_top10_sans", category: "Sans Serif" },
  { path: "/top-10-serif-fonts", listTag: "typewolf_top10_serif", category: "Serif" },
  { path: "/top-10-slab-serif-fonts", listTag: "typewolf_top10_slab_serif", category: "Slab Serif" },
  { path: "/top-10-humanist-sans-serif-fonts", listTag: "typewolf_top10_humanist_sans", category: "Sans Serif" },
  { path: "/top-10-monospaced-fonts", listTag: "typewolf_top10_mono", category: "Monospace" },
  { path: "/top-10-rounded-fonts", listTag: "typewolf_top10_rounded", category: "Sans Serif" },
  { path: "/top-10-body-text-fonts", listTag: "typewolf_top10_body", category: null },
  { path: "/top-10-favorite-fonts", listTag: "typewolf_top10_favorite", category: null },
  { path: "/top-10-brutalist-fonts", listTag: "typewolf_top10_brutalist", category: null },
  { path: "/top-10-quirky-grotesque-fonts", listTag: "typewolf_top10_quirky", category: "Sans Serif" },
];

const FIU_IGNORED_SLUGS = new Set([
  "unidentified-typeface",
  "unidentified",
  "unknown",
  "unknown-typeface",
  "custom",
  "custom-lettering",
  "hand-lettering",
  "lettering",
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeEntities(str) {
  if (!str) return "";
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&rsquo;/g, "’")
    .replace(/&lsquo;/g, "‘")
    .replace(/&rdquo;/g, "”")
    .replace(/&ldquo;/g, "“")
    .replace(/&ndash;/g, "–")
    .replace(/&mdash;/g, "—")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\s+/g, " ")
    .trim();
}

function slugify(str) {
  if (!str) return "";
  return String(str)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘'"]/g, "")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function titleFromSlug(slug) {
  if (!slug) return "";
  const upperWords = new Set(["itc", "ll", "gt", "ff", "atf", "bt", "ef", "urw", "lin", "mt", "lt"]);
  return String(slug)
    .split("-")
    .filter(Boolean)
    .map((w) => {
      const lw = w.toLowerCase();
      if (upperWords.has(lw)) return lw.toUpperCase();
      return lw.charAt(0).toUpperCase() + lw.slice(1);
    })
    .join(" ");
}

function parseYear(val) {
  if (!val) return null;
  const m = String(val).match(/\b(1[4-9]\d{2}|20[0-2]\d)\b/);
  return m ? Number(m[1]) : null;
}

function isCloudflareChallenge(res, text) {
  const cfMitigated = res.headers && typeof res.headers.get === "function"
    ? res.headers.get("cf-mitigated")
    : null;
  if (cfMitigated && /challenge/i.test(cfMitigated)) return true;
  if (!text) return false;
  const head = text.slice(0, 6000);
  if (/<title[^>]*>\s*(Just a moment|Attention Required!|Checking your browser)/i.test(head)) {
    return true;
  }
  if (/cf-browser-verification|__cf_chl_opt|turnstile\/v0\/api\.js/i.test(head) && res.status >= 400) {
    return true;
  }
  return false;
}

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function round4(v) {
  return Math.round(clamp01(v) * 10000) / 10000;
}

function logNorm(value, maxVal) {
  const v = Number(value) || 0;
  const m = Number(maxVal) || 0;
  if (v <= 0 || m <= 0) return 0;
  return clamp01(Math.log1p(v) / Math.log1p(m));
}

function ensureEntry(map, rawName, defaults = {}) {
  const cleanName = decodeEntities(rawName).trim();
  const key = slugify(defaults.slug || cleanName);
  if (!key || key.length < 2) return null;

  let entry = map.get(key);
  if (!entry) {
    entry = {
      name: cleanName || titleFromSlug(key),
      slug: key,
      foundry: defaults.foundry || null,
      category: defaults.category || null,
      isArabic: Boolean(defaults.isArabic),
      releaseYear: defaults.releaseYear || null,
      popularitySignal: 0,
      trendingSignal: 0,
      metrics: {
        lists: [],
      },
    };
    map.set(key, entry);
  } else {
    // Prefer richer / properly cased display name if current looks all-lower
    if (cleanName && entry.name === entry.name.toLowerCase() && cleanName !== cleanName.toLowerCase()) {
      entry.name = cleanName;
    }
    if (!entry.foundry && defaults.foundry) entry.foundry = defaults.foundry;
    if (!entry.category && defaults.category) entry.category = defaults.category;
    if (defaults.isArabic) entry.isArabic = true;
    if (!entry.releaseYear && defaults.releaseYear) entry.releaseYear = defaults.releaseYear;
  }
  return entry;
}

function addListTag(entry, tag) {
  if (!entry || !tag) return;
  if (!entry.metrics.lists.includes(tag)) {
    entry.metrics.lists.push(tag);
  }
}

function createFetcher(stats) {
  return async function politeFetch(url, { accept = "text/html,application/json,application/xml;q=0.9,*/*;q=0.8", timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    stats.requestCount += 1;
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: accept,
          "Accept-Language": "en-US,en;q=0.9",
          "Cache-Control": "no-cache",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status === 429) {
        stats.http429Count += 1;
        return { ok: false, status: 429, text: "", reason: "HTTP 429 Too Many Requests" };
      }

      const text = await res.text();
      if (isCloudflareChallenge(res, text)) {
        return { ok: false, status: res.status, text: "", reason: "Cloudflare challenge detected" };
      }

      if (!res.ok) {
        return { ok: false, status: res.status, text, reason: `HTTP ${res.status}` };
      }

      return { ok: true, status: res.status, text, contentType: res.headers.get("content-type") || "" };
    } catch (err) {
      return { ok: false, status: 0, text: "", reason: err && err.message ? err.message : String(err) };
    }
  };
}

function normalizeFontshareCategory(cat) {
  if (!cat) return null;
  const s = String(cat).trim();
  const map = {
    "sans": "Sans Serif",
    "sans serif": "Sans Serif",
    "sans-serif": "Sans Serif",
    "serif": "Serif",
    "slab": "Slab Serif",
    "slab serif": "Slab Serif",
    "display": "Display",
    "script": "Script",
    "handwritten": "Script",
    "monospace": "Monospace",
    "mono": "Monospace",
  };
  return map[s.toLowerCase()] || s;
}

function detectFontshareArabic(font) {
  if (!font) return false;
  if (font.script && /arab/i.test(String(font.script))) return true;
  if (Array.isArray(font.languages) && font.languages.some((l) => /arab/i.test(String(l)))) return true;
  if (typeof font.languages === "string" && /arab/i.test(font.languages)) return true;
  if (Array.isArray(font.font_tags) && font.font_tags.some((t) => /arab/i.test(String(t?.name || t)))) return true;
  return false;
}

async function collectFontshare(politeFetch, map, notes, sourceCounts) {
  const limit = 100;
  const maxPages = 5;
  let offset = 0;
  let count = 0;

  for (let page = 1; page <= maxPages; page++) {
    const url = `https://api.fontshare.com/v2/fonts?offset=${offset}&limit=${limit}`;
    const res = await politeFetch(url, { accept: "application/json" });
    if (!res.ok) {
      notes.push(`Fontshare page ${page} failed: ${res.reason}`);
      break;
    }

    let data;
    try {
      data = JSON.parse(res.text);
    } catch (err) {
      notes.push(`Fontshare page ${page} invalid JSON: ${err.message}`);
      break;
    }

    const fonts = Array.isArray(data.fonts) ? data.fonts : [];
    if (fonts.length === 0) break;

    for (const f of fonts) {
      const name = f?.name;
      if (!name) continue;
      const foundry =
        f?.publisher?.name ||
        (Array.isArray(f?.designers) && f.designers[0]?.name) ||
        null;
      const releaseYear = parseYear(f?.published_at || f?.created_at || f?.inserted_at);
      const entry = ensureEntry(map, name, {
        slug: f?.slug || name,
        foundry: foundry ? decodeEntities(foundry) : null,
        category: normalizeFontshareCategory(f?.category),
        isArabic: detectFontshareArabic(f),
        releaseYear,
      });
      if (!entry) continue;

      entry.metrics.fontshareSlug = f.slug || null;
      entry.metrics.fontshareViews = Number(f.views) || 0;
      entry.metrics.fontshareViewsRecent = Number(f.views_recent) || 0;
      entry.metrics.fontshareIsHot = Boolean(f.is_hot);
      entry.metrics.fontshareIsTop = Boolean(f.is_top);
      entry.metrics.fontshareIsNew = Boolean(f.is_new);

      addListTag(entry, "fontshare_catalog");
      if (f.is_top) addListTag(entry, "fontshare_top");
      if (f.is_hot) addListTag(entry, "fontshare_hot");
      if (f.is_new) addListTag(entry, "fontshare_new");
      count += 1;
    }

    if (!data.has_more) break;
    offset += limit;
    await sleep(300);
  }

  sourceCounts.fontshare = count;
  if (count > 0) {
    notes.push(`Fontshare API returned ${count} fonts.`);
  }
}

function parseFiuEntityUseLinks(html) {
  const results = [];
  const re =
    /<span\s+class="fiu-entityUseLink\b[\s\S]*?<a[^>]*href="\/typefaces\/(\d+)\/([^"]+)"[^>]*>\s*<span\s+class="fiu-entityUseLink__label">([\s\S]*?)<\/span>\s*<\/a>(?:\s*<span\s+class="fiu-entityUseLink__useCount"[^>]*>\s*\(([\d,]+)\)\s*<\/span>)?/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const id = Number(m[1]);
    const rawSlug = m[2].trim();
    const label = decodeEntities(m[3].replace(/<[^>]+>/g, ""));
    const uses = m[4] ? Number(m[4].replace(/,/g, "")) : 0;
    if (!rawSlug || FIU_IGNORED_SLUGS.has(rawSlug.toLowerCase())) continue;
    results.push({ id, slug: rawSlug, name: label || titleFromSlug(rawSlug), uses });
  }
  return results;
}

function parseFiuRssFeed(xml, { map, listTag, metricField, notes, label }) {
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)];
  const seenTypefaces = new Set();
  for (const itemMatch of items) {
    const itemXml = itemMatch[1];
    const pubDateStr = (itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1] || "";
    const pubDate = pubDateStr ? new Date(decodeEntities(pubDateStr)) : null;
    const isValidDate = pubDate && !Number.isNaN(pubDate.getTime());

    // Deduplicate typefaces within the same use item
    const itemSlugs = new Set();
    const linkRe = /fontsinuse\.com\/typefaces\/(\d+)\/([a-z0-9-]+)/gi;
    let lm;
    while ((lm = linkRe.exec(itemXml)) !== null) {
      const id = Number(lm[1]);
      const rawSlug = lm[2].toLowerCase();
      if (FIU_IGNORED_SLUGS.has(rawSlug) || itemSlugs.has(rawSlug)) continue;
      itemSlugs.add(rawSlug);

      const entry = ensureEntry(map, titleFromSlug(rawSlug), { slug: rawSlug });
      if (!entry) continue;
      entry.metrics.fiuId = entry.metrics.fiuId || id;
      entry.metrics.fiuSlug = entry.metrics.fiuSlug || rawSlug;
      entry.metrics[metricField] = (Number(entry.metrics[metricField]) || 0) + 1;
      if (isValidDate) {
        const iso = pubDate.toISOString();
        if (!entry.metrics.fiuLatestUseDate || iso > entry.metrics.fiuLatestUseDate) {
          entry.metrics.fiuLatestUseDate = iso;
        }
      }
      addListTag(entry, listTag);
      seenTypefaces.add(entry.slug);
    }
  }
  notes.push(`FontsInUse ${label} parsed ${items.length} items -> ${seenTypefaces.size} unique typefaces.`);
  return seenTypefaces;
}

async function collectFontsInUse(politeFetch, map, notes, sourceCounts) {
  const topSet = new Set();
  const recentSet = new Set();

  // 1. Politely check /typefaces?sort=uses&page=1 (paginate up to 5 pages only if page 1 succeeds)
  let topArchiveWorked = false;
  for (let page = 1; page <= 5; page++) {
    const url = `https://fontsinuse.com/typefaces?sort=uses&page=${page}`;
    const res = await politeFetch(url, { accept: "text/html" });
    if (!res.ok) {
      notes.push(`FontsInUse /typefaces?sort=uses&page=${page} unavailable (${res.reason}); skipping paginated archive.`);
      break;
    }
    const items = parseFiuEntityUseLinks(res.text);
    if (items.length === 0) break;
    topArchiveWorked = true;
    for (const item of items) {
      const entry = ensureEntry(map, item.name, { slug: item.slug });
      if (!entry) continue;
      entry.metrics.fiuId = entry.metrics.fiuId || item.id;
      entry.metrics.fiuSlug = entry.metrics.fiuSlug || item.slug;
      entry.metrics.fiuUses = Math.max(Number(entry.metrics.fiuUses) || 0, item.uses);
      addListTag(entry, "fontsinuse_top");
      topSet.add(entry.slug);
    }
    await sleep(400);
  }

  // 2. Politely check /uses?page=1 (paginate up to 5 pages only if page 1 succeeds)
  await sleep(350);
  for (let page = 1; page <= 5; page++) {
    const url = `https://fontsinuse.com/uses?page=${page}`;
    const res = await politeFetch(url, { accept: "text/html" });
    if (!res.ok) {
      notes.push(`FontsInUse /uses?page=${page} unavailable (${res.reason}); using RSS feeds for recent momentum.`);
      break;
    }
    const items = parseFiuEntityUseLinks(res.text);
    if (items.length === 0) break;
    for (const item of items) {
      const entry = ensureEntry(map, item.name, { slug: item.slug });
      if (!entry) continue;
      entry.metrics.fiuId = entry.metrics.fiuId || item.id;
      entry.metrics.fiuSlug = entry.metrics.fiuSlug || item.slug;
      entry.metrics.fiuRecentUses = (Number(entry.metrics.fiuRecentUses) || 0) + 1;
      addListTag(entry, "fontsinuse_recent");
      recentSet.add(entry.slug);
    }
    await sleep(400);
  }

  // 3. Homepage quickList + featured uses (verified HTTP 200)
  await sleep(350);
  const homeRes = await politeFetch("https://fontsinuse.com/", { accept: "text/html" });
  if (homeRes.ok) {
    const quickItems = parseFiuEntityUseLinks(homeRes.text);
    let homeCount = 0;
    for (const item of quickItems) {
      const entry = ensureEntry(map, item.name, { slug: item.slug });
      if (!entry) continue;
      entry.metrics.fiuId = entry.metrics.fiuId || item.id;
      entry.metrics.fiuSlug = entry.metrics.fiuSlug || item.slug;
      if (item.uses > 0) {
        entry.metrics.fiuUses = Math.max(Number(entry.metrics.fiuUses) || 0, item.uses);
      }
      addListTag(entry, "fontsinuse_top");
      topSet.add(entry.slug);
      homeCount += 1;
    }
    if (!topArchiveWorked) {
      notes.push(`FontsInUse homepage quickList provided ${homeCount} curated typefaces (${topSet.size} unique).`);
    }
  } else {
    notes.push(`FontsInUse homepage failed: ${homeRes.reason}`);
  }

  // 4. Recent uses RSS feed (main.rss)
  await sleep(350);
  const mainRss = await politeFetch("https://fontsinuse.com/main.rss", { accept: "application/rss+xml,application/xml,text/xml" });
  if (mainRss.ok) {
    const set = parseFiuRssFeed(mainRss.text, {
      map,
      listTag: "fontsinuse_recent",
      metricField: "fiuRecentUses",
      notes,
      label: "main.rss",
    });
    for (const s of set) recentSet.add(s);
  } else {
    notes.push(`FontsInUse main.rss failed: ${mainRss.reason}`);
  }

  // 5. Staff picks RSS feed (staff-picks.rss)
  await sleep(350);
  const staffRss = await politeFetch("https://fontsinuse.com/staff-picks.rss", { accept: "application/rss+xml,application/xml,text/xml" });
  if (staffRss.ok) {
    const set = parseFiuRssFeed(staffRss.text, {
      map,
      listTag: "fontsinuse_staff_picks",
      metricField: "fiuStaffPicks",
      notes,
      label: "staff-picks.rss",
    });
    for (const s of set) recentSet.add(s);
  } else {
    notes.push(`FontsInUse staff-picks.rss failed: ${staffRss.reason}`);
  }

  sourceCounts.fontsinuse_top = topSet.size;
  sourceCounts.fontsinuse_recent = recentSet.size;
}

function parseNameAndCount(text) {
  const clean = decodeEntities(text);
  const m = clean.match(/^(.+?)\s*\(([\d,]+)\)\s*$/);
  if (m) {
    return { name: m[1].trim(), count: Number(m[2].replace(/,/g, "")) };
  }
  return { name: clean, count: 0 };
}

async function collectTypewolf(politeFetch, map, notes, sourceCounts) {
  const twAllSet = new Set();
  const twPopularSet = new Set();
  const twRecentSet = new Set();

  // 1. /all-fonts: Top 50, Yearly Top 10 (2013-2025), All 1,140+ fonts with usage counts
  const allRes = await politeFetch("https://www.typewolf.com/all-fonts", { accept: "text/html" });
  if (allRes.ok) {
    const html = allRes.text;
    const uls = [...html.matchAll(/<ul class="tag-collection">([\s\S]*?)<\/ul>/gi)];

    // First tag-collection: Top 50 Most Popular Fonts on Typewolf
    if (uls[0]) {
      const top50 = [...uls[0][1].matchAll(/<a[^>]*href="\/?([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
      top50.forEach((m, idx) => {
        const rawSlug = m[1].trim();
        const { name, count } = parseNameAndCount(m[2].replace(/<[^>]+>/g, ""));
        const entry = ensureEntry(map, name, { slug: rawSlug });
        if (!entry) return;
        const rank = idx + 1;
        entry.metrics.typewolfRank = entry.metrics.typewolfRank
          ? Math.min(entry.metrics.typewolfRank, rank)
          : rank;
        if (count > 0) {
          entry.metrics.typewolfUses = Math.max(Number(entry.metrics.typewolfUses) || 0, count);
        }
        addListTag(entry, "typewolf_popular");
        twPopularSet.add(entry.slug);
        twAllSet.add(entry.slug);
      });
    }

    // Second tag-collection: All Fonts Ordered Alphabetically (1,140+ fonts)
    if (uls[1]) {
      const allLinks = [...uls[1][1].matchAll(/<a[^>]*href="\/?([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
      for (const m of allLinks) {
        const rawSlug = m[1].trim();
        const { name, count } = parseNameAndCount(m[2].replace(/<[^>]+>/g, ""));
        const entry = ensureEntry(map, name, { slug: rawSlug });
        if (!entry) continue;
        if (count > 0) {
          entry.metrics.typewolfUses = Math.max(Number(entry.metrics.typewolfUses) || 0, count);
        }
        addListTag(entry, "typewolf_all");
        twAllSet.add(entry.slug);
      }
    }

    // Yearly Top 10 lists (2013–2025+)
    const yearSections = [
      ...html.matchAll(/<h2>Top 10 Most Popular Fonts of(?:&nbsp;|\s*)(\d{4})<\/h2>\s*<ol[^>]*>([\s\S]*?)<\/ol>/gi),
    ];
    for (const ys of yearSections) {
      const year = Number(ys[1]);
      const items = [...ys[2].matchAll(/<a[^>]*href="\/?([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
      items.forEach((m, idx) => {
        const rawSlug = m[1].trim();
        const { name, count } = parseNameAndCount(m[2].replace(/<[^>]+>/g, ""));
        const entry = ensureEntry(map, name, { slug: rawSlug });
        if (!entry) return;
        const rank = idx + 1;
        if (!entry.metrics.typewolfYearlyTop10) {
          entry.metrics.typewolfYearlyTop10 = {};
        }
        entry.metrics.typewolfYearlyTop10[String(year)] = { rank, uses: count };
        if (!entry.metrics.typewolfPeakYear || year > entry.metrics.typewolfPeakYear) {
          entry.metrics.typewolfPeakYear = year;
        }
        if (year >= 2023) {
          addListTag(entry, "typewolf_recent");
          twRecentSet.add(entry.slug);
        }
        addListTag(entry, "typewolf_popular");
        twPopularSet.add(entry.slug);
        twAllSet.add(entry.slug);
      });
    }

    notes.push(
      `Typewolf /all-fonts parsed ${twAllSet.size} unique fonts (Top 50 + ${yearSections.length} yearly Top 10 lists).`
    );
  } else {
    notes.push(`Typewolf /all-fonts failed: ${allRes.reason}`);
  }

  // 2. Curated live Top-10 pages
  let curatedPagesOk = 0;
  for (const page of TYPEWOLF_CURATED_PAGES) {
    await sleep(400);
    const url = `https://www.typewolf.com${page.path}`;
    const res = await politeFetch(url, { accept: "text/html" });
    if (!res.ok) {
      notes.push(`Typewolf ${page.path} failed: ${res.reason}`);
      continue;
    }

    const items = [
      ...res.text.matchAll(
        /<div class="rank-num">\s*(\d+)\s*<\/div>[\s\S]*?<div class="item-title">\s*<a[^>]*href="\/?([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi
      ),
    ];
    if (items.length === 0) {
      // Fallback for simple item-title lists without rank-num
      const simple = [
        ...res.text.matchAll(/<div class="item-title">\s*<a[^>]*href="\/?([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi),
      ];
      simple.forEach((m, idx) => {
        const entry = ensureEntry(map, decodeEntities(m[2].replace(/<[^>]+>/g, "")), {
          slug: m[1].trim(),
          category: page.category || null,
        });
        if (!entry) return;
        addListTag(entry, page.listTag);
        if (page.listTag === "typewolf_popular_next") {
          entry.metrics.typewolfNextRank = idx + 1;
          twRecentSet.add(entry.slug);
        }
        twAllSet.add(entry.slug);
      });
      if (simple.length > 0) curatedPagesOk += 1;
      continue;
    }

    curatedPagesOk += 1;
    for (const m of items) {
      const rank = Number(m[1]);
      const rawSlug = m[2].trim();
      const name = decodeEntities(m[3].replace(/<[^>]+>/g, ""));
      const entry = ensureEntry(map, name, {
        slug: rawSlug,
        category: page.category || null,
      });
      if (!entry) return;
      addListTag(entry, page.listTag);
      if (page.listTag === "typewolf_popular_next") {
        entry.metrics.typewolfNextRank = rank;
        twRecentSet.add(entry.slug);
      }
      if (page.listTag === "typewolf_top10_favorite" || page.listTag === "typewolf_top10_sans" || page.listTag === "typewolf_top10_serif") {
        entry.metrics.typewolfCategoryRank = entry.metrics.typewolfCategoryRank
          ? Math.min(entry.metrics.typewolfCategoryRank, rank)
          : rank;
        twPopularSet.add(entry.slug);
      }
      twAllSet.add(entry.slug);
    }
  }

  notes.push(
    `Typewolf curated pages: ${curatedPagesOk}/${TYPEWOLF_CURATED_PAGES.length} live pages parsed. Note: legacy /top-10-most-popular-fonts, /trending-fonts, and /top-10-geometric-sans-fonts return 404 on Typewolf; /all-fonts covers those lists.`
  );

  sourceCounts.typewolf_all = twAllSet.size;
  sourceCounts.typewolf_popular = twPopularSet.size;
  sourceCounts.typewolf_recent = twRecentSet.size;
}

function parseAdobeCards(html) {
  const cards = [];
  const cardRe = /<af-family-card\b([^>]*)>([\s\S]*?)<\/af-family-card>/gi;
  let m;
  while ((m = cardRe.exec(html)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const nameMatch = attrs.match(/data-family-name="([^"]+)"/i);
    const slugMatch = attrs.match(/data-slug="([^"]+)"/i);
    if (!nameMatch) continue;
    const name = decodeEntities(nameMatch[1]);
    const rawSlug = slugMatch ? slugMatch[1].trim() : slugify(name);

    let foundry = null;
    const jsonMatch = body.match(/<script[^>]*data-name="library-elements"[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
    if (jsonMatch) {
      try {
        const arr = JSON.parse(jsonMatch[1]);
        if (Array.isArray(arr) && arr[0] && arr[0].foundry) {
          foundry = decodeEntities(arr[0].foundry);
        }
      } catch {
        // ignore malformed inline JSON
      }
    }
    cards.push({ name, slug: rawSlug, foundry });
  }
  return cards;
}

async function collectAdobeFonts(politeFetch, map, notes, sourceCounts) {
  const adobeSet = new Set();
  const adobeArabicSet = new Set();
  let rank = 0;

  // Up to 3 pages of featured Adobe Fonts (up to 72 fonts)
  for (let page = 1; page <= 3; page++) {
    await sleep(400);
    const url = `https://fonts.adobe.com/fonts?browse_mode=default&order=featured_rank&page=${page}`;
    const res = await politeFetch(url, { accept: "text/html" });
    if (!res.ok) {
      notes.push(`Adobe Fonts featured page ${page} skipped: ${res.reason}`);
      break;
    }
    const cards = parseAdobeCards(res.text);
    if (cards.length === 0) break;
    for (const c of cards) {
      rank += 1;
      const entry = ensureEntry(map, c.name, {
        slug: c.slug,
        foundry: c.foundry,
      });
      if (!entry) continue;
      entry.metrics.adobeRank = entry.metrics.adobeRank
        ? Math.min(entry.metrics.adobeRank, rank)
        : rank;
      entry.metrics.adobeSlug = c.slug;
      addListTag(entry, "adobe_popular");
      adobeSet.add(entry.slug);
    }
  }

  // 1 page of featured Arabic Adobe Fonts (optional bonus)
  await sleep(400);
  const arRes = await politeFetch(
    "https://fonts.adobe.com/fonts?browse_mode=default&languages=ar&order=featured_rank&page=1",
    { accept: "text/html" }
  );
  if (arRes.ok) {
    const cards = parseAdobeCards(arRes.text);
    cards.forEach((c, idx) => {
      const entry = ensureEntry(map, c.name, {
        slug: c.slug,
        foundry: c.foundry,
        isArabic: true,
      });
      if (!entry) return;
      entry.isArabic = true;
      entry.metrics.adobeArabicRank = idx + 1;
      entry.metrics.adobeSlug = entry.metrics.adobeSlug || c.slug;
      addListTag(entry, "adobe_arabic");
      adobeArabicSet.add(entry.slug);
      adobeSet.add(entry.slug);
    });
  } else {
    notes.push(`Adobe Fonts Arabic page skipped: ${arRes.reason}`);
  }

  sourceCounts.adobe = adobeSet.size;
  sourceCounts.adobe_arabic = adobeArabicSet.size;
  notes.push(`Adobe Fonts parsed ${adobeSet.size} featured families (${adobeArabicSet.size} Arabic).`);
}

async function collectMyFonts(politeFetch, map, notes, sourceCounts) {
  await sleep(400);
  const url = "https://www.myfonts.com/collections/hot-new-fonts";
  const res = await politeFetch(url, { accept: "text/html" });
  if (!res.ok) {
    notes.push(`MyFonts skipped (${res.reason}).`);
    sourceCounts.myfonts = 0;
    return;
  }

  // Check if static product cards exist (Shopify/Algolia storefronts typically render via client JS)
  const cardMatches = [
    ...res.text.matchAll(/data-product-title="([^"]+)"/gi),
  ];
  if (cardMatches.length === 0) {
    notes.push("MyFonts hot-new-fonts is JS/Algolia-rendered (no static product cards in HTML); skipped cleanly without bypass.");
    sourceCounts.myfonts = 0;
    return;
  }

  let count = 0;
  cardMatches.slice(0, 50).forEach((m, idx) => {
    const name = decodeEntities(m[1]);
    const entry = ensureEntry(map, name, {});
    if (!entry) return;
    entry.metrics.myfontsRank = idx + 1;
    addListTag(entry, "myfonts_bestsellers");
    count += 1;
  });
  sourceCounts.myfonts = count;
}

function computeSignals(entries) {
  let maxFiuUses = 0;
  let maxFiuRecent = 0;
  let maxTwUses = 0;
  let maxFsViews = 0;
  let maxFsViewsRecent = 0;

  for (const e of entries) {
    const m = e.metrics;
    if ((m.fiuUses || 0) > maxFiuUses) maxFiuUses = m.fiuUses;
    const fiuRec = (m.fiuRecentUses || 0) + (m.fiuStaffPicks || 0) * 0.7;
    if (fiuRec > maxFiuRecent) maxFiuRecent = fiuRec;
    if ((m.typewolfUses || 0) > maxTwUses) maxTwUses = m.typewolfUses;
    if ((m.fontshareViews || 0) > maxFsViews) maxFsViews = m.fontshareViews;
    if ((m.fontshareViewsRecent || 0) > maxFsViewsRecent) maxFsViewsRecent = m.fontshareViewsRecent;
  }

  for (const e of entries) {
    const m = e.metrics;
    const lists = m.lists || [];

    // Identify distinct ecosystems present for this font
    const hasFiu = lists.some((l) => l.startsWith("fontsinuse_"));
    const hasTw = lists.some((l) => l.startsWith("typewolf_"));
    const hasFs = lists.some((l) => l.startsWith("fontshare_"));
    const hasAdobe = lists.some((l) => l.startsWith("adobe_"));
    const hasMyFonts = lists.some((l) => l.startsWith("myfonts_"));
    const sourceCount = [hasFiu, hasTw, hasFs, hasAdobe, hasMyFonts].filter(Boolean).length;

    // --- Popularity sub-scores (0..1, calibrated to avoid flat ties) ---
    const fiuPop = hasFiu
      ? (m.fiuUses > 0 ? Math.max(0.22, logNorm(m.fiuUses, maxFiuUses)) : 0.22)
      : 0;

    let twPop = 0;
    if (hasTw) {
      const useScore = logNorm(m.typewolfUses || 0, maxTwUses);
      const rankBonus = m.typewolfRank ? Math.max(0, 1 - (m.typewolfRank - 1) / 60) : 0;
      const curatedCount = lists.filter((l) => l.startsWith("typewolf_top10_")).length;
      const curatedBonus = Math.min(1, curatedCount * 0.45);
      twPop = clamp01(Math.max(0.1, useScore * 0.72 + rankBonus * 0.18 + curatedBonus * 0.10));
    }

    let fsPop = 0;
    if (hasFs) {
      const viewScore = logNorm(m.fontshareViews || 0, maxFsViews);
      const flagBonus = (m.fontshareIsTop ? 0.14 : 0) + (m.fontshareIsHot ? 0.08 : 0);
      fsPop = clamp01(Math.max(0.1, viewScore * 0.78 + flagBonus));
    }

    let adobePop = 0;
    if (hasAdobe) {
      if (m.adobeRank) adobePop = clamp01(0.68 - (m.adobeRank - 1) / 140);
      else if (m.adobeArabicRank) adobePop = clamp01(0.62 - (m.adobeArabicRank - 1) / 60);
      else adobePop = 0.28;
    }

    const mfPop = hasMyFonts && m.myfontsRank ? clamp01(0.7 - (m.myfontsRank - 1) / 100) : 0;

    // Primary strength + second source + gentle cross-source consensus boost
    const subPops = [fiuPop, twPop, fsPop, adobePop, mfPop].filter((x) => x > 0).sort((a, b) => b - a);
    const bestPop = subPops[0] || 0;
    const secondPop = subPops[1] || 0;
    const consensusBonus = Math.max(0, sourceCount - 1) * 0.06;
    const popularitySignal = round4(bestPop * 0.74 + secondPop * 0.26 + consensusBonus);

    // --- Trending sub-scores (0..1) ---
    let fsTrend = 0;
    if (hasFs) {
      fsTrend = clamp01(
        logNorm(m.fontshareViewsRecent || 0, maxFsViewsRecent) * 0.7 +
          (m.fontshareIsHot ? 0.25 : 0) +
          (m.fontshareIsNew ? 0.15 : 0)
      );
    }

    let twTrend = 0;
    if (m.typewolfYearlyTop10) {
      const weights = { 2026: 1.0, 2025: 0.95, 2024: 0.7, 2023: 0.45, 2022: 0.25 };
      let weighted = 0;
      for (const [yr, info] of Object.entries(m.typewolfYearlyTop10)) {
        const w = weights[yr] || 0.08;
        const rankFactor = info && info.rank ? Math.max(0.3, 1 - (info.rank - 1) / 14) : 0.5;
        weighted += w * rankFactor;
      }
      twTrend = clamp01(weighted * 0.55);
    }
    if (lists.includes("typewolf_popular_next")) {
      twTrend = clamp01(twTrend + 0.2);
    }

    const fiuRecVal = (m.fiuRecentUses || 0) + (m.fiuStaffPicks || 0) * 0.7;
    const fiuTrend = fiuRecVal > 0 ? clamp01(0.25 + logNorm(fiuRecVal, maxFiuRecent) * 0.75) : 0;

    const adobeTrend = m.adobeRank && m.adobeRank <= 24 ? 0.25 : 0;
    const mfTrend = hasMyFonts ? 0.45 : 0;

    const subTrends = [fsTrend, twTrend, fiuTrend, adobeTrend, mfTrend].filter((x) => x > 0).sort((a, b) => b - a);
    const bestTrend = subTrends[0] || 0;
    const secondTrend = subTrends[1] || 0;
    const trendingSignal = round4(bestTrend * 0.78 + secondTrend * 0.22);

    e.popularitySignal = popularitySignal;
    e.trendingSignal = trendingSignal;
  }
}

async function collectDesignLists({ force = false, cacheMaxAgeHours = 24 } = {}) {
  if (!force && fs.existsSync(CACHE_PATH)) {
    try {
      const st = fs.statSync(CACHE_PATH);
      const ageHours = (Date.now() - st.mtimeMs) / (1000 * 60 * 60);
      if (ageHours < cacheMaxAgeHours) {
        return JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
      }
    } catch {
      // fall through to refetch
    }
  }

  const startedAt = Date.now();
  const stats = { requestCount: 0, http429Count: 0 };
  const notes = [];
  const sourceCounts = {
    fontshare: 0,
    fontsinuse_top: 0,
    fontsinuse_recent: 0,
    typewolf_all: 0,
    typewolf_popular: 0,
    typewolf_recent: 0,
    adobe: 0,
    adobe_arabic: 0,
    myfonts: 0,
  };
  const map = new Map();
  const politeFetch = createFetcher(stats);

  await collectFontshare(politeFetch, map, notes, sourceCounts);
  await sleep(DEFAULT_DELAY_MS);
  await collectFontsInUse(politeFetch, map, notes, sourceCounts);
  await sleep(DEFAULT_DELAY_MS);
  await collectTypewolf(politeFetch, map, notes, sourceCounts);
  await sleep(DEFAULT_DELAY_MS);
  await collectAdobeFonts(politeFetch, map, notes, sourceCounts);
  await sleep(DEFAULT_DELAY_MS);
  await collectMyFonts(politeFetch, map, notes, sourceCounts);

  const entries = Array.from(map.values());
  computeSignals(entries);

  entries.sort((a, b) => {
    if (b.popularitySignal !== a.popularitySignal) return b.popularitySignal - a.popularitySignal;
    if (b.trendingSignal !== a.trendingSignal) return b.trendingSignal - a.trendingSignal;
    return a.name.localeCompare(b.name);
  });

  const hasFs = sourceCounts.fontshare > 0;
  const hasFiu = sourceCounts.fontsinuse_top > 0 || sourceCounts.fontsinuse_recent > 0;
  const hasTw = sourceCounts.typewolf_all > 0;

  let status = "fallback";
  if (hasFs && hasFiu && hasTw) status = "ok";
  else if (hasFs || hasFiu || hasTw || sourceCounts.adobe > 0) status = "partial";

  const elapsedMs = Date.now() - startedAt;
  notes.push(`Completed in ${(elapsedMs / 1000).toFixed(2)}s.`);

  const payload = {
    source: "design_lists",
    fetchedAt: new Date().toISOString(),
    status,
    requestCount: stats.requestCount,
    http429Count: stats.http429Count,
    notes,
    entries,
  };

  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
  fs.writeFileSync(CACHE_PATH, JSON.stringify(payload, null, 2), "utf8");

  return payload;
}

if (require.main === module) {
  const force = process.argv.includes("--force");
  const t0 = Date.now();
  collectDesignLists({ force })
    .then((data) => {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
      const countByPrefix = (prefix) =>
        data.entries.filter((e) => (e.metrics?.lists || []).some((l) => l.startsWith(prefix))).length;
      const countByTag = (tag) =>
        data.entries.filter((e) => (e.metrics?.lists || []).includes(tag)).length;

      console.log(`Status: ${data.status}`);
      console.log(`Entries: ${data.entries.length}`);
      console.log(`Requests: ${data.requestCount}, HTTP 429: ${data.http429Count}`);
      console.log(`Elapsed: ${elapsed}s`);
      console.log("Per-source breakdown:");
      console.log(`  fontshare_catalog: ${countByTag("fontshare_catalog")}`);
      console.log(`  fontshare_top: ${countByTag("fontshare_top")}`);
      console.log(`  fontshare_hot: ${countByTag("fontshare_hot")}`);
      console.log(`  fontshare_new: ${countByTag("fontshare_new")}`);
      console.log(`  fontsinuse_top: ${countByTag("fontsinuse_top")}`);
      console.log(`  fontsinuse_recent: ${countByTag("fontsinuse_recent")}`);
      console.log(`  fontsinuse_staff_picks: ${countByTag("fontsinuse_staff_picks")}`);
      console.log(`  typewolf_all: ${countByTag("typewolf_all")}`);
      console.log(`  typewolf_popular: ${countByTag("typewolf_popular")}`);
      console.log(`  typewolf_recent: ${countByTag("typewolf_recent")}`);
      console.log(`  adobe_popular: ${countByTag("adobe_popular")}`);
      console.log(`  adobe_arabic: ${countByTag("adobe_arabic")}`);
      console.log(`  myfonts_bestsellers: ${countByTag("myfonts_bestsellers")}`);
      console.log(`  any_arabic_flagged: ${data.entries.filter((e) => e.isArabic).length}`);
      console.log(`  multi_source_entries: ${data.entries.filter((e) => {
        const ls = e.metrics?.lists || [];
        return ["fontshare_", "fontsinuse_", "typewolf_", "adobe_", "myfonts_"].filter((p) => ls.some((l) => l.startsWith(p))).length >= 2;
      }).length}`);
      console.log("\nNotes:");
      for (const n of data.notes) console.log(`  - ${n}`);

      console.log("\nTop 15 by popularitySignal:");
      for (const e of data.entries.slice(0, 15)) {
        console.log(`  ${e.popularitySignal.toFixed(4)} pop | ${e.trendingSignal.toFixed(4)} trd | ${e.name} [${e.metrics.lists.join(", ")}]`);
      }

      const keyIcons = [
        "Helvetica",
        "Gotham",
        "Circular",
        "Proxima Nova",
        "Futura",
        "Satoshi",
        "Spotify Mix",
        "Clash Display",
        "Inter",
      ];
      console.log("\nKey icon check:");
      for (const icon of keyIcons) {
        const il = icon.toLowerCase();
        const exact = data.entries.find((e) => e.name.toLowerCase() === il);
        const partial = data.entries.filter((e) => e.name.toLowerCase().includes(il));
        if (exact) {
          console.log(`  [FOUND] ${icon} -> ${exact.name} (pop=${exact.popularitySignal}, trd=${exact.trendingSignal}, lists=[${exact.metrics.lists.join(", ")}])`);
        } else if (partial.length > 0) {
          console.log(`  [PARTIAL] ${icon} -> ${partial.slice(0, 3).map((p) => `${p.name}(pop=${p.popularitySignal})`).join(", ")}`);
        } else {
          console.log(`  [MISSING] ${icon}`);
        }
      }

      console.log(`  fontsinuse_any: ${countByPrefix("fontsinuse_")}`);
      console.log(`\nSaved to: ${CACHE_PATH}`);
    })
    .catch((err) => {
      console.error("collect_design_lists failed:", err);
      process.exit(1);
    });
}

module.exports = { collectDesignLists };
