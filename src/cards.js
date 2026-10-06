'use strict';

/**
 * 机会 / 命运 卡池。
 *
 * 「nearest」= 动态目标牌：牌面不写死地点，抽到时才由引擎按玩家当前位置顺行进方向
 * （只向前、不后退）找最近的同类格子，算好后把地名补进 card.text 再播报。
 * 2026-10-06 起铁路卡由「固定前进到京广铁路」改成动态，并新增一张「最近的公用事业」。
 */

const CHANCE = [
  { text: '前进到「起点」，领取 ¥200',        type: 'move', to: 0 },
  { text: '前进到「上海」，感受一下国际都市',  type: 'move', to: 39 },
  { text: '前进到「广州」，去看看湾区风光',    type: 'move', to: 31 },
  { text: '前进到最近的铁路',                  type: 'nearest', kind: 'railroad' },
  { text: '前进到最近的公用事业',              type: 'nearest', kind: 'utility' },
  { text: '前进到「成都」，去吃顿火锅',        type: 'move', to: 16 },
  { text: '前进到「郑州」，中原腹地走一趟',    type: 'move', to: 21 },
  { text: '后退三格',                          type: 'moveRelative', offset: -3 },
  { text: '银行向你派发红利 ¥50',              type: 'money', amount: 50 },
  { text: '建筑贷款到期，收取 ¥150',           type: 'money', amount: 150 },
  { text: '赢得填字比赛，获得 ¥100',           type: 'money', amount: 100 },
  { text: '超速罚款，支付 ¥15',                type: 'money', amount: -15 },
  { text: '看病支出，支付 ¥50',                type: 'money', amount: -50 },
  { text: '房屋大修：每栋房子付 ¥25，每间旅馆付 ¥100', type: 'repairs', house: 25, hotel: 100 },
  { text: '你被推选为董事长，支付每位玩家 ¥50', type: 'payEach', amount: 50 },
  { text: '获得一张「免费出狱卡」',             type: 'freeJail' },
  { text: '直接进监狱，不得经过起点',           type: 'jail' }
];

const CHEST = [
  { text: '前进到「起点」，领取 ¥200',          type: 'move', to: 0 },
  { text: '银行结算出错，你获得 ¥200',          type: 'money', amount: 200 },
  { text: '继承了一笔遗产 ¥100',                type: 'money', amount: 100 },
  { text: '出售股票获利 ¥50',                   type: 'money', amount: 50 },
  { text: '年度退税，获得 ¥20',                 type: 'money', amount: 20 },
  { text: '选美比赛亚军，获得 ¥10',             type: 'money', amount: 10 },
  { text: '咨询服务收入 ¥25',                   type: 'money', amount: 25 },
  { text: '医药费支出，支付 ¥50',               type: 'money', amount: -50 },
  { text: '住院费用，支付 ¥100',                type: 'money', amount: -100 },
  { text: '学费到期，支付 ¥50',                 type: 'money', amount: -50 },
  { text: '今天是你的生日，每位玩家送你 ¥10',   type: 'collectEach', amount: 10 },
  { text: '街道维修费：每栋房子付 ¥40，每间旅馆付 ¥115', type: 'repairs', house: 40, hotel: 115 },
  { text: '直接进监狱，不得经过起点',           type: 'jail' },
  { text: '获得一张「免费出狱卡」',             type: 'freeJail' },
  { text: '度假基金到账，获得 ¥100',            type: 'money', amount: 100 },
  { text: '投资失利，支付 ¥75',                 type: 'money', amount: -75 }
];

function drawChance() {
  return { ...CHANCE[Math.floor(Math.random() * CHANCE.length)], deck: 'chance' };
}
function drawChest() {
  return { ...CHEST[Math.floor(Math.random() * CHEST.length)], deck: 'chest' };
}

module.exports = { CHANCE, CHEST, drawChance, drawChest };
