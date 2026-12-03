@echo off
rem Startet den lokalen Shop-Admin und öffnet ihn im Browser.
rem Voraussetzung: Node.js ist installiert (https://nodejs.org).
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js fehlt. Bitte von https://nodejs.org installieren und dieses Fenster neu starten.
  pause
  exit /b 1
)
start "" http://127.0.0.1:4000/admin
node tools\admin-server.js
pause
