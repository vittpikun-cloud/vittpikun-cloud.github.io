@echo off
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 goto nopython
chcp 65001 >nul
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
python tools\publish.py --trigger MANUAL
if errorlevel 1 goto puberr
goto end
:nopython
echo [ERROR] Python 3 not found in PATH. Install Python and run again.
goto end
:puberr
echo.
echo [ERROR] Publishing failed. See details above.
:end
echo.
pause
