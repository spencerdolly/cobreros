"""COBREROS — Repair Logging System for Acme"""
import sys
import os
import json
import shutil

# Add project root to path
base_dir = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, base_dir)

# Load config
_config_path = os.path.join(base_dir, 'sync_config.json')
try:
    with open(_config_path) as _f:
        _config = json.load(_f)
except Exception:
    _config = {}
PORT = _config.get('port', 8080)

# Always clear bytecode cache on startup to ensure fresh code
pycache = os.path.join(base_dir, 'server', '__pycache__')
if os.path.isdir(pycache):
    shutil.rmtree(pycache, ignore_errors=True)

from server.app import create_app

app = create_app()

if __name__ == '__main__':
    import socket
    from waitress import create_server

    base = os.path.dirname(os.path.abspath(__file__))

    # Create desktop toggle shortcut (.bat hidden in cobreros dir, .lnk on desktop)
    desktop = os.path.join(os.path.expanduser('~'), 'Desktop')
    bat_path = os.path.join(base, 'cobreros_toggle.bat')
    lnk_path = os.path.join(desktop, 'Cobreros.lnk')
    ico_path = os.path.join(base, 'assets', 'cobreros.ico')
    bat_content = '''@echo off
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
'''
    with open(bat_path, 'w') as f:
        f.write(bat_content)

    # Create/recreate .lnk shortcut with custom icon
    # Always recreate to pick up updated icons
    try:
        import subprocess
        if os.path.exists(lnk_path):
            os.remove(lnk_path)
        ps_script = f'''
$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut("{lnk_path}")
$s.TargetPath = "{bat_path}"
$s.WorkingDirectory = "{base}"
$s.IconLocation = "{ico_path},0"
$s.Save()
'''
        subprocess.run(['powershell', '-Command', ps_script], capture_output=True)
        # Remove old .bat from desktop if it exists
        old_bat = os.path.join(desktop, 'Cobreros.bat')
        if os.path.exists(old_bat):
            os.remove(old_bat)
    except Exception:
        pass

    # Detect local IP
    local_ip = '127.0.0.1'
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('10.255.255.255', 1))
        local_ip = s.getsockname()[0]
        s.close()
    except Exception:
        pass

    port_suffix = f':{PORT}' if PORT != 80 else ''
    print("=" * 50)
    print("  COBREROS Repair Logger")
    print(f"  Local:  http://localhost{port_suffix}")
    print(f"  Phone:  http://{local_ip}{port_suffix}")
    print(f"  Port:   {PORT}  (configurable in sync_config.json)")
    print("=" * 50)

    # HTTP server (non-privileged port, no admin needed)
    server = create_server(app, host='0.0.0.0', port=PORT, threads=4)
    server.run()
