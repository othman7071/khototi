const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { spawn } = require("child_process");
const sharp = require("sharp");

const PORT = Number(process.env.PORT || 8080);
const WORKER_TOKEN = process.env.WORKER_TOKEN || "khototi-worker-dev";
const WORKER_ID = process.env.RAILWAY_SERVICE_NAME || process.env.WORKER_ID || "vk-worker";
const MAX_BUFFER_BYTES = Number(process.env.MAX_BUFFER_MB || 500) * 1048576;
const INCLUDE_RAW_MAX_BYTES = Number(process.env.INCLUDE_RAW_MAX_MB || 15) * 1048576;
const MAX_CONC = Number(process.env.DL_CONC || 12);

const WORK_DIR = "/tmp/khototi_work";
const PREVIEWS_DIR = "/tmp/khototi_previews";
const ARCHIVES_DIR = "/tmp/khototi_archives";
const THUMB_CONC = Number(process.env.THUMB_CONC || 16);
const THUMB_MAX_BUFFER_BYTES = Number(process.env.THUMB_MAX_BUFFER_MB || 45) * 1048576;

const BLOCKED_PROMO_SIG = [113,138,197,113,138,197,117,141,199,111,137,195,111,137,196,119,142,199,116,139,198,111,136,195,117,140,199,113,138,196,110,137,195,118,141,199,112,137,196,112,138,196,119,142,200,112,137,196,110,136,195,115,140,198,111,137,196,111,137,196,115,139,197,117,141,199,112,137,196,112,138,196,120,141,199,112,137,196,112,137,194,115,129,160,111,136,193,115,139,197,119,141,199,111,137,196,111,137,196,116,140,198,111,137,196,117,140,199,112,138,196,116,140,198,111,137,196,116,140,198,117,140,199,112,137,196,127,143,173,175,165,101,127,142,166,118,141,199,115,139,197,111,137,196,118,141,199,113,138,197,111,137,196,120,143,199,163,179,215,114,139,197,111,137,196,119,141,200,114,139,197,116,137,180,147,154,152,207,192,111,141,147,144,120,139,182,112,138,195,111,137,196,120,142,200,112,137,196,111,137,196,142,162,207,177,190,220,112,137,196,111,137,196,118,141,199,190,199,219,178,171,127,176,166,113,175,164,109,169,159,108,171,163,119,194,203,219,110,135,192,125,146,201,132,153,202,133,153,203,132,152,204,132,153,203,131,153,201,132,153,202,124,147,200,212,218,232,241,242,239,239,240,238,238,239,237,238,239,237,239,240,237,219,223,230,83,93,120,124,145,201,133,155,202,140,160,205,148,166,209,130,152,202,134,155,204,133,154,203,132,153,203,212,218,232,197,208,220,206,216,225,189,202,217,196,208,220,198,210,221,216,219,225,85,95,123,120,142,200,126,149,202,145,165,207,145,165,206,162,177,211,158,175,212,139,158,206,119,142,200,210,217,230,185,200,215,199,211,221,181,196,212,178,195,211,178,195,211,211,213,217,92,104,140,121,143,200,135,155,205,141,160,206,136,155,205,139,158,206,139,158,206,136,156,205,117,142,197,205,214,227,198,221,222,204,224,225,220,227,230,206,225,226,219,232,231,204,206,206,100,116,159,116,140,197,138,158,205,137,157,205,130,151,202,135,156,204,137,156,206,134,155,203,123,146,200,203,213,226,200,222,223,197,220,222,194,218,221,193,218,220,200,222,223,186,190,189,108,126,175,112,137,196,103,128,184,101,127,183,101,126,182,101,127,183,105,130,185,101,127,183,107,133,190,208,215,227,202,222,223,198,220,222,207,224,226,217,230,230,229,236,234,166,167,169,113,134,187,107,133,191,102,125,170,125,144,181,122,141,179,119,138,177,122,142,179,103,125,169,104,128,183,209,216,227,236,239,236,219,224,228,221,226,229,219,224,227,233,235,233,138,141,145,112,135,192,112,137,195,97,122,177,99,124,178,101,125,179,99,124,178,98,123,177,100,124,178,109,133,190,207,214,225,241,241,236,241,241,236,240,241,236,240,241,235,240,241,235,115,119,128,110,135,194,118,141,199,111,136,195,115,139,198,120,142,200,113,138,197,113,138,196,116,140,198,111,136,195,149,166,203,162,176,205,164,177,206,161,175,204,165,178,207,164,176,205,90,99,120,114,139,197,114,139,197,111,137,196,119,141,199,115,140,198,110,136,196,116,140,198,111,137,196,113,138,197,116,140,199,112,137,196,114,139,197,111,136,196,119,141,199,114,138,196,99,121,171,119,141,199,111,137,196,112,138,196,116,140,198,111,136,195,113,138,196,116,140,198,110,136,195,118,141,199,115,139,197,113,138,196,112,137,196,112,137,196,120,142,200,112,137,196,112,137,196,119,141,200];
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
        this.pending = new Map();
        this.seq = 0;
        this.buf = "";
        this.jobsDone = 0;
        this.alive = false;
        this.proc = null;
        this._spawn();
    }
    _spawn() {
        if (this.proc) {
            try { this.proc.kill("SIGKILL"); } catch {}
        }
        this.buf = "";
        this.jobsDone = 0;
        this.alive = true;
        const p = spawn("python3", [path.join(__dirname, "extract_worker.py")], { stdio: ["pipe", "pipe", "pipe"] });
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
                        cb(res);
                    }
                } catch {}
            }
        });
        p.on("exit", () => {
            if (this.proc !== p) return;
            this.alive = false;
            for (const cb of this.pending.values()) cb({ ok: false, error: "py_exit" });
            this.pending.clear();
        });
    }
    async run(archivePath, outDir, canonicalId) {
        if (!this.alive || (this.jobsDone >= 250 && this.pending.size === 0)) {
            this._spawn();
        }
        const id = ++this.seq;
        this.jobsDone++;
        return new Promise((resolve) => {
            const t = setTimeout(() => {
                this.pending.delete(id);
                // Kill and respawn hung Python worker immediately instead of blocking future jobs
                this._spawn();
                resolve({ ok: false, error: "py_timeout" });
            }, 25000);
            this.pending.set(id, (val) => { clearTimeout(t); resolve(val); });
            try {
                this.proc.stdin.write(JSON.stringify({ id, archivePath, outDir, canonicalId }) + "\n");
            } catch {
                clearTimeout(t);
                this.pending.delete(id);
                this._spawn();
                resolve({ ok: false, error: "py_write_err" });
            }
        });
    }
}

