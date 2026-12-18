# DEV-DC06-RT · 打包安装包真机验收（docs/45 §10.6 R-12）

> 本目录是 **打包产物** 上的真机验收证据（非开发态 `pnpm start`）。开发态 `pnpm start` 结论见上级 `dev/`，本目录在打包二进制上复核，不重复开发态已完成项。
>
> 验收基线：`docs/45-安卓与iOS设备连接器开发文档.md` §10.6 R-12；进程残留口径见同节 R-11；脱敏与证据口径见 §10.8。

## 1. 基线、环境与口径

| 项 | 内容 |
| --- | --- |
| 验收对象 | `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe`（electron-forge package 产物，`app.isPackaged=true`） |
| 构建期环境 | `OPS_API_BASE=http://localhost:8080`（renderer `vite.config.ts` 注入；产物包内 apiBase 指向本地 API） |
| 启动期环境 | `OPS_DESKTOP_ALLOW_LOCAL_API=1`、`OPS_DESKTOP_DEV_URL=http://localhost:8080`；未设置 `PHONEBEAM_EXE`/`PHONE_BRIDGE_EXE` 夹具 |
| 后端 | `ops-rt.exe`（PID 4556）监听 `http://localhost:8080`，`OPS_DEV=1`，特性位 `device_connector`，`OPS_DESKTOP_PLATFORM_ENABLED=1`；模拟模型 `http://127.0.0.1:8091/v1` |
| 真机 | Android OnePlus 6（ONEPLUS_A6000，adb serial `6d70…ef`）；iPhone（UDID `0000…801E`，Apple Mobile Device 服务运行中） |
| phonebeam | 包版本 0.1.2；解包目录 exe 自报 `phonebeam 0.1.0`（版本串差异见观察项 O-1） |
| 业务来源 | 本机桥 `deviceList` 可见两台；服务端 `/agent/devices` 返回 `devices: []`（见 D-3） |

**执行口径**

- 不注入任何 phonebeam/桥路径夹具；不用模拟模型（mock-writer/mock-fast/mock-embed）冒充真机或真视觉闭环证据。
- 未修改业务源码、未做 git 提交；发现的源码/打包缺陷只记录在本报告与 JSON，未热修。
- 截图与 JSON 中 serial/UDID/deviceKey/会话 ID 一律截断；截图内可见的完整 iOS UDID 文本区域已按背景色覆盖（脚本 `redact-udid.ps1`），未保留未脱敏原图。
- 证据中后端模型清单、设备能力、选择器行状态、进程计数均为打包态实测快照；失败/阻塞项如实标注，不以 mock 或夹具结果顶替。

## 2. 打包产物与 exe 启动来源（R-12 前置：确认从 `app.asar.unpacked` 启动）

产物快照见 `evidence/env/packaged-product.json`：

| 对象 | 路径（解包相对路径） | 字节数 | SHA-256 |
| --- | --- | --- | --- |
| 打包主程序 | `OPS Desktop.exe` | 246,588,416 | `8ff1982e…964a7af8` |
| 解包 phonebeam | `resources/app.asar.unpacked/node_modules/phonebeam/npm/bin/phonebeam.exe` | 2,931,200 | `544f6edb…a5d2`（自报 0.1.0） |

会话启动后枚举运行中 `phonebeam.exe` 进程（`evidence/r12/packaged-phonebeam-spawn.json`）：

| 平台 | 标识（脱敏） | `exe_in_unpacked` |
| --- | --- | --- |
| android | `6d70…ef` | true |
| ios | `0000…801E` | true |

两个子进程的 `ExecutablePath` 均指向 `resources/app.asar.unpacked/...`，而非开发态 `desktop/node_modules/...`。

**结论：R-12「确认从 `app.asar.unpacked` 启动 exe 成功」通过。** 打包态主程序可启动、解包运行时可被拉起，会话进入 `live`。

## 3. R-12 逐项实测结论

> 判定口径：`通过`＝打包态实测达到标准；`阻塞`＝受既有缺陷/前置缺失阻断，证据如实记录；`部分`＝链路可达但落地效果或契约未闭环。

