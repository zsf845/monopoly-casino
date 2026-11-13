# 渲染成本对比：当前立体小镇版本 vs 1.4 MB 参考游戏

> 生成模型：**DeepSeek-V4.1-Flash**（2026-11-13）
> 对照物 A：`docs/preview-diorama-town-batched.html`（本项目合批版，40 格棋盘小镇）
> 对照物 B：`docs/ref-game.html`（1.4 MB 单文件 Web 3D 游戏，主菜单港区场景）
> 标注约定：**实测** = 本机测得、数字可复现；**推算** = 由实测数据直接换算；**推断** = 原理或业界经验，未在本项目实测。

---

## 一、结论先行

两份东西的成本结构**不在同一个量级，也不该在同一个量级**——B 是开放世界第一人称场景，A 是 40 格棋盘的等距微缩模型。所以「B 比 A 贵」不是问题。

真正值得抄的是 **B 用更少的绘制调用装了 11 倍密的几何**：同样的 drawcall 数量级，B 每次塞 6,600 个三角形，A 只塞 602 个。这说明 A 的批次切得太碎，而不是 A 画得太多。

按 ROI 排序，最该动的是四刀，前三刀都只是一行代码：

| # | 改动 | 现状 → 目标 | 收益 | 证据等级 |
|---|---|---|---|---|
| 1 | DPR 上限 2 → 1.5 | 像素 −44% | 移动端填充率直接减半 | 推算 |
| 2 | 阴影贴图 2048 → 1024 | 4.19 MP → 1.05 MP | 显存 −75%，阴影 pass 填充 −75% | 推算 |
| 3 | 相机 far 400 → 60 | 深度区间收紧 6.7× | 深度精度改善，无绘制量变化 | 实测（当前 far=400，场景仅 12.1 单位见方） |
| 4 | 材质 Standard → Lambert | PBR 占比 100% → 约 25% | 片元成本 −50~70% | 推断（着色器指令数）+ 参考游戏反例 |

第 5 刀（批次重排）工程量最大但天花板最高：42 个 InstancedMesh 压到 12 个左右，drawcall 从 73 降到约 40。

---

## 二、测量口径

两份页面都用同一套 GL 原型钩子测（`.workbuddy/probe-render-cost.js`），口径：

- **以 `gl.clear()` 作一次 render 的边界**，统计每次 render 的绘制调用与三角形——因为一个 rAF 里可能发生多次 render（阴影 pass、多相机分层、离屏 RT），用 rAF 分帧会算错
- 钩 `drawElements` / `drawArrays` / `drawElementsInstanced` / `drawArraysInstanced`，按 `mode` 与 index count 累加三角形
- 纹理按 `texImage2D` 的宽高统计，buffer 按 `bufferData` 的字节统计
- 环境：Chrome 157 headless + SwiftShader，1280×755

**可信度说明**：

- 绘制调用、三角形、纹理、buffer 是**确定值**，换个环境也一样
- **帧时间本次不作结论**。SwiftShader 下单帧 60~90 ms，同参数两次测量能差 15 ms，噪声大于任何单参数收益。尝试过 `gl.finish()` + `readPixels` 强制同步，仍不稳定
- B 的一帧内 clear 110 次、有效 render 11 次，所以 B 的数字是「单次 render」而非「单帧合计」，与 A 的口径不完全对称——A 只有 5 次 clear

**与早先报告的数字差异（重要）**：`frontend-diorama-batching-experiment-2026-11-13-*.md` 里记的合批版三角形是 **17,496**，本文记的是 **43,926**。今日重测时 `renderer.info.render.triangles` 与页面 HUD 自报的「43.9k」完全一致，且两次独立测量（GL 钩子 43,926 / HUD 43.9k）互证，故以 **43,926** 为准；早先的 17,496 存疑（可能读到了阴影 pass 或中间态的 `info`）。**绘制调用 73 两项一致**，不受影响。

---

## 三、结构性指标对比

