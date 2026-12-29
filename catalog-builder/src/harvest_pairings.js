"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const SNAPSHOTS_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOTS_DIR, "catalog_master.json.gz");
const HARVEST_DIR = process.env.KHOTOTI_HARVEST_DIR || path.join(os.tmpdir(), "khototi_v9_harvest");

const FIU_CACHE = path.join(HARVEST_DIR, "fiu_edges.jsonl");
const TW_CACHE = path.join(HARVEST_DIR, "typewolf_edges.jsonl");
const FS_CACHE = path.join(HARVEST_DIR, "fontshare_edges.json");
const FT_CACHE = path.join(HARVEST_DIR, "fonttrio_edges.json");
const CURATED_CACHE = path.join(HARVEST_DIR, "curated_bilingual.json");

const UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const BROKEN_RE =
    /\b(bundle|various|companies|products|megapack|superpack|pack\s*\d|fonts?\s+for\s+|collection\s*\d|complete\s+pack|archive)\b/i;

function parseArgs(argv) {
    const opts = {
        skipFiu: false,
        skipTypewolf: false,
        skipFontshare: false,
        skipFonttrio: false,
        force: false,
        fiuLimit: 350,
        twLimit: 180,
    };
    for (const a of argv.slice(2)) {
        if (a === "--skip-fiu") opts.skipFiu = true;
        else if (a === "--skip-typewolf") opts.skipTypewolf = true;
        else if (a === "--skip-fontshare") opts.skipFontshare = true;
        else if (a === "--skip-fonttrio") opts.skipFonttrio = true;
        else if (a === "--force") opts.force = true;
        else if (a.startsWith("--fiu-limit=")) opts.fiuLimit = Math.max(10, Number(a.split("=")[1]) || 350);
        else if (a.startsWith("--tw-limit=")) opts.twLimit = Math.max(10, Number(a.split("=")[1]) || 180);
    }
    return opts;
}

function isArabic(f) {
    if (!f) return false;
    const scripts = Array.isArray(f.scripts) ? f.scripts : [];
    if (scripts.some((s) => /arab/i.test(String(s || "")))) return true;
    if (Array.isArray(f.arabicStyles) && f.arabicStyles.length > 0) return true;
    return false;
}

function isExcludedFont(f) {
    if (!f) return true;
    if (f.isBrokenOrSymbol) return true;
    const name = String(f.family || "").trim();
    if (!name || name.length > 42 || /:\s*$/.test(name)) return true;
    if (BROKEN_RE.test(name)) return true;
    const rawCats = Array.isArray(f.categories) ? f.categories : [];
    if (rawCats.some((c) => /symbol|icon|dingbat|emoji|ornament/i.test(String(c || "")))) return true;
    return false;
}

function normKey(s) {
    return String(s || "")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/&/g, " and ")
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
        .trim();
}

function slugKey(s) {
    return String(s || "")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function compactKey(s) {
    return normKey(s).replace(/\s+/g, "");
}

function buildLookup(fonts) {
    const byId = new Map();
    const byExact = new Map();
    const bySlug = new Map();
    const byCompact = new Map();

    const better = (cand, cur) => {
        if (!cur) return true;
        const cPop = Number(cand.popularity?.score || 0);
        const curPop = Number(cur.popularity?.score || 0);
        if (cPop !== curPop) return cPop > curPop;
        const cPrev = cand.previewWoff2 ? 1 : 0;
        const curPrev = cur.previewWoff2 ? 1 : 0;
        if (cPrev !== curPrev) return cPrev > curPrev;
        return Number(cand.stylesCount || 0) > Number(cur.stylesCount || 0);
    };

    const put = (map, key, f) => {
        if (!key) return;
        const cur = map.get(key);
        if (better(f, cur)) map.set(key, f);
    };

    for (const f of fonts) {
        if (!f || !f.canonicalId) continue;
        byId.set(f.canonicalId, f);
        if (isExcludedFont(f)) continue;

        put(byExact, normKey(f.family), f);
        put(bySlug, slugKey(f.slug || f.family), f);
        put(bySlug, slugKey(f.canonicalId), f);
        put(byCompact, compactKey(f.family), f);
    }

    const resolve = (nameOrSlug) => {
        if (!nameOrSlug) return null;
        const raw = String(nameOrSlug).trim();
        if (!raw) return null;

        const direct = byId.get(raw);
        if (direct && !isExcludedFont(direct)) return direct.canonicalId;

        const sl = slugKey(raw);
        if (bySlug.has(sl)) return bySlug.get(sl).canonicalId;

        const nk = normKey(raw);
        if (byExact.has(nk)) return byExact.get(nk).canonicalId;

        const ck = compactKey(raw);
        if (byCompact.has(ck)) return byCompact.get(ck).canonicalId;

        // Secondary: strip common foundry/version prefixes on slugs (e.g. itc-, ll-, gt-, mt-, bt-, atf-)
        const stripped = sl.replace(/^(itc|ll|gt|atf|mt|bt|ef|lt|urw|ff|adobe|monotype|linotype)-+/, "");
        if (stripped && stripped !== sl) {
            if (bySlug.has(stripped)) return bySlug.get(stripped).canonicalId;
            const snk = normKey(stripped);
            if (byExact.has(snk)) return byExact.get(snk).canonicalId;
        }
        return null;
    };

    return { byId, resolve };
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function decodeHtml(s) {
    return String(s || "")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&nbsp;/g, " ")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
        .trim();
}

async function fetchWithRetry(url, { timeoutMs = 15000, accept = "text/html,application/json;q=0.9,*/*;q=0.8" } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const res = await fetch(url, {
                headers: {
                    "User-Agent": UA,
                    Accept: accept,
                    "Accept-Language": "en-US,en;q=0.9",
                },
                redirect: "follow",
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (res.status === 429 || res.status >= 500) {
                if (attempt === 0) {
                    await sleep(900 + Math.random() * 700);
                    continue;
                }
            }
            const text = await res.text();
            return { ok: res.ok, status: res.status, text, url: res.url };
        } catch (err) {
            lastErr = err;
            if (attempt === 0) {
                await sleep(700 + Math.random() * 500);
                continue;
            }
        }
    }
    return { ok: false, status: 0, text: "", error: lastErr ? lastErr.message : "network_error", url };
}

function loadJsonlCache(filePath, keyField) {
    const map = new Map();
    if (!fs.existsSync(filePath)) return map;
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const line of lines) {
        if (!line.trim()) continue;
        try {
            const obj = JSON.parse(line);
            if (obj && obj[keyField]) map.set(String(obj[keyField]), obj);
        } catch {}
    }
    return map;
}

function appendJsonl(filePath, obj) {
    fs.appendFileSync(filePath, JSON.stringify(obj) + "\n", "utf8");
}

function makePool(items, concurrency, delayMs, jitterMs, workerFn) {
    let idx = 0;
    let aborted = false;
    const abort = () => {
        aborted = true;
    };
    const runners = [];
    for (let w = 0; w < concurrency; w++) {
        runners.push(
            (async () => {
                while (!aborted) {
                    const i = idx++;
                    if (i >= items.length) break;
                    await workerFn(items[i], i, abort);
                    if (!aborted && idx < items.length) {
                        await sleep(delayMs + Math.floor(Math.random() * jitterMs));
                    }
                }
            })()
        );
    }
    return Promise.all(runners);
}

