const path = require("path");
const fs = require("fs");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");
const { createCrawlerSession } = require("../helpers/crawler");
const { GEN_DIR } = require("../fixtures/build-fixtures");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");
const SAMPLE_CATALOG_FONTS = [
    "Inter",
    "Montserrat",
    "Cairo",
    "Amiri",
    "IBM Plex Sans Arabic",
    "Roboto Flex",
    "Allkin",
    "Tajawal",
];

async function openCatalogFamilyByName(page, name) {
    // Use search box to locate exact font reliably
    await page.locator(".af-nav-link[data-route='browse']").click();
    await expect(page.locator("#page-browse")).toBeVisible();
    const searchInput = page.locator("#af-top-search");
    await searchInput.fill(name);
    await searchInput.press("Enter");
    await page.waitForTimeout(350);

    const cards = page.locator("#af-browse-cards .af-font-card");
    const count = await cards.count();
    let clicked = false;
    for (let i = 0; i < Math.min(count, 8); i++) {
        const title = (await cards.nth(i).locator(".af-fc-name").textContent().catch(() => "")) || "";
        if (title.trim().toLowerCase() === name.toLowerCase()) {
            await cards.nth(i).click();
            clicked = true;
            break;
        }
    }
    if (!clicked && count > 0) {
        await cards.first().click();
        clicked = true;
    }
    if (clicked) {
        await expect(page.locator("#page-family")).toBeVisible();
        await page.waitForTimeout(450);
    }
    // Clear search silently in DOM? Better clear after returning to Browse
    return clicked;
}

async function clearBrowseSearch(page) {
    const clearBtn = page.locator("#af-top-search-clear");
    if (await clearBtn.isVisible().catch(() => false)) {
        await clearBtn.click();
    } else {
        await page.locator("#af-top-search").fill("");
        await page.locator("#af-top-search").press("Enter");
    }
    await page.waitForTimeout(250);
}

