# DEV-DC00 P0 实测矩阵（对照 docs/45 §2.7 十三项）

判定口径：**通过**＝本轮真实命令/实测满足该条；**部分通过**＝协议/服务端层已验证，设备 UI 目视或 Electron 业务窗层未验证；**阻塞**＝缺真机/缺 harness，未执行；**不通过**＝实测与契约不符。
所有证据均在本目录；设备 serial/UDID 已脱敏。

| 项 | 判定 | 实测摘要 | 证据 | 限制 / 未完成 |
| --- | --- | --- | --- | --- |
| P0-1 设备发现输出 | 通过 | `listPhoneDevices()` 返回 `devices[]`，字段 `platform/id/name/state/connection`；Android `state=device`，iOS `state=usb`；`resolveExe()` 指向 `node_modules/phonebeam/npm/bin/phonebeam.exe` | `01-device-list.json`、`01-exe-resolve.txt` | iOS 未信任/开发者模式关闭等细分状态本轮未构造对照样例 |
| P0-2 多 WS 客户端 | 通过 | 3 个并发 WS 客户端全部握手成功，各自收到 `config` 与约 20 个二进制帧（4s 窗口）；无 Origin 客户端与伪造 Origin 客户端行为一致 | `04-ws-clients.json` | 服务端**未做 Origin 校验**（伪造 `Origin: http://evil.example` 仍可握手并收流）；该暴露面收口在 R1 评估 |
| P0-3 Electron Android H.264 | 部分通过 | Android 会话 `config`：codec `avc1.64002A`，mime `video/avc`，756×1600；WS 二进制样本持续到达（基线 15 帧、操作后 24 帧） | `02-health.txt`、`05b-input-probe.json` | Electron 业务窗内 WebCodecs `VideoDecoder` 硬解 → Canvas 渲染未在本轮 node-only 环境验证；属 R1 桌面 harness |
| P0-4 Electron iOS HEVC | 部分通过 | iOS 会话 `health` 200：codec `hvc1.1.C000…`，mime `video/hevc`，1170×2532，frames/keyframes=1，error=null；WS 5s 内 167 二进制帧，`config` 到达 | `08-ios-attempt.json` | 业务窗 HEVC 解码/显示未验证；iOS 软/硬解路径以 R1 实测为准 |
| P0-5 截屏面 capturePage | 阻塞 | 本轮未运行 Electron 渲染器，未执行 `webContents.capturePage()`；服务端内嵌页自带 canvas → offscreen canvas → PNG 快照逻辑 | `03-embed-page.html`（截图按钮段） | 真实 capturePage 截屏面与出帧判定需 R1 桌面窗；不得用本节点快照冒充真机截图 |
| P0-6 Android 输入闭环（含中文） | 部分通过 | `tap`/`swipe`/`scroll`/`home`/`text`(中文「你好 phonebeam」) 经 WS 发送，服务端无 `error`/`ended` 回执；操作后流继续出帧；228 字长文本发送无错误回执 | `05-input-loop.txt`、`05b-input-probe.json` | 设备 UI 是否真正落点/落字未经人工目视核验；点击位置、滚动方向、按键生效、文本上屏归入 R1 真机闭环 |
| P0-7 iOS HID 输入（含中文） | 部分通过 | iOS 会话上发送 `tap`/`home`/`text`(中文)，无 `error`/`ended`；4.5s 内 196 二进制帧 | `05b-input-probe.json` | iOS 触控/按键/文本上屏目视未核验；协议白名单内未见独立 `paste` 动作，iOS 文本走 `text` |
| P0-8 本地暴露面与外网行为 | 部分通过 | 该 phonebeam 子进程 TCP 连接仅 127.0.0.1 监听 + 到 adb 5037 的本地 ESTABLISHED；无非回环连接 | `06-network-audit.txt` | 断网/抓包级外联审计未做；WS Origin 校验缺失（见 P0-2）；未观察到 Defender 拦截（打包进程正常完成） |
| P0-9 断线与息屏行为 | 部分通过 | `session.stop()` 后 `/health` 不可达；内嵌页逻辑为断线 1s 自动重连、`ended` 后不重连 | `07-disconnect.txt`、`03-embed-page.html` | 子进程 `exitCode` 在 5s 复核窗口内未置位，退出清理需 R1 复核；息屏/锁屏/USB 重连后采集行为未测 |
| P0-10 长文本/剪贴板/paste | 部分通过 | 228 字符中文长文本经 `text` 发送，服务端无错误回执 | `05-input-loop.txt`、`05b-input-probe.json` | 剪贴板粘贴路径、超长文本截断上限、iOS `paste` 行为未单独验证；工具参数上限（≤200 字）待 R1 依实测回填 |
| P0-11 forge 打包 + asar.unpack + 打包态真机 | 部分通过 | `pnpm package` 退出 0；`verify-package.cjs` 退出 0：exe 存在、随包与开发态 SHA-256 一致、LICENSE 随包；解包目录 10 项文件齐全 | `08-verify-package.txt`、`08b-packaged-tree.txt` | **未完成**：启动打包后的 OPS Desktop 对真机开会话（P0-11 第二段）；本轮只验证开发态 exe 起流。打包态设备发现/投屏/输入待 R1 |
| P0-12 `<phone-beam>` 事件/方法/手势 | 不通过（本构建实测） | `/embed.js` 404；内嵌页无 `customElements.define`；未暴露 `ready/stats/error/ended` 事件、`el.status`、`el.key/tap/swipe/text/keyframe` 方法或 `ws` 属性；对外仅 `window.__phoneBeam` 状态对象 + 页内 canvas 桥接 | `03-script-probe.json`、`03-embed-contract.md`、`03-embed-page.html` | 兜底口径：iframe `session.embed` + 主进程 WS 发输入；R1 复核上游是否另有组件入口后再定 `embedMode` |
| P0-13 业务窗运行时加载 embed.js/ws | 部分通过 | WS 端点可由本地客户端连接并收 `config`/帧；独立组件脚本 `/embed.js` 404 | `04-ws-clients.json`、`03-script-probe.json` | 开发态 Vite :5173 与打包态 forge 渲染器内的脚本加载、CSP、混合内容、跨域均未在 Electron 业务窗实测（缺 harness） |
| 运行时版本与 SHA-256 锁定 | 通过 | `package.json` 精确 `"phonebeam": "0.1.2"`（无 `^`/`~`）；lock integrity `sha512-XiQIxsL8…TIOdQ==`；exe SHA-256 `544f6edb…fa5d2`（随包=开发态），2,931,200 字节 | `08-verify-package.txt`、`08b-packaged-tree.txt`、`desktop/pnpm-lock.yaml` | exe 自报版本 `0.1.0`（`phonebeam version`），与 npm 包版本号不同；以 npm 0.1.2 为准 |

## 未验证项与风险汇总

1. Electron 业务窗内 WebCodecs 解码（Android H.264 / iOS HEVC）→ 渲染到 Canvas 的全链路未实测。
2. 打包态 OPS Desktop 真机会话未启动；asar 解包已验证，打包态运行时行为待 R1。
3. 独立 `<phone-beam>` 组件在本构建不可用；`embedMode` 不得在 R1 复核前判为 `component` 已验证。
4. 断网外联审计、息屏/锁屏采集、剪贴板/paste 路径、长文本上限、Defender 实际拦截表现未完成。
5. 本机无关进程（CTS/phonebeam）未纳入审计，未做终止。
