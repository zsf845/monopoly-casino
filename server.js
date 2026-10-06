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
/** 房间号脱敏：只留首字符。`/status` 是**公开页面**，完整房间号等于「谁都能照着进你的局」 */
function maskCode(id) {
  const s = String(id || '');
  return s ? s[0] + '•'.repeat(s.length - 1) : '—';
}

/** 给 `/status` 页面用的房间摘要 —— 刻意不含玩家名、不含完整房间号 */
function roomBrief(r) {
  const act = r.players.filter((p) => !p.left);
  return {
    code: maskCode(r.id),
    phase: r.phase,          // lobby | playing | ended
    mode: r.mode,            // classic | casino
    live: r.hasConnectedHuman(),
    humans: act.filter((p) => !p.isBot && p.connected).length,
    bots: act.filter((p) => p.isBot).length,
    seated: act.length,
  };
}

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
    list: list.map(roomBrief),  // 房间明细（房间号已脱敏），给 /status 页面用
  };
}
/**
 * `/status`：给人看的中文在线情况页（手机友好），每 5 秒自己刷新一次 /api/status。
 * 只想回答一个问题 ——「现在线上有没有人在玩」，所以数据全部脱敏：
 * 房间号只露首字符、不列玩家名。（`/api/status` 仍是给脚本用的 JSON 原样接口）
 */
