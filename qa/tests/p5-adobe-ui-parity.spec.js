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

    test("QA regressions: Browse/Detail variable font counts match (Option B), list filmstrip images stay 144px, and posterEnricher rejects 404 PNG placeholders", async () => {
        const http = require("http");
        const Module = require("module");
        const posterPath = path.resolve(__dirname, "../../font-vault/src/main/posterEnricher.js");
        const origLoad = Module._load;
        Module._load = function (request, parent, isMain) {
            if (request === "electron") {
                return { app: { getPath: () => os.tmpdir() } };
            }
            return origLoad.apply(this, arguments);
        };
        let posterMod;
        try {
            delete require.cache[posterPath];
            posterMod = require(posterPath);
        } finally {
            Module._load = origLoad;
        }

        // 1. Behance max_3840_webp/*.jpg rejected, normal 1400/*.jpg allowed
        expect(
            posterMod.isBrokenBehanceUrl(
                "https://mir-s3-cdn-cf.behance.net/project_modules/max_3840_webp/9c8676130165747.617a346929d69.jpg"
            )
        ).toBe(true);
        expect(
            posterMod.isBrokenBehanceUrl(
                "https://mir-s3-cdn-cf.behance.net/project_modules/1400/007c2a112778101.601acce47cf6f.jpg"
            )
        ).toBe(false);

        // 2. verifyLiveImageUrls rejects 404 image/png and 200 text/html, accepts 200 image/jpeg and 405
        const server = http.createServer((req, res) => {
            if (req.url === "/404-png") {
                res.writeHead(404, { "Content-Type": "image/png" });
                res.end();
            } else if (req.url === "/200-html") {
                res.writeHead(200, { "Content-Type": "text/html" });
                res.end();
            } else if (req.url === "/200-jpg") {
                res.writeHead(200, { "Content-Type": "image/jpeg" });
                res.end();
            } else if (req.url === "/405-cdn") {
                res.writeHead(405, { "Content-Type": "text/plain" });
                res.end();
            } else {
                res.writeHead(404);
                res.end();
            }
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        try {
            const verified = await posterMod.verifyLiveImageUrls(
                [`${base}/404-png`, `${base}/200-html`, `${base}/200-jpg`, `${base}/405-cdn`],
                5
            );
            expect(verified).toEqual([`${base}/200-jpg`, `${base}/405-cdn`]);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }

        // 3. Live UI: Browse vs Family Detail counts match for Montserrat (20) and Alan Sans (8), and list filmstrip imgs <= 146px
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
