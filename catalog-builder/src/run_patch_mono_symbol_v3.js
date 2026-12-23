#!/usr/bin/env node
"use strict";

/**
 * Phase U1 — Resumable Driver for Deterministic isMonospace & isSymbolOrIcon Patch.
 *
 * Reads local font sources (vault_db.json + E:\Othman\khototi_archives + Windows Fonts +
 * local_ingested.json) strictly read-only, runs parallel fontTools workers
 * (patch_mono_symbol_v3.py), and writes vault_snapshots/font_metrics_v3_patch.json
 * WITHOUT mutating vault_snapshots/font_metrics_v2.json.
 *
 * Usage:
 *   node catalog-builder/src/run_patch_mono_symbol_v3.js --cids-file=<manifest.json> --output=vault_snapshots/font_metrics_v3_patch_pilot.json --workers=6
 *   node catalog-builder/src/run_patch_mono_symbol_v3.js --workers=6   (full resumable 61.4k sweep)
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { spawn } = require("child_process");
const { ensureDir, writeFileAtomic } = require("./utils");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const SNAPSHOT_DIR = path.join(ROOT_DIR, "vault_snapshots");
const CATALOG_PATH = path.join(SNAPSHOT_DIR, "catalog_master.json.gz");
const METRICS_V2_PATH = path.join(SNAPSHOT_DIR, "font_metrics_v2.json");
const DEFAULT_OUT_PATH = path.join(SNAPSHOT_DIR, "font_metrics_v3_patch.json");
const ARCHIVES_ROOT = process.env.KHOTOTI_ARCHIVES_DIR || "E:\\Othman\\khototi_archives";
const VAULT_DB_PATH = path.join(process.env.APPDATA || "", "AdobeFontVault", "vault_db.json");
const LOCAL_INGESTED_PATH = path.join(ROOT_DIR, "catalog-builder", "raw_cache", "local_ingested.json");
const RAW_CACHE_DIR = path.join(ROOT_DIR, "catalog-builder", "raw_cache");
const WIN_FONTS_DIRS = [
    "C:\\Windows\\Fonts",
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Windows", "Fonts"),
];
const PY_WORKER_PATH = path.join(__dirname, "patch_mono_symbol_v3.py");
const PAUSE_FILE = path.join(ROOT_DIR, "catalog-builder", "cache", "PAUSE_U1");

let stopRequested = false;
process.on("SIGINT", () => {
    if (stopRequested) process.exit(130);
    stopRequested = true;
    console.log("\n[patch-v3] Pause requested — saving checkpoint after in-flight jobs...");
});
process.on("SIGTERM", () => {
    stopRequested = true;
});

function getArg(name, fallback = "") {
    const prefix = `--${name}=`;
    const hit = process.argv.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : fallback;
}

function normKey(str) {
    return String(str || "")
        .toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
}

class PythonPatchWorker {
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
        p.stderr.on("data", () => {});
        p.on("exit", () => {
            if (this.proc !== p) return;
            this.dead = true;
            for (const cb of this.pending.values()) cb.resolve({ ok: false, error: "worker_exit" });
            this.pending.clear();
        });
    }
    analyze(job) {
        if (this.dead || (this.jobsDone >= 400 && this.pending.size === 0)) {
            this._spawn();
        }
        const id = ++this.seq;
        this.jobsDone++;
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                if (this.pending.has(id)) {
                    this.pending.delete(id);
                    this._spawn();
                    resolve({ ok: false, error: "timeout" });
                }
            }, 90000);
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

function buildSourceIndex() {
    const archiveByCid = new Map();
    for (const sub of ["vk_topic", "fontshub", "dafontfile"]) {
        const dir = path.join(ARCHIVES_ROOT, sub);
        if (!fs.existsSync(dir)) continue;
        for (const fn of fs.readdirSync(dir)) {
            if (!/\.(zip|rar|7z|ttf|otf|ttc)$/i.test(fn)) continue;
            const cid = fn.replace(/\.[^.]+$/, "");
            if (!archiveByCid.has(cid)) {
                archiveByCid.set(cid, {
                    source: sub,
                    archivePath: path.join(dir, fn),
                    fontPaths: [],
                    resolvedFrom: path.join(dir, fn),
                });
            }
        }
    }

    const vaultByCid = new Map();
    const vaultByNorm = new Map();
    if (fs.existsSync(VAULT_DB_PATH)) {
        try {
            const vdb = JSON.parse(fs.readFileSync(VAULT_DB_PATH, "utf8"));
            for (const fam of vdb.families || []) {
                const fps = (fam.faces || [])
                    .map((fc) => fc && fc.file_path)
                    .filter((fp) => fp && fs.existsSync(fp));
                if (!fps.length) continue;
                const entry = {
                    source: "vault_db",
                    archivePath: "",
                    fontPaths: fps,
                    resolvedFrom: fps[0],
                };
                if (fam.canonicalId && !vaultByCid.has(fam.canonicalId)) vaultByCid.set(fam.canonicalId, entry);
                const nk = normKey(fam.family);
                if (nk && !vaultByNorm.has(nk)) vaultByNorm.set(nk, entry);
            }
        } catch {}
    }

    const winByNorm = new Map();
    for (const dir of WIN_FONTS_DIRS) {
        if (!fs.existsSync(dir)) continue;
        for (const fn of fs.readdirSync(dir)) {
            if (!/\.(ttf|otf|ttc)$/i.test(fn)) continue;
            const stem = normKey(fn.replace(/\.[^.]+$/, ""));
            if (!stem) continue;
            const full = path.join(dir, fn);
            if (!winByNorm.has(stem)) winByNorm.set(stem, []);
            winByNorm.get(stem).push(full);
        }
    }

    const localIngByCid = new Map();
    if (fs.existsSync(LOCAL_INGESTED_PATH)) {
        try {
            const raw = JSON.parse(fs.readFileSync(LOCAL_INGESTED_PATH, "utf8"));
            const arr = Array.isArray(raw) ? raw : (raw.fonts || raw.families || []);
            for (const rec of arr) {
                if (!rec?.canonicalId || !rec.localArchive) continue;
                const full = path.isAbsolute(rec.localArchive)
                    ? rec.localArchive
                    : path.join(RAW_CACHE_DIR, rec.localArchive);
                if (fs.existsSync(full)) {
                    localIngByCid.set(rec.canonicalId, {
                        source: "local_ingested",
                        archivePath: full,
                        fontPaths: [],
                        resolvedFrom: full,
                    });
                }
            }
        } catch {}
    }

    function resolve(font, metricsRec) {
        const cid = font.canonicalId;
        const archHit = archiveByCid.get(cid) || localIngByCid.get(cid) || null;
        const nk = normKey(font.family);
        const vaultHit = vaultByCid.get(cid) || (nk ? vaultByNorm.get(nk) : null) || null;
        const winHit = (!archHit && !vaultHit && nk) ? (winByNorm.get(nk) || null) : null;

        if (archHit || vaultHit || winHit) {
            const source = (vaultHit && archHit)
                ? `vault_db+${archHit.source}`
                : vaultHit
                    ? "vault_db"
                    : archHit
                        ? archHit.source
                        : "windows_fonts";
            return {
                source,
                archivePath: archHit ? archHit.archivePath : "",
                fontPaths: vaultHit ? vaultHit.fontPaths : (winHit || []),
                resolvedFrom: vaultHit ? vaultHit.resolvedFrom : (archHit ? archHit.resolvedFrom : winHit[0]),
            };
        }

        // Fallback to resolvedFrom recorded in font_metrics_v2.json
        const rf = metricsRec?.resolvedFrom || "";
        if (rf && fs.existsSync(rf)) {
            const isDirect = /\.(ttf|otf|ttc)$/i.test(rf);
            return {
                source: isDirect ? "metrics_direct" : "metrics_archive",
                archivePath: isDirect ? "" : rf,
                fontPaths: isDirect ? [rf] : [],
                resolvedFrom: rf,
            };
        }
        return null;
    }

    return { resolve };
}

async function main() {
    const workersCount = Math.max(1, Math.min(12, Number(getArg("workers", "6")) || 6));
    const cidsFile = getArg("cids-file", "");
    const outPath = path.resolve(getArg("output", DEFAULT_OUT_PATH));
    const force = process.argv.includes("--force");

    ensureDir(path.dirname(outPath));

    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
    const fonts = cat.fonts || [];
    const byCid = new Map(fonts.map((f) => [f.canonicalId, f]));

    const metricsV2 = fs.existsSync(METRICS_V2_PATH)
        ? JSON.parse(fs.readFileSync(METRICS_V2_PATH, "utf8"))
        : {};

    let targetCids = null;
    if (cidsFile) {
        const raw = JSON.parse(fs.readFileSync(path.resolve(cidsFile), "utf8"));
        if (Array.isArray(raw)) {
            targetCids = raw.map((x) => (typeof x === "string" ? x : x.canonicalId)).filter(Boolean);
        } else if (Array.isArray(raw.ids)) {
            targetCids = raw.ids;
        }
    }

    let existing = {};
    if (!force && fs.existsSync(outPath)) {
        try {
            existing = JSON.parse(fs.readFileSync(outPath, "utf8"));
        } catch {
            existing = {};
        }
    }

    const sourceIdx = buildSourceIndex();
    const queue = [];
    const candidateCids = targetCids || fonts.map((f) => f.canonicalId);
    let skippedDone = 0;
    let unresolvable = 0;

    for (const cid of candidateCids) {
        if (!force && existing[cid] && existing[cid].ok !== undefined) {
            skippedDone++;
            continue;
        }
        const font = byCid.get(cid);
        if (!font) continue;
        const src = sourceIdx.resolve(font, metricsV2[cid]);
        if (!src) {
            unresolvable++;
            continue;
        }
        queue.push({ cid, font, src });
    }

    console.log(
        `[patch-v3] targets=${candidateCids.length} | cached=${skippedDone} | pending=${queue.length} | unresolvable=${unresolvable} | workers=${workersCount}`
    );

    const t0 = Date.now();
    let done = 0;
    let okCount = 0;
    let monoCount = 0;
    let symCount = 0;
    let nextIdx = 0;
    let lastSaveCount = 0;

    const workers = [];
    for (let i = 0; i < Math.min(workersCount, Math.max(1, queue.length)); i++) {
        workers.push(new PythonPatchWorker(PY_WORKER_PATH));
    }

    const saveCheckpoint = () => {
        writeFileAtomic(outPath, JSON.stringify(existing, null, 2));
        lastSaveCount = done;
    };

    async function workerLoop(worker) {
        while (true) {
            if (stopRequested || fs.existsSync(PAUSE_FILE)) return;
            const idx = nextIdx++;
            if (idx >= queue.length) return;
            const item = queue[idx];
            const res = await worker.analyze({
                canonicalId: item.cid,
                source: item.src.source,
                archivePath: item.src.archivePath,
                fontPaths: item.src.fontPaths,
                resolvedFrom: item.src.resolvedFrom,
            });
            delete res.id;
            existing[item.cid] = res;
            done++;
            if (res.ok) {
                okCount++;
                if (res.isMonospace) monoCount++;
                if (res.isSymbolOrIcon) symCount++;
            }
            if (done % 50 === 0 || done === queue.length) {
                const elapsed = Math.max(0.1, (Date.now() - t0) / 1000);
                const rate = done / elapsed;
                const etaMin = ((queue.length - done) / Math.max(0.1, rate)) / 60;
                console.log(
                    `[patch-v3] ${done}/${queue.length} | ok=${okCount} | mono=${monoCount} | sym=${symCount} | ${rate.toFixed(1)} fonts/s | ETA ${etaMin.toFixed(1)}m`
                );
            }
            if (done - lastSaveCount >= 500) {
                saveCheckpoint();
            }
        }
    }

    if (queue.length > 0) {
        await Promise.all(workers.map((w) => workerLoop(w)));
    }
    for (const w of workers) w.close();

    saveCheckpoint();

    // Summary across all targetCids
    let totOk = 0;
    let totMono = 0;
    let totSym = 0;
    for (const cid of candidateCids) {
        const r = existing[cid];
        if (!r || !r.ok) continue;
        totOk++;
        if (r.isMonospace) totMono++;
        if (r.isSymbolOrIcon) totSym++;
    }
    const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(
        `[patch-v3] DONE in ${elapsedSec}s -> ${outPath} | totalOk=${totOk}/${candidateCids.length} | isMonospace=${totMono} | isSymbolOrIcon=${totSym}`
    );
    if (stopRequested || fs.existsSync(PAUSE_FILE)) {
        console.log("[patch-v3] PAUSED cleanly. Run again to resume.");
        process.exit(2);
    }
}

main().catch((err) => {
    console.error("[patch-v3] FATAL:", err);
    process.exit(1);
});
