# 技術部作業平台 — 純 XAMPP 上架教學說明（免裝 Node.js、與同事網站零衝突）

> **適用打包檔**：**`dt-portal-xampp-php-v2.5.0.zip`**  
> **適用環境**：已安裝 **XAMPP**（PHP 8.1+ / Apache）的 Windows 筆電或內網主機  
> **支援資料庫（三選一自由切換）**：
> - **方案 A：XAMPP 內建 MySQL / MariaDB**（最簡單，**零額外設定**，直接用 phpMyAdmin 管理）
> - **方案 B：PostgreSQL（pgAdmin4）**（跟同事統一在 pgAdmin4 管理與備份）
> - **方案 C：SQLite 單檔資料庫**（免建資料庫、免帳密，資料自動存在 `data/portal.sqlite`）

---

## 一、為什麼這個版本完全不會跟同事網站衝突？

1. **獨立子資料夾**：整個網站放在 `C:\xampp\htdocs\dt-portal\`，**不動同事任何檔案、不動 `httpd.conf`、不動 `httpd-vhosts.conf`**。
2. **專屬 API 相對路徑**：前端自動呼叫 `./api/`（位於 `/dt-portal/api/`），**絕不跟同事網站的 `/api/` 撞名**。
3. **免裝 Node.js、免開黑色視窗**：完全由您原本就在跑的 XAMPP Apache + PHP 執行，只要 XAMPP 是開著的，網站就永遠在線。
4. **獨立資料庫**：在 phpMyAdmin 或 pgAdmin4 建一個專屬空資料庫 **`dt_portal`**，跟同事的資料庫 100% 隔離。

---

## 二、4 步驟完成上架（約 3 分鐘）

### 步驟 1：解壓縮放到 XAMPP 網頁目錄
1. 下載最新版 **`dt-portal-xampp-php-v2.5.0.zip`**。
2. 解壓縮後會得到一個 **`dt-portal`** 資料夾，請將它整個複製到：
   ```text
   C:\xampp\htdocs\dt-portal
   ```
3. 確認路徑正確（打開 `C:\xampp\htdocs\dt-portal` 應該直接看得到 `index.html`、`api\`、`data\` 等檔案，**不要多包一層 `dt-portal\dt-portal`**）。

---

### 步驟 2：建立空資料庫（依您習慣二選一，或選方案 C 免建庫）

#### 方案 A：使用 XAMPP 內建 MySQL（最省事，免改 `php.ini`）
1. 打開 **XAMPP Control Panel**，確認 **Apache** 與 **MySQL** 皆為綠色啟動狀態。
2. 點擊 MySQL 旁邊的 **Admin**（打開 phpMyAdmin）。
3. 左側點 **「新增（New）」** → 資料庫名稱輸入 **`dt_portal`** → 編碼選 **`utf8mb4_unicode_ci`** → 按 **「建立」**。

#### 方案 B：使用 PostgreSQL（pgAdmin4，與同事統一管理）
1. **在 pgAdmin4 建專屬帳號與空資料庫**（與同事資料庫完全隔離）：
   - 左側 **`Login/Group Roles`** 按右鍵 → **Create → Login/Group Role...**
     - Name 填 **`dt_portal_user`**、Definition 設定密碼、Privileges 只開 **Can login? = Yes**（不開 Superuser）→ Save。
   - 左側 **`Databases`** 按右鍵 → **Create → Database...**
     - Database 填 **`dt_portal`**、Owner 選 **`dt_portal_user`**（或 `postgres`）→ Save。
2. **在 XAMPP 啟用 PHP 的 PostgreSQL 擴充套件（只需做一次）**：
   - 在 **XAMPP Control Panel** 點 Apache 旁邊的 **Config → `PHP (php.ini)`**。
   - 按 `Ctrl + F` 搜尋 `pdo_pgsql`，將以下兩行最前面的分號 **`;`** 刪掉後存檔：
     ```ini
     extension=pdo_pgsql
     extension=pgsql
     ```
   - 趁同事較少操作的時段，將 XAMPP 的 **Apache** 按 **Stop → Start** 重新啟動一次即生效。

#### 方案 C：使用 SQLite 單檔資料庫（免建資料庫、免帳號密碼）
- 不用開 phpMyAdmin 或 pgAdmin4，直接跳到步驟 3 將 `db_driver` 設為 `'sqlite'` 即可（若 XAMPP 的 `php.ini` 尚未開啟 `extension=pdo_sqlite`，同樣取消該行分號即可）。

---

### 步驟 3：設定資料庫連線檔 `api\config.php`
1. 進入 **`C:\xampp\htdocs\dt-portal\api\`**。
2. 將 **`config.example.php`** 複製一份並改名為 **`config.php`**。
3. 用記事本打開 **`config.php`**，依您在步驟 2 選的方案填入對應設定：

#### 若選方案 A（XAMPP 內建 MySQL）：
```php
return [
    'db_driver' => 'mysql',
    'db_host' => '127.0.0.1',
    'db_port' => 3306,
    'db_name' => 'dt_portal',
    'db_user' => 'root',
    'db_pass' => '',          // 若您有幫 XAMPP MySQL 設密碼請填在這裡
    'admin_init_password' => 'ChangeMe@2026!',
    'cookie_secure' => false,
    'session_days' => 7,
    'timezone' => 'Asia/Taipei',
];
```

#### 若選方案 B（PostgreSQL / pgAdmin4）：
```php
return [
    'db_driver' => 'pgsql',
    'db_host' => '127.0.0.1',
    'db_port' => 5432,
    'db_name' => 'dt_portal',
    'db_user' => 'dt_portal_user', // 或 postgres
    'db_pass' => '您的PostgreSQL密碼',
    'admin_init_password' => 'ChangeMe@2026!',
    'cookie_secure' => false,
    'session_days' => 7,
    'timezone' => 'Asia/Taipei',
];
```

#### 若選方案 C（SQLite 單檔）：
```php
return [
    'db_driver' => 'sqlite',
    'sqlite_path' => __DIR__ . '/../data/portal.sqlite',
    'admin_init_password' => 'ChangeMe@2026!',
    'cookie_secure' => false,
    'session_days' => 7,
    'timezone' => 'Asia/Taipei',
];
```

---

### 步驟 4：打開瀏覽器驗證並發給同事！
1. 打開 CMD 輸入 `ipconfig` 查出這台筆電的內網 **IPv4 位址**（例如 `192.168.10.25`）。
2. 在瀏覽器輸入：
   ```text
   http://192.168.10.25/dt-portal/
   ```
   *(若 XAMPP 已啟用 SSL 443 埠，同事也可用 `https://192.168.10.25/dt-portal/`，還能直接啟用 Windows 右下角系統通知！)*
