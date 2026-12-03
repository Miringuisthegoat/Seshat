@echo off
cd /d "%~dp0.."
if not exist engine\.venv\Scripts\activate.bat (echo Run scripts\setup_windows.bat first. & exit /b 1)
call engine\.venv\Scripts\activate.bat
cd engine
echo Starting Seshat engine on 127.0.0.1 (Ctrl+C to stop)...
python -m app
