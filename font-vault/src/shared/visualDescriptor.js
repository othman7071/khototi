(function (root, factory) {
    if (typeof module === "object" && module.exports) {
        module.exports = factory();
    } else {
        root.TypographicMatcher = factory();
    }
})(typeof self !== "undefined" ? self : this, function () {
    "use strict";

    const DESC_DIM = 128;
    const NORM_W = 224;
    const NORM_H = 64;

    /**
     * Converts raw RGBA ImageData (w x h) into a normalized 224x64 binary/soft ink buffer [0..1]
     * where background = 0 and foreground text ink = 1, handling auto-invert & Otsu thresholding.
     */
    function preprocessImageData(rgba, srcW, srcH, opts = {}) {
        const len = srcW * srcH;
        const gray = new Float32Array(len);
        for (let i = 0; i < len; i++) {
            const p = i * 4;
            const a = rgba[p + 3] / 255;
            const lum = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) / 255;
            // Composite over white if alpha < 1
            gray[i] = lum * a + (1 - a);
        }

        // Border median/mean estimate to detect dark-background / light-text screenshots
        let borderSum = 0;
        let borderCnt = 0;
        for (let x = 0; x < srcW; x++) {
            borderSum += gray[x] + gray[(srcH - 1) * srcW + x];
            borderCnt += 2;
        }
        for (let y = 1; y < srcH - 1; y++) {
            borderSum += gray[y * srcW] + gray[y * srcW + (srcW - 1)];
            borderCnt += 2;
        }
        const borderMean = borderCnt > 0 ? borderSum / borderCnt : 1;
        const skipAutoInvert = Boolean(opts.skipAutoInvert);
        const shouldInvert = opts.invert === true
            ? true
            : (skipAutoInvert || opts.invert === false ? false : borderMean < 0.48);

        const dark = new Float32Array(len);
        for (let i = 0; i < len; i++) {
            dark[i] = shouldInvert ? gray[i] : 1 - gray[i];
        }

        // Otsu threshold on dark map [0..1] into 64 bins
        const hist = new Uint32Array(64);
        for (let i = 0; i < len; i++) {
            const b = Math.max(0, Math.min(63, Math.floor(dark[i] * 63)));
            hist[b]++;
        }
        let sumAll = 0;
        for (let b = 0; b < 64; b++) sumAll += b * hist[b];
        let sumB = 0, wB = 0, maxVar = -1, bestBin = 24;
        for (let b = 0; b < 64; b++) {
            wB += hist[b];
            if (wB === 0) continue;
            const wF = len - wB;
            if (wF === 0) break;
            sumB += b * hist[b];
            const mB = sumB / wB;
            const mF = (sumAll - sumB) / wF;
            const between = wB * wF * (mB - mF) * (mB - mF);
            if (between > maxVar) {
                maxVar = between;
                bestBin = b;
            }
        }
        const bias = typeof opts.thresholdBias === "number" ? opts.thresholdBias : 0;
        const thresh = Math.max(0.12, Math.min(0.88, (bestBin + 0.5) / 64 + bias));

        // Optional rotation correction before tight ink crop
        const angleRad = ((Number(opts.rotationDeg) || 0) * Math.PI) / 180;
        const cosA = Math.cos(angleRad);
        const sinA = Math.sin(angleRad);
        const cx = srcW / 2;
        const cy = srcH / 2;

        const clean = new Float32Array(len);
        let minX = srcW, maxX = -1, minY = srcH, maxY = -1;
        for (let y = 0; y < srcH; y++) {
            for (let x = 0; x < srcW; x++) {
                let v;
                if (Math.abs(angleRad) > 0.005) {
                    const rx = (x - cx) * cosA + (y - cy) * sinA + cx;
                    const ry = -(x - cx) * sinA + (y - cy) * cosA + cy;
                    const ix = Math.round(rx), iy = Math.round(ry);
                    v = (ix >= 0 && ix < srcW && iy >= 0 && iy < srcH) ? dark[iy * srcW + ix] : 0;
                } else {
                    v = dark[y * srcW + x];
                }
                // Soft threshold keeping anti-aliased edges smoothly weighted
                const sv = v >= thresh ? Math.min(1, (v - thresh * 0.55) / Math.max(0.08, 1 - thresh * 0.55)) : 0;
                clean[y * srcW + x] = sv;
                if (sv > 0.28) {
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }
        }

        const out = new Float32Array(NORM_W * NORM_H);
        if (maxX <= minX || maxY <= minY) {
            return { ink: out, inkW: 0, inkH: 0, inverted: shouldInvert, thresh };
        }

        // Preserve aspect ratio vertically scaled into ~52px height centered vertically, tiled/fitted horizontally
        const boxW = maxX - minX + 1;
        const boxH = maxY - minY + 1;
        const targetH = 50;
        const scale = Math.min((NORM_W - 8) / boxW, targetH / boxH);
        const dstW = Math.max(1, Math.min(NORM_W - 4, Math.round(boxW * scale)));
        const dstH = Math.max(1, Math.min(NORM_H - 4, Math.round(boxH * scale)));
        const offX = Math.floor((NORM_W - dstW) / 2);
        const offY = Math.floor((NORM_H - dstH) / 2);

        for (let dy = 0; dy < dstH; dy++) {
            const sy = minY + (dy + 0.5) * (boxH / dstH);
            const y0 = Math.max(minY, Math.min(maxY, Math.floor(sy)));
            const y1 = Math.max(minY, Math.min(maxY, y0 + 1));
            const wy = sy - y0;
            for (let dx = 0; dx < dstW; dx++) {
                const sx = minX + (dx + 0.5) * (boxW / dstW);
                const x0 = Math.max(minX, Math.min(maxX, Math.floor(sx)));
                const x1 = Math.max(minX, Math.min(maxX, x0 + 1));
                const wx = sx - x0;
                const v00 = clean[y0 * srcW + x0];
                const v10 = clean[y0 * srcW + x1];
                const v01 = clean[y1 * srcW + x0];
                const v11 = clean[y1 * srcW + x1];
                const val = (v00 * (1 - wx) + v10 * wx) * (1 - wy) + (v01 * (1 - wx) + v11 * wx) * wy;
                out[(offY + dy) * NORM_W + (offX + dx)] = val;
            }
        }

        return {
            ink: out,
            inkW: dstW,
            inkH: dstH,
            offX,
            offY,
            inverted: shouldInvert,
            thresh,
        };
    }

    /**
     * Computes a 128-dim L2-normalized Float32 typographic descriptor from preprocessed 224x64 ink.
     * Invariant to text phrase/word content while capturing stroke weight, contrast, slant,
     * curvature/serif energy, vertical x-height/ascender profile, and edge orientation spectrum.
     */
    function extractDescriptorFromNormalizedInk(prep) {
        const ink = prep.ink;
        const vec = new Float32Array(DESC_DIM);
        if (!prep.inkH || !prep.inkW) return vec;

        const W = NORM_W;
        const H = NORM_H;
        const invInkH = 1 / Math.max(8, prep.inkH);

        // 1) Block A (0..15): Fine 16-bin unsigned edge orientation histogram
        // 2) Block B (16..31): Macro 2x2 blurred 16-bin orientation histogram
        const blurred = new Float32Array(W * H);
        for (let y = 1; y < H - 1; y++) {
            const row = y * W;
            for (let x = 1; x < W - 1; x++) {
                const i = row + x;
                blurred[i] =
                    (ink[i - W - 1] + ink[i - W] + ink[i - W + 1] +
                        ink[i - 1] + ink[i] * 2 + ink[i + 1] +
                        ink[i + W - 1] + ink[i + W] + ink[i + W + 1]) / 10;
            }
        }

        let fineSum = 1e-6;
        let macroSum = 1e-6;
        let slantSumX = 0;
        let slantSumY = 0;
        let cornerPositive = 0;
        let flatEdgeEnergy = 0;
        let curvEnergy = 0;
        let inkMass = 0;

        for (let y = 1; y < H - 1; y++) {
            const r = y * W;
            for (let x = 1; x < W - 1; x++) {
                const i = r + x;
                const val = ink[i];
                if (val > 0.35) inkMass += val;

                // Fine Sobel
                const gx =
                    -ink[i - W - 1] + ink[i - W + 1] -
                    2 * ink[i - 1] + 2 * ink[i + 1] -
                    ink[i + W - 1] + ink[i + W + 1];
                const gy =
                    -ink[i - W - 1] - 2 * ink[i - W] - ink[i - W + 1] +
                    ink[i + W - 1] + 2 * ink[i + W] + ink[i + W + 1];
                const mag = Math.hypot(gx, gy);
                if (mag > 0.08) {
                    let ang = Math.atan2(gy, gx);
                    if (ang < 0) ang += Math.PI;
                    const bin = Math.min(15, Math.floor((ang / Math.PI) * 16));
                    vec[bin] += mag;
                    fineSum += mag;
                    slantSumX += Math.abs(gx);
                    slantSumY += Math.abs(gy);
                }

                // Macro Sobel
                const mgx = -blurred[i - 1] + blurred[i + 1];
                const mgy = -blurred[i - W] + blurred[i + W];
                const mmag = Math.hypot(mgx, mgy);
                if (mmag > 0.03) {
                    let mang = Math.atan2(mgy, mgx);
                    if (mang < 0) mang += Math.PI;
                    const mbin = Math.min(15, Math.floor((mang / Math.PI) * 16));
                    vec[16 + mbin] += mmag;
                    macroSum += mmag;
                }

                // Curvature / Laplacian / Serif Terminal proxy
                if (mag > 0.12) {
                    const lap = Math.abs(4 * ink[i] - ink[i - 1] - ink[i + 1] - ink[i - W] - ink[i + W]);
                    const diag = Math.abs(ink[i - W - 1] + ink[i + W + 1] - ink[i - W + 1] - ink[i + W - 1]);
                    if (diag > 0.45) cornerPositive += diag;
                    if (lap > 0.65) curvEnergy += lap;
                    else flatEdgeEnergy += mag;
                }
            }
        }
        for (let b = 0; b < 16; b++) {
            vec[b] = (vec[b] / fineSum) * 2.2;
            vec[16 + b] = (vec[16 + b] / macroSum) * 1.5;
        }

        // 3) Block C (32..47): Stroke Width distribution & Block D (48..63): Directional Thickness Ratio H/V
        let swCount = 1e-6;
        let hvCount = 1e-6;
        const step = 2;
        for (let y = prep.offY; y < prep.offY + prep.inkH; y += step) {
            for (let x = prep.offX; x < prep.offX + prep.inkW; x += step) {
                if (ink[y * W + x] < 0.45) continue;
                let rH = 1, rV = 1, rD1 = 1, rD2 = 1;
                for (let k = 1; k < 28 && x + k < W && ink[y * W + (x + k)] >= 0.4; k++) rH++;
                for (let k = 1; k < 28 && x - k >= 0 && ink[y * W + (x - k)] >= 0.4; k++) rH++;
                for (let k = 1; k < 28 && y + k < H && ink[(y + k) * W + x] >= 0.4; k++) rV++;
                for (let k = 1; k < 28 && y - k >= 0 && ink[(y - k) * W + x] >= 0.4; k++) rV++;
                for (let k = 1; k < 20 && x + k < W && y + k < H && ink[(y + k) * W + (x + k)] >= 0.4; k++) rD1++;
                for (let k = 1; k < 20 && x - k >= 0 && y - k >= 0 && ink[(y - k) * W + (x - k)] >= 0.4; k++) rD1++;
                for (let k = 1; k < 20 && x + k < W && y - k >= 0 && ink[(y - k) * W + (x + k)] >= 0.4; k++) rD2++;
                for (let k = 1; k < 20 && x - k >= 0 && y + k < H && ink[(y + k) * W + (x - k)] >= 0.4; k++) rD2++;

                const swNorm = Math.min(rH, rV, rD1, rD2) * invInkH;
                const swBin = Math.min(15, Math.max(0, Math.floor((Math.log1p(swNorm * 24) / Math.log1p(9.5)) * 16)));
                vec[32 + swBin] += 1;
                swCount += 1;

                const ratioLog = Math.log((rH + 0.5) / (rV + 0.5)); // [-2.5..+2.5]
                const rBin = Math.min(15, Math.max(0, Math.floor(((ratioLog + 2.2) / 4.4) * 16)));
                vec[48 + rBin] += 1;
                hvCount += 1;
            }
        }
        for (let b = 0; b < 16; b++) {
            vec[32 + b] = (vec[32 + b] / swCount) * 2.1;
            vec[48 + b] = (vec[48 + b] / hvCount) * 1.7;
        }

        // 4) Block E (64..95): Normalized Vertical Typography Profile (32 bins top->bottom)
        let vProfSum = 1e-6;
        for (let b = 0; b < 32; b++) {
            const yStart = prep.offY + Math.floor((b * prep.inkH) / 32);
            const yEnd = Math.max(yStart + 1, prep.offY + Math.floor(((b + 1) * prep.inkH) / 32));
            let s = 0;
            for (let y = yStart; y < Math.min(H, yEnd); y++) {
                const row = y * W;
                for (let x = prep.offX; x < prep.offX + prep.inkW; x++) {
                    s += ink[row + x];
                }
            }
            vec[64 + b] = s;
            vProfSum += s;
        }
        for (let b = 0; b < 32; b++) {
            vec[64 + b] = (vec[64 + b] / vProfSum) * 2.0;
        }

        // 5) Block F (96..111): Global structural & serif/curvature descriptors
        const totalArea = Math.max(1, prep.inkW * prep.inkH);
        const density = Math.min(1, inkMass / totalArea);
        const hvEdgeRatio = slantSumX / Math.max(1e-4, slantSumX + slantSumY);
        const cornerRatio = cornerPositive / Math.max(1e-4, fineSum);
        const curvRatio = curvEnergy / Math.max(1e-4, curvEnergy + flatEdgeEnergy);

        // Horizontal run transitions (whitespace rhythm & counter openness across 16 rows)
        const midY0 = prep.offY + Math.floor(prep.inkH * 0.25);
        const midY1 = prep.offY + Math.floor(prep.inkH * 0.75);
        let runHistTotal = 1e-6;
        for (let y = midY0; y < midY1; y += 2) {
            let curGap = 0;
            let inInk = false;
            for (let x = prep.offX; x < prep.offX + prep.inkW; x++) {
                const on = ink[y * W + x] >= 0.4;
                if (on && !inInk && curGap > 0) {
                    const gBin = Math.min(15, Math.floor((curGap * invInkH) * 14));
                    vec[112 + gBin] += 1;
                    runHistTotal += 1;
                    curGap = 0;
                } else if (!on && !inInk) {
                    curGap++;
                } else if (on) {
                    curGap = 0;
                }
                inInk = on;
            }
        }
        for (let b = 0; b < 16; b++) {
            vec[112 + b] = (vec[112 + b] / runHistTotal) * 1.3;
        }

        // Fill structural block 96..111 (combining morphological ratios & upper/lower ink symmetry)
        let upperInk = 0, lowerInk = 0, midInk = 0;
        for (let b = 0; b < 10; b++) upperInk += vec[64 + b];
        for (let b = 10; b < 22; b++) midInk += vec[64 + b];
        for (let b = 22; b < 32; b++) lowerInk += vec[64 + b];
        const edgeDensity = Math.min(2, fineSum / Math.max(1, inkMass));

        vec[96] = density * 2.0;
        vec[97] = (1 - density) * 1.2;
        vec[98] = hvEdgeRatio * 2.0;
        vec[99] = cornerRatio * 2.5;
        vec[100] = curvRatio * 2.0;
        vec[101] = edgeDensity * 1.4;
        vec[102] = upperInk * 1.5;
        vec[103] = midInk * 1.5;
        vec[104] = lowerInk * 1.5;
        vec[105] = Math.abs(upperInk - lowerInk) * 1.6;
        // Dominant fine angle quadrants & diagonal asymmetry (Italic vs Upright!)
        vec[106] = (vec[1] + vec[2] + vec[3]) * 1.1; // +30..60 deg
        vec[107] = (vec[12] + vec[13] + vec[14]) * 1.1; // -30..-60 deg
        vec[108] = Math.abs(vec[106] - vec[107]) * 1.8;
        vec[109] = (vec[0] + vec[15]) * 1.1; // vertical strokes
        vec[110] = (vec[7] + vec[8]) * 1.1; // horizontal strokes
        vec[111] = Math.min(2, (vec[32] + vec[33] + vec[34])) * 1.2; // thinness score

        // L2 Normalize entire 128-dim descriptor
        let norm2 = 0;
        for (let i = 0; i < DESC_DIM; i++) norm2 += vec[i] * vec[i];
        const invNorm = norm2 > 1e-9 ? 1 / Math.sqrt(norm2) : 0;
        for (let i = 0; i < DESC_DIM; i++) vec[i] *= invNorm;
        return vec;
    }

    function extractVisualDescriptor(rgba, srcW, srcH, opts = {}) {
        const prep = preprocessImageData(rgba, srcW, srcH, {
            ...opts,
            skipAutoInvert: Boolean(opts.skipAutoInvert),
        });
        return extractDescriptorFromNormalizedInk(prep);
    }

    function quantizeDescriptorInt8(f32) {
        const out = new Int8Array(DESC_DIM);
        for (let i = 0; i < DESC_DIM; i++) {
            out[i] = Math.max(-127, Math.min(127, Math.round(f32[i] * 127)));
        }
        return out;
    }

    function matchQueryAgainstIndex(queryF32, embeddingsInt8, metaRows, opts = {}) {
        const count = metaRows.length;
        const scriptFilter = opts.script || "ALL"; // "ALL" | "AR" | "EN"
        const topK = opts.topK || 12;

        // Quantize query to scaled Float32 / Int32 for fast inner loop
        const qArr = new Float32Array(DESC_DIM);
        for (let k = 0; k < DESC_DIM; k++) qArr[k] = queryF32[k] / 127.0;

        // Partial top-K tracking via sorted min-insertion (avoids allocating 60k objects!)
        const topScores = [];
        for (let i = 0; i < count; i++) {
            const m = metaRows[i];
            if (scriptFilter === "AR" && !m.ar) continue;
            if (scriptFilter === "EN" && m.ar && m.sc === "AR") continue;

            const off = i * DESC_DIM;
            let dot = 0;
            for (let k = 0; k < DESC_DIM; k++) {
                dot += qArr[k] * embeddingsInt8[off + k];
            }
            if (topScores.length < topK) {
                topScores.push({ idx: i, score: dot, meta: m });
                if (topScores.length === topK) topScores.sort((a, b) => a.score - b.score);
            } else if (dot > topScores[0].score) {
                topScores[0] = { idx: i, score: dot, meta: m };
                topScores.sort((a, b) => a.score - b.score);
            }
        }
        return topScores.sort((a, b) => b.score - a.score);
    }

    function decodeB64Float32(b64) {
        if (typeof Buffer !== "undefined") {
            const buf = Buffer.from(b64, "base64");
            return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
        }
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Float32Array(bytes.buffer);
    }

    function prepareWeights(rawJson) {
        if (rawJson._decoded) return rawJson._decoded;
        const layers = {};
        for (const [k, lyr] of Object.entries(rawJson.layers || {})) {
            layers[k] = {
                ...lyr,
                w: decodeB64Float32(lyr.w_b64),
                b: decodeB64Float32(lyr.b_b64),
            };
        }
        rawJson._decoded = layers;
        return layers;
    }

    function convRelu(x, inC, H, W, lyr) {
        const [outC, inPerG, kH, kW] = lyr.shape;
        const stride = lyr.stride || 1;
        const pad = lyr.padding || 0;
        const groups = lyr.groups || 1;
        const weights = lyr.w;
        const bias = lyr.b;
        const outH = Math.floor((H + 2 * pad - kH) / stride) + 1;
        const outW = Math.floor((W + 2 * pad - kW) / stride) + 1;
        const out = new Float32Array(outC * outH * outW);
        const inPlane = H * W;
        const outPlane = outH * outW;

        if (kH === 1 && kW === 1 && stride === 1 && pad === 0 && groups === 1) {
            for (let oc = 0; oc < outC; oc++) {
                const bVal = bias[oc];
                const outOff = oc * outPlane;
                const wOff = oc * inC;
                for (let p = 0; p < outPlane; p++) out[outOff + p] = bVal;
                for (let ic = 0; ic < inC; ic++) {
                    const wv = weights[wOff + ic];
                    const inOff = ic * inPlane;
                    for (let p = 0; p < outPlane; p++) {
                        out[outOff + p] += wv * x[inOff + p];
                    }
                }
                for (let p = 0; p < outPlane; p++) {
                    if (out[outOff + p] < 0) out[outOff + p] = 0;
                }
            }
            return { data: out, C: outC, H: outH, W: outW };
        }

        if (groups === outC && inPerG === 1) {
            for (let c = 0; c < outC; c++) {
                const bVal = bias[c];
                const inOff = c * inPlane;
                const outOff = c * outPlane;
                const wOff = c * kH * kW;
                for (let oy = 0; oy < outH; oy++) {
                    const iyBase = oy * stride - pad;
                    for (let ox = 0; ox < outW; ox++) {
                        const ixBase = ox * stride - pad;
                        let sum = bVal;
                        for (let ky = 0; ky < kH; ky++) {
                            const iy = iyBase + ky;
                            if (iy < 0 || iy >= H) continue;
                            for (let kx = 0; kx < kW; kx++) {
                                const ix = ixBase + kx;
                                if (ix < 0 || ix >= W) continue;
                                sum += weights[wOff + ky * kW + kx] * x[inOff + iy * W + ix];
                            }
                        }
                        out[outOff + oy * outW + ox] = sum > 0 ? sum : 0;
                    }
                }
            }
            return { data: out, C: outC, H: outH, W: outW };
        }

        // General conv2d (stem)
        for (let oc = 0; oc < outC; oc++) {
            const bVal = bias[oc];
            const outOff = oc * outPlane;
            const wOcOff = oc * inPerG * kH * kW;
            for (let oy = 0; oy < outH; oy++) {
                const iyBase = oy * stride - pad;
                for (let ox = 0; ox < outW; ox++) {
                    const ixBase = ox * stride - pad;
                    let sum = bVal;
                    for (let ic = 0; ic < inPerG; ic++) {
                        const inOff = ic * inPlane;
                        const wOff = wOcOff + ic * kH * kW;
                        for (let ky = 0; ky < kH; ky++) {
                            const iy = iyBase + ky;
                            if (iy < 0 || iy >= H) continue;
                            for (let kx = 0; kx < kW; kx++) {
                                const ix = ixBase + kx;
                                if (ix < 0 || ix >= W) continue;
                                sum += weights[wOff + ky * kW + kx] * x[inOff + iy * W + ix];
                            }
                        }
                    }
                    out[outOff + oy * outW + ox] = sum > 0 ? sum : 0;
                }
            }
        }
        return { data: out, C: outC, H: outH, W: outW };
    }

    function maxPool2x2(x, C, H, W) {
        const outH = Math.floor(H / 2);
        const outW = Math.floor(W / 2);
        const out = new Float32Array(C * outH * outW);
        for (let c = 0; c < C; c++) {
            const inOff = c * H * W;
            const outOff = c * outH * outW;
            for (let oy = 0; oy < outH; oy++) {
                const iy = oy * 2;
                for (let ox = 0; ox < outW; ox++) {
                    const ix = ox * 2;
                    const a = x[inOff + iy * W + ix];
                    const b = x[inOff + iy * W + ix + 1];
                    const d = x[inOff + (iy + 1) * W + ix];
                    const e = x[inOff + (iy + 1) * W + ix + 1];
                    out[outOff + oy * outW + ox] = Math.max(a, b, d, e);
                }
            }
        }
        return { data: out, C, H: outH, W: outW };
    }

    function extractCnnEmbeddingFromPrep(prep, rawWeightsJson) {
        if (!prep?.inkH || !rawWeightsJson) return new Float32Array(DESC_DIM);
        const L = prepareWeights(rawWeightsJson);
        let t = convRelu(prep.ink, 1, NORM_H, NORM_W, L.stem);
        t = convRelu(t.data, t.C, t.H, t.W, L.dw1);
        t = convRelu(t.data, t.C, t.H, t.W, L.pw1);
        t = maxPool2x2(t.data, t.C, t.H, t.W);

        t = convRelu(t.data, t.C, t.H, t.W, L.dw2);
        t = convRelu(t.data, t.C, t.H, t.W, L.pw2);
        t = maxPool2x2(t.data, t.C, t.H, t.W);

        t = convRelu(t.data, t.C, t.H, t.W, L.dw3);
        t = convRelu(t.data, t.C, t.H, t.W, L.pw3);

        t = convRelu(t.data, t.C, t.H, t.W, L.dw4);
        t = convRelu(t.data, t.C, t.H, t.W, L.pw4);

        const plane = t.H * t.W;
        const feat = new Float32Array(t.C * 2);
        for (let c = 0; c < t.C; c++) {
            const off = c * plane;
            let sum = 0;
            let mx = -Infinity;
            for (let i = 0; i < plane; i++) {
                const v = t.data[off + i];
                sum += v;
                if (v > mx) mx = v;
            }
            feat[c] = sum / plane;
            feat[t.C + c] = mx;
        }

        const head = L.head;
        const emb = new Float32Array(head.out);
        let norm2 = 0;
        for (let o = 0; o < head.out; o++) {
            let s = head.b[o];
            const wOff = o * head.in;
            for (let i = 0; i < head.in; i++) s += head.w[wOff + i] * feat[i];
            emb[o] = s;
            norm2 += s * s;
        }
        const inv = norm2 > 1e-10 ? 1 / Math.sqrt(norm2) : 0;
        for (let o = 0; o < head.out; o++) emb[o] *= inv;
        return emb;
    }

    return {
        DESC_DIM,
        NORM_W,
        NORM_H,
        preprocessImageData,
        extractDescriptorFromNormalizedInk,
        extractVisualDescriptor,
        extractCnnEmbeddingFromPrep,
        quantizeDescriptorInt8,
        matchQueryAgainstIndex,
    };
});
