const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const REPO_ROOT = path.resolve(__dirname, "../..");
const CAT_PATH = path.join(REPO_ROOT, "vault_snapshots", "catalog_master.json.gz");
const OUT_FILE = path.join(REPO_ROOT, "docs", "qa", "reports", "q3-foundries.md");

// Mirror current app-adobe.js display-time logic to identify remaining stragglers
function normalizeFoundryDisplay(raw) {
    let s = String(raw || "").trim();
    if (!s) return "";
    if (!/\s/.test(s) && !/[@]|^www\.|^https?:\/\//i.test(s)) {
        s = s.replace(/\.(com|net|org|io|co)$/i, "");
    }
    return s.trim();
}

function isCleanFoundryName(raw) {
    const name = String(raw || "").trim();
    if (!name || name.length < 2 || name.length > 55) return false;
    if (/^(unknown|__designer__|designer)$/i.test(name)) return false;
    if (!/^[A-Za-z0-9\u0600-\u06FF]/.test(name)) return false;
    if (/\S+@\S+\.\S+|\\251|https?:\/\/|\bwww\./i.test(name)) return false;
    if (/\.(com|net|org|io|co|ru|ir|info|biz|me|shop|store|tv|cc|uk|de|fr)\b/i.test(name)) return false;
    if (/^\d{1,4}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(\s+\d{2,4})?$/i.test(name)) return false;
    if (/^\d{4}[-/.]\d{1,2}([-/.]\d{1,2})?$/.test(name)) return false;
    if (/^\d+$/.test(name)) return false;
    if (/^\d+\s*(std|pro|lt|pt|px|ot|tt|regular|bold|italic|light|medium|black|thin|vf)$/i.test(name)) return false;
    if (/^\d+[a-f]\d+$/i.test(name) || /^\d[kK]\d{2}$/.test(name)) return false;
    if (/^\d{2,}[a-z]{6,}$/.test(name)) return false;
    if (name.split(/\s+/).length >= 6) return false;
    if (/[?!|[\]{}]|\.\.\.|:\s/.test(name) || /^["'`]/.test(name)) return false;
    if (/\b(complete\s+family|upgrade|ver\.?\s*\d|beta\s*v?\d|a\s+big\s+pile|gift\s+for|thank\s+you|please|anyone|looking\s+for|help\s+me|free\s+for|pro\s+family|\d+x\s|ttf|otf|woff|font\s*\/|шрифт|download|free\s*font|updated|click\s+here|buy\s+now)\b/i.test(name)) {
        return false;
    }
    return true;
}

function addSample(bucket, val) {
    bucket.count++;
    if (bucket.samples.length < 50) bucket.samples.push(val);
}

function main() {
    const cat = JSON.parse(zlib.gunzipSync(fs.readFileSync(CAT_PATH)).toString("utf8"));
    const counts = new Map();
    for (const f of cat.fonts || []) {
        const fn = String(f.foundry || "").trim();
        if (!fn) continue;
        counts.set(fn, (counts.get(fn) || 0) + 1);
    }

    const rules = {
        dates: { label: "Date-like foundry names (`23 Jun`, `2024-01`)", count: 0, samples: [] },
        versionOrStyle: { label: "Version/style tokens (`160 Std`, `v1.0`)", count: 0, samples: [] },
        digitsOrHex: { label: "Digits-only or hex codes (`26A1`, `2K22`)", count: 0, samples: [] },
        urlsOrDomains: { label: "URLs or domain names (`177Studio.com`, `.ru`, `www.`)", count: 0, samples: [] },
        emailsOrEscapes: { label: "Emails or octal escapes", count: 0, samples: [] },
        sentenceLike: { label: "Sentence-like (>5 words or junk verbs)", count: 0, samples: [] },
        singleChar: { label: "Single-character names", count: 0, samples: [] },
        dupesNormalized: { label: "Case / punctuation / domain duplicates", count: 0, samples: [] },
        appFilterBlocked: { label: "Blocked by current app filter (`isCleanFoundryName`)", count: 0, samples: [] },
        appFilterStragglers: { label: "Suspicious stragglers still passing app filter", count: 0, samples: [] },
    };

    const byNormKey = new Map();
    const sortedEntries = [...counts.entries()].sort((a, b) => b[1] - a[1]);

    for (const [fn, c] of sortedEntries) {
        const ex = `\`${fn.replace(/`/g, "'")}\` (${c} fonts)`;
        const disp = normalizeFoundryDisplay(fn);
        const passesApp = isCleanFoundryName(disp);
        if (!passesApp) addSample(rules.appFilterBlocked, ex);

        if (/^\d{1,4}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(\s+\d{2,4})?$/i.test(fn) ||
            /^\d{4}[-/.]\d{1,2}([-/.]\d{1,2})?$/.test(fn)) {
            addSample(rules.dates, ex);
        }
        if (/^\d+\s*(std|pro|lt|pt|px|ot|tt|regular|bold|italic|light|medium|black|thin|vf)$/i.test(fn) ||
            /\b(v\d+\.\d+|ver\.?\s*\d+|beta\s*\d*)\b/i.test(fn)) {
            addSample(rules.versionOrStyle, ex);
        }
        if (/^\d+$/.test(fn) || /^\d+[a-f]\d+$/i.test(fn) || /^\d[kK]\d{2}$/.test(fn)) {
            addSample(rules.digitsOrHex, ex);
        }
        if (/https?:\/\/|\bwww\.|\.(com|net|org|io|co|ru|ir|info|biz|me|shop|store|tv|cc|uk|de|fr|design|studio|xyz|art|pro|site|online)\b/i.test(fn)) {
            addSample(rules.urlsOrDomains, ex);
        }
        if (/\S+@\S+\.\S+|\\251/.test(fn)) {
            addSample(rules.emailsOrEscapes, ex);
        }
        if (fn.split(/\s+/).length >= 6 || /\b(download|free\s+font|buy\s+now|click\s+here|copyright|all\s+rights|reserved|http|created\s+by|designed\s+by|typeface\s+by|powered\s+by|font\s+by)\b/i.test(fn)) {
            addSample(rules.sentenceLike, ex);
        }
        if (fn.length === 1) {
            addSample(rules.singleChar, ex);
        }

        // Check if suspicious straggler still passes app filter
        if (passesApp) {
            const isSuspicious =
                /\.(xyz|art|site|online|design|studio|club|store|net|de|uk|fr|jp|kr|cn|es|it|nl|pl|se|ch|at|br|ca|au|in|tr|id)\b/i.test(disp) ||
                /\b(copyright|rights\s+reserved|all\s+rights|created\s+by|designed\s+by|font\s+by|powered\s+by|free\s+for\s+personal|personal\s+use|demo\s+only|trial\s+only|commercial\s+use)\b/i.test(disp) ||
                /^[^A-Za-z\u0600-\u06FF]*\d{3,}[^A-Za-z]*$/.test(disp) ||
                /^.{1,2}$/.test(disp);
            if (isSuspicious) addSample(rules.appFilterStragglers, ex);
        }

        const normKey = disp.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
        if (normKey) {
            const arr = byNormKey.get(normKey) || [];
            arr.push(fn);
            byNormKey.set(normKey, arr);
        }
    }

    for (const [, names] of byNormKey.entries()) {
        if (names.length > 1) {
            addSample(rules.dupesNormalized, names.map((n) => `\`${n.replace(/`/g, "'")}\` (${counts.get(n)})`).join(" / "));
        }
    }

    const out = [
        "# Q3 Audit — Foundry Names (`catalog_master.json.gz`)",
        "",
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Total unique non-empty foundry names:** ${counts.size.toLocaleString()}`,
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
    console.log("Q3_FOUNDRIES:", JSON.stringify({ uniqueFoundries: counts.size, counts: Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, v.count])) }));
}

main();
