@echo off
chcp 65001 >nul
title PDF OCR Studio - 8790
cd /d "%~dp0"
set "PY_EXE=..\..\companion\models\mineru_venv\Scripts\python.exe"

if not exist "%PY_EXE%" (
    echo [Error] Python not found: %PY_EXE%
    pause
    exit /b 1
)

echo [PDF OCR Studio] 正在清理旧的 8790 端口服务...
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8790 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
timeout /t 1 /nobreak >nul

echo [PDF OCR Studio] 正在启动本地 PDF 识别工作台 (http://127.0.0.1:8790)...
start "" "http://127.0.0.1:8790"
"%PY_EXE%" server.py
echo.
echo [PDF OCR Studio] 服务已停止，按任意键关闭窗口...
pause
