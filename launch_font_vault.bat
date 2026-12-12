@echo off
setlocal
title Arabic Font Vault - Launcher

set "ELECTRON_RUN_AS_NODE="
set "PATH=%PATH:"=%"
set "VAULT_DIR=%~dp0font-vault"
set "ELECTRON_EXE=%VAULT_DIR%\node_modules\electron\dist\electron.exe"

if not exist "%ELECTRON_EXE%" (
    echo [!] Electron runtime not found. Installing dependencies...
    pushd "%VAULT_DIR%"
    call npm install --no-audit --no-fund
    popd
)

start "" "%ELECTRON_EXE%" "%VAULT_DIR%"
exit /b 0
