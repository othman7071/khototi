const fs = require("fs");
const path = require("path");
const { test, expect } = require("@playwright/test");
const { launchApp, createProfileDir } = require("../helpers/electronApp");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

test.describe("Q0 — Profile isolation & launch scenarios", () => {
    test("dev-local profile strictly isolates userData, vault dirs, fake system fonts, and disables Telegram", async () => {
        const app = await launchApp({ scenario: "dev-local", screenshotSubdir: "q0" });
        try {
            const profileRoot = path.resolve(app.profileDir).toLowerCase();

            // 1. Verify Electron userData lives inside the test profile
            const userDataPath = await app.electronApp.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
            expect(path.resolve(userDataPath).toLowerCase().startsWith(profileRoot)).toBe(true);

            // 2. Verify main-process paths.js redirects all vault, sync, and system font dirs
            const state = await app.page.evaluate(() => window.fontVault.getState());
            expect(state.ok).toBe(true);
            expect(path.resolve(state.vaultDataDir).toLowerCase().startsWith(profileRoot)).toBe(true);
            expect(path.resolve(state.masterFavoritesPath).toLowerCase().startsWith(profileRoot)).toBe(true);
            expect(state.families.length).toBe(0);

            // 3. Verify Telegram is disabled and refuses network calls
            const tgStatus = await app.page.evaluate(() => window.fontVault.tgGetStatus());
            expect(tgStatus.disabled).toBe(true);
            expect(tgStatus.connected).toBe(false);
            const tgLoginAttempt = await app.page.evaluate(() => window.fontVault.tgStartLogin({ apiId: "12345" }));
            expect(tgLoginAttempt.ok).toBe(false);
            expect(tgLoginAttempt.disabled).toBe(true);

            // 4. Verify Adobe Common Fonts grant is sandboxed (no UAC prompt) and writes only inside test profile
            const grantRes = await app.page.evaluate(() => window.fontVault.grantCommonFontsAccess());
            expect(grantRes.ok).toBe(true);
            expect(grantRes.sandboxed).toBe(true);
            const fakeAdobeDir = path.join(app.profileDir, "fake-system-fonts", "AdobeCommonFonts");
            expect(fs.existsSync(fakeAdobeDir)).toBe(true);

            // 5. Verify full local snapshot loads in dev-local
            const loadMs = await app.waitForCatalogLoaded(30_000);
            expect(loadMs).toBeLessThan(30_000);
            const countText = await app.page.locator("#af-results-count").textContent();
            expect(countText).toMatch(/\d{2},\d{3}|\d{5}/);

            const summary = await app.close({
                signalReportPath: path.join(REPORT_DIR, "q0-isolation-dev-local.json"),
            });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
            expect(summary.memorySamples.length).toBeGreaterThanOrEqual(2);
        } finally {
            await app.close().catch(() => {});
        }
    });

    test("offline scenario starts cleanly without crashing when local snapshots and R2 are unavailable", async () => {
        const app = await launchApp({ scenario: "offline", screenshotSubdir: "q0" });
        try {
            // Give boot sequence a few seconds to attempt & fail R2 sync gracefully
            await app.page.waitForTimeout(3000);

            // Shell and top navigation must still be mounted and responsive
            await expect(app.page.locator("#af-app")).toBeVisible();
            await expect(app.page.locator(".af-nav-link[data-route='about']")).toBeVisible();
            await app.page.locator(".af-nav-link[data-route='about']").click();
            await expect(app.page.locator("#page-about")).toBeVisible();

            await app.screenshot("q0-scenario-offline");

            const summary = await app.close({
                signalReportPath: path.join(REPORT_DIR, "q0-scenario-offline.json"),
            });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await app.close().catch(() => {});
        }
    });

    test("returning-user scenario preserves isolated profile state across relaunch", async () => {
        const sharedProfile = createProfileDir("returning-user");
        try {
            // First launch: toggle Dark Mode and verify it persists in localStorage + config
            const first = await launchApp({
                scenario: "dev-local",
                profileDir: sharedProfile,
                keepProfileOnClose: true,
                screenshotSubdir: "q0",
            });
            await first.waitForCatalogLoaded(30_000);
            await first.page.locator("#af-account-btn").click();
            await first.page.locator("#dd-toggle-theme").click();
            const themeAfterToggle = await first.page.evaluate(() => document.documentElement.dataset.theme);
            expect(themeAfterToggle).toBe("dark");
            await first.close({
                signalReportPath: path.join(REPORT_DIR, "q0-returning-launch1.json"),
            });

            // Second launch: re-open the same profile and verify dark theme persisted
            const second = await launchApp({
                scenario: "returning-user",
                profileDir: sharedProfile,
                keepProfileOnClose: true,
                screenshotSubdir: "q0",
            });
            await second.waitForCatalogLoaded(30_000);
            const themeOnRelaunch = await second.page.evaluate(() => document.documentElement.dataset.theme);
            expect(themeOnRelaunch).toBe("dark");
            const summary = await second.close({
                signalReportPath: path.join(REPORT_DIR, "q0-returning-launch2.json"),
            });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            try {
                fs.rmSync(sharedProfile, { recursive: true, force: true });
            } catch {}
        }
    });

    test("corrupt-cache scenario handles truncated snapshot_cache/catalog_master.json.gz without crashing renderer", async () => {
        const app = await launchApp({ scenario: "corrupt-cache", screenshotSubdir: "q0" });
        try {
            await app.page.waitForTimeout(3000);
            await expect(app.page.locator("#af-app")).toBeVisible();
            await app.screenshot("q0-scenario-corrupt-cache");

            const summary = await app.close({
                signalReportPath: path.join(REPORT_DIR, "q0-scenario-corrupt-cache.json"),
            });
            expect(summary.counts.renderProcessGone).toBe(0);
            expect(summary.counts.pageErrors).toBe(0);
            // Q-01 verified: corrupt gzip/manifest must never throw in snapshot loaders
            expect(
                summary.mainStderr.filter((e) =>
                    /gunzip|invalid block type|v8:get-discover|v8:get-catalog/i.test(e.text || "")
                )
            ).toEqual([]);
        } finally {
            await app.close().catch(() => {});
        }
    });
});
