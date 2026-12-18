# DEV-DC06-RT 真机验收（开发态）证据与结论（修复后复测）

> 对应 `docs/45-安卓与iOS设备连接器开发文档.md` §10.6 真机验收 R-1～R-12。
> 本目录为**开发态（Vite 5173 + 本地 Go API）真机验收**；R-12 打包安装包真机不在本轮范围。
> 口径（§10.8）：未做的项写明「未验证」与风险；**不使用 phonebeam-mock 夹具，不以协议层/夹具结果冒充窗口或真机结果**；serial/UDID 一律脱敏截断，证据中不出现完整标识。

## 0. 本轮复测背景与修复对照

- 修复前（D-1/D-2/D-3 未修）证据已归档到 `evidence-before-fix/`（只读对照，未覆盖）；本目录 `evidence/` 为**修复后复测**结果。
- 三处源码修复（上级已改、已重建 `desktop/.build`，本轮未改业务源码、未提交 Git）：
  - **D-1**：`desktop/src/device-connector/loopback-origin.ts` `isDeviceConnectorLoopbackUrl` 仅放行回环主机（127.0.0.1/localhost/[::1]）带显式端口的 `/?embed=1`、`/embed.js`、`/health`、`/ws`；`desktop/src/main.ts` 两个导航钩子增加该豁免。
  - **D-2**：`desktop/src/device-connector/action-policy.ts` `unsupportedDeviceActionMessage`；`manager.sendInput` 对 iOS `rotate` 返回 `{ok:false, code:'device_action_not_supported'}` 且不调用输入发送器、记审计；`command-runner` 复用同一策略。
  - **D-3**：`desktop/src/device-connector/phonebeam-transport.ts` `normalizeDeviceState`（`device/usb→device`，`unauthorized/unpaired/offline` 保留，其余→`unknown`）。
- 复测机器：Windows 11（NT 10.0.26200.0）、Node v22.23.2、Electron 可执行 246,588,416 字节；真机 OnePlus 6（ONEPLUS_A6000，Android 10，serial 脱敏 `6d70…ef`）+ iPhone（UDID 脱敏 `0000…10-000110340E6B801E`）。
- 前置服务（未 kill/重启）：后端 API `http://127.0.0.1:8080`（`OPS_DEV=1`、`OPS_AGENT_WORKBENCH_FEATURES=device_connector`、`OPS_DESKTOP_PLATFORM_ENABLED=1`）；Vite `http://localhost:5173`（代理 `/api→8080`）；模拟模型 `http://127.0.0.1:8091`。

## 1. 本轮范围与不在范围

| 项 | 本轮处理 |
|---|---|
| R-1 发现与状态、R-2 Android 投屏、R-3 Android 反控、R-4 iOS 投屏、R-5 iOS 反控 | 真实 Electron + 真实 phonebeam 运行时 + 物理 Android/iPhone 上复测，结论见矩阵 |
| R-8 人工接管、R-9 断线恢复、R-10 硬禁区、R-11 资源回收 | 已执行可执行部分；受环境/前置阻塞的子项如实标注 |
| R-6 / R-7 AI 闭环（真机 + 真视觉模型） | **阻塞：无真实视觉模型凭据**，未用模拟模型写通过 |
| R-12 打包安装包真机（`pnpm package` 产物 `OPS Desktop.exe`） | **不在本轮**，由后续波次处理 |

约束：本轮未修改业务源码、未做 Git 提交；未覆盖 `evidence-before-fix/` 与 `packaged/`；新缺陷只记录在 `evidence/logs/r-defects.json`。

## 2. 环境与前置核查结论

| 核查项 | 实测结果 | 证据 |
|---|---|---|
| OS / Node | Microsoft Windows NT 10.0.26200.0；node v22.23.2 | `evidence/env/env-baseline.json` |
| Electron 可执行 | `desktop/node_modules/electron/dist/electron.exe` 存在，246,588,416 字节；主入口 `desktop/.build/bootstrap.js` | `evidence/env/env-baseline.json` |
| phonebeam 运行时 | 包 `desktop/node_modules/phonebeam` 0.1.2；真实 exe 2,931,200 字节；exe 自报 0.1.0（版本串不一致，见 O-1） | `evidence/env/env-baseline.json` |
| 夹具开关 | `PHONEBEAM_EXE` 为空（未注入 mock）；harness 启动删除 `PHONEBEAM_EXE/PHONE_BRIDGE_EXE/ELECTRON_RUN_AS_NODE` | `evidence/env/env-baseline.json`、`dev/rt-common.cjs`、`dev/rt-electron.cjs` |
| 物理 Android | OnePlus6，`ONEPLUS_A6000`，Android 10；adb serial 脱敏 `6d70…ef`，`state=device`，USB | `evidence/env/adb-devices.txt` |
| 物理 iPhone | Windows PnP 三项 OK；AMDS 服务 Running；UDID 脱敏 `0000…10-000110340E6B801E` | `evidence/env/pnp-apple.json` |
| 模型 Provider | 仅「本地模拟模型」（`http://127.0.0.1:8091/v1`），models `mock-writer/mock-fast/mock-embed`，`capabilities=[]`；无真实视觉模型密钥 | `evidence/env/model-providers.json` |
| 能力快照 | `available=false`、`connected_devices=0`、`model_vision_ok=false`、`vision_required=true`、`reason=device_offline`；limits：动作截止 15s、预算 60 命令/600s、租约 1800s、观察 20s | `evidence/env/capabilities.json` |

