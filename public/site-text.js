/**
 * 全站可自訂顯示文字定義表 (public/site-text.js)
 *
 * 【這支檔案在做什麼】
 * - 集中定義網站上所有允許管理員自訂的顯示文字（共 22 項，分 4 大類），
 *   包含預設值（defaultValue）、表單標籤（label）、分類（group）、字數上限（max）與是否必填（required）。
 * - 採經典 IIFE 掛載於 globalThis.DTPortalSiteText，供前端（file:// 與網頁）及後端（server/db.mjs）共同讀取。
 *
 * 【如何新增一個新的可自訂文字欄位】（只需 2 步，後端與表單都會自動生效！）
 * 1. 在下方 SCHEMA 陣列新增一筆物件，例如：
 *    { key: 'myNewBanner', group: '主要區塊標題與說明', label: '公告副標', defaultValue: '預設文字', max: 80 }
 * 2. 在 public/index.html 對應的文字標籤上加上屬性 data-site-text="myNewBanner"。
 *    → 完成後：後台表單、JSON 匯出／匯入、畫面點擊編輯模式、以及後端 PATCH /api/settings 白名單驗證都會自動支援！
 */

(() => {
  'use strict';

  const SCHEMA = [
    // 基本資訊與頁首／頁尾
    { key: 'deptName', group: '基本資訊與頁首／頁尾', label: '網站／部門主標題', defaultValue: '技術部', max: 60, required: true },
    { key: 'subtitle', group: '基本資訊與頁首／頁尾', label: '側欄副標題', defaultValue: '作業追蹤平台', max: 120 },
    { key: 'brandMark', group: '基本資訊與頁首／頁尾', label: '品牌徽章文字', defaultValue: '技術', max: 24 },
    { key: 'footerNote', group: '基本資訊與頁首／頁尾', label: '頁尾說明文字', defaultValue: '技術部內部使用', max: 100 },
    { key: 'updatedBy', group: '基本資訊與頁首／頁尾', label: '維護窗口名稱', defaultValue: '技術部行政窗口', max: 60 },

    // 分頁名稱
    { key: 'tabMy', group: '分頁頁籤名稱', label: '分頁 1（個人待辦）', defaultValue: '我的作業', max: 24, required: true },
    { key: 'tabTeam', group: '分頁頁籤名稱', label: '分頁 2（團隊進度）', defaultValue: '團隊進度', max: 24, required: true },
    { key: 'tabNotices', group: '分頁頁籤名稱', label: '分頁 3（公告與連結）', defaultValue: '公告與連結', max: 24, required: true },
    { key: 'tabOrg', group: '分頁頁籤名稱', label: '分頁 4（部門組織圖）', defaultValue: '部門組織圖', max: 24, required: true },
    { key: 'tabManage', group: '分頁頁籤名稱', label: '分頁 5（審核與管理）', defaultValue: '審核與管理', max: 24, required: true },

    // 各區塊標題與說明
    { key: 'mySectionTitle', group: '主要區塊標題與說明', label: '個人待辦區塊標題', defaultValue: '我的作業', max: 40 },
    { key: 'mySectionSub', group: '主要區塊標題與說明', label: '個人待辦區塊說明', defaultValue: '點擊「檢視詳情」詳閱滿 10 秒後即可回報繳交', max: 120 },
    { key: 'teamSectionTitle', group: '主要區塊標題與說明', label: '團隊進度區塊標題', defaultValue: '團隊進度', max: 40 },
    { key: 'teamSectionSub', group: '主要區塊標題與說明', label: '團隊進度區塊說明', defaultValue: '檢視進行中的作業完成比例，點擊項目可查看名單與發送催繳', max: 120 },
    { key: 'noticesSectionTitle', group: '主要區塊標題與說明', label: '公告欄區塊標題', defaultValue: '部門公告', max: 40 },
    { key: 'linksSectionTitle', group: '主要區塊標題與說明', label: '常用連結區塊標題', defaultValue: '常用連結', max: 40 },
    { key: 'manageQueueTitle', group: '主要區塊標題與說明', label: '待審核佇列標題', defaultValue: '待審核回報', max: 40 },
    { key: 'manageViewsTitle', group: '主要區塊標題與說明', label: '瀏覽紀錄總覽標題', defaultValue: '項目瀏覽紀錄', max: 60 },

    // 登入頁與彈窗文案（平常隱藏的文字）
    { key: 'loginTitle', group: '登入頁與彈窗提示（隱藏畫面）', label: '登入頁主標題', defaultValue: '技術部作業平台', max: 60 },
    { key: 'loginSub', group: '登入頁與彈窗提示（隱藏畫面）', label: '登入頁說明文字', defaultValue: '作業追蹤・部門公告・組織管理', max: 120 },
    { key: 'autoReminderTitle', group: '登入頁與彈窗提示（隱藏畫面）', label: '作業提醒彈窗標題', defaultValue: '作業繳交提醒', max: 40 },
    { key: 'readGatePrefix', group: '登入頁與彈窗提示（隱藏畫面）', label: '詳閱 10 秒門檻提示語', defaultValue: '請停留詳閱作業說明滿 10 秒後即可回報繳交', max: 120 },
  ];

  const DEFAULT_TEXT = {};
  const SCHEMA_MAP = {};
  for (const field of SCHEMA) {
    DEFAULT_TEXT[field.key] = field.defaultValue;
    SCHEMA_MAP[field.key] = field;
  }

  globalThis.DTPortalSiteText = {
    SCHEMA,
    SCHEMA_MAP,
    DEFAULT_TEXT,
  };
})();
