# DEV-DC00 证据目录（P0 门禁：依赖、打包与真机验证）

工单：DEV-DC00（docs/45 §2.5 / §2.7 / §2.8 / §7.10 / §15；docs/45-1 任务拆解「DEV-DC00」小节）。
执行人：Agent 子任务；执行环境：Windows 10/11 + PowerShell 7.6.4，Node v22.23.2，pnpm 10.33.2。

## 环境基线（实测，已脱敏）

- Android：OnePlus A6000，Android 10，brand OnePlus；adb `state=device`，serial 证据中截断为 `6d70…ef`。
- iOS：Apple Mobile Device Service `RUNNING`；`listPhoneDevices()` 报告 1 台 USB 附着设备，state `usb`，UDID 证据中截断为 `0000…801E`；本轮实测该设备可起 HEVC 会话（health 200、WS 出帧）。
- 本机另有一个**与本工单无关**的进程：`F:\code\project\CTS\phonebeam\target\release\phonebeam.exe`（PID 22568，10:37 启动），未纳入 DC00 连接审计，未做终止。

## 脱敏规则

- 设备 serial / UDID 一律截断（前 4 + 后 2/4 位）；证据内不出现完整序列号、UDID、token、密钥。
- 响应体二次正则过滤 8 位十六进制 serial 与 25 位 UDID 形态。

## 证据文件清单

| 文件 | 内容 |
| --- | --- |
| `measure.cjs` | 主实测脚本（可复现）：设备发现、会话、/health、内嵌页、候选脚本路径探测、多 WS 客户端、Origin 行为、输入闭环、本机监听审计、断连、iOS 会话探测 |
| `probe-input.cjs` | 输入闭环补充探针：Android / iOS 分别统计基线帧/操作后帧、回执与错误、Android 前台应用旁证 |
| `01-exe-resolve.txt` | `resolveExe()` 解析到的 exe 路径 |
| `01-device-list.json` | 脱敏后的设备发现 JSON |
| `02-session.json` | Android 会话就绪信息（端口/URL/WS/health，id 脱敏） |
| `02-health.txt` | `/health` 响应（device_id 已脱敏） |
| `03-embed-page.html` | 服务端内嵌页原始 HTML（含内联桥接 JS） |
| `03-embed-page.txt` | 内嵌页 HTTP 状态与字节数 |
| `03-script-probe.json` | `/embed.js` 等候选组件脚本路径探测结果（均 404） |
| `03-embed-contract.md` | 从服务端页面提取的桥接契约（组件状态、状态字段、WS 消息、手势动作） |
| `04-ws-clients.json` | 无 Origin / 伪造 Origin / 三并发客户端握手与帧统计 |
| `05-input-loop.txt` | Android 单连接上 tap/scroll/home/text 的收发记录 |
| `05b-input-probe.json` | Android / iOS 输入探针：基线帧、操作后帧、错误回执、iOS 会话状态 |
| `06-network-audit.txt` | 该子进程 TCP 连接表（仅回环 + adb 5037） |
| `07-disconnect.txt` | `session.stop()` 后进程退出与 `/health` 可达性复核 |
| `08-ios-attempt.json` | iOS 会话 health / WS config / 帧统计 |
| `08-verify-package.txt` | `verify-package.cjs` 输出（exe 大小、随包/开发态 SHA-256、LICENSE 大小、退出码） |
| `08b-packaged-tree.txt` | 打包解包目录内 phonebeam 文件清单与字节数 |
| `09-p0-matrix.md` | P0-1～P0-13 + 版本锁定逐项结论、证据指向与未完成项 |

## 结论摘要（详见 09-p0-matrix.md）

- 已通过：依赖锁定、打包解包链路、verify-package、本机回环绑定、设备发现形状、多 WS 并发、双端服务端码流（Android H.264 / iOS HEVC）。
- 部分通过：输入闭环（协议层无错误回执，真机目视落字待 R1）、长文本、iOS 会话、断连复核。
- 阻塞/未完成：Electron 业务窗内 WebCodecs 解码、capturePage 截屏面、组件事件/方法/手势、业务窗脚本加载与 CSP 复核、断网外联抓包审计、息屏/锁屏采集行为。
- 关键风险信号：本构建 `/embed.js` 404、内嵌页无 `customElements.define`；独立 `<phone-beam>` 组件契约在 R1 业务窗复核前不得判为已验证。
