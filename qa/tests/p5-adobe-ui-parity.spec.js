const fs = require("fs");
const os = require("os");
const path = require("path");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");

const SHOT_DIR = path.resolve(__dirname, "..", "..", "docs", "ui", "screenshots");

const AR_STYLE_FONTS = [
    "ARStyle_naskh",
    "ARStyle_modern_sans",
    "ARStyle_kufi",
    "ARStyle_ruqah",
    "ARStyle_thuluth",
    "ARStyle_diwani",
    "ARStyle_nastaliq",
    "ARStyle_maghribi",
    "ARStyle_freehand",
    "ARStyle_display_arabic",
];

function ensureShotDir() {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
}

async function waitForVisualSettle(page, extraMs = 500) {
    await page.evaluate(async () => {
        try {
            await document.fonts.ready;
        } catch {
            // ignore
        }
        const imgs = [...document.querySelectorAll("img")].filter((im) => {
            const r = im.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && im.style.display !== "none";
        });
        await Promise.race([
            Promise.all(
                imgs.map((im) =>
                    im.complete
                        ? Promise.resolve()
                        : new Promise((res) => {
                              im.addEventListener("load", res, { once: true });
                              im.addEventListener("error", res, { once: true });
                          })
                )
            ),
            new Promise((res) => setTimeout(res, 2500)),
        ]);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    if (extraMs > 0) await page.waitForTimeout(extraMs);
}

async function saveShot(page, fileName) {
    ensureShotDir();
    const outPath = path.join(SHOT_DIR, fileName);
    await waitForVisualSettle(page, 450);
    await page.screenshot({ path: outPath, fullPage: false });
    return outPath;
}

async function clearFiltersIfVisible(page) {
    const btn = page.locator("#btn-clear-filters");
    if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await page.waitForTimeout(250);
    }
}

async function readCardSpecs(page) {
    return page.evaluate(() =>
        [...document.querySelectorAll("#af-browse-cards .af-font-card .af-fc-specimen")].map((el) => {
            const card = el.closest(".af-font-card");
            const cs = getComputedStyle(el);
            return {
                fid: card?.dataset?.fid || el.dataset.fid || "",
                name: (card?.querySelector(".af-fc-name")?.textContent || "").trim(),
                weightSlot: el.dataset.weightSlot || "",
                fontUrl: el.dataset.fontUrl || "",
                fontWeight: el.style.fontWeight || "",
                fontVariationSettings: el.style.fontVariationSettings || "",
                computedFontWeight: cs.fontWeight,
                computedFvs: cs.fontVariationSettings,
                fontFamily: cs.fontFamily,
                text: (el.textContent || "").trim(),
            };
        })
    );
}

test.describe("P5 — Adobe Fonts UI Parity & Screenshot Audit", () => {
    test("weight-aware previews switch slots, URLs, and variable wght across Light/Regular/Heavy", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "p5" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            await waitForVisualSettle(page, 500);

            // Turn off poster images so specimens are actively loaded and visible
            const chk = page.locator("#chk-show-images");
            if (await chk.isChecked()) {
                await page.locator("#lbl-show-images").click();
                await page.waitForTimeout(300);
            }

            // Collect specs for each weight mode (default -> light -> regular -> heavy)
            const readByMode = async (modeVal) => {
                const btn = page.locator(`[data-prop="weight"] button[data-val="${modeVal}"]`);
                await btn.click();
                await expect(btn).toHaveClass(/active/);
                await waitForVisualSettle(page, 700);
                return readCardSpecs(page);
            };

            const lightSpecs = await readByMode("light");
            const regSpecs = await readByMode("regular");
            const heavySpecs = await readByMode("heavy");

            expect(lightSpecs.length).toBeGreaterThan(10);
            expect(regSpecs.length).toBeGreaterThan(10);
            expect(heavySpecs.length).toBeGreaterThan(10);

            // Slot markers must match each active weight
            expect(lightSpecs.every((s) => s.weightSlot === "l")).toBe(true);
            expect(regSpecs.every((s) => s.weightSlot === "r")).toBe(true);
            expect(heavySpecs.every((s) => s.weightSlot === "b")).toBe(true);

            // Compare overlapping families across Light / Regular / Heavy
            const regByFid = new Map(regSpecs.map((s) => [s.fid, s]));
            const lightByFid = new Map(lightSpecs.map((s) => [s.fid, s]));
            const heavyByFid = new Map(heavySpecs.map((s) => [s.fid, s]));

            let lightVsRegDistinct = 0;
            let heavyVsRegDistinct = 0;
            let lightVsHeavyDistinct = 0;

            for (const [fid, l] of lightByFid.entries()) {
                const r = regByFid.get(fid);
                const h = heavyByFid.get(fid);
                if (r && (l.fontUrl !== r.fontUrl || l.fontVariationSettings !== r.fontVariationSettings || l.fontWeight !== r.fontWeight)) {
                    lightVsRegDistinct++;
                }
                if (h && (l.fontUrl !== h.fontUrl || l.fontVariationSettings !== h.fontVariationSettings || l.fontWeight !== h.fontWeight)) {
                    lightVsHeavyDistinct++;
                }
            }
            for (const [fid, h] of heavyByFid.entries()) {
                const r = regByFid.get(fid);
                if (r && (h.fontUrl !== r.fontUrl || h.fontVariationSettings !== r.fontVariationSettings || h.fontWeight !== r.fontWeight)) {
                    heavyVsRegDistinct++;
                }
            }

            // Also test specifically on a multi-weight variable/static catalog check via fontFamily slot suffix
            expect(lightSpecs.some((s) => s.fontFamily.includes("_l") || s.fontVariationSettings.includes("250") || s.fontUrl)).toBe(true);
            expect(heavySpecs.some((s) => s.fontFamily.includes("_b") || s.fontVariationSettings.includes("800") || s.fontUrl)).toBe(true);

            // Distinct URLs or variable wght values on overlapping families OR across full sample pools
            const lightUrls = new Set(lightSpecs.map((s) => `${s.fontUrl}|${s.fontVariationSettings}|${s.fontWeight}`));
            const heavyUrls = new Set(heavySpecs.map((s) => `${s.fontUrl}|${s.fontVariationSettings}|${s.fontWeight}`));
            const regUrls = new Set(regSpecs.map((s) => `${s.fontUrl}|${s.fontVariationSettings}|${s.fontWeight}`));

            const sampleReport = {
                lightCount: lightSpecs.length,
                regCount: regSpecs.length,
                heavyCount: heavySpecs.length,
                lightVsRegDistinct,
                heavyVsRegDistinct,
                lightVsHeavyDistinct,
                lightSample: lightSpecs.slice(0, 3),
                regSample: regSpecs.slice(0, 3),
                heavySample: heavySpecs.slice(0, 3),
                uniqueLight: lightUrls.size,
                uniqueReg: regUrls.size,
                uniqueHeavy: heavyUrls.size,
            };
            console.log("[P5 weight-aware]", JSON.stringify(sampleReport));

            expect(
                lightVsRegDistinct + heavyVsRegDistinct + lightVsHeavyDistinct,
                `Expected multiple families to switch preview URL or wght across Light/Regular/Heavy. Got ${JSON.stringify(sampleReport)}`
            ).toBeGreaterThanOrEqual(5);

            // Restore Light vs Regular vs Heavy sanity: search a well-known multi-weight family ("Montserrat")
            await page.locator("#af-top-search").fill("Montserrat");
            await page.waitForTimeout(300);
            const mHeavy = (await readCardSpecs(page)).find((s) => s.name.toLowerCase() === "montserrat");
            await page.locator(`[data-prop="weight"] button[data-val="light"]`).click();
            await waitForVisualSettle(page, 600);
            const mLight = (await readCardSpecs(page)).find((s) => s.name.toLowerCase() === "montserrat");
            await page.locator(`[data-prop="weight"] button[data-val="regular"]`).click();
            await waitForVisualSettle(page, 600);
            const mReg = (await readCardSpecs(page)).find((s) => s.name.toLowerCase() === "montserrat");

            if (mLight && mReg && mHeavy) {
                console.log("[P5 Montserrat weights]", { mLight, mReg, mHeavy });
                const distinctMontserrat = new Set([
                    `${mLight.fontUrl}|${mLight.fontVariationSettings}|${mLight.weightSlot}`,
                    `${mReg.fontUrl}|${mReg.fontVariationSettings}|${mReg.weightSlot}`,
                    `${mHeavy.fontUrl}|${mHeavy.fontVariationSettings}|${mHeavy.weightSlot}`,
                ]);
                expect(distinctMontserrat.size).toBe(3);
            }

            const summary = await session.close();
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("sample text preset dropdown works in Grid and List views and manual typing sets Custom", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "p5" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();

            const toggle = page.locator("#af-sample-toggle");
            const menu = page.locator("#af-sample-menu");
            const input = page.locator("#af-sample-input");
            const badge = page.locator("#af-sample-preset-badge");

            await toggle.click();
            await expect(menu).toBeVisible();

            const menuText = (await menu.textContent()) || "";
            // Must list Latin/Adobe presets and Arabic presets
            for (const label of ["English", "Alphabet", "Paragraph", "Numerals & Symbols", "Headlines", "Arabic", "Arabic Alphabet", "Arabic Headlines"]) {
                expect(menuText, `Expected preset "${label}" in #af-sample-menu`).toContain(label);
            }
            const optCount = await menu.locator(".af-sample-opt").count();
            expect(optCount).toBeGreaterThanOrEqual(8);

            // Select "Alphabet" preset -> updates input, badge, and Grid cards
            await menu.locator('.af-sample-opt[data-preset-id="alpha"]').click();
            await expect(menu).toBeHidden();
            const expectedAlpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz";
            await expect(input).toHaveValue(expectedAlpha);
            await expect(badge).toHaveText("Alphabet");

            const gridHasAlpha = await page.evaluate((t) =>
                [...document.querySelectorAll("#af-browse-cards .af-fc-specimen")].some((el) => (el.textContent || "").includes(t)),
                expectedAlpha
            );
            expect(gridHasAlpha).toBe(true);

            // Switch to List view and select "Headlines" preset -> updates List rows
            await page.locator("#btn-mode-list").click();
            await expect(page.locator("#af-browse-cards")).toHaveClass(/is-list/);
            await toggle.click();
            await expect(menu).toBeVisible();
            await menu.locator('.af-sample-opt[data-preset-id="head"]').click();
            await expect(input).toHaveValue("Design Shapes Culture");
            await expect(badge).toHaveText("Headlines");
            const listHasHead = await page.evaluate(() =>
                [...document.querySelectorAll("#af-browse-cards .af-fc-specimen")].some((el) =>
                    (el.textContent || "").includes("Design Shapes Culture")
                )
            );
            expect(listHasHead).toBe(true);

            // Select an Arabic preset -> updates input and shows Arabic text on Arabic cards
            await page.locator("#flt-language").selectOption("AR");
            await page.waitForTimeout(250);
            await toggle.click();
            await expect(menu).toBeVisible();
            await menu.locator('.af-sample-opt[data-preset-id="ar-head"]').click();
            await expect(input).toHaveValue("جماليات الحرف العربي المعاصر");
            await expect(badge).toHaveText("Arabic Headlines");
            const listHasAr = await page.evaluate(() =>
                [...document.querySelectorAll("#af-browse-cards .af-fc-specimen")].some((el) =>
                    (el.textContent || "").includes("جماليات الحرف العربي المعاصر")
                )
            );
            expect(listHasAr).toBe(true);

            // Manual typing switches badge to "Custom"
            await input.fill("My Custom Parity Check 123");
            await expect(badge).toHaveText("Custom");
            const listHasCustom = await page.evaluate(() =>
                [...document.querySelectorAll("#af-browse-cards .af-fc-specimen")].some((el) =>
                    (el.textContent || "").includes("My Custom Parity Check 123")
                )
            );
            expect(listHasCustom).toBe(true);

            const summary = await session.close();
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("10 Arabic style calligraphic fonts load, tiles have zero truncation, extra filters use compact counts, and zero horizontal overflow", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "p5" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();

            // Expand all sidebar filter sections so Arabic style tiles paint & load
            await page.locator("#btn-expand-all").click();
            await waitForVisualSettle(page, 800);

            // Verify all 10 ARStyle_* @font-face entries report status === "loaded"
            const fontStatuses = await page.evaluate(async (expectedFamilies) => {
                await document.fonts.ready;
                const byFamily = new Map();
                for (const ff of document.fonts) {
                    const clean = ff.family.replace(/^["']|["']$/g, "");
                    const prev = byFamily.get(clean);
                    if (prev !== "loaded") byFamily.set(clean, ff.status);
                }
                return expectedFamilies.map((f) => ({ family: f, status: byFamily.get(f) || "missing" }));
            }, AR_STYLE_FONTS);

            console.log("[P5 ARStyle fonts]", JSON.stringify(fontStatuses));
            for (const entry of fontStatuses) {
                expect(entry.status, `Font ${entry.family} must be loaded`).toBe("loaded");
            }

            // Check 10 tiles rendered and zero label overflow / ellipsis truncation
            const tileAudit = await page.evaluate(() => {
                const tiles = [...document.querySelectorAll("#flt-ar-styles .af-ar-tile")];
                return tiles.map((tile) => {
                    const lbl = tile.querySelector(".af-ar-lbl");
                    const cnt = tile.querySelector(".af-ar-cnt");
                    const glyph = tile.querySelector(".af-ar-glyph");
                    const lblCs = lbl ? getComputedStyle(lbl) : null;
                    return {
                        val: tile.dataset.val || "",
                        lblText: lbl?.textContent?.trim() || "",
                        cntText: cnt?.textContent?.trim() || "",
                        lblScrollW: lbl ? lbl.scrollWidth : 0,
                        lblClientW: lbl ? lbl.clientWidth : 0,
                        lblTextOverflow: lblCs?.textOverflow || "",
                        tileScrollW: tile.scrollWidth,
                        tileClientW: tile.clientWidth,
                        glyphFont: glyph ? getComputedStyle(glyph).fontFamily : "",
                    };
                });
            });

            expect(tileAudit.length).toBe(10);
            for (const t of tileAudit) {
                expect(t.lblScrollW, `Tile "${t.val}" label overflows (${t.lblScrollW} > ${t.lblClientW})`).toBeLessThanOrEqual(t.lblClientW + 1);
                expect(t.lblTextOverflow, `Tile "${t.val}" label must not use ellipsis`).not.toBe("ellipsis");
                expect(t.tileScrollW, `Tile "${t.val}" box overflows (${t.tileScrollW} > ${t.tileClientW})`).toBeLessThanOrEqual(t.tileClientW + 1);
            }

            // Verify compact counts on large facets (>= 1000) across the 4 extra filter sections
            const facetAudit = await page.evaluate(() => {
                const sections = ["#flt-ar-styles", "#flt-ar-tech", "#flt-substyles", "#flt-tags"];
                return sections.map((sel) => {
                    const host = document.querySelector(sel);
                    const items = [...(host?.querySelectorAll("button[data-count]") || [])];
                    const largeItems = items
                        .map((b) => ({
                            val: b.dataset.val || "",
                            rawCount: Number(b.dataset.count || 0),
                            shownCount: (b.querySelector(".af-ar-cnt, .af-pill-cnt")?.textContent || "").trim(),
                        }))
                        .filter((x) => x.rawCount >= 1000);
                    return { sel, total: items.length, largeItems };
                });
            });

            console.log("[P5 Facet compact counts]", JSON.stringify(facetAudit));
            let totalLargeChecked = 0;
            for (const sec of facetAudit) {
                expect(sec.total, `${sec.sel} should render options`).toBeGreaterThan(0);
                for (const li of sec.largeItems) {
                    totalLargeChecked++;
                    expect(
                        li.shownCount,
                        `${sec.sel} "${li.val}" (${li.rawCount}) should use compact k count`
                    ).toMatch(/^\d+(\.\d+)?k$/i);
                }
            }
            expect(totalLargeChecked).toBeGreaterThan(0);

            // Check horizontal overflow in Light mode (default viewport, 900x600, 1920x1080)
            const checkNoOverflow = async (label) => {
                const res = await page.evaluate(() => ({
                    scrollWidth: document.documentElement.scrollWidth,
                    innerWidth: window.innerWidth,
                }));
                expect(
                    res.scrollWidth,
                    `Horizontal overflow in ${label}: scrollWidth=${res.scrollWidth} > innerWidth=${res.innerWidth}`
                ).toBeLessThanOrEqual(res.innerWidth + 1);
            };

            await checkNoOverflow("Light default");
            await page.setViewportSize({ width: 900, height: 600 });
            await page.waitForTimeout(200);
            await checkNoOverflow("Light 900x600");
            await page.setViewportSize({ width: 1920, height: 1080 });
            await page.waitForTimeout(200);
            await checkNoOverflow("Light 1920x1080");

            // Switch to Dark mode and check overflow again
            await page.locator("#af-account-btn").click();
            await page.locator("#dd-toggle-theme").click();
            await page.waitForTimeout(300);
            expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");

            await checkNoOverflow("Dark 1920x1080");
            await page.setViewportSize({ width: 900, height: 600 });
            await page.waitForTimeout(200);
            await checkNoOverflow("Dark 900x600");
            await page.setViewportSize({ width: 1400, height: 900 });
            await page.waitForTimeout(200);
            await checkNoOverflow("Dark 1400x900");

            const summary = await session.close();
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("captures all 11 Adobe UI parity audit screenshots", async () => {
        test.setTimeout(180_000);
        ensureShotDir();
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "p5" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();

            // 1. browse-light-grid.png
            await waitForVisualSettle(page, 900);
            await saveShot(page, "browse-light-grid.png");

            // 2. browse-dark-grid.png
            await page.locator("#af-account-btn").click();
            await page.locator("#dd-toggle-theme").click();
            await waitForVisualSettle(page, 600);
            await saveShot(page, "browse-dark-grid.png");

            // Back to Light mode
            await page.locator("#af-account-btn").click();
            await page.locator("#dd-toggle-theme").click();
            await waitForVisualSettle(page, 400);

            // 3. browse-weight-heavy.png (live specimens visible with Heavy weight)
            const chk = page.locator("#chk-show-images");
            if (await chk.isChecked()) {
                await page.locator("#lbl-show-images").click();
                await page.waitForTimeout(300);
            }
            await page.locator('[data-prop="weight"] button[data-val="heavy"]').click();
            await waitForVisualSettle(page, 900);
            await saveShot(page, "browse-weight-heavy.png");
            await clearFiltersIfVisible(page);

            // 4. browse-sample-dropdown.png
            await page.locator("#af-sample-toggle").click();
            await expect(page.locator("#af-sample-menu")).toBeVisible();
            await saveShot(page, "browse-sample-dropdown.png");
            await page.locator("#af-sample-toggle").click();
            await expect(page.locator("#af-sample-menu")).toBeHidden();

            // 5. browse-extra-filters-expanded.png (scrolled sidebar showing AR styles, AR tech, substyles, tags)
            await page.locator("#btn-expand-all").click();
            await waitForVisualSettle(page, 700);
            await page.evaluate(() => {
                const arEl = document.querySelector("#acc-ar-styles");
                if (arEl) arEl.scrollIntoView({ behavior: "instant", block: "start" });
            });
            await saveShot(page, "browse-extra-filters-expanded.png");

            // Collapse extra sections and restore sidebar scroll for clean list shot
            await page.locator("#btn-collapse-all").click();
            await page.evaluate(() => {
                const sb = document.querySelector("#af-sidebar");
                if (sb) sb.scrollTop = 0;
            });

            // Re-enable images for List view parity shot
            if (!(await chk.isChecked())) {
                await page.locator("#lbl-show-images").click();
                await page.waitForTimeout(300);
            }

            // 6. browse-list-view.png
            await page.locator("#btn-mode-list").click();
            await expect(page.locator("#af-browse-cards")).toHaveClass(/is-list/);
            await waitForVisualSettle(page, 900);
            await saveShot(page, "browse-list-view.png");
            await page.locator("#btn-mode-grid").click();

            // 7. home.png
            await page.locator("#btn-home").click();
            await expect(page.locator("#page-home")).toBeVisible();
            await waitForVisualSettle(page, 800);
            await saveShot(page, "home.png");

            // 8. packs.png
            await page.locator(".af-nav-link[data-route='packs']").click();
            await expect(page.locator("#page-packs")).toBeVisible();
            await waitForVisualSettle(page, 800);
            await saveShot(page, "packs.png");

            // 9. foundries.png
            await page.locator(".af-nav-link[data-route='foundries']").click();
            await expect(page.locator("#page-foundries")).toBeVisible();
            await waitForVisualSettle(page, 800);
            await saveShot(page, "foundries.png");

            // 10. family-montserrat.png
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            await page.locator("#af-top-search").fill("Montserrat");
            await page.waitForTimeout(350);
            await page.locator("#af-browse-cards .af-font-card", { hasText: "Montserrat" }).first().click();
            await expect(page.locator("#page-family")).toBeVisible();
            await waitForVisualSettle(page, 1000);
            await saveShot(page, "family-montserrat.png");

            // 11. family-arabic.png (IBM Plex Sans Arabic, fallback Amiri, fallback Cairo)
            await page.locator("#af-fam-back").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            let openedArabic = false;
            for (const q of ["IBM Plex Sans Arabic", "Amiri", "Cairo"]) {
                await page.locator("#af-top-search").fill(q);
                await page.waitForTimeout(350);
                const match = page.locator("#af-browse-cards .af-font-card", { hasText: q }).first();
                if ((await match.count()) > 0) {
                    await match.click();
                    await expect(page.locator("#page-family")).toBeVisible();
                    openedArabic = true;
                    break;
                }
            }
            expect(openedArabic, "Expected to open an Arabic font family page").toBe(true);
            await waitForVisualSettle(page, 1000);
            await saveShot(page, "family-arabic.png");

            const summary = await session.close();
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("posterEnricher v2.1 unit tests: Adobe specimen_images_data-only, Behance placeholder SHA-256 rejection, 5-tier trust sorting, anti-poisoning miss guard, and v6->v7 cache migration", async () => {
        const crypto = require("crypto");
        const Module = require("module");
        const posterPath = path.resolve(__dirname, "../../font-vault/src/main/posterEnricher.js");
        const providersPath = path.resolve(__dirname, "../../font-vault/src/main/posterProviders.js");
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "khototi-poster-test-"));

        const origLoad = Module._load;
        Module._load = function (request, parent, isMain) {
            if (request === "electron") {
                return { app: { getPath: () => tmpDir } };
            }
            return origLoad.apply(this, arguments);
        };
        let posterMod;
        try {
            delete require.cache[posterPath];
            delete require.cache[providersPath];
            posterMod = require(posterPath);
            posterMod.resetCacheForTesting();

            // 1. CACHE_VERSION = 7 migration from v6 (keeps valid /800x400/ Adobe & promo/bing hits; purges headshots, typographica, FontsInUse/Typewolf, empty misses)
            expect(posterMod.CACHE_VERSION).toBe(7);
            const now = Date.now();
            const v6Cache = {
                version: 6,
                entries: {
                    "josefin-sans": {
                        urls: [
                            "https://assets.fonts.adobe.com/800x400/abc123.webp",
                            "https://fontsinuse.com/static/use-media-items/1.jpg",
                            "https://www.typewolf.com/assets/img/sample.png",
                        ],
                        fallbacks: {
                            "https://assets.fonts.adobe.com/800x400/abc123.webp": [
                                "https://assets.fonts.adobe.com/abc123.webp",
                                "https://fontsinuse.com/bad-fb.jpg",
                            ],
                        },
                        source: "adobe_direct",
                        checkedAt: now - 1000,
                    },
                    oswald: {
                        urls: ["https://assets.fonts.adobe.com/800x400/oswald1.webp"],
                        source: "adobe_direct",
                        checkedAt: now - 1000,
                    },
                    inter: {
                        urls: ["https://rsms.me/inter/res/share.png"],
                        source: "foundry_direct",
                        checkedAt: now - 1000,
                    },
                    epilogue: {
                        urls: ["https://cdn.myfonts.net/images/pim/epilogue.png"],
                        source: "bing_color",
                        checkedAt: now - 1000,
                    },
                    exo: {
                        // Non-/800x400/ designer portrait MUST be purged
                        urls: ["https://assets.fonts.adobe.com/EN1uJYZoNKr38ytV8LvwzxnE.webp"],
                        source: "adobe_direct",
                        checkedAt: now - 1000,
                    },
                    arimo: {
                        // 3 valid /800x400/ slides kept, 4th portrait slide purged
                        urls: [
                            "https://assets.fonts.adobe.com/800x400/arimo1.webp",
                            "https://assets.fonts.adobe.com/800x400/arimo2.webp",
                            "https://assets.fonts.adobe.com/800x400/arimo3.webp",
                            "https://assets.fonts.adobe.com/4ugd3hzy5p1rdlzm38rle5eiht5o.webp",
                        ],
                        source: "adobe_direct",
                        checkedAt: now - 1000,
                    },
                    "public-sans": {
                        urls: ["https://typographica.org/wp-content/uploads/2020/12/public-overlay-libre-franklin.png"],
                        source: "ddg_search",
                        checkedAt: now - 1000,
                    },
                    montserrat: { urls: [], source: "none", checkedAt: now - 1000 },
                    "only-excluded": { urls: ["https://typewolf.com/site-thumbs/foo.jpg"], source: "bing_color", checkedAt: now - 1000 },
                },
            };
            const { data: migrated, migrated: wasMigrated } = posterMod.migrateCacheData(v6Cache, now);
            expect(wasMigrated).toBe(true);
            expect(migrated.version).toBe(7);
            expect(Object.keys(migrated.entries).sort()).toEqual(["arimo", "epilogue", "inter", "josefin-sans", "oswald"]);
            expect(migrated.entries["josefin-sans"].urls).toEqual(["https://assets.fonts.adobe.com/800x400/abc123.webp"]);
            expect(migrated.entries["josefin-sans"].fallbacks["https://assets.fonts.adobe.com/800x400/abc123.webp"]).toEqual([
                "https://assets.fonts.adobe.com/abc123.webp",
            ]);
            expect(migrated.entries.arimo.urls).toEqual([
                "https://assets.fonts.adobe.com/800x400/arimo1.webp",
                "https://assets.fonts.adobe.com/800x400/arimo2.webp",
                "https://assets.fonts.adobe.com/800x400/arimo3.webp",
            ]);
            expect(migrated.entries.exo).toBeUndefined();
            expect(migrated.entries["public-sans"]).toBeUndefined();
            expect(migrated.entries.montserrat).toBeUndefined();
            expect(migrated.entries["only-excluded"]).toBeUndefined();

            // 2. Adobe specimen_images_data-only extraction (rejects profile_image_url & logo_url even when array is [])
            const montCtx = posterMod.buildFontContext({ family: "Montserrat", slug: "montserrat" });
            const adobeHtml = `
                <html><head><title>Montserrat | Adobe Fonts</title></head><body>
                <script>
                    window.__DATA__ = {
                        "profile_image_url": "https://assets.fonts.adobe.com/EN1uJYZoNKr38ytV8LvwzxnE.webp",
                        "logo_url": "https://assets.fonts.adobe.com/some-logo.webp",
                        "specimen_images_data": [
                            {"key":"sUSvReouRLtiEUGJyLcAiQRp","type":"png","url":"https://assets.fonts.adobe.com/sUSvReouRLtiEUGJyLcAiQRp.webp","url_largest":"https://assets.fonts.adobe.com/800x400/sUSvReouRLtiEUGJyLcAiQRp.webp"},
                            {"key":"pKV6N5JPCUuv1s8cQX8krvnD","type":"png","url":"https://assets.fonts.adobe.com/pKV6N5JPCUuv1s8cQX8krvnD.webp"}
                        ]
                    };
                </script>
                <img src="https://assets.fonts.adobe.com/4ugd3hzy5p1rdlzm38rle5eiht5o.webp">
                </body></html>
            `;
            const adobeParsed = posterMod.parseAdobeFontsAssets(adobeHtml, montCtx, "https://fonts.adobe.com/fonts/montserrat");
            expect(adobeParsed.titleMatched).toBe(true);
            expect(adobeParsed.urls).toEqual([
                "https://assets.fonts.adobe.com/800x400/sUSvReouRLtiEUGJyLcAiQRp.webp",
                "https://assets.fonts.adobe.com/800x400/pKV6N5JPCUuv1s8cQX8krvnD.webp",
            ]);
            expect(adobeParsed.fallbacks["https://assets.fonts.adobe.com/800x400/sUSvReouRLtiEUGJyLcAiQRp.webp"]).toEqual([
                "https://assets.fonts.adobe.com/sUSvReouRLtiEUGJyLcAiQRp.webp",
            ]);

            const exoCtx = posterMod.buildFontContext({ family: "Exo", slug: "exo" });
            const exoHtml = `
                <html><head><title>Exo | Adobe Fonts</title></head><body>
                <script>
                    window.__DATA__ = {
                        "profile_image_url": "https://assets.fonts.adobe.com/EN1uJYZoNKr38ytV8LvwzxnE.webp",
                        "specimen_images_data": []
                    };
                </script>
                </body></html>
            `;
            const exoParsed = posterMod.parseAdobeFontsAssets(exoHtml, exoCtx, "https://fonts.adobe.com/fonts/exo");
            expect(exoParsed.titleMatched).toBe(true);
            expect(exoParsed.urls).toEqual([]);

            // 3. Exact Behance placeholder SHA-256 / byte rejection (6243 B & 3727 B, even on HTTP 200)
            expect(posterMod.BEHANCE_PLACEHOLDER_FINGERPRINTS).toEqual([
                { bytes: 6243, sha256: "b93335f60b26a80be66daf25144033e4b09b1abeee9812c56dbdcb2cb334952c" },
                { bytes: 3727, sha256: "cca810ed1fdc92fafb262e6fd9296a6e2675343c9d69e556e139d72bbd009358" },
            ]);
            const makeHeaders = (obj) => ({ get: (k) => obj[String(k).toLowerCase()] ?? null });
            const buf6243 = Buffer.alloc(6243, 1);
            const buf3727 = Buffer.alloc(3727, 2);

            const makeBehFetch = (mode) => async (url, init = {}) => {
                if (mode === "ph6243_200") {
                    if (init.method === "HEAD") {
                        return { ok: true, status: 200, headers: makeHeaders({ "content-type": "image/png", "content-length": "6243" }) };
                    }
                    return { ok: true, status: 200, arrayBuffer: async () => buf6243 };
                }
                if (mode === "ph3727_200") {
                    if (init.method === "HEAD") {
                        return { ok: true, status: 200, headers: makeHeaders({ "content-type": "image/png", "content-length": "3727" }) };
                    }
                    return { ok: true, status: 200, arrayBuffer: async () => buf3727 };
                }
                if (mode === "real6243_png") {
                    if (init.method === "HEAD") {
                        return { ok: true, status: 200, headers: makeHeaders({ "content-type": "image/png", "content-length": "6243" }) };
                    }
                    return { ok: true, status: 200, arrayBuffer: async () => Buffer.alloc(6243, 9) };
                }
                if (mode === "404") {
                    return { ok: false, status: 404, headers: makeHeaders({ "content-type": "image/png" }) };
                }
                if (mode === "valid_webp") {
                    return { ok: true, status: 200, headers: makeHeaders({ "content-type": "image/webp", "content-length": "42000" }) };
                }
                throw new Error("Simulated timeout");
            };

            const mockHash = (buf) => {
                if (buf.equals(buf6243)) return "b93335f60b26a80be66daf25144033e4b09b1abeee9812c56dbdcb2cb334952c";
                if (buf.equals(buf3727)) return "cca810ed1fdc92fafb262e6fd9296a6e2675343c9d69e556e139d72bbd009358";
                return crypto.createHash("sha256").update(buf).digest("hex");
            };

            const behOrig = "https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/9c8676130165747.617a346929d69.jpg";
            const behFs = "https://mir-s3-cdn-cf.behance.net/project_modules/fs/9c8676130165747.617a346929d69.jpg";
            expect(posterMod.getBehanceFallbackUrls(behOrig)).toEqual([
                behOrig,
                "https://mir-s3-cdn-cf.behance.net/project_modules/1400/9c8676130165747.617a346929d69.jpg",
                behFs,
            ]);

            expect((await posterMod.verifyBehanceCandidateUrl(behOrig, { fetchFn: makeBehFetch("ph6243_200"), hashFn: mockHash }))).toMatchObject({
                ok: false,
                reason: "behance_placeholder",
            });
            expect((await posterMod.verifyBehanceCandidateUrl(behFs, { fetchFn: makeBehFetch("ph3727_200"), hashFn: mockHash }))).toMatchObject({
                ok: false,
                reason: "behance_placeholder",
            });
            expect((await posterMod.verifyBehanceCandidateUrl(behOrig, { fetchFn: makeBehFetch("real6243_png"), hashFn: mockHash }))).toMatchObject({
                ok: true,
                reason: "verified_png",
            });
            expect((await posterMod.verifyBehanceCandidateUrl(behOrig, { fetchFn: makeBehFetch("404") }))).toMatchObject({
                ok: false,
                reason: "http_404",
            });
            expect((await posterMod.verifyBehanceCandidateUrl(behOrig, { fetchFn: makeBehFetch("valid_webp") }))).toMatchObject({
                ok: true,
                reason: "head_ok",
            });
            expect((await posterMod.verifyBehanceCandidateUrl(behOrig, { fetchFn: makeBehFetch("timeout") }))).toMatchObject({
                ok: true,
                reason: "transient_keep",
            });
            let nonBehCalled = false;
            expect(
                await posterMod.verifyBehanceCandidateUrl("https://cdn.myfonts.net/images/pim/foo.png", {
                    fetchFn: async () => {
                        nonBehCalled = true;
                        throw new Error("should not call");
                    },
                })
            ).toMatchObject({ ok: true, reason: "non_behance_passthrough" });
            expect(nonBehCalled).toBe(false);

            // 4. 5-tier trust sorting + typographica/ilovetypography/fontsinuse/typewolf/bad-pattern rejection
            const interCtx = posterMod.buildFontContext({
                family: "Inter",
                foundry: "Rasmus Andersson",
                foundryUrl: "https://rsms.me/inter/",
            });
            const t0Foundry = posterMod.scoreAndFilterCandidate(
                { imgUrl: "https://rsms.me/inter/res/share.png", pageUrl: "https://rsms.me/inter/", title: "Inter Typeface", w: 1200, h: 630 },
                interCtx,
                "bing_color"
            );
            const t1MyFontsColor = posterMod.scoreAndFilterCandidate(
                { imgUrl: "https://cdn.myfonts.net/images/pim/inter.png", pageUrl: "https://www.myfonts.com/collections/inter-font", title: "Inter Font", w: 1200, h: 600 },
                interCtx,
                "bing_color"
            );
            const t1MyFontsYandex = posterMod.scoreAndFilterCandidate(
                { imgUrl: "https://cdn.myfonts.net/images/pim/inter2.png", pageUrl: "https://www.myfonts.com/collections/inter-font", title: "Inter Font", w: 1200, h: 600 },
                interCtx,
                "yandex_search"
            );
            const t2BehanceColor = posterMod.scoreAndFilterCandidate(
                { imgUrl: "https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/inter1.jpg", pageUrl: "https://www.behance.net/gallery/1/Inter-Type-Specimen", title: "Inter Type Specimen :: Behance", w: 1400, h: 900 },
                interCtx,
                "bing_color"
            );
            const t2BehanceYandex = posterMod.scoreAndFilterCandidate(
                { imgUrl: "https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/inter2.jpg", pageUrl: "https://www.behance.net/gallery/2/Inter-Type-Specimen", title: "Inter Type Specimen :: Behance", w: 1400, h: 900 },
                interCtx,
                "yandex_search"
            );
            const t3Craft = posterMod.scoreAndFilterCandidate(
                { imgUrl: "https://www.fontspace.com/img/inter-poster.jpg", pageUrl: "https://www.fontspace.com/inter-font", title: "Inter Font by Rasmus Andersson", w: 1200, h: 600 },
                interCtx,
                "bing_color"
            );
            expect(t0Foundry.trustTier).toBe(0);
            expect(t1MyFontsColor.trustTier).toBe(1);
            expect(t2BehanceColor.trustTier).toBe(2);
            expect(t3Craft.trustTier).toBe(3);
            expect(t0Foundry.score).toBeGreaterThan(t1MyFontsColor.score);
            expect(t1MyFontsColor.score).toBeGreaterThan(t1MyFontsYandex.score);
            expect(t1MyFontsYandex.score).toBeGreaterThan(t2BehanceColor.score);
            expect(t2BehanceColor.score).toBeGreaterThan(t2BehanceYandex.score);
            expect(t2BehanceYandex.score).toBeGreaterThan(t3Craft.score);

            // Review blogs & expanded bad patterns strictly rejected
            expect(posterMod.isExcludedBlogUrl("https://typographica.org/wp-content/uploads/2020/12/public-overlay-libre-franklin.png")).toBe(true);
            expect(posterMod.isExcludedBlogUrl("https://ilovetypography.com/2024/inter-review/")).toBe(true);
            expect(
                posterMod.scoreAndFilterCandidate(
                    { imgUrl: "https://typographica.org/wp-content/uploads/2020/12/public-overlay-libre-franklin.png", pageUrl: "https://typographica.org/typeface-reviews/inter/", title: "Inter Typeface", w: 1200, h: 800 },
                    interCtx,
                    "ddg_search"
                )
            ).toBeNull();
            expect(
                posterMod.scoreAndFilterCandidate(
                    { imgUrl: "https://ilovetypography.com/img/inter-specimen.jpg", pageUrl: "https://ilovetypography.com/inter/", title: "Inter Typeface", w: 1200, h: 800 },
                    interCtx,
                    "ddg_search"
                )
            ).toBeNull();
            for (const badUrl of [
                "https://cdn.example.com/profile_image_123.jpg",
                "https://cdn.example.com/designer-headshot.jpg",
                "https://cdn.example.com/font-overlay-compare.png",
                "https://cdn.example.com/inter-vs-roboto.png",
                "https://cdn.example.com/glyph_table.png",
                "https://cdn.example.com/charmap.png",
            ]) {
                expect(posterMod.isBadImageUrl(badUrl), badUrl).toBe(true);
            }

            // 5. Anti-poisoning miss guard + DDG HTTP 202 immediate 2-min throttle (never calls r2)
            posterMod.resetCacheForTesting();
            let ddgCalls = 0;
            const makeYandexEntities = (n) => {
                const entities = {};
                for (let i = 0; i < n; i++) {
                    entities[`e${i}`] = {
                        alt: `Unrelated photo ${i}`,
                        origUrl: `https://example.org/unrelated-${i}.jpg`,
                        origWidth: 800,
                        origHeight: 600,
                        snippet: { title: `Unrelated ${i}`, url: `https://example.org/p/${i}` },
                    };
                }
                return `<div data-state="${JSON.stringify({ initialState: { serpList: { items: { entities } } } }).replace(/"/g, "&quot;")}"></div>`;
            };
            const yandexOnlyFetch = async (url) => {
                if (url.includes("fonts.adobe.com")) return { ok: false, status: 404, text: async () => "" };
                if (url.includes("bing.com")) return { ok: false, status: 429, text: async () => "Rate limited" };
                if (url.includes("duckduckgo.com")) {
                    ddgCalls++;
                    return { ok: true, status: 202, text: async () => '<html>vqd="4-abc"</html>' };
                }
                if (url.includes("yandex.com")) return { ok: true, status: 200, text: async () => makeYandexEntities(30) };
                return { ok: false, status: 404, text: async () => "" };
            };
            const poisonRes = await posterMod.fetchVerifiedPostersForFont(
                { canonicalId: "yandex-only-miss", family: "Zeta Missing Font", foundry: "Test Foundry" },
                { fetchFn: yandexOnlyFetch, bypassRetryBackoff: true }
            );
            expect(ddgCalls).toBe(1); // Must stop on HTTP 202 without issuing r2
            expect(posterMod.isProviderCoolingDown("ddg")).toBe(true);
            const ddgRemainingMs = posterMod.getProviderStates().ddg.disabledUntil - Date.now();
            expect(ddgRemainingMs).toBeLessThanOrEqual(2 * 60 * 1000 + 5000);
            expect(poisonRes.source).toBe("deferred_throttled");
            posterMod.flushSaveCache();
            const cacheFile = path.join(tmpDir, "poster_cache.json");
            if (fs.existsSync(cacheFile)) {
                const disk = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
                expect(disk.entries?.["yandex-only-miss"]).toBeUndefined();
            }

            // When Bing Color AND DDG both succeed with rawCount >= 5 and 0 matches, 24h miss IS cacheable
            posterMod.resetCacheForTesting();
            const makeBingRaw = (n) =>
                Array.from({ length: n }, (_, i) =>
                    `<a m="${JSON.stringify({ murl: `https://example.org/u${i}.jpg`, purl: `https://example.org/${i}`, t: `Other ${i}`, w: 800, h: 600 }).replace(/"/g, "&quot;")}"></a>`
                ).join("");
            const makeDdgRaw = (n) =>
                JSON.stringify({
                    results: Array.from({ length: n }, (_, i) => ({
                        title: `Other ${i}`,
                        url: `https://example.org/${i}`,
                        image: `https://example.org/d${i}.jpg`,
                        width: 800,
                        height: 600,
                    })),
                });
            const verifiedMissFetch = async (url) => {
                if (url.includes("fonts.adobe.com")) return { ok: false, status: 404, text: async () => "" };
                if (url.includes("bing.com")) return { ok: true, status: 200, text: async () => makeBingRaw(10) };
                if (url.includes("duckduckgo.com/i.js")) return { ok: true, status: 200, text: async () => makeDdgRaw(10) };
                if (url.includes("duckduckgo.com")) return { ok: true, status: 200, text: async () => '<html>vqd="4-ok"</html>' };
                if (url.includes("yandex.com")) return { ok: true, status: 200, text: async () => makeYandexEntities(10) };
                return { ok: false, status: 404, text: async () => "" };
            };
            const realMissRes = await posterMod.fetchVerifiedPostersForFont(
                { canonicalId: "verified-empty-font", family: "Omega Empty Font", foundry: "Test Foundry" },
                { fetchFn: verifiedMissFetch, bypassRetryBackoff: true }
            );
            expect(realMissRes.source).toBe("none");
            posterMod.flushSaveCache();
            expect(JSON.parse(fs.readFileSync(cacheFile, "utf8")).entries?.["verified-empty-font"]).toMatchObject({
                urls: [],
                source: "none",
            });

            // 6. Yandex thumbnail exemption preserved & FontsInUse/Typewolf excluded in DDG/Yandex/Bing
            const ddgParsed = posterMod.parseDdgResults(
                {
                    results: [
                        {
                            title: "Inter Type Specimen Poster :: Behance",
                            url: "https://www.behance.net/gallery/123456/Inter-Type-Specimen",
                            image: "https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/aaa111.jpg",
                            thumbnail: "https://tse1.mm.bing.net/th/id/OIP.inter-thumb?pid=Api",
                            width: 1400,
                            height: 950,
                        },
                        {
                            title: "Inter in use - Fonts In Use",
                            url: "https://fontsinuse.com/typefaces/41094/inter",
                            image: "https://assets.fontsinuse.com/static/use-media-items/1/inter.jpg",
                            width: 1200,
                            height: 800,
                        },
                        {
                            title: "Inter Font Pairing - Typewolf",
                            url: "https://www.typewolf.com/inter",
                            image: "https://www.typewolf.com/assets/inter.jpg",
                            width: 1200,
                            height: 800,
                        },
                        {
                            title: "Inter Font Pin",
                            url: "https://www.pinterest.com/pin/999/",
                            image: "https://i.pinimg.com/originals/aa/bb/cc.jpg",
                            width: 1000,
                            height: 1500,
                        },
                    ],
                },
                interCtx
            );
            expect(ddgParsed.candidates.map((c) => c.url)).toEqual([
                "https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/aaa111.jpg",
            ]);
            expect(ddgParsed.fallbacks["https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/aaa111.jpg"]).toEqual([
                "https://tse1.mm.bing.net/th/id/OIP.inter-thumb?pid=Api",
            ]);

            const yandexHtml = `<div data-state="${JSON.stringify({
                initialState: {
                    serpList: {
                        items: {
                            entities: {
                                a: {
                                    alt: "Inter Type Specimen :: Behance",
                                    origUrl: "https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/bbb222.jpg",
                                    origWidth: 1600,
                                    origHeight: 1000,
                                    image: "//avatars.mds.yandex.net/i?id=test-thumb",
                                    snippet: {
                                        title: "Inter Type Specimen :: Behance",
                                        url: "https://www.behance.net/gallery/555/Inter-Type-Specimen",
                                    },
                                },
                                b: {
                                    alt: "Inter - Fonts In Use",
                                    origUrl: "https://fontsinuse.com/foo.jpg",
                                    origWidth: 1600,
                                    origHeight: 1000,
                                    snippet: { title: "Inter", url: "https://fontsinuse.com/typefaces/1/inter" },
                                },
                            },
                        },
                    },
                },
            }).replace(/"/g, "&quot;")}"></div>`;
            const yParsed = posterMod.parseYandexHtml(yandexHtml, interCtx);
            expect(yParsed.candidates.map((c) => c.url)).toEqual([
                "https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/bbb222.jpg",
            ]);
            expect(yParsed.fallbacks["https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/bbb222.jpg"]).toEqual([
                "https://avatars.mds.yandex.net/i?id=test-thumb",
            ]);

            // 7. Bing-Color-first waterfall: short-circuits on valid Bing Color poster; falls back to Adobe specimen_images_data only when Bing returns 0 verified posters
            posterMod.resetCacheForTesting();
            const calledProvidersA = [];
            const bingPrimaryFetch = async (url) => {
                if (url.includes("bing.com")) {
                    calledProvidersA.push("bing");
                    const items = [
                        `<a m="${JSON.stringify({ murl: "https://cdn.myfonts.net/images/pim/mono-hero.png", purl: "https://www.myfonts.com/collections/montserrat-font", t: "Montserrat Font", w: 1200, h: 600 }).replace(/"/g, "&quot;")}"></a>`,
                    ];
                    return { ok: true, status: 200, text: async () => items.join("") };
                }
                if (url.includes("fonts.adobe.com")) calledProvidersA.push("adobe");
                if (url.includes("duckduckgo.com")) calledProvidersA.push("ddg");
                if (url.includes("yandex.com")) calledProvidersA.push("yandex");
                if (url.includes("foundry.example")) calledProvidersA.push("foundry");
                return { ok: false, status: 404, text: async () => "" };
            };
            const primaryRes = await posterMod.fetchVerifiedPostersForFont(
                { canonicalId: "bing-first-ok", family: "Montserrat", foundry: "Indian Type Foundry", foundryUrl: "https://foundry.example/montserrat" },
                { fetchFn: bingPrimaryFetch, bypassRetryBackoff: true }
            );
            expect(primaryRes.source).toBe("bing_color");
            expect(primaryRes.urls).toEqual(["https://cdn.myfonts.net/images/pim/mono-hero.png"]);
            expect(calledProvidersA).not.toContain("adobe");
            expect(calledProvidersA).not.toContain("foundry");
            expect(calledProvidersA).not.toContain("ddg");
            expect(calledProvidersA).not.toContain("yandex");

            // When Bing Color only returns a Behance placeholder, it excludes it and falls back to Adobe specimen_images_data
            posterMod.resetCacheForTesting();
            const calledProvidersB = [];
            const bingPlaceholderFetch = async (url, init = {}) => {
                if (url.includes("bing.com")) {
                    calledProvidersB.push("bing");
                    const item = `<a m="${JSON.stringify({ murl: behOrig, purl: "https://www.behance.net/gallery/1/Montserrat-Type-Specimen", t: "Montserrat Type Specimen :: Behance", w: 1400, h: 900 }).replace(/"/g, "&quot;")}"></a>`;
                    return { ok: true, status: 200, text: async () => item };
                }
                if (url.includes("mir-s3-cdn-cf.behance.net")) {
                    return { ok: false, status: 404, headers: makeHeaders({ "content-type": "image/png", "content-length": "6243" }) };
                }
                if (url.includes("fonts.adobe.com")) {
                    calledProvidersB.push("adobe");
                    return { ok: true, status: 200, text: async () => adobeHtml };
                }
                if (url.includes("duckduckgo.com")) calledProvidersB.push("ddg");
                if (url.includes("yandex.com")) calledProvidersB.push("yandex");
                return { ok: false, status: 404, text: async () => "" };
            };
            const fallbackRes = await posterMod.fetchVerifiedPostersForFont(
                { canonicalId: "bing-ph-fallback", family: "Montserrat", slug: "montserrat", foundry: "Indian Type Foundry" },
                { fetchFn: bingPlaceholderFetch, bypassRetryBackoff: true }
            );
            expect(fallbackRes.source).toBe("adobe_direct");
            expect(fallbackRes.urls).toEqual([
                "https://assets.fonts.adobe.com/800x400/sUSvReouRLtiEUGJyLcAiQRp.webp",
                "https://assets.fonts.adobe.com/800x400/pKV6N5JPCUuv1s8cQX8krvnD.webp",
            ]);
            expect(calledProvidersB).toContain("bing");
            expect(calledProvidersB).toContain("adobe");
            expect(calledProvidersB).not.toContain("ddg");
            expect(calledProvidersB).not.toContain("yandex");
        } finally {
            if (posterMod?.resetCacheForTesting) posterMod.resetCacheForTesting();
            Module._load = origLoad;
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test("QA regressions: Browse/Detail variable font counts match (Option B) and list filmstrip images stay 144px", async () => {
        // Live UI: Browse vs Family Detail counts match for Montserrat (20) and Alan Sans (8), and list filmstrip imgs <= 146px
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "p5" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();

            for (const { name, expected } of [
                { name: "Montserrat", expected: 20 },
                { name: "Alan Sans", expected: 8 },
            ]) {
                await page.locator("#af-top-search").fill(name);
                await page.waitForTimeout(300);
                const card = page.locator("#af-browse-cards .af-font-card", { hasText: name }).first();
                const browseMeta = (await card.locator(".af-fc-foundry").textContent()) || "";
                expect(browseMeta, `Browse count for ${name}`).toMatch(new RegExp(`\\b${expected}\\s+fonts\\b`, "i"));
                await card.click();
                await expect(page.locator("#page-family")).toBeVisible();
                await page.waitForTimeout(450);
                const detailMeta = (await page.locator("#af-fam-styles-count").textContent()) || "";
                expect(detailMeta, `Detail count for ${name}`).toMatch(new RegExp(`\\b${expected}\\s+fonts\\b`, "i"));
                await page.locator("#af-fam-back").click();
                await expect(page.locator("#page-browse")).toBeVisible();
            }

            // Switch to List view and verify filmstrip img CSS lock (never stretches past 144px)
            await page.locator("#af-top-search").fill("Montserrat");
            await page.waitForTimeout(300);
            await page.locator("#btn-mode-list").click();
            await expect(page.locator("#af-browse-cards")).toHaveClass(/is-list/);
            await waitForVisualSettle(page, 600);
            const stripImgWidths = await page.evaluate(() => {
                // Verify computed rule directly AND any live rendered strip imgs
                const tmp = document.createElement("div");
                tmp.className = "af-list-thumbs-strip";
                tmp.style.cssText = "position:fixed;top:-9999px;left:-9999px;width:900px;";
                const probe = document.createElement("img");
                probe.src = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="500"></svg>');
                tmp.appendChild(probe);
                document.body.appendChild(tmp);
                const probeW = probe.getBoundingClientRect().width;
                const liveWidths = [...document.querySelectorAll(".af-list-thumbs-strip img")].map(
                    (el) => el.getBoundingClientRect().width
                );
                tmp.remove();
                return { probeW, liveWidths };
            });
            expect(stripImgWidths.probeW).toBeLessThanOrEqual(146);
            for (const w of stripImgWidths.liveWidths) {
                expect(w).toBeLessThanOrEqual(146);
            }

            const summary = await session.close();
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });
});
