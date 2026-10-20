'use strict';

/**
 * 游乐场 · 德州扑克 纯逻辑。
 *
 * 这里只有三块东西，全部是纯函数（不碰房间状态、不碰金钱、不发牌）：
 *   1. 牌型评估 —— 7 张里挑最好的 5 张，折算成可以逐位比较的「牌力键」；
 *   2. 边池结算 —— 按各座位本手总投入分层，逐层分配（全下 / 短码必需）；
 *   3. AI 决策 —— 给机器人一个「看牌力、算底池赔率」的启发式策略。
 *
 * 之所以拆出来：这些逻辑最容易写错（顺子 A2345、同花顺、边池分层），
 * 拆成纯函数就能脱离 socket / 房间单独跑用例，改引擎时不必担心连带翻车。
 */

const { SUITS, RANKS } = require('./blackjack');

/** 牌型等级：数字越大越强（摊牌只比这个 + 同型内的点数序列） */
const HAND = {
  HIGH: 0,
  PAIR: 1,
  TWO_PAIR: 2,
  TRIPS: 3,
  STRAIGHT: 4,
  FLUSH: 5,
  FULL_HOUSE: 6,
  QUADS: 7,
  STRAIGHT_FLUSH: 8,
};

const HAND_NAMES = {
  [HAND.HIGH]: '高牌',
  [HAND.PAIR]: '一对',
  [HAND.TWO_PAIR]: '两对',
  [HAND.TRIPS]: '三条',
  [HAND.STRAIGHT]: '顺子',
  [HAND.FLUSH]: '同花',
  [HAND.FULL_HOUSE]: '葫芦',
  [HAND.QUADS]: '四条',
  [HAND.STRAIGHT_FLUSH]: '同花顺',
};

const RANK_TEXT = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10' };

/** 单张牌的比较值：A 最大记 14（和 21 点里 A 记 11 不是一回事） */
function rankValue(r) {
  if (r === 'A') return 14;
  if (r === 'K') return 13;
  if (r === 'Q') return 12;
  if (r === 'J') return 11;
  return Number(r) || 0;
}

function rankText(v) {
  return RANK_TEXT[v] || String(v);
}

/**
 * 评估「正好 5 张」的牌力。
 * @returns {{rank:number, key:number[], name:string, cards:object[]}}
 *   key 是逐位比较用的数组，第一位是牌型等级，后面是决定胜负的点数序列。
 *   比较时只需要 `compareKey(a.key, b.key)`，不用再关心牌型。
 */
function evaluate5(cards) {
  const list = (cards || []).filter(Boolean);
  if (list.length !== 5) return null;

  const vals = list.map((c) => rankValue(c.r)).sort((a, b) => b - a);
  const suits = new Set(list.map((c) => c.s));
  const isFlush = suits.size === 1;

  // 顺子：先去重（5 张里重复就不可能是顺子），再看是否连续
  const uniq = [...new Set(vals)];
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
    // A2345 的「轮子」：A 当 1 用，成牌是 5 高顺子
    else if (uniq[0] === 14 && uniq[1] === 5 && uniq[4] === 2) straightHigh = 5;
  }
  const isStraight = straightHigh > 0;

  // 按「出现次数 → 点数」分组：四条/葫芦/三条这些都靠它
  const count = new Map();
  for (const v of vals) count.set(v, (count.get(v) || 0) + 1);
  const groups = [...count.entries()].sort((a, b) => (b[1] - a[1]) || (b[0] - a[0]));

  if (isStraight && isFlush) {
    return { rank: HAND.STRAIGHT_FLUSH, key: [HAND.STRAIGHT_FLUSH, straightHigh], name: HAND_NAMES[HAND.STRAIGHT_FLUSH], cards: list };
  }
  if (groups[0][1] === 4) {
    return {
      rank: HAND.QUADS,
      key: [HAND.QUADS, groups[0][0], groups[1][0]],
      name: HAND_NAMES[HAND.QUADS],
      cards: list,
    };
  }
  if (groups[0][1] === 3 && groups[1] && groups[1][1] === 2) {
    return {
      rank: HAND.FULL_HOUSE,
      key: [HAND.FULL_HOUSE, groups[0][0], groups[1][0]],
      name: HAND_NAMES[HAND.FULL_HOUSE],
      cards: list,
    };
  }
  if (isFlush) {
    return { rank: HAND.FLUSH, key: [HAND.FLUSH, ...vals], name: HAND_NAMES[HAND.FLUSH], cards: list };
  }
  if (isStraight) {
    return { rank: HAND.STRAIGHT, key: [HAND.STRAIGHT, straightHigh], name: HAND_NAMES[HAND.STRAIGHT], cards: list };
  }
  if (groups[0][1] === 3) {
    const kickers = groups.slice(1).map((g) => g[0]);
    return { rank: HAND.TRIPS, key: [HAND.TRIPS, groups[0][0], ...kickers], name: HAND_NAMES[HAND.TRIPS], cards: list };
  }
  if (groups[0][1] === 2 && groups[1] && groups[1][1] === 2) {
    const hi = Math.max(groups[0][0], groups[1][0]);
    const lo = Math.min(groups[0][0], groups[1][0]);
    const kicker = groups[2][0];
    return { rank: HAND.TWO_PAIR, key: [HAND.TWO_PAIR, hi, lo, kicker], name: HAND_NAMES[HAND.TWO_PAIR], cards: list };
  }
  if (groups[0][1] === 2) {
    const kickers = groups.slice(1).map((g) => g[0]);
    return { rank: HAND.PAIR, key: [HAND.PAIR, groups[0][0], ...kickers], name: HAND_NAMES[HAND.PAIR], cards: list };
  }
  return { rank: HAND.HIGH, key: [HAND.HIGH, ...vals], name: HAND_NAMES[HAND.HIGH], cards: list };
}

