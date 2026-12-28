# CLAUDE.md

請優先完整閱讀並嚴格遵守同目錄下的 [`AGENTS.md`](./AGENTS.md)，該檔為本專案對所有 AI 助理的唯一真相來源。

## 快速摘要
- **專案定位**：`dt-portal-online` — 技術部線上作業追蹤與個人化通知系統（台灣正體中文、零第三方 npm 套件、零外網帳號依賴）。
- **三模式相容**：任何功能修改都必須同時支援 **Node.js 22+ SQLite 內網伺服器**、**GitHub Pages 線上體驗模式** 與 **直接雙擊 `index.html`（`file://`）**。
- **硬性規範**：`public/*.js` 禁用 ESM `import/export`、`var` 與 inline `style=` / `on*=`（嚴格 CSP）；修改 API 須同步更新 `server/` 與 `public/api.js`。
- **驗證指令**：修改完成後務必執行 `npm test` 確認全數測試與資安檢查通過。
