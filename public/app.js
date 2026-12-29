/**
 * DT首頁 內網線上版前端應用邏輯 (public/app.js)
 *
 * 【這支檔案在做什麼】
 * - 掌管全站前端狀態（state）、畫面渲染（5 大分頁與 8 個原生 <dialog> 彈窗）、
 *   10 秒詳閱門檻、個人化自動跳出提醒、瀏覽器桌面通知、點擊瀏覽追蹤與管理員文字編輯器。
 *
 * 【檔案區塊導覽】（可用編輯器搜尋 `=====` 快速跳轉）
 * 1. 全域狀態與工具函式（esc 防 XSS、日期解析、急件等級判斷、防連點 withBusyButton）
 * 2. CUSTOMIZABLE SITE DISPLAY TEXT：管理員自訂網站文字（方案 1 表單＋方案 2 點擊即改）
 * 3. PER-ITEM VIEW TRACKING HELPERS：逐項瀏覽紀錄、10 秒詳閱門檻與管理員內容編輯視窗
 * 4. PERSONAL REMINDER ENGINE：到期／退回自動跳出提醒與 Web Notification 桌面通知
 * 5. RENDERING：主畫面與五大分頁（我的作業、團隊總覽、公告、常用連結、審核與管理）渲染
 * 6. AUTH LIFECYCLE：登入／登出切換、背景 5 分鐘輪詢與登出狀態重置
 * 7. EVENT WIRING / VIEW TRACKING / SITE TEXT EVENTS：所有按鈕與表單事件委派綁定
 * 8. STARTUP：開機偵測執行模式（內網伺服器／線上體驗／離線雙擊）並嘗試還原登入狀態
 *
 * 【常見需求怎麼改】
 * - 調整詳閱幾秒後才能回報繳交：改下方 MIN_VIEW_SECONDS（預設 10 秒）。
 * - 調整背景自動同步頻率：搜尋 `5 * 60 * 1000`（預設每 5 分鐘）。
 * - 調整「稍後提醒」延後分鐘數：搜尋 `30 * 60 * 1000`（預設 30 分鐘）。
 * - 調整 24h 急件／72h 即將到期判斷門檻：改下方 getUrgency()。
 * - 修改禁忌：本檔採嚴格 CSP＋經典 IIFE，嚴禁使用 import/export、舊式宣告或行內樣式屬性。
 */
(() => {
  'use strict';
  const { PortalApiClient, sanitizeUrl, todayDate } = globalThis.DTPortalApi;
  const { SCHEMA: SITE_TEXT_SCHEMA, SCHEMA_MAP: SITE_TEXT_MAP, DEFAULT_TEXT: DEFAULT_SITE_TEXT } = globalThis.DTPortalSiteText;

  // 統一透過 PortalApiClient 讀寫資料（自動適配內網 SQLite 或離線 Demo）
  const api = new PortalApiClient();

// 全站前端單一狀態物件（登入後由 bootstrap 填入資料，登出時於 enterLoginView 重置）
const state = {
  bootstrap: null,                // 後端或離線模式回傳的完整快照（user、tasks、members、settings...）
  activeTab: 'my',                // 目前啟用中的分頁鍵值（my / team / notices / links / manage）
  myStatusFilter: 'all',          // 「我的作業」狀態篩選
  myTypeFilter: 'all',            // 「我的作業」類型篩選（routine / once）
  teamLevel: 'all',               // 「部門／團隊總覽」層級篩選
  teamGroup: 'all',               // 「部門／團隊總覽」Group 篩選
  teamSubGroup: 'all',            // 「部門／團隊總覽」組別篩選
  teamSearch: '',                 // 「部門／團隊總覽」關鍵字搜尋
  noticeSearch: '',               // 「部門公告」關鍵字搜尋
  manageViewFilter: 'all',        // 「審核與管理 → 瀏覽紀錄總覽」類型篩選
  adminUserGroup: 'all',          // 「管理員帳號表」Group 篩選
  adminUserTeam: 'all',           // 「管理員帳號表」組別篩選
  adminUserSearch: '',            // 「管理員帳號表」關鍵字搜尋
  auditGroupFilter: 'all',        // 「瀏覽紀錄明細彈窗」Group 篩選
  expandedTaskIds: new Set(),     // 團隊總覽中已展開成員明細的作業 ID
  expandedNoticeIds: new Set(),   // 公告欄中已展開閱讀全文的公告 ID
  submittingTaskId: null,         // 目前正在回報繳交彈窗中的作業 ID
  detailTaskId: null,             // 目前正在作業詳情彈窗中的作業 ID
  detailViewTimer: null,          // 作業詳情 10 秒詳閱倒數計時器 handle
  taskViewSeconds: new Map(),     // 紀錄每位使用者已停留詳閱各作業的累計秒數（key: "uid:taskId"）
  auditContext: null,             // 瀏覽紀錄明細彈窗的當前目標資訊
  editingTarget: null,            // 管理員編輯已發布內容彈窗的目標（{ itemType, itemId }）
  orgViewMode: 'chart',           // 管理員組織名單檢視模式（'chart' 組織圖 | 'table' 表格）
  selectedOrgGroup: '技術group 1', // 組織圖目前聚焦顯示的 Group（'all' 表示全部群組）
  editingUserId: null,            // 管理員「編輯部門成員」彈窗目前編輯中的帳號 ID
  textEditMode: false,            // 是否開啟方案 2「畫面點擊即改文字模式」
  quickEditTextKey: null,         // 快捷文字編輯彈窗目前編輯中的欄位鍵名
  siteTextDirty: false,           // 標記後台文字表單是否正在編輯中（避免 5 分鐘輪詢蓋掉未存輸入）
  pollTimer: null,                // 背景定時同步資料的 setInterval handle
  notifiedDesktopKeys: new Set(), // 本次開啟頁面已推送過桌面通知的去重鍵集合
};

// 【可修改】作業詳情頁必須停留詳閱滿幾秒，才解鎖「回報我已繳交」按鈕（設為 0 可停用倒數）
const MIN_VIEW_SECONDS = 10;

// 常用連結中「資料夾／檔案」類型（點擊僅複製路徑或連結，不另開分頁）
const COPY_ONLY_LINK_TYPES = new Set(['folder', 'ppt', 'xls', 'doc', 'pdf']);

/**
 * 判斷 targetUser 是否為 manager 的直屬底下人員（與後端 server/routes.mjs 四層規則一致）
 * - 不可對自己操作（防球員兼裁判與自我催繳）
 * - admin（部門長）：底下為所有 group_leader / leader / member
 * - group_leader（Group Leader）：底下為同 Group 的 leader / member
 * - leader（Team Leader）：底下僅限同 Group 且同組別的 member
 */
const isSubordinateOf = (manager, targetUser) => {
  if (!manager || !targetUser || targetUser.id === manager.id) return false;
  if (manager.role === 'admin') return targetUser.role !== 'admin';
  if (manager.role === 'group_leader') {
    if (targetUser.role !== 'leader' && targetUser.role !== 'member') return false;
    return targetUser.groupName === manager.groupName;
  }
  if (manager.role !== 'leader') return false;
  if (targetUser.role !== 'member') return false;
  if (targetUser.groupName !== manager.groupName) return false;
  if (manager.teamName && targetUser.teamName !== manager.teamName) return false;
  return true;
};

/** 複製純文字至剪貼簿（支援 HTTPS Clipboard API 與內網 HTTP / file:// 降級備援） */
async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to textarea fallback
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.className = 'sr-copy-helper';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

/** 當 Group 下拉選單切回「全部」時，自動重置並停用次層「組別」下拉選單 */
const syncTeamSelectWithGroup = (groupSel, teamSel) => {
  if (!groupSel || !teamSel) return;
  const isAll = groupSel.value === 'all';
  if (isAll) teamSel.value = 'all';
  teamSel.disabled = isAll;
};

/** 組合人員所屬單位顯示文字（例：技術group 1 / 第1組） */
const orgLabel = (u) => (u?.teamName ? `${u.groupName} / ${u.teamName}` : u?.groupName || '未分組');
/** 組合任務適用對象顯示文字 */
const scopeLabel = (t) =>
  !t || t.targetGroup === 'all'
    ? '全體技術部'
    : t.targetTeam && t.targetTeam !== 'all'
      ? `${t.targetGroup} / ${t.targetTeam}`
      : t.targetGroup;

/** HTML 特殊字元跳脫工具（所有動態插入 innerHTML 的文字都必須經過此函式以防 XSS） */
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** 解析 "YYYY-MM-DD HH:mm" 或 "YYYY-MM-DDTHH:mm" 截止時間為本地 Date 物件 */
const parseDue = (dueStr) => {
  if (!dueStr) return null;
  const cleaned = String(dueStr).trim().replace(/\//g, '-').replace(/\s+/, 'T');
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:T(\d{1,2}):(\d{1,2}))?/.exec(cleaned);
  if (!m) return null;
  const dt = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 23, m[5] ? +m[5] : 59, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
};

const fromDatetimeLocal = (val) => {
  const dt = parseDue(val);
  if (!dt) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())} ${p(dt.getHours())}:${p(dt.getMinutes())}`;
};

const toDatetimeLocal = (val) => {
  const dt = parseDue(val);
  if (!dt) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}`;
};

/** 產生「已編輯於 YYYY-MM-DD HH:mm（編輯者）」標記 HTML */
const editedBadge = (item) => {
  if (!item?.updatedAt) return '';
  const by = item.updatedBy ? `（${item.updatedBy}）` : '';
  return `<span class="edited-note" title="編輯者：${esc(item.updatedBy || '管理員')}">已編輯於 ${esc(item.updatedAt)}${esc(by)}</span>`;
};

/**
 * 【可修改】計算作業緊急程度與排序權重（rank 越小越靠前）
 * - diffHours < 0：已逾期（紅）
 * - <= 24 小時：24h 急件（橘）
 * - <= 72 小時：3 天內到期（青）
 */
const getUrgency = (dueDate, isCompleted) => {
  if (isCompleted) return { key: 'done', label: '已完成確認', cls: 'green', rank: 99, diffHours: 9999 };
  const dt = parseDue(dueDate);
  if (!dt) return { key: 'normal', label: '進行中', cls: 'teal', rank: 4, diffHours: 999 };
  const diffHours = (dt.getTime() - Date.now()) / 36e5;
  if (diffHours < 0) {
    const overDays = Math.floor(Math.abs(diffHours) / 24);
    const overHrs = Math.max(1, Math.ceil(Math.abs(diffHours)));
    return { key: 'overdue', label: overDays >= 1 ? `已逾期 ${overDays} 天` : `已逾期 ${overHrs} 小時`, cls: 'red', rank: 1, diffHours };
  }
  if (diffHours <= 24) return { key: 'soon24', label: `剩餘 ${Math.max(1, Math.ceil(diffHours))} 小時（急件）`, cls: 'amber', rank: 2, diffHours };
  if (diffHours <= 72) return { key: 'soon72', label: `剩餘 ${Math.ceil(diffHours / 24)} 天內到期`, cls: 'teal', rank: 3, diffHours };
  return { key: 'normal', label: `剩餘 ${Math.ceil(diffHours / 24)} 天`, cls: 'teal', rank: 4, diffHours };
};

/** 在畫面右下角顯示短暫操作回饋提示（2.8 秒後自動消失） */
const showToast = (msg) => {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2800);
};

