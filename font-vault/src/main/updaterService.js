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

const INSTALLER_ARTIFACT_RE = /^(Arabic[.\s_]*Font[.\s_]*Vault[.\s_-]*Setup.*|ArabicFontVault-Setup.*)\.(exe|exe\.part)$/i;
const UPDATER_SCRIPT_RE = /^afv_silent_update.*\.ps1$/i;

async function cleanupOldUpdateArtifacts({ includeFresh = false } = {}) {
    const tmpDir = os.tmpdir();
    let removed = 0;
    const minAgeMs = includeFresh ? 0 : 5 * 60 * 1000;
    const now = Date.now();
    try {
        const entries = await fs.promises.readdir(tmpDir);
        for (const name of entries) {
            if (!INSTALLER_ARTIFACT_RE.test(name) && !UPDATER_SCRIPT_RE.test(name)) continue;
            const full = path.join(tmpDir, name);
            try {
                const st = await fs.promises.stat(full);
                if (!st.isFile()) continue;
                if (minAgeMs > 0 && now - st.mtimeMs < minAgeMs) continue;
                await fs.promises.unlink(full);
                removed++;
            } catch {
                // ignore locked/in-use files
            }
        }
    } catch {}
    return removed;
}

async function downloadAndInstallUpdate({ downloadUrl, assetName, silent = true, relaunch = true }, onProgress) {
    if (!downloadUrl) throw new Error("No Windows installer asset URL found in release.");
    await cleanupOldUpdateArtifacts({ includeFresh: true });

    const safeName = path.basename(String(assetName || "ArabicFontVault-Setup.exe")).replace(/[^a-zA-Z0-9._ -]/g, "_");
    const targetPath = path.join(os.tmpdir(), safeName);
    const partPath = `${targetPath}.part`;

    try {
        await downloadFileWithProgress(downloadUrl, partPath, onProgress);
        const stat = fs.statSync(partPath);
        if (!stat || stat.size < 1024 * 1024) {
            throw new Error("Downloaded installer appears incomplete.");
        }
        if (fs.existsSync(targetPath)) {
            try { fs.unlinkSync(targetPath); } catch {}
        }
        fs.renameSync(partPath, targetPath);
    } catch (err) {
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
        throw err;
    }

    if (silent && relaunch && process.platform === "win32" && app.isPackaged) {
        const psPath = path.join(os.tmpdir(), "afv_silent_update.ps1");
        const q = (s) => String(s || "").replace(/'/g, "''");
        const pid = process.pid;
        const script = [
            "$ErrorActionPreference = 'SilentlyContinue'",
            "Add-Type -AssemblyName System.Windows.Forms",
            "Add-Type -AssemblyName System.Drawing",
            "[System.Windows.Forms.Application]::EnableVisualStyles()",
            "",
            "$form = New-Object System.Windows.Forms.Form",
            "$form.Text = 'Khototi Fonts Updater'",
            "$form.Width = 440",
            "$form.Height = 135",
            "$form.StartPosition = 'CenterScreen'",
            "$form.FormBorderStyle = 'FixedDialog'",
            "$form.MaximizeBox = $false",
            "$form.MinimizeBox = $false",
            "$form.ControlBox = $false",
            "$form.TopMost = $true",
            "$form.BackColor = [System.Drawing.Color]::White",
            "",
            "$lbl = New-Object System.Windows.Forms.Label",
            "$lbl.Left = 22; $lbl.Top = 20; $lbl.Width = 390; $lbl.Height = 24",
            "$lbl.Font = New-Object System.Drawing.Font('Segoe UI', 10)",
            "$lbl.Text = 'Closing Khototi Fonts...'",
            "$form.Controls.Add($lbl)",
            "",
            "$bar = New-Object System.Windows.Forms.ProgressBar",
            "$bar.Left = 22; $bar.Top = 54; $bar.Width = 382; $bar.Height = 20",
            "$bar.Style = 'Marquee'",
            "$bar.MarqueeAnimationSpeed = 28",
            "$form.Controls.Add($bar)",
            "",
            "$installer = '" + q(targetPath) + "'",
            "$appExe = '" + q(process.execPath) + "'",
            "$selfScript = '" + q(psPath) + "'",
            `$appPid = ${pid}`,
            "",
            "$form.Add_Shown({",
            "    $form.Activate()",
            "    $worker = [System.ComponentModel.BackgroundWorker]::new()",
            "    $worker.WorkerReportsProgress = $true",
            "    $worker.Add_DoWork({",
            "        param($s, $e)",
            "        $cfg = $e.Argument",
            "        $s.ReportProgress(10, 'Closing Khototi Fonts...')",
            "        for ($i = 0; $i -lt 30; $i++) {",
            "            $p = Get-Process -Id $cfg.appPid -ErrorAction SilentlyContinue",
            "            if (-not $p) { break }",
            "            Start-Sleep -Milliseconds 300",
            "        }",
            "        Get-Process -Name 'Arabic Font Vault' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue",
            "        Start-Sleep -Milliseconds 500",
            "        $s.ReportProgress(45, 'Installing update... please wait')",
            "        $proc = Start-Process -FilePath $cfg.installer -ArgumentList '/S' -Wait -PassThru",
            "        if (-not $proc -or $proc.ExitCode -ne 0) {",
            "            $s.ReportProgress(60, 'Launching installer...')",
            "            Start-Process -FilePath $cfg.installer -Wait",
            "        }",
            "        $s.ReportProgress(100, 'Update complete! Launching Khototi Fonts...')",
            "        Start-Sleep -Milliseconds 600",
            "        if (Test-Path $cfg.appExe) { Start-Process -FilePath $cfg.appExe }",
            "    })",
            "    $worker.Add_ProgressChanged({",
            "        param($s, $e)",
            "        $lbl.Text = [string]$e.UserState",
            "        if ($e.ProgressPercentage -ge 100) {",
            "            $bar.Style = 'Continuous'",
            "            $bar.Value = 100",
            "        }",
            "    })",
            "    $worker.Add_RunWorkerCompleted({",
            "        $form.Close()",
            "    })",
            "    $worker.RunWorkerAsync(@{ installer = $installer; appExe = $appExe; appPid = $appPid })",
            "})",
            "[void]$form.ShowDialog()",
            "Remove-Item -Path $installer -Force -ErrorAction SilentlyContinue",
            "Remove-Item -Path $selfScript -Force -ErrorAction SilentlyContinue",
        ].join("\r\n");
        fs.writeFileSync(psPath, script, "utf8");
        const child = spawn(
            "powershell.exe",
            ["-STA", "-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", psPath],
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

    // Exit cleanly shortly after launching updater so all file locks are released immediately
    setTimeout(() => {
        app.exit(0);
    }, 350);

    return { ok: true, installerPath: targetPath, silent: Boolean(silent), relaunch: Boolean(relaunch) };
}

module.exports = {
    checkForUpdates,
    downloadAndInstallUpdate,
    cleanupOldUpdateArtifacts,
    getConfiguredRepoSlug,
    compareSemver,
};
