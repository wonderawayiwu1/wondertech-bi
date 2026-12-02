@echo off
title WonderTech BI Studio
echo ====================================================
echo   Starting WonderTech BI (API + Web Studio)...
echo   Web UI:  http://localhost:5173
echo   API:     http://localhost:4000
echo   Login:   admin@wondertech.bi / admin123
echo ====================================================
cd /d "%~dp0"
npm run dev
pause
