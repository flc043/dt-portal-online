<?php
declare(strict_types=1);

/**
 * 技術部作業平台 — 純 XAMPP (PHP) 資料庫與系統設定範例
 *
 * 【使用方式】
 * 1. 將本檔案複製一份並改名為 config.php（放在同一個 api/ 資料夾內）。
 * 2. 選擇一種資料庫引擎（'mysql'、'pgsql' 或 'sqlite'），填入對應帳號密碼即可。
 *    - 'mysql' ：XAMPP 內建 MySQL / MariaDB（免改 php.ini，phpMyAdmin 建空資料庫 dt_portal 即可用）
 *    - 'pgsql' ：PostgreSQL（pgAdmin4 建空資料庫 dt_portal，並於 php.ini 開啟 extension=pdo_pgsql）
 *    - 'sqlite'：單檔資料庫（免設定帳密，資料自動存在 ../data/portal.sqlite）
 */

if (basename(__FILE__) === basename($_SERVER['SCRIPT_FILENAME'] ?? '')) {
    http_response_code(403);
    exit('Forbidden');
}

return [
    // 資料庫引擎：'mysql' | 'pgsql' | 'sqlite'
    'db_driver' => 'mysql',

    // MySQL / PostgreSQL 連線設定（db_driver 為 'sqlite' 時可略過）
    'db_host' => '127.0.0.1',
    'db_port' => 3306,       // MySQL 預設 3306；PostgreSQL 預設 5432
    'db_name' => 'dt_portal',
    'db_user' => 'root',     // XAMPP MySQL 預設 root（密碼留空）；PostgreSQL 建議填 dt_portal_user 或 postgres
    'db_pass' => '',

    // SQLite 檔案路徑（僅 db_driver === 'sqlite' 時使用）
    'sqlite_path' => __DIR__ . '/../data/portal.sqlite',

    // 首次建立全新資料庫時，最高權限帳號（makoto）的初始密碼（強烈建議上線前修改）
    'admin_init_password' => 'Admin@2026',

    // 若公司內網全程強制走 HTTPS（Apache SSL），可改為 true
    'cookie_secure' => false,

    // 登入工作階段有效天數
    'session_days' => 7,

    // 時區（台灣標準時間）
    'timezone' => 'Asia/Taipei',
];
