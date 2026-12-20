@echo off
setlocal DisableDelayedExpansion
node "%~dp0create-new-project.mjs" %*
exit /b %errorlevel%
