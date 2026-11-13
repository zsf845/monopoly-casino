# 前端渲染升级 · 三文档合并方案（取长补短）

> **生成模型**：`DeepSeek-V4.1-Flash` · WorkBuddy Agent 模式 · 2026-11-13
> 标注来源：会话声明模型为 DeepSeek-V4.1-Flash（若客户端选择器显示不同，请告知我改名）。
> 本文**未改任何游戏代码**。体积/行号/体积实测均为当场测量；工作量估算标注为**推断**。

> 合并来源
> - **A 篇** `frontend-3d-upgrade-analysis-2026-11-12-kimi-k3.1-pro.md`（选型分析 · 三路线对比）
> - **B 篇** `frontend-3d-architecture-plan-2026-11-12-kimi-k3.1-pro.md`（路线 B 架构 · 正交等距）
> - **C 篇** `frontend-3d-upgrade-plan-b-2026-11-12-glm.md`（路线 B 计划 · 透视）
> 评审依据见 `frontend-3d-docs-review-2026-11-13-deepseek-v4.1-flash.md`。

---

## 一、合并结论（一张表说完）

| 决定 | 采纳自 | 依据 |
| --- | --- | --- |
| 路线：**0 抽层 → A（CSS 3D 倾斜）→ B（Three 正交等距）** | A（战略） | A 是 B 的天然降级路径，不是废案；一次性付全款没必要 |
| 相机：**正交 `OrthographicCamera`，AZIM 0° / ELEV 58°** | B | 透视在 `innerWidth 512` 上会让远端格再小一档，且标签必须随深度缩放才不会重叠（C 未给这条规则） |
| 几何：**`1.55fr + 9×1fr` → 总宽 12.1，角格 1.55** | B | C 写的「1 格=1.0、棋盘 11×11、底座 11.4」装不下自己的 40 格 |
| 文字：**只用 DOM 投影**（`#labelLayer`） | B + A 论证 | C 的 `2048²` 图集单张吃 16.8 MB 显存，且与它自己的 DOM 标签重复渲染同一批文字 |
| 拾取：**射线打 `y=0.36` 平面 + O(1) 反查 + 0.06 容差** | B | 比打 `InstancedMesh` 省 2~3ms，且天然支持「命中区放大到 ≥44px」 |
| 接口：`BoardView` = B 的契约细则 + **C 的 `rollDice`/`money`/`shake` 与 fx 映射表** | B + C | B 缺掷骰与抖动入口（阶段 3 却要「掷骰落桌」）；C 的映射表与 `socket.on('fx')` 实测一致 |
| 包体：**一次性打出自包含单文件**（`vendor/three-board.min.js`，实测 527 kB / gzip 135 kB） | B（C 的方案不可行） | r180 的 `three.module.min.js` 内部有 `from"./three.core.min.js"` 静态 import，裸丢两个文件会绕过 sharecode 透传 |
| 画质：B 的 low/med/high + **C 的 `auto`（读 `UNMASKED_RENDERER_WEBGL`）** | B + C | auto 是移动端默认档，省掉一轮用户抱怨 |
| 灰度：**B2 就跑通后发线上 opt-in**，不等全部做完 | C | 发布不作废对局，opt-in + 一键回退，风险面很小 |
| 并行会话冲突检查（改 `app.js` 固定行段 + 发布前 `git status`） | C | 项目现实，B 完全没提 |
| ❌ 否决：透视相机 / 文字图集 / 粒子引擎 / `document.write` 引脚本 / `InstancedMesh` 射线拾取 / 每格一个 Mesh | — | 见 §九 |

**新增两条两份 B 计划都漏掉的前置修正**（必须先做，否则 3D 一上线就踩）：

1. **`shareUrl()` 会把 `?view=3d&q=low` 传给所有被邀请的人**（实测 `app.js:37-57`：`gateParams()` 返回全部 `location.search`，只删 `room`）。
2. **three r180 不是单文件**（实测 `three.module.min.js` 第 6 行 `from"./three.core.min.js"`）→ 私密域名下相对 import **不带 query**，无 cookie 时 403。

---

## 二、阶段 0.5：两个前置修正

### 2.1 视图/画质参数不得被分享链接传播

