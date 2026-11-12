'use strict';

/**
 * 机会 / 命运 卡池。
 *
 * 2026-10-05 起两副牌各有一条「通往第 20 格」的通路（此前 32 张牌里**一张都没有**，
 * 进游乐场只能靠骰子刚好走到，概率低到几乎碰不上）：
 * - 机会：`parkTicket` 发一张库存车票（`p.parkTickets`），玩家自己挑时机用，现共 **2 张**；
 * - 命运：`bus:true` 的「发财车」直接走过去开桌 —— 它不是等权牌，权重由玩家贫富动态决定。
 *
 * ⚠️ 发财车是**唯一带权重**的牌，形状是「浴缸」：最穷 80% / 最富 40% / 「其他人」（身家
 *    接近全场人均的）压到 15%。横轴是**资产的相对占比**（净资产 ÷ 人均净资产，取 log2），
 *    具体见 engine.js 的 `parkBusChance()`。命运牌里其余牌始终等权。
 * 🎴 机会牌 2026-10-20 起也有权重（`chanceWeightOf`）：随轮次把票券权重上调、把
 *    ±50 以内的小额钱卡下调。所以 19%（各 2/21）只是**开局第 1 档**的份额，
 *    后期票券合计会涨到 45.7%。标记用 `item: true` / `small: true`，别按 type/amount 猜。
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
  { text: '银行向你派发红利 ¥50',              type: 'money', amount: 50, small: true },
  { text: '建筑贷款到期，收取 ¥150',           type: 'money', amount: 150 },
  { text: '赢得填字比赛，获得 ¥100',           type: 'money', amount: 100 },
  { text: '超速罚款，支付 ¥15',                type: 'money', amount: -15, small: true },
  { text: '看病支出，支付 ¥50',                type: 'money', amount: -50, small: true },
  { text: '房屋大修：每栋房子付 ¥25，每间旅馆付 ¥100', type: 'repairs', house: 25, hotel: 100 },
  { text: '你被推选为董事长，支付每位玩家 ¥50', type: 'payEach', amount: 50 },
  { text: '获得一张「免费出狱卡」',             type: 'freeJail' },
  { text: '获得一张「游乐场车票」，可在个人信息面板随手使用', type: 'parkTicket', item: true },
  { text: '园区开业大酬宾，又送你一张「游乐场车票」', type: 'parkTicket', item: true },
  // 🏛 地标凭证：与车票**同为 2 张**，且同带 `item: true`，所以两者抽中率**严格相等**
  //    （第 1 档各 2/21 ≈ 9.5%，合计 19%；第 5 档各 ≈ 22.9%）。
  //    存进 `p.landmarkCards`，自己回合对任意一块自有地块使用，该地过路费永久 ×2（可反复叠加）。
  { text: '获得一张「地标凭证」，可让任意一块自己的地皮永久翻倍', type: 'landmark', item: true },
  { text: '城市规划局送来一张「地标凭证」',       type: 'landmark', item: true },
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
  // bus: true —— 标记「发财车」，引擎会按玩家贫富给它动态权重（越穷越容易被送上车）
  { text: '乘坐发财车，直达游乐场开一桌',         type: 'move', to: 20, bus: true }
];

/**
 * 按权重从一副牌里抽一张。
 * @param {Array}  deck       牌堆
 * @param {string} name       deck 标识（'chance' / 'chest'）
 * @param {(card:object)=>number} [weightOf] 权重函数；**不传 = 等权**（每张等概率）。
 *        权重非正 / 非有限的牌会被当成 0；若全为 0 则兜底回退到等权，绝不返回 undefined。
 */
function pick(deck, name, weightOf) {
  const eq = () => ({ ...deck[Math.floor(Math.random() * deck.length)], deck: name });
  if (typeof weightOf !== 'function') return eq();

  const weights = deck.map((c) => {
    const w = Number(weightOf(c));
    return Number.isFinite(w) && w > 0 ? w : 0;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return eq();

  let r = Math.random() * total;
  for (let i = 0; i < deck.length; i++) {
    r -= weights[i];
    if (r < 0) return { ...deck[i], deck: name };
  }
  return { ...deck[deck.length - 1], deck: name };   // 浮点兜底
}

/** 机会：默认**等概率**（车票 2 张 / 地标凭证 2 张，各 ≈ 9.5%）；也可传权重函数做动态加权 */
function drawChance(weightOf) {
  return pick(CHANCE, 'chance', weightOf);
}

/** 命运：可传权重函数（发财车按贫富浮动），不传则等概率 1/17 */
function drawChest(weightOf) {
  return pick(CHEST, 'chest', weightOf);
}

/** 这张牌是不是「发财车」（引擎据此加权重，别用 type/to 硬判，加了别的 move to 20 会误伤） */
function isBusCard(card) {
  return !!(card && card.bus === true);
}

module.exports = { CHANCE, CHEST, drawChance, drawChest, isBusCard };
