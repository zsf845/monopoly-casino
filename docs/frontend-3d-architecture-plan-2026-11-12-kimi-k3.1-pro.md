# 方案 B · Three.js 正交等距 2.5D 架构与开发计划

> **生成模型**：`Kimi K3.1 Pro` · WorkBuddy Agent 模式 · 2026-11-12
> 标注来源：客户端模型选择器显示为 Kimi K3.1 Pro（2026-11-12 21:50 用户确认）。
> 会话记录内的 `model` 字段是路由别名（记录为 `deepseek-v4.1-flash`），**不作为模型依据**。
> 文中体积 / 行号 / 依赖关系均为当场实测（three r180 构建产物已实际下载量过），非模型记忆推断。

> 2026-11-12 · 方案设计文档（**未改任何代码**）
> 决策：采用「方案 B —— Three.js 正交等距」，`src/` 与游戏逻辑零改动
> 前置文档：`docs/frontend-3d-upgrade-analysis-2026-11-12-kimi-k3.1-pro.md`（参考作品拆解与三方案对比）

---

## 一、目标与非目标

### 目标

1. 棋盘从 CSS Grid 平面视图升级为**正交等距 2.5D**：有厚度、有光影、房屋立体、棋子有高度。
2. **`src/engine.js` / `src/board.js` / `src/poker.js` / `src/blackjack.js` 一行不改**；
   `server.js` 默认不改；仅在静态包实测需要时，单独评审一段预压缩路由（见 §14）。
3. 平面版（现在的 DOM 棋盘）**永远保留**，作为降级路径与 A/B 对照。
4. 手机（实际 `innerWidth ≈ 512px`）跑得动：动画目标 60 fps，低端设备至少保持可玩的 30 fps；静止时不持续渲染。

### 非目标（明确不做）

- 自由镜头 / 第一人称 / 碰撞体 / 路径寻路
- 后处理（bloom / 景深 / 动态模糊 / 体积光 / 平面反射）
- `.glb` / 贴图 / 字体图集 / 音频文件（继续全程序化）
- 3D 文字（`TextGeometry` + 字体图集）→ 一律 DOM 投影
- 常驻渲染循环 → 改「脏标记 + 按需渲染」
- 把画质偏好写进 localStorage（按项目规则，只走 URL 参数）

---

## 二、支撑架构的现状事实（全部实测）

| # | 事实 | 出处 | 对架构的影响 |
| --- | --- | --- | --- |
| 1 | `S` 是唯一数据源，`serialize()` **每次全量下发**（board / players / pending / listings / auction…） | `src/engine.js:615` | 渲染器只需实现 `onState(S)`，不需要增量协议 |
| 2 | `tileEls` **全项目只有 9 处引用**，且全在渲染块内（775/810/819/889/893/912/1000/7138） | `public/app.js` | 接缝极干净，不需要动业务代码 |
| 3 | 棋盘 11×11，**角格 1.55fr、边格 1fr**，总宽 12.1fr | `public/style.css:431` | 世界坐标必须支持非均匀格子，见 §5 |
| 4 | 走格节奏 `HOP_MS = 165`，逐格 `vpos` 推进 + `positionTokens()` | `public/app.js:11` | 3D 动画必须复用同一节奏，否则音效对不上 |
| 5 | `app.js` 381,179 B（gzip 116,729 B）；three r180 原始两文件 720,032 B（gzip 179,199 B） | 实测 | 原始包较大 → **必须懒加载**；最终单文件与压缩收益在阶段 1 实测 |
| 6 | `express.static` **没有压缩**；线上 WS 被降级为 polling，网关 15.87s 掐 GET | `server.js:54` | 首包体积 = 进桌延迟，见 §12/§13 |
| 7 | 棋盘中心 `#boardCenter` 是 DOM（logo + 骰子 + 奖池） | `public/index.html:175` | **整体保留**为屏幕空间 DOM，骰子与奖池逻辑零重写 |

---

## 三、总体架构

### 3.1 分层

```
┌─────────────────────────────────────────────────────────┐
│  app.js（7169 行，业务 UI：交易 / 资产 / 牌桌 / 聊天 / GM）│  ← 业务逻辑不变，仅接棋盘调用点
└───────────────────────┬─────────────────────────────────┘
                        │ BoardView.<method>()   （唯一接口）
┌───────────────────────▼─────────────────────────────────┐
│  render/index.js   适配层：选择实现、懒加载、错误兜底     │
└───────┬───────────────────────────────────┬─────────────┘
        │ ?view 缺省 / 无 WebGL / 加载失败        │ ?view=3d
┌───────▼─────────────┐             ┌───────▼──────────────────────┐
│  render/board2d.js  │             │  render/board3d.js           │
│  现有 335 行搬运     │             │  three r180 正交等距          │
│  DOM + CSS Grid     │             │  InstancedMesh + DOM 投影标签 │
└─────────────────────┘             └───────┬──────────────────────┘
                                            │ 动态 import()
                                  ┌─────────▼──────────┐
                                  │ vendor/three.*.min  │  720 KB / gzip 179 KB
                                  └────────────────────┘
```

