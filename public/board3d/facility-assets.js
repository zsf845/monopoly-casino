import { Box3, Group, Vector3 } from './vendor/three.module.min.js';
import { embeddedGlb, loadGlb } from './glb-assets.js?v=32';

// M02 installation coordinates in Three.js. The approved models face local +Z.
const sites = [
  { index: 5, id: 'JG-A', name: '南风叠台', anchor: [0, .629, 5.391875], yaw: Math.PI, height: .343,
    sourceHash: 'c9b7a1a05a6a8dfe5057af25db990506475cc91de0f68bcf2753742591f9bd4d' },
  { index: 12, id: 'E4', name: '钢架输电站', anchor: [-5.391875, .629, 3], yaw: Math.PI / 2, height: .618,
    sourceHash: 'a622482846ce1a525593acd48106c65d56fd7fc84254c998d7f9e20d1d998028' },
  { index: 15, id: 'JH-B', name: '晶筒月台', anchor: [-5.391875, .629, 0], yaw: Math.PI / 2, height: .322,
    sourceHash: '970fe3e985224a8af3a8949e3f0484c34a86d3fe83958fb37cbed0b69627d061' },
  { index: 20, id: 'P1', name: '海月摩天轮', anchor: [-5.275, .610, -5.275], yaw: 0, height: 1.1996,
    sourceHash: '069ab3105d9722e2c604403edf933258e17bc50e46423f5696d4f420427f886f' },
  { index: 25, id: 'LH-C', name: '信号塔月台', anchor: [0, .629, -5.391875], yaw: 0, height: .519,
    sourceHash: 'f590363f57c90dc02a21a218bb0daa1ba27b2442b795186eb0eff07c39db347c' },
  { index: 28, id: 'W5', name: '双池净水厂', anchor: [3, .629, -5.391875], yaw: 0, height: .135975,
    sourceHash: 'd0d84921f99d1b1a8484d96e642a31b9a56d58ce4ff734b0647bf1b0d1464264' },
  { index: 35, id: 'HD-A', name: '冰脊候车厅', anchor: [5.391875, .629, 0], yaw: -Math.PI / 2, height: .442,
    sourceHash: 'cc7a46eb6d11443fe2898c213f62967211b216ff31bd248008492409caa54f3d' }
];

export const FACILITY_ASSETS = sites.map(site => 'facilities/' + site.id.toLowerCase() + '.glb');

async function readFacility(site, anisotropy) {
  const slug = site.id.toLowerCase();
  const bytes = embeddedGlb('civic-' + slug);
  const { scene: root } = await loadGlb(bytes ? null : 'facilities/' + slug + '.glb', bytes);
  const { id, tile, sourceHash } = root.userData;
  if (id !== site.id || tile !== site.index || sourceHash !== site.sourceHash)
    throw Error('公共设施编号、格位或终审版本不符 · ' + site.id);

  root.name = 'civic-' + slug;
  root.position.fromArray(site.anchor);
  root.rotation.y = site.yaw;
  const bounds = new Box3().setFromObject(root, true);
  if (bounds.isEmpty()) throw Error('公共设施缺少几何 · ' + site.id);
  // The full-tile promenade is handled by the ordinary tile hit. Only the
  // wheel and its entrance furnishings project above it.
  const pickBounds = root.userData.pickVolumes?.map(([min, max]) =>
    new Box3(new Vector3(...min), new Vector3(...max)).applyMatrix4(root.matrixWorld)) || [bounds];
  const tones = new Map();
  root.traverse(node => {
    if (!node.isMesh) return;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    node.castShadow = materials.some(material => !material.transparent || material.alphaTest > 0);
    node.receiveShadow = true;
    for (const material of materials) {
      if (tones.has(material)) continue;
      tones.set(material, { color: material.color.clone(), emissive: material.emissive?.clone() });
      if (material.map) material.map.anisotropy = Math.min(anisotropy, 8);
    }
  });
  return { root, bounds, pickBounds, tones, mortgaged: false };
}

export function shadeFacility(site, mortgaged) {
  const art = site.art;
  if (art.mortgaged === mortgaged) return;
  art.mortgaged = mortgaged;
  const brightness = mortgaged ? .62 : 1;
  for (const [material, original] of art.tones) {
    material.color.copy(original.color).multiplyScalar(brightness);
    if (original.emissive) material.emissive.copy(original.emissive).multiplyScalar(brightness);
  }
}

export function createFacilityLayer(anisotropy) {
  const group = new Group();
  group.name = 'M02-public-facilities';
  const slots = new Map(sites.map(site => [site.index, { ...site, status: 'loading', art: null, request: null }]));
  const queue = [];
  let loading = 0;

  // Install at the same time as replacing upgrade proxies and rebuilding pick boxes.
  function installPending() {
    for (const site of slots.values()) {
      if (!site.art || site.status === 'ready') continue;
      group.add(site.art.root);
      site.status = 'ready';
    }
  }

  // Bound image and geometry decoding on phones. Each site owns its pending
  // request, so an early retry can join the queue while other sites are loading.
  function pump() {
    while (loading < 4 && queue.length) {
      const { site, onDecoded, resolve, reject } = queue.shift();
      loading++;
      readFacility(site, anisotropy).then(art => {
        site.art = art;
        return onDecoded();
      }, error => {
        site.status = 'error';
        console.warn('[board3d] 公共设施加载失败', site.id, error);
      }).finally(() => {
        site.request = null;
        loading--;
        pump();
      }).then(resolve, reject);
    }
  }

  function load(onDecoded) {
    const pending = [];
    for (const site of slots.values()) {
      if (site.status === 'ready') continue;
      if (!site.request) {
        const retry = site.status === 'error';
        site.status = 'loading';
        site.request = new Promise((resolve, reject) => {
          const job = { site, onDecoded, resolve, reject };
          if (retry) queue.unshift(job);
          else queue.push(job);
        });
      }
      pending.push(site.request);
    }
    pump();
    return Promise.all(pending);
  }

  function at(index) {
    const site = slots.get(index);
    return group.parent?.visible && site?.status === 'ready' ? site : null;
  }

  function info() {
    const items = [...slots.values()].map(({ index, id, name, anchor, height, yaw, sourceHash, status, art }) => ({
      index, id, name, anchor: [...anchor], height: art ? art.bounds.max.y - art.bounds.min.y : height,
      yaw, sourceHash, status, visible: !!at(index)
    }));
    const ready = items.every(item => item.status === 'ready');
    const status = ready ? 'ready' : items.some(item => item.status === 'error') ? 'error' : 'loading';
    return { ready, status, items };
  }

  return { group, at, load, info, installPending };
}