| R-12 子项 | 实测结论 | 判定 | 证据 |
| --- | --- | --- | --- |
| 发现两机（Android + iOS） | 本地桥 `deviceList` 列出两台：Android `ONEPLUS A6000`（state `device`，usb）、iPhone（state `usb`）；设置页与工作台页均渲染出两行。服务端 `GET /api/v1/agent/devices` 返回 `devices: []`（本地手机未同步服务端，D-3）。 | **部分**（本地发现通过；服务端同步未通过） | `r12/r1-device-discovery.json`、`r12/settings-page.png`、`r12/workspace-page.png` |
| 工作台投屏 · Android | 会话 `live`，已分配 `embedUrl`/`wsUrl`/`healthUrl`（`http://127.0.0.1:<临时端口>/?embed=1`）；内嵌 iframe 停留 `about:blank`，`frame_found=false`，采样 fps=0，health 帧不可达；网络层对会话源请求数为 0。 | **阻塞**（D-1，打包态复现） | `r12/r2-android-mirror.json`、`r12/android-live.png`、`logs/diag-packaged.json` |
| 工作台投屏 · iOS | 同上：会话 `live`，iframe `about:blank`，`frame_found=false`，fps=0，health 不可达。 | **阻塞**（D-1，打包态复现） | `r12/r4-ios-mirror.json`、`r12/ios-live.png` |
| 控制条操作 · Android | 8 项桥下发均 `ok:true`：home / recents / back / volume_up / volume_down / tap_canvas / swipe_canvas / text；`adb dumpsys` 焦点全程停留在 `net.oneplus.launcher`，设备侧落地画面未目视确认，画布坐标映射未验证。 | **部分**（桥链路可达；真机落地未证实，O-2） | `r12/r3-android-control.json`、`r12/01-home.png`…`r12/05-swipe.png` |
| 控制条操作 · iOS | 控制条可见键位符合 iOS 契约；`rotate` 按钮已隐藏（正确）；但桥下发 `rotate` 仍返回 `{ok:true}`，未拒绝为 `device_action_not_supported`（D-2，打包态复现）。 | **部分**（键位隐藏正确；契约拒绝未通过） | `r12/r5-ios-control.json`、`r12/ios-control-bar.png` |
| AI observe + tap 一张卡 | 能力快照 `model_vision_ok=false`、`connected_devices=0`、`ai_consent=false`；provider 仅本地模拟模型（mock-writer/mock-fast/mock-embed）。**未执行 observe/tap**，未用模拟模型冒充真视觉闭环。 | **阻塞**（无真实视觉模型凭据） | `r12/r6-r7-ai-vision.json`、`env/capabilities.json`、`env/model-providers.json` |
| 人工接管 | 选择器仅列出 Android 行且 `disabled`（文案「尚未同步到服务端」）；iPhone 未出现在选择器；无 active 接管租约；接管按钮不可用。无真实视觉模型，未复现「等待确认卡」时点，按选择器/租约/按钮状态记录可达性。 | **阻塞**（D-3 + R-6/R-7 前置缺失） | `r12/r8-handoff.json`、`r12/handoff.png` |

### 3.1 缺陷打包态复核（与开发态对照，仅记录未热修）

| 编号 | 级别 | 打包态复核结果 | 证据 |
| --- | --- | --- | --- |
| D-1 | high | 打包态复现：`will-frame-navigate` 帧导航守卫未豁免本机回环 phonebeam 会话源，内嵌 iframe 被阻止导航至 `http://127.0.0.1:<port>/?embed=1`，帧停 `about:blank`、零网络请求、`window.__phoneBeam` 读不到；Android/iOS 投屏帧均不可见。阻断 R-2/R-4 投屏与后续帧内操作。 | `logs/diag-packaged.json`、`r2-android-mirror.json`、`r4-ios-mirror.json` |
| D-2 | medium | 打包态复现：iOS 不支持的 `rotate` 动作经桌面桥下发返回 `ok:true`，未按契约拒绝 `device_action_not_supported`；服务端纯函数单测口径正确，桌面桥/传输链路未见同型拦截。 | `r5-ios-control.json` |
| D-3 | medium | 打包态复现：服务端 `agent_device` 无记录，`/agent/devices=[]`；本地手机仅本机桥可见，接管选择器本地行置灰「尚未同步到服务端」，无法建立观察/接管租约。 | `r1-device-discovery.json`、`r8-handoff.json` |

## 4. R-11 打包态 10 分钟空闲浸泡

在打包产物上启动 Android + iOS 会话（`phonebeam.exe` 计数=2），关闭业务界面后按 0 / 5 / 10 分钟采样（`evidence/r12/r11-10min-soak.json`）：

| 采样时点 | phonebeam.exe 计数 | PID |
| --- | --- | --- |
| 关闭界面后 t=0 | 2 | 6308, 16856 |
| t=5 分钟 | 2 | 6308, 16856 |
| t=10 分钟 | 0 | — |
| 退出应用后 | 0 | — |

**结论：满足 R-11「关闭所有界面 10 分钟后 `phonebeam.exe` 进程数为 0」。**

观察项：界面关闭后 0/5 分钟会话未随窗口立即释放，5→10 分钟之间回落至 0；浸泡期间应用主进程保持存活。该约 5 分钟残留窗口记为观察项 O-4，未热修。另附打包态立即计数：`r12/r11-process-residual.json`（关闭会话后计数 0）、`r12/r11-after-app-exit.json`（退出后计数 0）。

