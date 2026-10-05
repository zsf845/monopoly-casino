'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Room, MAX_PLAYERS, SNAPSHOT_VERSION } = require('./src/engine');
const { BOARD, GROUPS } = require('./src/board');
const store = require('./src/store');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingTimeout: 20000
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
/**
 * 健康检查 / 自检。
 *
 * ⚠️ 线上 `/healthz` 被托管平台自己截走了（返回 `{"msg":"Health Checked","data":"Pod alive"}`，
 * 请求根本到不了应用）—— 所以**对外的那个路径必须是 `/api/status`**；`/healthz` 只在本地跑
 * 测试时有用（本地没有平台拦截）。两个路径返回同一份内容。
 *
 * 发布前先看一眼 `playing` / `humans`：>0 就说明有对局正在进行，这一发会打断它们
 * （有了快照之后能接回来，但仍会断线一两秒）。
 */
function statusPayload() {
  const list = [...rooms.values()];
  const playing = list.filter((r) => r.phase === 'playing');
  // 「正在进行」= 还有一个在线真人。被遗弃的对局（人早关了页面）不算 ——
  // 否则发布前检查会永远显示 playing≥1，等于没用。
  const live = playing.filter((r) => r.hasConnectedHuman());
  const humans = live.reduce((n, r) => n + r.players.filter((p) => !p.left && !p.isBot && p.connected).length, 0);
  return {
    ok: true,
    rooms: list.length,
    playing: live.length,
    idleGames: playing.length - live.length,   // 进行中但已无人连接（遗弃局，发版不必顾虑）
    humans,
    snapEnabled: SNAP_ENABLED,
    boot,                       // 本次启动恢复了几个房间、读的是哪份快照
    snap: SNAP_ENABLED ? store.info() : null,   // 快照落在哪、多新（ageMs=null 表示那个目录还没有文件）
  };
}
app.get('/api/status', (req, res) => res.json(statusPayload()));
app.get('/healthz', (req, res) => res.json(statusPayload()));

/** @type {Map<string, Room>} */
const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function getRoom(code) {
  return rooms.get(String(code || '').toUpperCase());
}

/* ---------------- 状态快照：让发版不打断正在进行的对局 ----------------
   根因：房间全在内存里（上面那个 Map），发版一换进程就全没了 —— 玩家界面还挂着旧棋盘，
   点什么服务端都「查无此房」，表现就是卡死。这里做两件事：
     · 状态一变就把快照落盘（sendState 是「状态变了」的唯一统一出口，包一层就够）；
     · 启动时先把快照读回来重建房间，玩家靠手里的 token 自动重连回座位。
   细节（为什么写两处目录、为什么不能放 public/）见 src/store.js。

   本地调试可以 MP_SNAP=0 关掉，免得旧对局被反复恢复出来。 */
const SNAP_ENABLED = process.env.MP_SNAP !== '0';
const SNAP_DEBOUNCE_MS = Number(process.env.MP_SNAP_DEBOUNCE_MS || 500);
const SNAP_MAX_AGE_MS = Number(process.env.MP_SNAP_MAX_AGE_MS || 30 * 60 * 1000);
// 真人全掉线超过这么久 → 这局多半是被人关页面遗弃了，不再写进快照（否则每次发版都复活）
const SNAP_IDLE_DROP_MS = Number(process.env.MP_SNAP_IDLE_DROP_MS || 5 * 60 * 1000);
let snapTimer = null;
let snapBusySkips = 0;
const boot = { at: Date.now(), restored: 0, snapshot: null };

function collectSnapshots() {
  const out = [];
  snapBusySkips = 0;
  for (const room of rooms.values()) {
    // 动画中间态不落盘：busy 期间是「掷了骰子还没走完」这种半截状态，存下来再恢复会变成
    //「骰子已经掷了、人却没动」的鬼局。跳过它，保留上一份干净的快照。
    if (room.busy) { snapBusySkips++; continue; }
    // 一个真人都没有的房间（纯机器人 / 人都走光了）不值得存
    if (!room.hasHumans()) continue;
    // 真人都掉线很久了 → 遗弃局，不存（见 Room.allHumansIdleFor 的注释）
    if (room.allHumansIdleFor(SNAP_IDLE_DROP_MS)) continue;
    out.push(room.toSnapshot());
  }
  return out;
}

function flushSnapshots() {
  if (snapTimer) { clearTimeout(snapTimer); snapTimer = null; }
  if (!SNAP_ENABLED) return;
  const list = collectSnapshots();
  if (list.length === 0 && snapBusySkips > 0) return;   // 全是动画中间态 → 保留上一份快照
  const r = store.save({ v: SNAPSHOT_VERSION, rooms: list });
  if (!r.ok) console.error('[snapshot] 所有落盘目标都失败了');
}