### 3.2 目录

```
public/
  index.html               +  <div id="labelLayer">  （3D 模式下的文字层）
  app.js                   棋盘调用点改成 BoardView.*，业务分支保持原样
  style.css                +  #labelLayer / #glHost / boot 遮罩 约 80 行
  render/
    index.js       ~120 行  适配层（选择器 / 懒加载 / 兜底 / 生命周期）
    board2d.js     ~380 行  现有棋盘渲染原样搬入（唯一改动：导出成对象）
    board3d.js     ~1100 行 场景、实例化、动画、拾取
    geom.js        ~180 行  共用格序、格子坐标、相机 fit、投影、拾取换算（纯函数，可单测）
    quality.js     ~90 行   画质档位 + DPR / renderScale 限制
    labels.js      ~200 行  DOM 投影标签池（40 格 + 8 棋子 + 悬浮字）
  vendor/
    three-board.min.js      固定 r180 的单一自包含浏览器包，无二级 import
  scripts/
    build-three.mjs         一次性打包脚本；只生成 vendor，不重构现有前端
```

### 3.3 依赖规则（写进注释，Code Review 时对照）

1. `render/*` 只能通过 `onState(S)` 与注入的上下文读取 `S / myId / BOARD`，**不得修改**；可缓存最新快照用于重投影和 WebGL 恢复，但不得作为第二真相源。
2. `render/*` 只能通过注入的 `onTileClick(i)` 回到原 `clickTile(i)`；**不可以在内部** `socket.emit`。
3. `render/geom.js` 与 `quality.js` 必须是**纯函数 + 无 DOM**，供 `.workbuddy/sim/` 动态 import 做单测。
4. `board3d.js` 只能被 `index.js` 动态导入；`app.js` **不许**静态引用 `three`。
5. `app.js` 保持普通脚本，只动态导入 `render/index.js`；业务回调通过参数注入，避免循环依赖和新增全局状态。

---

## 四、渲染契约：`BoardView`

```js
const BoardView = {
  // ---- 生命周期 ----
  mount(hostEl, opts),        // hostEl = #boardWrap；建 canvas / 场景 / 标签层
  unmount(),                  // 释放 GPU 资源、解绑事件（切房间时调用）

  // ---- 状态 ----
  onState(S),                 // 唯一数据入口；内部做 per-tile 签名 diff
  setTurn(pid),               // 当前回合（高亮棋子）
  fit(),                      // 视口尺寸变化（替代 fitBoard）

  // ---- 动画（返回 Promise，app.js 决定是否 await）----
  moveToken(pid, path, teleport),   // 走格：逐格 165ms 弧线，与 HOP_MS 对齐
  flashTile(idx, kind),             // 'buy' | 'rent' | 'mortgage' | 'auction'
  popText(idx, text, cls),          // 收租 / 付款飘字（内部转屏幕坐标）

  // ---- 交互 ----
  pick(clientX, clientY),     // → tileIdx | null
  worldToScreen(pid),         // 棋子屏幕坐标（给 fxLayer 的 🍅 / 🌹 特效做原点）
  setMode('iso' | 'top'),     // 'top' = 正交俯视，退化成 2D 观感
  setQuality('low' | 'med' | 'high'),
  ready                       // Promise<void>，首帧编译完成
};
```

### 契约细则（踩坑点写在这，别靠记忆）

| 规则 | 原因 |
| --- | --- |
| `onState` **必须幂等**：同一份 `S` 连调 3 次不得产生任何视觉变化 | 服务端会因牌桌/拍卖重复广播 |
| `onState` **不得 throw**；内部 try/catch 并降级 | 一次异常会让整局白屏 |
| `moveToken` 期间到达的 `onState` 只更新数据、**不重建**正在动的棋子 | 与现有 `animating` Set 同语义 |
| `pick()` 找不到格子返回 `null`，不抛错 | `clickTile` 的调用方只做空判断 |
| 所有公开方法在 `mount()` 前调用必须**安全空转** | `app.js` 的初始化顺序不保证 |
| `worldToScreen` 必须返回 **CSS px**（不是 times-dpr） | `fxLayer` 是 CSS 定位 |

---

## 五、世界坐标与几何规格

原点在棋盘中心，X 向右、Z 向屏幕下方（俯视时），Y 向上。

### 5.1 格子尺寸（对齐 CSS 的 `1.55fr / 1fr`）

```js
const U = 1.0;          // 边格边长
const CORNER = 1.55;    // 角格边长（CSS 里是 1.55fr）
const W = CORNER * 2 + 9 * U;   // 12.1
const HALF = W / 2;             // 6.05
```

