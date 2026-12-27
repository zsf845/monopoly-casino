/* 契约回归（v2：houses=旅馆 / landmark=独立冠层 / 铁路公用=扩能单元）
 * node tools/regress-model-contract.js [--release-root 解包后的项目根目录]
 */
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--release-root' || !args[1].trim())) {
  throw new Error('用法: node tools/regress-model-contract.js [--release-root DIR]');
}
const assert = require('assert');
const M = require('../docs/model-contract.js');

let n = 0;
function ok(name, fn) { fn(); n++; console.log('  ok  ' + name); }

// 1) houses 0~5 → (tier, count)：5 是**旅馆**，不再是地标档
const EXPECT = [
  ['empty', 0], ['low', 1], ['low', 2],
  ['mid', 1], ['mid', 2], ['hotel', 1],
];
ok('houses 0~5 展开为 6 个视觉态（5 = hotel）', () => {
  EXPECT.forEach(([tier, count], h) => {
    const s = M.modelsFor(h);
    assert.strictEqual(s.tier, tier, `houses=${h} tier`);
    assert.strictEqual(s.count, count, `houses=${h} count`);
  });
});

ok('每档内数量恒为 1 或 2，档间规律一致', () => {
  for (const h of [1, 2, 3, 4]) {
    const c = M.modelsFor(h).count;
    assert.ok(c === 1 || c === 2, `houses=${h} count=${c}`);
  }
  assert.strictEqual(M.modelsFor(1).count, M.modelsFor(3).count, 'low/mid 首级一致');
  assert.strictEqual(M.modelsFor(2).count, M.modelsFor(4).count, 'low/mid 次级一致');
});

ok('模型资源只有 3 个房子档位，不随 houses 增加', () => {
  const houseKeys = Object.keys(M.REGISTRY).filter(k => k.startsWith('house.'));
  assert.deepStrictEqual(houseKeys.sort(), ['house.hotel', 'house.low', 'house.mid']);
  assert.strictEqual(M.TIERS.length, 3);
});

ok('越界 / 非法输入收敛到 0~5', () => {
  assert.deepStrictEqual(M.modelsFor(-3), {
    tier: 'empty', count: 0, key: null, crown: 0, crownBase: false, crownKey: null
  });
  assert.strictEqual(M.modelsFor(99).tier, 'hotel', '满级是旅馆，不是地标');
  assert.strictEqual(M.modelsFor(2.9).count, 2);
  assert.strictEqual(M.modelsFor('3').tier, 'mid');
  assert.strictEqual(M.modelsFor(undefined).tier, 'empty');
});

// 2) 规则冲突裁决：landmark 与 houses 正交
ok('landmark 与 houses 正交：旅馆 + 地标可以同时存在', () => {
  const s = M.modelsFor(5, 3);
  assert.strictEqual(s.tier, 'hotel', 'houses=5 恒为旅馆');
  assert.strictEqual(s.count, 1);
  assert.strictEqual(s.crown, 3, 'landmark 层数独立透传');
  assert.strictEqual(s.crownKey, 'crown');
  assert.strictEqual(s.crownBase, false, '有楼就不用基座');

  const bare = M.modelsFor(0, 2);
  assert.strictEqual(bare.tier, 'empty');
  assert.strictEqual(bare.crown, 2);
  assert.strictEqual(bare.crownBase, true, '空地立地标必须自带基座，否则冠层浮空');

  assert.strictEqual(M.modelsFor(3, 0).crown, 0);
  assert.strictEqual(M.modelsFor(3, -5).crown, 0, '负层数收敛到 0');
  assert.strictEqual(M.modelsFor(3, 999).crown, 30, '层数上限 30（防 2**n 溢出）');
});

ok('铁路 / 公用事业：houses 0~3 是扩能等级，不是房子', () => {
  for (const kind of ['railroad', 'utility']) {
    assert.strictEqual(M.modelsFor(0, 0, kind).tier, 'empty');
    for (let h = 1; h <= 3; h++) {
      const s = M.modelsFor(h, 0, kind);
      assert.strictEqual(s.tier, 'station', `${kind} houses=${h} 应为 station`);
      assert.strictEqual(s.count, h, '单元数 = 等级');
    }
    assert.strictEqual(M.modelsFor(5, 0, kind).count, 3, '等级上限 3');
    assert.strictEqual(M.modelsFor(2, 2, kind).crown, 2, '铁路地标封顶 2 层由引擎管，契约照收');
  }
  assert.strictEqual(M.LEVEL_MAX.property, 5);
  assert.strictEqual(M.LEVEL_MAX.railroad, 3);
});

