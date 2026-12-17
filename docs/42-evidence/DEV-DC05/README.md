# DEV-DC05-Q1 证据目录（E2E 4 条 spec + 视觉验收截图 + 边界守卫自检）

工单：DEV-DC05-Q1（docs/45 §10.5、§8.9、§10.7、§10.8、§8.3、§8.4；docs/45-1 任务拆解「DEV-DC05-Q1」小节）。
执行人：Agent 子任务；环境：Windows + PowerShell 7.6.4，Node v22.23.2，Playwright 1.64.0，Electron v44.9.1，Go 1.24.5。

> **夹具声明（重要）**：本目录所有 E2E 均经 `PHONEBEAM_EXE` 指向 `desktop/test/fixtures/phonebeam-mock/` 本地夹具模拟 phonebeam，**夹具不是真机**。下列通过/失败只证明本机界面机制与链路；真机发现、授权、投屏、反控手势验收归 §10.6 R-1～R-12（DEV-DC06-F1），不得以夹具结果替代。本轮无 iPhone/Android 真机参与。

## 1. 交付文件清单（均在本工单独占写集内）

| 文件 | 职责 |
| --- | --- |
| `renderer/e2e/device-settings.spec.ts` | §10.5.1 设置 → 手机设备面板：off 态提示/开关禁用/无设备行；on 态自检行/许可链接/设备列表/投屏入口；空态指引；多视口截图 |
| `renderer/e2e/device-workspace.spec.ts` | §10.5.2 设备工作台 `/agent/devices`：在线列表 + iframe 兜底 + 控制条按键到夹具 + 会话信息；空态；embed.js 404 失败态与重连入口 |
| `renderer/e2e/device-ai-loop.spec.ts` | §10.5.3 对话内设备坞 / DevicePicker / 确认卡：选择器取消/同意/授权/ack 观察态；确认卡单张取消/确认（请求体不含 `grant_id`）/人工接管；切换设备确认条 |
| `renderer/e2e/device-redline.spec.ts` | §10.8 红线：无「全部确认/全部执行/批量」入口；flag 关如实提示；观察者只读（能力快照不可用、写命令拒绝、无坞入口） |
| `renderer/e2e/fixtures/device/device-launch.ts` | 共享启动辅助：真实 Electron 启动、登录、页面内 fetch 调 API、截图/视口辅助；不含业务源码 |
| `renderer/e2e/fixtures/device/playwright-device-q1.config.ts` | **临时验证配置**：仅为本机实跑 4 条 spec 而建（testMatch 四条、webServer 复用本机 Go/vite、env 追加 `device_connector`）。主配置登记属 B1 阻塞项，是否提升为正式配置由主窗口裁定 |

未改动任何业务源码；未执行 git add/commit/push/reset/branch。Q0 既有 `phonebeam-fixture.ts`、夹具本体未改。

## 2. 实跑命令与结果

| 命令（工作目录） | 结果 |
| --- | --- |
| `node --test tests/e2e-boundary.test.mjs`（`renderer/`） | **7/7 通过，0 失败**（基线与改后各跑一次，均 7 pass） |
| `pnpm test:unit`（`renderer/`） | **398/398 通过，0 失败**（既有前端单测基线，无回归） |
| `pnpm typecheck`（`renderer/`，`tsc -b --noEmit`） | **退出码 0，无类型错误** |
| `npx playwright test --config=e2e/fixtures/device/playwright-device-q1.config.ts`（`renderer/`，真实 Electron + 本机 ops-e2e :8287 + vite :5287，夹具注入） | **12 用例：2 通过，10 失败**（耗时约 4.7 分钟；失败明细见 §3） |
| `npx playwright test --list`（`renderer/` 主配置） | Total: **448 tests in 190 files**，不含本工单 4 条 spec（见 B1） |
| `cd desktop; pnpm test:e2e:renderer` | **未执行全量**：该脚本等价于主配置 `playwright test`，新 spec 未登记 testMatch（B1）；448 条历史既有用例不在本工单改动范围，未假通过其结果 |

后端 Go 测试未运行：本工单未改 `server/`；既有 HC-01～HC-31 未被触碰。

## 3. 用例结果矩阵（按 §10.5 四个面）

| §10.5 面 | 用例 | 结果 | 失败归因 |
| --- | --- | --- | --- |
| 10.5.1 设置页 | off 态：如实提示、开关禁用、无设备行 | 失败 | B1：临时配置 env 已带 `device_connector`，env 非空时 DB 覆盖被忽略（`server/internal/app/runtime_gates.go:147-149`），本机无法复现 off 文案 |
| 10.5.1 设置页 | on 态：自检行 / 许可链接 / 设备列表与投屏入口 | 失败 | 自检三行、许可/源码/许可证入口、画质区均已渲染（证据见失败上下文树）；**设备行未出现**，归 B2 列表发现为空 |
| 10.5.1 设置页 | 空态：无设备时展示指引文案 | **通过** | —（截图 `device-settings-empty-1440-light.png`；截取时自检行仍在「正在检测…」） |
| 10.5.2 工作台 | 在线列表 + iframe 兜底 + 控制条按键到夹具 + 会话信息 | 失败 | B2：设备行未出现，后续舞台/会话信息/控制条/夹具 health 断言无法到达 |
| 10.5.2 工作台 | 空态：「还没有连接手机」指引 | 失败 | B3：`reason=device_offline` 被渲染层并入 off 标题，未走空态分支 |
| 10.5.2 工作台 | embed.js 404：组件加载失败文案与重连入口 | 失败 | B2/B3：无设备会话，失败态未触发 |
| 10.5.3 设备坞/选择器/确认卡 | 选择器取消；同意 + 选设备授权；ack 后观察态 | 失败 | B2/B3：设备坞/选择器弹窗未出现 |
| 10.5.3 设备坞/选择器/确认卡 | 确认卡单张取消/确认；请求体无 `grant_id`；人工接管 | 失败 | B2/B3：消息框填写超时，设备坞入口未暴露 |
| 10.5.3 设备坞/选择器/确认卡 | 切换设备确认条；取消不切换 | 失败 | B2/B3：依赖坞内下拉，链路未打通 |
| 10.8 红线 | 设置页/工作台/对话坞无批量或全部执行入口 | 失败 | B2：`agent-device-toggle` 点击超时（坞入口未暴露）；页面级批量文案扫描在导航段已中断 |
| 10.8 红线 | off 态如实提示，不渲染设备行/投屏入口 | 失败 | B1：同设置页 off 态，环境无法复现 |
| 10.8 红线 | 观察者只读：能力快照不可用、写命令拒绝、无坞入口 | **通过** | 观察者账号经邀请码注册；能力快照 `available=false`；写命令被拒绝（403 口径）；UI 无设备坞入口 |