```js
// 1..11 的列/行起点（与 app.js gridPos 的 row/col 一一对应）
function edgeStart(k) {
  if (k === 1) return 0;
  if (k === 11) return CORNER + 9 * U;   // 10.55
  return CORNER + (k - 2) * U;
}
function edgeSize(k) { return (k === 1 || k === 11) ? CORNER : U; }

// tileIdx → 世界矩形（中心 + 半宽半深），左上行是 row=1
function tileRect(i) {
  const { row, col } = gridPos(i);       // 来自 geom.js 的共用实现，2D/3D 都调用它
  const sx = edgeStart(col), sz = edgeStart(row);
  const w = edgeSize(col), d = edgeSize(row);
  return { cx: sx + w / 2 - HALF, cz: sz + d / 2 - HALF, w, d };
}
```

> 阶段 0 把 `gridPos(i)` 从 `app.js:663` 原样移到 `geom.js`，2D 与 3D 共同引用；**不许保留两份实现**。
> 单元测试见 §16 的 `probe-3d-geom`。

### 5.2 垂直尺寸表

| 物件 | 规格 | 备注 |
| --- | --- | --- |
| 棋盘底板 | 12.1 × **0.36** × 12.1 盒体 | 上表面 y=0.36，所有内容坐在 y=0.36 上 |
| 地块体（tile body） | 高 **0.10**，平面尺寸 = 格子 - 0.04 内缩 | 实例化，40 个 |
| 街区色带 | 高 0.035，厚度 = 格子进深的 **14%**，贴棋盘内侧边 | 实例化，36 个（无角格） |
| 房子 | 0.20 × 0.20 × 0.20，一间一格，4 间沿色带方向等距排 | 0~4 级 |
| 旅馆 | 0.34 × 0.26 × 0.30（宽×高×深） | 5 级，占满整条带 |
| 铁路 / 公用「扩能」 | **不进 3D**，用 DOM 标签 `🚄2` / `⚡3` | 现有 `levelBadge()` 文案复用 |
| 地标柱 | 半径 0.09，高 `0.16 + 0.10 × min(layers, 5)`，顶部光环 | 超过 5 层用标签数字补 |
| 棋子 | 8 边柱 r=0.155、高 0.30，悬空 y=0.50（略高于地块） | 8 个实例 |
| 中心广场 | 9.0 × 9.0 平面，y=0.355（比底板低 0.005 防 z-fighting） | 上面贴 `#boardCenter` 的 DOM |

### 5.3 同格多棋子布局（与现有 `positionTokens` 一致）

现有逻辑：2 列 × N 行，偏移 `min(10px, 格宽×0.24)`。3D 版换算成世界单位：

```js
const cols = n <= 1 ? 1 : 2;
const rows = Math.ceil(n / cols);
const gap = Math.min(0.30, w * 0.48);   // 世界单位
// 每个棋子的 (dx, dz) 与 2D 完全同构，保证视觉排布一致
```

---

## 六、相机与投影

### 6.1 参数

| 参数 | 值 | 说明 |
| --- | --- | --- |
| 投影 | `OrthographicCamera` | 正交 = 远近同尺寸，桌游必须 |
| 方位角 AZIM | **0°**（正对棋盘下边） | 不转 45°，否则 11×11 变成菱形、`innerWidth 512` 上格子再小 29% |
| 俯角 ELEV | **58°**（可调 52~64°） | 太平看不出房屋体积，太陡接近平面 |
| 位置 | `(0, D·sin58°, D·cos58°)`，D=26 | 正交下 D 只影响裁剪，不影响大小 |
| 近/远裁剪 | 0.1 / 120 | 预留地标光柱高度 |
| 目标点 | `(0, 0.36, 0)` | 棋盘上表面 |
| 拖拽范围 | **首版锁定**；后续候选为方位 ±12°、缩放 1.0~1.7× | 先保证读盘与拾取可靠，再开放镜头手势 |

`D` 与俯角决定 Y/Z 分量：`sin58°=0.848`、`cos58°=0.530` → `(0, 22.05, 13.78)`。

### 6.2 `fit()`：唯一尺寸算法（替代 `fitBoard`）

不能靠猜焦距。做法是「把包围盒 8 个角投到相机空间，取极值」：

```js
function fit() {
  const aspect = hostW / hostH;                   // #boardWrap 的 CSS 尺寸
  // 1. 包围盒角点（含地标高度，留 1.2 的 y）
  const pts = boxCorners(HALF, 1.2, HALF);
  // 2. 世界 → 相机空间（不含投影）
  cam.updateMatrixWorld();
  let mx = 0, my = 0;
  for (const p of pts) {
    const c = p.clone().applyMatrix4(cam.matrixWorldInverse);
    mx = Math.max(mx, Math.abs(c.x));
    my = Math.max(my, Math.abs(c.y));
  }
  // 3. 谁先贴边谁决定缩放，再留 6% 余量
  const M = 1.06;
  let halfW, halfH;
  if (mx / my > aspect) { halfW = mx * M; halfH = halfW / aspect; }
  else                  { halfH = my * M; halfW = halfH * aspect; }
  cam.left = -halfW; cam.right = halfW; cam.top = halfH; cam.bottom = -halfH;
  cam.updateProjectionMatrix();
  labels.relayout();          // 相机一变，40 个地块标签与棋子标签按需重排
}
```