| 指标 | A 当前版本 | B 参考游戏 | 倍率 | 说明 |
|---|---|---|---|---|
| 绘制调用 / 单次 render | **73** | **138**（中位）/ 528（峰值） | 1.9× | 同一数量级 |
| 三角形 / 单次 render | **43,926** | **912,606**（中位）/ 1.81 M（末尾） | 21~41× | B 是开放世界 |
| **每 drawcall 三角形密度** | **602** | **6,600** | **11×** | ← 关键差距 |
| Mesh 对象数 | 27 | — | — | A 已重度合批 |
| InstancedMesh 对象数 | 42 | — | — | A 更依赖实例化 |
| 唯一材质实例 | 49（100% MeshStandardMaterial） | Basic 13 / Lambert 8 / Standard 17 / Physical 6 | — | B 的 PBR 只占 1/3 |
| 几何数 | 52 | — | — | |
| 顶点总数（去实例） | 5,392 | — | — | A 场景本体极小 |
| 纹理张数 | **14** | **149** | 10.6× | |
| 纹理总像素 | **5.9 MP** | **47.1 MP** | 8× | A 里 4.19 MP 是阴影贴图 |
| 纹理尺寸分布 | ≤64:7 / ≤256:4 / ≤512:1 / ≤2048:2 | ≤64:12 / ≤256:33 / ≤512:69 / ≤1024:28 / ≤2048:7 | — | B 是「小图多、大图少」 |
| buffer 上传字节 | **746 KB**（258 次） | **93.8 MB**（773 次） | 129× | B 一次性上传换运行时零分配 |
| draw 类型构成 | instanced 183 / 普通 143 | 普通 1,681 / Arrays 614 / instanced 20 | — | **B 主要靠几何合并，几乎不用实例化** |
| 主相机 far | 400（透视）/ 300（正交） | 105（另有远景层 1300） | — | A 给得太远 |
| 阴影贴图 | 2048² = 4.19 MP | 未见显式设置（three 默认 512²） | — | 见下节 |
| castShadow 物件 | 27 处硬编码 `=true` | `=!0` 仅 2 处，其余走配置 `n.cast` | — | B 逐物件配置，默认不投 |
| `frustumCulled` | 未设置（默认 true） | 赋值 22 次，多为 `false` | — | 合批大网格关剔除 |
| `matrixAutoUpdate` | 未设置 | `=false` 7 处 | — | |
| DPR 上限 | `min(dpr, 2)` | 有 DPR 处理（1 处引用） | — | |

### 3.1 怎么读这张表

**A 的成本有一半是「批次税」而不是「内容税」。** A 的几何本体只有 5,392 个顶点，却要 73 次绘制调用——平均每次只装 74 个顶点。正常水平应该是每次装 1,000+ 顶点。

**A 的纹理预算有 71% 花在阴影贴图上。** 14 张纹理共 5.9 MP，其中 2048² 阴影贴图占 4.19 MP。也就是说「贴图管理」做得不错，浪费在阴影分辨率上。

**B 的 93.8 MB buffer 不是缺点，是策略。** 它把所有几何一次性焊好上传，运行时零分配、零合并开销，代价是首屏加载和内存。A 是每帧实例化动态拼装，内存小但批次多。这是两种不同的取舍，**不是谁更先进**。

---

## 四、B 的八条降本手法（带代码证据）

### 1. 静态几何合并优先于实例化

代码证据（**2026-11-13 复核更正**）：运行时 `drawElements` 1,681 次 vs `drawElementsInstanced` 仅 20 次；游戏里有**自建静态合并器 `By()`**（字符偏移 744140），按「材质 uuid + castShadow + receiveShadow + layers.mask」分桶，把每个几何 `clone().applyMatrix4(matrixWorld)` 烘焙到世界坐标后焊成 `level-merged`；标了 `noMerge` 的、SkinnedMesh / InstancedMesh / 多材质者跳过并挪到 `dynRoot`。

> ⚠️ **更正**：初版写的「`mergeGeometries` 出现 8 次、`BufferGeometryUtils` 12 次」是**错的**。实测这 8 次全部落在 three.js **内联库** `BufferGeometryUtils` 的函数实现体里（字符偏移 737700~739802，全是 `console.error` 报错串和合并循环），不是游戏调用。静态关键字计数会把「库源码」当成「游戏行为」，凡引用压缩单文件的 API 计数都得先定位函数体再下结论。
> 结论（静态合并优先于实例化）靠**运行时 GL 数据 + `By()` 函数体**仍然成立，但依据必须换成上面两条。

