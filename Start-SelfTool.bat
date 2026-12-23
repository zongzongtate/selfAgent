@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "PATH=%USERPROFILE%\.cargo\bin;C:\Program Files\nodejs;%PATH%"

REM Prefer native Tauri v2 binary (Rust + WebView2) for minimal RAM and instant startup
if exist "%~dp0SelfTool.exe" (
  start "" /d "%~dp0" "%~dp0SelfTool.exe"
  exit /b 0
)

REM If Rust & Cargo are installed, build native Tauri v2 release binary automatically
where cargo >nul 2>nul
if not errorlevel 1 (
  if not exist "node_modules" (
    echo [SelfTool] 首次运行：正在安装前端依赖...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
      echo [SelfTool] 依赖安装失败，请检查 Node.js 与网络连接。
      pause
      exit /b 1
    )
  )
  echo [SelfTool] 正在编译极速原生版 SelfTool.exe (Tauri v2)...
  call npm run tauri:build
  if not errorlevel 1 (
    if exist "src-tauri\target\release\self-tool.exe" (
      copy /Y "src-tauri\target\release\self-tool.exe" "%~dp0SelfTool.exe" >nul
      start "" /d "%~dp0" "%~dp0SelfTool.exe"
      exit /b 0
    )
  )
)

REM Fallback: Electron runtime
set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
set "ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/"

if not exist "node_modules\electron\dist\electron.exe" (
  echo [SelfTool] 首次运行：正在安装依赖...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo [SelfTool] 依赖安装失败，请检查 Node.js 与网络连接。
    pause
    exit /b 1
  )
)

if not exist "dist-electron\main\index.js" goto :build
if not exist "dist-renderer\index.html" goto :build
goto :launch

:build
echo [SelfTool] 正在构建桌面工作台...
call npm run build
if errorlevel 1 (
  echo [SelfTool] 构建失败，请查看上方报错。
  pause
  exit /b 1
)

:launch
start "" /d "%~dp0" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0"
exit /b 0
