const path = require("path");
const { test, expect } = require("@playwright/test");
const { launchApp } = require("../helpers/electronApp");

const REPORT_DIR = path.join(__dirname, "..", "test-results", "signals");

const KNOWN_ARABIC_FAMILIES = [
    "Cairo",
    "Alexandria",
    "Amiri",
    "Tajawal",
    "IBM Plex Sans Arabic",
    "Noto Sans Arabic",
    "Noto Kufi Arabic",
    "Noto Naskh Arabic",
    "Readex Pro",
    "Vazirmatn",
    "Rubik",
    "Mada",
    "Almarai",
];

const HOME_GLOBAL_FORBIDDEN_ARABIC = [
    "Cairo",
    "Alexandria",
    "Amiri",
    "Tajawal",
    "IBM Plex Sans Arabic",
    "Vazirmatn",
    "Mada",
    "Almarai",
    "Noto Sans Arabic",
    "Rubik",
];

const EXPECTED_TOP_GLOBAL_HINTS = [
    "Geist",
    "Inter",
    "Mona Sans",
    "Satoshi",
    "Helvetica",
];

const EXPECTED_TOP_ARABIC_HINTS = [
    "Cairo",
    "Alexandria",
    "IBM Plex Sans Arabic",
    "Tajawal",
    "Mada",
    "Vazirmatn",
];

const ARABIC_UNICODE_RE = /[\u0600-\u06FF]/;

