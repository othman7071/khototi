const path = require("path");
const fs = require("fs");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");
const { GEN_DIR } = require("../fixtures/build-fixtures");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

async function openCatalogFamilyByName(page, name) {
    await page.locator(".af-nav-link[data-route='browse']").click();
    await expect(page.locator("#page-browse")).toBeVisible();
    const searchInput = page.locator("#af-top-search");
    await searchInput.fill(name);
    await searchInput.press("Enter");
    await page.waitForTimeout(350);

    const cards = page.locator("#af-browse-cards .af-font-card");
    const count = await cards.count();
    let clicked = false;
    for (let i = 0; i < Math.min(count, 10); i++) {
        const title = (await cards.nth(i).locator(".af-fc-name").textContent().catch(() => "")) || "";
        if (title.trim().toLowerCase() === name.toLowerCase()) {
            await cards.nth(i).click();
            clicked = true;
            break;
        }
    }
    expect(clicked, `Expected to find family card "${name}"`).toBe(true);
    await expect(page.locator("#page-family")).toBeVisible();
    await page.waitForTimeout(600);
}

test.describe("Q2 — Section 7.1 Font Page feature tests", () => {
    test("entry points & Back button restore exact previous route and Browse scroll position", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);

            // Seed local OFL fonts so Vault has cards
            const oflDir = path.join(GEN_DIR, "ofl-local");
            if (fs.existsSync(oflDir)) {
                await page.evaluate((p) => window.fontVault.importLocalPaths([p]), oflDir);
            }

            // 1. Browse Grid scroll restoration
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            await page.evaluate(() => {
                const sc = document.querySelector(".af-browse-main");
                if (sc) sc.scrollTop = 720;
            });
            await page.waitForTimeout(150);
            // Click a visible card mid-page via DOM click so Playwright doesn't alter scrollTop before navigating
            const savedScroll = await page.evaluate(() => {
                const sc = document.querySelector(".af-browse-main");
                const before = sc ? sc.scrollTop : 0;
                const cards = [...document.querySelectorAll("#af-browse-cards .af-font-card")];
                const target = cards.find((c) => {
                    const r = c.getBoundingClientRect();
                    return r.top >= 120 && r.bottom <= window.innerHeight - 20;
                }) || cards[6];
                target?.click();
                return before;
            });
            expect(savedScroll).toBeGreaterThanOrEqual(400);
            await expect(page.locator("#page-family")).toBeVisible();
            await page.waitForTimeout(250);
            await page.locator("#af-fam-back").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            await page.waitForTimeout(200);
            const restoredScroll = await page.evaluate(() => document.querySelector(".af-browse-main")?.scrollTop || 0);
            expect(Math.abs(restoredScroll - savedScroll)).toBeLessThanOrEqual(4);

            // 2. Browse List -> Family -> Back
            await page.locator("#btn-mode-list").click();
            await page.waitForTimeout(250);
            await page.locator("#af-browse-cards .af-font-card").first().click();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.locator("#af-fam-back").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            await page.locator("#btn-mode-grid").click();

            // 3. Pack Detail -> Family -> Back returns to #page-pack
            await page.locator(".af-nav-link[data-route='packs']").click();
            await page.locator("#af-packs-grid > *").first().click();
            await expect(page.locator("#page-pack")).toBeVisible();
            await page.waitForTimeout(250);
            await page.locator("#af-pack-tiles .af-pack-ag-tile").first().click();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.locator("#af-fam-back").click();
            await expect(page.locator("#page-pack")).toBeVisible();

            // 4. Foundry Detail -> Family -> Back returns to #page-foundry
            await page.locator(".af-nav-link[data-route='foundries']").click();
            await page.waitForTimeout(400);
            await page.locator("#af-dir-grid > *").first().click();
            await expect(page.locator("#page-foundry")).toBeVisible();
            await page.waitForTimeout(300);
            await page.locator("#af-foundry-cards .af-font-card").first().click();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.locator("#af-fam-back").click();
            await expect(page.locator("#page-foundry")).toBeVisible();

            // 5. Vault -> Family -> Back returns to #page-about
            await page.locator(".af-nav-link[data-route='about']").click();
            await expect(page.locator("#af-vault-cards .af-font-card").first()).toBeVisible({ timeout: 10_000 });
            await page.locator("#af-vault-cards .af-font-card").first().click();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.locator("#af-fam-back").click();
            await expect(page.locator("#page-about")).toBeVisible();

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-font-page-nav.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("tabs & scroll-spy, styles dedup/blur, variable states, OpenType fixes, posters, about, and details", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);

            // Seed local variable Cairo + Roboto
            const oflDir = path.join(GEN_DIR, "ofl-local");
            expect(fs.existsSync(oflDir)).toBe(true);
            await page.evaluate((p) => window.fontVault.importLocalPaths([p]), oflDir);
            await page.waitForTimeout(400);

            // --- Inter (undownloaded variable Latin) ---
            await openCatalogFamilyByName(page, "Inter");
            await page.waitForTimeout(1200);
            await session.screenshot("q2-font-inter");

            // Styles dedup + ready rows crisp before blurred locked rows
            const interStyles = await page.evaluate(() => {
                const rows = [...document.querySelectorAll("#af-weights-list .af-weight-row")];
                const labels = rows.map((r) => (r.querySelector(".af-weight-meta span")?.textContent || "").trim());
                const uniq = new Set(labels);
                const lockedFlags = rows.map((r) => r.classList.contains("is-locked"));
                const firstLocked = lockedFlags.indexOf(true);
                const activeAfterLocked = firstLocked >= 0 ? lockedFlags.slice(firstLocked).includes(false) : false;
                const lockedHaveBadge = rows
                    .filter((r) => r.classList.contains("is-locked"))
                    .every((r) => /download to preview/i.test(r.textContent || ""));
                const activeNotBlurred = rows
                    .filter((r) => !r.classList.contains("is-locked"))
                    .every((r) => !r.querySelector(".af-weight-spec")?.classList.contains("is-blurred"));
                const countText = document.getElementById("af-fam-styles-count")?.textContent || "";
                const m = countText.match(/(\d+)/);
                return {
                    total: rows.length,
                    unique: uniq.size,
                    activeAfterLocked,
                    lockedCount: lockedFlags.filter(Boolean).length,
                    lockedHaveBadge,
                    activeNotBlurred,
                    displayedCount: m ? Number(m[1]) : -1,
                };
            });
            expect(interStyles.total).toBe(interStyles.unique);
            expect(interStyles.activeAfterLocked).toBe(false);
            expect(interStyles.lockedHaveBadge).toBe(true);
            expect(interStyles.activeNotBlurred).toBe(true);
            expect(interStyles.displayedCount).toBe(interStyles.total);

            // Variable axes visible & disabled when undownloaded
            await expect(page.locator("#af-tester-axes")).toBeVisible();
            await expect(page.locator("#af-tester-axes")).toHaveClass(/is-disabled/);
            await expect(page.locator("#af-axes-container input[type='range']")).toBeDisabled();

            // Sticky tabs & scroll-spy
            expect(await page.locator("#af-fam-tabs .af-fam-tab").count()).toBe(7);
            await page.locator(".af-fam-tab[data-sec='sec-about']").click();
            await page.waitForTimeout(450);
            await expect(page.locator(".af-fam-tab[data-sec='sec-about']")).toHaveClass(/active/);

            await page.evaluate(() => {
                const sc = document.getElementById("page-family");
                const target = document.getElementById("sec-glyphs");
                if (sc && target) sc.scrollTop = target.offsetTop - 90;
            });
            await page.waitForTimeout(250);
            await expect(page.locator(".af-fam-tab[data-sec='sec-glyphs']")).toHaveClass(/active/);

            // OpenType fixes (K-05): no 0/0->%, no Arabic leaks on Latin, Show more toggle when >6
            const otAudit = await page.evaluate(() => {
                const cards = [...document.querySelectorAll("#af-fam-ot-grid .af-ot-card")];
                return cards.map((c) => ({
                    tag: c.dataset.otTag || "",
                    before: c.querySelector(".af-ot-before")?.textContent || "",
                    after: c.querySelector(".af-ot-after")?.textContent || "",
                    beforeFfs: c.querySelector(".af-ot-before")?.style.fontFeatureSettings || "",
                    afterFfs: c.querySelector(".af-ot-after")?.style.fontFeatureSettings || "",
                }));
            });
            for (const c of otAudit) {
                expect(/[\u0600-\u06FF]/.test(c.before + c.after), `Arabic leak on Latin OT card ${c.tag}`).toBe(false);
                if (c.tag === "frac") {
                    expect(c.before).toBe("1/2");
                    expect(c.after).toBe("½");
                }
                expect(c.beforeFfs !== c.afterFfs || c.before !== c.after).toBe(true);
            }
            const moreBtn = page.locator("#af-ot-show-more-btn");
            if (await moreBtn.isVisible().catch(() => false)) {
                const beforeCount = await page.locator("#af-fam-ot-grid .af-ot-card").count();
                await moreBtn.click();
                const expandedCount = await page.locator("#af-fam-ot-grid .af-ot-card").count();
                expect(expandedCount).toBeGreaterThan(beforeCount);
                await moreBtn.click();
                expect(await page.locator("#af-fam-ot-grid .af-ot-card").count()).toBe(beforeCount);
            }

            // Posters: no text overlays, hover adds nothing, and click opens lightbox (Esc closes)
            const posterImgs = page.locator("#af-fam-posters-grid img");
            if ((await posterImgs.count()) > 0) {
                await posterImgs.first().hover();
                await page.waitForTimeout(150);
                const posterText = ((await page.locator("#af-fam-posters-grid").innerText()) || "").trim();
                expect(posterText).toBe("");

                await posterImgs.first().click();
                await expect(page.locator("#af-poster-lightbox")).toBeVisible();
                await expect(page.locator("#af-lb-img")).toBeVisible();
                const lbSrc = await page.locator("#af-lb-img").getAttribute("src");
                expect(Boolean(lbSrc)).toBe(true);
                await page.keyboard.press("Escape");
                await expect(page.locator("#af-poster-lightbox")).toBeHidden();
            }

            // About: no boilerplate, no stacked blank lines, no unfinished ellipsis, foundry != font bio
            await page.waitForTimeout(1000);
            const aboutInfo = await page.evaluate(() => ({
                bio: document.getElementById("af-fam-bio")?.textContent || "",
                foundryVisible: !document.getElementById("af-fam-foundry-about")?.classList.contains("hidden"),
                foundryBio: document.getElementById("af-fam-foundry-bio")?.textContent || "",
            }));
            expect(/\n{3,}/.test(aboutInfo.bio)).toBe(false);
            expect(/typewolf is an independent|fonts here are handpicked|just google/i.test(aboutInfo.bio)).toBe(false);
            expect(/(?:\.\.\.|…)$/.test(aboutInfo.bio.trim())).toBe(false);
            if (aboutInfo.foundryVisible) {
                expect(aboutInfo.foundryBio).not.toBe(aboutInfo.bio);
            }
            await page.locator(".af-fam-tab[data-sec='sec-about']").click();
            await page.waitForTimeout(300);
            await session.screenshot("q2-font-about");

            // --- Montserrat: Show more + OpenType check ---
            await openCatalogFamilyByName(page, "Montserrat");
            await page.waitForTimeout(600);
            const msMore = page.locator("#af-ot-show-more-btn");
            if (await msMore.isVisible().catch(() => false)) {
                const c0 = await page.locator("#af-fam-ot-grid .af-ot-card").count();
                expect(c0).toBe(6);
                await msMore.click();
                expect(await page.locator("#af-fam-ot-grid .af-ot-card").count()).toBeGreaterThan(6);
            }

            // --- Amiri (static Arabic): variable slider must be HIDDEN ---
            await openCatalogFamilyByName(page, "Amiri");
            await page.waitForTimeout(400);
            await expect(page.locator("#af-tester-axes")).toBeHidden();
            const amiriOtTags = await page.evaluate(() =>
                [...document.querySelectorAll("#af-fam-ot-grid .af-ot-card")].map((c) => c.dataset.otTag)
            );
            for (const tag of ["init", "medi", "fina", "rlig"]) {
                // click show more if collapsed
                if (!amiriOtTags.includes(tag) && (await page.locator("#af-ot-show-more-btn").isVisible().catch(() => false))) {
                    await page.locator("#af-ot-show-more-btn").click();
                    break;
                }
            }
            const amiriOtAll = await page.evaluate(() =>
                [...document.querySelectorAll("#af-fam-ot-grid .af-ot-card")].map((c) => c.dataset.otTag)
            );
            for (const tag of ["init", "medi", "fina", "rlig"]) {
                expect(amiriOtAll).toContain(tag);
            }

            // --- Downloaded Variable Arabic font: Cairo (from seeded Vault) ---
            await page.locator(".af-nav-link[data-route='about']").click();
            await expect(page.locator("#af-vault-cards .af-font-card").first()).toBeVisible({ timeout: 10_000 });
            const cairoCard = page.locator("#af-vault-cards .af-font-card", { hasText: "Cairo" }).first();
            await cairoCard.click();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.waitForTimeout(600);
            await session.screenshot("q2-font-cairo-downloaded");

            // Variable slider enabled & updates fontVariationSettings
            await expect(page.locator("#af-tester-axes")).toBeVisible();
            await expect(page.locator("#af-tester-axes")).not.toHaveClass(/is-disabled/);
            const axSlider = page.locator("#af-axes-container input[type='range']");
            await expect(axSlider).toBeEnabled();
            await axSlider.fill("700");
            await axSlider.dispatchEvent("input");
            await page.waitForTimeout(200);
            const fvs = await page.evaluate(() => document.getElementById("af-tester-preview")?.style.fontVariationSettings || "");
            expect(fvs).toContain("700");
            await expect(page.locator("#af-ax-w-val")).toHaveText("700");

            // Glyph map hover + click + weight switch preserves map
            await page.locator(".af-fam-tab[data-sec='sec-glyphs']").click();
            await page.waitForTimeout(700);
            const glyphCats = await page.evaluate(() =>
                [...document.querySelectorAll("#af-glyph-cells .af-glyph-cat-title")].map((e) => e.textContent.trim())
            );
            expect(glyphCats).toContain("Arabic");
            expect(glyphCats).toContain("Uppercase");
            expect(glyphCats).toContain("Lowercase");
            expect(glyphCats).toContain("Numbers");

            const glyphCells = page.locator("#af-glyph-cells .af-glyph-cell");
            expect(await glyphCells.count()).toBeGreaterThan(20);
            const targetGlyph = glyphCells.nth(5);
            const glyphChar = (await targetGlyph.textContent()) || "";
            await targetGlyph.hover();
            await page.waitForTimeout(150);
            await expect(page.locator("#af-glyph-big")).toHaveText(glyphChar);

            const weightSel = page.locator("#af-glyph-weight-select");
            const optCount = await weightSel.locator("option").count();
            if (optCount >= 2) {
                await weightSel.selectOption({ index: 1 });
                await page.waitForTimeout(400);
                expect(await page.locator("#af-glyph-cells .af-glyph-cell").count()).toBeGreaterThan(20);
            }
            await session.screenshot("q2-font-opentype-glyphs");

            // Variable filter parity in Browse
            await page.locator(".af-nav-link[data-route='browse']").click();
            await page.locator("#af-top-search-clear").click().catch(() => {});
            await page.locator("#btn-clear-filters").click().catch(() => {});
            await page.locator("#flt-tech-var").click();
            await page.waitForTimeout(300);
            await page.locator("#af-browse-cards .af-font-card").first().click();
            await expect(page.locator("#page-family")).toBeVisible();
            await page.waitForTimeout(400);
            await expect(page.locator("#af-tester-axes")).toBeVisible();

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-font-page-features.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("Download fetches mirror, shows real faces, does NOT auto-activate; Activate & Deactivate work separately", async () => {
        test.setTimeout(120_000);
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            // Tajawal is a clean Google Fonts Arabic family with direct zip archive mirror
            await openCatalogFamilyByName(page, "Tajawal");

            await expect(page.locator("#af-fam-download-btn")).toBeVisible();
            await expect(page.locator("#af-fam-activate-btn")).toBeDisabled();
            await expect(page.locator("#af-active-pill-text")).toHaveText("Menu");

            // Click Download (must NOT auto-activate)
            await page.locator("#af-fam-download-btn").click();
            await expect(page.locator("#af-fam-activate-btn")).toBeEnabled({ timeout: 60_000 });
            await page.waitForTimeout(400);

            await expect(page.locator("#af-fam-download-btn")).toBeHidden();
            await expect(page.locator("#af-fam-activate-btn")).toHaveText("Activate in Adobe");
            await expect(page.locator("#af-active-pill-text")).toHaveText("Menu");

            // Real downloaded faces rendered without locked rows
            const lockedCount = await page.locator("#af-weights-list .af-weight-row.is-locked").count();
            const activeCount = await page.locator("#af-weights-list .af-weight-row").count();
            expect(activeCount).toBeGreaterThanOrEqual(2);
            expect(lockedCount).toBe(0);

            // Now explicitly Activate -> updates badge to "1 Active" inside sandboxed fake system font dirs
            await page.locator("#af-fam-activate-btn").click();
            await expect(page.locator("#af-fam-activate-btn")).toHaveText("Deactivate in Adobe", { timeout: 15_000 });
            await expect(page.locator("#af-active-pill-text")).toHaveText("1 Active");

            // Deactivate -> returns cleanly to Menu / 0 Active
            await page.locator("#af-fam-activate-btn").click();
            await expect(page.locator("#af-fam-activate-btn")).toHaveText("Activate in Adobe", { timeout: 15_000 });
            await expect(page.locator("#af-active-pill-text")).toHaveText("Menu");

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-font-page-download.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });
});
