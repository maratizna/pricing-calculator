@echo off
setlocal
chcp 65001 >nul
title Calendar bridge
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 18 or newer from https://nodejs.org/ and run calendar-bridge.cmd again.
  echo.
  pause
  exit /b 1
)
node "%~dp0calendar-bridge.cjs"
if errorlevel 1 (
  echo.
  pause
)
endlocal
