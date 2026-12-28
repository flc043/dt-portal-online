/**
 * DT首頁 內網線上版 HTTP 伺服器入口 (server/index.mjs)
 * 使用 Node.js 22 原生模組（零外部相依），提供嚴格安全標頭、靜態檔服務與 REST API。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase } from './db.mjs';
import { createLoginRateLimiter } from './auth.mjs';
import { HttpError, handleApiRequest, sendJson } from './routes.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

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

function setSecurityHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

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
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(resolved).pipe(res);
}

/**
 * 輕量零依賴 .env 載入器（僅補齊尚未設定的 process.env 變數，不覆寫外部傳入環境變數）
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

export function createAppServer({
  dbPath = process.env.DB_PATH || path.resolve(__dirname, '../data/portal.sqlite'),
  cookieSecure = process.env.COOKIE_SECURE === 'true',
  sessionDays = Number.parseInt(process.env.SESSION_DAYS || '7', 10) || 7,
  adminInitPassword = process.env.ADMIN_INIT_PASSWORD || 'Admin@2026',
} = {}) {
  const db = initDatabase(dbPath, { adminInitPassword });
  const rateLimiter = createLoginRateLimiter();

  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res);
    try {
      const urlObj = new URL(req.url, 'http://localhost');
      if (urlObj.pathname.startsWith('/api/')) {
        await handleApiRequest(req, res, { db, rateLimiter, cookieSecure, sessionDays });
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      serveStaticFile(req, res);
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: err.message });
      }
      // 不對外洩漏內部堆疊追蹤
      console.error('[server error]', err?.message || err);
      return sendJson(res, 500, { error: '伺服器內部發生錯誤，請稍後再試' });
    }
  });

  server.on('close', () => {
    try {
      db.close();
    } catch {
      // ignore
    }
  });

  return { server, db };
}

// Direct CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  loadDotEnvFile();
  const host = process.env.HOST || '127.0.0.1';
  const port = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
  const { server } = createAppServer();
  server.listen(port, host, () => {
    console.log(`[DT首頁 內網線上版] 已啟動於 http://${host}:${port}`);
  });
}
