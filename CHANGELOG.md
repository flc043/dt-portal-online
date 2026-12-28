# Changelog

All notable changes to `dt-portal-online` will be documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/) and [Semantic Versioning](https://semver.org/lang/zh-TW/).

## [1.6.0] - 2026-12-28
### Added
- **支援直接雙擊 `index.html` 離線啟動（免安裝 Node.js、免開終端機）**：
  - 將前端 `roster.js`、`api.js`、`app.js` 全面轉為嚴格 CSP 相容的經典延遲腳本（`defer`，無 `file://` CORS 阻擋），並新增根目錄 `index.html` 快速入口頁，下載解壓後直接點兩下 `index.html` 即可立即體驗完整功能（含 120 人技術部名單、點閱紀錄與管理員編輯）。
  - 內建 `file://` 偵測與記憶體儲存備援，且 Node.js 內網伺服器模式（`啟動本地伺服器.bat` / `npm start`）與 GitHub Pages 線上版仍共用同一份 `public/roster.js`。

## [1.5.2] - 2026-12-28
### Added
- 新增本地端一鍵啟動腳本：`啟動本地伺服器.bat`（Windows 雙擊即用）與 `start-local.sh`（macOS／Linux），自動檢查 Node.js 22+ 環境、啟動本地 SQLite 伺服器並自動開啟瀏覽器，並更新 `README.md` 啟動說明。

## [1.5.1] - 2026-12-25
### Changed
- 依實際部門規模調整「技術部」總人數為 **120 人**（6 個 Group × 5 個組 = 30 組，每組 3～5 人不等，各 Group 19～21 人，合計 119 名技術同仁＋1 名系統管理員 = 120 人）。

## [1.5.0] - 2026-12-25
### Added
- **技術部完整組織名單（6 個 Group・30 個組・317 人）**：
  - 新增前後端共用名單模組 `public/roster.js`，建立「**技術部**」完整架構：`技術group 1` ～ `技術group 6`，每個 Group 底下各有 `第1組` ～ `第5組`（共 30 個組），每組編制 6～15 人不等（各組首位為團隊主管 `leader`，其餘為一般同仁 `member`，共 316 名技術部同仁＋1 名系統管理員 = 317 筆帳號）。
  - 後端 SQLite `users` 新增 `team_name`、`tasks` 新增 `target_team` 欄位（含既有資料庫自動補欄遷移），支援精準指派至「全體技術部」、「特定 Group」或「特定 Group 的特定組別」。
  - 管理後台新增「**技術部組織編制總覽卡片**」（可點擊任一 Group 或組別標籤立即篩選名單）與 Group／組別／關鍵字三合一篩選列；「部門／團隊總覽」與「瀏覽紀錄明細視窗」同步支援依 Group／組別快速篩選與大量名單效能保護。

## [1.4.0] - 2026-12-25
### Added
- **管理員編輯已發布內容與編輯時間註記**：
  - 後端 SQLite `tasks`、`announcements`、`links` 資料表新增 `updated_at` 與 `updated_by` 欄位（內建既有資料庫自動補欄遷移機制），並新增／強化 `PATCH /api/tasks/:id`、`PATCH /api/announcements/:id`、`PATCH /api/links/:id`（僅限 `admin` 權限＋CSRF 驗證＋連結協議白名單檢查）。
  - 管理員於「審核與管理 → 各清單瀏覽紀錄總覽」、「部門／團隊總覽」、「部門公告」與「常用連結」皆可直接點擊「編輯」修改已發布的作業、公告與連結。
  - 編輯儲存後，所有對應卡片、表格與詳情視窗皆會即時註記「`已編輯於 YYYY-MM-DD HH:mm（編輯者）`」，讓全體同仁清楚辨識內容最新修訂時間。

## [1.3.0] - 2026-12-25
### Added
- **全站項目級「誰點閱瀏覽過」追蹤紀錄**：
  - 後端 SQLite 新增 `item_views` 資料表與 `POST /api/views` API（伺服器端強制以登入 Session 身分寫入、搭配 `X-CSRF-Token`、類型白名單與目標存在性檢查），自動紀錄每位同仁針對每項「作業」、「部門公告」與「常用連結」的**首次瀏覽時間、最近瀏覽時間與累計點閱次數**；刪除項目時同步清理對應瀏覽紀錄。
  - **我的作業追蹤**：點擊作業標題或「檢視詳情」即可開啟作業詳情並自動留下瀏覽紀錄，卡片即時顯示「已瀏覽 N 次」或「尚未檢視」。
  - **部門公告與常用連結**：公告新增「點擊閱讀並記錄」展開全文與「已讀／未讀」標記；常用連結點擊即紀錄點閱次數，並顯示全組已瀏覽人數。
  - **誰看過明細視窗（View Audit Modal）**：團隊總覽、公告、連結與主管後台皆可一鍵查看「已點擊瀏覽名單（含時間與次數）」與「尚未瀏覽名單」，並支援「一鍵複製未瀏覽名單」。
  - **主管管理後台「各清單瀏覽紀錄總覽」**：提供依類型篩選（全部／作業／公告／常用連結）的覆蓋率進度表，方便主管快速掌握哪些項目還有人沒看過。

## [1.2.0] - 2026-12-25
### Changed
- **行動端排版全面精修（P0 / P1）**：
  - 壓縮 680px 以下頂部工具列高度（隱藏副標、精簡體驗條為單行、僅將分頁列設為黏性固定），讓手機第一屏即清晰看見待辦作業。
  - 隱藏分頁列粗厚原生水平捲軸並加上右側淡出漸層提示。
  - 手機版個人作業卡片改為縱向堆疊與全寬行動按鈕，消除文字擠壓斷字；「部門／團隊總覽」表格於窄螢幕自動轉為標籤化卡片視圖，完整呈現截止時間、進度與催繳按鈕。
- **無障礙與觸控目標升級（P1 / P2）**：
  - 全面放大按鈕與篩選控制項高度（桌機 `.btn-xs` ≥ 28px、`.btn-sm`/`.seg-btn` ≥ 32px；手機 ≥ 36–40px），符合 WCAG 2.2 觸控目標標準。
  - 補齊 `role="tablist"` 鍵盤 `ArrowLeft` / `ArrowRight` / `Home` / `End` 切換與 `@media (prefers-reduced-motion: reduce)` 動效降級支援。
  - 統一登入頁三顆體驗角色按鈕視覺權重與高度。
- **強健度與 Design Tokens 收斂（P2 / P3）**：
  - 新增 `withBusyButton` 防連點與「處理中…」狀態回饋，涵蓋登入、回報、審核、催繳與發布操作。
  - 將 [styles.css](./public/styles.css) 所有寫死色碼收斂為 `:root` 語意變數。

## [1.1.0] - 2026-12-23
### Changed
- 全體既有與新建帳號預設啟用**瀏覽器桌面通知**（`notifyDesktop: true` / SQLite `notify_desktop DEFAULT 1`）。
- 登入互動時自動請求瀏覽器通知授權；若尚未授權，於「我的作業追蹤」頂部顯示一鍵授權橫幅，並於「提醒與密碼」新增權限狀態顯示與「發送測試桌面通知」按鈕。

## [1.0.0] - 2026-12-23
### Added
- 建立獨立內網線上版專案 `dt-portal-online`（Node.js 22 內建 `node:sqlite` + 原生 HTTP 伺服器，零第三方相依套件、零外網帳號依賴）。
- 內網自有帳號登入系統（`scrypt` 加鹽密碼雜湊、`timingSafeEqual`、`HttpOnly` + `SameSite=Lax` Session Cookie、`X-CSRF-Token` 驗證、登入速率限制與 RBAC 三層權限 `admin`/`leader`/`member`）。
- 個人化作業追蹤首頁（我的待辦清單、個人達成率進度條、一鍵繳交回報與備註、退回原因提醒）。
- 個人通知中心與自動跳出作業提醒視窗（支援登入自動跳窗、30 分鐘延後、今日不再跳出、自訂提前提醒天數與瀏覽器 Web Notification API 桌面通知）。
- 主管審核佇列（核准／退回附原因）、作業指派與一鍵系統催繳通知、公告／連結管理與管理員帳號管理。
- 雙模式前端（公司內網自動連線 SQLite 後端 API；GitHub Pages 靜態託管自動切換線上體驗模式）。
- 附 `Dockerfile`（非 root 使用者）、`docker-compose.yml`、`.github/workflows/deploy-pages.yml` 與 `node:test` 自動化資安／API 測試套件。

### Security
- 全站嚴格 CSP（`default-src 'none'; script-src 'self'; style-src 'self'`，無 `'unsafe-inline'`）、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`。
- 100% 參數化 SQL 查詢防範 SQL 注入、連結 URL 協議白名單阻擋 `javascript:`/`data:`/`//`、防路徑遍歷靜態檔案服務、密碼最小長度驗證與管理員防鎖死保護。
