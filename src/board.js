'use strict';

/**
 * 棋盘数据：40 格标准布局
 * index 0 = 起点（右下角），逆时针（屏幕上）依次推进
 */

/**
 * 街区标识色。
 * 注意：绿色（房屋）与红色（旅馆）已被建筑标识占用，街区色带刻意避开红/绿两色，
 * 所以「西南」用紫色、「湾区」用青蓝色，避免和房子/旅馆看混。
 */
const GROUPS = {
  brown:     { key: 'brown',     label: '老城',  color: '#a16207', houseCost: 50 },
  lightblue: { key: 'lightblue', label: '丝路',  color: '#38bdf8', houseCost: 50 },
  pink:      { key: 'pink',      label: '东北',  color: '#e879f9', houseCost: 100 },
  orange:    { key: 'orange',    label: '中原',  color: '#fb923c', houseCost: 100 },
  red:       { key: 'red',       label: '西南',  color: '#8b5cf6', houseCost: 150 },
  yellow:    { key: 'yellow',    label: '江城',  color: '#facc15', houseCost: 150 },
  green:     { key: 'green',     label: '湾区',  color: '#06b6d4', houseCost: 200 },
  darkblue:  { key: 'darkblue',  label: '一线',  color: '#3b82f6', houseCost: 200 }
};

/**
 * rent: [无房, 1栋, 2栋, 3栋, 4栋, 旅馆]
 */
const BOARD = [
  { i: 0,  type: 'go',       name: '起点',        short: '起点',   desc: '经过或正好停在起点，都可以领取 ¥200' },
  { i: 1,  type: 'property', name: '桂林',        short: '桂林',   group: 'brown',     price: 60,  rent: [2, 10, 30, 90, 160, 250] },
  { i: 2,  type: 'chest',    name: '命运',        short: '命运' },
  { i: 3,  type: 'property', name: '丽江',        short: '丽江',   group: 'brown',     price: 60,  rent: [4, 20, 60, 180, 320, 450] },
  { i: 4,  type: 'tax',      name: '所得税',      short: '所得税', amount: 200 },
  { i: 5,  type: 'railroad', name: '京广铁路',    short: '京广铁路', price: 200 },
  { i: 6,  type: 'property', name: '兰州',        short: '兰州',   group: 'lightblue', price: 100, rent: [6, 30, 90, 270, 400, 550] },
  { i: 7,  type: 'chance',   name: '机会',        short: '机会' },
  { i: 8,  type: 'property', name: '银川',        short: '银川',   group: 'lightblue', price: 100, rent: [6, 30, 90, 270, 400, 550] },
  { i: 9,  type: 'property', name: '西宁',        short: '西宁',   group: 'lightblue', price: 120, rent: [8, 40, 100, 300, 450, 600] },
  { i: 10, type: 'jail',     name: '监狱',        short: '监狱',   desc: '只是路过' },
  { i: 11, type: 'property', name: '哈尔滨',      short: '哈尔滨', group: 'pink',      price: 140, rent: [10, 50, 150, 450, 625, 750] },
  { i: 12, type: 'utility',  name: '国家电网',    short: '国家电网', price: 150 },
  { i: 13, type: 'property', name: '长春',        short: '长春',   group: 'pink',      price: 140, rent: [10, 50, 150, 450, 625, 750] },
  { i: 14, type: 'property', name: '沈阳',        short: '沈阳',   group: 'pink',      price: 160, rent: [12, 60, 180, 500, 700, 900] },
  { i: 15, type: 'railroad', name: '京沪铁路',    short: '京沪铁路', price: 200 },
  { i: 16, type: 'property', name: '成都',        short: '成都',   group: 'red',       price: 220, rent: [18, 90, 250, 700, 875, 1050] },
  { i: 17, type: 'chest',    name: '命运',        short: '命运' },
  { i: 18, type: 'property', name: '重庆',        short: '重庆',   group: 'red',       price: 220, rent: [18, 90, 250, 700, 875, 1050] },
  { i: 19, type: 'property', name: '昆明',        short: '昆明',   group: 'red',       price: 240, rent: [20, 100, 300, 750, 925, 1100] },
  { i: 20, type: 'parking',  name: '游乐场',      short: '游乐场',   desc: '下注玩 21 点，玩家互比点数，最大者通吃' },
  { i: 21, type: 'property', name: '郑州',        short: '郑州',   group: 'orange',    price: 180, rent: [14, 70, 200, 550, 750, 950] },
  { i: 22, type: 'chance',   name: '机会',        short: '机会' },
  { i: 23, type: 'property', name: '济南',        short: '济南',   group: 'orange',    price: 180, rent: [14, 70, 200, 550, 750, 950] },
  { i: 24, type: 'property', name: '青岛',        short: '青岛',   group: 'orange',    price: 200, rent: [16, 80, 220, 600, 800, 1000] },
  { i: 25, type: 'railroad', name: '陇海铁路',    short: '陇海铁路', price: 200 },
  { i: 26, type: 'property', name: '武汉',        short: '武汉',   group: 'yellow',    price: 260, rent: [22, 110, 330, 800, 975, 1150] },
  { i: 27, type: 'property', name: '南京',        short: '南京',   group: 'yellow',    price: 260, rent: [22, 110, 330, 800, 975, 1150] },
  { i: 28, type: 'utility',  name: '自来水公司',  short: '自来水', group: null, price: 150 },
  { i: 29, type: 'property', name: '苏州',        short: '苏州',   group: 'yellow',    price: 280, rent: [24, 120, 360, 850, 1025, 1200] },
  { i: 30, type: 'gotojail', name: '进入监狱',    short: '入狱' },
  { i: 31, type: 'property', name: '广州',        short: '广州',   group: 'green',     price: 300, rent: [26, 130, 390, 900, 1100, 1275] },
  { i: 32, type: 'property', name: '深圳',        short: '深圳',   group: 'green',     price: 300, rent: [26, 130, 390, 900, 1100, 1275] },
  { i: 33, type: 'chest',    name: '命运',        short: '命运' },
  { i: 34, type: 'property', name: '东莞',        short: '东莞',   group: 'green',     price: 320, rent: [28, 150, 450, 1000, 1200, 1400] },
  { i: 35, type: 'railroad', name: '哈大铁路',    short: '哈大铁路', price: 200 },
  { i: 36, type: 'chance',   name: '机会',        short: '机会' },
  { i: 37, type: 'property', name: '北京',        short: '北京',   group: 'darkblue',  price: 350, rent: [35, 175, 500, 1100, 1300, 1500] },
  { i: 38, type: 'tax',      name: '奢侈税',      short: '奢侈税', amount: 100 },
  { i: 39, type: 'property', name: '上海',        short: '上海',   group: 'darkblue',  price: 400, rent: [50, 200, 600, 1400, 1700, 2000] }
];