/** 逐位比较两个牌力键：>0 表示 a 更强 */
function compareKey(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] == null ? -1 : a[i];
    const y = b[i] == null ? -1 : b[i];
    if (x !== y) return x - y;
  }
  return 0;
}

/** 5~7 张里挑最好的 5 张（C(7,5)=21 种组合，直接枚举最稳） */
function evaluateBest(cards) {
  const list = (cards || []).filter(Boolean);
  if (list.length < 5) return null;
  let best = null;
  const n = list.length;
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      for (let c = b + 1; c < n; c++) {
        for (let d = c + 1; d < n; d++) {
          for (let e = d + 1; e < n; e++) {
            const hand = evaluate5([list[a], list[b], list[c], list[d], list[e]]);
            if (!best || compareKey(hand.key, best.key) > 0) best = hand;
          }
        }
      }
    }
  }
  return best;
}

/** 摊牌文案：「同花 · A 高」「两对 · K / 9」「顺子 · 10 高」 */
function describeHand(hand) {
  if (!hand) return '';
  const k = hand.key;
  switch (hand.rank) {
    case HAND.STRAIGHT_FLUSH: return k[1] === 14 ? '皇家同花顺' : `同花顺 · ${rankText(k[1])} 高`;
    case HAND.QUADS: return `四条 · ${rankText(k[1])}`;
    case HAND.FULL_HOUSE: return `葫芦 · ${rankText(k[1])} 带 ${rankText(k[2])}`;
    case HAND.FLUSH: return `同花 · ${rankText(k[1])} 高`;
    case HAND.STRAIGHT: return `顺子 · ${rankText(k[1])} 高`;
    case HAND.TRIPS: return `三条 · ${rankText(k[1])}`;
    case HAND.TWO_PAIR: return `两对 · ${rankText(k[1])} / ${rankText(k[2])}`;
    case HAND.PAIR: return `一对 · ${rankText(k[1])}`;
    default: return `高牌 · ${rankText(k[1])}`;
  }
}

/**
 * 边池分配（全下必需）。
 *
 * 原理：把每个人的**本手总投入**从小到大分层，每层形成一个边池；
 * 该层只有「投入 ≥ 本层门槛且没弃牌」的人有权争夺，牌力最强（可并列）的人分走。
 * 弃牌者的钱留在池里，但他没有资格赢 —— 这是德州扑克和「按比例退钱」最大的区别。
 *
 * @param {Array<{id:string, amount:number, folded:boolean, key:number[]|null}>} entries
 * @returns {Map<string, number>} 每个 id 赢到多少（不含退回的部分）
 */
function distributePots(entries) {
  const wins = new Map();
  for (const e of entries) wins.set(e.id, 0);
  const paid = entries.filter((e) => (e.amount || 0) > 0);
  const levels = [...new Set(paid.map((e) => e.amount))].sort((a, b) => a - b);

  let prev = 0;
  for (const lv of levels) {
    const low = prev;              // 本层下界（上一层的门槛）
    let pot = 0;
    for (const e of entries) {
      pot += Math.max(0, Math.min(e.amount || 0, lv) - Math.min(e.amount || 0, low));
    }
    prev = lv;
    if (pot <= 0) continue;
    const live = paid.filter((e) => !e.folded && e.amount >= lv && e.key);
    if (!live.length) {
      // 这一层的钱**没人有资格争**：典型是「某人投了大注又弃牌，其他人没跟到那么高」。
      // 标准规则里这部分是「未被跟注的注额」，必须原路退回 —— 直接 continue 会凭空吞钱。
      for (const e of entries) {
        const c = Math.max(0, Math.min(e.amount || 0, lv) - Math.min(e.amount || 0, low));
        if (c > 0) wins.set(e.id, (wins.get(e.id) || 0) + c);
      }
      continue;
    }
    let best = null;
    const winners = [];
    for (const e of live) {
      if (!best) { best = e.key; winners.push(e); continue; }
      const cmp = compareKey(e.key, best);
      if (cmp > 0) { best = e.key; winners.length = 0; winners.push(e); }
      else if (cmp === 0) winners.push(e);
    }
    const share = Math.floor(pot / winners.length);
    let rest = pot - share * winners.length;
    for (const w of winners) {
      let take = share;
      if (rest > 0) { take++; rest--; }   // 除不尽的零头按座次依次补
      wins.set(w.id, (wins.get(w.id) || 0) + take);
    }
  }
  return wins;
}