test.describe("Q2 — v9 Ranking Order & Strict Arabic Placement", () => {
    test("default Browse Page 1 (ALL, Featured, empty search) has 0 Arabic fonts and strong global featured ordering", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            await expect(page.locator("#flt-language")).toHaveValue("ALL");
            await expect(page.locator("#af-sort")).toHaveValue("featured");
            await page.waitForTimeout(300);

            const cardsData = await page.evaluate(() => {
                const cards = [...document.querySelectorAll("#af-browse-cards .af-font-card")];
                return cards.map((c) => ({
                    name: (c.querySelector(".af-fc-name")?.textContent || "").trim(),
                    specimen: (c.querySelector(".af-fc-specimen")?.textContent || "").trim(),
                    foundryMeta: (c.querySelector(".af-fc-foundry")?.textContent || "").trim(),
                }));
            });

            expect(cardsData.length).toBeGreaterThanOrEqual(24);

            const names = cardsData.map((c) => c.name);
            const namesLower = new Set(names.map((n) => n.toLowerCase()));
            console.log("PAGE1_FEATURED_TITLES:", JSON.stringify(names));
            console.log("PAGE1_FEATURED_META:", JSON.stringify(cardsData.map((c) => `${c.name} [${c.foundryMeta}]`)));

            // 0 Arabic Unicode in titles or specimens
            const arabicScriptHits = cardsData.filter(
                (c) => ARABIC_UNICODE_RE.test(c.name) || ARABIC_UNICODE_RE.test(c.specimen)
            );
            expect(arabicScriptHits, `Unexpected Arabic script cards on default Page 1: ${JSON.stringify(arabicScriptHits)}`).toHaveLength(0);

            // 0 known Arabic families in default Page 1
            const knownArHits = KNOWN_ARABIC_FAMILIES.filter((fam) => namesLower.has(fam.toLowerCase()));
            expect(knownArHits, `Unexpected known Arabic families on default Page 1: ${JSON.stringify(knownArHits)}`).toHaveLength(0);

            // Strong global featured ordering check
            const globalHintHits = EXPECTED_TOP_GLOBAL_HINTS.filter((fam) => namesLower.has(fam.toLowerCase()));
            expect(globalHintHits.length, `Expected top global families among Page 1 (${names.slice(0, 12).join(", ")})`).toBeGreaterThanOrEqual(1);

            await session.screenshot("q2-ranking-page1-featured.png");

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-ranking-page1.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("Language AR shows top Arabic fonts and Home shelves cleanly separate global vs Arabic", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();

            // Switch to Language: AR
            await page.locator("#flt-language").selectOption("AR");
            await page.waitForTimeout(350);

            const arCards = await page.evaluate(() => {
                return [...document.querySelectorAll("#af-browse-cards .af-font-card")].map((c) => ({
                    name: (c.querySelector(".af-fc-name")?.textContent || "").trim(),
                    foundryMeta: (c.querySelector(".af-fc-foundry")?.textContent || "").trim(),
                }));
            });

            expect(arCards.length).toBeGreaterThanOrEqual(24);
            const arNames = arCards.map((c) => c.name);
            const arNamesLower = new Set(arNames.map((n) => n.toLowerCase()));
            console.log("AR_PAGE1_TITLES:", JSON.stringify(arNames));

            const arHits = EXPECTED_TOP_ARABIC_HINTS.filter((fam) => arNamesLower.has(fam.toLowerCase()));
            expect(arHits.length, `Expected top Arabic families on AR Page 1 (${arNames.slice(0, 15).join(", ")})`).toBeGreaterThanOrEqual(3);

            await session.screenshot("q2-ranking-arabic-page1.png");

            // Navigate to Home Discover shelves
            await page.locator("#btn-home").click();
            await expect(page.locator("#page-home")).toBeVisible();
            await page.waitForTimeout(400);

            const shelves = await page.evaluate(() => {
                return [...document.querySelectorAll("#af-home-shelves .af-shelf")].map((sec) => ({
                    title: (sec.querySelector(".af-shelf-title")?.textContent || "").trim(),
                    cards: [...sec.querySelectorAll(".af-shelf-card .af-shelf-name")].map((el) => (el.textContent || "").trim()),
                }));
            });

            console.log("HOME_SHELVES:", JSON.stringify(shelves));

            const shelfByTitle = new Map(shelves.map((s) => [s.title, s.cards]));
            for (const required of ["Trending now", "Most popular", "Trending Arabic", "Top Arabic"]) {
                expect(shelfByTitle.has(required), `Missing Home shelf "${required}". Found: ${[...shelfByTitle.keys()].join(", ")}`).toBe(true);
            }

            // Global shelves must contain 0 known Arabic families
            for (const globalTitle of ["Trending now", "Most popular"]) {
                const cardsLower = new Set((shelfByTitle.get(globalTitle) || []).map((n) => n.toLowerCase()));
                const leaked = HOME_GLOBAL_FORBIDDEN_ARABIC.filter((fam) => cardsLower.has(fam.toLowerCase()));
                expect(leaked, `Arabic families leaked into "${globalTitle}": ${JSON.stringify(leaked)}`).toHaveLength(0);
            }

            // Arabic shelves MUST contain top Arabic fonts
            for (const arTitle of ["Trending Arabic", "Top Arabic"]) {
                const cardsLower = new Set((shelfByTitle.get(arTitle) || []).map((n) => n.toLowerCase()));
                const matched = EXPECTED_TOP_ARABIC_HINTS.filter((fam) => cardsLower.has(fam.toLowerCase()));
                expect(matched.length, `Expected top Arabic families in "${arTitle}" (${(shelfByTitle.get(arTitle) || []).join(", ")})`).toBeGreaterThanOrEqual(1);
            }

            await session.screenshot("q2-ranking-home-shelves.png");

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-ranking-arabic-home.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });

    test("explicit search from All languages still finds Arabic fonts immediately", async () => {
        const session = await launchApp({ scenario: "dev-local", screenshotSubdir: "q2" });
        const { page } = session;
        try {
            await session.waitForCatalogLoaded(30_000);
            await page.locator(".af-nav-link[data-route='browse']").click();
            await expect(page.locator("#page-browse")).toBeVisible();
            await expect(page.locator("#flt-language")).toHaveValue("ALL");

            await page.locator("#af-top-search").fill("Cairo");
            await page.waitForTimeout(300);

            const names = await page.evaluate(() => {
                return [...document.querySelectorAll("#af-browse-cards .af-font-card .af-fc-name")].map((el) => (el.textContent || "").trim());
            });
            expect(names.some((n) => n.toLowerCase() === "cairo"), `Expected "Cairo" in search results: ${names.join(", ")}`).toBe(true);

            const summary = await session.close({ signalReportPath: path.join(REPORT_DIR, "q2-ranking-search-arabic.json") });
            expect(summary.counts.pageErrors).toBe(0);
            expect(summary.counts.renderProcessGone).toBe(0);
        } finally {
            await session.close().catch(() => {});
        }
    });
});
