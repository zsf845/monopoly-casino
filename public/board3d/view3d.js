/* ============================================================
   view3d.js —— 3D 棋盘渲染引擎（可挂载模块）
   ------------------------------------------------------------
   从 board3d/index.html 抽出来的纯渲染层：场景、地块、建筑、地标冠层、
   拐角小景、棋子走格、3D 骰盘、相机、自适应画质。**不含任何页面 UI**。

   用法（两种页面共用同一份代码）：
     import { B3D, tiles } from './view3d.js';
     B3D.mount(document.getElementById('stage'));   // 挂到容器上（自建 canvas）
     B3D.setState(state);                            // 服务端快照，形状同 2D
     B3D.resize();                                   // 容器尺寸变了

   约定：本模块之前必须先加载 model-contract.js（挂到 globalThis.MP3DModels）。
   调试口沿用 window.__MPB（headless 验收脚本都靠它）。
   ============================================================ */
import * as T from './vendor/three.module.min.js';
import {
  getSharedGLTFLoader,
  loadGlb,
  fetchGlbBuffer,
  resolveAssetUrl,
  normalizeAssetRelPath,
  getAssetBaseInfo,
  setAssetBase,
  getGlbBufferRecord,
  getGlbCacheStats,
  estimateGlbBytes,
  collectAllGlbAssets
} from './glb-assets.js?v=36';
import * as SkeletonUtils from './vendor/SkeletonUtils.js';
import { districtAsset, retainDistrictAssets, districtInfo } from './district-assets.js?v=36';
import { loadBoardBody, BOARD_BODY_ASSET } from './board-body.js?v=36';
import { createFacilityLayer, shadeFacility, FACILITY_ASSETS } from './facility-assets.js?v=36';
import { createCitySky } from './city-sky.js';

let hostVisible = true;
function canRender() {
  return hostVisible && !(typeof document !== 'undefined' && document.hidden);
}

const SERVER_HOP_MS = (typeof window !== 'undefined' && Number(window.MP_HOP_MS) > 0) ? Number(window.MP_HOP_MS) : 165;

const M = globalThis.MP3DModels;
if (!M) throw new Error('model-contract.js 未加载（view3d.js 之前要先引 model-contract.js）');
const SKY_REQUESTED = new URLSearchParams(location.search).get('board') === 'sky';
let skyBoard = null, skyFault = '';
const useSky = () => SKY_REQUESTED && !skyFault && !editingLayout;
const hasSky = () => !!skyBoard && useSky();
const maxDPR = SKY_REQUESTED ? 2 : 3;

/* ============================================================
   1. 真实棋盘数据（与 2D src/board.js 逐格一致）
   ============================================================ */
const GROUPS = {
  brown:'#a16207', lightblue:'#38bdf8', pink:'#e879f9', orange:'#fb923c',
  red:'#8b5cf6', yellow:'#facc15', green:'#06b6d4', darkblue:'#3b82f6'
};

const BOARD = [
  {n:'起点',   t:'corner', i:'🏁'}, {n:'桂林', g:'brown',     p:60},
  {n:'命运',   t:'icon'},           {n:'丽江', g:'brown',     p:60},
  {n:'所得税', t:'icon'},           {n:'京广铁路', t:'icon',  p:200, k:'railroad'},
  {n:'兰州',   g:'lightblue', p:100},{n:'机会', t:'icon'},
  {n:'银川',   g:'lightblue', p:100},{n:'西宁', g:'lightblue', p:120},
  {n:'监狱',   t:'corner', i:'🔒'}, {n:'哈尔滨', g:'pink',    p:140},
  {n:'国家电网', t:'icon',  p:150, k:'utility'}, {n:'长春', g:'pink',      p:140},
  {n:'沈阳',   g:'pink',    p:160}, {n:'京沪铁路', t:'icon',  p:200, k:'railroad'},
  {n:'成都',   g:'red',     p:220}, {n:'命运', t:'icon'},
  {n:'重庆',   g:'red',     p:220}, {n:'昆明', g:'red',       p:240},
  {n:'游乐场', t:'corner', i:'🎡'}, {n:'郑州', g:'orange',    p:180},
  {n:'机会',   t:'icon'},           {n:'济南', g:'orange',    p:180},
  {n:'青岛',   g:'orange',  p:200}, {n:'陇海铁路', t:'icon',  p:200, k:'railroad'},
  {n:'武汉',   g:'yellow',  p:260}, {n:'南京', g:'yellow',    p:260},
  {n:'自来水', t:'icon',    p:150, k:'utility'}, {n:'苏州', g:'yellow',    p:280},
  {n:'入狱',   t:'corner', i:'👮'}, {n:'广州', g:'green',     p:300},
  {n:'深圳',   g:'green',   p:300}, {n:'命运', t:'icon'},
  {n:'东莞',   g:'green',   p:320}, {n:'哈大铁路', t:'icon',  p:200, k:'railroad'},
  {n:'机会',   t:'icon'},           {n:'北京', g:'darkblue',  p:350},
  {n:'奢侈税', t:'icon'},           {n:'上海', g:'darkblue',  p:400}
];

/* ============================================================
   1b. state（只读，形状与真 state 完全一致）
   ------------------------------------------------------------
   来源是 server 房间快照：
     s.board[i]   = { owner:'p1'|null, houses:0~5, landmark:0~30, mortgaged:bool }
     s.players[]  = { id, name, color, pos:0~39 }
   本页不自己造字段、不写 state，只在 setState 时整块替换后重建。
   `houses` 与 `landmark` 是两个**独立维度**：
     houses 5 = 旅馆（rent[5]），不是地标；landmark 每层 ×2，加盖时归零（升级即重建）。
     铁路 / 公用事业的 houses 0~3 是扩能 / 扩容等级，不是房子。
   ============================================================ */
const EMPTY_CELL = { owner: null, houses: 0, landmark: 0, mortgaged: false };

const DEMO_SEED = {
  players: [
    { id: 'p1', name: '小林', emoji: '🦊', color: '#e24b4a', pos: 1 },
    { id: 'p2', name: '阿岚', emoji: '🐨', color: '#378add', pos: 9 },
    { id: 'p3', name: '老周', emoji: '🐰', color: '#1d9e75', pos: 24 },
    { id: 'p4', name: 'Yuki', emoji: '🦁', color: '#ef9f27', pos: 5 },
    { id: 'p5', name: '大熊', emoji: '🐯', color: '#a855f7', pos: 26 },
    { id: 'p6', name: '喵',   emoji: '🐼', color: '#e879f9', pos: 5 }    // 与 Yuki 同格：验同格多子错开
  ],
  /* 只写有主的格子：o=owner h=houses l=landmark m=mortgaged */
  cells: {
    1:  { o: 'p1', h: 5 },            // 桂林 旅馆
    3:  { o: 'p1', h: 5, l: 3 },       // 丽江 旅馆 + 3 层地标
    5:  { o: 'p2', h: 2 },             // 京广铁路 扩能 2 级
    6:  { o: 'p2', h: 3 },
    8:  { o: 'p2', h: 4 },
    9:  { o: 'p2', h: 2, l: 1 },
    11: { o: 'p3', h: 1 },
    12: { o: 'p4', h: 1 },             // 国家电网 扩容 1 级
    13: { o: 'p3', h: 2 },
    14: { o: 'p3', h: 3, l: 5 },       // 沈阳 5 层地标 → 视觉封顶 3 环 + 高尖
    15: { o: 'p4', h: 3, l: 1 },       // 京沪铁路 扩能 3 级 + 1 层地标
    16: { o: 'p4', h: 4 },
    18: { o: 'p4', l: 1 },             // 重庆 **空地**立地标 → 必须自带基座
    19: { o: 'p4', h: 2 },
    21: { o: 'p5', h: 1 },
    23: { o: 'p5', m: true },          // 济南 空地抵押
    24: { o: 'p5', h: 3 },
    25: { o: 'p5', h: 1 },
    26: { o: 'p5', h: 4, m: true },    // 武汉 抵押
    27: { o: 'p5', h: 2 },
    28: { o: 'p6', h: 2 },             // 自来水 扩容 2 级
    29: { o: 'p6' },
    31: { o: 'p6', h: 1 },
    32: { o: 'p6', h: 2 },
    34: { o: 'p6', h: 4 },
    35: { o: 'p3' },                   // 哈大铁路 未扩能
    37: { o: 'p3', h: 5 },             // 北京 旅馆
    39: { o: 'p6', h: 5, l: 1 }        // 上海 旅馆 + 1 层
  }
};

/* 任何来源（真 state / 本页假数据 / 调试口）都先抹成这一个形状再消费：
   缺字段补默认、数值夹到合法区间，渲染层就不必到处兜底。 */
function normalizeState(s) {
  const src = (s && s.board) || [];
  const board = BOARD.map((d, i) => {
    const c = src[i] || {};
    return {
      owner: c.owner == null ? null : c.owner,
      houses: Math.max(0, Math.min(5, Math.trunc(Number(c.houses) || 0))),
      landmark: Math.max(0, Math.min(30, Math.trunc(Number(c.landmark) || 0))),
      mortgaged: !!c.mortgaged
    };
  });
  const players = ((s && s.players) || []).map(p => ({
    id: p.id, name: p.name, color: p.color, isBot: !!p.isBot,
    /* emoji 给归属头像牌的 CanvasTexture 用；state 里本来就带，之前漏拷了 */
    emoji: typeof p.emoji === 'string' ? p.emoji : '',
    pos: Math.max(0, Math.min(39, Math.trunc(Number(p.pos) || 0))),
    money: (typeof p.money === 'number' && Number.isFinite(p.money)) ? p.money : null,
    /* 出局 / 离场（v2.13）：2D 的 syncTokens 是 display:none 把棋子藏掉，
       3D 原来照样渲染 —— 破产的人还完整站在盘上，读起来像「还在局内」。 */
    out: !!(p.out || p.bankrupt || p.left)
  }));
  /* 当前回合（v2.13）：2D 靠玩家卡片的「行动中」标签，手机竖屏那张卡片是收起的，
     盘面上又一个字没有 —— 只能去读底部那行小字。渲染层要能自己标出谁在行动。 */
  const tv = s ? s.turnIndex : undefined;
  const turnIndex = (typeof tv === 'number' && tv >= 0 && tv < players.length) ? Math.trunc(tv) : -1;
  /* 挂牌 / 拍卖（v2.13）：2D 有 .tile.listed 徽标与拍卖条，3D 原来什么都不显示。
     这里只带「哪几格」，价格 / 卖家 / 倒计时仍由 2D 弹窗负责。 */
  const listed = [];
  for (const l of ((s && s.listings) || [])) {
    const i = Math.trunc(Number(l && l.tile));
    if (i >= 0 && i < BOARD.length && listed.indexOf(i) < 0) listed.push(i);
  }
  const a = s && s.auction;
  const at = a && a.kind === 'deed' ? Math.trunc(Number(a.tile)) : -1;
  return {
    board, players, turnIndex, listed,
    auctionTile: (at >= 0 && at < BOARD.length) ? at : -1
  };
}

function seedState(seed) {
  const board = BOARD.map(() => Object.assign({}, EMPTY_CELL));
  for (const k in seed.cells) {
    const c = seed.cells[k];
    Object.assign(board[+k], {
      owner: c.o || null, houses: c.h | 0, landmark: c.l | 0, mortgaged: !!c.m
    });
  }
  return normalizeState({ board, players: seed.players });
}

// 对局及指定房间的观战页等待首份快照，避免预先显示演示建筑、下载用不到的地区模型。
const liveBoard = !!(typeof document !== 'undefined' && document.getElementById('board3dView')) ||
  !!(typeof location !== 'undefined' && new URLSearchParams(location.search).get('room'));
let ST = liveBoard ? normalizeState(null) : seedState(DEMO_SEED);
const cellOf = (i) => ST.board[i] || EMPTY_CELL;
/* 格子类型决定 houses 的语义：property 是房子，railroad/utility 是扩能/扩容 */
const tileKind = (t) => t.data.k || (t.data.g ? 'property' : 'other');
const playerColor = (id) => {
  const p = ST.players.find(q => q.id === id);
  return p ? p.color : '#8fa3bd';
};

/* ============================================================
   2. 棋盘几何（与 2D gridPos / 1.55fr + 9×1fr 一致）
   ============================================================ */
/* 边格数来自契约拓扑；棋盘宽 / edgeStart 都用它，避免 9 散落两处（改契约后刷新页面生效） */
const SIDE_TILES = M.Models.get('track').straightTiles;
const U = 1, CORNER = 1.55, W = CORNER * 2 + SIDE_TILES * U, HALF = W / 2;
const Y0 = 0.44, TH = 0.18;          /* 底座厚度：0.62 时透视侧面大片死黑，压到 0.44 */
const TILE_TOP = Y0 + TH;            /* 地块顶面 = 一切贴面 / 建筑的落地基准 */
const INNER = HALF - CORNER;         /* 4.50：地块内侧面到棋盘中心 */

/* ---------- 道路 + 卡片的分层（内 → 外，地块进深预算 4.50 ~ 6.05 = 1.55） ----------
   路**穿过地块**：只穿 4 条直边，到拐角 4 格中断（角格是街口，不铺沥青）。
   分层顺序由用户定：道路贴最内圈 → 建筑在路外 → 名称卡片压到地块**最外侧**。
     地块内侧面 4.50 │ 沥青 4.52~5.06 │ 建筑前脸 5.12（hotel 到 5.62）│ 名称卡 5.69~5.97 │ 外沿 6.05
   为什么名称放最外侧：它是「门牌」，从棋盘外沿往里读最顺；建筑夹在路与门牌之间，
   正好形成「马路 → 门面 → 招牌」的街景层次，卡片也不再被楼挡住。
   为什么路必须贴内沿：中央空地四角被 1.55² 的角格吃到 4.50，
   路再往外就把整块地切成两半、建筑与门牌都没地方站。
   色带是 2D 卡片上的「颜色基底」，抬高 0.04 做成一张贴上去的门牌卡，不是印在地块面上。 */
/* ---------- 场景参数：全部来自契约（v2.2 的 track / scene） ----------
   以前这里是 ROAD / BAND_* / CELL_* 一堆页面级 const，换张门牌或改泊位都要改渲染层。
   现在只改 model-contract.js（或 __MPB.setModel / setRoad / setScene）即可。
   ⚠ register() 每次返回**新的冻结对象**，所以这些缓存必须在 relayout() 里重新取；
     派生半径一律走函数现算，不缓存结果。 */
let ROAD, SC, BAND_W, BAND_D, BAND_H, BAND_NEUTRAL, BAND_QUAD_LIFT;
let CELL_W, CELL_H, COLS, FONT_NAME, FONT_SIZE, FONT_MIN, FONT_PAD;
let INK_LIGHT, INK_DARK, LUM_TH;
function syncScene() {
  ROAD = M.Models.get('track');
  SC   = M.Models.get('scene');
  BAND_W = SC.band.w; BAND_D = SC.band.d; BAND_H = SC.band.h;
  BAND_NEUTRAL = SC.band.neutral; BAND_QUAD_LIFT = SC.band.quadLift;
  const tx = SC.nameText;
  CELL_W = tx.cellW; CELL_H = tx.cellH; COLS = tx.cols;
  FONT_NAME = tx.font; FONT_SIZE = tx.size; FONT_MIN = tx.minSize; FONT_PAD = tx.pad;
  INK_LIGHT = tx.light; INK_DARK = tx.dark; LUM_TH = tx.lumThreshold;
}
syncScene();
const ROAD_IN  = () => INNER + ROAD.gap;                                  /* 4.52 */
const ROAD_OUT = () => ROAD_IN() + ROAD.width;                            /* 5.06 */
const ROAD_C   = () => (ROAD_IN() + ROAD_OUT()) / 2;                      /* 4.79 = 泊位 */
const FRONT    = () => ROAD_OUT() + ROAD.houseGap;                        /* 5.12 建筑前脸 */
const BAND_C   = () => HALF - SC.band.inset - BAND_D / 2;                 /* 5.83 名称卡中心（最外侧） */
/* 该格沿法线方向「离棋盘中心多远」，南北边看 z 深，东西边看 x 宽 */
const depthOf = t => (t.side === 'N' || t.side === 'S') ? t.d : t.w;
/* ⚠️「朝棋盘外」的符号只能由格心坐标现算，别信 side 标签：
   gridPos 里 'N' 落在 -z、'S' 落在 +z、'W' 落在 -x、'E' 落在 +x，
   按标签写死符号会把色带 / 建筑整排镜像到棋盘对面那条边上（v2.1 的实测 bug）。 */
const outSign = t => (t.side === 'N' || t.side === 'S')
  ? (t.cz >= 0 ? 1 : -1)
  : (t.cx >= 0 ? 1 : -1);

function gridPos(i) {
  if (i <= 10) return { r: 11, c: 11 - i, s: 'S' };
  if (i <= 20) return { r: 21 - i, c: 1, s: 'W' };
  if (i <= 30) return { r: 1, c: i - 19, s: 'N' };
  return { r: i - 29, c: 11, s: 'E' };
}
const edgeStart = k => k === 1 ? 0 : k === 11 ? CORNER + SIDE_TILES * U : CORNER + (k - 2) * U;
const edgeSize  = k => (k === 1 || k === 11) ? CORNER : U;

function tileRect(i) {
  const p = gridPos(i);
  const sx = edgeStart(p.c), sz = edgeStart(p.r);
  const w = edgeSize(p.c), d = edgeSize(p.r);
  return { cx: sx + w / 2 - HALF, cz: sz + d / 2 - HALF, w, d, side: p.s };
}

/* ============================================================
   3. 渲染器 / 场景 / 灯光
   ============================================================ */
/* 画布：页面里已有 <canvas id="cv"> 就直接用；没有则由本模块建一个，
   等 mount(container) 时再挂进去（2D 对局页走这条路）。 */
const canvas = (() => {
  const had = document.getElementById('cv');
  if (had) return had;
  const c = document.createElement('canvas');
  c.id = 'cv';
  /* touch-action:none 由引擎自己带上（不依赖宿主页 CSS）：触屏上拖动默认会被
     浏览器当成滚动接管，pointerdown 后立刻 pointercancel → 拖拽失效（手机上"转不动"） */
  c.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
  return c;
})();
let renderer;
try {
  renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false });
} catch (err) {
  /* 手机上常见：浏览器禁用 / 不支持 WebGL —— 给人话而不是黑屏 */
  const _h = document.getElementById('hud');
  if (_h) _h.textContent = '此浏览器无法创建 WebGL 画布，请换 Chrome/Safari 或检查「硬件加速」设置';
  throw err;
}
/* v2.21：像素比上限 2 → 3。
   实测（同一处牌面、按物理像素对齐）：
     · 手机 dpr3、上限 2 → 缓冲 750×1408，牌面在缓冲里 41.8px，却要铺满 1125 物理像素
       —— 浏览器双线性放大 **1.5×**，画面整体发虚；4 个字每个只剩 10px，糊成一团。
     · 上限 3 → 缓冲 1125×2112，牌面 62.7px，1:1 落到物理像素，字的外形能认出来。
   桌面（dpr 1~2）不受影响 —— min() 取的就是原值，1.0 的软放大一直成立。
   代价是像素量 1.06M → 2.38M（2.25×），所以降档保底同步抬到 1.5（见 setQuality）。 */
renderer.setPixelRatio(Math.min(devicePixelRatio, maxDPR));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;          // 静态场景：只烘一次
renderer.outputColorSpace = T.SRGBColorSpace;

const BG = '#070b12';
const scene = new T.Scene();
scene.background = new T.Color(BG);
scene.fog = new T.Fog(BG, 30, 70);
const legacyBody = new T.Group();
legacyBody.visible = false;
scene.add(legacyBody);
let bodyStatus = 'loading', bodyRequest = null, mountingPoints = null, authoredBody = null, editingLayout = false;

const skyDome = createCitySky();
scene.add(skyDome);

/* 暗夜人物柔和补光：保持深色底影但让脸部下颌、五官和服饰在暗夜街道上清晰立体，不过曝泛白 */
const hemi = new T.HemisphereLight(0xc8dcff, 0x2e2636, 0.92);
scene.add(hemi);

const dir = new T.DirectionalLight(0xfff3dc, 2.5);
dir.position.set(-8, 15, 10);
dir.castShadow = true;
dir.shadow.mapSize.set(2048, 2048);
{
  const sc = dir.shadow.camera;
  sc.left = -8.5; sc.right = 8.5; sc.top = 8.5; sc.bottom = -8.5;   // 棋盘 12.1 → 半幅 8.5 刚好
  sc.near = 1; sc.far = 42;
  sc.updateProjectionMatrix();
}
dir.shadow.bias = -0.0006;
dir.shadow.normalBias = 0.03;   // v2.11.2：0.02→0.03，给低配 1024² 大面积平面（中央广场）留出深度余量，抑制重烘时的自阴影抖动
scene.add(dir);

const rim = new T.DirectionalLight(0x6f8cff, 0.52);
rim.position.set(6, 7, -8);
scene.add(rim);

const warmFill = new T.DirectionalLight(0xffe6cf, 0.58);
warmFill.position.set(7, 5, 9);
scene.add(warmFill);

const cam = new T.PerspectiveCamera(SKY_REQUESTED ? 25 : 66, 1, 0.1, 140);

/* ============================================================
   4. 静态底座 / 桌台（程序化兜底与可编辑布局放入 legacyBody）
   ============================================================ */
const mEdge = new T.MeshStandardMaterial({ color:'#1d2b45', roughness:.65, metalness:.15 });
const mBase = new T.MeshStandardMaterial({ color:'#101a2e', roughness:.9,  metalness:.02 });

const table = new T.Mesh(new T.PlaneGeometry(80, 80),
  new T.MeshStandardMaterial({ color:'#0a1020', roughness:1, metalness:0 }));
table.rotation.x = -Math.PI / 2;
table.position.y = -0.012;
table.receiveShadow = true;
legacyBody.add(table);

const base = new T.Mesh(new T.BoxGeometry(W + 0.55, Y0, W + 0.55),
  [mEdge, mEdge, mBase, mBase, mEdge, mEdge]);
base.position.y = Y0 / 2;          /* 顶面 = Y0：地块底面正好落在 Y0，不再悬空出一道缝 */
base.receiveShadow = true;
legacyBody.add(base);

/* 中央区：三层。人行道（浅）→ 环形跑道（深）→ 中央广场（中） */
const inner = new T.Mesh(new T.PlaneGeometry(10.2, 10.2),
  new T.MeshStandardMaterial({ color: '#2c3c58', roughness: .95, metalness: 0 }));
inner.rotation.x = -Math.PI / 2;
inner.position.y = Y0 + SC.plaza.innerLift;
inner.receiveShadow = true;
legacyBody.add(inner);

/* ============================================================
   5. 40 格 + 建筑 / 地标冠层 / 归属条（桶式实例化合批）
   ============================================================ */
const layer = new T.Group();
scene.add(layer);

const TILE_MAT = new T.MeshStandardMaterial({ color:'#2c3d5c', roughness:.72, metalness:.06 });

const mtx = new T.Matrix4(), qt = new T.Quaternion(), vp = new T.Vector3(), vs = new T.Vector3();
const col = new T.Color();

const tiles = BOARD.map((d, i) => ({ ...tileRect(i), data: d, i }));

/* --- 5.1 格板 + 名称色带 --- */
const bodies = new T.InstancedMesh(new T.BoxGeometry(1, TH, 1), TILE_MAT, 40);
bodies.castShadow = bodies.receiveShadow = true;
legacyBody.add(bodies);

const BAND_MAT = new T.MeshStandardMaterial({ color: '#ffffff', roughness: .6, metalness: .04 });
const bands = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), BAND_MAT, tiles.length);
bands.receiveShadow = true;
legacyBody.add(bands);

/* 名称卡矩形：长边贴地块长边，短边贴**棋盘外沿**（中心半径 5.83，外沿 5.97）。
   角落格（1.55²）比普通格宽，卡片跟着放长，否则四个角看起来像贴了张小标签；
   名称 quad 与色带等大，文字按物理宽度居中缩放（见 nameTexture），不会被拉伸。 */
function bandRect(t) {
  const horiz = (t.side === 'N' || t.side === 'S');            // 南北边：长边沿 x
  const len = t.data.t === 'corner' ? (horiz ? t.w : t.d) - SC.band.cornerTrim : BAND_W;
  const d = BAND_C();
  if (horiz) {
    return { cx: t.cx, cz: outSign(t) * d, w: len, d: BAND_D, horiz: true };
  }
  return { cx: outSign(t) * d, cz: t.cz, w: BAND_D, d: len, horiz: false };
}

/* 地块本体与色带位置都是静态的，但调路宽要重算 → 包成可重建 */
function layoutTiles() {
  for (const t of tiles) {
    mtx.compose(vp.set(t.cx, Y0 + TH / 2, t.cz), qt.identity(), vs.set(t.w - SC.tile.shrink, 1, t.d - SC.tile.shrink));
    bodies.setMatrixAt(t.i, mtx);

    const br = bandRect(t);
    t.name = br;
    mtx.compose(vp.set(br.cx, TILE_TOP + BAND_H / 2, br.cz), qt.identity(), vs.set(br.w, BAND_H, br.d));
    bands.setMatrixAt(t.i, mtx);
    bands.setColorAt(t.i, col.set(t.data.g ? GROUPS[t.data.g] : BAND_NEUTRAL));
  }
  bodies.instanceMatrix.needsUpdate = true;
  bands.instanceMatrix.needsUpdate = true;
  if (bands.instanceColor) bands.instanceColor.needsUpdate = true;
}
layoutTiles();

/* --- 5.1b 名称图集：40 个格名画进一张 canvas，所有 quad 合并成 1 个 mesh ---
   为什么用图集：40 个独立材质 = 40 drawcall；合并 geometry + 单图集 = 1。
   底色 = 该格的分组色 / 中性色，和色带本体的 instanceColor 同源 —— 印上去就是一整张卡片。
   字色按底色亮度翻转：黄色 / 天蓝上白字会糊成一片。
   朝向规则：四边都「从各自的棋盘外侧正读」，字的 up 指向该边的棋盘外方向。
   默认镜头在北侧（-z），所以近端北边 11 格正读，远端南边倒读、东西两侧侧躺 —— 真实棋盘就是这样。 */
/* 图集单元尺寸 / 字体 / 字色都在契约 scene.nameText 里，syncScene() 已取出为 CELL_W 等 */
function nameTexture() {
  const cv = document.createElement('canvas');
  cv.width = CELL_W * COLS;
  cv.height = CELL_H * Math.ceil(tiles.length / COLS);
  const g = cv.getContext('2d');
  const FONT = FONT_NAME;
  const rects = [];

  tiles.forEach((t, k) => {
    const x0 = (k % COLS) * CELL_W, y0 = Math.floor(k / COLS) * CELL_H;
    const base = hasSky() ? (skyBoard.colors[t.data.g] || '#1d345d')
      : t.data.g ? GROUPS[t.data.g] : BAND_NEUTRAL;
    g.fillStyle = base;
    g.fillRect(x0, y0, CELL_W, CELL_H);
    if (hasSky()) {
      g.strokeStyle = '#ffd98a';
      g.lineWidth = 4;
      g.strokeRect(x0 + 3, y0 + 3, CELL_W - 6, CELL_H - 6);
    }

    const c = new T.Color(base);
    const lum = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
    g.fillStyle = lum > LUM_TH ? INK_DARK : INK_LIGHT;

    /* 名称 quad 与色带盒顶面等大；角格色带放长到 1.43，UV 若仍按整个单元铺满，
       字会被横向拉伸 1.6×。所以底色铺满整格、文字按「物理宽度」反压一次，
       所有格子（含东西边）落地的字号 / 字宽完全一致。 */
    const longLen = Math.max(t.name.w, t.name.d);
    const sx = BAND_W / longLen;

    let fs = hasSky() ? 66 : FONT_SIZE;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    do { fs -= 2; g.font = `700 ${fs}px ${FONT}`; }
    while (g.measureText(t.data.n).width > CELL_W - FONT_PAD && fs > FONT_MIN);
    g.save();
    g.translate(x0 + CELL_W / 2, y0 + CELL_H / 2 + 1);
    g.scale(sx, 1);
    g.fillText(t.data.n, 0, 0);
    g.restore();

    rects.push({
      u0: x0 / cv.width, u1: (x0 + CELL_W) / cv.width,
      v0: 1 - (y0 + CELL_H) / cv.height, v1: 1 - y0 / cv.height
    });
  });

  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());   // 斜视时字不糊
  return { tex, rects };
}

let nameMesh = null;

