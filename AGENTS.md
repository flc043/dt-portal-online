# AGENTS.md — `dt-portal-online` AI 專案導覽與開發規範

> **給所有 AI 開發助理（Antigravity、Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot 等）**：
> 本文件是 `dt-portal-online` 資料夾的**單一真相來源（Single Source of Truth）**。在修改任何程式碼、重構或新增功能前，請先完整閱讀本文件並遵守下列架構與資安鐵律。

---

## 1. 專案目標與定位

- **專案名稱**：`dt-portal-online`（技術部線上作業追蹤與個人化通知系統）
- **使用語系**：使用者介面、提示文字、註解與回覆請一律使用**台灣正體中文（`zh-Hant`）**與台灣慣用詞彙。
- **核心情境**：專為**公司內網獨立部署**打造的部門作業追蹤、點閱紀錄與自動催繳通知系統。
- **最高原則**：
  1. **零外網帳號依賴**：不使用 Google / Firebase / 外部 OAuth / 外部 CDN。
  2. **零第三方 npm 套件**：後端完全使用 Node.js 22+ 內建模組（`node:http`、`node:sqlite`、`node:crypto`、`node:vm`、`node:fs`、`node:test`），離線內網無須 `npm install` 即可直接啟動。
  3. **三模式功能一致（不可破壞任一模式）**：
     - **內網伺服器模式**：執行 `node server/index.mjs`（或雙擊 `啟動本地伺服器.bat` / `./start-local.sh` / Docker），多人共用 `./data/portal.sqlite`。
     - **GitHub Pages 線上體驗模式**：部署於 `https://flc043.github.io/dt-portal-online/`；當 `/api/health` 不存在時自動切換為 `localStorage` 模擬模式。
     - **直接雙擊 `index.html` 離線單機模式（`file://`）**：免安裝 Node.js、免開終端機，解壓後點兩下根目錄 `index.html`（導向 `public/index.html`）即可操作。

---

## 2. 目錄與檔案結構地圖

```text
dt-portal-online/
├── AGENTS.md                   # 本文件：跨 AI 通用專案說明與開發鐵律（單一真相來源）
├── CLAUDE.md                   # Claude Code 入口導引（指向 AGENTS.md）
├── GEMINI.md                   # Gemini CLI / Code Assist 入口導引（指向 AGENTS.md）
├── README.md                   # 人類閱讀用啟動指南與功能總覽
├── 公司內網筆電架站指南.md       # 筆電於公司內網架設伺服器給同事連線的完整教學（含防火牆、IP、備份與 FAQ）
├── CHANGELOG.md                # Keep a Changelog + SemVer 版本異動紀錄
├── package.json                # 專案中繼資料與腳本（零 dependencies）
├── index.html                  # 根目錄快速入口頁（自動導向 public/index.html，供 file:// 雙擊用）
├── 啟動本地伺服器.bat            # Windows 一鍵啟動內網伺服器腳本
├── start-local.sh              # macOS / Linux 一鍵啟動內網伺服器腳本
├── Dockerfile / docker-compose.yml / .env.example  # 內網容器化部署設定
├── .github/
│   ├── copilot-instructions.md # GitHub Copilot 入口導引（指向 AGENTS.md）
│   └── workflows/deploy-pages.yml  # 自動測試並部署 public/ 至 GitHub Pages
├── server/                     # Node.js 22+ 零依賴後端（ESM .mjs）
│   ├── index.mjs               # HTTP 伺服器入口、安全標頭（嚴格 CSP）、靜態檔案防路徑穿越、API 派發
│   ├── db.mjs                  # node:sqlite Schema、自動補欄遷移、初始 120 人種子資料與設定存取
│   ├── auth.mjs                # scrypt 密碼雜湊、SHA-256 Session、HttpOnly Cookie、CSRF 與登入速率限制
│   └── routes.mjs              # REST API 路由、RBAC 權限控管、層級可見過濾與輸入驗證
├── public/                     # 純靜態前端（經典 defer IIFE 腳本，嚴禁 ESM import/export）
│   ├── index.html              # 主應用程式與所有原生 <dialog> 彈窗（含嚴格 CSP meta）
│   ├── styles.css              # Design Tokens 與全站響應式樣式（桌機＋手機雙適配）
│   ├── roster.js               # 【前後端共用】技術部 6 Group × 30 組、共 120 人名單（IIFE → globalThis.DTPortalRoster）
│   ├── site-text.js            # 【前後端共用】全站 22 項可自訂顯示文字定義表（IIFE → globalThis.DTPortalSiteText）
│   ├── api.js                  # 雙模式 API 客戶端（server fetch + demo/file:// 完整本機模擬）
│   ├── app.js                  # 前端狀態管理、畫面渲染、10 秒詳閱門檻、通知提醒與文字編輯器
│   └── favicon.svg             # 網站圖示
└── tests/
    └── server.test.mjs         # node:test 自動化整合測試與資安檢查（目前 20 項測試）
```

