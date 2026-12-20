@echo off
setlocal DisableDelayedExpansion
node "%~dp0scripts\project-manager.mjs" %*
exit /b %errorlevel%
