const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");

async function readCount(page) {
    const txt = (await page.locator("#af-results-count").textContent().catch(() => "")) || "";
    const m = txt.replace(/,/g, "").match(/(\d+)/);
    return m ? Number(m[1]) : 0;
}

test.describe("U5 — v3 Catalog Backend Compatibility Suite", () => {
    test("all 24 tags, 10 Arabic styles, 7 Arabic tech flags, sub-styles, geometry, synonyms, contrast Back-nav, and Montserrat multi-style work", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "u5" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();

            const clearAll = async () => {
                const clr = page.locator("#btn-clear-filters");
                if (await clr.isVisible().catch(() => false)) {
                    await clr.click();
                    await page.waitForTimeout(150);
                }
            };

            // 1. All 24 canonical tags render (incl. previously clipped Rounded & Soft + Typewriter & Code)
            const tagAcc = page.locator("#flt-tags").locator("xpath=ancestor::details[1]");
            if (!(await tagAcc.getAttribute("open"))) await tagAcc.locator("summary").click();
            const tagPills = page.locator("#flt-tags .af-tag-pill");
            await expect(tagPills).toHaveCount(24);
            for (const tagName of ["Rounded & Soft", "Typewriter & Code"]) {
                const pill = page.locator(`#flt-tags .af-tag-pill[data-val="${tagName}"]`);
                await expect(pill).toBeVisible();
                expect(Number(await pill.getAttribute("data-count"))).toBeGreaterThan(0);
                await pill.click();
                await page.waitForTimeout(150);
                expect(await readCount(page)).toBeGreaterThan(0);
                await clearAll();
            }

            // 2. All 10 Arabic styles render with > 0 count and filter cleanly
            const arAcc = page.locator("#acc-ar-styles");
            if (!(await arAcc.getAttribute("open"))) await arAcc.locator("summary").click();
            const arPills = page.locator("#flt-ar-styles .af-tag-pill");
            await expect(arPills).toHaveCount(10);
            const arCounts = await arPills.evaluateAll((els) =>
                els.map((el) => ({ id: el.dataset.val, count: Number(el.dataset.count || 0) }))
            );
            for (const item of arCounts) {
                expect(item.count, `Arabic style ${item.id} should be > 0`).toBeGreaterThan(0);
            }
            for (const id of ["modern-sans", "naskh", "kufi"]) {
                await page.locator(`#flt-ar-styles .af-tag-pill[data-val="${id}"]`).click();
                await page.waitForTimeout(150);
                expect(await readCount(page)).toBeGreaterThan(0);
                await clearAll();
            }

            // 3. All 7 Arabic tech flags render with > 0 count
            const arTechAcc = page.locator("#acc-ar-tech");
            if (!(await arTechAcc.getAttribute("open"))) await arTechAcc.locator("summary").click();
            const techPills = page.locator("#flt-ar-tech .af-tag-pill");
            await expect(techPills).toHaveCount(7);
            const techCounts = await techPills.evaluateAll((els) =>
                els.map((el) => ({ id: el.dataset.val, count: Number(el.dataset.count || 0) }))
            );
            for (const item of techCounts) {
                expect(item.count, `Arabic tech flag ${item.id} should be > 0`).toBeGreaterThan(0);
            }

            // 4. Sub-styles filter renders populated options and filters cleanly
            const ssAcc = page.locator("#acc-substyles");
            if (!(await ssAcc.getAttribute("open"))) await ssAcc.locator("summary").click();
            const ssCount = await page.locator("#flt-substyles .af-tag-pill").count();
            expect(ssCount).toBeGreaterThanOrEqual(6);
            for (const ss of ["Geometric", "Calligraphic", "Humanist", "Pixel"]) {
                const pill = page.locator(`#flt-substyles .af-tag-pill[data-val="${ss}"]`);
                await expect(pill).toBeVisible();
                await pill.click();
                await page.waitForTimeout(150);
                expect(await readCount(page)).toBeGreaterThan(0);
                await clearAll();
            }

            // 5. Calibrated geometry filters: x-height, contrast, width ALL return > 0
            for (const val of ["low", "mid", "high"]) {
                await page.locator(`.af-seg3[data-prop="xheight"] button[data-val="${val}"]`).click();
                await page.waitForTimeout(150);
                expect(await readCount(page), `xheight=${val}`).toBeGreaterThan(1000);
                await clearAll();
            }
            for (const val of ["1", "2", "3"]) {
                await page.locator(`.af-seg3[data-prop="contrast"] button[data-val="${val}"]`).click();
                await page.waitForTimeout(150);
                expect(await readCount(page), `contrast=${val}`).toBeGreaterThan(1000);
                await clearAll();
            }
            for (const val of ["1", "2", "3"]) {
                await page.locator(`.af-seg3[data-prop="width"] button[data-val="${val}"]`).click();
                await page.waitForTimeout(150);
                expect(await readCount(page), `width=${val}`).toBeGreaterThan(1000);
                await clearAll();
            }

            // 6. Contrast Back-navigation regression test (dRes.family string contrast must not overwrite numeric 3)
            await page.locator(`.af-seg3[data-prop="contrast"] button[data-val="3"]`).click();
            await page.waitForTimeout(200);
            const firstCard = page.locator("#af-browse-cards .af-font-card").first();
            const firstFamName = ((await firstCard.locator(".af-fc-name").textContent()) || "").trim();
            expect(firstFamName.length).toBeGreaterThan(0);
            const countBeforeOpen = await readCount(page);
            await firstCard.click();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.waitForTimeout(450); // wait for v8GetFontDetails async merge
            await page.locator("#af-fam-back").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            await page.waitForTimeout(200);
            const countAfterBack = await readCount(page);
            expect(countAfterBack).toBe(countBeforeOpen);
            const firstAfterBack = ((await page.locator("#af-browse-cards .af-font-card").first().locator(".af-fc-name").textContent()) || "").trim();
            expect(firstAfterBack).toBe(firstFamName);
            await clearAll();

            // 7. Monotype search synonyms ("wedding", "art deco", "icon")
            const search = page.locator("#af-top-search");
            for (const term of ["wedding", "art deco", "icon"]) {
                await search.fill(term);
                await page.waitForTimeout(250);
                expect(await readCount(page), `synonym search "${term}"`).toBeGreaterThan(0);
            }
            await search.fill("");
            await page.waitForTimeout(200);

            // 8. Multi-style regression check: Montserrat shows 18 styles (> 1 weight row)
            await search.fill("Montserrat");
            await page.waitForTimeout(300);
            await page.locator("#af-browse-cards .af-font-card", { hasText: "Montserrat" }).first().click();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.waitForTimeout(450);
            const stylesTxt = (await page.locator("#af-fam-styles-count").textContent()) || "";
            expect(stylesTxt).toMatch(/\b18\s+fonts\b/i);
            expect(await page.locator("#af-weights-list .af-weight-row").count()).toBeGreaterThan(1);
        } finally {
            await session.close();
        }
    });
});
