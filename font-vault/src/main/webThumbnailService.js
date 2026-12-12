const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const paths = require("./paths");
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

function normalizeFontTitle(str) {
    return String(str || "")
        .replace(/&#\d+;|&[a-z]+;/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .toLowerCase()
        .replace(
            /\b(font|typeface|family|free|download|regular|normal|book|roman|bold|semibold|extrabold|ultrabold|demibold|italic|oblique|light|extralight|ultralight|thin|medium|black|heavy|condensed|narrow|extended|wide|pro|std|lt|mt|ot|tt|v\d+(\.\d+)?|otf|ttf)\b/gi,
            " "
        )
        .replace(/(خط|تحميل|مجاني|مجاناً|مجانا|عربي|للتصميم)/g, " ")
        .replace(/[^a-z0-9\u0600-\u06ff]+/gi, "")
        .trim();
}

function normalizeRawStrict(str) {
    return String(str || "")
        .replace(/&#\d+;|&[a-z]+;/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06ff]+/gi, "")
        .trim();
}

function isExactVerifiedMatch(candidateTitle, candidateSlug, familyName, postScriptName) {
    const famRaw = normalizeRawStrict(familyName);
    const psRaw = normalizeRawStrict((postScriptName || "").split("-")[0]);
    const famClean = normalizeFontTitle(familyName);

    const candRaw = normalizeRawStrict(candidateTitle);
    const slugRaw = normalizeRawStrict(candidateSlug);
    const candClean = normalizeFontTitle(candidateTitle);
    const slugClean = normalizeFontTitle(candidateSlug);
    const candLatinOnly = normalizeFontTitle(String(candidateTitle || "").replace(/[\u0600-\u06ff]+/g, " "));

    if (!famRaw && !famClean) return false;
    const targets = new Set([famRaw, psRaw, famClean].filter((x) => x.length >= 3));
    const candidates = [candRaw, slugRaw, candClean, slugClean, candLatinOnly].filter((x) => x.length >= 3);

    for (const t of targets) {
        for (const c of candidates) {
            if (t === c) return true;
        }
    }
    return false;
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
        const cleanQuery = normalizeFontTitle(familyName) ? familyName.replace(/[-_]/g, " ").trim() : familyName;
        const queries = Array.from(
            new Set([cleanQuery, (postScriptName || "").split("-")[0]].filter((q) => q && q.length >= 2))
        );

        for (const qStr of queries) {
            if (signal?.aborted) return null;
            const resp = await fetch(
                `https://harflibrary.com/api/fonts?search=${encodeURIComponent(qStr)}&limit=30`,
                {
                    headers: { "User-Agent": "ArabicFontVault/6.5" },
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

function isHtmlLanguageCompatible(html, langProfile = {}) {
    if (!html || typeof html !== "string") return true;
    const stripped = html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ");
    const hasArabicKeyword =
        /\bArabic\b/i.test(stripped) ||
        /العربية|عربي/.test(stripped) ||
        /["']arab["']|data-language=["']ar["']|lang=["']ar["']/i.test(html);
    const hasLatinKeyword = /\bLatin\b|\bEnglish\b|\bWestern European\b/i.test(stripped);

    if (langProfile.expectsArabic && !hasArabicKeyword) {
        return false;
    }
    if (!langProfile.expectsArabic && langProfile.expectsLatin) {
        if (hasArabicKeyword && !hasLatinKeyword) return false;
    }
    return true;
}

/**
 * Provider 3: MyFonts.com (Shopify predictive search -> Collection PIM specimen posters)
 */
async function lookupMyFonts(familyName, postScriptName, langProfile = {}, signal = null) {
    if (signal?.aborted) return null;
    try {
        const cleanQuery = String(familyName || "").replace(/[-_]/g, " ").trim();
        if (!cleanQuery || cleanQuery.length < 3) return null;

        const suggestUrl = `https://www.myfonts.com/search/suggest.json?q=${encodeURIComponent(cleanQuery)}&resources[type]=collection&resources[limit]=6`;
        const resp = await fetch(suggestUrl, {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
            signal: combineSignals(7000, signal),
        });
        if (!resp.ok) return null;
        const json = await resp.json();
        const cols = json?.resources?.results?.collections || [];
        const matches = cols.filter((c) => isExactVerifiedMatch(c.title, c.handle, familyName, postScriptName));
        if (matches.length === 0) return null;

        for (const match of matches) {
            if (!match.handle || signal?.aborted) continue;
            const pageResp = await fetch(`https://www.myfonts.com/collections/${encodeURIComponent(match.handle)}`, {
                headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
                signal: combineSignals(8000, signal),
            });
            if (!pageResp.ok) continue;
            const html = await pageResp.text();
            if (!isHtmlLanguageCompatible(html, langProfile)) continue;

            const regexMatches = [
                ...html.matchAll(/https:\/\/cdn\.myfonts\.net\/[^"'\s)]+\/images\/pim\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi),
                ...html.matchAll(/https:\/\/(?:www\.)?myfonts\.com\/cdn\/shop\/files\/[^"'\s)]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s)]*)?/gi),
            ];
            const seenKeys = new Set();
            const urls = [];
            for (const m of regexMatches) {
                const url = m[0];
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
 * Provider 4: Adobe Fonts (Slug page lookup with strict title + language check)
 */
async function lookupAdobeFonts(familyName, postScriptName, langProfile = {}, signal = null) {
    if (signal?.aborted) return null;
    try {
        const slug = String(familyName || "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "");
        if (!slug || slug.length < 3) return null;

        const resp = await fetch(`https://fonts.adobe.com/fonts/${encodeURIComponent(slug)}`, {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
            signal: combineSignals(6500, signal),
        });
        if (!resp.ok) return null;
        const html = await resp.text();
        const titleM = html.match(/<title>([^<]+)<\/title>/i);
        const pageTitle = titleM ? titleM[1].replace(/\|?\s*Adobe Fonts.*$/i, "").trim() : "";
        if (!isExactVerifiedMatch(pageTitle, slug, familyName, postScriptName)) return null;
        if (!isHtmlLanguageCompatible(html, langProfile)) return null;

        const urls = [];
        const addUrl = (raw) => {
            const resolved = resolveImageUrl(raw, "https://fonts.adobe.com");
            if (!resolved) return;
            if (/typekit-og|adobe-fonts-share|default|logo|avatar|icon|favicon/i.test(resolved)) return;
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
    } catch {}
    return null;
}

/**
 * Provider 5: ArFonts.net
 */
async function lookupArFonts(familyName, postScriptName, langProfile = {}, signal = null) {
    if (!langProfile.expectsArabic || signal?.aborted) return null;
    try {
        const q = encodeURIComponent(familyName);
        const apiUrl = `https://arfonts.net/wp-json/wp/v2/posts?search=${q}&per_page=8&_embed`;
        const resp = await fetch(apiUrl, {
            headers: { "User-Agent": "ArabicFontVault/6.5" },
            signal: combineSignals(6000, signal),
        });
        if (!resp.ok) return null;
        const posts = await resp.json();
        if (!Array.isArray(posts)) return null;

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
              lookupArFonts,
              lookupMyFonts,
              lookupAdobeFonts,
              lookupGoogleFonts,
              lookupFontshare,
          ]
        : [
              lookupMyFonts,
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
            const deduped = await deduplicateFamilyThumbnails(downloaded);
            if (Array.isArray(deduped.kept) && deduped.kept.length > 0) {
                downloaded.splice(0, downloaded.length, ...deduped.kept);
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

module.exports = {
    isExactVerifiedMatch,
    isHtmlLanguageCompatible,
    getExpectedLanguageProfile,
    findVerifiedWebThumbnails,
};
