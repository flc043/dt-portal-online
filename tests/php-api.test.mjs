import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function stageXamppSite(stageParentDir) {
  const siteDir = path.join(stageParentDir, 'dt-portal');
  const apiDir = path.join(siteDir, 'api');
  const dataDir = path.join(siteDir, 'data');
  fs.mkdirSync(apiDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  for (const name of fs.readdirSync(path.join(projectRoot, 'public'))) {
    const src = path.join(projectRoot, 'public', name);
    if (fs.statSync(src).isFile()) {
      fs.copyFileSync(src, path.join(siteDir, name));
    }
  }
  for (const name of fs.readdirSync(path.join(projectRoot, 'php-api'))) {
    const src = path.join(projectRoot, 'php-api', name);
    if (name.endsWith('.php')) {
      fs.copyFileSync(src, path.join(apiDir, name));
    }
  }
  fs.copyFileSync(path.join(projectRoot, 'php-api', 'root.htaccess'), path.join(siteDir, '.htaccess'));
  fs.copyFileSync(path.join(projectRoot, 'php-api', 'api.htaccess'), path.join(apiDir, '.htaccess'));
  fs.copyFileSync(path.join(projectRoot, 'php-api', 'data.htaccess'), path.join(dataDir, '.htaccess'));
  return siteDir;
}

async function startPhpServer(docRoot, sqlitePath, port) {
  const env = {
    ...process.env,
    DT_PHP_DB_DRIVER: 'sqlite',
    DT_PHP_SQLITE_PATH: sqlitePath,
  };
  const proc = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', docRoot], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  proc.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  const healthUrl = `http://127.0.0.1:${port}/dt-portal/api/index.php?route=%2Fapi%2Fhealth`;
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(healthUrl);
      if (res.ok) return { proc, getStderr: () => stderrBuf };
    } catch {
      // retry until php -S listens
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill('SIGTERM');
  throw new Error(`PHP built-in server failed to start:\n${stderrBuf}`);
}

function createApiClient(baseUrl) {
  let cookie = '';
  let csrfToken = '';

  async function req(routePath, { method = 'GET', body, csrf = true, headers: extraHeaders = {} } = {}) {
    const url = `${baseUrl}/dt-portal/api/index.php?route=${encodeURIComponent(routePath)}`;
    const headers = { ...extraHeaders };
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && csrf && csrfToken) headers['X-CSRF-Token'] = csrfToken;

    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const firstPair = setCookie.split(';')[0];
      if (firstPair.includes('=deleted') || firstPair.endsWith('=')) {
        cookie = '';
      } else {
        cookie = firstPair;
      }
    }

    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    if (data?.csrfToken) csrfToken = data.csrfToken;
    if (data?.bootstrap?.csrfToken) csrfToken = data.bootstrap.csrfToken;
    return { status: res.status, headers: res.headers, data, setCookie: setCookie || '' };
  }

  return { req, getCookie: () => cookie, getCsrf: () => csrfToken };
}

