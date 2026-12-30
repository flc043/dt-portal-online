/**
 * SQLite 資料庫層 (server/db.mjs)
 * 使用 Node.js 22.5+ 內建 node:sqlite（100% 參數化查詢防 SQL Injection，零外部相依）
 *
 * 【這支檔案在做什麼】
 * 1. 透過 node:vm 直接載入前端共用檔 public/roster.js（120 人名單）與 public/site-text.js（22 項可自訂文字）。
 * 2. 建立所有資料表（settings、users、sessions、tasks、submissions、notifications、announcements、links、item_views）。
 * 3. 自動執行舊版資料庫補欄遷移（ensureSchemaColumns），升級版本時不會遺失既有資料。
 * 4. 當資料庫為空時自動寫入初始帳號、範例作業、公告與連結（seedInitialData）。
 *
 * 【如何修改】
 * - 新增資料表欄位：請同時在 initDatabase() 的 CREATE TABLE 與 ensureSchemaColumns() 補上 ALTER TABLE，
 *   並同步更新 server/routes.mjs 與前端離線模擬層 public/api.js。
 * - 修改初始範例作業／公告／連結：直接編輯下方 seedInitialData() 的 seedTasks / insertNotice / insertLink。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.mjs';
import { createPostgresAdapter, createSqliteAdapter } from './db-adapter.mjs';

/**
 * 在隔離沙盒執行前端 IIFE 腳本並取出掛載於 globalThis 的物件
 * 這樣 public/roster.js 與 public/site-text.js 既可供 file:// 雙擊直接跑，又能被 Node.js 後端單一來源共用。
 */
function loadSharedScript(relPath, globalKey) {
  const fullPath = path.resolve(import.meta.dirname, relPath);
  const code = fs.readFileSync(fullPath, 'utf8');
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: path.basename(fullPath) });
  return sandbox[globalKey];
}

const { DEPT_NAME, generateTechDeptRoster } = loadSharedScript('../public/roster.js', 'DTPortalRoster');
const { SCHEMA: SITE_TEXT_SCHEMA, DEFAULT_TEXT: DEFAULT_SITE_TEXT } = loadSharedScript('../public/site-text.js', 'DTPortalSiteText');
export { SITE_TEXT_SCHEMA, DEFAULT_SITE_TEXT };

