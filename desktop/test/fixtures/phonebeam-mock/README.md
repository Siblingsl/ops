# phonebeam-mock（测试夹具）

> **夹具，不是真机；不得用于真机验收。** 本目录只服务于 DEV-DC02-Q0 及其下游单测 / E2E，模拟 `phonebeam@0.1.2` 命令行与本地 HTTP/WS 行为；不代表真机兼容性，真机验收见 `docs/45` §10.6（R-1～R-12）。

## 用途

- 供 D1/D3/D4/D5 桌面单测与 Q1 E2E 经 `PHONEBEAM_EXE`（或 `deviceConnector.exePath`）注入，替换真实 phonebeam 二进制。
- 同时提供可被 Node `require` 的 mock 运行时（`mock-runtime.cjs`），供单测直接注入或替换 npm API，保证 `listPhoneDevices` / `startPhoneBeam` 契约一致。
- 零第三方依赖：仅使用 `node:http` / `node:net` / `node:crypto` / `node:fs` / `node:path` / `node:child_process`。

## 文件

| 文件 | 职责 |
|---|---|
| `phonebeam-mock.cjs` | CLI 垫片：`list --json` 与 `<android|ios> --port 0 [--serial …] [--fps N]`；stdout 打印 ready / ended 行；响应 SIGTERM / SIGINT |
| `phonebeam-mock.cmd` | Windows 垫片：把全部参数转发到 Node CLI（`PHONEBEAM_EXE` 指向它） |
| `mock-runtime.cjs` | 可 `require` 的 `listDevices()` / `startSession(platform, opts)`；会话字段对齐 §2.2 / §7.3 / 附录 F |
| `mock-server.cjs` | 本地 HTTP + WS mock 服务：`/health`、`/embed.js`、`/?embed=1`、`/ws`、`/__log` |
| `mock-ws.cjs` | 最小 RFC6455 编解码、服务端 socket 挂载与最小 WS 客户端（供 smoke / 单测连本地服务） |
| `embed-fixture.js` | 浏览器侧 `<phone-beam>` 夹具自定义元素（Shadow DOM、status、方法、事件），由本地服务在 `/embed.js` 运行时提供，不打进 renderer bundle |
| `smoke.cjs` | 零依赖自测脚本（见下） |

## 命令行契约（对齐 docs/45 §2.2、§2.3、附录 A）

### 列表

```
phonebeam-mock list --json
```

输出一行 JSON：

```json
{
  "devices": [
    { "platform": "android", "id": "MOCK-ANDROID-001", "name": "Mock Android Device", "state": "device", "connection": "usb" },
    { "platform": "ios", "id": "MOCK-IOS-001", "name": "Mock iPhone", "state": "unauthorized", "connection": "usb" }
  ]
}
```

### 启动会话

```
phonebeam-mock android --port 0 --serial MOCK-ANDROID-001 --fps 30
phonebeam-mock ios --port 0
```

启动后 stdout 第一行 ready 事件：

```json
{
  "event": "ready",
  "platform": "android",
  "id": "MOCK-ANDROID-001",
  "device": "Mock Android Device",
  "port": 52134,
  "url": "http://127.0.0.1:52134/",
  "embed": "http://127.0.0.1:52134/?embed=1",
  "ws": "ws://127.0.0.1:52134/ws",
  "health": "http://127.0.0.1:52134/health"
}
```

结束（SIGTERM / SIGINT / 会话停止）时打印：

```json
{ "event": "ended", "reason": "signal" }
```

## 本地服务端点

