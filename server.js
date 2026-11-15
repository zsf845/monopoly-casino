'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Room, MAX_PLAYERS, SNAPSHOT_VERSION } = require('./src/engine');
const { BOARD, GROUPS } = require('./src/board');
const store = require('./src/store');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
/**
 * `/status` 的「看完整房间号」口令（可选）。设了它，访问 `/status?k=口令`（或直接
 * `/api/status?k=口令`）才返回完整房间号；没设 = 这条口子根本不存在，永远是脱敏的。
 * 口令只比长度 + timingSafeEqual，不做日志。
 *
 * 两个来源，环境变量优先：
 *   1. `MP_STATUS_KEY`（本地 / 能配 env 的环境）；
 *   2. `data/status-key.txt`（托管平台配不了 env，把口令写文件里随代码一起发）。
 *      ⚠️ 必须是 `data/` 而不是 `public/` —— `public/` 是静态目录，放那儿等于把口令挂在网上。
 */
const STATUS_KEY = (function () {
  const fromEnv = String(process.env.MP_STATUS_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const s = fs.readFileSync(path.join(__dirname, 'data', 'status-key.txt'), 'utf8').trim();
    if (!s) return '';
    if (s.length > 64 || !/^[\x21-\x7e]+$/.test(s)) {
      console.warn('[status] data/status-key.txt 的口令不合法（只允许可见 ASCII、≤64 字符），已忽略');
      return '';
    }
    return s;
  } catch (err) {
    return '';               // 没有这个文件 = 没配口令，页面永远脱敏
  }
})();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  // ⚠️ pingInterval 必须**短于托管网关的空闲超时**（2026-10-24 实测线上 15.9s 掐断长轮询）。
  //    线上 WebSocket 升级被网关拒（engine.io 回 {code:3,Bad request}），客户端只能长轮询；
  //    长轮询的 GET 要等「有数据」才返回，而 socket.io 默认 25s 才发心跳 —— 15.9s 先被网关掐掉：
  //    浏览器报 524 → socket.io 判定 pollError → 断线重连，于是**每 16 秒卡一下**。
  //    改成 10s 发一次心跳，GET 在 10s 内就带着 ping 正常返回，留 5.9s 余量。
  pingInterval: 10000,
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
/** 房间号脱敏：只留首字符。`/status` 是**公开页面**，完整房间号等于「谁都能照着进你的局」 */
function maskCode(id) {
  const s = String(id || '');
  return s ? s[0] + '•'.repeat(s.length - 1) : '—';
}

