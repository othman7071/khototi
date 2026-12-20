#!/usr/bin/env node
/**
 * Phase Q2 Section 7.2 #1 — 300-font cold-cache description quality audit.
 * Samples: top-popular 100 + Arabic 100 (disjoint) + random 100 (disjoint, deterministic seed).
 * Writes Markdown report to docs/qa/reports/q2-descriptions-300.md (never touches real vault).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "../..");
const OUT_REPORT = path.join(REPO_ROOT, "docs", "qa", "reports", "q2-descriptions-300.md");
const TMP_PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "khototi-q2-sample300-"));
process.env.FONT_VAULT_TEST_PROFILE = TMP_PROFILE;

const paths = require(path.join(REPO_ROOT, "font-vault", "src", "main", "paths.js"));
paths.ensureVaultDirectories();
const { loadSnapshotData } = require(path.join(REPO_ROOT, "font-vault", "src", "main", "snapshotSync.js"));
const { getFontEditorialBio } = require(path.join(REPO_ROOT, "font-vault", "src", "main", "foundryService.js"));

function seededRand(seed = 42) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 0x100000000;
    };
}

const BOILERPLATE_RE =
    /typewolf is an independent|just google|consider supporting|subscribe|newsletter|cookies?|click here|free download|all rights reserved|fonts here are handpicked|privacy policy|terms of use|add to cart/i;
const MISMATCH_AR_MAC_RE = /dogcow|susan kare|mac in 1984|macintosh.*bitmap/i;

(async () => {
    const startedAt = Date.now();
    try {
        const snap = loadSnapshotData(true);
        const all = [...snap.canonicalById.values()].filter((f) => f && f.family);

        const picked = new Set();
        const addGroup = (items, label, target) => {
            const out = [];
            for (const f of items) {
                if (out.length >= target) break;
                if (picked.has(f.canonicalId)) continue;
                picked.add(f.canonicalId);
                out.push({ font: f, group: label });
            }
            return out;
        };

        const popularSorted = all.slice().sort((a, b) => (b.popularity?.score || 0) - (a.popularity?.score || 0));
        const top100 = addGroup(popularSorted, "top-popular", 100);

        const arabicPool = popularSorted.filter((f) => (f.scripts || []).some((s) => /arab/i.test(s)));
        const arabic100 = addGroup(arabicPool, "arabic", 100);

        const rng = seededRand(20261220);
        const remaining = all.filter((f) => !picked.has(f.canonicalId));
        for (let i = remaining.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
        }
        const random100 = addGroup(remaining, "random", 100);

        const sample = [...top100, ...arabic100, ...random100];
        const rows = [];
        const concurrency = 12;
        let idx = 0;

        async function worker() {
            while (idx < sample.length) {
                const myIdx = idx++;
                const { font: f, group } = sample[myIdx];
                const scripts = Array.isArray(f.scripts) ? f.scripts : [];
                const isAr = scripts.some((s) => /arab/i.test(s));
                try {
                    const res = await Promise.race([
                        getFontEditorialBio(
                            {
                                id: `v8_${f.canonicalId}`,
                                family: f.family,
                                foundry: f.foundry,
                                designer: f.designer,
                                foundryUrl: f.foundryUrl || "",
                                fontsInUseUrl: f.fontsInUseUrl || "",
                                fontDescription: f.fontDescription || "",
                                fontDescriptionSource: f.foundrySource || "",
                                scripts,
                                supports_arabic: isAr,
                                mirrors: Array.isArray(f.mirrors) ? f.mirrors : [],
                            },
                            { skipSlowMyFonts: false }
                        ),
                        new Promise((resolve) => setTimeout(() => resolve({ ok: false, source: "TIMEOUT", description: "" }), 14_000)),
                    ]);
                    rows.push({
                        family: f.family,
                        group,
                        foundry: f.foundry || "",
                        isAr,
                        source: res?.source || "NONE",
                        description: String(res?.description || "").trim(),
                    });
                } catch (err) {
                    rows.push({
                        family: f.family,
                        group,
                        foundry: f.foundry || "",
                        isAr,
                        source: "ERROR",
                        description: "",
                        err: err?.message || String(err),
                    });
                }
            }
        }

        await Promise.all(Array.from({ length: concurrency }, worker));

        // Classify issues
        const issues = {
            boilerplate: [],
            truncated: [],
            noTerminalPunct: [],
            stackedNewlines: [],
            arabicMismatch: [],
            shortNonEmpty: [],
            noBioFound: [],
        };
        const sourceCounts = {};
        const groupCovered = { "top-popular": 0, arabic: 0, random: 0 };

        for (const r of rows) {
            sourceCounts[r.source] = (sourceCounts[r.source] || 0) + 1;
            const d = r.description;
            if (!d) {
                issues.noBioFound.push(r);
                continue;
            }
            groupCovered[r.group] = (groupCovered[r.group] || 0) + 1;
            if (BOILERPLATE_RE.test(d)) issues.boilerplate.push(r);
            if (/(?:\.\.\.|…)$/.test(d)) issues.truncated.push(r);
            if (!/[.!?"”'’)\u061f]$/.test(d)) issues.noTerminalPunct.push(r);
            if (/\n{3,}/.test(d)) issues.stackedNewlines.push(r);
            if (r.isAr && MISMATCH_AR_MAC_RE.test(d) && !/arabic/i.test(d)) issues.arabicMismatch.push(r);
            if (d.length < 60) issues.shortNonEmpty.push(r);
        }

        const escMd = (s) => String(s || "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 140);
        const lines = [
            "# Phase Q2 — 300-Font Cold-Cache Description Audit",
            "",
            `- **Run date:** ${new Date().toISOString()}`,
            `- **Duration:** ${Math.round((Date.now() - startedAt) / 1000)} s`,
            `- **Sample:** 300 fonts (100 top-popular, 100 Arabic, 100 random disjoint; cold cache in isolated temp profile)`,
            "",
            "## Coverage by Group",
            "| Group | Sampled | With Description | Coverage |",
            "| :--- | ---: | ---: | ---: |",
            `| top-popular | ${top100.length} | ${groupCovered["top-popular"]} | ${Math.round((groupCovered["top-popular"] / Math.max(1, top100.length)) * 100)}% |`,
            `| arabic | ${arabic100.length} | ${groupCovered.arabic} | ${Math.round((groupCovered.arabic / Math.max(1, arabic100.length)) * 100)}% |`,
            `| random | ${random100.length} | ${groupCovered.random} | ${Math.round((groupCovered.random / Math.max(1, random100.length)) * 100)}% |`,
            "",
            "## Sources",
            "| Source | Count |",
            "| :--- | ---: |",
            ...Object.entries(sourceCounts)
                .sort((a, b) => b[1] - a[1])
                .map(([k, v]) => `| ${k} | ${v} |`),
            "",
            "## Rule Summary",
            "| Rule | Count |",
            "| :--- | ---: |",
            `| Promo / boilerplate phrase | ${issues.boilerplate.length} |`,
            `| Truncated ending (\`...\` / \`…\`) | ${issues.truncated.length} |`,
            `| Missing terminal punctuation | ${issues.noTerminalPunct.length} |`,
            `| 3+ consecutive newlines | ${issues.stackedNewlines.length} |`,
            `| Arabic ↔ Mac bitmap mismatch | ${issues.arabicMismatch.length} |`,
            `| Short (< 60 chars, non-empty) | ${issues.shortNonEmpty.length} |`,
            `| No web description found | ${issues.noBioFound.length} |`,
            "",
        ];

        for (const [label, list] of [
            ["Promo / Boilerplate", issues.boilerplate],
            ["Truncated Endings", issues.truncated],
            ["Missing Terminal Punctuation", issues.noTerminalPunct],
            ["Stacked Newlines", issues.stackedNewlines],
            ["Arabic Mismatches", issues.arabicMismatch],
            ["Short (< 60 chars)", issues.shortNonEmpty],
            ["No Description Found (first 50)", issues.noBioFound],
        ]) {
            lines.push(`## ${label} (${list.length})`);
            if (list.length === 0) {
                lines.push("*(None)*", "");
                continue;
            }
            lines.push("| Family | Group | Source | Snippet |");
            lines.push("| :--- | :--- | :--- | :--- |");
            for (const r of list.slice(0, 50)) {
                lines.push(`| ${escMd(r.family)} | ${r.group} | ${escMd(r.source)} | ${escMd(r.description || r.err || "")} |`);
            }
            lines.push("");
        }

        fs.mkdirSync(path.dirname(OUT_REPORT), { recursive: true });
        fs.writeFileSync(OUT_REPORT, lines.join("\n"), "utf8");
        console.log(
            "AUDIT_300_OK",
            JSON.stringify({
                durationSec: Math.round((Date.now() - startedAt) / 1000),
                coverage: groupCovered,
                sourceCounts,
                issueCounts: Object.fromEntries(Object.entries(issues).map(([k, v]) => [k, v.length])),
                reportPath: OUT_REPORT,
            })
        );
    } finally {
        fs.rmSync(TMP_PROFILE, { recursive: true, force: true });
    }
})();
