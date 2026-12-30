<?php
declare(strict_types=1);

if (basename(__FILE__) === basename($_SERVER['SCRIPT_FILENAME'] ?? '')) {
    http_response_code(403);
    exit('Forbidden');
}

const DT_SESSION_COOKIE_NAME = 'dt_sid';
const DT_MAX_LOGIN_FAILURES = 10;
const DT_LOGIN_LOCK_SECONDS = 900; // 15 分鐘

function dt_hash_password(string $password): string
{
    return password_hash($password, PASSWORD_DEFAULT);
}

function dt_verify_password(string $password, string $hash): bool
{
    return password_verify($password, $hash);
}

function dt_validate_password_strength(string $password): ?string
{
    if (strlen($password) < 8) {
        return '密碼長度至少需要 8 個字元';
    }
    if (strlen($password) > 128) {
        return '密碼長度不可超過 128 個字元';
    }
    if (!preg_match('/[A-Za-z]/', $password) || !preg_match('/[0-9]/', $password)) {
        return '密碼須同時包含英文字母與數字';
    }
    return null;
}

function dt_hash_session_token(string $rawToken): string
{
    return hash('sha256', $rawToken);
}

function dt_generate_session_tokens(): array
{
    $rawToken = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    $csrfToken = rtrim(strtr(base64_encode(random_bytes(24)), '+/', '-_'), '=');
    return [
        'rawToken' => $rawToken,
        'tokenHash' => dt_hash_session_token($rawToken),
        'csrfToken' => $csrfToken,
    ];
}

function dt_set_session_cookie(string $rawToken, int $maxAgeSec, bool $secure): void
{
    setcookie(DT_SESSION_COOKIE_NAME, $rawToken, [
        'expires' => time() + $maxAgeSec,
        'path' => '/',
        'httponly' => true,
        'secure' => $secure,
        'samesite' => 'Lax',
    ]);
}

function dt_clear_session_cookie(bool $secure): void
{
    setcookie(DT_SESSION_COOKIE_NAME, '', [
        'expires' => time() - 3600,
        'path' => '/',
        'httponly' => true,
        'secure' => $secure,
        'samesite' => 'Lax',
    ]);
}

function dt_client_ip(): string
{
    return (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown');
}

function dt_rate_limit_is_blocked(PDO $pdo, string $key): bool
{
    $now = time();
    $stmt = $pdo->prepare('SELECT fail_count, blocked_until FROM login_attempts WHERE rl_key = ?');
    $stmt->execute([$key]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$row) {
        return false;
    }
    if ((int) $row['blocked_until'] > $now) {
        return true;
    }
    return false;
}

function dt_rate_limit_record_failure(PDO $pdo, string $key): void
{
    $now = time();
    $stmt = $pdo->prepare('SELECT fail_count, first_fail_at, blocked_until FROM login_attempts WHERE rl_key = ?');
    $stmt->execute([$key]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);

    if (!$row || ($now - (int) $row['first_fail_at']) > DT_LOGIN_LOCK_SECONDS) {
        $count = 1;
        $first = $now;
        $blocked = 0;
    } else {
        $count = (int) $row['fail_count'] + 1;
        $first = (int) $row['first_fail_at'];
        $blocked = $count >= DT_MAX_LOGIN_FAILURES ? ($now + DT_LOGIN_LOCK_SECONDS) : 0;
    }

    dt_upsert_login_attempt($pdo, $key, $count, $first, $blocked);
}

function dt_rate_limit_reset(PDO $pdo, string $key): void
{
    $stmt = $pdo->prepare('DELETE FROM login_attempts WHERE rl_key = ?');
    $stmt->execute([$key]);
}
