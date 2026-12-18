const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { spawn } = require("child_process");

const PORT = Number(process.env.PORT || 8080);
const WORKER_TOKEN = process.env.WORKER_TOKEN || "khototi-worker-dev";
const WORKER_ID = process.env.RAILWAY_SERVICE_NAME || process.env.WORKER_ID || "vk-worker";
const MAX_BUFFER_BYTES = Number(process.env.MAX_BUFFER_MB || 500) * 1048576;
const INCLUDE_RAW_MAX_BYTES = Number(process.env.INCLUDE_RAW_MAX_MB || 15) * 1048576;
const MAX_CONC = Number(process.env.DL_CONC || 12);

const WORK_DIR = "/tmp/khototi_work";
const PREVIEWS_DIR = "/tmp/khototi_previews";
const ARCHIVES_DIR = "/tmp/khototi_archives";
fs.mkdirSync(WORK_DIR, { recursive: true });
fs.mkdirSync(PREVIEWS_DIR, { recursive: true });
fs.mkdirSync(ARCHIVES_DIR, { recursive: true });

let outboundIp = "unknown";
fetch("https://api.ipify.org?format=json")
    .then((r) => r.json())
    .then((j) => { outboundIp = j.ip || "unknown"; })
    .catch(() => {});

class PythonWorker {
    constructor() {
        this.proc = spawn("python3", [path.join(__dirname, "extract_worker.py")], { stdio: ["pipe", "pipe", "pipe"] });
        this.pending = new Map();
        this.seq = 0;
        this.buf = "";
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
                        cb(res);
                    }
                } catch {}
            }
        });
        this.proc.on("exit", () => {
            for (const cb of this.pending.values()) cb({ ok: false, error: "py_exit" });
            this.pending.clear();
        });
    }
    run(archivePath, outDir, canonicalId) {
        const id = ++this.seq;
        return new Promise((resolve) => {
            const t = setTimeout(() => {
                this.pending.delete(id);
                resolve({ ok: false, error: "py_timeout" });
            }, 60000);
            this.pending.set(id, (val) => { clearTimeout(t); resolve(val); });
            this.proc.stdin.write(JSON.stringify({ id, archivePath, outDir, canonicalId }) + "\n");
        });
    }
}

const pyPool = [new PythonWorker(), new PythonWorker(), new PythonWorker()];
let pyRR = 0;

const state = {
    jobs: [],
    cursor: 0,
    running: false,
    dlOk: 0,
    dlFail: 0,
    procOk: 0,
    procFail: 0,
    dlBytes: 0,
    readyItems: [], // completed items waiting to be pulled & ACK'd
    readyBytes: 0,
    inFlightBatches: new Map(),
    currentLimit: 6,
    activeDl: 0,
    cleanStreak: 0,
    throttleUntil: 0,
    lastThrottleAt: 0,
};

function computeTimeoutMs(bytes) {
    const mb = Number(bytes || 0) / 1048576;
    if (mb > 100) return 180000;
    if (mb > 25) return 60000;
    if (mb > 5) return 28000;
    return 12000;
}

