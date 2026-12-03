@echo off
setlocal
cd /d "%~dp0.."
echo === Seshat engine setup ===
where python >nul 2>nul || (echo Python not found. Install Python 3.11+ and retry. & exit /b 1)
for /f %%F in ('powershell -NoProfile -Command "[math]::Round((Get-PSDrive C).Free/1GB,1)"') do set FREEGB=%%F
echo Free disk space on C: %FREEGB% GB
powershell -NoProfile -Command "if ((Get-PSDrive C).Free/1GB -lt 3) { exit 1 }" || (echo WARNING: less than 3 GB free. Setup may fail. Nothing will be deleted automatically.)
if not exist engine\.venv (
  echo Creating virtual environment...
  python -m venv engine\.venv || exit /b 1
)
call engine\.venv\Scripts\activate.bat
python -m pip install --upgrade pip >nul
pip install -e "engine[dev]" || exit /b 1
echo.
echo Setup complete. Start the engine with: scripts\start_engine.bat
