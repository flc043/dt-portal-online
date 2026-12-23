# Changelog

All notable changes to `dt-portal-online` will be documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/) and [Semantic Versioning](https://semver.org/lang/zh-TW/).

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
