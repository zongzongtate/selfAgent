@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\create-desktop-shortcut.ps1" -RootDir "%~dp0."
if errorlevel 1 (
  echo 创建桌面快捷方式失败。
  pause
  exit /b 1
)
echo 已在桌面创建 "SelfTool Workbench" 一键启动快捷方式！
timeout /t 2 >nul