> **關鍵共用架構**：`public/roster.js` 與 `public/site-text.js` 寫成經典 IIFE 掛載於 `globalThis`，前端瀏覽器以 `<script defer>` 直接載入（相容 `file://`），後端 [`server/db.mjs`](server/db.mjs) 則透過 `node:vm` 沙盒直接讀取同一份檔案，確保前後端資料結構永不漂移。

---

## 3. 核心業務規則（修改前務必確認）

1. **組織編制（`public/roster.js`）**
   - 部門名稱預設為「**技術部**」，採四層架構：**部門長（`dept_head`）→ Group Leader（`group_leader`）→ Team Leader（`leader`）→ Member（`member`）**。
   - 預設共有 **6 個 Group**（`技術group 1` ～ `技術group 6`，各含 1 位 `group_leader`：`g1_gl` ～ `g6_gl`），每個 Group 各有 **5 個組**（`第1組` ～ `第5組`，共 30 組，每組 3～5 人），加上 1 名部門長 `lin_dh`（`林志明`），全體合計 **120 人**；網頁管理員（預設為 `技術group 1 / 第1組` 的 `makoto`，`permissionLevel: 3`）本身就在組織圖內，不獨立於圖外。
   - 預設體驗帳號：`makoto`（`Admin@2026`，第1組 Member・權限 3 可管理網頁）、`lin_dh`（`Member@2026`，部門長・權限 2 可新增內容）、`wang`（`Member@2026`，`技術group 1 / 第1組` Team Leader・權限 2）、`lee`（`Member@2026`，`技術group 2 / 第1組` Member・權限 1 僅瀏覽）。

2. **職位與 3 級網頁權限分離（RBAC）、防球員兼裁判與個人關聯可見隔離**
   - **`permissionLevel = 1`（只能瀏覽）**：僅可檢視與自己有關的作業、公告與常用連結，並回報個人繳交。
   - **`permissionLevel = 2`（可以新增內容，不能管理網頁）**：可新增作業（依職位決定可派發範圍）、發布公告／連結，以及審核與催繳直屬底下人員（嚴禁自行審核自己，403）；不可修改組織圖、他人權限或網站設定。
   - **`permissionLevel = 3`（可以新增內容，也可以管理網頁）**：完整管理權限，可調整組織圖、設定任一成員的 3 級權限、編輯／刪除已發布內容與自訂網站顯示文字（系統強制至少保留 1 位啟用中權限 3 成員）。
   - 強制規則（後端 `canUserViewTask` / `isSubordinateOf` 與前端 Demo `canDemoUserViewTask` / `isDemoSubordinateOf` 必須一致）：**每個人只看得到跟自己有關的作業（自己派發或適用對象包含自己），且只能對直屬底下人員審核與催繳**。

3. **詳閱 10 秒門檻、詳情專屬連結與通知自動消除**
   - 同仁點擊作業、公告、常用連結皆會寫入 `item_views`（首次瀏覽時間、最近瀏覽時間、累計次數）。
   - 作業連結統一**只能在作業詳情視窗（`#taskDetailDialog`）內開啟**；開啟後啟動倒數計時（`MIN_VIEW_SECONDS = 10`），停留詳閱滿 **10 秒** 才解鎖「回報我已繳交」。
   - 常用檔案與表單連結：資料夾／檔案類型（`folder/ppt/xls/doc/pdf`）點擊僅複製路徑／連結至剪貼簿（支援 `\\server\share` 與 `Z:\...`），網頁類型（`web`）直接開啟分頁。
   - 個人通知自動消除：作業回報繳交或主管核准後，系統自動消除對應的待辦／催繳／退回提醒通知，主管審核完亦自動消除該筆待審核通知。

