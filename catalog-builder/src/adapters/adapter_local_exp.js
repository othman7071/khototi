const fs = require("fs");
const path = require("path");
const { normalizeFamilyDisplayName } = require("../utils");

function mapStylesToCategories(styles = []) {
    const cats = new Set();
    for (const st of styles) {
        const s = String(st || "").toLowerCase();
        if (s === "sans") cats.add("Sans Serif");
        else if (s === "serif") cats.add("Serif");
        else if (s === "slab") cats.add("Slab Serif");
        else if (s === "mono") cats.add("Monospace");
        else if (s === "script_en" || s === "handwritten") cats.add("Script");
        else if (s === "display") cats.add("Display");
        else if (s === "blackletter") cats.add("Blackletter");
    }
    return Array.from(cats);
}

function collectLocalCaches({ builderDir = "", includeLocalVault = false } = {}) {
    const rawEntries = [];
    const counts = { fondfont: 0, fontshub: 0, local_vault: 0, local_ingested: 0 };
    const appData = process.env.APPDATA || "";
    const expDbPath =
        process.env.KHOTOTI_EXP_DB ||
        (appData ? path.join(appData, "AdobeFontVault", "vault_sources_exp", "exp_db.json") : "");

    if (expDbPath && fs.existsSync(expDbPath)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(expDbPath, "utf8"));
            const fams = Array.isArray(parsed?.families) ? parsed.families : [];
            for (const f of fams) {
                if (!f?.family) continue;
                const src = f.source === "fondfont" ? "fondfont" : "fontshub";
                const family = normalizeFamilyDisplayName(f.family);
                const scripts = [];
                if (f.supports_arabic && !f.fauxArabicRejected) scripts.push("Arabic");
                if (f.supports_latin !== false) scripts.push("Latin");
                if (!scripts.length) scripts.push("Latin");

                const languages = Array.isArray(f.languages) && f.languages.length ? [...f.languages] : [...scripts];
                if (f.fauxArabicRejected) {
                    const idx = languages.indexOf("Arabic");
                    if (idx !== -1) languages.splice(idx, 1);
                }

                const posterUrls = [];
                for (const u of Array.isArray(f.thumbnails) ? f.thumbnails : []) {
                    if (typeof u === "string" && ((/^https?:\/\//i.test(u)) || fs.existsSync(u))) {
                        posterUrls.push(u);
                    }
                }
                if (typeof f.remoteThumbUrl === "string" && /^https?:\/\//i.test(f.remoteThumbUrl) && !posterUrls.includes(f.remoteThumbUrl)) {
                    posterUrls.push(f.remoteThumbUrl);
                }

                const arabicStyles = (f.styles || []).filter((s) =>
                    ["kufic", "naskh", "ruqaa", "diwani", "thuluth", "handwritten", "geometric", "display", "editorial"].includes(s)
                );

                const directUrl = f.expArchiveUrl || f.expDirectDownloadUrl || "";
                const pageUrl = f.expSourceUrl || f.expPostUrl || f.expExternalDownloadUrl || directUrl;
                const mirrorUrl = directUrl || pageUrl;
                const downloadType = directUrl ? "direct_archive" : "external_page";

                rawEntries.push({
                    family,
                    foundry: f.foundry || "",
                    scripts,
                    languages,
                    categories: mapStylesToCategories(f.styles || []),
                    arabicStyles,
                    stylesCount: Number(f.expFileCount || f.expWeightsCount || f.faces?.length || 1),
                    isVariable: Boolean(f.isVariable),
                    posterUrls,
                    previewWoff2: Array.isArray(f.expPreviewWoff2Urls) ? f.expPreviewWoff2Urls[0] || "" : "",
                    source: src,
                    mirror: {
                        source: src,
                        label: src === "fondfont" ? "FondFont.com" : "FontsHub.pro",
                        priority: downloadType === "direct_archive" ? 2 : 3,
                        downloadType,
                        url: mirrorUrl,
                        pageUrl,
                        passwordHint: null,
                    },
                });
                counts[src]++;
            }
        } catch {}
    }

    if (includeLocalVault && appData) {
        const vaultDbPath = path.join(appData, "AdobeFontVault", "vault_db.json");
        if (fs.existsSync(vaultDbPath)) {
            try {
                const vdb = JSON.parse(fs.readFileSync(vaultDbPath, "utf8"));
                const fams = Array.isArray(vdb?.families) ? vdb.families : [];
                for (const f of fams) {
                    if (!f?.family || f.isIconFont) continue;
                    const family = normalizeFamilyDisplayName(f.family);
                    const scripts = [];
                    if (f.supports_arabic) scripts.push("Arabic");
                    if (f.supports_latin !== false) scripts.push("Latin");
                    const localPosters = (Array.isArray(f.thumbnails) ? f.thumbnails : [])
                        .concat(f.thumbnail ? [f.thumbnail] : [])
                        .filter((p) => typeof p === "string" && p.length > 0 && fs.existsSync(p));

                    rawEntries.push({
                        family,
                        foundry: f.foundry || "",
                        scripts: scripts.length ? scripts : ["Latin"],
                        languages: Array.isArray(f.languages) ? f.languages : scripts,
                        categories: mapStylesToCategories(f.styles || []),
                        arabicStyles: [],
                        stylesCount: Math.max(1, (f.faces || []).length),
                        isVariable: Boolean(f.isVariable),
                        posterUrls: localPosters,
                        previewWoff2: "",
                        source: "vault_archive",
                        mirror: f.sourceUrl
                            ? {
                                  source: f.source || "vault_archive",
                                  label: "Vault Source Mirror",
                                  priority: 2,
                                  downloadType: "direct_archive",
                                  url: f.sourceUrl,
                                  pageUrl: f.sourceUrl,
                                  passwordHint: null,
                              }
                            : null,
                    });
                    counts.local_vault++;
                }
            } catch {}
        }
    }

    if (builderDir) {
        const ingestedPath = path.join(builderDir, "raw_cache", "local_ingested.json");
        if (fs.existsSync(ingestedPath)) {
            try {
                const items = JSON.parse(fs.readFileSync(ingestedPath, "utf8")) || [];
                for (const it of items) {
                    if (!it?.family) continue;
                    rawEntries.push({
                        family: it.family,
                        foundry: it.foundry || "",
                        scripts: it.scripts || ["Latin"],
                        languages: it.languages || ["Latin"],
                        categories: it.categories || [],
                        arabicStyles: it.arabicStyles || [],
                        stylesCount: Number(it.stylesCount || 1),
                        isVariable: Boolean(it.isVariable),
                        posterUrls: (it.posterUrls || []).filter((p) => p && fs.existsSync(p)),
                        previewWoff2: "",
                        source: "local_ingested",
                        mirror: it.localArchive
                            ? {
                                  source: "local_archive",
                                  label: "Local Snapshot Archive",
                                  priority: 1,
                                  downloadType: "direct_archive",
                                  url: it.localArchive,
                                  pageUrl: it.localArchive,
                                  passwordHint: null,
                              }
                            : null,
                    });
                    counts.local_ingested++;
                }
            } catch {}
        }
    }

    return { rawEntries, counts };
}

module.exports = { collectLocalCaches };
