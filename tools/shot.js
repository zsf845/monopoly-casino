/* 真视口截图（CDP 设备模拟 + screencast 强制产帧）
   前置：chrome --headless=new --remote-debugging-port=9334 --user-data-dir=/tmp/cdp-shot2
   用法：SHOT_W=390 SHOT_H=844 SHOT_DPR=3 SHOT_URL=http://127.0.0.1:8101/preview-model-contract.html \
         SHOT_EVAL="__MP3D.view().d=5;__MP3D.renderNow()" SHOT_OUT=docs/shots/phone.png node .workbuddy/shot.js

   ⚠️ 两个必须记住的坑：
   1. headless=new 不主动产帧 → 不启 screencast 时 captureScreenshot 拿到的是 EVAL 之前的旧帧；
   2. screencast 帧必须 Page.screencastFrameAck，否则只出第一帧就停（照样是旧帧）。
   所以本脚本直接使用 screencast 帧数据当截图，不用 captureScreenshot。 */
const fs = require('fs');
const http = require('http');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = process.env.CDP_PORT || 9334;

const httpGet = (path) => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: PORT, path }, (r) => {
    let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => res(b));
  }).on('error', rej);
});

(async () => {
  const W = +(process.env.SHOT_W || 390);
  const H = +(process.env.SHOT_H || 844);
  const DPR = +(process.env.SHOT_DPR || 3);
  const URL = process.env.SHOT_URL || 'http://127.0.0.1:8101/preview-model-contract.html';
  const OUT = process.env.SHOT_OUT || `docs/shots/shot-${W}x${H}.png`;
  const MOBILE = process.env.SHOT_MOBILE !== '0' && W < 700;

  const ver = JSON.parse(await httpGet('/json/version'));
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  let lastFrame = null, waiters = [];
  let send = () => {};
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Page.screencastFrame') {
      lastFrame = Buffer.from(m.params.data, 'base64');
      send('Page.screencastFrameAck', { sessionId: m.params.sessionId }, m.sessionId);  // 不 ack 只出第一帧
      const w = waiters; waiters = [];
      w.forEach((r) => r(lastFrame));
    }
  };
  await new Promise((r) => (ws.onopen = r));
  send = (method, params, sessionId) => new Promise((res) => {
    const i = ++id; pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params, sessionId }));
  });

  const t = await send('Target.createTarget', { url: 'about:blank' });
  const a = await send('Target.attachToTarget', { targetId: t.result.targetId, flatten: true });
  const sid = a.result.sessionId;

  await send('Emulation.setDeviceMetricsOverride', {
    width: W, height: H, deviceScaleFactor: DPR, mobile: MOBILE,
  }, sid);
  await send('Page.enable', {}, sid);
  await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 }, sid);
  await send('Page.navigate', { url: URL }, sid);
  await wait(2600);
  await send('Runtime.evaluate', { expression: 'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))', awaitPromise: true }, sid);
  await wait(400);

  if (process.env.SHOT_EVAL) {
    const ev = await send('Runtime.evaluate', { expression: process.env.SHOT_EVAL, awaitPromise: true }, sid);
    if (ev.result.exceptionDetails) throw new Error('SHOT_EVAL throw: ' + (ev.result.exceptionDetails.exception?.description || ev.result.exceptionDetails.text));
    await wait(300);
  }

  const frame = await Promise.race([
    new Promise((r) => waiters.push(r)),
    wait(2500).then(() => null),
  ]);
  fs.writeFileSync(OUT, frame || lastFrame);

  const info = await send('Runtime.evaluate', {
    expression: 'JSON.stringify({iw:innerWidth,ih:innerHeight,dpr:devicePixelRatio})',
    returnByValue: true,
  }, sid);
  console.log(OUT, (frame || lastFrame).length, info.result.result.value);
  await send('Page.stopScreencast', {}, sid);
  ws.close();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
