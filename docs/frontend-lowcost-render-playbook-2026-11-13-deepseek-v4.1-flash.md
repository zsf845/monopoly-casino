# 低成本 3D 渲染手法手册（Web / 纯代码无外部资源）

> 生成模型：**DeepSeek-V4.1-Flash**（2026-11-13）
> 适用前提：three.js + 无模型文件（几何与贴图全部代码生成）+ 场景中量级静态内容 + 需要跑移动端。
> 标注约定：**实测** = 本文写作时在本机测过，数字可复现；**推断** = 由原理或业界经验推出，未在本项目实测。
> 配套：`frontend-render-cost-vs-refgame-2026-11-13-deepseek-v4.1-flash.md`（与参考游戏的实测对比）

---

## 0. 成本模型：先知道钱花在哪

一帧的开销可以拆成四项，量级差很远：

```
总成本 ≈ ①绘制调用数 × 驱动/状态开销
       + ②像素数 × 每像素着色指令
       + ③顶点数 × 变换与装配
       + ④状态切换数（材质/贴图/程序绑定）
```

| 项 | 谁在吃 | 典型节省手段 | 量级 |
|---|---|---|---|
| ① 绘制调用 | CPU 与驱动 | 合批、实例化、图集 | 每次 5~50 μs（移动端差 5~10 倍） |
| ② 像素 | GPU 填充率 | 降 DPR、少透明、简化着色、缩视锥 | 每百万像素几毫秒 |
| ③ 顶点 | 顶点着色器 | 减面、LOD、遮挡剔除 | 每百万顶点约 0.1~0.5 ms |
| ④ 状态切换 | CPU 与驱动 | 材质收敛、贴图合并 | 每次 1~20 μs |

**判断顺序**：先看是 ① 还是 ② 卡住。手机上一个 60fps 帧预算 16.6 ms，软预算建议按 8 ms 设计。绘制调用超过 ~150 次基本就要担心低端安卓；像素填充在 1080p×DPR2 下每多一层全屏透明就吃掉 1~2 ms。

---

## 1. 合批：几何合并 vs 实例化，不是二选一

两条路，按「同几何还是不同几何」分：

| 手法 | 适用 | API | 代价 |
|---|---|---|---|
| **几何合并** | 不同形状的静态物件（建筑、路面、装饰） | `BufferGeometryUtils.mergeGeometries()` | 合完就是一个大网格，无法单独移动/换色 |
| **实例化** | 同一几何的大量副本（树、房子、斑马线、粒子） | `InstancedMesh` + `instanceMatrix` | 材质是批次级的，不能逐实例改 roughness |
| **纹理图集** | 大量小面板（店招、牌面、图标） | 一张 canvas + 一个手写 BufferGeometry | 需要自己算 UV 与 quad 位置 |

**实测（本项目立体小镇原型）**：把「每栋楼 = 6 个独立 Mesh」改成「单位立方体 + 实例矩阵 + 逐实例颜色」后，绘制调用 **715 → 73（−89.8%）**，三角形 41,756 → 17,496（−58.1%），全屏像素平均色差 1.37/255（噪声底内）。

**关键判据：每 drawcall 装多少三角形。** 这个比值比总 drawcall 更能说明批次是不是切太碎：

```
密度 = 每帧三角形 / 每帧 drawcall
   密度 < 500   → 批次太碎，还有很大合并空间
   密度 1000~3000 → 正常水平
   密度 > 5000  → 已经压得很狠（多半是静态合批大网格）
```

> 实测参照：某个 1.4 MB 的单文件 Web 3D 游戏，单次 render 中位 138 drawcall / 91 万三角形 = 密度 **6,600**；本项目的棋盘小镇是 73 / 43,926 = 密度 **602**。同一个数量级的绘制调用，装进去的几何差 11 倍。

---

## 2. 材质收敛：一个材质 = 一个批次

批次数的下限不是几何种类，而是**材质实例数**。因为材质是 `InstancedMesh` / merged mesh 的批次级属性，不同 roughness 的两个物件永远进不了同一批。