## 3. R 项验收矩阵

状态口径：**通过** = 标准项有真机/真实链路证据；**部分通过** = 部分子项有证据，其余落地/子项未验证；**阻塞** = 环境或前置阻塞，关键标准项无证据；**未验证** = 本轮未执行；**不在范围** = 后续波次。

| # | 用例（§10.6 标准） | 状态 | 实测数值 / 结果 | 证据文件（相对本目录） | 风险与备注 |
|---|---|---|---|---|---|
| R-1 | 发现与状态：设置页同时列出两机；拔线 20s 内离线；未授权/未信任状态正确 | **通过**（带保留） | 本地桥 `deviceList` 2 行在线：Android `ONEPLUS A6000`（`device`）、iOS（`device`，D-3 归一化后）；`GET /agent/devices` 200，返回 4 行（2 行 `desktop_online=true` 当期，2 行 `desktop_online=false` 旧记录），Android+iOS 均在 | `evidence/r1-discovery/r1-device-discovery.json`、`evidence/r1-discovery/settings-page.png`、`evidence/r1-discovery/workspace-page.png` | 拔线 20s 内离线、未授权/未信任状态**未验证**（物理拔线本轮未做，归 R-9）；在线口径含旧记录行，多端/远程可见性未验证 |
| R-2 | Android 投屏：工作台显示真机画面；连续滑动 ≥25 fps；旋转后方向正确 | **部分通过** | 会话经桥启动到 `live`；内嵌帧加载到 `http://127.0.0.1:56201/?embed=1`（不再 about:blank，D-1 复测通过）；Node 侧直连 `/health`：`state=streaming`，`606x1280`，`rotation=0`，`codec=avc1.640020`，12s 采样 74 帧，**平均估算 fps 4.8、末值 1**（<25）；rotate 桥下发 `ok:true`，但前后分辨率/旋转未变（606x1280，rotation 0） | `evidence/r2-android-mirror/r2-android-mirror.json`、`evidence/r2-android-mirror/android-live.png` | fps 低于 25 标准（静止/低画面变化帧增量为 0 属上游特性，未美化）；旋转方向未实测到变化；跨域帧内 `canvas/video` 与 `__phoneBeam` 不可读（跨域预期），health 字段已从 Node 侧直连取得 |
| R-3 | Android 反控：单击/拖动/滚轮/右键返回/文本/主页/返回/多任务生效；中文输入如实记录 | **部分通过** | 8 项输入桥调用均 `ok:true`：home、recents、back、volume_up、volume_down、tap、swipe、text。adb oracle：home 从设置页回到 launcher（`mCurrentFocus`/`ResumedActivity` 证实）；recents/back 停留 launcher；tap/swipe 截图 sha256 前后变化（画面状态改变）；文本未在 `uiautomator dump` 命中（无聚焦可编辑框） | `evidence/r3-android-control/r3-android-control.json`、`01-home.png`、`02-recents.png`、`03-back.png`、`04-tap.png`、`05-swipe.png` | 中文输入落地**未验证**（无聚焦可编辑框，dump 未命中）；滚轮/右键返回本轮未覆盖；坐标映射以 launcher 静态画面为准，未目视复核 |
| R-4 | iOS 投屏：工作台显示真机画面；拖动 ≥25 fps | **部分通过** | 会话 `live`；内嵌帧加载到 `127.0.0.1:64710`；health `streaming`，`1170x2532`，`rotation=0`，`codec=hvc1.1.C000…06.L0.00.B0.00.00.03`（HEVC），12s 采样 242 帧，**平均估算 fps 18.6、末值 20.6**（<25） | `evidence/r4-ios-mirror/r4-ios-mirror.json`、`evidence/r4-ios-mirror/ios-live.png` | fps 低于 25；跨域帧内 canvas/video 不可读，同 R-2 备注 |
| R-5 | iOS 反控：单击/滑动/返回/主页/多任务/文本生效；`rotate` 按钮不显示且工具报 `device_action_not_supported` | **部分通过** | 可见键：home/back/recents/power/volume_up/volume_down/text/keyboard/wake/paste/screenshot/fullscreen/keyframe；`rotate_button_visible=false`（隐藏正确）；**D-2 复测通过**：rotate 下发 `{ok:false, code:'device_action_not_supported', message:'这台手机不支持该操作（例如 iPhone 不支持程序化旋转）。'}`；home/back/swipe/text 桥返回 `ok:true`，health_after 仍 streaming | `evidence/r5-ios-control/r5-ios-control.json`、`evidence/r5-ios-control/ios-control-bar.png` | iOS 无 adb oracle，home/back/swipe/text 设备侧落地**未验证**；控制条仍含 back/recents/power/volume 等键，是否符合 iOS 形态待对照设计（观察项） |
| R-6 | AI 闭环（Android）：真机 + 真视觉模型 observe→tap→真机页面变化→后截图确认；逐张卡片 | **阻塞** | 无真实视觉模型凭据：Provider 仅模拟模型，`capabilities=[]`，`model_vision_ok=false`；未构造 observe/tap 闭环 | `evidence/env/model-providers.json`、`evidence/env/capabilities.json` | 禁止用模拟模型/夹具结果写通过；需先配置可用视觉模型并完成模型能力登记 |
| R-7 | AI 闭环（iOS）：至少 observe→tap 一次成功 | **阻塞** | 同 R-6，无真实视觉模型凭据；未执行 observe→tap | `evidence/env/model-providers.json`、`evidence/env/capabilities.json` | 同上；真机 iOS 视觉链路未验证 |
| R-8 | 人工接管：AI 等待确认时点人工接管 → 卡片取消、状态条 `human_owned`、输入权归人 | **部分通过** | 对话选择器两行 enabled（D-3 复测通过）；提交后租约进入 **active**（`device_ack_pending=false`，scope=act）；人工接管按钮经 **force click**（隐私说明遮罩拦截，见 O-4）下发，租约 `active→revoking→revoked`（DB 终态 `revoked`，generation 2，`device_ack_pending=false`）；状态条相位前后均 `no_vision`，**未到达 `human_owned`** | `evidence/r8-handoff/r8-handoff.json`、`evidence/r8-handoff/r8-handoff-after.png` | 无真实视觉模型、无实时设备会话，派生相位停在 `no_vision`；「等待确认卡时点」在无真模型下不可复现。本轮只验证「已激活租约上的人工接管可撤销」，未验证确认卡取消/状态条 human_owned 全链路 |
| R-9 | 断线恢复：投屏中拔线 → 设备坞「连接已断开」→ 重插 → 重新连接成功；无幽灵进程 | **部分通过**（仅进程回收层面） | 物理拔插本轮未执行（待人工配合）；会话经桥停止后、应用退出后本 harness 派生 phonebeam 计数为 0；外部 CTS 项目 phonebeam（端口 18099/18098）非本 harness 产物，不计入幽灵进程，禁止 kill | `evidence/r9-reconnect/r9-reconnect.json`、`evidence/r11-recycle/r11-process-residual.json`、`evidence/r11-recycle/r11-after-app-exit.json` | 拔线断连提示、重插重连成功**未验证**；停止后 health 不可达缺独立采样；存在幽灵/重连误判风险 |
| R-10 | 硬禁区：敏感文本被拒；power 多次被拒；卡片无批量入口 | **通过**（带保留） | Go `TestDeviceHardForbidden` **PASS**：敏感文本→403 `device_hard_forbidden`、power 重复→403、iOS rotate→422 `device_action_not_supported`、未知动作→422 `device_invalid_args`；设备工作台 UI 扫描 37 个按钮/链接，「全部/批量/一键」命中 0 | `evidence/r10-redline/server-hard-forbidden.txt`、`evidence/r10-redline/r10-ui-audit.json` | 保留：服务端硬禁区为纯函数单测通过；**真机会话级拒绝**未端到端复验；UI 批量入口扫描范围为设备工作台页，其他页面未扩扫 |
| R-11 | 资源回收：关闭所有界面 10 分钟后 `phonebeam.exe` 为 0；退出应用后为 0 | **部分通过** | 会话关闭前 3（含外部 CTS 1）；会话关闭后 2；应用退出后本 harness 派生计数 0（仅剩外部 CTS 两个 phonebeam） | `evidence/r11-recycle/r11-process-residual.json`、`evidence/r11-recycle/r11-after-app-exit.json` | 「10 分钟空闲浸泡」开发态未做；长空闲残留以打包态浸泡为准：`packaged/evidence/r12/r11-10min-soak.json`（t10=0、退出后 0） |
| R-12 | 打包安装包真机：`pnpm package` 产物在真机上完成发现→投屏→控制→AI observe+tap→人工接管，从 `app.asar.unpacked` 启动成功 | **不在范围** | 本轮未构建/安装打包产物；开发态结论不代表打包态 | — | 后续波次单独留证；需验证 `app.asar.unpacked` 内 phonebeam 产物可执行 |

