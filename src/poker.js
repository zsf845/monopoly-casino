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

/** 把牌力折算成 0~1 的「大概胜率」：AI 只需要相对量级，不需要精确蒙特卡洛 */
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
 * @param {object} ctx
 *   hole        自己两张底牌
 *   board       公共牌（0 / 3 / 4 / 5 张）
 *   toCall      跟注还要掏多少（0 = 可以免费过牌）
 *   pot         当前底池（含本轮已下的注）
 *   stack       自己还有多少现金
 *   minRaise    本手最小加注**增量**（未含跟注部分）
 *   opponents   还没弃牌的对手数（含全下）
 *   difficulty  'easy' | 'normal' | 'hard'
 * @returns {{action:'fold'|'check'|'call'|'raise', amount:number}}
 *   raise 的 amount 是「本轮最终要投到的总额」，不是增量。
 */
function aiDecide(ctx) {
  const {
    hole, board, toCall = 0, pot = 0, stack = 0,
    minRaise = 0, opponents = 1, difficulty = 'normal',
  } = ctx;

  const eq0 = strengthOf(hole, board);
  // 人越多，同一手牌的相对胜率越低：粗略按 1/√人数 缩放
  const eq = Math.min(1, eq0 / Math.sqrt(Math.max(1, opponents)));

  // 难度只影响「抖动量」和「松紧」：休闲更随机、更容易跟不该跟的牌
  const jitter = difficulty === 'easy' ? 0.14 : difficulty === 'hard' ? 0.03 : 0.07;
  const noise = (Math.random() * 2 - 1) * jitter;
  const tight = difficulty === 'easy' ? -0.06 : difficulty === 'hard' ? 0.04 : 0;
  const feel = eq + noise + tight;

  const potOdds = toCall > 0 ? toCall / (pot + toCall) : 0;
  const canRaise = stack > toCall;
  const allIn = stack <= toCall;                       // 掏不起跟注 → 只能全下或弃牌

  // 可以免费看牌：强牌下注，中等牌过牌控池
  if (toCall <= 0) {
    if (canRaise && feel > 0.62 && Math.random() < 0.72) {
      return { action: 'raise', amount: betSize(pot, stack, minRaise, feel) };
    }
    return { action: 'check', amount: 0 };
  }

  if (allIn) {
    // 短码：赔率合适就跟（全下），否则弃
    return feel > potOdds * 0.85 ? { action: 'call', amount: stack } : { action: 'fold', amount: 0 };
  }

  if (feel < potOdds * 0.82) return { action: 'fold', amount: 0 };
  if (canRaise && feel > potOdds + 0.22 && Math.random() < 0.55) {
    return { action: 'raise', amount: betSize(pot, stack, minRaise, feel) };
  }
  return { action: 'call', amount: toCall };
}

/** 下注尺度：底池的 45%~75%，至少一个最小加注，取整到 BB 的倍数以内 */
function betSize(pot, stack, minRaise, feel) {
  const BB = 100;
  const ratio = 0.45 + Math.max(0, Math.min(0.3, (feel - 0.5) * 0.8));
  let size = Math.round((pot * ratio) / BB) * BB;
  if (size < minRaise) size = minRaise;
  if (size > stack) size = stack;
  return size;
}

module.exports = {
  HAND, HAND_NAMES,
  rankValue, evaluate5, evaluateBest, compareKey, describeHand,
  distributePots, chenScore, strengthOf, aiDecide,
  SUITS, RANKS,
};
