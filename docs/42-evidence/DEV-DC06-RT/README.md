# DEV-DC06-RT 真机验收汇总（docs/45 §10.6 R-1～R-12）

执行时间：2026-12-18（Windows 11，物理 Android OnePlus 6 + 物理 iPhone USB 附着）。
口径：`docs/45` §10.6 / §10.8 —— 只用真实 Electron 桌面端 + 真实 `phonebeam@0.1.2` 运行时 + 物理设备实测；**未使用 phonebeam-mock 夹具，未以模拟模型冒充真视觉模型**；serial/UDID 已截断脱敏。
轮次：第一轮真机验收暴露 D-1/D-2/D-3 三个缺陷（证据归档 `evidence-before-fix/`）；随后按 `DEV-DC06` 修复三缺陷（`desktop/` 源码 + 单测/E2E），重建 desktop 后用同一对物理设备复测受影响项（`evidence/` 为修复后结果）；O-1～O-6 为仍未处理的观察项，未热修。

- 开发态（Vite 5173 + 本地 Go API）明细：`dev/README.md`
- 打包态（`pnpm package` 产物 `OPS Desktop.exe`，`app.asar.unpacked` 启动）明细：`packaged/README.md`
- 修复前对照：`evidence-before-fix/`（只读归档，未覆盖）；本目录 `evidence/` 为修复后复测结果。

## R 项总矩阵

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
