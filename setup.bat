@echo off
title Cobreros Setup (Run as Administrator)
setlocal enabledelayedexpansion

echo.
echo   ==========================================
echo     COBREROS - One-Time Setup for IT
echo   ==========================================
echo.

:: Check admin privileges
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo   [ERROR] This script must be run as Administrator.
    echo   Right-click and select "Run as administrator".
    echo.
    pause
    exit /b 1
)

set "BASE=%~dp0"
set "BASE=%BASE:~0,-1%"
set "CONFIG=%BASE%\sync_config.json"

:: Read port from sync_config.json using PowerShell
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "try { (Get-Content '%CONFIG%' | ConvertFrom-Json).port } catch { 8080 }"`) do set PORT=%%P
if "%PORT%"=="" set PORT=8080

echo   Install directory: %BASE%
echo   Configured port:   %PORT%
echo.

:: ---- Step 1: Check Python ----
echo   [1/4] Checking Python...
python --version >nul 2>&1
if %errorlevel% neq 0 (
    echo   [ERROR] Python is not installed or not on PATH.
    echo   Install Python 3.8+ from python.org and ensure "Add to PATH" is checked.
    echo.
    pause
    exit /b 1
)
for /f "tokens=2" %%V in ('python --version 2^>^&1') do echo   Found Python %%V

:: ---- Step 2: Install Dependencies ----
echo   [2/4] Installing Python dependencies...
pip install flask openpyxl waitress >nul 2>&1
if %errorlevel% neq 0 (
    echo   [WARN] pip install had issues. Trying with --user flag...
    pip install --user flask openpyxl waitress >nul 2>&1
)
echo   Dependencies installed (flask, openpyxl, waitress)

:: ---- Step 3: Firewall Rule ----
echo   [3/4] Configuring Windows Firewall (port %PORT%)...
:: Remove old rule if exists (in case port changed)
netsh advfirewall firewall delete rule name="Cobreros Repair Logger" >nul 2>&1
netsh advfirewall firewall add rule name="Cobreros Repair Logger" dir=in action=allow protocol=TCP localport=%PORT% >nul 2>&1
if %errorlevel%==0 (
    echo   Firewall rule added: TCP port %PORT% inbound allowed
) else (
    echo   [WARN] Could not add firewall rule. You may need to add it manually.
)

:: ---- Step 4: Task Scheduler ----
echo   [4/4] Creating startup task (Task Scheduler)...

:: Find pythonw.exe
for /f "usebackq delims=" %%P in (`python -c "import sys,os; print(os.path.join(os.path.dirname(sys.executable), 'pythonw.exe'))"`) do set PYTHONW=%%P
if not exist "%PYTHONW%" (
    echo   [WARN] pythonw.exe not found at %PYTHONW%
    echo   Using python.exe instead (console window will be visible)
    for /f "usebackq delims=" %%P in (`python -c "import sys; print(sys.executable)"`) do set PYTHONW=%%P
)

:: Delete old task if exists
schtasks /Delete /TN "Cobreros" /F >nul 2>&1
:: Create new task: runs at logon for any user
schtasks /Create /TN "Cobreros" /TR "\"%PYTHONW%\" \"%BASE%\run.py\"" /SC ONLOGON /RL HIGHEST /F >nul 2>&1
if %errorlevel%==0 (
    echo   Scheduled task created: "Cobreros" (runs at logon)
) else (
    echo   [WARN] Could not create scheduled task. You may need to add it manually.
)

echo.
echo   ==========================================
echo     Setup Complete
echo   ==========================================
echo.
echo   Port:       %PORT%  (change in sync_config.json)
echo   Firewall:   TCP %PORT% allowed inbound
echo   Auto-start: Task "Cobreros" runs at logon
echo   Start now:  Double-click Cobreros shortcut on desktop
echo              or run: python "%BASE%\run.py"
echo.
echo   To change the port later:
echo     1. Edit "port" in %CONFIG%
echo     2. Re-run this setup script to update firewall rule
echo.
pause
