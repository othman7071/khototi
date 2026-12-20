const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const REPO_ROOT = path.resolve(__dirname, "../..");
const SNAP_DIR = path.join(REPO_ROOT, "vault_snapshots");
const OUT_FILE = path.join(REPO_ROOT, "docs", "qa", "reports", "q3-descriptions.md");

const BOILERPLATE_RE =
    /\b(typewolf|just google|consider supporting|subscribe|cookie|click here|free download|all rights reserved|fondfont|buy now|download now|read our privacy)\b/i;

function isMixedLangScraperJunk(text) {
    // Flag single sentence mixing Cyrillic/CJK with Latin boilerplate or broken encoding artifacts
    const hasCyrillic = /[\u0400-\u04FF]/.test(text);
    const hasArabic = /[\u0600-\u06FF]/.test(text);
    const hasLatin = /[A-Za-z]{4,}/.test(text);
    if (/\uFFFD|Ã©|Ã¨|â€™|â€œ|â€/.test(text)) return true;
    const sentences = text.split(/[.!?]+/).filter(Boolean);
    for (const s of sentences) {
        if (hasCyrillic && /[A-Za-z]{6,}/.test(s) && /[\u0400-\u04FF]{4,}/.test(s)) return true;
        if (hasArabic && hasLatin && /\b(download|font|copyright|free)\b/i.test(s) && /[\u0600-\u06FF]{4,}/.test(s)) return true;
    }
    return false;
}

function addSample(bucket, item) {
    bucket.count++;
    if (bucket.samples.length < 50) bucket.samples.push(item);
}

function runAuditOnRecords(records) {
    const rules = {
        boilerplate: { label: "Promo / boilerplate phrases", count: 0, samples: [] },
        stackedNewlines: { label: "3+ consecutive newlines", count: 0, samples: [] },
        noTerminalPunct: { label: "Missing terminal punctuation / ends mid-word", count: 0, samples: [] },
        shortUnder60: { label: "Under 60 characters", count: 0, samples: [] },
        mixedScraperJunk: { label: "Mixed-language / mojibake scraper junk", count: 0, samples: [] },
        duplicateAcrossFoundries: { label: "Identical description reused across different foundries", count: 0, samples: [] },
    };

    const byNormText = new Map();
    let totalWithDesc = 0;

    for (const rec of records) {
        const desc = String(rec.description || "");
        const trimmed = desc.trim();
        if (!trimmed) continue;
        totalWithDesc++;
        const ex = (note) => `**${rec.name}** (${rec.source}): ${note} — \`${trimmed.slice(0, 120).replace(/\r?\n/g, "\\n").replace(/`/g, "'")}\``;

        if (BOILERPLATE_RE.test(trimmed)) {
            const m = trimmed.match(BOILERPLATE_RE);
            addSample(rules.boilerplate, ex(`matched \`${m[0]}\``));
        }
        if (/\n\s*\n\s*\n/.test(desc)) {
            addSample(rules.stackedNewlines, ex("3+ newlines"));
        }
        if (!/[.!?؟…"'\])]\s*$/.test(trimmed)) {
            addSample(rules.noTerminalPunct, ex(`ends with \`${trimmed.slice(-24)}\``));
        }
        if (trimmed.length < 60) {
            addSample(rules.shortUnder60, ex(`len=${trimmed.length}`));
        }
        if (isMixedLangScraperJunk(trimmed)) {
            addSample(rules.mixedScraperJunk, ex("mixed script / mojibake"));
        }
        if (trimmed.length >= 60) {
            const key = trimmed.toLowerCase().replace(/\s+/g, " ");
            const arr = byNormText.get(key) || [];
            arr.push(rec.name);
            byNormText.set(key, arr);
        }
    }

    for (const [key, names] of byNormText.entries()) {
        const uniq = [...new Set(names)];
        if (uniq.length > 1) {
            addSample(
                rules.duplicateAcrossFoundries,
                `${uniq.slice(0, 5).join(", ")} (${uniq.length} entries) — \`${key.slice(0, 100).replace(/`/g, "'")}\``
            );
        }
    }

    return { totalWithDesc, rules };
}

function main() {
    const records = [];

    const fdbPath = path.join(SNAP_DIR, "foundry_db.json.gz");
    if (fs.existsSync(fdbPath)) {
        const fdb = JSON.parse(zlib.gunzipSync(fs.readFileSync(fdbPath)).toString("utf8"));
        const list = Array.isArray(fdb.foundries) ? fdb.foundries : Object.values(fdb.foundries || {});
        for (const f of list) {
            if (f && f.description) {
                records.push({ name: f.name || f.canonicalName || "?", source: "foundry_db", description: f.description });
            }
        }
    }

    const cachePath = path.join(SNAP_DIR, "foundry_lookup_cache.json");
    if (fs.existsSync(cachePath)) {
        const cache = JSON.parse(fs.readFileSync(cachePath, "utf8"));
        const entries = cache.entries || cache.foundries || cache;
        for (const [k, v] of Object.entries(entries)) {
            const desc = typeof v === "string" ? v : v?.description || v?.profile?.description || "";
            if (desc) {
                records.push({ name: v?.name || k, source: "foundry_lookup_cache", description: desc });
            }
        }
    }

    const { totalWithDesc, rules } = runAuditOnRecords(records);

    let q2Summary = "";
    const q2Path = path.join(REPO_ROOT, "docs", "qa", "reports", "q2-descriptions-300.md");
    if (fs.existsSync(q2Path)) {
        const lines = fs.readFileSync(q2Path, "utf8").split(/\r?\n/).slice(0, 28);
        q2Summary = lines.join("\n");
    }

    const out = [
        "# Q3 Audit — Descriptions (`foundry_db.json.gz` + `foundry_lookup_cache.json`)",
        "",
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Total entries scanned (with description):** ${totalWithDesc.toLocaleString()}`,
        "",
        "## Summary Counts",
        "",
        "| Rule | Count |",
        "| :--- | ---: |",
        ...Object.values(rules).map((r) => `| ${r.label} | ${r.count.toLocaleString()} |`),
        "",
    ];

    if (q2Summary) {
        out.push("## Runtime 300-Font Sample Cross-Reference (`q2-descriptions-300.md`)", "", q2Summary, "");
    }

    for (const r of Object.values(rules)) {
        out.push(`## ${r.label} (${r.count.toLocaleString()})`, "");
        if (r.samples.length === 0) {
            out.push("_None found._", "");
        } else {
            r.samples.forEach((s, i) => out.push(`${i + 1}. ${s}`));
            if (r.count > r.samples.length) out.push(`- _…and ${(r.count - r.samples.length).toLocaleString()} more._`);
            out.push("");
        }
    }

    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, out.join("\n"), "utf8");
    console.log("Q3_DESCRIPTIONS:", JSON.stringify({ totalWithDesc, counts: Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, v.count])) }));
}

main();
