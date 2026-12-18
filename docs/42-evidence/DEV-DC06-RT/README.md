# DEV-DC06-RT 真机验收汇总（docs/45 §10.6 R-1～R-12）

执行时间：2026-12-18（Windows 11，物理 Android OnePlus 6 + 物理 iPhone USB 附着）。
口径：`docs/45` §10.6 / §10.8 —— 只用真实 Electron 桌面端 + 真实 `phonebeam@0.1.2` 运行时 + 物理设备实测；**未使用 phonebeam-mock 夹具，未以模拟模型冒充真视觉模型**；serial/UDID 已截断脱敏。
轮次：第一轮真机验收暴露 D-1/D-2/D-3 三个缺陷（证据归档 `evidence-before-fix/`）；按 `DEV-DC06` 修复后复测（`evidence/`）。第二轮接入真实视觉模型网关后暴露并修复 D-4/D-5/D-6（`server/internal/ai`、`device_connector_grants.go`、`DeviceActionCard.tsx`、`desktop manager.ts`），真实模型下 R-6/R-7/R-8 开发态与打包态均 PASS，R-12 重建打包产物并复验（`evidence/model-r678/`、`packaged/evidence-r12/`）。

- 开发态（Vite 5173 + 本地 Go API）明细：`dev/README.md`
- 打包态（`pnpm package` 产物 `OPS Desktop.exe`，`app.asar.unpacked` 启动）明细：`packaged/README.md`
- 修复前对照：`evidence-before-fix/`（只读归档，未覆盖）；`evidence/` 为第一轮修复后复测；`evidence/model-r678/`、`packaged/evidence-r12/` 为第二轮（D-4..D-6）结果。

## 第三轮（2026-12-18 晚间；R-2/R-3/O-5 复验、R-9 自动断连、R-12 iOS 打包态补跑）

| # | 用例 | 最终结论 | 关键实测 | 证据 |
|---|---|---|---|---|
| R-2/R-3/O-5 | Android 投屏/反控/帧率口径 | **通过（带限制）** | O-5：静态 Settings 空闲 9.2 fps 属静态不发帧；Chrome 持续滑动 11s 平均 decoded **30.5**、health frames 增量 **30.6**（≥25，`active_ge25:true`）→ 旧证据 <25 是静态采样统计口径。R-3 rotate（Chrome 页面）：health `606×1280→1280×606`、adb 截屏 `1080×2280→2280×1080`，恢复后 `user_rotation=0,accelerometer_rotation=0`；`wheel_changed:true`、`right_back_home:true`。中文/Unicode 不落字（`text_oracle:"ascii_only"`，phonebeam 上游仅 ASCII）；按 docs/45 G8 最小修复：`device_text` 工具描述与 `DeviceTextInput` placeholder 明确 Android 仅支持 ASCII、中文人工粘贴。 | `evidence/r235-o5-android/`、`dev/rt-r235-o5.cjs` |
| R-9 | 断线恢复（自动部分） | **通过（自动 adb transport 断连；人工子项未执行）** | `adb reconnect`：`state_sequence=["live","disconnected","live"]`，`events_sequence_raw=["session-state:disconnected","session-state:live"]`；断线时设备坞「连接已断开」/占位「画面连接已断开，正在重连…」，恢复后新端口 iframe streaming、新 health 200、旧 health 已失效（`iframe_port_changed:true`、`auto_recovered_without_manual_click:true`）；OPS 派生 phonebeam `1→1` 无堆积、脚本退出后 0。 | `evidence/r9-adb-reconnect/`、`dev/rt-r9-reconnect.cjs` |
| R-12 | 打包态 iOS 投屏+控制条（iPhone 重新附着后补跑） | **通过** | 既有打包产物 `OPS Desktop.exe`（SHA-256 `a676f9e5…8afa2c`，含 D-1..D-6；本轮未重新打包）：discovery Android+iOS 均 `device/usb`；iOS 工作台 iframe `http://127.0.0.1:52118/?embed=1` `streaming/ready=true`、health 200 `1170×2532` `video/hevc`（4 次采样 decoded 53→107）；iOS 控制条 13 键，`rotate` 返回 `{ok:false, code:'device_action_not_supported'}`；Android 同步复验通过（14 键、streaming、health 200 `606×1280`、home/back ok）。 | `packaged/evidence-r12/r12-mirror/r12-mirror.json` 及同目录 android/ios/workspace PNG |

### 第三轮发现并修复的缺陷（R-9）

