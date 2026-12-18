#!/usr/bin/env node
/**
 * Fetches all font posts from Psdly (category=30, ~4,394 fonts) via WP REST API
 * cleanly and incrementally into raw_cache/external/psdly.json.
 */
const fs = require("fs");
const path = require("path");
const { ensureDir, writeFileAtomic, fetchJsonSafe, runWithConcurrency } = require("../utils");

function decodeHtml(str = "") {
    return String(str)
        .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&ndash;|&mdash;/g, "-")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function cleanFamilyName(rawTitle = "") {
    let s = decodeHtml(rawTitle);
    s = s.replace(/\s+(?:free\s+download|font\s+download|font\s+family|typeface|font\s+duo|font\s+bundle)$/i, "").trim();
    const parts = s.split(/\s+[-\u2013\u2014]\s+/);
    if (parts.length > 1 && parts[0].trim().length >= 2 && parts[0].trim().length <= 45) {
        return parts[0].trim();
    }
    return s;
}

async function fetchPsdly({ maxPages = 0 } = {}) {
    const outDir = path.resolve(__dirname, "..", "..", "raw_cache", "external");
    ensureDir(outDir);
    const outFile = path.join(outDir, "psdly.json");
    const stateFile = path.join(outDir, "psdly_state.json");

    let existing = [];
    if (fs.existsSync(outFile)) {
        try {
            const p = JSON.parse(fs.readFileSync(outFile, "utf8"));
            if (Array.isArray(p.entries)) existing = p.entries;
        } catch {}
    }
    const byId = new Map(existing.map((e) => [e.postId || e.url, e]));

    // Probe page 1 to read total pages
    const ua = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" };
    const headRes = await fetch("https://www.psdly.to/wp-json/wp/v2/posts?categories=30&per_page=100&page=1", {
        headers: ua,
        signal: AbortSignal.timeout(20000),
    });
    if (!headRes.ok) throw new Error(`Psdly API HTTP ${headRes.status}`);
    const totalPages = Number(headRes.headers.get("x-wp-totalpages") || 44);
    const totalPosts = Number(headRes.headers.get("x-wp-total") || 0);
    const page1 = await headRes.json();

    const ingestPosts = (posts) => {
        for (const p of posts) {
            if (!p?.id || !p?.link) continue;
            const html = p.content?.rendered || "";
            const img = html.match(/<img[^>]+src="([^"]+)"/i)?.[1] || "";
            const title = decodeHtml(p.title?.rendered || "");
            const family = cleanFamilyName(title);
            if (!family) continue;

            const cats = [];
            if (/serif/i.test(title) && !/sans/i.test(title)) cats.push("Serif");
            if (/sans/i.test(title)) cats.push("Sans Serif");
            if (/script|handwritten|signature|brush|callig/i.test(title)) cats.push("Script");
            if (/display|poster|retro|vintage|bold/i.test(title)) cats.push("Display");

            byId.set(p.id, {
                postId: p.id,
                family,
                fullTitle: title,
                source: "psdly",
                sourceLabel: "Psdly",
                categories: cats,
                url: p.link,
                pageUrl: p.link,
                posterUrl: img,
                downloadType: "external_page",
            });
        }
    };

    ingestPosts(page1);
    const targetPages = maxPages > 0 ? Math.min(totalPages, maxPages) : totalPages;
    const pageNums = [];
    for (let pg = 2; pg <= targetPages; pg++) pageNums.push(pg);

    let donePages = 1;
    await runWithConcurrency(pageNums, 4, async (pg) => {
        try {
            const posts = await fetchJsonSafe(
                `https://www.psdly.to/wp-json/wp/v2/posts?categories=30&per_page=100&page=${pg}`,
                { timeoutMs: 20000 }
            );
            ingestPosts(posts);
        } catch {}
        donePages++;
        if (donePages % 10 === 0 || donePages === targetPages) {
            console.log(`[psdly] pages ${donePages}/${targetPages} -> ${byId.size} entries`);
        }
    });

    const entries = Array.from(byId.values());
    writeFileAtomic(
        outFile,
        JSON.stringify({
            source: "psdly",
            fetchedAt: new Date().toISOString(),
            totalReported: totalPosts,
            totalPages,
            entries,
        })
    );
    writeFileAtomic(
        stateFile,
        JSON.stringify({ updatedAt: new Date().toISOString(), totalEntries: entries.length, pagesFetched: targetPages })
    );
    return { totalReported: totalPosts, savedEntries: entries.length, outFile };
}

if (require.main === module) {
    const maxArg = process.argv.find((a) => a.startsWith("--max-pages="));
    const maxPages = maxArg ? Number(maxArg.split("=")[1] || 0) : 0;
    fetchPsdly({ maxPages })
        .then((r) => console.log("PSDLY_OK", r))
        .catch((e) => {
            console.error("PSDLY_ERR", e.message);
            process.exit(1);
        });
}

module.exports = { fetchPsdly };