// 3) 冠层：层数 → 一串单元
ok('crownLayers：0 层不出单元，1~3 层逐环，4 层起顶珠长高', () => {
  assert.deepStrictEqual(M.crownLayers(0), []);
  assert.strictEqual(M.crownLayers(1).length, 2, '1 环 + 顶珠');
  assert.strictEqual(M.crownLayers(2).length, 3);
  assert.strictEqual(M.crownLayers(3).length, 4);

  const at = (lv) => M.crownLayers(lv);
  const capOf = (lv) => { const a = at(lv); return a[a.length - 1]; };
  assert.strictEqual(at(4).length, at(3).length, '4 层不再加环');
  assert.ok(capOf(4).size[1] > capOf(3).size[1], '超上限后顶珠变高');
  assert.ok(capOf(9).size[1] > capOf(4).size[1], '层数越多顶珠越高');
  assert.ok(capOf(30).size[1] <= capOf(3).size[1] * M.REGISTRY.crown.cap.growMax + 1e-9, '顶珠有封顶');

  // 逐层收缩 + y 单调递增，保证叠得上去不悬空
  const l3 = at(3);
  for (let i = 1; i < 3; i++) assert.ok(l3[i].size[0] < l3[i - 1].size[0], '环逐层收缩');
  for (let i = 1; i < l3.length; i++) assert.ok(l3[i].y > l3[i - 1].y, 'y 单调递增');
  const bottom = l3[0].y - l3[0].size[1] / 2;
  assert.ok(Math.abs(bottom - (M.REGISTRY.crown.gap)) < 1e-9, '底环与楼顶之间只留 gap');
});

ok('crownLayers：空地立地标先摆基座，基座顶面 = 第一环底', () => {
  const a = M.crownLayers(2, { base: true });
  const base = a[0];
  assert.strictEqual(base.size[1], M.REGISTRY.crown.base.size[1]);
  assert.strictEqual(a.length, M.crownLayers(2).length + 1);
  const firstRing = a[1];
  assert.ok(Math.abs((base.y + base.size[1] / 2 + M.REGISTRY.crown.gap + firstRing.size[1] / 2) - firstRing.y) < 1e-9,
    '环必须踩在基座顶面上');
});

// 4) 核心验收：替换模型只改注册表，调用点与规则零改动
ok('替换占位体：只调 register，调用点与 modelsFor 结果不变', () => {
  const before = M.Models.get('house', 'mid');
  assert.strictEqual(before.geo, 'box');

  const statesBefore = M.VISUAL_STATES.map(s => `${s.tier}:${s.count}`).join('|');
  M.Models.register('house.mid', {
    geo: 'gltf', src: 'models/mid-tower.glb', label: '精致高楼'
  });
  const after = M.Models.get('house', 'mid');   // 同一个调用点
  assert.strictEqual(after.geo, 'gltf');
  assert.strictEqual(after.src, 'models/mid-tower.glb');
  assert.strictEqual(after.size[1], 0.68, '未覆盖的字段保留');

  assert.strictEqual(M.modelsFor(3).tier, 'mid', '规则不受模型替换影响');
  assert.strictEqual(M.modelsFor(4).count, 2, '数量不受模型替换影响');
  assert.strictEqual(
    M.VISUAL_STATES.map(s => `${s.tier}:${s.count}`).join('|'),
    statesBefore,
    '6 态表不受影响'
  );
  assert.throws(() => M.Models.register('house.nope', {}), /未知 key/);
});

ok('替换冠层：换色 / 换环数只改 register，层数规则跟着走', () => {
  M.Models.register('crown', { ringsMax: 5, ring: { size: [0.4, 0.06, 0.4], color: '#7bd' } });
  const a = M.crownLayers(5);
  assert.strictEqual(a.length, 6, '5 环 + 顶珠');
  assert.strictEqual(a[0].color, '#7bd');
  assert.strictEqual(a[0].size[0], 0.4);
  M.Models.register('crown', { ringsMax: 3, ring: { size: [0.30, 0.055, 0.30], color: '#f2c85c' } });  // 还原
});

ok('替换冠层形状：geo 逐层透传，局部补丁不吞掉 topRatio / grow', () => {
  const orig = M.REGISTRY.crown;

  /* 只给 ring / cap 换形状，其余字段一个都不重写 */
  M.Models.register('crown', { ring: { geo: 'torus' }, cap: { geo: 'sphere' } });
  const a = M.crownLayers(3);
  assert.strictEqual(a[0].geo, 'torus', 'ring 换圆环');
  assert.strictEqual(a[a.length - 1].geo, 'sphere', 'cap 换球');
  assert.strictEqual(a[0].topRatio, 0.84, '深合并保留 topRatio');
  assert.ok(a.every(x => Number.isFinite(x.y) && x.size.every(Number.isFinite)),
    '换 cap 不得丢 grow → 顶珠 y / 高度不能是 NaN');

  /* 基座也能换形状，且 part 名可分辨（渲染层按 part 分组，不靠索引） */
  M.Models.register('crown', { base: { geo: 'box' } });
  const b = M.crownLayers(1, { base: true });
  assert.strictEqual(b[0].part, 'base');
  assert.strictEqual(b[0].geo, 'box');

  /* 层数不变：换形状不影响「几环 + 顶珠」 */
  assert.strictEqual(M.crownLayers(3).length, 4, '形状与层数解耦');

  /* 还原：只补回形状字段，尺寸/颜色由深合并保留 */
  M.Models.register('crown', { ring: { geo: 'cyl' }, cap: { geo: 'cyl' }, base: { geo: 'cyl' } });
  assert.strictEqual(M.REGISTRY.crown.ring.size[0], orig.ring.size[0], '还原后尺寸未被吃掉');
});

