'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Room, MAX_PLAYERS } = require('./src/engine');
const { BOARD, GROUPS } = require('./src/board');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingTimeout: 20000
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/healthz', (req, res) => res.json({ ok: true, rooms: rooms.size }));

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
    const room = new Room(code, io);
    rooms.set(code, room);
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
        return cb && cb({ ok: true, roomId: room.id, token: exist.token, reconnected: true });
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
    if (!room) return;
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
    const result = room.markDisconnected(joined.playerId, false);
    if (result === 'empty') {
      room.clearTimers();
      rooms.delete(room.id);
    } else {
      room.sendState();
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`\n  🎲 大富翁联机服务器已启动`);
  console.log(`  本机访问:  http://localhost:${PORT}`);
  console.log(`  同一 WiFi 下手机/电脑可用本机 IP 访问\n`);
});
