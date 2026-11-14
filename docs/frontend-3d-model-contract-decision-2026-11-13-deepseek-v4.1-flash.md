# 3D 棋盘：模型契约与三档房子决策记录

> 生成模型：DeepSeek-V4.1-Flash ｜ 日期：2026-11-13 ｜ 工作树：`monopoly-playground-3d-full` / `feat/3d-board-full`
> 标注约定：**【实测】**＝读源码 / GL 探针 / 截图验证；**【推断】**＝按架构经验估算，未实测。
> 本文只做决策记录，**不含实现代码**。主分支 `main`（HEAD `3860a53`）未改动。

---

## 0. 结论速览

| 问题 | 结论 |
|---|---|
| 房子分几档 | **3 档模型 + 1 个空态**（低 / 中 / 地标），映射 `houses 1~2 / 3~4 / 5` |
| 模型来源能否参考 ref-game | **能，且我们已经在做同构的事**；值得抄的是它的「Builder + 注册表 + 静动分离」契约层，不是具体造型 |
| 要不要引入 GLTF | 骨架期**不引入**；房子/地标仍走程序化几何。Q 版人物是唯一例外，单列待定 |
| 下一步 | S0 ✔、S1 ✔、**S2a ✔**（40 格棋盘骨架 `preview-board-skeleton.html`）；下一步 S2b 接真 state + 棋子 |

---

## 1. 决策一：房子按等级分三档不同模型

### 1.1 与 2D 语义的对齐【实测】

2D 棋盘 `src/board.js` 的 `houses` 取值 `0~5`，`5` 即旅馆；`landmark` / `owner` / `mortgaged` 为运行时字段。三档映射：

| 契约 key | houses | 模型 | 摆放数量 | 视觉 |
|---|---|---|---|---|
| `empty` | 0 | — | 0 | 空地 / 待售（可留待售牌、建材） |
| `house.low` | 1 | 小屋（1 个模型） | **1** | 1 栋低层小屋 |
| `house.low` | 2 | 小屋（复用） | **2** | 2 栋低层小屋 |
| `house.mid` | 3 | 大楼（1 个模型） | **1** | 1 栋中高层楼 |
| `house.mid` | 4 | 大楼（复用） | **2** | 2 栋中高层楼 |
| `house.landmark` | 5 | 地标（1 个模型） | **1** | 1 个特色地标 |

**用户已拍板（2026-11-14）**：「用纯三档模型，每档内用模型数量 1 和 2 表示」。
模型资源仍只有 **3 个 + 1 空态**，共展开成 **6 个视觉态**；8 个重点城市的专属地标属于 `house.landmark` 的后续替换项，S0 不铺。

### 1.2 档内数量规则（已确认）

每档内部统一用「**摆 1 个 / 摆 2 个**」区分该档的前后两级，**与 `houses` 的绝对值脱钩**：
`low` 是 1→2 栋、`mid` 也是 1→2 栋，数量规律完全一致，档与档靠**造型体量**区分。

映射公式【实测：已写成 `docs/model-contract.js` 并跑断言】：

```js
const TIERS = ['low', 'mid', 'landmark'];
function modelsFor(houses) {
  if (houses <= 0) return { tier: 'empty', count: 0 };
  const tier  = TIERS[Math.ceil(houses / 2) - 1];   // 1,2→low  3,4→mid  5→landmark
  const count = houses % 2 === 1 ? 1 : 2;           // 奇数→1 个，偶数→2 个
  return { tier, count };
}
```

逐值展开：

| houses | 0 | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| 档 | empty | low | low | mid | mid | landmark |
| 摆放数量 | 0 | 1 | 2 | 1 | 2 | 1 |

> **一个默认值待顺手确认**：`landmark`（houses 5）只有一级，按公式落在「奇数 → 1 个」。
> 我按 **1 个**处理【推断】：地标是单体建筑（摆两座东方明珠很怪），且满级靠造型体量而非数量收尾。
> 若你要「满级摆 2 个」或「地标单独一套规则」，改 `modelsFor` 一行即可，不影响其它 5 态。

对比上一轮的两个候选：这个方案比 A 更整齐（A 的 `mid` 会突然摆 3~4 个，档间数量跳变），
又比 B 多保留一层信息（B 的 1/2、3/4 完全同形）。天然适配 `InstancedMesh`：数量＝`instance.count`，**零额外 drawcall**。

### 1.3 契约接口（S0 数据层已落地）

