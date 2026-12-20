const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const {
    USER_AGENT,
    slugifyFamilyKey,
    writeFileAtomic,
    writeJsonGzAtomic,
} = require("./utils");
const { buildPopularityAndPacks } = require("./popularity");

const DEFAULT_SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");

async function fetchWithTimeout(url, opts = {}, timeoutMs = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, {
            ...opts,
            signal: controller.signal,
            headers: {
                "User-Agent": USER_AGENT,
                ...(opts.headers || {}),
            },
        });
    } finally {
        clearTimeout(timer);
    }
}

async function fetchFontshareSignals() {
    const map = new Map();
    try {
        let offset = 0;
        const limit = 100;
        for (let page = 0; page < 4; page++) {
            const res = await fetchWithTimeout(
                `https://api.fontshare.com/v2/fonts?offset=${offset}&limit=${limit}`
            );
            if (!res.ok) break;
            const data = await res.json();
            const fonts = Array.isArray(data?.fonts) ? data.fonts : [];
            if (fonts.length === 0) break;
            for (const f of fonts) {
                const rec = {
                    isTop: Boolean(f.is_top),
                    isHot: Boolean(f.is_hot),
                    isNew: Boolean(f.is_new),
                    views: Number(f.views || f.downloads || 0),
                };
                if (f.slug) map.set(slugifyFamilyKey(f.slug), rec);
                if (f.name) map.set(slugifyFamilyKey(f.name), rec);
            }
            if (!data.has_more && fonts.length < limit) break;
            offset += limit;
        }
    } catch (err) {
        console.warn("[refresh_editorial] Fontshare fetch skipped:", err.message);
    }
    return map;
}

async function fetchFontsInUseSignals(canonicalFonts = []) {
    const map = new Map();
    for (const f of canonicalFonts) {
        const count = Number(f.fontsInUseCount || 0);
        if (count > 0) {
            const rec = { usesCount: count, isHomeFeatured: false };
            map.set(f.canonicalId, rec);
            map.set(slugifyFamilyKey(f.family), rec);
        }
    }

    try {
        const res = await fetchWithTimeout("https://fontsinuse.com/", {
            headers: { Accept: "text/html,application/xhtml+xml" },
        });
        if (res.ok) {
            const html = await res.text();
            const matches = [...html.matchAll(/href="\/typefaces\/\d+\/([a-z0-9-]+)"/gi)];
            const seenSlugs = new Set();
            let rank = 0;
            for (const m of matches) {
                const rawSlug = String(m[1] || "").toLowerCase();
                if (!rawSlug || seenSlugs.has(rawSlug)) continue;
                seenSlugs.add(rawSlug);
                rank += 1;
                const prev = map.get(rawSlug);
                const rec = {
                    usesCount: Math.max(prev?.usesCount || 0, 12),
                    isHomeFeatured: true,
                    rank,
                };
                map.set(rawSlug, rec);
                // Also index without common foundry prefixes (e.g. "ll-akkurat" -> "akkurat")
                const stripped = rawSlug.replace(/^(?:itc|ll|gt|ff|mt|linotype)-/, "");
                if (stripped && stripped !== rawSlug && !map.has(stripped)) {
                    map.set(stripped, rec);
                }
            }
        }
    } catch (err) {
        console.warn("[refresh_editorial] FontsInUse fetch skipped:", err.message);
    }
    return map;
}

async function fetchMyFontsSignals() {
    const map = new Map();
    const endpoints = [
        { url: "https://www.myfonts.com/collections/hot-new-fonts", flag: "isHotNew" },
        { url: "https://www.myfonts.com/collections/best-seller", flag: "isBestseller" },
    ];

    await Promise.all(
        endpoints.map(async ({ url, flag }) => {
            try {
                const res = await fetchWithTimeout(url, {
                    headers: { Accept: "text/html,application/xhtml+xml" },
                });
                if (!res.ok) return;
                const html = await res.text();
                const matches = [...html.matchAll(/\/collections\/([a-z0-9-]+)-font-[a-z0-9-]+/gi)];
                let rank = 0;
                for (const m of matches) {
                    const familySlug = slugifyFamilyKey(m[1]);
                    if (!familySlug) continue;
                    rank += 1;
                    const existing = map.get(familySlug) || { isHotNew: false, isBestseller: false, rank };
                    existing[flag] = true;
                    map.set(familySlug, existing);
                }
            } catch (err) {
                console.warn(`[refresh_editorial] MyFonts ${flag} skipped:`, err.message);
            }
        })
    );
    return map;
}

