const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

const CEP_BUNDLE_ID = "com.fontssync.adobe";

const MANAGED_FILES = [
    ["index.html", "index.html"],
    ["CSXS/manifest.xml", "CSXS/manifest.xml"],
    ["js/main.js", "js/main.js"],
    ["jsx/host.jsx", "jsx/host.jsx"],
    ["sync_engine.py", "sync_engine.py"],
];

function sha256File(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function resolveCepSourceDir() {
    const candidates = [];
    if (process.resourcesPath) {
        candidates.push(path.join(process.resourcesPath, "cep"));
    }
    // Dev mode: <repo>/font-vault/src/main/cepInstaller.js -> <repo>/cep
    candidates.push(path.resolve(__dirname, "..", "..", "..", "cep"));

    for (const dir of candidates) {
        try {
            if (fs.existsSync(path.join(dir, "CSXS", "manifest.xml")) && fs.existsSync(path.join(dir, "js", "main.js"))) {
                return dir;
            }
        } catch {}
    }
    return null;
}

function resolveSourceFile(cepSrcDir, relPath) {
    const direct = path.join(cepSrcDir, relPath);
    if (fs.existsSync(direct)) return direct;
    // In dev mode, sync_engine.py lives one level above cep/ at the repo root
    if (relPath === "sync_engine.py") {
        const repoRootPy = path.resolve(cepSrcDir, "..", "sync_engine.py");
        if (fs.existsSync(repoRootPy)) return repoRootPy;
    }
    return null;
}

function ensurePlayerDebugMode() {
    if (process.platform !== "win32") return;
    // Enable PlayerDebugMode for CSXS 9..25 silently (best-effort, non-blocking)
    for (let v = 9; v <= 25; v++) {
        try {
            execFile(
                "reg",
                ["add", `HKCU\\Software\\Adobe\\CSXS.${v}`, "/v", "PlayerDebugMode", "/t", "REG_SZ", "/d", "1", "/f"],
                { windowsHide: true, timeout: 4000 },
                () => {}
            );
        } catch {}
    }
}

/**
 * Ensures the bundled Adobe CEP extension (`com.fontssync.adobe`) is installed and
 * up-to-date in `%APPDATA%\Adobe\CEP\extensions\com.fontssync.adobe`.
 * Runs non-destructively (never touches `%APPDATA%\AdobeFontSync\` user data) and
 * skips writes when SHA-256 already matches.
 */
function ensureCepExtensionInstalled({ force = false } = {}) {
    if (process.platform !== "win32") {
        return { ok: false, skipped: true, reason: "unsupported_platform" };
    }
    const appData = process.env.APPDATA;
    if (!appData) {
        return { ok: false, skipped: true, reason: "no_appdata" };
    }

    const srcDir = resolveCepSourceDir();
    if (!srcDir) {
        return { ok: false, skipped: true, reason: "source_missing" };
    }

    const dstDir = path.join(appData, "Adobe", "CEP", "extensions", CEP_BUNDLE_ID);
    const updated = [];
    const skipped = [];
    const errors = [];

    try {
        for (const [srcRel, dstRel] of MANAGED_FILES) {
            const srcFile = resolveSourceFile(srcDir, srcRel);
            if (!srcFile) continue;

            const dstFile = path.join(dstDir, dstRel);
            let needsCopy = force || !fs.existsSync(dstFile);
            if (!needsCopy) {
                try {
                    const srcStat = fs.statSync(srcFile);
                    const dstStat = fs.statSync(dstFile);
                    if (srcStat.size !== dstStat.size || sha256File(srcFile) !== sha256File(dstFile)) {
                        needsCopy = true;
                    }
                } catch {
                    needsCopy = true;
                }
            }

            if (!needsCopy) {
                skipped.push(dstRel);
                continue;
            }

            try {
                fs.mkdirSync(path.dirname(dstFile), { recursive: true });
                fs.copyFileSync(srcFile, dstFile);
                updated.push(dstRel);
            } catch (err) {
                errors.push(`${dstRel}: ${err?.message || err}`);
            }
        }

        if (updated.length > 0 || force) {
            ensurePlayerDebugMode();
        }
    } catch (err) {
        return { ok: false, error: err?.message || String(err), dstDir, updated, skipped };
    }

    return {
        ok: errors.length === 0,
        dstDir,
        srcDir,
        updated,
        skipped,
        errors,
    };
}

module.exports = {
    CEP_BUNDLE_ID,
    resolveCepSourceDir,
    ensureCepExtensionInstalled,
};