`docs/model-contract.js`：`Models.get(kind, level)` 返回占位体描述，`modelsFor(houses)` 返回 `{ tier, count, key }`，
`Models.register(key, desc)` 是**唯一替换入口**。调用点只传 `kind`（house / token）与 `level`，不碰坐标、材质、合批桶。
验收标准：**替换任一占位体时，调用点 diff = 0**（只改注册表），已由 `.workbuddy/sim/regress-model-contract.js` 断言。

本轮只落**数据层**，严格守住 S0 边界：不铺 40 格、不接 state、不做镜头、不碰现有 `preview-*.html`。

渲染层已跟进：`docs/preview-model-contract.html`——6 视觉态最小预览（桌面 6×1 / 手机 3×2），
只消费 `MP3DModels`，**不硬编码任何 size / color**。端到端验收【实测】：
把 `house.mid` 注册成红色圆柱（`geo:'cyl', color:'#c0504d'`）后 `rebuild()`，
`h3`/`h4` 两格变圆柱、其余四格不变、`drawcall 26` 不变——**HTML 一行未改**。
成本：`drawcall 26 · 三角形 242`（换成 12 段圆柱后 350）。

---

## 2. 决策二：ref-game 环境建模方案拆解

### 2.1 实测方法与边界【实测】

对象：`docs/ref-game.html`（副本在 `.workbuddy/ref/`），1.4 MB / 6,214 行 / 1,422,128 字符，单 `<script>` 自包含、无外部 import。three.js 内联在前（约 0~744k），游戏代码在后。压缩混淆，函数名多为短名，故以**函数体 + 运行时 GL 数据**为证据，不用关键字计数下结论。

### 2.2 方案全貌【实测：读源码 + 上一轮 GL 探针】

九条，按与「可替换模型」的相关度排序：

1. **零外部模型资源**。`GLTFLoader` / `OBJLoader` / `FBXLoader` 均 0 次；全部基础图元程序化拼装（Box/Cylinder/Cone/Sphere/Plane/Extrude/Lathe/Shape/Torus）。1.4 MB 装得下正是因为没有模型文件。
2. **自建 Builder DSL**（@1005714 返回对象）。一套图元函数：`box, slab, cyl, tube, rod, ibeam, quad, decal, label, stairs, catwalk, stack, place, col`，配 `rng / rnd / seed`（确定性随机）与 `M() / MI()`（材质查表）。一个模型 = 一串 `add()` → `build()` 合成单 Mesh。`crane`（@1064828）就是这么搭的。
3. **自建静态合并器 `By()`**（@744140）。按「材质 uuid + castShadow + receiveShadow + layers.mask」分桶，几何 `clone().applyMatrix4(matrixWorld)` 烘焙后焊成 `level-merged`（@1041915）。`noMerge` / SkinnedMesh / InstancedMesh / 多材质者跳过。
4. **静动分离**：`staticRoot` 全合并，`userData.noMerge` 的物件 `attach` 到 `dynRoot`（@1040933）；会动的起重机吊具就标了 `noMerge`。
5. **图集 + UV 重映射**：`rb()`（@1005921）把所有 `material.name==='label'` 的小图打包进 ≤2048 图集，逐 geometry 改写 uv，产出 `label_atlas`（@1007295）。
6. **程序化贴图**：`Hb(256)`（@1143902）用三层 canvas + 径向渐变生成贴花/法线，不加载图片文件。
7. **固定容量对象池**：预分配 `Float32Array` + `DynamicDrawUsage`（@1170446），运行时零 GC。
8. **材质分级 + 雾**：Standard / Lambert / Basic / Phong 混用，`receiveShadow` 跟材质类型挂钩；远景用解析雾融进地平线色。
9. **`lod` 不是几何 LOD**【实测】：那 16 处全是 GLSL 里的 `textureLod`（水面反射 mip 模糊），游戏没有 three.js `LOD` 类、没有几何分级。上一轮我提的「契约里带 LOD」是**我们自己的建议**，不是从 ref-game 借鉴的，别记混。

### 2.3 与我们现有代码的关系【实测】

| | ref-game | 我们 `preview-level-ladder.html` | 我们的 `preview-3d-board.html` |
|---|---|---|---|
| 图元构造 | `Builder.add()` → `build()` 焊接 | `ibAdd(geo, mat, cast, xform, color)` → 分桶 `InstancedMesh` | 4 个 `InstancedMesh`（40 格体 / 色带 / 24 房 / 4 旅馆） |
| 分桶 key | 材质 + 投影旗标 + 图层 | 几何 + 材质 + 是否投影 | 同左 |
| 单点更新成本 | 高（要重焊整块） | 低（改 `instanceMatrix`） | 低 |