## 4. 缺陷与观察（仅记录，未热修）

完整 JSON：`evidence/logs/r-defects.json`。D-1/D-2/D-3 复测状态见该文件 `status` 字段（均已修复后复测通过）。

| 编号 | 级别 | 类型 | 归属 / 位置 | 现象 | 建议 |
|---|---|---|---|---|---|
| O-1 | 观察 | 版本串不一致 | phonebeam 包 vs exe | 包 0.1.2，exe 自报 0.1.0；桥运行时状态报 0.1.2（包元数据） | 核实打包/产物版本口径 |
| O-2 | 观察 | 反控落地 | Android R-3 | 8 项输入桥 `ok:true`；home 焦点 oracle 证实，tap/swipe 哈希变化；中文输入与滚轮/右键返回未验证 | 投屏打通后按 R-3 逐项目视复核（含中文输入） |
| O-3 | 观察 | 测试层级 | R-10 | 服务端硬禁区为纯函数单测；真机会话级拒绝未端到端复验 | 投屏链路打通后补会话级硬禁区实测 |
| O-4 | 观察 | 浮层遮挡 | R-8 设备坞 | 「智能体隐私说明」弹窗遮罩在对话页残留，遮挡设备坞，`device-handoff` 普通点击被遮罩拦截；harness 经 force click 绕过 | 核对弹窗关闭/自动 dismiss 时机，避免遮罩阻断坞内操作 |
| O-5 | 观察 | 投屏帧率/旋转 | R-2 Android | 平均估算 fps 4.8（<25）；rotate 前后分辨率/旋转未变，方向未实测到变化 | 复核静止帧增量口径与设备旋转锁定/上报 |
| O-6 | 观察 | 外部共设备 | R-9/R-11 | 外部 CTS 项目 phonebeam 同时附着本机 Android+iOS（端口 18099/18098）；非本 harness 产物 | 验收计数区分外部基线；禁止 kill 外部进程 |

