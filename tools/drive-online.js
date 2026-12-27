/* 线上对局驱动器：在已发布的线上环境开一局 Bot 自动对战，供手机 3D 观战。
   线上托管网关要求带 sharecode 换来的 cookie（__wb_rsc），且拒绝 WebSocket 升级，
   所以这里：① 先用 HTTP 拿 cookie；② socket.io 只走 polling 并带上 Cookie 头。

   用法：node tools/drive-online.js
   产物：stdout 打印 ROOM=<房号>；tmp/drive-state.json 持续落盘快照 */
const fs = require('fs');
const path = require('path');
const { io } = require('socket.io-client');

const BASE = (process.env.DRIVE_BASE || '').trim().replace(/\/+$/, '');
const SC = (process.env.DRIVE_SC || '').trim().replace(/^\?/, '');
if (!BASE || !new URLSearchParams(SC).get('sharecode')) {
  console.error('请设置 DRIVE_BASE 和 DRIVE_SC（格式见 tools/README.md）。');
  process.exit(1);
}
const OUT = path.resolve(__dirname, '../tmp/drive-state.json');
const BOTS = +(process.env.DRIVE_BOTS || 2);

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map((c) => c.split(';')[0]).join('; ');
}

(async () => {
  const res = await fetch(`${BASE}/?${SC}`, { redirect: 'follow' });
  const cookie = cookieFrom(res);
  console.log('cookie:', cookie ? 'got' : 'EMPTY', '| status', res.status);

  const socket = io(BASE, {
    transports: ['polling'],
    extraHeaders: cookie ? { Cookie: cookie } : {},
    reconnectionDelay: 800,
    reconnectionDelayMax: 5000
  });

  let lastLogAt = 0;

  socket.on('connect', () => {
    console.log('connected:', socket.id);
    socket.emit('room:create', { name: '手机观战局', emoji: '🎲', color: '#e24b4a' }, (r) => {
      if (r && r.error) { console.error('create fail:', r.error); process.exit(1); }
      console.log('ROOM=' + r.roomId);
      for (let i = 0; i < BOTS; i++) setTimeout(() => socket.emit('room:addBot'), 500 * (i + 1));
      setTimeout(() => socket.emit('game:start'), 500 * (BOTS + 1));
      setTimeout(() => socket.emit('auto', true), 500 * (BOTS + 1) + 1000);
    });
  });

  socket.on('state', (s) => {
    try {
      fs.mkdirSync(path.dirname(OUT), { recursive: true });
      fs.writeFileSync(OUT, JSON.stringify({ at: Date.now(), base: BASE, state: s }));
      if (Date.now() - lastLogAt > 5000) {
        lastLogAt = Date.now();
        const cur = s.players && s.players[s.turnIndex];
        const last = s.logs && s.logs.length ? s.logs[s.logs.length - 1].text : '';
        console.log(`[state] room=${s.id} round=${s.round} phase=${s.phase} turn=${cur ? cur.name : '?'} log="${last}"`);
      }
    } catch (e) { console.error('dump fail:', e.message); }
  });
  socket.on('connect_error', (e) => console.error('connect_error:', e.message));
  socket.on('disconnect', (r) => console.log('disconnected:', r));
})();

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
