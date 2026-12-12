@echo off
setlocal EnableDelayedExpansion
title Favorite Fonts Sync v3.0 - Standalone Adobe Plugin Installer

set "PLUGIN_DIR=%~dp0"
if "%PLUGIN_DIR:~-1%"=="\" set "PLUGIN_DIR=%PLUGIN_DIR:~0,-1%"

echo ========================================================
echo   Favorite Fonts Sync v3.0 - Adobe Plugin Installer
echo   Supports Photoshop, Illustrator, and After Effects
echo ========================================================
echo.

echo [1/3] Enabling Adobe CEP PlayerDebugMode (CSXS 9..16)...
for %%V in (9 10 11 12 13 14 15 16) do (
    reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d "1" /f >nul 2>&1
)

echo [2/3] Deploying CEP Extension (com.fontssync.adobe)...
set "USER_CEP=%APPDATA%\Adobe\CEP\extensions\com.fontssync.adobe"
if not exist "%USER_CEP%" mkdir "%USER_CEP%"
xcopy /E /I /Y "%PLUGIN_DIR%\cep\*" "%USER_CEP%\" >nul
copy /Y "%PLUGIN_DIR%\sync_engine.py" "%USER_CEP%\sync_engine.py" >nul

for %%D in (
    "C:\Program Files (x86)\Common Files\Adobe\CEP\extensions"
    "C:\Program Files\Common Files\Adobe\CEP\extensions"
) do (
    if exist "%%~D" (
        mkdir "%%~D\com.fontssync.adobe" >nul 2>&1
        xcopy /E /I /Y "%PLUGIN_DIR%\cep\*" "%%~D\com.fontssync.adobe\" >nul 2>&1
        copy /Y "%PLUGIN_DIR%\sync_engine.py" "%%~D\com.fontssync.adobe\sync_engine.py" >nul 2>&1
    )
)

for /d %%A in ("C:\Program Files\Adobe\Adobe*" "D:\Program Files\Adobe*") do (
    for %%S in ("%%~A\Support Files\CEP\extensions" "%%~A\Required\CEP\extensions" "%%~A\Support Files\Required\CEP\extensions") do (
        if exist "%%~S" (
            mkdir "%%~S\com.fontssync.adobe" >nul 2>&1
            xcopy /E /I /Y "%PLUGIN_DIR%\cep\*" "%%~S\com.fontssync.adobe\" >nul 2>&1
            copy /Y "%PLUGIN_DIR%\sync_engine.py" "%%~S\com.fontssync.adobe\sync_engine.py" >nul 2>&1
        )
    )
)

echo [3/3] Initializing Favorites Bridge (%APPDATA%\AdobeFontSync)...
if not exist "%APPDATA%\AdobeFontSync" mkdir "%APPDATA%\AdobeFontSync"
where python >nul 2>&1
if %ERRORLEVEL%==0 (
    python "%USER_CEP%\sync_engine.py" import-native >nul 2>&1
) else (
    where py >nul 2>&1
    if %ERRORLEVEL%==0 py -3 "%USER_CEP%\sync_engine.py" import-native >nul 2>&1
)

echo.
echo ========================================================
echo   Adobe Plugin Installed Successfully!
echo   Open inside Photoshop / Illustrator / After Effects:
echo     Window ^> Extensions ^> Favorite Fonts Sync
echo ========================================================
if "%~1"=="--no-pause" exit /b 0
pause