const pyPool = [new PythonWorker(), new PythonWorker()];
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
    currentLimit: Math.min(MAX_CONC, Number(process.env.INIT_CONC || 8)),
    activeDl: 0,
    cleanStreak: 0,
    throttleUntil: 0,
    lastThrottleAt: 0,
};

const thumbState = {
    jobs: [],
    cursor: 0,
    running: false,
    ok: 0,
    fail: 0,
    promoBlocked: 0,
    dlBytes: 0,
    readyItems: [],
    readyBytes: 0,
    inFlightBatches: new Map(),
};

function sha1Hex(buf) {
    return crypto.createHash("sha1").update(buf).digest("hex");
}

async function computePerceptualRgb16(inputBuffer) {
    const raw = await sharp(inputBuffer)
        .resize(16, 16, { fit: "fill" })
        .removeAlpha()
        .raw()
        .toBuffer();
    if (raw.length < 768) return null;
    let diff = 0;
    for (let i = 0; i < 768; i++) diff += Math.abs(raw[i] - BLOCKED_PROMO_SIG[i]);
    if (diff / 768 < 12) return { isPromo: true, pHashKey: null };
    const quantized = Buffer.alloc(384);
    for (let i = 0; i < 384; i++) {
        quantized[i] = ((raw[i * 2] >> 4) << 4) | (raw[i * 2 + 1] >> 4);
    }
    return { isPromo: false, pHashKey: sha1Hex(quantized).slice(0, 14) };
}

