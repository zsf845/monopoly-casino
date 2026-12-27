# 3D 棋盘开发说明

> 给在 `feat/3d-board` 分支上开发 3D 的协作者。分支、PR、权限、提交格式见仓库根目录的 `CONTRIBUTING.md`；验证脚本怎么跑见 `tools/README.md`。本文只讲 3D 这部分代码怎么改。

> **模型来源**：允许外部 3D 建模。线上和本机默认都读发布包里的同源 `./assets/`。COS（`https://monopoly-1553563319.cos.ap-guangzhou.myqcloud.com/assets/`）只是备用，`?assetBase=cos`、`setAssetBase('cos')` 或 `window.__MP_ASSET_BASE='cos'` 才启用，失败可回退本地。原版的 50 个生产 `.glb` 仍然不进 Git（`.gitignore` 保持 `public/board3d/assets/**/*.glb`），但必须留在磁盘 `public/board3d/assets/`。发布前按第 7 节检查解包目录。不要把仓库根的 `assets/`（高模源）和 `tmp/` 打进发布包。

## 1. 三条硬要求

1. **棋盘主体、40 栋中国风建筑与 7 项设施走 GLB（Meshopt + Draco 共存）管线**：零构建；解码器与 Three.js 仍打进仓库 `vendor/`。原版的 50 个生产 `.glb` 由 `glb-assets.js` 统一解析（本机和线上默认同源 `./assets/`；只有显式 `?assetBase=cos` 才走 COS，失败回退本地）。加载湾区光城 M02 夜景底板（`bay-board-m02.glb`）、8 大地段 × 5 级建筑（`old-town-l1.glb` + `districts/*.glb`）、7 项公共设施（`facilities/*.glb` 含海月摩天轮 `P1`），以及 `doujie.glb` + `naiwa.glb` 双角色骨骼模型，并与独立渐变夜空穹顶 `city-sky.js` 协同工作。
2. **普通笔记本和手机上要流畅**，外部模型异步加载时显示进度条并用契约 `parts` 先占位，不阻塞进房；静止处于 `idle` 时保持微呼吸律动（桌面 60fps；触屏纯待机 28~30fps 自适应节流；`visibilitychange` 切后台立即停帧省电）。
3. **主要物体做成独立组件**，方便单独修改与替换（`model-contract.js` 声明 `district.*.*`、`token.doujie`、`token.naiwa`、`scale`、`animations`、`aura` 与兜底 `parts`）。

### 现状对照

| 要求 | 现状 | 说明 |
|---|---|---|
| 1 零构建 + 同源 GLB | 已满足 | `vendor/` 自带 `GLTFLoader.js` + `DRACOLoader.js` + `meshopt_decoder.module.js` + `SkeletonUtils.js`；`.glb` 默认同源 `./assets/`，COS 仅 `?assetBase=cos` 备用；棋子共享几何/材质，地段楼 `InstancedMesh` 合批，无 `city-bloom` 额外 pass |
| 2 流畅 | 已有基础 | M02 夜景底板替换旧灰块底座，建筑/设施/光晕/软影各自分桶合批；双角色均无立体圆盘底座、双脚直接踩地（微抬贴地光晕），全员纯待机桌面保持 60fps、触屏自动节流至 ~28–30fps（`visibilitychange` 切后台停 rAF） |
| 2 加载进度 | 已接入 | 异步加载 `.glb` 期间先渲染契约 `parts` 占位棋子并在舞台底部显示轻量进度条，加载完成后自动切换真实骨骼与建筑 |
| 3 独立组件 | 部分满足 | 契约支持 `token.doujie` / `token.naiwa` 按座位轮换分配、`district.<group>.<level>` 40 栋建筑、`facilities/*.glb` 7 处设施与独立 `city-sky.js` 渐变夜空 |

## 2. 入口与文件

```
public/board3d/
  index.html          独立观战页，/board3d/?room=房号
  view3d.js           3D 渲染引擎（ES 模块，被两个页面共用）
  model-contract.js   模型契约：40 栋地段建筑、token.doujie/token.naiwa 与通用场景参数的唯一来源
  glb-assets.js       统一 Draco + Meshopt 双解码器 GLB 加载辅助
  board-body.js       湾区光城 M02 夜景棋盘底板加载与锚点校验
  district-assets.js  8 地段 × 5 级建筑按需加载与字节预算缓存
  facility-assets.js  4 站 + 2 厂 + 游乐场海月摩天轮加载与坐标锚点
  city-sky.js         独立轻量渐变夜空穹顶
  probe.js            手机端启动 / 报错上报
  assets/tokens/      doujie.glb（Draco, idle/run）与 naiwa.glb（Draco, idle/run/laugh）
  assets/districts/   39 栋中国风地段 GLB（+ assets/old-town-l1.glb）
  assets/facilities/  7 项公共设施 GLB（e4/hd-a/jg-a/jh-b/lh-c/p1/w5）
  vendor/             three.js 本体、GLTFLoader、DRACOLoader、meshopt_decoder、SkeletonUtils 及 draco/
public/app.js         2D 主页面，通过 🌐 按钮把 3D 挂进同一局
```