function buildNames() {
  if (!legacyBody.visible && !hasSky()) return;
  if (nameMesh) {
    nameMesh.removeFromParent();
    nameMesh.geometry.dispose();
    nameMesh.material.map.dispose();
    nameMesh.material.dispose();
  }
  const { tex, rects } = nameTexture();

  const pos = [], uv = [], idx = [];
  const e = new T.Euler(), m4 = new T.Matrix4(), q4 = new T.Quaternion();
  const p4 = new T.Vector3(), one = new T.Vector3(1, 1, 1), v4 = new T.Vector3();
  const CX = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

  tiles.forEach((t, k) => {
    const br = t.name;
    const ry = t.side === 'S' ? 0 : t.side === 'N' ? Math.PI
             : t.side === 'W' ? -Math.PI / 2 : Math.PI / 2;
    /* 'YXZ'：先绕 X 放平（法线朝 +y），再绕 Y 转到该边的阅读方向 */
    q4.setFromEuler(e.set(-Math.PI / 2, ry, 0, 'YXZ'));
    m4.compose(p4.set(br.cx, TILE_TOP + BAND_H + BAND_QUAD_LIFT, br.cz), q4, one);

    const R = rects[k], base = k * 4;
    /* quad 与色带盒顶面**完全等大**：长边 = 切向、短边 = 径向。
       旧写法 min(br.w, BAND_W) 有两个 bug：
         · 东西边 br.w 恰好是 0.28 的径向厚度 → quad 变成 0.28²，字被压成 1/3 宽；
         · 角格只印中间 0.88，露出的色带顶面与 quad 材质亮度不同 → 看成「两个图层」。
       现在统一取 max/min，quad 盖满色带顶面，卡片只有一层。 */
    const qw = Math.max(br.w, br.d);       // 切向 0.88（角格 1.43）
    const qd = Math.min(br.w, br.d);       // 径向 0.28
    for (let j = 0; j < 4; j++) {
      v4.set(CX[j][0] * qw / 2, CX[j][1] * qd / 2, 0).applyMatrix4(m4);
      pos.push(v4.x, v4.y, v4.z);
    }
    uv.push(R.u0, R.v0, R.u1, R.v0, R.u1, R.v1, R.u0, R.v1);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();

  /* 不透明：底色已经烧进图集，和色带盒的顶面完全重合 → 不做透明排序，也不吃光照 */
  nameMesh = new T.Mesh(geo, new T.MeshBasicMaterial({ map: tex }));
  nameMesh.name = 'tile-names';
  if (hasSky()) {
    nameMesh.material.toneMapped = false;
    nameMesh.renderOrder = 8;
    nameMesh.userData.orientation = 0;
  }
  (hasSky() ? skyBoard.board : legacyBody).add(nameMesh);
}
buildNames();

// 全景阶段优先显示地名，低角度看街道时仍遵守真实遮挡。
// 仅在读字方向跨过临界角时对调 UV，不重建图集、不逐帧分配对象。
const NAME_SIDE = { S: 1, W: 2, N: 4, E: 8 };
function orientSkyNames() {
  nameMesh.material.depthTest = view.el < .84 || view.d < 17;
  const c = Math.cos(view.az), s = Math.sin(view.az);
  const facing = (c > .4 ? 4 : c < -.4 ? 1 : 0) | (s > .4 ? 2 : s < -.4 ? 8 : 0);
  const changed = nameMesh.userData.orientation ^ facing;
  if (!changed) return;
  const uv = nameMesh.geometry.attributes.uv;
  for (const t of tiles) {
    if (!(changed & NAME_SIDE[t.side])) continue;
    for (let i = t.i * 4; i < t.i * 4 + 2; i++) {
      const u = uv.getX(i), v = uv.getY(i);
      uv.setXY(i, uv.getX(i + 2), uv.getY(i + 2));
      uv.setXY(i + 2, u, v);
    }
  }
  uv.needsUpdate = true;
  nameMesh.userData.orientation = facing;
}

/* --- 5.2 建筑 / 地标冠层 / 归属条：三个独立维度，各自合批 ---
   维度一 houses   → 建筑体量（地段 GLB / 占位体；铁路/公用是设施或 station 扩能单元）
   维度二 landmark → 楼顶冠层（crownLayers 给的是一串单元，不是一个档位）
   维度三 owner    → 地块归属条（沿棋盘外沿的一条色条） */
const houseMeshes = [];
const houseUp = new T.Vector3(0, 1, 0);
const facadeYaw = { S: 0, N: Math.PI, E: Math.PI / 2, W: -Math.PI / 2 };
const districtAnisotropy = renderer.capabilities.getMaxAnisotropy();
const facilities = createFacilityLayer(districtAnisotropy);
const capacityMesh = new T.InstancedMesh(new T.BoxGeometry(.15, .032, .048),
  new T.MeshBasicMaterial({ color: 0xffffff }), 6 * 3);
capacityMesh.name = 'civic-capacity';
capacityMesh.frustumCulled = false;
capacityMesh.count = 0;
layer.add(capacityMesh);
/* 冠层按「形状」分批：同形状共用 1 个 InstancedMesh（默认全 cyl → 仍是 1 drawcall），
   换形状（torus / sphere / box…）只是多一批，层数再多也不涨。 */
const crownMesh = { cur: null, list: [] };

/* 每个动态桶一份独立材质：合批靠 InstancedMesh，不靠共享材质，
   这样重建时 dispose 掉旧材质不会误伤别人正在用的材质（v1 就是共享 HOUSE_MAT 又 dispose）。 */
const instMat = () => new T.MeshStandardMaterial({ color: 0xffffff, roughness: .55, metalness: .05 });

function dropMesh(bucket, list) {
  if (!bucket.cur) return;
  layer.remove(bucket.cur);
  bucket.cur.geometry.dispose();
  bucket.cur.material.dispose();
  bucket.cur = null;
  if (list) list.length = 0;
}

/* 多网格句柄：冠层一批不定几个 mesh，统一走这个 */
function dropBucket(bucket) {
  if (!bucket.list) return dropMesh(bucket);
  for (const m of bucket.list) { layer.remove(m); m.geometry.dispose(); m.material.dispose(); }
  bucket.list.length = 0;
  bucket.cur = null;
}

/* 单位几何：尺寸全交给实例缩放，所以每种形状只建一次 -->
   同形状的层无论多少都只有 1 个 drawcall。topRatio / seg 只对 cyl 生效。 */
function unitGeo(geo, topRatio, seg) {
  const n = seg || 10;
  const tr = topRatio == null ? 0.84 : topRatio;
  switch (geo) {
    case 'box':    return new T.BoxGeometry(1, 1, 1);
    case 'cone':   return new T.ConeGeometry(0.5, 1, n);
    case 'sphere': return new T.SphereGeometry(0.5, Math.max(8, n), Math.max(6, Math.round(n * 0.7)));
    case 'torus':  return new T.TorusGeometry(0.35, 0.15, 8, Math.max(8, n * 2));  // 外径 = 1
    default:       return new T.CylinderGeometry(0.5, 0.5 * tr, 1, n);
  }
}

/* 建筑带夹在直路与名称卡之间，且各档进深不同（low .30 / mid .34 / station .22 / hotel .50），
   所以不能统一按格心位移 —— 按「前脸对齐」反推中心，靠路那一面才是一条整齐的街。
   冠层必须用同一档进深跟着移，否则会飘在楼顶外沿。 */
function houseShift(t, depth) {
  const anchor = mountingPoints?.get(t.i);
  if (anchor && Math.abs(depth - .54375) < .0001) return { dx: anchor[0] - t.cx, dz: anchor[2] - t.cz };
  const d = (FRONT() + depth / 2) - (HALF - depthOf(t) / 2);
  const s = outSign(t);
  const horiz = (t.side === 'N' || t.side === 'S');
  return horiz ? { dx: 0, dz: s * d } : { dx: s * d, dz: 0 };
}

/* ---------- 4.89 建造「长出来」（v2.13）----------
   state 每秒重放一次，建筑 / 冠层实例每次都要整批重建 —— 所以「盖房」原来是啪一下出现。
   这里只给**这一格的建筑或地标真的变了**那批实例播一次 260ms 的竖向生长：
   底边钉在地块顶面、从地里顶起来（uniform 缩放 + 底部为轴，不是从中心鼓出来）。
   · 变化判定：重建前比一次 `houses:landmark` 签名，首次渲染（prev 为空）不播；
   · 代价：只在 260ms 内改几十个实例矩阵 + 逐帧烘阴影，其余时间完全静态；
   · 抵押压暗 / 归属牌 / 拾取盒都不受影响（只在矩阵上做乘法）。 */
const GROW = { prev: new Map(), next: new Map(), changed: new Set(), items: [], raf: 0, t0: 0 };
const GROW_MS = 260;

function growMark() {
  /* rebuildAll 开头调用：算出「哪几格变了」，buildHouses / buildCrown 据此决定要不要从 0 长起 */
  GROW.changed.clear();
  GROW.next.clear();
  for (const t of tiles) {
    const c = cellOf(t.i);
    const sig = c.houses + ':' + c.landmark;
    GROW.next.set(t.i, sig);
    if (GROW.prev.size && GROW.prev.get(t.i) !== sig) GROW.changed.add(t.i);
  }
  GROW.items.length = 0;
  if (GROW.raf) { cancelAnimationFrame(GROW.raf); GROW.raf = 0; }
}

/* 收集一个待生长实例：e=1 时的矩阵参数（中心点 + 尺寸 + 朝向 + 基准高度）*/
function growAdd(mesh, k, x, y1, z, sx, sy, sz, yaw = 0, base = TILE_TOP) {
  GROW.items.push({ mesh, k, x, y1, z, sx, sy, sz, yaw, base });
}
function growWrite(it, e) {
  mtx.compose(vp.set(it.x, it.base + (it.y1 - it.base) * e, it.z),
    qt.setFromAxisAngle(houseUp, it.yaw), vs.set(it.sx * e, it.sy * e, it.sz * e));
  it.mesh.setMatrixAt(it.k, mtx);
}
function growRun() {
  GROW.prev = new Map(GROW.next);
  if (!GROW.items.length || typeof requestAnimationFrame !== 'function') return;
  GROW.items.forEach((it) => growWrite(it, 0.001));
  GROW.items.forEach((it) => { it.mesh.instanceMatrix.needsUpdate = true; });
  draw();
  GROW.t0 = performance.now();
  const step = (ts) => {
    const t = !canRender() ? 1 : Math.min(1, (performance.now() - GROW.t0) / GROW_MS);
    const e = 1 - Math.pow(1 - t, 3);                       // ease-out：起手快、落地稳
    GROW.items.forEach((it) => growWrite(it, Math.max(0.001, e)));
    GROW.items.forEach((it) => { it.mesh.instanceMatrix.needsUpdate = true; });
    renderer.shadowMap.needsUpdate = true;                  // 长高的过程中影子要跟着长
    draw(ts);
    if (t < 1) GROW.raf = requestAnimationFrame(step);
    else { GROW.raf = 0; GROW.items.length = 0; }
  };
  GROW.raf = requestAnimationFrame(step);
}

function buildingState(t) {
  const c = cellOf(t.i);
  const st = M.modelsFor(c.houses, c.landmark, tileKind(t), t.data.g);
  // 只替换地产模型键。保留原来的户数、地标、铁路与公用设施扩能规则。
  if (useSky() && t.data.g && st.count) st.key = 'sky.B0' + st.key.slice(-1);
  return st;
}

function visibleBuilding(st) {
  if (!st.key) return null;
  const desc = M.Models.get(st.key);
  if (st.key.startsWith('sky.')) return hasSky() ? desc : M.Models.get('house', st.tier);
  return desc.src && !districtAsset(desc, refreshBoardArt, districtAnisotropy)
    ? M.Models.get('house', st.tier) : desc;
}

let pendingArtRefresh = null;
function refreshBoardArt() {
  if (pendingArtRefresh) return pendingArtRefresh;
  pendingArtRefresh = new Promise(resolve => {
    function apply() {
      if (GROW.raf) { requestAnimationFrame(apply); return; }
      facilities.installPending();
      growMark();
      buildHouses();
      buildCrown();
      buildPick();
      growRun();
      renderer.shadowMap.needsUpdate = true;
      requestRender();
      pendingArtRefresh = null;
      resolve();
    }
    requestAnimationFrame(apply);
  });
  return pendingArtRefresh;
}

function writeCapacity(t, site, count, first) {
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw);
  const bottom = .610, y = bottom + .016;
  col.set(t.data.k === 'railroad' ? '#ffce83' : '#70ded3');
  if (cellOf(t.i).mortgaged) col.multiplyScalar(.62);
  for (let k = 0; k < count; k++) {
    const along = (k - (count - 1) / 2) * .188;
    const x = site.anchor[0] + along * c + .290 * s;
    const z = site.anchor[2] - along * s + .290 * c;
    mtx.compose(vp.set(x, y, z), qt.setFromAxisAngle(houseUp, site.yaw), vs.set(1, 1, 1));
    capacityMesh.setMatrixAt(first + k, mtx);
    capacityMesh.setColorAt(first + k, col);
    if (GROW.changed.has(t.i)) growAdd(capacityMesh, first + k, x, y, z, 1, 1, 1, site.yaw, bottom);
  }
  return first + count;
}

function buildHouses() {
  for (const m of houseMeshes) {
    layer.remove(m);
    m.dispose();
    if (!m.userData.sharedDistrictArt) { m.geometry.dispose(); m.material.dispose(); }
  }
  houseMeshes.length = 0;

  const requested = new Set();
  for (const t of tiles) {
    const key = buildingState(t).key;
    const src = key && M.Models.get(key).src;
    if (src && !useSky()) requested.add(src);
  }
  retainDistrictAssets(requested);

  const buckets = new Map();                     // 同款地区/占位模型跨地块合批
  let capacities = 0;
  for (const t of tiles) {
    const st = buildingState(t);
    const site = facilities.at(t.i);
    if (site) {
      shadeFacility(site, cellOf(t.i).mortgaged);
      if (t.data.k && st.count) capacities = writeCapacity(t, site, st.count, capacities);
      continue;
    }
    if (!st.count) continue;
    const desc = visibleBuilding(st);
    const horiz = (t.side === 'N' || t.side === 'S');        // 南北边：长边沿 x
    const half = (horiz ? t.w : t.d) / 2 - 0.12;
    /* 1 个居中；2 个 ±0.55half；3 个（铁路扩能满级）±0.85half。间距按格宽推，不写死 */
    const spread = half * (st.count >= 3 ? 0.85 : 0.55);
    if (!buckets.has(desc)) buckets.set(desc, []);
    const arr = buckets.get(desc);
    for (let k = 0; k < st.count; k++) {
      const off = st.count === 1 ? 0 : -spread + 2 * spread * k / (st.count - 1);
      arr.push({ t, off });
    }
  }

  capacityMesh.count = capacities;
  capacityMesh.visible = capacities > 0;
  capacityMesh.instanceMatrix.needsUpdate = true;
  if (capacityMesh.instanceColor) capacityMesh.instanceColor.needsUpdate = true;

  for (const [desc, slots] of buckets) {
    const art = desc.src && (hasSky() ? skyBoard.houses.get(desc.key)
      : districtAsset(desc, refreshBoardArt, districtAnisotropy));
    const parts = art ? [{ pos: [0, 0, 0], color: '#ffffff' }] : M.Models.partsOf(desc);
    for (const part of parts) {
      const mesh = new T.InstancedMesh(art ? art.geometry : partGeo(part), art ? art.material : instMat(), slots.length);
      mesh.name = desc.key;
      mesh.userData.sharedDistrictArt = !!art;
      mesh.castShadow = !!desc.castShadow;
      mesh.receiveShadow = true;
      slots.forEach((s, k) => {
        const horiz = (s.t.side === 'N' || s.t.side === 'S');
        const sh = houseShift(s.t, desc.size[2]);          // 四条边的位移方向不同，逐格算
        /* part.pos 是「部件中心相对地块顶面」的偏移，单部件自动落到 size/2 */
        const gx = s.t.cx + (horiz ? s.off : 0) + sh.dx;
        const gz = s.t.cz + (horiz ? 0 : s.off) + sh.dz;
        const y1 = TILE_TOP + part.pos[1];
        const grow = GROW.changed.has(s.t.i);
        const e = grow ? 0.001 : 1;
        const yaw = art ? facadeYaw[s.t.side] : 0;         // 门面朝本街区的名称卡
        mtx.compose(vp.set(gx, TILE_TOP + (y1 - TILE_TOP) * e, gz),
          qt.setFromAxisAngle(houseUp, yaw), vs.set(e, e, e));
        mesh.setMatrixAt(k, mtx);
        if (grow) growAdd(mesh, k, gx, y1, gz, 1, 1, 1, yaw);
        col.set(part.color === 'self' ? '#ffffff' : part.color);
        if (art && !hasSky()) {
          const light = Math.max(0, Math.min(1, 0.5 + 0.060 * gx - 0.023 * gz));
          col.r *= 0.80 + 0.16 * light;
          col.g *= 0.96 - 0.15 * light;
        }
        if (cellOf(s.t.i).mortgaged) col.multiplyScalar(0.62);
        mesh.setColorAt(k, col);
      });
      mesh.instanceColor.needsUpdate = true;
      layer.add(mesh);
      houseMeshes.push(mesh);
    }
  }
}

function crownFooting(t, st) {
  const site = facilities.at(t.i);
  if (site) {
    const top = site.art.bounds.max.y;
    return { x: site.anchor[0], z: site.anchor[2], top, growFrom: top, base: false };
  }
  const desc = visibleBuilding(st);
  const sh = houseShift(t, desc ? desc.size[2] : .34);
  return { x: t.cx + sh.dx, z: t.cz + sh.dz,
    top: TILE_TOP + (desc ? (desc.crownHeight ?? desc.size[1]) : 0),
    growFrom: TILE_TOP, base: st.crownBase };
}

/* 地标冠层：全部层级合成**一个** InstancedMesh（1 drawcall）。 */
function buildCrown() {
  dropBucket(crownMesh);
  const groups = new Map();
  for (const t of tiles) {
    const st = buildingState(t);
    if (!st.crown) continue;
    const footing = crownFooting(t, st);
    for (const L of M.crownLayers(st.crown, { base: footing.base })) {
      const key = `${L.geo}|${L.topRatio}|${L.seg}`;
      if (!groups.has(key)) groups.set(key, { geo: L.geo, tr: L.topRatio, seg: L.seg, items: [] });
      groups.get(key).items.push({ ti: t.i, x: footing.x, z: footing.z,
        y: footing.top + L.y, size: L.size, color: L.color, growFrom: footing.growFrom });
    }
  }

  for (const g of groups.values()) {
    const mesh = new T.InstancedMesh(unitGeo(g.geo, g.tr, g.seg), instMat(), g.items.length);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.items.forEach((it, k) => {
      const grow = GROW.changed.has(it.ti);
      const e = grow ? 0.001 : 1;
      mtx.compose(vp.set(it.x, it.growFrom + (it.y - it.growFrom) * e, it.z),
        qt.identity(), vs.set(it.size[0] * e, it.size[1] * e, it.size[2] * e));
      mesh.setMatrixAt(k, mtx);
      if (grow) growAdd(mesh, k, it.x, it.y, it.z, it.size[0], it.size[1], it.size[2], 0, it.growFrom);
      mesh.setColorAt(k, col.set(it.color));
    });
    mesh.instanceColor.needsUpdate = true;
    layer.add(mesh);
    crownMesh.list.push(mesh);
  }
  crownMesh.cur = crownMesh.list[0] || null;   // 兼容旧句柄
}

/* ---------- 4.8 归属头像牌（v2.11）----------
   每块有主地块的「名称卡下沿」挂一张斜牌：玩家色圆底 + 玩家 emoji，不写字。
   归属从此在 3D 上一眼可读（此前只有 HUD 的数字）。

   几何要点（改之前务必读完，都是实测踩过的）：
   · 牌顶边贴名称卡外沿（半径 BAND_C()+BAND_D/2 = 5.97），y = TILE_TOP+BAND_H；
     PlaneGeometry 先 translate(0,-size/2,0) 把局部原点挪到**顶边**，再绕局部 X 倾斜。
   · size / tilt / clearance 都在契约 owner 里，倾角由 syncOwner() 按底座净空反算下限，
     不够就自动抬（历史事故：45° 时底边 0.335 钻进底座 0.44 被切掉下半）。
   · 朝向按边固定朝棋盘外（S:0 N:π E:π/2 W:-π/2），不做 billboard ——
     远侧是背面是「统一朝外」的必然代价，换来的是走近哪条边就从哪边正对可读。

   合批：一个玩家一张 canvas 纹理 + 一个 InstancedMesh，drawcall ≈ 有牌玩家数（≤6）。
   emoji 来自 state.players[].emoji（normalizeState 已保留）。 */
/* 尺寸 / 倾角 / 净空全部来自契约 owner（v2.12）；这里只放运行时求出的值。
   安全倾角下限由「牌底边不能钻进底座」反算：
     底边 y = TILE_TOP + BAND_H − size·cosθ，要求 ≥ Y0 + clearance
     → cosθ ≤ (TILE_TOP + BAND_H − Y0 − clearance) / size
   契约 tilt 小于下限时自动抬到下限，并置 clamped（ownerInfo() 可见）。
   这样改 band.h（名称卡厚度）或 owner.size 都不会再出现「牌被底座切掉下半」。 */
const OWNER = { size: 0.46, tiltDeg: 65, minTiltDeg: 0, clearance: 0.01, clamped: false };
let OWNER_TILT = -(65 * Math.PI / 180);
let ownerGeoCache = null, ownerGeoSize = -1;
let ownerSig = '';                 // 只在参数真变时 warn，state 每秒刷新不能刷屏
const ownerMeshes = [];

/* 几何按 size 惰性重建：契约改 size 时不必改渲染层，旧几何顺手释放 */
function ownerGeo(size) {
  if (ownerGeoSize !== size) {
    if (ownerGeoCache) ownerGeoCache.dispose();
    ownerGeoCache = new T.PlaneGeometry(size, size).translate(0, -size / 2, 0);
    ownerGeoSize = size;
  }
  return ownerGeoCache;
}

function syncOwner() {
  const d = M.Models.get('owner') || {};
  const size = Math.max(0.05, Math.min(useSky() ? .34 : 1.2, Number(d.size) || 0.46));
  const clr = Math.max(0, Number(d.clearance) || 0);
  const want = Math.max(0, Math.min(89, Number(d.tilt) || 65));
  /* 牌顶边（TILE_TOP+BAND_H）到「底座顶面 + 净空」之间还剩多少垂直余量 */
  const room = (TILE_TOP + BAND_H) - Y0 - clr;
  let minTilt = 0;
  if (room <= 0) minTilt = 89;                       // 极端配置：再平躺也露不出，压到 89° 兜底
  else if (room < size) minTilt = Math.acos(room / size) * 180 / Math.PI;
  const tiltDeg = Math.max(want, minTilt);
  OWNER.size = size;
  OWNER.clearance = clr;
  OWNER.minTiltDeg = +minTilt.toFixed(1);
  OWNER.tiltDeg = +tiltDeg.toFixed(1);
  OWNER.clamped = tiltDeg > want + 1e-6;
  OWNER_TILT = -tiltDeg * Math.PI / 180;
  const sig = size + '|' + clr + '|' + want + '|' + BAND_H.toFixed(4) + '|' + TILE_TOP.toFixed(4);
  if (OWNER.clamped && sig !== ownerSig) {
    console.warn('[3D] 契约 owner.tilt=' + want + '° 会切到底座，已抬到 ' + OWNER.tiltDeg +
      '°（size=' + size + ', clearance=' + clr + '）');
  }
  ownerSig = sig;
}
syncOwner();

function ownerTexture(p) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const x = cv.getContext('2d');
  /* roundRect 在旧版移动 Safari 没有；退化成直角矩形，不影响识别 */
  const rr = (a, b, w, h, r) => { x.beginPath(); if (x.roundRect) x.roundRect(a, b, w, h, r); else x.rect(a, b, w, h); };
  const ink = p.color || '#8fa3bd';
  x.fillStyle = 'rgba(8,12,20,0.88)'; rr(2, 2, 252, 252, 26); x.fill();
  x.lineWidth = 14; x.strokeStyle = ink; rr(2, 2, 252, 252, 26); x.stroke();
  x.fillStyle = ink; x.beginPath(); x.arc(128, 128, 86, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#fff'; x.font = '118px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(p.emoji || '👤', 128, 134);
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return tex;
}

function buildOwners() {
  for (const m of ownerMeshes) {
    layer.remove(m);
    if (m.material.map) m.material.map.dispose();
    m.material.dispose();
    m.dispose();
  }
  ownerMeshes.length = 0;

  /* 只给有主的格子挂：角格（起点/监狱/游乐场/入狱）本来就没有 owner，天然排除。 */
  const byPlayer = new Map();
  for (const t of tiles) {
    const owner = cellOf(t.i).owner;
    if (owner == null) continue;
    if (!byPlayer.has(owner)) byPlayer.set(owner, []);
    byPlayer.get(owner).push(t);
  }
  const YAXIS = new T.Vector3(0, 1, 0), XAXIS = new T.Vector3(1, 0, 0);
  const q = new T.Quaternion(), qYaw = new T.Quaternion();
  const qTilt = new T.Quaternion().setFromAxisAngle(XAXIS, OWNER_TILT);
  const one = new T.Vector3(1, 1, 1), p = new T.Vector3();
  const yawOf = s => s === 'S' ? 0 : s === 'N' ? Math.PI : s === 'E' ? Math.PI / 2 : -Math.PI / 2;

  for (const [id, list] of byPlayer) {
    const player = ST.players.find(pp => pp.id === id) || { color: '#8fa3bd', emoji: '' };
    /* forceSinglePass：DoubleSide + transparent 默认前后各画一遍（3 批变 6 drawcall）；
       牌是单层平面，一遍就够，省一半。 */
    const mat = new T.MeshBasicMaterial({ map: ownerTexture(player), transparent: true,
      side: T.DoubleSide, forceSinglePass: true });
    const mesh = new T.InstancedMesh(ownerGeo(OWNER.size), mat, list.length);
    mesh.name = 'OWN_' + id;
    mesh.frustumCulled = false;          // 实例矩阵手动填，默认包围球不可靠（会整批误剔除）
    list.forEach((t, k) => {
      const br = bandRect(t);
      const out = (t.side === 'S' || t.side === 'E') ? 1 : -1;
      p.set(br.horiz ? t.cx : br.cx + out * BAND_D / 2,
            TILE_TOP + BAND_H,
            br.horiz ? br.cz + out * BAND_D / 2 : t.cz);
      if (useSky() && t.data.g) p[br.horiz ? 'x' : 'z'] += .30;
      qYaw.setFromAxisAngle(YAXIS, yawOf(t.side));
      q.copy(qYaw).multiply(qTilt);      // 先按边转向，再绕局部 X 倾斜 65°
      mtx.compose(p, q, one);
      mesh.setMatrixAt(k, mtx);
    });
    mesh.instanceMatrix.needsUpdate = true;
    layer.add(mesh);
    ownerMeshes.push(mesh);
  }
}

/* ---------- 4.85 抵押查封条（v2.9.1）----------
   抵押是 3D 里唯一「完全看不出来」的状态：抵押后 rent 归零、不能再收租，
   但棋盘上原样不动，只有 HUD 数个数。做法：地块顶面铺一层灰底 + 45° 深斜纹，
   读作「贴上封条」。整盘一个 InstancedMesh（1 drawcall），只有抵押格才占实例。
   高度压在 TILE_TOP + 0.004：楼体从 TILE_TOP 起立，会自然遮住压在楼下的一片，
   所以看到的是「脚下是查封的灰地 + 楼还在」，不需要额外给楼上色。 */
const SEAL_MAT = (() => {
  const S = 64, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = '#232936';                       // 底色：比地块更暗，不抢眼
  g.fillRect(0, 0, S, S);
  g.strokeStyle = '#b3891f';                     // 斜纹：暗金「警戒带」，读作查封而不是空地
  g.lineWidth = 5;
  g.lineCap = 'butt';
  for (let k = -S; k < S * 2; k += 30) {         // 45°：一条线从左上往右下铺满
    g.beginPath(); g.moveTo(k, 0); g.lineTo(k + S, S); g.stroke();
  }
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.repeat.set(2, 2);                          // 一格重复 2×2：0.94² 的格上纹距约 0.24
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  /* MeshBasicMaterial：查封是「贴上去的封条」，不该被光照调亮 —— 用 Standard 时
     环境光 + 平行光会把它推到接近白色，整盘看起来像「这几格没加载出来」。 */
  return new T.MeshBasicMaterial({ map: tex });
})();
const sealMesh = new T.InstancedMesh(new T.PlaneGeometry(1, 1), SEAL_MAT, 40);
sealMesh.receiveShadow = true;
sealMesh.count = 0;
layer.add(sealMesh);

function buildSeals() {
  const hit = tiles.filter(t => cellOf(t.i).mortgaged);
  const e = new T.Euler(-Math.PI / 2, 0, 0), q = new T.Quaternion().setFromEuler(e);
  const one = new T.Vector3(1, 1, 1), p = new T.Vector3();
  /* v2.11.2：封条只铺「建筑区」那半格，不碰内侧道路带。
     旧版铺满整格（径向 4.525~6.035）会整片压在沥青 4.52~5.06 上，且封条 y 与
     路面同为 TILE_TOP+0.004 → 斜视角下 z-fighting「穿透」。
     v2.11.1 从 FRONT+0.02(5.14) 起铺，与道路外沿 5.06 之间留了 0.08 的缝，肉眼可见；
     v2.11.2 内沿收到 ROAD_OUT()+0.005(5.065)：缝仅 5mm（1280px 下 <1px，看不见），
     又与沥青留了 5mm 净空不共面，既不穿透也无缝。
     v2.12：高度改读 ROAD.yOffset（不再写死 0.004）。两者水平不重叠，
     所以「与路面同高」是安全的；但改路高时若封条不动，就会被路面吞掉。 */
  const inner = ROAD_OUT() + 0.005;   // 5.065：紧贴道路外沿（5.06），缝 5mm ≈ 不可见
  const sealY = TILE_TOP + ROAD.yOffset;   // 跟路面同层，改 yOffset 自动跟随
  hit.forEach((t, k) => {
    const ns = t.side === 'N' || t.side === 'S';
    const along = (ns ? t.w : t.d) - 0.04;                                  // 沿边方向，留黑缝
    const outer = (ns ? Math.abs(t.cz) : Math.abs(t.cx)) + (ns ? t.d : t.w) / 2 - 0.04;
    const radial = Math.max(0.1, outer - inner);
    const rc = (outer + inner) / 2;
    const sgn = outSign(t);
    p.set(ns ? t.cx : sgn * rc, sealY, ns ? sgn * rc : t.cz);
    mtx.compose(p, q, one.set(ns ? along : radial, ns ? radial : along, 1));
    sealMesh.setMatrixAt(k, mtx);
  });
  sealMesh.count = hit.length;
  sealMesh.instanceMatrix.needsUpdate = true;
}

/* ---------- 4.87 挂牌 / 拍卖标记（v2.13）----------
   2D 有 `.tile.listed` 徽标和拍卖条，3D 原来对这两种「这块正在卖」的状态完全没有表达。
   做成地块顶面的一圈虚线框：挂牌 = 金、拍卖 = 红。
   为什么不铺底色：挂牌的地上可能已经有楼 / 抵押封条，铺底会互相抢；框线沿格边，
   楼站在框内不受影响。一个 InstancedMesh 吃两种状态（靠 instanceColor 上色），+1 drawcall。 */
const TAG_MAT = (() => {
  const S = 128, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.strokeStyle = '#ffffff';            // 白框 + instanceColor 上色，一个 mesh 表达两种状态
  g.lineWidth = 11;
  g.setLineDash([17, 12]);
  g.strokeRect(7, 7, S - 14, S - 14);
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
})();
const tagMesh = new T.InstancedMesh(new T.PlaneGeometry(1, 1), TAG_MAT, 40);
tagMesh.name = 'TAGS';
tagMesh.count = 0;
tagMesh.frustumCulled = false;         // 实例矩阵手填，默认包围球不可靠
layer.add(tagMesh);
const TAG_COLOR = { listed: '#f5c451', auction: '#f87171' };

function buildTags() {
  const list = [];
  for (const i of (ST.listed || [])) {
    if (i === ST.auctionTile) continue;          // 同一格既挂牌又在拍：拍卖更急，只画红
    if (tiles[i]) list.push({ t: tiles[i], c: TAG_COLOR.listed });
  }
  if (ST.auctionTile >= 0 && tiles[ST.auctionTile]) list.push({ t: tiles[ST.auctionTile], c: TAG_COLOR.auction });

  const e = new T.Euler(-Math.PI / 2, 0, 0), q = new T.Quaternion().setFromEuler(e);
  const one = new T.Vector3(1, 1, 1), p = new T.Vector3(), col = new T.Color();
  const y = TILE_TOP + 0.014;      // 高于抵押封条（TILE_TOP + ROAD.yOffset），不共面也就不会穿透
  list.forEach((it, k) => {
    const t = it.t;
    p.set(t.cx, y, t.cz);
    mtx.compose(p, q, one.set(t.w - 0.12, t.d - 0.12, 1));
    tagMesh.setMatrixAt(k, mtx);
    tagMesh.setColorAt(k, col.set(it.c));
  });
  tagMesh.count = list.length;
  tagMesh.instanceMatrix.needsUpdate = true;
  if (tagMesh.instanceColor) tagMesh.instanceColor.needsUpdate = true;
}

/* ---------- 4.88 当前回合光环（v2.13）----------
   桌面端侧栏玩家卡片上有「行动中」小标签，手机竖屏那张卡片是收起的（实测 offsetParent=false），
   盘面上再没有任何标识 —— 只能去读底部一行小字「等待 X 行动」。
   做法：行动玩家的棋子脚下套一圈玩家色光环，跟着棋子走。
   性能：单 mesh，换手时做一次 600ms 放大淡入，之后完全静止。
   不做常驻呼吸动画 —— 那会让「静止不渲染」失效，手机上白白耗电，而这个信息静止也能读到。 */
/* 环半径按棋子包围盒派生：棋子底座直径 0.30（半径 0.15）会把环整个盖住，
   第一版 0.42~0.62 倍实测「看不见」；改成 0.56~0.80 倍 = 0.168~0.24，
   露在底座外侧一圈，同时外径 0.48 仍小于路面进深 0.54，不会压到相邻格。 */
const TURN_R = (M.Models.get('token').size[0] || 0.3);
const turnRing = new T.Mesh(
  new T.RingGeometry(TURN_R * 0.56, TURN_R * 0.80, 40),
  new T.MeshBasicMaterial({ color: 0xf5c451, transparent: true, opacity: 0.85,
    depthWrite: false, side: T.DoubleSide })
);
turnRing.rotation.x = -Math.PI / 2;
turnRing.visible = false;
turnRing.renderOrder = 6;              // 压在封条 / 挂牌框之上；棋子仍按深度遮挡
layer.add(turnRing);
let turnPid = null, turnRaf = 0;

function placeTurnRing() {
  if (!turnPid) return;
  const at = TOK.cur.get(turnPid);
  if (!at) { turnRing.visible = false; return; }
  turnRing.visible = true;
  turnRing.position.set(at.x, at.y - (at.lift || 0) + 0.004, at.z);
}

function turnIntro() {
  if (typeof requestAnimationFrame !== 'function') return;
  const t0 = performance.now();
  if (turnRaf) cancelAnimationFrame(turnRaf);
  const step = (ts) => {
    const t = !canRender() ? 1 : Math.min(1, (performance.now() - t0) / 600);
    const e = 1 - Math.pow(1 - t, 3);
    turnRing.scale.setScalar(1.45 - 0.45 * e);
    turnRing.material.opacity = 0.1 + 0.75 * e;
    draw(ts);
    turnRaf = t < 1 ? requestAnimationFrame(step) : 0;
    if (!turnRaf) { turnRing.scale.setScalar(1); turnRing.material.opacity = 0.85; draw(); }
  };
  turnRaf = requestAnimationFrame(step);
}

function syncTurn() {
  const p = ST.turnIndex >= 0 ? ST.players[ST.turnIndex] : null;
  const next = (p && !p.out) ? p.id : null;
  const changed = next !== turnPid;
  turnPid = next;
  if (!next) { turnRing.visible = false; requestRender(); return; }
  turnRing.material.color.set(p.color || '#f5c451');
  placeTurnRing();
  requestRender();
  if (changed) {
    turnIntro();
    /* 换手不再横移过去看（v2.14 那样每回合切一次，一局十几次）。
       自己那一拍由 camFocus 在投骰后推到棋子；这里统一收回默认全景：
       ① 轮到自己 → 第 1 拍，看全盘投骰；② 交回合出去 → 第 3 拍，收镜。 */
    camHome(true);
  }
}

/* ---------- 4.9 拐角小景（v2.8）：起点 / 监狱 / 游乐场 / 入狱各一座 ----------
   四座模型在契约里是四个独立 key（corner.go / corner.jail / corner.fun / corner.toJail），
   占地都 ≤0.76²、居中落在 1.55² 的角格格心；棋子被泊位规则挪到「内偏带」。
   合批：按 geo 分组、unit 几何 + 实例缩放（box / cyl / cone / sphere 都能非等比拉），
   所以 4 座小景 24 个部件只涨 **5 个 drawcall**（box/cyl/cone/sphere 各 1 + 圆环 1）。
   ⚠ 圆环（torus）管径与半径比例固定，实例缩放会一起放大 → 单独按真实尺寸建，count=1。 */
const CORNER_MODEL = { 0: 'corner.go', 10: 'corner.jail', 20: 'corner.fun', 30: 'corner.toJail' };
const cornerMeshes = [];

function cornerUnitGeo(geo, seg) {
  switch (geo) {
    case 'cyl':    return new T.CylinderGeometry(0.5, 0.5, 1, seg);
    case 'cone':   return new T.ConeGeometry(0.5, 1, seg);
    case 'sphere': return new T.SphereGeometry(0.5, seg, Math.max(6, Math.round(seg * 0.7)));
    default:       return new T.BoxGeometry(1, 1, 1);
  }
}

function buildCorners() {
  if (!legacyBody.visible) return;
  for (const m of cornerMeshes) { legacyBody.remove(m); m.geometry.dispose(); m.material.dispose(); }
  cornerMeshes.length = 0;

  const yBase = TILE_TOP + SC.berth.yOffset;
  const buckets = new Map();                 // geo -> [{part, x, y, z, scale}]
  for (const idx in CORNER_MODEL) {
    const t = tiles[+idx];
    const desc = M.Models.get(CORNER_MODEL[idx]);
    for (const part of M.Models.partsOf(desc)) {
      const geo = part.geo === 'torus' ? 'torus' : (part.geo || 'box');
      if (!buckets.has(geo)) buckets.set(geo, []);
      buckets.get(geo).push({
        part,
        x: t.cx + part.pos[0], y: yBase + part.pos[1], z: t.cz + part.pos[2]
      });
    }
  }

  for (const [geo, list] of buckets) {
    const seg = Math.max(10, ...list.map(o => o.part.seg || 12));
    /* ⚠ 必须用 cornerUnitGeo：页面自带的 unitGeo(geo, topRatio, seg) 第二参是顶面比例，
       直接把段数传进去会得到 radius=seg/2 的巨大喇叭面片（曾因此出现覆盖半屏的白色楔形）。 */
    const g = geo === 'torus' ? partGeo(list[0].part) : cornerUnitGeo(geo, seg);
    const mesh = new T.InstancedMesh(g,
      new T.MeshStandardMaterial({ color: 0xffffff, roughness: .55, metalness: .18 }),
      list.length);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    list.forEach((o, k) => {
      const s = o.part.size;
      if (geo === 'torus') mtx.identity();
      else mtx.makeScale(s[0], s[1], s[2] == null ? s[0] : s[2]);
      mtx.setPosition(o.x, o.y, o.z);
      mesh.setMatrixAt(k, mtx);
      mesh.setColorAt(k, col.set(o.part.color || '#ffffff'));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    legacyBody.add(mesh);
    cornerMeshes.push(mesh);
  }
}

function rebuildAll() {
  growMark();            // 先比一次建筑/地标签名：这一格变了才播「长出来」
  syncOwner();           // setModel('owner',…) 走这条路：尺寸/倾角可能刚被换掉
  buildHouses();
  buildCrown();
  buildSeals();          // 抵押查封条跟着 state 走（state 每秒一次，这里只重写实例矩阵）
  buildTags();           // 挂牌 / 拍卖虚线框（同上，只重写实例矩阵）
  buildOwners();         // 归属头像牌跟着 state 走（归属/emoji 变了要重建纹理）
  buildCorners();
  buildTokens();
  syncTurn();            // 棋子落位之后才能定位光环
  buildDiceSet();
  buildPick();           // 楼/角景的占地柱跟着 state 重建（不加盖也得刷，不然会点到上一帧的楼）
  growRun();             // 有新建筑才播，播完自动停（GROW.prev 在这里更新）
  renderer.shadowMap.needsUpdate = true;
  /* 有动画在跑就别再插一帧同步渲染：那一帧 rAF 本来就会画（而且 state 常常正好落在
     运镜 / 走格中间），两帧挤进同一个 vsync 就是一次掉帧。手机上读作「切镜头卡一下」。 */
  if ((camUp && CAM.raf) || TOK.raf || turnRaf || GROW.raf) requestRender();
  else if (canRender()) { applyCam(); renderer.render(scene, cam); stat(); }
}

buildHouses();
buildCrown();
buildSeals();
buildTags();
buildOwners();
buildCorners();

/* 调参用：路宽 / 色带位置一动，整盘都要重排（色带、名称、建筑、冠层、泊位、棋子） */
function relayout() {
  growMark();           // 重排不是「盖房」：签名没变 → changed 为空 → 不播生长
  syncScene();          // register 换的是新对象，必须重新取缓存，否则页面还在用旧参数
  syncOwner();          // 名称卡厚度 / owner.size 变了 → 重算安全倾角与几何
  layoutTiles();
  buildNames();
  rebuildRoads();
  buildHouses();
  buildCrown();
  buildSeals();
  buildTags();
  buildOwners();           // 名称卡位置变了，头像牌要跟着重排
  buildCorners();          // 拐角小景跟着地块顶面走
  buildTokens();
  syncTurn();              // 泊位 / 顶面一变，光环要重新定位
  buildDiceSet();          // 骰盘落在广场面上，广场参数一动就得重新取
  buildPick();             // 地块 / 楼体尺寸跟着重排，拾取盒必须一起重建
  growRun();               // changed 为空（签名没变）→ 只同步签名，不播动画
  renderer.shadowMap.needsUpdate = true;
  if (canRender()) { applyCam(); renderer.render(scene, cam); stat(); }
}

/* ============================================================
   5.3 四条直路 + 中央广场
   ------------------------------------------------------------
   路穿过地块，但只穿 4 条直边：每条长 9.00（9 个边格 × 1.00），
   两端正好停在地块内侧面 ±4.50 —— 四个拐角**不铺沥青**（角格是街口）。
   沥青 / 路缘 / 中央虚线全部是同一套薄片，共用一个 InstancedMesh + instanceColor → 1 drawcall。
   路面必须贴在地块顶面（TILE_TOP）：放到 Y0 会被 0.18 厚的地块整块吞掉（实测只剩几条黑缝）。
   ============================================================ */

/* 广场铺装：程序化方砖网格。纯色大平面在透视下就是一块黑洞，
   加一层 0.5 单位的砖缝，深度和尺度立刻读得出来（1 张 64px canvas，成本 0）。 */
function gridTexture(base, line, size, step) {
  const cv = document.createElement('canvas');
  const px = SC.plaza.gridPx;
  cv.width = cv.height = px;
  const g = cv.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, px, px);
  g.strokeStyle = line; g.lineWidth = SC.plaza.linePx;
  g.strokeRect(0, 0, px, px);
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.anisotropy = 8;
  tex.repeat.set(size / step, size / step);
  return tex;
}

/* 单个基本体；复合部件的每一项与「单部件模型」走同一个函数。
   torus 的 size 语义：[外径, 管径, 外径] —— 与 cyl 的「外径 / 高」同口径，换盘沿粗细只调一个数。
   seg 可选：圆盘这类大件给 56 段才不露多边形，小件留 14 省三角面。 */
function partGeo(p) {
  const w = p.size[0], h = p.size[1], d = p.size[2] == null ? p.size[0] : p.size[2];
  const seg = p.seg || 14;
  switch (p.geo) {
    case 'cyl':    return new T.CylinderGeometry(w / 2, w / 2, h, seg);
    case 'cone':   return new T.ConeGeometry(w / 2, h, seg);
    case 'sphere': return new T.SphereGeometry(w / 2, seg, Math.max(6, Math.round(seg * 0.7)));
    case 'torus': {
      const tube = Math.min(w, h) / 2;
      return new T.TorusGeometry(Math.max(0.001, w / 2 - tube), tube, 8, Math.max(12, seg));
    }
    default:       return new T.BoxGeometry(w, h, d);
  }
}

const roadMeshes = [];
let plazaMesh = null;

function rebuildRoads() {
  if (!legacyBody.visible) return;
  for (const m of roadMeshes) { legacyBody.remove(m); m.geometry.dispose(); m.material.dispose(); }
  roadMeshes.length = 0;

  const L = ROAD.straightTiles * U;      // 9.00；半长 4.50 == INNER，正好止于角格内侧面
  const half = L / 2;
  const c = ROAD_C();                    // 4.79 路中心 = 泊位
  const y = TILE_TOP + ROAD.yOffset;
  const items = [];

  for (const s of [-1, 1]) {
    /* 南北边（沿 x）与东西边（沿 z）各一条 */
    items.push({ x: 0, z: s * c, w: L, d: ROAD.width, y, color: ROAD.color });
    items.push({ x: s * c, z: 0, w: ROAD.width, d: L, y, color: ROAD.color });
    /* 路缘：画在路面内部两侧，不额外占深度 */
    for (const k of [-1, 1]) {
      const off = k * (ROAD.width / 2 - ROAD.curb / 2);
      items.push({ x: 0, z: s * c + off, w: L, d: ROAD.curb, y: y + ROAD.curbLift, color: ROAD.curbColor });
      items.push({ x: s * c + off, z: 0, w: ROAD.curb, d: L, y: y + ROAD.curbLift, color: ROAD.curbColor });
    }
    /* 中央虚线：每格一段，步长 = 格宽 1.00，正好落在 9 个边格中心 */
    for (let k = 0; k < ROAD.straightTiles; k++) {
      const q = -half + U / 2 + k * U;   // -4 … 4
      items.push({ x: q, z: s * c, w: ROAD.laneLen, d: ROAD.lane, y: y + ROAD.laneLift, color: ROAD.laneColor });
      items.push({ x: s * c, z: q, w: ROAD.lane, d: ROAD.laneLen, y: y + ROAD.laneLift, color: ROAD.laneColor });
    }
  }

  /* 一个平面几何装全部薄片：靠实例缩放 + instanceColor 区分沥青 / 路缘 / 虚线 */
  const mesh = new T.InstancedMesh(new T.PlaneGeometry(1, 1),
    new T.MeshStandardMaterial({ color: 0xffffff, roughness: ROAD.roughness, metalness: 0 }), items.length);
  mesh.receiveShadow = true;
  qt.setFromEuler(new T.Euler(-Math.PI / 2, 0, 0));      // 平放：局部 x→世界 x，局部 y→世界 -z
  items.forEach((it, k) => {
    mtx.compose(vp.set(it.x, it.y, it.z), qt, vs.set(it.w, it.d, 1));
    mesh.setMatrixAt(k, mtx);
    mesh.setColorAt(k, col.set(it.color));
  });
  mesh.instanceColor.needsUpdate = true;
  legacyBody.add(mesh);
  roadMeshes.push(mesh);

  /* 中央广场：铺满 ±4.50（与地块内侧面严丝合缝），只比地块顶面低 14mm ——
     两者齐平之后，「路穿过地块 → 到拐角中断 → 中央广场」才是同一块地坪。 */
  if (plazaMesh) {
    legacyBody.remove(plazaMesh);
    plazaMesh.geometry.dispose();
    if (plazaMesh.material.map) plazaMesh.material.map.dispose();
    plazaMesh.material.dispose();
  }
  const PS = 2 * INNER + SC.plaza.oversize;   // 9.07：多盖 35mm，吃掉广场与地块之间的缝
  plazaMesh = new T.Mesh(new T.PlaneGeometry(PS, PS),
    new T.MeshStandardMaterial({ color: 0xffffff, roughness: .95, metalness: 0,
      map: gridTexture(SC.plaza.base, SC.plaza.line, PS, SC.plaza.step) }));
  plazaMesh.rotation.x = -Math.PI / 2;
  plazaMesh.position.y = TILE_TOP + SC.plaza.yOffset;   // 与地块顶面几乎齐平，只差 5mm
  plazaMesh.receiveShadow = true;
  legacyBody.add(plazaMesh);

  renderer.shadowMap.needsUpdate = true;
}

/* ---------- 5.4 棋子：位置直接读 state.players[].pos，停在自家门口的路上 ---------- */
const parkWalkway = 0.604; // 西北角海月摩天轮园内步道中心到格心的距离
const berthY = () => legacyBody.visible ? (TILE_TOP + SC.berth.yOffset) : (TILE_TOP + 0.0025);

/* 路网锚点：直路中心线（4.79）上的落点。四边是直角，拐角点 = (±4.79, ±4.79)。 */
function trackAnchor(i) {
  const t = tiles[i];
  const c = ROAD_C();
  const s = outSign(t);
  if (t.data.t === 'corner') {
    if (i === 20 && !legacyBody.visible) return { x: t.cx + parkWalkway, z: t.cz + parkWalkway, tx: 1, tz: 0 };
    const sx = t.cx > 0 ? 1 : -1, sz = t.cz > 0 ? 1 : -1;
    return { x: sx * c, z: sz * c, tx: 1, tz: 0 };
  }
  return (t.side === 'N' || t.side === 'S')
    ? { x: t.cx, z: s * c, tx: 1, tz: 0 }
    : { x: s * c, z: t.cz, tx: 0, tz: 1 };
}

/* ---------- 5.4a 泊位：把「走」与「停」拆开 ---------- */
const BERTH = { on: true };

function berthPoint(i) {
  const t = tiles[i];
  const c = ROAD_C();
  const s = outSign(t);
  if (t.data.t === 'corner') {
    if (i === 20 && !legacyBody.visible) {
      const slots = [-.608,-.278,.052,.382].map(dz => ({ dx: parkWalkway, dz }))
        .concat([-.603,-.283,.037,.357].map(dx => ({ dx, dz: parkWalkway })));
      return { x: t.cx, z: t.cz, y: TILE_TOP + 0.0045, slots, on: 'tile' };
    }
    const C = SC.berth.corner;
    const sx = Math.sign(t.cx) || 1, sz = Math.sign(t.cz) || 1;
    const slots = [];
    for (let row = 0; row < 2; row++) {
      for (let c = 0; c < C.standPerRow; c++) {
        const along = (c - (C.standPerRow - 1) / 2) * C.standStep;
        slots.push(row === 0
          ? { dx: -sx * C.standOff, dz: along }
          : { dx: -sx * (0.18 - c * 0.26), dz: -sz * C.standOff });
      }
    }
    return { x: t.cx, z: t.cz, y: berthY(), slots, on: 'tile' };
  }
  const y = berthY();                      // 站在自家门前的公路表面上（M02 路面 ≈0.622，字符底座 +0.0025）
  const horiz = (t.side === 'N' || t.side === 'S');
  const nx = horiz ? 0 : s;              // 外法线 = 从棋盘中心指向地块
  const nz = horiz ? s : 0;
  return horiz
    ? { x: t.cx, z: s * c, y, tx: 1, tz: 0, nx, nz, on: 'road' }
    : { x: s * c, z: t.cz, y, tx: 0, tz: 1, nx, nz, on: 'road' };
}

/* ---------- 5.4b GLB + Draco/Meshopt + SkeletonUtils 自托管加载器 ---------- */
const GLB_CACHE = new Map();       // resolvedUrl -> { src, url, status, progress, ..., template, animations, clipNames, idleClip, runClip, hasSkin, meshes, triangles, minY }
const TOK_ACTIVE_SRCS = new Set();
const TOKEN_ROSTER = ['token.doujie', 'token.naiwa'];
const TOK_ROLES = new Map();       // pid -> 'token.doujie' | 'token.naiwa'

let mountEl = null, mountRO = null, mounted = false;
const LOAD_UI = { el: null, txt: null, bar: null, hideTimer: 0 };

const DEFAULT_MANIFEST = collectAllGlbAssets(M, {
  boardAsset: BOARD_BODY_ASSET,
  facilityAssets: FACILITY_ASSETS
});
let ASSET_MANIFEST = DEFAULT_MANIFEST;
if (SKY_REQUESTED) {
  const { tokens, facilities } = DEFAULT_MANIFEST;
  const board = M.skyStreetAssets().map(d => d.src);
  ASSET_MANIFEST = { board, tokens, facilities, districts: [], all: [...board, ...tokens, ...facilities] };
}
// 在异步导入前固定 20 件天街 + 2 名角色。回退时不把临时新增的原版模型并入分母。
const SKY_CORE = SKY_REQUESTED ? new Set([...ASSET_MANIFEST.board, ...ASSET_MANIFEST.tokens]) : null;

const PRELOAD = {
  phase: 'idle',          // 'idle' | 'stage1' | 'stage2' | 'ready'
  active: false,
  overlayVisible: false,
  stage1Done: false,
  stage2Done: false,
  skipped: false,
  skipRevealed: false,
  skipReason: '',
  skipTimer: 0,
  fadeTimer: 0,
  stage1Map: new Map(),   // relPath -> { key, done, failed, retrying, usedFallback, error, loadedBytes, totalBytes }
  stage2Map: new Map(),   // relPath -> { key, done, failed }
  stage2Started: false,
  ui: null
};

function fmtMB(bytes) {
  return (Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(2);
}

function ensurePreloadUI() {
  if (!mountEl) return null;
  if (!PRELOAD.ui) {
    const ov = document.createElement('div');
    ov.id = 'b3dPreloadOverlay';
    ov.style.cssText =
      'position:absolute;inset:0;z-index:30;display:none;align-items:center;justify-content:center;' +
      'padding:16px;box-sizing:border-box;background:rgba(7,11,20,0.86);' +
      'backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);' +
      'opacity:1;transition:opacity .18s ease;font-family:system-ui,-apple-system,Segoe UI,sans-serif;';

    const card = document.createElement('div');
    card.style.cssText =
      'width:min(390px,100%);max-width:100%;box-sizing:border-box;padding:20px 20px 18px;border-radius:16px;' +
      'background:linear-gradient(180deg,rgba(18,27,46,0.96),rgba(10,16,30,0.98));' +
      'border:1px solid rgba(140,180,245,0.26);box-shadow:0 22px 54px rgba(0,0,0,0.65);color:#e6eefc;';

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:12px;';
    const title = document.createElement('div');
    title.style.cssText = 'font-size:15px;font-weight:700;color:#f8fafc;letter-spacing:.2px;';
    title.textContent = SKY_REQUESTED ? '🎲 正在载入浮岛天街' : '🎲 正在载入 3D 夜景棋盘';
    const badge = document.createElement('span');
    badge.id = 'b3dPreloadBadge';
    badge.style.cssText =
      'font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;' +
      'background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.34);color:#7dd3fc;white-space:nowrap;';
    head.appendChild(title);
    head.appendChild(badge);

    const stats = document.createElement('div');
    stats.style.cssText = 'display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;';
    const pctEl = document.createElement('div');
    pctEl.id = 'b3dPreloadPct';
    pctEl.style.cssText = 'font-size:28px;font-weight:800;line-height:1.1;font-variant-numeric:tabular-nums;color:#f8fafc;';
    pctEl.textContent = '0%';
    const bytesEl = document.createElement('div');
    bytesEl.id = 'b3dPreloadBytes';
    bytesEl.style.cssText = 'font-size:12px;font-variant-numeric:tabular-nums;color:#93c5fd;';
    bytesEl.textContent = '0.00 MB / 0.00 MB';
    stats.appendChild(pctEl);
    stats.appendChild(bytesEl);

    const track = document.createElement('div');
    track.style.cssText = 'height:8px;width:100%;border-radius:999px;background:rgba(255,255,255,0.12);overflow:hidden;margin-bottom:10px;';
    const bar = document.createElement('div');
    bar.id = 'b3dPreloadBar';
    bar.style.cssText =
      'height:100%;width:0%;border-radius:999px;' +
      'background:linear-gradient(90deg,#38bdf8 0%,#60a5fa 55%,#f5c451 100%);' +
      'transition:width .14s ease-out;';
    track.appendChild(bar);

    const stage = document.createElement('div');
    stage.id = 'b3dPreloadStage';
    stage.style.cssText = 'font-size:12px;line-height:1.45;color:#cbd5e1;min-height:18px;word-break:break-word;';

    const skip = document.createElement('button');
    skip.id = 'b3dPreloadSkip';
    skip.type = 'button';
    skip.textContent = '先进入（使用占位模型边玩边加载）';
    skip.style.cssText =
      'display:none;margin-top:14px;width:100%;padding:10px 14px;border-radius:10px;' +
      'border:1px solid rgba(245,196,81,0.48);background:rgba(245,196,81,0.16);' +
      'color:#fde68a;font-size:13px;font-weight:600;cursor:pointer;';
    skip.onclick = () => skipPreload('user');

    card.appendChild(head);
    card.appendChild(stats);
    card.appendChild(track);
    card.appendChild(stage);
    card.appendChild(skip);
    ov.appendChild(card);

    PRELOAD.ui = { ov, title, badge, pctEl, bytesEl, bar, stage, skip };
  }
  if (PRELOAD.ui.ov.parentNode !== mountEl) mountEl.appendChild(PRELOAD.ui.ov);
  return PRELOAD.ui;
}

function getStage1Agg() {
  let loaded = 0, total = 0, done = 0, failed = 0, retrying = 0, usedFallback = false;
  let coreReady = 0;
  const items = [];
  for (const it of PRELOAD.stage1Map.values()) {
    loaded += Math.max(0, it.loadedBytes || 0);
    total += Math.max(it.loadedBytes || 0, it.totalBytes || 0, 1);
    if (it.done) done++;
    if (it.done && !it.failed && SKY_CORE?.has(it.key)) coreReady++;
    if (it.failed) failed++;
    if (it.retrying) retrying++;
    if (it.usedFallback) usedFallback = true;
    items.push({ key: it.key, done: it.done, failed: it.failed, loadedBytes: it.loadedBytes, totalBytes: it.totalBytes });
  }
  // 动态模块尚未开始逐件注册时，界面与探针都先列出待加载的完整清单。
  if (SKY_CORE && !skyFault) {
    for (const key of SKY_CORE) {
      if (!PRELOAD.stage1Map.has(key)) items.push({ key, done: false, failed: false, loadedBytes: 0, totalBytes: 0 });
    }
  }
  const count = items.length;
  let pct;
  if (SKY_CORE) {
    // 每件解码完成计一步，组装或回退完成计最后一步。传输总字节的预估变化不影响百分比。
    const settled = PRELOAD.stage1Done || (PRELOAD.skipped && bodyStatus !== 'loading' && done === count);
    pct = settled ? 100 : Math.floor(100 * coreReady / (SKY_CORE.size + 1));
  } else {
    pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
    if (count > 0 && done === count && failed === 0) pct = 100;
    else pct = Math.max(0, Math.min(99, pct));
  }
  return { count, done, failed, retrying, usedFallback, loaded, total, pct, items };
}

function renderPreloadUI() {
  if (!PRELOAD.overlayVisible) return;
  const ui = ensurePreloadUI();
  if (!ui) return;
  const baseInfo = getAssetBaseInfo();
  const agg = getStage1Agg();
  ui.ov.style.display = 'flex';
  ui.ov.style.opacity = '1';
  ui.badge.textContent = agg.usedFallback ? `${baseInfo.label} · 已回退本地` : baseInfo.label;
  ui.pctEl.textContent = `${agg.pct}%`;
  ui.bytesEl.textContent = SKY_REQUESTED ? `已传输 ${fmtMB(agg.loaded)} MB`
    : `${fmtMB(agg.loaded)} MB / ${fmtMB(agg.total)} MB`;
  ui.bar.style.width = `${agg.pct}%`;
  if (skyFault) {
    ui.title.textContent = bodyStatus === 'error' ? '🎲 正在载入程序化棋盘' : '🎲 正在载入原版棋盘';
    ui.stage.textContent = bodyStatus === 'error' ? '模型缺失，使用程序化棋盘' : '浮岛天街加载失败，切换原版棋盘';
    ui.stage.style.color = '#fde68a';
  } else if (SKY_REQUESTED && !agg.failed && agg.done === agg.count) {
    ui.stage.textContent = PRELOAD.stage1Done ? '浮岛天街已就绪' : '正在组装浮岛天街';
  } else if (SKY_REQUESTED && agg.failed > 0) {
    ui.stage.textContent = '部分模型加载失败，正在准备备用模型';
    ui.stage.style.color = '#fde68a';
  } else if (agg.failed > 0) {
    ui.stage.textContent = `部分核心模型加载异常（已自动重试，已完成 ${agg.done - agg.failed}/${agg.count}），可点击下方按钮先行进入`;
    ui.stage.style.color = '#fca5a5';
  } else if (agg.retrying > 0) {
    ui.stage.textContent = `阶段 1/2 · 正在重试拉取核心资源 (${agg.done}/${agg.count})`;
    ui.stage.style.color = '#fde68a';
  } else {
    ui.stage.textContent = `阶段 1/2 · 加载核心棋盘与角色模型 (${agg.done}/${agg.count})`;
    ui.stage.style.color = '#cbd5e1';
  }
  ui.skip.style.display = PRELOAD.skipRevealed ? 'block' : 'none';
}

function revealSkipButton(reason) {
  PRELOAD.skipRevealed = true;
  if (!PRELOAD.skipReason) PRELOAD.skipReason = reason || 'timeout';
  if (PRELOAD.ui && PRELOAD.overlayVisible) {
    PRELOAD.ui.skip.style.display = 'block';
    renderPreloadUI();
  }
}

function hidePreloadUI() {
  PRELOAD.overlayVisible = false;
  if (PRELOAD.skipTimer) { clearTimeout(PRELOAD.skipTimer); PRELOAD.skipTimer = 0; }
  if (PRELOAD.fadeTimer) { clearTimeout(PRELOAD.fadeTimer); PRELOAD.fadeTimer = 0; }
  if (PRELOAD.ui) {
    PRELOAD.ui.ov.style.display = 'none';
  }
}

function ensureLoadUI() {
  if (!mountEl) return null;
  if (!LOAD_UI.el) {
    const wrap = document.createElement('div');
    wrap.id = 'b3dLoadPill';
    wrap.style.cssText =
      'position:absolute;left:50%;bottom:14px;transform:translateX(-50%);z-index:20;' +
      'min-width:200px;max-width:280px;padding:7px 12px;border-radius:10px;' +
      'background:rgba(8,13,24,0.88);border:1px solid rgba(140,180,245,0.28);' +
      'color:#dbeafe;font:12px/1.35 system-ui,-apple-system,sans-serif;' +
      'pointer-events:none;box-shadow:0 6px 20px rgba(0,0,0,0.45);display:none';
    const txt = document.createElement('div');
    txt.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;margin-bottom:5px';
    const track = document.createElement('div');
    track.style.cssText = 'height:3px;border-radius:3px;background:rgba(255,255,255,0.14);overflow:hidden';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:100%;width:0%;border-radius:3px;background:linear-gradient(90deg,#38bdf8,#f5c451);transition:width .12s ease-out';
    track.appendChild(bar);
    wrap.appendChild(txt);
    wrap.appendChild(track);
    LOAD_UI.el = wrap;
    LOAD_UI.txt = txt;
    LOAD_UI.bar = bar;
  }
  if (LOAD_UI.el.parentNode !== mountEl) mountEl.appendChild(LOAD_UI.el);
  return LOAD_UI.el;
}

function updateStage2Pill() {
  if (PRELOAD.overlayVisible) {
    if (LOAD_UI.el) LOAD_UI.el.style.display = 'none';
    return;
  }
  const total = PRELOAD.stage2Map.size;
  if (!total) return;
  let done = 0;
  for (const it of PRELOAD.stage2Map.values()) if (it.done) done++;
  const el = ensureLoadUI();
  if (!el) return;
  if (done >= total) {
    LOAD_UI.txt.textContent = `全部场景模型已就绪 (${done}/${total})`;
    LOAD_UI.bar.style.width = '100%';
    if (!LOAD_UI.hideTimer) {
      LOAD_UI.hideTimer = setTimeout(() => {
        LOAD_UI.hideTimer = 0;
        if (LOAD_UI.el) LOAD_UI.el.style.display = 'none';
      }, 900);
    }
    return;
  }
  if (LOAD_UI.hideTimer) { clearTimeout(LOAD_UI.hideTimer); LOAD_UI.hideTimer = 0; }
  const pct = Math.max(5, Math.min(99, Math.round((done / total) * 100)));
  el.style.display = 'block';
  LOAD_UI.txt.textContent = `阶段 2/2 · 后台续载地段与设施 ${pct}% (${done}/${total})`;
  LOAD_UI.bar.style.width = `${pct}%`;
}

function updateLoadUI(entry) {
  if (PRELOAD.overlayVisible && PRELOAD.phase === 'stage1') {
    if (LOAD_UI.el) LOAD_UI.el.style.display = 'none';
    return;
  }
  if (LOAD_UI.hideTimer) { clearTimeout(LOAD_UI.hideTimer); LOAD_UI.hideTimer = 0; }
  const el = ensureLoadUI();
  if (!el) return;
  if (!entry || entry.status === 'ready') {
    if (PRELOAD.phase === 'stage2') { updateStage2Pill(); return; }
    el.style.display = 'none';
    return;
  }
  if (entry.status === 'error') {
    el.style.display = 'block';
    LOAD_UI.txt.textContent = '3D 棋子加载失败，已切换占位模型';
    LOAD_UI.bar.style.width = '100%';
    LOAD_UI.hideTimer = setTimeout(() => {
      LOAD_UI.hideTimer = 0;
      if (LOAD_UI.el) LOAD_UI.el.style.display = 'none';
    }, 1800);
    return;
  }
  const pct = Math.max(5, Math.min(99, Math.round((entry.progress || 0) * 100)));
  el.style.display = 'block';
  LOAD_UI.txt.textContent = `加载 3D 棋子模型 ${pct}%`;
  LOAD_UI.bar.style.width = `${pct}%`;
}

function prepareGLBMaterial(srcMat) {
  const mat = srcMat || new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0 });
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  if (mat.map) {
    mat.map.colorSpace = T.SRGBColorSpace;
    mat.map.anisotropy = maxAniso;
    mat.map.needsUpdate = true;
    /* 暗夜 M02 棋盘下用克制的暖色底发射贴图防止角色面部、下颌与服饰发黑（眼球保留低自发光保持深邃高光） */
    const isEye = /iris|cornea|eye/i.test(mat.name || '');
    mat.emissive = new T.Color(0xfff3e8);
    mat.emissiveMap = mat.map;
    mat.emissiveIntensity = isEye ? 0.14 : 0.24;
  }
  if (mat.roughnessMap) {
    mat.roughnessMap.anisotropy = maxAniso;
    mat.roughnessMap.needsUpdate = true;
  }
  mat.needsUpdate = true;
  return mat;
}

function ensureGLBLoaded(src, roleDesc) {
  if (!src) return null;
  const key = normalizeAssetRelPath(src);
  const url = resolveAssetUrl(key);
  if (GLB_CACHE.has(url)) return GLB_CACHE.get(url);

  let _resolvePromise = null, _rejectPromise = null;
  const entry = {
    src, key, url, status: 'loading', progress: 0.05,
    loadedBytes: 0, totalBytes: estimateGlbBytes(key), loadMs: 0, error: null,
    template: null, animations: [], clipNames: [], idleClip: null, runClip: null, laughClip: null, hasSkin: false,
    meshes: [], triangles: 0, minY: 0, promise: null
  };
  entry.promise = new Promise((res, rej) => { _resolvePromise = res; _rejectPromise = rej; });
  entry.promise.catch(() => {});
  GLB_CACHE.set(url, entry);
  const t0 = performance.now();
  updateLoadUI(entry);

  const onLoad = (gltf) => {
    gltf.scene.updateMatrixWorld(true);
    const box = new T.Box3().setFromObject(gltf.scene);
    const rawMinY = Number.isFinite(box.min.y) ? box.min.y : 0;
    entry.minY = Math.abs(rawMinY) < 0.02 ? 0 : rawMinY;
    const meshes = [];
    let tris = 0;
    let hasSkin = false;
    gltf.scene.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      obj.castShadow = false;
      obj.frustumCulled = false;      // 骨骼动画蒙皮顶点越出初始包围盒时不误剔除
      if (obj.isSkinnedMesh) hasSkin = true;
      const geo = obj.geometry;
      if (geo.index) tris += Math.round(geo.index.count / 3);
      else if (geo.attributes && geo.attributes.position) tris += Math.round(geo.attributes.position.count / 3);
      const mats = Array.isArray(obj.material) ? obj.material.map(prepareGLBMaterial) : prepareGLBMaterial(obj.material);
      obj.material = mats;
      const primaryMat = Array.isArray(mats) ? mats[0] : mats;
      meshes.push({ geometry: geo, material: primaryMat, localMatrix: obj.matrixWorld.clone() });
    });
    if (!meshes.length) {
      entry.status = 'error';
      entry.error = 'GLB contains no mesh';
      entry.loadMs = Math.round(performance.now() - t0);
      updateLoadUI(entry);
      if (_rejectPromise) _rejectPromise(new Error(entry.error));
      return;
    }
    const anims = Array.isArray(gltf.animations) ? gltf.animations : [];
    const wantedIdle = roleDesc && roleDesc.idleClip;
    const wantedRun = roleDesc && (roleDesc.runClip || roleDesc.walkClip);
    const wantedLaugh = roleDesc && roleDesc.laughClip;
    entry.template = gltf.scene;
    entry.animations = anims;
    entry.clipNames = anims.map((c) => c.name);
    entry.idleClip = (wantedIdle ? T.AnimationClip.findByName(anims, wantedIdle) : null)
      || T.AnimationClip.findByName(anims, 'idle')
      || T.AnimationClip.findByName(anims, 'Idle')
      || null;
    entry.runClip = (wantedRun ? T.AnimationClip.findByName(anims, wantedRun) : null)
      || T.AnimationClip.findByName(anims, 'run')
      || T.AnimationClip.findByName(anims, 'walk')
      || anims.find((c) => /run|walk/i.test(c.name))
      || null;
    entry.laughClip = (wantedLaugh ? T.AnimationClip.findByName(anims, wantedLaugh) : null)
      || T.AnimationClip.findByName(anims, 'laugh')
      || anims.find((c) => /laugh/i.test(c.name))
      || null;
    entry.hasSkin = hasSkin;
    entry.meshes = meshes;
    entry.triangles = tris;
    entry.status = 'ready';
    entry.progress = 1;
    entry.loadMs = Math.round(performance.now() - t0);
    updateLoadUI(entry);
    if (TOK_ACTIVE_SRCS.has(src) || TOK.activeSrc === src) {
      buildTokens();
      placeTurnRing();
      requestRender();
      stat();
    }
    if (_resolvePromise) _resolvePromise(entry);
  };

  const onProgress = (loaded, total) => {
    entry.loadedBytes = loaded || 0;
    entry.totalBytes = total || entry.totalBytes;
    entry.progress = entry.totalBytes > 0
      ? Math.min(0.95, entry.loadedBytes / entry.totalBytes)
      : Math.min(0.9, entry.loadedBytes / 450000);
    if ((TOK_ACTIVE_SRCS.has(src) || TOK.activeSrc === src) && entry.status === 'loading') updateLoadUI(entry);
  };

  const onErr = (err) => {
    entry.status = 'error';
    entry.error = String((err && err.message) || err || 'load error');
    entry.loadMs = Math.round(performance.now() - t0);
    console.warn('[3D] GLB 加载失败，回退占位棋子:', url, err);
    if (TOK_ACTIVE_SRCS.has(src) || TOK.activeSrc === src) updateLoadUI(entry);
    if (_rejectPromise) _rejectPromise(err instanceof Error ? err : new Error(entry.error));
  };

  const inlineB64 = (!src || src.includes('doujie')) && typeof window !== 'undefined' ? (window.__INLINE_GLB_B64 || '') : '';
  if (inlineB64) {
    Promise.resolve().then(() => {
      const bin = atob(inlineB64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      getSharedGLTFLoader().parse(u8.buffer, '', onLoad, onErr);
    }).catch(onErr);
    return entry;
  }

  loadGlb(key, null, { onProgress }).then(onLoad, onErr);
  return entry;
}

/* ---------- 5.4c 骨骼动画棋子（SkeletonUtils + AnimationMixer）+ 贴地极淡光晕 + 走格驱动 ----------
   位置唯一真相仍是 state.players[].pos —— 这一层管「怎么跑过去」与「待机/跑步混合」：
   · 每个玩家通过 SkeletonUtils.clone 独立克隆骨架并驱动自己的 AnimationMixer，
     共享同一份 BufferGeometry / Material / Texture（零重复显存上传）；
   · 去掉立体圆盘底座，双靴直接稳踩路面，脚下铺贴地软影 + 极淡半透明玩家色光晕；
   · 静止回稳到 idle 后持续保持呼吸与微转头律动（桌面 60fps；触屏纯待机 28~30fps 节流；切后台停止 rAF 零耗电）；
   · 渲染循环内零 new THREE.Vector3/Quaternion/Matrix4 分配。 */
const wrapPi = (a) => {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
};

const BOOT_GROUND_Y = 0.0020;      // 角色脚底微抬 2.0mm（位于光晕 1.8mm 与软影 0.8mm 上方），稳踩 M02 路面不浮空不陷地
const tokActorsGroup = new T.Group();
scene.add(tokActorsGroup);
const TOK_ACTORS = new Map();      // pid -> { pid, url, root, model, mixer, idleAction, runAction, laughAction, state, fadeUntil, forcedAnim, laughLoop, scale, runDur, idleDur, laughDur, phaseOffset, breathPhase, laughCooldownUntil, pendingLaugh }
const TOK_PREV_MONEY = new Map();  // pid -> last seen player cash for gain fallback detection
const TOK_LAUGH_FX_AT = new Map(); // pid -> TOK.clock when positive money fx arrived (dedup state gain)

let camUp = false;
let dieRolling = false;
let inputUp = false;               // drag / pinch 在第 6 节声明，未初始化前不读
const IDLE_TOUCH_MIN_MS = 33;      // 触屏纯待机节流间隔（≥33ms ≈ 28~30fps）
const MQ_COARSE = (typeof matchMedia === 'function') ? matchMedia('(pointer: coarse)') : null;
const MQ_HOVER_FINE = (typeof matchMedia === 'function') ? matchMedia('(hover: hover) and (pointer: fine)') : null;
function isTouchDevice() {
  if (MQ_COARSE && MQ_COARSE.matches) return true;
  if (MQ_HOVER_FINE && !MQ_HOVER_FINE.matches && typeof navigator !== 'undefined' && (navigator.maxTouchPoints || 0) > 0) return true;
  return false;
}
function idleTargetFps() {
  return isTouchDevice() ? 30 : 60;
}
function isIdleBreathingActive() {
  return TOK.mode === 'rigged' && canRender();
}
function isFullRateActive() {
  if (TOK.move.size > 0) return true;
  if (dieRolling || GROW.raf || turnRaf) return true;
  if (inputUp && (drag || pinch)) return true;
  if (camUp && (CAM.raf || CAM.tw)) return true;
  if (TOK.mode === 'rigged') {
    let busy = false;
    TOK_ACTORS.forEach((a) => {
      if (TOK.clock < a.fadeUntil || a.forcedAnim === 'run' || a.state === 'laugh' || a.forcedAnim === 'laugh') busy = true;
    });
    if (busy) return true;
  }
  return false;
}
const TOK = {
  clock: 0, raf: 0, last: 0, shadowTick: 0,
  move: new Map(),        // pid -> {pts, seg, segYaws, startYaw, curYaw, endYaw, L, t0, dur, hopDur, landMs, rigged, end, idx}
  cur: new Map(),         // pid -> 当前渲染位姿 {x, y, z, yaw, lift}
  yaw: new Map(),         // pid -> 当前朝向弧度（+Z 基准）
  prevPos: new Map(),     // pid -> 上一快照的 pos
  seats: [],              // 实例下标 -> {pid, x, y, z, yaw}
  parts: [],              // 占位/非骨骼回退合批 [{mesh, localMatrix, colorMode, fixedColor}]
  rigs: [],               // 非骨骼模式下外层 THREE.Group
  mode: 'placeholder',    // 'rigged' | 'glb' | 'placeholder'
  activeSrc: '',
  cfg: {
    hopStep: Math.round(SERVER_HOP_MS / 0.8),  // 每格时长（2D MP_HOP_MS=165 ÷ 0.8 ≈ 206ms）
    hopAir: 0.84,           // 占位几何体抛物线占比
    hopLift: 0.26,          // 占位几何体跳跃抬升（骨骼棋子贴地奔跑，lift=0）
    landMs: 140,            // 占位几何体落定弹跳收尾
    delay: 240,             // 收到快照到起步的缓冲
    maxStep: 12,            // 位移超过它按传送处理（骰子最大 12）
    settle: 170             // 同格重排的近距归位
  },
  blob: null,             // 棋子贴地柔和圆斑阴影
  blobR: 0.3,
  aura: null,             // 极淡半透明玩家色贴地光晕
  auraDia: 0.42,
  auraLift: 0.002
};

const TOK_POOL = {
  mode: 'none',
  sig: '',
  cap: 0,
  layers: [],
  ownedGeos: [],
  ownedMats: [],
  blobMesh: null,
  blobCap: 0,
  auraMesh: null,
  auraCap: 0
};

/* ============================================================
   5.3b 棋子的「假影子」：贴地径向渐变圆斑（v2.19）

   为什么换掉 shadow map：棋子一走动，`shadowMap.needsUpdate = true` 就要把整张
   2048² 影子贴图重烘一遍 —— 每帧 4.2M 像素的深度写入 + 全场景 39 个 drawcall 再走
   一次，等于「每帧画两遍」。桌面 GPU 上这是 0.1ms（所以我一直在本地验不出问题），
   手机 GPU 上却是压垮 30fps 的主要那一笔：量级上比主画面本身的片元着色还贵。

   圆斑的成本是 1 个 drawcall + 几枚实例矩阵，走格时影子贴图完全不用动（静态阴影仍由
   autoUpdate=false 保证「只在场景变化时烘一次」）。视觉上反而更可控：跳得越高，
   圆斑越小 —— 这一层「离地感」以前是靠重烘真影子顺带给的。
   ============================================================ */
const BLOB_TEX = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const rg = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  rg.addColorStop(0, 'rgba(0,0,0,0.74)');
  rg.addColorStop(0.38, 'rgba(0,0,0,0.46)');
  rg.addColorStop(0.70, 'rgba(0,0,0,0.16)');
  rg.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rg;
  g.fillRect(0, 0, 64, 64);
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
})();
/* 几何先转成水平面：实例矩阵里就只剩平移 + 缩放，省掉每帧拼四元数 */
const BLOB_GEO = new T.PlaneGeometry(1, 1);
BLOB_GEO.rotateX(-Math.PI / 2);
const BLOB_MAT = new T.MeshBasicMaterial({
  map: BLOB_TEX, transparent: true, depthWrite: false,
  /* 影子贴在路面 / 地块面上，只差几毫米 —— 用 polygonOffset 拉到深度前面，
     免得和地面抢 z（手机上深度精度更低，这个偏移是必须的） */
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4
});

