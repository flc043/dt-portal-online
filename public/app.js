/**
 * 技術部作業平台前端主程式 (public/app.js)
 *
 * 【這支檔案在做什麼】
 * - 驅動日系簡約單頁應用：登入流程、左側 5 大專注分頁（我的作業／團隊進度／公告與連結／部門組織圖／審核與管理）、
 *   四層樹狀組織圖與獨立 3 級網頁權限設定（1=僅瀏覽、2=可新增內容、3=可管理網頁）、10 秒詳閱門檻、
 *   自動跳出繳交提醒與瀏覽器桌面通知、項目點閱紀錄與雙模式網站顯示文字編輯器。
 * - 採經典 defer IIFE，嚴格遵守 CSP（零 inline style、零 inline event handler、零 var）。
 */

(() => {
  'use strict';

  const { PortalApiClient } = globalThis.DTPortalApi;
  const api = new PortalApiClient();
  const { SCHEMA: SITE_TEXT_SCHEMA, SCHEMA_MAP: SITE_TEXT_MAP, DEFAULT_TEXT: DEFAULT_SITE_TEXT } = globalThis.DTPortalSiteText;

  const MIN_VIEW_SECONDS = 10;

  const state = {
    boot: null,
    activeTab: 'my',
    infoSubTab: 'announcements',
    myFilter: 'all',
    teamGroupFilter: 'all',
    expandedTeamTasks: new Set(),
    orgViewMode: 'tree',
    selectedOrgGroup: '技術group 1',
    userSearch: '',
    textEditMode: false,
    siteTextDirty: false,
    detailTaskId: null,
    detailTimer: null,
    detailRemaining: MIN_VIEW_SECONDS,
    pollTimer: null,
    reminderShownThisSession: false,
    searchScope: 'all',
    searchQuery: '',
    searchResults: [],
    searchSelectedIdx: 0,
    taskOrgStatusTaskId: null,
    taskOrgStatusGroup: '技術group 1',
    importParsedRows: [],
  };

  const $ = (id) => document.getElementById(id);

  // =========================================================================
  // 通用輔助函式（權限、標籤、XSS 防護、日期格式化）
  // =========================================================================

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function permLevelOf(u) {
    return Number(u?.permissionLevel ?? 1);
  }

  function isSuperAdmin(u) {
    return permLevelOf(u) >= 4;
  }

  function isWebAdmin(u) {
    return permLevelOf(u) >= 3;
  }

  function canCreateContent(u) {
    return permLevelOf(u) >= 2;
  }

  function roleLabel(role) {
    if (role === 'dept_head') return '部門長';
    if (role === 'group_leader') return 'Group Leader';
    if (role === 'leader') return 'Team Leader';
    return 'Member';
  }

  function permLabelShort(level) {
    const n = Number(level ?? 1);
    if (n >= 4) return '最高權限';
    if (n === 3) return '管理網頁';
    if (n === 2) return '可新增';
    return '瀏覽';
  }

  function permLabelFull(level) {
    const n = Number(level ?? 1);
    if (n >= 4) return '權限 4・最高權限（模板編輯）';
    if (n === 3) return '權限 3・網頁管理';
    if (n === 2) return '權限 2・可新增內容';
    return '權限 1・僅瀏覽';
  }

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

  function siteText(key) {
    const s = state.boot?.settings || {};
    const val = s[key];
    return val !== undefined && val !== '' ? val : (DEFAULT_SITE_TEXT[key] || '');
  }

  function toast(msg, type = 'info') {
    const stack = $('toastStack');
    if (!stack) return;
    const el = document.createElement('div');
    el.className = `toast${type === 'error' ? ' toast--error' : ''}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  function formatDue(dueStr) {
    if (!dueStr) return '無截止日';
    return String(dueStr).replace('T', ' ').slice(0, 16);
  }

  function getDueStatus(task, sub) {
    if (sub?.status === 'confirmed') return { key: 'confirmed', label: '已完成', badge: 'badge--matcha', dot: 'dot--matcha' };
    if (sub?.status === 'pending') return { key: 'pending', label: '待審核', badge: 'badge--indigo', dot: 'dot--indigo' };
    if (sub?.status === 'rejected') return { key: 'rejected', label: '已退回', badge: 'badge--vermilion', dot: 'dot--vermilion' };
    if (!task.dueDate) return { key: 'todo', label: '待繳交', badge: 'badge--ochre', dot: 'dot--ochre' };
    const diffMs = new Date(task.dueDate).getTime() - Date.now();
    if (diffMs < 0) return { key: 'overdue', label: '已逾期', badge: 'badge--vermilion', dot: 'dot--vermilion' };
    const remindDays = Number(state.boot?.user?.remindDays ?? 3);
    if (diffMs <= remindDays * 86400000) return { key: 'soon', label: '即將截止', badge: 'badge--vermilion', dot: 'dot--vermilion' };
    return { key: 'todo', label: '待繳交', badge: 'badge--ochre', dot: 'dot--ochre' };
  }

  function openDialog(id) {
    const dlg = $(id);
    if (dlg && !dlg.open) dlg.showModal();
  }

  function closeDialog(id) {
    const dlg = $(id);
    if (dlg && dlg.open) dlg.close();
  }

  function stopReadTimer() {
    if (state.detailTimer) {
      clearInterval(state.detailTimer);
      state.detailTimer = null;
    }
  }

  function applySiteTexts(settingsObj) {
    const merged = { ...DEFAULT_SITE_TEXT, ...(settingsObj || {}) };
    document.querySelectorAll('[data-site-text]').forEach((el) => {
      const key = el.getAttribute('data-site-text');
      if (key && merged[key] !== undefined) {
        el.textContent = merged[key];
      }
    });
    document.title = merged.loginTitle || merged.deptName || '技術部作業平台';
  }

  function resetTransientUIState() {
    stopReadTimer();
    state.activeTab = 'my';
    state.infoSubTab = 'announcements';
    state.myFilter = 'all';
    state.teamGroupFilter = 'all';
    state.expandedTeamTasks.clear();
    state.orgViewMode = 'tree';
    state.userSearch = '';
    state.textEditMode = false;
    state.siteTextDirty = false;
    state.reminderShownThisSession = false;
    state.searchQuery = '';
    state.searchResults = [];
    state.taskOrgStatusTaskId = null;
    state.importParsedRows = [];
    document.body.classList.remove('is-text-edit-mode');
    $('textEditBanner').hidden = true;
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  }

  function getGroupList(users) {
    const set = new Set();
    for (const u of users || []) {
      if (u.role === 'dept_head') continue;
      if (u.groupName && u.groupName !== '技術部') set.add(u.groupName);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true }));
  }

  function getTeamListForGroup(users, groupName) {
    const set = new Set();
    for (const u of users || []) {
      if (u.groupName === groupName && u.teamName) set.add(u.teamName);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true }));
  }

  function populateOrgDatalists(users) {
    const groups = getGroupList(users);
    const teams = new Set(['第1組', '第2組', '第3組', '第4組', '第5組']);
    for (const u of users || []) {
      if (u.teamName) teams.add(u.teamName);
    }
    $('orgGroupDatalist').innerHTML = groups.map((g) => `<option value="${esc(g)}"></option>`).join('');
    $('orgTeamDatalist').innerHTML = Array.from(teams).map((t) => `<option value="${esc(t)}"></option>`).join('');
  }

  function viewsFor(itemType, itemId) {
    return (state.boot?.views || []).filter((v) => v.itemType === itemType && v.itemId === itemId);
  }

  function mergeRecordedView(view) {
    if (!view || !state.boot) return;
    if (!Array.isArray(state.boot.views)) state.boot.views = [];
    const idx = state.boot.views.findIndex(
      (v) => v.itemType === view.itemType && v.itemId === view.itemId && v.userId === view.userId
    );
    if (idx >= 0) state.boot.views[idx] = view;
    else state.boot.views.unshift(view);
  }

  function memberById(uid) {
    const pool = state.boot?.allUsers || state.boot?.members || [];
    return pool.find((m) => m.id === uid) || null;
  }

  // =========================================================================
  // 主畫面渲染調度
  // =========================================================================

  function switchTab(tab) {
    const user = state.boot?.user;
    if (tab === 'manage' && !canCreateContent(user)) tab = 'my';
    if (tab === 'org' && !isWebAdmin(user)) tab = 'my';
    state.activeTab = tab;

    document.querySelectorAll('.jp-nav-item[data-tab]').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('is-active', panel.id === `tab-${tab}`);
    });
  }

  function renderApp() {
    const boot = state.boot;
    if (!boot || !boot.user) return;
    const { user, settings } = boot;

    applySiteTexts(settings);

    const today = new Date();
    $('todayDateLabel').textContent = `${today.getFullYear()} 年 ${today.getMonth() + 1} 月 ${today.getDate()} 日`;

    // 側邊欄個人身分與權限徽章
    $('userNameText').textContent = user.displayName;
    const loc = [user.groupName, user.teamName].filter(Boolean).join(' / ');
    $('userTeamText').textContent = `${loc} ・ ${roleLabel(user.role)}`;

    const canManageContent = canCreateContent(user);
    const webAdmin = isWebAdmin(user);
    const superAdmin = isSuperAdmin(user);

    const roleBadge = $('userRoleBadge');
    roleBadge.textContent = permLabelFull(user.permissionLevel);
    roleBadge.className = `perm-pill ${superAdmin ? 'perm-pill--super' : webAdmin ? 'perm-pill--admin' : canManageContent ? 'perm-pill--editor' : ''}`;

    const modeTag = boot.mode === 'demo' ? '展示模式' : '';
    $('footerMeta').textContent = `${settings.deptName || '技術部'} · v${settings.version || '2.4.0'}${modeTag ? ` · ${modeTag}` : ''}`;

    // 依 4 級權限顯示／隱藏入口：
    // - 權限 4（最高權限）：可編輯全站模板文字與設定權限 4
    // - 權限 3 以上（網頁管理）：可瀏覽與操作部門組織圖、編輯刪除內容、設定權限 1–3
    // - 權限 2 以上（可新增內容）：可進入審核與管理頁
    $('tabBtnOrg').hidden = !webAdmin;
    $('tabBtnManage').hidden = !canManageContent;
    $('btnToggleTextEdit').hidden = !superAdmin;
    $('btnOpenSiteTextDialog').hidden = !superAdmin;
    $('uNewPermOpt4').hidden = !superAdmin;
    $('euPermCard4').hidden = !superAdmin;
    $('searchScopeMemberBtn').hidden = !webAdmin;
    $('orgAdminActions').hidden = !webAdmin;
    $('btnResetDemo').hidden = boot.mode !== 'demo';

    // 通知未讀數
    const unreadCount = (boot.notifications || []).filter((n) => !n.isRead).length;
    $('notifBadge').hidden = unreadCount === 0;
    $('notifBadge').textContent = String(unreadCount);
    $('notifBadgeMobile').hidden = unreadCount === 0;
    $('notifBadgeMobile').textContent = String(unreadCount);

    if ((state.activeTab === 'manage' && !canManageContent) || (state.activeTab === 'org' && !webAdmin)) {
      switchTab('my');
    }

    renderMyTab();
    renderTeamTab();
    renderInfoTab();
    if (webAdmin) {
      renderOrgTab();
    } else {
      $('orgGroupTabs').innerHTML = '';
      $('orgChartWrap').innerHTML = '';
      $('usersTableBody').innerHTML = '';
    }
    if (canManageContent) renderManageTab();

    // 首次登入自動提醒
    if (!state.reminderShownThisSession && user.notifyPopup) {
      state.reminderShownThisSession = true;
      checkAndShowAutoReminder();
    }
  }

  // =========================================================================
  // 頁 1：我的作業
  // =========================================================================

  function getMyApplicableTasks() {
    const boot = state.boot;
    if (!boot) return [];
    const uid = boot.user.id;
    return (boot.tasks || []).filter((t) => (t.applicableUserIds || []).includes(uid));
  }

  function renderMyTab() {
    const tasks = getMyApplicableTasks();
    const uid = state.boot.user.id;

    let todoCount = 0;
    let urgentCount = 0;
    const enriched = tasks.map((t) => {
      const sub = (t.submissions || []).find((s) => s.userId === uid) || null;
      const st = getDueStatus(t, sub);
      const isDone = st.key === 'confirmed' || st.key === 'pending';
      if (!isDone) {
        todoCount++;
        if (st.key === 'overdue' || st.key === 'soon' || st.key === 'rejected') urgentCount++;
      }
      return { task: t, sub, st, isDone };
    });

    $('badgeMyTodo').hidden = todoCount === 0;
    $('badgeMyTodo').textContent = String(todoCount);

    const summaryEl = $('mySummaryLine');
    if (todoCount === 0) {
      summaryEl.textContent = '目前沒有待繳交的作業，所有項目皆已完成。';
    } else if (urgentCount > 0) {
      summaryEl.textContent = `目前有 ${todoCount} 件待處理，其中 ${urgentCount} 件已逾期、即將截止或需補交。`;
    } else {
      summaryEl.textContent = `目前有 ${todoCount} 件待處理作業，請點擊項目詳閱滿 10 秒後回報。`;
    }

    const filtered = enriched.filter((item) => {
      if (state.myFilter === 'todo') return !item.isDone;
      if (state.myFilter === 'done') return item.isDone;
      return true;
    });

    const wrap = $('myTasksList');
    if (filtered.length === 0) {
      wrap.innerHTML = '<div class="empty-state">目前沒有符合篩選條件的作業。</div>';
      return;
    }

    wrap.innerHTML = filtered
      .map(({ task, st, isDone }) => {
        const scopeText = task.targetGroup === 'all'
          ? '全體技術部'
          : `${task.targetGroup}${task.targetTeam && task.targetTeam !== 'all' ? ` / ${task.targetTeam}` : ''}`;
        const linkHint = task.linkUrl ? ' ・ 附作業連結（詳情內開啟）' : '';
        const editTag = task.updatedAt ? ` ・ 已編輯` : '';
        return `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title-line">
                <span class="dot ${st.dot}"></span>
                <span class="list-row-title ${isDone ? 'list-row-title--done' : ''}">${esc(task.title)}</span>
                <span class="badge ${st.badge}">${esc(st.label)}</span>
              </div>
              <p class="list-row-meta">截止：${esc(formatDue(task.dueDate))} ・ 對象：${esc(scopeText)}${esc(linkHint)}${esc(editTag)}</p>
            </div>
            <div class="row-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-open-task="${esc(task.id)}">
                ${isDone ? '檢視紀錄' : '檢視詳情 →'}
              </button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // =========================================================================
  // 頁 2：團隊進度
  // =========================================================================

  function renderTeamTab() {
    const boot = state.boot;
    const me = boot.user;
    const webAdmin = isWebAdmin(me);
    const canSeeAllGroups = webAdmin || me.role === 'dept_head';

    const filterSel = $('teamGroupFilter');
    const groups = getGroupList(boot.members || []);
    if (canSeeAllGroups) {
      filterSel.hidden = false;
      const prev = state.teamGroupFilter;
      filterSel.innerHTML = '<option value="all">全部 Group</option>' + groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
      filterSel.value = groups.includes(prev) ? prev : 'all';
    } else {
      filterSel.hidden = true;
      state.teamGroupFilter = 'all';
    }

    const tasks = boot.tasks || [];
    const wrap = $('teamOverviewList');
    if (tasks.length === 0) {
      wrap.innerHTML = '<div class="jp-card empty-state">目前尚無進行中的追蹤作業。</div>';
      return;
    }

    const html = tasks
      .map((t) => {
        let applicable = (t.applicableUserIds || []).map((id) => memberById(id)).filter((m) => m && m.active);
        if (canSeeAllGroups && state.teamGroupFilter !== 'all') {
          applicable = applicable.filter((m) => m.groupName === state.teamGroupFilter);
        } else if (!canSeeAllGroups) {
          applicable = applicable.filter((m) => {
            if (m.groupName !== me.groupName) return false;
            if (me.role !== 'group_leader' && me.teamName && m.teamName !== me.teamName) return false;
            return true;
          });
        }

        const subMap = new Map((t.submissions || []).map((s) => [s.userId, s]));
        const confirmed = applicable.filter((m) => subMap.get(m.id)?.status === 'confirmed');
        const missing = applicable.filter((m) => subMap.get(m.id)?.status !== 'confirmed');
        const total = applicable.length;
        const pct = total > 0 ? Math.round((confirmed.length / total) * 100) : 0;
        const chaseTargets = missing.filter((m) => isSubordinateOf(me, m));
        const isExpanded = state.expandedTeamTasks.has(t.id);
        const viewCount = viewsFor('task', t.id).length;

        const canEditTask = webAdmin;
        const canDeleteTask = webAdmin || (canCreateContent(me) && t.createdBy === me.id);

        return `
          <div class="jp-card progress-card">
            <div class="progress-head">
              <div>
                <div class="list-row-title-line">
                  <span class="list-row-title">${esc(t.title)}</span>
                  <span class="badge badge--neutral">${esc(t.cycle || '例行')}</span>
                </div>
                <p class="list-row-meta">截止：${esc(formatDue(t.dueDate))} ・ 已瀏覽 ${viewCount} 人${t.updatedAt ? ` ・ 編輯於 ${esc(t.updatedAt)}` : ''}</p>
              </div>
              <div class="progress-ratio">
                <div class="progress-num">${confirmed.length} / ${total}</div>
                <div class="progress-pct">${pct}% 已完成</div>
              </div>
            </div>

            <progress class="jp-progress ${pct === 100 ? 'jp-progress--done' : ''}" max="100" value="${pct}"></progress>

            <div class="progress-foot">
              <span>${missing.length === 0 ? '全數完成' : `尚有 ${missing.length} 人未完成`}</span>
              <div class="row-actions">
                <button type="button" class="btn btn-ghost btn-xs" data-open-task-org="${esc(t.id)}">查看未交名單（組織圖）</button>
                <button type="button" class="link-btn" data-open-viewers="task:${esc(t.id)}">點閱名單 (${viewCount})</button>
                ${canCreateContent(me) && chaseTargets.length > 0 ? `<button type="button" class="btn btn-ghost btn-xs" data-chase-task="${esc(t.id)}">催繳直屬 (${chaseTargets.length})</button>` : ''}
                ${canEditTask ? `<button type="button" class="btn btn-ghost btn-xs" data-edit-item="task:${esc(t.id)}">編輯</button>` : ''}
                ${canDeleteTask ? `<button type="button" class="btn btn-danger-ghost btn-xs" data-delete-item="task:${esc(t.id)}">刪除</button>` : ''}
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    wrap.innerHTML = html;
  }

  /** 開啟團隊進度「繳交狀態組織圖」彈窗（已完成＝綠色，未完成＝紅色） */
  function openTaskOrgStatusDialog(taskId) {
    const task = (state.boot?.tasks || []).find((t) => t.id === taskId);
    if (!task) return;
    state.taskOrgStatusTaskId = taskId;

    const me = state.boot.user;
    const canSeeAllGroups = isWebAdmin(me) || me.role === 'dept_head';
    if (task.targetGroup && task.targetGroup !== 'all') {
      state.taskOrgStatusGroup = task.targetGroup;
    } else if (!canSeeAllGroups && me.groupName && me.groupName !== '技術部') {
      state.taskOrgStatusGroup = me.groupName;
    } else {
      const groups = getGroupList(state.boot.members || []);
      if (!groups.includes(state.taskOrgStatusGroup)) {
        state.taskOrgStatusGroup = groups[0] || '__all__';
      }
    }

    renderTaskOrgStatusDialog();
    openDialog('taskOrgStatusDialog');
  }

  function renderTaskOrgStatusDialog() {
    const boot = state.boot;
    const me = boot?.user;
    const task = (boot?.tasks || []).find((t) => t.id === state.taskOrgStatusTaskId);
    if (!task || !me) return;

    const canSeeAllGroups = isWebAdmin(me) || me.role === 'dept_head';
    const activeMembers = (boot.members || []).filter((m) => m.active);
    const applicableSet = new Set(task.applicableUserIds || []);
    const subMap = new Map((task.submissions || []).map((s) => [s.userId, s]));

    // 依使用者權限過濾可見人員範圍
    const visibleMembers = activeMembers.filter((m) => {
      if (canSeeAllGroups) {
        if (task.targetGroup && task.targetGroup !== 'all' && m.role !== 'dept_head' && m.groupName !== task.targetGroup) {
          return false;
        }
        return true;
      }
      if (m.role === 'dept_head') return false;
      if (m.groupName !== me.groupName) return false;
      if (me.role !== 'group_leader' && me.teamName && m.role !== 'group_leader' && m.teamName !== me.teamName) return false;
      return true;
    });

    const visibleApplicable = visibleMembers.filter((m) => applicableSet.has(m.id));
    const doneCount = visibleApplicable.filter((m) => subMap.get(m.id)?.status === 'confirmed').length;
    const missingCount = visibleApplicable.length - doneCount;
    const pct = visibleApplicable.length ? Math.round((doneCount / visibleApplicable.length) * 100) : 0;

    $('taskOrgStatusTitle').textContent = `繳交狀態組織圖：${task.title}`;
    $('taskOrgStatusSummary').textContent = `已完成 ${doneCount} 人（綠） ・ 未完成 ${missingCount} 人（紅） ・ 完成率 ${pct}%`;

    const groups = getGroupList(visibleMembers);
    if (state.taskOrgStatusGroup !== '__all__' && !groups.includes(state.taskOrgStatusGroup)) {
      state.taskOrgStatusGroup = groups[0] || '__all__';
    }

    const tabsWrap = $('taskOrgGroupTabs');
    if (groups.length > 1) {
      tabsWrap.innerHTML = groups
        .map((g) => {
          const gApp = visibleApplicable.filter((m) => m.groupName === g);
          const gDone = gApp.filter((m) => subMap.get(m.id)?.status === 'confirmed').length;
          return `<button type="button" class="jp-pill ${state.taskOrgStatusGroup === g ? 'is-active' : ''}" data-task-org-group="${esc(g)}">${esc(g)} (${gDone}/${gApp.length})</button>`;
        })
        .join('') + `<button type="button" class="jp-pill ${state.taskOrgStatusGroup === '__all__' ? 'is-active' : ''}" data-task-org-group="__all__">檢視全部 Group</button>`;
    } else {
      tabsWrap.innerHTML = groups.length === 1 ? `<span class="badge badge--neutral">${esc(groups[0])}</span>` : '';
    }

    const getStatusMeta = (u) => {
      if (!applicableSet.has(u.id)) {
        return { nodeCls: 'org-status-node--na', tagCls: 'org-status-tag--na', label: '非受派' };
      }
      const s = subMap.get(u.id);
      if (s?.status === 'confirmed') {
        return { nodeCls: 'org-status-node--done', tagCls: 'org-status-tag--done', label: '已完成' };
      }
      if (s?.status === 'pending') {
        return { nodeCls: 'org-status-node--missing', tagCls: 'org-status-tag--missing', label: '待審核' };
      }
      if (s?.status === 'rejected') {
        return { nodeCls: 'org-status-node--missing', tagCls: 'org-status-tag--missing', label: '已退回' };
      }
      return { nodeCls: 'org-status-node--missing', tagCls: 'org-status-tag--missing', label: '未繳交' };
    };

    const targetGroups = state.taskOrgStatusGroup === '__all__' ? groups : [state.taskOrgStatusGroup].filter(Boolean);
    const deptHeads = visibleMembers.filter((u) => u.role === 'dept_head');

    const renderGroupStatusBlock = (gName) => {
      const gUsers = visibleMembers.filter((u) => u.groupName === gName && u.role !== 'dept_head');
      const gLeaders = gUsers.filter((u) => u.role === 'group_leader');
      const teamUsers = gUsers.filter((u) => u.role !== 'group_leader');
      const teamNames = Array.from(new Set(teamUsers.map((u) => u.teamName || '未分組'))).sort((a, b) =>
        a.localeCompare(b, 'zh-Hant', { numeric: true })
      );

      const teamCols = teamNames
        .map((tName) => {
          const tMembers = teamUsers.filter((u) => (u.teamName || '未分組') === tName);
          const leaders = tMembers.filter((u) => u.role === 'leader');
          const members = tMembers.filter((u) => u.role !== 'leader');
          const tApp = tMembers.filter((u) => applicableSet.has(u.id));
          const tDone = tApp.filter((u) => subMap.get(u.id)?.status === 'confirmed').length;

          const leaderHtml = leaders.length
            ? leaders
                .map((u) => {
                  const st = getStatusMeta(u);
                  return `
                    <div class="org-status-chip org-status-node ${st.nodeCls} mt-xs">
                      <span>${esc(u.displayName)}</span>
                      <span class="org-status-tag ${st.tagCls}">${esc(st.label)}</span>
                    </div>
                  `;
                })
                .join('')
            : '';

          const memberHtml = members
            .map((u) => {
              const st = getStatusMeta(u);
              return `
                <div class="org-member-card org-status-node ${st.nodeCls}">
                  <span>${esc(u.displayName)}</span>
                  <span class="org-status-tag ${st.tagCls}">${esc(st.label)}</span>
                </div>
              `;
            })
            .join('');

          return `
            <div class="org-team-col">
              <div class="org-team-leader-box">
                <div class="org-team-title">${esc(tName)}（${tDone}/${tApp.length} 完成）</div>
                ${leaderHtml}
              </div>
              <div class="org-spine">
                ${memberHtml || '<div class="dialog-meta">無成員</div>'}
              </div>
            </div>
          `;
        })
        .join('');

      return `
        <div class="org-tree-stage">
          <div class="org-tier-box org-tier-box--group">
            <div class="org-tier-kicker">Group Leader ・ ${esc(gName)}</div>
            <div class="org-tier-chips">
              ${gLeaders.length
                ? gLeaders
                    .map((u) => {
                      const st = getStatusMeta(u);
                      return `
                        <span class="org-status-chip org-status-node ${st.nodeCls}">
                          <span>${esc(u.displayName)}</span>
                          <span class="org-status-tag ${st.tagCls}">${esc(st.label)}</span>
                        </span>
                      `;
                    })
                    .join('')
                : '<span class="org-tier-kicker">無 Group Leader</span>'}
            </div>
          </div>
          <div class="org-stem"></div>
          <div class="org-teams-row">
            ${teamCols}
          </div>
        </div>
      `;
    };

    const deptBlock = deptHeads.length
      ? `
        <div class="org-tier-box org-tier-box--dept">
          <div class="org-tier-kicker">部門長 ・ ${esc(siteText('deptName'))}</div>
          <div class="org-tier-chips">
            ${deptHeads
              .map((u) => {
                const st = getStatusMeta(u);
                return `
                  <span class="org-status-chip org-status-node ${st.nodeCls}">
                    <span>${esc(u.displayName)}</span>
                    <span class="org-status-tag ${st.tagCls}">${esc(st.label)}</span>
                  </span>
                `;
              })
              .join('')}
          </div>
        </div>
        <div class="org-stem"></div>
      `
      : '';

    $('taskOrgStatusWrap').innerHTML = `
      <div class="org-tree-stage">
        ${deptBlock}
        <div class="org-group-stack">
          ${targetGroups.length ? targetGroups.map(renderGroupStatusBlock).join('') : '<div class="empty-state">目前沒有可顯示的組織成員。</div>'}
        </div>
      </div>
    `;

    const chaseTargets = visibleApplicable.filter((m) => subMap.get(m.id)?.status !== 'confirmed' && isSubordinateOf(me, m));
    $('taskOrgChaseWrap').innerHTML = canCreateContent(me) && chaseTargets.length > 0
      ? `<button type="button" class="btn btn-ghost btn-sm" data-dialog-chase-task="${esc(task.id)}">發送催繳通知給直屬未完成人員 (${chaseTargets.length})</button>`
      : '';
  }

  // =========================================================================
  // 頁 3：公告與連結（子分頁切換）
  // =========================================================================

  function renderInfoTab() {
    const boot = state.boot;
    const webAdmin = isWebAdmin(boot.user);

    document.querySelectorAll('[data-info-subtab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.infoSubtab === state.infoSubTab);
    });
    $('infoSubAnnouncements').classList.toggle('is-active', state.infoSubTab === 'announcements');
    $('infoSubLinks').classList.toggle('is-active', state.infoSubTab === 'links');

    // 部門公告
    const annList = boot.announcements || [];
    const annWrap = $('announcementsList');
    if (annList.length === 0) {
      annWrap.innerHTML = '<div class="empty-state">目前尚無部門公告。</div>';
    } else {
      annWrap.innerHTML = annList
        .map((a) => {
          const vc = viewsFor('announcement', a.id).length;
          const linkUrl = String(a.linkUrl || '').trim();
          const isWebUrl = /^https?:\/\//i.test(linkUrl);
          const linkHtml = linkUrl
            ? `<div class="notice-link-bar">
                ${isWebUrl
                  ? `<a class="btn btn-ghost btn-xs" href="${esc(linkUrl)}" target="_blank" rel="noopener noreferrer">開啟相關網址 ↗</a>`
                  : `<button type="button" class="btn btn-ghost btn-xs" data-copy-notice-url="${esc(linkUrl)}">複製相關路徑</button>`}
                <span class="dialog-meta">${esc(linkUrl)}</span>
              </div>`
            : '';
          return `
            <article class="list-row" data-view-item="announcement:${esc(a.id)}">
              <div class="list-row-main">
                <div class="list-row-title-line">
                  <span class="dialog-meta">${esc(a.date || '')}</span>
                  ${a.pinned ? '<span class="badge badge--indigo">置頂</span>' : ''}
                  <span class="badge badge--neutral">${esc(a.category || '公告')}</span>
                </div>
                <div class="list-row-title mt-xs">${esc(a.title)}</div>
                <p class="list-row-body">${esc(a.content || '')}</p>
                ${linkHtml}
                <p class="list-row-meta">發布：${esc(a.author || '部門窗口')}${a.updatedAt ? ` ・ 編輯於 ${esc(a.updatedAt)}` : ''}</p>
              </div>
              <div class="row-actions">
                <button type="button" class="link-btn" data-open-viewers="announcement:${esc(a.id)}">已閱 ${vc} 人</button>
                ${webAdmin ? `<button type="button" class="btn btn-ghost btn-xs" data-edit-item="announcement:${esc(a.id)}">編輯</button>` : ''}
                ${webAdmin ? `<button type="button" class="btn btn-danger-ghost btn-xs" data-delete-item="announcement:${esc(a.id)}">刪除</button>` : ''}
              </div>
            </article>
          `;
        })
        .join('');
    }

    // 常用連結（不記錄瀏覽紀錄）
    const links = boot.links || [];
    const linksWrap = $('linksList');
    if (links.length === 0) {
      linksWrap.innerHTML = '<div class="jp-card empty-state">目前尚無常用連結。</div>';
    } else {
      linksWrap.innerHTML = links
        .map((l) => {
          const isWeb = l.type === 'web';
          return `
            <div class="jp-card link-card">
              <div class="link-card-top">
                <div class="list-row-main">
                  <div class="link-card-title">${esc(l.title)}</div>
                  <div class="link-card-sub">${esc(l.subtitle || l.url)}</div>
                  <div class="link-card-sub">${esc(l.url)}</div>
                </div>
                ${isWeb
                  ? `<a class="btn btn-ghost btn-xs" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">開啟 ↗</a>`
                  : `<button type="button" class="btn btn-ghost btn-xs" data-copy-link="${esc(l.id)}" data-copy-url="${esc(l.url)}">複製路徑</button>`}
              </div>
              ${webAdmin ? `
                <div class="link-card-foot">
                  <div class="row-actions">
                    <button type="button" class="btn btn-ghost btn-xs" data-edit-item="link:${esc(l.id)}">編輯</button>
                    <button type="button" class="btn btn-danger-ghost btn-xs" data-delete-item="link:${esc(l.id)}">刪除</button>
                  </div>
                </div>
              ` : ''}
            </div>
          `;
        })
        .join('');
    }
  }

  // =========================================================================
  // 頁 4：部門組織圖（四層樹狀結構 ＋ 獨立 3 級網頁權限標示）
  // =========================================================================

  function renderOrgTab() {
    const boot = state.boot;
    const webAdmin = isWebAdmin(boot.user);
    const rawUsers = webAdmin ? (boot.allUsers || boot.members || []) : (boot.members || []);
    populateOrgDatalists(rawUsers);

    const q = state.userSearch.trim().toLowerCase();
    const filteredUsers = q
      ? rawUsers.filter((u) =>
          [u.displayName, u.username, u.groupName, u.teamName, roleLabel(u.role), permLabelShort(u.permissionLevel)]
            .some((v) => String(v || '').toLowerCase().includes(q))
        )
      : rawUsers;

    const groups = getGroupList(filteredUsers.length ? filteredUsers : rawUsers);
    if (state.selectedOrgGroup !== '__all__' && !groups.includes(state.selectedOrgGroup)) {
      state.selectedOrgGroup = groups[0] || '__all__';
    }

    // Group 切換分頁
    const tabsWrap = $('orgGroupTabs');
    tabsWrap.innerHTML = groups
      .map((g) => {
        const cnt = rawUsers.filter((u) => u.groupName === g && u.active).length;
        return `<button type="button" class="jp-pill ${state.selectedOrgGroup === g ? 'is-active' : ''}" data-org-group-tab="${esc(g)}">${esc(g)} (${cnt})</button>`;
      })
      .join('') + `<button type="button" class="jp-pill ${state.selectedOrgGroup === '__all__' ? 'is-active' : ''}" data-org-group-tab="__all__">檢視全部 Group</button>`;

    $('btnOrgViewTree').classList.toggle('is-active', state.orgViewMode === 'tree');
    $('btnOrgViewTable').classList.toggle('is-active', state.orgViewMode === 'table');
    $('orgChartWrap').hidden = state.orgViewMode !== 'tree';
    $('usersTableWrap').hidden = state.orgViewMode !== 'table';
    $('thUserActions').hidden = !webAdmin;

    if (state.orgViewMode === 'table') {
      renderOrgTable(filteredUsers, webAdmin);
      return;
    }

    renderOrgTree(filteredUsers, groups, webAdmin);
  }

  function renderOrgTree(users, groups, webAdmin) {
    const deptHeads = users.filter((u) => u.role === 'dept_head');
    const targetGroups = state.selectedOrgGroup === '__all__' ? groups : [state.selectedOrgGroup].filter(Boolean);

    const renderGroupBlock = (gName) => {
      const gUsers = users.filter((u) => u.groupName === gName && u.role !== 'dept_head');
      const gLeaders = gUsers.filter((u) => u.role === 'group_leader');
      const teamUsers = gUsers.filter((u) => u.role !== 'group_leader');
      const teamNames = Array.from(new Set(teamUsers.map((u) => u.teamName || '未分組'))).sort((a, b) =>
        a.localeCompare(b, 'zh-Hant', { numeric: true })
      );

      const teamCols = teamNames
        .map((tName) => {
          const tMembers = teamUsers.filter((u) => (u.teamName || '未分組') === tName);
          const leaders = tMembers.filter((u) => u.role === 'leader');
          const members = tMembers.filter((u) => u.role !== 'leader');

          const leaderHtml = leaders.length
            ? leaders
                .map(
                  (u) => `
                  <button type="button" class="org-leader-btn ${u.active ? '' : 'org-member-card--inactive'}" ${webAdmin ? `data-edit-user="${esc(u.id)}"` : ''}>
                    <span class="org-leader-name">${esc(u.displayName)}</span>
                    <span class="org-leader-meta">Team Leader · ${esc(permLabelShort(u.permissionLevel))}</span>
                  </button>`
                )
                .join('')
            : `<div class="org-leader-meta">尚未指派 Team Leader</div>`;

          const memberHtml = members
            .map(
              (u) => `
              <button type="button" class="org-member-card ${u.active ? '' : 'org-member-card--inactive'}" ${webAdmin ? `data-edit-user="${esc(u.id)}"` : ''}>
                <span>${esc(u.displayName)}</span>
                <span class="org-member-perm org-member-perm--${permLevelOf(u)}">${esc(permLabelShort(u.permissionLevel))}</span>
              </button>`
            )
            .join('');

          return `
            <div class="org-team-col">
              <div class="org-team-leader-box">
                <div class="org-team-title">${esc(tName)}（${tMembers.length}人）</div>
                ${leaderHtml}
              </div>
              <div class="org-spine">
                ${memberHtml}
                ${webAdmin ? `<button type="button" class="org-add-dashed" data-org-quick-add="member" data-group="${esc(gName)}" data-team="${esc(tName)}">＋ 新增 Member</button>` : ''}
              </div>
            </div>
          `;
        })
        .join('');

      const addTeamCol = webAdmin
        ? `
          <div class="org-team-col">
            <button type="button" class="org-add-dashed org-add-team-card" data-org-quick-add="team" data-group="${esc(gName)}">
              <strong>＋ 新增 Team</strong>
              <span>建立新組別</span>
            </button>
          </div>
        `
        : '';

      return `
        <div class="org-tree-stage">
          <div class="org-tier-box org-tier-box--group">
            <div class="org-tier-kicker">Group Leader ・ ${esc(gName)}（${gUsers.length} 人）</div>
            <div class="org-tier-chips">
              ${gLeaders
                .map(
                  (u) => `
                  <button type="button" class="org-person-chip" ${webAdmin ? `data-edit-user="${esc(u.id)}"` : ''}>
                    <span>${esc(u.displayName)}</span>
                    <span class="org-chip-perm">${esc(permLabelShort(u.permissionLevel))}</span>
                  </button>`
                )
                .join('')}
              ${webAdmin ? `<button type="button" class="org-person-chip org-person-chip--add" data-org-quick-add="group_leader" data-group="${esc(gName)}">＋ 新增 Group Leader</button>` : ''}
            </div>
          </div>
          <div class="org-stem"></div>
          <div class="org-teams-row">
            ${teamCols}
            ${addTeamCol}
          </div>
        </div>
      `;
    };

    const deptBox = `
      <div class="org-tier-box org-tier-box--dept">
        <div class="org-tier-kicker">部門長 ・ ${esc(siteText('deptName'))}</div>
        <div class="org-tier-chips">
          ${deptHeads
            .map(
              (u) => `
              <button type="button" class="org-person-chip" ${webAdmin ? `data-edit-user="${esc(u.id)}"` : ''}>
                <span>${esc(u.displayName)}</span>
                <span class="org-chip-perm">${esc(permLabelShort(u.permissionLevel))}</span>
              </button>`
            )
            .join('')}
          ${webAdmin ? '<button type="button" class="org-person-chip org-person-chip--add" data-org-quick-add="dept_head">＋ 新增部門長</button>' : ''}
        </div>
      </div>
    `;

    $('orgChartWrap').innerHTML = `
      <div class="org-tree-stage">
        ${deptBox}
        <div class="org-stem"></div>
        <div class="org-group-stack">
          ${targetGroups.length ? targetGroups.map(renderGroupBlock).join('') : '<div class="empty-state">找不到符合搜尋條件的組織成員。</div>'}
        </div>
      </div>
    `;
  }

  function renderOrgTable(users, webAdmin) {
    const tbody = $('usersTableBody');
    if (users.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-state">沒有符合搜尋條件的成員。</td></tr>';
      return;
    }
    tbody.innerHTML = users
      .map(
        (u) => `
        <tr>
          <td>${esc(u.username)}</td>
          <td>${esc(u.displayName)}</td>
          <td>${esc([u.groupName, u.teamName].filter(Boolean).join(' / '))}</td>
          <td>${esc(roleLabel(u.role))}</td>
          <td><span class="badge ${isWebAdmin(u) ? 'badge--indigo' : canCreateContent(u) ? 'badge--matcha' : 'badge--neutral'}">${esc(permLabelFull(u.permissionLevel))}</span></td>
          <td>${u.active ? '啟用' : '停用'}</td>
          ${webAdmin ? `<td><button type="button" class="btn btn-ghost btn-xs" data-edit-user="${esc(u.id)}">編輯／權限</button></td>` : ''}
        </tr>
      `
      )
      .join('');
  }

  // =========================================================================
  // 頁 5：審核與管理（極簡專注：待審核優先，其餘彈窗開啟）
  // =========================================================================

  function renderManageTab() {
    // 作業交了即直接完成，無需人工審核
    $('badgePendingReview').hidden = true;
    $('badgePendingReview').textContent = '0';
    $('pendingReviewSection').hidden = true;
    $('pendingReviewList').innerHTML = '';
  }

  // =========================================================================
  // 彈窗開啟與表單邏輯
  // =========================================================================

  function checkAndShowAutoReminder() {
    const tasks = getMyApplicableTasks();
    const uid = state.boot.user.id;
    const urgent = tasks
      .map((t) => ({ task: t, st: getDueStatus(t, (t.submissions || []).find((s) => s.userId === uid)) }))
      .filter(({ st }) => st.key === 'overdue' || st.key === 'soon' || st.key === 'rejected');

    if (urgent.length === 0) return;

    $('autoReminderList').innerHTML = urgent
      .map(
        ({ task, st }) => `
        <div class="notif-item is-unread">
          <div class="list-row-title-line">
            <span class="badge ${st.badge}">${esc(st.label)}</span>
            <strong>${esc(task.title)}</strong>
          </div>
          <p class="list-row-meta">截止：${esc(formatDue(task.dueDate))}</p>
          <div class="mt-xs">
            <button type="button" class="btn btn-ghost btn-xs" data-reminder-open-task="${esc(task.id)}">檢視作業說明 →</button>
          </div>
        </div>
      `
      )
      .join('');
    openDialog('autoReminderDialog');

    if (state.boot.user.notifyDesktop && 'Notification' in globalThis) {
      if (Notification.permission === 'granted') {
        new Notification(siteText('autoReminderTitle'), {
          body: `您有 ${urgent.length} 件待處理作業（${urgent[0].task.title}）`,
        });
      }
    }
  }

  async function openTaskDetail(taskId) {
    const task = (state.boot?.tasks || []).find((t) => t.id === taskId);
    if (!task) return;
    state.detailTaskId = taskId;

    // 記錄瀏覽（僅更新 state.boot.views，絕不可覆寫整個 state.boot）
    try {
      const view = await api.recordView('task', taskId);
      if (view) {
        mergeRecordedView(view);
        renderTeamTab();
      }
    } catch (_) {
      // ignore view tracking errors
    }

    const uid = state.boot.user.id;
    const sub = (task.submissions || []).find((s) => s.userId === uid) || null;
    const st = getDueStatus(task, sub);
    const isApplicable = (task.applicableUserIds || []).includes(uid);

    $('tdBadges').innerHTML = `<span class="badge ${st.badge}">${esc(st.label)}</span><span class="badge badge--neutral">${esc(task.cycle || '例行')}</span>`;
    $('tdTitle').textContent = task.title;
    $('tdMeta').textContent = `截止時間：${formatDue(task.dueDate)}`;
    $('tdDesc').textContent = task.desc || '無額外說明。';

    if (task.linkUrl) {
      $('tdLinkBox').hidden = false;
      const anchor = $('tdLinkAnchor');
      const isWebTaskLink = /^(https?:\/\/|mailto:)/i.test(task.linkUrl);
      anchor.href = isWebTaskLink ? task.linkUrl : '#';
      anchor.dataset.copyTaskPath = isWebTaskLink ? '' : task.linkUrl;
      anchor.textContent = isWebTaskLink ? '開啟作業連結 ↗' : `複製作業路徑（${task.linkUrl}）`;
    } else {
      $('tdLinkBox').hidden = true;
    }

    if (sub?.status === 'rejected' && sub.rejectReason) {
      $('tdRejectBox').hidden = false;
      $('tdRejectBox').textContent = `退回原因：${sub.rejectReason}`;
    } else {
      $('tdRejectBox').hidden = true;
    }

    stopReadTimer();
    const canSubmit = isApplicable && sub?.status !== 'confirmed' && sub?.status !== 'pending';
    $('tdSubmitForm').hidden = !canSubmit;
    $('tdDoneFooter').hidden = canSubmit;

    if (canSubmit) {
      $('tdNote').value = sub?.note || '';
      state.detailRemaining = MIN_VIEW_SECONDS;
      const updateGate = () => {
        const gate = $('tdReadGate');
        const btn = $('tdSubmitBtn');
        if (state.detailRemaining > 0) {
          gate.classList.remove('is-ready');
          gate.textContent = `${siteText('readGatePrefix')}（剩餘 ${state.detailRemaining} 秒）`;
          btn.disabled = true;
          btn.textContent = `請先詳閱（${state.detailRemaining} 秒）`;
        } else {
          gate.classList.add('is-ready');
          gate.textContent = '已詳閱滿 10 秒，現在可以回報繳交。';
          btn.disabled = false;
          btn.textContent = '回報我已繳交';
          stopReadTimer();
        }
      };
      updateGate();
      state.detailTimer = setInterval(() => {
        state.detailRemaining = Math.max(0, state.detailRemaining - 1);
        updateGate();
      }, 1000);
    } else {
      $('tdDoneStatusText').textContent =
        sub?.status === 'confirmed'
          ? '此作業已完成繳交。'
          : sub?.status === 'pending'
            ? '已送出回報。'
            : '您非此作業的受派繳交對象。';
    }

    openDialog('taskDetailDialog');
  }

  function openViewersDialog(itemType, itemId) {
    const views = viewsFor(itemType, itemId);
    let title = '瀏覽紀錄';
    if (itemType === 'task') title = (state.boot.tasks || []).find((t) => t.id === itemId)?.title || title;
    if (itemType === 'announcement') title = (state.boot.announcements || []).find((a) => a.id === itemId)?.title || title;
    if (itemType === 'link') title = (state.boot.links || []).find((l) => l.id === itemId)?.title || title;

    $('viewersTitle').textContent = `瀏覽紀錄：${title}`;
    $('viewersSummary').textContent = `累計已有 ${views.length} 位同仁點閱過此項目。`;
    $('viewersBody').innerHTML = views.length === 0
      ? '<div class="empty-state">尚無瀏覽紀錄。</div>'
      : views
          .map((v) => {
            const m = memberById(v.userId);
            return `
              <div class="notif-item">
                <strong>${esc(m?.displayName || v.userId)}</strong>
                <span class="dialog-meta"> ・ ${esc([m?.groupName, m?.teamName].filter(Boolean).join(' / '))}</span>
                <div class="dialog-meta">最近瀏覽：${esc(v.lastViewedAt)}（共 ${v.viewCount} 次）</div>
              </div>
            `;
          })
          .join('');
    openDialog('viewersDialog');
  }

  function openViewsOverviewDialog() {
    const rows = [];
    for (const t of state.boot.tasks || []) rows.push({ type: 'task', typeLabel: '作業', id: t.id, title: t.title });
    for (const a of state.boot.announcements || []) rows.push({ type: 'announcement', typeLabel: '公告', id: a.id, title: a.title });

    $('viewsOverviewBody').innerHTML = rows
      .map((r) => {
        const cnt = viewsFor(r.type, r.id).length;
        return `
          <tr>
            <td><span class="badge badge--neutral">${r.typeLabel}</span></td>
            <td>${esc(r.title)}</td>
            <td>${cnt} 人</td>
            <td><button type="button" class="btn btn-ghost btn-xs" data-open-viewers="${r.type}:${esc(r.id)}">查看名單</button></td>
          </tr>
        `;
      })
      .join('');
    openDialog('viewsOverviewDialog');
  }

  function populateTaskTargetSelectors(groupEl, teamEl, user, initialGroup = 'all', initialTeam = 'all') {
    const groups = getGroupList(state.boot?.members || []);
    const canAssignDept = isWebAdmin(user) || user.role === 'dept_head';

    if (canAssignDept) {
      groupEl.disabled = false;
      groupEl.innerHTML = '<option value="all">全體技術部</option>' + groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
      groupEl.value = initialGroup || 'all';
    } else {
      groupEl.innerHTML = `<option value="${esc(user.groupName)}">${esc(user.groupName)}</option>`;
      groupEl.value = user.groupName;
      groupEl.disabled = true;
    }

    const syncTeams = () => {
      const g = groupEl.value;
      if (!canAssignDept && user.role !== 'group_leader') {
        teamEl.innerHTML = `<option value="${esc(user.teamName || 'all')}">${esc(user.teamName || '全部組別')}</option>`;
        teamEl.value = user.teamName || 'all';
        teamEl.disabled = true;
        return;
      }
      if (g === 'all') {
        teamEl.innerHTML = '<option value="all">全部組別</option>';
        teamEl.value = 'all';
        teamEl.disabled = true;
        return;
      }
      teamEl.disabled = false;
      const teams = getTeamListForGroup(state.boot?.members || [], g);
      teamEl.innerHTML = '<option value="all">全部組別</option>' + teams.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
      teamEl.value = teams.includes(initialTeam) ? initialTeam : 'all';
    };

    groupEl.onchange = syncTeams;
    syncTeams();
  }

  function openCreateTaskModal() {
    const me = state.boot.user;
    $('createTaskForm').reset();
    const canAssignDept = isWebAdmin(me) || me.role === 'dept_head';
    $('mTaskLevel').value = canAssignDept ? 'dept' : 'team';
    $('mTaskLevel').disabled = !canAssignDept;
    populateTaskTargetSelectors($('mTaskGroup'), $('mTaskTeam'), me, canAssignDept ? 'all' : me.groupName, canAssignDept ? 'all' : me.teamName);
    openDialog('createTaskDialog');
  }

  function openCreateUserModal({ mode = 'member', groupName = '', teamName = '' } = {}) {
    $('createUserForm').reset();
    const titleMap = {
      dept_head: '新增部門長',
      group: '新增 Group 與 Group Leader',
      group_leader: `新增 Group Leader（${groupName}）`,
      team: `新增 Team 與 Team Leader（${groupName}）`,
      member: `新增成員（${groupName}${teamName ? ` / ${teamName}` : ''}）`,
    };
    $('createUserDialogTitle').textContent = titleMap[mode] || '新增部門成員';
    $('uNewGroup').value = mode === 'dept_head' ? '技術部' : groupName;
    $('uNewTeam').value = mode === 'member' ? teamName : '';
    const roleMap = { dept_head: 'dept_head', group: 'group_leader', group_leader: 'group_leader', team: 'leader', member: 'member' };
    const defaultRole = roleMap[mode] || 'member';
    $('uNewRole').value = defaultRole;
    $('uNewPerm').value = defaultRole === 'member' ? '1' : '2';
    openDialog('createUserDialog');
  }

  function openEditUserModal(userId) {
    if (!isWebAdmin(state.boot?.user)) return;
    const u = memberById(userId);
    if (!u) return;
    $('euId').value = u.id;
    $('euUsernameBadge').textContent = `帳號：${u.username}`;
    $('euName').value = u.displayName;
    $('euGroup').value = u.groupName || '';
    $('euTeam').value = u.teamName || '';
    $('euRole').value = u.role || 'member';
    $('euActive').value = u.active ? '1' : '0';
    $('euResetPwd').value = '';
    const permVal = String(permLevelOf(u));
    document.querySelectorAll('input[name="euPerm"]').forEach((r) => {
      r.checked = r.value === permVal;
    });
    const isSelf = u.id === state.boot.user.id;
    const cannotDeleteSuper = permLevelOf(u) >= 4 && !isSuperAdmin(state.boot.user);
    $('btnDeleteUser').hidden = isSelf || cannotDeleteSuper;
    openDialog('editUserDialog');
  }

  function openImportUsersDialog() {
    if (!isWebAdmin(state.boot?.user)) return;
    state.importParsedRows = [];
    $('excelFileInput').value = '';
    $('importFileName').textContent = '尚未選擇檔案';
    $('importDuplicateMode').value = 'skip';
    $('importPreviewSummary').textContent = '請先下載範本或直接上傳含「帳號、姓名、Group、組別、職位、網頁權限」欄位的 Excel 檔，系統將於下方即時預覽。';
    $('importPreviewWrap').hidden = true;
    $('importPreviewBody').innerHTML = '';
    $('importErrorSummary').textContent = '';
    $('btnConfirmImportUsers').disabled = true;
    openDialog('importUsersDialog');
  }

  function renderImportPreview() {
    const rows = state.importParsedRows || [];
    const mode = $('importDuplicateMode').value;
    const existingSet = new Set((state.boot?.allUsers || state.boot?.members || []).map((u) => String(u.username || '').toLowerCase()));
    const superAdmin = isSuperAdmin(state.boot?.user);

    let readyCount = 0;
    let skipCount = 0;
    let errorCount = 0;
    const seenSet = new Set(existingSet);

    $('importPreviewBody').innerHTML = rows
      .slice(0, 120)
      .map((r) => {
        const issues = [...(r.issues || [])];
        if (r.permissionLevel >= 4 && !superAdmin) issues.push('僅權限 4 可匯入最高權限');
        const exists = seenSet.has(r.username);
        let statusHtml = '';
        if (issues.length > 0) {
          errorCount += 1;
          statusHtml = `<span class="badge badge--danger">${esc(issues[0])}</span>`;
        } else if (exists && mode === 'skip') {
          skipCount += 1;
          statusHtml = '<span class="badge badge--neutral">略過（重複帳號）</span>';
        } else if (exists && mode === 'update') {
          readyCount += 1;
          statusHtml = '<span class="badge badge--ochre">更新既有帳號</span>';
        } else {
          readyCount += 1;
          seenSet.add(r.username);
          statusHtml = '<span class="badge badge--matcha">新增</span>';
        }
        return `
          <tr>
            <td>${r.rowNum}</td>
            <td>${esc(r.username)}</td>
            <td>${esc(r.displayName)}</td>
            <td>${esc([r.groupName, r.teamName].filter(Boolean).join(' / '))}</td>
            <td>${esc(roleLabel(r.role))}</td>
            <td>${esc(permLabelShort(r.permissionLevel))}</td>
            <td>${statusHtml}</td>
          </tr>
        `;
      })
      .join('');

    // 若超過 120 筆仍統計全部列數
    if (rows.length > 120) {
      for (let i = 120; i < rows.length; i++) {
        const r = rows[i];
        const hasErr = (r.issues && r.issues.length > 0) || (r.permissionLevel >= 4 && !superAdmin);
        const exists = seenSet.has(r.username);
        if (hasErr) errorCount += 1;
        else if (exists && mode === 'skip') skipCount += 1;
        else {
          readyCount += 1;
          seenSet.add(r.username);
        }
      }
    }

    $('importPreviewWrap').hidden = rows.length === 0;
    $('importPreviewSummary').textContent = `共解析 ${rows.length} 筆：預計寫入 ${readyCount} 筆、略過 ${skipCount} 筆、格式錯誤 ${errorCount} 筆${rows.length > 120 ? '（預覽表顯示前 120 筆）' : ''}。`;
    $('importErrorSummary').textContent = errorCount > 0 ? `有 ${errorCount} 筆資料格式有誤，匯入時將自動跳過錯誤列。` : '';
    $('btnConfirmImportUsers').disabled = readyCount === 0;
  }

  function openEditItemModal(itemType, itemId) {
    $('editItemType').value = itemType;
    $('editItemId').value = itemId;
    $('eTaskFields').hidden = itemType !== 'task';
    $('eAnnFields').hidden = itemType !== 'announcement';
    $('eLinkFields').hidden = itemType !== 'link';

    if (itemType === 'task') {
      const t = (state.boot.tasks || []).find((x) => x.id === itemId);
      if (!t) return;
      $('editItemTitle').textContent = '編輯作業';
      $('eDescLabel').textContent = '作業說明';
      $('eTitle').value = t.title;
      $('eDesc').value = t.desc || '';
      $('eTaskType').value = t.taskType || 'routine';
      $('eTaskCycle').value = t.cycle || '';
      $('eTaskLevel').value = t.trackerLevel || 'dept';
      $('eTaskDue').value = t.dueDate ? t.dueDate.slice(0, 16) : '';
      $('eTaskLinkUrl').value = t.linkUrl || '';
      populateTaskTargetSelectors($('eTaskGroup'), $('eTaskTeam'), state.boot.user, t.targetGroup, t.targetTeam);
    } else if (itemType === 'announcement') {
      const a = (state.boot.announcements || []).find((x) => x.id === itemId);
      if (!a) return;
      $('editItemTitle').textContent = '編輯公告';
      $('eDescLabel').textContent = '公告內容';
      $('eTitle').value = a.title;
      $('eDesc').value = a.content || '';
      $('eAnnLinkUrl').value = a.linkUrl || '';
      $('eAnnCategory').value = a.category || '重要';
      $('eAnnPinned').checked = Boolean(a.pinned);
    } else if (itemType === 'link') {
      const l = (state.boot.links || []).find((x) => x.id === itemId);
      if (!l) return;
      $('editItemTitle').textContent = '編輯常用連結';
      $('eDescLabel').textContent = '簡短說明';
      $('eTitle').value = l.title;
      $('eDesc').value = l.subtitle || '';
      $('eLinkType').value = l.type || 'web';
      $('eLinkUrl').value = l.url || '';
    }
    openDialog('editItemDialog');
  }

  function renderNotifDialog() {
    const list = state.boot?.notifications || [];
    $('notifList').innerHTML = list.length === 0
      ? '<div class="empty-state">目前沒有任何通知。</div>'
      : list
          .map(
            (n) => `
            <div class="notif-item ${n.isRead ? '' : 'is-unread'}">
              <div class="list-row-title-line">
                <strong>${esc(n.title)}</strong>
              </div>
              <p class="list-row-body">${esc(n.body)}</p>
              <div class="mt-xs row-actions">
                <span class="dialog-meta">${esc(n.createdAt)}</span>
                ${n.taskId ? `<button type="button" class="link-btn" data-notif-open-task="${esc(n.taskId)}">開啟作業 →</button>` : ''}
              </div>
            </div>
          `
          )
          .join('');
    openDialog('notifDialog');
  }

  function openSiteTextDialog() {
    if (!isSuperAdmin(state.boot?.user)) return;
    const settings = state.boot?.settings || {};
    const groups = new Map();
    for (const f of SITE_TEXT_SCHEMA) {
      if (!groups.has(f.group)) groups.set(f.group, []);
      groups.get(f.group).push(f);
    }
    $('siteTextFieldsWrap').innerHTML = Array.from(groups.entries())
      .map(
        ([gName, fields]) => `
        <div class="site-text-group">
          <div class="site-text-group-title">${esc(gName)}</div>
          ${fields
            .map(
              (f) => `
              <div class="jp-field">
                <label for="st_${esc(f.key)}">${esc(f.label)}</label>
                <input id="st_${esc(f.key)}" data-st-key="${esc(f.key)}" type="text" maxlength="${f.max || 120}" value="${esc(settings[f.key] ?? f.defaultValue)}" ${f.required ? 'required' : ''} />
              </div>
            `
            )
            .join('')}
        </div>
      `
      )
      .join('');
    state.siteTextDirty = false;
    openDialog('siteTextDialog');
  }

  // =========================================================================
  // 站內模糊搜尋引擎（支援多關鍵字、全形／半形、中英文跳字子序列與英文 1 字容錯）
  // =========================================================================

  function normalizeSearchText(str) {
    return String(str ?? '').normalize('NFKC').toLowerCase();
  }

  function isSubsequence(needle, haystack) {
    if (!needle) return true;
    let i = 0;
    for (let j = 0; j < haystack.length && i < needle.length; j++) {
      if (haystack[j] === needle[i]) i++;
    }
    return i === needle.length;
  }

  function withinEditDistanceOne(a, b) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > 1) return false;
    let i = 0;
    let j = 0;
    let diffs = 0;
    while (i < la && j < lb) {
      if (a[i] === b[j]) {
        i++;
        j++;
      } else {
        diffs++;
        if (diffs > 1) return false;
        if (la > lb) i++;
        else if (lb > la) j++;
        else {
          i++;
          j++;
        }
      }
    }
    if (i < la || j < lb) diffs++;
    return diffs <= 1;
  }

  function scoreTokenAgainstText(token, rawText) {
    const norm = normalizeSearchText(rawText);
    if (!norm) return 0;
    if (norm.includes(token)) return 100;
    const compact = norm.replace(/\s+/g, '');
    if (compact.includes(token)) return 85;
    if (token.length >= 2 && isSubsequence(token, compact)) return 55;
    if (/^[a-z0-9]{4,}$/.test(token)) {
      const words = norm.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
      if (words.some((w) => withinEditDistanceOne(token, w))) return 45;
    }
    return 0;
  }

  function highlightFuzzyText(rawText, tokens) {
    const str = String(rawText ?? '');
    if (!str || !tokens.length) return esc(str);
    const normChars = Array.from(str).map((ch) => ch.normalize('NFKC').toLowerCase());
    const hitMask = new Array(normChars.length).fill(false);

    for (const token of tokens) {
      const tChars = Array.from(token);
      if (!tChars.length) continue;
      // 1. 優先標亮連續子字串
      let matchedContiguous = false;
      for (let start = 0; start <= normChars.length - tChars.length; start++) {
        let ok = true;
        for (let k = 0; k < tChars.length; k++) {
          if (normChars[start + k] !== tChars[k]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          for (let k = 0; k < tChars.length; k++) hitMask[start + k] = true;
          matchedContiguous = true;
        }
      }
      // 2. 若無連續命中則標亮子序列字元（跳字模糊命中）
      if (!matchedContiguous && tChars.length >= 2) {
        const positions = [];
        let ti = 0;
        for (let idx = 0; idx < normChars.length && ti < tChars.length; idx++) {
          if (normChars[idx] === tChars[ti]) {
            positions.push(idx);
            ti++;
          }
        }
        if (ti === tChars.length) {
          for (const pos of positions) hitMask[pos] = true;
        }
      }
    }

    const origChars = Array.from(str);
    let out = '';
    let inMark = false;
    for (let i = 0; i < origChars.length; i++) {
      if (hitMask[i] && !inMark) {
        out += '<mark class="search-mark">';
        inMark = true;
      } else if (!hitMask[i] && inMark) {
        out += '</mark>';
        inMark = false;
      }
      out += esc(origChars[i]);
    }
    if (inMark) out += '</mark>';
    return out;
  }

  function buildSearchCorpus() {
    const boot = state.boot;
    if (!boot) return [];
    const items = [];
    for (const t of boot.tasks || []) {
      const scope = t.targetGroup === 'all' ? '全體技術部' : [t.targetGroup, t.targetTeam !== 'all' ? t.targetTeam : ''].filter(Boolean).join(' / ');
      items.push({
        type: 'task',
        typeLabel: '作業',
        badgeClass: 'badge--indigo',
        id: t.id,
        title: t.title,
        body: [t.desc, t.cycle, scope, formatDue(t.dueDate)].filter(Boolean).join(' ・ '),
      });
    }
    for (const a of boot.announcements || []) {
      items.push({
        type: 'announcement',
        typeLabel: '公告',
        badgeClass: 'badge--matcha',
        id: a.id,
        title: a.title,
        body: [a.category, a.author, a.content].filter(Boolean).join(' ・ '),
      });
    }
    for (const l of boot.links || []) {
      items.push({
        type: 'link',
        typeLabel: '連結',
        badgeClass: 'badge--ochre',
        id: l.id,
        title: l.title,
        body: [l.subtitle, l.url].filter(Boolean).join(' ・ '),
        url: l.url,
        linkType: l.type,
      });
    }
    if (isWebAdmin(boot.user)) {
      const pool = boot.allUsers || boot.members || [];
      for (const u of pool) {
        items.push({
          type: 'member',
          typeLabel: '成員',
          badgeClass: 'badge--neutral',
          id: u.id,
          title: `${u.displayName} (${u.username})`,
          body: [u.groupName, u.teamName, roleLabel(u.role), permLabelFull(u.permissionLevel)].filter(Boolean).join(' ・ '),
        });
      }
    }
    return items;
  }

  function renderGlobalSearchResults() {
    const q = normalizeSearchText(state.searchQuery).trim();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const corpus = buildSearchCorpus().filter((it) => state.searchScope === 'all' || it.type === state.searchScope);

    let ranked = [];
    if (tokens.length === 0) {
      ranked = corpus.slice(0, 12).map((item) => ({ item, score: 1 }));
    } else {
      for (const item of corpus) {
        let total = 0;
        let allMatched = true;
        for (const tok of tokens) {
          const titleScore = scoreTokenAgainstText(tok, item.title) * 2;
          const bodyScore = scoreTokenAgainstText(tok, item.body);
          const best = Math.max(titleScore, bodyScore);
          if (best === 0) {
            allMatched = false;
            break;
          }
          total += best;
        }
        if (allMatched) ranked.push({ item, score: total });
      }
      ranked.sort((a, b) => b.score - a.score);
    }

    state.searchResults = ranked.slice(0, 30).map((r) => r.item);
    if (state.searchSelectedIdx >= state.searchResults.length) {
      state.searchSelectedIdx = 0;
    }

    $('globalSearchCount').textContent = tokens.length
      ? `找到 ${ranked.length} 筆結果`
      : `快速瀏覽（共 ${corpus.length} 筆可搜尋項目）`;

    const wrap = $('globalSearchResults');
    if (state.searchResults.length === 0) {
      wrap.innerHTML = '<div class="empty-state">找不到符合的標題或內容，試試簡短關鍵字或空白分隔詞彙。</div>';
      return;
    }

    wrap.innerHTML = state.searchResults
      .map(
        (it, idx) => `
        <button type="button" class="search-result-item ${idx === state.searchSelectedIdx ? 'is-selected' : ''}" data-search-idx="${idx}">
          <div class="search-result-top">
            <span class="badge ${it.badgeClass}">${esc(it.typeLabel)}</span>
            <span class="search-result-title">${highlightFuzzyText(it.title, tokens)}</span>
          </div>
          <div class="search-result-snippet">${highlightFuzzyText(it.body, tokens)}</div>
        </button>
      `
      )
      .join('');
  }

  function openSearchDialog() {
    if (!state.boot?.user) return;
    if (state.searchScope === 'member' && !isWebAdmin(state.boot.user)) {
      state.searchScope = 'all';
    }
    state.searchQuery = '';
    state.searchSelectedIdx = 0;
    $('globalSearchInput').value = '';
    document.querySelectorAll('[data-search-scope]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.searchScope === state.searchScope);
    });
    renderGlobalSearchResults();
    openDialog('searchDialog');
    setTimeout(() => $('globalSearchInput').focus(), 20);
  }

  async function activateSearchResult(idx) {
    const item = state.searchResults[idx];
    if (!item) return;
    closeDialog('searchDialog');
    if (item.type === 'task') {
      openTaskDetail(item.id);
    } else if (item.type === 'announcement') {
      state.infoSubTab = 'announcements';
      switchTab('info');
      renderInfoTab();
      api.recordView('announcement', item.id).then((view) => {
        if (view) {
          mergeRecordedView(view);
          renderInfoTab();
        }
      }).catch(() => {});
    } else if (item.type === 'link') {
      state.infoSubTab = 'links';
      switchTab('info');
      renderInfoTab();
      if (item.linkType !== 'web' && item.url) {
        try {
          await navigator.clipboard.writeText(item.url);
          toast(`已複製路徑：${item.title}`);
        } catch (_) {
          toast(`路徑：${item.url}`);
        }
      }
    } else if (item.type === 'member' && isWebAdmin(state.boot?.user)) {
      switchTab('org');
      openEditUserModal(item.id);
    }
  }

  // =========================================================================
  // 事件綁定
  // =========================================================================

  function bindEvents() {
    // 快捷鍵 Ctrl+K / Cmd+K 開啟全站模糊搜尋
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (!state.boot?.user) return;
        e.preventDefault();
        const dlg = $('searchDialog');
        if (dlg.open) closeDialog('searchDialog');
        else openSearchDialog();
      }
    });

    $('btnOpenSearch').addEventListener('click', openSearchDialog);
    $('btnSearchMobile').addEventListener('click', openSearchDialog);

    $('globalSearchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      state.searchSelectedIdx = 0;
      renderGlobalSearchResults();
    });

    $('globalSearchInput').addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (state.searchResults.length) {
          state.searchSelectedIdx = (state.searchSelectedIdx + 1) % state.searchResults.length;
          renderGlobalSearchResults();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (state.searchResults.length) {
          state.searchSelectedIdx = (state.searchSelectedIdx - 1 + state.searchResults.length) % state.searchResults.length;
          renderGlobalSearchResults();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (state.searchResults.length) activateSearchResult(state.searchSelectedIdx);
      }
    });

    document.querySelectorAll('[data-search-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.searchScope = btn.dataset.searchScope;
        state.searchSelectedIdx = 0;
        document.querySelectorAll('[data-search-scope]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderGlobalSearchResults();
      });
    });

    $('globalSearchResults').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-search-idx]');
      if (btn) activateSearchResult(Number(btn.dataset.searchIdx));
    });

    // 通用彈窗關閉
    document.addEventListener('click', (e) => {
      const closeTarget = e.target.closest('[data-close-dialog]');
      if (closeTarget) {
        const id = closeTarget.getAttribute('data-close-dialog');
        if (id === 'taskDetailDialog') stopReadTimer();
        closeDialog(id);
      }
    });

    // 即時文字編輯模式點擊攔截
    document.addEventListener('click', (e) => {
      if (!state.textEditMode) return;
      const target = e.target.closest('[data-site-text]');
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      const key = target.getAttribute('data-site-text');
      const meta = SITE_TEXT_MAP[key];
      if (!meta) return;
      $('qtKey').value = key;
      $('qtTitle').textContent = `編輯：${meta.label}`;
      $('qtDefaultHint').textContent = `預設文字：「${meta.defaultValue}」`;
      $('qtValue').value = siteText(key);
      $('qtValue').maxLength = meta.max || 120;
      openDialog('quickTextDialog');
    }, true);

    // 登入表單與快速體驗按鈕
    $('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('loginError');
      errEl.hidden = true;
      const btn = $('loginSubmitBtn');
      btn.disabled = true;
      try {
        state.boot = await api.login($('loginUsername').value.trim(), $('loginPassword').value);
        $('loginView').hidden = true;
        $('appView').hidden = false;
        renderApp();
        startPolling();
      } catch (err) {
        errEl.textContent = err.message || '登入失敗';
        errEl.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });

    $('demoQuickBox').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-demo-user]');
      if (!btn) return;
      $('loginUsername').value = btn.dataset.demoUser;
      $('loginPassword').value = btn.dataset.demoPass;
      $('loginForm').requestSubmit();
    });

    // 主導覽切換
    document.querySelectorAll('.jp-nav-item[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 登出
    const doLogout = async () => {
      if (state.pollTimer) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
      }
      try {
        await api.logout();
      } catch (_) {
        // ignore
      }
      state.boot = null;
      resetTransientUIState();
      $('appView').hidden = true;
      $('loginView').hidden = false;
      $('loginPassword').value = '';
    };
    $('btnLogout').addEventListener('click', doLogout);
    $('btnLogoutMobile').addEventListener('click', doLogout);

    // 重置展示資料
    $('btnResetDemo').addEventListener('click', () => {
      api.resetDemo();
      toast('展示資料已重置，請重新登入');
      doLogout();
    });

    // 通知中心
    $('btnNotifications').addEventListener('click', renderNotifDialog);
    $('btnNotifMobile').addEventListener('click', renderNotifDialog);
    $('btnMarkAllRead').addEventListener('click', async () => {
      try {
        await api.markNotificationRead({ all: true });
        (state.boot?.notifications || []).forEach((n) => {
          n.isRead = true;
        });
        renderApp();
        renderNotifDialog();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('notifList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-notif-open-task]');
      if (!btn) return;
      closeDialog('notifDialog');
      openTaskDetail(btn.dataset.notifOpenTask);
    });

    // 自動提醒彈窗點進作業詳情
    $('autoReminderList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-reminder-open-task]');
      if (!btn) return;
      closeDialog('autoReminderDialog');
      openTaskDetail(btn.dataset.reminderOpenTask);
    });

    const updateDesktopNotifStatus = () => {
      const el = $('desktopNotifStatus');
      if (!el) return;
      if (globalThis.location?.protocol === 'file:') {
        el.textContent = '目前為本機檔案開啟模式（file://），瀏覽器安全政策不開放系統通知；請改用 https:// 或本機伺服器開啟。';
        return;
      }
      if (!('Notification' in globalThis)) {
        el.textContent = '目前瀏覽器不支援系統桌面通知功能。';
        return;
      }
      const p = Notification.permission;
      if (p === 'granted') el.textContent = '通知狀態：已授權（點擊「測試系統通知」即可從 Windows 右下角彈出測試卡片）。';
      else if (p === 'denied') el.textContent = '通知狀態：已被瀏覽器封鎖（請點網址列左側鎖頭圖示將「通知」改為允許）。';
      else el.textContent = '通知狀態：尚未授權（點擊「測試系統通知」時瀏覽器會詢問是否允許）。';
    };

    const triggerTestDesktopNotification = async () => {
      if (globalThis.location?.protocol === 'file:') {
        toast('本機直接雙擊開啟（file://）受瀏覽器安全限制無法彈出系統通知，請使用線上網址或啟動本地伺服器測試。', 'error');
        updateDesktopNotifStatus();
        return;
      }
      if (!('Notification' in globalThis)) {
        toast('目前使用的瀏覽器不支援桌面系統通知。', 'error');
        updateDesktopNotifStatus();
        return;
      }
      let perm = Notification.permission;
      if (perm === 'default') {
        try {
          perm = await Notification.requestPermission();
        } catch (_) {
          perm = Notification.permission;
        }
      }
      updateDesktopNotifStatus();
      if (perm !== 'granted') {
        toast('瀏覽器尚未允許通知，請點網址列左側圖示開啟「通知」權限後再試。', 'error');
        return;
      }
      try {
        const userName = state.boot?.user?.displayName || '同仁';
        const notif = new Notification(`${siteText('deptName')}作業平台・系統通知測試`, {
          body: `${userName} 您好！這是一則 Windows 系統桌面通知測試，點擊通知可回到平台視窗。`,
          icon: './favicon.svg',
          tag: `dt-portal-test-${Date.now()}`,
        });
        notif.onclick = () => {
          globalThis.focus();
          notif.close();
        };
        toast('已送出 Windows 系統通知！若未看到請檢查右下角通知中心或是否開啟勿擾模式。');
      } catch (err) {
        toast(err?.message || '無法顯示系統通知', 'error');
      }
    };

    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-test-desktop-notif]');
      if (btn) triggerTestDesktopNotification();
    });

    // 個人設定與密碼
    $('btnSettings').addEventListener('click', () => {
      const u = state.boot.user;
      $('prefPopup').checked = Boolean(u.notifyPopup);
      $('prefDesktop').checked = Boolean(u.notifyDesktop);
      $('prefDays').value = String(u.remindDays ?? 3);
      $('oldPwd').value = '';
      $('newPwd').value = '';
      updateDesktopNotifStatus();
      openDialog('settingsDialog');
    });

    $('prefsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const wantDesktop = $('prefDesktop').checked;
        if (wantDesktop && 'Notification' in globalThis && Notification.permission === 'default') {
          await Notification.requestPermission();
        }
        const res = await api.updatePreferences({
          notifyPopup: $('prefPopup').checked,
          notifyDesktop: wantDesktop,
          remindDays: Number($('prefDays').value),
        });
        if (res?.user) state.boot.user = res.user;
        renderApp();
        toast('提醒偏好已儲存');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('pwdForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.changePassword($('oldPwd').value, $('newPwd').value);
        $('oldPwd').value = '';
        $('newPwd').value = '';
        toast('密碼已更新');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // 我的作業篩選與詳情開啟
    document.querySelectorAll('[data-my-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.myFilter = btn.dataset.myFilter;
        document.querySelectorAll('[data-my-filter]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderMyTab();
      });
    });

    $('myTasksList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-task]');
      if (btn) openTaskDetail(btn.dataset.openTask);
    });

    $('tdLinkAnchor').addEventListener('click', async (e) => {
      const pathToCopy = e.currentTarget.dataset.copyTaskPath;
      if (!pathToCopy) return;
      e.preventDefault();
      try {
        await navigator.clipboard.writeText(pathToCopy);
        toast('已複製作業路徑至剪貼簿');
      } catch (_) {
        toast(`作業路徑：${pathToCopy}`);
      }
    });

    $('tdSubmitForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.detailRemaining > 0) return;
      try {
        state.boot = await api.submitTask(state.detailTaskId, $('tdNote').value.trim());
        stopReadTimer();
        closeDialog('taskDetailDialog');
        renderApp();
        toast('已回報繳交，狀態已更新為「已完成」');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // 團隊進度篩選與互動
    $('teamGroupFilter').addEventListener('change', (e) => {
      state.teamGroupFilter = e.target.value;
      renderTeamTab();
    });

    $('teamOverviewList').addEventListener('click', async (e) => {
      const openOrgBtn = e.target.closest('[data-open-task-org]');
      if (openOrgBtn) {
        openTaskOrgStatusDialog(openOrgBtn.dataset.openTaskOrg);
        return;
      }
      const viewersBtn = e.target.closest('[data-open-viewers]');
      if (viewersBtn) {
        const [t, id] = viewersBtn.dataset.openViewers.split(':');
        openViewersDialog(t, id);
        return;
      }
      const chaseBtn = e.target.closest('[data-chase-task]');
      if (chaseBtn) {
        try {
          const res = await api.sendChase(chaseBtn.dataset.chaseTask);
          if (res?.bootstrap) state.boot = res.bootstrap;
          renderApp();
          toast(`已發送催繳通知給 ${res.notifiedCount} 位直屬同仁`);
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      const editBtn = e.target.closest('[data-edit-item]');
      if (editBtn) {
        const [t, id] = editBtn.dataset.editItem.split(':');
        openEditItemModal(t, id);
        return;
      }
      const delBtn = e.target.closest('[data-delete-item]');
      if (delBtn) {
        const [t, id] = delBtn.dataset.deleteItem.split(':');
        if (!globalThis.confirm('確定要刪除此作業嗎？刪除後無法復原。')) return;
        try {
          state.boot = await api.deleteTask(id);
          renderApp();
          toast('已刪除作業');
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    });

    // 團隊進度「繳交狀態組織圖」彈窗內 Group 切換與直屬催繳
    $('taskOrgGroupTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-task-org-group]');
      if (!btn) return;
      state.taskOrgStatusGroup = btn.dataset.taskOrgGroup;
      renderTaskOrgStatusDialog();
    });

    $('taskOrgChaseWrap').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-dialog-chase-task]');
      if (!btn) return;
      try {
        const res = await api.sendChase(btn.dataset.dialogChaseTask);
        if (res?.bootstrap) state.boot = res.bootstrap;
        renderApp();
        renderTaskOrgStatusDialog();
        toast(`已發送催繳通知給 ${res.notifiedCount} 位直屬同仁`);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // 公告與連結子分頁與互動
    document.querySelectorAll('[data-info-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.infoSubTab = btn.dataset.infoSubtab;
        renderInfoTab();
      });
    });

    $('tab-info').addEventListener('click', async (e) => {
      const viewersBtn = e.target.closest('[data-open-viewers]');
      if (viewersBtn) {
        const [t, id] = viewersBtn.dataset.openViewers.split(':');
        openViewersDialog(t, id);
        return;
      }
      const editBtn = e.target.closest('[data-edit-item]');
      if (editBtn) {
        const [t, id] = editBtn.dataset.editItem.split(':');
        openEditItemModal(t, id);
        return;
      }
      const delBtn = e.target.closest('[data-delete-item]');
      if (delBtn) {
        const [t, id] = delBtn.dataset.deleteItem.split(':');
        if (!globalThis.confirm('確定要刪除此項目嗎？')) return;
        try {
          state.boot = t === 'announcement' ? await api.deleteAnnouncement(id) : await api.deleteLink(id);
          renderApp();
          toast('已刪除項目');
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      const copyNoticeBtn = e.target.closest('[data-copy-notice-url]');
      if (copyNoticeBtn) {
        const url = copyNoticeBtn.dataset.copyNoticeUrl;
        try {
          await navigator.clipboard.writeText(url);
          toast('已複製公告路徑至剪貼簿');
        } catch (_) {
          toast(`路徑：${url}`);
        }
        return;
      }
      const copyBtn = e.target.closest('[data-copy-link]');
      if (copyBtn) {
        const url = copyBtn.dataset.copyUrl;
        try {
          await navigator.clipboard.writeText(url);
          toast('已複製路徑至剪貼簿');
        } catch (_) {
          toast(`路徑：${url}`);
        }
        return;
      }
      const annRow = e.target.closest('[data-view-item]');
      if (annRow) {
        const [t, id] = annRow.dataset.viewItem.split(':');
        api.recordView(t, id).then((view) => {
          if (view) {
            mergeRecordedView(view);
            renderInfoTab();
          }
        }).catch(() => {});
      }
    });

    // 部門組織圖互動
    $('orgGroupTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-org-group-tab]');
      if (!btn) return;
      state.selectedOrgGroup = btn.dataset.orgGroupTab;
      renderOrgTab();
    });

    $('userSearchInput').addEventListener('input', (e) => {
      state.userSearch = e.target.value;
      renderOrgTab();
    });

    $('btnOrgViewTree').addEventListener('click', () => {
      state.orgViewMode = 'tree';
      renderOrgTab();
    });
    $('btnOrgViewTable').addEventListener('click', () => {
      state.orgViewMode = 'table';
      renderOrgTab();
    });
    $('btnOpenImportUsers').addEventListener('click', openImportUsersDialog);
    $('btnOrgQuickAddGroup').addEventListener('click', () => openCreateUserModal({ mode: 'group' }));
    $('btnOpenCreateUser').addEventListener('click', () => openCreateUserModal({ mode: 'member', groupName: state.selectedOrgGroup === '__all__' ? '' : state.selectedOrgGroup }));

    const handleOrgClick = (e) => {
      const addBtn = e.target.closest('[data-org-quick-add]');
      if (addBtn) {
        openCreateUserModal({
          mode: addBtn.dataset.orgQuickAdd,
          groupName: addBtn.dataset.group || '',
          teamName: addBtn.dataset.team || '',
        });
        return;
      }
      const editBtn = e.target.closest('[data-edit-user]');
      if (editBtn) {
        openEditUserModal(editBtn.dataset.editUser);
      }
    };
    $('orgChartWrap').addEventListener('click', handleOrgClick);
    $('usersTableBody').addEventListener('click', handleOrgClick);

    $('createUserForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const groupName = $('uNewGroup').value.trim();
        state.boot = await api.createUser({
          username: $('uNewUsername').value.trim(),
          displayName: $('uNewName').value.trim(),
          groupName,
          teamName: $('uNewTeam').value.trim(),
          role: $('uNewRole').value,
          permissionLevel: Number($('uNewPerm').value),
          password: $('uNewPassword').value,
        });
        if (groupName && groupName !== '技術部') state.selectedOrgGroup = groupName;
        closeDialog('createUserDialog');
        renderApp();
        toast('已新增部門成員');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('editUserForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const selectedPerm = document.querySelector('input[name="euPerm"]:checked')?.value || '1';
        const payload = {
          displayName: $('euName').value.trim(),
          groupName: $('euGroup').value.trim(),
          teamName: $('euTeam').value.trim(),
          role: $('euRole').value,
          permissionLevel: Number(selectedPerm),
          active: $('euActive').value === '1',
        };
        const resetPwd = $('euResetPwd').value;
        if (resetPwd) payload.resetPassword = resetPwd;
        state.boot = await api.updateUser($('euId').value, payload);
        closeDialog('editUserDialog');
        renderApp();
        toast('已更新成員資料與網頁權限');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('btnDeleteUser').addEventListener('click', async () => {
      const uid = $('euId').value;
      const name = $('euName').value.trim() || uid;
      if (!uid) return;
      if (!globalThis.confirm(`確定要永久刪除「${name}」嗎？刪除後其帳號與個人紀錄將一併移除且無法復原。`)) return;
      try {
        state.boot = await api.deleteUser(uid);
        closeDialog('editUserDialog');
        renderApp();
        toast(`已刪除成員「${name}」`);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Excel / CSV 批次匯入互動
    $('btnDownloadExcelTpl').addEventListener('click', () => {
      if (globalThis.DTPortalExcel?.downloadExcelTemplate) {
        globalThis.DTPortalExcel.downloadExcelTemplate();
        toast('已下載 Excel 匯入範本（.xlsx）');
      }
    });

    $('excelFileInput').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      $('importFileName').textContent = file.name;
      try {
        const matrix = await globalThis.DTPortalExcel.parseSpreadsheetFile(file);
        state.importParsedRows = globalThis.DTPortalExcel.normalizeImportedRows(matrix);
        renderImportPreview();
      } catch (err) {
        state.importParsedRows = [];
        $('importPreviewWrap').hidden = true;
        $('importPreviewSummary').textContent = err.message || '無法解析檔案';
        $('importErrorSummary').textContent = '';
        $('btnConfirmImportUsers').disabled = true;
        toast(err.message || '檔案解析失敗', 'error');
      }
    });

    $('importDuplicateMode').addEventListener('change', () => {
      if (state.importParsedRows.length > 0) renderImportPreview();
    });

    $('btnConfirmImportUsers').addEventListener('click', async () => {
      const superAdmin = isSuperAdmin(state.boot?.user);
      const validRows = (state.importParsedRows || []).filter(
        (r) => (!r.issues || r.issues.length === 0) && (r.permissionLevel < 4 || superAdmin)
      );
      if (validRows.length === 0) return;
      const btn = $('btnConfirmImportUsers');
      btn.disabled = true;
      try {
        const res = await api.importUsers(validRows, $('importDuplicateMode').value);
        if (res?.bootstrap) state.boot = res.bootstrap;
        closeDialog('importUsersDialog');
        renderApp();
        const parts = [`新增 ${res.created || 0} 人`];
        if (res.updated) parts.push(`更新 ${res.updated} 人`);
        if (res.skipped) parts.push(`略過 ${res.skipped} 人`);
        toast(`Excel 匯入完成：${parts.join('、')}`);
      } catch (err) {
        toast(err.message || '匯入失敗', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    // 審核與管理頁互動
    $('pendingReviewList').addEventListener('click', async (e) => {
      const confirmBtn = e.target.closest('[data-confirm-sub]');
      if (confirmBtn) {
        const [taskId, userId] = confirmBtn.dataset.confirmSub.split(':');
        try {
          state.boot = await api.reviewSubmission(taskId, userId, 'confirm');
          renderApp();
          toast('已核准作業回報');
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      const rejectBtn = e.target.closest('[data-reject-sub]');
      if (rejectBtn) {
        const [taskId, userId] = rejectBtn.dataset.rejectSub.split(':');
        const t = (state.boot.tasks || []).find((x) => x.id === taskId);
        const m = memberById(userId);
        $('rejectTaskId').value = taskId;
        $('rejectUserId').value = userId;
        $('rejectTargetText').textContent = `對象：${m?.displayName || userId} ・ 作業：${t?.title || taskId}`;
        $('rejectReason').value = '';
        openDialog('rejectDialog');
      }
    });

    $('rejectForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        state.boot = await api.reviewSubmission($('rejectTaskId').value, $('rejectUserId').value, 'reject', $('rejectReason').value.trim());
        closeDialog('rejectDialog');
        renderApp();
        toast('已退回並通知該同仁');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // 快捷管理彈窗按鈕
    $('btnOpenCreateTaskDialog').addEventListener('click', openCreateTaskModal);
    $('btnOpenCreateContentDialog').addEventListener('click', () => {
      $('createNoticeForm').reset();
      $('createLinkForm').reset();
      openDialog('createContentDialog');
    });
    $('btnOpenViewsOverviewDialog').addEventListener('click', openViewsOverviewDialog);
    $('btnOpenSiteTextDialog').addEventListener('click', openSiteTextDialog);

    $('viewsOverviewBody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-viewers]');
      if (!btn) return;
      const [t, id] = btn.dataset.openViewers.split(':');
      openViewersDialog(t, id);
    });

    // 發布公告 / 連結彈窗內切換
    document.querySelectorAll('[data-content-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.contentMode;
        document.querySelectorAll('[data-content-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
        $('createNoticeForm').hidden = m !== 'ann';
        $('createLinkForm').hidden = m !== 'link';
      });
    });

    $('createTaskForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        state.boot = await api.createTask({
          title: $('mTaskTitle').value.trim(),
          desc: $('mTaskDesc').value.trim(),
          taskType: $('mTaskType').value,
          cycle: $('mTaskCycle').value.trim(),
          trackerLevel: $('mTaskLevel').value,
          targetGroup: $('mTaskGroup').value,
          targetTeam: $('mTaskTeam').value,
          dueDate: $('mTaskDue').value,
          linkUrl: $('mTaskLinkUrl').value.trim(),
        });
        closeDialog('createTaskDialog');
        renderApp();
        toast('已發布新作業');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('createNoticeForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        state.boot = await api.createAnnouncement({
          title: $('nTitle').value.trim(),
          content: $('nContent').value.trim(),
          linkUrl: $('nLinkUrl').value.trim(),
          category: $('nCategory').value,
          pinned: $('nPinned').checked,
        });
        closeDialog('createContentDialog');
        renderApp();
        toast('已發布部門公告');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('createLinkForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        state.boot = await api.createLink({
          title: $('lTitle').value.trim(),
          subtitle: $('lSub').value.trim(),
          type: $('lType').value,
          url: $('lUrl').value.trim(),
        });
        closeDialog('createContentDialog');
        renderApp();
        toast('已新增常用連結');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('editItemForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const type = $('editItemType').value;
      const id = $('editItemId').value;
      try {
        if (type === 'task') {
          state.boot = await api.updateTask(id, {
            title: $('eTitle').value.trim(),
            desc: $('eDesc').value.trim(),
            taskType: $('eTaskType').value,
            cycle: $('eTaskCycle').value.trim(),
            trackerLevel: $('eTaskLevel').value,
            targetGroup: $('eTaskGroup').value,
            targetTeam: $('eTaskTeam').value,
            dueDate: $('eTaskDue').value,
            linkUrl: $('eTaskLinkUrl').value.trim(),
          });
        } else if (type === 'announcement') {
          state.boot = await api.updateAnnouncement(id, {
            title: $('eTitle').value.trim(),
            content: $('eDesc').value.trim(),
            linkUrl: $('eAnnLinkUrl').value.trim(),
            category: $('eAnnCategory').value,
            pinned: $('eAnnPinned').checked,
          });
        } else if (type === 'link') {
          state.boot = await api.updateLink(id, {
            title: $('eTitle').value.trim(),
            subtitle: $('eDesc').value.trim(),
            type: $('eLinkType').value,
            url: $('eLinkUrl').value.trim(),
          });
        }
        closeDialog('editItemDialog');
        renderApp();
        toast('已儲存變更');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // 即時文字編輯與集中文字設定
    const setTextEditMode = (on) => {
      state.textEditMode = Boolean(on);
      document.body.classList.toggle('is-text-edit-mode', state.textEditMode);
      $('textEditBanner').hidden = !state.textEditMode;
    };
    $('btnToggleTextEdit').addEventListener('click', () => setTextEditMode(!state.textEditMode));
    $('btnExitTextEdit').addEventListener('click', () => setTextEditMode(false));
    $('btnOpenAllTextFromBanner').addEventListener('click', () => {
      setTextEditMode(false);
      openSiteTextDialog();
    });

    $('quickTextForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const key = $('qtKey').value;
        state.boot = await api.updateSettings({ [key]: $('qtValue').value.trim() });
        closeDialog('quickTextDialog');
        renderApp();
        toast('已更新顯示文字');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('qtResetSingleBtn').addEventListener('click', async () => {
      const key = $('qtKey').value;
      const def = DEFAULT_SITE_TEXT[key] ?? '';
      try {
        state.boot = await api.updateSettings({ [key]: def });
        closeDialog('quickTextDialog');
        renderApp();
        toast('已恢復此項預設文字');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('siteTextForm').addEventListener('input', () => {
      state.siteTextDirty = true;
    });

    $('siteTextForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const payload = {};
        $('siteTextForm').querySelectorAll('[data-st-key]').forEach((inp) => {
          payload[inp.dataset.stKey] = inp.value.trim();
        });
        state.boot = await api.updateSettings(payload);
        state.siteTextDirty = false;
        closeDialog('siteTextDialog');
        renderApp();
        toast('已儲存全部網站文字');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('btnResetSiteText').addEventListener('click', async () => {
      if (!globalThis.confirm('確定要將全部顯示文字恢復為預設值嗎？')) return;
      try {
        state.boot = await api.updateSettings({ reset: true });
        state.siteTextDirty = false;
        closeDialog('siteTextDialog');
        renderApp();
        toast('已恢復全部預設文字');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('btnExportSiteText').addEventListener('click', () => {
      const data = {};
      for (const f of SITE_TEXT_SCHEMA) data[f.key] = siteText(f.key);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'site-text-backup.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    $('inputImportSiteText').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        state.boot = await api.updateSettings(parsed);
        closeDialog('siteTextDialog');
        renderApp();
        toast('已匯入網站顯示文字');
      } catch (err) {
        toast(err.message || 'JSON 格式錯誤', 'error');
      } finally {
        e.target.value = '';
      }
    });
  }

  function startPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(async () => {
      if (!state.boot) return;
      try {
        const fresh = await api.bootstrap();
        if (fresh) {
          state.boot = fresh;
          renderApp();
        }
      } catch (_) {
        // ignore transient poll errors
      }
    }, 5 * 60 * 1000);
  }

  // =========================================================================
  // 啟動初始化
  // =========================================================================

  async function init() {
    bindEvents();
    const mode = await api.detectMode();
    $('demoQuickBox').hidden = mode !== 'demo';
    applySiteTexts(api.getPublicSettings());

    try {
      const boot = await api.bootstrap();
      if (boot && boot.user) {
        state.boot = boot;
        $('loginView').hidden = true;
        $('appView').hidden = false;
        renderApp();
        startPolling();
        return;
      }
    } catch (_) {
      // fall through to login view
    }

    $('loginView').hidden = false;
    $('appView').hidden = true;
  }

  init();
})();
