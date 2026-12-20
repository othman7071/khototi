const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

// Minimal pure-Node PNG encoder (CRC32 + zlib) for deterministic synthetic test images
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[i] = c >>> 0;
    }
    return t;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeRgbaPng(width, height, pixelFn) {
    const rowLen = 1 + width * 4;
    const raw = Buffer.alloc(rowLen * height);
    for (let y = 0; y < height; y++) {
        const rowOff = y * rowLen;
        raw[rowOff] = 0; // filter none
        for (let x = 0; x < width; x++) {
            const [r, g, b, a] = pixelFn(x, y);
            const p = rowOff + 1 + x * 4;
            raw[p] = r;
            raw[p + 1] = g;
            raw[p + 2] = b;
            raw[p + 3] = a;
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    return Buffer.concat([
        sig,
        pngChunk("IHDR", ihdr),
        pngChunk("IDAT", zlib.deflateSync(raw)),
        pngChunk("IEND", Buffer.alloc(0)),
    ]);
}

function makeHugeGrayscale1BitPng(width, height) {
    // 1-bit grayscale: 8000 px/row = 1000 bytes + 1 filter byte = ~8 MB raw, compresses to ~10 KB
    const dataBytes = Math.ceil(width / 8);
    const rowLen = 1 + dataBytes;
    const raw = Buffer.alloc(rowLen * height, 0xff); // white
    for (let y = 0; y < height; y++) {
        raw[y * rowLen] = 0; // filter none
    }
    // Paint a dark bar across the middle so it has ink too
    for (let y = 3600; y < 4400; y++) {
        raw.fill(0x00, y * rowLen + 100, y * rowLen + 900);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 1; // 1-bit
    ihdr[9] = 0; // grayscale
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    return Buffer.concat([
        sig,
        pngChunk("IHDR", ihdr),
        pngChunk("IDAT", zlib.deflateSync(raw, { level: 1 })),
        pngChunk("IEND", Buffer.alloc(0)),
    ]);
}

function createFixtureDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "khototi_qa_ident_"));
    // Bold synthetic letterform strokes on white background
    const textPng = makeRgbaPng(260, 80, (x, y) => {
        const stroke =
            (x >= 20 && x <= 32 && y >= 15 && y <= 65) ||
            (x >= 20 && x <= 60 && y >= 15 && y <= 26) ||
            (x >= 20 && x <= 55 && y >= 36 && y <= 46) ||
            (x >= 80 && x <= 92 && y >= 15 && y <= 65) ||
            (x >= 80 && x <= 120 && y >= 54 && y <= 65) ||
            (x >= 145 && x <= 157 && y >= 15 && y <= 65) ||
            (x >= 145 && x <= 185 && y >= 15 && y <= 26) ||
            (x >= 145 && x <= 185 && y >= 54 && y <= 65) ||
            (x >= 205 && x <= 217 && y >= 15 && y <= 65) ||
            (x >= 228 && x <= 240 && y >= 15 && y <= 65) ||
            (x >= 205 && x <= 240 && y >= 35 && y <= 45);
        return stroke ? [16, 16, 16, 255] : [255, 255, 255, 255];
    });
    fs.writeFileSync(path.join(dir, "text-sample.png"), textPng);
    fs.writeFileSync(path.join(dir, "tiny-2x2.png"), makeRgbaPng(2, 2, () => [0, 0, 0, 255]));
    fs.writeFileSync(path.join(dir, "transparent.png"), makeRgbaPng(64, 64, () => [0, 0, 0, 0]));
    fs.writeFileSync(path.join(dir, "blank-white.png"), makeRgbaPng(120, 60, () => [255, 255, 255, 255]));
    fs.writeFileSync(path.join(dir, "huge-8000x8000.png"), makeHugeGrayscale1BitPng(8000, 8000));
    fs.writeFileSync(path.join(dir, "not-an-image.txt"), "hello world, not an image");
    return dir;
}