/** 防連點輔助函式：非同步送出期間自動停用按鈕並切換文字，完成後自動還原 */
async function withBusyButton(btn, busyLabel, fn) {
  if (!btn) return fn();
  if (btn.disabled) return;
  const originalText = btn.textContent;
  btn.disabled = true;
  if (busyLabel) btn.textContent = busyLabel;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

const roleLabel = (role) =>
  role === 'admin'
    ? '部門長'
    : role === 'group_leader'
      ? 'Group Leader'
      : role === 'leader'
        ? 'Team Leader'
        : 'Member';
const itemTypeLabel = (type) => (type === 'task' ? '作業' : type === 'announcement' ? '公告' : '常用連結');
const levelBadge = (lv) =>
  lv === 'dept' ? '<span class="tag tag-dept">部門主管</span>' : lv === 'team' ? '<span class="tag tag-team">團隊主管</span>' : '<span class="tag tag-both">部門＋團隊</span>';
const typeBadge = (t) =>
  t.taskType === 'once' ? '<span class="tag tag-once">單次作業</span>' : `<span class="tag tag-routine">例行・${esc(t.cycle || '例行')}</span>`;

/** 點擊原生 <dialog> 外部半透明遮罩時自動關閉彈窗 */
const wireBackdrop = (dlg) => {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
};

// 取得全站 10 個原生 <dialog> 彈窗參考並統一綁定點遮罩關閉
const autoReminderDialog = document.getElementById('autoReminderDialog');
const submitTaskDialog = document.getElementById('submitTaskDialog');
const notifDialog = document.getElementById('notifDialog');
const settingsDialog = document.getElementById('settingsDialog');
const taskDetailDialog = document.getElementById('taskDetailDialog');
const viewAuditDialog = document.getElementById('viewAuditDialog');
const editContentDialog = document.getElementById('editContentDialog');
const quickTextEditDialog = document.getElementById('quickTextEditDialog');
const editUserDialog = document.getElementById('editUserDialog');
const createUserDialog = document.getElementById('createUserDialog');
const allDialogs = [
  autoReminderDialog,
  submitTaskDialog,
  notifDialog,
  settingsDialog,
  taskDetailDialog,
  viewAuditDialog,
  editContentDialog,
  quickTextEditDialog,
  editUserDialog,
  createUserDialog,
];
for (const d of allDialogs) {
  wireBackdrop(d);
}

/** 開啟「編輯部門成員」彈窗（由組織圖節點或表格編輯鈕觸發，僅部門長／管理員可用） */
function openEditUserModal(userId) {
  if (!state.bootstrap || state.bootstrap.user?.role !== 'admin') return;
  const u = (state.bootstrap.allUsers || []).find((x) => x.id === userId);
  if (!u) return;
  state.editingUserId = u.id;
  document.getElementById('editUserTitle').textContent = `編輯部門成員：${u.displayName}`;
  document.getElementById('editUserAccountHint').textContent = `登入帳號：${u.username}（建立於 ${u.createdAt || '-'}）`;
  document.getElementById('euDisplayName').value = u.displayName || '';
  document.getElementById('euGroupName').value = u.groupName || '';
  document.getElementById('euTeamName').value = u.teamName || '';
  document.getElementById('euRole').value = u.role || 'member';
  document.getElementById('euActive').value = u.active ? '1' : '0';
  document.getElementById('euResetPassword').value = '';
  editUserDialog.showModal();
  document.getElementById('euDisplayName').focus();
}

/** 開啟「快速新增成員／組織節點」彈窗（支援預填 Group、Team、層級，保留彈性新增任意 Group／Team／Member） */
function openCreateUserModal({
  groupName = '',
  teamName = '',
  role = 'member',
  title = '新增部門成員',
  hint = '填寫新成員資料後將立即顯示於組織圖對應位置；可自由輸入全新 Group 或組別名稱。',
  focusField = 'uNewUsername',
} = {}) {
  if (!state.bootstrap || state.bootstrap.user?.role !== 'admin') return;
  document.getElementById('createUserTitle').textContent = title;
  document.getElementById('createUserHint').textContent = hint;
  document.getElementById('uNewUsername').value = '';
  document.getElementById('uNewName').value = '';
  document.getElementById('uNewRole').value = role;
  document.getElementById('uNewGroup').value = groupName;
  document.getElementById('uNewTeam').value = teamName;
  document.getElementById('uNewPassword').value = '';
  createUserDialog.showModal();
  const focusEl = document.getElementById(focusField) || document.getElementById('uNewUsername');
  focusEl.focus();
}

/* ===== CUSTOMIZABLE SITE DISPLAY TEXT (PLAN 1 + PLAN 2) ===== */
/** 合併系統預設文字與目前設定，確保任何缺漏欄位都有安全的預設值 */
function getEffectiveSiteText(settings = null) {
  const src = settings || state.bootstrap?.settings || api.getPublicSettings() || {};
  return { ...DEFAULT_SITE_TEXT, ...src };
}

/** 將最新自訂文字套用到頁面上所有帶 data-site-text 屬性的元素 */
function applySiteText(settings = null) {
  const txt = getEffectiveSiteText(settings);
  document.querySelectorAll('[data-site-text]').forEach((el) => {
    const key = el.dataset.siteText;
    if (key && txt[key] !== undefined) {
      el.textContent = txt[key];
    }
  });
}

function setTextEditMode(enabled) {
  const isAdmin = state.bootstrap?.user?.role === 'admin';
  const next = Boolean(enabled && isAdmin);
  state.textEditMode = next;
  document.body.classList.toggle('text-edit-mode', next);
  document.getElementById('textEditBanner').classList.toggle('hidden', !next);
  const btn = document.getElementById('btnToggleTextEdit');
  if (btn) {
    btn.classList.toggle('btn-text-edit-active', next);
    btn.textContent = next ? '退出編輯文字' : '編輯文字';
  }
  document.querySelectorAll('[data-site-text]').forEach((el) => {
    const field = SITE_TEXT_MAP[el.dataset.siteText];
    if (next && field) {
      el.setAttribute('title', `點擊編輯：${field.label}`);
    } else {
      el.removeAttribute('title');
    }
  });
}

function openQuickTextEditModal(key) {
  if (!state.bootstrap || state.bootstrap.user?.role !== 'admin') return;
  const field = SITE_TEXT_MAP[key];
  if (!field) return;
  const txt = getEffectiveSiteText();
  state.quickEditTextKey = key;
  document.getElementById('quickTextEditTitle').textContent = `編輯文字：${field.label}`;
  document.getElementById('quickTextEditHint').textContent = `分類：${field.group}（最多 ${field.max} 字${field.required ? '，必填' : ''}）`;
  document.getElementById('quickTextLabel').textContent = field.label;
  const input = document.getElementById('quickTextInput');
  input.maxLength = field.max;
  input.required = Boolean(field.required);
  input.value = txt[key] ?? '';
  document.getElementById('quickTextDefaultPreview').textContent = `預設文字：${field.defaultValue}`;
  quickTextEditDialog.showModal();
  input.focus();
  input.select();
}

function renderAdminSiteTextForm(settings) {
  const container = document.getElementById('siteTextFormBody');
  if (!container) return;
  const txt = getEffectiveSiteText(settings);
  const grouped = new Map();
  for (const f of SITE_TEXT_SCHEMA) {
    if (!grouped.has(f.group)) grouped.set(f.group, []);
    grouped.get(f.group).push(f);
  }
  container.innerHTML = [...grouped.entries()]
    .map(
      ([groupName, fields]) =>
        `<div class="site-text-group">` +
          `<div class="site-text-group-title">${esc(groupName)}</div>` +
          `<div class="site-text-grid">` +
            fields
              .map(
                (f) =>
                  `<div class="field">` +
                    `<label for="st_${esc(f.key)}">${esc(f.label)}${f.required ? ' *' : ''} <span class="text-xs muted mono">(${f.max}字)</span></label>` +
                    `<input id="st_${esc(f.key)}" data-site-text-input="${esc(f.key)}" type="text" maxlength="${f.max}" value="${esc(txt[f.key] ?? '')}" ${f.required ? 'required' : ''}>` +
                  `</div>`
              )
              .join('') +
          `</div>` +
        `</div>`
    )
    .join('');
}

/* ===== PER-ITEM VIEW TRACKING HELPERS ===== */
function getItemViewSummary(itemType, itemId, targetMembers = null) {
  const members = targetMembers || state.bootstrap?.members || [];
  const views = (state.bootstrap?.views || []).filter((v) => v.itemType === itemType && v.itemId === itemId);
  const viewByUser = new Map(views.map((v) => [v.userId, v]));
  const viewed = [];
  const unviewed = [];
  for (const m of members) {
    const v = viewByUser.get(m.id);
    if (v) viewed.push({ member: m, view: v });
    else unviewed.push(m);
  }
  viewed.sort((a, b) => String(b.view.lastViewedAt).localeCompare(String(a.view.lastViewedAt)));
  const myView = state.bootstrap?.user ? viewByUser.get(state.bootstrap.user.id) || null : null;
  return { viewed, unviewed, total: members.length, myView };
}

function upsertLocalView(view) {
  if (!view || !state.bootstrap) return;
  if (!Array.isArray(state.bootstrap.views)) state.bootstrap.views = [];
  const idx = state.bootstrap.views.findIndex(
    (v) => v.itemType === view.itemType && v.itemId === view.itemId && v.userId === view.userId
  );
  if (idx >= 0) state.bootstrap.views[idx] = view;
  else state.bootstrap.views.unshift(view);
}

async function trackItemView(itemType, itemId, { silent = false } = {}) {
  try {
    const view = await api.recordView(itemType, itemId);
    if (view) {
      upsertLocalView(view);
      renderApp();
      if (!silent && view.viewCount === 1) {
        showToast('已記錄你的瀏覽紀錄');
      }
    }
    return view;
  } catch {
    return null;
  }
}

function renderViewAuditBody() {
  const ctx = state.auditContext;
  if (!ctx) return;
  const groupFilter = state.auditGroupFilter || 'all';
  const filteredTargets =
    groupFilter === 'all' ? ctx.allTargetMembers : ctx.allTargetMembers.filter((m) => m.groupName === groupFilter);
  const summary = getItemViewSummary(ctx.itemType, ctx.itemId, filteredTargets);
  ctx.summary = summary;
  const pct = summary.total ? Math.round((summary.viewed.length / summary.total) * 100) : 100;

  document.getElementById('btnCopyUnviewed').classList.toggle('hidden', summary.unviewed.length === 0);

  const MAX_CHIPS = 60;
  const unviewedShown = summary.unviewed.slice(0, MAX_CHIPS);
  const unviewedRest = summary.unviewed.length - unviewedShown.length;

  document.getElementById('viewAuditBody').innerHTML =
    `<div class="mb-10">` +
      `<div class="fw-bold">${esc(ctx.title)}</div>` +
      `<div class="text-sm muted mt-4">已瀏覽 <strong class="mono">${summary.viewed.length}/${summary.total}</strong> 人（覆蓋率 <strong class="mono">${pct}%</strong>）</div>` +
      `<div class="personal-bar-wrap"><progress class="prog-bar ${pct === 100 ? 'done' : pct >= 50 ? '' : 'warn'}" max="100" value="${pct}"></progress></div>` +
    `</div>` +
    `<div class="view-audit-section">` +
      `<div class="text-sm fw-bold text-red">尚未瀏覽（${summary.unviewed.length} 人）</div>` +
      (summary.unviewed.length
        ? `<div class="chip-wrap">${unviewedShown.map((m) => `<span class="chip missing">${esc(m.displayName)} <span class="text-xs muted">${esc(orgLabel(m))}</span></span>`).join('')}</div>` +
          (unviewedRest > 0
            ? `<div class="text-xs muted mt-6">…另有 ${unviewedRest} 人未展開，請使用上方「依 Group 篩選」檢視特定 Group，或點下方「複製未瀏覽名單」。</div>`
            : '')
        : '<div class="text-sm text-green mt-4">太棒了，所有適用成員均已點擊瀏覽過此項目！</div>') +
    `</div>` +
    `<div class="view-audit-section">` +
      `<div class="text-sm fw-bold text-green">已點擊瀏覽（${summary.viewed.length} 人）</div>` +
      (summary.viewed.length
        ? `<div class="view-log-list">${summary.viewed
            .map(
              ({ member: m, view: v }) =>
                `<div class="view-log-row">` +
                  `<div><strong>${esc(m.displayName)}</strong> <span class="text-xs muted">${esc(orgLabel(m))}</span></div>` +
                  `<div class="text-xs muted mono">最近 ${esc(v.lastViewedAt)} · 共 ${v.viewCount} 次${v.viewCount > 1 ? `（首次 ${esc(v.firstViewedAt)}）` : ''}</div>` +
                `</div>`
            )
            .join('')}</div>`
        : '<div class="text-sm muted mt-4">目前尚無人點擊瀏覽紀錄。</div>') +
    `</div>`;
}

function openViewAuditModal(itemType, itemId) {
  if (!state.bootstrap) return;
  const { members, tasks, announcements, links } = state.bootstrap;
  let title = '';
  let targetMembers = members;

  if (itemType === 'task') {
    const t = tasks.find((x) => x.id === itemId);
    if (!t) return;
    title = t.title;
    const appSet = new Set(t.applicableUserIds);
    targetMembers = members.filter((m) => appSet.has(m.id));
  } else if (itemType === 'announcement') {
    const a = announcements.find((x) => x.id === itemId);
    if (!a) return;
    title = a.title;
  } else if (itemType === 'link') {
    const l = links.find((x) => x.id === itemId);
    if (!l) return;
    title = l.title;
  } else {
    return;
  }

  state.auditGroupFilter = 'all';
  const groupSel = document.getElementById('viewAuditGroupFilter');
  const groups = [...new Set(targetMembers.map((m) => m.groupName).filter(Boolean))];
  groupSel.innerHTML = '<option value="all">全部 Group</option>' + groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
  groupSel.value = 'all';

  state.auditContext = { itemType, itemId, title, allTargetMembers: targetMembers, summary: null };
  document.getElementById('viewAuditTitle').textContent = `瀏覽紀錄明細（${itemTypeLabel(itemType)}）`;
  renderViewAuditBody();
  viewAuditDialog.showModal();
}

function stopTaskDetailTimer() {
  if (state.detailViewTimer) {
    clearInterval(state.detailViewTimer);
    state.detailViewTimer = null;
  }
}

function getTaskViewKey(taskId) {
  const uid = state.bootstrap?.user?.id || 'anon';
  return `${uid}:${taskId}`;
}

function getTaskViewedSeconds(taskId) {
  return state.taskViewSeconds.get(getTaskViewKey(taskId)) || 0;
}

function updateTaskDetailReadGate(taskId, myStatus) {
  const submitBtn = document.getElementById('btnTaskDetailSubmit');
  const gateEl = document.getElementById('taskDetailReadGate');
  const sec = getTaskViewedSeconds(taskId);
  const remain = Math.max(0, MIN_VIEW_SECONDS - sec);
  const readyLabel = myStatus === 'pending' ? '更新備註' : myStatus === 'rejected' ? '重新回報繳交' : '回報我已繳交';

  const txt = getEffectiveSiteText();
  const readPrefix = txt.readGatePrefix || DEFAULT_SITE_TEXT.readGatePrefix;

  if (remain > 0) {
    submitBtn.disabled = true;
    submitBtn.textContent = `請詳閱作業（${remain} 秒後可回報）`;
    if (gateEl) {
      gateEl.className = 'read-gate-note';
      gateEl.textContent = `${readPrefix}（剩餘 ${remain} 秒）。`;
    }
  } else {
    submitBtn.disabled = false;
    submitBtn.textContent = readyLabel;
    if (gateEl) {
      gateEl.className = 'read-gate-note ready';
      gateEl.textContent = `✓ 已完成 ${MIN_VIEW_SECONDS} 秒詳閱，現在可以點下方按鈕回報繳交。`;
    }
  }
}

async function openTaskDetailModal(taskId) {
  if (!state.bootstrap) return;
  const task = state.bootstrap.tasks.find((t) => t.id === taskId);
  if (!task) return;
  stopTaskDetailTimer();
  state.detailTaskId = taskId;

  await trackItemView('task', taskId, { silent: true });

  const mySub = task.submissions.find((s) => s.userId === state.bootstrap.user.id) || null;
  const myStatus = mySub ? mySub.status : 'missing';
  const urg = getUrgency(task.dueDate, myStatus === 'confirmed');
  const appSet = new Set(task.applicableUserIds);
  const targetMembers = state.bootstrap.members.filter((m) => appSet.has(m.id));
  const viewSum = getItemViewSummary('task', taskId, targetMembers);
  const safeTaskLink = task.linkUrl ? sanitizeUrl(task.linkUrl) : '';
  const canSubmit = appSet.has(state.bootstrap.user.id) && myStatus !== 'confirmed';

  document.getElementById('taskDetailTitle').textContent = task.title;
  document.getElementById('taskDetailBody').innerHTML =
    `<div class="flex-row-sm mb-8">${typeBadge(task)}${levelBadge(task.trackerLevel)}<span class="tag tag-green">已記錄瀏覽（共 ${viewSum.myView?.viewCount || 1} 次）</span>${editedBadge(task)}</div>` +
    `<div class="text-sm mb-8"><strong>說明：</strong>${esc(task.desc || '無額外說明')}</div>` +
    (safeTaskLink && safeTaskLink !== '#'
      ? `<div class="task-link-callout">` +
          `<div class="text-xs muted mono">作業連結：${esc(safeTaskLink)}</div>` +
          `<a class="btn btn-sm btn-primary" href="${esc(safeTaskLink)}" target="_blank" rel="noopener noreferrer">前往作業連結 ↗</a>` +
        `</div>`
      : '') +
    `<div class="text-sm mb-8"><strong>適用對象：</strong>${esc(scopeLabel(task))}</div>` +
    `<div class="text-sm mb-8"><strong>截止時間：</strong><span class="mono">${esc(task.dueDate || '未定')}</span>（<span class="fw-bold ${urg.cls === 'red' ? 'text-red' : urg.cls === 'amber' ? 'text-amber' : ''}">${esc(urg.label)}</span>）</div>` +
    `<div class="text-sm muted">目前全組瀏覽進度：<strong class="mono">${viewSum.viewed.length}/${viewSum.total}</strong> 人已點閱。</div>` +
    (myStatus === 'rejected' && mySub?.rejectReason
      ? `<div class="reject-callout">退回原因：${esc(mySub.rejectReason)}</div>`
      : '') +
    (canSubmit ? '<div class="read-gate-note" id="taskDetailReadGate"></div>' : '');

  const submitBtn = document.getElementById('btnTaskDetailSubmit');
  submitBtn.classList.toggle('hidden', !canSubmit);

  if (!taskDetailDialog.open) taskDetailDialog.showModal();

  if (canSubmit) {
    updateTaskDetailReadGate(taskId, myStatus);
    if (getTaskViewedSeconds(taskId) < MIN_VIEW_SECONDS) {
      const key = getTaskViewKey(taskId);
      state.detailViewTimer = setInterval(() => {
        if (!taskDetailDialog.open || state.detailTaskId !== taskId) {
          stopTaskDetailTimer();
          return;
        }
        const nextSec = (state.taskViewSeconds.get(key) || 0) + 1;
        state.taskViewSeconds.set(key, nextSec);
        updateTaskDetailReadGate(taskId, myStatus);
        if (nextSec >= MIN_VIEW_SECONDS) {
          stopTaskDetailTimer();
        }
      }, 1000);
    }
  }
}

function openEditContentModal(itemType, itemId) {
  if (!state.bootstrap || state.bootstrap.user?.role !== 'admin') {
    showToast('僅限系統管理員編輯已發布內容');
    return;
  }

  const { members, tasks, announcements, links } = state.bootstrap;
  const taskBox = document.getElementById('editTaskFields');
  const noticeBox = document.getElementById('editNoticeFields');
  const linkBox = document.getElementById('editLinkFields');
  const metaEl = document.getElementById('editContentMeta');
  taskBox.classList.add('hidden');
  noticeBox.classList.add('hidden');
  linkBox.classList.add('hidden');

  let item = null;
  if (itemType === 'task') {
    item = tasks.find((x) => x.id === itemId);
    if (!item) return;
    document.getElementById('editContentTitle').textContent = '編輯已發布作業';
    const groups = [...new Set(members.map((m) => m.groupName).filter(Boolean))];
    if (item.targetGroup && item.targetGroup !== 'all' && !groups.includes(item.targetGroup)) {
      groups.push(item.targetGroup);
    }
    const teams = [...new Set(members.map((m) => m.teamName).filter(Boolean))];
    if (item.targetTeam && item.targetTeam !== 'all' && !teams.includes(item.targetTeam)) {
      teams.push(item.targetTeam);
    }
    const gSel = document.getElementById('eTaskGroup');
    gSel.innerHTML = `<option value="all">全體技術部</option>${groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}`;
    const tSel = document.getElementById('eTaskTeam');
    tSel.innerHTML = `<option value="all">全部組別</option>${teams.map((tm) => `<option value="${esc(tm)}">${esc(tm)}</option>`).join('')}`;
    document.getElementById('eTaskTitle').value = item.title || '';
    document.getElementById('eTaskType').value = item.taskType === 'once' ? 'once' : 'routine';
    document.getElementById('eTaskCycle').value = item.cycle || '';
    document.getElementById('eTaskLevel').value = item.trackerLevel || 'dept';
    gSel.value = item.targetGroup || 'all';
    tSel.value = item.targetTeam || 'all';
    syncTeamSelectWithGroup(gSel, tSel);
    document.getElementById('eTaskDue').value = toDatetimeLocal(item.dueDate);
    document.getElementById('eTaskDesc').value = item.desc || '';
    document.getElementById('eTaskLinkUrl').value = item.linkUrl || '';
    taskBox.classList.remove('hidden');
  } else if (itemType === 'announcement') {
    item = announcements.find((x) => x.id === itemId);
    if (!item) return;
    document.getElementById('editContentTitle').textContent = '編輯已發布公告';
    document.getElementById('eNoticeTitle').value = item.title || '';
    document.getElementById('eNoticeCategory').value = ['重要', '行政', '例行'].includes(item.category) ? item.category : '重要';
    document.getElementById('eNoticePinned').checked = Boolean(item.pinned);
    document.getElementById('eNoticeContent').value = item.content || '';
    noticeBox.classList.remove('hidden');
  } else if (itemType === 'link') {
    item = links.find((x) => x.id === itemId);
    if (!item) return;
    document.getElementById('editContentTitle').textContent = '編輯常用連結';
    document.getElementById('eLinkTitle').value = item.title || '';
    document.getElementById('eLinkSub').value = item.subtitle || '';
    document.getElementById('eLinkType').value = item.type || 'web';
    document.getElementById('eLinkUrl').value = item.url || '#';
    linkBox.classList.remove('hidden');
  } else {
    return;
  }

  state.editingTarget = { itemType, itemId };
  if (item.updatedAt) {
    metaEl.textContent = `上次編輯：${item.updatedAt}${item.updatedBy ? `（${item.updatedBy}）` : ''}`;
    metaEl.classList.remove('hidden');
  } else {
    metaEl.textContent = '';
    metaEl.classList.add('hidden');
  }

  editContentDialog.showModal();
}

/* ===== PERSONAL REMINDER ENGINE (Auto Pop-up + Web Notification API) ===== */
function getMyTasksDetailed() {
  const { user, tasks } = state.bootstrap;
  const out = [];
  for (const t of tasks) {
    if (!t.applicableUserIds.includes(user.id)) continue;
    const mySub = t.submissions.find((s) => s.userId === user.id) || null;
    const myStatus = mySub ? mySub.status : 'missing'; // missing | pending | rejected | confirmed
    const urg = getUrgency(t.dueDate, myStatus === 'confirmed');
    out.push({ task: t, mySub, myStatus, urg });
  }
  out.sort((a, b) => {
    const aRej = a.myStatus === 'rejected' ? 0 : 1;
    const bRej = b.myStatus === 'rejected' ? 0 : 1;
    if (aRej !== bRej) return aRej - bRej;
    if (a.urg.rank !== b.urg.rank) return a.urg.rank - b.urg.rank;
    return String(a.task.dueDate || '9999').localeCompare(String(b.task.dueDate || '9999'));
  });
  return out;
}

function getUrgentPersonalReminders() {
  const remindHours = (state.bootstrap?.user?.remindDays || 3) * 24;
  return getMyTasksDetailed().filter((item) => {
    if (item.myStatus === 'confirmed' || item.myStatus === 'pending') return false;
    if (item.myStatus === 'rejected') return true;
    return item.urg.diffHours <= remindHours;
  });
}

function shouldSuppressAutoPopup(userId) {
  try {
    const mutedDay = localStorage.getItem(`dt_mute_day_${userId}`);
    if (mutedDay === todayDate()) return true;
    const snoozeUntil = Number(localStorage.getItem(`dt_snooze_until_${userId}`) || 0);
    if (snoozeUntil > Date.now()) return true;
  } catch {
    // ignore
  }
  return false;
}

function maybeFireDesktopNotifications(urgentItems) {
  const user = state.bootstrap?.user;
  if (!user?.notifyDesktop) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

  for (const item of urgentItems) {
    const key = `${user.id}:${item.task.id}:${item.myStatus}`;
    if (state.notifiedDesktopKeys.has(key)) continue;
    state.notifiedDesktopKeys.add(key);
    const title = item.myStatus === 'rejected' ? `作業退回重交：${item.task.title}` : `作業繳交提醒：${item.task.title}`;
    const body = item.myStatus === 'rejected'
      ? `退回原因：${item.mySub?.rejectReason || '請重新確認並補交'}`
      : `截止時間：${item.task.dueDate || '請見說明'}（${item.urg.label}）`;
    try {
      new Notification(title, { body, tag: key });
    } catch {
      // ignore restricted notification environments
    }
  }
}

function updateDesktopPermUI() {
  const user = state.bootstrap?.user;
  const banner = document.getElementById('desktopPermBanner');
  const statusEl = document.getElementById('desktopPermStatus');

  if (typeof Notification === 'undefined') {
    if (banner) banner.classList.add('hidden');
    if (statusEl) statusEl.textContent = '瀏覽器權限狀態：目前瀏覽器不支援桌面通知';
    return;
  }

  const perm = Notification.permission;
  if (statusEl) {
    statusEl.textContent =
      perm === 'granted'
        ? '瀏覽器權限狀態：已授權（到期與催繳時將自動彈出桌面通知）'
        : perm === 'denied'
          ? '瀏覽器權限狀態：已被瀏覽器封鎖（請於網址列左側網站設定重新允許通知）'
          : '瀏覽器權限狀態：尚未授權（點擊下方「發送測試桌面通知」或上方授權按鈕即可啟用）';
  }

  if (banner) {
    const shouldShow = Boolean(user?.notifyDesktop && perm === 'default' && !state.desktopBannerDismissed);
    banner.classList.toggle('hidden', !shouldShow);
  }
}

async function requestDesktopPermissionInteractive({ silentToast = false } = {}) {
  if (typeof Notification === 'undefined') {
    if (!silentToast) showToast('目前瀏覽器不支援桌面通知');
    return 'unsupported';
  }
  if (Notification.permission === 'granted') {
    updateDesktopPermUI();
    return 'granted';
  }
  if (Notification.permission === 'denied') {
    updateDesktopPermUI();
    if (!silentToast) showToast('通知已被瀏覽器封鎖，請於網址列網站設定中允許通知');
    return 'denied';
  }
  try {
    const perm = await Notification.requestPermission();
    updateDesktopPermUI();
    if (perm === 'granted') {
      maybeFireDesktopNotifications(getUrgentPersonalReminders());
      if (!silentToast) showToast('已成功授權瀏覽器桌面通知！');
    } else if (!silentToast) {
      showToast('尚未授權桌面通知，仍會使用站內提醒視窗');
    }
    return perm;
  } catch {
    updateDesktopPermUI();
    return 'default';
  }
}

function openAutoReminderModal({ force = false } = {}) {
  if (!state.bootstrap) return;
  const user = state.bootstrap.user;
  const urgentItems = getUrgentPersonalReminders();

  if (!urgentItems.length) {
    if (force) showToast('目前沒有已逾期、被退回或即將到期的個人待辦作業！');
    return;
  }

  maybeFireDesktopNotifications(urgentItems);

  if (!force) {
    if (!user.notifyPopup || shouldSuppressAutoPopup(user.id)) return;
  }

  const overdueCount = urgentItems.filter((x) => x.urg.key === 'overdue').length;
  const rejectedCount = urgentItems.filter((x) => x.myStatus === 'rejected').length;

  document.getElementById('autoReminderSummary').innerHTML =
    `哈囉 <strong>${esc(user.displayName)}</strong>，目前有 <strong>${urgentItems.length} 項</strong>需要你盡速處理的作業` +
    (overdueCount || rejectedCount ? `（含已逾期 ${overdueCount} 項、退回重交 ${rejectedCount} 項）` : '') +
    `：`;

  document.getElementById('autoReminderList').innerHTML = urgentItems
    .map((item) => {
      const isRej = item.myStatus === 'rejected';
      const isOver = item.urg.key === 'overdue';
      const rowCls = isRej ? 'is-rejected' : isOver ? 'is-overdue' : '';
      return (
        `<div class="auto-remind-row ${rowCls}">` +
          `<div>` +
            `<div class="flex-row-sm">` +
              `${typeBadge(item.task)}` +
              (isRej ? '<span class="tag tag-red">退回重交</span>' : `<span class="tag ${isOver ? 'tag-red' : 'tag-amber'}">${esc(item.urg.label)}</span>`) +
              `<button class="task-title-btn" data-remind-detail="${esc(item.task.id)}" type="button">${esc(item.task.title)}</button>` +
            `</div>` +
            `<div class="text-xs muted mt-4">截止：${esc(item.task.dueDate || '未定')}${isRej && item.mySub?.rejectReason ? ` ｜ 原因：${esc(item.mySub.rejectReason)}` : ''}</div>` +
          `</div>` +
          `<button class="btn btn-xs btn-primary" data-remind-detail="${esc(item.task.id)}" type="button">檢視作業說明</button>` +
        `</div>`
      );
    })
    .join('');

  if (!autoReminderDialog.open) autoReminderDialog.showModal();
}

/* ===== RENDERING ===== */
function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.nav-tab').forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `panel-${tab}`);
  });
}

