# tools —— 3D 棋盘 / 联机对局的验证脚本

用 Node.js 22 或更高版本运行，先在根目录执行 `npm ci` 安装项目依赖。
以下命令在仓库根目录运行。对局快照写入 `tmp/`，截图位置由 `SHOT_OUT` 指定。

## 模型契约与移动回归

```bash
node tools/regress-model-contract.js
# 对解包后的发布目录另做文件清单和 GLB 文件头检查
node tools/regress-model-contract.js --release-root /path/to/unpacked
```

修改 `public/board3d/model-contract.js` 后，同步 `docs/model-contract.js`。源码回归允许模型缺席。发布包必须包含原版 50 件 GLB，启用浮岛天街时再放入完整的 20 件。另查 `sky-street/sky.png` 与页面加载情况，详见 [3D 开发指南](../docs/3d-dev-guide.md)。

移动回归需要本地测试服和专用的空白 Chrome。先用 `MP_SNAP=0 HOST=127.0.0.1 node server.js` 启动测试服，按下方截图说明打开 Chrome，再运行以下命令。脚本会创建测试房间，默认使用 3000 端口。

```bash
CDP_PORT=9335 node tools/regress-board-motion.js
TOUCH=1 CDP_PORT=9335 node tools/regress-board-motion.js
```

## 开一局 Bot 自动对战

```bash
# 本地（先 node server.js）
node tools/drive-room.js                    # stdout 打印 ROOM=<房号>

# 线上仅在已授权的测试环境运行，先在本机会话设置下述环境变量
node tools/drive-online.js                  # stdout 打印 ROOM=<房号>
```

线上脚本用 `DRIVE_BASE` 读取站点根地址（不含查询串），用 `DRIVE_SC` 读取 `sharecode=<分享码>`。请通过本地环境变量提供，勿把实际值写入仓库。

两者都会把最新后端快照落盘到 `tmp/drive-state.json`，供断言脚本当「真值源」。
⚠ `server.js` 的 `room:addBot` / `game:start` / `auto` **没有 ack 回调**，只能时序发送。

## 断言 3D 渲染与后端一致

```bash
# 先用 CDP 同页抓 {raw, state}，再与后端快照逐格比对
URL="http://localhost:3000/board3d/?room=<房号>" EXPR='({raw:window.__B3.lastRaw,state:window.__MPB.state()})' node tools/eval-cdp.js > tmp/3d.json
node tools/compare-3d-state.js tmp/drive-state.json tmp/3d.json
```

## 截图 / 页面求值（无头 Chrome + CDP）

先启动带调试端口的 Chrome。

```bash
chrome --headless=new --user-data-dir="$(mktemp -d)" --no-proxy-server --remote-debugging-port=9335 --window-size=430,932 about:blank
```

```bash
# 截图（SHOT_DPR 不影响 PNG 尺寸——screencast 帧是 CSS 像素）
CDP_PORT=9335 SHOT_W=430 SHOT_H=932 SHOT_URL="http://localhost:3000/board3d/" \
  SHOT_OUT=docs/shots/x.png node tools/shot.js

# 页面内求值（抓渲染统计、调试口数据）
CDP_PORT=9335 URL="http://localhost:3000/board3d/" EXPR='window.__MPB.road()' node tools/eval-cdp.js
```

## 手机端排查

线上应用自带客户端上报：页面 `probe.js` 把启动/报错信息 POST 到 `/api/clientlog`，
直接 GET 就能读到手机实况（UA、WebGL 支持、报错栈、是否渲染完成）。

```bash
curl -b <cookie> "https://<域名>/api/clientlog"
```
