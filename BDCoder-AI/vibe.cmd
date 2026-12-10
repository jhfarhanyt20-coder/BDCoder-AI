@echo off
rem Old command name "vibe": an alias of bdcoder.cmd, kept so existing scripts keep working.
node "%~dp0cli\bdcoder.js" %*
exit /b %errorlevel%