**含义**：B 把「形状不同、材质相同、永远不动」的东西焊成一个大 BufferGeometry，一次画完。棋盘上与它对应的是「路面 + 斑马线 + 盲道 + 广场 + 水池」——这些现在走实例化（7 个批次），如果焊成一个 4 个批次能再省 3 次调用。**注意**：这条只适用于永不变化的静态件；棋盘每回合 `houses/owner` 都会变，格子建筑不能焊死（见决策记录 `frontend-3d-model-contract-decision-*.md`）。

### 2. 投影由配置决定，默认不投

代码证据：

```js
s.castShadow = n.cast;  s.receiveShadow = true;      // 逐物件读配置
z.castShadow = O;       z.receiveShadow = !z.material.isMeshBasicMaterial;
r.castShadow = e && !a; r.receiveShadow = t && !a;    // 透明件与特殊层不参与阴影
```

全局只有 2 处硬编码 `castShadow = true`。

**含义**：`receiveShadow` 直接跟材质类型挂钩——Basic 材质不吃阴影采样。这个写法比「全场景 receiveShadow=true」省掉一整轮无用的 PCF 采样。

### 3. 合批大网格关闭视锥剔除

代码证据：`frustumCulled` 赋值 22 次，绝大多数是 `=!1`，且常与 `matrixAutoUpdate=!1` 一起出现：

```js
m.receiveShadow = true, m.castShadow = false, m.frustumCulled = false, m.matrixAutoUpdate = false;
```

**含义**：合并后的大网格包围盒覆盖整个场景，每帧算包围盒 + 6 平面测试永远不会命中，纯浪费。棋盘上 21 个静态批次全部适用。

### 4. 固定容量对象池

代码证据：`maxBolts: 32` / `maxGulls: 10` / `poolHounds: 8` / `maxWrecks: 5`，配合 `new InstancedMesh(geo, mat, Ui.maxBolts)` 与 `instanceMatrix.setUsage(DynamicDrawUsage)`。

**含义**：运行时零 GC、零重编译、drawcall 数量恒定。棋盘上暂时没有动态物件，但**下一步要加玩家棋子动画、骰子、飘字、粒子时，直接套这个模式**，别用 `add/remove`。

### 5. 主相机远裁剪紧贴场景

代码证据：两处相机参数 `near 0.1 / far 105`（主）与 `0.1 / 1300`（远景层）。场景尺度约 70 单位，far 只给了 1.5 倍余量。

**含义**：A 的场景 24 单位深，far 给了 400——16 倍余量。收紧到 60 不会少画任何东西（超出的部分本来就被剔除），但深度精度和依赖深度的效果会正常。

### 6. 材质分级：PBR 只给需要的东西

代码证据：`MeshBasicMaterial` 13 处、`MeshLambertMaterial` 8 处、`MeshStandardMaterial` 17 处、`MeshPhysicalMaterial` 6 处。

**含义**：一个看起来「很 3A」的场景，PBR 材质只占约 1/3。天空、远山、纯色背板用 Basic，建筑漫反射面用 Lambert，只有金属/玻璃/水面才上 Standard。

### 7. 小图多、大图少

代码证据：149 张贴图里 ≤512 占 69 张、≤256 占 33 张、≤64 占 12 张，最大 2048 只有 7 张。

**含义**：显存占用是边长的平方，所以「7 张 2048」= 29.4 MP，占它全部 47.1 MP 的 62%。它把大图严格限制在少数几张必须的地方（图集、噪声、天空）。A 现在的 2048² 阴影贴图是同样的道理——该不该给到 2048 要单独算。

### 8. 多 pass 分帧与离屏 RT 复用

代码证据：110 次 `clear` 对应 5 次 rAF，`WebGLRenderTarget` 相关引用 7 处，其中一段明确在离屏渲染时保存/恢复渲染器状态：