function scheduleSnapshot() {
  if (!SNAP_ENABLED || snapTimer) return;      // 已经在排队就等它跑，别重复排
  snapTimer = setTimeout(flushSnapshots, SNAP_DEBOUNCE_MS);
}

/** 房间入册。顺手把 sendState 包一层：它是「状态变了」的唯一统一出口，拿它触发落盘最省事 */
function registerRoom(room) {
  rooms.set(room.id, room);
  const orig = room.sendState.bind(room);
  room.sendState = () => { orig(); scheduleSnapshot(); };
  return room;
}

// 清理空房间 + 掉线的大厅玩家
setInterval(() => {
  for (const [code, room] of rooms) {
    room.prune();
    const active = room.players.filter((p) => !p.left);
    const recentlyActive = Date.now() - room.createdAt < 1000 * 60 * 30;
    // 只剩机器人也算空房
    if ((active.length === 0 || !room.hasHumans()) && !recentlyActive) {
      room.clearTimers();
      rooms.delete(code);
    }
  }
}, 30000);

// 兜底心跳：万一某次状态变化没走 sendState（只补了日志之类），也能在 10 秒内落一次盘
setInterval(() => { if (rooms.size) scheduleSnapshot(); }, 10000);

// 发版一般是先 SIGTERM 再收进程；抓住这一下再存一次，把最后几步操作也保住
// （即使被 SIGKILL 硬杀，debounce 落盘也最多只丢半秒）
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    try { flushSnapshots(); } catch (err) { /* 退出路上别再抛了 */ }
    process.exit(0);
  });
}

