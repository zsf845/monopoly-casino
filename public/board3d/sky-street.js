// 可选棋盘的静态构图与共享模型。只在 ?board=sky 时加载，无独立渲染循环。
import * as T from './vendor/three.module.min.js';
import { loadGlb, resolveAssetUrl } from './glb-assets.js?v=36';

const HALF_PI = Math.PI / 2;
const FACE = { S: 0, N: Math.PI, E: HALF_PI, W: -HALF_PI };
const STREETS = {
  brown: '#9d4224', lightblue: '#096e9d', pink: '#b12c73', red: '#9f2138',
  orange: '#cb5417', yellow: '#a27106', green: '#087b72', darkblue: '#4437a4'
};

function fixed(parent, mesh, name) {
  mesh.name = name;
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;
  parent.add(mesh);
  return mesh;
}

function canvasMap(w, h, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  paint(canvas.getContext('2d'));
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// 步道嵌线单独合批，透明底让 C03 的石材和动态阴影透出来。
function inlays(board, poses, lane, top) {
  const map = canvasMap(384, 224, ctx => {
    ctx.strokeStyle = '#ba8145';
    ctx.lineWidth = 3;
    ctx.strokeRect(1, 7, 382, 210);
    ctx.fillStyle = '#d89637';
    ctx.fillRect(0, 0, 384, 5);
    ctx.fillRect(0, 219, 384, 5);
    ctx.translate(192, 112);
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = i % 2 ? '#e9ae56' : '#af742c';
      ctx.beginPath();
      ctx.moveTo(0, -24);
      ctx.lineTo(5, -5);
      ctx.lineTo(24, 0);
      ctx.lineTo(0, 0);
      ctx.fill();
      ctx.rotate(HALF_PI);
    }
  });
  const geo = new T.PlaneGeometry(1, lane).rotateX(-HALF_PI);
  const mesh = new T.InstancedMesh(geo, new T.MeshBasicMaterial({
    map, transparent: true, depthWrite: false, toneMapped: false
  }), poses.length);
  const matrix = new T.Matrix4();
  poses.forEach((m, i) => {
    matrix.extractRotation(m).setPosition(m.elements[12], top + .0014, m.elements[14]);
    mesh.setMatrixAt(i, matrix);
  });
  fixed(board, mesh, 'sky.walkway-inlays');
}

// 一张纹样图集，一批内外两排旗。布面中心略下垂，底角外卷；每个街区独立配色及纹章。
function banners(group, properties, half, top) {
  const map = canvasMap(8 * 128, 160, ctx => {
    Object.values(STREETS).forEach((color, i) => {
      ctx.save();
      ctx.translate(i * 128, 0);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 128, 160);
      ctx.strokeStyle = '#ffcf68';
      for (const [pad, line] of [[5, 7], [12, 2]]) {
        ctx.lineWidth = line;
        ctx.strokeRect(pad, pad, 128 - 2 * pad, 160 - 2 * pad);
      }
      ctx.fillStyle = '#ffedb0';
      ctx.font = 'bold 80px "Segoe UI Symbol", serif';
      ctx.textAlign = 'center';
      ctx.fillText(['♜', '☽', '✿', '☀', '♦', '♛', '♣', '✦'][i], 64, 102);
      ctx.restore();
    });
  });
  const geo = new T.PlaneGeometry(1, 1, 12, 5);
  const pos = geo.attributes.position;
  for (let k = 0; k < pos.count; k++) {
    const x = pos.getX(k), v = .5 - pos.getY(k);
    pos.setXYZ(k, x, -v * (1 - .43 * Math.abs(x)), .033 * Math.cos(4 * Math.PI * x) + .11 * v * v);
  }
  geo.computeVertexNormals();
  const mat = new T.MeshStandardMaterial({ map, side: T.DoubleSide });
  // UV 保持在各自图格内，避免线性采样串色。
  mat.onBeforeCompile = shader => {
    shader.vertexShader = 'attribute float crest;\n' + shader.vertexShader.replace('#include <uv_vertex>',
      '#include <uv_vertex>\n vMapUv.x = (crest + .012 + .976 * vMapUv.x) / 8.;');
  };
  const flags = new T.InstancedMesh(geo, mat, properties.length * 2);
  const crests = new Float32Array(flags.count);
  const keys = Object.keys(STREETS);
  const pose = new T.Object3D();
  let k = 0;
  for (const t of properties) {
    for (const outer of [true, false]) {
      const r = outer ? half + .03 : half - 1.58;
      pose.position.set(t.name.horiz ? t.cx : Math.sign(t.cx) * r, top - .105,
        t.name.horiz ? Math.sign(t.cz) * r : t.cz);
      pose.rotation.y = FACE[t.side] + (outer ? 0 : Math.PI);
      pose.scale.setScalar(outer ? .60 : .49);
      pose.updateMatrix();
      crests[k] = keys.indexOf(t.data.g);
      flags.setMatrixAt(k++, pose.matrix);
    }
  }
  geo.setAttribute('crest', new T.InstancedBufferAttribute(crests, 1));
  fixed(group, flags, 'sky.district-banners');
}

