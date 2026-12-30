import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createAppServer, loadDotEnvFile } from '../server/index.mjs';
import { initDatabase, initDatabaseAdapter } from '../server/db.mjs';
import { translateSqlToPostgres } from '../server/db-adapter.mjs';

let server;
let baseUrl;

async function req(pathname, { method = 'GET', body, cookie, csrf } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-json response
  }
  return { res, text, json };
}

async function loginAs(username, password) {
  const { res, json } = await req('/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  assert.equal(res.status, 200, `Expected 200 login for ${username}, got ${res.status}`);
  const setCookie = res.headers.get('set-cookie') || '';
  assert(setCookie.includes('HttpOnly'), 'Session cookie missing HttpOnly');
  assert(setCookie.includes('SameSite=Lax'), 'Session cookie missing SameSite=Lax');
  const cookiePair = setCookie.split(';')[0];
  return { cookie: cookiePair, csrf: json.csrfToken, data: json };
}

describe('dt-portal-online server & security suite', () => {
  before(async () => {
    const app = await createAppServer({ dbPath: ':memory:', adminInitPassword: 'Admin@2026' });
    server = app.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('enforces strict CSP and security headers without unsafe-inline', async () => {
    const { res, text } = await req('/');
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy') || '';
    assert(csp.includes("script-src 'self'"), 'Missing script-src self');
    assert(csp.includes("style-src 'self'"), 'Missing style-src self');
    assert(!csp.includes('unsafe-inline'), 'CSP must not allow unsafe-inline');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
    assert(text.includes('<meta name="robots" content="noindex, nofollow, noarchive">'), 'index.html missing noindex meta tag');
    assert(!/\sstyle\s*=/i.test(text), 'index.html contains inline style attribute');
    assert(!/\son[a-z]+\s*=/i.test(text), 'index.html contains inline event handler');
  });

  it('blocks static file path traversal', async () => {
    const { res } = await req('/%2e%2e/package.json');
    assert(res.status === 403 || res.status === 404, `Unexpected status ${res.status}`);
  });

  it('rejects unauthenticated access to protected APIs', async () => {
    const { res } = await req('/api/bootstrap');
    assert.equal(res.status, 401);
  });

  it('authenticates users, protects CSRF, defaults desktop notifications on, and never leaks password hashes', async () => {
    const lee = await loginAs('lee', 'Member@2026');
    assert.equal(lee.data.user.username, 'lee');
    assert.equal(lee.data.user.role, 'member');
    assert.equal(lee.data.user.notifyDesktop, true, 'Default user should have desktop notifications enabled');
    assert(!JSON.stringify(lee.data).includes('scrypt$'), 'Password hash leaked in API payload!');

    const admin = await loginAs('makoto', 'Admin@2026');
    const created = await req('/api/users', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { username: 'lin_test', displayName: '林測試', groupName: '第一組', role: 'member', password: 'Password@2026' },
    });
    assert.equal(created.res.status, 201);
    const createdUser = created.json.bootstrap.allUsers.find((u) => u.username === 'lin_test');
    assert.equal(createdUser.notifyDesktop, true, 'Newly created user should have desktop notifications enabled by default');

    // Missing CSRF token on state-changing call must return 403
    const noCsrf = await req('/api/tasks/t02/submit', {
      method: 'POST',
      cookie: lee.cookie,
      body: { note: 'no csrf' },
    });
    assert.equal(noCsrf.res.status, 403);
  });

  it('enforces RBAC between member, leader, and admin', async () => {
    const lee = await loginAs('lee', 'Member@2026');
    const wang = await loginAs('wang', 'Member@2026');
    const admin = await loginAs('makoto', 'Admin@2026');

    // Member cannot create tasks or users
    const mCreateTask = await req('/api/tasks', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { title: 'Unauthorized Task' },
    });
    assert.equal(mCreateTask.res.status, 403);

    // Leader cannot create users
    const lCreateUser = await req('/api/users', {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: { username: 'new1', displayName: 'New', password: 'Password@123' },
    });
    assert.equal(lCreateUser.res.status, 403);

    // Leader (第一組) cannot review member in 第二組 (lee)
    const lCrossReview = await req('/api/tasks/t02/review', {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: { userId: 'u_lee', action: 'confirm' },
    });
    assert.equal(lCrossReview.res.status, 403);

    // Admin cannot deactivate the last active admin
    const selfDisable = await req('/api/users/u_admin', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { active: false },
    });
    assert.equal(selfDisable.res.status, 400);
  });

  it('handles personalized submission (instant confirm), rejection notification, and chase workflow end-to-end', async () => {
    const lee = await loginAs('lee', 'Member@2026');
    const admin = await loginAs('makoto', 'Admin@2026');

    // Lee submits t02 -> immediately confirmed without requiring manual review
    const sub = await req('/api/tasks/t02/submit', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { note: '完成編號 #9999' },
    });
    assert.equal(sub.res.status, 200);
    const leeSub = sub.json.bootstrap.tasks.find((t) => t.id === 't02').submissions.find((s) => s.userId === 'u_lee');
    assert.equal(leeSub.status, 'confirmed', 'Submitted task must be confirmed immediately without review');

    // Admin does NOT receive pending review notification
    const adminBoot = await req('/api/bootstrap', { cookie: admin.cookie });
    assert(!adminBoot.json.notifications.some((n) => n.type === 'review' && n.body.includes('李俊傑')));

    // Admin can still manually reject/reset if needed via review endpoint
    const rej = await req('/api/tasks/t02/review', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { userId: 'u_lee', action: 'reject', rejectReason: '請補附分數畫面' },
    });
    assert.equal(rej.res.status, 200);

    // Lee receives rejected notification
    const leeBoot = await req('/api/bootstrap', { cookie: lee.cookie });
    assert(leeBoot.json.notifications.some((n) => n.type === 'rejected' && n.body.includes('請補附分數畫面')));

    // Admin sends chase notifications
    const chase = await req('/api/tasks/t01/chase', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {},
    });
    assert.equal(chase.res.status, 200);
    assert(chase.json.notifiedCount >= 1);
  });

  it('rejects malicious link schemes', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');
    const bad = await req('/api/links', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: 'XSS', url: 'javascript:alert(1)' },
    });
    assert.equal(bad.res.status, 400);
  });

  it('enforces login rate limiting after repeated failures', async () => {
    for (let i = 0; i < 10; i++) {
      const r = await req('/api/auth/login', {
        method: 'POST',
        body: { username: 'bruteforce_target', password: 'wrong' },
      });
      assert.equal(r.res.status, 401);
    }
    const blocked = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'bruteforce_target', password: 'wrong' },
    });
    assert.equal(blocked.res.status, 429);
  });

  it('records per-person item views, enforces server-side identity, skips links, and cascades on delete', async () => {
    const lee = await loginAs('lee', 'Member@2026');
    const admin = await loginAs('makoto', 'Admin@2026');

    // First view on announcement a02 (attempting to forge userId must be ignored)
    const v1 = await req('/api/views', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { itemType: 'announcement', itemId: 'a02', userId: 'u_admin' },
    });
    assert.equal(v1.res.status, 200);
    assert.equal(v1.json.view.userId, 'u_lee', 'Must record authenticated user, not forged userId');
    assert.equal(v1.json.view.viewCount, 1);
    const firstAt = v1.json.view.firstViewedAt;

    // Second view increments viewCount while preserving firstViewedAt
    const v2 = await req('/api/views', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { itemType: 'announcement', itemId: 'a02' },
    });
    assert.equal(v2.res.status, 200);
    assert.equal(v2.json.view.viewCount, 2);
    assert.equal(v2.json.view.firstViewedAt, firstAt);

    // Bootstrap payload includes the recorded view
    const boot = await req('/api/bootstrap', { cookie: admin.cookie });
    assert(
      boot.json.views.some((v) => v.itemType === 'announcement' && v.itemId === 'a02' && v.userId === 'u_lee' && v.viewCount === 2),
      'Bootstrap payload missing recorded view'
    );

    // Invalid itemType returns 400; nonexistent announcement returns 404; link view is skipped
    const badType = await req('/api/views', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { itemType: 'secret', itemId: 'a02' },
    });
    assert.equal(badType.res.status, 400);

    const missingItem = await req('/api/views', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { itemType: 'announcement', itemId: 'does_not_exist' },
    });
    assert.equal(missingItem.res.status, 404);

    const skippedLinkView = await req('/api/views', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { itemType: 'link', itemId: 'l01' },
    });
    assert.equal(skippedLinkView.res.status, 200);
    assert.equal(skippedLinkView.json.skipped, true);
    assert.equal(skippedLinkView.json.view, null);

    // Create a temporary link, verify links are never tracked in views, delete cleanly
    const createdLink = await req('/api/links', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: 'Temp Link', subtitle: 'cascade test', type: 'share', url: 'https://example.com' },
    });
    assert.equal(createdLink.res.status, 201);
    const tempLink = createdLink.json.bootstrap.links.find((l) => l.title === 'Temp Link');
    assert(tempLink, 'Temp link not found');

    const lv = await req('/api/views', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { itemType: 'link', itemId: tempLink.id },
    });
    assert.equal(lv.res.status, 200);

    const del = await req(`/api/links/${tempLink.id}`, {
      method: 'DELETE',
      cookie: admin.cookie,
      csrf: admin.csrf,
    });
    assert.equal(del.res.status, 200);
    assert(
      !del.json.bootstrap.views.some((v) => v.itemType === 'link' && v.itemId === tempLink.id),
      'Deleted link views were not cleaned up'
    );
  });

  it('allows only admins to edit published tasks, announcements, and links and records edit timestamps', async () => {
    const lee = await loginAs('lee', 'Member@2026');
    const wang = await loginAs('wang', 'Member@2026');
    const admin = await loginAs('makoto', 'Admin@2026');

    // Member & leader cannot edit published content
    const mEdit = await req('/api/announcements/a01', {
      method: 'PATCH',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { title: 'Hacked' },
    });
    assert.equal(mEdit.res.status, 403);

    const lEdit = await req('/api/tasks/t01', {
      method: 'PATCH',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: { title: 'Leader Edit' },
    });
    assert.equal(lEdit.res.status, 403);

    // Admin edits task, announcement, and link
    const tEdit = await req('/api/tasks/t01', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: '每月工時表核對（已更新）', desc: '請確認本月加班與特休紀錄' },
    });
    assert.equal(tEdit.res.status, 200);
    const updatedTask = tEdit.json.bootstrap.tasks.find((t) => t.id === 't01');
    assert.equal(updatedTask.title, '每月工時表核對（已更新）');
    assert(updatedTask.updatedAt.length >= 16, 'Task updatedAt should be recorded');
    assert.equal(updatedTask.updatedBy, 'Makoto');

    const aEdit = await req('/api/announcements/a01', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: 'DT首頁啟用說明（修訂版）', content: '新增修訂內容', category: '行政', pinned: true },
    });
    assert.equal(aEdit.res.status, 200);
    const updatedNotice = aEdit.json.bootstrap.announcements.find((a) => a.id === 'a01');
    assert.equal(updatedNotice.title, 'DT首頁啟用說明（修訂版）');
    assert(updatedNotice.updatedAt.length >= 16, 'Announcement updatedAt should be recorded');
    assert.equal(updatedNotice.updatedBy, 'Makoto');

    const badLinkEdit = await req('/api/links/l01', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: 'Bad', url: 'javascript:alert(1)' },
    });
    assert.equal(badLinkEdit.res.status, 400);

    const lOk = await req('/api/links/l01', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: '部門共用檔案入口（新版）', subtitle: '內網 NAS', type: 'folder', url: 'https://intranet.example.local/files' },
    });
    assert.equal(lOk.res.status, 200);
    const updatedLink = lOk.json.bootstrap.links.find((l) => l.id === 'l01');
    assert.equal(updatedLink.title, '部門共用檔案入口（新版）');
    assert(updatedLink.updatedAt.length >= 16, 'Link updatedAt should be recorded');
    assert.equal(updatedLink.updatedBy, 'Makoto');
  });

  it('seeds complete 技術部 roster with 6 groups, 5 teams each, totaling 120 members', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');
    const boot = await req('/api/bootstrap', { cookie: admin.cookie });
    assert.equal(boot.res.status, 200);
    assert.equal(boot.json.settings.deptName, '技術部');
    assert.equal(
      boot.json.members.filter((m) => m.username !== 'lin_test').length,
      120,
      'Expected seeded department headcount of 120'
    );

    const techMembers = boot.json.members.filter((m) => m.groupName.startsWith('技術group '));
    assert.equal(techMembers.length, 119, 'Expected 119 tech members across 6 groups');
    const groups = new Set(techMembers.map((m) => m.groupName));
    assert.equal(groups.size, 6, 'Expected 6 tech groups');

    for (let g = 1; g <= 6; g++) {
      const gName = `技術group ${g}`;
      assert(groups.has(gName), `Missing ${gName}`);
      for (let t = 1; t <= 5; t++) {
        const tName = `第${t}組`;
        const teamMembers = techMembers.filter((m) => m.groupName === gName && m.teamName === tName);
        assert(
          teamMembers.length >= 3 && teamMembers.length <= 5,
          `${gName} ${tName} has ${teamMembers.length} members (expected 3~5)`
        );
        assert(
          teamMembers.some((m) => m.role === 'leader'),
          `${gName} ${tName} missing team leader`
        );
      }
    }

    // Verify scoped task t04 applies specifically to 技術group 2 第1組 subordinate members (3 members, excluding creator chang)
    const lee = await loginAs('lee', 'Member@2026');
    const t04 = lee.data.tasks.find((t) => t.id === 't04');
    assert.equal(t04.targetGroup, '技術group 2');
    assert.equal(t04.targetTeam, '第1組');
    assert.equal(t04.applicableUserIds.length, 3);
  });

  it('enforces personal-relevance task visibility, task linkUrl validation, and delete workflows', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');
    const wang = await loginAs('wang', 'Member@2026'); // 技術group 1 / 第1組 leader
    const lee = await loginAs('lee', 'Member@2026'); // 技術group 2 / 第1組 member

    // Every user (including admin) ONLY sees tasks related to themselves (created by them or in scope)
    const adminBoot = await req('/api/bootstrap', { cookie: admin.cookie });
    assert(adminBoot.json.tasks.some((t) => t.id === 't01'));
    assert(adminBoot.json.tasks.some((t) => t.id === 't03'), 'Makoto is in 技術group 1 / 第1組 so t03 is relevant to him');
    assert(!adminBoot.json.tasks.some((t) => t.id === 't04'), 'Admin must not see unrelated leader team task t04');

    // Leader wang (技術group 1 第1組) sees t03, does NOT see t04 (技術group 2 第1組)
    const wangBoot = await req('/api/bootstrap', { cookie: wang.cookie });
    assert(wangBoot.json.tasks.some((t) => t.id === 't03'), 'Leader should see own team task t03');
    assert(!wangBoot.json.tasks.some((t) => t.id === 't04'), 'Leader must not see another team task t04');

    // Member lee (技術group 2 第1組) sees t04, does NOT see t03 (技術group 1 第1組)
    const leeBoot = await req('/api/bootstrap', { cookie: lee.cookie });
    assert(leeBoot.json.tasks.some((t) => t.id === 't04'), 'Member should see own team task t04');
    assert(!leeBoot.json.tasks.some((t) => t.id === 't03'), 'Member must not see another team task t03');

    // Member lee cannot record view or submit out-of-scope task t03
    const forbiddenView = await req('/api/views', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { itemType: 'task', itemId: 't03' },
    });
    assert.equal(forbiddenView.res.status, 403);

    // Leader-created task is forced to team level + own group/team and supports safe linkUrl
    const badLinkTask = await req('/api/tasks', {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: { title: 'Bad Link Task', linkUrl: 'javascript:alert(1)' },
    });
    assert.equal(badLinkTask.res.status, 400);

    const leaderTask = await req('/api/tasks', {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: {
        title: '第一組專屬檢查表',
        trackerLevel: 'dept', // must be downgraded to team
        targetGroup: 'all', // must be locked to wang's group
        linkUrl: 'https://intranet.example.local/g1t1-check',
      },
    });
    assert.equal(leaderTask.res.status, 201);
    const createdT = leaderTask.json.bootstrap.tasks.find((t) => t.id === leaderTask.json.id);
    assert.equal(createdT.trackerLevel, 'team');
    assert.equal(createdT.targetGroup, '技術group 1');
    assert.equal(createdT.targetTeam, '第1組');
    assert.equal(createdT.linkUrl, 'https://intranet.example.local/g1t1-check');

    // Lee (技術group 2 第1組) cannot see wang's new task
    const leeBoot2 = await req('/api/bootstrap', { cookie: lee.cookie });
    assert(!leeBoot2.json.tasks.some((t) => t.id === leaderTask.json.id), 'Subordinate-only task leaked to another group');

    // Creator wang can delete his own task; admin can delete announcements
    const delTask = await req(`/api/tasks/${leaderTask.json.id}`, {
      method: 'DELETE',
      cookie: wang.cookie,
      csrf: wang.csrf,
    });
    assert.equal(delTask.res.status, 200);
    assert(!delTask.json.bootstrap.tasks.some((t) => t.id === leaderTask.json.id));

    const tempNotice = await req('/api/announcements', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: '臨時測試公告', content: '刪除測試' },
    });
    assert.equal(tempNotice.res.status, 201);
    const createdNotice = tempNotice.json.bootstrap.announcements.find((a) => a.title === '臨時測試公告');
    const delNotice = await req(`/api/announcements/${createdNotice.id}`, {
      method: 'DELETE',
      cookie: admin.cookie,
      csrf: admin.csrf,
    });
    assert.equal(delNotice.res.status, 200);
    assert(!delNotice.json.bootstrap.announcements.some((a) => a.id === createdNotice.id));
  });

  it('allows admin to customize and reset site display text and exposes it to login screen', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');
    const lee = await loginAs('lee', 'Member@2026');

    // Non-admin cannot update site display text
    const denied = await req('/api/settings', {
      method: 'PATCH',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { deptName: '未授權部門' },
    });
    assert.equal(denied.res.status, 403);

    // Admin updates multiple display text fields (header, login page, tab, read gate)
    const updated = await req('/api/settings', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        deptName: '研發技術處',
        loginTitle: '研發技術處・作業平台',
        tabMy: '待辦作業清單',
        readGatePrefix: '請先完整閱讀說明再回報',
      },
    });
    assert.equal(updated.res.status, 200);
    assert.equal(updated.json.bootstrap.settings.deptName, '研發技術處');
    assert.equal(updated.json.bootstrap.settings.loginTitle, '研發技術處・作業平台');
    assert.equal(updated.json.bootstrap.settings.tabMy, '待辦作業清單');
    assert.equal(updated.json.bootstrap.settings.readGatePrefix, '請先完整閱讀說明再回報');

    // Unauthenticated /api/auth/session returns updated settings so login screen renders custom text
    const pubSess = await req('/api/auth/session');
    assert.equal(pubSess.res.status, 200);
    assert.equal(pubSess.json.authenticated, false);
    assert.equal(pubSess.json.settings.deptName, '研發技術處');
    assert.equal(pubSess.json.settings.loginTitle, '研發技術處・作業平台');

    // Validation rejects empty required field
    const emptyReq = await req('/api/settings', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { deptName: '   ' },
    });
    assert.equal(emptyReq.res.status, 400);

    // Reset restores defaults
    const resetRes = await req('/api/settings', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { reset: true },
    });
    assert.equal(resetRes.res.status, 200);
    assert.equal(resetRes.json.bootstrap.settings.deptName, '技術部');
    assert.equal(resetRes.json.bootstrap.settings.loginTitle, '技術部作業平台');
  });

  it('enforces team-level isolation across chase, review, submit notifications, and hidden task views', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');
    const wang = await loginAs('wang', 'Member@2026'); // 技術group 1 / 第1組 leader
    const g1t2Leader = await loginAs('g1t2_01', 'Member@2026'); // 技術group 1 / 第2組 leader
    const chen = await loginAs('chen', 'Member@2026'); // 技術group 1 / 第1組 member
    const lee = await loginAs('lee', 'Member@2026'); // 技術group 2 / 第1組 member

    // Seeded t03 submissions must only contain applicable 技術group 1 / 第1組 subordinate members (excluding creator wang)
    const t03 = wang.data.tasks.find((t) => t.id === 't03');
    assert(t03, 'Leader wang should see own team task t03');
    assert(!t03.applicableUserIds.includes('u_wang'), 'Team task creator wang must not be an assignee of own team task');
    for (const s of t03.submissions) {
      assert(t03.applicableUserIds.includes(s.userId), `Seeded submission user ${s.userId} is outside t03 scope`);
    }

    // Cross-team leader (第2組) cannot chase or review 第1組's task t03
    const crossChase = await req('/api/tasks/t03/chase', {
      method: 'POST',
      cookie: g1t2Leader.cookie,
      csrf: g1t2Leader.csrf,
      body: {},
    });
    assert.equal(crossChase.res.status, 403);

    const crossReview = await req('/api/tasks/t03/review', {
      method: 'POST',
      cookie: g1t2Leader.cookie,
      csrf: g1t2Leader.csrf,
      body: { userId: 'u_chen', action: 'confirm' },
    });
    assert.equal(crossReview.res.status, 403);

    // Cross-team leader also cannot review 第1組 member on a department-wide task (t01)
    const crossDeptReview = await req('/api/tasks/t01/review', {
      method: 'POST',
      cookie: g1t2Leader.cookie,
      csrf: g1t2Leader.csrf,
      body: { userId: 'u_chen', action: 'confirm' },
    });
    assert.equal(crossDeptReview.res.status, 403);

    // Admin cannot review a member outside an admin-created scoped task's applicable scope
    const scopedTask = await req('/api/tasks', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: '僅限第一組確認', trackerLevel: 'dept', targetGroup: '技術group 1', targetTeam: '第1組' },
    });
    assert.equal(scopedTask.res.status, 201);
    const outOfScopeReview = await req(`/api/tasks/${scopedTask.json.id}/review`, {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { userId: 'u_wu', action: 'confirm' },
    });
    assert.equal(outOfScopeReview.res.status, 400);
    await req(`/api/tasks/${scopedTask.json.id}`, { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });

    // Leader wang chasing t03 only notifies unconfirmed 第1組 subordinate members (3 members, since u_chen is confirmed)
    const validChase = await req('/api/tasks/t03/chase', {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: {},
    });
    assert.equal(validChase.res.status, 200);
    assert.equal(validChase.json.notifiedCount, 3, 'Chase on t03 must only notify unconfirmed 第1組 members');

    // Chen (第1組) submits t03 -> immediately confirmed, neither wang nor g1t2_01 gets a review notification
    const chenSub = await req('/api/tasks/t03/submit', {
      method: 'POST',
      cookie: chen.cookie,
      csrf: chen.csrf,
      body: { note: '週報已上傳' },
    });
    assert.equal(chenSub.res.status, 200);
    const wangBoot = await req('/api/bootstrap', { cookie: wang.cookie });
    const g1t2Boot = await req('/api/bootstrap', { cookie: g1t2Leader.cookie });
    assert(!wangBoot.json.notifications.some((n) => n.taskId === 't03' && n.type === 'review'));
    assert(!g1t2Boot.json.notifications.some((n) => n.taskId === 't03' && n.type === 'review'));

    // Hidden task item_views must NOT leak in /api/bootstrap to users who cannot view that task
    await req('/api/views', {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: { itemType: 'task', itemId: 't03' },
    });
    const leeBoot = await req('/api/bootstrap', { cookie: lee.cookie });
    assert(!leeBoot.json.tasks.some((t) => t.id === 't03'));
    assert(!leeBoot.json.views.some((v) => v.itemType === 'task' && v.itemId === 't03'), 'Hidden task views leaked to out-of-scope user');
  });

  it('restricts announcement/link deletion to admins, enforces atomic settings updates, and refreshes admin self-update', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');
    const wang = await loginAs('wang', 'Member@2026');

    // Leader must NOT be able to delete announcements or links
    const leaderDelNotice = await req('/api/announcements/a01', {
      method: 'DELETE',
      cookie: wang.cookie,
      csrf: wang.csrf,
    });
    assert.equal(leaderDelNotice.res.status, 403);

    const leaderDelLink = await req('/api/links/l01', {
      method: 'DELETE',
      cookie: wang.cookie,
      csrf: wang.csrf,
    });
    assert.equal(leaderDelLink.res.status, 403);

    // Deleting nonexistent announcement/link returns 404
    const missingDel = await req('/api/announcements/nonexistent_id', {
      method: 'DELETE',
      cookie: admin.cookie,
      csrf: admin.csrf,
    });
    assert.equal(missingDel.res.status, 404);

    // Atomic PATCH /api/settings: invalid field rejects without partial writes
    const beforeBoot = await req('/api/bootstrap', { cookie: admin.cookie });
    const origDept = beforeBoot.json.settings.deptName;
    const partialAttempt = await req('/api/settings', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { deptName: '不該被部分寫入的名稱', tabMy: '   ' },
    });
    assert.equal(partialAttempt.res.status, 400);
    const afterBoot = await req('/api/bootstrap', { cookie: admin.cookie });
    assert.equal(afterBoot.json.settings.deptName, origDept, 'Failed PATCH /api/settings caused partial write');

    // Admin updating own displayName receives refreshed user in bootstrap response
    const selfPatch = await req('/api/users/u_admin', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { displayName: 'Makoto（系統管理員）' },
    });
    assert.equal(selfPatch.res.status, 200);
    assert.equal(selfPatch.json.bootstrap.user.displayName, 'Makoto（系統管理員）');
    // Restore original displayName
    await req('/api/users/u_admin', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { displayName: 'Makoto（管理員）' },
    });
  });

  it('handles malformed URIs with 400, serves HEAD without body, and loads .env without overriding existing env', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');

    const badStatic = await req('/%E0%A4%A');
    assert.equal(badStatic.res.status, 400);

    const badApi = await req('/api/tasks/%E0%A4%A/submit', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {},
    });
    assert.equal(badApi.res.status, 400);

    const headRes = await fetch(`${baseUrl}/`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert(Number(headRes.headers.get('content-length')) > 0);
    assert.equal(await headRes.text(), '');

    // Verify loadDotEnvFile parses .env and preserves pre-existing process.env vars
    const tmpEnv = path.join(os.tmpdir(), `dt-portal-test-${Date.now()}.env`);
    fs.writeFileSync(tmpEnv, '# comment\nDT_TEST_LOADED="hello_world"\nDT_TEST_KEEP=from_file\n', 'utf8');
    process.env.DT_TEST_KEEP = 'from_cli';
    delete process.env.DT_TEST_LOADED;
    try {
      assert.equal(loadDotEnvFile(tmpEnv), true);
      assert.equal(process.env.DT_TEST_LOADED, 'hello_world');
      assert.equal(process.env.DT_TEST_KEEP, 'from_cli');
    } finally {
      fs.unlinkSync(tmpEnv);
      delete process.env.DT_TEST_LOADED;
      delete process.env.DT_TEST_KEEP;
    }
  });

  it('enforces offline demo mode parity in public/api.js (team isolation, note preservation, atomic settings)', async () => {
    const root = path.resolve(import.meta.dirname, '..');
    const storage = new Map();
    const sess = new Map();
    const sandbox = {
      location: { protocol: 'file:' },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      sessionStorage: {
        getItem: (k) => (sess.has(k) ? sess.get(k) : null),
        setItem: (k, v) => sess.set(k, String(v)),
        removeItem: (k) => sess.delete(k),
      },
      crypto: globalThis.crypto,
    };
    sandbox.globalThis = sandbox;
    for (const rel of ['public/roster.js', 'public/site-text.js', 'public/api.js']) {
      vm.runInNewContext(fs.readFileSync(path.join(root, rel), 'utf8'), sandbox, { filename: rel });
    }

    const client = new sandbox.DTPortalApi.PortalApiClient();
    assert.equal(await client.detectMode(), 'demo');

    // g1t2_01 (第2組 leader) cannot chase or review t03 (第1組)
    await client.login('g1t2_01', 'Member@2026');
    await assert.rejects(() => client.sendChase('t03'));
    await assert.rejects(() => client.reviewSubmission('t03', 'u_chen', 'confirm'));
    await assert.rejects(() => client.deleteAnnouncement('a01'));
    await assert.rejects(() => client.deleteLink('l01'));

    // wang (第1組 leader) chasing t03 only notifies 3 unconfirmed 第1組 members (u_chen is already confirmed) & preserves chen's note on confirm
    await client.login('wang', 'Member@2026');
    const chaseRes = await client.sendChase('t03');
    assert.equal(chaseRes.notifiedCount, 3);
    const revBoot = await client.reviewSubmission('t03', 'u_chen', 'confirm');
    const chenSub = revBoot.tasks.find((t) => t.id === 't03').submissions.find((s) => s.userId === 'u_chen');
    assert.equal(chenSub.status, 'confirmed');
    assert.equal(chenSub.note, '已上傳至週報夾', 'Demo reviewSubmission must preserve existing note');

    // Admin atomic settings update in demo mode
    await client.login('makoto', 'Admin@2026');
    await assert.rejects(() => client.updateSettings({ deptName: '不該寫入', tabMy: '' }));
    assert.equal(client.getPublicSettings().deptName, '技術部');

    // Demo mode v1.9.0: leader cannot self-approve, admin can update user via Org Chart API
    await client.login('wang', 'Member@2026');
    await client.submitTask('t01', '主管自行回報測試');
    await assert.rejects(() => client.reviewSubmission('t01', 'u_wang', 'confirm'));

    await client.login('makoto', 'Admin@2026');
    const updatedUserBoot = await client.updateUser('u_lee', { displayName: '李俊傑（測試改名）', groupName: '技術group 2', teamName: '第1組', role: 'member', active: true });
    assert.equal(updatedUserBoot.allUsers.find((u) => u.id === 'u_lee').displayName, '李俊傑（測試改名）');
  });

  it('enforces v1.9.0 rules: no leader self-review, auto-clear completed notifications, subordinate-only chase, intranet file paths, and detail-only task links', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');
    const wang = await loginAs('wang', 'Member@2026'); // 技術group 1 / 第1組 leader
    const lee = await loginAs('lee', 'Member@2026'); // 技術group 2 / 第1組 member

    // 1. Leader submits dept task t01 and tries to self-approve -> MUST return 403 (no 球員兼裁判)
    const wangSubmit = await req('/api/tasks/t01/submit', {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: { note: '主管工時已確認' },
    });
    assert.equal(wangSubmit.res.status, 200);
    const selfApprove = await req('/api/tasks/t01/review', {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: { userId: 'u_wang', action: 'confirm' },
    });
    assert.equal(selfApprove.res.status, 403, 'Leader must not be allowed to self-approve');

    // Admin CAN approve leader wang's submission, and review notification auto-clears
    const adminApproveWang = await req('/api/tasks/t01/review', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { userId: 'u_wang', action: 'confirm' },
    });
    assert.equal(adminApproveWang.res.status, 200);
    assert(
      !adminApproveWang.json.bootstrap.notifications.some((n) => n.taskId === 't01' && n.type === 'review' && n.body.includes('王小明')),
      'Review notification for 王小明 should auto-clear after admin reviews it'
    );

    // 4. Auto-clear personal notifications upon completing/submitting a task
    // Create a fresh task assigned to all -> lee receives new_task notification -> lee submits -> new_task disappears!
    const freshTask = await req('/api/tasks', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: '通知自動消除測試作業', trackerLevel: 'dept', targetGroup: 'all' },
    });
    assert.equal(freshTask.res.status, 201);
    const tid = freshTask.json.id;
    const leeBefore = await req('/api/bootstrap', { cookie: lee.cookie });
    assert(leeBefore.json.notifications.some((n) => n.taskId === tid && n.type === 'new_task'));

    // 5. Subordinate-only chase: leader wang chasing freshTask must NOT chase himself (wang is unconfirmed on freshTask)
    const wangChase = await req(`/api/tasks/${tid}/chase`, {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: {},
    });
    assert.equal(wangChase.res.status, 200);
    assert.equal(wangChase.json.notifiedCount, 4, 'Leader wang should only chase his 4 subordinate members, never himself');
    const wangAfterChase = await req('/api/bootstrap', { cookie: wang.cookie });
    assert(!wangAfterChase.json.notifications.some((n) => n.taskId === tid && n.type === 'chase'), 'Leader must not receive self-chase notification');

    // Lee submits freshTask -> lee's new_task notification automatically disappears
    const leeSubmitFresh = await req(`/api/tasks/${tid}/submit`, {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { note: '已完成' },
    });
    assert.equal(leeSubmitFresh.res.status, 200);
    assert(
      !leeSubmitFresh.json.bootstrap.notifications.some((n) => n.taskId === tid && n.type === 'new_task'),
      'Completed task notification must auto-clear from personal notifications'
    );
    await req(`/api/tasks/${tid}`, { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });

    // 3. Intranet UNC and Windows drive paths are accepted for file/folder links
    const winLink = await req('/api/links', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: '測試磁碟機文件', type: 'xls', url: 'Z:\\技術部\\測試表單.xlsx' },
    });
    assert.equal(winLink.res.status, 201);
    const createdWinLink = winLink.json.bootstrap.links.find((l) => l.title === '測試磁碟機文件');
    assert.equal(createdWinLink.url, 'Z:\\技術部\\測試表單.xlsx');
    await req(`/api/links/${createdWinLink.id}`, { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });

    // 7. Task list cards in public/app.js must not render direct external link button (detail-only link opening)
    const root = path.resolve(import.meta.dirname, '..');
    const appSrc = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const indexSrc = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
    assert(!appSrc.includes('>開啟連結 ↗</a>'), 'My Tasks card must not include direct link button');
    assert(indexSrc.includes('前往作業連結 ↗'), 'Task Detail modal must retain task link button');
  });

  it('supports v2.0.0 4-tier org hierarchy, decoupled 3-level permissions (1/2/3), clean UI wording, and legacy DB migration', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');
    const g1gl = await loginAs('g1_gl', 'Member@2026');
    const wang = await loginAs('wang', 'Member@2026');
    const lee = await loginAs('lee', 'Member@2026');

    // 1. Verify seeded 4-tier counts (1 dept_head + 6 group_leaders + 30 leaders + 83 members = 120)
    //    and Makoto (permissionLevel 3) lives inside 技術group 1 / 第1組, separate from dept_head
    const boot = await req('/api/bootstrap', { cookie: admin.cookie });
    const seededMembers = boot.json.members.filter((m) => m.username !== 'lin_test');
    assert.equal(seededMembers.length, 120);
    assert.equal(seededMembers.filter((u) => u.role === 'dept_head').length, 1);
    assert.equal(seededMembers.filter((u) => u.role === 'group_leader').length, 6);
    assert.equal(seededMembers.filter((u) => u.role === 'leader').length, 30);
    assert.equal(seededMembers.filter((u) => u.role === 'member').length, 83);
    assert.equal(seededMembers.filter((u) => u.permissionLevel === 4).length, 1);
    const makoto = seededMembers.find((u) => u.username === 'makoto');
    assert.equal(makoto.role, 'member');
    assert.equal(makoto.permissionLevel, 4);
    assert.equal(makoto.groupName, '技術group 1');

    // 2. Decoupled 4-level permission test:
    //    Lv.1 (browse) -> Lv.2 (create content, no web admin) -> Lv.3 (web admin, no template text / no Lv.4 edit) -> Lv.4 (template text & super admin)
    const leeCreateDenied = await req('/api/announcements', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { title: '權限1測試', content: '應被拒' },
    });
    assert.equal(leeCreateDenied.res.status, 403, 'Lv.1 member cannot create content');

    const promoteLv2 = await req('/api/users/u_lee', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { permissionLevel: 2 },
    });
    assert.equal(promoteLv2.res.status, 200);
    const leeCreateOk = await req('/api/announcements', {
      method: 'POST',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { title: '權限2公告測試', content: '可新增內容' },
    });
    assert.equal(leeCreateOk.res.status, 201, 'Lv.2 member CAN create content');
    const createdAnnId = leeCreateOk.json.bootstrap.announcements.find((a) => a.title === '權限2公告測試')?.id;
    const leeLv2SettingsDenied = await req('/api/settings', {
      method: 'PATCH',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { deptName: '不可修改' },
    });
    assert.equal(leeLv2SettingsDenied.res.status, 403, 'Lv.2 member CANNOT edit template text');

    const promoteLv3 = await req('/api/users/u_lee', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { permissionLevel: 3 },
    });
    assert.equal(promoteLv3.res.status, 200);
    const leeLv3DeleteOk = await req(`/api/announcements/${createdAnnId}`, {
      method: 'DELETE',
      cookie: lee.cookie,
      csrf: lee.csrf,
    });
    assert.equal(leeLv3DeleteOk.res.status, 200, 'Lv.3 web admin CAN delete published content');
    const leeLv3SettingsDenied = await req('/api/settings', {
      method: 'PATCH',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { deptName: '權限3不可改模板文字' },
    });
    assert.equal(leeLv3SettingsDenied.res.status, 403, 'Lv.3 web admin CANNOT edit template text (Lv.4 only)');
    const leeLv3EscalateDenied = await req('/api/users/u_lee', {
      method: 'PATCH',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { permissionLevel: 4 },
    });
    assert.equal(leeLv3EscalateDenied.res.status, 403, 'Lv.3 web admin CANNOT self-escalate to Lv.4');
    const leeLv3TouchLv4Denied = await req('/api/users/u_admin', {
      method: 'PATCH',
      cookie: lee.cookie,
      csrf: lee.csrf,
      body: { displayName: '嘗試修改最高權限' },
    });
    assert.equal(leeLv3TouchLv4Denied.res.status, 403, 'Lv.3 web admin CANNOT modify an existing Lv.4 user');

    await req('/api/users/u_lee', {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { permissionLevel: 1 },
    });

    // 3. group_leader creates Group-wide task (forced to own group even if another group is requested)
    const glTask = await req('/api/tasks', {
      method: 'POST',
      cookie: g1gl.cookie,
      csrf: g1gl.csrf,
      body: { title: 'Group 1 全群組週報', targetGroup: '技術group 2', targetTeam: '' },
    });
    assert.equal(glTask.res.status, 201);
    const glTaskObj = glTask.json.bootstrap.tasks.find((t) => t.id === glTask.json.id);
    assert.equal(glTaskObj.targetGroup, '技術group 1', 'group_leader task must be locked to own Group');
    assert.equal(glTaskObj.targetTeam, 'all');

    // 4. group_leader cannot self-review on dept task t01 (403)
    const glSubmit = await req('/api/tasks/t01/submit', {
      method: 'POST',
      cookie: g1gl.cookie,
      csrf: g1gl.csrf,
      body: { note: 'GL 自行回報' },
    });
    assert.equal(glSubmit.res.status, 200);
    const glSelfReview = await req('/api/tasks/t01/review', {
      method: 'POST',
      cookie: g1gl.cookie,
      csrf: g1gl.csrf,
      body: { userId: 'u_g1_gl', action: 'confirm' },
    });
    assert.equal(glSelfReview.res.status, 403, 'group_leader must not self-review');

    // 5. group_leader CAN review leader (wang) in own Group, and CANNOT review lee in Group 2
    const wangSub = await req(`/api/tasks/${glTask.json.id}/submit`, {
      method: 'POST',
      cookie: wang.cookie,
      csrf: wang.csrf,
      body: { note: '第1組週報已上傳' },
    });
    assert.equal(wangSub.res.status, 200);
    const glReviewWang = await req(`/api/tasks/${glTask.json.id}/review`, {
      method: 'POST',
      cookie: g1gl.cookie,
      csrf: g1gl.csrf,
      body: { userId: 'u_wang', action: 'confirm' },
    });
    assert.equal(glReviewWang.res.status, 200);

    const glReviewCross = await req('/api/tasks/t01/review', {
      method: 'POST',
      cookie: g1gl.cookie,
      csrf: g1gl.csrf,
      body: { userId: 'u_lee', action: 'confirm' },
    });
    assert.equal(glReviewCross.res.status, 403, 'group_leader must not review another Group');

    // 6. group_leader can chase subordinates in own Group
    const glChase = await req(`/api/tasks/${glTask.json.id}/chase`, {
      method: 'POST',
      cookie: g1gl.cookie,
      csrf: g1gl.csrf,
      body: {},
    });
    assert.equal(glChase.res.status, 200);
    assert(glChase.json.notifiedCount >= 10, 'group_leader should chase unconfirmed leaders & members in own Group');
    await req(`/api/tasks/${glTask.json.id}`, { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });

    // 7. Admin can dynamically create a new Group and a new Team inside the Org Chart
    const addNewGroup = await req('/api/users', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        username: 'g7_gl_test',
        displayName: '新群組長',
        role: 'group_leader',
        permissionLevel: 2,
        groupName: '技術group 7',
        teamName: '',
        password: 'NewUser@2026',
      },
    });
    assert.equal(addNewGroup.res.status, 201);
    const addNewTeam = await req('/api/users', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        username: 'g7_t1_lead',
        displayName: '新組長',
        role: 'leader',
        permissionLevel: 2,
        groupName: '技術group 7',
        teamName: '第1組',
        password: 'NewUser@2026',
      },
    });
    assert.equal(addNewTeam.res.status, 201);
    assert(addNewTeam.json.bootstrap.members.some((u) => u.groupName === '技術group 7' && u.role === 'group_leader'));
    assert(addNewTeam.json.bootstrap.members.some((u) => u.groupName === '技術group 7' && u.teamName === '第1組' && u.role === 'leader'));

    // 8. Legacy SQLite DB (v1.9 schema with admin/leader/member & no permission_level) auto-migrates cleanly
    const { DatabaseSync } = await import('node:sqlite');
    const legacyPath = path.join(os.tmpdir(), `dt-portal-legacy-${Date.now()}.sqlite`);
    try {
      const legacy = new DatabaseSync(legacyPath);
      legacy.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT UNIQUE NOT NULL,
          display_name TEXT NOT NULL,
          group_name TEXT NOT NULL DEFAULT '',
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
        INSERT INTO users (id, username, display_name, group_name, team_name, email, role, password_hash, created_at)
        VALUES ('u_legacy', 'legacy_admin', '舊版管理員', '技術部', '', '', 'admin', 'salt:hash', '2026-01-01T00:00:00Z');
      `);
      legacy.close();

      const migrated = initDatabase(legacyPath);
      const legacyRow = migrated.prepare('SELECT role, permission_level FROM users WHERE id = ?').get('u_legacy');
      assert.equal(legacyRow.role, 'dept_head');
      assert.equal(legacyRow.permission_level, 4);
      migrated.close();
    } finally {
      fs.rmSync(legacyPath, { force: true });
    }

    // 9. UI files must not contain forbidden wording (GitHub Pages / 內網 / 外網 / INTRANET / 獨立認證),
    //    Org Chart tab must be hidden by default, and fuzzy search dialog must exist
    const root = path.resolve(import.meta.dirname, '..');
    for (const rel of ['public/index.html', 'public/site-text.js', 'public/app.js']) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      assert(!/GitHub Pages|內網|外網|INTRANET|獨立認證/.test(src), `${rel} contains removed wording`);
    }
    const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    assert(indexHtml.includes('id="tabBtnOrg"') && /id="tabBtnOrg"[^>]*\bhidden\b/.test(indexHtml), 'Org Chart tab must be hidden by default');
    assert(indexHtml.includes('id="searchDialog"') && indexHtml.includes('id="globalSearchInput"'), 'Fuzzy search dialog must exist');
    assert(appJs.includes("$('tabBtnOrg').hidden = !webAdmin;"), 'Org Chart tab visibility must be restricted to web admins');
    assert(appJs.includes("$('btnToggleTextEdit').hidden = !superAdmin;"), 'Live template text editing must be restricted to Lv.4 super admins');

    // 10. Regression guard (v2.2.0): never overwrite state.boot with api.recordView / api.markNotificationRead,
    //     and task org-chart status modal with green/red styles must exist
    assert(appJs.includes('function mergeRecordedView('), 'app.js must merge recordView responses safely');
    assert(!/state\.boot\s*=\s*await\s+api\.recordView\s*\(/.test(appJs), 'app.js must not assign api.recordView() to state.boot');
    assert(!/state\.boot\s*=\s*await\s+api\.markNotificationRead\s*\(/.test(appJs), 'app.js must not assign api.markNotificationRead() to state.boot');
    assert(indexHtml.includes('id="taskOrgStatusDialog"'), 'Task org-chart status dialog must exist');
    const stylesCss = fs.readFileSync(path.join(root, 'public/styles.css'), 'utf8');
    assert(stylesCss.includes('.org-status-node--done') && stylesCss.includes('.org-status-node--missing'), 'Green/red org status classes must exist in styles.css');
  });

  it('has clean JS syntax and valid api.js method bindings across all public modules', () => {
    const root = path.resolve(import.meta.dirname, '..');
    for (const rel of ['public/roster.js', 'public/site-text.js', 'public/api.js', 'public/excel-import.js', 'public/app.js']) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      assert(!/\bvar\s+/.test(src), `${rel} uses legacy var`);
      assert(!/style\s*=\s*["']/.test(src), `${rel} emits inline style=`);
    }
    // Verify every api.<method>( call in public/app.js exists on DTPortalApi.PortalApiClient.prototype
    const sandbox = { globalThis: {} };
    sandbox.globalThis = sandbox;
    for (const rel of ['public/roster.js', 'public/site-text.js', 'public/api.js']) {
      vm.runInNewContext(fs.readFileSync(path.join(root, rel), 'utf8'), sandbox);
    }
    const proto = sandbox.DTPortalApi.PortalApiClient.prototype;
    const appSrc = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const calledMethods = new Set([...appSrc.matchAll(/\bapi\.([a-zA-Z0-9_]+)\s*\(/g)].map((m) => m[1]));
    assert(calledMethods.size >= 10, 'Expected api method calls in app.js');
    for (const m of calledMethods) {
      assert.equal(typeof proto[m], 'function', `app.js calls api.${m}() which does not exist on PortalApiClient`);
    }
  });

  it('enforces v2.3.0 rules: dept_head excluded from tasks/views, user delete, Excel batch import, no link views, and announcement linkUrl', async () => {
    const admin = await loginAs('makoto', 'Admin@2026');
    const deptHead = await loginAs('lin_dh', 'Member@2026');

    // 1. dept_head is excluded from applicableUserIds of all tasks, cannot be chased, and views are not recorded
    const dhBoot = await req('/api/bootstrap', { cookie: deptHead.cookie });
    assert(dhBoot.json.tasks.length >= 1, 'dept_head should still view team tasks');
    for (const t of dhBoot.json.tasks) {
      assert(!t.applicableUserIds.includes('u_dept_head'), `dept_head must be excluded from applicableUserIds of ${t.id}`);
    }
    const dhView = await req('/api/views', {
      method: 'POST',
      cookie: deptHead.cookie,
      csrf: deptHead.csrf,
      body: { itemType: 'announcement', itemId: 'a01' },
    });
    assert.equal(dhView.res.status, 200);
    assert.equal(dhView.json.skipped, true);
    assert.equal(dhView.json.view, null);

    // 2. Links are never present in bootstrap views
    const adminBoot = await req('/api/bootstrap', { cookie: admin.cookie });
    assert(!adminBoot.json.views.some((v) => v.itemType === 'link'), 'Link views must never be returned');
    assert(!adminBoot.json.views.some((v) => v.userId === 'u_dept_head'), 'dept_head views must never be returned');

    // 3. Announcements support optional validated linkUrl (create + update + XSS rejection)
    const badAnn = await req('/api/announcements', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: '惡意公告', content: 'test', linkUrl: 'javascript:alert(1)' },
    });
    assert.equal(badAnn.res.status, 400);

    const okAnn = await req('/api/announcements', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { title: '含網址公告測試', content: '說明文字', linkUrl: 'https://portal.example.local/ann-doc', category: '重要' },
    });
    assert.equal(okAnn.res.status, 201);
    const createdAnn = okAnn.json.bootstrap.announcements.find((a) => a.title === '含網址公告測試');
    assert.equal(createdAnn.linkUrl, 'https://portal.example.local/ann-doc');

    const updAnn = await req(`/api/announcements/${createdAnn.id}`, {
      method: 'PATCH',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { linkUrl: '\\\\fileserver\\技術部\\公告附件.pdf' },
    });
    assert.equal(updAnn.res.status, 200);
    assert.equal(
      updAnn.json.bootstrap.announcements.find((a) => a.id === createdAnn.id).linkUrl,
      '\\\\fileserver\\技術部\\公告附件.pdf'
    );
    await req(`/api/announcements/${createdAnn.id}`, { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });

    // 4. Batch Excel/CSV user import (create, skip duplicate, update duplicate) & permanent user delete + guards
    const imp1 = await req('/api/users/import', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        duplicateMode: 'skip',
        users: [
          { username: 'imp_user_1', displayName: '匯入成員一', groupName: '技術group 8', teamName: '第1組', role: 'leader', permissionLevel: 2 },
          { username: 'imp_user_2', displayName: '匯入成員二', groupName: '技術group 8', teamName: '第1組', role: 'member', permissionLevel: 1 },
          { username: 'lee', displayName: '不應覆寫', groupName: '技術group 8', teamName: '第1組', role: 'member', permissionLevel: 1 },
        ],
      },
    });
    assert.equal(imp1.res.status, 200);
    assert.equal(imp1.json.created, 2);
    assert.equal(imp1.json.skipped, 1);

    const imp2 = await req('/api/users/import', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        duplicateMode: 'update',
        users: [
          { username: 'imp_user_1', displayName: '匯入成員一（已更新）', groupName: '技術group 8', teamName: '第2組', role: 'leader', permissionLevel: 2 },
        ],
      },
    });
    assert.equal(imp2.res.status, 200);
    assert.equal(imp2.json.updated, 1);
    const u1 = imp2.json.bootstrap.allUsers.find((u) => u.username === 'imp_user_1');
    const u2 = imp2.json.bootstrap.allUsers.find((u) => u.username === 'imp_user_2');
    assert.equal(u1.displayName, '匯入成員一（已更新）');
    assert.equal(u1.teamName, '第2組');

    // Regression (v2.3.1): invalid password on update must NOT partially mutate existing user
    const impBadPwd = await req('/api/users/import', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        duplicateMode: 'update',
        users: [
          { username: 'imp_user_1', displayName: '不該被改寫的姓名', groupName: '技術group 8', teamName: '第2組', role: 'leader', permissionLevel: 2, password: '123' },
        ],
      },
    });
    assert.equal(impBadPwd.res.status, 200);
    assert.equal(impBadPwd.json.updated, 0);
    assert.equal(impBadPwd.json.errors.length, 1);
    assert.equal(
      impBadPwd.json.bootstrap.allUsers.find((u) => u.username === 'imp_user_1').displayName,
      '匯入成員一（已更新）',
      'Invalid password row must not partially update displayName'
    );

    // Cannot delete self
    const selfDel = await req('/api/users/u_admin', { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });
    assert.equal(selfDel.res.status, 400);

    // Delete imported users cleanly
    const del1 = await req(`/api/users/${u1.id}`, { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });
    assert.equal(del1.res.status, 200);
    assert(!del1.json.bootstrap.allUsers.some((u) => u.id === u1.id));
    const del2 = await req(`/api/users/${u2.id}`, { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });
    assert.equal(del2.res.status, 200);

    // 5. Verify excel-import.js template builder generates valid PK ZIP .xlsx bytes
    const root = path.resolve(import.meta.dirname, '..');
    const excelSandbox = { globalThis: {}, Uint8Array, Uint32Array, DataView, TextEncoder };
    excelSandbox.globalThis = excelSandbox;
    vm.runInNewContext(fs.readFileSync(path.join(root, 'public/excel-import.js'), 'utf8'), excelSandbox);
    const xlsxBytes = excelSandbox.DTPortalExcel.buildTemplateXlsxBytes();
    assert(xlsxBytes.length > 500 && xlsxBytes[0] === 0x50 && xlsxBytes[1] === 0x4b, 'Excel template must be a valid PK ZIP .xlsx');
  });

  it('supports PostgreSQL dual-engine adapter, safe SQL placeholder translation, and transactional seeding', async () => {
    // 1. SQL placeholder translation ignores '?' inside single-quoted literals
    const translated = translateSqlToPostgres("SELECT * FROM users WHERE note = 'what?' AND username = ? AND active = ?");
    assert.equal(translated, "SELECT * FROM users WHERE note = 'what?' AND username = $1 AND active = $2");

    // 2. /api/health reports current dbEngine ('sqlite' in memory test) and version 2.4.0
    const health = await req('/api/health');
    assert.equal(health.res.status, 200);
    assert.equal(health.json.dbEngine, 'sqlite');
    assert.equal(health.json.version, '2.5.0');

    // 3. Verify initDatabaseAdapter with a PostgreSQL Pool initializes schema & seeds 120 users in a transaction
    const queries = [];
    let released = false;
    let ended = false;
    const mockClient = {
      async query(sql, params) {
        queries.push({ sql: sql.trim(), params });
        if (sql.includes('SELECT COUNT(*) AS cnt FROM users')) return { rows: [{ cnt: '0' }] };
        return { rows: [] };
      },
      release() {
        released = true;
      },
    };
    const mockPool = {
      async query(sql, params) {
        return mockClient.query(sql, params);
      },
      async connect() {
        return mockClient;
      },
      async end() {
        ended = true;
      },
    };

    const pgAdapter = await initDatabaseAdapter({ pgPool: mockPool, adminInitPassword: 'Admin@2026' });
    assert.equal(pgAdapter.dialect, 'postgres');
    assert(queries.some((q) => q.sql.includes('CREATE TABLE IF NOT EXISTS announcements') && q.sql.includes('link_url')));
    assert(queries.some((q) => q.sql === 'BEGIN'));
    assert(queries.some((q) => q.sql === 'COMMIT'));
    const userInserts = queries.filter((q) => q.sql.startsWith('INSERT INTO users') && q.sql.includes('$10'));
    assert.equal(userInserts.length, 120, 'PostgreSQL seed must insert all 120 tech dept users using $1..$10 placeholders');
    assert.equal(released, true, 'PostgreSQL transaction client must be released');

    await pgAdapter.close();
    assert.equal(ended, true, 'PostgreSQL pool must close cleanly');
  });
});
