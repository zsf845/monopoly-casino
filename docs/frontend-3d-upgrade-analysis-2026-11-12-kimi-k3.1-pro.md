# 前端 3D / 2.5D 升级可行性分析（含参考作品拆解）

> **生成模型**：`Kimi K3.1 Pro` · WorkBuddy Agent 模式 · 2026-11-12
> 标注来源：客户端模型选择器显示为 Kimi K3.1 Pro（2026-11-12 21:50 用户确认）。
> 会话记录内的 `model` 字段是路由别名（记录为 `deepseek-v4.1-flash`），**不作为模型依据**。
> 本文所有结论均为当场实测（源码行号 / 字节数 / 关键词计数），非模型记忆推断。

> 2026-11-12 · 只做分析与方案，**未改任何游戏代码**
> 参考文件：`.workbuddy/ref3d/ref3d.html`（1,425,707 字节 / 6,214 行 / 单文件）
> 现状盘面：`public/app.js` 7,169 行 · `public/style.css` 2,105 行 · `public/index.html` 253 行

---

## 一、结论先行

1. **能改，而且逻辑确实不用动。** 服务端是唯一真相源，前端只消费 `socket.on('state')` 的整份 `S`
   然后渲染。渲染层是「`S` 的纯函数」，天然可插拔 —— 全前端只有 **约 335 行（3.6%）** 跟棋盘画面绑定。
2. **参考作品值得抄的是「工程骨架」，不是「画面技法」。** 它是一款 FPS：体素盐碱地、体积雾、平面反射、
   动态模糊、指针锁定、弹道 —— 这些搬到棋盘上只会把移动端 GPU 拖死。
3. **推荐两步走，不要一步到 3D：**
   - **阶段 A（2.5D / CSS 3D 倾斜）**：零依赖、约 300~450 行、可一键关回平面、文字仍清晰。
   - **阶段 B（Three.js 正交等距）**：真正有纵深、房屋立体、镜头可轻微环绕，约 1,200~1,800 行 + 约 0.7 MB 包体。
   两阶段共用同一个「渲染适配层」接口，阶段 A 的产物不是废案，是阶段 B 的兜底降级路径。
4. **不建议做自由镜头 3D。** 40 格信息密度 + 手机 512px 宽，自由镜头等于让玩家在棋盘上迷路。

---

## 二、参考作品到底用了什么（逐项核实）

### 2.1 文件形态

| 项 | 实测 |
| --- | --- |
| 体积 | 1,425,707 字节（≈1.36 MB），单文件 |
| `<script>` 数量 | **1 个**（第 359 行起，压缩产物；行数多是 GLSL 模板字符串换行） |
| `<style>` 数量 | 1 个（第 8 行，内联全部 UI 样式） |
| 引擎 | Three.js **r180**（`REVISION = "180"`），打包进同一文件 |
| 外部资源 | **0**：无 `.glb` / `.gltf`、无 `data:image`、无贴图文件、无 `data:audio` |
| 打包方式 | esbuild 风格的 IIFE 单包（全部局部变量名已混淆成 `Ev` / `Vb` / `Xq`） |

**关键判别**：这是一份「零资源」（0-asset）作品。所有几何、材质、噪声都在代码里生成。这一点对你有决定性
参考价值 —— 意味着「不做美术外包也能有画面」，代价是代码量全部压在 JS 里。

### 2.2 分层结构

三层，和你的项目结构其实同构，只是方向相反：

| 层 | 参考作品 | 你的项目 |
| --- | --- | --- |
| 渲染 | `<canvas id="view">` 全屏 WebGL | `#board` CSS Grid（DOM） |
| UI | `<div id="ui">` 绝对定位覆盖层，`pointer-events:none`，子元素按需 `auto` | `#board` 之上一堆弹窗/面板（DOM） |
| 引导 | `#boot` 遮罩 + 进度条，压住着色器编译的 1~2s 白屏 | 无（DOM 首帧就出） |

### 2.3 画面技法（可验证的部分）