/* 极淡半透明玩家色贴地光晕（取代厚重立体圆盘底座，保留双靴直接踩地感） */
const AURA_TEX = (() => {
  const S = 128, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const rg = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  rg.addColorStop(0.00, 'rgba(255,255,255,0.05)');
  rg.addColorStop(0.38, 'rgba(255,255,255,0.14)');
  rg.addColorStop(0.62, 'rgba(255,255,255,0.48)');
  rg.addColorStop(0.78, 'rgba(255,255,255,0.22)');
  rg.addColorStop(1.00, 'rgba(255,255,255,0.00)');
  g.fillStyle = rg;
  g.fillRect(0, 0, S, S);
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
})();
const AURA_GEO = new T.PlaneGeometry(1, 1);
AURA_GEO.rotateX(-Math.PI / 2);
const AURA_MAT = new T.MeshBasicMaterial({
  map: AURA_TEX, color: 0xffffff, transparent: true, opacity: 0.68,
  depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2
});

const easeInOut = (u) => (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2);

/* 路心锚点 → 路径点；起点用「当前渲染位置」，终点用「泊位座位」
   拐角格不铺沥青，中间经过拐角时走**路心拐点**（±4.79）而不是格心，
   这样转角是沿直角环拐过去的，不会斜着切进地块。 */