/* ---------------- 🚄 铁路 / 💡 公用事业（2026-10-18 强化） ----------------
 * 这两类资产原先照抄 1935 年原版的 4×/10×，又**没有任何可投资的成长通道**
 * （不能盖房、不能立地标），在旅馆 ¥2000、地标 ×2ⁿ 的尺度下等于死资产：
 * 满配 4 条铁路 ¥19/轮、2 家公用 ¥3.7/轮，而浅蓝满旅馆是 ¥73/轮。
 *
 * 现在给它们「扩能 / 扩容」通道，走与盖房完全一样的触发方式（重复踩到自己的格子）：
 *   · 铁路 每条 0~3 级，每级 ¥200，收益 ×(1+级数)
 *   · 公用 每家 0~3 级，每级 ¥150，收益 ×(1+级数)
 * 等级存在 `cell.houses`（0~3），前端按类型换图标（🚄 车厢 / ⚡ 机组）。
 *
 * 地标同样可用，但**封顶 2 层**（RAIL_LANDMARK_MAX）：两类合占 6/40 格、
 * 踩中率 14.7%（深蓝只有 4.5%），放开无上限会让「频率 × 倍率」的乘积盖过地产，
 * 体感上变成每 10 次移动抽一次血。地产保持无上限，两条线定位不重叠。
 */
