@echo off
setlocal
cd /d "%~dp0.."

set "PATH=C:\Program Files\nodejs;%LOCALAPPDATA%\Python\pythoncore-3.15-64;%PATH%"

set "NODE_EXE="
for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%I"
if not defined NODE_EXE if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"

set "PYTHON_EXE="
if exist "%LOCALAPPDATA%\Python\pythoncore-3.15-64\python.exe" set "PYTHON_EXE=%LOCALAPPDATA%\Python\pythoncore-3.15-64\python.exe"
if not defined PYTHON_EXE for /f "delims=" %%I in ('where python 2^>nul') do if not defined PYTHON_EXE set "PYTHON_EXE=%%I"

if not defined NODE_EXE (
    echo [ERROR] node.exe not found. Please install Node.js or update NODE_EXE in this script.
    pause
    exit /b 1
)
if not defined PYTHON_EXE (
    echo [ERROR] python.exe not found. Please install Python 3.15 or update PYTHON_EXE in this script.
    pause
    exit /b 1
)

if exist "catalog-builder\cache\PAUSE_M2" del /f /q "catalog-builder\cache\PAUSE_M2"

echo ============================================================
echo   Phase M2 Full - HarfBuzz Specimens + Qwen2.5-VL-3B (RTX 4070)
echo ============================================================
echo   Node:   %NODE_EXE%
echo   Python: %PYTHON_EXE%
echo ------------------------------------------------------------
echo   To PAUSE and SAVE cleanly at any time:
echo     - Press Ctrl+C ONCE in this window, OR
echo     - Double-click catalog-builder\pause_m2.bat
echo   To RESUME later:
echo     - Run catalog-builder\run_m2_full.bat again
echo ============================================================
echo.

echo [Step 1/2] Rendering Arabic + Latin specimens (resumable)...
"%NODE_EXE%" catalog-builder\src\render_specimens_v2.js --workers=4
set "RC=%ERRORLEVEL%"
if "%RC%"=="2" (
    echo.
    echo [M2] Paused during specimen rendering. Progress saved. Run run_m2_full.bat to resume.
    pause
    exit /b 0
)
if not "%RC%"=="0" (
    echo.
    echo [M2] Specimen rendering exited with error %RC%.
    pause
    exit /b %RC%
)

echo.
echo [Step 2/2] Running Qwen2.5-VL-3B-Instruct classification (batch_size=4, 24 tags, resumable)...
"%PYTHON_EXE%" catalog-builder\src\classify_vlm_v2.py --manifest catalog-builder\cache\specimens\full_manifest.json --output vault_snapshots\vlm_labels_v2.jsonl --batch-size 4 --review-html docs\metadata\review_m2_vlm.html
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" (
    echo [M2] Finished or paused cleanly. All completed labels are saved to vault_snapshots\vlm_labels_v2.jsonl.
) else (
    echo [M2] Classifier exited with error %RC%. Completed labels remain saved in vault_snapshots\vlm_labels_v2.jsonl.
)
pause
exit /b %RC%