async function resolveVkCdnUrl(url) {
    const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
        redirect: "manual",
        signal: AbortSignal.timeout(7000),
    });
    if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (loc) return loc.startsWith("http") ? loc : new URL(loc, url).href;
    }
    const ct = res.headers.get("content-type") || "";
    if (res.status === 200 && /text\/html/i.test(ct)) {
        const err = new Error("VK doc deleted");
        err.permanent = true;
        throw err;
    }
    if (res.status === 404 || res.status === 410) {
        const err = new Error(`HTTP ${res.status}`);
        err.permanent = true;
        throw err;
    }
    if (!res.ok) {
        const err = new Error(`Redirect HTTP ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return url;
}

async function downloadOne(job) {
    const timeoutMs = computeTimeoutMs(job.bytes);
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            let targetUrl = job.url;
            if (targetUrl.includes("vk.com/")) targetUrl = await resolveVkCdnUrl(targetUrl);
            const res = await fetch(targetUrl, {
                headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
                redirect: "follow",
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (!res.ok) {
                const err = new Error(`HTTP ${res.status}`);
                err.status = res.status;
                if (res.status === 404 || res.status === 410) err.permanent = true;
                throw err;
            }
            const ct = res.headers.get("content-type") || "";
            if (/text\/html/i.test(ct)) {
                const err = new Error("HTML body");
                err.permanent = true;
                throw err;
            }
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length < 256) {
                const err = new Error("Tiny file");
                err.permanent = true;
                throw err;
            }
            const destPath = path.join(ARCHIVES_DIR, `${job.canonicalId}${job.ext || ".zip"}`);
            fs.writeFileSync(destPath, buf);
            return { ok: true, destPath, size: buf.length };
        } catch (err) {
            if (err.permanent) return { ok: false, permanent: true, error: err.message };
            if (err.status === 504 || err.status === 429 || err.name === "TimeoutError") {
                const now = Date.now();
                if (now - state.lastThrottleAt > 3500) {
                    state.lastThrottleAt = now;
                    state.cleanStreak = 0;
                    state.currentLimit = Math.max(3, Math.floor(state.currentLimit * 0.75));
                    state.throttleUntil = Math.max(state.throttleUntil, now + 1500);
                }
            }
            if (attempt === 2) return { ok: false, permanent: false, error: err.message };
            await new Promise((r) => setTimeout(r, 1500));
        }
    }
}

async function runLoop() {
    if (state.running) return;
    state.running = true;
    const workers = Array.from({ length: MAX_CONC }, async (_, idx) => {
        while (state.cursor < state.jobs.length) {
            while (state.readyBytes >= MAX_BUFFER_BYTES || state.activeDl >= state.currentLimit || Date.now() < state.throttleUntil) {
                await new Promise((r) => setTimeout(r, 300));
            }
            if (state.cursor >= state.jobs.length) break;
            const job = state.jobs[state.cursor++];
            state.activeDl++;
            let dl;
            try {
                dl = await downloadOne(job);
            } finally {
                state.activeDl = Math.max(0, state.activeDl - 1);
            }
            if (!dl.ok) {
                state.dlFail++;
                state.readyItems.push({
                    canonicalId: job.canonicalId,
                    dlFailed: true,
                    permanent: Boolean(dl.permanent),
                    error: dl.error,
                });
                continue;
            }
            state.dlOk++;
            state.dlBytes += dl.size;
            state.cleanStreak++;
            if (state.cleanStreak >= 25 && state.currentLimit < MAX_CONC) {
                state.cleanStreak = 0;
                state.currentLimit++;
            }

            const py = pyPool[pyRR++ % pyPool.length];
            const res = await py.run(dl.destPath, PREVIEWS_DIR, job.canonicalId);
            const includeArchive = dl.size <= INCLUDE_RAW_MAX_BYTES;
            if (res.ok) state.procOk++;
            else state.procFail++;

            let itemSize = 512;
            const woff2List = res.woff2Files || [];
            for (const fn of woff2List) {
                try { itemSize += fs.statSync(path.join(PREVIEWS_DIR, fn)).size; } catch {}
            }
            if (includeArchive) itemSize += dl.size;
            else { try { fs.unlinkSync(dl.destPath); } catch {} }

            state.readyBytes += itemSize;
            state.readyItems.push({
                canonicalId: job.canonicalId,
                archivePath: includeArchive ? dl.destPath : null,
                archiveName: includeArchive ? path.basename(dl.destPath) : null,
                stylesCount: res.stylesCount || 0,
                isVariable: Boolean(res.isVariable),
                supportsArabic: Boolean(res.supportsArabic),
                weightManifest: res.weightManifest || null,
                woff2Files: woff2List,
                meta: res.meta || null,
                previewOk: Boolean(res.ok),
                approxBytes: itemSize,
            });
        }
    });
    await Promise.all(workers);
    state.running = false;
}

function authOk(req) {
    return req.headers.authorization === `Bearer ${WORKER_TOKEN}`;
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
    });
}

const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, `http://localhost:${PORT}`);
    if (u.pathname === "/health" || u.pathname === "/") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({
            ok: true,
            workerId: WORKER_ID,
            outboundIp,
            running: state.running,
            totalJobs: state.jobs.length,
            cursor: state.cursor,
            remaining: Math.max(0, state.jobs.length - state.cursor),
            dlOk: state.dlOk,
            dlFail: state.dlFail,
            procOk: state.procOk,
            procFail: state.procFail,
            dlMB: +(state.dlBytes / 1048576).toFixed(2),
            readyCount: state.readyItems.length,
            readyMB: +(state.readyBytes / 1048576).toFixed(2),
            currentLimit: state.currentLimit,
        }));
    }

    if (!authOk(req)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "unauthorized" }));
    }

    if (u.pathname === "/seed" && req.method === "POST") {
        const raw = await readBody(req);
        const buf = req.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(raw) : raw;
        const incoming = JSON.parse(buf.toString("utf8"));
        const existing = new Set(state.jobs.map((j) => j.canonicalId));
        let added = 0;
        for (const j of incoming) {
            if (j && j.canonicalId && j.url && !existing.has(j.canonicalId)) {
                state.jobs.push(j);
                existing.add(j.canonicalId);
                added++;
            }
        }
        runLoop();
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: true, added, totalJobs: state.jobs.length }));
    }

    if (u.pathname === "/pull" && req.method === "GET") {
        const maxItems = Math.min(80, Math.max(1, Number(u.searchParams.get("max") || 40)));
        const maxBytes = Math.min(35 * 1048576, Math.max(1048576, Number(u.searchParams.get("maxBytes") || 20 * 1048576)));
        const batch = [];
        let accBytes = 0;
        while (state.readyItems.length > 0 && batch.length < maxItems && (batch.length === 0 || accBytes + (state.readyItems[0].approxBytes || 0) <= maxBytes)) {
            const it = state.readyItems.shift();
            accBytes += it.approxBytes || 0;
            state.readyBytes = Math.max(0, state.readyBytes - (it.approxBytes || 0));
            batch.push(it);
        }
        const batchId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        state.inFlightBatches.set(batchId, batch);

        const payloadItems = batch.map((it) => {
            const woff2s = [];
            for (const fn of it.woff2Files || []) {
                const p = path.join(PREVIEWS_DIR, fn);
                if (fs.existsSync(p)) {
                    woff2s.push({ file: fn, b64: fs.readFileSync(p).toString("base64") });
                }
            }
            let archiveB64 = null;
            if (it.archivePath && fs.existsSync(it.archivePath)) {
                archiveB64 = fs.readFileSync(it.archivePath).toString("base64");
            }
            return {
                canonicalId: it.canonicalId,
                dlFailed: Boolean(it.dlFailed),
                permanent: Boolean(it.permanent),
                error: it.error,
                previewOk: it.previewOk,
                stylesCount: it.stylesCount,
                isVariable: it.isVariable,
                supportsArabic: it.supportsArabic,
                weightManifest: it.weightManifest,
                meta: it.meta,
                archiveName: it.archiveName,
                archiveB64,
                woff2s,
            };
        });

        const gz = zlib.gzipSync(JSON.stringify({ batchId, workerId: WORKER_ID, items: payloadItems }));
        res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
        return res.end(gz);
    }

    if (u.pathname === "/ack" && req.method === "POST") {
        const raw = await readBody(req);
        const { batchId } = JSON.parse(raw.toString("utf8") || "{}");
        const batch = state.inFlightBatches.get(batchId);
        if (batch) {
            state.inFlightBatches.delete(batchId);
            for (const it of batch) {
                for (const fn of it.woff2Files || []) {
                    try { fs.unlinkSync(path.join(PREVIEWS_DIR, fn)); } catch {}
                }
                if (it.archivePath) {
                    try { fs.unlinkSync(it.archivePath); } catch {}
                }
            }
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: true, deleted: batch ? batch.length : 0 }));
    }

    res.writeHead(404);
    res.end("Not found");
});

server.listen(PORT, () => {
    console.log(`[railway-worker] ${WORKER_ID} listening on :${PORT}`);
});
