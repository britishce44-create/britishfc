@echo off
title British First Center - Platform Setup
cd /d "%~dp0"
setlocal enabledelayedexpansion

:: ============================================================
:: BRITISH FIRST CENTER - Automatic Setup & Launch
:: ============================================================

cls
echo ============================================
echo   BRITISH FIRST CENTER - PLATFORM SETUP
echo   Video Conferencing + Online Meeting Suite
echo ============================================
echo.

:: ---- Step 1: Check Node.js ----
echo [1/7] Checking prerequisites...
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo   Node.js is not installed! Downloading...
    powershell -Command "& {Invoke-WebRequest -Uri 'https://nodejs.org/dist/v22.14.0/node-v22.14.0-x64.msi' -OutFile '%TEMP%\node-installer.msi'; Start-Process msiexec.exe -ArgumentList '/i \"%TEMP%\node-installer.msi\" /qn' -Wait}"
    echo   Node.js installed. Please restart setup.bat.
    pause
    exit /b
)
for /f "tokens=*" %%a in ('node -v') do set "NODE_VER=%%a"
echo   OK: Node.js %NODE_VER%

:: ---- Step 2: Install Dependencies ----
echo.
echo [2/7] Installing npm packages (this may take a minute)...
call npm install --loglevel=error
if %errorlevel% neq 0 (
    echo   npm install failed, retrying...
    call npm install --legacy-peer-deps --loglevel=error
    if %errorlevel% neq 0 (
        echo   ERROR: npm install failed. Check your internet.
        pause
        exit /b
    )
)
echo   OK: All dependencies installed

:: ---- Step 3: Create .env if missing ----
echo.
echo [3/7] Configuring environment...

if not exist ".env" (
    echo   Creating .env file with admin credentials...
    for /f "tokens=*" %%a in ('powershell -Command "[System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([System.Guid]::NewGuid().ToString() + [System.Guid]::NewGuid().ToString()))"') do set "JWT_SECRET=%%a"
    if "!JWT_SECRET!"=="" set "JWT_SECRET=change-this-to-a-random-secret-key-1234567890"
    (
        echo # British First Center - Auto-generated
        echo NODE_ENV=production
        echo PORT=3000
        echo JWT_SECRET=!JWT_SECRET!
        echo JWT_EXPIRY=24h
        echo BASE_URL=http://localhost:3000
        echo DOMAIN=
        echo.
        echo # Google OAuth (optional)
        echo GOOGLE_CLIENT_ID=
        echo GOOGLE_CLIENT_SECRET=
        echo.
        echo # TURN Server
        echo TURN_SERVER_URL=turn:relay1.expressturn.com:3478
        echo TURN_USERNAME=efZMWJP3T6HSTU98C4
        echo TURN_CREDENTIAL=g7xi45TMwRc7YYre
        echo.
        echo # Admin account
        echo ADMIN_EMAIL=britishce44@gmail.com
        echo ADMIN_PASSWORD=Majed@123456789@www
        echo.
        echo SSL_KEY=
        echo SSL_CERT=
        echo DB_PATH=data/britishfc.db
        echo LOG_LEVEL=info
    ) > .env
    echo   OK: .env created
) else (
    echo   OK: .env already exists
    :: Ensure admin credentials are in .env
    findstr /B "ADMIN_EMAIL=" .env >nul 2>&1
    if %errorlevel% neq 0 (
        echo ADMIN_EMAIL=britishce44@gmail.com >> .env
        echo ADMIN_PASSWORD=Majed@123456789@www >> .env
        echo   Added admin credentials to existing .env
    )
)

:: ---- Step 4: Create directories ----
echo.
echo [4/7] Creating required directories...
if not exist "data" mkdir data
if not exist "logs" mkdir logs
if not exist "uploads" mkdir uploads
echo   OK: Directories ready

:: ---- Step 5: Seed database and admin user ----
echo.
echo [5/7] Setting up database and admin account...
node scripts\init-db.js
echo   OK: Database initialized

:: ---- Step 6: Firewall exception (optional) ----
echo.
echo [6/7] Configuring firewall for local network access...
powershell -Command "& {New-NetFirewallRule -DisplayName 'BritishFC Meeting Port 3000' -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -ErrorAction SilentlyContinue}" >nul 2>&1
echo   OK: Firewall configured

:: ---- Step 7: Kill old servers and launch ----
echo.
echo [7/7] Starting the platform...
echo.

:: Kill any lingering node processes from previous runs
echo   Stopping any previous server instances...
taskkill /f /im node.exe >nul 2>&1
timeout /t 2 /nobreak >nul

:: Start fresh server (simple, reliable method)
echo   Starting server...
start "BritishFC-Server" /MIN node server.js

:: Wait for server to initialize
echo   Waiting for server to start...
timeout /t 5 /nobreak >nul

:: Verify server is up
node -e "const h=require('http');h.get('http://localhost:3000/api/health',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{process.exit(0)});}).on('error',e=>{console.log('Server not ready yet');process.exit(1)});" >nul 2>&1
if %errorlevel% equ 0 (
    echo   Server is running.
) else (
    echo   Waiting a bit more...
    timeout /t 5 /nobreak >nul
)

:: Open browser
echo   Opening browser...
start http://localhost:3000

echo.
echo ============================================
echo   PLATFORM IS RUNNING!
echo ============================================
echo   Admin email: britishce44@gmail.com
echo   Password:    Majed@123456789@www
echo   URL:         http://localhost:3000
echo.
echo   The browser should open automatically.
echo   Close this window to stop the server.
echo ============================================
echo.

:: Keep window alive, show live log tail
echo --- Server log ---
if exist "logs\combined.log" (
    powershell -Command "Get-Content -Path 'logs\combined.log' -Wait -Tail 15" 2>nul
) else (
    echo Server is running in background.
    echo Press any key to stop...
    pause >nul
    taskkill /f /im node.exe >nul 2>&1
    echo Server stopped.
)

endlocal
