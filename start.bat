@echo off
setlocal EnableExtensions
title OmniVault TV Launcher

rem Always run from the folder containing start.bat (handles spaces in path)
cd /d "%~dp0"

set "PORT=4173"
set "URL=http://127.0.0.1:%PORT%"

echo ========================================================================
echo   OmniVault TV  --  Fire TV ^& Android TV File, Media ^& Transfer Suite
echo ========================================================================
echo.

if not exist "dist\index.html" (
    echo [1/2] dist\index.html not found. Building OmniVault TV...
    where npm >nul 2>nul
    if errorlevel 1 (
        echo [ERROR] npm is not installed and dist\index.html is missing.
        echo         Install Node.js LTS or place the built dist\index.html here.
        pause
        exit /b 1
    )
    call npm run build
    if errorlevel 1 (
        echo [ERROR] Build failed. See output above.
        pause
        exit /b 1
    )
    echo.
)

echo [INFO] Starting local offline server at %URL%
echo [INFO] Remote / Keyboard controls:
echo        Arrow keys          D-Pad navigate
echo        Enter               OK / Select (hold 0.45s for context menu)
echo        Esc / Backspace     Back
echo        M                   Menu / Options
echo        H                   Home
echo        Space / P           Play / Pause
echo        [ / ]               Rewind / Fast-Forward
echo        - / +               Volume down / up
echo.
echo Press Ctrl+C in this window to stop the server.
echo.

rem Open browser shortly after server starts listening (no external internet needed)
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 900; Start-Process '%URL%'"

rem Preferred: local Vite binary (zero network, instant startup)
if exist "node_modules\.bin\vite.cmd" (
    echo [SERVER] Using local Vite preview server...
    call "node_modules\.bin\vite.cmd" preview --host 127.0.0.1 --port %PORT% --strictPort
    goto :eof
)

rem Fallback 1: Python built-in HTTP server (zero network)
where python >nul 2>nul
if not errorlevel 1 (
    echo [SERVER] Using Python HTTP server for dist\...
    python -m http.server %PORT% --bind 127.0.0.1 --directory dist
    goto :eof
)

rem Fallback 2: Node built-in HTTP server (zero network)
where node >nul 2>nul
if not errorlevel 1 (
    echo [SERVER] Using Node.js HTTP server for dist\...
    node -e "const http=require('http'),fs=require('fs'),path=require('path');const d=path.resolve('dist');http.createServer((q,r)=>{const f=path.join(d,q.url==='/'?'index.html':q.url.split('?')[0]);fs.readFile(f,(e,b)=>{if(e){r.writeHead(404);return r.end('Not found');}const ext=path.extname(f);const m={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.wasm':'application/wasm'};r.writeHead(200,{'Content-Type':m[ext]||'application/octet-stream'});r.end(b);});}).listen(%PORT%,'127.0.0.1',()=>console.log('Serving '+d+' at %URL%'));"
    goto :eof
)

rem Final fallback: open self-contained single-file bundle directly
echo [SERVER] No local HTTP runtime found; opening dist\index.html directly...
start "" "dist\index.html"
exit /b 0
