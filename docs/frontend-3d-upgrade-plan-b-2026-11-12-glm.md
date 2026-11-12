# 方案 B 架构与开发计划：Three.js 3D 棋盘（逻辑零改动）

> **生成模型：GLM-5.3（智谱 Z.ai）· WorkBuddy 智能体** · 2026-11-12
> 承接《frontend-3d-upgrade-analysis-2026-11-12.md》§五的路线 B，本文把它落成可执行的架构与计划。
> 范围：**只升级前端棋盘显示层**。`server.js`、`src/*`、socket 协议、所有玩法数值**一行不动**。
> 前置约束（项目硬规则）：前端不存游戏状态；新玩法/新视图一律 URL 参数显式 opt-in；不引美术资源管线。

---

## 一、结论先行

1. 新增一个**渲染适配层** `BoardView`，现有 DOM 棋盘（335 行）和新的 Three.js 棋盘实现同一接口。
2. 默认视图仍是现有 2D 版；`?view=3d` 显式切换（`?view=2d` 强制回退）。
3. Three.js **进房后才懒加载**（线上是 polling 传输，首包不能胖），vendor 本地文件 + sharecode 动态拼参。
4. 分 6 个里程碑，M0 是零风险重构、先做且必须做；每个里程碑都有独立验收标准和回归门禁。
5. 动画时长**逐项对齐现有 2D 数值**（HOP_MS=165、传送 340ms、骰子 520ms），fx 节奏与音效同步零变化。

---

## 二、总体架构

```
┌─ L0 服务端（不动）──────────────────────────────────┐
│  src/engine.js 权威状态机 → server.js → socket 推送   │
└──────────────┬──────────────────────────────────────┘
               │ 'state' / 'fx' / 'meta' / 'log' / ...
┌─ L1 接入层（app.js 现状保留）────────────────────────┐
│  socket.on('state') → S = state → 渲染（纯函数式）     │
│  socket.on('fx')    → 动画事件（dice/move/money/...）  │
└──────────────┬──────────────────────────────────────┘
               │ 调 BoardView.*（唯一改动面）
┌─ L2 渲染适配层（新增）───────────────────────────────┐
│  render/board-view.js   路由：?view 解析 + 接口契约    │
│  ├── board2d.js   现有 DOM 实现（从 app.js 搬出）      │
│  └── board3d.js   Three.js 实现（动态 import 懒加载）  │
│       ├── scene     相机/灯光/棋盘 mesh               │
│       ├── tokens    棋子/房屋/地标（InstancedMesh）    │
│       ├── labels    DOM 投影文字层                     │
│       ├── fx        粒子/骰子/飘字                    │
│       └── quality   画质档位表 + 自适应                │
└──────────────┬──────────────────────────────────────┘
               │ canvas 上浮（pointer-events 穿透规则）
┌─ L3 DOM 覆盖层（零改动）─────────────────────────────┐
│  弹窗/玩家面板/交易窗/牌桌/聊天/GM 面板/倒计时 ticker   │
└─────────────────────────────────────────────────────┘
```

数据流单向：`S`（服务端整份状态）→ `BoardView.onState(S)` → 画面。渲染器无内部状态、可随时重建（WebGL 上下文丢失恢复的前提）。

---

## 三、BoardView 接口规格（v1 契约）

```js
window.BoardView = {
  mount(rootEl, opts),                // rootEl = #board；opts = { meta, quality }
  onState(S),                         // 全量同步：归属/房屋/地标/挂牌/回合高亮（幂等）
  meta(meta),                         // 'meta' 事件（board + groups），建盘一次
  moveToken(pid, path, teleport),     // 走格动画，返回 Promise（对齐 animateMove 签名）
  rollDice(values),                   // 掷骰动画，返回 Promise（对齐 rollDiceAnim 签名）
  money(pid, amount),                 // 飘字；amount 正负决定样式与音效入口不变
  flashTile(idx, kind),               // kind: 'buy' | 'rent' | 'mortgage' | 'pending'
  shake(),                            // 破产抖动（对齐 #board.shake 语义）
  pick(clientX, clientY) -> idx|null, // 点击拾取（2D 走 DOM 命中，3D 走射线）
  fit(),                              // 视口变化（resize / syncTopbarVar 之后）
  setQuality(level),                  // 'low' | 'med' | 'high' | 'auto'
  dispose()
};
```