**关键推论**：`halfH ≈ 5.44` → 手机竖屏 `430px` 高的棋盘区里，1 世界单位 ≈ **39.5 px**，
正好等于现在 CSS 里边界格的 39px。**即 3D 版在手机上的格子像素尺寸与平面版相同，
文字不会更小。** 这条是 §8 敢用 DOM 标签的定量依据。

### 6.3 世界 ↔ 屏幕

```js
const v = new THREE.Vector3();
function worldToScreen(x, y, z) {          // → CSS px
  v.set(x, y, z).project(cam);
  return { x: (v.x * 0.5 + 0.5) * hostW, y: (-v.y * 0.5 + 0.5) * hostH };
}
function screenToWorld(px, py) {           // 反投影到 y = 0.36 平面
  const ndc = new THREE.Vector2((px / hostW) * 2 - 1, -(py / hostH) * 2 + 1);
  raycaster.setFromCamera(ndc, cam);
  return raycaster.ray.intersectPlane(PLANE_Y_036, new THREE.Vector3());
}
```

---

## 七、场景内容与 drawcall 预算

| 对象 | 实现 | 数量 | drawcall |
| --- | --- | --- | --- |
| 底板 + 边框 | `Mesh`（`BoxGeometry`） | 1 | 1 |
| 中心广场 | `Mesh`（`PlaneGeometry`） | 1 | 1 |
| 地块体 | `InstancedMesh<BoxGeometry>` + `instanceColor` | 40 | 1 |
| 街区色带 | `InstancedMesh<BoxGeometry>` + `instanceColor` | 36 | 1 |
| 归属描边 | `InstancedMesh<RingGeometry>`（4 边细条合并成一个几何） | 40 | 1 |
| 房屋 / 旅馆 | `InstancedMesh<BoxGeometry>`（含旅馆实例缩放） | ≤200 | 1 |
| 地标柱 | `InstancedMesh<CylinderGeometry>` | 40 | 1 |
| 棋子 | `InstancedMesh<CylinderGeometry(8段)>` + `instanceColor` | 8 | 1 |
| 悬停 / 高亮环 | 单个 `Mesh`，`position` 移动 | 1 | 1 |
| **合计** | | | **9**（+ 阴影 pass） |

**明确不做**：每个格子一个 Mesh（40 drawcall）、每个棋子一个 Mesh（8 drawcall）、
每栋房一个 Mesh（→200 drawcall）。这是移动端掉帧的头号原因。

### 材质与光照

- `MeshLambertMaterial` ×3 个实例（不透明 / 顶点色 / 半透明高亮），**共用不同 material 数量越少，
  shader program 越少，首帧编译越快**。
- 光：`HemisphereLight`（上冷下暖，强度 0.75）+ `DirectionalLight`（方向 `(-0.45, 1, 0.55)`，强度 1.15）。
- 阴影：**仅 1 张**，1024（med）/ 2048（high）/ 关闭（low）。只让底板、地块、房屋参与。
- 环境贴图 / PMREM：**不做**（Lambert 不吃，省 200 KB 代码与一张 512² 立方图）。
- 雾：`FogExp2` 密度 0.015，只用于让远端的顶边地块略暗，制造纵深（可关）。

---

## 八、文字：为什么一律 DOM 投影

| 方案 | 结论 |
| --- | --- |
| `TextGeometry` + 字体文件 | ❌ 中文需 2~5 MB 字体子集，40 个店名不值得 |
| Canvas 图集贴图 | ⚠️ 40 格 × 5 状态 = 200 张，DPR 换挡就重绘，手机显存吃紧 |
| **DOM 投影（选定）** | ✅ 文字永远清晰、永远水平、CSS 直接改样式、可复用现有文案逻辑 |

### 实现

```
#labelLayer   position:absolute; inset:0; pointer-events:none; z-index:7; contain:layout style
  .lbl-tile   ×40   店名 + 价格 + 状态徽章
  .lbl-token  ×8    emoji（+ 当前回合描边）
  .lbl-pop    ×N    收租 / 付款飘字（用后即删）
```

| 规则 | 值 |
| --- | --- |
| 字号 | `clamp(9px, 0.27 × 格子屏幕边长, 13px)`（配合 §6.2 的 39.5px → 10.6px，与现状 9~10px 同档） |
| 位置 | 格子中心 + 朝棋盘内侧偏移 `0.22 × 格子进深`，避开色带与房屋 |
| 更新时机 | ①相机变（拖拽/缩放）②`fit()` ③状态变 ④棋子动画（只更新那 1 个） |
| **不做** | 每帧更新（浪费；静止时零 DOM 写入） |
| 写入方式 | `el.textContent = v` 前先比对，避免无谓的重排 |
| 层级 | 标签永远在 canvas 之上、弹窗之下（`z-index:7` < 弹窗 `20+`） |

