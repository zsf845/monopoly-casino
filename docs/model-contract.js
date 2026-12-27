/*
 * 3D 棋盘 · 模型契约（v2.2 · S2b + 冠层形状可换 + 场景参数下沉）
 * ---------------------------------------------------------------------------
 * 定位：骨架期最简模型注册表。只描述「是什么」，不描述「放哪、怎么合批」。
 *       后续要渲染得更精致，只改这张表（Models.register），调用点零改动。
 *
 * v2 相对 v1 的唯一实质变化：**地标不再是房子的一档**。
 *   真 state 里 `houses 0~5`（5 = 旅馆）与 `landmark 0~30`（每层 ×2）是两个独立维度，
 *   v1 把 houses=5 当成地标 → 接真 state 后旅馆会显示成地标，而地标卡没有任何反馈。
 *   现在：
 *     tier  = 建筑体量，只有 low / mid / hotel（+ 铁路公用的 station、空态 empty）
 *     crown = 地标冠层，独立维度，叠在楼顶（空地立地标时自带基座）
 *
 * v2.1（2026-11-14）两处补齐，让「换模型」对冠层也成立：
 *   1. crownLayers() 每个单元多带 {part, geo, topRatio, seg} → 环 / 顶珠 / 基座
 *      各自可以换形状（box / cyl / cone / sphere / torus），渲染层按形状分组出
 *      InstancedMesh，同形状仍只占 1 drawcall，层数再多也不涨。
 *   2. register() 从**浅合并**改**一层深合并**：{ring:{size:…}} 这种局部补丁
 *      不会再吞掉 ring.geo / cap.grow（曾导致顶珠高度算出 NaN）。数组（parts）仍整体替换。
 *
 * 规格（2026-11-14 用户拍板 + 2026-11-14 S2b 裁决）：
 *   houses 0 → 空态；1,2 → low；3,4 → mid；5 → hotel（旅馆，1 座）。
 *   每档内：奇数 houses 摆 1 个，偶数摆 2 个。
 *   铁路 / 公用事业 houses 0~3 是**扩能 / 扩容等级**，不是房子 → tier = station，数量 = 等级。
 *   landmark n → crown 视觉：3 环封顶，第 4 层起顶珠逐层长高（30 层不可能逐环堆）。
 *
 * v2.2（2026-11-15 P0）：**场景参数下沉，修掉契约漂移**。
 *   1. `track` 从 v1 的圆角环 `{path:{half,corner}}` 重写为现在的「4 条直路 + 拐角街口」，
 *      字段与页面旧 ROAD 常量同名；页面已不存在的环形 path 整块删除。
 *   2. 新增 `scene`：名称卡 / 名称图集 / 格板 / 中央广场 / 棋子泊位的全部可调参数。
 *      以前这些是预览页里的 const，换门牌或改泊位要改渲染层；现在 register 即可。
 *   至此「模型 + 场景外观」都只改这一张表，渲染层只负责把参数翻译成 Three.js 对象。
 *
 * v2.3（2026-11-15）：**中央骰子与骰盘进入契约**。
 *   新增 `dice`（两枚骰子：棱长 / 间距 / 点数贴图 / 翻滚时长）与 `diceTray`
 *   （承载圆盘：盘身 / 托面 / 金环 / 中心钮，全部按 parts 摆），
 *   外加 `diceLayout()` 把「摆在哪、离盘面多高」也算成规则。
 *   以前这些是页面里的 DIE_SIZE / DIE_Y / DIE_FACE_ORDER，换骰子要动渲染层。
 *
 * v2.5（2026-11-15）：**赌场骰配色**。参考实拍：1 / 4 面点漆为红，其余为黑；
 *   底色更白、坑点更大更深、清漆更亮。渲染层按 face.red.values 识别红点面，
 *   契约只添字段，不动结构。
 *
 * v2.8（2026-12-06）：**棋子接入外部 GLB**。
 *   `token` 新增 `src`（`'assets/tokens/doujie.glb'`，Draco 压缩 GLB）、`scale`、
 *   `facingOffset`，同时保留 `parts` 作为加载中 / 加载失败时的零阻塞占位兜底。
 *
 * v2.9（2026-12-06）：**骨骼动画（idle/run）+ 去掉立体圆盘改用极淡贴地光晕**。
 *   `token` 去掉 `pedestal` 立体圆盘底座，新增 `animations: ['idle', 'run']` 与
 *   `aura`（极淡半透明贴地玩家色光晕，双靴直接稳踩路面）。
 *
 * 边界：本文件不碰 three.js / 世界坐标计算 / 材质实例 / 合批桶 / state。
 *       只给「参数与规则」，位置怎么算、实例怎么合批仍归渲染层。
 *       零依赖，浏览器全局 MP3DModels 或 node require 均可。
 *
 * 注意：desc.color 仅作示意。真走 InstancedMesh.instanceColor 时颜色是乘性叠加，
 *       材质基色必须纯白，不能把这里的值直接写进 material.color。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MP3DModels = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TIERS = ['low', 'mid', 'hotel'];

  /* 各类型格子的建筑等级上限（与 src/board.js 的 maxLevelOf 同口径）。
     地产 5（4 房 + 旅馆），铁路 3（扩能），公用 3（扩容）。 */
  var LEVEL_MAX = { property: 5, railroad: 3, utility: 3 };
  var LANDMARK_MAX = 30;

  var REGISTRY = Object.create(null);

  function define(key, desc) {
    REGISTRY[key] = Object.freeze(Object.assign({ key: key }, desc));
  }

  // 格宽 1.0 为基准；size = [w, h, d]，pos = 部件中心相对「落地基准面」的偏移
  define('house.low', {
    label: '低层小屋',
    geo: 'box', size: [0.30, 0.32, 0.30],
    color: '#c98f5a', castShadow: true,
    replaceWith: '精致小屋 / 8 街区基调变体'
  });
  // 八大中国风地段 × 5 级签名建筑（与 22 块地产格按 district + houses 映射）
  var districts = [
    ['brown', '老城', '01', [['石巷小院', 0.357784], ['双院连宅', 0.325994], ['挑廊街楼', 0.611080], ['对巷阁楼', 0.579631], ['天井旅馆', 0.536797]]],
    ['lightblue', '丝路', '02', [['砂岩小舍', 0.285938], ['双坊合院', 0.269744], ['风廊街楼', 0.545881], ['双庭叠楼', 0.520312], ['驿庭旅馆', 0.546733]]],
    ['pink', '东北', '03', [['红砖工舍', 0.366279], ['并排工坊', 0.333986], ['高窗公寓', 0.626187], ['双座厂楼', 0.582306], ['厂庭旅馆', 0.627051]]],
    ['orange', '中原', '04', [['柱廊小宅', 0.271960], ['双门街坊', 0.255767], ['方窗街楼', 0.531903], ['双楼连廊', 0.506335], ['叠檐宾馆', 0.532756]]],
    ['red', '西南', '05', [['架脚坡屋', 0.359543], ['错台双宅', 0.335903], ['山阶叠楼', 0.610127], ['坡桥双楼', 0.585210], ['层台山居旅馆', 0.573899]]],
    ['yellow', '江城', '06', [['曲檐水舍', 0.301120], ['双榭水院', 0.284823], ['弧檐水楼', 0.561017], ['双楼水廊', 0.535390], ['水庭旅馆', 0.561893]]],
    ['green', '湾区', '07', [['海玻小筑', 0.265653], ['双翼花园宅', 0.249460], ['遮阳台楼', 0.525597], ['双座光庭', 0.500028], ['海湾花园酒店', 0.526449]]],
    ['darkblue', '一线', '08', [['竖纹石邸', 0.278864], ['双门联邸', 0.262670], ['束柱公寓', 0.538807], ['双座都会楼', 0.513239], ['退台都会酒店', 0.539659]]],
  ];
  districts.forEach(function (district) {
    district[3].forEach(function (asset, index) {
      var level = index + 1;
      var originalTown = district[0] === 'brown' && level === 1;
      define('district.' + district[0] + '.' + level, {
        label: district[1] + ' · ' + asset[0],
        src: originalTown ? './assets/old-town-l1.glb' : './assets/districts/' + district[2] + '-l' + level + '.glb',
        size: [0.750, asset[1], 0.54375],
        crownHeight: originalTown ? 0.346 : asset[1], castShadow: true
      });
    });
  });
  // 可选「浮岛天街」。单独列出，不加入默认地段 / 棋子预加载清单。
  // B 系列为 +Z 正面，size 按格宽 1、可用进深 < .57 等比折算。
  var skyStreet = [
    ['A01', '奶神'], ['A02', '主塔浮岛'], ['A03', '小礼拜堂浮岛'], ['A04', '星盘圆台'],
    ['A05', '奶神祭坛'], ['A06', '三拱桥'], ['A07', '迎宾台阶'], ['A08', '圣火灯柱'],
    ['C03', '内圈步道'], ['C04', '入口连桥'], ['C07', '浮岛地块'], ['C08', '方角浮岛'], ['C09', '尖柏花台'],
    ['SunHalo', '日冕'], ['TwinHalo', '双重光环'],
    ['B01', '蓝顶小屋', .490, [1, .696928, .852870]],
    ['B02', '金廊洋房', .535, [1, .998849, .997324]],
    ['B03', '钟楼公馆', .640, [.934657, 1, .848706]],
    ['B04', '双塔城邸', .664, [1, .872511, .830699]],
    ['B05', '金穹旅馆', .731, [.964044, 1, .761417]]
  ].map(function (row) {
    var id = row[0], key = 'sky.' + id;
    var desc = { id: id, label: row[1], src: 'sky-street/' + id + '.glb' };
    if (row[2]) {
      desc.scale = row[2];
      desc.size = row[3].map(function (n) { return n * desc.scale; });
      desc.castShadow = true;
    }
    define(key, desc);
    return key;
  });
  function skyStreetAssets() { return skyStreet.map(function (key) { return REGISTRY[key]; }); }

  define('house.mid', {
    label: '中高层楼',
    geo: 'box', size: [0.34, 0.68, 0.34],
    color: '#9fb4c4', castShadow: true,
    replaceWith: '精致高楼 / 8 街区基调'
  });
  /* houses = 5：**旅馆**（真 state 的 rent[5] 档）。与 v1 的「地标档」不是一件事。 */
  define('house.hotel', {
    label: '旅馆（houses=5）',
    geo: 'composite',
    size: [0.50, 0.64, 0.50],          // 包围盒：主体 0.56 + 屋顶 0.08
    castShadow: true,
    parts: [
      { name: 'body', geo: 'box', size: [0.40, 0.56, 0.40], pos: [0, 0.28, 0], color: '#b9c6d6' },
      /* 红顶：与 2D 棋盘「绿色=房屋 / 红色=旅馆」的标识呼应，远景一眼分得出旅馆和 4 栋房 */
      { name: 'roof', geo: 'box', size: [0.50, 0.08, 0.50], pos: [0, 0.60, 0], color: '#e2725b' }
    ],
    replaceWith: '精致旅馆（屋顶招牌 / 雨棚）'
  });
  /* 铁路 / 公用事业：houses 0~3 = 扩能 / 扩容等级，摆 1~3 个单元，不是住宅楼 */
  define('station', {
    label: '扩能 / 扩容单元（铁路、公用事业 houses 0~3）',
    geo: 'cyl', size: [0.22, 0.20, 0.22],
    color: '#7b8ea6', castShadow: true,
    replaceWith: '🚄 车厢 / ⚡ 机组'
  });

  /* 复合造型：parts 每项 = 一个基本体，渲染层按 part 各出一个 InstancedMesh（单部件仍走同一函数）。
     color: 'self' 表示吃实例色（玩家色），十六进制串表示固定色。
     外部 GLB 棋子走 src + scale + animations + aura（极淡贴地光晕），parts 保留作加载中/失败兜底。 */
  define('token', {
    label: '棋子（豆姐骨骼动画 GLB + 极淡贴地玩家色光晕，加载中回退 Q 版占位）',
    geo: 'composite',
    src: 'assets/tokens/doujie.glb',       // 外部 GLB（Draco，22 骨，idle/run，Y-Up，minY=0，正面 +Z，高 0.57）
    scale: 1.05,                           // 展示缩放：角色高 ~0.60，宽 ~0.327 (< 角格步距 0.34)
    facingOffset: 0,                       // 模型正面严格朝 +Z
    animations: ['idle', 'run'],           // 内置骨骼动画片段名
    aura: {                                // 极淡半透明贴地玩家色光晕（去掉立体圆盘，双靴直接稳踩路面）
      radius: 0.21,                        // 软光晕外半径（外缘羽化至透明，无硬边圆盘感）
      opacity: 0.68,                       // 整体淡透明度
      yLift: 0.002,                        // 相对落脚基准面微抬防 z-fighting
      color: 'self'                        // 吃玩家专属色
    },
    /* 兜底占位部件（GLB 加载中/加载失败时自动回退） */
    parts: [
      { name: 'base', geo: 'cyl',    size: [0.30, 0.075, 0.30], pos: [0, 0.0375, 0], color: '#cdc7b8' },
      { name: 'body', geo: 'cone',   size: [0.24, 0.33, 0.24],  pos: [0, 0.24,   0], color: 'self'    },
      { name: 'head', geo: 'sphere', size: [0.165, 0.165, 0.165], pos: [0, 0.495, 0], color: 'self'  }
    ],
    size: [0.32, 0.60, 0.32],              // 整体包围盒：宽 0.32、总高 0.57×1.05 ≈ 0.60（无立体底座）
    castShadow: true,
    replaceWith: '更多带骨骼动画的角色 GLB 变体（按 src 替换，aura 复用）'
  });
  define('token.doujie', {
    label: '豆姐',
    src: './assets/tokens/doujie.glb',
    scale: 1.05,
    facingOffset: 0,
    animations: ['idle', 'run'],
    idleClip: 'idle',
    runClip: 'run',
    size: [0.32, 0.60, 0.32],
    aura: { radius: 0.21, opacity: 0.68, yLift: 0.002, color: 'self' },
    castShadow: false
  });
  define('token.naiwa', {
    label: '奶蛙',
    src: './assets/tokens/naiwa.glb',
    scale: 1.234,
    facingOffset: 0,
    animations: ['idle', 'run', 'laugh'],
    codec: 'draco',
    idleClip: 'idle',
    runClip: 'run',
    laughClip: 'laugh',
    size: [0.420, 0.580, 0.273],
    aura: { radius: 0.24, opacity: 0.68, yLift: 0.002, color: 'self' },
    castShadow: false
  });

  /* 骰子（v2.3）：两枚，摆在中央骰盘上。原来是页面里的 DIE_SIZE / DIE_Y / DIE_FACE_ORDER
     一堆 const —— 换骰子大小、换点数墨色、换两面间距都得改渲染层；现在 register 即可。
     geo 支持 box（六面各自贴点位图）与其它基本体（单色，走 partGeo）；
     将来换美术骰子：给 src 加 glb，渲染层补 loader 分支，契约结构不动。

     v2.4（2026-11-15）：**去掉塑料感**。直角盒 + 平面印刷点看起来像塑料积木，
     真实骰子是「抛圆的棱 + 凹坑灌漆的点 + 抛光树脂面」：
       round  棱边圆角半径（几何真圆角，不是贴图的假边）
       seg    每面细分（圆角带上要有足够顶点才圆得起来）
       face.bump  点坑深度（bumpMap 强度），0 = 平面印刷
       face.pit   点坑边缘的暗环宽度，做「陷进去」的错觉
       material   抛光清漆参数（MeshPhysicalMaterial 的 clearcoat 一档） */
  define('dice', {
    label: '骰子（两枚，摆在中央骰盘上）',
    geo: 'box',
    count: 2,
    size: [0.86, 0.86, 0.86],      // 棱长；棋盘一格 = 1.00，视觉上略小于格宽
    gap: 1.26,                     // 两枚**中心距**：1.26 - 0.86 = 0.40 的空隙，一眼看出是两颗
    lift: 0.02,                    // 底面离盘面的缝，避免与托面共面闪烁
    /* v2.7.1：圆角**改回 0.15**（用户要求，不要收小）。之前怀疑"矩形感"来自大圆角，
       实测是 45° 俯视透视压缩 + 骰盘托面遮挡，与圆角无关；收小后棱线重新变硬，手感更差。 */
    round: 0.15,                   // 棱边圆角半径（棱长的 ~17%，v2.6 起：比真骰再抛圆一档，去棱线感）
    seg: 14,                       // 每面细分：圆角带 0.15 / 步长 0.04 ≈ 3.7 段，圆弧不带折痕
    face: {
      px: 1024,                    // 点位贴图边长（CanvasTexture，零图片请求；v2.5 提到 1024，特写边缘不糊）
      /* v2.6.1：cell（网格等分数）废弃 —— cell≠4 时三档点位会歪向一侧
         （0.29 / 0.59 / 0.88，第三档压上圆角带）。改用 spread = **外两点中心距 / 面宽**，
         永远以面中心对称：0.5 = 原 cell 4 的布局，越小越紧凑。
         平面区约束：面中心到圆角起点 = 0.5 - round/size = 0.326，减去 pipR 后
         给 spread/2 留余量 → spread ≤ 2 × (0.326 - pipR - 0.03)。round 0.15 / pipR 0.084 → 0.42 刚好。 */
      spread: 0.42,                 // 外两点中心距（占面宽）：v2.6.1 收紧凑，且完全落在平面区内
      /* cell: 4,                   // 旧字段（网格等分数），仅历史兼容，渲染层已改用 spread */
      pipR: 0.084,                 // 点数半径 / 贴图边长（v2.6.1：比 0.088 略收，换圆角留白）
      ink: '#171a20',              // 黑点漆（近黑，比纯黑柔和）
      inkEdge: '#3a4050',          // 坑壁受光的一侧，让点看起来是凹的
      /* v2.5 赌场骰：values 里列出的点数用红漆灌坑，其余走 ink。
         inkEdge / inkDark 分别是坑壁受光侧与坑底暗色，红点要配红不能用全局近黑 */
      red: { values: [1, 4], ink: '#c31b26', inkEdge: '#e3555c', inkDark: '#5e0a10' },
      top: '#fdfdfb', bottom: '#e9e6e0',   // 近白树脂（v2.5：去象牙黄，对齐实拍的冷白）
      grain: 0.01,                 // 表面微颗粒（0~1），打散塑料式的死板高光（实拍很干净，收小）
      bump: 0.09,                  // 点坑 bumpScale；0 = 平面印刷（v2.6：坑再加深一档）
      pit: 0.20,                   // 点边缘暗环宽度（× 点半径，v2.5：收窄到贴边，暗环宽=糊）
      /* roughnessMap 因子（× material.roughness 基准）：
         骰面抛光、点漆哑光 —— 真骰子的高光集中在面上，点数是哑的 */
      rough: { face: 0.22, pip: 0.45 }
    },
    oppositeSum: 7,                // 相对两面点数之和
    roll: { ms: 520, turns: 3 },   // 翻滚时长 / 残余自旋圈数（与 2D rollDiceAnim 同感）
    /* 抛光树脂：清漆层（clearcoat）+ 轻量程序环境贴图（只挂骰子，不动全局光照），
       高光小而亮、边缘带一道反光，像打过蜡的亚克力。
       v2.5：实拍是高抛光，清漆拉满、清漆粗糙度再收、环境反射增强 */
    material: {
      roughness: 0.5, metalness: 0.0,    // roughness 是基准，实际 = 基准 × roughMap
      clearcoat: 1.0, clearcoatRoughness: 0.08,
      env: true, envIntensity: 0.8    // v2.5：暗室 env，压低反射强度防灰蒙（见 diceEnvMap 注释）
    },
    roughness: 0.5, metalness: 0.0,     // 旧字段，material 缺项时兜底
    castShadow: true, receiveShadow: true,
    replaceWith: 'GLB 骰子（走 src：圆角、倒角、磨砂材质）'
  });

  /* 骰盘（v2.3）：中央广场上的承载圆盘。
     parts 的 pos 相对**盘底基准面**（y=0 就是盘底），渲染层把它整体落在广场面上。
     deckY = 托面高度 → 骰子就踩在这个面上，改盘厚不用同步改骰子坐标。 */
  define('diceTray', {
    label: '骰盘（承载两枚骰子的圆盘）',
    geo: 'cyl',
    size: [3.24, 0.175, 3.24],     // 包围盒：外径 / 总高 / 外径
    deckY: 0.16,                   // 托面高度（骰子落地基准）
    yOffset: 0.006,                // 盘底离广场面（与棋子落地同一档）
    roughness: 0.85, metalness: 0.08,
    castShadow: true, receiveShadow: true,
    parts: [
      /* 盘身：外圈台阶（大件给 56 段，圆盘边缘才不露多边形） */
      { name: 'base', geo: 'cyl', seg: 56, size: [3.24, 0.11, 3.24], pos: [0, 0.055, 0], color: '#242e40' },
      /* 托面：深一档，形成内凹；顶面 = deckY */
      { name: 'deck', geo: 'cyl', seg: 56, size: [2.62, 0.05, 2.62], pos: [0, 0.135, 0], color: '#141f34' },
      /* 金环：torus 横放（rot 由 part 自带），管心压在台阶顶面 */
      { name: 'rim', geo: 'torus', seg: 48, size: [3.12, 0.07, 3.12], pos: [0, 0.11, 0],
        rot: [-Math.PI / 2, 0, 0], color: '#c9a55c', roughness: 0.36, metalness: 0.65 },
      /* 中心钮：比托面高 15mm，骰子内缘仍留 0.10 不碰 */
      { name: 'hub', geo: 'cyl', seg: 24, size: [0.20, 0.015, 0.20], pos: [0, 0.1675, 0], color: '#c9a55c',
        roughness: 0.5, metalness: 0.4 }
    ],
    replaceWith: '木纹赌桌盘 / 绒布托面 / 立体边沿'
  });

  /* 路网（v2.2 重写）：**四条直路穿过 9 个边格，四个拐角中断**。
     ⚠ v1 这里是圆角环 `{ path:{half:4.175, corner:0.375} }`，S2b-5 改成直路后
       页面早已不读它，数值也和 12.1 宽的棋盘对不上 —— 属于契约漂移，整块删除。
     straightTiles × U = 9.00，半长 4.50 == INNER，两端正好止于角格内侧面；
     W / edgeStart 已直接读它，但 gridPos 的分段边界（i<=10/20/30）仍按 9 写死，
     真要改边格数得连 gridPos 一起改 —— 属于棋盘拓扑，不是日常调参项。
     下面这些字段与页面旧 ROAD 常量同名同值，调路宽 / 路色只改这里，渲染层零改动。 */
  define('track', {
    label: '路网：4 条直路穿边格，拐角是街口',
    straightTiles: 9,              // 每条直边的边格数
    corners: 'street',             // 拐角不铺沥青，棋子直接落格心
    width: 0.54,                   // 沥青宽：4.52 ~ 5.06
    gap: 0.02,                     // 地块内侧面 → 沥青的缝，避免共面闪烁
    houseGap: 0.06,                // 沥青外沿 → 建筑前脸 → 5.12
    curb: 0.04,                    // 路缘线宽（画在路面内部，不额外占深度）
    lane: 0.05,                    // 中央虚线宽
    laneLen: 0.40,                 // 每段虚线长，步长 = 一格 1.00
    color: '#121822',
    curbColor: '#829dc4',
    laneColor: '#e8eef7',
    yOffset: 0.004,                // 沥青贴 TILE_TOP + 4mm（放 Y0 会被 0.18 厚地块吞掉）
    curbLift: 0.0012,
    laneLift: 0.0024,
    roughness: 0.9,
    replaceWith: '真实路面材质 / 立体路缘 / 护栏（S3 之后）'
  });

  /* 场景布局（v2.2 新增）：名称卡、格板、中央广场、棋子泊位的全部可调参数。
     以前这些散在预览页的 const 里（ROAD / BAND_* / CELL_* / capW…），
     换一张门牌或改泊位间距都得改渲染层；现在统一 register('scene', patch) 即可。
     ⚠ register 是**一层深合并**：改 nameText.size 写 {nameText:{size:60}} 即可，
       但改 berth.road 要把 {capW,rowGap} 一起给（嵌套第二层是整体替换）。 */
  define('scene', {
    label: '棋盘场景：名称卡 / 格板 / 广场 / 泊位',
    band: {
      w: 0.88, d: 0.28, h: 0.04,  // 名称卡 0.88 × 0.28 × 0.04
      inset: 0.08,                // 卡片外沿 → 棋盘外沿：6.05 - 0.08 = 5.97
      cornerTrim: 0.12,           // 角格色带比 1.55 格宽短 0.12 → 1.43
      neutral: '#22314c',         // 铁路/公用/机会/命运/税收/角落格的中性底色
      quadLift: 0.0018            // 名称 quad 盖在色带顶面上方 1.8mm
    },
    /* 2026-11-18 撤回：v2.20 曾把单元放大到 512×176（字号 108）试图改善读字，
       实测对「全景读不清」无效 —— 字小是构图问题，不是贴图分辨率问题。
       这里恢复 v2.18 的 256×88。 */
    nameText: {
      cellW: 256, cellH: 88, cols: 8,
      font: '"PingFang SC","Microsoft YaHei",system-ui,sans-serif',
      size: 54, minSize: 24, pad: 28,
      light: '#f4f8ff', dark: '#0b1220', lumThreshold: 0.55
    },
    tile: { shrink: 0.065 },      // 格板四周留缝
    plaza: {
      oversize: 0.07,             // 广场 9.07：多盖 35mm 吃掉与地块之间的缝
      yOffset: -0.005,
      innerLift: 0.006,           // 内区人行道平面相对底座顶面的高度
      base: '#212d42', line: '#2e3f5c', step: 0.75,
      gridPx: 64, linePx: 2.5
    },
    berth: {
      yOffset: 0.006,             // 棋子落地高度（站在 TILE_TOP + 4mm 的沥青上）
      rowsAfter: 5,               // 同格 >5 枚转 2 排
      stepFactor: 1.35,           // 列距 = 棋子包围盒宽 × 该系数
      road:   { capW: 0.72, rowGap: 0.24 },   // 边格：受 0.54 路面进深限制
      /* 角格：v2.8 起格心立拐角小景，棋子改站「内偏带」——
         standOff  = 离开格心、朝棋盘中心方向偏多少（小景占地半宽 0.38 + 棋子半径 0.15 → ≥0.53）
         standStep = 同排相邻两枚的间距（棋子 0.30 × 1.13）
         standPerRow = 每排几枚，超了换另一条内边（L 形），两排共 8 个座位 */
      corner: { capW: 0.92, rowGap: 0.30, standOff: 0.58, standStep: 0.38, standPerRow: 4 }
    }
  });

  /* 归属头像牌（v2.12）：有主地块在名称卡下沿挂的玩家头像牌。
     以前 size / tilt 是渲染层常量（OWNER_SZ / OWNER_TILT），名称卡一改厚、牌面一大，
     牌底边就会钻进底座被裁切（45° 时底边 0.335 < 底座顶面 0.44 的实测事故）。
     现在三个量进契约：
       size      牌边长（方形）
       tilt      后仰角度（度，从牌面竖直起算；越大越平躺）
       clearance 牌底边与底座顶面的最小净空
     渲染层按 clearance 反算安全倾角下限，契约 tilt 不够时自动抬到下限并置 clamped
     （见 __MPB / B3D.ownerInfo().clamped），所以改 band.h / size 不会再切边。

     垂直预算：牌底边 y = TILE_TOP + band.h − size·cos(tilt) ≥ 底座顶面 + clearance
     默认：0.62 + 0.04 − 0.46·cos65° = 0.4656 ≥ 0.44 + 0.01 = 0.45 ✓

     ⚠ size 实际上限 ≈ 0.52（底边 = 0.66 − size，再大就顶到 0.44 以下），
       改 size / tilt 后请看一眼 ownerInfo().clamped。
     ⚠ 牌挂在名称卡**外沿**，所以只跟 band.h（厚度）耦合，与 band.d / band.w 无关。 */
  define('owner', {
    label: '归属头像牌（名称卡下沿的玩家头像牌）',
    geo: 'plane',
    size: 0.46,
    tilt: 65,
    clearance: 0.01,
    replaceWith: 'GLB 小立牌 / 带头像框的立体牌'
  });

  /* 地标冠层（landmark 维度）：**叠在楼顶的那一坨**，渲染层按 crownLayers() 逐层摆。
     规格来源：真 state landmark 0~30 每层 ×2，但 30 层逐环堆会有 3 个单位高 → 视觉必须收敛。
     收敛规则：环数封顶 3，第 4 层起不再加环，改为顶珠逐层长高（每层 +30%，封顶 2.2 倍）。
     所以 1/2/3/4/5/9 层依次是「1 环 / 2 环 / 3 环 / 3 环+高尖 / 3 环+更高尖」，单调可读。 */
  /* 冠层三部分各自声明造型（v2.1）：
     geo      = box / cyl / cone / sphere / torus，渲染层用**单位几何 + 实例缩放**，
                所以同一形状的层再多也只占 1 个 drawcall；不同形状各占一批。
     topRatio = 柱体顶面占底面半径的比例（0.84 = 现在这种微微外扩的圆盘；
                1 = 正圆柱；0 = 圆锥），只对 geo:'cyl' 有意义。
     seg      = 径向分段。
     ⚠ register('crown', {ring:{...}}) 是**浅合并**：换 ring 时要把 geo/topRatio 一起给，
       不给就走下面的兜底默认（cyl / 0.84 / 10），不会报错。 */
  define('crown', {
    label: '地标冠层（landmark 每层 ×2 的可视化）',
    geo: 'cyl',
    ring: { geo: 'cyl', topRatio: 0.84, seg: 10, size: [0.28, 0.052, 0.28], color: '#f2c85c' },  // 单环：外径 / 厚
    taper: 0.84,          // 逐层收缩比（每上一层直径 ×0.84）
    gap: 0.018,           // 环间净空（= 环厚的 35%：再大就像悬空、再小就分不出层数）
    ringsMax: 3,          // 视觉环数上限
    cap: { geo: 'cyl', topRatio: 0.84, seg: 10,
           size: [0.11, 0.09, 0.11], color: '#fff2c0', grow: 0.55, growMax: 2.8,
           /* 'y' 只往高里长（柱体顶珠）；'xyz' 等比放大。
              球 / 圆环这类形状用 'y' 会被拉成蛋，换形状时记得改成 'xyz'。 */
           growMode: 'y' },  // 顶珠
    base: { geo: 'cyl', topRatio: 0.84, seg: 10,
            size: [0.34, 0.10, 0.34], color: '#8a94a6' },       // 空地上的地标基座（没楼可踩时用）
    maxLevel: LANDMARK_MAX
  });

  /* 拐角小景（v2.8）：四个角格各一座专属模型，占格心、棋子站到靠棋盘中心的一侧。
     角格是 1.55² 的空面（不铺沥青），原来是纯空地 —— 起点 / 监狱 / 游乐场 / 入狱
     四个「剧情点」在盘面上没有任何视觉锚点。现在每个角一座小景：
       起点 🏁 金色拱门 + 起跑线   监狱 🔒 铁栏牢房
       游乐场 🎡 摩天轮            入狱 👮 岗亭 + 红蓝警灯
     规则（不涉及升级，没有 tier / level 维度）：
       · 占地 ≤ 0.76²，居中落在角格格心；高度 ≤ 0.98（不挡对角的门牌）
       · 棋子站「内偏带」：离格心 0.58（见 scene.berth.corner.standOff），
         第一排沿内 x 边、超过 4 枚换第二排沿内 z 边（L 形），全在 1.55² 格内
       · part 只能用 box / cyl / cone / sphere / torus（partGeo 不认 rot，靠形状本身摆）
       · 渲染层按 geo 合批：4 座小景共 5 种形状 → 只涨 5 个 drawcall
     换造型只改这里的 parts，站位规则在 scene.berth.corner，渲染层不用动。 */
  define('corner.go', {
    label: '拐角小景 · 起点（金色拱门 + 起跑线）',
    geo: 'composite',
    size: [0.76, 0.72, 0.76],
    parts: [
      { name: 'base',   geo: 'box', size: [0.74, 0.06, 0.74], pos: [0, 0.03, 0],       color: '#2b3a52' },
      { name: 'postL',  geo: 'box', size: [0.10, 0.44, 0.10], pos: [-0.28, 0.28, 0],   color: '#e0a028' },
      { name: 'postR',  geo: 'box', size: [0.10, 0.44, 0.10], pos: [0.28, 0.28, 0],    color: '#e0a028' },
      { name: 'lintel', geo: 'box', size: [0.68, 0.09, 0.12], pos: [0, 0.55, 0],       color: '#f5c451' },
      { name: 'lineW',  geo: 'box', size: [0.54, 0.012, 0.07], pos: [0, 0.068, 0.22],  color: '#f7f7f7' },
      { name: 'lineK',  geo: 'box', size: [0.54, 0.012, 0.07], pos: [0, 0.070, 0.10],  color: '#14171f' }
    ],
    castShadow: true, receiveShadow: true,
    replaceWith: '拱门换成带旗杆的出发门 / GLB'
  });

  define('corner.jail', {
    label: '拐角小景 · 监狱（栅栏围院 + 囚室 + 瞭望灯）',
    geo: 'composite',
    /* v2.8.1：原"四柱 + 整块顶板"在 45° 俯视下是一块悬空黑案板，完全认不出监狱。
       改成栅栏围院：12 根钢柱 + 4 根顶横梁围出院子（南边留 0.4 当作门），
       院内一座囚室小盒 + 瞭望灯柱 —— 俯视能看到围栏框、囚室和光点。 */
    size: [0.76, 0.62, 0.76],
    parts: [
      { name: 'base',   geo: 'box', size: [0.74, 0.04, 0.74], pos: [0, 0.02, 0],        color: '#2b3444' },
      /* 围栏柱：4 角 + 每边 2 根中柱（南边两根外移留门） */
      { name: 'pNW',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [-0.33, 0.19, -0.33], color: '#9fb0c0' },
      { name: 'pNE',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [0.33, 0.19, -0.33],  color: '#9fb0c0' },
      { name: 'pSW',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [-0.33, 0.19, 0.33],  color: '#9fb0c0' },
      { name: 'pSE',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [0.33, 0.19, 0.33],   color: '#9fb0c0' },
      { name: 'pN1',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [-0.22, 0.19, -0.33], color: '#8b9cb0' },
      { name: 'pN2',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [0.22, 0.19, -0.33],  color: '#8b9cb0' },
      { name: 'pW1',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [-0.33, 0.19, -0.22], color: '#8b9cb0' },
      { name: 'pW2',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [-0.33, 0.19, 0.22],  color: '#8b9cb0' },
      { name: 'pE1',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [0.33, 0.19, -0.22],  color: '#8b9cb0' },
      { name: 'pE2',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [0.33, 0.19, 0.22],   color: '#8b9cb0' },
      { name: 'pS1',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [-0.26, 0.19, 0.33],  color: '#8b9cb0' },
      { name: 'pS2',  geo: 'box', size: [0.05, 0.30, 0.05], pos: [0.26, 0.19, 0.33],   color: '#8b9cb0' },
      /* 顶横梁圈（俯视勾出围栏轮廓） */
      { name: 'railN', geo: 'box', size: [0.72, 0.03, 0.04], pos: [0, 0.36, -0.33],    color: '#7c8ea2' },
      { name: 'railS', geo: 'box', size: [0.72, 0.03, 0.04], pos: [0, 0.36, 0.33],     color: '#7c8ea2' },
      { name: 'railW', geo: 'box', size: [0.04, 0.03, 0.62], pos: [-0.33, 0.36, -0.02], color: '#7c8ea2' },
      { name: 'railE', geo: 'box', size: [0.04, 0.03, 0.62], pos: [0.33, 0.36, -0.02],  color: '#7c8ea2' },
      /* 院内囚室 + 瞭望灯柱 */
      { name: 'cell',  geo: 'box', size: [0.30, 0.26, 0.30], pos: [0.12, 0.16, -0.10],  color: '#55647a' },
      { name: 'cellRoof', geo: 'box', size: [0.34, 0.04, 0.34], pos: [0.12, 0.31, -0.10], color: '#3c485c' },
      { name: 'watch', geo: 'cyl',    seg: 10, size: [0.05, 0.50, 0.05], pos: [-0.22, 0.27, 0.20], color: '#8b9cb0' },
      { name: 'lamp',  geo: 'sphere', seg: 10, size: [0.09, 0.09, 0.09], pos: [-0.22, 0.55, 0.20], color: '#f5c451' }
    ],
    castShadow: true, receiveShadow: true,
    replaceWith: '换成带铁窗的牢房盒 / GLB'
  });

  define('corner.fun', {
    label: '拐角小景 · 游乐场（摩天轮）',
    geo: 'composite',
    size: [0.76, 0.98, 0.76],
    parts: [
      { name: 'base',  geo: 'cyl',    seg: 24, size: [0.74, 0.06, 0.74], pos: [0, 0.03, 0],      color: '#332a4a' },
      { name: 'legL',  geo: 'box',    size: [0.08, 0.50, 0.08], pos: [-0.20, 0.28, 0],          color: '#6b5a8a' },
      { name: 'legR',  geo: 'box',    size: [0.08, 0.50, 0.08], pos: [0.20, 0.28, 0],           color: '#6b5a8a' },
      { name: 'hub',   geo: 'sphere', seg: 12, size: [0.13, 0.13, 0.13], pos: [0, 0.60, 0],     color: '#f5c451' },
      { name: 'ring',  geo: 'torus',  seg: 28, size: [0.62, 0.07, 0.62], pos: [0, 0.60, 0],     color: '#e879f9' },
      { name: 'spokeV',geo: 'box',    size: [0.03, 0.56, 0.03], pos: [0, 0.60, 0],             color: '#d9a6f5' },
      { name: 'spokeH',geo: 'box',    size: [0.56, 0.03, 0.03], pos: [0, 0.60, 0],             color: '#d9a6f5' }
    ],
    castShadow: true, receiveShadow: true,
    replaceWith: '换成观光轮 / 旋转木马 / GLB'
  });

  define('corner.toJail', {
    label: '拐角小景 · 入狱（岗亭 + 红蓝警灯）',
    geo: 'composite',
    size: [0.76, 0.86, 0.76],
    parts: [
      { name: 'base',   geo: 'box',    size: [0.74, 0.05, 0.74], pos: [0, 0.025, 0],        color: '#2b3444' },
      { name: 'booth',  geo: 'box',    size: [0.44, 0.50, 0.44], pos: [0, 0.30, 0],         color: '#3f5470' },
      { name: 'roof',   geo: 'cone',   seg: 16, size: [0.64, 0.20, 0.64], pos: [0, 0.65, 0], color: '#5a6b80' },
      { name: 'lightR', geo: 'sphere', seg: 10, size: [0.13, 0.13, 0.13], pos: [-0.11, 0.80, 0], color: '#e24b4a' },
      { name: 'lightB', geo: 'sphere', seg: 10, size: [0.13, 0.13, 0.13], pos: [0.11, 0.80, 0],  color: '#4a7fe2' }
    ],
    castShadow: true, receiveShadow: true,
    replaceWith: '换成警车 / 路障牌 / GLB'
  });

  // 唯一替换入口。换造型只改这里，调用点与 modelsFor 规则都不动。
  /* 一层深合并：{ring:{size:…}} 这种局部补丁不会把 ring 的 geo/topRatio 吃掉
     （浅合并曾导致换 cap 时丢掉 grow → 顶珠高度变 NaN）。数组（parts）仍整体替换。 */  function isPlain(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function mergeDeep(base, patch) {
    var out = Object.assign({}, base);
    for (var k in patch) {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
      out[k] = (isPlain(patch[k]) && isPlain(base[k]))
        ? Object.assign({}, base[k], patch[k])
        : patch[k];
    }
    return out;
  }

  function register(key, desc) {
    if (!REGISTRY[key]) throw new Error('[MP3DModels] 未知 key: ' + key);
    REGISTRY[key] = Object.freeze(Object.assign(mergeDeep(REGISTRY[key], desc), { key: key }));
    return REGISTRY[key];
  }

  function get(kind, level) {
    if (kind !== 'house') {
      if (!REGISTRY[kind]) throw new Error('[MP3DModels] 未知 kind: ' + kind);
      return REGISTRY[kind];                 // token / track / crown / station
    }
    if (level === 'empty' || level === null || level === undefined) return null;
    var key = 'house.' + level;
    if (!REGISTRY[key]) throw new Error('[MP3DModels] 未知 level: ' + level);
    return REGISTRY[key];
  }

  /* 把「单部件」和「复合部件」抹平成同一形状，渲染层只用这一个函数。
     pos 语义统一为**部件中心**相对落地基准面的偏移（与 token 一致），
     所以单部件的 pos 落到 size[1]/2 —— 底面正好贴地。 */
  function partsOf(desc) {
    if (!desc) return [];
    if (desc.parts && desc.parts.length) return desc.parts;
    return [{ name: desc.key, geo: desc.geo, size: desc.size, pos: [0, desc.size[1] / 2, 0],
              color: desc.color, castShadow: desc.castShadow }];
  }

  function int(v) { return Math.trunc(Number(v) || 0); }

  // houses 0~5 → { tier, count, key }（v1 单参调用保持可用，landmark 默认 0，可选 district 返回对应街区 GLB）
  function modelsFor(houses, landmark, kind, district) {
    var k = kind || 'property';
    var maxH = LEVEL_MAX[k] == null ? 5 : LEVEL_MAX[k];
    var h = Math.max(0, Math.min(maxH, int(houses)));
    var lmk = Math.max(0, Math.min(LANDMARK_MAX, int(landmark)));
    var out = { tier: 'empty', count: 0, key: null, crown: lmk, crownBase: false, crownKey: lmk ? 'crown' : null };

    if (k === 'property') {
      if (h > 0) {
        out.tier = TIERS[Math.ceil(h / 2) - 1];          // 1,2→low  3,4→mid  5→hotel
        out.count = h % 2 === 1 ? 1 : 2;                 // 奇数→1 个，偶数→2 个（hotel 只有 5 → 1 个）
        out.key = 'house.' + out.tier;
        var localKey = 'district.' + district + '.' + h;
        if (district && REGISTRY[localKey]) {
          out.key = localKey;
          out.count = 1;
        }
      }
    } else if (h > 0) {
      /* 铁路 / 公用事业：等级 = 单元数量（扩能 / 扩容），不套房子三档 */
      out.tier = 'station';
      out.count = h;
      out.key = 'station';
    }
    /* 空地立地标时冠层没楼可踩 → 自带基座，否则会浮在半空 */
    out.crownBase = out.tier === 'empty' && lmk > 0;
    return out;
  }

  /* 把「层数」翻译成「一串要摆的冠层单元」：
     { part, geo, topRatio, seg, size, color, y }，y 相对楼顶。
     纯数据，渲染层只负责按 (geo, topRatio, seg) 分组、按 y 叠上去。 */
  function crownLayers(level, opt) {
    var d = REGISTRY.crown;
    var n = Math.max(0, Math.min(d.maxLevel, int(level)));
    if (!n) return [];

    var out = [], y = 0, i;
    function push(src, size, color, dy) {
      out.push({
        part: src,
        geo: d[src] && d[src].geo || 'cyl',
        topRatio: d[src] && d[src].topRatio != null ? d[src].topRatio : 0.84,
        seg: d[src] && d[src].seg ? d[src].seg : 10,
        size: size, color: color, y: y + dy
      });
    }
    if (opt && opt.base) {
      var bh = d.base.size[1];
      push('base', d.base.size, d.base.color, bh / 2);
      y += bh;
    }
    var rings = Math.min(n, d.ringsMax);
    for (i = 0; i < rings; i++) {
      var w = d.ring.size[0] * Math.pow(d.taper, i), hh = d.ring.size[1];
      push('ring', [w, hh, w], d.ring.color, d.gap + hh / 2);
      y += d.gap + hh;
    }
    /* 第 ringsMax+1 层起顶珠长高：层数再多也读得出「更值钱」 */
    var gRate = d.cap.grow == null ? 0.55 : d.cap.grow;
    var gMax = d.cap.growMax == null ? 2.8 : d.cap.growMax;
    var grow = Math.min(1 + gRate * Math.max(0, n - d.ringsMax), gMax);
    var ch = d.cap.size[1] * grow;
    var cw = d.cap.size[0], cd = d.cap.size[2] == null ? d.cap.size[0] : d.cap.size[2];
    if (d.cap.growMode === 'xyz') { cw *= grow; cd *= grow; }   // 球/环等比长，不拉成蛋
    push('cap', [cw, ch, cd], d.cap.color, d.gap + ch / 2);
    return out;
  }

  /* 骰子落点（v2.3）：**纯规则**，渲染层只按 x/y/z 摆，不再自己算间距与高度。
     y 以广场面为 0：盘底 yOffset → 托面 deckY → 骰子半高 + lift。
     两枚以盘心对称铺在 x 轴上，count 改了自动居中（3 枚也不会偏）。 */
  function diceLayout() {
    var d = REGISTRY.dice, t = REGISTRY.diceTray;
    var y = t.yOffset + t.deckY + d.lift + d.size[1] / 2;
    var n = Math.max(1, int(d.count === undefined ? 2 : d.count));
    var out = [];
    for (var i = 0; i < n; i++) {
      out.push({ i: i, x: (i - (n - 1) / 2) * d.gap, y: y, z: 0 });
    }
    return out;
  }

  // 6 个「地产」视觉态展开（houses 0~5；landmark 恒 0，地标另行叠加）
  var VISUAL_STATES = Array.from({ length: 6 }, function (_, h) {
    var s = modelsFor(h);
    return Object.assign({ houses: h }, s, {
      model: s.key ? REGISTRY[s.key] : null
    });
  });

  function listModelAssets() {
    var out = [];
    var seen = Object.create(null);
    var keys = Object.keys(REGISTRY);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!(k.indexOf('district.') === 0 || k.indexOf('token.') === 0)) continue;
      var d = REGISTRY[k];
      if (!d || !d.src) continue;
      if (!/\.glb($|\?)/i.test(d.src)) continue;
      var norm = String(d.src).replace(/^\.\//, '').replace(/^assets\//, '');
      if (!seen[norm]) { seen[norm] = true; out.push(norm); }
    }
    return out;
  }

  return {
    TIERS: TIERS,
    LEVEL_MAX: LEVEL_MAX,
    LANDMARK_MAX: LANDMARK_MAX,
    REGISTRY: REGISTRY,
    VISUAL_STATES: VISUAL_STATES,
    Models: { get: get, register: register, partsOf: partsOf },
    modelsFor: modelsFor,
    crownLayers: crownLayers,
    diceLayout: diceLayout,
    listModelAssets: listModelAssets,
    skyStreetAssets: skyStreetAssets
  };
});
