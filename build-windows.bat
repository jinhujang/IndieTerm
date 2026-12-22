@echo off
REM Build IndieTerm Windows installer (requires Node.js 20+)
cd /d "%~dp0"
call npm install || goto :err
call npm run dist || goto :err
echo.
echo Done: dist\IndieTerm-Setup-1.4.6.exe
pause
exit /b 0
:err
echo Build failed.
pause
exit /b 1