// 多处灯光共享贴图和一个面向相机的批次。不开后处理、阴影或逐帧回调。
function lights(group, points) {
  const map = canvasMap(96, 96, ctx => {
    const g = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
    g.addColorStop(0, '#fff0a9');
    g.addColorStop(.25, '#ffb440a0');
    g.addColorStop(1, '#ffab2000');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 96, 96);
  });
  const mat = new T.MeshBasicMaterial({ map, blending: T.AdditiveBlending, opacity: .30,
    transparent: true, depthWrite: false, toneMapped: false });
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
      vec4 mvPosition = modelViewMatrix * instanceMatrix[3];
      mvPosition.xy += position.xy * vec2(instanceMatrix[0].x, instanceMatrix[1].y);
      gl_Position = projectionMatrix * mvPosition;
    `);
  };
  const glows = new T.InstancedMesh(new T.PlaneGeometry(), mat, points.length);
  const m = new T.Matrix4();
  points.forEach(([x,y,z,w,h], i) => glows.setMatrixAt(i, m.makeScale(w,h,1).setPosition(x,y,z)));
  fixed(group, glows, 'sky.soft-light');
}

function assemble(parts, { tiles, top, half, road, anisotropy }) {
  const board = new T.Group();
  board.name = 'MC18-Sky-Street';
  const houses = new Map();
  const batches = new Map();
  const matrix = new T.Matrix4(), rotation = new T.Quaternion(), up = new T.Vector3(0,1,0);
  const pos = new T.Vector3(), scale = new T.Vector3();
  function place(id, x, y, z, sx, yaw = 0, sy = sx, sz = sx) {
    if (!batches.has(id)) batches.set(id, []);
    batches.get(id).push(matrix.compose(pos.set(x, y, z), rotation.setFromAxisAngle(up, yaw),
      scale.set(sx, sy, sz)).clone());
  }

  // 沿用游戏坐标。四角为完整 1.55 正方形，余下九格各由步道和独立浮岛拼接。
  const lane = 2 * (road - 4.5);
  const depth = 1.55 - lane;
  const properties = [];
  for (const t of tiles) {
    if (t.data.t === 'corner') {
      place('C08', t.cx, top - .683577 * t.w, t.cz, t.w);
      if (t.i !== 20) {
        const dx = Math.sign(t.cx), dz = Math.sign(t.cz);
        place('C09', t.cx + dx * .54, top, t.cz, .56);
        place('A08', t.cx + dx * .54, top, t.cz - dz * .37, .40);
      }
      continue;
    }
    const x = r => t.name.horiz ? t.cx : Math.sign(t.cx) * r;
    const z = r => t.name.horiz ? Math.sign(t.cz) * r : t.cz;
    const r = half - depth / 2;
    place('C03', x(road), top - .388179, z(road), 1, FACE[t.side], 1, lane / .585534);
    place('C07', x(r), top - .923995, z(r), 1, FACE[t.side], 1, depth);
    if (t.data.g) properties.push(t);
  }
  banners(board, properties, half, top);
  inlays(board, batches.get('C03'), lane, top);

  // A04 的实际珐琅嵌面位于局部 y=.160，圆心 z=.06030；朝南转向使原装台阶接连桥。
  const deck = { y: .81, z: 1.13 };
  const dial = 4.68;
  place('A04', 0, deck.y - dial * .16, deck.z + dial * .06030, dial, Math.PI);
  place('C04', 0, top - .624, 3.84, .956, 0, 1, 1.846);
  place('A07', 0, .69, -.896, 1.41, 0, .88, 1.44);
  const altarZ = -1.76;
  place('A05', 0, .66, altarZ, 2.86);
  place('TwinHalo', 0, 1.24, altarZ, .752);
  place('A01', 0, 1.41, altarZ, 1.53);
  place('SunHalo', 0, 3.298, altarZ, .69, 0, 1.5, .69);
  const glows = [[0,2.28,altarZ-.28,2.47,2.47], [0,1.38,altarZ,1.32,.47], [0,3.298,altarZ,1.34,.32]];
  for (const s of [-1, 1]) {
    place('A02', s * 1.82, .126, -1.85, 2.55, -s * .19);
    place('A03', s * 3.22, -.012, 1.105, 1.93, -s * .39);
    place('A06', s * 2.52, .341, -.3725, 2.59, -s * 1.128, 2.29, 1.42);
    place('C04', s * 2.39, .274, 1.12, .744, HALF_PI, .842, 1.50);
    place('C04', s * 1.22, .362, -1.823, .628, HALF_PI, .77, .952);
    place('A08', s * .607, .807, -.758, .53);
    place('C09', s * .631, .772, -1.04, .62);
    glows.push([s*1.82,2.62,-1.85,.59,.59], [s*3.22,1.86,1.105,.56,.56], [s*.607,1.32,-.758,.52,.52]);
  }
  lights(board, glows);

  const counts = {};
  for (const { desc, scene } of parts) {
    const { id, key } = desc;
    const poses = batches.get(id);
    const halo = id.endsWith('Halo');
    scene.updateMatrixWorld(true);
    const meshes = [];
    scene.traverse(node => { if (node.isMesh) meshes.push(node); });
    if (!meshes.length || (!poses && meshes.length !== 1)) throw Error(key + ' 网格数量异常');
    counts[id] = poses?.length || 0;
    for (const node of meshes) {
      const { geometry, material } = node;
      if (Array.isArray(material) || !geometry.attributes.position || (!halo && !material.map && !material.name.endsWith('Inlay_mat1')))
        throw Error(key + ' 材质或几何异常');
      if (material.map) material.map.anisotropy = Math.min(8, anisotropy);
      if (id === 'C03') material.color.setRGB(.84, 1.26, 2.73);
      if (material.name === 'A04-Inlay_Inlay_mat0') material.color.setRGB(1.06, 1.22, 2.32);
      if (halo) { material.emissiveIntensity = id === 'SunHalo' ? 2.6 : .93; material.toneMapped = false; }
      if (id === 'A01') { material.emissive.set('#ffad48'); material.emissiveIntensity = .23; }
      geometry.applyMatrix4(node.matrixWorld);
      if (!poses) {
        geometry.scale(desc.scale, desc.scale, desc.scale);
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        houses.set(key, { geometry, material });
        continue;
      }
      const mesh = new T.InstancedMesh(geometry, material, poses.length);
      poses.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.receiveShadow = !halo;
      // 浮岛和步道仅接收楼宇/角色阴影，避免每次重烘再提交整圈十余万三角形。
      mesh.castShadow = !halo && !['C07', 'C08', 'C03', 'A04'].includes(id);
      fixed(board, mesh, key);
    }
  }
  return { board, houses, deck, counts, colors: STREETS };
}

// 同源背景是可选装饰。按视口等比裁切，在素材缺失时保留蓝天底色。
export function loadClouds(scene, cam, requestRender) {
  const sky = new T.Color('#668ac4');
  scene.background = sky;
  scene.fog.color.copy(sky);
  new T.TextureLoader().load(resolveAssetUrl('sky-street/sky.png'), tex => {
    if (scene.background !== sky) { tex.dispose(); return; }
    tex.colorSpace = T.SRGBColorSpace;
    tex.center.set(.5, .5);
    tex.userData.skyAspect = tex.image.width / tex.image.height;
    scene.background = tex;
    fitClouds(tex, cam.aspect);
    requestRender();
  }, undefined, () => console.warn('[board3d] 云海背景缺失，使用蓝天底色'));
}

export function fitClouds(tex, aspect) {
  const ratio = aspect / tex.userData?.skyAspect;
  if (ratio > 0) tex.repeat.set(Math.min(1, ratio), Math.min(1, 1 / ratio));
}

// 20 件只解码一次，最多四件并行。缺件时等待在途解码结束再释放整套，绝不挂半张盘。
export async function loadSkyStreet(descriptors, track, layout) {
  const lanes = Array.from({ length: 4 }, () => Promise.resolve());
  const parts = [];
  let fault = null;
  const requests = descriptors.map((desc, i) => track(desc.src, progress => {
    const k = i % lanes.length;
    const work = lanes[k].then(async () => {
      if (fault) throw fault;
      const { scene } = await loadGlb(desc.src, null, { onProgress: progress, retries: 0, timeoutMs: 9000 });
      parts.push({ desc, scene });
    });
    lanes[k] = work.catch(error => { fault ||= Error(desc.src + ' · ' + error.message); });
    return work;
  }));
  await Promise.allSettled(requests);
  try {
    if (fault) throw fault;
    return { ...assemble(parts, layout), loadClouds, fitClouds };
  } catch (error) {
    for (const part of parts) part.scene.traverse(node => {
      if (!node.isMesh) return;
      node.geometry.dispose();
      for (const mat of [node.material].flat()) {
        for (const tex of Object.values(mat)) if (tex?.isTexture) { tex.dispose(); tex.image?.close?.(); }
        mat.dispose();
      }
    });
    throw error;
  }
}
