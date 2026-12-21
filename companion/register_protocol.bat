@echo off
set "COMP_DIR=%~dp0"
if "%COMP_DIR:~-1%"=="\" set "COMP_DIR=%COMP_DIR:~0,-1%"
set "START_BAT=%COMP_DIR%\start.bat"
reg add "HKCU\Software\Classes\gkt-companion" /ve /d "URL:Gongkaotong Local Companion" /f >nul
reg add "HKCU\Software\Classes\gkt-companion" /v "URL Protocol" /d "" /f >nul
reg add "HKCU\Software\Classes\gkt-companion\shell\open\command" /ve /d "cmd.exe /c start \"\" /D \"%COMP_DIR%\" \"%START_BAT%\"" /f >nul
echo [OK] Registered gkt-companion protocol for %START_BAT%
