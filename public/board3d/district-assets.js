import { Float32BufferAttribute } from './vendor/three.module.min.js';
import { loadGlb } from './glb-assets.js';

// A city borrows one shared mesh and atlas. Keep the current snapshot pinned,
// then keep a small, byte-limited cache for players going back an upgrade.
const models = new Map();
const idleBudget = 12 * 1024 * 1024;
let active = new Set();
let readEmbedded = null;
let loading = 0;
let clock = 0;

export function setDistrictSourceReader(reader) { readEmbedded = reader; }

async function loadDistrict(desc, anisotropy) {
  const bytes = readEmbedded && readEmbedded(desc.key);
  const { scene } = await loadGlb(bytes ? null : new URL(desc.src, import.meta.url).href, bytes);
  scene.updateMatrixWorld(true);
  const meshes = [];
  scene.traverse(child => { if (child.isMesh) meshes.push(child); });
  if (meshes.length !== 1 || Array.isArray(meshes[0].material))
    throw new Error('A district building needs one mesh and one atlas material.');
  const { geometry, material, matrixWorld } = meshes[0];
  // Quantized positions have a node transform. Apply it in floating point so
  // a small translation cannot clip normalized signed components at +/-1.
  const position = geometry.getAttribute('position');
  if (position.normalized) {
    const vertices = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      vertices[i * 3] = position.getX(i);
      vertices[i * 3 + 1] = position.getY(i);
      vertices[i * 3 + 2] = position.getZ(i);
    }
    geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  }
  geometry.applyMatrix4(matrixWorld);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  if (material.map) material.map.anisotropy = Math.min(8, anisotropy);
  const image = material.map?.image;
  const buffers = new Set([geometry.index, ...Object.values(geometry.attributes)]
    .filter(Boolean).map(a => (a.isInterleavedBufferAttribute ? a.data.array : a.array).buffer));
  const memory = [...buffers].reduce((n, b) => n + b.byteLength, 0) +
    (image ? image.width * image.height * 4 * 4 / 3 : 0);
  return { geometry, material, memory };
}

function trim() {
  const idle = [...models.values()].filter(e => e.model && !active.has(e.desc.src))
    .sort((a, b) => a.used - b.used);
  let bytes = idle.reduce((sum, e) => sum + e.model.memory, 0);
  for (const e of idle) {
    if (bytes <= idleBudget) break;
    const { geometry, material, memory } = e.model;
    geometry.dispose();
    material.map?.dispose();
    material.map?.image?.close?.();
    material.dispose();
    models.delete(e.desc.src);
    bytes -= memory;
  }
}

export function retainDistrictAssets(sources) {
  active = sources;
  for (const [src, e] of models) {
    if (!active.has(src) && (e.status === 'queued' || e.status === 'error')) models.delete(src);
  }
  trim();
}

function pump() {
  for (const e of models.values()) {
    if (loading >= 3) break;
    if (e.status !== 'queued') continue;
    e.status = 'loading';
    loading++;
    loadDistrict(e.desc, e.anisotropy).then(model => {
      e.model = model;
      e.status = 'ready';
      if (active.has(e.desc.src)) e.onReady();
      else trim();
    }, error => {
      e.status = 'error';
      e.retryAt = performance.now() + 15000;
      console.warn('[board3d] 地区模型加载失败', e.desc.src, error);
    }).finally(() => { loading--; pump(); });
  }
}

export function districtAsset(desc, onReady, anisotropy) {
  let e = models.get(desc.src);
  if (!e) {
    e = { desc, onReady, anisotropy, status: 'queued', model: null };
    models.set(desc.src, e);
  } else if (e.status === 'error' && performance.now() >= e.retryAt) {
    e.status = 'queued';
  }
  e.used = ++clock;
  if (e.status === 'queued') pump();
  return e.model;
}

export function districtStatus(desc) { return models.get(desc.src)?.status; }
export function districtInfo() {
  let ready = 0, loadingCount = 0, error = 0;
  for (const e of models.values()) {
    if (e.status === 'ready') ready++;
    else if (e.status === 'error') error++;
    else loadingCount++;
  }
  return { total: models.size, ready, loading: loadingCount, error, active: active.size };
}
export function retryDistrictAssets() {
  for (const e of models.values()) if (e.status === 'error' && active.has(e.desc.src)) e.status = 'queued';
  pump();
}
