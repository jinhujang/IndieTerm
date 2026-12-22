@echo off
REM Build IndieTerm Windows installer (requires Node.js 20+)
cd /d "%~dp0"
REM If signing\IndieTerm-codesign.pfx exists, the exe and installer are code-signed (the PFX is never committed)
if exist "signing\IndieTerm-codesign.pfx" (
  set "CSC_LINK=%~dp0signing\IndieTerm-codesign.pfx"
  set "CSC_KEY_PASSWORD="
  echo Code signing: signing\IndieTerm-codesign.pfx
)
call npm install || goto :err
call npm run dist || goto :err
echo.
echo Done: dist\IndieTerm-Setup-1.4.8.exe
pause
exit /b 0
:err
echo Build failed.
pause
exit /b 1