做法：定义 4~6 个「材质大类」，全场景只用这几个。

```js
const MATS = {
  matte: new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.0 }),
  roof:  new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.70, metalness: 0.0 }),
  semi:  new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.25 }),
  metal: new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.50, metalness: 0.40 }),
};
```

**陷阱：`instanceColor` 是乘性的。**

```
最终色 = material.color × instanceColor
```

所以材质基色必须是**纯白**，否则整体被压暗，且再也调不回来。改成 `0x808080` 相当于所有实例色乘以 0.5。

**陷阱：桶的 key 必须含「是否投影」。** `castShadow` 是对象级属性，同几何同材质但投影设置不同的两个物件不能同批：

```js
const key = geoKey + '|' + matId + '|' + (cast ? 1 : 0);
```

**取舍**：材质大类越多，画面层次越丰富，批次越多。4 个大类对应约 4×几何数×2(投影) 个批次上限，实际能压到 20 上下。

---

## 3. 贴图：图集 > 独立贴图，但别做巨图

**实测**：40 张店招原来是 40 套「贴图 + 平面 + 背板 + 2 柱」= 160 个 Mesh。改成「36 张牌面画进 2048×670 的 canvas（8 列 × 5 行，每格 256×134）+ 40 个 quad 焊进一个 BufferGeometry」后，**160 个 Mesh → 1 次绘制**。

经验值：

| 项 | 建议 |
|---|---|
| 单张图集尺寸 | ≤ 2048（移动端 GL_MAX_TEXTURE_SIZE 一般 4096，但 2048 更安全，显存占用是平方增长） |
| 图集内单格尺寸 | 按「屏幕上最大显示尺寸 × 1.2」定，别按原始尺寸 |
| 尺寸分布 | 大量 ≤512 的小图 + 少量 2048 图集，比「少量超大图」更省显存带宽 |
| 生成方式 | canvas 2D 画完 → `new CanvasTexture(canvas)`，零网络请求 |

> 实测参照：参考游戏 149 张贴图里，≤512 占 69 张、≤256 占 33 张、≤64 占 12 张，最大 2048，总计 47.1 M 像素。即「小图多、大图少」的分布。

**陷阱：薄片贴合时的深度遮挡。** 把「牌面 + 背板」从两个独立 Mesh 合成一组 quad 时，如果沿用各自独立时的 `z` 偏移，会正好把牌面埋进背板里——**不是变暗，是整个消失**，且 `visible=true`、包围盒正常、控制台零报错。修法是背板沿法线后退半个板厚以上（本项目用 0.014）。

---

## 4. 阴影：静态场景只算一次

这是单刀收益最大的一招，也是最容易被漏掉的一招。

```js
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;   // 关键
```

之后**只在场景发生几何/颜色变化时**置一次：

```js
renderer.shadowMap.needsUpdate = true;   // 下一帧重算一次，随后自动归 false
```

**实测**：这一刀单独省掉 34 次绘制调用 + 16,794 个三角形（107 → 73，34,290 → 17,496）。

**必须挂 `needsUpdate` 的事件点**（漏一个就是「阴影不跟着变」的 bug）：

1. 新建/拆除建筑
2. 抵押、解押（会改外观）
3. 破产换色、产权变更（会改地块颜色）
4. 拍卖成交
5. 相机切换机位（如果 `shadow.camera` 是跟随相机的）

**贴图尺寸别乱给。** 阴影贴图的成本 = 边长²，而且它是**每帧全屏渲染一次场景**（在 `autoUpdate=true` 时）：

| mapSize | 像素 | 相对填充 | 适用 |
|---|---|---|---|
| 512² | 0.26 M | 1× | 小场景（≤10 单位） |
| 1024² | 1.05 M | 4× | 中场景（≤20 单位） |
| 2048² | 4.19 M | 16× | 大场景或需要锐利边缘 |

