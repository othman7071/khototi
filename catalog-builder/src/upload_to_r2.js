/**
 * Zero-dependency S3-compatible uploader for Cloudflare R2.
 * Features:
 *   - --dry-run mode (verifies snapshot files & prints upload plan without credentials)
 *   - Concurrent uploads for previews/*.woff2 (--concurrency=16 or R2_CONCURRENCY)
 *   - Resume / skip-existing via HEAD Content-Length check (override with --force)
 *   - Automatic retries with exponential backoff
 *   - Uploads previews/*.woff2, *.json.gz, and font_embeddings.bin FIRST,
 *     and uploads manifest.json strictly LAST (atomic publish gate).
 *
 * Required env vars (for live upload):
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
 * Optional:
 *   R2_PREFIX (default: snapshots/v8), R2_CONCURRENCY (default: 16)
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function hmac(key, data) {
    return crypto.createHmac("sha256", key).update(data).digest();
}

function sha256Hex(buf) {
    return crypto.createHash("sha256").update(buf).digest("hex");
}

function getSigningKey(secretKey, dateStamp, region, service) {
    const kDate = hmac(`AWS4${secretKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    return hmac(kService, "aws4_request");
}

function encodeS3Key(key) {
    return String(key || "")
        .replace(/^\/+/, "")
        .split("/")
        .map((seg) =>
            encodeURIComponent(seg).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
        )
        .join("/");
}

function signR2Request({ method, accountId, accessKeyId, secretAccessKey, bucket, key, payloadHash, extraHeaders = {} }) {
    const host = `${accountId}.r2.cloudflarestorage.com`;
    const encodedKey = encodeS3Key(key);
    const endpoint = `https://${host}/${bucket}/${encodedKey}`;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const region = "auto";
    const service = "s3";

    const canonicalUri = `/${bucket}/${encodedKey}`;
    const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonicalRequest = [method, canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const scope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
    const signingKey = getSigningKey(secretAccessKey, dateStamp, region, service);
    const signature = crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");

    const auth = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return {
        endpoint,
        headers: {
            "x-amz-content-sha256": payloadHash,
            "x-amz-date": amzDate,
            Authorization: auth,
            ...extraHeaders,
        },
    };
}

async function headObjectSizeR2({ accountId, accessKeyId, secretAccessKey, bucket, key }) {
    const emptyHash = sha256Hex(Buffer.alloc(0));
    const { endpoint, headers } = signR2Request({
        method: "HEAD",
        accountId,
        accessKeyId,
        secretAccessKey,
        bucket,
        key,
        payloadHash: emptyHash,
    });
    const res = await fetch(endpoint, { method: "HEAD", headers });
    if (res.status === 404) return null;
    if (!res.ok) return null;
    const len = Number(res.headers.get("content-length") || -1);
    return Number.isFinite(len) && len >= 0 ? len : null;
}

async function putObjectR2({ accountId, accessKeyId, secretAccessKey, bucket, key, body, contentType, cacheControl }) {
    const payloadHash = sha256Hex(body);
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const { endpoint, headers } = signR2Request({
                method: "PUT",
                accountId,
                accessKeyId,
                secretAccessKey,
                bucket,
                key,
                payloadHash,
                extraHeaders: {
                    "Content-Type": contentType,
                    ...(cacheControl ? { "Cache-Control": cacheControl } : {}),
                },
            });
            const res = await fetch(endpoint, {
                method: "PUT",
                headers,
                body,
            });
            if (!res.ok) {
                const errTxt = await res.text().catch(() => "");
                throw new Error(`R2 PUT ${key} failed: HTTP ${res.status} ${errTxt.slice(0, 200)}`);
            }
            return;
        } catch (err) {
            lastErr = err;
            if (attempt < 3) {
                await new Promise((r) => setTimeout(r, 400 * attempt));
            }
        }
    }
    throw lastErr;
}

function collectUploadPlan(snapshotDir, prefix) {
    const items = [];
    const previewsDir = path.join(snapshotDir, "previews");
    if (fs.existsSync(previewsDir)) {
        for (const fn of fs.readdirSync(previewsDir)) {
            if (!fn.endsWith(".woff2")) continue;
            const fullPath = path.join(previewsDir, fn);
            const stat = fs.statSync(fullPath);
            items.push({
                localPath: fullPath,
                key: `${prefix}/previews/${fn}`,
                bytes: stat.size,
                contentType: "font/woff2",
                cacheControl: "public, max-age=31536000, immutable",
                group: "previews",
            });
        }
    }

    for (const gzName of [
        "catalog_master.json.gz",
        "popularity_and_packs.json.gz",
        "foundry_db.json.gz",
        "font_embeddings_ids.json.gz",
        "posters_index.json.gz",
    ]) {
        const p = path.join(snapshotDir, gzName);
        if (!fs.existsSync(p)) continue;
        items.push({
            localPath: p,
            key: `${prefix}/${gzName}`,
            bytes: fs.statSync(p).size,
            contentType: "application/gzip",
            cacheControl: "public, max-age=300",
            group: "catalog",
        });
    }

    const embBinPath = path.join(snapshotDir, "font_embeddings.bin");
    if (fs.existsSync(embBinPath)) {
        items.push({
            localPath: embBinPath,
            key: `${prefix}/font_embeddings.bin`,
            bytes: fs.statSync(embBinPath).size,
            contentType: "application/octet-stream",
            cacheControl: "public, max-age=86400",
            group: "embeddings",
        });
    }

    const manifestPath = path.join(snapshotDir, "manifest.json");
    const manifestItem = fs.existsSync(manifestPath)
        ? {
              localPath: manifestPath,
              key: `${prefix}/manifest.json`,
              bytes: fs.statSync(manifestPath).size,
              contentType: "application/json",
              cacheControl: "no-cache, max-age=60",
              group: "manifest",
          }
        : null;

    return { items, manifestItem };
}

async function runPool(items, concurrency, worker) {
    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, async () => {
        while (idx < items.length) {
            const current = items[idx++];
            await worker(current);
        }
    });
    await Promise.all(workers);
}

async function uploadSnapshotDirToR2(snapshotDir, opts = {}) {
    const dryRun = Boolean(opts.dryRun);
    const force = Boolean(opts.force);
    const concurrency = Math.max(1, Math.min(32, Number(opts.concurrency || process.env.R2_CONCURRENCY || 16)));
    const prefix = String(opts.prefix || process.env.R2_PREFIX || "snapshots/v8").replace(/^\/+|\/+$/g, "");

    const { items, manifestItem } = collectUploadPlan(snapshotDir, prefix);
    if (!manifestItem) {
        throw new Error(`Missing manifest.json in ${snapshotDir}`);
    }

    const allItems = [...items, manifestItem];
    const totalBytes = allItems.reduce((s, it) => s + it.bytes, 0);
    const previewCount = items.filter((i) => i.group === "previews").length;
    const catalogCount = items.filter((i) => i.group !== "previews").length;

    if (dryRun) {
        return {
            ok: true,
            dryRun: true,
            prefix,
            concurrency,
            counts: {
                previews: previewCount,
                catalogAndEmbeddings: catalogCount,
                manifest: 1,
                totalFiles: allItems.length,
            },
            totalBytes,
            totalMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
            sampleKeys: [
                ...items.filter((i) => i.group !== "previews").map((i) => i.key),
                manifestItem.key,
            ],
        };
    }

    const accountId = process.env.R2_ACCOUNT_ID;
    const accessKeyId = process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
    const bucket = process.env.R2_BUCKET;
    if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
        throw new Error("Missing R2 env vars (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET).");
    }

    let uploaded = 0;
    let skipped = 0;
    let done = 0;

    await runPool(items, concurrency, async (item) => {
        if (!force) {
            const remoteSize = await headObjectSizeR2({
                accountId,
                accessKeyId,
                secretAccessKey,
                bucket,
                key: item.key,
            });
            if (remoteSize === item.bytes) {
                skipped += 1;
                done += 1;
                if (done % 500 === 0 || done === items.length) {
                    console.log(`[R2] Progress: ${done}/${items.length} (uploaded: ${uploaded}, skipped: ${skipped})`);
                }
                return;
            }
        }
        await putObjectR2({
            accountId,
            accessKeyId,
            secretAccessKey,
            bucket,
            key: item.key,
            body: fs.readFileSync(item.localPath),
            contentType: item.contentType,
            cacheControl: item.cacheControl,
        });
        uploaded += 1;
        done += 1;
        if (done % 500 === 0 || done === items.length) {
            console.log(`[R2] Progress: ${done}/${items.length} (uploaded: ${uploaded}, skipped: ${skipped})`);
        }
    });

    // Upload manifest.json strictly LAST
    await putObjectR2({
        accountId,
        accessKeyId,
        secretAccessKey,
        bucket,
        key: manifestItem.key,
        body: fs.readFileSync(manifestItem.localPath),
        contentType: manifestItem.contentType,
        cacheControl: manifestItem.cacheControl,
    });
    uploaded += 1;

    return { ok: true, prefix, bucket, uploaded, skipped, totalFiles: allItems.length, totalBytes };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const dryRun = args.includes("--dry-run");
    const force = args.includes("--force");
    const concArg = args.find((a) => a.startsWith("--concurrency="));
    const dirArg = args.find((a) => a.startsWith("--snapshot-dir="));
    const dir = dirArg
        ? path.resolve(dirArg.split("=")[1])
        : path.resolve(__dirname, "..", "..", "vault_snapshots");

    uploadSnapshotDirToR2(dir, {
        dryRun,
        force,
        concurrency: concArg ? Number(concArg.split("=")[1]) : undefined,
    })
        .then((r) => console.log("R2_UPLOAD_OK", JSON.stringify(r, null, 2)))
        .catch((err) => {
            console.error("R2_UPLOAD_ERR:", err.message);
            process.exit(1);
        });
}

module.exports = { putObjectR2, headObjectSizeR2, collectUploadPlan, uploadSnapshotDirToR2 };
