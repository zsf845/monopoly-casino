/* 一次性 CDP 求值器：把页面里的表达式结果打印出来（用于成本/审计断言，不用截图）
   用法：URL=... EXPR='...' node tools/eval-cdp.js */
const http = require('http');
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const PORT = +(process.env.CDP_PORT || 9334);

const httpGet = (p) => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
    let b = ''; r.on('data', d => (b += d)); r.on('end', () => res(b));
  }).on('error', rej);
});

(async () => {
  const ver = JSON.parse(await httpGet('/json/version'));
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  await new Promise(r => (ws.onopen = r));
  const send = (method, params, sessionId) => new Promise(res => {
    const i = ++id; pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params, sessionId }));
  });

  const t = await send('Target.createTarget', { url: 'about:blank' });
  const a = await send('Target.attachToTarget', { targetId: t.result.targetId, flatten: true });
  const sid = a.result.sessionId;
  await send('Emulation.setDeviceMetricsOverride', { width: +(process.env.CDP_W || 1440), height: +(process.env.CDP_H || 900), deviceScaleFactor: +(process.env.CDP_DPR || 1), mobile: process.env.CDP_MOBILE === '1' }, sid);
  await send('Page.enable', {}, sid);
  await send('Page.navigate', { url: process.env.URL }, sid);
  await wait(2600);
  await send('Runtime.evaluate', { expression: 'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))', awaitPromise: true }, sid);

  const r = await send('Runtime.evaluate', { expression: process.env.EXPR, awaitPromise: true, returnByValue: true }, sid);
  if (r.result.exceptionDetails) {
    console.error('THROW:', r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description);
    process.exit(1);
  }
  console.log(typeof r.result.result.value === 'string' ? r.result.result.value : JSON.stringify(r.result.result.value, null, 2));
  await send('Target.closeTarget', { targetId: t.result.targetId });
  ws.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
