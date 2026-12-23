@echo off
title OSS-UI (debug port 9222)
cd /d "%~dp0"

rem Same as launch.bat, but exposes the DevTools protocol on 9222 so an agent can
rem read and drive the rendered UI. Not for normal use.
rem
rem Cloud cannot be reached from here: connect() in libs/runtime.ts pins the client
rem to the local app server, so an inherited LETTA_API_KEY has no effect. Do not
rem clear LETTA_* variables here: the app server needs them to find this machine's
rem local agent store, and clearing them leaves the app with no agents at all.
set OSS_UI_DEBUG_PORT=9222

if exist "%USERPROFILE%\.bun\bin\bun.exe" set "PATH=%USERPROFILE%\.bun\bin;%PATH%"

where bun >nul 2>nul
if errorlevel 1 (
  echo Bun is not installed. Get it from https://bun.sh then run this again.
  pause
  exit /b 1
)

bun run dev

echo.
echo OSS-UI exited. Scroll up for the error.
pause