ok('register 深合并：对象合并、数组整体替换（parts 不按索引拼接）', () => {
  const orig = M.Models.get('house', 'hotel');
  M.Models.register('house.hotel', { parts: [{ name: 'only', geo: 'box', size: [0.2, 0.2, 0.2], pos: [0, 0.1, 0], color: '#fff' }] });
  assert.strictEqual(M.Models.get('house', 'hotel').parts.length, 1, 'parts 是整体替换');
  assert.strictEqual(M.Models.get('house', 'hotel').size[1], orig.size[1], '对象字段仍保留');
  M.Models.register('house.hotel', { parts: orig.parts });   // 还原
  assert.strictEqual(M.Models.get('house', 'hotel').parts.length, 2);
});

ok('VISUAL_STATES 与 modelsFor 一致且 6 项', () => {
  assert.strictEqual(M.VISUAL_STATES.length, 6);
  M.VISUAL_STATES.forEach((v, h) => {
    assert.strictEqual(v.houses, h);
    const s = M.modelsFor(h);
    assert.strictEqual(v.tier, s.tier);
    assert.strictEqual(v.count, s.count);
    assert.strictEqual(!!v.model, !!s.key);
  });
  assert.strictEqual(M.VISUAL_STATES[5].model.key, 'house.hotel');
});

ok('Models.get：token / track / scene / crown / station / dice / diceTray 都可取，未知输入报错', () => {
  assert.strictEqual(M.Models.get('token').key, 'token');
  assert.strictEqual(M.Models.get('track').key, 'track');
  assert.strictEqual(M.Models.get('scene').key, 'scene');
  assert.strictEqual(M.Models.get('crown').key, 'crown');
  assert.strictEqual(M.Models.get('station').key, 'station');
  assert.strictEqual(M.Models.get('dice').key, 'dice');
  assert.strictEqual(M.Models.get('diceTray').key, 'diceTray');
  assert.strictEqual(M.Models.get('house', 'empty'), null);
  assert.strictEqual(M.Models.get('house', 'low').label, '低层小屋');
  assert.strictEqual(M.Models.get('house', 'hotel').geo, 'composite');
  assert.throws(() => M.Models.get('house', 'tower'), /未知 level/);
  assert.throws(() => M.Models.get('house', 'landmark'), /未知 level/);   // v1 的档位名已不存在
  assert.throws(() => M.Models.get('diceX'), /未知 kind/);
});

ok('track：4 条直路拓扑，圆角环 path 已删；换路面不动拓扑', () => {
  const t0 = M.Models.get('track');
  assert.strictEqual(t0.straightTiles, 9);
  assert.strictEqual(t0.corners, 'street', '拐角是街口，不铺沥青');
  assert.strictEqual(t0.path, undefined, 'v1 的环形 path 已删除（页面早已不读）');
  assert.strictEqual(t0.surface, undefined, 'v1 的 surface/curbs/decor 已换成扁平字段');

  M.Models.register('track', { width: 0.62, color: '#2f3a49' });
  const t1 = M.Models.get('track');
  assert.strictEqual(t1.width, 0.62);
  assert.strictEqual(t1.straightTiles, 9, '换路宽不得改拓扑');
  assert.strictEqual(t1.laneLen, t0.laneLen, '深合并保留未覆盖字段');
  assert.strictEqual(t1.yOffset, t0.yOffset);
  M.Models.register('track', { width: 0.54, color: '#121822' });   // 还原
});

ok('scene：名称卡 / 广场 / 泊位参数全在契约，局部补丁不吞同层字段', () => {
  const s0 = M.Models.get('scene');
  assert.strictEqual(s0.band.d, 0.28);
  assert.strictEqual(s0.berth.road.capW, 0.72);
  assert.strictEqual(s0.nameText.cellW, 256);
  M.Models.register('scene', { band: { inset: 0.12 }, nameText: { size: 60 } });
  const s1 = M.Models.get('scene');
  assert.strictEqual(s1.band.inset, 0.12);
  assert.strictEqual(s1.band.w, 0.88, '同层未覆盖字段保留');
  assert.strictEqual(s1.nameText.size, 60);
  assert.strictEqual(s1.nameText.cellW, 256, '同层未覆盖字段保留');
  assert.strictEqual(s1.plaza.step, 0.75, '其它顶层块不受影响');
  M.Models.register('scene', { band: { inset: 0.08 }, nameText: { size: 54 } });  // 还原
});