/** 數字補零為兩位數（例如 5 -> "05"） */
export function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 產生 "YYYY-MM-DD HH:mm" 時間字串；offsetHours 可正負偏移小時數（供設定範例截止日用） */
export function nowIsoMinute(offsetHours = 0) {
  const d = new Date(Date.now() + offsetHours * 36e5);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 產生今日日期字串 "YYYY-MM-DD" */
export function todayDateStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 產生帶前綴的隨機主鍵（例如 "t_a1b2c3d4e5f6"） */
export function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

/**
 * 網址協議白名單檢查（防 XSS 攻擊）
 * 僅允許 http / https / mailto / file 或相對路徑與 "#"；封鎖 javascript:、data:、// 協議相對網址。
 * 不合規時回傳 null，由呼叫端拒絕寫入（HTTP 400）。
 */
export function sanitizeUrl(url) {
  const cleaned = String(url ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .trim();
  if (!cleaned || cleaned === '#') return '#';
  if (cleaned.startsWith('//')) return null;
  // 允許 Windows 內網磁碟機路徑（如 Z:\技術部\週報.xlsx）
  if (/^[a-zA-Z]:[\\/]/.test(cleaned)) return cleaned;
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
  if (m) {
    const scheme = m[1].toLowerCase();
    return scheme === 'http' || scheme === 'https' || scheme === 'mailto' || scheme === 'file' ? cleaned : null;
  }
  return cleaned.includes(':') ? null : cleaned;
}

/** 初始化 SQLite 資料庫連線、建立資料表、補齊舊版欄位並寫入首次啟動種子資料 */
export function initDatabase(dbPath, { adminInitPassword = process.env.ADMIN_INIT_PASSWORD || 'Admin@2026' } = {}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  // 實體檔案啟用 WAL 模式，大幅提升多人同時讀寫時的效能與穩定度
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT '未分組',
      team_name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK (role IN ('dept_head', 'group_leader', 'leader', 'member')),
      permission_level INTEGER NOT NULL DEFAULT 1 CHECK (permission_level IN (1, 2, 3, 4)),
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      notify_popup INTEGER NOT NULL DEFAULT 1,
      notify_desktop INTEGER NOT NULL DEFAULT 1,
      remind_days INTEGER NOT NULL DEFAULT 3,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      task_type TEXT NOT NULL CHECK (task_type IN ('routine', 'once')),
      cycle TEXT NOT NULL DEFAULT '每月',
      tracker_level TEXT NOT NULL CHECK (tracker_level IN ('dept', 'team', 'both')),
      target_group TEXT NOT NULL DEFAULT 'all',
      target_team TEXT NOT NULL DEFAULT 'all',
      due_date TEXT NOT NULL DEFAULT '',
      link_url TEXT NOT NULL DEFAULT '',
      track_missing INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS submissions (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'rejected')),
      note TEXT NOT NULL DEFAULT '',
      reject_reason TEXT NOT NULL DEFAULT '',
      submitted_at TEXT NOT NULL,
      reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (task_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL DEFAULT 'reminder',
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read, created_at);

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '重要',
      pinned INTEGER NOT NULL DEFAULT 0,
      link_url TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS links (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'web',
      url TEXT NOT NULL DEFAULT '#',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS item_views (
      item_type TEXT NOT NULL CHECK (item_type IN ('task', 'announcement', 'link')),
      item_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      first_viewed_at TEXT NOT NULL,
      last_viewed_at TEXT NOT NULL,
      view_count INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (item_type, item_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_item_views_item ON item_views(item_type, item_id);
    CREATE INDEX IF NOT EXISTS idx_item_views_user ON item_views(user_id);
  `);

  ensureSchemaColumns(db);
  seedInitialData(db, adminInitPassword);
  return db;
}

/**
 * 舊版資料庫自動補欄遷移（向下相容）
 * 若未來新增欄位，請在此檢查 PRAGMA table_info 後用 ALTER TABLE 補上，確保舊 DB 升級不報錯。
 */
function ensureSchemaColumns(db) {
  // 舊版資料庫若 users.role 尚未支援 'dept_head' 或 permission_level 尚未支援 4 級權限，自動無痛重建遷移
  const usersSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  if (usersSchema?.sql && (!usersSchema.sql.includes('dept_head') || !usersSchema.sql.includes('1, 2, 3, 4'))) {
    const existingCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
    const hasPermCol = existingCols.has('permission_level');
    const permExpr = hasPermCol
      ? 'CASE WHEN permission_level = 3 THEN 4 ELSE permission_level END'
      : "CASE WHEN role = 'admin' THEN 4 WHEN role IN ('dept_head', 'group_leader', 'leader') THEN 2 ELSE 1 END";

    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN;');
    try {
      db.exec(`
        CREATE TABLE users_new (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          display_name TEXT NOT NULL,
          group_name TEXT NOT NULL DEFAULT '未分組',
          team_name TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          role TEXT NOT NULL CHECK (role IN ('dept_head', 'group_leader', 'leader', 'member')),
          permission_level INTEGER NOT NULL DEFAULT 1 CHECK (permission_level IN (1, 2, 3, 4)),
          password_hash TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1,
          notify_popup INTEGER NOT NULL DEFAULT 1,
          notify_desktop INTEGER NOT NULL DEFAULT 1,
          remind_days INTEGER NOT NULL DEFAULT 3,
          created_at TEXT NOT NULL
        );
        INSERT INTO users_new (id, username, display_name, group_name, team_name, email, role, permission_level, password_hash, active, notify_popup, notify_desktop, remind_days, created_at)
        SELECT id, username, display_name, group_name, team_name, email,
               CASE WHEN role = 'admin' THEN 'dept_head' ELSE role END,
               ${permExpr},
               password_hash, active, notify_popup, notify_desktop, remind_days, created_at
        FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
      `);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }
  const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  if (!userCols.has('team_name')) {
    db.exec("ALTER TABLE users ADD COLUMN team_name TEXT NOT NULL DEFAULT '';");
  }
  const taskCols = new Set(db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name));
  if (!taskCols.has('target_team')) {
    db.exec("ALTER TABLE tasks ADD COLUMN target_team TEXT NOT NULL DEFAULT 'all';");
  }
  if (!taskCols.has('link_url')) {
    db.exec("ALTER TABLE tasks ADD COLUMN link_url TEXT NOT NULL DEFAULT '';");
  }
  const noticeCols = new Set(db.prepare('PRAGMA table_info(announcements)').all().map((c) => c.name));
  if (!noticeCols.has('link_url')) {
    db.exec("ALTER TABLE announcements ADD COLUMN link_url TEXT NOT NULL DEFAULT '';");
  }
  for (const table of ['tasks', 'announcements', 'links']) {
    const cols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    if (!cols.has('updated_at')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';`);
    }
    if (!cols.has('updated_by')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN updated_by TEXT NOT NULL DEFAULT '';`);
    }
  }
}

/**
 * 首次啟動種子資料初始化（僅在 users 資料表為空時執行，全程包在 SQLite 交易內確保原子性）
 * 【可修改】若想改變初次建置時的範例作業、公告或連結，可直接調整下方的 seedTasks / insertNotice / insertLink。
 */
function seedInitialData(db, adminInitPassword) {
  const existingCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (existingCount > 0) return;

  const now = nowIsoMinute();
  const memberDefaultPwd = hashPassword('Member@2026');
  const adminPwd = hashPassword(adminInitPassword);

  db.exec('BEGIN;');
  try {
    const insertSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    insertSetting.run('deptName', DEPT_NAME);
    insertSetting.run('subtitle', DEFAULT_SITE_TEXT.subtitle);
    insertSetting.run('updatedBy', DEFAULT_SITE_TEXT.updatedBy);
    insertSetting.run('version', '2.5.0');

    const insertUser = db.prepare(`
      INSERT INTO users (id, username, display_name, group_name, team_name, email, role, permission_level, password_hash, active, notify_popup, notify_desktop, remind_days, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 3, ?)
    `);

    const roster = generateTechDeptRoster();
    for (const u of roster) {
      insertUser.run(
        u.id,
        u.username,
        u.displayName,
        u.groupName,
        u.teamName,
        u.email,
        u.role,
        u.permissionLevel ?? 1,
        (u.permissionLevel ?? 1) >= 4 ? adminPwd : memberDefaultPwd,
        now
      );
    }

    const insertTask = db.prepare(`
      INSERT INTO tasks (id, title, description, task_type, cycle, tracker_level, target_group, target_team, due_date, link_url, track_missing, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const seedTasks = [
      ['t01', '每月工時表核對', '確認加班與請假紀錄無誤後送出', 'routine', '每月', 'dept', 'all', 'all', nowIsoMinute(16), 'https://portal.example.local/timesheet', 1, 'u_admin'],
      ['t02', '年底資訊安全宣導測驗', '完成部門資安宣導測驗並保留完成編號', 'once', '單次', 'both', 'all', 'all', nowIsoMinute(-18), 'https://portal.example.local/security-quiz', 1, 'u_admin'],
      ['t03', '技術group 1 第1組每週工作週報', '於共用週報區填寫本週進度與下週重點', 'routine', '每週', 'team', '技術group 1', '第1組', nowIsoMinute(42), '', 1, 'u_wang'],
      ['t04', '技術group 2 第1組設備校驗紀錄', '確認技術group 2 第1組測試機台標籤與校驗日期', 'once', '單次', 'team', '技術group 2', '第1組', nowIsoMinute(96), '', 1, 'u_chang'],
      ['t05', '部門設備盤點表', '核對配發筆電與資產編號', 'routine', '每季', 'dept', 'all', 'all', nowIsoMinute(168), '', 0, 'u_admin'],
    ];
    for (const t of seedTasks) {
      insertTask.run(...t, now);
    }

    const insertSub = db.prepare(`
      INSERT INTO submissions (task_id, user_id, status, note, reject_reason, submitted_at, reviewed_by, reviewed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const seedSubs = [
      ['t01', 'u_admin', 'confirmed', '已於系統確認', '', now, null, now],
      ['t01', 'u_wang', 'confirmed', '第一組工時已核對', '', now, null, now],
      ['t01', 'u_chen', 'confirmed', '已完成核對', '', now, null, now],
      ['t01', 'u_wu', 'confirmed', 'OK', '', now, null, now],
      ['t02', 'u_admin', 'confirmed', '測驗 100 分', '', now, null, now],
      ['t02', 'u_wang', 'confirmed', '完成編號 #A8821', '', now, null, now],
      ['t03', 'u_chen', 'confirmed', '已上傳至週報夾', '', now, null, now],
      ['t05', 'u_admin', 'confirmed', '', '', now, null, now],
      ['t05', 'u_wang', 'confirmed', '', '', now, null, now],
      ['t05', 'u_chen', 'confirmed', '', '', now, null, now],
      ['t05', 'u_chang', 'confirmed', '', '', now, null, now],
      ['t05', 'u_lee', 'confirmed', '', '', now, null, now],
      ['t05', 'u_wu', 'confirmed', '', '', now, null, now],
    ];
    for (const s of seedSubs) {
      insertSub.run(...s);
    }

    const insertNotif = db.prepare(`
      INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?)
    `);
    insertNotif.run(newId('n'), 'u_lee', 'chase', '主管催繳提醒：年底資訊安全宣導測驗', '此項單次作業已超過截止時間，請盡速完成並於系統點選「回報已繳交」。', 't02', now);

    const insertNotice = db.prepare(`
      INSERT INTO announcements (id, title, content, category, pinned, link_url, author, date, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertNotice.run('a01', '技術部作業平台啟用說明', '即日起請使用個人帳號登入，系統將自動追蹤個人待辦作業，並在到期前自動跳出通知提醒。', '重要', 1, 'https://portal.example.local/guide', '部門行政窗口', todayDateStr(), now);
    insertNotice.run('a02', '部門週會簡報格式更新', '自本週起統一使用新版週報公版，請各組於每週五前完成回報。', '例行', 0, '', '部門主管', todayDateStr(), now);

    const insertLink = db.prepare(`
      INSERT INTO links (id, title, subtitle, type, url, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertLink.run('l01', '部門共用檔案入口', '共用檔案伺服器（點此複製路徑）', 'folder', '\\\\fileserver\\技術部\\共用資料夾', now);
    insertLink.run('l02', '週報簡報公版', '最新部門公版範本（點此複製路徑）', 'ppt', '\\\\fileserver\\技術部\\公版\\週報簡報公版.pptx', now);
    insertLink.run('l03', '資安宣導教材與 SOP', '部門知識庫文件（點此複製路徑）', 'pdf', '\\\\fileserver\\技術部\\SOP\\資安宣導教材.pdf', now);
    insertLink.run('l04', '差勤與表單系統', '網頁系統（點擊直接開啟）', 'web', 'https://portal.example.local/hr', now);

    const insertView = db.prepare(`
      INSERT INTO item_views (item_type, item_id, user_id, first_viewed_at, last_viewed_at, view_count)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const seedViews = [
      ['task', 't01', 'u_admin', now, now, 2],
      ['task', 't01', 'u_wang', now, now, 1],
      ['task', 't01', 'u_chen', now, now, 1],
      ['task', 't01', 'u_wu', now, now, 1],
      ['task', 't02', 'u_admin', now, now, 2],
      ['task', 't02', 'u_wang', now, now, 1],
      ['task', 't02', 'u_chang', now, now, 2],
      ['announcement', 'a01', 'u_admin', now, now, 1],
      ['announcement', 'a01', 'u_wang', now, now, 1],
      ['announcement', 'a01', 'u_wu', now, now, 1],
    ];
    for (const v of seedViews) {
      insertView.run(...v);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export async function initPostgresSchemaAndSeed(adapter, adminInitPassword = 'Admin@2026') {
  await adapter.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT '未分組',
      team_name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK (role IN ('dept_head', 'group_leader', 'leader', 'member')),
      permission_level INTEGER NOT NULL DEFAULT 1 CHECK (permission_level IN (1, 2, 3, 4)),
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      notify_popup INTEGER NOT NULL DEFAULT 1,
      notify_desktop INTEGER NOT NULL DEFAULT 1,
      remind_days INTEGER NOT NULL DEFAULT 3,
      created_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username));

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      expires_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      task_type TEXT NOT NULL CHECK (task_type IN ('routine', 'once')),
      cycle TEXT NOT NULL DEFAULT '每月',
      tracker_level TEXT NOT NULL CHECK (tracker_level IN ('dept', 'team', 'both')),
      target_group TEXT NOT NULL DEFAULT 'all',
      target_team TEXT NOT NULL DEFAULT 'all',
      due_date TEXT NOT NULL DEFAULT '',
      link_url TEXT NOT NULL DEFAULT '',
      track_missing INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS submissions (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'rejected')),
      note TEXT NOT NULL DEFAULT '',
      reject_reason TEXT NOT NULL DEFAULT '',
      submitted_at TEXT NOT NULL,
      reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (task_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL DEFAULT 'reminder',
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read, created_at);

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '重要',
      pinned INTEGER NOT NULL DEFAULT 0,
      link_url TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS links (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'web',
      url TEXT NOT NULL DEFAULT '#',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS item_views (
      item_type TEXT NOT NULL CHECK (item_type IN ('task', 'announcement', 'link')),
      item_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      first_viewed_at TEXT NOT NULL,
      last_viewed_at TEXT NOT NULL,
      view_count INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (item_type, item_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_item_views_item ON item_views(item_type, item_id);
    CREATE INDEX IF NOT EXISTS idx_item_views_user ON item_views(user_id);
  `);

  // 確保舊版 PostgreSQL 資料庫也能自動補齊欄位
  await adapter.exec("ALTER TABLE announcements ADD COLUMN IF NOT EXISTS link_url TEXT NOT NULL DEFAULT '';");
  await adapter.exec("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS link_url TEXT NOT NULL DEFAULT '';");
  await adapter.exec("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS target_team TEXT NOT NULL DEFAULT 'all';");

  const countRow = await adapter.get('SELECT COUNT(*) AS cnt FROM users');
  if (Number(countRow?.cnt || 0) > 0) return;

  const now = nowIsoMinute();
  const memberDefaultPwd = hashPassword('Member@2026');
  const adminPwd = hashPassword(adminInitPassword);

  await adapter.transaction(async (tx) => {
    const upsertSetting =
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';
    await tx.run(upsertSetting, ['deptName', DEPT_NAME]);
    await tx.run(upsertSetting, ['subtitle', DEFAULT_SITE_TEXT.subtitle]);
    await tx.run(upsertSetting, ['updatedBy', DEFAULT_SITE_TEXT.updatedBy]);
    await tx.run(upsertSetting, ['version', '2.5.0']);

    const roster = generateTechDeptRoster();
    for (const u of roster) {
      await tx.run(
        `INSERT INTO users (id, username, display_name, group_name, team_name, email, role, permission_level, password_hash, active, notify_popup, notify_desktop, remind_days, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 3, ?)`,
        [
          u.id,
          u.username,
          u.displayName,
          u.groupName,
          u.teamName,
          u.email,
          u.role,
          u.permissionLevel ?? 1,
          (u.permissionLevel ?? 1) >= 4 ? adminPwd : memberDefaultPwd,
          now,
        ]
      );
    }

    const seedTasks = [
      ['t01', '每月工時表核對', '確認加班與請假紀錄無誤後送出', 'routine', '每月', 'dept', 'all', 'all', nowIsoMinute(16), 'https://portal.example.local/timesheet', 1, 'u_admin'],
      ['t02', '年底資訊安全宣導測驗', '完成部門資安宣導測驗並保留完成編號', 'once', '單次', 'both', 'all', 'all', nowIsoMinute(-18), 'https://portal.example.local/security-quiz', 1, 'u_admin'],
      ['t03', '技術group 1 第1組每週工作週報', '於共用週報區填寫本週進度與下週重點', 'routine', '每週', 'team', '技術group 1', '第1組', nowIsoMinute(42), '', 1, 'u_wang'],
      ['t04', '技術group 2 第1組設備校驗紀錄', '確認技術group 2 第1組測試機台標籤與校驗日期', 'once', '單次', 'team', '技術group 2', '第1組', nowIsoMinute(96), '', 1, 'u_chang'],
      ['t05', '部門設備盤點表', '核對配發筆電與資產編號', 'routine', '每季', 'dept', 'all', 'all', nowIsoMinute(168), '', 0, 'u_admin'],
    ];
    for (const t of seedTasks) {
      await tx.run(
        `INSERT INTO tasks (id, title, description, task_type, cycle, tracker_level, target_group, target_team, due_date, link_url, track_missing, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...t, now]
      );
    }

    const seedSubs = [
      ['t01', 'u_admin', 'confirmed', '已於系統確認', '', now, null, now],
      ['t01', 'u_wang', 'confirmed', '第一組工時已核對', '', now, null, now],
      ['t01', 'u_chen', 'confirmed', '已完成核對', '', now, null, now],
      ['t01', 'u_wu', 'confirmed', 'OK', '', now, null, now],
      ['t02', 'u_admin', 'confirmed', '測驗 100 分', '', now, null, now],
      ['t02', 'u_wang', 'confirmed', '完成編號 #A8821', '', now, null, now],
      ['t03', 'u_chen', 'confirmed', '已上傳至週報夾', '', now, null, now],
      ['t05', 'u_admin', 'confirmed', '', '', now, null, now],
      ['t05', 'u_wang', 'confirmed', '', '', now, null, now],
      ['t05', 'u_chen', 'confirmed', '', '', now, null, now],
      ['t05', 'u_chang', 'confirmed', '', '', now, null, now],
      ['t05', 'u_lee', 'confirmed', '', '', now, null, now],
      ['t05', 'u_wu', 'confirmed', '', '', now, null, now],
    ];
    for (const s of seedSubs) {
      await tx.run(
        `INSERT INTO submissions (task_id, user_id, status, note, reject_reason, submitted_at, reviewed_by, reviewed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        s
      );
    }

    await tx.run(
      `INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [newId('n'), 'u_lee', 'chase', '主管催繳提醒：年底資訊安全宣導測驗', '此項單次作業已超過截止時間，請盡速完成並於系統點選「回報已繳交」。', 't02', now]
    );

    const today = todayDateStr();
    await tx.run(
      `INSERT INTO announcements (id, title, content, category, pinned, link_url, author, date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['a01', '技術部作業平台啟用說明', '即日起請使用個人帳號登入，系統將自動追蹤個人待辦作業，並在到期前自動跳出通知提醒。', '重要', 1, 'https://portal.example.local/guide', '部門行政窗口', today, now]
    );
    await tx.run(
      `INSERT INTO announcements (id, title, content, category, pinned, link_url, author, date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['a02', '部門週會簡報格式更新', '自本週起統一使用新版週報公版，請各組於每週五前完成回報。', '例行', 0, '', '部門主管', today, now]
    );

    const seedLinks = [
      ['l01', '部門共用檔案入口', '共用檔案伺服器（點此複製路徑）', 'folder', '\\\\fileserver\\技術部\\共用資料夾'],
      ['l02', '週報簡報公版', '最新部門公版範本（點此複製路徑）', 'ppt', '\\\\fileserver\\技術部\\公版\\週報簡報公版.pptx'],
      ['l03', '資安宣導教材與 SOP', '部門知識庫文件（點此複製路徑）', 'pdf', '\\\\fileserver\\技術部\\SOP\\資安宣導教材.pdf'],
      ['l04', '差勤與表單系統', '網頁系統（點擊直接開啟）', 'web', 'https://portal.example.local/hr'],
    ];
    for (const l of seedLinks) {
      await tx.run('INSERT INTO links (id, title, subtitle, type, url, created_at) VALUES (?, ?, ?, ?, ?, ?)', [...l, now]);
    }

    const seedViews = [
      ['task', 't01', 'u_admin', now, now, 2],
      ['task', 't01', 'u_wang', now, now, 1],
      ['task', 't01', 'u_chen', now, now, 1],
      ['task', 't01', 'u_wu', now, now, 1],
      ['task', 't02', 'u_admin', now, now, 2],
      ['task', 't02', 'u_wang', now, now, 1],
      ['task', 't02', 'u_chang', now, now, 2],
      ['announcement', 'a01', 'u_admin', now, now, 1],
      ['announcement', 'a01', 'u_wang', now, now, 1],
      ['announcement', 'a01', 'u_wu', now, now, 1],
    ];
    for (const v of seedViews) {
      await tx.run(
        `INSERT INTO item_views (item_type, item_id, user_id, first_viewed_at, last_viewed_at, view_count)
         VALUES (?, ?, ?, ?, ?, ?)`,
        v
      );
    }
  });
}

/**
 * 雙引擎資料庫初始化入口：
 * - 若有設定 databaseUrl（postgres:// 或 postgresql://）→ 自動啟用 PostgreSQL（pgAdmin4 可直接管理）
 * - 否則 → 使用 Node.js 內建 SQLite（零外部相依）
 */
export async function initDatabaseAdapter({
  databaseUrl = process.env.DATABASE_URL || '',
  dbPath,
  adminInitPassword = 'Admin@2026',
  pgSsl = process.env.PGSSL === 'true',
  pgPool = null,
} = {}) {
  const cleanUrl = String(databaseUrl || '').trim();
  if (pgPool || /^postgres(ql)?:\/\//i.test(cleanUrl)) {
    const adapter = await createPostgresAdapter(cleanUrl, { ssl: pgSsl, poolInstance: pgPool });
    await initPostgresSchemaAndSeed(adapter, adminInitPassword);
    return adapter;
  }
  const sqliteDb = initDatabase(dbPath, { adminInitPassword });
  return createSqliteAdapter(sqliteDb);
}

export async function getPortalSettings(db) {
  const rows = await db.all('SELECT key, value FROM settings');
  const obj = { ...DEFAULT_SITE_TEXT, version: '2.5.0' };
  for (const r of rows) obj[r.key] = r.value;
  return obj;
}

export function sanitizeUserPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    groupName: row.group_name,
    teamName: row.team_name || '',
    email: row.email,
    role: row.role,
    permissionLevel: Number(row.permission_level ?? 1),
    active: Boolean(row.active),
    notifyPopup: Boolean(row.notify_popup),
    notifyDesktop: Boolean(row.notify_desktop),
    remindDays: Number(row.remind_days ?? 3),
    createdAt: row.created_at,
  };
}