**fx 事件 → BoardView 映射**（app.js `socket.on('fx')` 处替换，其余 case 原样）：

| fx type | 现调用 | 改为 | 备注 |
| --- | --- | --- | --- |
| dice | `rollDiceAnim(values)` | `BoardView.rollDice(values)` | 3D 版 520ms 落定 |
| move | `animateMove(pid, path, tp)` | `BoardView.moveToken(...)` | 节奏 165ms/格不变 |
| money | `floatMoney(pid, amt)` | `BoardView.money(pid, amt)` | 3D 用 DOM 投影飘字 |
| bought / rent | sfx / toast | `BoardView.flashTile(idx,'buy')` 叠加 | 视觉补强，不改逻辑 |
| bankrupt | `#board.shake` 520ms | `BoardView.shake()` | 相机微震 |
| card / extraRoll / pot / toast | DOM 弹窗/toast | **不动** | 本来就是覆盖层 |

**app.js 侧被接管的 8 个接缝**（行号见分析文档 §4.1）：`buildBoard` / `updateBoard` / `positionLandmarks` / `syncTokens` / `positionTokens` / `animateMove` / `rollDiceAnim` / `fitBoard` + `gridPos/sideOf`（搬进 board2d，board3d 用 `tileToWorld(i)` 等价物）。2D 路径的 class 语义（`owned/mortgaged/listed/hl`）原样保留；3D 路径维护同名 data 映射表，供回归脚本断言。

---

## 四、3D 场景规格（数值定稿）

### 4.1 坐标与尺寸

| 项 | 规格 |
| --- | --- |
| 世界单位 | 1 格 = 1.0；棋盘 11×11 = 11×11 单位，中心在原点 |
| 棋盘底座 | 11.4×11.4×0.35 圆角盒（挤出桌面感），顶面贴 Canvas 图集 |
| 棋子 | 圆柱 r=0.13 h=0.30，玩家色材质；顶面 emoji 徽章（64×64 canvas 贴图） |
| 房屋 | 盒 0.16×0.10×0.16 绿色，4 栋横排；旅馆 0.24×0.15×0.24 红色 |
| 地标 | 0.2×(0.3+层数×0.25)×0.2 塔体 + 自发光描边（铁路/公用封顶 2 层） |
| 骰子 | 0.5³ 两枚，六面点数 canvas 贴图 |

### 4.2 相机（M1 定稿，M3 可加可选环绕）

| 参数 | 值 | 理由 |
| --- | --- | --- |
| 类型 | 透视 fov 32° | 透视让棋子/房屋有高度层次，又不易把 40 格文字透视变形 |
| 俯角 pitch | 55° | Monopoly Plus 同款观感，四边格文字仍近水平 |
| 偏航 yaw | 0°（正对下边） | 40 格信息密度优先；±15° 拖拽环绕放 M3 且默认关 |
| 距离 | 视高 ≈ 14.5 单位，look at (0, 0.2, 0) | fit() 保证 11×11 全入画 |
| 缩放 | wheel / pinch 调 dolly，clamp 10~20 | 移动端捏合 |

### 4.3 光照与阴影

- 一盏平行光（色温 5000K，强度 2.2）+ 半球环境光；棋盘材质用 MeshStandardMaterial（roughness 0.85）。
- 阴影：单张平行光 shadow map（low 档关闭；med 1024 / high 2048）；只有棋子、房屋、骰子投影。
- **不做**：bloom、体积光、平面反射、动态模糊（分析文档已定案）。

### 4.4 动画时长表（与 2D 逐项对齐，fx 管线不动）

| 动画 | 时长 | 细节 |
| --- | --- | --- |
| 走格 | 165ms/格 | 弧线 hop，顶点高 0.35，落地小 squash（0.9 → 1.0，60ms） |
| 传送 | 340ms | 上升淡出 → 目的地下落出现 |
| 掷骰 | 520ms | 骰子抛掷 2 次弹跳，落定展示 fx values，音效入口不动 |
| 飘字 | 900ms | DOM 投影标签上升 40px + 淡出 |
| 归属高亮 | 1200ms | 地块边缘发光 ring 脉冲 2 次 |
| 当前待办格 | 常驻 2Hz | emissive 呼吸（对齐 `.tile.hl` 语义） |
| 破产抖动 | 520ms | 相机 ±0.06 单位衰减震荡（对齐 CSS shake 时长） |

### 4.5 粒子系统（M3，移植「几猫」模式）

