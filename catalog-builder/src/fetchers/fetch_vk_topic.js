#!/usr/bin/env node
/**
 * Fetches FONToMASS VK topic (https://vk.ru/topic-178186634_39300099) cleanly
 * from embedded `window.cur.apiPrefetchCache` (`board.getComments`).
 * Resumable via vk_state.json (`lastPageCompleted`, newest -> oldest) so each
 * run checkpoints every 20 pages and never re-fetches already indexed pages.
 */
const fs = require("fs");
const path = require("path");
const { ensureDir, writeFileAtomic, fetchTextSafe, runWithConcurrency } = require("../utils");

function parseVkFontPost(comment) {
    const atts = Array.isArray(comment?.attachments) ? comment.attachments : [];
    const docs = atts.filter((a) => a.type === "doc" && a.doc?.url && /\.(?:zip|rar|7z|otf|ttf)$/i.test(a.doc.title || a.doc.ext || ""));
    if (docs.length === 0) return [];

    const photos = atts
        .filter((a) => a.type === "photo" && a.photo?.orig_photo?.url)
        .map((a) => a.photo.orig_photo.url);

    const rawText = String(comment.text || "").trim();
    const firstLine = rawText.split(/\r?\n/)[0] || "";
    const foundryMatch = rawText.match(/(?:\(c\)|©|by)\s*([^\n(·|—-]+)/i);
    let foundry = foundryMatch ? foundryMatch[1].replace(/\s*[-—].*$/, "").trim().slice(0, 48) : "";
    const byMatch = !foundry ? firstLine.match(/\s+by\s+(.+)$/i) : null;
    if (byMatch) foundry = byMatch[1].replace(/\.$/, "").trim().slice(0, 48);
    const stylesMatch = rawText.match(/(\d+)\s*x\s*(?:OTF|TTF|WOFF)/i);
    const stylesCount = stylesMatch ? Number(stylesMatch[1]) : 1;

    const out = [];
    for (const d of docs) {
        const doc = d.doc;
        let family = firstLine
            .replace(/(?:\(c\)|©|\(o\)).*$/i, "")
            .replace(/\s+by\s+.+$/i, "")
            .replace(/\s*(?:Font\s+Family|Typeface|Font\s+Set|Font\s+Pair)$/i, "")
            .trim();
        if (!family || family.length < 2) {
            family = String(doc.title || "")
                .replace(/\.(?:zip|rar|7z|otf|ttf)$/i, "")
                .replace(/[._]+/g, " ")
                .trim();
        }
        if (!family || /bundle|pack\s+\d+|collection/i.test(family) && family.length > 60) {
            // Keep packs searchable too, just trim overly long lines
            family = family.slice(0, 72);
        }

        const isArabic = /arabic|عرب|كوفي|نسخ|رقعة|ديواني|ثلث/i.test(`${family} ${rawText}`);
        const cats = [];
        if (/serif/i.test(rawText) && !/sans/i.test(rawText)) cats.push("Serif");
        if (/sans/i.test(rawText)) cats.push("Sans Serif");
        if (/script|brush|callig|hand/i.test(rawText)) cats.push("Script");
        if (/display|poster|stencil|black/i.test(rawText)) cats.push("Display");
        if (/mono/i.test(rawText)) cats.push("Monospace");

        out.push({
            vkCommentId: comment.id,
            vkDocId: `${doc.owner_id}_${doc.id}`,
            family,
            foundry,
            stylesCount: Math.max(1, stylesCount),
            fileName: doc.title || "",
            fileExt: doc.ext || "",
            fileBytes: Number(doc.size || 0),
            scripts: isArabic ? ["Arabic", "Latin"] : ["Latin"],
            categories: cats,
            source: "vk_topic",
            sourceLabel: "VK FONToMASS",
            url: doc.url,
            pageUrl: `https://vk.ru/topic-178186634_39300099?post=${comment.id}`,
            posterUrls: photos,
            downloadType: "direct_archive",
            passwordHint: null,
        });
    }
    return out;
}

async function fetchVkPage(offset) {
    const html = await fetchTextSafe(`https://vk.ru/topic-178186634_39300099?offset=${offset}`, { timeoutMs: 20000 });
    const m = html.match(/window\.cur\.apiPrefetchCache\s*=\s*(\[\{[\s\S]*?\}\]);/);
    if (!m) throw new Error(`VK offset ${offset}: missing apiPrefetchCache`);
    const cache = JSON.parse(m[1]);
    const commentsCall = cache.find((x) => x.method === "board.getComments");
    return {
        totalCount: Number(commentsCall?.response?.count || 0),
        items: commentsCall?.response?.items || [],
    };
}

async function fetchVkTopic({ maxPages = 150, direction = "newest" } = {}) {
    const outDir = path.resolve(__dirname, "..", "..", "raw_cache", "external");
    ensureDir(outDir);
    const outFile = path.join(outDir, "vk_topic.json");
    const stateFile = path.join(outDir, "vk_state.json");

    const byKey = new Map();
    if (fs.existsSync(outFile)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(outFile, "utf8"));
            for (const e of parsed.entries || []) byKey.set(e.vkDocId || e.url, e);
        } catch {}
    }

    let state = { visitedOffsets: [] };
    if (fs.existsSync(stateFile)) {
        try {
            state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
        } catch {}
    }
    const visitedSet = new Set(state.visitedOffsets || []);

    const first = await fetchVkPage(0);
    const totalCount = first.totalCount || 65311;
    const lastOffset = Math.floor(Math.max(0, totalCount - 1) / 20) * 20;

    // Build offset list (newest-first so latest uploads arrive immediately, or oldest-first)
    const allOffsets = [];
    if (direction === "oldest") {
        for (let off = 0; off <= lastOffset; off += 20) allOffsets.push(off);
    } else {
        for (let off = lastOffset; off >= 0; off -= 20) allOffsets.push(off);
    }

    const pendingOffsets = allOffsets.filter((off) => !visitedSet.has(off));
    const batchOffsets = maxPages > 0 ? pendingOffsets.slice(0, maxPages) : pendingOffsets;

    console.log(
        `[vk_topic] total posts: ${totalCount.toLocaleString()}, cached: ${byKey.size.toLocaleString()}, pending pages: ${pendingOffsets.length}, fetching this run: ${batchOffsets.length}`
    );

    let done = 0;
    let consecutiveErrors = 0;

    await runWithConcurrency(batchOffsets, 8, async (off) => {
        if (consecutiveErrors >= 12) return;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const { items } = await fetchVkPage(off);
                for (const c of items) {
                    for (const entry of parseVkFontPost(c)) {
                        byKey.set(entry.vkDocId || entry.url, entry);
                    }
                }
                visitedSet.add(off);
                consecutiveErrors = 0;
                break;
            } catch (err) {
                if (attempt === 1) consecutiveErrors++;
                await new Promise((r) => setTimeout(r, 700));
            }
        }
        done++;
        if (done % 40 === 0 || done === batchOffsets.length) {
            console.log(`[vk_topic] pages ${done}/${batchOffsets.length} -> ${byKey.size.toLocaleString()} font files indexed`);
            writeFileAtomic(
                outFile,
                JSON.stringify({
                    source: "vk_topic",
                    topicUrl: "https://vk.ru/topic-178186634_39300099",
                    totalComments: totalCount,
                    entries: Array.from(byKey.values()),
                })
            );
            writeFileAtomic(
                stateFile,
                JSON.stringify({
                    updatedAt: new Date().toISOString(),
                    totalComments: totalCount,
                    visitedOffsets: Array.from(visitedSet),
                })
            );
        }
    });

    const entries = Array.from(byKey.values());
    writeFileAtomic(
        outFile,
        JSON.stringify({
            source: "vk_topic",
            topicUrl: "https://vk.ru/topic-178186634_39300099",
            totalComments: totalCount,
            entries,
        })
    );
    writeFileAtomic(
        stateFile,
        JSON.stringify({
            updatedAt: new Date().toISOString(),
            totalComments: totalCount,
            visitedOffsets: Array.from(visitedSet),
        })
    );

    return {
        totalComments: totalCount,
        pagesVisitedTotal: visitedSet.size,
        pagesTotal: allOffsets.length,
        savedEntries: entries.length,
        outFile,
    };
}

if (require.main === module) {
    const pagesArg = process.argv.find((a) => a.startsWith("--pages="));
    const allFlag = process.argv.includes("--all");
    const maxPages = allFlag ? 0 : pagesArg ? Number(pagesArg.split("=")[1] || 150) : 150;
    fetchVkTopic({ maxPages })
        .then((r) => console.log("VK_OK", r))
        .catch((e) => {
            console.error("VK_ERR", e.message);
            process.exit(1);
        });
}

module.exports = { fetchVkTopic };
