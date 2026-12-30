<?php
declare(strict_types=1);

/**
 * 技術部作業平台 — 純 XAMPP (PHP 8.1+) 安全 REST API 入口 (api/index.php)
 *
 * 支援 PostgreSQL (pgAdmin4)、MySQL/MariaDB (XAMPP) 與 SQLite 三種 PDO 引擎，
 * 與 Node.js 後端（server/routes.mjs）100% API 與權限規則一致。
 */

require_once __DIR__ . '/db.php';

final class DtHttpError extends RuntimeException
{
    public int $status;

    public function __construct(int $status, string $message)
    {
        parent::__construct($message);
        $this->status = $status;
    }
}

function dt_send_security_headers(): void
{
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: no-referrer');
    header('X-Robots-Tag: noindex, nofollow, noarchive');
}

function dt_send_json(int $status, array $payload): never
{
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function dt_read_json_body(): array
{
    $raw = file_get_contents('php://input');
    if ($raw === false || trim($raw) === '') {
        return [];
    }
    if (strlen($raw) > 512 * 1024) {
        throw new DtHttpError(413, '請求內容過大');
    }
    $decoded = json_decode($raw, true);
    if (!is_array($decoded) || array_is_list($decoded)) {
        throw new DtHttpError(400, 'JSON 格式須為物件');
    }
    return $decoded;
}

function dt_str_field(mixed $val, string $label, bool $required = false, int $max = 200): string
{
    $s = trim((string) ($val ?? ''));
    if ($required && $s === '') {
        throw new DtHttpError(400, "請填寫{$label}");
    }
    if (mb_strlen($s, 'UTF-8') > $max) {
        throw new DtHttpError(400, "{$label}長度不可超過 {$max} 字");
    }
    return $s;
}

const DT_VALID_ROLES = ['dept_head', 'group_leader', 'leader', 'member'];

function dt_normalize_perm(mixed $val, int $fallback = 1): int
{
    $n = (int) $val;
    return in_array($n, [1, 2, 3, 4], true) ? $n : $fallback;
}

function dt_is_super_admin(?array $u): bool
{
    return $u !== null && ((int) ($u['permissionLevel'] ?? 1)) >= 4;
}

function dt_is_web_admin(?array $u): bool
{
    return $u !== null && ((int) ($u['permissionLevel'] ?? 1)) >= 3;
}

function dt_can_create_content(?array $u): bool
{
    return $u !== null && ((int) ($u['permissionLevel'] ?? 1)) >= 2;
}

function dt_assert_auth(?array $ctx): void
{
    if (!$ctx) {
        throw new DtHttpError(401, '請先登入系統');
    }
}

function dt_assert_csrf(?array $ctx): void
{
    $headerToken = (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
    if (!$ctx || $headerToken === '' || !hash_equals((string) $ctx['csrfToken'], $headerToken)) {
        throw new DtHttpError(403, 'CSRF 驗證失敗，請重新整理頁面後再試');
    }
}

function dt_assert_manager(?array $ctx): void
{
    dt_assert_auth($ctx);
    if (!dt_can_create_content($ctx['user'])) {
        throw new DtHttpError(403, '權限不足：目前帳號僅可瀏覽（權限 1），無法執行新增或管理操作');
    }
}

function dt_assert_admin(?array $ctx): void
{
    dt_assert_auth($ctx);
    if (!dt_is_web_admin($ctx['user'])) {
        throw new DtHttpError(403, '權限不足：僅限具備「網頁管理（權限 3 以上）」的成員操作');
    }
}

function dt_assert_super_admin(?array $ctx): void
{
    dt_assert_auth($ctx);
    if (!dt_is_super_admin($ctx['user'])) {
        throw new DtHttpError(403, '權限不足：僅限「最高權限（權限 4）」成員可編輯模板文字或管理最高權限');
    }
}

function dt_is_user_in_task_scope(array $user, array $taskRow): bool
{
    if (($user['role'] ?? '') === 'dept_head') {
        return false;
    }
    if (($taskRow['tracker_level'] ?? '') === 'team' && !empty($taskRow['created_by']) && $user['id'] === $taskRow['created_by']) {
        return false;
    }
    $tGroup = ($taskRow['target_group'] ?? '') ?: 'all';
    $tTeam = ($taskRow['target_team'] ?? '') ?: 'all';
    $groupOk = ($tGroup === 'all' || ($user['groupName'] ?? '') === $tGroup);
    $teamOk = ($tTeam === 'all' || ($user['teamName'] ?? '') === $tTeam);
    return $groupOk && $teamOk;
}

function dt_is_subordinate_of(array $manager, array $target): bool
{
    if ($target['id'] === $manager['id']) {
        return false;
    }
    if (($target['role'] ?? '') === 'dept_head') {
        return false;
    }
    if (dt_is_web_admin($manager)) {
        return !dt_is_web_admin($target);
    }
    if (($manager['role'] ?? '') === 'dept_head') {
        return ($target['role'] ?? '') !== 'dept_head';
    }
    if (($manager['role'] ?? '') === 'group_leader') {
        if (!in_array($target['role'] ?? '', ['leader', 'member'], true)) {
            return false;
        }
        return ($target['groupName'] ?? '') === ($manager['groupName'] ?? '');
    }
    if (($manager['role'] ?? '') !== 'leader') {
        return false;
    }
    if (($target['role'] ?? '') !== 'member') {
        return false;
    }
    if (($target['groupName'] ?? '') !== ($manager['groupName'] ?? '')) {
        return false;
    }
    if (($manager['teamName'] ?? '') !== '' && ($target['teamName'] ?? '') !== ($manager['teamName'] ?? '')) {
        return false;
    }
    return true;
}

function dt_can_user_view_task(array $user, array $taskRow): bool
{
    if (($taskRow['created_by'] ?? '') === $user['id']) {
        return true;
    }
    if (($user['role'] ?? '') === 'dept_head') {
        return true;
    }
    return dt_is_user_in_task_scope($user, $taskRow);
}

function dt_get_auth_context(PDO $pdo): ?array
{
    $rawToken = (string) ($_COOKIE[DT_SESSION_COOKIE_NAME] ?? '');
    if ($rawToken === '') {
        return null;
    }
    $tokenHash = dt_hash_session_token($rawToken);
    $nowMs = (int) round(microtime(true) * 1000);
    $stmt = $pdo->prepare(
        'SELECT s.id AS session_id, s.csrf_token, s.expires_at, u.*
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1'
    );
    $stmt->execute([$tokenHash, $nowMs]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$row) {
        return null;
    }
    return [
        'sessionId' => (string) $row['session_id'],
        'csrfToken' => (string) $row['csrf_token'],
        'user' => dt_sanitize_user_public($row),
    ];
}

function dt_build_bootstrap(PDO $pdo, array $ctx): array
{
    $settings = dt_get_portal_settings($pdo);
    $activeUsers = array_map(
        'dt_sanitize_user_public',
        $pdo->query('SELECT * FROM users WHERE active = 1 ORDER BY group_name ASC, team_name ASC, role ASC, display_name ASC')->fetchAll(PDO::FETCH_ASSOC)
    );

    $allTaskRows = $pdo->query('SELECT * FROM tasks ORDER BY created_at DESC')->fetchAll(PDO::FETCH_ASSOC);
    $taskRows = array_values(array_filter($allTaskRows, static fn(array $t): bool => dt_can_user_view_task($ctx['user'], $t)));
    $visibleTaskIds = [];
    foreach ($taskRows as $t) {
        $visibleTaskIds[(string) $t['id']] = true;
    }

    $subRows = $pdo->query('SELECT * FROM submissions')->fetchAll(PDO::FETCH_ASSOC);
    $subsByTask = [];
    $myDoneTaskIds = [];
    foreach ($subRows as $s) {
        $tid = (string) $s['task_id'];
        if ((string) $s['user_id'] === $ctx['user']['id'] && in_array($s['status'], ['confirmed', 'pending'], true)) {
            $myDoneTaskIds[$tid] = true;
        }
        if (!isset($visibleTaskIds[$tid])) {
            continue;
        }
        $subsByTask[$tid][] = [
            'userId' => (string) $s['user_id'],
            'status' => (string) $s['status'],
            'note' => (string) ($s['note'] ?? ''),
            'rejectReason' => (string) ($s['reject_reason'] ?? ''),
            'submittedAt' => (string) ($s['submitted_at'] ?? ''),
            'reviewedBy' => $s['reviewed_by'] !== null ? (string) $s['reviewed_by'] : null,
            'reviewedAt' => (string) ($s['reviewed_at'] ?? ''),
        ];
    }

    $tasks = [];
    foreach ($taskRows as $t) {
        $tid = (string) $t['id'];
        $applicableIds = [];
        foreach ($activeUsers as $u) {
            if (dt_is_user_in_task_scope($u, $t)) {
                $applicableIds[] = $u['id'];
            }
        }
        $safeLink = !empty($t['link_url']) ? dt_sanitize_url((string) $t['link_url']) : '';
        $tasks[] = [
            'id' => $tid,
            'title' => (string) $t['title'],
            'desc' => (string) ($t['description'] ?? ''),
            'taskType' => (string) $t['task_type'],
            'cycle' => (string) $t['cycle'],
            'trackerLevel' => (string) $t['tracker_level'],
            'targetGroup' => (string) $t['target_group'],
            'targetTeam' => (string) (($t['target_team'] ?? '') ?: 'all'),
            'dueDate' => (string) ($t['due_date'] ?? ''),
            'linkUrl' => ($safeLink && $safeLink !== '#') ? $safeLink : '',
            'trackMissing' => (bool) ((int) ($t['track_missing'] ?? 1)),
            'createdBy' => $t['created_by'] !== null ? (string) $t['created_by'] : null,
            'createdAt' => (string) ($t['created_at'] ?? ''),
            'updatedAt' => (string) ($t['updated_at'] ?? ''),
            'updatedBy' => (string) ($t['updated_by'] ?? ''),
            'applicableUserIds' => $applicableIds,
            'submissions' => $subsByTask[$tid] ?? [],
        ];
    }

    $actionableTypes = ['new_task' => true, 'chase' => true, 'rejected' => true, 'reminder' => true];
    $notifStmt = $pdo->prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY is_read ASC, created_at DESC LIMIT 60');
    $notifStmt->execute([$ctx['user']['id']]);
    $notifications = [];
    foreach ($notifStmt->fetchAll(PDO::FETCH_ASSOC) as $n) {
        $nTid = $n['task_id'] !== null ? (string) $n['task_id'] : null;
        if ($nTid !== null && isset($actionableTypes[(string) $n['type']]) && isset($myDoneTaskIds[$nTid])) {
            continue;
        }
        $notifications[] = [
            'id' => (string) $n['id'],
            'type' => (string) $n['type'],
            'title' => (string) $n['title'],
            'body' => (string) $n['body'],
            'taskId' => $nTid,
            'isRead' => (bool) ((int) ($n['is_read'] ?? 0)),
            'createdAt' => (string) ($n['created_at'] ?? ''),
        ];
    }

    $announcements = [];
    foreach ($pdo->query('SELECT * FROM announcements ORDER BY pinned DESC, date DESC, created_at DESC')->fetchAll(PDO::FETCH_ASSOC) as $a) {
        $safeLink = !empty($a['link_url']) ? dt_sanitize_url((string) $a['link_url']) : '';
        $announcements[] = [
            'id' => (string) $a['id'],
            'title' => (string) $a['title'],
            'content' => (string) ($a['content'] ?? ''),
            'category' => (string) ($a['category'] ?? '重要'),
            'pinned' => (bool) ((int) ($a['pinned'] ?? 0)),
            'linkUrl' => ($safeLink && $safeLink !== '#') ? $safeLink : '',
            'author' => (string) ($a['author'] ?? ''),
            'date' => (string) ($a['date'] ?? ''),
            'updatedAt' => (string) ($a['updated_at'] ?? ''),
            'updatedBy' => (string) ($a['updated_by'] ?? ''),
        ];
    }

    $links = [];
    foreach ($pdo->query('SELECT * FROM links ORDER BY created_at ASC')->fetchAll(PDO::FETCH_ASSOC) as $l) {
        $links[] = [
            'id' => (string) $l['id'],
            'title' => (string) $l['title'],
            'subtitle' => (string) ($l['subtitle'] ?? ''),
            'type' => (string) ($l['type'] ?? 'web'),
            'url' => dt_sanitize_url((string) ($l['url'] ?? '#')) ?? '#',
            'updatedAt' => (string) ($l['updated_at'] ?? ''),
            'updatedBy' => (string) ($l['updated_by'] ?? ''),
        ];
    }

    $views = [];
    $viewRows = $pdo->query(
        "SELECT v.item_type, v.item_id, v.user_id, v.first_viewed_at, v.last_viewed_at, v.view_count
         FROM item_views v
         JOIN users u ON u.id = v.user_id
         WHERE u.active = 1 AND u.role != 'dept_head' AND v.item_type != 'link'
         ORDER BY v.last_viewed_at DESC"
    )->fetchAll(PDO::FETCH_ASSOC);
    foreach ($viewRows as $v) {
        if ($v['item_type'] === 'task' && !isset($visibleTaskIds[(string) $v['item_id']])) {
            continue;
        }
        $views[] = [
            'itemType' => (string) $v['item_type'],
            'itemId' => (string) $v['item_id'],
            'userId' => (string) $v['user_id'],
            'firstViewedAt' => (string) $v['first_viewed_at'],
            'lastViewedAt' => (string) $v['last_viewed_at'],
            'viewCount' => (int) ($v['view_count'] ?? 1),
        ];
    }

    $payload = [
        'mode' => 'server',
        'user' => $ctx['user'],
        'csrfToken' => $ctx['csrfToken'],
        'settings' => $settings,
        'members' => $activeUsers,
        'tasks' => $tasks,
        'notifications' => $notifications,
        'announcements' => $announcements,
        'links' => $links,
        'views' => $views,
    ];

    if (dt_is_web_admin($ctx['user'])) {
        $payload['allUsers'] = array_map(
            'dt_sanitize_user_public',
            $pdo->query('SELECT * FROM users ORDER BY active DESC, group_name ASC, team_name ASC, role ASC, display_name ASC')->fetchAll(PDO::FETCH_ASSOC)
        );
    }

    return $payload;
}

function dt_resolve_route(): string
{
    if (isset($_GET['route']) && is_string($_GET['route']) && $_GET['route'] !== '') {
        $r = $_GET['route'];
        return str_starts_with($r, '/') ? $r : '/' . $r;
    }
    $path = parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH) ?: '/';
    $idx = strpos($path, '/api/');
    if ($idx !== false) {
        return substr($path, $idx);
    }
    return $path;
}

dt_send_security_headers();

try {
    $cfg = dt_load_config();
    $pdo = dt_connect_pdo($cfg);
    $cookieSecure = (bool) ($cfg['cookie_secure'] ?? false);
    $sessionDays = max(1, (int) ($cfg['session_days'] ?? 7));

    $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
    if ($method === 'POST' && !empty($_SERVER['HTTP_X_HTTP_METHOD_OVERRIDE'])) {
        $override = strtoupper((string) $_SERVER['HTTP_X_HTTP_METHOD_OVERRIDE']);
        if (in_array($override, ['PATCH', 'DELETE', 'PUT'], true)) {
            $method = $override;
        }
    }
    $pathname = dt_resolve_route();

    // 1. Health Check
    if ($method === 'GET' && $pathname === '/api/health') {
        dt_send_json(200, [
            'ok' => true,
            'mode' => 'server',
            'runtime' => 'php',
            'version' => DT_APP_VERSION,
            'dbEngine' => dt_driver($pdo),
        ]);
    }

    // 2. Login
    if ($method === 'POST' && $pathname === '/api/auth/login') {
        $body = dt_read_json_body();
        $username = strtolower(dt_str_field($body['username'] ?? '', '帳號', true, 64));
        $password = (string) ($body['password'] ?? '');
        $rlKey = dt_client_ip() . ':' . $username;

        if (dt_rate_limit_is_blocked($pdo, $rlKey)) {
            throw new DtHttpError(429, '登入失敗次數過多，請於 15 分鐘後再試');
        }

        $stmt = $pdo->prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)');
        $stmt->execute([$username]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$row || !(int) $row['active'] || !dt_verify_password($password, (string) $row['password_hash'])) {
            dt_rate_limit_record_failure($pdo, $rlKey);
            throw new DtHttpError(401, '帳號或密碼錯誤，或帳號已停用');
        }

        dt_rate_limit_reset($pdo, $rlKey);
        $nowMs = (int) round(microtime(true) * 1000);
        $pdo->prepare('DELETE FROM sessions WHERE expires_at <= ?')->execute([$nowMs]);

        $tokens = dt_generate_session_tokens();
        $maxAgeSec = $sessionDays * 86400;
        $expiresAt = $nowMs + ($maxAgeSec * 1000);
        $pdo->prepare(
            'INSERT INTO sessions (id, token_hash, user_id, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )->execute([dt_new_id('ses'), $tokens['tokenHash'], (string) $row['id'], $tokens['csrfToken'], $expiresAt, $nowMs]);

        dt_set_session_cookie($tokens['rawToken'], $maxAgeSec, $cookieSecure);
        $ctx = ['csrfToken' => $tokens['csrfToken'], 'user' => dt_sanitize_user_public($row)];
        dt_send_json(200, dt_build_bootstrap($pdo, $ctx));
    }

    $ctx = dt_get_auth_context($pdo);

    // 3. Logout
    if ($method === 'POST' && $pathname === '/api/auth/logout') {
        if ($ctx) {
            dt_assert_csrf($ctx);
            $pdo->prepare('DELETE FROM sessions WHERE id = ?')->execute([$ctx['sessionId']]);
        }
        dt_clear_session_cookie($cookieSecure);
        dt_send_json(200, ['ok' => true]);
    }

    // 4. Session check
    if ($method === 'GET' && $pathname === '/api/auth/session') {
        if (!$ctx) {
            dt_send_json(200, ['authenticated' => false, 'settings' => dt_get_portal_settings($pdo)]);
        }
        dt_send_json(200, ['authenticated' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
    }

    // 5. Bootstrap
    if ($method === 'GET' && $pathname === '/api/bootstrap') {
        dt_assert_auth($ctx);
        dt_send_json(200, dt_build_bootstrap($pdo, $ctx));
    }

    // 所有寫入端點統一驗證登入與 CSRF
    if ($method !== 'GET') {
        dt_assert_auth($ctx);
        dt_assert_csrf($ctx);
    }

    // 6. Preferences
    if ($method === 'PATCH' && $pathname === '/api/me/preferences') {
        $body = dt_read_json_body();
        $notifyPopup = !empty($body['notifyPopup']) ? 1 : 0;
        $notifyDesktop = !empty($body['notifyDesktop']) ? 1 : 0;
        $remindDays = min(14, max(1, (int) ($body['remindDays'] ?? 3) ?: 3));
        $pdo->prepare('UPDATE users SET notify_popup = ?, notify_desktop = ?, remind_days = ? WHERE id = ?')
            ->execute([$notifyPopup, $notifyDesktop, $remindDays, $ctx['user']['id']]);
        $uStmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
        $uStmt->execute([$ctx['user']['id']]);
        dt_send_json(200, ['ok' => true, 'user' => dt_sanitize_user_public($uStmt->fetch(PDO::FETCH_ASSOC) ?: null)]);
    }

    // 7. Password change
    if ($method === 'POST' && $pathname === '/api/me/password') {
        $body = dt_read_json_body();
        $currentPassword = (string) ($body['currentPassword'] ?? '');
        $newPassword = (string) ($body['newPassword'] ?? '');
        $pwdErr = dt_validate_password_strength($newPassword);
        if ($pwdErr !== null) {
            throw new DtHttpError(400, $pwdErr);
        }
        $stmt = $pdo->prepare('SELECT password_hash FROM users WHERE id = ?');
        $stmt->execute([$ctx['user']['id']]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row || !dt_verify_password($currentPassword, (string) $row['password_hash'])) {
            throw new DtHttpError(400, '目前密碼不正確');
        }
        $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')
            ->execute([dt_hash_password($newPassword), $ctx['user']['id']]);
        $pdo->prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?')
            ->execute([$ctx['user']['id'], $ctx['sessionId']]);
        dt_send_json(200, ['ok' => true]);
    }

    // 8. Mark notifications read
    if ($method === 'POST' && $pathname === '/api/notifications/read') {
        $body = dt_read_json_body();
        if (!empty($body['all'])) {
            $pdo->prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?')->execute([$ctx['user']['id']]);
        } else {
            $nid = dt_str_field($body['notificationId'] ?? '', '通知 ID', true, 64);
            $pdo->prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?')
                ->execute([$nid, $ctx['user']['id']]);
        }
        dt_send_json(200, ['ok' => true]);
    }

    // 9. Record view (links and dept_head skipped)
    if ($method === 'POST' && $pathname === '/api/views') {
        $body = dt_read_json_body();
        $itemType = dt_str_field($body['itemType'] ?? '', '項目類型', true, 20);
        $itemId = dt_str_field($body['itemId'] ?? '', '項目 ID', true, 64);
        if (!in_array($itemType, ['task', 'announcement', 'link'], true)) {
            throw new DtHttpError(400, '不支援的瀏覽項目類型');
        }
        if ($itemType === 'link' || $ctx['user']['role'] === 'dept_head') {
            dt_send_json(200, ['ok' => true, 'skipped' => true, 'view' => null]);
        }

        $existsStmt = $itemType === 'task'
            ? $pdo->prepare('SELECT * FROM tasks WHERE id = ?')
            : $pdo->prepare('SELECT id FROM announcements WHERE id = ?');
        $existsStmt->execute([$itemId]);
        $exists = $existsStmt->fetch(PDO::FETCH_ASSOC);
        if (!$exists) {
            throw new DtHttpError(404, '找不到對應的清單項目');
        }
        if ($itemType === 'task' && !dt_can_user_view_task($ctx['user'], $exists)) {
            throw new DtHttpError(403, '權限不足：無法檢視非所屬層級或組別的作業');
        }

        $now = dt_now_iso_minute();
        dt_upsert_item_view($pdo, $itemType, $itemId, $ctx['user']['id'], $now, true);
        $rowStmt = $pdo->prepare('SELECT * FROM item_views WHERE item_type = ? AND item_id = ? AND user_id = ?');
        $rowStmt->execute([$itemType, $itemId, $ctx['user']['id']]);
        $row = $rowStmt->fetch(PDO::FETCH_ASSOC);

        dt_send_json(200, [
            'ok' => true,
            'view' => [
                'itemType' => (string) $row['item_type'],
                'itemId' => (string) $row['item_id'],
                'userId' => (string) $row['user_id'],
                'firstViewedAt' => (string) $row['first_viewed_at'],
                'lastViewedAt' => (string) $row['last_viewed_at'],
                'viewCount' => (int) ($row['view_count'] ?? 1),
            ],
        ]);
    }

    // 10. Submit task (instant confirmed, no approval required)
    if ($method === 'POST' && preg_match('#^/api/tasks/([^/]+)/submit$#', $pathname, $m)) {
        $taskId = rawurldecode($m[1]);
        $tStmt = $pdo->prepare('SELECT * FROM tasks WHERE id = ?');
        $tStmt->execute([$taskId]);
        $task = $tStmt->fetch(PDO::FETCH_ASSOC);
        if (!$task) {
            throw new DtHttpError(404, '找不到該作業項目');
        }
        if (!dt_is_user_in_task_scope($ctx['user'], $task)) {
            throw new DtHttpError(403, '此作業不屬於你的所屬組別或受派對象');
        }
        $body = dt_read_json_body();
        $note = dt_str_field($body['note'] ?? '', '繳交備註', false, 500);
        $now = dt_now_iso_minute();

        dt_upsert_submission($pdo, $taskId, $ctx['user']['id'], 'confirmed', $note, '', $now, null, $now, false);
        if ($ctx['user']['role'] !== 'dept_head') {
            dt_upsert_item_view($pdo, 'task', $taskId, $ctx['user']['id'], $now, false);
        }
        $pdo->prepare("DELETE FROM notifications WHERE user_id = ? AND task_id = ? AND type IN ('new_task', 'chase', 'rejected', 'reminder')")
            ->execute([$ctx['user']['id'], $taskId]);

        dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
    }

    // 11. Manager review (kept for backward API compatibility)
    if ($method === 'POST' && preg_match('#^/api/tasks/([^/]+)/review$#', $pathname, $m)) {
        dt_assert_manager($ctx);
        $taskId = rawurldecode($m[1]);
        $tStmt = $pdo->prepare('SELECT * FROM tasks WHERE id = ?');
        $tStmt->execute([$taskId]);
        $task = $tStmt->fetch(PDO::FETCH_ASSOC);
        if (!$task) {
            throw new DtHttpError(404, '找不到該作業項目');
        }
        if (!dt_can_user_view_task($ctx['user'], $task)) {
            throw new DtHttpError(403, '權限不足：無法操作非所屬層級或組別的作業');
        }
        $body = dt_read_json_body();
        $targetUserId = dt_str_field($body['userId'] ?? '', '成員 ID', true, 64);
        $action = dt_str_field($body['action'] ?? '', '審核動作', true, 20);
        $rejectReason = dt_str_field($body['rejectReason'] ?? '', '退回原因', false, 300);

        $uStmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
        $uStmt->execute([$targetUserId]);
        $targetRow = $uStmt->fetch(PDO::FETCH_ASSOC);
        if (!$targetRow) {
            throw new DtHttpError(404, '找不到該成員');
        }
        $pubTarget = dt_sanitize_user_public($targetRow);
        if ($targetUserId === $ctx['user']['id'] && !dt_is_web_admin($ctx['user'])) {
            throw new DtHttpError(403, '不可自行審核自己的作業');
        }
        if (!dt_is_web_admin($ctx['user']) && !dt_is_subordinate_of($ctx['user'], $pubTarget)) {
            throw new DtHttpError(403, '權限不足：僅可操作自己直屬底下的成員');
        }
        if (!dt_is_user_in_task_scope($pubTarget, $task)) {
            throw new DtHttpError(400, '該成員不在此作業的適用範圍內');
        }

        $now = dt_now_iso_minute();
        $insNotif = $pdo->prepare('INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)');

        if ($action === 'confirm') {
            dt_upsert_submission($pdo, $taskId, $targetUserId, 'confirmed', '', '', $now, $ctx['user']['id'], $now, true);
            $pdo->prepare("DELETE FROM notifications WHERE user_id = ? AND task_id = ? AND type IN ('new_task', 'chase', 'rejected', 'reminder')")
                ->execute([$targetUserId, $taskId]);
            if ($targetUserId !== $ctx['user']['id']) {
                $insNotif->execute([dt_new_id('n'), $targetUserId, 'confirmed', "作業已確認：{$task['title']}", "{$ctx['user']['displayName']} 已確認你的作業繳交。", $taskId, $now]);
            }
        } elseif ($action === 'reject') {
            $reasonText = $rejectReason !== '' ? $rejectReason : '請重新確認並補交';
            dt_upsert_submission($pdo, $taskId, $targetUserId, 'rejected', '', $reasonText, $now, $ctx['user']['id'], $now, true);
            $insNotif->execute([dt_new_id('n'), $targetUserId, 'rejected', "作業退回重交：{$task['title']}", "{$ctx['user']['displayName']} 已退回此項作業，原因：{$reasonText}。", $taskId, $now]);
        } elseif ($action === 'reset') {
            $pdo->prepare('DELETE FROM submissions WHERE task_id = ? AND user_id = ?')->execute([$taskId, $targetUserId]);
        } else {
            throw new DtHttpError(400, '不支援的審核動作');
        }
        dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
    }

    // 12. Chase subordinates
    if ($method === 'POST' && preg_match('#^/api/tasks/([^/]+)/chase$#', $pathname, $m)) {
        dt_assert_manager($ctx);
        $taskId = rawurldecode($m[1]);
        $tStmt = $pdo->prepare('SELECT * FROM tasks WHERE id = ?');
        $tStmt->execute([$taskId]);
        $task = $tStmt->fetch(PDO::FETCH_ASSOC);
        if (!$task) {
            throw new DtHttpError(404, '找不到該作業項目');
        }
        if (!dt_can_user_view_task($ctx['user'], $task)) {
            throw new DtHttpError(403, '權限不足：無法催繳非所屬層級或組別的作業');
        }
        $body = dt_read_json_body();
        $customNote = dt_str_field($body['message'] ?? '', '催繳說明', false, 300);

        $q = $pdo->prepare(
            "SELECT u.* FROM users u
             WHERE u.active = 1
               AND NOT EXISTS (
                 SELECT 1 FROM submissions s
                 WHERE s.task_id = ? AND s.user_id = u.id AND s.status = 'confirmed'
               )"
        );
        $q->execute([$taskId]);
        $unconfirmed = array_map('dt_sanitize_user_public', $q->fetchAll(PDO::FETCH_ASSOC));
        $candidates = array_values(array_filter($unconfirmed, static fn(array $u): bool => dt_is_user_in_task_scope($u, $task) && dt_is_subordinate_of($ctx['user'], $u)));

        $now = dt_now_iso_minute();
        $insNotif = $pdo->prepare('INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)');
        $dueText = !empty($task['due_date']) ? (string) $task['due_date'] : '請見公告';
        foreach ($candidates as $c) {
            $msg = $customNote !== '' ? $customNote : "{$ctx['user']['displayName']} 提醒你盡速完成「{$task['title']}」（截止：{$dueText}）並於系統回報。";
            $insNotif->execute([dt_new_id('n'), $c['id'], 'chase', "催繳提醒：{$task['title']}", $msg, $taskId, $now]);
        }
        dt_send_json(200, ['ok' => true, 'notifiedCount' => count($candidates), 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
    }

    // 13. Create task
    if ($method === 'POST' && $pathname === '/api/tasks') {
        dt_assert_manager($ctx);
        $body = dt_read_json_body();
        $title = dt_str_field($body['title'] ?? '', '作業名稱', true, 120);
        $desc = dt_str_field($body['desc'] ?? '', '作業說明', false, 500);
        $taskType = ($body['taskType'] ?? '') === 'once' ? 'once' : 'routine';
        $cycle = dt_str_field($body['cycle'] ?? '', '週期', false, 30) ?: ($taskType === 'once' ? '單次' : '每月');
        $canAssignDept = dt_is_web_admin($ctx['user']) || $ctx['user']['role'] === 'dept_head';
        $trackerLevel = !$canAssignDept
            ? 'team'
            : (in_array($body['trackerLevel'] ?? '', ['dept', 'team', 'both'], true) ? (string) $body['trackerLevel'] : 'dept');
        $targetGroup = !$canAssignDept
            ? $ctx['user']['groupName']
            : (dt_str_field($body['targetGroup'] ?? '', '適用 Group', false, 40) ?: 'all');
        if ($canAssignDept) {
            $targetTeam = $targetGroup === 'all' ? 'all' : (dt_str_field($body['targetTeam'] ?? '', '適用組別', false, 40) ?: 'all');
        } elseif ($ctx['user']['role'] === 'group_leader') {
            $targetTeam = dt_str_field($body['targetTeam'] ?? '', '適用組別', false, 40) ?: 'all';
        } else {
            $targetTeam = $ctx['user']['teamName'] !== '' ? $ctx['user']['teamName'] : 'all';
        }
        $dueDate = dt_str_field($body['dueDate'] ?? '', '截止時間', false, 30);
        $rawLink = dt_str_field($body['linkUrl'] ?? '', '作業連結', false, 500);
        $linkUrl = '';
        if ($rawLink !== '') {
            $safe = dt_sanitize_url($rawLink);
            if ($safe === null) {
                throw new DtHttpError(400, '作業連結格式不安全或不受支援');
            }
            $linkUrl = $safe === '#' ? '' : $safe;
        }
        $trackMissing = (($body['trackMissing'] ?? true) === false) ? 0 : 1;

        $id = dt_new_id('t');
        $now = dt_now_iso_minute();
        $pdo->prepare(
            'INSERT INTO tasks (id, title, description, task_type, cycle, tracker_level, target_group, target_team, due_date, link_url, track_missing, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([$id, $title, $desc, $taskType, $cycle, $trackerLevel, $targetGroup, $targetTeam, $dueDate, $linkUrl, $trackMissing, $ctx['user']['id'], $now]);

        $mStmt = $pdo->prepare("SELECT id FROM users WHERE active = 1 AND role != 'dept_head' AND (? = 'all' OR group_name = ?) AND (? = 'all' OR team_name = ?)");
        $mStmt->execute([$targetGroup, $targetGroup, $targetTeam, $targetTeam]);
        $insNotif = $pdo->prepare('INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)');
        foreach ($mStmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            if ((string) $row['id'] === $ctx['user']['id']) {
                continue;
            }
            $insNotif->execute([
                dt_new_id('n'),
                (string) $row['id'],
                'new_task',
                "新作業指派：{$title}",
                '截止時間：' . ($dueDate !== '' ? $dueDate : '未定') . '。' . ($desc !== '' ? $desc : '請至「我的作業」檢視並回報。'),
                $id,
                $now,
            ]);
        }
        dt_send_json(201, ['ok' => true, 'id' => $id, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
    }

    // 14-15. Update / Delete task
    if (preg_match('#^/api/tasks/([^/]+)$#', $pathname, $m)) {
        $taskId = rawurldecode($m[1]);
        if ($method === 'PATCH') {
            dt_assert_admin($ctx);
            $tStmt = $pdo->prepare('SELECT * FROM tasks WHERE id = ?');
            $tStmt->execute([$taskId]);
            $existing = $tStmt->fetch(PDO::FETCH_ASSOC);
            if (!$existing) {
                throw new DtHttpError(404, '找不到該作業項目');
            }
            $body = dt_read_json_body();
            $title = dt_str_field($body['title'] ?? $existing['title'], '作業名稱', true, 120);
            $desc = dt_str_field($body['desc'] ?? $existing['description'], '作業說明', false, 500);
            $taskType = in_array($body['taskType'] ?? '', ['once', 'routine'], true) ? (string) $body['taskType'] : (string) $existing['task_type'];
            $cycle = dt_str_field($body['cycle'] ?? $existing['cycle'], '週期', false, 30) ?: (string) $existing['cycle'];
            $trackerLevel = in_array($body['trackerLevel'] ?? '', ['dept', 'team', 'both'], true) ? (string) $body['trackerLevel'] : (string) $existing['tracker_level'];
            $targetGroup = dt_str_field($body['targetGroup'] ?? $existing['target_group'], '適用 Group', false, 40) ?: 'all';
            $targetTeam = $targetGroup === 'all' ? 'all' : (dt_str_field($body['targetTeam'] ?? ($existing['target_team'] ?? 'all'), '適用組別', false, 40) ?: 'all');
            $dueDate = dt_str_field($body['dueDate'] ?? $existing['due_date'], '截止時間', false, 30);
            $linkUrl = (string) ($existing['link_url'] ?? '');
            if (array_key_exists('linkUrl', $body)) {
                $rawLink = dt_str_field($body['linkUrl'], '作業連結', false, 500);
                if ($rawLink === '') {
                    $linkUrl = '';
                } else {
                    $safe = dt_sanitize_url($rawLink);
                    if ($safe === null) {
                        throw new DtHttpError(400, '作業連結格式不安全或不受支援');
                    }
                    $linkUrl = $safe === '#' ? '' : $safe;
                }
            }
            $trackMissing = array_key_exists('trackMissing', $body) ? ($body['trackMissing'] ? 1 : 0) : (int) $existing['track_missing'];
            $now = dt_now_iso_minute();
            $pdo->prepare(
                'UPDATE tasks SET title = ?, description = ?, task_type = ?, cycle = ?, tracker_level = ?, target_group = ?, target_team = ?, due_date = ?, link_url = ?, track_missing = ?, updated_at = ?, updated_by = ? WHERE id = ?'
            )->execute([$title, $desc, $taskType, $cycle, $trackerLevel, $targetGroup, $targetTeam, $dueDate, $linkUrl, $trackMissing, $now, $ctx['user']['displayName'], $taskId]);
            dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
        }

        if ($method === 'DELETE') {
            dt_assert_manager($ctx);
            $tStmt = $pdo->prepare('SELECT * FROM tasks WHERE id = ?');
            $tStmt->execute([$taskId]);
            $existing = $tStmt->fetch(PDO::FETCH_ASSOC);
            if (!$existing) {
                throw new DtHttpError(404, '找不到該作業項目');
            }
            if (!dt_is_web_admin($ctx['user']) && (string) $existing['created_by'] !== $ctx['user']['id']) {
                throw new DtHttpError(403, '權限不足：僅網頁管理員或建立該作業的主管可刪除');
            }
            $pdo->prepare('DELETE FROM tasks WHERE id = ?')->execute([$taskId]);
            $pdo->prepare("DELETE FROM item_views WHERE item_type = 'task' AND item_id = ?")->execute([$taskId]);
            dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
        }
    }

    // 16-18. Announcements CRUD
    if ($method === 'POST' && $pathname === '/api/announcements') {
        dt_assert_manager($ctx);
        $body = dt_read_json_body();
        $title = dt_str_field($body['title'] ?? '', '公告標題', true, 140);
        $content = dt_str_field($body['content'] ?? '', '公告內容', false, 2000);
        $category = in_array($body['category'] ?? '', ['重要', '行政', '例行'], true) ? (string) $body['category'] : '重要';
        $pinned = !empty($body['pinned']) ? 1 : 0;
        $rawLink = dt_str_field($body['linkUrl'] ?? '', '公告網址', false, 500);
        $linkUrl = '';
        if ($rawLink !== '') {
            $safe = dt_sanitize_url($rawLink);
            if ($safe === null) {
                throw new DtHttpError(400, '公告網址格式不安全或不受支援');
            }
            $linkUrl = $safe === '#' ? '' : $safe;
        }
        $date = dt_str_field($body['date'] ?? '', '日期', false, 20) ?: dt_today_date_str();
        $author = dt_str_field($body['author'] ?? '', '發布者', false, 60) ?: $ctx['user']['displayName'];

        $pdo->prepare(
            'INSERT INTO announcements (id, title, content, category, pinned, link_url, author, date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([dt_new_id('a'), $title, $content, $category, $pinned, $linkUrl, $author, $date, dt_now_iso_minute()]);
        dt_send_json(201, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
    }

    if (preg_match('#^/api/announcements/([^/]+)$#', $pathname, $m)) {
        $nid = rawurldecode($m[1]);
        if ($method === 'PATCH') {
            dt_assert_admin($ctx);
            $stmt = $pdo->prepare('SELECT * FROM announcements WHERE id = ?');
            $stmt->execute([$nid]);
            $existing = $stmt->fetch(PDO::FETCH_ASSOC);
            if (!$existing) {
                throw new DtHttpError(404, '找不到該公告項目');
            }
            $body = dt_read_json_body();
            $title = dt_str_field($body['title'] ?? $existing['title'], '公告標題', true, 140);
            $content = dt_str_field($body['content'] ?? $existing['content'], '公告內容', false, 2000);
            $category = in_array($body['category'] ?? '', ['重要', '行政', '例行'], true) ? (string) $body['category'] : (string) $existing['category'];
            $pinned = array_key_exists('pinned', $body) ? ($body['pinned'] ? 1 : 0) : (int) $existing['pinned'];
            $linkUrl = (string) ($existing['link_url'] ?? '');
            if (array_key_exists('linkUrl', $body)) {
                $rawLink = dt_str_field($body['linkUrl'], '公告網址', false, 500);
                if ($rawLink === '') {
                    $linkUrl = '';
                } else {
                    $safe = dt_sanitize_url($rawLink);
                    if ($safe === null) {
                        throw new DtHttpError(400, '公告網址格式不安全或不受支援');
                    }
                    $linkUrl = $safe === '#' ? '' : $safe;
                }
            }
            $pdo->prepare('UPDATE announcements SET title = ?, content = ?, category = ?, pinned = ?, link_url = ?, updated_at = ?, updated_by = ? WHERE id = ?')
                ->execute([$title, $content, $category, $pinned, $linkUrl, dt_now_iso_minute(), $ctx['user']['displayName'], $nid]);
            dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
        }

        if ($method === 'DELETE') {
            dt_assert_admin($ctx);
            $stmt = $pdo->prepare('SELECT id FROM announcements WHERE id = ?');
            $stmt->execute([$nid]);
            if (!$stmt->fetch(PDO::FETCH_ASSOC)) {
                throw new DtHttpError(404, '找不到該公告項目');
            }
            $pdo->prepare('DELETE FROM announcements WHERE id = ?')->execute([$nid]);
            $pdo->prepare("DELETE FROM item_views WHERE item_type = 'announcement' AND item_id = ?")->execute([$nid]);
            dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
        }
    }

    // 19-21. Links CRUD
    if ($method === 'POST' && $pathname === '/api/links') {
        dt_assert_manager($ctx);
        $body = dt_read_json_body();
        $title = dt_str_field($body['title'] ?? '', '連結名稱', true, 100);
        $subtitle = dt_str_field($body['subtitle'] ?? '', '說明文字', false, 140);
        $type = in_array($body['type'] ?? '', ['folder', 'ppt', 'xls', 'doc', 'pdf', 'web'], true) ? (string) $body['type'] : 'web';
        $validUrl = dt_sanitize_url((string) ($body['url'] ?? '#'));
        if ($validUrl === null) {
            throw new DtHttpError(400, '網址格式不安全或不受支援');
        }
        $pdo->prepare('INSERT INTO links (id, title, subtitle, type, url, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            ->execute([dt_new_id('l'), $title, $subtitle, $type, $validUrl, dt_now_iso_minute()]);
        dt_send_json(201, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
    }

    if (preg_match('#^/api/links/([^/]+)$#', $pathname, $m)) {
        $lid = rawurldecode($m[1]);
        if ($method === 'PATCH') {
            dt_assert_admin($ctx);
            $stmt = $pdo->prepare('SELECT * FROM links WHERE id = ?');
            $stmt->execute([$lid]);
            $existing = $stmt->fetch(PDO::FETCH_ASSOC);
            if (!$existing) {
                throw new DtHttpError(404, '找不到該連結項目');
            }
            $body = dt_read_json_body();
            $title = dt_str_field($body['title'] ?? $existing['title'], '連結名稱', true, 100);
            $subtitle = dt_str_field($body['subtitle'] ?? $existing['subtitle'], '說明文字', false, 140);
            $type = in_array($body['type'] ?? '', ['folder', 'ppt', 'xls', 'doc', 'pdf', 'web'], true) ? (string) $body['type'] : (string) $existing['type'];
            $rawUrl = array_key_exists('url', $body) ? ((string) ($body['url'] ?: '#')) : (string) $existing['url'];
            $validUrl = dt_sanitize_url($rawUrl);
            if ($validUrl === null) {
                throw new DtHttpError(400, '網址格式不安全或不受支援');
            }
            $pdo->prepare('UPDATE links SET title = ?, subtitle = ?, type = ?, url = ?, updated_at = ?, updated_by = ? WHERE id = ?')
                ->execute([$title, $subtitle, $type, $validUrl, dt_now_iso_minute(), $ctx['user']['displayName'], $lid]);
            dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
        }

        if ($method === 'DELETE') {
            dt_assert_admin($ctx);
            $stmt = $pdo->prepare('SELECT id FROM links WHERE id = ?');
            $stmt->execute([$lid]);
            if (!$stmt->fetch(PDO::FETCH_ASSOC)) {
                throw new DtHttpError(404, '找不到該連結項目');
            }
            $pdo->prepare('DELETE FROM links WHERE id = ?')->execute([$lid]);
            $pdo->prepare("DELETE FROM item_views WHERE item_type = 'link' AND item_id = ?")->execute([$lid]);
            dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
        }
    }

    // 22. Create user
    if ($method === 'POST' && $pathname === '/api/users') {
        dt_assert_admin($ctx);
        $body = dt_read_json_body();
        $username = strtolower(dt_str_field($body['username'] ?? '', '登入帳號', true, 40));
        if (!preg_match('/^[a-z0-9._-]{2,40}$/', $username)) {
            throw new DtHttpError(400, '帳號僅允許 2–40 碼英數字及 . _ -');
        }
        $displayName = dt_str_field($body['displayName'] ?? '', '姓名', true, 60);
        $groupName = dt_str_field($body['groupName'] ?? '', 'Group', false, 40) ?: '未分組';
        $teamName = dt_str_field($body['teamName'] ?? '', '組別', false, 40);
        $email = dt_str_field($body['email'] ?? '', 'Email', false, 120);
        $role = in_array($body['role'] ?? '', DT_VALID_ROLES, true) ? (string) $body['role'] : 'member';
        $defaultPerm = $role === 'member' ? 1 : 2;
        $perm = dt_normalize_perm($body['permissionLevel'] ?? $defaultPerm, $defaultPerm);
        if ($perm >= 4 && !dt_is_super_admin($ctx['user'])) {
            throw new DtHttpError(403, '權限不足：僅最高權限（權限 4）可建立最高權限成員');
        }
        $password = (string) ($body['password'] ?? '');
        $pwdErr = dt_validate_password_strength($password);
        if ($pwdErr !== null) {
            throw new DtHttpError(400, $pwdErr);
        }

        $dup = $pdo->prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)');
        $dup->execute([$username]);
        if ($dup->fetch(PDO::FETCH_ASSOC)) {
            throw new DtHttpError(409, '此登入帳號已存在');
        }

        $pdo->prepare(
            'INSERT INTO users (id, username, display_name, group_name, team_name, email, role, permission_level, password_hash, active, notify_popup, notify_desktop, remind_days, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 3, ?)'
        )->execute([dt_new_id('u'), $username, $displayName, $groupName, $teamName, $email, $role, $perm, dt_hash_password($password), dt_now_iso_minute()]);
        dt_send_json(201, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
    }

    // 23. Batch Excel/CSV user import
    if ($method === 'POST' && $pathname === '/api/users/import') {
        dt_assert_admin($ctx);
        $body = dt_read_json_body();
        $rows = (isset($body['users']) && is_array($body['users'])) ? $body['users'] : null;
        if (!$rows || count($rows) === 0) {
            throw new DtHttpError(400, '請提供至少 1 筆成員資料');
        }
        if (count($rows) > 500) {
            throw new DtHttpError(400, '單次匯入上限為 500 筆成員');
        }
        $duplicateMode = ($body['duplicateMode'] ?? '') === 'update' ? 'update' : 'skip';
        $now = dt_now_iso_minute();
        $defaultPwdHash = dt_hash_password('Member@2026');

        $created = 0;
        $updated = 0;
        $skipped = 0;
        $errors = [];

        $findStmt = $pdo->prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)');
        $insStmt = $pdo->prepare(
            'INSERT INTO users (id, username, display_name, group_name, team_name, email, role, permission_level, password_hash, active, notify_popup, notify_desktop, remind_days, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 3, ?)'
        );
        $updStmt = $pdo->prepare('UPDATE users SET display_name = ?, group_name = ?, team_name = ?, email = ?, role = ?, permission_level = ? WHERE id = ?');
        $otherSupersStmt = $pdo->prepare('SELECT COUNT(*) FROM users WHERE permission_level >= 4 AND active = 1 AND id != ?');

        $pdo->beginTransaction();
        try {
            foreach ($rows as $i => $raw) {
                $rowNum = $i + 2;
                $raw = is_array($raw) ? $raw : [];
                $username = strtolower(trim((string) ($raw['username'] ?? '')));
                $displayName = trim((string) ($raw['displayName'] ?? ''));
                if (!preg_match('/^[a-z0-9._-]{2,40}$/', $username)) {
                    $errors[] = "第 {$rowNum} 列：帳號格式無效";
                    continue;
                }
                if ($displayName === '' || mb_strlen($displayName, 'UTF-8') > 60) {
                    $errors[] = "第 {$rowNum} 列（{$username}）：姓名為必填且不可超過 60 字";
                    continue;
                }
                $role = in_array($raw['role'] ?? '', DT_VALID_ROLES, true) ? (string) $raw['role'] : 'member';
                $defaultPerm = $role === 'member' ? 1 : 2;
                $perm = dt_normalize_perm($raw['permissionLevel'] ?? $defaultPerm, $defaultPerm);
                if ($perm >= 4 && !dt_is_super_admin($ctx['user'])) {
                    $errors[] = "第 {$rowNum} 列（{$username}）：僅最高權限（權限 4）可匯入權限 4 成員";
                    continue;
                }
                $groupName = mb_substr(trim((string) ($raw['groupName'] ?? '')), 0, 40, 'UTF-8') ?: ($role === 'dept_head' ? '技術部' : '未分組');
                $teamName = in_array($role, ['dept_head', 'group_leader'], true) ? '' : mb_substr(trim((string) ($raw['teamName'] ?? '')), 0, 40, 'UTF-8');
                $email = mb_substr(trim((string) ($raw['email'] ?? '')), 0, 120, 'UTF-8');

                $findStmt->execute([$username]);
                $existing = $findStmt->fetch(PDO::FETCH_ASSOC);

                if ($existing) {
                    if ($duplicateMode !== 'update') {
                        $skipped++;
                        continue;
                    }
                    $curPerm = (int) ($existing['permission_level'] ?? 1);
                    if (($curPerm >= 4 || $perm >= 4) && !dt_is_super_admin($ctx['user'])) {
                        $errors[] = "第 {$rowNum} 列（{$username}）：權限不足，無法更新最高權限成員";
                        continue;
                    }
                    if ($curPerm >= 4 && $perm < 4) {
                        $otherSupersStmt->execute([(string) $existing['id']]);
                        if ((int) $otherSupersStmt->fetchColumn() < 1) {
                            $errors[] = "第 {$rowNum} 列（{$username}）：不可降級最後一位最高權限成員";
                            continue;
                        }
                    }
                    $nextPwdHash = null;
                    $rawPwd = trim((string) ($raw['password'] ?? ''));
                    if ($rawPwd !== '') {
                        $pwdErr = dt_validate_password_strength($rawPwd);
                        if ($pwdErr !== null) {
                            $errors[] = "第 {$rowNum} 列（{$username}）：{$pwdErr}";
                            continue;
                        }
                        $nextPwdHash = dt_hash_password($rawPwd);
                    }
                    $updStmt->execute([$displayName, $groupName, $teamName, $email !== '' ? $email : (string) $existing['email'], $role, $perm, (string) $existing['id']]);
                    if ($nextPwdHash !== null) {
                        $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([$nextPwdHash, (string) $existing['id']]);
                    }
                    $updated++;
                } else {
                    $pwdHash = $defaultPwdHash;
                    $rawPwd = trim((string) ($raw['password'] ?? ''));
                    if ($rawPwd !== '') {
                        $pwdErr = dt_validate_password_strength($rawPwd);
                        if ($pwdErr !== null) {
                            $errors[] = "第 {$rowNum} 列（{$username}）：{$pwdErr}";
                            continue;
                        }
                        $pwdHash = dt_hash_password($rawPwd);
                    }
                    $insStmt->execute([dt_new_id('u'), $username, $displayName, $groupName, $teamName, $email, $role, $perm, $pwdHash, $now]);
                    $created++;
                }
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        dt_send_json(200, [
            'ok' => true,
            'created' => $created,
            'updated' => $updated,
            'skipped' => $skipped,
            'errors' => $errors,
            'bootstrap' => dt_build_bootstrap($pdo, $ctx),
        ]);
    }

    // 24-25. Update / Delete user
    if (preg_match('#^/api/users/([^/]+)$#', $pathname, $m)) {
        $uid = rawurldecode($m[1]);

        if ($method === 'PATCH') {
            dt_assert_admin($ctx);
            $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
            $stmt->execute([$uid]);
            $target = $stmt->fetch(PDO::FETCH_ASSOC);
            if (!$target) {
                throw new DtHttpError(404, '找不到該帳號');
            }
            $body = dt_read_json_body();
            $curPerm = (int) ($target['permission_level'] ?? 1);
            $nextRole = in_array($body['role'] ?? '', DT_VALID_ROLES, true) ? (string) $body['role'] : (string) $target['role'];
            $nextPerm = array_key_exists('permissionLevel', $body) ? dt_normalize_perm($body['permissionLevel'], $curPerm) : $curPerm;
            $nextActive = array_key_exists('active', $body) ? ($body['active'] ? 1 : 0) : (int) $target['active'];

            if (($curPerm >= 4 || $nextPerm >= 4) && !dt_is_super_admin($ctx['user'])) {
                throw new DtHttpError(403, '權限不足：僅最高權限（權限 4）可設定或變更最高權限成員');
            }
            if ($curPerm >= 4 && ($nextPerm < 4 || $nextActive === 0)) {
                $cStmt = $pdo->prepare('SELECT COUNT(*) FROM users WHERE permission_level >= 4 AND active = 1 AND id != ?');
                $cStmt->execute([$uid]);
                if ((int) $cStmt->fetchColumn() < 1) {
                    throw new DtHttpError(400, '系統至少須保留 1 位啟用中的最高權限成員（權限 4）');
                }
            }

            $displayName = dt_str_field($body['displayName'] ?? $target['display_name'], '姓名', true, 60);
            $groupName = dt_str_field($body['groupName'] ?? $target['group_name'], 'Group', false, 40) ?: '未分組';
            $teamName = dt_str_field($body['teamName'] ?? ($target['team_name'] ?? ''), '組別', false, 40);

            if (!empty($body['resetPassword'])) {
                $pwdErr = dt_validate_password_strength((string) $body['resetPassword']);
                if ($pwdErr !== null) {
                    throw new DtHttpError(400, $pwdErr);
                }
            }

            $pdo->prepare('UPDATE users SET display_name = ?, group_name = ?, team_name = ?, role = ?, permission_level = ?, active = ? WHERE id = ?')
                ->execute([$displayName, $groupName, $teamName, $nextRole, $nextPerm, $nextActive, $uid]);

            if (!empty($body['resetPassword'])) {
                $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([dt_hash_password((string) $body['resetPassword']), $uid]);
                $pdo->prepare('DELETE FROM sessions WHERE user_id = ?')->execute([$uid]);
            }
            if ($nextActive === 0) {
                $pdo->prepare('DELETE FROM sessions WHERE user_id = ?')->execute([$uid]);
            }

            $effectiveCtx = $ctx;
            if ($uid === $ctx['user']['id']) {
                $meStmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
                $meStmt->execute([$uid]);
                $effectiveCtx['user'] = dt_sanitize_user_public($meStmt->fetch(PDO::FETCH_ASSOC) ?: null);
            }
            dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $effectiveCtx)]);
        }

        if ($method === 'DELETE') {
            dt_assert_admin($ctx);
            if ($uid === $ctx['user']['id']) {
                throw new DtHttpError(400, '不可刪除目前登入中的自己');
            }
            $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
            $stmt->execute([$uid]);
            $target = $stmt->fetch(PDO::FETCH_ASSOC);
            if (!$target) {
                throw new DtHttpError(404, '找不到該帳號');
            }
            $curPerm = (int) ($target['permission_level'] ?? 1);
            if ($curPerm >= 4 && !dt_is_super_admin($ctx['user'])) {
                throw new DtHttpError(403, '權限不足：僅最高權限（權限 4）可刪除最高權限成員');
            }
            if ($curPerm >= 4 && (int) $target['active'] === 1) {
                $cStmt = $pdo->prepare('SELECT COUNT(*) FROM users WHERE permission_level >= 4 AND active = 1 AND id != ?');
                $cStmt->execute([$uid]);
                if ((int) $cStmt->fetchColumn() < 1) {
                    throw new DtHttpError(400, '系統至少須保留 1 位啟用中的最高權限成員（權限 4）');
                }
            }
            $pdo->prepare('DELETE FROM users WHERE id = ?')->execute([$uid]);
            dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
        }
    }

    // 26. Site text settings (Lv.4 Super Admin only)
    if ($method === 'PATCH' && $pathname === '/api/settings') {
        dt_assert_super_admin($ctx);
        $body = dt_read_json_body();
        $schema = dt_site_text_schema();

        if (($body['reset'] ?? false) === true) {
            $pdo->beginTransaction();
            try {
                foreach ($schema as $f) {
                    dt_upsert_setting($pdo, $f['key'], $f['defaultValue']);
                }
                $pdo->commit();
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                throw $e;
            }
            dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
        }

        $pending = [];
        foreach ($schema as $f) {
            if (array_key_exists($f['key'], $body)) {
                $val = dt_str_field($body[$f['key']], $f['label'], (bool) $f['required'], (int) $f['max']);
                $pending[$f['key']] = $val;
            }
        }
        $pdo->beginTransaction();
        try {
            foreach ($pending as $k => $v) {
                dt_upsert_setting($pdo, $k, $v);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
        dt_send_json(200, ['ok' => true, 'bootstrap' => dt_build_bootstrap($pdo, $ctx)]);
    }

    throw new DtHttpError(404, '找不到對應的 API 端點');
} catch (DtHttpError $e) {
    dt_send_json($e->status, ['error' => $e->getMessage()]);
} catch (Throwable $e) {
    error_log('[dt-portal php error] ' . $e->getMessage());
    $msg = str_contains($e->getMessage(), 'pdo_') || str_contains($e->getMessage(), 'php.ini')
        ? $e->getMessage()
        : '伺服器內部發生錯誤，請檢查資料庫連線設定（api/config.php）';
    dt_send_json(500, ['error' => $msg]);
}
