# 服务端桥接契约提取（phonebeam 0.1.2，实测自运行会话）

来源：`http://127.0.0.1:<port>/?embed=1` 内嵌页原始 HTML（`03-embed-page.html`）；WS 实测记录见 `04-ws-clients.json` / `05b-input-probe.json`。

## 1. 组件形态（重要，与设计文档对照）

- 候选脚本路径探测结果（`03-script-probe.json`）：`/embed.js`、`/component.js`、`/phonebeam.js`、`/index.html`、`/demo.html` 全部 **HTTP 404**（body `not found`，9 字节）。
- 内嵌页内**未出现 `customElements.define`**；`<phone-beam>` 标签仅出现在帮助/说明文案中，不可作为已注册组件使用。
- 本构建可内嵌的实际形态：iframe `<iframe src="http://127.0.0.1:<port>/?embed=1">`（纯画面：无头部、尾部、控制条），页内是一个 `<canvas id="screen">` + 内联 JS 桥接；状态挂在 `window.__phoneBeam`（别名 `window.__phoneBridge`）。
- 设计文档 §7.11.C / §8.1.7 假设的独立 Web Component（`ready/stats/error/ended` 事件、`el.status`、`el.key/tap/swipe/text/keyframe`、`ws` 属性）在本构建服务端**未提供**；R1 业务窗必须先复核上游是否另有组件入口，再决定 `embedMode`。

## 2. 页面暴露状态对象（`window.__phoneBeam`）

| 字段 | 含义 |
| --- | --- |
| `ws` | 当前 WebSocket 实例 |
| `decoder` | WebCodecs VideoDecoder 实例 |
| `config` | 最近一条 `config` 消息（codec/分辨率/描述/旋转） |
| `rotation` | 当前旋转角（0–359） |
| `state` | 连接状态：`connecting` / `connected` / `streaming` / `error` / `ended` |
| `ready` | 是否已解码出首帧 |
| `frames` | 收到的二进制样本数 |
| `decoded` | 已解码帧数 |
| `fps` / `recvFps` | 解码/接收帧率计数 |
| `idle` | 空闲标志 |
| `error` | 最近错误描述（解码/配置/解码错误） |
| `codec` | 当前 codec 字符串 |
| `lastFrameAt` | 最近帧时间戳（performance.now） |

## 3. WebSocket 协议（`ws://127.0.0.1:<port>/ws`）

### 3.1 服务端 → 客户端（文本 JSON）

| `type` | 字段 | 说明 |
| --- | --- | --- |
| `config` | `platform`、`device`、`codec`、`mime`、`width`、`height`、`description`(b64 AVCC/HVCC)、`rotation` | 解码器配置；新客户端连上后由页面主动发 `keyframe` 请求关键帧 |
| `size` | `width`、`height` | 画面尺寸变化 |
| `rotation` | `degrees` | 旋转角变化 |
| `status` | `state`、`detail` | 运行状态推送 |
| `error` | `message` | 错误 |
| `ended` | `reason` | 会话结束；独立 `--window` 应用在 500ms 后自关 |

### 3.2 服务端 → 客户端（二进制样本）

字节布局：`[u8 0x01][u8 key][u64 BE pts_us][AVCC/HVCC 样本]`；`key=1` 为关键帧，`key=0` 为差帧。解码器要求先有关键帧，差帧在 GOP 中间到达会被丢弃。

### 3.3 客户端 → 服务端（文本 JSON，动作白名单）

| `type` | 字段 |
| --- | --- |
| `tap` | `x`、`y`（归一化 0..1，显示方向） |
| `swipe` | `x1`、`y1`、`x2`、`y2`、`duration_ms` |
| `scroll` | `x`、`y`、`dx`、`dy` |
| `key` | `name`：`back` / `home` / `recents` / `power` / `volume_up` / `volume_down` / `mute` / `enter` / `delete` / `rotate` |
| `text` | `text`（注入设备文本，含中文） |
| `keyframe` | 无字段，请求关键帧 |

### 3.4 连接行为

- 页面断线后 1s 自动重连（`setTimeout(connect, 1000)`）；`ended` 状态下不重连。
- WS `binaryType = 'arraybuffer'`。

## 4. 指针手势映射（内嵌页自带，供 R1 对照）

- 左键单击（位移 < 8px、时长 < 600ms）→ `tap`；按住拖动 → `swipe`；滚轮 → `scroll`；右键 → `key: back`。
- 坐标经 `toNorm()` 按当前旋转角换算到画面归一化坐标。
- 音量键在页面内为按住重复（380ms 后每 130ms 一次）。

## 5. 本轮未在本契约中确认的项

- 独立 `<phone-beam>` 自定义元素的属性（`ws`）、实例方法（`key/tap/swipe/text/keyframe`）、自定义事件（`ready/stats/error/ended`）：服务端未暴露，待 R1 复核上游是否另有入口。
- 业务窗（Electron 渲染器）内加载该页/脚本时的 CSP、混合内容、跨域限制：本轮未在 Electron 窗内实测。
- iOS `paste` 专用动作：协议动作白名单内未见 `paste` 类型，iOS 文本走 `text`。
