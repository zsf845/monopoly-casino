'use strict';

/**
 * 游乐场 · 21 点（黑杰克）纯逻辑：牌堆 / 点数 / 庄家规则。
 * 不碰任何房间状态或金钱 —— 全部是纯函数，方便单独单测。
 *
 * 规则（MVP）：
 * - 单副 52 张牌，每把重洗（一手最多 ~20 张，无需补牌堆）。
 * - A 记 11，爆点则降为 1；J/Q/K/10 记 10。
 * - 天然黑杰克 = 前两张凑 21（A + 10 点牌）。
 * - 庄家：17 点（含）停牌，16 点（含）以下必拿（不区分软硬 17）。
 *   ⚠️ 现在是「玩家互比」模式，牌桌不发庄家牌，`dealerStands` 只留给经典规则参考 /
 *   单测使用，房间逻辑已不再调用。
 */

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

/** 洗好的一副 52 张牌，元素形如 { s: '♠', r: 'A' } */
function newDeck() {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push({ s, r });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** 单张牌面值：A=11，10/J/Q/K=10，其余按数字 */
function cardValue(c) {
  if (!c) return 0;
  if (c.r === 'A') return 11;
  if (c.r === 'K' || c.r === 'Q' || c.r === 'J' || c.r === '10') return 10;
  return Number(c.r) || 0;
}

/** 一手牌点数：A 先记 11，超过 21 则逐个降为 1 */
function handValue(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards || []) {
    if (c.r === 'A') { aces++; total += 11; }
    else total += cardValue(c);
  }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}

/** 天然黑杰克：前两张正好 21 */
function isBlackjack(cards) {
  return (cards || []).length === 2 && handValue(cards) === 21;
}

/** 庄家是否该停牌（≥17 停，含软 17） */
function dealerStands(cards) {
  return handValue(cards) >= 17;
}

module.exports = { SUITS, RANKS, newDeck, cardValue, handValue, isBlackjack, dealerStands };
