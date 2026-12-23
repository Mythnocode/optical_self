@echo off
setlocal
cd /d "%~dp0"
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" run_canvas.py
) else (
    python run_canvas.py
)
if errorlevel 1 pause
