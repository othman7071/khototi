@echo off
setlocal EnableDelayedExpansion
title Adobe Favorite Fonts Sync v3.0 - Safe Live Dock Installer

set "BASE_DIR=%~dp0"
if "%BASE_DIR:~-1%"=="\" set "BASE_DIR=%BASE_DIR:~0,-1%"

echo ========================================================
echo   Adobe Favorite Fonts Sync v3.0 (PS + AI + AE)
echo   Safe Live Dock + Smart Script-Aware Font Preview
echo ========================================================
echo.

:: 0. Stop any legacy background watcher daemon & remove startup script
if exist "%BASE_DIR%\watcher.pid" (
    set /p WPID=<"%BASE_DIR%\watcher.pid"
    taskkill /F /PID !WPID! >nul 2>&1
    del /F /Q "%BASE_DIR%\watcher.pid" >nul 2>&1
)
set "STARTUP_VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\AdobeFavoriteFontsSync.vbs"
if exist "%STARTUP_VBS%" del /F /Q "%STARTUP_VBS%" >nul 2>&1

:: 1. Enable CEP PlayerDebugMode for CSXS 9..16
echo [1/4] Enabling Adobe CEP PlayerDebugMode in Registry...
for %%V in (9 10 11 12 13 14 15 16) do (
    reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d "1" /f >nul 2>&1
)

:: 2. Deploy CEP Extension v3.0 to User, System, and D:\Program Files CEP Folders
echo [2/4] Deploying CEP Extension v3.0 (com.fontssync.adobe)...
set "USER_CEP=%APPDATA%\Adobe\CEP\extensions\com.fontssync.adobe"
if not exist "%USER_CEP%" mkdir "%USER_CEP%"
xcopy /E /I /Y "%BASE_DIR%\cep\*" "%USER_CEP%\" >nul
copy /Y "%BASE_DIR%\sync_engine.py" "%USER_CEP%\sync_engine.py" >nul

for %%D in (
    "C:\Program Files (x86)\Common Files\Adobe\CEP\extensions"
    "C:\Program Files\Common Files\Adobe\CEP\extensions"
    "D:\Program Files\Adobe After Effects 2026\Support Files\CEP\extensions"
    "D:\Program Files\Adobe After Effects 2027\Support Files\CEP\extensions"
    "D:\Program Files\Adobe Photoshop 2026\Required\CEP\extensions"
    "D:\Program Files\Adobe Photoshop 2027\Required\CEP\extensions"
    "D:\Program Files\Adobe Illustrator 2027\Support Files\Required\CEP\extensions"
) do (
    if exist "%%~D" (
        mkdir "%%~D\com.fontssync.adobe" >nul 2>&1
        xcopy /E /I /Y "%BASE_DIR%\cep\*" "%%~D\com.fontssync.adobe\" >nul 2>&1
        copy /Y "%BASE_DIR%\sync_engine.py" "%%~D\com.fontssync.adobe\sync_engine.py" >nul 2>&1
    )
)

:: 3. Verify & Restore any wiped Adobe Prefs from backups (Safe Rollback)
echo [3/4] Verifying Adobe native preference files (Read-Only check)...
python "%BASE_DIR%\sync_engine.py" restore-backups >nul

:: 4. Run Read-Only Native Star Import into %APPDATA%\AdobeFontSync\master_favorites.json
echo [4/4] Building font script cache ^& importing native stars (Read-Only)...
python "%BASE_DIR%\sync_engine.py" import-native

echo.
echo ========================================================
echo   Deployment Complete (v3.0)!
echo   - CEP Panel installed to: %USER_CEP%
echo   - Database: %APPDATA%\AdobeFontSync\master_favorites.json
echo   - Open in PS/AI/AE via: Window ^> Extensions ^> Favorite Fonts Sync
echo   - Adobe native preference files are strictly READ-ONLY.
echo ========================================================
if "%1"=="--no-pause" exit /b 0
pause