```js
// app.js:51 现状（会带上 view/q/gm 等一切参数）
function shareUrl(rid) {
  const p = gateParams();          // ← 全部 location.search
  p.delete('room');
  ...
}
```

两条路，选一条：

| 方案 | 做法 | 评价 |
| --- | --- | --- |
| **A（推荐）白名单** | `shareUrl()` / `goLobby()` 只保留 `sharecode`（+ 网关可能加的其它 gate 参数）+ `room` | 改动最小（约 10 行），语义清楚：链接只带「进得去」的最小信息 |
| B 放 hash | 视图/画质写 `#v=3d&q=low`，`gateParams()` 用 `location.search` 天然读不到 | 零风险，但每个读参处都要改双源，容易被后来的代码漏掉 |

⚠️ 顺带确认：`?gm=1` 也有同样问题（GM 面板是 `window.MP_GM` 不落 localStorage，但链接会把 `gm=1` 带出去）。白名单方案一次性堵住。

### 2.2 vendor 必须自包含

实测（2026-11-13，`npm pack three@0.180.0 --dry-run` + jsDelivr 实下）：

| 文件 | raw | 说明 |
| --- | --- | --- |
| `build/three.module.min.js` | 338,908 B | WebGL 入口，**第 6 行 `import{…}from"./three.core.min.js"`** |
| `build/three.core.min.js` | 381,124 B | 内核 |
| 两文件合计（未 tree-shake） | **720,032 B / gzip 179,722 B** | 与 B 篇的「720,032 B / 179,199 B」吻合，B 篇是实测 |
| **本项目 API 子集 esbuild 打包** | **527.3 kB / gzip 138,118 B** | 21 个符号（Renderer/Scene/OrthoCam/InstancedMesh/几种 Geometry/Lambert/CanvasTexture/Raycaster/Fog…） |

**结论**：`?sharecode=` 拼在 `three.module.min.js` 上时，它内部的相对 import 解析成 `three.core.min.js`（**query 丢失**）。所以：

- ❌ 不能像 C 篇那样「直接丢 vendor 文件」；
- ✅ 按 B 篇打包，但**定性为一次性制品**：`scripts/build-three.mjs` 只在升级 three 时手动跑，产物入库，
  `npm start` 全程不碰构建（不新增 devDependency 的运行时依赖，不为它改 `package.json` 的 scripts 主链）。
- 体积收益是实的：138 kB gzip vs 180 kB，**省 42 kB（−23%）**，且消掉一个 403 隐患。

---

## 三、接口契约 `BoardView` v1

B 篇的契约 + C 篇的 fx 方法，合并后：

```js
const BoardView = {
  // 生命周期
  mount(hostEl, ctx),        // hostEl = #boardWrap；ctx = { S, BOARD, myId, clickTile, sfx, HOP_MS, $, $$ }
  unmount(),                 // 释放 GPU / 解绑事件（切房间）
  ready,                     // Promise<void>，首帧编译完成

  // 状态（唯一数据入口）
  onState(S),                // 幂等；内部 per-tile 签名 diff
  meta(meta),                // 'meta' 事件（board + groups），建盘一次
  setTurn(pid),
  fit(),                     // 视口变化，替代 fitBoard()

  // 动画（返回 Promise，app.js 决定是否 await）
  moveToken(pid, path, teleport),  // 逐格 165ms
  rollDice(values),                // 520ms 落定（来自 C 篇）
  money(pid, amount),              // 飘字（来自 C 篇）
  flashTile(idx, kind),            // 'buy'|'rent'|'mortgage'|'pending'
  shake(),                         // 破产抖动（来自 C 篇）
  popText(idx, text, cls),

  // 交互
  pick(clientX, clientY),    // → tileIdx | null
  worldToScreen(pid),        // → CSS px（fxLayer 的 🍅/🌹 原点）

  // 视图
  setMode('flat' | 'tilt' | 'iso'),
  setQuality('low' | 'med' | 'high' | 'auto')
};
```

### 3.1 契约细则（每条都对应一个会白屏/错位的真 bug）

