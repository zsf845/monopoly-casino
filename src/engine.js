'use strict';

const {
  BOARD, GROUPS, calcRent, rentOf, rentFor, ownsFullGroup, groupMembers,
  countOwned, maxLevelOf, buildCostOf, canBuildOn, RAIL_LANDMARK_MAX, LANDMARK_MAX_LEVEL,
} = require('./board');
const { drawChance, drawChest, isBusCard, CHEST } = require('./cards');
const { newDeck, handValue, isBlackjack } = require('./blackjack');
const PK = require('./poker');

const DICE_MS = Number(process.env.MP_DICE_MS || 900);   // 骰子动画时长
const HOP_MS = Number(process.env.MP_HOP_MS || 165);     // 棋子每格移动耗时
const CARD_MS = Number(process.env.MP_CARD_MS || 1500);  // 抽到机会/命运后停留时长（让玩家看清卡面）
const MAX_PLAYERS = 8;
const START_MONEY = 1500;
const JAIL_BAIL = 50;
const AUTO_PLAY_DELAY = Number(process.env.MP_AUTO_MS || 20000); // 掉线兜底托管的等待时间
const MANAGED_DELAY = Number(process.env.MP_MANAGED_MS || 900);   // 主动开启托管后，AI 每步出手的间隔
const BUILD_OFFER_MS = Number(process.env.MP_BUILD_MS || 90000); // 落点加盖提示的等待上限（避免卡住回合）
const BUILD_PER_LANDING = 2;                             // 一次落点最多连盖几栋（地产；含升级旅馆的那一级）
// 铁路/公用事业单次落点只能盖 1 级：它们每级是「收益 ×2」，连盖 2 次 = 单次落点跳跃 ×4，
// 体感远猛于地产的线性加一栋（2026-10-19 用户拍板）。终局强度不变，只是成型节奏放缓。
const buildsPerLandingOf = (tile) => (tile && tile.type === 'property' ? BUILD_PER_LANDING : 1);
const TURN_MS = Number(process.env.MP_TURN_MS || 60000);         // 真人回合倒计时：到点自动交回合
const TURN_EXTEND_MS = Number(process.env.MP_TURN_EXTEND_MS || 30000); // 点一次「延时」往后推多久（可反复点）
// 买地 / 加盖面板弹出时的「补时」：保证面板至少还剩这么多时间，别刚弹出来就超时
const PANEL_GRACE_MS = Number(process.env.MP_PANEL_GRACE_MS || 60000);
const LISTING_MAX = 99999;                                // 挂牌标价上限（防手滑多打几个 0）
const BOT_DELAY_MIN = Number(process.env.MP_BOT_MIN || 700);   // 机器人思考下限
const BOT_DELAY_MAX = Number(process.env.MP_BOT_MAX || 1500);  // 机器人思考上限

/**
 * 人机难度档。房主在大厅二选一，开局后锁定。
 * - standard：当前线上版，三种性格按 `botTrait` 表各有倾向，会抢关键地块。
 * - casual  ：所有机器人共用一套「手忙脚乱」参数（见 CASUAL_TRAIT），不按性格细分。
 */
const DIFFICULTIES = ['casual', 'standard'];
const DEFAULT_DIFFICULTY = 'standard';

/**
 * 休闲档参数：**买地、盖房的欲望都偏低，但不是「完全不买、一动不动」**。
 * 现金充足时的落点成交率约 35% / 50% / 65%（标准档 balanced 是 60% / 75% / 90%），
 * 盖房还额外掷一次 buildChance 的决心 —— 过了钱的门槛也只有 45% 会真的盖。
 * 并且**关掉「抢关键地块」的策略规则**（见 wantsBuy 里的 t.strategic 分支）。
 * 定位是「不抢戏的陪玩」：真人能顺利凑齐街区、也不会被高额租金打死。
 */
const CASUAL_TRAIT = {
  appetite: -0.25,     // 购买意愿修正：越大越爱买（balanced 是 0.0，aggressive 是 +0.18）
  reserve: 1.4,        // 买地后要留下的现金底线系数
  buildReserve: 320,   // 加盖后要留下的现金（标准档 balanced 是 200）
  buildChance: 0.45,   // 过了钱的门槛也不一定盖 —— 再掷一次「这块地值不值得盖」
  strategic: false
};


const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (n) => Math.floor(Math.random() * n) + 1;
const rand = (a, b) => a + Math.random() * (b - a);

/** 抵押能拿多少：地皮原价的半价 */
const mortgagePrice = (price) => Math.floor(price / 2);
/**
 * 赎回要付多少：半价 + 10% 手续费。
 * 注意必须用整数运算 —— `Math.ceil(price * 0.55)` 在 price=100 时会因浮点误差得 56（应为 55）。
 */
const redeemPrice = (price) => Math.ceil((price * 11) / 20);

/**
 * 筹钱面板的抬头（前端优先用它，没有再按 ows[0] 拼「欠 X」）：
 * - 贷款到期 → 「需偿还 🏦 银行贷款」；
 * - 一张卡同时欠多人（董事长卡）→ 「需向 N 位玩家支付」；
 * - 普通单一债主 → null，交回前端处理。
 */
function debtTitle(d) {
  if (!d || !Array.isArray(d.ows) || !d.ows.length) return null;
  if (d.loanDue) return '需偿还 🏦 银行贷款';
  if (d.sharkDue) return '需偿还 🦈 高利贷';
  if (d.ows.length === 1) return null;
  const n = d.ows.filter((o) => o.toKind === 'player').length;
  return n === d.ows.length ? `需向 ${n} 位玩家支付` : `需向 ${d.ows.length} 个对象支付`;
}

/**
 * 🏦 银行贷款（「常驻银行按钮」背后的一套规则）
 * 单笔贷款按复利计息：**每「该玩家自己的回合结束」时把欠款 ×BANK_RATE**，
 * 满 BANK_TERMS 次（1.15⁵ ≈ 2.01 倍）即到期，强制结清（现金不够就地抵押 / 拆房，再不够破产）。
 * 必须结清上一笔才能再借，杜绝以贷养贷。
 *
 * ⚠️ 数值后续可能要调：**只想动数字就只改这 4 个常量**，逻辑无需改动。
 */
const BANK_MIN = 100;                             // 单笔贷款下限
const BANK_RATE = 1.15;                           // 复利系数（1 × 1.15ⁿ）—— 2026-10-05 由 1.2 下调到 15%/回合
const BANK_TERMS = 5;                             // 计息次数上限：满 5 次即到期强制结清
const BANK_LIMIT_RATIO = 0.5;                     // 可借上限 = 该玩家总资产 × 50%

/**
 * 🦈 高利贷（银行面板的第二档）—— 给「押不出东西」的人一条应急通道。
 *
 * 与银行贷款的三点不同：
 *   ① **无抵押**：额度不看总资产，净资产为 0 也能借满 —— 否则穷人永远借不到；
 *   ② **一次性计息**：借 X 当场就欠 ⌈X × 1.4⌉，**不按回合复利**，提前还也不减免；
 *   ③ **期限更短**：满 SHARK_TERMS 个「自己的回合」就强制结清（银行是 5 个）。
 * 两档**互斥**：任一笔没结清都不能再借（沿用「杜绝以贷养贷」）。
 *
 * ⚠️ 只想动数字就只改这 4 个常量，逻辑无需改动。
 */
const SHARK_MIN = 100;                            // 单笔下限
const SHARK_MAX = 1000;                           // 固定上限（无抵押，不看总资产）
const SHARK_RATE = 1.4;                           // 一次性费率：借 ¥100 → 欠 ¥140
const SHARK_TERMS = 2;                            // 2 个自己的回合后强制结清

/**
 * 对局模式：第 20 格（左上角）的行为二选一。
 * - classic：传统「免费停车」——停上去把奖池全数拿走；
 * - casino ：本分支新增的「游乐场」——停上去下注玩 21 点。
 * 预留这个开关是为了后续「同一套代码发布两种游玩模式」：大厅由房主选择，
 * 或者干脆用环境变量 / 部署参数切成两个站点。数值后续可能要调，只动常量即可。
 */
const GAME_MODES = ['classic', 'casino'];
const DEFAULT_MODE = 'casino';

/**
 * 🎡 游乐场 · 21 点（黑杰克）—— 多人同桌、**全场（含庄家）比点数**。
 *
 * 庄家：虚拟的「庄家」，注额与全桌统一注额一致（**由银行出**，不占奖池），
 * 两张起手、16 点以下必补、17 点（含）停牌；他也是一个普通对手 —— 只有一名
 * 玩家也能和他单挑，所以不再要求「至少两家玩家」。
 *
 * 结算（全场点数最大者通吃，同点平分整池）：
 *   · 底池 = 各家注金之和 + 庄家注额；
 *   · 庄家赢 → 玩家注金**全进奖池**（庄家把赢到的整池收进奖池，池子只进不出）；
 *   · 玩家赢 → 赢家直接分走整池（含庄家那份），**奖池一分不动** ——
 *     钱从输家手上到赢家手上，不再出现「输的进池子 + 赢的由银行印」双份凭空多钱。
 * 黑杰克（两张 21 点）：额外从银行拿「注额 × 0.5」的奖励（押 100 → 多赚 50）。
 *
 * 注额**全桌统一**：谁押得多，全桌注额就抬到那个数；别人「跟注」到同一数。
 * 下限 ¥50，上限 = 他**当前现金**（每次下注时现算 —— 先抵押 / 贷款 / 卖挂牌筹钱
 * 再回来，上限就跟着变高）。加价会把其他人的确认重置，得重新跟注。
 *
 * 奖池大奖：**每次踩中游乐场**开的那张牌桌（最多 GAMBLE_MAX_ROUNDS 把）里
 * 赢够 GAMBLE_JACKPOT_WINS 把 → 当场领走奖池全部；没赢够这次作废，下次重新数。
 * 胜局口径（2026-10-07 起）：**独占最大 / 黑杰克 / 并列最大（打平）** 各算一把 ——
 * 「打平」以前被净赚 > 0 挡在门外，单挑庄家打平（净赚恰为 0）会赢牌却不记进度。
 */
const GAMBLE_MIN_BET = 50;            // 单注下限：凑不够不能下注（只能旁观）
const GAMBLE_BET_CAP_RATIO = 1;       // 单注上限 = 现金 × 该系数（1 = 可梭哈）
const GAMBLE_MAX_ROUNDS = 3;          // 单次落点最多玩几把（也是领奖窗口的长度）
const GAMBLE_MIN_PLAYERS = 1;         // 庄家算一个对手 —— 一个人也能开牌
const GAMBLE_DEALER_STOP = 17;        // 庄家：17 点（含）停牌，以下必补
const GAMBLE_BLACKJACK_BONUS = 0.5;   // 黑杰克额外奖励 = 自己注额 × 该系数（银行付）
const GAMBLE_JACKPOT_WINS = 2;        // 领奖池大奖：本次踩中的牌桌里要赢几把
/**
 * 🂠 半暗牌（2026-10-18 用户拍板）：每个座位**只有首张**亮在桌面上，
 * 之后要到的牌一律扣着（只公开张数），结算阶段全翻。
 * 目的：断掉「后动者优势」—— 谁都能看到别人最终点数时，憋到最后再决定的人白拿信息；
 * 同时留一张明牌，让「明牌 10 却说自己 20」这类谎话有边界、也有的猜。
 * 只在**下发视图**里裁，引擎内部的 hand 永远是完整的（判定 / 结算都用真牌）。
 */
const GAMBLE_OPEN_CARDS = 1;
// 牌桌自己的倒计时（与回合倒计时同一套机制：绝对 deadline + 到点兜底）
// ⚠️ 牌桌上**没有「延时」按钮**（回合倒计时才有），所以下注阶段必须是**一条线**：
//    开桌 / 下一把各挂一次，此后改注、回棋盘筹钱一律不往后刷 —— 否则显示会跳回满格，
//    玩家只会以为倒计时坏了（前端是照 deadline 画的，服务端不推，显示就不会动）。
const GAMBLE_BET_MS = 90000;          // 下注阶段：统一 90 秒，90 秒内随便改注 / 筹钱
const GAMBLE_PLAY_MS = 25000;         // 要牌阶段：有人操作就往后刷新（25 秒活跃制）
const GAMBLE_RESULT_MS = 20000;       // 结算阶段：看完结果再来一把 / 散场
const GAMBLE_EXTEND_MS = 30000;       // 下注阶段点一次「延时」往后推多久（可反复点、不限次数）
// 🎫 游乐场车票（机会卡抽到的库存道具，个人信息面板里点用）
const PARK_TICKET_MAX = 3;            // 持有上限：抽到第 4 张就折算成现金
const PARK_TICKET_CASH = 100;         // 满仓时那张折算多少现金
const LANDMARK_CASH = 800;            // 🏛 地标凭证的「参考价」：只给挂牌定价做提示，**不折现**（2026-10-18 用户明确要求）

/* ---------------- 游乐场 · 德州扑克 ----------------
 * 规则口径（2026-10-18 用户拍板）：
 *   · 没有「庄家对手」—— 庄家只是一个轮转的位置标记（BTN），玩家之间互相比牌；
 *   · 小盲 ¥25 / 大盲 ¥50，筹码 = 玩家当前现金（不冻结买入，现金少就是短码）；
 *   · 支持全下 + 边池（`src/poker.js` 的 distributePots 负责分层）；
 *   · **不抽水**，奖池沿用 21 点那边累计的余额；
 *   · 每桌 3 手，单手净赚 > 0 记 1 把胜局，赢 2 把领走奖池（对齐 21 点节奏）；
 *   · 庄家 AI「陈刀仔」**常驻**（哪怕满桌真人）：真人输掉的筹码要有去处，否则奖池永远是 0。
 */
const POKER_SB = 25;                  // 小盲
const POKER_BB = 50;                  // 大盲（也是最小加注增量）
const POKER_HANDS = 3;                // 每桌几手
const POKER_NEED_WINS = 2;            // 赢几把领奖池
const POKER_ACTION_MS = 25000;        // 每次决策 25 秒（到点自动过牌 / 弃牌）
const POKER_RESULT_MS = 20000;        // 摊牌结算后停留多久再开下一手
const POKER_BOT_STACK = 2000;         // 🏦 庄家筹码的**下限**：实际每手开牌前补到「盖得住最富真人」（pokerBankroll）
const POKER_BOT_MS = 1400;            // AI 思考时长（给玩家一点节奏感）
// 庄家 AI 的名字：**只用于德扑庄家座**（house bot）。棋盘上那个普通机器人「阿飞」是另一个角色，
// 名字池在 BOTS 里，不跟这里联动。
const POKER_HOUSE_NAME = '🤖 陈刀仔';
const POKER_EXTEND_MS = 30000;        // 「延时」按钮一次把本次行动时间往后推多少（可反复点）
// 🤖 座位不设「桌位上限」：房间能进多少人就能上多少人（MAX_PLAYERS），
//    再**额外**留一座给庄家 AI —— 所以常量 = 真人数上限 + 1，而不是一个固定小桌。
const POKER_MAX_SEATS = MAX_PLAYERS + 1;
// 桌上凑不够 2 个有筹码的人时，牌桌**不散场**，停下来等筹钱（和 21 点下注期同一个窗口长度）。
// 到了还没筹到才兜底散场 —— 否则「all in 输光」会直接把没打完的手数和桌上的奖池一起吞掉。
const POKER_WAIT_MS = 90000;
// 摆好桌之后的「准备窗口」：桌主在座的这一刻**不投盲注、不发牌**，等他点「开始第 1 手」；
// 其他人趁这 30 秒入座（以前一点德扑就开手，房间里的人根本来不及坐进来）。
// 到点不管点没点都自动开手 —— 这期间回合计时是挂起的，不兜底会把整局卡死。
const POKER_READY_MS = 30000;

/**
 * 🚌 命运「发财车」的动态概率 —— **浴缸形：两端高、中间低**。
 *
 * 命运牌堆整体仍是等权的，只有发财车那一张权重浮动：把它的权重直接当成概率 P，
 * 其余每张拿 (1−P)/(k−1)（k = 命运总张数），归一化后 P 就精确等于目标概率。
 *
 * **横轴 = 资产的相对占比**（2026-10-05 口径定稿，取代旧的「现金占比 + 资产份额」合成分）：
 *
 *   shareRel = 我的净资产 ÷ 全场人均净资产      ← 1 = 恰好人均，0 = 一无所有
 *   t        = log2(shareRel)                 ← 取对数，因为贫富天然是乘性的
 *                                               （¥100 与 ¥1000 的差距 ≈ ¥1000 与 ¥10000）
 *
 * 为什么用「相对占比」而不是「净资产排名」：排名在前期（人人资产接近）会**硬切**出
 * 第 1 名与末名，无中生有地制造贫富；相对占比是**连续**的 —— 前期大家占比都在 1 倍上下
 * → 全员落谷底；后期分化了，占比自然拉开 → 两端翘起。**同一套公式通吃前后期。**
 *
 * 曲线（浴缸形，t 轴上）：
 *
 *   t ≤ T_LO              → 80%   穷端：净资产 ≤ 人均的 0.354 倍
 *   T_LO … −T_MID         → 线性降到 15%
 *   −T_MID … T_MID        → 15%   「其他人」：净资产在人均的 0.71 ~ 1.41 倍之间
 *   T_MID … T_HI          → 线性升到 40%
 *   t ≥ T_HI              → 40%   富端：净资产 ≥ 人均的 2 倍
 *
 * 实测（4 人局）：开局全员 1.00× → 全体 15%；中局 0.91~1.12× → 全体 15%；
 * 后期差距不大 0.68~1.26× → 全体 15%；残局 0.15 / 0.17 / 0.21 倍 → 80%，地主 3.47 倍 → 40%。
 *
 * ⚠️ 想调手感**只改下面这六个常量**，逻辑无需改动。
 */
const PARK_BUS_POOR  = 0.80;          // 穷端概率
const PARK_BUS_MID   = 0.15;          // 谷底概率（「其他人」）
const PARK_BUS_RICH  = 0.40;          // 富端概率
const PARK_BUS_T_LO  = -1.5;          // 穷端门槛：t ≤ 此值 → 穷端（人均的 1/2.83 ≈ 0.354 倍）
const PARK_BUS_T_MID = 0.5;           // 谷底半宽：|t| ≤ 此值 → 谷底（人均的 0.71 ~ 1.41 倍）
const PARK_BUS_T_HI  = 1.0;           // 富端门槛：t ≥ 此值 → 富端（人均的 2 倍）

/* 互动：丢番茄（纯消费 —— 钱进银行，谁都不收，只为好玩） */
const TOMATO_COST = 1;                // 单颗番茄的价格
const TOMATO_BULK = 10;               // 「🍅×10」一次连丢几颗（只认这个数，别的一律当 1 颗）
const TOMATO_COOLDOWN_MS = 1500;      // 单颗投掷后要等多久才能再丢（防连点刷屏）
const TOMATO_BULK_COOLDOWN_MS = 8000; // 连丢一整串之后的间隔：够动画飞完，也够别人喘口气

/* 互动：送玫瑰（送礼 —— 钱**全额转给**被送的人，不凭空产生也不消失） */
const ROSE_COST = 2;                  // 单朵玫瑰的价格
const ROSE_BULK = 10;                 // 「🌹×10」一次送几朵（同样只认这个数）
const ROSE_COOLDOWN_MS = 1500;        // 单朵之后的间隔（与番茄**各自独立**，互不牵制）
const ROSE_BULK_COOLDOWN_MS = 8000;   // 连送一整束之后的间隔：够动画飞完

/* 状态快照：让对局扛过一次「发版 / 进程重启」（详见 Room.toSnapshot 的注释） */
const SNAPSHOT_VERSION = 1;   // 状态结构版本：对不上就整份丢弃，宁可重开也别带着半套字段跑
// 重启后的「重连窗口」：这几秒内不排任何代打。Socket.IO 重连只要几百毫秒到几秒，
// 真人一般 2~3 秒内就连齐了（连齐还会提前结束窗口，见 maybeEndRestoreGrace）。
const RESTORE_GRACE_MS = Number(process.env.MP_RESTORE_GRACE_MS || 15000);

const AVATARS = ['🐼', '🦊', '🐯', '🐰', '🐨', '🐵', '🦁', '🐸', '🦢', '🀄️', '🐷', '🛵', '🎱', '🍎'];
// 玩家色盘：刻意避开红/绿色系 —— 绿色专供普通房屋(#4ade80)、红色专供旅馆(#f87171)，
// 否则地皮上的业主色环会和建筑标识撞色。（旧的 #f43f5e 红 / #22c55e 绿 / #84cc16 黄绿已移除）
const COLORS = ['#6366f1', '#3b82f6', '#06b6d4', '#f59e0b', '#a855f7', '#d946ef', '#ec4899', '#94a3b8'];

/* 机器人：昵称 / 形象 / 性格 */
const BOTS = [
  { name: '阿飞',   emoji: '🦊', style: 'aggressive' },
  { name: '老王',   emoji: '🐨', style: 'balanced' },
  { name: '小美',   emoji: '🐰', style: 'cautious' },
  { name: '铁柱',   emoji: '🐯', style: 'aggressive' },
  { name: '大聪明', emoji: '🐵', style: 'balanced' },
  { name: '阿珍',   emoji: '🐼', style: 'cautious' },
  { name: '强哥',   emoji: '🦁', style: 'aggressive' },
  { name: '小七',   emoji: '🐸', style: 'balanced' }
];

let uid = 0;
const nextId = () => `p${++uid}_${Math.random().toString(36).slice(2, 8)}`;

class Room {
  constructor(id, io) {
    this.id = id;
    this.io = io;
    this.phase = 'lobby'; // lobby | playing | ended
    this.players = [];
    this.board = BOARD.map(() => ({ owner: null, houses: 0, mortgaged: false, landmark: 0 }));
    this.turnIndex = 0;
    this.round = 1;
    this.dice = [0, 0];
    this.pot = 0;               // 免费停车奖池
    this.pending = null;        // { type:'buy'|'jail'|'build', ... }
    this.busy = false;
    this.doublesCount = 0;
    this.canRollAgain = false;
    this.logs = [];
    this.chats = [];
    this.timer = null;
    this.autoTimer = null;
    this.aiActing = false;      // 正在由 AI 代打（用它区分「机器人的手」和「玩家的手」）
    this.buildTimer = null;     // 落点加盖提示的超时
    this.turnTimer = null;      // 回合倒计时（到点自动交回合）
    this.turnDeadline = null;   // 本回合的绝对截止时间戳；null = 没有倒计时（机器人 / 托管）
    this.turnMs = TURN_MS;      // 进度条的满格时长（延时后会变大）
    this.turnStart = 0;         // 本回合倒计时起始时刻（算进度条比例用）
    this.turnExtends = 0;       // 本回合点了几次「延时」
    this.restoreGraceUntil = null; // 重启后的「重连窗口」截止时刻：这之前不代打（见 maybeEndRestoreGrace）
    this.autoTurnOnly = null;   // 回合超时兜底：只把「这一个回合」交给 AI 走完的玩家 id
    this.listings = [];         // 挂牌出售：{ tile, sellerId, price, at }，一块地最多一条
    // 🎫 车票挂牌：{ sellerId, price, at }，**每个卖家最多一条**（挂出即从库存扣 1 张冻结在货架上）
    this.ticketListings = [];
    // 🏛 地标凭证挂牌：结构同上，也是每个卖家最多一条（挂出即冻结 1 张）
    this.landmarkListings = [];
    this.difficulty = DEFAULT_DIFFICULTY;   // 人机难度：'casual' | 'standard'，房主在大厅切换
    this.settlingLoan = false;  // 贷款到期强制结清进行中：挡住重复的 endTurn
    this.mode = DEFAULT_MODE;   // 对局模式：'classic' 免费停车 | 'casino' 游乐场 21 点
    this.gambleSeq = 0;         // 牌桌编号：领奖窗口只认「自己踩中开的那张桌」
    this.deck = [];             // 游乐场 21 点的当前牌堆（不入 serialize，避免向客户端泄露剩余牌）
    this.deckTop = 0;           // 牌堆已抽到第几张
    this.gambleTimer = null;    // 游乐场牌桌倒计时（独立于回合倒计时，牌桌期间回合倒计时挂起）
    // 🎛 GM 调试台：dice = 全员指定点数 [d1,d2]（null = 随机）；lock = 是否每次都用它；
    // byPlayer = 按玩家指定 { [pid]: { d:[d1,d2], lock } }，对该玩家优先于全员设置；
    // deck = 指定的 21 点发牌序列 [{s,r}...]，发一张少一张（用完恢复随机）
    this.gm = { dice: null, lock: false, byPlayer: {}, deck: null };
    this.createdAt = Date.now();
  }

  /* ---------------- 基础工具 ---------------- */

  get hostId() {
    // 机器人永远不会成为房主
    const active = this.players.filter((p) => !p.left && !p.isBot);
    const c = active.find((p) => p.connected);
    return (c || active[0] || {}).id || null;
  }
  currentPlayer() { return this.players[this.turnIndex] || null; }
  getPlayer(id) { return this.players.find((p) => p.id === id) || null; }
  alivePlayers() { return this.players.filter((p) => !p.bankrupt && !p.left); }
  /** 房间里是否还有真人玩家（用于判断房间能否回收） */
  hasHumans() { return this.players.some((p) => !p.left && !p.isBot); }
  /** 房间里有没有**在线**的真人（机器人 / 托管 / 掉线都不算） */
  hasConnectedHuman() { return this.players.some((p) => !p.left && !p.isBot && p.connected); }

  /**
   * 真人全都掉线、而且已经掉了 ms 以上 —— 这局基本是被人遗弃了（关掉页面就走人的那种）。
   * 只用来决定**「值不值得写进快照 / 算不算正在进行」**，不影响房间本身：
   * 人回来了照样接着打。不做这条的话，被遗弃的对局会被快照一路存下去、每次发版都复活，
   * 而且 `/api/status` 的 playing 永远 ≥1 —— 发布前检查就彻底失效了。
   */
  allHumansIdleFor(ms) {
    const humans = this.players.filter((p) => !p.left && !p.isBot);
    if (humans.length === 0) return false;
    const now = Date.now();
    return humans.every((p) => !p.connected && p.disconnectedAt && now - p.disconnectedAt > ms);
  }
  botCount() { return this.players.filter((p) => !p.left && p.isBot).length; }

  log(text, kind = 'info') {
    const entry = { t: Date.now(), text, kind };
    this.logs.push(entry);
    if (this.logs.length > 200) this.logs.shift();
    this.io.to(this.id).emit('log', entry);
  }

  fx(payload) { this.io.to(this.id).emit('fx', payload); }

  /**
   * 一条给全房间看的「操作气泡」—— 买地 / 抵押 / 赎回 / 加盖 / 拆除 / 买下别人的挂牌。
   * 前端在顶部弹一张小卡、几秒后自动飘走（比挂牌公告短），不打断任何人手上的操作。
   */
  notice(payload) { this.io.to(this.id).emit('notice', payload); }

  /**
   * 组装操作气泡：公共字段（操作人 + 地块）在这里统一带上，调用处只补业务数字。
   * idx 传 null 表示这件事跟具体地块无关（进监狱 / 出狱 / 破产 / 变卖），
   * 前端会把它渲染成一张「玩家卡」而不是「地块卡」。
   */
  notifyDeed(kind, p, idx, extra = {}) {
    if (!p) return;
    const tile = idx == null ? null : BOARD[idx];
    if (idx != null && !tile) return;
    this.notice({
      kind,
      tile: idx == null ? null : idx,
      tileName: tile ? tile.name : '',
      playerId: p.id,
      name: p.name,
      emoji: p.emoji,
      color: p.color,
      money: p.money,
      ...extra,
    });
  }

  /**
   * 广播状态。牌桌开着的时候要**按人各发一份**：每个人看到的是「自己的整手 + 别人的明牌」。
   * 其余时刻所有人看到的东西完全一样，走原来的整房间广播（少一次序列化）。
   * ⚠️ 只靠前端藏牌是没用的 —— `pending` 原本整块广播，抓个包就全看见了。
   */
  sendState() {
    const g = this.pending;
    if (!g || (g.type !== 'gamble' && g.type !== 'poker')) { this.io.to(this.id).emit('state', this.serialize()); return; }
    const room = this.io.sockets.adapter.rooms.get(this.id);
    if (!room || !room.size) return;
    // socketId → playerId：牌桌视图只认「这个连接坐的是哪个座位」
    const bySocket = new Map();
    for (const p of this.players) if (p.socketId) bySocket.set(p.socketId, p.id);
    const base = this.serialize(null);                 // 公共视图（谁都不带暗牌）
    for (const sid of room) {
      const sock = this.io.sockets.sockets.get(sid);
      if (!sock) continue;
      const pid = bySocket.get(sid);
      if (!pid) { sock.emit('state', base); continue; } // 旁观 / 已离席：看公共视图
      const view = g.type === 'poker' ? this.pokerView(pid) : this.gambleView(pid);
      sock.emit('state', { ...base, pending: view });
    }
  }

  /**
   * 把牌桌裁成「某个人该看到的样子」（半暗牌）：
   *   · 自己的座位：整手牌 + 真点数
   *   · 别人的座位：只给首张明牌 + 总张数；**点数不下发** —— 否则藏牌等于没藏
   *   · 爆牌的座位：直接亮出来（爆牌本来就是公开事实，藏牌反而像在瞒）
   *   · 结算阶段：全员全翻（含庄家暗牌）
   *   · 庄家：dealerHidden 期间只给第一张 + 总张数
   * 引擎内部的 `s.hand` 永远是完整的 —— 这里只做下发副本，绝不改活对象。
   */
  gambleView(viewerId) {
    const g = this.pending;
    if (!g || g.type !== 'gamble') return g;
    const revealAll = g.phase === 'result';
    const dealer = g.dealer || [];
    const dealerHidden = !!g.dealerHidden && !revealAll && dealer.length > GAMBLE_OPEN_CARDS;
    return {
      ...g,
      dealer: dealerHidden ? dealer.slice(0, GAMBLE_OPEN_CARDS) : dealer,
      dealerCount: dealer.length,
      dealerHidden,
      dealerValue: dealerHidden ? null : handValue(dealer),
      seats: (g.seats || []).map((s) => {
        const hand = s.hand || [];
        const reveal = revealAll || s.playerId === viewerId || !!s.bust;
        const shown = reveal ? hand : hand.slice(0, GAMBLE_OPEN_CARDS);
        return {
          ...s,
          hand: shown,
          handCount: hand.length,
          hiddenCount: hand.length - shown.length,
          value: reveal ? handValue(hand) : null,
        };
      }),
    };
  }

