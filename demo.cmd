@echo off
REM Neuesten Stand holen und Demo starten (Doppelklick genuegt)
cd /d "%~dp0"
git pull --ff-only
node scripts\demo-server.mjs
pause
