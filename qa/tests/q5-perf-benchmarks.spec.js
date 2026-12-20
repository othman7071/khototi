const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");
const METRICS_FILE = path.join(REPORT_DIR, "q5-perf-metrics.json");

// Pure-Node 1080p synthetic text PNG generator for Image Identify benchmark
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
function make1080pTextPng() {
    const W = 1920, H = 1080;
    const rowLen = 1 + W * 3; // RGB (fast & compact)
    const raw = Buffer.alloc(rowLen * H, 255);
    for (let y = 0; y < H; y++) raw[y * rowLen] = 0;
    // Draw bold dark bars mimicking "HELLO" text across the center
    const bars = [
        [360, 400, 400, 680], [490, 530, 400, 680], [360, 530, 520, 560],
        [600, 640, 400, 680], [600, 760, 400, 440], [600, 740, 520, 560], [600, 760, 640, 680],
        [830, 870, 400, 680], [830, 990, 640, 680],
        [1060, 1100, 400, 680], [1060, 1220, 640, 680],
        [1290, 1330, 400, 680], [1420, 1460, 400, 680], [1290, 1460, 400, 440], [1290, 1460, 640, 680],
    ];
    for (const [x0, x1, y0, y1] of bars) {
        for (let y = y0; y <= y1; y++) {
            raw.fill(20, y * rowLen + 1 + x0 * 3, y * rowLen + 1 + x1 * 3);
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(W, 0);
    ihdr.writeUInt32BE(H, 4);
    ihdr[8] = 8;
    ihdr[9] = 2; // RGB
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw, { level: 1 })), pngChunk("IEND", Buffer.alloc(0))]);
}

async function readPerfMeasures(page, prefix) {
    return await page.evaluate((p) => {
        return performance.getEntriesByType("measure")
            .filter((m) => !p || m.name.startsWith(p))
            .map((m) => ({ name: m.name, durationMs: Number(m.duration.toFixed(1)) }));
    }, prefix);
}

