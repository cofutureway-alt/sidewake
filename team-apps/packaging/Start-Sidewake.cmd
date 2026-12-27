@echo off
setlocal
cd /d "%~dp0app"
"%~dp0node.exe" scripts\init-local.mjs
if errorlevel 1 goto failed
echo Sidewake: http://127.0.0.1:4311
"%~dp0node.exe" scripts\start-stack.mjs
if errorlevel 1 goto failed
exit /b 0
:failed
echo Could not start Sidewake. Read the message above.
pause
exit /b 1
