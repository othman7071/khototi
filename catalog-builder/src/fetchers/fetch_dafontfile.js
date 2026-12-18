#!/usr/bin/env node
/**
 * Fetches all fonts from DafontFile (https://dafontfile.org/, ~1,759 fonts).
 * Uses Electron's Chromium network stack (session.defaultSession.fetch) when
 * launched under Electron (clean TLS pass without 520s), and auto-relaunches
 * itself under ../font-vault/node_modules/.bin/electron.cmd if invoked via Node.
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { ensureDir, writeFileAtomic, runWithConcurrency } = require("../utils");

// Auto-relaunch inside Electron if invoked under plain Node and local Electron exists
if (!process.versions.electron && !process.env.DAFONT_NO_RELAUNCH) {
    const electronBin = path.resolve(
        __dirname,
        "..",
        "..",
        "..",
        "font-vault",
        "node_modules",
        ".bin",
        process.platform === "win32" ? "electron.cmd" : "electron"
    );
    if (fs.existsSync(electronBin)) {
        const env = { ...process.env };
        delete env.ELECTRON_RUN_AS_NODE;
        if (env.PATH) env.PATH = env.PATH.replace(/"/g, "");
        const child = spawn(electronBin, [__filename, ...process.argv.slice(2)], {
            env,
            stdio: "inherit",
            shell: process.platform === "win32",
        });
        child.on("exit", (code) => process.exit(code || 0));
        return;
    }
}

function decodeHtml(str = "") {
    return String(str)
        .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function cleanDafontFamily(rawTitle = "") {
    return decodeHtml(rawTitle)
        .replace(/\s+(?:Font\s+Family|Font\s+Free|Free\s+Font|Typeface|Font)$/i, "")
        .trim();
}

async function runFetcher() {
    const electronSession = process.versions.electron ? require("electron").session.defaultSession : null;
    const doFetch = async (url, retries = 3) => {
        for (let attempt = 0; attempt <= retries; attempt++) {
            try {
                const res = electronSession
                    ? await electronSession.fetch(url)
                    : await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) });
                if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}`);
                return res;
            } catch (err) {
                if (attempt === retries) throw err;
                await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
            }
        }
    };

    const maxArg = process.argv.find((a) => a.startsWith("--max-pages="));
    const resArg = process.argv.find((a) => a.startsWith("--resolve-limit="));
    const maxPages = maxArg ? Number(maxArg.split("=")[1] || 0) : 0;
    const resolveLimit = resArg ? Number(resArg.split("=")[1] || 0) : 0;

    const outDir = path.resolve(__dirname, "..", "..", "raw_cache", "external");
    ensureDir(outDir);
    const outFile = path.join(outDir, "dafontfile.json");

    const byId = new Map();
    if (fs.existsSync(outFile)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(outFile, "utf8"));
            for (const e of parsed.entries || []) {
                byId.set(e.postId || e.pageUrl || e.url, e);
            }
        } catch {}
    }

    const ingestWpPosts = (posts) => {
        for (const p of posts) {
            if (!p?.id || !p?.link) continue;
            const prev = byId.get(p.id) || {};
            const html = p.content?.rendered || "";
            const title = decodeHtml(p.title?.rendered || "");
            const family = cleanDafontFamily(title);
            const img = prev.posterUrl || html.match(/<img[^>]+src="([^"]+)"/i)?.[1] || "";
            const designer =
                prev.foundry ||
                html.match(/Designer Name[\s\S]{0,160}?<td[^>]*>([\s\S]*?)<\/td>/i)?.[1]?.replace(/<[^>]+>/g, "").trim() ||
                "";

            byId.set(p.id, {
                postId: p.id,
                family,
                foundry: designer,
                source: "dafontfile",
                sourceLabel: "DafontFile",
                categories: [],
                url: prev.url || p.link,
                pageUrl: p.link,
                posterUrl: img,
                downloadType: prev.downloadType || "external_page",
                passwordHint: prev.passwordHint ?? "dafontfile.org",
                directResolved: Boolean(prev.directResolved),
            });
        }
    };

    const fields = "id,link,title,content";
    const firstRes = await doFetch(`https://dafontfile.org/wp-json/wp/v2/posts?per_page=50&page=1&_fields=${fields}`);
    if (!firstRes.ok) throw new Error(`DafontFile page 1 HTTP ${firstRes.status}`);
    const totalPages = Number(firstRes.headers.get("x-wp-totalpages") || 36);
    const totalReported = Number(firstRes.headers.get("x-wp-total") || 0);
    ingestWpPosts(await firstRes.json());

    const targetPages = maxPages > 0 ? Math.min(totalPages, maxPages) : totalPages;
    const pageNums = [];
    for (let pg = 2; pg <= targetPages; pg++) pageNums.push(pg);

    let wpDone = 1;
    await runWithConcurrency(pageNums, 4, async (pg) => {
        try {
            const r = await doFetch(`https://dafontfile.org/wp-json/wp/v2/posts?per_page=50&page=${pg}&_fields=${fields}`);
            if (r.ok) ingestWpPosts(await r.json());
        } catch {}
        wpDone++;
        if (wpDone % 10 === 0 || wpDone === targetPages) {
            console.log(`[dafontfile] WP index ${wpDone}/${targetPages} -> ${byId.size} posts`);
        }
    });

    writeFileAtomic(
        outFile,
        JSON.stringify({
            source: "dafontfile",
            fetchedAt: new Date().toISOString(),
            totalReported: totalReported || byId.size,
            entries: Array.from(byId.values()),
        })
    );
    console.log(`[dafontfile] WP index saved (${byId.size} fonts). Resolving direct .otf/.zip links…`);

    let toResolve = Array.from(byId.values()).filter((e) => !e.directResolved);
    if (resolveLimit > 0) toResolve = toResolve.slice(0, resolveLimit);

    let done = 0;
    let directHits = 0;
    await runWithConcurrency(toResolve, 5, async (item) => {
        try {
            const r = await doFetch(item.pageUrl);
            if (r.ok) {
                const html = await r.text();
                const dl =
                    html.match(/href="(https?:\/\/dafontfile\.org\/wp-content\/uploads\/fontfile\/[^"]+)"/i)?.[1] ||
                    html.match(/href="([^"]+)"[^>]*custom-download-button/i)?.[1] ||
                    html.match(/custom-download-button[^>]*href="([^"]+)"/i)?.[1];
                const ogImg = html.match(/property="og:image"\s+content="([^"]+)"/i)?.[1];
                if (ogImg && !item.posterUrl) item.posterUrl = ogImg;
                if (dl && /\.(?:otf|ttf|zip|rar|7z|woff2?)(?:\?|$)/i.test(dl)) {
                    item.url = dl;
                    item.downloadType = "direct_archive";
                    item.passwordHint = /\.zip$/i.test(dl) || /\.rar$/i.test(dl) ? "dafontfile.org" : null;
                    directHits++;
                }
                item.directResolved = true;
            }
        } catch {}
        done++;
        if (done % 100 === 0 || done === toResolve.length) {
            console.log(`[dafontfile] resolved ${done}/${toResolve.length} (${directHits} direct files)`);
            writeFileAtomic(
                outFile,
                JSON.stringify({
                    source: "dafontfile",
                    fetchedAt: new Date().toISOString(),
                    totalReported: totalReported || byId.size,
                    entries: Array.from(byId.values()),
                })
            );
        }
    });

    const entries = Array.from(byId.values());
    const result = {
        totalReported: totalReported || entries.length,
        savedEntries: entries.length,
        directCount: entries.filter((e) => e.downloadType === "direct_archive").length,
        outFile,
    };
    console.log("DAFONTFILE_OK", result);
    return result;
}

if (process.versions.electron) {
    const { app } = require("electron");
    app.whenReady().then(() =>
        runFetcher()
            .catch((e) => {
                console.error("DAFONTFILE_ERR", e.message);
                process.exitCode = 1;
            })
            .finally(() => app.quit())
    );
} else {
    runFetcher().catch((e) => {
        console.error("DAFONTFILE_ERR", e.message);
        process.exit(1);
    });
}