test('pure XAMPP PHP 8.1+ backend end-to-end suite', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-portal-php-test-'));
  const sqlitePath = path.join(tmpDir, 'dt-portal-test.sqlite');
  const port = 18090 + Math.floor(Math.random() * 500);
  const baseUrl = `http://127.0.0.1:${port}`;
  stageXamppSite(tmpDir);

  const { proc, getStderr } = await startPhpServer(tmpDir, sqlitePath, port);
  t.after(() => {
    proc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await t.test('serves static index.html in subdirectory and exposes health + security headers', async () => {
    const pageRes = await fetch(`${baseUrl}/dt-portal/index.html`);
    assert.equal(pageRes.status, 200);
    const html = await pageRes.text();
    assert.match(html, /DTPortal|api\.js/);

    // Probe 1 (/dt-portal/api/health) & Probe 2 (/dt-portal/api/index.php?route=%2Fapi%2Fhealth)
    // Under php -S, /dt-portal/api/health may either 404 or route to api/index.php; if 200 JSON, it must match server health
    const probe1 = await fetch(`${baseUrl}/dt-portal/api/health`);
    if (probe1.ok && (probe1.headers.get('content-type') || '').includes('application/json')) {
      const h1 = await probe1.json();
      assert.equal(h1.ok, true);
      assert.equal(h1.mode, 'server');
    }

    // Probe 2 (/dt-portal/api/index.php?route=%2Fapi%2Fhealth) always succeeds (100% XAMPP fallback even without mod_rewrite)
    const probe2 = await fetch(`${baseUrl}/dt-portal/api/index.php?route=%2Fapi%2Fhealth`);
    assert.equal(probe2.status, 200);
    assert.equal(probe2.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(probe2.headers.get('x-frame-options'), 'DENY');
    assert.match(probe2.headers.get('x-robots-tag') || '', /noindex/);
    const health = await probe2.json();
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'server');
    assert.equal(health.runtime, 'php');
    assert.equal(health.version, '2.5.0');
    assert.equal(health.dbEngine, 'sqlite');
  });

  await t.test('handles unauthenticated session, login cookie/CSRF, 120 seeded users, and logout', async () => {
    const client = createApiClient(baseUrl);
    const anon = await client.req('/api/auth/session');
    assert.equal(anon.status, 200);
    assert.equal(anon.data.authenticated, false);
    assert.ok(anon.data.settings.deptName);
    assert.ok(anon.data.settings.loginTitle);

    const login = await client.req('/api/auth/login', {
      method: 'POST',
      body: { username: 'makoto', password: 'Admin@2026' },
    });
    assert.equal(login.status, 200);
    assert.match(login.setCookie, /HttpOnly/i);
    assert.match(login.setCookie, /SameSite=Lax/i);
    assert.equal(login.data.user.username, 'makoto');
    assert.equal(login.data.user.permissionLevel, 4);
    assert.equal(login.data.user.password_hash, undefined);
    assert.equal(login.data.members.length, 120);
    assert.equal(login.data.allUsers.length, 120);

    // Mutating without CSRF must fail with 403
    const badCsrf = await client.req('/api/announcements', {
      method: 'POST',
      csrf: false,
      body: { title: '無 CSRF', content: '應被擋下', tag: '一般' },
    });
    assert.equal(badCsrf.status, 403);

    // Logout
    const out = await client.req('/api/auth/logout', { method: 'POST' });
    assert.equal(out.status, 200);
    const afterOut = await client.req('/api/auth/session');
    assert.equal(afterOut.data.authenticated, false);
  });

  await t.test('enforces v2.3.0 rules: dept_head excluded, instant submit, no link views, announcement linkUrl, XSS block', async () => {
    const admin = createApiClient(baseUrl);
    const deptHead = createApiClient(baseUrl);
    const member = createApiClient(baseUrl);

    const admLogin = await admin.req('/api/auth/login', { method: 'POST', body: { username: 'makoto', password: 'Admin@2026' } });
    assert.equal(admLogin.status, 200);
    const dhLogin = await deptHead.req('/api/auth/login', { method: 'POST', body: { username: 'lin_dh', password: 'Member@2026' } });
    assert.equal(dhLogin.status, 200);
    assert.equal(dhLogin.data.user.role, 'dept_head');
    const memLogin = await member.req('/api/auth/login', { method: 'POST', body: { username: 'chen', password: 'Member@2026' } });
    assert.equal(memLogin.status, 200);

    // Create task targeting all
    const badTask = await admin.req('/api/tasks', {
      method: 'POST',
      body: {
        title: 'XSS 測試',
        desc: '應被攔截',
        dueDate: '2027-01-10 18:00',
        linkUrl: 'javascript:alert(1)',
      },
    });
    assert.equal(badTask.status, 400);

    const createdTaskRes = await admin.req('/api/tasks', {
      method: 'POST',
      body: {
        title: 'PHP XAMPP 測試作業',
        desc: '確認純 PHP 後端作業流程',
        taskType: 'once',
        cycle: '單次',
        trackerLevel: 'dept',
        targetGroup: 'all',
        targetTeam: 'all',
        dueDate: '2027-01-15 17:00',
        linkUrl: 'https://intranet.example.local/task-doc',
        trackMissing: true,
      },
    });
    assert.equal(createdTaskRes.status, 201);
    const newTask = createdTaskRes.data.bootstrap.tasks.find((x) => x.title === 'PHP XAMPP 測試作業');
    assert.ok(newTask);
    assert.equal(newTask.linkUrl, 'https://intranet.example.local/task-doc');
    // dept_head must NOT be in applicableUserIds
    assert.equal(newTask.applicableUserIds.includes('u_dept_head'), false);

    // dept_head view is skipped; member view is recorded
    const dhView = await deptHead.req('/api/views', {
      method: 'POST',
      body: { itemType: 'task', itemId: newTask.id },
    });
    assert.equal(dhView.status, 200);
    assert.equal(dhView.data.skipped, true);

    const memView = await member.req('/api/views', {
      method: 'POST',
      body: { itemType: 'task', itemId: newTask.id },
    });
    assert.equal(memView.status, 200);
    assert.ok(memView.data.view);
    assert.equal(memView.data.view.userId, 'u_chen');

    // Link view tracking must be skipped
    const linkView = await member.req('/api/views', {
      method: 'POST',
      body: { itemType: 'link', itemId: 'l01' },
    });
    assert.equal(linkView.status, 200);
    assert.equal(linkView.data.skipped, true);

    // Member submits task -> instant confirmed (no manual review), notification auto-cleared
    const submitRes = await member.req(`/api/tasks/${newTask.id}/submit`, {
      method: 'POST',
      body: { note: 'XAMPP PHP 繳交完成' },
    });
    assert.equal(submitRes.status, 200);
    const updatedTask = submitRes.data.bootstrap.tasks.find((x) => x.id === newTask.id);
    const mySub = updatedTask.submissions.find((s) => s.userId === 'u_chen');
    assert.equal(mySub.status, 'confirmed');
    const leftoverNotif = submitRes.data.bootstrap.notifications.find((n) => n.taskId === newTask.id);
    assert.equal(leftoverNotif, undefined);

    // Edit task using X-HTTP-Method-Override: PATCH (verifies Apache fallback header)
    const patchRes = await admin.req(`/api/tasks/${newTask.id}`, {
      method: 'POST',
      headers: { 'X-HTTP-Method-Override': 'PATCH' },
      body: { title: 'PHP XAMPP 測試作業（已修訂）' },
    });
    assert.equal(patchRes.status, 200);
    const editedTask = patchRes.data.bootstrap.tasks.find((x) => x.id === newTask.id);
    assert.equal(editedTask.title, 'PHP XAMPP 測試作業（已修訂）');
    assert.ok(editedTask.updatedAt);

    // Announcement with valid linkUrl & XSS rejection
    const badAnn = await admin.req('/api/announcements', {
      method: 'POST',
      body: { title: '危險公告', content: '測試', linkUrl: 'javascript:evil()' },
    });
    assert.equal(badAnn.status, 400);

    const okAnn = await admin.req('/api/announcements', {
      method: 'POST',
      body: { title: 'XAMPP 正式啟用', content: '已切換至純 PHP 後端', tag: '重要', linkUrl: 'https://intranet.example.local/guide' },
    });
    assert.equal(okAnn.status, 201);
    const ann = okAnn.data.bootstrap.announcements.find((a) => a.title === 'XAMPP 正式啟用');
    assert.equal(ann.linkUrl, 'https://intranet.example.local/guide');

    // Clean up task
    const delTask = await admin.req(`/api/tasks/${newTask.id}`, { method: 'DELETE' });
    assert.equal(delTask.status, 200);
  });

  await t.test('supports Excel batch import (with atomic password guard), user delete, Lv.4 settings, and rate limiting', async () => {
    const admin = createApiClient(baseUrl);
    const admLogin = await admin.req('/api/auth/login', { method: 'POST', body: { username: 'makoto', password: 'Admin@2026' } });
    assert.equal(admLogin.status, 200);

    // Excel batch import: bad password on existing user (duplicateMode='update') must report row error BEFORE mutating DB
    const badImport = await admin.req('/api/users/import', {
      method: 'POST',
      body: {
        duplicateMode: 'update',
        users: [
          {
            username: 'chen',
            displayName: '不應被寫入的名稱',
            role: 'member',
            permissionLevel: 1,
            groupName: '技術group 1',
            teamName: '第1組',
            password: '123',
          },
        ],
      },
    });
    assert.equal(badImport.status, 200);
    assert.equal(badImport.data.updated, 0);
    assert.equal(badImport.data.errors.length, 1);

    // Verify existing user 'chen' was NOT mutated by the rejected row
    const chenUser = badImport.data.bootstrap.allUsers.find((u) => u.username === 'chen');
    assert.equal(chenUser.displayName, '陳大華');

    // Valid import creates new user
    const okImport = await admin.req('/api/users/import', {
      method: 'POST',
      body: {
        users: [
          {
            username: 'php_newbie',
            displayName: '新進工程師',
            role: 'member',
            permissionLevel: 1,
            groupName: '技術group 1',
            teamName: '第1組',
            password: 'User@2026',
          },
        ],
      },
    });
    assert.equal(okImport.status, 200);
    assert.equal(okImport.data.created, 1);
    const importedUser = okImport.data.bootstrap.allUsers.find((u) => u.username === 'php_newbie');
    assert.ok(importedUser);

    // Cannot delete self
    const selfDel = await admin.req('/api/users/u_admin', { method: 'DELETE' });
    assert.equal(selfDel.status, 400);

    // Delete imported user succeeds
    const delUser = await admin.req(`/api/users/${importedUser.id}`, { method: 'DELETE' });
    assert.equal(delUser.status, 200);
    assert.equal(delUser.data.bootstrap.allUsers.find((u) => u.username === 'php_newbie'), undefined);

    // Lv.4 site-text settings update & reset
    const setRes = await admin.req('/api/settings', {
      method: 'PATCH',
      body: { deptName: '技術部 XAMPP 平台' },
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.data.bootstrap.settings.deptName, '技術部 XAMPP 平台');

    const resetRes = await admin.req('/api/settings', {
      method: 'PATCH',
      body: { reset: true },
    });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.data.bootstrap.settings.deptName, '技術部');

    // Login rate limiting after repeated failures (10 failures -> 11th returns 429)
    const attacker = createApiClient(baseUrl);
    let lastStatus = 0;
    for (let i = 0; i < 12; i += 1) {
      const r = await attacker.req('/api/auth/login', {
        method: 'POST',
        body: { username: 'rate_limit_victim', password: 'WrongPassword1!' },
      });
      lastStatus = r.status;
      if (lastStatus === 429) break;
    }
    assert.equal(lastStatus, 429);
  });

  // Ensure PHP emitted no Fatal/Warning/Deprecated notices
  const phpErrLog = getStderr();
  assert.doesNotMatch(phpErrLog, /Fatal error|Parse error|Warning:|Deprecated:/i);
});
