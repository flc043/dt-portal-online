/**
 * 技術部完整組織架構與人員名單產生器 (public/roster.js)
 * - 部門：技術部
 * - 6 個 Group：技術group 1 ～ 技術group 6
 * - 每個 Group 底下各有 5 個組（第1組 ～ 第5組，共 30 個組）
 * - 每組約 3 ～ 5 人不等（各組首位為團隊主管 leader，其餘為一般同仁 member），全技術部共 119 名技術同仁＋1 名管理員 = 120 人
 * - 純 ES Module，同時供 Node.js 後端 SQLite 種子初始化與瀏覽器體驗模式共用
 */

(() => {
  'use strict';

  const DEPT_NAME = '技術部';

  const TECH_GROUPS = [
    '技術group 1',
    '技術group 2',
    '技術group 3',
    '技術group 4',
    '技術group 5',
    '技術group 6',
  ];

  const TEAMS_PER_GROUP = ['第1組', '第2組', '第3組', '第4組', '第5組'];

  // 各 Group 底下 5 個組的實際編制人數（每組 3 ~ 5 人，共 119 名技術同仁 + 1 名管理員 = 120 人）
  const TEAM_SIZES = {
    '技術group 1': [5, 4, 3, 4, 5],
    '技術group 2': [4, 5, 3, 4, 3],
    '技術group 3': [5, 3, 4, 5, 4],
    '技術group 4': [3, 4, 5, 4, 3],
    '技術group 5': [5, 4, 3, 4, 4],
    '技術group 6': [4, 3, 5, 3, 4],
  };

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

  // 保留固定範例帳號於對應組別，確保體驗按鈕與自動化測試一致
  const PINNED_SLOTS = {
    '1-1-1': { id: 'u_wang', username: 'wang', displayName: '王小明', role: 'leader' },
    '1-1-2': { id: 'u_chen', username: 'chen', displayName: '陳大華', role: 'member' },
    '1-2-2': { id: 'u_wu', username: 'wu', displayName: '吳佩珊', role: 'member' },
    '2-1-1': { id: 'u_chang', username: 'chang', displayName: '張志豪', role: 'leader' },
    '2-1-2': { id: 'u_lee', username: 'lee', displayName: '李俊傑', role: 'member' },
  };

  function generateTechDeptRoster() {
    const users = [
      {
        id: 'u_admin',
        username: 'makoto',
        displayName: 'Makoto（管理員）',
        groupName: '技術部本部',
        teamName: '管理室',
        email: 'makoto@intranet.local',
        role: 'admin',
      },
    ];

    const usedNames = new Set(['Makoto（管理員）', '王小明', '陳大華', '吳佩珊', '張志豪', '李俊傑']);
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
              email: `${pinned.username}@intranet.local`,
              role: pinned.role,
            });
          } else {
            const numStr = String(m).padStart(2, '0');
            const username = `g${gNum}t${tNum}_${numStr}`;
            users.push({
              id: `u_${username}`,
              username,
              displayName: nextUniqueName(),
              groupName,
              teamName,
              email: `${username}@intranet.local`,
              role: m === 1 ? 'leader' : 'member',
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
      const total = sizes.reduce((a, b) => a + b, 0);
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
