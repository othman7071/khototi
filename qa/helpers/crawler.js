const fs = require("fs");
const path = require("path");

const INTERACTIVE_SELECTOR = [
    "button",
    "a",
    '[role="button"]',
    '[role="tab"]',
    "input",
    "select",
    "summary",
    "[onclick]",
    ".af-font-card",
    ".af-pack-card",
    ".af-dir-item",
    ".af-m-tile",
    ".af-tag-pill",
    ".af-chip",
    ".af-ff-dot",
    ".af-ff-card",
    ".af-fam-tab",
    ".af-ot-card",
    ".af-glyph-cell",
].join(", ");

const DEFAULT_GROUP_CAPS = {
    ".af-font-card": 2,
    ".af-dir-item": 2,
    ".af-glyph-cell": 3,
    ".af-pack-card": 2,
    ".af-tag-pill": 4,
    ".af-ot-card": 2,
    ".af-ff-card": 2,
    ".af-chip": 2,
};

async function installMutationObserver(page) {
    await page.evaluate(() => {
        if (window.__qaMutationObsInstalled) return;
        window.__qaMutationObsInstalled = true;
        window.__qaMutationCount = 0;
        const obs = new MutationObserver((records) => {
            window.__qaMutationCount += records.length;
        });
        obs.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
        });
    });
}

async function readProbe(session) {
    const { page, signals, fileChooserEvents } = session;
    const crawlEvents = await session.getCrawlEvents();
    const domState = await page.evaluate(() => {
        const activePage = document.querySelector(".af-page:not(.hidden)");
        return {
            mutations: Number(window.__qaMutationCount || 0),
            route: activePage ? activePage.id : "",
            scrollY: Math.round(window.scrollY || document.documentElement.scrollTop || 0),
            mainScrollY: Math.round(document.querySelector(".af-main")?.scrollTop || 0),
            ipcCount: window.__qaIpc ? window.__qaIpc.count() : 0,
            longTasksCount: Array.isArray(window.__qaLongTasks) ? window.__qaLongTasks.length : 0,
        };
    });
    return {
        ...domState,
        consoleErrorsCount: signals.consoleErrors.length,
        pageErrorsCount: signals.pageErrors.length,
        externalUrlsCount: (crawlEvents.externalUrls || []).length,
        dialogsCount: (crawlEvents.dialogs || []).length,
        shellOpensCount: (crawlEvents.shellOpens || []).length,
        stubbedIpcsCount: (crawlEvents.stubbedIpcs || []).length,
        fileChooserCount: fileChooserEvents.length,
    };
}

