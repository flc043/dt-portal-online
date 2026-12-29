# 技術部作業平台（`dt-portal-online` v2.0.0）

專為部門獨立部署打造的**日系簡約風格**作業追蹤與個人化通知系統，**零第三方 npm 套件、零外部 CDN**；同時支援**直接雙擊 `index.html` 離線開啟**、自架 Node.js 22 + SQLite 伺服器與線上展示模式。

## 核心功能

1. **四層部門組織圖與獨立 3 級網頁權限（職位與權限分離）**
   - 組織職位單純對應實務編制：`dept_head`（部門長）→ `group_leader`（Group Leader）→ `leader`（Team Leader）→ `member`（一般同仁），預設內建 **技術部 6 Group × 30 組、共 120 人完整名單**。
   - **網頁管理員即組織內人員（不獨立於圖外、不與部門長綁定）**：具備權限 3 的成員點擊組織圖上任一人，即可獨立開關／切換其網頁權限——**`1. 只能瀏覽`**、**`2. 可以新增內容，不能管理網頁`**、**`3. 可以新增內容，也可以管理網頁`**，並可隨時點擊 `＋ 新增 Group / Team / Member` 彈性擴充編制。
   - 嚴格個人關聯與直屬控管：每個人只會看到與自己有關的作業；團隊主管不可自行審核自己的作業（防球員兼裁判），且催繳通知僅能發送給自己直屬底下尚未完成的人員。
   - 密碼採 Node.js 原生 `scrypt` + 隨機鹽雜湊、`timingSafeEqual` 比對；Session Token 採 SHA-256 雜湊存於 SQLite 並以 `HttpOnly` + `SameSite=Lax` Cookie 傳遞；所有寫入 API 皆驗證 `X-CSRF-Token` 與登入速率限制（15 分鐘內連續失敗 10 次鎖定）。
2. **個人化作業追蹤、詳閱 10 秒門檻與項目點閱紀錄**
   - 登入後首頁立即呈現個人專屬待辦、個人達成率進度條與已逾期／急件統計；作業連結統一僅於「作業詳情」視窗內開啟，並須停留詳閱滿 10 秒才解鎖「回報我已繳交」。
   - 常用檔案與表單連結依類型智慧處理：資料夾與檔案類（`folder/ppt/xls/doc/pdf`）點擊僅複製路徑／連結，網頁類（`web`）直接另開分頁，並完整記錄點閱人數。
   - 管理員可隨時編輯或刪除已發布的公告、作業與連結，並自動註記編輯時間。
3. **個人化通知中心（完成自動消除）＋ 自動跳出提醒交作業**
   - 登入後及運作期間（每 5 分鐘輪詢）自動掃描個人已逾期、即將到期（可自訂提前 1–14 天）或被退回的作業，**自動彈出提醒視窗**並可直接點進作業詳情檢視說明；作業回報完成或審核後，相關待辦與催繳通知會**自動消除**。
   - 預設啟用瀏覽器原生 **Web Notification API** 桌面通知（無需外網推播伺服器）。
   - 主管與管理員可在總覽頁一鍵對直屬未交同仁「發送催繳通知」。
4. **管理員自訂網站顯示文字（後台表單 ＋ 畫面點擊即改合併版）**
   - 管理員可透過「審核與管理 → 網站顯示文字設定」集中編輯全站 22 項文字（含登入頁與提醒彈窗），支援 JSON 匯出／匯入與一鍵恢復預設；亦可點擊頁首「編輯文字」按鈕，直接在頁面上點擊任一標題或說明即時修改。
5. **三模式無縫運作**
   - **直接雙擊 `index.html` 離線單機模式**：免裝 Node.js、免開終端機，解壓後直接點兩下根目錄 `index.html`（或 `public/index.html`）即可使用。
   - **公司內網伺服器模式**：偵測到 `/api/health` 後自動連接自架 Node.js 22 + SQLite 後端，多人跨電腦即時同步。
   - **GitHub Pages 線上體驗模式**：直接開啟 GitHub Pages 靜態網址時，自動切換為本機模擬體驗模式。

---

## 快速啟動（本地端／公司內網）

> 📘 **想直接用自己的筆電架給公司內網同事連線？** 請看完整圖文步驟教學：**[`公司內網筆電架站指南.md`](./公司內網筆電架站指南.md)**（含 `HOST=0.0.0.0` 設定、Windows 防火牆放行、查內網 IP、備份與常見問題排解）。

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

---

## AI 協作與專案導覽文件

本資料夾已內建跨 AI 工具通用導覽文件，讓任何 AI 開發助理開啟本目錄時都能自動掌握專案目的、目錄結構、三模式運作規則與資安規範：

- **[`AGENTS.md`](./AGENTS.md)**：跨 AI 通用完整專案手冊（Antigravity、Codex、Cursor 等皆會自動讀取，單一真相來源）。
- **[`CLAUDE.md`](./CLAUDE.md)**：Claude Code 自動讀取入口（指向 `AGENTS.md`）。
- **[`GEMINI.md`](./GEMINI.md)**：Gemini CLI / Code Assist 自動讀取入口（指向 `AGENTS.md`）。
- **[`.github/copilot-instructions.md`](./.github/copilot-instructions.md)**：GitHub Copilot 自動讀取入口（指向 `AGENTS.md`）。