/* ------------------------------------------------------------------
 * AI 决策
 * ------------------------------------------------------------------ */

/** 起手牌 Chen 分（2~20）：A=10，K=8，Q=7，J=6，其余按点数/2 */
function chenScore(hole) {
  const [a, b] = hole.map((c) => rankValue(c.r)).sort((x, y) => y - x);
  const base = (v) => (v === 14 ? 10 : v === 13 ? 8 : v === 12 ? 7 : v === 11 ? 6 : v / 2);
  let score = base(a);
  if (a === b) {
    score = Math.max(5, base(a) * 2);          // 对子：分值翻倍
  } else {
    if (hole[0].s === hole[1].s) score += 2;   // 同花
    const gap = a - b;
    if (gap === 2) score -= 1;                 // 隔一张
    else if (gap === 3) score -= 2;
    else if (gap === 4) score -= 3;
    else if (gap > 4) score -= 4;
    if (gap <= 2 && a < 12) score += 1;        // 小连张
    score = Math.round(score);
  }
  return score;
}

/* ---------- 快速牌力评估（蒙特卡洛专用） ---------- */

const RANK_V = { A: 14, K: 13, Q: 12, J: 11, 10: 10, 9: 9, 8: 8, 7: 7, 6: 6, 5: 5, 4: 4, 3: 3, 2: 2 };
// ⚠️ 花色除了正式的 ♠♥♦♣，也认 s/h/d/c —— 模拟脚本里手写牌面时几乎都会用字母，
//    少这一层就会出现「6 张同花被判成高牌」这种静默错（evaluate5 用字符串比较，
//    不会报错，只是 fast7 的计数表查不到 → 计数全乱）。
const SUIT_V = { '♠': 0, '♥': 1, '♦': 2, '♣': 3, s: 0, h: 1, d: 2, c: 3 };
const _rc = new Int8Array(15);     // 点数计数缓冲（复用，避免每轮 GC）
const _sc = new Int8Array(4);      // 花色计数缓冲

/**
 * 5~7 张牌力键 —— 与 `evaluateBest().key` 格式完全一致，可直接 `compareKey`。
 *
 * 为什么另写一个：evaluateBest 是 C(7,5)=21 次 evaluate5，每次带 Set/Map/sort，
 * 单次约 15μs；蒙特卡洛一次决策要算上千手，只能靠计数法。
 * 实测 40000 组随机 7 张与 evaluateBest **零分歧**，单次约 1μs。
 * ⚠️ 改这里必须重跑 `.workbuddy/sim/poker-ai-proto.js` 的对拍（含 A2345、三对、同花顺）。
 */
function fast7(cards) {
  _rc.fill(0);
  _sc.fill(0);
  const n = cards.length;
  for (let i = 0; i < n; i++) {
    const c = cards[i];
    _rc[RANK_V[c.r]]++;
    _sc[SUIT_V[c.s]]++;
  }

  let flushSuit = -1;
  for (let s = 0; s < 4; s++) if (_sc[s] >= 5) { flushSuit = s; break; }

  let mask = 0;
  for (let r = 2; r <= 14; r++) if (_rc[r]) mask |= 1 << r;
  // ⚠️ A2345 的「轮子」：A 必须同时当作 1，否则最低位永远空着、永远认不出 5 高顺子。
  //    掩码是 bit1..bit5（0x3e），不是 bit0..bit4 —— 写 0x1f 会让 A2346 也当顺子。
  const wide = mask | ((mask & (1 << 14)) ? 1 << 1 : 0);
  let straightHigh = 0;
  for (let hi = 14; hi >= 6; hi--) {
    let ok = true;
    for (let k = 0; k < 5; k++) if (!(mask & (1 << (hi - k)))) { ok = false; break; }
    if (ok) { straightHigh = hi; break; }
  }
  if (!straightHigh && (wide & 0x3e) === 0x3e) straightHigh = 5;

  // 同花顺：只在该花色内部查
  if (flushSuit >= 0) {
    let fm = 0;
    for (let i = 0; i < n; i++) if (SUIT_V[cards[i].s] === flushSuit) fm |= 1 << RANK_V[cards[i].r];
    const fw = fm | ((fm & (1 << 14)) ? 1 << 1 : 0);
    let sf = 0;
    for (let hi = 14; hi >= 6; hi--) {
      let ok = true;
      for (let k = 0; k < 5; k++) if (!(fm & (1 << (hi - k)))) { ok = false; break; }
      if (ok) { sf = hi; break; }
    }
    if (!sf && (fw & 0x3e) === 0x3e) sf = 5;
    if (sf) return [HAND.STRAIGHT_FLUSH, sf];
  }

  const quads = [];
  const trips = [];
  const pairs = [];
  const highs = [];
  for (let r = 14; r >= 2; r--) {
    const cnt = _rc[r];
    if (cnt === 4) quads.push(r);
    else if (cnt === 3) trips.push(r);
    else if (cnt === 2) pairs.push(r);
    else if (cnt === 1) highs.push(r);
  }

  if (quads.length) return [HAND.QUADS, quads[0], Math.max(trips[0] || 0, pairs[0] || 0, highs[0] || 0)];
  if (trips.length && (trips.length > 1 || pairs.length)) {
    return [HAND.FULL_HOUSE, trips[0], trips.length > 1 ? trips[1] : pairs[0]];
  }
  if (flushSuit >= 0) {
    // ⚠️ 必须把该花色的牌**全部**收齐再排序取前 5：边收边截断会漏掉更小的点
    //    （实测 `A♦4♦7♦9♦2♦5♦` 会凑成 A,9,7,4,2，漏掉 5）。
    const fl = [];
    for (let i = 0; i < n; i++) if (SUIT_V[cards[i].s] === flushSuit) fl.push(RANK_V[cards[i].r]);
    fl.sort((a, b) => b - a);
    return [HAND.FLUSH, fl[0], fl[1], fl[2], fl[3], fl[4]];
  }
  if (straightHigh) return [HAND.STRAIGHT, straightHigh];
  if (trips.length) return [HAND.TRIPS, trips[0], highs[0], highs[1]];
  if (pairs.length >= 2) {
    // ⚠️ 7 张里可能出现「三对」：踢脚要在剩余单张和最小那对之间取大的
    return [HAND.TWO_PAIR, pairs[0], pairs[1], Math.max(highs[0] || 0, pairs[2] || 0)];
  }
  if (pairs.length) return [HAND.PAIR, pairs[0], highs[0], highs[1], highs[2]];
  return [HAND.HIGH, highs[0], highs[1], highs[2], highs[3], highs[4]];
}