| 编号 | 缺陷 | 修复 | 回归 |
|---|---|---|---|
| D-7（high） | `manager.ts` `onEvent` 把 Node EventEmitter 监听器直接当 `(event,payload)` 用，实际只收到 payload，IPC 层把对象当 `kind`，渲染器 preload 全部丢弃 → 断线后 UI 状态条/占位不更新 | 按事件名分别包装 handler，显式 `cb('session-state', payload)`/`devices-changed`/`runtime-changed` | `desktop/test/device-connector-manager.test.cjs` onEvent 转发/取消订阅 |
| D-8（high） | `onEnded` 与 `child exit` 重复触发并发重启；同名 `sessionId` 重启覆盖 transport 句柄，旧回调误触发新会话并堆积 phonebeam | `handleExit` 断开态早退；`restartEntry` 先 `stopSession` 旧句柄再启动；transport 回调绑定本次 `SessionHandle`，`startSession` 先停旧同名句柄 | `device-connector-session.test.cjs` 重复退出/重启刷新；`device-connector-transport.test.cjs` 同名重启隔离 |
| D-9（high） | 自愈重启换端口后渲染器只更新 `sessionState`，iframe/health 仍持旧端口死链 | `use-device.ts` 收到 `live` 事件后 `refreshAfterRestart` 重新 `deviceStartSession` 更新三个 URL，设备缓存暂空时 600ms×8 重试 | `renderer/tests/device-workspace.test.mjs` 守卫 + 真机 R-9 |
| D-10（medium） | 重启尝试失败一次即永久 `ended/restart-failed`，未按下一档退避重试；`adb reconnect` 刚恢复时 phonebeam 首次拉起可能因设备未就绪失败 | 失败也消耗一次重启尝试，未达 `MAX_RESTARTS=2` 时按下一档退避继续重试，耗尽才置 `ended` | `device-connector-session.test.cjs` 首次失败第二次成功回 `live`；真机 R-9 |

- 第三轮回归：`desktop` `pnpm build` 后 `node --test test/device-connector-{manager,session,transport}.test.cjs` **54 pass / 0 fail**；`renderer` `device-workspace.test.mjs` + `device-embed-methods.test.mjs` **18 pass / 0 fail**；`server` `go test ./internal/app -run 'TestDeviceConnectorCatalogShape|TestDeviceConnector' -count=1` ok。
- 第三轮未闭环/剩余项：R-9 人工子项（Android 物理拔线 20s 并重插、Android 撤销 USB 调试授权 `unauthorized`、iPhone 锁屏/取消信任 `unpaired`）无执行证据；R-4 iOS fps 仍沿用第一轮 18.6<25（本轮未重测）；R-5 iOS 除 rotate 外的设备侧 oracle 仍无 adb 类手段；iOS 中文/滚轮/右键不适用；本轮打包 exe 未重建（最新 R-9/R-3 修复仅在开发态验证）。

## 第二轮总矩阵（2026-12-18 下午；真实模型 `auto/deepseek-v4.1-flash`）

| # | 用例 | 最终结论 | 关键实测 | 证据 |
|---|---|---|---|---|
| R-6 | AI 闭环 Android | **通过（开发态+打包态）** | 真模型 observe 读图 → 单张 tap 卡 → 用户正常确认 → 命令 succeeded → adb 焦点 SettingsHomepageActivity→SubSettings（WLAN 页）+ 截屏哈希变化 → 追问能描述当前页 | `evidence/model-r678/r6-android-ai/`、`packaged/evidence-r12/r6-android-ai/` |
| R-7 | AI 闭环 iOS | **通过（开发态+打包态）** | observe 读 App Library → 单张 tap 卡确认 → 打开「小红书」→ 追问能描述首页笔记流 | `evidence/model-r678/r7-ios-ai/`、`packaged/evidence-r12/r7-ios-ai/` |
| R-8 | 人工接管 + 卡片取消 | **通过（开发态+打包态）** | 取消卡：UI 已取消 / DB rejected / 命令 0；待确认时正常点击接管（不被遮罩）：`human_owned`、租约 `revoked`、卡片即时与刷新后均「已取消」/DB rejected/命令 0；O-4 复核关闭 | `evidence/model-r678/r8-handoff-model/`、`packaged/evidence-r12/r8-handoff-model/` |
| R-12 | 打包安装包真机 | **通过（主链路）** | 重建 exe（SHA-256 `a676f9e5…8afa2c`）含 D-1..D-6；打包态 R-6/R-7/R-8 实机 PASS；Android 工作台 iframe streaming/health 200/14 键控制条/home adb oracle 通过；iOS 工作台/控制条单独复验时 iPhone 脱离 USB 未再重跑（以打包态 R-7 实机闭环为准） | `packaged/evidence-r12/`、`packaged/evidence-r12/r12-mirror/r12-mirror.json` |
| R-2/3/4/5 | 投屏与反控 | **部分通过（遗留）** | 打包态 Android fps 0–3<25（O-5）；iOS 其余动作设备侧 oracle、中文输入/滚轮/右键返回未覆盖 | 见第一轮矩阵与 `r12-mirror/` |
| R-9 | 断线恢复 | **部分通过（待人工）** | 退出后派生 phonebeam=0；物理拔插、取消 USB 调试授权、iPhone 锁机/取消信任需人工单步配合 | `evidence/r9-reconnect/` |

