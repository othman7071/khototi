const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO_ROOT = path.resolve(__dirname, "../..");
const APP_JS = path.join(REPO_ROOT, "font-vault", "src", "renderer", "app-adobe.js");
const OUT_FILE = path.join(REPO_ROOT, "docs", "qa", "reports", "q3-opentype.md");

function main() {
    const src = fs.readFileSync(APP_JS, "utf8");
    const m = src.match(/const OT_LABELS = (\{[\s\S]*?\n    \});/);
    if (!m) throw new Error("Could not locate OT_LABELS in app-adobe.js");
    const OT_LABELS = vm.runInNewContext(`(${m[1]})`);

    const rows = [];
    let issues = 0;
    for (const [tag, info] of Object.entries(OT_LABELS)) {
        const textDiff = info.before !== info.after;
        const cssDiff = Boolean(info.beforeCss && info.afterCss && info.beforeCss !== info.afterCss);
        const varDiff = Boolean(info.beforeVariant && info.afterVariant && info.beforeVariant !== info.afterVariant);
        const arOk = !info.arBefore || (info.arBefore !== info.arAfter);
        const ok = (textDiff || cssDiff || varDiff) && arOk;
        if (!ok) issues++;
        rows.push({ tag, name: info.name, before: info.before, after: info.after, arBefore: info.arBefore || "", arAfter: info.arAfter || "", textDiff, cssDiff, varDiff, ok });
    }

    const out = [
        "# Q3 Audit — OpenType Feature Samples (`OT_LABELS`)",
        "",
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Source:** \`font-vault/src/renderer/app-adobe.js\``,
        `- **Total entries checked:** ${rows.length}`,
        `- **Issues found:** ${issues}`,
        "",
        "| Tag | Name | Before | After | AR Before → After | Text Diff | CSS Diff | Status |",
        "| :--- | :--- | :--- | :--- | :--- | :---: | :---: | :---: |",
        ...rows.map((r) => `| \`${r.tag}\` | ${r.name} | \`${r.before}\` | \`${r.after}\` | ${r.arBefore ? `\`${r.arBefore}\` → \`${r.arAfter}\`` : "—"} | ${r.textDiff ? "Yes" : "No"} | ${r.cssDiff || r.varDiff ? "Yes" : "No"} | ${r.ok ? "OK" : "**ISSUE**"} |`),
        "",
    ];

    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, out.join("\n"), "utf8");
    console.log("Q3_OPENTYPE:", JSON.stringify({ total: rows.length, issues }));
}

main();