function renderApp() {
  const b = state.bootstrap;
  if (!b) return;
  const { user, settings, members, tasks, notifications, announcements, links } = b;
  const isManager = user.role === 'admin' || user.role === 'group_leader' || user.role === 'leader';
  const isAdmin = user.role === 'admin';

  const txt = getEffectiveSiteText(settings);
  applySiteText(settings);
  document.title = `${txt.deptName} — 個人化作業追蹤與通知`;
  document.getElementById('footerInfo').textContent = `${txt.deptName} · v${settings.version} · ${b.mode === 'server' ? '公司內網伺服器模式' : 'GitHub Pages 線上體驗模式'}`;

  const roleTagCls =
    user.role === 'admin'
      ? 'tag-dept'
      : user.role === 'group_leader'
        ? 'tag-both'
        : user.role === 'leader'
          ? 'tag-team'
          : 'tag-slate';
  document.getElementById('userPill').innerHTML =
    `<strong>${esc(user.displayName)}</strong>` +
    `<span class="user-group-label text-xs muted">${esc(orgLabel(user))}</span>` +
    `<span class="tag ${roleTagCls}">${roleLabel(user.role)}</span>`;

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const unreadEl = document.getElementById('notifUnreadBadge');
  unreadEl.textContent = String(unreadCount);
  unreadEl.classList.toggle('hidden', unreadCount === 0);

  document.getElementById('tab-manage').classList.toggle('hidden', !isManager);
  if (!isManager && state.activeTab === 'manage') {
    switchTab('my');
  }
  document.getElementById('adminUsersSection').classList.toggle('hidden', !isAdmin);
  document.getElementById('adminSiteTextSection').classList.toggle('hidden', !isAdmin);
  document.getElementById('btnToggleTextEdit').classList.toggle('hidden', !isAdmin);
  if (!isAdmin && state.textEditMode) setTextEditMode(false);

  // Populate Group & Team selects (僅管理員需要跨 Group／跨組別篩選；主管與同仁僅看自己所屬範圍)
  const groups = [...new Set(members.map((m) => m.groupName || '未分組'))];
  const teams = [...new Set(members.map((m) => m.teamName).filter(Boolean))];

  const tgSel = document.getElementById('teamGroupFilter');
  const tsgSel = document.getElementById('teamSubGroupFilter');
  tgSel.classList.toggle('hidden', !isAdmin);
  tsgSel.classList.toggle('hidden', !isAdmin);
  if (isAdmin) {
    const prevTg = state.teamGroup || tgSel.value || 'all';
    tgSel.innerHTML = '<option value="all">全部 Group</option>' + groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
    tgSel.value = groups.includes(prevTg) ? prevTg : 'all';
    state.teamGroup = tgSel.value;

    const prevTsg = state.teamSubGroup || tsgSel.value || 'all';
    tsgSel.innerHTML = '<option value="all">全部組別</option>' + teams.map((tm) => `<option value="${esc(tm)}">${esc(tm)}</option>`).join('');
    tsgSel.value = teams.includes(prevTsg) ? prevTsg : 'all';
    state.teamSubGroup = tsgSel.value;
  } else {
    state.teamGroup = 'all';
    state.teamSubGroup = 'all';
  }

  const mtlSel = document.getElementById('mTaskLevel');
  const mtgSel = document.getElementById('mTaskTargetGroup');
  const mttSel = document.getElementById('mTaskTargetTeam');
  if (user.role === 'leader') {
    mtlSel.innerHTML = '<option value="team">Team Leader（僅限底下組員可見）</option>';
    mtgSel.innerHTML = `<option value="${esc(user.groupName)}">${esc(user.groupName)}（所屬 Group）</option>`;
    mttSel.innerHTML = user.teamName
      ? `<option value="${esc(user.teamName)}">${esc(user.teamName)}（所屬組別）</option>`
      : '<option value="all">全部組別</option>';
    mttSel.disabled = false;
  } else if (user.role === 'group_leader') {
    const groupTeams = [...new Set(members.filter((m) => m.groupName === user.groupName && m.teamName).map((m) => m.teamName))];
    mtlSel.innerHTML = '<option value="team">Group Leader（限所屬 Group 底下可見）</option>';
    mtgSel.innerHTML = `<option value="${esc(user.groupName)}">${esc(user.groupName)}（所屬 Group）</option>`;
    const prevMtt = mttSel.value || 'all';
    mttSel.innerHTML =
      '<option value="all">整個 Group（全部組別）</option>' +
      groupTeams.map((tm) => `<option value="${esc(tm)}">${esc(tm)}</option>`).join('');
    if (groupTeams.includes(prevMtt)) mttSel.value = prevMtt;
    mttSel.disabled = false;
  } else {
    const prevMtl = mtlSel.value || 'dept';
    mtlSel.innerHTML =
      '<option value="dept">部門主管</option>' +
      '<option value="team">團隊主管</option>' +
      '<option value="both">部門＋團隊雙層</option>';
    if (['dept', 'team', 'both'].includes(prevMtl)) mtlSel.value = prevMtl;
    const prevMtg = mtgSel.value || 'all';
    mtgSel.innerHTML = '<option value="all">全體技術部</option>' + groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
    if (groups.includes(prevMtg)) mtgSel.value = prevMtg;
    const prevMtt = mttSel.value || 'all';
    mttSel.innerHTML = '<option value="all">全部組別</option>' + teams.map((tm) => `<option value="${esc(tm)}">${esc(tm)}</option>`).join('');
    if (teams.includes(prevMtt)) mttSel.value = prevMtt;
    syncTeamSelectWithGroup(mtgSel, mttSel);
  }

  renderMyTab(unreadCount);
  renderTeamTab(isManager);
  renderNoticesTab(announcements);
  renderLinksTab(links);
  if (isManager) renderManageTab();

  document.getElementById('badgeNotices').textContent = String(announcements.length);
  document.getElementById('badgeLinks').textContent = String(links.length);
}

