import { Group } from './vendor/three.module.min.js';
import { embeddedGlb, loadGlb } from './glb-assets.js';
import { centerAssets } from './central-manifest.js';
import { bindTrain } from './central-train.js';
import { createCityNight } from './central-night.js';
import { installCityBloom } from './city-bloom.js';

// The engine owns the only renderer. A timer wakes its existing requestRender
// when the train is the sole moving object; ordinary game frames advance it too.
export function createCenterCity({ canvas, scene, requestRender, cadence, onInstalled, getDice, getQuality }) {
  const group = new Group();
  group.name = 'M02-central-city';
  const night = createCityNight(group, scene, getDice, getQuality, requestRender);
  const removeBloom=installCityBloom(scene,group,getQuality);
  const files = new Map(centerAssets.map(asset => [asset.id, { asset, art: null, error: null }]));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let board = null, host = null, train = null, loading = null;
  let observer = null, resize = null, inViewport = false, pageActive = true, contextActive = true;
  let accumulated = 0, startedAt = null, displayedSeconds = 0, wakeTimer = null, preferenceTimer = null, aborted = false;

  function clearWake() {
    if (wakeTimer !== null) clearTimeout(wakeTimer);
    wakeTimer = null;
  }
  function elapsed(now) {
    return accumulated + (startedAt === null ? 0 : Math.max(0, now - startedAt));
  }
  function armWake() {
    clearWake();
    if (startedAt === null) return;
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      if (startedAt !== null) requestRender();
    }, cadence());
  }
  function pauseReason() {
    if (!train || !board?.visible || group.parent !== board) return 'asset';
    if (!pageActive || document.hidden) return 'background';
    if (!contextActive) return 'context';
    if (!host?.isConnected || !canvas.isConnected) return 'unmounted';
    if (!host.clientWidth || !host.clientHeight || !inViewport) return 'hidden';
    if (reduced.matches) return 'reduced-motion';
    return null;
  }
  function sync() {
    if (aborted) return;
    const reason = pauseReason(), moving = !reason;
    const now = performance.now();
    if (moving && startedAt === null) {
      startedAt = now;
      requestRender();
    } else if (!moving && startedAt !== null) {
      accumulated = elapsed(now);
      startedAt = null;
      clearWake();
    }
    // Some mobile WebViews change matches without dispatching "change". This
    // infrequent preference check has no render cost, and stops with the view.
    if (reason === 'reduced-motion' && preferenceTimer === null) {
      preferenceTimer = setTimeout(() => { preferenceTimer = null; sync(); }, 1100);
    } else if (reason !== 'reduced-motion' && preferenceTimer !== null) {
      clearTimeout(preferenceTimer);
      preferenceTimer = null;
    }
  }
  function onFrame(rawTime) {
    night.syncSpace();
    if (startedAt !== null && (document.hidden || reduced.matches)) sync();
    if (!train || startedAt === null) return;
    const now = Number.isFinite(rawTime) ? rawTime : performance.now();
    displayedSeconds = elapsed(now) / 1000;
    train.apply(displayedSeconds);
    armWake();
  }
  function observe(el) {
    observer?.disconnect(); resize?.disconnect();
    observer = null; resize = null; host = el || null;
    inViewport = Boolean(el && el.clientWidth && el.clientHeight);
    if (el && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        const match = entries.find(entry => entry.target === host);
        if (match) { inViewport = match.isIntersecting; sync(); }
      });
      observer.observe(el);
    }
    if (el && typeof ResizeObserver !== 'undefined') {
      resize = new ResizeObserver(() => {
        if (!observer) inViewport = Boolean(host?.clientWidth && host?.clientHeight);
        sync();
      });
      resize.observe(el);
    }
    sync();
  }
  function onPageHide() { pageActive = false; sync(); }
  function onPageShow() { pageActive = true; sync(); }
  function onLost() { contextActive = false; sync(); }
  function onRestored() { contextActive = true; sync(); requestRender(); }
  document.addEventListener('visibilitychange', sync);
  document.addEventListener('freeze', onPageHide);
  document.addEventListener('resume', onPageShow);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  reduced.addEventListener('change', sync);

  async function read(slot, anisotropy) {
    if (slot.art) return;
    const {asset} = slot;
    slot.error = null;
    let parsed = null;
    try {
      const bytes = embeddedGlb(asset.id);
      if (!bytes && location.protocol === 'file:') throw new Error('单文件中找不到 ' + asset.id);
      const url = bytes ? null : new URL('./assets/central-city/' + asset.file, import.meta.url);
      if (url) url.searchParams.set('v', asset.sha256.slice(0, 16));
      parsed = await loadGlb(url?.href, bytes);
      const root = parsed.scene;
      let meshes = 0;
      root.traverse(node => {
        if (!node.isMesh) return;
        meshes++;
        // The artists bake the street pools and coloured reflections. No new
        // per-shop light or moving shadow pass is needed by this assembly.
        node.castShadow = false;
        node.receiveShadow = true;
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
          for (const map of [material.map, material.emissiveMap, material.normalMap]) {
            if (map) map.anisotropy = Math.min(anisotropy, 8);
          }
        }
      });
      if (!meshes) throw new Error('GLB 缺少几何');
      night.prepare(asset.id, root);
      const drive = asset.train ? bindTrain(parsed, asset.train) : null;
      if (aborted) { drive?.dispose(); disposeScene(root); return; }
      root.name = asset.id;
      slot.art = {root, drive, meshes};
    } catch (error) {
      if (parsed) disposeScene(parsed.scene);
      slot.error = error.message || String(error);
      console.warn('[board3d] 中央城资源加载失败', asset.id, slot.error);
    }
  }
  function install() {
    if (aborted || !board || [...files.values()].some(slot => !slot.art)) return;
    for (const {art} of files.values()) {
      if (art.root.parent !== group) group.add(art.root);
      if (art.drive) train = art.drive;
    }
    if (group.parent !== board) { board.add(group); onInstalled?.(); }
    night.syncSpace();
    displayedSeconds = elapsed(performance.now()) / 1000;
    train?.apply(displayedSeconds);
    sync();
    requestRender();
  }
  function load(parent, anisotropy) {
    if (aborted || !parent) return Promise.resolve();
    if (board !== parent) { group.removeFromParent(); board = parent; }
    if (loading) { sync(); return loading; }
    const pending = [...files.values()].filter(slot => !slot.art);
    if (!pending.length) { install(); return Promise.resolve(); }
    // Avoid decoding three full atlases simultaneously on a phone.
    let at = 0;
    async function worker() {
      while (!aborted && at < pending.length) await read(pending[at++], anisotropy);
    }
    loading = Promise.all([worker(), worker()]).then(install).finally(() => { loading = null; });
    return loading;
  }
  function info() {
    const items = [...files.values()].map(({asset,art,error}) => ({
      id: asset.id, ready: Boolean(art), meshes: art?.meshes || 0, error
    }));
    return {
      status: items.some(item=>item.error) ? 'error' : items.every(item=>item.ready) && group.parent ? 'ready' : 'loading',
      items, running: startedAt !== null, elapsedSeconds: elapsed(performance.now()) / 1000, displayedSeconds,
      reduced: reduced.matches, pauseReason: pauseReason(), visible: Boolean(group.parent && board?.visible), timerPending: wakeTimer !== null
    };
  }
  function dispose() {
    if (aborted) return;
    observe(null); aborted = true; clearWake();
    if (preferenceTimer !== null) clearTimeout(preferenceTimer);
    document.removeEventListener('visibilitychange', sync);
    document.removeEventListener('freeze', onPageHide); document.removeEventListener('resume', onPageShow);
    window.removeEventListener('pagehide', onPageHide); window.removeEventListener('pageshow', onPageShow);
    canvas.removeEventListener('webglcontextlost', onLost); canvas.removeEventListener('webglcontextrestored', onRestored);
    reduced.removeEventListener('change', sync);
    group.removeFromParent();
    night.dispose();
    removeBloom();
    for (const slot of files.values()) {
      if (slot.art) { slot.art.drive?.dispose(); disposeScene(slot.art.root); slot.art = null; }
    }
    group.clear(); board = null; train = null;
  }
  return { group, load, observe, sync, onFrame, info, dispose, running: () => startedAt !== null };
}

function disposeScene(root) {
  const geometries = new Set(), materials = new Set(), textures = new Set();
  root.traverse(node => {
    if (!node.isMesh) return;
    geometries.add(node.geometry);
    for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
      materials.add(m);
      for (const v of Object.values(m)) if (v?.isTexture) textures.add(v);
    }
  });
  for (const t of textures) { t.dispose(); t.source?.data?.close?.(); }
  for (const m of materials) m.dispose();
  for (const g of geometries) g.dispose();
}
