import { BufferGeometry, Float32BufferAttribute, Mesh, ShadowMaterial } from './vendor/three.module.min.js';
import { embeddedGlb, loadGlb } from './glb-assets.js?v=31';

export const BOARD_BODY_ASSET = 'bay-board-m02.glb';
const sourceHash = '1f86d192a5d68a806f3391a5c370ce530b1647a8ae8b41f90a2e84a7599ce9b0';

function streetShadows() {
  const vertices = [], indices = [];
  function strip(x0, z0, x1, z1) {
    const i = vertices.length / 3;
    for (const [x, z] of [[x0,z0],[x0,z1],[x1,z1],[x1,z0]]) vertices.push(x,.622,z);
    indices.push(i,i+1,i+2,i,i+2,i+3);
  }
  strip(-6.04,4.51,6.04,6.04); strip(-6.04,-6.04,6.04,-4.51);
  strip(-6.04,-4.51,-4.51,4.51); strip(4.51,-4.51,6.04,4.51);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(vertices,3));
  geometry.setIndex(indices); geometry.computeVertexNormals();
  const mesh = new Mesh(geometry,new ShadowMaterial({opacity:.30,depthWrite:false}));
  mesh.receiveShadow = true;
  mesh.name = 'M02-contact-shadows';
  return mesh;
}

export async function loadBoardBody(tiles, anisotropy, opts = {}) {
  const bytes = embeddedGlb('bg01-m02');
  const { scene } = await loadGlb(bytes ? null : BOARD_BODY_ASSET, bytes, opts);
  const board = scene.getObjectByName('BG01-M02');
  if (board?.userData.sourceHash !== sourceHash) throw Error('棋盘版本不符');
  const anchors = new Map();
  for (const { index, name, xyz } of board.userData.anchors) {
    const tile = tiles[index];
    if (!tile?.data.g || tile.data.n !== name || Math.abs(xyz[1]-.620)>.0001 ||
        Math.abs(xyz[0]-tile.cx)>tile.w/2 || Math.abs(xyz[2]-tile.cz)>tile.d/2) {
      throw Error('棋盘安装位未对齐 · '+name);
    }
    anchors.set(index,xyz);
  }
  if (anchors.size !== tiles.filter(t=>t.data.g).length) throw Error('地产安装位不齐');
  board.traverse(o => {
    if (o.material?.map) o.material.map.anisotropy = Math.min(anisotropy,8);
  });
  board.add(streetShadows());
  return {board,anchors};
}