function createCrawlerSession(session) {
    const report = {
        startedAt: new Date().toISOString(),
        routes: [],
        totalElementsInteracted: 0,
        totalSkipped: 0,
        externalUrls: [],
        invalidExternalUrls: [],
        deadButtonSuspects: [],
        errorAnomalies: [],
        longTaskAnomalies: [],
        clickFailures: [],
        dialogsTriggered: [],
        shellOpensTriggered: [],
        stubbedIpcsTriggered: [],
    };

    async function recordAnomalies(entry, shotPath) {
        if (entry.newExternalUrls.length > 0) {
            for (const u of entry.newExternalUrls) {
                report.externalUrls.push({ route: entry.routeName, element: entry.descriptor, url: u });
                if (!/^https:\/\//i.test(u)) {
                    report.invalidExternalUrls.push({ route: entry.routeName, element: entry.descriptor, url: u });
                }
            }
        }
        if (entry.isDeadSuspect) {
            report.deadButtonSuspects.push({ ...entry, screenshot: shotPath || null });
        }
        if (entry.newPageErrors > 0 || entry.newConsoleErrors.length > 0) {
            report.errorAnomalies.push({ ...entry, screenshot: shotPath || null });
        }
        if (entry.newLongTasks.some((t) => t.duration > 200)) {
            report.longTaskAnomalies.push({ ...entry, screenshot: shotPath || null });
        }
    }

    async function crawlContainer({
        routeName,
        containerSelector,
        restoreViewFn = null,
        maxElementsPerGroup = DEFAULT_GROUP_CAPS,
        maxTotalElements = 80,
        screenshotPrefix = routeName.replace(/[^a-z0-9_-]/gi, "_"),
        skipSelectors = [],
    }) {
        const { page, signals } = session;
        await installMutationObserver(page);

        const routeResult = {
            routeName,
            containerSelector,
            discovered: 0,
            interacted: 0,
            skipped: 0,
            deadSuspects: 0,
            errors: 0,
            longTasks: 0,
            elements: [],
        };

        // Snapshot visible interactive elements with unique qa-crawl-idx attributes
        const targets = await page.evaluate(
            ({ selector, caps, skips }) => {
                const container = document.querySelector(selector);
                if (!container) return [];
                // Clear previous marks
                document.querySelectorAll("[data-qa-crawl-idx]").forEach((el) => el.removeAttribute("data-qa-crawl-idx"));
                const all = [...container.querySelectorAll(selector === "body" ? selector : "*")].filter((el) => {
                    try {
                        return el.matches(selector);
                    } catch {
                        return false;
                    }
                });
                void all;

                const candidates = [...container.querySelectorAll(
                    'button, a, [role="button"], [role="tab"], input, select, summary, [onclick], .af-font-card, .af-pack-card, .af-dir-item, .af-m-tile, .af-tag-pill, .af-chip, .af-ff-dot, .af-ff-card, .af-fam-tab, .af-ot-card, .af-glyph-cell'
                )];

                const groupCounts = {};
                const out = [];
                for (const el of candidates) {
                    if (skips.some((s) => { try { return el.matches(s); } catch { return false; } })) {
                        continue;
                    }
                    const rect = el.getBoundingClientRect();
                    const style = getComputedStyle(el);
                    if (rect.width <= 0 || rect.height <= 0 || style.visibility === "hidden" || style.display === "none") {
                        continue;
                    }
                    if (el.disabled || el.getAttribute("aria-disabled") === "true") {
                        continue;
                    }
                    // Apply homogeneous group caps
                    let cappedOut = false;
                    for (const [grpSel, maxN] of Object.entries(caps)) {
                        if (el.matches(grpSel)) {
                            groupCounts[grpSel] = (groupCounts[grpSel] || 0) + 1;
                            if (groupCounts[grpSel] > maxN) {
                                cappedOut = true;
                            }
                            break;
                        }
                    }
                    if (cappedOut) continue;

                    const idx = out.length;
                    el.setAttribute("data-qa-crawl-idx", String(idx));
                    const tag = el.tagName.toLowerCase();
                    const type = (el.getAttribute("type") || "").toLowerCase();
                    out.push({
                        idx,
                        tag,
                        type,
                        id: el.id || "",
                        className: typeof el.className === "string" ? el.className.trim().slice(0, 100) : "",
                        text: (el.innerText || el.getAttribute("title") || el.getAttribute("aria-label") || el.value || "")
                            .replace(/\s+/g, " ")
                            .trim()
                            .slice(0, 70),
                        ariaLabel: el.getAttribute("aria-label") || "",
                        wasActive: el.classList.contains("active") || el.getAttribute("aria-selected") === "true",
                        selector: el.id
                            ? `#${el.id}`
                            : `${tag}${typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : ""}`,
                    });
                }
                return out;
            },
            { selector: INTERACTIVE_SELECTOR, caps: maxElementsPerGroup, skips: skipSelectors }
        );

        // Re-collect cleanly within containerSelector (above passed INTERACTIVE_SELECTOR as selector accidentally)
        const realTargets = await page.evaluate(
            ({ cSel, iSel, caps, skips }) => {
                const container = document.querySelector(cSel);
                if (!container) return [];
                document.querySelectorAll("[data-qa-crawl-idx]").forEach((el) => el.removeAttribute("data-qa-crawl-idx"));
                const candidates = [...container.querySelectorAll(iSel)];
                const groupCounts = {};
                const out = [];
                for (const el of candidates) {
                    if (skips.some((s) => { try { return el.matches(s); } catch { return false; } })) {
                        continue;
                    }
                    const rect = el.getBoundingClientRect();
                    const style = getComputedStyle(el);
                    if (rect.width <= 0 || rect.height <= 0 || style.visibility === "hidden" || style.display === "none") {
                        continue;
                    }
                    if (el.disabled || el.getAttribute("aria-disabled") === "true") {
                        continue;
                    }
                    // Skip nested interactive element inside already-queued clickable font/pack/dir card unless it's a button/input/select
                    const tag = el.tagName.toLowerCase();
                    let cappedOut = false;
                    for (const [grpSel, maxN] of Object.entries(caps)) {
                        if (el.matches(grpSel)) {
                            groupCounts[grpSel] = (groupCounts[grpSel] || 0) + 1;
                            if (groupCounts[grpSel] > maxN) {
                                cappedOut = true;
                            }
                            break;
                        }
                    }
                    if (cappedOut) continue;

                    const idx = out.length;
                    el.setAttribute("data-qa-crawl-idx", String(idx));
                    const type = (el.getAttribute("type") || "").toLowerCase();
                    const optionsCount = tag === "select" ? el.options.length : 0;
                    out.push({
                        idx,
                        tag,
                        type,
                        optionsCount,
                        id: el.id || "",
                        className: typeof el.className === "string" ? el.className.trim().slice(0, 100) : "",
                        text: (el.innerText || el.getAttribute("title") || el.getAttribute("aria-label") || el.value || "")
                            .replace(/\s+/g, " ")
                            .trim()
                            .slice(0, 70),
                        ariaLabel: el.getAttribute("aria-label") || "",
                        wasActive: el.classList.contains("active") || el.getAttribute("aria-selected") === "true",
                        selector: el.id
                            ? `#${el.id}`
                            : `${tag}${typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : ""}`,
                    });
                }
                return out;
            },
            { cSel: containerSelector, iSel: INTERACTIVE_SELECTOR, caps: maxElementsPerGroup, skips: skipSelectors }
        );
        void targets;

        routeResult.discovered = realTargets.length;
        const limit = Math.min(realTargets.length, maxTotalElements);

        // Remember crawl-mark selector via data-qa-crawl-idx; note re-renders may clear marks, so we fall back to #id if detached
        for (let i = 0; i < limit; i++) {
            const t = realTargets[i];
            if (restoreViewFn) {
                // Ensure container is visible before interacting
                const isVis = await page
                    .locator(containerSelector)
                    .first()
                    .isVisible()
                    .catch(() => false);
                if (!isVis) {
                    await restoreViewFn();
                    await page.waitForTimeout(150);
                }
            }

            let locator = page.locator(`[data-qa-crawl-idx="${t.idx}"]`).first();
            let attached = (await locator.count().catch(() => 0)) > 0;
            if (!attached && t.id) {
                locator = page.locator(`#${t.id}`).first();
                attached = (await locator.count().catch(() => 0)) > 0;
            }
            if (!attached) {
                routeResult.skipped++;
                report.totalSkipped++;
                continue;
            }
            const visibleNow = await locator.isVisible().catch(() => false);
            const enabledNow = await locator.isEnabled().catch(() => false);
            if (!visibleNow || !enabledNow) {
                routeResult.skipped++;
                report.totalSkipped++;
                continue;
            }

            const before = await readProbe(session);
            const beforeIpcLogLen = await page.evaluate(() => (window.__qaIpc ? window.__qaIpc.getLog().length : 0));

            let interactionErr = null;
            try {
                await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
                if (t.tag === "select") {
                    if (t.optionsCount >= 2) {
                        const curVal = await locator.inputValue().catch(() => "");
                        const nextIdx = await locator.evaluate((sel) => {
                            for (let k = 0; k < sel.options.length; k++) {
                                if (k !== sel.selectedIndex && !sel.options[k].disabled) return k;
                            }
                            return sel.selectedIndex;
                        });
                        await locator.selectOption({ index: nextIdx }, { timeout: 2500 });
                        await page.waitForTimeout(180);
                        // Restore original value to keep later elements predictable
                        if (curVal) await locator.selectOption(curVal, { timeout: 2000 }).catch(() => {});
                    } else {
                        routeResult.skipped++;
                        report.totalSkipped++;
                        continue;
                    }
                } else if (t.tag === "input" && t.type === "range") {
                    const meta = await locator.evaluate((el) => ({
                        min: Number(el.min || 0),
                        max: Number(el.max || 100),
                        val: Number(el.value || 50),
                    }));
                    const mid = Math.round((meta.min + meta.max) / 2);
                    const target = meta.val === mid ? (meta.max > meta.val ? meta.max : meta.min) : mid;
                    await locator.fill(String(target), { timeout: 2000 });
                    await locator.dispatchEvent("input");
                    await locator.dispatchEvent("change");
                } else if (t.tag === "input" && (t.type === "text" || t.type === "search" || t.type === "")) {
                    await locator.fill("Inter", { timeout: 2000 });
                    await page.waitForTimeout(100);
                    await locator.fill("", { timeout: 2000 });
                } else if (t.tag === "input" && t.type === "file") {
                    routeResult.skipped++;
                    report.totalSkipped++;
                    continue;
                } else {
                    await locator.click({ timeout: 3000 });
                }
            } catch (err) {
                interactionErr = err?.message || String(err);
                report.clickFailures.push({
                    routeName,
                    selector: t.selector,
                    text: t.text,
                    error: interactionErr.slice(0, 240),
                });
            }

            await page.waitForTimeout(180);

            const after = await readProbe(session);
            const ipcChannels = await page.evaluate((startIdx) => {
                if (!window.__qaIpc) return [];
                return window.__qaIpc.getLog().slice(startIdx).map((e) => e.channel);
            }, beforeIpcLogLen);
            const crawlEventsAfter = await session.getCrawlEvents();
            const newExternalUrls = (crawlEventsAfter.externalUrls || [])
                .slice(before.externalUrlsCount)
                .map((e) => e.url);
            const newDialogs = (crawlEventsAfter.dialogs || []).slice(before.dialogsCount);
            const newShellOpens = (crawlEventsAfter.shellOpens || []).slice(before.shellOpensCount);
            const newStubbedIpcs = (crawlEventsAfter.stubbedIpcs || []).slice(before.stubbedIpcsCount);
            const newConsoleErrors = signals.consoleErrors.slice(before.consoleErrorsCount).map((e) => e.text);
            const newLongTasks = await page.evaluate((startIdx) => {
                return Array.isArray(window.__qaLongTasks) ? window.__qaLongTasks.slice(startIdx) : [];
            }, before.longTasksCount);

            const mutationsDelta = Math.max(0, after.mutations - before.mutations);
            const routeChanged = after.route !== before.route;
            const scrollChanged = after.scrollY !== before.scrollY || after.mainScrollY !== before.mainScrollY;
            const newFileChoosers = after.fileChooserCount - before.fileChooserCount;
            const newPageErrors = after.pageErrorsCount - before.pageErrorsCount;

            // Dead-button rule: zero DOM mutations, no route/scroll change, no IPC, no dialog/external/filechooser
            const zeroEffect =
                !interactionErr &&
                mutationsDelta === 0 &&
                !routeChanged &&
                !scrollChanged &&
                ipcChannels.length === 0 &&
                newDialogs.length === 0 &&
                newShellOpens.length === 0 &&
                newStubbedIpcs.length === 0 &&
                newExternalUrls.length === 0 &&
                newFileChoosers === 0;

            // Exclude benign already-selected tabs/mode buttons
            const isBenignActive =
                t.wasActive &&
                (/af-fam-tab|af-nav-link|btn-mode-|pk-mode-|fn-mode-/.test(`${t.id} ${t.className}`));

            const isDeadSuspect = zeroEffect && !isBenignActive;

            let shotPath = null;
            if (isDeadSuspect || newPageErrors > 0 || newLongTasks.some((x) => x.duration > 200)) {
                shotPath = await session
                    .screenshot(`anomaly_${screenshotPrefix}_${t.idx}_${t.id || t.tag}`)
                    .catch(() => null);
            }

            const entry = {
                routeName,
                idx: t.idx,
                descriptor: `${t.selector} "${t.text}"`,
                tag: t.tag,
                id: t.id,
                text: t.text,
                mutationsDelta,
                routeChanged,
                scrollChanged,
                ipcChannels,
                newExternalUrls,
                newDialogsCount: newDialogs.length,
                newShellOpensCount: newShellOpens.length,
                newStubbedIpcs: newStubbedIpcs.map((x) => x.channel),
                newFileChoosers,
                newConsoleErrors,
                newPageErrors,
                newLongTasks,
                isDeadSuspect,
                isBenignActive,
                interactionErr,
            };

            routeResult.elements.push(entry);
            routeResult.interacted++;
            report.totalElementsInteracted++;
            if (isDeadSuspect) routeResult.deadSuspects++;
            if (newPageErrors > 0 || newConsoleErrors.length > 0) routeResult.errors++;
            if (newLongTasks.some((x) => x.duration > 200)) routeResult.longTasks++;

            await recordAnomalies(entry, shotPath);

            // If click navigated away from expected route or closed the modal/dropdown, restore
            if (restoreViewFn) {
                const needRestore =
                    routeChanged ||
                    !(await page
                        .locator(containerSelector)
                        .first()
                        .isVisible()
                        .catch(() => false));
                if (needRestore) {
                    await restoreViewFn();
                    await page.waitForTimeout(180);
                }
            }
        }

        report.routes.push(routeResult);
        return routeResult;
    }

    async function finalize(reportPath) {
        const crawlEvents = await session.getCrawlEvents();
        report.finishedAt = new Date().toISOString();
        report.dialogsTriggered = crawlEvents.dialogs || [];
        report.shellOpensTriggered = crawlEvents.shellOpens || [];
        report.stubbedIpcsTriggered = crawlEvents.stubbedIpcs || [];
        fs.mkdirSync(path.dirname(reportPath), { recursive: true });
        fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf8");
        return report;
    }

    return { report, crawlContainer, finalize };
}

module.exports = { createCrawlerSession, DEFAULT_GROUP_CAPS };
