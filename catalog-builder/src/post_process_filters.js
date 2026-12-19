const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { spawn } = require("child_process");
const { ensureDir, writeFileAtomic } = require("./utils");

const SNAPSHOT_DIR = path.resolve(__dirname, "..", "..", "vault_snapshots");
const PREVIEWS_DIR = path.join(SNAPSHOT_DIR, "previews");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const METRICS_PATH = path.join(SNAPSHOT_DIR, "font_metrics_enriched.json");

const KEYWORD_TAG_RULES = [
    [/\b(?:stencil|cutout)\b/i, "Stencil"],
    [/\b(?:round|rounded|soft|bubble)\b/i, "Rounded"],
    [/\b(?:vintage|retro|classic|heritage|1950|1960|1970|1980)\b/i, "Vintage"],
    [/\b(?:brush|marker|handwritten|handwriting|sketch|ink)\b/i, "Brush & Hand"],
    [/\b(?:calligraph|naskh|thuluth|diwani|ruqah|kufi|script|signature)\b/i, "Calligraphy"],
    [/\b(?:geom|grotesk|grotesque|futura|bauhaus)\b/i, "Geometric"],
    [/\b(?:editorial|book|magazine|newspaper|serif|garamond|caslon)\b/i, "Editorial"],
    [/\b(?:display|poster|headline|banner|title|hero)\b/i, "Headline"],
    [/\b(?:minimal|clean|modern|neutral|swiss|corporate)\b/i, "Clean & Branding"],
    [/\b(?:goth|blackletter|medieval|horror|heavy metal)\b/i, "Gothic & Dark"],
    [/\b(?:pixel|arcade|bitmap|tech|futur|cyber|sci-fi)\b/i, "Futuristic & Tech"],
    [/\b(?:luxury|fashion|chic|elegant|wedding)\b/i, "Luxury & Fashion"],
    [/\b(?:condensed|narrow|compressed|tall)\b/i, "Condensed"],
    [/\b(?:mono|code|terminal|typewriter)\b/i, "Code & Typewriter"],
    [/\b(?:deco|art deco|inline|outline|shadow|3d|layered)\b/i, "Decorative"],
];

function deriveFilterTags(fam, metrics) {
    const tags = new Set();
    const blob = [fam.family, fam.foundry, ...(fam.categories || []), ...(fam.arabicStyles || [])].join(" ");
    for (const [rx, label] of KEYWORD_TAG_RULES) {
        if (rx.test(blob)) tags.add(label);
    }
    if (metrics) {
        if (metrics.capsOnly) tags.add("All Caps");
        if (metrics.isVariable) tags.add("Variable");
        if (metrics.isColor) tags.add("Color");
        if (metrics.stylesCount >= 6) tags.add("Multi-Weight");
        if (metrics.widthMin === 1) tags.add("Condensed");
        if (metrics.hasTashkeel) tags.add("Tashkeel");
        if ((metrics.features || []).includes("swsh")) tags.add("Swashes");
        if ((metrics.features || []).includes("smcp")) tags.add("Small Caps");
    } else {
        if (fam.isVariable) tags.add("Variable");
        if ((fam.stylesCount || 1) >= 6) tags.add("Multi-Weight");
    }
    return Array.from(tags);
}

class PythonMetricsWorker {
    constructor(scriptPath) {
        this.scriptPath = scriptPath;
        this.pending = new Map();
        this.seq = 0;
        this.buf = "";
        this.jobsDone = 0;
        this.dead = false;
        this.proc = null;
        this._spawn();
    }
    _spawn() {
        if (this.proc) {
            try { this.proc.kill("SIGKILL"); } catch {}
        }
        this.buf = "";
        this.jobsDone = 0;
        this.dead = false;
        const p = spawn("python", [this.scriptPath], { stdio: ["pipe", "pipe", "pipe"] });
        this.proc = p;
        p.stdin.on("error", () => {});
        p.stdout.on("data", (chunk) => {
            if (this.proc !== p) return;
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
        p.on("exit", () => {
            if (this.proc !== p) return;
            this.dead = true;
            for (const cb of this.pending.values()) cb.resolve({ ok: false, error: "exit" });
            this.pending.clear();
        });
    }
    inspect(job) {
        if (this.dead || (this.jobsDone >= 300 && this.pending.size === 0)) {
            this._spawn();
        }
        const id = ++this.seq;
        this.jobsDone++;
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                if (this.pending.has(id)) {
                    this.pending.delete(id);
                    // Kill & respawn stuck worker immediately so stdout sequence never drifts
                    this._spawn();
                    resolve({ ok: false, error: "timeout" });
                }
            }, 110000);
            this.pending.set(id, {
                resolve: (v) => {
                    clearTimeout(timer);
                    resolve(v);
                },
            });
            try {
                this.proc.stdin.write(JSON.stringify({ id, ...job }) + "\n");
            } catch {
                clearTimeout(timer);
                this.pending.delete(id);
                this._spawn();
                resolve({ ok: false, error: "write_err" });
            }
        });
    }
    close() {
        try { this.proc.stdin.end(); this.proc.kill("SIGKILL"); } catch {}
    }
}