- 没有构建步骤，也没有前端依赖要装。改完文件刷新页面即可。
- `view3d.js` 被两处使用：主页面（`public/app.js`）和独立观战页。**改它会同时影响两处**，两边都要看一眼。
- `model-contract.js` 有两份必须字节级一致的文件：页面加载 `public/board3d/`，回归脚本读取 `docs/`。改一份就复制另一份。

## 3. 改东西去哪改

| 想改什么 | 改哪里 |
|---|---|
| 换一个外部 3D 建模产出的模型 | 把 GLB 放进 `public/board3d/assets/` 对应目录，在 `model-contract.js` 登记 `src` / `scale` / `animations`，保留兜底 `parts` |
| 房子、旅馆、车站、地标冠层的造型 | `model-contract.js` 里的 `Models.register()` |
| 骰子、骰盘、名称卡、格板、中央广场的外观 | `model-contract.js` 的 `dice` / `diceTray` / `scene` |
| 某档建筑里有几个部件、各自什么形状 | `model-contract.js` 对应条目的 `parts` |
| 地块怎么摆、怎么合批、归属条 / 抵押封条 / 挂牌标记 | `view3d.js` 第 5 节 |
| 镜头跟随、走格动画、点击和拖拽 | `view3d.js` 第 6、7 节 |
| 画质分档、像素比、启动 | `view3d.js` 第 8 节 |
| 对外接口 | `view3d.js` 末尾的 `B3D` |

原则：**「是什么」写进契约，「放哪、怎么画」留在渲染层**。要换模型只改契约表，调用点不用动。

## 4. `view3d.js` 章节地图

| 节 | 内容 |
|---|---|
| 1、1b | 棋盘数据（40 格）与 state 形状 |
| 2 | 棋盘几何（与 2D 的 gridPos 对齐） |
| 3 | 渲染器、场景、灯光 |
| 4 | 静态底座、桌台 |
| 5 | 40 格、建筑、地标冠层、归属条（桶式实例化合批） |
| 5.3 | 四条直路、中央广场 |
| 5.3b | 棋子的贴地圆斑（假影子） |
| 5.9 | 中央骰盘和两枚骰子 |
| 6 | 自由镜头（球坐标）、拖拽 / 缩放 / 点击 |
| 7.2 | 镜头叙事（跟随当前玩家、走格、收镜） |
| 8 | 尺寸、画质、启动 |
| 11 | 挂载 / 卸载，对外接口 |

性能上的三个支柱，改渲染代码时不要破坏：

- **合批**：同几何体 + 同材质的物体放进一个 `InstancedMesh`，一个桶一个 drawcall。新增物体优先并入已有的桶。
- **按需渲染**：可见角色的 idle 呼吸属于动画。切回 2D 或标签页隐藏时停帧，恢复后按最新快照绘制。
- **自动降画质**：持续帧率低时逐级降低像素比和阴影精度。

## 5. 必须守住的约定

- **3D 只读。** 渲染层只吃服务端快照（`B3D.setState(state)`），不自己造字段，不写游戏规则。点击地块只是回调给页面，指令仍由 2D 侧发出。
- **`houses` 和 `landmark` 是两个独立维度。** `houses` 5 是旅馆，不是地标；地标每层 ×2，独立叠在楼顶。
- **棋盘数据有两份。** `view3d.js` 第 1 节手写的 40 格 `BOARD` 必须和 `src/board.js` 逐格一致，改棋盘要两边一起改。
- **外部 3D 建模允许。** GLB 由美术产出。线上默认读发布包里的同源 `./assets/`。COS（`COS_ASSET_BASE`）只是备用，`?assetBase=cos` 才启用。原版的 50 个生产 `.glb` 不进 Git（`.gitignore` 为 `public/board3d/assets/**/*.glb`），但必须留在磁盘 `public/board3d/assets/`：发布前按第 7 节检查解包目录。不要把仓库根的 `assets/`（高模源）和 `tmp/` 打进发布包。解码仍用仓库内 `vendor/GLTFLoader.js` + `DRACOLoader.js` + `SkeletonUtils.js` + `vendor/draco/`，全局只加载一次并共享几何 / 材质。不要把密钥或临时同步脚本写进仓库。棋盘画布贴图仍用代码生成。
- **改了 `view3d.js` 或 `model-contract.js` 要涨版本号。** 页面靠地址后的 `?v=` 刷新缓存，两处都要改：`public/board3d/index.html` 和 `public/app.js`（`ensure3D` 里那两行）。
- **调试口 `window.__MPB` 不要删。** 无头验收脚本都靠它读渲染数据。