中心区特殊处理：`#boardCenter`（logo + 骰子 + 奖池）**首版整块保留为屏幕空间 DOM**，
居中覆盖在 3D 桌面上，不做透视变换。这样点数、奖池和按钮始终清晰，也不引入单应矩阵的额外风险。
后续若确需「印在桌面上」的观感，再作为独立视觉增强评估，不属于首版可玩性的前置条件。

---

## 九、交互与拾取

| 手势 | 行为 | 实现 |
| --- | --- | --- |
| 轻点（移动 < 8px 且 < 300ms） | `pick()` → `clickTile(i)` | 射线打 `y=0.36` 平面 → 世界点 → 反查格号 |
| 拖拽 / 捏合 / 滚轮 | **首版不绑定镜头操作** | 避免与地块点击和页面滚动竞争 |
| 双击 / 复位按钮 | 首版只保留显式复位入口 | 直接恢复默认参数并重新 `fit()` |
| 桌面 hover | 高亮环 + 标签加粗 | `pointermove` 节流到 rAF；仅 `(hover:hover) and (pointer:fine)` |
| 键盘 | 不做 | 棋盘不需要 |

### 为什么用「射线打平面 + 反查格号」而不是「打 InstancedMesh」

1. `InstancedMesh` 的 `raycast` 在 40 个盒体 × 每盒 12 三角形上做，手机上偶尔会吃掉 2~3ms；
2. 平面求交只算 1 次，再走 O(1) 的格号反查（`edgeStart` 反函数），**且天然支持「命中区放大」**：
   把世界点扩展 `0.06` 的容差再判，手指目标等效 ≥ 44px，比精确命中好用得多；
3. 格与格之间有 2px 缝隙（CSS `gap`），精确命中会漏点，容差反而修正了这个问题。

```js
function worldToTile(x, z) {                 // 容差 0.06 世界单位
  const fx = x + HALF, fz = z + HALF;
  if (fx < -PAD || fx > W + PAD || fz < -PAD || fz > W + PAD) return null;
  return tileIndexFromEdge(edgeOf(fx), edgeOf(fz));   // edgeOf 是 edgeStart 的反函数
}
```

---

## 十、状态同步与动画

### 10.1 差分

`serialize()` 是全量的，所以 3D 层自己做签名比对，只写变化的实例：

```js
const sig = (c) => `${c.owner || 0}|${c.houses || 0}|${c.mortgaged ? 1 : 0}|` +
                   `${c.landmark || 0}|${listed ? 1 : 0}`;
```

| 变化 | 表现 |
| --- | --- |
| `owner` 变化 | 地块体 `instanceColor` 混入所有者色（18%），归属描边环点亮，标签加彩色圆点 |
| `houses` 0→n | 房屋实例逐个 `scale` 从 0 弹到 1（stagger 40ms） |
| `houses` → 0 | 反向缩回，带一点落下 |
| `mortgaged` | 地块体颜色 ×0.45（去饱和），标签加 🏦 |
| `landmark` 增加 | 地标柱长高 + 顶部光环脉冲 1.2s，标签变 `🏛×N` |
| `listed` | 标签加 🏷 + 描边虚线（用 `LineDashedMaterial` 1 条，关闭时隐藏） |
| `pending.type = buy/build` | 高亮环移到该格，呼吸 1.6s 循环（仅 `prefers-reduced-motion: no-preference`） |
| 牌桌开着（`casinoLive()`） | 20 号格高亮环常亮 + 慢脉冲 |
| 破产 | 棋子 600ms 缩小消失 + 标签淡出 |

### 10.2 动画时序（全部「事件驱动」，不用常驻 RAF）

| 动画 | 时长 | 缓动 |
| --- | --- | --- |
| 走格（每格） | **165ms**（= `HOP_MS`） | 位移线性 + 高度 `sin(πt) × 0.35` |
| 传送（进监狱等） | 340ms（= 现有 `sleep(340)`） | 淡出→淡入 |
| 房屋升起 / 拆除 | 220 / 180ms | `easeOutBack` / `easeIn` |
| 地标升起 | 400ms | `easeOutCubic` |
| 破产 | 600ms | `easeInQuad` |

`moveToken()` 内部维护 `animating` 语义：动画期间该棋子的 `onState` 位置只更新「目标」，
不打断当前弧线 —— 与现有 `animating` Set + `vpos` 完全同构。

---

## 十一、画质与性能

### 11.1 档位表

