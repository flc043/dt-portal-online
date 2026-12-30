<?php
declare(strict_types=1);

if (basename(__FILE__) === basename($_SERVER['SCRIPT_FILENAME'] ?? '')) {
    http_response_code(403);
    exit('Forbidden');
}

require_once __DIR__ . '/site_text.php';
require_once __DIR__ . '/roster.php';
require_once __DIR__ . '/auth.php';

const DT_APP_VERSION = '2.5.0';

function dt_load_config(): array
{
    $defaults = [
        'db_driver' => 'sqlite',
        'db_host' => '127.0.0.1',
        'db_port' => 3306,
        'db_name' => 'dt_portal',
        'db_user' => 'root',
        'db_pass' => '',
        'sqlite_path' => __DIR__ . '/../data/portal.sqlite',
        'admin_init_password' => 'Admin@2026',
        'cookie_secure' => false,
        'session_days' => 7,
        'timezone' => 'Asia/Taipei',
    ];

    $configPath = __DIR__ . '/config.php';
    if (is_file($configPath)) {
        $loaded = require $configPath;
        if (is_array($loaded)) {
            $defaults = array_merge($defaults, $loaded);
        }
    }

    // 允許測試或環境變數覆寫（不影響正式 XAMPP config.php）
    if (getenv('DT_PHP_DB_DRIVER') !== false && getenv('DT_PHP_DB_DRIVER') !== '') {
        $defaults['db_driver'] = getenv('DT_PHP_DB_DRIVER');
    }
    if (getenv('DT_PHP_SQLITE_PATH') !== false && getenv('DT_PHP_SQLITE_PATH') !== '') {
        $defaults['sqlite_path'] = getenv('DT_PHP_SQLITE_PATH');
    }
    if (getenv('DT_PHP_ADMIN_PASSWORD') !== false && getenv('DT_PHP_ADMIN_PASSWORD') !== '') {
        $defaults['admin_init_password'] = getenv('DT_PHP_ADMIN_PASSWORD');
    }

    date_default_timezone_set((string) $defaults['timezone']);
    return $defaults;
}

function dt_now_iso_minute(int $offsetHours = 0): string
{
    return date('Y-m-d H:i', time() + ($offsetHours * 3600));
}

function dt_today_date_str(): string
{
    return date('Y-m-d');
}

function dt_new_id(string $prefix): string
{
    return $prefix . '_' . bin2hex(random_bytes(6));
}

function dt_sanitize_url(?string $url): ?string
{
    $cleaned = trim(preg_replace('/[\x00-\x1F\x7F]+/', '', (string) ($url ?? '')) ?? '');
    if ($cleaned === '' || $cleaned === '#') {
        return '#';
    }
    // 阻擋 protocol-relative 網址
    if (str_starts_with($cleaned, '//')) {
        return null;
    }
    // 允許 Windows 內網 UNC（\\server\share）與磁碟路徑（Z:\...）
    if (str_starts_with($cleaned, '\\\\') || preg_match('/^[a-zA-Z]:[\\\\\/]/', $cleaned)) {
        return $cleaned;
    }
    if (preg_match('/^([a-zA-Z][a-zA-Z0-9+.-]*):/', $cleaned, $m)) {
        $scheme = strtolower($m[1]);
        if (in_array($scheme, ['http', 'https', 'mailto', 'file'], true)) {
            return $cleaned;
        }
        return null;
    }
    if (str_contains($cleaned, ':')) {
        return null;
    }
    return $cleaned;
}

function dt_driver(PDO $pdo): string
{
    return strtolower((string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME));
}

function dt_quote_key_col(PDO $pdo): string
{
    return dt_driver($pdo) === 'mysql' ? '`key`' : '"key"';
}

