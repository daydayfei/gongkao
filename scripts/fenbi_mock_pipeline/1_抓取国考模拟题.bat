@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [Step 1] 启动粉笔国考模拟题自动抓取（默认第1页最新15套，支持断点续抓）...
python step1_capture_mocks.py --pages 1 --limit 15
echo.
pause