| 技法 | 证据 | 对棋盘是否有用 |
| --- | --- | --- |
| 自研材质体系 `saltline` | 前缀 `SL_` 出现在 GLSL 常量、`customProgramCacheKey`、`SL_TRIPLANAR` 分支 | 部分（三平面映射可用于「房屋贴砖」） |
| 用 `onBeforeCompile` 注入 Three 内置 chunk | `fragmentShader.replace("#include <map_fragment>", …)`、`#include <roughnessmap_fragment>` 等 4 处 | ❌ 强耦合 Three 内部实现，升级即碎 |
| 高度图求导算而非法线贴图 | `float gx=(r-l)*0.5+(ru+rd-lu-ld)*0.25` → `normalize(vec3(-gx,-gy,1))` | ✅ 思路可借：无贴图也能有凹凸 |
| 后处理链 | `copyDepth` 深度预通道、bloom（32 处）、motion blur、planar reflection、`volSteps` 体积光步数 | ❌ 移动端直接砍掉 |
| 阴影 | `shadowMap` 配置对象、`PCFSoft` / `VSM`、2048~4096 尺寸 | ✅ 只要一张 1024 的平行光阴影 |
| 合批 | `BatchedMesh`、`InstancedMesh`、`mergeGeometries` 三件套都在包里 | ✅ **必抄**，40 格 × 房屋 = 上千 mesh |
| 程序化音频 | `createBufferSource` 合成，无音频文件 | ✅ 你已经在用 `beep()`，同思路 |
| 画质档位表 | 见 2.4 | ✅ **必抄** |
| 自适应分辨率 | `setPixelRatio(X * ne)`，`ne` 是渲染缩放 | ✅ **必抄** |
| 输入 | `requestPointerLock`、Gamepad、触摸摇杆 | ⚠️ 只留「拖拽微调视角」 |

### 2.4 画质档位（原文数据，可直接抄成你的配置表）

```js
{ name:'low',    scale:.70, msaa:0, shadow:2048, tex:512,  volSteps:12, ao:false, planar:0,  bloom:true, motionBlur:false, rain:.5 }
{ name:'medium', scale:.85, msaa:2, shadow:2048, tex:1024, volSteps:16, ao:true,  planar:.5, bloom:true, motionBlur:false, rain:.8 }
{ name:'high',   scale:1.0, msaa:4, shadow:4096, tex:1024, volSteps:24, ao:true,  planar:.5, bloom:true, motionBlur:true,  rain:1  }
{ name:'ultra',  scale:1.0, msaa:4, shadow:4096, tex:2048, volSteps:40, ao:true,  planar:1,  bloom:true, motionBlur:true,  rain:1  }
```

它的做法是**一张表驱动全场景**（阴影分辨率、纹理尺寸、后处理开关、粒子密度全都指过去），
切档不用重建场景，只改 `renderer.setPixelRatio` 与几个 uniform。这个结构你可以直接照搬，
值换成棋盘语境：`shadow / aa / renderScale / buildingDetail / particleRate`。

### 2.5 规模分层（估算）

按 `saltline` 首次出现的字节位（751 KB）推算：

| 部分 | 约占 |
| --- | --- |
| Three r180（压缩） | ≈ 700 KB |
| 游戏代码 + GLSL + UI 模板 | ≈ 660 KB |

即「引擎和游戏各占一半」。你如果只抄游戏侧的写法，等于抄了一份 660 KB 的工程实践。

---

## 三、可借鉴 / 不可借鉴清单

### ✅ 直接抄

| # | 做法 | 落到你项目哪里 |
| --- | --- | --- |
| 1 | canvas + DOM 覆盖层分离 | 现在就是 DOM-first，反过来正好：3D 只接管棋盘壳，弹窗原样浮在上面 |
| 2 | 单张画质配置表 | 新增 `QUALITY` 常量，`?q=low/med/high` 切换 |
| 3 | 自适应 `renderScale` | 按 30 帧滑窗调 0.6~1.0，手机弱 GPU 兜底 |
| 4 | 合批（Instanced / Merge） | 房屋、地标、棋子全部实例化，drawcall 控制在个位数 |
| 5 | 零外部资源、全程序化 | 3D 版不引入任何 `.glb`，全部 `BoxGeometry` + 顶点色 |
| 6 | 启动遮罩压编译期 | 3D 版首次着色器编译会卡 300~800ms，用 boot 条盖住 |
| 7 | 高度图求导算法线 | 房屋砖墙、柏油路面，不用贴图也有细节 |
| 8 | 调试浮层（fps / drawcall / dpr） | 挂到 GM 面板（`?gm=1`）里，不进普通玩家视野 |

### ❌ 不要抄

| 做法 | 为什么 |
| --- | --- |
| 注入 Three 内置 chunk（`onBeforeCompile` + `#include` 替换） | r180 的 chunk 名一升级就全断，等于把项目钉死在某个版本 |
| 体积光 / 平面反射 / bloom / 动态模糊 | 棋盘是俯视静态构图，这些纯烧 GPU，移动端直接掉到 20 帧 |
| 指针锁定 / 自由镜头 / 碰撞体 | 回合制棋盘不需要移动控制，加了反而挡住点击 |
| 单文件 1.36 MB 内联打包 | 你线上是 polling 长轮询（网关 15.87s 掐 GET），首包必须瘦，Three 应该**进房后**再懒加载 |
| 持续 RAF 渲染 | 回合制动一下停十秒，应该「脏标记 + 按需渲染」，静止时零 drawcall（省电、省风扇） |

