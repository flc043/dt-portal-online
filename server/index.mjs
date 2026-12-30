/**
 * DT首頁 內網線上版 HTTP 伺服器入口 (server/index.mjs)
 *
 * 【這支檔案在做什麼】
 * - 使用 Node.js 22+ 原生模組（零第三方套件）啟動內網 HTTP 伺服器。
 * - 負責：載入 .env 設定檔、套用嚴格資安標頭（CSP）、提供 public/ 靜態檔案（防路徑穿越攻擊），
 *   並將 /api/* 請求交給 server/routes.mjs 處理。
 *
 * 【如何修改】
 * - 調整預設埠號／綁定 IP／資料庫路徑：優先修改專案根目錄的 .env（參考 .env.example），不需改程式碼。
 * - 新增靜態檔案副檔名（例如 .webp、.woff2）：在下方 MIME_TYPES 補上即可。
 * - 若公司內網改走 HTTPS 反向代理：請在 .env 設定 COOKIE_SECURE=true。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabaseAdapter } from './db.mjs';
import { createLoginRateLimiter } from './auth.mjs';
import { HttpError, handleApiRequest, sendJson } from './routes.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// 靜態前端檔案的唯一根目錄（只允許存取此資料夾內的檔案）
const PUBLIC_DIR = path.resolve(__dirname, '../public');

// 靜態檔案副檔名對應的 Content-Type（白名單）
const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
});

/**
 * 為每個 HTTP 回應統一加上安全標頭（防止 XSS、點擊劫持、MIME 嗅探與非預期外連）
 * 注意：若日後真的要允許外部圖片來源，僅在 img-src 補上來源，切勿在 script-src 加入 unsafe-inline。
 */
function setSecurityHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
}

/**
 * 提供 public/ 目錄下的靜態檔案
 * 內建路徑正規化與前綴檢查，徹底阻擋 /../server/db.mjs 等路徑穿越攻擊（Path Traversal）。
 */
function serveStaticFile(req, res) {
  const urlObj = new URL(req.url, 'http://localhost');
  let relPath;
  try {
    relPath = decodeURIComponent(urlObj.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (relPath === '/') relPath = '/index.html';

  // 將請求路徑解析為絕對路徑，並確認它一定落在 PUBLIC_DIR 內
  const resolved = path.resolve(PUBLIC_DIR, `.${relPath}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    // HTML 不快取以確保更新立即生效；CSS/JS/圖片快取 5 分鐘提升內網開啟速度
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(resolved).pipe(res);
}

/**
 * 輕量零依賴 .env 載入器（僅補齊尚未設定的 process.env 變數，不覆寫系統或 Docker 傳入的環境變數）
 */
export function loadDotEnvFile(envPath = path.resolve(__dirname, '../.env')) {
  let content;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch {
    return false;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined && process.env[key] !== '') continue;
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
  return true;
}

/**
 * 建立 HTTP 伺服器與雙引擎資料庫連線實例（SQLite / PostgreSQL，供 CLI 啟動與測試呼叫）
 * @param {object} [options] 可自訂 databaseUrl、dbPath（測試時傳 ':memory:'）、cookieSecure、sessionDays、adminInitPassword
 */
export async function createAppServer({
  databaseUrl = process.env.DATABASE_URL || '',
  dbPath = process.env.DB_PATH || path.resolve(__dirname, '../data/portal.sqlite'),
  pgSsl = process.env.PGSSL === 'true',
  pgPool = null,
  cookieSecure = process.env.COOKIE_SECURE === 'true',
  sessionDays = Number.parseInt(process.env.SESSION_DAYS || '7', 10) || 7,
  adminInitPassword = process.env.ADMIN_INIT_PASSWORD || 'Admin@2026',
} = {}) {
  const db = await initDatabaseAdapter({ databaseUrl, dbPath, adminInitPassword, pgSsl, pgPool });
  const rateLimiter = createLoginRateLimiter();

  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res);
    try {
      const urlObj = new URL(req.url, 'http://localhost');
      // 所有 /api/* 路徑交由 REST API 路由器處理
      if (urlObj.pathname.startsWith('/api/')) {
        await handleApiRequest(req, res, { db, rateLimiter, cookieSecure, sessionDays });
        return;
      }
      // 靜態資源只允許 GET / HEAD
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      serveStaticFile(req, res);
    } catch (err) {
      // 已知業務／權限錯誤回傳對應 HTTP 狀態碼與中文說明
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: err.message });
      }
      // 未知錯誤僅記於伺服器終端機，絕不對外洩漏內部堆疊追蹤
      console.error('[server error]', err?.message || err);
      return sendJson(res, 500, { error: '伺服器內部發生錯誤，請稍後再試' });
    }
  });

  // 伺服器關閉時安全關閉資料庫連線
  server.on('close', () => {
    Promise.resolve(db.close()).catch(() => {});
  });

  return { server, db };
}

// 僅當直接透過 `node server/index.mjs` 執行時才綁定埠號啟動（被測試 import 時不自動 listen）
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  loadDotEnvFile();
  const host = process.env.HOST || '127.0.0.1';
  const port = Number.parseInt(process.env.PORT || '8080', 10) || 8080;
  createAppServer()
    .then(({ server, db }) => {
      const engineLabel = db.dialect === 'postgres' ? 'PostgreSQL（pgAdmin4 相容）' : 'SQLite 本機檔案';
      server.listen(port, host, () => {
        console.log(`[技術部作業平台] 已啟動於 http://${host}:${port}（資料庫引擎：${engineLabel}）`);
      });
    })
    .catch((err) => {
      console.error('[啟動失敗]', err?.message || err);
      process.exit(1);
    });
}
