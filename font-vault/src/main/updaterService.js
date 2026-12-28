const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");
const { app, BrowserWindow } = require("electron");
const pkg = require("../../package.json");
const { loadConfig } = require("./vaultStore");

const INSTALLER_ARTIFACT_RE = /^(Arabic[.\s_]*Font[.\s_]*Vault[.\s_-]*Setup.*|ArabicFontVault-Setup.*|Khototi[.\s_-]*(?:Fonts[.\s_-]*)?Setup.*)\.(exe|exe\.part)$/i;
const UPDATER_SCRIPT_RE = /^(afv_silent_update.*\.ps1|afv_launch_update.*\.vbs)$/i;

let activeUpdatePromise = null;
let downloadWindow = null;

function getDiagLogPath() {
    return path.join(os.tmpdir(), "afv_update.log");
}

function writeDiagLog(msg, { reset = false } = {}) {
    try {
        const line = `[${new Date().toISOString()}] [app] ${msg}\r\n`;
        const logPath = getDiagLogPath();
        if (reset) {
            fs.writeFileSync(logPath, line, "utf8");
        } else {
            fs.appendFileSync(logPath, line, "utf8");
        }
    } catch {}
}

function isAllowedLoopbackHttp(urlStr) {
    try {
        const u = new URL(urlStr);
        return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
    } catch {
        return false;
    }
}

function getHttpClient(urlStr) {
    return isAllowedLoopbackHttp(urlStr) ? http : https;
}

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
        const client = getHttpClient(url);
        const req = client.get(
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
                    const nextUrl = new URL(res.headers.location, url).toString();
                    res.resume();
                    return httpGetJson(nextUrl, maxRedirects - 1).then(resolve, reject);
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
                res.on("error", reject);
            }
        );
        req.on("timeout", () => {
            req.destroy(new Error("Update check timed out."));
        });
        req.on("error", reject);
    });
}

function resolveUpdateFeedUrl(overrideRepo = "") {
    const envFeed = String(process.env.KHOTOTI_UPDATE_FEED_URL || "").trim();
    if (envFeed && (envFeed.startsWith("https://") || isAllowedLoopbackHttp(envFeed))) {
        return { apiUrl: envFeed, repoSlug: "local-test-feed" };
    }
    const repoSlug = parseGitHubRepoSlug(overrideRepo) || getConfiguredRepoSlug();
    if (!repoSlug) return { apiUrl: "", repoSlug: "" };
    return {
        apiUrl: `https://api.github.com/repos/${repoSlug}/releases/latest`,
        repoSlug,
    };
}