function renderMyTab(unreadCount) {
  const { user } = state.bootstrap;
  const myItems = getMyTasksDetailed();

  let missingCnt = 0;
  let overdueCnt = 0;
  let soon24Cnt = 0;
  let pendingCnt = 0;
  let confirmedCnt = 0;

  for (const it of myItems) {
    if (it.myStatus === 'confirmed') confirmedCnt++;
    else if (it.myStatus === 'pending') pendingCnt++;
    else {
      missingCnt++;
      if (it.urg.key === 'overdue') overdueCnt++;
      else if (it.urg.key === 'soon24') soon24Cnt++;
    }
  }

  const pct = myItems.length ? Math.round((confirmedCnt / myItems.length) * 100) : 100;
  document.getElementById('myGroupTag').textContent = orgLabel(user);
  document.getElementById('myStatMissing').textContent = String(missingCnt);
  document.getElementById('myStatUrgentNote').textContent = `逾期 ${overdueCnt} · 24h急件 ${soon24Cnt}`;
  document.getElementById('myStatPending').textContent = String(pendingCnt);
  document.getElementById('myStatConfirmed').textContent = `${confirmedCnt}/${myItems.length}`;
  document.getElementById('myCompletionBar').value = pct;
  document.getElementById('myCompletionPct').textContent = `${pct}%`;
  document.getElementById('myStatUnread').textContent = String(unreadCount);

  const badgeMy = document.getElementById('badgeMyTodo');
  badgeMy.textContent = String(missingCnt);
  badgeMy.classList.toggle('alert', overdueCnt > 0);

  const filtered = myItems.filter((it) => {
    if (state.myStatusFilter === 'todo' && !(it.myStatus === 'missing' || it.myStatus === 'rejected')) return false;
    if (state.myStatusFilter === 'pending' && it.myStatus !== 'pending') return false;
    if (state.myStatusFilter === 'confirmed' && it.myStatus !== 'confirmed') return false;
    if (state.myTypeFilter !== 'all' && it.task.taskType !== state.myTypeFilter) return false;
    return true;
  });

  const listEl = document.getElementById('myTaskList');
  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty-state">目前篩選條件下沒有個人作業項目。</div>';
    return;
  }

  listEl.innerHTML = filtered
    .map(({ task: t, mySub, myStatus, urg }) => {
      const cardCls =
        myStatus === 'confirmed'
          ? 'status-confirmed'
          : myStatus === 'rejected'
            ? 'status-rejected'
            : urg.key === 'overdue'
              ? 'urgent-overdue'
              : urg.key === 'soon24'
                ? 'urgent-soon'
                : '';

      const statusBadge =
        myStatus === 'confirmed'
          ? '<span class="tag tag-green">已確認完成</span>'
          : myStatus === 'pending'
            ? '<span class="tag tag-amber">待主管審核</span>'
            : myStatus === 'rejected'
              ? '<span class="tag tag-red">退回重交</span>'
              : '<span class="tag tag-red">尚未繳交</span>';

      const detailBtnLabel =
        myStatus === 'confirmed'
          ? '檢視詳情'
          : myStatus === 'pending'
            ? '檢視詳情／更新備註'
            : myStatus === 'rejected'
              ? '檢視詳情並重交'
              : '檢視詳情並回報';

      const safeLink = t.linkUrl ? sanitizeUrl(t.linkUrl) : '';
      const appSet = new Set(t.applicableUserIds);
      const targetMembers = state.bootstrap.members.filter((m) => appSet.has(m.id));
      const viewSum = getItemViewSummary('task', t.id, targetMembers);
      const myViewBadge = viewSum.myView
        ? `<span class="tag tag-slate" title="最近瀏覽：${esc(viewSum.myView.lastViewedAt)}">已瀏覽 ${viewSum.myView.viewCount}次</span>`
        : '<span class="tag tag-amber">尚未檢視</span>';

      return (
        `<div class="my-task-card ${cardCls}">` +
          `<div class="flex-1">` +
            `<div class="flex-row-sm mb-4">` +
              `${typeBadge(t)}${levelBadge(t.trackerLevel)}${statusBadge}${myViewBadge}` +
              (safeLink && safeLink !== '#' ? '<span class="tag tag-slate">附作業連結（詳情內開啟）</span>' : '') +
              (t.targetGroup !== 'all' ? `<span class="tag tag-slate">${esc(scopeLabel(t))}專屬</span>` : '') +
              `${editedBadge(t)}` +
            `</div>` +
            `<button class="task-title-btn" data-view-task="${esc(t.id)}" type="button">${esc(t.title)}</button>` +
            `<div class="text-sm muted mt-4">${esc(t.desc || '無額外說明')}</div>` +
            `<div class="text-sm mt-4">` +
              `截止：<span class="mono fw-bold">${esc(t.dueDate || '未定')}</span> · ` +
              `<span class="fw-bold ${urg.cls === 'red' ? 'text-red' : urg.cls === 'amber' ? 'text-amber' : urg.cls === 'green' ? 'text-green' : ''}">${esc(urg.label)}</span>` +
              (mySub?.note ? ` ｜ 我的備註：${esc(mySub.note)}` : '') +
            `</div>` +
            (myStatus === 'rejected' && mySub?.rejectReason
              ? `<div class="reject-callout">退回原因：${esc(mySub.rejectReason)}</div>`
              : '') +
          `</div>` +
          `<div class="my-task-actions">` +
            `<button class="btn btn-sm ${myStatus === 'confirmed' ? '' : 'btn-primary'}" data-view-task="${esc(t.id)}" type="button">${detailBtnLabel}</button>` +
            (myStatus === 'confirmed' ? '<span class="text-sm text-green fw-bold">✓ 已完成</span>' : '') +
          `</div>` +
        `</div>`
      );
    })
    .join('');
}