| 规则 | 原因 |
| --- | --- |
| `onState` **必须幂等** | 服务端会因牌桌/拍卖重复广播同一份 `S` |
| `onState` **不得 throw**，内部 try/catch 降级 | 一次异常 → 整局白屏 |
| `moveToken` 期间到达的 `onState` 只更新目标、**不打断弧线** | 与现有 `animating` Set + `vpos` 同语义 |
| `pick()` 找不到格返回 `null`，不抛错 | 调用方只做空判断 |
| 所有公开方法在 `mount()` 前调用**安全空转** | 初始化顺序不保证 |
| `worldToScreen` 返回 **CSS px**（不是 ×dpr） | `fxLayer` 是 CSS 定位 |
| `BoardView` 不得内部 `socket.emit` | 只能通过注入的 `clickTile(i)` 回到业务层 |
| 动画 Promise **不得比 2D 版长 50ms 以上** | 服务端有 pending 超时，拖长会打乱节奏（C 篇提出） |

### 3.2 `fx` 事件 → `BoardView`（来自 C 篇，已逐项核对 `app.js:7068`）

| fx type | 现调用 | 3D 改为 |
| --- | --- | --- |
| `dice` | `rollDiceAnim(values)` | `BoardView.rollDice(values)`（相位与音效对齐） |
| `move` | `animateMove(pid, path, tp)` | `BoardView.moveToken(...)`（165ms/格不变） |
| `money` | `floatMoney(pid, amt)` | `BoardView.money(...)`（DOM 投影飘字） |
| `bought` / `rent` | sfx / toast | 叠加 `flashTile(idx, 'buy' \| 'rent')` |
| `bankrupt` | `#board.shake` 520ms | `BoardView.shake()` |
| `card` / `extraRoll` / `pot` / `toast` | DOM 弹窗 / toast | **不动**（本来就是覆盖层） |

---

## 四、几何与相机（采 B 篇，修正 C 篇）

### 4.1 尺寸（唯一真相，2D/3D 共用）

```js
// public/render/geom.js —— 从 app.js:663 的 gridPos 搬家，禁止保留两份实现
const U = 1.0, CORNER = 1.55;         // 对齐 style.css:434 的 1.55fr / 1fr
const W = CORNER * 2 + 9 * U;         // 12.1  ← C 篇的 11 写成这里就错了
const HALF = W / 2;                   // 6.05

function edgeStart(k) {
  if (k === 1) return 0;
  if (k === 11) return CORNER + 9 * U;   // 10.55
  return CORNER + (k - 2) * U;
}
function edgeSize(k) { return (k === 1 || k === 11) ? CORNER : U; }

function tileRect(i) {
  const { row, col } = gridPos(i);
  const sx = edgeStart(col), sz = edgeStart(row);
  const w = edgeSize(col), d = edgeSize(row);
  return { cx: sx + w / 2 - HALF, cz: sz + d / 2 - HALF, w, d };
}
```

### 4.2 垂直尺寸（3D 阶段）

| 物件 | 规格 |
| --- | --- |
| 棋盘底板 | 12.1 × **0.36** × 12.1；上表面 y=0.36 |
| 地块体 | 高 0.10，平面 = 格子 − 0.04 内缩，40 个实例 |
| 街区色带 | 高 0.035，厚 = 进深的 14%，贴内侧边，36 个 |
| 房屋 | 0.20³，一间一格，4 间沿色带等距 | 
| 旅馆 | 0.34 × 0.26 × 0.30 |
| 地标柱 | r=0.09，高 `0.16 + 0.10×min(layers,5)`，顶部光环 |
| 棋子 | 8 边柱 r=0.155 h=0.30，悬空 y=0.50 |
| 铁路/公用扩能 | **不进 3D**，复用 `levelBadge()` 文案做 DOM 标签 |

### 4.3 相机

| 参数 | 值 | 理由 |
| --- | --- | --- |
| 投影 | `OrthographicCamera` | 远近同尺寸；桌游必须 |
| AZIM | **0°**（正对下边） | 转 45° → 11×11 变菱形，512px 上格子再小 29% |
| ELEV | **58°**（可调 52~64°） | 太平看不出体积，太陡等于平面 |
| 缩放 | **`camera.zoom` 1.0~1.7，仅桌面滚轮** | C 篇的 pinch 首版不做：与页面滚动/弹窗滚动冲突 |
| 拖拽环绕 | **首版锁定**，后续 `?spin=1` opt-in | 先保证读盘与拾取可靠 |

