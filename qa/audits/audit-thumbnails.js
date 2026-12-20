const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const REPO_ROOT = path.resolve(__dirname, "../..");
const SNAP_DIR = path.join(REPO_ROOT, "vault_snapshots");
const OUT_FILE = path.join(REPO_ROOT, "docs", "qa", "reports", "q3-thumbnails.md");

function collectUrls() {
    const byHost = new Map();
    const seen = new Set();
    const add = (rawUrl, source) => {
        if (!rawUrl || typeof rawUrl !== "string") return;
        const u = rawUrl.trim();
        if (!/^https?:\/\//i.test(u) || seen.has(u)) return;
        let host = "";
        try {
            host = new URL(u).hostname.toLowerCase();
        } catch {
            return;
        }
        seen.add(u);
        if (!byHost.has(host)) byHost.set(host, []);
        byHost.get(host).push({ url: u, host, source });
    };

    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAP_DIR, "catalog_master.json.gz"))).toString("utf8"));
    for (const f of cat.fonts || []) {
        add(f.posterUrlFallback, "catalog.posterUrlFallback");
        if (Array.isArray(f.posterUrls)) f.posterUrls.forEach((u) => add(u, "catalog.posterUrls"));
    }

    const fdbPath = path.join(SNAP_DIR, "foundry_db.json.gz");
    if (fs.existsSync(fdbPath)) {
        const fdb = JSON.parse(zlib.gunzipSync(fs.readFileSync(fdbPath)).toString("utf8"));
        const list = Array.isArray(fdb.foundries) ? fdb.foundries : Object.values(fdb.foundries || {});
        for (const f of list) {
            add(f?.logoUrl, "foundry_db.logoUrl");
            add(f?.bannerUrl, "foundry_db.bannerUrl");
        }
    }

    const cachePath = path.join(SNAP_DIR, "foundry_lookup_cache.json");
    if (fs.existsSync(cachePath)) {
        const cache = JSON.parse(fs.readFileSync(cachePath, "utf8"));
        const entries = cache.entries || cache.foundries || cache;
        for (const v of Object.values(entries)) {
            if (v && typeof v === "object") {
                add(v.logoUrl || v.profile?.logoUrl, "foundry_cache.logoUrl");
                add(v.bannerUrl || v.profile?.bannerUrl, "foundry_cache.bannerUrl");
            }
        }
    }

    // Stratified sample up to 2,000 URLs across all domains
    const hosts = [...byHost.entries()].sort((a, b) => b[1].length - a[1].length);
    const totalAvailable = seen.size;
    const TARGET = 2000;
    const sample = [];
    // Round-robin pick so small domains are represented alongside large ones
    let round = 0;
    while (sample.length < TARGET) {
        let addedAny = false;
        for (const [, arr] of hosts) {
            if (round < arr.length) {
                sample.push(arr[round]);
                addedAny = true;
                if (sample.length >= TARGET) break;
            }
        }
        if (!addedAny) break;
        round++;
    }
    return { totalAvailable, domainCount: hosts.length, sample };
}

async function probeUrl(item) {
    const tryReq = async (method, extraHeaders = {}) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 4000);
        try {
            const res = await fetch(item.url, {
                method,
                redirect: "follow",
                signal: ctrl.signal,
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
                    ...extraHeaders,
                },
            });
            const corp = (res.headers.get("cross-origin-resource-policy") || "").toLowerCase();
            return { status: res.status, corp, error: null };
        } catch (e) {
            const code = e.name === "AbortError" ? "timeout" : (e.cause?.code || e.code || "fetch-error");
            return { status: 0, corp: "", error: code };
        } finally {
            clearTimeout(timer);
        }
    };

    let r = await tryReq("HEAD");
    if (r.status === 405 || r.status === 403 || r.status === 0) {
        r = await tryReq("GET", { Range: "bytes=0-0" });
    }
    return { ...item, ...r };
}