```js
const F = e.xr.enabled, X = e.shadowMap.autoUpdate;
e.autoClear = true; e.xr.enabled = false; e.shadowMap.autoUpdate = false;
// ... 离屏渲染 ...
e.autoClear = ie; e.xr.enabled = F; e.shadowMap.autoUpdate = X;
```

**含义**：做缩略图/小地图/反射这类离屏渲染时，**必须把 `shadowMap.autoUpdate` 临时关掉**，否则每次离屏都是一次完整阴影重算。这一条对棋盘项目的「地块缩略图」功能直接适用。

---

## 五、当前版本已经做对的

| 项 | 状态 | 评价 |
|---|---|---|
| 实例化合批 | 42 个 InstancedMesh，715 → 73 drawcall | 已经是主流水平 |
| 店招图集 | 36 张牌 → 2048×670 一张图 + 1 个 geometry，160 mesh → 1 draw | 完全正确，且比 B 更极致 |
| 静态阴影 | `autoUpdate=false` + 首帧 `needsUpdate` | 完全正确 |
| 程序化贴图 | 14 张全部 canvas 生成，零网络请求、零模型文件 | 与 B 同路线 |
| 单位几何复用 | 10 种基础几何 + 非等比缩放 | 正确 |
| 无透明物件 | 场景里没有 `transparent: true` | 省掉了排序与过度绘制 |

---

## 六、可借鉴清单（按 ROI 排序）

### 6.0 什么时候做（排期建议）

下面的刀**不该现在做**。当前原型还在改造型，几何与材质结构一变，合批桶、图集 UV、castShadow 配置全部要重做一遍——这正是「提前优化」最典型的浪费。参考游戏自己也是**先把美术定死，最后焊一遍**。

分三档：

| 时机 | 做什么 | 理由 |
|---|---|---|
| **现在**（原型期） | 只做「防技术债」的写法约束：材质走工厂、几何走单位库、`cast` 作为构建参数 | 不改观感、不改性能，只防止后面加细节时把 44 个材质变成 150 个散落的 `new MeshStandardMaterial` |
| **原型定稿后**（造型不再变） | 第 2~8 刀全部 | 结构稳定，改一次到位；改早了就是反复返工 |
| **上线前（真机）** | 第 1 刀 DPR + 全部验收 | 只有真机能验证填充率收益，本机 SwiftShader 测不出 |

**触发「必须现在就优化」的条件**（满足任一）：

- `renderer.info.render.calls` 超过 **150**（低端安卓的经验红线）
- 真机实测持续低于 **30 fps**
- 单帧三角形超过 **30 万**（顶点/装配开始成为瓶颈）

当前 73 drawcall、43,926 三角形，距离任何一条红线都还有 2 倍以上余量——**没有紧迫性**。

---

### 第 1 刀：DPR 上限 2 → 1.5　【1 行】

```js
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
```

- **现状**：`Math.min(devicePixelRatio, 2)`
- **收益（推算）**：dpr=2 设备上像素数 −44%（1.0 → 0.56）。填充率敏感的场景收益线性
- **风险**：细线与文字边缘略糊。等距大色块场景几乎不可见
- **验证方法**：在 dpr=2 的真机上量 `renderer.domElement.width × height` 与帧时间；本机无法验证

### 第 2 刀：阴影贴图 2048 → 1024　【1 行】

```js
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left:-7.2, right:7.2, top:7.2, bottom:-7.2 });  // ±9 → ±7.2
if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
sun.shadow.camera.updateProjectionMatrix();
```

- **现状**：2048²，阴影相机 ±9 = 覆盖 **18 单位**，而棋盘只有 **12.1 单位**见方——约 55% 的阴影贴图分辨率浪费在棋盘外的空地上
- **目标**：1024² + 阴影相机收 ±7.2（14.4 单位）→ 71 px/单位。等效锐度反而比现在高（现在 114 px/单位 但只覆盖 18 单位）
- **收益（推算）**：阴影贴图显存 4.19 MP → 1.05 MP（−75%）；每次阴影重算的填充率 −75%
- **风险**：阴影边缘略软。如果后期要做锐利投影，可以保持 2048 但把相机收到 ±7.2（等效分辨率提升 1.56 倍）
- **可验证**：阴影重算一次在 SwiftShader 上实测 6.3~9.4 ms（2048²）；降到 1024² 后重测即可对比