ok('契约默认值满足 1.55 进深预算：路 / 楼 / 门牌零重叠', () => {
  const U = 1, CORNER = 1.55;              // 与预览页 L187 的棋盘拓扑一致
  const t = M.Models.get('track'), s = M.Models.get('scene');
  const W = CORNER * 2 + t.straightTiles * U, HALF = W / 2, INNER = HALF - CORNER;
  const roadIn = INNER + t.gap, roadOut = roadIn + t.width;
  const front = roadOut + t.houseGap;
  const bandC = HALF - s.band.inset - s.band.d / 2;
  const bandLo = bandC - s.band.d / 2, bandHi = bandC + s.band.d / 2;
  assert.ok(Math.abs(t.straightTiles * U / 2 - INNER) < 1e-9, '直路半长必须止于角格内侧面');
  assert.ok(roadIn > INNER && roadOut < front, '沥青 → 建筑顺序');
  assert.ok(front < bandLo, '建筑前脸在门牌内侧');
  assert.ok(bandHi < HALF, '门牌不越棋盘外沿');
  const hotelDepth = M.Models.get('house', 'hotel').size[2];
  assert.ok(front + hotelDepth < bandLo, '最深的旅馆也不能压住门牌');
  assert.ok(Math.abs((bandLo - front - hotelDepth) - 0.07) < 1e-9, '当前余量 0.07 是硬预算');
});

ok('partsOf：单部件与复合部件抹平成同一形状（pos = 部件中心）', () => {
  const single = M.Models.partsOf({ key: 'x', geo: 'box', size: [1, 2, 3], color: '#fff' });
  assert.strictEqual(single.length, 1);
  assert.deepStrictEqual(single[0].pos, [0, 1, 0], '单部件中心抬高到 size[1]/2，底面贴地');
  assert.strictEqual(single[0].size[1], 2);

  const hotel = M.Models.partsOf(M.Models.get('house', 'hotel'));
  assert.strictEqual(hotel.length, 2, '旅馆 = 主体 + 红顶');
  let prevTop = 0;
  for (const p of hotel) {
    assert.ok(p.pos[1] - p.size[1] / 2 >= prevTop - 1e-9, '部件不重叠、自下而上');
    prevTop = p.pos[1] + p.size[1] / 2;
  }
  assert.ok(Math.abs(prevTop - M.Models.get('house', 'hotel').size[1]) < 1e-9,
    '包围盒高度 = 部件叠高（冠层要踩在它上面）');

  const tok = M.Models.partsOf(M.Models.get('token'));
  assert.ok(tok.length >= 2, '复合至少 2 个 part');
  for (const p of tok) {
    assert.ok(p.geo && Array.isArray(p.size) && Array.isArray(p.pos), 'part 结构完整');
    assert.ok(p.size.every(v => v > 0), '尺寸必须为正');
  }
  assert.deepStrictEqual(M.Models.partsOf(null), []);
});

ok('token：复合造型可整体替换，调用点与 partsOf 形态不变', () => {
  const origTok = M.Models.get('token');
  assert.strictEqual(M.Models.partsOf(origTok).length, 3);
  M.Models.register('token', {
    geo: 'composite',
    parts: [
      { geo: 'cyl', size: [.2, .05, .2], pos: [0, .025, 0], color: '#fff' },
      { geo: 'box', size: [.14, .3, .14], pos: [0, .2, 0], color: 'self' }
    ]
  });
  const after = M.Models.partsOf(M.Models.get('token'));
  assert.strictEqual(after.length, 2);
  assert.strictEqual(after[1].geo, 'box');
  assert.strictEqual(after[1].color, 'self', 'self = 吃实例色（玩家色）');
  M.Models.register('token', { geo: origTok.geo, parts: origTok.parts });  // 还原
});

ok('token GLB + 骨骼动画 + 贴地光晕：契约完整（无立体底座）且支持深合并', () => {
  const t = M.Models.get('token');
  assert.strictEqual(t.src, 'assets/tokens/doujie.glb');
  assert.ok(t.scale > 0, '展示缩放必须为正');
  assert.ok(Array.isArray(t.animations) && t.animations.includes('idle') && t.animations.includes('run'),
    '契约须声明 idle 与 run 骨骼动画片段');
  assert.strictEqual(t.pedestal, undefined, '已去掉立体棋子圆盘底座');
  assert.ok(t.aura && t.aura.radius > 0 && t.aura.opacity > 0 && t.aura.opacity <= 1,
    '贴地光晕半径与透明度合法');
  assert.ok(t.aura.yLift >= 0.001 && t.aura.yLift <= 0.005, '贴地微抬 0.001~0.005 防 z-fighting');
  assert.strictEqual(t.aura.color, 'self', '贴地光晕吃玩家专属色');
  assert.ok(t.size[0] <= 0.34 + 1e-9, '棋子包围盒宽不得超过角格 standStep=0.34');
  assert.strictEqual(M.Models.partsOf(t).length, 3, '保留 parts 作为加载中/失败占位兜底');

  const origOp = t.aura.opacity;
  M.Models.register('token', { aura: { opacity: 0.5 } });
  const t2 = M.Models.get('token');
  assert.strictEqual(t2.aura.opacity, 0.5);
  assert.strictEqual(t2.aura.radius, t.aura.radius, '深合并保留 aura.radius');
  assert.strictEqual(t2.src, 'assets/tokens/doujie.glb', '深合并保留 src');
  M.Models.register('token', { aura: { opacity: origOp } });  // 还原
});

