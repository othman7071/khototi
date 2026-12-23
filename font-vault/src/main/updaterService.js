const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");
const { app } = require("electron");
const pkg = require("../../package.json");
const { loadConfig } = require("./vaultStore");

function parseGitHubRepoSlug(raw) {
    if (!raw || typeof raw !== "string") return "";
    const trimmed = raw.trim().replace(/\.git$/i, "");
    const m = trimmed.match(/github\.com[:/]([^/]+\/[^/]+)$/i);
    if (m) return m[1];
    if (/^[^/\s]+\/[^/\s]+$/.test(trimmed)) return trimmed;
    return "";
}

function getConfiguredRepoSlug() {
    try {
        const cfg = loadConfig();
        const fromCfg = parseGitHubRepoSlug(cfg.settings?.updateRepo || "");
        if (fromCfg) return fromCfg;
    } catch {}
    const repoField = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
    const fromPkg = parseGitHubRepoSlug(repoField || "");
    if (fromPkg) return fromPkg;
    const pub = Array.isArray(pkg.build?.publish) ? pkg.build.publish[0] : pkg.build?.publish;
    if (pub?.owner && pub?.repo) return `${pub.owner}/${pub.repo}`;
    return "";
}

function normalizeSemver(ver) {
    const clean = String(ver || "0.0.0").trim().replace(/^v/i, "").split("-")[0];
    const parts = clean.split(".").map((n) => parseInt(n, 10) || 0);
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function compareSemver(a, b) {
    const pa = normalizeSemver(a);
    const pb = normalizeSemver(b);
    for (let i = 0; i < 3; i++) {
        if (pa[i] > pb[i]) return 1;
        if (pa[i] < pb[i]) return -1;
    }
    return 0;
}

function httpGetJson(url, maxRedirects = 4) {
    return new Promise((resolve, reject) => {
        const req = https.get(
            url,
            {
                headers: {
                    "User-Agent": `ArabicFontVault/${pkg.version || "5.3.0"}`,
                    Accept: "application/vnd.github+json",
                },
                timeout: 12000,
            },
            (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
                    res.resume();
                    return httpGetJson(res.headers.location, maxRedirects - 1).then(resolve, reject);
                }
                let body = "";
                res.setEncoding("utf8");
                res.on("data", (chunk) => {
                    body += chunk;
                });
                res.on("end", () => {
                    if (res.statusCode === 404) {
                        return resolve({ notFound: true, statusCode: 404 });
                    }
                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        return reject(new Error(`GitHub API HTTP ${res.statusCode}`));
                    }
                    try {
                        resolve(JSON.parse(body));
                    } catch (e) {
                        reject(e);
                    }
                });
            }
        );
        req.on("timeout", () => {
            req.destroy(new Error("Update check timed out."));
        });
        req.on("error", reject);
    });
}

async function checkForUpdates(overrideRepo = "") {
    const repoSlug = parseGitHubRepoSlug(overrideRepo) || getConfiguredRepoSlug();
    const currentVersion = pkg.version || app.getVersion() || "5.3.0";
    if (!repoSlug) {
        return {
            ok: false,
            currentVersion,
            updateAvailable: false,
            error: "No GitHub repository configured for updates.",
        };
    }

    try {
        const apiUrl = `https://api.github.com/repos/${repoSlug}/releases/latest`;
        const data = await httpGetJson(apiUrl);
        if (data?.notFound) {
            return {
                ok: true,
                repoSlug,
                currentVersion,
                latestVersion: currentVersion,
                updateAvailable: false,
                noPublishedReleases: true,
                checkedAt: new Date().toISOString(),
            };
        }

        const latestVersion = String(data.tag_name || data.name || currentVersion).replace(/^v/i, "");
        const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
        const assets = Array.isArray(data.assets) ? data.assets : [];
        const exeAsset =
            assets.find((a) => /setup.*\.exe$/i.test(a.name || "")) ||
            assets.find((a) => /\.exe$/i.test(a.name || ""));

        return {
            ok: true,
            repoSlug,
            currentVersion,
            latestVersion,
            updateAvailable,
            releaseUrl: data.html_url || `https://github.com/${repoSlug}/releases`,
            releaseName: data.name || `v${latestVersion}`,
            releaseNotes: String(data.body || "").slice(0, 1500),
            publishedAt: data.published_at || "",
            downloadUrl: exeAsset?.browser_download_url || "",
            assetName: exeAsset?.name || "",
            assetSize: exeAsset?.size || 0,
            checkedAt: new Date().toISOString(),
        };
    } catch (err) {
        return {
            ok: false,
            repoSlug,
            currentVersion,
            updateAvailable: false,
            error: err.message || "Unable to reach GitHub Releases.",
        };
    }
}