判据：`棋盘宽 / mapSize` 应 ≥ 40 像素/单位才不糊。一个 18 单位宽的棋盘用 1024² 就是 57 px/单位，**2048² 是浪费 4 倍显存**。

同时把阴影相机收到刚好包住场景，别用默认 ±5：

```js
Object.assign(sun.shadow.camera, { left:-9, right:9, top:9, bottom:-9, near:2, far:44 });
sun.shadow.camera.updateProjectionMatrix();   // ← 改了不调这句，视锥还是默认值
```

**陷阱**：`sun.shadow.camera` 改了属性但不调用 `updateProjectionMatrix()`，阴影视锥仍是旧的（默认 ±5），表现是「阴影只覆盖中心一小块，边缘全没影子」。

---

## 5. 相机与裁剪：把视锥收到刚好包住场景

**远裁剪面（far）给太远是纯浪费。** 它不影响绘制量（视锥外的会被剔除），但影响**深度精度**（对数分布下 near/far 比值决定 z-fighting 风险），也会让依赖深度的效果（雾、软粒子）失真。

```js
// 场景 24 单位深、相机距离 30 → far 给 60 足够
new T.PerspectiveCamera(fov, aspect, 0.1, 60);
```

> 实测参照：参考游戏的主相机 `near 0.1 / far 105`，场景尺度约 70 单位；另有一个 `far 1300` 的相机专供天空/远景层。

**`frustumCulled = false` 什么时候该开？**

| 情况 | 建议 |
|---|---|
| 合批后的大网格（包围盒覆盖整个场景） | **关掉**（`false`）。每帧算包围盒 + 6 平面测试都是纯浪费，且永远命中 |
| 大量小物件 | 保持开启，剔除才有收益 |
| 效果层（雨、粒子、贴花） | 关掉，它们的包围盒不准或算了也不算 |

**`matrixAutoUpdate = false`**：静态物件设一次之后不再重算 `matrixWorld`。合批后的 InstancedMesh 本来只有一次 `instanceMatrix` 更新，收益小；但对场景里几十上百个独立 Group 有实际 CPU 收益。

---

## 6. 像素：DPR 上限与抗锯齿

**这是移动端最容易超支的一项，因为它是平方的。**

```js
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));  // 而非 2
```

| DPR 上限 | 相对像素数（以 dpr=2 设备为例） |
|---|---|
| 2.0 | 1.00 |
| 1.5 | 0.56 |
| 1.0 | 0.25 |

一个 1440×900 CSS 尺寸的画布，在 dpr=2 下是 2880×1800 = 5.2 M 像素；限制到 1.5 后是 2.2 M 像素。**同样的着色器，少算 58% 的像素。** 视觉上的差别主要在细线和文字边缘，等距小镇这种大色块场景几乎看不出。

**`antialias: true` 的代价**：MSAA 在移动端是「免费的午餐」还是「隐形账单」取决于 GPU。中低端安卓上 4×MSAA 可能吃掉 20~30% 填充率。如果场景以平面色块为主、几乎没有斜细线，可以关掉 MSAA 改用 CSS 层级的 `image-rendering` 或干脆接受锯齿。

---

## 7. 着色：PBR 只给需要的东西

三种材质的片元成本梯度（**推断**，基于着色器指令数，未在本项目实测）：

```
MeshBasicMaterial     ≈ 1×   （无光照，纯色/贴图 × 颜色）
MeshLambertMaterial   ≈ 1.5× （单次漫反射，无高光）
MeshStandardMaterial  ≈ 4~6× （GGX + Fresnel + 环境光照 + 金属度工作流）
MeshPhysicalMaterial  ≈ 6~10×（在 Standard 上再加清漆/透射/次表面）
```

**判据：这个物件在屏幕上会不会出现「高光会动」的效果？**

- 建筑外墙、路面、草地、屋顶、树冠 → **Lambert 完全够**，它们只需要漫反射
- 玻璃幕墙、金属水箱、水面 → 需要 Standard/Physical
- 天空、远山、纯色背板 → **Basic**（不参与光照计算，也不吃阴影采样）