ok('22 个地产格按八地段和五级共享 40 个单地块模型', () => {
  const fs = require('fs');
  const path = require('path');
  const { BOARD } = require('../src/board');
  const live = require('../public/board3d/model-contract');
  for (const contract of [M, live]) {
    const lots = BOARD.filter(t => t.type === 'property');
    const sources = new Set();
    assert.strictEqual(lots.length, 22);
    for (const tile of lots) {
      assert.deepStrictEqual(contract.modelsFor(0, 2, tile.type, tile.group), contract.modelsFor(0, 2));
      for (let level = 1; level <= 5; level++) {
        const state = contract.modelsFor(level, 2, tile.type, tile.group);
        assert.strictEqual(state.key, 'district.' + tile.group + '.' + level);
        assert.strictEqual(state.count, 1);
        assert.strictEqual(state.crown, 2);
        const desc = contract.Models.get(state.key);
        assert.strictEqual(desc.size[0], 0.75);
        assert.strictEqual(desc.size[2], 0.54375);
        sources.add(desc.src);
        sources.add(desc.src);
      }
    }
    assert.strictEqual(sources.size, 40);
    assert.strictEqual(contract.modelsFor(1, 0, 'property', 'unknown').key, 'house.low');
    assert.strictEqual(contract.modelsFor(1, 0, 'railroad', 'brown').key, 'station');
    assert.strictEqual(contract.modelsFor(2, 0, 'utility', 'green').count, 2);
  }
});

ok('token.doujie 与 token.naiwa 双角色契约完整（无立体底座，文件就位且无 t01-pawn.glb 残留）', () => {
  const fs = require('fs');
  const path = require('path');
  const live = require('../public/board3d/model-contract');
  assert.ok(!fs.existsSync(path.resolve(__dirname, '../public/board3d/assets/t01-pawn.glb')),
    '禁止残留旧 t01-pawn.glb 文件名');
  for (const contract of [M, live]) {
    const dj = contract.Models.get('token.doujie');
    const nw = contract.Models.get('token.naiwa');
    assert.strictEqual(dj.label, '豆姐');
    assert.strictEqual(dj.src, './assets/tokens/doujie.glb');
    assert.strictEqual(dj.pedestal, undefined);
    assert.ok(dj.aura && dj.aura.color === 'self' && dj.size[0] <= 0.34);
    const djAbs = path.resolve(__dirname, '../public/board3d', dj.src);
    if (fs.existsSync(path.dirname(djAbs))) {
      // 本地有 assets 目录时才要求文件在磁盘上；纯净沙箱走 COS，不因缺副本失败
      if (fs.readdirSync(path.dirname(djAbs)).some(n => n.endsWith('.glb'))) {
        assert.ok(fs.existsSync(djAbs), dj.src);
      }
    }

    assert.strictEqual(nw.label, '奶蛙');
    assert.strictEqual(nw.src, './assets/tokens/naiwa.glb');
    assert.strictEqual(nw.scale, 1.234);
    assert.strictEqual(nw.codec, 'draco');
    assert.deepStrictEqual(nw.animations, ['idle', 'run', 'laugh']);
    assert.strictEqual(nw.idleClip, 'idle');
    assert.strictEqual(nw.runClip, 'run');
    assert.strictEqual(nw.laughClip, 'laugh');
    assert.strictEqual(nw.pedestal, undefined);
    assert.ok(nw.size[1] >= 0.575 && nw.size[1] <= 0.585, '奶蛙身高应为 ~0.58m');
    assert.ok(nw.size[0] <= 0.44, '奶蛙宽需适配道路宽度与双人列距');
    const cornerStep = contract.Models.get('scene').berth.corner.standStep;
    assert.ok((nw.size[0] + dj.size[0]) / 2 <= cornerStep + 1e-9, '奶蛙+豆姐拐角并立不穿模');
    assert.ok(nw.aura && nw.aura.color === 'self' && nw.aura.radius === 0.24);
    const nwAbs = path.resolve(__dirname, '../public/board3d', nw.src);
    if (fs.existsSync(path.dirname(nwAbs)) && fs.readdirSync(path.dirname(nwAbs)).some(n => n.endsWith('.glb'))) {
      assert.ok(fs.existsSync(nwAbs), nw.src);
    }
  }
});

// 5) 骰子 + 骰盘（v2.3）：造型在契约，落点是规则
const part = (tray, name) => tray.parts.find(p => p.name === name);