async function fetchAndProcessThumb(job) {
    const urls = [job.url, ...(job.fallbacks || [])].filter(Boolean);
    for (const url of urls) {
        let loadedBuf = null;
        let transient = false;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const res = await fetch(url, {
                    headers: {
                        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                        "Referer": url.includes("userapi.com") || url.includes("vk.com") ? "https://vk.com/" : "",
                    },
                    signal: AbortSignal.timeout(12000),
                });
                if (!res.ok) {
                    transient = res.status >= 500 || res.status === 429;
                    if (transient && attempt === 0) {
                        await new Promise((r) => setTimeout(r, 800));
                        continue;
                    }
                    break;
                }
                const ct = res.headers.get("content-type") || "";
                if (!ct.startsWith("image/")) break;
                const ab = await res.arrayBuffer();
                if (ab.byteLength < 64) break;
                loadedBuf = Buffer.from(ab);
                break;
            } catch {
                transient = true;
                if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
            }
        }
        if (!loadedBuf) continue;
        try {
            const rawSha1 = sha1Hex(loadedBuf);
            const sig = await computePerceptualRgb16(loadedBuf);
            if (!sig) continue;
            if (sig.isPromo) {
                return { url, canonicalId: job.canonicalId, ok: false, promoBlocked: true, rawSha1 };
            }
            const webpBuf = await sharp(loadedBuf)
                .resize({ width: 480, withoutEnlargement: true })
                .webp({ quality: 80, effort: 4 })
                .toBuffer();
            const hash = sha1Hex(webpBuf).slice(0, 12);
            return {
                url,
                canonicalId: job.canonicalId,
                ok: true,
                rawSha1,
                pHashKey: sig.pHashKey,
                hash,
                bytes: webpBuf.length,
                webpB64: webpBuf.toString("base64"),
                approxBytes: webpBuf.length + 256,
                rawBytes: loadedBuf.length,
            };
        } catch {
            // Try fallback URL if sharp failed to decode image
        }
    }
    return { url: urls[0], canonicalId: job.canonicalId, ok: false, error: "thumb_failed" };
}

async function runThumbLoop() {
    if (thumbState.running) return;
    thumbState.running = true;
    const workers = Array.from({ length: THUMB_CONC }, async () => {
        while (thumbState.cursor < thumbState.jobs.length) {
            while (thumbState.readyBytes >= THUMB_MAX_BUFFER_BYTES) {
                await new Promise((r) => setTimeout(r, 250));
            }
            if (thumbState.cursor >= thumbState.jobs.length) break;
            const job = thumbState.jobs[thumbState.cursor++];
            const res = await fetchAndProcessThumb(job);
            if (res.ok) {
                thumbState.ok++;
                thumbState.dlBytes += res.rawBytes || res.bytes || 0;
            } else if (res.promoBlocked) {
                thumbState.promoBlocked++;
            } else {
                thumbState.fail++;
            }
            const itemSize = res.approxBytes || 256;
            thumbState.readyBytes += itemSize;
            thumbState.readyItems.push({ ...res, approxBytes: itemSize });
        }
    });
    await Promise.all(workers);
    thumbState.running = false;
}

