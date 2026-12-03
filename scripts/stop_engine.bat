@echo off
set PIDFILE=%LOCALAPPDATA%\Seshat\engine.pid
if not exist "%PIDFILE%" (echo Engine does not appear to be running. & exit /b 0)
set /p ENGINEPID=<"%PIDFILE%"
powershell -NoProfile -Command "$p = Get-Process -Id %ENGINEPID% -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -like 'python*') { Stop-Process -Id $p.Id; 'Engine stopped.' } else { 'No matching engine process.' }"
del "%PIDFILE%" >nul 2>nul