io.on('connection', (socket) => {
  socket.emit('meta', { board: BOARD, groups: GROUPS, maxPlayers: MAX_PLAYERS });

  let joined = null; // { code, playerId }

  const bind = (room, player) => {
    joined = { code: room.id, playerId: player.id };
    socket.join(room.id);
    player.socketId = socket.id;
    socket.emit('joined', { roomId: room.id, playerId: player.id, token: player.token });
    room.sendState();
  };

  socket.on('room:create', ({ name, emoji, color, token } = {}, cb) => {
    const code = newCode();
    const room = registerRoom(new Room(code, io));
    const { player, error } = room.addPlayer({ name, emoji, color, token });
    if (error) return cb && cb({ error });
    bind(room, player);
    cb && cb({ ok: true, roomId: code, token: player.token });
  });

  socket.on('room:join', ({ roomId, name, emoji, color, token } = {}, cb) => {
    const room = getRoom(roomId);
    if (!room) return cb && cb({ error: '房间不存在，请检查房间号' });

    // 断线重连：token 命中已有玩家
    if (token) {
      const exist = room.players.find((p) => p.token === token && !p.left);
      if (exist) {
        // attachSocket 会把 connected 恢复成 true，并在「正好轮到他」时把回合倒计时补回来
        room.attachSocket(token, socket.id);
        bind(room, exist);
        // restored：这一局是刚从快照里接回来的（服务端刚重启过）→ 客户端给一句更贴切的提示
        return cb && cb({ ok: true, roomId: room.id, token: exist.token, reconnected: true, restored: !!room.restoredFromSnapshot });
      }
    }

    const { player, error } = room.addPlayer({ name, emoji, color, token });
    if (error) return cb && cb({ error });
    bind(room, player);
    cb && cb({ ok: true, roomId: room.id, token: player.token });
  });

  socket.on('room:leave', () => {
    if (!joined) return;
    const room = getRoom(joined.code);
    if (!room) return;
    const result = room.markDisconnected(joined.playerId, true);
    socket.leave(room.id);
    if (result === 'empty') rooms.delete(room.id);
    else room.sendState();
    joined = null;
  });

  socket.on('player:ready', (ready) => withRoom((room) => room.setReady(joined.playerId, !!ready)));
  socket.on('game:start', () => withRoom((room) => room.start(joined.playerId)));
  socket.on('game:restart', () => withRoom((room) => room.restart(joined.playerId)));
  socket.on('player:kick', (targetId) => withRoom((room) => room.kick(joined.playerId, targetId)));
  socket.on('room:addBot', () => withRoom((room) => room.addBot(joined.playerId)));
  socket.on('room:difficulty', (level) => withRoom((room) => room.setDifficulty(joined.playerId, level)));

  // 一键托管：开关自己的 AI 代打
  socket.on('auto', (on) => withRoom((room) => room.setAuto(joined.playerId, !!on)));

  socket.on('game:roll', () => withRoom((room) => room.rollDice(joined.playerId)));
  socket.on('game:buy', () => withRoom((room) => room.buyProperty(joined.playerId)));
  socket.on('game:pass', () => withRoom((room) => room.passProperty(joined.playerId)));

  // 回合改由玩家手动结束：随时可以点，倒计时到点系统兜底
  socket.on('turn:end', () => withRoom((room) => room.manualEndTurn(joined.playerId)));
  socket.on('turn:extend', () => withRoom((room) => room.extendTurn(joined.playerId)));

  // 现金不足时的「筹钱」三件事：自己付清 / 一键凑钱 / 认赔宣告破产
  socket.on('debt:pay', () => withRoom((room) => room.settleDebt(joined.playerId)));
  socket.on('debt:raise', () => withRoom((room) => room.quickRaise(joined.playerId)));
  socket.on('debt:bankrupt', () => withRoom((room) => room.debtBankrupt(joined.playerId)));

  socket.on('jail:pay', () => withRoom((room) => room.payJail(joined.playerId)));
  socket.on('jail:card', () => withRoom((room) => room.useJailCard(joined.playerId)));
  socket.on('jail:roll', () => withRoom((room) => room.rollInJail(joined.playerId)));

  // 🏦 银行：借款 / 还款（随时可办，只有正在结算与「上一笔没还清」会被拒）
  socket.on('bank:loan', (amount) => withRoom((room) => room.borrowLoan(joined.playerId, Number(amount))));
  socket.on('bank:repay', () => withRoom((room) => room.repayLoan(joined.playerId)));

  // 🦈 高利贷：银行面板的第二档 —— 无抵押、40% 一次性、2 个回合内强制结清
  socket.on('bank:shark', (amount) => withRoom((room) => room.borrowShark(joined.playerId, Number(amount))));
  socket.on('shark:repay', () => withRoom((room) => room.repayShark(joined.playerId)));

  // 🎫 游乐场车票：机会卡抽到的库存道具，自己回合掷骰前从个人信息面板使用
  socket.on('park:use', () => withRoom((room) => room.useParkTicket(joined.playerId)));

  // 🎡 游乐场 · 21 点（多人同桌）：入座 / 下注（跟注 / 加价）/ 本把旁观 / 提前开牌 / 要牌 / 停牌 / 再来一把 / 离席
  socket.on('gamble:join', () => withRoom((room) => room.gambleJoin(joined.playerId)));
  socket.on('gamble:bet', (amount) => withRoom((room) => room.gambleBet(joined.playerId, Number(amount))));
  socket.on('gamble:pass', () => withRoom((room) => room.gamblePass(joined.playerId)));
  socket.on('gamble:deal', () => withRoom((room) => room.gambleDeal(joined.playerId)));
  socket.on('gamble:hit', () => withRoom((room) => room.gambleHit(joined.playerId)));
  socket.on('gamble:stand', () => withRoom((room) => room.gambleStand(joined.playerId)));
  socket.on('gamble:next', () => withRoom((room) => room.gambleNext(joined.playerId)));
  socket.on('gamble:leave', () => withRoom((room) => room.gambleLeave(joined.playerId)));
  socket.on('gamble:close', () => withRoom((room) => room.gambleClose(joined.playerId)));
  socket.on('gamble:away', (away) => withRoom((room) => room.gambleAway(joined.playerId, away !== false)));
  socket.on('gamble:extend', () => withRoom((room) => room.gambleExtend(joined.playerId)));

  // 对局模式：classic 免费停车 | casino 游乐场 21 点（房主在大厅切换）
  socket.on('room:mode', (mode) => withRoom((room) => room.setMode(joined.playerId, mode)));

  // 🎛 GM 调试台（GM 版专用，房间内任何人都能操作；传送 / 开桌一律作用于当前回合玩家）
  // gm:dice 可带 targetId：给了就只改该玩家的骰子，不给则改「所有人」的全局设置
  socket.on('gm:dice', ({ d1, d2, lock, targetId } = {}) =>
    withRoom((room) => room.gmSetDice(joined.playerId, { d1, d2, lock, targetId })));
  socket.on('gm:tp', (idx) => withRoom((room) => room.gmTeleport(joined.playerId, Number(idx))));
  socket.on('gm:table', () => withRoom((room) => room.gmOpenTable(joined.playerId)));
  socket.on('gm:deck', (ranks) => withRoom((room) => room.gmSetDeck(joined.playerId, ranks)));

  socket.on('build', (idx) => withRoom((room) => room.build(joined.playerId, Number(idx))));
  socket.on('passBuild', () => withRoom((room) => room.passBuild(joined.playerId)));
  socket.on('sellHouse', (idx) => withRoom((room) => room.sellHouse(joined.playerId, Number(idx))));
  socket.on('mortgage', (idx) => withRoom((room) => room.mortgage(joined.playerId, Number(idx))));
  socket.on('unmortgage', (idx) => withRoom((room) => room.unmortgage(joined.playerId, Number(idx))));

  // 挂牌交易：挂单限自己回合，撤回与成交不限回合
  socket.on('listing:create', ({ idx, price } = {}) =>
    withRoom((room) => room.list(joined.playerId, Number(idx), Number(price))));
  socket.on('listing:cancel', (idx) => withRoom((room) => room.cancelListing(joined.playerId, Number(idx))));
  socket.on('listing:buy', (idx) => withRoom((room) => room.buyListing(joined.playerId, Number(idx))));

  socket.on('chat', (text) => withRoom((room) => room.chat(joined.playerId, text)));
  socket.on('player:tomato', (toId, count) => withRoom((room) => room.throwTomato(joined.playerId, toId, count)));

  function withRoom(fn) {
    if (!joined) return;
    const room = getRoom(joined.code);
    // 房间没了（最常见：服务端刚发版重启，而这个房间不在快照里）→ 必须出声。
    // 以前这里直接 return，玩家的每次点击都被静默吞掉，界面上毫无反应 —— 那就是「卡死」的体感，
    // 而且从日志里完全看不出发生过什么。现在至少给一条提示，客户端也会把人从旧棋盘里请出来。
    if (!room) return socket.emit('toast', '这个房间已经结束了，请回到首页重新开始');
    try {
      fn(room);
    } catch (err) {
      console.error('[room error]', err);
      socket.emit('toast', '操作失败了，请重试');
    }
  }

  socket.on('disconnect', () => {
    if (!joined) return;
    const room = getRoom(joined.code);
    if (!room) return;
    // ⚠️ 只有「这条连接正好是他当前那条」才算掉线。
    //    socket.io 每次重连都是新连接，而旧连接的 disconnect 要等 ping 超时（默认 20 秒）才到 ——
    //    弱网重连 / 切后台 / WiFi↔4G / 同 token 多开时，都会出现「新连接已经 join 完、旧连接的
    //    disconnect 才来」。这时候无脑标掉线，会把一个还好好在线的人打成掉线：界面显示「💤 掉线」、
    //    游乐场等功能失效（isManual 要 connected），连房主身份都会被 hostId 顺延给下一个人。
    if (!room.isCurrentSocket(joined.playerId, socket.id)) return;
    const result = room.markDisconnected(joined.playerId, false);
    if (result === 'empty') {
      room.clearTimers();
      rooms.delete(room.id);
    } else {
      room.sendState();
    }
  });
});

