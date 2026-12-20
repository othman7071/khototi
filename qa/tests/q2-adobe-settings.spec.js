const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");
const { GEN_DIR } = require("../fixtures/build-fixtures");

const REPO_ROOT = path.resolve(__dirname, "../..");
const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

async function auditDarkModeContrast(page, routeLabel) {
    return await page.evaluate((label) => {
        const parseRgba = (str) => {
            const m = String(str || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
            if (!m) return null;
            return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        };
        const lum = ([r, g, b]) => {
            const f = (v) => {
                const s = v / 255;
                return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
            };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const contrast = (c1, c2) => {
            const l1 = lum(c1);
            const l2 = lum(c2);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const effectiveBg = (el) => {
            let cur = el;
            while (cur) {
                const st = getComputedStyle(cur);
                if (st.backgroundImage && st.backgroundImage.includes("gradient")) return null; // skip gradient banners
                const bg = parseRgba(st.backgroundColor);
                if (bg && bg[3] >= 0.85) return bg;
                cur = cur.parentElement;
            }
            return parseRgba(getComputedStyle(document.body).backgroundColor) || [22, 22, 24, 1];
        };
        const selectors = [
            "h1", "h2", "h3", "p", "button", "input", "select",
            ".af-fc-name", ".af-fc-foundry", ".af-pack-title", ".af-pack-desc",
            ".af-dir-name", ".af-fam-h1", ".af-results-count",
        ].join(",");
        const bad = [];
        const nodes = [...document.querySelectorAll(selectors)];
        for (const el of nodes) {
            if (el.disabled) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width < 10 || rect.height < 10) continue;
            const st = getComputedStyle(el);
            if (st.visibility === "hidden" || st.display === "none" || parseFloat(st.opacity) < 0.5) continue;
            const txt = (el.textContent || el.value || "").trim();
            if (!txt) continue;
            const fg = parseRgba(st.color);
            const bg = effectiveBg(el);
            if (!fg || !bg) continue;
            const ratio = contrast(fg, bg);
            if (ratio < 3.0) {
                bad.push({
                    route: label,
                    tag: el.tagName,
                    cls: el.className,
                    text: txt.slice(0, 40),
                    ratio: Number(ratio.toFixed(2)),
                    fg: st.color,
                    bg: `rgb(${bg[0]},${bg[1]},${bg[2]})`,
                });
            }
        }
        return bad;
    }, routeLabel);
}

test.describe("Q2 — Sections 7.8 (Adobe Bridge & CEP) & 7.9 (Settings & Dark Mode)", () => {
    test("activation writes redirected Adobe/Win dirs & CEP schema files, deactivation cleans up, and CEP static review passes", async () => {
        const oflCairo = path.join(GEN_DIR, "ofl-local", "Cairo-VF.ttf");
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page, profileDir } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.evaluate((p) => window.fontVault.importLocalPaths([p]), oflCairo);
            await page.locator(".af-nav-link[data-route='about']").click();
            await expect(page.locator("#af-vault-cards .af-font-card", { hasText: /Cairo/i }).first()).toBeVisible({ timeout: 15_000 });

            // Track adobe-activation-changed IPC events
            await page.evaluate(() => {
                window.__qaActEvents = [];
                window.fontVault?.on?.("adobe-activation-changed", (map) => window.__qaActEvents.push(map));
            });

            // Open Cairo Family page & activate
            await page.locator("#af-vault-cards .af-font-card", { hasText: /Cairo/i }).first().click();
            await expect(page.locator("#page-family")).toBeVisible();
            const actBtn = page.locator("#af-fam-activate-btn");
            await expect(actBtn).toBeEnabled({ timeout: 10_000 });
            await actBtn.click();
            await expect(actBtn).toContainText(/Deactivate/i, { timeout: 15_000 });

            // Verify header badge updates
            await expect(page.locator("#af-active-pill-text")).toHaveText("1 Active");
            await expect(page.locator("#af-dd-active-count")).toHaveText("1 Active in Adobe");

            // Check redirected Adobe/Windows font dirs + reg log + CEP schema JSON files
            const adobeCommonDir = path.join(profileDir, "fake-system-fonts", "AdobeCommonFonts");
            const winUserDir = path.join(profileDir, "fake-system-fonts", "WindowsUserFonts");
            const regLogPath = path.join(profileDir, "fake-system-fonts", "win_font_reg_log.jsonl");
            const syncDir = path.join(profileDir, "AppData", "Roaming", "AdobeFontSync");
            const masterPath = path.join(syncDir, "master_favorites.json");
            const launcherPath = path.join(syncDir, "vault_launcher.json");

            expect(fs.existsSync(path.join(adobeCommonDir, "Cairo-VF.ttf"))).toBe(true);
            expect(fs.existsSync(path.join(winUserDir, "Cairo-VF.ttf"))).toBe(true);
            expect(fs.existsSync(regLogPath)).toBe(true);
            expect(fs.readFileSync(regLogPath, "utf8")).toMatch(/"op":"add"/);

            const master = JSON.parse(fs.readFileSync(masterPath, "utf8"));
            expect(Array.isArray(master.detailed_favorites)).toBe(true);
            expect(master.detailed_favorites.length).toBe(1);
            const entry = master.detailed_favorites[0];
            for (const key of ["family", "postscript", "style", "script", "supports_arabic", "supports_latin", "file_path", "faces"]) {
                expect(entry, `master_favorites entry missing "${key}"`).toHaveProperty(key);
            }

            expect(fs.existsSync(launcherPath)).toBe(true);
            const launcher = JSON.parse(fs.readFileSync(launcherPath, "utf8"));
            for (const key of ["enabled", "exePath", "launchArgs"]) {
                expect(launcher, `vault_launcher.json missing "${key}"`).toHaveProperty(key);
            }

            // Deactivate -> files cleaned up & badge reset
            await actBtn.click();
            await expect(actBtn).toContainText(/Activate in Adobe/i, { timeout: 15_000 });
            await expect(page.locator("#af-active-pill-text")).toHaveText("Menu");

            expect(fs.existsSync(path.join(adobeCommonDir, "Cairo-VF.ttf"))).toBe(false);
            expect(fs.existsSync(path.join(winUserDir, "Cairo-VF.ttf"))).toBe(false);
            expect(fs.readFileSync(regLogPath, "utf8")).toMatch(/"op":"remove"/);
            const masterAfter = JSON.parse(fs.readFileSync(masterPath, "utf8"));
            expect(masterAfter.detailed_favorites.length).toBe(0);

            // CEP panel static review (cep/js/main.js)
            const cepPath = path.join(REPO_ROOT, "cep", "js", "main.js");
            execFileSync(process.execPath, ["-c", cepPath], { stdio: "pipe" });
            const cepSrc = fs.readFileSync(cepPath, "utf8");
            expect(cepSrc).not.toMatch(/Users\\\\othman|Users\\othman/i);
            expect(cepSrc).toContain("master_favorites.json");
            expect(cepSrc).toContain("detailed_favorites");
            expect(cepSrc).toContain("vault_launcher.json");

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-adobe-bridge.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("all Settings buttons work and Dark Mode keeps readable contrast on every route", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page, electronApp, profileDir } = session;
        try {
            // Stub shell.openPath and dialog.showOpenDialog safely
            await electronApp.evaluate(({ shell, dialog }) => {
                global.__qaOpenedPaths = [];
                shell.openPath = async (p) => {
                    global.__qaOpenedPaths.push(String(p));
                    return "";
                };
                dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
            });

            await session.waitForCatalogLoaded(30_000);

            // Open Settings & click every button
            await page.locator("#af-settings-btn").click();
            await expect(page.locator("#af-settings-modal")).toBeVisible();

            await page.locator("#st-add-folder").click();
            await page.locator("#st-import-files").click();
            await page.locator("#st-sync-folders").click();
            await page.locator("#st-tg-sync").click();

            await page.locator("#st-adobe-grant").click();
            await expect(page.locator("#af-toast")).toContainText(/Adobe Common Fonts unlocked/i, { timeout: 5_000 });

            await page.locator("#st-open-data").click();
            await page.waitForTimeout(250);
            const openedPaths = await electronApp.evaluate(() => global.__qaOpenedPaths || []);
            expect(openedPaths.length).toBeGreaterThanOrEqual(1);
            expect(openedPaths[0].toLowerCase()).toContain(path.basename(profileDir).toLowerCase());

            // Toggle dark mode from Settings
            await page.locator("#st-toggle-theme").click();
            await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

            // Check #st-toggle-icons closes modal and navigates to Browse icon-only
            await page.locator("#st-toggle-icons").click();
            await expect(page.locator("#af-settings-modal")).toBeHidden();
            await expect(page.locator("#page-browse")).toBeVisible();
            await expect(page.locator("#af-active-chips")).toContainText(/Icon fonts only/i);
            await page.locator("#btn-clear-filters").click();
            await page.waitForTimeout(250);

            // Dark mode contrast audit across EVERY route
            const violations = [];
            const visit = async (label, action) => {
                await action();
                await page.waitForTimeout(350);
                expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
                const found = await auditDarkModeContrast(page, label);
                violations.push(...found);
            };

            await visit("browse", () => page.locator(".af-nav-link[data-route='browse']").click());
            await session.screenshot("q2-dark-mode-browse.png");
            await visit("home", () => page.locator("#btn-home").click());
            await visit("recommendations", () => page.locator(".af-nav-link[data-route='recommendations']").click());
            await visit("packs", () => page.locator(".af-nav-link[data-route='packs']").click());
            await visit("pack", () => page.locator("#af-packs-grid .af-pack-card").first().click());
            await visit("foundries", () => page.locator(".af-nav-link[data-route='foundries']").click());
            await visit("foundry", () => page.locator("#af-dir-grid .af-dir-card").first().click());
            await visit("about", () => page.locator(".af-nav-link[data-route='about']").click());
            await visit("family", async () => {
                await page.locator(".af-nav-link[data-route='browse']").click();
                await page.locator("#af-browse-cards .af-font-card").first().click();
                await expect(page.locator("#page-family")).toBeVisible();
            });
            await session.screenshot("q2-dark-mode-family.png");

            expect(violations, `Dark mode contrast violations: ${JSON.stringify(violations.slice(0, 20), null, 2)}`).toHaveLength(0);

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-settings-darkmode.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });
});