## 5. 观察项

| 编号 | 说明 | 证据 |
| --- | --- | --- |
| O-1 | phonebeam 包版本 0.1.2，解包 exe 自报 0.1.0；桥运行时状态报包元数据 0.1.2，版本串口径待核实。 | `env/packaged-product.json`、`r1-device-discovery.json` |
| O-2 | Android 控制桥调用均 `ok:true`，但 adb 焦点全程停启动器，设备侧落地效果未目视确认；画布为黑色占位区，指针坐标映射未验证。 | `r3-android-control.json` |
| O-3 | 服务端硬禁区（敏感文本/电源键重复/iOS 不支持键/未知动作）由 Go 纯函数单测覆盖；本轮受 D-1 阻塞，未在真机端到端复验会话级拒绝。 | 开发态 `evidence/r10-redline/`；打包态未重复 |
| O-4 | 打包态界面关闭后 phonebeam 残留约 5 分钟方回收；主进程存活期间会话释放节奏与窗口关闭未完全对齐。 | `r11-10min-soak.json` |

## 6. 阻塞项与未做项（如实披露）

1. **真视觉闭环（R-6/R-7）不可验**：无真实视觉模型凭据，`model_vision_ok=false`，provider 仅模拟模型；未触发 observe/tap，未以 mock 冒充。
2. **投屏帧不可见（R-2/R-4）**：受 D-1 阻断，帧率/分辨率/方向/解码帧与帧内点击滑动均未实测。
3. **人工接管租约不可达（R-8）**：受 D-3 阻断，本地行置灰、无服务端 deviceId，无法建立观察/接管租约。
4. **真机落地效果未证实**：控制桥下发链路可达，但设备侧焦点/画面未确认（O-2）；未验证画布坐标映射。
5. **R-9 拔插重连**：打包态未复测 USB 拔出/重连发现链路。
6. **未执行任何真实平台写入**：无发布、无外部账号操作；AI 卡片仅在本地能力快照层面记录。
7. 打包态未重跑开发态已完成的服务端单测/HC 红线；本轮改动范围限于打包产物构建与真机实测，业务源码零 diff。

## 7. 证据清单

```
packaged/
├── README.md
├── rt-common-packaged.cjs          # harness 公共辅助（路径/脱敏/落盘/进程枚举）
├── rt-packaged.cjs                 # R-12 打包态真机实测脚本
├── rt-soak.cjs                     # R-11 打包态 10 分钟浸泡脚本
├── redact-udid.ps1                 # 截图 UDID 覆盖脱敏
├── capture-spawn.ps1               # 解包 exe 启动来源采集（脱敏）
└── evidence/
    ├── env/
    │   ├── packaged-product.json  # 产物 exe / 解包 phonebeam 字节数、SHA-256、自报版本
    │   ├── adb-devices.txt         # adb devices -l（脱敏）
    │   ├── pnp-apple.json          # Apple PnP 设备（脱敏）
    │   ├── capabilities.json       # 设备/AI 能力快照（model_vision_ok=false）
    │   └── model-providers.json    # 模型 provider（仅模拟模型）
    ├── logs/
    │   ├── build-renderer.log      # renderer 桌面构建（OPS_API_BASE 注入）
    │   ├── build-main.log          # Electron 主进程编译
    │   ├── forge-package.log        # electron-forge package x64/win32
    │   ├── diag-packaged.json      # 控制台/失败请求/内嵌帧 URL 诊断
    │   ├── rt-report-*.json        # 各阶段 harness 报告快照
    │   └── rt-soak-run.log
    └── r12/
        ├── r1-device-discovery.json
        ├── r2-android-mirror.json / r4-ios-mirror.json
        ├── r3-android-control.json / r5-ios-control.json
        ├── r6-r7-ai-vision.json
        ├── r8-handoff.json
        ├── packaged-phonebeam-spawn.json
        ├── r11-process-residual.json / r11-after-app-exit.json
        ├── r11-10min-soak.json
        ├── settings-page.png / workspace-page.png
        ├── android-live.png / ios-live.png / ios-control-bar.png
        ├── 01-home.png … 05-swipe.png
        └── handoff.png
```

## 8. 合规与脱敏说明

- 文本/JSON 中完整 UDID、adb serial、deviceKey、会话 ID 已截断；截图内完整 iOS UDID 文本区域按背景色覆盖，未保留未脱敏原图。
- 证据进程 PID 为本机临时标识，仅用于对账；不包含真实密钥、访问令牌或生产敏感配置。
- 本轮未修改 `shared/`、`server/`、`renderer/`、`desktop/src/`、`deploy/` 业务源码；未删除任何已登记的闭环成果；未执行 git 提交。
