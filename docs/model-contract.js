/*
 * 3D 棋盘 · 模型契约（v2.1 · S2b + 冠层形状可换）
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
 * 未覆盖：真正的 GLB / GLTF 资源（partGeo / unitGeo 里没有 `src` 分支）。
 *         要上美术模型时，加一个 loader 分支即可，契约结构不用动。
 *
 * 边界：本文件不碰 three.js / 坐标 / 材质 / 合批桶 / state。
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
     换真正的 Q 版人物时：加 `src: 'xx.glb'` 即可，part 层不用动。 */
  define('token', {
    label: '棋子占位（Q 版小人底稿）',
    geo: 'composite',
    parts: [
      { name: 'base', geo: 'cyl',    size: [0.20, 0.05, 0.20], pos: [0, 0.025, 0], color: '#cdc7b8' },
      { name: 'body', geo: 'cone',   size: [0.16, 0.22, 0.16], pos: [0, 0.16,  0], color: 'self'   },
      { name: 'head', geo: 'sphere', size: [0.11, 0.11, 0.11], pos: [0, 0.33,  0], color: 'self'   }
    ],
    size: [0.20, 0.38, 0.20],          // 包围盒，仅给「需要整体高度」的调用点用
    castShadow: true,
    replaceWith: '真正的 Q 版人物（GLTF 走 src 字段）'
  });

  /* 环形跑道：**路面外观可换，路径不可换**。
     路径同时是棋子落点（trackAnchor）和 S3 走格动画的唯一来源，换外观时不要动 path。 */
  define('track', {
    label: '环形跑道',
    path: { half: 4.175, corner: 0.375 },     // 中心线圆角矩形；圆心 = half - corner
    surface: {
      width: 0.65,
      color: '#0b1119',
      roughness: 0.93,
      /* null = 纯色。斑马线 / 车道线走这里：
         { type:'stripes', period:1.4, duty:0.5, color:'#e8eef7' }
         period 是沿路径方向的重复长度（世界单位），不是像素 */
      pattern: null
    },
    /* 路缘：offset 正=外、负=内，相对中心线 */
    curbs: [
      { offset:  0.285, width: 0.06, color: '#3f5b86', opacity: 0.55 },
      { offset: -0.285, width: 0.06, color: '#3f5b86', opacity: 0.55 }
    ],
    /* 沿路径重复摆放的装饰，按弧长比例定位。S3 之后填路灯 / 护栏 / 里程牌 */
    decor: []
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

  // 唯一替换入口。换造型只改这里，调用点与 modelsFor 规则都不动。
  /* 一层深合并：{ring:{size:…}} 这种局部补丁不会把 ring 的 geo/topRatio 吃掉
     （浅合并曾导致换 cap 时丢掉 grow → 顶珠高度变 NaN）。数组（parts）仍整体替换。 */
  function isPlain(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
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

  // houses 0~5 → { tier, count, key }（v1 单参调用保持可用，landmark 默认 0）
  function modelsFor(houses, landmark, kind) {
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

  // 6 个「地产」视觉态展开（houses 0~5；landmark 恒 0，地标另行叠加）
  var VISUAL_STATES = Array.from({ length: 6 }, function (_, h) {
    var s = modelsFor(h);
    return Object.assign({ houses: h }, s, {
      model: s.key ? REGISTRY[s.key] : null
    });
  });

  return {
    TIERS: TIERS,
    LEVEL_MAX: LEVEL_MAX,
    LANDMARK_MAX: LANDMARK_MAX,
    REGISTRY: REGISTRY,
    VISUAL_STATES: VISUAL_STATES,
    Models: { get: get, register: register, partsOf: partsOf },
    modelsFor: modelsFor,
    crownLayers: crownLayers
  };
});
