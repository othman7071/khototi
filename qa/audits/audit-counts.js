const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { inspectWoff2File } = require("./woff2Inspect");

const REPO_ROOT = path.resolve(__dirname, "../..");
const SNAP_DIR = path.join(REPO_ROOT, "vault_snapshots");
const CAT_PATH = path.join(SNAP_DIR, "catalog_master.json.gz");
const OUT_FILE = path.join(REPO_ROOT, "docs", "qa", "reports", "q3-counts.md");

function addSample(bucket, val) {
    bucket.count++;
    if (bucket.samples.length < 50) bucket.samples.push(val);
}

async function fetchSampleMirrorCount(font) {
    const mirrors = Array.isArray(font.mirrors) ? font.mirrors : [];
    const direct = mirrors.find((m) => typeof m === "string" && /\.(ttf|otf|zip)(\?|$)/i.test(m))
        || mirrors.find((m) => m && typeof m.url === "string" && /\.(ttf|otf|zip)(\?|$)/i.test(m.url));
    const url = typeof direct === "string" ? direct : direct?.url;
    if (!url) return { ok: false, reason: "no-direct-url" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
        const res = await fetch(url, { signal: ctrl.signal, redirect: "follow" });
        if (!res.ok) return { ok: false, reason: `http-${res.status}` };
        const buf = Buffer.from(await res.arrayBuffer());
        if (/\.(ttf|otf)(\?|$)/i.test(url)) {
            return { ok: true, faces: 1, url };
        }
        // Parse zip locally using adm-zip from font-vault/node_modules
        const AdmZip = require(path.join(REPO_ROOT, "font-vault", "node_modules", "adm-zip"));
        const zip = new AdmZip(buf);
        const faces = zip.getEntries().filter((e) => !e.isDirectory && /\.(ttf|otf)$/i.test(e.entryName) && !/__MACOSX/i.test(e.entryName)).length;
        return { ok: true, faces, url };
    } catch (e) {
        return { ok: false, reason: e.name === "AbortError" ? "timeout" : (e.code || "fetch-err") };
    } finally {
        clearTimeout(timer);
    }
}

async function main() {
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(CAT_PATH)).toString("utf8"));
    const fonts = cat.fonts || [];

    const rules = {
        zeroStylesCount: { label: "`stylesCount <= 0` or missing", count: 0, samples: [] },
        stylesVsManifest: { label: "`stylesCount !== weightManifest.length`", count: 0, samples: [] },
        varClaimedNoFvar: { label: "`isVariable: true` but preview `.woff2` lacks `fvar`", count: 0, samples: [] },
        staticWithFvar: { label: "`isVariable: false` but preview `.woff2` has `fvar`", count: 0, samples: [] },
        mirrorFaceMismatch: { label: "Sampled download real faces != `stylesCount` (50-font sample)", count: 0, samples: [] },
    };

    let checkedFvar = 0;
    const mirrorCandidates = [];

    for (const f of fonts) {
        const sc = Number(f.stylesCount || 0);
        const wmLen = Array.isArray(f.weightManifest) ? f.weightManifest.length : 0;
        if (sc <= 0) {
            addSample(rules.zeroStylesCount, `\`${f.family}\` (id=\`${f.canonicalId}\`, stylesCount=${f.stylesCount})`);
        }
        if (wmLen > 0 && sc !== wmLen) {
            addSample(rules.stylesVsManifest, `\`${f.family}\` (stylesCount=${sc}, weightManifest=${wmLen})`);
        }
        if (f.previewWoff2) {
            const fp = path.join(SNAP_DIR, f.previewWoff2);
            if (fs.existsSync(fp)) {
                const info = inspectWoff2File(fp, { checkBrotli: false, headerOnlyBytes: 1024 });
                if (info.magic === "wOF2") {
                    checkedFvar++;
                    if (f.isVariable && !info.hasFvar) {
                        addSample(rules.varClaimedNoFvar, `\`${f.family}\` (\`${f.previewWoff2}\`)`);
                    } else if (!f.isVariable && info.hasFvar) {
                        addSample(rules.staticWithFvar, `\`${f.family}\` (\`${f.previewWoff2}\`)`);
                    }
                }
            }
        }
        if (mirrorCandidates.length < 250 && Array.isArray(f.mirrors) && f.mirrors.some((m) => {
            const u = typeof m === "string" ? m : m?.url;
            return typeof u === "string" && /\.(ttf|otf|zip)(\?|$)/i.test(u);
        })) {
            mirrorCandidates.push(f);
        }
    }

    // Sample 50 direct-mirror downloads (read-only in-memory, no temp clutter)
    const sample = mirrorCandidates.slice(0, 50);
    let mirrorOk = 0;
    let mirrorFail = 0;
    let cursor = 0;
    const worker = async () => {
        while (cursor < sample.length) {
            const f = sample[cursor++];
            const r = await fetchSampleMirrorCount(f);
            if (!r.ok) {
                mirrorFail++;
                continue;
            }
            mirrorOk++;
            if (r.faces !== Number(f.stylesCount || 1)) {
                addSample(rules.mirrorFaceMismatch, `\`${f.family}\`: catalog=${f.stylesCount}, downloaded=${r.faces} (\`${r.url.slice(0, 80)}\`)`);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(10, sample.length) }, worker));

    const out = [
        "# Q3 Audit — Counts & Variable (`fvar`) Consistency",
        "",
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Total catalog families:** ${fonts.length.toLocaleString()}`,
        `- **Preview \`.woff2\` files inspected for \`fvar\`:** ${checkedFvar.toLocaleString()}`,
        `- **50-font mirror download check:** ${mirrorOk} downloaded & counted, ${mirrorFail} unreachable/skipped`,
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
    console.log("Q3_COUNTS:", JSON.stringify({
        totalFonts: fonts.length,
        checkedFvar,
        mirrorOk,
        mirrorFail,
        counts: Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, v.count])),
    }));
}

main();