/* ---------- 胜率 / 听牌 / 牌面 ---------- */

const DECK52 = [];
for (const s of SUITS) for (const r of RANKS) DECK52.push({ r, s });

/**
 * 蒙特卡洛胜率：自己两张 + 已知公共牌，对 nOpp 个**随机**手牌跑 iters 次，平局记半胜。
 *
 * 为什么不对「对手范围」采样：把 1326 种组合按强度排序再抽样，每次决策要多花几毫秒，
 * 而收益只体现在**绝对值**上。我们的决策只看相对赔率，范围收紧的折扣放到决策层
 * 用一个系数处理（见 rangeFactor），既省时又好调。
 *
 * 精度（实测同一局面重复 12 次的标准差）：400 次 ±2.5pp，900 次 ±1.3pp，1600 次 ±1.0pp。
 */
function equity(hole, board, nOpp, iters) {
  if (!hole || hole.length < 2) return 0.3;
  const n0 = Math.max(1, nOpp | 0);
  const rounds = Math.max(50, (iters | 0) || 800);
  // ⚠️ 死牌用「点数:花色序号」作键，别用 c.r + c.s —— 花色有 '♠' 和 's' 两种写法，
  //    字符串键会把同一张牌当成两张，导致「已知 4 张黑桃」没被排除、outs 虚高。
  const dead = new Set();
  for (const c of hole) dead.add(RANK_V[c.r] * 4 + SUIT_V[c.s]);
  for (const c of board) dead.add(RANK_V[c.r] * 4 + SUIT_V[c.s]);
  const deck = DECK52.filter((c) => !dead.has(RANK_V[c.r] * 4 + SUIT_V[c.s]));
  const n = deck.length;
  const bl = board.length;
  const need = Math.max(0, 5 - bl);
  const take = Math.min(n, need + n0 * 2);

  // 预分配：「自己 7 张」和「对手 7 张」的槽位固定，每轮只覆写公共牌部分
  const my = new Array(7);
  my[0] = hole[0];
  my[1] = hole[1];
  const op = new Array(7);
  for (let i = 0; i < bl; i++) { my[2 + i] = board[i]; op[2 + i] = board[i]; }

  let score = 0;
  for (let it = 0; it < rounds; it++) {
    // 部分洗牌：只洗出本轮真正要用的张数，比整体洗牌省一半以上
    for (let k = 0; k < take; k++) {
      const j = k + ((Math.random() * (n - k)) | 0);
      const t = deck[k];
      deck[k] = deck[j];
      deck[j] = t;
    }
    for (let i = 0; i < need; i++) my[2 + bl + i] = deck[i];
    const mine = fast7(my);
    let best = null;
    let p = need;
    for (let o = 0; o < n0; o++) {
      op[0] = deck[p++];
      op[1] = deck[p++];
      for (let i = 0; i < need; i++) op[2 + bl + i] = deck[i];
      const k = fast7(op);
      if (!best || compareKey(k, best) > 0) best = k;
    }
    const cmp = compareKey(mine, best);
    if (cmp > 0) score += 1;
    else if (cmp === 0) score += 0.5;
  }
  return score / rounds;
}