## 4. 截图清单（`.playwright-results/desktop-renderer/device/`，夹具画面，非真机）

| 文件 | 视口/主题 | 说明 |
| --- | --- | --- |
| `device-settings-empty-1440-light.png` | 1440×1000 light | 设置页空态：环境自检三行、许可链接、画质区；自检尚未完成（「正在检测…」） |
| `device-redline-viewer-1440-light.png` | 1440×1000 light | 观察者视角无设备坞入口；骨架屏阶段截取，证据偏弱 |

**未采集（未伪造）**：1440 dark、1024、960 视口截图；工作台列表/会话信息、设备坞、选择器、确认卡、404 失败态截图。上述面在本机链路被 B1/B2/B3 阻塞，未到达可截图状态。

## 5. 阻塞项（按归属，未越权修改业务源码）

### B1 主配置登记与特性环境（归属主窗口 / 配置收口，Q1 写集外）

- `renderer/playwright.config.ts:165` `apiFeatures` 未含 `device_connector`；`desktop-windows-electron` 项目 `testMatch` 未登记 4 条 `device-*.spec.ts`。实测 `playwright test --list` 仅 448 tests / 190 files。
- 需要：把 4 条 spec 加入对应 project 的 `testMatch`；在 webServer env 特性列表追加 `device_connector`；off 态用例另需一份不含该特性的 runner 环境（env 非空时 DB 超管覆盖被忽略，无法在运行中关回）。

### B2 夹具列表发现链路在 Electron 主进程启动失败（疑似 D1/R0 集成缺陷，待裁定）

- 实测复现：Node v22.23.2 裸 `spawn(<phonebeam-mock.cmd>, ['list','--json'])` 返回 `EINVAL`（status `null`，stdout/stderr 为空）；绝对路径同样 EINVAL。
- `desktop/node_modules/phonebeam/npm/index.js` 的 `listPhoneDevices` / `startPhoneBeam` 直接 `spawn(exe, args)`，未带 `shell`；`desktop/src/device-connector/phonebeam-transport.ts` 透传 `exe`。`PHONEBEAM_EXE` 指向 Q0 `.cmd` 垫片时列表发现失败 → 主进程设备列表为空。
- 阻塞：需要 D1/R0 裁定修复方向——transport 适配器对 `.cmd`/`.bat` 以 `{ shell: true }` 包裹 spawn，或 Q0 提供可被裸 spawn 的启动器（PE / Node 入口），使夹具 `list --json` 在 Electron 主进程可跑通。

### B3 工作台把离线/策略拒绝误判为「特性未启用」（疑似 R2/R4 渲染缺陷）

- `renderer/pages/agent/Devices.tsx:216`：`const flagOff = !caps.loading && !caps.available`，把 `reason=device_offline` / `policy_denied` / `model_no_vision` 与 feature-off 混为一类。
- 实测 admin 调用 `GET /agent/device/capabilities`：`available=false`、`reason=device_offline`、`connected_devices=0`、`runtime_state=unknown`（feature 闸门已通过，非 409）；工作台却渲染 §8.6 的 off 标题「设备连接器尚未启用（服务端未打开 device_connector）。」，而非 §8.3.B 空态「还没有连接手机」。
- 阻塞：需要 R2/R4 按 `caps.reason` 区分——仅 `reason=agent_feature_unavailable`（服务端 flag 关）显示 off 标题；`device_offline` 等走空态/对应错误文案。`DeviceDock.tsx` 同口径待核。

## 6. 未验证项与风险

- 真机 R-1～R-12（Android/iOS 发现、授权信任、投屏帧、反控手势、延迟、打包产物）：归 DEV-DC06-F1，本工单未覆盖，证据不得以夹具截图充抵。
- 确认卡请求体契约（仅 `run_id/request_id/card_id/approval_hash`，不含 `grant_id`）、选择器授权 → ack → observing 流转、observe 截图、`device_tap` 确认卡 → 已执行 → 人工接管 `human_owned`、切换设备二次确认条、embed.js 404 失败文案、控制条按键到达夹具 `/ws` 日志：本机未打通，待 B1/B2/B3 解除后回归。
- Web/桌面专属差异：已核对 `Devices.tsx:275` 非桌面空态分支；本轮 E2E 只跑桌面一套，未在 Web 浏览器形态实跑（符合仓库「E2E 只有桌面一套」约束）。
- 硬禁区中文拒绝提示失败卡呈现：由 `renderer` 单测 `device-action-card.test.mjs` 覆盖，E2E 待真实授权流打通后补验。
- 既有历史用例：本轮未跑全量 448 条；若回归时出现历史失败，需与本工单改动区分登记。