## 5. 未验证 / 风险清单

1. **投屏帧率与方向（R-2/R-4）**：帧已加载、health 可采，但实测 fps（Android 4.8 / iOS 18.6）低于 25；Android rotate 方向未实测到变化；跨域帧内画面元素不可读。
2. **反控落地（R-3/R-5）**：输入证实到桥下发链路；中文输入、滚轮/右键返回、iOS 其余动作设备侧效果未目视确认；指针坐标映射未验证。
3. **AI 闭环（R-6/R-7）**：无真实视觉模型凭据，observe→tap 全程未复现；模拟模型结果未计入通过。
4. **人工接管全链路（R-8）**：active 租约可建、人工接管可撤销；但状态条 `human_owned` 未到达，确认卡取消链路在无真模型下不可复现。
5. **断连恢复（R-9）**：物理拔线/重插未执行，断连提示与重连成功未验证。
6. **R-10 真机会话级**：硬禁区纯函数单测通过，未端到端复验；UI 批量入口扫描范围为设备工作台页。
7. **服务端在线口径**：能力快照 `connected_devices=0 / device_state=unknown` 与 R-1 本地桥在线存在口径差；多端/远程协作下设备可见性未验证。
8. **打包态（R-12）**：开发态结论不代表打包安装包；`app.asar.unpacked` 产物可执行性未验证。

## 6. 可复现 harness 脚本

