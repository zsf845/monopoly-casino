/* 断言：3D 观战页的 state 与后端权威快照逐格/逐玩家一致。
   形态 1（推荐，同页同瞬间，无时序差）：
     client = eval-cdp 抓的 {raw, state, dc, tri, ...}，raw = __B3.lastRaw（服务端原快照）
   形态 2（跨进程，需两份几乎同时的抓取）：
     node compare-3d-state.js backend.json client.json
     backend = drive-room.js 落盘 {at, state}，client = {state: ...} */
const fs = require('fs');

const cli = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const backend = cli.raw || JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).state;
const client = { state: cli.state || cli };

const pick = (c) => ({
  owner: c.owner == null ? null : c.owner,
  houses: c.houses | 0,
  landmark: c.landmark | 0,
  mortgaged: !!c.mortgaged,
});
const projB = backend.board.map(pick);
const projC = client.state.board.map(pick);

const fails = [];
if (projB.length !== 40 || projC.length !== 40) fails.push(`board 长度 ${projB.length}/${projC.length}`);
let boardDiff = 0;
for (let i = 0; i < 40; i++) {
  if (JSON.stringify(projB[i]) !== JSON.stringify(projC[i])) { boardDiff++; fails.push(`格 ${i}: 后端=${JSON.stringify(projB[i])} 3D=${JSON.stringify(projC[i])}`); }
}

const pk = (p) => ({ id: p.id, name: p.name, color: p.color, pos: p.pos | 0 });
const pb = backend.players.map(pk), pc = client.state.players.map(pk);
if (JSON.stringify(pb) !== JSON.stringify(pc)) fails.push(`players 不一致:\n  后端=${JSON.stringify(pb)}\n  3D  =${JSON.stringify(pc)}`);

const ok = fails.length === 0;
console.log(JSON.stringify({
  ok, boardDiff, rooms: { backend: backend.id, client: cli.raw ? '同页 raw 快照（无时序差）' : 'n/a' },
  round: String(backend.round) + (cli.bar && cli.bar.includes('回合') ? '（bar 同步）' : ''),
  owned: projC.filter(c => c.owner).length,
  pos: pc.map(p => p.pos).join(','),
  dc: cli.dc ?? null, tri: cli.tri ?? null,
  lagMs: cli.lastStateAt ? Date.now() - cli.lastStateAt : null,
  fails: fails.slice(0, 6),
}, null, 1));
process.exit(ok ? 0 : 1);