// =========================================================================
// Source 1: FontsInUse real-world co-usage & related typefaces
// =========================================================================
function parseFiuHtml(html, sourceFont, resolve) {
    const marker = html.indexOf("These are the most common typefaces");
    const footer = html.indexOf("<footer");
    const main = marker >= 0 ? html.slice(marker + 40, footer > marker ? footer : undefined) : html;

    // Guard against known homonym mismatches (e.g. Susan Kare's 1984 Cairo bitmap font)
    const plainHead = main
        .slice(0, 2200)
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ");
    const srcIsAr = isArabic(sourceFont);
    if (srcIsAr && /susan kare|bitmap font|dogcow|included with the mac in 1984/i.test(plainHead)) {
        return { skippedReason: "homonym_bitmap_mismatch", related: [], coUses: [], groupPairs: [] };
    }

    // 1. Related Typefaces section
    const related = [];
    const seenRel = new Set();
    const relMatch = main.match(/Related Typefaces<\/h\d>\s*<ul[\s\S]*?<\/ul>/i);
    if (relMatch) {
        const re = /href="\/typefaces\/\d+\/([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        let m;
        while ((m = re.exec(relMatch[0])) !== null) {
            const slug = m[1];
            const name = decodeHtml(m[2].replace(/<[^>]+>/g, ""));
            if (!slug || seenRel.has(slug)) continue;
            seenRel.add(slug);
            const targetCid = resolve(slug) || resolve(name);
            if (targetCid && targetCid === sourceFont.canonicalId) continue;
            related.push({ slug, name, targetCid: targetCid || null });
        }
    }

    // 2. Co-occurring typefaces inside each real-world use card (<ul class="fiu-sampleList">)
    const coUseCounts = new Map();
    const groupPairCounts = new Map();
    const cardRe = /<ul class="fiu-sampleList"[\s\S]*?<\/ul>/gi;
    let cardMatch;
    while ((cardMatch = cardRe.exec(main)) !== null) {
        const block = cardMatch[0];
        const items = [];
        const seenInCard = new Set();
        const itemRe = /href="\/typefaces\/\d+\/([a-z0-9-]+)"[^>]*>[\s\S]*?(?:alt|title)="([^"]+)"/gi;
        let im;
        while ((im = itemRe.exec(block)) !== null) {
            const slug = im[1];
            const name = decodeHtml(im[2]);
            if (!slug || seenInCard.has(slug)) continue;
            seenInCard.add(slug);
            const targetCid = resolve(slug) || resolve(name);
            items.push({ slug, name, targetCid: targetCid || null });
        }
        if (items.length < 2) continue;

        for (const it of items) {
            if (it.targetCid === sourceFont.canonicalId) continue;
            if (slugKey(it.slug) === slugKey(sourceFont.slug || sourceFont.family)) continue;
            const prev = coUseCounts.get(it.slug) || { slug: it.slug, name: it.name, targetCid: it.targetCid, count: 0 };
            prev.count += 1;
            coUseCounts.set(it.slug, prev);
        }

        // Pairwise co-usage inside the same design (resolved pairs only, capped per card to keep signal clean)
        const resolvedItems = items.filter((x) => x.targetCid).slice(0, 8);
        for (let i = 0; i < resolvedItems.length; i++) {
            for (let j = i + 1; j < resolvedItems.length; j++) {
                const a = resolvedItems[i].targetCid;
                const b = resolvedItems[j].targetCid;
                if (!a || !b || a === b) continue;
                const pairKey = a < b ? `${a}|${b}` : `${b}|${a}`;
                groupPairCounts.set(pairKey, (groupPairCounts.get(pairKey) || 0) + 1);
            }
        }
    }

    const coUses = [...coUseCounts.values()].sort((a, b) => b.count - a.count).slice(0, 80);
    const groupPairs = [...groupPairCounts.entries()]
        .map(([k, count]) => {
            const [a, b] = k.split("|");
            return { a, b, count };
        })
        .sort((x, y) => y.count - x.count)
        .slice(0, 120);

    return { skippedReason: null, related, coUses, groupPairs };
}

async function harvestFontsInUse(fonts, resolve, opts) {
    console.log("\n[1/5] FontsInUse real-world co-usage harvester...");
    const cache = opts.force ? new Map() : loadJsonlCache(FIU_CACHE, "url");
    if (opts.force && fs.existsSync(FIU_CACHE)) fs.unlinkSync(FIU_CACHE);

    const candidates = fonts
        .filter((f) => f && f.fontsInUseUrl && !isExcludedFont(f) && /^https?:\/\/(www\.)?fontsinuse\.com\/typefaces\/\d+\//i.test(f.fontsInUseUrl))
        .sort((a, b) => {
            const sa = (Number(a.fontsInUseCount) || 0) * 10 + (Number(a.popularity?.score) || 0) + (isArabic(a) ? 25 : 0);
            const sb = (Number(b.fontsInUseCount) || 0) * 10 + (Number(b.popularity?.score) || 0) + (isArabic(b) ? 25 : 0);
            return sb - sa;
        });

    // Deduplicate by normalized URL while picking top fiuLimit
    const seenUrls = new Set();
    const targets = [];
    for (const f of candidates) {
        const u = f.fontsInUseUrl.replace(/\?.*$/, "").replace(/#.*$/, "");
        if (seenUrls.has(u)) continue;
        seenUrls.add(u);
        targets.push({ font: f, url: u });
        if (targets.length >= opts.fiuLimit) break;
    }

    const todo = targets.filter((t) => !cache.has(t.url));
    console.log(`  Selected ${targets.length} URLs (${cache.size} already cached, ${todo.length} to fetch)`);

    let done = 0;
    let okCount = 0;
    let errCount = 0;
    let totalCoUses = 0;
    let totalRelated = 0;
    let abortedEarly = false;

    await makePool(todo, 3, 350, 220, async (t, _i, abort) => {
        const res = await fetchWithRetry(t.url);
        done++;
        if (!res.ok) {
            if (res.status !== 404) errCount++;
            appendJsonl(FIU_CACHE, {
                url: t.url,
                sourceCid: t.font.canonicalId,
                sourceFamily: t.font.family,
                status: res.status,
                error: res.error || `http_${res.status}`,
                related: [],
                coUses: [],
                groupPairs: [],
                fetchedAt: new Date().toISOString(),
            });
        } else {
            okCount++;
            const parsed = parseFiuHtml(res.text, t.font, resolve);
            totalCoUses += parsed.coUses.length;
            totalRelated += parsed.related.length;
            appendJsonl(FIU_CACHE, {
                url: t.url,
                sourceCid: t.font.canonicalId,
                sourceFamily: t.font.family,
                status: res.status,
                skippedReason: parsed.skippedReason,
                related: parsed.related,
                coUses: parsed.coUses,
                groupPairs: parsed.groupPairs,
                fetchedAt: new Date().toISOString(),
            });
        }

        if (done % 25 === 0 || done === todo.length) {
            const errRate = done > 0 ? Math.round((errCount / done) * 100) : 0;
            console.log(`  FIU progress: ${done}/${todo.length} | ok=${okCount} err=${errCount} (${errRate}%) | coUses=${totalCoUses} related=${totalRelated}`);
        }
        if (done >= 20 && errCount / done > 0.35) {
            console.warn(`  [WARN] FIU error rate > 35% (${errCount}/${done}). Aborting source early cleanly.`);
            abortedEarly = true;
            abort();
        }
    });

    const finalCache = loadJsonlCache(FIU_CACHE, "url");
    let resolvedCo = 0;
    let resolvedRel = 0;
    let totalCardsPairs = 0;
    for (const rec of finalCache.values()) {
        for (const c of rec.coUses || []) if (c.targetCid) resolvedCo++;
        for (const r of rec.related || []) if (r.targetCid) resolvedRel++;
        totalCardsPairs += (rec.groupPairs || []).length;
    }
    console.log(
        `  FIU complete: cached=${finalCache.size}, resolvedCoUses=${resolvedCo}, resolvedRelated=${resolvedRel}, pairwiseEdges=${totalCardsPairs}${abortedEarly ? " (aborted early)" : ""}`
    );
}

// =========================================================================
// Source 2: Typewolf curated pairings & similar fonts
// =========================================================================
const TYPEWOLF_SEED_SLUGS = [
    "inter", "helvetica", "helvetica-neue", "futura", "garamond", "adobe-garamond", "eb-garamond",
    "baskerville", "libre-baskerville", "bodoni", "caslon", "didot", "frutiger", "gill-sans",
    "gotham", "avenir", "avenir-next", "proxima-nova", "din", "univers", "akzidenz-grotesk",
    "trade-gothic", "franklin-gothic", "news-gothic", "minion", "myriad", "optima", "palatino",
    "sabon", "times-new-roman", "georgia", "verdana", "roboto", "open-sans", "lato", "montserrat",
    "poppins", "raleway", "nunito", "nunito-sans", "work-sans", "dm-sans", "dm-serif-display",
    "space-grotesk", "space-mono", "ibm-plex-sans", "ibm-plex-serif", "ibm-plex-mono",
    "source-sans-pro", "source-serif-pro", "source-code-pro", "playfair-display", "merriweather",
    "lora", "cormorant-garamond", "crimson-text", "crimson-pro", "fraunces", "bitter", "manrope",
    "plus-jakarta-sans", "outfit", "figtree", "barlow", "rubik", "archivo", "oswald", "bebas-neue",
    "karla", "jost", "syne", "epilogue", "sora", "urbanist", "red-hat-display", "lexend",
    "alegreya", "pt-serif", "pt-sans", "vollkorn", "spectral", "newsreader", "literata", "cardo",
    "domine", "arvo", "zilla-slab", "roboto-slab", "inconsolata", "fira-code", "jetbrains-mono",
    "circular", "apercu", "graphik", "suisse-intl", "sohne", "gt-america", "gt-walsheim",
    "gt-super", "canela", "reckless", "migra", "editorial-new", "pp-neue-montreal", "satoshi",
    "clash-display", "general-sans", "switzer", "cabinet-grotesk", "maison-neue", "aktiv-grotesk",
    "acumin", "brandon-grotesque", "brown", "calibre", "founders-grotesk", "tisa", "freight-text",
    "freight-display", "museo-sans", "azo-sans", "neuzeit", "avant-garde", "century-gothic",
    "copperplate", "rockwell", "clarendon", "cooper-black", "impact", "abel", "anton", "asap",
    "assistant", "cabin", "catamaran", "comfortaa", "cormorant", "dosis", "exo", "exo-2",
    "fira-sans", "heebo", "hind", "josefin-sans", "josefin-slab", "kanit", "mulish", "noto-sans",
    "noto-serif", "overpass", "oxygen", "pacifico", "quicksand", "rajdhani", "righteous", "signika",
    "titillium-web", "ubuntu", "varela-round", "yanone-kaffeesatz", "geist", "instrument-serif",
    "instrument-sans", "bricolage-grotesque", "albert-sans", "schibsted-grotesk", "be-vietnam-pro",
];

function extractUlLinksAfterHeading(bodyHtml, headingText, resolve, sourceCid) {
    const escaped = headingText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`<h[2-4][^>]*>\\s*${escaped}[\\s\\S]*?<\\/h[2-4]>\\s*<ul[^>]*>([\\s\\S]*?)<\\/ul>`, "i");
    const m = bodyHtml.match(re);
    if (!m) return [];
    const out = [];
    const seen = new Set();
    const aRe = /href="(?:https?:\/\/www\.typewolf\.com)?\/([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRe.exec(m[1])) !== null) {
        const slug = am[1];
        const name = decodeHtml(am[2].replace(/<[^>]+>/g, ""));
        if (!slug || /^(go|guides|recommendations|lookbooks|checklist|free-fonts|adobe-fonts|google-fonts|site-of-the-day|blog|feed)$/i.test(slug)) {
            continue;
        }
        if (seen.has(slug)) continue;
        seen.add(slug);
        const targetCid = resolve(slug) || resolve(name);
        if (targetCid && targetCid === sourceCid) continue;
        out.push({ slug, name, targetCid: targetCid || null });
    }
    return out;
}