function downloadFileWithProgress(url, destPath, onProgress, maxRedirects = 6) {
    return new Promise((resolve, reject) => {
        const req = https.get(
            url,
            {
                headers: { "User-Agent": `ArabicFontVault/${pkg.version || "5.3.0"}` },
                timeout: 45000,
            },
            (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
                    res.resume();
                    return downloadFileWithProgress(res.headers.location, destPath, onProgress, maxRedirects - 1).then(
                        resolve,
                        reject
                    );
                }
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    res.resume();
                    return reject(new Error(`Download failed (HTTP ${res.statusCode})`));
                }

                const totalBytes = Number(res.headers["content-length"] || 0);
                let downloadedBytes = 0;
                const fileStream = fs.createWriteStream(destPath);
                res.on("data", (chunk) => {
                    downloadedBytes += chunk.length;
                    if (onProgress) {
                        const percent = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
                        onProgress({ phase: "downloading", downloadedBytes, totalBytes, percent });
                    }
                });
                res.pipe(fileStream);
                fileStream.on("finish", () => {
                    fileStream.close(() => {
                        if (onProgress) {
                            onProgress({ phase: "downloaded", downloadedBytes, totalBytes: downloadedBytes, percent: 100 });
                        }
                        resolve(destPath);
                    });
                });
                fileStream.on("error", (err) => {
                    try { fs.unlinkSync(destPath); } catch {}
                    reject(err);
                });
            }
        );
        req.on("timeout", () => req.destroy(new Error("Installer download timed out.")));
        req.on("error", reject);
    });
}

async function downloadAndInstallUpdate({ downloadUrl, assetName, silent = true, relaunch = true }, onProgress) {
    if (!downloadUrl) throw new Error("No Windows installer asset URL found in release.");
    const safeName = path.basename(String(assetName || "ArabicFontVault-Setup.exe")).replace(/[^a-zA-Z0-9._ -]/g, "_");
    const targetPath = path.join(os.tmpdir(), safeName);

    await downloadFileWithProgress(downloadUrl, targetPath, onProgress);
    const stat = fs.statSync(targetPath);
    if (!stat || stat.size < 1024 * 1024) {
        throw new Error("Downloaded installer appears incomplete.");
    }

    if (silent && relaunch && process.platform === "win32" && app.isPackaged) {
        const psPath = path.join(os.tmpdir(), "afv_silent_update.ps1");
        const q = (s) => String(s || "").replace(/'/g, "''");
        const script = [
            "Start-Sleep -Seconds 2",
            `Start-Process -FilePath '${q(targetPath)}' -ArgumentList '/S' -Wait`,
            "Start-Sleep -Seconds 1",
            `if (Test-Path '${q(process.execPath)}') { Start-Process -FilePath '${q(process.execPath)}' }`,
            `Remove-Item -Path '${q(psPath)}' -Force -ErrorAction SilentlyContinue`,
        ].join("\r\n");
        fs.writeFileSync(psPath, script, "utf8");
        const child = spawn(
            "powershell.exe",
            ["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", psPath],
            { detached: true, stdio: "ignore", windowsHide: true }
        );
        child.unref();
    } else {
        const args = silent ? ["/S"] : [];
        const child = spawn(targetPath, args, {
            detached: true,
            stdio: "ignore",
        });
        child.unref();
    }

    // Quit cleanly shortly after launching silent installer so files can be replaced
    setTimeout(() => {
        app.quit();
    }, 650);

    return { ok: true, installerPath: targetPath, silent: Boolean(silent), relaunch: Boolean(relaunch) };
}

module.exports = {
    checkForUpdates,
    downloadAndInstallUpdate,
    getConfiguredRepoSlug,
    compareSemver,
};