`fit()` 用包围盒 8 角点投到相机空间取极值，不猜焦距：

```js
const pts = boxCorners(HALF, 1.2, HALF);      // 含地标高度余量
cam.updateMatrixWorld();
let mx = 0, my = 0;
for (const p of pts) {
  const c = p.clone().applyMatrix4(cam.matrixWorldInverse);
  mx = Math.max(mx, Math.abs(c.x));
  my = Math.max(my, Math.abs(c.y));
}
const M = 1.06;
if (mx / my > aspect) { halfW = mx * M; halfH = halfW / aspect; }
else                  { halfH = my * M; halfW = halfH * aspect; }
cam.left = -halfW; cam.right = halfW; cam.top = halfH; cam.bottom = -halfH;
cam.updateProjectionMatrix();
labels.relayout();
```

**定量结论**：`halfH ≈ 5.44` → 手机 430px 高的棋盘区里 **1 世界单位 ≈ 39.5px**，与现有 CSS 边界格 39px 相同
→ **3D 版格子像素尺寸不比 2D 小，文字不会更糊**。这条是敢用 10px DOM 标签的唯一依据。

---

## 五、A 阶段规格（CSS 3D 倾斜）—— 两份 B 计划都没写的那部分

这是本次合并里**唯一需要新写规格**的阶段，也是对 B 的风险对冲。

### 5.1 目标与开关

- `?view=tilt`：棋盘俯视倾斜 24°，房屋/地标/棋子变成有厚度的挤出块，有投影。
- `?view` 缺省：**零变化**（连一个 class 都不加）。
- 回退：删 `#board.tilt` 一个 class 即回平面，`board2d` 不受影响。

### 5.2 具体做法

```css
#board.tilt {
  transform: perspective(1400px) rotateX(24deg) scale(0.94);
  transform-style: preserve-3d;
  transform-origin: 50% 55%;
}
#board.tilt .tile {
  transform-style: preserve-3d;
  overflow: visible;            /* ← 见 5.3 坑 1 */
}
#board.tilt .tile > .t-body {   /* 文字仍裁在圆角内 */
  overflow: hidden; border-radius: inherit;
}
/* 房间/地标/棋子：顶面 + 两块侧面，侧面用 rotateX(-24deg) 立起来 */
#board.tilt .house   { transform: translateZ(6px); }
#board.tilt .house::after { /* 立面 */ transform: rotateX(-90deg) translateZ(-3px); }
#board.tilt .lmk     { transform: translateZ(12px); }
#board.tilt .token   { transform: translateZ(18px); }
```

色调统一：给 `#board.tilt` 加 `filter: brightness(.96) contrast(1.04)`，屋子加 `box-shadow: 0 6px 10px rgba(0,0,0,.35)`
模拟落影（不用真光照）。

### 5.3 三个必踩的坑（附解法）

| # | 坑 | 机制 | 解法 |
| --- | --- | --- | --- |
| 1 | `.tile { overflow: hidden }`（`style.css:500`）会**压平 `preserve-3d`** | CSS 规范：`overflow` 非 `visible` 时 `transform-style: preserve-3d` 强制降为 `flat` → 屋子块被裁掉且失去纵深 | 倾斜态把 `.tile` 改 `overflow: visible`，把裁剪职责下移给 `.t-body`（保留 `border-radius: inherit`） |
| 2 | **`positionTokens` 的坐标算错** | 实测 `app.js:989-996`：`tile.getBoundingClientRect()` 与 `#board` 的 rect 相减。旋转后 rect 是**投影四边形的外接矩形**，两个不同变换的 rect 相减不是合法坐标映射 → 棋子越靠角漂得越多 | 改走**布局坐标**：`tile.offsetLeft/offsetTop + offsetWidth/2`（未变换的布局盒），或 `gridPos` 直接算。**这一步 A 和 B 都要做，所以做了 A 就等于给 B 铺路** |
| 3 | 文字轻微发虚 | 倾斜后 DOM 文字参与 3D 合成 | `#board.tilt .t-body { backface-visibility: hidden; }`，字号用 `--tscale` 之外的 `+0.5px` 补偿；截图对比确认 |

