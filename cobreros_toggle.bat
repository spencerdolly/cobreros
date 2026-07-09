@echo off
title Cobreros
setlocal enabledelayedexpansion

:: Discover Python path at runtime — never hardcoded
for /f "usebackq delims=" %%P in (`python -c "import sys,os; print(os.path.join(os.path.dirname(sys.executable), 'pythonw.exe'))"`) do set PYTHONW=%%P
if not exist "%PYTHONW%" (
    echo   [ERROR] pythonw.exe not found. Is Python installed?
    pause
    exit /b 1
)
set "SCRIPT_DIR=%~dp0"

tasklist 2>nul | findstr /I "pythonw.exe" >nul 2>&1
if %errorlevel%==0 (
    echo.
    echo   ==============================
    echo     COBREROS is RUNNING
    echo   ==============================
    echo.
    set /p choice="Stop the server? (y/n): "
    if /i "!choice!"=="y" (
        taskkill /F /IM pythonw.exe >nul 2>&1
        echo   Server stopped.
    )
) else (
    echo.
    echo   ==============================
    echo     COBREROS is STOPPED
    echo   ==============================
    echo.
    echo   Starting server...
    taskkill /F /IM pythonw.exe >nul 2>&1
    start "" "%PYTHONW%" "%SCRIPT_DIR%run.py"
    timeout /t 2 >nul
    echo   Server started.
)
echo.
pause