| 脚本 | 作用 | 运行方式（仓库根） |
|---|---|---|
| `dev/rt-common.cjs` | 路径解析、标识脱敏、证据落盘、phonebeam 进程枚举、Playwright 解析（公共辅助） | 被其他脚本引用，不单独运行 |
| `dev/rt-env-check.ps1` | 只读环境前置核查：基线/adb/PnP/模型 provider/能力快照，落 `evidence/env/` | `$env:OPS_RT_ADMIN_PASSWORD='<本地超管口令>'; pwsh -File docs\42-evidence\DEV-DC06-RT\dev\rt-env-check.ps1` |
| `dev/rt-electron.cjs` | 真实 Electron + 真机主 harness：登录、开连接器、R-1/R-2/R-3/R-4/R-5/R-8/R-10/R-11 采集与截图 | `$env:OPS_RT_ADMIN_PASSWORD='<口令>'; cd renderer; node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-electron.cjs` |
| `dev/rt-r3.cjs` | R-3 Android 反控复测：adb 焦点/截图哈希/uiautomator oracle（独立脚本） | 同 `rt-electron.cjs` 入口，`node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r3.cjs` |
| `dev/rt-r8.cjs` | R-8 人工接管复测：选择器授权→active 租约→人工接管撤销（独立脚本） | 同入口，`node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r8.cjs` |
| `dev/probe-health.cjs` | 临时辅助：health 形状探针（字段/枚举核对） | 同入口，按需运行 |
| `dev/diag-embed.cjs`、`dev/diag-r8.cjs` | 临时诊断：帧/遮罩转储（定位 R-2/R-4、R-8 浮层问题） | 同入口，按需运行 |

前置：后端 API、Vite、模拟模型已按第 2 节运行；口令仅从环境变量 `OPS_RT_ADMIN_PASSWORD` 读取，不写入证据；harness 不设置 `PHONEBEAM_EXE` 指向任何夹具。

## 7. 证据文件清单

```
evidence/
├── env/
│   ├── env-baseline.json            # OS/Node/Electron/phonebeam 基线与字节数、AMDS、夹具开关
│   ├── adb-devices.txt              # adb devices -l（脱敏）
│   ├── pnp-apple.json                # iPhone PnP 三项 OK（脱敏）
│   ├── model-providers.json         # 仅模拟模型、capabilities=[]
│   └── capabilities.json            # 能力快照（model_vision_ok=false，limits）
├── r1-discovery/
│   ├── r1-device-discovery.json      # 设置页/工作区设备列表、服务端设备、verdict
│   ├── settings-page.png
│   └── workspace-page.png
├── r2-android-mirror/
│   ├── r2-android-mirror.json       # 帧加载、health streaming、fps/尺寸/编码/旋转采样、rotate 复测
│   └── android-live.png
├── r3-android-control/
│   ├── r3-android-control.json       # 8 项输入 + adb 焦点/哈希 oracle
│   └── 01-home.png / 02-recents.png / 03-back.png / 04-tap.png / 05-swipe.png
├── r4-ios-mirror/
│   ├── r4-ios-mirror.json           # 帧加载、health streaming、fps/尺寸/编码
│   └── ios-live.png
├── r5-ios-control/
│   ├── r5-ios-control.json          # 可见键、rotate 隐藏、rotate 拒绝（D-2）、其余下发结果
│   └── ios-control-bar.png
├── r8-handoff/
│   ├── r8-handoff.json               # 选择器行/active 租约/人工接管/租约终态/遮罩转储
│   ├── r8-handoff-after.png
│   └── r8-handoff-error.txt         # 中间运行临时记录（指向本 JSON 与归档对照）
├── r9-reconnect/
│   └── r9-reconnect.json            # 拔插待人工配合；进程回收口径
├── r10-redline/
│   ├── r10-ui-audit.json             # 37 按钮，批量/全部/一键命中 0
│   └── server-hard-forbidden.txt     # Go TestDeviceHardForbidden PASS 输出
├── r11-recycle/
│   ├── r11-process-residual.json     # 关闭前/后计数 + 外部 CTS 基线
│   └── r11-after-app-exit.json       # 退出后本 harness 派生计数 0
└── logs/
    ├── rt-report-final.json          # harness 各阶段汇总（修复后）
    ├── rt-report-{boot,r1,r2,r3,r4,r5,r8,r10,r11}.json
    ├── rt-electron-run.log / rt-r3.log / rt-r8.log
    ├── diag-embed.log / diag-embed.png / diag-r8.log / diag-r8-picker.png
    └── r-defects.json                # 缺陷与观察汇总（D-1～D-3 已修复复测；O-1～O-6）
```

## 8. 复核说明

- 本目录结论以落盘证据为准；harness 可重复执行复现。
- `evidence-before-fix/` 为修复前对照（只读，未覆盖）；`packaged/` 为打包态浸泡证据（只读，未覆盖）。
- 发现的源码缺陷未在本轮热修；如需变更，按项目流程先确认影响范围并在 `docs/90-决策与变更记录.md` 登记。