---

## 四、你项目里「可替换的那一层」在哪

数据流是单向的，这是能安全改前端的根本原因：

```
src/engine.js（权威）→ server.js → socket 'state' → 前端 S → 渲染
```

前端**不存游戏状态**（这条是项目硬规则），所以渲染器只需实现「给定 `S`，画出画面」。

### 4.1 需要接管的函数（`public/app.js`）

| 函数 | 行号 | 行数 | 职责 | 3D 化后 |
| --- | --- | --- | --- | --- |
| `gridPos` / `sideOf` | 663–672 | 10 | 格号 ↔ 行列、色带朝向 | 换成 `tileToWorld(i)` |
| `buildBoard` | 773–815 | 43 | 建 40 个 `.tile` DOM | 建 40 个 mesh（或保留 DOM 加 `translateZ`） |
| `updateBoard` | 816–906 | 91 | 归属/抵押/挂牌/建筑等级同步 | → `setTileState(i, cell)` |
| `positionLandmarks` | 907–960 | 54 | 地标徽章定位 | → 地标 mesh 的 y 轴偏移 |
| `syncTokens` | 961–988 | 28 | 棋子增删、当前回合描边 | → `syncTokens(list)` |
| `positionTokens` | 989–1023 | 35 | 按格子 rect 算棋子坐标 | → `tokenToWorld(pid)`（**核心替换点**） |
| `animateMove` | 1024–1044 | 21 | 逐格跳跃 + 音效 | → 保留调用节奏，只换插值目标 |
| `fitBoard` / `scaleTiles` | 7116–7169 | 53 | 等比缩放 + 字号缩放 | 3D 版改 `camera.updateProjectionMatrix()` |

合计 **≈ 335 行**。其余 **≈ 6,834 行**（交易窗、资产管理、玩家信息、牌桌、聊天、赠礼、GM 面板）
**一行都不用动** —— 它们全是 DOM 弹窗，浮在 canvas 之上。

### 4.2 需要新建的

```
public/render/
  index.js      // 适配层：export 统一接口 + 选择实现
  board2d.js    // 把上面那 335 行搬过来（阶段 0 的产物，永不作废）
  board3d.js    // Three.js 实现（阶段 2）
  quality.js    // 画质表 + 自适应 renderScale
```

统一接口（草案）：

```js
export const BoardView = {
  mount(rootEl, opts),           // 建场景 / canvas
  fit(),                         // 视口变化
  onState(S),                    // 全量同步（唯一数据源）
  moveToken(pid, path, teleport),// 走格动画，返回 Promise 或回调
  flashTile(idx, kind),          // 买入/收租/抵押高亮
  pick(clientX, clientY),        // → tileIdx | null（点击拾取）
  setQuality(level),             // low | med | high
  setMode('flat' | 'tilt' | 'iso'),
  dispose()
};
```

开关走 **URL 参数**（不落 localStorage，符合项目既有规则）：

```
?view=3d      # 3D 版本
?view=tilt    # 2.5D 倾斜
（缺省）      # 现在的平面版
```

---

## 五、三条路线对比

| 维度 | **A. CSS 3D 倾斜** | **B. Three 正交等距** | **C. Three 透视自由镜头** |
| --- | --- | --- | --- |
| 新增依赖 | 0 | Three r180（tree-shake 后 ≈500~700 KB raw / ≈170~190 KB gzip，**估算待实测**） | 同 B |
| 新增代码 | ≈300~450 行 | ≈1,200~1,800 行 | ≈2,200~3,000 行 |
| 改现有代码 | `#board` 加 `transform` + 房屋改伪 3D | 替换 §4.1 那 335 行 | 同 B + 镜头/碰撞/路径 |
| 视觉上限 | 俯视 45° 等距，房屋是挤出块 | 真纵深，可绕轴 ±15°，光柱/阴影 | 最自由，但棋盘容易看不到全貌 |
| 文字可读性 | **最好**（DOM 文字，只做透视压缩） | 好（DOM 投影标签） | 差（文字随视角变形） |
| 手机 512px 表现 | 稳（走 GPU 合成层，无 WebGL） | 需实测，估 40~60 帧 | 大概率 <30 帧 |
| 可回退性 | **一键关掉（删一个 class）** | 保留 `board2d` 兜底 | 同 B |
| 主要风险 | `overflow:hidden` 与 `preserve-3d` 冲突；`z-index` 排序要靠 `translateZ` | 首屏包体、WebGL 上下文丢失、拾取命中 | 同 B + 玩家迷路 |
| 建议 | **先做（阶段 1）** | **再做（阶段 2，正式形态）** | **不做** |

