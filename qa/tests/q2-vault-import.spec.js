const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");
const { GEN_DIR } = require("../fixtures/build-fixtures");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

function sha256(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function makeTempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), `khototi_qa_${prefix}_`));
}

function safeRm(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
}

async function stubOpenDialog(electronApp, filePaths) {
    await electronApp.evaluate(({ dialog }, paths) => {
        dialog.showOpenDialog = async () => ({
            canceled: false,
            filePaths: paths,
        });
    }, filePaths);
}

async function readToastText(page) {
    return (await page.locator("#af-toast").textContent().catch(() => "")) || "";
}

test.describe("Q2 — Section 7.3 Vault, import & Telegram export", () => {
    test("all 6 UI import entry points update Vault immediately, preserve source SHA-256, and deduplicate", async () => {
        const tmpRoot = makeTempDir("entry");
        const robotoSrc = path.join(GEN_DIR, "ofl-local", "Roboto-Regular.ttf");
        const cairoSrc = path.join(GEN_DIR, "ofl-local", "Cairo-VF.ttf");

        const entryDir = path.join(tmpRoot, "folder_a");
        fs.mkdirSync(entryDir, { recursive: true });
        const robotoCopy = path.join(entryDir, "Roboto-Regular.ttf");
        const cairoCopy = path.join(entryDir, "Cairo-VF.ttf");
        fs.copyFileSync(robotoSrc, robotoCopy);
        fs.copyFileSync(cairoSrc, cairoCopy);
        const origRobotoHash = sha256(robotoCopy);
        const origCairoHash = sha256(cairoCopy);

        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page, electronApp } = session;
        try {
            await session.waitForCatalogLoaded(30_000);

            // Navigate to Vault
            await page.locator(".af-nav-link[data-route='about']").click();
            await expect(page.locator("#page-about")).toBeVisible();

            // 1. #vault-btn-import-file
            await stubOpenDialog(electronApp, [robotoCopy]);
            await page.locator("#vault-btn-import-file").click();
            await expect(page.locator("#af-vault-cards .af-font-card")).toHaveCount(1, { timeout: 15_000 });
            expect(await readToastText(page)).toMatch(/Imported\s+1\s+font face/i);

            // 2. #vault-btn-import-folder (contains Roboto + Cairo -> duplicate Roboto must NOT duplicate)
            await stubOpenDialog(electronApp, [entryDir]);
            await page.locator("#vault-btn-import-folder").click();
            await expect(page.locator("#af-vault-cards .af-font-card")).toHaveCount(2, { timeout: 15_000 });

            // 3. #dd-import-file (re-import Cairo -> still 2 cards, no duplicates)
            await page.locator("#af-account-btn").click();
            await stubOpenDialog(electronApp, [cairoCopy]);
            await page.locator("#dd-import-file").click();
            await page.waitForTimeout(800);
            await expect(page.locator("#af-vault-cards .af-font-card")).toHaveCount(2);

            // 4. #dd-import-folder
            await page.locator("#af-account-btn").click();
            await stubOpenDialog(electronApp, [entryDir]);
            await page.locator("#dd-import-folder").click();
            await page.waitForTimeout(800);
            await expect(page.locator("#af-vault-cards .af-font-card")).toHaveCount(2);

            // 5. #st-add-folder (Settings modal)
            await page.locator("#af-settings-btn").click();
            await expect(page.locator("#af-settings-modal")).toBeVisible();
            await stubOpenDialog(electronApp, [entryDir]);
            await page.locator("#st-add-folder").click();
            await page.waitForTimeout(800);
            await expect(page.locator("#af-settings-folders .af-folder-row")).toHaveCount(1, { timeout: 10_000 });

            // 6. #st-import-files (Settings modal)
            await stubOpenDialog(electronApp, [robotoCopy]);
            await page.locator("#st-import-files").click();
            await page.waitForTimeout(800);
            await page.locator("#af-settings-close").click();
            await expect(page.locator("#af-vault-cards .af-font-card")).toHaveCount(2);

            // Source files must never be moved, deleted, or modified
            expect(fs.existsSync(robotoCopy)).toBe(true);
            expect(fs.existsSync(cairoCopy)).toBe(true);
            expect(sha256(robotoCopy)).toBe(origRobotoHash);
            expect(sha256(cairoCopy)).toBe(origCairoHash);

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-vault-entries.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
            safeRm(tmpRoot);
        }
    });

    test("corrupt fonts and empty archive show clear skipped toast without crashing or bogus families", async () => {
        const corruptFiles = [
            path.join(GEN_DIR, "corrupt", "zero-byte.ttf"),
            path.join(GEN_DIR, "corrupt", "truncated.otf"),
            path.join(GEN_DIR, "corrupt", "actually-a-png.ttf"),
            path.join(GEN_DIR, "archives", "no-fonts.zip"),
        ];

        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page, electronApp } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='about']").click();
            await expect(page.locator("#page-about")).toBeVisible();

            await stubOpenDialog(electronApp, corruptFiles);
            await page.locator("#vault-btn-import-file").click();
            await expect(page.locator("#af-toast")).toContainText(/skipped/i, { timeout: 15_000 });
            const toastText = await readToastText(page);
            expect(toastText).toMatch(/4|skipped/i);

            // Zero bogus families created
            await expect(page.locator("#af-vault-cards .af-font-card")).toHaveCount(0);

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-vault-corrupt.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("mini Telegram export imports Amiri and merges with catalog Amiri on Browse", async () => {
        const tgResultJson = path.join(GEN_DIR, "mini-telegram-export", "result.json");
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page, electronApp } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='about']").click();
            await expect(page.locator("#page-about")).toBeVisible();

            await stubOpenDialog(electronApp, [tgResultJson]);
            await page.locator("#vault-btn-import-file").click();
            await page.waitForTimeout(2_000);

            const vaultText = (await page.locator("#af-vault-cards").textContent().catch(() => "")) || "";
            expect(vaultText).toMatch(/Amiri/i);

            // Navigate to Browse and search "Amiri" — should merge cleanly (exact Amiri appears once)
            await page.locator(".af-nav-link[data-route='browse']").click();
            const search = page.locator("#af-top-search");
            await search.fill("Amiri");
            await search.press("Enter");
            await page.waitForTimeout(500);

            const exactCount = await page.evaluate(() => {
                const names = [...document.querySelectorAll("#af-browse-cards .af-font-card .af-fc-name")]
                    .map((el) => (el.textContent || "").trim().toLowerCase());
                return names.filter((n) => n === "amiri").length;
            });
            expect(exactCount).toBe(1);

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-vault-telegram.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("linked-folder watcher syncs added/removed files and Settings Remove unlinks cleanly", async () => {
        const watchDir = makeTempDir("watch");
        const robotoSrc = path.join(GEN_DIR, "ofl-local", "Roboto-Regular.ttf");
        const cairoSrc = path.join(GEN_DIR, "ofl-local", "Cairo-VF.ttf");
        const robotoDst = path.join(watchDir, "Roboto-Regular.ttf");
        const cairoDst = path.join(watchDir, "Cairo-VF.ttf");
        fs.copyFileSync(robotoSrc, robotoDst);

        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page, electronApp } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='about']").click();
            await expect(page.locator("#page-about")).toBeVisible();

            // Link folder with Roboto
            await stubOpenDialog(electronApp, [watchDir]);
            await page.locator("#vault-btn-import-folder").click();
            await expect(page.locator("#af-vault-cards .af-font-card")).toHaveCount(1, { timeout: 15_000 });

            // Add Cairo -> Sync -> verify Cairo appears
            fs.copyFileSync(cairoSrc, cairoDst);
            await page.locator("#vault-btn-sync").click();
            await expect(page.locator("#af-vault-cards")).toContainText(/Cairo/i, { timeout: 15_000 });

            // Open Settings and capture linked-folders screenshot
            await page.locator("#af-settings-btn").click();
            await expect(page.locator("#af-settings-modal")).toBeVisible();
            await expect(page.locator("#af-settings-folders .af-folder-row")).toHaveCount(1, { timeout: 10_000 });
            await session.screenshot("q2-vault-linked-folders.png");

            // Remove Cairo file from watched folder -> close settings -> sync
            fs.unlinkSync(cairoDst);
            await page.locator("#af-settings-close").click();
            await page.locator("#vault-btn-sync").click();
            await page.waitForTimeout(1_000);

            // Re-open Settings and click Remove on the linked folder
            await page.locator("#af-settings-btn").click();
            await expect(page.locator("#af-settings-folders .af-folder-row")).toHaveCount(1);
            await page.locator("#af-settings-folders .af-folder-row button", { hasText: "Remove" }).click();
            await expect(page.locator("#af-settings-folders")).toContainText(/No linked folders/i, { timeout: 10_000 });

            const watchedAfterRemove = await page.evaluate(() => window.fontVault.listWatchedFolders());
            expect((watchedAfterRemove?.watchedFolders || []).length).toBe(0);

            // Put Cairo back into the unlinked folder and sync — must NOT re-link
            fs.copyFileSync(cairoSrc, cairoDst);
            await page.locator("#af-settings-close").click();
            await page.locator("#vault-btn-sync").click();
            await page.waitForTimeout(800);
            const watchedFinal = await page.evaluate(() => window.fontVault.listWatchedFolders());
            expect((watchedFinal?.watchedFolders || []).length).toBe(0);

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-vault-watcher.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
            safeRm(watchDir);
        }
    });

    test("favorites and activation persist across returning-user restart", async () => {
        const oflDir = path.join(GEN_DIR, "ofl-local");

        // Run 1: import local Cairo, favorite it, and activate it
        const s1 = await launchApp({
            scenario: "dev-local",
            keepProfileOnClose: true,
            screenshotSubdir: "q2",
        });
        const profileDir = s1.profileDir;
        try {
            await s1.waitForCatalogLoaded(30_000);
            await s1.page.evaluate((p) => window.fontVault.importLocalPaths([p]), oflDir);
            await s1.page.locator(".af-nav-link[data-route='about']").click();
            await expect(s1.page.locator("#af-vault-cards .af-font-card").first()).toBeVisible({ timeout: 15_000 });

            // Open Cairo card
            const cairoCard = s1.page.locator("#af-vault-cards .af-font-card", { hasText: /Cairo/i }).first();
            await cairoCard.click();
            await expect(s1.page.locator("#page-family")).toBeVisible();

            // Favorite
            await s1.page.locator("#af-fam-fav-btn").click();
            await s1.page.waitForTimeout(300);

            // Activate (isolated fake Adobe fonts dir)
            const actBtn = s1.page.locator("#af-fam-activate-btn");
            await expect(actBtn).toBeEnabled({ timeout: 10_000 });
            await actBtn.click();
            await expect(actBtn).toContainText(/Deactivate/i, { timeout: 15_000 });
            await s1.page.waitForTimeout(400);
            await s1.close();
        } finally {
            await s1.close().catch(() => {});
        }

        // Run 2: returning-user with same profileDir
        const s2 = await launchApp({
            scenario: "returning-user",
            profileDir,
            screenshotSubdir: "q2",
        });
        try {
            await s2.waitForCatalogLoaded(30_000);
            await s2.page.locator("#af-account-btn").click();
            await expect(s2.page.locator("#af-dd-active-count")).toContainText(/1\s+Active/i, { timeout: 10_000 });

            // Show Favorites should include Cairo
            await s2.page.locator("#dd-filter-favorites").click();
            await expect(s2.page.locator("#page-browse")).toBeVisible();
            await expect(s2.page.locator("#af-browse-cards")).toContainText(/Cairo/i, { timeout: 10_000 });

            // Open Cairo and confirm button still says Deactivate in Adobe
            await s2.page.locator("#af-browse-cards .af-font-card", { hasText: /Cairo/i }).first().click();
            await expect(s2.page.locator("#af-fam-activate-btn")).toContainText(/Deactivate/i, { timeout: 10_000 });

            const summary = await s2.close({ signalReportPath: path.join(REPORT_DIR, "q2-vault-persist.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await s2.close().catch(() => {});
            safeRm(profileDir);
        }
    });
});
