const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");
const { GEN_DIR } = require("../fixtures/build-fixtures");

const REPO_ROOT = path.resolve(__dirname, "../..");
const SNAP_DIR = path.join(REPO_ROOT, "vault_snapshots");
const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

function safeRm(dir) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

function linkOrCopy(src, dst) {
    try {
        fs.linkSync(src, dst);
    } catch {
        fs.copyFileSync(src, dst);
    }
}

test.describe("Q4 — Robustness & edge-case suite", () => {
    test("offline start has zero mainStderr (Q-02) and throttled/404 mock R2 server resolves cleanly", async () => {
        // 1. Offline start
        const sOff = await launchApp({ scenario: "offline", screenshotSubdir: "q4" });
        try {
            await sOff.page.waitForTimeout(2_000);
            const syncRes = await sOff.page.evaluate(() => window.fontVault.v8SyncSnapshots());
            expect(syncRes?.ok).toBe(false);
            const summary = await sOff.close({ signalReportPath: path.join(REPORT_DIR, "q4-offline.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
            expect(summary.counts.mainStderr).toBe(0);
        } finally {
            await sOff.close().catch(() => {});
        }

        // 2. Throttled manifest (500ms) + 404 catalog_master.json.gz mock R2 server
        const popPath = path.join(SNAP_DIR, "popularity_and_packs.json.gz");
        const popBuf = fs.existsSync(popPath) ? fs.readFileSync(popPath) : Buffer.from("{}");
        const server = http.createServer((req, res) => {
            if (req.url?.includes("manifest.json")) {
                setTimeout(() => {
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ version: 8, snapshotId: "mock-q4", files: {} }));
                }, 500);
            } else if (req.url?.includes("popularity_and_packs.json.gz")) {
                res.writeHead(200, { "Content-Type": "application/gzip" });
                res.end(popBuf);
            } else {
                res.writeHead(404, { "Content-Type": "text/plain" });
                res.end("Not Found");
            }
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = server.address().port;

        const sMock = await launchApp({
            scenario: "offline",
            envOverrides: {
                FONT_VAULT_DISABLE_LOCAL_SNAPSHOTS: "1",
                FONT_VAULT_SNAPSHOT_URL: `http://127.0.0.1:${port}`,
            },
            screenshotSubdir: "q4",
        });
        try {
            await sMock.page.waitForTimeout(1_200);
            const r = await sMock.page.evaluate(() => window.fontVault.v8SyncSnapshots());
            expect(r?.ok).toBe(false);
            expect(String(r?.error || "")).toMatch(/404|HTTP|Not Found/i);
            const summary = await sMock.close({ signalReportPath: path.join(REPORT_DIR, "q4-mock-r2-404.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
            expect(summary.counts.mainStderr).toBe(0);
        } finally {
            await sMock.close().catch(() => {});
            server.close();
        }
    });

    test("2,000-font folder import, Arabic/emoji/200+ char paths, and mid-import close/relaunch remain intact", async () => {
        test.setTimeout(120_000);
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "khototi_q4_bulk_"));
        const robotoSrc = path.join(GEN_DIR, "ofl-local", "Roboto-Regular.ttf");
        const cairoSrc = path.join(GEN_DIR, "ofl-local", "Cairo-VF.ttf");

        // Build 2,000-font folder across 20 subdirs
        const bulkDir = path.join(tmpRoot, "bulk2000");
        for (let g = 0; g < 20; g++) {
            const sub = path.join(bulkDir, `group_${g}`);
            fs.mkdirSync(sub, { recursive: true });
            for (let i = 0; i < 100; i++) {
                linkOrCopy(robotoSrc, path.join(sub, `Roboto_${g}_${i}.ttf`));
            }
        }

        // Arabic, emoji, and 200+ char nested paths
        const arDir = path.join(tmpRoot, "خطوط تجريبية");
        const emojiDir = path.join(tmpRoot, "Font Pack ✨ Spaces");
        const longSub = path.join(tmpRoot, "a".repeat(55), "b".repeat(55), "c".repeat(55), "d".repeat(40));
        for (const d of [arDir, emojiDir, longSub]) {
            fs.mkdirSync(d, { recursive: true });
            fs.copyFileSync(cairoSrc, path.join(d, "Cairo-VF.ttf"));
        }

        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q4" });
        try {
            await session.waitForCatalogLoaded(30_000);
            const t0 = Date.now();
            const bulkRes = await session.page.evaluate((p) => window.fontVault.importLocalPaths([p]), bulkDir);
            const bulkMs = Date.now() - t0;
            console.log("Q4_BULK_2000_IMPORT:", JSON.stringify({ ok: bulkRes?.ok, totalFiles: bulkRes?.totalFiles, importedFamilies: bulkRes?.importedFamilies, bulkMs }));
            expect(bulkRes?.ok).toBe(true);

            const specialRes = await session.page.evaluate((ps) => window.fontVault.importLocalPaths(ps), [arDir, emojiDir, longSub]);
            expect(specialRes?.ok).toBe(true);

            await session.page.locator(".af-nav-link[data-route='about']").click();
            await expect(session.page.locator("#af-vault-cards")).toContainText(/Cairo/i, { timeout: 15_000 });
            await expect(session.page.locator("#af-vault-cards")).toContainText(/Roboto/i, { timeout: 15_000 });

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q4-bulk-special-paths.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }

        // Mid-import close & relaunch must not corrupt vault_db.json
        const sCrash = await launchApp({ scenario: "dev-local", keepProfileOnClose: true, screenshotSubdir: "q4" });
        const profileDir = sCrash.profileDir;
        try {
            await sCrash.waitForCatalogLoaded(30_000);
            sCrash.page.evaluate((p) => window.fontVault.importLocalPaths([p]), bulkDir).catch(() => {});
            await sCrash.page.waitForTimeout(150);
            await sCrash.close();
        } finally {
            await sCrash.close().catch(() => {});
        }

        const dbFile = path.join(profileDir, "AppData", "Roaming", "AdobeFontVault", "vault_db.json");
        if (fs.existsSync(dbFile)) {
            const parsed = JSON.parse(fs.readFileSync(dbFile, "utf8"));
            expect(parsed && typeof parsed === "object").toBe(true);
        }

        const sRelaunch = await launchApp({ scenario: "returning-user", profileDir, screenshotSubdir: "q4" });
        try {
            await sRelaunch.waitForCatalogLoaded(30_000);
            const summary = await sRelaunch.close({ signalReportPath: path.join(REPORT_DIR, "q4-mid-import-relaunch.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await sRelaunch.close().catch(() => {});
            safeRm(profileDir);
            safeRm(tmpRoot);
        }
    });

    test("RTL text in every input and 900x600 / 4K (3840x2160) viewports remain clean", async () => {
        const rtlSample = "تجربة الخط العربي ١٢٣";
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q4" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);

            // Browse search & sample input
            await page.locator("#af-top-search").fill(rtlSample);
            expect(await page.locator("#af-top-search").inputValue()).toBe(rtlSample);
            await page.locator("#af-top-search-clear").click();

            await page.locator("#af-sample-input").fill(rtlSample);
            expect(await page.locator("#af-sample-input").inputValue()).toBe(rtlSample);

            // Home hero input
            await page.locator("#btn-home").click();
            await page.locator("#af-hero-input").fill(rtlSample);
            expect(await page.locator("#af-hero-input").inputValue()).toBe(rtlSample);

            // Pack detail sample input
            await page.locator(".af-nav-link[data-route='packs']").click();
            await page.locator("#af-packs-grid .af-pack-card").first().click();
            await page.locator("#pk-sample-input").fill(rtlSample);
            expect(await page.locator("#pk-sample-input").inputValue()).toBe(rtlSample);

            // Foundry detail sample input
            await page.locator(".af-nav-link[data-route='foundries']").click();
            await page.waitForTimeout(250);
            await page.locator("#af-dir-grid .af-dir-card").first().click();
            await page.locator("#fn-sample-input").fill(rtlSample);
            expect(await page.locator("#fn-sample-input").inputValue()).toBe(rtlSample);

            // Family editable tester preview
            await page.locator(".af-nav-link[data-route='browse']").click();
            await page.locator("#af-browse-cards .af-font-card").first().click();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.locator("#af-tester-preview").evaluate((el, txt) => {
                el.textContent = txt;
                el.dispatchEvent(new Event("input", { bubbles: true }));
            }, rtlSample);
            expect((await page.locator("#af-tester-preview").textContent())?.trim()).toBe(rtlSample);

            // 900x600 and 4K (3840x2160) overflow checks across routes
            const overflowReport = [];
            for (const vp of [{ width: 900, height: 600 }, { width: 3840, height: 2160 }]) {
                await page.setViewportSize(vp);
                for (const route of ["browse", "home", "packs", "foundries", "about"]) {
                    await page.locator(route === "home" ? "#btn-home" : `.af-nav-link[data-route='${route}']`).click();
                    await page.waitForTimeout(180);
                    const metrics = await page.evaluate(() => ({
                        innerWidth: window.innerWidth,
                        scrollWidth: document.documentElement.scrollWidth,
                    }));
                    const overflowPx = metrics.scrollWidth - metrics.innerWidth;
                    overflowReport.push({ size: `${vp.width}x${vp.height}`, route, ...metrics, overflowPx });
                    expect(overflowPx, `Overflow at ${vp.width}x${vp.height} on ${route}`).toBeLessThanOrEqual(2);
                }
                await page.locator(".af-nav-link[data-route='browse']").click();
                await page.locator("#af-browse-cards .af-font-card").first().click();
                await page.waitForTimeout(180);
                const famMetrics = await page.evaluate(() => ({
                    innerWidth: window.innerWidth,
                    scrollWidth: document.documentElement.scrollWidth,
                }));
                const famOverflow = famMetrics.scrollWidth - famMetrics.innerWidth;
                overflowReport.push({ size: `${vp.width}x${vp.height}`, route: "family", ...famMetrics, overflowPx: famOverflow });
                expect(famOverflow, `Overflow at ${vp.width}x${vp.height} on family`).toBeLessThanOrEqual(2);
            }
            console.log("Q4_VIEWPORT_OVERFLOW:", JSON.stringify(overflowReport));

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q4-rtl-viewports.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });
});
