@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ================================================
echo   技術部內網作業追蹤系統 - 本地伺服器啟動工具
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
  echo [錯誤] 目前 Node.js 版本過舊（需要 Node.js 22.5.0 以上以支援內建 SQLite）。
  node -v
  echo 請至 https://nodejs.org/ 更新至 Node.js 22 LTS 以上版本。
  echo.
  pause
  exit /b 1
)

if "%HOST%"=="" set HOST=127.0.0.1
if "%PORT%"=="" set PORT=3000

echo 正在啟動本地伺服器：http://%HOST%:%PORT%
echo 提示：若要讓同區網同事連線，可將本檔內的 HOST 改為 0.0.0.0
echo 提示：關閉此視窗即可停止伺服器。
echo.

start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:%PORT%"
node server/index.mjs
pause
