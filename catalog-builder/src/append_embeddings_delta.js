#!/usr/bin/env node
"use strict";

/**
 * Incremental Visual Descriptor Embedding Appender (128-byte INT8).
 *
 * Uses the exact same `embed_worker_app` + `visualDescriptor.js` pipeline as
 * `build_embeddings.js`, but ONLY processes the canonical IDs listed in `--ids-file`.
 * Merges/replaces rows into `vault_snapshots/font_embeddings.bin` +
 * `font_embeddings_ids.json.gz` and updates `vault_snapshots/manifest.json`.
 *
 * Keeps all Electron temp/user-data files strictly under `--temp-root` (E: drive).
 */

const os = require("os");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");
const matcher = require("../../font-vault/src/shared/visualDescriptor");

const ROOT_DIR = path.resolve(__dirname, "../..");
const SNAPSHOTS_DIR = path.join(ROOT_DIR, "vault_snapshots");
const ELECTRON_CLI = path.join(ROOT_DIR, "font-vault/node_modules/electron/cli.js");
const WORKER_APP_DIR = path.join(__dirname, "embed_worker_app");

function parseArgs(argv) {
    const out = { idsFile: "", workers: 4, batchSize: 40, tempRoot: "" };
    for (const a of argv) {
        if (a.startsWith("--ids-file=")) out.idsFile = a.slice("--ids-file=".length);
        else if (a.startsWith("--workers=")) out.workers = Math.max(1, Math.min(6, Number(a.slice("--workers=".length)) || 4));
        else if (a.startsWith("--batch-size=")) out.batchSize = Math.max(8, Number(a.slice("--batch-size=".length)) || 40);
        else if (a.startsWith("--temp-root=")) out.tempRoot = a.slice("--temp-root=".length);
    }
    return out;
}

function sha256File(fp) {
    return crypto.createHash("sha256").update(fs.readFileSync(fp)).digest("hex");
}