ok('dice / diceTray：几何自洽 —— 骰子待在托面里，不压中心钮、不越盘沿', () => {
  const d = M.Models.get('dice'), t = M.Models.get('diceTray');
  assert.strictEqual(d.count, 2);
  assert.ok(d.size.every(v => v > 0), '尺寸必须为正');
  assert.ok(Math.abs(d.size[0] - d.size[1]) < 1e-9 && Math.abs(d.size[1] - d.size[2]) < 1e-9, '骰子是立方');
  assert.ok(d.round >= 0 && d.round < d.size[0] / 2, '圆角半径必须小于半棱长');
  assert.ok(d.material && d.material.clearcoat != null, '抛光清漆参数在契约里');
  assert.ok(d.face.rough && d.face.rough.pip > d.face.rough.face, '点漆比骰面哑光');

  const deck = part(t, 'deck'), hub = part(t, 'hub'), base = part(t, 'base');
  assert.ok(Math.abs(deck.pos[1] + deck.size[1] / 2 - t.deckY) < 1e-9, 'deckY 必须等于托面顶面');
  assert.ok(deck.size[0] < base.size[0], '托面比盘身小，才有内凹台阶');

  const inner = d.gap / 2 - d.size[0] / 2;      // 骰子内缘到盘心的距离
  assert.ok(inner > hub.size[0] / 2, `内缘 ${inner} 必须让开中心钮 ${hub.size[0] / 2}`);
  const outer = d.gap / 2 + d.size[0] / 2;      // 骰子外缘
  assert.ok(outer < deck.size[0] / 2, `外缘 ${outer} 必须落在托面 ${deck.size[0] / 2} 内`);

  assert.ok(t.parts.every(p => p.pos[1] + p.size[1] / 2 <= t.size[1] + 1e-9), '部件不越包围盒高度');
  assert.ok(t.size[0] / 2 < 4.5 - 0.5, '骰盘半径要给中央空地留出棋子泊位的余量');
});

ok('diceLayout：两枚对称落在托面上，count / 高度变化自动跟随', () => {
  const d = M.Models.get('dice'), t = M.Models.get('diceTray');
  const a = M.diceLayout();
  assert.strictEqual(a.length, 2);
  assert.ok(Math.abs(a[0].x + a[1].x) < 1e-12, '以盘心对称铺在 x 轴上');
  assert.ok(Math.abs(a[1].x - a[0].x - d.gap) < 1e-9, '中心距 = gap');
  const top = t.yOffset + t.deckY + d.lift;
  a.forEach(s => assert.ok(Math.abs(s.y - (top + d.size[1] / 2)) < 1e-9, '骰心 = 托面 + lift + 半高'));
  assert.ok(Math.abs(a[0].z) < 1e-12 && Math.abs(a[1].z) < 1e-12, '两枚同一排（z=0）');

  M.Models.register('dice', { count: 3, size: [1, 1, 1] });
  const b = M.diceLayout();
  assert.strictEqual(b.length, 3);
  assert.ok(Math.abs(b[0].x + b[2].x) < 1e-12, '3 枚也居中');
  assert.ok(Math.abs(b[1].y - (top + 0.5)) < 1e-9, '半高跟着 size 走');
  M.Models.register('dice', { count: 2, size: [0.86, 0.86, 0.86] });   // 还原
  assert.strictEqual(M.diceLayout().length, 2);
});

ok('替换骰子 / 骰盘：只调 register，落点规则与 partsOf 形态不变', () => {
  const d0 = M.Models.get('dice'), t0 = M.Models.get('diceTray');
  const trayParts = M.Models.partsOf(t0).length;

  /* 换骰子造型（模拟美术骰）+ 换盘厚 */
  M.Models.register('dice', { geo: 'sphere', size: [0.9, 0.9, 0.9] });
  M.Models.register('diceTray', { deckY: 0.22 });
  const d1 = M.Models.get('dice'), t1 = M.Models.get('diceTray');
  assert.strictEqual(d1.geo, 'sphere');
  assert.strictEqual(d1.face.px, 1024, '深合并保留未覆盖的点数参数（v2.5 贴图提到 1024）');
  assert.strictEqual(t1.parts.length, trayParts, '盘厚变化不动部件表');
  assert.ok(Math.abs(M.diceLayout()[0].y - (t1.yOffset + 0.22 + d1.lift + 0.45)) < 1e-9, '抬盘 → 骰子跟着抬高');

  /* 换部件表（木纹盘 + 单层托面）也不影响调用形态 */
  M.Models.register('diceTray', { parts: [
    { name: 'base', geo: 'cyl', size: [3.0, 0.2, 3.0], pos: [0, 0.1, 0], color: '#7a5230' }
  ] });
  const t2 = M.Models.get('diceTray');
  assert.strictEqual(M.Models.partsOf(t2).length, 1);
  assert.strictEqual(t2.size[0], 3.24, '未覆盖的包围盒保留');

  M.Models.register('dice', { geo: d0.geo, size: d0.size, count: d0.count });
  M.Models.register('diceTray', { deckY: t0.deckY, parts: t0.parts });   // 还原
  assert.strictEqual(M.Models.get('dice').geo, 'box');
  assert.strictEqual(M.Models.partsOf(M.Models.get('diceTray')).length, trayParts);
});

// 6) 归属头像牌（v2.12）：参数在契约，安全倾角由「不能钻进底座」反算
const BAND_TOP_FLOOR = 0.62;   // TILE_TOP = 底座厚 0.44 + 地块厚 0.18，属结构性常量
const BASE_TOP = 0.44;