> ⚠️ 修正我上一轮的说法：A **不是**「挂个 class 就完事」。真实成本 ≈ 350 行 + 约 60 行坐标改写（坑 2）。
> 但它换来的不只是观感，还有「渲染层坐标体系从 rect 迁到 layout」这个 B 也必须做的改造——**A 是 B 的第 0.5 步，不是岔路**。

### 5.4 A 的验收

- `?view=tilt` 能打完整一局（买地/建房/抵押/拍卖/地标/收租/破产/进监狱/牌桌）；
- `?view` 缺省时截图与现在**像素级一致**；
- 棋子落在正确格子（8 人同格、走格动画结束位置都对）；
- 手机 512px 下不出现横向滚动条、无卡顿（纯合成层，理论 60fps）。

---

## 六、状态 → 视觉映射（B 篇 §10.1 + C 篇的 shake/骰子）

| 变化 | 倾斜（A） | 3D（B） |
| --- | --- | --- |
| `owner` 变化 | 地块 `background` 混入所有者色 18% | `instanceColor` 混色 + 归属环点亮 + 标签彩点 |
| `houses` 0→n | 屋子块逐栋 `scale` 弹出（stagger 40ms） | 同左（`easeOutBack` 220ms） |
| `houses` → 0 | 反向缩回 180ms | 同左 |
| `mortgaged` | `filter: grayscale(.6) brightness(.7)` + 标签 🏦 | 颜色 ×0.45 + 🏦 |
| `landmark` 增加 | 柱子 `translateZ` 递增 + 顶部光环 | 柱长高 400ms + 光环脉冲 1.2s |
| `listed` | 标签 🏷 + 虚线描边 | `LineDashedMaterial` 1 条 |
| `pending.type=buy/build` | 目标格 `.hl` 呼吸 | 高亮环呼吸 1.6s（`prefers-reduced-motion` 时关） |
| 牌桌开着（`casinoLive()`） | 20 号格常亮 | 常亮 + 慢脉冲 |
| 破产 | 棋子缩小消失 600ms | 同左 + `shake()` |
| 掷骰 | 中心区 DOM 骰子照旧 | `rollDice()` 520ms（首版可**继续用 DOM 骰子**，见 §十一 待定项 3） |

---

## 七、性能与画质

### 7.1 drawcall 预算（3D，采 B 篇）

| 对象 | 实现 | 数量 | drawcall |
| --- | --- | --- | --- |
| 底板 + 边框 / 中心广场 | Mesh | 2 | 2 |
| 地块体 | `InstancedMesh` + `instanceColor` | 40 | 1 |
| 街区色带 | `InstancedMesh` | 36 | 1 |
| 归属描边 | `InstancedMesh<RingGeometry>` | 40 | 1 |
| 房屋 / 旅馆 | `InstancedMesh` | ≤200 | 1 |
| 地标柱 / 棋子 | `InstancedMesh` | 40 / 8 | 2 |
| 悬停高亮环 | 单 Mesh 移动 | 1 | 1 |
| **合计** | | | **9**（+ 1 个阴影 pass） |

**明确不做**：每格一个 Mesh（40）、每棋子一个 Mesh（8）、每栋房一个 Mesh（≤200）——移动端掉帧头号原因。

### 7.2 画质档（B 的 low/med/high + C 的 auto）

| 档 | DPR / renderScale | 阴影 | 房屋细节 | 粒子/脉冲 |
| --- | --- | --- | --- | --- |
| low | DPR ≤1.5 / 0.75 | 关 | 纯方块 | 关 |
| med | DPR ≤1.5 / 1.00 | 1024 | 方块 + 顶部压边 | 关 |
| high | DPR ≤2.0 / 1.00 | 2048 | 方块 + 屋顶 + 窗点 | 开 |
| **auto** | 读 `UNMASKED_RENDERER_WEBGL`，命中 `mobile\|mali\|adreno\|powervr` → med，否则 high | | | |

- 缺省 **auto**；`?q=low|med|high` 显式覆盖；
- 抗锯齿只在 `new WebGLRenderer()` 时确定，**运行中切档不重建 renderer**、不宣称热切 AA；
- 自适应：连续 30 帧均值 >22ms 降一档，连续 120 帧 <9ms 升一档，各最多 2 次（防抖）。