function tileAnchorPt(idx) {
  if (tiles[idx] && tiles[idx].data.t === 'corner') {
    const a = trackAnchor(idx), b = berthPoint(idx);
    return { x: a.x, y: b.y, z: a.z };
  }
  const a = berthPoint(idx);
  return { x: a.x, y: a.y, z: a.z };
}

function withSegs(pts) {
  const seg = [];
  let L = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    seg.push(d); L += d;
  }
  return { pts, seg, L };
}

function tokenPath(fromPos, toPos, startPt, endPt) {
  const N = tiles.length;
  const pts = [{ x: startPt.x, y: startPt.y, z: startPt.z }];
  const delta = ((toPos - fromPos) % N + N) % N;
  for (let k = 1; k < delta; k++) pts.push(tileAnchorPt((fromPos + k) % N));
  pts.push({ x: endPt.x, y: endPt.y, z: endPt.z });
  return withSegs(pts);
}

/* 渲染循环零分配复用对象 */
const _evalOut = { x: 0, y: 0, z: 0, yaw: 0, lift: 0, sx: 1, sy: 1, sz: 1, speed: 0 };

/* 沿路径按弧长平滑取点（只给「同格重排」这类近距归位用，不叠跳跃） */
function tokenSlide(m, u, out) {
  const pt = m.pts;
  const res = out || _evalOut;
  if (pt.length === 1 || !(m.L > 1e-4)) {
    const last = pt[pt.length - 1];
    res.x = last.x; res.y = last.y; res.z = last.z;
    return res;
  }
  const target = Math.min(1, Math.max(0, u)) * m.L;
  let acc = 0;
  for (let i = 0; i < m.seg.length; i++) {
    const d = m.seg[i];
    if (acc + d >= target || i === m.seg.length - 1) {
      const f = d > 1e-5 ? (target - acc) / d : 1;
      const a = pt[i], b = pt[i + 1];
      res.x = a.x + (b.x - a.x) * f;
      res.y = a.y + (b.y - a.y) * f;
      res.z = a.z + (b.z - a.z) * f;
      return res;
    }
    acc += d;
  }
  const last = pt[pt.length - 1];
  res.x = last.x; res.y = last.y; res.z = last.z;
  return res;
}

function samplePathArc(m, targetDist, out) {
  const pt = m.pts;
  if (pt.length <= 1 || !(m.L > 1e-5)) {
    const last = pt[pt.length - 1];
    out.x = last.x; out.y = last.y; out.z = last.z;
    return Math.max(0, m.seg.length - 1);
  }
  let acc = 0;
  for (let i = 0; i < m.seg.length; i++) {
    const d = m.seg[i];
    if (acc + d >= targetDist || i === m.seg.length - 1) {
      const f = d > 1e-5 ? (targetDist - acc) / d : 1;
      const a = pt[i], b = pt[i + 1];
      out.x = a.x + (b.x - a.x) * f;
      out.y = a.y + (b.y - a.y) * f;
      out.z = a.z + (b.z - a.z) * f;
      return i;
    }
    acc += d;
  }
  const last = pt[pt.length - 1];
  out.x = last.x; out.y = last.y; out.z = last.z;
  return Math.max(0, m.seg.length - 1);
}

function evalMotion(m, dtSec) {
  const t = TOK.clock - m.t0;
  const yaw0 = m.startYaw != null ? m.startYaw : 0;
  if (t <= 0) {
    const p0 = m.pts[0];
    _evalOut.x = p0.x; _evalOut.y = p0.y; _evalOut.z = p0.z;
    _evalOut.yaw = yaw0; _evalOut.lift = 0; _evalOut.sx = 1; _evalOut.sy = 1; _evalOut.sz = 1; _evalOut.speed = 0;
    return _evalOut;
  }
  if (m.mode === 'settle') {                       // 同格重排：平滑挪一小步，不跳也不乱转头
    const u = t / m.dur;
    if (u >= 1) {
      _evalOut.x = m.end.x; _evalOut.y = m.end.y; _evalOut.z = m.end.z;
      _evalOut.yaw = m.endYaw != null ? m.endYaw : yaw0;
    } else {
      tokenSlide(m, easeInOut(u), _evalOut);
      _evalOut.yaw = yaw0;
    }
    _evalOut.lift = 0; _evalOut.sx = 1; _evalOut.sy = 1; _evalOut.sz = 1; _evalOut.speed = 0;
    return _evalOut;
  }
  const step = m.step || TOK.cfg.hopStep;
  const hopDur = m.hopDur != null ? m.hopDur : (m.seg.length * step);
  const endYaw = m.endYaw != null ? m.endYaw : yaw0;

  /* 骨骼动画角色：沿棋盘格平滑贴地奔跑（去掉整人抛物线大跳与果冻压扁） + 拐角最短角转向 */
  if (m.rigged) {
    const u = hopDur > 0 ? Math.min(1, t / hopDur) : 1;
    const ramp = Math.min(0.32, 0.22 / Math.max(1, m.seg.length));
    const V = 1 / (1 - ramp);
    let dNorm, vNorm;
    if (u < ramp) {
      dNorm = 0.5 * (V / ramp) * u * u;
      vNorm = V * (u / ramp);
    } else if (u <= 1 - ramp) {
      dNorm = 0.5 * V * ramp + V * (u - ramp);
      vNorm = V;
    } else {
      const rem = 1 - u;
      dNorm = 1 - 0.5 * (V / ramp) * rem * rem;
      vNorm = V * (rem / ramp);
    }
    const segIdx = samplePathArc(m, dNorm * m.L, _evalOut);
    const targetYaw = m.segYaws && m.segYaws.length ? m.segYaws[Math.min(segIdx, m.segYaws.length - 1)] : endYaw;
    const prevCurYaw = m.curYaw != null ? m.curYaw : yaw0;
    const turnAlpha = dtSec > 0 ? (1 - Math.exp(-dtSec / 0.065)) : 1;
    m.curYaw = u >= 1 ? endYaw : (prevCurYaw + wrapPi(targetYaw - prevCurYaw) * turnAlpha);
    _evalOut.yaw = m.curYaw;
    _evalOut.lift = 0;
    _evalOut.sx = 1; _evalOut.sy = 1; _evalOut.sz = 1;
    _evalOut.speed = vNorm * (m.L / Math.max(0.05, hopDur / 1000));
    return _evalOut;
  }

  /* 占位/静态几何回退：保留逐格跳跃节奏 */
  if (t < hopDur && m.seg.length > 0) {
    const u = t / step;
    const i = Math.min(m.seg.length - 1, Math.floor(u));
    const p = u - i;
    const prevYaw = i === 0 ? yaw0 : m.segYaws[i - 1];
    const targetYaw = m.segYaws[i];
    const turnU = Math.min(1, p / 0.45);
    const turnE = 1 - Math.pow(1 - turnU, 3);
    const yaw = prevYaw + wrapPi(targetYaw - prevYaw) * turnE;
    const a = m.pts[i], b = m.pts[i + 1];

    if (p < TOK.cfg.hopAir) {
      const f = p / TOK.cfg.hopAir;
      const e = 1 - (1 - f) * (1 - f);
      const lift = TOK.cfg.hopLift * Math.sin(Math.PI * f);
      const stretch = 0.08 * Math.pow(Math.sin(Math.PI * f), 0.7) * (0.35 + 0.65 * Math.pow(Math.cos(Math.PI * f), 2));
      const sy = 1 + stretch, sInv = 1 / Math.sqrt(sy);
      _evalOut.x = a.x + (b.x - a.x) * e;
      _evalOut.y = a.y + (b.y - a.y) * e + lift;
      _evalOut.z = a.z + (b.z - a.z) * e;
      _evalOut.yaw = yaw; _evalOut.lift = lift;
      _evalOut.sx = sInv; _evalOut.sy = sy; _evalOut.sz = sInv; _evalOut.speed = 0;
      return _evalOut;
    }
    const g = (p - TOK.cfg.hopAir) / Math.max(0.01, 1 - TOK.cfg.hopAir);
    const squash = 0.13 * Math.sin(Math.PI * g);
    const sy = 1 - squash, sInv = 1 / Math.sqrt(sy);
    _evalOut.x = b.x; _evalOut.y = b.y; _evalOut.z = b.z;
    _evalOut.yaw = yaw; _evalOut.lift = 0;
    _evalOut.sx = sInv; _evalOut.sy = sy; _evalOut.sz = sInv; _evalOut.speed = 0;
    return _evalOut;
  }

  const landDur = Math.max(1, m.landMs || TOK.cfg.landMs);
  const lu = Math.min(1, (t - hopDur) / landDur);
  const dy = lu >= 1 ? 0 : -0.24 * Math.sin(lu * Math.PI * 1.85) * Math.pow(1 - lu, 2);
  const sy = Math.max(0.72, 1 + dy), sInv = 1 / Math.sqrt(sy);
  _evalOut.x = m.end.x; _evalOut.y = m.end.y; _evalOut.z = m.end.z;
  _evalOut.yaw = endYaw; _evalOut.lift = 0;
  _evalOut.sx = sInv; _evalOut.sy = sy; _evalOut.sz = sInv; _evalOut.speed = 0;
  return _evalOut;
}

const tmpRigMtx = new T.Matrix4();
function ensureRig(k) {
  while (TOK.rigs.length <= k) TOK.rigs.push(new T.Group());
  return TOK.rigs[k];
}

function setCurPose(pid, pos) {
  let c = TOK.cur.get(pid);
  if (!c) {
    c = { x: 0, y: 0, z: 0, yaw: 0, lift: 0 };
    TOK.cur.set(pid, c);
  }
  c.x = pos.x; c.y = pos.y; c.z = pos.z;
  c.yaw = pos.yaw != null ? pos.yaw : 0;
  c.lift = pos.lift || 0;
}

/* 只更新外层位姿/旋转矩阵与贴地阴影/光晕，绝不碰几何/材质或新分配对象 */
function writeSeat(k, pos) {
  const lift = pos.lift || 0;
  const yaw = pos.yaw != null ? pos.yaw : 0;
  const seat = TOK.seats[k];
  if (seat && seat.actor) {
    seat.actor.root.position.set(pos.x, pos.y, pos.z);
    seat.actor.root.rotation.set(0, yaw, 0);
    if (TOK.aura && seat.auraIdx >= 0) {
      const ad = seat.auraDia != null ? seat.auraDia : TOK.auraDia;
      mtx.compose(vp.set(pos.x, pos.y - lift + TOK.auraLift, pos.z), qt.identity(), vs.set(ad, 1, ad));
      TOK.aura.setMatrixAt(seat.auraIdx, mtx);
      TOK.aura.instanceMatrix.needsUpdate = true;
    }
  } else if (seat && seat.basicIdx >= 0) {
    const sx = pos.sx != null ? pos.sx : 1;
    const sy = pos.sy != null ? pos.sy : 1;
    const sz = pos.sz != null ? pos.sz : 1;
    const rig = ensureRig(seat.basicIdx);
    rig.position.set(pos.x, pos.y, pos.z);
    rig.rotation.set(0, yaw, 0);
    rig.scale.set(sx, sy, sz);
    rig.updateMatrix();
    for (const layer of TOK.parts) {
      tmpRigMtx.multiplyMatrices(rig.matrix, layer.localMatrix);
      layer.mesh.setMatrixAt(seat.basicIdx, tmpRigMtx);
    }
  }
  if (TOK.blob) {
    const f = Math.min(1, lift / TOK.cfg.hopLift);
    const s = TOK.blobR * (1 - 0.45 * f);
    mtx.compose(vp.set(pos.x, pos.y - lift + 0.0008, pos.z), qt.identity(), vs.set(s, 1, s));
    TOK.blob.setMatrixAt(k, mtx);
    TOK.blob.instanceMatrix.needsUpdate = true;
  }
}

function isLaughHeadActive(actor) {
  if (!actor || actor.state !== 'laugh' || !actor.laughAction) return false;
  const dur = actor.laughDur || 2.4;
  const t = actor.laughAction.time;
  // naiwa.glb: f0..5 (0..0.167s) and f65..72 (2.167..2.40s) use Head_Normal via STEP;
  // f6..64 (0.20..2.133s) show Head_Laugh. Never linear-crossfade weights across that band.
  return t >= 0.16 && t < Math.max(0.20, dur - 0.22);
}

function stopActorActions(actor, keepAction) {
  if (actor.idleAction && actor.idleAction !== keepAction) actor.idleAction.stop();
  if (actor.runAction && actor.runAction !== keepAction) actor.runAction.stop();
  if (actor.laughAction && actor.laughAction !== keepAction) actor.laughAction.stop();
}

function transitionActor(actor, nextState, fadeSec, runTimeScale, opts = {}) {
  if (!actor || !actor.mixer) return;
  const prevState = actor.state;
  const fromAction = prevState === 'laugh'
    ? actor.laughAction
    : (prevState === 'run' ? actor.runAction : actor.idleAction);
  const snapFromLaugh = prevState === 'laugh' && nextState !== 'laugh'
    && (opts.snap != null ? !!opts.snap : (isLaughHeadActive(actor) || !actor.laughAction || !actor.laughAction.isRunning()));

  if (nextState === 'laugh') {
    if (!actor.laughAction) return;
    actor.model.scale.setScalar(actor.scale);
    const ts = runTimeScale != null ? runTimeScale : 1.0;
    const loop = !!opts.loop;
    const restart = !!opts.restart || prevState !== 'laugh';
    const seekTime = opts.time != null ? Number(opts.time) : (opts.seek != null ? Number(opts.seek) : null);
    if (restart) {
      const shouldSnap = seekTime != null && seekTime >= 0.16 && seekTime < Math.max(0.20, (actor.laughDur || 2.4) - 0.22);
      actor.state = 'laugh';
      actor.laughLoop = loop;
      actor.laughAction.enabled = true;
      actor.laughAction.paused = false;
      actor.laughAction.reset()
        .setLoop(loop ? T.LoopRepeat : T.LoopOnce, loop ? Infinity : 1)
        .setEffectiveTimeScale(ts)
        .setEffectiveWeight(1);
      actor.laughAction.clampWhenFinished = false;
      if (shouldSnap || !fromAction || fromAction === actor.laughAction || !fromAction.isRunning()) {
        stopActorActions(actor, actor.laughAction);
        actor.laughAction.play();
        if (seekTime != null) actor.laughAction.time = seekTime;
        actor.mixer.update(0.001);
        actor.fadeUntil = TOK.clock + 20;
      } else {
        const f = fadeSec != null ? fadeSec : 0.06;
        if (actor.idleAction && actor.idleAction !== fromAction) actor.idleAction.stop();
        if (actor.runAction && actor.runAction !== fromAction) actor.runAction.stop();
        actor.laughAction.play();
        if (seekTime != null) actor.laughAction.time = seekTime;
        fromAction.crossFadeTo(actor.laughAction, f, false);
        actor.fadeUntil = TOK.clock + Math.round(f * 1000) + 25;
      }
    } else {
      actor.laughAction.setEffectiveTimeScale(ts);
      if (seekTime != null) {
        actor.laughAction.time = seekTime;
        actor.mixer.update(0.001);
      }
    }
    if (opts.pause) actor.laughAction.paused = true;
    return;
  }

  if (nextState === 'run') {
    if (!actor.runAction) return;
    actor.model.scale.setScalar(actor.scale);
    const ts = runTimeScale != null ? runTimeScale : 1.15;
    if (prevState !== 'run') {
      actor.state = 'run';
      actor.laughLoop = false;
      actor.runAction.enabled = true;
      actor.runAction.reset().setLoop(T.LoopRepeat, Infinity).setEffectiveTimeScale(ts).setEffectiveWeight(1);
      if (snapFromLaugh || (prevState === 'laugh' && (!actor.laughAction || !actor.laughAction.isRunning()))) {
        stopActorActions(actor, actor.runAction);
        actor.runAction.play();
        actor.mixer.update(0.001);
        actor.fadeUntil = TOK.clock + 20;
      } else if (fromAction && fromAction.isRunning()) {
        const f = fadeSec != null ? fadeSec : 0.13;
        actor.runAction.play();
        fromAction.crossFadeTo(actor.runAction, f, false);
        actor.fadeUntil = TOK.clock + Math.round(f * 1000) + 35;
      } else {
        const f = fadeSec != null ? fadeSec : 0.11;
        actor.runAction.fadeIn(f).play();
        actor.fadeUntil = TOK.clock + Math.round(f * 1000) + 35;
      }
    } else {
      actor.runAction.setEffectiveTimeScale(ts);
    }
    return;
  }

  if (prevState !== 'idle' || opts.restart) {
    actor.state = 'idle';
    actor.laughLoop = false;
    if (prevState === 'laugh') actor.laughCooldownUntil = TOK.clock + 800;
    if (actor.idleAction) {
      actor.idleAction.enabled = true;
      actor.idleAction.reset().setLoop(T.LoopRepeat, Infinity).setEffectiveTimeScale(1).setEffectiveWeight(1);
      if (actor.phaseOffset) actor.idleAction.time = actor.phaseOffset;
      if (snapFromLaugh || !fromAction || fromAction === actor.idleAction || !fromAction.isRunning()) {
        stopActorActions(actor, actor.idleAction);
        actor.idleAction.play();
        actor.mixer.update(0.001);
        actor.fadeUntil = TOK.clock + 20;
      } else {
        const f = fadeSec != null ? fadeSec : 0.20;
        if (actor.runAction && actor.runAction !== fromAction) actor.runAction.stop();
        if (actor.laughAction && actor.laughAction !== fromAction) actor.laughAction.stop();
        actor.idleAction.play();
        fromAction.crossFadeTo(actor.idleAction, f, false);
        actor.fadeUntil = TOK.clock + Math.round(f * 1000) + 45;
      }
    } else if (fromAction) {
      const f = snapFromLaugh ? 0 : (fadeSec != null ? fadeSec : 0.18);
      if (f <= 0) {
        stopActorActions(actor, null);
        actor.mixer.update(0);
      } else {
        fromAction.fadeOut(f);
      }
      actor.breathPhase = actor.phaseOffset || 0;
      actor.fadeUntil = TOK.clock + Math.round(f * 1000) + 45;
    }
  }
}

function triggerActorLaugh(pid, opts = {}) {
  const actor = TOK_ACTORS.get(pid);
  if (!actor || !actor.laughAction) return false;
  const force = !!opts.force;
  if (!force && actor.forcedAnim && actor.forcedAnim !== 'laugh') return false;
  if (TOK.move.has(pid) && !force) {
    actor.pendingLaugh = true;
    return true;
  }
  if (!force) {
    if (actor.state === 'laugh') return false;
    if (TOK.clock < (actor.laughCooldownUntil || 0)) return false;
  }
  actor.pendingLaugh = false;
  transitionActor(actor, 'laugh', 0.06, 1.0, opts);
  tokenKick();
  requestRender();
  return true;
}

/* 推进一帧，返回是否仍需要驱动 rAF（含待机呼吸/走格/混合；ts 只在 rAF 里给，用来让 draw 按帧去重） */
function tokenTick(ts, dtMs) {
  if (!TOK.seats.length) { TOK.move.clear(); return false; }
  const rawDtMs = dtMs == null ? 16 : dtMs;
  const moveDtSec = Math.min(0.05, Math.max(0, rawDtMs / 1000));
  const animDtSec = Math.min(0.10, Math.max(0, rawDtMs / 1000));
  const hadMove = TOK.move.size > 0;
  let moveRunning = false, donePid = null;
  TOK.move.forEach((m, pid) => {
    const pos = evalMotion(m, moveDtSec);
    writeSeat(m.idx, pos);
    setCurPose(pid, pos);
    if (m.rigged && m.mode === 'hop' && TOK.clock >= m.t0) {
      const actor = TOK_ACTORS.get(pid);
      if (actor && actor.runAction) {
        const strideLen = (actor.stride > 0 && !actor.idleAction) ? (actor.stride * (actor.scale || 1.05)) : (1.45 * (actor.scale || 1.05));
        const runTS = Math.min(2.3, Math.max(1.05, (pos.speed * (actor.runDur || 0.6)) / strideLen));
        transitionActor(actor, 'run', 0.13, runTS);
      }
    }
    if (TOK.clock >= m.t0 + m.dur) {
      const endYaw = m.endYaw != null ? m.endYaw : (m.startYaw != null ? m.startYaw : 0);
      TOK.move.delete(pid);
      setCurPose(pid, m.end);
      TOK.yaw.set(pid, endYaw);
      writeSeat(m.idx, m.end);
      const actor = TOK_ACTORS.get(pid);
      if (actor && actor.forcedAnim !== 'run') {
        if (actor.pendingLaugh && actor.laughAction) {
          actor.pendingLaugh = false;
          actor.laughCooldownUntil = 0;
          transitionActor(actor, 'laugh', 0.06, 1.0);
        } else {
          transitionActor(actor, 'idle', 0.20, 1.0);
        }
      }
      donePid = pid;
    } else moveRunning = true;
  });

  if (hadMove && TOK.parts.length) {
    for (const { mesh } of TOK.parts) mesh.instanceMatrix.needsUpdate = true;
  }

  let animRunning = false;
  const hidden = typeof document !== 'undefined' && document.hidden;
  if (TOK_ACTORS.size && !hidden) {
    TOK_ACTORS.forEach((actor) => {
      if (actor.state === 'laugh' && actor.laughAction) {
        actor.mixer.update(animDtSec);
        if (!actor.laughLoop && actor.forcedAnim !== 'laugh' && !actor.laughAction.paused) {
          const doneAt = Math.min((actor.laughDur || 2.4) - 0.12, 2.26);
          if (!actor.laughAction.isRunning() || actor.laughAction.time >= doneAt) {
            const useSnap = !actor.laughAction.isRunning() || isLaughHeadActive(actor);
            transitionActor(actor, 'idle', useSnap ? 0 : 0.06, 1.0, { snap: useSnap });
          }
        }
        animRunning = true;
      } else if (actor.idleAction) {
        actor.mixer.update(animDtSec);
        animRunning = true;
      } else {
        const mixing = TOK.move.has(actor.pid) || TOK.clock < actor.fadeUntil || actor.forcedAnim === 'run';
        if (mixing && actor.runAction) {
          actor.mixer.update(animDtSec);
        } else {
          if (actor.runAction && actor.runAction.isRunning()) {
            actor.runAction.stop();
            actor.mixer.update(0);
          }
          actor.breathPhase = ((actor.breathPhase || 0) + animDtSec) % (actor.idleDur || 2.0);
          const sy = 1 + 0.014 * Math.sin((actor.breathPhase / (actor.idleDur || 2.0)) * Math.PI * 2);
          const sxz = 1 / Math.sqrt(sy);
          actor.model.scale.set(actor.scale * sxz, actor.scale * sy, actor.scale * sxz);
        }
        animRunning = true;
      }
    });
  }

  const running = moveRunning || animRunning;
  if (hadMove) placeTurnRing();
  draw(ts);
  if (hadMove && !moveRunning) {
    if (TOK.watch) { clearTimeout(TOK.watch); TOK.watch = 0; }
    if (donePid && CAM.focusPid === donePid && CAM.extraRoll) camExtraHome(donePid);
    camKick();
  }
  return running;
}

function tokenLoop(ts) {
  TOK.raf = 0;
  if (!tokenNeedsTick()) { TOK.last = 0; return; }
  const now = (typeof ts === 'number' && ts > 0) ? ts : performance.now();
  const fullRate = isFullRateActive();
  const minStepMs = (!fullRate && idleTargetFps() <= 30) ? IDLE_TOUCH_MIN_MS : 0;
  if (minStepMs > 0 && TOK.last > 0) {
    const elapsed = now - TOK.last;
    if (elapsed < minStepMs) {
      TOK.raf = requestAnimationFrame(tokenLoop);
      return;
    }
  }
  const rawDt = TOK.last > 0 ? (now - TOK.last) : 16;
  const maxDt = fullRate ? 50 : 100;
  const dtMs = Math.min(maxDt, Math.max(1, rawDt));
  TOK.last = now;
  TOK.clock += dtMs;
  if (tokenTick(ts, dtMs)) TOK.raf = requestAnimationFrame(tokenLoop);
  else TOK.last = 0;
}

/* 兜底落位：后台标签页 / 省电模式下 rAF 会被节流或停掉，保证棋子停在终点并切回 idle */
function tokenFinish() {
  if (!TOK.move.size) return;
  TOK.move.forEach((m, pid) => {
    const endYaw = m.endYaw != null ? m.endYaw : (m.startYaw != null ? m.startYaw : 0);
    setCurPose(pid, m.end);
    TOK.yaw.set(pid, endYaw);
    writeSeat(m.idx, m.end);
    const actor = TOK_ACTORS.get(pid);
    if (actor && actor.forcedAnim !== 'run') {
      if (actor.pendingLaugh && actor.laughAction) {
        actor.pendingLaugh = false;
        actor.laughCooldownUntil = 0;
        actor.state = 'laugh';
        actor.mixer.stopAllAction();
        actor.laughAction.reset().setLoop(T.LoopOnce, 1).setEffectiveTimeScale(1).setEffectiveWeight(1).play();
        actor.mixer.update(0.016);
      } else {
        actor.state = 'idle';
        actor.mixer.stopAllAction();
        if (actor.idleAction) {
          actor.idleAction.reset().setLoop(T.LoopRepeat, Infinity).setEffectiveTimeScale(1).setEffectiveWeight(1).play();
          if (actor.phaseOffset) actor.idleAction.time = actor.phaseOffset;
          actor.mixer.update(0.016);
        } else {
          actor.mixer.update(0);
        }
      }
      actor.fadeUntil = 0;
    }
  });
  TOK.move.clear();
  if (TOK.watch) { clearTimeout(TOK.watch); TOK.watch = 0; }
  if (TOK.parts.length) for (const { mesh } of TOK.parts) mesh.instanceMatrix.needsUpdate = true;
  placeTurnRing();
  draw();
  camKick();
}

function tokenNeedsTick() {
  if (!canRender()) return false;
  if (TOK.move.size) return true;
  if (!TOK_ACTORS.size || !TOK.seats.length) return false;
  return true;
}

function tokenKick() {
  if (!tokenNeedsTick()) return;
  if (TOK.move.size) {
    if (TOK.watch) clearTimeout(TOK.watch);
    let remain = 0;
    TOK.move.forEach((m) => { remain = Math.max(remain, m.t0 + m.dur - TOK.clock); });
    TOK.watch = setTimeout(() => { TOK.watch = 0; tokenFinish(); }, remain + 320);
  }
  if (TOK.raf) return;
  if (typeof requestAnimationFrame !== 'function') return;
  TOK.last = 0;
  TOK.raf = requestAnimationFrame(tokenLoop);
}

// 宿主切回 2D 和标签页切后台独立控制，任一隐藏都不能唤醒渲染。
function setVisible(on) {
  hostVisible = on;
  TOK.last = 0;
  if (!canRender()) {
    if (TOK.raf) { cancelAnimationFrame(TOK.raf); TOK.raf = 0; }
    if (CAM.raf) { cancelAnimationFrame(CAM.raf); CAM.raf = 0; }
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    tokenFinish();
    return;
  }
  if (resumeQuality) { resumeQuality(); resumeQuality = null; }
  tokenKick();
  camKick();
  requestRender();
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => setVisible(hostVisible));
}

function trackFacing(pos, desc) {
  const N = tiles.length;
  const a = tileAnchorPt(pos);
  const b = tileAnchorPt((pos + 1) % N);
  const dx = b.x - a.x, dz = b.z - a.z;
  const offset = (desc && desc.facingOffset) || 0;
  return Math.hypot(dx, dz) > 1e-4 ? Math.atan2(dx, dz) + offset : offset;
}

function computeSegYaws(pts, initYaw, offset) {
  const out = [];
  let cur = initYaw;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x, dz = pts[i].z - pts[i - 1].z;
    if (Math.hypot(dx, dz) > 1e-4) cur = Math.atan2(dx, dz) + offset;
    out.push(cur);
  }
  return out;
}

function createMoveMotion(pathGeo, idx, startYaw, toPos, step, t0, offset, isRigged) {
  const segYaws = computeSegYaws(pathGeo.pts, startYaw, offset);
  const endYaw = segYaws.length ? segYaws[segYaws.length - 1] : startYaw;
  const hopDur = pathGeo.seg.length * step;
  const rigged = isRigged != null ? !!isRigged : (TOK.mode === 'rigged');
  const landMs = rigged ? 0 : TOK.cfg.landMs;
  const lastPt = pathGeo.pts[pathGeo.pts.length - 1];
  return {
    ...pathGeo,
    segYaws, startYaw, curYaw: startYaw, endYaw,
    end: { x: lastPt.x, y: lastPt.y, z: lastPt.z, yaw: endYaw, lift: 0, sx: 1, sy: 1, sz: 1 },
    idx, to: toPos, mode: 'hop',
    step, hopDur, landMs, rigged,
    t0, dur: hopDur + landMs
  };
}

/* ---------- 5.4c 服务端 fx 流驱动（v2.9） ---------- */
function applyFx(p) {
  if (!canRender() || !p || !p.type) return;
  if (p.type === 'dice') {
    const v = Array.isArray(p.values) ? p.values : [];
    if (v.length < 2) return;
    if (p.playerId && p.playerId === CAM.me) camFocusAfterDice(p.playerId);
    lastDiceKey = (v[0] | 0) + ',' + (v[1] | 0);
    rollDice3D(v[0], v[1]);
    return;
  }
  if (p.type === 'extraRoll') {
    if (p.playerId && p.playerId === CAM.me) camExtraRoll(p.playerId);
    return;
  }
  if (p.type === 'money') {
    const amt = Number(p.amount) || 0;
    if (amt > 0 && p.playerId) {
      TOK_LAUGH_FX_AT.set(p.playerId, TOK.clock);
      triggerActorLaugh(p.playerId);
    }
    return;
  }
  if (p.type !== 'move') return;
  const pid = p.playerId;
  let k = -1;
  for (let i = 0; i < TOK.seats.length; i++) if (TOK.seats[i] && TOK.seats[i].pid === pid) { k = i; break; }
  if (k < 0) return;
  const path = Array.isArray(p.path) ? p.path.filter((n) => n != null) : [];
  const prev = TOK.move.get(pid);
  const cur = prev ? Object.assign({}, prev.end) : (TOK.cur.get(pid) || TOK.seats[k]);
  const seat = TOK.seats[k];
  const desc = (seat && seat.desc) || M.Models.get('token');
  const offset = (desc && desc.facingOffset) || 0;

  if (p.teleport || !path.length) {                  // 传送（入狱 / 回起点）：直接落位并切回 idle
    const toPos = path.length ? path[path.length - 1] : null;
    const baseAt = toPos != null ? tileAnchorPt(toPos) : { x: TOK.seats[k].x, y: TOK.seats[k].y, z: TOK.seats[k].z };
    const yaw = toPos != null ? trackFacing(toPos, desc) : (TOK.yaw.get(pid) ?? 0);
    const at = Object.assign({}, baseAt, { yaw, lift: 0, sx: 1, sy: 1, sz: 1 });
    TOK.move.delete(pid);
    setCurPose(pid, at);
    TOK.yaw.set(pid, yaw);
    writeSeat(k, at);
    const actor = TOK_ACTORS.get(pid);
    if (actor && actor.forcedAnim !== 'run') transitionActor(actor, 'idle', 0.16, 1.0);
    if (toPos != null) TOK.prevPos.set(pid, toPos);
    if (TOK.parts.length) for (const { mesh } of TOK.parts) mesh.instanceMatrix.needsUpdate = true;
    placeTurnRing();
    requestRender();
    if (pid === CAM.me) camFocus(pid);
    camKick();
    tokenKick();
    return;
  }

  const n = path.length;
  const serverStep = (p.stepMs > 0) ? Number(p.stepMs) : SERVER_HOP_MS;
  const step = Math.max(serverStep, Math.min(TOK.cfg.hopStep, (n * serverStep + 180) / n));
  const pts = [{ x: cur.x, y: cur.y, z: cur.z }];
  for (const idx of path) pts.push(tileAnchorPt(idx));
  const geo = withSegs(pts);
  const to = path[n - 1];
  const startYaw = TOK.yaw.get(pid) != null ? TOK.yaw.get(pid) : (cur.yaw != null ? cur.yaw : trackFacing(to, desc));
  const t0 = Math.max(
    prev ? Math.max(TOK.clock, prev.t0 + prev.dur) : TOK.clock,
    camMoveCue(pid)
  );
  TOK.move.set(pid, createMoveMotion(geo, k, startYaw, to, step, t0, offset, !!(seat && seat.rigged)));
  TOK.prevPos.set(pid, to);
  writeSeat(k, Object.assign({}, cur, { yaw: startYaw, lift: 0, sx: 1, sy: 1, sz: 1 }));
  if (TOK.parts.length) for (const { mesh } of TOK.parts) mesh.instanceMatrix.needsUpdate = true;
  tokenKick();
}