function dt_connect_pdo(array $cfg): PDO
{
    $driver = strtolower((string) ($cfg['db_driver'] ?? 'sqlite'));
    $opts = [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ];

    if ($driver === 'pgsql' || $driver === 'postgres' || $driver === 'postgresql') {
        if (!in_array('pgsql', PDO::getAvailableDrivers(), true)) {
            throw new RuntimeException('PHP 尚未啟用 PostgreSQL 驅動（pdo_pgsql）。請開啟 C:\\xampp\\php\\php.ini，取消 extension=pdo_pgsql 與 extension=pgsql 前面的分號 ; 後重新啟動 Apache。');
        }
        $host = (string) ($cfg['db_host'] ?? '127.0.0.1');
        $port = (int) ($cfg['db_port'] ?? 5432);
        $name = (string) ($cfg['db_name'] ?? 'dt_portal');
        $user = (string) ($cfg['db_user'] ?? 'postgres');
        $pass = (string) ($cfg['db_pass'] ?? '');
        $dsn = "pgsql:host={$host};port={$port};dbname={$name}";
        $pdo = new PDO($dsn, $user, $pass, $opts);
        dt_init_schema_and_seed($pdo, (string) ($cfg['admin_init_password'] ?? 'Admin@2026'));
        return $pdo;
    }

    if ($driver === 'mysql' || $driver === 'mariadb') {
        if (!in_array('mysql', PDO::getAvailableDrivers(), true)) {
            throw new RuntimeException('PHP 尚未啟用 MySQL 驅動（pdo_mysql）。請檢查 C:\\xampp\\php\\php.ini 中的 extension=pdo_mysql。');
        }
        $host = (string) ($cfg['db_host'] ?? '127.0.0.1');
        $port = (int) ($cfg['db_port'] ?? 3306);
        $name = (string) ($cfg['db_name'] ?? 'dt_portal');
        $user = (string) ($cfg['db_user'] ?? 'root');
        $pass = (string) ($cfg['db_pass'] ?? '');
        $dsn = "mysql:host={$host};port={$port};dbname={$name};charset=utf8mb4";
        $pdo = new PDO($dsn, $user, $pass, $opts);
        dt_init_schema_and_seed($pdo, (string) ($cfg['admin_init_password'] ?? 'Admin@2026'));
        return $pdo;
    }

    // 預設 SQLite（免設定帳密，開箱即用）
    if (!in_array('sqlite', PDO::getAvailableDrivers(), true)) {
        throw new RuntimeException('PHP 尚未啟用 SQLite 驅動（pdo_sqlite）。請於 php.ini 開啟 extension=pdo_sqlite，或改用 mysql / pgsql。');
    }
    $sqlitePath = (string) ($cfg['sqlite_path'] ?? (__DIR__ . '/../data/portal.sqlite'));
    if ($sqlitePath !== ':memory:') {
        $dir = dirname($sqlitePath);
        if (!is_dir($dir)) {
            @mkdir($dir, 0750, true);
        }
    }
    $pdo = new PDO('sqlite:' . $sqlitePath, null, null, $opts);
    $pdo->exec('PRAGMA foreign_keys = ON;');
    $pdo->exec('PRAGMA journal_mode = WAL;');
    $pdo->exec('PRAGMA busy_timeout = 5000;');
    dt_init_schema_and_seed($pdo, (string) ($cfg['admin_init_password'] ?? 'Admin@2026'));
    return $pdo;
}

function dt_upsert_setting(PDO $pdo, string $key, string $value): void
{
    $drv = dt_driver($pdo);
    $kCol = dt_quote_key_col($pdo);
    if ($drv === 'mysql') {
        $stmt = $pdo->prepare("INSERT INTO settings ({$kCol}, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)");
    } else {
        $stmt = $pdo->prepare("INSERT INTO settings ({$kCol}, value) VALUES (?, ?) ON CONFLICT({$kCol}) DO UPDATE SET value = excluded.value");
    }
    $stmt->execute([$key, $value]);
}

