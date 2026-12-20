const fs = require("fs");
const path = require("path");
const { _electron: electron } = require("playwright");
const { SignalCollector } = require("./signals");

const REPO_ROOT = path.resolve(__dirname, "../..");
const APP_DIR = path.join(REPO_ROOT, "font-vault");
const PROFILES_ROOT = path.join(REPO_ROOT, "qa", ".profiles");
const SCREENSHOTS_ROOT = path.join(REPO_ROOT, "qa", "screenshots");

function getElectronExecutable() {
    // Use the exact Electron 35 binary installed inside font-vault/
    return require(path.join(APP_DIR, "node_modules", "electron"));
}

function createProfileDir(prefix = "run") {
    fs.mkdirSync(PROFILES_ROOT, { recursive: true });
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const dir = path.join(PROFILES_ROOT, `${prefix}_${stamp}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function seedCorruptCache(profileDir) {
    const cacheDir = path.join(profileDir, "AppData", "Roaming", "AdobeFontVault", "snapshot_cache");
    fs.mkdirSync(cacheDir, { recursive: true });
    // Valid manifest with a far-future generatedAt so resolveSnapshotSourceDir selects cache
    const manifest = {
        version: 8,
        generatedAt: "2099-01-01T00:00:00.000Z",
        totalFonts: 70023,
        files: {},
    };
    fs.writeFileSync(path.join(cacheDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
    // Truncated / invalid gzip bytes for catalog_master.json.gz
    fs.writeFileSync(
        path.join(cacheDir, "catalog_master.json.gz"),
        Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef])
    );
    return cacheDir;
}

/**
 * Launch the real Khototi Fonts Electron app under an isolated test profile.
 *
 * Scenarios (Section 5.4):
 *  - "dev-local":      Fresh profile + local vault_snapshots/ (fast, deterministic)
 *  - "first-run-r2":   Fresh profile + FONT_VAULT_DISABLE_LOCAL_SNAPSHOTS=1 (real R2 download)
 *  - "offline":        Fresh profile + no local snapshots + FONT_VAULT_SNAPSHOT_URL=http://127.0.0.1:9
 *  - "returning-user": Reuses an existing profileDir (cache hit + delta check)
 *  - "corrupt-cache":  Fresh profile with truncated snapshot_cache/catalog_master.json.gz
 */
async function launchApp({
    scenario = "dev-local",
    profileDir = null,
    viewport = { width: 1400, height: 890 },
    envOverrides = {},
    crawlMode = false,
    keepProfileOnClose = false,
    screenshotSubdir = "q0",
} = {}) {
    let resolvedProfile = profileDir;
    if (scenario === "returning-user") {
        if (!resolvedProfile || !fs.existsSync(resolvedProfile)) {
            throw new Error("returning-user scenario requires an existing profileDir");
        }
    } else if (!resolvedProfile) {
        resolvedProfile = createProfileDir(scenario);
    } else {
        fs.mkdirSync(resolvedProfile, { recursive: true });
    }

    if (scenario === "corrupt-cache") {
        seedCorruptCache(resolvedProfile);
    }

    const env = {
        ...process.env,
        FONT_VAULT_TEST_PROFILE: resolvedProfile,
        FONT_VAULT_DISABLE_TELEGRAM: "1",
    };
    // Ensure old audit/smoke hooks are never accidentally inherited
    delete env.FONT_VAULT_SMOKE_TEST;
    delete env.FONT_VAULT_ADOBE_AUDIT;
    delete env.FONT_VAULT_DISABLE_LOCAL_SNAPSHOTS;
    delete env.FONT_VAULT_SNAPSHOT_URL;
    delete env.FONT_VAULT_CRAWL_MODE;

    if (crawlMode) {
        env.FONT_VAULT_CRAWL_MODE = "1";
    }

    if (scenario === "first-run-r2") {
        env.FONT_VAULT_DISABLE_LOCAL_SNAPSHOTS = "1";
    } else if (scenario === "offline") {
        env.FONT_VAULT_DISABLE_LOCAL_SNAPSHOTS = "1";
        env.FONT_VAULT_SNAPSHOT_URL = "http://127.0.0.1:9";
    } else if (scenario === "corrupt-cache") {
        env.FONT_VAULT_DISABLE_LOCAL_SNAPSHOTS = "1";
        env.FONT_VAULT_SNAPSHOT_URL = "http://127.0.0.1:9";
    }

    Object.assign(env, envOverrides);

    const launchStart = Date.now();
    const electronApp = await electron.launch({
        executablePath: getElectronExecutable(),
        args: [APP_DIR],
        cwd: REPO_ROOT,
        env,
        timeout: 45_000,
    });

    const page = await electronApp.firstWindow({ timeout: 30_000 });
    await page.waitForLoadState("domcontentloaded");
    const firstPaintMs = Date.now() - launchStart;

    const fileChooserEvents = [];
    if (crawlMode) {
        page.on("filechooser", async (chooser) => {
            fileChooserEvents.push({ at: Date.now(), multiple: Boolean(chooser.isMultiple?.()) });
            try {
                await chooser.setFiles([]);
            } catch {}
        });
    }

    if (viewport && viewport.width && viewport.height) {
        try {
            await electronApp.evaluate(
                ({ BrowserWindow }, { width, height }) => {
                    const win = BrowserWindow.getAllWindows()[0];
                    if (win && !win.isDestroyed()) {
                        win.setSize(width, height);
                    }
                },
                viewport
            );
        } catch {}
    }

    const signals = new SignalCollector(electronApp, page);
    await signals.attach();

    const shotDir = path.join(SCREENSHOTS_ROOT, screenshotSubdir);
    fs.mkdirSync(shotDir, { recursive: true });

    async function waitForCatalogLoaded(timeoutMs = 30_000) {
        const t0 = Date.now();
        await page.waitForFunction(
            () => {
                const txt = document.getElementById("af-results-count")?.textContent || "";
                const m = txt.replace(/,/g, "").match(/(\d+)/);
                const count = m ? Number(m[1]) : 0;
                const cards = document.querySelectorAll("#af-browse-cards .af-font-card").length;
                return count >= 1000 && cards > 0;
            },
            { timeout: timeoutMs }
        );
        return Date.now() - t0;
    }

    async function screenshot(name, opts = {}) {
        const safeName = name.endsWith(".png") ? name : `${name}.png`;
        const filePath = path.join(shotDir, safeName);
        await page.screenshot({ path: filePath, fullPage: Boolean(opts.fullPage) });
        return filePath;
    }

    async function close({ signalReportPath = null } = {}) {
        const summary = await signals.flush();
        if (signalReportPath) {
            signals.writeReport(signalReportPath);
        }
        try {
            await electronApp.close();
        } catch {
            try {
                electronApp.process().kill();
            } catch {}
        }
        if (!keepProfileOnClose && scenario !== "returning-user") {
            try {
                fs.rmSync(resolvedProfile, { recursive: true, force: true });
            } catch {}
        }
        return summary;
    }

    async function getCrawlEvents() {
        try {
            return await electronApp.evaluate(() => global.__qaCrawlEvents || { externalUrls: [], shellOpens: [], dialogs: [], stubbedIpcs: [] });
        } catch {
            return { externalUrls: [], shellOpens: [], dialogs: [], stubbedIpcs: [] };
        }
    }

    return {
        scenario,
        crawlMode,
        electronApp,
        page,
        profileDir: resolvedProfile,
        signals,
        fileChooserEvents,
        firstPaintMs,
        waitForCatalogLoaded,
        getCrawlEvents,
        screenshot,
        close,
    };
}

module.exports = {
    REPO_ROOT,
    APP_DIR,
    PROFILES_ROOT,
    SCREENSHOTS_ROOT,
    createProfileDir,
    seedCorruptCache,
    launchApp,
};
