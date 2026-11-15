/* 对局驱动器：用 socket.io-client 开真实房间 + Bot + 开局 + 托管。
   无人值守跑一局，给 board3d 观战页的 CDP 断言当「后端真值源」。

   用法：node .workbuddy/sim/drive-room.js
   产物：stdout 打印 ROOM=<房号>（bash 用 grep 取）
         .workbuddy/tmp/drive-state.json  持续落盘最新后端快照
   进程保持运行（后台任务），杀掉即结束对局。 */
const fs = require('fs');
const path = require('path');
const { io } = require('socket.io-client');

const URL = process.env.DRIVE_URL || 'http://localhost:3000';
const OUT = path.resolve(__dirname, '../tmp/drive-state.json');
const BOTS = +(process.env.DRIVE_BOTS || 2);

const socket = io(URL, { reconnectionDelay: 600, reconnectionDelayMax: 4000 });
let lastLogAt = 0;

socket.on('connect', () => {
  console.log('connected:', socket.id);
  socket.emit('room:create', { name: '驱动器', emoji: '🤖', color: '#e24b4a' }, (res) => {
    if (res && res.error) { console.error('create fail:', res.error); process.exit(1); }
    console.log('ROOM=' + res.roomId);

    /* ⚠ server.js 的 room:addBot / game:start / auto 都没有 cb —— 不能用 ack 回调串行，
       只能按时序发；间隔 400ms 足够服务端把上一条处理完。 */
    for (let i = 0; i < BOTS; i++) setTimeout(() => socket.emit('room:addBot'), 400 * (i + 1));
    setTimeout(() => socket.emit('game:start'), 400 * (BOTS + 1));
    setTimeout(() => socket.emit('auto', true), 400 * (BOTS + 1) + 800);   // 开局后房主托管
  });
});

socket.on('joined', (j) => console.log('joined:', JSON.stringify(j)));

socket.on('state', (s) => {
  try {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({ at: Date.now(), state: s }));
    if (Date.now() - lastLogAt > 4000) {
      lastLogAt = Date.now();
      const cur = s.players && s.players[s.turnIndex];
      const last = s.logs && s.logs.length ? s.logs[s.logs.length - 1].text : '';
      console.log(`[state] round=${s.round} turn=${cur ? cur.name : '?'} log="${last}"`);
    }
  } catch (e) { console.error('dump fail:', e.message); }
});

socket.on('toast', (t) => console.log('[toast]', t));
socket.on('log', (l) => console.log('[log]', l.text));
socket.on('disconnect', () => console.log('disconnected'));
socket.on('connect_error', (e) => console.error('connect_error:', e.message));

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
