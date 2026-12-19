const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { spawn, execSync } = require("child_process");
const { slugifyFamilyKey } = require("./utils");
const { loadMasterFoundryCatalog, resolveFoundryAndCatalogMeta } = require("./foundryResolver");
const {
    VEND_ID_MAP,
    isGarbageFoundry,
    cleanCopyrightOrEntity,
    extractBehanceUrl,
    extractUrlDomainFoundry,
    loadOrBuildVerifiedFoundries,
    matchVerifiedFoundry,
} = require("./verified_foundries");

const SNAPSHOTS_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOTS_DIR, "catalog_master.json.gz");
const ENRICHED_PATH = path.join(SNAPSHOTS_DIR, "foundry_enriched.json");
const LOOKUP_CACHE_PATH = path.join(SNAPSHOTS_DIR, "foundry_lookup_cache.json");
const VERIFIED_INDEX_PATH = path.join(SNAPSHOTS_DIR, "verified_foundries_index.json");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function parseArgs() {
    const argv = process.argv.slice(2);
    const args = {
        watch: argv.includes("--watch"),
        once: argv.includes("--once") || !argv.includes("--watch"),
        workers: 4,
        pollMs: 25000,
        fiuBudgetPerCycle: 60,
        maxFiuTotal: 4000,
    };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--workers" && argv[i + 1]) args.workers = Math.max(1, Number(argv[++i]) || 4);
        if (argv[i] === "--fiu-budget" && argv[i + 1]) {
            const v = Number(argv[++i]);
            if (Number.isFinite(v)) args.fiuBudgetPerCycle = Math.max(0, v);
        }
        if (argv[i] === "--fiu-max" && argv[i + 1]) {
            const v = Number(argv[++i]);
            if (Number.isFinite(v)) args.maxFiuTotal = Math.max(0, v);
        }
    }
    return args;
}

class PythonMetaWorker {
    constructor(scriptPath) {
        this.proc = spawn("python", [scriptPath], { stdio: ["pipe", "pipe", "pipe"] });
        this.pending = new Map();
        this.seq = 0;
        this.buf = "";
        this.dead = false;

        this.proc.stdout.on("data", (chunk) => {
            this.buf += chunk.toString("utf8");
            let idx;
            while ((idx = this.buf.indexOf("\n")) >= 0) {
                const line = this.buf.slice(0, idx).trim();
                this.buf = this.buf.slice(idx + 1);
                if (!line) continue;
                try {
                    const res = JSON.parse(line);
                    const cb = this.pending.get(res.id);
                    if (cb) {
                        this.pending.delete(res.id);
                        cb.resolve(res);
                    }
                } catch {}
            }
        });
        this.proc.on("exit", () => {
            this.dead = true;
            for (const cb of this.pending.values()) cb.resolve({ ok: false, error: "worker_exit" });
            this.pending.clear();
        });
    }

    inspect(archivePath, source) {
        if (this.dead) return Promise.resolve({ ok: false, error: "worker_dead" });
        const id = ++this.seq;
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                if (this.pending.has(id)) {
                    this.pending.delete(id);
                    resolve({ ok: false, error: "timeout" });
                }
            }, 25000);
            this.pending.set(id, {
                resolve: (val) => {
                    clearTimeout(timer);
                    resolve(val);
                },
            });
            try {
                this.proc.stdin.write(JSON.stringify({ id, path: archivePath, source }) + "\n");
            } catch {
                clearTimeout(timer);
                this.pending.delete(id);
                resolve({ ok: false, error: "write_failed" });
            }
        });
    }

    close() {
        try {
            this.proc.stdin.end();
            this.proc.kill();
        } catch {}
    }
}

function isParallelDownloaderAlive() {
    try {
        const out = execSync(
            'powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter \\"Name=\'node.exe\'\\").CommandLine"',
            { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }
        );
        return /run_parallel_r2\.js|prepare_r2_pipeline\.js/i.test(out);
    } catch {
        return false;
    }
}

function loadJsonSafe(p, fallback) {
    try {
        if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {}
    return fallback;
}

function writeJsonAtomic(p, obj) {
    const tmp = p + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, p);
}

