const fs = require("fs");
const path = require("path");

/**
 * Automatic signal collector for every QA test (Section 5.6 of QA_POLISH_PLAN.md).
 * Captures:
 *  - console error & warning + OTS font decode failures
 *  - pageerror & unhandledrejection
 *  - render-process-gone & main-process stderr
 *  - requestfailed & HTTP >= 400 responses (images/fonts/assets)
 *  - freeze detector: PerformanceObserver(longtask > 200ms) + 250ms heartbeat (>1000ms gap)
 *  - document.fonts load errors
 *  - periodic main & renderer memory samples (every 30s + on demand)
 */
class SignalCollector {
    constructor(electronApp, page, { sampleIntervalMs = 30_000 } = {}) {
        this.electronApp = electronApp;
        this.page = page;
        this.startedAt = Date.now();
        this.sampleIntervalMs = sampleIntervalMs;
        this._memTimer = null;
        this._closed = false;

        this.consoleErrors = [];
        this.consoleWarnings = [];
        this.otsFontErrors = [];
        this.pageErrors = [];
        this.unhandledRejections = [];
        this.renderProcessGone = [];
        this.mainStderr = [];
        this.requestFailed = [];
        this.httpErrors = [];
        this.longTasks = [];
        this.heartbeatGaps = [];
        this.documentFontErrors = [];
        this.memorySamples = [];
    }

    async attach() {
        const proc = this.electronApp.process();
        if (proc && proc.stderr) {
            proc.stderr.on("data", (chunk) => {
                const text = String(chunk || "").trim();
                if (!text) return;
                // Filter out noisy Electron DevTools/GPU boilerplate if empty lines
                this.mainStderr.push({
                    atMs: Date.now() - this.startedAt,
                    text: text.slice(0, 1000),
                });
            });
        }

        // Track render-process-gone on the main BrowserWindow
        try {
            await this.electronApp.evaluate(({ BrowserWindow }) => {
                global.__qaRenderGone = global.__qaRenderGone || [];
                for (const win of BrowserWindow.getAllWindows()) {
                    if (win.__qaGoneHooked) continue;
                    win.__qaGoneHooked = true;
                    win.webContents.on("render-process-gone", (_ev, details) => {
                        global.__qaRenderGone.push({
                            at: Date.now(),
                            reason: details?.reason || "unknown",
                            exitCode: details?.exitCode ?? null,
                        });
                    });
                }
            });
        } catch {}

        this.page.on("console", (msg) => {
            const type = msg.type();
            const text = msg.text();
            const loc = msg.location ? msg.location() : {};
            const entry = {
                atMs: Date.now() - this.startedAt,
                type,
                text,
                url: loc?.url || "",
                line: loc?.lineNumber ?? null,
            };
            if (/Failed to decode downloaded font|OTS parsing error/i.test(text)) {
                this.otsFontErrors.push(entry);
            }
            if (type === "error") {
                this.consoleErrors.push(entry);
            } else if (type === "warning") {
                this.consoleWarnings.push(entry);
            }
        });

        this.page.on("pageerror", (err) => {
            this.pageErrors.push({
                atMs: Date.now() - this.startedAt,
                message: err?.message || String(err),
                stack: err?.stack ? String(err.stack).slice(0, 1000) : "",
            });
        });

        this.page.on("requestfailed", (req) => {
            this.requestFailed.push({
                atMs: Date.now() - this.startedAt,
                url: req.url(),
                resourceType: req.resourceType(),
                failure: req.failure()?.errorText || "unknown",
            });
        });

        this.page.on("response", (res) => {
            const status = res.status();
            if (status >= 400) {
                const req = res.request();
                const rt = req.resourceType();
                this.httpErrors.push({
                    atMs: Date.now() - this.startedAt,
                    status,
                    url: res.url(),
                    resourceType: rt,
                });
            }
        });

        await this.injectFreezeDetector();
        await this.sampleMemory("boot");

        if (this.sampleIntervalMs > 0) {
            this._memTimer = setInterval(() => {
                if (!this._closed) {
                    this.sampleMemory("interval").catch(() => {});
                }
            }, this.sampleIntervalMs);
            if (typeof this._memTimer.unref === "function") this._memTimer.unref();
        }
    }

    async injectFreezeDetector() {
        try {
            await this.page.evaluate(() => {
                if (window.__qaSignalsInstalled) return;
                window.__qaSignalsInstalled = true;
                window.__qaLongTasks = [];
                window.__qaHeartbeatGaps = [];
                window.__qaUnhandledRejections = [];

                window.addEventListener("unhandledrejection", (ev) => {
                    const reason = ev?.reason;
                    window.__qaUnhandledRejections.push({
                        at: Date.now(),
                        message: reason?.message || String(reason || "Unhandled rejection"),
                    });
                });

                try {
                    const obs = new PerformanceObserver((list) => {
                        for (const entry of list.getEntries()) {
                            if (entry.duration > 200) {
                                window.__qaLongTasks.push({
                                    startTime: Math.round(entry.startTime),
                                    duration: Math.round(entry.duration),
                                    name: entry.name || "self",
                                });
                            }
                        }
                    });
                    obs.observe({ entryTypes: ["longtask"] });
                } catch {}

                let lastTick = performance.now();
                window.__qaHeartbeatTimer = setInterval(() => {
                    const now = performance.now();
                    const gap = now - lastTick;
                    lastTick = now;
                    if (gap > 1000) {
                        window.__qaHeartbeatGaps.push({
                            atMs: Math.round(now),
                            gapMs: Math.round(gap),
                        });
                    }
                }, 250);
            });
        } catch {}
    }