| 档 | DPR / `renderScale` | 阴影 | 房屋细节 | 雾 / 脉冲 |
| --- | --- | --- | --- | --- |
| low | DPR ≤ 1.5，scale 0.75 | 关 | 纯方块 | 关 |
| med | DPR ≤ 1.5，scale 1.00 | 1024 | 方块 + 顶部压边 | 雾 |
| high | DPR ≤ 2.0，scale 1.00 | 2048 | 方块 + 屋顶 + 窗点 | 雾 + 脉冲 |

- `renderScale` 乘在受档位上限约束的 DPR 上；
- WebGL 抗锯齿只在 renderer 创建时确定，运行中切档**不重建 renderer、不宣称热切换 AA**；
- 阴影贴图尺寸变化放在「进房后、开局前」或明确的设置操作中，不在对局动画中重建。
- 自适应：连续 30 帧平均 > 22ms → 降一档；连续 120 帧 < 9ms 且当前非 high → 升一档。
  升降各最多 2 次（防抖动）。

### 11.2 性能预算（手机 512×430 棋盘区，med 档）

| 指标 | 预算 | 备注 |
| --- | --- | --- |
| drawcall | **≤ 12** | 静止时 0 |
| 三角形 | ≤ 30k | 40 格 + 200 房 + 8 棋子 ≈ 12k，余量大 |
| 显存 | ≤ 24 MB | 只有 1 张 512² CanvasTexture（logo） |
| 单帧 CPU | ≤ 6 ms | 含标签重排（仅相机变时） |
| 首帧（含编译） | ≤ 1.2 s（本地）/ ≤ 2.5 s（线上） | `renderer.compile()` 预热 + boot 遮罩 |
| 静止功耗 | 0 drawcall / 不占 rAF | **脏标记驱动** |

### 11.3 按需渲染

```js
let scheduled = false;
function schedule() {
  if (!scheduled) { scheduled = true; requestAnimationFrame(tick); }
}
function tick(t) {
  scheduled = false;
  stepAnimations(t);                    // 没有动画时安全空转
  labels.flush();                       // 只写脏标签，静止时不重复排版
  renderer.render(scene, cam);          // 被调度的一帧必须真正画出，包括静态 state 变化
  if (animatingCount > 0 || cameraMoving) schedule();
}
```

> 与参考作品的最大区别：它是 FPS，必须 60fps 常驻；棋盘静止时应该**一点 GPU 都不花**。

---

## 十二、资源与加载

### 12.1 依赖体积与单文件策略

已实测 r180 原始两文件合计约 720 KB / gzip 179 KB；现有 `app.js` 约 381 KB / gzip 117 KB。
这些是打包前基线，不作为最终包体承诺。

首版用固定版本的 esbuild 将 Three 与所需模块产成 **`three-board.min.js` 单一自包含浏览器包**：

- 只在开发/更新依赖时运行打包脚本，不把现有 `app.js` 纳入构建，也不引入框架；
- 运行时无 CDN、无二级模块 import，避免私密域名下入口带参数而依赖文件未带参数；
- 阶段 1 记录实际 raw/gzip 体积与首帧耗时，再决定是否保留预压缩路由；
- 版本 pin 住，禁止运行时引用 `latest`。

### 12.2 懒加载（硬要求）

```js
// render/index.js
async function load3d() {
  const q = window.__MP_SHARE_Q || '';                    // 私密域名 sharecode 透传
  const url = new URL('./board3d.js', import.meta.url).href + q;
  return import(url);                                     // board3d 内部再 import vendor
}
```

- **只在「进入房间后」加载**（`afterEnter` → 首次 `state`），大厅一律不碰；
- 加载期间显示 boot 遮罩（借鉴参考作品的 `#boot` + 进度条），盖住 `import` + 几何构建 + `compile()`；
- 失败（403 / 网络 / 无 WebGL）→ `catch` → 回落 `board2d` + 一条 toast，**绝不阻塞开局**。

⚠️ `import.meta.url` 只在模块里可用，而 `app.js` 是普通脚本 —— 所以 `board3d.js` 必须是动态导入目标，`index.js` 也走 `import()`，不能写成静态 `<script src>`。`board3d.js` 对单文件 Three 包同样使用带 `__MP_SHARE_Q` 的动态 URL；包内不得再有二级静态 import。

---

## 十三、降级与容错

| 场景 | 处理 |
| --- | --- |
| 无 WebGL / 创建 `WebGLRenderer` 抛错 | 捕获 → `board2d` → toast「当前设备已切回平面棋盘」 |
| `import()` 失败（403 / 断网） | 同上，**且不重试**（避免每 10s 长轮询里再撞一次） |
| `webglcontextlost` | `preventDefault()` + 覆盖「画面恢复中…」→ 重建场景 → `onState(S)` 全量重放 |
| `webglcontextrestored` | 重新 `fit()` + `labels.relayout()` |
| 长时间后台（`visibilitychange`） | 暂停渲染；恢复时全量重绘一次（不做增量，简单可靠） |
| 单帧异常 | `try/catch` 包 `onState`，异常计数 ≥3 → 自动降级到 `board2d` 并上报 GM 面板 |
| `prefers-reduced-motion` | 关弧线（直线位移）、关脉冲、关房屋 stagger |

