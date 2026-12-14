const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const paths = require("./paths");
const { isBlockedPromoUrl, isBlockedPromoBuffer } = require("./promoBlocklist");
const { deduplicateFamilyThumbnails } = require("./photoDeduplicator");

let allArabicFontsCatalogCache = null;
let googleFontsCatalogCache = null;
let fontshareCatalogCache = null;

function combineSignals(timeoutMs, externalSignal) {
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    if (!externalSignal) return timeoutSig;
    if (typeof AbortSignal.any === "function") {
        return AbortSignal.any([timeoutSig, externalSignal]);
    }
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (externalSignal.aborted || timeoutSig.aborted) {
        ctrl.abort();
        return ctrl.signal;
    }
    externalSignal.addEventListener("abort", onAbort, { once: true });
    timeoutSig.addEventListener("abort", onAbort, { once: true });
    return ctrl.signal;
}

function getExpectedLanguageProfile(familyDoc = {}) {
    const script = String(familyDoc.script || "").toUpperCase();
    const expectsArabic = Boolean(
        familyDoc.supports_arabic ||
        script === "AR" ||
        script === "AR/EN" ||
        /[\u0600-\u06FF]/.test(familyDoc.family || "")
    );
    const expectsLatin = Boolean(
        familyDoc.supports_latin ||
        script === "EN" ||
        script === "AR/EN"
    );
    return { script: script || (expectsArabic ? (expectsLatin ? "AR/EN" : "AR") : "EN"), expectsArabic, expectsLatin };
}

const TITLE_STOPWORDS_RX = /\b(font|typeface|family|free|download|trial|demo|personal|commercial|unicode|desktop|webfont|web|mob|vf|var|variable|gx|regular|normal|book|roman|bold|semibold|extrabold|ultrabold|demibold|italic|oblique|light|extralight|ultralight|thin|medium|black|heavy|condensed|narrow|extended|wide|pro|std|com|c2pa|lt|mt|ot|tt|ef|urw|arabic|arab|latin|ar|en|v\d+(\.\d+)?|otf|ttf|15|25|35|45|55|65|75|85|95|105)\b/gi;
const AR_STOPWORDS_RX = /(خط|تحميل|مجاني|مجاناً|مجانا|عربي|للتصميم|تجريبي|نسخة|وزن|النسخ|الكوفي)/g;
const FOUNDRY_PREFIX_RX = /^(29lt|ax|axt|ae|ge|sa|ko|af|ff|itc|linotype|monotype|mt)\s+/i;

function splitCamelTokens(str) {
    return String(str || "")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
}

