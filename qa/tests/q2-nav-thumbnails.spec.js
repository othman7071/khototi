const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const { test, expect } = require("@playwright/test");
const { launchApp, createProfileDir } = require("../helpers/electronApp");

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i];
        for (let j = 0; j < 8; j++) {
            const mask = -(crc & 1);
            crc = (crc >>> 1) ^ (0xedb88320 & mask);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4);
    const combined = Buffer.concat([typeBuf, data]);
    crcBuf.writeUInt32BE(crc32(combined), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSolidPng(width = 160, height = 100, rgb = [24, 118, 210]) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // color type: RGB
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    // Add subtle deterministic stripe noise so the PNG exceeds MIN_VALID_IMAGE_BYTES (2048) after compression
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
        const rowStart = y * (width * 3 + 1);
        raw[rowStart] = 0; // filter none
        for (let x = 0; x < width; x++) {
            const p = rowStart + 1 + x * 3;
            raw[p] = (rgb[0] + ((x * 7 + y * 13) & 63)) & 255;
            raw[p + 1] = (rgb[1] + ((x * 11 + y * 5) & 63)) & 255;
            raw[p + 2] = (rgb[2] + ((x * 3 + y * 17) & 63)) & 255;
        }
    }
    const idat = zlib.deflateSync(raw, { level: 0 });
    return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

function hashUrl(url) {
    return crypto.createHash("sha256").update(String(url)).digest("hex").slice(0, 32);
}

async function seedCachedPosters(profileDir, fids) {
    const electronUserData = path.join(profileDir, "electron");
    const imgDir = path.join(electronUserData, "poster_images_cache");
    fs.mkdirSync(imgDir, { recursive: true });

    const byFont = {};
    const byUrl = {};
    for (let i = 0; i < fids.length; i++) {
        const fid = fids[i];
        const cid = String(fid).replace(/^v8_/, "").trim();
        const fakeUrl = `https://example.invalid/khototi-qa-poster-${cid}.png`;
        const fileName = `${hashUrl(fakeUrl)}.png`;
        const absPath = path.join(imgDir, fileName);
        const png = createSolidPng(160, 100, [(30 + i * 35) % 255, (90 + i * 25) % 255, (180 + i * 15) % 255]);
        fs.writeFileSync(absPath, png);

        byFont[cid] = {
            urls: [fakeUrl],
            source: "promo_color",
            savedAt: Date.now(),
            updatedAt: Date.now(),
        };
        byUrl[fakeUrl] = {
            file: fileName,
            bytes: png.length,
            lastUsedAt: Date.now(),
        };
    }

    const storePath = path.join(electronUserData, "saved_posters.json");
    fs.writeFileSync(storePath, JSON.stringify({ version: 1, byFont, byUrl, deadUrls: {} }, null, 2), "utf8");
    return { storePath, imgDir, count: fids.length };
}

async function snapshotCards(page, targetFids, viewMode = "grid") {
    return await page.evaluate(
        ({ fids, mode }) => {
            const results = [];
            for (const fid of fids) {
                const card = document.querySelector(`#af-browse-cards .af-font-card[data-fid="${CSS.escape(fid)}"]`);
                if (!card) {
                    results.push({ fid, present: false, ok: false, reason: "card-missing" });
                    continue;
                }
                const imgSel = mode === "list" ? ".af-list-thumbs-strip img" : ".af-fc-stage img";
                const img = card.querySelector(imgSel);
                const spec = card.querySelector(".af-fc-specimen");
                if (!img) {
                    results.push({
                        fid,
                        present: true,
                        hasImg: false,
                        stageClass: card.querySelector(".af-fc-stage")?.className || "",
                        specDisplay: spec ? getComputedStyle(spec).display : null,
                        specInlineDisplay: spec ? spec.style.display : null,
                        ok: false,
                        reason: "img-missing",
                    });
                    continue;
                }
                const cs = getComputedStyle(img);
                const ok =
                    img.complete &&
                    img.naturalWidth > 0 &&
                    cs.display !== "none" &&
                    cs.visibility === "visible" &&
                    Number(cs.opacity) > 0;
                results.push({
                    fid,
                    present: true,
                    hasImg: true,
                    src: img.currentSrc || img.src,
                    complete: img.complete,
                    naturalWidth: img.naturalWidth,
                    naturalHeight: img.naturalHeight,
                    display: cs.display,
                    visibility: cs.visibility,
                    opacity: cs.opacity,
                    specDisplay: spec ? getComputedStyle(spec).display : null,
                    ok,
                    reason: ok ? "ok" : "img-not-visible-or-broken",
                });
            }
            return results;
        },
        { fids: targetFids, mode: viewMode }
    );
}