function decodeHtmlEntities(s) {
    return String(s || "")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#039;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .trim();
}

function extractArchiveBehanceAndMirrors(fam) {
    let behanceUrl = "";
    const blobs = [fam.description || "", fam.pageUrl || ""];
    if (Array.isArray(fam.mirrors)) {
        for (const m of fam.mirrors) {
            if (m.pageUrl) blobs.push(m.pageUrl);
            if (m.url) blobs.push(m.url);
        }
    }
    for (const b of blobs) {
        const found = extractBehanceUrl(b);
        if (found) {
            behanceUrl = found;
            break;
        }
    }
    return behanceUrl;
}

function resolveCandidate({ fam, meta, masterCat, verifiedIndex }) {
    const out = {
        foundry: "",
        foundryTier: 0,
        verifiedFoundry: false,
        foundrySource: "",
        designer: "",
        foundryUrl: "",
        behanceUrl: extractArchiveBehanceAndMirrors(fam),
        internalFamily: meta?.preferredFamily || meta?.family || "",
    };

    if (meta) {
        for (const fld of [meta.vendorUrl, meta.designerUrl, meta.copyright]) {
            const b = extractBehanceUrl(fld);
            if (b) {
                out.behanceUrl = out.behanceUrl || b;
                break;
            }
        }
        const rawUrl = [meta.vendorUrl, meta.designerUrl].find((u) => /^https?:\/\//i.test(u || "") || /^www\./i.test(u || ""));
        if (rawUrl) {
            out.foundryUrl = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`;
        }
    }

    // 1. Check verified catalog / curated dictionaries by family name (and OpenType family if available)
    const namesToTry = [fam.family];
    if (out.internalFamily && slugifyFamilyKey(out.internalFamily) !== slugifyFamilyKey(fam.family)) {
        namesToTry.push(out.internalFamily);
    }

    for (const nm of namesToTry) {
        const resolved = resolveFoundryAndCatalogMeta(nm, masterCat);
        const fsHit = verifiedIndex?.fontshareBySlug?.[slugifyFamilyKey(nm)];
        if (fsHit && fsHit.foundry) {
            out.foundry = fsHit.foundry;
            out.foundryTier = 3;
            out.verifiedFoundry = true;
            out.foundrySource = "Fontshare";
            return out;
        }
        if (resolved.foundry && !isGarbageFoundry(resolved.foundry)) {
            const vf = matchVerifiedFoundry(resolved.foundry, verifiedIndex);
            out.foundry = vf ? vf.name : resolved.foundry;
            out.foundryTier = 3;
            out.verifiedFoundry = true;
            out.foundrySource = "CatalogRegistry";
            if (!out.foundryUrl && vf?.url) out.foundryUrl = vf.url;
            return out;
        }
    }

    // 2. OpenType internal metadata (highest signal per downloaded binary)
    if (meta) {
        const vend = String(meta.achVendID || "").trim().toUpperCase();
        if (vend && VEND_ID_MAP[vend]) {
            out.foundry = VEND_ID_MAP[vend];
            out.foundryTier = 3;
            out.verifiedFoundry = true;
            out.foundrySource = "OpenTypeVendID";
        }

        const domFoundry = extractUrlDomainFoundry(meta.vendorUrl) || extractUrlDomainFoundry(meta.designerUrl);
        if (!out.foundry && domFoundry) {
            out.foundry = domFoundry;
            out.foundryTier = 3;
            out.verifiedFoundry = true;
            out.foundrySource = "OpenTypeDomain";
        }

        const cleanDes = cleanCopyrightOrEntity(meta.designer);
        if (cleanDes) out.designer = cleanDes;

        const cleanMfg = cleanCopyrightOrEntity(meta.manufacturer);
        const cleanCopy = cleanCopyrightOrEntity(meta.copyright);

        for (const [cand, srcLabel] of [
            [cleanMfg, "OpenTypeMfg"],
            [cleanCopy, "OpenTypeCopyright"],
            [cleanDes, "OpenTypeDesigner"],
        ]) {
            if (!cand || isGarbageFoundry(cand)) continue;
            const vf = matchVerifiedFoundry(cand, verifiedIndex);
            if (vf) {
                out.foundry = vf.name;
                out.foundryTier = 3;
                out.verifiedFoundry = true;
                out.foundrySource = srcLabel + "+Verified";
                if (!out.foundryUrl && vf.url) out.foundryUrl = vf.url;
                break;
            } else if (!out.foundry) {
                out.foundry = cand;
                out.foundryTier = 2;
                out.verifiedFoundry = false;
                out.foundrySource = srcLabel;
            }
        }
    }

    // 3. Fallback to cleaned catalog/post foundry string (e.g. VK "by Studio", DafontFile author)
    if (!out.foundry && fam.foundry && !isGarbageFoundry(fam.foundry)) {
        const cleaned = cleanCopyrightOrEntity(fam.foundry) || fam.foundry.trim();
        if (!isGarbageFoundry(cleaned)) {
            const vf = matchVerifiedFoundry(cleaned, verifiedIndex);
            if (vf) {
                out.foundry = vf.name;
                out.foundryTier = 3;
                out.verifiedFoundry = true;
                out.foundrySource = "SourceFoundry+Verified";
                if (!out.foundryUrl && vf.url) out.foundryUrl = vf.url;
            } else {
                out.foundry = cleaned;
                out.foundryTier = cleaned.includes(" ") || cleaned.length >= 5 ? 2 : 1;
                out.verifiedFoundry = false;
                out.foundrySource = "SourcePost";
            }
        }
    }

    if (!out.foundryUrl && out.behanceUrl) {
        out.foundryUrl = out.behanceUrl;
    }
    return out;
}

function isStrictFiuMatch(targetSlug, fiuSlug) {
    if (!targetSlug || !fiuSlug) return false;
    if (fiuSlug === targetSlug) return true;
    if (fiuSlug.length >= 4 && targetSlug.startsWith(fiuSlug + "-")) return true;
    return new RegExp(`^${targetSlug}-(?:pro|std|sans|serif|mono|display|text|arabic)$`).test(fiuSlug);
}

function applyFiuHitToRecord(rec, hit, verifiedIndex) {
    const keepExistingFoundry = rec.foundry && (rec.foundryTier >= 3 && /OpenTypeVendID|OpenTypeDomain|Fontshare|CatalogRegistry/.test(rec.foundrySource || ""));
    const finalFoundry = keepExistingFoundry ? rec.foundry : (hit.foundry || rec.foundry || "");
    const vf = finalFoundry ? matchVerifiedFoundry(finalFoundry, verifiedIndex) : null;
    const finalUrl = keepExistingFoundry
        ? (rec.foundryUrl || vf?.url || hit.url)
        : (vf?.url || hit.url || rec.foundryUrl || "");
    return {
        ...rec,
        foundry: finalFoundry,
        foundryTier: 3,
        verifiedFoundry: true,
        foundrySource: rec.foundry ? `${rec.foundrySource}+FontsInUse` : "FontsInUse",
        designer: rec.designer || hit.designer || "",
        fontsInUseCount: hit.usesCount || 1,
        fontsInUseUrl: hit.url,
        foundryUrl: finalUrl,
    };
}

async function queryFontsInUse(familyName) {
    const cleanQ = String(familyName || "")
        .replace(/\b(?:pro|std|lt|mt|arabic|vf|variable|condensed|regular|bold|font|superfamily|complete|collection|family)\b/gi, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!cleanQ || cleanQ.length < 3) return { status: "skip" };
    const targetSlug = slugifyFamilyKey(cleanQ);
    if (!targetSlug || targetSlug.length < 3) return { status: "skip" };

    try {
        const sr = await fetch(`https://fontsinuse.com/search?terms=${encodeURIComponent(cleanQ)}`, {
            headers: { "User-Agent": UA },
            signal: AbortSignal.timeout(10000),
        });
        if (sr.status === 429) return { status: "ratelimit" };
        if (!sr.ok) return { status: "miss" };
        const html = await sr.text();
        const mainIdx = html.indexOf("<main") >= 0 ? html.indexOf("<main") : 0;
        const mainChunk = html.slice(mainIdx);
        const rx = /href="(\/typefaces\/(\d+)\/([a-z0-9-]+))"[\s\S]{0,220}?(?:title="([\d,]+)\s+Uses"|(<\/li>))/gi;
        let bestPath = "";
        let searchUsesCount = 0;
        let m;
        while ((m = rx.exec(mainChunk)) !== null) {
            const p = m[1];
            const fiuSlug = m[3];
            if (isStrictFiuMatch(targetSlug, fiuSlug)) {
                bestPath = p;
                if (m[4]) searchUsesCount = Number(m[4].replace(/,/g, "")) || 0;
                break;
            }
        }
        if (!bestPath) return { status: "miss" };

        const dr = await fetch(`https://fontsinuse.com${bestPath}`, {
            headers: { "User-Agent": UA },
            signal: AbortSignal.timeout(10000),
        });
        if (dr.status === 429) return { status: "ratelimit" };
        if (!dr.ok) return { status: "miss" };
        const dh = await dr.text();

        const ogDesc = decodeHtmlEntities(
            dh.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/i)?.[1] || ""
        );
        const foundryMatch = ogDesc.match(/Foundry:\s*([^.;\n]+)/i);
        const designerMatch = ogDesc.match(/Type Designers?:\s*([^.\n]+?)(?:\.\s*Foundry:|$)/i);
        const h1Idx = dh.indexOf("<h1");
        const headerUsesMatch = h1Idx >= 0 ? dh.slice(h1Idx, h1Idx + 2500).match(/(\d[\d,]*)\s+Uses?\b/i) : null;
        const usesCount = searchUsesCount || (headerUsesMatch ? Number(headerUsesMatch[1].replace(/,/g, "")) || 1 : 1);

        const fiuFoundry = foundryMatch ? foundryMatch[1].split(",")[0].trim() : "";
        const fiuDesigner = designerMatch ? designerMatch[1].trim() : "";
        return {
            status: "hit",
            foundry: isGarbageFoundry(fiuFoundry) ? "" : fiuFoundry,
            designer: isGarbageFoundry(fiuDesigner) ? "" : fiuDesigner,
            usesCount,
            url: `https://fontsinuse.com${bestPath}`,
        };
    } catch {
        return { status: "error" };
    }
}