    async sampleMemory(label = "sample") {
        if (this._closed) return null;
        let mainMem = null;
        let rendererMem = null;
        try {
            mainMem = await this.electronApp.evaluate(() => {
                const m = process.memoryUsage();
                return {
                    rssMB: Math.round((m.rss / 1048576) * 10) / 10,
                    heapUsedMB: Math.round((m.heapUsed / 1048576) * 10) / 10,
                    heapTotalMB: Math.round((m.heapTotal / 1048576) * 10) / 10,
                    externalMB: Math.round((m.external / 1048576) * 10) / 10,
                };
            });
        } catch {}
        try {
            rendererMem = await this.page.evaluate(() => {
                const m = performance.memory;
                if (!m) return null;
                return {
                    usedJSHeapMB: Math.round((m.usedJSHeapSize / 1048576) * 10) / 10,
                    totalJSHeapMB: Math.round((m.totalJSHeapSize / 1048576) * 10) / 10,
                    limitMB: Math.round((m.jsHeapSizeLimit / 1048576) * 10) / 10,
                };
            });
        } catch {}
        const sample = {
            atMs: Date.now() - this.startedAt,
            label,
            main: mainMem,
            renderer: rendererMem,
        };
        this.memorySamples.push(sample);
        return sample;
    }

    async flush() {
        if (this._memTimer) {
            clearInterval(this._memTimer);
            this._memTimer = null;
        }
        await this.sampleMemory("end").catch(() => {});

        try {
            const rendererData = await this.page.evaluate(() => {
                const fontErrors = [];
                try {
                    if (document.fonts) {
                        for (const f of document.fonts) {
                            if (f.status === "error") {
                                fontErrors.push({ family: f.family, weight: f.weight, style: f.style });
                            }
                        }
                    }
                } catch {}
                return {
                    longTasks: Array.isArray(window.__qaLongTasks) ? window.__qaLongTasks : [],
                    heartbeatGaps: Array.isArray(window.__qaHeartbeatGaps) ? window.__qaHeartbeatGaps : [],
                    unhandledRejections: Array.isArray(window.__qaUnhandledRejections)
                        ? window.__qaUnhandledRejections
                        : [],
                    documentFontErrors: fontErrors,
                };
            });
            this.longTasks = rendererData.longTasks;
            this.heartbeatGaps = rendererData.heartbeatGaps;
            this.unhandledRejections = rendererData.unhandledRejections;
            this.documentFontErrors = rendererData.documentFontErrors;
        } catch {}

        try {
            const gone = await this.electronApp.evaluate(() => global.__qaRenderGone || []);
            if (Array.isArray(gone)) this.renderProcessGone = gone;
        } catch {}

        this._closed = true;
        return this.summarize();
    }

    summarize() {
        const imgFontHttpErrors = this.httpErrors.filter(
            (e) => e.resourceType === "image" || e.resourceType === "font"
        );
        return {
            durationMs: Date.now() - this.startedAt,
            counts: {
                consoleErrors: this.consoleErrors.length,
                consoleWarnings: this.consoleWarnings.length,
                otsFontErrors: this.otsFontErrors.length,
                pageErrors: this.pageErrors.length,
                unhandledRejections: this.unhandledRejections.length,
                renderProcessGone: this.renderProcessGone.length,
                mainStderr: this.mainStderr.length,
                requestFailed: this.requestFailed.length,
                httpErrors: this.httpErrors.length,
                imgFontHttpErrors: imgFontHttpErrors.length,
                longTasksOver200ms: this.longTasks.length,
                maxLongTaskMs: this.longTasks.reduce((m, t) => Math.max(m, t.duration || 0), 0),
                heartbeatGapsOver1s: this.heartbeatGaps.length,
                documentFontErrors: this.documentFontErrors.length,
            },
            consoleErrors: this.consoleErrors,
            consoleWarnings: this.consoleWarnings,
            otsFontErrors: this.otsFontErrors,
            pageErrors: this.pageErrors,
            unhandledRejections: this.unhandledRejections,
            renderProcessGone: this.renderProcessGone,
            mainStderr: this.mainStderr,
            requestFailed: this.requestFailed,
            httpErrors: this.httpErrors,
            longTasks: this.longTasks,
            heartbeatGaps: this.heartbeatGaps,
            documentFontErrors: this.documentFontErrors,
            memorySamples: this.memorySamples,
        };
    }

    writeReport(filePath) {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, JSON.stringify(this.summarize(), null, 2), "utf8");
    }
}

module.exports = { SignalCollector };