---

## 十四、可选的服务端静态优化（默认不改）

`server.js` 现在 `express.static` **不压缩**（实测无 `compression` 中间件）。
单文件 Three 包的实际体积与线上首帧耗时需在阶段 1 测量；不达标时再启用下面的可选优化，不预先承诺收益秒数。

**方案（零新依赖）**：构建脚本预生成 `.gz`，加一条路由：

```js
// 必须放在 express.static 之前
app.get('/vendor/three-board.min.js', servePreGz);
// servePreGz：客户端 Accept-Encoding 含 gzip → 发 .gz + Content-Encoding: gzip + Vary
//              否则回落到 express.static
```

约 12～18 行，不引入 `compression` 依赖。**仅在单文件包实测加载不达标时启用**；否则 `server.js` 也不改。
`static` 之后的 `app.js` / `style.css` 压缩属于另一个议题，不在本次范围。

---

## 十五、开发计划

每阶段都可独立验收、独立回滚；**发布必须经用户确认**。阶段 0 不做完，后面一步都不要开始。

### 阶段 0 · 抽出适配层（重构，零视觉变化）

- 新建 `render/index.js`、`render/board2d.js`；
- 把 `app.js` 里 9 处 `tileEls` 引用所涉及的函数（`buildBoard` / `updateBoard` / `positionLandmarks` /
  `syncTokens` / `positionTokens` / `animateMove` / `fitBoard` / `scaleTiles`）整体搬进 `board2d.js`；
- 依赖通过参数注入（`{ S, BOARD, myId, clickTile, sfx, HOP_MS, el, $, $$ }`），**不用 import 循环**；
- `app.js` 改为 `BoardView.onState(S)` / `BoardView.fit()` / `BoardView.moveToken(...)`。
- **验收**：`?view` 缺省时外观与当前**像素级一致**（430 / 768 / 1440 三档截图比对）；
  `.workbuddy/sim/*` 回归全绿；`app.js` 净减 ≈335 行。
- **风险**：`board2d.js` 里对 `S` / `myId` 的全局读取漏改 → 用「传入的 ctx」统一入口，grep 兜底。

### 阶段 1 · 3D 骨架（静态棋盘，不接状态）

- 生成并接入单一 `vendor/three-board.min.js`；按实测需要再决定是否加预压缩路由；
- 场景 / 相机 / `fit()` / 40 格实例化 / 标签层 / 画质档 / boot 遮罩；
- 只画「地皮 + 色带 + 空棋盘」，棋子与房屋留空。
- **验收**：`?view=3d` 可完整看到 40 格，格序、角格尺寸比例和点击索引与 2D 一致；
  屏幕点 → 格号 → 世界坐标 → 屏幕点的投影/拾取往返误差 ≤ 1px。倾斜视角与平面截图**不要求像素重合**；
  drawcall ≤ 12；记录手机首帧耗时；`?view` 缺省零变化。
- **风险**：格子映射与 `gridPos` 漂移 → 用 `probe-3d-geom` 单测锁死。

### 阶段 2 · 接状态与交互（可玩）

- `onState` diff、归属色、抵押、挂牌、房屋、地标、棋子、高亮；
- `pick()` + `clickTile()` 打通；桌面 hover；首版相机保持锁定；
- `worldToScreen` 接回 `fxLayer`（🍅 / 🌹 特效原点）；
- `#boardCenter` 保持清晰的屏幕空间 DOM，检查其与 3D 地块、弹窗的层级和遮挡。
- **验收**：`?view=3d` **完整打完一局**：买地 / 加盖 / 抵押 / 挂牌 / 拍卖 / 地标 / 收租 / 破产 /
  进监狱 / 牌桌 / 观战，业务结果与 2D 版一致；40 个地块标签与至多 8 个棋子标签无错位、无遮挡。
- **风险**：`animating` 语义没对齐 → 走格途中收到 `state` 会让棋子瞬移（现有代码同样有守卫，照抄）。

### 阶段 3 · 动效与质感

- 走格弧线、房屋 stagger、地标光柱、收租飘字、破产倒塌、悬停呼吸；
- `prefers-reduced-motion` 全量支持；
- 中心广场 logo 用 `CanvasTexture` 画一次（替换 DOM 里那句 `logo-text` 也行，二选一）。

### 阶段 4 · 发布与观察（用户确认后执行）

- 线上灰度：只给 `?view=3d` 的人开，默认仍是平面；
- GM 面板加「fps / drawcall / renderScale / 降级原因」浮层；
- 采集一轮：手机（微信 / Safari）、iPad、桌面 Chrome/Edge，各自 fps 与内存；
- 达标（p95 帧时间 ≤ 20ms）后再考虑把 3D 设为默认。

### 工作量对照