function renderTeamTab(isManager) {
  const { user, members, tasks } = state.bootstrap;
  const isAdmin = user.role === 'admin';
  const memberMap = new Map(members.map((m) => [m.id, m]));
  const q = state.teamSearch.trim().toLowerCase();

  let openTeamTasks = 0;
  const rows = [];

  for (const t of tasks) {
    if (state.teamLevel === 'dept' && t.trackerLevel === 'team') continue;
    if (state.teamLevel === 'team' && t.trackerLevel === 'dept') continue;

    // 非管理員僅顯示自己所屬組別（與自己有關）的成員進度，不顯示其他無關組別
    const scopeMembers = t.applicableUserIds
      .map((id) => memberMap.get(id))
      .filter((m) => {
        if (!m) return false;
        if (!isAdmin) {
          if (m.groupName !== user.groupName) return false;
          if (user.teamName && m.teamName !== user.teamName) return false;
        }
        if (state.teamGroup !== 'all' && m.groupName !== state.teamGroup) return false;
        if (state.teamSubGroup !== 'all' && m.teamName !== state.teamSubGroup) return false;
        return true;
      });

    const subMap = new Map(t.submissions.map((s) => [s.userId, s]));
    const confirmed = [];
    const pending = [];
    const missing = [];
    for (const m of scopeMembers) {
      const s = subMap.get(m.id);
      if (s?.status === 'confirmed') confirmed.push(m);
      else if (s?.status === 'pending') pending.push(m);
      else missing.push(m);
    }

    if (q) {
      const hay = `${t.title} ${t.desc} ${scopeMembers.map((m) => `${m.displayName} ${m.groupName} ${m.teamName}`).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    const inc = missing.length > 0 || pending.length > 0;
    if (inc) openTeamTasks++;
    const urg = getUrgency(t.dueDate, !inc);
    const pct = scopeMembers.length ? Math.round((confirmed.length / scopeMembers.length) * 100) : 100;
    const barCls = !inc ? 'done' : pending.length ? 'warn' : '';
    const isExp = state.expandedTaskIds.has(t.id);
    const lbl = [missing.length ? `未交 ${missing.length} 人` : '', pending.length ? `待確認 ${pending.length} 人` : ''].filter(Boolean).join(' · ');
    const viewSum = getItemViewSummary('task', t.id, scopeMembers);

    // 只能對自己直屬底下且尚未確認完成的同仁發送催繳通知
    const chaseableCount = t.applicableUserIds
      .map((id) => memberMap.get(id))
      .filter((m) => m && isSubordinateOf(user, m) && subMap.get(m.id)?.status !== 'confirmed').length;

    const actionBtns = [];
    if (isManager && chaseableCount > 0) {
      actionBtns.push(`<button class="btn btn-xs btn-primary" data-send-chase="${esc(t.id)}" type="button">發送催繳通知（${chaseableCount}）</button>`);
    }
    if (isAdmin) {
      actionBtns.push(`<button class="btn btn-xs" data-edit-content="task" data-edit-id="${esc(t.id)}" type="button">編輯</button>`);
    }
    if (isAdmin || t.createdBy === user.id) {
      actionBtns.push(`<button class="btn btn-xs btn-danger" data-delete-content="task" data-delete-id="${esc(t.id)}" type="button">刪除</button>`);
    }

    rows.push(
      `<tr>` +
        `<td data-label="類型／對象"><div class="td-content">${typeBadge(t)}<div class="text-xs muted mt-4">${esc(scopeLabel(t))}</div></div></td>` +
        `<td data-label="追蹤層級"><div class="td-content">${levelBadge(t.trackerLevel)}</div></td>` +
        `<td data-label="作業名稱"><div class="td-content"><button class="task-title-btn" data-view-task="${esc(t.id)}" type="button">${esc(t.title)}</button><div class="text-xs muted">${esc(t.desc)}</div>${t.updatedAt ? `<div class="mt-4">${editedBadge(t)}</div>` : ''}</div></td>` +
        `<td data-label="截止時間"><div class="td-content"><div class="mono text-sm">${esc(t.dueDate || '未定')}</div><div class="text-xs fw-bold ${urg.cls === 'red' ? 'text-red' : urg.cls === 'amber' ? 'text-amber' : ''}">${esc(urg.label)}</div></div></td>` +
        `<td data-label="繳交進度"><div class="td-content">` +
          `<div class="prog-line"><progress class="prog-bar ${barCls}" max="100" value="${pct}"></progress><span class="prog-nums">${confirmed.length}/${scopeMembers.length}</span></div>` +
          `<div class="flex-row-sm mt-4">` +
            (lbl ? `<button class="expand-link" data-expand-team="${esc(t.id)}" type="button">${lbl} ${isExp ? '▴' : '▾'}</button>` : '<span class="expand-link ok">全員已確認</span>') +
            `<button class="view-stat-btn" data-open-audit="task" data-audit-id="${esc(t.id)}" type="button">已瀏覽 ${viewSum.viewed.length}/${viewSum.total}</button>` +
          `</div>` +
        `</div></td>` +
        `<td data-label="操作" class="nowrap"><div class="td-content"><div class="flex-row-sm">` +
          (actionBtns.length ? actionBtns.join('') : '<span class="text-xs muted">-</span>') +
        `</div></div></td>` +
      `</tr>`
    );

    if (isExp && inc) {
      const MAX_CHIPS = 60;
      const missingShown = missing.slice(0, MAX_CHIPS);
      const missingRest = missing.length - missingShown.length;
      rows.push(
        `<tr class="row-expand"><td colspan="6">` +
          (missing.length
            ? `<div class="text-sm fw-bold text-red">未繳交（${missing.length} 人）：</div><div class="chip-wrap">${missingShown.map((m) => `<span class="chip missing">${esc(m.displayName)} <span class="text-xs muted">${esc(orgLabel(m))}</span></span>`).join('')}</div>` +
              (missingRest > 0 ? `<div class="text-xs muted mt-6">…另有 ${missingRest} 人未展開，請使用上方「Group／組別」篩選縮小範圍。</div>` : '')
            : '') +
          (pending.length
            ? `<div class="text-sm fw-bold text-amber mt-8">待審核（${pending.length} 人）：</div><div class="chip-wrap">${pending.map((m) => `<span class="chip pending">${esc(m.displayName)} <span class="text-xs muted">${esc(orgLabel(m))}</span></span>`).join('')}</div>`
            : '') +
        `</td></tr>`
      );
    }
  }

  document.getElementById('badgeTeamOpen').textContent = String(openTeamTasks);
  document.getElementById('teamCountHint').textContent = `共 ${rows.filter((r) => !r.startsWith('<tr class="row-expand"')).length} 筆`;
  document.getElementById('teamTaskTbody').innerHTML =
    rows.join('') || '<tr><td colspan="6"><div class="empty-state">目前篩選條件下沒有作業。</div></td></tr>';
}

function renderNoticesTab(announcements) {
  const isAdmin = state.bootstrap?.user?.role === 'admin';
  const q = state.noticeSearch.trim().toLowerCase();
  const list = announcements.filter((a) => !q || `${a.title} ${a.content} ${a.author}`.toLowerCase().includes(q));
  document.getElementById('noticeList').innerHTML = list.length
    ? list
        .map((n) => {
          const catCls = n.category === '重要' ? 'tag-red' : n.category === '行政' ? 'tag-amber' : 'tag-routine';
          const viewSum = getItemViewSummary('announcement', n.id);
          const isReadByMe = Boolean(viewSum.myView);
          const isExpanded = state.expandedNoticeIds.has(n.id);
          return (
            `<article class="notice-item ${n.pinned ? 'pinned' : ''}">` +
              `<div class="flex-between mb-4">` +
                `<div class="notice-meta">` +
                  (n.pinned ? '<span class="tag tag-dept">置頂</span>' : '') +
                  `<span class="tag ${catCls}">${esc(n.category)}</span>` +
                  (isReadByMe ? `<span class="tag tag-green">已讀（${esc(viewSum.myView.lastViewedAt)}）</span>` : '<span class="tag tag-amber">未讀</span>') +
                  `<span class="mono">${esc(n.date)}</span>` +
                  `<span>發布：${esc(n.author)}</span>` +
                  `${editedBadge(n)}` +
                `</div>` +
                `<div class="flex-row-sm">` +
                  `<button class="view-stat-btn" data-open-audit="announcement" data-audit-id="${esc(n.id)}" type="button">已瀏覽 ${viewSum.viewed.length}/${viewSum.total}</button>` +
                  `<button class="btn btn-xs ${isReadByMe ? '' : 'btn-primary'}" data-read-announcement="${esc(n.id)}" type="button">${isExpanded ? '收合' : isReadByMe ? '展開全文' : '點擊閱讀並記錄'}</button>` +
                  (isAdmin ? `<button class="btn btn-xs" data-edit-content="announcement" data-edit-id="${esc(n.id)}" type="button">編輯</button>` : '') +
                  (isAdmin ? `<button class="btn btn-xs btn-danger" data-delete-content="announcement" data-delete-id="${esc(n.id)}" type="button">刪除</button>` : '') +
                `</div>` +
              `</div>` +
              `<div class="notice-title">${esc(n.title)}</div>` +
              `<div class="notice-body ${isExpanded ? '' : 'notice-preview'}">${esc(n.content)}</div>` +
            `</article>`
          );
        })
        .join('')
    : '<div class="empty-state">沒有符合條件的公告。</div>';
}

function renderLinksTab(links) {
  const isAdmin = state.bootstrap?.user?.role === 'admin';
  const lMap = { folder: 'DIR', ppt: 'PPT', xls: 'XLS', doc: 'DOC', pdf: 'PDF', web: 'WEB' };
  document.getElementById('linksGrid').innerHTML = links.length
    ? links
        .map((l) => {
          const href = sanitizeUrl(l.url) ?? '#';
          const isCopyOnly = COPY_ONLY_LINK_TYPES.has(l.type);
          const viewSum = getItemViewSummary('link', l.id);
          const myStatus = viewSum.myView
            ? `<span class="text-xs text-green fw-bold">你已點閱 ${viewSum.myView.viewCount} 次</span>`
            : '<span class="text-xs muted">你尚未點閱</span>';

          let cardMain;
          if (isCopyOnly) {
            cardMain =
              `<button class="link-card link-card--copy" data-copy-link="${esc(l.id)}" type="button">` +
                `<div class="link-type">${esc(lMap[l.type] || 'FILE')}</div>` +
                `<div class="flex-1">` +
                  `<div class="fw-bold">${esc(l.title)} <span class="tag tag-slate">${href === '#' ? '尚未設定' : '點擊複製連結'}</span></div>` +
                  `<div class="text-sm muted">${esc(l.subtitle)}</div>` +
                  (href !== '#' ? `<div class="link-path-preview mono">${esc(l.url)}</div>` : '') +
                  `${l.updatedAt ? `<div class="mt-4">${editedBadge(l)}</div>` : ''}` +
                `</div>` +
              `</button>`;
          } else if (href === '#') {
            cardMain =
              `<button class="link-card link-card--placeholder" data-click-link="${esc(l.id)}" type="button">` +
                `<div class="link-type">${esc(lMap[l.type] || 'WEB')}</div>` +
                `<div><div class="fw-bold">${esc(l.title)} <span class="tag tag-slate">尚未設定</span></div><div class="text-sm muted">${esc(l.subtitle)}</div>${l.updatedAt ? `<div class="mt-4">${editedBadge(l)}</div>` : ''}</div>` +
              `</button>`;
          } else {
            cardMain =
              `<a class="link-card" data-click-link="${esc(l.id)}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">` +
                `<div class="link-type">${esc(lMap[l.type] || 'WEB')}</div>` +
                `<div><div class="fw-bold">${esc(l.title)} <span class="tag tag-dept">開啟網頁 ↗</span></div><div class="text-sm muted">${esc(l.subtitle)}</div>${l.updatedAt ? `<div class="mt-4">${editedBadge(l)}</div>` : ''}</div>` +
              `</a>`;
          }

          return (
            `<div class="link-card-wrap">` +
              cardMain +
              `<div class="link-card-footer">` +
                myStatus +
                `<div class="flex-row-sm">` +
                  `<button class="view-stat-btn" data-open-audit="link" data-audit-id="${esc(l.id)}" type="button">已瀏覽 ${viewSum.viewed.length}/${viewSum.total}</button>` +
                  (isAdmin ? `<button class="btn btn-xs" data-edit-content="link" data-edit-id="${esc(l.id)}" type="button">編輯</button>` : '') +
                  (isAdmin ? `<button class="btn btn-xs btn-danger" data-delete-content="link" data-delete-id="${esc(l.id)}" type="button">刪除</button>` : '') +
                `</div>` +
              `</div>` +
            `</div>`
          );
        })
        .join('')
    : '<div class="empty-state">尚未設定常用連結。</div>';
}

function renderManageTab({ forceSiteTextForm = false } = {}) {
  const { user, members, tasks, announcements, links, allUsers } = state.bootstrap;
  const memberMap = new Map(members.map((m) => [m.id, m]));
  // 嚴格採用 isSubordinateOf：團隊主管絕不會在待審核佇列看到自己（防球員兼裁判）
  const isLeaderScope = (m) =>
    user.role === 'admin' ||
    (m.groupName === user.groupName && (!user.teamName || m.teamName === user.teamName));
  const pendingItems = [];

  for (const t of tasks) {
    const appSet = new Set(t.applicableUserIds);
    for (const s of t.submissions) {
      if (s.status !== 'pending') continue;
      if (!appSet.has(s.userId)) continue;
      const m = memberMap.get(s.userId);
      if (!m) continue;
      if (!isSubordinateOf(user, m)) continue;
      pendingItems.push({ task: t, member: m, sub: s });
    }
  }

  document.getElementById('badgeManagePending').textContent = String(pendingItems.length);
  document.getElementById('manageQueueList').innerHTML = pendingItems.length
    ? pendingItems
        .map(
          (it) =>
            `<div class="queue-item">` +
              `<div>` +
                `${typeBadge(it.task)} <strong>${esc(it.task.title)}</strong> — ` +
                `<span>${esc(it.member.displayName)}（${esc(orgLabel(it.member))}）</span>` +
                (it.sub.note ? `<div class="text-xs muted mt-4">同仁備註：${esc(it.sub.note)}</div>` : '') +
              `</div>` +
              `<div class="flex-row-sm">` +
                `<button class="btn btn-xs btn-green" data-rev-task="${esc(it.task.id)}" data-rev-user="${esc(it.member.id)}" data-rev-act="confirm" type="button">核准確認</button>` +
                `<button class="btn btn-xs btn-danger" data-rev-task="${esc(it.task.id)}" data-rev-user="${esc(it.member.id)}" data-rev-act="reject" type="button">退回重交</button>` +
              `</div>` +
            `</div>`
        )
        .join('')
    : '<div class="text-sm muted">目前沒有待審核的繳交回報。</div>';

  // Per-item view coverage table
  const isAdmin = user.role === 'admin';
  const coverageRows = [];
  const pushRow = (type, item, targetMembers) => {
    if (state.manageViewFilter !== 'all' && state.manageViewFilter !== type) return;
    const sum = getItemViewSummary(type, item.id, targetMembers);
    const pct = sum.total ? Math.round((sum.viewed.length / sum.total) * 100) : 100;
    const barCls = pct === 100 ? 'done' : pct >= 50 ? '' : 'warn';
    const typeTag =
      type === 'task'
        ? '<span class="tag tag-routine">作業</span>'
        : type === 'announcement'
          ? '<span class="tag tag-amber">公告</span>'
          : '<span class="tag tag-slate">連結</span>';
    const canDelete = isAdmin || (type === 'task' && item.createdBy === user.id);
    coverageRows.push(
      `<tr>` +
        `<td data-label="類型"><div class="td-content">${typeTag}</div></td>` +
        `<td data-label="清單項目"><div class="td-content"><strong>${esc(item.title)}</strong>${item.updatedAt ? `<div class="mt-4">${editedBadge(item)}</div>` : ''}</div></td>` +
        `<td data-label="已瀏覽人數"><div class="td-content mono">${sum.viewed.length}/${sum.total} 人（未看 ${sum.unviewed.length}）</div></td>` +
        `<td data-label="覆蓋率"><div class="td-content"><div class="prog-line"><progress class="prog-bar ${barCls}" max="100" value="${pct}"></progress><span class="prog-nums">${pct}%</span></div></div></td>` +
        `<td data-label="操作" class="nowrap"><div class="td-content"><div class="flex-row-sm">` +
          `<button class="btn btn-xs" data-open-audit="${type}" data-audit-id="${esc(item.id)}" type="button">查看誰看過</button>` +
          (isAdmin ? `<button class="btn btn-xs btn-ink" data-edit-content="${type}" data-edit-id="${esc(item.id)}" type="button">編輯</button>` : '') +
          (canDelete ? `<button class="btn btn-xs btn-danger" data-delete-content="${type}" data-delete-id="${esc(item.id)}" type="button">刪除</button>` : '') +
        `</div></div></td>` +
      `</tr>`
    );
  };

  for (const t of tasks) {
    const appSet = new Set(t.applicableUserIds);
    const targetMembers = members.filter((m) => appSet.has(m.id) && isLeaderScope(m));
    pushRow('task', t, targetMembers);
  }
  const visibleMembers = members.filter((m) => isLeaderScope(m));
  for (const a of announcements) pushRow('announcement', a, visibleMembers);
  for (const l of links) pushRow('link', l, visibleMembers);

  document.getElementById('manageViewsTbody').innerHTML =
    coverageRows.join('') || '<tr><td colspan="5"><div class="empty-state">目前沒有可追蹤的清單項目。</div></td></tr>';

  if (user.role === 'admin' && Array.isArray(allUsers)) {
    const allGroupNames = [...new Set(allUsers.map((u) => u.groupName || '未分組'))];
    const allTeamNames = [...new Set(allUsers.map((u) => u.teamName).filter(Boolean))];
    const totalActive = allUsers.filter((u) => u.active).length;

    // 填充新增／編輯成員表單用的 datalist 建議選項
    const gList = document.getElementById('orgGroupDatalist');
    if (gList) gList.innerHTML = allGroupNames.map((g) => `<option value="${esc(g)}"></option>`).join('');
    const tList = document.getElementById('orgTeamDatalist');
    if (tList) tList.innerHTML = allTeamNames.map((tm) => `<option value="${esc(tm)}"></option>`).join('');

    const ugSel = document.getElementById('adminUserGroupFilter');
    ugSel.innerHTML = '<option value="all">全部 Group</option>' + allGroupNames.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
    ugSel.value = allGroupNames.includes(state.adminUserGroup) ? state.adminUserGroup : 'all';

    const utSel = document.getElementById('adminUserTeamFilter');
    utSel.innerHTML = '<option value="all">全部組別</option>' + allTeamNames.map((tm) => `<option value="${esc(tm)}">${esc(tm)}</option>`).join('');
    utSel.value = allTeamNames.includes(state.adminUserTeam) ? state.adminUserTeam : 'all';

    const uq = state.adminUserSearch.trim().toLowerCase();
    const filteredUsers = allUsers.filter((u) => {
      if (state.adminUserGroup !== 'all' && u.groupName !== state.adminUserGroup) return false;
      if (state.adminUserTeam !== 'all' && (u.teamName || '') !== state.adminUserTeam) return false;
      if (uq) {
        const hay = `${u.username} ${u.displayName} ${u.groupName} ${u.teamName || ''}`.toLowerCase();
        if (!hay.includes(uq)) return false;
      }
      return true;
    });

    const isChart = state.orgViewMode === 'chart';
    document.getElementById('btnOrgViewChart').classList.toggle('active', isChart);
    document.getElementById('btnOrgViewTable').classList.toggle('active', !isChart);
    document.getElementById('orgChartWrap').classList.toggle('hidden', !isChart);
    document.getElementById('adminUserTableWrap').classList.toggle('hidden', isChart);

    // 建構四層組織資料（部門長 admin → Group Leader → Team Leader → Member）
    const rootAdmins = allUsers.filter((u) => u.role === 'admin');
    const filteredNonAdmins = filteredUsers.filter((u) => u.role !== 'admin');
    const allOrgGroupNames = [...new Set(allUsers.filter((u) => u.role !== 'admin').map((u) => u.groupName || '未分組'))];
    const groupUsersMap = new Map();
    for (const u of filteredNonAdmins) {
      const g = u.groupName || '未分組';
      if (!groupUsersMap.has(g)) groupUsersMap.set(g, []);
      groupUsersMap.get(g).push(u);
    }

    const totalTeams = new Set(allUsers.filter((u) => u.role !== 'admin' && u.teamName).map((u) => `${u.groupName}::${u.teamName}`)).size;
    document.getElementById('orgRosterSummaryText').textContent =
      `共 ${allOrgGroupNames.length} 個 Group、${totalTeams} 個 Team，合計 ${allUsers.length} 筆帳號（啟用中 ${totalActive} 人）｜點擊任一節點可編輯，點「＋」可隨時新增部門長、Group、Team 或 Member`;
    document.getElementById('adminUserCountHint').textContent = `顯示 ${filteredUsers.length} / ${allUsers.length} 人`;

    const sortByName = (arr) =>
      [...arr].sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        return String(a.displayName).localeCompare(String(b.displayName), 'zh-Hant');
      });

    // 若使用者有篩選特定 Group 或搜尋關鍵字，自動顯示符合的 Group；否則依上方 Group 分頁焦點顯示
    const hasFilter = Boolean(uq || state.adminUserGroup !== 'all' || state.adminUserTeam !== 'all');
    if (state.selectedOrgGroup !== 'all' && !allOrgGroupNames.includes(state.selectedOrgGroup)) {
      state.selectedOrgGroup = allOrgGroupNames[0] || 'all';
    }
    const groupsToRender = hasFilter
      ? [...groupUsersMap.keys()]
      : state.selectedOrgGroup === 'all'
        ? allOrgGroupNames
        : [state.selectedOrgGroup].filter(Boolean);

    const deptTitle = getEffectiveSiteText(state.bootstrap.settings).deptName || '技術部';
    const renderGroupTreeHtml = (gName) => {
      const gUsers = groupUsersMap.get(gName) || [];
      const groupLeaders = sortByName(gUsers.filter((u) => u.role === 'group_leader'));
      const teamMap = new Map();
      for (const u of gUsers) {
        if (u.role === 'group_leader') continue;
        const tm = u.teamName || '未分組';
        if (!teamMap.has(tm)) teamMap.set(tm, { leaders: [], members: [] });
        if (u.role === 'leader') teamMap.get(tm).leaders.push(u);
        else teamMap.get(tm).members.push(u);
      }

      const deptAdminsHtml =
        sortByName(rootAdmins)
          .map(
            (u) =>
              `<button class="org-node-chip ${u.active ? '' : 'is-inactive'}" data-edit-user="${esc(u.id)}" type="button" title="點擊編輯部門長">` +
                `${esc(u.displayName)}` +
              `</button>`
          )
          .join('') +
        `<button class="org-node-chip org-node-chip--add" data-quick-add-role="admin" data-quick-add-group="${esc(deptTitle)}本部" data-quick-add-team="管理室" type="button">＋ 新增部門長</button>`;

      const glHtml =
        groupLeaders
          .map(
            (u) =>
              `<button class="org-node-chip ${u.active ? '' : 'is-inactive'}" data-edit-user="${esc(u.id)}" type="button" title="點擊編輯 Group Leader">` +
                `${esc(u.displayName)} <span class="mono">(${esc(u.username)})</span>` +
              `</button>`
          )
          .join('') +
        `<button class="org-node-chip org-node-chip--add" data-quick-add-role="group_leader" data-quick-add-group="${esc(gName)}" data-quick-add-team="" type="button">＋ 新增 Group Leader</button>`;

      const teamColsHtml = [...teamMap.entries()]
        .map(([tName, bucket]) => {
          const leaders = sortByName(bucket.leaders);
          const teamMembers = sortByName(bucket.members);
          const tlHtml = leaders.length
            ? leaders
                .map(
                  (u) =>
                    `<button class="org-tl-btn ${u.active ? '' : 'is-inactive'}" data-edit-user="${esc(u.id)}" type="button" title="點擊編輯 Team Leader">` +
                      `<span>${esc(u.displayName)}</span>` +
                      `<span class="org-member-sub mono">Team Leader · ${esc(u.username)}</span>` +
                    `</button>`
                )
                .join('')
            : `<button class="org-tl-btn org-tl-btn--add" data-quick-add-role="leader" data-quick-add-group="${esc(gName)}" data-quick-add-team="${esc(tName === '未分組' ? '' : tName)}" type="button">＋ 指派 Team Leader</button>`;

          const membersHtml =
            teamMembers
              .map(
                (u) =>
                  `<div class="org-member-item">` +
                    `<button class="org-member-card ${u.active ? '' : 'is-inactive'}" data-edit-user="${esc(u.id)}" type="button" title="點擊編輯成員">` +
                      `<span class="org-member-name">${esc(u.displayName)}</span>` +
                      `<span class="org-member-sub mono">${esc(u.username)}${u.active ? '' : '（已停用）'}</span>` +
                    `</button>` +
                  `</div>`
              )
              .join('') +
            `<div class="org-member-item">` +
              `<button class="org-member-card org-member-card--add" data-quick-add-role="member" data-quick-add-group="${esc(gName)}" data-quick-add-team="${esc(tName === '未分組' ? '' : tName)}" type="button">＋ 新增 Member</button>` +
            `</div>`;

          return (
            `<div class="org-team-col">` +
              `<div class="org-team-leader-box">` +
                `<div class="org-team-name-tag">${esc(tName)}（${leaders.length + teamMembers.length}人）</div>` +
                tlHtml +
              `</div>` +
              `<div class="org-member-spine">${membersHtml}</div>` +
            `</div>`
          );
        })
        .join('');

      const addTeamColHtml =
        `<div class="org-team-col org-team-col--add">` +
          `<div class="org-team-leader-box">` +
            `<button class="org-add-team-btn" data-quick-add-role="leader" data-quick-add-group="${esc(gName)}" data-quick-add-team="" data-quick-add-mode="team" type="button">＋ 新增 Team<br><span class="text-xs muted">建立新組與 Team Leader</span></button>` +
          `</div>` +
        `</div>`;

      return (
        `<div class="org-tree-canvas">` +
          `<div class="org-tree-inner">` +
            `<div class="org-tier-box org-tier-box--dept">` +
              `<div class="org-tier-label">部門長</div>` +
              `<div class="org-tier-sub">${esc(deptTitle)}</div>` +
              `<div class="org-tier-people">${deptAdminsHtml}</div>` +
            `</div>` +
            `<div class="org-v-stem"></div>` +
            `<div class="org-tier-box org-tier-box--group">` +
              `<div class="org-tier-label">Group Leader</div>` +
              `<div class="org-tier-sub">${esc(gName)}（${teamMap.size} 個 Team · ${gUsers.length} 人）</div>` +
              `<div class="org-tier-people">${glHtml}</div>` +
            `</div>` +
            `<div class="org-v-stem"></div>` +
            `<div class="org-teams-row">${teamColsHtml}${addTeamColHtml}</div>` +
          `</div>` +
        `</div>`
      );
    };

    const groupTabsHtml =
      `<div class="org-group-tabs">` +
        allOrgGroupNames
          .map((gName) => {
            const cnt = allUsers.filter((u) => u.role !== 'admin' && (u.groupName || '未分組') === gName).length;
            const active = !hasFilter && state.selectedOrgGroup === gName;
            return `<button class="org-group-tab ${active ? 'active' : ''}" data-select-org-group="${esc(gName)}" type="button">${esc(gName)} (${cnt})</button>`;
          })
          .join('') +
        `<button class="org-group-tab ${!hasFilter && state.selectedOrgGroup === 'all' ? 'active' : ''}" data-select-org-group="all" type="button">檢視全部 Group</button>` +
      `</div>`;

    document.getElementById('orgChartWrap').innerHTML =
      groupTabsHtml +
      (groupsToRender.length
        ? `<div class="org-multi-group-stack">${groupsToRender.map((g) => renderGroupTreeHtml(g)).join('')}</div>`
        : '<div class="empty-state">目前篩選條件下沒有符合的部門成員。</div>');

    document.getElementById('adminUserTbody').innerHTML = filteredUsers.length
      ? filteredUsers
          .map(
            (u) =>
              `<tr>` +
                `<td class="mono">${esc(u.username)}</td>` +
                `<td><strong>${esc(u.displayName)}</strong></td>` +
                `<td>${esc(u.groupName)}</td>` +
                `<td>${esc(u.teamName || '-')}</td>` +
                `<td>${roleLabel(u.role)}</td>` +
                `<td><span class="tag ${u.active ? 'tag-green' : 'tag-slate'}">${u.active ? '啟用中' : '已停用'}</span></td>` +
                `<td class="nowrap">` +
                  `<div class="flex-row-sm">` +
                    `<button class="btn btn-xs btn-ink" data-edit-user="${esc(u.id)}" type="button">編輯</button>` +
                    `<button class="btn btn-xs ${u.active ? 'btn-danger' : 'btn-green'}" data-toggle-user="${esc(u.id)}" data-next-active="${u.active ? '0' : '1'}" type="button">${u.active ? '停用' : '啟用'}</button>` +
                  `</div>` +
                `</td>` +
              `</tr>`
          )
          .join('')
      : '<tr><td colspan="7"><div class="empty-state">目前篩選條件下沒有符合的帳號。</div></td></tr>';

    const isEditingSiteText = Boolean(document.activeElement?.closest?.('#siteTextFormBody'));
    if (forceSiteTextForm || (!state.siteTextDirty && !isEditingSiteText)) {
      renderAdminSiteTextForm(state.bootstrap.settings);
    }
  }
}

function renderNotificationsModal() {
  const list = state.bootstrap?.notifications || [];
  document.getElementById('notifList').innerHTML = list.length
    ? list
        .map(
          (n) =>
            `<div class="notif-item ${n.isRead ? '' : 'unread'} type-${esc(n.type)}">` +
              `<div>` +
                `<div class="fw-bold">${esc(n.title)} ${n.isRead ? '' : '<span class="tag tag-red">未讀</span>'}</div>` +
                `<div class="text-sm muted mt-4">${esc(n.body)}</div>` +
                `<div class="text-xs muted mono mt-4">${esc(n.createdAt)}</div>` +
              `</div>` +
              (!n.isRead ? `<button class="btn btn-xs" data-read-notif="${esc(n.id)}" type="button">標為已讀</button>` : '') +
            `</div>`
        )
        .join('')
    : '<div class="empty-state">目前沒有個人通知紀錄。</div>';
}

/* ===== AUTH LIFECYCLE ===== */
function resetTransientUIState() {
  stopTaskDetailTimer();
  for (const d of allDialogs) {
    if (d?.open) d.close();
  }
  state.expandedTaskIds.clear();
  state.expandedNoticeIds.clear();
  state.notifiedDesktopKeys.clear();
  state.submittingTaskId = null;
  state.detailTaskId = null;
  state.auditContext = null;
  state.editingTarget = null;
  state.editingUserId = null;
  state.orgViewMode = 'chart';
  state.quickEditTextKey = null;
  state.siteTextDirty = false;
  switchTab('my');

  // Clear potentially sensitive manager/admin DOM before next user signs in
  for (const id of ['manageQueueList', 'manageViewsTbody', 'orgRosterGrid', 'adminUserTbody', 'siteTextFormBody']) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '';
  }
}

function enterAuthenticatedView(bootstrap, { triggerReminder = true, fromUserGesture = false } = {}) {
  state.bootstrap = bootstrap;
  state.desktopBannerDismissed = false;
  state.siteTextDirty = false;
  if (bootstrap.user?.role === 'member' && state.activeTab === 'manage') {
    switchTab('my');
  }
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  renderApp();
  updateDesktopPermUI();

  if (fromUserGesture && bootstrap.user?.notifyDesktop && typeof Notification !== 'undefined' && Notification.permission === 'default') {
    requestDesktopPermissionInteractive({ silentToast: true });
  }

  if (triggerReminder) {
    setTimeout(() => openAutoReminderModal({ force: false }), 250);
  }

  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    const latest = await api.bootstrap();
    if (latest) {
      state.bootstrap = latest;
      renderApp();
      updateDesktopPermUI();
      openAutoReminderModal({ force: false });
    }
  }, 5 * 60 * 1000);
}

function enterLoginView() {
  clearInterval(state.pollTimer);
  setTextEditMode(false);
  resetTransientUIState();
  state.bootstrap = null;
  const pubSettings = api.getPublicSettings();
  applySiteText(pubSettings);
  document.title = `${pubSettings.deptName || DEFAULT_SITE_TEXT.deptName} — 個人化作業追蹤與通知`;
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('loginView').classList.remove('hidden');
  document.getElementById('loginPassword').value = '';
  document.getElementById('loginError').classList.add('hidden');
  document.getElementById('loginUsername').focus();
}

/* ===== EVENT WIRING ===== */
document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('btnLoginSubmit');
  const username = document.getElementById('loginUsername').value.trim();
  const password = document.getElementById('loginPassword').value;
  const errEl = document.getElementById('loginError');
  errEl.classList.add('hidden');

  await withBusyButton(btn, '登入中…', async () => {
    try {
      const data = await api.login(username, password);
      enterAuthenticatedView(data, { triggerReminder: true, fromUserGesture: true });
      showToast(`歡迎回來，${data.user.displayName}`);
    } catch (err) {
      errEl.textContent = err.message || '登入失敗';
      errEl.classList.remove('hidden');
    }
  });
});

// Demo quick-login buttons (only visible in GitHub Pages static demo mode)
document.getElementById('demoAccountsBox').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-demo-user]');
  if (!btn || api.mode !== 'demo') return;
  const uname = btn.dataset.demoUser;
  const pwd = uname === 'makoto' ? 'Admin@2026' : 'Member@2026';
  await withBusyButton(btn, '登入中…', async () => {
    try {
      const data = await api.login(uname, pwd);
      enterAuthenticatedView(data, { triggerReminder: true, fromUserGesture: true });
      showToast(`已以體驗帳號「${data.user.displayName}」登入`);
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('btnResetDemo').addEventListener('click', () => {
  if (!confirm('確定要將線上體驗資料重設為初始範例狀態？')) return;
  api.resetDemo();
  enterLoginView();
  showToast('已重置體驗資料');
});

document.getElementById('btnLogout').addEventListener('click', async () => {
  try {
    await api.logout();
  } catch {
    // ignore
  }
  enterLoginView();
  showToast('已安全登出');
});

document.querySelectorAll('.nav-tab').forEach((b) => {
  b.addEventListener('click', () => switchTab(b.dataset.tab));
});

// Accessible keyboard navigation for role="tablist" (ArrowLeft / ArrowRight / Home / End)
const tablistEl = document.querySelector('[role="tablist"]');
if (tablistEl) {
  tablistEl.addEventListener('keydown', (e) => {
    const visibleTabs = Array.from(tablistEl.querySelectorAll('.nav-tab:not(.hidden)'));
    const idx = visibleTabs.indexOf(document.activeElement);
    if (idx < 0) return;
    let nextIdx = idx;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % visibleTabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + visibleTabs.length) % visibleTabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = visibleTabs.length - 1;
    else return;

    e.preventDefault();
    const target = visibleTabs[nextIdx];
    target.focus();
    switchTab(target.dataset.tab);
  });
}

document.querySelectorAll('[data-my-status]').forEach((b) => {
  b.addEventListener('click', () => {
    state.myStatusFilter = b.dataset.myStatus;
    document.querySelectorAll('[data-my-status]').forEach((x) => x.classList.toggle('active', x === b));
    renderApp();
  });
});

document.querySelectorAll('[data-my-type]').forEach((b) => {
  b.addEventListener('click', () => {
    state.myTypeFilter = b.dataset.myType;
    document.querySelectorAll('[data-my-type]').forEach((x) => x.classList.toggle('active-ink', x === b));
    renderApp();
  });
});

document.getElementById('btnTriggerReminderNow').addEventListener('click', () => openAutoReminderModal({ force: true }));
document.getElementById('btnRefreshData').addEventListener('click', async (e) => {
  await withBusyButton(e.currentTarget, '同步中…', async () => {
    const latest = await api.bootstrap();
    if (latest) {
      state.bootstrap = latest;
      renderApp();
      showToast('已同步最新資料');
    }
  });
});

// Open submit dialog from My Tasks or Auto Reminder
const openSubmitDialog = (taskId) => {
  const task = state.bootstrap?.tasks.find((t) => t.id === taskId);
  if (!task) return;
  state.submittingTaskId = taskId;
  const existing = task.submissions.find((s) => s.userId === state.bootstrap.user.id);
  document.getElementById('submitTaskName').textContent = task.title;
  document.getElementById('submitNoteInput').value = existing?.note || '';
  if (autoReminderDialog.open) autoReminderDialog.close();
  submitTaskDialog.showModal();
};

document.getElementById('mTaskTargetGroup').addEventListener('change', () => {
  syncTeamSelectWithGroup(document.getElementById('mTaskTargetGroup'), document.getElementById('mTaskTargetTeam'));
});

document.getElementById('eTaskGroup').addEventListener('change', () => {
  syncTeamSelectWithGroup(document.getElementById('eTaskGroup'), document.getElementById('eTaskTeam'));
});

document.getElementById('autoReminderList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-remind-detail]');
  if (!btn) return;
  const tid = btn.dataset.remindDetail;
  autoReminderDialog.close();
  await openTaskDetailModal(tid);
});

document.getElementById('btnCloseSubmitDialog').addEventListener('click', () => submitTaskDialog.close());
document.getElementById('btnCancelSubmitDialog').addEventListener('click', () => submitTaskDialog.close());
document.getElementById('btnConfirmSubmitTask').addEventListener('click', async (e) => {
  if (!state.submittingTaskId) return;
  await withBusyButton(e.currentTarget, '送出中…', async () => {
    try {
      const note = document.getElementById('submitNoteInput').value.trim();
      state.bootstrap = await api.submitTask(state.submittingTaskId, note);
      submitTaskDialog.close();
      renderApp();
      showToast('已送出繳交回報，並自動通知主管審核！');
    } catch (err) {
      showToast(err.message);
    }
  });
});

// Auto reminder actions
document.getElementById('btnCloseAutoReminder').addEventListener('click', () => autoReminderDialog.close());
document.getElementById('btnOkReminder').addEventListener('click', () => autoReminderDialog.close());
document.getElementById('btnSnoozeReminder').addEventListener('click', () => {
  const uid = state.bootstrap?.user?.id;
  if (uid) localStorage.setItem(`dt_snooze_until_${uid}`, String(Date.now() + 30 * 60 * 1000));
  autoReminderDialog.close();
  showToast('已設定 30 分鐘後再提醒');
});
document.getElementById('btnMuteTodayReminder').addEventListener('click', () => {
  const uid = state.bootstrap?.user?.id;
  if (uid) localStorage.setItem(`dt_mute_day_${uid}`, todayDate());
  autoReminderDialog.close();
  showToast('今天將不再自動跳出提醒視窗');
});

// Notification center
document.getElementById('btnOpenNotifications').addEventListener('click', () => {
  renderNotificationsModal();
  notifDialog.showModal();
});
document.getElementById('btnCloseNotifDialog').addEventListener('click', () => notifDialog.close());
document.getElementById('btnMarkAllRead').addEventListener('click', async () => {
  await api.markNotificationRead({ all: true });
  for (const n of state.bootstrap.notifications) n.isRead = true;
  renderNotificationsModal();
  renderApp();
  showToast('已全部標為已讀');
});
document.getElementById('notifList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-read-notif]');
  if (!btn) return;
  const nid = btn.dataset.readNotif;
  await api.markNotificationRead({ notificationId: nid });
  const target = state.bootstrap.notifications.find((n) => n.id === nid);
  if (target) target.isRead = true;
  renderNotificationsModal();
  renderApp();
});

// Desktop permission banner buttons
document.getElementById('btnGrantDesktopPerm').addEventListener('click', () => {
  requestDesktopPermissionInteractive({ silentToast: false });
});
document.getElementById('btnDismissDesktopPerm').addEventListener('click', () => {
  state.desktopBannerDismissed = true;
  updateDesktopPermUI();
});

// Personal settings & password change
document.getElementById('btnOpenSettings').addEventListener('click', () => {
  const u = state.bootstrap.user;
  document.getElementById('prefPopup').checked = u.notifyPopup;
  document.getElementById('prefDesktop').checked = u.notifyDesktop;
  document.getElementById('prefRemindDays').value = String(u.remindDays || 3);
  document.getElementById('pwdCurrent').value = '';
  document.getElementById('pwdNew').value = '';
  updateDesktopPermUI();
  settingsDialog.showModal();
});
document.getElementById('btnCloseSettingsDialog').addEventListener('click', () => settingsDialog.close());
document.getElementById('btnSavePrefs').addEventListener('click', async () => {
  let notifyDesktop = document.getElementById('prefDesktop').checked;
  if (notifyDesktop && typeof Notification !== 'undefined' && Notification.permission === 'default') {
    const perm = await requestDesktopPermissionInteractive({ silentToast: true });
    if (perm !== 'granted') {
      showToast('瀏覽器尚未授權桌面通知，系統已保留啟用偏好並將於授權後生效');
    }
  }
  const res = await api.updatePreferences({
    notifyPopup: document.getElementById('prefPopup').checked,
    notifyDesktop,
    remindDays: Number(document.getElementById('prefRemindDays').value) || 3,
  });
  if (res.user) state.bootstrap.user = res.user;
  updateDesktopPermUI();
  showToast('個人提醒設定已儲存');
});
document.getElementById('btnTestDesktopNotif').addEventListener('click', async () => {
  const perm = await requestDesktopPermissionInteractive({ silentToast: false });
  if (perm === 'granted') {
    try {
      new Notification(`${state.bootstrap?.settings?.deptName || 'DT首頁'} 桌面通知測試`, {
        body: '瀏覽器桌面通知運作正常！作業到期或收到催繳時將會自動提醒你。',
      });
      showToast('已發送測試桌面通知');
    } catch {
      showToast('瀏覽器環境不允許直接建立桌面通知');
    }
  }
});
document.getElementById('btnChangePassword').addEventListener('click', async () => {
  try {
    await api.changePassword(document.getElementById('pwdCurrent').value, document.getElementById('pwdNew').value);
    document.getElementById('pwdCurrent').value = '';
    document.getElementById('pwdNew').value = '';
    showToast('密碼已成功更新！');
  } catch (err) {
    showToast(err.message);
  }
});

// Team tab filters & chase
document.querySelectorAll('[data-team-level]').forEach((b) => {
  b.addEventListener('click', () => {
    state.teamLevel = b.dataset.teamLevel;
    document.querySelectorAll('[data-team-level]').forEach((x) => x.classList.toggle('active', x === b));
    renderApp();
  });
});
document.getElementById('teamGroupFilter').addEventListener('change', (e) => {
  state.teamGroup = e.target.value;
  renderApp();
});
document.getElementById('teamSearch').addEventListener('input', (e) => {
  state.teamSearch = e.target.value;
  renderApp();
});
document.getElementById('teamTaskTbody').addEventListener('click', async (e) => {
  const exp = e.target.closest('[data-expand-team]');
  if (exp) {
    const id = exp.dataset.expandTeam;
    state.expandedTaskIds.has(id) ? state.expandedTaskIds.delete(id) : state.expandedTaskIds.add(id);
    renderApp();
    return;
  }
  const chaseBtn = e.target.closest('[data-send-chase]');
  if (chaseBtn) {
    await withBusyButton(chaseBtn, '發送中…', async () => {
      try {
        const res = await api.sendChase(chaseBtn.dataset.sendChase);
        if (res.bootstrap) state.bootstrap = res.bootstrap;
        renderApp();
        showToast(`已發送催繳通知給 ${res.notifiedCount} 位未完成同仁！`);
      } catch (err) {
        showToast(err.message);
      }
    });
  }
});

document.getElementById('noticeSearch').addEventListener('input', (e) => {
  state.noticeSearch = e.target.value;
  renderApp();
});

// Manage tab actions
document.getElementById('manageQueueList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-rev-task]');
  if (!btn) return;
  const tid = btn.dataset.revTask;
  const uid = btn.dataset.revUser;
  const act = btn.dataset.revAct;
  let reason = '';
  if (act === 'reject') {
    reason = prompt('請輸入退回原因（將通知同仁）：', '資料不完整，請確認後補交');
    if (reason === null) return;
  }
  await withBusyButton(btn, '處理中…', async () => {
    try {
      state.bootstrap = await api.reviewSubmission(tid, uid, act, reason);
      renderApp();
      showToast(act === 'confirm' ? '已核准並通知同仁' : '已退回並發送重交通知');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('btnResetManageTask').addEventListener('click', () => {
  document.getElementById('mTaskEditId').value = '';
  document.getElementById('mTaskTitle').value = '';
  document.getElementById('mTaskDesc').value = '';
  document.getElementById('mTaskDue').value = '';
  document.getElementById('mTaskLinkUrl').value = '';
});

document.getElementById('btnSaveManageTask').addEventListener('click', async (e) => {
  const title = document.getElementById('mTaskTitle').value.trim();
  if (!title) return showToast('請輸入作業名稱');
  await withBusyButton(e.currentTarget, '發布中…', async () => {
    try {
      state.bootstrap = await api.createTask({
        title,
        desc: document.getElementById('mTaskDesc').value.trim(),
        taskType: document.getElementById('mTaskType').value,
        cycle: document.getElementById('mTaskCycle').value.trim(),
        trackerLevel: document.getElementById('mTaskLevel').value,
        targetGroup: document.getElementById('mTaskTargetGroup').value,
        targetTeam: document.getElementById('mTaskTargetTeam').value,
        dueDate: fromDatetimeLocal(document.getElementById('mTaskDue').value),
        linkUrl: document.getElementById('mTaskLinkUrl').value.trim(),
      });
      document.getElementById('btnResetManageTask').click();
      renderApp();
      showToast('新作業已發布，並已自動發送通知給適用成員！');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('btnSaveManageNotice').addEventListener('click', async (e) => {
  const title = document.getElementById('mNoticeTitle').value.trim();
  if (!title) return showToast('請輸入公告標題');
  await withBusyButton(e.currentTarget, '發布中…', async () => {
    try {
      state.bootstrap = await api.createAnnouncement({
        title,
        category: document.getElementById('mNoticeCategory').value,
        pinned: document.getElementById('mNoticePinned').checked,
        content: document.getElementById('mNoticeContent').value.trim(),
      });
      document.getElementById('mNoticeTitle').value = '';
      document.getElementById('mNoticeContent').value = '';
      document.getElementById('mNoticePinned').checked = false;
      renderApp();
      showToast('公告已發布');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('btnSaveManageLink').addEventListener('click', async (e) => {
  const title = document.getElementById('mLinkTitle').value.trim();
  if (!title) return showToast('請輸入連結名稱');
  await withBusyButton(e.currentTarget, '新增中…', async () => {
    try {
      state.bootstrap = await api.createLink({
        title,
        subtitle: document.getElementById('mLinkSub').value.trim(),
        type: document.getElementById('mLinkType').value,
        url: document.getElementById('mLinkUrl').value.trim() || '#',
      });
      document.getElementById('mLinkTitle').value = '';
      document.getElementById('mLinkSub').value = '';
      document.getElementById('mLinkUrl').value = '';
      renderApp();
      showToast('常用連結已新增');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('btnCloseCreateUser').addEventListener('click', () => createUserDialog.close());
document.getElementById('btnCancelCreateUser').addEventListener('click', () => createUserDialog.close());
document.getElementById('createUserForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const groupName = document.getElementById('uNewGroup').value.trim() || '未分組';
  const teamName = document.getElementById('uNewTeam').value.trim();
  const role = document.getElementById('uNewRole').value;
  const saveBtn = document.getElementById('btnCreateUser');
  await withBusyButton(saveBtn, '建立中…', async () => {
    try {
      state.bootstrap = await api.createUser({
        username: document.getElementById('uNewUsername').value.trim(),
        displayName: document.getElementById('uNewName').value.trim(),
        groupName,
        teamName,
        role,
        password: document.getElementById('uNewPassword').value,
      });
      if (role !== 'admin') {
        state.selectedOrgGroup = groupName;
        state.adminUserGroup = 'all';
        state.adminUserTeam = 'all';
        state.adminUserSearch = '';
        document.getElementById('adminUserSearch').value = '';
      }
      createUserDialog.close();
      renderApp();
      showToast('已建立成員並立即更新組織圖！');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('btnOpenCreateUser').addEventListener('click', () => {
  const defaultGroup = state.selectedOrgGroup !== 'all' ? state.selectedOrgGroup : '技術group 1';
  openCreateUserModal({
    groupName: defaultGroup,
    role: 'member',
    title: '新增部門成員',
    hint: '可選擇任意層級（Member / Team Leader / Group Leader / 部門長），並自由輸入既有或全新 Group／Team。',
  });
});

document.getElementById('btnOrgQuickAddGroup').addEventListener('click', () => {
  openCreateUserModal({
    groupName: '',
    teamName: '',
    role: 'group_leader',
    title: '新增 Group（建立新群組與 Group Leader）',
    hint: '請在「所屬 Group」輸入新群組名稱（例如：技術group 7），並填寫首位 Group Leader 資料，送出後組織圖會自動新增該 Group！',
    focusField: 'uNewGroup',
  });
});

document.getElementById('teamSubGroupFilter').addEventListener('change', (e) => {
  state.teamSubGroup = e.target.value;
  if (state.bootstrap) renderTeamTab(state.bootstrap.user.role !== 'member');
});

document.getElementById('adminUserGroupFilter').addEventListener('change', (e) => {
  state.adminUserGroup = e.target.value;
  if (state.bootstrap) renderManageTab();
});

document.getElementById('adminUserTeamFilter').addEventListener('change', (e) => {
  state.adminUserTeam = e.target.value;
  if (state.bootstrap) renderManageTab();
});

document.getElementById('adminUserSearch').addEventListener('input', (e) => {
  state.adminUserSearch = e.target.value;
  if (state.bootstrap) renderManageTab();
});

document.getElementById('btnOrgViewChart').addEventListener('click', () => {
  state.orgViewMode = 'chart';
  if (state.bootstrap) renderManageTab();
});

document.getElementById('btnOrgViewTable').addEventListener('click', () => {
  state.orgViewMode = 'table';
  if (state.bootstrap) renderManageTab();
});

document.getElementById('orgChartWrap').addEventListener('click', (e) => {
  const tabBtn = e.target.closest('[data-select-org-group]');
  if (tabBtn) {
    state.selectedOrgGroup = tabBtn.dataset.selectOrgGroup;
    state.adminUserGroup = 'all';
    state.adminUserTeam = 'all';
    state.adminUserSearch = '';
    document.getElementById('adminUserSearch').value = '';
    if (state.bootstrap) renderManageTab();
    return;
  }

  const addBtn = e.target.closest('[data-quick-add-role]');
  if (addBtn) {
    const role = addBtn.dataset.quickAddRole || 'member';
    const groupName = addBtn.dataset.quickAddGroup || '';
    const teamName = addBtn.dataset.quickAddTeam || '';
    const mode = addBtn.dataset.quickAddMode || '';
    if (mode === 'team') {
      openCreateUserModal({
        groupName,
        teamName: '',
        role: 'leader',
        title: `於「${groupName}」新增 Team 與 Team Leader`,
        hint: '請輸入新組別名稱（例如：第6組）與該組 Team Leader 資料，建立後會自動在組織圖多出一個 Team 欄位。',
        focusField: 'uNewTeam',
      });
    } else if (role === 'admin') {
      openCreateUserModal({
        groupName,
        teamName,
        role: 'admin',
        title: '新增部門長（管理員）',
        hint: '建立新的部門長／系統管理員帳號，將顯示於組織圖最頂層。',
      });
    } else if (role === 'group_leader') {
      openCreateUserModal({
        groupName,
        teamName: '',
        role: 'group_leader',
        title: `於「${groupName}」新增 Group Leader`,
        hint: `建立「${groupName}」的 Group Leader，統管該 Group 底下所有 Team。`,
      });
    } else if (role === 'leader') {
      openCreateUserModal({
        groupName,
        teamName,
        role: 'leader',
        title: `指派「${groupName} / ${teamName}」Team Leader`,
        hint: `建立「${groupName} / ${teamName}」的 Team Leader。`,
      });
    } else {
      openCreateUserModal({
        groupName,
        teamName,
        role: 'member',
        title: `於「${groupName} / ${teamName}」新增 Member`,
        hint: `新成員將直接掛載於「${groupName} / ${teamName}」的垂直樹幹下方。`,
      });
    }
    return;
  }

  const editMemberBtn = e.target.closest('[data-edit-user]');
  if (editMemberBtn) {
    openEditUserModal(editMemberBtn.dataset.editUser);
  }
});

document.getElementById('viewAuditGroupFilter').addEventListener('change', (e) => {
  state.auditGroupFilter = e.target.value;
  renderViewAuditBody();
});

document.getElementById('adminUserTbody').addEventListener('click', async (e) => {
  const editBtn = e.target.closest('[data-edit-user]');
  if (editBtn) {
    openEditUserModal(editBtn.dataset.editUser);
    return;
  }
  const btn = e.target.closest('[data-toggle-user]');
  if (!btn) return;
  try {
    state.bootstrap = await api.toggleUserActive(btn.dataset.toggleUser, btn.dataset.nextActive === '1');
    renderApp();
    showToast('帳號狀態已更新');
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('btnCloseEditUser').addEventListener('click', () => editUserDialog.close());
document.getElementById('btnCancelEditUser').addEventListener('click', () => editUserDialog.close());
document.getElementById('editUserForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const uid = state.editingUserId;
  if (!uid) return;
  const displayName = document.getElementById('euDisplayName').value.trim();
  if (!displayName) return showToast('請填寫成員姓名');
  const payload = {
    displayName,
    groupName: document.getElementById('euGroupName').value.trim() || '未分組',
    teamName: document.getElementById('euTeamName').value.trim(),
    role: document.getElementById('euRole').value,
    active: document.getElementById('euActive').value === '1',
  };
  const resetPassword = document.getElementById('euResetPassword').value;
  if (resetPassword) payload.resetPassword = resetPassword;

  const saveBtn = document.getElementById('btnSaveEditUser');
  await withBusyButton(saveBtn, '儲存中…', async () => {
    try {
      state.bootstrap = await api.updateUser(uid, payload);
      if (payload.role !== 'admin') state.selectedOrgGroup = payload.groupName;
      editUserDialog.close();
      renderApp();
      showToast('已更新部門成員資料！');
    } catch (err) {
      showToast(err.message);
    }
  });
});

/* ===== VIEW TRACKING & AUDIT MODALS ===== */
document.getElementById('appShell').addEventListener('click', async (e) => {
  const deleteBtn = e.target.closest('[data-delete-content]');
  if (deleteBtn) {
    const type = deleteBtn.dataset.deleteContent;
    const id = deleteBtn.dataset.deleteId;
    const label = itemTypeLabel(type);
    if (!confirm(`確定要刪除這筆「${label}」嗎？刪除後將無法復原，對應的瀏覽紀錄也會一併清除。`)) return;
    await withBusyButton(deleteBtn, '刪除中…', async () => {
      try {
        if (type === 'task') state.bootstrap = await api.deleteTask(id);
        else if (type === 'announcement') state.bootstrap = await api.deleteAnnouncement(id);
        else if (type === 'link') state.bootstrap = await api.deleteLink(id);
        renderApp();
        showToast(`已刪除該筆${label}`);
      } catch (err) {
        showToast(err.message);
      }
    });
    return;
  }

  const editBtn = e.target.closest('[data-edit-content]');
  if (editBtn) {
    openEditContentModal(editBtn.dataset.editContent, editBtn.dataset.editId);
    return;
  }

  const auditBtn = e.target.closest('[data-open-audit]');
  if (auditBtn) {
    openViewAuditModal(auditBtn.dataset.openAudit, auditBtn.dataset.auditId);
    return;
  }

  const taskBtn = e.target.closest('[data-view-task]');
  if (taskBtn) {
    await openTaskDetailModal(taskBtn.dataset.viewTask);
    return;
  }

  const noticeBtn = e.target.closest('[data-read-announcement]');
  if (noticeBtn) {
    const id = noticeBtn.dataset.readAnnouncement;
    if (state.expandedNoticeIds.has(id)) {
      state.expandedNoticeIds.delete(id);
      renderApp();
    } else {
      state.expandedNoticeIds.add(id);
      const view = await trackItemView('announcement', id, { silent: true });
      if (!view) renderApp();
      else showToast(view.viewCount === 1 ? '已記錄你閱讀此公告' : `已更新閱讀紀錄（共 ${view.viewCount} 次）`);
    }
    return;
  }

  const copyLinkBtn = e.target.closest('[data-copy-link]');
  if (copyLinkBtn) {
    const id = copyLinkBtn.dataset.copyLink;
    const link = (state.bootstrap?.links || []).find((x) => x.id === id);
    await trackItemView('link', id, { silent: true });
    const rawUrl = link?.url || '#';
    if (!rawUrl || rawUrl === '#') {
      showToast('已記錄點閱（此資料夾／檔案尚未設定路徑或連結）');
      return;
    }
    const copied = await copyTextToClipboard(rawUrl);
    showToast(copied ? `已複製連結：${rawUrl}` : `請手動複製：${rawUrl}`);
    return;
  }

  const linkEl = e.target.closest('[data-click-link]');
  if (linkEl) {
    const id = linkEl.dataset.clickLink;
    const isPlaceholder = linkEl.tagName === 'BUTTON';
    const view = await trackItemView('link', id, { silent: true });
    if (isPlaceholder) {
      showToast('已記錄點閱（此連結尚未設定實際網址）');
    } else if (view && view.viewCount === 1) {
      showToast('已記錄你的連結點閱');
    }
  }
});

document.querySelectorAll('[data-view-filter]').forEach((b) => {
  b.addEventListener('click', () => {
    state.manageViewFilter = b.dataset.viewFilter;
    document.querySelectorAll('[data-view-filter]').forEach((x) => x.classList.toggle('active', x === b));
    if (state.bootstrap) renderManageTab();
  });
});

taskDetailDialog.addEventListener('close', () => stopTaskDetailTimer());
document.getElementById('btnCloseTaskDetail').addEventListener('click', () => taskDetailDialog.close());
document.getElementById('btnTaskDetailOk').addEventListener('click', () => taskDetailDialog.close());
document.getElementById('btnTaskDetailViews').addEventListener('click', () => {
  const tid = state.detailTaskId;
  taskDetailDialog.close();
  if (tid) openViewAuditModal('task', tid);
});
document.getElementById('btnTaskDetailSubmit').addEventListener('click', () => {
  const tid = state.detailTaskId;
  if (!tid) return;
  if (getTaskViewedSeconds(tid) < MIN_VIEW_SECONDS) {
    showToast(`請先詳閱作業說明滿 ${MIN_VIEW_SECONDS} 秒後再回報繳交`);
    return;
  }
  taskDetailDialog.close();
  openSubmitDialog(tid);
});

document.getElementById('btnCloseViewAudit').addEventListener('click', () => viewAuditDialog.close());
document.getElementById('btnViewAuditOk').addEventListener('click', () => viewAuditDialog.close());
document.getElementById('btnCopyUnviewed').addEventListener('click', async () => {
  const ctx = state.auditContext;
  if (!ctx || !ctx.summary.unviewed.length) return;
  const names = ctx.summary.unviewed.map((m) => `${m.displayName}（${orgLabel(m)}）`).join('、');
  const text = `【尚未瀏覽名單】${itemTypeLabel(ctx.itemType)}「${ctx.title}」\n尚未點閱（${ctx.summary.unviewed.length} 人）：${names}`;
  try {
    await navigator.clipboard.writeText(text);
    showToast('已複製尚未瀏覽名單！');
  } catch {
    showToast(`尚未瀏覽：${names}`);
  }
});

document.getElementById('btnCloseEditContent').addEventListener('click', () => editContentDialog.close());
document.getElementById('btnCancelEditContent').addEventListener('click', () => editContentDialog.close());
document.getElementById('editContentForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const target = state.editingTarget;
  if (!target) return;
  const saveBtn = document.getElementById('btnSaveEditContent');

  await withBusyButton(saveBtn, '儲存中…', async () => {
    try {
      if (target.itemType === 'task') {
        const title = document.getElementById('eTaskTitle').value.trim();
        if (!title) return showToast('請輸入作業名稱');
        const taskType = document.getElementById('eTaskType').value;
        state.bootstrap = await api.updateTask(target.itemId, {
          title,
          taskType,
          cycle: document.getElementById('eTaskCycle').value.trim() || (taskType === 'once' ? '單次' : '每月'),
          trackerLevel: document.getElementById('eTaskLevel').value,
          targetGroup: document.getElementById('eTaskGroup').value,
          targetTeam: document.getElementById('eTaskTeam').value,
          dueDate: fromDatetimeLocal(document.getElementById('eTaskDue').value),
          desc: document.getElementById('eTaskDesc').value.trim(),
          linkUrl: document.getElementById('eTaskLinkUrl').value.trim(),
        });
      } else if (target.itemType === 'announcement') {
        const title = document.getElementById('eNoticeTitle').value.trim();
        if (!title) return showToast('請輸入公告標題');
        state.bootstrap = await api.updateAnnouncement(target.itemId, {
          title,
          category: document.getElementById('eNoticeCategory').value,
          pinned: document.getElementById('eNoticePinned').checked,
          content: document.getElementById('eNoticeContent').value.trim(),
        });
      } else if (target.itemType === 'link') {
        const title = document.getElementById('eLinkTitle').value.trim();
        if (!title) return showToast('請輸入連結名稱');
        state.bootstrap = await api.updateLink(target.itemId, {
          title,
          subtitle: document.getElementById('eLinkSub').value.trim(),
          type: document.getElementById('eLinkType').value,
          url: document.getElementById('eLinkUrl').value.trim() || '#',
        });
      }
      editContentDialog.close();
      renderApp();
      showToast('已更新內容並註記編輯時間！');
    } catch (err) {
      showToast(err.message);
    }
  });
});

/* ===== CUSTOMIZABLE SITE DISPLAY TEXT EVENTS (PLAN 1 + PLAN 2) ===== */
document.getElementById('btnToggleTextEdit').addEventListener('click', () => {
  const next = !state.textEditMode;
  setTextEditMode(next);
  showToast(next ? '已開啟「編輯文字模式」：直接點擊帶虛線框的文字即可修改' : '已退出編輯文字模式');
});

document.getElementById('btnEnterInlineTextEdit').addEventListener('click', () => {
  setTextEditMode(true);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  showToast('已開啟「編輯文字模式」：直接點擊帶虛線框的文字即可修改');
});

document.getElementById('btnExitTextEdit').addEventListener('click', () => {
  setTextEditMode(false);
  showToast('已退出編輯文字模式');
});

document.getElementById('appShell').addEventListener(
  'click',
  (e) => {
    if (!state.textEditMode || state.bootstrap?.user?.role !== 'admin') return;
    const target = e.target.closest('[data-site-text]');
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    openQuickTextEditModal(target.dataset.siteText);
  },
  true
);

document.getElementById('btnCloseQuickTextEdit').addEventListener('click', () => quickTextEditDialog.close());
document.getElementById('btnCancelQuickTextEdit').addEventListener('click', () => quickTextEditDialog.close());

document.getElementById('btnQuickTextReset').addEventListener('click', () => {
  const key = state.quickEditTextKey;
  const field = key ? SITE_TEXT_MAP[key] : null;
  if (!field) return;
  const input = document.getElementById('quickTextInput');
  input.value = field.defaultValue;
  input.focus();
  showToast(`已填入「${field.label}」預設文字，點「套用並儲存」生效`);
});

document.getElementById('siteTextFormBody').addEventListener('input', () => {
  state.siteTextDirty = true;
});

document.getElementById('quickTextEditForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const key = state.quickEditTextKey;
  const field = key ? SITE_TEXT_MAP[key] : null;
  if (!field) return;
  const val = document.getElementById('quickTextInput').value.trim();
  if (field.required && !val) return showToast(`請填寫${field.label}`);
  const saveBtn = document.getElementById('btnSaveQuickTextEdit');

  await withBusyButton(saveBtn, '儲存中…', async () => {
    try {
      state.bootstrap = await api.updateSettings({ [key]: val });
      state.siteTextDirty = false;
      quickTextEditDialog.close();
      renderApp();
      renderAdminSiteTextForm(state.bootstrap.settings);
      showToast(`已更新「${field.label}」！`);
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('siteTextForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {};
  document.querySelectorAll('[data-site-text-input]').forEach((input) => {
    const key = input.dataset.siteTextInput;
    if (key && SITE_TEXT_MAP[key]) {
      payload[key] = input.value.trim();
    }
  });
  const saveBtn = document.getElementById('btnSaveAllSiteText');

  await withBusyButton(saveBtn, '儲存中…', async () => {
    try {
      state.bootstrap = await api.updateSettings(payload);
      state.siteTextDirty = false;
      renderApp();
      renderAdminSiteTextForm(state.bootstrap.settings);
      showToast('已儲存全部網站顯示文字設定！');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('btnResetSiteText').addEventListener('click', async () => {
  if (!confirm('確定要將全站所有自訂顯示文字恢復為系統預設值？')) return;
  const btn = document.getElementById('btnResetSiteText');

  await withBusyButton(btn, '恢復中…', async () => {
    try {
      state.bootstrap = await api.updateSettings({ reset: true });
      state.siteTextDirty = false;
      renderApp();
      renderAdminSiteTextForm(state.bootstrap.settings);
      showToast('已一鍵恢復全部預設文字！');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('btnExportSiteText').addEventListener('click', () => {
  const txt = getEffectiveSiteText();
  const exported = { _schema: 'dt-portal-site-text-v1', exportedAt: new Date().toISOString(), texts: {} };
  for (const f of SITE_TEXT_SCHEMA) {
    exported.texts[f.key] = txt[f.key] ?? f.defaultValue;
  }
  const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `site-text-settings-${todayDate()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('已匯出網站顯示文字設定檔（JSON）！');
});

document.getElementById('btnImportSiteText').addEventListener('click', () => {
  document.getElementById('siteTextImportInput').click();
});

document.getElementById('siteTextImportInput').addEventListener('change', async (e) => {
  const input = e.target;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const raw = await file.text();
    const parsed = JSON.parse(raw);
    const source = parsed && typeof parsed === 'object' && parsed.texts && typeof parsed.texts === 'object' ? parsed.texts : parsed;
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      throw new Error('JSON 格式不正確');
    }
    const filtered = {};
    let count = 0;
    for (const f of SITE_TEXT_SCHEMA) {
      if (typeof source[f.key] === 'string') {
        filtered[f.key] = source[f.key].trim();
        count += 1;
      }
    }
    if (count === 0) throw new Error('檔案中找不到可匯入的網站文字欄位');
    state.bootstrap = await api.updateSettings(filtered);
    state.siteTextDirty = false;
    renderApp();
    renderAdminSiteTextForm(state.bootstrap.settings);
    showToast(`已成功匯入並套用 ${count} 項網站文字設定！`);
  } catch (err) {
    showToast(`匯入失敗：${err.message}`);
  } finally {
    input.value = '';
  }
});

/* ===== STARTUP ===== */
(async () => {
  const mode = await api.detectMode();
  const strip = document.getElementById('modeStrip');
  const stripText = document.getElementById('modeStripText');
  strip.classList.remove('hidden');

  if (mode === 'server') {
    stripText.textContent = '公司內網伺服器模式｜自有 SQLite 資料庫與獨立帳號認證（不連外網）';
    document.getElementById('demoAccountsBox').classList.add('hidden');
    document.getElementById('btnResetDemo').classList.add('hidden');
  } else {
    strip.classList.add('mode-strip--demo');
    stripText.textContent =
      globalThis.location?.protocol === 'file:'
        ? '本地離線單機模式（直接開啟 index.html）｜資料存於本機瀏覽器；多人同步請雙擊「啟動本地伺服器.bat」'
        : 'GitHub Pages 線上體驗模式｜無外網後端時自動以本機儲存模擬；內網部署請執行 npm start 或 Docker';
    document.getElementById('demoAccountsBox').classList.remove('hidden');
    document.getElementById('btnResetDemo').classList.remove('hidden');
  }

  const existing = await api.bootstrap();
  if (existing) {
    enterAuthenticatedView(existing, { triggerReminder: true });
  } else {
    enterLoginView();
  }
})();
})();