async function main() {
    const workersArg = Number((process.argv.find((a) => a.startsWith("--workers=")) || "").split("=")[1] || 6);
    const workersCount = Math.max(1, Math.min(10, workersArg));
    ensureDir(PREVIEWS_DIR);

    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOT_DIR, "catalog_master.json.gz"))));
    const fonts = cat.fonts || [];
    const byId = new Map(fonts.map((f) => [f.canonicalId, f]));

    let builderState = { version: 1, updatedAt: null, posters: {}, pHashToFile: {}, previews: {} };
    try {
        builderState = JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, "builder_state.json"), "utf8"));
    } catch {}

    let metricsMap = {};
    try {
        if (fs.existsSync(METRICS_PATH)) metricsMap = JSON.parse(fs.readFileSync(METRICS_PATH, "utf8"));
    } catch {}

    // Scan archives on disk
    const queue = [];
    for (const sub of ["vk_topic", "dafontfile", "fontshub"]) {
        const dir = path.join(ARCHIVES_ROOT, sub);
        if (!fs.existsSync(dir)) continue;
        for (const fn of fs.readdirSync(dir)) {
            if (!/\.(zip|rar|7z|ttf|otf)$/i.test(fn)) continue;
            const fullPath = path.join(dir, fn);
            try {
                if (fs.statSync(fullPath).size < 256) continue;
            } catch {
                continue;
            }
            const cid = fn.replace(/\.[^.]+$/, "");
            const fam = byId.get(cid);
            if (!fam) continue;
            const pv = builderState.previews?.[cid];
            const needsRecovery = !pv || pv.failed || !Array.isArray(pv.weightManifest) || pv.weightManifest.every((w) => !w.previewWoff2);
            if ((metricsMap[cid]?.ok || metricsMap[cid]?.error === "no_valid_fonts") && !needsRecovery) continue;
            queue.push({
                fam,
                job: {
                    archivePath: fullPath,
                    canonicalId: cid,
                    source: sub,
                    recoverDir: needsRecovery ? PREVIEWS_DIR : "",
                },
            });
        }
    }

    console.log(`[post-filters] Queued ${queue.length.toLocaleString()} archives for deep OpenType filter metrics + RAR5 preview recovery (workers=${workersCount})...`);
    const pyScript = path.join(__dirname, "extract_advanced_metrics.py");
    let cursor = 0, done = 0, ok = 0, fail = 0, recovered = 0;

    await Promise.all(
        Array.from({ length: workersCount }, async () => {
            const w = new PythonMetricsWorker(pyScript);
            try {
                while (true) {
                    const i = cursor++;
                    if (i >= queue.length) break;
                    const { fam, job } = queue[i];
                    const res = await w.inspect(job);
                    if (res && res.ok) {
                        const { recoveredWeightManifest, id, ...cleanMetrics } = res;
                        cleanMetrics.tags = deriveFilterTags(fam, cleanMetrics);
                        metricsMap[fam.canonicalId] = cleanMetrics;
                        ok++;
                        if (Array.isArray(recoveredWeightManifest) && recoveredWeightManifest.length > 0) {
                            builderState.previews[fam.canonicalId] = {
                                done: true,
                                stylesCount: res.stylesCount,
                                isVariable: res.isVariable,
                                supportsArabic: res.supportsArabic,
                                weightManifest: recoveredWeightManifest,
                            };
                            recovered++;
                        }
                    } else {
                        metricsMap[fam.canonicalId] = { ok: false, error: res?.error || "fail", tags: deriveFilterTags(fam, null) };
                        fail++;
                    }
                    done++;
                    if (done % 500 === 0) {
                        writeFileAtomic(METRICS_PATH, JSON.stringify(metricsMap));
                        if (recovered > 0) {
                            builderState.updatedAt = new Date().toISOString();
                            writeFileAtomic(path.join(SNAPSHOT_DIR, "builder_state.json"), JSON.stringify(builderState));
                        }
                        console.log(`[post-filters] ${done}/${queue.length} (ok=${ok}, fail=${fail}, recoveredWoff2=${recovered})`);
                    }
                }
            } finally {
                w.close();
            }
        })
    );

    // Derive keyword/category tags for all remaining fonts without archives too
    for (const fam of fonts) {
        if (!metricsMap[fam.canonicalId]) {
            metricsMap[fam.canonicalId] = { ok: false, tags: deriveFilterTags(fam, null) };
        }
    }

    writeFileAtomic(METRICS_PATH, JSON.stringify(metricsMap));
    if (recovered > 0) {
        builderState.updatedAt = new Date().toISOString();
        writeFileAtomic(path.join(SNAPSHOT_DIR, "builder_state.json"), JSON.stringify(builderState));
    }
    console.log(`[post-filters] DONE! total=${fonts.length.toLocaleString()}, archiveMetricsOk=${ok}, fail=${fail}, recoveredWoff2=${recovered}`);
}

main().catch((e) => {
    console.error("[post-filters] FATAL:", e);
    process.exit(1);
});