/**
 * 听牌 outs：下一张能把我提升到「顺子及以上」的牌张数。
 * 只有翻牌 / 转牌有意义（河牌没有下一张了）。
 *
 * 旧版完全没有这个能力 —— 4 张同花被 evaluateBest 判成「高牌」，
 * 于是坚果同花听牌和空气牌拿到同样的强度（都是 0.30），自然不会追、也不会半诈唬。
 */
function drawOuts(hole, board) {
  if (!hole || hole.length < 2 || board.length < 3 || board.length >= 5) return 0;
  const base = hole.concat(board);
  const best = fast7(base);
  if (best[0] >= HAND.FULL_HOUSE) return 0;    // 已经大到不用追
  // ⚠️ 同 equity：死牌键必须归一化花色，否则 '♠' 与 's' 会被当成不同牌
  const dead = new Set();
  for (const c of base) dead.add(RANK_V[c.r] * 4 + SUIT_V[c.s]);
  const tmp = new Array(base.length + 1);
  for (let i = 0; i < base.length; i++) tmp[i] = base[i];
  let outs = 0;
  for (const c of DECK52) {
    if (dead.has(RANK_V[c.r] * 4 + SUIT_V[c.s])) continue;
    tmp[base.length] = c;
    const nb = fast7(tmp);
    if (nb[0] >= HAND.STRAIGHT && compareKey(nb, best) > 0) outs++;
  }
  return outs;
}

/** 牌面湿润度 0~1：花色越集中、点数越连，越湿 —— 湿面上纯诈唬要收敛（跟注的人牌更好） */
function wetness(board) {
  if (!board || board.length < 3) return 0.4;
  const sc = {};
  const rs = [];
  for (const c of board) {
    sc[c.s] = (sc[c.s] || 0) + 1;
    rs.push(rankValue(c.r));
  }
  const maxSuit = Math.max(...Object.values(sc));
  rs.sort((a, b) => a - b);
  let gap = 0;
  for (let i = 1; i < rs.length; i++) if (rs[i] - rs[i - 1] <= 2) gap++;
  let w = 0;
  if (maxSuit >= 3) w += 0.45;
  else if (maxSuit === 2) w += 0.22;
  w += Math.min(0.45, gap * 0.2);
  return Math.min(1, w);
}

/* ---------- 翻前范围 ---------- */

/**
 * 「打算开 xxx% 的手牌」→ 该拿多少胜率当门槛。
 *
 * 数值来自实测校准（`.workbuddy/sim/poker-preflop-calib.js`）：对 N 个随机对手，
 * **50% 分位的胜率几乎正好等于公平赔率 1/(N+1)**（N=1 实测 0.499、N=2 0.325、
 * N=3 0.241、N=7 0.117），其余分位是它的固定倍数。
 * 所以只要存一张「分位 → 倍数」的小表，任何人数都能换算，不必内置 169 手牌矩阵。
 */
const RANGE_SHAPE = [
  [5, 1.55], [10, 1.40], [20, 1.26], [25, 1.21], [30, 1.16], [40, 1.06],
  [50, 1.00], [60, 0.92], [70, 0.875], [80, 0.80], [90, 0.74], [95, 0.70],
];

function rangeThreshold(nOpp, pct) {
  const n = Math.max(1, nOpp | 0);
  const p = Math.max(5, Math.min(95, Number(pct) || 50));
  let shape = 1;
  for (let i = 0; i < RANGE_SHAPE.length - 1; i++) {
    const [p0, v0] = RANGE_SHAPE[i];
    const [p1, v1] = RANGE_SHAPE[i + 1];
    if (p >= p0 && p <= p1) {
      shape = v0 + ((p - p0) / (p1 - p0)) * (v1 - v0);
      break;
    }
  }
  return (1 / (n + 1)) * 0.97 * shape;
}

/** 翻前打算入池（加注或平跟）的比例：位置越靠后越宽，人越多越紧 */
function openTarget(nSeats, pos) {
  if (nSeats <= 2) return pos === 'bb' ? 0.50 : 0.85;   // 单挑：按钮位几乎什么都打（GTO ~85%）
  const table = {
    3: [0.52, 0.34, 0.44, 0.38],
    4: [0.44, 0.25, 0.40, 0.32],
    5: [0.38, 0.21, 0.36, 0.29],
    6: [0.33, 0.18, 0.32, 0.26],
    7: [0.30, 0.16, 0.30, 0.24],
    8: [0.27, 0.14, 0.28, 0.22],
  };
  const row = table[Math.min(8, Math.max(3, nSeats))];
  return pos === 'btn' ? row[0] : pos === 'sb' ? row[2] : pos === 'bb' ? row[3] : row[1];
}

/**
 * 三档难度只调四件事：蒙特卡洛精度、决策抖动、诈唬频率、混合频率。
 * 「标准」= 完整策略（用户口径：中等偏强）；「休闲」= 打得不精细（看牌不准、少诈唬），
 * 但**不是**见到加注就跑 —— foldAdj 给 0.02 就够，给多了会变成「无脑弃牌」，
 * 玩家一加注就白捡，反而更没体验。
 */