## 第二轮修复缺陷

| 编号 | 修复点 | 复测 |
|---|---|---|
| D-4（blocking） | `server/internal/ai/client.go` `outboundMessages`：role=tool 文本消息后追加 user 多模态消息承载图片（原 `MarshalJSON` 丢弃 tool `Images`） | R-6/R-7 真模型读图并完成预期点按；`TestToolMessageImagesSerializedForModel` |
| D-5（high） | `revokeDeviceGrant` 取消绑定租约的待确认卡（rejected + action.updated）；`DeviceActionCard.resolveState` 映射 `rejected→cancelled` | R-8 关：刷新后仍「已取消」；`TestDeviceHandoffCancelsPendingCard` |
| D-6（high） | `desktop/src/device-connector/manager.ts` 每 8s 心跳重报缓存快照，保活服务端 20s 在线窗口（原只在变化时 sync → 20s 后建租约 409 `device_offline`） | 打包态连续 R-6/R-7/R-8 真机均能建租约；manager 单测 21 pass |

## 第一轮总矩阵（2026-12-18 上午；D-1/D-2/D-3 修复后）

| # | 用例 | 结论 | 关键实测 | 证据目录 |
|---|---|---|---|---|
| R-1 | 发现与状态 | **通过（带保留）** | 本地桥 Android ONEPLUS A6000（device）+ iPhone（device，D-3 归一化）在线；`/agent/devices` 4 行（2 行当期 desktop_online=true，2 行旧记录），Android+iOS 均在；拔线 20s 离线/未授权状态未验证（归 R-9） | `dev/evidence/r1-discovery/` |
| R-2 | Android 投屏 | **部分通过** | 会话 live，内嵌帧加载到 127.0.0.1 会话源（D-1 复测通过，不再 about:blank）；health streaming，606x1280，avc1，rotation 0；12s 74 帧，**平均估算 fps 4.8（末值 1）**<25；rotate 下发 ok 但分辨率/旋转未变 | `dev/evidence/r2-android-mirror/` |
| R-3 | Android 反控 | **部分通过** | 8 项输入桥 ok:true；adb 焦点/ResumedActivity 证实 home 从设置页回 launcher；tap/swipe 截图哈希前后变化；文本未在 uiautomator dump 命中（中文输入未验证）；滚轮/右键返回未覆盖 | `dev/evidence/r3-android-control/` |
| R-4 | iOS 投屏 | **部分通过** | 会话 live，帧加载；health streaming，1170x2532，HEVC hvc1，rotation 0；12s 242 帧，**平均估算 fps 18.6（末值 20.6）**<25 | `dev/evidence/r4-ios-mirror/` |
| R-5 | iOS 反控 | **部分通过** | rotate 按钮隐藏正确；**D-2 复测通过**：rotate 下发 `{ok:false, code:'device_action_not_supported'}`；home/back/swipe/text 桥 ok:true，设备侧落地未验证（iOS 无 adb oracle） | `dev/evidence/r5-ios-control/` |
| R-6 | AI 闭环 Android | **阻塞：无真实视觉模型凭据** | 仅模拟模型 mock-writer/mock-fast/mock-embed，`model_vision_ok=false`；未执行 observe→tap，未以 mock 冒充 | `dev/evidence/env/` |
| R-7 | AI 闭环 iOS | **阻塞：无真实视觉模型凭据** | 同 R-6 | `dev/evidence/env/` |
| R-8 | 人工接管 | **部分通过** | 选择器两行 enabled（D-3 复测通过）；提交后租约 active；人工接管经 force click（隐私遮罩拦截，O-4）撤销，租约终态 DB `revoked`；状态条相位 `no_vision`，**未到达 human_owned**；确认卡取消链路在无真模型下不可复现 | `dev/evidence/r8-handoff/` |
| R-9 | 断线恢复 | **部分通过（仅进程回收）** | 物理拔插断连/重插未执行（待人工配合）；本 harness 派生进程退出后计数 0；外部 CTS phonebeam 非本产物 | `dev/evidence/r9-reconnect/`、`dev/evidence/r11-recycle/` |
| R-10 | 硬禁区 | **通过（带保留）** | Go `TestDeviceHardForbidden` PASS（敏感文本/power 重复 403、iOS rotate/未知动作 422）；设备工作台 37 按钮批量/全部/一键命中 0；真机会话级拒绝未端到端复验 | `dev/evidence/r10-redline/` |
| R-11 | 资源回收 | **部分通过（开发态）** | 开发态关闭后/退出后本 harness 派生 phonebeam 计数 0；10 分钟空闲浸泡引用打包态：t0=2、t5=2、**t10=0**、退出后 0（O-4：0–5 分钟未即时释放） | `packaged/evidence/r12/r11-10min-soak.json` |
| R-12 | 打包安装包真机 | **部分通过（修复前产物；待重建复验）** | `pnpm package` 重建产物中两个 phonebeam 子进程 `ExecutablePath` 均在 `resources/app.asar.unpacked/...`（通过）；本地发现两机通过；投屏 D-1、rotate D-2、接管 D-3 阻塞均为修复前打包态复现，D-1/D-2/D-3 修复后仅在开发态复测通过，打包态待下次 `pnpm package` 后复验；真视觉模型缺失阻塞 | `packaged/README.md`、`packaged/evidence/` |