### 7.3 静止功耗

脏标记 + 按需 `requestAnimationFrame`：`schedule()` 置脏 → 一帧内 `stepAnimations` → `labels.flush()` → `render()`；
`animatingCount===0 && !cameraMoving` 时**不再续帧**。回合制动十秒停十秒 → 静止 0 drawcall。

### 7.4 传输（B 篇的可选优化，现在建议**默认开**）

实测：vendor 527 kB raw / 138 kB gzip；`server.js:54` 的 `express.static` **无压缩**（无 `compression` 中间件）。
既然包体已经是「必付的进房成本」，预压缩路由就不是可选项：

```js
// server.js，必须放在 app.use(express.static) 之前
app.get('/vendor/three-board.min.js', servePreGz);   // Accept-Encoding 含 gzip → 发 .gz + Content-Encoding + Vary
```

约 12~18 行，零新依赖（构建脚本顺手 `gzip -9` 出 `.gz` 入库）。**收益**：首屏 527 kB → 138 kB。

---

## 八、加载与降级

```js
// render/index.js（唯一一层动态 import，别再套第二层）
const q = window.__MP_SHARE_Q || '';
const board3d = await import(new URL('./board3d.js', import.meta.url).href + q);
```

- **只在「进房后首次 `state`」触发**，大厅一律不碰（线上是 polling，首包就是进桌延迟）；
- boot 遮罩盖住 `import` + 几何构建 + `renderer.compile()`（首次编译 300~800ms）；
- 失败（403 / 断网 / 无 WebGL）→ `catch` 回落 `board2d` + 一条 toast，**不重试**（避免每 10s 长轮询再撞一次）；
- `webglcontextlost` → `preventDefault()` + 「画面恢复中…」→ 重建场景 → `onState(S)` 全量重放；
- `prefers-reduced-motion` → 关弧线、关脉冲、关 stagger。

---

## 九、阶段计划（7 段，每段独立可回滚）

| 阶段 | 内容 | 改动面 | 行数（推断） | 验收 |
| --- | --- | --- | --- | --- |
| **0 · 抽层** | `render/index.js` + `render/board2d.js`；`app.js` 9 处 `tileEls` 相关函数搬走，改调 `BoardView.*` | app.js −335 | +500 / −335 | 430/768/1440 三档截图**像素级一致**；`sim/*` 全绿 |
| **0.5 · 前置修正** | `shareUrl()`/`goLobby()` 白名单；`scripts/build-three.mjs` 产出自包含 vendor | `app.js` ~10 行、`scripts/` | +40 | 分享链接不再带 `view/q/gm`；vendor 单文件无二级 import |
| **A · CSS 3D 倾斜** | `#board.tilt` + 挤出块 + 坐标改 layout 系 | `style.css` +60、`board2d.js` ~290 | ≈350 | 见 §5.4 |
| **B1 · 3D 骨架** | 场景/相机/`fit()`/40 格实例化/标签层/画质/boot | `render/board3d.js` 等 | +780 | `?view=3d` 40 格可读；投影/拾取往返误差 ≤1px；drawcall ≤12 |
| **B2 · 状态与交互** | `onState` diff、归属/抵押/挂牌/房屋/地标/棋子/高亮、`pick` → `clickTile` | +520 | **完整一局**；业务结果与 2D 一致 |
| **B2.5 · 早灰度** | 只给 `?view=3d` 的人开，收一轮真机数据 | 发布操作 | +0 | 进房 TTFP 2D 路径无回归 |
| **B3 · 动效** | 走格弧线、房屋 stagger、地标光柱、飘字、破产倒塌、`shake` | +300 | 事件驱动无常驻 rAF；静止 0 drawcall |
| **B4 · 观测** | GM 面板 fps/drawcall/renderScale/降级原因；`prefers-reduced-motion` 全量 | +120 | p95 帧时间 ≤20ms 才考虑设默认 |

**合计**：全走完 ≈2,600 行（含 A）；直跳 B ≈2,200 行。按经验（**推断**）标签重排、context-lost 重建、
拾取容差调试三项各会超 30~60%，真实落地约 **2,900~3,500 行**。

