"use strict";

/**
 * Editorial & Social Typography Signal Collector
 *
 * Combines:
 *   1. Curated editorial seeds (`editorial_seeds.json`) reflecting contemporary
 *      international & Arabic poster/type communities (@typography, @typographicposters).
 *   2. Opt-in official Meta Graph API `business_discovery` collector gated strictly on
 *      `IG_ACCESS_TOKEN` + `IG_BUSINESS_ACCOUNT_ID` (zero errors when unset).
 *   3. Zero-auth live editorial feeds:
 *      - typographica.org/feed/
 *      - ilovetypography.com/feed/
 *      - github.com/google/fonts recent commits (newly added/updated families)
 *
 * Writes normalized signal cache to:
 *   vault_snapshots/ranking_signals/editorial_social.json
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const SEEDS_PATH = path.resolve(__dirname, "editorial_seeds.json");
const CATALOG_PATH = path.resolve(
  __dirname,
  "../../../vault_snapshots/catalog_master.json.gz"
);
const HASHTAG_CACHE_PATH = path.resolve(
  __dirname,
  "../../../vault_snapshots/ranking_signals/ig_hashtag_ids.json"
);
const CACHE_PATH = path.resolve(
  __dirname,
  "../../../vault_snapshots/ranking_signals/editorial_social.json"
);

const DEFAULT_IG_HASHTAGS = [
  "typographicposters",
  "typography",
  "typedesign",
  "typeface",
  "fontsinuse",
  "arabictypography",
  "arabicfont",
  "typefoundry",
  "goodtype",
];

const CAPTION_STOPWORDS = new Set([
  "custom", "unknown", "various", "free", "new", "modern", "classic", "vintage",
  "bold", "regular", "light", "medium", "black", "italic", "variable", "serif",
  "sans", "mono", "script", "display", "type", "font", "fonts", "typeface",
  "typefaces", "design", "poster", "posters", "graphic", "studio", "editorial",
  "minimal", "retro", "hand", "made", "handwritten", "calligraphy", "arabic",
  "latin", "english", "logo", "brand", "branding", "book", "magazine", "print",
  "digital", "web", "app", "art", "artwork", "work", "project", "series", "edition",
  "collection", "pack", "set", "style", "styles", "text", "title", "headline",
  "body", "copy", "letter", "letters", "lettering", "glyph", "glyphs", "word",
  "words", "name", "love", "life", "time", "day", "night", "dark", "white",
  "black", "color", "colour", "space", "world", "home", "open", "next", "play",
  "view", "more", "best", "top", "hot", "cool", "good", "great", "clean", "simple",
  "sharp", "soft", "round", "rounded", "wide", "tall", "narrow", "heavy", "thin",
  "extra", "ultra", "super", "pro", "std", "next", "neue", "grotesk", "grotesque",
  "geometric", "humanist", "transitional", "didone", "slab", "brush", "comic",
  "gothic", "roman", "cond", "condensed", "expanded", "extended", "inline", "outline",
  "shadow", "stencil", "pixel", "bitmap", "neon", "acid", "brutalist", "swiss",
  "international", "contemporary", "future", "daily", "monday", "tuesday", "wednesday",
  "thursday", "friday", "saturday", "sunday", "january", "february", "march", "april",
  "may", "june", "july", "august", "september", "october", "november", "december",
  "link", "bio", "check", "out", "available", "now", "here", "this", "that", "with",
  "from", "into", "over", "under", "about", "after", "before", "using", "used",
  "made", "created", "designed", "published", "released", "found", "seen", "follow",
  "like", "share", "save", "comment", "drop", "swipe", "read", "watch", "visit",
  "client", "agency", "direction", "creative", "visual", "identity", "festival",
  "exhibition", "music", "film", "media", "culture", "cultural", "city", "studio",
  "open source", "google fonts", "adobe fonts", "fonts in use", "arabic typography",
  "graphic design", "type design", "poster design", "brand identity", "art direction",
  "creative direction", "unique", "inspiration", "iconic", "tomorrow", "national",
  "impact", "headlines", "coming soon", "generator", "biennale", "author", "matter",
  "object", "ordinary", "versatile", "prompt", "content", "industry", "platform",
  "engagement", "editor", "london", "new york", "austin", "freehand", "quando",
  "brush script", "avant garde", "arabic script", "radio", "alert", "library",
]);

const TYPOGRAPHIC_CLASSIFIER_RE = /\b(?:grotesk|grotesque|sans|serif|mono|monospace|slab|display|arabic|naskh|kufi|ruqaa|thuluth|gothic|antiqua|condensed|extended|expanded|rounded|roman|grotesk|modern|helvetica|futura|caslon|garamond|baskerville|bodoni|didot|peignot|cochin|canela|new\s+spirit|avant\s+garde|computer\s+modern)\b/i;

const USER_AGENT =
  "KhototiCatalogBot/1.0 (+https://github.com/othman7071/khototi)";
const REQUEST_TIMEOUT_MS = 14000;

function slugify(str) {
  return String(str || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘'"]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function round4(v) {
  return Math.round(clamp01(v) * 10000) / 10000;
}

function decodeXml(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&rsquo;/g, "’")
    .replace(/&lsquo;/g, "‘")
    .replace(/&ndash;/g, "–")
    .replace(/&mdash;/g, "—")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function loadSeeds() {
  try {
    return JSON.parse(fs.readFileSync(SEEDS_PATH, "utf8"));
  } catch {
    return { instagramProfiles: ["typography", "typographicposters"], foundries: [], typefaces: [] };
  }
}

async function fetchTextSafe(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": USER_AGENT, Accept: "*/*", ...headers },
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    return { ok: false, status: 0, text: "", error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

function upsertEntry(map, seedLike, extra = {}) {
  const cleanName = String(seedLike?.name || "").trim();
  const slug = slugify(seedLike?.slug || cleanName);
  if (!slug || slug.length < 2) return null;

  let entry = map.get(slug);
  if (!entry) {
    entry = {
      name: cleanName || slug,
      slug,
      foundry: seedLike?.foundry || null,
      category: seedLike?.category || null,
      isArabic: Boolean(seedLike?.isArabic),
      releaseYear: seedLike?.releaseYear || null,
      popularitySignal: round4(seedLike?.popularitySignal || 0),
      trendingSignal: round4(seedLike?.trendingSignal || 0),
      metrics: {
        sources: [],
        lists: [],
        igMentions: 0,
        rssMentions: 0,
        githubRecent: false,
      },
    };
    map.set(slug, entry);
  }

  if (seedLike?.foundry && !entry.foundry) entry.foundry = seedLike.foundry;
  if (seedLike?.category && !entry.category) entry.category = seedLike.category;
  if (seedLike?.isArabic) entry.isArabic = true;
  if (typeof seedLike?.popularitySignal === "number") {
    entry.popularitySignal = round4(Math.max(entry.popularitySignal, seedLike.popularitySignal));
  }
  if (typeof seedLike?.trendingSignal === "number") {
    entry.trendingSignal = round4(Math.max(entry.trendingSignal, seedLike.trendingSignal));
  }

  if (extra.source && !entry.metrics.sources.includes(extra.source)) {
    entry.metrics.sources.push(extra.source);
  }
  if (extra.listTag && !entry.metrics.lists.includes(extra.listTag)) {
    entry.metrics.lists.push(extra.listTag);
  }
  if (extra.igMentions) entry.metrics.igMentions += extra.igMentions;
  if (extra.rssMentions) entry.metrics.rssMentions += extra.rssMentions;
  if (extra.githubRecent) entry.metrics.githubRecent = true;
  if (extra.date) entry.metrics.latestMentionDate = extra.date;
  return entry;
}

function loadHashtagIdCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(HASHTAG_CACHE_PATH, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function saveHashtagIdCache(cache) {
  try {
    fs.mkdirSync(path.dirname(HASHTAG_CACHE_PATH), { recursive: true });
    fs.writeFileSync(HASHTAG_CACHE_PATH, JSON.stringify(cache, null, 2), "utf8");
  } catch {}
}

function escapeRegex(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function loadCatalogMatcher() {
  const bySlug = new Map();
  const candidates = [];
  if (!fs.existsSync(CATALOG_PATH)) return { bySlug, candidates };
  try {
    const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
    const fonts = Array.isArray(raw) ? raw : (raw.fonts || Object.values(raw.canonicalById || {}));
    for (const f of fonts) {
      if (!f || f.isBrokenOrSymbol) continue;
      const name = String(f.family || "").trim();
      if (!name || name.length < 4 || name.length > 34) continue;
      if (/:\s*$|\b(bundle|various|companies|products|megapack|archive|cyrillic|free)\b/i.test(name)) continue;
      const lower = name.toLowerCase();
      if (CAPTION_STOPWORDS.has(lower)) continue;
      const slug = slugify(f.slug || name);
      if (!slug || slug.length < 4) continue;
      const pop = Number(f.popularity?.score || 0);
      const isAr = (Array.isArray(f.scripts) && f.scripts.some((s) => /arab/i.test(String(s)))) || false;
      const prev = bySlug.get(slug);
      if (!prev || pop > prev.pop) {
        bySlug.set(slug, { name, slug, foundry: f.foundry || null, isArabic: isAr, pop, verified: Boolean(f.verifiedFoundry) });
      }
    }
    // High-precision pool: keep ONLY multi-word names containing a typographic classifier
    // (avoids English prose words like "Unique", "Inspiration", "Coming Soon", "Content", etc.)
    for (const item of bySlug.values()) {
      const words = item.name.trim().split(/\s+/);
      const isClassifiedMultiWord = words.length >= 2 && words.length <= 4 && TYPOGRAPHIC_CLASSIFIER_RE.test(item.name);
      if (isClassifiedMultiWord && (item.pop >= 30 || item.verified || item.isArabic)) {
        candidates.push(item);
      }
    }
    candidates.sort((a, b) => b.pop - a.pop);
  } catch {
    // Catalog optional
  }
  return { bySlug, candidates: candidates.slice(0, 2200) };
}

function processCaptionIntoSignals(caption, timestamp, sourceTag, seeds, catalogMatcher, map, matchedNames) {
  if (!caption) return 0;
  const lower = caption.toLowerCase();
  const knownTypefaces = Array.isArray(seeds.typefaces) ? seeds.typefaces : [];
  let hits = 0;
  const seenInPost = new Set();

  // 1. Seed typefaces (whole-word boundary match; single-word common English names require capitalization or credit context)
  const hasFontCreditCtx = /\b(?:typefaces?|fonts?|typeset\s+in|set\s+in|foundry|designed\s+by|released\s+by|@\w*type\w*|@\w*foundry\w*)\b/i.test(caption);
  for (const tf of knownTypefaces) {
    const needle = String(tf.name || "").trim();
    if (needle.length < 4 || CAPTION_STOPWORDS.has(needle.toLowerCase())) continue;
    const isSingleWord = !needle.includes(" ");
    const re = new RegExp(`(?<![a-z0-9])${escapeRegex(needle)}(?![a-z0-9])`, isSingleWord && !TYPOGRAPHIC_CLASSIFIER_RE.test(needle) ? "" : "i");
    if (re.test(caption) && (!isSingleWord || hasFontCreditCtx || TYPOGRAPHIC_CLASSIFIER_RE.test(needle))) {
      const sl = slugify(needle);
      if (seenInPost.has(sl)) continue;
      seenInPost.add(sl);
      upsertEntry(map, {
        ...tf,
        trendingSignal: Math.min(1, (tf.trendingSignal || 0.78) + 0.08),
        popularitySignal: Math.min(1, (tf.popularitySignal || 0.65) + 0.05),
      }, {
        source: sourceTag,
        listTag: "instagram_editorial",
        igMentions: 1,
        date: timestamp || new Date().toISOString(),
      });
      matchedNames.add(needle);
      hits += 1;
    }
  }

  // 2. Explicit "Typeface: X" / "Font: X" / "Typeset in X" / "Set in X" lines common in @typographicposters & designer posts
  const explicitMatches = caption.matchAll(/(?:typefaces?|fonts?(?:\s+used)?|typeset\s+in|set\s+in)\s*[:–—-]?\s+([A-Z][A-Za-z0-9\s,&/+.'-]{2,64})/gi);
  for (const m of explicitMatches) {
    const chunk = String(m[1] || "").split(/[\n#@•|📸📷🎨]/)[0];
    const parts = chunk.split(/\s*(?:,|&|\+|\/|\band\b|\bby\b|\bfrom\b)\s*/i);
    for (const rawPart of parts) {
      const cand = rawPart.replace(/\s*\([^)]*\)\s*/g, " ").replace(/[.!?:;]+$/g, "").trim();
      const candLower = cand.toLowerCase();
      if (cand.length < 4 || cand.length > 34 || CAPTION_STOPWORDS.has(candLower)) continue;
      if (!/^[A-Z]/.test(cand)) continue;
      const sl = slugify(cand);
      if (!sl || seenInPost.has(sl)) continue;
      const catHit = catalogMatcher.bySlug.get(sl);
      if (catHit) {
        seenInPost.add(sl);
        upsertEntry(map, {
          name: catHit.name,
          slug: catHit.slug,
          foundry: catHit.foundry,
          isArabic: catHit.isArabic,
          popularitySignal: 0.60,
          trendingSignal: 0.86,
        }, {
          source: sourceTag,
          listTag: "instagram_editorial",
          igMentions: 1,
          date: timestamp || new Date().toISOString(),
        });
        matchedNames.add(catHit.name);
        hits += 1;
      }
    }
  }

  // 3. Whole-word catalog scan for distinctive multi-word / high-popularity families
  for (const item of catalogMatcher.candidates) {
    if (seenInPost.has(item.slug)) continue;
    const nLower = item.name.toLowerCase();
    if (!lower.includes(nLower)) continue;
    const re = new RegExp(`(?<![a-z0-9])${escapeRegex(item.name)}(?![a-z0-9])`, "i");
    if (!re.test(caption)) continue;
    seenInPost.add(item.slug);
    upsertEntry(map, {
      name: item.name,
      slug: item.slug,
      foundry: item.foundry,
      isArabic: item.isArabic,
      popularitySignal: Math.min(0.95, Math.max(0.55, item.pop / 100)),
      trendingSignal: 0.84,
    }, {
      source: sourceTag,
      listTag: "instagram_editorial",
      igMentions: 1,
      date: timestamp || new Date().toISOString(),
    });
    matchedNames.add(item.name);
    hits += 1;
  }

  return hits;
}

/**
 * Opt-in Meta Graph API collector supporting BOTH:
 *   1. `business_discovery` (when token has instagram_manage_insights)
 *   2. Live `ig_hashtag_search` + `/{hashtag_id}/top_media` & `recent_media`
 *      with disk-cached hashtag IDs (preserves Meta's 30-hashtag/7-day quota).
 * Cleanly skips with 0 errors when IG_ACCESS_TOKEN or IG_BUSINESS_ACCOUNT_ID is unset.
 */
async function collectOptInInstagram(seeds, map, stats) {
  const token = String(process.env.IG_ACCESS_TOKEN || "").trim();
  const bizId = String(process.env.IG_BUSINESS_ACCOUNT_ID || "").trim();
  if (!token || !bizId) {
    stats.instagramStatus = "skipped_no_credentials";
    return;
  }

  const catalogMatcher = loadCatalogMatcher();
  const matchedNames = new Set();
  const profiles = Array.isArray(seeds.instagramProfiles) && seeds.instagramProfiles.length
    ? seeds.instagramProfiles
    : ["typography", "typographicposters"];

  let totalCaptions = 0;
  let totalHits = 0;
  let bdOk = 0;
  let bdDenied = 0;

  // Path A: business_discovery (optional — gracefully skips HTTP 400 #10)
  for (const username of profiles) {
    const fields = `business_discovery.username(${encodeURIComponent(username)}){username,media.limit(25){caption,timestamp,like_count}}`;
    const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(bizId)}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;
    stats.requestCount += 1;
    const res = await fetchTextSafe(url);
    if (res.status === 429) {
      stats.http429Count += 1;
      continue;
    }
    if (!res.ok) {
      if (res.status === 400 && /#10|permission/i.test(res.text)) bdDenied += 1;
      continue;
    }
    try {
      const json = JSON.parse(res.text);
      const media = json?.business_discovery?.media?.data || [];
      bdOk += 1;
      for (const post of media) {
        const caption = String(post?.caption || "");
        if (!caption) continue;
        totalCaptions += 1;
        totalHits += processCaptionIntoSignals(
          caption,
          post.timestamp,
          `instagram_${username}`,
          seeds,
          catalogMatcher,
          map,
          matchedNames
        );
      }
    } catch {}
  }

  // Path B: Live Hashtag Discovery (works with pages_show_list + pages_read_engagement + instagram_basic)
  const hashtagCache = loadHashtagIdCache();
  let cacheDirty = false;
  const hashtags = Array.isArray(seeds.instagramHashtags) && seeds.instagramHashtags.length
    ? seeds.instagramHashtags
    : DEFAULT_IG_HASHTAGS;
  const seenPostIds = new Set();
  let htOk = 0;

  for (const rawTag of hashtags) {
    const tag = String(rawTag || "").replace(/^#/, "").trim().toLowerCase();
    if (!tag) continue;
    let hid = hashtagCache[tag] || "";
    if (!hid) {
      const sUrl = `https://graph.facebook.com/v21.0/ig_hashtag_search?user_id=${encodeURIComponent(bizId)}&q=${encodeURIComponent(tag)}&access_token=${encodeURIComponent(token)}`;
      stats.requestCount += 1;
      const sr = await fetchTextSafe(sUrl);
      if (sr.status === 429) {
        stats.http429Count += 1;
        continue;
      }
      if (sr.ok) {
        try {
          const sj = JSON.parse(sr.text);
          hid = String(sj?.data?.[0]?.id || "");
          if (hid) {
            hashtagCache[tag] = hid;
            cacheDirty = true;
          }
        } catch {}
      }
    }
    if (!hid) continue;

    for (const edge of ["top_media", "recent_media"]) {
      const mUrl = `https://graph.facebook.com/v21.0/${encodeURIComponent(hid)}/${edge}?user_id=${encodeURIComponent(bizId)}&fields=id,caption,like_count,timestamp&limit=25&access_token=${encodeURIComponent(token)}`;
      stats.requestCount += 1;
      const mr = await fetchTextSafe(mUrl);
      if (mr.status === 429) {
        stats.http429Count += 1;
        continue;
      }
      if (!mr.ok) continue;
      try {
        const mj = JSON.parse(mr.text);
        const media = mj?.data || [];
        if (media.length > 0) htOk += 1;
        for (const post of media) {
          const pid = String(post?.id || "");
          if (pid && seenPostIds.has(pid)) continue;
          if (pid) seenPostIds.add(pid);
          const caption = String(post?.caption || "");
          if (!caption) continue;
          totalCaptions += 1;
          totalHits += processCaptionIntoSignals(
            caption,
            post.timestamp,
            `ig_hashtag_${tag}`,
            seeds,
            catalogMatcher,
            map,
            matchedNames
          );
        }
      } catch {}
    }
  }

  if (cacheDirty) saveHashtagIdCache(hashtagCache);

  stats.igPostsScanned = totalCaptions;
  stats.igMatchedFonts = matchedNames.size;
  stats.igMatchedList = [...matchedNames].slice(0, 60);
  stats.igBusinessDiscovery = bdOk > 0 ? `ok_${bdOk}` : (bdDenied > 0 ? "denied_missing_insights_scope" : "none");
  stats.igHashtagEdgesOk = htOk;
  stats.instagramStatus = totalCaptions > 0 ? `live_${totalCaptions}_posts_${matchedNames.size}_fonts` : "live_empty";
}

/**
 * Zero-auth editorial RSS collectors (Typographica & I Love Typography).
 */
async function collectEditorialRss(seeds, map, stats) {
  const feeds = [
    { url: "https://typographica.org/feed/", source: "typographica_rss", listTag: "typographica_editorial" },
    { url: "https://ilovetypography.com/feed/", source: "ilovetypography_rss", listTag: "ilt_editorial" },
  ];
  const knownTypefaces = Array.isArray(seeds.typefaces) ? seeds.typefaces : [];

  for (const feed of feeds) {
    stats.requestCount += 1;
    const res = await fetchTextSafe(feed.url);
    if (res.status === 429) {
      stats.http429Count += 1;
      continue;
    }
    if (!res.ok || !res.text) continue;

    const itemMatches = res.text.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
    let itemsParsed = 0;
    for (const im of itemMatches) {
      itemsParsed += 1;
      if (itemsParsed > 25) break;
      const body = im[1] || "";
      const titleMatch = body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
      const descMatch = body.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i);
      const pubMatch = body.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i);
      const title = decodeXml(titleMatch?.[1] || "");
      const desc = decodeXml(descMatch?.[1] || "");
      const combinedLower = `${title} ${desc}`.toLowerCase();
      const pubDate = pubMatch?.[1] ? decodeXml(pubMatch[1]) : new Date().toISOString();

      for (const tf of knownTypefaces) {
        const needle = String(tf.name || "").toLowerCase();
        if (needle.length >= 4 && combinedLower.includes(needle)) {
          upsertEntry(map, {
            ...tf,
            trendingSignal: Math.min(1, (tf.trendingSignal || 0.72) + 0.06),
          }, {
            source: feed.source,
            listTag: feed.listTag,
            rssMentions: 1,
            date: pubDate,
          });
        }
      }
    }
    stats.rssFeedsOk += 1;
  }
}

/**
 * Zero-auth GitHub recent releases collector from google/fonts commits.
 */
async function collectGoogleFontsRecentGithub(map, stats) {
  const url = "https://api.github.com/repos/google/fonts/commits?per_page=30";
  const headers = {};
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  stats.requestCount += 1;
  const res = await fetchTextSafe(url, headers);
  if (res.status === 429) {
    stats.http429Count += 1;
    return;
  }
  if (!res.ok || !res.text) return;

  try {
    const commits = JSON.parse(res.text);
    if (!Array.isArray(commits)) return;
    for (const c of commits) {
      const msg = String(c?.commit?.message || "").split("\n")[0].trim();
      const dt = c?.commit?.author?.date || new Date().toISOString();
      // Common google/fonts commit formats: "Add Foo Sans", "Update Bar Serif v2.0", "Foo Display: Version 1.001"
      let cand = "";
      const mAdd = msg.match(/^(?:Add|Added|New|Update|Updated|Upgrade)\s+([A-Z][A-Za-z0-9\s-]{2,34}?)(?:\s+(?:v\d|version|\d+\.\d+|font|family|variable|static|:|-|\(|\[|$))/i);
      const mColon = msg.match(/^([A-Z][A-Za-z0-9\s-]{2,30})\s*:\s*(?:Version|v\d|Initial|Update|Add)/i);
      if (mAdd) cand = mAdd[1].trim();
      else if (mColon) cand = mColon[1].trim();

      if (cand && cand.length >= 3 && !/^(Merge|Revert|Fix|Bump|Chore|Metadata|Axis|Tools|Registry|Tags|Build)/i.test(cand)) {
        const isAr = /arabic|kufi|naskh|ruqaa|amiri|cairo|beiruti|zain|fustat|alexandria|marhey/i.test(cand);
        upsertEntry(map, {
          name: cand,
          isArabic: isAr,
          popularitySignal: 0.50,
          trendingSignal: 0.85,
          releaseYear: new Date(dt).getUTCFullYear() || new Date().getUTCFullYear(),
        }, {
          source: "github_google_fonts",
          listTag: "google_fonts_recent",
          githubRecent: true,
          date: dt,
        });
        stats.githubFamiliesFound += 1;
      }
    }
  } catch {
    // Ignore parse error cleanly
  }
}

async function collectInstagramEditorial({ force = false, cacheMaxAgeHours = 24 } = {}) {
  if (!force && fs.existsSync(CACHE_PATH)) {
    try {
      const stat = fs.statSync(CACHE_PATH);
      const ageHours = (Date.now() - stat.mtimeMs) / 3600000;
      if (ageHours < cacheMaxAgeHours) {
        const cached = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
        if (cached && Array.isArray(cached.entries) && cached.entries.length > 0) {
          return { ...cached, status: "cached" };
        }
      }
    } catch {}
  }

  const seeds = loadSeeds();
  const map = new Map();
  const stats = {
    requestCount: 0,
    http429Count: 0,
    instagramStatus: "skipped",
    rssFeedsOk: 0,
    githubFamiliesFound: 0,
  };

  // 1. Seed editorial & poster ecosystem baseline
  for (const tf of seeds.typefaces || []) {
    upsertEntry(map, tf, {
      source: "editorial_seeds",
      listTag: tf.isArabic ? "editorial_arabic_curated" : "editorial_poster_curated",
    });
  }

  // 2. Opt-in Instagram Graph API business_discovery (0 errors when credentials unset)
  await collectOptInInstagram(seeds, map, stats);

  // 3. Zero-auth live editorial feeds & Google Fonts GitHub recent commits
  await collectEditorialRss(seeds, map, stats);
  await collectGoogleFontsRecentGithub(map, stats);

  const entries = [...map.values()];
  const payload = {
    status: "ok",
    fetchedAt: new Date().toISOString(),
    requestCount: stats.requestCount,
    http429Count: stats.http429Count,
    instagramStatus: stats.instagramStatus,
    igBusinessDiscovery: stats.igBusinessDiscovery || "skipped",
    igHashtagEdgesOk: stats.igHashtagEdgesOk || 0,
    igPostsScanned: stats.igPostsScanned || 0,
    igMatchedFonts: stats.igMatchedFonts || 0,
    igMatchedList: stats.igMatchedList || [],
    rssFeedsOk: stats.rssFeedsOk,
    githubFamiliesFound: stats.githubFamiliesFound,
    entries,
  };

  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
  const tmpPath = `${CACHE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmpPath, CACHE_PATH);

  return payload;
}

if (require.main === module) {
  const force = process.argv.includes("--force");
  collectInstagramEditorial({ force })
    .then((res) => {
      console.log(
        `[collect_instagram_editorial] status=${res.status} entries=${res.entries.length} ig=${res.instagramStatus} rssOk=${res.rssFeedsOk} ghFound=${res.githubFamiliesFound} reqs=${res.requestCount} 429s=${res.http429Count}`
      );
    })
    .catch((err) => {
      console.error("[collect_instagram_editorial] Error:", err?.message || err);
      process.exit(1);
    });
}

module.exports = { collectInstagramEditorial, CACHE_PATH };