async function waitForSeededImgs(page, targetFids, timeoutMs = 10_000) {
    await page.waitForFunction(
        (fids) => {
            return fids.every((fid) => {
                const card = document.querySelector(`#af-browse-cards .af-font-card[data-fid="${CSS.escape(fid)}"]`);
                const img = card?.querySelector(".af-fc-stage img");
                if (!img) return false;
                const cs = getComputedStyle(img);
                return img.complete && img.naturalWidth > 0 && cs.display !== "none" && cs.visibility === "visible";
            });
        },
        targetFids,
        { timeout: timeoutMs }
    );
}

async function waitForSeededListImgs(page, targetFids, timeoutMs = 10_000) {
    await page.waitForFunction(
        (fids) => {
            return fids.every((fid) => {
                const card = document.querySelector(`#af-browse-cards .af-font-card[data-fid="${CSS.escape(fid)}"]`);
                const img = card?.querySelector(".af-list-thumbs-strip img");
                if (!img) return false;
                const cs = getComputedStyle(img);
                return img.complete && img.naturalWidth > 0 && cs.display !== "none" && cs.visibility === "visible";
            });
        },
        targetFids,
        { timeout: timeoutMs }
    );
}

test.describe("Navigation thumbnail persistence (file:/// cached posters)", () => {
    test("preserves rendered thumbnails across Home, Packs, Foundries, Font Details, Pagination, and Grid<->List", async () => {
        test.setTimeout(120_000);
        const profileDir = createProfileDir("nav-thumbs");

        // 1. First pass: discover real Browse page-1 font IDs so we seed real catalog entries.
        let app = await launchApp({
            scenario: "dev-local",
            profileDir,
            keepProfileOnClose: true,
            screenshotSubdir: "nav-thumbs",
        });

        let seededFids = [];
        try {
            await app.waitForCatalogLoaded();
            await app.page.locator("#af-sort").selectOption("name");
            await app.page.waitForTimeout(300);
            seededFids = await app.page.evaluate(() => {
                const cards = Array.from(document.querySelectorAll("#af-browse-cards .af-font-card[data-fid]"));
                return cards.slice(0, 6).map((c) => c.dataset.fid).filter(Boolean);
            });
            expect(seededFids.length).toBeGreaterThanOrEqual(4);
        } finally {
            await app.close();
        }

        // Seed real saved_posters.json + poster_images_cache/*.png in the isolated profile.
        const seededInfo = await seedCachedPosters(profileDir, seededFids);
        console.log(`[nav-thumbs] seeded ${seededInfo.count} cached file:/// posters at ${seededInfo.imgDir}`);

        // 2. Second pass (returning-user): real IPC v8:fetch-font-posters resolves cached files to file:/// URLs.
        app = await launchApp({
            scenario: "returning-user",
            profileDir,
            keepProfileOnClose: false,
            screenshotSubdir: "nav-thumbs",
        });

        const imgErrors = [];
        const consoleErrors = [];
        const ipcLog = [];

        try {
            const { page } = app;

            page.on("console", (msg) => {
                if (msg.type() === "error") consoleErrors.push(msg.text());
            });

            // Capture img error events and IPC responses for v8FetchFontPosters
            await page.evaluate(() => {
                window.__qaImgErrors = [];
                window.__qaPosterIpc = [];
                document.addEventListener(
                    "error",
                    (ev) => {
                        const t = ev.target;
                        if (t && t.tagName === "IMG") {
                            const cs = getComputedStyle(t);
                            window.__qaImgErrors.push({
                                src: t.currentSrc || t.src,
                                complete: t.complete,
                                naturalWidth: t.naturalWidth,
                                visibility: cs.visibility,
                                display: cs.display,
                                fid: t.closest("[data-fid]")?.dataset?.fid || null,
                            });
                        }
                    },
                    true
                );
                if (window.fontVault?.v8FetchFontPosters && !window.fontVault.__qaWrappedPosters) {
                    const orig = window.fontVault.v8FetchFontPosters.bind(window.fontVault);
                    window.fontVault.v8FetchFontPosters = async (payload) => {
                        const res = await orig(payload);
                        window.__qaPosterIpc.push({
                            id: payload?.id || payload?.canonicalId,
                            ok: res?.ok,
                            cached: res?.cached,
                            source: res?.source,
                            urls: res?.urls || [],
                        });
                        return res;
                    };
                    window.fontVault.__qaWrappedPosters = true;
                }
            });

            await app.waitForCatalogLoaded();
            await page.locator("#af-sort").selectOption("name");
            await page.waitForTimeout(300);

            // Ensure Show images is checked
            const showImgChecked = await page.locator("#chk-show-images").isChecked();
            if (!showImgChecked) await page.locator("#lbl-show-images").click();

            // Baseline: wait for all seeded thumbnails on Browse page 1 to render from file:///
            try {
                await waitForSeededImgs(page, seededFids, 15_000);
            } catch (waitErr) {
                const diagEarly = await page.evaluate((fids) => ({
                    imgErrors: window.__qaImgErrors || [],
                    ipcTotal: (window.__qaPosterIpc || []).length,
                    ipcForSeeded: (window.__qaPosterIpc || []).filter((x) => fids.some((f) => String(x.id).includes(String(f).replace(/^v8_/, "")))),
                    cardState: fids.map((fid) => {
                        const c = document.querySelector(`#af-browse-cards .af-font-card[data-fid="${CSS.escape(fid)}"]`);
                        const im = c?.querySelector(".af-fc-stage img");
                        return {
                            fid,
                            hasCard: Boolean(c),
                            hasImg: Boolean(im),
                            src: im ? (im.currentSrc || im.src) : null,
                            complete: im ? im.complete : null,
                            naturalWidth: im ? im.naturalWidth : null,
                            vis: im ? getComputedStyle(im).visibility : null,
                            disp: im ? getComputedStyle(im).display : null,
                        };
                    }),
                }), seededFids);
                console.log("[nav-thumbs] BASELINE WAIT FAILED DIAG:", JSON.stringify(diagEarly, null, 2));
                throw waitErr;
            }
            const baseline = await snapshotCards(page, seededFids, "grid");
            const baselineOk = baseline.filter((r) => r.ok).length;
            console.log(`[nav-thumbs] Baseline Browse: ${baselineOk}/${seededFids.length} ok`, JSON.stringify(baseline.slice(0, 2)));
            expect(baselineOk).toBe(seededFids.length);

            const failures = [];
            const recordStep = async (label, viewMode = "grid") => {
                const snap = await snapshotCards(page, seededFids, viewMode);
                const okCount = snap.filter((r) => r.ok).length;
                console.log(`[nav-thumbs] ${label}: ${okCount}/${seededFids.length} ok`);
                if (okCount !== seededFids.length) {
                    failures.push({ label, okCount, total: seededFids.length, sample: snap.filter((r) => !r.ok).slice(0, 3) });
                }
                return snap;
            };

            // Transition 1: Browse -> Home -> Browse
            await page.locator("#btn-home").click();
            await page.waitForSelector("#page-home:not(.hidden)");
            await page.waitForTimeout(250);
            await page.locator('.af-nav-link[data-route="browse"]').click();
            await page.waitForSelector("#page-browse:not(.hidden)");
            await page.waitForTimeout(400);
            await recordStep("After Home -> Browse", "grid");

            // Transition 2a: Browse -> Font Packs -> Browse
            await page.locator('.af-nav-link[data-route="packs"]').click();
            await page.waitForSelector("#page-packs:not(.hidden)");
            await page.waitForTimeout(250);
            await page.locator('.af-nav-link[data-route="browse"]').click();
            await page.waitForSelector("#page-browse:not(.hidden)");
            await page.waitForTimeout(400);
            await recordStep("After Packs -> Browse", "grid");

            // Transition 2b: Browse -> Foundries -> Browse
            await page.locator('.af-nav-link[data-route="foundries"]').click();
            await page.waitForSelector("#page-foundries:not(.hidden)");
            await page.waitForTimeout(250);
            await page.locator('.af-nav-link[data-route="browse"]').click();
            await page.waitForSelector("#page-browse:not(.hidden)");
            await page.waitForTimeout(400);
            await recordStep("After Foundries -> Browse", "grid");

            // Transition 3: Click first seeded font card -> Font Details -> wait 1.5s -> Back
            await page.locator(`#af-browse-cards .af-font-card[data-fid="${seededFids[0]}"]`).click();
            await page.waitForSelector("#page-family:not(.hidden)");
            await page.waitForTimeout(1500);
            const famPosters = await page.evaluate(() => {
                const imgs = Array.from(document.querySelectorAll("#af-fam-posters-grid img"));
                return imgs.map((im) => ({
                    src: im.currentSrc || im.src,
                    complete: im.complete,
                    naturalWidth: im.naturalWidth,
                    display: getComputedStyle(im).display,
                    visibility: getComputedStyle(im).visibility,
                }));
            });
            console.log(`[nav-thumbs] Font Details posters (${seededFids[0]}):`, JSON.stringify(famPosters));
            if (famPosters.length === 0 || famPosters.some((p) => !p.complete || p.naturalWidth === 0)) {
                failures.push({ label: "Font Details posters grid", posters: famPosters });
            }
            await page.locator("#af-fam-back").click();
            await page.waitForSelector("#page-browse:not(.hidden)");
            await page.waitForTimeout(400);
            await recordStep("After Font Details -> Back", "grid");

            // Transition 4: Browse page 1 -> page 2 -> page 1
            await page.locator("#af-pagination button", { hasText: /^2$/ }).click();
            await page.waitForTimeout(400);
            await page.locator("#af-pagination button", { hasText: /^1$/ }).click();
            await page.waitForTimeout(500);
            await recordStep("After Page 1 -> 2 -> 1", "grid");

            // Transition 5: Grid -> List -> Grid
            await page.locator("#btn-mode-list").click();
            await page.waitForTimeout(500);
            await recordStep("After Grid -> List", "list");
            await page.locator("#btn-mode-grid").click();
            await page.waitForTimeout(500);
            await recordStep("After List -> Grid", "grid");

            // Collect diagnostics
            const diag = await page.evaluate(() => ({
                imgErrors: window.__qaImgErrors || [],
                ipcSample: (window.__qaPosterIpc || []).slice(0, 8),
                ipcTotal: (window.__qaPosterIpc || []).length,
            }));
            imgErrors.push(...diag.imgErrors);
            ipcLog.push(...diag.ipcSample);

            console.log(`[nav-thumbs] img errors: ${imgErrors.length}`, JSON.stringify(imgErrors.slice(0, 5)));
            console.log(`[nav-thumbs] console errors: ${consoleErrors.length}`, JSON.stringify(consoleErrors.slice(0, 5)));
            console.log(`[nav-thumbs] IPC calls: ${diag.ipcTotal}, sample:`, JSON.stringify(ipcLog.slice(0, 3)));

            expect(imgErrors.length, `Unexpected img error events: ${JSON.stringify(imgErrors)}`).toBe(0);
            expect(failures, `Thumbnail drops detected:\n${JSON.stringify(failures, null, 2)}`).toEqual([]);
        } finally {
            await app.close();
        }
    });
});