**同一思路的两种实现**：都是「程序化、零外部资源、按 key 合批」。差别在更新方式——焊接适合不变的世界，实例化适合每回合变的棋盘。

---

## 3. 可借鉴 / 不可照抄

### ✅ 可借鉴（按 ROI）

| 借鉴点 | 落到我们哪 | 前置代价 |
|---|---|---|
| **Builder + 注册表** | 就是 S0 的「模型契约」：`ibAdd` 已经 Builder 了，缺的是把它从散落的 14 个造型构造点收成一张 `Models` 表 | 约 30~50 行【推断】 |
| **静动分离** | 底板 / 边框 / 地面 / 路灯 → 静态合并；格子建筑 / 棋子 → 动态实例 | 低 |
| **图集 `rb()`** | 铭牌 `signTex()` 现在每城一张 CanvasTexture（22 城 = 22 张），可打包成 1 张 + 改 UV | 中（要动 UV） |
| **`seed` 确定性随机** | 空地上的树 / 建材随机摆放必须可复现，否则同房间两次渲染不一致 | 低 |
| **固定容量池** | S3 棋子行进、飘字、骰子时直接套，别 `add/remove` | 低 |

### ❌ 不可照抄

1. **「整个 level 焊成一个 mesh」不行**。ref-game 是第一人称静态场景，一次生成几乎不变，代价是 93.8 MB buffer 一次性上传；我们棋盘每回合 `houses/owner/landmark` 都变，焊死后改一格要整块重传。只把真正不动的合并。
2. **Q 版人物程序化做不出来**。ref-game 环境里没有可见人物模型（第一人称），它没解决这个题。程序化几何能造房子和起重机，造不出有辨识度的 Q 版人。这块要么 GLTF、要么手搓简化几何（球 + 胶囊 + 贴图脸），**单独定，不混进 S0**。
3. **shader 质感先别抄**。`onBeforeCompile` 6 处、自定义雾/水面/反射属于精修期，和「骨架期用最简单模型」直接冲突，排到 S4 之后。

### ⚠️ 一条实测更正（已同步到成本对比文档）

`frontend-render-cost-vs-refgame-*.md` 第四节第 1 条原写「`mergeGeometries` 出现 8 次」作为代码证据 —— **错的**：8 次全部是 three.js 内联库 `BufferGeometryUtils` 的实现体（偏移 737700~739802），不是游戏调用。结论靠运行时 GL 数据（1,681 普通 draw vs 20 instanced）和 `By()` 函数体仍成立，依据已换成这两条。**教训：压缩单文件的关键字计数会数到库源码，必须先定位函数体。**

---

## 4. 排期不变（沿用上一轮 S0~S4）

| 阶段 | 交付 | 明确不做 |
|---|---|---|
| **S0** | 模型契约 + 注册表（3 档房子 + 方块棋子），调用点 diff = 0 | 任何精致造型 |
| **S1** ✔ | 自由镜头：滚轮/捏合缩放、拖拽旋转、右键/双指平移、双击复位 | 动画 |
| **S2a** ✔ | 40 格真实棋盘 + 六态房子（假 state）+ 镜头；`preview-board-skeleton.html` | 真 state、棋子、动画 |
| **S2b** | 接真 state（只读）：`S.board[i].{owner,houses,landmark,mortgaged}` + 玩家棋子 | 美术 |
| **S3** | 行进路线：消费 `path` 逐格插值 + 多人同格偏移 | 人物模型 |
| **S4+** | 逐个替换：Q 版人物 → 精致高楼 → 8 城地标 | — |

硬规则不变：**收支全在服务端，前端只读 state + 发指令 + 动画**；玩法/视图交互用 URL 参数显式 opt-in，不用 localStorage。

### 4.2 S2a 实测记录（2026-11-14）

`docs/preview-board-skeleton.html`：40 格真实棋盘 + 六态房子 + S1 镜头，**整合而非重做**。