| 阶段 | 新增/改动 | 行数（估） |
| --- | --- | --- |
| 0 | 搬 + 改 9 处调用 | +500 / −335 |
| 1 | 场景骨架 + 标签 + 画质 | +780 |
| 2 | 状态映射 + 交互 | +520 |
| 3 | 动效 | +300 |
| 4 | 发布与观测 | +80 |
| **合计** | | **≈ 2,180 行** |

---

## 十六、测试与回归

| 类型 | 内容 | 落点 |
| --- | --- | --- |
| 逻辑回归 | 现有 `.workbuddy/sim/*.js` 全部重跑（逻辑未动，应**全绿**） | 阶段 0 后、阶段 2 后 |
| 几何单测 | `probe-3d-geom.js`：40 格世界矩形**互不重叠**、总覆盖 12.1×12.1、与 `gridPos` 一一对应 | `geom.js` 纯函数 |
| 拾取单测 | `probe-3d-pick.js`：随机 500 个屏幕点 → `pick()` → 再 `worldToScreen()`，往返误差 ≤ 1px | `geom.js` 纯函数 |
| 视觉验收 | headless Chrome 430 / 768 / 1440 三档截图（⚠️ `--window-size=430` 实际 `innerWidth=512`，沿用现有记法） | 每阶段 |
| 对照验收 | 同一 `S` 快照分别喂 `board2d` 与 `board3d`，逐格比对格序、类型、归属、建筑和状态；3D 自身投影/拾取往返误差 ≤ 1px | 阶段 1～2 |
| 手动清单 | 8 人满桌、观战、拍卖落槌、牌桌弹窗叠着棋盘、切后台 30s 回来、拍卖期间点击与复位视角 | 阶段 2 |
| 降级演练 | 手动断网 / 手动 `WEBGL_lose_context` 扩展 → 必须落回 `board2d` 且不丢局 | 阶段 2 |

---

## 十七、风险登记

| # | 风险 | 概率 | 影响 | 对策 |
| --- | --- | --- | --- | --- |
| 1 | 私密域名下 `vendor` 首访 403 | 高 | 3D 无法启动 | 动态 `import` 带 `__MP_SHARE_Q`；失败静默降级 |
| 2 | 首包变大 → 进桌变慢（polling 环境） | 高 | 体验 | 进房后懒加载；预压缩按实测启用（§14） |
| 3 | 手机 GPU 弱，med 档掉到 30fps 以下 | 中 | 体验 | 自适应 `renderScale` + low 档（关阴影） |
| 4 | 标签重排引发布局抖动 | 中 | 观感 | 只在相机变时重排；`contain:layout style`；`translate3d` |
| 5 | 中心 DOM 与 3D 地块/棋子遮挡 | 中 | 观感与操作 | 首版使用屏幕空间居中层，三档尺寸截图验收，不做透视变换 |
| 6 | 拾取命中偏差（手指点不中） | 中 | 操作 | 平面求交 + 0.06 容差 + 最短距离兜底 |
| 7 | WebGL 上下文丢失后黑屏 | 中 | 严重 | `webglcontextlost` 重建 + 全量重放 `S` |
| 8 | 3D 与 2D 两份映射漂移 | 中 | 长期维护 | `geom.js` 复用 `gridPos`；单测锁死 |
| 9 | 阶段 0 搬运引入回归 | 低 | 严重 | 阶段 0 只搬不改逻辑；三档截图 + sim 回归 |
| 10 | three 升级破坏 API | 低 | 中期 | 版本 pin 在 r180，vendor 固定文件，不跟 npm 浮动 |

---

## 十八、首版默认决策与调整点

为让方案 B 可直接进入开发，首版先采用以下默认值，不再阻塞在视觉细节上：

1. **俯角 58°**，正交相机，方位角默认 0°；原型验收后再在 52～64° 内微调。
2. **首版锁定相机**，仅保留复位；拖拽 ±12° 与缩放作为后续增强，避免首版同时引入投影、误触和标签重排风险。
3. **房屋先做纯方块**，旅馆单独低模；斜顶和窗点在可玩性验收后再加。
4. 允许为渲染层修改 `index.html`，新增 `#labelLayer` / `#glHost`；中心区与骰子保持现有 DOM，不拆业务结构。
5. 默认不改服务端；只有当单文件 Three 包实测加载不达标时，才单独评审 `server.js` 的预压缩路由。该路由也绝不触碰玩法逻辑。
6. 默认 2D 永远保留；`?view=3d` 显式开启，失败自动回退，不持久化视图偏好。

实施从**阶段 0** 开始：先搬出原 2D 渲染并保持行为不变，再进入 3D 骨架。

---

> 本文档由 **Kimi K3.1 Pro** 生成 · 2026-11-12 · WorkBuddy Agent 模式
> 实测依据：`three@0.180.0` 构建产物已实际下载并统计字节 / gzip 体积；
> `public/app.js` 的 `tileEls` 引用点、`HOP_MS`、`#boardCenter` 结构均按行号核对。
