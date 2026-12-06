import { AnimationMixer, DataTexture, Matrix4, Sphere, Vector3 } from './vendor/three.module.min.js';
import { embeddedPawnGlb, loadGlb } from './glb-assets.js';

// These are the painted surfaces in Doubao's signed GLB. The board has a very
// dark lower hemisphere; a soft warm bounce preserves the jaw and eyelid detail.
const doubaoFaceMaterials = new Set(['13 · 全身暖肤与局部腮红', '14 · 深棕虹膜与眼部高光', '15 · 柔和唇色与闭合唇线']);

export class CharacterPawn {
  constructor(id, descriptor, onReady) {
    this.id = id;
    this.descriptor = descriptor;
    this.onReady = onReady;
    this.status = 'idle';
    this.art = null;
    this.walk = null;
    this.idle = null;
    this.request = null;
    this.lastFrame = null;
  }

  load() {
    if (this.request) return this.request;
    this.status = 'loading';
    this.request = this.read().catch(error => {
      this.status = 'error';
      console.warn('[board3d] 棋子加载失败', this.descriptor.label, error);
    });
    return this.request;
  }

  retry() {
    if (this.status === 'error') this.request = null;
    return this.load();
  }

  async read() {
    const embeddedId = 'pawn-' + this.id.toLowerCase();
    const bytes = await embeddedPawnGlb(embeddedId);
    const url = bytes ? null : new URL(this.descriptor.src, import.meta.url).href;
    const gltf = await loadGlb(url, bytes);
    const clip = gltf.animations.find(a => a.name === this.descriptor.walkClip);
    const stride = gltf.asset.extras?.cycleTravelInTiles;
    if (!clip || !(stride > 0)) throw new Error('缺少可按步距播放的行走动画');
    const mixer = new AnimationMixer(gltf.scene);
    this.walk = { mixer, action: mixer.clipAction(clip), duration: clip.duration, stride };
    const idleClip = gltf.animations.find(a => a.name === this.descriptor.idleClip);
    if (idleClip) {
      this.idle = mixer.clipAction(idleClip);
      this.idle.play();
      this.idle.paused = true;
    }
    this.art = gltf.scene;
    // The whole walk fits inside this character-sized envelope. Avoid skinning
    // millions of vertices on the CPU just to establish the first culling bounds.
    this.art.updateMatrixWorld(true);
    const height = this.descriptor.size[1];
    const envelope = new Sphere(new Vector3(0, height * .5, 0), height);
    const inverse = new Matrix4();
    const bounce = this.id === 'T02' ? new DataTexture(new Uint8Array([255,222,207,255]),1,1) : null;
    if (bounce) bounce.needsUpdate = true;
    this.art.traverse(mesh => {
      if (!mesh.isSkinnedMesh) return;
      mesh.boundingSphere = envelope.clone().applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
      if (bounce) for (const mat of [].concat(mesh.material)) {
        if (!doubaoFaceMaterials.has(mat.name)) continue;
        mat.lightMap = bounce;
        mat.lightMapIntensity = .82;
      }
    });
    this.art.name = 'pawn.' + this.id;
    this.art.visible = false;
    this.status = 'ready';
    const source = document.getElementById(embeddedId);
    if (source?.dataset.codec === 'gzip') source.replaceChildren();
    this.onReady(this.art);
  }

  place(pos, yaw) {
    this.art.position.set(pos.x, pos.y, pos.z);
    this.art.rotation.y = yaw;
    const { mixer, action, duration } = this.walk;
    const weight = pos.walkWeight || 0;
    if (this.idle) this.idle.setEffectiveWeight(1 - weight);
    if (weight > 0) {
      action.play();
      action.paused = true;
      action.time = pos.walkTime % duration;
      action.setEffectiveWeight(weight);
    } else if (action.isScheduled()) {
      action.stop();
    }
    mixer.update(0);
  }

  // Reuse frames already drawn by the board. An idle pawn never wakes the GPU.
  advanceIdle(now, reducedMotion) {
    if (!this.idle || !this.art.visible || reducedMotion || document.hidden) {
      this.lastFrame = null;
      return;
    }
    const dt = this.lastFrame === null ? 0 : Math.min(.1, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    if (!dt || this.idle.getEffectiveWeight() <= 0) return;
    this.idle.time = (this.idle.time + dt) % this.idle.getClip().duration;
    this.walk.mixer.update(0);
  }
}
