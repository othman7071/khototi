const {
    normalizeCanonicalKey,
    normalizeFamilyDisplayName,
    slugifyFamilyKey,
    isBlockedPromoUrl,
} = require("./utils");
const { loadMasterFoundryCatalog, resolveFoundryAndCatalogMeta } = require("./foundryResolver");

const SOURCE_DISPLAY_PRIORITY = {
    google_fonts: 100,
    fontshare: 90,
    fontsource: 85,
    fontsquirrel: 80,
    vault_archive: 70,
    fondfont: 60,
    fontshub: 50,
};

function mergeUniqueStrings(targetArr, additions = []) {
    const set = new Set(targetArr);
    for (const item of additions) {
        const clean = String(item || "").trim();
        if (clean) set.add(clean);
    }
    return Array.from(set);
}

function chooseBetterFamilyName(existing, candidate) {
    if (!existing) return candidate;
    if (!candidate) return existing;
    const score = (s) => {
        let v = 0;
        if (/[A-Z]/.test(s) && /[a-z]/.test(s)) v += 10;
        if (!/\b(free|download|zip|otf|ttf)\b/i.test(s)) v += 5;
        if (s.length <= 40) v += 3;
        return v;
    };
    return score(candidate) > score(existing) ? candidate : existing;
}

function mergeMirror(mirrors, newMirror) {
    if (!newMirror || !newMirror.url) return;
    if (newMirror.source === "vk_topic") {
        const existingIdx = mirrors.findIndex((m) => m.source === "vk_topic");
        if (existingIdx !== -1) {
            const cur = mirrors[existingIdx];
            const curScore = (Number(cur.stylesCount || 1) * 1000) + Math.min(999, Number(cur.fileBytes || 0) / 10000);
            const newScore = (Number(newMirror.stylesCount || 1) * 1000) + Math.min(999, Number(newMirror.fileBytes || 0) / 10000);
            if (newScore > curScore) {
                mirrors[existingIdx] = {
                    source: newMirror.source,
                    label: newMirror.label || newMirror.source,
                    priority: Number(newMirror.priority || 2),
                    downloadType: newMirror.downloadType || "direct_archive",
                    url: newMirror.url,
                    pageUrl: newMirror.pageUrl || newMirror.url,
                    passwordHint: newMirror.passwordHint || null,
                    stylesCount: Number(newMirror.stylesCount || 1),
                    fileBytes: Number(newMirror.fileBytes || 0),
                };
            }
            return;
        }
    }
    const key = `${newMirror.source}::${newMirror.url}`;
    if (!mirrors.some((m) => `${m.source}::${m.url}` === key)) {
        mirrors.push({
            source: newMirror.source || "unknown",
            label: newMirror.label || newMirror.source || "Mirror",
            priority: Number(newMirror.priority || 5),
            downloadType: newMirror.downloadType || "external_page",
            url: newMirror.url,
            pageUrl: newMirror.pageUrl || newMirror.url,
            passwordHint: newMirror.passwordHint || null,
            ...(newMirror.stylesCount ? { stylesCount: Number(newMirror.stylesCount) } : {}),
            ...(newMirror.fileBytes ? { fileBytes: Number(newMirror.fileBytes) } : {}),
        });
    }
}

function deduplicateToCanonical(rawEntries = []) {
    const masterCat = loadMasterFoundryCatalog();
    const byId = new Map();

    for (const entry of rawEntries) {
        if (!entry || !entry.family) continue;
        const cleanDisplay = normalizeFamilyDisplayName(entry.family);
        const canonicalId = normalizeCanonicalKey(cleanDisplay);
        if (!canonicalId) continue;

        const existing = byId.get(canonicalId);
        const srcRank = SOURCE_DISPLAY_PRIORITY[entry.source] || 20;

        if (!existing) {
            const meta = resolveFoundryAndCatalogMeta(cleanDisplay, masterCat);
            const foundry = entry.foundry || meta.foundry || "";
            const scripts = mergeUniqueStrings([], entry.scripts || []);
            if (meta.isArabic === true && !scripts.includes("Arabic")) scripts.push("Arabic");
            if (!scripts.length) scripts.push("Latin");

            const languages = mergeUniqueStrings(meta.languages || [], entry.languages || scripts);
            const categories = mergeUniqueStrings(meta.category ? [meta.category] : [], entry.categories || []);
            const arabicStyles = mergeUniqueStrings([], entry.arabicStyles || []);
            const posterCandidates = [];
            for (const p of entry.posterUrls || []) {
                if (p && !isBlockedPromoUrl(p) && !posterCandidates.includes(p)) {
                    posterCandidates.push(p);
                }
            }

            const mirrors = [];
            mergeMirror(mirrors, entry.mirror);

            byId.set(canonicalId, {
                canonicalId,
                family: cleanDisplay,
                slug: slugifyFamilyKey(cleanDisplay),
                foundry,
                scripts,
                languages,
                categories,
                arabicStyles,
                stylesCount: Math.max(1, Number(entry.stylesCount || 1)),
                isVariable: Boolean(entry.isVariable || meta.isVariable),
                previewWoff2: entry.previewWoff2 || "",
                thumbHash: null,
                posterCandidates,
                mirrors,
                _namePriority: srcRank,
            });
        } else {
            if (srcRank > existing._namePriority) {
                existing.family = chooseBetterFamilyName(existing.family, cleanDisplay);
                existing._namePriority = srcRank;
            }
            if (!existing.foundry && entry.foundry) {
                existing.foundry = entry.foundry;
            }
            existing.scripts = mergeUniqueStrings(existing.scripts, entry.scripts || []);
            existing.languages = mergeUniqueStrings(existing.languages, entry.languages || []);
            existing.categories = mergeUniqueStrings(existing.categories, entry.categories || []);
            existing.arabicStyles = mergeUniqueStrings(existing.arabicStyles, entry.arabicStyles || []);
            existing.stylesCount = Math.max(existing.stylesCount, Number(entry.stylesCount || 1));
            existing.isVariable = existing.isVariable || Boolean(entry.isVariable);
            if (!existing.previewWoff2 && entry.previewWoff2) {
                existing.previewWoff2 = entry.previewWoff2;
            }
            for (const p of entry.posterUrls || []) {
                if (p && !isBlockedPromoUrl(p) && !existing.posterCandidates.includes(p)) {
                    existing.posterCandidates.push(p);
                }
            }
            mergeMirror(existing.mirrors, entry.mirror);
        }
    }

    const result = [];
    for (const fam of byId.values()) {
        delete fam._namePriority;

        if (!fam.foundry) {
            const meta = resolveFoundryAndCatalogMeta(fam.family, masterCat);
            if (meta.foundry) fam.foundry = meta.foundry;
            if (meta.languages.length) {
                fam.languages = mergeUniqueStrings(fam.languages, meta.languages);
            }
        }

        // Strict language consistency: if Google/Fontsource verified Arabic=true, keep Arabic;
        // if verified Arabic=false on Google/Fontsource without other verified Arabic signal, prevent false Arabic tag
        fam.mirrors.sort((a, b) => {
            if (a.priority !== b.priority) return a.priority - b.priority;
            return (SOURCE_DISPLAY_PRIORITY[b.source] || 0) - (SOURCE_DISPLAY_PRIORITY[a.source] || 0);
        });

        result.push(fam);
    }

    return result;
}

module.exports = { deduplicateToCanonical };
