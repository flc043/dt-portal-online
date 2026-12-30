/**
 * 零依賴 Excel (.xlsx) 與 CSV 匯入／範本產生模組 (public/excel-import.js)
 *
 * 【這支檔案在做什麼】
 * - 支援純瀏覽器端解析 Microsoft Excel (.xlsx) 與 CSV (.csv) 成員名單（不依賴任何外網 CDN 或第三方套件）。
 * - 透過瀏覽器內建 DecompressionStream('deflate-raw') 與 DOMParser 解開 .xlsx（ZIP + OOXML）並讀取第一張工作表。
 * - 提供「下載 Excel 範本 (.xlsx)」功能，產生標準 OOXML .xlsx 檔，於 Microsoft Excel 開啟不亂碼。
 */

(() => {
  'use strict';

  // ---- CRC32（產生標準 .xlsx ZIP 範本使用） ----
  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[i] = c >>> 0;
  }
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function xmlEsc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function colIndexToLetters(idx) {
    let n = idx + 1;
    let out = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  }

  function colLettersToIndex(letters) {
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
      idx = idx * 26 + (letters.charCodeAt(i) - 64);
    }
    return idx - 1;
  }

  /** 將多個 UTF-8 檔案封裝為無壓縮 ZIP（method 0），供產生標準 .xlsx 範本 */
  function buildStoreZip(entries) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const dataBytes = encoder.encode(entry.content);
      const crc = crc32(dataBytes);

      const local = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
      lv.setUint16(8, 0, true); // Store
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, dataBytes.length, true);
      lv.setUint32(22, dataBytes.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      localParts.push(local, dataBytes);

      const central = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, dataBytes.length, true);
      cv.setUint32(24, dataBytes.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      central.set(nameBytes, 46);

      centralParts.push(central);
      offset += local.length + dataBytes.length;
    }

    const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + centralSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of [...localParts, ...centralParts, eocd]) {
      out.set(p, pos);
      pos += p.length;
    }
    return out;
  }

  /** 產生標準 .xlsx 成員匯入範本位元組陣列 */
  function buildTemplateXlsxBytes() {
    const rows = [
      ['帳號', '姓名', 'Group', '組別', '職位', '網頁權限', '初始密碼', 'Email'],
      ['g7_gl', '周明哲', '技術group 7', '', 'Group Leader', '2', 'Member@2026', 'g7_gl@tech.local'],
      ['g7_t1_01', '林雅婷', '技術group 7', '第1組', 'Team Leader', '2', 'Member@2026', 'g7_t1_01@tech.local'],
      ['g7_t1_02', '張家豪', '技術group 7', '第1組', '一般成員', '1', 'Member@2026', 'g7_t1_02@tech.local'],
    ];

    const sheetRowsXml = rows
      .map((row, rIdx) => {
        const rNum = rIdx + 1;
        const cells = row
          .map((val, cIdx) => {
            const ref = `${colIndexToLetters(cIdx)}${rNum}`;
            return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(val)}</t></is></c>`;
          })
          .join('');
        return `<row r="${rNum}">${cells}</row>`;
      })
      .join('');

    const entries = [
      {
        name: '[Content_Types].xml',
        content:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '</Types>',
      },
      {
        name: '_rels/.rels',
        content:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>',
      },
      {
        name: 'xl/workbook.xml',
        content:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<sheets><sheet name="部門成員名單" sheetId="1" r:id="rId1"/></sheets>' +
          '</workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '</Relationships>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          `<sheetData>${sheetRowsXml}</sheetData>` +
          '</worksheet>',
      },
    ];

    return buildStoreZip(entries);
  }

  function downloadExcelTemplate() {
    const bytes = buildTemplateXlsxBytes();
    const blob = new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '技術部人員匯入範本.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---- 解壓與解析 .xlsx（ZIP + OOXML） ----
  async function inflateRawBytes(compressed) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('目前瀏覽器不支援直接解析 .xlsx，請先另存為 UTF-8 CSV 檔案後再匯入');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(compressed);
    writer.close();
    const chunks = [];
    const reader = ds.readable.getReader();
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) {
      out.set(c, pos);
      pos += c.length;
    }
    return out;
  }

  async function extractZipEntries(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    // 尋找 End of Central Directory (0x06054b50)
    let eocdOffset = -1;
    const minOffset = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minOffset; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset < 0) throw new Error('無法讀取 .xlsx 檔案結構（非有效的 ZIP/Excel 檔案）');

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    let cdOffset = view.getUint32(eocdOffset + 16, true);
    const decoder = new TextDecoder('utf-8');
    const files = new Map();

    for (let i = 0; i < totalEntries; i++) {
      if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
      const method = view.getUint16(cdOffset + 10, true);
      const compSize = view.getUint32(cdOffset + 20, true);
      const nameLen = view.getUint16(cdOffset + 28, true);
      const extraLen = view.getUint16(cdOffset + 30, true);
      const commentLen = view.getUint16(cdOffset + 32, true);
      const localHeaderOffset = view.getUint32(cdOffset + 42, true);
      const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
      cdOffset += 46 + nameLen + extraLen + commentLen;

      if (!name.endsWith('.xml') && !name.endsWith('.rels')) continue;
      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

      let contentBytes;
      if (method === 0) contentBytes = rawSlice;
      else if (method === 8) contentBytes = await inflateRawBytes(rawSlice);
      else continue;

      files.set(name.replace(/^\/+/, ''), decoder.decode(contentBytes));
    }
    return files;
  }

  async function parseXlsxBuffer(arrayBuffer) {
    const files = await extractZipEntries(arrayBuffer);
    const parser = new DOMParser();

    // 1. 讀取共享字串表 xl/sharedStrings.xml（若存在）
    const sharedStrings = [];
    if (files.has('xl/sharedStrings.xml')) {
      const ssDoc = parser.parseFromString(files.get('xl/sharedStrings.xml'), 'application/xml');
      const siNodes = ssDoc.getElementsByTagName('si');
      for (let i = 0; i < siNodes.length; i++) {
        const tNodes = siNodes[i].getElementsByTagName('t');
        let text = '';
        for (let k = 0; k < tNodes.length; k++) text += tNodes[k].textContent || '';
        sharedStrings.push(text);
      }
    }

    // 2. 找到第一張工作表 XML
    let sheetPath = 'xl/worksheets/sheet1.xml';
    if (!files.has(sheetPath)) {
      for (const k of files.keys()) {
        if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(k)) {
          sheetPath = k;
          break;
        }
      }
    }
    if (!files.has(sheetPath)) {
      throw new Error('Excel 檔案中找不到任何工作表資料');
    }

    const sheetDoc = parser.parseFromString(files.get(sheetPath), 'application/xml');
    const rowNodes = sheetDoc.getElementsByTagName('row');
    const rows = [];

    for (let r = 0; r < rowNodes.length; r++) {
      const cellNodes = rowNodes[r].getElementsByTagName('c');
      const rowArr = [];
      for (let c = 0; c < cellNodes.length; c++) {
        const cell = cellNodes[c];
        const ref = cell.getAttribute('r') || '';
        const colMatch = /^([A-Z]+)/i.exec(ref);
        const colIdx = colMatch ? colLettersToIndex(colMatch[1].toUpperCase()) : c;
        const type = cell.getAttribute('t') || '';

        let val = '';
        if (type === 's') {
          const vNode = cell.getElementsByTagName('v')[0];
          const idx = Number.parseInt(vNode?.textContent || '', 10);
          val = Number.isFinite(idx) ? (sharedStrings[idx] ?? '') : '';
        } else if (type === 'inlineStr') {
          const tNodes = cell.getElementsByTagName('t');
          for (let k = 0; k < tNodes.length; k++) val += tNodes[k].textContent || '';
        } else {
          const vNode = cell.getElementsByTagName('v')[0];
          val = vNode?.textContent || '';
        }
        while (rowArr.length <= colIdx) rowArr.push('');
        rowArr[colIdx] = String(val).trim();
      }
      if (rowArr.some((v) => v !== '')) rows.push(rowArr);
    }
    return rows;
  }

  // ---- 解析 CSV / TSV（支援 UTF-8 BOM 與台灣 Excel 常見 Big5） ----
  function parseCsvText(text) {
    const cleaned = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let cur = '';
    let inQuotes = false;

    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (inQuotes) {
        if (ch === '"') {
          if (cleaned[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',' || ch === '\t') {
        row.push(cur.trim());
        cur = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && cleaned[i + 1] === '\n') i++;
        row.push(cur.trim());
        cur = '';
        if (row.some((v) => v !== '')) rows.push(row);
        row = [];
      } else {
        cur += ch;
      }
    }
    if (cur !== '' || row.length > 0) {
      row.push(cur.trim());
      if (row.some((v) => v !== '')) rows.push(row);
    }
    return rows;
  }

  async function parseSpreadsheetFile(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    const lowerName = String(file.name || '').toLowerCase();

    if (isZip || lowerName.endsWith('.xlsx')) {
      return await parseXlsxBuffer(buf);
    }
    if (lowerName.endsWith('.xls')) {
      throw new Error('不支援舊版 .xls（97-2003）格式，請於 Excel 另存為 .xlsx 或 CSV（UTF-8）後再匯入');
    }

    let text = new TextDecoder('utf-8').decode(bytes);
    if (text.includes('\uFFFD')) {
      try {
        text = new TextDecoder('big5').decode(bytes);
      } catch {
        // fallback to UTF-8 decoded text
      }
    }
    return parseCsvText(text);
  }

  // ---- 欄位對應與資料正規化 ----
  function mapRoleValue(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return 'member';
    if (s === 'dept_head' || s.includes('部門長') || s.includes('部長')) return 'dept_head';
    if (s === 'group_leader' || s.includes('group leader') || s.includes('群組') || s === 'gl') return 'group_leader';
    if (s === 'leader' || s.includes('team leader') || s.includes('組長') || s.includes('組主管') || s === 'tl') return 'leader';
    return 'member';
  }

  function mapPermValue(raw, role) {
    const s = String(raw || '').trim();
    if (!s) return role === 'member' ? 1 : 2;
    const m = /^([1-4])/.exec(s);
    if (m) return Number(m[1]);
    if (s.includes('最高')) return 4;
    if (s.includes('管理')) return 3;
    if (s.includes('新增')) return 2;
    return 1;
  }

  function normalizeImportedRows(matrix) {
    if (!Array.isArray(matrix) || matrix.length < 2) {
      throw new Error('檔案中沒有可匯入的資料列（至少需包含 1 列標題與 1 列成員資料）');
    }

    const headers = matrix[0].map((h) => String(h || '').trim().toLowerCase());
    const findCol = (keywords) => headers.findIndex((h) => keywords.some((k) => h === k || h.includes(k)));

    const idxUsername = findCol(['帳號', '登入帳號', 'username', 'account', '工號']);
    const idxName = findCol(['姓名', '名稱', 'displayname', 'display_name', 'name']);
    const idxGroup = findCol(['group', '群組', 'groupname', 'group_name', '部門群組']);
    const idxTeam = findCol(['組別', 'team', 'teamname', 'team_name', '小組']);
    const idxRole = findCol(['職位', '組織職位', '角色', 'role', 'title']);
    const idxPerm = findCol(['網頁權限', '權限', 'permission', 'permissionlevel', 'level']);
    const idxPwd = findCol(['初始密碼', '密碼', 'password', 'pwd']);
    const idxEmail = findCol(['email', '信箱', 'mail']);

    if (idxUsername < 0 || idxName < 0) {
      throw new Error('標題列必須包含「帳號」與「姓名」欄位（建議先下載 Excel 範本參考欄位格式）');
    }

    const parsed = [];
    for (let i = 1; i < matrix.length; i++) {
      const r = matrix[i];
      if (!r || r.every((v) => !String(v || '').trim())) continue;
      const username = String(r[idxUsername] || '').trim().toLowerCase();
      const displayName = String(r[idxName] || '').trim();
      const role = idxRole >= 0 ? mapRoleValue(r[idxRole]) : 'member';
      const permissionLevel = idxPerm >= 0 ? mapPermValue(r[idxPerm], role) : (role === 'member' ? 1 : 2);
      const groupName = idxGroup >= 0 ? String(r[idxGroup] || '').trim() : (role === 'dept_head' ? '技術部' : '技術group 1');
      const teamName = idxTeam >= 0 ? String(r[idxTeam] || '').trim() : '';
      const password = idxPwd >= 0 ? String(r[idxPwd] || '').trim() : '';
      const email = idxEmail >= 0 ? String(r[idxEmail] || '').trim() : '';

      const issues = [];
      if (!/^[a-z0-9._-]{2,40}$/.test(username)) issues.push('帳號格式錯誤（需 2–40 碼英數字或 . _ -）');
      if (!displayName) issues.push('缺少姓名');
      if (password && password.length < 8) issues.push('密碼不足 8 碼');

      parsed.push({
        rowNum: i + 1,
        username,
        displayName,
        groupName: groupName || (role === 'dept_head' ? '技術部' : '未分組'),
        teamName: role === 'dept_head' || role === 'group_leader' ? '' : teamName,
        role,
        permissionLevel,
        password,
        email,
        issues,
      });
    }

    if (parsed.length === 0) {
      throw new Error('檔案中沒有有效的成員資料列');
    }
    return parsed;
  }

  globalThis.DTPortalExcel = {
    parseSpreadsheetFile,
    normalizeImportedRows,
    downloadExcelTemplate,
    buildTemplateXlsxBytes,
  };
})();