function disposeActor(actor) {
  if (!actor) return;
  if (actor.mixer) {
    actor.mixer.stopAllAction();
    actor.mixer.uncacheRoot(actor.model);
  }
  if (actor.model) {
    actor.model.traverse((obj) => {
      if (obj.isSkinnedMesh && obj.skeleton) obj.skeleton.dispose();
    });
  }
  if (actor.root && actor.root.parent) actor.root.parent.remove(actor.root);
}

function disposeAllActors() {
  TOK_ACTORS.forEach((a) => disposeActor(a));
  TOK_ACTORS.clear();
}

function ensureActor(pid, entry, desc, seatIdx = 0) {
  const scale = Number(desc.scale) || 1.05;
  const bootY = BOOT_GROUND_Y - (entry.minY || 0) * scale;
  const idleDur = (entry.idleClip && entry.idleClip.duration > 0) ? entry.idleClip.duration : 2.0;
  const phaseOffset = ((Math.max(0, seatIdx | 0) * 0.43) % idleDur);
  let actor = TOK_ACTORS.get(pid);
  if (actor && actor.url === entry.url) {
    if (actor.scale !== scale) {
      actor.scale = scale;
      actor.model.scale.setScalar(scale);
      actor.model.position.y = bootY;
    }
    actor.phaseOffset = phaseOffset;
    return actor;
  }
  if (actor) disposeActor(actor);

  const model = SkeletonUtils.clone(entry.template);
  model.traverse((obj) => {
    if (obj.isMesh || obj.isSkinnedMesh) {
      obj.castShadow = false;
      obj.frustumCulled = false;
    }
  });
  model.scale.setScalar(scale);
  model.position.set(0, bootY, 0);

  const root = new T.Group();
  root.name = 'TOK_' + pid;
  root.add(model);
  tokActorsGroup.add(root);

  const mixer = new T.AnimationMixer(model);
  const idleAction = entry.idleClip ? mixer.clipAction(entry.idleClip) : null;
  const runAction = entry.runClip ? mixer.clipAction(entry.runClip) : null;
  const laughAction = entry.laughClip ? mixer.clipAction(entry.laughClip) : null;
  if (laughAction) {
    laughAction.setLoop(T.LoopOnce, 1);
    laughAction.clampWhenFinished = false;
  }
  if (idleAction) {
    idleAction.reset().setLoop(T.LoopRepeat, Infinity).setEffectiveTimeScale(1).setEffectiveWeight(1).play();
    idleAction.time = phaseOffset;
    mixer.update(0.001);               // 立即采样错相首帧 idle 姿态，绝不显示 A-pose
  } else {
    mixer.update(0);                   // 无独立 idle 片段时（如静态角色）采样第 0 帧洁净站立姿态
  }
  actor = {
    pid, url: entry.url, role: desc.key || 'token', label: desc.label || '',
    stride: Number(desc.stride) || 0,
    root, model, mixer, idleAction, runAction, laughAction,
    state: 'idle', fadeUntil: 0, forcedAnim: null, laughLoop: false, scale,
    runDur: entry.runClip ? entry.runClip.duration : 0.6,
    idleDur, laughDur: entry.laughClip ? entry.laughClip.duration : 0,
    phaseOffset, breathPhase: phaseOffset,
    laughCooldownUntil: 0, pendingLaugh: false
  };
  TOK_ACTORS.set(pid, actor);
  return actor;
}

function clearTokenPoolLayers() {
  for (const l of TOK_POOL.layers) {
    scene.remove(l.mesh);
    l.mesh.dispose();
  }
  TOK_POOL.layers.length = 0;
  for (const g of TOK_POOL.ownedGeos) g.dispose();
  for (const m of TOK_POOL.ownedMats) m.dispose();
  TOK_POOL.ownedGeos.length = 0;
  TOK_POOL.ownedMats.length = 0;
}

function buildTokenPool(desc, cap, entry) {
  clearTokenPoolLayers();

  const layers = [];
  const addInst = (geo, mat, localMatrix, colorMode, fixedColor, ownsGeo, ownsMat) => {
    if (ownsGeo) TOK_POOL.ownedGeos.push(geo);
    if (ownsMat) TOK_POOL.ownedMats.push(mat);
    const mesh = new T.InstancedMesh(geo, mat, cap);
    mesh.castShadow = false;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    if (colorMode !== 'none') {
      for (let i = 0; i < cap; i++) mesh.setColorAt(i, col.set('#ffffff'));
      mesh.instanceColor.needsUpdate = true;
    }
    scene.add(mesh);
    layers.push({ mesh, localMatrix, colorMode, fixedColor });
  };

  if (entry && entry.status === 'ready' && !entry.hasSkin && entry.meshes.length) {
    const scale = Number(desc.scale) || 1;
    const liftMat = new T.Matrix4().makeTranslation(0, BOOT_GROUND_Y - (entry.minY || 0) * scale, 0);
    const scaleMat = new T.Matrix4().makeScale(scale, scale, scale);
    const baseLocal = new T.Matrix4().multiplyMatrices(liftMat, scaleMat);
    for (const gm of entry.meshes) {
      const localM = new T.Matrix4().multiplyMatrices(baseLocal, gm.localMatrix);
      addInst(gm.geometry, gm.material, localM, 'none', null, false, false);
    }
    TOK_POOL.mode = 'glb';
  } else {
    const parts = M.Models.partsOf(desc);
    for (const part of parts) {
      const geo = partGeo(part);
      const mat = new T.MeshStandardMaterial({ color: 0xffffff, roughness: .42, metalness: .12 });
      const localM = new T.Matrix4().makeTranslation(part.pos[0], part.pos[1], part.pos[2]);
      addInst(geo, mat, localM, part.color === 'self' ? 'self' : 'fixed', part.color || '#ffffff', true, true);
    }
    TOK_POOL.mode = 'placeholder';
  }
  TOK_POOL.cap = cap;
  TOK_POOL.layers = layers;
}

function ensureBlobPool(cap) {
  if (TOK_POOL.blobMesh && TOK_POOL.blobCap >= cap) return TOK_POOL.blobMesh;
  if (TOK_POOL.blobMesh) {
    scene.remove(TOK_POOL.blobMesh);
    TOK_POOL.blobMesh.dispose();
  }
  const blob = new T.InstancedMesh(BLOB_GEO, BLOB_MAT, cap);
  blob.instanceMatrix.setUsage(T.DynamicDrawUsage);
  blob.frustumCulled = false;
  blob.renderOrder = 2;
  scene.add(blob);
  TOK_POOL.blobMesh = blob;
  TOK_POOL.blobCap = cap;
  return blob;
}

function ensureAuraPool(cap) {
  if (TOK_POOL.auraMesh && TOK_POOL.auraCap >= cap) return TOK_POOL.auraMesh;
  if (TOK_POOL.auraMesh) {
    scene.remove(TOK_POOL.auraMesh);
    TOK_POOL.auraMesh.dispose();
  }
  const aura = new T.InstancedMesh(AURA_GEO, AURA_MAT, cap);
  aura.instanceMatrix.setUsage(T.DynamicDrawUsage);
  aura.frustumCulled = false;
  aura.renderOrder = 3;
  for (let i = 0; i < cap; i++) aura.setColorAt(i, col.set('#ffffff'));
  if (aura.instanceColor) aura.instanceColor.needsUpdate = true;
  scene.add(aura);
  TOK_POOL.auraMesh = aura;
  TOK_POOL.auraCap = cap;
  return aura;
}

function resolveRoleDescriptor(roleKey, baseDesc) {
  let d = null;
  try { d = M.Models.get(roleKey); } catch (e) { d = null; }
  if (!d) return baseDesc;
  const scaleMul = baseDesc && baseDesc.scale ? (Number(baseDesc.scale) / 1.05) : 1;
  if (Math.abs(scaleMul - 1) > 1e-4) {
    return Object.assign({}, d, { scale: (Number(d.scale) || 1.05) * scaleMul });
  }
  return d;
}

function buildTokens() {
  const baseDesc = M.Models.get('token');
  TOK.activeSrc = baseDesc.src || '';
  TOK_ACTIVE_SRCS.clear();

  TOK.seats.length = 0;
  /* 出局 / 离场的棋子不下场（与 2D 的 display:none 一致）。 */
  const allPlayers = ST.players || [];
  const allAliveIds = new Set(allPlayers.map(p => p.id));
  for (const pid of [...TOK_ROLES.keys()]) {
    if (!allAliveIds.has(pid)) TOK_ROLES.delete(pid);
  }
  for (const pid of [...TOK_PREV_MONEY.keys()]) {
    if (!allAliveIds.has(pid)) {
      TOK_PREV_MONEY.delete(pid);
      TOK_LAUGH_FX_AT.delete(pid);
    }
  }
  allPlayers.forEach((p, idx) => {
    if (!TOK_ROLES.has(p.id)) {
      TOK_ROLES.set(p.id, TOKEN_ROSTER[idx % TOKEN_ROSTER.length]);
    }
  });

  const roster = allPlayers.filter(p => p.pos != null && !p.out);
  const alive = new Set(roster.map(p => p.id));
  for (const k of [...TOK.cur.keys()]) if (!alive.has(k)) TOK.cur.delete(k);
  for (const k of [...TOK.move.keys()]) if (!alive.has(k)) TOK.move.delete(k);
  for (const k of [...TOK.prevPos.keys()]) if (!alive.has(k)) TOK.prevPos.delete(k);
  for (const k of [...TOK.yaw.keys()]) if (!alive.has(k)) TOK.yaw.delete(k);
  for (const pid of [...TOK_ACTORS.keys()]) {
    if (!alive.has(pid)) { disposeActor(TOK_ACTORS.get(pid)); TOK_ACTORS.delete(pid); }
  }

  if (!roster.length) {
    TOK.move.clear(); TOK.cur.clear(); TOK.prevPos.clear(); TOK.yaw.clear();
    disposeAllActors();
    for (const l of TOK_POOL.layers) { l.mesh.count = 0; l.mesh.visible = false; }
    if (TOK_POOL.blobMesh) { TOK_POOL.blobMesh.count = 0; TOK_POOL.blobMesh.visible = false; }
    if (TOK_POOL.auraMesh) { TOK_POOL.auraMesh.count = 0; TOK_POOL.auraMesh.visible = false; }
    return;
  }

  const step = (baseDesc.size[0] || 0.2) * SC.berth.stepFactor;
  const byPos = new Map();
  for (const p of roster) {
    if (!byPos.has(p.pos)) byPos.set(p.pos, []);
    byPos.get(p.pos).push(p);
  }

  /* 落座：同格多子在泊位内铺开。1 排最多 5 枚，再多转 2 排。 */
  const seats = [];
  for (const [pos, list] of byPos) {
    const a = BERTH.on ? berthPoint(pos)
      : Object.assign(trackAnchor(pos), { y: berthY(), nx: 0, nz: 0, on: 'road' });

    if (a.slots) {
      list.forEach((pl, j) => {
        const s = a.slots[Math.min(j, a.slots.length - 1)];
        seats.push({ x: a.x + s.dx, z: a.z + s.dz, y: a.y, pl });
      });
      continue;
    }

    const rows = list.length > SC.berth.rowsAfter ? 2 : 1;
    const cols = Math.ceil(list.length / rows);
    const seatSpec = a.on === 'tile' ? SC.berth.corner : SC.berth.road;
    const capW = seatSpec.capW, rowGap = seatSpec.rowGap;
    const st = cols > 1 ? Math.min(step, capW / (cols - 1)) : step;
    list.forEach((pl, j) => {
      const r = Math.floor(j / cols), c = j % cols;
      const inRow = Math.min(cols, list.length - r * cols);
      const off = (c - (inRow - 1) / 2) * st;
      const dep = (r - (rows - 1) / 2) * rowGap;
      seats.push({ x: a.x + a.tx * off - a.nx * dep, z: a.z + a.tz * off - a.nz * dep, y: a.y, pl });
    });
  }

  const riggedSeats = [];
  const basicSeats = [];
  seats.forEach((s) => {
    const roleKey = TOK_ROLES.get(s.pl.id) || 'token.doujie';
    const rDesc = resolveRoleDescriptor(roleKey, baseDesc);
    if (rDesc.src) TOK_ACTIVE_SRCS.add(rDesc.src);
    const entry = rDesc.src ? ensureGLBLoaded(rDesc.src, rDesc) : null;
    s.roleDesc = rDesc;
    s.glbEntry = entry;
    s.rigged = !!(entry && entry.status === 'ready' && entry.hasSkin && entry.meshes.length);
    if (s.rigged) {
      s.auraIdx = riggedSeats.length;
      s.basicIdx = -1;
      riggedSeats.push(s);
    } else {
      s.auraIdx = -1;
      s.basicIdx = basicSeats.length;
      basicSeats.push(s);
    }
  });

  if (riggedSeats.length > 0) {
    tokActorsGroup.visible = true;
    const seatIndexByPid = new Map();
    allPlayers.forEach((p, idx) => seatIndexByPid.set(p.id, idx));
    const riggedPids = new Set();
    riggedSeats.forEach((s) => {
      riggedPids.add(s.pl.id);
      s.actor = ensureActor(s.pl.id, s.glbEntry, s.roleDesc, seatIndexByPid.get(s.pl.id) || 0);
    });
    for (const pid of [...TOK_ACTORS.keys()]) {
      if (!riggedPids.has(pid)) { disposeActor(TOK_ACTORS.get(pid)); TOK_ACTORS.delete(pid); }
    }

    const auraCfg = baseDesc.aura || {};
    TOK.auraDia = (Number(auraCfg.radius) || 0.21) * 2;
    TOK.auraLift = auraCfg.yLift != null ? Number(auraCfg.yLift) : 0.002;
    AURA_MAT.opacity = auraCfg.opacity != null ? Number(auraCfg.opacity) : 0.68;
    const aura = ensureAuraPool(Math.max(16, riggedSeats.length));
    aura.count = riggedSeats.length;
    aura.visible = riggedSeats.length > 0;
    const auraFixed = auraCfg.color && auraCfg.color !== 'self' ? auraCfg.color : null;
    riggedSeats.forEach((s, k) => {
      aura.setColorAt(k, col.set(auraFixed || s.pl.color || '#ffffff'));
    });
    if (aura.instanceColor) aura.instanceColor.needsUpdate = true;
    TOK.aura = aura;
    TOK.mode = 'rigged';
  } else {
    disposeAllActors();
    tokActorsGroup.visible = false;
    if (TOK_POOL.auraMesh) { TOK_POOL.auraMesh.count = 0; TOK_POOL.auraMesh.visible = false; }
    TOK.aura = null;
  }

  if (basicSeats.length > 0) {
    const firstEntry = basicSeats[0].glbEntry;
    const useStaticGlb = !!(firstEntry && firstEntry.status === 'ready' && !firstEntry.hasSkin && firstEntry.meshes.length);
    const wantMode = useStaticGlb ? 'glb' : 'placeholder';
    const wantSig = wantMode === 'glb'
      ? JSON.stringify({ wantMode, url: firstEntry.url, scale: baseDesc.scale })
      : JSON.stringify({ wantMode, parts: M.Models.partsOf(baseDesc) });
    if (TOK_POOL.sig !== wantSig || TOK_POOL.cap < basicSeats.length) {
      buildTokenPool(baseDesc, Math.max(16, basicSeats.length), useStaticGlb ? firstEntry : null);
      TOK_POOL.sig = wantSig;
    }
    TOK.parts = TOK_POOL.layers;
    for (const layer of TOK.parts) {
      layer.mesh.count = basicSeats.length;
      layer.mesh.visible = true;
      if (layer.colorMode !== 'none') {
        basicSeats.forEach((s, k) => {
          layer.mesh.setColorAt(k, col.set(layer.colorMode === 'self' ? (s.pl.color || '#ffffff') : layer.fixedColor));
        });
        layer.mesh.instanceColor.needsUpdate = true;
      }
    }
    if (!riggedSeats.length) TOK.mode = TOK_POOL.mode;
  } else {
    TOK.parts = [];
    for (const l of TOK_POOL.layers) { l.mesh.count = 0; l.mesh.visible = false; }
  }

  TOK.blobR = (baseDesc.size[0] || 0.32) * (riggedSeats.length ? 1.18 : 1.45);
  const blob = ensureBlobPool(Math.max(16, seats.length));
  blob.count = seats.length;
  blob.visible = seats.length > 0;
  TOK.blob = blob;

  /* ---- 决定每个座位「是直接落位还是走过去」 ---- */
  const seen = new Set();
  seats.forEach((s, k) => {
    const pid = s.pl.id;
    const desc = s.roleDesc || baseDesc;
    const offset = (desc && desc.facingOffset) || 0;
    seen.add(pid);
    const defaultYaw = trackFacing(s.pl.pos, desc);
    const curYaw = TOK.yaw.get(pid) != null ? TOK.yaw.get(pid) : defaultYaw;
    TOK.seats[k] = {
      pid, x: s.x, y: s.y, z: s.z, yaw: curYaw,
      rigged: !!s.rigged, actor: s.actor || null,
      auraIdx: s.auraIdx,
      auraDia: (desc && desc.aura && desc.aura.radius != null) ? Number(desc.aura.radius) * 2 : TOK.auraDia,
      basicIdx: s.basicIdx, desc
    };
    const end = { x: s.x, y: s.y, z: s.z, yaw: curYaw, lift: 0, sx: 1, sy: 1, sz: 1 };
    const prevPos = TOK.prevPos.get(pid);
    const cur = TOK.cur.get(pid);
    const active = TOK.move.get(pid);

    if (active && (active.to === s.pl.pos || prevPos === s.pl.pos)) {
      active.idx = k;
      active.rigged = !!s.rigged;
      if (!s.rigged) active.landMs = TOK.cfg.landMs;
      if (active.to === s.pl.pos) {
        const ayaw = active.endYaw != null ? active.endYaw : curYaw;
        active.end = { x: s.x, y: s.y, z: s.z, yaw: ayaw, lift: 0, sx: 1, sy: 1, sz: 1 };
        if (active.pts.length) active.pts[active.pts.length - 1] = { x: s.x, y: s.y, z: s.z };
      }
      writeSeat(k, TOK.cur.get(pid) || end);
      return;
    }
    if (!cur || !canRender()) {                   // 首次出现：直接落位并面朝行进方向
      TOK.move.delete(pid);
      TOK.yaw.set(pid, defaultYaw);
      end.yaw = defaultYaw;
      TOK.seats[k].yaw = defaultYaw;
      setCurPose(pid, end);
      writeSeat(k, end);
      return;
    }

    const N = tiles.length;
    const delta = prevPos == null ? 0 : ((s.pl.pos - prevPos) % N + N) % N;
    if (delta > 0 && delta <= TOK.cfg.maxStep) {  // 正常走格
      const path = tokenPath(prevPos, s.pl.pos, cur, end);
      const startYaw = TOK.yaw.get(pid) != null ? TOK.yaw.get(pid) : defaultYaw;
      TOK.move.set(pid, createMoveMotion(
        path, k, startYaw, s.pl.pos, TOK.cfg.hopStep,
        Math.max(TOK.clock + TOK.cfg.delay, camMoveCue(pid)), offset, !!s.rigged
      ));
      writeSeat(k, Object.assign({}, cur, { yaw: startYaw, lift: 0, sx: 1, sy: 1, sz: 1 }));
    } else if (delta > 0 || Math.hypot(cur.x - end.x, cur.z - end.z) > 0.02) {
      const dist = Math.hypot(cur.x - end.x, cur.z - end.z);
      const path = { pts: [{ x: cur.x, y: cur.y, z: cur.z }, end], seg: [dist], L: dist };
      if (path.L > 0.02 && delta === 0) {
        TOK.move.set(pid, {
          ...path,
          segYaws: [curYaw], startYaw: curYaw, curYaw, endYaw: curYaw,
          end, idx: k, from: prevPos, to: s.pl.pos,
          mode: 'settle', t0: TOK.clock, dur: TOK.cfg.settle
        });
      } else {
        TOK.move.delete(pid);                     // 真传送：直接落地并更新朝向
        TOK.yaw.set(pid, defaultYaw);
        end.yaw = defaultYaw;
        TOK.seats[k].yaw = defaultYaw;
        setCurPose(pid, end);
        writeSeat(k, end);
      }
    } else {
      TOK.move.delete(pid);
      TOK.yaw.set(pid, curYaw);
      setCurPose(pid, end);
      writeSeat(k, end);
    }
  });

  /* 离场玩家：清掉残留运动，免得回来时从旧位置起步 */
  for (const pid of [...TOK.move.keys()]) if (!seen.has(pid)) TOK.move.delete(pid);
  for (const pid of [...TOK.cur.keys()]) if (!seen.has(pid)) TOK.cur.delete(pid);
  for (const pid of [...TOK.yaw.keys()]) if (!seen.has(pid)) TOK.yaw.delete(pid);
  for (const p of roster) TOK.prevPos.set(p.id, p.pos);

  for (const p of allPlayers) {
    if (p.money == null) continue;
    const prevMoney = TOK_PREV_MONEY.get(p.id);
    TOK_PREV_MONEY.set(p.id, p.money);
    if (prevMoney != null && p.money > prevMoney && !p.out) {
      const fxAt = TOK_LAUGH_FX_AT.get(p.id);
      if (fxAt == null || (TOK.clock - fxAt) > 1500) {
        triggerActorLaugh(p.id);
      }
    }
  }

  TOK_ACTORS.forEach((actor) => {
    if (!TOK.move.has(actor.pid) && actor.state === 'run' && actor.forcedAnim !== 'run') {
      transitionActor(actor, 'idle', 0.20, 1.0);
    }
  });

  if (TOK.parts.length) for (const { mesh } of TOK.parts) mesh.instanceMatrix.needsUpdate = true;
  if (TOK.blob) TOK.blob.instanceMatrix.needsUpdate = true;
  if (TOK.aura) TOK.aura.instanceMatrix.needsUpdate = true;
  tokenKick();
}
rebuildRoads();
buildTokens();

/* ============================================================
   5.9 中央骰盘 + 两枚骰子（造型全部来自契约 dice / diceTray）
   ------------------------------------------------------------
   尺寸 / 间距 / 盘面高度 / 点数墨色 / 翻滚时长都在 model-contract.js，
   这里只负责「按 parts 摆出来 + 掷点动画」—— 换骰子、换骰盘不动本段。
   调试口：__MPB.setModel('dice', { size: [1, 1, 1], gap: 1.5 })
   阴影是静态烘焙（autoUpdate=false），翻滚期间手动置 needsUpdate。
   ============================================================ */
/* 点位布局是「骰子」这类物体的通用形状，不属于可换的造型参数，留在渲染层 */
const DIE_PIPS = {
  1: [[1, 1]], 2: [[0, 0], [2, 2]], 3: [[0, 0], [1, 1], [2, 2]],
  4: [[0, 0], [2, 0], [0, 2], [2, 2]], 5: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]],
  6: [[0, 0], [1, 0], [2, 0], [0, 2], [1, 2], [2, 2]]
};
/* 一张 canvas 出两张纹理：map（点漆 + 近白底色 + 微颗粒）与 bump（点坑高度）。
   真骰子的点是**凹进去灌漆**的，不是印上去的黑圆 —— 所以 map 里点带坑沿暗环、
   坑底有明暗差，bump 里点是低洼，立体感交给光照去出，而不是靠画。
   v2.5 赌场骰：契约 face.red.values 列出的点数（1 / 4）用红漆灌坑，
   坑壁受光侧 / 坑底暗色也要跟着换红，不能用全局的近黑。 */
function dieFaceMaps(v, f) {
  const S = f.px, pips = DIE_PIPS[v] || [];
  const r = S * (f.pipR || 0.076);
  /* 点位布局（v2.6.1）：**以面中心为轴对称** —— 外两点中心距 = spread × 面宽，
     中间一点在正中。旧的 cell 是「网格等分数」，cell≠4 时三档会歪到
     0.29 / 0.59 / 0.88（第三档直接压上圆角带），所以换成对称公式。 */
  const spread = f.spread == null ? 0.5 : f.spread;
  const pipPos = (k) => S * (0.5 + (k - 1) * spread / 2);
  const red = (f.red && (f.red.values || [1, 4]).indexOf(v) >= 0) ? f.red : null;
  const ink = red ? red.ink : f.ink;
  const inkEdge = red ? (red.inkEdge || red.ink) : (f.inkEdge || f.ink);
  const inkDark = red ? (red.inkDark || '#0a0c11') : '#0a0c11';

  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  const grad = g.createLinearGradient(0, 0, S, S);
  grad.addColorStop(0, f.top); grad.addColorStop(1, f.bottom);
  g.fillStyle = grad; g.fillRect(0, 0, S, S);

  /* 微颗粒：固定种子的伪随机点，打散塑料式的死板反光（重建后长一个样） */
  const grain = f.grain || 0;
  if (grain > 0) {
    let seed = 20261115;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    g.fillStyle = 'rgba(78,70,56,' + (grain * 0.6).toFixed(3) + ')';
    for (let i = 0; i < 2600; i++) g.fillRect(rnd() * S, rnd() * S, 1, 1);
  }

  const pitW = r * (1 + (f.pit || 0));
  pips.forEach(([cx, cy]) => {
    const x = pipPos(cx), y = pipPos(cy);

    /* 坑沿：一圈贴着点的窄暗环，让点「陷」下去（v2.5：环宽收到 0.9r~1.2r，环越宽越糊） */
    const ring = g.createRadialGradient(x, y, r * 0.90, x, y, pitW);
    ring.addColorStop(0, 'rgba(0,0,0,0)');
    ring.addColorStop(0.42, 'rgba(14,16,22,0.40)');
    ring.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = ring;
    g.beginPath(); g.arc(x, y, pitW, 0, Math.PI * 2); g.fill();

    /* 点漆：主体实色，只有坑壁受光侧（左上）一小圈提亮 —— 读起来是亮面凹坑
       ⚠ 渐变变量不能叫 ink —— 会遮住外面的点漆颜色字符串（v2.5 并行改动引入的坑） */
    const gInk = g.createRadialGradient(x - r * 0.32, y - r * 0.32, r * 0.06, x, y, r);
    gInk.addColorStop(0, inkEdge);
    gInk.addColorStop(0.18, ink);
    gInk.addColorStop(0.82, ink);
    gInk.addColorStop(1, inkDark);
    g.fillStyle = gInk;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  });

  const map = new T.CanvasTexture(cv);
  map.colorSpace = T.SRGBColorSpace;      // 与现有图集同口径，避免过曝
  map.anisotropy = 8;

  /* bump：白 = 高（骰面），黑 = 低（点坑）。坑壁要陡（0~0.8 都压在深黑、
     最后 20% 才爬回白），缓过渡会把「坑」糊成「浅盘」 */
  let bump = null;
  if (f.bump) {
    const bv = document.createElement('canvas');
    bv.width = bv.height = S;
    const bg = bv.getContext('2d');
    bg.fillStyle = '#ffffff'; bg.fillRect(0, 0, S, S);
    pips.forEach(([cx, cy]) => {
      const x = pipPos(cx), y = pipPos(cy);
      const rg = bg.createRadialGradient(x, y, 0, x, y, r * 1.02);
      rg.addColorStop(0, '#000000');
      rg.addColorStop(0.8, '#080808');
      rg.addColorStop(1, '#ffffff');
      bg.fillStyle = rg;
      bg.beginPath(); bg.arc(x, y, r * 1.02, 0, Math.PI * 2); bg.fill();
    });
    bump = new T.CanvasTexture(bv);
    bump.colorSpace = T.NoColorSpace || '';   // 高度图不能走 sRGB
    bump.anisotropy = 8;
  }

  /* roughnessMap 因子图：骰面抛光（低）、点漆哑光（高）—— 高光避开点数，正是真骰子 */
  let rough = null;
  if (f.rough) {
    const rv = document.createElement('canvas');
    rv.width = rv.height = S;
    const rgc = rv.getContext('2d');
    const g8 = (t) => Math.round(Math.max(0, Math.min(1, t)) * 255);
    rgc.fillStyle = 'rgb(' + g8(f.rough.face) + ',' + g8(f.rough.face) + ',' + g8(f.rough.face) + ')';
    rgc.fillRect(0, 0, S, S);
    pips.forEach(([cx, cy]) => {
      const x = pipPos(cx), y = pipPos(cy);
      const pf = f.rough.pip, ff = f.rough.face;
      const rg = rgc.createRadialGradient(x, y, 0, x, y, r * 1.05);
      rg.addColorStop(0, 'rgb(' + g8(pf) + ',' + g8(pf) + ',' + g8(pf) + ')');
      rg.addColorStop(0.85, 'rgb(' + g8(pf) + ',' + g8(pf) + ',' + g8(pf) + ')');
      rg.addColorStop(1, 'rgb(' + g8(ff) + ',' + g8(ff) + ',' + g8(ff) + ')');
      rgc.fillStyle = rg;
      rgc.beginPath(); rgc.arc(x, y, r * 1.05, 0, Math.PI * 2); rgc.fill();
    });
    rough = new T.CanvasTexture(rv);
    rough.colorSpace = T.NoColorSpace || '';
    rough.anisotropy = 8;
  }
  return { map, bump, rough };
}

/* 程序环境贴图（只挂骰子）：暗室 + 两块顶灯光斑。
   v2.5 教训：中灰带的环境被 clearcoat 全反射会把灰蒙到点数上、糊掉坑沿 ——
   所以整体压暗成「暗室 + 灯」，清漆只在灯位出小亮斑，其余地方保持贴图本色。 */
let _diceEnv = null;
function diceEnvMap() {
  if (_diceEnv) return _diceEnv;
  const w = 128, h = 64, cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#e9eff9');
  grad.addColorStop(0.30, '#2a3244');
  grad.addColorStop(0.70, '#0a0e18');
  grad.addColorStop(1, '#05070c');
  g.fillStyle = grad; g.fillRect(0, 0, w, h);
  [[0.22, 0.18, 70], [0.72, 0.14, 85]].forEach(([px, py, rr]) => {
    const spot = g.createRadialGradient(px * w, py * h, 0, px * w, py * h, rr);
    spot.addColorStop(0, 'rgba(255,250,235,1)');
    spot.addColorStop(0.5, 'rgba(255,250,235,0.55)');
    spot.addColorStop(1, 'rgba(255,250,235,0)');
    g.fillStyle = spot;
    g.beginPath(); g.arc(px * w, py * h, rr, 0, Math.PI * 2); g.fill();
  });
  _diceEnv = new T.CanvasTexture(cv);
  _diceEnv.mapping = T.EquirectangularReflectionMapping;
  _diceEnv.colorSpace = T.SRGBColorSpace;
  return _diceEnv;
}

/* 圆角盒：细分立方体 → 顶点先夹到内核盒、再沿法线推回圆角半径处。
   法线直接取「顶点 - 内核最近点」的方向（球面上的解析法线），
   所以圆角带跨面连续，不会在棱上出现一条折痕。
   r = 0 时退回普通 BoxGeometry（换回硬边骰也只需 register 一个数）。 */
function roundedBoxGeo(w, h, d, r, seg) {
  const rr = Math.max(0, Math.min(r || 0, Math.min(w, h, d) / 2 - 1e-4));
  const s = Math.max(1, Math.round(seg || 8));
  const g = new T.BoxGeometry(w, h, d, s, s, s);
  if (rr <= 1e-5) return g;

  const pos = g.attributes.position, nor = g.attributes.normal;
  const hx = w / 2 - rr, hy = h / 2 - rr, hz = d / 2 - rr;
  const v = new T.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const cx = Math.max(-hx, Math.min(hx, v.x));
    const cy = Math.max(-hy, Math.min(hy, v.y));
    const cz = Math.max(-hz, Math.min(hz, v.z));
    const dx = v.x - cx, dy = v.y - cy, dz = v.z - cz;
    const len = Math.hypot(dx, dy, dz) || 1;      // 平面中心区 len 恒为 rr
    pos.setXYZ(i, cx + (dx / len) * rr, cy + (dy / len) * rr, cz + (dz / len) * rr);
    nor.setXYZ(i, dx / len, dy / len, dz / len);
  }
  pos.needsUpdate = true; nor.needsUpdate = true;
  g.computeBoundingSphere();
  return g;
}

/* 骰子材质：抛光树脂 = 清漆层（clearcoat）+ 骰面/点漆分开的粗糙度 + 程序环境反射 */
function dieMaterial(v, d) {
  const f = d.face, m = d.material || {};
  const maps = dieFaceMaps(v, f);
  const Ctor = T.MeshPhysicalMaterial || T.MeshStandardMaterial;
  const mat = new Ctor({
    color: 0xffffff,
    map: maps.map,
    bumpMap: maps.bump,
    bumpScale: f.bump || 0,
    roughnessMap: maps.rough,
    roughness: m.roughness == null ? (d.roughness == null ? 0.3 : d.roughness) : m.roughness,
    metalness: m.metalness == null ? (d.metalness || 0) : m.metalness,
    envMap: m.env ? diceEnvMap() : null,
    envMapIntensity: m.envIntensity == null ? 1 : m.envIntensity
  });
  if (mat.clearcoat !== undefined && m.clearcoat != null) {
    mat.clearcoat = m.clearcoat;
    mat.clearcoatRoughness = m.clearcoatRoughness == null ? 0.1 : m.clearcoatRoughness;
  }
  return mat;
}
/* BoxGeometry 的材质槽顺序是 +x,-x,+y,-y,+z,-z；相对的两种点数之和为 7 */
const DIE_FACE_ORDER = [3, 4, 1, 6, 2, 5];

const diceGroup = new T.Group();
diceGroup.name = 'Gameplay dice';
scene.add(diceGroup);
const dieObjs = [];
let DICE = null, TRAY = null, diceSig = '';

const plazaFaceY = () => legacyBody.visible ? (TILE_TOP + SC.plaza.yOffset)
  : ((hasSky() ? skyBoard.deck.y : 0.767) - TRAY.yOffset - TRAY.deckY);

let dieAnimId = 0;
let dieShadowTick = 0;
function clearDiceGroup() {
  dieAnimId++;
  dieRolling = false;
  for (const c of [...diceGroup.children]) {
    diceGroup.remove(c);
    if (c.geometry) c.geometry.dispose();
    for (const m of (Array.isArray(c.material) ? c.material : [c.material])) {
      if (!m) continue;
      for (const k of ['map', 'bumpMap', 'roughnessMap', 'normalMap']) {
        if (m[k]) m[k].dispose();
      }
      m.dispose();
    }
  }
}

/* 只回正位置（契约没变时走这里）：每回合 setState 都会调，不能反复烘 6 张点位图 */
function layoutDice() {
  const base = plazaFaceY();
  M.diceLayout().forEach((slot, i) => {
    const d = dieObjs[i];
    if (d) d.position.set(slot.x, base + slot.y, slot.z);
  });
}