### 第 3 刀：相机 far 收紧　【1 行】

```js
new T.PerspectiveCamera(p.fov, aspect, 0.1, 60);   // 原 400
new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 80);   // 原 300
```

- **现状**：透视 far=400、正交 far=300，而棋盘只有 12.1 单位见方、相机距离约 20~40
- **收益（实测现状 + 推算影响）**：绘制量不变（超出部分本来被剔除）；深度精度提升约 6.7 倍，减少远处 z-fighting；对 `FogExp2` 的表现更稳定
- **风险**：如果以后要做「相机拉远看全城」需要记得同步放大 far

### 第 4 刀：材质降级　【约 30 处构造替换】

现状 44 处 `new T.MeshStandardMaterial`：其中 **4 个是 `MATS` 批次材质**（matte/roof/semi/metal），另外 **40 个是散落单件**——地面、路面、人行道、草地、划线、土坡、广场等。后者绝大多数是纯哑光面，可直接换 Lambert。

```js
// 批次材质：只把 matte / roof 两个大类降级，semi / metal 保留 PBR
const MATS = {
  matte: new T.MeshLambertMaterial({ color: '#ffffff' }),
  roof:  new T.MeshLambertMaterial({ color: '#ffffff' }),
  semi:  new T.MeshStandardMaterial({ color:'#ffffff', roughness:.45, metalness:.25 }),
  metal: new T.MeshStandardMaterial({ color:'#ffffff', roughness:.50, metalness:.40 }),
};

// 散落单件：带贴图的地面材质直接换构造，注意删掉 Lambert 不认识的参数
const mRoad = new T.MeshLambertMaterial({ map: texRoad, color: '#ffffff' });  // 原 roughness:.95 → 删
```

**改的时候注意三点**：

1. `MeshLambertMaterial` **没有** `roughness` / `metalness`，留着会刷一屏 `THREE.Material: 'roughness' is not a property of THREE.MeshLambertMaterial` 警告——必须删。
2. `instanceColor` 是乘性的，批次材质基色必须纯白，换构造时别顺手改灰。
3. 换了构造 = 换了 shader 程序，**首帧会有一次编译停顿**。用 `renderer.compile(scene, camera)` 在加载期预编译可以消掉。

- **收益（推断）**：Lambert 的片元指令数约为 Standard 的 1/3~1/4；同时 Basic 材质不参与阴影采样。参考游戏 PBR 只占 1/3
- **风险**：金属与玻璃件换成 Lambert 会明显塌陷，所以**只降被判定为哑光的物件**（建筑外墙、屋顶、路面、草地、树干、树冠、广场、水池壁）
- **验收**：改完做同机位截图逐像素对比，平均色差 < 2/255 视为观感不变（合批实验的实测噪声底是 1.37/255）

### 第 5 刀：批次重排　【工程量最大】

现状 42 个 InstancedMesh，桶的 key 是 `几何|材质|是否投影`。三个方向：

1. **材质大类 4 → 2**（matte + roof 合并，semi + metal 合并）：桶数近似减半
2. **投影维度拆出来**：投影物件和不投影物件分开，避免同一材质因投影与否被拆成两个桶
3. **静态平台类改几何合并**：路面/斑马线/盲道/广场/水池现在是 7 个实例化批次，焊成一个 merged geometry 可降到 2~3 个

- **目标（推算）**：drawcall 73 → 约 40，每 drawcall 密度 602 → 约 1,100
- **风险**：材质合并会损失粗糙度差异（画面细节变平）；几何合并后这些物件不能单独移动/换色
- **注意**：仍要保留「会变色的桶」独立（地块、房子等级），方便整桶重写 `instanceColor`

### 第 6 刀：castShadow 精细化

现状 27 处硬编码 `castShadow = true`，包括路面、斑马线、广场这类不该投影的。

