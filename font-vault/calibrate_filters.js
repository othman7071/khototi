/**
 * Empirical Typographic Calibration Script (calibrate_filters.js)
 * Samples ~50 real fonts from %APPDATA%\AdobeFontVault\vault_db.json,
 * extracts OS/2 binary tables + opentype.js glyph metrics + Chromium Canvas
 * optical ink density, stem-vs-bar stroke contrast, and aspect width ratios.
 *
 * Run with: node calibrate_filters.js
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

if (!process.versions.electron) {
    const electronPath = require("electron");
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const res = spawnSync(electronPath, [__filename], { env, encoding: "utf8" });
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    process.exit(res.status || 0);
}

const { app, BrowserWindow } = require("electron");
const opentype = require("opentype.js");
const { loadVaultDb } = require("./src/main/vaultStore");

function pickSampleFonts(families, targetCount = 50) {
    const picks = [];
    const seen = new Set();
    const add = (fam) => {
        if (!fam || seen.has(fam.id)) return;
        const primary =
            (fam.faces || []).find((f) => /^(regular|roman|normal|book|medium)$/i.test(f.style)) ||
            (fam.faces || [])[0];
        if (!primary || !primary.file_path || !fs.existsSync(primary.file_path)) return;
        seen.add(fam.id);
        picks.push({ fam, face: primary });
    };

    // Prioritize diverse buckets (weights, widths, styles, scripts)
    const queries = [
        (f) => f.weightClass <= 300,
        (f) => f.weightClass >= 700,
        (f) => f.widthProportion === "condensed",
        (f) => f.widthProportion === "extended",
        (f) => (f.styles || []).includes("kufic"),
        (f) => (f.styles || []).includes("diwani"),
        (f) => (f.styles || []).includes("ruqaa"),
        (f) => (f.styles || []).includes("thuluth"),
        (f) => (f.styles || []).includes("naskh"),
        (f) => (f.styles || []).includes("handwritten"),
        (f) => f.script === "EN",
        (f) => f.script === "AR/EN",
    ];
    for (const pred of queries) {
        for (const f of families.filter(pred).slice(0, 5)) add(f);
    }
    for (const f of families) {
        if (picks.length >= targetCount) break;
        add(f);
    }
    return picks.slice(0, targetCount);
}

function readOpenTypeMetrics(filePath) {
    const buf = fs.readFileSync(filePath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const font = opentype.parse(ab);
    const os2 = font.tables?.os2 || {};
    const upm = font.unitsPerEm || 1000;
    const arSample = ["ب", "ت", "س", "م", "ن"];
    const advs = arSample.map((ch) => font.charToGlyph(ch)?.advanceWidth || 0).filter((w) => w > 0);
    const avgAdvRatio = advs.length ? Number((advs.reduce((a, b) => a + b, 0) / advs.length / upm).toFixed(3)) : null;

    // Also inspect glyph contour/ink metrics directly from opentype bbox vs advance
    const alefG = font.charToGlyph("ا");
    const alefBox = alefG && alefG.getBoundingBox ? alefG.getBoundingBox() : null;
    const alefW = alefBox ? Math.max(alefBox.x2 - alefBox.x1, 1) / upm : null;

    return {
        usWeightClass: os2.usWeightClass || null,
        usWidthClass: os2.usWidthClass || null,
        panoseContrast: Array.isArray(os2.panose) ? os2.panose[4] : null,
        panoseWeight: Array.isArray(os2.panose) ? os2.panose[2] : null,
        avgAdvRatio,
        alefWRatio: alefW ? Number(alefW.toFixed(3)) : null,
    };
}

app.whenReady().then(async () => {
    const db = loadVaultDb();
    const samples = pickSampleFonts(db.families, 50);

    const win = new BrowserWindow({
        show: false,
        width: 400,
        height: 400,
        webPreferences: { contextIsolation: false, nodeIntegration: false },
    });

    const htmlPath = path.join(os.tmpdir(), `calibrate_${Date.now()}.html`);
    fs.writeFileSync(htmlPath, `<!DOCTYPE html><html><head><style id="ff"></style></head><body><canvas id="c" width="200" height="200"></canvas></body></html>`);
    await win.loadFile(htmlPath);

    const rows = [];
    for (let i = 0; i < samples.length; i++) {
        const { fam, face } = samples[i];
        const ot = readOpenTypeMetrics(face.file_path);
        const fileUrl = "file:///" + face.file_path.replace(/\\/g, "/");
        const alias = `CalFont_${i}`;

        const canvasMetrics = await win.webContents.executeJavaScript(`
            (async () => {
                const ff = document.getElementById("ff");
                ff.textContent = '@font-face { font-family: "${alias}"; src: url("${fileUrl}"); }';
                try { await document.fonts.load('64px "${alias}"'); } catch {}

                const c = document.getElementById("c");
                const ctx = c.getContext("2d", { willReadFrequently: true });
                const S = 200;

                function measure(txt, px) {
                    ctx.clearRect(0, 0, S, S);
                    ctx.fillStyle = "#fff";
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.font = px + 'px "${alias}", sans-serif';
                    ctx.fillText(txt, S / 2, S / 2);
                    const d = ctx.getImageData(0, 0, S, S).data;
                    let minX = S, minY = S, maxX = -1, maxY = -1, ink = 0;
                    for (let y = 0; y < S; y++) {
                        for (let x = 0; x < S; x++) {
                            if (d[(y * S + x) * 4 + 3] > 64) {
                                ink++;
                                if (x < minX) minX = x;
                                if (x > maxX) maxX = x;
                                if (y < minY) minY = y;
                                if (y > maxY) maxY = y;
                            }
                        }
                    }
                    if (ink < 10) return null;
                    const bw = maxX - minX + 1, bh = maxY - minY + 1;
                    const hRuns = [], vRuns = [];
                    for (let y = minY; y <= maxY; y++) {
                        let r = 0;
                        for (let x = minX; x <= maxX; x++) {
                            if (d[(y * S + x) * 4 + 3] > 96) r++;
                            else if (r > 0) { hRuns.push(r); r = 0; }
                        }
                        if (r > 0) hRuns.push(r);
                    }
                    for (let x = minX; x <= maxX; x++) {
                        let r = 0;
                        for (let y = minY; y <= maxY; y++) {
                            if (d[(y * S + x) * 4 + 3] > 96) r++;
                            else if (r > 0) { vRuns.push(r); r = 0; }
                        }
                        if (r > 0) vRuns.push(r);
                    }
                    const pct = (arr, q) => {
                        if (!arr.length) return 0;
                        const s = arr.slice().sort((a,b) => a - b);
                        return s[Math.floor((s.length - 1) * q)];
                    };
                    return {
                        ink,
                        bw,
                        bh,
                        density: Number((ink / (bw * bh)).toFixed(3)),
                        aspect: Number((bw / Math.max(bh, 1)).toFixed(2)),
                        hMed: pct(hRuns, 0.5),
                        hP80: pct(hRuns, 0.8),
                        vMed: pct(vRuns, 0.5),
                        vP20: pct(vRuns, 0.2),
                        vP80: pct(vRuns, 0.8),
                    };
                }

                const isEnOnly = ${JSON.stringify(fam.script === "EN")};
                const sample = measure(isEnOnly ? "H O M e" : "ا ب ح م و", 52);
                const stem = measure(isEnOnly ? "I" : "ا", 96);
                const bar = measure(isEnOnly ? "H" : "ـبـ", 96);
                const widthM = measure(isEnOnly ? "HAMBUR" : "بتسمن", 44);
                return { sample, stem, bar, widthM };
            })();
        `);

        const density = canvasMetrics.sample?.density || 0;
        // Measure stroke variation across ALL strokes (p80/p20 + stem/bar)
        const vThick = canvasMetrics.stem?.hMed || 1;
        const hThick = canvasMetrics.bar?.vMed || 1;
        const stemBarRatio = Number((Math.max(vThick, hThick) / Math.min(vThick, hThick)).toFixed(2));
        const allThicknessSpread = canvasMetrics.sample
            ? Number((Math.max(canvasMetrics.sample.vP80, canvasMetrics.sample.hP80) / Math.max(1, Math.min(canvasMetrics.sample.vP20, canvasMetrics.sample.vMed))).toFixed(2))
            : 1;

        rows.push({
            family: fam.family.slice(0, 26),
            style: face.style.slice(0, 12),
            script: fam.script,
            styles: (fam.styles || []).join(","),
            os2W: ot.usWeightClass,
            os2Wd: ot.usWidthClass,
            panC: ot.panoseContrast,
            advR: ot.avgAdvRatio,
            inkDen: density,
            stemBarR: stemBarRatio,
            spreadR: allThicknessSpread,
            wAspect: canvasMetrics.widthM?.aspect || 0,
        });
    }

    try { fs.unlinkSync(htmlPath); } catch {}

    console.log("\n=== CALIBRATION REPORT (" + rows.length + " REAL VAULT FONTS) ===");
    console.table(rows);

    // Summary percentiles
    const densities = rows.map((r) => r.inkDen).filter(Boolean).sort((a, b) => a - b);
    const stemRatios = rows.map((r) => r.stemBarR).filter(Boolean).sort((a, b) => a - b);
    const aspects = rows.map((r) => r.wAspect).filter(Boolean).sort((a, b) => a - b);
    const advRs = rows.map((r) => r.advR).filter(Boolean).sort((a, b) => a - b);
    const q = (arr, p) => arr[Math.floor((arr.length - 1) * p)];

    console.log("\n=== QUANTILE DISTRIBUTION ===");
    console.log("inkDensity :", { p10: q(densities, 0.1), p25: q(densities, 0.25), p50: q(densities, 0.5), p75: q(densities, 0.75), p90: q(densities, 0.9) });
    console.log("stemBarR   :", { p10: q(stemRatios, 0.1), p25: q(stemRatios, 0.25), p50: q(stemRatios, 0.5), p75: q(stemRatios, 0.75), p90: q(stemRatios, 0.9) });
    console.log("widthAspect:", { p10: q(aspects, 0.1), p25: q(aspects, 0.25), p50: q(aspects, 0.5), p75: q(aspects, 0.75), p90: q(aspects, 0.9) });
    console.log("avgAdvRatio:", { p10: q(advRs, 0.1), p25: q(advRs, 0.25), p50: q(advRs, 0.5), p75: q(advRs, 0.75), p90: q(advRs, 0.9) });

    app.quit();
});