function buildDiceSet() {
  DICE = M.Models.get('dice');
  TRAY = M.Models.get('diceTray');
  diceGroup.position.z = hasSky() ? skyBoard.deck.z : 0;
  const sig = JSON.stringify([DICE, TRAY, TILE_TOP, SC.plaza.yOffset, legacyBody.visible]);
  if (sig === diceSig && dieObjs.length) { layoutDice(); return; }

  const keepQ = dieObjs.map((d) => d.quaternion.clone());   // 重建不重置上一掷的朝向
  diceSig = sig;
  clearDiceGroup();
  dieObjs.length = 0;
  const base = plazaFaceY();

  /* ---- 骰盘：M02 自带中央庭院台面，仅程序化底座模式下绘制契约 TRAY 部件 ---- */
  for (const part of (legacyBody.visible ? M.Models.partsOf(TRAY) : [])) {
    const mesh = new T.Mesh(partGeo(part), new T.MeshStandardMaterial({
      color: part.color || '#ffffff',
      roughness: part.roughness == null ? TRAY.roughness : part.roughness,
      metalness: part.metalness == null ? TRAY.metalness : part.metalness
    }));
    mesh.position.set(part.pos[0], base + part.pos[1], part.pos[2]);
    if (part.rot) mesh.rotation.set(part.rot[0], part.rot[1], part.rot[2]);
    mesh.castShadow = !!TRAY.castShadow;
    mesh.receiveShadow = !!TRAY.receiveShadow;
    mesh.userData.part = part.name;
    diceGroup.add(mesh);
  }

  /* ---- 骰子：box 走六面点位图 + 圆角；换成其它形状就退化成单色体（不炸） ---- */
  const s = DICE.size;
  const matP = DICE.material || {};
  const faceMats = (DICE.geo === 'box' && DICE.face)
    ? DIE_FACE_ORDER.map((v) => dieMaterial(v, DICE))
    : null;
  const solidMat = faceMats ? null : new T.MeshStandardMaterial({
    color: '#f2efe6',
    roughness: matP.roughness == null ? (DICE.roughness || 0.3) : matP.roughness,
    metalness: matP.metalness == null ? (DICE.metalness || 0) : matP.metalness
  });

  M.diceLayout().forEach((slot, i) => {
    const geo = DICE.geo === 'box'
      ? roundedBoxGeo(s[0], s[1], s[2], DICE.round, DICE.seg)
      : partGeo({ geo: DICE.geo, size: s, seg: DICE.seg || 24 });
    const m = new T.Mesh(geo, faceMats || solidMat);
    m.position.set(slot.x, base + slot.y, slot.z);
    if (keepQ[i]) m.quaternion.copy(keepQ[i]);
    m.castShadow = !!DICE.castShadow;
    m.receiveShadow = !!DICE.receiveShadow;
    diceGroup.add(m);
    dieObjs.push(m);
  });
}
buildDiceSet();
renderer.shadowMap.needsUpdate = true;

/* 「点 v 朝上」都是单轴旋转，v=1 作基准姿态 */
const AXIS_X = new T.Vector3(1, 0, 0), AXIS_Z = new T.Vector3(0, 0, 1);
function dieQuat(v) {
  const q = new T.Quaternion();
  if (v === 6) q.setFromAxisAngle(AXIS_X, Math.PI);
  else if (v === 2) q.setFromAxisAngle(AXIS_X, -Math.PI / 2);
  else if (v === 5) q.setFromAxisAngle(AXIS_X, Math.PI / 2);
  else if (v === 3) q.setFromAxisAngle(AXIS_Z, Math.PI / 2);
  else if (v === 4) q.setFromAxisAngle(AXIS_Z, -Math.PI / 2);
  return q;
}
function rollDice3D(a, b) {
  if (!dieObjs.length) return;
  const n = dieObjs.length;
  const vals = [a, b].slice(0, n).map((v) => Math.min(6, Math.max(1, v | 0)));
  while (vals.length < n) vals.push(1 + Math.floor(Math.random() * 6));   // count > 2 时补随机点
  const id = ++dieAnimId;                    // 连续掷点时只让最后一轮负责收尾
  dieRolling = true;
  const t0 = performance.now();
  const ms = (DICE && DICE.roll && DICE.roll.ms) || 520;
  const turns = (DICE && DICE.roll && DICE.roll.turns) || 3;
  const from = dieObjs.map((d) => d.quaternion.clone());
  const to = vals.map(dieQuat);
  const spin = dieObjs.map((_, i) => new T.Vector3(0.7 - i * 0.3, 1, 0.4 + i * 0.4).normalize());
  function step() {
    if (id !== dieAnimId) return;
    const k = !canRender() ? 1 : Math.min(1, (performance.now() - t0) / ms);
    const e = 1 - Math.pow(1 - k, 3);        // easeOutCubic：先快后慢，像骰子落定
    dieObjs.forEach((d, i) => {
      const q = from[i].clone().slerp(to[i], e);
      d.quaternion.copy(q).multiply(
        new T.Quaternion().setFromAxisAngle(spin[i], (1 - e) * Math.PI * turns));   // 残余自旋
    });
    /* v2.11.2：翻滚期间每帧烘阴影，与走格同理 —— 骰子每帧翻转，影子若只 30Hz
       更新会在中央广场（内圈）上抖，正是「内圈道路频闪」最明显的一处。 */
    renderer.shadowMap.needsUpdate = true;
    requestRender();
    if (k < 1) requestAnimationFrame(step);
    else {
      dieRolling = false;
      dieObjs.forEach((d, i) => d.quaternion.copy(to[i]));
    }
  }
  requestAnimationFrame(step);
}

/* ============================================================
   6. 自由镜头（球坐标，与 S1 同一套）
   ============================================================ */
const LIM = { d: [4, SKY_REQUESTED ? 98 : 46], el: [0.14, 1.36] };

function presetView() {
  /* v2.7.3：默认视角改为「按舞台自适应铺满」。
     之前是两档固定值（横屏 d13.4/el0.78、竖屏 d22/el0.92），实测占屏只有 38%~74%，
     手机上下、PC 左右都有大片留白。现在按舞台长宽比数值求解 el 和 d：
     - az 固定 0（v2.7.2：与 2D 同向，起点🏁=右下）
     - el 在 [elMin, elMax] 里搜索：宽屏压低视角（棋盘投影变"宽扁"，吃满横向），
       窄屏抬高视角（投影变"方"，少留黑边），取左右/上下留白里最大者最小的解
     - d 用投影公式解析求最小值：棋盘包围盒（底座 ±6.325、高度含地标余量 1.5）
       全部落在 margin 内，ty 迭代居中 —— 约束维填满 margin，另一维自然留白 */
  const { w, h } = stageSize();
  return fitStage(w / h);
}

const FIT = SKY_REQUESTED ? { margin: .97, elMin: 1.012, elMax: 1.046 }
  : { margin: 0.985, elMin: 0.55, elMax: 1.25 };
const FIT_HW = (W + 0.55) / 2;             // 底座半宽 6.325
const FIT_PTS = (() => {                   // 棋盘包围盒 8 角（y 到 1.5 给地标/棋子留余量）
  const p = [];
  for (const x of [-FIT_HW, FIT_HW]) for (const z of [-FIT_HW, FIT_HW]) for (const y of [SKY_REQUESTED ? -.45 : 0, 1.5]) p.push([x, y, z]);
  return p;
})();

/* 给定 el / 舞台长宽比 / 目标高度 ty：求"整盘可见"的最小 d（解析式，见上注释） */
function fitDist(el, aspect, ty) {
  const tanV = Math.tan(cam.fov * Math.PI / 360), tanH = tanV * aspect;
  let d = 4;
  for (const [x, y, z] of FIT_PTS) {
    const base = z * Math.cos(el) + (y - ty) * Math.sin(el);
    d = Math.max(d, base + Math.abs(x) / (FIT.margin * tanH));
    const yc = (y - ty) * Math.cos(el) - z * Math.sin(el);
    d = Math.max(d, base + Math.abs(yc) / (FIT.margin * tanV));
  }
  return d;
}

/* 投影 8 角求 NDC 包围盒（与 d/ty 对应的实测占屏比例） */
function fitBBox(el, aspect, d, ty) {
  const tanV = Math.tan(cam.fov * Math.PI / 360), tanH = tanV * aspect;
  let minx = 9, maxx = -9, miny = 9, maxy = -9;
  for (const [x, y, z] of FIT_PTS) {
    const depth = d - z * Math.cos(el) - (y - ty) * Math.sin(el);
    const nx = x / (depth * tanH), ny = ((y - ty) * Math.cos(el) - z * Math.sin(el)) / (depth * tanV);
    minx = Math.min(minx, nx); maxx = Math.max(maxx, nx);
    miny = Math.min(miny, ny); maxy = Math.max(maxy, ny);
  }
  return { minx, maxx, miny, maxy };
}

function fitStage(aspect) {
  let best = null;
  for (let el = FIT.elMin; el <= FIT.elMax + 1e-9; el += 0.01) {
    let ty = 0.7, d = 20;
    for (let it = 0; it < 4; it++) {          // ty 迭代居中（ndc 偏移换算回世界高度）
      d = fitDist(el, aspect, ty);
      const bb = fitBBox(el, aspect, d, ty);
      ty += (bb.maxy + bb.miny) / 2 * d * Math.tan(cam.fov * Math.PI / 360) / Math.cos(el);
    }
    const bb = fitBBox(el, aspect, d, ty);
    const fillX = (bb.maxx - bb.minx) / 2, fillY = (bb.maxy - bb.miny) / 2;
    /* 留白最大者最小为优；同分偏好更低视角（更有立体感，楼不挡对面） */
    const waste = Math.max(1 - fillX, 1 - fillY) + el * 1e-4;
    if (!best || waste < best.waste) best = { waste, el, d: Math.min(LIM.d[1], Math.max(LIM.d[0], d)), ty };
  }
  return { d: best.d, el: best.el, az: 0, tx: 0, ty: best.ty, tz: 0 };
}
let view = presetView();

function applyCam() {
  if (hasSky() && nameMesh) orientSkyNames();
  const ce = Math.cos(view.el);
  cam.position.set(
    view.tx + Math.sin(view.az) * ce * view.d,
    view.ty + Math.sin(view.el) * view.d,
    view.tz + Math.cos(view.az) * ce * view.d
  );
  cam.lookAt(view.tx, view.ty, view.tz);
  scene.fog.near = view.d * 1.5;
  scene.fog.far  = view.d * 4.0;
}

/* ---------- 自适应画质的状态 ----------
   声明放在 draw 之前：draw 在初始化阶段（resize / stat / 首帧）就会被调用，
   首帧就要读 QUALITY.ratio。 */
const QUALITY = { level: 0, base: Math.min(devicePixelRatio, maxDPR), ratio: Math.min(devicePixelRatio, maxDPR), gap: 0 };

let raf = 0;
/* 本帧已经画过的时间戳。rAF 的每个回调都拿到**同一个** timestamp，
   所以它天然是一个「帧号」—— 用它去重，一帧最多画一次。
   为什么必须要这道闸：页面上同时存在五条独立 rAF 循环（走格 tokenLoop、运镜 camTick、
   光环入场 turnIntro、建筑生长 GROW、按需 requestRender），一帧里被叫 2~3 次是常态，
   而「结束回合」那一刻正好是「收镜 tween + 换手光环」重叠 —— 手机上就是 30fps 对半砍，
   读作「切镜头卡一下」。 */
let drawTs = -1;
let drawCount = 0;
function draw(ts) {
  if (!canRender()) return;
  if (ts != null) {                                // 带时间戳 = 来自 rAF，按帧去重
    if (ts === drawTs) return;
    drawTs = ts;
  }
  /* 走格期间由这里推进镜头（tokenTick 每帧本来就要画），静止运镜由 camTick 驱动，
     两边都推会让阻尼双倍快，所以非走格时这里一步不动 */
  if (TOK.move.size) camStep();
  applyCam();
  renderer.render(scene, cam);
  drawCount++;
  if (window.__FPS_MARK) window.__FPS_MARK();     // ?fps=1 时统计真正画出的帧
}
function requestRender() {
  if (canRender() && !raf) raf = requestAnimationFrame((ts) => { raf = 0; draw(ts); });
}

/* ---------- 交互 ---------- */
const el = canvas;
const HFOV = () => Math.tan(cam.fov * Math.PI / 360);
let drag = null;

/* ---------- 拾取（v2.10）：点地块 → 宿主回调 openTileInfo ----------
   v2.9.1 是「屏幕点反投影到 TILE_TOP 水平面，再查 40 个矩形」。算式干净，但只在
   **近乎垂直俯视**时对得上：点在楼体上的像素沿着视线继续走，落回地面的位置会往后偏
   一个 ≈ 高度 / tan(视线与地面的夹角)。楼高 0.5~1.2、格宽只有 1~1.55，于是：
     · 点四座角景（摩天轮 0.98 / 岗亭 0.86 / 拱门 0.72，且都占格心）→ 落点飘出棋盘 → 完全没反应；
     · 点楼顶 → 落到后面那一格，选中错的地；
     · 视角一压低（el 0.3~0.6），整盘有一半点不准。
   四个拐角是「离画面中心最远（透视下视线最斜）+ 地物最高」的一批，最先坏 —— 用户报的正是它。

   现在改成真几何拾取：每格两个盒子
     · 地面板：整格厚度（Y0~TILE_TOP）的薄板 —— 点空地 / 路面 / 地块侧面，等价于旧行为；
     · 地物柱：楼 / 角景的**真实占地与高度**（和 buildHouses / buildCorners 同一批公式）
       —— 点楼本体、点角景也照样选中脚下这一格。
   全部合成 1 个 InstancedMesh，**不进 scene**：0 drawcall、不参与渲染与阴影，
   只喂给 Raycaster；取最近的命中 = 视觉上最靠前的物体，遮挡关系天然正确。
   ⚠ 地物柱必须按真实占地铺，不能铺满整格：铺满会让楼旁空地「抢」走后面那格的点击。 */
const PICK_CAP = tiles.length * 2 + 12;        // 预留 7 处设施冠层及游乐场入口拾取盒
const PICK_RC = new T.Raycaster();
const PICK_NDC = new T.Vector2();
const pickMesh = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), new T.MeshBasicMaterial(), PICK_CAP);
pickMesh.count = 0;
const pickMap = new Int16Array(PICK_CAP);      // 实例序号 → 地块 index
let pickN = 0;

function pushPickBox(x, z, w, h, d, yBot, tileIdx) {
  if (pickN >= PICK_CAP) return;
  mtx.compose(vp.set(x, yBot + h / 2, z), qt.identity(), vs.set(w, h, d));
  pickMesh.setMatrixAt(pickN, mtx);
  pickMap[pickN++] = tileIdx;
}

/* 该格「立在地块上的东西」的占地柱：中心、宽（沿边）/进深（径向）、高度（相对 TILE_TOP）。 */
function occupiedBox(t) {
  const ck = CORNER_MODEL[t.i];
  if (ck) {
    if (!legacyBody.visible) return null;
    const m = M.Models.get(ck);
    return { x: t.cx, z: t.cz, w: m.size[0], d: m.size[2], h: m.size[1] };
  }
  const st = buildingState(t);
  if (!st.count && !st.crown) return null;                      // 空地：只留地面板
  const desc = visibleBuilding(st);
  const dep = desc ? desc.size[2] : 0.34;
  const horiz = (t.side === 'N' || t.side === 'S');
  const half = (horiz ? t.w : t.d) / 2 - 0.12;                  // 与 buildHouses 同口径
  const spread = st.count <= 1 ? 0 : half * (st.count >= 3 ? 0.85 : 0.55);
  const sh = houseShift(t, dep);
  let h = desc ? desc.size[1] : 0;
  if (st.crown) {
    /* 冠层踩在建筑顶面上，层高 = 建筑高 + L.y + 半层 */
    for (const L of M.crownLayers(st.crown, { base: st.crownBase })) {
      h = Math.max(h, (desc ? (desc.crownHeight ?? desc.size[1]) : 0) + L.y + L.size[1] / 2);
    }
  }
  const rad = desc ? desc.size[2] : dep;
  const along = (desc ? desc.size[0] : dep) + spread * 2;       // 多栋取最外那栋的外沿
  return {
    x: t.cx + sh.dx, z: t.cz + sh.dz,
    w: horiz ? along : rad, d: horiz ? rad : along,
    h: Math.max(h, 0.06)
  };
}

function pushFacilityPick(site) {
  for (const { min, max } of site.art.pickBounds) {
    pushPickBox((min.x + max.x) / 2, (min.z + max.z) / 2,
      max.x - min.x, max.y - min.y, max.z - min.z, min.y, site.index);
  }
  const levels = M.crownLayers(cellOf(site.index).landmark, { base: false });
  if (!levels.length) return;
  const low = Math.min(...levels.map(l => l.y - l.size[1] / 2));
  const high = Math.max(...levels.map(l => l.y + l.size[1] / 2));
  const width = Math.max(...levels.map(l => l.size[0]));
  const depth = Math.max(...levels.map(l => l.size[2]));
  pushPickBox(site.anchor[0], site.anchor[2], width, high - low, depth, site.art.bounds.max.y + low, site.index);
}

function buildPick() {
  pickN = 0;
  for (const t of tiles) {
    pushPickBox(t.cx, t.cz, t.w - 0.02, TH, t.d - 0.02, Y0, t.i);   // 地块本体
    const site = facilities.at(t.i);
    if (site) { pushFacilityPick(site); continue; }
    const b = occupiedBox(t);
    if (b) pushPickBox(b.x, b.z, b.w, b.h, b.d, TILE_TOP - 0.02, t.i);
  }
  pickMesh.count = pickN;
  pickMesh.instanceMatrix.needsUpdate = true;
  pickMesh.boundingSphere = null;         // 实例矩阵变了，射线用的包围球缓存必须作废
  pickMesh.computeBoundingSphere();
  pickMesh.updateMatrixWorld(true);       // 不在 scene 里，没人替它刷世界矩阵
}

function pickTile(clientX, clientY) {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height || !pickMesh.count) return -1;
  PICK_NDC.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  PICK_RC.setFromCamera(PICK_NDC, cam);
  const hits = PICK_RC.intersectObject(pickMesh, false);
  return hits.length ? pickMap[hits[0].instanceId] : -1;    // 由近到远，第一个 = 视觉最前
}

buildPick();

/* 悬停 / 轻点高亮：一个金框（1 个 mesh、1 drawcall）。
   depthTest:false + renderOrder 高 → 楼把格面挡住时框照样看得见，读作「选中了这一格」。 */
const HL_MAT = (() => {
  const S = 128, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  const p = 7, r = 22, L = p, R = S - p, w = R - L;
  g.strokeStyle = '#ffd479';
  g.lineWidth = 9;
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(L + r, p); g.lineTo(R - r, p); g.quadraticCurveTo(R, p, R, p + r);
  g.lineTo(R, R - r); g.quadraticCurveTo(R, R, R - r, R);
  g.lineTo(L + r, R); g.quadraticCurveTo(L, R, L, R - r);
  g.lineTo(L, p + r); g.quadraticCurveTo(L, p, L + r, p);
  g.closePath(); g.stroke();
  g.strokeStyle = 'rgba(255, 212, 121, .28)';   // 内侧再压一圈淡光，浅色格上也立得住
  g.lineWidth = 20;
  g.stroke();
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  return new T.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, opacity: .95 });
})();
const hlMesh = new T.Mesh(new T.PlaneGeometry(1, 1), HL_MAT);
hlMesh.rotation.x = -Math.PI / 2;
hlMesh.renderOrder = 9;
hlMesh.visible = false;
scene.add(hlMesh);
let hlIdx = -1;
let hlTimer = 0;

function highlight(i) {
  if (i === hlIdx) return;
  hlIdx = i;
  if (i < 0) { hlMesh.visible = false; }
  else {
    const t = tiles[i];
    hlMesh.position.set(t.cx, TILE_TOP + 0.02, t.cz);
    hlMesh.scale.set(t.w, t.d, 1);
    hlMesh.visible = true;
  }
  requestRender();
}

/* 宿主（2D 对局页）注入：点中地块时回调 fn(index, tileData)。
   对局页注入的正是 2D 那个 clickTile —— 买地/盖房/抵押/游乐场进桌的全套逻辑一行都不用重写。 */
let onTileClick = null;

function panBy(dx, dy) {
  camManual();                       // 用户自己拖 = 暂停自动镜头（v2.14）
  const k = view.d * 2 * HFOV() / innerHeight;
  const sa = Math.sin(view.az), ca = Math.cos(view.az);
  view.tx += (-ca * dx - sa * dy) * k;
  view.tz += ( sa * dx - ca * dy) * k;
}

/* 「拖动转视角」与「点一下看详情」共用同一条指针：手指/鼠标都会先 pointerdown 再 pointerup，
   所以只能靠位移门槛区分 —— 移动 > 9px 或按住 > 450ms 就算拖动，不弹窗。
   双指捏合会另外把 tap 作废（否则松开时会把刚缩放到的那一格当成点击）。 */
const TAP_SLOP = 9, TAP_MS = 450;
let tap = null;
let pinchAt = 0;

/* 触屏没有「悬停」这个概念：手指不按在屏幕上就不会有 pointermove，所以悬停预览只在
   有鼠标（hover + 精细指针）的设备上开。手机上若也走这条路，会变成「手指滑到哪就
   高亮到哪」—— 双指操作触发 pointercancel 后 drag 被清空，后续 pointermove 会一路
   把经过的格子挨个点亮，看起来像「一下选中了好多地块」。 */
const HOVER_OK = matchMedia('(hover: hover) and (pointer: fine)').matches;

/* 双指问题不是「本元素收到几个 pointerdown」能判断的：第二根手指很可能落在 canvas 外的
   UI 上（底部动作栏、顶栏），el 收不到它，pinch 也就不成立，于是先落的那根手指被当成
   一次正常点击 → 弹出地块详情；被手势打断时 drag 会被清空，后续 pointermove 又走悬停分支，
   手指滑到哪格就点亮哪格，看起来像「一下高亮了好多地块」。
   解法：只在 window 上看「有没有非主指针落下」（不用计数器 —— 漏一次 pointerup 就永久失衡），
   记下时刻，抬起时按时间窗作废。 */
let multiAt = 0;                       // 最近一次出现第二根手指的时刻
let cancelAt = 0;                      // 最近一次被手势打断的时刻（打断后 500ms 内不做悬停）
addEventListener('pointerdown', e => {
  if (!e.isPrimary) { multiAt = performance.now(); tap = null; }   // 多指手势：本次一律不算点击
}, true);

el.addEventListener('pointerdown', e => {
  el.setPointerCapture(e.pointerId);
  drag = { mode: (e.button === 2 || e.ctrlKey) ? 'pan' : 'rot', x: e.clientX, y: e.clientY };
  tap = e.isPrimary ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 } : null;
});
el.addEventListener('pointermove', e => {
  if (!drag) {
    if (!HOVER_OK || !onTileClick) return;                        // 触屏 / 观战页：不做悬停
    if (performance.now() - cancelAt < 500) return;               // 刚被手势打断，别再点亮
    highlight(pickTile(e.clientX, e.clientY));                    // 悬停预览
    return;
  }
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  if (tap) tap.moved += Math.abs(dx) + Math.abs(dy);
  if (drag.mode === 'rot') {
    view.az -= dx * 0.005;
    view.el = Math.min(LIM.el[1], Math.max(LIM.el[0], view.el - dy * 0.005));
  } else panBy(dx, dy);
  requestRender();
});
addEventListener('pointerup', e => {
  const t = tap;
  tap = null; drag = null;
  if (!t || t.id !== e.pointerId || e.button !== 0) return;              // 右键是平移，不算点击
  if (performance.now() - multiAt < 400) return;                        // 刚有多指落下 → 手势，不是点击
  if (t.moved > TAP_SLOP || performance.now() - t.t > TAP_MS) return;   // 这是拖动，不是点击
  if (performance.now() - pinchAt < 350) return;                        // 刚捏合完，别误触
  if (typeof onTileClick !== 'function') return;                        // 观战页没注入 → 保持只读
  const i = pickTile(e.clientX, e.clientY);
  if (i < 0) return;
  /* 触屏上高亮没有「移开就消失」的时机（没有悬停），弹窗一关金框会一直留着，
     所以让它亮 1.5s 自己收掉；桌面靠悬停接管，不用定时器。 */
  if (HOVER_OK) highlight(i);
  else {
    highlight(i);
    clearTimeout(hlTimer);
    hlTimer = setTimeout(() => { if (hlIdx === i) highlight(-1); }, 1500);
  }
  onTileClick(i, tiles[i].data);
});
addEventListener('pointercancel', () => { tap = null; drag = null; cancelAt = performance.now(); });
/* 只有真鼠标才有「移开」这回事；触屏抬手也会触发 pointerleave，那会把刚点亮
   的点击高亮立刻清掉，等于手机上完全看不到反馈。 */
el.addEventListener('pointerleave', () => { if (HOVER_OK && !drag) highlight(-1); });
el.addEventListener('contextmenu', e => e.preventDefault());

el.addEventListener('wheel', e => {
  e.preventDefault();
  camManual();
  view.d = Math.min(LIM.d[1], Math.max(LIM.d[0], view.d * (e.deltaY > 0 ? 1.12 : 0.89)));
  requestRender();
}, { passive: false });

let pinch = null;
inputUp = true;
el.addEventListener('touchstart', e => {
  if (e.touches.length === 2) {
    const [a, b] = e.touches;
    pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
              mx: (a.clientX + b.clientX) / 2, my: (a.clientY + b.clientY) / 2 };
    drag = null;
    tap = null;                 // 双指 = 缩放，不是点地块
  }
}, { passive: true });
el.addEventListener('touchmove', e => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  camManual();
  const [a, b] = e.touches;
  const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  const mx = (a.clientX + b.clientX) / 2, my = (a.clientY + b.clientY) / 2;
  view.d = Math.min(LIM.d[1], Math.max(LIM.d[0], view.d * pinch.d / Math.max(d, 1)));
  panBy(mx - pinch.mx, my - pinch.my);
  pinch = { d, mx, my };
  requestRender();
}, { passive: false });
addEventListener('touchend', () => { pinch = null; pinchAt = performance.now(); });
el.addEventListener('dblclick', e => { e.preventDefault(); resetView(); });
/* 复位按钮是 3D 调试页的 DOM；2D 对局页里没有，缺省跳过 */
{
  const _btnReset = document.getElementById('btnReset');
  if (_btnReset) _btnReset.addEventListener('click', () => resetView());
}

function resetView() {
  view = presetView();
  CAM.backHome = false;
  CAM.holdUntil = 0;
  /* 双击复位 = 「我自己要看」：放弃本回合的自动聚焦，别在 6s 后又把镜头拽回棋子 */
  CAM.focusPid = null;
  CAM.extraRoll = false;
  CAM.tw = null;
  CAM.key = '';
  camManual();
  requestRender();
}

/* ============================================================
   7.2 镜头叙事（v2.18：收镜意图压过残留走格 + 一帧只画一次）

   只服务本地玩家，别人回合镜头一律不动 —— 一局固定三拍：
     1. 轮到自己 → 回默认全景（要投骰，得看见全盘和中央骰盘）
     2. 骰子落定 → 停一拍让人看清点数 → 推到本体棋子、正对所在街道，走格全程跟随
     3. 点「结束回合」→ 回默认全景
   双骰时第 3 拍提前到「走完 + 操作/响应」之后，再回全景等下一次投骰。

   v2.18 修的两条（都是「手机上看着不对」）：
   · 「结束回合时镜头闪回一下，切过去又切回来」——两个来源：
     ① camGoal 里「自己在走格」排在「收镜」前面 —— 点结束回合时棋子还在跳（或 state
        的 settle 还在排队），镜头飞回家一半又被拽回棋子，走完再飞回家。现在 backHome
        是最高优先级，且「跟走格」要求 focusPid 仍指向我（收镜会清掉它），settle 一律不跟。
     ② 窗口 resize（手机地址栏收起 / 横竖屏）里 `view = presetView()` 是硬写 —— 运镜
        飞在半路会被拍回全景一帧、下一帧又被 tween 拉回半空。现在只在空闲时重新取景。
   · 「过渡不够丝滑 / 棋子移动卡顿」——页面上同时跑五条 rAF（走格 / 运镜 / 光环入场 /
     建筑生长 / 按需渲染），同一帧里 draw() 被叫 2~3 次是常态，而结束回合那一刻正好是
     「收镜 tween + 换手光环」重叠 → 帧率对半砍。现在 draw(ts) 按 rAF 时间戳去重，
     一帧只画一次；state 重建也不再往正在跑的帧里插一帧同步渲染，且同一份快照直接跳过。

   v2.17 的三处（保留说明）：
   · 「骰子刚停镜头就飞走」→ 骰子停稳后先读秒 CUE.read=640ms 不动，再起运镜。
   · 「镜头还没到棋子，棋子已经走了」→ 服务端 fx move 挪到 1900ms + 客户端闸门 camMoveCue。
   · 「棋子一动模型就消失」→ InstancedMesh 的包围球不刷新导致整批被视锥剔除，改不剔除。

   v2.16 的三处（保留说明）：
   · 「点结束回合，镜头卡一下才动」——旧版是纯指数阻尼，第一帧只走 8%，前面 100ms
     几乎零位移。现在静止运镜改用**有明确时长的 tween**（easeOutQuad，320~640ms）。
   · 「聚焦不是正对街道」——按棋子所在边取方位角（南 0 / 东 π/2 / 北 π / 西 -π/2）、
     俯角压到 50°、注视点往盘内收 0.7，门牌正对镜头。过拐角时方位角走最短路径、
     用更慢的时间常数（260ms），读起来是缓缓绕到新街口，而不是硬切。

   两种推进方式各干各的活：
     · 静止 → 静止（回全景 / 聚焦 / 收镜）：tween，时长按距离与转角算。
     · 走格跟随：阻尼（位置 90ms、距离俯角 150ms、方位 260ms）。

   三条硬约束（沿用 v2.14）：
   1. 静止不渲染：位姿收敛后立刻停帧；保持窗口用 setTimeout 唤醒，不常驻 rAF。
   2. 走格期间不另起循环：tokenTick 每帧本来就要 draw()，draw 里顺带推进镜头。
   3. 用户一动手（拖 / 缩放 / 双击）就静默 6s —— 别和玩家抢方向盘。

   ⚠ 开发中砍掉的：「点地块把镜头推近」。实测地块详情是模态弹窗 + 背景高斯模糊
     （手机 390×844 时遮掉 85% 高度），推近了根本看不见。要做得先改弹窗形态。
   ============================================================ */
/* 三拍之间的留白（v2.17）。都在「骰子落定」之后按镜头时钟排：
   · read：骰子停稳后镜头先不动，留给人读点数。
   · beat：镜头到位后停一拍，棋子才开始逐格跳（0 就是「镜头还在飞、人已经在走」）。
   与服务端 src/engine.js 的 DICE_MS + DICE_READ_MS 咬合，那边改这里要一起改：
     骰子 0~442ms（520ms 翻滚，easeOutCubic 尾段已静止）
     → 442~1082ms 读秒（read 640）
     → 1082~1722ms 运镜（tween 上限 640）
     → 1722~1900ms 停一拍（beat 178；服务端 1900 才发 fx move）
   read 只决定「什么时候开始飞」；到位时刻按 read + CAM_FLY_MAX 估出来（camFocusAfterDice），
   tween 真建起来后 camTweenTo 会用实际时长改写 CAM.arriveAt。 */
const CUE = { read: 640, beat: 180 };
const CAM_FLY_MAX = 640;                 // camTweenTo 的时长上限，估算到位时刻时用

const CAM = {
  follow: false,        // 宿主开关，默认关；进 3D 时由宿主打开
                        //   · 2D 对局页：🌐 进入 3D 就开（顶栏 🎥 可关）
                        //   · 观战页（v2.22）：进来就开，跟当前行动玩家；顶栏「自由视角」可关
  me: null,             // 本地玩家 id（宿主 setMe 注入）；null = 不知道是谁，全程不动镜头
  focusPid: null,       // 正在聚焦的玩家：投骰落定后设成自己，交回合清掉
  extraRoll: false,     // 本轮掷出双数、还能再掷一次 → 落格后回默认等下一次投骰
  pausedUntil: 0,       // 手动操作后的静默窗口
  holdPid: null,        // 保持窗口里盯着的玩家（双骰落格后停一拍用）
  holdUntil: 0,
  backHome: false,      // follow 关掉后平滑回一次全景
  base: null,           // presetView 缓存：它要读 canvas 盒子，每帧算会 layout 抖动
  last: 0,
  raf: 0,
  wake: 0,              // 保持窗口到点后的唤醒定时器
  diceTimer: 0,         // 骰子落定后推近的定时器（与 wake 分开，免得被 camTick 的 hold 唤醒清掉）
  arriveAt: 0,          // 预估/实测的「运镜收工」绝对时刻（camNow 时间轴），走格闸门看它
  gen: 0,               // 世代号：换手 / 收镜 / 关跟随都会 ++，用来作废「等骰子」回调
  tw: null,             // 正在跑的运镜：{ t0, dur, from, to, azd }
  key: ''               // 当前目标的身份，变了才重新起运镜
};
camUp = true;           // 闸门可以读 CAM 了（见 camUp 声明处的说明）

/* 相机时钟：正常就是 performance.now()；headless 验收时 camRun 用 camOff 手动快进 */
let camOff = 0;
const camNow = () => performance.now() + camOff;

function camBase() {
  if (!CAM.base) CAM.base = presetView();
  return CAM.base;
}
const camClamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/* wrapPi 已提前到 5.4c 供走格转向与镜头复用 */

function camTokenAt(pid) {
  return TOK.cur.get(pid) || TOK.seats.find((s) => s && s.pid === pid) || null;
}

/* ---------- 聚焦构图 ----------
   棋盘四面各有一条直路，门牌色带贴在最外侧、字朝棋盘外。
   要「正对当前道路、正视地块名称」，方位角必须跟着棋子所在边转：
     南 +z → az 0（相机在南侧看北）· 东 +x → π/2 · 北 -z → π · 西 -x → -π/2
   三个参数各管一件事，别再混：
   · el 0.88（50°）：门牌是平铺的薄卡，俯角越低径向压缩越狠、字越扁；再高压到
     72° 就变成纯俯视，「站在街上」的感觉没了。50° 是字读得清又不失街道感的档。
     不直接沿用全景的 el —— 全景那档在竖屏是 1.25，推近后画面下半屏全是棋盘外
     的桌台（相机离棋盘 2.5 个单位，视锥底边正好扫到脚下）。
   · pull 0.7：注视点从棋子往**盘内**收 0.7。这是竖屏取景的关键 ——
     相机在注视点外侧 cos(el)·d 处，注视点越靠外相机越远，画面底部那圈「盘外
     桌面」就越大。收 0.7 后相机贴在棋盘边沿，底部黑边基本消失，门牌仍留在
     画面下部（径向 5.83 vs 注视点 4.09）。
   · span 3.2：沿边方向想让几格落在画面宽度里（宽屏会被 dMin 抬到 4.4，实际
     看到 7 格；窄屏 3 格）。 */
const CAM_FOCUS = SKY_REQUESTED ? { el: .91, ty: 1.05, pull: .45, span: 3.2, dMin: 10.3, dMax: 21 }
  : { el: 0.88, ty: 1.2, pull: 0.7, span: 3.2, dMin: 4.4, dMax: 7.0 };
const AZ_OF_SIDE = { S: 0, E: Math.PI / 2, N: Math.PI, W: -Math.PI / 2 };
const OUT_OF_SIDE = { S: [0, 1], E: [1, 0], N: [0, -1], W: [-1, 0] };
/* 棋子落在哪条边：比 |x| / |z| 谁大。不用查格 —— 棋子在路环上（半径 4.79），
   拐角处两轴接近相等时切换，正好对应镜头开始转向的时刻。 */