/** 口令校验。长度不同直接否（timingSafeEqual 要求等长，且顺手挡掉空口令 / 未配置） */
function statusKeyOk(k) {
  if (!STATUS_KEY) return false;
  const a = Buffer.from(String(k == null ? '' : k));
  const b = Buffer.from(STATUS_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * 给 `/status` 页面用的房间摘要 —— 刻意不含玩家名。
 * `withCode` = 口令通过，才下发明文房间号（默认永远脱敏）。
 * ⛔ 不再有 IP 省份：平台是「EdgeOne → 腾讯云转发 → STGW → 沙箱」多层网关，
 *    客户端真实 IP 在链路上就被覆盖掉了（本机广东 → 判成山东/山西，且同一台机
 *    连续两次请求换一个省），做不出来。详见 .workbuddy/memory 2026-10-21。
 */
function roomBrief(r, withCode) {
  const act = r.players.filter((p) => !p.left);
  const humansLive = act.filter((p) => !p.isBot && p.connected);
  return {
    code: withCode ? r.id : maskCode(r.id),
    phase: r.phase,          // lobby | playing | ended
    mode: r.mode,            // classic | casino
    live: r.hasConnectedHuman(),
    humans: humansLive.length,
    bots: act.filter((p) => p.isBot).length,
    seated: act.length,
  };
}

function statusPayload(withCode) {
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
    list: list.map((r) => roomBrief(r, !!withCode)),  // 房间明细（默认房间号脱敏），给 /status 页面用
    full: !!withCode,           // 页面据此提示「已解锁完整房间号」
    keySet: !!STATUS_KEY,       // 配了口令才提示「可加 ?k=」
    snapEnabled: SNAP_ENABLED,
    boot,                       // 本次启动恢复了几个房间、读的是哪份快照
    snap: SNAP_ENABLED ? store.info() : null,   // 快照落在哪、多新（ageMs=null 表示那个目录还没有文件）
  };
}
/**
 * `/status`：给人看的中文在线情况页（手机友好），每 5 秒自己刷新一次 /api/status。
 * 只想回答一个问题 ——「现在线上有没有人在玩」，所以数据全部脱敏：
 * 房间号只露首字符（配了 `MP_STATUS_KEY` 时可用 `?k=` 看完整），不列玩家名。
 * （`/api/status` 是同一份数据，给脚本用）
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
  .note code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px;
    background:rgba(255,255,255,.07);border-radius:4px;padding:1px 5px;color:#c7d2ea}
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
      <span id="codeNote">每 5 秒自动刷新。<b>房间号只显示首字符</b> —— 这是公开页面，完整房间号会被人拿来直接进你的局。</span><br>
      「进行中对局」只算<b>还有真人在线</b>的局，人已全掉线的归到「遗弃局」。
    </div>
  </div>
<script>
(function () {
  var PH = { lobby: '等待中', playing: '进行中', ended: '已结束' };
  var MD = { classic: '经典版', casino: '游乐场 21 点' };
  // 🔑 口令从地址里读：/status?k=xxx → 请求也跟着带上，服务端才下发明文房间号
  var K = '';
  try { K = new URLSearchParams(location.search).get('k') || ''; } catch (e) { K = ''; }
  function $(id) { return document.getElementById(id); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmt(t) {
    var d = new Date(t);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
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

    $('codeNote').innerHTML = d.full
      ? '已解锁完整房间号（口令有效）—— 带 <code>?k=</code> 的链接别外发。<b>每 5 秒自动刷新。</b>'
      : ('每 5 秒自动刷新。<b>房间号只显示首字符</b> —— 这是公开页面，完整房间号会被人拿来直接进你的局。'
        + (d.keySet ? ' 房主可在地址后加 <code>?k=口令</code> 查看完整。' : ''));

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
          + '<span class="code">' + esc(r.code) + '</span>'
          + '<span class="mid">' + esc(mid) + '</span>'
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
    fetch('/api/status' + (K ? '?k=' + encodeURIComponent(K) : ''), { cache: 'no-store' })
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

app.get('/api/status', (req, res) => res.json(statusPayload(statusKeyOk(req.query.k))));
app.get('/healthz', (req, res) => res.json(statusPayload(false)));   // 探活不需要口令，永远脱敏
app.get('/status', (req, res) => res.type('html').send(statusPage()));

/* ============================================================
   客户端排查日志（手机端黑屏时用）
   页面把错误 / 里程碑 POST 上来，再 GET /api/clientlog 读回。
   纯内存环形缓冲（最多 300 条），重启即清；只收诊断字段，不收业务数据。
   ============================================================ */
const CLIENT_LOGS = [];
app.post('/api/clientlog', express.json({ limit: '32kb' }), (req, res) => {
  const b = req.body || {};
  CLIENT_LOGS.push({
    at: new Date().toISOString(),
    ip: String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').slice(0, 40),
    kind: String(b.kind || '').slice(0, 24),
    msg: String(b.msg || '').slice(0, 600),
    url: String(b.url || '').slice(0, 200),
    ua: String(b.ua || '').slice(0, 200),
    webgl: b.webgl === true,
    webgl2: b.webgl2 === true,
    cookie: b.cookie !== false
  });
  if (CLIENT_LOGS.length > 300) CLIENT_LOGS.shift();
  res.json({ ok: true, n: CLIENT_LOGS.length });
});
app.get('/api/clientlog', (req, res) => res.json(CLIENT_LOGS));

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

/**
 * 没有玩家了 → 把观战者请出去并回收房间（返回是否真的收了）。
 * 不做这一步的后果很具体：服务端把房间删了、观战者的界面还挂在旧棋盘上，
 * 点什么都「查无此房」—— 和之前那种「假死」体感一模一样。
 */
function closeIfDead(room) {
  if (room.players.some((p) => !p.left)) return false;
  room.clearTimers();
  room.closeSpectators('房间已结束，观战席关闭');
  rooms.delete(room.id);
  return true;
}

// 清理空房间 + 掉线的大厅玩家
setInterval(() => {
  for (const [code, room] of rooms) {
    room.prune();
    const active = room.players.filter((p) => !p.left);
    // 一个玩家都没有了 → 立刻收房（顺手把观战席请走，别让他们盯着一局已经不存在的牌局）
    if (active.length === 0) { closeIfDead(room); continue; }
    const recentlyActive = Date.now() - room.createdAt < 1000 * 60 * 30;
    // 只剩机器人也算空房
    if (!room.hasHumans() && !recentlyActive) {
      room.clearTimers();
      room.closeSpectators('房间已结束，观战席关闭');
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

  /**
   * 👀 观战者入驻：**不碰 players**（座次就是 players 的下标，混进去会带偏一切）。
   * `playerId` 仍然下发（= 观战者自己的 id），前端拿它当 `myId` 用，
   * 于是所有 `players.find(id === myId)` 自然落空 —— 这就是「观战视角」的实现方式。
   */
  const bindSpectator = (room, sp) => {
    joined = { code: room.id, spectatorId: sp.id };
    socket.join(room.id);
    sp.socketId = socket.id;
    socket.emit('joined', { roomId: room.id, playerId: sp.id, token: sp.token, spectator: true });
    room.sendState();
  };

  /**
   * 没有玩家了 → 把观战者请出去并回收房间。
   * 不做这一步的话，服务端已经把房间删了、观战者的界面还挂在旧棋盘上，点什么都「查无此房」。
   * （定义在模块作用域，server.js 的清理定时器也要用它）
   */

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
      // 👀 兜底：token 命中观战席 → 按观战接回来。
      //    刷新 / 切后台 / 发版重启后客户端都只发 room:join，不额外加事件 —— 观战身份也走这条路。
      const sp = room.attachSpectator(token, socket.id);
      if (sp) {
        bindSpectator(room, sp);
        return cb && cb({
          ok: true, roomId: room.id, token: sp.token, spectator: true,
          reconnected: true, restored: !!room.restoredFromSnapshot,
        });
      }
    }

    const { player, error } = room.addPlayer({ name, emoji, color, token });
    if (error) {
      // 坐不进去（满员 / 已经开局）→ 直接安排到观战席，别把人挡在门外。
      // 「加入房间」对用户就是「进这个房间」，能不能坐下由房间的状态说了算；
      // 大厅里也随时可以点「👀 观战」主动让座（见 room:spectate）。
      const sp = room.addSpectator({ name, emoji, token });
      if (sp.error) return cb && cb({ error: sp.error });
      bindSpectator(room, sp.spectator);
      return cb && cb({
        ok: true, roomId: room.id, token: sp.spectator.token,
        spectator: true, fallback: error,     // 前端拿这句解释「为什么我进来了却没坐下」
      });
    }
    bind(room, player);
    cb && cb({ ok: true, roomId: room.id, token: player.token });
  });

  /**
   * 👀 观战席：大厅准备阶段、对局中、终局 —— **全程都能加入**（用户口径）。
   * 观战者只有两件事能做：收公共视图、聊天；所有玩法指令被 `withRoom` 的角色守卫挡住。
   */
  socket.on('room:watch', ({ roomId, name, emoji, token } = {}, cb) => {
    const room = getRoom(roomId);
    if (!room) return cb && cb({ error: '房间不存在，请检查房间号' });
    // 重连：同一个 token 再进来 = 挂回原观战席，不重复占位
    if (token) {
      const sp = room.attachSpectator(token, socket.id);
      if (sp) {
        bindSpectator(room, sp);
        return cb && cb({ ok: true, roomId: room.id, token: sp.token, spectator: true, reconnected: true });
      }
    }
    const { spectator, error } = room.addSpectator({ name, emoji, token });
    if (error) return cb && cb({ error });
    bindSpectator(room, spectator);
    cb && cb({ ok: true, roomId: room.id, token: spectator.token, spectator: true });
  });

  /**
   * 🪑 一键入座：观战席 → 玩家席（**只有大厅**能坐，见 `sitDownFromSpectator` 的注释）。
   * 入座后重新 `bind` 一次：`joined` 带新的 playerId（token 不变），前端 `myId` 跟着换，
   * 观战视角立刻变成玩家视角 —— 不用刷新、也不用重新拿链接进房。
   */
  socket.on('room:sit', (_, cb) => {
    // 兼容两种调用：emit('room:sit') / emit('room:sit', cb)
    if (typeof _ === 'function') { cb = _; }
    if (!joined) return cb && cb({ error: '还没进房间' });
    if (!joined.spectatorId) return cb && cb({ error: '你已经坐在玩家席上了' });
    const room = getRoom(joined.code);
    if (!room) return cb && cb({ error: '房间不存在' });
    const { player, error } = room.sitDownFromSpectator(joined.spectatorId);
    if (error) return cb && cb({ error });
    bind(room, player);
    cb && cb({ ok: true, playerId: player.id, token: player.token });
  });

  /**
   * 👀 加入房间之后再选择观战：玩家席 → 观战席（**只有大厅**）。
   * 身份不变（id / token / 昵称 / 头像全沿用），所以前端 `myId` 不用换，
   * 只要把 `joined` 的角色从 playerId 改成 spectatorId —— 玩法指令立刻被 `withRoom` 挡住。
   */
  socket.on('room:spectate', (_, cb) => {
    if (typeof _ === 'function') { cb = _; }
    if (!joined) return cb && cb({ error: '还没进房间' });
    if (joined.spectatorId) return cb && cb({ error: '你已经在观战席上了' });
    const room = getRoom(joined.code);
    if (!room) return cb && cb({ error: '房间不存在' });
    const { spectator, error } = room.standUpToSpectate(joined.playerId);
    if (error) return cb && cb({ error });
    joined = { code: room.id, spectatorId: spectator.id };
    room.sendState();                     // 座位空出来了，其他人要立刻看到
    cb && cb({ ok: true, spectator: true, playerId: spectator.id });
  });

  socket.on('room:leave', () => {
    if (!joined) return;
    const room = getRoom(joined.code);
    if (!room) { joined = null; return; }
    // 👀 观战者离开：直接从观战席摘掉（不参与玩法，不需要像玩家那样留在名单里等托管）
    if (joined.spectatorId) {
      room.markSpectatorDisconnected(joined.spectatorId, true);
      socket.leave(room.id);
      if (!closeIfDead(room)) room.sendState();
      joined = null;
      return;
    }
    const result = room.markDisconnected(joined.playerId, true);
    socket.leave(room.id);
    if (result === 'empty') closeIfDead(room);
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

  // 🏛 地标凭证：机会卡抽到的库存道具，自己回合内对**任意一块自有地块**使用（每张 ×2，可无限叠加）
  socket.on('landmark:use', (idx) => withRoom((room) => room.useLandmarkCard(joined.playerId, Number(idx))));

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

  // 🎡 游乐场 · 选项目（踩中第 20 格后挑 21 点 / 德州扑克）
  socket.on('casino:pick', (game, cap) => withRoom((room) => room.pickCasino(joined.playerId, game, cap)));

  // 🃏 游乐场 · 德州扑克：入座 / 弃牌 / 过牌 / 跟注 / 加注（amount=本轮要投到的总额）/ 全下 / 下一手 / 离席 / 散场
  socket.on('poker:buyin', () => withRoom((room) => room.pokerBuyInOpen(joined.playerId)));
  socket.on('poker:buyin:cancel', () => withRoom((room) => room.pokerBuyInCancel(joined.playerId)));
  socket.on('poker:join', (amount) => withRoom((room) => room.pokerJoin(joined.playerId, amount)));
  socket.on('poker:fold', () => withRoom((room) => room.pokerAction(joined.playerId, 'fold')));
  socket.on('poker:check', () => withRoom((room) => room.pokerAction(joined.playerId, 'check')));
  socket.on('poker:call', () => withRoom((room) => room.pokerAction(joined.playerId, 'call')));
  socket.on('poker:raise', (amount) => withRoom((room) => room.pokerAction(joined.playerId, 'raise', Number(amount))));
  socket.on('poker:allin', () => withRoom((room) => room.pokerAction(joined.playerId, 'allin')));
  socket.on('poker:extend', () => withRoom((room) => room.pokerExtend(joined.playerId)));
  // 回棋盘筹钱 / 回牌桌：和 21 点的 gamble:away 同构（座位留着，筹好了回来接着打）
  socket.on('poker:away', (away) => withRoom((room) => room.pokerAway(joined.playerId, away)));
  // 本手观战 / 参战：对标 21 点的 gamble:pass（座位留着，只是这一手不下注）
  socket.on('poker:sitout', (on) => withRoom((room) => room.pokerSitOut(joined.playerId, on)));
  // ♠ 下把参战 / 👀 下把继续观战：本手已经发牌时不插人，只把人排到下一手
  socket.on('poker:confirm', (on) => withRoom((room) => room.pokerConfirm(joined.playerId, on !== false)));
  socket.on('poker:begin', () => withRoom((room) => room.pokerBegin(joined.playerId)));
  socket.on('poker:next', () => withRoom((room) => room.pokerNextHand(joined.playerId)));
  socket.on('poker:leave', () => withRoom((room) => room.pokerLeave(joined.playerId)));
  socket.on('poker:close', () => withRoom((room) => room.pokerClose(joined.playerId)));

  // 对局模式：classic 免费停车 | casino 游乐场（21 点 / 德州扑克）
  socket.on('room:mode', (mode) => withRoom((room) => room.setMode(joined.playerId, mode)));

  // 🎛 GM 调试台（GM 版专用，房间内任何人都能操作；传送一律作用于当前回合玩家）
  // 👀 **观战者也能用**（用户 2026-10-21 口径）：观战席没有 playerId，给一个只有 name 的
  //    伪身份去写战报，绝不参与资金 / 产权判定。所以这几个事件都放行 allowWatch。
  const gmActor = (room) => {
    if (!joined.spectatorId) return null;
    const sp = room.getSpectator(joined.spectatorId);
    return { name: sp ? `👀 ${sp.name}` : '👀 观战者' };
  };
  const gmRoom = (fn) => withRoom((room) => fn(room, gmActor(room)), { allowWatch: true });

  // gm:dice 可带 targetId：给了就只改该玩家的骰子，不给则改「所有人」的全局设置
  socket.on('gm:dice', ({ d1, d2, lock, targetId } = {}) =>
    gmRoom((room, who) => room.gmSetDice(joined.playerId, { d1, d2, lock, targetId }, who)));
  socket.on('gm:tp', (idx) => gmRoom((room, who) => room.gmTeleport(joined.playerId, Number(idx), who)));
  socket.on('gm:deck', (ranks) => gmRoom((room, who) => room.gmSetDeck(joined.playerId, ranks, who)));
  // gm:item 发道具：{ kind: 'ticket'|'landmark', count: ±n, targetId }；不给 targetId 则发给当前回合玩家
  socket.on('gm:item', ({ kind, count, targetId } = {}) =>
    gmRoom((room, who) => room.gmGrantItem(joined.playerId, { kind, count, targetId }, who)));
  // gm:money 加钱：{ amount: ±n, targetId }；amount 为负即扣钱，不给 targetId 则给当前回合玩家
  socket.on('gm:money', ({ amount, targetId } = {}) =>
    gmRoom((room, who) => room.gmAdjustMoney(joined.playerId, { amount, targetId }, who)));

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

  // 🎫 车票挂牌：挂单限自己回合，撤回与成交不限回合（与地皮同一套口径）
  socket.on('ticket:list', (price) => withRoom((room) => room.ticketList(joined.playerId, Number(price))));
  socket.on('ticket:cancel', () => withRoom((room) => room.ticketCancel(joined.playerId)));
  socket.on('ticket:buy', (sellerId) => withRoom((room) => room.ticketBuy(joined.playerId, String(sellerId))));

  // 🏛 地标凭证挂牌：与车票完全同构（挂单限自己回合，撤回与成交不限回合）
  socket.on('landmark:list', (price) => withRoom((room) => room.landmarkList(joined.playerId, Number(price))));
  socket.on('landmark:cancel', () => withRoom((room) => room.landmarkCancel(joined.playerId)));
  socket.on('landmark:buy', (sellerId) => withRoom((room) => room.landmarkBuy(joined.playerId, String(sellerId))));

  // 🔨 拍卖场：开拍限自己回合，出价与撤拍不限回合（与挂牌同一套口径）
  socket.on('auction:start', ({ kind, idx, start } = {}) =>
    withRoom((room) => room.startAuction(joined.playerId, String(kind), { idx: Number(idx), start: Number(start) })));
  socket.on('auction:bid', (amount) => withRoom((room) => room.auctionBid(joined.playerId, Number(amount))));
  socket.on('auction:cancel', () => withRoom((room) => room.auctionCancel(joined.playerId)));

  // 🤝 私下交易：15s 邀请 → 双栏上架 → 双方锁定 → 原子结算
  //    不限回合（双方同意即成交），时间边界由「参与者自己的回合结束」兜底
  socket.on('trade:invite', (toId) => withRoom((room) => room.tradeInvite(joined.playerId, String(toId))));
  socket.on('trade:reply', (accept) => withRoom((room) => room.tradeReply(joined.playerId, accept !== false)));
  socket.on('trade:set', (side) => withRoom((room) => room.tradeSet(joined.playerId, side || {})));
  socket.on('trade:lock', (on) => withRoom((room) => room.tradeLock(joined.playerId, on !== false)));
  socket.on('trade:cancel', () => withRoom((room) => room.tradeCancel(joined.playerId)));
  // 交易窗关掉 / 刷新页面后重新拉开：清单不在 state 里，必须让服务端补推一份
  socket.on('trade:sync', () => withRoom((room) => room.pushTrade(joined.playerId)));

  // 观战者也能发言（用户口径）：消息带 `watch: true`，前端会加 👀 标识
  socket.on('chat', (text) =>
    withRoom((room) => room.chat(joined.spectatorId || joined.playerId, text), { allowWatch: true }));
  socket.on('player:tomato', (toId, count) => withRoom((room) => room.throwTomato(joined.playerId, toId, count)));

  socket.on('player:rose', (toId, count) => withRoom((room) => room.throwRose(joined.playerId, toId, count)));

  function withRoom(fn, { allowWatch = false } = {}) {
    if (!joined) return;
    const room = getRoom(joined.code);
    // 房间没了（最常见：服务端刚发版重启，而这个房间不在快照里）→ 必须出声。
    // 以前这里直接 return，玩家的每次点击都被静默吞掉，界面上毫无反应 —— 那就是「卡死」的体感，
    // 而且从日志里完全看不出发生过什么。现在至少给一条提示，客户端也会把人从旧棋盘里请出来。
    if (!room) return socket.emit('toast', '这个房间已经结束了，请回到首页重新开始');
    // 👀 观战者只能看和说：所有玩法指令一律拒绝（2 秒内只提示一次，连点不会刷屏）。
    //    下面每个方法其实也会因为 getPlayer(undefined) 落空而 return，但那是「碰巧安全」——
    //    显式挡在这里，将来新加方法时不会忘记守卫。聊天走 withRoom(fn, { allowWatch: true })。
    if (joined.spectatorId && !allowWatch) {
      const now = Date.now();
      if (now - (socket.watchToastAt || 0) > 2000) {
        socket.watchToastAt = now;
        socket.emit('toast', '👀 观战中只能看，不能操作');
      }
      return;
    }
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
    // 👀 观战者掉线：只标掉线，等 prune() 90 秒后清；人回来照样接得上
    if (joined.spectatorId) {
      const sp = room.getSpectator(joined.spectatorId);
      if (sp && sp.socketId === socket.id) room.markSpectatorDisconnected(joined.spectatorId, false);
      return;
    }
    // ⚠️ 只有「这条连接正好是他当前那条」才算掉线。
    //    socket.io 每次重连都是新连接，而旧连接的 disconnect 要等 ping 超时（默认 20 秒）才到 ——
    //    弱网重连 / 切后台 / WiFi↔4G / 同 token 多开时，都会出现「新连接已经 join 完、旧连接的
    //    disconnect 才来」。这时候无脑标掉线，会把一个还好好在线的人打成掉线：界面显示「💤 掉线」、
    //    游乐场等功能失效（isManual 要 connected），连房主身份都会被 hostId 顺延给下一个人。
    if (!room.isCurrentSocket(joined.playerId, socket.id)) return;
    const result = room.markDisconnected(joined.playerId, false);
    if (result === 'empty') {
      closeIfDead(room);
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