async function checkForUpdates(overrideRepo = "") {
    const { apiUrl, repoSlug } = resolveUpdateFeedUrl(overrideRepo);
    const currentVersion = pkg.version || app.getVersion() || "5.3.0";
    if (!apiUrl) {
        return {
            ok: false,
            currentVersion,
            updateAvailable: false,
            error: "No GitHub repository configured for updates.",
        };
    }

    try {
        writeDiagLog(`Checking updates: current=v${currentVersion} url=${apiUrl}`);
        const data = await httpGetJson(apiUrl);
        if (data?.notFound) {
            writeDiagLog(`No published releases found (404) at ${apiUrl}`);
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

        writeDiagLog(
            `Update check result: latest=v${latestVersion} available=${updateAvailable} asset=${exeAsset?.name || "none"} size=${exeAsset?.size || 0}`
        );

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
        writeDiagLog(`Update check error: ${err.message}`);
        return {
            ok: false,
            repoSlug,
            currentVersion,
            updateAvailable: false,
            error: err.message || "Unable to reach GitHub Releases.",
        };
    }
}

function downloadFileOnce(url, destPath, onProgress, maxRedirects = 6) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let fileStream = null;
        let req = null;

        const fail = (err) => {
            if (settled) return;
            settled = true;
            try { if (req) req.destroy(); } catch {}
            try {
                if (fileStream) {
                    fileStream.destroy();
                }
            } catch {}
            reject(err);
        };

        const client = getHttpClient(url);
        req = client.get(
            url,
            {
                headers: { "User-Agent": `ArabicFontVault/${pkg.version || "5.3.0"}` },
            },
            (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
                    const nextUrl = new URL(res.headers.location, url).toString();
                    res.resume();
                    settled = true;
                    return downloadFileOnce(nextUrl, destPath, onProgress, maxRedirects - 1).then(resolve, reject);
                }
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    res.resume();
                    return fail(new Error(`Download failed (HTTP ${res.statusCode})`));
                }

                const totalBytes = Number(res.headers["content-length"] || 0);
                let downloadedBytes = 0;
                let lastEmitMs = 0;
                let lastPct = -1;
                let lastLogPct = -1;

                fileStream = fs.createWriteStream(destPath);
                const emitProg = (force = false) => {
                    const percent = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
                    const now = Date.now();
                    if (percent >= lastLogPct + 20) {
                        lastLogPct = Math.floor(percent / 20) * 20;
                        writeDiagLog(`Downloading ${percent}% (${(downloadedBytes / 1048576).toFixed(1)}/${(totalBytes / 1048576).toFixed(1)} MB)`);
                    }
                    if (!onProgress) return;
                    if (force || percent !== lastPct || now - lastEmitMs >= 120) {
                        lastEmitMs = now;
                        lastPct = percent;
                        try {
                            onProgress({ phase: "downloading", downloadedBytes, totalBytes, percent });
                        } catch {}
                    }
                };

                res.on("data", (chunk) => {
                    downloadedBytes += chunk.length;
                    emitProg(false);
                });
                res.on("error", (err) => fail(new Error(`Download stream error: ${err.message}`)));
                res.on("aborted", () => fail(new Error("Download connection aborted before completion.")));

                res.pipe(fileStream);
                fileStream.on("finish", () => {
                    fileStream.close((closeErr) => {
                        if (closeErr) return fail(closeErr);
                        if (totalBytes > 0 && downloadedBytes !== totalBytes) {
                            return fail(new Error(`Incomplete download (${downloadedBytes} / ${totalBytes} bytes).`));
                        }
                        if (settled) return;
                        settled = true;
                        if (onProgress) {
                            try {
                                onProgress({ phase: "downloaded", downloadedBytes, totalBytes: downloadedBytes, percent: 100 });
                            } catch {}
                        }
                        resolve(destPath);
                    });
                });
                fileStream.on("error", (err) => fail(err));
            }
        );

        // Idle timeout resets automatically whenever data flows
        req.setTimeout(60000, () => {
            fail(new Error("Installer download timed out (no data for 60s)."));
        });
        req.on("error", (err) => fail(err));
    });
}

async function downloadFileWithProgress(url, destPath, onProgress, maxRetries = 2) {
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            if (attempt > 0) {
                writeDiagLog(`Retrying download (attempt ${attempt + 1}/${maxRetries + 1})...`);
                try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch {}
                await new Promise((r) => setTimeout(r, 1200 * attempt));
            }
            return await downloadFileOnce(url, destPath, onProgress);
        } catch (err) {
            lastErr = err;
            writeDiagLog(`Download attempt ${attempt + 1} failed: ${err.message}`);
            try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch {}
        }
    }
    throw lastErr || new Error("Download failed.");
}