3. **驗證成功標準**：
   - 使用管理員帳號 **`makoto`** 與您在 `config.php` 設定的 `admin_init_password` 登入。
   - 確認頁面**左下角顯示 `技術部 · v2.5.0 · 技術部內部使用`**（**沒有**「展示模式」字樣）！
   - 回到 phpMyAdmin 或 pgAdmin4 重新整理 `dt_portal`，即可看到系統自動建好的所有資料表（`users`、`tasks`、`submissions`、`announcements`、`links`、`notifications`、`item_views`、`sessions`、`settings`、`login_attempts`）。

---

## 三、首次上線建議操作

1. **更改最高權限密碼**：登入 `makoto` 後點左下角 **「設定」** 修改密碼。
2. **匯入真實部門人員（Excel）**：
   - 點左側 **「部門組織圖」** → 右上角 **「匯入 Excel」** → 先點 **「下載 Excel 範本 (.xlsx)」**。
   - 依範本填寫真實部門人員後上傳即可批次匯入；範例成員可點擊卡片 → **「刪除此人員」** 移除。
3. **設定四級網頁權限**：
   - `權限 1`：僅瀏覽與回報個人作業
   - `權限 2`：可新增作業／公告／連結與催繳直屬人員
   - `權限 3`：可管理部門組織圖與編輯刪除已發布內容
   - `權限 4`：最高權限（可點擊左下角「編輯文字」即時修改全站介面文字）

---

## 四、資料備份與常見問題排解（FAQ）

### 日常備份
- **PostgreSQL（pgAdmin4）**：對 `dt_portal` 按右鍵 → **Backup...** 匯出 `.backup` 檔。
- **MySQL（phpMyAdmin）**：點 `dt_portal` → 上方 **「匯出」** 下載 `.sql` 檔。
- **SQLite**：直接複製 `C:\xampp\htdocs\dt-portal\data\portal.sqlite`。

### 常見問題排查

| 問題現象 | 原因與解決方法 |
| :--- | :--- |
| **登入後左下角仍出現「展示模式」** | 代表後端 API 連線發生錯誤（例如資料庫帳密錯或尚未啟用 `pdo_pgsql`）。請直接用瀏覽器打開 `http://127.0.0.1/dt-portal/api/index.php?route=/api/health`，畫面會直接顯示明確的中文錯誤訊息（例如 `尚未啟用 pdo_pgsql` 或帳密錯誤）。 |
| **選 PostgreSQL 時提示找不到 `pdo_pgsql`** | 請確認已在 `C:\xampp\php\php.ini` 取消 `extension=pdo_pgsql` 與 `extension=pgsql` 前面的 `;`，並且**重新啟動 XAMPP Apache**。若仍找不到，請確認 `C:\xampp\php\ext\php_pdo_pgsql.dll` 存在，或在 `httpd.conf` 加入 `LoadFile "C:/xampp/php/libpq.dll"`。 |
| **自己開 `localhost` 可以，同事用 IP 連不到** | 1. 確認同事連同台筆電原本的網站是否正常（若原本就連得到，代表 80 埠防火牆已開）。<br>2. 若防火牆未開，以系統管理員開 PowerShell 執行：`New-NetFirewallRule -DisplayName "XAMPP Apache" -Direction Inbound -Protocol TCP -LocalPort 80,443 -Action Allow`。 |
| **想升級新版網站時** | 保留原本的 **`api\config.php`**（與 SQLite 的 `data\`），其餘檔案直接覆蓋更新即可，資料庫資料完全保留。 |
