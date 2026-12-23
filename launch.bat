@echo off
title OSS-UI
cd /d "%~dp0"

rem Bun is not always on PATH for processes started outside a terminal, and the
rem npm scripts shell out to `bun` again, so put its folder on PATH first.
if exist "%USERPROFILE%\.bun\bin\bun.exe" set "PATH=%USERPROFILE%\.bun\bin;%PATH%"

where bun >nul 2>nul
if errorlevel 1 (
  echo Bun is not installed. Get it from https://bun.sh then run this again.
  rem Never pause: a hidden window waiting on a keypress looks like "nothing happened".
  exit /b 1
)

rem A dev server left over from an earlier launch holds port 5173, and vite is
rem strict about its port, so the whole stack would die before a window opens.
rem Stop this app's own vite before starting a new one.
powershell -NoProfile -Command "$ids = (Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue).OwningProcess | Sort-Object -Unique; foreach ($id in $ids) { $p = Get-CimInstance Win32_Process -Filter \"ProcessId=$id\"; if ($p.CommandLine -match 'letta-oss-ui.*vite') { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } }" >nul 2>&1

echo Starting OSS-UI. This window stays open; closing it stops the app.
bun run dev
set "CODE=%ERRORLEVEL%"

echo.
echo OSS-UI exited with code %CODE%. Scroll up for the error.
rem No pause: with launch-hidden.vbs this window is invisible, so a keypress
rem could never come and the dead window would stay forever.
exit /b %CODE%