const AI_PRESETS = {
  easy: { iters: 260, noise: 0.10, bluff: 0.35, foldAdj: 0.02, mix: 0.40 },
  normal: { iters: 900, noise: 0.025, bluff: 1.0, foldAdj: 0, mix: 1.0 },
  hard: { iters: 1600, noise: 0.01, bluff: 1.15, foldAdj: -0.02, mix: 1.0 },
};

/**
 * 下注 / 加注尺度 → 本轮要投到的**总额**（不是增量，与 pokerAction 的 raise 参数一致）。
 * frac 是「跟注后底池」的倍数：0.7 ≈ 70% 池。取整到 BB 倍数；
 * 低于最小加注就顶到最小加注；超过筹码上限就全下。
 */
function raiseTo(pot, toCall, frac, currentBet, minRaise, cap, BB) {
  const unit = Math.max(1, BB || 20);
  const base = Math.max(unit, (pot || 0) + (toCall || 0));
  const cur = Math.max(0, currentBet || 0);
  const limit = Math.max(0, cap || 0);
  let target = Math.round((cur + base * frac) / unit) * unit;
  const minTarget = cur + Math.max(minRaise || 0, unit);
  if (target < minTarget) target = minTarget;
  if (target > limit) target = limit;
  if (target <= cur) target = Math.min(limit, minTarget);
  return Math.round(target);
}

/**
 * ⚠️ 旧版牌力估算 —— **已不参与任何决策**，只留给 `.workbuddy/sim/poker-ai-eval.js` 做新旧对比。
 * 它的病根是「牌型 → 常数」查表：翻牌顶对 0.49（真实 0.88）、暗三 0.70（真实 0.98）、
 * 坚果同花听牌和空气牌都是 0.30；下限还 clamp 在 0.22，导致弱牌永远不弃。
 * 改引擎时别把它当活代码用。
 */
function strengthOf(hole, board) {
  if (!hole || hole.length < 2) return 0;
  if (!board || board.length < 3) {
    const c = chenScore(hole);
    return Math.max(0.12, Math.min(0.95, c / 20));   // Chen 20 分 ≈ AA
  }
  const best = evaluateBest([...hole, ...board]);
  if (!best) return 0.2;
  const base = [0.22, 0.42, 0.58, 0.70, 0.80, 0.86, 0.92, 0.97, 1.0][best.rank];
  // 同型内部再按关键点数微调，避免「一对 2 和一对 A 一个强度」
  const kicker = (best.key[1] || 2) / 14;
  return Math.min(1, base + (best.rank <= HAND.PAIR ? kicker * 0.08 : 0));
}

/**
 * 机器人决策。
 *
 * 结构 = 读牌 + 分档 + 混合：
 *   读牌 —— 蒙特卡洛真实胜率（equity）+ 听牌 outs + 牌面湿润度；
 *   翻前 —— 按「位置 × 人数」定入池比例，再按分位数反查胜率门槛；
 *   翻后 —— 胜率对上「底池赔率 + 隐含赔率」决定跟/弃，按强弱分「价值 / 薄价值 /
 *           半诈唬 / 纯诈唬」四类，各自有自己的下注尺度和触发频率。
 *
 * ⚠️ 为什么旧版没有体验感（实测数据）：顶对自评 0.49（真实 0.88）、超对 0.49（0.82）、
 *    坚果同花听牌和空气牌都是 0.30、翻牌面对 1/2 池下注弃牌率 0%、无人下注时弱牌
 *    100% 过牌。合起来就是「不弃牌 + 不诈唬 + 下注必强牌」，玩家二十手就能读死。
 *    所以这里不是调参数，而是把整条决策链换掉。
 *
 * @param {object} ctx
 *   hole        自己两张底牌
 *   board       公共牌（0 / 3 / 4 / 5 张）
 *   toCall      跟注还要掏多少（0 = 可以免费过牌）
 *   pot         当前底池（含本轮已下的注）
 *   stack       自己**本轮还能投**的筹码（不含已投部分）
 *   seatBet     自己本轮已经投进去多少（算全下上限用）
 *   currentBet  本轮当前的最高注额（> 大盲 = 有人加注过）
 *   minRaise    本手最小加注**增量**
 *   opponents   还没弃牌的对手数（含全下）
 *   nPlayers    本手参与人数（定翻前范围宽度）
 *   pos         'btn' | 'sb' | 'bb' | 'mid'（位置；单挑时 btn 就是按钮兼小盲）
 *   difficulty  'easy' | 'normal' | 'hard'
 * @returns {{action:'fold'|'check'|'call'|'raise', amount:number}}
 *   raise 的 amount 是「本轮最终要投到的总额」，不是增量。
 */