| 端点 | 说明 |
|---|---|
| `GET /health` | 返回 `{ codec, width, height, frames, fps, decoded, idle, state, platform, device, config, error }`；`frames` / `decoded` 随每次请求递增 |
| `GET /embed.js` | 夹具 `<phone-beam>` 自定义元素源码（`application/javascript`，no-store）；`PB_MOCK_EMBED_404=1` 时返回 404 |
| `GET /?embed=1` | iframe 兜底占位页（灰底占位），无业务代码 |
| `WS /ws` | 连接后先推 `config` 文本消息；接受客户端 JSON 输入并记录到 `/__log`；可发假二进制帧 |
| `GET /__log` | `{ session, inputs: [{ type, ...payload, at }] }`，供测试断言收到的输入 |
| `POST /__log/reset` | 清空已记录输入 |
| `POST /__stop` | 优雅停止通道：触发会话停止并由 CLI 打印 `ended` 行（Windows 下 SIGTERM 不投递到 Node 监听者，经此端点停止） |

### WS 协议（对齐 §2.3 / 附录 A）

- **S→C 文本 `config`**：`{ type:"config", platform, device, codec, mime, description, width, height, rotation }`。
- **C→S 输入类型**：`tap` `{x,y}`、`swipe` `{x1,y1,x2,y2,duration_ms}`、`scroll` `{x,y,dx,dy}`、`key` `{name}`、`text` `{text}`、`keyframe`。
- **S→C 二进制帧**：`u8 0x01`、`u8 keyframe(0|1)`、`u64 BE pts_us`、裸样本（夹具样本为占位字节，不做真实解码）。

### `<phone-beam>` 夹具元素（对齐 §7.4）

- 属性：`ws`（WS URL）。
- `el.status`：`{ ready, state, fps, idle, decoded, frames, config, error }`。
- 方法：`el.send(obj)`、`el.key(name)`、`el.tap(x,y)`、`el.swipe(x1,y1,x2,y2,ms)`、`el.text(s)`、`el.keyframe()`。
- 事件：`ready`（detail = config）、`stats`（每 1s，detail `{fps,idle,decoded}`）、`error`、`ended`。
- 输入经 WS 转发，服务端记录到 `/__log`。

## 测试钩子（环境变量）

| 变量 | 行为 |
|---|---|
| `PB_MOCK_REJECT=1` | 拒绝启动：退出码 2，stderr 写拒绝原因 |
| `PB_MOCK_READY_DELAY_MS=N` | ready 行前延迟 N 毫秒 |
| `PB_MOCK_EMBED_404=1` | `/embed.js` 返回 404 |
| `PB_MOCK_WS_DROP=1` | `/ws` 建立后约 250ms 主动断开 |
| `PB_MOCK_FPS=N` | 指定假帧率（默认 30；CLI `--fps` 优先） |
| `PB_MOCK_DEVICE_MODE=default|none|android-offline|ios-unpaired` | 列表模式：`none` 空列表；`android-offline` android `offline`；`ios-unpaired` ios `unpaired` |
| `PB_MOCK_ANDROID_STATE` / `PB_MOCK_IOS_STATE` | 覆盖列表里对应平台的 state |

## mock-runtime API（供单测 require）

```js
const { listDevices, startSession } = require('./mock-runtime.cjs')

const { devices } = listDevices()
const session = await startSession('ios', { hooks: { fps: 30 } })
// session 字段：platform, id, device, port, embed, ws, health, url,
//               embedUrl, wsUrl, healthUrl, child, stop(), onEnded(cb),
//               getInputLog(), resetInputLog(), server
session.stop()
```

## 自测（smoke）

在 `desktop/` 目录下，使用本机 Node ≥22：

```powershell
node test/fixtures/phonebeam-mock/smoke.cjs
```

覆盖：`list --json`、`list mode=none`、拒绝启动钩子、health 计数递增、WS 收发与 `/__log` 记录、`/embed.js` 夹具组件、iframe 兜底占位页、`/__stop` 停止并输出 ended、`embed.js` 404 钩子、`/ws` 断开钩子、延迟 ready 钩子、mock-runtime API 契约。

## 边界与红线

- 本目录不改任何业务代码；夹具不被 `desktop/src` / `renderer/` 源码直接引用。
- 不得用夹具输出作为真机兼容证据；真机链路必须按 §10.6 单独留证。
- 不在夹具、日志或测试数据中写入真实密钥或设备 UDID / serial。