function parseTypewolfHtml(html, srcSlug, sourceCid, resolve) {
    const bodyIdx = html.indexOf("<body");
    const body = bodyIdx >= 0 ? html.slice(bodyIdx) : html;

    const suggested = extractUlLinksAfterHeading(body, "Suggested Font Pairing", resolve, sourceCid);
    const similar = extractUlLinksAfterHeading(body, "Similar Fonts", resolve, sourceCid);

    // Site-of-the-day showcase cards: <span class="item-tags"><a href="/foo">Foo</a>, <a href="/bar">Bar</a></span>
    const siteCounts = new Map();
    const groupPairCounts = new Map();
    const tagsRe = /<span class="item-tags">([\s\S]*?)<\/span>/gi;
    let tm;
    while ((tm = tagsRe.exec(body)) !== null) {
        const seg = tm[1];
        const links = [];
        const seenInCard = new Set();
        const aRe = /href="(?:https?:\/\/www\.typewolf\.com)?\/([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        let am;
        while ((am = aRe.exec(seg)) !== null) {
            const slug = am[1];
            const name = decodeHtml(am[2].replace(/<[^>]+>/g, ""));
            if (!slug || seenInCard.has(slug)) continue;
            seenInCard.add(slug);
            const targetCid = resolve(slug) || resolve(name);
            links.push({ slug, name, targetCid: targetCid || null });
        }
        if (links.length < 2) continue;

        for (const it of links) {
            if (it.slug === srcSlug || (sourceCid && it.targetCid === sourceCid)) continue;
            const prev = siteCounts.get(it.slug) || { slug: it.slug, name: it.name, targetCid: it.targetCid, count: 0 };
            prev.count += 1;
            siteCounts.set(it.slug, prev);
        }

        const resolvedLinks = links.filter((x) => x.targetCid).slice(0, 6);
        for (let i = 0; i < resolvedLinks.length; i++) {
            for (let j = i + 1; j < resolvedLinks.length; j++) {
                const a = resolvedLinks[i].targetCid;
                const b = resolvedLinks[j].targetCid;
                if (!a || !b || a === b) continue;
                const pk = a < b ? `${a}|${b}` : `${b}|${a}`;
                groupPairCounts.set(pk, (groupPairCounts.get(pk) || 0) + 1);
            }
        }
    }

    const sitePairings = [...siteCounts.values()].sort((a, b) => b.count - a.count).slice(0, 50);
    const groupPairs = [...groupPairCounts.entries()]
        .map(([k, count]) => {
            const [a, b] = k.split("|");
            return { a, b, count };
        })
        .sort((x, y) => y.count - x.count)
        .slice(0, 80);

    return { suggested, similar, sitePairings, groupPairs };
}

