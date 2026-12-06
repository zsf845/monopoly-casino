/* ============================================================
   glb-assets.js —— 统一 GLB 双解码加载辅助（Draco + Meshopt 共存）
   ------------------------------------------------------------
   复用与 three@0.180.0 同源的 vendor/GLTFLoader.js，并同时挂载：
     · DRACOLoader（解码 doujie.glb 等 Draco 资产）
     · MeshoptDecoder（解码 M02 棋盘、40 地段、7 设施等 meshopt 资产）
   全程零外部 CDN、零独立副本 GLTFLoader。
   ============================================================ */
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { DRACOLoader } from './vendor/DRACOLoader.js';
import { MeshoptDecoder } from './vendor/meshopt_decoder.module.js';

const HAS_HIER_URL = /^(https?|file):/i.test(import.meta.url);
const DRACO_DIR_URL = HAS_HIER_URL ? new URL('./vendor/draco/', import.meta.url).href : '';

let sharedLoader = null;
let sharedDraco = null;

export function getSharedGLTFLoader() {
  if (!sharedLoader) {
    sharedLoader = new GLTFLoader();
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

export async function loadGlb(url, buffer) {
  const loader = getSharedGLTFLoader();
  return buffer ? loader.parseAsync(buffer, '') : loader.loadAsync(url);
}
