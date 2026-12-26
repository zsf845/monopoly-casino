// Node 22+，专用空白 Chrome CDP 与本地测试服。创建临时房间并注入客户端事件。
const assert = require('node:assert/strict');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const base = 'http://127.0.0.1:' + (process.env.PORT || 3000);
const cdp = 'http://127.0.0.1:' + (process.env.CDP_PORT || 9334);
const tabs = [];

async function open(url) {
  const tab = await (await fetch(cdp + '/json/new?about:blank', { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  tabs.push({ tab, ws });
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (pending.has(msg.id)) pending.get(msg.id)(msg);
    pending.delete(msg.id);
  };
  const send = async (method, params = {}) => {
    const reply = new Promise(resolve => pending.set(++id, resolve));
    ws.send(JSON.stringify({ id, method, params }));
    const { result, error } = await reply;
    if (error) throw Error(error.message);
    return result;
  };
  if (process.env.TOUCH === '1') {
    await send('Emulation.setDeviceMetricsOverride', { width: 430, height: 932, deviceScaleFactor: 2, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  }
  // 同一测试配置重复运行时避免自动回到旧房。
  if (url === base) await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `const originalGet = Storage.prototype.getItem;
      Storage.prototype.getItem = function(key) {
        return key === 'mpg_room' || key === 'mpg_token' ? null : originalGet.call(this, key);
      };`
  });
  await send('Page.navigate', { url });
  async function evaluate(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception.description);
    return r.result.value;
  }
  async function until(test) {
    for (let i = 0; i < 150; i++) {
      if (await evaluate(test)) return;
      await wait(100);
    }
    throw Error('超时 ' + test);
  }
  return { evaluate, until, focus: () => send('Page.bringToFront') };
}

const ready = 'window.__MPB && __MPB.preloadInfo().phase === "ready" && __MPB.preloadInfo().cache.cached === 50 && __MPB.tokenState().actors.length === 2';
const frames = '__MPB.renderer.info.render.frame';
async function sample(page, visible, ms) {
  const start = await page.evaluate(frames);
  await wait(ms);
  const delta = await page.evaluate(frames) - start;
  console.log({ visible, ms, delta });
  assert.equal(visible ? delta > 0 : delta === 0, true);
  assert.equal(await page.evaluate('__MPB.tokenState().raf'), visible);
}

async function run() {
  const main = await open(base);
  const ev = main.evaluate;
  for (const [button, test] of [['btnCreate', 'window.btnCreate && socket.connected'],
    ['btnAddBot', 'S && S.phase === "lobby"'], ['btnStart', 'S.players.length === 2']]) {
    await main.until(test);
    await ev(button + '.click()');
  }
  await main.until('S.phase === "playing" && S.players[S.turnIndex].id === myId && !animating.size');
  const times = await ev(`(async () => {
    const rows = [];
    for (const [playerId, stepMs, path] of [[myId, 300, [1,2,3]], [myId, 300, [2,1,0]],
      [myId, 165, [1,2,3]], [myId, undefined, [2,1,0]], [S.players.find(p => p.isBot).id, 165, [1,2,3]], [myId, -1, [2,1,0]]]) {
      const start = performance.now();
      await socket.listeners('fx')[0]({type:'move', playerId, stepMs, path});
      rows.push([Math.round(performance.now()-start), vpos[playerId]]);
    }
    return rows;
  })()`);
  console.log('2D', times);
  assert.deepEqual(times.map(row => row[1]), [3,0,3,0,3,0]);
  times.forEach(([ms], i) => assert.ok(Math.abs(ms - (i < 2 ? 900 : 495)) < 180));
  await ev('btnBoard3D.click(); btnBoard3D.click()');
  await main.until('window.B3D && V3 && !board3dOn');
  await sample(main, false, 500);
  for (let i = 0; i < 2; i++) {
    await ev('btnBoard3D.click()');
    await main.until(ready);
    await main.until('__MPB.tokenState().actors.every(a => a.state === "idle")');
    await sample(main, true, 500);
    await ev('btnBoard3D.click()');
    await sample(main, false, 2000);
  }
  const watch = await open(base + '/board3d/?room=' + await ev('roomId'));
  await watch.until(ready);
  await main.until('document.hidden');
  await ev('socket.listeners("state")[0]({...S, players:S.players.map(p=>p.id===myId?{...p,pos:7}:p)})');
  await main.focus();
  await main.until('!document.hidden');
  await sample(main, false, 500);
  await ev('btnBoard3D.click()');
  assert.equal(await ev('B3D.state().players.find(p=>p.id===myId).pos'), 7);
  await sample(main, true, 500);
  const human = await ev('myId');
  for (const page of [main, watch]) {
    await page.focus();
    await page.until('!document.hidden');
    const duration = await page.evaluate(`(() => {
      const watch = window.__B3;
      const playerId = ${JSON.stringify(human)};
      (watch ? watch.socket : socket).listeners('fx')[0]({type:'move',playerId,stepMs:300,path:watch?[1,2,3]:[6,5,4]});
      return __MPB.tokenState().motions.find(m=>m.id===playerId).dur;
    })()`);
    console.log('3D', duration);
    assert.equal(duration, 900);
    await sample(page, true, 400);
  }
  await main.until('document.hidden');
  const before = await ev(frames);
  await ev('socket.listeners("state")[0]({...S, players:S.players.map(p=>p.id===myId?{...p,pos:9}:p)})');
  assert.equal(await ev(frames), before);
  await sample(main, false, 1000);
  await main.focus();
  await main.until('!document.hidden');
  await sample(main, true, 500);
  assert.equal(await ev('B3D.state().players.find(p=>p.id===myId).pos'), 9);
  assert.ok(await ev('!__MPB.tokenState().moving.length'));
  console.log(await ev('__MPB.renderStats()'));
}

run().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => {
  for (const { ws, tab } of tabs) {
    ws.close();
    await fetch(cdp + '/json/close/' + tab.id);
  }
});