ok('owner：尺寸/倾角/净空在契约，默认参数必须露出底座', () => {
  const o = M.Models.get('owner'), s = M.Models.get('scene');
  assert.strictEqual(o.size, 0.46);
  assert.strictEqual(o.tilt, 65);
  assert.ok(o.clearance > 0, '净空必须为正，否则牌底边正好压在底座顶面上仍会被切');

  /* 底边 y = TILE_TOP + band.h − size·cos(tilt)，必须 ≥ 底座顶面 + clearance */
  const room = BAND_TOP_FLOOR + s.band.h - BASE_TOP - o.clearance;
  const bottom = BAND_TOP_FLOOR + s.band.h - o.size * Math.cos(o.tilt * Math.PI / 180);
  assert.ok(bottom >= BASE_TOP + o.clearance - 1e-9,
    `牌底边 ${bottom.toFixed(3)} 必须 ≥ ${(BASE_TOP + o.clearance).toFixed(3)}`);
  assert.ok(room < o.size, '默认处在「必须靠倾角才露得出」的区间，说明倾角不是摆设');

  const minTilt = Math.acos(room / o.size) * 180 / Math.PI;
  assert.ok(o.tilt > minTilt, `契约倾角 ${o.tilt}° 必须大于安全下限 ${minTilt.toFixed(1)}°`);
});

ok('owner：只改 size 时，安全下限必须超过 65°（渲染层要能发现并抬角）', () => {
  const s = M.Models.get('scene');
  const orig = M.Models.get('owner');
  M.Models.register('owner', { size: 0.90 });          // 不动 tilt
  const o = M.Models.get('owner');
  assert.strictEqual(o.size, 0.90);
  assert.strictEqual(o.tilt, 65, '深合并保留 tilt');
  assert.strictEqual(o.clearance, orig.clearance, '深合并保留 clearance');

  const room = BAND_TOP_FLOOR + s.band.h - BASE_TOP - o.clearance;
  const minTilt = Math.acos(Math.min(1, room / o.size)) * 180 / Math.PI;
  assert.ok(minTilt > o.tilt,
    `0.9 的牌在 65° 下底边只有 ${(BAND_TOP_FLOOR + s.band.h - o.size * Math.cos(Math.PI / 3)).toFixed(3)}，必须抬角`);

  M.Models.register('owner', { size: 0.46 });            // 还原
  assert.strictEqual(M.Models.get('owner').size, 0.46);
});

// 7) 拐角小景（v2.8）：四个 key 都在契约，parts 可整体替换
ok('corner.*：四座角景可替换，占地 / 高度 / 基本体都受约束', () => {
  const KEYS = ['corner.go', 'corner.jail', 'corner.fun', 'corner.toJail'];
  const GEOS = ['box', 'cyl', 'cone', 'sphere', 'torus'];
  for (const k of KEYS) {
    const d = M.Models.get(k);
    assert.strictEqual(d.geo, 'composite', `${k} 必须是复合造型`);
    assert.ok(Array.isArray(d.parts) && d.parts.length > 0, `${k} 要有 parts`);
    assert.strictEqual(M.Models.partsOf(d).length, d.parts.length, `${k} partsOf 不得丢部件`);
    /* 角格 1.55²，小景占地 ≤0.76² 才有地方站棋子；高度 ≤0.98 不挡对角门牌 */
    assert.ok(d.size[0] <= 0.76 + 1e-9 && d.size[2] <= 0.76 + 1e-9, `${k} 占地超 0.76²`);
    assert.ok(d.size[1] <= 0.98 + 1e-9, `${k} 高度超 0.98`);
    for (const p of M.Models.partsOf(d)) {
      assert.ok(GEOS.includes(p.geo), `${k}.${p.name} geo=${p.geo} 不在渲染层支持列表`);
      assert.ok(p.size.every(v => v > 0), `${k}.${p.name} 尺寸必须为正`);
    }
  }

  /* 只换 parts：整体替换，未覆盖的包围盒保留（渲染层调用点零改动） */
  const orig = M.Models.get('corner.go');
  M.Models.register('corner.go', { parts: [
    { name: 'only', geo: 'box', size: [0.5, 0.5, 0.5], pos: [0, 0.25, 0], color: '#fff' }
  ] });
  const g1 = M.Models.get('corner.go');
  assert.strictEqual(g1.parts.length, 1, 'parts 是整体替换，不按索引拼接');
  assert.strictEqual(g1.size[1], orig.size[1], '未覆盖的包围盒保留');
  M.Models.register('corner.go', { parts: orig.parts });   // 还原
  assert.strictEqual(M.Models.get('corner.go').parts.length, orig.parts.length);
});

// 8) 两份副本：测试读 docs，线上加载 public —— 分叉就是「测试全绿但线上错」
ok('docs 与 public 两份契约字节级一致（防止只改一份）', () => {
  const fs = require('fs'), path = require('path');
  const docsBuf = fs.readFileSync(path.join(__dirname, '../docs/model-contract.js'));
  const pubBuf = fs.readFileSync(path.join(__dirname, '../public/board3d/model-contract.js'));
  assert.strictEqual(Buffer.compare(docsBuf, pubBuf), 0,
    'docs 与 public/board3d 的契约已分叉：改一份必须同步另一份（cp 即可）');
});

