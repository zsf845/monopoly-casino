# tools —— 3D 棋盘 / 联机对局的验证脚本

所有脚本都用 Node 直接跑，不需要额外依赖（`socket.io-client` 已在 devDependencies 里）。
运行产物统一写 `../tmp/`（本机临时目录，已被 .gitignore 忽略）。

## 契约回归（改 `docs/model-contract.js` 后必跑）

```bash
node tools/regress-model-contract.js        # 19 项断言，全过才提交
```

## 开一局 Bot 自动对战

```bash
# 本地（先 node server.js）
node tools/drive-room.js                    # stdout 打印 ROOM=<房号>

# 线上（先发布；会自动拿 __wb_rsc cookie，只走 polling）
node tools/drive-online.js                  # stdout 打印 ROOM=<房号>
```

两者都会把最新后端快照落盘到 `tmp/drive-state.json`，供断言脚本当「真值源」。
⚠ `server.js` 的 `room:addBot` / `game:start` / `auto` **没有 ack 回调**，只能时序发送。

## 断言 3D 渲染与后端一致

```bash
# 先用 CDP 同页抓 {raw, state}，再与后端快照逐格比对
URL="http://localhost:3000/board3d/?room=<房号>" EXPR='...' node tools/eval-cdp.js > tmp/3d.json
node tools/compare-3d-state.js tmp/drive-state.json tmp/3d.json
```

## 截图 / 页面求值（无头 Chrome + CDP）

需要先起一个带调试端口的 Chrome：

```bash
chrome --headless=new --no-proxy-server --remote-debugging-port=9335 --window-size=430,932 about:blank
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
