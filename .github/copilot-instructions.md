# GitHub Copilot Instructions

Please read and follow [`AGENTS.md`](../AGENTS.md) at the repository root as the single source of truth for this project.

Key invariants:
- Respond and write UI copy in Taiwanese Traditional Chinese (`zh-Hant`).
- Zero external npm dependencies, zero external CDNs, zero external OAuth/cloud accounts (100% intranet-ready Node.js 22+ `node:sqlite`).
- Keep all 3 runtime modes working identically: Node.js server (`server/`), GitHub Pages demo (`public/api.js`), and direct `file://` double-click `index.html`.
- Never use ES module `import`/`export`, `var`, or inline `style=` / `on*=` in `public/*.js` (strict CSP + `file://` compatibility).
- Always run `npm test` after making changes.
