/* 3D 页客户端探针（外部脚本，避免内联脚本被拦时整页失联）
   作用：把页面启动/崩溃/环境信息 POST 到 /api/clientlog，
   手机端黑屏时在电脑上 GET /api/clientlog 就能看到卡在哪一步。
   全程 try/catch，任何失败都不影响主流程。 */
(function () {
  var gl = null, gl2 = null;
  try { gl = !!document.createElement('canvas').getContext('webgl'); } catch (e) { gl = 'ex'; }
  try { gl2 = !!document.createElement('canvas').getContext('webgl2'); } catch (e) { gl2 = 'ex'; }

  function send(kind, msg) {
    try {
      var body = JSON.stringify({
        kind: kind,
        msg: String(msg == null ? '' : msg).slice(0, 560),
        url: location.href,
        ua: navigator.userAgent,
        webgl: gl === true,
        webgl2: gl2 === true,
        cookie: navigator.cookieEnabled
      });
      if (navigator.sendBeacon) navigator.sendBeacon('/api/clientlog', new Blob([body], { type: 'application/json' }));
      else fetch('/api/clientlog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true });
    } catch (e) { /* 上报失败不影响页面 */ }
  }
  window.__B3LOG = send;

  addEventListener('error', function (e) {
    send('error', (e && e.error && e.error.stack) || (e && e.message) || 'unknown');
  });
  addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    send('reject', (r && (r.stack || r.message)) || r);
  });

  send('boot', 'probe.js loaded; webgl=' + gl + ' webgl2=' + gl2);

  /* 看门狗：8 秒还没跑完就再报一次（区分「模块没启动」和「跑到一半崩」） */
  setTimeout(function () {
    if (!window.__MPB_DONE) {
      send('watchdog', 'not done; moduleStarted=' + !!window.__MPB_START +
        ' hud=' + ((document.getElementById('hud') || {}).textContent || ''));
    } else {
      send('done', 'scene ready; dc=' + (window.__MPB && window.__MPB.renderer
        ? window.__MPB.renderer.info.render.calls : '?'));
    }
  }, 8000);
})();
