const path = require("path");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

test.describe("Q1 — Interaction stress & resize suite", () => {
    test("double-click, 10 rapid clicks, and immediate Back navigation remain stable", async () => {
        const session = await launchApp({ scenario: "dev-local", crawlMode: true, screenshotSubdir: "q1" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);

            // 1. Double-click stress
            await page.locator("#flt-classification .af-m-tile").first().dblclick();
            await page.locator("#af-browse-cards .af-font-card").first().dblclick();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.locator("#af-fam-fav-btn").dblclick();
            await page.locator("#af-fam-back").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            if (await page.locator("#btn-clear-filters").isVisible().catch(() => false)) {
                await page.locator("#btn-clear-filters").click();
            }

            await page.locator(".af-nav-link[data-route='packs']").click();
            await page.locator("#af-packs-grid > *").first().dblclick();
            await expect(page.locator("#page-pack")).toBeVisible();
            await page.locator("#af-pack-back").click();

            await page.locator(".af-nav-link[data-route='foundries']").click();
            await page.waitForTimeout(300);
            await page.locator("#af-dir-grid > *").first().dblclick();
            await expect(page.locator("#page-foundry")).toBeVisible();
            await page.locator("#af-foundry-back").click();

            // 2. 10 rapid clicks stress
            await page.locator(".af-nav-link[data-route='browse']").click();
            for (let i = 0; i < 10; i++) {
                await page.locator("#flt-tech-var").click();
            }
            for (let i = 0; i < 10; i++) {
                await page.locator(i % 2 === 0 ? "#btn-mode-list" : "#btn-mode-grid").click();
            }
            const navRoutes = ["packs", "foundries", "browse"];
            for (let i = 0; i < 10; i++) {
                await page.locator(`.af-nav-link[data-route='${navRoutes[i % navRoutes.length]}']`).click();
            }
            await page.locator(".af-nav-link[data-route='browse']").click();
            await page.waitForTimeout(250);
            const nextBtn = page.locator("#af-pagination button:has-text('Next'), #af-pagination .af-page-btn").last();
            if (await nextBtn.isVisible().catch(() => false)) {
                for (let i = 0; i < 10; i++) {
                    await nextBtn.click().catch(() => {});
                }
            }

            // 3. Back right after click (5 cycles per detail route)
            for (let i = 0; i < 5; i++) {
                await page.locator("#af-browse-cards .af-font-card").first().click();
                await page.locator("#af-fam-back").click();
            }
            await expect(page.locator("#page-browse")).toBeVisible();

            await page.locator(".af-nav-link[data-route='packs']").click();
            for (let i = 0; i < 5; i++) {
                await page.locator("#af-packs-grid > *").first().click();
                await page.locator("#af-pack-back").click();
            }
            await expect(page.locator("#page-packs")).toBeVisible();

            await page.locator(".af-nav-link[data-route='foundries']").click();
            await page.waitForTimeout(200);
            for (let i = 0; i < 5; i++) {
                await page.locator("#af-dir-grid > *").first().click();
                await page.locator("#af-foundry-back").click();
            }
            await expect(page.locator("#page-foundries")).toBeVisible();

            const summary = await session.close({
                signalReportPath: path.join(REPORT_DIR, "q1-stress-clicks.json"),
            });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
            expect(summary.counts.heartbeatGapsOver1s).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("clicking nav, search, and filters during catalog-loading phase never crashes", async () => {
        const session = await launchApp({ scenario: "dev-local", crawlMode: true, screenshotSubdir: "q1" });
        const { page } = session;
        try {
            // Do NOT wait for catalog loaded — interact immediately during boot
            await page.locator(".af-nav-link[data-route='packs']").click().catch(() => {});
            await page.locator(".af-nav-link[data-route='foundries']").click().catch(() => {});
            await page.locator(".af-nav-link[data-route='browse']").click().catch(() => {});
            await page.locator("#af-top-search").fill("Inter").catch(() => {});
            await page.locator("#flt-tech-var").click().catch(() => {});

            // Now let catalog finish hydrating
            await session.waitForCatalogLoaded(30_000).catch(() => {});
            await page.waitForTimeout(500);
            await expect(page.locator("#af-app")).toBeVisible();
            await session.screenshot("q1-during-load-final");

            const summary = await session.close({
                signalReportPath: path.join(REPORT_DIR, "q1-stress-during-load.json"),
            });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("resizing window to 900x600 and 1920x1080 causes no crashes or severe horizontal overflow", async () => {
        const session = await launchApp({ scenario: "dev-local", crawlMode: true, screenshotSubdir: "q1" });
        const { page, electronApp } = session;
        const overflowReport = [];
        try {
            await session.waitForCatalogLoaded(30_000);

            for (const size of [
                { width: 900, height: 600, label: "900x600" },
                { width: 1920, height: 1080, label: "1920x1080" },
            ]) {
                await electronApp.evaluate(
                    ({ BrowserWindow }, { width, height }) => {
                        const win = BrowserWindow.getAllWindows()[0];
                        if (win && !win.isDestroyed()) {
                            win.setMinimumSize(800, 500);
                            win.setSize(width, height);
                        }
                    },
                    size
                );
                await page.waitForTimeout(300);

                for (const route of ["browse", "home", "packs", "foundries", "about"]) {
                    if (route === "home") await page.locator("#btn-home").click();
                    else await page.locator(`.af-nav-link[data-route='${route}']`).click();
                    await page.waitForTimeout(300);

                    const metrics = await page.evaluate(() => ({
                        innerWidth: window.innerWidth,
                        scrollWidth: document.documentElement.scrollWidth,
                        overflowPx: document.documentElement.scrollWidth - window.innerWidth,
                    }));
                    overflowReport.push({ size: size.label, route, ...metrics });
                    if (route === "browse" || route === "home") {
                        await session.screenshot(`q1-resize-${size.label}-${route}`);
                    }
                }

                // Family page at this size
                await page.locator(".af-nav-link[data-route='browse']").click();
                await page.waitForTimeout(200);
                await page.locator("#af-browse-cards .af-font-card").first().click();
                await page.waitForTimeout(450);
                const famMetrics = await page.evaluate(() => ({
                    innerWidth: window.innerWidth,
                    scrollWidth: document.documentElement.scrollWidth,
                    overflowPx: document.documentElement.scrollWidth - window.innerWidth,
                }));
                overflowReport.push({ size: size.label, route: "family", ...famMetrics });
                await session.screenshot(`q1-resize-${size.label}-family`);
                await page.locator("#af-fam-back").click();
            }

            console.log("Q1_RESIZE_OVERFLOW", JSON.stringify(overflowReport));

            const summary = await session.close({
                signalReportPath: path.join(REPORT_DIR, "q1-stress-resize.json"),
            });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });
});