function extractCoreTokens(str) {
    const cleaned = splitCamelTokens(
        String(str || "")
            .replace(/&#\d+;|&[a-z]+;/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/[-_./®™©()[\]]+/g, " ")
    )
        .toLowerCase()
        .replace(TITLE_STOPWORDS_RX, " ")
        .replace(AR_STOPWORDS_RX, " ")
        .replace(/[^a-z0-9\u0600-\u06ff\s]+/gi, " ")
        .trim();
    return cleaned.split(/\s+/).filter(Boolean);
}

function buildSearchQueries(familyName, postScriptName) {
    const queries = [];
    const addQ = (q) => {
        const clean = String(q || "").replace(/\s+/g, " ").trim();
        if (!clean || clean.length < 2) return;
        if (!queries.some((x) => x.toLowerCase() === clean.toLowerCase())) {
            queries.push(clean);
        }
    };

    const spacedFam = splitCamelTokens(String(familyName || "").replace(/[-_]+/g, " ")).trim();
    const coreTokens = extractCoreTokens(familyName);
    if (coreTokens.length > 0) {
        const corePhrase = coreTokens.join(" ");
        if (coreTokens.length >= 2 && FOUNDRY_PREFIX_RX.test(corePhrase + " ")) {
            addQ(corePhrase.replace(FOUNDRY_PREFIX_RX, "").trim());
        }
        addQ(corePhrase);
        if (coreTokens.length === 2) {
            addQ(`${coreTokens[1]} ${coreTokens[0]}`);
        }
        if (coreTokens.length >= 3) {
            addQ(coreTokens.slice(0, 2).join(" "));
            addQ(coreTokens[0].length >= 4 ? coreTokens[0] : "");
        }
    }
    addQ(String(familyName || "").replace(/[-_]+/g, " ").trim());
    if (spacedFam) addQ(spacedFam);

    const psBase = String(postScriptName || "").split("-")[0];
    if (psBase) {
        const psCore = extractCoreTokens(psBase).join(" ");
        addQ(psCore);
    }

    return queries.slice(0, 5);
}

function normalizeFontTitle(str) {
    return extractCoreTokens(str).join("");
}

function normalizeRawStrict(str) {
    return String(str || "")
        .replace(/&#\d+;|&[a-z]+;/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06ff]+/gi, "")
        .trim();
}

function scoreTitleMatch(candidateTitle, candidateSlug, familyName, postScriptName) {
    const famRaw = normalizeRawStrict(familyName);
    const psRaw = normalizeRawStrict((postScriptName || "").split("-")[0]);
    const famClean = normalizeFontTitle(familyName);
    const famTokens = extractCoreTokens(familyName);
    const famTokensNoPrefix = famTokens.length >= 2 ? extractCoreTokens(famTokens.join(" ").replace(FOUNDRY_PREFIX_RX, "")) : famTokens;

    const candRaw = normalizeRawStrict(candidateTitle);
    const slugRaw = normalizeRawStrict(candidateSlug);
    const candClean = normalizeFontTitle(candidateTitle);
    const slugClean = normalizeFontTitle(candidateSlug);
    const candLatinOnly = normalizeFontTitle(String(candidateTitle || "").replace(/[\u0600-\u06ff]+/g, " "));
    const candTokens = extractCoreTokens(candidateTitle);

    if (!famRaw && !famClean) return 0;
    const targets = new Set([famRaw, psRaw, famClean].filter((x) => x.length >= 3));
    const candidates = [candRaw, slugRaw, candClean, slugClean, candLatinOnly].filter((x) => x.length >= 3);

    for (const t of targets) {
        for (const c of candidates) {
            if (t === c) return 1.0;
        }
    }

    if (famTokens.length >= 2 && candTokens.length >= 2) {
        const aSorted = [...new Set(famTokens)].sort().join("|");
        const bSorted = [...new Set(candTokens)].sort().join("|");
        if (aSorted === bSorted) return 0.94;
    }
    if (famTokensNoPrefix.length >= 1 && famTokensNoPrefix.join("") === candTokens.join("") && famTokensNoPrefix.join("").length >= 4) {
        return 0.90;
    }

    const famNoPrefStr = famTokensNoPrefix.join("");
    if (famNoPrefStr.length >= 5 && candTokens.length > 0 && famTokensNoPrefix.length >= 2) {
        const candSet = new Set(candTokens);
        const famSet = new Set(famTokensNoPrefix);
        const allFamInCand = famTokensNoPrefix.every((t) => candSet.has(t));
        const allCandInFam = candTokens.every((t) => famSet.has(t));
        if (allFamInCand && candTokens.length <= famTokensNoPrefix.length + 1) return 0.87;
        if (allCandInFam && candTokens.join("").length >= 5) return 0.85;
    }

    return 0;
}

function isExactVerifiedMatch(candidateTitle, candidateSlug, familyName, postScriptName) {
    return scoreTitleMatch(candidateTitle, candidateSlug, familyName, postScriptName) >= 0.85;
}

function isValidImageBuffer(buf) {
    if (!buf || buf.length < 2500) return false;
    const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isWebp = buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP";
    return isJpg || isPng || isWebp;
}

function detectImageExt(buf, urlStr) {
    if (buf[0] === 0x89 && buf[1] === 0x50) return ".png";
    if (buf.slice(0, 4).toString("ascii") === "RIFF") return ".webp";
    const ext = path.extname((urlStr || "").split("?")[0]).toLowerCase();
    return [".jpg", ".jpeg", ".png", ".webp"].includes(ext) ? ext : ".jpg";
}

function resolveImageUrl(rawUrl, baseOrigin) {
    if (!rawUrl || typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith("data:") || /\.svg(\?|$)/i.test(trimmed)) return "";
    if (trimmed.startsWith("//")) return `https:${trimmed}`;
    if (trimmed.startsWith("/")) return `${baseOrigin}${trimmed}`;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return "";
}

async function downloadAndCacheImage(imageUrl, familyId, signal = null) {
    try {
        if (signal?.aborted) return "";
        if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return "";
        if (/logo|avatar|favicon|icon|banner-ad|gravatar|placeholder|top_hat|duck|spinner|sprite/i.test(imageUrl)) return "";
        if (isBlockedPromoUrl(imageUrl)) return "";

        const normalizedUrl = imageUrl.replace(/format=auto/gi, "format=png");
        const resp = await fetch(normalizedUrl, {
            headers: {
                "User-Agent":
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                Accept: "image/webp,image/png,image/jpeg,*/*;q=0.8",
            },
            signal: combineSignals(10000, signal),
        });
        if (!resp.ok) return "";
        const arrBuf = await resp.arrayBuffer();
        const buf = Buffer.from(arrBuf);
        if (!isValidImageBuffer(buf)) return "";
        if (isBlockedPromoBuffer(buf)) return "";

        const webDir = paths.VAULT_WEB_THUMBS_DIR;
        paths.ensureDir(webDir);
        const urlHash = crypto.createHash("md5").update(imageUrl).digest("hex").slice(0, 10);
        const ext = detectImageExt(buf, imageUrl);
        const outPath = path.join(webDir, `web_${familyId}_${urlHash}${ext}`);
        if (!fs.existsSync(outPath)) {
            fs.writeFileSync(outPath, buf);
        }
        return outPath;
    } catch {
        return "";
    }
}

/**
 * Provider 1: HarfLibrary.com (Arabic Typography Directory API)
 */
async function lookupHarfLibrary(familyName, postScriptName, langProfile = {}, signal = null) {
    if (!langProfile.expectsArabic || signal?.aborted) return null;
    try {
        const queries = buildSearchQueries(familyName, postScriptName);

        for (const qStr of queries) {
            if (signal?.aborted) return null;
            const resp = await fetch(
                `https://harflibrary.com/api/fonts?search=${encodeURIComponent(qStr)}&limit=30`,
                {
                    headers: { "User-Agent": "ArabicFontVault/6.6" },
                    signal: combineSignals(7000, signal),
                }
            );
            if (!resp.ok) continue;
            const json = await resp.json();
            const families = Array.isArray(json?.families) ? json.families : [];
            for (const f of families) {
                const matchEn = isExactVerifiedMatch(f.name, f.slug, familyName, postScriptName);
                const matchAr = f.name_ar
                    ? isExactVerifiedMatch(f.name_ar, f.slug, familyName, postScriptName)
                    : false;
                if (!matchEn && !matchAr) continue;

                const urls = [];
                for (const candidate of [f.preview, f.previewImage, f.cover, f.thumbnail]) {
                    const resolved = resolveImageUrl(candidate, "https://harflibrary.com");
                    if (resolved && !urls.includes(resolved)) urls.push(resolved);
                }
                if (Array.isArray(f.gallery)) {
                    for (const g of f.gallery) {
                        const resolved = resolveImageUrl(typeof g === "string" ? g : g?.url, "https://harflibrary.com");
                        if (resolved && !urls.includes(resolved)) urls.push(resolved);
                    }
                }
                if (urls.length > 0) {
                    return { source: "HarfLibrary", title: f.name || f.name_ar, urls: urls.slice(0, 6) };
                }
            }
        }
    } catch {}
    return null;
}

/**
 * Provider 2: AllArabicFonts.com (Public catalog via Supabase REST)
 */
async function loadAllArabicFontsCatalog(signal = null) {
    if (allArabicFontsCatalogCache) return allArabicFontsCatalogCache;
    if (signal?.aborted) return [];
    try {
        const homeResp = await fetch("https://allarabicfonts.com/", {
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: combineSignals(7000, signal),
        });
        if (!homeResp.ok) {
            allArabicFontsCatalogCache = [];
            return allArabicFontsCatalogCache;
        }
        const html = await homeResp.text();
        const jsMatch = html.match(/src=["'](\/assets\/index-[^"']+\.js)["']/i);
        if (!jsMatch) {
            allArabicFontsCatalogCache = [];
            return allArabicFontsCatalogCache;
        }
        const jsResp = await fetch(`https://allarabicfonts.com${jsMatch[1]}`, {
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: combineSignals(9000, signal),
        });
        if (!jsResp.ok) {
            allArabicFontsCatalogCache = [];
            return allArabicFontsCatalogCache;
        }
        const jsText = await jsResp.text();
        const urlM = jsText.match(/https:\/\/[a-z0-9]+\.supabase\.co/i);
        const keyM = jsText.match(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/);
        if (!urlM || !keyM) {
            allArabicFontsCatalogCache = [];
            return allArabicFontsCatalogCache;
        }

        const apiResp = await fetch(
            `${urlM[0]}/rest/v1/fonts?select=id,title,arabic_name,featured_image_url,gallery_image_urls&limit=1000`,
            {
                headers: {
                    apikey: keyM[0],
                    Authorization: `Bearer ${keyM[0]}`,
                },
                signal: combineSignals(9000, signal),
            }
        );
        if (apiResp.ok) {
            const rows = await apiResp.json();
            allArabicFontsCatalogCache = Array.isArray(rows) ? rows : [];
            return allArabicFontsCatalogCache;
        }
    } catch {}
    allArabicFontsCatalogCache = [];
    return allArabicFontsCatalogCache;
}

async function lookupAllArabicFonts(familyName, postScriptName, langProfile = {}, signal = null) {
    if (!langProfile.expectsArabic || signal?.aborted) return null;
    try {
        const catalog = await loadAllArabicFontsCatalog(signal);
        if (!catalog.length) return null;

        const match = catalog.find(
            (row) =>
                isExactVerifiedMatch(row.title, "", familyName, postScriptName) ||
                (row.arabic_name && isExactVerifiedMatch(row.arabic_name, "", familyName, postScriptName))
        );
        if (!match) return null;

        const urls = [];
        const feat = resolveImageUrl(match.featured_image_url, "https://allarabicfonts.com");
        if (feat) urls.push(feat);

        if (match.gallery_image_urls) {
            const parts = Array.isArray(match.gallery_image_urls)
                ? match.gallery_image_urls
                : String(match.gallery_image_urls).split(/[\s,]+/);
            for (const p of parts) {
                const resolved = resolveImageUrl(p, "https://allarabicfonts.com");
                if (resolved && !urls.includes(resolved)) urls.push(resolved);
            }
        }

        if (urls.length > 0) {
            return {
                source: "AllArabicFonts",
                title: match.title || match.arabic_name,
                urls: urls.slice(0, 6),
            };
        }
    } catch {}
    return null;
}

function isHtmlLanguageCompatible(html, langProfile = {}, matchMetaText = "") {
    if (!html || typeof html !== "string") return true;
    const stripped = html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ");
    const combinedText = `${stripped} ${matchMetaText || ""}`;
    const hasArabicKeyword =
        /\bArabic\b/i.test(combinedText) ||
        /العربية|عربي/.test(combinedText) ||
        /["']arab["']|data-language=["']ar["']|lang=["']ar["']|[\u0600-\u06FF]/i.test(html + " " + matchMetaText);
    const hasLatinKeyword = /\bLatin\b|\bEnglish\b|\bWestern European\b/i.test(combinedText);

    if (langProfile.expectsArabic && !hasArabicKeyword) {
        return false;
    }
    if (!langProfile.expectsArabic && langProfile.expectsLatin) {
        if (/\bArabic\b/i.test(matchMetaText || "") && !/\bLatin\b/i.test(matchMetaText || "")) return false;
        if (hasArabicKeyword && !hasLatinKeyword && /العربية/.test(stripped)) return false;
    }
    return true;
}

/**
 * Provider 2b: Alfont.com (WP REST API with direct font_thumbnail URLs)
 */
async function lookupAlfont(familyName, postScriptName, langProfile = {}, signal = null) {
    if (!langProfile.expectsArabic || signal?.aborted) return null;
    try {
        const queries = buildSearchQueries(familyName, postScriptName);
        for (const qStr of queries) {
            if (signal?.aborted) return null;
            const resp = await fetch(
                `https://alfont.com/wp-json/wp/v2/posts?search=${encodeURIComponent(qStr)}&per_page=10`,
                {
                    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
                    signal: combineSignals(7000, signal),
                }
            );
            if (!resp.ok) continue;
            const posts = await resp.json();
            if (!Array.isArray(posts) || posts.length === 0) continue;

            const urls = [];
            let matchedTitle = "";
            for (const post of posts) {
                const title = post.title?.rendered || "";
                const slug = post.slug || "";
                if (!isExactVerifiedMatch(title, slug, familyName, postScriptName)) continue;
                const thumbUrl = resolveImageUrl(post.font_thumbnail, "https://alfont.com");
                if (thumbUrl && !urls.includes(thumbUrl)) {
                    urls.push(thumbUrl);
                    if (!matchedTitle) matchedTitle = title;
                }
                if (urls.length >= 6) break;
            }
            if (urls.length > 0) {
                return { source: "Alfont", title: matchedTitle || familyName, urls };
            }
        }
    } catch {}
    return null;
}

/**
 * Provider 3: MyFonts.com (Multi-query Shopify predictive search -> foundry priority -> PIM posters)
 */
async function lookupMyFonts(familyName, postScriptName, langProfile = {}, signal = null) {
    if (signal?.aborted) return null;
    try {
        const queries = buildSearchQueries(familyName, postScriptName);
        const candidateCols = [];
        const seenHandles = new Set();

        for (const qStr of queries.slice(0, 3)) {
            if (signal?.aborted || !qStr || qStr.length < 3) continue;

            const suggestUrl = `https://www.myfonts.com/search/suggest.json?q=${encodeURIComponent(qStr)}&resources[type]=collection&resources[limit]=10`;
            const resp = await fetch(suggestUrl, {
                headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
                signal: combineSignals(7000, signal),
            });
            if (!resp.ok) continue;
            const json = await resp.json();
            const cols = json?.resources?.results?.collections || [];
            for (const c of cols) {
                if (!c?.handle || seenHandles.has(c.handle)) continue;
                const matchScore = scoreTitleMatch(c.title, c.handle, familyName, postScriptName);
                if (matchScore < 0.85) continue;
                seenHandles.add(c.handle);
                const handleLow = String(c.handle || "").toLowerCase();
                const isLowValue = /(c2pa|-custom-\d|-uk-|-zumtobel-|-\d{2}-font-custom)/i.test(handleLow) ||
                    (/-font-custom$/i.test(handleLow) && !/lts-font-custom|neue-helvetica-font-custom|linotype|adobe|monotype|itc/i.test(handleLow));
                const foundryBonus = /(linotype|monotype|adobe|itc|29lt|fontfont)/i.test(handleLow) ? 0.14 : 0;
                candidateCols.push({
                    col: c,
                    matchScore,
                    rankScore: matchScore + foundryBonus - (isLowValue ? 0.25 : 0),
                });
            }
            if (candidateCols.some((x) => x.rankScore >= 1.0)) break;
        }

        candidateCols.sort((a, b) => b.rankScore - a.rankScore);

        for (let idx = 0; idx < Math.min(3, candidateCols.length); idx++) {
            const match = candidateCols[idx].col;
            if (signal?.aborted) return null;
            if (idx > 0) await new Promise((r) => setTimeout(r, 350));

            const pageResp = await fetch(`https://www.myfonts.com/collections/${encodeURIComponent(match.handle)}`, {
                headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
                signal: combineSignals(8000, signal),
            });
            if (pageResp.status === 429) break;
            if (!pageResp.ok) continue;
            const html = await pageResp.text();
            if (!isHtmlLanguageCompatible(html, langProfile, `${match.title} ${match.handle} ${match.body || ""}`)) continue;

            const regexMatches = [
                ...html.matchAll(/https:\/\/cdn\.myfonts\.net\/[^"'\s)]+\/images\/pim\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi),
                ...html.matchAll(/https:\/\/(?:www\.)?myfonts\.com\/cdn\/shop\/files\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi),
                ...html.matchAll(/https:\\\/\\\/cdn\.myfonts\.net\\\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi),
            ];
            const seenKeys = new Set();
            const urls = [];
            const featUrl = resolveImageUrl(match.featured_image?.url, "https://www.myfonts.com");
            if (featUrl && !/360x344|top_hat|duck|logo|avatar|icon|badge/i.test(featUrl)) {
                urls.push(featUrl);
                seenKeys.add(path.basename(featUrl.split("?")[0]).toLowerCase());
            }
            for (const m of regexMatches) {
                const url = String(m[0] || "").replace(/\\\//g, "/");
                if (/360x344|top_hat|duck|logo|avatar|icon|badge/i.test(url)) continue;
                const baseFile = path.basename(url.split("?")[0]).toLowerCase();
                if (seenKeys.has(baseFile)) continue;
                seenKeys.add(baseFile);
                urls.push(url);
                if (urls.length >= 8) break;
            }
            if (urls.length > 0) {
                return { source: "MyFonts", title: match.title, urls };
            }
        }
    } catch {}
    return null;
}

/**
 * Provider 4: Adobe Fonts (Multi-slug lookup with strict title + language check)
 */
async function lookupAdobeFonts(familyName, postScriptName, langProfile = {}, signal = null) {
    if (signal?.aborted) return null;
    try {
        const queries = buildSearchQueries(familyName, postScriptName);
        const slugs = Array.from(
            new Set(
                queries
                    .map((q) =>
                        q
                            .toLowerCase()
                            .replace(/[^a-z0-9]+/g, "-")
                            .replace(/^-+|-+$/g, "")
                    )
                    .filter((s) => s.length >= 3)
            )
        );

        for (const slug of slugs.slice(0, 4)) {
            if (signal?.aborted) return null;
            const resp = await fetch(`https://fonts.adobe.com/fonts/${encodeURIComponent(slug)}`, {
                headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
                signal: combineSignals(6500, signal),
            });
            if (!resp.ok) continue;
            const html = await resp.text();
            const titleM = html.match(/<title>([^<]+)<\/title>/i);
            const pageTitle = titleM ? titleM[1].replace(/\|?\s*Adobe Fonts.*$/i, "").trim() : "";
            if (!isExactVerifiedMatch(pageTitle, slug, familyName, postScriptName)) continue;
            if (!isHtmlLanguageCompatible(html, langProfile, pageTitle)) continue;

            const urls = [];
            const addUrl = (raw) => {
                const resolved = resolveImageUrl(raw, "https://fonts.adobe.com");
                if (!resolved) return;
                if (/typekit-og|adobe-fonts-share|adobe-fonts-social|default|logo|avatar|icon|favicon/i.test(resolved)) return;
                if (!urls.includes(resolved)) urls.push(resolved);
            };

            const ogM = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
            if (ogM) addUrl(ogM[1]);
            const twM = html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
            if (twM) addUrl(twM[1]);

            for (const m of html.matchAll(/https:\/\/(?:cdn\.adobe|use\.typekit|fonts\.adobe)[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi)) {
                addUrl(m[0]);
                if (urls.length >= 6) break;
            }
            if (urls.length > 0) {
                return { source: "Adobe Fonts", title: pageTitle || familyName, urls: urls.slice(0, 6) };
            }
        }
    } catch {}
    return null;
}

/**
 * Provider 5: ArFonts.net
 */
async function lookupArFonts(familyName, postScriptName, langProfile = {}, signal = null) {
    if (!langProfile.expectsArabic || signal?.aborted) return null;
    try {
        const queries = buildSearchQueries(familyName, postScriptName);
        for (const qStr of queries.slice(0, 3)) {
            if (signal?.aborted) return null;
            const apiUrl = `https://arfonts.net/wp-json/wp/v2/posts?search=${encodeURIComponent(qStr)}&per_page=8&_embed`;
            const resp = await fetch(apiUrl, {
                headers: { "User-Agent": "ArabicFontVault/6.6" },
                signal: combineSignals(6000, signal),
            });
            if (!resp.ok) continue;
            const posts = await resp.json();
            if (!Array.isArray(posts)) continue;

            const imageUrls = [];
            for (const post of posts) {
                const title = post.title?.rendered || "";
                const slug = post.slug || "";
                if (!isExactVerifiedMatch(title, slug, familyName, postScriptName)) continue;

                const feat = post._embedded?.["wp:featuredmedia"]?.[0]?.source_url;
                if (feat) imageUrls.push(feat);

                const contentHtml = post.content?.rendered || "";
                const imgMatches = contentHtml.matchAll(/<img[^>]+src=["']([^"']+)["']/gi);
                for (const m of imgMatches) {
                    if (m[1] && !imageUrls.includes(m[1])) imageUrls.push(m[1]);
                }
                if (imageUrls.length > 0) {
                    return { source: "ArFonts", title, urls: imageUrls.slice(0, 6) };
                }
            }
        }
    } catch {}
    return null;
}

/**
 * Provider 6: Fontshare
 */
async function lookupFontshare(familyName, postScriptName, langProfile = {}, signal = null) {
    if (signal?.aborted) return null;
    try {
        if (!fontshareCatalogCache) {
            const resp = await fetch("https://api.fontshare.com/v2/fonts?limit=200", {
                signal: combineSignals(6000, signal),
            });
            if (resp.ok) {
                const json = await resp.json();
                fontshareCatalogCache = Array.isArray(json.fonts) ? json.fonts : [];
            } else {
                fontshareCatalogCache = [];
            }
        }
        const match = fontshareCatalogCache.find((f) =>
            isExactVerifiedMatch(f.name, f.slug, familyName, postScriptName)
        );
        if (!match) return null;
        const metaStr = JSON.stringify(match);
        const supportsAr = /\bArabic\b|"ar"|"arab"/i.test(metaStr);
        if (langProfile.expectsArabic && !supportsAr) return null;

        if (Array.isArray(match.images) && match.images.length > 0) {
            return {
                source: "Fontshare",
                title: match.name,
                urls: match.images.slice(0, 6),
            };
        }
    } catch {}
    return null;
}

/**
 * Provider 7: Google Fonts
 */
async function lookupGoogleFonts(familyName, postScriptName, langProfile = {}, signal = null) {
    if (signal?.aborted) return null;
    try {
        if (!googleFontsCatalogCache) {
            const resp = await fetch("https://fonts.google.com/metadata/fonts", {
                signal: combineSignals(7000, signal),
            });
            if (resp.ok) {
                let txt = await resp.text();
                if (txt.startsWith(")]}'")) txt = txt.slice(4);
                const parsed = JSON.parse(txt);
                googleFontsCatalogCache = Array.isArray(parsed.familyMetadataList)
                    ? parsed.familyMetadataList
                    : [];
            } else {
                googleFontsCatalogCache = [];
            }
        }

        const match = googleFontsCatalogCache.find((f) =>
            isExactVerifiedMatch(f.family, f.family, familyName, postScriptName)
        );
        if (!match) return null;

        const subsets = Array.isArray(match.subsets)
            ? match.subsets.map((s) => String(s).toLowerCase())
            : [];
        if (langProfile.expectsArabic && !subsets.includes("arabic")) {
            return null;
        }
        if (!langProfile.expectsArabic && langProfile.expectsLatin && subsets.length > 0) {
            if (!subsets.includes("latin") && !subsets.includes("latin-ext")) {
                return null;
            }
        }

        const specUrl = `https://fonts.google.com/specimen/${encodeURIComponent(match.family.replace(/\s+/g, "+"))}`;
        const pageResp = await fetch(specUrl, {
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: combineSignals(6000, signal),
        });
        if (!pageResp.ok) return null;
        const html = await pageResp.text();
        const urls = [];
        const addUrl = (raw) => {
            const resolved = resolveImageUrl(raw, "https://fonts.google.com");
            if (!resolved) return;
            if (/default|og_image|share|logo|favicon|avatar|icon/i.test(resolved)) return;
            if (!urls.includes(resolved)) urls.push(resolved);
        };
        const ogM = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
        if (ogM) addUrl(ogM[1]);
        for (const m of html.matchAll(/https:\/\/(?:lh3\.googleusercontent\.com|fonts\.gstatic\.com)\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi)) {
            addUrl(m[0]);
            if (urls.length >= 6) break;
        }
        if (urls.length > 0) {
            return { source: "Google Fonts", title: match.family, urls: urls.slice(0, 6) };
        }
    } catch {}
    return null;
}

/**
 * Provider 7b: FontsInUse (real editorial typography use-cases matching typeface name/tag)
 */
async function lookupFontsInUse(familyName, postScriptName, langProfile = {}, signal = null) {
    if (signal?.aborted) return null;
    try {
        const queries = buildSearchQueries(familyName, postScriptName);
        for (const qStr of queries.slice(0, 2)) {
            if (signal?.aborted || !qStr || qStr.length < 4) continue;
            const resp = await fetch(
                `https://fontsinuse.com/search?terms=${encodeURIComponent(qStr)}`,
                {
                    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
                    signal: combineSignals(7000, signal),
                }
            );
            if (!resp.ok) continue;
            const html = await resp.text();
            // Restrict to search results main content (avoid top nav/featured typefaces)
            const bodyPart = html.split(/<main|<div[^>]+id=["'](?:main|content|results)/i)[1] || html;
            const cardChunks = bodyPart.split(/class=["'][^"']*use-card[^"']*["']/i).slice(1, 18);
            const urls = [];
            let matchedTitle = "";
            for (const chunk of cardChunks) {
                const tfLinks = [...chunk.matchAll(/<a[^>]+href=["']\/typefaces\/\d+\/[^"']+["'][^>]*>([^<]+)<\/a>/gi)];
                const matchedTf = tfLinks.find((m) => isExactVerifiedMatch(m[1], "", familyName, postScriptName));
                if (!matchedTf) continue;
                if (langProfile.expectsArabic && !/\bArabic\b|[\u0600-\u06FF]/i.test(chunk + " " + matchedTf[1])) {
                    // Check if query name explicitly had non-Latin/foundry token matching
                    if (!/(zarid|kufi|naskh|ruqaa|thuluth|diwani|amiri|cairo|arabic)/i.test(familyName)) continue;
                }
                const imgM = chunk.match(/https:\/\/assets\.fontsinuse\.com\/static\/use-media-items\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)/gi);
                if (imgM) {
                    const preferred = imgM.find((u) => /@2x/i.test(u)) || imgM[0];
                    if (preferred && !urls.includes(preferred)) {
                        urls.push(preferred);
                        if (!matchedTitle) matchedTitle = matchedTf[1].trim();
                    }
                }
                if (urls.length >= 6) break;
            }
            if (urls.length > 0) {
                return { source: "FontsInUse", title: matchedTitle || qStr, urls };
            }
        }
    } catch {}
    return null;
}

/**
 * Provider 8: Wikipedia Typeface Specimen Plates (Wikimedia pageimages API, verified typeface articles only)
 */
async function lookupWikipediaTypeface(familyName, postScriptName, langProfile = {}, signal = null) {
    if (signal?.aborted) return null;
    try {
        const queries = buildSearchQueries(familyName, postScriptName);
        for (const qStr of queries.slice(0, 2)) {
            if (signal?.aborted || !qStr || qStr.length < 4) continue;
            const searchTerm = `${qStr} typeface`;
            const url = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(searchTerm)}&gsrlimit=4&prop=pageimages|extracts&exintro=1&explaintext=1&pithumbsize=900&format=json`;
            const resp = await fetch(url, {
                headers: { "User-Agent": "ArabicFontVault/6.6 (desktop typography browser)" },
                signal: combineSignals(7000, signal),
            });
            if (!resp.ok) continue;
            const json = await resp.json();
            const pages = Object.values(json?.query?.pages || {});
            for (const p of pages) {
                const cleanTitle = String(p.title || "").replace(/\s*\((?:typeface|font)\)$/i, "").trim();
                const extract = String(p.extract || "");
                const isTypefaceArticle =
                    /\((?:typeface|font)\)$/i.test(p.title || "") ||
                    /\b(typeface|font family|type designer|sans-serif|serif typeface|arabic script|monotype|linotype|foundry)\b/i.test(extract);
                if (!isTypefaceArticle) continue;
                if (!isExactVerifiedMatch(cleanTitle, "", familyName, postScriptName)) continue;
                if (langProfile.expectsArabic && !/\bArabic\b|[\u0600-\u06FF]/i.test(extract + " " + p.title)) continue;
                const thumbUrl = p.thumbnail?.source;
                if (thumbUrl && !/disambig|question_book|icon/i.test(thumbUrl)) {
                    return { source: "Wikipedia Specimen", title: p.title, urls: [thumbUrl] };
                }
            }
        }
    } catch {}
    return null;
}

/**
 * Priority 2: Verified Official Web Thumbnail Lookup.
 * Queries compatible providers based on the font's script/language profile, collects up to 6
 * distinct showcase images across matching providers, and deduplicates downloaded images.
 */
async function findVerifiedWebThumbnails(familyDoc, opts = {}) {
    const famName = familyDoc.family || "";
    const psName = familyDoc.postscript || "";
    const signal = opts.signal || null;
    const langProfile = getExpectedLanguageProfile(familyDoc);

    // Order Arabic directories first for Arabic fonts, Latin-first otherwise
    const providers = langProfile.expectsArabic
        ? [
              lookupHarfLibrary,
              lookupAllArabicFonts,
              lookupAlfont,
              lookupArFonts,
              lookupMyFonts,
              lookupFontsInUse,
              lookupWikipediaTypeface,
              lookupAdobeFonts,
              lookupGoogleFonts,
              lookupFontshare,
          ]
        : [
              lookupMyFonts,
              lookupWikipediaTypeface,
              lookupFontsInUse,
              lookupAdobeFonts,
              lookupFontshare,
              lookupGoogleFonts,
          ];

    const targetCount = 5;
    const maxCount = 6;
    const downloaded = [];
    const seenUrls = new Set();
    const sources = [];
    let matchedTitle = null;

    for (const provider of providers) {
        if (signal?.aborted || downloaded.length >= targetCount) break;
        const hit = await provider(famName, psName, langProfile, signal);
        if (signal?.aborted) break;
        if (!hit || !Array.isArray(hit.urls) || hit.urls.length === 0) continue;

        let gotFromProvider = false;
        for (const u of hit.urls) {
            if (signal?.aborted || downloaded.length >= maxCount) break;
            if (!u || seenUrls.has(u)) continue;
            seenUrls.add(u);
            const cachedPath = await downloadAndCacheImage(u, familyDoc.id, signal);
            if (cachedPath && !downloaded.includes(cachedPath)) {
                downloaded.push(cachedPath);
                gotFromProvider = true;
            }
        }
        if (gotFromProvider) {
            if (hit.source && !sources.includes(hit.source)) sources.push(hit.source);
            if (!matchedTitle && hit.title) matchedTitle = hit.title;
        }
    }

    if (downloaded.length > 1) {
        try {
            const dedupBox = { thumbnails: [...downloaded], posterPath: downloaded[0] };
            deduplicateFamilyThumbnails(dedupBox);
            if (Array.isArray(dedupBox.thumbnails) && dedupBox.thumbnails.length > 0) {
                downloaded.splice(0, downloaded.length, ...dedupBox.thumbnails);
            }
        } catch {}
    }

    if (signal?.aborted) {
        return {
            cancelled: true,
            verified: downloaded.length > 0,
            source: sources.join(" + ") || null,
            matchedTitle,
            thumbnails: downloaded,
        };
    }

    if (downloaded.length > 0) {
        return {
            verified: true,
            source: sources.join(" + ") || null,
            matchedTitle,
            thumbnails: downloaded,
        };
    }

    return {
        verified: false,
        source: null,
        matchedTitle: null,
        thumbnails: [],
    };
}

/**
 * Interactive Web Image Candidate Search (for user preview/selection modal).
 */
async function searchWebThumbnailCandidates(familyDoc, opts = {}) {
    const famName = familyDoc.family || "";
    const psName = familyDoc.postscript || "";
    const signal = opts.signal || null;
    const langProfile = getExpectedLanguageProfile(familyDoc);

    const providers = langProfile.expectsArabic
        ? [lookupHarfLibrary, lookupAllArabicFonts, lookupAlfont, lookupArFonts, lookupMyFonts, lookupFontsInUse, lookupWikipediaTypeface, lookupGoogleFonts, lookupAdobeFonts, lookupFontshare]
        : [lookupMyFonts, lookupWikipediaTypeface, lookupFontsInUse, lookupGoogleFonts, lookupAdobeFonts, lookupFontshare];

    const candidates = [];
    const seenUrls = new Set();

    const results = await Promise.allSettled(
        providers.map((p) => p(famName, psName, langProfile, signal))
    );

    for (const r of results) {
        if (r.status !== "fulfilled" || !r.value) continue;
        const hit = r.value;
        for (const u of hit.urls || []) {
            if (!u || seenUrls.has(u)) continue;
            seenUrls.add(u);
            candidates.push({
                url: u,
                source: hit.source || "Web",
                title: hit.title || famName,
            });
            if (candidates.length >= 18) break;
        }
    }

    return { ok: true, candidates };
}

module.exports = {
    buildSearchQueries,
    scoreTitleMatch,
    isExactVerifiedMatch,
    isHtmlLanguageCompatible,
    getExpectedLanguageProfile,
    downloadAndCacheImage,
    findVerifiedWebThumbnails,
    searchWebThumbnailCandidates,
};
