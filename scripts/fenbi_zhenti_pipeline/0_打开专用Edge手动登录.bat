@echo off
chcp 65001 >nul
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
set "PROFILE=%~dp0..\fenbi_mock_pipeline\.edge_profile"
echo 正在打开脚本专用 Edge 窗口（配置目录: %PROFILE%）...
echo 请在弹出的窗口中手动操作，完成后关闭该 Edge 窗口即可。
start "" "%EDGE%" --user-data-dir="%PROFILE%" --new-window "https://www.fenbi.com/spa/tiku/guide/realTest/xingce/xingce"
