'use strict';

/**
 * 机会 / 命运 卡池。
 *
 * 两副牌各多了一张「通往游乐场」的卡（2026-10-05 加）—— 此前 32 张牌里**没有任何一张**
 * 能把玩家送到第 20 格，进游乐场只能靠骰子刚好走到，概率低到几乎碰不上：
 * - 机会：`parkTicket` 发一张库存车票（`p.parkTickets`），玩家自己挑时机用；
 * - 命运：`move` to 20 直接走过去开桌（复用现有 move 类型，引擎零改动）。
 */

const CHANCE = [
  { text: '前进到「起点」，领取 ¥200',        type: 'move', to: 0 },
  { text: '前进到「上海」，感受一下国际都市',  type: 'move', to: 39 },
  { text: '前进到「广州」，去看看湾区风光',    type: 'move', to: 31 },
  { text: '前进到最近的铁路「京广铁路」',      type: 'move', to: 5 },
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
  { text: '获得一张「游乐场车票」，可在个人信息面板随手使用', type: 'parkTicket' },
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
  { text: '投资失利，支付 ¥75',                 type: 'money', amount: -75 },
  { text: '乘坐发财车，直达游乐场开一桌',         type: 'move', to: 20 }
];

function drawChance() {
  return { ...CHANCE[Math.floor(Math.random() * CHANCE.length)], deck: 'chance' };
}
function drawChest() {
  return { ...CHEST[Math.floor(Math.random() * CHEST.length)], deck: 'chest' };
}

module.exports = { CHANCE, CHEST, drawChance, drawChest };