自研实例化 billboard：4 组 InstancedBufferAttribute（pos/axis/col/misc）× 1024 容量，`instanceCount` 动态收放，加法混合 + 深度软粒子。用途：买入金光、收租红色脉冲、建房尘土、破产烟尘。粒子上限低档 128 / 高档 512，全部带 TTL，动画结束自动归零（配合脏标记停帧）。

---

## 五、文字与纹理策略

1. **地块文字一律 DOM 投影**（分析文档风险 #3 定案）：`#labels` 绝对定位层，每次渲染把 40 个 tile 标签 + 棋子名牌 `project()` 到屏幕坐标。相机静止时零开销；仅动相机/动画期间更新。
2. **Canvas 2D 纹理工厂** `tex-factory.js`（借鉴几猫的做法）：
   - 启动时按 `meta` 画 40 格顶面图集（2048×2048，每格 256 槽位：街区色带、地名、价格、图标）→ 一次 `CanvasTexture` 上传。
   - 骰子点面、棋子 emoji 徽章、房屋顶纹（高度图求导算法线，免贴图）同样离屏画好。
   - 归属色 **不画进图集**：用每格独立 tint（材质实例化或顶点色 instancing），归属变化不重绘纹理。
3. 零外部文件：无 .glb、无图片、无字体文件，全部程序化生成。

---

## 六、渲染调度（省电定案）

- **脏标记 + 按需 rAF**：`requestRender(reason)` 置脏 → 有动画/脏时才跑帧，队列空且无动画时停 rAF。回合制动十秒停十秒，静止 0 drawcall。
- 动画统一走内部 `tweens` 表（promise 化），fx 的 await 语义不变。
- `renderer.info.render.calls` 挂到 GM 调试浮层（`?gm=1`），验收线 ≤ 15。

---

## 七、画质档位（URL 参数，不落 localStorage）

| 档 | renderScale | 阴影 | 粒子上限 | 骰子细节 | 备注 |
| --- | --- | --- | --- | --- | --- |
| low | 0.6×dpr | 关 | 128 | 普通盒 | 兜底，auto 兜到这 |
| med | 0.8×dpr | 1024 | 256 | 圆角盒 | 移动端默认 |
| high | 1.0×dpr | 2048 | 512 | 圆角盒+法线 | 桌面默认 |
| auto | — | — | — | — | 读 `UNMASKED_RENDERER_WEBGL` 关键词（mobile/mali/adreno→med） |

`?q=low|med|high|auto`；缺省 auto。切档只改 pixelRatio/阴影/粒子密度，不重建场景。

---

## 八、加载策略与门禁

1. **index.html** 尾部追加一行：`document.write('<script src="render/board-view.js' + q + '"><\/script>')`——与现有 app.js 同一透传机制（`__MP_SHARE_Q`），私密域名子资源 403 问题直接免疫。
2. **Three 懒加载**：`board-view.js` 是普通脚本；解析 `?view=3d` 且**已进入房间**后 `import('./board3d.js' + q)`，board3d 内部再动态 import `/vendor/three.module.js?sharecode=…`（动态 import 允许 query string，普通脚本里也可用）。大厅/2D 路径永远不碰 Three。
3. **boot 遮罩**：Three 首次着色器编译约 300~800ms，加载期间复用现有 `#board` 区域盖进度条（「正在装配 3D 棋盘 / 生成地块贴图 / 准备首帧」），失败自动回落 2D 并 toast 提示。
4. **WebGL 上下文丢失**：监听 `webglcontextlost/restored`，restored 后用最近一次 `S` 全量重建（渲染无内部状态，重建=重放 onState）。
5. vendor：`public/vendor/three.module.js`（r18x 压缩版 ~600KB raw / ~150KB gzip），进仓库锁定版本，禁用 CDN（离线/网关可控）。

---

## 九、里程碑计划

