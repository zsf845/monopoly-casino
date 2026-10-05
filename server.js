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
/**
 * 健康检查 / 自检。
 *
 * ⚠️ 线上 `/healthz` 被托管平台自己截走了（返回 `{"msg":"Health Checked","data":"Pod alive"}`，
 * 请求根本到不了应用）—— 所以**对外的那个路径必须是 `/api/status`**；`/healthz` 只在本地跑
 * 测试时有用（本地没有平台拦截）。两个路径返回同一份内容。
 *
 * 发布前先看一眼 `playing` / `humans`：>0 就说明有对局正在进行，这一发会打断它们。
 */
function statusPayload() {
  const list = [...rooms.values()];
  const playing = list.filter((r) => r.phase === 'playing');
  const humans = playing.reduce((n, r) => n + r.players.filter((p) => !p.left && !p.isBot).length, 0);
  return { ok: true, rooms: list.length, playing: playing.length, humans };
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

  // 🦈 高利贷：银行面板的第二档 —— 无抵押、40% 一次性、2 个回合内强制结清
  socket.on('bank:shark', (amount) => withRoom((room) => room.borrowShark(joined.playerId, Number(amount))));
  socket.on('shark:repay', () => withRoom((room) => room.repayShark(joined.playerId)));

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

  socket.on('player:rose', (toId, count) => withRoom((room) => room.throwRose(joined.playerId, toId, count)));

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

server.listen(PORT, HOST, () => {
  console.log(`\n  🎲 大富翁联机服务器已启动`);
  console.log(`  本机访问:  http://localhost:${PORT}`);
  console.log(`  同一 WiFi 下手机/电脑可用本机 IP 访问\n`);
});