  serialize(viewerId = null) {
    // 加盖面板的「盖得动吗」必须按**当前**盘面算：面板弹出后玩家还能抵押 / 拆房筹钱。
    // 不重算的话，钱够了按钮还是灰的、还差金额还会显示成负数（详见 syncBuildPanel 注释）。
    this.syncBuildPanel();
    return {
      id: this.id,
      phase: this.phase,
      hostId: this.hostId,
      maxPlayers: MAX_PLAYERS,
      turnIndex: this.turnIndex,
      round: this.round,
      dice: this.dice,
      pot: this.pot,
      // 🎡 领奖池大奖的规则（前端拿去显示进度文案）：本次踩中的牌桌里赢 M 把 → 领走全部奖池
      jackpot: { wins: GAMBLE_JACKPOT_WINS, rounds: GAMBLE_MAX_ROUNDS },
      // 🃏 德州扑克的规则常量（前端文案 / 下注档位都从这里取，避免两边各写一套数字）
      poker: {
        sb: POKER_SB, bb: POKER_BB, hands: POKER_HANDS, needWins: POKER_NEED_WINS,
        actionMs: POKER_ACTION_MS, maxSeats: POKER_MAX_SEATS,
      },
      pending: this.pending && this.pending.type === 'poker'
        ? this.pokerView(viewerId)
        : this.gambleView(viewerId),   // 🂠 半暗牌：按看的人裁手牌（详见 gambleView / pokerView）
      busy: this.busy,
      difficulty: this.difficulty,
      mode: this.mode,
      gm: {
        dice: this.gm.dice,
        lock: !!this.gm.lock,
        byPlayer: this.gm.byPlayer,               // { [pid]: { d:[d1,d2], lock } } —— GM 面板显示各玩家覆盖
        deckCount: (this.gm.deck || []).length,   // 只给数量，不泄露牌面顺序之外的信息
        deckHead: (this.gm.deck || []).slice(0, 6).map((c) => `${c.s}${c.r}`),
      },
      bank: {
        min: BANK_MIN, rate: BANK_RATE, terms: BANK_TERMS, limitRatio: BANK_LIMIT_RATIO,
        shark: { min: SHARK_MIN, max: SHARK_MAX, rate: SHARK_RATE, terms: SHARK_TERMS },
      },
      canRollAgain: this.canRollAgain,
      turnDeadline: this.turnDeadline,
      turnMs: this.turnMs,
      turnExtendMs: TURN_EXTEND_MS,
      gambleExtendMs: GAMBLE_EXTEND_MS,     // 牌桌「延时」按钮一次加多少（前端文案用）
      parkTicketMax: PARK_TICKET_MAX,       // 🎫 车票持有上限（前端文案用）
      parkTicketCash: PARK_TICKET_CASH,     // 🎫 车票满仓折算价（前端定价参考用）
      landmarkCash: LANDMARK_CASH,          // 🏛 地标凭证参考价（前端定价参考用，不做折现）
      listings: this.listings,
      ticketListings: this.ticketListings,  // 🎫 车票挂牌：{ sellerId, price, at }
      landmarkListings: this.landmarkListings,  // 🏛 地标凭证挂牌：{ sellerId, price, at }
      board: this.board,
      logs: this.logs.slice(-60),
      chats: this.chats.slice(-60),
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        emoji: p.emoji,
        color: p.color,
        money: p.money,
        pos: p.pos,
        jail: p.jail,
        jailTurns: p.jailTurns,
        jailCards: p.jailCards,
        parkTickets: p.parkTickets || 0,      // 🎫 游乐场车票张数（个人信息面板里点用）
        landmarkCards: p.landmarkCards || 0,  // 🏛 地标凭证张数（自己回合对自有地块使用）
        bankrupt: p.bankrupt,
        left: p.left,
        ready: p.ready,
        connected: p.connected,
        isBot: !!p.isBot,
        auto: !!p.auto,
        isHost: p.id === this.hostId,
        netWorth: this.netWorth(p),
        // 🎡 游乐场领奖进度：本次踩中已经赢了几把 / 窗口是否还开着
        casino: { wins: (p.casino || {}).wins || 0, open: !!(p.casino || {}).open },
        // 🍅 丢番茄的冷却：距离下次能丢还有多少毫秒（0 = 现在就能丢），前端拿它画按钮上的倒计时
        tomatoCd: Math.max(0, (p.tomatoReadyAt || 0) - Date.now()),
        // 🌹 送玫瑰的冷却（与番茄各自独立）
        roseCd: Math.max(0, (p.roseReadyAt || 0) - Date.now()),
        // 贷款：欠款额 / 已计息次数 / 现在还能再借多少（0 = 借不了）
        loan: p.loan ? { principal: p.loan.principal, amount: p.loan.amount, terms: p.loan.terms } : null,
        loanLimit: this.borrowLimit(p),
        // 🦈 高利贷：amount 从借出那一刻就已经是「本金 + 40%」，不随回合变化，只数还剩几回合
        shark: p.shark ? { principal: p.shark.principal, amount: p.shark.amount, terms: p.shark.terms } : null,
        sharkLimit: this.sharkLimit(p)
      }))
    };
  }

  /** 总资产 = 现金 + 地产（抵押中的按半价） + 建筑作价 - 未还清的银行贷款 / 高利贷 */
  netWorth(p) {
    let total = p.money;
    this.board.forEach((cell, i) => {
      if (cell.owner !== p.id) return;
      const tile = BOARD[i];
      total += cell.mortgaged ? mortgagePrice(tile.price) : tile.price;
      if (cell.houses > 0) {
        // 地产：旅馆是「4 栋房升级而来」，只按 4 级计建筑作价；
        // 铁路扩能 / 公用扩容没有旅馆这回事，每一级都是实打实付过钱的，全算。
        const levels = tile.type === 'property' ? Math.min(cell.houses, 4) : cell.houses;
        total += levels * buildCostOf(tile);
      }
    });
    return total - (p.loan ? p.loan.amount : 0) - (p.shark ? p.shark.amount : 0);
  }

  /** 当前还能借多少：已有未结清贷款（银行或高利贷）→ 0；否则 = 总资产的 50% */
  borrowLimit(p) {
    if (!p || p.bankrupt || p.left || p.loan || p.shark) return 0;
    return Math.max(0, Math.floor(this.netWorth(p) * BANK_LIMIT_RATIO));
  }

  /** 🦈 高利贷额度：**无抵押**，人人都是 ¥SHARK_MAX —— 已有任一笔未结清则为 0 */
  sharkLimit(p) {
    if (!p || p.bankrupt || p.left || p.loan || p.shark) return 0;
    return SHARK_MAX;
  }

  /**
   * 🚌 这次抽命运牌，发财车该占多大权重 —— 取值为 PARK_BUS_POOR / MID / RICH 之一或之间的插值。
   *
   * **浴缸形**：穷人 80%、富人 40%、中间（占比接近人均的「其他人」）15%。
   * 横轴是**资产的相对占比** t = log2(我的净资产 ÷ 全场人均净资产)，详见 PARK_BUS_* 的注释。
   * 只影响发财车那一张，其余 16 张始终彼此等权。
   */
  parkBusChance(p) {
    // 净资产的组分（地产价 / 建房成本）万一缺失会算出 NaN。就地退回「现金」，
    // 宁可把这人当穷鬼，也不要让 NaN 把概率污染成一个莫名其妙的中间值。
    const safeWorth = (x) => {
      const w = this.netWorth(x);
      return Number.isFinite(w) ? Math.max(0, w) : Math.max(0, x.money || 0);
    };

    // 横轴：我的净资产 ÷ 全场人均净资产，再取 log2（正 = 比人均富，负 = 比人均穷）
    const alive = this.alivePlayers();
    const n = Math.max(1, alive.length);
    const total = alive.reduce((s, x) => s + safeWorth(x), 0);
    const avg = total > 0 ? total / n : 0;
    if (!(avg > 0)) return PARK_BUS_MID;   // 全场都没资产 → 谈不上相对穷富，一律落谷底

    let t = Math.log2(Math.max(1e-6, safeWorth(p) / avg));
    t = Math.max(-6, Math.min(6, t));      // 钳一下，免得一无所有 / 远超全场把 log2 拉飞

    if (t <= PARK_BUS_T_LO) return PARK_BUS_POOR;
    if (t >= PARK_BUS_T_HI) return PARK_BUS_RICH;
    if (t >= -PARK_BUS_T_MID && t <= PARK_BUS_T_MID) return PARK_BUS_MID;

    const lerp = (from, to, k) => from + (to - from) * k;
    if (t < -PARK_BUS_T_MID) {
      // 穷端过渡带：T_LO(80%) → −T_MID(15%)
      return lerp(PARK_BUS_MID, PARK_BUS_POOR, (-PARK_BUS_T_MID - t) / (-PARK_BUS_T_MID - PARK_BUS_T_LO));
    }
    // 富端过渡带：T_MID(15%) → T_HI(40%)
    return lerp(PARK_BUS_MID, PARK_BUS_RICH, (t - PARK_BUS_T_MID) / (PARK_BUS_T_HI - PARK_BUS_T_MID));
  }

  /**
   * 给 drawChest 用的权重函数：发财车 = P，其余 16 张各分 (1−P)/16。
   * 因为权重和恒为 1，归一化后发财车的实际抽中率**精确等于** parkBusChance(p)。
   */
  parkBusWeightOf(p) {
    const prob = this.parkBusChance(p);
    const each = (1 - prob) / Math.max(1, CHEST.length - 1);
    return (card) => (isBusCard(card) ? prob : each);
  }

  /* ---------------- 玩家进出 ---------------- */

  addPlayer({ token, name, emoji, color, isBot = false, style = 'balanced' }) {
    if (this.phase !== 'lobby') return { error: '游戏已经开始了' };
    const used = this.players.filter((p) => !p.left);
    if (used.length >= MAX_PLAYERS) return { error: '房间已满（最多 8 人）' };

    const idx = used.length;
    const player = {
      id: nextId(),
      token: token || nextId(),
      name: (name || `玩家${idx + 1}`).slice(0, 10),
      emoji: emoji || AVATARS[idx % AVATARS.length],
      color: color || COLORS[idx % COLORS.length],
      money: START_MONEY,
      pos: 0,
      jail: false,
      jailTurns: 0,
      jailCards: 0,
      parkTickets: 0,        // 🎫 游乐场车票：机会卡抽到的库存，可在个人信息面板使用
      landmarkCards: 0,      // 🏛 地标凭证：机会卡抽到的库存，自己回合对自有地块使用（每张 ×2，可叠加）
      bankrupt: false,
      left: false,
      ready: isBot,          // 机器人默认已准备
      connected: true,
      disconnectedAt: null,
      auto: false,           // 一键托管：交给 AI 代打，直到自己取消或出手接管
      socketId: null,
      isBot: !!isBot,
      style: isBot ? style : null,
      chatter: 0,            // 机器人说话频控
      casino: { wins: 0, open: false },   // 🎡 领奖进度：本次踩中已赢几把 / 领奖窗口还开着吗
      loan: null,            // 🏦 银行贷款：{ principal, amount, terms }，null = 无欠款
      shark: null            // 🦈 高利贷：amount 从借出起就已含 40% 一次性利息，只数还剩几回合
    };
    this.players.push(player);
    this.log(`${player.emoji} ${player.name} 加入了房间`, 'join');
    return { player };
  }

  /** 房主添加一名机器人 */
  addBot(byId) {
    if (byId !== this.hostId) return;
    if (this.phase !== 'lobby') {
      this.io.to(this.id).emit('toast', '只能在开局前添加人机');
      return;
    }
    if (this.players.filter((p) => !p.left).length >= MAX_PLAYERS) {
      this.io.to(this.id).emit('toast', '房间已满（最多 8 人）');
      return;
    }
    // 挑一个昵称与形象都还没被占用的机器人
    const taken = new Set(this.players.map((p) => p.name));
    const usedEmoji = new Set(this.players.filter((p) => !p.left).map((p) => p.emoji));

    let pool = BOTS.filter((b) => !taken.has(b.name) && !usedEmoji.has(b.emoji));
    if (!pool.length) pool = BOTS.filter((b) => !taken.has(b.name));
    if (!pool.length) pool = BOTS;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    let emoji = pick.emoji;
    if (usedEmoji.has(emoji)) emoji = AVATARS.find((a) => !usedEmoji.has(a)) || emoji;

    const usedColors = new Set(this.players.filter((p) => !p.left).map((p) => p.color));
    const color = COLORS.find((c) => !usedColors.has(c)) || COLORS[this.players.length % COLORS.length];

    const { player, error } = this.addPlayer({
      name: pick.name,
      emoji,
      color,
      isBot: true,
      style: pick.style
    });
    if (error) {
      this.io.to(this.id).emit('toast', error);
      return;
    }
    this.log(`🤖 房主邀请了机器人「${player.name}」加入`, 'join');
    this.sendState();
    return player;
  }

  /**
   * 房主在大厅切换人机难度（休闲 / 标准）。开局后锁定 —— 中途换档会让同局的人机
   * 前后行为不一致，玩家会觉得莫名其妙。
   */
  setDifficulty(byId, level) {
    if (byId !== this.hostId) return;
    if (this.phase !== 'lobby') {
      this.io.to(this.id).emit('toast', '只能在开局前调整人机难度');
      return;
    }
    // 非法档位直接忽略：宁可不改，也不要偷偷把房间切到别的难度
    if (!DIFFICULTIES.includes(level)) return;
    if (this.difficulty === level) return;
    this.difficulty = level;
    this.io.to(this.id).emit('toast', level === 'casual' ? '人机难度已切换为「休闲」' : '人机难度已切换为「标准」');
    this.sendState();
  }

  attachSocket(token, socketId) {
    const p = this.players.find((x) => x.token === token && !x.left);
    if (!p) return null;
    p.socketId = socketId;
    p.connected = true;
    p.disconnectedAt = null;
    // 断线重连：若正轮到他，把「掉线期间没挂上的回合倒计时」补回来，
    // 并撤掉掉线兜底的自动出手 —— 人回来了就重新等他本人操作。
    if (this.phase === 'playing' && this.currentPlayer() && this.currentPlayer().id === p.id) {
      this.ensureTurnTimer();
      this.scheduleAutoPlay();
    }
    this.maybeEndRestoreGrace();   // 真人都连齐了 → 立刻解除「重启后不代打」的窗口
    return p;
  }

  /**
   * 这条连接是否**还是**该玩家当前那条（socket.io 换连接时，旧连接的 disconnect 会晚到）。
   *
   * 为什么必须有这个判断：socket.io 每次重连都是**一条全新的连接**（新 socket.id），
   * 而 `attachSocket` 已经把它认成了玩家当前那条；可旧 socket 要等服务端 ping 超时（默认 20 秒）
   * 才会触发 disconnect —— 弱网重连、手机切后台、WiFi↔4G 切换、同 token 多开（同浏览器两个标签页）
   * 都会出现「新连接已经 join 完、旧连接的 disconnect 才到」。这时如果无脑标掉线，
   * 一个**还好好在线**的人会被打成掉线：
   *   · 界面上显示「💤 掉线」（state.players[].connected === false）；
   *   · `isManual()` 变 false → 游乐场开不了桌、回合倒计时不给他挂、AI 还会替他出手；
   *   · **房主身份被夺走** —— `hostId` 是动态 getter（取第一个「在线」真人），会顺延给下一个人。
   *
   * 返回 true = 这条就是当前连接（真掉线，该标）；false = 被新连接顶替过的旧连接（忽略）。
   * `p.socketId` 为空是理论上到不了的情况，保守返回 true —— 宁可漏放，不可漏标真掉线。
   */
  isCurrentSocket(playerId, socketId) {
    const p = this.getPlayer(playerId);
    if (!p) return false;
    if (!p.socketId) return true;
    return p.socketId === socketId;
  }

  markDisconnected(playerId, force = false) {
    const p = this.getPlayer(playerId);
    if (!p) return;
    p.connected = false;
    p.disconnectedAt = Date.now();

    if (force) {
      p.left = true;
      if (this.phase === 'lobby') {
        this.players = this.players.filter((x) => x.id !== playerId);
      } else {
        this.log(`${p.emoji} ${p.name} 退出了游戏，资产收归银行`, 'leave');
        this.bankrupt(p, 'bank', { reason: 'leave' });   // 主动退房不算「破产出局」，不弹气泡
      }
      this.log(`${p.name} 离开了房间`, 'leave');
    } else if (this.phase !== 'lobby') {
      this.log(`${p.emoji} ${p.name} 掉线了（自动托管）`, 'leave');
    }

    if (this.players.filter((x) => !x.left).length === 0) return 'empty';
    if (this.phase === 'playing') this.scheduleAutoPlay();   // 轮到掉线的他 → 起身自动接管
    return 'ok';
  }

  /** 清理长时间掉线的大厅玩家 */
  prune() {
    if (this.phase !== 'lobby') return;
    const now = Date.now();
    const before = this.players.length;
    this.players = this.players.filter(
      (p) => p.connected || !p.disconnectedAt || now - p.disconnectedAt < 90000
    );
    return before !== this.players.length;
  }

  kick(byId, targetId) {
    if (byId !== this.hostId) return;
    const p = this.getPlayer(targetId);
    if (!p) return;
    p.left = true;
    p.connected = false;
    this.clearListingsOf(targetId);
    this.clearTicketListingsOf(targetId);     // 🎫 车票挂牌一并下架
    if (this.phase === 'lobby') this.players = this.players.filter((x) => x.id !== targetId);
    this.log(`${p.name} 被房主请出了房间`, 'leave');
    // 被踢的人自己也别再留在这个房间：真人会自动退回首页，
    // 否则他的 socket 还在房里收广播，界面上却已经「没有我这个人」，只能干等。
    if (p.socketId) this.io.to(p.socketId).emit('kicked');
    // 关键：改完名单必须广播。原来这里没有 sendState()，客户端一直拿着旧名单，
    // 大厅里点「移除」看上去毫无反应（人机依旧留在列表上）。
    this.sendState();
  }

  setReady(playerId, ready) {
    const p = this.getPlayer(playerId);
    if (!p) return;
    p.ready = ready;
    this.sendState();
  }

  /* ---------------- 开局 ---------------- */

  start(byId) {
    if (byId !== this.hostId) return;
    if (this.phase !== 'lobby') return;
    this.players = this.players.filter((p) => !p.left);
    if (this.players.length < 2) return this.io.to(this.id).emit('toast', '至少需要 2 名玩家');
    // 开局随机洗座次（Fisher–Yates）。此前座次 = 进房顺序，而 turnIndex 从 0 起 →
    // 房主永远第一个行动。实测 8 人局里 1 号位胜率 15.6%、8 号位 10.4%（2 万局），
    // 也就是房主每局白拿 +3pp。洗一次就平均掉了，且不影响任何按 id 的逻辑。
    // 注意：洗的必须是 players 数组本身 —— 前端卡条、S.players[turnIndex] 全按数组下标取座次。
    for (let i = this.players.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.players[i], this.players[j]] = [this.players[j], this.players[i]];
    }
    this.phase = 'playing';
    this.turnIndex = 0;
    this.round = 1;
    this.board = BOARD.map(() => ({ owner: null, houses: 0, mortgaged: false, landmark: 0 }));
    this.listings = [];
    this.ticketListings = [];     // 🎫 车票挂牌不带进新一局
    this.landmarkListings = [];   // 🏛 地标凭证挂牌同样清空
    this.players.forEach((p) => {
      p.money = START_MONEY;
      p.pos = 0;
      p.jail = false;
      p.jailTurns = 0;
      p.jailCards = 0;
      p.parkTickets = 0;      // 🎫 车票不带进新一局
      p.landmarkCards = 0;    // 🏛 地标凭证同样从零开始
      p.bankrupt = false;
      p.ready = !!p.isBot;
      p.loan = null;
      p.shark = null;         // 🦈 高利贷也不带进新一局
    });
    this.log('🎲 游戏开始！祝各位好运', 'good');
    this.log(`🎲 座次已随机抽取：${this.currentPlayer() ? this.currentPlayer().name : '-'} 先手`, 'info');
    this.io.to(this.id).emit('game:start', { first: this.currentPlayer().id });
    this.sendState();
    this.startTurn();
  }

  restart(byId) {
    if (byId !== this.hostId) return;
    this.phase = 'lobby';
    this.pending = null;
    this.pot = 0;
    this.logs = [];
    this.listings = [];
    this.ticketListings = [];     // 🎫 车票挂牌一并清空
    this.landmarkListings = [];   // 🏛 地标凭证挂牌一并清空
    this.board = BOARD.map(() => ({ owner: null, houses: 0, mortgaged: false, landmark: 0 }));
    this.players = this.players.filter((p) => !p.left);
    this.players.forEach((p) => {
      p.money = START_MONEY; p.pos = 0; p.jail = false; p.jailTurns = 0;
      p.jailCards = 0; p.parkTickets = 0; p.landmarkCards = 0; p.bankrupt = false; p.ready = !!p.isBot; p.auto = false;
      p.loan = null; p.shark = null;
    });
    this.clearTimers();
    this.log('房间已重置，等待房主开始新的一局', 'info');
    this.sendState();
  }

  clearTimers() {
    if (this.timer) clearTimeout(this.timer);
    if (this.autoTimer) clearTimeout(this.autoTimer);
    if (this.buildTimer) clearTimeout(this.buildTimer);
    if (this.turnTimer) clearTimeout(this.turnTimer);
    if (this.gambleTimer) clearTimeout(this.gambleTimer);
    this.timer = null; this.autoTimer = null; this.buildTimer = null; this.turnTimer = null;
    this.gambleTimer = null;
    this.turnDeadline = null;
  }

  /* ---------------- 状态快照：扛过一次「发版 / 进程重启」 ----------------
     背景：房间全在内存里（server.js 的 `const rooms = new Map()`），进程一换就全没了 ——
     所以每次发版，正在打的对局都会直接卡死（玩家界面还挂着旧棋盘，点什么服务端都查无此房）。

     解法：把「可变状态」整套 dump 成 JSON 落盘，新进程起来先读盘重建房间，
     玩家靠手里的 token 自动重连回座位，对局从原处继续（详见 src/store.js）。

     两条铁律：
     1. **只 dump 状态，不 dump 句柄**。定时器 / socket 都是进程内的东西：重建后一律按
        绝对 deadline 重算剩余时间再排表（armAfterRestore），绝不把旧句柄带过来。
     2. **结构版本对不上就整份丢弃**。宁可让一局重开，也不要带着半套字段（比如少个 board）
        跑起来 —— 那种错会以「诡异的玩法 bug」形式冒出来，比直接重开难查十倍。
  */

  toSnapshot() {
    return {
      v: SNAPSHOT_VERSION,
      id: this.id,
      savedAt: Date.now(),
      phase: this.phase,
      createdAt: this.createdAt,
      // socketId 是进程内的连接句柄，重启后必然失效；connected 一律存 false，等玩家自己连回来。
      // token 必须留着 —— 那是玩家重连回座位的唯一凭据。
      players: this.players.map((p) => ({ ...p, socketId: null, connected: false })),
      board: this.board,
      turnIndex: this.turnIndex,
      round: this.round,
      dice: this.dice,
      pot: this.pot,
      pending: this.pending,          // build / gamble 自带绝对 deadline，可以直接重排
      doublesCount: this.doublesCount,
      canRollAgain: this.canRollAgain,
      logs: this.logs.slice(-60),
      chats: this.chats.slice(-60),
      turnDeadline: this.turnDeadline,
      turnMs: this.turnMs,
      turnStart: this.turnStart,
      turnExtends: this.turnExtends,
      autoTurnOnly: this.autoTurnOnly,
      listings: this.listings,
      ticketListings: this.ticketListings,
      landmarkListings: this.landmarkListings,
      difficulty: this.difficulty,
      settlingLoan: this.settlingLoan,
      mode: this.mode,
      gambleSeq: this.gambleSeq,
      deck: this.deck,                // 牌堆顺序也要存：不存的话重启后剩下的牌会重排，等于换了副牌
      deckTop: this.deckTop,
      gm: this.gm,
    };
    // 注意：这里返回的是活对象的引用，调用方必须**立刻** JSON.stringify（store.save 就是这么做的），
    // 否则之后发生的状态变化会渗进这份快照里。
  }

  /**
   * 从快照重建房间。io 由调用方注入（快照里没有、也不该有进程内对象）。
   * 这里**不排任何定时器** —— 重排交给 armAfterRestore()，因为它必须等 io / rooms 都装好之后再做。
   */
  static fromSnapshot(io, snap) {
    const r = new Room(snap.id, io);
    r.phase = snap.phase || 'lobby';
    r.createdAt = snap.createdAt || Date.now();
    r.players = (snap.players || []).map((p) => ({
      ...p,
      socketId: null,
      connected: false,               // 进程刚起来，谁都还没连上
      disconnectedAt: Date.now(),
    }));
    // 旧存档的格子没有 landmark 字段（v1 之前），补 0 —— 不补的话 rentOf 里要到处兜底
    r.board = (snap.board || r.board).map((c) => ({ ...c, landmark: c.landmark || 0 }));
    r.turnIndex = snap.turnIndex || 0;
    r.round = snap.round || 1;
    r.dice = snap.dice || [0, 0];
    r.pot = snap.pot || 0;
    r.pending = snap.pending || null;
    r.doublesCount = snap.doublesCount || 0;
    r.canRollAgain = !!snap.canRollAgain;
    r.logs = snap.logs || [];
    r.chats = snap.chats || [];
    r.turnDeadline = snap.turnDeadline || null;
    r.turnMs = snap.turnMs || TURN_MS;
    r.turnStart = snap.turnStart || 0;
    r.turnExtends = snap.turnExtends || 0;
    r.autoTurnOnly = snap.autoTurnOnly || null;
    r.listings = snap.listings || [];
    r.ticketListings = snap.ticketListings || [];
    r.landmarkListings = snap.landmarkListings || [];
    r.difficulty = snap.difficulty || DEFAULT_DIFFICULTY;
    r.settlingLoan = !!snap.settlingLoan;
    r.mode = snap.mode || DEFAULT_MODE;
    r.gambleSeq = snap.gambleSeq || 0;
    r.deck = snap.deck || [];
    r.deckTop = snap.deckTop || 0;
    r.gm = snap.gm || { dice: null, lock: false, byPlayer: {}, deck: null };
    // ⚠️ 最容易漏、也最致命的一条：busy 是「正在播动画，等定时器收尾」的标记。
    // 掉电那一刻如果正卡在动画中间，定时器跟着进程没了 —— busy 不清掉，这个房间此后
    // 谁也动不了（所有操作都被 busy 挡住）= 永久卡死。这里一律清零。
    r.busy = false;
    r.aiActing = false;
    return r;
  }

  /**
   * 重启后把「计时」重新接上。状态是死的，定时器必须按绝对 deadline 重算剩余时间再排。
   *
   * 关键：刚重启的头十几秒所有人都还没连回来（Socket.IO 重连要几百毫秒到几秒），
   * 这时候绝不能按「掉线托管」处理 —— 否则一开机 AI 就替真人把回合走了，玩家回来一脸懵。
   * 所以所有 deadline 一律**下限补时**到 graceMs 之后，再排表；到点那一刻人早就回来了，
   * 兜底逻辑看到的是「真人在线」，自然不会乱动。大家连齐了还会提前结束窗口。
   */
  armAfterRestore(graceMs = RESTORE_GRACE_MS) {
    const now = Date.now();
    this.restoreGraceUntil = now + graceMs;     // 这个窗口内不代打（见 scheduleAutoPlay）
    // 回合倒计时：下限补时（跟 ensureTurnTime 一个套路，turnMs 一起长，进度条比例才不会爆）
    if (this.turnDeadline && this.turnDeadline - now < graceMs) {
      this.turnDeadline = now + graceMs;
      this.turnMs = Math.max(this.turnMs, this.turnDeadline - this.turnStart);
    }
    // 面板自带 deadline 的只有 build / gamble（buy / jail / debt 都靠回合倒计时兜底）
    if (this.pending && this.pending.deadline && this.pending.deadline - now < graceMs) {
      this.pending.deadline = now + graceMs;
      this.pending.ms = Math.max(this.pending.ms || 0, graceMs);
    }
    if (this.phase !== 'playing') return;
    if (this.turnDeadline) this.armTurnTimeout();
    if (this.pending && this.pending.type === 'build') this.armBuildTimeout();
    if (this.pending && this.isCasinoPending(this.pending)) this.armGambleTimeout();
    this.scheduleAutoPlay();    // 机器人 / 托管 / 掉线的兜底：窗口内它只会把自己再排一次
  }

  /**
   * 重启后所有真人都连回来了 → 提前结束「重连窗口」，游戏立刻继续，不用干等到窗口自然过期。
   * 由 attachSocket 调用（返回是否真的提前结束了）。
   */
  maybeEndRestoreGrace() {
    if (!this.restoreGraceUntil || Date.now() >= this.restoreGraceUntil) return false;
    const humans = this.players.filter((p) => !p.left && !p.isBot);
    if (humans.length === 0 || humans.some((p) => !p.connected)) return false;
    this.restoreGraceUntil = null;
    this.scheduleAutoPlay();
    return true;
  }

  /* ---------------- 回合流程 ---------------- */

  startTurn() {
    this.clearTimers();
    if (this.phase !== 'playing') return;
    const p = this.currentPlayer();
    if (!p || p.bankrupt) { this.endTurn(); return; }
    this.dice = [0, 0];
    this.doublesCount = 0;
    this.canRollAgain = false;
    this.armTurnTimer();      // 真人手动回合挂倒计时（机器人 / 托管 / 掉线自动出手的不挂）

    if (p.jail) {
      this.pending = { type: 'jail', playerId: p.id };
      this.log(`🔒 ${p.name} 在监狱中，需要做出选择`, 'warn');
      this.sendState();
      this.scheduleAutoPlay();
      return;
    }
    this.pending = null;
    this.io.to(this.id).emit('turn', { playerId: p.id, round: this.round });
    this.sendState();
    this.scheduleAutoPlay();
  }

  /** 需要「自己点结束回合」的玩家：在线、非机器人、没开托管 */
  isManual(p) {
    return !!p && !p.isBot && !p.auto && p.connected && !p.bankrupt && !p.left;
  }

  /** 不能玩 21 点的原因（GM 台提示 / 战报用）。isManual(p) 为真时返回 null。 */
  whyNotPlayable(p) {
    if (!p) return '玩家不存在';
    if (p.left) return '已退出房间';
    if (p.bankrupt) return '已破产';
    if (p.isBot) return '是机器人（机器人不玩 21 点）';
    if (p.auto) return '开着托管';
    if (!p.connected) return '已掉线';
    return null;
  }

  /** 给真人挂上回合倒计时；机器人 / 托管 / 掉线玩家不挂（他们会自己收尾） */
  armTurnTimer() {
    if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
    this.turnDeadline = null;
    const p = this.currentPlayer();
    if (this.phase !== 'playing' || !this.isManual(p)) return;
    this.turnMs = TURN_MS;
    this.turnStart = Date.now();
    this.turnDeadline = this.turnStart + TURN_MS;
    this.armTurnTimeout();
  }

  /**
   * 回合没挂上倒计时（回合是在托管中 / 掉线时开始的），但玩家现在又变回手动了
   * （取消托管、断线重连回来）→ 把倒计时补上，否则操作栏看不到剩余时间、也没人兜底。
   */
  ensureTurnTimer() {
    if (this.turnDeadline) return false;
    const p = this.currentPlayer();
    if (this.phase !== 'playing' || !this.isManual(p)) return false;
    this.armTurnTimer();
    this.sendState();
    return true;
  }

  /** 按当前 turnDeadline 排到点回调（延时 / 补时之后都要重排一次） */
  armTurnTimeout() {
    if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
    if (!this.turnDeadline) return;
    const p = this.currentPlayer();
    const left = Math.max(0, this.turnDeadline - Date.now());
    this.turnTimer = setTimeout(() => {
      this.turnTimer = null;
      this.turnDeadline = null;
      if (this.phase !== 'playing') return;
      const cur = this.currentPlayer();
      if (!cur || !p || cur.id !== p.id) return;
      if (!this.isManual(cur)) { this.scheduleAutoPlay(); return; }   // 中途掉线 / 开了托管 → 交给自动兜底
      // 正在筹钱 → 由系统代为变卖兜底，而不是把回合连同欠款一起收走
      if (this.pending && this.pending.type === 'debt') { this.forceSettleDebt(cur); return; }
      // 正在游乐场牌桌 → 理论上走不到（牌桌期间回合倒计时是挂起的）；真撞上了就把牌桌收掉，
      // 再把回合倒计时补回来兜底，绝不能让 pending 挂着把回合卡死
      if (this.pending && this.isCasinoPending(this.pending)) {
        if (this.pending.type === 'poker') this.finishPoker();
        else if (this.pending.type === 'pick') { this.pending = null; this.sendState(); this.resumeTurnTimer(PANEL_GRACE_MS); }
        else this.finishGamble();
        return;
      }
      // 一次都没掷就想猬：不白白跳过他的回合，先让 AI 替他掷一把，再把剩下的事走完
      if (!this.dice[0]) {
        this.log(`⏳ ${cur.name} 回合超时，系统替他掷了骰子`, 'warn');
        this.fx({ type: 'toast', text: '回合超时，系统替你掷骰前进', kind: 'warn' });
        this.autoTurnOnly = cur.id;
        cur.auto = true;
        this.sendState();
        this.scheduleAutoPlay();
        return;
      }
      this.log(`⏳ ${cur.name} 回合超时，自动结束`, 'warn');
      this.fx({ type: 'toast', text: '回合超时，已自动结束', kind: 'warn' });
      this.endTurn();
    }, left);
  }

  /** 面板弹出时「补时」：保证本回合至少还剩 ms 毫秒，别面板刚出现就超时 */
  ensureTurnTime(ms) {
    if (!this.turnDeadline) return;                 // 没有倒计时（机器人 / 托管）就不管
    const want = Date.now() + ms;
    if (this.turnDeadline >= want) return;
    this.turnDeadline = want;
    this.turnMs = Math.max(this.turnMs, this.turnDeadline - this.turnStart);
    this.armTurnTimeout();
  }

  /* ---- 游乐场牌桌倒计时：与回合倒计时同一套机制，但独立走一份 ----
     牌桌期间回合倒计时要挂起 —— 两个表同时跑，玩家既要盯着牌桌又要盯着回合，
     而且回合到了会强行收走牌桌，体验很割裂。 */

  /** 挂起回合倒计时（牌桌接管计时） */
  suspendTurnTimer() {
    if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
    this.turnDeadline = null;
  }

  /** 牌桌散场后把回合倒计时补回来；托管 / 掉线的人不挂，交给自动兜底 */
  resumeTurnTimer(ms = PANEL_GRACE_MS) {
    if (this.phase !== 'playing') return;
    const p = this.currentPlayer();
    if (!this.isManual(p)) { this.scheduleAutoPlay(); return; }
    this.turnStart = Date.now();
    this.turnMs = ms;
    this.turnDeadline = this.turnStart + ms;
    this.armTurnTimeout();
  }

  /**
   * 牌桌倒计时：重挂一条**新的**绝对 deadline（等于往后刷）。
   * 只在「一段新阶段开始」时调用：开桌 / 下一把开注 / 发牌进要牌阶段 / 结算。
   * 下注阶段内的一切操作（改注 / 跟注 / 入座 / 回棋盘筹钱）都不碰它 ——
   * 那一段从开注起就是一条线跑完；要牌阶段仍按「有人操作就续命 25 秒」的活跃制走。
   */
  refreshGambleTimer(ms) {
    const g = this.pending;
    if (!g || !this.isCasinoPending(g)) return;
    g.ms = ms;
    g.deadline = Date.now() + ms;
    this.armGambleTimeout();
  }

  /** 按当前 g.deadline 重排到点兜底（延时之后也要重排一次，跟回合倒计时一个套路） */
  armGambleTimeout() {
    if (this.gambleTimer) { clearTimeout(this.gambleTimer); this.gambleTimer = null; }
    const g = this.pending;
    if (!g || !this.isCasinoPending(g) || !g.deadline) return;
    const left = Math.max(0, g.deadline - Date.now());
    this.gambleTimer = setTimeout(() => {
      this.gambleTimer = null;
      const cur = this.pending;
      if (this.phase !== 'playing' || !cur || cur !== g) return;
      if (cur.type === 'poker') return this.timeoutPoker();
      if (cur.type === 'pick') {
        // 选项目超时 → 默认开 21 点（保持老行为，别把人卡在选单里）
        const p = this.getPlayer(cur.ownerId);
        const tid = cur.tid;
        this.pending = null;
        this.clearGambleTimer();
        if (p) this.openGamble(p, tid);
        return;
      }
      this.timeoutGamble();
    }, left);
  }

  clearGambleTimer() {
    if (this.gambleTimer) { clearTimeout(this.gambleTimer); this.gambleTimer = null; }
  }

  scheduleAutoPlay() {
    if (this.autoTimer) { clearTimeout(this.autoTimer); this.autoTimer = null; }
    const p = this.currentPlayer();
    if (!p) return;

    // 刚重启的「重连窗口」内一律先不代打：人还在重连路上，AI 这一动手他就白丢一个回合。
    // 到点再重排一次；真人连齐了会提前结束窗口（maybeEndRestoreGrace），不用干等到过期。
    const wait = (this.restoreGraceUntil || 0) - Date.now();
    if (wait > 0) {
      this.autoTimer = setTimeout(() => { this.autoTimer = null; this.scheduleAutoPlay(); }, wait);
      return;
    }

    const isBot = !!p.isBot;
    const managed = !!p.auto;                                // 主动开启托管中的真人
    if (!isBot && p.connected && !managed) return;           // 在线且没托管 → 等他自己操作

    // 机器人像在思考，掉线的给够体面时间，主动托管的就快点替他走
    const delay = isBot ? rand(BOT_DELAY_MIN, BOT_DELAY_MAX)
      : managed ? MANAGED_DELAY : AUTO_PLAY_DELAY;
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null;
      const cur = this.currentPlayer();
      if (!cur || this.phase !== 'playing') return;
      if (cur.id !== p.id) return;
      if (!cur.isBot && cur.connected && !cur.auto) return;
      if (this.busy) { this.scheduleAutoPlay(); return; }   // 动画中，稍后再试
      if (!cur.isBot && !cur.auto) this.log(`⏱ ${cur.name} 掉线托管中，自动行动`, 'info');
      this.autoAct(cur);
    }, delay);
  }

  /**
   * 一键托管：交给 AI 替你打完（一直有效，直到你手动取消、或自己出手接管）。
   * 和「掉线兜底」的区别：掉线是系统 20 秒后兵助，托管是你主动要求立刻代打。
   */
  setAuto(playerId, on) {
    const p = this.getPlayer(playerId);
    if (!p || p.isBot || p.bankrupt || p.left) return;
    if (this.phase !== 'playing') return this.io.to(this.id).emit('toast', '对局开始后才能托管');
    const want = !!on;
    if (!!p.auto === want) return;
    p.auto = want;
    this.log(want ? `🛡 ${p.name} 开启了托管，交给 AI 代打`
      : `🎮 ${p.name} 取消托管，恢复手动操作`, 'info');
    if (!want) this.ensureTurnTimer();   // 取消托管 → 轮到自己时把回合倒计时补回来
    this.sendState();
    this.scheduleAutoPlay();    // 开启：轮到自己就立刻接手；取消：它会顺手清掉待触发的定时器
  }

  /**
   * 玩家自己出手 = 我回来了 → 顺手把托管关掉。
   * AI 代打期间内部也会调这些动作方法，所以用 aiActing 把「机器人的手」和「玩家的手」分开。
   */
  releaseAuto(playerId) {
    if (this.aiActing) return false;
    const p = this.getPlayer(playerId);
    if (!p || !p.auto) return false;
    p.auto = false;
    this.log(`🎮 ${p.name} 出手接管，托管已关闭`, 'info');
    this.ensureTurnTimer();     // 托管期间是不挂倒计时的，接管后把回合倒计时补回来
    this.sendState();
    return true;
  }

  async autoAct(p) {
    this.aiActing = true;      // 接下来这些动作是「AI 的手」，不算玩家接管
    try { return await this.autoActInner(p); }
    finally { this.aiActing = false; }
  }

  async autoActInner(p) {
    if (this.phase !== 'playing' || !p) return;
    // 防御：遗留的他人待办不应让当前回合卡死
    if (this.pending && this.pending.playerId !== p.id) this.pending = null;

    // 0) 正在筹钱（掉线兜底 / 托管中）→ 系统替他变卖，别让牌局卡在这儿
    if (this.pending && this.pending.type === 'debt' && this.pending.playerId === p.id) {
      return this.forceSettleDebt(p);
    }

    // 0.5) 已经掷过骰、没有待办、也不能再掷 → 该做的都做完了，收尾交回合
    if (!this.pending && !this.canRollAgain && this.dice[0] && !p.jail) {
      this.turnDeadline = null;
      return this.endTurn();
    }

    // 1) 监狱抉择：有卡用卡 → 付得起保释金就保释 → 否则赌一把
    if (this.pending && this.pending.type === 'jail' && this.pending.playerId === p.id) {
      if (p.jailCards > 0) return this.useJailCard(p.id);
      if (p.money >= JAIL_BAIL) return this.payJail(p.id);
      return this.rollInJail(p.id);
    }

    // 2) 购买决策
    if (this.pending && this.pending.type === 'buy' && this.pending.playerId === p.id) {
      return this.wantsBuy(p) ? this.buyProperty(p.id) : this.passProperty(p.id);
    }

    // 2.5) 落点加盖决策：只在落到的这块地上盖，最多连盖 buildsPerLandingOf 次
    //（地产 2 次，铁路/公用 1 次 —— 它们每级收益 ×2，连盖跳跃太大）
    if (this.pending && this.pending.type === 'build' && this.pending.playerId === p.id) {
      for (let i = 0; i < buildsPerLandingOf(BOARD[this.pending.tile]); i++) {
        if (!this.pending || this.pending.type !== 'build') break;    // build() 已收尾
        if (this.buildTimer) { clearTimeout(this.buildTimer); this.buildTimer = null; }
        const idx = this.pending.tile;
        if (!this.botShouldBuild(p, idx)) break;
        this.build(p.id, idx);
        await sleep(rand(250, 450));
        if (this.phase !== 'playing' || this.busy) return;
      }
      if (this.phase !== 'playing' || this.busy) return;
      if (!this.pending || this.pending.type !== 'build') return;   // build() 已收尾
      return this.passBuild(p.id);
    }

    // 3) 掷骰前：加盖只能在落点触发，这里只做赎回抵押这类常规经营
    if ((p.isBot || p.auto) && !this.busy && !this.pending && !p.jail) {
      this.botUnmortgage(p);
    }

    if (!this.busy) return this.rollDice(p.id);
  }

  /* ---------------- 机器人 AI ---------------- */

  /** 倾向系数：aggressive 更爱买地，cautious 更爱存钱；休闲档共用一套「陪玩」参数 */
  botTrait(p) {
    if (this.difficulty === 'casual') return CASUAL_TRAIT;
    const table = {
      // 加盖改成「只在重复落点、一次一栋」之后机会变少，
      // 现金底线跟着下调，否则机器人整局都盖不出房子、全场租金上不去
      aggressive: { appetite: 0.18, reserve: 0.65, buildReserve: 120, strategic: true },
      balanced:   { appetite: 0.0,  reserve: 1.0,  buildReserve: 200, strategic: true },
      cautious:   { appetite: -0.16, reserve: 1.45, buildReserve: 320, strategic: true }
    };
    return table[p.style] || table.balanced;
  }

  /** 这一档是否启用「抢关键地块」的策略规则（凑齐必买 / 卡对手 / 车站与公用事业优先） */
  botStrategic(p) {
    return this.botTrait(p).strategic !== false;
  }

  wantsBuy(p) {
    if (!this.pending || this.pending.type !== 'buy' || this.pending.playerId !== p.id) return false;
    const idx = this.pending.tile;
    const tile = BOARD[idx];
    const price = tile.price;
    if (p.money < price) return false;

    const t = this.botTrait(p);
    const strategic = t.strategic !== false;   // 休闲档关掉下面这些「抢关键地块」的硬规则

    if (strategic && tile.group) {
      // A. 买下就能立刻凑齐整组 → 砸锅卖铁也买
      const members = groupMembers(tile.group);
      const others = members.filter((i) => i !== idx);
      const mine = others.filter((i) => this.board[i].owner === p.id).length;
      const theirs = others.filter((i) => this.board[i].owner && this.board[i].owner !== p.id).length;
      if (mine === others.length) return true;
      // 「还差一块」必须**先有一块**才算数 —— 否则双地块组（老城 桂林 / 丽江）在自己一块都没有时
      // 也会满足 mine === others.length - 1（0 === 0），变成 100% 必买。
      if (mine > 0 && mine === others.length - 1 && theirs === 0) return true;
      // B. 别人快凑齐了 → 抢下来卡他
      if (theirs === others.length) return p.money >= price + 120;
    }

    // C. 保留现金底线
    const reserve = Math.round(price * t.reserve * 0.6 + 60);
    if (p.money - price < reserve) return false;

    // D. 车站很值钱，优先拿（同属「抢关键地块」，休闲档一并关掉）
    if (strategic) {
      if (tile.type === 'railroad') {
        const owned = this.board.filter((c, i) => BOARD[i].type === 'railroad' && c.owner === p.id).length;
        if (owned >= 1 && p.money - price >= 100) return true;
      }
      if (tile.type === 'utility' && p.money - price >= 220) return true;
    }

    // E. 越靠棋盘后端的地段越优质 → 购买意愿越高
    const value = idx >= 31 ? 0.9 : idx >= 16 ? 0.75 : 0.6;
    const appetite = value + t.appetite;
    return Math.random() < appetite;
  }

  /**
   * 机器人要不要在落点的这块地上加盖一栋：留足现金底线。
   * 休闲档额外带 buildChance（0~1，缺省 = 1）—— 钱够了也要再掷一次决心，
   * 这样它「盖房欲望偏低」而不是「有钱就一定要盖」。
   */
  botShouldBuild(p, idx) {
    if (!this.canBuild(p, idx)) return false;
    const t = this.botTrait(p);
    const cost = buildCostOf(BOARD[idx]);
    if (p.money - cost < t.buildReserve) return false;
    if (t.buildChance != null && Math.random() >= t.buildChance) return false;
    return true;
  }

  /** 机器人有点闲钱时会赎回抵押的地产 */
  botUnmortgage(p) {
    const t = this.botTrait(p);
    this.board.forEach((cell, i) => {
      if (cell.owner !== p.id || !cell.mortgaged) return;
      const cost = redeemPrice(BOARD[i].price);
      if (p.money - cost >= t.buildReserve + 200) this.unmortgage(p.id, i);
    });
  }

  /** 机器人的碎碎念（带频控，避免刷屏） */
  botTalk(p, lines) {
    const now = Date.now();
    if (now - (p.chatter || 0) < 25000) return;
    p.chatter = now;
    const text = Array.isArray(lines) ? lines[Math.floor(Math.random() * lines.length)] : lines;
    this.chat(p.id, text);
  }

  nextIndex(from = this.turnIndex) {
    const n = this.players.length;
    for (let step = 1; step <= n; step++) {
      const i = (from + step) % n;
      const p = this.players[i];
      if (p && !p.bankrupt && !p.left) return i;
    }
    return from;
  }

  endTurn() {
    if (this.phase !== 'playing') return;
    if (this.settlingLoan) return;      // 贷款到期正在强制结清，等它跑完再推进
    this.clearAutoTurnOnly();
    this.pending = null;
    this.canRollAgain = false;

    // 🏦 银行贷款：在「这个人的回合结束」时计一次息；满 BANK_TERMS 次即到期强制结清
    // 🦈 高利贷：同样在回合末走一格倒计时（它不计息，只数还剩几个回合）
    // 两档互斥，所以这里最多只会命中一个分支。
    const ending = this.currentPlayer();
    if (ending && !ending.bankrupt) {
      if (ending.shark) {
        if (this.accrueShark(ending)) { this.settleLoanDue(ending, 'shark'); return; }
      } else if (ending.loan) {
        if (this.accrueLoanInterest(ending)) { this.settleLoanDue(ending, 'bank'); return; }
      }
    }

    this.advanceTurn();
  }

  /** 把回合交给下一个人（原 endTurn 的后半段） */
  advanceTurn() {
    if (this.phase !== 'playing') return;
    if (this.checkGameOver()) return;
    const prev = this.turnIndex;
    const nxt = this.nextIndex(prev);
    if (nxt <= prev || nxt === 0) this.round++;
    this.turnIndex = nxt;
    this.startTurn();
  }

  /**
   * 贷款到期（银行 / 高利贷共用，靠 kind 区分）：现金够就直接扣掉，不够时 ——
   * - **真人手动玩家**：挂成「到期」催缴单，交给他自己抵押 / 拆房 / 挂牌筹钱
   *   （和租金 / 税付不起时完全一致，系统一根手指都不碰他的地）；
   * - 人机 / 托管中 / 掉线玩家：沿用自动变卖兜底。
   * 结清（或破产）之后才把回合推进下去。
   */
  async settleLoanDue(p, kind = 'bank') {
    const debt = kind === 'shark' ? p.shark : p.loan;
    if (!debt) { this.advanceTurn(); return; }   // 双保险：债务已被别处结掉时别把回合卡住
    this.settlingLoan = true;
    this.busy = true;
    this.sendState();
    // 真人手动且现金不足 → 这笔账交给他自己处理，不做自动变卖
    const deferToPlayer = this.isManual(p) && p.money < debt.amount;
    try {
      if (!deferToPlayer) await this.forceRepayLoan(p, kind);
    } finally {
      this.busy = false;
      this.settlingLoan = false;
    }
    if (deferToPlayer) {
      // 注意必须在 busy 复位**之后**再挂单：否则前端会一直停在「结算中…」，
      // 筹钱面板根本渲染不出来（busy 的判定排在面板前面）。
      this.openLoanDebt(p, kind);
      return;
    }
    this.sendState();
    this.advanceTurn();
  }

  /**
   * 贷款到期但现金不足（真人手动专用）→ 挂成一笔待办。
   * 注意 `endTurn()` 进来时 `turnDeadline` 已经被清空（回合是靠它自然结束的），
   * 所以这里必须**手动重新挂上倒计时**，否则 `ensureTurnTime()` 会直接跳过 ——
   * 那样这笔债就永远没有超时兜底，挂机的玩家能把整局卡死。
   */
  openLoanDebt(p, kind = 'bank') {
    const shark = kind === 'shark';
    const amount = shark ? p.shark.amount : p.loan.amount;
    this.pending = {
      type: 'debt',
      playerId: p.id,
      title: shark ? '需偿还 🦈 高利贷' : '需偿还 🏦 银行贷款',
      ows: [{
        toKind: 'bank', toId: null,
        toName: shark ? '高利贷（到期）' : '银行（贷款到期）',
        toEmoji: shark ? '🦈' : '🏦',
        amount,
      }],
      owe: amount,
      notices: [],
      loanDue: !shark,
      sharkDue: shark,
    };
    this.turnStart = Date.now();
    this.turnMs = PANEL_GRACE_MS;
    this.turnDeadline = Date.now() + PANEL_GRACE_MS;
    this.armTurnTimeout();
    const what = shark ? '高利贷' : '贷款';
    this.log(`⏰ ${p.name} 的${what}到期，需偿还 ¥${amount} —— 请自行抵押 / 拆房 / 挂牌筹钱`, 'warn');
    this.fx({ type: 'toast', text: `${shark ? '🦈' : '🏦'} ${what}到期，需偿还 ¥${amount}`, kind: 'warn' });
    this.notifyDeed(shark ? 'sharkDue' : 'loanDue', p, null, { amount });
    this.sendState();
  }

  /**
   * 一笔「挂起的欠款」处理完毕后的收尾：
   * - 平常的欠款（租金 / 税 / 卡）→ 回到本回合继续；
   * - 贷款到期的催缴单，或玩家在这一笔里直接破产 → 把回合推进下去。
   */
  afterDebt(d) {
    if (!d) { this.scheduleAutoPlay(); return; }
    const p = this.getPlayer(d.playerId);
    if (d.loanDue || d.sharkDue || (p && p.bankrupt)) this.advanceTurn();
    else this.scheduleAutoPlay();
  }

  /** 超时兜底的临时托管只作用于「这一个回合」，交回合时把它摘掉 */
  clearAutoTurnOnly() {
    if (!this.autoTurnOnly) return;
    const p = this.getPlayer(this.autoTurnOnly);
    if (p && p.auto) p.auto = false;
    this.autoTurnOnly = null;
  }

  checkGameOver() {
    const alive = this.alivePlayers();
    if (alive.length <= 1 && this.players.length >= 2) {
      this.phase = 'ended';
      this.listings = [];
      this.ticketListings = [];     // 🎫 终局：车票挂牌一并下架
      this.landmarkListings = [];   // 🏛 终局：地标凭证挂牌一并下架
      this.clearTimers();
      const winner = alive[0];
      this.log(winner ? `🏆 ${winner.emoji} ${winner.name} 成为最后的地产大亨！` : '游戏结束', 'good');
      this.io.to(this.id).emit('game:over', winner ? { id: winner.id, name: winner.name } : null);
      this.sendState();
      return true;
    }
    return false;
  }

  /* ---------------- 掷骰 ---------------- */

  /**
   * 取一对骰子点数。🎛 GM 台设过点数就用它，优先级：
   *   1. 针对该玩家的指定（gm.byPlayer[p.id]）
   *   2. 全员指定（gm.dice，任何人掷都吃）
   * - lock=true  → 每次都掷这个（方便反复测同一落点）
   * - lock=false → 只生效一次，用完清空回到随机
   */
  rollPair(p) {
    const g = this.gm;
    const one = (v) => Math.min(6, Math.max(1, Math.round(v) || 1));
    const own = p && g.byPlayer && g.byPlayer[p.id];
    if (own && own.d) {
      const [a, b] = own.d;
      if (!own.lock) delete g.byPlayer[p.id];
      return [one(a), one(b)];
    }
    if (g.dice) {
      const [a, b] = g.dice;
      if (!g.lock) g.dice = null;
      return [one(a), one(b)];
    }
    return [rnd(6), rnd(6)];
  }

  async rollDice(playerId) {
    this.releaseAuto(playerId);
    if (this.phase !== 'playing' || this.busy) return;
    const p = this.getPlayer(playerId);
    if (!p || p.id !== this.currentPlayer()?.id) return;
    if (this.pending || p.jail) return;
    // 一回合只能掷一次，除非掷出双数拿到「再掷一次」
    if (this.dice[0] && !this.canRollAgain) return;
    await this.doRoll(p, false);
  }

  async rollInJail(playerId) {
    this.releaseAuto(playerId);
    if (this.phase !== 'playing' || this.busy) return;
    const p = this.getPlayer(playerId);
    if (!p || p.id !== this.currentPlayer()?.id || !p.jail) return;
    this.busy = true;
    const [d1, d2] = this.rollPair(p);
    this.dice = [d1, d2];
    this.pending = null;
    this.fx({ type: 'dice', values: [d1, d2], playerId: p.id });
    this.log(`${p.name} 在监狱中掷出 ${d1} + ${d2}`, 'dice');
    await sleep(DICE_MS);

    if (d1 === d2) {
      p.jail = false;
      p.jailTurns = 0;
      this.log(`🔓 ${p.name} 掷出双数，成功出狱并前进 ${d1 + d2} 格`, 'good');
      this.notifyDeed('jailout', p, null, { how: 'double', steps: d1 + d2 });
      await this.movePlayer(p, d1 + d2);
      await this.resolveLanding(p, [d1, d2]);
      this.busy = false;
      this.finishTurnIfReady(false);
      return;
    }

    p.jailTurns++;
    if (p.jailTurns >= 3) {
      this.log(`💸 ${p.name} 关满三回合，强制缴纳保释金 ¥${JAIL_BAIL}`, 'warn');
      // 强制保释走自动路径：这个小额扣款不打断「出狱 → 前进 → 结算」的整套流程
      await this.payTo(p, 'pot', JAIL_BAIL, { force: true });
      p.jail = false;
      p.jailTurns = 0;
      if (!p.bankrupt) this.notifyDeed('jailout', p, null, { how: 'forced', amount: JAIL_BAIL });
      await this.movePlayer(p, d1 + d2);
      await this.resolveLanding(p, [d1, d2]);
      this.busy = false;
      this.finishTurnIfReady(false);
      return;
    }

    this.log(`${p.name} 未能掷出双数，继续蹲监狱（${p.jailTurns}/3）`, 'warn');
    this.busy = false;
    this.endTurn();
  }

  async doRoll(p, isJail) {
    this.busy = true;
    this.canRollAgain = false;
    const [d1, d2] = this.rollPair(p);
    this.dice = [d1, d2];
    this.fx({ type: 'dice', values: [d1, d2], playerId: p.id });
    this.log(`🎲 ${p.name} 掷出 ${d1} + ${d2} = ${d1 + d2}`, 'dice');
    await sleep(DICE_MS);

    const isDouble = d1 === d2;
    if (isDouble) this.doublesCount++;

    if (this.doublesCount >= 3) {
      this.log(`🚨 ${p.name} 连续三次掷出双数，被送进监狱！`, 'bad');
      this.fx({ type: 'shake' });
      await sleep(400);
      await this.goToJail(p, 'triple');
      this.busy = false;
      this.endTurn();
      return;
    }

    const jailed = await this.movePlayer(p, d1 + d2);
    if (!jailed) await this.resolveLanding(p, [d1, d2]);
    this.busy = false;
    this.finishTurnIfReady(isDouble && !p.jail);
  }

  finishTurnIfReady(canRollAgain) {
    if (this.phase !== 'playing') return;
    if (canRollAgain) this.canRollAgain = true;
    if (this.pending) {
      this.sendState();
      this.scheduleAutoPlay();
      return;
    }
    if (this.canRollAgain) {
      const p = this.currentPlayer();
      this.log(`✨ ${p.name} 掷出双数，可以再掷一次`, 'good');
      this.fx({ type: 'extraRoll', playerId: p.id });
      this.sendState();
      this.scheduleAutoPlay();
      return;
    }
    // 该做的都做完了 → 回合改由玩家自己点「结束回合」收尾
    // （机器人 / 托管 / 掉线玩家没这个耐心，仍然自动交回合）
    const p = this.currentPlayer();
    if (this.isManual(p)) { this.sendState(); return; }
    this.endTurn();
  }

  /**
   * 玩家点「结束回合」：掷完骰子之后随时都能结束 —— 还在犹豫买不买、落点结算完、
   * 不想再掷第二次都行。带着未处理的买地 / 加盖待办结束时，视为放弃那件事。
   * 本回合一次骰子都没掷时不允许结束（要跳过整回合，请用「托管」）。
   */
  manualEndTurn(playerId) {
    this.releaseAuto(playerId);
    if (this.phase !== 'playing') return;
    const p = this.currentPlayer();
    if (!p || p.id !== playerId || p.isBot) return;
    if (this.busy) return this.io.to(this.id).emit('toast', '正在结算，稍等一下');
    if (!this.dice[0]) return this.io.to(this.id).emit('toast', '先掷一次骰子，才能结束回合');
    // 还欠着钱就走人？不行 —— 先付清，或者点「宣告破产」
    if (this.pending && this.pending.type === 'debt') {
      return this.io.to(this.id).emit('toast', `先结清 ¥${this.pending.owe} 的欠款（或宣告破产）`);
    }

    if (this.pending && this.pending.type === 'buy') this.log(`${p.name} 不买了，结束了回合`, 'info');
    else if (this.pending && this.pending.type === 'build') this.log(`${p.name} 不再加盖，结束了回合`, 'info');
    else if (this.pending && this.pending.type === 'gamble') {
      // 21 点玩到一半点「结束回合」= 全员自动停牌（本金照牌面结算，不凭空吞掉），然后散场
      const g = this.pending;
      if (g.phase === 'play') {
        for (const s of g.seats) if (!s.stood) s.stood = true;
        this.checkGambleTable();
      }
      this.log(`${p.name} 收摊离开了游乐场，结束了回合`, 'info');
      this.closeGambleTable();
    }
    else if (this.pending && this.pending.type === 'poker') {
      // 德州玩到一半点「结束回合」= 直接收摊（没打完的池子按当前输赢不结算，
      // 因为已经投进池子的筹码是真实扣掉的 —— 这里只关桌，不再派彩）
      this.log(`${p.name} 收摊离开了德州牌桌，结束了回合`, 'info');
      this.closePokerTable();
    }
    else if (this.canRollAgain) this.log(`${p.name} 放弃再掷一次，结束了回合`, 'info');
    else this.log(`${p.name} 结束了回合`, 'info');

    this.turnDeadline = null;
    this.endTurn();
  }

  /**
   * 延时：把本回合的倒计时往后推 TURN_EXTEND_MS。
   * 可以反复点按，次数不限 —— 想多想想就一直点。
   */
  extendTurn(playerId) {
    if (this.phase !== 'playing') return;
    const p = this.currentPlayer();
    if (!p || p.id !== playerId || p.isBot) return;
    if (!this.turnDeadline) return;                 // 没有倒计时就没什么可延的
    if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
    this.turnDeadline += TURN_EXTEND_MS;
    this.turnMs = Math.max(this.turnMs, this.turnDeadline - this.turnStart);
    this.turnExtends = (this.turnExtends || 0) + 1;
    this.log(`⏳ ${p.name} 延时 ${Math.round(TURN_EXTEND_MS / 1000)} 秒（第 ${this.turnExtends} 次）`, 'info');
    this.armTurnTimeout();
    this.sendState();
  }

  /* ---------------- 移动 ---------------- */

  /** 返回是否因为「入狱格」而中断后续结算 */
  async movePlayer(p, steps) {
    const path = [];
    for (let k = 0; k < steps; k++) path.push((p.pos + k + 1) % 40);
    p.pos = path[path.length - 1];
    this.fx({ type: 'move', playerId: p.id, path });
    await sleep(path.length * HOP_MS + 260);

    // 途中经过起点。注意：落点正好是起点时不在这里发钱，
    // 统一交给 resolveLanding 的 case 'go' 处理，避免两处重复结算。
    const goAt = path.indexOf(0);
    if (goAt >= 0 && goAt !== path.length - 1) {
      p.money += 200;
      this.fx({ type: 'money', playerId: p.id, amount: 200 });
      this.fx({ type: 'toast', text: `${p.name} 经过起点，领取 ¥200`, kind: 'good' });
      this.log(`💰 ${p.name} 经过起点，领取 ¥200`, 'good');
    }
    return false;
  }

  async moveTo(p, target, { collectGo = true } = {}) {
    const cur = p.pos;
    const steps = (target - cur + 40) % 40 || 40;
    const path = [];
    for (let k = 0; k < steps; k++) path.push((cur + k + 1) % 40);
    p.pos = target;
    this.fx({ type: 'move', playerId: p.id, path });
    await sleep(path.length * HOP_MS + 260);
    // 同 movePlayer：只有「路过」在这里发钱，正停在起点交给 resolveLanding
    const goAt = path.indexOf(0);
    if (collectGo && goAt >= 0 && goAt !== path.length - 1) {
      p.money += 200;
      this.fx({ type: 'money', playerId: p.id, amount: 200 });
      this.log(`💰 ${p.name} 经过起点，领取 ¥200`, 'good');
    }
  }

  /**
   * 后退：一格一格倒着走。
   * 绝不能借道 moveTo —— 它只会向前算步数，从 5 退到 2 会被算成「前进 37 格」，
   * 于是棋子绕过起点逛了大半张盘才落到目标格（用户反馈过这个）。
   * 后退一律不发「经过起点」的 ¥200（起点钱只在向前经过时给）。
   */
  async moveBack(p, steps) {
    const path = [];
    for (let k = 0; k < steps; k++) path.push((p.pos - k - 1 + 40) % 40);
    p.pos = path[path.length - 1];
    this.fx({ type: 'move', playerId: p.id, path });
    await sleep(path.length * HOP_MS + 260);
  }

  /** reason：怎么进去的 —— 'tile' 踩到「去监狱」/ 'triple' 连掷三次双数 / 'card' 命运卡 */
  async goToJail(p, reason = 'tile') {
    p.pos = 10;
    p.jail = true;
    p.jailTurns = 0;
    p.doublesCount = 0;
    this.fx({ type: 'move', playerId: p.id, path: [10], teleport: true });
    await sleep(500);
    this.log(`🔒 ${p.name} 被送进监狱`, 'bad');
    this.notifyDeed('jail', p, null, { reason });
  }

  sendToTileDirect(p, target) {
    p.pos = target;
    this.fx({ type: 'move', playerId: p.id, path: [target], teleport: true });
  }

  /**
   * 「最近」类动态目标（机会卡的铁路 / 公用事业）：顺行进方向（只向前、不后退）
   * 找最近的一格 —— 与 moveTo 的步数口径保持一致。
   * 早先这张卡写死「前进到京广铁路（5 号）」，玩家站在机会 7 时会被 moveTo 算成
   * 「向前 38 格」绕大半张盘过去，与牌面的「最近」二字对不上。
   * 从下一格开始找，最多绕一圈；找不到时返回原位（理论上不会发生）。
   * @param {number} cur  当前格下标
   * @param {string} type 目标格类型（'railroad' / 'utility'）
   * @returns {number} 目标格下标
   */
  nearestAhead(cur, type) {
    for (let k = 1; k <= 40; k++) {
      const i = (cur + k) % 40;
      if (BOARD[i].type === type) return i;
    }
    return cur;
  }

  /**
   * 把「最近」类动态牌的目标格算出来（幂等：已经算过就直接沿用）。
   * 只写 `card.to`，不改 `card.text` —— 牌面的原始文案要留给展示层拼地名，
   * 改文案会让「同一张牌被算两次 → 地名拼两遍」。
   */
  fillNearestCard(p, card) {
    if (!card || card.type !== 'nearest') return card;
    if (card.to == null) card.to = this.nearestAhead(p.pos, card.kind);
    return card;
  }

  /** 展示用文案：动态目标牌把真实地名拼进卡面，玩家不必等棋子停下才知道去哪 */
  cardTextFor(card) {
    return card.type === 'nearest' && card.to != null
      ? `${card.text}「${BOARD[card.to].name}」`
      : card.text;
  }

  /* ---------------- 落点结算 ---------------- */

  async resolveLanding(p, dice) {
    if (this.phase !== 'playing') return;
    const tile = BOARD[p.pos];
    const cell = this.board[p.pos];

    switch (tile.type) {
      case 'go':
        // 起点停靠：「路过」已由 movePlayer / moveTo 结算，这里只补「正好停上来」那一步。
        // 骰子精准踩中起点应当和路过一样拿钱，这是全盘唯一一处发起点钱的地方。
        p.money += 200;
        this.fx({ type: 'money', playerId: p.id, amount: 200 });
        this.fx({ type: 'toast', text: `${p.name} 停在起点，领取 ¥200`, kind: 'good' });
        this.log(`💰 ${p.name} 停在起点，领取 ¥200`, 'good');
        break;

      case 'property':
      case 'railroad':
      case 'utility': {
        if (cell.owner === null) {
          // 无论买不买得起都弹面板：现金不足时买下按钮置灰，
          // 玩家可以先去抵押地产筹钱，回来再买（这是「手动结束回合」的主要用途）
          const affordable = p.money >= tile.price;
          this.pending = { type: 'buy', playerId: p.id, tile: p.pos, price: tile.price, name: tile.name };
          this.ensureTurnTime(PANEL_GRACE_MS);
          this.log(
            affordable
              ? `${p.name} 可以购买「${tile.name}」，售价 ¥${tile.price}`
              : `${p.name} 现金不足以购买「${tile.name}」（售价 ¥${tile.price}），可先抵押地产筹钱`,
            affordable ? 'action' : 'warn'
          );
        } else if (cell.owner === p.id) {
          // 回到自己的地皮 → 可以加盖：地产建房（满 4 栋升旅馆）、铁路扩能、公用扩容
          // 盖不动照样弹面板：钱不够给「抵押筹钱」入口、同街区不均衡就说清该先盖哪一块。
          // 以前只在战报写一行「现金不足」然后静默跳过，玩家会以为「回到自己地皮没反应」是 bug。
          if (canBuildOn(tile) && !cell.mortgaged && cell.houses < maxLevelOf(tile)) {
            this.offerBuild(p, p.pos, 0, this.buildBlockReason(p, p.pos));
          } else {
            this.log(`${p.name} 回到自己的地产「${tile.name}」`, 'info');
          }
        } else if (cell.mortgaged) {
          this.log(`「${tile.name}」正在抵押中，免收租金`, 'info');
        } else {
          const owner = this.getPlayer(cell.owner);
          if (!owner || owner.bankrupt) break;
          // 在押期间名下地产一律收不到租 —— 进监狱的代价更重
          if (owner.jail) {
            this.log(`🔒 ${owner.name} 正在监狱中，「${tile.name}」本回合免收过路费`, 'info');
            break;
          }
          const rent = calcRent(p.pos, this, dice);
          this.log(`🏠 ${p.name} 停在 ${owner.name} 的「${tile.name}」，支付租金 ¥${rent}`, 'rent');
          // 现金不够 → 挂成筹钱待办，收租气泡等付清时再补（notice 先寄在里面）
          await this.payTo(p, owner, rent, {
            notice: {
              kind: 'rent',
              tile: p.pos,
              extra: { amount: rent, ownerName: owner.name, ownerEmoji: owner.emoji },
            },
          });
          if (this.pending && this.pending.type === 'debt') break;
          // 付得起才播报；付到破产时只留「破产出局」那张，不重复刷屏
          if (!p.bankrupt) {
            this.notifyDeed('rent', p, p.pos, {
              amount: rent,
              ownerName: owner.name,
              ownerEmoji: owner.emoji,
            });
          }
        }
        break;
      }

      case 'tax': {
        this.log(`🧾 ${p.name} 缴纳${tile.name} ¥${tile.amount}`, 'warn');
        await this.payTo(p, 'pot', tile.amount, {
          notice: { kind: 'tax', tile: p.pos, extra: { amount: tile.amount, taxName: tile.name } },
        });
        if (this.pending && this.pending.type === 'debt') break;   // 付不起 → 缴税气泡等付清时再补
        if (!p.bankrupt) this.notifyDeed('tax', p, p.pos, { amount: tile.amount, taxName: tile.name });
        break;
      }

      case 'chance':
      case 'chest': {
        // 🚌 命运的发财车按玩家贫富动态加权（越穷越容易抽到）；机会始终等权。
        const isChest = tile.type === 'chest';
        const card = isChest ? drawChest(this.parkBusWeightOf(p)) : drawChance();
        // 「最近铁路 / 最近公用事业」是动态目标牌：先按当前位置算出真实落点，
        // 再把地名拼进卡面，玩家才会在弹窗一眼看到被送去哪一条。
        this.fillNearestCard(p, card);
        const shown = this.cardTextFor(card);
        this.fx({ type: 'card', deck: tile.type, text: shown });
        this.log(`${isChest ? '📦 命运' : '🎴 机会'}：${shown}`, 'card');
        await sleep(CARD_MS);
        await this.applyCard(p, card);
        break;
      }

      case 'gotojail':
        await this.goToJail(p, 'tile');
        break;

      case 'parking':
        await this.landParking(p);
        break;

      case 'jail':
        this.log(`${p.name} 只是路过监狱，喝杯茶`, 'info');
        break;
    }
  }

  /* ---------------- 第 20 格：免费停车 / 游乐场 21 点 ---------------- */

  async landParking(p) {
    if (this.mode === 'classic') {
      if (this.pot > 0) {
        const amount = this.pot;
        this.pot = 0;
        p.money += amount;
        this.fx({ type: 'money', playerId: p.id, amount });
        this.log(`🅿️ ${p.name} 在免费停车拿走奖池 ¥${amount}！`, 'good');
        this.notifyDeed('jackpot', p, p.pos, { amount });
      } else {
        this.log(`${p.name} 在免费停车休息一下`, 'info');
      }
      return;
    }
    // 🎡 第 20 格现在挂着两种游乐项目：先让踩中的人挑（见 openCasino / pickCasino）
    this.openCasino(p);
  }

  /**
   * 🎫 使用「游乐场车票」：把当前回合玩家送进游乐场开一张 21 点牌桌。
   *
   * 口径（2026-10-05 用户确认）：**只能在自己回合、还没掷骰、且没有未处理待办时**点。
   * 用过之后本回合就算「已经行动」—— 把 dice 置成非零（和 GM 开桌同一招），
   * 掷骰按钮随之变灰，牌桌散场后点「结束回合」收尾。
   * 一路走过去是有动画的（和命运卡的「发财车」一致），路过起点照发 ¥200。
   */
  async useParkTicket(playerId) {
    this.releaseAuto(playerId);
    if (this.phase !== 'playing' || this.busy) return;
    const p = this.getPlayer(playerId);
    const cur = this.currentPlayer();
    if (!p || !cur || p.id !== cur.id) {
      return this.io.to(this.id).emit('toast', '只能在自己回合使用游乐场车票');
    }
    if (!(p.parkTickets > 0)) return this.io.to(this.id).emit('toast', '你没有游乐场车票');
    if (p.jail) return this.io.to(this.id).emit('toast', '在监狱里用不了车票');
    if (this.pending) return this.io.to(this.id).emit('toast', '先把当前待办处理完，再用游乐场车票');
    if (this.dice[0]) return this.io.to(this.id).emit('toast', '本回合已经掷过骰子了 —— 车票要在掷骰前用');

    p.parkTickets--;
    this.busy = true;
    this.pending = null;
    this.dice = [1, 1];                     // 车票代替了这次掷骰 → 本回合不能再掷骰
    this.log(`🎫 ${p.name} 使用游乐场车票，直奔游乐场！`, 'action');
    this.sendState();
    if (p.pos !== 20) await this.moveTo(p, 20, { collectGo: true });   // 已经站在游乐场上就不绕圈了
    await this.resolveLanding(p, this.dice);
    this.busy = false;
    this.sendState();
    this.finishTurnIfReady(false);
  }

  /**
   * 🏛 使用地标凭证：给一块自己名下的地 +1 层，过路费 ×2（**可反复叠加，无上限**）。
   *
   * 口径（2026-10-18 用户拍板）：
   * - **自己回合内任意时刻**都能用，不要做成「踩到那块地才能用」——
   *   踩地触发会严重偏袒地主：18 块地的人每轮必然踩到自己地（7×18/40≈3.2 次），
   *   只有 1 块地的人平均 5.7 轮才踩到一次，卡在穷人手里等于废纸；
   * - **加盖会把层数清零**（视同拆掉地标重建），所以最优解自然会变成「先盖满旅馆、再立地标」；
   * - 抵押中的地块不能立地标（抵押地本来就免租，叠层数毫无意义）；
   * - 卡片**不折现**（2026-10-18 用户明确要求）：没地就留着 / 自己想办法。
   */
  useLandmarkCard(playerId, idx) {
    this.releaseAuto(playerId);
    if (this.phase !== 'playing' || this.busy) return;
    const p = this.getPlayer(playerId);
    if (!p || p.bankrupt || p.left) return;
    if (!this.canManageAssets(p)) {
      return this.io.to(this.id).emit('toast', '只能在自己回合使用地标凭证');
    }
    if (!(p.landmarkCards > 0)) {
      return this.io.to(this.id).emit('toast', '你没有地标凭证');
    }
    const i = Math.round(Number(idx));
    const tile = BOARD[i];
    const cell = this.board[i];
    if (!tile || !cell || !canBuildOn(tile)) {
      return this.io.to(this.id).emit('toast', '这块地不能设立地标');
    }
    if (cell.owner !== p.id) {
      return this.io.to(this.id).emit('toast', '只能给自己的地块设立地标');
    }
    if (cell.mortgaged) {
      return this.io.to(this.id).emit('toast', '抵押中的地块要先赎回，才能设立地标');
    }
    // 🚄 铁路 / ⚡ 公用事业的地标封顶 2 层：它们合占 6/40 格、踩中率 14.7%，
    // 无上限会让「频率 × 倍率」盖过地产。地产保持无上限（LANDMARK_MAX_LEVEL 只是防溢出）。
    const cap = tile.type === 'property' ? LANDMARK_MAX_LEVEL : RAIL_LANDMARK_MAX;
    if ((cell.landmark || 0) >= cap) {
      return this.io.to(this.id).emit('toast',
        tile.type === 'property' ? `地标层数已达上限（${cap} 层）` : `${tile.type === 'railroad' ? '铁路' : '公用事业'}的地标最多 ${cap} 层（×${2 ** cap}）`);
    }

    p.landmarkCards--;
    cell.landmark = (cell.landmark || 0) + 1;
    const rent = this.rentAtLevel(i, cell.houses, cell.landmark);
    const mult = 2 ** cell.landmark;
    this.log(
      `🏛 ${p.name} 把「${tile.name}」认证为地标（第 ${cell.landmark} 层 · ×${mult}），过路费升至 ¥${rent}`,
      'good'
    );
    this.notifyDeed('landmark', p, i, { level: cell.landmark, rent, mult, left: p.landmarkCards });
    this.sendState();
  }

  /** 房主在大厅切对局模式（开局后锁定） */
  setMode(playerId, mode) {
    if (!GAME_MODES.includes(mode)) return;
    const p = this.getPlayer(playerId);
    if (!p || p.id !== this.hostId) return;
    if (this.phase !== 'lobby') return this.io.to(this.id).emit('toast', '对局开始后不能切换模式');
    this.mode = mode;
    this.log(`🎮 对局模式设为「${mode === 'casino' ? '游乐场（21 点 / 德州扑克）' : '经典 · 免费停车'}」`, 'info');
    this.sendState();
  }

  /* ============================================================
     🎡 游乐场 · 21 点牌桌（多人同桌）
     一副庄家牌对所有座位，各座位并行要牌 / 停牌，全员结束后庄家补牌统一结算。
     牌桌数据是公开的：state.pending 整块下发，房间里每个人都能看到这张桌子。
     ============================================================ */

  /** 某玩家在牌桌上的座位（不在座则 null） */
  gambleSeat(playerId) {
    const g = this.pending;
    if (!g || g.type !== 'gamble') return null;
    return (g.seats || []).find((s) => s.playerId === playerId) || null;
  }

  /** 单注上限 = 该玩家当前现金（实时：先抵押 / 贷款筹钱再回来押，上限就跟着变高） */
  gambleBetLimit(p) {
    return Math.max(0, Math.floor((p ? p.money : 0) * GAMBLE_BET_CAP_RATIO));
  }

  /**
   * 🔒 监狱里的人（2026-10-08 用户口径）：**可以入座观战，但不能下注 / 跟注 / 加价**，
   * 也就是不能参与这一局。座位一律按 `sitOut` 处理（不扣注金、不发牌、不结算、不记领奖进度），
   * 所以复用现成的「本把旁观」机制就够，只是这层状态**由监狱强制**、玩家自己解不开。
   */
  gambleWatchOnly(p) {
    return !!p && !!p.jail;
  }

  /** 只有轮到自己时才该打断托管；别人回合里入座 / 下注不该把他的托管掐掉 */
  releaseAutoIfCurrent(playerId) {
    if (this.currentPlayer() && this.currentPlayer().id === playerId) this.releaseAuto(playerId);
  }

  openGamble(p, presetTid) {
    // 人机 / 托管中 / 掉线玩家：直接跳过（已拍板——机器人不玩 21 点）
    if (!this.isManual(p)) {
      this.log(`${p.name} 路过游乐场，没有开桌（${this.whyNotPlayable(p) || '不可操作'}）`, 'info');
      return;
    }
    const tid = presetTid != null ? presetTid : ++this.gambleSeq;   // 本张桌的编号：领奖窗口绑定它
    if (presetTid == null) this.bumpCasinoVisit(p, tid);            // 从选项目进来时已经记过窗口了
    this.pending = {
      type: 'gamble',
      tid,                            // 桌号（领奖窗口用）
      ownerId: p.id,                  // 开桌的人：只有他能「提前开牌」/「再来一把」
      round: 0,                       // 已完成手数
      maxRounds: GAMBLE_MAX_ROUNDS,
      minBet: GAMBLE_MIN_BET,         // ¥50 起押
      minPlayers: GAMBLE_MIN_PLAYERS, // 庄家算一个对手，所以 1
      stake: null,                    // 全桌统一注额（谁押得多就抬到那个数）
      lastStake: null,                // 上一把的注额：**每把重定**，只留着给前端预填（gambleNext 不清它）
      phase: 'bet',                   // bet | play | result
      dealer: [],                     // 庄家手牌（dealerHidden 时只露第一张）
      dealerHidden: true,
      dealerResult: null,             // 上一把庄家的结果：win | push | lose | void（前端渲染用）
      dealerTake: 0,                  // 上一把庄家赢走的钱
      // 座位：stake=null 表示还没跟注；stood/bust 决定这一手还能不能操作
      // sitOut：本把没确认注额 → 留座旁观（下一把可重新下注）；away：临时回棋盘筹钱
      seats: [{ playerId: p.id, stake: null, hand: [], stood: false, bust: false, result: null, profit: 0, away: false, sitOut: false }],
      deadline: 0, ms: 0,             // 牌桌倒计时（与回合倒计时同一套机制）
    };
    this.suspendTurnTimer();
    this.refreshGambleTimer(GAMBLE_BET_MS);
    this.log(
      `🎡 ${p.name} 在游乐场开了张 21 点牌桌：庄家陪打（同样注额）、全场比点数，最大者通吃（同点平分）。` +
      `🂠 半暗牌：自己看自己的整手，对手只亮首张 + 牌数，结算才全翻。` +
      `注额 ¥${GAMBLE_MIN_BET} ~ 全部现金，其他人也能入座`,
      'action'
    );
    this.sendState();
  }

  /**
   * 🎡 领奖进度：踩中一次游乐场 = 开一次领奖窗口。
   * 窗口就是**本次踩中开的那张牌桌**（最多 GAMBLE_MAX_ROUNDS 把）——
   * 赢够 GAMBLE_JACKPOT_WINS 把即当场领走奖池全部（见 settleCasinoRound）。
   * 窗口内的胜局数每次踩中从 0 重新数；这一桌打完还没赢够就作废，下次踩中重来。
   */
  bumpCasinoVisit(p, tid) {
    if (!p.casino) p.casino = { wins: 0, open: false, tid: null };
    p.casino.wins = 0;
    p.casino.open = true;
    p.casino.tid = tid == null ? null : tid;      // 窗口只认这张桌
    this.log(
      `🎡 ${p.name} 踩中游乐场 —— 本次牌桌最多 ${GAMBLE_MAX_ROUNDS} 把，` +
      `赢 ${GAMBLE_JACKPOT_WINS} 把即可领走全部奖池 ¥${this.pot}`,
      'info'
    );
  }

  /**
   * 每把结算后记一次胜局：**只算自己踩中那张桌的牌局**（别人开桌、自己只是入座的，
   * 不计进度，因为「踩中」才是触发条件）。赢够就把奖池整池领走并关窗。
   * `won` 由调用方按 result 判定 —— **独占最大 / 黑杰克 / 并列最大（打平）都算一把**。
   */
  settleCasinoRound(p, won) {
    const c = p.casino;
    if (!c || !c.open || !won) return;
    const g = this.pending;
    if (g && c.tid != null && g.tid !== c.tid) return;   // 不是自己踩中开的那张桌 → 不记进度
    c.wins++;
    const need = GAMBLE_JACKPOT_WINS;
    if (c.wins < need) {
      this.log(`🎡 ${p.name} 本次踩中已赢 ${c.wins}/${need} 把`, 'info');
      return;
    }
    c.open = false;                       // 领过就关窗：这一桌再赢也不重复领
    const amount = this.pot;
    if (amount <= 0) {
      this.log(`🎉 ${p.name} 赢够 ${need} 把，可惜奖池现在是空的`, 'info');
      return;
    }
    p.money += amount;
    this.pot = 0;
    this.fx({ type: 'money', playerId: p.id, amount });
    this.fx({ type: 'pot', value: 0 });
    this.log(`🎉 ${p.name} 本次踩中游乐场赢了 ${need} 把，领走全部奖池 ¥${amount}！`, 'good');
    this.notifyDeed('jackpot', p, p.pos, { amount });
  }

  /**
   * 牌桌散场：关掉属于这张桌的领奖窗口（没赢够这次作废，下次踩中从 0 重新数）。
   * ⚠️ 关窗时**必须把 wins 一起清 0**：这个计数器只在「踩中」时重置，散场不清的话
   *    上一次赢过几把就会**永久残留**在玩家身上，前端「本次踩中已赢 x/2 把」会照旧渲染，
   *    让人以为刚坐下就已经 1/2（2026-10-08 用户线上实测的「刚进去就显示 1/2」就是这个）。
   */
  closeCasinoRound(p, tid) {
    const c = p && p.casino;
    if (!c || !c.open) return;
    if (tid != null && c.tid !== tid) return;     // 不是这张桌的窗口
    const won = c.wins;
    c.open = false;
    c.wins = 0;                                   // 关窗即清零：面板不再显示上一次的残留数字
    c.tid = null;
    if (won > 0) {
      this.log(
        `🎡 ${p.name} 本次游乐场结束：${GAMBLE_MAX_ROUNDS} 把里赢了 ${won} 把` +
        `（差 ${GAMBLE_JACKPOT_WINS - won} 把），奖池留在桌上，下次踩中重新数`,
        'info'
      );
    }
  }

  shuffleDeck() { this.deck = newDeck(); this.deckTop = 0; }

  dealCard() {
    // 🎛 GM 指定了发牌序列就优先发它（发一张少一张），用完自动回到随机牌堆
    if (this.gm.deck && this.gm.deck.length) return this.gm.deck.shift();
    if (this.deckTop >= this.deck.length) this.shuffleDeck();
    return this.deck[this.deckTop++];
  }

  cardsLabel(cards) { return (cards || []).map((c) => `${c.s}${c.r}`).join(' '); }

  /**
   * 入座：只有下注阶段能进（发了牌再插人，信息与决策都不公平）。
   * ⚠️ 入座**不动倒计时** —— 下注阶段是一条线，后坐下的人只拿剩下的时间；
   *    想从头慢慢押，就等下一把（`gambleNext` 会重新挂一条 90 秒）。
   * 🔒 **监狱里的玩家也能入座，但只能观战**（座位直接按 sitOut 落座，下注接口会拒绝）——
   *    见 `gambleWatchOnly`。
   */
  gambleJoin(playerId) {
    this.releaseAutoIfCurrent(playerId);
    if (this.phase !== 'playing' || this.busy) return;
    const p = this.getPlayer(playerId);
    const g = this.pending;
    if (!p || !g || g.type !== 'gamble') return;
    // 进不来的真实原因（托管 / 掉线 / 破产…）由 whyNotPlayable 给，**只发给本人**：
    // 以前这里写死「机器人不玩 21 点」还用 io.to(房间) 广播 —— 托管或掉线的真人一点，
    // 全房间都会看到这句假话（包括他自己，一头雾水）。真人被摘座也多半是这两个原因。
    if (!this.isManual(p)) {
      const why = `⛔ 你现在不能入座：${this.whyNotPlayable(p) || '当前状态不允许'}`;
      return p.socketId
        ? this.io.to(p.socketId).emit('toast', why)
        : this.io.to(this.id).emit('toast', why);
    }
    if (g.phase !== 'bet') return this.io.to(this.id).emit('toast', '已经发牌了，等下一把');
    if (this.gambleSeat(playerId)) return;
    const watch = this.gambleWatchOnly(p);            // 🔒 监狱中 → 只能观战
    g.seats.push({ playerId, stake: null, hand: [], stood: false, bust: false, result: null, profit: 0, away: false, sitOut: !!watch });
    this.log(
      watch
        ? `🔒 ${p.name} 入座观战（在监狱里 —— 这张桌子只能看，不能下注）`
        : `🎡 ${p.name} 入座了牌桌`,
      watch ? 'info' : 'action'
    );
    if (watch) this.io.to(this.id).emit('toast', '🔒 你在监狱里 —— 本桌只能观战，不能下注 / 加价');
    this.sendState();
  }

  /**
   * 暂离牌桌去筹钱（回棋盘抵押 / 拆房 / 挂牌 / 贷款）。
   * 倒计时统一：暂离 / 回桌 / **筹钱动作本身** 全都不动计时 —— 浮标上显示的就是当前下注倒计时，
   * 「显示即真实」：下注阶段从开注那一刻起一条线跑完，中途改注、抵押、拆房都不会把它续回去。
   * 座位保留，随时能回来继续押。
   */
  gambleAway(playerId, away) {
    const g = this.pending;
    const seat = this.gambleSeat(playerId);
    if (!g || g.type !== 'gamble' || !seat || this.phase !== 'playing') return;
    const p = this.getPlayer(playerId);
    const want = away === undefined ? true : !!away;
    if (seat.away === want) return;
    seat.away = want;
    this.log(`💰 ${p ? p.name : '玩家'} ${want ? '回棋盘筹钱（座位留着，回来接着押）' : '回到了牌桌'}`, 'info');
    this.sendState();
  }

  /**
   * 下注阶段「延时」：把牌桌倒计时往后推 GAMBLE_EXTEND_MS，可以反复点、不限次数
   * （跟回合工具栏那颗「延时」是同一套手感）。
   * 牌桌上**任何在座玩家**都能点 —— 倒计时是全桌共享的一条，点了全场都受益：
   * 手慢的、正回棋盘抵押筹钱的，都能自救，不用互相催。
   * 只在 bet 阶段有效：要牌阶段本来就是「有人操作就续命 25 秒」的活跃制，用不着手动延时。
   */
  gambleExtend(playerId) {
    if (this.phase !== 'playing') return;
    const g = this.pending;
    if (!g || g.type !== 'gamble' || g.phase !== 'bet') return;
    const p = this.getPlayer(playerId);
    if (!p || !this.gambleSeat(playerId)) return;      // 不在牌桌上的人点不动
    // 🔒 监狱观战座不参与这一局，也就没有替全桌续时的权利（按钮前端不渲染，这里兜底）
    if (this.gambleWatchOnly(p)) return;
    const now = Date.now();
    g.deadline = Math.max(g.deadline || 0, now) + GAMBLE_EXTEND_MS;
    // 满格时长取「历史最大窗口」：进度条只会往回涨、不会因为反复延时反而越画越短
    g.ms = Math.max(g.ms || 0, g.deadline - now);
    this.armGambleTimeout();                           // 到点兜底按新 deadline 重排
    this.log(`⏳ ${p.name} 延时 ${Math.round(GAMBLE_EXTEND_MS / 1000)} 秒（牌桌下注倒计时往后推）`, 'info');
    this.sendState();
  }

  /*
   * 关于「筹钱动作会不会续命」：曾经有个 touchGambleForRaise(playerId)，坐在牌桌上的人一动资产
   * （抵押 / 赎回 / 拆房 / 挂牌 / 贷款）就把下注倒计时续满 90 秒。已删除 —— 计划外的续命会让
   * 倒计时显示跳回满格，玩家以为是 bug。现在下注阶段是一条线跑完，时间不够就自己点「延时」
   * （gambleExtend，按钮在牌桌弹窗的计时条旁边）。
   */

  /**
   * 下注：0 ~ 当前现金，随时可改（开牌那一刻才真正扣钱）。
   * 上限实时按现金算 —— 玩家可以中途去抵押 / 贷款 / 卖挂牌筹钱，回来上限就高了。
   */
  /**
   * 下注 / 跟注 / 加价 —— 全桌只有**一个统一注额**（g.stake）：
   * · **定注**（注额还是 null 时定的那个数）**只归桌主** —— 就是踩中游乐场开这张桌的人；
   *   别人先押不作数，只能等他把注额定下来，再「跟注」或「加价」；
   * · 押得比它少 → 自动抬到它（就是「跟注」，全场注额必须一致）；
   * · 押得比它多 → 加价：全桌注额抬到新高度，已经确认过的人**重新确认**才能开牌
   *   （跟不上就点「本把旁观」，或者干脆离席）。
   */
  gambleBet(playerId, amount) {
    this.releaseAutoIfCurrent(playerId);
    if (this.phase !== 'playing' || this.busy) return;
    const p = this.getPlayer(playerId);
    const g = this.pending;
    const seat = this.gambleSeat(playerId);
    if (!p || !g || g.type !== 'gamble' || !seat || g.phase !== 'bet') return;
    // 🔒 监狱里只能观战：定注 / 跟注 / 加价一律不参与（前端按钮也不给，这里是服务端兜底）
    if (this.gambleWatchOnly(p)) {
      return this.io.to(this.id).emit('toast', '🔒 你在监狱里 —— 这张桌子只能观战，不能下注 / 加价');
    }
    const limit = this.gambleBetLimit(p);
    if (limit < GAMBLE_MIN_BET) {
      return this.io.to(this.id).emit('toast', `现金只剩 ¥${limit}，凑够 ¥${GAMBLE_MIN_BET} 才能下注`);
    }
    let want = Math.floor(Number(amount));
    if (!Number.isFinite(want)) return this.io.to(this.id).emit('toast', '请输入注额');
    if (want > limit) {
      want = limit;
      this.io.to(this.id).emit('toast', `${p.name} 最多只能押 ¥${limit}（当前现金）`);
    }
    const bet = Math.max(GAMBLE_MIN_BET, Math.min(want, limit));
    const cur = g.stake;
    if (cur == null) {
      // 定注权只归「踩中游乐场的那个人」（桌主）：别人先押也不作数 —— 他没有定注权，
      // 只能等桌主把注额定下来之后「跟注」或「加价」。桌主自己凑不出下限就全桌等
      // （到点由 timeoutGamble 兜底），或者他点「离席」把桌子交出去（gambleLeave 会移交 ownerId）。
      if (playerId !== g.ownerId) {
        const host = this.getPlayer(g.ownerId);
        return this.io.to(this.id).emit('toast', `等 ${host ? host.name : '桌主'} 定注（每一把都由踩中游乐场的人重新定）`);
      }
      g.stake = bet;                                   // 桌主定注
      g.lastStake = bet;                               // 记住这一把的数额（下一把预填用）
      seat.stake = bet;
      this.log(`🎡 ${p.name} 定下这一把的注额 ¥${bet}`, 'action');
    } else if (bet <= cur) {
      seat.stake = cur;                                // 跟注：全桌以最高者为准
      this.log(`🎡 ${p.name} 跟注 ¥${cur}`, 'action');
    } else {
      g.stake = bet;                                   // 加价：其他人要重新跟注
      g.lastStake = bet;
      for (const s of g.seats) s.stake = s.playerId === playerId ? bet : null;
      this.log(`🎡 ${p.name} 把注额抬到 ¥${bet}，其他人要重新跟注`, 'action');
      this.io.to(this.id).emit('toast', `${p.name} 把本桌注额抬到 ¥${bet}，请其他人跟注`);
    }
    seat.sitOut = false;
    this.sendState();
  }

  /**
   * 本把旁观（不押）。**只有「别人把注额定下来了、自己还没跟上」时才给**：
   * · 注额还没定（g.stake == null）→ 谁都不能溜：定注权归桌主，全桌等他把注额定下来；
   * · 你已经定注 / 跟注 / 加价（stake 跟上了当前水位）→ **不能旁观** ——
   *   下过注就得把这一把打完，中途连「离席」都不给（想退桌请等这把结算之后）。
   * 所以「旁观」实际就是**跟不上加价**的那条明路：不点它，你就会一直挂着「没确认」，桌主开不了牌。
   * 旁观之后还能反悔：点「跟注」就回到牌局（gambleBet 会把 sitOut 清掉）。
   */
  gamblePass(playerId) {
    const g = this.pending;
    const seat = this.gambleSeat(playerId);
    if (!g || g.type !== 'gamble' || !seat || seat.sitOut || g.phase !== 'bet') return;
    if (g.stake == null) return this.io.to(this.id).emit('toast', '注额还没定下来 —— 等桌主定注，大家都还不能旁观');
    if (seat.stake != null) return this.io.to(this.id).emit('toast', '你已经下注了，这一把不能旁观 —— 得把这一把打完（想退桌等结算之后）');
    const p = this.getPlayer(playerId);
    seat.stake = null;
    seat.sitOut = true;
    this.log(`🎡 ${p ? p.name : '玩家'} 本把不押，在旁观摩`, 'info');
    this.sendState();
  }

  /** 还没表态的座位（押过或已明确弃权的都不算）—— 「提前开牌」要等这些人 */
  gambleIdleSeats() {
    const g = this.pending;
    if (!g || g.type !== 'gamble') return [];
    return (g.seats || []).filter((s) => s.stake == null && !s.sitOut);
  }

  /**
   * 提前开牌（只有开桌的人能点）；倒计时到点会自动走同一条路。
   * 桌上还有人没表态（没跟注也没弃权）就拒绝 —— 不然一开牌等于把人家请下桌。
   */
  gambleDeal(playerId) {
    this.releaseAutoIfCurrent(playerId);
    if (this.phase !== 'playing' || this.busy) return;
    const g = this.pending;
    if (!g || g.type !== 'gamble' || g.phase !== 'bet') return;
    if (playerId !== g.ownerId) return this.io.to(this.id).emit('toast', '只有开桌的人能提前开牌');
    const idle = this.gambleIdleSeats();
    if (idle.length) {
      const names = idle.map((s) => (this.getPlayer(s.playerId) || {}).name).filter(Boolean).join('、');
      return this.io.to(this.id).emit('toast', `${names} 还没跟注，等一等（不押就点「本把旁观」）`);
    }
    const ready = this.gambleReadySeats();
    if (ready.length < GAMBLE_MIN_PLAYERS) {
      return this.io.to(this.id).emit('toast', `至少要 ${GAMBLE_MIN_PLAYERS} 人下注才能开牌`);
    }
    this.dealGambleHand();
    this.sendState();
  }

  /** 已确认注额、真正参与本把的座位（sitOut 与没押的都不算） */
  gambleReadySeats() {
    const g = this.pending;
    if (!g || g.type !== 'gamble') return [];
    return (g.seats || []).filter((s) => !s.sitOut && s.stake != null);
  }

  /**
   * 开牌：没跟注（或主动弃权）的人**留座旁观本把**（不再被请下桌）→ 参战座位统一扣注金 → 发牌。
   * 庄家也发两张（第二张盖着），要牌阶段结束再翻牌补到 17 点。
   * 只有掉线 / 破产 / 退出 / 人机才真正移出座位。
   */
  dealGambleHand() {
    const g = this.pending;
    if (!g || g.type !== 'gamble') return false;
    g.seats = g.seats.filter((s) => {
      const p = this.getPlayer(s.playerId);
      return p && !p.bankrupt && !p.left && this.isManual(p);
    });
    // 判定谁在玩：没表态 / 弃权的留座旁观；现金被临时花掉、跟不起统一注额的也只能旁观
    // 🔒 监狱观战座无论上一把怎么标，这里一律按 sitOut 处理（下注接口已经拒绝，这里是兜底）
    for (const s of g.seats) {
      s.hand = []; s.stood = false; s.bust = false; s.result = null; s.profit = 0;
      const p = this.getPlayer(s.playerId);
      if (this.gambleWatchOnly(p)) {
        if (s.stake != null) this.log(`🔒 ${p.name} 在监狱里，本把不参战（注金没扣）`, 'info');
        s.stake = null;
        s.sitOut = true;
        continue;
      }
      if (s.stake == null) { s.sitOut = true; continue; }
      const cap = this.gambleBetLimit(p);
      if (s.stake > cap) {
        this.log(`⚠️ ${p.name} 手上只剩 ¥${cap}，跟不起 ¥${s.stake} 的注，本把在旁观摩`, 'warn');
        s.stake = null;
        s.sitOut = true;
        continue;
      }
      s.stake = g.stake;                       // 统一注额：全场就一个数
      s.sitOut = false;
    }
    const playing = g.seats.filter((s) => !s.sitOut);
    if (!playing.length) {
      this.log('🎡 没人下注，牌桌散了', 'info');
      this.finishGamble();
      return false;
    }
    if (playing.length < GAMBLE_MIN_PLAYERS) {
      this.log('🎡 没有人可以下注 —— 牌桌散了（一分钱都没扣）', 'warn');
      this.finishGamble();
      return false;
    }
    let stakeTotal = 0;
    for (const s of playing) {
      const p = this.getPlayer(s.playerId);
      p.money -= s.stake;
      stakeTotal += s.stake;
      if (s.stake > 0) this.fx({ type: 'money', playerId: p.id, amount: -s.stake });
    }
    const idle = g.seats.filter((s) => s.sitOut);
    if (idle.length) {
      this.log(
        `🎡 ${idle.map((s) => (this.getPlayer(s.playerId) || {}).name).filter(Boolean).join('、')} 没下注，本把在旁观摩`,
        'info'
      );
    }
    this.shuffleDeck();
    g.dealer = [this.dealCard(), this.dealCard()];   // 庄家也是一个对手，注额与全场一致（银行出钱）
    g.dealerHidden = true;
    for (const s of playing) s.hand = [this.dealCard(), this.dealCard()];
    g.phase = 'play';
    this.log(
      `🎡 第 ${g.round + 1} 把开牌（底池 ¥${stakeTotal + g.stake}，含庄家 ¥${g.stake}）：` +
      playing.map((s) => `${this.getPlayer(s.playerId).name} ¥${s.stake}`).join('、'),
      'action'
    );
    this.checkGambleTable();          // 起手就 21 点的座位直接停，可能当场开完
    this.refreshGambleTimer(GAMBLE_PLAY_MS);
    return true;
  }

  gambleHit(playerId) {
    this.releaseAutoIfCurrent(playerId);
    if (this.phase !== 'playing' || this.busy) return;
    const g = this.pending;
    const seat = this.gambleSeat(playerId);
    if (!g || g.type !== 'gamble' || g.phase !== 'play' || !seat) return;
    if (seat.sitOut || seat.stood || seat.bust) return;   // 本把没下注 → 只能看别人玩
    seat.hand.push(this.dealCard());
    if (handValue(seat.hand) > 21) { seat.bust = true; seat.stood = true; }
    this.refreshGambleTimer(GAMBLE_PLAY_MS);
    this.checkGambleTable();
    this.sendState();
  }

  gambleStand(playerId, opts = {}) {
    if (!opts.auto) this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    const seat = this.gambleSeat(playerId);
    if (!g || g.type !== 'gamble' || g.phase !== 'play' || !seat) return;
    if (seat.sitOut || seat.stood || seat.bust) return;   // 本把没下注 → 只能看别人玩
    seat.stood = true;
    this.refreshGambleTimer(GAMBLE_PLAY_MS);
    this.checkGambleTable();
    this.sendState();
  }

  /** 每次座位变化后检查：起手 21 点自动停；全员都停了 → 直接互比结算（没有庄家） */
  checkGambleTable() {
    const g = this.pending;
    if (!g || g.type !== 'gamble' || g.phase !== 'play') return;
    let ready = true;
    for (const s of g.seats) {
      if (s.sitOut) continue;                    // 本把旁观的人不参与「全员停牌」的判定
      if (isBlackjack(s.hand)) s.stood = true;   // 天然 21 点不用玩家点，直接停
      if (!s.stood) ready = false;
    }
    if (!ready) return;
    g.dealerHidden = false;                      // 翻庄家的暗牌，补到 17 点停牌，然后一起比
    while (handValue(g.dealer) < GAMBLE_DEALER_STOP) g.dealer.push(this.dealCard());
    this.settleGambleTable();
  }

  /**
   * 一手牌结算：**全场（含庄家）比点数**，最大的通吃整池，同点平分。
   * 资金流向（奖池只进不出）：
   *   · 底池 = 各家注金之和 + 庄家注额（庄家那份由**银行**掏，不占奖池）；
   *   · 庄家赢 → 庄家把整池收走，其中玩家注金那部分进奖池（钱是真的从玩家手上来的）；
   *   · 玩家赢 → 赢家直接分走整池（含庄家那份），**奖池一分不动** ——
   *     不再出现「输的进池子 + 赢的由银行印」的双份凭空多钱；
   *   · 黑杰克：赢家额外从银行拿「注额 × 0.5」的奖励；
   *   · 全场爆牌（含庄家）→ 各自退回本金，谁都不赚不亏，奖池也不动。
   *
   * 「打平」（并列最大）：整池按并列的家数平分，结果记 `push`（不再记 `win`）——
   * **打平同样算一把胜局，计入领奖进度**（详见下方逐座位播报处的 won 判据）。
   */
  settleGambleTable() {
    const g = this.pending;
    if (!g || g.type !== 'gamble') return;

    const seats = g.seats.filter((s) => !s.sitOut).map((s) => {
      const p = this.getPlayer(s.playerId);
      return p ? { s, p, v: handValue(s.hand) } : null;
    }).filter(Boolean);
    for (const x of seats) x.bust = !!x.s.bust || x.v > 21;

    const dealerHand = g.dealer || [];
    const dealerOn = dealerHand.length > 0;               // 正常一定有牌；没有就当庄家没上桌（调试兜底）
    const dealerV = handValue(dealerHand);
    const dealer = { dealer: true, hand: dealerHand, v: dealerV, bust: dealerV > 21, stake: g.stake || 0 };
    const pool = seats.reduce((n, x) => n + (x.s.stake || 0), 0) + (dealerOn ? dealer.stake : 0);

    const all = dealerOn ? [...seats, dealer] : [...seats];
    const alive = all.filter((x) => !x.bust);
    const bestValue = alive.length ? Math.max(...alive.map((x) => x.v)) : 0;
    const winners = alive.filter((x) => x.v === bestValue);
    // 并列最大（最高点不止一家）→ 这一把算「打平」：
    // 跟「独占最大」分开记账，玩家一眼看得出自己是通吃还是跟人分；
    // 并且**打平同样计入领奖进度**（见下方 won 判据）。
    const tied = winners.length > 1;
    g.dealerResult = dealerOn ? (winners.includes(dealer) ? (tied ? 'push' : 'win') : 'lose') : null;
    g.dealerTake = 0;

    if (!winners.length) {
      // 全场爆牌（庄家也爆）→ 本金各自退回，奖池不动
      g.dealerResult = 'void';
      for (const x of seats) {
        x.p.money += x.s.stake;
        if (x.s.stake > 0) this.fx({ type: 'money', playerId: x.p.id, amount: x.s.stake });
        x.s.result = 'void';
        x.s.profit = 0;
      }
      this.log(
        `🎡 全场爆牌（庄家也爆，${dealerV} 点）—— 注金各自退回`,
        'info'
      );
    } else {
      const share = Math.floor(pool / winners.length);
      let rest = pool - share * winners.length;      // 除不尽的零头：按座次依次补给赢家
      let potGain = 0;
      for (const x of winners) {
        let take = share;
        if (rest > 0) { take++; rest--; }
        if (x.dealer) {
          // 庄家赢到的钱进奖池（只进不出）。它那份本金是**银行掏的**，
          // 不能算进奖池，否则每赢一把就白给池子加一份注额。
          potGain += Math.max(0, take - dealer.stake);
          g.dealerTake = take;
          continue;
        }
        const bonus = isBlackjack(x.s.hand) ? Math.round((x.s.stake || 0) * GAMBLE_BLACKJACK_BONUS) : 0;
        x.p.money += take + bonus;
        this.fx({ type: 'money', playerId: x.p.id, amount: take + bonus });
        // 并列最大的记 'push'（打平），不分黑杰克 —— 两家同时站上最高点时，
        // 「谁通吃」这件事本身就不成立，标成赢会让人以为独占。
        x.s.result = tied ? 'push' : (bonus ? 'blackjack' : 'win');
        x.s.profit = take + bonus - (x.s.stake || 0);
        if (bonus) this.log(`🂡 ${x.p.name} 黑杰克！额外从银行拿 ¥${bonus} 奖励`, 'good');
      }
      for (const x of seats) {
        if (winners.includes(x)) continue;
        x.s.result = 'lose';
        x.s.profit = -(x.s.stake || 0);
      }
      if (potGain > 0) {
        this.pot += potGain;
        this.fx({ type: 'pot', value: this.pot });
      }
      const dealerWin = winners.some((x) => x.dealer);
      if (tied) {
        // 打平不再谎报「通吃整池、注金进奖池」—— 只有庄家分到的那部分（扣掉它自己的
        // 银行本金）才是玩家注金，才进奖池；其余按家数平分。
        this.log(
          `🏦 ${dealerWin ? '庄家与玩家' : '多名玩家'}并列最大（${bestValue} 点）—— ` +
          `整池 ¥${pool} 按 ${winners.length} 家平分` +
          (potGain > 0 ? `，庄家分得的玩家注金 ¥${potGain} 进奖池（现 ¥${this.pot}）` : '，奖池不动'),
          dealerWin ? 'warn' : 'good'
        );
      } else if (dealerWin) {
        this.log(
          `🏦 庄家 ${dealerV} 点通吃整池 ¥${pool}，玩家的注金进奖池（现 ¥${this.pot}）`,
          'warn'
        );
      } else {
        this.log(
          `🏦 玩家通吃整池 ¥${pool}（含庄家 ¥${dealer.stake}，由银行掏）—— 奖池不动`,
          'good'
        );
      }
    }

    // 逐座位播报 + 记领奖进度（庄家不参与领奖）
    for (const x of seats) {
      // 胜局判据：**独占最大 / 黑杰克 / 并列最大（打平）** 都算赢。
      // 以前用 profit > 0 判，单挑庄家打平（净赚恰为 0）就被漏记 —— 现在按 result 判，
      // 打平也照记领奖进度（用户口径：打平参与计数）。
      const won = ['win', 'blackjack', 'push'].includes(x.s.result);
      const resLabel = { win: '赢了', blackjack: '黑杰克赢', push: '打平', lose: '输了', void: '退回本金' }[x.s.result];
      const beatBy = winners.filter((w) => !w.dealer).map((w) => w.p.name).join('、');
      const detail = !winners.length
        ? (x.bust ? `爆牌（${x.v} 点），本金退回` : `${x.v} 点，本金退回`)
        : winners.includes(x)
          ? `${tied ? '并列' : '全场'}最大（${x.v} 点，庄家 ${dealerV} 点）`
          : x.bust
            ? `爆牌（${x.v} 点）`
            : `${x.v} 点，最大是 ${winners.some((w) => w.dealer) ? '庄家 ' : ''}${bestValue} 点${beatBy ? `（${beatBy}）` : ''}`;
      this.log(
        `🎡 ${x.p.name} ${resLabel}：${detail}，${x.s.profit >= 0 ? '+' : ''}¥${x.s.profit}`,
        x.s.result === 'lose' ? 'warn' : (x.s.result === 'push' ? 'info' : 'good')
      );
      this.notifyDeed('gamble', x.p, 20, { result: x.s.result, profit: x.s.profit, stake: x.s.stake });
      this.settleCasinoRound(x.p, won);                      // 记胜局 / 结算领奖池进度
    }

    g.round++;
    g.phase = 'result';
    this.refreshGambleTimer(GAMBLE_RESULT_MS);
    // 每把结束都喊一嗓子：还有下一把，等桌主决定 —— 免得有人顺手点了「离席」退桌
    const leftRounds = g.maxRounds - g.round;
    const others = g.seats.filter((s) => s.playerId !== g.ownerId);
    if (leftRounds > 0 && others.length) {
      const host = this.getPlayer(g.ownerId);
      this.io.to(this.id).emit(
        'toast',
        `第 ${g.round}/${g.maxRounds} 把结束 —— 等 ${host ? host.name : '桌主'} 决定要不要再来一把（还剩 ${leftRounds} 把）`
      );
    }
  }

  /** 再来一把：只有开桌的人能决定；破产 / 退场的人自动离席 */
  gambleNext(playerId) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    if (!g || g.type !== 'gamble' || g.phase !== 'result') return;
    if (playerId !== g.ownerId) return this.io.to(this.id).emit('toast', '等开桌的人决定要不要再来一把');
    if (g.round >= g.maxRounds) return this.finishGamble();
    g.seats = g.seats.filter((s) => {
      const p = this.getPlayer(s.playerId);
      return p && !p.bankrupt && !p.left && this.isManual(p);
    });
    if (!g.seats.length) return this.finishGamble();
    for (const s of g.seats) {
      // 上一把没跟注的人坐回来了：清掉旁观标记，重新跟注
      // 🔒 监狱里那位除外 —— 他还是只能观战，别给他解除
      s.stake = null; s.sitOut = this.gambleWatchOnly(this.getPlayer(s.playerId));
      s.hand = []; s.stood = false; s.bust = false; s.result = null; s.profit = 0;
    }
    g.dealer = []; g.dealerHidden = true;       // 新一把的庄家手牌
    g.dealerResult = null; g.dealerTake = 0;
    // ★ 每把都由桌主重新定注：注额清空（上把数额留在 lastStake，前端拿它预填，点一下就能沿用）
    g.stake = null;
    g.phase = 'bet';
    this.refreshGambleTimer(GAMBLE_BET_MS);
    const host = this.getPlayer(g.ownerId);
    const hostName = host ? host.name : '桌主';
    this.log(
      `🎡 第 ${g.round + 1} 把，等 ${hostName} 重新定注` +
      (g.lastStake != null ? `（上一把 ¥${g.lastStake}，沿用就点一下）` : `（下限 ¥${GAMBLE_MIN_BET}）`),
      'info'
    );
    // 非桌主的「跟注」这会是灰的（注额还没定），喊一嗓子免得他们以为是卡住了
    this.io.to(this.id).emit('toast', `第 ${g.round + 1}/${g.maxRounds} 把 —— 等 ${hostName} 重新定注，定完你就能跟注`);
    this.sendState();
  }

  /**
   * 离席：
   * - **下过注的人这一把必须打完**：下注 / 比点阶段都不许走 —— 定完注就反悔等于掀桌子，
   *   发完牌跑路更糟（注金已经扣了，退了座位这笔钱就白花）。想退桌等这把结算之后；
   * - 没下注的（还没表态 / 本把旁观）随时能走，本来就没他什么事；
   * - **桌主离席 = 直接解散本场**（2026-10-16 用户口径）：不再把主持权移交别人 ——
   *   整桌一起收摊。踩中游乐场的人不玩了，这张桌子本来也没了意义；
   * - **其他人离席 = 让出座位**，但下注阶段随时能再点「加入牌桌」坐回来
   *   （前端浮标常驻，不会再出现「点错一下就被踢出牌桌」）。
   */
  gambleLeave(playerId) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    const seat = this.gambleSeat(playerId);
    if (!g || g.type !== 'gamble' || !seat) return;    // 旁观者：只是关掉自己那张视图
    const p = this.getPlayer(playerId);
    // 下过注就不许中途跑：下注阶段定完注反悔、比点阶段发完牌跑路，一律顶回
    if (seat.stake != null && (g.phase === 'bet' || g.phase === 'play')) {
      return this.io.to(this.id).emit('toast', g.phase === 'bet'
        ? '你已经跟注了，这一把得打完 —— 想退桌等这把结算之后'
        : '牌已经发了，这一把打完才能离席');
    }

    // 桌主离席 = 解散本场（整桌收摊，不再移交主持权）。
    // 不额外写日志：finishGamble → closeGambleTable 已经会说「×× 散场了」，按钮文案也是「散场」。
    if (playerId === g.ownerId) return this.finishGamble();

    // 其他人：让出座位 —— 下注阶段还能再点「加入牌桌」回来
    g.seats = g.seats.filter((s) => s.playerId !== playerId);
    if (p) this.log(`🎡 ${p.name} 离开了牌桌（座位已让出，下注阶段还能再入座）`, 'info');
    if (!g.seats.length) return this.finishGamble();
    this.sendState();
  }

  /** 桌主主动散场：整桌收工（下注 / 结算阶段才能点，要牌阶段会打断别人，不给这个按钮） */
  gambleClose(playerId) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    if (!g || g.type !== 'gamble') return;
    if (playerId !== g.ownerId) return this.io.to(this.id).emit('toast', '只有开桌的人能散场');
    if (g.phase === 'play') return this.io.to(this.id).emit('toast', '正在要牌，先停牌再散场');
    this.finishGamble();
  }

  /** 收掉牌桌（只清状态，不动回合流程） */
  closeGambleTable() {
    const g = this.pending;
    this.clearGambleTimer();
    this.pending = null;
    if (g && g.type === 'gamble') {
      // 领奖窗口跟着散场：属于这张桌的窗口全部收掉（没赢够就作废，下次踩中从 0 重新数）
      for (const p of this.players) this.closeCasinoRound(p, g.tid);
      const host = this.getPlayer(g.ownerId);
      this.log(`🎡 ${host ? host.name : '牌桌'} 散场了`, 'info');
    }
  }

  /** 散场：收掉牌桌 → 把回合倒计时补回来 → 交回合 */
  finishGamble() {
    this.closeGambleTable();
    this.sendState();
    this.resumeTurnTimer(PANEL_GRACE_MS);
    this.finishTurnIfReady(false);
  }

  /** 牌桌倒计时到点兜底：按阶段收尾，绝不把牌桌挂着不放 */
  timeoutGamble() {
    const g = this.pending;
    if (!g || g.type !== 'gamble') return;

    if (g.phase === 'bet') {
      const idle = this.gambleIdleSeats();
      // 有押过的人 → 照常开牌，没押的人留座旁观（不再请下桌）
      if (g.seats.some((s) => s.stake != null)) {
        if (idle.length) {
          this.log(
            `⏳ ${idle.map((s) => (this.getPlayer(s.playerId) || {}).name).filter(Boolean).join('、')} 超时未下注，本把在旁观摩`,
            'warn'
          );
        }
        this.dealGambleHand();
        this.sendState();
        return;
      }
      this.log('⏳ 没人下注，牌桌散了', 'warn');
      return this.finishGamble();
    }

    if (g.phase === 'play') {
      const lazy = g.seats.filter((s) => !s.sitOut && !s.stood);
      if (lazy.length) {
        for (const s of lazy) s.stood = true;          // 自动停牌：本金照常按牌面结，不没收
        this.log(
          `⏳ ${lazy.map((s) => (this.getPlayer(s.playerId) || {}).name).filter(Boolean).join('、')} 超时未停牌，自动停牌`,
          'warn'
        );
      }
      this.checkGambleTable();
      this.sendState();
      return;
    }

    this.log('⏳ 牌桌超时，自动散场', 'warn');
    this.finishGamble();
  }

  /* ============================================================
     🃏 游乐场 · 德州扑克（多人同桌，玩家之间互相比牌）
     ------------------------------------------------------------
     和 21 点最大的区别：**没有庄家对手**。这里的「庄家」只是轮转的位置
     标记（BTN），不参与对赌，只决定谁下小盲 / 大盲、谁先行动。

     一手牌的流程（标准规则）：
       翻牌前 → 翻牌(3 张) → 转牌(1 张) → 河牌(1 张) → 摊牌
     每一条街的结束条件：所有「未弃牌且未全下」的座位都行动过、且下注额相等。

     座位结构：
       { playerId, isBot, hole[], folded, allIn, bet, total, acted, lastAction }
       · bet   = **本街**已投入（每条街结束收进底池后清零）
       · total = **本手**总投入（边池分层就按它算，弃牌也不退）
       · 真人直接读写 p.money（现金即筹码），AI 用自己的 stack（银行出钱）
     ============================================================ */

  /** 牌桌 / 选游戏弹窗都算「桌上有事」——回合倒计时该挂起 */
  isCasinoPending(g) {
    return !!g && (g.type === 'gamble' || g.type === 'poker' || g.type === 'pick');
  }

  /** 本手观战的座位也在桌上（欠债 / 筹钱 / 离席都要认它），所以两处一起查 */
  pokerSeatOf(playerId) {
    const g = this.pending;
    if (!g || g.type !== 'poker') return null;
    return (g.seats || []).find((s) => s.playerId === playerId)
      || (g.observers || []).find((s) => s.playerId === playerId)
      || null;
  }

  pokerName(seat) {
    if (!seat) return '玩家';
    if (seat.isBot) return seat.botName || POKER_HOUSE_NAME;
    const p = this.getPlayer(seat.playerId);
    return p ? p.name : '玩家';
  }

  /** 座位可用筹码：真人 = 当前现金（实时），AI = 自己的 stack */
  pokerStack(seat) {
    if (!seat) return 0;
    if (seat.isBot) return Math.max(0, seat.stack || 0);
    const p = this.getPlayer(seat.playerId);
    return p ? Math.max(0, p.money) : 0;
  }

  /**
   * 🏦 庄家该带多少筹码：**银行出资，永远盖得住桌上最富的真人**。
   * 为什么不给一个固定数（旧口径 ¥2,000）：那让庄家变成 20BB 短码 ——
   * 玩家推 ¥20,000 它只能跟 ¥2,000，剩下 ¥18,000 原路退回，
   * 而界面上完全看不出这条限制（2026-10-18 实测：全下场景 100% 被封顶）。
   * 口径与 21 点庄家一致：玩家押多少它就接多少，上限就是玩家自己的现金。
   */
  pokerBankroll(g) {
    if (!g) return POKER_BOT_STACK;
    let maxHuman = 0;
    for (const s of [...(g.seats || []), ...(g.observers || [])]) {
      if (s.isBot) continue;
      maxHuman = Math.max(maxHuman, this.pokerStack(s));
    }
    return Math.max(POKER_BOT_STACK, maxHuman);
  }

  /**
   * 给庄家座位补筹码。
   * @param {boolean} reset 开手前 true：直接定成「盖得住最富真人」的额度；
   *                        局中 false：只升不降 —— 有人回棋盘贷了款再坐回来推全下时，
   *                        银行当场补上，别让「庄家跟不起」把注金退回去。
   */
  pokerFundBot(g, reset) {
    if (!g || !g.seats) return;
    const want = this.pokerBankroll(g);
    for (const s of g.seats) {
      if (!s.isBot) continue;
      s.stack = reset ? want : Math.max(s.stack || 0, want);
    }
  }

  /** 投入筹码（进本街 bet 与本手 total），返回实际投进多少 */
  pokerPayIn(seat, amount) {
    const want = Math.max(0, Math.floor(amount || 0));
    if (!want) return 0;
    let pay;
    if (seat.isBot) {
      pay = Math.min(want, Math.max(0, seat.stack || 0));
      seat.stack = Math.max(0, (seat.stack || 0) - pay);
    } else {
      const p = this.getPlayer(seat.playerId);
      if (!p) return 0;
      pay = Math.min(want, Math.max(0, p.money));
      p.money -= pay;
      if (pay > 0) this.fx({ type: 'money', playerId: p.id, amount: -pay });
    }
    seat.bet = (seat.bet || 0) + pay;
    seat.total = (seat.total || 0) + pay;
    return pay;
  }

  /** 派彩：赢到的钱回到座位（AI 回自己的 stack，不进棋盘经济） */
  pokerPayout(seat, amount) {
    const amt = Math.max(0, Math.floor(amount || 0));
    if (!amt || !seat) return;
    if (seat.isBot) { seat.stack = (seat.stack || 0) + amt; return; }
    const p = this.getPlayer(seat.playerId);
    if (!p) return;
    p.money += amt;
    this.fx({ type: 'money', playerId: p.id, amount: amt });
  }

  clearPokerTimers() {
    this.clearGambleTimer();
    if (this.pokerBotTimer) { clearTimeout(this.pokerBotTimer); this.pokerBotTimer = null; }
  }

  /** 行动阶段倒计时：到点自动「能过牌就过牌，否则弃牌」 */
  pokerArmAction(g) {
    this.refreshGambleTimer(POKER_ACTION_MS);
    if (this.pokerBotTimer) { clearTimeout(this.pokerBotTimer); this.pokerBotTimer = null; }
    const seat = g.seats[g.actor];
    if (!seat || !seat.isBot) return;
    this.pokerBotTimer = setTimeout(() => {
      this.pokerBotTimer = null;
      if (this.pending !== g || this.phase !== 'playing' || g.phase !== 'play') return;
      this.pokerBotAct(g);
    }, POKER_BOT_MS);
  }

  /** 机器人的一手：交给 poker.js 的启发式策略，再走正常的动作入口 */
  pokerBotAct(g) {
    const seat = g.seats[g.actor];
    if (!seat || !seat.isBot) return;
    const stack = this.pokerStack(seat);
    const toCall = Math.max(0, g.currentBet - seat.bet);
    const live = g.seats.filter((s) => !s.folded && s !== seat).length;
    const d = PK.aiDecide({
      hole: seat.hole,
      board: g.board,
      toCall,
      pot: g.pot + g.seats.reduce((n, s) => n + (s.bet || 0), 0),
      stack,
      minRaise: g.minRaise,
      opponents: Math.max(1, live),
      // ⚠️ 房间难度是 casual / standard，poker.js 只认 easy / normal / hard ——
      // 必须显式映射，否则两档都掉进默认分支，难度设置等于没生效（2026-10-18 修正）
      difficulty: this.difficulty === 'casual' ? 'easy' : 'normal',
    });
    // ⚠️ 加注参数必须自己算到「必然合法」，否则 pokerAction 会静默 return，
    //    牌桌就卡在 AI 的回合不动，一直到 25 秒倒计时到点被兜底弃牌
    //    （2026-10-18 用户线上实测：玩家加注后 AI 一直"思考"到超时）。
    //    之前写的是 `seat.bet + d.amount` —— d.amount 是「这次加多少」的尺度，
    //    当它恰好等于最小加注时会算出「加注到 = 当前注额」，被判非法。
    let ok = false;
    if (d.action === 'raise') {
      const cap = seat.bet + stack;                                   // 本轮最多能投到
      const want = g.currentBet + Math.max(d.amount, g.minRaise);     // 在对手注额之上再加一手
      const target = Math.min(want, cap);
      ok = target > g.currentBet
        ? this.pokerAction(seat.playerId, 'raise', target)
        // 筹码连一个最小加注都凑不出来 → 退化成跟注（跟不起就是全下）
        : this.pokerAction(seat.playerId, toCall > 0 ? 'call' : 'check');
    } else if (d.action === 'call') {
      // 无需跟注时 pokerAction 会拒绝「跟注」，这里兜底成过牌
      ok = this.pokerAction(seat.playerId, toCall > 0 ? 'call' : 'check');
    } else if (d.action === 'check') {
      ok = this.pokerAction(seat.playerId, 'check');
    } else {
      // 能免费看牌时绝不弃牌（pokerAction 也会拒绝，这里提前兜住）
      ok = this.pokerAction(seat.playerId, toCall > 0 ? 'fold' : 'check');
    }
    if (ok) return true;
    // 🔒 最后一道保险：任何被拒的决策都退化成「能过牌就过牌、否则弃牌」。
    //    绝不能让 AI 的回合空转 —— 那会一直等到 25 秒倒计时兜底，玩家看到的就是「AI 一直在思考」。
    const toCall2 = Math.max(0, g.currentBet - seat.bet);
    return this.pokerAction(seat.playerId, toCall2 > 0 ? 'fold' : 'check');
  }

  /**
   * 踩中游乐场 → 先选项目（21 点 / 德州扑克）。
   * 之所以多这一步：第 20 格现在挂着两种游戏，直接开哪一种都不公平。
   * 超时未选 → 默认开 21 点（保持老行为，不会把人卡在选单里）。
   */
  openCasino(p) {
    if (!this.isManual(p)) {
      this.log(`${p.name} 路过游乐场，没有开桌（${this.whyNotPlayable(p) || '不可操作'}）`, 'info');
      return;
    }
    const tid = ++this.gambleSeq;
    this.bumpCasinoVisit(p, tid);
    this.pending = { type: 'pick', tid, ownerId: p.id, deadline: 0, ms: 0 };
    this.suspendTurnTimer();
    this.refreshGambleTimer(GAMBLE_BET_MS);
    this.log(`🎡 ${p.name} 踩中游乐场 —— 挑一个项目：21 点 / 德州扑克`, 'action');
    this.sendState();
  }

  /** 选定项目：只有踩中的人能选（别人进来只能入座他开的桌） */
  pickCasino(playerId, game) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    if (!g || g.type !== 'pick') return;
    if (playerId !== g.ownerId) return this.io.to(this.id).emit('toast', '只有踩中游乐场的人能选项目');
    const p = this.getPlayer(playerId);
    if (!p) return;
    const tid = g.tid;
    this.pending = null;
    this.clearGambleTimer();
    if (game === 'poker') this.openPoker(p, tid);
    else this.openGamble(p, tid);
  }

  /**
   * 开一张德州扑克桌。
   * 座位：踩中的人先坐；**全场只有他一个可玩真人**时补 1 个 AI（单挑，AI 坐大盲位）。
   * 其他真人随时能入座，入座时若有 AI 位就被顶掉（有真人就纯真人桌）。
   */
  openPoker(p, presetTid) {
    const tid = presetTid != null ? presetTid : ++this.gambleSeq;
    if (presetTid == null) this.bumpCasinoVisit(p, tid);
    // 座位：桌主排第一，然后**把房间里其他能操作的真人一起拉上桌**（最多 4 座）。
    // 德州至少要两家才能发牌，不像 21 点有银行当庄家，所以不能只坐桌主一个人干等。
    // 被拉上桌的人随时可以「离席」（没投筹码时不受限制）。
    const humans = this.players.filter((x) => this.isManual(x));
    // 真人**一个都不落**（房间上限 MAX_PLAYERS 人全上桌），庄家再额外占一座
    const roster = [p, ...humans.filter((x) => x.id !== p.id)];
    // sitOut：**本手观战**（不投盲注、不发牌、不行动），座位保留、下一手可随时参战。
    // seatNo：固定座位序号 —— 观战座位每手会被摘到 g.observers 里，结算后再按它排回原顺序，
    //         否则按钮/盲注的轮转顺序会因为「谁在观战」而漂移。
    const mkSeat = (pl, i) => ({
      playerId: pl.id, isBot: false, hole: [],
      folded: false, allIn: false, bet: 0, total: 0, acted: false, lastAction: null,
      sitOut: false, seatNo: i,
    });
    const seats = roster.map((pl, i) => mkSeat(pl, i));
    // 🤖 庄家座**常驻**（哪怕满桌真人）：德扑的钱本来只在玩家之间转手，
    //    没有一路流进「游乐场奖池」的通道 —— 玩家输多少，奖池都永远是 0。
    //    AI 赢的净部分由 pokerSettle 直接记进 this.pot，相当于 21 点里的庄家。
    seats.push({
      playerId: 'ai:poker', isBot: true, house: true, botName: POKER_HOUSE_NAME, stack: POKER_BOT_STACK,
      hole: [], folded: false, allIn: false, bet: 0, total: 0, acted: false, lastAction: null,
      sitOut: false, seatNo: seats.length,
    });
    this.pending = {
      type: 'poker',
      tid,
      ownerId: p.id,
      seats,
      button: 0,
      buttonId: null,
      street: 'preflop',
      board: [],
      pot: 0,
      currentBet: 0,
      minRaise: POKER_BB,
      actor: -1,
      handNo: 0,
      maxHands: POKER_HANDS,
      needWins: POKER_NEED_WINS,
      ownerWins: 0,
      sb: POKER_SB,
      bb: POKER_BB,
      phase: 'ready',         // ready = 桌摆好了、还没投盲注（等桌主点开始 / 30 秒兜底）
      results: null,
      observers: [],          // 本手观战的座位（sitOut=true，不参与这一手）
      deadline: 0,
      ms: 0,
    };
    this.suspendTurnTimer();
    this.log(
      `🃏 ${p.name} 在游乐场开了张德州扑克桌：小盲 ¥${POKER_SB} / 大盲 ¥${POKER_BB}，` +
      `每桌 ${POKER_HANDS} 手，赢 ${POKER_NEED_WINS} 手领奖池（底池 ¥${this.pot}）`,
      'action'
    );
    const humanCount = seats.filter((s) => !s.isBot).length;
    this.log(
      humanCount > 1
        ? `🤖 庄家「陈刀仔」入座（${humanCount} 位真人 + 1 位庄家）—— 它赢走的筹码进游乐场奖池`
        : '🤖 场上只有你一个能玩的真人 —— 庄家「陈刀仔」上桌陪你单挑，它赢走的筹码进游乐场奖池',
      'info'
    );
    // 🎬 不立刻发牌：先摆 30 秒「准备窗口」—— 一来玩家能看清盲注和座位再决定，二来房间里
    //    其他真人有机会坐下来（旧行为是一点德扑就开手，别人永远赶不上第一手）。
    this.refreshGambleTimer(POKER_READY_MS);
    this.log(
      `🎬 牌桌摆好了 —— 点「开始第 1 手」就发牌，${Math.round(POKER_READY_MS / 1000)} 秒后自动开始；` +
      `其他人趁现在入座还能赶上第一手`,
      'info'
    );
    this.sendState();
  }

  /**
   * 桌主点「开始第 1 手」：准备窗口提前结束，立刻投盲注发牌。
   * 时间到也会走同一条路（见 timeoutPoker）—— 所以桌主掉线/走神不会把牌桌卡死。
   */
  pokerBegin(playerId) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    if (!g || g.type !== 'poker' || g.phase !== 'ready') return;
    if (playerId !== g.ownerId) {
      return this.io.to(this.id).emit('toast', '等桌主开局 —— 你也可以先坐下，时间到会自动开始');
    }
    this.pokerStartHand(g);
  }

  /** 入座（只有两手之间能坐进来，发牌中途不插人） */
  pokerJoin(playerId) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    if (!g || g.type !== 'poker') return;
    const p = this.getPlayer(playerId);
    if (!p) return;
    if (!this.isManual(p)) {
      return this.io.to(p.socketId || this.id).emit('toast', `⛔ 你现在不能入座：${this.whyNotPlayable(p) || '当前状态不允许'}`);
    }
    if (this.pokerSeatOf(playerId)) return;
    // 「等筹钱」/ 准备开局阶段桌上没在发牌，随时可以坐进来
    if (g.phase !== 'result' && g.phase !== 'broke' && g.phase !== 'ready') {
      return this.io.to(this.id).emit('toast', '这一手正在进行，等这手打完再入座');
    }
    // 一元钱都没有的人先别给座位：坐下也开不了手，只会占着位子等倒计时。
    // （现金在 ¥1 ~ ¥49 之间的人可以坐下等筹钱 —— 系统会把他挂成观战席，钱一到自动参战）
    if ((p.money || 0) < 1) {
      return this.io.to(this.id).emit('toast', '💰 手上没有现金 —— 先回棋盘筹钱（抵押 / 拆房 / 贷款），再回来入座');
    }
    // ⚠️ 庄家座**不让位**：它一让位，桌上就再没有一路能把钱送进游乐场奖池了。
    //    （旧逻辑是「有真人上来 AI 就让位」，那是单挑陪玩时代的口径，2026-10-18 改掉）
    //    座位不设桌位上限：房间最多 MAX_PLAYERS 人，真人全坐满 + 庄家一座才叫满。
    const total = g.seats.length + (g.observers || []).length;
    if (total >= POKER_MAX_SEATS) {
      return this.io.to(this.id).emit('toast', `这桌坐满了（${MAX_PLAYERS} 位真人 + 1 位庄家）`);
    }
    // 现金不够小盲的人：照样给座位，但先挂成「等筹钱」观战席（不投盲、不发牌），
    // 筹到钱下一手自动坐回牌局 —— 否则点了入座又被打回，看着像没反应。
    const poor = (p.money || 0) < POKER_SB;
    g.seats.push({
      playerId, isBot: false, hole: [],
      folded: false, allIn: false, bet: 0, total: 0, acted: false, lastAction: null,
      sitOut: poor, autoSitOut: poor, seatNo: total,
    });
    this.log(
      poor
        ? `🃏 ${p.name} 坐上了德州牌桌 —— 现金不足 ¥${POKER_SB}（小盲），先观战等筹钱，钱一到自动参战`
        : `🃏 ${p.name} 坐上了德州牌桌（下一手开始参与）`,
      'info'
    );
    // 卡在「等筹钱」时坐回来 → 立刻试着续上（钱还不够会再停回这个阶段，不会散场）
    if (g.phase === 'broke') return this.pokerStartHand(g);
    this.sendState();
  }

  /** 离席：牌局进行中、且已经往池里投过钱 → 这一手必须打完 */
  pokerLeave(playerId) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    const seat = this.pokerSeatOf(playerId);
    if (!g || g.type !== 'poker' || !seat) return;
    const p = this.getPlayer(playerId);
    if (g.phase === 'play' && (seat.total || 0) > 0 && !seat.folded) {
      return this.io.to(this.id).emit('toast', '这一手你已经投了筹码，打完才能离席');
    }
    if (playerId === g.ownerId) return this.finishPoker();   // 桌主走人 = 整桌收摊
    g.seats = g.seats.filter((s) => s !== seat);
    g.observers = (g.observers || []).filter((s) => s !== seat);   // 观战席也要能走
    if (p) this.log(`🃏 ${p.name} 离开了德州牌桌`, 'info');
    if (g.seats.length < 2) return this.finishPoker();
    this.sendState();
  }

  /** 桌主散场 */
  pokerClose(playerId) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    if (!g || g.type !== 'poker') return;
    if (playerId !== g.ownerId) return this.io.to(this.id).emit('toast', '只有开桌的人能散场');
    this.finishPoker();
  }

  /**
   * 暂离牌桌回棋盘筹钱 —— 和 21 点的 `gambleAway` 完全同构：
   * 座位保留、牌桌不倒、倒计时照跑（显示即真实），只是把面板收起来让玩家去抵押 / 拆房 / 挂牌 / 贷款。
   * 筹到钱点右下角「♠ 回牌桌」→ 这里收到 away=false → 若正卡在「等筹钱」阶段就立刻重试开手。
   */
  pokerAway(playerId, away) {
    if (this.phase !== 'playing') return;
    const g = this.pending;
    if (!g || g.type !== 'poker') return;
    const seat = this.pokerSeatOf(playerId);
    if (!seat) return;
    const p = this.getPlayer(playerId);
    const want = away === undefined ? true : !!away;
    if (!!seat.away === want) return;
    seat.away = want;
    this.log(
      `💰 ${p ? p.name : '玩家'} ${want ? '回棋盘筹钱（座位留着，回来接着打）' : '回到了德州牌桌'}`,
      'info'
    );
    // 人回来了：卡在「等筹钱」就直接再试一次开手（钱还不够会再回到这个阶段，不会散场）
    if (!want && g.phase === 'broke') return this.pokerStartHand(g);
    this.sendState();
  }

  /** 把观战座位排回座位表（结算 / 等筹钱 / 下一手开始前都要做一次，保证顺序稳定） */
  pokerMergeSeats(g) {
    if (!g || !g.observers || !g.observers.length) return;
    for (const s of g.observers) {
      if (!g.seats.includes(s)) g.seats.push(s);
    }
    g.observers = [];
    g.seats.sort((a, b) => (a.seatNo || 0) - (b.seatNo || 0));
  }

  /**
   * 本手观战 / 参战 —— 对标 21 点的「本把旁观」。
   * · 观战 = 座位留着，但**不投盲注、不发牌、不行动**；想打就点回来。
   * · 只有**两手之间**（结算 / 等筹钱）能切：本手已经在打的人得把这手打完（想走点「离席」）。
   * · 桌上至少留一位真人参战 —— 庄家一个人打不了牌。
   */
  pokerSitOut(playerId, on) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    if (!g || g.type !== 'poker') return;
    const seat = this.pokerSeatOf(playerId);
    if (!seat) return this.io.to(this.id).emit('toast', '你不在德州牌桌上');
    if (seat.isBot) return;
    const want = on === undefined ? true : !!on;
    if (!!seat.sitOut === want) return;

    // 本手正在进行、而且他正在这手里：
    // · 想**参战** → 不给（不能把一个人插进正在发牌的一手，等结算）
    // · 想**观战** → 只要还没投过筹码就放行（等于免费弃掉这手），投过钱的必须打完
    const inHand = g.phase === 'play' && (g.seats || []).includes(seat);
    if (inHand) {
      if (!want) {
        return this.io.to(this.id).emit('toast', '这一手你正在打 —— 等结算后再点「参战」');
      }
      if ((seat.total || 0) > 0) {
        return this.io.to(this.id).emit(
          'toast',
          '这一手你已经投了筹码，打完再观战（想现在退出就点「离席」）'
        );
      }
    }
    const p = this.getPlayer(playerId);
    seat.sitOut = want;
    seat.autoSitOut = false;      // 玩家自己按的，就不算「系统让他等筹钱」
    if (want) {
      // 观战席不该还挂着上一手的牌和注
      seat.hole = []; seat.bet = 0; seat.total = 0;
      seat.folded = false; seat.allIn = false; seat.acted = false;
      seat.lastAction = null; seat.result = null; seat.profit = 0;
    }
    // 参战要坐得起（连小盲都掏不出就别给一个点了没反应的按钮）
    if (!want && this.pokerStack(seat) < POKER_SB) {
      seat.sitOut = true;
      seat.autoSitOut = true;     // 钱一到位，下一手自动坐回牌局
      return this.io.to(this.id).emit('toast', `手上不足 ¥${POKER_SB}（小盲），先回棋盘筹钱再参战`);
    }
    if (want) {
      const stillIn = (g.seats || []).concat(g.observers || []).filter((s) => !s.sitOut && !s.isBot);
      if (!stillIn.length) {
        seat.sitOut = false;
        return this.io.to(this.id).emit('toast', '桌上至少得留一位真人参战 —— 庄家一个人打不了牌');
      }
    }
    this.log(
      `🃏 ${p ? p.name : '玩家'} ${want
        ? '本手观战（不下注，座位留着 —— 想打点「参战」）'
        : '点了参战，下一手开始下注'}`,
      'info'
    );
    // 本手还没投钱的人点观战 → 直接把这一手弃掉（不损失筹码），并把牌局推进下去
    if (inHand) {
      seat.hole = [];
      seat.folded = true;
      seat.acted = true;
      seat.lastAction = '观战';
      const idx = g.seats.indexOf(seat);
      if (idx === g.actor) return this.pokerAdvanceFrom(g, idx);
      if (this.pokerStreetDone(g)) return this.pokerEndStreet(g);
      return this.sendState();
    }
    // 卡在「等筹钱」时有人点参战 → 立刻试着续上（钱还不够会再停回来，不会散场）
    if (!want && g.phase === 'broke') return this.pokerStartHand(g);
    this.sendState();
  }

  /** 开一手：清状态 → 移按钮 → 投盲注 → 发底牌 → 从大盲左侧开始行动 */
  pokerStartHand(g) {
    if (!g || g.type !== 'poker') return;
    this.clearPokerTimers();
    // 上一手观战的人先排回座位表（顺序按 seatNo），下面统一做「掉线 / 破产」清理
    this.pokerMergeSeats(g);
    // 掉线 / 破产 / 托管 / 已离开 的真人直接离席；
    // ⚠️ **只是没钱**的人不能在这里踢掉 —— 那样 all in 输光就会变成「能上桌的人不够 → 整桌散场」，
    //    剩下的手数打不完、桌上的奖池也一起没了（2026-10-18 用户实测）。没钱的人交给下面「等筹钱」分支。
    g.seats = g.seats.filter((s) => {
      if (s.isBot) return true;
      const p = this.getPlayer(s.playerId);
      return p && !p.bankrupt && !p.left && this.isManual(p);
    });
    // ⛔ **不够钱不能摘座**（2026-10-18 用户实测的 bug）：旧实现把人从 g.seats 里删掉，
    //    人就整张牌桌上消失了 —— 看不到牌局、点不了「延时」，想坐回来又因为「现金 < 小盲」
    //    被前端挡住，只能干等倒计时。现在统一挂成**系统观战席**（autoSitOut）：
    //    座位留着、能看能延时，钱一到位下一手自动坐回牌局（不用再手点「参战」）。
    for (const s of g.seats) {
      if (s.isBot) continue;
      if (this.pokerStack(s) >= POKER_SB) {
        if (s.autoSitOut) {
          s.autoSitOut = false;
          s.sitOut = false;
          this.log(`🃏 ${this.pokerName(s)} 筹到钱了，本手坐回牌局`, 'good');
        }
        continue;
      }
      s.sitOut = true;
      if (!s.autoSitOut) {
        s.autoSitOut = true;
        this.log(`🃏 ${this.pokerName(s)} 手上不足 ¥${POKER_SB}（小盲），先坐着等筹钱 —— 座位保留`, 'warn');
      }
    }

    // 「本手观战」的座位从发牌名单里摘出去（放到 observers，牌桌照常显示他们）
    // ⚠️ 必须在投盲注**之前**摘 —— 否则盲注位、按钮轮转、行动顺序都会被观测席顶歪。
    const watching = g.seats.filter((s) => s.sitOut);
    if (watching.length) {
      g.observers = (g.observers || []).concat(watching);
      g.seats = g.seats.filter((s) => !s.sitOut);
      // 等筹钱的自动观战上面已经播报过，这里只播报玩家自己点的
      const manual = watching.filter((s) => !s.autoSitOut);
      if (manual.length) {
        this.log(
          `👀 ${manual.map((s) => this.pokerName(s)).join('、')} 本手观战（不下注），座位保留`,
          'info'
        );
      }
    }

    // 🏦 庄家的筹码由银行出，每手开牌前补到「盖得住桌上最富的真人」：
    //    它不能像个 20BB 短码 —— 玩家推全下时只跟得起一小截，多的钱原路退回。
    //    贷款 / 抵押挣到的钱在**下一手**自动跟上（牌局中途不能补码，和真德扑一致）。
    this.pokerFundBot(g, true);

    // 能开手的人 = 手上至少掏得起小盲（不够的人上面已经挂成等筹钱观战席了）
    const ready = g.seats.filter((s) => this.pokerStack(s) >= POKER_SB);
    if (ready.length < 2) return this.pokerWaitForMoney(g);

    g.handNo = (g.handNo || 0) + 1;
    g.street = 'preflop';
    g.board = [];
    g.pot = 0;
    g.currentBet = 0;
    g.minRaise = POKER_BB;
    g.results = null;
    g.phase = 'play';
    for (const s of g.seats) {
      s.hole = []; s.folded = false; s.allIn = false;
      s.bet = 0; s.total = 0; s.acted = false; s.lastAction = null;
    }

    // 庄家按钮轮转（按 playerId 定位，免得座位增删把索引挪歪）
    const prevIdx = g.seats.findIndex((s) => s.playerId === g.buttonId);
    g.button = prevIdx < 0 ? 0 : (prevIdx + 1) % g.seats.length;
    g.buttonId = g.seats[g.button].playerId;

    const n = g.seats.length;
    const sbIdx = n === 2 ? g.button : (g.button + 1) % n;    // 单挑：按钮就是小盲
    const bbIdx = n === 2 ? (g.button + 1) % n : (g.button + 2) % n;
    g.sbIdx = sbIdx;
    g.bbIdx = bbIdx;

    this.shuffleDeck();
    for (const s of g.seats) s.hole = [this.dealCard(), this.dealCard()];

    // 投盲注（现金不足就短码全下，标准规则）
    this.pokerPost(g, g.seats[sbIdx], POKER_SB, '小盲');
    this.pokerPost(g, g.seats[bbIdx], POKER_BB, '大盲');
    g.currentBet = POKER_BB;
    g.minRaise = POKER_BB;

    this.log(
      `🃏 第 ${g.handNo}/${g.maxHands} 手开始 —— 按钮 ${this.pokerName(g.seats[g.button])}，` +
      `${this.pokerName(g.seats[sbIdx])} 小盲 ¥${POKER_SB}，${this.pokerName(g.seats[bbIdx])} 大盲 ¥${POKER_BB}`,
      'action'
    );

    g.actor = bbIdx;
    this.pokerAdvanceFrom(g, bbIdx);
  }

  /**
   * 凑不够两家有筹码 → **不散场**，停在「等筹钱」阶段：
   * 座位全部保留、桌面清空、挂一条 POKER_WAIT_MS 的倒计时。
   * 玩家点「💰 回棋盘筹钱」去抵押 / 拆房 / 挂牌 / 贷款，筹够 ¥50 点「♠ 回牌桌」立刻续上；
   * 倒计时到点还凑不齐才兜底散场（和 21 点下注超时同口径）。
   * ⚠️ 这里的 g 不能清 pending —— 清了就等于「游戏自动结束」，剩下的手数和奖池全没了。
   */
  pokerWaitForMoney(g) {
    this.clearPokerTimers();
    // 等筹钱期间桌上没在发牌 —— 观战席全部排回座位表（座位、标号都保留），
    // 这样「谁在等钱」一眼看得见，broke 期也能点「延时」。
    this.pokerMergeSeats(g);
    g.phase = 'broke';
    g.actor = -1;
    g.street = 'preflop';
    g.board = [];
    g.pot = 0;
    g.currentBet = 0;
    g.minRaise = POKER_BB;
    g.results = null;
    for (const s of g.seats) {
      s.hole = []; s.bet = 0; s.total = 0;
      s.folded = false; s.allIn = false; s.acted = false;
      s.lastAction = null; s.result = null; s.profit = 0;
    }
    g.brokeIds = g.seats.filter((s) => this.pokerStack(s) < POKER_SB).map((s) => s.playerId);
    g.needChips = POKER_SB;
    g.remainHands = Math.max(0, (g.maxHands || 0) - (g.handNo || 0));
    this.refreshGambleTimer(POKER_WAIT_MS);
    const names = g.brokeIds.map((id) => (this.getPlayer(id) || {}).name).filter(Boolean);
    const who = names.length ? names.join('、') : '桌上的人';
    this.log(
      `🃏 筹码不够开局 —— ${who} 至少要凑到 ¥${POKER_SB} 才能继续；` +
      `座位和奖池都留着，${g.remainHands} 手还没打完（${Math.round(POKER_WAIT_MS / 1000)} 秒内点「回牌桌」接着打）`,
      'warn'
    );
    this.fx({ type: 'toast', text: `🃏 ${who} 筹码不足，先回棋盘筹钱 —— 剩下的手数还在桌上`, kind: 'warn' });
    this.sendState();
  }

  /** 投盲注 / 补盲（金额不足自动全下） */
  pokerPost(g, seat, want, label) {
    const stack = this.pokerStack(seat);
    const pay = this.pokerPayIn(seat, Math.min(want, stack));
    if (pay > 0) seat.lastAction = `${label} ¥${pay}`;
    if (pay >= stack) seat.allIn = true;
    if (pay < want) this.log(`🃏 ${this.pokerName(seat)} 现金不足，${label}只投了 ¥${pay}（全下）`, 'info');
  }

  /** 从某个座位之后找下一个该行动的人；-1 = 本轮没人要行动了 */
  pokerNextActor(g, from) {
    const n = g.seats.length;
    for (let i = 1; i <= n; i++) {
      const idx = ((from + i) % n + n) % n;
      const s = g.seats[idx];
      if (!s || s.folded || s.allIn) continue;
      if (!s.acted || s.bet < g.currentBet) return idx;
    }
    return -1;
  }

  /** 本街是否结束：只剩一家 / 全下完毕 / 大家都行动过且注额相等 */
  pokerStreetDone(g) {
    const live = g.seats.filter((s) => !s.folded);
    if (live.length <= 1) return true;
    const actable = live.filter((s) => !s.allIn);
    if (!actable.length) return true;
    return actable.every((s) => s.acted && s.bet === g.currentBet);
  }

  /** 从 from 之后推进行动（会处理「本街已结束」） */
  pokerAdvanceFrom(g, from) {
    if (this.pokerStreetDone(g)) return this.pokerEndStreet(g);
    const next = this.pokerNextActor(g, from);
    if (next < 0) return this.pokerEndStreet(g);
    g.actor = next;
    this.pokerArmAction(g);
    this.sendState();
  }

  /**
   * 玩家动作：fold / check / call / raise(本轮要投到的总额) / allin
   * @returns {boolean} 是否真的执行了 —— **必须返回**，AI 靠它判断要不要兜底。
   *   以前这里是静默 return，AI 一旦算出非法参数就等于把牌桌冻住，
   *   只能等 25 秒倒计时到点替它弃牌（2026-10-18 用户线上实测的卡死就是这个）。
   */
  pokerAction(playerId, action, amount) {
    this.releaseAutoIfCurrent(playerId);
    if (this.phase !== 'playing' || this.busy) return false;
    const g = this.pending;
    if (!g || g.type !== 'poker' || g.phase !== 'play') return false;
    const idx = g.seats.findIndex((s) => s.playerId === playerId);
    if (idx < 0) return false;
    if (idx !== g.actor) {
      this.io.to(this.id).emit('toast', '还没轮到你');
      return false;
    }
    const seat = g.seats[idx];
    if (seat.folded || seat.allIn) return false;

    // 有人中途回棋盘贷了款再回来推全下 → 庄家当场补码，别让「跟不起」把钱退回去
    if (!seat.isBot) this.pokerFundBot(g, false);

    const stack = this.pokerStack(seat);
    const toCall = Math.max(0, g.currentBet - seat.bet);
    const act = String(action || '').toLowerCase();

    if (act === 'fold') {
      if (toCall <= 0) {
        this.io.to(this.id).emit('toast', '不用跟注，可以免费过牌 —— 别白扔一手');
        return false;
      }
      seat.folded = true;
      seat.acted = true;
      seat.lastAction = '弃牌';
      this.log(`🃏 ${this.pokerName(seat)} 弃牌`, 'info');
    } else if (act === 'check') {
      if (toCall > 0) {
        this.io.to(this.id).emit('toast', `还要跟 ¥${toCall} 才能继续，不能过牌`);
        return false;
      }
      seat.acted = true;
      seat.lastAction = '过牌';
    } else if (act === 'call') {
      if (toCall <= 0) {
        this.io.to(this.id).emit('toast', '当前无需跟注，请点「过牌」');
        return false;
      }
      const pay = this.pokerPayIn(seat, Math.min(toCall, stack));
      seat.acted = true;
      if (this.pokerStack(seat) <= 0) seat.allIn = true;
      seat.lastAction = seat.allIn ? `全下 ¥${pay}` : `跟注 ¥${pay}`;
      this.log(`🃏 ${this.pokerName(seat)} ${seat.lastAction}`, 'info');
    } else if (act === 'raise' || act === 'allin') {
      const wantTotal = act === 'allin' ? seat.bet + stack : Math.floor(Number(amount) || 0);
      if (wantTotal <= seat.bet) {
        this.io.to(this.id).emit('toast', '加注额无效');
        return false;
      }
      const cap = seat.bet + stack;
      const isShortAllIn = wantTotal >= cap;
      const finalTotal = Math.min(wantTotal, cap);
      const inc = finalTotal - g.currentBet;
      if (!isShortAllIn && inc < g.minRaise) {
        this.io.to(this.id).emit('toast', `最小加注要再加 ¥${g.minRaise}`);
        return false;
      }
      const pay = this.pokerPayIn(seat, finalTotal - seat.bet);
      seat.acted = true;
      if (this.pokerStack(seat) <= 0) seat.allIn = true;
      if (finalTotal > g.currentBet) {
        const raiseInc = finalTotal - g.currentBet;
        // 合法加注才重开别人的行动权；短码全下不足一个最小加注时不重开
        if (raiseInc >= g.minRaise) {
          g.minRaise = raiseInc;
          for (const s of g.seats) {
            if (s !== seat && !s.folded && !s.allIn) s.acted = false;
          }
        }
        g.currentBet = finalTotal;
        seat.lastAction = `加注到 ¥${finalTotal}${seat.allIn ? '（全下）' : ''}`;
      } else {
        seat.lastAction = `全下 ¥${pay}`;
      }
      this.log(`🃏 ${this.pokerName(seat)} ${seat.lastAction}`, 'action');
    } else {
      return false;
    }

    this.sendState();
    this.pokerAdvanceFrom(g, idx);
    return true;
  }

  /**
   * 行动阶段「延时」：把本次行动的倒计时往后推 POKER_EXTEND_MS，可反复点、不限次数
   * （和 21 点那颗「延时」按钮同一套手感）。
   * 只能**轮到自己行动时**点 —— 德州的倒计时不是全桌共享的一条线（21 点那种），
   * 而是「当前行动者的思考时间」，替别人续时没有意义。
   */
  pokerExtend(playerId) {
    if (this.phase !== 'playing') return;
    const g = this.pending;
    if (!g || g.type !== 'poker') return;
    // 「等筹钱」阶段也允许延时：正在抵押 / 拆房的人需要多一点时间，和 21 点下注期同口径
    if (g.phase === 'broke') {
      const seat = this.pokerSeatOf(playerId);
      if (!seat) return this.io.to(this.id).emit('toast', '只有牌桌上的人才能延时');
      const p0 = this.getPlayer(playerId);
      const now0 = Date.now();
      g.deadline = Math.max(g.deadline || 0, now0) + POKER_EXTEND_MS;
      g.ms = Math.max(g.ms || 0, g.deadline - now0);
      this.armGambleTimeout();
      this.log(`⏳ ${p0 ? p0.name : '玩家'} 延时 ${Math.round(POKER_EXTEND_MS / 1000)} 秒（筹钱窗口往后推）`, 'info');
      return this.sendState();
    }
    if (g.phase !== 'play') return;
    const seat = g.seats[g.actor];
    if (!seat || seat.playerId !== playerId) {
      return this.io.to(this.id).emit('toast', '只有轮到你行动时才能延时');
    }
    const now = Date.now();
    g.deadline = Math.max(g.deadline || 0, now) + POKER_EXTEND_MS;
    // 满格时长取「历史最大窗口」：进度条只会往回涨，不会因为反复延时越画越短
    g.ms = Math.max(g.ms || 0, g.deadline - now);
    this.armGambleTimeout();
    const p = this.getPlayer(playerId);
    this.log(`⏳ ${p ? p.name : '玩家'} 延时 ${Math.round(POKER_EXTEND_MS / 1000)} 秒`, 'info');
    this.sendState();
  }

  /**
   * 本街结束：把各座位的 bet 收进底池 → 发下一条街 → 从按钮左侧继续。
   * 只剩一家时直接结算；全员全下时把剩下的公共牌一次性发完再摊牌。
   */
  pokerEndStreet(g) {
    if (!g || g.type !== 'poker' || g.phase !== 'play') return;
    for (const s of g.seats) {
      if (s.bet) { g.pot += s.bet; s.bet = 0; }
    }
    g.currentBet = 0;
    g.minRaise = POKER_BB;
    for (const s of g.seats) s.acted = false;

    const live = g.seats.filter((s) => !s.folded);
    if (live.length <= 1) return this.pokerSettle(g);

    if (g.street === 'river') return this.pokerSettle(g);

    if (g.street === 'preflop') {
      g.street = 'flop';
      g.board.push(this.dealCard(), this.dealCard(), this.dealCard());
      this.log(`🃏 翻牌：${this.cardsLabel(g.board)}`, 'info');
    } else if (g.street === 'flop') {
      g.street = 'turn';
      g.board.push(this.dealCard());
      this.log(`🃏 转牌：${this.cardsLabel(g.board)}`, 'info');
    } else if (g.street === 'turn') {
      g.street = 'river';
      g.board.push(this.dealCard());
      this.log(`🃏 河牌：${this.cardsLabel(g.board)}`, 'info');
    }

    // 没人还能下注（全下 / 只剩一家能行动）→ 直接把剩下的牌发完摊牌
    const actable = live.filter((s) => !s.allIn);
    if (actable.length <= 1) {
      this.log('🃏 已经没人能继续下注了，把剩下的公共牌发完直接摊牌', 'info');
      return this.pokerRunout(g);
    }

    g.actor = g.button;
    this.sendState();
    this.pokerAdvanceFrom(g, g.button);
  }

  /** 全下后的快速发牌：补齐公共牌 → 摊牌 */
  pokerRunout(g) {
    while (g.board.length < 5) g.board.push(this.dealCard());
    this.log(`🃏 公共牌：${this.cardsLabel(g.board)}`, 'info');
    this.pokerSettle(g);
  }

  /** 结算：只剩一家直接收池；多家摊牌按牌力分主池 + 边池 */
  pokerSettle(g) {
    if (!g || g.type !== 'poker' || g.phase !== 'play') return;
    this.clearPokerTimers();
    const live = g.seats.filter((s) => !s.folded);
    const entries = [];
    for (const s of g.seats) {
      const cards = [...(s.hole || []), ...g.board];
      const best = cards.length >= 5 ? PK.evaluateBest(cards) : null;
      entries.push({
        id: s.playerId, seat: s, amount: s.total || 0, folded: !!s.folded,
        best, key: best ? best.key : null,
      });
    }

    const pot = g.pot;
    // 只剩一家：**不需要比牌**，整池（含所有人弃掉的钱）直接归他。
    // ⚠️ 这里不能走 distributePots —— 翻牌前弃牌时公共牌不到 5 张，牌力算不出来（key 为 null），
    //    边池函数会把所有层当成「没人争」而原路退回，等于弃牌的人把钱拿回去了（2026-10-18 实测）。
    let wins;
    if (live.length === 1) {
      wins = new Map(g.seats.map((s) => [s.playerId, 0]));
      wins.set(live[0].playerId, pot);
    } else {
      wins = PK.distributePots(entries.map((e) => ({ id: e.id, amount: e.amount, folded: e.folded, key: e.key })));
    }

    const results = [];
    let toJackpot = 0;
    for (const e of entries) {
      const won = wins.get(e.id) || 0;
      e.seat.profit = won - (e.seat.total || 0);
      e.seat.result = won > 0 ? 'win' : (e.folded ? 'fold' : 'lose');
      e.seat.handName = e.best ? PK.describeHand(e.best) : null;
      if (!e.folded) e.seat.reveal = true;
      let potIn = 0;
      if (won > 0) {
        if (e.seat.isBot) {
          // 🏦 庄家赢池子：**自己投进去的那份退回筹码堆**（本来就是银行垫的），
          //    只有从真人手上赢来的净部分才进「游乐场奖池」—— 和 21 点庄家赢注金入池同一口径。
          //    这样 AI 的筹码堆长期稳定在买入额附近，钱只会从玩家单向流进奖池。
          const back = Math.min(won, e.seat.total || 0);
          e.seat.stack = (e.seat.stack || 0) + back;
          potIn = won - back;
          if (potIn > 0) {
            toJackpot += potIn;
            this.pot += potIn;
            this.fx({ type: 'pot', value: this.pot });
          }
        } else {
          this.pokerPayout(e.seat, won);
        }
      }
      results.push({
        playerId: e.id,
        name: this.pokerName(e.seat),
        isBot: !!e.seat.isBot,
        won,
        potIn,
        profit: e.seat.profit,
        folded: !!e.folded,
        handName: e.seat.handName,
      });
    }
    g.pot = 0;
    for (const s of g.seats) s.bet = 0;

    // 播报：谁赢了、什么牌、赢多少
    const winners = results.filter((r) => r.won > 0).sort((a, b) => b.won - a.won);
    if (live.length === 1) {
      this.log(`🃏 ${winners[0] ? winners[0].name : this.pokerName(live[0])} 直接收下底池 ¥${pot}（其他人都弃牌）`, 'good');
    } else if (winners.length) {
      const tip = winners.map((w) => `${w.name} ${w.handName || ''} 赢 ¥${w.won}`).join('；');
      this.log(`🃏 摊牌（${this.cardsLabel(g.board)}）：${tip}`, 'good');
    }
    if (toJackpot > 0) {
      this.log(`🏦 庄家赢走的 ¥${toJackpot} 进了游乐场奖池（现 ¥${this.pot}）`, 'good');
    }

    g.results = results;
    g.phase = 'result';
    g.actor = -1;
    // 观战座位排回桌面上（结算面板要能看到「他在观战」，下一手也由他决定要不要参战）
    this.pokerMergeSeats(g);

    // 领奖进度：只有**桌主**记（踩中游乐场的那个人），单手净赚 > 0 算一把
    const owner = g.seats.find((s) => s.playerId === g.ownerId);
    if (owner && !owner.sitOut && (owner.profit || 0) > 0) {
      g.ownerWins = (g.ownerWins || 0) + 1;
      const op = this.getPlayer(g.ownerId);
      if (op) this.settleCasinoRound(op, true);
    }

    if (g.handNo >= g.maxHands) return this.pokerFinishRound(g);
    this.refreshGambleTimer(POKER_RESULT_MS);
    this.sendState();
  }

  /** 一手打完后：还能继续就等桌主点「下一手」，手数用尽则收摊 */
  pokerFinishRound(g) {
    const wins = g.ownerWins || 0;
    this.log(
      `🃏 本桌 ${g.maxHands} 手打完 —— 桌主赢 ${wins}/${g.needWins} 手` +
      `${wins >= g.needWins ? '，已达成领奖条件' : '，奖池留在桌上'}`,
      'info'
    );
    g.phase = 'result';
    g.done = true;
    this.refreshGambleTimer(POKER_RESULT_MS);
    this.sendState();
  }

  /** 下一手（桌主可提前点；倒计时到点也会自动走） */
  pokerNextHand(playerId) {
    this.releaseAutoIfCurrent(playerId);
    const g = this.pending;
    if (!g || g.type !== 'poker') return;
    if (g.done) return this.finishPoker();
    if (g.phase !== 'result' && g.phase !== 'broke') {
      return this.io.to(this.id).emit('toast', '这一手还没打完');
    }
    if (playerId !== g.ownerId) return this.io.to(this.id).emit('toast', '等开桌的人决定要不要继续');
    this.pokerStartHand(g);
  }

  /** 牌桌超时兜底：当前行动者自动过牌 / 弃牌；结算阶段到点开下一手或散场 */
  timeoutPoker() {
    const g = this.pending;
    if (!g || g.type !== 'poker') return;
    if (g.phase === 'ready') {
      // 准备窗口到点：桌主没点也开始（这期间回合计时挂起，不兜底就整局卡死）
      return this.pokerStartHand(g);
    }
    if (g.phase === 'broke') {
      // 筹钱窗口到了：凑齐了就接着打完剩下的手数，还凑不齐才兜底散场
      const ready = g.seats.filter((s) => this.pokerStack(s) > 0);
      if (ready.length >= 2) return this.pokerStartHand(g);
      this.log(`🃏 筹钱时间到，桌上仍凑不够两家 —— 牌桌散了（奖池 ¥${this.pot} 留在场上）`, 'warn');
      return this.finishPoker();
    }
    if (g.phase === 'result') {
      if (g.done) return this.finishPoker();
      return this.pokerStartHand(g);
    }
    const seat = g.seats[g.actor];
    if (!seat) return this.finishPoker();
    const toCall = Math.max(0, g.currentBet - seat.bet);
    this.log(`⏳ ${this.pokerName(seat)} 超时，自动${toCall > 0 ? '弃牌' : '过牌'}`, 'warn');
    this.pokerAction(seat.playerId, toCall > 0 ? 'fold' : 'check');
  }

  /** 散场：收掉牌桌（只清状态，不动回合流程） */
  closePokerTable() {
    const g = this.pending;
    this.clearPokerTimers();
    this.pending = null;
    if (!g || g.type !== 'poker') return;
    // ⚠️ 一手牌打到一半就被收桌（桌主点「结束回合」/ 超时兜底）：
    //    池子里的钱是真实扣过的，必须原路退回，否则等于凭空吞掉玩家的现金。
    if (g.phase === 'play') {
      let back = 0;
      for (const s of g.seats) {
        const amt = s.total || 0;
        if (amt > 0) { this.pokerPayout(s, amt); back += amt; s.total = 0; s.bet = 0; }
      }
      if (back > 0) this.log(`🃏 没打完的这一手，桌上的 ¥${back} 原路退回`, 'info');
    }
    for (const p of this.players) this.closeCasinoRound(p, g.tid);
    const host = this.getPlayer(g.ownerId);
    this.log(`🃏 ${host ? host.name : '牌桌'} 的德州扑克桌散场了`, 'info');
  }

  /** 散场：收掉牌桌 → 把回合倒计时补回来 → 交回合 */
  finishPoker() {
    this.closePokerTable();
    this.sendState();
    this.resumeTurnTimer(PANEL_GRACE_MS);
    this.finishTurnIfReady(false);
  }

  /**
   * 德州牌桌的半暗牌视图：别人的底牌一律不下发（结果阶段才全亮）。
   * 前端拿 `holeCount` 画牌背，所以绝不能把整手牌塞进 state。
   */
  pokerView(viewerId) {
    const g = this.pending;
    if (!g || g.type !== 'poker') return g;
    const revealAll = g.phase === 'result';
    return {
      ...g,
      seats: (g.seats || []).map((s) => {
        const reveal = revealAll || s.playerId === viewerId;
        const cards = [...(s.hole || []), ...(g.board || [])];
        const shown = reveal ? s.hole : [];
        return {
          ...s,
          hole: shown,
          holeCount: (s.hole || []).length,
          hiddenCount: (s.hole || []).length - shown.length,
          handName: reveal && cards.length >= 5 ? PK.describeHand(PK.evaluateBest(cards)) : null,
        };
      }),
    };
  }

  /* =========================================================
     🎛 GM 调试台
     只在 GM 版（本分支）生效：自定义骰子、传送落点、指定 21 点牌序。
     任何房间内玩家都能操作 —— 这是测试版，故意不做权限校验。
     ========================================================= */

  /** 设置 / 清除固定点数：d1、d2 为 null 即恢复随机。
   *  targetId 省略 / 空 → 作用于「所有人」（全局，下一个掷骰的人吃）；
   *  传 targetId → 只作用于该玩家（他掷骰 / 监狱掷骰都吃）。 */
  gmSetDice(playerId, { d1, d2, lock, targetId } = {}) {
    const p = this.getPlayer(playerId);
    if (!p) return;
    const target = targetId ? this.getPlayer(targetId) : null;
    if (d1 == null || d2 == null) {
      if (target) {
        delete this.gm.byPlayer[target.id];
        this.log(`🎛 ${p.name} 恢复了 ${target.name} 的骰子（随机）`, 'info');
      } else {
        this.gm.dice = null;
        this.gm.lock = false;
        this.log(`🎛 ${p.name} 取消了全员固定点数，骰子恢复随机`, 'info');
      }
    } else {
      const a = Math.min(6, Math.max(1, Math.round(Number(d1)) || 1));
      const b = Math.min(6, Math.max(1, Math.round(Number(d2)) || 1));
      if (target) {
        this.gm.byPlayer[target.id] = { d: [a, b], lock: !!lock };
      } else {
        this.gm.dice = [a, b];
        this.gm.lock = !!lock;
      }
      const who = target ? target.name : '所有人';
      this.log(
        `🎛 ${p.name} 把 ${who} 的骰子设为 ${a} + ${b}${lock ? '（锁定，每把都这样）' : '（只生效一次）'}`,
        'action'
      );
    }
    this.sendState();
  }

  /** 传送：把当前回合玩家直接挪到 idx 格并触发落点结算（不结算途经 GO 的工资）。
   *  谁点的都行 —— 一律作用于「当前回合玩家」，避免多人联调时互相把棋子挪乱。 */
  async gmTeleport(playerId, idx) {
    if (this.phase !== 'playing' || this.busy) return;
    const cur = this.currentPlayer();
    const who = this.getPlayer(playerId);
    const p = cur;
    if (!p || !who) return;
    const target = ((Math.round(Number(idx)) || 0) % BOARD.length + BOARD.length) % BOARD.length;
    this.busy = true;
    this.pending = null;
    if (!this.dice[0]) this.dice = [1, 1];   // 让「本回合已掷过骰」成立，之后能正常结束回合
    p.pos = target;
    this.fx({ type: 'move', playerId: p.id, path: [target], teleport: true });
    this.log(`🎛 ${who.name} 把 ${p.name} 传送到 ${target} · ${BOARD[target].name}`, 'action');
    this.sendState();
    await this.resolveLanding(p, this.dice);
    this.busy = false;
    this.sendState();
    this.finishTurnIfReady(false);
  }

  /** 指定 21 点的发牌序列：'A,K,10' 或 ['A','K','10']；留空 = 恢复随机 */
  gmSetDeck(playerId, ranks) {
    const p = this.getPlayer(playerId);
    if (!p) return;
    const list = (Array.isArray(ranks) ? ranks : String(ranks || '').split(/[\s,，、]+/))
      .map((r) => String(r).trim().toUpperCase())
      .filter(Boolean);
    if (!list.length) {
      this.gm.deck = null;
      this.log(`🎛 ${p.name} 清空了指定牌序，21 点恢复随机发牌`, 'info');
    } else {
      const suits = ['♠', '♥', '♦', '♣'];
      this.gm.deck = list.map((r, i) => ({ r, s: suits[i % 4] }));
      this.log(
        `🎛 ${p.name} 把 21 点牌序设为 ${list.join(' ')}（${list.length} 张，发完恢复随机）`,
        'action'
      );
    }
    this.sendState();
  }

  /** 发放 / 回收道具（GM 专用）：kind = 'ticket' | 'landmark'，count 可为负（负数 = 收回）。
   *  targetId 省略 / 空 → 当前回合玩家。
   *  车票故意不受 PARK_TICKET_MAX 限制 —— 调试要看「满仓之后」的行为时得有办法塞进去。 */
  gmGrantItem(playerId, { kind, count, targetId } = {}) {
    const who = this.getPlayer(playerId);
    if (!who) return;
    const target = (targetId ? this.getPlayer(targetId) : null) || this.currentPlayer();
    if (!target) return;
    const field = kind === 'ticket' ? 'parkTickets' : kind === 'landmark' ? 'landmarkCards' : null;
    const label = kind === 'ticket' ? '游乐场车票' : '地标凭证';
    if (!field) return;
    const n = Math.trunc(Number(count)) || 0;
    if (!n) return;
    const before = target[field] || 0;
    target[field] = Math.max(0, Math.min(99, before + n));
    const diff = target[field] - before;
    if (!diff) {
      this.io.to(this.id).emit('toast', `${target.name} 的${label}已是 ${before} 张，没变化`);
      return;
    }
    const verb = diff > 0 ? '发放' : '收回';
    this.log(
      `🎛 ${who.name} 给 ${target.name} ${verb} ${Math.abs(diff)} 张「${label}」（现有 ${target[field]} 张）`,
      'action'
    );
    this.sendState();
  }

  async applyCard(p, card) {
    switch (card.type) {
      case 'money': {
        if (card.amount >= 0) {
          p.money += card.amount;
          this.fx({ type: 'money', playerId: p.id, amount: card.amount });
        } else {
          await this.payTo(p, 'bank', -card.amount);
        }
        break;
      }
      case 'move': {
        await this.moveTo(p, card.to, { collectGo: true });
        await sleep(200);
        await this.resolveLanding(p, this.dice[0] ? this.dice : [3, 4]);
        break;
      }
      case 'nearest': {
        // 目标在抽卡时（resolveLanding）已经算好；这里兜一手是给「直接 applyCard 注入卡」
        // 的调用方（GM 调试台 / 测试服的 test:card），保证不依赖外面先算过。
        this.fillNearestCard(p, card);
        await this.moveTo(p, card.to, { collectGo: true });
        await sleep(200);
        await this.resolveLanding(p, this.dice[0] ? this.dice : [3, 4]);
        break;
      }
      case 'moveRelative': {
        // 负数 = 后退（「后退三格」），真的一格一格退回去；正数才向前绕行
        if (card.offset < 0) await this.moveBack(p, -card.offset);
        else await this.moveTo(p, (p.pos + card.offset) % 40, { collectGo: false });
        await sleep(200);
        await this.resolveLanding(p, this.dice[0] ? this.dice : [3, 4]);
        break;
      }
      case 'repairs': {
        let houses = 0, hotels = 0;
        this.board.forEach((cell, i) => {
          if (cell.owner !== p.id) return;
          // 🚄 铁路扩能 / ⚡ 公用扩容不是「房子」，不该被房屋维修费算进去
          if (BOARD[i].type !== 'property') return;
          if (cell.houses === 5) hotels++;
          else houses += cell.houses;
        });
        const cost = houses * card.house + hotels * card.hotel;
        if (cost > 0) {
          this.log(`🔧 ${p.name} 房屋维修费：${houses} 栋房 + ${hotels} 间旅馆 = ¥${cost}`, 'warn');
          await this.payTo(p, 'pot', cost);
        } else {
          this.log(`${p.name} 没有任何房产，无需支付维修费`, 'info');
        }
        break;
      }
      case 'payEach': {
        // 一次性欠「每位玩家 ¥X」：真人手动玩家由 payTo 逐笔累加成**同一笔**待办，
        // 自己筹够再一起付清 —— 不再「只扣得起的那部分」（那样现金 0 就能白嫖整张卡）。
        const others = this.alivePlayers().filter((o) => o.id !== p.id);
        if (!others.length) break;
        const total = others.length * card.amount;
        this.log(`💸 ${p.name} 需向 ${others.length} 位玩家各支付 ¥${card.amount}（共 ¥${total}）`, 'warn');
        for (const other of others) {
          if (p.bankrupt) break;
          await this.payTo(p, other, card.amount, { quiet: true });
        }
        // 逐笔挂账时压掉了气泡，这里按合并后的总额补一条
        if (this.pending && this.pending.type === 'debt' && this.pending.playerId === p.id) {
          this.log(`💸 ${p.name} 现金不足，共欠 ¥${this.pending.owe}，需要筹钱`, 'warn');
          this.fx({ type: 'toast', text: `现金不足，需要筹钱 ¥${this.pending.owe}`, kind: 'warn' });
        }
        break;
      }
      case 'collectEach': {
        let total = 0;
        for (const other of this.alivePlayers()) {
          if (other.id === p.id) continue;
          const pay = Math.min(card.amount, Math.max(0, other.money));
          other.money -= pay;
          p.money += pay;
          total += pay;
          this.fx({ type: 'money', playerId: other.id, amount: -pay });
        }
        if (total > 0) {
          this.fx({ type: 'money', playerId: p.id, amount: total });
          this.log(`🎂 ${p.name} 从每位玩家收到 ¥${card.amount}，共 ¥${total}`, 'good');
        }
        break;
      }
      case 'freeJail': {
        p.jailCards++;
        this.log(`🎟 ${p.name} 获得一张免费出狱卡`, 'good');
        break;
      }
      case 'parkTicket': {
        // 🎫 发一张游乐场车票（像出狱卡那样存着，玩家自己挑时机用）。
        // 有上限：满仓后抽到的这张折算现金，免得有人囤一堆票攒着一次性用。
        if ((p.parkTickets || 0) >= PARK_TICKET_MAX) {
          p.money += PARK_TICKET_CASH;
          this.fx({ type: 'money', playerId: p.id, amount: PARK_TICKET_CASH });
          this.log(
            `🎫 ${p.name} 的游乐场车票已满 ${PARK_TICKET_MAX} 张，这张折算成 ¥${PARK_TICKET_CASH}`,
            'info'
          );
        } else {
          p.parkTickets = (p.parkTickets || 0) + 1;
          this.log(
            `🎫 ${p.name} 获得一张「游乐场车票」（共 ${p.parkTickets} 张，可在个人信息面板随时使用）`,
            'good'
          );
        }
        break;
      }
      case 'landmark': {
        // 🏛 发一张地标凭证（和车票一样存着，玩家自己挑时机 / 挑地块用）。
        // **不设持有上限**：卡片只影响一块地，囤再多也要有地可挂，不构成"攒一堆一次性爆"。
        p.landmarkCards = (p.landmarkCards || 0) + 1;
        this.log(
          `🏛 ${p.name} 获得一张「地标凭证」（共 ${p.landmarkCards} 张，可在自己回合对任意一块自有地块使用）`,
          'good'
        );
        break;
      }
      case 'jail': {
        await this.goToJail(p, 'card');
        break;
      }
    }
  }

  /* ---------------- 金钱 ---------------- */

  /**
   * to: 玩家对象 | 'bank' | 'pot'
   * opts.force  —— 强制走「立刻扣款 + 不够就地变卖」（人机、托管、超时兜底用）
   * opts.notice —— 付清后要补发的操作气泡（付不起时先挂着，等筹到钱再播）
   * opts.quiet  —— 挂待办时不写战报 / 不弹气泡（「董事长卡」那种一张卡欠多人的合并场景用）
   */
  async payTo(from, to, amount, opts = {}) {
    if (amount <= 0 || !from) return;
    if (from.bankrupt) return;              // 已出局的玩家不再参与结算

    // 人机 / 托管中 / 掉线兜底 → 老路子：先扣款，不够就地自动变卖
    if (opts.force || !this.isManual(from)) {
      from.money -= amount;
      this.fx({ type: 'money', playerId: from.id, amount: -amount });
      this.credit(to, amount);
      if (from.money < 0) await this.liquidate(from, to, 0);
      if (from.bankrupt) from.money = 0;    // 破产后现金归零，杜绝负数残留
      this.sendState();
      return;
    }

    // 真人手动：钱够就直接付，一切照旧
    if (from.money >= amount) {
      from.money -= amount;
      this.fx({ type: 'money', playerId: from.id, amount: -amount });
      this.credit(to, amount);
      this.sendState();
      return;
    }

    // 钱不够 → 一分不扣、一寸地不动，挂成一笔「筹钱待办」等他本人处置
    this.openDebt(from, to, amount, opts.notice, opts.quiet);
  }

  /** 收款方入账：'pot' 进奖池、'bank' 回银行、玩家进对方钱包 */
  credit(to, amount) {
    if (amount <= 0) return;
    if (to === 'pot') {
      this.pot += amount;
      this.fx({ type: 'pot', value: this.pot });
    } else if (to !== 'bank' && to) {
      to.money += amount;
      this.fx({ type: 'money', playerId: to.id, amount });
    }
  }

  /**
   * 付不起 → 挂成一笔待办：**一根手指都不碰他的地产**，弹面板等他自己抵押 / 拆房 / 卖地筹钱。
   * 同一回合的多笔欠款合并成一笔，付清时一起结算。
   * @param {boolean} quiet 不写战报 / 不弹气泡（同一次「欠多人」的后续几笔用它，由调用方补一条总额）
   */
  openDebt(p, to, amount, notice = null, quiet = false) {
    if (!p || p.bankrupt || amount <= 0) return;
    const toKind = to === 'pot' ? 'pot' : (to === 'bank' || !to) ? 'bank' : 'player';
    const entry = {
      toKind,
      toId: toKind === 'player' ? to.id : null,
      toName: toKind === 'player' ? to.name : (toKind === 'pot' ? '游乐场奖池' : '银行'),
      toEmoji: toKind === 'player' ? (to.emoji || '') : '',
      amount,
    };
    if (this.pending && this.pending.type === 'debt' && this.pending.playerId === p.id) {
      this.pending.ows.push(entry);
    } else {
      this.pending = { type: 'debt', playerId: p.id, ows: [entry], notices: [] };
    }
    if (notice) this.pending.notices.push(notice);
    this.pending.owe = this.pending.ows.reduce((s, o) => s + o.amount, 0);
    this.pending.title = debtTitle(this.pending);
    this.ensureTurnTime(PANEL_GRACE_MS);          // 给足凑钱时间，别面板刚弹出来就超时
    if (!quiet) {
      this.log(`💸 ${p.name} 现金不足，需要筹钱 ¥${this.pending.owe}（${entry.toName}）`, 'warn');
      this.fx({ type: 'toast', text: `现金不足，需要筹钱 ¥${this.pending.owe}`, kind: 'warn' });
    }
    this.sendState();
  }

  /** 玩家点「付清」：钱够了才结账，然后本回合继续（贷款到期的催缴单则是换人） */
  settleDebt(playerId) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    const d = this.pending;
    if (!p || !d || d.type !== 'debt' || d.playerId !== playerId) return;
    if (p.money < d.owe) return this.io.to(this.id).emit('toast', `现金还差 ¥${d.owe - p.money}`);
    this.payDebt(p);
    this.log(
      (d.loanDue || d.sharkDue)
        ? `✅ ${p.name} 凑齐 ¥${d.owe}，还清了${d.sharkDue ? '高利贷' : '银行贷款'}`
        : `✅ ${p.name} 凑齐并付清了 ¥${d.owe}`,
      'good'
    );
    this.sendState();
    this.afterDebt(d);
  }

  /** 把挂起的欠款真正结掉（扣款 + 入账 + 补发该有的气泡） */
  payDebt(p, d = this.pending) {
    if (!p || !d || d.type !== 'debt' || p.money < d.owe) return false;
    if (this.pending === d) this.pending = null;
    p.money -= d.owe;
    this.fx({ type: 'money', playerId: p.id, amount: -d.owe });
    for (const o of d.ows) {
      this.credit(o.toKind === 'player' ? this.getPlayer(o.toId) : o.toKind, o.amount);
    }
    // 挂的是「贷款到期」催缴单 → 顺手把贷款清掉（钱已经在上面按 owe 扣过）
    if (d.loanDue && p.loan) {
      p.loan = null;
      this.notifyDeed('loanRepaid', p, null, { amount: d.owe });
    }
    // 🦈 高利贷到期同理（两档互斥，不会同时命中）
    if (d.sharkDue && p.shark) {
      p.shark = null;
      this.notifyDeed('sharkRepaid', p, null, { amount: d.owe });
    }
    (d.notices || []).forEach((n) => this.notifyDeed(n.kind, p, n.tile == null ? null : n.tile, n.extra || {}));
    return true;
  }

  /** 实在凑不齐 → 自愿宣告破产（资产按现有规则归债主 / 银行） */
  debtBankrupt(playerId) {
    const p = this.getPlayer(playerId);
    const d = this.pending;
    if (!p || !d || d.type !== 'debt' || d.playerId !== playerId) return;
    const one = d.ows[0];
    const creditor = d.ows.length === 1 && one.toKind === 'player' ? this.getPlayer(one.toId) : 'bank';
    this.pending = null;
    this.log(`💀 ${p.name} 无力偿还 ¥${d.owe}，宣告破产`, 'bad');
    this.bankrupt(p, creditor);
    this.sendState();
    this.afterDebt(d);
  }

  /**
   * 一键凑钱：按「先抵押空置地产、再拆房」凑到够付就停手，绝不多动一处资产。
   * 凑不够就继续挂着等他本人拿主意（不会自动把他送走）。
   */
  async quickRaise(playerId) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    const d = this.pending;
    if (!p || !d || d.type !== 'debt' || d.playerId !== playerId) return;
    await this.raiseCash(p, d.owe);
    if (p.money >= d.owe) {
      this.payDebt(p);
      const isLoan = d.loanDue || d.sharkDue;
      this.log(
        isLoan
          ? `⚡ ${p.name} 一键凑钱，还清了${d.sharkDue ? '高利贷' : '银行贷款'} ¥${d.owe}`
          : `⚡ ${p.name} 一键凑钱，付清了 ¥${d.owe}`,
        'good'
      );
      this.sendState();
      this.afterDebt(d);
      return;
    }
    this.io.to(this.id).emit('toast', `能动的地产都动了，还差 ¥${d.owe - p.money}`);
    this.sendState();
  }

  /** 筹钱超时兜底：系统替他变卖（抵押优先、后拆房），凑够就付掉，仍不够才破产 */
  async forceSettleDebt(p) {
    const d = this.pending;
    if (!p || !d || d.type !== 'debt' || d.playerId !== p.id) return;
    this.pending = null;                       // 先摘掉待办，免得和破产气泡 / 面板打架
    const one = d.ows[0];
    const creditor = d.ows.length === 1 && one.toKind === 'player' ? this.getPlayer(one.toId) : 'bank';
    this.log(`⏳ ${p.name} 筹钱时间到，系统代为变卖资产`, 'warn');
    this.fx({ type: 'toast', text: '筹钱超时，系统代为变卖资产', kind: 'warn' });
    await this.liquidate(p, creditor, d.owe);
    if (!p.bankrupt && p.money >= d.owe) {
      this.payDebt(p, d);
      this.log(
        (d.loanDue || d.sharkDue)
          ? `✅ ${p.name} 变卖资产后还清了${d.sharkDue ? '高利贷' : '银行贷款'} ¥${d.owe}`
          : `✅ ${p.name} 变卖资产后付清了 ¥${d.owe}`,
        'good'
      );
    }
    this.sendState();
    this.afterDebt(d);
  }

  /**
   * 变卖资产凑钱：先把「本街区没有建筑」的空置地产押给银行（半价，房子全保住），
   * 不够再拆房子（回收一半建造费）；拆完又会有地变得可抵押 —— 循环到凑够为止。
   * @param {number} target 现金要达到的绝对值（不是「还差多少」）
   */
  async raiseCash(p, target) {
    const goal = Math.max(0, target);
    let count = 0, raised = 0, guard = 0;
    while (p.money < goal && guard++ < 400) {
      const bare = this.mortgageCandidates(p);
      if (bare.length) {
        const idx = bare[0];
        const tile = BOARD[idx];
        const value = mortgagePrice(tile.price);
        if (this.clearListing(idx)) this.log(`↩️ 「${tile.name}」已抵押，挂牌自动撤下`, 'info');
        this.board[idx].mortgaged = true;
        p.money += value; count++; raised += value;
        this.log(`🏦 ${p.name} 抵押「${tile.name}」获得 ¥${value}`, 'warn');
        continue;
      }
      const built = this.demolishCandidates(p);
      if (built.length) {
        const idx = built[0];
        const tile = BOARD[idx];
        const refund = Math.floor(buildCostOf(tile) / 2);
        this.board[idx].houses--;
        p.money += refund; count++; raised += refund;
        this.log(`🔨 ${p.name} 拆除「${tile.name}」${tile.type === 'property' ? '一级建筑' : '一级扩能'}，回收 ¥${refund}`, 'warn');
        continue;
      }
      break;                                   // 再没有能动的东西了
    }
    return { count, raised };
  }

  /** 可抵押的空置地产（与手动抵押同一套规则）：自己名下、未抵押、无建筑、自己同街区也没建筑 */
  mortgageCandidates(p) {
    const list = [];
    this.board.forEach((cell, i) => {
      if (cell.owner !== p.id || cell.mortgaged || cell.houses > 0) return;
      const tile = BOARD[i];
      if (tile.group && groupMembers(tile.group).some((k) => this.board[k].owner === p.id && this.board[k].houses > 0)) return;
      list.push(i);
    });
    return list.sort((a, b) => BOARD[a].price - BOARD[b].price);   // 便宜的先押，损失最小
  }

  /** 可拆的地产：自己名下、有建筑（房子多的先拆，回血快）。不看同街区别人家的楼层 */
  demolishCandidates(p) {
    const list = [];
    this.board.forEach((cell, i) => { if (cell.owner === p.id && cell.houses > 0) list.push(i); });
    return list.sort((a, b) => this.board[b].houses - this.board[a].houses);
  }

  /**
   * 自动变卖资产还债（人机 / 托管 / 筹钱超时的兜底）；仍不够则破产。
   * @param {number} target 现金要达到的绝对值，默认 0（把负数补平）
   */
  async liquidate(p, creditor, target = 0) {
    const goal = Math.max(0, target);
    this.log(`⚠️ ${p.name} 现金不足，开始自动变卖资产……`, 'warn');
    this.clearListingsOf(p.id);          // 变卖期间先把自己的挂牌收掉，避免中途被人买走
    this.clearTicketListingsOf(p.id, true);   // 🎫 车票挂牌也收掉，冻结的那张还给本人
    await sleep(500);

    const { count, raised } = await this.raiseCash(p, goal);

    if (p.money < goal) {
      this.bankrupt(p, creditor, { liquidated: count });
    } else {
      this.log(`✅ ${p.name} 变卖资产后度过难关`, 'info');
      if (count > 0) this.notifyDeed('liquidate', p, null, { count, gain: raised });
    }
  }

  /** opts.reason：'bust' 还不起债（默认）/ 'leave' 主动退房 —— 后者不弹气泡 */
  bankrupt(p, creditor, opts = {}) {
    if (p.bankrupt) { p.money = 0; return; }   // 幂等：重复调用也不会留下负数
    const cash = Math.max(0, p.money);
    const toPlayer = creditor && typeof creditor === 'object' && !creditor.bankrupt ? creditor : null;

    if (toPlayer) {
      toPlayer.money += cash;
      this.log(`💀 ${p.name} 破产！所有资产转移给 ${toPlayer.name}（现金 ¥${cash}）`, 'bad');
    } else {
      this.log(`💀 ${p.name} 破产！名下资产收归银行`, 'bad');
    }
    p.money = 0;
    p.bankrupt = true;
    p.jail = false;
    p.jailCards = 0;
    p.parkTickets = 0;                   // 🎫 车票随破产作废
    p.landmarkCards = 0;                 // 🏛 地标凭证同样作废（人出局了，认证也没意义）
    p.loan = null;                       // 贷款 / 高利贷随破产清算，不留负资产
    p.shark = null;
    this.clearListingsOf(p.id);          // 名下的挂牌跟着作废
    this.clearTicketListingsOf(p.id);    // 🎫 车票挂牌一并作废（票已随破产清零，不归还）

    // 全房间播报：谁出局了、剩下的资产归了谁 —— 这件事以前只有一句没名没姓的 toast
    if (opts.reason !== 'leave') {
      this.notifyDeed('bankrupt', p, null, {
        toName: toPlayer ? toPlayer.name : '',
        toEmoji: toPlayer ? toPlayer.emoji : '',
        cash,
        liquidated: opts.liquidated || 0,
      });
    }

    if (p.isBot) this.botTalk(p, ['我还会回来的……', '唉，破产了', '下次一定赢回来']);

    this.board.forEach((cell, i) => {
      if (cell.owner !== p.id) return;
      // 🏛 地标是「业主自己申请的认证」，随原业主出局一起失效 ——
      // 跟着产权送给债主的话，一次破产继承就能白得 ×16 的杀器，等于把雪球直接锁死。
      cell.landmark = 0;
      if (toPlayer) {
        cell.owner = toPlayer.id;
      } else {
        cell.owner = null;
        cell.houses = 0;
        cell.mortgaged = false;
      }
    });

    this.fx({ type: 'bankrupt', playerId: p.id });
    this.checkGameOver();
  }

  /* ---------------- 回合内操作 ---------------- */

  buyProperty(playerId) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || !this.pending || this.pending.type !== 'buy' || this.pending.playerId !== playerId) return;
    const tile = BOARD[this.pending.tile];
    if (p.money < tile.price) return;

    p.money -= tile.price;
    this.board[tile.i].owner = p.id;
    const idx = this.pending.tile;
    this.pending = null;
    this.fx({ type: 'bought', tile: idx, playerId: p.id });
    this.log(`🏷 ${p.name} 以 ¥${tile.price} 买下了「${tile.name}」`, 'good');
    this.notifyDeed('buy', p, idx, { amount: tile.price });
    if (p.isBot && Math.random() < 0.22) {
      this.botTalk(p, ['这块地我要了！', '好地段，果断拿下～', '嘿嘿，又赚一块', '买它！'][Math.floor(Math.random() * 4)]);
    }

    // 拥有整组提示
    if (tile.group && ownsFullGroup(this, p.id, tile.group)) {
      this.log(`🎉 ${p.name} 集齐了「${GROUPS[tile.group].label}」整个街区！该街区所有档位过路费翻倍`, 'good');
      this.notifyDeed('monopoly', p, idx, {
        group: GROUPS[tile.group].label,
        groupColor: GROUPS[tile.group].color,
      });
    }
    this.finishTurnIfReady(this.canRollAgain);
  }

  passProperty(playerId) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || !this.pending || this.pending.type !== 'buy' || this.pending.playerId !== playerId) return;
    const tile = BOARD[this.pending.tile];
    this.pending = null;
    this.log(`${p.name} 放弃购买「${tile.name}」`, 'info');
    if (p.isBot && Math.random() < 0.14) {
      this.botTalk(p, ['这地不值这个价', '算了，留着现金', '再看看吧'][Math.floor(Math.random() * 3)]);
    }
    this.finishTurnIfReady(this.canRollAgain);
  }

  payJail(playerId) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || !this.pending || this.pending.type !== 'jail' || this.pending.playerId !== playerId) return;
    if (p.money < JAIL_BAIL) { this.io.to(this.id).emit('toast', '现金不足，无法缴纳保释金'); return; }
    p.jail = false;
    p.jailTurns = 0;
    this.pending = null;
    this.pot += JAIL_BAIL;
    p.money -= JAIL_BAIL;
    this.fx({ type: 'money', playerId: p.id, amount: -JAIL_BAIL });
    this.fx({ type: 'pot', value: this.pot });
    this.log(`💵 ${p.name} 缴纳保释金 ¥${JAIL_BAIL}，重获自由`, 'info');
    this.notifyDeed('jailout', p, null, { how: 'bail', amount: JAIL_BAIL });
    this.sendState();
    this.canRollAgain = false;
    this.scheduleAutoPlay();
  }

  useJailCard(playerId) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || !this.pending || this.pending.type !== 'jail' || this.pending.playerId !== playerId) return;
    if (p.jailCards <= 0) return;
    p.jailCards--;
    p.jail = false;
    p.jailTurns = 0;
    this.pending = null;
    this.log(`🎟 ${p.name} 使用免费出狱卡，离开了监狱`, 'good');
    this.notifyDeed('jailout', p, null, { how: 'card' });
    this.sendState();
    this.canRollAgain = false;
    this.scheduleAutoPlay();
  }

  /* ---------------- 建造 / 抵押 ---------------- */

  /**
   * 建造条件（大富翁经典规则：走到自己的地皮就能加盖）
   * - 地必须是自己的、未抵押
   * - **地产**：0~4 级房子、第 5 级旅馆，到顶不能再建，同街区要均衡推进
   * - **铁路 / 公用事业**：0~3 级「扩能 / 扩容」，各自独立，没有均衡要求
   *   （街区均衡是「同色地块互相牵制」的规则，铁路/公用事业不成街区，硬套只会让人困惑）
   * - 现金足够支付本级的建造费
   *
   * 盖不动时到底卡在哪一条，见 buildBlockReason()。canBuild 只是它的布尔外壳：
   * 「回到自己的地皮却什么也没发生」是玩家最容易当成 bug 的体验，
   * 所以落点提示会带着具体原因去弹面板（尤其是「钱不够」要给出筹钱入口）。
   */
  canBuild(p, idx) {
    return this.buildBlockReason(p, idx) === null;
  }

  /**
   * 这块地现在盖不了的原因（null = 可以盖）
   * - 'type' / 'owner' / 'mortgaged'：根本不该弹加盖面板
   * - 'max'：地产已是旅馆 / 铁路已扩到 3 级 / 公用已扩到 3 级
   * - 'balance'：同街区要均衡推进，得先给楼少的那块盖（仅地产）
   * - 'money'：现金不够这一次的建造费（可以抵押筹钱再回来盖）
   */
  buildBlockReason(p, idx) {
    const tile = BOARD[idx];
    const cell = this.board[idx];
    if (!p || !tile || !canBuildOn(tile)) return 'type';
    if (cell.owner !== p.id) return 'owner';
    if (cell.mortgaged) return 'mortgaged';
    if (cell.houses >= maxLevelOf(tile)) return 'max';

    // 只有街区地产要求均衡推进（否则单块地也会被规则挡住）；
    // 铁路 / 公用事业不属任何街区，各自独立扩能，互不牵制。
    if (tile.type === 'property' && tile.group && ownsFullGroup(this, p.id, tile.group)) {
      const counts = groupMembers(tile.group).map((i) => this.board[i].houses);
      if (cell.houses > Math.min(...counts)) return 'balance';
    }
    if (p.money < buildCostOf(tile)) return 'money';
    return null;
  }

  /**
   * 重算「加盖面板」当下的阻塞原因：null=能盖 / 'money' / 'balance'，前提没了则标 'moot'。
   *
   * 面板上的 reason 是**弹出那一刻算一次就写进 pending 的**，可面板活着的时候局势还会变：
   * 面板旁边就摆着「🏦 抵押筹钱」，玩家点进去抵押地皮 / 拆房把钱凑够了，钱涨了 reason 却还是旧的
   * 'money' —— 于是出现「余额 ¥276、花费 ¥200，却写着『还差 ¥-76』且按钮灰着点不动」，
   * 看着就像扣款算错了。所以每次下发状态都按当前盘面重算一次，按钮永远跟钱和街区同步。
   */
  syncBuildPanel() {
    const b = this.pending;
    if (!b || b.type !== 'build') return;
    const p = this.getPlayer(b.playerId);
    const why = p ? this.buildBlockReason(p, b.tile) : 'moot';
    // 'type' / 'owner' / 'mortgaged' / 'max'：这块地已经不该有加盖面板了（比如玩家把面板上
    // 这块地自己押了出去）—— 归成 'moot'，前端收成一句提示 + 一个「知道了」，不留点不动的死按钮。
    b.reason = (why === null || why === 'money' || why === 'balance') ? why : 'moot';
  }

  /**
   * 某地块在「指定等级 / 地标」下的过路费 —— 面板预告专用（不读 cell 的当前值）。
   * 公用事业按骰子期望值 7 估，面板上会写「点数和」，所以这里只做量级预告。
   */
  rentAtLevel(idx, level, landmark = 0) {
    const tile = BOARD[idx];
    const cell = this.board[idx];
    return rentFor(tile, { houses: level, landmark }, {
      count: countOwned(this, tile.type, cell.owner),
      full: ownsFullGroup(this, cell.owner, tile.group),
      dice: 7,
    });
  }

  /** 「盖一级」在 UI / 战报里的说法：地产叫加盖房子，铁路叫扩能，公用叫扩容 */
  buildActionLabel(tile, level) {
    if (tile.type === 'railroad') return '扩能 1 级';
    if (tile.type === 'utility') return '扩容 1 级';
    return level === 5 ? '加盖第 4 栋房子，升级为旅馆' : '加盖 1 栋房子';
  }

  /**
   * 落在自己地皮上时的加盖提示：写 pending，等玩家点「建造」或「不建了」
   * @param {number} used 本次落点已经盖过的次数，用于限制「一次落点最多连盖 BUILD_PER_LANDING 栋」
   * @param {string|null} reason 盖不动的原因（'money' / 'balance'），null = 正常可盖。
   *        钱不够也照样弹面板（按钮置灰 + 给出抵押筹钱入口），不再静默跳过。
   */
  offerBuild(p, idx, used = 0, reason = null) {
    const tile = BOARD[idx];
    const cell = this.board[idx];
    const cost = buildCostOf(tile);
    // deadline 是绝对时间戳，随 state 下发给客户端做本地倒计时（每次重新计时都会刷新）
    this.pending = {
      type: 'build', playerId: p.id, tile: idx, cost, used, max: buildsPerLandingOf(tile),
      reason: reason || null,
      deadline: Date.now() + BUILD_OFFER_MS, ms: BUILD_OFFER_MS,
    };
    const act = this.buildActionLabel(tile, cell.houses + 1);
    // 「建完」那栏必须是不带地标的裸租金（加盖会把地标拆掉），所以两个数不能共用同一个 landmark 参数
    const rentNow = this.rentAtLevel(idx, cell.houses, cell.landmark);
    const rentNext = this.rentAtLevel(idx, cell.houses + 1, 0);
    const left = buildsPerLandingOf(tile) - used;
    const icon = tile.type === 'railroad' ? '🚄' : tile.type === 'utility' ? '⚡' : '🏗';

    if (reason === 'money') {
      this.log(
        `${icon} ${p.name} 回到自己的「${tile.name}」，现金 ¥${p.money} 不足以${act}（需 ¥${cost}），可先抵押地产筹钱`,
        'warn'
      );
    } else if (reason === 'balance') {
      const members = groupMembers(tile.group);
      const min = Math.min(...members.map((i) => this.board[i].houses));
      const first = members.find((i) => this.board[i].houses === min);
      this.log(
        `${icon} ${p.name} 想给「${tile.name}」${act}，但「${GROUPS[tile.group].label}」街区要均衡推进，得先给「${BOARD[first].name}」盖`,
        'warn'
      );
    } else {
      this.log(
        used === 0
          ? `${icon} ${p.name} 可以给「${tile.name}」${act}（¥${cost}），过路费 ${rentNow} → ${rentNext}`
          : `${icon} 还可以再盖：本次剩 ${left} 次机会，${act}（¥${cost}），过路费 ${rentNow} → ${rentNext}`,
        'action'
      );
    }
    this.armBuildTimeout();
    this.ensureTurnTime(PANEL_GRACE_MS);   // 买地 / 加盖面板弹出时，至少再给这么多时间思考
  }

  /** 防止玩家一直不选导致整局卡住：超时自动跳过 */
  armBuildTimeout() {
    if (this.buildTimer) clearTimeout(this.buildTimer);
    // 按 pending.deadline 算剩余 —— 重启恢复时这个 deadline 可能已经被「补时」推后过，
    // 再用固定的 BUILD_OFFER_MS 排表，会出现「面板上还剩 12 秒，12 秒后却不动」的鬼状态。
    const left = this.pending && this.pending.type === 'build' && this.pending.deadline
      ? Math.max(0, this.pending.deadline - Date.now())
      : BUILD_OFFER_MS;
    this.buildTimer = setTimeout(() => {
      this.buildTimer = null;
      if (this.phase !== 'playing') return;
      if (!this.pending || this.pending.type !== 'build') return;
      const p = this.getPlayer(this.pending.playerId);
      this.pending = null;
      this.log(`⏭ ${p ? p.name : '玩家'} 没有加盖，回合继续`, 'info');
      this.sendState();
      this.finishTurnIfReady(this.canRollAgain);
    }, left);
  }

  /**
   * 加盖：只在「重复走到自己的地皮」触发的那次机会里有效，且一次落点只能盖一栋。
   * 请求必须与服务端下发的 pending 完全对上（同一个玩家 + 同一块地），
   * 所以点开地块详情随时加盖的口子已经关闭。
   */
  build(playerId, idx) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || this.phase !== 'playing' || this.busy) return;
    if (this.currentPlayer()?.id !== playerId) return this.io.to(this.id).emit('toast', '只能在自己回合建造');

    const offer = this.pending;
    if (!offer || offer.type !== 'build' || offer.playerId !== playerId || offer.tile !== idx) {
      return this.io.to(this.id).emit('toast', '只有重复走到自己的地皮时才能加盖');
    }
    if (!this.canBuild(p, idx)) return this.io.to(this.id).emit('toast', '不满足建造条件（需要自己的地皮且现金充足）');

    const used = (offer.used || 0) + 1;

    const tile = BOARD[idx];
    const cost = buildCostOf(tile);
    // 🏛 加盖 = 拆掉地标重建：层数清零（2026-10-18 用户拍板）。
    // 铁路扩能 / 公用扩容同理 —— 「升级即重建」，否则会出现「先立地标再升级」白赚一层倍率。
    const lostLandmark = this.board[idx].landmark || 0;
    p.money -= cost;
    this.board[idx].houses++;
    this.board[idx].landmark = 0;
    this.fx({ type: 'money', playerId: p.id, amount: -cost });
    const level = this.board[idx].houses;
    // 文案红线：这里必须写清「本次只盖了 1 级」+「这块地现在一共几级」。
    // level 是盖完之后的总级数，若直接写成「建造了 N 栋房子（-¥cost）」，
    // 会被读成「一次建了 N 栋却只收了一栋的钱」——玩家会以为扣款出了 bug。
    // 集齐整组时所有档位翻倍：战报与气泡里的「过路费升至」必须与实际收租同口径
    const full = ownsFullGroup(this, p.id, tile.group);
    const rentBefore = this.rentAtLevel(idx, level - 1, lostLandmark);
    const rentAfter = this.rentAtLevel(idx, level, 0);
    const bonusTag = full ? '（已集齐整组 ×2）' : '';
    const landmarkTag = lostLandmark > 0 ? `，原有 ${lostLandmark} 层地标被拆除` : '';
    const isHotel = tile.type === 'property' && level === 5;
    if (tile.type === 'railroad') {
      this.log(
        `🚄 ${p.name} 给「${tile.name}」扩能 1 级（-¥${cost}），这条铁路现有 ${level} 级${landmarkTag}，过路费升至 ¥${rentAfter}`,
        'good'
      );
    } else if (tile.type === 'utility') {
      // 公用事业租金随骰子点数浮动 → 战报写「倍率」而不是写死一个数，否则玩家会以为租金被改了
      const mult = rentAfter / 7;
      this.log(
        `⚡ ${p.name} 给「${tile.name}」扩容 1 级（-¥${cost}），这家现有 ${level} 级${landmarkTag}，过路费升至 骰子点数 ×${mult}（7 点约 ¥${rentAfter}）`,
        'good'
      );
    } else {
      const nowLabel = level === 5 ? '旅馆' : `${level} 栋房`;
      this.log(
        isHotel
          ? `🏗 ${p.name} 在「${tile.name}」把第 4 栋房升级为旅馆（-¥${cost}）${landmarkTag}，过路费升至 ¥${rentAfter}${bonusTag}`
          : `🏗 ${p.name} 在「${tile.name}」加盖 1 栋房子（-¥${cost}），这块地现有 ${nowLabel}${landmarkTag}，过路费升至 ¥${rentAfter}${bonusTag}`,
        'good'
      );
    }
    this.notifyDeed('build', p, idx, {
      amount: cost,
      levelFrom: level - 1,
      levelTo: level,
      rentFrom: rentBefore,
      rentTo: rentAfter,
      hotel: isHotel,
      tileType: tile.type,    // 'property' | 'railroad' | 'utility' —— 前端据此换图标与文案
                            // ⚠️ 字段名不能叫 kind：notifyDeed 的 ...extra 会把 kind='build' 覆盖掉
      max: maxLevelOf(tile),
    });
    if (isHotel) this.log(`🏨 「${tile.name}」升级为旅馆！过路费 ¥${rentAfter}${bonusTag}`, 'good');

    // 一次落点最多连盖 buildsPerLandingOf 次：还有次数就继续给机会。
    // 钱不够也把面板留着（reason='money'）：玩家能看见「还差多少」和一个抵押筹钱的入口，
    // 而不是盖完一栋就莫名其妙地结束 —— 以前这里用 canBuild 直接卡掉，最像 bug 的就是这一处。
    if (used < buildsPerLandingOf(tile)) {
      const why = this.buildBlockReason(p, idx);
      if (why !== 'max') {
        this.offerBuild(p, idx, used, why);
        this.sendState();
        return;
      }
    }

    this.pending = null;
    if (this.buildTimer) { clearTimeout(this.buildTimer); this.buildTimer = null; }
    this.sendState();
    this.finishTurnIfReady(this.canRollAgain);
  }

  /** 放弃加盖，回到正常回合流程 */
  passBuild(playerId) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || !this.pending || this.pending.type !== 'build' || this.pending.playerId !== playerId) return;
    if (this.buildTimer) { clearTimeout(this.buildTimer); this.buildTimer = null; }
    const tile = BOARD[this.pending.tile];
    this.pending = null;
    this.log(`${p.name} 没有加盖「${tile.name}」`, 'info');
    if (p.isBot && Math.random() < 0.12) {
      this.botTalk(p, ['先不盖了', '留着现金稳一点', '再逛逛看'][Math.floor(Math.random() * 3)]);
    }
    this.sendState();
    this.finishTurnIfReady(this.canRollAgain);
  }

  /**
   * 拆一级建筑（回收半价建筑费）。
   * 刻意**不要求同街区均衡**：同一街区被不同玩家分持时，别家的楼数会把
   * 「按最高楼层拆」这条规则彻底锁死 —— 拆自己的房子不该看别人脸色。
   * 权限同抵押 / 挂牌：轮到自己，或者正坐在牌桌上回棋盘筹钱。
   */
  sellHouse(playerId, idx) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || this.phase !== 'playing') return;
    if (!this.canManageAssets(p)) return this.io.to(this.id).emit('toast', '只能在自己回合（或牌桌上筹钱时）操作');
    const cell = this.board[idx];
    const tile = BOARD[idx];
    if (!canBuildOn(tile) || cell.owner !== p.id || cell.houses <= 0) return;

    const refund = Math.floor(buildCostOf(tile) / 2);
    const before = cell.houses;
    cell.houses--;
    p.money += refund;
    this.fx({ type: 'money', playerId: p.id, amount: refund });
    const icon = tile.type === 'railroad' ? '🚄' : tile.type === 'utility' ? '⚡' : '🔨';
    const what = tile.type === 'property' ? '一级建筑' : '一级扩能';
    this.log(`${icon} ${p.name} 拆除「${tile.name}」${what}，回收 ¥${refund}`, 'info');
    this.notifyDeed('demolish', p, idx, {
      amount: refund, levelFrom: before, levelTo: before - 1,
      tileType: tile.type, max: maxLevelOf(tile),
    });
    this.sendState();
  }

  /**
   * 能不能经营自己的资产（抵押 / 赎回 / 挂牌）：
   * 轮到自己当然可以；**坐在游乐场牌桌上的人也放行** —— 他要临时凑赌本，
   * 而牌桌只在下注阶段、且现金随时可能不够，不放行就成了「看得到押不起」。
   */
  canManageAssets(p) {
    if (!p || p.bankrupt || p.left) return false;
    if (this.currentPlayer() && this.currentPlayer().id === p.id) return true;
    const g = this.pending;
    if (g && g.type === 'gamble') return !!this.gambleSeat(p.id);
    // 德州牌桌上同样允许筹钱（座位在 = 筹码见底时能抵押 / 拆房 / 挂牌 / 贷款，和 21 点一个口径）
    if (g && g.type === 'poker') return !!this.pokerSeatOf(p.id);
    return false;
  }

  mortgage(playerId, idx) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || this.phase !== 'playing') return;
    if (!this.canManageAssets(p)) return this.io.to(this.id).emit('toast', '只能在自己回合操作');
    const cell = this.board[idx];
    const tile = BOARD[idx];
    if (cell.owner !== p.id || cell.mortgaged) return;
    if (cell.houses > 0) {
      return this.io.to(this.id).emit('toast',
        tile.type === 'property' ? '请先拆除该地块上的建筑' : '请先拆掉该地块上的扩能');
    }
    // 只看**自己名下**同街区的地：别人在同一街区的楼不该挡着你抵押（分持街区很常见）
    if (tile.group && groupMembers(tile.group).some((i) => this.board[i].owner === p.id && this.board[i].houses > 0)) {
      return this.io.to(this.id).emit('toast', '你在同街区还有带建筑的地，先拆完再抵押');
    }
    const value = mortgagePrice(tile.price);
    if (this.clearListing(idx)) this.log(`↩️ 「${tile.name}」已抵押，挂牌自动撤下`, 'info');
    cell.mortgaged = true;
    p.money += value;
    this.fx({ type: 'money', playerId: p.id, amount: value });
    this.log(`🏦 ${p.name} 抵押「${tile.name}」获得 ¥${value}`, 'info');
    this.notifyDeed('mortgage', p, idx, { amount: value });
    this.sendState();
  }

  unmortgage(playerId, idx) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || this.phase !== 'playing') return;
    if (!this.canManageAssets(p)) return this.io.to(this.id).emit('toast', '只能在自己回合操作');
    const cell = this.board[idx];
    const tile = BOARD[idx];
    if (cell.owner !== p.id || !cell.mortgaged) return;
    const cost = redeemPrice(tile.price);
    if (p.money < cost) return this.io.to(this.id).emit('toast', `现金不足（需要 ¥${cost}）`);
    cell.mortgaged = false;
    p.money -= cost;
    this.fx({ type: 'money', playerId: p.id, amount: -cost });
    this.log(`🏦 ${p.name} 赎回「${tile.name}」，支付 ¥${cost}`, 'info');
    this.notifyDeed('redeem', p, idx, { amount: cost });
    this.sendState();
  }

  /* ---------------- 🏦 银行贷款 ---------------- */

  /**
   * 贷款。随时可办（含别人回合 —— 挂牌买地、临门一脚差钱都用得上），
   * 只有「正在结算动画」和「上一笔没还清」时拒绝。
   * 刻意**不调用 releaseAuto**：借钱 / 还钱不涉及回合内决策，不该把托管打断。
   */
  borrowLoan(playerId, amount) {
    const p = this.getPlayer(playerId);
    if (!p || this.phase !== 'playing' || p.bankrupt || p.left) return;
    if (this.busy) return this.io.to(this.id).emit('toast', '正在结算，稍等一下');
    if (p.loan) {
      return this.io.to(this.id).emit('toast', `先还清上一笔贷款（¥${p.loan.amount}）才能再借`);
    }
    if (p.shark) {
      return this.io.to(this.id).emit('toast', `先还清高利贷（¥${p.shark.amount}）才能到银行借`);
    }
    const limit = this.borrowLimit(p);
    if (limit < BANK_MIN) {
      return this.io.to(this.id).emit('toast', `总资产不足（最多只能借 ¥${limit}）`);
    }
    const want = Math.floor(Number(amount));
    if (!Number.isFinite(want) || want <= 0) return this.io.to(this.id).emit('toast', '请输入借款金额');
    if (want < BANK_MIN) return this.io.to(this.id).emit('toast', `单笔贷款最低 ¥${BANK_MIN}`);
    if (want > limit) {
      return this.io.to(this.id).emit('toast', `最多只能借 ¥${limit}（总资产的 ${Math.round(BANK_LIMIT_RATIO * 100)}%）`);
    }

    p.loan = { principal: want, amount: want, terms: 0 };
    p.money += want;
    this.fx({ type: 'money', playerId: p.id, amount: want });
    this.log(
      `🏦 ${p.name} 向银行贷款 ¥${want}　每回合末计息 ${Math.round((BANK_RATE - 1) * 100)}%，` +
      `${BANK_TERMS} 回合后需还 ¥${Math.ceil(want * Math.pow(BANK_RATE, BANK_TERMS))}`,
      'warn'
    );
    this.notifyDeed('loan', p, null, {
      amount: want,
      terms: BANK_TERMS,
      due: Math.ceil(want * Math.pow(BANK_RATE, BANK_TERMS))
    });
    this.sendState();
  }

  /** 主动还清（一次性）。还清后额度恢复，可以再借。 */
  repayLoan(playerId) {
    const p = this.getPlayer(playerId);
    if (!p || this.phase !== 'playing' || p.bankrupt || p.left) return;
    if (this.busy) return this.io.to(this.id).emit('toast', '正在结算，稍等一下');
    // 贷款到期挂起的「催缴单」优先：还款要连待办一起结掉，
    // 否则银行面板说了「已还清」、筹钱面板还赖在屏幕上不走。
    const d = this.pending;
    if (d && d.type === 'debt' && d.loanDue && d.playerId === playerId) return this.settleDebt(playerId);
    if (!p.loan) return this.io.to(this.id).emit('toast', '你目前没有未结清的贷款');
    const amount = p.loan.amount;
    if (p.money < amount) {
      return this.io.to(this.id).emit('toast', `现金不足，还差 ¥${amount - p.money}（可先抵押 / 拆房筹钱）`);
    }
    this.payOff(p, amount);
    this.sendState();
  }

  /** 扣款 + 清账 + 播报（主动还款与到期强制结清共用；银行 / 高利贷共用，靠 kind 区分） */
  payOff(p, amount, kind = 'bank') {
    const shark = kind === 'shark';
    p.money -= amount;
    this.fx({ type: 'money', playerId: p.id, amount: -amount });
    if (shark) p.shark = null; else p.loan = null;
    this.log(`✅ ${p.name} 还清${shark ? '高利贷' : '银行贷款'} ¥${amount}`, 'good');
    this.notifyDeed(shark ? 'sharkRepaid' : 'loanRepaid', p, null, { amount });
  }

  /**
   * 回合结束时的计息：欠款 ×BANK_RATE。
   * @returns {boolean} 是否已满 BANK_TERMS 次（true = 到期，需强制结清）
   */
  accrueLoanInterest(p) {
    const l = p.loan;
    const before = l.amount;
    l.terms += 1;
    l.amount = Math.ceil(l.amount * BANK_RATE);
    const due = l.terms >= BANK_TERMS;
    this.log(
      `🏦 ${p.name} 的贷款计息 +¥${l.amount - before}（第 ${l.terms}/${BANK_TERMS} 次，现欠 ¥${l.amount}）`,
      'warn'
    );
    if (!due) this.notifyDeed('loanInterest', p, null, {
      amount: l.amount - before, owe: l.amount, terms: l.terms, termsMax: BANK_TERMS
    });
    return due;
  }

  /**
   * 到期强制结清（银行 / 高利贷共用）：
   * 现金够就扣，不够就地抵押 / 拆房，仍不够 → 破产（地产收归银行）。
   */
  async forceRepayLoan(p, kind = 'bank') {
    const shark = kind === 'shark';
    const debt = shark ? p.shark : p.loan;
    if (!debt) return;
    const amount = debt.amount;
    const what = shark ? '高利贷' : '贷款';
    this.log(`⏰ ${p.name} 的${what}到期，需偿还 ¥${amount}`, 'warn');
    this.fx({ type: 'toast', text: `${shark ? '🦈' : '🏦'} ${what}到期，需偿还 ¥${amount}`, kind: 'warn' });
    if (p.money < amount) {
      this.log(`⚠️ ${p.name} 现金不足，系统代为变卖资产还贷……`, 'warn');
      this.clearListingsOf(p.id);
      this.clearTicketListingsOf(p.id, true);     // 🎫 车票挂牌收掉，票还给本人
      await this.raiseCash(p, amount);
    }
    if (p.money >= amount) {
      this.payOff(p, amount, kind);
      return;
    }
    const short = amount - p.money;
    if (shark) p.shark = null; else p.loan = null;   // 债务随破产一起清算，避免留下负资产
    this.log(`💀 ${p.name} 无力偿还${what}，还差 ¥${short}，宣告破产`, 'bad');
    this.bankrupt(p, 'bank');
  }

  /* ---------------- 🦈 高利贷 ---------------- */

  /**
   * 借高利贷。**不看总资产、不要抵押** —— 这正是它存在的理由：
   * 净资产为 0 的人去银行贷款一分钱都借不到（额度 = 总资产 × 50%），
   * 这一档是他唯一的应急通道，代价是 40% 一次性利息 + 只有 2 个回合的期限。
   * 与银行贷款互斥；和 borrowLoan 一样刻意**不调用 releaseAuto**（借钱不是回合内决策）。
   */
  borrowShark(playerId, amount) {
    const p = this.getPlayer(playerId);
    if (!p || this.phase !== 'playing' || p.bankrupt || p.left) return;
    if (this.busy) return this.io.to(this.id).emit('toast', '正在结算，稍等一下');
    if (p.loan) {
      return this.io.to(this.id).emit('toast', `先还清银行贷款（¥${p.loan.amount}）才能借高利贷`);
    }
    if (p.shark) {
      return this.io.to(this.id).emit('toast', `先还清上一笔高利贷（¥${p.shark.amount}）才能再借`);
    }
    const want = Math.floor(Number(amount));
    if (!Number.isFinite(want) || want <= 0) return this.io.to(this.id).emit('toast', '请输入借款金额');
    if (want < SHARK_MIN) return this.io.to(this.id).emit('toast', `高利贷单笔最低 ¥${SHARK_MIN}`);
    if (want > SHARK_MAX) return this.io.to(this.id).emit('toast', `高利贷最多只能借 ¥${SHARK_MAX}`);

    const due = Math.ceil(want * SHARK_RATE);
    p.shark = { principal: want, amount: due, terms: 0 };
    p.money += want;
    this.fx({ type: 'money', playerId: p.id, amount: want });
    this.log(
      `🦈 ${p.name} 借了高利贷 ¥${want}　一次性利息 ${Math.round((SHARK_RATE - 1) * 100)}%，` +
      `${SHARK_TERMS} 个回合内必须还 ¥${due}`,
      'warn',
    );
    this.notifyDeed('shark', p, null, { amount: want, fee: due - want, due, terms: SHARK_TERMS });
    this.sendState();
  }

  /** 主动还清高利贷（一次性）。还清后额度恢复，两档都能再借。 */
  repayShark(playerId) {
    const p = this.getPlayer(playerId);
    if (!p || this.phase !== 'playing' || p.bankrupt || p.left) return;
    if (this.busy) return this.io.to(this.id).emit('toast', '正在结算，稍等一下');
    // 与 repayLoan 同理：到期的催缴单优先结掉，别让筹钱面板赖在屏幕上不走
    const d = this.pending;
    if (d && d.type === 'debt' && d.sharkDue && d.playerId === playerId) return this.settleDebt(playerId);
    if (!p.shark) return this.io.to(this.id).emit('toast', '你目前没有未结清的高利贷');
    const amount = p.shark.amount;
    if (p.money < amount) {
      return this.io.to(this.id).emit('toast', `现金不足，还差 ¥${amount - p.money}（可先抵押 / 拆房筹钱）`);
    }
    this.payOff(p, amount, 'shark');
    this.sendState();
  }

  /**
   * 回合末的高利贷倒计时：**不计息**（40% 在借出那一刻就已经算进 amount 了），只数回合。
   * @returns {boolean} 是否已满 SHARK_TERMS 个回合（true = 到期，需强制结清）
   */
  accrueShark(p) {
    const l = p.shark;
    l.terms += 1;
    if (l.terms >= SHARK_TERMS) return true;   // 到期那一次不单独播报，交给 forceRepay / 催缴单
    const left = SHARK_TERMS - l.terms;
    this.log(`🦈 ${p.name} 的高利贷还剩 ${left} 个回合（需还 ¥${l.amount}）`, 'warn');
    this.fx({ type: 'toast', text: `🦈 高利贷还剩 ${left} 个回合，需还 ¥${l.amount}`, kind: 'warn' });
    this.notifyDeed('sharkTick', p, null, { owe: l.amount, terms: l.terms, termsMax: SHARK_TERMS, left });
    return false;
  }

  /* ---------------- 挂牌交易 ---------------- */

  /** 某块地上的挂牌（没有则 null） */
  getListing(idx) {
    return this.listings.find((l) => l.tile === idx) || null;
  }

  clearListing(idx) {
    const before = this.listings.length;
    this.listings = this.listings.filter((l) => l.tile !== idx);
    return this.listings.length !== before;
  }

  /** 玩家破产 / 退场时，他挂的单子要跟着下架 */
  clearListingsOf(playerId) {
    this.listings = this.listings.filter((l) => l.sellerId !== playerId);
  }

  /**
   * 挂牌出售：只有「轮到自己回合 + 自己的地 + 没盖房 + 没抵押」才能挂，标价由卖家自定义。
   * 成交则不限回合 —— 挂单是公开信息，别人随时可以按标价买走。
   */
  list(playerId, idx, price) {
    this.releaseAuto(playerId);
    const p = this.getPlayer(playerId);
    if (!p || this.phase !== 'playing') return;
    if (!this.canManageAssets(p)) {
      return this.io.to(this.id).emit('toast', '只能在自己回合挂牌出售');
    }
    const tile = BOARD[idx];
    const cell = this.board[idx];
    if (!tile || !cell) return;
    if (cell.owner !== playerId) return this.io.to(this.id).emit('toast', '只能出售自己的地产');
    if (cell.mortgaged) return this.io.to(this.id).emit('toast', '抵押中的地产要先赎回才能出售');
    if (canBuildOn(tile) && cell.houses > 0) {
      return this.io.to(this.id).emit('toast',
        tile.type === 'property' ? '要先把这块地上的建筑拆完才能出售' : '要先把这条铁路 / 这家公用事业的扩能拆完才能出售');
    }
    const val = Math.round(Number(price));
    if (!Number.isFinite(val) || val <= 0) return this.io.to(this.id).emit('toast', '标价要大于 0');
    if (val > LISTING_MAX) return this.io.to(this.id).emit('toast', `标价最高 ¥${LISTING_MAX}`);

    const again = !!this.getListing(idx);
    this.clearListing(idx);                       // 同一块地重复挂牌 = 改价
    this.listings.push({ tile: idx, sellerId: playerId, price: val, at: Date.now() });

    const diff = val - tile.price;
    const tag = diff > 0 ? `比原价高 ¥${diff}，人机不会接手`
      : diff === 0 ? '与原价持平' : `比原价低 ¥${-diff}`;
    this.log(
      `🏷 ${p.name} ${again ? '改价' : '挂牌'}出售「${tile.name}」：¥${val}（原价 ¥${tile.price}，${tag}）`,
      'action'
    );
    // 全房间公告：有人挂牌 / 改价了。卖家自己在前端跳过，不打扰自己正在做的操作。
    this.io.to(this.id).emit('listing:new', {
      tile: idx,
      name: tile.name,
      sellerId: playerId,
      sellerName: p.name,
      sellerEmoji: p.emoji,
      price: val,
      base: tile.price,
      again,
    });
    this.sendState();
    this.scheduleBotBuy(idx);
  }

  /** 撤下挂牌：卖家随时可撤（不用等自己回合，标错价能立刻救回来） */
  cancelListing(playerId, idx) {
    this.releaseAuto(playerId);
    const l = this.getListing(idx);
    if (!l || l.sellerId !== playerId) return;
    const p = this.getPlayer(playerId);
    this.clearListing(idx);
    this.log(`↩️ ${p ? p.name : '卖家'} 撤下了「${BOARD[idx].name}」的挂牌`, 'info');
    this.sendState();
  }

  /** 一口价成交：先到先得。买家不必轮到自己回合，但现金必须够。 */
  buyListing(buyerId, idx) {
    this.releaseAuto(buyerId);
    const buyer = this.getPlayer(buyerId);
    const l = this.getListing(idx);
    if (!buyer || !l || this.phase !== 'playing' || buyer.bankrupt) return;
    if (l.sellerId === buyerId) return this.io.to(this.id).emit('toast', '这是你自己挂的单');
    if (buyer.money < l.price) {
      return this.io.to(this.id).emit('toast', `现金不足，还差 ¥${l.price - buyer.money}`);
    }

    const seller = this.getPlayer(l.sellerId);
    const tile = BOARD[idx];
    // 卖家中途破产 / 地产已被转走 → 挂单作废
    if (!seller || seller.bankrupt || this.board[idx].owner !== l.sellerId) {
      this.clearListing(idx);
      this.log(`⚠️ 「${tile.name}」的挂牌已失效（卖家已不持有）`, 'warn');
      this.sendState();
      return;
    }

    const price = l.price;
    buyer.money -= price;
    seller.money += price;
    this.board[idx].owner = buyerId;
    this.board[idx].houses = 0;                   // 挂牌时已保证这块地没有建筑
    // 🏛 地标随易主拆除：否则「×16 的地标地」可以直接被有钱人买走，等于把核弹卖给领跑者
    const lostLmk = this.board[idx].landmark || 0;
    this.board[idx].landmark = 0;
    this.clearListing(idx);

    this.fx({ type: 'money', playerId: buyer.id, amount: -price });
    this.fx({ type: 'money', playerId: seller.id, amount: price });
    this.fx({ type: 'bought', tile: idx, playerId: buyer.id });
    this.log(`🤝 ${buyer.name} 花 ¥${price} 从 ${seller.name} 手上买下了「${tile.name}」${lostLmk ? `，原有的 ${lostLmk} 层地标随易主拆除` : ''}`, 'good');
    this.notifyDeed('trade', buyer, idx, { amount: price, sellerName: seller.name, sellerEmoji: seller.emoji });
    if (tile.group && ownsFullGroup(this, buyer.id, tile.group)) {
      this.log(`🎉 ${buyer.name} 集齐了「${GROUPS[tile.group].label}」整个街区！`, 'good');
      this.notifyDeed('monopoly', buyer, idx, {
        group: GROUPS[tile.group].label,
        groupColor: GROUPS[tile.group].color,
      });
    }
    if (buyer.isBot && Math.random() < 0.25) {
      this.botTalk(buyer, ['这块地我拿下了', '成交！', '好地，收下了'][Math.floor(Math.random() * 3)]);
    }
    this.sendState();
  }

  /**
   * 人机的收购逻辑：只按「原价」衡量 —— 标价不高于地皮原价、且现金买得起，才会出手；
   * 标价高于原价一律不接，免得玩家挂个天价把人机当提款机。
   */
  scheduleBotBuy(idx) {
    const l = this.getListing(idx);
    if (!l) return;
    const sellerId = l.sellerId;
    const wait = 900 + Math.random() * 1300;      // 模拟「看到挂单、想一下」的延迟
    setTimeout(() => {
      if (this.phase !== 'playing') return;
      const cur = this.getListing(idx);
      if (!cur || cur.sellerId !== sellerId) return;      // 已被买走 / 撤回 / 改价
      if (cur.price > BOARD[idx].price) return;           // 高于原价，人机不接
      const buyers = this.players.filter(
        (b) => b.isBot && !b.bankrupt && !b.left && b.id !== cur.sellerId && b.money >= cur.price
      );
      if (!buyers.length) return;
      const pick = buyers[Math.floor(Math.random() * buyers.length)];
      this.buyListing(pick.id, idx);
    }, wait);
  }

  /* ---------------- 🎫 车票挂牌交易 ----------------
     与地皮挂牌同一套口径，但车票是**库存道具**：
       · 挂出即从 `parkTickets` 扣 1 张「冻结在货架上」，撤单 / 挂单失效原样归还；
       · 每个卖家同时最多一条（改价 = 覆盖，不重复扣）；
       · 标价**无上限**（2026-10-15 用户拍板），只要求是大于 0 的整数；
       · 成交不限回合，先到先得；买家若已满 3 张则买不了（避免爆仓被折算）。
     ---------------------------------------------------------- */

  /** 某个卖家的车票挂牌（没有则 null） */
  getTicketListing(sellerId) {
    return this.ticketListings.find((l) => l.sellerId === sellerId) || null;
  }

  /** 撤下某人的车票挂牌；refund=true 时把冻结的那张还给库存（破产 / 退场不需要） */
  clearTicketListing(sellerId, refund = false) {
    const before = this.ticketListings.length;
    this.ticketListings = this.ticketListings.filter((l) => l.sellerId !== sellerId);
    const removed = this.ticketListings.length !== before;
    if (removed && refund) {
      const p = this.getPlayer(sellerId);
      if (p && !p.bankrupt && !p.left) {
        p.parkTickets = Math.min(PARK_TICKET_MAX, (p.parkTickets || 0) + 1);
      }
    }
    return removed;
  }

  /**
   * 玩家破产 / 被踢 / 退场 / 终局时，他挂的**所有道具**（车票 + 地标凭证）都要跟着下架。
   * 只改这一处，四处调用点就一起生效，免得以后再加道具又漏一个。
   */
  clearTicketListingsOf(playerId, refund = false) {
    const a = this.clearTicketListing(playerId, refund);
    const b = this.clearLandmarkListing(playerId, refund);
    return a || b;
  }

  /**
   * 🎫 挂牌出售车票：只有「轮到自己回合 + 手里有票」才能挂 —— 与地皮挂牌同一套资产管理口径
   * （`canManageAssets` 的例外：坐在 21 点牌桌上凑赌本时也放行）。
   */
  ticketList(sellerId, price) {
    this.releaseAuto(sellerId);
    const p = this.getPlayer(sellerId);
    if (!p || this.phase !== 'playing') return;
    if (!this.canManageAssets(p)) return this.io.to(this.id).emit('toast', '只能在自己回合挂牌出售车票');
    const val = Math.round(Number(price));
    if (!Number.isFinite(val) || val <= 0) return this.io.to(this.id).emit('toast', '标价要大于 0');

    const prev = this.getTicketListing(sellerId);
    if (!prev) {
      if (!(p.parkTickets > 0)) return this.io.to(this.id).emit('toast', '你没有可出售的游乐场车票');
      p.parkTickets--;                                    // 冻结一张（改价不重复扣）
    }
    this.ticketListings = this.ticketListings.filter((l) => l.sellerId !== sellerId);
    this.ticketListings.push({ sellerId, price: val, at: Date.now() });

    this.log(`🏷 ${p.name} ${prev ? '改价' : '挂牌'}出售「游乐场车票 🎫」：¥${val}`, 'action');
    this.io.to(this.id).emit('listing:new', {
      kind: 'ticket',
      sellerId,
      sellerName: p.name,
      sellerEmoji: p.emoji,
      price: val,
      base: PARK_TICKET_CASH,
      again: !!prev,
    });
    this.sendState();
  }

  /** 撤下车票挂牌：卖家随时可撤（不用等自己回合），冻结的那张原样归还 */
  ticketCancel(sellerId) {
    this.releaseAuto(sellerId);
    if (!this.getTicketListing(sellerId)) return;
    const p = this.getPlayer(sellerId);
    this.clearTicketListing(sellerId, true);
    this.log(`↩️ ${p ? p.name : '卖家'} 撤下了「游乐场车票 🎫」的挂牌`, 'info');
    this.sendState();
  }

  /** 一口价买下车票：先到先得。买家不必轮到自己回合，但现金要够、且自己没满 3 张。 */
  ticketBuy(buyerId, sellerId) {
    this.releaseAuto(buyerId);
    const buyer = this.getPlayer(buyerId);
    const l = this.getTicketListing(sellerId);
    if (!buyer || !l || this.phase !== 'playing' || buyer.bankrupt || buyer.left) return;
    if (buyerId === sellerId) return this.io.to(this.id).emit('toast', '这是你自己挂的单');

    const seller = this.getPlayer(sellerId);
    if (!seller || seller.bankrupt || seller.left) {
      this.clearTicketListing(sellerId, true);            // 卖家已离场 → 挂单失效，票还给他也没用了
      this.log('⚠️ 「游乐场车票」的挂牌已失效（卖家已离场）', 'warn');
      this.sendState();
      return;
    }
    if ((buyer.parkTickets || 0) >= PARK_TICKET_MAX) {
      return this.io.to(this.id).emit('toast', `你的车票已满 ${PARK_TICKET_MAX} 张，先别买了`);
    }
    if (buyer.money < l.price) {
      return this.io.to(this.id).emit('toast', `现金不足，还差 ¥${l.price - buyer.money}`);
    }

    const price = l.price;
    buyer.money -= price;
    seller.money += price;
    buyer.parkTickets = (buyer.parkTickets || 0) + 1;
    this.clearTicketListing(sellerId);                    // 已成交 → 冻结的票归买家，卖家不再归还

    this.fx({ type: 'money', playerId: buyer.id, amount: -price });
    this.fx({ type: 'money', playerId: seller.id, amount: price });
    this.log(`🤝 ${buyer.name} 花 ¥${price} 从 ${seller.name} 手上买下一张「游乐场车票 🎫」`, 'good');
    this.fx({ type: 'toast', text: `🎫 ${buyer.name} 买走了 ${seller.name} 的车票`, kind: 'good' });
    this.sendState();
  }

  /* ---------------- 🏛 地标凭证挂牌交易 ----------------
     与车票（上面那套）完全同构，只有两点不同：
       · 凭证**没有持有上限**，所以「买家已满 N 张」的限制不存在，现金够就能买；
       · 参考价用 LANDMARK_CASH —— 只给定价框做提示，**不做自动折现**（用户 2026-10-18 明确要求）。
     ---------------------------------------------------------- */

  /** 某个卖家的地标凭证挂牌（没有则 null） */
  getLandmarkListing(sellerId) {
    return this.landmarkListings.find((l) => l.sellerId === sellerId) || null;
  }

  /** 撤下某人的凭证挂牌；refund=true 时把冻结的那张还给库存（破产 / 退场不需要） */
  clearLandmarkListing(sellerId, refund = false) {
    const before = this.landmarkListings.length;
    this.landmarkListings = this.landmarkListings.filter((l) => l.sellerId !== sellerId);
    const removed = this.landmarkListings.length !== before;
    if (removed && refund) {
      const p = this.getPlayer(sellerId);
      if (p && !p.bankrupt && !p.left) p.landmarkCards = (p.landmarkCards || 0) + 1;
    }
    return removed;
  }

  /** 🏛 挂牌出售凭证：自己回合（`canManageAssets` 口径）+ 手里有凭证 */
  landmarkList(sellerId, price) {
    this.releaseAuto(sellerId);
    const p = this.getPlayer(sellerId);
    if (!p || this.phase !== 'playing') return;
    if (!this.canManageAssets(p)) return this.io.to(this.id).emit('toast', '只能在自己回合挂牌出售地标凭证');
    const val = Math.round(Number(price));
    if (!Number.isFinite(val) || val <= 0) return this.io.to(this.id).emit('toast', '标价要大于 0');

    const prev = this.getLandmarkListing(sellerId);
    if (!prev) {
      if (!(p.landmarkCards > 0)) return this.io.to(this.id).emit('toast', '你没有可出售的地标凭证');
      p.landmarkCards--;                                    // 冻结一张（改价不重复扣）
    }
    this.landmarkListings = this.landmarkListings.filter((l) => l.sellerId !== sellerId);
    this.landmarkListings.push({ sellerId, price: val, at: Date.now() });

    this.log(`🏷 ${p.name} ${prev ? '改价' : '挂牌'}出售「地标凭证 🏛」：¥${val}`, 'action');
    this.io.to(this.id).emit('listing:new', {
      kind: 'landmark',
      sellerId,
      sellerName: p.name,
      sellerEmoji: p.emoji,
      price: val,
      base: LANDMARK_CASH,
      again: !!prev,
    });
    this.sendState();
  }

  /** 撤下凭证挂牌：卖家随时可撤（不用等自己回合），冻结的那张原样归还 */
  landmarkCancel(sellerId) {
    this.releaseAuto(sellerId);
    if (!this.getLandmarkListing(sellerId)) return;
    const p = this.getPlayer(sellerId);
    this.clearLandmarkListing(sellerId, true);
    this.log(`↩️ ${p ? p.name : '卖家'} 撤下了「地标凭证 🏛」的挂牌`, 'info');
    this.sendState();
  }

  /** 一口价买下凭证：先到先得；买家不限回合、不限持有量，现金够即可 */
  landmarkBuy(buyerId, sellerId) {
    this.releaseAuto(buyerId);
    const buyer = this.getPlayer(buyerId);
    const l = this.getLandmarkListing(sellerId);
    if (!buyer || !l || this.phase !== 'playing' || buyer.bankrupt || buyer.left) return;
    if (buyerId === sellerId) return this.io.to(this.id).emit('toast', '这是你自己挂的单');

    const seller = this.getPlayer(sellerId);
    if (!seller || seller.bankrupt || seller.left) {
      this.clearLandmarkListing(sellerId, true);            // 卖家已离场 → 挂单失效
      this.log('⚠️ 「地标凭证」的挂牌已失效（卖家已离场）', 'warn');
      this.sendState();
      return;
    }
    if (buyer.money < l.price) {
      return this.io.to(this.id).emit('toast', `现金不足，还差 ¥${l.price - buyer.money}`);
    }

    const price = l.price;
    buyer.money -= price;
    seller.money += price;
    buyer.landmarkCards = (buyer.landmarkCards || 0) + 1;
    this.clearLandmarkListing(sellerId);                    // 已成交 → 冻结的凭证归买家，卖家不再归还

    this.fx({ type: 'money', playerId: buyer.id, amount: -price });
    this.fx({ type: 'money', playerId: seller.id, amount: price });
    this.log(`🤝 ${buyer.name} 花 ¥${price} 从 ${seller.name} 手上买下一张「地标凭证 🏛」`, 'good');
    this.fx({ type: 'toast', text: `🏛 ${buyer.name} 买走了 ${seller.name} 的地标凭证`, kind: 'good' });
    this.sendState();
  }

  /* ---------------- 互动：丢番茄 ---------------- */

  /**
   * 朝别人丢番茄：**纯消费**（钱进银行，谁都不收），纯粹图个乐。
   * `count` 只认 1 和 TOMATO_BULK（10）两种 —— 前端传别的值一律按 1 颗算，防止伪造「0 元丢一堆」。
   * 不受回合限制 —— 别人正在行动时也能砸；但砸不动已出局 / 已离开的人。
   * 真正扣钱在服务端（前端只播动画），fx 广播出去后**全房间**都能看到番茄飞过去。
   */
  throwTomato(fromId, toId, count = 1) {
    if (this.phase !== 'playing') return;
    const from = this.getPlayer(fromId);
    const to = this.getPlayer(toId);
    if (!from || !to || from.id === to.id) return;
    const deny = (msg) => this.io.to(this.id).emit('toast', msg);
    if (from.bankrupt || from.left) return;
    if (to.bankrupt || to.left) return deny(`${to.name} 已经不在牌局里了`);
    const n = count >= TOMATO_BULK ? TOMATO_BULK : 1;             // 只认 1 或 10
    const cost = n * TOMATO_COST;
    if (from.money < cost) return deny(`现金只剩 ${from.money}，丢不起 ¥${cost} 的番茄`);
    const now = Date.now();
    if (now < (from.tomatoReadyAt || 0)) return;                   // 冷却中：静默忽略，别弹提示烦人
    from.tomatoReadyAt = now + (n > 1 ? TOMATO_BULK_COOLDOWN_MS : TOMATO_COOLDOWN_MS);
    from.money -= cost;                    // 钱进银行 = 不调 credit()，谁都不入账
    this.fx({ type: 'money', playerId: from.id, amount: -cost });
    this.log(n > 1
      ? `🍅 ${from.name} 朝 ${to.name} 连丢 ${n} 颗番茄（-¥${cost}）`
      : `🍅 ${from.name} 朝 ${to.name} 丢了一颗番茄（-¥${cost}）`, 'action');
    this.fx({ type: 'tomato', from: from.id, to: to.id, count: n });
    this.sendState();
  }

  /**
   * 送别人玫瑰：**送礼**（钱从送出方**全额转给**接收方 —— 不凭空产生，也不进银行）。
   * 校验与冷却口径与番茄完全一致（不受回合限制、各自独立冷却），唯一区别是钱的去处。
   * `count` 同样只认 1 和 ROSE_BULK（10）—— 前端传别的值一律按 1 朵算。
   */
  throwRose(fromId, toId, count = 1) {
    if (this.phase !== 'playing') return;
    const from = this.getPlayer(fromId);
    const to = this.getPlayer(toId);
    if (!from || !to || from.id === to.id) return;
    const deny = (msg) => this.io.to(this.id).emit('toast', msg);
    if (from.bankrupt || from.left) return;
    if (to.bankrupt || to.left) return deny(`${to.name} 已经不在牌局里了`);
    const n = count >= ROSE_BULK ? ROSE_BULK : 1;                 // 只认 1 或 10
    const cost = n * ROSE_COST;
    if (from.money < cost) return deny(`现金只剩 ${from.money}，送不起 ¥${cost} 的玫瑰`);
    const now = Date.now();
    if (now < (from.roseReadyAt || 0)) return;                    // 冷却中：静默忽略，别弹提示烦人
    from.roseReadyAt = now + (n > 1 ? ROSE_BULK_COOLDOWN_MS : ROSE_COOLDOWN_MS);
    from.money -= cost;                    // 送出方掏钱
    to.money += cost;                      // 接收方**全额**收下 —— 这是与番茄唯一的区别
    this.fx({ type: 'money', playerId: from.id, amount: -cost });
    this.fx({ type: 'money', playerId: to.id, amount: cost });
    this.log(n > 1
      ? `🌹 ${from.name} 送给 ${to.name} ${n} 朵玫瑰（-¥${cost}）`
      : `🌹 ${from.name} 送给 ${to.name} 一朵玫瑰（-¥${cost}）`, 'action');
    this.fx({ type: 'rose', from: from.id, to: to.id, count: n });
    this.sendState();
  }

  /* ---------------- 聊天 ---------------- */

  chat(playerId, text) {
    const p = this.getPlayer(playerId);
    if (!p || !text) return;
    const msg = { t: Date.now(), id: p.id, name: p.name, color: p.color, emoji: p.emoji, text: String(text).slice(0, 200) };
    this.chats.push(msg);
    if (this.chats.length > 200) this.chats.shift();
    this.io.to(this.id).emit('chat', msg);
  }
}

module.exports = {
  Room, MAX_PLAYERS, AVATARS, COLORS, START_MONEY,
  // 状态快照：版本号给 server/store 做「对不上就丢弃」的校验，窗口时长给测试缩短用
  SNAPSHOT_VERSION, RESTORE_GRACE_MS,
  // 贷款参数（后续调数值只改这几个；测试也直接从这儿取，避免两边写死不一致）
  BANK_MIN, BANK_RATE, BANK_TERMS, BANK_LIMIT_RATIO,
  SHARK_MIN, SHARK_MAX, SHARK_RATE, SHARK_TERMS
};
