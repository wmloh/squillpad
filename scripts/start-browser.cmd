@echo off
setlocal DisableDelayedExpansion
node "%~dp0start-host.mjs" browser %*
exit /b %errorlevel%