const sideOfPt = (x, z) => (Math.abs(x) > Math.abs(z) ? (x > 0 ? 'E' : 'W') : (z > 0 ? 'S' : 'N'));

function camPoseFocus(pid) {
  const at = camTokenAt(pid);
  if (!at) return null;
  const side = sideOfPt(at.x, at.z);
  const [nx, nz] = OUT_OF_SIDE[side];
  /* 沿边方向（切向）要让 span 格落在画面宽度里：宽度 = 2·d·tanH */
  const tanH = Math.tan(cam.fov * Math.PI / 360) * Math.max(0.35, cam.aspect || 1);
  const d = camClamp(CAM_FOCUS.span / (2 * tanH * 0.86), CAM_FOCUS.dMin, CAM_FOCUS.dMax);
  return {
    tx: at.x - nx * CAM_FOCUS.pull, ty: CAM_FOCUS.ty, tz: at.z - nz * CAM_FOCUS.pull,
    d, el: CAM_FOCUS.el, az: AZ_OF_SIDE[side]
  };
}

/* 当前这一帧该看向哪 —— 返回 { key, pose }；null = 这帧不动（手动静默期 / follow 关着） */
function camGoal(now) {
  if (now < CAM.pausedUntil) return null;      // 玩家刚拖过镜头：谁也别抢方向盘
  /* 收镜意图（backHome）优先级最高，必须先于「走格」判断。
     以前这段排在最下面：点了结束回合，收镜 tween 刚起步，可我这枚棋子还在跳
     （或者 state 那条 settle 还在排队）→ camGoal 又返回 'move'，镜头飞回去盯棋子，
     等走完再飞回家 —— 就是「切过去又切回来」那一下闪回。 */
  if (CAM.backHome) return { key: 'home', pose: camBase() };
  if (!CAM.follow) return null;
  /* 只跟自己的走格，而且只在「镜头确实在盯我」的时候跟：
     · 别人走格一律不跟 —— 否则每换一个人镜头都要被拽一次。
     · 收了镜（camHome 会把 focusPid 清空）就不再跟这半截走格 —— 否则「点了结束回合
       先飞走、走到一半又被自己的棋子拽回去、落格再飞回来」，正是那次闪回的另一半。
     ⚠ 还没起步（TOK.clock < t0，正在等镜头到位）时不算「走格」：这一拍的目标仍是
       聚焦，否则会把正在飞的 tween 降级成阻尼（阻尼起步慢），镜头会被拽住半拍。
     ⚠ 只认 mode === 'hop'（真的逐格走）。state 每次都可能在同格重排时排一条 settle
       （泊位错开 170ms 的微调），跟着它转镜头毫无意义，还会在收镜时制造假闪回。 */
  const mv = CAM.me ? TOK.move.get(CAM.me) : null;
  if (mv && mv.mode === 'hop' && CAM.focusPid === CAM.me && TOK.clock >= mv.t0) {
    return { key: 'move', pose: camPoseFocus(CAM.me) || camBase() };
  }
  if (CAM.holdPid && now < CAM.holdUntil) {
    return { key: 'hold:' + CAM.holdPid, pose: camPoseFocus(CAM.holdPid) || camBase() };
  }
  if (CAM.focusPid) return { key: 'focus:' + CAM.focusPid, pose: camPoseFocus(CAM.focusPid) || camBase() };
  return { key: 'home', pose: camBase() };
}

function camPoseGap(p) {
  if (!p) return 0;
  return Math.max(
    Math.abs(p.tx - view.tx), Math.abs(p.ty - view.ty), Math.abs(p.tz - view.tz),
    Math.abs(p.d - view.d), Math.abs(p.el - view.el),
    Math.abs(wrapPi(p.az - view.az))
  );
}

/* 静止运镜：从当前位姿 tween 到目标。
   时长按「推了多远 + 转了多少」算 —— 同一个街区的小推 ~480ms，绕半圈回全景 ~640ms。
   曲线用 easeOutQuad：起步就有速度（点下去立刻有反应），尾部一阶导为 0（停得稳）。
   ⚠ 时长要和服务端的 fx 节奏咬合：骰子落定后还要读秒 CUE.read，然后才飞；
     飞完（arriveAt）再加 CUE.beat 才允许棋子起步，见 camMoveCue。 */
function camTweenTo(to, now) {
  const azd = wrapPi(to.az - view.az);
  const span = Math.hypot(to.tx - view.tx, to.tz - view.tz)
             + Math.abs(to.d - view.d) * 0.9
             + Math.abs(to.el - view.el) * 6;
  const dur = camClamp(340 + span * 14 + Math.abs(azd) * 90, 320, CAM_FLY_MAX);
  CAM.arriveAt = now + dur;                    // 走格闸门按这个时刻放行，轨迹内不加戏
  CAM.tw = {
    t0: now, dur,
    from: { tx: view.tx, ty: view.ty, tz: view.tz, d: view.d, el: view.el, az: view.az },
    to: { tx: to.tx, ty: to.ty, tz: to.tz, d: to.d, el: to.el, az: to.az },
    azd
  };
}

/* 跟走格：分轴阻尼。方位角单独放慢（260ms）—— 过拐角时是「缓缓绕到新街口」，
   跟位置一样快会甩头。 */
function camDamp(want, dt) {
  /* v2.19：位置时间常数 90 → 62ms。走格是每 206ms 跳一格，90ms 意味着一格只追到六成
     就要换目标 —— 永远是「追一下、停一下」。压到 62ms 能在换格前追到八成五，
     读起来是连续跟拍而不是追着格子打点。距离/俯角与方位角不动（它们负责转场的「缓」）。 */
  const kp = 1 - Math.exp(-dt / 62);
  const kd = 1 - Math.exp(-dt / 150);
  const ka = 1 - Math.exp(-dt / 260);
  let far = 0;
  for (const k of ['tx', 'ty', 'tz']) {
    const dv = want[k] - view[k];
    if (Math.abs(dv) < 1e-4) continue;
    view[k] += dv * kp;
    far = Math.max(far, Math.abs(want[k] - view[k]));
  }
  for (const k of ['d', 'el']) {
    const dv = want[k] - view[k];
    if (Math.abs(dv) < 1e-4) continue;
    view[k] += dv * kd;
    far = Math.max(far, Math.abs(want[k] - view[k]));
  }
  const daz = wrapPi(want.az - view.az);
  if (Math.abs(daz) > 1e-4) {
    const st = daz * ka;
    view.az += st;
    far = Math.max(far, Math.abs(daz - st));
  }
  return far;
}

/* 推进一帧，返回剩余偏差（世界单位，> 0.004 视为还没到位） */
function camAdvance(now, dt) {
  const g = camGoal(now);
  if (!g) { CAM.tw = null; return 0; }        // 静默期：什么都别做
  /* 收镜到站就撤掉这个意图。不能只靠 camTick 的收尾分支清 —— 走格期间 camTick 根本不跑
     （camKick 会直接返回，由 tokenLoop 带），只靠那里清会把 backHome 挂住，
     后面的聚焦 / 跟随全被它压掉。 */
  if (CAM.backHome && g.key === 'home' && camPoseGap(g.pose) <= 0.004) CAM.backHome = false;
  /* 只有「自己在走格」才用阻尼跟随 —— 别人走格时 camGoal 给的是 focus / home，
     那种静止目标要走 tween，否则转场会退化成慢起步的阻尼。 */
  if (g.key === 'move') {
    CAM.tw = null;
    CAM.key = g.key;
    return camDamp(g.pose, dt);
  }
  if (CAM.key !== g.key) {                    // 目标换了：起一段新运镜
    CAM.key = g.key;
    CAM.tw = null;
    if (camPoseGap(g.pose) > 1e-3) camTweenTo(g.pose, now);
    else CAM.tw = null;
  }
  const tw = CAM.tw;
  if (!tw) return 0;
  const t = (now - tw.t0) / tw.dur;
  if (t >= 1) {                               // 到位：贴齐，别留一点点尾巴反复起循环
    Object.assign(view, tw.to);
    view.az = tw.from.az + tw.azd;
    CAM.tw = null;
    return 0;
  }
  const e = 1 - (1 - t) * (1 - t);            // easeOutQuad
  view.tx = tw.from.tx + (tw.to.tx - tw.from.tx) * e;
  view.ty = tw.from.ty + (tw.to.ty - tw.from.ty) * e;
  view.tz = tw.from.tz + (tw.to.tz - tw.from.tz) * e;
  view.d  = tw.from.d  + (tw.to.d  - tw.from.d)  * e;
  view.el = tw.from.el + (tw.to.el - tw.from.el) * e;
  view.az = tw.from.az + tw.azd * e;
  return camPoseGap(tw.to);
}

function camStep(dtForce) {
  if (!(CAM.follow || CAM.backHome)) return 0;
  const now = camNow();
  const dt = dtForce != null ? dtForce : (CAM.last ? Math.min(64, now - CAM.last) : 16);
  CAM.last = now;
  return camAdvance(now, dt);
}

function camTick(ts) {
  CAM.raf = 0;
  if (TOK.move.size) return;                  // 走格期间由 tokenLoop 驱动（tokenTick → draw）
  const now = camNow();
  const dt = CAM.last ? Math.min(64, now - CAM.last) : 16;
  CAM.last = now;
  if (camAdvance(now, dt) > 0.004) {
    draw(ts);
    CAM.raf = requestAnimationFrame(camTick);
    return;
  }
  draw(ts);
  CAM.last = 0;
  /* 保持窗口过了就把锚点清掉，别让 camInfo / 下一轮误读成「还在盯着谁」 */
  if (CAM.holdPid && CAM.holdUntil <= now) { CAM.holdPid = null; CAM.holdUntil = 0; }
  /* 收镜到站：清掉 backHome，否则它会一直压着后面的「聚焦 / 走格」目标
     （camGoal 里 backHome 是最高优先级，不清就等于永久取消自动镜头） */
  if (CAM.backHome && camPoseGap(camBase()) <= 0.004) CAM.backHome = false;
  if (!CAM.follow) CAM.backHome = false;
  /* 位姿到位就停帧；保持窗口结束时再唤醒一次去回全景 */
  if (CAM.holdPid && CAM.holdUntil > now) {
    clearTimeout(CAM.wake);
    CAM.wake = setTimeout(() => { CAM.wake = 0; camKick(); }, Math.max(40, CAM.holdUntil - now));
  }
}

function camKick() {
  if (!canRender() || CAM.raf) return;
  if (TOK.move.size) return;                  // tokenLoop 会带
  if (typeof requestAnimationFrame !== 'function') return;
  /* 第一帧按真实间隔推进：以前一律按 16ms 假设，设备卡一下（首帧 40ms）就会
     「先慢半拍、再一跳」—— 手机上的起步顿挫有一半来自这里。 */
  CAM.last = camNow();
  CAM.raf = requestAnimationFrame(camTick);
}

function camHold(pid, ms) {
  if (!CAM.follow || camNow() < CAM.pausedUntil) return;
  CAM.holdPid = pid;
  CAM.holdUntil = camNow() + ms;
  CAM.backHome = false;                        // 明确的「盯着棋子」意图，撤掉收镜
}

/* ---- 三拍的具体动作 ---- */
/* 第 2 拍：推到本体棋子。等骰子落定再动手，见 camFocusAfterDice */
function camFocus(pid) {
  if (!CAM.follow || !pid) return;
  if (camNow() < CAM.pausedUntil) return;     // 玩家刚手动调过，别抢方向盘
  CAM.focusPid = pid;
  CAM.extraRoll = false;
  CAM.backHome = false;                        // 要盯棋子了，收镜意图作废
  CAM.holdPid = null;
  CAM.holdUntil = 0;
  CAM.key = '';                                // 强制重新起运镜（同一个人也可能刚被收镜过）
  camKick();
}

/* 投骰 → 骰子落定 → 读秒 → 才推近。
   不等的话，骰子翻滚和镜头推近是两股同时进行的运动，画面会「乱」；
   等太早（v2.16 是 456ms，几乎贴着骰子停稳）又变成「还没看清点数镜头就飞走了」。
   现在：翻滚 85% 时长（尾段 easeOutCubic 已经不动了）+ CUE.read 的静止读秒才起运镜。
   gen 用来作废：等待窗口里玩家点了结束回合 / 换手 / 关掉跟随，就别再推了。 */
function camFocusAfterDice(pid) {
  if (!CAM.follow || !pid) return;
  if (camNow() < CAM.pausedUntil) return;
  const gen = ++CAM.gen;
  const ms = Math.round(((DICE && DICE.roll && DICE.roll.ms) || 520) * 0.85) + CUE.read;
  /* 先把「预估到位时刻」写出来：万一服务端的 fx move 先到（DICE_READ_MS 被调小），
     走格闸门也能按这条时间线把起步推到运镜之后，不用等 tween 真建起来 */
  CAM.arriveAt = camNow() + ms + CAM_FLY_MAX;
  if (CAM.diceTimer) { clearTimeout(CAM.diceTimer); CAM.diceTimer = 0; }
  CAM.diceTimer = setTimeout(() => {
    CAM.diceTimer = 0;
    if (gen !== CAM.gen) return;               // 这期间换手 / 收镜了
    camFocus(pid);
  }, ms);
}

/* 走格闸门（v2.17）：返回这颗棋子最早能起步的时刻（TOK.clock 时间轴），0 = 不拦。
   只在「镜头正为我而飞」时生效 —— 别的情况下（别人走格、观战、手动静默）一律不拦，
   否则会把游戏节奏拖成没法玩。
   ⚠ TOK.clock 与 camNow 是两条独立时间轴（前者按 rAF 累加、后者是 performance.now），
     必须换算成剩余时长再落到 TOK 轴上，不能直接比大小。 */
function camMoveCue(pid) {
  if (!camUp) return 0;                        // CAM 还没初始化（首屏建棋子那一趟）
  if (!CAM.follow || !CAM.me || pid !== CAM.me) return 0;
  /* 镜头「正在/即将」为我飞：已经聚焦，或者还在读秒窗口里等定时器 ——
     DICE_READ_MS 一旦被调小，fx move 会早于 camFocus 到达，那时 focusPid 还没置位，
     只看它就会漏拦（棋子抢跑、镜头后到）。 */
  if (CAM.focusPid !== pid && !CAM.diceTimer) return 0;
  const now = camNow();
  if (now < CAM.pausedUntil) return 0;         // 玩家自己拖过镜头，别拦
  const wait = (CAM.arriveAt || 0) + CUE.beat - now;
  return wait > 0 ? TOK.clock + wait : 0;
}

/* 第 1 / 3 拍：回默认全景。keep=true 立刻起运镜 */
function camHome(keep) {
  CAM.gen++;                                   // 作废「等骰子推近」
  CAM.focusPid = null;
  CAM.extraRoll = false;
  CAM.holdPid = null;
  CAM.holdUntil = 0;
  if (!CAM.follow) return;                     // 开关关着就别起帧
  CAM.backHome = true;
  if (keep) camKick();
}

/* 双骰：走完 + 操作/响应后回默认，停一拍给玩家看清落点，再回去投第二次骰 */
function camExtraHome(pid) {
  CAM.focusPid = null;
  CAM.extraRoll = false;
  if (pid) camHold(pid, 900);
  camKick();
}

/* 收到「还能再掷一次」：还在走格就等落格那一步，已经落格（操作完）现在就收镜 */
function camExtraRoll(pid) {
  if (!CAM.follow) return;
  if (CAM.me && pid !== CAM.me) return;
  CAM.extraRoll = true;
  if (!TOK.move.size) camExtraHome(pid);
  else camKick();
}

function camManual() {
  CAM.pausedUntil = camNow() + 6000;
  CAM.holdUntil = 0;
  CAM.tw = null;
  CAM.backHome = false;                        // 玩家接管，别 6s 后又自己飞回全景
  CAM.arriveAt = 0;                            // 玩家接管镜头，走格闸门别再拦
  if (CAM.wake) { clearTimeout(CAM.wake); CAM.wake = 0; }
  if (CAM.diceTimer) { clearTimeout(CAM.diceTimer); CAM.diceTimer = 0; }
}

/* 跟随开关。opts.keepPose（v2.22）：
   默认行为是「关掉时平滑回全景」（宿主切回 2D / 关跟随都该收镜）；
   但玩家点「自由视角」时不该顺手把镜头拽回全景 —— 他要在**当前机位**接着看，
   所以那边传 { keepPose: true }：只停自动运镜，位姿原地不动。 */
function setFollow(on, opts) {
  const v = !!on;
  const keepPose = !!(opts && opts.keepPose);
  if (v === CAM.follow) return;
  CAM.follow = v;
  CAM.key = '';
  if (!v) {
    CAM.gen++;
    CAM.focusPid = null;
    CAM.extraRoll = false;
    CAM.holdPid = null;
    CAM.holdUntil = 0;
    CAM.tw = null;
    CAM.arriveAt = 0;                        // 不跟了就别再拦棋子的起步
    CAM.backHome = !keepPose;                // keepPose：停在原地，把方向盘交给玩家
  } else {
    CAM.backHome = false;
    CAM.pausedUntil = 0;
    /* 打开时不要在棋盘上乱飞：自己回合就直接回全景等投骰，正在聚焦则保留 */
    if (!CAM.focusPid) camHome(true);
  }
  camKick();
}

/* 宿主注入「我是谁」。拿不到就全程不动镜头（观战 / 大厅）。 */
function setMe(id) {
  const v = id || null;
  if (v === CAM.me) return;
  CAM.me = v;
  CAM.key = '';
  if (!v) { CAM.gen++; CAM.focusPid = null; CAM.extraRoll = false; CAM.tw = null; }
  camKick();
}

/* 宿主点「结束回合」时立刻回默认，不等服务端广播绕一圈 */
function camEndTurn() {
  if (!CAM.follow) return;
  camHome(true);
}

/* ============================================================
   8. 尺寸 / 成本 / 启动
   ============================================================ */
const hud = document.getElementById('hud') || null;   // 只有 3D 调试页有 HUD，2D 页里没有
if (hud && SKY_REQUESTED && !new URLSearchParams(location.search).has('hud')) hud.hidden = true;
const OWN_IDX = tiles.filter(t => t.data.g || t.data.k).map(t => t.i);   // 28 个可持有格

function stat() {
  if (!hud) return;                       // 2D 页里没有成本面板，跳过
  let empty = 0, low1 = 0, low2 = 0, mid1 = 0, mid2 = 0, hotel = 0, stations = 0;
  let owned = 0, mortgaged = 0, lmkTiles = 0, lmkLayers = 0;
  for (const t of tiles) {
    const c = cellOf(t.i);
    if (c.owner != null) owned++;
    if (c.mortgaged) mortgaged++;
    if (c.landmark > 0) { lmkTiles++; lmkLayers += c.landmark; }
    const kind = tileKind(t);
    if (kind === 'property') {
      if (c.houses === 0) empty++;
      else if (c.houses === 1) low1++;
      else if (c.houses === 2) low2++;
      else if (c.houses === 3) mid1++;
      else if (c.houses === 4) mid2++;
      else hotel++;
    } else if (kind !== 'other' && c.houses > 0) stations += c.houses;
  }
  const tri = renderer.info.render.triangles;
  const dc  = renderer.info.render.calls;
  hud.innerHTML =
    `<b>40 格 · 真 state 形状（${ST.players.length} 人 · ${owned}/${OWN_IDX.length} 格有主）</b>\n` +
    `道路 四条直路穿边格（拐角中断）· 路面 ${ROAD.width.toFixed(2)}\n` +
    `drawcall ${dc} · 三角形 ${tri.toLocaleString()}\n` +
    `旅馆 ${hotel} · 地标 ${lmkTiles} 格/${lmkLayers} 层 · 抵押 ${mortgaged}\n` +
    `low 1/2 ${low1}/${low2} · mid 1/2 ${mid1}/${mid2} · 空地 ${empty}\n` +
    `扩能/扩容单元 ${stations} 个 · 棋子 ${ST.players.length} 枚（${TOK.mode === 'rigged' ? 'GLB骨骼' : (TOK.mode === 'glb' ? 'GLB' : '占位')}）`;
}

/* canvas 现在只占 #stage（玩家面板 / 操作栏不在里面），尺寸一律按它自己的盒子算 ——
   用 innerWidth/innerHeight 会把棋盘按整个窗口铺，右边多算一栏、下边多算一条，画面偏掉。 */
function stageSize() {
  const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
  return { w: Math.max(1, w | 0), h: Math.max(1, h | 0) };
}

function resize() {
  const { w, h } = stageSize();
  renderer.setSize(w, h, false);
  cam.aspect = w / h;
  if (hasSky()) skyBoard.fitClouds(scene.background, cam.aspect);
  cam.updateProjectionMatrix();
  CAM.base = null;                 // 舞台尺寸变了，全景位姿要重算（镜头叙事缓存）
  draw();
}

/* 窗口尺寸变化（手机地址栏收起 / 横竖屏 / 分屏）：
   以前这里 `view = presetView()` 是**硬写**——运镜飞在半路时会被拍回全景一帧，
   下一帧又被 tween 拉回半空，肉眼就是「闪了一下」。现在只改 aspect 与全景缓存，
   位姿交给正在跑的运镜；只有完全空闲时才按新尺寸重新取景。 */
addEventListener('resize', () => {
  if (!mountEl) return;
  resize();                                  // setSize + aspect + CAM.base = null + 画一帧
  if (CAM.tw || TOK.move.size || CAM.raf) return;   // 有动画在跑：别碰位姿
  const g = camGoal(camNow());
  if (g) { Object.assign(view, g.pose); view.az = g.pose.az; }
  else view = presetView();
  draw();
});

/* ---------- 自适应画质（v2.8.2，v2.21 调档位） ----------
   同页不同机器帧率差很多：独显台式机 60fps，集显 / 4K 大窗口可能 20~30fps。
   本页**没有锁帧**（按需渲染：只有状态变化、拖动、动画时才画帧），掉帧来自像素量
   —— 绘制缓冲 = 舞台 CSS 尺寸 × pixelRatio，像素数是平方级增长。
   首屏后先跑 70 帧真渲染量实际帧间隔（被 vsync 卡住时丢帧会直接体现在间隔上）：
     · 中位 > 34ms（<30fps）→ 降档 2：DPR ≤1.5 + 1024 阴影 + PCF
     · 中位 > 21ms（<48fps）→ 降档 1：DPR ≤2
     · 否则不动
   手动指定：?q=high 保持原样 / ?q=low 直接降到档 2。
   调试口：__MPB.quality() 看当前档位与实测帧间隔。

   档位语义（v2.21 重排）：上限提到 3 之后，降档**不能**再一路掉到 1.0 ——
   那等于把分辨率砍到 1/3，比改动前更糊，用户会立刻看出来。所以：
     档 0 = min(dpr,3)   满配
     档 1 = min(dpr,2)   等于改动前的水平，掉帧时先退到这里
     档 2 = min(dpr,1.5) 保底，仍然保留 1.5 倍像素密度
   即「再差也不比改动前更糊」。 */
function setQuality(level) {
  QUALITY.level = level;
  QUALITY.ratio = level >= 2 ? Math.min(1.5, QUALITY.base)
                : level === 1 ? Math.min(2, QUALITY.base)
                : QUALITY.base;
  renderer.setPixelRatio(QUALITY.ratio);
  if (level >= 2) {
    dir.shadow.mapSize.set(1024, 1024);
    if (dir.shadow.map) { dir.shadow.map.dispose(); dir.shadow.map = null; }
    renderer.shadowMap.type = T.PCFShadowMap;
    scene.traverse((o) => {
      if (!o.material) return;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m.needsUpdate = true; });
    });
  }
  resize();
  renderer.shadowMap.needsUpdate = true;
  draw();
}

let resumeQuality = null;
function autoQuality() {
  if (/[?&]q=high/.test(location.search)) return;
  if (/[?&]q=low/.test(location.search)) { setQuality(2); return; }
  if (typeof requestAnimationFrame !== 'function') return;
  const gaps = []; let last = 0, n = 0;
  const step = () => {
    if (!canRender()) { last = 0; resumeQuality = () => requestAnimationFrame(step); return; }
    n++;
    const now = performance.now();
    if (last) gaps.push(now - last);
    last = now;
    renderer.shadowMap.needsUpdate = true;
    applyCam(); renderer.render(scene, cam);
    if (n < 70) { requestAnimationFrame(step); return; }
    gaps.sort((a, b) => a - b);
    QUALITY.gap = +(gaps[gaps.length >> 1] || 16.7).toFixed(1);
    if (QUALITY.gap > 34) setQuality(2);
    else if (QUALITY.gap > 21) setQuality(1);
  };
  requestAnimationFrame(step);
}

/* ?fps=1：右下角实时帧率徽标。只统计**真正画了的帧** —— 静止时显示 0/静止是正常的，
   因为这个页面按需渲染，没有动画就不画帧（这正是省电的原因，不是卡）。 */
const FPS = { on: /[?&]fps=1/.test(location.search), t: [] };
if (FPS.on) {
  window.__FPS_MARK = () => {
    const now = performance.now();
    FPS.t.push(now);
    while (FPS.t.length && now - FPS.t[0] > 1000) FPS.t.shift();
  };
  const badge = document.createElement('div');
  badge.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:99;padding:4px 8px;border-radius:6px;' +
    'background:rgba(8,12,20,.85);color:#9fe8b0;font:600 12px/1.4 ui-monospace,Menlo,monospace;pointer-events:none';
  document.body.appendChild(badge);
  setInterval(() => {
    const n = FPS.t.length;
    badge.textContent = n < 2
      ? `静止 · DPR ${QUALITY.ratio} · Q${QUALITY.level} · ${QUALITY.gap}ms`
      : `${n} fps · DPR ${QUALITY.ratio} · Q${QUALITY.level} · ${QUALITY.gap}ms`;
  }, 400);
}

/* 首帧：烘阴影 → 渲染 → 报成本（挂载前画布可能是 0×0，只是把场景烘起来） */
renderer.shadowMap.needsUpdate = true;
resize();
stat();

/* 测试口（headless 用，rAF 在无 BeginFrame 时不跑） */
function poke() {
  renderer.shadowMap.needsUpdate = true;
  if (canRender()) { applyCam(); renderer.render(scene, cam); stat(); }
}

function activeMixerCount() {
  if (!TOK_ACTORS.size) return 0;
  if (!canRender()) return 0;
  return TOK_ACTORS.size;
}

function resolveTargetActors(seatOrPid) {
  if (seatOrPid === 'all') return [...TOK_ACTORS.values()];
  if (typeof seatOrPid === 'number' && Number.isFinite(seatOrPid)) {
    const idx = Math.trunc(seatOrPid);
    const pl = (ST.players || [])[idx];
    const pid = (pl && pl.id) || (TOK.seats[idx] && TOK.seats[idx].pid);
    const a = pid ? TOK_ACTORS.get(pid) : null;
    return a ? [a] : [];
  }
  const key = String(seatOrPid || '');
  if (TOK_ACTORS.has(key)) return [TOK_ACTORS.get(key)];
  const seatNum = Number(key);
  if (key !== '' && Number.isFinite(seatNum)) return resolveTargetActors(seatNum);
  return [];
}

function playTokenClip(seatOrPid, clipName, opts = {}) {
  const targets = resolveTargetActors(seatOrPid);
  const raw = clipName == null ? 'idle' : String(clipName).toLowerCase();
  const mode = raw === 'reset' ? null : (['idle', 'run', 'laugh'].includes(raw) ? raw : 'idle');
  const changed = [];
  for (const actor of targets) {
    if (mode === null) {
      actor.forcedAnim = null;
      actor.pendingLaugh = false;
      const next = TOK.move.has(actor.pid) ? 'run' : 'idle';
      transitionActor(actor, next, 0.16, 1.0);
    } else if (mode === 'laugh') {
      if (!actor.laughAction) continue;
      actor.forcedAnim = (opts && (opts.forced || opts.loop || opts.pause)) ? 'laugh' : null;
      actor.pendingLaugh = false;
      actor.laughCooldownUntil = 0;
      transitionActor(actor, 'laugh', 0.06, opts.timeScale != null ? opts.timeScale : 1.0, Object.assign({ restart: true }, opts));
    } else if (mode === 'run') {
      actor.forcedAnim = opts.forced === false ? null : 'run';
      actor.pendingLaugh = false;
      transitionActor(actor, 'run', 0.13, opts.timeScale != null ? opts.timeScale : 1.25, opts);
    } else {
      actor.forcedAnim = opts.forced ? 'idle' : null;
      actor.pendingLaugh = false;
      transitionActor(actor, 'idle', 0.16, 1.0, opts);
    }
    changed.push({
      pid: actor.pid,
      role: actor.role,
      state: actor.state,
      laughTime: +(actor.laughAction ? actor.laughAction.time : 0).toFixed(3)
    });
  }
  tokenKick();
  requestRender();
  return { ok: changed.length > 0, count: changed.length, actors: changed };
}

function setTokenAnim(pidOrAll, mode) {
  if (mode === 'laugh') return playTokenClip(pidOrAll == null ? 'all' : pidOrAll, 'laugh', { forced: true });
  const m = mode === 'run' ? 'run' : (mode === 'idle' ? 'idle' : null);
  const apply = (actor) => {
    if (!actor) return;
    actor.forcedAnim = m;
    actor.pendingLaugh = false;
    if (m === 'run') transitionActor(actor, 'run', 0.13, 1.25);
    else transitionActor(actor, 'idle', 0.18, 1.0);
  };
  if (pidOrAll && pidOrAll !== 'all') apply(TOK_ACTORS.get(pidOrAll));
  else TOK_ACTORS.forEach(apply);
  tokenKick();
  requestRender();
}

function summarizeGlbEntry(src, desc) {
  if (!src) return null;
  const url = resolveAssetUrl(src);
  const entry = GLB_CACHE.get(url);
  return {
    label: (desc && desc.label) || null,
    src,
    url,
    status: entry ? entry.status : 'idle',
    progress: entry ? +entry.progress.toFixed(3) : 0,
    loadMs: entry ? entry.loadMs : 0,
    meshCount: entry ? entry.meshes.length : 0,
    triangles: entry ? entry.triangles : 0,
    hasSkin: !!(entry && entry.hasSkin),
    clips: entry ? entry.clipNames.slice() : [],
    error: entry ? entry.error : null
  };
}

function tokenAssetInfo() {
  const baseDesc = M.Models.get('token') || {};
  const doujieDesc = resolveRoleDescriptor('token.doujie', baseDesc);
  const naiwaDesc = resolveRoleDescriptor('token.naiwa', baseDesc);
  const models = {
    doujie: summarizeGlbEntry(doujieDesc.src, doujieDesc),
    naiwa: summarizeGlbEntry(naiwaDesc.src, naiwaDesc)
  };
  const activeEntries = [...TOK_ACTIVE_SRCS].map(s => GLB_CACHE.get(resolveAssetUrl(s))).filter(Boolean);
  const src = baseDesc.src || '';
  const url = src ? resolveAssetUrl(src) : '';
  const baseEntry = url ? GLB_CACHE.get(url) : null;
  const primaryEntry = activeEntries[0] || baseEntry;
  const status = activeEntries.length
    ? (activeEntries.every(e => e.status === 'ready') ? 'ready'
      : activeEntries.some(e => e.status === 'error') ? 'error' : 'loading')
    : (baseEntry ? baseEntry.status : (src ? 'idle' : 'none'));
  const clips = [...new Set(activeEntries.flatMap(e => e.clipNames || []).concat(baseEntry ? baseEntry.clipNames : []))];
  const actors = [...TOK_ACTORS.values()].map((a) => ({
    pid: a.pid,
    role: a.role,
    label: a.label,
    state: a.state,
    forcedAnim: a.forcedAnim,
    timeScale: +(a.runAction ? a.runAction.getEffectiveTimeScale() : 1).toFixed(2),
    idleTime: +(a.idleAction ? a.idleAction.time : (a.breathPhase || 0)).toFixed(3),
    laughTime: +(a.laughAction ? a.laughAction.time : 0).toFixed(3),
    hasLaugh: !!a.laughAction,
    phaseOffset: +(a.phaseOffset || 0).toFixed(3)
  }));
  return {
    mode: TOK.mode,
    src: src || null,
    url: url || null,
    status,
    progress: primaryEntry ? +primaryEntry.progress.toFixed(3) : 0,
    loadMs: primaryEntry ? primaryEntry.loadMs : 0,
    meshCount: primaryEntry ? primaryEntry.meshes.length : 0,
    trianglesPerToken: primaryEntry ? primaryEntry.triangles : 0,
    hasSkin: activeEntries.some(e => e.hasSkin) || !!(baseEntry && baseEntry.hasSkin),
    clips,
    totalMixers: TOK_ACTORS.size,
    activeMixers: activeMixerCount(),
    idleBreathing: isIdleBreathingActive(),
    idleTargetFps: idleTargetFps(),
    models,
    actors,
    error: (activeEntries.find(e => e.error) || primaryEntry)?.error || null
  };
}

function preloadInfo() {
  const s1 = getStage1Agg();
  let s2Done = 0, s2Fail = 0;
  for (const it of PRELOAD.stage2Map.values()) {
    if (it.done) s2Done++;
    if (it.failed) s2Fail++;
  }
  return {
    phase: PRELOAD.phase,
    overlayVisible: PRELOAD.overlayVisible,
    skipped: PRELOAD.skipped,
    skipRevealed: PRELOAD.skipRevealed,
    skipReason: PRELOAD.skipReason || null,
    stage1Done: PRELOAD.stage1Done,
    stage2Done: PRELOAD.stage2Done,
    pct: s1.pct,
    loadedBytes: s1.loaded,
    totalBytes: s1.total,
    loadedMB: fmtMB(s1.loaded),
    totalMB: fmtMB(s1.total),
    assetBase: getAssetBaseInfo(),
    stage1: { total: s1.count, done: s1.done, failed: s1.failed, retrying: s1.retrying, usedFallback: s1.usedFallback, items: s1.items },
    stage2: { total: PRELOAD.stage2Map.size, done: s2Done, failed: s2Fail },
    manifestCount: ASSET_MANIFEST.all.length,
    cache: getGlbCacheStats()
  };
}

function skyStreetInfo() {
  const active = hasSky();
  return {
    requested: SKY_REQUESTED,
    active,
    fallback: skyFault || null,
    body: legacyBody.visible ? 'procedural' : active ? 'sky' : authoredBody ? 'm02' : 'loading',
    background: active ? (scene.background.isTexture ? 'clouds' : 'blue') : 'night',
    deck: active ? { ...skyBoard.deck } : null,
    instances: active ? { ...skyBoard.counts,
      ...Object.fromEntries(houseMeshes.filter(m => m.name.startsWith('sky.')).map(m => [m.name.slice(4), m.count])) } : {}
  };
}

function assetsInfo() {
  const token = tokenAssetInfo();
  return {
    token,
    boardBody: { status: bodyStatus, hasBoard: !!authoredBody, visible: !!(authoredBody && authoredBody.visible) },
    facilities: facilities.info(),
    districts: districtInfo(),
    sky: { ready: !!skyDome, name: hasSky() ? 'Sky Street' : skyDome.name },
    skyStreet: skyStreetInfo(),
    assetBase: getAssetBaseInfo(),
    preload: preloadInfo(),
    idleBreathing: token.idleBreathing,
    idleTargetFps: token.idleTargetFps
  };
}

