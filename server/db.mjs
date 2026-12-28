/**
 * SQLite 資料庫層（使用 Node.js 22 內建 node:sqlite，100% 參數化查詢，零外部相依）
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.mjs';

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

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function nowIsoMinute(offsetHours = 0) {
  const d = new Date(Date.now() + offsetHours * 36e5);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function todayDateStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function sanitizeUrl(url) {
  const cleaned = String(url ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .trim();
  if (!cleaned || cleaned === '#') return '#';
  if (cleaned.startsWith('//')) return null;
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
  if (m) {
    const scheme = m[1].toLowerCase();
    return scheme === 'http' || scheme === 'https' || scheme === 'mailto' || scheme === 'file' ? cleaned : null;
  }
  return cleaned.includes(':') ? null : cleaned;
}

export function initDatabase(dbPath, { adminInitPassword = process.env.ADMIN_INIT_PASSWORD || 'Admin@2026' } = {}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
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
      role TEXT NOT NULL CHECK (role IN ('admin', 'leader', 'member')),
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

function ensureSchemaColumns(db) {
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
    insertSetting.run('subtitle', '技術部 6 Group・30 組｜個人化作業追蹤・自動提醒・公司內網入口');
    insertSetting.run('updatedBy', '技術部行政窗口');
    insertSetting.run('version', '1.8.0');

    const insertUser = db.prepare(`
      INSERT INTO users (id, username, display_name, group_name, team_name, email, role, password_hash, active, notify_popup, notify_desktop, remind_days, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 3, ?)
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
        u.role === 'admin' ? adminPwd : memberDefaultPwd,
        now
      );
    }

    const insertTask = db.prepare(`
      INSERT INTO tasks (id, title, description, task_type, cycle, tracker_level, target_group, target_team, due_date, link_url, track_missing, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const seedTasks = [
      ['t01', '每月工時表核對', '確認加班與請假紀錄無誤後送出', 'routine', '每月', 'dept', 'all', 'all', nowIsoMinute(16), 'https://intranet.example.local/timesheet', 1, 'u_admin'],
      ['t02', '年底資訊安全宣導測驗', '完成公司內網資安宣導測驗並保留完成編號', 'once', '單次', 'both', 'all', 'all', nowIsoMinute(-18), 'https://intranet.example.local/security-quiz', 1, 'u_admin'],
      ['t03', '技術group 1 第1組每週工作週報', '於內網週報區填寫本週進度與下週重點', 'routine', '每週', 'team', '技術group 1', '第1組', nowIsoMinute(42), '', 1, 'u_wang'],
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
    ['t01', 'u_admin', 'confirmed', '已於系統確認', '', now, 'u_admin', now],
    ['t01', 'u_wang', 'confirmed', '第一組工時已核對', '', now, 'u_admin', now],
    ['t01', 'u_chen', 'pending', '已完成核對，請審核', '', now, null, ''],
    ['t01', 'u_wu', 'confirmed', 'OK', '', now, 'u_admin', now],
    ['t02', 'u_admin', 'confirmed', '測驗 100 分', '', now, 'u_admin', now],
    ['t02', 'u_wang', 'confirmed', '完成編號 #A8821', '', now, 'u_admin', now],
    ['t02', 'u_chang', 'rejected', '已補考', '截圖未包含個人工號，請重新確認並回報', now, 'u_admin', now],
    ['t03', 'u_admin', 'confirmed', '', '', now, 'u_admin', now],
    ['t03', 'u_wang', 'confirmed', '', '', now, 'u_admin', now],
    ['t03', 'u_wu', 'pending', '已上傳至週報夾', '', now, null, ''],
    ['t05', 'u_admin', 'confirmed', '', '', now, 'u_admin', now],
    ['t05', 'u_wang', 'confirmed', '', '', now, 'u_admin', now],
    ['t05', 'u_chen', 'confirmed', '', '', now, 'u_admin', now],
    ['t05', 'u_chang', 'confirmed', '', '', now, 'u_admin', now],
    ['t05', 'u_lee', 'confirmed', '', '', now, 'u_admin', now],
    ['t05', 'u_wu', 'confirmed', '', '', now, 'u_admin', now],
  ];
  for (const s of seedSubs) {
    insertSub.run(...s);
  }

  const insertNotif = db.prepare(`
    INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `);
  insertNotif.run(newId('n'), 'u_lee', 'chase', '主管催繳提醒：年底資訊安全宣導測驗', '此項單次作業已超過截止時間，請盡速完成並於系統點選「回報已繳交」。', 't02', now);
  insertNotif.run(newId('n'), 'u_chang', 'rejected', '作業退回重交：年底資訊安全宣導測驗', '退回原因：截圖未包含個人工號，請重新確認並回報。', 't02', now);
  insertNotif.run(newId('n'), 'u_admin', 'review', '待審核通知：2 筆同仁已回報繳交', '陳大華（每月工時表核對）、吳佩珊（每週工作週報）已回報完成，等待管理員核准。', 't01', now);

  const insertNotice = db.prepare(`
    INSERT INTO announcements (id, title, content, category, pinned, author, date, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertNotice.run('a01', 'DT首頁內網線上版啟用說明', '即日起請使用個人內網帳號登入，系統將自動追蹤個人待辦作業，並在到期前自動跳出通知提醒。', '重要', 1, '部門行政窗口', todayDateStr(), now);
  insertNotice.run('a02', '部門週會簡報格式更新', '自本週起統一使用新版週報公版，請各組於每週五前完成回報。', '例行', 0, '部門主管', todayDateStr(), now);

  const insertLink = db.prepare(`
    INSERT INTO links (id, title, subtitle, type, url, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertLink.run('l01', '部門共用檔案入口', '公司內網檔案伺服器', 'folder', '#', now);
  insertLink.run('l02', '週報簡報公版', '最新部門公版範本', 'ppt', '#', now);
  insertLink.run('l03', '資安宣導教材與 SOP', '內網知識庫文件', 'pdf', '#', now);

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
    ['link', 'l01', 'u_admin', now, now, 3],
    ['link', 'l01', 'u_wang', now, now, 1],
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

export function getPortalSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const obj = { ...DEFAULT_SITE_TEXT, version: '1.8.0' };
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
    active: Boolean(row.active),
    notifyPopup: Boolean(row.notify_popup),
    notifyDesktop: Boolean(row.notify_desktop),
    remindDays: Number(row.remind_days ?? 3),
    createdAt: row.created_at,
  };
}