function createOrShowDownloadWindow(versionLabel = "") {
    if (typeof BrowserWindow !== "function") return null;
    try {
        if (downloadWindow && !downloadWindow.isDestroyed()) {
            downloadWindow.show();
            downloadWindow.focus();
            return downloadWindow;
        }
        const win = new BrowserWindow({
            width: 440,
            height: 138,
            resizable: false,
            minimizable: false,
            maximizable: false,
            closable: false,
            alwaysOnTop: true,
            center: true,
            frame: true,
            autoHideMenuBar: true,
            title: "Khototi Fonts Updater",
            backgroundColor: "#ffffff",
            show: false,
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
            },
        });
        const safeLabel = String(versionLabel || "update").replace(/[<>&"']/g, "");
        const html = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:18px 22px;background:#fff;color:#111;font-family:'Segoe UI',system-ui,sans-serif;overflow:hidden;user-select:none}
#lbl{font-size:13px;font-weight:500;margin-bottom:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.track{width:100%;height:18px;background:#e6e6e6;border:1px solid #d0d0d0;border-radius:3px;overflow:hidden}
#fill{height:100%;width:0%;background:#111;transition:width 120ms linear}
</style></head><body>
<div id="lbl">Downloading Khototi Fonts ${safeLabel}…</div>
<div class="track"><div id="fill"></div></div>
</body></html>`;
        win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        win.once("ready-to-show", () => {
            if (!win.isDestroyed()) {
                win.show();
                win.focus();
            }
        });
        downloadWindow = win;
        return win;
    } catch (err) {
        writeDiagLog(`Download progress window warning: ${err.message}`);
        return null;
    }
}

function updateDownloadWindow(text, percent) {
    try {
        if (!downloadWindow || downloadWindow.isDestroyed()) return;
        const pct = Math.max(0, Math.min(100, Number(percent) || 0));
        const js = `(()=>{const l=document.getElementById('lbl');const f=document.getElementById('fill');if(l)l.textContent=${JSON.stringify(String(text || ""))};if(f)f.style.width='${pct}%';})();`;
        downloadWindow.webContents.executeJavaScript(js).catch(() => {});
    } catch {}
}

function closeDownloadWindow() {
    try {
        if (downloadWindow && !downloadWindow.isDestroyed()) {
            downloadWindow.destroy();
        }
    } catch {}
    downloadWindow = null;
}

function getPowerShellPath() {
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const full = path.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return fs.existsSync(full) ? full : "powershell.exe";
}

function getWScriptPath() {
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const full = path.join(sysRoot, "System32", "wscript.exe");
    return fs.existsSync(full) ? full : "wscript.exe";
}

function vbsDoubleQuote(value) {
    return String(value || "").replace(/"/g, '""');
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
        "Add-Type @'",
        "using System;",
        "using System.Runtime.InteropServices;",
        "public static class AfvWin32 {",
        "    [DllImport(\"kernel32.dll\")] public static extern IntPtr GetConsoleWindow();",
        "    [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);",
        "    [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr hWnd);",
        "    [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd);",
        "}",
        "'@",
        "",
        // Ensure any console window is hidden while our WinForms dialog is explicitly shown
        "$consoleHwnd = [AfvWin32]::GetConsoleWindow()",
        "if ($consoleHwnd -ne [IntPtr]::Zero) { [void][AfvWin32]::ShowWindow($consoleHwnd, 0) }",
        "",
        `$installer = '${psSingleQuote(installerPath)}'`,
        `$appExe = '${psSingleQuote(appExePath)}'`,
        `$selfScript = '${psSingleQuote(scriptPath)}'`,
        `$launcherVbs = '${psSingleQuote(path.join(path.dirname(scriptPath), "afv_launch_update.vbs"))}'`,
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
        "        \"[$ts] [ps1] $msg\" | Out-File -FilePath $logFile -Append -Encoding utf8 -ErrorAction SilentlyContinue",
        "    } catch {}",
        "}",
        "",
        "Write-UpdateLog \"Updater helper started (pid=$PID, targetPid=$appPid, installer=$installer, appExe=$appExe, args=$installerArgs)\"",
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
        "# Pure STA-thread Timer state machine (avoids PS 5.1 BackgroundWorker runspace crashes)",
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
        "        if ($script:ticks -eq 1 -and $script:phase -eq 'waiting_exit') {",
        "            [void][AfvWin32]::ShowWindow($form.Handle, 5)",
        "            [void][AfvWin32]::SetForegroundWindow($form.Handle)",
        "            $vis = [AfvWin32]::IsWindowVisible($form.Handle)",
        "            Write-UpdateLog \"Progress window visible=$vis hwnd=$($form.Handle)\"",
        "        }",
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
        "                            $rp = Start-Process -FilePath $exeToRun -PassThru",
        "                            Write-UpdateLog \"Relaunched pid=$($rp.Id)\"",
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
        "    [void][AfvWin32]::ShowWindow($form.Handle, 5)",
        "    [void][AfvWin32]::SetForegroundWindow($form.Handle)",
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
        "try { Remove-Item -LiteralPath $launcherVbs -Force -ErrorAction SilentlyContinue } catch {}",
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
    writeDiagLog(`Starting update download: asset=${assetName || "default"} url=${downloadUrl}`, { reset: true });
    await cleanupOldUpdateArtifacts({ includeFresh: true });

    const safeName = path.basename(String(assetName || "ArabicFontVault-Setup.exe")).replace(/[^a-zA-Z0-9._ -]/g, "_");
    const targetPath = path.join(os.tmpdir(), safeName);
    const partPath = `${targetPath}.part`;

    const versionMatch = String(assetName || "").match(/(\d+\.\d+\.\d+)/);
    const verLabel = versionMatch ? `v${versionMatch[1]}` : "update";
    const showWin = Boolean(silent && relaunch && process.platform === "win32");
    if (showWin) {
        createOrShowDownloadWindow(verLabel);
    }

    try {
        await downloadFileWithProgress(downloadUrl, partPath, (prog) => {
            if (showWin && prog) {
                const pct = Math.max(0, Math.min(100, Number(prog.percent) || 0));
                const mbInfo = prog.totalBytes
                    ? ` (${(prog.downloadedBytes / 1048576).toFixed(1)} / ${(prog.totalBytes / 1048576).toFixed(1)} MB)`
                    : "";
                const label = prog.phase === "downloaded"
                    ? `Download complete — preparing ${verLabel}…`
                    : `Downloading Khototi Fonts ${verLabel}… ${pct}%${mbInfo}`;
                updateDownloadWindow(label, pct);
            }
            if (onProgress) onProgress(prog);
        });
        const stat = fs.statSync(partPath);
        if (!stat || stat.size < 1024 * 1024) {
            throw new Error("Downloaded installer appears incomplete.");
        }
        if (fs.existsSync(targetPath)) {
            try { fs.unlinkSync(targetPath); } catch {}
        }
        fs.renameSync(partPath, targetPath);
        writeDiagLog(`Download complete: ${targetPath} (${stat.size} bytes)`);
    } catch (err) {
        writeDiagLog(`Download failed: ${err.message}`);
        closeDownloadWindow();
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
        throw err;
    }

    if (silent && relaunch && process.platform === "win32" && app.isPackaged) {
        const psPath = path.join(os.tmpdir(), "afv_silent_update.ps1");
        const vbsPath = path.join(os.tmpdir(), "afv_launch_update.vbs");
        const logPath = getDiagLogPath();
        const script = buildSilentUpdaterScript({
            installerPath: targetPath,
            appExePath: process.execPath,
            scriptPath: psPath,
            appPid: process.pid,
            logPath,
            relaunch: true,
        });
        fs.writeFileSync(psPath, `\uFEFF${script}`, "utf8");

        const psExe = getPowerShellPath();
        const wscriptExe = getWScriptPath();
        // Launch PowerShell via wscript.exe (GUI subsystem) so Node's DETACHED_PROCESS
        // flag does not break powershell.exe console/startup and cause silent exit 0.
        const cmdLine = `"${psExe}" -STA -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${psPath}"`;
        const vbsBody = `CreateObject("WScript.Shell").Run "${vbsDoubleQuote(cmdLine)}", 0, False\r\n`;
        fs.writeFileSync(vbsPath, `\uFEFF${vbsBody}`, "utf16le");

        writeDiagLog(`Launching updater helper via wscript: ${wscriptExe} //B //Nologo ${vbsPath}`);
        const child = spawn(wscriptExe, ["//B", "//Nologo", vbsPath], {
            detached: true,
            stdio: "ignore",
        });
        await new Promise((resolve, reject) => {
            let settled = false;
            child.once("error", (err) => {
                writeDiagLog(`wscript spawn error: ${err.message}`);
                if (!settled) {
                    settled = true;
                    reject(new Error(`Failed to launch updater helper: ${err.message}`));
                }
            });
            child.once("spawn", () => {
                writeDiagLog(`wscript spawned (pid=${child.pid})`);
                if (!settled) {
                    settled = true;
                    child.unref();
                    resolve();
                }
            });
            setTimeout(() => {
                if (!settled) {
                    settled = true;
                    if (child.pid) child.unref();
                    resolve();
                }
            }, 300);
        });

        // Wait briefly for the PowerShell helper to confirm startup in afv_update.log before exiting
        let helperConfirmed = false;
        const waitStart = Date.now();
        while (Date.now() - waitStart < 8000) {
            try {
                if (fs.existsSync(logPath) && fs.readFileSync(logPath, "utf8").includes("Updater helper started")) {
                    helperConfirmed = true;
                    break;
                }
            } catch {}
            await new Promise((r) => setTimeout(r, 120));
        }
        if (helperConfirmed) {
            writeDiagLog(`Updater helper startup confirmed in ${Date.now() - waitStart}ms`);
        } else {
            writeDiagLog("WARNING: Updater helper did not confirm startup within 8s; falling back to direct installer launch");
            try {
                const fb = spawn(targetPath, [], { detached: true, stdio: "ignore" });
                fb.unref();
            } catch {}
            try { fs.unlinkSync(psPath); } catch {}
            try { fs.unlinkSync(vbsPath); } catch {}
        }
    } else {
        const args = silent ? ["/S"] : [];
        const child = spawn(targetPath, args, {
            detached: true,
            stdio: "ignore",
        });
        child.unref();
    }

    closeDownloadWindow();
    writeDiagLog("Exiting app for update installation (app.exit(0) in 350ms)");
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
    getDiagLogPath,
};
