@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [Step 2] 解析 raw_json 并分类打标导入公考通题库...
python step2_parse_import.py
echo.
pause
