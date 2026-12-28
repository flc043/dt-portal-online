#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "================================================"
echo "  技術部內網作業追蹤系統 - 本地伺服器啟動工具"
echo "================================================"
echo

if ! command -v node >/dev/null 2>&1; then
  echo "[錯誤] 尚未安裝 Node.js！請先至 https://nodejs.org/ 安裝 Node.js 22 以上版本。"
  exit 1
fi

if ! node -e "const [maj, min] = process.versions.node.split('.').map(Number); process.exit(maj > 22 || (maj === 22 && min >= 5) ? 0 : 1)"; then
  echo "[錯誤] 目前 Node.js 版本過舊（$(node -v)），需要 Node.js 22.5.0 以上版本以支援內建 SQLite。"
  exit 1
fi

export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-3000}"

echo "正在啟動本地伺服器：http://${HOST}:${PORT}"
echo "提示：若要讓同區網同事連線，請改執行 HOST=0.0.0.0 ./start-local.sh"
echo "提示：按 Ctrl+C 即可停止伺服器。"
echo

(
  sleep 1.5
  if command -v open >/dev/null 2>&1; then
    open "http://127.0.0.1:${PORT}" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://127.0.0.1:${PORT}" >/dev/null 2>&1 || true
  fi
) &

exec node server/index.mjs