async function harvestTypewolf(fonts, resolve, opts) {
    console.log("\n[2/5] Typewolf curated pairings & similar fonts harvester...");
    const cache = opts.force ? new Map() : loadJsonlCache(TW_CACHE, "slug");
    if (opts.force && fs.existsSync(TW_CACHE)) fs.unlinkSync(TW_CACHE);

    const slugSet = new Set();
    const slugs = [];
    for (const s of TYPEWOLF_SEED_SLUGS) {
        if (!slugSet.has(s)) {
            slugSet.add(s);
            slugs.push(s);
        }
    }

    const topLatin = fonts
        .filter((f) => !isArabic(f) && !isExcludedFont(f))
        .sort((a, b) => Number(b.popularity?.score || 0) - Number(a.popularity?.score || 0));
    for (const f of topLatin) {
        if (slugs.length >= opts.twLimit) break;
        const sl = slugKey(f.slug || f.family);
        if (sl && !slugSet.has(sl)) {
            slugSet.add(sl);
            slugs.push(sl);
        }
    }

    const targets = slugs.slice(0, opts.twLimit);
    const todo = targets.filter((s) => !cache.has(s));
    console.log(`  Selected ${targets.length} slugs (${cache.size} already cached, ${todo.length} to fetch)`);

    let done = 0;
    let okCount = 0;
    let notFound = 0;
    let errCount = 0;
    let abortedEarly = false;

    await makePool(todo, 3, 300, 180, async (slug, _i, abort) => {
        const sourceCid = resolve(slug);
        const res = await fetchWithRetry(`https://www.typewolf.com/${slug}`);
        done++;
        if (res.status === 404) {
            notFound++;
            appendJsonl(TW_CACHE, {
                slug,
                sourceCid: sourceCid || null,
                status: 404,
                suggested: [],
                similar: [],
                sitePairings: [],
                groupPairs: [],
                fetchedAt: new Date().toISOString(),
            });
        } else if (!res.ok) {
            errCount++;
            appendJsonl(TW_CACHE, {
                slug,
                sourceCid: sourceCid || null,
                status: res.status,
                error: res.error || `http_${res.status}`,
                suggested: [],
                similar: [],
                sitePairings: [],
                groupPairs: [],
                fetchedAt: new Date().toISOString(),
            });
        } else {
            okCount++;
            const parsed = parseTypewolfHtml(res.text, slug, sourceCid, resolve);
            appendJsonl(TW_CACHE, {
                slug,
                sourceCid: sourceCid || null,
                status: res.status,
                suggested: parsed.suggested,
                similar: parsed.similar,
                sitePairings: parsed.sitePairings,
                groupPairs: parsed.groupPairs,
                fetchedAt: new Date().toISOString(),
            });
        }

        if (done % 25 === 0 || done === todo.length) {
            const netErrRate = done > 0 ? Math.round((errCount / done) * 100) : 0;
            console.log(`  Typewolf progress: ${done}/${todo.length} | ok=${okCount} 404=${notFound} err=${errCount} (${netErrRate}%)`);
        }
        if (done >= 20 && errCount / done > 0.35) {
            console.warn(`  [WARN] Typewolf error rate > 35% (${errCount}/${done}). Aborting source early cleanly.`);
            abortedEarly = true;
            abort();
        }
    });

    const finalCache = loadJsonlCache(TW_CACHE, "slug");
    let pagesOk = 0, nSug = 0, nSim = 0, nSite = 0;
    for (const rec of finalCache.values()) {
        if (rec.status === 200) pagesOk++;
        nSug += (rec.suggested || []).filter((x) => x.targetCid).length;
        nSim += (rec.similar || []).filter((x) => x.targetCid).length;
        nSite += (rec.sitePairings || []).filter((x) => x.targetCid).length;
    }
    console.log(
        `  Typewolf complete: pagesOk=${pagesOk}/${finalCache.size}, resolvedSuggested=${nSug}, resolvedSimilar=${nSim}, resolvedSitePairings=${nSite}${abortedEarly ? " (aborted early)" : ""}`
    );
}

// =========================================================================
// Source 3: Fontshare API related_families
// =========================================================================
async function harvestFontshare(resolve, opts) {
    console.log("\n[3/5] Fontshare API harvester...");
    if (!opts.force && fs.existsSync(FS_CACHE)) {
        const cached = JSON.parse(fs.readFileSync(FS_CACHE, "utf8"));
        console.log(`  Using cached Fontshare file: families=${cached.totalFamilies}, edges=${(cached.edges || []).length}`);
        return;
    }

    const res = await fetchWithRetry("https://api.fontshare.com/v2/fonts?limit=120", { accept: "application/json" });
    if (!res.ok) {
        console.warn(`  [WARN] Fontshare API returned status=${res.status} (${res.error || "failed"})`);
        fs.writeFileSync(
            FS_CACHE,
            JSON.stringify({ fetchedAt: new Date().toISOString(), status: res.status, totalFamilies: 0, edges: [] }, null, 2),
            "utf8"
        );
        return;
    }

    let data = {};
    try {
        data = JSON.parse(res.text);
    } catch (e) {
        console.warn("  [WARN] Fontshare JSON parse error:", e.message);
        return;
    }
    const list = Array.isArray(data.fonts) ? data.fonts : [];
    const edges = [];
    for (const fam of list) {
        const srcName = fam.name || fam.slug;
        const srcSlug = fam.slug || slugKey(srcName);
        const srcCid = resolve(srcSlug) || resolve(srcName);
        const rel = fam.related_families;
        if (!rel) continue;
        const relItems = Array.isArray(rel) ? rel : typeof rel === "object" ? Object.values(rel) : [];
        for (const r of relItems) {
            const rName = typeof r === "string" ? r : r?.name || r?.slug || "";
            const rSlug = typeof r === "string" ? slugKey(r) : r?.slug || slugKey(rName);
            if (!rName && !rSlug) continue;
            const tgtCid = resolve(rSlug) || resolve(rName);
            if (srcCid && tgtCid && srcCid === tgtCid) continue;
            edges.push({
                sourceSlug: srcSlug,
                sourceName: srcName,
                sourceCid: srcCid || null,
                targetSlug: rSlug,
                targetName: rName,
                targetCid: tgtCid || null,
            });
        }
    }

    const out = {
        fetchedAt: new Date().toISOString(),
        status: res.status,
        totalFamilies: list.length,
        countTotal: data.count_total || list.length,
        relatedNonNull: list.filter((f) => f.related_families && (Array.isArray(f.related_families) ? f.related_families.length > 0 : Object.keys(f.related_families).length > 0)).length,
        edges,
    };
    fs.writeFileSync(FS_CACHE, JSON.stringify(out, null, 2), "utf8");
    console.log(`  Fontshare complete: families=${out.totalFamilies}, relatedNonNull=${out.relatedNonNull}, edges=${edges.length}`);
}

