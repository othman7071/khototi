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

const INSTALLER_ARTIFACT_RE = /^(Arabic[.\s_]*Font[.\s_]*Vault[.\s_-]*Setup.*|ArabicFontVault-Setup.*|Khototi[.\s_-]*(?:Fonts[.\s_-]*)?Setup.*)\.(exe|exe\.part)$/i;
const UPDATER_SCRIPT_RE = /^afv_silent_update.*\.ps1$/i;

let activeUpdatePromise = null;

function getPowerShellPath() {
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const full = path.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return fs.existsSync(full) ? full : "powershell.exe";
}

function psSingleQuote(value) {
    return String(value || "").replace(/'/g, "''");
}

function buildSilentUpdaterScript({
    installerPath,
    appExePath,
    scriptPath,
    appPid,
    logPath,
    extraInstallerArgs = "",
    fallbackDelayMs = 600,
    maxWaitExitTicks = 40,
    maxWaitInstallTicks = 720,
    relaunch = true,
}) {
    const installDir = appExePath ? path.dirname(appExePath).replace(/[\\\/]+$/, "") : "";
    const defaultArgs = installDir ? `/S /currentuser /D=${installDir}` : "/S /currentuser";
    const installerArgs = extraInstallerArgs || defaultArgs;

    return [
        "$ErrorActionPreference = 'Continue'",
        "Add-Type -AssemblyName System.Windows.Forms",
        "Add-Type -AssemblyName System.Drawing",
        "[System.Windows.Forms.Application]::EnableVisualStyles()",
        "",
        `$installer = '${psSingleQuote(installerPath)}'`,
        `$appExe = '${psSingleQuote(appExePath)}'`,
        `$selfScript = '${psSingleQuote(scriptPath)}'`,
        `$logFile = '${psSingleQuote(logPath)}'`,
        `$installerArgs = '${psSingleQuote(installerArgs)}'`,
        `$appPid = ${Number(appPid) || 0}`,
        `$maxWaitExitTicks = ${Number(maxWaitExitTicks) || 40}`,
        `$maxWaitInstallTicks = ${Number(maxWaitInstallTicks) || 720}`,
        `$relaunchDelayTicks = ${Math.max(1, Math.ceil((Number(fallbackDelayMs) || 600) / 250))}`,
        `$shouldRelaunch = $${relaunch ? "true" : "false"}`,
        "",
        "function Write-UpdateLog([string]$msg) {",
        "    try {",
        "        $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff')",
        "        \"[$ts] $msg\" | Out-File -FilePath $logFile -Append -Encoding utf8 -ErrorAction SilentlyContinue",
        "    } catch {}",
        "}",
        "",
        "try { '' | Out-File -FilePath $logFile -Encoding utf8 -ErrorAction SilentlyContinue } catch {}",
        "Write-UpdateLog \"Updater started (pid=$PID, targetPid=$appPid, installer=$installer, appExe=$appExe, args=$installerArgs)\"",
        "",
        "$form = New-Object System.Windows.Forms.Form",
        "$form.Text = 'Khototi Fonts Updater'",
        "$form.Width = 440",
        "$form.Height = 142",
        "$form.StartPosition = 'CenterScreen'",
        "$form.FormBorderStyle = 'FixedDialog'",
        "$form.MaximizeBox = $false",
        "$form.MinimizeBox = $false",
        "$form.ControlBox = $false",
        "$form.TopMost = $true",
        "$form.BackColor = [System.Drawing.Color]::White",
        "",
        "$lbl = New-Object System.Windows.Forms.Label",
        "$lbl.Left = 22; $lbl.Top = 20; $lbl.Width = 390; $lbl.Height = 26",
        "$lbl.Font = New-Object System.Drawing.Font('Segoe UI', 10)",
        "$lbl.Text = 'Closing Khototi Fonts...'",
        "$form.Controls.Add($lbl)",
        "",
        "$bar = New-Object System.Windows.Forms.ProgressBar",
        "$bar.Left = 22; $bar.Top = 56; $bar.Width = 382; $bar.Height = 20",
        "$bar.Style = 'Marquee'",
        "$bar.MarqueeAnimationSpeed = 28",
        "$form.Controls.Add($bar)",
        "",
        "# Pure STA-thread Timer state machine (no BackgroundWorker runspace crashes in PS 5.1)",
        "$script:phase = 'waiting_exit'",
        "$script:ticks = 0",
        "$script:installProc = $null",
        "$script:installSucceeded = $false",
        "$script:closing = $false",
        "",
        "$timer = New-Object System.Windows.Forms.Timer",
        "$timer.Interval = 250",
        "",
        "function Stop-StragglerProcesses {",
        "    try {",
        "        $targetNorm = if ($appExe) { [System.IO.Path]::GetFullPath($appExe).ToLowerInvariant() } else { '' }",
        "        $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $PID }",
        "        foreach ($p in $procs) {",
        "            if ($targetNorm) {",
        "                $pPath = ''",
        "                try { $pPath = $p.Path } catch {}",
        "                if ($pPath -and [System.IO.Path]::GetFullPath($pPath).ToLowerInvariant() -eq $targetNorm) {",
        "                    Write-UpdateLog \"Stopping lingering app process pid=$($p.Id)\"",
        "                    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue",
        "                }",
        "            }",
        "        }",
        "    } catch {",
        "        Write-UpdateLog \"Stop-StragglerProcesses warning: $($_.Exception.Message)\"",
        "    }",
        "}",
        "",
        "function Start-FallbackInteractiveInstaller([string]$reason) {",
        "    Write-UpdateLog \"Falling back to interactive installer: $reason\"",
        "    $lbl.Text = 'Opening installer window...'",
        "    try {",
        "        if (Test-Path -LiteralPath $installer) {",
        "            Start-Process -FilePath $installer | Out-Null",
        "        }",
        "    } catch {",
        "        Write-UpdateLog \"Fallback installer failed: $($_.Exception.Message)\"",
        "    }",
        "    $script:phase = 'closing_after_wait'",
        "    $script:ticks = 0",
        "}",
        "",
        "$timer.Add_Tick({",
        "    try {",
        "        $script:ticks++",
        "        switch ($script:phase) {",
        "            'waiting_exit' {",
        "                $alive = $false",
        "                if ($appPid -gt 0) {",
        "                    $p = Get-Process -Id $appPid -ErrorAction SilentlyContinue",
        "                    if ($p) { $alive = $true }",
        "                }",
        "                if (-not $alive -or $script:ticks -ge $maxWaitExitTicks) {",
        "                    if ($alive) { Write-UpdateLog \"Target PID $appPid still alive after $script:ticks ticks; stopping stragglers\" }",
        "                    Stop-StragglerProcesses",
        "                    $script:phase = 'settle_before_install'",
        "                    $script:ticks = 0",
        "                }",
        "            }",
        "            'settle_before_install' {",
        "                if ($script:ticks -ge 2) {",
        "                    $script:phase = 'starting_install'",
        "                    $script:ticks = 0",
        "                }",
        "            }",
        "            'starting_install' {",
        "                if (-not (Test-Path -LiteralPath $installer)) {",
        "                    Write-UpdateLog \"ERROR: Installer missing at $installer\"",
        "                    $lbl.Text = 'Update installer not found.'",
        "                    $script:phase = 'closing_after_wait'",
        "                    $script:ticks = 0",
        "                    break",
        "                }",
        "                $lbl.Text = 'Installing update... please wait'",
        "                Write-UpdateLog \"Launching silent installer: $installer $installerArgs\"",
        "                try {",
        "                    $script:installProc = Start-Process -FilePath $installer -ArgumentList $installerArgs -PassThru -ErrorAction Stop",
        "                    if (-not $script:installProc) {",
        "                        Start-FallbackInteractiveInstaller 'Start-Process returned null'",
        "                    } else {",
        "                        Write-UpdateLog \"Installer spawned (pid=$($script:installProc.Id))\"",
        "                        $script:phase = 'waiting_install'",
        "                        $script:ticks = 0",
        "                    }",
        "                } catch {",
        "                    Start-FallbackInteractiveInstaller $_.Exception.Message",
        "                }",
        "            }",
        "            'waiting_install' {",
        "                if (-not $script:installProc) {",
        "                    Start-FallbackInteractiveInstaller 'Installer handle lost'",
        "                    break",
        "                }",
        "                if ($script:installProc.HasExited) {",
        "                    $exitCode = 0",
        "                    try {",
        "                        $script:installProc.WaitForExit()",
        "                        $script:installProc.Refresh()",
        "                        $exitCode = [int]$script:installProc.ExitCode",
        "                    } catch {",
        "                        $exitCode = -1",
        "                    }",
        "                    Write-UpdateLog \"Installer exited with code=$exitCode\"",
        "                    if ($exitCode -eq 0) {",
        "                        $script:installSucceeded = $true",
        "                        $bar.Style = 'Continuous'",
        "                        $bar.Value = 100",
        "                        $lbl.Text = 'Update complete! Launching Khototi Fonts...'",
        "                        $script:phase = 'relaunching'",
        "                        $script:ticks = 0",
        "                    } else {",
        "                        Start-FallbackInteractiveInstaller \"Silent installer exited with code $exitCode\"",
        "                    }",
        "                } elseif ($script:ticks -ge $maxWaitInstallTicks) {",
        "                    Write-UpdateLog 'ERROR: Silent installer timed out'",
        "                    $lbl.Text = 'Update is taking longer than expected...'",
        "                    $script:phase = 'closing_after_wait'",
        "                    $script:ticks = 0",
        "                }",
        "            }",
        "            'relaunching' {",
        "                if ($script:ticks -ge $relaunchDelayTicks) {",
        "                    if ($shouldRelaunch) {",
        "                        $exeToRun = $appExe",
        "                        if (-not $exeToRun -or -not (Test-Path -LiteralPath $exeToRun)) {",
        "                            $fallbackExe = Join-Path $env:LOCALAPPDATA 'Programs\\Arabic Font Vault\\Arabic Font Vault.exe'",
        "                            if (Test-Path -LiteralPath $fallbackExe) { $exeToRun = $fallbackExe }",
        "                        }",
        "                        if ($exeToRun -and (Test-Path -LiteralPath $exeToRun)) {",
        "                            Write-UpdateLog \"Relaunching app: $exeToRun\"",
        "                            Start-Process -FilePath $exeToRun | Out-Null",
        "                        } else {",
        "                            Write-UpdateLog \"ERROR: Relaunch executable not found: $exeToRun\"",
        "                        }",
        "                    }",
        "                    $script:phase = 'closing_after_wait'",
        "                    $script:ticks = 0",
        "                }",
        "            }",
        "            'closing_after_wait' {",
        "                if ($script:ticks -ge 2 -and -not $script:closing) {",
        "                    $script:closing = $true",
        "                    $timer.Stop()",
        "                    $form.Close()",
        "                }",
        "            }",
        "        }",
        "    } catch {",
        "        Write-UpdateLog \"UNHANDLED TIMER ERROR (phase=$script:phase): $($_.Exception.Message)\"",
        "        if (-not $script:closing) {",
        "            $script:closing = $true",
        "            $timer.Stop()",
        "            $form.Close()",
        "        }",
        "    }",
        "})",
        "",
        "$form.Add_Shown({",
        "    $form.Activate()",
        "    $timer.Start()",
        "})",
        "$form.Add_FormClosed({",
        "    try { $timer.Stop(); $timer.Dispose() } catch {}",
        "})",
        "",
        "[void]$form.ShowDialog()",
        "",
        "if ($script:installSucceeded) {",
        "    try { Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue } catch {}",
        "    Write-UpdateLog 'Removed installer after successful update'",
        "} else {",
        "    Write-UpdateLog 'Preserved installer because silent install did not complete with exit code 0'",
        "}",
        "try { Remove-Item -LiteralPath $selfScript -Force -ErrorAction SilentlyContinue } catch {}",
    ].join("\r\n");
}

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

async function runDownloadAndInstallUpdate({ downloadUrl, assetName, silent = true, relaunch = true }, onProgress) {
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
        const logPath = path.join(os.tmpdir(), "afv_update.log");
        const script = buildSilentUpdaterScript({
            installerPath: targetPath,
            appExePath: process.execPath,
            scriptPath: psPath,
            appPid: process.pid,
            logPath,
            relaunch: true,
        });
        // Write UTF-8 with BOM so Windows PowerShell 5.1 always reads UTF-8 cleanly
        fs.writeFileSync(psPath, `\uFEFF${script}`, "utf8");

        const psExe = getPowerShellPath();
        await new Promise((resolve, reject) => {
            let settled = false;
            const child = spawn(
                psExe,
                ["-STA", "-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", psPath],
                { detached: true, stdio: "ignore", windowsHide: true }
            );
            child.once("error", (err) => {
                if (!settled) {
                    settled = true;
                    reject(new Error(`Failed to launch updater helper: ${err.message}`));
                }
            });
            child.once("spawn", () => {
                if (!settled) {
                    settled = true;
                    child.unref();
                    resolve();
                }
            });
            // Safety fallback for older Node behaviors
            setTimeout(() => {
                if (!settled && child.pid) {
                    settled = true;
                    child.unref();
                    resolve();
                }
            }, 250);
        });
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

function downloadAndInstallUpdate(opts, onProgress) {
    if (activeUpdatePromise) {
        return activeUpdatePromise;
    }
    activeUpdatePromise = runDownloadAndInstallUpdate(opts || {}, onProgress).finally(() => {
        activeUpdatePromise = null;
    });
    return activeUpdatePromise;
}

module.exports = {
    checkForUpdates,
    downloadAndInstallUpdate,
    cleanupOldUpdateArtifacts,
    buildSilentUpdaterScript,
    getPowerShellPath,
    getConfiguredRepoSlug,
    compareSemver,
};
