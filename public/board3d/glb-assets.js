/* ============================================================
   glb-assets.js —— 统一 3D 资产根地址、GLB 双解码加载与去重缓存
   ------------------------------------------------------------
   1. 统一资产根地址解析：
      - 本地开发（localhost / 127.0.0.1 / file）默认同源 ./assets/；
      - 线上非本机域名默认走腾讯云 COS_ASSET_BASE（支持失败后自动回退本地 ./assets/）；
      - 支持 URL 参数 ?assetBase=cos|local|<https://...> 或全局 window.__MP_ASSET_BASE / setAssetBase() 覆盖。
   2. 去重二进制下载缓存 + 真实字节进度回调：
      - 同一路径只发起一次 HTTP 请求，支持多个调用方/预加载器同时订阅 onProgress(loaded, total)；
      - 跨域请求使用 CORS（crossOrigin='anonymous' + mode:'cors'）；
      - 单文件支持超时控制（默认 12s）与自动重试 1 次（失败后跨源 COS 可再尝试回退本地源）。
   3. 统一双解码器（Draco + Meshopt）GLTFLoader 实例。
   ============================================================ */
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { DRACOLoader } from './vendor/DRACOLoader.js';
import { MeshoptDecoder } from './vendor/meshopt_decoder.module.js';

export const COS_ASSET_BASE = 'https://monopoly-1553563319.cos.ap-guangzhou.myqcloud.com/assets/';
export const LOCAL_ASSET_BASE = './assets/';

const HAS_HIER_URL = /^(https?|file):/i.test(import.meta.url);
const LOCAL_BASE_ABS = HAS_HIER_URL ? new URL(LOCAL_ASSET_BASE, import.meta.url).href : LOCAL_ASSET_BASE;
const DRACO_DIR_URL = HAS_HIER_URL ? new URL('./vendor/draco/', import.meta.url).href : '';

const KNOWN_SIZES = {
  'bay-board-m02.glb': 1762352,
  'old-town-l1.glb': 1080452,
  'tokens/doujie.glb': 450392,
  'tokens/naiwa.glb': 745128,
  'facilities/e4.glb': 222096,
  'facilities/hd-a.glb': 234488,
  'facilities/jg-a.glb': 228784,
  'facilities/jh-b.glb': 302004,
  'facilities/lh-c.glb': 197484,
  'facilities/p1.glb': 389880,
  'facilities/w5.glb': 298024
};

let runtimeBaseOverride = null;
let sharedLoader = null;
let sharedDraco = null;
const BUFFER_CACHE = new Map(); // canonical relPath -> record