function scanArchivesOnDisk(famBySlug) {
    const found = [];
    const cutoff = Date.now() - 3500;
    for (const sub of ["vk_topic", "dafontfile", "fontshub"]) {
        const dir = path.join(ARCHIVES_ROOT, sub);
        if (!fs.existsSync(dir)) continue;
        let files = [];
        try {
            files = fs.readdirSync(dir);
        } catch {
            continue;
        }
        for (const fn of files) {
            if (!/\.(zip|rar|7z|ttf|otf)$/i.test(fn)) continue;
            const fullPath = path.join(dir, fn);
            try {
                const st = fs.statSync(fullPath);
                if (st.size < 256 || st.mtimeMs > cutoff) continue;
            } catch {
                continue;
            }
            const baseSlug = fn.replace(/\.[^.]+$/, "");
            const fam = famBySlug.get(baseSlug);
            if (fam) {
                found.push({ fam, archivePath: fullPath, source: sub });
            }
        }
    }
    return found;
}

async function runArchiveInspectionQueue(items, enrichedMap, famBySlug, masterCat, verifiedIndex, workersCount, onCheckpoint) {
    if (items.length === 0) return { ok: 0, fail: 0 };
    const pyScript = path.join(__dirname, "extract_font_meta.py");
    let idx = 0;
    let done = 0;
    let ok = 0;
    let fail = 0;

    const workers = Array.from({ length: workersCount }, async () => {
        const worker = new PythonMetaWorker(pyScript);
        try {
            while (true) {
                const i = idx++;
                if (i >= items.length) break;
                const { fam, archivePath, source } = items[i];
                const res = await worker.inspect(archivePath, source);
                const prev = enrichedMap[fam.canonicalId] || {};
                if (res && res.ok && res.meta) {
                    const resolved = resolveCandidate({ fam, meta: res.meta, masterCat, verifiedIndex });
                    enrichedMap[fam.canonicalId] = {
                        ...prev,
                        ...resolved,
                        foundry: resolved.foundry || prev.foundry || "",
                        foundryTier: Math.max(resolved.foundryTier || 0, prev.foundryTier || 0),
                        verifiedFoundry: Boolean(resolved.verifiedFoundry || prev.verifiedFoundry),
                        foundrySource:
                            (resolved.foundryTier || 0) >= (prev.foundryTier || 0) && resolved.foundry
                                ? resolved.foundrySource
                                : prev.foundrySource || resolved.foundrySource,
                        designer: resolved.designer || prev.designer || "",
                        foundryUrl: resolved.foundryUrl || prev.foundryUrl || "",
                        behanceUrl: resolved.behanceUrl || prev.behanceUrl || "",
                        achVendID: res.meta.achVendID || "",
                        inspectedArchive: true,
                    };
                    ok++;
                } else {
                    enrichedMap[fam.canonicalId] = {
                        ...prev,
                        inspectedArchive: true,
                        inspectError: res?.error || "failed",
                    };
                    fail++;
                }
                done++;
                if (done % 250 === 0) {
                    onCheckpoint(done, items.length, ok, fail);
                }
            }
        } finally {
            worker.close();
        }
    });

    await Promise.all(workers);
    return { ok, fail };
}

