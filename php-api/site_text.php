<?php
declare(strict_types=1);

if (basename(__FILE__) === basename($_SERVER['SCRIPT_FILENAME'] ?? '')) {
    http_response_code(403);
    exit('Forbidden');
}

/**
 * 全站可自訂顯示文字定義表（與 public/site-text.js 完全同步）
 */
function dt_site_text_schema(): array
{
    return [
        ['key' => 'deptName', 'label' => '網站／部門主標題', 'defaultValue' => '技術部', 'max' => 60, 'required' => true],
        ['key' => 'subtitle', 'label' => '側欄副標題', 'defaultValue' => '作業追蹤平台', 'max' => 120, 'required' => false],
        ['key' => 'brandMark', 'label' => '品牌徽章文字', 'defaultValue' => '技術', 'max' => 24, 'required' => false],
        ['key' => 'footerNote', 'label' => '頁尾說明文字', 'defaultValue' => '技術部內部使用', 'max' => 100, 'required' => false],
        ['key' => 'updatedBy', 'label' => '維護窗口名稱', 'defaultValue' => '技術部行政窗口', 'max' => 60, 'required' => false],

        ['key' => 'tabMy', 'label' => '分頁 1（個人待辦）', 'defaultValue' => '我的作業', 'max' => 24, 'required' => true],
        ['key' => 'tabTeam', 'label' => '分頁 2（團隊進度）', 'defaultValue' => '團隊進度', 'max' => 24, 'required' => true],
        ['key' => 'tabNotices', 'label' => '分頁 3（公告與連結）', 'defaultValue' => '公告與連結', 'max' => 24, 'required' => true],
        ['key' => 'tabOrg', 'label' => '分頁 4（部門組織圖）', 'defaultValue' => '部門組織圖', 'max' => 24, 'required' => true],
        ['key' => 'tabManage', 'label' => '分頁 5（內容管理）', 'defaultValue' => '內容管理', 'max' => 24, 'required' => true],

        ['key' => 'mySectionTitle', 'label' => '個人待辦區塊標題', 'defaultValue' => '我的作業', 'max' => 40, 'required' => false],
        ['key' => 'mySectionSub', 'label' => '個人待辦區塊說明', 'defaultValue' => '點擊「檢視詳情」詳閱滿 10 秒後即可回報繳交', 'max' => 120, 'required' => false],
        ['key' => 'teamSectionTitle', 'label' => '團隊進度區塊標題', 'defaultValue' => '團隊進度', 'max' => 40, 'required' => false],
        ['key' => 'teamSectionSub', 'label' => '團隊進度區塊說明', 'defaultValue' => '檢視進行中的作業完成比例，點擊項目可查看名單與發送催繳', 'max' => 120, 'required' => false],
        ['key' => 'noticesSectionTitle', 'label' => '公告欄區塊標題', 'defaultValue' => '部門公告', 'max' => 40, 'required' => false],
        ['key' => 'linksSectionTitle', 'label' => '常用連結區塊標題', 'defaultValue' => '常用連結', 'max' => 40, 'required' => false],
        ['key' => 'manageQueueTitle', 'label' => '待審核佇列標題', 'defaultValue' => '待審核回報', 'max' => 40, 'required' => false],
        ['key' => 'manageViewsTitle', 'label' => '瀏覽紀錄總覽標題', 'defaultValue' => '項目瀏覽紀錄', 'max' => 60, 'required' => false],

        ['key' => 'loginTitle', 'label' => '登入頁主標題', 'defaultValue' => '技術部作業平台', 'max' => 60, 'required' => false],
        ['key' => 'loginSub', 'label' => '登入頁說明文字', 'defaultValue' => '作業追蹤・部門公告・組織管理', 'max' => 120, 'required' => false],
        ['key' => 'autoReminderTitle', 'label' => '作業提醒彈窗標題', 'defaultValue' => '作業繳交提醒', 'max' => 40, 'required' => false],
        ['key' => 'readGatePrefix', 'label' => '詳閱 10 秒門檻提示語', 'defaultValue' => '請停留詳閱作業說明滿 10 秒後即可回報繳交', 'max' => 120, 'required' => false],
    ];
}

function dt_default_site_text(): array
{
    $out = [];
    foreach (dt_site_text_schema() as $f) {
        $out[$f['key']] = $f['defaultValue'];
    }
    return $out;
}