const skyManifest = M.skyStreetAssets().map(d => d.src).sort();
ok('浮岛天街 20 个独立条目，五档房屋进深落在步道与名称卡之间', () => {
  const ids = 'A01 A02 A03 A04 A05 A06 A07 A08 B01 B02 B03 B04 B05 C03 C04 C07 C08 C09 SunHalo TwinHalo';
  assert.deepStrictEqual(skyManifest, ids.split(' ').map(id => 'sky-street/' + id + '.glb'));
  for (let h = 1; h <= 5; h++) {
    const desc = M.Models.get('sky.B0' + h);
    assert.ok(desc.size.every(n => Number.isFinite(n) && n > 0));
    assert.ok(desc.size[0] < 1 && desc.size[2] < .57 && desc.castShadow);
  }
  assert.deepStrictEqual(require('../public/board3d/model-contract.js').skyStreetAssets(), M.skyStreetAssets());
});

// 9) 50 个原版 GLB 始终必需。浮岛天街可整体省略，出现任一件就必须齐套。
let releaseCount = 0;
ok('50 个 GLB 资产清单唯一，且全部走 glb-assets 统一解析', () => {
  const fs = require('fs'), path = require('path');
  const b3dDir = path.join(__dirname, '../public/board3d');
  const modelAssets = M.listModelAssets();
  assert.strictEqual(modelAssets.length, 42, `listModelAssets 应有 42 项（40 地段 + 2 角色），实得 ${modelAssets.length}`);

  const bodySrc = fs.readFileSync(path.join(b3dDir, 'board-body.js'), 'utf8');
  const mBody = bodySrc.match(/BOARD_BODY_ASSET\s*=\s*['"]([^'"]+)['"]/);
  assert.ok(mBody, 'board-body.js 必须导出 BOARD_BODY_ASSET');

  const facSrc = fs.readFileSync(path.join(b3dDir, 'facility-assets.js'), 'utf8');
  const facIds = [...facSrc.matchAll(/\{\s*index:\s*\d+\s*,\s*id:\s*'([^']+)'/g)].map(m => `facilities/${m[1].toLowerCase()}.glb`);
  assert.strictEqual(facIds.length, 7, `facility-assets.js 应有 7 座设施，实得 ${facIds.length}`);

  const manifest = [...new Set([mBody[1], ...modelAssets, ...facIds])].sort();
  assert.strictEqual(manifest.length, 50, `总清单应为 50 个唯一 GLB，实得 ${manifest.length}`);

  const release = args.length > 0;
  const root = release ? path.resolve(args[1]) : path.join(b3dDir, 'assets');
  const prefix = release ? 'public/board3d/assets/' : '';
  const disk = [];
  if (fs.existsSync(root)) {
    (function walk(dir) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (/\.glb$/i.test(ent.name)) disk.push(path.relative(root, full).replace(/\\/g, '/'));
      }
    })(root);
  }
  disk.sort();
  const withSky = skyManifest.some(f => disk.includes(prefix + f));
  const expected = (withSky ? manifest.concat(skyManifest) : manifest).map(f => prefix + f);
  releaseCount = expected.length;
  if (!release && !disk.length) {
    console.warn('未找到本地 GLB，跳过磁盘比对。');
  } else {
    const errors = [];
    for (const file of expected) {
      if (!disk.includes(file)) {
        errors.push('缺少 ' + file);
      } else if (release) {
        const data = fs.readFileSync(path.join(root, file));
        if (data.length < 20 || data.toString('ascii', 0, 4) !== 'glTF' ||
            data.readUInt32LE(4) !== 2 || data.readUInt32LE(8) !== data.length) {
          errors.push('GLB 文件头或长度异常 ' + file);
        }
      }
    }
    for (const file of disk) if (!expected.includes(file)) errors.push('多余 ' + file);
    if (errors.length) throw new Error(root + '\n' + errors.join('\n'));
  }

  const glbHelpersSrc = fs.readFileSync(path.join(b3dDir, 'glb-assets.js'), 'utf8');
  for (const sym of ['COS_ASSET_BASE', 'LOCAL_ASSET_BASE', 'resolveAssetUrl', 'fetchGlbBuffer', 'collectAllGlbAssets']) {
    assert.ok(glbHelpersSrc.includes(sym), `glb-assets.js 缺少导出 ${sym}`);
  }
  assert.ok(glbHelpersSrc.includes("source: 'auto-local'"), '无覆盖时必须同源 auto-local');
  assert.ok(!glbHelpersSrc.includes("source: 'auto-cos'"), '线上不再默认 auto-cos');
  assert.ok(glbHelpersSrc.includes('monopoly-1553563319.cos.ap-guangzhou.myqcloud.com/assets/'), 'COS 桶地址保留');
  for (const f of ['board-body.js', 'district-assets.js', 'facility-assets.js', 'sky-street.js', 'view3d.js']) {
    const code = fs.readFileSync(path.join(b3dDir, f), 'utf8');
    assert.ok(!code.includes("new URL('./assets/"), `${f} 禁止硬编码拼接 ./assets/`);
    assert.ok(/glb-assets\.js/.test(code), `${f} 必须经 glb-assets.js 统一解析`);
  }
});

console.log(`\nregress-model-contract: ${n} 项全部通过`);
console.log(args.length ? `发布目录 GLB 清单与文件头检查通过 ${releaseCount}/${releaseCount}` :
  '仅契约回归，未验证发布目录。发布前请加 --release-root DIR');
