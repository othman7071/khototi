const path = require("path");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

test.describe("Q2 — Section 7.7 Packs & Foundries", () => {
    test("packs grid is centered, descriptions don't clip (Q-05), Arabic packs show أب tiles", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='packs']").click();
            await expect(page.locator("#page-packs")).toBeVisible();
            await expect(page.locator("#af-packs-grid .af-pack-card").first()).toBeVisible();
            await page.waitForTimeout(400);

            // Grid centered horizontally & card descriptions fit within card bounds (Q-05)
            const layout = await page.evaluate(() => {
                const grid = document.getElementById("af-packs-grid");
                const gr = grid.getBoundingClientRect();
                const leftGap = gr.left;
                const rightGap = window.innerWidth - gr.right;
                const cards = [...grid.querySelectorAll(".af-pack-card")];
                const clipped = [];
                for (const c of cards) {
                    const cr = c.getBoundingClientRect();
                    const d = c.querySelector(".af-pack-desc");
                    if (!d) continue;
                    const dr = d.getBoundingClientRect();
                    if (dr.right > cr.right + 1) {
                        clipped.push({ title: c.querySelector(".af-pack-title")?.textContent, drRight: dr.right, crRight: cr.right });
                    }
                }
                return { count: cards.length, leftGap, rightGap, clipped };
            });
            expect(layout.count).toBeGreaterThan(0);
            expect(Math.abs(layout.leftGap - layout.rightGap)).toBeLessThanOrEqual(24);
            expect(layout.clipped, `Clipped pack descriptions: ${JSON.stringify(layout.clipped)}`).toHaveLength(0);

            await session.screenshot("q2-packs-grid.png");

            // Open an Arabic pack -> verify banner, desc below banner, and أب tiles
            const packIdx = await page.evaluate(() => {
                const cards = [...document.querySelectorAll("#af-packs-grid .af-pack-card")];
                return cards.findIndex((c) => /arabic|calligraphy|naskh|kufi|ruqaa/i.test(c.textContent || ""));
            });
            expect(packIdx, "Expected at least one Arabic font pack").toBeGreaterThanOrEqual(0);
            await page.locator("#af-packs-grid .af-pack-card").nth(packIdx).click();
            await expect(page.locator("#page-pack")).toBeVisible();
            await page.waitForTimeout(300);

            const packDetail = await page.evaluate(() => {
                const hero = document.getElementById("af-pack-hero")?.getBoundingClientRect();
                const desc = document.getElementById("af-pack-desc")?.getBoundingClientRect();
                const glyphs = [...document.querySelectorAll("#af-pack-tiles .af-pack-ag-glyph")].map((g) => (g.textContent || "").trim());
                return { heroBottom: hero?.bottom || 0, descTop: desc?.top || 0, glyphs };
            });
            expect(packDetail.descTop).toBeGreaterThanOrEqual(packDetail.heroBottom - 2);
            expect(packDetail.glyphs).toContain("أب");

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-packs.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("foundries spotlight clamps at word boundary (K-07), directory sort/A-Z, and detail page controls work", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page, electronApp } = session;
        try {
            // Stub shell.openExternal to verify Visit website links safely
            await electronApp.evaluate(({ shell }) => {
                global.__qaOpenedUrls = [];
                shell.openExternal = async (url) => {
                    global.__qaOpenedUrls.push(String(url));
                };
            });

            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='foundries']").click();
            await expect(page.locator("#page-foundries")).toBeVisible();
            await expect(page.locator("#af-ff-picker .af-spot").first()).toBeVisible();
            await page.waitForTimeout(500);

            // Spotlight dots change sample text
            const dotCount = await page.locator("#af-ff-showcase .af-ff-dot").count();
            if (dotCount >= 2) {
                const beforeSample = await page.locator("#af-ff-showcase .af-ff-sample").textContent();
                await page.locator("#af-ff-showcase .af-ff-dot").nth(1).click();
                await page.waitForTimeout(150);
                const afterSample = await page.locator("#af-ff-showcase .af-ff-sample").textContent();
                expect(afterSample).not.toBe(beforeSample);
            }

            // Find a spotlight foundry whose bio triggers "Read more" to verify K-07 word-boundary clamping
            const spotCount = await page.locator("#af-ff-picker .af-spot").count();
            let testedReadMore = false;
            for (let i = 0; i < Math.min(spotCount, 8); i++) {
                await page.locator("#af-ff-picker .af-spot").nth(i).click();
                await page.waitForTimeout(1500);
                const rm = page.locator("#af-ff-showcase button", { hasText: /Read more/i });
                if (await rm.isVisible().catch(() => false)) {
                    const collapsedText = ((await page.locator("#ff-bio-txt").textContent()) || "").trim();
                    const fullText = ((await page.locator("#ff-bio-txt").getAttribute("data-full-bio")) || "").replace(/\s+/g, " ").trim();
                    if (fullText && collapsedText.endsWith("…")) {
                        const prefix = collapsedText.slice(0, -1).trimEnd();
                        expect(fullText.startsWith(prefix)).toBe(true);
                        const nextChar = fullText[prefix.length] || "";
                        expect(nextChar, `Mid-word cut detected: "${prefix}|${nextChar}"`).toMatch(/^[\s,.;:!?—–\-]$/);
                    }
                    await rm.click();
                    await expect(page.locator("#af-ff-showcase button", { hasText: /Read less/i })).toBeVisible();
                    const expanded = ((await page.locator("#ff-bio-txt").textContent()) || "").trim();
                    expect(expanded.length).toBeGreaterThan(collapsedText.length);
                    await page.locator("#af-ff-showcase button", { hasText: /Read less/i }).click();
                    await expect(page.locator("#af-ff-showcase button", { hasText: /Read more/i })).toBeVisible();
                    testedReadMore = true;
                    break;
                }
            }
            // Capture spotlight screenshot regardless
            await session.screenshot("q2-foundries-spotlight.png");
            console.log("K07_READ_MORE_TESTED:", testedReadMore);

            // Directory A-Z filter & sort
            await expect(page.locator("#af-dir-grid .af-dir-card").first()).toBeVisible();
            const firstNameAsc = await page.locator("#af-dir-grid .af-dir-name").first().textContent();
            await page.locator("#af-dir-sort").selectOption("popular");
            await page.waitForTimeout(250);
            const firstPop = await page.locator("#af-dir-grid .af-dir-name").first().textContent();
            expect(firstPop).not.toBe(firstNameAsc);

            await page.locator("#af-az-bar .af-az-btn", { hasText: /^M$/ }).click();
            await page.waitForTimeout(250);
            const mNames = await page.locator("#af-dir-grid .af-dir-name").allTextContents();
            expect(mNames.length).toBeGreaterThan(0);
            expect(mNames.every((n) => n.trim().toUpperCase().startsWith("M"))).toBe(true);

            // Open Monotype (or first M foundry) detail page
            const targetCard = page.locator("#af-dir-grid .af-dir-card", { hasText: /^Monotype$/i }).first();
            if (await targetCard.isVisible().catch(() => false)) {
                await targetCard.click();
            } else {
                await page.locator("#af-dir-grid .af-dir-card").first().click();
            }
            await expect(page.locator("#page-foundry")).toBeVisible();
            await page.waitForTimeout(600);

            // Toggle list/grid, sample text, size slider, sort
            await page.locator("#fn-mode-list").click();
            await expect(page.locator("#af-foundry-cards")).toHaveClass(/is-list/);
            await page.locator("#fn-mode-grid").click();
            await expect(page.locator("#af-foundry-cards")).not.toHaveClass(/is-list/);

            await page.locator("#fn-sample-input").fill("Foundry Check");
            await page.locator("#fn-size-slider").fill("44");
            await page.locator("#fn-size-slider").dispatchEvent("input");
            await page.locator("#fn-sort-dd").selectOption("az");
            await page.waitForTimeout(250);
            const sampleMatches = await page.evaluate(() =>
                [...document.querySelectorAll("#af-foundry-cards .af-fc-specimen")].some((el) =>
                    (el.textContent || "").includes("Foundry Check")
                )
            );
            expect(sampleMatches).toBe(true);

            // Visit website link if shown -> valid https URL opened via stubbed shell.openExternal
            const webLink = page.locator("#af-foundry-web-link");
            if (await webLink.isVisible().catch(() => false)) {
                await webLink.click();
                await page.waitForTimeout(200);
                const opened = await electronApp.evaluate(() => global.__qaOpenedUrls || []);
                expect(opened.some((u) => /^https?:\/\//i.test(u))).toBe(true);
            }

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-foundries.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });
});
