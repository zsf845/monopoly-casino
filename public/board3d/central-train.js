import { bindTransit } from './center-transit-motion.mjs';

export function bindTrain(gltf) {
  if (!gltf.scene.getObjectByName('TR01_ROOT') || !gltf.scene.getObjectByName('TR01_A_BODY')) {
    throw new Error('环城列车缺少 TR01 刚性节点');
  }
  const drive = bindTransit(gltf.scene);
  if (typeof drive.setTime !== 'function') throw new Error('环城列车缺少时间驱动接口');
  drive.setTime(0);
  return { apply: seconds => drive.setTime(seconds), dispose() {} };
}
