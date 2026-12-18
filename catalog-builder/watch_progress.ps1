$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$snapDir = Resolve-Path (Join-Path $PSScriptRoot "..\vault_snapshots")
$rwFile = Join-Path $snapDir "RAILWAY_PROGRESS.txt"
$locFile = Join-Path $snapDir "LOCAL_HEAVY_PROGRESS.txt"

$ESC = [char]27
$GREEN = "$ESC[92m"
$CYAN = "$ESC[96m"
$YELLOW = "$ESC[93m"
$RED = "$ESC[91m"
$DIM = "$ESC[90m"
$BOLD = "$ESC[1m"
$RESET = "$ESC[0m"

function Format-ColoredLine($line) {
    $l = $line
    if ($l -match '^KHOTOTI V8') {
        return "$BOLD$CYAN$l$RESET"
    }
    if ($l -match '^=+$') {
        return "$DIM$l$RESET"
    }
    # Highlight filled bar portions + percentages + OK/speed/ETA/ONLINE in green
    $l = $l -replace '([█]+)', "$GREEN`$1$RESET"
    $l = $l -replace '([░]+)', "$DIM`$1$RESET"
    $l = $l -replace '(\d+\.\d+%|\(\d[\d,]*/\d[\d,]*\)|\d+\.\d+ MB/s|\d+\.\d+ packs/m|ETA [^\s|]+|ONLINE|ok=\d[\d,]*|downloaded=[^\s(]+ MB|Tier3=\d[\d,]*|T3 Foundries=\d[\d,]*)', "$GREEN`$1$RESET"
    $l = $l -replace '(fail=[1-9]\d*|UNREACHABLE)', "$RED`$1$RESET"
    $l = $l -replace '(- [^\(]+\(target: [^\)]+\))', "$YELLOW`$1$RESET"
    return $l
}

[Console]::CursorVisible = $false
try {
    Clear-Host
    $watcher = New-Object System.IO.FileSystemWatcher
    $watcher.Path = $snapDir
    $watcher.Filter = "*_PROGRESS.txt"
    $watcher.NotifyFilter = [System.IO.NotifyFilters]::LastWrite
    $watcher.EnableRaisingEvents = $true

    while ($true) {
        [Console]::SetCursorPosition(0, 0)
        $rwText = if (Test-Path $rwFile) { [System.IO.File]::ReadAllText($rwFile, [System.Text.Encoding]::UTF8) } else { "Waiting for RAILWAY_PROGRESS.txt..." }
        $locText = if (Test-Path $locFile) { [System.IO.File]::ReadAllText($locFile, [System.Text.Encoding]::UTF8) } else { "Waiting for LOCAL_HEAVY_PROGRESS.txt..." }
        $out = ($rwText.TrimEnd() + "`n`n" + $locText.TrimEnd()) -split "`r?`n"
        $width = [Math]::Max(80, [Console]::WindowWidth - 1)
        foreach ($line in $out) {
            $pad = [Math]::Max(0, $width - $line.Length)
            $colored = Format-ColoredLine $line
            [Console]::WriteLine($colored + (" " * $pad))
        }
        for ($k = 0; $k -lt 4; $k++) {
            [Console]::WriteLine(" " * $width)
        }
        # Wake semi-instantaneously on txt update, max 3s fallback
        $null = $watcher.WaitForChanged([System.IO.WatcherChangeTypes]::Changed, 3000)
    }
} finally {
    if ($watcher) { $watcher.Dispose() }
    [Console]::CursorVisible = $true
}