4. **管理員自訂網站顯示文字（合併版）**
   - 由 `public/site-text.js` 定義 22 個可自訂欄位（分 4 大類，含登入頁與提醒彈窗等隱藏畫面）。
   - **方式 1（後台表單）**：管理員於「審核與管理 → 網站顯示文字設定」可一次編輯全站文字，支援 JSON 匯出／匯入與一鍵恢復全部預設。
   - **方式 2（畫面點擊即改）**：管理員點頁首「編輯文字」進入 `body.text-edit-mode` 後，頁面 `[data-site-text]` 元素顯示虛線框，點擊即可在 `#quickTextEditDialog` 即時編輯並儲存。
   - 未登入時的 `GET /api/auth/session` 會回傳公開 `settings`，讓登入頁即時反映自訂標題與說明。

---

## 4. 不可違反的技術與資安鐵律

1. **禁止在 `public/*.js` 使用 ES Modules（`import` / `export`）**：瀏覽器在 `file://` 協定下會因 CORS 阻擋 `type="module"`，導致直接雙擊 `index.html` 失效。請一律使用經典 IIFE + `<script defer>`。
2. **嚴格 CSP（零內嵌腳本與樣式）**：
   - `Content-Security-Policy` 強制 `default-src 'none'; script-src 'self'; style-src 'self'`。
   - **嚴禁**在 HTML 或 JS 字串中出現 `style="..."`、`onclick="..."` 等 inline handler，亦**嚴禁**使用舊式 `var`（`tests/server.test.mjs` 會自動掃描並失敗）。
3. **防 XSS 與安全連結**：
   - 所有動態插入 HTML 的文字必須透過 `esc()` 跳脫；所有外部或作業連結必須經過 `sanitizeUrl()`（僅允許 `http:`、`https:`、`mailto:`、`/`、`#`，封鎖 `javascript:`、`data:` 等危險協議）。
4. **認證與寫入保護**：
   - 密碼必須使用 `scrypt` + 隨機鹽雜湊並以 `timingSafeEqual` 驗證，API 絕對不可回傳密碼雜湊。
   - 所有 `POST` / `PATCH` / `DELETE` API 必須通過 Session 驗證、RBAC 權限檢查與 `X-CSRF-Token` 驗證。
5. **前後端雙模式同步維護**：
   - 凡修改資料模型或 API 行為，**必須同步更新** `server/db.mjs`、`server/routes.mjs`（內網模式）與 `public/api.js`（GitHub Pages / `file://` 模式），並維持 SQLite 既有資料庫的自動補欄遷移相容性。

---

## 5. 開發、測試與發佈檢查清單

### 常用指令

```bash
# 啟動本地內網伺服器（預設 http://127.0.0.1:3000）
npm start

# 執行完整伺服器與資安自動化測試（Node.js 22+ 原生測試器）
npm test

# 檢查所有前端與後端腳本語法
for f in public/roster.js public/site-text.js public/api.js public/app.js server/*.mjs; do node --check "$f"; done
```

### 交付前必檢項目

1. `npm test` 全部通過（不得跳過或放寬資安斷言）。
2. 所有 `public/*.js` 通過 `node --check` 且不含 `import`/`export`、`var`、inline `style=`。
3. 確認 `file://` 直接開啟 `index.html` 可正常登入與操作（不依賴 `/api/health`）。
4. 遵循 **Conventional Commits**（`feat:`、`fix:`、`docs:`、`chore:`）與 **SemVer** 版本號，功能異動須同步更新 `package.json`、`CHANGELOG.md` 與 `README.md`。
5. 若需打包交付離線版 ZIP，請用 `git archive --format=zip --prefix=dt-portal-online/ HEAD -o ../dt-portal-online-vX.Y.Z.zip`（避免打包 `.git/` 或 `./data/portal.sqlite`）。
