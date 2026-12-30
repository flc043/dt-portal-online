@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ================================================
echo   技術部作業平台 - 本地伺服器啟動工具
echo ================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [錯誤] 尚未安裝 Node.js！
  echo 請先至 https://nodejs.org/ 下載並安裝 Node.js 22 以上版本，再重新雙擊此檔案。
  echo.
  pause
  exit /b 1
)

node -e "const [maj, min] = process.versions.node.split('.').map(Number); process.exit(maj > 22 || (maj === 22 && min >= 5) ? 0 : 1)"
if errorlevel 1 (
  echo [錯誤] 目前 Node.js 版本過舊（需要 Node.js 22.5.0 以上）。
  node -v
  echo 請至 https://nodejs.org/ 更新至 Node.js 22 LTS 以上版本。
  echo.
  pause
  exit /b 1
)

echo 提示：系統會自動讀取本資料夾內的 .env 設定檔（含 PORT、HOST、DATABASE_URL）。
echo 提示：請保持此視窗開啟（可最小化），關閉此視窗即停止伺服器。
echo.

node server/index.mjs
pause
