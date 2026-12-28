# 技術部線上作業追蹤系統（`dt-portal-online` v1.6.0）

專為**公司內網獨立部署**設計的線上作業追蹤與個人化通知系統，**不使用任何外網帳號（無 Google／Firebase／外部 OAuth 依賴）、零第三方 npm 套件、零外部 CDN**；同時支援**直接雙擊 `index.html` 離線開啟**與部署至 **GitHub Pages** 提供線上即時操作體驗。

## 核心功能

1. **內網自有帳號登入與權限控管（RBAC）**
   - 員工以內網帳號／工號與密碼登入，分三種角色：`admin`（系統管理員）、`leader`（團隊主管）、`member`（一般同仁）；內建**技術部 6 Group × 30 組、共 120 人完整名單**。
   - 密碼採 Node.js 原生 `scrypt` + 隨機鹽雜湊、`timingSafeEqual` 比對；Session Token 採 SHA-256 雜湊存於 SQLite 並以 `HttpOnly` + `SameSite=Lax` Cookie 傳遞；所有寫入 API 皆驗證 `X-CSRF-Token` 與登入速率限制（15 分鐘內連續失敗 10 次鎖定）。
2. **個人化作業追蹤（My Tasks）與項目點閱瀏覽紀錄**
   - 登入後首頁立即呈現個人專屬待辦（自動過濾全體、所屬 Group 與組別作業）、個人達成率進度條、已逾期／急件統計與退回原因提示。
   - 自動記錄每位同仁針對每項作業、公告、常用連結的首次／最近瀏覽時間與次數；管理員可隨時編輯已發布內容並自動註記編輯時間。
3. **個人化通知中心 ＋ 自動跳出提醒交作業**
   - 登入後及運作期間（每 5 分鐘輪詢）自動掃描個人已逾期、即將到期（可自訂提前 1–14 天）或被退回的作業，**自動彈出提醒視窗**（可選「立即回報」、「30 分鐘後再提醒」或「今日不再自動跳出」）。
   - 預設啟用瀏覽器原生 **Web Notification API** 桌面通知（無需外網推播伺服器）。
   - 主管與管理員可在總覽頁一鍵「發送催繳通知」，即時推送至未交同仁的個人通知鈴鐺。
4. **三模式無縫運作**
   - **直接雙擊 `index.html` 離線單機模式**：免裝 Node.js、免開終端機，解壓後直接點兩下根目錄 `index.html`（或 `public/index.html`）即可使用。
   - **公司內網伺服器模式**：偵測到 `/api/health` 後自動連接自架 Node.js 22 + SQLite 後端，多人跨電腦即時同步。
   - **GitHub Pages 線上體驗模式**：直接開啟 GitHub Pages 靜態網址時，自動切換為本機模擬體驗模式。

---

## 快速啟動（本地端／公司內網）

### 方式 A：直接雙擊 `index.html`（免裝 Node.js，個人單機立即體驗）

下載解壓縮後，直接雙擊資料夾內的 **`index.html`** 即可用瀏覽器開啟操作（資料存於該台電腦瀏覽器）。

### 方式 B：一鍵雙擊啟動內網伺服器（多人真正同步＋SQLite 資料庫）

安裝 Node.js 22 以上版本後：
- **Windows**：直接雙擊 **`啟動本地伺服器.bat`**（會自動檢查 Node.js 版本、啟動本地伺服器並自動開啟瀏覽器）
- **macOS / Linux**：執行 **`./start-local.sh`**

### 方式 B：終端機啟動（免 `npm install`、完全離線可跑）

```bash
cp .env.example .env
# 編輯 .env 設定 HOST=0.0.0.0 與 ADMIN_INIT_PASSWORD
node server/index.mjs
```

### 方式 B：使用 Docker Compose 一鍵部署

```bash
cp .env.example .env
docker compose up -d --build
```

啟動後，內網同仁瀏覽 `http://<內網主機IP>:3000` 即可登入使用；SQLite 資料庫自動持久化於 `./data/portal.sqlite`。

### 首次啟動預設範例帳號（上線前務必修改密碼）

| 角色 | 帳號 | 初始密碼 |
| :--- | :--- | :--- |
| 系統管理員 | `makoto` | 依 `ADMIN_INIT_PASSWORD`（預設 `Admin@2026`） |
| 團隊主管（第一組） | `wang` | `Member@2026` |
| 一般同仁（第二組） | `lee` | `Member@2026` |

> 登入後可點右上角「提醒與密碼」自行修改密碼；管理員可於「審核與管理 → 內網帳號與權限管理」建立或停用員工帳號。

---

## 自動化測試與資安驗證

```bash
npm test
```

## GitHub Pages 自動部署

專案已內建 [deploy-pages.yml](./.github/workflows/deploy-pages.yml)，推送至 GitHub `main` 分支後會自動執行測試並將 `public/` 部署至 GitHub Pages（於 Repo Settings → Pages 將 Source 設為 **GitHub Actions** 即可啟用）。
