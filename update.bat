@echo off
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 goto nopython
chcp 65001 >nul
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
python tools\sync.py
if errorlevel 1 goto syncerr
if exist "tools\publish_config.json" (
  echo.
  echo Publishing to Cloudflare Pages...
  python tools\publish.py --trigger MANUAL
  if errorlevel 1 goto puberr
) else (
  echo.
  echo [!] tools\publish_config.json not found - only local data updated.
  echo     Create it to publish the site to Cloudflare Pages (see README.md).
)
echo.
echo Done. Open index.html and press F5.
goto end
:nopython
echo [ERROR] Python 3 not found in PATH. Install Python and run update.bat again.
goto end
:syncerr
echo.
echo [ERROR] Catalog sync failed. See details above.
goto end
:puberr
echo.
echo [ERROR] Local data updated, but publishing failed. See details above.
:end
echo.
pause