> 实测参照：参考游戏里 `MeshBasicMaterial` 13 处、`MeshLambertMaterial` 8 处、`MeshStandardMaterial` 17 处、`MeshPhysicalMaterial` 6 处——**PBR 只占材料总数的三分之一**。而本项目的立体小镇原型是 44 个 `MeshStandardMaterial`，100% PBR。

**一个容易被忽略的关联**：`receiveShadow` 的材质会多出 PCF 采样（`PCFSoftShadowMap` 是 4×4 或更多采样点）。Basic 材质本来就不接收阴影（`z.receiveShadow = !material.isMeshBasicMaterial` 这个写法值得抄）。所以「降材质等级」同时会降阴影采样成本，是双重收益。

**降级时两个必踩的坑**：

1. `MeshLambertMaterial` **没有** `roughness` / `metalness`。从 Standard 直接改构造类型而不删这两个参数，控制台会刷一屏 `'roughness' is not a property of THREE.MeshLambertMaterial`——不影响运行，但会淹没真正的报错。
2. 换构造 = 换 shader 程序，**首帧会编译卡顿**。在加载期预编译消掉：

```js
renderer.compile(scene, camera);   // 把场景里所有材质的程序编译到缓存
```

**降级后的验收**：同机位截图逐像素对比，平均色差 < 2/255 视为观感不变（本项目的实测噪声底是 1.37/255，低于这个数的差异分不清是改动还是噪声）。

---

## 8. 对象池 + 固定容量实例：让运行时零分配

动态物件（雨滴、粒子、弹壳、飘字）不要 `add`/`remove` 对象，而是**预分配一个固定容量的 InstancedMesh，只改矩阵**：

```js
const pool = new T.InstancedMesh(geo, mat, MAX);
pool.instanceMatrix.setUsage(T.DynamicDrawUsage);   // 告诉驱动这是每帧变的
// 用的时候：改 instanceMatrix，标记 needsUpdate；不用的实例缩放到 0
```

> 实测参照：参考游戏 `maxBolts: 32` / `maxGulls: 10` / `poolHounds: 8` / `maxWrecks: 5`——上限写死在配置里，`new InstancedMesh(geo, mat, Ui.maxBolts)` 一次到位。

收益：没有 GC 抖动、没有 shader 重编译、没有 drawcall 数量波动。代价：上限写死，超了要复用最老的（这也是它该有的行为）。

---

## 9. 透明与过度绘制

`transparent: true` 的两个真实代价：

1. **打断合批**：透明物件必须按深度排序、单独绘制，通常各自一个 drawcall
2. **过度绘制**：透明像素会被重复着色，填充率翻倍

对策：

| 需求 | 更好的做法 |
|---|---|
| 树叶/铁丝网这类「镂空」 | `alphaTest: 0.5` + `transparent: false`，可进合批、无排序 |
| 玻璃 | 只用在一两处（幕墙），或用不透明 + 高光近似 |
| 光束/光晕 | 用加法混合的少量 Sprite，别做成大面积半透明面 |
| 阴影贴片（假阴影） | 用 `depthWrite: false` 的贴地 quad，成本远低于实时阴影 |

---

## 10. 怎么证明自己真的省了（度量方法）

**别只信 `renderer.info`。** 它只统计主通道：

```js
renderer.info.render.calls        // 主通道的绘制调用（不含阴影 pass）
renderer.info.render.triangles    // 主通道的三角形
```

要拿含阴影/多 pass 的真实数字，钩 GL 原型：

```js
const S = { renders: [], cur: { dc: 0, tri: 0 } };
function finish(){ if (S.cur.dc > 0) S.renders.push(S.cur); S.cur = { dc: 0, tri: 0 }; }

for (const p of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
  for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
    const orig = p[name]; if (!orig) continue;
    p[name] = function (...a) { S.cur.dc++; /* 按 mode/indexCount 累加三角形 */ return orig.apply(this, a); };
  }
  const oc = p.clear;
  p.clear = function (...a) { finish(); return oc.apply(this, a); };  // 以 clear 作帧边界
}
```