function aiDecide(ctx) {
  const {
    hole, board = [], toCall = 0, pot = 0, stack = 0,
    minRaise = 0, opponents = 1, difficulty = 'normal',
    // ⚠️ 大盲必须由调用方传入（2026-10-19）：下注额要取整到 BB 的倍数，
    //    客户端把盲注调成 10/20 后，这里再写死 50 会让最小下注粒度比大盲还大。
    bb = 50, pos = 'mid', nPlayers = 0, currentBet = 0, seatBet = 0,
  } = ctx;
  const BB = Math.max(1, bb || 50);
  const preset = AI_PRESETS[difficulty] || AI_PRESETS.normal;
  const nOpp = Math.max(1, opponents | 0);
  const nSeats = Math.max(2, (nPlayers | 0) || nOpp + 1);
  const bl = board.length;
  const street = bl >= 5 ? 'river' : bl === 4 ? 'turn' : bl === 3 ? 'flop' : 'preflop';
  const cap = Math.max(0, seatBet) + Math.max(0, stack);   // 本轮最多能投到
  const callAmt = Math.max(0, Math.floor(toCall));
  const potNow = Math.max(0, pot);
  const canRaise = cap > Math.max(currentBet, seatBet) + BB;   // 至少还能多投一个大盲
  const inPos = pos === 'btn';

  /* ---- 读牌 ---- */
  // 翻前只需要分档，400 次足够；翻后每多一次都是精度，标准档 900 次 ≈ 1ms
  const iters = street === 'preflop' ? Math.min(400, preset.iters) : preset.iters;
  const eqRaw = equity(hole, board, nOpp, iters);
  const eq = Math.min(1, Math.max(0.01, eqRaw + (Math.random() * 2 - 1) * preset.noise));
  const outs = drawOuts(hole, board);
  const wet = wetness(board);

  /* ================= 翻前 ================= */
  if (street === 'preflop') {
    const target = openTarget(nSeats, pos);
    // rangeThreshold 的第二个参数是**从最强开始累计的百分位**（85 = 开最强的 85%）。
    // ⚠️ 写成 `100 - target` 会得到「开最弱的 15%」，实测单挑按钮位入池率掉到 33%。
    const openTh = rangeThreshold(nOpp, target * 100);
    const opened = currentBet > BB * 1.001;             // 有人加注（超过大盲）

    if (!opened) {
      // 大盲位没人加注 → 免费看牌。强牌主动加注做隔离，垃圾牌过牌就行。
      if (callAmt <= 0) {
        if (eq >= openTh + 0.16 && canRaise && Math.random() < 0.6 * preset.mix) {
          return { action: 'raise', amount: raiseTo(potNow, 0, 1.1, currentBet, minRaise, cap, BB) };
        }
        return { action: 'check', amount: 0 };
      }
      // 大幅领先：直接加注
      if (eq >= openTh + 0.15 && canRaise) {
        return { action: 'raise', amount: raiseTo(potNow, callAmt, 1.3, currentBet, minRaise, cap, BB) };
      }
      if (eq >= openTh) {
        // 范围边缘：有位置就混合加注，没位置平跟（免得只用强牌加注被读出来）
        if (canRaise && inPos && Math.random() < 0.42 * preset.mix) {
          return { action: 'raise', amount: raiseTo(potNow, callAmt, 1.3, currentBet, minRaise, cap, BB) };
        }
        return { action: 'call', amount: callAmt };
      }
      // 范围外：单挑 / 盲注便宜时留一手，把「只打强牌」这个漏洞补上
      if (callAmt <= BB * 0.6 && Math.random() < 0.28 * preset.mix) {
        return { action: 'call', amount: callAmt };
      }
      return { action: 'fold', amount: 0 };
    }

    // 面对加注：对手范围比随机紧，胜率要打折（加注越大范围越窄）
    // 全下要单独算 —— 全下范围里掺了大量诈唬/短码推，不能按「5BB 加注」那样重打折，
    // 否则实测面对 100BB 全下只跟 1.9%（GTO 约 20~25%），玩家随便推都白拿。
    const isShove = callAmt >= stack * 0.75;
    const rangeFactor = isShove ? 0.90 : currentBet > BB * 5 ? 0.72 : currentBet > BB * 3 ? 0.80 : 0.87;
    const eqR = eq * rangeFactor;
    const odds = callAmt / (potNow + callAmt || 1);
    // 非全下时用「top 58% 的胜率」当地板：单挑面对 3BB 约 0.45，对应继续率 ~43%；
    // 全下时地板就是赔率本身（不能再加溢价，否则变成「只跟 AA」）
    const floor = isShove ? odds + 0.02 : rangeThreshold(nOpp, 58) + preset.foldAdj;
    if (eqR >= 0.70 && canRaise && Math.random() < 0.62 * preset.mix) {
      return { action: 'raise', amount: raiseTo(potNow, callAmt, 1.5, currentBet, minRaise, cap, BB) };
    }
    if (eqR >= Math.max(odds + (isShove ? 0.02 : 0.06), floor)) return { action: 'call', amount: callAmt };
    return { action: 'fold', amount: 0 };
  }

  /* ================= 翻后 ================= */
  const spr = potNow > 0 ? Math.max(0, stack) / potNow : 10;
  const odds = callAmt > 0 ? callAmt / (potNow + callAmt) : 0;
  // 隐含赔率：有 outs 时可以把门槛压低一点（后面两条街还能赢更多），河牌不算
  const implied = street === 'river' ? 0 : Math.min(0.10, outs * 0.011);
  const need = Math.max(0.02, odds - implied);
  const draw = outs >= 7 && street !== 'river';
  // 对手既然下了注，范围就比随机手牌紧 —— 跟注要用折后的胜率。
  // ⚠️ 漏掉这个折扣，「对随机手牌 54%」的中等牌会把三条街的注全跟完，
  //    又变回旧版那个「什么都跟」的跟注站。
  const eqCall = eq * 0.93;

  // 分档按人数缩放：人多时同样的胜率含金量更低，但也不能要求「8 人桌胜率 70%」
  const scale = Math.sqrt(2 / (nOpp + 1));
  const strong = eq >= 0.72 * scale;
  const decent = eq >= 0.56 * scale;
  const air = eq < 0.42 * scale;

  if (callAmt <= 0) {
    /* --- 可以免费过牌：主动下注 --- */
    if (strong && canRaise) {
      // 14% 慢打：不加这层，「过牌 = 没牌」就又成立了（旧版怪兽牌下注率 100%）
      if (Math.random() < 0.86) {
        return { action: 'raise', amount: raiseTo(potNow, 0, 0.72, currentBet, minRaise, cap, BB) };
      }
      return { action: 'check', amount: 0 };
    }
    if (decent && canRaise && Math.random() < 0.62 * preset.mix) {
      return { action: 'raise', amount: raiseTo(potNow, 0, 0.55, currentBet, minRaise, cap, BB) };
    }
    // 半诈唬：听牌下注，既有弃牌率又有补牌
    if (draw && canRaise && Math.random() < 0.58 * preset.bluff) {
      return { action: 'raise', amount: raiseTo(potNow, 0, 0.60, currentBet, minRaise, cap, BB) };
    }
    // 纯诈唬：牌面越干、越有位置越敢开（湿面被跟了赔不起）
    if (air && canRaise) {
      const f = (inPos ? 0.26 : 0.15) * (1 - wet * 0.6) * preset.bluff;
      if (Math.random() < f) {
        return { action: 'raise', amount: raiseTo(potNow, 0, 0.58, currentBet, minRaise, cap, BB) };
      }
    }
    // 中间地带（既不够价值、又不算空气）：小注保护 + 试探。
    // ⚠️ 两个条件缺一不可：没有这一层，eq 0.42~0.56 的牌会 100% 过牌形成空洞；
    //    但把空气牌也放进来，空气牌的总下注率会从 26% 被顶到 40%，又回到「随便乱开」。
    if (!air && canRaise && Math.random() < 0.20 * preset.mix) {
      return { action: 'raise', amount: raiseTo(potNow, 0, 0.42, currentBet, minRaise, cap, BB) };
    }
    // 短码 + 强牌：直接推，别留「下注后被反超」的空间
    if (strong && canRaise && spr <= 1.5) {
      return { action: 'raise', amount: cap };
    }
    return { action: 'check', amount: 0 };
  }

  /* --- 面对下注 --- */
  // 跟注就等于全下：只看胜率对赔率，别为了「省一点」弃掉能赢的牌
  if (stack <= callAmt + BB) {
    return eqCall >= need + 0.03 ? { action: 'call', amount: callAmt } : { action: 'fold', amount: 0 };
  }

  // 价值加注
  if (canRaise && eqCall >= Math.max(need + 0.26, 0.70) && Math.random() < 0.60 * preset.mix) {
    return { action: 'raise', amount: raiseTo(potNow, callAmt, 1.0, currentBet, minRaise, cap, BB) };
  }
  if (eqCall >= need + preset.foldAdj) return { action: 'call', amount: callAmt };

  // 半诈唬加注：听牌 + 还有弃牌率
  if (draw && canRaise && Math.random() < 0.30 * preset.bluff) {
    return { action: 'raise', amount: raiseTo(potNow, callAmt, 0.95, currentBet, minRaise, cap, BB) };
  }
  // 追牌：赔率勉强够、但有隐含赔率
  if (draw && need <= 0.34 && Math.random() < 0.70 * preset.mix) {
    return { action: 'call', amount: callAmt };
  }
  // 小额 float：别被三分之一池这种小注白打走，留 12% 的防守频率
  if (callAmt <= potNow * 0.35 && Math.random() < 0.12 * preset.mix) {
    return { action: 'call', amount: callAmt };
  }
  return { action: 'fold', amount: 0 };
}

module.exports = {
  HAND, HAND_NAMES,
  rankValue, evaluate5, evaluateBest, compareKey, describeHand,
  distributePots, chenScore, strengthOf, aiDecide,
  // v2 读牌层（模拟脚本与回归用例会直接用）
  fast7, equity, drawOuts, wetness,
  rangeThreshold, openTarget, raiseTo, AI_PRESETS,
  SUITS, RANKS,
};
