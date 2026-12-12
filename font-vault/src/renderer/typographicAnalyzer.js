(function (global) {
    "use strict";

    const SIZE = 200;
    const canvas = typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(SIZE, SIZE)
        : document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    function clearCanvas() {
        ctx.clearRect(0, 0, SIZE, SIZE);
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.textAlign = "center";
    }

    function measureInkStats(text, fontFamily, fontPx) {
        clearCanvas();
        ctx.font = `${fontPx}px "${fontFamily}", sans-serif`;
        ctx.fillText(text, SIZE / 2, SIZE / 2);

        const img = ctx.getImageData(0, 0, SIZE, SIZE).data;
        let minX = SIZE, minY = SIZE, maxX = -1, maxY = -1;
        let inkCount = 0;

        for (let y = 0; y < SIZE; y++) {
            for (let x = 0; x < SIZE; x++) {
                const a = img[(y * SIZE + x) * 4 + 3];
                if (a > 64) {
                    inkCount++;
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }
        }

        if (inkCount < 10 || maxX <= minX || maxY <= minY) {
            return { inkCount: 0, bboxW: 0, bboxH: 0, density: 0, medianHRun: 0, medianVRun: 0 };
        }

        const bboxW = maxX - minX + 1;
        const bboxH = maxY - minY + 1;
        const density = inkCount / (bboxW * bboxH);

        const hRuns = [];
        for (let y = minY; y <= maxY; y++) {
            let run = 0;
            for (let x = minX; x <= maxX; x++) {
                const a = img[(y * SIZE + x) * 4 + 3];
                if (a > 96) run++;
                else if (run > 0) { hRuns.push(run); run = 0; }
            }
            if (run > 0) hRuns.push(run);
        }

        const vRuns = [];
        for (let x = minX; x <= maxX; x++) {
            let run = 0;
            for (let y = minY; y <= maxY; y++) {
                const a = img[(y * SIZE + x) * 4 + 3];
                if (a > 96) run++;
                else if (run > 0) { vRuns.push(run); run = 0; }
            }
            if (run > 0) vRuns.push(run);
        }

        const median = (arr) => {
            if (!arr.length) return 0;
            const s = arr.slice().sort((a, b) => a - b);
            return s[Math.floor(s.length * 0.5)];
        };

        return {
            inkCount,
            bboxW,
            bboxH,
            density,
            medianHRun: median(hRuns),
            medianVRun: median(vRuns),
        };
    }

    /**
     * Self-Calibrated Typographic Visual Analyzer (tuned from calibrate_filters.js quantiles):
     *  - inkDensity quantiles: p10=0.129, p25=0.172, p50=0.193, p75=0.252, p90=0.295
     *  - stemBarR quantiles  : p10=1.00,  p25=1.11,  p50=1.38,  p75=1.60,  p90=3.43
     *  - widthAspect quantiles: p10=1.71, p25=2.45,  p50=2.92,  p75=3.48,  p90=3.74
     */
    async function analyzeFontVisually(alias, fam) {
        if (!ctx) return null;
        try {
            if (document.fonts && document.fonts.load) {
                await Promise.race([
                    document.fonts.load(`52px "${alias}"`),
                    new Promise((r) => setTimeout(r, 350)),
                ]);
            }
        } catch {}

        const isEnOnly = fam.script === "EN";
        const sampleStr = isEnOnly ? "H O M e" : "ا ب ح م و";
        const stemStr = isEnOnly ? "I" : "ا";
        const barStr = isEnOnly ? "H" : "ـبـ";
        const widthStr = isEnOnly ? "HAMBUR" : "بتسمن";

        const inkStats = measureInkStats(sampleStr, alias, 52);
        const stemStats = measureInkStats(stemStr, alias, 96);
        const barStats = measureInkStats(barStr, alias, 96);
        const widthStats = measureInkStats(widthStr, alias, 44);

        if (inkStats.inkCount < 15) return null;

        // 1. Calibrated Optical Weight (handles Arabic fonts defaulting to usWeightClass=400)
        let opticalWeight = fam.weightClass || 400;
        if (inkStats.density > 0) {
            if (inkStats.density < 0.125) opticalWeight = 200;
            else if (inkStats.density < 0.165) opticalWeight = 300;
            else if (inkStats.density < 0.215) opticalWeight = 400;
            else if (inkStats.density < 0.248) opticalWeight = 500;
            else if (inkStats.density < 0.292) opticalWeight = 700;
            else opticalWeight = 900;
        }
        // Keep explicit non-400 OpenType weight if author explicitly set Thin/Light/Bold/Black
        if (fam.weightClass && fam.weightClass !== 400) {
            opticalWeight = fam.weightClass;
        }

        // 2. Calibrated Stroke Contrast (stemBarR: <=1.25 Low, 1.25..1.80 Medium, >=1.80 High)
        const vThick = Math.max(stemStats.medianHRun || 1, 1);
        const hThick = Math.max(barStats.medianVRun || 1, 1);
        const ratio = Number((Math.max(vThick, hThick) / Math.min(vThick, hThick)).toFixed(2));

        let contrast = "medium";
        if (ratio <= 1.25) contrast = "low";
        else if (ratio >= 1.80) contrast = "high";

        // 3. Calibrated Width Proportion
        let widthProportion = fam.widthProportion || "normal";
        if (widthStats.bboxH > 0 && widthStats.bboxW > 0) {
            const aspect = widthStats.bboxW / Math.max(widthStats.bboxH, 1);
            if (aspect < 2.05 && widthProportion === "normal") widthProportion = "condensed";
            else if (aspect > 3.65 && widthProportion === "normal") widthProportion = "extended";
        }

        return {
            id: fam.id,
            opticalWeight,
            contrast,
            contrastRatio: ratio,
            widthProportion,
        };
    }

    global.TypographicAnalyzer = {
        analyzeFontVisually,
    };
})(window);