test.describe("Q5 — Performance benchmarks (FONT_VAULT_PERF=1)", () => {
    test("measures all 8 Q5 performance targets and writes q5-perf-metrics.json", async () => {
        test.setTimeout(120_000);
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "khototi_q5_"));
        const png1080p = path.join(tmpDir, "sample-1920x1080.png");
        fs.writeFileSync(png1080p, make1080pTextPng());

        const session = await launchApp({
            scenario: "dev-local",
            envOverrides: { FONT_VAULT_PERF: "1" },
            screenshotSubdir: "q5",
        });
        const { page, electronApp } = session;
        try {
            const firstPaintMs = session.firstPaintMs;
            const catT0 = Date.now();
            await session.waitForCatalogLoaded(30_000);
            const catalogLoadedMs = Date.now() - catT0 + firstPaintMs;
            const bootMeasures = await readPerfMeasures(page, "boot:");

            // 3. Route switch latency across 6 routes
            const routeTimes = [];
            for (const route of ["home", "recommendations", "packs", "foundries", "about", "browse"]) {
                const t0 = Date.now();
                await page.locator(route === "home" ? "#btn-home" : `.af-nav-link[data-route='${route}']`).click();
                await expect(page.locator(`#page-${route}`)).toBeVisible();
                routeTimes.push({ route, ms: Date.now() - t0 });
            }
            const routeMeasures = await readPerfMeasures(page, "route:switch:");
            const maxRouteSwitchMs = Math.max(...routeMeasures.map((m) => m.durationMs), 0);

            // 4. Open family page latency (Inter, Cairo, Montserrat)
            const familyTimes = [];
            for (const name of ["Inter", "Cairo", "Montserrat"]) {
                await page.locator(".af-nav-link[data-route='browse']").click();
                await page.locator("#af-top-search").fill(name);
                await page.locator("#af-top-search").press("Enter");
                await page.waitForTimeout(200);
                const cards = page.locator("#af-browse-cards .af-font-card");
                const cnt = await cards.count();
                let targetIdx = 0;
                for (let i = 0; i < Math.min(cnt, 8); i++) {
                    const txt = ((await cards.nth(i).locator(".af-fc-name").textContent()) || "").trim().toLowerCase();
                    if (txt === name.toLowerCase()) { targetIdx = i; break; }
                }
                await page.evaluate(() => performance.clearMeasures());
                const t0 = Date.now();
                await cards.nth(targetIdx).click();
                await expect(page.locator("#page-family")).toBeVisible();
                await page.waitForTimeout(250);
                const wallMs = Date.now() - t0;
                const famM = await readPerfMeasures(page, "family:open");
                const gmM = await readPerfMeasures(page, "glyphmap:render");
                familyTimes.push({
                    family: name,
                    wallMs,
                    openMeasureMs: famM.at(-1)?.durationMs ?? null,
                    glyphMapMeasureMs: gmM.at(-1)?.durationMs ?? null,
                });
            }
            await page.locator(".af-nav-link[data-route='browse']").click();
            await page.locator("#af-top-search-clear").click();
            await page.waitForTimeout(200);

            // 6. Browse scroll across 5 pages — track max longtask > 200ms
            await page.evaluate(() => {
                window.__q5ScrollLongTasks = [];
                try {
                    const obs = new PerformanceObserver((list) => {
                        for (const e of list.getEntries()) {
                            window.__q5ScrollLongTasks.push(Number(e.duration.toFixed(1)));
                        }
                    });
                    obs.observe({ type: "longtask", buffered: false });
                    window.__q5ScrollObs = obs;
                } catch {}
            });
            for (let p = 1; p <= 5; p++) {
                await page.evaluate(() => {
                    const sc = document.querySelector(".af-browse-main");
                    if (sc) {
                        sc.scrollTop = sc.scrollHeight * 0.4;
                        sc.scrollTop = sc.scrollHeight * 0.9;
                    }
                });
                await page.waitForTimeout(220);
                if (p < 5) {
                    const nextBtn = page.locator("#af-pagination button", { hasText: String(p + 1) }).first();
                    if (await nextBtn.isVisible().catch(() => false)) {
                        await nextBtn.click();
                        await page.waitForTimeout(220);
                    }
                }
            }
            const scrollLongTasks = await page.evaluate(() => {
                window.__q5ScrollObs?.disconnect();
                return window.__q5ScrollLongTasks || [];
            });
            const scrollMaxLongTaskMs = scrollLongTasks.length ? Math.max(...scrollLongTasks) : 0;

            // 7. Image identify latency on 1080p image
            await page.locator(".af-nav-link[data-route='recommendations']").click();
            await page.evaluate(() => performance.clearMeasures());
            const idT0 = Date.now();
            await page.locator("#af-ident-file").setInputFiles(png1080p);
            await expect(page.locator("#af-ident-status")).toContainText(/Top\s+\d+\s+matches/i, { timeout: 10_000 });
            const identifyWallMs = Date.now() - idT0;
            const idMeasures = await readPerfMeasures(page, "identify:run");
            const identifyMeasureMs = idMeasures.at(-1)?.durationMs ?? identifyWallMs;

            // 8. High-churn memory soak (100 route/paging transitions)
            const readMem = async () => {
                const mainRssMb = await electronApp.evaluate(() => Number((process.memoryUsage().rss / 1048576).toFixed(1)));
                const rendererHeapMb = await page.evaluate(() => Number(((performance.memory?.usedJSHeapSize || 0) / 1048576).toFixed(1)));
                return { mainRssMb, rendererHeapMb };
            };
            const memBefore = await readMem();
            const routes = ["browse", "home", "packs", "foundries", "about"];
            for (let i = 0; i < 100; i++) {
                const r = routes[i % routes.length];
                await page.evaluate((rt) => {
                    const el = rt === "home" ? document.getElementById("btn-home") : document.querySelector(`.af-nav-link[data-route='${rt}']`);
                    el?.click();
                }, r);
                if (i % 10 === 9) await page.waitForTimeout(30);
            }
            await page.waitForTimeout(500);
            const memAfter = await readMem();
            const rssGrowthMb = Number((memAfter.mainRssMb - memBefore.mainRssMb).toFixed(1));
            const heapGrowthMb = Number((memAfter.rendererHeapMb - memBefore.rendererHeapMb).toFixed(1));

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q5-signals.json") });
            const metrics = {
                generatedAt: new Date().toISOString(),
                firstPaintMs,
                catalogLoadedMs,
                bootMeasures,
                routeTimes,
                maxRouteSwitchMs,
                familyTimes,
                scrollLongTasks,
                scrollMaxLongTaskMs,
                identifyWallMs,
                identifyMeasureMs,
                memBefore,
                memAfter,
                rssGrowthMb,
                heapGrowthMb,
                heartbeatGapsOver1s: summary.counts.heartbeatGapsOver1s,
                pageErrors: summary.counts.pageErrors,
            };
            fs.mkdirSync(REPORT_DIR, { recursive: true });
            fs.writeFileSync(METRICS_FILE, JSON.stringify(metrics, null, 2), "utf8");
            console.log("Q5_METRICS:", JSON.stringify(metrics));

            // Soft sanity assertions for hard failures only — full target table reported in Q4_Q5_REPORT.md
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
            expect(rssGrowthMb).toBeLessThan(150);
            expect(heapGrowthMb).toBeLessThan(150);
        } finally {
            await session.close().catch(() => {});
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
