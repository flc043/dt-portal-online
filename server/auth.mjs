/**
 * 認證、密碼雜湊（scrypt）、Session Cookie、CSRF 與登入速率限制模組 (server/auth.mjs)
 *
 * 【這支檔案在做什麼】
 * - 處理所有跟帳號資安相關的底層工具：密碼雜湊與常數時間驗證、Session/CSRF 亂數產生、
 *   HttpOnly Cookie 組裝與解析，以及防暴力破解的登入失敗鎖定機制。
 *
 * 【如何修改】
 * - 調整密碼強度規則（例如要求包含大小寫／數字）：修改 validatePasswordStrength()。
 * - 調整登入失敗鎖定時間或次數：修改 createLoginRateLimiter() 預設的 windowMs 與 maxAttempts。
 * - 注意：若修改 SCRYPT_PARAMS，舊資料庫已存的密碼雜湊將無法驗證，請勿在正式環境任意更改。
 */
import crypto from 'node:crypto';

// scrypt 運算參數（N=16384 兼顧安全性與內網低規格主機效能）
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 };
// 瀏覽器存放 Session Token 的 Cookie 名稱
export const SESSION_COOKIE_NAME = 'dt_sid';

/** 將明文密碼以隨機 16 bytes 鹽值進行 scrypt 雜湊，格式為 "scrypt$<salt>$<hex>" */
export function hashPassword(password) {
  const pwd = String(password ?? '');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pwd, salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
  });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

/** 驗證輸入密碼與資料庫雜湊是否相符（採 timingSafeEqual 防計時側信道攻擊） */
export function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.startsWith('scrypt$')) {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;

  try {
    const expected = Buffer.from(hexHash, 'hex');
    const actual = crypto.scryptSync(String(password ?? ''), salt, expected.length, {
      N: SCRYPT_PARAMS.N,
      r: SCRYPT_PARAMS.r,
      p: SCRYPT_PARAMS.p,
    });
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * 【可修改】密碼強度驗證規則（回傳 null 代表通過，否則回傳中文錯誤訊息）
 * 如需配合公司資安規定強制英數混合，可在此追加正則檢查。
 */
export function validatePasswordStrength(password) {
  const pwd = String(password ?? '');
  if (pwd.length < 8) return '密碼長度至少需要 8 個字元';
  if (pwd.length > 128) return '密碼長度不可超過 128 個字元';
  return null;
}

/**
 * 產生一次登入所需的兩組亂數憑證：
 * - rawToken：寫入 HttpOnly Cookie 傳給瀏覽器（不存資料庫明文）
 * - tokenHash：SHA-256 雜湊後存於 SQLite sessions 資料表（即使 DB 外洩也無法偽造登入）
 * - csrfToken：隨登入回應交給前端，每次寫入 API 須於 X-CSRF-Token 標頭帶回
 */
export function generateSessionTokens() {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const csrfToken = crypto.randomBytes(24).toString('hex');
  return { rawToken, tokenHash, csrfToken };
}

/** 將 Cookie 內的 rawToken 轉為 SHA-256 雜湊以查詢 sessions 資料表 */
export function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken ?? '')).digest('hex');
}

/** 解析 HTTP 請求的 Cookie 標頭為 Map<key, value> */
export function parseCookies(cookieHeader) {
  const map = new Map();
  if (!cookieHeader || typeof cookieHeader !== 'string') return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        map.set(key, decodeURIComponent(val));
      } catch {
        map.set(key, val);
      }
    }
  }
  return map;
}

/** 組裝 Set-Cookie 標頭（預設 HttpOnly + SameSite=Lax；HTTPS 環境請於 .env 設 COOKIE_SECURE=true） */
export function buildSessionCookie(rawToken, maxAgeSec, isSecure) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

/** 產生立即過期的 Cookie 以清除瀏覽器登入狀態 */
export function buildClearSessionCookie(isSecure) {
  return buildSessionCookie('', 0, isSecure);
}

/**
 * 記憶體內滑動視窗登入速率限制器（防暴力破解）
 * 【可修改】預設同一「IP + 帳號」15 分鐘內連續失敗 10 次即鎖定（回傳 HTTP 429）。
 */
export function createLoginRateLimiter({ windowMs = 15 * 60 * 1000, maxAttempts = 10 } = {}) {
  const buckets = new Map();

  // 清除已超過滑動視窗時間的舊失敗紀錄
  const prune = (key, now) => {
    const arr = (buckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (arr.length) buckets.set(key, arr);
    else buckets.delete(key);
    return arr;
  };

  return {
    isBlocked(key) {
      const now = Date.now();
      const arr = prune(key, now);
      return arr.length >= maxAttempts;
    },
    recordFailure(key) {
      const now = Date.now();
      const arr = prune(key, now);
      arr.push(now);
      buckets.set(key, arr);
    },
    reset(key) {
      buckets.delete(key);
    },
  };
}
