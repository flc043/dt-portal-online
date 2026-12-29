/**
 * 技術部完整組織架構與人員名單產生器 (public/roster.js)
 *
 * 【這支檔案在做什麼】
 * - 定義「技術部」的 6 個 Group（技術group 1 ～ 6）、每個 Group 底下 5 個組（第1組 ～ 第5組，共 30 組），
 *   合計 119 名技術同仁＋1 名系統管理員 = 120 筆初始帳號。
 * - 採經典 IIFE 掛載於 globalThis.DTPortalRoster，同時讓瀏覽器（含直接雙擊 index.html 的 file:// 模式）
 *   與 Node.js 後端（server/db.mjs 透過 node:vm）共用同一份名單，避免前後端不同步。
 *
 * 【如何修改】
 * 1. 修改部門／Group／組別名稱或人數：直接調整下方 DEPT_NAME、TECH_GROUPS、TEAMS_PER_GROUP、TEAM_SIZES。
 *    （注意：TEAM_SIZES 每個陣列長度必須等於 TEAMS_PER_GROUP.length）
 * 2. 改為公司真實名單：可將 PINNED_SLOTS 擴充，或改寫 generateTechDeptRoster() 直接回傳真實員工陣列。
 * 3. 生效方式：
 *    - 內網伺服器模式：此名單僅在「全新空資料庫首次啟動」時寫入；若已有 data/portal.sqlite，請用管理員後台新增／停用帳號，或刪除舊 DB 重新初始化。
 *    - GitHub Pages / 離線模式：點畫面上方「重置體驗資料」即可載入新名單。
 * 4. 修改禁忌：嚴禁在此檔使用 import / export 或舊式宣告，否則會破壞 file:// 直接雙擊開啟。
 */