test.describe("Q2 — Section 7.6 Recommendations / Image Identify", () => {
    test("file picker, script/invert switches, result navigation, reset, drag-drop, and paste work", async () => {
        const fixDir = createFixtureDir();
        const textPath = path.join(fixDir, "text-sample.png");
        const textBase64 = fs.readFileSync(textPath).toString("base64");

        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='recommendations']").click();
            await expect(page.locator("#page-recommendations")).toBeVisible();

            // 1. File picker input
            await page.locator("#af-ident-file").setInputFiles(textPath);
            await expect(page.locator("#af-ident-preview-wrap")).toBeVisible({ timeout: 10_000 });
            await expect(page.locator("#af-ident-status")).toContainText(/Top\s+\d+\s+matches/i, { timeout: 15_000 });
            await expect(page.locator("#af-ident-results .af-font-card").first()).toBeVisible();

            // 2. Script switch (AR -> EN -> ALL)
            const scriptSel = page.locator("#af-ident-script");
            await scriptSel.selectOption("AR");
            await expect(page.locator("#af-ident-status")).toContainText(/Top\s+\d+\s+matches/i, { timeout: 10_000 });
            await scriptSel.selectOption("EN");
            await expect(page.locator("#af-ident-status")).toContainText(/Top\s+\d+\s+matches/i, { timeout: 10_000 });
            await scriptSel.selectOption("ALL");
            await page.waitForTimeout(300);

            // 3. Invert toggle
            await page.locator("#af-ident-invert").click();
            await page.waitForTimeout(400);
            await expect(page.locator("#af-ident-status")).toBeVisible();
            await page.locator("#af-ident-invert").click();
            await expect(page.locator("#af-ident-status")).toContainText(/Top\s+\d+\s+matches/i, { timeout: 10_000 });

            // 4. Clicking a result opens the right font family page
            const firstCard = page.locator("#af-ident-results .af-font-card").first();
            const expectedName = ((await firstCard.locator(".af-fc-name").textContent()) || "").trim();
            await firstCard.click();
            await expect(page.locator("#page-family")).toBeVisible();
            await expect(page.locator("#af-fam-title")).toContainText(expectedName);
            await page.locator("#af-fam-back").click();
            await expect(page.locator("#page-recommendations")).toBeVisible();

            // 5. Reset returns drop zone & clears results
            await page.locator("#af-ident-reset-btn").click();
            await expect(page.locator("#af-drop-zone")).toBeVisible();
            await expect(page.locator("#af-ident-results .af-font-card")).toHaveCount(0);

            // 6. Drag-and-drop simulation on #af-drop-zone
            await page.evaluate((b64) => {
                const bin = atob(b64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                const file = new File([bytes], "drop-sample.png", { type: "image/png" });
                const dt = new DataTransfer();
                dt.items.add(file);
                const dz = document.getElementById("af-drop-zone");
                dz.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
            }, textBase64);
            await expect(page.locator("#af-ident-status")).toContainText(/Top\s+\d+\s+matches/i, { timeout: 15_000 });

            // Reset before paste test
            await page.locator("#af-ident-reset-btn").click();
            await expect(page.locator("#af-drop-zone")).toBeVisible();

            // 7. Clipboard paste simulation on document
            await page.evaluate((b64) => {
                const bin = atob(b64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                const file = new File([bytes], "paste-sample.png", { type: "image/png" });
                const dt = new DataTransfer();
                dt.items.add(file);
                const ev = new Event("paste", { bubbles: true, cancelable: true });
                Object.defineProperty(ev, "clipboardData", { value: dt });
                document.dispatchEvent(ev);
            }, textBase64);
            await expect(page.locator("#af-ident-status")).toContainText(/Top\s+\d+\s+matches/i, { timeout: 15_000 });

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-identify-inputs.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
            fs.rmSync(fixDir, { recursive: true, force: true });
        }
    });

    test("edge-case images (8000x8000, tiny, transparent, blank, non-image) never hang or crash", async () => {
        const fixDir = createFixtureDir();
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='recommendations']").click();
            await expect(page.locator("#page-recommendations")).toBeVisible();

            // Blank white -> "No text detected", 0 cards
            await page.locator("#af-ident-file").setInputFiles(path.join(fixDir, "blank-white.png"));
            await expect(page.locator("#af-ident-status")).toContainText(/No text detected/i, { timeout: 10_000 });
            await expect(page.locator("#af-ident-results .af-font-card")).toHaveCount(0);

            // Transparent PNG -> "No text detected", 0 cards
            await page.locator("#af-ident-file").setInputFiles(path.join(fixDir, "transparent.png"));
            await expect(page.locator("#af-ident-status")).toContainText(/No text detected/i, { timeout: 10_000 });
            await expect(page.locator("#af-ident-results .af-font-card")).toHaveCount(0);

            // Tiny 2x2 PNG -> completes without crash
            await page.locator("#af-ident-file").setInputFiles(path.join(fixDir, "tiny-2x2.png"));
            await page.waitForTimeout(800);
            await expect(page.locator("#af-ident-status")).toBeVisible();

            // Non-image text file -> shows unsupported message/toast, no crash
            await page.locator("#af-ident-file").setInputFiles(path.join(fixDir, "not-an-image.txt"));
            await expect(page.locator("#af-ident-status")).toContainText(/Unsupported file/i, { timeout: 5_000 });

            // Huge 8000x8000 PNG -> finishes within 10s without freezing > 1s
            const t0 = Date.now();
            await page.locator("#af-ident-file").setInputFiles(path.join(fixDir, "huge-8000x8000.png"));
            await expect(page.locator("#af-ident-status")).toContainText(/Top\s+\d+\s+matches|No text detected/i, { timeout: 10_000 });
            expect(Date.now() - t0).toBeLessThan(10_000);

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-identify-edges.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
            expect(summary.counts.heartbeatGapsOver1s).toBe(0);
        } finally {
            await session.close().catch(() => {});
            fs.rmSync(fixDir, { recursive: true, force: true });
        }
    });
});
