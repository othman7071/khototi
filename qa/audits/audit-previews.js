const fs = require("fs");
const path = require("path");
const { inspectWoff2File } = require("./woff2Inspect");

const REPO_ROOT = path.resolve(__dirname, "../..");
const PREV_DIR = path.join(REPO_ROOT, "vault_snapshots", "previews");
const OUT_FILE = path.join(REPO_ROOT, "docs", "qa", "reports", "q3-previews.md");

function addSample(bucket, val) {
    bucket.count++;
    if (bucket.samples.length < 50) bucket.samples.push(val);
}

function main() {
    const t0 = Date.now();
    const files = fs.readdirSync(PREV_DIR).filter((f) => f.toLowerCase().endsWith(".woff2"));

    const rules = {
        emptyOrTiny: { label: "Empty or tiny (< 512 bytes)", count: 0, samples: [] },
        zeroLengthGlyf: { label: "Zero/1-byte `glyf` table (K-08 OTS failure)", count: 0, samples: [] },
        missingCmap: { label: "Missing `cmap` table", count: 0, samples: [] },
        badMagicOrDir: { label: "Bad magic / truncated / malformed WOFF2 directory", count: 0, samples: [] },
        oversized: { label: "Oversized (> 500 KB, card rasterize guard)", count: 0, samples: [] },
    };

    let validPlayable = 0;
    let unplayableTotal = 0;
    let hasFvarCount = 0;

    for (const fname of files) {
        const fp = path.join(PREV_DIR, fname);
        const info = inspectWoff2File(fp, { checkBrotli: false, headerOnlyBytes: 1024 });
        if (info.hasFvar) hasFvarCount++;

        let flaggedUnplayable = false;
        if (info.size < 512) {
            addSample(rules.emptyOrTiny, `\`${fname}\` (${info.size} B, ${info.error || "ok-header"})`);
            flaggedUnplayable = true;
        }
        if (info.error === "zero-length-glyf") {
            addSample(rules.zeroLengthGlyf, `\`${fname}\` (${info.size} B, glyfOrig=${info.glyfOrigLen}, glyfXform=${info.glyfXformLen})`);
            flaggedUnplayable = true;
        } else if (info.error === "missing-cmap") {
            addSample(rules.missingCmap, `\`${fname}\` (${info.size} B)`);
            flaggedUnplayable = true;
        } else if (!info.ok && info.error !== "empty-file") {
            addSample(rules.badMagicOrDir, `\`${fname}\` (${info.size} B, ${info.error})`);
            flaggedUnplayable = true;
        }
        if (info.size > 500_000) {
            addSample(rules.oversized, `\`${fname}\` (${(info.size / 1024).toFixed(1)} KB)`);
        }

        if (flaggedUnplayable) unplayableTotal++;
        else validPlayable++;
    }

    const elapsedMs = Date.now() - t0;
    const out = [
        "# Q3 Audit — Preview `.woff2` Files (`vault_snapshots/previews/`)",
        "",
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Scan time:** ${(elapsedMs / 1000).toFixed(1)} s`,
        `- **Total \`.woff2\` files scanned:** ${files.length.toLocaleString()}`,
        `- **Playable (valid header, cmap, non-empty glyf, >= 512 B):** ${validPlayable.toLocaleString()}`,
        `- **Unplayable (caught by WOFF2 validator):** ${unplayableTotal.toLocaleString()}`,
        `- **Files with \`fvar\` table (variable):** ${hasFvarCount.toLocaleString()}`,
        "",
        "## Summary Counts",
        "",
        "| Rule | Count |",
        "| :--- | ---: |",
        ...Object.values(rules).map((r) => `| ${r.label} | ${r.count.toLocaleString()} |`),
        "",
    ];

    for (const r of Object.values(rules)) {
        out.push(`## ${r.label} (${r.count.toLocaleString()})`, "");
        if (r.samples.length === 0) out.push("_None found._", "");
        else {
            r.samples.forEach((s, i) => out.push(`${i + 1}. ${s}`));
            if (r.count > r.samples.length) out.push(`- _…and ${(r.count - r.samples.length).toLocaleString()} more._`);
            out.push("");
        }
    }

    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, out.join("\n"), "utf8");
    console.log("Q3_PREVIEWS:", JSON.stringify({
        scanned: files.length,
        validPlayable,
        unplayableTotal,
        hasFvarCount,
        elapsedMs,
        counts: Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, v.count])),
    }));
}

main();