## 6. 对外接口（`B3D`）

常用的几个：

| 接口 | 用途 |
|---|---|
| `mount(el)` / `resize()` | 挂到容器上、容器尺寸变化 |
| `setState(state)` | 整块替换快照并重建 |
| `syncDice(state)` | 同步骰子点数 |
| `setMe(id)` / `setFollow(on)` | 镜头只服务本地玩家、开关跟随 |
| `camFocus` / `camHome` / `camKick` | 镜头聚焦、回全景、轻推 |
| `applyFx(p)` | 播放现金飘字等一次性效果 |
| `onTileClick` | 点中地块的回调 |

## 7. 提交前验证

```bash
npm install && npm start            # 本地起服务
node tools/regress-model-contract.js   # 契约回归，改契约后必跑
node tools/regress-board-motion.js     # Node 22+，本地测试服 PORT=3000、独立 Chrome CDP_PORT=9334，可设 TOUCH=1
```

契约回归可在没有 GLB 的源码检出中运行，不能作为发布放行依据。打包时从本地生产目录补齐同源的 `public/board3d/assets/`，保留相对路径，排除根目录 `assets/`、`tmp/`。Git 归档不含模型，显式启用的 COS 备用也不能代替包内文件。

用当前版本源码中的脚本检查 **实际发布包解压后的项目根目录**（含 `public/`）：

```bash
node tools/regress-model-contract.js --release-root /path/to/unpacked
```

缺件、多余 GLB 或文件头和长度异常均非零退出。通过后从解包目录启动服务，默认同源访问两处入口，检查 `__MPB.preloadInfo()` 为 ready。原版应缓存 50 件，浮岛天街应缓存 29 件并按第 9 节核实没有回退。清单检查不验证解码或线上部署。

手动过一遍，两处都要看：

- 主页面：开一局，点 🌐 切到 3D，走一步、盖一栋房、抽一张卡。
- 观战页：打开 `http://localhost:3000/board3d/?room=房号`，拖动、缩放、双击复位。

画质可以用地址参数强制：`?q=low` 或 `?q=high`。

其他验证手段（CDP 截图、页面内求值、Bot 自动对局、3D 与后端快照比对）见 `tools/README.md`。

## 8. 调试

- `window.__MPB`：页面内读渲染数据和调试信息。
- 手机端排查：`probe.js` 会把启动和报错信息 POST 到 `/api/clientlog`，`GET /api/clientlog` 可以读回来。

## 9. 浮岛天街（可选本机棋盘）

主页面打开 `/?board=sky`，进局后点 🌐。独立观战打开 `/board3d/?room=房号&board=sky`。不带房号的 `/board3d/?board=sky` 显示演示盘，加 `&hud=1` 显示统计。省略 `board=sky` 时沿用 M02 和原有 50 件 GLB。

- `model-contract.js` 的 `skyStreetAssets()` 单列 20 件资产，`sky-street.js` 只在选择天街时导入。全部放在 `public/board3d/assets/sky-street/` 下，同源读取。沿用同目录的可选云海背景 `sky.png`，缺图时显示蓝天底色。
- 首阶段加载 20 件天街模型及 2 枚角色，第二阶段沿用 7 项公共设施，正常共缓存 29 件 GLB。检查 `__MPB.skyStreetInfo()` 的 `active`、`body`、`instances` 与 `fallback`，并用 `__MPB.preloadInfo()` 查看逐文件状态和缓存。天街缺件时退回 M02，M02 也不可用时显示程序化棋盘。失败记录保留在探针中。
- 四角宽 1.55，边格宽 1。B01 至 B05 对应地产的 `houses` 1 至 5，地标独立叠加。星盘 A04 使用棋局现有骰子。可见棋子仍有待机动画，切回 2D 或页面隐藏时停帧。
- 第 7 节的发布目录回归仅接受原有 50 件 GLB，或原有 50 件加完整天街 20 件。多余、漏件和异常文件头均报错。云海 PNG 不计入 GLB 清单，打包时另行核对。
