@echo off
setlocal
cd /d "%~dp0.."

if not exist "catalog-builder\cache" mkdir "catalog-builder\cache"
echo pause > "catalog-builder\cache\PAUSE_M2"

echo ============================================================
echo   Pause signal sent (catalog-builder\cache\PAUSE_M2)
echo   The running M2 process will finish its current batch
echo   (usually 2-10 seconds), save everything, and exit cleanly.
echo   To resume later, run catalog-builder\run_m2_full.bat
echo ============================================================
pause
