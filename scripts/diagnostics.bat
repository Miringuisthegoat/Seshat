@echo off
echo === Seshat diagnostics (no secrets printed) ===
python --version
node --version 2>nul || echo node: NOT INSTALLED
git --version
powershell -NoProfile -Command "'Free disk (GB): ' + [math]::Round((Get-PSDrive C).Free/1GB,1)"
echo Data dir: %LOCALAPPDATA%\Seshat
if exist "%LOCALAPPDATA%\Seshat" (dir /b "%LOCALAPPDATA%\Seshat") else (echo not created yet)
echo.
echo Engine health:
powershell -NoProfile -Command "try { (Invoke-RestMethod http://127.0.0.1:8765/health) | ConvertTo-Json -Compress } catch { 'engine not reachable on 8765' }"