## 修复项复测结论（D-1 / D-2 / D-3）

| 编号 | 修复点 | 复测结论 | 证据 |
|---|---|---|---|
| D-1 | 帧导航守卫豁免回环 phonebeam embed/health/ws | **通过**：R-2/R-4 内嵌帧均加载到 127.0.0.1 会话源，health streaming，不再 about:blank、零请求 | `dev/evidence/r2-android-mirror/`、`dev/evidence/r4-ios-mirror/` |
| D-2 | iOS 不支持动作前置拒绝 `device_action_not_supported` | **通过**：R-5 rotate 下发返回 `{ok:false, code:'device_action_not_supported'}`，未调用输入发送器 | `dev/evidence/r5-ios-control/` |
| D-3 | phonebeam 状态归一化（usb→device） | **通过**：服务端 `/agent/devices` 返回 Android+iOS，选择器 enabled，可建立 active 租约 | `dev/evidence/r1-discovery/`、`dev/evidence/r8-handoff/` |

## 既有缺陷与观察（开发态与打包态，仅记录未热修）

| 编号 | 级别 | 位置 | 现象 | 建议 |
|---|---|---|---|---|
| O-1 | 观察 | phonebeam 包 vs exe | 包 0.1.2，exe 自报 0.1.0 | 核实版本串口径 |
| O-2 | 观察 | 反控落地 | Android R-3 | 桥 ok 但中文输入/滚轮/右键返回未目视；坐标映射未验证 | 投屏打通后逐项复核（含中文输入） |
| O-4 | 观察 | 浮层遮挡 | R-8 设备坞 | 隐私说明遮罩残留拦截 `device-handoff`，需 force click | 核对弹窗关闭/自动 dismiss 时机 |
| O-5 | 观察 | 投屏帧率/旋转 | R-2 Android | 平均 fps 4.8<25；rotate 方向未实测到变化 | 复核帧增量口径与设备旋转上报 |
| O-6 | 观察 | 外部共设备 | R-9/R-11 | 外部 CTS phonebeam 同时附着 Android+iOS（18099/18098） | 计数区分外部基线；禁止 kill 外部进程 |

## 未验证 / 风险清单

1. 投屏 fps（Android 4.8 / iOS 18.6）与旋转方向（R-2/R-4）未达 25 fps 标准；跨域帧内画面元素不可读。2. 反控设备侧落地与中文输入（R-3/R-5）未目视；滚轮/右键返回未覆盖。3. 真视觉模型 AI observe→tap（R-6/R-7）无凭据未执行。4. 人工接管 `human_owned` 状态条与确认卡取消链路（R-8）未到达。5. 物理拔插断连/重连（R-9）未执行。6. R-10 真机会话级硬禁区未端到端复验。7. 能力快照在线口径（本地桥 vs `connected_devices=0`）未对齐。8. 打包态 `app.asar.unpacked` 产物可执行性以打包态证据为准。

## 复现

- 开发态：前置启动 `server/ops-dbg.exe serve`（`OPS_DEV=1`、`OPS_AGENT_WORKBENCH_FEATURES=device_connector`、`OPS_DESKTOP_PLATFORM_ENABLED=1`、本地超管口令经 `OPS_SYSTEM_ADMIN_PASSWORD`/`OPS_RT_ADMIN_PASSWORD` 注入）与 Vite :5173；`cd renderer; $env:OPS_RT_ADMIN_PASSWORD='<口令>'; node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-electron.cjs`（R-3/R-8 可分别跑 `rt-r3.cjs`/`rt-r8.cjs`）。
- 打包态：`OPS_API_BASE=http://localhost:8080` 重建 `pnpm package`；启动时 `OPS_DESKTOP_ALLOW_LOCAL_API=1`、`OPS_DESKTOP_DEV_URL=http://localhost:8080`；脚本见 `packaged/rt-packaged.cjs`、`packaged/rt-soak.cjs`。
