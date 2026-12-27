@echo off
rem Starts Sidewake on this computer. Add --lan to open it from other devices.
setlocal
pushd "%~dp0team-apps" || goto failed
where node >nul 2>nul || goto no_node
node -e "process.exit(parseInt(process.versions.node,10)>=24?0:1)" || goto old_node
if not exist node_modules call npm ci
if errorlevel 1 goto failed
call npm run local -- %*
if errorlevel 1 goto failed
exit /b 0
:no_node
echo Node.js is missing. Install Node.js 24 or later from https://nodejs.org and run this again.
goto failed
:old_node
echo This Node.js is too old. Install Node.js 24 or later from https://nodejs.org and run this again.
:failed
echo Sidewake did not start. Read the message above.
pause
exit /b 1
