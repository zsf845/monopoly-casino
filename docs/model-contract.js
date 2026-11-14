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
  define('token', {
    label: '棋子占位',
    /* 0.20 而非 0.13：跑道环宽 0.5，取 2/5 道宽；再细在手机竖屏（1 格≈28px）就只剩 4px 认不出 */
    geo: 'cyl', size: [0.20, 0.30, 0.20],
    color: '#e8e4da', castShadow: true,
    replaceWith: 'Q 版人物（GLTF 或手搓简化几何，S3 前定）'
  });

  // 唯一替换入口。换造型只改这里，调用点与 modelsFor 规则都不动。
  function register(key, desc) {
    if (!REGISTRY[key]) throw new Error('[MP3DModels] 未知 key: ' + key);
    REGISTRY[key] = Object.freeze(Object.assign({}, REGISTRY[key], desc, { key: key }));
    return REGISTRY[key];
  }

  function get(kind, level) {
    if (kind === 'token') return REGISTRY.token;
    if (kind !== 'house') throw new Error('[MP3DModels] 未知 kind: ' + kind);
    if (level === 'empty' || level === null || level === undefined) return null;
    var key = 'house.' + level;
    if (!REGISTRY[key]) throw new Error('[MP3DModels] 未知 level: ' + level);
    return REGISTRY[key];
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
    Models: { get: get, register: register },
    modelsFor: modelsFor
  };
});
