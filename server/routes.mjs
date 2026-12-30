/**
 * REST API 路由與授權控管模組 (server/routes.mjs)
 *
 * 【這支檔案在做什麼】
 * - 處理所有 /api/* 請求，落實 RBAC 角色權限控管（admin / leader / member）、
 *   層級作業可見隔離、輸入長度／格式驗證、CSRF 保護與 SQLite 參數化查詢。
 *
 * 【API 路由總覽】
 * - 公開端點（免登入）：GET /api/health、POST /api/auth/login、GET /api/auth/session
 * - 個人端點（需登入）：GET /api/bootstrap、POST /api/auth/logout、PATCH /api/me/preferences、
 *   POST /api/me/password、POST /api/notifications/read、POST /api/views、POST /api/tasks/:id/submit
 * - 主管／管理員端點（assertManager）：POST /api/tasks、DELETE /api/tasks/:id、
 *   POST /api/tasks/:id/review、POST /api/tasks/:id/chase、POST /api/announcements、POST /api/links
 * - 系統管理員專屬（assertAdmin）：PATCH /api/tasks/:id、PATCH/DELETE /api/announcements/:id、
 *   PATCH/DELETE /api/links/:id、POST/PATCH /api/users(/:id)、PATCH /api/settings
 *
 * 【如何新增或修改 API】
 * 1. 所有寫入端點（POST / PATCH / DELETE）都會在下方統一先做「登入＋CSRF」驗證，不需重複寫。
 * 2. 新增權限限制時，請善用 assertAdmin(ctx)、assertManager(ctx)、canUserViewTask()、isUserManagedBy()。
 * 3. 修改後請同步更新前端離線模擬層 public/api.js，並在 tests/server.test.mjs 補上回歸測試。
 */
import {
  SESSION_COOKIE_NAME,
  buildClearSessionCookie,
  buildSessionCookie,
  generateSessionTokens,
  hashPassword,
  hashSessionToken,
  parseCookies,
  validatePasswordStrength,
  verifyPassword,
} from './auth.mjs';
import {
  DEFAULT_SITE_TEXT,
  SITE_TEXT_SCHEMA,
  getPortalSettings,
  newId,
  nowIsoMinute,
  sanitizeUrl,
  sanitizeUserPublic,
  todayDateStr,
} from './db.mjs';

// 單筆 JSON 請求上限（512 KB，支援 Excel 批次匯入成員同時防止超大封包耗盡伺服器記憶體）
const MAX_BODY_BYTES = 512 * 1024;

/** 攜帶 HTTP 狀態碼的可控錯誤，會由 server/index.mjs 轉成標準 JSON 錯誤回應 */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** 回傳 JSON 並強制 Cache-Control: no-store，避免敏感資料被代理伺服器快取 */
export function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

/** 安全讀取並解析 JSON 請求主體（含大小上限檢查與物件型別驗證） */
export async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let rejected = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        reject(new HttpError(413, '請求內容過大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (rejected) return;
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, 'JSON 格式須為物件'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, '無法解析 JSON 請求內容'));
      }
    });
    req.on('error', () => {
      if (!rejected) reject(new HttpError(400, '讀取請求失敗'));
    });
  });
}

function decodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, '無效的 URL 路徑參數');
  }
}

function getClientIp(req) {
  return req.socket?.remoteAddress || 'unknown';
}