/* 启动先读快照：把上一个进程还在进行的对局重建出来。
   这是「发版不影响对局」最关键的一步 —— 必须赶在 listen 之前跑完（这里是同步的），
   否则客户端一重连上来就可能撞上「房间还不存在」。
   玩家那边不用做任何事：socket 自动重连时会带 token 重新 room:join，attachSocket 把他接回原座位。 */
(function restoreRooms() {
  if (!SNAP_ENABLED) return;
  const snap = store.load(SNAPSHOT_VERSION);
  if (!snap || !snap.rooms.length) return;
  const age = Date.now() - snap.savedAt;
  boot.snapshot = { savedAt: snap.savedAt, ageMs: age, count: snap.rooms.length, from: snap.from };
  if (age > SNAP_MAX_AGE_MS) {
    console.log(`[snapshot] 快照太旧（${Math.round(age / 60000)} 分钟前），不恢复`);
    return;
  }
  for (const s of snap.rooms) {
    try {
      if (!s || s.v !== SNAPSHOT_VERSION) continue;
      const room = registerRoom(Room.fromSnapshot(io, s));
      room.restoredFromSnapshot = true;      // 让重连进来的玩家收到一句「服务端刚更新过，已自动接回」
      room.log('🔄 服务端刚重启过，这一局已自动接回（倒计时补了时）', 'warn');
      room.armAfterRestore();
      boot.restored++;
    } catch (err) {
      console.error('[snapshot] 恢复房间失败', s && s.id, err);
    }
  }
  console.log(`[snapshot] 已恢复 ${boot.restored} 个房间（快照在 ${Math.round(age / 1000)} 秒前）`);
})();

server.listen(PORT, HOST, () => {
  console.log(`\n  🎲 大富翁联机服务器已启动`);
  console.log(`  本机访问:  http://localhost:${PORT}`);
  console.log(`  同一 WiFi 下手机/电脑可用本机 IP 访问`);
  if (SNAP_ENABLED) console.log(`  对局快照: ${store.dirs().join(', ')}${boot.restored ? ` · 已接回 ${boot.restored} 局` : ''}`);
  console.log('');
});
