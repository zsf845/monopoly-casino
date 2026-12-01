/* A district GLB is one ground-centred, atlas-baked mesh. Instances borrow its
   geometry and material across board snapshots and between cities. */
const models = new Map();

async function loadDistrict(src, anisotropy) {
  const { GLTFLoader } = await import('./vendor/gltf-loader.min.js');
  const { scene } = await new GLTFLoader().loadAsync(new URL(src, import.meta.url).href);
  const meshes = [];
  scene.updateMatrixWorld(true);
  scene.traverse(child => { if (child.isMesh) meshes.push(child); });
  if (meshes.length !== 1 || Array.isArray(meshes[0].material)) {
    throw new Error('District asset must contain one mesh with one atlas material.');
  }
  const mesh = meshes[0];
  mesh.geometry.applyMatrix4(mesh.matrixWorld);
  if (mesh.material.map) mesh.material.map.anisotropy = Math.min(8, anisotropy);
  return { geometry: mesh.geometry, material: mesh.material };
}

export function districtAsset(desc, onReady, anisotropy) {
  const entry = models.get(desc.src);
  if (entry && (!entry.retryAt || performance.now() < entry.retryAt)) return entry.model;

  const pending = { model: null, retryAt: 0 };
  models.set(desc.src, pending);
  loadDistrict(desc.src, anisotropy).then(model => {
    pending.model = model;
    onReady();
  }, error => {
    pending.retryAt = performance.now() + 15000;
    console.warn('[board3d] 地区模型暂不可用', desc.src, error);
  });
  return null;
}
