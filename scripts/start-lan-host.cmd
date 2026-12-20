@echo off
setlocal DisableDelayedExpansion
node "%~dp0start-host.mjs" lan %*
exit /b %errorlevel%