| 项 | 实测 |
|---|---|
| 几何来源 | `gridPos / tileRect` 与 2D `src/board.js` 逐格一致；`1.55fr + 9×1fr` → `CORNER=1.55, U=1` |
| 房子来源 | 纯 `MP3DModels.modelsFor(houses)` → `Models.get('house', tier)`，渲染层不写死任何尺寸/颜色 |
| 合批 | 格板 1 批（40 instance）+ 色带 1 批（22）+ 房子三档各 1 批 → **drawcall 12~13 · 三角形 1,064** |
| 换档验收 | `__MPB.setHouses({1:0,3:5,6:4,9:2,11:0,13:5})` → 桂林变空地、丽江/长春变地标、兰州 4 栋、西宁 2 栋，HUD 同步 `16/22 · 空地 6 · 地标 3`；**渲染代码零改动** |
| 标签 | 只给已盖房的地块显示（`城市 + N栋/地标`），DOM 投影 + 边界夹取；拉远淡出以**当前预设 d 为基准**，不写死绝对值 |

⚠️ 两个本轮踩到的坑：

1. **底座与地块之间一直有道悬空缝**（继承自 `preview-3d-board.html`）：`base.position.y = -Y0/2` 让底座顶面在 y=0，
   而地块底面在 y=Y0，中间整段是空气。俯视下看不出来，但拉近就是一道死黑。改为 `base.position.y = Y0/2`（顶面 = Y0）。
   判据：**任何"贴面"关系都要核对 y 坐标的绝对值，不能靠截图看着像。**
2. **竖屏标签被整体抹掉**：淡出公式 `(view.d - 9) / 12` 写死绝对值，竖屏预设 d=22 → 系数直接饱和到 1，opacity 0.12。
   改为以 `presetView().d` 为基准。判据：**凡是"按距离变化"的视觉参数，都必须相对于预设距离，不能写死的世界坐标距离。**

竖屏取景的结构性约束（与 level-ladder 同一结论）：`aspect 0.462` → 横向半角只有 `tan(33°)×0.462 = 0.30`，
12.1 单位宽的棋盘必须 `d ≈ 21` 才装得下，此时 1 格 ≈ 28px。**整盘可见就必然小**，看清细节只能靠捏合放大（d 下限 4）。

### 4.1 S1 实测记录（2026-11-14）

镜头改为球坐标 `{d, el, az, tx, ty, tz}`，`applyCam()` 与 `rebuild()` 解耦（重建场景不再重置视角，
只在 `resize` 变布局时回预设）。实测【真实鼠标事件，非直接改 view】：

| 操作 | 实测变化 | 结果 |
|---|---|---|
| 左键拖拽 120px / 30px | `Δaz = -0.600`、`Δel = -0.150` | ✔ |
| 滚轮下滚 120 | `d 7.60 → 8.51`（拉远） | ✔ |
| 右键拖拽 60×20 | `Δtx +0.214`、`Δtz +0.282`（内容跟手） | ✔ |
| 双击 | 帧与预设帧**逐字节相同**（md5 一致） | ✔ |

夹取范围 `d ∈ [2.2, 40]`、`el ∈ [0.12, 1.38]`（防翻转、防贴地）。雾跟随 `view.d`，拉远时远处照样渐隐。

⚠️ 两个踩到的坑（都写进 `.workbuddy/shot.js` 注释）：

1. **交互只改了 `view`，相机没动**——`requestRender` / `renderNow` 原本只调 `renderer.render`，忘了先 `applyCam()`。
   表现为“截图里视角没变”，很容易误判成截图工具坏了。
2. **headless 截图拿到旧帧**：不启 `Page.startScreencast` 时 `captureScreenshot` 返回 EVAL 之前的帧；
   启了但**不 ack**（`Page.screencastFrameAck`）也只出第一帧。现在脚本直接拿 screencast 帧当截图。

---

## 5. 待确认清单

1. ~~档内数量：方案 A／方案 B~~ → **已确认（2026-11-14）**：纯三档，每档内用模型数量 1 和 2 表示。
   唯一遗留：`house.landmark` 摆 1 个（默认）还是 2 个，见 1.2 的默认值说明。
2. `house.landmark` 骨架期用 1 个通用占位，还是直接上 8 个重点城市专属地标？（建议前者）
3. Q 版人物的模型来源（GLTF / 手搓简化几何）—— S0 不阻塞，S3 前定即可。

---

**更新记录**：2026-11-14 按用户拍板改写 1.1 / 1.2 节（纯三档 + 档内 1/2 数量），落地 1.3 的 S0 数据层，关闭待确认第 1 项。

*本文由 DeepSeek-V4.1-Flash 生成。数据来源：ref-game 源码逐段读取、前序 GL 渲染探针与 headless 真视口截图、`docs/model-contract.js` 的 node 断言；标注【推断】处未做实测。*
