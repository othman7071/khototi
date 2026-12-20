const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const REPO_ROOT = path.resolve(__dirname, "../..");
const CAT_PATH = path.join(REPO_ROOT, "vault_snapshots", "catalog_master.json.gz");
const OUT_FILE = path.join(REPO_ROOT, "docs", "qa", "reports", "q3-families.md");

const JUNK_FAMILY_RE = /^(updated|untitled|download|free\s*download|free|font|new\s*font|test|demo|sample)$/i;
const ARTIFACT_FAMILY_RE = /(https?:\/\/|\.(com|net|org|zip|rar|ttf|otf)$|\bdownload\b|\bfree\s+for\s+personal\b|\(updated|\bver\.?\s*\d)/i;
const SUFFIX_RE = /\s+(pro|std|regular|demo|free|trial|vf|variable|alt|bold|italic|light|condensed|display)$/i;

function addSample(bucket, val) {
    bucket.count++;
    if (bucket.samples.length < 50) bucket.samples.push(val);
}

function main() {
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(CAT_PATH)).toString("utf8"));
    const fonts = cat.fonts || [];

    const rules = {
        junkExact: { label: "Exact junk family names (`UPDATED`, `Untitled`, `Download`, etc.)", count: 0, samples: [] },
        filenameOrUrlArtifact: { label: "Filename, URL, or release artifacts in family name", count: 0, samples: [] },
        emptyScripts: { label: "Empty `scripts` array", count: 0, samples: [] },
        casePunctDupes: { label: "Duplicate families differing only by case/punctuation", count: 0, samples: [] },
        suffixDupes: { label: "Duplicate families differing only by suffix (`Pro`, `Std`, `Demo`, etc.)", count: 0, samples: [] },
        itfLatinCheck: { label: "Popular Latin fonts attributed to `Indian Type Foundry` (Q-03)", count: 0, samples: [] },
    };

    const byNorm = new Map();
    const byBase = new Map();

    for (const f of fonts) {
        const name = String(f.family || "").trim();
        const ex = `\`${name.replace(/`/g, "'")}\` (id=\`${f.canonicalId}\`, foundry=\`${f.foundry || ""}\`, pop=${f.popularity?.score || 0})`;

        if (JUNK_FAMILY_RE.test(name)) addSample(rules.junkExact, ex);
        if (ARTIFACT_FAMILY_RE.test(name)) addSample(rules.filenameOrUrlArtifact, ex);
        if (!Array.isArray(f.scripts) || f.scripts.length === 0) addSample(rules.emptyScripts, ex);

        if (
            String(f.foundry || "").toLowerCase() === "indian type foundry" &&
            (f.popularity?.score || 0) >= 75 &&
            Array.isArray(f.scripts) && f.scripts.includes("Latin") && !f.scripts.includes("Devanagari")
        ) {
            addSample(rules.itfLatinCheck, ex);
        }

        const normKey = name.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
        if (normKey) {
            const arr = byNorm.get(normKey) || [];
            arr.push(name);
            byNorm.set(normKey, arr);
        }

        const baseKey = name.replace(SUFFIX_RE, "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
        if (baseKey && baseKey !== normKey && baseKey.length >= 4) {
            const arr = byBase.get(baseKey) || [];
            arr.push(name);
            byBase.set(baseKey, arr);
        }
    }

    for (const [, names] of byNorm.entries()) {
        if (names.length > 1) addSample(rules.casePunctDupes, [...new Set(names)].map((n) => `\`${n.replace(/`/g, "'")}\``).join(" / "));
    }
    for (const [baseKey, names] of byBase.entries()) {
        const uniq = [...new Set(names)];
        if (uniq.length > 1 && byNorm.has(baseKey)) {
            addSample(rules.suffixDupes, `base \`${baseKey}\`: ${uniq.slice(0, 6).map((n) => `\`${n.replace(/`/g, "'")}\``).join(", ")}`);
        }
    }

    const out = [
        "# Q3 Audit — Families (`catalog_master.json.gz`)",
        "",
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Total families scanned:** ${fonts.length.toLocaleString()}`,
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
    console.log("Q3_FAMILIES:", JSON.stringify({ totalFonts: fonts.length, counts: Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, v.count])) }));
}

main();
