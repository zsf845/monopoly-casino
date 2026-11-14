/*
 * 3D 棋盘 · 模型契约（S0 数据层）
 * ---------------------------------------------------------------------------
 * 定位：骨架期最简模型注册表。只描述「是什么」，不描述「放哪、怎么合批」。
 *       后续要渲染得更精致，只改这张表（Models.register），调用点零改动。
 *
 * 规格（2026-11-14 用户拍板）：
 *   纯三档模型 low / mid / landmark，每档内用模型数量 1 和 2 表示。
 *   houses 0 → 空态；1,2 → low；3,4 → mid；5 → landmark。
 *   每档内：奇数 houses 摆 1 个，偶数摆 2 个（landmark 只有 5，落 1 个）。
 *   共 3 个模型资源 + 1 空态，展开 6 个视觉态。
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

  var TIERS = ['low', 'mid', 'landmark'];
  var REGISTRY = Object.create(null);

  function define(key, desc) {
    REGISTRY[key] = Object.freeze(Object.assign({ key: key }, desc));
  }

  // 格宽 1.0 为基准；size = [w, h, d]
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
  define('house.landmark', {
    label: '通用地标占位',
    geo: 'box', size: [0.38, 0.92, 0.38],
    color: '#e0b96a', castShadow: true,
    replaceWith: '8 个重点城市专属地标（桂林/丽江/哈尔滨/青岛/成都/苏州/广州/上海）'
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

  // 唯一替换入口。换造型只改这里，调用点与 modelsFor 规则都不动。
  function register(key, desc) {
    if (!REGISTRY[key]) throw new Error('[MP3DModels] 未知 key: ' + key);
    REGISTRY[key] = Object.freeze(Object.assign({}, REGISTRY[key], desc, { key: key }));
    return REGISTRY[key];
  }

  function get(kind, level) {
    if (kind === 'token') return REGISTRY.token;
    if (kind === 'track') return REGISTRY.track;
    if (kind !== 'house') throw new Error('[MP3DModels] 未知 kind: ' + kind);
    if (level === 'empty' || level === null || level === undefined) return null;
    var key = 'house.' + level;
    if (!REGISTRY[key]) throw new Error('[MP3DModels] 未知 level: ' + level);
    return REGISTRY[key];
  }

  /* 把「单部件」和「复合部件」抹平成同一形状，渲染层只用这一个函数 */
  function partsOf(desc) {
    if (!desc) return [];
    if (desc.parts && desc.parts.length) return desc.parts;
    return [{ name: desc.key, geo: desc.geo, size: desc.size, pos: [0, 0, 0],
              color: desc.color, castShadow: desc.castShadow }];
  }

  // houses 0~5 → { tier, count, key }
  function modelsFor(houses) {
    var h = Math.max(0, Math.min(5, Math.trunc(Number(houses) || 0)));
    if (h === 0) return { tier: 'empty', count: 0, key: null };
    var tier = TIERS[Math.ceil(h / 2) - 1];
    return {
      tier: tier,
      count: h % 2 === 1 ? 1 : 2,
      key: 'house.' + tier
    };
  }

  // 6 个视觉态展开（决策记录 1.2 表的机器可读版）
  var VISUAL_STATES = Array.from({ length: 6 }, function (_, h) {
    var s = modelsFor(h);
    return Object.assign({ houses: h }, s, {
      model: s.key ? REGISTRY[s.key] : null
    });
  });

  return {
    TIERS: TIERS,
    REGISTRY: REGISTRY,
    VISUAL_STATES: VISUAL_STATES,
    Models: { get: get, register: register, partsOf: partsOf },
    modelsFor: modelsFor
  };
});