function computeTimeoutMs(bytes) {
    const mb = Number(bytes || 0) / 1048576;
    if (mb > 100) return 180000;
    if (mb > 25) return 75000;
    if (mb > 5) return 55000;
    return 40000;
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
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                    ...(targetUrl.includes("fontshub.pro") ? { Referer: "https://fontshub.pro/" } : {}),
                },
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
            thumbRunning: thumbState.running,
            thumbTotalJobs: thumbState.jobs.length,
            thumbCursor: thumbState.cursor,
            thumbRemaining: Math.max(0, thumbState.jobs.length - thumbState.cursor),
            thumbOk: thumbState.ok,
            thumbFail: thumbState.fail,
            thumbPromoBlocked: thumbState.promoBlocked,
            thumbReadyCount: thumbState.readyItems.length,
            thumbReadyMB: +(thumbState.readyBytes / 1048576).toFixed(2),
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

        const jsonBuf = Buffer.from(JSON.stringify({ batchId, workerId: WORKER_ID, items: payloadItems }), "utf8");
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(jsonBuf);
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

    if (u.pathname === "/seed-thumbs" && req.method === "POST") {
        const raw = await readBody(req);
        const buf = req.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(raw) : raw;
        const incoming = JSON.parse(buf.toString("utf8"));
        const existing = new Set(thumbState.jobs.map((j) => j.url));
        let added = 0;
        for (const j of incoming) {
            if (j && j.url && !existing.has(j.url)) {
                thumbState.jobs.push(j);
                existing.add(j.url);
                added++;
            }
        }
        runThumbLoop();
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: true, added, totalJobs: thumbState.jobs.length }));
    }

    if (u.pathname === "/pull-thumbs" && req.method === "GET") {
        const maxItems = Math.min(200, Math.max(1, Number(u.searchParams.get("max") || 100)));
        const maxBytes = Math.min(25 * 1048576, Math.max(1048576, Number(u.searchParams.get("maxBytes") || 15 * 1048576)));
        const batch = [];
        let accBytes = 0;
        while (thumbState.readyItems.length > 0 && batch.length < maxItems && (batch.length === 0 || accBytes + (thumbState.readyItems[0].approxBytes || 0) <= maxBytes)) {
            const it = thumbState.readyItems.shift();
            accBytes += it.approxBytes || 0;
            thumbState.readyBytes = Math.max(0, thumbState.readyBytes - (it.approxBytes || 0));
            batch.push(it);
        }
        const batchId = `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        thumbState.inFlightBatches.set(batchId, batch.length);
        const jsonBuf = Buffer.from(JSON.stringify({ batchId, workerId: WORKER_ID, items: batch }), "utf8");
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(jsonBuf);
    }

    if (u.pathname === "/ack-thumbs" && req.method === "POST") {
        const raw = await readBody(req);
        const { batchId } = JSON.parse(raw.toString("utf8") || "{}");
        const cnt = thumbState.inFlightBatches.get(batchId) || 0;
        thumbState.inFlightBatches.delete(batchId);
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: true, acked: cnt }));
    }

    if (u.pathname === "/fetch-chunk" && req.method === "POST") {
        const raw = await readBody(req);
        const { url, start, end } = JSON.parse(raw.toString("utf8") || "{}");
        if (!url || !Number.isFinite(start) || !Number.isFinite(end) || end < start) {
            res.writeHead(400, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ ok: false, error: "bad_range" }));
        }
        let lastErr = "chunk_failed";
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                let targetUrl = url;
                if (targetUrl.includes("vk.com/")) targetUrl = await resolveVkCdnUrl(targetUrl);
                const r = await fetch(targetUrl, {
                    headers: {
                        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                        "Range": `bytes=${start}-${end}`,
                    },
                    redirect: "follow",
                    signal: AbortSignal.timeout(45000),
                });
                if (!r.ok && r.status !== 206) {
                    const err = new Error(`HTTP ${r.status}`);
                    if (r.status === 404 || r.status === 410) {
                        res.writeHead(410, { "Content-Type": "application/json" });
                        return res.end(JSON.stringify({ ok: false, permanent: true, error: err.message }));
                    }
                    throw err;
                }
                const buf = Buffer.from(await r.arrayBuffer());
                res.writeHead(200, {
                    "Content-Type": "application/octet-stream",
                    "Content-Length": String(buf.length),
                    "X-Resolved-Url": targetUrl,
                });
                return res.end(buf);
            } catch (e) {
                lastErr = e.message;
                await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
            }
        }
        res.writeHead(502, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: false, error: lastErr }));
    }

    res.writeHead(404);
    res.end("Not found");
});

server.listen(PORT, () => {
    console.log(`[railway-worker] ${WORKER_ID} listening on :${PORT}`);
});