// =========================================================================
// Source 4: GitHub kapishdima/fonttrio
// =========================================================================
function parseFonttrioPairingTitle(entry) {
    const title = String(entry.title || "");
    const parts = title.split(/\s*[—–]\s*/);
    const combo = parts.length > 1 ? parts.slice(1).join(" ") : title;
    const names = combo
        .split(/\s*\+\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
    return names;
}

async function harvestFonttrio(resolve, opts) {
    console.log("\n[4/5] GitHub kapishdima/fonttrio harvester...");
    if (!opts.force && fs.existsSync(FT_CACHE)) {
        const cached = JSON.parse(fs.readFileSync(FT_CACHE, "utf8"));
        console.log(`  Using cached Fonttrio file: pairings=${(cached.pairings || []).length}, resolvedEdges=${(cached.edges || []).length}`);
        return;
    }

    let pairingsRaw = [];
    const res = await fetchWithRetry("https://raw.githubusercontent.com/kapishdima/fonttrio/main/registry.json", {
        accept: "application/json",
        timeoutMs: 20000,
    });

    if (res.ok) {
        try {
            const j = JSON.parse(res.text);
            pairingsRaw = Array.isArray(j.pairings) ? j.pairings : [];
        } catch (e) {
            console.warn("  [WARN] Fonttrio registry.json parse failed:", e.message);
        }
    }

    // Fallback: list registry/ via GitHub API if registry.json returned empty or failed
    if (pairingsRaw.length === 0) {
        console.log("  Trying fallback GitHub API listing for kapishdima/fonttrio/registry...");
        const apiRes = await fetchWithRetry("https://api.github.com/repos/kapishdima/fonttrio/contents/registry", {
            accept: "application/vnd.github+json",
        });
        if (apiRes.ok) {
            try {
                const items = JSON.parse(apiRes.text);
                if (Array.isArray(items)) {
                    for (const it of items) {
                        if (it && it.name && it.name.endsWith(".json")) {
                            pairingsRaw.push({ name: it.name.replace(/\.json$/, ""), title: it.name.replace(/\.json$/, "").replace(/-/g, " ") });
                        }
                    }
                }
            } catch {}
        }
    }

    const pairings = [];
    const edges = [];
    for (const entry of pairingsRaw) {
        const names = parseFonttrioPairingTitle(entry);
        if (names.length < 2) continue;
        const heading = names[0];
        const body = names[1];
        const mono = names[2] || null;
        const hCid = resolve(heading);
        const bCid = resolve(body);
        const mCid = mono ? resolve(mono) : null;

        pairings.push({
            name: entry.name || "",
            title: entry.title || "",
            description: entry.description || "",
            categories: entry.categories || [],
            mood: entry.mood || [],
            useCase: entry.useCase || [],
            heading,
            headingCid: hCid || null,
            body,
            bodyCid: bCid || null,
            mono,
            monoCid: mCid || null,
        });

        if (hCid && bCid && hCid !== bCid) {
            edges.push({ a: hCid, b: bCid, kind: "heading_body", pairing: entry.name || "" });
        }
        if (hCid && mCid && hCid !== mCid) {
            edges.push({ a: hCid, b: mCid, kind: "heading_mono", pairing: entry.name || "" });
        }
        if (bCid && mCid && bCid !== mCid) {
            edges.push({ a: bCid, b: mCid, kind: "body_mono", pairing: entry.name || "" });
        }
    }

    const out = {
        fetchedAt: new Date().toISOString(),
        totalRawPairings: pairingsRaw.length,
        pairings,
        edges,
    };
    fs.writeFileSync(FT_CACHE, JSON.stringify(out, null, 2), "utf8");
    console.log(`  Fonttrio complete: raw=${pairingsRaw.length}, parsed=${pairings.length}, resolvedEdges=${edges.length}`);
}

// =========================================================================
// Source 5: Curated Bilingual Arabic <-> Latin Superfamily & Editorial Table
// =========================================================================
const CURATED_BILINGUAL_RULES = [
    // --- Superfamilies & true cross-script siblings ---
    { latin: "IBM Plex Sans", arabic: "IBM Plex Sans Arabic", kind: "superfamily", score: 98, reason: "Matched bilingual superfamily" },
    { latin: "IBM Plex Serif", arabic: "IBM Plex Sans Arabic", kind: "superfamily", score: 96, reason: "Matched bilingual superfamily" },
    { latin: "Rubik", arabic: "Rubik", kind: "superfamily", score: 98, reason: "Matched bilingual superfamily" },
    { latin: "Noto Sans", arabic: "Noto Sans Arabic", kind: "superfamily", score: 98, reason: "Matched bilingual superfamily" },
    { latin: "Noto Serif", arabic: "Noto Naskh Arabic", kind: "superfamily", score: 97, reason: "Matched bilingual superfamily" },
    { latin: "Noto Sans", arabic: "Noto Kufi Arabic", kind: "superfamily", score: 95, reason: "Matched bilingual superfamily" },
    { latin: "Roboto", arabic: "Noto Sans Arabic", kind: "superfamily", score: 94, reason: "Harmonized Google Sans cross-script pair" },
    { latin: "Open Sans", arabic: "Noto Sans Arabic", kind: "superfamily", score: 94, reason: "Harmonized humanist UI cross-script pair" },

    // --- Modern UI & Product Sans ---
    { latin: "Inter", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 97, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Inter", arabic: "Vazirmatn", kind: "editorial", score: 96, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Inter", arabic: "Alexandria", kind: "editorial", score: 95, reason: "Matched x-height & tone across scripts" },
    { latin: "Inter", arabic: "Readex Pro", kind: "editorial", score: 95, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Inter", arabic: "Cairo", kind: "editorial", score: 93, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Inter", arabic: "Mada", kind: "editorial", score: 92, reason: "Matched x-height & tone across scripts" },
    { latin: "Inter", arabic: "Tajawal", kind: "editorial", score: 91, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Inter", arabic: "Almarai", kind: "editorial", score: 91, reason: "Matched x-height & tone across scripts" },

    { latin: "Geist", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 97, reason: "Curated modern UI bilingual pairing" },
    { latin: "Geist", arabic: "Vazirmatn", kind: "editorial", score: 96, reason: "Curated modern UI bilingual pairing" },
    { latin: "Geist", arabic: "Alexandria", kind: "editorial", score: 95, reason: "Matched geometric neutrality across scripts" },
    { latin: "Geist", arabic: "Readex Pro", kind: "editorial", score: 94, reason: "Curated modern UI bilingual pairing" },
    { latin: "Geist", arabic: "Noto Sans Arabic", kind: "editorial", score: 92, reason: "Matched x-height & tone across scripts" },

    { latin: "IBM Plex Sans", arabic: "Vazirmatn", kind: "editorial", score: 94, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "IBM Plex Sans", arabic: "Readex Pro", kind: "editorial", score: 93, reason: "Matched x-height & tone across scripts" },
    { latin: "IBM Plex Sans", arabic: "Noto Kufi Arabic", kind: "editorial", score: 92, reason: "Curated technical bilingual pairing" },
    { latin: "IBM Plex Sans", arabic: "Cairo", kind: "editorial", score: 91, reason: "Curated Arabic ↔ Latin UI pairing" },

    { latin: "IBM Plex Serif", arabic: "Amiri", kind: "editorial", score: 94, reason: "Curated editorial bilingual pairing" },
    { latin: "IBM Plex Serif", arabic: "Noto Naskh Arabic", kind: "editorial", score: 94, reason: "Curated editorial bilingual pairing" },
    { latin: "IBM Plex Serif", arabic: "Scheherazade New", kind: "editorial", score: 91, reason: "Curated editorial bilingual pairing" },

    { latin: "Roboto", arabic: "Vazirmatn", kind: "editorial", score: 95, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Roboto", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 95, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Roboto", arabic: "Cairo", kind: "editorial", score: 94, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Roboto", arabic: "Tajawal", kind: "editorial", score: 93, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Roboto", arabic: "Almarai", kind: "editorial", score: 92, reason: "Matched x-height & tone across scripts" },
    { latin: "Roboto", arabic: "Mada", kind: "editorial", score: 92, reason: "Matched x-height & tone across scripts" },

    { latin: "Open Sans", arabic: "Cairo", kind: "editorial", score: 95, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Open Sans", arabic: "Tajawal", kind: "editorial", score: 94, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Open Sans", arabic: "Almarai", kind: "editorial", score: 94, reason: "Matched humanist warmth across scripts" },
    { latin: "Open Sans", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 93, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Open Sans", arabic: "Mada", kind: "editorial", score: 93, reason: "Matched x-height & tone across scripts" },
    { latin: "Open Sans", arabic: "Vazirmatn", kind: "editorial", score: 92, reason: "Curated Arabic ↔ Latin UI pairing" },

    { latin: "Work Sans", arabic: "Alexandria", kind: "editorial", score: 95, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Work Sans", arabic: "Vazirmatn", kind: "editorial", score: 94, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Work Sans", arabic: "Cairo", kind: "editorial", score: 94, reason: "Matched x-height & tone across scripts" },
    { latin: "Work Sans", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 93, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Work Sans", arabic: "Readex Pro", kind: "editorial", score: 92, reason: "Matched geometric rhythm across scripts" },

    { latin: "DM Sans", arabic: "Alexandria", kind: "editorial", score: 96, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "DM Sans", arabic: "Readex Pro", kind: "editorial", score: 95, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "DM Sans", arabic: "Cairo", kind: "editorial", score: 94, reason: "Matched x-height & tone across scripts" },
    { latin: "DM Sans", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 93, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "DM Sans", arabic: "Vazirmatn", kind: "editorial", score: 92, reason: "Curated Arabic ↔ Latin UI pairing" },

    { latin: "Plus Jakarta Sans", arabic: "Alexandria", kind: "editorial", score: 96, reason: "Curated modern brand bilingual pair" },
    { latin: "Plus Jakarta Sans", arabic: "Readex Pro", kind: "editorial", score: 95, reason: "Curated modern brand bilingual pair" },
    { latin: "Plus Jakarta Sans", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 94, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Plus Jakarta Sans", arabic: "Cairo", kind: "editorial", score: 94, reason: "Matched geometric warmth across scripts" },
    { latin: "Plus Jakarta Sans", arabic: "El Messiri", kind: "editorial", score: 90, reason: "Curated headline ↔ body bilingual pairing" },

    { latin: "Outfit", arabic: "Alexandria", kind: "editorial", score: 96, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "Outfit", arabic: "Readex Pro", kind: "editorial", score: 95, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "Outfit", arabic: "Cairo", kind: "editorial", score: 94, reason: "Matched rounded geometry across scripts" },
    { latin: "Outfit", arabic: "Kufam", kind: "editorial", score: 92, reason: "Curated geometric Kufi pairing" },
    { latin: "Outfit", arabic: "Rubik", kind: "editorial", score: 92, reason: "Matched geometric rhythm across scripts" },

    { latin: "Space Grotesk", arabic: "Kufam", kind: "editorial", score: 95, reason: "Curated neo-grotesk ↔ Kufi pair" },
    { latin: "Space Grotesk", arabic: "Alexandria", kind: "editorial", score: 95, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "Space Grotesk", arabic: "Noto Kufi Arabic", kind: "editorial", score: 94, reason: "Curated modern tech bilingual pair" },
    { latin: "Space Grotesk", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 94, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Space Grotesk", arabic: "Reem Kufi", kind: "editorial", score: 92, reason: "Curated headline ↔ body bilingual pairing" },
    { latin: "Space Grotesk", arabic: "Readex Pro", kind: "editorial", score: 92, reason: "Matched x-height & tone across scripts" },

    { latin: "Syne", arabic: "Kufam", kind: "display", score: 96, reason: "Curated avant-garde display pairing" },
    { latin: "Syne", arabic: "Reem Kufi", kind: "display", score: 95, reason: "Curated avant-garde display pairing" },
    { latin: "Syne", arabic: "Lalezar", kind: "display", score: 93, reason: "Curated bold display bilingual pairing" },
    { latin: "Syne", arabic: "Rakkas", kind: "display", score: 92, reason: "Curated expressive display pairing" },
    { latin: "Syne", arabic: "Alexandria", kind: "editorial", score: 91, reason: "Curated headline ↔ body bilingual pairing" },

    { latin: "Clash Display", arabic: "Kufam", kind: "display", score: 96, reason: "Curated contemporary display pairing" },
    { latin: "Clash Display", arabic: "Reem Kufi", kind: "display", score: 95, reason: "Curated contemporary display pairing" },
    { latin: "Clash Display", arabic: "Alexandria", kind: "display", score: 94, reason: "Curated modern brand bilingual pair" },
    { latin: "Clash Display", arabic: "Lalezar", kind: "display", score: 93, reason: "Curated bold display bilingual pairing" },
    { latin: "Clash Display", arabic: "Changa", kind: "display", score: 92, reason: "Curated geometric display pairing" },

    { latin: "Satoshi", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 96, reason: "Curated modern brand bilingual pair" },
    { latin: "Satoshi", arabic: "Alexandria", kind: "editorial", score: 96, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "Satoshi", arabic: "Vazirmatn", kind: "editorial", score: 95, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Satoshi", arabic: "Readex Pro", kind: "editorial", score: 94, reason: "Matched x-height & tone across scripts" },
    { latin: "Satoshi", arabic: "Cairo", kind: "editorial", score: 93, reason: "Curated Arabic ↔ Latin UI pairing" },

    { latin: "Montserrat", arabic: "Cairo", kind: "editorial", score: 96, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "Montserrat", arabic: "Alexandria", kind: "editorial", score: 96, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "Montserrat", arabic: "Noto Kufi Arabic", kind: "editorial", score: 95, reason: "Curated geometric Kufi pairing" },
    { latin: "Montserrat", arabic: "Kufam", kind: "editorial", score: 94, reason: "Curated geometric Kufi pairing" },
    { latin: "Montserrat", arabic: "Tajawal", kind: "editorial", score: 93, reason: "Matched x-height & tone across scripts" },
    { latin: "Montserrat", arabic: "Reem Kufi", kind: "editorial", score: 92, reason: "Curated geometric display pairing" },
    { latin: "Montserrat", arabic: "Changa", kind: "editorial", score: 91, reason: "Curated geometric brand pairing" },

    { latin: "Poppins", arabic: "Cairo", kind: "editorial", score: 96, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "Poppins", arabic: "Alexandria", kind: "editorial", score: 95, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "Poppins", arabic: "Tajawal", kind: "editorial", score: 95, reason: "Matched rounded geometric rhythm" },
    { latin: "Poppins", arabic: "Readex Pro", kind: "editorial", score: 94, reason: "Matched x-height & tone across scripts" },
    { latin: "Poppins", arabic: "Almarai", kind: "editorial", score: 93, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Poppins", arabic: "Rubik", kind: "editorial", score: 92, reason: "Matched rounded geometry across scripts" },
    { latin: "Poppins", arabic: "Baloo Bhaijaan 2", kind: "editorial", score: 90, reason: "Curated friendly rounded pairing" },

    { latin: "Raleway", arabic: "Cairo", kind: "editorial", score: 94, reason: "Curated clean editorial pairing" },
    { latin: "Raleway", arabic: "El Messiri", kind: "editorial", score: 94, reason: "Matched refined display elegance" },
    { latin: "Raleway", arabic: "Tajawal", kind: "editorial", score: 93, reason: "Matched light editorial rhythm" },
    { latin: "Raleway", arabic: "Alexandria", kind: "editorial", score: 92, reason: "Matched x-height & tone across scripts" },
    { latin: "Raleway", arabic: "Reem Kufi", kind: "editorial", score: 91, reason: "Curated headline ↔ body bilingual pairing" },

    { latin: "Lato", arabic: "Cairo", kind: "editorial", score: 95, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Lato", arabic: "Tajawal", kind: "editorial", score: 94, reason: "Matched humanist warmth across scripts" },
    { latin: "Lato", arabic: "Almarai", kind: "editorial", score: 94, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Lato", arabic: "Mada", kind: "editorial", score: 93, reason: "Matched x-height & tone across scripts" },
    { latin: "Lato", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 92, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Lato", arabic: "Vazirmatn", kind: "editorial", score: 92, reason: "Curated Arabic ↔ Latin UI pairing" },

    { latin: "Nunito", arabic: "Baloo Bhaijaan 2", kind: "editorial", score: 95, reason: "Curated friendly rounded pairing" },
    { latin: "Nunito", arabic: "Rubik", kind: "editorial", score: 95, reason: "Matched rounded geometry across scripts" },
    { latin: "Nunito", arabic: "Marhey", kind: "editorial", score: 93, reason: "Curated playful bilingual pairing" },
    { latin: "Nunito", arabic: "Lemonada", kind: "editorial", score: 92, reason: "Curated playful bilingual pairing" },
    { latin: "Nunito", arabic: "Tajawal", kind: "editorial", score: 92, reason: "Matched approachable tone across scripts" },
    { latin: "Nunito", arabic: "Readex Pro", kind: "editorial", score: 91, reason: "Matched rounded UI rhythm" },

    { latin: "Source Sans 3", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 96, reason: "Curated readable UI bilingual pairing" },
    { latin: "Source Sans 3", arabic: "Vazirmatn", kind: "editorial", score: 95, reason: "Curated readable UI bilingual pairing" },
    { latin: "Source Sans 3", arabic: "Noto Sans Arabic", kind: "editorial", score: 94, reason: "Matched humanist reading rhythm" },
    { latin: "Source Sans 3", arabic: "Mada", kind: "editorial", score: 93, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Source Sans 3", arabic: "Almarai", kind: "editorial", score: 92, reason: "Matched x-height & tone across scripts" },

    { latin: "Source Serif 4", arabic: "Amiri", kind: "editorial", score: 96, reason: "Curated editorial serif ↔ Naskh pair" },
    { latin: "Source Serif 4", arabic: "Noto Naskh Arabic", kind: "editorial", score: 95, reason: "Curated editorial serif ↔ Naskh pair" },
    { latin: "Source Serif 4", arabic: "Markazi Text", kind: "editorial", score: 94, reason: "Curated long-form bilingual reading pair" },
    { latin: "Source Serif 4", arabic: "Scheherazade New", kind: "editorial", score: 92, reason: "Curated book & editorial pairing" },

    // --- Editorial & Classic Serif ↔ Naskh / Calligraphic ---
    { latin: "Playfair Display", arabic: "Amiri", kind: "editorial", score: 97, reason: "Curated high-contrast editorial pair" },
    { latin: "Playfair Display", arabic: "Aref Ruqaa", kind: "editorial", score: 95, reason: "Curated expressive headline pairing" },
    { latin: "Playfair Display", arabic: "El Messiri", kind: "editorial", score: 94, reason: "Curated editorial magazine pairing" },
    { latin: "Playfair Display", arabic: "Gulzar", kind: "editorial", score: 93, reason: "Curated calligraphic luxury pairing" },
    { latin: "Playfair Display", arabic: "Mirza", kind: "editorial", score: 92, reason: "Curated high-contrast editorial pair" },
    { latin: "Playfair Display", arabic: "Rakkas", kind: "display", score: 91, reason: "Curated headline ↔ display pairing" },
    { latin: "Playfair Display", arabic: "Katibeh", kind: "editorial", score: 91, reason: "Curated editorial magazine pairing" },

    { latin: "Merriweather", arabic: "Noto Naskh Arabic", kind: "editorial", score: 96, reason: "Curated long-form bilingual reading pair" },
    { latin: "Merriweather", arabic: "Amiri", kind: "editorial", score: 95, reason: "Curated editorial serif ↔ Naskh pair" },
    { latin: "Merriweather", arabic: "Markazi Text", kind: "editorial", score: 94, reason: "Curated long-form bilingual reading pair" },
    { latin: "Merriweather", arabic: "Harmattan", kind: "editorial", score: 92, reason: "Curated warm Naskh reading pairing" },
    { latin: "Merriweather", arabic: "Scheherazade New", kind: "editorial", score: 92, reason: "Curated editorial serif ↔ Naskh pair" },

    { latin: "Cormorant Garamond", arabic: "Amiri", kind: "editorial", score: 97, reason: "Curated classical calligraphic pairing" },
    { latin: "Cormorant Garamond", arabic: "Gulzar", kind: "editorial", score: 95, reason: "Curated high-contrast literary pairing" },
    { latin: "Cormorant Garamond", arabic: "Aref Ruqaa", kind: "editorial", score: 94, reason: "Curated refined calligraphic pairing" },
    { latin: "Cormorant Garamond", arabic: "Mirza", kind: "editorial", score: 93, reason: "Curated classical editorial pairing" },
    { latin: "Cormorant Garamond", arabic: "Scheherazade New", kind: "editorial", score: 92, reason: "Curated literary serif ↔ Naskh pair" },

    { latin: "Lora", arabic: "Amiri", kind: "editorial", score: 96, reason: "Curated editorial serif ↔ Naskh pair" },
    { latin: "Lora", arabic: "Noto Naskh Arabic", kind: "editorial", score: 95, reason: "Curated long-form bilingual reading pair" },
    { latin: "Lora", arabic: "Markazi Text", kind: "editorial", score: 94, reason: "Curated literary bilingual pairing" },
    { latin: "Lora", arabic: "El Messiri", kind: "editorial", score: 92, reason: "Curated editorial magazine pairing" },
    { latin: "Lora", arabic: "Mirza", kind: "editorial", score: 91, reason: "Matched calligraphic serif rhythm" },

    { latin: "Libre Baskerville", arabic: "Amiri", kind: "editorial", score: 96, reason: "Curated classical book pairing" },
    { latin: "Libre Baskerville", arabic: "Noto Naskh Arabic", kind: "editorial", score: 95, reason: "Curated classical book pairing" },
    { latin: "Libre Baskerville", arabic: "Scheherazade New", kind: "editorial", score: 94, reason: "Curated classical literary pairing" },
    { latin: "Libre Baskerville", arabic: "Lateef", kind: "editorial", score: 92, reason: "Curated classical serif ↔ Naskh pair" },
    { latin: "Libre Baskerville", arabic: "Markazi Text", kind: "editorial", score: 92, reason: "Curated long-form bilingual reading pair" },

    { latin: "Fraunces", arabic: "Rakkas", kind: "editorial", score: 95, reason: "Curated expressive soft-serif pairing" },
    { latin: "Fraunces", arabic: "El Messiri", kind: "editorial", score: 94, reason: "Curated expressive editorial pairing" },
    { latin: "Fraunces", arabic: "Mirza", kind: "editorial", score: 93, reason: "Curated warm display editorial pairing" },
    { latin: "Fraunces", arabic: "Katibeh", kind: "editorial", score: 92, reason: "Curated expressive magazine pairing" },
    { latin: "Fraunces", arabic: "Aref Ruqaa", kind: "editorial", score: 92, reason: "Curated expressive editorial pairing" },

    { latin: "EB Garamond", arabic: "Amiri", kind: "editorial", score: 98, reason: "Curated classic Renaissance ↔ Naskh pair" },
    { latin: "EB Garamond", arabic: "Scheherazade New", kind: "editorial", score: 95, reason: "Curated classical literary pairing" },
    { latin: "EB Garamond", arabic: "Lateef", kind: "editorial", score: 94, reason: "Curated classical book pairing" },
    { latin: "EB Garamond", arabic: "Noto Naskh Arabic", kind: "editorial", score: 94, reason: "Curated classical book pairing" },
    { latin: "EB Garamond", arabic: "Gulzar", kind: "editorial", score: 92, reason: "Curated calligraphic literary pairing" },

    { latin: "Crimson Pro", arabic: "Amiri", kind: "editorial", score: 96, reason: "Curated classical book pairing" },
    { latin: "Crimson Pro", arabic: "Markazi Text", kind: "editorial", score: 95, reason: "Curated long-form bilingual reading pair" },
    { latin: "Crimson Pro", arabic: "Noto Naskh Arabic", kind: "editorial", score: 94, reason: "Curated editorial serif ↔ Naskh pair" },
    { latin: "Crimson Pro", arabic: "Lateef", kind: "editorial", score: 92, reason: "Curated literary serif ↔ Naskh pair" },

    { latin: "Bitter", arabic: "Noto Kufi Arabic", kind: "editorial", score: 94, reason: "Curated slab ↔ Kufi structural pair" },
    { latin: "Bitter", arabic: "Markazi Text", kind: "editorial", score: 93, reason: "Curated sturdy editorial pairing" },
    { latin: "Bitter", arabic: "Noto Naskh Arabic", kind: "editorial", score: 92, reason: "Curated readable slab ↔ Naskh pair" },
    { latin: "Bitter", arabic: "Changa", kind: "editorial", score: 91, reason: "Matched sturdy horizontal rhythm" },

    // --- Additional Modern Sans / Workhorses ---
    { latin: "Manrope", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 96, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Manrope", arabic: "Alexandria", kind: "editorial", score: 95, reason: "Curated geometric Arabic ↔ Latin pair" },
    { latin: "Manrope", arabic: "Vazirmatn", kind: "editorial", score: 95, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Manrope", arabic: "Readex Pro", kind: "editorial", score: 94, reason: "Matched x-height & tone across scripts" },
    { latin: "Manrope", arabic: "Cairo", kind: "editorial", score: 92, reason: "Curated Arabic ↔ Latin UI pairing" },

    { latin: "Figtree", arabic: "Readex Pro", kind: "editorial", score: 95, reason: "Curated friendly UI bilingual pairing" },
    { latin: "Figtree", arabic: "Alexandria", kind: "editorial", score: 94, reason: "Matched geometric warmth across scripts" },
    { latin: "Figtree", arabic: "Vazirmatn", kind: "editorial", score: 94, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Figtree", arabic: "Tajawal", kind: "editorial", score: 93, reason: "Matched approachable tone across scripts" },

    { latin: "Barlow", arabic: "Changa", kind: "editorial", score: 95, reason: "Curated condensed-industrial bilingual pair" },
    { latin: "Barlow", arabic: "Cairo", kind: "editorial", score: 94, reason: "Matched x-height & tone across scripts" },
    { latin: "Barlow", arabic: "Noto Kufi Arabic", kind: "editorial", score: 93, reason: "Curated structured grotesque ↔ Kufi pair" },
    { latin: "Barlow", arabic: "Alexandria", kind: "editorial", score: 92, reason: "Curated Arabic ↔ Latin UI pairing" },

    { latin: "Rubik", arabic: "Baloo Bhaijaan 2", kind: "editorial", score: 92, reason: "Matched friendly rounded geometry" },
    { latin: "Rubik", arabic: "Readex Pro", kind: "editorial", score: 92, reason: "Matched rounded UI rhythm" },

    { latin: "Archivo", arabic: "Noto Kufi Arabic", kind: "editorial", score: 95, reason: "Curated grotesque ↔ Kufi editorial pair" },
    { latin: "Archivo", arabic: "Changa", kind: "editorial", score: 94, reason: "Curated industrial bilingual pairing" },
    { latin: "Archivo", arabic: "IBM Plex Sans Arabic", kind: "editorial", score: 93, reason: "Curated Arabic ↔ Latin UI pairing" },
    { latin: "Archivo", arabic: "Alexandria", kind: "editorial", score: 92, reason: "Matched x-height & tone across scripts" },

    // --- Condensed / Poster / Display ---
    { latin: "Oswald", arabic: "Lalezar", kind: "display", score: 96, reason: "Curated bold poster headline pairing" },
    { latin: "Oswald", arabic: "Jomhuria", kind: "display", score: 95, reason: "Curated tall condensed display pairing" },
    { latin: "Oswald", arabic: "Qahiri", kind: "display", score: 94, reason: "Curated condensed geometric display pair" },
    { latin: "Oswald", arabic: "Changa", kind: "display", score: 93, reason: "Curated bold headline bilingual pairing" },
    { latin: "Oswald", arabic: "Rakkas", kind: "display", score: 91, reason: "Curated poster display bilingual pair" },

    { latin: "Bebas Neue", arabic: "Lalezar", kind: "display", score: 97, reason: "Curated bold poster headline pairing" },
    { latin: "Bebas Neue", arabic: "Jomhuria", kind: "display", score: 96, reason: "Curated tall condensed display pairing" },
    { latin: "Bebas Neue", arabic: "Qahiri", kind: "display", score: 95, reason: "Curated condensed geometric display pair" },
    { latin: "Bebas Neue", arabic: "Changa", kind: "display", score: 92, reason: "Curated heavy display bilingual pairing" },
    { latin: "Bebas Neue", arabic: "Reem Kufi", kind: "display", score: 91, reason: "Curated poster headline bilingual pairing" },

    // --- Handwritten / Script ---
    { latin: "Caveat", arabic: "Aref Ruqaa", kind: "calligraphic", score: 95, reason: "Curated handwritten ↔ Ruq'ah pairing" },
    { latin: "Caveat", arabic: "Lemonada", kind: "calligraphic", score: 94, reason: "Curated lively hand-drawn pairing" },
    { latin: "Caveat", arabic: "Marhey", kind: "calligraphic", score: 93, reason: "Curated playful hand-lettered pairing" },
    { latin: "Caveat", arabic: "Harmattan", kind: "calligraphic", score: 90, reason: "Matched warm handwritten character" },

    // --- Monospace / Code UI ---
    { latin: "JetBrains Mono", arabic: "IBM Plex Sans Arabic", kind: "mono-ui", score: 96, reason: "Curated developer UI bilingual pairing" },
    { latin: "JetBrains Mono", arabic: "Vazirmatn", kind: "mono-ui", score: 95, reason: "Curated developer UI bilingual pairing" },
    { latin: "JetBrains Mono", arabic: "Readex Pro", kind: "mono-ui", score: 93, reason: "Curated clean technical UI pairing" },
    { latin: "JetBrains Mono", arabic: "Noto Kufi Arabic", kind: "mono-ui", score: 92, reason: "Curated structured mono ↔ Kufi pair" },
    { latin: "JetBrains Mono", arabic: "Alexandria", kind: "mono-ui", score: 92, reason: "Curated modern UI bilingual pairing" },

    { latin: "Fira Code", arabic: "IBM Plex Sans Arabic", kind: "mono-ui", score: 96, reason: "Curated developer UI bilingual pairing" },
    { latin: "Fira Code", arabic: "Vazirmatn", kind: "mono-ui", score: 95, reason: "Curated developer UI bilingual pairing" },
    { latin: "Fira Code", arabic: "Noto Sans Arabic", kind: "mono-ui", score: 93, reason: "Curated technical UI bilingual pairing" },
    { latin: "Fira Code", arabic: "Readex Pro", kind: "mono-ui", score: 92, reason: "Curated clean technical UI pairing" },
    { latin: "Fira Code", arabic: "Cairo", kind: "mono-ui", score: 91, reason: "Curated Arabic ↔ Latin UI pairing" },

    // --- Additional notable Arabic display/editorial pairings ---
    { latin: "Space Grotesk", arabic: "Qahiri", kind: "display", score: 91, reason: "Curated geometric Kufi display pair" },
    { latin: "DM Sans", arabic: "El Messiri", kind: "editorial", score: 91, reason: "Curated headline ↔ body bilingual pairing" },
    { latin: "Playfair Display", arabic: "Lateef", kind: "editorial", score: 90, reason: "Curated editorial serif ↔ Naskh pair" },
    { latin: "Cormorant Garamond", arabic: "Katibeh", kind: "editorial", score: 91, reason: "Curated high-contrast editorial pair" },
    { latin: "Poppins", arabic: "Marhey", kind: "editorial", score: 90, reason: "Curated playful rounded bilingual pair" },
    { latin: "Work Sans", arabic: "Harmattan", kind: "editorial", score: 90, reason: "Curated friendly editorial pairing" },
    { latin: "Open Sans", arabic: "Harmattan", kind: "editorial", score: 91, reason: "Matched humanist reading warmth" },
    { latin: "Inter", arabic: "Noto Naskh Arabic", kind: "editorial", score: 90, reason: "Curated UI ↔ readable Naskh pairing" },
];

function buildCuratedBilingual(resolve) {
    console.log("\n[5/5] Building curated bilingual Arabic <-> Latin dictionary...");
    const edges = [];
    const unresolved = [];
    const seen = new Set();

    for (const r of CURATED_BILINGUAL_RULES) {
        const latCid = resolve(r.latin);
        const arCid = resolve(r.arabic);
        if (!latCid || !arCid) {
            unresolved.push({ latin: r.latin, latCid, arabic: r.arabic, arCid });
            continue;
        }
        const key = `${latCid}|${arCid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({
            latinCid: latCid,
            latinName: r.latin,
            arabicCid: arCid,
            arabicName: r.arabic,
            kind: r.kind,
            score: r.score,
            reason: r.reason,
        });
    }

    const out = {
        generatedAt: new Date().toISOString(),
        totalRules: CURATED_BILINGUAL_RULES.length,
        resolvedCount: edges.length,
        unresolvedCount: unresolved.length,
        unresolved,
        edges,
    };
    fs.writeFileSync(CURATED_CACHE, JSON.stringify(out, null, 2), "utf8");
    console.log(`  Curated bilingual complete: resolved=${edges.length}/${CURATED_BILINGUAL_RULES.length}, unresolved=${unresolved.length}`);
    if (unresolved.length) {
        console.log("  Unresolved:", unresolved.map((u) => `${u.latin}(${u.latCid}) <-> ${u.arabic}(${u.arCid})`));
    }
}

async function main() {
    const opts = parseArgs(process.argv);
    fs.mkdirSync(HARVEST_DIR, { recursive: true });

    console.log(`[harvest] Loading ${CATALOG_PATH}...`);
    const catalog = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)));
    const fonts = catalog.fonts || [];
    console.log(`[harvest] Loaded ${fonts.length} catalog fonts (${fonts.filter(isArabic).length} Arabic)`);

    const { resolve } = buildLookup(fonts);

    if (!opts.skipFiu) await harvestFontsInUse(fonts, resolve, opts);
    if (!opts.skipTypewolf) await harvestTypewolf(fonts, resolve, opts);
    if (!opts.skipFontshare) await harvestFontshare(resolve, opts);
    if (!opts.skipFonttrio) await harvestFonttrio(resolve, opts);
    buildCuratedBilingual(resolve);

    console.log(`\n[harvest] All caches written under ${HARVEST_DIR}`);
}

main().catch((err) => {
    console.error("[harvest] Fatal error:", err);
    process.exit(1);
});