**以 `gl.clear()` 作一次 render 的分界**，比用 rAF 分帧可靠——因为一个 rAF 里可能发生多次 render（阴影 pass、多相机分层、离屏 RT）。

三个已知的测量陷阱（本项目全部踩过）：

| 陷阱 | 现象 | 对策 |
|---|---|---|
| `headless=new` 不产帧 | `requestAnimationFrame` 计数为 0，页面只渲首帧 | 开 `Page.startScreencast` 强制 BeginFrame，或反复 dispatch `resize` |
| `gl.finish()` 不等 | 单帧耗时 0.47 ms（不可能） | 补 `gl.readPixels(0,0,1,1,...)` 强制同步 |
| SwiftShader 计时不可移植 | 同一参数两次测差 15 ms | 只做同环境 A/B，别把绝对值当真机结论；噪声大于收益时改用结构性指标 |

**推荐的报告口径**：绘制调用、三角形、每 drawcall 三角形密度、材质实例数、几何数、纹理张数与总像素、buffer 上传字节、castShadow 物件数、阴影贴图尺寸、DPR 上限。这些都不依赖计时，跨机器可比。

---

## 11. 决策表：什么场景用什么刀

| 症状 | 大概率原因 | 先动哪一刀 | 预期 |
|---|---|---|---|
| 低端机卡、PC 流畅 | 绘制调用超 150 | 合批 / 实例化 / 图集 | −70~90% 调用 |
| 高分辨率屏卡、低分辨率流畅 | 填充率 | DPR 上限降到 1.5 | −44% 像素 |
| 只在有阴影的场景卡 | 阴影 pass 每帧重算 | `autoUpdate=false` + `needsUpdate` 钩子 | −1 个完整场景 pass |
| 阴影糊/锯齿 | mapSize 太小 | 加大 mapSize 或收紧 shadow.camera | 更锐，成本平方增长 |
| 手机上发热掉帧 | PBR + 软阴影每像素成本 | Standard → Lambert/Basic | 片元成本 −50~70%（推断） |
| 边缘锯齿明显 | 无 MSAA | 开 antialias，或接受 | 填充率 +20~30%（推断） |
| 加细节后帧率线性下降 | 每件独立 Mesh | 先合批再加细节 | 加细节只增实例，不增调用 |

---

## 12. 会翻车的地方（汇总清单）

1. **`instanceColor` 是乘性的**，材质基色必须纯白。
2. **材质是批次级的**，不同 roughness/metalness 不能同批。
3. **薄片贴合改合批时，深度关系要重算**，否则物件「消失」（无报错）。
4. **`shadow.camera` 改完必须 `updateProjectionMatrix()`**。
5. **`autoUpdate=false` 后忘了 `needsUpdate`** → 阴影不跟着变，是最常见的「上了优化反而更糟」。
6. **模块作用域的 TDZ**：合批系统定义在使用点之后 → `Cannot access 'MID' before initialization`。
7. **`?sharecode` 类查询参数**：three 的二级静态 import（`three.module.min.js` → `three.core.min.js`）是相对路径解析，会丢掉 query，导致 403。要么单文件打包，要么用 importmap 显式指路。
8. **`getBoundingClientRect()` 在 3D 变换下返回投影外接矩形**，不能用来做坐标映射（要用 `offsetLeft/offsetTop` 或自己算的布局坐标）。
9. **`overflow: hidden` 会压平 `preserve-3d`**，CSS 3D 方案里给父级加裁剪会直接让子级塌回 2D。
10. **`antialias` 只能建 renderer 时定**，跑起来改不了。

---

*本文由 DeepSeek-V4.1-Flash 于 2026-11-13 生成。实测项均在本机（Chrome 157 / SwiftShader）测得，推断项已单独标注。*