function summarize(enrichedMap) {
    let total = 0,
        tier3 = 0,
        tier2 = 0,
        tier1 = 0,
        unattributed = 0,
        inspected = 0,
        behanceLinks = 0,
        fiuHits = 0;
    for (const rec of Object.values(enrichedMap)) {
        total++;
        if (rec.foundryTier >= 3) tier3++;
        else if (rec.foundryTier === 2) tier2++;
        else if (rec.foundryTier === 1) tier1++;
        else unattributed++;
        if (rec.inspectedArchive) inspected++;
        if (rec.behanceUrl) behanceLinks++;
        if (rec.fontsInUseUrl) fiuHits++;
    }
    return { total, tier3, tier2, tier1, unattributed, inspected, behanceLinks, fiuHits };
}

async function main() {
    const args = parseArgs();
    console.log("[foundry-watcher] starting...", { watch: args.watch, workers: args.workers, archivesRoot: ARCHIVES_ROOT });

    const catGz = fs.readFileSync(CATALOG_PATH);
    const catalog = JSON.parse(zlib.gunzipSync(catGz));
    const fonts = catalog.fonts || [];
    const famBySlug = new Map();
    for (const f of fonts) {
        famBySlug.set(f.canonicalId, f);
    }

    const masterCat = loadMasterFoundryCatalog();
    const verifiedIndex = await loadOrBuildVerifiedFoundries(VERIFIED_INDEX_PATH, masterCat);
    const enrichedMap = loadJsonSafe(ENRICHED_PATH, {});
    const lookupCache = loadJsonSafe(LOOKUP_CACHE_PATH, { fiu: {}, updatedAt: null });

    // Pass 1: Fast catalog sweep over all ~69k canonical entries
    let pass1Updated = 0;
    for (const fam of fonts) {
        const cur = enrichedMap[fam.canonicalId];
        if (cur && cur.inspectedArchive) continue;
        const resolved = resolveCandidate({ fam, meta: null, masterCat, verifiedIndex });
        if (
            !cur ||
            resolved.foundryTier > (cur.foundryTier || 0) ||
            (resolved.foundry && !cur.foundry) ||
            (cur.foundry && isGarbageFoundry(cur.foundry))
        ) {
            enrichedMap[fam.canonicalId] = {
                ...(cur || {}),
                ...resolved,
            };
            pass1Updated++;
        }
    }
    writeJsonAtomic(ENRICHED_PATH, enrichedMap);
    console.log("[foundry-watcher] Pass 1 catalog sweep complete:", { pass1Updated, ...summarize(enrichedMap) });

    // Build FontsInUse priority candidate queue (multi-style downloaded or high-value families not yet FIU-checked)
    const fiuCandidates = fonts
        .slice()
        .sort((a, b) => (b.stylesCount || 1) - (a.stylesCount || 1) || (b.popularity?.score || 0) - (a.popularity?.score || 0));

    let fiuTotalDoneThisRun = 0;
    let fiuCooldownUntil = 0;
    let idleTicksWithoutArchives = 0;

    while (true) {
        // Pass 2: Inspect any uninspected archives currently on disk
        const onDisk = scanArchivesOnDisk(famBySlug);
        const pendingArchives = onDisk.filter(({ fam }) => !enrichedMap[fam.canonicalId]?.inspectedArchive);

        if (pendingArchives.length > 0) {
            idleTicksWithoutArchives = 0;
            console.log(
                `[foundry-watcher] Inspecting ${pendingArchives.length} new/uninspected archives on E: (${onDisk.length} total on disk)...`
            );
            const res = await runArchiveInspectionQueue(
                pendingArchives,
                enrichedMap,
                famBySlug,
                masterCat,
                verifiedIndex,
                args.workers,
                (done, total, ok, fail) => {
                    writeJsonAtomic(ENRICHED_PATH, enrichedMap);
                    console.log(`[foundry-watcher]   archive progress ${done}/${total} (ok=${ok}, fail=${fail})`);
                }
            );
            writeJsonAtomic(ENRICHED_PATH, enrichedMap);
            console.log("[foundry-watcher] Batch inspected:", res, summarize(enrichedMap));
        } else {
            idleTicksWithoutArchives++;
        }

        // Pass 3: Polite FontsInUse enrichment slice (prioritize downloaded or multi-style unresolved fonts)
        if (args.fiuBudgetPerCycle > 0 && fiuTotalDoneThisRun < args.maxFiuTotal && Date.now() > fiuCooldownUntil) {
            let ran = 0;
            for (const fam of fiuCandidates) {
                if (ran >= args.fiuBudgetPerCycle || fiuTotalDoneThisRun >= args.maxFiuTotal) break;
                const rec = enrichedMap[fam.canonicalId] || {};
                const qKey = slugifyFamilyKey(rec.internalFamily || fam.family);
                if (!qKey) continue;

                // Prioritize fonts that are either downloaded OR multi-style OR lack verified Tier-3 attribution
                const shouldLookup =
                    rec.inspectedArchive || (fam.stylesCount || 1) >= 4 || (rec.foundryTier || 0) < 3;
                if (!shouldLookup) continue;

                if (lookupCache.fiu[qKey]) {
                    const cached = lookupCache.fiu[qKey];
                    if (cached.status === "hit" && !rec.fontsInUseUrl) {
                        enrichedMap[fam.canonicalId] = applyFiuHitToRecord(rec, cached, verifiedIndex);
                    }
                    continue;
                }

                const fiuRes = await queryFontsInUse(rec.internalFamily || fam.family);
                ran++;
                fiuTotalDoneThisRun++;
                if (fiuRes.status === "ratelimit") {
                    fiuCooldownUntil = Date.now() + 90000;
                    console.log("[foundry-watcher] FontsInUse HTTP 429 cooldown 90s");
                    break;
                }
                lookupCache.fiu[qKey] = fiuRes;
                if (fiuRes.status === "hit") {
                    enrichedMap[fam.canonicalId] = applyFiuHitToRecord(rec, fiuRes, verifiedIndex);
                }
                await new Promise((r) => setTimeout(r, 450));
            }
            if (ran > 0) {
                lookupCache.updatedAt = new Date().toISOString();
                writeJsonAtomic(ENRICHED_PATH, enrichedMap);
                writeJsonAtomic(LOOKUP_CACHE_PATH, lookupCache);
                console.log(`[foundry-watcher] FIU batch (+${ran}):`, summarize(enrichedMap));
            }
        }

        if (!args.watch) break;

        const downloaderAlive = isParallelDownloaderAlive();
        if (!downloaderAlive && idleTicksWithoutArchives >= 2) {
            console.log("[foundry-watcher] Downloader finished and 0 new archives pending. Exiting watch loop cleanly.");
            break;
        }
        await new Promise((r) => setTimeout(r, args.pollMs));
    }

    writeJsonAtomic(ENRICHED_PATH, enrichedMap);
    writeJsonAtomic(LOOKUP_CACHE_PATH, lookupCache);
    console.log("[foundry-watcher] FINAL SUMMARY:", summarize(enrichedMap));
}

main().catch((err) => {
    console.error("[foundry-watcher] Fatal:", err);
    process.exit(1);
});
