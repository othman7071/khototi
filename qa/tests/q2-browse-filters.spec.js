const path = require("path");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

async function readCount(page) {
    const txt = (await page.locator("#af-results-count").textContent().catch(() => "")) || "";
    const m = txt.replace(/,/g, "").match(/(\d+)/);
    return m ? Number(m[1]) : 0;
}

test.describe("Q2 — Section 7.4 Browse, search & filters", () => {
    test("search handles Latin, partial, Arabic, tashkeel folding, clear button, and empty state", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();

            const search = page.locator("#af-top-search");
            const clearBtn = page.locator("#af-top-search-clear");
            const baseCount = await readCount(page);
            expect(baseCount).toBeGreaterThan(1000);

            // 1. Exact Latin
            await search.fill("Inter");
            await page.waitForTimeout(300);
            expect(await readCount(page)).toBeGreaterThan(0);
            expect(await page.locator("#af-browse-cards").textContent()).toMatch(/Inter/i);

            // 2. Partial Latin
            await search.fill("Monts");
            await page.waitForTimeout(300);
            expect(await page.locator("#af-browse-cards").textContent()).toMatch(/Montserrat/i);

            // 3. Arabic script (real catalog entry "خط انيق") + hamza/tashkeel normalization
            await search.fill("خط انيق");
            await page.waitForTimeout(300);
            const arPlainCount = await readCount(page);
            expect(arPlainCount).toBeGreaterThan(0);

            await search.fill("خَطّ أَنِيق");
            await page.waitForTimeout(300);
            const arTashkeelCount = await readCount(page);
            expect(arTashkeelCount).toBe(arPlainCount);

            // 4. Empty state for nonsense query
            await search.fill("zzzxxyyqqq999");
            await page.waitForTimeout(350);
            await expect(page.locator(".af-empty-state")).toBeVisible();
            await expect(page.locator("#btn-empty-clear-filters")).toBeVisible();
            await session.screenshot("q2-browse-empty-state.png");

            // Empty-state Clear filters button restores count and hides #af-top-search-clear
            await page.locator("#btn-empty-clear-filters").click();
            await page.waitForTimeout(250);
            expect(await readCount(page)).toBe(baseCount);
            await expect(clearBtn).toBeHidden();

            // 5. #af-top-search-clear works directly
            await search.fill("Cairo");
            await page.waitForTimeout(300);
            await expect(clearBtn).toBeVisible();
            await clearBtn.click();
            await page.waitForTimeout(250);
            expect(await readCount(page)).toBe(baseCount);
            await expect(clearBtn).toBeHidden();

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-browse-search.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("all filter groups sync .active & chips, foundry combobox is clean, junk families hidden, variable & icon toggles work", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();

            const baseCount = await readCount(page);

            // Language filter -> chip
            await page.locator("#flt-language").selectOption("AR");
            await page.waitForTimeout(250);
            const arCount = await readCount(page);
            expect(arCount).toBeLessThan(baseCount);
            expect(arCount).toBeGreaterThan(0);
            await expect(page.locator("#af-active-chips .af-chip")).toContainText(["AR"]);

            // Classification tile (.af-m-tile)
            const sansTile = page.locator(".af-m-tile").first();
            await sansTile.click();
            await expect(sansTile).toHaveClass(/active/);
            await page.waitForTimeout(200);

            // Property buttons (weight, italic, stylescount) -> all show chips
            const heavyBtn = page.locator("[data-prop='weight'] button[data-val='heavy']");
            await heavyBtn.click();
            await expect(heavyBtn).toHaveClass(/active/);
            await expect(page.locator("#af-active-chips")).toContainText(/Weight:\s*heavy/i);

            const italicBtn = page.locator("[data-prop='italic'] button[data-val='yes']");
            await italicBtn.click();
            await expect(italicBtn).toHaveClass(/active/);
            await expect(page.locator("#af-active-chips")).toContainText(/Italic:\s*Yes/i);

            const stylesBtn = page.locator("[data-prop='stylescount'] button[data-val='4-10']");
            await stylesBtn.click();
            await expect(stylesBtn).toHaveClass(/active/);
            await expect(page.locator("#af-active-chips")).toContainText(/Styles:\s*4-10/i);

            // Variable technology toggle -> chip
            const varBtn = page.locator("#flt-tech-var");
            await varBtn.click();
            await expect(varBtn).toHaveClass(/active/);
            await expect(page.locator("#af-active-chips")).toContainText(/Variable/i);

            // Capture screenshot showing active filter tiles & chips
            await session.screenshot("q2-browse-filters-chips.png");

            // Remove single chip (Variable) restores .active removal
            await page.locator("#af-active-chips .af-chip", { hasText: /Variable/i }).click();
            await expect(varBtn).not.toHaveClass(/active/);

            // Clear all filters restores base count and removes active states
            await page.locator("#btn-clear-filters").click();
            await page.waitForTimeout(250);
            expect(await readCount(page)).toBe(baseCount);
            await expect(heavyBtn).not.toHaveClass(/active/);
            await expect(page.locator("#af-active-chips .af-chip")).toHaveCount(0);

            // Junk families ("UPDATED", "Untitled") excluded (K-11)
            const search = page.locator("#af-top-search");
            for (const junk of ["UPDATED", "Untitled"]) {
                await search.fill(junk);
                await page.waitForTimeout(250);
                const exact = await page.evaluate((target) => {
                    return [...document.querySelectorAll("#af-browse-cards .af-font-card .af-fc-name")]
                        .map((el) => (el.textContent || "").trim().toLowerCase())
                        .filter((n) => n === target.toLowerCase()).length;
                }, junk);
                expect(exact, `Junk family "${junk}" must not appear`).toBe(0);
            }
            await page.locator("#af-top-search-clear").click();
            await page.waitForTimeout(200);

            // Foundry combobox: multiple starting letters, junk excluded (K-06), typing "Monotype" filters cleanly
            await page.locator("#af-sidebar details.af-acc summary", { hasText: "Foundries" }).click();
            await page.locator("#flt-foundry-toggle").click();
            await expect(page.locator("#flt-foundry-menu")).toBeVisible();
            const opts = await page.locator("#flt-foundry-menu .af-combo-opt").allTextContents();
            const cleanOpts = opts.map((t) => t.replace(/^✓/, "").trim()).filter((t) => t && t !== "All foundries");
            expect(cleanOpts.length).toBeGreaterThan(20);
            const letters = new Set(cleanOpts.map((n) => n[0].toUpperCase()));
            expect(letters.size).toBeGreaterThanOrEqual(5);
            for (const bad of ["23 Jun", "160 Std", "10fourdesigngroup", "177Studio.com", "26A1"]) {
                expect(cleanOpts, `Junk foundry "${bad}" must not appear`).not.toContain(bad);
            }

            await page.locator("#flt-foundry-input").fill("Monotype");
            await page.waitForTimeout(150);
            const monoOpt = page.locator("#flt-foundry-menu .af-combo-opt", { hasText: /^✓?Monotype$/ }).first();
            await expect(monoOpt).toBeVisible();
            await monoOpt.click();
            await page.waitForTimeout(250);
            expect(await readCount(page)).toBeGreaterThan(0);
            expect(await readCount(page)).toBeLessThan(baseCount);
            await expect(page.locator("#af-active-chips")).toContainText(/Monotype/i);
            await page.locator("#btn-clear-filters").click();
            await page.waitForTimeout(200);

            // Icon fonts toggle (#dd-toggle-icons) switches to icon fonts only
            await page.locator("#af-account-btn").click();
            await page.locator("#dd-toggle-icons").click();
            await page.waitForTimeout(300);
            const iconCount = await readCount(page);
            expect(iconCount).toBeGreaterThan(0);
            expect(iconCount).toBeLessThan(baseCount);
            await expect(page.locator("#af-active-chips")).toContainText(/Icon fonts only/i);

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-browse-filters.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("grid/list switch, paging, sorting, sample text/size slider, and resize consistency", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();

            // Paging: 48 cards on page 1, replaced on page 2
            await expect(page.locator("#af-browse-cards .af-font-card")).toHaveCount(48);
            const p1First = (await page.locator("#af-browse-cards .af-font-card .af-fc-name").first().textContent()) || "";
            await page.locator("#af-pagination button", { hasText: "2" }).first().click();
            await page.waitForTimeout(250);
            await expect(page.locator("#af-browse-cards .af-font-card")).toHaveCount(48);
            const p2First = (await page.locator("#af-browse-cards .af-font-card .af-fc-name").first().textContent()) || "";
            expect(p2First).not.toBe(p1First);

            // Sorting changes order
            await page.locator("#af-pagination button", { hasText: "1" }).first().click();
            await page.waitForTimeout(200);
            const popFirst = (await page.locator("#af-browse-cards .af-font-card .af-fc-name").first().textContent()) || "";
            await page.locator("#af-sort").selectOption("name");
            await page.waitForTimeout(250);
            const azFirst = (await page.locator("#af-browse-cards .af-font-card .af-fc-name").first().textContent()) || "";
            expect(azFirst).not.toBe(popFirst);
            await page.locator("#af-sort").selectOption("featured");
            await page.waitForTimeout(200);

            // Sample text & size slider update specimens
            await page.locator("#af-sample-input").fill("QA Specimen Check");
            await page.waitForTimeout(250);
            const hasSample = await page.evaluate(() => {
                const specs = [...document.querySelectorAll("#af-browse-cards .af-fc-specimen")];
                return specs.some((el) => (el.textContent || "").includes("QA Specimen Check"));
            });
            expect(hasSample).toBe(true);

            await page.locator("#af-size-slider").fill("52");
            await page.locator("#af-size-slider").dispatchEvent("input");
            await page.waitForTimeout(200);
            const fontSize = await page.locator("#af-browse-cards .af-fc-specimen").first().evaluate((el) => getComputedStyle(el).fontSize);
            expect(parseFloat(fontSize)).toBeGreaterThanOrEqual(48);

            // Grid -> List -> Grid switch: list view keeps .af-list-thumbs-strip above .af-fc-specimen if present
            await page.locator("#btn-mode-list").click();
            await page.waitForTimeout(300);
            await expect(page.locator("#af-browse-cards")).toHaveClass(/is-list/);
            const orderCheck = await page.evaluate(() => {
                const cards = [...document.querySelectorAll("#af-browse-cards .af-font-card")];
                let checked = 0;
                let bad = 0;
                for (const c of cards) {
                    const strip = c.querySelector(".af-list-thumbs-strip");
                    const spec = c.querySelector(".af-fc-specimen");
                    if (strip && spec) {
                        checked++;
                        const sr = strip.getBoundingClientRect();
                        const tr = spec.getBoundingClientRect();
                        if (sr.top > tr.top) bad++;
                    }
                }
                return { checked, bad };
            });
            expect(orderCheck.bad).toBe(0);

            await page.locator("#btn-mode-grid").click();
            await page.waitForTimeout(250);
            await expect(page.locator("#af-browse-cards")).not.toHaveClass(/is-list/);

            // Resize 1400x890 -> 1150x800 keeps cards in same row height-aligned
            for (const vp of [{ width: 1400, height: 890 }, { width: 1150, height: 800 }]) {
                await page.setViewportSize(vp);
                await page.waitForTimeout(250);
                const rowHeightDrift = await page.evaluate(() => {
                    const cards = [...document.querySelectorAll("#af-browse-cards .af-font-card")].slice(0, 12);
                    const rows = new Map();
                    for (const c of cards) {
                        const r = c.getBoundingClientRect();
                        const y = Math.round(r.top / 10) * 10;
                        if (!rows.has(y)) rows.set(y, []);
                        rows.get(y).push(r.height);
                    }
                    let maxDrift = 0;
                    for (const hs of rows.values()) {
                        maxDrift = Math.max(maxDrift, Math.max(...hs) - Math.min(...hs));
                    }
                    return maxDrift;
                });
                expect(rowHeightDrift, `Card height drift at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(4);
            }

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-browse-layout.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });
});
