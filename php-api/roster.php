<?php
declare(strict_types=1);

if (basename(__FILE__) === basename($_SERVER['SCRIPT_FILENAME'] ?? '')) {
    http_response_code(403);
    exit('Forbidden');
}

/**
 * 技術部 120 人初始組織名單（與 public/roster.js 完全一致）
 * - 1 位部門長（lin_dh）
 * - 6 個 Group × 1 位 Group Leader（g1_gl ~ g6_gl）
 * - 30 個組 × 1 位 Team Leader + 83 位 Member = 120 人
 * - Makoto（u_admin）位於 技術group 1 / 第1組，持有權限 4（最高權限）
 */
function dt_generate_tech_dept_roster(): array
{
    $groupTeamSizes = [
        '技術group 1' => [5, 4, 3, 4, 4],
        '技術group 2' => [4, 4, 3, 4, 3],
        '技術group 3' => [4, 4, 4, 4, 4],
        '技術group 4' => [4, 3, 4, 3, 4],
        '技術group 5' => [4, 4, 4, 4, 3],
        '技術group 6' => [3, 4, 3, 4, 4],
    ];

    $surnames = [
        '陳', '林', '黃', '張', '李', '王', '吳', '劉', '蔡', '楊',
        '許', '鄭', '謝', '洪', '郭', '邱', '曾', '廖', '賴', '徐',
        '周', '葉', '蘇', '莊', '呂', '江', '何', '蕭', '羅', '高',
    ];
    $givenNames = [
        '冠宇', '宗翰', '彥廷', '柏宇', '宇軒', '品睿', '宥辰', '家豪', '志明', '俊宏',
        '承翰', '建宏', '文傑', '政宏', '哲維', '冠廷', '柏翰', '信宏', '國維', '俊傑',
        '怡君', '雅婷', '雅雯', '佳穎', '郁婷', '宜庭', '佩珊', '心怡', '詩涵', '欣怡',
        '思穎', '佩君', '靜怡', '惠如', '婉婷', '宜蓁', '語彤', '品妍', '詠晴', '子晴',
    ];

    $users = [
        [
            'id' => 'u_dept_head',
            'username' => 'lin_dh',
            'displayName' => '林志明',
            'groupName' => '技術部',
            'teamName' => '',
            'email' => 'lin_dh@dt.local',
            'role' => 'dept_head',
            'permissionLevel' => 2,
        ],
    ];

    $usedNames = [
        '林志明' => true, 'Makoto' => true, '王小明' => true,
        '陳大華' => true, '吳佩珊' => true, '張志豪' => true, '李俊傑' => true,
    ];
    $nameSeq = 0;

    $nextUniqueName = static function () use ($surnames, $givenNames, &$usedNames, &$nameSeq): string {
        $max = count($surnames) * count($givenNames);
        for ($attempt = 0; $attempt < $max; $attempt++) {
            $s = $surnames[$nameSeq % count($surnames)];
            $g = $givenNames[(int) floor($nameSeq / count($surnames)) % count($givenNames)];
            $nameSeq++;
            $full = $s . $g;
            if (!isset($usedNames[$full])) {
                $usedNames[$full] = true;
                return $full;
            }
        }
        return '同仁' . ($nameSeq++);
    };

    $gIdx = 0;
    foreach ($groupTeamSizes as $groupName => $teamSizes) {
        $gIdx++;
        $glUsername = "g{$gIdx}_gl";
        $users[] = [
            'id' => "u_{$glUsername}",
            'username' => $glUsername,
            'displayName' => $nextUniqueName(),
            'groupName' => $groupName,
            'teamName' => '',
            'email' => "{$glUsername}@dt.local",
            'role' => 'group_leader',
            'permissionLevel' => 2,
        ];

        foreach ($teamSizes as $tIdx => $size) {
            $tNum = $tIdx + 1;
            $teamName = "第{$tNum}組";

            for ($mIdx = 0; $mIdx < $size; $mIdx++) {
                $mNum = $mIdx + 1;
                $isLeader = ($mIdx === 0);
                $numStr = str_pad((string) $mNum, 2, '0', STR_PAD_LEFT);
                $username = "g{$gIdx}t{$tNum}_{$numStr}";
                $id = "u_{$username}";
                $displayName = '';
                $permissionLevel = $isLeader ? 2 : 1;

                if ($gIdx === 1 && $tNum === 1 && $mNum === 1) {
                    $id = 'u_wang';
                    $username = 'wang';
                    $displayName = '王小明';
                    $permissionLevel = 2;
                } elseif ($gIdx === 1 && $tNum === 1 && $mNum === 2) {
                    $id = 'u_chen';
                    $username = 'chen';
                    $displayName = '陳大華';
                    $permissionLevel = 1;
                } elseif ($gIdx === 1 && $tNum === 1 && $mNum === 3) {
                    $id = 'u_admin';
                    $username = 'makoto';
                    $displayName = 'Makoto';
                    $permissionLevel = 4;
                } elseif ($gIdx === 1 && $tNum === 2 && $mNum === 2) {
                    $id = 'u_wu';
                    $username = 'wu';
                    $displayName = '吳佩珊';
                    $permissionLevel = 1;
                } elseif ($gIdx === 2 && $tNum === 1 && $mNum === 1) {
                    $id = 'u_chang';
                    $username = 'chang';
                    $displayName = '張志豪';
                    $permissionLevel = 2;
                } elseif ($gIdx === 2 && $tNum === 1 && $mNum === 2) {
                    $id = 'u_lee';
                    $username = 'lee';
                    $displayName = '李俊傑';
                    $permissionLevel = 1;
                } else {
                    $displayName = $nextUniqueName();
                }

                $users[] = [
                    'id' => $id,
                    'username' => $username,
                    'displayName' => $displayName,
                    'groupName' => $groupName,
                    'teamName' => $teamName,
                    'email' => "{$username}@dt.local",
                    'role' => $isLeader ? 'leader' : 'member',
                    'permissionLevel' => $permissionLevel,
                ];
            }
        }
    }

    return $users;
}