function renderStatsInfo() {
  const animStates = {};
  TOK_ACTORS.forEach((a) => { animStates[a.pid] = a.state; });
  const tok = tokenAssetInfo();
  return {
    drawcalls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    quality: Object.assign({}, QUALITY),
    tokenMode: TOK.mode,
    tokenCount: TOK.seats.length,
    clips: tok.clips,
    totalMixers: TOK_ACTORS.size,
    activeMixers: activeMixerCount(),
    idleBreathing: isIdleBreathingActive(),
    idleTargetFps: idleTargetFps(),
    renderFrames: drawCount,
    animStates
  };
}

window.__MPB = {
  scene, renderer, cam, models: M,
  skyStreetInfo,
  view: () => view, resetView, requestRender,
  quality: () => Object.assign({}, QUALITY), setQuality,
  renderNow: () => { applyCam(); renderer.render(scene, cam); stat(); },
  assets: assetsInfo,
  renderStats: renderStatsInfo,
  preloadInfo,
  skipPreload: () => skipPreload('manual'),
  assetManifest: () => Object.assign({ count: ASSET_MANIFEST.all.length }, ASSET_MANIFEST),
  assetBaseInfo: getAssetBaseInfo,
  setAssetBase,
  resolveAssetUrl,
  setTokenAnim,
  playTokenClip,

  /* ---- 走格动画（S3）验收口：headless 没有 rAF，手动推时钟 ----
     __MPB.animTick(30)  推进 30ms、渲染一帧，返回 {running, cur}
     __MPB.animTo(1400)  一直推到走完（最多 600 步），返回步数 */
  tokenState: () => ({
    mode: TOK.mode,
    clock: Math.round(TOK.clock),
    raf: !!TOK.raf,
    moving: [...TOK.move.keys()],
    actors: [...TOK_ACTORS.values()].map(a => ({
      pid: a.pid,
      role: a.role,
      label: a.label,
      state: a.state,
      forcedAnim: a.forcedAnim,
      idleTime: +(a.idleAction ? a.idleAction.time : (a.breathPhase || 0)).toFixed(3),
      laughTime: +(a.laughAction ? a.laughAction.time : 0).toFixed(3),
      hasLaugh: !!a.laughAction,
      phaseOffset: +(a.phaseOffset || 0).toFixed(3)
    })),
    motions: [...TOK.move.entries()].map(([id, m]) => ({
      id, mode: m.mode, to: m.to,
      t0: Math.round(m.t0), dur: Math.round(m.dur),
      wait: Math.round(m.t0 - TOK.clock), left: Math.round(m.t0 + m.dur - TOK.clock)
    })),
    cur: [...TOK.cur.entries()].map(([id, p]) => ({
      id, x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3),
      yaw: +(p.yaw != null ? p.yaw : (TOK.yaw.get(id) || 0)).toFixed(3)
    })),
    seats: TOK.seats.map(s => s && { pid: s.pid, x: +s.x.toFixed(3), z: +s.z.toFixed(3), yaw: +(s.yaw || 0).toFixed(3) })
  }),
  animTick: (ms) => {
    let rem = ms == null ? 16 : Math.max(0, ms);
    let running = false;
    if (rem === 0) {
      running = tokenTick(undefined, 0);
    } else {
      while (rem > 0) {
        const step = Math.min(40, rem);
        TOK.clock += step;
        running = tokenTick(undefined, step);
        rem -= step;
      }
    }
    return {
      running,
      actors: [...TOK_ACTORS.values()].map(a => ({ pid: a.pid, state: a.state })),
      cur: [...TOK.cur.entries()].map(([id, p]) => ({
        id, x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3),
        yaw: +(p.yaw != null ? p.yaw : (TOK.yaw.get(id) || 0)).toFixed(3)
      }))
    };
  },
  animTo: (maxMs) => {
    const cap = maxMs == null ? 4000 : maxMs;
    let t = 0, n = 0;
    while (t < cap && n < 600) {
      TOK.clock += 16; t += 16; n++;
      tokenTick(undefined, 16);
      let fading = false;
      TOK_ACTORS.forEach((a) => { if (TOK.clock < a.fadeUntil) fading = true; });
      if (!TOK.move.size && !fading) break;
    }
    return { steps: n, ms: t };
  },
  /* 走格节奏调参（只影响之后的走格）：
     __MPB.animCfg({ hopStep: 200, hopLift: 0.32, hopAir: 0.7 })
     hopStep 每格毫秒（2D 是 165）/ hopLift 抬升 / hopAir 格内空中占比 */
  animCfg: (patch) => Object.assign(TOK.cfg, patch || {}),
  animCfgNow: () => Object.assign({}, TOK.cfg),

  /* ---- 真 state 接口：唯一的数据入口，形状与服务端快照一致 ---- */
  state: () => JSON.parse(JSON.stringify(ST)),
  setState: (s) => { ST = normalizeState(s); rebuildAll(); },
  /* 单字段补丁：__MPB.setCell(1, {houses:5, landmark:2}) */
  setCell: (i, patch) => { Object.assign(ST.board[i], patch); rebuildAll(); },
  /* 批量：__MPB.setCells({1:{houses:5}, 3:{landmark:3}}) */
  setCells: (map) => {
    for (const k in map) Object.assign(ST.board[+k], map[k]);
    rebuildAll();
  },
  /* 兼容旧调试口 */
  setHouses: (map) => {
    for (const k in map) ST.board[+k].houses = map[k] | 0;
    rebuildAll();
  },
  setLandmark: (map) => {
    for (const k in map) ST.board[+k].landmark = map[k] | 0;
    rebuildAll();
  },
  /* 换棋子验收：__MPB.setPlayers([{id:'x',color:'#e24b4a',pos:0}]) —— 同 pos 自动错开 */
  setPlayers: (list) => { ST.players = normalizeState({ board: ST.board, players: list }).players; rebuildAll(); },

  /* ---- 场景调参（v2.2：参数全在契约里，register 后整盘重排） ----
     __MPB.setRoad({width:.62,color:'#2f3a49'}) / __MPB.setScene({band:{inset:.12}})
     旧口 setRoad({bandInset}) 仍可用，内部映射到 scene.band.inset。 */
  setRoad: (patch) => {
    useEditableLayout();
    const p = { ...(patch || {}) };
    if (p.bandInset != null) {
      M.Models.register('scene', { band: { inset: p.bandInset } });
      delete p.bandInset;
    }
    if (Object.keys(p).length) M.Models.register('track', p);
    relayout();
    return { ...M.Models.get('track'), bandInset: M.Models.get('scene').band.inset };
  },
  road: () => ({ ...ROAD, bandInset: SC.band.inset,
                 inR: +ROAD_IN().toFixed(3), outR: +ROAD_OUT().toFixed(3),
                 bandR: +BAND_C().toFixed(3), front: +FRONT().toFixed(3) }),
  setScene: (patch) => { useEditableLayout(); M.Models.register('scene', patch || {}); relayout(); return { ...M.Models.get('scene') }; },
  /* 注意别叫 scene —— 上面 __MPB.scene 是 Three.js 场景对象，同名会把它覆盖掉 */
  sceneCfg: () => JSON.parse(JSON.stringify(M.Models.get('scene'))),
  trackCfg: () => ({ ...M.Models.get('track') }),
  /* 换模型验收：setModel('crown', {ring:{...}}) 只重建模型；
     setModel('track'|'scene', ...) 是场景参数，必须整盘重排。 */
  setModel: (key, patch) => {
    if (key === 'track' || key === 'scene' || key === 'diceTray' || key.startsWith('corner.')) useEditableLayout();
    M.Models.register(key, patch);
    (key === 'track' || key === 'scene') ? relayout() : rebuildAll();
  },

  /* 路网：__MPB.roadNet() → 四条直路的长度 / 位置 / 拐角缺口，验收用 */
  roadNet: () => ({ straightTiles: ROAD.straightTiles,
                    length: +(ROAD.straightTiles * U).toFixed(3),
                    half: +(ROAD.straightTiles * U / 2).toFixed(3),
                    center: +ROAD_C().toFixed(3),
                    inner: +ROAD_IN().toFixed(3), outer: +ROAD_OUT().toFixed(3),
                    corners: ROAD.corners }),
  /* 调试跑道落点：__MPB.anchors() → 40 个 {i,name,x,z} */
  anchors: () => tiles.map((t) => ({ i: t.i, name: t.data.n, ...trackAnchor(t.i) })),
  /* 布局自查：__MPB.layout() → 每格「路 / 建筑前脸 / 名称卡」三段半径 + 卡片是否落在自家格内
     不变量：nameOnTile 全 true、front < bandR[0]、bandR[1] < 6.05（外沿） */
  layout: () => tiles.map((t) => {
    const b = t.name;
    const horiz = (t.side === 'N' || t.side === 'S');
    const d = Math.abs(horiz ? b.cz : b.cx);
    return {
      i: t.i, name: t.data.n, side: t.side, corner: t.data.t === 'corner',
      nameOnTile: Math.abs(b.cx - t.cx) <= t.w / 2 + 1e-6 && Math.abs(b.cz - t.cz) <= t.d / 2 + 1e-6,
      nameR: +d.toFixed(3),
      bandR: [+(d - BAND_D / 2).toFixed(3), +(d + BAND_D / 2).toFixed(3)],
      roadR: [+ROAD_IN().toFixed(3), +ROAD_OUT().toFixed(3)],
      front: +FRONT().toFixed(3)
    };
  }),
  /* 泊位：__MPB.berths() / __MPB.berthAudit() / __MPB.setBerth(false) 对照旧锚点 */
  berths: () => tiles.map((t) => ({ i: t.i, name: t.data.n, ...berthPoint(t.i) })),
  /* 拐角小景自查：__MPB.corners() → 四座小景的 key / 中心 / 部件数 / 朝向 */
  corners: () => Object.entries(CORNER_MODEL).map(([i, key]) => {
    const t = tiles[+i], ps = M.Models.partsOf(M.Models.get(key));
    return { i: +i, name: t.data.n, key, cx: +t.cx.toFixed(3), cz: +t.cz.toFixed(3),
             parts: ps.length, top: +Math.max(...ps.map(p => p.pos[1] + p.size[1] / 2)).toFixed(3) };
  }),
  setBerth: (on) => { BERTH.on = !!on; buildTokens(); poke(); },
  berthAudit: () => {
    const near = (P) => {
      let min = Infinity, at = null;
      for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
        const d = Math.hypot(P[i].x - P[j].x, P[i].z - P[j].z);
        if (d < min) { min = d; at = [i, j, tiles[i].data.n, tiles[j].data.n]; }
      }
      return { gap: +min.toFixed(3), at };
    };
    const P = tiles.map(t => berthPoint(t.i));
    const Q = tiles.map(t => trackAnchor(t.i));
    /* 泊位离自家格心 vs 离最近邻格心：判「站错门」 */
    const wrong = P.map((p, i) => {
      let best = Infinity, who = -1;
      for (const t of tiles) {
        const d = Math.hypot(p.x - t.cx, p.z - t.cz);
        if (d < best) { best = d; who = t.i; }
      }
      return { i, name: tiles[i].data.n, nearestTile: who, nearestName: tiles[who].data.n, d: +best.toFixed(3) };
    }).filter(r => r.nearestTile !== r.i);
    return { berth: near(P), anchor: near(Q), wrongSide: wrong,
             drawcall: renderer.info.render.calls, on: BERTH.on };
  },
  /* 当前每个有主格子的渲染判定（验收用，不必截图也能对） */
  audit: () => tiles.map((t) => {
    const c = cellOf(t.i);
    const st = buildingState(t);
    return { i: t.i, name: t.data.n, kind: tileKind(t), owner: c.owner,
             houses: c.houses, landmark: c.landmark, mortgaged: c.mortgaged,
             cx: t.cx, cz: t.cz, side: t.side, w: t.w, d: t.d,
             tier: st.tier, count: st.count, crown: st.crown,
             crownUnits: st.crown ? M.crownLayers(st.crown, { base: !facilities.at(t.i) && st.crownBase }).length : 0 };
  })
};

/* ============================================================
   11. 挂载 / 卸载（模块对外接口）
   ============================================================ */
/* mountEl / mountRO / mounted 已提前到 5.4b 供加载进度条读取 */

function skipPreload(reason) {
  PRELOAD.skipped = true;
  if (!PRELOAD.skipReason) PRELOAD.skipReason = reason || 'user';
  hidePreloadUI();
  if (SKY_REQUESTED && bodyStatus === 'loading') showProceduralBody();
  startStage2Preload();
  requestRender();
  return preloadInfo();
}

function checkStage1Complete() {
  if (PRELOAD.phase !== 'stage1') return;
  if (SKY_REQUESTED && bodyStatus === 'loading') return; // 包括场景组装及原版回退
  const agg = getStage1Agg();
  if (!agg.count || agg.done < agg.count) return;
  if (agg.failed > 0 && !SKY_REQUESTED) {
    revealSkipButton('error');
    renderPreloadUI();
    return;
  }
  PRELOAD.stage1Done = true;
  if (PRELOAD.skipTimer) { clearTimeout(PRELOAD.skipTimer); PRELOAD.skipTimer = 0; }
  renderPreloadUI();
  if (!PRELOAD.fadeTimer) {
    PRELOAD.fadeTimer = setTimeout(() => {
      PRELOAD.fadeTimer = 0;
      if (PRELOAD.overlayVisible) {
        if (PRELOAD.ui) PRELOAD.ui.ov.style.opacity = '0';
        setTimeout(() => {
          hidePreloadUI();
          startStage2Preload();
        }, 160);
      } else {
        startStage2Preload();
      }
    }, 120);
  }
}

function enrollStage1Asset(relPath, runner) {
  const key = normalizeAssetRelPath(relPath);
  if (!key || PRELOAD.stage1Map.has(key)) return;
  if (PRELOAD.fadeTimer) { clearTimeout(PRELOAD.fadeTimer); PRELOAD.fadeTimer = 0; }
  const rec = getGlbBufferRecord(key);
  const item = {
    key,
    done: !SKY_REQUESTED && !!(rec && rec.status === 'ready'),
    failed: false,
    retrying: false,
    usedFallback: !!(rec && rec.usedFallback),
    error: null,
    loadedBytes: rec ? rec.loadedBytes : 0,
    totalBytes: rec ? rec.totalBytes : estimateGlbBytes(key)
  };
  PRELOAD.stage1Map.set(key, item);
  const onProgress = (loaded, total, r) => {
    item.loadedBytes = loaded || 0;
    item.totalBytes = Math.max(total || item.totalBytes || 0, item.loadedBytes);
    if (r) {
      item.retrying = !!r.retrying;
      item.usedFallback = !!r.usedFallback;
    }
    renderPreloadUI();
  };
  const task = runner(onProgress);
  task.then(() => {
    const r = getGlbBufferRecord(key);
    item.loadedBytes = r ? r.loadedBytes : item.totalBytes;
    item.totalBytes = r ? Math.max(r.totalBytes, item.loadedBytes) : item.totalBytes;
    item.usedFallback = !!(r && r.usedFallback);
    item.retrying = false;
    item.done = true;
    item.failed = false;
    renderPreloadUI();
    checkStage1Complete();
  }, (err) => {
    item.done = true;
    item.failed = true;
    item.retrying = false;
    item.error = String((err && err.message) || err || 'load error');
    revealSkipButton('error');
    renderPreloadUI();
    checkStage1Complete();
  });
  return task;
}

function collectBuiltStage1Districts() {
  const built = [];
  if (useSky()) return built;
  for (const t of tiles) {
    if (cellOf(t.i).houses <= 0) continue;
    const st = buildingState(t);
    if (!st.key) continue;
    const desc = M.Models.get(st.key);
    if (desc && desc.src) built.push(desc);
  }
  return built;
}

function syncStage1WithState() {
  if (PRELOAD.phase !== 'stage1' || PRELOAD.stage1Done || PRELOAD.skipped) return;
  for (const desc of collectBuiltStage1Districts()) {
    enrollStage1Asset(desc.src, (onProgress) => {
      districtAsset(desc, refreshBoardArt, districtAnisotropy);
      return fetchGlbBuffer(desc.src, { onProgress });
    });
  }
  renderPreloadUI();
}

function startStage1Preload() {
  if (!mountEl) return;
  if (PRELOAD.stage1Done || PRELOAD.skipped) {
    hidePreloadUI();
    if (!PRELOAD.stage2Started) startStage2Preload();
    return;
  }
  PRELOAD.active = true;
  if (PRELOAD.phase === 'stage1') {
    renderPreloadUI();
    return;
  }
  PRELOAD.phase = 'stage1';
  PRELOAD.overlayVisible = true;
  renderPreloadUI();
  if (!PRELOAD.skipTimer) {
    PRELOAD.skipTimer = setTimeout(() => revealSkipButton('timeout'), 5000);
  }

  if (SKY_REQUESTED) {
    // 单个 sky 文件由 loadSkyStreet 登记，避免再拉原版棋盘和 40 栋地段楼。
    ensureBoardBody().catch(() => {}).finally(checkStage1Complete);
  } else enrollStage1Asset(BOARD_BODY_ASSET, (onProgress) => {
    const pBuf = fetchGlbBuffer(BOARD_BODY_ASSET, { onProgress });
    const pBody = ensureBoardBody();
    return Promise.all([pBuf, pBody]).then(() => {
      if (bodyStatus !== 'ready') throw new Error('棋盘底板加载失败');
    });
  });

  const tokKeys = ['token.doujie', 'token.naiwa'];
  for (const tk of tokKeys) {
    const d = M.Models.get(tk);
    if (!d || !d.src) continue;
    enrollStage1Asset(d.src, (onProgress) => {
      const entry = ensureGLBLoaded(d.src, d);
      if (d.src.includes('doujie') && typeof window !== 'undefined' && window.__INLINE_GLB_B64) {
        return entry ? entry.promise : Promise.resolve();
      }
      const pBuf = fetchGlbBuffer(d.src, { onProgress });
      return Promise.all([pBuf, entry ? entry.promise : Promise.resolve()]);
    });
  }

  syncStage1WithState();
  checkStage1Complete();
}

function startStage2Preload() {
  if (PRELOAD.stage2Started) return;
  if (SKY_REQUESTED && bodyStatus === 'loading') return;
  PRELOAD.stage2Started = true;
  if (!PRELOAD.stage2Done) PRELOAD.phase = 'stage2';

  const registerS2 = (key) => {
    const norm = normalizeAssetRelPath(key);
    if (!norm || PRELOAD.stage2Map.has(norm)) return null;
    const rec = getGlbBufferRecord(norm);
    const it = { key: norm, done: !!(rec && rec.status === 'ready'), failed: false };
    PRELOAD.stage2Map.set(norm, it);
    return it;
  };

  for (const f of ASSET_MANIFEST.facilities) registerS2(f);
  for (const d of ASSET_MANIFEST.districts) {
    if (!PRELOAD.stage1Map.has(d)) registerS2(d);
  }
  updateStage2Pill();

  const facProm = loadFacilityModels().then(() => {
    for (const f of ASSET_MANIFEST.facilities) {
      const it = PRELOAD.stage2Map.get(f);
      if (it) { it.done = true; }
    }
    updateStage2Pill();
  }, () => {
    for (const f of ASSET_MANIFEST.facilities) {
      const it = PRELOAD.stage2Map.get(f);
      if (it) { it.done = true; it.failed = true; }
    }
    updateStage2Pill();
  });

  const queue = ASSET_MANIFEST.districts.filter((d) => {
    const it = PRELOAD.stage2Map.get(d);
    return it && !it.done;
  });

  let idx = 0;
  const worker = async () => {
    while (idx < queue.length) {
      const rel = queue[idx++];
      const it = PRELOAD.stage2Map.get(rel);
      try {
        await fetchGlbBuffer(rel, { retries: 1 });
        if (it) { it.done = true; it.failed = false; }
      } catch (_) {
        if (it) { it.done = true; it.failed = true; }
      }
      updateStage2Pill();
    }
  };

  const workers = Array.from({ length: Math.min(4, Math.max(1, queue.length)) }, () => worker());
  Promise.all([facProm, ...workers]).then(() => {
    PRELOAD.stage2Done = true;
    PRELOAD.phase = 'ready';
    updateStage2Pill();
  });
}

function mount(el, visible = true) {
  if (!el) return null;
  setVisible(visible);
  mountEl = el;
  if (canvas.parentNode !== el) el.appendChild(canvas);
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.touchAction = 'none';          // 宿主页可能没有这条（见 canvas 创建处的注释）
  if (!mountRO && typeof ResizeObserver === 'function') {
    mountRO = new ResizeObserver(() => { if (mountEl) resize(); });
    mountRO.observe(el);
  }
  view = presetView();
  resize();
  renderer.shadowMap.needsUpdate = true;
  draw();
  startStage1Preload();
  if (TOK.activeSrc && (!PRELOAD.overlayVisible || PRELOAD.phase !== 'stage1')) {
    updateLoadUI(GLB_CACHE.get(resolveAssetUrl(TOK.activeSrc)));
  }
  if (!mounted) { mounted = true; autoQuality(); }   // 首屏后自测 70 帧，掉帧自动降档
  return canvas;
}

function unmount() {
  setVisible(false);
  if (mountRO) { mountRO.disconnect(); mountRO = null; }
  if (LOAD_UI.hideTimer) { clearTimeout(LOAD_UI.hideTimer); LOAD_UI.hideTimer = 0; }
  if (LOAD_UI.el && LOAD_UI.el.parentNode) LOAD_UI.el.parentNode.removeChild(LOAD_UI.el);
  if (PRELOAD.skipTimer) { clearTimeout(PRELOAD.skipTimer); PRELOAD.skipTimer = 0; }
  if (PRELOAD.fadeTimer) { clearTimeout(PRELOAD.fadeTimer); PRELOAD.fadeTimer = 0; }
  if (PRELOAD.ui && PRELOAD.ui.ov && PRELOAD.ui.ov.parentNode) PRELOAD.ui.ov.parentNode.removeChild(PRELOAD.ui.ov);
  if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  mountEl = null;
}

/* 掷骰重播：state.dice 变了就转一次（key 去重，同一掷不重播）。
   放在引擎里，观战页 / 2D 对局页共用同一套判重。 */
let lastDiceKey = '';
function syncDice(s) {
  const d = Array.isArray(s && s.dice) ? s.dice : null;
  if (!d || (!d[0] && !d[1])) {
    if (s && s.phase === 'lobby') lastDiceKey = '';   // 回大厅才算真的清空
    return;
  }
  const key = (d[0] | 0) + ',' + (d[1] | 0);
  if (key === lastDiceKey) return;
  lastDiceKey = key;
  rollDice3D(d[0], d[1]);
}

/* 上一条喂进来的快照（原样 JSON）。服务端只在「有事发生」时广播，但同一份 state 会被
   重复喂进来：进 3D 的 setState、重连补帧、宿主连发两条 —— 每次都要走整套重建
   （十几组 InstancedMesh 重铺 + 全量烘阴影 + 一帧同步渲染），手机上就是一次明显掉帧。
   快照一模一样时直接返回：场景本来就已经是它了。 */
let lastStateJson = '';

const B3D = {
  mount, unmount, resize, setVisible, syncDice, applyFx,
  skyStreetInfo,
  bodyStatus: () => bodyStatus, retryBody: ensureBoardBody,
  facilitiesInfo: facilities.info, retryFacilities,
  districtInfo,
  assets: assetsInfo,
  renderStats: renderStatsInfo,
  preloadInfo,
  skipPreload: () => skipPreload('manual'),
  assetManifest: () => Object.assign({ count: ASSET_MANIFEST.all.length }, ASSET_MANIFEST),
  assetBaseInfo: getAssetBaseInfo,
  setAssetBase,
  resolveAssetUrl,
  setTokenAnim,
  playTokenClip,
  setState: (s) => {
    let key = '';
    try { key = s ? JSON.stringify(s) : ''; } catch (e) { key = ''; }
    if (key && key === lastStateJson) return;      // 同一份快照：不重建、不重烘、不重画
    if (key) lastStateJson = key;
    ST = normalizeState(s);
    rebuildAll();
    syncStage1WithState();
  },
  state: () => JSON.parse(JSON.stringify(ST)),
  canvas: () => canvas,
  view: () => view,
  resetView,
  setView: (v) => { Object.assign(view, v || {}); resize(); },
  /* ---- 镜头叙事（v2.16）---- */
  setFollow, setMe, camEndTurn,
  /* 调试口：直接读写镜头状态机（headless 验收里断言「哪一帧起帧、tween 到哪」）。
     ⚠ 不能叫 cam —— 对象字面量后面还有 `cam`（three 的相机）会把它覆盖掉。 */
  camState: () => CAM,
  camKick: () => { camKick(); return B3D.camInfo(); },
  camFocus: (pid) => { camFocus(pid || CAM.me); return B3D.camInfo(); },
  camHome: (keep) => { camHome(keep !== false); return B3D.camInfo(); },
  rollDiceAndFocus: (pid, a, b) => { rollDice3D(a, b); camFocusAfterDice(pid); },
  /* 冻住镜头：关掉跟随 / 回位，掐掉待跑的帧 —— 截图和调试时用，
     否则运镜会一直跑到「刚设好的机位」之外，截图就抓不准。 */
  camFreeze: () => {
    CAM.follow = false; CAM.backHome = false; CAM.tw = null;
    CAM.holdUntil = 0; CAM.pausedUntil = 0;
    if (CAM.raf) { cancelAnimationFrame(CAM.raf); CAM.raf = 0; }
    CAM.last = 0;
    return B3D.camInfo();
  },
  camInfo: () => {
    const b = camBase();
    return {
      follow: CAM.follow,
      me: CAM.me, focusPid: CAM.focusPid, extraRoll: CAM.extraRoll,
      pausedLeft: Math.max(0, Math.round(CAM.pausedUntil - camNow())),
      holdPid: CAM.holdPid, holdLeft: Math.max(0, Math.round(CAM.holdUntil - camNow())),
      running: !!CAM.raf,
      key: CAM.key,
      arriveIn: Math.round((CAM.arriveAt || 0) - camNow()),
      tween: CAM.tw ? { t: +((camNow() - CAM.tw.t0) / CAM.tw.dur).toFixed(2), dur: Math.round(CAM.tw.dur) } : null,
      gap: +camPoseGap(CAM.tw ? CAM.tw.to : camBase()).toFixed(3),
      side: sideOfPt(view.tx, view.tz),
      view: { tx: +view.tx.toFixed(3), ty: +view.ty.toFixed(3), tz: +view.tz.toFixed(3),
              d: +view.d.toFixed(2), el: +view.el.toFixed(3), az: +view.az.toFixed(3) },
      home: { tx: +b.tx.toFixed(2), ty: +b.ty.toFixed(2), tz: +b.tz.toFixed(2),
              d: +b.d.toFixed(2), el: +b.el.toFixed(3) }
    };
  },
  /* headless 验收：手动推 n 步（16ms/步）走完运镜，不依赖 rAF。
     时钟用 camOff 快进，tween 与 hold 窗口都按同一条时间轴走；跑完把绝对时间戳
     一起减回去再复位 camOff，否则下一次真实 rAF 读到的 now 会比 t0 还早。 */
  camRun: (n) => {
    if (CAM.raf) { cancelAnimationFrame(CAM.raf); CAM.raf = 0; }
    let far = 0, total = 0;
    for (let i = 0; i < (n || 60); i++) { camOff += 16; total += 16; far = camStep(16); }
    if (far <= 0.02) {
      const g = camGoal(camNow());
      if (g) { Object.assign(view, g.pose); view.az = g.pose.az; }
      if (!CAM.follow) CAM.backHome = false;
    }
    if (CAM.tw) CAM.tw.t0 -= total;
    if (CAM.arriveAt) CAM.arriveAt -= total;
    if (CAM.holdUntil) CAM.holdUntil -= total;
    if (CAM.pausedUntil) CAM.pausedUntil -= total;
    camOff = 0;
    CAM.last = 0;
    draw();
    return B3D.camInfo();
  },
  rollDice: (a, b) => rollDice3D(a, b),
  renderNow: () => { applyCam(); renderer.render(scene, cam); stat(); },
  mounted: () => !!mountEl,
  /* 拾取：宿主注入 onTileClick 后，悬停高亮 + 轻点回调才生效（观战页不注入 = 纯只读） */
  pickTile,
  highlight,
  tiles, scene, cam,                   // 调试 / 自动验收要按格反查 mesh
  pickInfo: () => {
    const m = new T.Matrix4(), p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3();
    const boxes = [];
    for (let k = 0; k < pickN; k++) {
      pickMesh.getMatrixAt(k, m);
      m.decompose(p, q, s);
      boxes.push({ tile: pickMap[k], x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3),
                   w: +s.x.toFixed(3), h: +s.y.toFixed(3), d: +s.z.toFixed(3) });
    }
    return { n: pickN, boxes };
  },
  /* 归属头像牌验收：合批数 / 每批牌数 / 玩家色 / 几何（位置+朝向） */
  ownerInfo: () => {
    const m = new T.Matrix4(), p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3();
    const groups = ownerMeshes.map(mesh => {
      const cards = [];
      for (let k = 0; k < mesh.count; k++) {
        mesh.getMatrixAt(k, m); m.decompose(p, q, s);
        cards.push({ x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) });
      }
      return { name: mesh.name, count: mesh.count, cards };
    });
    return { batches: ownerMeshes.length, total: ownerMeshes.reduce((a, m) => a + m.count, 0),
             tiltDeg: OWNER.tiltDeg, minTiltDeg: OWNER.minTiltDeg, clamped: OWNER.clamped,
             size: OWNER.size, clearance: OWNER.clearance, groups };
  },
  /* 3D 视图下 2D 棋子元素是 display:none（rect 全 0）——
     宿主画「+¥500」这类 DOM 飘字时用它取棋子在屏幕上的真实位置。
     返回视口坐标（CSS px），已把画布自身的偏移算进去。 */
  tokenScreen: (pid) => {
    let at = TOK.cur.get(pid);
    if (!at) { const s = TOK.seats.find(x => x && x.pid === pid); if (s) at = s; }
    if (!at || !canvas || !canvas.getBoundingClientRect) return null;
    const v = new T.Vector3(at.x, at.y + 0.16, at.z).project(cam);
    if (!(v.z < 1)) return null;                     // 在相机背后，投影会翻到反方向
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height, visible: true };
  },
  /* 挂牌 / 拍卖标记验收 */
  tagsInfo: () => {
    const m = new T.Matrix4(), p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3(), c = new T.Color();
    const items = [];
    for (let k = 0; k < tagMesh.count; k++) {
      tagMesh.getMatrixAt(k, m); m.decompose(p, q, s);
      if (tagMesh.instanceColor) tagMesh.getColorAt(k, c);
      items.push({ x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2),
                   w: +s.x.toFixed(2), d: +s.y.toFixed(2), color: '#' + c.getHexString() });
    }
    return { count: tagMesh.count, listed: (ST.listed || []).slice(), auctionTile: ST.auctionTile, items };
  },
  /* 当前回合光环验收 */
  turnInfo: () => ({
    pid: turnPid, turnIndex: ST.turnIndex, visible: turnRing.visible,
    color: '#' + turnRing.material.color.getHexString(),
    pos: turnRing.visible
      ? { x: +turnRing.position.x.toFixed(2), y: +turnRing.position.y.toFixed(2), z: +turnRing.position.z.toFixed(2) }
      : null
  }),
  /* 建造生长动画验收：正在播的实例数 / 变化格 / 首个实例当前缩放 */
  growInfo: () => {
    let sample = null;
    if (GROW.items.length) {
      const m = new T.Matrix4(), p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3();
      GROW.items[0].mesh.getMatrixAt(GROW.items[0].k, m);
      m.decompose(p, q, s);
      sample = { y: +p.y.toFixed(3), sx: +s.x.toFixed(3), sy: +s.y.toFixed(3) };
    }
    return { items: GROW.items.length, playing: !!GROW.raf, changed: [...GROW.changed], sample,
             prevSize: GROW.prev.size, nextSize: GROW.next.size };
  },
  pointerDebug: () => ({ tap: !!tap, drag: !!drag, hover: HOVER_OK }),
  get onTileClick() { return onTileClick; },
  set onTileClick(fn) { onTileClick = typeof fn === 'function' ? fn : null; if (!onTileClick) highlight(-1); }
};

function showProceduralBody() {
  legacyBody.visible = true;
  if (authoredBody) authoredBody.visible = false;
  mountingPoints = null;
  buildNames(); rebuildRoads(); buildCorners(); buildDiceSet(); buildPick(); buildTokens();
  requestRender();
}

function useEditableLayout() {
  if (editingLayout) return;
  editingLayout = true;
  showProceduralBody();
}

function loadFacilityModels() {
  return facilities.load(() => {
    if (!editingLayout) return refreshBoardArt();
    facilities.installPending();
  });
}

function retryFacilities() {
  if (authoredBody) return loadFacilityModels();
  return ensureBoardBody().then(() => authoredBody && loadFacilityModels());
}

async function selectedBody() {
  if (!useSky()) return loadBoardBody(tiles, districtAnisotropy);
  try {
    const { loadSkyStreet } = await import('./sky-street.js?v=36');
    skyBoard = await loadSkyStreet(M.skyStreetAssets(), enrollStage1Asset,
      { tiles, top: TILE_TOP, half: HALF, road: ROAD_C(), anisotropy: districtAnisotropy });
    return skyBoard;
  } catch (err) {
    skyFault = String(err?.message || err);
    console.warn('[board3d] 浮岛天街加载失败，回退原版棋盘', err);
    ASSET_MANIFEST = DEFAULT_MANIFEST;
    syncStage1WithState();
    return enrollStage1Asset(BOARD_BODY_ASSET, onProgress =>
      loadBoardBody(tiles, districtAnisotropy, { onProgress, retries: 0, timeoutMs: 9000 }));
  }
}

function applySkyLighting() {
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = .93;
  skyDome.visible = false;
  hemi.color.set(0xfff8fd);
  hemi.groundColor.set(0xacc0ff);
  hemi.intensity = 1.52;
  dir.color.set(0xffe2bc);
  dir.position.set(-7, 11, 5);
  dir.intensity = 2.26;
  dir.shadow.normalBias = .014;
  dir.shadow.bias = -.00024;
  rim.color.set(0xffd28a);
  rim.intensity = 1.13;
  warmFill.color.set(0xbfdcff);
  skyBoard.loadClouds(scene, cam, requestRender);
  buildNames();
}

function ensureBoardBody() {
  if (bodyRequest) return bodyRequest;
  bodyStatus = 'loading';
  bodyRequest = selectedBody().then(({ board, anchors }) => {
    authoredBody = board;
    board.add(facilities.group);
    scene.add(board);
    board.visible = !editingLayout;
    if (!editingLayout) {
      legacyBody.visible = false;
      if (hasSky()) applySkyLighting();
      mountingPoints = anchors;
      buildDiceSet();
      buildTokens();
      refreshBoardArt();
    }
    bodyStatus = 'ready';
    if (PRELOAD.skipped && SKY_REQUESTED) startStage2Preload();
    else if (!PRELOAD.active || PRELOAD.stage1Done || PRELOAD.skipped) loadFacilityModels();
    requestRender();
  }).catch((error) => {
    bodyStatus = 'error'; bodyRequest = null;
    showProceduralBody();
    if (PRELOAD.skipped && SKY_REQUESTED) startStage2Preload();
    console.warn('[board3d] 棋盘本体加载失败，回退程序化棋盘:', error);
    throw error;
  });
  return bodyRequest;
}

window.B3D = B3D;
window.__board3d = B3D;
export { B3D, tiles, BOARD, GROUPS, scene, cam, renderer, canvas, normalizeState };
export default B3D;
