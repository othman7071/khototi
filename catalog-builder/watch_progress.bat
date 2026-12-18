@echo off
chcp 65001 >nul
title Khototi v8 - Live Progress Monitor
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0watch_progress.ps1"
