(() => {
    "use strict";

    const MAX_STAGE_W = 680;
    const MAX_STAGE_H = 400;
    const MAX_WORK_DIM = 1400;
    const MIN_CROP = 0.04;
    const HANDLE_HIT_R = 13;
    const MAX_DETECTED_LINES = 8;

    let ctx = null;
    let pasteBound = false;
    let backdropEl = null;

    let sourceImg = null;
    let lastOriginalDataUrl = "";
    let lastEditSnapshot = null;
    let sampledEdgeColor = "#ffffff";
    let processedCanvas = document.createElement("canvas");
    let stageCanvas = null;
    let stageScrollEl = null;
    let previewCanvas = null;
    let dimsLabelEl = null;
    let polarityBadgeEl = null;
    let lineChipsEl = null;
    let detectedLines = []; // [{ x, y, w, h, energy }] normalized [0..1]
    let lineBadgeRects = []; // [{ idx, x, y, w, h }] in stage CSS/canvas coords for click hit-testing

    // Editor state
    const ed = {
        crop: { x: 0.08, y: 0.16, w: 0.84, h: 0.68 },
        fineAngle: 0,      // -15 to +15 degrees
        quarterTurns: 0,   // 0, 1, 2, 3
        contrast: 1.0,     // 0.6 to 2.2
        invert: false,
        threshold: false,
        zoom: 1,           // 1 | 2
        previewMode: "crop", // "crop" | "cnn"
        scriptFilter: "ALL", // "ALL" | "EN" | "AR"
        activeLineIdx: -1,
    };

    // Drag state
    let dragMode = ""; // "" | "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" | "draw"
    let dragStartPt = { x: 0, y: 0 };
    let dragStartCrop = { x: 0, y: 0, w: 1, h: 1 };

    function clamp(v, lo, hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    function injectStyles() {
        if (document.getElementById("kf-crop-v95-styles")) return;
        const style = document.createElement("style");
        style.id = "kf-crop-v95-styles";
        style.textContent = `
            .kf-crop-stage-col {
                display: flex;
                flex-direction: column;
                gap: 10px;
                min-width: 0;
            }
            .kf-crop-stage-toolbar {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding-bottom: 10px;
                border-bottom: 1px solid var(--border);
            }
            .kf-crop-stage-tools-group {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                flex-wrap: wrap;
            }
            .kf-crop-stage-scroll {
                position: relative;
                display: flex;
                align-items: center;
                justify-content: center;
                min-height: 360px;
                max-height: 430px;
                padding: 12px;
                border-radius: 8px;
                border: 1px solid var(--border);
                background: var(--bg-subtle);
                overflow: auto;
                user-select: none;
            }
            .kf-crop-stage-scroll.is-zoomed {
                align-items: flex-start;
                justify-content: flex-start;
            }
            .kf-crop-stage-scroll .kf-crop-canvas {
                max-width: none;
                max-height: none;
                flex-shrink: 0;
            }
            .kf-crop-lines-bar {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 6px;
                min-height: 28px;
            }
            .kf-crop-lines-bar.hidden {
                display: none !important;
            }
            .kf-crop-lines-lbl {
                font-size: 11px;
                font-weight: 600;
                letter-spacing: 0.04em;
                text-transform: uppercase;
                color: var(--ink-muted);
                margin-right: 4px;
            }
            .kf-crop-line-pill {
                height: 28px;
                padding: 0 11px;
                border-radius: 9999px;
                border: 1px solid transparent;
                background: var(--bg-subtle);
                color: var(--ink-2);
                font-size: 12px;
                font-weight: 500;
                font-variant-numeric: tabular-nums;
                cursor: pointer;
                transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
            }
            .kf-crop-line-pill:hover {
                background: var(--bg-hover);
                color: var(--ink);
            }
            .kf-crop-line-pill.active {
                background: var(--solid-bg);
                border-color: var(--solid-bg);
                color: var(--solid-ink);
            }
            .kf-crop-tips {
                border-top: 1px solid var(--border);
                padding-top: 6px;
                background: transparent;
            }
            .kf-crop-tips summary {
                padding: 7px 10px;
                font-size: 12px;
                font-weight: 600;
                color: var(--ink-2);
                cursor: pointer;
                list-style: none;
                display: flex;
                align-items: center;
                justify-content: space-between;
                user-select: none;
            }
            .kf-crop-tips summary::-webkit-details-marker {
                display: none;
            }
            .kf-crop-tips summary:hover {
                background: var(--bg-hover);
                color: var(--ink);
            }
            .kf-crop-tips-body {
                padding: 0 10px 9px;
                font-size: 11.5px;
                line-height: 1.5;
                color: var(--ink-muted);
                border-top: 1px solid var(--border);
                padding-top: 7px;
            }
            .kf-crop-pv-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                flex-wrap: wrap;
            }
            .kf-crop-seg-sm button {
                height: 20px;
                padding: 0 7px;
                font-size: 11px;
            }
            .kf-crop-script-row {
                display: flex;
                flex-direction: column;
                gap: 5px;
            }
            .kf-crop-script-row .kf-seg {
                width: 100%;
                display: grid;
                grid-template-columns: repeat(3, 1fr);
            }
            .kf-crop-script-row .kf-seg button {
                width: 100%;
            }
            .kf-crop-pv-meta {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                font-size: 11px;
                color: var(--ink-muted);
            }
            .kf-crop-preview-frame canvas.is-cnn {
                image-rendering: pixelated;
                width: 224px;
                height: 64px;
                max-width: 100%;
                border: 1px solid var(--border);
                border-radius: 3px;
                background: #ffffff;
            }
            .kf-crop-foot-actions {
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
            }
        `;
        document.head.appendChild(style);
    }

    function isEditableTarget(el) {
        if (!el) return false;
        const tag = String(el.tagName || "").toUpperCase();
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
        if (el.isContentEditable) return true;
        return false;
    }

    function hasManualPolarity() {
        return Boolean(ed.invert || ed.threshold);
    }

    /**
     * Sample the 4 edges of the source image to pick a seamless rotation fill color
     * (prevents harsh white corners on dark screenshots).
     */
    function sampleEdgeBackgroundColor(img) {
        try {
            const w = Math.max(8, Math.min(96, img.naturalWidth || 96));
            const h = Math.max(8, Math.min(96, img.naturalHeight || 96));
            const cv = document.createElement("canvas");
            cv.width = w;
            cv.height = h;
            const c = cv.getContext("2d", { willReadFrequently: true });
            if (!c) return "#ffffff";
            c.drawImage(img, 0, 0, w, h);
            const data = c.getImageData(0, 0, w, h).data;

            const rs = [];
            const gs = [];
            const bs = [];
            const pushPx = (x, y) => {
                const p = (y * w + x) * 4;
                if (data[p + 3] < 40) {
                    rs.push(255); gs.push(255); bs.push(255);
                    return;
                }
                rs.push(data[p]);
                gs.push(data[p + 1]);
                bs.push(data[p + 2]);
            };
            const stepX = Math.max(1, Math.floor(w / 24));
            const stepY = Math.max(1, Math.floor(h / 24));
            for (let x = 0; x < w; x += stepX) {
                pushPx(x, 0);
                pushPx(x, h - 1);
            }
            for (let y = 1; y < h - 1; y += stepY) {
                pushPx(0, y);
                pushPx(w - 1, y);
            }
            if (!rs.length) return "#ffffff";
            rs.sort((a, b) => a - b);
            gs.sort((a, b) => a - b);
            bs.sort((a, b) => a - b);
            const mid = Math.floor(rs.length / 2);
            return `rgb(${rs[mid]}, ${gs[mid]}, ${bs[mid]})`;
        } catch {
            return "#ffffff";
        }
    }

    /**
     * Fast client-side horizontal edge + luminance projection line detector.
     * Detects up to 8 distinct text lines across light & dark images, Latin & Arabic.
     */
    function detectTextLines() {
        detectedLines = [];
        ed.activeLineIdx = -1;
        if (!processedCanvas.width || !processedCanvas.height) {
            renderLineQuickPills();
            return;
        }

        const srcW = processedCanvas.width;
        const srcH = processedCanvas.height;
        const maxD = 420;
        const sc = Math.min(1, maxD / Math.max(srcW, srcH));
        const w = Math.max(24, Math.round(srcW * sc));
        const h = Math.max(24, Math.round(srcH * sc));

        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const c = cv.getContext("2d", { willReadFrequently: true });
        if (!c) {
            renderLineQuickPills();
            return;
        }
        c.drawImage(processedCanvas, 0, 0, w, h);
        const rgba = c.getImageData(0, 0, w, h).data;

        // Luminance buffer [0..1]
        const lum = new Float32Array(w * h);
        for (let i = 0; i < w * h; i++) {
            const p = i * 4;
            lum[i] = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) / 255;
        }

        // Border median luminance for polarity-agnostic ink contrast
        const border = [];
        for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 32))) {
            border.push(lum[x], lum[(h - 1) * w + x]);
        }
        for (let y = 0; y < h; y += Math.max(1, Math.floor(h / 32))) {
            border.push(lum[y * w], lum[y * w + (w - 1)]);
        }
        border.sort((a, b) => a - b);
        const bgLum = border.length ? border[Math.floor(border.length / 2)] : 1;

        // Row projection combining horizontal edge energy & contrast deviation
        const rawRow = new Float32Array(h);
        for (let y = 0; y < h; y++) {
            const off = y * w;
            let edgeSum = 0;
            let devSum = 0;
            let prev = lum[off];
            for (let x = 0; x < w; x++) {
                const v = lum[off + x];
                edgeSum += Math.abs(v - prev);
                devSum += Math.abs(v - bgLum);
                prev = v;
            }
            rawRow[y] = edgeSum * 1.6 + devSum * 0.45;
        }

        // 3-tap smoothing to fuse Arabic diacritics/dots with line body
        const rowScore = new Float32Array(h);
        let maxRow = 0;
        let sumRow = 0;
        for (let y = 0; y < h; y++) {
            const a = rawRow[Math.max(0, y - 1)];
            const b = rawRow[y];
            const d = rawRow[Math.min(h - 1, y + 1)];
            const s = (a + b * 2 + d) * 0.25;
            rowScore[y] = s;
            if (s > maxRow) maxRow = s;
            sumRow += s;
        }
        const meanRow = sumRow / Math.max(1, h);
        if (maxRow < w * 0.04) {
            renderLineQuickPills();
            return;
        }

        // Adaptive threshold
        const rowThresh = Math.max(maxRow * 0.14, Math.min(meanRow * 0.85, maxRow * 0.35));
        const rawBands = [];
        let inBand = false;
        let startY = 0;
        for (let y = 0; y < h; y++) {
            const active = rowScore[y] >= rowThresh;
            if (active && !inBand) {
                inBand = true;
                startY = y;
            } else if (!active && inBand) {
                inBand = false;
                if (y - startY >= 3) rawBands.push([startY, y - 1]);
            }
        }
        if (inBand && h - startY >= 3) rawBands.push([startY, h - 1]);

        // Merge bands separated by tiny gaps (dots, harakat, ascenders/descenders)
        const mergeGap = Math.max(2, Math.round(h * 0.018));
        const merged = [];
        for (const b of rawBands) {
            if (!merged.length) {
                merged.push([b[0], b[1]]);
                continue;
            }
            const prev = merged[merged.length - 1];
            const gap = b[0] - prev[1] - 1;
            const minH = Math.min(prev[1] - prev[0] + 1, b[1] - b[0] + 1);
            if (gap <= mergeGap || (gap <= 5 && minH <= 8)) {
                prev[1] = b[1];
            } else {
                merged.push([b[0], b[1]]);
            }
        }

        const candidates = [];
        for (const [y0, y1] of merged) {
            const bh = y1 - y0 + 1;
            if (bh < Math.max(5, h * 0.025)) continue;
            if (bh > h * 0.82 && merged.length === 1) continue;

            // Compute horizontal extent inside band using column energy
            const colScore = new Float32Array(w);
            let maxCol = 0;
            let totalEnergy = 0;
            for (let y = y0; y <= y1; y++) {
                const off = y * w;
                let prev = lum[off];
                for (let x = 0; x < w; x++) {
                    const v = lum[off + x];
                    const e = Math.abs(v - prev) * 1.4 + Math.abs(v - bgLum) * 0.6;
                    colScore[x] += e;
                    prev = v;
                }
            }
            for (let x = 0; x < w; x++) {
                if (colScore[x] > maxCol) maxCol = colScore[x];
                totalEnergy += colScore[x];
            }
            const colThresh = Math.max(bh * 0.14, maxCol * 0.12);
            let minX = w;
            let maxX = -1;
            for (let x = 0; x < w; x++) {
                if (colScore[x] >= colThresh) {
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                }
            }
            if (maxX <= minX) continue;
            const bw = maxX - minX + 1;
            if (bw < Math.max(12, w * 0.05)) continue;

            const padX = Math.max(0.015, (bw / w) * 0.035);
            const padY = Math.max(0.012, (bh / h) * 0.16);
            const nx = clamp(minX / w - padX, 0, 0.94);
            const ny = clamp(y0 / h - padY, 0, 0.94);
            const nr = clamp((maxX + 1) / w + padX, nx + MIN_CROP, 1);
            const nb = clamp((y1 + 1) / h + padY, ny + MIN_CROP, 1);

            candidates.push({
                x: nx,
                y: ny,
                w: nr - nx,
                h: nb - ny,
                energy: totalEnergy,
            });
        }

        // Keep top MAX_DETECTED_LINES by energy, then sort top-to-bottom
        candidates.sort((a, b) => b.energy - a.energy);
        const top = candidates.slice(0, MAX_DETECTED_LINES);
        top.sort((a, b) => a.y - b.y);
        detectedLines = top;
        renderLineQuickPills();
    }

    function snapToDetectedLine(idx) {
        const line = detectedLines[idx];
        if (!line) return;
        ed.crop = { x: line.x, y: line.y, w: line.w, h: line.h };
        ed.activeLineIdx = idx;
        renderLineQuickPills();
        drawStageAndPreview();
    }

    function renderLineQuickPills() {
        if (!lineChipsEl) return;
        lineChipsEl.innerHTML = "";
        if (!detectedLines.length) {
            lineChipsEl.classList.add("hidden");
            return;
        }
        lineChipsEl.classList.remove("hidden");
        const lbl = document.createElement("span");
        lbl.className = "kf-crop-lines-lbl";
        lbl.textContent = `Lines (${detectedLines.length})`;
        lineChipsEl.appendChild(lbl);

        detectedLines.forEach((_, idx) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "kf-crop-line-pill" + (ed.activeLineIdx === idx ? " active" : "");
            btn.textContent = String(idx + 1);
            btn.title = `Snap crop to detected line ${idx + 1}`;
            btn.addEventListener("click", () => snapToDetectedLine(idx));
            lineChipsEl.appendChild(btn);
        });
    }

    function resetCrop() {
        ed.crop = { x: 0, y: 0, w: 1, h: 1 };
        ed.activeLineIdx = -1;
        renderLineQuickPills();
        drawStageAndPreview();
    }

    function resetAdjustments() {
        ed.fineAngle = 0;
        ed.quarterTurns = 0;
        ed.contrast = 1.0;
        ed.invert = false;
        ed.threshold = false;
        syncControlInputs();
        rebuildProcessedImage();
        detectTextLines();
        drawStageAndPreview();
    }

    function rebuildProcessedImage() {
        if (!sourceImg || !sourceImg.naturalWidth || !sourceImg.naturalHeight) return;
        const origW = sourceImg.naturalWidth;
        const origH = sourceImg.naturalHeight;
        const scale = Math.min(1, MAX_WORK_DIM / Math.max(origW, origH));
        const w = Math.max(1, Math.round(origW * scale));
        const h = Math.max(1, Math.round(origH * scale));

        const swap = (ed.quarterTurns % 2) !== 0;
        const outW = swap ? h : w;
        const outH = swap ? w : h;

        processedCanvas.width = outW;
        processedCanvas.height = outH;
        const pctx = processedCanvas.getContext("2d", { willReadFrequently: true });
        if (!pctx) return;

        pctx.save();
        pctx.fillStyle = sampledEdgeColor || "#ffffff";
        pctx.fillRect(0, 0, outW, outH);
        pctx.translate(outW / 2, outH / 2);
        const rad = ((ed.quarterTurns * 90 + ed.fineAngle) * Math.PI) / 180;
        pctx.rotate(rad);
        pctx.drawImage(sourceImg, -w / 2, -h / 2, w, h);
        pctx.restore();

        // Apply pixel-level enhancement (Contrast, Invert, B&W Threshold)
        const needContrast = Math.abs(ed.contrast - 1.0) > 0.005;
        if (needContrast || ed.invert || ed.threshold) {
            const imgData = pctx.getImageData(0, 0, outW, outH);
            const data = imgData.data;
            const c = ed.contrast;

            let thresh = 128;
            if (ed.threshold) {
                let sum = 0;
                const step = Math.max(4, Math.floor(data.length / 40000) * 4);
                let count = 0;
                for (let i = 0; i < data.length; i += step) {
                    let r = data[i];
                    let g = data[i + 1];
                    let b = data[i + 2];
                    if (needContrast) {
                        r = clamp((r - 128) * c + 128, 0, 255);
                        g = clamp((g - 128) * c + 128, 0, 255);
                        b = clamp((b - 128) * c + 128, 0, 255);
                    }
                    if (ed.invert) {
                        r = 255 - r;
                        g = 255 - g;
                        b = 255 - b;
                    }
                    sum += 0.299 * r + 0.587 * g + 0.114 * b;
                    count++;
                }
                if (count > 0) thresh = clamp(sum / count, 48, 208);
            }

            for (let i = 0; i < data.length; i += 4) {
                let r = data[i];
                let g = data[i + 1];
                let b = data[i + 2];
                if (needContrast) {
                    r = clamp((r - 128) * c + 128, 0, 255);
                    g = clamp((g - 128) * c + 128, 0, 255);
                    b = clamp((b - 128) * c + 128, 0, 255);
                }
                if (ed.invert) {
                    r = 255 - r;
                    g = 255 - g;
                    b = 255 - b;
                }
                if (ed.threshold) {
                    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    const bw = lum >= thresh ? 255 : 0;
                    r = bw;
                    g = bw;
                    b = bw;
                }
                data[i] = r;
                data[i + 1] = g;
                data[i + 2] = b;
            }
            pctx.putImageData(imgData, 0, 0);
        }
    }

    function drawPreviewCanvas() {
        const cropCanvas = exportCroppedCanvas(360);
        if (!previewCanvas || !cropCanvas) return;

        const manual = hasManualPolarity();
        if (ed.previewMode === "cnn" && window.TypographicMatcher?.preprocessImageData) {
            const cctx = cropCanvas.getContext("2d", { willReadFrequently: true });
            if (!cctx) return;
            const id = cctx.getImageData(0, 0, cropCanvas.width, cropCanvas.height);
            const prep = window.TypographicMatcher.preprocessImageData(id.data, cropCanvas.width, cropCanvas.height, {
                skipAutoInvert: manual,
            });
            const nw = window.TypographicMatcher.NORM_W || 224;
            const nh = window.TypographicMatcher.NORM_H || 64;
            previewCanvas.width = nw;
            previewCanvas.height = nh;
            previewCanvas.classList.add("is-cnn");
            const pvCtx = previewCanvas.getContext("2d");
            if (pvCtx && prep?.ink) {
                const out = pvCtx.createImageData(nw, nh);
                const d = out.data;
                for (let i = 0; i < nw * nh; i++) {
                    const shade = Math.round((1 - clamp(prep.ink[i], 0, 1)) * 255);
                    const p = i * 4;
                    d[p] = shade;
                    d[p + 1] = shade;
                    d[p + 2] = shade;
                    d[p + 3] = 255;
                }
                pvCtx.putImageData(out, 0, 0);
            }
            if (polarityBadgeEl) {
                polarityBadgeEl.textContent = manual
                    ? "Manual polarity"
                    : (prep?.inverted ? "Auto-inverted" : "Standard polarity");
            }
            return;
        }

        previewCanvas.classList.remove("is-cnn");
        previewCanvas.width = cropCanvas.width;
        previewCanvas.height = cropCanvas.height;
        const pvCtx = previewCanvas.getContext("2d");
        if (pvCtx) {
            pvCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
            pvCtx.drawImage(cropCanvas, 0, 0);
        }
        if (polarityBadgeEl) {
            polarityBadgeEl.textContent = manual ? "Manual polarity" : "Auto polarity";
        }
    }

    function drawStageAndPreview() {
        if (!stageCanvas || !processedCanvas.width || !processedCanvas.height) return;

        const srcW = processedCanvas.width;
        const srcH = processedCanvas.height;
        const availW = (stageScrollEl && stageScrollEl.clientWidth > 140)
            ? Math.min(MAX_STAGE_W, stageScrollEl.clientWidth - 28)
            : 520;
        const fitScale = Math.min(availW / srcW, MAX_STAGE_H / srcH, 1);
        const dispW = Math.max(80, Math.round(srcW * fitScale * ed.zoom));
        const dispH = Math.max(60, Math.round(srcH * fitScale * ed.zoom));

        if (stageCanvas.width !== dispW || stageCanvas.height !== dispH) {
            stageCanvas.width = dispW;
            stageCanvas.height = dispH;
        }
        if (stageScrollEl) {
            stageScrollEl.classList.toggle("is-zoomed", ed.zoom > 1);
        }

        const sctx = stageCanvas.getContext("2d");
        if (!sctx) return;

        sctx.clearRect(0, 0, dispW, dispH);
        sctx.drawImage(processedCanvas, 0, 0, dispW, dispH);

        const rx = ed.crop.x * dispW;
        const ry = ed.crop.y * dispH;
        const rw = ed.crop.w * dispW;
        const rh = ed.crop.h * dispH;

        // Dim exterior outside crop rect
        sctx.save();
        sctx.fillStyle = "rgba(12, 12, 14, 0.50)";
        sctx.beginPath();
        sctx.rect(0, 0, dispW, dispH);
        sctx.rect(rx, ry, rw, rh);
        sctx.fill("evenodd");

        // Render clickable WhatTheFont-style detected line boxes
        lineBadgeRects = [];
        if (detectedLines.length > 0) {
            detectedLines.forEach((ln, idx) => {
                const lx = ln.x * dispW;
                const ly = ln.y * dispH;
                const lw = ln.w * dispW;
                const lh = ln.h * dispH;
                const isActive = ed.activeLineIdx === idx;

                sctx.save();
                sctx.setLineDash([4, 3]);
                sctx.strokeStyle = isActive ? "rgba(255,255,255,0.95)" : "rgba(255,255,255,0.62)";
                sctx.lineWidth = isActive ? 1.5 : 1;
                sctx.strokeRect(lx + 0.5, ly + 0.5, Math.max(1, lw - 1), Math.max(1, lh - 1));
                sctx.restore();

                // Numbered pill badge at top-left of detected line
                const badgeW = 18;
                const badgeH = 16;
                const bx = clamp(lx + 2, 2, Math.max(2, dispW - badgeW - 2));
                const by = ly >= badgeH + 2 ? ly - badgeH - 2 : ly + 2;

                sctx.save();
                sctx.fillStyle = isActive ? "#18181b" : "rgba(24, 24, 27, 0.82)";
                sctx.strokeStyle = "#ffffff";
                sctx.lineWidth = 1;
                sctx.fillRect(bx, by, badgeW, badgeH);
                sctx.strokeRect(bx + 0.5, by + 0.5, badgeW - 1, badgeH - 1);
                sctx.fillStyle = "#ffffff";
                sctx.font = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
                sctx.textAlign = "center";
                sctx.textBaseline = "middle";
                sctx.fillText(String(idx + 1), bx + badgeW / 2, by + badgeH / 2 + 0.5);
                sctx.restore();

                lineBadgeRects.push({ idx, bx, by, bw: badgeW, bh: badgeH, lx, ly, lw, lh });
            });
        }

        // Crisp hairline border for active crop
        sctx.strokeStyle = "rgba(0, 0, 0, 0.78)";
        sctx.lineWidth = 2;
        sctx.strokeRect(rx + 0.5, ry + 0.5, Math.max(1, rw - 1), Math.max(1, rh - 1));
        sctx.strokeStyle = "#ffffff";
        sctx.lineWidth = 1;
        sctx.strokeRect(rx + 0.5, ry + 0.5, Math.max(1, rw - 1), Math.max(1, rh - 1));

        // Subtle thirds guides while dragging
        if (dragMode) {
            sctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
            sctx.lineWidth = 1;
            sctx.beginPath();
            sctx.moveTo(rx + rw / 3, ry);
            sctx.lineTo(rx + rw / 3, ry + rh);
            sctx.moveTo(rx + (2 * rw) / 3, ry);
            sctx.lineTo(rx + (2 * rw) / 3, ry + rh);
            sctx.moveTo(rx, ry + rh / 3);
            sctx.lineTo(rx + rw, ry + rh / 3);
            sctx.moveTo(rx, ry + (2 * rh) / 3);
            sctx.lineTo(rx + rw, ry + (2 * rh) / 3);
            sctx.stroke();
        }

        // 4 Corner handles (NW, NE, SW, SE) — compact 7px squares centered slightly outward so thin text lines stay clear
        const corners = [
            [rx - 1, ry - 1],
            [rx + rw + 1, ry - 1],
            [rx - 1, ry + rh + 1],
            [rx + rw + 1, ry + rh + 1],
        ];
        for (const [cx, cy] of corners) {
            sctx.fillStyle = "#ffffff";
            sctx.strokeStyle = "#18181b";
            sctx.lineWidth = 1.25;
            sctx.fillRect(cx - 3.5, cy - 3.5, 7, 7);
            sctx.strokeRect(cx - 3.5, cy - 3.5, 7, 7);
        }

        // 4 Edge midpoint handles (N, S, E, W) — sleek 4px bars offset outward from crop edges
        const hEdgeW = Math.min(14, Math.max(8, rw * 0.22));
        const vEdgeH = Math.min(14, Math.max(6, rh * 0.22));
        const edges = [
            [rx + rw / 2 - hEdgeW / 2, ry - 4, hEdgeW, 4],
            [rx + rw / 2 - hEdgeW / 2, ry + rh, hEdgeW, 4],
            [rx - 4, ry + rh / 2 - vEdgeH / 2, 4, vEdgeH],
            [rx + rw, ry + rh / 2 - vEdgeH / 2, 4, vEdgeH],
        ];
        for (const [ex, ey, ew, eh] of edges) {
            sctx.fillStyle = "#ffffff";
            sctx.strokeStyle = "#18181b";
            sctx.lineWidth = 1.25;
            sctx.fillRect(ex, ey, ew, eh);
            sctx.strokeRect(ex, ey, ew, eh);
        }
        sctx.restore();

        drawPreviewCanvas();

        if (dimsLabelEl) {
            const cw = Math.max(1, Math.round(ed.crop.w * srcW));
            const ch = Math.max(1, Math.round(ed.crop.h * srcH));
            dimsLabelEl.textContent = ed.previewMode === "cnn" ? "224 × 64 CNN" : `${cw} × ${ch} px`;
        }
    }

    function exportCroppedCanvas(maxDim = 1024, fullImage = false) {
        if (!processedCanvas.width || !processedCanvas.height) return null;
        const sx = fullImage ? 0 : clamp(Math.round(ed.crop.x * processedCanvas.width), 0, processedCanvas.width - 1);
        const sy = fullImage ? 0 : clamp(Math.round(ed.crop.y * processedCanvas.height), 0, processedCanvas.height - 1);
        const sw = fullImage ? processedCanvas.width : clamp(Math.round(ed.crop.w * processedCanvas.width), 4, processedCanvas.width - sx);
        const sh = fullImage ? processedCanvas.height : clamp(Math.round(ed.crop.h * processedCanvas.height), 4, processedCanvas.height - sy);

        const sc = Math.min(1, maxDim / Math.max(sw, sh));
        const out = document.createElement("canvas");
        out.width = Math.max(4, Math.round(sw * sc));
        out.height = Math.max(4, Math.round(sh * sc));
        const octx = out.getContext("2d");
        if (!octx) return null;
        octx.fillStyle = ed.invert ? "#000000" : (sampledEdgeColor || "#ffffff");
        octx.fillRect(0, 0, out.width, out.height);
        octx.drawImage(processedCanvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
        return out;
    }

    // ==================== POINTER INTERACTION ON CROP CANVAS ====================
    function getCanvasNormPoint(e) {
        const rect = stageCanvas.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        return {
            px,
            py,
            nx: clamp(px / Math.max(1, rect.width), 0, 1),
            ny: clamp(py / Math.max(1, rect.height), 0, 1),
            w: rect.width,
            h: rect.height,
        };
    }

    function hitLineBadge(pt) {
        for (const r of lineBadgeRects) {
            if (pt.px >= r.bx - 3 && pt.px <= r.bx + r.bw + 3 && pt.py >= r.by - 3 && pt.py <= r.by + r.bh + 3) {
                return r.idx;
            }
        }
        return -1;
    }

    function hitLineBoxOutsideCrop(pt) {
        const rx = ed.crop.x * pt.w;
        const ry = ed.crop.y * pt.h;
        const rw = ed.crop.w * pt.w;
        const rh = ed.crop.h * pt.h;
        const insideCrop = pt.px >= rx && pt.px <= rx + rw && pt.py >= ry && pt.py <= ry + rh;
        if (insideCrop) return -1;
        for (const r of lineBadgeRects) {
            if (pt.px >= r.lx && pt.px <= r.lx + r.lw && pt.py >= r.ly && pt.py <= r.ly + r.lh) {
                return r.idx;
            }
        }
        return -1;
    }

    function hitTest(pt) {
        const rx = ed.crop.x * pt.w;
        const ry = ed.crop.y * pt.h;
        const rw = ed.crop.w * pt.w;
        const rh = ed.crop.h * pt.h;

        const dist = (x, y) => Math.hypot(pt.px - x, pt.py - y);
        // 4 Corners first
        if (dist(rx, ry) <= HANDLE_HIT_R) return "nw";
        if (dist(rx + rw, ry) <= HANDLE_HIT_R) return "ne";
        if (dist(rx, ry + rh) <= HANDLE_HIT_R) return "sw";
        if (dist(rx + rw, ry + rh) <= HANDLE_HIT_R) return "se";

        // 4 Edge midpoints & edge bands
        const edgeBand = 8;
        if (pt.px >= rx + edgeBand && pt.px <= rx + rw - edgeBand) {
            if (Math.abs(pt.py - ry) <= edgeBand) return "n";
            if (Math.abs(pt.py - (ry + rh)) <= edgeBand) return "s";
        }
        if (pt.py >= ry + edgeBand && pt.py <= ry + rh - edgeBand) {
            if (Math.abs(pt.px - rx) <= edgeBand) return "w";
            if (Math.abs(pt.px - (rx + rw)) <= edgeBand) return "e";
        }

        if (hitLineBadge(pt) >= 0) return "line-pick";
        if (pt.px >= rx && pt.px <= rx + rw && pt.py >= ry && pt.py <= ry + rh) return "move";
        return "draw";
    }

    function cursorForHit(hit) {
        if (hit === "nw" || hit === "se") return "nwse-resize";
        if (hit === "ne" || hit === "sw") return "nesw-resize";
        if (hit === "n" || hit === "s") return "ns-resize";
        if (hit === "e" || hit === "w") return "ew-resize";
        if (hit === "line-pick") return "pointer";
        if (hit === "move") return "move";
        return "crosshair";
    }

    function bindCanvasPointerEvents(canvas) {
        canvas.addEventListener("pointerdown", (e) => {
            if (!sourceImg) return;
            e.preventDefault();
            const pt = getCanvasNormPoint(e);

            // Clicking a numbered line badge always snaps cleanly to that line
            const badgeIdx = hitLineBadge(pt);
            if (badgeIdx >= 0) {
                snapToDetectedLine(badgeIdx);
                return;
            }

            canvas.setPointerCapture?.(e.pointerId);
            dragMode = hitTest(pt);
            dragStartPt = { x: pt.nx, y: pt.ny };
            dragStartCrop = { ...ed.crop };
            if (dragMode === "draw") {
                ed.activeLineIdx = -1;
                ed.crop = { x: pt.nx, y: pt.ny, w: MIN_CROP, h: MIN_CROP };
            }
            drawStageAndPreview();
        });

        canvas.addEventListener("pointermove", (e) => {
            if (!sourceImg) return;
            const pt = getCanvasNormPoint(e);
            if (!dragMode) {
                const hit = hitTest(pt);
                if (hit === "draw" && hitLineBoxOutsideCrop(pt) >= 0) {
                    canvas.style.cursor = "pointer";
                } else {
                    canvas.style.cursor = cursorForHit(hit);
                }
                return;
            }
            e.preventDefault();
            const dx = pt.nx - dragStartPt.x;
            const dy = pt.ny - dragStartPt.y;
            const sc = dragStartCrop;

            if (dragMode === "move") {
                ed.activeLineIdx = -1;
                ed.crop.x = clamp(sc.x + dx, 0, 1 - sc.w);
                ed.crop.y = clamp(sc.y + dy, 0, 1 - sc.h);
            } else if (dragMode === "draw") {
                const x1 = clamp(Math.min(dragStartPt.x, pt.nx), 0, 1 - MIN_CROP);
                const y1 = clamp(Math.min(dragStartPt.y, pt.ny), 0, 1 - MIN_CROP);
                const x2 = clamp(Math.max(dragStartPt.x, pt.nx), x1 + MIN_CROP, 1);
                const y2 = clamp(Math.max(dragStartPt.y, pt.ny), y1 + MIN_CROP, 1);
                ed.crop = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
            } else {
                ed.activeLineIdx = -1;
                let left = sc.x;
                let top = sc.y;
                let right = sc.x + sc.w;
                let bottom = sc.y + sc.h;
                if (dragMode.includes("w")) left = clamp(sc.x + dx, 0, right - MIN_CROP);
                if (dragMode.includes("e")) right = clamp(sc.x + sc.w + dx, left + MIN_CROP, 1);
                if (dragMode.includes("n")) top = clamp(sc.y + dy, 0, bottom - MIN_CROP);
                if (dragMode.includes("s")) bottom = clamp(sc.y + sc.h + dy, top + MIN_CROP, 1);
                ed.crop = { x: left, y: top, w: right - left, h: bottom - top };
            }
            renderLineQuickPills();
            drawStageAndPreview();
        });

        const endDrag = (e) => {
            if (!dragMode) return;
            const finishedMode = dragMode;
            dragMode = "";
            try { canvas.releasePointerCapture?.(e.pointerId); } catch {}
            // Tiny click outside crop on a detected line box snaps cleanly to that line!
            if (finishedMode === "draw" && dragStartCrop && dragStartPt && e) {
                const pt = getCanvasNormPoint(e);
                if (Math.abs(pt.nx - dragStartPt.x) < 0.018 && Math.abs(pt.ny - dragStartPt.y) < 0.018) {
                    const boxIdx = hitLineBoxOutsideCrop(pt);
                    if (boxIdx >= 0) {
                        snapToDetectedLine(boxIdx);
                        return;
                    }
                    ed.crop = { ...dragStartCrop };
                }
            }
            drawStageAndPreview();
        };
        canvas.addEventListener("pointerup", endDrag);
        canvas.addEventListener("pointercancel", endDrag);
    }

    // ==================== CLIPBOARD PASTE ====================
    async function pasteFromClipboard() {
        try {
            if (!navigator.clipboard || !navigator.clipboard.read) {
                ctx?.toast?.("Clipboard image read not supported — press Ctrl+V instead");
                return;
            }
            const items = await navigator.clipboard.read();
            for (const item of items) {
                const imgType = (item.types || []).find((t) => t.startsWith("image/"));
                if (imgType) {
                    const blob = await item.getType(imgType);
                    if (blob) {
                        openWithFile(blob);
                        ctx?.toast?.("Pasted image from clipboard");
                        return;
                    }
                }
            }
            ctx?.toast?.("No image found in clipboard");
        } catch {
            ctx?.toast?.("Allow clipboard access or press Ctrl+V to paste an image");
        }
    }

    // ==================== MODAL BUILDER ====================
    function closeModal() {
        if (!backdropEl) return;
        backdropEl.classList.add("hidden");
        dragMode = "";
    }

    function syncControlInputs() {
        if (!backdropEl) return;
        const rotInp = backdropEl.querySelector("#kf-crop-rot");
        const rotVal = backdropEl.querySelector("#kf-crop-rot-val");
        const conInp = backdropEl.querySelector("#kf-crop-contrast");
        const conVal = backdropEl.querySelector("#kf-crop-contrast-val");
        const invChk = backdropEl.querySelector("#kf-crop-invert");
        const thrChk = backdropEl.querySelector("#kf-crop-thresh");

        const totalDeg = ed.quarterTurns * 90 + ed.fineAngle;
        if (rotInp) rotInp.value = String(ed.fineAngle);
        if (rotVal) rotVal.textContent = `${totalDeg > 0 ? "+" : ""}${totalDeg}°`;
        if (conInp) conInp.value = String(ed.contrast);
        if (conVal) conVal.textContent = `${Math.round(ed.contrast * 100)}%`;
        if (invChk) invChk.checked = ed.invert;
        if (thrChk) thrChk.checked = ed.threshold;

        backdropEl.querySelectorAll("[data-crop-zoom]").forEach((btn) => {
            btn.classList.toggle("active", Number(btn.dataset.cropZoom) === ed.zoom);
        });
        backdropEl.querySelectorAll("[data-crop-script]").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.cropScript === ed.scriptFilter);
        });
        backdropEl.querySelectorAll("[data-crop-pv]").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.cropPv === ed.previewMode);
        });
    }

    function ensureModal() {
        injectStyles();
        if (backdropEl) return backdropEl;

        backdropEl = document.createElement("div");
        backdropEl.id = "kf-crop-modal";
        backdropEl.className = "kf-modal-backdrop hidden";
        backdropEl.setAttribute("role", "dialog");
        backdropEl.setAttribute("aria-modal", "true");
        backdropEl.setAttribute("aria-label", "Visual Font ID — Crop & Enhance");
        let downOnBackdrop = false;
        backdropEl.addEventListener("mousedown", (e) => {
            downOnBackdrop = e.target === backdropEl;
        });
        backdropEl.addEventListener("click", (e) => {
            if (downOnBackdrop && e.target === backdropEl) closeModal();
            downOnBackdrop = false;
        });

        const modal = document.createElement("div");
        modal.className = "kf-modal kf-modal-md";

        // Head
        const head = document.createElement("div");
        head.className = "kf-modal-head";
        const tg = document.createElement("div");
        tg.className = "kf-modal-title-group";
        const h2 = document.createElement("h2");
        h2.className = "kf-modal-title";
        h2.textContent = "Visual Font ID — Crop & Enhance";
        const sub = document.createElement("span");
        sub.className = "kf-modal-sub";
        sub.textContent = "Select a detected line or drag edges tightly around text";
        tg.appendChild(h2);
        tg.appendChild(sub);

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "kf-modal-close";
        closeBtn.setAttribute("aria-label", "Close crop editor");
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", closeModal);

        head.appendChild(tg);
        head.appendChild(closeBtn);
        modal.appendChild(head);

        // Body
        const body = document.createElement("div");
        body.className = "kf-modal-body";

        const layout = document.createElement("div");
        layout.className = "kf-crop-layout";

        // Left column: toolbar + scrollable stage + detected lines bar
        const stageCol = document.createElement("div");
        stageCol.className = "kf-crop-stage-col";

        const stageBar = document.createElement("div");
        stageBar.className = "kf-crop-stage-toolbar";

        const barLeft = document.createElement("div");
        barLeft.className = "kf-crop-stage-tools-group";

        const pasteBtn = document.createElement("button");
        pasteBtn.type = "button";
        pasteBtn.className = "kf-btn kf-btn-sm";
        pasteBtn.textContent = "Paste from Clipboard";
        pasteBtn.addEventListener("click", pasteFromClipboard);
        barLeft.appendChild(pasteBtn);

        const detectBtn = document.createElement("button");
        detectBtn.type = "button";
        detectBtn.className = "kf-btn kf-btn-sm kf-btn-ghost";
        detectBtn.textContent = "Re-detect lines";
        detectBtn.addEventListener("click", () => {
            detectTextLines();
            drawStageAndPreview();
        });
        barLeft.appendChild(detectBtn);

        const barRight = document.createElement("div");
        barRight.className = "kf-crop-stage-tools-group";

        const zoomSeg = document.createElement("div");
        zoomSeg.className = "kf-seg kf-crop-seg-sm";
        zoomSeg.setAttribute("role", "group");
        zoomSeg.setAttribute("aria-label", "Zoom level");
        [1, 2].forEach((z) => {
            const zb = document.createElement("button");
            zb.type = "button";
            zb.dataset.cropZoom = String(z);
            zb.textContent = `${z}×`;
            zb.classList.toggle("active", ed.zoom === z);
            zb.addEventListener("click", () => {
                ed.zoom = z;
                syncControlInputs();
                drawStageAndPreview();
            });
            zoomSeg.appendChild(zb);
        });
        barRight.appendChild(zoomSeg);

        stageBar.appendChild(barLeft);
        stageBar.appendChild(barRight);

        stageScrollEl = document.createElement("div");
        stageScrollEl.className = "kf-crop-stage-scroll";
        stageCanvas = document.createElement("canvas");
        stageCanvas.className = "kf-crop-canvas";
        bindCanvasPointerEvents(stageCanvas);
        stageScrollEl.appendChild(stageCanvas);

        lineChipsEl = document.createElement("div");
        lineChipsEl.className = "kf-crop-lines-bar hidden";

        stageCol.appendChild(stageBar);
        stageCol.appendChild(stageScrollEl);
        stageCol.appendChild(lineChipsEl);

        // Right column: controls sidebar
        const controls = document.createElement("aside");
        controls.className = "kf-crop-controls";

        // Script filter segmented control
        const scriptWrap = document.createElement("div");
        scriptWrap.className = "kf-crop-script-row";
        const scriptHead = document.createElement("div");
        scriptHead.className = "kf-crop-slider-head";
        const scriptLbl = document.createElement("span");
        scriptLbl.textContent = "Script Filter";
        scriptHead.appendChild(scriptLbl);
        const scriptSeg = document.createElement("div");
        scriptSeg.className = "kf-seg";
        [
            { val: "ALL", lbl: "All" },
            { val: "EN", lbl: "Latin" },
            { val: "AR", lbl: "Arabic" },
        ].forEach((opt) => {
            const sb = document.createElement("button");
            sb.type = "button";
            sb.dataset.cropScript = opt.val;
            sb.textContent = opt.lbl;
            sb.classList.toggle("active", ed.scriptFilter === opt.val);
            sb.addEventListener("click", () => {
                ed.scriptFilter = opt.val;
                syncControlInputs();
            });
            scriptSeg.appendChild(sb);
        });
        scriptWrap.appendChild(scriptHead);
        scriptWrap.appendChild(scriptSeg);
        controls.appendChild(scriptWrap);

        // Rotation row
        const rotWrap = document.createElement("div");
        rotWrap.className = "kf-crop-slider-row";
        const rotHead = document.createElement("div");
        rotHead.className = "kf-crop-slider-head";
        const rotLbl = document.createElement("span");
        rotLbl.textContent = "Rotation";
        const rotRight = document.createElement("span");
        rotRight.style.display = "inline-flex";
        rotRight.style.alignItems = "center";
        rotRight.style.gap = "6px";
        const rotVal = document.createElement("strong");
        rotVal.id = "kf-crop-rot-val";
        rotVal.textContent = "0°";
        const rot90Btn = document.createElement("button");
        rot90Btn.type = "button";
        rot90Btn.className = "kf-btn kf-btn-sm";
        rot90Btn.textContent = "90°";
        rot90Btn.title = "Rotate 90° clockwise";
        rot90Btn.addEventListener("click", () => {
            ed.quarterTurns = (ed.quarterTurns + 1) % 4;
            syncControlInputs();
            rebuildProcessedImage();
            detectTextLines();
            drawStageAndPreview();
        });
        rotRight.appendChild(rotVal);
        rotRight.appendChild(rot90Btn);
        rotHead.appendChild(rotLbl);
        rotHead.appendChild(rotRight);

        const rotInp = document.createElement("input");
        rotInp.id = "kf-crop-rot";
        rotInp.type = "range";
        rotInp.min = "-15";
        rotInp.max = "15";
        rotInp.step = "0.5";
        rotInp.value = "0";
        rotInp.addEventListener("input", () => {
            ed.fineAngle = Number(rotInp.value);
            syncControlInputs();
            rebuildProcessedImage();
            drawStageAndPreview();
        });
        rotInp.addEventListener("change", () => {
            detectTextLines();
            drawStageAndPreview();
        });
        rotWrap.appendChild(rotHead);
        rotWrap.appendChild(rotInp);
        controls.appendChild(rotWrap);

        // Contrast row
        const conWrap = document.createElement("div");
        conWrap.className = "kf-crop-slider-row";
        const conHead = document.createElement("div");
        conHead.className = "kf-crop-slider-head";
        const conLbl = document.createElement("span");
        conLbl.textContent = "Contrast";
        const conVal = document.createElement("strong");
        conVal.id = "kf-crop-contrast-val";
        conVal.textContent = "100%";
        conHead.appendChild(conLbl);
        conHead.appendChild(conVal);

        const conInp = document.createElement("input");
        conInp.id = "kf-crop-contrast";
        conInp.type = "range";
        conInp.min = "0.6";
        conInp.max = "2.2";
        conInp.step = "0.05";
        conInp.value = "1";
        conInp.addEventListener("input", () => {
            ed.contrast = Number(conInp.value);
            syncControlInputs();
            rebuildProcessedImage();
            drawStageAndPreview();
        });
        conWrap.appendChild(conHead);
        conWrap.appendChild(conInp);
        controls.appendChild(conWrap);

        // Invert checkbox
        const invRow = document.createElement("label");
        invRow.className = "kf-crop-check-row";
        const invTxt = document.createElement("span");
        invTxt.textContent = "Invert Dark / Light";
        const invChk = document.createElement("input");
        invChk.id = "kf-crop-invert";
        invChk.type = "checkbox";
        invChk.addEventListener("change", () => {
            ed.invert = invChk.checked;
            rebuildProcessedImage();
            drawStageAndPreview();
        });
        invRow.appendChild(invTxt);
        invRow.appendChild(invChk);
        controls.appendChild(invRow);

        // B&W Threshold checkbox
        const thrRow = document.createElement("label");
        thrRow.className = "kf-crop-check-row";
        const thrTxt = document.createElement("span");
        thrTxt.textContent = "B&W Threshold";
        const thrChk = document.createElement("input");
        thrChk.id = "kf-crop-thresh";
        thrChk.type = "checkbox";
        thrChk.addEventListener("change", () => {
            ed.threshold = thrChk.checked;
            rebuildProcessedImage();
            drawStageAndPreview();
        });
        thrRow.appendChild(thrTxt);
        thrRow.appendChild(thrChk);
        controls.appendChild(thrRow);

        // Reset buttons
        const resetRow = document.createElement("div");
        resetRow.style.display = "flex";
        resetRow.style.gap = "6px";
        const resetCropBtn = document.createElement("button");
        resetCropBtn.type = "button";
        resetCropBtn.className = "kf-btn kf-btn-sm";
        resetCropBtn.style.flex = "1";
        resetCropBtn.textContent = "Reset Crop";
        resetCropBtn.addEventListener("click", resetCrop);

        const resetAdjBtn = document.createElement("button");
        resetAdjBtn.type = "button";
        resetAdjBtn.className = "kf-btn kf-btn-sm";
        resetAdjBtn.style.flex = "1";
        resetAdjBtn.textContent = "Reset Filters";
        resetAdjBtn.addEventListener("click", resetAdjustments);

        resetRow.appendChild(resetCropBtn);
        resetRow.appendChild(resetAdjBtn);
        controls.appendChild(resetRow);

        // Live Preview + CNN Input View toggle
        const pvBox = document.createElement("div");
        pvBox.className = "kf-crop-preview-box";
        const pvHead = document.createElement("div");
        pvHead.className = "kf-crop-pv-head";

        const pvSeg = document.createElement("div");
        pvSeg.className = "kf-seg kf-crop-seg-sm";
        [
            { val: "crop", lbl: "Crop" },
            { val: "cnn", lbl: "CNN Input" },
        ].forEach((m) => {
            const mb = document.createElement("button");
            mb.type = "button";
            mb.dataset.cropPv = m.val;
            mb.textContent = m.lbl;
            mb.classList.toggle("active", ed.previewMode === m.val);
            mb.addEventListener("click", () => {
                ed.previewMode = m.val;
                syncControlInputs();
                drawStageAndPreview();
            });
            pvSeg.appendChild(mb);
        });

        dimsLabelEl = document.createElement("strong");
        dimsLabelEl.className = "kf-num";
        dimsLabelEl.style.fontSize = "11px";
        dimsLabelEl.textContent = "—";
        pvHead.appendChild(pvSeg);
        pvHead.appendChild(dimsLabelEl);

        const pvFrame = document.createElement("div");
        pvFrame.className = "kf-crop-preview-frame";
        previewCanvas = document.createElement("canvas");
        pvFrame.appendChild(previewCanvas);

        const pvMeta = document.createElement("div");
        pvMeta.className = "kf-crop-pv-meta";
        polarityBadgeEl = document.createElement("span");
        polarityBadgeEl.textContent = "Auto polarity";
        const pvSub = document.createElement("span");
        pvSub.textContent = "8-handle precision";
        pvMeta.appendChild(polarityBadgeEl);
        pvMeta.appendChild(pvSub);

        pvBox.appendChild(pvHead);
        pvBox.appendChild(pvFrame);
        pvBox.appendChild(pvMeta);
        controls.appendChild(pvBox);

        // Compact collapsible Tips drawer
        const tips = document.createElement("details");
        tips.className = "kf-crop-tips";
        const tipsSum = document.createElement("summary");
        const tipsTitle = document.createElement("span");
        tipsTitle.textContent = "Tips";
        const tipsBadge = document.createElement("span");
        tipsBadge.style.fontSize = "10.5px";
        tipsBadge.style.color = "var(--ink-muted)";
        tipsBadge.style.fontWeight = "500";
        tipsBadge.textContent = "Single line · Straight · High contrast";
        tipsSum.appendChild(tipsTitle);
        tipsSum.appendChild(tipsBadge);
        const tipsBody = document.createElement("div");
        tipsBody.className = "kf-crop-tips-body";
        tipsBody.textContent = "Click any numbered dashed box to isolate one line, straighten tilted photos with Rotation, and toggle CNN Input to inspect the exact 224×64 silhouette sent to the matcher.";
        tips.appendChild(tipsSum);
        tips.appendChild(tipsBody);
        controls.appendChild(tips);

        layout.appendChild(stageCol);
        layout.appendChild(controls);
        body.appendChild(layout);
        modal.appendChild(body);

        // Footer
        const foot = document.createElement("div");
        foot.className = "kf-modal-foot";

        const footHint = document.createElement("span");
        footHint.className = "kf-modal-sub";
        footHint.textContent = "Tip: Press Ctrl+V anywhere in Khototi to paste a screenshot";

        const footRight = document.createElement("div");
        footRight.className = "kf-crop-foot-actions";

        const submitMatch = async (fullImage) => {
            const outCanvas = exportCroppedCanvas(1024, fullImage);
            if (!outCanvas) {
                ctx?.toast?.("No image loaded to identify");
                return;
            }
            // Snapshot current editor state so "Edit Crop" restores the full original image & exact crop
            lastEditSnapshot = {
                crop: { ...ed.crop },
                fineAngle: ed.fineAngle,
                quarterTurns: ed.quarterTurns,
                contrast: ed.contrast,
                invert: ed.invert,
                threshold: ed.threshold,
                zoom: ed.zoom,
                previewMode: ed.previewMode,
                scriptFilter: ed.scriptFilter,
                activeLineIdx: ed.activeLineIdx,
            };
            const cropDataUrl = outCanvas.toDataURL("image/png");
            const payload = {
                cropDataUrl,
                skipAutoInvert: hasManualPolarity(),
                scriptFilter: ed.scriptFilter,
            };
            closeModal();
            if (ctx?.runVisualIdentifyFromDataUrl) {
                try {
                    await ctx.runVisualIdentifyFromDataUrl(payload);
                } catch (err) {
                    ctx?.toast?.(err?.message || "Visual identification failed");
                }
            } else {
                ctx?.toast?.("Visual font matcher is not available");
            }
        };

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "kf-btn";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", closeModal);

        const fullBtn = document.createElement("button");
        fullBtn.type = "button";
        fullBtn.className = "kf-btn";
        fullBtn.textContent = "Match Full Image";
        fullBtn.addEventListener("click", () => submitMatch(true));

        const identifyBtn = document.createElement("button");
        identifyBtn.type = "button";
        identifyBtn.className = "kf-btn kf-btn-primary";
        identifyBtn.textContent = "Identify Cropped Font";
        identifyBtn.addEventListener("click", () => submitMatch(false));

        footRight.appendChild(cancelBtn);
        footRight.appendChild(fullBtn);
        footRight.appendChild(identifyBtn);
        foot.appendChild(footHint);
        foot.appendChild(footRight);
        modal.appendChild(foot);

        backdropEl.appendChild(modal);
        document.body.appendChild(backdropEl);

        document.addEventListener("keydown", (e) => {
            if (e.key !== "Escape" || !backdropEl || backdropEl.classList.contains("hidden")) return;
            if (document.querySelector("#kf-cmdk-backdrop:not(.hidden), #kf-col-popover:not(.hidden)")) return;
            closeModal();
        });

        return backdropEl;
    }

    function openWithDataUrl(dataUrl, opts = {}) {
        if (!dataUrl) return;
        ensureModal();

        const restoreSnap = opts.restoreSnapshot || null;
        if (!restoreSnap) {
            lastOriginalDataUrl = dataUrl;
            lastEditSnapshot = null;
        }
        const currentScript = opts.scriptFilter || document.getElementById("af-ident-script")?.value || "ALL";
        const img = new Image();
        img.onload = () => {
            sourceImg = img;
            sampledEdgeColor = sampleEdgeBackgroundColor(img);
            if (restoreSnap) {
                ed.crop = { ...restoreSnap.crop };
                ed.fineAngle = restoreSnap.fineAngle || 0;
                ed.quarterTurns = restoreSnap.quarterTurns || 0;
                ed.contrast = restoreSnap.contrast || 1.0;
                ed.invert = Boolean(restoreSnap.invert);
                ed.threshold = Boolean(restoreSnap.threshold);
                ed.zoom = restoreSnap.zoom || 1;
                ed.previewMode = restoreSnap.previewMode || "crop";
                ed.scriptFilter = (currentScript === "AR" || currentScript === "EN") ? currentScript : (restoreSnap.scriptFilter || "ALL");
                syncControlInputs();
                rebuildProcessedImage();
                detectTextLines();
                if (typeof restoreSnap.activeLineIdx === "number" && restoreSnap.activeLineIdx >= 0 && restoreSnap.activeLineIdx < detectedLines.length) {
                    ed.activeLineIdx = restoreSnap.activeLineIdx;
                }
                ed.crop = { ...restoreSnap.crop };
                renderLineQuickPills();
            } else {
                ed.crop = { x: 0.06, y: 0.14, w: 0.88, h: 0.72 };
                ed.fineAngle = 0;
                ed.quarterTurns = 0;
                ed.contrast = 1.0;
                ed.invert = false;
                ed.threshold = false;
                ed.zoom = 1;
                ed.scriptFilter = (currentScript === "AR" || currentScript === "EN") ? currentScript : "ALL";
                ed.activeLineIdx = -1;
                syncControlInputs();
                rebuildProcessedImage();
                detectTextLines();
                // Auto-focus first detected text line on multi-line images so 224x64 CNN gets a crisp single line by default
                if (detectedLines.length >= 2) {
                    ed.activeLineIdx = 0;
                    const ln = detectedLines[0];
                    ed.crop = { x: ln.x, y: ln.y, w: ln.w, h: ln.h };
                    renderLineQuickPills();
                }
            }
            backdropEl.classList.remove("hidden");
            drawStageAndPreview();
        };
        img.onerror = () => {
            ctx?.toast?.("Could not load image for cropping");
        };
        img.src = dataUrl;
    }

    function reopenLast(opts = {}) {
        if (lastOriginalDataUrl) {
            openWithDataUrl(lastOriginalDataUrl, {
                ...opts,
                restoreSnapshot: lastEditSnapshot || null,
            });
            return true;
        }
        return false;
    }

    function openWithFile(file, opts = {}) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result === "string") {
                openWithDataUrl(reader.result, opts);
            }
        };
        reader.onerror = () => {
            ctx?.toast?.("Could not read image file");
        };
        reader.readAsDataURL(file);
    }

    function bindGlobalPaste() {
        if (pasteBound) return;
        pasteBound = true;
        document.addEventListener("paste", (e) => {
            if (isEditableTarget(document.activeElement)) return;
            const items = e.clipboardData?.items;
            if (!items || !items.length) return;
            for (let i = 0; i < items.length; i++) {
                const it = items[i];
                if (it && it.type && it.type.startsWith("image/")) {
                    const file = it.getAsFile();
                    if (file) {
                        e.preventDefault();
                        openWithFile(file);
                        return;
                    }
                }
            }
        });
    }

    function init(sharedCtx) {
        ctx = sharedCtx || {};
        bindGlobalPaste();
    }

    window.KhototiFeatures = window.KhototiFeatures || {};
    window.KhototiFeatures.visualCrop = {
        init,
        openWithFile,
        openWithDataUrl,
        reopenLast,
    };
})();
