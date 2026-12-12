@echo off
chcp 65001 >nul
title 弈析象棋复盘助手
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 没有检测到 Node.js。请先安装 Node.js（https://nodejs.org/zh-cn），或者直接使用安装版“弈析象棋复盘助手”。
  echo.
  pause
  exit /b 1
)
node lib\start.js
echo.
echo 服务已停止。
pause
