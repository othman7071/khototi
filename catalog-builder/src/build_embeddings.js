#!/usr/bin/env node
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
    const out = { limit: 0, testRecall: false, dumpTrainDir: "", cnnCkpt: "", batchSize: 150, workers: 5 };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--limit") out.limit = Number(argv[++i]) || 0;
        else if (argv[i] === "--test-recall") out.testRecall = true;
        else if (argv[i] === "--dump-train") out.dumpTrainDir = String(argv[++i] || "");
        else if (argv[i] === "--cnn-ckpt") out.cnnCkpt = String(argv[++i] || "");
        else if (argv[i] === "--batch") out.batchSize = Number(argv[++i]) || 150;
        else if (argv[i] === "--workers") out.workers = Math.max(1, Math.min(8, Number(argv[++i]) || 5));
    }
    return out;
}

function sha256File(fp) {
    return crypto.createHash("sha256").update(fs.readFileSync(fp)).digest("hex");
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const t0 = Date.now();

    const catRaw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SNAPSHOTS_DIR, "catalog_master.json.gz"))).toString("utf8"));
    const previewsDir = path.join(SNAPSHOTS_DIR, "previews");
    const previewFiles = new Set(fs.existsSync(previewsDir) ? fs.readdirSync(previewsDir) : []);

    let jobs = [];
    for (const f of catRaw.fonts || []) {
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

    if (args.limit > 0) {
        // Ensure balanced Arabic + English sample when testing with --limit
        const arJobs = jobs.filter((j) => j.isAr).slice(0, Math.ceil(args.limit / 3));
        const enJobs = jobs.filter((j) => !j.isAr).slice(0, args.limit - arJobs.length);
        jobs = [...arJobs, ...enJobs].map((j, i) => ({ ...j, idx: i }));
    }

    console.log(`[build_embeddings] Queued ${jobs.length.toLocaleString()} local .woff2 fonts (${jobs.filter((j) => j.isAr).length} Arabic, workers=${args.workers})...`);

    let pyInferProc = null;
    const inferPort = 18942 + Math.floor(Math.random() * 500);
    if (args.cnnCkpt) {
        pyInferProc = spawn("python", [path.join(__dirname, "train_font_cnn.py"), "--infer-ckpt", args.cnnCkpt, "--port", String(inferPort)], {
            stdio: ["ignore", "pipe", "pipe"],
        });
        await new Promise((resolve, reject) => {
            let errOut = "";
            const to = setTimeout(() => reject(new Error("CUDA infer server startup timeout")), 30000);
            pyInferProc.stdout.on("data", (d) => {
                const s = d.toString();
                process.stdout.write(s);
                if (s.includes("listening")) {
                    clearTimeout(to);
                    resolve();
                }
            });
            pyInferProc.stderr.on("data", (d) => { errOut += d.toString(); });
            pyInferProc.on("exit", (code) => {
                if (code !== 0) {
                    clearTimeout(to);
                    reject(new Error(`CUDA server exited ${code}: ${errOut}`));
                }
            });
        });
    }

    async function runCudaInferenceBatch(rawFramesBuf) {
        const res = await fetch(`http://127.0.0.1:${inferPort}/infer`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream", "Content-Length": String(rawFramesBuf.length) },
            body: rawFramesBuf,
        });
        if (!res.ok) throw new Error(`CUDA infer HTTP ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
    }

    let nextJobPtr = 0;
    const resultsByIdx = new Array(jobs.length);
    let completed = 0;
    let lastLog = Date.now();
    let recallEvalResolve = null;

    const recallSamples = args.testRecall
        ? [
              ...jobs.filter((j) => j.isAr).slice(0, 20),
              ...jobs.filter((j) => !j.isAr).slice(0, 20),
          ]
        : [];

    const server = http.createServer((req, res) => {
        if (req.method === "GET" && req.url === "/next-batch") {
            const start = nextJobPtr;
            const end = Math.min(jobs.length, start + args.batchSize);
            nextJobPtr = end;
            res.setHeader("Content-Type", "application/json");
            if (start >= jobs.length) {
                const payload = recallEvalResolve && !recallEvalResolve.sent
                    ? { done: true, recallSamples }
                    : { done: true, recallSamples: [] };
                if (recallEvalResolve && !recallEvalResolve.sent) recallEvalResolve.sent = true;
                res.end(JSON.stringify(payload));
                return;
            }
            const workerMode = args.dumpTrainDir ? "dump-train" : args.cnnCkpt ? "dump-raw" : "embed";
            res.end(JSON.stringify({ done: false, mode: workerMode, items: jobs.slice(start, end) }));
            return;
        }

        const chunks = [];
        req.on("data", (ch) => { chunks.push(ch); });
        req.on("end", async () => {
            try {
                const body = Buffer.concat(chunks).toString("utf8");
                const data = JSON.parse(body || "{}");
                if (req.url === "/submit-batch") {
                    const rows = data.results || [];
                    if (args.dumpTrainDir) {
                        for (const r of rows) {
                            resultsByIdx[r.idx] = {
                                cid: r.cid,
                                ar: r.ar,
                                stripBufs: (r.strips || []).map((s) => Buffer.from(s, "base64")),
                            };
                            completed++;
                        }
                    } else if (args.cnnCkpt && rows.length > 0) {
                        const rawFrames = Buffer.concat(rows.map((r) => Buffer.from(r.raw, "base64")));
                        const embAll = await runCudaInferenceBatch(rawFrames);
                        for (let i = 0; i < rows.length; i++) {
                            const r = rows[i];
                            resultsByIdx[r.idx] = {
                                cid: r.cid,
                                ar: r.ar,
                                vecBuf: embAll.slice(i * matcher.DESC_DIM, (i + 1) * matcher.DESC_DIM),
                            };
                            completed++;
                        }
                    } else {
                        for (const r of rows) {
                            resultsByIdx[r.idx] = {
                                cid: r.cid,
                                ar: r.ar,
                                vecBuf: Buffer.from(r.vec, "base64"),
                            };
                            completed++;
                        }
                    }
                    if (Date.now() - lastLog > 2000) {
                        const rate = Math.round(completed / Math.max(0.1, (Date.now() - t0) / 1000));
                        console.log(`[build_embeddings] ${completed.toLocaleString()} / ${jobs.length.toLocaleString()} (${rate} fonts/s)`);
                        lastLog = Date.now();
                    }
                } else if (req.url === "/submit-recall") {
                    if (recallEvalResolve) recallEvalResolve.done(data);
                } else if (req.url === "/error") {
                    console.error("[worker_error]", data.error);
                }
            } catch (e) {
                console.error("[server_parse_err]", e.message);
            }
            res.end('{"ok":true}');
        });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const serverUrl = `http://127.0.0.1:${port}`;

    let recallPromise = null;
    if (args.testRecall) {
        recallPromise = new Promise((resolve) => {
            recallEvalResolve = { sent: false, done: resolve };
        });
    }

    const procs = [];
    for (let w = 0; w < args.workers; w++) {
        const child = spawn(process.execPath, [ELECTRON_CLI, WORKER_APP_DIR], {
            env: { ...process.env, EMBED_SERVER_URL: serverUrl },
            stdio: ["ignore", "pipe", "pipe"],
        });
        child.stdout.on("data", (d) => process.stdout.write(d));
        child.stderr.on("data", (d) => {
            const s = d.toString();
            if (/WORKER|Error|ReferenceError|SyntaxError/i.test(s)) process.stderr.write(s);
        });
        procs.push(
            new Promise((resolve) => {
                child.on("close", resolve);
            })
        );
    }

    await Promise.all(procs);
    const recallData = recallPromise ? await recallPromise : null;
    server.close();
    if (pyInferProc) {
        try { pyInferProc.kill(); } catch {}
    }

    if (args.dumpTrainDir) {
        fs.mkdirSync(args.dumpTrainDir, { recursive: true });
        const frameSize = matcher.NORM_W * matcher.NORM_H; // 14336 bytes
        const trainMeta = [];
        const chunks = [];
        for (let i = 0; i < jobs.length; i++) {
            const r = resultsByIdx[i];
            if (!r || !r.stripBufs || r.stripBufs.length !== 3) continue;
            if (r.stripBufs.some((b) => b.length !== frameSize)) continue;
            for (const b of r.stripBufs) chunks.push(b);
            trainMeta.push({ c: r.cid, ar: r.ar, f: jobs[i].family });
        }
        const binBuf = Buffer.concat(chunks);
        fs.writeFileSync(path.join(args.dumpTrainDir, "train_strips.bin"), binBuf);
        fs.writeFileSync(path.join(args.dumpTrainDir, "train_meta.json"), JSON.stringify({ w: matcher.NORM_W, h: matcher.NORM_H, fonts: trainMeta }));
        console.log(`[build_embeddings] Dumped ${trainMeta.length} fonts x 3 strips (${(binBuf.length / 1048576).toFixed(2)} MB) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        return;
    }

    // Pack valid embeddings
    const valid = [];
    for (let i = 0; i < jobs.length; i++) {
        const r = resultsByIdx[i];
        if (!r || !r.vecBuf || r.vecBuf.length !== matcher.DESC_DIM) continue;
        valid.push({ job: jobs[i], r });
    }

    const embBin = Buffer.allocUnsafe(valid.length * matcher.DESC_DIM);
    const idsMeta = [];
    for (let i = 0; i < valid.length; i++) {
        valid[i].r.vecBuf.copy(embBin, i * matcher.DESC_DIM);
        idsMeta.push({
            c: valid[i].job.cid,
            sc: valid[i].job.sc,
            ar: valid[i].job.isAr ? 1 : 0,
        });
    }

    if (args.testRecall && recallData) {
        const embI8 = new Int8Array(embBin.buffer, embBin.byteOffset, embBin.length);
        const evalGroup = (samples, label, scriptFilter) => {
            let t1 = 0, t5 = 0, t10 = 0, totalMs = 0;
            for (const s of samples) {
                const qF32 = new Float32Array(s.f32);
                const m0 = Date.now();
                const matches = matcher.matchQueryAgainstIndex(qF32, embI8, idsMeta, { script: scriptFilter, topK: 10 });
                totalMs += Date.now() - m0;
                const rank = matches.findIndex((m) => m.meta.c === s.cid);
                if (rank === 0) t1++;
                if (rank >= 0 && rank < 5) t5++;
                if (rank >= 0 && rank < 10) t10++;
            }
            const n = Math.max(1, samples.length);
            console.log(`[RECALL ${label} (N=${samples.length})] Top-1: ${t1}/${samples.length} (${Math.round((t1/n)*100)}%) | Top-5: ${t5}/${samples.length} (${Math.round((t5/n)*100)}%) | Top-10: ${t10}/${samples.length} (${Math.round((t10/n)*100)}%) | AvgQuery: ${(totalMs/n).toFixed(2)}ms`);
        };
        evalGroup(recallData.arSamples || [], "ARABIC (unseen word)", "AR");
        evalGroup(recallData.enSamples || [], "ENGLISH (unseen word)", "EN");
        return;
    }

    const binPath = path.join(SNAPSHOTS_DIR, "font_embeddings.bin");
    const idsPath = path.join(SNAPSHOTS_DIR, "font_embeddings_ids.json.gz");
    fs.writeFileSync(binPath, embBin);
    fs.writeFileSync(idsPath, zlib.gzipSync(JSON.stringify({ version: 1, dim: matcher.DESC_DIM, count: valid.length, rows: idsMeta })));

    // Update manifest.json with embeddings checksums & counts
    const manifestPath = path.join(SNAPSHOTS_DIR, "manifest.json");
    if (fs.existsSync(manifestPath)) {
        const man = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        man.counts = man.counts || {};
        man.counts.embeddings = valid.length;
        man.files = man.files || {};
        man.files.embeddingsBin = "font_embeddings.bin";
        man.files.embeddingsIds = "font_embeddings_ids.json.gz";
        man.checksums = man.checksums || {};
        man.checksums["font_embeddings.bin"] = sha256File(binPath);
        man.checksums["font_embeddings_ids.json.gz"] = sha256File(idsPath);
        fs.writeFileSync(manifestPath, JSON.stringify(man, null, 2));
    }

    const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[build_embeddings] COMPLETE: ${valid.length.toLocaleString()} vectors written (${(embBin.length / 1048576).toFixed(2)} MB) in ${elapsedSec}s`);
}

main().catch((err) => {
    console.error("[build_embeddings] FATAL:", err);
    process.exit(1);
});
