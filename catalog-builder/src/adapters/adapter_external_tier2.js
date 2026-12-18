const fs = require("fs");
const path = require("path");
const { fetchTextSafe, normalizeFamilyDisplayName } = require("../utils");

function cleanTitleFromPost(rawTitle = "") {
    return normalizeFamilyDisplayName(
        String(rawTitle || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
            .replace(/&amp;/g, "&")
            .replace(/&quot;/g, '"')
            .replace(/\s*[-|–—]\s*(free\s+download|font\s+download|dafontfile|psdly|gfxtra|gfx-hub|desirefx).*$/i, "")
    );
}

/**
 * Tier 2 Adapter for external / community font hubs:
 *   DafontFile, Soft Archive, VK, GFX Hub, GFXtra, Psdly, Photoshablon,
 *   Free PSDVN, Photoshop VIP, Desire FX.
 *
 * Reads structured feeds from `external_feeds.json` and any JSON files dropped
 * into `raw_cache/external/*.json`. Optionally probes public WP/RSS endpoints
 * only when `--probe-external` is enabled and never bypasses CAPTCHAs, login
 * gates, or Cloudflare challenges.
 */
async function collectExternalTier2({ builderDir, probeExternal = false } = {}) {
    const rawEntries = [];
    const counts = { manifest_entries: 0, public_probed: 0, skipped_gated: 0 };

    const feedsFile = path.join(builderDir, "external_feeds.json");
    let sourceMeta = {};
    const collectedJsonEntries = [];

    if (fs.existsSync(feedsFile)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(feedsFile, "utf8"));
            sourceMeta = parsed.sourceMeta || {};
            if (Array.isArray(parsed.entries)) collectedJsonEntries.push(...parsed.entries);
        } catch {}
    }

    const extraDir = path.join(builderDir, "raw_cache", "external");
    if (fs.existsSync(extraDir)) {
        for (const fn of fs.readdirSync(extraDir)) {
            if (!fn.endsWith(".json")) continue;
            try {
                const parsed = JSON.parse(fs.readFileSync(path.join(extraDir, fn), "utf8"));
                const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
                collectedJsonEntries.push(...arr);
            } catch {}
        }
    }

    for (const item of collectedJsonEntries) {
        if (!item?.family || !item?.url) continue;
        const srcKey = String(item.source || "external_mirror").toLowerCase();
        const meta = sourceMeta[srcKey] || {};
        let family = cleanTitleFromPost(item.family);
        if (srcKey === "vk_topic") {
            family = family.replace(/\s+by\s+[^.]{2,45}\.?$/i, "").trim();
        }
        if (!family) continue;

        const isArabic = /arabic|عرب|كوفي|نسخ|رقعة|ديواني|ثلث/i.test(
            `${family} ${(item.scripts || []).join(" ")} ${(item.categories || []).join(" ")}`
        );

        rawEntries.push({
            family,
            foundry: item.foundry || "",
            scripts: Array.isArray(item.scripts) && item.scripts.length ? item.scripts : isArabic ? ["Arabic", "Latin"] : ["Latin"],
            languages: Array.isArray(item.languages) && item.languages.length ? item.languages : isArabic ? ["Arabic", "Latin"] : ["Latin"],
            categories: Array.isArray(item.categories) ? item.categories : [],
            arabicStyles: Array.isArray(item.arabicStyles) ? item.arabicStyles : [],
            stylesCount: Number(item.stylesCount || 1),
            isVariable: Boolean(item.isVariable),
            posterUrls: Array.isArray(item.posterUrls) ? item.posterUrls : item.posterUrl ? [item.posterUrl] : [],
            previewWoff2: item.previewWoff2 || "",
            source: srcKey,
            mirror: {
                source: srcKey,
                label: meta.label || item.sourceLabel || srcKey,
                priority: item.downloadType === "direct_archive" ? 2 : 5,
                downloadType: item.downloadType || meta.downloadType || "external_page",
                url: item.url,
                pageUrl: item.pageUrl || item.url,
                passwordHint: item.passwordHint !== undefined ? item.passwordHint : meta.defaultPasswordHint || null,
                stylesCount: Number(item.stylesCount || 1),
                fileBytes: Number(item.fileBytes || 0),
            },
        });
        counts.manifest_entries++;
    }

    // Optional public WP REST / RSS metadata probe (stops cleanly on HTTP 403/429/CF)
    if (probeExternal) {
        const publicWpTargets = [
            { source: "dafontfile", url: "https://dafontfile.org/wp-json/wp/v2/posts?per_page=20" },
            { source: "freepsdvn", url: "https://freepsdvn.com/wp-json/wp/v2/posts?per_page=20" },
            { source: "desirefx", url: "https://desirefx.me/wp-json/wp/v2/posts?per_page=20" },
            { source: "photoshopvip", url: "https://photoshopvip.net/wp-json/wp/v2/posts?per_page=20" },
        ];
        await Promise.all(
            publicWpTargets.map(async (target) => {
                try {
                    const txt = await fetchTextSafe(target.url, { timeoutMs: 8000 });
                    const posts = JSON.parse(txt);
                    if (!Array.isArray(posts)) return;
                    const meta = sourceMeta[target.source] || {};
                    for (const p of posts) {
                        const title = cleanTitleFromPost(p?.title?.rendered || "");
                        if (!title || title.length < 2 || !p?.link) continue;
                        if (!/font|typeface|serif|sans|script|display/i.test(`${title} ${p.link}`)) continue;
                        rawEntries.push({
                            family: title,
                            foundry: "",
                            scripts: ["Latin"],
                            languages: ["Latin"],
                            categories: [],
                            arabicStyles: [],
                            stylesCount: 1,
                            isVariable: /variable/i.test(title),
                            posterUrls: [],
                            previewWoff2: "",
                            source: target.source,
                            mirror: {
                                source: target.source,
                                label: meta.label || target.source,
                                priority: 5,
                                downloadType: "external_page",
                                url: p.link,
                                pageUrl: p.link,
                                passwordHint: meta.defaultPasswordHint || null,
                            },
                        });
                        counts.public_probed++;
                    }
                } catch {
                    counts.skipped_gated++;
                }
            })
        );
    }

    return { rawEntries, counts };
}

module.exports = { collectExternalTier2 };
