/**
 * 雙模式資料層 (public/api.js)
 *
 * 【這支檔案在做什麼】
 * - 封裝前端對資料的所有讀寫操作，並自動偵測執行環境切換兩種模式：
 *   1. 內網伺服器模式（mode === 'server'）：呼叫 Node.js + SQLite REST API（HttpOnly Cookie + X-CSRF-Token）。
 *   2. 離線／GitHub Pages 體驗模式（mode === 'demo'）：當使用 file:// 雙擊開啟或無後端時，
 *      自動改用瀏覽器 localStorage（與記憶體備援）完整模擬所有後端功能與權限檢查。
 *
 * 【如何修改】
 * - 若後端 server/routes.mjs 新增 API 或更改資料欄位，請在本檔 PortalApiClient 補上對應方法，
 *   並同時實作「serverFetch 分支」與「下方 Demo 本機模擬分支」，確保三種開啟方式一致。
 * - 若修改了預設體驗資料結構，請同步遞增下方 DEMO_STORAGE_KEY 版本尾碼，避免舊快取衝突。
 * - 修改禁忌：嚴禁使用 import / export 或舊式宣告，且不要寫行內樣式屬性，以免破壞 file:// 與嚴格 CSP。
 */

(() => {
  'use strict';

  const { generateTechDeptRoster } = globalThis.DTPortalRoster;
  const { SCHEMA: SITE_TEXT_SCHEMA, DEFAULT_TEXT: DEFAULT_SITE_TEXT } = globalThis.DTPortalSiteText;

  // 【可修改】離線體驗模式的 localStorage 鍵名（變更資料結構時建議升版）
  const DEMO_STORAGE_KEY = 'dt_portal_online_demo_v2_3';
  const DEMO_SESSION_KEY = 'dt_portal_online_demo_uid_v1';
  // 當瀏覽器於 file:// 模式下限制 storage 讀寫時，自動退回記憶體暫存確保不報錯
  let memoryDemoDb = null;
  let memorySessionUid = null;

  /** 取得目前離線模式登入中的使用者 ID */
  const getSessionUid = () => {
    try {
      return sessionStorage.getItem(DEMO_SESSION_KEY) || memorySessionUid;
    } catch {
      return memorySessionUid;
    }
  };
  /** 寫入或清除目前離線模式登入中的使用者 ID */
  const setSessionUid = (uidVal) => {
    memorySessionUid = uidVal;
    try {
      if (uidVal) sessionStorage.setItem(DEMO_SESSION_KEY, uidVal);
      else sessionStorage.removeItem(DEMO_SESSION_KEY);
    } catch {
      // ignore restricted file:// storage
    }
  };

  const pad2 = (n) => String(n).padStart(2, '0');
  const nowTimestamp = (offsetHours = 0) => {
    const d = new Date(Date.now() + offsetHours * 36e5);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };
  const todayDate = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  };
  /** 網址協議白名單過濾（與後端 server/db.mjs 保持一致，封鎖 javascript: / data: 等危險連結） */
  const sanitizeUrl = (url) => {
    const cleaned = String(url ?? '').replace(/[\u0000-\u001f\u007f]+/g, '').trim();
    if (!cleaned || cleaned === '#') return '#';
    if (cleaned.startsWith('//')) return null;
    if (/^[a-zA-Z]:[\\/]/.test(cleaned)) return cleaned;
    const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
    if (m) return ['http', 'https', 'mailto', 'file'].includes(m[1].toLowerCase()) ? cleaned : null;
    return cleaned.includes(':') ? null : cleaned;
  };

  const uid = (p) => `${p}_${(globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)).replace(/-/g, '').slice(0, 10)}`;

  /**
   * 建立離線／GitHub Pages 體驗模式的初始資料（對應後端 server/db.mjs 的 seedInitialData）
   * 【可修改】若需調整初始範例作業、公告或連結，建議與 server/db.mjs 同步修改。
   */
  function createDemoSeed() {
    const now = nowTimestamp();
    const users = generateTechDeptRoster().map((u) => ({
      ...u,
      permissionLevel: u.permissionLevel ?? 1,
      demoPass: (u.permissionLevel ?? 1) >= 4 ? 'Admin@2026' : 'Member@2026',
      active: true,
      notifyPopup: true,
      notifyDesktop: true,
      remindDays: 3,
      createdAt: now,
    }));
    return {
      settings: {
        ...DEFAULT_SITE_TEXT,
        version: '2.5.0',
      },
      users,
      tasks: [
        {
          id: 't01', title: '每月工時表核對', desc: '確認加班與請假紀錄無誤後送出', taskType: 'routine', cycle: '每月',
          trackerLevel: 'dept', targetGroup: 'all', targetTeam: 'all', dueDate: nowTimestamp(16), linkUrl: 'https://portal.example.local/timesheet', trackMissing: true, createdBy: 'u_admin', createdAt: now, updatedAt: '', updatedBy: '',
          submissions: [
            { userId: 'u_admin', status: 'confirmed', note: '已確認', rejectReason: '', submittedAt: now },
            { userId: 'u_wang', status: 'confirmed', note: '技術group 1 第1組工時已核對', rejectReason: '', submittedAt: now },
            { userId: 'u_chen', status: 'confirmed', note: '已完成核對', rejectReason: '', submittedAt: now },
            { userId: 'u_wu', status: 'confirmed', note: 'OK', rejectReason: '', submittedAt: now },
          ],
        },
        {
          id: 't02', title: '年底資訊安全宣導測驗', desc: '完成部門資安宣導測驗並保留完成編號', taskType: 'once', cycle: '單次',
          trackerLevel: 'both', targetGroup: 'all', targetTeam: 'all', dueDate: nowTimestamp(-18), linkUrl: 'https://portal.example.local/security-quiz', trackMissing: true, createdBy: 'u_admin', createdAt: now, updatedAt: '', updatedBy: '',
          submissions: [
            { userId: 'u_admin', status: 'confirmed', note: '測驗 100 分', rejectReason: '', submittedAt: now },
            { userId: 'u_wang', status: 'confirmed', note: '完成編號 #A8821', rejectReason: '', submittedAt: now },
          ],
        },
        {
          id: 't03', title: '技術group 1 第1組每週工作週報', desc: '於共用週報區填寫本週進度與下週重點', taskType: 'routine', cycle: '每週',
          trackerLevel: 'team', targetGroup: '技術group 1', targetTeam: '第1組', dueDate: nowTimestamp(42), linkUrl: '', trackMissing: true, createdBy: 'u_wang', createdAt: now, updatedAt: '', updatedBy: '',
          submissions: [
            { userId: 'u_chen', status: 'confirmed', note: '已上傳至週報夾', rejectReason: '', submittedAt: now },
          ],
        },
        {
          id: 't04', title: '技術group 2 第1組設備校驗紀錄', desc: '確認技術group 2 第1組測試機台標籤與校驗日期', taskType: 'once', cycle: '單次',
          trackerLevel: 'team', targetGroup: '技術group 2', targetTeam: '第1組', dueDate: nowTimestamp(96), linkUrl: '', trackMissing: true, createdBy: 'u_chang', createdAt: now, updatedAt: '', updatedBy: '',
          submissions: [],
        },
        {
          id: 't05', title: '部門設備盤點表', desc: '核對配發筆電與資產編號', taskType: 'routine', cycle: '每季',
          trackerLevel: 'dept', targetGroup: 'all', targetTeam: 'all', dueDate: nowTimestamp(168), linkUrl: '', trackMissing: false, createdBy: 'u_admin', createdAt: now, updatedAt: '', updatedBy: '',
          submissions: ['u_admin', 'u_wang', 'u_chen', 'u_chang', 'u_lee', 'u_wu'].map((id) => ({
            userId: id, status: 'confirmed', note: '', rejectReason: '', submittedAt: now,
          })),
        },
      ],
      notifications: [
        { id: 'n01', userId: 'u_lee', type: 'chase', title: '主管催繳提醒：年底資訊安全宣導測驗', body: '此項單次作業已超過截止時間，請盡速完成並於系統點選「回報已繳交」。', taskId: 't02', isRead: false, createdAt: now },
      ],
      announcements: [
        { id: 'a01', title: '技術部作業平台啟用說明', content: '即日起請使用個人帳號登入，系統將自動追蹤個人待辦作業，並在到期前自動跳出通知提醒。', category: '重要', pinned: true, linkUrl: 'https://portal.example.local/guide', author: '技術部行政窗口', date: todayDate(), updatedAt: '', updatedBy: '' },
        { id: 'a02', title: '部門週會簡報格式更新', content: '自本週起統一使用新版週報公版，請各 Group 與各組於每週五前完成回報。', category: '例行', pinned: false, linkUrl: '', author: '部門主管', date: todayDate(), updatedAt: '', updatedBy: '' },
      ],
      links: [
        { id: 'l01', title: '部門共用檔案入口', subtitle: '共用檔案伺服器（點此複製路徑）', type: 'folder', url: '\\\\fileserver\\技術部\\共用資料夾', updatedAt: '', updatedBy: '' },
        { id: 'l02', title: '週報簡報公版', subtitle: '最新部門公版範本（點此複製路徑）', type: 'ppt', url: '\\\\fileserver\\技術部\\公版\\週報簡報公版.pptx', updatedAt: '', updatedBy: '' },
        { id: 'l03', title: '資安宣導教材與 SOP', subtitle: '部門知識庫文件（點此複製路徑）', type: 'pdf', url: '\\\\fileserver\\技術部\\SOP\\資安宣導教材.pdf', updatedAt: '', updatedBy: '' },
        { id: 'l04', title: '差勤與表單系統', subtitle: '網頁系統（點擊直接開啟）', type: 'web', url: 'https://portal.example.local/hr', updatedAt: '', updatedBy: '' },
      ],
      views: [
        { itemType: 'task', itemId: 't01', userId: 'u_admin', firstViewedAt: now, lastViewedAt: now, viewCount: 2 },
        { itemType: 'task', itemId: 't01', userId: 'u_wang', firstViewedAt: now, lastViewedAt: now, viewCount: 1 },
        { itemType: 'task', itemId: 't01', userId: 'u_chen', firstViewedAt: now, lastViewedAt: now, viewCount: 1 },
        { itemType: 'task', itemId: 't01', userId: 'u_wu', firstViewedAt: now, lastViewedAt: now, viewCount: 1 },
        { itemType: 'task', itemId: 't02', userId: 'u_admin', firstViewedAt: now, lastViewedAt: now, viewCount: 2 },
        { itemType: 'task', itemId: 't02', userId: 'u_wang', firstViewedAt: now, lastViewedAt: now, viewCount: 1 },
        { itemType: 'task', itemId: 't02', userId: 'u_chang', firstViewedAt: now, lastViewedAt: now, viewCount: 2 },
        { itemType: 'announcement', itemId: 'a01', userId: 'u_admin', firstViewedAt: now, lastViewedAt: now, viewCount: 1 },
        { itemType: 'announcement', itemId: 'a01', userId: 'u_wang', firstViewedAt: now, lastViewedAt: now, viewCount: 1 },
        { itemType: 'announcement', itemId: 'a01', userId: 'u_wu', firstViewedAt: now, lastViewedAt: now, viewCount: 1 },
      ],
    };
  }

  /** 載入離線資料庫（優先 localStorage，讀取失敗則退回 memoryDemoDb 或重建種子資料） */
  function loadDemoDb() {
    try {
      const raw = localStorage.getItem(DEMO_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed.views)) parsed.views = [];
        memoryDemoDb = parsed;
        return parsed;
      }
    } catch {
      if (memoryDemoDb) return memoryDemoDb;
    }
    const seed = createDemoSeed();
    saveDemoDb(seed);
    return seed;
  }

  /** 儲存離線資料庫至記憶體與 localStorage */
  function saveDemoDb(db) {
    memoryDemoDb = db;
    try {
      localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(db));
    } catch {
      // ignore restricted file:// storage
    }
  }

  /** 移除離線使用者物件中的 demoPass 欄位，避免密碼外流至前端畫面狀態 */
  function stripDemoUser(u) {
    const { demoPass, ...pub } = u;
    return pub;
  }

  // 以下三個函式與後端 server/routes.mjs 的權限／可見隔離規則保持 100% 同步
  function isUserInDemoTaskScope(u, t) {
    if (!u || !t) return false;
    if (u.role === 'dept_head') return false;
    if (t.trackerLevel === 'team' && t.createdBy && u.id === t.createdBy) return false;
    const tGroup = t.targetGroup || 'all';
    const tTeam = t.targetTeam || 'all';
    return (tGroup === 'all' || u.groupName === tGroup) && (tTeam === 'all' || u.teamName === tTeam);
  }

  const VALID_DEMO_ROLES = ['dept_head', 'group_leader', 'leader', 'member'];
  const normalizeDemoPerm = (val, fallback = 1) => {
    const n = Number(val);
    return (n === 1 || n === 2 || n === 3 || n === 4) ? n : fallback;
  };
  const isDemoSuperAdmin = (u) => Boolean(u && Number(u.permissionLevel ?? 1) >= 4);
  const isDemoWebAdmin = (u) => Boolean(u && Number(u.permissionLevel ?? 1) >= 3);
  const isDemoManager = (u) => Boolean(u && Number(u.permissionLevel ?? 1) >= 2);

  function isDemoSubordinateOf(manager, targetUser) {
    if (!manager || !targetUser) return false;
    if (targetUser.id === manager.id) return false;
    if (targetUser.role === 'dept_head') return false;
    if (isDemoWebAdmin(manager)) return !isDemoWebAdmin(targetUser);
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

  function canDemoUserViewTask(u, t) {
    if (!u || !t) return false;
    if (t.createdBy === u.id) return true;
    if (u.role === 'dept_head') return true;
    return isUserInDemoTaskScope(u, t);
  }

  /** 組裝離線模式的全站快照（結構與後端 buildBootstrapPayload 完全一致） */
  function buildDemoBootstrap(db, userId) {
    const rawUser = db.users.find((u) => u.id === userId && u.active);
    if (!rawUser) return null;
    const pubUser = stripDemoUser(rawUser);
    const activeMembers = db.users.filter((u) => u.active).map(stripDemoUser);
    const trackableViewUserIds = new Set(activeMembers.filter((m) => m.role !== 'dept_head').map((m) => m.id));
    const myDoneTaskIds = new Set();
    for (const t of db.tasks) {
      const mySub = (t.submissions || []).find((s) => s.userId === rawUser.id);
      if (mySub && (mySub.status === 'confirmed' || mySub.status === 'pending')) {
        myDoneTaskIds.add(t.id);
      }
    }
    const tasks = db.tasks
      .filter((t) => canDemoUserViewTask(pubUser, t))
      .map((t) => {
        const tTeam = t.targetTeam || 'all';
        const safeLink = t.linkUrl ? sanitizeUrl(t.linkUrl) : '';
        return {
          ...t,
          targetTeam: tTeam,
          linkUrl: safeLink && safeLink !== '#' ? safeLink : '',
          applicableUserIds: activeMembers.filter((u) => isUserInDemoTaskScope(u, t)).map((u) => u.id),
        };
      });
    const announcements = (db.announcements || []).map((a) => {
      const safeLink = a.linkUrl ? sanitizeUrl(a.linkUrl) : '';
      return {
        ...a,
        linkUrl: safeLink && safeLink !== '#' ? safeLink : '',
      };
    });
    const visibleTaskIds = new Set(tasks.map((t) => t.id));
    const actionableNotifTypes = new Set(['new_task', 'chase', 'rejected', 'reminder']);
    const payload = {
      mode: 'demo',
      user: pubUser,
      csrfToken: 'demo',
      settings: { ...DEFAULT_SITE_TEXT, ...(db.settings || {}), version: '2.5.0' },
      members: activeMembers,
      tasks,
      notifications: db.notifications.filter(
        (n) => n.userId === rawUser.id && !(n.taskId && actionableNotifTypes.has(n.type) && myDoneTaskIds.has(n.taskId))
      ),
      announcements,
      links: db.links,
      views: (db.views || []).filter(
        (v) =>
          v.itemType !== 'link' &&
          trackableViewUserIds.has(v.userId) &&
          (v.itemType !== 'task' || visibleTaskIds.has(v.itemId))
      ),
    };
    if (isDemoWebAdmin(rawUser)) {
      payload.allUsers = db.users.map(stripDemoUser);
    }
    return payload;
  }

  /**
   * 統一 API 客戶端：app.js 只需呼叫這個類別的方法，無須關心底層是伺服器模式還是離線模式
   */
  class PortalApiClient {
    constructor() {
      this.mode = 'detecting'; // 'server' | 'demo'
      this.apiStyle = 'rest'; // 'rest' | 'php-query'
      this.csrfToken = '';
      this.publicSettings = { ...DEFAULT_SITE_TEXT };
    }

    /** 將標準 /api/... 路徑依目前伺服器型態轉為子目錄友善的相對 URL */
    resolveApiUrl(path) {
      const normalized = path.startsWith('/') ? path : `/${path}`;
      if (this.apiStyle === 'php-query') {
        return `./api/index.php?route=${encodeURIComponent(normalized)}`;
      }
      return `.${normalized}`;
    }

    /** 取得未登入前也能使用的公開網站顯示文字（供登入頁渲染用） */
    getPublicSettings() {
      if (this.mode === 'demo') {
        const db = loadDemoDb();
        return { ...DEFAULT_SITE_TEXT, ...(db.settings || {}) };
      }
      return { ...DEFAULT_SITE_TEXT, ...(this.publicSettings || {}) };
    }

    /** 自動偵測執行模式：file:// 直接進入 demo，否則依序探測 ./api/health 與 ./api/index.php（純 XAMPP 相容） */
    async detectMode() {
      if (globalThis.location?.protocol === 'file:') {
        this.mode = 'demo';
        return 'demo';
      }
      const probes = [
        { style: 'rest', url: './api/health' },
        { style: 'php-query', url: './api/index.php?route=%2Fapi%2Fhealth' },
      ];
      for (const probe of probes) {
        try {
          const res = await fetch(probe.url, { cache: 'no-store' });
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('application/json')) {
            const data = await res.json();
            if (data?.ok && data?.mode === 'server') {
              this.mode = 'server';
              this.apiStyle = probe.style;
              return 'server';
            }
          }
        } catch {
          // try next probe
        }
      }
      this.mode = 'demo';
      return 'demo';
    }

  async serverFetch(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken;
    const res = await fetch(this.resolveApiUrl(path), {
      method,
      headers,
      credentials: 'same-origin',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `請求失敗 (${res.status})`);
    }
    if (data.csrfToken) this.csrfToken = data.csrfToken;
    if (data.bootstrap?.csrfToken) this.csrfToken = data.bootstrap.csrfToken;
    return data;
  }

  async bootstrap() {
    if (this.mode === 'server') {
      try {
        const res = await this.serverFetch('/api/auth/session');
        if (res.settings) this.publicSettings = res.settings;
        if (res.bootstrap?.settings) this.publicSettings = res.bootstrap.settings;
        return res.authenticated ? res.bootstrap : null;
      } catch {
        return null;
      }
    }
    const db = loadDemoDb();
    this.publicSettings = { ...DEFAULT_SITE_TEXT, ...(db.settings || {}) };
    const uidSaved = getSessionUid();
    if (!uidSaved) return null;
    return buildDemoBootstrap(db, uidSaved);
  }

  async login(username, password) {
    if (this.mode === 'server') {
      return await this.serverFetch('/api/auth/login', { method: 'POST', body: { username, password } });
    }
    const db = loadDemoDb();
    const u = db.users.find((x) => x.username.toLowerCase() === String(username).trim().toLowerCase());
    if (!u || !u.active || u.demoPass !== password) {
      throw new Error('帳號或密碼錯誤，或帳號已停用');
    }
    setSessionUid(u.id);
    return buildDemoBootstrap(db, u.id);
  }

  async logout() {
    if (this.mode === 'server') {
      await this.serverFetch('/api/auth/logout', { method: 'POST' });
      this.csrfToken = '';
      return;
    }
    setSessionUid(null);
  }

  resetDemo() {
    memoryDemoDb = null;
    try {
      localStorage.removeItem(DEMO_STORAGE_KEY);
    } catch {
      // ignore
    }
    setSessionUid(null);
  }

  async recordView(itemType, itemId) {
    if (itemType === 'link') return null;
    if (this.mode === 'server') {
      const res = await this.serverFetch('/api/views', { method: 'POST', body: { itemType, itemId } });
      return res.view || null;
    }
    const db = loadDemoDb();
    const meId = getSessionUid();
    const me = db.users.find((u) => u.id === meId && u.active);
    if (!me || me.role === 'dept_head') return null;
    if (itemType === 'task') {
      const task = db.tasks.find((t) => t.id === itemId);
      if (!task || !canDemoUserViewTask(me, task)) throw new Error('權限不足：無法檢視非所屬層級或組別的作業');
    }
    const now = nowTimestamp();
    if (!Array.isArray(db.views)) db.views = [];
    let existing = db.views.find((v) => v.itemType === itemType && v.itemId === itemId && v.userId === meId);
    if (existing) {
      existing.lastViewedAt = now;
      existing.viewCount = Number(existing.viewCount || 1) + 1;
    } else {
      existing = { itemType, itemId, userId: meId, firstViewedAt: now, lastViewedAt: now, viewCount: 1 };
      db.views.unshift(existing);
    }
    saveDemoDb(db);
    return { ...existing };
  }

  async submitTask(taskId, note) {
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/tasks/${encodeURIComponent(taskId)}/submit`, { method: 'POST', body: { note } });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const meId = getSessionUid();
    const me = db.users.find((u) => u.id === meId && u.active);
    const task = db.tasks.find((t) => t.id === taskId);
    if (!me || !task) throw new Error('找不到作業');
    if (!isUserInDemoTaskScope(me, task)) throw new Error('此作業不屬於你的所屬組別或受派對象');
    const now = nowTimestamp();
    task.submissions = task.submissions.filter((s) => s.userId !== me.id);
    task.submissions.push({ userId: me.id, status: 'confirmed', note: String(note || '').trim(), rejectReason: '', submittedAt: now });
    // 個人通知自動消除：回報完成即刪除自己對此作業的未完成提醒通知
    const clearTypes = new Set(['new_task', 'chase', 'rejected', 'reminder']);
    db.notifications = db.notifications.filter(
      (n) => !(n.userId === me.id && n.taskId === taskId && clearTypes.has(n.type))
    );
    if (me.role !== 'dept_head') {
      if (!Array.isArray(db.views)) db.views = [];
      const existingView = db.views.find((v) => v.itemType === 'task' && v.itemId === taskId && v.userId === me.id);
      if (existingView) existingView.lastViewedAt = now;
      else db.views.unshift({ itemType: 'task', itemId: taskId, userId: me.id, firstViewedAt: now, lastViewedAt: now, viewCount: 1 });
    }
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  async reviewSubmission(taskId, userId, action, rejectReason = '') {
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/tasks/${encodeURIComponent(taskId)}/review`, { method: 'POST', body: { userId, action, rejectReason } });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const meId = getSessionUid();
    const me = db.users.find((u) => u.id === meId && u.active);
    const task = db.tasks.find((t) => t.id === taskId);
    const targetUser = db.users.find((u) => u.id === userId);
    if (!me || !task) throw new Error('找不到作業');
    if (!isDemoManager(me)) throw new Error('權限不足：僅限部門長、Group Leader 或 Team Leader 操作');
    if (!canDemoUserViewTask(me, task)) throw new Error('權限不足：無法審核非所屬層級或組別的作業');
    if (!targetUser) throw new Error('找不到該成員');
    if (userId === me.id && !isDemoWebAdmin(me)) {
      throw new Error('不可自行審核自己的作業（球員兼裁判），請由更高層級主管審核');
    }
    if (!isDemoWebAdmin(me) && !isDemoSubordinateOf(me, targetUser)) {
      throw new Error('權限不足：僅可審核自己直屬底下的成員');
    }
    if (!isUserInDemoTaskScope(targetUser, task)) throw new Error('該成員不在此作業的適用範圍內');
    const now = nowTimestamp();
    const prevSub = task.submissions.find((s) => s.userId === userId);
    const prevNote = prevSub?.note || '';
    task.submissions = task.submissions.filter((s) => s.userId !== userId);
    const clearTypes = new Set(['new_task', 'chase', 'rejected', 'reminder']);
    if (action === 'confirm') {
      task.submissions.push({ userId, status: 'confirmed', note: prevNote, rejectReason: '', submittedAt: prevSub?.submittedAt || now });
      db.notifications = db.notifications.filter(
        (n) => !(n.userId === userId && n.taskId === taskId && clearTypes.has(n.type))
      );
      if (userId !== me.id) db.notifications.unshift({ id: uid('n'), userId, type: 'confirmed', title: `作業已核准：${task.title}`, body: `${me.displayName} 已確認你的作業繳交。`, taskId, isRead: false, createdAt: now });
    } else if (action === 'reject') {
      task.submissions.push({ userId, status: 'rejected', note: prevNote, rejectReason: rejectReason || '請重新確認並補交', submittedAt: prevSub?.submittedAt || now });
      db.notifications.unshift({ id: uid('n'), userId, type: 'rejected', title: `作業退回重交：${task.title}`, body: `${me.displayName} 已退回此項作業${rejectReason ? `，原因：${rejectReason}` : ''}。`, taskId, isRead: false, createdAt: now });
    }
    const hasPendingLeft = task.submissions.some((s) => s.status === 'pending');
    db.notifications = db.notifications.filter(
      (n) => !(n.taskId === taskId && n.type === 'review' && (!hasPendingLeft || String(n.body || '').includes(targetUser.displayName)))
    );
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  async sendChase(taskId) {
    if (this.mode === 'server') {
      return await this.serverFetch(`/api/tasks/${encodeURIComponent(taskId)}/chase`, { method: 'POST', body: {} });
    }
    const db = loadDemoDb();
    const meId = getSessionUid();
    const me = db.users.find((u) => u.id === meId && u.active);
    const task = db.tasks.find((t) => t.id === taskId);
    if (!me || !task) throw new Error('找不到作業');
    if (!isDemoManager(me)) throw new Error('權限不足：僅限部門長、Group Leader 或 Team Leader 操作');
    if (!canDemoUserViewTask(me, task)) throw new Error('權限不足：無法催繳非所屬層級或組別的作業');
    const confirmedSet = new Set(task.submissions.filter((s) => s.status === 'confirmed').map((s) => s.userId));
    const targets = db.users.filter(
      (u) => u.active && isUserInDemoTaskScope(u, task) && isDemoSubordinateOf(me, u) && !confirmedSet.has(u.id)
    );
    const now = nowTimestamp();
    for (const u of targets) {
      db.notifications.unshift({ id: uid('n'), userId: u.id, type: 'chase', title: `催繳提醒：${task.title}`, body: `${me.displayName} 提醒你盡速完成「${task.title}」並於系統回報。`, taskId, isRead: false, createdAt: now });
    }
    saveDemoDb(db);
    return { ok: true, notifiedCount: targets.length, bootstrap: buildDemoBootstrap(db, me.id) };
  }

  async createTask(payload) {
    let cleanLink = '';
    if (payload.linkUrl) {
      const safe = sanitizeUrl(payload.linkUrl);
      if (safe === null) throw new Error('作業連結格式不安全或不受支援');
      cleanLink = safe === '#' ? '' : safe;
    }
    if (this.mode === 'server') {
      const res = await this.serverFetch('/api/tasks', { method: 'POST', body: { ...payload, linkUrl: cleanLink } });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const meId = getSessionUid();
    const me = db.users.find((u) => u.id === meId && u.active);
    if (!isDemoManager(me)) throw new Error('權限不足');
    const id = uid('t');
    const now = nowTimestamp();
    const taskType = payload.taskType === 'once' ? 'once' : 'routine';
    const cycle = String(payload.cycle || '').trim() || (taskType === 'once' ? '單次' : '每月');
    const canAssignDept = isDemoWebAdmin(me) || me.role === 'dept_head';
    const trackerLevel = !canAssignDept ? 'team' : (payload.trackerLevel || 'dept');
    const targetGroup = !canAssignDept ? me.groupName : (payload.targetGroup || 'all');
    const targetTeam = canAssignDept
      ? (targetGroup === 'all' ? 'all' : (payload.targetTeam || 'all'))
      : me.role === 'group_leader'
        ? (payload.targetTeam || 'all')
        : (me.teamName || 'all');
    db.tasks.unshift({ ...payload, id, taskType, cycle, trackerLevel, targetGroup, targetTeam, linkUrl: cleanLink, trackMissing: true, createdBy: me.id, createdAt: now, updatedAt: '', updatedBy: '', submissions: [] });
    for (const u of db.users) {
      if (u.active && u.role !== 'dept_head' && u.id !== me.id && (targetGroup === 'all' || u.groupName === targetGroup) && (targetTeam === 'all' || u.teamName === targetTeam)) {
        db.notifications.unshift({ id: uid('n'), userId: u.id, type: 'new_task', title: `新作業指派：${payload.title}`, body: `截止時間：${payload.dueDate || '未定'}。`, taskId: id, isRead: false, createdAt: now });
      }
    }
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  async updateTask(taskId, payload) {
    let cleanLink;
    if (payload.linkUrl !== undefined) {
      if (!String(payload.linkUrl || '').trim()) {
        cleanLink = '';
      } else {
        const safe = sanitizeUrl(payload.linkUrl);
        if (safe === null) throw new Error('作業連結格式不安全或不受支援');
        cleanLink = safe === '#' ? '' : safe;
      }
    }
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
        method: 'PATCH',
        body: cleanLink !== undefined ? { ...payload, linkUrl: cleanLink } : payload,
      });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((u) => u.id === getSessionUid());
    if (!isDemoWebAdmin(me)) throw new Error('僅限網頁管理員（權限 3）編輯已發布內容');
    const t = db.tasks.find((x) => x.id === taskId);
    if (!t) throw new Error('找不到該作業項目');
    t.title = String(payload.title || '').trim() || t.title;
    t.desc = String(payload.desc ?? '');
    t.taskType = payload.taskType === 'once' ? 'once' : 'routine';
    t.cycle = String(payload.cycle || '').trim() || (t.taskType === 'once' ? '單次' : '每月');
    t.trackerLevel = ['dept', 'team', 'both'].includes(payload.trackerLevel) ? payload.trackerLevel : t.trackerLevel;
    t.targetGroup = String(payload.targetGroup || '').trim() || 'all';
    t.targetTeam = t.targetGroup === 'all' ? 'all' : (String(payload.targetTeam || '').trim() || 'all');
    t.dueDate = String(payload.dueDate ?? '');
    if (cleanLink !== undefined) t.linkUrl = cleanLink;
    t.updatedAt = nowTimestamp();
    t.updatedBy = me.displayName;
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  async deleteTask(taskId) {
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((u) => u.id === getSessionUid());
    const t = db.tasks.find((x) => x.id === taskId);
    if (!t) throw new Error('找不到該作業項目');
    if (!isDemoWebAdmin(me) && t.createdBy !== me?.id) throw new Error('權限不足：僅網頁管理員或建立該作業的主管可刪除');
    db.tasks = db.tasks.filter((x) => x.id !== taskId);
    db.views = (db.views || []).filter((v) => !(v.itemType === 'task' && v.itemId === taskId));
    saveDemoDb(db);
    return buildDemoBootstrap(db, getSessionUid());
  }

  async createAnnouncement(payload) {
    let cleanLink = '';
    if (payload.linkUrl) {
      const safe = sanitizeUrl(payload.linkUrl);
      if (safe === null) throw new Error('公告網址格式不安全或不受支援');
      cleanLink = safe === '#' ? '' : safe;
    }
    if (this.mode === 'server') {
      const res = await this.serverFetch('/api/announcements', { method: 'POST', body: { ...payload, linkUrl: cleanLink } });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((u) => u.id === getSessionUid());
    if (!isDemoManager(me)) throw new Error('權限不足');
    db.announcements.unshift({ id: uid('a'), ...payload, linkUrl: cleanLink, author: me?.displayName || '管理員', date: todayDate(), updatedAt: '', updatedBy: '' });
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  async updateAnnouncement(id, payload) {
    let cleanLink;
    if (payload.linkUrl !== undefined) {
      if (!String(payload.linkUrl || '').trim()) {
        cleanLink = '';
      } else {
        const safe = sanitizeUrl(payload.linkUrl);
        if (safe === null) throw new Error('公告網址格式不安全或不受支援');
        cleanLink = safe === '#' ? '' : safe;
      }
    }
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/announcements/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: cleanLink !== undefined ? { ...payload, linkUrl: cleanLink } : payload,
      });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((u) => u.id === getSessionUid());
    if (!isDemoWebAdmin(me)) throw new Error('僅限網頁管理員（權限 3）編輯已發布內容');
    const a = db.announcements.find((x) => x.id === id);
    if (!a) throw new Error('找不到該公告項目');
    a.title = String(payload.title || '').trim() || a.title;
    a.content = String(payload.content ?? '');
    a.category = ['重要', '行政', '例行'].includes(payload.category) ? payload.category : a.category;
    a.pinned = Boolean(payload.pinned);
    if (cleanLink !== undefined) a.linkUrl = cleanLink;
    a.updatedAt = nowTimestamp();
    a.updatedBy = me.displayName;
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  async deleteAnnouncement(id) {
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/announcements/${encodeURIComponent(id)}`, { method: 'DELETE' });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((u) => u.id === getSessionUid());
    if (!isDemoWebAdmin(me)) throw new Error('權限不足：僅限網頁管理員（權限 3）操作');
    const exists = db.announcements.some((a) => a.id === id);
    if (!exists) throw new Error('找不到該公告項目');
    db.announcements = db.announcements.filter((a) => a.id !== id);
    db.views = (db.views || []).filter((v) => !(v.itemType === 'announcement' && v.itemId === id));
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  async createLink(payload) {
    const valid = sanitizeUrl(payload.url || '#');
    if (valid === null) throw new Error('網址格式不安全或不受支援');
    if (this.mode === 'server') {
      const res = await this.serverFetch('/api/links', { method: 'POST', body: { ...payload, url: valid } });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((u) => u.id === getSessionUid());
    if (!isDemoManager(me)) throw new Error('權限不足');
    db.links.push({ id: uid('l'), ...payload, url: valid, updatedAt: '', updatedBy: '' });
    saveDemoDb(db);
    return buildDemoBootstrap(db, getSessionUid());
  }

  async updateLink(id, payload) {
    const valid = sanitizeUrl(payload.url || '#');
    if (valid === null) throw new Error('網址格式不安全或不受支援');
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/links/${encodeURIComponent(id)}`, { method: 'PATCH', body: { ...payload, url: valid } });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((u) => u.id === getSessionUid());
    if (!isDemoWebAdmin(me)) throw new Error('僅限網頁管理員（權限 3）編輯已發布內容');
    const l = db.links.find((x) => x.id === id);
    if (!l) throw new Error('找不到該連結項目');
    l.title = String(payload.title || '').trim() || l.title;
    l.subtitle = String(payload.subtitle ?? '');
    l.type = ['folder', 'ppt', 'xls', 'doc', 'pdf', 'web'].includes(payload.type) ? payload.type : l.type;
    l.url = valid;
    l.updatedAt = nowTimestamp();
    l.updatedBy = me.displayName;
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  async deleteLink(id) {
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/links/${encodeURIComponent(id)}`, { method: 'DELETE' });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((u) => u.id === getSessionUid());
    if (!isDemoWebAdmin(me)) throw new Error('權限不足：僅限網頁管理員（權限 3）操作');
    const exists = db.links.some((l) => l.id === id);
    if (!exists) throw new Error('找不到該連結項目');
    db.links = db.links.filter((l) => l.id !== id);
    db.views = (db.views || []).filter((v) => !(v.itemType === 'link' && v.itemId === id));
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  async createUser(payload) {
    if (this.mode === 'server') {
      const res = await this.serverFetch('/api/users', { method: 'POST', body: payload });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((x) => x.id === getSessionUid() && x.active);
    if (!isDemoWebAdmin(me)) throw new Error('權限不足：僅限網頁管理員（權限 3）操作');
    const username = String(payload.username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{2,40}$/.test(username)) throw new Error('帳號僅允許 2–40 碼英數字及 . _ -');
    if ((payload.password || '').length < 8) throw new Error('密碼長度至少需要 8 個字元');
    if (db.users.some((u) => u.username === username)) throw new Error('此登入帳號已存在');
    const role = VALID_DEMO_ROLES.includes(payload.role) ? payload.role : 'member';
    const permissionLevel = normalizeDemoPerm(payload.permissionLevel, role === 'member' ? 1 : 2);
    if (permissionLevel >= 4 && !isDemoSuperAdmin(me)) {
      throw new Error('權限不足：僅最高權限（權限 4）可建立最高權限成員');
    }
    db.users.push({
      id: uid('u'), username, displayName: payload.displayName, groupName: payload.groupName || '未分組',
      teamName: payload.teamName || '', email: '', role, permissionLevel, demoPass: payload.password, active: true,
      notifyPopup: true, notifyDesktop: true, remindDays: 3, createdAt: nowTimestamp(),
    });
    saveDemoDb(db);
    return buildDemoBootstrap(db, getSessionUid());
  }

  async toggleUserActive(userId, active) {
    return this.updateUser(userId, { active });
  }

  /** 管理員編輯成員資料（姓名、所屬 Group／組別、組織職位、4 級網頁權限、啟用狀態、選填重設密碼） */
  async updateUser(userId, payload) {
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/users/${encodeURIComponent(userId)}`, { method: 'PATCH', body: payload });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((x) => x.id === getSessionUid() && x.active);
    if (!isDemoWebAdmin(me)) throw new Error('權限不足：僅限網頁管理員（權限 3 以上）操作');
    const u = db.users.find((x) => x.id === userId);
    if (!u) throw new Error('找不到該帳號');

    const currentTargetPerm = Number(u.permissionLevel ?? 1);
    const nextRole = VALID_DEMO_ROLES.includes(payload.role) ? payload.role : u.role;
    const nextPerm = payload.permissionLevel !== undefined
      ? normalizeDemoPerm(payload.permissionLevel, currentTargetPerm)
      : currentTargetPerm;
    const nextActive = payload.active !== undefined ? Boolean(payload.active) : u.active;
    if ((currentTargetPerm >= 4 || nextPerm >= 4) && !isDemoSuperAdmin(me)) {
      throw new Error('權限不足：僅最高權限（權限 4）可設定或變更最高權限成員');
    }
    if (currentTargetPerm >= 4 && (nextPerm < 4 || !nextActive)) {
      const otherSupers = db.users.filter((x) => Number(x.permissionLevel ?? 1) >= 4 && x.active && x.id !== userId).length;
      if (otherSupers < 1) throw new Error('系統至少須保留 1 位啟用中的最高權限成員（權限 4）');
    }

    if (payload.displayName !== undefined) {
      const name = String(payload.displayName || '').trim();
      if (!name) throw new Error('請填寫姓名');
      if (name.length > 60) throw new Error('姓名長度不可超過 60 字');
      u.displayName = name;
    }
    if (payload.groupName !== undefined) {
      const grp = String(payload.groupName || '').trim() || '未分組';
      if (grp.length > 40) throw new Error('Group 長度不可超過 40 字');
      u.groupName = grp;
    }
    if (payload.teamName !== undefined) {
      const tm = String(payload.teamName || '').trim();
      if (tm.length > 40) throw new Error('組別長度不可超過 40 字');
      u.teamName = tm;
    }
    if (payload.resetPassword) {
      if (String(payload.resetPassword).length < 8) throw new Error('重設密碼長度至少需要 8 個字元');
      u.demoPass = String(payload.resetPassword);
    }
    u.role = nextRole;
    u.permissionLevel = nextPerm;
    u.active = nextActive;
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  /** 管理員永久刪除成員 */
  async deleteUser(userId) {
    if (this.mode === 'server') {
      const res = await this.serverFetch(`/api/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((x) => x.id === getSessionUid() && x.active);
    if (!isDemoWebAdmin(me)) throw new Error('權限不足：僅限網頁管理員（權限 3 以上）操作');
    if (userId === me.id) throw new Error('不可刪除目前登入中的自己');
    const target = db.users.find((x) => x.id === userId);
    if (!target) throw new Error('找不到該帳號');
    const currentTargetPerm = Number(target.permissionLevel ?? 1);
    if (currentTargetPerm >= 4 && !isDemoSuperAdmin(me)) {
      throw new Error('權限不足：僅最高權限（權限 4）可刪除最高權限成員');
    }
    if (currentTargetPerm >= 4 && target.active) {
      const otherSupers = db.users.filter((x) => Number(x.permissionLevel ?? 1) >= 4 && x.active && x.id !== userId).length;
      if (otherSupers < 1) throw new Error('系統至少須保留 1 位啟用中的最高權限成員（權限 4）');
    }
    db.users = db.users.filter((x) => x.id !== userId);
    for (const t of db.tasks || []) {
      t.submissions = (t.submissions || []).filter((s) => s.userId !== userId);
    }
    db.notifications = (db.notifications || []).filter((n) => n.userId !== userId);
    db.views = (db.views || []).filter((v) => v.userId !== userId);
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }

  /** 管理員批次匯入成員（來自 Excel .xlsx / CSV） */
  async importUsers(users, duplicateMode = 'skip') {
    if (this.mode === 'server') {
      return await this.serverFetch('/api/users/import', {
        method: 'POST',
        body: { users, duplicateMode },
      });
    }
    const db = loadDemoDb();
    const me = db.users.find((x) => x.id === getSessionUid() && x.active);
    if (!isDemoWebAdmin(me)) throw new Error('權限不足：僅限網頁管理員（權限 3 以上）操作');
    if (!Array.isArray(users) || users.length === 0) throw new Error('請提供至少 1 筆成員資料');
    if (users.length > 500) throw new Error('單次匯入上限為 500 筆成員');

    const now = nowTimestamp();
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors = [];

    for (let i = 0; i < users.length; i++) {
      const raw = users[i] || {};
      const rowNum = i + 2;
      const username = String(raw.username ?? '').trim().toLowerCase();
      const displayName = String(raw.displayName ?? '').trim();
      if (!/^[a-z0-9._-]{2,40}$/.test(username)) {
        errors.push(`第 ${rowNum} 列：帳號「${username || '(空白)'}」格式無效`);
        continue;
      }
      if (!displayName || displayName.length > 60) {
        errors.push(`第 ${rowNum} 列（${username}）：姓名為必填且不可超過 60 字`);
        continue;
      }
      const role = VALID_DEMO_ROLES.includes(raw.role) ? raw.role : 'member';
      const defaultPerm = role === 'member' ? 1 : 2;
      const permissionLevel = normalizeDemoPerm(raw.permissionLevel, defaultPerm);
      if (permissionLevel >= 4 && !isDemoSuperAdmin(me)) {
        errors.push(`第 ${rowNum} 列（${username}）：僅最高權限（權限 4）可匯入或設定權限 4 成員`);
        continue;
      }
      const groupName = String(raw.groupName ?? '').trim().slice(0, 40) || (role === 'dept_head' ? '技術部' : '未分組');
      const teamName = role === 'dept_head' || role === 'group_leader' ? '' : String(raw.teamName ?? '').trim().slice(0, 40);
      const email = String(raw.email ?? '').trim().slice(0, 120);
      const existing = db.users.find((x) => x.username.toLowerCase() === username);

      if (existing) {
        if (duplicateMode !== 'update') {
          skipped += 1;
          continue;
        }
        const curPerm = Number(existing.permissionLevel ?? 1);
        if ((curPerm >= 4 || permissionLevel >= 4) && !isDemoSuperAdmin(me)) {
          errors.push(`第 ${rowNum} 列（${username}）：權限不足，無法更新最高權限成員`);
          continue;
        }
        if (curPerm >= 4 && permissionLevel < 4) {
          const otherSupers = db.users.filter((x) => Number(x.permissionLevel ?? 1) >= 4 && x.active && x.id !== existing.id).length;
          if (otherSupers < 1) {
            errors.push(`第 ${rowNum} 列（${username}）：不可降級最後一位最高權限成員`);
            continue;
          }
        }
        const rawPwd = raw.password ? String(raw.password).trim() : '';
        if (rawPwd && rawPwd.length < 8) {
          errors.push(`第 ${rowNum} 列（${username}）：密碼長度至少需要 8 個字元`);
          continue;
        }
        existing.displayName = displayName;
        existing.groupName = groupName;
        existing.teamName = teamName;
        if (email) existing.email = email;
        existing.role = role;
        existing.permissionLevel = permissionLevel;
        if (rawPwd) existing.demoPass = rawPwd;
        updated += 1;
      } else {
        const pwd = raw.password && String(raw.password).trim() ? String(raw.password).trim() : 'Member@2026';
        if (pwd.length < 8) {
          errors.push(`第 ${rowNum} 列（${username}）：密碼長度至少需要 8 個字元`);
          continue;
        }
        db.users.push({
          id: uid('u'),
          username,
          displayName,
          groupName,
          teamName,
          email,
          role,
          permissionLevel,
          demoPass: pwd,
          active: true,
          notifyPopup: true,
          notifyDesktop: true,
          remindDays: 3,
          createdAt: now,
        });
        created += 1;
      }
    }

    saveDemoDb(db);
    return {
      ok: true,
      created,
      updated,
      skipped,
      errors,
      bootstrap: buildDemoBootstrap(db, me.id),
    };
  }

  async markNotificationRead({ notificationId = null, all = false }) {
    if (this.mode === 'server') {
      await this.serverFetch('/api/notifications/read', { method: 'POST', body: all ? { all: true } : { notificationId } });
      return;
    }
    const db = loadDemoDb();
    const meId = getSessionUid();
    for (const n of db.notifications) {
      if (n.userId === meId && (all || n.id === notificationId)) n.isRead = true;
    }
    saveDemoDb(db);
  }

  async updatePreferences(prefs) {
    if (this.mode === 'server') {
      return await this.serverFetch('/api/me/preferences', { method: 'PATCH', body: prefs });
    }
    const db = loadDemoDb();
    const u = db.users.find((x) => x.id === getSessionUid());
    if (u) {
      u.notifyPopup = Boolean(prefs.notifyPopup);
      u.notifyDesktop = Boolean(prefs.notifyDesktop);
      u.remindDays = Math.min(14, Math.max(1, Number(prefs.remindDays) || 3));
      saveDemoDb(db);
    }
    return { ok: true, user: stripDemoUser(u) };
  }

  async changePassword(currentPassword, newPassword) {
    if (this.mode === 'server') {
      return await this.serverFetch('/api/me/password', { method: 'POST', body: { currentPassword, newPassword } });
    }
    if (String(newPassword).length < 8) throw new Error('新密碼長度至少需要 8 個字元');
    const db = loadDemoDb();
    const u = db.users.find((x) => x.id === getSessionUid());
    if (!u || u.demoPass !== currentPassword) throw new Error('目前密碼不正確');
    u.demoPass = newPassword;
    saveDemoDb(db);
    return { ok: true };
  }
  async updateSettings(payload) {
    if (this.mode === 'server') {
      const res = await this.serverFetch('/api/settings', { method: 'PATCH', body: payload });
      if (res.bootstrap?.settings) this.publicSettings = res.bootstrap.settings;
      return res.bootstrap;
    }
    const db = loadDemoDb();
    const me = db.users.find((u) => u.id === getSessionUid());
    if (!isDemoSuperAdmin(me)) throw new Error('權限不足：僅限最高權限（權限 4）編輯網站模板文字');
    if (!db.settings) db.settings = { ...DEFAULT_SITE_TEXT, version: '1.8.1' };
    if (payload && payload.reset === true) {
      db.settings = { ...DEFAULT_SITE_TEXT, version: db.settings.version || '1.8.1' };
    } else {
      // Validate all fields first before mutating db.settings (atomic)
      const pending = {};
      for (const field of SITE_TEXT_SCHEMA) {
        if (payload[field.key] !== undefined) {
          const val = String(payload[field.key] ?? '').trim();
          if (field.required && !val) throw new Error(`請填寫${field.label}`);
          if (val.length > field.max) throw new Error(`${field.label}長度不可超過 ${field.max} 字`);
          pending[field.key] = val;
        }
      }
      Object.assign(db.settings, pending);
    }
    this.publicSettings = { ...DEFAULT_SITE_TEXT, ...db.settings };
    saveDemoDb(db);
    return buildDemoBootstrap(db, me.id);
  }
}

globalThis.DTPortalApi = {
  PortalApiClient,
  sanitizeUrl,
  todayDate,
  nowTimestamp,
};
})();
