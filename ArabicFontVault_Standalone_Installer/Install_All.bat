@echo off
setlocal
title Arabic Font Vault + Adobe Plugin - Complete Installer

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

echo ========================================================
echo   Arabic Font Vault v6.6.0 + Favorite Fonts Sync Plugin
echo   Complete Standalone Windows Installer
echo ========================================================
echo.

echo [Step 1/2] Installing Adobe CEP Plugin (Photoshop / Illustrator / After Effects)...
call "%ROOT%\Plugin_Installer\Install_Adobe_Plugin.bat" --no-pause
echo.

echo [Step 2/2] Running Arabic Font Vault v6.6.0 Setup...
set "APP_EXE=%ROOT%\Software_Installer\Arabic Font Vault Setup 6.6.0.exe"
if not exist "%APP_EXE%" (
    echo ERROR: Missing "%APP_EXE%"
    pause
    exit /b 1
)

if "%~1"=="--silent" (
    start /wait "" "%APP_EXE%" /S
) else (
    start /wait "" "%APP_EXE%"
)

echo.
echo ========================================================
echo   Installation Finished!
echo   - Desktop App: "Arabic Font Vault"
echo   - Adobe Panel: Window ^> Extensions ^> Favorite Fonts Sync
echo   - Opening the Adobe panel automatically runs Vault in
echo     the Windows System Tray in the background.
echo ========================================================
if "%~1"=="--silent" exit /b 0
if "%~1"=="--no-pause" exit /b 0
pause