const RAILROAD_RENT = [0, 50, 100, 200, 400];   // 按「持有条数」取档，再乘这条铁路自己的扩能等级
const UTILITY_MULT  = [0, 15, 40];               // 按「持有家数」取档，再乘这家的扩容等级
const RAIL_UPGRADE_MAX = 3;                      // 铁路扩能上限（级）
const RAIL_UPGRADE_COST = 200;                   // 铁路每级扩能费
const UTIL_UPGRADE_MAX = 3;                      // 公用事业扩容上限（级）
const UTIL_UPGRADE_COST = 150;                   // 公用事业每级扩容费
const RAIL_LANDMARK_MAX = 2;                     // 铁路 / 公用事业的地标层数上限（地产无上限）

// 棋子从 index 0 开始的屏幕方向：0 号在右下角，顺时针视觉推进
for (const t of BOARD) {
  if (t.group) t.color = GROUPS[t.group].color;
  if (t.type === 'railroad' || t.type === 'utility') t.color = '#64748b';
}

/**
 * 集齐街区加成倍数：同一街区的全部地块都在一人手里时，
 * **所有档位**（空地 / 1~4 栋房 / 旅馆）的过路费一律翻倍。
 * 早期版本只翻「空地」那一档，盖起房子后加成凭空消失，玩家会觉得集齐街区没用。
 */
const GROUP_BONUS = 2;

/**
 * 🏛 地标层数上限（仅用于防溢出）：每层 ×2，30 层已经是 10.7 亿倍，
 * 实际对局 6~7 层就终结了。这里只是拦住 `2 ** 1e9 === Infinity` 那种脏数据。
 */
const LANDMARK_MAX_LEVEL = 30;

/**
 * 单格过路费（含集齐整组翻倍 + 🏛 地标层数）。
 * 引擎结算、战报文案、前端弹窗全部走这里，避免「显示一个数、实际扣另一个数」。
 * @param {object} tile   棋盘格子（需要 rent 表）
 * @param {number} houses 建筑等级 0~5
 * @param {boolean} full  持有人是否集齐整组
 * @param {number} [landmark] 🏛 地标层数：每层 ×2（1 层 ×2、2 层 ×4、3 层 ×8…），无实际上限
 */
function rentOf(tile, houses, full, landmark = 0) {
  if (!tile || !tile.rent) return 0;
  const lv = Math.max(0, Math.min(houses || 0, tile.rent.length - 1));
  const base = tile.rent[lv] || 0;
  const lmk = Math.max(0, Math.min(Math.floor(Number(landmark) || 0), LANDMARK_MAX_LEVEL));
  const withLandmark = lmk > 0 ? base * 2 ** lmk : base;
  return full ? withLandmark * GROUP_BONUS : withLandmark;
}

/**
 * 🚄 铁路过路费：按持有条数取档 × 这条铁路的扩能等级 × 地标倍数。
 * @param {number} count    持有人名下的铁路条数（1~4）
 * @param {number} level    这条铁路的扩能等级 0~3（每级 +100%）
 * @param {number} [landmark] 地标层数（**调用方负责按 RAIL_LANDMARK_MAX 封顶**）
 */
function railRentOf(count, level, landmark = 0) {
  const base = RAILROAD_RENT[Math.max(0, Math.min(Math.floor(Number(count) || 0), RAILROAD_RENT.length - 1))] || 0;
  const lv = Math.max(0, Math.min(Math.floor(Number(level) || 0), RAIL_UPGRADE_MAX));
  const lmk = Math.max(0, Math.min(Math.floor(Number(landmark) || 0), LANDMARK_MAX_LEVEL));
  return base * (1 + lv) * (lmk > 0 ? 2 ** lmk : 1);
}

/** 💡 公用事业倍率：按持有家数取档 × 扩容等级 × 地标倍数（骰子点数在 utilityRentOf 里乘） */
function utilityMultOf(count, level, landmark = 0) {
  const base = UTILITY_MULT[Math.max(0, Math.min(Math.floor(Number(count) || 0), UTILITY_MULT.length - 1))] || 0;
  const lv = Math.max(0, Math.min(Math.floor(Number(level) || 0), UTIL_UPGRADE_MAX));
  const lmk = Math.max(0, Math.min(Math.floor(Number(landmark) || 0), LANDMARK_MAX_LEVEL));
  return base * (1 + lv) * (lmk > 0 ? 2 ** lmk : 1);
}

