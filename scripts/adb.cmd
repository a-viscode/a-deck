@echo off
setlocal
for %%I in ("%~dp0..") do set "DECK_ROOT=%%~fI"
if not exist "%DECK_ROOT%\logs\temp" mkdir "%DECK_ROOT%\logs\temp"
set "TEMP=%DECK_ROOT%\logs\temp"
set "TMP=%DECK_ROOT%\logs\temp"
"%DECK_ROOT%\tools\platform-tools\adb.exe" %*
exit /b %ERRORLEVEL%