function dt_upsert_submission(PDO $pdo, string $taskId, string $userId, string $status, string $note, string $rejectReason, string $submittedAt, ?string $reviewedBy, string $reviewedAt, bool $preserveNoteOnUpdate = false): void
{
    $drv = dt_driver($pdo);
    if ($drv === 'mysql') {
        $noteSet = $preserveNoteOnUpdate ? '' : 'note = VALUES(note), ';
        $sql = "INSERT INTO submissions (task_id, user_id, status, note, reject_reason, submitted_at, reviewed_by, reviewed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                  status = VALUES(status),
                  {$noteSet}
                  reject_reason = VALUES(reject_reason),
                  submitted_at = VALUES(submitted_at),
                  reviewed_by = VALUES(reviewed_by),
                  reviewed_at = VALUES(reviewed_at)";
    } else {
        $noteSet = $preserveNoteOnUpdate ? '' : 'note = excluded.note, ';
        $sql = "INSERT INTO submissions (task_id, user_id, status, note, reject_reason, submitted_at, reviewed_by, reviewed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(task_id, user_id) DO UPDATE SET
                  status = excluded.status,
                  {$noteSet}
                  reject_reason = excluded.reject_reason,
                  submitted_at = excluded.submitted_at,
                  reviewed_by = excluded.reviewed_by,
                  reviewed_at = excluded.reviewed_at";
    }
    $stmt = $pdo->prepare($sql);
    $stmt->execute([$taskId, $userId, $status, $note, $rejectReason, $submittedAt, $reviewedBy, $reviewedAt]);
}

function dt_upsert_item_view(PDO $pdo, string $itemType, string $itemId, string $userId, string $now, bool $increment = true): void
{
    $drv = dt_driver($pdo);
    if ($drv === 'mysql') {
        $inc = $increment ? ', view_count = view_count + 1' : '';
        $sql = "INSERT INTO item_views (item_type, item_id, user_id, first_viewed_at, last_viewed_at, view_count)
                VALUES (?, ?, ?, ?, ?, 1)
                ON DUPLICATE KEY UPDATE last_viewed_at = VALUES(last_viewed_at){$inc}";
    } else {
        $inc = $increment ? ', view_count = item_views.view_count + 1' : '';
        $sql = "INSERT INTO item_views (item_type, item_id, user_id, first_viewed_at, last_viewed_at, view_count)
                VALUES (?, ?, ?, ?, ?, 1)
                ON CONFLICT(item_type, item_id, user_id) DO UPDATE SET last_viewed_at = excluded.last_viewed_at{$inc}";
    }
    $stmt = $pdo->prepare($sql);
    $stmt->execute([$itemType, $itemId, $userId, $now, $now]);
}

