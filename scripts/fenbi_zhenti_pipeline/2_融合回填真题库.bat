@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [真题 Step 2] 将已抓取的粉笔真题正确率/易错项/精准考点融合回填至全站题库...
python -u step2_merge_zhenti.py
echo.
pause