**为什么 A 不是一个「玩具方案」**：你的棋盘本来就是 11×11 CSS Grid，40 个格子是 40 个 div。
给 `#board` 挂 `perspective(1200px) rotateX(24deg)`、给格子加 `translateZ(层数×6px)`，
视觉上就是标准的「桌游俯视 2.5D」；房屋/旅馆/地标都是叠起来的块，比 Three 版本还省事，
而且**中文店铺名一行都不用重排**。这是性价比最高的第一步。

---

## 六、分阶段实施

| 阶段 | 内容 | 验收标准 |
| --- | --- | --- |
| **0** | 抽出 `render/index.js` + `board2d.js`，把 §4.1 那 335 行原样搬过去，默认走 2D | 外观与当前**像素级一致**；`.workbuddy/sim/*` 回归全绿 |
| **1** | `board3d` 之前先做 `tilt`：`#board` 倾斜 + 房屋立体块 + 棋子高度 + 阴影 | `?view=tilt` 可玩完整一局；`?view` 缺省时零变化；手机不卡 |
| **2** | `board3d.js`：Three 正交等距，40 格合批、InstancedMesh 房屋、DOM 投影标签、`pick()` 拾取 | `?view=3d` 可玩完整一局；drawcall ≤ 10；静止时 0 drawcall |
| **3** | 动效：掷骰落桌、走格弧线、收租飘字、地标光柱、破产倒塌 | 事件驱动，不用常驻 RAF；`prefers-reduced-motion` 时全关 |

阶段 0 是纯重构，**风险为零但必须做** —— 不做这一步，后面所有改动都会和现有 7 千行纠缠在一起。

---

## 七、风险清单（结合项目已踩过的坑）

1. **私密域名子资源 403**：`index.html` 里三个子资源靠 `__MP_SHARE_Q` 透传 sharecode。
   新增 `three.module.js` / `board3d.js` 要么同样透传，要么依赖首访 cookie（已实测网关会种 30 天
   HttpOnly cookie）。**结论：用动态 `import()`，路径自己拼 `__MP_SHARE_Q`，别写成静态 `<script src>`。**
2. **线上 WS 走不通、退化为 polling**，网关 15.87s 就掐长轮询 → 首包每 MB 都是进桌延迟。
   **Three 必须在「进入房间后」懒加载**，大厅一律不碰。
3. **移动端有效宽度 ≈ 512px**：3D 棋盘每格可能只有 30px，3D 文字必糊。
   **结论：文字标签一律 DOM 投影（`transform: translate(x,y)`），不做字体图集。**
4. **`overflow:hidden` 与 `transform-style:preserve-3d` 互斥**：`.tile` 现在有 `overflow:hidden`，
   CSS 3D 路线必须给它开洞，否则房屋块会被裁掉。
5. **WebGL 上下文丢失**：手机切后台回来会 `webglcontextlost`，必须监听并重建场景，
   否则玩家回来看到一片黑（这个 bug 在线上最难排查）。
6. **拾取命中**：`clickTile` / GM / 交易高亮的点击目前都打在 `.tile` 上。3D 版必须复刻
   `pick(x,y) → idx`，且命中区域要比视觉格子略大（手指目标 ≥44px）。
7. **回归语义**：`owned / mortgaged / listed` 这些 class 被动画与测试引用，3D 版要么保留 DOM 语义，
   要么建立一一映射表，别让 `positionLandmarks` 之类的老代码静默失效。
8. **省电**：参考作品是持续 RAF；你必须「脏标记 + 事件驱动渲染」，静止时不 `render()`。

---

## 八、明确不做

- 不动 `src/engine.js` / `server.js` 一行（逻辑零风险是这次升级的前提）
- 不做自由镜头、不做碰撞体、不做第一人称
- 不引入 `.glb` 美术管线、不引入字体图集、不引入音频文件
- 不上 bloom / 体积光 / 平面反射 / 动态模糊
- 不在大厅首屏加载 Three
- 不把画质设置写进 localStorage（按项目规则，走 URL 参数）

---

## 九、需要你拍板的点

1. 视觉目标：**俯视等距（不转镜头）** 还是 **可轻微绕轴 ±15°**？
2. 2.5D 倾斜版是否值得做（阶段 1），还是直接跳到 Three（阶段 2）？
3. 房屋形态：**方块堆叠（低多边形、最稳）** 还是 **斜顶小房子（更有味道、代码翻倍）**？

---

> 本文档由 **Kimi K3.1 Pro** 生成 · 2026-11-12 · WorkBuddy Agent 模式
> 证据链：参考作品拆解基于 `.workbuddy/ref3d/ref3d.html` 的关键词计数与字节位；
> 项目现状基于 `public/app.js`、`public/style.css`、`src/engine.js`、`server.js` 的当场读取。