function fmtEta(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "--:--";
    const s = Math.round(sec);
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function renderBar(label, done, total, t0, detail = "") {
    const width = 24;
    const pct = total > 0 ? Math.min(1, done / total) : 1;
    const filled = Math.round(pct * width);
    const bar = "█".repeat(filled) + "░".repeat(width - filled);
    const elapsed = Math.max(0.1, (Date.now() - t0) / 1000);
    const rate = done / elapsed;
    const eta = done > 0 && done < total ? fmtEta((total - done) / Math.max(0.01, rate)) : "00:00";
    const tail = detail ? ` | ${String(detail).slice(0, 26)}` : "";
    process.stdout.write(`\r${label} [${bar}] ${String(Math.round(pct * 100)).padStart(3)}% (${done}/${total}) ${rate.toFixed(1)}/s ETA ${eta}${tail}   `);
    if (done >= total) process.stdout.write("\n");
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!args.idsFile || !fs.existsSync(args.idsFile)) {
        throw new Error(`Missing --ids-file: ${args.idsFile}`);
    }
    const targetIds = new Set(JSON.parse(fs.readFileSync(args.idsFile, "utf8")));
    if (targetIds.size === 0) {
        console.log("[append_embeddings_delta] No IDs to embed.");
        return;
    }

    const tempRoot = args.tempRoot || path.join(process.env.KHOTOTI_V3_CACHE_DIR || path.join(os.tmpdir(), "khototi_v3_cache"), "tmp_pipeline", `embed_${Date.now()}`);
    fs.mkdirSync(tempRoot, { recursive: true });

    const t0 = Date.now();
    const catRaw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOTS_DIR, "catalog_master.json.gz"))).toString("utf8"));
    const previewsDir = path.join(SNAPSHOTS_DIR, "previews");
    const previewFiles = new Set(fs.existsSync(previewsDir) ? fs.readdirSync(previewsDir) : []);

    const jobs = [];
    for (const f of catRaw.fonts || []) {
        if (!targetIds.has(f.canonicalId)) continue;
        if (!f.previewWoff2 || /^https?:\/\//i.test(f.previewWoff2)) continue;
        const base = path.basename(f.previewWoff2);
        if (!previewFiles.has(base)) continue;
        const isAr = (f.scripts || []).some((s) => /arab/i.test(s));
        jobs.push({
            idx: jobs.length,
            cid: f.canonicalId,
            family: f.family,
            sc: isAr && (f.scripts || []).includes("Latin") ? "AR/EN" : isAr ? "AR" : "EN",
            isAr,
            woff2Path: path.join(previewsDir, base),
        });
    }

    if (jobs.length === 0) {
        console.log("[append_embeddings_delta] 0 delta fonts have local .woff2 previews; nothing to append.");
        return;
    }

    console.log(`[append_embeddings_delta] Embedding ${jobs.length} delta fonts (${jobs.filter((j) => j.isAr).length} Arabic)...`);

    let nextJobPtr = 0;
    const resultsByIdx = new Array(jobs.length);
    let completed = 0;

    const server = http.createServer((req, res) => {
        if (req.method === "GET" && req.url === "/next-batch") {
            const start = nextJobPtr;
            const end = Math.min(jobs.length, start + args.batchSize);
            nextJobPtr = end;
            res.setHeader("Content-Type", "application/json");
            if (start >= jobs.length) {
                res.end(JSON.stringify({ done: true, recallSamples: [] }));
                return;
            }
            res.end(JSON.stringify({ done: false, mode: "embed", items: jobs.slice(start, end) }));
            return;
        }
        const chunks = [];
        req.on("data", (ch) => chunks.push(ch));
        req.on("end", () => {
            try {
                const data = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
                if (req.url === "/submit-batch") {
                    const rows = data.results || [];
                    let lastCid = "";
                    for (const r of rows) {
                        resultsByIdx[r.idx] = {
                            cid: r.cid,
                            ar: r.ar,
                            vecBuf: r.vec ? Buffer.from(r.vec, "base64") : null,
                        };
                        lastCid = r.cid || lastCid;
                        completed++;
                    }
                    renderBar("  [CNN Embed]", completed, jobs.length, t0, lastCid);
                } else if (req.url === "/error") {
                    process.stderr.write(`\n[embed_worker_error] ${data.error}\n`);
                }
            } catch (e) {
                process.stderr.write(`\n[embed_server_err] ${e.message}\n`);
            }
            res.end('{"ok":true}');
        });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const serverUrl = `http://127.0.0.1:${server.address().port}`;
    const actualWorkers = Math.min(args.workers, Math.max(1, Math.ceil(jobs.length / 20)));

    const procs = [];
    for (let w = 0; w < actualWorkers; w++) {
        const ud = path.join(tempRoot, `embed_electron_${w}`);
        fs.mkdirSync(ud, { recursive: true });
        const child = spawn(process.execPath, [ELECTRON_CLI, WORKER_APP_DIR, `--user-data-dir=${ud}`], {
            env: { ...process.env, EMBED_SERVER_URL: serverUrl, TEMP: tempRoot, TMP: tempRoot, TMPDIR: tempRoot },
            stdio: ["ignore", "ignore", "pipe"],
        });
        child.stderr.on("data", (d) => {
            const s = d.toString();
            if (/WORKER|ReferenceError|SyntaxError/i.test(s)) process.stderr.write(s);
        });
        procs.push(new Promise((resolve) => child.on("close", resolve)));
    }

    await Promise.all(procs);
    server.close();
    if (completed < jobs.length) {
        renderBar("  [CNN Embed]", jobs.length, jobs.length, t0, "done");
    }

    // Load existing binary + IDs index
    const binPath = path.join(SNAPSHOTS_DIR, "font_embeddings.bin");
    const idsPath = path.join(SNAPSHOTS_DIR, "font_embeddings_ids.json.gz");
    const dim = matcher.DESC_DIM; // 128

    let existingRows = [];
    let existingBin = Buffer.alloc(0);
    if (fs.existsSync(binPath) && fs.existsSync(idsPath)) {
        const idsObj = JSON.parse(zlib.gunzipSync(fs.readFileSync(idsPath)).toString("utf8"));
        existingRows = Array.isArray(idsObj.rows) ? idsObj.rows : [];
        existingBin = fs.readFileSync(binPath);
    }

    // Collect valid new vectors
    const newVecByCid = new Map();
    for (let i = 0; i < jobs.length; i++) {
        const r = resultsByIdx[i];
        if (!r || !r.vecBuf || r.vecBuf.length !== dim) continue;
        newVecByCid.set(jobs[i].cid, {
            meta: { c: jobs[i].cid, sc: jobs[i].sc, ar: jobs[i].isAr ? 1 : 0 },
            vecBuf: r.vecBuf,
        });
    }

    // Merge: keep all existing rows (replacing any re-embedded cid in place), append genuinely new cids
    const seen = new Set();
    const outRows = [];
    const outChunks = [];
    let replaced = 0;
    let appended = 0;

    for (let i = 0; i < existingRows.length; i++) {
        const row = existingRows[i];
        const cid = row.c;
        seen.add(cid);
        if (newVecByCid.has(cid)) {
            const nv = newVecByCid.get(cid);
            outRows.push(nv.meta);
            outChunks.push(nv.vecBuf);
            replaced++;
        } else {
            outRows.push(row);
            outChunks.push(existingBin.subarray(i * dim, (i + 1) * dim));
        }
    }
    for (const [cid, nv] of newVecByCid.entries()) {
        if (seen.has(cid)) continue;
        outRows.push(nv.meta);
        outChunks.push(nv.vecBuf);
        appended++;
    }

    const mergedBin = Buffer.concat(outChunks);
    const mergedIdsGz = zlib.gzipSync(JSON.stringify({ version: 1, dim, count: outRows.length, rows: outRows }));

    const binTmp = `${binPath}.tmp`;
    const idsTmp = `${idsPath}.tmp`;
    fs.writeFileSync(binTmp, mergedBin);
    fs.renameSync(binTmp, binPath);
    fs.writeFileSync(idsTmp, mergedIdsGz);
    fs.renameSync(idsTmp, idsPath);

    // Update manifest.json preserving all existing fields
    const manifestPath = path.join(SNAPSHOTS_DIR, "manifest.json");
    if (fs.existsSync(manifestPath)) {
        const man = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        man.counts = man.counts || {};
        man.counts.embeddings = outRows.length;
        man.files = man.files || {};
        man.files.embeddingsBin = "font_embeddings.bin";
        man.files.embeddingsIds = "font_embeddings_ids.json.gz";
        man.checksums = man.checksums || {};
        man.checksums["font_embeddings.bin"] = sha256File(binPath);
        man.checksums["font_embeddings_ids.json.gz"] = sha256File(idsPath);
        const manTmp = `${manifestPath}.tmp`;
        fs.writeFileSync(manTmp, JSON.stringify(man, null, 2));
        fs.renameSync(manTmp, manifestPath);
    }

    console.log(
        `[append_embeddings_delta] DONE: embedded=${newVecByCid.size}/${jobs.length} | appended=${appended} | replaced=${replaced} | total=${outRows.length.toLocaleString()} (${((Date.now() - t0) / 1000).toFixed(1)}s)`
    );
}

main().catch((err) => {
    console.error("[append_embeddings_delta] FATAL:", err?.message || err);
    process.exit(1);
});
