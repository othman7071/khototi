$ErrorActionPreference = 'SilentlyContinue'
$snapDir = Resolve-Path (Join-Path $PSScriptRoot "..\vault_snapshots")
$rwFile = Join-Path $snapDir "RAILWAY_PROGRESS.txt"
$locFile = Join-Path $snapDir "LOCAL_HEAVY_PROGRESS.txt"

[Console]::CursorVisible = $false
try {
    Clear-Host
    while ($true) {
        [Console]::SetCursorPosition(0, 0)
        $rwText = if (Test-Path $rwFile) { Get-Content $rwFile -Raw } else { "Waiting for RAILWAY_PROGRESS.txt..." }
        $locText = if (Test-Path $locFile) { Get-Content $locFile -Raw } else { "Waiting for LOCAL_HEAVY_PROGRESS.txt..." }
        $out = ($rwText.TrimEnd() + "`n`n" + $locText.TrimEnd()) -split "`r?`n"
        foreach ($line in $out) {
            $pad = [Math]::Max(0, [Console]::WindowWidth - 1 - $line.Length)
            Write-Host ($line + (" " * $pad))
        }
        for ($k = 0; $k -lt 4; $k++) {
            Write-Host (" " * [Math]::Max(0, [Console]::WindowWidth - 1))
        }
        Start-Sleep -Seconds 3
    }
} finally {
    [Console]::CursorVisible = $true
}