async function main() {
    const t0 = Date.now();
    const { totalAvailable, domainCount, sample } = collectUrls();
    const results = new Array(sample.length);
    let cursor = 0;

    const worker = async () => {
        while (cursor < sample.length) {
            const i = cursor++;
            results[i] = await probeUrl(sample[i]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(32, sample.length) }, worker));

    const stats = { ok: 0, http404: 0, http403: 0, http5xx: 0, otherHttp: 0, networkErr: 0, corpSameOrigin: 0 };
    const domainStats = new Map();
    const deadSamples = { http404: [], http403: [], http5xx: [], corpSameOrigin: [], networkErr: [] };

    for (const r of results) {
        const ds = domainStats.get(r.host) || { total: 0, ok: 0, dead: 0, corp: 0 };
        ds.total++;
        const isOk = r.status >= 200 && r.status < 300;
        const isCorpBlocked = r.corp === "same-origin";
        if (isCorpBlocked) {
            stats.corpSameOrigin++;
            ds.corp++;
            if (deadSamples.corpSameOrigin.length < 50) deadSamples.corpSameOrigin.push(`\`${r.url}\` (HTTP ${r.status}, CORP=same-origin)`);
        }
        if (isOk && !isCorpBlocked) {
            stats.ok++;
            ds.ok++;
        } else {
            ds.dead++;
            if (r.status === 404 || r.status === 410) {
                stats.http404++;
                if (deadSamples.http404.length < 50) deadSamples.http404.push(`\`${r.url}\` (${r.status}, ${r.source})`);
            } else if (r.status === 403) {
                stats.http403++;
                if (deadSamples.http403.length < 50) deadSamples.http403.push(`\`${r.url}\` (403, ${r.source})`);
            } else if (r.status >= 500) {
                stats.http5xx++;
                if (deadSamples.http5xx.length < 50) deadSamples.http5xx.push(`\`${r.url}\` (${r.status}, ${r.source})`);
            } else if (r.status > 0) {
                stats.otherHttp++;
            } else {
                stats.networkErr++;
                if (deadSamples.networkErr.length < 50) deadSamples.networkErr.push(`\`${r.url}\` (${r.error}, ${r.source})`);
            }
        }
        domainStats.set(r.host, ds);
    }

    const deadDomains = [...domainStats.entries()]
        .filter(([, d]) => d.dead > 0 || d.corp > 0)
        .sort((a, b) => (b[1].dead + b[1].corp) - (a[1].dead + a[1].corp))
        .slice(0, 40);

    const out = [
        "# Q3 Audit — Thumbnail & Poster URLs (Stratified Sample)",
        "",
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Scan time:** ${((Date.now() - t0) / 1000).toFixed(1)} s`,
        `- **Total unique external URLs found:** ${totalAvailable.toLocaleString()} across ${domainCount.toLocaleString()} domains`,
        `- **Sample checked:** ${sample.length.toLocaleString()}`,
        "",
        "## Summary Counts",
        "",
        "| Status | Count |",
        "| :--- | ---: |",
        `| OK (2xx, not CORP-blocked) | ${stats.ok.toLocaleString()} |`,
        `| HTTP 404 / 410 | ${stats.http404.toLocaleString()} |`,
        `| HTTP 403 | ${stats.http403.toLocaleString()} |`,
        `| HTTP 5xx | ${stats.http5xx.toLocaleString()} |`,
        `| Other HTTP | ${stats.otherHttp.toLocaleString()} |`,
        `| Network / Timeout / DNS | ${stats.networkErr.toLocaleString()} |`,
        `| CORP \`same-origin\` blocked | ${stats.corpSameOrigin.toLocaleString()} |`,
        "",
        "## Dead / Blocked Domain Leaderboard",
        "",
        "| Domain | Tested | OK | Dead | CORP Blocked | Dead % |",
        "| :--- | ---: | ---: | ---: | ---: | ---: |",
        ...deadDomains.map(([host, d]) => `| \`${host}\` | ${d.total} | ${d.ok} | ${d.dead} | ${d.corp} | ${((d.dead / d.total) * 100).toFixed(0)}% |`),
        "",
    ];

    for (const [label, arr] of [
        ["HTTP 404 / 410 Examples", deadSamples.http404],
        ["HTTP 403 Examples", deadSamples.http403],
        ["HTTP 5xx Examples", deadSamples.http5xx],
        ["CORP `same-origin` Blocked Examples", deadSamples.corpSameOrigin],
        ["Network / Timeout / DNS Examples", deadSamples.networkErr],
    ]) {
        out.push(`## ${label} (${arr.length} shown)`, "");
        if (arr.length === 0) out.push("_None found._", "");
        else {
            arr.forEach((s, i) => out.push(`${i + 1}. ${s}`));
            out.push("");
        }
    }

    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, out.join("\n"), "utf8");
    console.log("Q3_THUMBNAILS:", JSON.stringify({ totalAvailable, sampled: sample.length, stats, topDead: deadDomains.slice(0, 10) }));
}

main();
