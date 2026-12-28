@echo off
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 goto nopython
chcp 65001 >nul
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
echo Local server: http://localhost:8080/  (Ctrl+C to stop)
python tools\server.py
goto end
:nopython
echo [ERROR] Python 3 not found in PATH. Install Python and run again.
pause
:end
