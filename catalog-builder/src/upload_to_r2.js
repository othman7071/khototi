/**
 * Zero-dependency S3-compatible uploader for Cloudflare R2.
 * Always uploads thumbs/*.webp and .json.gz payloads FIRST, and uploads manifest.json
 * strictly LAST so desktop clients never observe a half-written update.
 *
 * Required env vars:
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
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

async function putObjectR2({ accountId, accessKeyId, secretAccessKey, bucket, key, body, contentType }) {
    const host = `${accountId}.r2.cloudflarestorage.com`;
    const endpoint = `https://${host}/${bucket}/${key.replace(/^\/+/, "")}`;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const region = "auto";
    const service = "s3";
    const payloadHash = sha256Hex(body);

    const canonicalUri = `/${bucket}/${key.replace(/^\/+/, "")}`;
    const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonicalRequest = ["PUT", canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const scope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
    const signingKey = getSigningKey(secretAccessKey, dateStamp, region, service);
    const signature = crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");

    const auth = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const res = await fetch(endpoint, {
        method: "PUT",
        headers: {
            "Content-Type": contentType,
            "x-amz-content-sha256": payloadHash,
            "x-amz-date": amzDate,
            Authorization: auth,
        },
        body,
    });
    if (!res.ok) {
        const errTxt = await res.text().catch(() => "");
        throw new Error(`R2 PUT ${key} failed: HTTP ${res.status} ${errTxt.slice(0, 200)}`);
    }
}

async function uploadSnapshotDirToR2(snapshotDir) {
    const accountId = process.env.R2_ACCOUNT_ID;
    const accessKeyId = process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
    const bucket = process.env.R2_BUCKET;
    if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
        throw new Error("Missing R2 env vars (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET).");
    }

    const prefix = (process.env.R2_PREFIX || "snapshots/v8").replace(/^\/+|\/+$/g, "");
    const thumbsDir = path.join(snapshotDir, "thumbs");
    if (fs.existsSync(thumbsDir)) {
        for (const fn of fs.readdirSync(thumbsDir)) {
            if (!fn.endsWith(".webp")) continue;
            await putObjectR2({
                accountId,
                accessKeyId,
                secretAccessKey,
                bucket,
                key: `${prefix}/thumbs/${fn}`,
                body: fs.readFileSync(path.join(thumbsDir, fn)),
                contentType: "image/webp",
            });
        }
    }

    const previewsDir = path.join(snapshotDir, "previews");
    if (fs.existsSync(previewsDir)) {
        for (const fn of fs.readdirSync(previewsDir)) {
            if (!fn.endsWith(".woff2")) continue;
            await putObjectR2({
                accountId,
                accessKeyId,
                secretAccessKey,
                bucket,
                key: `${prefix}/previews/${fn}`,
                body: fs.readFileSync(path.join(previewsDir, fn)),
                contentType: "font/woff2",
            });
        }
    }

    for (const gzName of ["catalog_master.json.gz", "popularity_and_packs.json.gz", "foundry_db.json.gz", "font_embeddings_ids.json.gz"]) {
        const p = path.join(snapshotDir, gzName);
        if (!fs.existsSync(p)) continue;
        await putObjectR2({
            accountId,
            accessKeyId,
            secretAccessKey,
            bucket,
            key: `${prefix}/${gzName}`,
            body: fs.readFileSync(p),
            contentType: "application/gzip",
        });
    }

    const embBinPath = path.join(snapshotDir, "font_embeddings.bin");
    if (fs.existsSync(embBinPath)) {
        await putObjectR2({
            accountId,
            accessKeyId,
            secretAccessKey,
            bucket,
            key: `${prefix}/font_embeddings.bin`,
            body: fs.readFileSync(embBinPath),
            contentType: "application/octet-stream",
        });
    }

    // Upload manifest.json strictly LAST
    const manifestPath = path.join(snapshotDir, "manifest.json");
    if (fs.existsSync(manifestPath)) {
        await putObjectR2({
            accountId,
            accessKeyId,
            secretAccessKey,
            bucket,
            key: `${prefix}/manifest.json`,
            body: fs.readFileSync(manifestPath),
            contentType: "application/json",
        });
    }
    return { ok: true, prefix };
}

if (require.main === module) {
    const dir = path.resolve(__dirname, "..", "..", "vault_snapshots");
    uploadSnapshotDirToR2(dir)
        .then((r) => console.log("R2_UPLOAD_OK", r))
        .catch((err) => {
            console.error("R2_UPLOAD_ERR:", err.message);
            process.exit(1);
        });
}

module.exports = { putObjectR2, uploadSnapshotDirToR2 };