test.describe("Q1 — Auto-clicker crawler (all routes + 10 family pages)", () => {
    test("crawls every route, modal, dropdown, and 10 sample font pages safely in crawl mode", async () => {
        test.setTimeout(300_000);
        const session = await launchApp({
            scenario: "dev-local",
            crawlMode: true,
            screenshotSubdir: "q1",
        });
        const crawler = createCrawlerSession(session);
        const { page } = session;

        try {
            await session.waitForCatalogLoaded(30_000);

            // 1. Seed local OFL font + mini Telegram export into the isolated test profile
            const oflDir = path.join(GEN_DIR, "ofl-local");
            const tgDir = path.join(GEN_DIR, "mini-telegram-export");
            const seedPaths = [oflDir, tgDir].filter((p) => fs.existsSync(p));
            expect(seedPaths.length).toBeGreaterThanOrEqual(1);

            const importRes = await page.evaluate(
                (pathsList) => window.fontVault.importLocalPaths(pathsList),
                seedPaths
            );
            expect(importRes?.ok).toBe(true);

            // Reload app state via vault-updated-batch event and confirm seeded families appear automatically (Q-08)
            await page.locator(".af-nav-link[data-route='about']").click();
            await expect(page.locator("#page-about")).toBeVisible();
            await expect(page.locator("#af-vault-cards .af-font-card").first()).toBeVisible({ timeout: 10_000 });
            await page.waitForTimeout(400);
            const stateAfterImport = await page.evaluate(() => window.fontVault.getState());
            expect(stateAfterImport.families.length).toBeGreaterThanOrEqual(1);
            await session.screenshot("q1-seeded-vault");

            // 2. Crawl Browse route (Grid mode)
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            await page.waitForTimeout(400);
            await crawler.crawlContainer({
                routeName: "browse-grid",
                containerSelector: "#page-browse",
                restoreViewFn: async () => {
                    await page.locator(".af-nav-link[data-route='browse']").click();
                    await page.waitForTimeout(200);
                },
                maxTotalElements: 70,
                skipSelectors: [".af-font-card"],
            });

            // Switch to Browse List mode and crawl toolbar + first strip
            await page.locator("#btn-mode-list").click();
            await page.waitForTimeout(400);
            await crawler.crawlContainer({
                routeName: "browse-list",
                containerSelector: "#page-browse .af-browse-main",
                restoreViewFn: async () => {
                    await page.locator(".af-nav-link[data-route='browse']").click();
                    await page.locator("#btn-mode-list").click().catch(() => {});
                    await page.waitForTimeout(200);
                },
                maxTotalElements: 20,
                skipSelectors: [".af-font-card"],
            });
            await page.locator("#btn-mode-grid").click().catch(() => {});
            await page.locator("#btn-clear-filters").click().catch(() => {});
            await page.waitForTimeout(250);

            // 3. Crawl Home / Discover route
            await page.locator("#btn-home").click();
            await expect(page.locator("#page-home")).toBeVisible();
            await page.waitForTimeout(400);
            await crawler.crawlContainer({
                routeName: "home",
                containerSelector: "#page-home",
                restoreViewFn: async () => {
                    await page.locator("#btn-home").click();
                    await page.waitForTimeout(200);
                },
                maxTotalElements: 30,
            });

            // 4. Crawl Recommendations (with injected synthetic canvas PNG so preview bar is active)
            await page.locator(".af-nav-link[data-route='recommendations']").click();
            await expect(page.locator("#page-recommendations")).toBeVisible();
            await crawler.crawlContainer({
                routeName: "recommendations-dropzone",
                containerSelector: "#page-recommendations",
                restoreViewFn: async () => {
                    await page.locator(".af-nav-link[data-route='recommendations']").click();
                    await page.waitForTimeout(200);
                },
                maxTotalElements: 10,
            });

            // Inject synthetic specimen image to reveal identify bar
            await page.evaluate(async () => {
                const cv = document.createElement("canvas");
                cv.width = 420;
                cv.height = 120;
                const ctx = cv.getContext("2d");
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, 420, 120);
                ctx.fillStyle = "#000000";
                ctx.font = "bold 54px sans-serif";
                ctx.fillText("Handgloves", 36, 78);
                const img = document.getElementById("af-ident-img");
                document.getElementById("af-drop-zone")?.classList.add("hidden");
                document.getElementById("af-ident-preview-wrap")?.classList.remove("hidden");
                await new Promise((res) => {
                    img.onload = res;
                    img.src = cv.toDataURL("image/png");
                });
            });
            // Explicitly assert WhatTheFont external link calls openExternalUrl with valid https URL
            // (run BEFORE crawler clicks Reset / Choose another)
            if (await page.locator("#af-ident-wtf-btn").isVisible().catch(() => false)) {
                await page.locator("#af-ident-wtf-btn").click();
                await page.waitForTimeout(150);
            }
            await crawler.crawlContainer({
                routeName: "recommendations-active",
                containerSelector: "#page-recommendations",
                restoreViewFn: async () => {
                    await page.locator(".af-nav-link[data-route='recommendations']").click();
                    await page.waitForTimeout(200);
                },
                maxTotalElements: 15,
            });

            // 5. Crawl Font Packs & Pack Detail
            await page.locator(".af-nav-link[data-route='packs']").click();
            await expect(page.locator("#page-packs")).toBeVisible();
            await page.waitForTimeout(400);
            await crawler.crawlContainer({
                routeName: "packs",
                containerSelector: "#page-packs",
                restoreViewFn: async () => {
                    await page.locator(".af-nav-link[data-route='packs']").click();
                    await page.waitForTimeout(200);
                },
                maxTotalElements: 20,
            });

            const firstPack = page.locator("#af-packs-grid > *").first();
            await firstPack.click();
            await expect(page.locator("#page-pack")).toBeVisible();
            await page.waitForTimeout(500);
            await crawler.crawlContainer({
                routeName: "pack-detail",
                containerSelector: "#page-pack",
                restoreViewFn: async () => {
                    await page.locator(".af-nav-link[data-route='packs']").click();
                    await page.waitForTimeout(200);
                    await page.locator("#af-packs-grid > *").first().click();
                    await page.waitForTimeout(300);
                },
                maxTotalElements: 25,
                skipSelectors: ["#af-pack-back", "#af-pack-download-all"],
            });

            // 6. Crawl Foundries & Foundry Detail
            await page.locator(".af-nav-link[data-route='foundries']").click();
            await expect(page.locator("#page-foundries")).toBeVisible();
            await page.waitForTimeout(500);
            await crawler.crawlContainer({
                routeName: "foundries",
                containerSelector: "#page-foundries",
                restoreViewFn: async () => {
                    await page.locator(".af-nav-link[data-route='foundries']").click();
                    await page.waitForTimeout(200);
                },
                maxTotalElements: 35,
            });

            const dirItems = page.locator("#af-dir-grid > *");
            if ((await dirItems.count()) > 0) {
                await dirItems.first().click();
                await expect(page.locator("#page-foundry")).toBeVisible();
                await page.waitForTimeout(450);
                await crawler.crawlContainer({
                    routeName: "foundry-detail",
                    containerSelector: "#page-foundry",
                    restoreViewFn: async () => {
                        await page.locator(".af-nav-link[data-route='foundries']").click();
                        await page.waitForTimeout(250);
                        await page.locator("#af-dir-grid > *").first().click();
                        await page.waitForTimeout(300);
                    },
                    maxTotalElements: 25,
                    skipSelectors: ["#af-foundry-back"],
                });
            }

            // 7. Crawl 8 catalog Font Pages (Latin, Arabic, bilingual, variable, Allkin broken preview)
            for (const famName of SAMPLE_CATALOG_FONTS) {
                const opened = await openCatalogFamilyByName(page, famName);
                if (!opened) continue;
                // Explicitly verify Sources dropdown external link on Inter
                if (famName === "Inter") {
                    const srcBtn = page.locator("#af-fam-sources-btn");
                    if (await srcBtn.isVisible().catch(() => false)) {
                        await srcBtn.click();
                        await page.waitForTimeout(150);
                        const firstMirror = page.locator("#af-fam-sources-menu button").first();
                        if (await firstMirror.isVisible().catch(() => false)) {
                            await firstMirror.click();
                            await page.waitForTimeout(150);
                        }
                    }
                }
                await crawler.crawlContainer({
                    routeName: `family-${famName.toLowerCase().replace(/\s+/g, "-")}`,
                    containerSelector: "#page-family",
                    restoreViewFn: async () => {
                        await openCatalogFamilyByName(page, famName);
                    },
                    maxTotalElements: 32,
                    skipSelectors: ["#af-fam-back"],
                });
                await page.locator("#af-fam-back").click().catch(() => {});
                await clearBrowseSearch(page);
            }

            // 8. Crawl Vault route & 2 seeded local/Telegram Font Pages
            await page.locator(".af-nav-link[data-route='about']").click();
            await expect(page.locator("#page-about")).toBeVisible();
            await page.waitForTimeout(400);
            await crawler.crawlContainer({
                routeName: "vault",
                containerSelector: "#page-about",
                restoreViewFn: async () => {
                    await page.locator(".af-nav-link[data-route='about']").click();
                    await page.waitForTimeout(200);
                },
                maxTotalElements: 20,
                skipSelectors: [".af-font-card"],
            });

            const vaultCards = page.locator("#af-vault-cards .af-font-card");
            const vaultCardCount = await vaultCards.count();
            for (let i = 0; i < Math.min(vaultCardCount, 2); i++) {
                await page.locator(".af-nav-link[data-route='about']").click();
                await page.waitForTimeout(250);
                await vaultCards.nth(i).click();
                await expect(page.locator("#page-family")).toBeVisible();
                await page.waitForTimeout(450);
                const famTitle = ((await page.locator("#af-fam-title").textContent()) || `local-${i}`).trim();
                await session.screenshot(`q1-seeded-family-${i}`);
                await crawler.crawlContainer({
                    routeName: `family-seeded-${famTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
                    containerSelector: "#page-family",
                    restoreViewFn: async () => {
                        await page.locator(".af-nav-link[data-route='about']").click();
                        await page.waitForTimeout(200);
                        await vaultCards.nth(i).click();
                        await page.waitForTimeout(300);
                    },
                    maxTotalElements: 30,
                    skipSelectors: ["#af-fam-back"],
                });
            }

            // 9. Crawl Account Dropdown (reopen before each item)
            await page.locator(".af-nav-link[data-route='browse']").click();
            await page.locator("#af-account-btn").click();
            await expect(page.locator("#af-account-menu")).toBeVisible();
            await crawler.crawlContainer({
                routeName: "account-dropdown",
                containerSelector: "#af-account-menu",
                restoreViewFn: async () => {
                    const vis = await page.locator("#af-account-menu").isVisible().catch(() => false);
                    if (!vis) {
                        await page.locator("#af-account-btn").click();
                        await page.waitForTimeout(150);
                    }
                },
                maxTotalElements: 15,
            });
            // Ensure light theme is restored if toggled
            const curTheme = await page.evaluate(() => document.documentElement.dataset.theme);
            if (curTheme === "dark") {
                const menuOpen = await page.locator("#af-account-menu").isVisible().catch(() => false);
                if (!menuOpen) {
                    await page.locator("#af-account-btn").click();
                    await page.waitForTimeout(150);
                }
                await page.locator("#dd-toggle-theme").click();
            }

            // 10. Crawl Settings Modal
            await page.locator("#af-settings-btn").click();
            await expect(page.locator("#af-settings-modal")).toBeVisible();
            await page.waitForTimeout(200);
            await crawler.crawlContainer({
                routeName: "settings-modal",
                containerSelector: "#af-settings-modal",
                restoreViewFn: async () => {
                    const vis = await page.locator("#af-settings-modal").isVisible().catch(() => false);
                    if (!vis) {
                        await page.locator("#af-settings-btn").click();
                        await page.waitForTimeout(150);
                    }
                },
                maxTotalElements: 15,
                skipSelectors: ["#af-settings-close"],
            });
            await page.locator("#af-settings-close").click().catch(() => {});

            const preCloseCrawlEvents = await session.getCrawlEvents().catch(() => ({ externalUrls: [] }));
            const crawlReport = await crawler.finalize(path.join(REPORT_DIR, "q1-crawler-report.json"));
            const signalSummary = await session.close({
                signalReportPath: path.join(REPORT_DIR, "q1-crawler-signals.json"),
            });

            // Combine external URLs caught by crawler + explicit checks (WhatTheFont / Inter Sources)
            const allExternalUrls = [...crawlReport.externalUrls];
            for (const ev of preCloseCrawlEvents.externalUrls || []) {
                if (!allExternalUrls.some((x) => x.url === ev.url)) {
                    allExternalUrls.push({ route: "explicit-check", element: "external-link", url: ev.url });
                }
            }
            const badExternal = allExternalUrls.filter((x) => !/^https:\/\//i.test(x.url || ""));

            console.log(
                "Q1_CRAWL_SUMMARY",
                JSON.stringify({
                    routesCrawled: crawlReport.routes.length,
                    totalElementsInteracted: crawlReport.totalElementsInteracted,
                    externalUrlsVerified: allExternalUrls.length,
                    invalidExternalUrls: badExternal.length,
                    deadButtonSuspects: crawlReport.deadButtonSuspects.length,
                    errorAnomalies: crawlReport.errorAnomalies.length,
                    longTaskAnomalies: crawlReport.longTaskAnomalies.length,
                    clickFailures: crawlReport.clickFailures.length,
                    dialogsTriggered: crawlReport.dialogsTriggered.length,
                    shellOpensTriggered: crawlReport.shellOpensTriggered.length,
                    stubbedIpcsTriggered: crawlReport.stubbedIpcsTriggered.length,
                    pageErrors: signalSummary.counts.pageErrors,
                    renderProcessGone: signalSummary.counts.renderProcessGone,
                    heartbeatGapsOver1s: signalSummary.counts.heartbeatGapsOver1s,
                    maxLongTaskMs: signalSummary.counts.maxLongTaskMs,
                })
            );

            expect(signalSummary.counts.pageErrors).toBe(0);
            expect(signalSummary.counts.renderProcessGone).toBe(0);
            expect(signalSummary.counts.heartbeatGapsOver1s).toBe(0);
            expect(crawlReport.deadButtonSuspects).toEqual([]);
            expect(badExternal).toEqual([]);
            expect(allExternalUrls.length).toBeGreaterThanOrEqual(2);
        } finally {
            await session.close().catch(() => {});
        }
    });
});