- **改法**：抄 B 的模式，给每个构建函数一个 `cast` 参数，默认 `false`，只有建筑主题/屋顶/树/塔/摩天轮传 `true`
- **收益（推算）**：阴影 pass 的三角形与填充率下降。阴影重算只在状态变更时发生，所以收益主要体现在「重算那几帧」和显存带宽
- **风险**：漏配会让物件「浮起来」（没有接触阴影）。建议用「大件必投、贴地件不投」的规则兜底

### 第 7 刀：合批网格关剔除 + 关矩阵更新　【2 行】

```js
// flushB() 生成 InstancedMesh 之后
m.frustumCulled = false;
m.matrixAutoUpdate = false;
```

- **收益（推断）**：省掉每帧 21 次包围盒计算 + 42 次 6 平面测试；实际 CPU 收益在 0.1 ms 量级，属于「顺手做掉」
- **风险**：无。但动态物件（棋子、骰子）不能设 `frustumCulled=false`，否则会一直画

### 第 8 刀：离屏渲染时关静阴影　【后置，现在用不上】

如果之后做「地块缩略图」「小地图」「反射」这类离屏 pass：

```js
const savedAuto = renderer.shadowMap.autoUpdate;
renderer.shadowMap.autoUpdate = false;
renderer.setRenderTarget(rt); renderer.render(scene, cam);
renderer.setRenderTarget(null);
renderer.shadowMap.autoUpdate = savedAuto;
```

- **收益（推断）**：避免每次离屏都触发一次完整阴影重算（本机实测 2048² 阴影重算一次 6.3~9.4 ms（两次测量））
- **证据等级**：B 的源码里就是这个写法，属直接验证

---

## 七、不该照搬的

| B 的做法 | 为什么棋盘不适用 |
|---|---|
| 93.8 MB 一次性 buffer 上传 | 棋盘的动态性体现在「归属颜色、房子等级、地标」上，全焊死就没法改。而且首屏会慢 |
| 几何合并到几乎不用实例化 | 棋盘有大量同几何副本（房子、树、路灯），实例化的内存优势明显 |
| 主相机 far=105（第一人称视距） | 棋盘要能一眼看全 40 格，相机距离和视野完全不同 |
| 149 张贴图 | 棋盘的贴图需求集中（店招 + 地面噪声），14 张已经够 |
| 多 pass 分层渲染 | B 有雨、反射、后处理层；棋盘一个主 pass 就够，加层就是纯成本 |
| `frustumCulled=false` 全局套用 | 只对合批大网格成立；单个小物件关了会白画 |

---

## 八、下一步怎么验证

本机无法验证的只有一件事：**真实 GPU 上的帧时间变化**。建议的真机验证顺序：

1. 先上第 1~3 刀（三个一行改动），在低端安卓上量 5 分钟平均帧时间与发热
2. 第 4 刀（材质降级）单独上，用同一机位截图做像素对比（阈值参考：平均色差 < 2/255 视为观感不变）
3. 第 5 刀（批次重排）用 `renderer.info.render.calls` 验收，目标 ≤ 45
4. 每次改动前后各跑一次 `.workbuddy/probe-render-cost.js`，记录 drawcall / 三角形 / 纹理 / buffer 四项

**不要用 SwiftShader 的帧时间做验收**——本次实测同一参数两次差 15 ms，噪声大于收益。

---

## 九、一句话总结

A 的问题不是「画得太多」（5,392 个顶点、73 次调用），而是**每个批次装得太少**（602 三角形/次，B 是 6,600）；同时**像素预算的两个大头给超了**（阴影贴图 2048² 占 71% 纹理内存、DPR 上限 2）。前三刀是一行代码的即时收益，第四刀是移动端最大的单项收益，第五刀是天花板最高但工程最大的一刀。

---

*本文由 DeepSeek-V4.1-Flash 于 2026-11-13 生成。测量脚本：`.workbuddy/probe-render-cost.js`（GL 钩子）、`.workbuddy/probe-ab-params.js`（参数 A/B，本次结论未采用其计时数据）。*
