# DEV-DC06-F1 真机验收与收口证据目录

工单：DEV-DC06-F1（docs/45 §10.6 R-1~R-12、§10.7、§14、附录 D；docs/45-1「DEV-DC06-F1」小节）。
执行环境：Windows 本机 + PowerShell 7.6.4，Node v22.23.2，Go 工具链；执行时间 2026-12-17。
契约唯一依据：`docs/45-安卓与iOS设备连接器开发文档.md`；调度依据 `docs/45-1-安卓与iOS设备连接器并行开发任务拆解.md`。

## 0. 结论先行

- **机制层（单测 / 定向 Go / 守卫 / 桌面 Node 夹具）全绿**：详见 `05-guard-and-test-results.txt`；G-02 基线 140 路由 / 144 迁移 / 25 flag / 71 deltas / 2 exceptions，无需再对齐。
- **真机目视闭环未完成**：R-1~R-12 中除协议层可测项外，业务窗投屏、反控落点、AI 闭环、人工接管、打包态真机旅程均缺 Electron 业务窗 harness 或 owner 目视，按阻塞留验，**未用夹具 / 协议层结果冒充真机通过**。
- E-13（设备连接器）**不能标完成**：当前状态为「代码已实施、机制测试通过；真机 R 项与打包态验收待补」。

## 1. 环境基线（实测，已脱敏）

- Android：OnePlus 6（ONEPLUS_A6000，Android 10），adb `state=device`，serial 证据中截断为 `6d70…ef`（见 `01-adb-devices.txt`、`01-device-list.json`）；会话 health 200、H.264 756×1600、WS 8s 抽样 27 二进制帧（`02-android-session.json`）。
- iOS：Apple Mobile Device Service `RUNNING`；`listPhoneDevices()` 报告 1 台 USB 附着设备，state `usb`，UDID 截断为 `0000…801E`；会话 health 200、HEVC 配置 1170×2532、WS 5s 内 104 二进制帧（`04-ios-attempt.json`）。
  - **口径偏差披露**：工单前置提示称「无 iPhone 附着」，与本轮 `phonebeam list` / AMDS 实测结果不符；以上述实测为准，该 iOS 是物理附着还是 AMDS 残留记录，需 owner 目视复核。
- 运行时：`phonebeam@0.1.2`（精确版本，无 `^`/`~`），`resolveExe()` 指向 `desktop/node_modules/phonebeam/npm/bin/phonebeam.exe`。

### 脱敏规则

- serial / UDID 一律截断（前 4 + 后 2/4 位）；证据内不出现完整序列号、UDID、token、密钥。
- 响应体二次正则过滤 8 位十六进制 serial 与 25 位 UDID 形态；设备型号 / OS 版本不属于标识符，原样保留。

## 2. 证据文件清单

| 文件 | 内容 |
| --- | --- |
| `probe.cjs` | 可复现探针：adb 状态、phonebeam 设备发现（脱敏）、Android health/WS 出帧抽样、断连与进程残留、iOS 会话与 WS 抽样；结束后不留运行会话 |
| `01-adb-devices.txt` | `adb devices -l` 原始输出（serial 脱敏） |
| `01-device-list.json` | phonebeam 设备发现（平台 / 名称 / 状态 / 连接 / 脱敏 id + 包版本 + exe 路径） |
| `02-android-session.json` | Android 会话：health 200、codec `avc1.64002A` 756×1600、WS 8s 抽样 27 二进制帧、config 文本（脱敏） |
| `03-process-residual.txt` | `session.stop()` 后 `/health` 不可达、phonebeam.exe 残留计数 0；wrapper `exitCode` 字段未置位（与 DC00 P0-9 相同现象） |
| `04-ios-attempt.json` | iOS 会话：health 200、HEVC `hvc1.1.C000…` 1170×2532、WS 5s 104 二进制帧、config 文本 |
| `05-guard-and-test-results.txt` | 守卫 / 类型检查 / 单测 / 桌面 Node / Go 定向测试命令与结果计数（含未执行项归属） |