/** 💡 公用事业过路费 = 倍率 × 本次骰子点数和（缺省按期望值 7） */
function utilityRentOf(count, level, diceSum, landmark = 0) {
  const sum = Number(diceSum) > 0 ? Number(diceSum) : 7;
  return utilityMultOf(count, level, landmark) * sum;
}

/** 该地块的「建筑」等级上限：地产 5（4 房 + 旅馆），铁路 / 公用事业 3（扩能 / 扩容） */
function maxLevelOf(tile) {
  if (!tile) return 0;
  if (tile.type === 'railroad') return RAIL_UPGRADE_MAX;
  if (tile.type === 'utility') return UTIL_UPGRADE_MAX;
  return 5;
}

/** 这块地盖一级的单价（铁路扩能 / 公用扩容 / 地产建房）；不可建造返回 0 */
function buildCostOf(tile) {
  if (!tile) return 0;
  if (tile.type === 'railroad') return RAIL_UPGRADE_COST;
  if (tile.type === 'utility') return UTIL_UPGRADE_COST;
  const g = GROUPS[tile.group];
  return g ? g.houseCost : 0;
}

/** 这块地能不能「盖」（地产建房 / 铁路扩能 / 公用扩容） */
function canBuildOn(tile) {
  return !!tile && (tile.type === 'property' || tile.type === 'railroad' || tile.type === 'utility');
}

/**
 * 单格过路费 —— **全项目唯一口径**。地产 / 铁路 / 公用事业都走这里，
 * 引擎结算（calcRent）、面板预告、战报文案全部复用，避免「显示一个数、实际扣另一个数」。
 * @param {object} tile 棋盘格子
 * @param {object} cell 该格状态（要 houses / landmark，可传「假设值」来做建完预告）
 * @param {object} [ctx]
 * @param {number} [ctx.count] 持有人名下同类资产数（铁路 / 公用事业用）
 * @param {boolean} [ctx.full] 持有人是否集齐整组（地产用）
 * @param {number} [ctx.dice]  骰子点数和（公用事业用）
 */
function rentFor(tile, cell, ctx = {}) {
  if (!tile || !cell) return 0;
  const level = cell.houses || 0;
  const landmark = cell.landmark || 0;
  if (tile.type === 'property') return rentOf(tile, level, !!ctx.full, landmark);
  if (tile.type === 'railroad') return railRentOf(ctx.count || 0, level, landmark);
  if (tile.type === 'utility') return utilityRentOf(ctx.count || 0, level, ctx.dice, landmark);
  return 0;
}

/** 某玩家名下某一类资产的数量（铁路 4 条 / 公用 2 家） */
function countOwned(room, type, ownerId) {
  if (!ownerId) return 0;
  return room.board.filter((c, i) => BOARD[i].type === type && c.owner === ownerId).length;
}

/**
 * 计算某格子的实际租金
 * @param {number} tileIndex
 * @param {object} room 房间状态（需要 board / players）
 * @param {number[]} dice 骰子点数（用于公共事业）
 */
function calcRent(tileIndex, room, dice) {
  const tile = BOARD[tileIndex];
  const cell = room.board[tileIndex];
  return rentFor(tile, cell, {
    count: countOwned(room, tile.type, cell.owner),
    full: ownsFullGroup(room, cell.owner, tile.group),
    dice: (dice && dice[0] + dice[1]) || 7,
  });
}

function ownsFullGroup(room, playerId, group) {
  if (!playerId || !group) return false;
  const members = BOARD.filter((t) => t.group === group);
  return members.every((t) => room.board[t.i].owner === playerId);
}

function groupMembers(group) {
  return BOARD.filter((t) => t.group === group).map((t) => t.i);
}

module.exports = {
  BOARD, GROUPS, RAILROAD_RENT, UTILITY_MULT, GROUP_BONUS, LANDMARK_MAX_LEVEL,
  RAIL_UPGRADE_MAX, RAIL_UPGRADE_COST, UTIL_UPGRADE_MAX, UTIL_UPGRADE_COST, RAIL_LANDMARK_MAX,
  calcRent, rentOf, rentFor, railRentOf, utilityMultOf, utilityRentOf, countOwned,
  maxLevelOf, buildCostOf, canBuildOn, ownsFullGroup, groupMembers,
};
