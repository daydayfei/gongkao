@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [真题 Step 1] 启动粉笔近10年全国行测真题全量抓取（拟人化随机间隔 + 每考区自动融合回填）...
python -u step1_capture_zhenti.py --all-regions --min-year 2016 --auto-merge
echo.
pause