## 3. R 项矩阵（§10.6）

| # | 用例 | 判定 | 实测证据 / 命令摘要 | 阻塞与未验证点 |
| --- | --- | --- | --- | --- |
| R-1 | 发现与状态 | **部分通过** | `adb devices -l` 见 Android `device`；`listPhoneDevices()` 报 Android + iOS 两台（`01-device-list.json`） | 拔线 20s 内离线、未授权 / 未信任状态对照样例未测（需物理拔插 + 目视）；业务窗设备列表渲染未在 Electron 业务窗核验 |
| R-2 | Android 投屏 | **阻塞：缺 harness / 需 owner 目视** | 协议层：health 200 streaming、H.264 756×1600、WS 27 帧/8s（`02-android-session.json`） | 业务窗画面是否解码显示、连续滑动 ≥25 fps（`el.status.fps`/stats）、旋转后方向正确，均未在真实窗口目视；协议帧计数不等于画面 fps |
| R-3 | Android 反控 | **阻塞：缺 harness / 需 owner 目视** | DC00 `05-input-loop.txt`/`05b-input-probe.json` 协议层 tap/scroll/home/text 无错误回执；本轮未重复注入 | 单击 / 拖动 / 滚轮 / 右键返回 / 文本 / 主页 / 返回 / 多任务真机落点、中文上屏结果未经人工目视；不得写成真机已支持 |
| R-4 | iOS 投屏 | **阻塞：缺 harness / 需 owner 目视** | 协议层：health 200 streaming、HEVC 1170×2532、WS 104 帧/5s（`04-ios-attempt.json`） | 业务窗 HEVC 解码 / 显示、拖动 ≥25 fps 未验；iOS 设备是否物理附着待 owner 复核 |
| R-5 | iOS 反控 | **阻塞：缺 harness / 需 owner 目视** | 服务端动作白名单 / 拒绝规则由 `TestDeviceHardForbidden` 覆盖（见 `05-guard-and-test-results.txt`） | 单击 / 滑动 / 返回 / 主页 / 多任务 / 文本真机落点未验；`rotate` 按钮不显示且工具报 `device_action_not_supported` 的 UI 行为未在真机核验 |
| R-6 | AI 闭环（Android） | **阻塞：缺真视觉模型 + 业务窗 + owner 目视** | 本轮未发起 AI 会话；observe 截图入模 → tap 卡片确认 → 真机页面变化 → 后截图确认的完整旅程未跑 | 逐张卡片链路、真视觉模型看图、真机前后对照均未验证；夹具 E2E 归 Q1，不冒充真机 |
| R-7 | AI 闭环（iOS） | **阻塞：同 R-6 + iOS 目视** | 仅协议层会话出帧（`04-ios-attempt.json`） | observe → tap 一次成功亦未在真机完成 |
| R-8 | 人工接管 | **阻塞：缺业务窗 harness** | 服务端 handoff / 撤销租约路径由 `TestDeviceGrantListRevokeHandoff` 覆盖（Go 定向测试绿） | 「AI 等待确认时点人工接管 → 卡片取消、状态条 `human_owned`、真机输入权归人」未在真实窗口验证 |
| R-9 | 断线恢复 | **部分通过** | `session.stop()` 后 `/health` 不可达、phonebeam.exe 残留 0（`03-process-residual.txt`） | 投屏中拔线 → 设备坞「连接已断开」→ 重插 → 重连成功、无幽灵进程的完整旅程未做（需物理拔插）；wrapper `exitCode` 字段未置位（DC00 同现象） |
| R-10 | 硬禁区 | **部分通过（服务端层）** | `TestDeviceHardForbidden`、`TestHC*` 37/37、HC-27 批量入口守卫通过（`05-guard-and-test-results.txt`） | 真机 / UI 层「支付密码文本被拒、power 多次被拒、卡片无批量入口」目视未验；device-redline E2E 待 Q1 交付 |
| R-11 | 资源回收 | **部分通过** | 短会话 stop 后本机 phonebeam.exe 计数 0（`03-process-residual.txt`） | 关闭界面静置 10 分钟后进程数 0、退出应用后为 0 未做长等待与业务窗生命周期验证 |
| R-12 | 打包安装包真机 | **阻塞：缺打包态真机验收** | DC00 `08-verify-package.txt`/`08b-packaged-tree.txt`：`pnpm package` 退出 0、解包目录 exe 存在、随包=开发态 SHA-256 一致、LICENSE 随包 | 未启动 `out/OPS Desktop-win32-x64/OPS Desktop.exe` 对真机开会话；打包态发现两机 → 投屏（Android+iOS）→ 控制条操作 → AI observe+tap 一张卡 → 人工接管、`app.asar.unpacked` 启动 exe 均未验 |

