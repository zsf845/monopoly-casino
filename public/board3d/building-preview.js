import { skylinePoints } from './central-manifest.js';
import { cityStreetView } from './city-views.js';
import { setDistrictSourceReader, districtStatus, retryDistrictAssets } from './district-assets.js';
import { embeddedGlb } from './glb-assets.js';

const el = id => document.getElementById(id);
if (document.querySelector('script[data-district]')) {
  setDistrictSourceReader(key => {
    const bytes = embeddedGlb(key);
    if (!bytes) throw new Error('缺少内嵌建筑 ' + key);
    return bytes;
  });
}

import('./view3d.js?v=31').then(start).catch(error => {
  el('loaded').textContent = '棋盘未启动';
  el('result').textContent = '请用支持 WebGL 2 的浏览器打开此文件。';
  console.error('[board3d] 建筑预览启动失败', error);
});

function start({ B3D: board, tiles, GROUPS, renderer }) {
  const stage = el('stage'), loaded = el('loaded'), result = el('result'), run = el('run');
  const metrics = el('metrics'), focus = el('focus'), retry = el('retry');
  const walk = el('walk'), pawnId = 'preview-doubao';
  const street = el('city-view');
  const angle = el('pawn-angle'), pawnAngles = { 'three-quarter': .81, front: 0, side: Math.PI/2 };
  let showPawn = location.hash === '#doubao' || new URLSearchParams(location.search).get('pawn') === '1';
  const lotTiles = tiles.filter(t => t.data.g);
  const groups = [...new Set(lotTiles.map(t => t.data.g))];
  const models = window.MP3DModels.Models;
  const names = ['未建地块','单栋低宅','双栋低宅','单栋高楼','双栋高楼','地段旅馆'];
  const buttons = [...document.querySelectorAll('[data-level]')];
  const hint = '轻点建筑看近景 · 单指旋转，双指缩放';
  let level = 1, selected = null, benchmark = null, animation = 0, message = '';
  let lastFrame = -1, recent = [], calibrated = false, calibrationStarted = false;

  board.mount(stage);
  board.camFreeze();
  const sample = board.state();
  sample.players = [{id:pawnId, name:'豆包', pos:8, color:'#e0525d'}];
  board.setState(sample);
  function cameraFov(degrees) {
    board.cam.fov = degrees;
    board.cam.updateProjectionMatrix();
  }
  const overviewYaw = .41;
  function overview(az = overviewYaw) {
    const aspect = stage.clientWidth / Math.max(1,stage.clientHeight);
    const elv = aspect < 1 ? 1.00 : aspect > 2 ? .70 : .77;
    const tan = Math.tan(20 * Math.PI / 180) / Math.min(1, aspect);
    const fov = 2 * Math.atan(tan) * 180 / Math.PI;
    const ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(elv), se = Math.sin(elv);
    // Fit the board, its name plates and rooftops inside both axes at this yaw.
    const ty = .50;
    let left = -Infinity, right = Infinity, bottom = -Infinity, top = Infinity;
    const mx = tan*aspect*.96, my = tan*.95;
    const limits = skylinePoints.slice();
    for (const x of [-6.14,6.14]) for (const z of [-6.14,6.14]) for (const y of [-.02,1.83]) limits.push([x,y,z]);
    for (const [x,y,z] of limits) {
      const depth = x * sa * ce + (y-ty) * se + z * ca * ce;
      const u = x*ca-z*sa, v = -x*sa*se + (y-ty)*ce - z*ca*se;
      left = Math.max(left,u+mx*depth); right = Math.min(right,u-mx*depth);
      bottom = Math.max(bottom,v+my*depth); top = Math.min(top,v-my*depth);
    }
    // The image centre of a tilted square differs from its world-space centre.
    const dx = (left+right)/2, dy = (bottom+top)/2;
    const d = Math.max((left-right)/(2*mx),(bottom-top)/(2*my));
    return { fov, pose:{ tx:dx*ca-dy*sa*se, ty:ty+dy*ce, tz:-dx*sa-dy*ca*se, az, el:elv, d } };
  }
  function focusedFacility() {
    return selected && !selected.data.g
      ? board.facilitiesInfo().items.find(item => item.index === selected.i)
      : null;
  }
  function updateFocus() {
    focus.hidden = !selected;
    if (!selected) return;
    const facility = focusedFacility();
    if (facility) {
      focus.textContent = selected.data.n + '　' + facility.name;
      focus.style.setProperty('--swatch', '#87d9dc');
      return;
    }
    const label = level ? models.get('district.' + selected.data.g + '.' + level).label : names[0];
    focus.textContent = selected.data.n + '　' + label;
    focus.style.setProperty('--swatch', GROUPS[selected.data.g]);
  }
  function reframe() {
    board.camFreeze();
    angle.hidden = !showPawn || !!selected;
    street.hidden=showPawn;
    board.inspectPawn(!angle.hidden, pawnAngles[angle.value]);
    if (selected) {
      const t = selected, facility = focusedFacility();
      const yaw = facility ? facility.yaw : { S:0, N:Math.PI, E:Math.PI/2, W:-Math.PI/2 }[t.side];
      const aspect = stage.clientWidth / Math.max(1,stage.clientHeight);
      const height = facility ? facility.height : level ? models.get('district.'+t.data.g+'.'+level).size[1] : 0;
      const [x, base, z] = facility ? facility.anchor : [t.cx, .62, t.cz];
      const minWidth = facility?.id === 'P1' ? 2.24 : 1.64;
      const d = 4.4, tan = Math.max((height+.91)/2,minWidth/(2*aspect))/d;
      cameraFov(2*Math.atan(tan)*180/Math.PI);
      board.setView({ tx:x, ty:base+height*.42, tz:z, az:yaw+.37, el:.52, d });
    } else if (showPawn) {
      const aspect = stage.clientWidth / Math.max(1,stage.clientHeight);
      const d = 1.50, tan = Math.max(.35,.25/aspect)/d;
      cameraFov(2*Math.atan(tan)*180/Math.PI);
      board.setView({tx:tiles[8].cx, tz:tiles[8].cz, ty:.87, az:-.76, el:.40, d});
    } else if(street.value) {
      const shot=cityStreetView(street.value,stage.clientWidth/Math.max(1,stage.clientHeight));
      cameraFov(shot.fov);board.setView(shot.pose);
    } else {
      const { fov, pose } = overview();
      cameraFov(fov);
      board.setView(pose);
    }
    updateFocus();
  }
  function stop(text) {
    cancelAnimationFrame(animation);
    animation = 0;
    if (benchmark) {
      benchmark = null;
      reframe();
    }
    run.textContent = '测 10 秒';
    run.setAttribute('aria-pressed','false');
    message = text || '';
  }
  function setLevel(n) {
    if (n === level) return;
    stop();
    level = n;
    buttons.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.level === n)));
    el('level-name').textContent = names[n];
    const state = board.state();
    for (const t of lotTiles) state.board[t.i].houses = n;
    board.setState(state);
    if (selected?.data.g) reframe();
    update();
  }
  for (const b of buttons) b.onclick = () => setLevel(+b.dataset.level);
  function reset() { stop(); selected = null; showPawn = false; street.value=''; reframe(); update(); }
  el('reset').onclick = reset;
  street.onchange=()=>{stop();selected=null;showPawn=false;board.highlight(-1);reframe();update();};
  angle.onchange = reframe;
  walk.onclick = () => {
    stop(); selected = null; showPawn = true;street.value='';
    board.highlight(-1);
    reframe();
    const state = board.state();
    board.applyFx({type:'move', playerId:pawnId, teleport:true, path:[8]});
    state.players[0].pos = 8;
    board.setState(state);
    board.applyFx({type:'move', playerId:pawnId, path:[9,10,11], stepMs:2200});
    state.players[0].pos = 11;
    board.setState(state);
    update();
  };
  el('cv').addEventListener('dblclick', reset);
  board.onTileClick = index => {
    if (!tiles[index]?.data.g && !board.facilitiesInfo().items.some(item => item.index === index && item.status === 'ready')) return;
    stop(); showPawn = false; selected = tiles[index];street.value='';
    board.highlight(-1);
    reframe(); update();
  };
  retry.onclick = () => {
    if (board.bodyStatus()==='error') board.retryBody();
    if (board.pawnStatus()==='error') board.retryPawn();
    if (board.centerInfo().status==='error') board.retryCenter();
    board.retryFacilities();
    retryDistrictAssets(); update();
  };

  window.__FPS_MARK = () => {
    const id = document.timeline?.currentTime ?? performance.now();
    if (id === lastFrame) return;
    lastFrame = id;
    const now = performance.now();
    recent.push(now);
    if (benchmark && now >= benchmark.start && now <= benchmark.end) benchmark.stamps.push(now);
  };
  function step() {
    if (!benchmark) return;
    const b = benchmark, now = performance.now();
    if (now >= b.end) {
      const gaps = b.stamps.slice(1).map((t,i) => t - b.stamps[i]);
      if (gaps.length) {
        const fps = 1000 * gaps.length / (b.stamps.at(-1) - b.stamps[0]);
        gaps.sort((a,c) => a-c);
        const p95 = gaps[Math.ceil(gaps.length*.95)-1];
        stop((level ? level+' 级' : '空地')+'全盘 · 平均 '+fps.toFixed(1)+' FPS · P95 '+p95.toFixed(1)+' ms');
      } else stop('本次采样不足，请再测一次');
      update();
      return;
    }
    const phase = Math.max(0,now-b.start) / 10000;
    const az = overviewYaw + .40*Math.sin(phase*2*Math.PI);
    const pos = Math.min(15.99999, Math.max(0, (az-overviewYaw+.4)*20));
    const i = Math.floor(pos), f = pos-i;
    const a = b.path[i], c = b.path[i+1], view = board.view();
    for (const key of ['tx','ty','tz','d']) view[key] = a[key] + (c[key]-a[key])*f;
    view.az = az;
    window.__MPB.requestRender();
    animation = requestAnimationFrame(step);
  }
  run.onclick = () => {
    if (benchmark) { stop('已停止测试'); update(); return; }
    if (run.disabled) return;
    showPawn = false; selected = null; street.value=''; reframe();
    // Use the same ten-second camera path and framing for every tier.
    const path = Array.from({length:17},(_,i) => overview(overviewYaw-.40+i*.05).pose);
    const start = performance.now()+250;
    benchmark = {start, end:start+10000, stamps:[], path};
    run.textContent = '停止测试'; run.setAttribute('aria-pressed','true');
    update(); animation = requestAnimationFrame(step);
  };
  function update() {
    const now = performance.now();
    const body = board.bodyStatus(), city = board.centerInfo();
    const keys = level ? groups.map(g => 'district.'+g+'.'+level) : [];
    const count = keys.reduce((n,key) => {
      const mesh = board.scene.getObjectByName(key);
      return n + (mesh?.userData.sharedDistrictArt ? mesh.count : 0);
    },!level && body === 'ready' ? lotTiles.length : 0);
    const errors = keys.filter(k => districtStatus(models.get(k)) === 'error').length;
    const facilities = board.facilitiesInfo();
    const placed = facilities.items.filter(item => item.status === 'ready').length;
    const failed = facilities.items.filter(item => item.status === 'error').length;
    const pawn = board.pawnStatus();
    const ready = body === 'ready' && count === lotTiles.length && facilities.ready && pawn === 'ready' && city.status === 'ready';
    if (ready && !calibrationStarted) {
      calibrationStarted = true;
      board.calibrate();
    }
    const quality = window.__MPB.quality();
    calibrated ||= quality.gap > 0 || /[?&]q=(high|low)/.test(location.search);
    loaded.textContent = (level ? '地产 ' : '空地 ')+count+'/'+lotTiles.length+' · 设施 '+placed+'/'+facilities.items.length+' · 中央城 '+city.items.filter(item=>item.ready).length+'/'+city.items.length;
    loaded.dataset.ready = String(ready);
    retry.hidden = !errors && !failed && body !== 'error' && pawn !== 'error' && city.status !== 'error';
    walk.disabled = !ready || !!benchmark;
    street.disabled = !ready || !!benchmark;
    run.hidden = !retry.hidden; run.disabled = !ready || !calibrated;
    if (benchmark) result.textContent = (level ? level+' 级' : '空地')+'全盘转动测试 · 剩余 '+Math.max(1,Math.ceil((benchmark.end-now)/1000))+' 秒';
    else result.textContent = body === 'error' ? '棋盘本体加载失败' : body === 'loading' ? '正在载入湾区光城棋盘…' :
      city.status === 'error' ? '中央城加载失败，可重试' : failed ? failed+' 款公共设施加载失败' : errors ? errors+' 款建筑加载失败' : pawn === 'error' ? '棋子加载失败' :
      count < lotTiles.length ? '正在载入 '+level+' 级建筑…' : !facilities.ready ? '正在载入公共设施…' :
      city.status !== 'ready' ? '正在载入中央城…' : pawn !== 'ready' ? '正在载入高清棋子豆包…' :
      !calibrated ? '正在校准设备画质…' : message || (showPawn ? '银川 → 西宁 → 监狱路口 → 哈尔滨' : selected ? '单指旋转看四面 · 双指缩放' : hint);
    recent = recent.filter(t => t > now-1000);
    const activity = recent.length && now-recent.at(-1)<440 ? recent.length+' FPS' : '静止';
    const info = renderer.info.render;
    const data = [activity,'DPR '+Number(quality.ratio.toFixed(2)),info.triangles.toLocaleString('zh-CN')+' 面',info.calls+' 次绘制'];
    data.forEach((value,i) => {
      const item = metrics.children[i];
      if (item.textContent !== value) item.textContent = value;
    });
  }
  stage.addEventListener('pointerdown',event => {
    if (event.target.tagName === 'CANVAS') board.inspectPawn(false);
    if (benchmark) { stop('测试已停止'); update(); }
  });
  document.addEventListener('visibilitychange',() => { if (document.hidden) { recent=[]; if (benchmark) stop('测试已停止'); } });
  window.addEventListener('pagehide',() => { if (benchmark) stop(); });
  let lastSize = '';
  new ResizeObserver(() => {
    const size = stage.clientWidth+'×'+stage.clientHeight;
    if (lastSize === size) return;
    lastSize = size;
    if (benchmark) stop('屏幕尺寸已改变，请重新测试');
    requestAnimationFrame(reframe);
  }).observe(stage);
  if (new URLSearchParams(location.search).get('level') === '0') setLevel(0);
  reframe(); update(); setInterval(update,280);
}
