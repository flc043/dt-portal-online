/**
 * 全站可自訂顯示文字定義表 (public/site-text.js)
 * - 供前端（經典腳本 / file:// 相容）與 Node.js 後端（node:vm）共同讀取
 * - 定義每項可編輯文字的預設值、欄位說明、分類與字數上限
 */

(() => {
  'use strict';

  const SCHEMA = [
    // 基本資訊與頁首／頁尾
    { key: 'deptName', group: '基本資訊與頁首／頁尾', label: '網站／部門主標題', defaultValue: '技術部', max: 60, required: true },
    { key: 'subtitle', group: '基本資訊與頁首／頁尾', label: '頁首副標題', defaultValue: '技術部 6 Group・30 組｜個人化作業追蹤・自動提醒・公司內網入口', max: 120 },
    { key: 'brandMark', group: '基本資訊與頁首／頁尾', label: '左上角徽章文字', defaultValue: 'INTRANET', max: 24 },
    { key: 'footerNote', group: '基本資訊與頁首／頁尾', label: '頁尾右側說明文字', defaultValue: '100% 內網獨立認證・零外網帳號依賴', max: 100 },
    { key: 'updatedBy', group: '基本資訊與頁首／頁尾', label: '維護窗口名稱', defaultValue: '技術部行政窗口', max: 60 },

    // 分頁名稱
    { key: 'tabMy', group: '分頁頁籤名稱', label: '分頁 1（個人待辦）', defaultValue: '我的作業追蹤', max: 24, required: true },
    { key: 'tabTeam', group: '分頁頁籤名稱', label: '分頁 2（團隊總覽）', defaultValue: '部門／團隊總覽', max: 24, required: true },
    { key: 'tabNotices', group: '分頁頁籤名稱', label: '分頁 3（公告）', defaultValue: '部門公告', max: 24, required: true },
    { key: 'tabLinks', group: '分頁頁籤名稱', label: '分頁 4（連結）', defaultValue: '常用連結', max: 24, required: true },
    { key: 'tabManage', group: '分頁頁籤名稱', label: '分頁 5（主管後台）', defaultValue: '審核與管理', max: 24, required: true },

    // 各區塊標題與說明
    { key: 'mySectionTitle', group: '主要區塊標題與說明', label: '個人待辦區塊標題', defaultValue: '我的個人作業清單', max: 40 },
    { key: 'mySectionSub', group: '主要區塊標題與說明', label: '個人待辦區塊說明', defaultValue: '點選「檢視詳情並回報」詳閱滿 10 秒後即可回報繳交；系統會自動追蹤並通知主管', max: 120 },
    { key: 'teamSectionTitle', group: '主要區塊標題與說明', label: '團隊總覽區塊標題', defaultValue: '部門／團隊作業追蹤總覽', max: 40 },
    { key: 'teamSectionSub', group: '主要區塊標題與說明', label: '團隊總覽區塊說明', defaultValue: '檢視各組繳交進度與未交名單；主管與管理員可直接發送系統催繳通知', max: 120 },
    { key: 'noticesSectionTitle', group: '主要區塊標題與說明', label: '公告欄區塊標題', defaultValue: '部門公告欄', max: 40 },
    { key: 'linksSectionTitle', group: '主要區塊標題與說明', label: '常用連結區塊標題', defaultValue: '常用檔案與表單連結', max: 40 },
    { key: 'manageQueueTitle', group: '主要區塊標題與說明', label: '待審核佇列標題', defaultValue: '待審核回報佇列', max: 40 },
    { key: 'manageViewsTitle', group: '主要區塊標題與說明', label: '瀏覽紀錄總覽標題', defaultValue: '各清單瀏覽紀錄總覽（誰有看過／誰沒看過）', max: 60 },

    // 登入頁與彈窗文案（平常隱藏的文字）
    { key: 'loginTitle', group: '登入頁與彈窗提示（隱藏畫面）', label: '登入頁主標題', defaultValue: '技術部 線上作業追蹤', max: 60 },
    { key: 'loginSub', group: '登入頁與彈窗提示（隱藏畫面）', label: '登入頁說明文字', defaultValue: '公司內網獨立認證系統（無需外網帳號）', max: 120 },
    { key: 'autoReminderTitle', group: '登入頁與彈窗提示（隱藏畫面）', label: '作業提醒彈窗標題', defaultValue: '個人作業繳交提醒', max: 40 },
    { key: 'readGatePrefix', group: '登入頁與彈窗提示（隱藏畫面）', label: '詳閱 10 秒門檻提示語', defaultValue: '為確保已確實閱讀作業說明，請停留檢視滿 10 秒後即可回報繳交', max: 120 },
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