**并行会话注意**（C 篇）：0 阶段只动 `app.js` 固定行段，改前 `git status` 复核；
发布前同步 `D:\Project\monopoly-playground` 发布壳，否则两边漂移。

---

## 十、测试与回归

| 类型 | 内容 | 落点 |
| --- | --- | --- |
| 既有逻辑回归 | `.workbuddy/sim/*.js` 全跑（逻辑未动应全绿） | 0 / A / B2 后 |
| 几何单测 | `probe-3d-geom.js`：40 格矩形**互不重叠**、总覆盖 12.1×12.1、与 `gridPos` 一一对应 | `geom.js` 纯函数 |
| 拾取单测 | `probe-3d-pick.js`：随机 500 屏幕点 → `pick` → `worldToScreen` 往返 ≤1px | `geom.js` 纯函数 |
| 坐标单测 | `probe-token-layout.js`：倾斜前后 `positionTokens` 结果一致（防坑 2 复发） | `board2d.js` |
| fx 走查 | 逐类走 `dice/move/money/bought/rent/bankrupt` 的时间轴，与 2D 版**逐帧对齐** | A / B3 |
| 视觉验收 | headless Chrome 430/768/1440 三档截图（⚠️ `--window-size=430` 实际 `innerWidth=512`） | 每阶段 |
| 对照验收 | 同一 `S` 快照分别喂 `board2d` / `board3d`，逐格比对格序/类型/归属/建筑/状态 | B1~B2 |
| 降级演练 | 手动断网 / `WEBGL_lose_context` → 必须落回 `board2d` 且不丢局 | B2 |
| 手动清单 | 8 人满桌、观战、拍卖落槌、牌桌弹窗叠棋盘、切后台 30s 回来、GM 选格 | B2 |

---

## 十一、待拍板（默认值已填，可直接开工）

| # | 问题 | 我的默认 | 备选 |
| --- | --- | --- | --- |
| 1 | 走到哪一步停 | **先做 0 → 0.5 → A**，看倾斜版观感再决定 B | 直接跳到 B（目标是「真 3D 桌面」时） |
| 2 | 视图参数传播 | **白名单**（`shareUrl()` 只留网关参数 + room） | 放 `#hash` |
| 3 | 3D 骰子 | **首版继续用中心区 DOM 骰子**（零风险），B3 再换成 `rollDice()` | 一开始就做 3D 骰子 |
| 4 | 房屋形态 | **纯方块**（稳、代码少），B3 后再看斜顶 | 直接斜顶（代码 ×2） |
| 5 | 缩放 | **桌面滚轮 1.0~1.7**，移动端不做捏合 | 全关（B 篇原案） |

---

## 十二、明确不做（三份文档的共识 + 本次补充）

- 不动 `src/*`、socket 协议、任何玩法数值；`server.js` 只加一条预压缩路由
- 不做自由镜头 / 指针锁定 / 碰撞体 / 第一人称
- 不引 `.glb` / 贴图 / 字体图集 / 音频文件（继续全程序化）
- 不上 bloom / 体积光 / 平面反射 / 动态模糊
- **不做文字图集**（C 篇的 `2048²`）——DOM 投影是唯一解
- **不做粒子引擎**（C 篇的 1024 容量四路 `InstancedBufferAttribute`）——回合制用一次性 Tween 就够
- 不把视图/画质写进 localStorage（URL 参数 opt-in）
- 不在大厅加载 Three；不用 CDN 引 Three（vendor 入库）

---

> 本文档由 **DeepSeek-V4.1-Flash** 生成 · 2026-11-13 · WorkBuddy Agent 模式
> 实测依据：`npm pack three@0.180.0 --dry-run`（文件清单与体积）、jsDelivr 实下两文件
> （338,908 + 381,124 = **720,032 B**，合并 gzip **179,722 B**）、esbuild 0.24.0 打包本项目 API 子集
> （**539,949 B / gzip 138,118 B**）、`grep -n` 核对 `positionTokens`（`app.js:989`）、
> `gateParams`/`shareUrl`（`app.js:37-57`）、`#board` 网格（`style.css:434`）、`.tile{overflow:hidden}`（`style.css:500`）。
> 行数与工期为**推断**，未实测。