## 4. 未验证风险清单（E-13 收口前必须补验）

1. **业务窗解码显示**：Android H.264 / iOS HEVC 在 Electron 业务窗内的 WebCodecs 解码、画面帧率、方向与断线重连，仅有协议层出帧证据，无窗口目视证据（R-2/R-4/R-9）。
2. **真机反控与中文输入**：所有触控 / 按键 / 文本动作的真机落点与上屏结果未目视；`device_text` 中文成功不得据夹具或协议回执判定（R-3/R-5）。
3. **AI 闭环**：真视觉模型 observe 入模、逐张确认卡、真机前后截图对照、人工接管移交均未跑（R-6/R-7/R-8）。
4. **打包态真机**：`pnpm package` 产物在真机上的发现 / 投屏 / 控制 / AI 闭环 / 进程回收未验；asar.unpacked exe 路径仅经静态哈希核对（R-11/R-12）。
5. **iOS 附着状态存疑**：phonebeam/AMDS 报出的 iOS 设备需 owner 确认是真机附着还是服务残留；HEVC 兼容性风险见 docs/45 §12。
6. **E2E 证据待 Q1**：4 条 device spec（settings/workspace/ai-loop/redline）结果在 `docs/42-evidence/DEV-DC05/` 落盘后只读引用；本工单未重跑 195 条桌面 E2E。
7. **服务端全量回归**：本轮仅跑定向 TestDevice / TestHC / HC-28/31；`go test ./internal/app` 全量未执行。

## 5. 文档同步记录（本工单已改）

- `docs/04`：新增 E-13 设备连接器 FR（P1，`device_connector` flag 门控）与安全边界。
- `docs/05`：设备工作台 / 设备坞 / 确认卡 / 选择弹窗交互摘要，指向 docs/45 §8。
- `docs/06`：00144 五表、接口端点、桌面模块、WS 协议与 `DeviceTransport` 增量。
- `docs/08`：DEV-DC00~DC06 任务与验证结果、阻塞项。
- `docs/16`：`device` 领域与 9 个工具、能力投影、侧问 / 子智能体限制；目录条目数口径 325 → 334。
- `docs/90`：D-233 追加验证记录与真机阻塞（不改决策本体）。
- `docs/45`：§2.8/§7.7 embedMode 口径同步为「默认 iframe（P0-12 实测），component 保留可配置」；§7.10 asar.unpack 通配符实测口径 `**/node_modules/phonebeam/**`。
- `docs/design/desktop-v2/01-桌面端UI重设计规范.md`：设置入口 28 → 29（`/settings/local/devices`）。

## 6. 红线遵守

- 未改业务源码；未删除 / 跳过 HC 测试；未伪造真机结果；未执行 git add / commit / push / reset / branch。
- 发现的实现缺陷（若有）仅在本报告与 08 记录中列出修复建议，不自行热修。