export function normalizeAssetRelPath(relPath) {
  let raw = String(relPath || '').trim();
  if (!raw) return '';
  if (/^(https?|data|blob):/i.test(raw)) {
    if (/\/board3d\/assets\/(.+)$/i.test(raw)) {
      return raw.replace(/^.*\/board3d\/assets\//i, '').split('?')[0];
    }
    if (raw.indexOf(COS_ASSET_BASE) === 0) {
      return raw.slice(COS_ASSET_BASE.length).split('?')[0];
    }
    return raw;
  }
  return raw
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/^board3d\//i, '')
    .replace(/^assets\//i, '')
    .split('?')[0];
}

function ensureTrailingSlash(u) {
  return u.endsWith('/') ? u : u + '/';
}

function interpretBaseSpec(spec) {
  if (!spec) return null;
  const s = String(spec).trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (low === 'local') {
    return { mode: 'local', label: '本地同源', base: LOCAL_BASE_ABS, source: 'override', canFallbackToLocal: false };
  }
  if (low === 'cos') {
    return { mode: 'cos', label: '云端 COS', base: COS_ASSET_BASE, source: 'override', canFallbackToLocal: true };
  }
  if (/^https?:\/\//i.test(s)) {
    const abs = ensureTrailingSlash(s);
    const isSameOrigin = typeof location !== 'undefined' && abs.startsWith(location.origin + '/');
    return { mode: 'custom', label: isSameOrigin ? '自定义同源' : '自定义 CDN', base: abs, source: 'override', canFallbackToLocal: !isSameOrigin };
  }
  return null;
}

function isLocalHostname(host) {
  if (!host) return true;
  const h = String(host).toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '0.0.0.0' || h.endsWith('.local');
}

export function getAssetBaseInfo() {
  let picked = interpretBaseSpec(runtimeBaseOverride);
  if (picked) { picked.source = 'runtime'; return picked; }

  if (typeof location !== 'undefined') {
    try {
      const q = new URLSearchParams(location.search).get('assetBase');
      picked = interpretBaseSpec(q);
      if (picked) { picked.source = 'query'; return picked; }
    } catch (_) {}
  }

  if (typeof window !== 'undefined' && window.__MP_ASSET_BASE) {
    picked = interpretBaseSpec(window.__MP_ASSET_BASE);
    if (picked) { picked.source = 'global'; return picked; }
  }

  const proto = typeof location !== 'undefined' ? location.protocol : '';
  const host = typeof location !== 'undefined' ? location.hostname : '';
  if (proto === 'file:' || isLocalHostname(host)) {
    return { mode: 'local', label: '本地同源', base: LOCAL_BASE_ABS, source: 'auto-local', canFallbackToLocal: false };
  }
  return { mode: 'cos', label: '云端 COS', base: COS_ASSET_BASE, source: 'auto-cos', canFallbackToLocal: true };
}

export function setAssetBase(spec) {
  runtimeBaseOverride = spec == null ? null : String(spec).trim();
  return getAssetBaseInfo();
}

export function resolveAssetUrl(relPath, opts = {}) {
  const norm = normalizeAssetRelPath(relPath);
  if (!norm) return '';
  if (/^(https?|data|blob):/i.test(norm)) return norm;
  if (opts.forceLocal) {
    return HAS_HIER_URL ? new URL(norm, LOCAL_BASE_ABS).href : (LOCAL_ASSET_BASE + norm);
  }
  const info = getAssetBaseInfo();
  if (/^https?:/i.test(info.base) || /^file:/i.test(info.base)) {
    return new URL(norm, info.base).href;
  }
  return info.base + norm;
}

export function estimateGlbBytes(relPath) {
  const norm = normalizeAssetRelPath(relPath);
  if (KNOWN_SIZES[norm]) return KNOWN_SIZES[norm];
  if (norm.startsWith('facilities/')) return 260000;
  if (norm.startsWith('districts/02-')) return 460000;
  if (norm.startsWith('districts/01-')) return 340000;
  if (norm.startsWith('districts/')) return 145000;
  return 220000;
}

export function getSharedGLTFLoader() {
  if (!sharedLoader) {
    sharedLoader = new GLTFLoader();
    sharedLoader.setCrossOrigin('anonymous');
    sharedLoader.setMeshoptDecoder(MeshoptDecoder);
    if (!(typeof window !== 'undefined' && window.__INLINE_NO_DRACO) && DRACOLoader && DRACO_DIR_URL) {
      sharedDraco = new DRACOLoader();
      sharedDraco.setDecoderPath(DRACO_DIR_URL);
      sharedDraco.setWorkerLimit(1);
      sharedLoader.setDRACOLoader(sharedDraco);
    }
  }
  return sharedLoader;
}

export function embeddedGlb(id) {
  if (typeof document === 'undefined') return null;
  const node = document.getElementById(id);
  if (!node) return null;
  const encoded = node.textContent;
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(encoded).buffer;
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function getDefaultTimeoutMs() {
  if (typeof location !== 'undefined') {
    try {
      const q = Number(new URLSearchParams(location.search).get('assetTimeoutMs'));
      if (q > 500) return q;
    } catch (_) {}
  }
  return 12000;
}

function notifyProgress(record) {
  for (const fn of record.listeners) {
    try { fn(record.loadedBytes, record.totalBytes, record); } catch (_) {}
  }
}

async function fetchSingleAttempt(url, timeoutMs, onChunk) {
  const sameOrigin = typeof location !== 'undefined' && url.startsWith(location.origin + '/');
  const isFile = url.startsWith('file:');
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(new Error('timeout ' + timeoutMs + 'ms')), timeoutMs) : 0;
  try {
    const resp = await fetch(url, {
      mode: (sameOrigin || isFile) ? 'same-origin' : 'cors',
      credentials: sameOrigin ? 'same-origin' : 'omit',
      signal: ctrl ? ctrl.signal : undefined
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + url);
    const lenHdr = Number(resp.headers && resp.headers.get('content-length')) || 0;
    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      const chunks = [];
      let loaded = 0;
      onChunk(0, lenHdr);
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        const val = step.value;
        chunks.push(val);
        loaded += val.byteLength;
        onChunk(loaded, lenHdr || loaded);
      }
      const merged = new Uint8Array(loaded);
      let off = 0;
      for (const ch of chunks) {
        merged.set(ch, off);
        off += ch.byteLength;
      }
      onChunk(loaded, lenHdr || loaded);
      return merged.buffer;
    }
    const ab = await resp.arrayBuffer();
    onChunk(ab.byteLength, lenHdr || ab.byteLength);
    return ab;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function fetchGlbBuffer(relPath, opts = {}) {
  const key = normalizeAssetRelPath(relPath);
  const existing = BUFFER_CACHE.get(key);
  if (existing) {
    if (typeof opts.onProgress === 'function') {
      existing.listeners.add(opts.onProgress);
      opts.onProgress(existing.loadedBytes, existing.totalBytes, existing);
    }
    if (existing.status === 'ready' && existing.buffer) return Promise.resolve(existing.buffer);
    if (existing.status === 'loading' && existing.promise) return existing.promise;
    if (existing.status === 'error' && opts.retry !== true) {
      return Promise.reject(existing.error || new Error('GLB cached error: ' + key));
    }
  }

  const baseInfo = getAssetBaseInfo();
  const primaryUrl = resolveAssetUrl(key);
  const fallbackUrl = resolveAssetUrl(key, { forceLocal: true });
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : getDefaultTimeoutMs();
  const maxRetries = opts.retries != null ? Math.max(0, Number(opts.retries) | 0) : 1;
  const allowLocalFallback = opts.allowLocalFallback !== false && baseInfo.canFallbackToLocal && fallbackUrl && fallbackUrl !== primaryUrl;

  const est = estimateGlbBytes(key);
  const record = existing || {
    key,
    url: primaryUrl,
    status: 'loading',
    loadedBytes: 0,
    totalBytes: est,
    estimatedBytes: est,
    attempts: 0,
    retrying: false,
    usedFallback: false,
    error: null,
    buffer: null,
    promise: null,
    listeners: new Set()
  };
  record.url = primaryUrl;
  record.status = 'loading';
  record.error = null;
  record.retrying = false;
  record.usedFallback = false;
  if (typeof opts.onProgress === 'function') {
    record.listeners.add(opts.onProgress);
    opts.onProgress(record.loadedBytes, record.totalBytes, record);
  }
  BUFFER_CACHE.set(key, record);

  const run = async () => {
    let lastErr = null;
    const targets = allowLocalFallback
      ? Array(maxRetries + 1).fill(primaryUrl).concat([fallbackUrl])
      : Array(maxRetries + 1).fill(primaryUrl);

    for (let i = 0; i < targets.length; i++) {
      const targetUrl = targets[i];
      const isFallback = i >= maxRetries + 1;
      record.url = targetUrl;
      record.usedFallback = isFallback;
      record.retrying = i > 0;
      record.attempts++;
      notifyProgress(record);
      try {
        const buf = await fetchSingleAttempt(targetUrl, timeoutMs, (loaded, total) => {
          record.loadedBytes = loaded;
          record.totalBytes = total > 0 ? total : Math.max(record.estimatedBytes, loaded);
          notifyProgress(record);
        });
        record.buffer = buf;
        record.loadedBytes = buf.byteLength;
        record.totalBytes = buf.byteLength;
        record.status = 'ready';
        record.retrying = false;
        record.error = null;
        notifyProgress(record);
        return buf;
      } catch (err) {
        lastErr = err;
        if (i + 1 < targets.length) {
          await new Promise((r) => setTimeout(r, 220));
        }
      }
    }
    record.status = 'error';
    record.retrying = false;
    record.error = String((lastErr && lastErr.message) || lastErr || 'load error');
    notifyProgress(record);
    throw lastErr || new Error(record.error);
  };

  record.promise = run();
  return record.promise;
}

export function getGlbBufferRecord(relPath) {
  return BUFFER_CACHE.get(normalizeAssetRelPath(relPath)) || null;
}

export function getGlbCacheStats() {
  let cached = 0, loading = 0, error = 0, totalBytes = 0, fallbackCount = 0;
  const entries = {};
  for (const [k, r] of BUFFER_CACHE) {
    if (r.status === 'ready') cached++;
    else if (r.status === 'error') error++;
    else loading++;
    if (r.usedFallback) fallbackCount++;
    totalBytes += r.loadedBytes || 0;
    entries[k] = {
      url: r.url,
      status: r.status,
      attempts: r.attempts,
      loadedBytes: r.loadedBytes,
      totalBytes: r.totalBytes,
      usedFallback: r.usedFallback,
      error: r.error
    };
  }
  return { cached, loading, error, totalBytes, fallbackCount, entries };
}

export async function loadGlb(relPathOrUrl, buffer, opts = {}) {
  const loader = getSharedGLTFLoader();
  if (buffer) return loader.parseAsync(buffer, '');
  const key = normalizeAssetRelPath(relPathOrUrl);
  const buf = await fetchGlbBuffer(key, opts);
  const rec = BUFFER_CACHE.get(key);
  const resBase = rec && rec.url && /^(https?|file):/i.test(rec.url) ? new URL('.', rec.url).href : '';
  return loader.parseAsync(buf, resBase);
}

export function collectAllGlbAssets(contract, extras = {}) {
  const boardAsset = normalizeAssetRelPath(extras.boardAsset || 'bay-board-m02.glb');
  const facilityList = (extras.facilityAssets || []).map(normalizeAssetRelPath).filter(Boolean);
  const contractList = (contract && typeof contract.listModelAssets === 'function')
    ? contract.listModelAssets().map(normalizeAssetRelPath)
    : Object.keys((contract && contract.REGISTRY) || {})
        .filter((k) => k !== 'token' && contract.REGISTRY[k] && /\.glb($|\?)/i.test(contract.REGISTRY[k].src || ''))
        .map((k) => normalizeAssetRelPath(contract.REGISTRY[k].src));

  const seen = new Set();
  const addUnique = (arr, item) => {
    const n = normalizeAssetRelPath(item);
    if (!n || seen.has(n)) return;
    seen.add(n);
    arr.push(n);
  };

  const board = [];
  const tokens = [];
  const districts = [];
  const facilities = [];

  addUnique(board, boardAsset);
  for (const p of contractList) {
    if (p.startsWith('tokens/')) addUnique(tokens, p);
    else addUnique(districts, p);
  }
  for (const p of facilityList) addUnique(facilities, p);

  return {
    board,
    tokens,
    districts,
    facilities,
    all: [...board, ...tokens, ...districts, ...facilities]
  };
}
