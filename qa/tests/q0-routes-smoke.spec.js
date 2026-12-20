const path = require("path");
const fs = require("fs");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

test.describe("Q0 — Route smoke suite (dev-local)", () => {
    let app;
    const routeTimings = {};
    const screenshots = {};

    test.beforeAll(async () => {
        app = await launchApp({ scenario: "dev-local", screenshotSubdir: "q0" });
        const catalogLoadMs = await app.waitForCatalogLoaded(30_000);
        routeTimings.firstPaintMs = app.firstPaintMs;
        routeTimings.catalogLoadMs = catalogLoadMs;
    });

    test.afterAll(async () => {
        if (!app) return;
        const summary = await app.close({
            signalReportPath: path.join(REPORT_DIR, "q0-routes-smoke.json"),
        });
        const metaPath = path.join(REPORT_DIR, "q0-routes-summary.json");
        fs.mkdirSync(path.dirname(metaPath), { recursive: true });
        fs.writeFileSync(
            metaPath,
            JSON.stringify({ routeTimings, screenshots, signalCounts: summary.counts, memorySamples: summary.memorySamples }, null, 2),
            "utf8"
        );
    });

    test("Browse route (Grid & List views) renders catalog cards and posters", async () => {
        const { page } = app;
        await expect(page.locator("#page-browse")).toBeVisible();
        await page.waitForTimeout(1500);

        const cardCount = await page.locator("#af-browse-cards .af-font-card").count();
        expect(cardCount).toBeGreaterThan(0);

        const resultsText = await page.locator("#af-results-count").textContent();
        expect(resultsText).toMatch(/\d+/);
        screenshots.browseGrid = await app.screenshot("01-browse-grid");

        // Switch to List view and verify render
        const t0 = Date.now();
        await page.locator("#btn-mode-list").click();
        await page.waitForTimeout(900);
        routeTimings.browseListSwitchMs = Date.now() - t0;
        await expect(page.locator("#btn-mode-list")).toHaveClass(/active/);
        screenshots.browseList = await app.screenshot("02-browse-list");

        // Restore Grid view
        await page.locator("#btn-mode-grid").click();
        await page.waitForTimeout(400);
    });

    test("Home / Discover route renders bento hero and shelves", async () => {
        const { page } = app;
        const t0 = Date.now();
        await page.locator("#btn-home").click();
        await expect(page.locator("#page-home")).toBeVisible();
        await page.waitForTimeout(600);
        routeTimings.homeSwitchMs = Date.now() - t0;

        await expect(page.locator("#af-hero-input")).toBeVisible();
        const shelvesCount = await page.locator("#af-home-shelves > *").count();
        expect(shelvesCount).toBeGreaterThan(0);
        screenshots.home = await app.screenshot("03-home-discover");
    });

    test("Recommendations (Image Identifier) route renders drop zone and controls", async () => {
        const { page } = app;
        const t0 = Date.now();
        await page.locator(".af-nav-link[data-route='recommendations']").click();
        await expect(page.locator("#page-recommendations")).toBeVisible();
        routeTimings.recommendationsSwitchMs = Date.now() - t0;

        await expect(page.locator("#af-drop-zone")).toBeVisible();
        await expect(page.locator("#af-ident-pick-btn")).toBeVisible();
        screenshots.recommendations = await app.screenshot("04-recommendations");
    });

    test("Font Packs route and Pack Detail page render curated packs", async () => {
        const { page } = app;
        const t0 = Date.now();
        await page.locator(".af-nav-link[data-route='packs']").click();
        await expect(page.locator("#page-packs")).toBeVisible();
        await page.waitForTimeout(600);
        routeTimings.packsSwitchMs = Date.now() - t0;

        const packCards = page.locator("#af-packs-grid > *");
        expect(await packCards.count()).toBeGreaterThan(0);
        screenshots.packs = await app.screenshot("05-packs");

        // Open first pack detail page
        const t1 = Date.now();
        await packCards.first().click();
        await expect(page.locator("#page-pack")).toBeVisible();
        await page.waitForTimeout(600);
        routeTimings.packDetailMs = Date.now() - t1;

        await expect(page.locator("#af-pack-title")).not.toBeEmpty();
        expect(await page.locator("#af-pack-fonts-list > *").count()).toBeGreaterThan(0);
        screenshots.packDetail = await app.screenshot("06-pack-detail");

        // Navigate back to packs
        await page.locator("#af-pack-back").click();
        await expect(page.locator("#page-packs")).toBeVisible();
    });

    test("Foundries route and Foundry Detail page render spotlight and directory", async () => {
        const { page } = app;
        const t0 = Date.now();
        await page.locator(".af-nav-link[data-route='foundries']").click();
        await expect(page.locator("#page-foundries")).toBeVisible();
        await page.waitForTimeout(900);
        routeTimings.foundriesSwitchMs = Date.now() - t0;

        const dirItems = page.locator("#af-dir-grid > *");
        expect(await dirItems.count()).toBeGreaterThan(0);
        screenshots.foundries = await app.screenshot("07-foundries");

        // Open first foundry detail page
        const t1 = Date.now();
        await dirItems.first().click();
        await expect(page.locator("#page-foundry")).toBeVisible();
        await page.waitForTimeout(700);
        routeTimings.foundryDetailMs = Date.now() - t1;

        await expect(page.locator("#af-foundry-title")).not.toBeEmpty();
        screenshots.foundryDetail = await app.screenshot("08-foundry-detail");

        await page.locator("#af-foundry-back").click();
        await expect(page.locator("#page-foundries")).toBeVisible();
    });

    test("Vault (about) route renders local vault actions bar", async () => {
        const { page } = app;
        const t0 = Date.now();
        await page.locator(".af-nav-link[data-route='about']").click();
        await expect(page.locator("#page-about")).toBeVisible();
        routeTimings.vaultSwitchMs = Date.now() - t0;

        await expect(page.locator("#vault-btn-import-file")).toBeVisible();
        await expect(page.locator("#vault-btn-import-folder")).toBeVisible();
        screenshots.vault = await app.screenshot("09-vault");
    });

    test("Family page opens from Browse card and renders all sections", async () => {
        const { page } = app;
        await page.locator(".af-nav-link[data-route='browse']").click();
        await expect(page.locator("#page-browse")).toBeVisible();
        await page.waitForTimeout(400);

        const firstCard = page.locator("#af-browse-cards .af-font-card").first();
        const t0 = Date.now();
        await firstCard.click();
        await expect(page.locator("#page-family")).toBeVisible();
        await page.waitForTimeout(1500);
        routeTimings.familyOpenMs = Date.now() - t0;

        await expect(page.locator("#af-fam-title")).not.toBeEmpty();
        await expect(page.locator("#af-fam-download-btn")).toBeVisible();
        await expect(page.locator("#af-fam-activate-btn")).toBeDisabled();
        expect(await page.locator("#af-fam-tabs .af-fam-tab").count()).toBe(7);
        screenshots.family = await app.screenshot("10-family-page");

        // Back button returns to Browse
        await page.locator("#af-fam-back").click();
        await expect(page.locator("#page-browse")).toBeVisible();
    });

    test("Account dropdown and Settings modal open and close cleanly", async () => {
        const { page } = app;
        // Account dropdown
        await page.locator("#af-account-btn").click();
        await expect(page.locator("#af-account-menu")).toBeVisible();
        screenshots.accountMenu = await app.screenshot("11-account-dropdown");
        await page.locator("#af-account-btn").click();
        await expect(page.locator("#af-account-menu")).toBeHidden();

        // Settings modal
        await page.locator("#af-settings-btn").click();
        await expect(page.locator("#af-settings-modal")).toBeVisible();
        screenshots.settingsModal = await app.screenshot("12-settings-modal");
        await page.locator("#af-settings-close").click();
        await expect(page.locator("#af-settings-modal")).toBeHidden();

        // Verify no crashes or unhandled page errors accumulated across the whole route tour
        expect(app.signals.pageErrors.length).toBe(0);
        expect(app.signals.renderProcessGone.length).toBe(0);
    });
});
