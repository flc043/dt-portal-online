/**
 * 認證、密碼雜湊（scrypt）、Session Cookie、CSRF 與登入速率限制模組
 */
import crypto from 'node:crypto';

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 };
export const SESSION_COOKIE_NAME = 'dt_sid';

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

export function validatePasswordStrength(password) {
  const pwd = String(password ?? '');
  if (pwd.length < 8) return '密碼長度至少需要 8 個字元';
  if (pwd.length > 128) return '密碼長度不可超過 128 個字元';
  return null;
}

export function generateSessionTokens() {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const csrfToken = crypto.randomBytes(24).toString('hex');
  return { rawToken, tokenHash, csrfToken };
}

export function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken ?? '')).digest('hex');
}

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

export function buildClearSessionCookie(isSecure) {
  return buildSessionCookie('', 0, isSecure);
}

/**
 * 記憶體內滑動視窗登入速率限制器（防暴力破解）
 */
export function createLoginRateLimiter({ windowMs = 15 * 60 * 1000, maxAttempts = 10 } = {}) {
  const buckets = new Map();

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