function dt_upsert_login_attempt(PDO $pdo, string $key, int $failCount, int $firstFailAt, int $blockedUntil): void
{
    $drv = dt_driver($pdo);
    if ($drv === 'mysql') {
        $sql = "INSERT INTO login_attempts (rl_key, fail_count, first_fail_at, blocked_until)
                VALUES (?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE fail_count = VALUES(fail_count), first_fail_at = VALUES(first_fail_at), blocked_until = VALUES(blocked_until)";
    } else {
        $sql = "INSERT INTO login_attempts (rl_key, fail_count, first_fail_at, blocked_until)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(rl_key) DO UPDATE SET fail_count = excluded.fail_count, first_fail_at = excluded.first_fail_at, blocked_until = excluded.blocked_until";
    }
    $stmt = $pdo->prepare($sql);
    $stmt->execute([$key, $failCount, $firstFailAt, $blockedUntil]);
}

function dt_init_schema_and_seed(PDO $pdo, string $adminInitPassword): void
{
    $drv = dt_driver($pdo);

    if ($drv === 'mysql') {
        $ddl = [
            "CREATE TABLE IF NOT EXISTS settings (
              `key` VARCHAR(100) PRIMARY KEY,
              value TEXT NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS users (
              id VARCHAR(64) PRIMARY KEY,
              username VARCHAR(64) NOT NULL UNIQUE,
              display_name VARCHAR(120) NOT NULL,
              group_name VARCHAR(64) NOT NULL DEFAULT '未分組',
              team_name VARCHAR(64) NOT NULL DEFAULT '',
              email VARCHAR(160) NOT NULL DEFAULT '',
              role VARCHAR(24) NOT NULL DEFAULT 'member',
              permission_level TINYINT NOT NULL DEFAULT 1,
              password_hash VARCHAR(255) NOT NULL,
              active TINYINT NOT NULL DEFAULT 1,
              notify_popup TINYINT NOT NULL DEFAULT 1,
              notify_desktop TINYINT NOT NULL DEFAULT 1,
              remind_days TINYINT NOT NULL DEFAULT 3,
              created_at VARCHAR(32) NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS sessions (
              id VARCHAR(64) PRIMARY KEY,
              token_hash VARCHAR(128) NOT NULL UNIQUE,
              user_id VARCHAR(64) NOT NULL,
              csrf_token VARCHAR(128) NOT NULL,
              expires_at BIGINT NOT NULL,
              created_at BIGINT NOT NULL,
              INDEX idx_sessions_user (user_id),
              INDEX idx_sessions_exp (expires_at),
              CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS login_attempts (
              rl_key VARCHAR(160) PRIMARY KEY,
              fail_count INT NOT NULL DEFAULT 0,
              first_fail_at BIGINT NOT NULL DEFAULT 0,
              blocked_until BIGINT NOT NULL DEFAULT 0
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS tasks (
              id VARCHAR(64) PRIMARY KEY,
              title VARCHAR(160) NOT NULL,
              description TEXT NOT NULL,
              task_type VARCHAR(16) NOT NULL DEFAULT 'routine',
              cycle VARCHAR(40) NOT NULL DEFAULT '每月',
              tracker_level VARCHAR(16) NOT NULL DEFAULT 'dept',
              target_group VARCHAR(64) NOT NULL DEFAULT 'all',
              target_team VARCHAR(64) NOT NULL DEFAULT 'all',
              due_date VARCHAR(40) NOT NULL DEFAULT '',
              link_url VARCHAR(512) NOT NULL DEFAULT '',
              track_missing TINYINT NOT NULL DEFAULT 1,
              created_by VARCHAR(64) NULL,
              created_at VARCHAR(32) NOT NULL,
              updated_at VARCHAR(32) NOT NULL DEFAULT '',
              updated_by VARCHAR(80) NOT NULL DEFAULT '',
              CONSTRAINT fk_tasks_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS submissions (
              task_id VARCHAR(64) NOT NULL,
              user_id VARCHAR(64) NOT NULL,
              status VARCHAR(16) NOT NULL DEFAULT 'confirmed',
              note TEXT NOT NULL,
              reject_reason VARCHAR(400) NOT NULL DEFAULT '',
              submitted_at VARCHAR(32) NOT NULL,
              reviewed_by VARCHAR(64) NULL,
              reviewed_at VARCHAR(32) NOT NULL DEFAULT '',
              PRIMARY KEY (task_id, user_id),
              CONSTRAINT fk_subs_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
              CONSTRAINT fk_subs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
              CONSTRAINT fk_subs_rev FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS notifications (
              id VARCHAR(64) PRIMARY KEY,
              user_id VARCHAR(64) NOT NULL,
              type VARCHAR(32) NOT NULL DEFAULT 'reminder',
              title VARCHAR(200) NOT NULL,
              body TEXT NOT NULL,
              task_id VARCHAR(64) NULL,
              is_read TINYINT NOT NULL DEFAULT 0,
              created_at VARCHAR(32) NOT NULL,
              INDEX idx_notif_user (user_id, is_read, created_at),
              CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
              CONSTRAINT fk_notif_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS announcements (
              id VARCHAR(64) PRIMARY KEY,
              title VARCHAR(200) NOT NULL,
              content TEXT NOT NULL,
              category VARCHAR(32) NOT NULL DEFAULT '重要',
              pinned TINYINT NOT NULL DEFAULT 0,
              link_url VARCHAR(512) NOT NULL DEFAULT '',
              author VARCHAR(80) NOT NULL DEFAULT '',
              date VARCHAR(24) NOT NULL,
              created_at VARCHAR(32) NOT NULL,
              updated_at VARCHAR(32) NOT NULL DEFAULT '',
              updated_by VARCHAR(80) NOT NULL DEFAULT ''
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS links (
              id VARCHAR(64) PRIMARY KEY,
              title VARCHAR(160) NOT NULL,
              subtitle VARCHAR(200) NOT NULL DEFAULT '',
              type VARCHAR(24) NOT NULL DEFAULT 'web',
              url VARCHAR(512) NOT NULL DEFAULT '#',
              created_at VARCHAR(32) NOT NULL,
              updated_at VARCHAR(32) NOT NULL DEFAULT '',
              updated_by VARCHAR(80) NOT NULL DEFAULT ''
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
            "CREATE TABLE IF NOT EXISTS item_views (
              item_type VARCHAR(24) NOT NULL,
              item_id VARCHAR(64) NOT NULL,
              user_id VARCHAR(64) NOT NULL,
              first_viewed_at VARCHAR(32) NOT NULL,
              last_viewed_at VARCHAR(32) NOT NULL,
              view_count INT NOT NULL DEFAULT 1,
              PRIMARY KEY (item_type, item_id, user_id),
              INDEX idx_item_views_item (item_type, item_id),
              INDEX idx_item_views_user (user_id),
              CONSTRAINT fk_views_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
        ];
        foreach ($ddl as $sql) {
            $pdo->exec($sql);
        }
    } else {
        // PostgreSQL & SQLite 共用標準 DDL
        $bigInt = $drv === 'pgsql' ? 'BIGINT' : 'INTEGER';
        $ddl = [
            "CREATE TABLE IF NOT EXISTS settings (\"key\" TEXT PRIMARY KEY, value TEXT NOT NULL)",
            "CREATE TABLE IF NOT EXISTS users (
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
            )",
            "CREATE TABLE IF NOT EXISTS sessions (
              id TEXT PRIMARY KEY,
              token_hash TEXT NOT NULL UNIQUE,
              user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              csrf_token TEXT NOT NULL,
              expires_at {$bigInt} NOT NULL,
              created_at {$bigInt} NOT NULL
            )",
            "CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)",
            "CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at)",
            "CREATE TABLE IF NOT EXISTS login_attempts (
              rl_key TEXT PRIMARY KEY,
              fail_count INTEGER NOT NULL DEFAULT 0,
              first_fail_at {$bigInt} NOT NULL DEFAULT 0,
              blocked_until {$bigInt} NOT NULL DEFAULT 0
            )",
            "CREATE TABLE IF NOT EXISTS tasks (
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
            )",
            "CREATE TABLE IF NOT EXISTS submissions (
              task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
              user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'rejected')),
              note TEXT NOT NULL DEFAULT '',
              reject_reason TEXT NOT NULL DEFAULT '',
              submitted_at TEXT NOT NULL,
              reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
              reviewed_at TEXT NOT NULL DEFAULT '',
              PRIMARY KEY (task_id, user_id)
            )",
            "CREATE TABLE IF NOT EXISTS notifications (
              id TEXT PRIMARY KEY,
              user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              type TEXT NOT NULL DEFAULT 'reminder',
              title TEXT NOT NULL,
              body TEXT NOT NULL,
              task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
              is_read INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL
            )",
            "CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read, created_at)",
            "CREATE TABLE IF NOT EXISTS announcements (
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
            )",
            "CREATE TABLE IF NOT EXISTS links (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              subtitle TEXT NOT NULL DEFAULT '',
              type TEXT NOT NULL DEFAULT 'web',
              url TEXT NOT NULL DEFAULT '#',
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL DEFAULT '',
              updated_by TEXT NOT NULL DEFAULT ''
            )",
            "CREATE TABLE IF NOT EXISTS item_views (
              item_type TEXT NOT NULL CHECK (item_type IN ('task', 'announcement', 'link')),
              item_id TEXT NOT NULL,
              user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              first_viewed_at TEXT NOT NULL,
              last_viewed_at TEXT NOT NULL,
              view_count INTEGER NOT NULL DEFAULT 1,
              PRIMARY KEY (item_type, item_id, user_id)
            )",
            "CREATE INDEX IF NOT EXISTS idx_item_views_item ON item_views(item_type, item_id)",
            "CREATE INDEX IF NOT EXISTS idx_item_views_user ON item_views(user_id)",
        ];
        foreach ($ddl as $sql) {
            $pdo->exec($sql);
        }
        if ($drv === 'pgsql') {
            $pdo->exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username))');
            $pdo->exec("ALTER TABLE announcements ADD COLUMN IF NOT EXISTS link_url TEXT NOT NULL DEFAULT ''");
        }
    }

    // 首次資料庫為空時自動寫入初始 120 人名單與範例資料
    $cnt = (int) $pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
    if ($cnt > 0) {
        return;
    }

    $now = dt_now_iso_minute();
    $memberDefaultHash = dt_hash_password('Member@2026');
    $adminHash = dt_hash_password($adminInitPassword);
    $defaults = dt_default_site_text();

    $pdo->beginTransaction();
    try {
        dt_upsert_setting($pdo, 'deptName', '技術部');
        dt_upsert_setting($pdo, 'subtitle', $defaults['subtitle']);
        dt_upsert_setting($pdo, 'updatedBy', $defaults['updatedBy']);
        dt_upsert_setting($pdo, 'version', DT_APP_VERSION);

        $insUser = $pdo->prepare(
            'INSERT INTO users (id, username, display_name, group_name, team_name, email, role, permission_level, password_hash, active, notify_popup, notify_desktop, remind_days, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 3, ?)'
        );
        foreach (dt_generate_tech_dept_roster() as $u) {
            $perm = (int) ($u['permissionLevel'] ?? 1);
            $insUser->execute([
                $u['id'],
                $u['username'],
                $u['displayName'],
                $u['groupName'],
                $u['teamName'],
                $u['email'],
                $u['role'],
                $perm,
                $perm >= 4 ? $adminHash : $memberDefaultHash,
                $now,
            ]);
        }

        $insTask = $pdo->prepare(
            'INSERT INTO tasks (id, title, description, task_type, cycle, tracker_level, target_group, target_team, due_date, link_url, track_missing, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $seedTasks = [
            ['t01', '每月工時表核對', '確認加班與請假紀錄無誤後送出', 'routine', '每月', 'dept', 'all', 'all', dt_now_iso_minute(16), 'https://portal.example.local/timesheet', 1, 'u_admin'],
            ['t02', '年底資訊安全宣導測驗', '完成部門資安宣導測驗並保留完成編號', 'once', '單次', 'both', 'all', 'all', dt_now_iso_minute(-18), 'https://portal.example.local/security-quiz', 1, 'u_admin'],
            ['t03', '技術group 1 第1組每週工作週報', '於共用週報區填寫本週進度與下週重點', 'routine', '每週', 'team', '技術group 1', '第1組', dt_now_iso_minute(42), '', 1, 'u_wang'],
            ['t04', '技術group 2 第1組設備校驗紀錄', '確認技術group 2 第1組測試機台標籤與校驗日期', 'once', '單次', 'team', '技術group 2', '第1組', dt_now_iso_minute(96), '', 1, 'u_chang'],
            ['t05', '部門設備盤點表', '核對配發筆電與資產編號', 'routine', '每季', 'dept', 'all', 'all', dt_now_iso_minute(168), '', 0, 'u_admin'],
        ];
        foreach ($seedTasks as $t) {
            $insTask->execute([...$t, $now]);
        }

        $insSub = $pdo->prepare(
            'INSERT INTO submissions (task_id, user_id, status, note, reject_reason, submitted_at, reviewed_by, reviewed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $seedSubs = [
            ['t01', 'u_admin', 'confirmed', '已於系統確認', '', $now, null, $now],
            ['t01', 'u_wang', 'confirmed', '第一組工時已核對', '', $now, null, $now],
            ['t01', 'u_chen', 'confirmed', '已完成核對', '', $now, null, $now],
            ['t01', 'u_wu', 'confirmed', 'OK', '', $now, null, $now],
            ['t02', 'u_admin', 'confirmed', '測驗 100 分', '', $now, null, $now],
            ['t02', 'u_wang', 'confirmed', '完成編號 #A8821', '', $now, null, $now],
            ['t03', 'u_chen', 'confirmed', '已上傳至週報夾', '', $now, null, $now],
            ['t05', 'u_admin', 'confirmed', '', '', $now, null, $now],
            ['t05', 'u_wang', 'confirmed', '', '', $now, null, $now],
            ['t05', 'u_chen', 'confirmed', '', '', $now, null, $now],
            ['t05', 'u_chang', 'confirmed', '', '', $now, null, $now],
            ['t05', 'u_lee', 'confirmed', '', '', $now, null, $now],
            ['t05', 'u_wu', 'confirmed', '', '', $now, null, $now],
        ];
        foreach ($seedSubs as $s) {
            $insSub->execute($s);
        }

        $insNotif = $pdo->prepare(
            'INSERT INTO notifications (id, user_id, type, title, body, task_id, is_read, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?)'
        );
        $insNotif->execute([
            dt_new_id('n'),
            'u_lee',
            'chase',
            '主管催繳提醒：年底資訊安全宣導測驗',
            '此項單次作業已超過截止時間，請盡速完成並於系統點選「回報已繳交」。',
            't02',
            $now,
        ]);

        $insNotice = $pdo->prepare(
            'INSERT INTO announcements (id, title, content, category, pinned, link_url, author, date, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $today = dt_today_date_str();
        $insNotice->execute(['a01', '技術部作業平台啟用說明', '即日起請使用個人帳號登入，系統將自動追蹤個人待辦作業，並在到期前自動跳出通知提醒。', '重要', 1, 'https://portal.example.local/guide', '部門行政窗口', $today, $now]);
        $insNotice->execute(['a02', '部門週會簡報格式更新', '自本週起統一使用新版週報公版，請各組於每週五前完成回報。', '例行', 0, '', '部門主管', $today, $now]);

        $insLink = $pdo->prepare('INSERT INTO links (id, title, subtitle, type, url, created_at) VALUES (?, ?, ?, ?, ?, ?)');
        $insLink->execute(['l01', '部門共用檔案入口', '共用檔案伺服器（點此複製路徑）', 'folder', '\\\\fileserver\\技術部\\共用資料夾', $now]);
        $insLink->execute(['l02', '週報簡報公版', '最新部門公版範本（點此複製路徑）', 'ppt', '\\\\fileserver\\技術部\\公版\\週報簡報公版.pptx', $now]);
        $insLink->execute(['l03', '資安宣導教材與 SOP', '部門知識庫文件（點此複製路徑）', 'pdf', '\\\\fileserver\\技術部\\SOP\\資安宣導教材.pdf', $now]);
        $insLink->execute(['l04', '差勤與表單系統', '網頁系統（點擊直接開啟）', 'web', 'https://portal.example.local/hr', $now]);

        $insView = $pdo->prepare(
            'INSERT INTO item_views (item_type, item_id, user_id, first_viewed_at, last_viewed_at, view_count)
             VALUES (?, ?, ?, ?, ?, ?)'
        );
        $seedViews = [
            ['task', 't01', 'u_admin', $now, $now, 2],
            ['task', 't01', 'u_wang', $now, $now, 1],
            ['task', 't01', 'u_chen', $now, $now, 1],
            ['task', 't01', 'u_wu', $now, $now, 1],
            ['task', 't02', 'u_admin', $now, $now, 2],
            ['task', 't02', 'u_wang', $now, $now, 1],
            ['task', 't02', 'u_chang', $now, $now, 2],
            ['announcement', 'a01', 'u_admin', $now, $now, 1],
            ['announcement', 'a01', 'u_wang', $now, $now, 1],
            ['announcement', 'a01', 'u_wu', $now, $now, 1],
        ];
        foreach ($seedViews as $v) {
            $insView->execute($v);
        }

        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

function dt_get_portal_settings(PDO $pdo): array
{
    $kCol = dt_quote_key_col($pdo);
    $rows = $pdo->query("SELECT {$kCol} AS k, value FROM settings")->fetchAll(PDO::FETCH_ASSOC);
    $obj = array_merge(dt_default_site_text(), ['version' => DT_APP_VERSION]);
    foreach ($rows as $r) {
        $obj[(string) $r['k']] = (string) $r['value'];
    }
    return $obj;
}

function dt_sanitize_user_public(?array $row): ?array
{
    if (!$row) {
        return null;
    }
    return [
        'id' => (string) $row['id'],
        'username' => (string) $row['username'],
        'displayName' => (string) $row['display_name'],
        'groupName' => (string) $row['group_name'],
        'teamName' => (string) ($row['team_name'] ?? ''),
        'email' => (string) ($row['email'] ?? ''),
        'role' => (string) $row['role'],
        'permissionLevel' => (int) ($row['permission_level'] ?? 1),
        'active' => (bool) ((int) ($row['active'] ?? 1)),
        'notifyPopup' => (bool) ((int) ($row['notify_popup'] ?? 1)),
        'notifyDesktop' => (bool) ((int) ($row['notify_desktop'] ?? 1)),
        'remindDays' => (int) ($row['remind_days'] ?? 3),
        'createdAt' => (string) ($row['created_at'] ?? ''),
    ];
}
