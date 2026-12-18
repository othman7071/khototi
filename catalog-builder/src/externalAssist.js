#!/usr/bin/env node
/**
 * Generates `external_todo.html` listing ONLY the filehost-only fonts that do not
 * yet have a direct mirror or local archive in `vault_snapshots/archives/`.
 * Lets you quickly open the page, copy password hints (e.g. dafontfile.org),
 * download into `catalog-builder/incoming/`, and run `npm run ingest && npm run build`.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { writeFileAtomic } = require("./utils");

function buildExternalAssistChecklist({ builderDir, snapshotDir }) {
    const masterPath = path.join(snapshotDir, "catalog_master.json.gz");
    if (!fs.existsSync(masterPath)) {
        throw new Error(`Missing ${masterPath}. Run "npm run build" first.`);
    }
    const master = JSON.parse(zlib.gunzipSync(fs.readFileSync(masterPath)));
    const archivesDir = path.join(snapshotDir, "archives");

    const filehostOnly = (master.fonts || []).filter((f) => {
        const hasZip = fs.existsSync(path.join(archivesDir, `${f.canonicalId}.zip`));
        const hasRar = fs.existsSync(path.join(archivesDir, `${f.canonicalId}.rar`));
        if (hasZip || hasRar || f.localArchive) return false;
        const hasDirect = (f.mirrors || []).some((m) => m.downloadType === "direct_archive");
        return !hasDirect && (f.mirrors || []).length > 0;
    });

    const rowsHtml = filehostOnly
        .map((f, i) => {
            const m = f.mirrors[0];
            const pw = m.passwordHint ? `<button onclick="navigator.clipboard.writeText('${m.passwordHint}')">Copy PW: ${m.passwordHint}</button>` : "";
            return `<tr>
                <td>${i + 1}</td>
                <td><strong>${f.family}</strong><br><small>${f.foundry || "Unknown Foundry"} · ${(f.scripts || []).join("/")}</small></td>
                <td>${m.label}</td>
                <td>${pw} <a href="${m.pageUrl || m.url}" target="_blank" rel="noopener">Open Page ↗</a></td>
            </tr>`;
        })
        .join("\n");

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Khototi — Filehost-Only Download Queue (${filehostOnly.length})</title>
<style>
  body { font-family: "Segoe UI", sans-serif; margin: 28px auto; max-width: 960px; color: #1F2328; background: #fff; padding: 0 16px; }
  h1 { font-size: 18px; margin-bottom: 6px; }
  p { font-size: 13px; color: #59636E; margin-bottom: 18px; }
  code { background: #F6F8FA; padding: 2px 6px; border-radius: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid #E5E7EB; }
  th { font-size: 12px; color: #656D76; font-weight: 600; }
  button, a { font-size: 12px; padding: 4px 10px; border-radius: 6px; border: 1px solid #D1D5DB; background: #F6F8FA; color: #1F2328; text-decoration: none; cursor: pointer; }
  button:hover, a:hover { background: #EEF1F4; }
</style>
</head>
<body>
  <h1>Filehost-Only Font Download Queue (${filehostOnly.length} pending)</h1>
  <p>Save downloaded <code>.zip</code> / <code>.rar</code> files into <code>catalog-builder/incoming/</code>, then run <code>npm run ingest && npm run build</code> to unpack passwords automatically and merge into <code>vault_snapshots/</code>.</p>
  <table>
    <thead><tr><th>#</th><th>Font Family</th><th>Source</th><th>Action</th></tr></thead>
    <tbody>${rowsHtml || '<tr><td colspan="4">All indexed fonts already have direct mirrors or local archives! Add entries to <code>external_feeds.json</code> or drop JSON manifests into <code>raw_cache/external/</code> and re-run <code>npm run build</code>.</td></tr>'}</tbody>
  </table>
</body>
</html>`;

    const outPath = path.join(builderDir, "external_todo.html");
    writeFileAtomic(outPath, html);
    return { outPath, pendingCount: filehostOnly.length };
}

if (require.main === module) {
    const builderDir = path.resolve(__dirname, "..");
    const snapshotDir = path.resolve(builderDir, "..", "vault_snapshots");
    console.log("[assist] Generated:", buildExternalAssistChecklist({ builderDir, snapshotDir }));
}

module.exports = { buildExternalAssistChecklist };