| 阶段 | 内容 | 产出 | 验收标准 | 预估规模 |
| --- | --- | --- | --- | --- |
| **M0 适配层抽取** | 8 个接缝函数搬进 `render/board2d.js`，app.js 改调 `BoardView`；`board-view.js` 路由（此时只有 2D 实现） | render/board-view.js、board2d.js、app.js ~15 处调用点改写 | **像素级一致**（截图 diff）；`.workbuddy/sim/*` 全部回归绿；`?view` 任意值都不影响现有玩法 | 迁移 ~335 行 + 新写 ~80 行 |
| **M1 静态 3D 棋盘** | board3d 场景/相机/灯光/底座/40 格图集/棋子/房屋/地标；onState 幂等同步；DOM 标签投影 | board3d.js、tex-factory.js、labels.js、vendor/three | `?view=3d` 进房可读盘：40 格文字清晰、归属/房屋/抵押视觉正确；只读不交互 | ~550 行 |
| **M2 交互闭环** | `pick()` 射线拾取（命中区 ≥44px）+ clickTile 委托；hl/pending 高亮；wheel/pinch 缩放；flashTile/shake | 交互层 + 回归脚本 regress-3d-view.js | `?view=3d` **可玩完整一局**（掷骰→买地→建房→破产）；2D 路径回归仍全绿 | ~400 行 |
| **M3 动效** | 3D 骰子、走格弧线、传送、飘字、买入光环、实例化粒子；脏标记渲染定型 | fx.js、dice.js | fx 全类型走查（时间轴与 2D 版一致）；静止 10s 无 drawcall；`prefers-reduced-motion` 全关 | ~500 行 |
| **M4 画质与健壮** | 档位表 + auto + GM 调试浮层；context lost 恢复；boot 进度；移动端 512px 实测调优 | quality.js | 高/中/低档切换不重建场景；手机 3 档实测帧率达标（med ≥ 30fps）；杀后台恢复不黑屏 | ~300 行 |
| **M5 灰度发布** | 发布主应用 + 同步 monopoly-playground 壳；线上 polling 环境实测；灰度 opt-in | 线上 `?view=3d` | 线上完整一局；轮询环境下懒加载不拖慢进房（进房 TTFP 2D 路径无回归） | ~150 行 + 发布操作 |

串行推进，每阶段结束跑一次全量回归 + 截图验收（headless chrome，`--window-size=430` 注意 innerWidth=512 的既有校准）。

**工作量合计**：新写 ~1,980 行 + vendor 600KB + 迁移 335 行。无美术资源、无后端改动、无协议改动。

---

## 十、风险与对策（增量项，基础项见分析文档 §七）

| 风险 | 对策 | 责任里程碑 |
| --- | --- | --- |
| 动态 import 在部分旧 WebView 不可用 | 检测 `import()` 失败 → 回落 2D + toast | M1 |
| DOM 标签投影与 2D `getBoundingClientRect` 路径打架 | M0 就把标签渲染收口进 BoardView，两实现共用投影入口 | M0 |
| fx 的 await 时长被 3D 动画拖延破坏节奏（服务端有 pending 超时） | 动画时长表逐项对齐 2D（§4.4）；BoardView 返回的 promise 不得长于 2D 版 +50ms | M2/M3 |
| 三方并行会话共享文件冲突 | M0 只动 app.js 固定行段（§4.1 列表），改动前与其它会话发布的窗口错开；发布前 `git status` 复核 | 全程 |
| 粒子在 polling 轮询下堆积 | 粒子只由本地 fx 事件触发、带 TTL，与服务端心跳无关 | M3 |
| 40 格 3D 化后 GM 面板 `gm:*` 点击选格失效 | GM 走同一 `pick()` 委托，写进 M2 验收 | M2 |

---

## 十一、待拍板点（开工前确认）

1. **相机 yaw**：定稿 0° 正对（信息密度优先）还是默认给 25° 斜角（立体感更强、文字略斜）？→ 计划按 0° 写，M1 出两版截图对比后再定。
2. **房屋形态**：方块堆叠（低多边形、稳）vs 斜顶小屋（味道足、代码×2）？→ 默认方块，M1 验收时看效果。
3. **±15° 拖拽环绕**：做不做？→ 建议 M3 后作为 `?spin=1` 显式 opt-in 再加，默认关。
4. **发布节奏**：M2 即发线上灰度（早反馈），还是 M4 一起发？→ 建议 M2 发，风险面小（opt-in 且可一键回退）。

---

## 十二、明确不做

- 不动 `server.js` / `src/*` / socket 协议 / 任何数值与概率
- 不做自由镜头、指针锁定、碰撞体、第一人称
- 不引 .glb / 贴图 / 字体 / 音频文件（全程序化）
- 不上后处理链（bloom/体积光/反射/动态模糊）
- 不把视图选择、画质写进 localStorage（URL 参数 opt-in）
- 不在大厅加载 Three；不用 CDN 引 Three
