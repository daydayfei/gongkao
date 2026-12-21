@echo off
cd /d "%~dp0"
echo [Gongkaotong] Checking port 8787...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr :8787 ^| findstr LISTENING') do taskkill /F /PID %%a >nul 2>&1
echo [Gongkaotong] Checking dependencies and starting companion (http://127.0.0.1:8787)...
python -c "import fastapi, uvicorn, yt_dlp" 2>nul
if errorlevel 1 (
    echo Installing fastapi, uvicorn, yt-dlp...
    python -m pip install -r requirements.txt
)
python server.py
pause