async function main() {
    const argDir = process.argv.find((a) => a.startsWith("--snapshot-dir="));
    const snapshotDir = argDir
        ? path.resolve(argDir.split("=")[1])
        : DEFAULT_SNAPSHOT_DIR;

    const catalogPath = path.join(snapshotDir, "catalog_master.json.gz");
    const manifestPath = path.join(snapshotDir, "manifest.json");
    if (!fs.existsSync(catalogPath)) {
        console.error(`[refresh_editorial] Missing ${catalogPath}`);
        process.exit(1);
    }

    console.log(`[refresh_editorial] Loading ${catalogPath}...`);
    const catalog = JSON.parse(zlib.gunzipSync(fs.readFileSync(catalogPath)).toString("utf8"));
    const canonicalFonts = Array.isArray(catalog?.fonts) ? catalog.fonts : [];
    console.log(`[refresh_editorial] Loaded ${canonicalFonts.length} canonical fonts.`);

    console.log("[refresh_editorial] Fetching live Fontshare, FontsInUse, and MyFonts signals (no Google Fonts)...");
    const [fontshareSignals, fontsInUseSignals, myfontsSignals] = await Promise.all([
        fetchFontshareSignals(),
        fetchFontsInUseSignals(canonicalFonts),
        fetchMyFontsSignals(),
    ]);

    console.log(
        `[refresh_editorial] Signals fetched -> Fontshare: ${fontshareSignals.size}, FontsInUse: ${fontsInUseSignals.size}, MyFonts: ${myfontsSignals.size}`
    );

    const builderDir = path.resolve(__dirname, "..");
    const popularityAndPacks = buildPopularityAndPacks({
        canonicalFonts,
        signals: {
            fontshareSignals,
            fontsInUseSignals,
            myfontsSignals,
            arabicBoost: true,
        },
        builderDir,
    });

    const popPath = path.join(snapshotDir, "popularity_and_packs.json.gz");
    const popInfo = writeJsonGzAtomic(popPath, popularityAndPacks);

    if (fs.existsSync(manifestPath)) {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        manifest.snapshotId = new Date().toISOString().replace(/[:.]/g, "-");
        manifest.generatedAt = new Date().toISOString();
        manifest.counts = manifest.counts || {};
        manifest.counts.packs = (popularityAndPacks.packs || []).length;
        manifest.files = manifest.files || {};
        manifest.files.popularityAndPacks = popInfo;
        writeFileAtomic(manifestPath, JSON.stringify(manifest, null, 2));
    }

    const byId = new Map(canonicalFonts.map((f) => [f.canonicalId, f]));
    const topOverall = (popularityAndPacks.shelves?.popularOverall || [])
        .slice(0, 5)
        .map((id) => `${byId.get(id)?.family} (${byId.get(id)?.popularity?.score})`);
    const topArabic = (popularityAndPacks.shelves?.trendingArabic || [])
        .slice(0, 5)
        .map((id) => `${byId.get(id)?.family} (${byId.get(id)?.popularity?.score})`);

    console.log(`[refresh_editorial] Wrote ${popPath} (${popInfo.bytes} bytes, ${popularityAndPacks.packs.length} packs).`);
    console.log(`[refresh_editorial] Top 5 Overall: ${topOverall.join(", ")}`);
    console.log(`[refresh_editorial] Top 5 Trending Arabic: ${topArabic.join(", ")}`);
}

if (require.main === module) {
    main().catch((err) => {
        console.error("[refresh_editorial] Fatal:", err);
        process.exit(1);
    });
}

module.exports = { main };