/** 依 Cookie 中的 dt_sid 查詢有效且未過期的 Session 與啟用中帳號；未登入則回傳 null */
function getAuthContext(db, req) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies.get(SESSION_COOKIE_NAME);
  if (!rawToken) return null;

  const tokenHash = hashSessionToken(rawToken);
  const nowMs = Date.now();
  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.csrf_token, s.expires_at, u.*
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`
    )
    .get(tokenHash, nowMs);

  if (!row) return null;
  return {
    sessionId: row.session_id,
    csrfToken: row.csrf_token,
    user: sanitizeUserPublic(row),
  };
}

/** 驗證是否已登入（401） */
function assertAuthenticated(ctx) {
  if (!ctx) throw new HttpError(401, '請先登入系統');
}

/** 驗證 X-CSRF-Token 標頭是否與當前 Session 一致（403，防跨站請求偽造） */
function assertCsrf(req, ctx) {
  const headerToken = String(req.headers['x-csrf-token'] || '');
  if (!ctx || !headerToken || headerToken !== ctx.csrfToken) {
    throw new HttpError(403, 'CSRF 驗證失敗，請重新整理頁面後再試');
  }
}

const VALID_ROLES = ['dept_head', 'group_leader', 'leader', 'member'];

function normalizePermissionLevel(val, fallback = 1) {
  const n = Number(val);
  if (n === 1 || n === 2 || n === 3 || n === 4) return n;
  return fallback;
}

/** 權限 4：最高權限（可即時編輯模板文字與系統主控） */
function isSuperAdmin(user) {
  return Number(user?.permissionLevel ?? user?.permission_level ?? 1) >= 4;
}

/** 權限 3 以上：可新增內容，也可以管理網頁（組織圖、編輯刪除內容、權限 1–3） */
function isWebAdmin(user) {
  return Number(user?.permissionLevel ?? user?.permission_level ?? 1) >= 3;
}

/** 權限 2 以上：可新增內容（作業／公告／連結與審核直屬人員） */
function canCreateContent(user) {
  return Number(user?.permissionLevel ?? user?.permission_level ?? 1) >= 2;
}

/** 驗證是否具備「可新增內容」以上權限（權限 2–4，否則 403） */
function assertManager(ctx) {
  assertAuthenticated(ctx);
  if (!canCreateContent(ctx.user)) {
    throw new HttpError(403, '權限不足：目前帳號僅可瀏覽（權限 1），無法執行新增或審核操作');
  }
}

/** 驗證是否具備「可管理網頁」以上權限（權限 3–4，否則 403） */
function assertAdmin(ctx) {
  assertAuthenticated(ctx);
  if (!isWebAdmin(ctx.user)) {
    throw new HttpError(403, '權限不足：僅限具備「網頁管理（權限 3 以上）」的成員操作');
  }
}

/** 驗證是否具備「最高權限」（權限 4，否則 403） */
function assertSuperAdmin(ctx) {
  assertAuthenticated(ctx);
  if (!isSuperAdmin(ctx.user)) {
    throw new HttpError(403, '權限不足：僅限「最高權限（權限 4）」成員可編輯模板文字或管理最高權限');
  }
}

/** 通用字串欄位驗證器（去空白、必填檢查、字數上限檢查） */
function strField(val, { label, required = false, max = 200 } = {}) {
  const s = String(val ?? '').trim();
  if (required && !s) throw new HttpError(400, `請填寫${label}`);
  if (s.length > max) throw new HttpError(400, `${label}長度不可超過 ${max} 字`);
  return s;
}

/** 判斷某位同仁是否落在該作業的適用對象（target_group / target_team）範圍內 */
function isUserInTaskScope(user, taskRow) {
  if (!user || !taskRow) return false;
  // 部門長為作業受派、催繳與瀏覽紀錄之對象外
  if (user.role === 'dept_head') return false;
  // 主管指派的團隊／群組作業（tracker_level = 'team'），派發主管本身不需當作受派組員回報給自己
  if (taskRow.tracker_level === 'team' && taskRow.created_by && user.id === taskRow.created_by) {
    return false;
  }
  const tGroup = taskRow.target_group || 'all';
  const tTeam = taskRow.target_team || 'all';
  const groupOk = tGroup === 'all' || user.groupName === tGroup;
  const teamOk = tTeam === 'all' || user.teamName === tTeam;
  return groupOk && teamOk;
}

/**
 * 判斷 targetUser 是否為 manager 的「直屬底下人員」（用於催繳權限）
 * - 絕不允許對自己操作，且部門長為催繳對象外
 * - 權限 3（網頁管理員）：可催繳所有非權限 3 且非部門長的人員
 * - dept_head（部門長）：底下為所有非部門長人員（group_leader、leader、member）
 * - group_leader（Group Leader）：底下為同 Group 的 leader 與 member
 * - leader（Team Leader）：底下僅限同 Group 且同組別的 member
 */
function isSubordinateOf(manager, targetUser) {
  if (!manager || !targetUser) return false;
  if (targetUser.id === manager.id) return false;
  if (targetUser.role === 'dept_head') return false;
  if (isWebAdmin(manager)) return !isWebAdmin(targetUser);
  if (manager.role === 'dept_head') return targetUser.role !== 'dept_head';
  if (manager.role === 'group_leader') {
    if (targetUser.role !== 'leader' && targetUser.role !== 'member') return false;
    return targetUser.groupName === manager.groupName;
  }
  if (manager.role !== 'leader') return false;
  if (targetUser.role !== 'member') return false;
  if (targetUser.groupName !== manager.groupName) return false;
  if (manager.teamName && targetUser.teamName !== manager.teamName) return false;
  return true;
}

/**
 * 個人關聯可見隔離規則（修改時請同步修改 public/api.js 的 canDemoUserViewTask）
 * - 每個人（包含管理員、主管與一般同仁）只會看到跟自己有關的作業：
 *   1. 自己建立（派發）的作業（created_by === user.id）
 *   2. 部門長可檢視全體部門作業進度（但不列為受派／催繳對象）
 *   3. 適用對象包含自己的作業（isUserInTaskScope）
 */
function canUserViewTask(user, taskRow) {
  if (!user || !taskRow) return false;
  if (taskRow.created_by === user.id) return true;
  if (user.role === 'dept_head') return true;
  return isUserInTaskScope(user, taskRow);
}

/**
 * 打包目前登入者可見的全站快照（供登入成功、頁面刷新及每次寫入後立即刷新 UI 使用）
 * 會在此層自動過濾非關聯作業、提交紀錄與瀏覽紀錄，並自動隱藏已完成作業的舊提醒通知。
 */
function buildBootstrapPayload(db, ctx) {
  const settings = getPortalSettings(db);
  const activeUsers = db
    .prepare('SELECT * FROM users WHERE active = 1 ORDER BY group_name ASC, team_name ASC, role ASC, display_name ASC')
    .all()
    .map(sanitizeUserPublic);

  const taskRows = db
    .prepare('SELECT * FROM tasks ORDER BY created_at DESC')
    .all()
    .filter((t) => canUserViewTask(ctx.user, t));
  const visibleTaskIds = new Set(taskRows.map((t) => t.id));
  const subRows = db.prepare('SELECT * FROM submissions').all();

  const subsByTask = new Map();
  const myDoneTaskIds = new Set();
  for (const s of subRows) {
    if (s.user_id === ctx.user.id && (s.status === 'confirmed' || s.status === 'pending')) {
      myDoneTaskIds.add(s.task_id);
    }
    if (!visibleTaskIds.has(s.task_id)) continue;
    if (!subsByTask.has(s.task_id)) subsByTask.set(s.task_id, []);
    subsByTask.get(s.task_id).push({
      userId: s.user_id,
      status: s.status,
      note: s.note,
      rejectReason: s.reject_reason,
      submittedAt: s.submitted_at,
      reviewedBy: s.reviewed_by,
      reviewedAt: s.reviewed_at,
    });
  }

  const tasks = taskRows.map((t) => {
    const tTeam = t.target_team || 'all';
    const applicable = activeUsers.filter((u) => isUserInTaskScope(u, t));
    const safeLink = t.link_url ? sanitizeUrl(t.link_url) : '';
    return {
      id: t.id,
      title: t.title,
      desc: t.description,
      taskType: t.task_type,
      cycle: t.cycle,
      trackerLevel: t.tracker_level,
      targetGroup: t.target_group,
      targetTeam: tTeam,
      dueDate: t.due_date,
      linkUrl: safeLink && safeLink !== '#' ? safeLink : '',
      trackMissing: Boolean(t.track_missing),
      createdBy: t.created_by,
      createdAt: t.created_at,
      updatedAt: t.updated_at || '',
      updatedBy: t.updated_by || '',
      applicableUserIds: applicable.map((u) => u.id),
      submissions: subsByTask.get(t.id) || [],
    };
  });

  // 自動過濾掉已完成／已回報作業的舊提醒通知（new_task / chase / rejected / reminder）
  const actionableNotifTypes = new Set(['new_task', 'chase', 'rejected', 'reminder']);
  const notifications = db
    .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY is_read ASC, created_at DESC LIMIT 60')
    .all(ctx.user.id)
    .filter((n) => !(n.task_id && actionableNotifTypes.has(n.type) && myDoneTaskIds.has(n.task_id)))
    .map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      taskId: n.task_id,
      isRead: Boolean(n.is_read),
      createdAt: n.created_at,
    }));

  const announcements = db
    .prepare('SELECT * FROM announcements ORDER BY pinned DESC, date DESC, created_at DESC')
    .all()
    .map((a) => {
      const safeLink = a.link_url ? sanitizeUrl(a.link_url) : '';
      return {
        id: a.id,
        title: a.title,
        content: a.content,
        category: a.category,
        pinned: Boolean(a.pinned),
        linkUrl: safeLink && safeLink !== '#' ? safeLink : '',
        author: a.author,
        date: a.date,
        updatedAt: a.updated_at || '',
        updatedBy: a.updated_by || '',
      };
    });

  const links = db
    .prepare('SELECT * FROM links ORDER BY created_at ASC')
    .all()
    .map((l) => ({
      id: l.id,
      title: l.title,
      subtitle: l.subtitle,
      type: l.type,
      url: sanitizeUrl(l.url) ?? '#',
      updatedAt: l.updated_at || '',
      updatedBy: l.updated_by || '',
    }));

  const views = db
    .prepare(
      `SELECT v.item_type, v.item_id, v.user_id, v.first_viewed_at, v.last_viewed_at, v.view_count
       FROM item_views v
       JOIN users u ON u.id = v.user_id
       WHERE u.active = 1 AND u.role != 'dept_head' AND v.item_type != 'link'
       ORDER BY v.last_viewed_at DESC`
    )
    .all()
    .filter((v) => v.item_type !== 'task' || visibleTaskIds.has(v.item_id))
    .map((v) => ({
      itemType: v.item_type,
      itemId: v.item_id,
      userId: v.user_id,
      firstViewedAt: v.first_viewed_at,
      lastViewedAt: v.last_viewed_at,
      viewCount: Number(v.view_count || 1),
    }));

  const payload = {
    mode: 'server',
    user: ctx.user,
    csrfToken: ctx.csrfToken,
    settings,
    members: activeUsers,
    tasks,
    notifications,
    announcements,
    links,
    views,
  };

  if (isWebAdmin(ctx.user)) {
    payload.allUsers = db
      .prepare('SELECT * FROM users ORDER BY active DESC, group_name ASC, team_name ASC, role ASC, display_name ASC')
      .all()
      .map(sanitizeUserPublic);
  }
  return payload;
}

export async function handleApiRequest(req, res, { db, rateLimiter, cookieSecure = false, sessionDays = 7 }) {
  const urlObj = new URL(req.url, 'http://localhost');
  const pathname = urlObj.pathname;
  const method = req.method.toUpperCase();

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, mode: 'server', version: '2.3.1' });
  }

  // Login (no prior session required)
  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const username = strField(body.username, { label: '帳號', required: true, max: 64 }).toLowerCase();
    const password = String(body.password ?? '');
    const rlKey = `${getClientIp(req)}:${username}`;

    if (rateLimiter.isBlocked(rlKey)) {
      throw new HttpError(429, '登入失敗次數過多，請於 15 分鐘後再試');
    }

    const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!row || !row.active || !verifyPassword(password, row.password_hash)) {
      rateLimiter.recordFailure(rlKey);
      throw new HttpError(401, '帳號或密碼錯誤，或帳號已停用');
    }

    rateLimiter.reset(rlKey);

    // Prune expired sessions opportunistically
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());

    const { rawToken, tokenHash, csrfToken } = generateSessionTokens();
    const maxAgeSec = sessionDays * 86400;
    const expiresAt = Date.now() + maxAgeSec * 1000;
    db.prepare(
      'INSERT INTO sessions (id, token_hash, user_id, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(newId('ses'), tokenHash, row.id, csrfToken, expiresAt, Date.now());

    const ctx = { csrfToken, user: sanitizeUserPublic(row) };
    return sendJson(
      res,
      200,
      buildBootstrapPayload(db, ctx),
      { 'Set-Cookie': buildSessionCookie(rawToken, maxAgeSec, cookieSecure) }
    );
  }

  // All remaining endpoints read auth context
  const ctx = getAuthContext(db, req);

  if (method === 'POST' && pathname === '/api/auth/logout') {
    if (ctx) {
      assertCsrf(req, ctx);
      db.prepare('DELETE FROM sessions WHERE id = ?').run(ctx.sessionId);
    }
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': buildClearSessionCookie(cookieSecure) }
    );
  }

  if (method === 'GET' && pathname === '/api/auth/session') {
    if (!ctx) return sendJson(res, 200, { authenticated: false, settings: getPortalSettings(db) });
    return sendJson(res, 200, { authenticated: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  if (method === 'GET' && pathname === '/api/bootstrap') {
    assertAuthenticated(ctx);
    return sendJson(res, 200, buildBootstrapPayload(db, ctx));
  }

  // All state-changing routes below require authentication + CSRF
  if (method !== 'GET') {
    assertAuthenticated(ctx);
    assertCsrf(req, ctx);
  }

  if (method === 'PATCH' && pathname === '/api/me/preferences') {
    const body = await readJsonBody(req);
    const notifyPopup = body.notifyPopup ? 1 : 0;
    const notifyDesktop = body.notifyDesktop ? 1 : 0;
    const remindDays = Math.min(14, Math.max(1, Number.parseInt(body.remindDays, 10) || 3));
    db.prepare('UPDATE users SET notify_popup = ?, notify_desktop = ?, remind_days = ? WHERE id = ?').run(
      notifyPopup,
      notifyDesktop,
      remindDays,
      ctx.user.id
    );
    const updated = sanitizeUserPublic(db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id));
    return sendJson(res, 200, { ok: true, user: updated });
  }

  if (method === 'POST' && pathname === '/api/me/password') {
    const body = await readJsonBody(req);
    const currentPassword = String(body.currentPassword ?? '');
    const newPassword = String(body.newPassword ?? '');
    const pwdErr = validatePasswordStrength(newPassword);
    if (pwdErr) throw new HttpError(400, pwdErr);

    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(ctx.user.id);
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      throw new HttpError(400, '目前密碼不正確');
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), ctx.user.id);
    // Invalidate other sessions for safety
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(ctx.user.id, ctx.sessionId);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/notifications/read') {
    const body = await readJsonBody(req);
    if (body.all) {
      db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(ctx.user.id);
    } else {
      const nid = strField(body.notificationId, { label: '通知 ID', required: true, max: 64 });
      db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(nid, ctx.user.id);
    }
    return sendJson(res, 200, { ok: true });
  }

  // Record per-user click/view log for tasks and announcements (links & dept_head are excluded)
  if (method === 'POST' && pathname === '/api/views') {
    const body = await readJsonBody(req);
    const itemType = strField(body.itemType, { label: '項目類型', required: true, max: 20 });
    const itemId = strField(body.itemId, { label: '項目 ID', required: true, max: 64 });
    if (!['task', 'announcement', 'link'].includes(itemType)) {
      throw new HttpError(400, '不支援的瀏覽項目類型');
    }

    // 常用連結不記錄瀏覽紀錄；部門長亦為瀏覽紀錄對象外
    if (itemType === 'link' || ctx.user.role === 'dept_head') {
      return sendJson(res, 200, { ok: true, skipped: true, view: null });
    }

    const exists =
      itemType === 'task'
        ? db.prepare('SELECT * FROM tasks WHERE id = ?').get(itemId)
        : db.prepare('SELECT id FROM announcements WHERE id = ?').get(itemId);
    if (!exists) throw new HttpError(404, '找不到對應的清單項目');
    if (itemType === 'task' && !canUserViewTask(ctx.user, exists)) {
      throw new HttpError(403, '權限不足：無法檢視非所屬層級或組別的作業');
    }

    const now = nowIsoMinute();
    db.prepare(
      `INSERT INTO item_views (item_type, item_id, user_id, first_viewed_at, last_viewed_at, view_count)
       VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT(item_type, item_id, user_id) DO UPDATE SET
         last_viewed_at = excluded.last_viewed_at,
         view_count = item_views.view_count + 1`
    ).run(itemType, itemId, ctx.user.id, now, now);

    const row = db
      .prepare('SELECT * FROM item_views WHERE item_type = ? AND item_id = ? AND user_id = ?')
      .get(itemType, itemId, ctx.user.id);

    return sendJson(res, 200, {
      ok: true,
      view: {
        itemType: row.item_type,
        itemId: row.item_id,
        userId: row.user_id,
        firstViewedAt: row.first_viewed_at,
        lastViewedAt: row.last_viewed_at,
        viewCount: Number(row.view_count || 1),
      },
    });
  }

  // Task submission by logged-in user (immediately confirmed; no approval required)
  const submitMatch = /^\/api\/tasks\/([^/]+)\/submit$/.exec(pathname);
  if (method === 'POST' && submitMatch) {
    const taskId = decodeParam(submitMatch[1]);
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (!task) throw new HttpError(404, '找不到該作業項目');
    if (!isUserInTaskScope(ctx.user, task)) {
      throw new HttpError(403, '此作業不屬於你的所屬組別或受派對象');
    }

    const body = await readJsonBody(req);
    const note = strField(body.note, { label: '繳交備註', required: false, max: 500 });
    const now = nowIsoMinute();

    db.prepare(
      `INSERT INTO submissions (task_id, user_id, status, note, reject_reason, submitted_at, reviewed_by, reviewed_at)
       VALUES (?, ?, 'confirmed', ?, '', ?, NULL, ?)
       ON CONFLICT(task_id, user_id) DO UPDATE SET
         status = 'confirmed',
         note = excluded.note,
         reject_reason = '',
         submitted_at = excluded.submitted_at,
         reviewed_by = NULL,
         reviewed_at = excluded.reviewed_at`
    ).run(taskId, ctx.user.id, note, now, now);

    if (ctx.user.role !== 'dept_head') {
      db.prepare(
        `INSERT INTO item_views (item_type, item_id, user_id, first_viewed_at, last_viewed_at, view_count)
         VALUES ('task', ?, ?, ?, ?, 1)
         ON CONFLICT(item_type, item_id, user_id) DO UPDATE SET
           last_viewed_at = excluded.last_viewed_at`
      ).run(taskId, ctx.user.id, now, now);
    }

    // 個人通知自動消除：一旦回報完成，自動移除自己對此作業的新作業／催繳／退回／提醒通知
    db.prepare(
      "DELETE FROM notifications WHERE user_id = ? AND task_id = ? AND type IN ('new_task', 'chase', 'rejected', 'reminder')"
    ).run(ctx.user.id, taskId);

    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  // Manager review of a user's submission
  const reviewMatch = /^\/api\/tasks\/([^/]+)\/review$/.exec(pathname);
  if (method === 'POST' && reviewMatch) {
    assertManager(ctx);
    const taskId = decodeParam(reviewMatch[1]);
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (!task) throw new HttpError(404, '找不到該作業項目');
    if (!canUserViewTask(ctx.user, task)) {
      throw new HttpError(403, '權限不足：無法審核非所屬層級或組別的作業');
    }

    const body = await readJsonBody(req);
    const targetUserId = strField(body.userId, { label: '成員 ID', required: true, max: 64 });
    const action = strField(body.action, { label: '審核動作', required: true, max: 20 });
    const rejectReason = strField(body.rejectReason, { label: '退回原因', required: false, max: 300 });
    const targetUser = db.prepare('SELECT * FROM users WHERE id = ?').get(targetUserId);
    if (!targetUser) throw new HttpError(404, '找不到該成員');
    const pubTarget = sanitizeUserPublic(targetUser);

    // 防止球員兼裁判：不可自行審核自己，且非網頁管理員僅可審核自己直屬底下人員
    if (targetUserId === ctx.user.id && !isWebAdmin(ctx.user)) {
      throw new HttpError(403, '不可自行審核自己的作業（球員兼裁判），請由更高層級主管審核');
    }
    if (!isWebAdmin(ctx.user) && !isSubordinateOf(ctx.user, pubTarget)) {
      throw new HttpError(403, '權限不足：僅可審核自己直屬底下的成員');
    }
    if (!isUserInTaskScope(pubTarget, task)) {
      throw new HttpError(400, '該成員不在此作業的適用範圍內');
    }

    const now = nowIsoMinute();
    const insNotif = db.prepare(
      'INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)'
    );

    if (action === 'confirm') {
      db.prepare(
        `INSERT INTO submissions (task_id, user_id, status, note, reject_reason, submitted_at, reviewed_by, reviewed_at)
         VALUES (?, ?, 'confirmed', '', '', ?, ?, ?)
         ON CONFLICT(task_id, user_id) DO UPDATE SET
           status = 'confirmed',
           reject_reason = '',
           reviewed_by = excluded.reviewed_by,
           reviewed_at = excluded.reviewed_at`
      ).run(taskId, targetUserId, now, ctx.user.id, now);
      // 核准完成時自動消除該同仁對此作業的未完成提醒通知
      db.prepare(
        "DELETE FROM notifications WHERE user_id = ? AND task_id = ? AND type IN ('new_task', 'chase', 'rejected', 'reminder')"
      ).run(targetUserId, taskId);
      if (targetUserId !== ctx.user.id) {
        insNotif.run(newId('n'), targetUserId, 'confirmed', `作業已核准：${task.title}`, `${ctx.user.displayName} 已確認你的作業繳交。`, taskId, now);
      }
    } else if (action === 'reject') {
      db.prepare(
        `INSERT INTO submissions (task_id, user_id, status, note, reject_reason, submitted_at, reviewed_by, reviewed_at)
         VALUES (?, ?, 'rejected', '', ?, ?, ?, ?)
         ON CONFLICT(task_id, user_id) DO UPDATE SET
           status = 'rejected',
           reject_reason = excluded.reject_reason,
           reviewed_by = excluded.reviewed_by,
           reviewed_at = excluded.reviewed_at`
      ).run(taskId, targetUserId, rejectReason || '請重新確認並補交', now, ctx.user.id, now);
      insNotif.run(
        newId('n'),
        targetUserId,
        'rejected',
        `作業退回重交：${task.title}`,
        `${ctx.user.displayName} 已退回此項作業${rejectReason ? `，原因：${rejectReason}` : ''}，請補交後重新回報。`,
        taskId,
        now
      );
    } else if (action === 'reset') {
      db.prepare('DELETE FROM submissions WHERE task_id = ? AND user_id = ?').run(taskId, targetUserId);
    } else {
      throw new HttpError(400, '不支援的審核動作');
    }

    // 審核完畢後自動消除主管／管理員針對此筆回報的待審核通知（避免已審核完的通知一直留在鈴鐺裡）
    db.prepare(
      `DELETE FROM notifications
       WHERE task_id = ? AND type = 'review'
         AND (
           body LIKE ?
           OR NOT EXISTS (SELECT 1 FROM submissions WHERE task_id = ? AND status = 'pending')
         )`
    ).run(taskId, `%${pubTarget.displayName}%`, taskId);

    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  // Send chase notifications strictly to unconfirmed subordinates under the current manager
  const chaseMatch = /^\/api\/tasks\/([^/]+)\/chase$/.exec(pathname);
  if (method === 'POST' && chaseMatch) {
    assertManager(ctx);
    const taskId = decodeParam(chaseMatch[1]);
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (!task) throw new HttpError(404, '找不到該作業項目');
    if (!canUserViewTask(ctx.user, task)) {
      throw new HttpError(403, '權限不足：無法催繳非所屬層級或組別的作業');
    }

    const body = await readJsonBody(req);
    const customNote = strField(body.message, { label: '催繳說明', required: false, max: 300 });

    const unconfirmedRows = db
      .prepare(
        `SELECT u.* FROM users u
         WHERE u.active = 1
           AND NOT EXISTS (
             SELECT 1 FROM submissions s
             WHERE s.task_id = ? AND s.user_id = u.id AND s.status = 'confirmed'
           )`
      )
      .all(taskId)
      .map(sanitizeUserPublic);

    // 嚴格限定只能催繳「在此作業適用範圍內」且「屬於自己直屬底下的人」（絕不催繳自己、同級或上級）
    const candidates = unconfirmedRows.filter((u) => isUserInTaskScope(u, task) && isSubordinateOf(ctx.user, u));

    const now = nowIsoMinute();
    const insNotif = db.prepare(
      'INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)'
    );
    for (const c of candidates) {
      insNotif.run(
        newId('n'),
        c.id,
        'chase',
        `催繳提醒：${task.title}`,
        customNote || `${ctx.user.displayName} 提醒你盡速完成「${task.title}」（截止：${task.due_date || '請見公告'}）並於系統回報。`,
        taskId,
        now
      );
    }

    return sendJson(res, 200, { ok: true, notifiedCount: candidates.length, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  // Tasks CRUD (manager+)
  if (method === 'POST' && pathname === '/api/tasks') {
    assertManager(ctx);
    const body = await readJsonBody(req);
    const title = strField(body.title, { label: '作業名稱', required: true, max: 120 });
    const desc = strField(body.desc, { label: '作業說明', required: false, max: 500 });
    const taskType = body.taskType === 'once' ? 'once' : 'routine';
    const cycle = strField(body.cycle, { label: '週期', required: false, max: 30 }) || (taskType === 'once' ? '單次' : '每月');
    const canAssignDept = isWebAdmin(ctx.user) || ctx.user.role === 'dept_head';
    const trackerLevel = !canAssignDept
      ? 'team'
      : ['dept', 'team', 'both'].includes(body.trackerLevel)
        ? body.trackerLevel
        : 'dept';
    const targetGroup = !canAssignDept
      ? ctx.user.groupName
      : strField(body.targetGroup, { label: '適用 Group', required: false, max: 40 }) || 'all';
    const targetTeam = canAssignDept
      ? targetGroup === 'all'
        ? 'all'
        : strField(body.targetTeam, { label: '適用組別', required: false, max: 40 }) || 'all'
      : ctx.user.role === 'group_leader'
        ? strField(body.targetTeam, { label: '適用組別', required: false, max: 40 }) || 'all'
        : ctx.user.teamName || 'all';
    const dueDate = strField(body.dueDate, { label: '截止時間', required: false, max: 30 });
    const rawLink = strField(body.linkUrl, { label: '作業連結', required: false, max: 500 });
    let linkUrl = '';
    if (rawLink) {
      const safe = sanitizeUrl(rawLink);
      if (safe === null) {
        throw new HttpError(400, '作業連結格式不安全或不受支援（僅允許 https://、http://、mailto:、file:// 或相對路徑）');
      }
      linkUrl = safe === '#' ? '' : safe;
    }
    const trackMissing = body.trackMissing === false ? 0 : 1;

    const id = newId('t');
    const now = nowIsoMinute();
    db.prepare(
      `INSERT INTO tasks (id, title, description, task_type, cycle, tracker_level, target_group, target_team, due_date, link_url, track_missing, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, title, desc, taskType, cycle, trackerLevel, targetGroup, targetTeam, dueDate, linkUrl, trackMissing, ctx.user.id, now);

    // Notify applicable members of new task (dept_head is excluded)
    const members = db
      .prepare("SELECT id FROM users WHERE active = 1 AND role != 'dept_head' AND (? = 'all' OR group_name = ?) AND (? = 'all' OR team_name = ?)")
      .all(targetGroup, targetGroup, targetTeam, targetTeam);
    const insNotif = db.prepare(
      'INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)'
    );
    for (const m of members) {
      if (m.id === ctx.user.id) continue;
      insNotif.run(
        newId('n'),
        m.id,
        'new_task',
        `新作業指派：${title}`,
        `截止時間：${dueDate || '未定'}。${desc || '請至「我的作業追蹤」檢視並回報。'}`,
        id,
        now
      );
    }

    return sendJson(res, 201, { ok: true, id, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  const taskIdMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
  if (method === 'PATCH' && taskIdMatch) {
    assertAdmin(ctx);
    const taskId = decodeParam(taskIdMatch[1]);
    const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (!existing) throw new HttpError(404, '找不到該作業項目');

    const body = await readJsonBody(req);
    const title = strField(body.title ?? existing.title, { label: '作業名稱', required: true, max: 120 });
    const desc = strField(body.desc ?? existing.description, { label: '作業說明', required: false, max: 500 });
    const taskType = body.taskType === 'once' ? 'once' : body.taskType === 'routine' ? 'routine' : existing.task_type;
    const cycle = strField(body.cycle ?? existing.cycle, { label: '週期', required: false, max: 30 }) || existing.cycle;
    const trackerLevel = ['dept', 'team', 'both'].includes(body.trackerLevel) ? body.trackerLevel : existing.tracker_level;
    const targetGroup = strField(body.targetGroup ?? existing.target_group, { label: '適用 Group', required: false, max: 40 }) || 'all';
    const targetTeam =
      targetGroup === 'all'
        ? 'all'
        : strField(body.targetTeam ?? existing.target_team ?? 'all', { label: '適用組別', required: false, max: 40 }) || 'all';
    const dueDate = strField(body.dueDate ?? existing.due_date, { label: '截止時間', required: false, max: 30 });
    let linkUrl = existing.link_url || '';
    if (body.linkUrl !== undefined) {
      const rawLink = strField(body.linkUrl, { label: '作業連結', required: false, max: 500 });
      if (!rawLink) {
        linkUrl = '';
      } else {
        const safe = sanitizeUrl(rawLink);
        if (safe === null) {
          throw new HttpError(400, '作業連結格式不安全或不受支援（僅允許 https://、http://、mailto:、file:// 或相對路徑）');
        }
        linkUrl = safe === '#' ? '' : safe;
      }
    }
    const trackMissing = body.trackMissing !== undefined ? (body.trackMissing ? 1 : 0) : existing.track_missing;
    const now = nowIsoMinute();

    db.prepare(
      `UPDATE tasks
       SET title = ?, description = ?, task_type = ?, cycle = ?, tracker_level = ?, target_group = ?, target_team = ?, due_date = ?, link_url = ?, track_missing = ?, updated_at = ?, updated_by = ?
       WHERE id = ?`
    ).run(title, desc, taskType, cycle, trackerLevel, targetGroup, targetTeam, dueDate, linkUrl, trackMissing, now, ctx.user.displayName, taskId);

    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  if (method === 'DELETE' && taskIdMatch) {
    assertManager(ctx);
    const taskId = decodeParam(taskIdMatch[1]);
    const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (!existing) throw new HttpError(404, '找不到該作業項目');
    if (!isWebAdmin(ctx.user) && existing.created_by !== ctx.user.id) {
      throw new HttpError(403, '權限不足：僅網頁管理員或建立該作業的主管可刪除');
    }
    db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
    db.prepare("DELETE FROM item_views WHERE item_type = 'task' AND item_id = ?").run(taskId);
    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  // Announcements CRUD
  if (method === 'POST' && pathname === '/api/announcements') {
    assertManager(ctx);
    const body = await readJsonBody(req);
    const title = strField(body.title, { label: '公告標題', required: true, max: 140 });
    const content = strField(body.content, { label: '公告內容', required: false, max: 2000 });
    const category = ['重要', '行政', '例行'].includes(body.category) ? body.category : '重要';
    const pinned = body.pinned ? 1 : 0;
    const rawLink = strField(body.linkUrl, { label: '公告網址', required: false, max: 500 });
    let linkUrl = '';
    if (rawLink) {
      const safe = sanitizeUrl(rawLink);
      if (safe === null) {
        throw new HttpError(400, '公告網址格式不安全或不受支援（僅允許 https://、http://、mailto:、file://、共用路徑或相對路徑）');
      }
      linkUrl = safe === '#' ? '' : safe;
    }
    const date = strField(body.date, { label: '日期', required: false, max: 20 }) || todayDateStr();
    const author = strField(body.author, { label: '發布者', required: false, max: 60 }) || ctx.user.displayName;

    db.prepare(
      'INSERT INTO announcements (id, title, content, category, pinned, link_url, author, date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(newId('a'), title, content, category, pinned, linkUrl, author, date, nowIsoMinute());
    return sendJson(res, 201, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  const noticeIdMatch = /^\/api\/announcements\/([^/]+)$/.exec(pathname);
  if (method === 'PATCH' && noticeIdMatch) {
    assertAdmin(ctx);
    const nid = decodeParam(noticeIdMatch[1]);
    const existing = db.prepare('SELECT * FROM announcements WHERE id = ?').get(nid);
    if (!existing) throw new HttpError(404, '找不到該公告項目');

    const body = await readJsonBody(req);
    const title = strField(body.title ?? existing.title, { label: '公告標題', required: true, max: 140 });
    const content = strField(body.content ?? existing.content, { label: '公告內容', required: false, max: 2000 });
    const category = ['重要', '行政', '例行'].includes(body.category) ? body.category : existing.category;
    const pinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : existing.pinned;
    let linkUrl = existing.link_url || '';
    if (body.linkUrl !== undefined) {
      const rawLink = strField(body.linkUrl, { label: '公告網址', required: false, max: 500 });
      if (!rawLink) {
        linkUrl = '';
      } else {
        const safe = sanitizeUrl(rawLink);
        if (safe === null) {
          throw new HttpError(400, '公告網址格式不安全或不受支援（僅允許 https://、http://、mailto:、file://、共用路徑或相對路徑）');
        }
        linkUrl = safe === '#' ? '' : safe;
      }
    }
    const now = nowIsoMinute();

    db.prepare(
      `UPDATE announcements
       SET title = ?, content = ?, category = ?, pinned = ?, link_url = ?, updated_at = ?, updated_by = ?
       WHERE id = ?`
    ).run(title, content, category, pinned, linkUrl, now, ctx.user.displayName, nid);

    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  if (method === 'DELETE' && noticeIdMatch) {
    assertAdmin(ctx);
    const nid = decodeParam(noticeIdMatch[1]);
    const existing = db.prepare('SELECT id FROM announcements WHERE id = ?').get(nid);
    if (!existing) throw new HttpError(404, '找不到該公告項目');
    db.prepare('DELETE FROM announcements WHERE id = ?').run(nid);
    db.prepare("DELETE FROM item_views WHERE item_type = 'announcement' AND item_id = ?").run(nid);
    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  // Links CRUD
  if (method === 'POST' && pathname === '/api/links') {
    assertManager(ctx);
    const body = await readJsonBody(req);
    const title = strField(body.title, { label: '連結名稱', required: true, max: 100 });
    const subtitle = strField(body.subtitle, { label: '說明文字', required: false, max: 140 });
    const type = ['folder', 'ppt', 'xls', 'doc', 'pdf', 'web'].includes(body.type) ? body.type : 'web';
    const validUrl = sanitizeUrl(body.url || '#');
    if (validUrl === null) {
      throw new HttpError(400, '網址格式不安全或不受支援（僅允許 https://、http://、mailto:、file://、相對路徑或 #）');
    }

    db.prepare('INSERT INTO links (id, title, subtitle, type, url, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      newId('l'),
      title,
      subtitle,
      type,
      validUrl,
      nowIsoMinute()
    );
    return sendJson(res, 201, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  const linkIdMatch = /^\/api\/links\/([^/]+)$/.exec(pathname);
  if (method === 'PATCH' && linkIdMatch) {
    assertAdmin(ctx);
    const lid = decodeParam(linkIdMatch[1]);
    const existing = db.prepare('SELECT * FROM links WHERE id = ?').get(lid);
    if (!existing) throw new HttpError(404, '找不到該連結項目');

    const body = await readJsonBody(req);
    const title = strField(body.title ?? existing.title, { label: '連結名稱', required: true, max: 100 });
    const subtitle = strField(body.subtitle ?? existing.subtitle, { label: '說明文字', required: false, max: 140 });
    const type = ['folder', 'ppt', 'xls', 'doc', 'pdf', 'web'].includes(body.type) ? body.type : existing.type;
    const rawUrl = body.url !== undefined ? body.url || '#' : existing.url;
    const validUrl = sanitizeUrl(rawUrl);
    if (validUrl === null) {
      throw new HttpError(400, '網址格式不安全或不受支援（僅允許 https://、http://、mailto:、file://、相對路徑或 #）');
    }
    const now = nowIsoMinute();

    db.prepare(
      `UPDATE links
       SET title = ?, subtitle = ?, type = ?, url = ?, updated_at = ?, updated_by = ?
       WHERE id = ?`
    ).run(title, subtitle, type, validUrl, now, ctx.user.displayName, lid);

    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  if (method === 'DELETE' && linkIdMatch) {
    assertAdmin(ctx);
    const lid = decodeParam(linkIdMatch[1]);
    const existing = db.prepare('SELECT id FROM links WHERE id = ?').get(lid);
    if (!existing) throw new HttpError(404, '找不到該連結項目');
    db.prepare('DELETE FROM links WHERE id = ?').run(lid);
    db.prepare("DELETE FROM item_views WHERE item_type = 'link' AND item_id = ?").run(lid);
    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  // Admin: User management
  if (method === 'POST' && pathname === '/api/users') {
    assertAdmin(ctx);
    const body = await readJsonBody(req);
    const username = strField(body.username, { label: '登入帳號', required: true, max: 40 }).toLowerCase();
    if (!/^[a-z0-9._-]{2,40}$/.test(username)) {
      throw new HttpError(400, '帳號僅允許 2–40 碼英數字及 . _ -');
    }
    const displayName = strField(body.displayName, { label: '姓名', required: true, max: 60 });
    const groupName = strField(body.groupName, { label: 'Group', required: false, max: 40 }) || '未分組';
    const teamName = strField(body.teamName, { label: '組別', required: false, max: 40 });
    const email = strField(body.email, { label: 'Email', required: false, max: 120 });
    const role = VALID_ROLES.includes(body.role) ? body.role : 'member';
    const defaultPerm = role === 'member' ? 1 : 2;
    const permissionLevel = normalizePermissionLevel(body.permissionLevel, defaultPerm);
    if (permissionLevel >= 4 && !isSuperAdmin(ctx.user)) {
      throw new HttpError(403, '權限不足：僅最高權限（權限 4）可建立最高權限成員');
    }
    const password = String(body.password ?? '');
    const pwdErr = validatePasswordStrength(password);
    if (pwdErr) throw new HttpError(400, pwdErr);

    const dup = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (dup) throw new HttpError(409, '此登入帳號已存在');

    db.prepare(
      `INSERT INTO users (id, username, display_name, group_name, team_name, email, role, permission_level, password_hash, active, notify_popup, notify_desktop, remind_days, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 3, ?)`
    ).run(newId('u'), username, displayName, groupName, teamName, email, role, permissionLevel, hashPassword(password), nowIsoMinute());

    return sendJson(res, 201, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  const userPatchMatch = /^\/api\/users\/([^/]+)$/.exec(pathname);
  if (method === 'PATCH' && userPatchMatch) {
    assertAdmin(ctx);
    const uid = decodeParam(userPatchMatch[1]);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    if (!target) throw new HttpError(404, '找不到該帳號');

    const body = await readJsonBody(req);
    const currentTargetPerm = Number(target.permission_level ?? 1);
    const nextRole = VALID_ROLES.includes(body.role) ? body.role : target.role;
    const nextPerm = body.permissionLevel !== undefined
      ? normalizePermissionLevel(body.permissionLevel, currentTargetPerm)
      : currentTargetPerm;
    const nextActive = body.active !== undefined ? (body.active ? 1 : 0) : target.active;

    // 防止越權：權限 3 不可修改現有權限 4 成員，也不可將任何人升為權限 4
    if ((currentTargetPerm >= 4 || nextPerm >= 4) && !isSuperAdmin(ctx.user)) {
      throw new HttpError(403, '權限不足：僅最高權限（權限 4）可設定或變更最高權限成員');
    }

    // 防止鎖死：系統至少須保留 1 位啟用中的最高權限成員（權限 4）
    if (currentTargetPerm >= 4 && (nextPerm < 4 || nextActive === 0)) {
      const otherSupers = db
        .prepare('SELECT COUNT(*) AS cnt FROM users WHERE permission_level >= 4 AND active = 1 AND id != ?')
        .get(uid).cnt;
      if (otherSupers < 1) {
        throw new HttpError(400, '系統至少須保留 1 位啟用中的最高權限成員（權限 4）');
      }
    }

    const displayName = strField(body.displayName ?? target.display_name, { label: '姓名', required: true, max: 60 });
    const groupName = strField(body.groupName ?? target.group_name, { label: 'Group', required: false, max: 40 }) || '未分組';
    const teamName = strField(body.teamName ?? target.team_name ?? '', { label: '組別', required: false, max: 40 });

    if (body.resetPassword) {
      const pwdErr = validatePasswordStrength(body.resetPassword);
      if (pwdErr) throw new HttpError(400, pwdErr);
    }

    db.prepare('UPDATE users SET display_name = ?, group_name = ?, team_name = ?, role = ?, permission_level = ?, active = ? WHERE id = ?').run(
      displayName,
      groupName,
      teamName,
      nextRole,
      nextPerm,
      nextActive,
      uid
    );

    if (body.resetPassword) {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(body.resetPassword), uid);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
    }

    if (nextActive === 0) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
    }

    const effectiveCtx =
      uid === ctx.user.id
        ? { ...ctx, user: sanitizeUserPublic(db.prepare('SELECT * FROM users WHERE id = ?').get(uid)) }
        : ctx;
    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, effectiveCtx) });
  }

  // Admin: Batch import users (from Excel .xlsx / CSV)
  if (method === 'POST' && pathname === '/api/users/import') {
    assertAdmin(ctx);
    const body = await readJsonBody(req);
    const rows = Array.isArray(body.users) ? body.users : null;
    if (!rows || rows.length === 0) {
      throw new HttpError(400, '請提供至少 1 筆成員資料');
    }
    if (rows.length > 500) {
      throw new HttpError(400, '單次匯入上限為 500 筆成員');
    }
    const duplicateMode = body.duplicateMode === 'update' ? 'update' : 'skip';
    const now = nowIsoMinute();
    const defaultPwdHash = hashPassword('Member@2026');

    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors = [];

    const findByUsername = db.prepare('SELECT * FROM users WHERE username = ?');
    const insertStmt = db.prepare(
      `INSERT INTO users (id, username, display_name, group_name, team_name, email, role, permission_level, password_hash, active, notify_popup, notify_desktop, remind_days, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 3, ?)`
    );
    const updateStmt = db.prepare(
      'UPDATE users SET display_name = ?, group_name = ?, team_name = ?, email = ?, role = ?, permission_level = ? WHERE id = ?'
    );

    db.exec('BEGIN;');
    try {
      for (let i = 0; i < rows.length; i++) {
        const raw = rows[i] || {};
        const rowNum = i + 2;
        const username = String(raw.username ?? '').trim().toLowerCase();
        const displayName = String(raw.displayName ?? '').trim();
        if (!/^[a-z0-9._-]{2,40}$/.test(username)) {
          errors.push(`第 ${rowNum} 列：帳號「${username || '(空白)'}」格式無效（僅允許 2–40 碼英數字及 . _ -）`);
          continue;
        }
        if (!displayName || displayName.length > 60) {
          errors.push(`第 ${rowNum} 列（${username}）：姓名為必填且不可超過 60 字`);
          continue;
        }
        const role = VALID_ROLES.includes(raw.role) ? raw.role : 'member';
        const defaultPerm = role === 'member' ? 1 : 2;
        const permissionLevel = normalizePermissionLevel(raw.permissionLevel, defaultPerm);
        if (permissionLevel >= 4 && !isSuperAdmin(ctx.user)) {
          errors.push(`第 ${rowNum} 列（${username}）：僅最高權限（權限 4）可匯入或設定權限 4 成員`);
          continue;
        }
        const groupName = String(raw.groupName ?? '').trim().slice(0, 40) || (role === 'dept_head' ? '技術部' : '未分組');
        const teamName = role === 'dept_head' || role === 'group_leader' ? '' : String(raw.teamName ?? '').trim().slice(0, 40);
        const email = String(raw.email ?? '').trim().slice(0, 120);

        const existing = findByUsername.get(username);
        if (existing) {
          if (duplicateMode === 'skip') {
            skipped += 1;
            continue;
          }
          const curPerm = Number(existing.permission_level ?? 1);
          if ((curPerm >= 4 || permissionLevel >= 4) && !isSuperAdmin(ctx.user)) {
            errors.push(`第 ${rowNum} 列（${username}）：權限不足，無法更新最高權限成員`);
            continue;
          }
          if (curPerm >= 4 && permissionLevel < 4) {
            const otherSupers = db
              .prepare('SELECT COUNT(*) AS cnt FROM users WHERE permission_level >= 4 AND active = 1 AND id != ?')
              .get(existing.id).cnt;
            if (otherSupers < 1) {
              errors.push(`第 ${rowNum} 列（${username}）：不可降級最後一位最高權限成員`);
              continue;
            }
          }
          let nextPwdHash = null;
          if (raw.password && String(raw.password).trim()) {
            const pwdErr = validatePasswordStrength(String(raw.password));
            if (pwdErr) {
              errors.push(`第 ${rowNum} 列（${username}）：${pwdErr}`);
              continue;
            }
            nextPwdHash = hashPassword(String(raw.password));
          }
          updateStmt.run(displayName, groupName, teamName, email || existing.email, role, permissionLevel, existing.id);
          if (nextPwdHash) {
            db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(nextPwdHash, existing.id);
          }
          updated += 1;
        } else {
          let pwdHash = defaultPwdHash;
          if (raw.password && String(raw.password).trim()) {
            const pwdErr = validatePasswordStrength(String(raw.password));
            if (pwdErr) {
              errors.push(`第 ${rowNum} 列（${username}）：${pwdErr}`);
              continue;
            }
            pwdHash = hashPassword(String(raw.password));
          }
          insertStmt.run(newId('u'), username, displayName, groupName, teamName, email, role, permissionLevel, pwdHash, now);
          created += 1;
        }
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    return sendJson(res, 200, {
      ok: true,
      created,
      updated,
      skipped,
      errors,
      bootstrap: buildBootstrapPayload(db, ctx),
    });
  }

  // Admin: Delete a user permanently from the organization chart
  if (method === 'DELETE' && userPatchMatch) {
    assertAdmin(ctx);
    const uid = decodeParam(userPatchMatch[1]);
    if (uid === ctx.user.id) {
      throw new HttpError(400, '不可刪除目前登入中的自己');
    }
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    if (!target) throw new HttpError(404, '找不到該帳號');

    const currentTargetPerm = Number(target.permission_level ?? 1);
    if (currentTargetPerm >= 4 && !isSuperAdmin(ctx.user)) {
      throw new HttpError(403, '權限不足：僅最高權限（權限 4）可刪除最高權限成員');
    }
    if (currentTargetPerm >= 4 && target.active) {
      const otherSupers = db
        .prepare('SELECT COUNT(*) AS cnt FROM users WHERE permission_level >= 4 AND active = 1 AND id != ?')
        .get(uid).cnt;
      if (otherSupers < 1) {
        throw new HttpError(400, '系統至少須保留 1 位啟用中的最高權限成員（權限 4）');
      }
    }

    db.prepare('DELETE FROM users WHERE id = ?').run(uid);
    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  // Super Admin (Level 4): Portal settings & live customizable template text
  if (method === 'PATCH' && pathname === '/api/settings') {
    assertSuperAdmin(ctx);
    const body = await readJsonBody(req);
    const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    if (body.reset === true) {
      db.exec('BEGIN;');
      try {
        for (const field of SITE_TEXT_SCHEMA) {
          upsert.run(field.key, DEFAULT_SITE_TEXT[field.key]);
        }
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
      return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
    }
    // Validate ALL fields before writing anything (prevent partial updates)
    const pendingUpdates = [];
    for (const field of SITE_TEXT_SCHEMA) {
      if (body[field.key] !== undefined) {
        const val = strField(body[field.key], {
          label: field.label,
          required: Boolean(field.required),
          max: field.max,
        });
        pendingUpdates.push([field.key, val]);
      }
    }
    db.exec('BEGIN;');
    try {
      for (const [k, v] of pendingUpdates) {
        upsert.run(k, v);
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
    return sendJson(res, 200, { ok: true, bootstrap: buildBootstrapPayload(db, ctx) });
  }

  throw new HttpError(404, '找不到對應的 API 端點');
}