function statusPage() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>在线情况 · 地产大亨</title>
<style>
  :root{
    --bg-0:#070b16; --panel:rgba(255,255,255,.045); --line:rgba(255,255,255,.09);
    --text:#eaeffb; --muted:#8fa0c0; --gold:#f5c451; --good:#34d399; --bad:#fb7185;
    --font:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
  }
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  html,body{margin:0;padding:0;min-height:100%}
  body{
    font-family:var(--font);color:var(--text);background:var(--bg-0);
    background-image:radial-gradient(900px 520px at 15% -10%,rgba(108,124,255,.20),transparent 62%),
                     radial-gradient(700px 420px at 100% 0%,rgba(245,196,81,.08),transparent 60%);
    padding:20px 16px 40px;-webkit-font-smoothing:antialiased;overflow-x:hidden;
  }
  .wrap{max-width:520px;margin:0 auto}
  header{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:16px}
  h1{font-size:20px;font-weight:800;margin:0;letter-spacing:.5px}
  .stamp{font-size:12px;color:var(--muted);white-space:nowrap}
  .hero{display:flex;align-items:center;gap:12px;padding:18px;border-radius:16px;
    background:var(--panel);border:1px solid var(--line);margin-bottom:12px}
  .dot{width:12px;height:12px;border-radius:50%;flex:0 0 auto;background:rgba(255,255,255,.22)}
  .hero.on .dot{background:var(--good);box-shadow:0 0 0 5px rgba(52,211,153,.16)}
  .hero-t{font-size:23px;font-weight:800;line-height:1.25}
  .hero-s{font-size:12.5px;color:var(--muted);margin-top:3px}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:18px}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px 14px}
  .card .k{font-size:12px;color:var(--muted);margin-bottom:6px}
  .card .v{font-size:22px;font-weight:800}
  .v.gold{color:var(--gold)} .v.good{color:var(--good)} .v.muted{color:var(--muted)}
  .sec{font-size:13px;color:var(--muted);margin:0 0 8px;letter-spacing:.5px}
  .list{display:flex;flex-direction:column;gap:8px}
  .row{display:flex;align-items:center;gap:10px;padding:11px 14px;border-radius:13px;
    background:var(--panel);border:1px solid var(--line);overflow:hidden}
  .row .code{font-weight:800;letter-spacing:1px;font-size:15px;flex:0 0 auto}
  .row .mid{flex:1 1 auto;min-width:0;font-size:12.5px;color:var(--muted);
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .row .n{font-size:13px;font-weight:700;white-space:nowrap;flex:0 0 auto}
  .empty{padding:16px;text-align:center;color:var(--muted);font-size:13px;
    background:var(--panel);border:1px dashed var(--line);border-radius:13px}
  .more{font-size:12px;color:var(--muted);padding:2px 2px 0}
  .note{margin-top:18px;font-size:11.5px;line-height:1.7;color:var(--muted)}
  .note b{color:#c7d2ea}
  .err{color:var(--bad)}
</style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>在线情况</h1>
      <div class="stamp" id="stamp">读取中…</div>
    </header>

    <div class="hero" id="hero">
      <span class="dot"></span>
      <div>
        <div class="hero-t" id="heroT">读取中…</div>
        <div class="hero-s" id="heroS">正在获取线上数据</div>
      </div>
    </div>

    <div class="grid">
      <div class="card"><div class="k">在线真人</div><div class="v muted" id="mHumans">—</div></div>
      <div class="card"><div class="k">进行中对局</div><div class="v muted" id="mPlaying">—</div></div>
      <div class="card"><div class="k">房间总数</div><div class="v muted" id="mRooms">—</div></div>
      <div class="card"><div class="k">遗弃局（无人）</div><div class="v muted" id="mIdle">—</div></div>
    </div>

    <p class="sec">房间明细</p>
    <div class="list" id="list"><div class="empty">读取中…</div></div>

    <div class="note">
      每 5 秒自动刷新。<b>房间号只显示首字符</b> —— 这是公开页面，完整房间号会被人拿来直接进你的局。<br>
      「进行中对局」只算<b>还有真人在线</b>的局，人已全掉线的归到「遗弃局」。
    </div>
  </div>
<script>
(function () {
  var PH = { lobby: '等待中', playing: '进行中', ended: '已结束' };
  var MD = { classic: '经典版', casino: '游乐场 21 点' };
  function $(id) { return document.getElementById(id); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmt(t) {
    var d = new Date(t);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function render(d) {
    var on = d.playing > 0;
    $('hero').className = 'hero' + (on ? ' on' : '');
    $('heroT').textContent = on ? (d.humans + ' 人在玩') : '当前无人在玩';
    $('heroS').textContent = on
      ? ('正在进行 ' + d.playing + ' 局 · 在线真人 ' + d.humans + ' 人')
      : (d.rooms ? ('内存里还有 ' + d.rooms + ' 个房间，但没人在线') : '线上空无一人');

    $('mHumans').textContent = d.humans;
    $('mPlaying').textContent = d.playing;
    $('mRooms').textContent = d.rooms;
    $('mIdle').textContent = d.idleGames;
    $('mHumans').className = 'v ' + (d.humans ? 'good' : 'muted');
    $('mPlaying').className = 'v ' + (d.playing ? 'gold' : 'muted');

    var all = d.list || [];
    // 只列「还有真人在线」的房间 —— 纯机器人 / 人都跑光的局对「有没有人在玩」没意义
    var rows = all.filter(function (r) { return r.live; });
    var others = all.length - rows.length;
    var box = $('list');
    if (!rows.length) {
      box.innerHTML = '<div class="empty">当前没有在线真人'
        + (others ? '（另有 ' + others + ' 个房间是空的或已断线）' : '') + '。</div>';
    } else {
      box.innerHTML = rows.map(function (r) {
        // 关键信息在前（进行中 / 房间类型 / 真人几个），长了也无所谓 —— .mid 会自己收
        var mid = (PH[r.phase] || r.phase) + ' · ' + (MD[r.mode] || r.mode || '')
          + (r.bots ? ' · 含 ' + r.bots + ' 机器人' : '');
        return '<div class="row">'
          + '<span class="code">' + r.code + '</span>'
          + '<span class="mid">' + mid + '</span>'
          + '<span class="n">' + r.humans + ' 人</span>'
          + '</div>';
      }).join('') + (others
        ? '<div class="more">另有 ' + others + ' 个房间没有在线真人（断线或空房）</div>'
        : '');
    }
    $('stamp').className = 'stamp';
    $('stamp').textContent = '更新于 ' + fmt(Date.now());
  }

  function tick() {
    fetch('/api/status', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(render)
      .catch(function () {
        $('stamp').className = 'stamp err';
        $('stamp').textContent = '读取失败，重试中…';
      });
  }
  tick();
  setInterval(tick, 5000);
})();
</script>
</body>
</html>`;
}

app.get('/api/status', (req, res) => res.json(statusPayload()));
app.get('/healthz', (req, res) => res.json(statusPayload()));
app.get('/status', (req, res) => res.type('html').send(statusPage()));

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