(() => {
  'use strict';

  // 預設部門名稱（上線後也可由管理員於介面「網站顯示文字設定」直接修改）
  const DEPT_NAME = '技術部';

  // 【可修改】所有 Group 名稱清單；若增減 Group，請同步增減下方 TEAM_SIZES 對應鍵值
  const TECH_GROUPS = [
    '技術group 1',
    '技術group 2',
    '技術group 3',
    '技術group 4',
    '技術group 5',
    '技術group 6',
  ];

  // 【可修改】每個 Group 底下的分組名稱
  const TEAMS_PER_GROUP = ['第1組', '第2組', '第3組', '第4組', '第5組'];

  // 【可修改】各 Group 底下 5 個組的實際編制人數（各組第 1 位自動設為 leader Team Leader，其餘為 member）
  // 加上每個 Group 各 1 位 Group Leader（6 人）與 1 位部門長（admin），合計 120 人
  const TEAM_SIZES = {
    '技術group 1': [5, 4, 3, 4, 4],
    '技術group 2': [4, 4, 3, 4, 3],
    '技術group 3': [4, 3, 4, 5, 4],
    '技術group 4': [3, 4, 4, 4, 3],
    '技術group 5': [4, 4, 3, 4, 4],
    '技術group 6': [4, 3, 4, 3, 4],
  };

  // 自動產生範例同仁姓名用的常見姓氏與名字池（確保不重複）
  const SURNAMES = [
    '陳', '林', '黃', '張', '李', '王', '吳', '劉', '蔡', '楊',
    '許', '鄭', '謝', '洪', '郭', '邱', '曾', '廖', '賴', '徐',
    '周', '葉', '蘇', '莊', '呂', '江', '何', '蕭', '羅', '高',
    '潘', '簡', '朱', '鍾', '游', '彭',
  ];

  const GIVEN_NAMES = [
    '冠宇', '家豪', '志明', '宗翰', '承翰', '柏翰', '彥廷', '柏宇', '宇軒', '冠廷',
    '品睿', '宥辰', '建宏', '俊宏', '偉哲', '明哲', '哲瑋', '威廷', '佳穎', '雅婷',
    '怡君', '佩珊', '怡婷', '淑芬', '雅雯', '惠雯', '思穎', '心怡', '詩涵', '欣怡',
    '郁婷', '宜蓁', '語彤', '品妍', '詠晴', '子晴', '庭瑜', '宇辰', '凱翔', '秉翰',
    '紹安', '致遠', '睿哲', '柏勳', '政宏', '文傑', '書豪', '立偉',
  ];

  // 【可修改】固定佔位帳號（格式為 "Group編號-組編號-人編號"）
  // 網頁管理員（Makoto）本身也是組織圖裡的一員（技術group 1 / 第1組），透過 permissionLevel: 3 取得管理網頁權限，與部門長分開
  const PINNED_SLOTS = {
    '1-1-1': { id: 'u_wang', username: 'wang', displayName: '王小明', role: 'leader', permissionLevel: 2 },
    '1-1-2': { id: 'u_chen', username: 'chen', displayName: '陳大華', role: 'member', permissionLevel: 1 },
    '1-1-3': { id: 'u_admin', username: 'makoto', displayName: 'Makoto', role: 'member', permissionLevel: 4 },
    '1-2-2': { id: 'u_wu', username: 'wu', displayName: '吳佩珊', role: 'member', permissionLevel: 1 },
    '2-1-1': { id: 'u_chang', username: 'chang', displayName: '張志豪', role: 'leader', permissionLevel: 2 },
    '2-1-2': { id: 'u_lee', username: 'lee', displayName: '李俊傑', role: 'member', permissionLevel: 1 },
  };

  /**
   * 產生完整技術部 120 人四層組織帳號清單（部門長 → Group Leader → Team Leader → Member）
   * 每人同時擁有獨立的 permissionLevel（1=只能瀏覽、2=可新增內容不能管理網頁、3=可新增內容也可管理網頁）
   * @returns {Array<{id:string, username:string, displayName:string, groupName:string, teamName:string, email:string, role:'dept_head'|'group_leader'|'leader'|'member', permissionLevel:1|2|3}>}
   */
  function generateTechDeptRoster() {
    const users = [
      {
        id: 'u_dept_head',
        username: 'lin_dh',
        displayName: '林志明',
        groupName: '技術部',
        teamName: '',
        email: 'lin_dh@dt.local',
        role: 'dept_head',
        permissionLevel: 2,
      },
    ];

    const usedNames = new Set(['林志明', 'Makoto', '王小明', '陳大華', '吳佩珊', '張志豪', '李俊傑']);
    let nameSeq = 0;

    const nextUniqueName = () => {
      for (let attempt = 0; attempt < SURNAMES.length * GIVEN_NAMES.length; attempt++) {
        const idx = nameSeq++;
        const surname = SURNAMES[idx % SURNAMES.length];
        const given = GIVEN_NAMES[(Math.floor(idx / SURNAMES.length) * 7 + (idx % 13)) % GIVEN_NAMES.length];
        const full = `${surname}${given}`;
        if (!usedNames.has(full)) {
          usedNames.add(full);
          return full;
        }
      }
      return `同仁${nameSeq}`;
    };

    for (let gIdx = 0; gIdx < TECH_GROUPS.length; gIdx++) {
      const groupName = TECH_GROUPS[gIdx];
      const gNum = gIdx + 1;
      const sizes = TEAM_SIZES[groupName];

      // 每個 Group 首位為該 Group 的 Group Leader（直屬部門長，統管該 Group 底下所有 Team）
      const glUsername = `g${gNum}_gl`;
      users.push({
        id: `u_${glUsername}`,
        username: glUsername,
        displayName: nextUniqueName(),
        groupName,
        teamName: '',
        email: `${glUsername}@dt.local`,
        role: 'group_leader',
        permissionLevel: 2,
      });

      for (let tIdx = 0; tIdx < TEAMS_PER_GROUP.length; tIdx++) {
        const teamName = TEAMS_PER_GROUP[tIdx];
        const tNum = tIdx + 1;
        const count = sizes[tIdx];

        for (let m = 1; m <= count; m++) {
          const slotKey = `${gNum}-${tNum}-${m}`;
          const pinned = PINNED_SLOTS[slotKey];
          if (pinned) {
            users.push({
              id: pinned.id,
              username: pinned.username,
              displayName: pinned.displayName,
              groupName,
              teamName,
              email: `${pinned.username}@dt.local`,
              role: pinned.role,
              permissionLevel: pinned.permissionLevel,
            });
          } else {
            const numStr = String(m).padStart(2, '0');
            const username = `g${gNum}t${tNum}_${numStr}`;
            const isLeader = m === 1;
            users.push({
              id: `u_${username}`,
              username,
              displayName: nextUniqueName(),
              groupName,
              teamName,
              email: `${username}@dt.local`,
              role: isLeader ? 'leader' : 'member',
              permissionLevel: isLeader ? 2 : 1,
            });
          }
        }
      }
    }

    return users;
  }

  function getOrgSummary() {
    const groups = TECH_GROUPS.map((groupName) => {
      const sizes = TEAM_SIZES[groupName];
      const teams = TEAMS_PER_GROUP.map((teamName, idx) => ({
        teamName,
        count: sizes[idx],
      }));
      const total = sizes.reduce((a, b) => a + b, 0) + 1; // +1 Group Leader
      return { groupName, teams, total };
    });
    const totalTechMembers = groups.reduce((a, g) => a + g.total, 0);
    return {
      deptName: DEPT_NAME,
      groupCount: TECH_GROUPS.length,
      teamCount: TECH_GROUPS.length * TEAMS_PER_GROUP.length,
      totalTechMembers,
      totalUsers: totalTechMembers + 1,
      groups,
    };
  }

  globalThis.DTPortalRoster = {
    DEPT_NAME,
    TECH_GROUPS,
    TEAMS_PER_GROUP,
    TEAM_SIZES,
    generateTechDeptRoster,
    getOrgSummary,
  };
})();
