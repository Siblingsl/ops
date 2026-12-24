# 45 · 安卓与 iOS 设备连接器环境开发文档（Android / iOS Device Connector）

> 日期：2026-12-24｜版本：v1.14（**D-01 / D-02 已按 owner 2026-12-17 指示锁定：在项目内用 pnpm 安装 `phonebeam` 精确版本，使用其内嵌式能力；2026-12-24 owner 指示升级至 `phonebeam@0.1.17`（原 0.1.2 冻结口径保留在历史证据中），已验证 Android 真机会话、`/embed.js` 与单控制端租约协议**；其余 D-03～D-10 待拍板；并行工单拆解见 `docs/45-1-安卓与iOS设备连接器并行开发任务拆解.md`）
> 对应需求：`需求.txt` 第 2 条「添加安卓与 ios 连接器环境实现自动操作（就是在项目内显示出真实设备的画面，然后 ai 可以自动化操作）」
> 对应规划：`docs/design/未实现功能实施规划-2026-12-15.md` §6 E-13；`docs/design/未实现功能盘点-2026-12-15.md` A2
> 参考运行时：npm `phonebeam@0.1.17`（GPL-3.0-only，Windows x64 单文件 Rust 二进制；Node 包装 `npm/index.js` 零依赖；内嵌 `<phone-beam>` Web Component 与 `?embed=1` 纯画面 iframe；新增会话 token / `--allow-origin` 访问控制与单控制端租约）
> 约束基线：`AGENTS.md`、`docs/04`、`docs/05`、`docs/06`、`docs/16`、`docs/23`、`docs/90`（D-117 逐张确认、D-169、D-188、D-222 发布边界、D-228 Studio v7、D-231 壳层冻结）
> 基线核对（2026-12-17）：最新迁移 `00143_creation_template_platform.sql`；`Shell.tsx` 桌面导航固定 3 组 10 项；智能体 feature flag 列表见 `server/internal/app/agent_workbench.go:24`；`computer_use` 已有「租约 + 命令账本 + 逐张确认卡」完整先例；桌面设置 `localPanel` 现有 4 项（connection / ai / account-device / diagnostics）。

---

## 0. 文档地位、术语与完成定义

### 0.1 文档地位

1. 本文是 E-13（DEV-DC 系列）的**唯一实现依据**：功能边界、技术选型、数据表、接口契约、智能体工具、桌面端模块、UI 逐屏规格、安全红线、测试与分期任务全部以本文为准。开发不得凭本文之外的临时想法改变契约；需要偏离时先改本文并回写 §15 → §16 变更记录。**v1.1 起按 D-01/D-02 锁定方案编写：`desktop` 用 pnpm 依赖安装 `phonebeam@0.1.2`，画面使用官方内嵌组件，不再自写 WebCodecs 解码器。**
2. 本文与仓库红线冲突时，**以红线为准**（D-117 不出现「全部执行 / 批量执行卡片」、D-222 不代点最终发布与群发、D-231 不改 Shell 导航）。本文已经按这些红线设计，不得为了让自动化「更顺」而绕过。
3. 本文所有外部事实来自 2026-12-17 对 npm registry、npm tarball 内文件与 GitHub 仓库页的实读（§2）；仓库内事实来自当时代码。**未在本机真机验证过的能力一律标注「待 P0 验证」**，不得在开发中当作已成立前提。

### 0.2 术语

| 术语 | 定义 |
|---|---|
| 设备连接器（Device Connector） | OPS 桌面端本机的一组能力：发现 USB 连接的 Android / iPhone、启动投屏会话、解码显示、把点击/滑动/文本/按键注入设备。 |
| 连接器环境（Connector Environment） | 把「一台已连接手机 + 本机投屏会话 + 服务端授权租约」作为一个可供智能体使用的执行环境，向模型暴露 `device_*` 工具。 |
| 传输适配器（Transport Adapter） | `DeviceTransport` 接口的实现；v1 只有 `PhoneBeamTransport`，用于隔离第三方运行时的许可证与 API 变化（§2.6、§7.1）。 |
| 设备会话（Session） | 一个 `phonebeam <platform> --port 0` 子进程及其本地 HTTP/WS 服务，对应一台手机。 |
| 显示面（View Surface） | 渲染器里的 `DeviceScreen` + `<DeviceEmbed>`：运行时加载 phonebeam 的 `embed.js`，挂载官方 `<phone-beam>` Web Component 显示实时画面；可同时挂在设备工作台、AI 对话设备坞。 |
| 截屏面（Capture Surface） | desktop 主进程持有的隐藏离屏窗口，只为 AI `device_observe` 提供截图，不依赖用户是否打开了可见设备界面。 |
| 租约（Grant） | `agent_device_grant`：某会话里用户对某台设备的授权记录，`scope=observe`（只看）或 `act`（可操作），有代数 `generation`。 |
| 命令账本（Command Ledger） | `agent_device_command`：每一条观察/动作一条记录，与 `agent_computer_command` 同构，写类必须绑定确认卡与 `approval_hash`。 |
| 待确认操作卡 | 对话流中的 `device_command` 操作卡，一次只确认一条动作（D-117），无任何「全部确认 / 全部执行」。 |
| 人工接管（Handoff） | 用户在设备坞/控制条点「人工接管」或「停止」，撤销 AI 租约，设备保持投屏但输入权回到人。 |
| 硬禁区 | 任何角色、任何确认都不能执行的设备操作类别，见 §9.2。 |

### 0.3 完成定义（DoD，E-13 整体）

只有同时满足以下全部条件才可把 E-13 标为「已交付」：

1. 桌面端（Windows）能在「设置 → 本机客户端 → 手机设备」看到已连接的 Android 与 iPhone（真机各 ≥1 台），并能在「设备工作台」看到真实画面、用鼠标/键盘反控。
2. AI 对话中可请求用户选择设备建立租约；`device_observe` 能拿到真实截图；`device_tap / device_swipe / device_scroll / device_text / device_key` 每一条**必须**经过用户在对话流内的单张确认卡确认后，由本机执行并回执真实结果。
3. 写类动作绕过确认卡（无卡 / 未确认 / 载荷或代数不一致 / 已消费）全部 409 拒绝；硬禁区全部 403 拒绝；侧问会话（side_chat）禁用 W 与 `device_request_target`；观察者与代访问全部 403。
4. 真机验收（§10.6）有证据记录；mock 测试、真机验收、未验证项分开写，不得拿 mock 冒充真机。
5. `docs/04/05/06/08/16/90` 同步实施记录，D-233+ 决策登记完成（D-01/D-02 已锁定，其余 §15 项随开工登记）。

### 0.4 非目标（本期明确不做）

- 不做云真机、远程设备共享、跨机远程控制（只控「连接在该桌面端这台电脑上的手机」）。
- 不做多设备并发批量操作、不做多机群控。
- 不做 iOS 越狱、不安装 WebDriverAgent（v1 不依赖 Xcode / Mac）。
- 不提供任意 ADB Shell、任意 App 安装卸载、系统设置修改、文件传输等通用设备工具。
- 不接入音视频/麦克风采集，不读取通知、通讯录、相册、剪贴板内容。
- 不做「绕过平台风控」「自动养机」「批量私信/评论/发布」等任何平台违规自动化；不代点发布/群发/支付（D-222 与 §9.2 硬禁区）。
- 不把千瓜 / 蝉妈妈 / 灰豚数据接入（需求第 1 条，对应规划 A-02/A-06）纳入本期的验收范围；本文只保证连接器环境可以成为后续采集任务的执行通道（§1.4）。

---

## 1. 需求分析与现状

### 1.1 原始需求拆解

`需求.txt` 第 2 条拆成三件可验收的事：

| # | 需求 | 本文章节 | 验收口径 |
|---|---|---|---|
| R1 | 添加安卓与 iOS「连接器环境」 | §3、§4、§5、§7 | 桌面端能发现、连接、注册 Android / iPhone，作为智能体可用环境出现在能力清单 |
| R2 | 在项目内显示出真实设备的画面 | §7.4、§8.2、§8.3 | OPS 窗口内（设备工作台 / AI 对话设备坞）实时显示真机画面，可鼠标/键盘反控 |
| R3 | AI 可以自动化操作 | §6、§7.5、§7.6、§8.3.D | 智能体经 `device_*` 工具完成「观察 → 决策 → 逐张确认 → 本机执行 → 回执 → 再观察」闭环 |

### 1.2 典型场景

- **S1 手动投屏反控**：把手机投到 OPS 设备工作台，用电脑鼠标键盘操作手机（录入数据、看后台、演示、录制教程）。
- **S2 让 AI 在真机上完成一段任务**：例如「打开手机当前页的小红书创作者后台，把最近 7 天的笔记数据抄到复盘里」。AI 先 `device_observe` 看图，再逐步提出点按/滑动/输入；每一步生成一张确认卡，用户看着画面逐张确认；用户随时可「人工接管」。
- **S3 后续数据源采集通道**：需求第 1 条的千瓜/蝉妈妈/灰豚 App/小程序只提供移动端时，可由本连接器承载「人工先登录、AI 辅助翻页抄数、人工确认」的受控采集（采集逻辑与合规另属 A-06）。
- **S4 诊断**：开发者/支持人员查看环境自检（adb、Apple Mobile Device 服务、运行时版本、会话状态）。

### 1.3 现状证据（2026-12-17 仓库核实）

| 事实 | 证据 |
|---|---|
| 仓库目前没有任何 Android / iOS 桥接、ADB、WebDriverAgent 或设备投屏代码 | `rg 'phonebeam|scrcpy|\badb\b|WDA'` 仅命中 `需求.txt` 与无关词（如 readback） |
| 智能体已有「电脑控制」完整先例：租约表 + 命令账本 + 逐张确认卡 + 桌面轮询/回执 | `server/internal/app/agent_computer.go`、`agent_computer_commands.go`（`observe/focus/scroll/select/invoke/type` 固定六语义；写类必须 `card_id + approval_hash`）、`renderer/pages/agent/ComputerControlBar.tsx`、`renderer/lib/computer-api.ts` |
| 智能体 feature flag 集中在 `agentWorkbenchFeatureNames`，默认关（只有 A 档 13 项默认开） | `server/internal/app/agent_workbench.go:24-52` |
| 智能体工具目录集中在 `agent_catalog.go` 的 `agentDomains` / `buildAgentCatalog()`，AI27 系列工具集中在 `agent_tools_ai27.go` | `agent_catalog.go:30-52、200-217`、`agent_tools_ai27.go:141` |
| 侧问会话只放行 R 且禁用 `computer_request_target/browser_request_tab` | `server/internal/app/agent_modes.go:79、99` |
| 桌面导航 3 组 10 项被守卫冻结 | `renderer/layout/Shell.tsx:27-60`（`nav` / `desktopNavGroups` / `mobileMoreGroups`）、`docs/design/desktop-v2/01-桌面端UI重设计规范.md` 红线 |
| 桌面设置项唯一事实源在 `renderer/lib/settings-registry.ts`，`localPanel` 现有 4 项（`settings-registry.ts:17`） | `settings-registry.ts:17、64-67` |
| 桌面端主窗口 `webviewTag:false`、`sandbox:true`、`contextIsolation:true`、`webSecurity:true` | `desktop/src/main.ts:546-551` |
| `computer_use` 默认关，UI 规范要求「不渲染伪造可用的灰色假按钮」 | `agent_workbench.go:37-38`、`01-桌面端UI重设计规范.md` §4 红线 4 |
| 迁移最新 `00143` | `server/internal/db/migrations/` |
| 智能体工具结果里的图片依赖消息附件（`st.Vision` 且每条不超过 4 图） | `server/internal/app/agent_context.go:373-438`、`agent_limits.go:36-37` |

### 1.4 与需求第 1 条（千瓜 / 蝉妈妈 / 灰豚）的边界

- 需求第 1 条属于「数据源接入」，由规划 A-02（导入适配层）/ A-06（自动采集）承接，**不在本文范围**。
- 本文只提供其后续可复用的执行通道：连接器环境把「真机画面 + 逐张确认的动作」暴露给智能体；是否允许对千瓜/蝉妈妈/灰豚 App 做自动翻页采集、频率与合规评估，须另立决策。
- 本文的任何设计都不得被理解为「获得绕过这些平台用户协议或反爬措施的授权」。

---

## 2. PhoneBeam 调研结论

### 2.1 包与仓库事实（2026-12-17 实读）

| 项 | 事实 |
|---|---|
| npm 包 | `phonebeam`，当前采用 **0.1.17**（2026-12-21 发布，`latest`）；2026-12-17 首次调研时为 0.1.2（`0.0.0-stage`→`0.1.0`→`0.1.1`→`0.1.2`）；维护者 `skyeder` 一人 |
| 仓库 | `github.com/Siblingsl/phonebeam`，Public，1 star、0 fork、2 commits；`README.md`、`llms.txt`、`src/`（Rust）、`vendor/`、`resources/third_party/scrcpy`、`npm/` |
| 许可证 | **GPL-3.0-only**（`package.json` 与 `LICENSE` 一致） |
| npm 包内容（实解 tarball） | `package.json`、`LICENSE`、`README.md`、`README.en.md`、`llms.txt`、`npm/cli.js`（4.4 KB）、`npm/index.js`（5.2 KB，零依赖，仅 `spawn` 包二进制）、`npm/index.d.ts`、`npm/bin/phonebeam.exe`（**2,931,200 字节**，Windows x64 原生二进制，无法从 npm 包直接审计源码） |
| README 自称的实测环境 | Windows 11 + Chrome 硬件解码 + OnePlus 6（Android，756×1600 AVC）+ iPhone 13（iOS 27.0，1170×2532 HEVC）；`cargo test --release` 通过 |
| 平台支持 | npm 包只带 **Windows x64** 二进制；macOS/Linux 需自行从源码构建并设 `PHONEBEAM_EXE`。**D-01 已拍板：作为 `desktop` 的 pnpm 依赖安装并随安装包分发（需履行 §2.5 GPL 义务）** |
| 内嵌能力（实读 README） | ① `<phone-beam>` Web Component：`<script src="http://127.0.0.1:PORT/embed.js">` + `<phone-beam ws="…" style="width:360px;height:760px">`，Shadow DOM 隔离、自适应、支持旋转；属性/方法 `el.status`（`{ready,state,fps,idle,decoded,frames,config,error}`）、`el.wsUrl`、`el.send(obj)`、`el.key(name)`、`el.tap(x,y)`、`el.swipe(x1,y1,x2,y2,ms)`、`el.text(s)`、`el.keyframe()`；事件 `ready(detail=config)`、`stats({fps,idle,decoded})`/秒、`error`、`ended`。② iframe：`session.embed`（`http://127.0.0.1:<port>/?embed=1`）只显示纯画面，无页头/底栏/控制栏；触控、滚轮、右键返回与按键仍可用。③ npm 主进程 API：`listPhoneDevices({exe})`、`startPhoneBeam(platform,{exe,serial,port,maxSize,bitRate,fps})` → `session.{embed,ws,health,port,device,platform,id,child,stop(),onEnded()}`、`resolveExe(exe)` |
| 联网行为 | 声明本地运行、无云端；Node 包装不下载任何东西（实读 `npm/index.js` 只用 `spawn` 启动本地 exe，内含 20 行 stderr 缓冲与 stdout 行解析）；但 **exe 内部是否联网未审计**，且 D-01 已定随包分发 → P0-8 必须抓包/断网验证 |

### 2.2 能力清单（README / llms.txt / 实读 index.js）

| 能力 | 说明 | 备注 |
|---|---|---|
| 设备发现 | `phonebeam list --json` → `{devices:[{platform,id,name,state,connection?}]}`（state 如 `device` / `unauthorized` / `unpaired`） | `listPhoneDevices()` 逐行解析 stdout JSON |
| 启动会话 | `phonebeam <android|ios> --port 0 [--serial <id>] [--max-size N] [--bit-rate bps] [--fps N]`；stdout 打印一行 `{"event":"ready","platform","id","device","port","url","embed","ws","health"}`，结束打印 `{"event":"ended","reason"}` | Node `startPhoneBeam(platform, options)` 在收到 `ready` 后 resolve；`session.stop()` 杀子进程；`onEnded(cb)` |
| 本地服务 | `127.0.0.1:<port>`：`GET /`（演示页）、`GET /embed.js`（`<phone-beam>` Web Component）、`GET /health`、`WS /ws` | 手写 HTTP/1.1 + WebSocket（RFC6455），单帧上限 1 MB |
| 视频 | Android：H.264（AVC/AVCC）；iOS：HEVC（HVCC）；零转码直通；浏览器 `WebCodecs VideoDecoder` + Canvas | 推送消息见 §2.3/附录 A |
| 输入 | `tap`、`swipe`、`key`、`text`、`scroll`、`keyframe`；坐标为显示方向归一化 `0..1` | 没有长按、多指、剪贴板读、应用启动、深链、UI 树、原生截图 API |
| 独立窗口 | 无参数/`--window` 启动 Chrome/Edge `--app` 单窗口（深色氛围底 + 圆角画面 + 悬浮胶囊控制栏） | **不使用**：OPS 用自己的 Electron UI，启动时必须不传 `--window` / `--open` |
| iOS 开发者模式 | `phonebeam devmode status|reveal|enable|accept --udid <id>` | 可在设置面板做「引导按钮」，不自动执行 enable（需重启手机） |
| 依赖 | Android：`adb` 在 PATH、USB 调试授权、亮屏（息屏/Doze 会断隧道，`adb shell svc power stayon usb` 可保活）；iOS：Windows 安装 Apple Mobile Device 服务（iTunes/Apple Devices）、信任电脑、iOS 17.4+ 开开发者模式、首次连接自动装 Developer Disk Image（1–2 分钟，需保持解锁） | 版本、真机兼容性待 P0 验证 |

### 2.3 协议摘要（自定义 UI / 主进程直接对接用）

**Server → Client 文本消息**：`config`（`platform, device, codec, mime, description(base64 avcC/hvcC), width, height, rotation`）、`size`、`rotation`、`status`、`error`、`ended`。
**Server → Client 二进制帧**：`[u8 0x01][u8 keyframe 0|1][u64 BE pts_us][AVCC/HVCC 样本]`（10 字节头 + 裸样本，无转码）。
**Client → Server 文本消息**：`{"type":"tap","x":0..1,"y":0..1}`、`{"type":"swipe","x1","y1","x2","y2","duration_ms"}`、`{"type":"key","name":"back|home|recents|power|volume_up|volume_down|mute|enter|delete|rotate|notifications|quick_settings|keyboard|wake|paste"}`、`{"type":"text","text":"…"}`、`{"type":"scroll","x","y","dx","dy"}`、`{"type":"keyframe"}`。
**平台差异（README）**：iOS 没有系统返回键（`back` = 左边缘手势，`recents` = 双击 Home），iOS 不支持程序化旋转（`rotate` 只在 Android 显示），未知键静默忽略；Android 静止不发帧（0 fps），iOS 静止约 20 fps（系统待机节拍）。

### 2.4 关键限制与缺口（开发必须正面处理的）

| # | 缺口 | 影响 | 本文对策 |
|---|---|---|---|
| G1 | **没有 UI 元素树 / 无障碍层级**，只有像素流 | AI 只能「看图坐标操作」，必须视觉模型；无人可读控件文本 | v1 明确 vision-only（§6.3）；模型无 `vision_ok` 时工具不可用；Android 的 `uiautomator dump` 列入 P2 扩展（DEV-DC07），不计入 v1 |
| G2 | 没有应用启动 / 深链 / 包名查询 | AI 不能自己「打开小红书」 | v1 要求**人工先把 App 打开并停在目标页**，再授权给 AI；`device_request_target` 文案写明（D-09） |
| G3 | 没有原生截图 HTTP 接口 | AI 观察需要独立取图，不能靠 iframe | 桌面端隐藏离屏「截屏面」`capturePage()` 取 JPEG（§7.5） |
| G4 | 本地 HTTP/WS **没有鉴权，README 未提 Origin 校验** | 任意本机网页/进程可能连 `ws://127.0.0.1:<port>/ws` 注入点击或看画面（DNS rebinding / 扫端口） | 会话按需启动、随机端口、最短期、待机即停（§9.3）；P0 实测是否校验 Origin；必要时 fork 运行时加一次性 token（受 GPL 约束，需 §15 D-01 拍板） |
| G5 | Node 包装只有 `spawn`，无重连/健康检查/日志轮转 | 设备拔线、进程崩溃无自愈 | `DeviceSessionRegistry` 监督：`ended`/exit 事件 + 退避重启上限 2 次 + 状态上报（§7.3） |
| G6 | 多 WS 客户端同时解码未在 README 明确（只说独立窗口内的控制栏与画面共用同一条 WS） | 内嵌显示面（`<phone-beam>`）+ 隐藏截屏面（加载 `session.embed`）+ 主进程 AI 指令 WS 会同时连 | P0-2 必测「多个 WS 客户端同时收到帧」；失败则按 §7.4 后备方案（截屏面单客户端，显示面改用截图轮询） |
| G7 | Electron 44（Chromium）在 Windows 上 HEVC WebCodecs 硬解未验证 | iPhone 可能黑屏（与内嵌与否无关，解码仍在本机 Chromium） | P0-4 必测 HEVC；失败则 iOS 降级为截图轮询（1–2 fps）或更换 iOS 方案（§2.6） |
| G8 | 中文/Unicode 文本输入可靠性未知（Android `input text` 系常见坑；iOS HID 文本注入能力未知） | `device_text` 可能只支持 ASCII | P0-6/7 必测中文输入（`<phone-beam>` 的 `el.text()` 与主进程 WS `{"type":"text"}` 各测一次）；不支持时 v1 明确限制为 ASCII 并在工具描述写明，中文改用人工粘贴 |
| G9 | 运行时刚发布（0.1.x，2026-12-17）、GPL-3.0-only、二进制不可审计；**D-01 已选定随包分发** | 法律与供应链风险随「pnpm 安装 + 随包分发」变成必答题 | §2.5 合规义务清单、§9.6；P0-8 断网/抓包审计；`THIRD-PARTY-NOTICES.md`；对外发布前法务评审 |
| G10 | 没有设备电量、型号、系统版本、锁定状态 | UI 信息有限，无法判断锁屏 | 列表只显示 list 返回字段；授权前 UI 提示「请先由本人解锁」；模型规则禁止尝试解锁（§6.6） |
| G11 | 官方 `embed.js` 是 GPL 代码且经 Shadow DOM 隔离、样式/行为随上游版本变化；`<phone-beam>` 的可用属性与事件是上游契约 | 我们的 Studio v7 只能控制宿主容器（圆角/边框/阴影/叠层），不能改组件内部；未来升级可能破版 | 冻结精确版本 `phonebeam@0.1.17`（D-02 更新；原 0.1.2 P0 为历史证据）；`DeviceEmbed.tsx` 统一封装；升级必须重跑 P0 并改本文版本号 |

### 2.5 安装方式、打包与许可证结论（D-01/D-02 已拍板，2026-12-17）

**owner 决策**：在项目内直接用 `pnpm` 安装 `phonebeam`，使用它的内嵌式功能。工程落地如下：

1. **依赖安装（只装在 `desktop/`，不要装到 `renderer/`）**
   - `desktop/package.json` 的 `dependencies` 保持**精确版本** `"phonebeam": "0.1.17"`（不带 `^`/`~`，D-02 冻结；不采用 `pnpm add phonebeam` 默认写法以免写入范围符）；
   - 提交 `desktop/pnpm-lock.yaml`（含 integrity）；`desktop/.npmrc` 已是 `node-linker=hoisted`（`node_modules` 扁平复制，`forge.config.cjs` 的打包白名单与 `node_modules/.pnpm` 忽略规则无需改）；`desktop/pnpm-workspace.yaml` 的 `onlyBuiltDependencies` 无需追加——实读 `phonebeam` 的 `scripts` 只有 `prepack`（发布前复制二进制，安装时不执行）；
   - 不把 `phonebeam` 安装到 `renderer/`，不 `import 'phonebeam'` 进渲染器 bundle：渲染器只在运行时从 `http://127.0.0.1:<port>/embed.js` 加载内嵌组件（与上游 JS 保持运行期隔离，也符合「renderer 是唯一前端、依赖锁文件在 renderer」的约定）。
2. **electron-forge 打包（`desktop/forge.config.cjs`）**
   - 现在 `asar: true` → 改为 **`asar: { unpack: '**/node_modules/phonebeam/**' }`**（实测：不带前导 `**/` 的通配在 Windows 绝对路径 minimatch 下不匹配；`@electron/packager` 把该目录解到 `resources/app.asar.unpacked/`，exe 才能被 `spawn`；打包白名单 `ignore` 未排除 `node_modules/phonebeam`，生产依赖会被打进包）；
   - 打包态二进制绝对路径 = `path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'phonebeam', 'npm', 'bin', 'phonebeam.exe')`，由 `phonebeam-transport.ts` 作为 `options.exe` 传入 `startPhoneBeam/listPhoneDevices`；
   - 开发态不传 `exe`，包内 `resolveExe()` 自己找到 `desktop/node_modules/phonebeam/npm/bin/phonebeam.exe`（`options.exe` → `PHONEBEAM_EXE` → 包内 `npm/bin/phonebeam.exe` → 源码 `target/` → PATH）；
   - **P0-11 必须验证**：`cd desktop; pnpm package` 后检查 `out/**/resources/app.asar.unpacked/node_modules/phonebeam/npm/bin/phonebeam.exe` 存在且安装包启动后能对真机开会话（不能只验证 `pnpm start` 开发态）。
3. **GPL-3.0-only 分发义务（对外分发含 `phonebeam` 的安装包前必须全部满足）**
   - 关于/设置页（设置 → 手机设备 的运行时卡片 + 「关于/第三方许可」）展示：`PhoneBeam`、版本 `0.1.17`、`GPL-3.0-only`、源码获取地址 `https://github.com/Siblingsl/phonebeam`、LICENSE 全文入口；
   - 新增并提交 `desktop/THIRD-PARTY-NOTICES.md`：列出组件名、版本、许可证、来源 URL、使用方式（pnpm 依赖 + 内嵌 `<phone-beam>` + 主进程调用 npm 包装）、随包路径与二进制 SHA-256；
   - 不对 PhoneBeam 施加 GPL 禁止的额外限制（不得加禁止逆向/禁止修改条款）；若我们修改其源码，修改部分必须以 GPL-3.0-only 公开；
   - **对外商业发布前做一次法务/开源合规评审**：GPL 组件随 Electron 安装包分发（聚合 vs 衍生）需要专业确认。为降低风险，代码上保持清晰隔离：`require('phonebeam')` 只出现在 `desktop/src/device-connector/phonebeam-transport.ts` 一个文件；渲染器不把 `embed.js` 打进自身 bundle，只在运行时从 `127.0.0.1` 加载；`DeviceTransport` 适配层保留，可随时换 scrcpy / 外部运行时。
4. **供应链与安全审计**
   - 0.1.2 发布当天即采用，属高不确定第三方包：P0-8 必须做断网环境全流程（list / 投屏 / 输入 / 观察截图）验证 + 抓包确认 exe 无外网请求；
   - 若发现外联、写入用户目录之外的可疑文件、或提权行为 → 立即停止采用并上报 owner（回退路径：改回 D-01 外部可选运行时或换 scrcpy 适配器，`DeviceTransport` 接口不变）；
   - Windows Defender / 杀软误报风险纳入 P0-11（安装包内未签名的第三方 exe 可能被拦截，如实记录并提示用户）。

### 2.6 方案对比与结论

| 方案 | Android | iOS（Windows 无 Mac） | 许可证 | 工期 | 结论 |
|---|---|---|---|---|---|
| **PhoneBeam（pnpm 依赖 + 内嵌式，D-01 已拍板）** | H.264 + tap/swipe/text/key；`<phone-beam>` 内嵌 | HEVC + HID 输入（需 Apple Mobile Device 服务 + 开发者模式）；`<phone-beam>` / `session.embed` | GPL-3.0（随包分发，履行 §2.5 义务） | 小 | **v1 采用**（先过 P0） |
| scrcpy + 自写客户端 | 成熟稳定、Apache-2.0、支持控制剪贴板/多指 | 不支持 | Apache-2.0 | 中（需实现 adb 隧道/server 协议/前端解码） | Android 备选；接入 `DeviceTransport` 作为第二个适配器 |
| Appium + WebDriverAgent | 可用 | 需要 Mac/Xcode 构建并签名 WDA，不满足「Windows 无 Mac」 | Apache-2.0 | 大 | 本期不用 |
| 商业云真机 | 云端 | 云端 | 商业 | 需采购 | 非目标（本地优先、隐私、无云端） |
| 自研 Rust/原生投屏 | 需复刻 scrcpy server | 需复刻 CoreDevice DisplayService | — | 很大 | 不做 |

**内嵌方式选型（本文最终口径）**

1. **首选 `<phone-beam>` Web Component**（`embed.js` 由本次会话的 `http://127.0.0.1:<port>/embed.js` 在运行时加载，`<phone-beam ws="ws://127.0.0.1:<port>/ws">`）：
   - 提供可编程接口：`el.status`（`ready/state/fps/idle/decoded/frames/config/error`）、事件 `ready/stats/error/ended`、方法 `el.key()/tap()/swipe()/text()/keyframe()/send()` —— 正好供我们的 Studio v7 控制条、状态条（fps/静止/重连）与人工反控使用；
   - Shadow DOM 隔离，不污染 Studio v7 样式；组件本身不含控制栏（控制栏样式仍由我们自己的 `DeviceControlBar` 与设备工作台底部胶囊承担）。
2. **兜底 `session.embed` iframe**（`?embed=1` 纯画面、零代码）：若 P0-12/13 发现 Electron 44 下自定义元素的事件/方法/手势有阻断，则 `DeviceScreen` 退化为 `<iframe src={session.embed}>`；此时状态读取改为主进程轮询 `session.health`，控制条按钮与文本改由主进程 WS 发送（协议见附录 A），仅显示用 iframe。
3. **AI 动作注入不经过内嵌组件**：主进程用 `ws@8.23.1`（已在 `desktop/package.json` 依赖）直连 `session.ws` 发送 `tap/swipe/scroll/text/key`，与显示面解耦（`<phone-beam>` 是否打开都不影响 AI 执行）。
4. **不再自写 WebCodecs 解码器**：删除 v1.0 设计的 `renderer/lib/device-stream.ts` 自研协议解码与 `desktop/src/device-capture.html` 自研解码页；隐藏截屏面直接加载 `session.embed` 后 `capturePage()`（§7.5）。

### 2.7 P0 技术验证清单（DEV-DC00，正式开发的前置门禁）

用一台真实 Android（USB 调试已授权、亮屏）与一台真实 iPhone（Windows 已装 Apple Mobile Device 服务、已信任、iOS 17.4+ 开发者模式已开）在 Windows 11 目标机器上逐条验证，结果写入 `docs/42-evidence/DEV-DC00/`：

| # | 验证项 | 通过标准 | 不通过时回退 |
|---|---|---|---|
| P0-1 | `listPhoneDevices()`（pnpm 包 API）真实输出 | Android / iOS 均有 `platform/id/name/state`；未授权/未信任状态字段可区分；同时记录 `resolveExe()` 解析到的路径 | 解析失败则记录真实样例并调整 `DeviceSummary` 映射 |
| P0-2 | `<phone-beam>` 显示面 + 隐藏截屏面（加载 `session.embed`）+ 主进程 WS 三客户端同连一个会话 | 三者都收到 `config` 与二进制帧；主进程 WS 发送输入生效 | 改为截屏面单客户端（§7.4 后备：设备坞显示 1–2fps 截图轮询，AI 输入由截屏面宿主页 `executeJavaScript` 调 `<phone-beam>` 方法） |
| P0-3 | Electron 44 业务窗内嵌页解码 Android H.264（`<phone-beam>`，开发态 `pnpm start`） | 帧正常上屏，连续滑动 ≥25 fps（可在设备工作台读到 `el.status.fps`） | 改用 `session.embed` iframe；仍失败则降级截图轮询 |
| P0-4 | Electron 44 内嵌页解码 iOS HEVC | 帧正常上屏（读 `el.status.fps`） | 降级请用户改用 Android / 评估 WDA 方案，本文 v1 iOS 只读截图轮询需重新评估工期 |
| P0-5 | 隐藏离屏窗口加载 `session.embed` + `capturePage()` 取图 | 先由 `session.health` 确认出帧；`capturePage().toJPEG(80)` 输出 1080×2400 级别 ≤ 800 KB（最长边目标 1024 时更小） | 改用 `<phone-beam>` 隐藏宿主页 canvas 截图导出或 `webContents.capturePage({width,height})` 指定尺寸 |
| P0-6 | Android 输入闭环：tap / swipe / scroll / key(back/home/recents)/ text；**`<phone-beam>` 方法与主进程 WS 各测一遍；中文文本**输入结果记录实录 | 每项在真机上产生预期变化；中文结果如实记录 | 中文不支持则 `device_text` v1 工具描述写明仅 ASCII，中文靠人工 |
| P0-7 | iOS HID 输入（tap/swipe/back/home/text，`el.keys` 与 WS 各测一遍） | 同上 | 同上 |
| P0-8 | 本地服务暴露面 + 断网审计 | 抓包/断网验证 exe **无外网请求**；`/ws` 是否校验 Origin 记录；HTTP 绑定 `127.0.0.1`；卸载网线/禁用网络后 list/投屏/输入/观察仍可用 | 发现外网连接或可疑行为 → 停止采用并上报 D-01 重议（改外部可选运行时或换 scrcpy） |
| P0-9 | 断线与息屏行为 | 拔线 1–3 秒内 `session.onEnded` 触发或子进程退出；息屏/亮屏行为记录 | 写入会话状态机错误分类（§7.3） |
| P0-10 | `text` 命令与剪贴板 | 长文本（100 字）与特殊字符表现记录；iOS `paste` 行为记录 | 写进工具参数上限（≤200 字）与提示 |
| P0-11 | **electron-forge 打包链路**：`pnpm --dir desktop package` 后检查 `out/**/resources/app.asar.unpacked/node_modules/phonebeam/npm/bin/phonebeam.exe` 存在；启动打包后的 OPS Desktop 用真机开会话；Windows Defender 是否拦截记录 | 打包产物能发现设备并投屏/输入；无缺失 asar 文件报错 | 调整 `forge.config.cjs` 的 `asar.unpack` 模式（必要时改为对 `phonebeam` 目录整体 `extraResource` + `options.exe` 指过去），本条款回写 §2.5 |
| P0-12 | `<phone-beam>` 在 React 业务窗的行为 | `document.createElement('phone-beam')` 挂载后 `ready/stats/error/ended` 事件触发；`el.status` 可读；`el.key/tap/swipe/text/keyframe` 生效；`ws` 属性指定会话正确；旋转后自适应；指针点击/拖拽/滚轮/右键返回是否由组件自带（抑或需宿主转发 `el.tap/swipe`）逐项记录 | 事件或方法不可用 → 控制条改走主进程 WS（§7.4 兜底），UI 层保留 iframe 显示 |
| P0-13 | 业务窗运行时加载 `http://127.0.0.1:<port>/embed.js` 与 `ws://127.0.0.1:<port>/ws` | 开发态（Vite :5173）与打包态（forge 加载本地 renderer）均能成功加载脚本并连 WS；无 CSP/混合内容拦截；加载失败有明确报错 | 打包态加载失败则检查 renderer 加载协议与安全策略，必要时增加本地代理，回写 §7.4 |

P0 全部通过（或回退方案被 owner 接受）后才进入 DEV-DC01；P0 结论追加为本文 §2.8「P0 实测记录」并由 D-233 登记。

### 2.8 P0 实测记录（DEV-DC00 完成后填写，v1.0 为空）

| 项 | 实测环境 | 结果（通过/不通过/回退启用） | 证据文件 | 备注（版本、限制、回退决定） |
|---|---|---|---|---|
| P0-1 设备发现输出 | Windows 本机，adb OnePlus A6000（Android 10），AMDS RUNNING | 通过 | `docs/42-evidence/DEV-DC00/01-device-list.json`、`01-exe-resolve.txt` | `listPhoneDevices()` 返回 `platform/id/name/state/connection`；Android `state=device`，iOS `state=usb`；`resolveExe()` 指向 `node_modules/phonebeam/npm/bin/phonebeam.exe`；iOS 未信任/开发者模式关闭等细分状态未构造对照样例 |
| P0-2 多 WS 客户端 | 同上 | 通过 | `docs/42-evidence/DEV-DC00/04-ws-clients.json` | 3 个并发 WS 客户端均握手成功，各收 `config` + 约 20 二进制帧（4s 窗口）；实测服务端**未校验 Origin**（伪造 `Origin: http://evil.example` 同样握手并收流），暴露面收口待 R1 评估 |
| P0-3 Electron Android H.264 | 同上 | 部分通过 | `docs/42-evidence/DEV-DC00/02-health.txt`、`05b-input-probe.json` | `config`：codec `avc1.64002A`、mime `video/avc`、756×1600，WS 样本持续到达；业务窗内 WebCodecs `VideoDecoder` 硬解 → Canvas 渲染未在本轮 node-only 环境验证（R1） |
| P0-4 Electron iOS HEVC | 同上 | 部分通过 | `docs/42-evidence/DEV-DC00/08-ios-attempt.json` | iOS 会话 `health` 200：codec `hvc1.1.C000…`、mime `video/hevc`、1170×2532、frames/keyframes=1、error=null；WS 5s 内 167 二进制帧；业务窗 HEVC 解码/显示未验证（R1） |
| P0-5 截屏面 capturePage | 缺 Electron 渲染 harness | 阻塞 | `docs/42-evidence/DEV-DC00/03-embed-page.html` | 本轮未运行 Electron 渲染器、未执行 `webContents.capturePage()`；内嵌页自带 canvas → offscreen canvas → PNG 快照逻辑；真实截屏面与出帧判定待 R1，不得以节点快照冒充真机截图 |
| P0-6 Android 输入闭环（含中文） | 同上 | 部分通过 | `docs/42-evidence/DEV-DC00/05-input-loop.txt`、`05b-input-probe.json` | `tap/swipe/scroll/home/text`（中文「你好 phonebeam」）经 WS 发送，服务端无 `error/ended` 回执，操作后流继续出帧；设备 UI 实际落点/落字未经人工目视核验，归入 R1 真机闭环 |
| P0-7 iOS HID 输入（含中文） | 同上 | 部分通过 | `docs/42-evidence/DEV-DC00/05b-input-probe.json` | iOS 会话发送 `tap/home/text`（中文）无错误回执，4.5s 内 196 二进制帧；触控/按键/文本上屏目视未核验（R1）；协议动作白名单内未见独立 `paste`，iOS 文本走 `text` |
| P0-8 本地暴露面与外网行为 | 同上 | 部分通过 | `docs/42-evidence/DEV-DC00/06-network-audit.txt` | 该 phonebeam 子进程 TCP 连接仅 127.0.0.1 监听 + 到 adb 5037 的本地 ESTABLISHED，无非回环连接；断网/抓包级外联审计未做；WS Origin 校验缺失（见 P0-2）；本轮未观察到 Defender 拦截 |
| P0-9 断线与息屏行为 | 同上 | 部分通过 | `docs/42-evidence/DEV-DC00/07-disconnect.txt`、`03-embed-page.html` | `session.stop()` 后 `/health` 不可达；内嵌页断线 1s 自动重连、`ended` 后不重连；子进程退出清理复核窗口内 `exitCode` 未置位，息屏/锁屏/USB 重连后采集行为未测 |
| P0-10 长文本/剪贴板/paste | 同上 | 部分通过 | `docs/42-evidence/DEV-DC00/05-input-loop.txt`、`05b-input-probe.json` | 228 字符中文长文本经 `text` 发送无错误回执；剪贴板粘贴路径、超长文本截断上限、iOS `paste` 行为未单独验证；工具参数上限（≤200 字）待 R1 依实测回填 |
| P0-11 forge 打包 + asar.unpack + 打包态真机 | 同上 | 部分通过 | `docs/42-evidence/DEV-DC00/08-verify-package.txt`、`08b-packaged-tree.txt` | `pnpm package` 退出 0；`verify-package.cjs` 退出 0：exe 存在、随包与开发态 SHA-256 一致、LICENSE 随包、解包目录 10 项齐全；**未完成**：启动打包后的 OPS Desktop 对真机开会话（P0-11 第二段），本轮只验证开发态 exe 起流，打包态设备发现/投屏/输入待 R1 |
| P0-12 `<phone-beam>` 事件/方法/手势 | 同上 | 不通过（本构建实测） | `docs/42-evidence/DEV-DC00/03-script-probe.json`、`03-embed-contract.md`、`03-embed-page.html` | `/embed.js` 404，内嵌页无 `customElements.define`；未暴露 `ready/stats/error/ended` 事件、`el.status`、`el.key/tap/swipe/text/keyframe` 方法或 `ws` 属性；对外仅 `window.__phoneBeam` 状态对象 + 页内 canvas 桥接。**据此决定默认 `embedMode='iframe'`（`session.embed` + 主进程 WS 发输入兜底），`component` 仅保留可配置**；后续上游补出组件入口并复测 P0-12/13 后再切 |
| P0-13 业务窗运行时加载 embed.js/ws | 同上 | 部分通过 | `docs/42-evidence/DEV-DC00/04-ws-clients.json`、`03-script-probe.json` | WS 端点可由本地客户端连接并收 `config`/帧；独立组件脚本 `/embed.js` 404；开发态 Vite :5173 与打包态 forge 渲染器内的脚本加载、CSP、混合内容、跨域均未在 Electron 业务窗实测（缺 harness，R1） |
| 运行时版本与 SHA-256 锁定（`phonebeam@0.1.2` + `desktop/pnpm-lock.yaml` integrity） | 同上 | 通过 | `docs/42-evidence/DEV-DC00/08-verify-package.txt`、`08b-packaged-tree.txt`、`desktop/pnpm-lock.yaml` | `package.json` 精确 `"phonebeam": "0.1.2"`（无 `^`/`~`）；lock integrity `sha512-XiQIxsL8…TIOdQ==`；exe SHA-256 `544f6edb2c34818e27b5e32547b8ca0920661bfb52319fbf6dd0b7a8b96fa5d2`（2,931,200 字节，随包=开发态）；exe 自报版本 `0.1.0`，以 npm 包 0.1.2 为准 |

---

## 3. 总体方案（在哪里做）

### 3.1 边界总图

```
┌────────────── 物理手机 ──────────────┐
│ Android（USB 调试 / adb，H.264 采集）│        iPhone（USB / 信任 / 开发者模式，HEVC 采集 + HID）
└───────────────┬──────────────────────┘
                │ USB（adb / Apple Mobile Device 服务）
        ┌───────▼───────────────────────────────┐
        │ phonebeam@0.1.2（desktop pnpm 依赖，随包分发）│  127.0.0.1:<随机端口>  HTTP(/、/embed.js、/health) + WS(/ws)
        │ npm/index.js（startPhoneBeam/listPhoneDevices）│  bin/phonebeam.exe（app.asar.unpacked）
        └───────┬───────────────────────────────┘
                │ ws://127.0.0.1:<port>/ws（config/帧/输入）+ 运行时加载 /embed.js
   ┌────────────▼───────────── OPS Desktop（Electron，Windows）──────────────┐
   │ 主进程 desktop/src/device-connector/                                     │
   │  · PhoneBeamTransport（require('phonebeam')：list/start/stop、超时包装）   │
   │  · DeviceConnectorManager（生命周期、发现轮询、会话监督）                  │
   │  · DeviceCommandRunner（领取服务端命令→自连 session.ws 输入→回执）         │
   │  · 截屏面 CaptureSurface（隐藏离屏窗口加载 session.embed + capturePage）   │
   │  · IPC 固定意图 device:*  ←→ business-ui-preload（window.opsDesktopUI）   │
   │ 渲染器 renderer/                                                         │
   │  · device-embed.ts + DeviceEmbed（动态加载 embed.js，挂 <phone-beam>；属性/方法/事件桥接）│
   │  · DeviceScreen.tsx（宿主容器 + 圆角边框 + AI 占用遮罩）                   │
   │  · /agent/devices 设备工作台 · Agent 设备坞 DeviceDock · DeviceActionCard │
   │  · /settings/local/devices 手机设备设置（环境自检/运行时/设备/权限）       │
   └────────────┬─────────────────────────────────────────────────────────────┘
                │ 既有桌面通道（设备证明 + HTTPS + WS，desktop-client.ts）
   ┌────────────▼──────────── OPS Server（Go，唯一后端，/api/v1）─────────────┐
   │ device_connector*.go：设备注册 / 租约 / 命令账本 / 确认卡 / 截图快照       │
   │ agent_*：domain "device" 9 个工具、能力投影、环境块、feature flag          │
   │ PostgreSQL：agent_device / agent_device_grant / agent_device_command /    │
   │             agent_device_snapshot（迁移 00144）                           │
   └────────────┬─────────────────────────────────────────────────────────────┘
                │ 既有智能体运行循环（工具调用、逐张确认卡、附件图片）
          AI 模型（需 vision_ok=true 才能用 device_* 工具）
```

### 3.2 职责划分

| 层 | 负责 | 不负责 |
|---|---|---|
| **桌面端主进程** | 安装并调用 `phonebeam` 包 API（`listPhoneDevices/startPhoneBeam`）、会话监督、隐藏截屏面加载 `session.embed` 取图、领取并执行服务端命令（自连 `session.ws`）、本地设置存储、固定 IPC | 不做业务授权判定（以服务端租约为准）、不直接调模型 |
| **渲染器（唯一前端）** | 设备工作台/设备坞/设置面板/确认卡 UI、运行时加载 `/embed.js` 并挂载 `<phone-beam>` 显示实时画面、用组件方法与事件驱动自绘控制条、设备选择弹窗、轮询租约与命令状态 | 不直接 spawn 进程、不读本机文件、不把 `embed.js` 打进自身 bundle、不持有 `card_id/approval_hash` 之外的授权凭据（以服务端返回为准） |
| **服务端 Go** | 设备注册表、租约生命周期（pending→active→revoking→revoked/expired）与互斥、命令账本与确认卡校验、硬禁区、预算、审计、智能体工具目录/能力投影/环境块、截图快照转存 | 不直接连手机、不接触 phonebeam 端口、不发原始输入指令 |
| **数据库** | 5 张表（§4；含目标请求表 `agent_device_target_request`） | — |
| **AI 模型** | 看截图、决定下一步、调用 `device_*` 工具；写类只得到「待确认预览」 | 拿不到 `grant_id/card_id/approval_hash/request_id`；不能绕过卡片 |

### 3.3 为什么这样放（关键取舍）

1. **画面与子进程必须在桌面端**：手机插在用户这台电脑上，服务端在云端（见既有桌面通道设计 `desktop-client.ts`），只有桌面端能访问 USB 与 `127.0.0.1`。
2. **授权与审计必须在服务端**：OPS 所有智能体写类动作都以服务端账本 + 确认卡为唯一真相（`agent_computer_commands.go` 先例）；设备操作同样不得只在桌面端做「自觉门禁」，否则换一个调用方（旧客户端、被篡改渲染器）即可绕过。
3. **不复用 `computer_use` 租约表/进程**：电脑控制是 Windows 前台窗口（UIA/截图），设备是另一套前台（USB 手机）。共用表会让互斥关系、错误码、能力投影全部混淆。**设备租约独立成表，独立 flag `device_connector`**；仅沿用同样的「租约 + 账本 + 卡片」结构与错误码风格。
4. **不新增一级导航**：D-231 冻结 Shell 3 组 10 项且 `g02-structure-guard` 会检查；设备入口全部放在 `/agent` 内部、设置窗、命令面板与深链。
5. **画面用官方内嵌组件、不自写解码器（D-01 已拍板）**：pnpm 依赖提供 `startPhoneBeam/listPhoneDevices` 与本地服务上的 `embed.js`；渲染器运行时加载 `http://127.0.0.1:<port>/embed.js` 后使用 `<phone-beam>`（兜底 `session.embed` iframe），大幅减少自研协议、解码与手势代码；代价是 GPL 随包分发义务（§2.5）与上游组件行为/样式约束（由 `DeviceEmbed.tsx` 封装 + P0-12/13 把关，D-02 冻结 `0.1.2`）。

### 3.4 代码落点清单（文件级）

#### 桌面端（desktop/）

| 文件 | 新增/修改 | 内容 |
|---|---|---|
| `desktop/package.json` | 修改 | `dependencies` 增加精确版本 `"phonebeam": "0.1.2"`（D-01/D-02）；`desktop/pnpm-lock.yaml` 一并提交 |
| `desktop/forge.config.cjs` | 修改 | `asar: true` → `asar: { unpack: '**/node_modules/phonebeam/**' }`，使 `phonebeam.exe` 落到 `app.asar.unpacked` 可被 spawn；`ignore` 白名单不排除 `node_modules/phonebeam` |
| `desktop/THIRD-PARTY-NOTICES.md` | 新增 | PhoneBeam 0.1.2 / GPL-3.0-only / 来源 URL / 随包路径 / 二进制 SHA-256；随安装包与「关于/第三方许可」可读（§2.5） |
| `desktop/src/device-connector/types.ts` | 新增 | `DeviceSummary/SessionState/RuntimeStatus/DeviceCommand/DeviceInputAction` 类型（`PhoneBeamSession` 等类型从 `phonebeam` 包 `npm/index.d.ts` 引入） |
| `desktop/src/device-connector/phonebeam-transport.ts` | 新增 | `DeviceTransport` 的 PhoneBeam 实现：**唯一** `require('phonebeam')` 处；调 `listPhoneDevices({exe})`、`startPhoneBeam(platform,{exe,serial,port:0,maxSize,fps,bitRate})`、`resolveExe()`；打包态 exe 路径（`app.asar.unpacked`）解析；超时包装与错误分类；会话 `stop()`/`onEnded()`；`/health` 探测 |
| `desktop/src/device-connector/session-registry.ts` | 新增 | 每设备单会话；空闲/租约结束自动停止；`ended`/`child exit` 退避重启（最多 2 次）；状态事件；会话信息含 `embedUrl/wsUrl/healthUrl` |
| `desktop/src/device-connector/capture-surface.ts` | 新增 | 隐藏离屏 `BrowserWindow` 加载 `session.embed`（`?embed=1`），经 `session.health` 确认出帧后 `capturePage()` → JPEG Buffer；按设备纵横比设置窗口（最长边默认 720，范围 540–1024） |
| `desktop/src/device-connector/command-runner.ts` | 新增 | 轮询待执行命令 → 复用 `ws@8.23.1` 直连 `session.ws` 发送输入 → 等待稳定 → 截屏面取后截图 sha256 / observe 截图 → 回执；错误映射 |
| `desktop/src/device-connector/manager.ts` | 新增 | 总控：本地设置、发现定时器（页面活跃时 2s，否则 10s）、对外 API（给 IPC 与 command-runner） |
| `desktop/src/ipc/device.ts` | 新增 | 固定 IPC handler：`device:list`、`device:runtime-status`、`device:start-session`、`device:release-session`、`device:stop-session`、`device:session-state`、`device:send-input`（仅后备/兜底）、`device:set-settings`、`device:get-settings`、`device:save-screenshot`、`device:pick-runtime-exe`、`device:local-audit`、`device:get-license`（§7.8） |
| `desktop/src/ipc/desktop-ui.ts` / `desktop/src/business-ui-preload.ts` | 修改 | 暴露固定意图（只加 `device*` 方法，禁止通用 IPC 透传）；同步 `desktop-presentation.d.ts` 类型 |
| `desktop/src/main.ts` | 修改 | 创建 `DeviceConnectorManager`、注册 IPC、退出清理（`disposeApplicationResources`）；**既有 `main.ts` 中 `webPreferences.webSecurity` 等安全开关不得为内嵌页放宽**（iframe/脚本走 `http://127.0.0.1` 正常加载） |
| `desktop/src/settings-view.ts` / `desktop/src/settings-types.d.ts` | 修改 | 本地设置读写 union 增加手机设备相关键（`exePath` 降级为可选高级覆盖） |
| `desktop/src/client/device.ts`（或并入 `platform.ts` mixin） | 新增 | 桌面通道调用服务端：`sync`、`pending`、`dispatch`、`receipt`、`device-ack` |

#### 渲染器（renderer/，唯一前端）

| 文件 | 新增/修改 | 内容 |
|---|---|---|
| `renderer/lib/device-api.ts` | 新增 | 服务端 `/agent/device*`、`/tools/device/*` 的类型与调用（仿 `renderer/lib/computer-api.ts`，错误码/Hints 表） |
| `renderer/lib/device-embed.ts` | 新增 | 内嵌组件封装：按 origin 去重动态加载 `http://127.0.0.1:<port>/embed.js`（`<script>` 一次性注入，`onload/onerror` 超时 8s）、`createPhoneBeamElement(session)`、`PhoneBeamElement` 类型（`status/wsUrl/send/key/tap/swipe/text/keyframe` 与 `ready/stats/error/ended` 事件）、方法白名单封装 |
| `renderer/pages/agent/DeviceEmbed.tsx` | 新增 | React 宿主组件：`div` 容器 → `document.createElement('phone-beam')` → 设 `ws` 属性与尺寸 → 转发 `ready/stats/error/ended` 给父级；卸载时移除元素并释放引用（**不把 embed.js 打进 renderer bundle**） |
| `renderer/lib/device-bridge.ts` | 新增 | 经 `window.opsDesktopUI.device*` 调桌面固定意图；Web 端统一返回 `desktop_only`（仿 `platform-bridge.ts`） |
| `renderer/lib/use-device.ts` | 新增 | 轮询 hooks 与纯函数 `deriveDevicePhase`（§8.10）：`useDeviceCapabilities / usePendingTargetRequests / useConversationGrants / useDeviceCommands / useDeviceSession / useDevicePhase` |
| `renderer/pages/agent/DeviceScreen.tsx` | 新增 | 画面外框（宿主容器圆角/边框/阴影 + `<DeviceEmbed>` 或兜底 iframe + AI 占用遮罩 + 加载/断线占位），供设备工作台与设备坞复用 |
| `renderer/pages/agent/DeviceDock.tsx` | 新增 | AI 对话右侧设备坞（状态条、画面、接管/停止、设备切换） |
| `renderer/pages/agent/DeviceControlBar.tsx` | 新增 | 设备状态条（仿 `ComputerControlBar.tsx` 的 phase 派生与 data-testid）与底部控制条（按钮调用组件方法 `el.key/el.text/el.keyframe`） |
| `renderer/pages/agent/DeviceActionCard.tsx` | 新增 | 对话流内「手机操作确认」单张卡（预览/确认/执行中/结果/后截图） |
| `renderer/pages/agent/DevicePicker.tsx` | 新增 | 本地设备选择 + 权限范围 + 首次知情勾选弹窗（`device_request_target` 触发） |
| `renderer/pages/agent/Devices.tsx` | 新增 | `/agent/devices` 设备工作台（三栏：设备列表 / 画面舞台 / 信息与控制） |
| `renderer/pages/Agent.tsx`、`renderer/pages/agent/*` 的 ActionCards | 修改 | 顶部工具栏「手机设备」按钮 + 设备坞挂载；ActionCards 增加 `device_command` 分支（逐张卡，无批量） |
| `renderer/pages/settings/LocalDevices.tsx` | 新增 | 设置 → 本机客户端 → 手机设备（§8.3.A）；运行时卡片显示「PhoneBeam 0.1.2 · GPL-3.0-only · 随 OPS 分发」与源码链接 |
| `renderer/lib/settings-registry.ts` | 修改 | 新增 `{ path:'/settings/local/devices', label:'手机设备', group:'本机客户端', scope:'此电脑', localPanel:'devices', webHidden:true }`；`localPanel` union 加 `'devices'` |
| `renderer/layout/DesktopSettingsContent.tsx` | 修改 | 路由 `local/devices` → `LocalDevices`（或 `LocalSettingsFallback panel="devices"`） |
| `renderer/App.tsx` | 修改 | 新增路由 `agent/devices`（走 `/agent` 同壳，fullBleed） |
| `renderer/styles/desktop-agent-v2.css` | 修改（小量） | 设备坞与设备工作台专用 class（全部消费 `--ops-*`，禁止字面量色值；`<phone-beam>` 内部样式由 Shadow DOM 隔离，不穿透） |
| `renderer/lib/desktop-presentation.d.ts` | 修改 | `opsDesktopUI` 增加 `device*` 方法类型（`deviceStartSession` 返回含 `embedUrl/wsUrl/healthUrl`） |

#### 服务端（server/）

| 文件 | 新增/修改 | 内容 |
|---|---|---|
| `server/internal/db/migrations/00144_agent_device_connector.sql` | 新增 | §4.2 DDL（**开工前核对编号**：`docs/44` 新平台从 00144 起，若被占用顺延并回写本文） |
| `server/internal/app/device_connector_sync.go` | 新增 | 桌面设备同步 `POST /desktop/device-connectors/sync`、设备列表 `GET /agent/devices` |
| `server/internal/app/device_connector_grants.go` | 新增 | 租约创建/列表/撤销/接管/device-ack、互斥、过期；`device_connector_targets.go`（可并入）目标请求创建/查询/dismiss/过期、租约创建时同事务置 fulfilled |
| `server/internal/app/device_connector_commands.go` | 新增 | 命令账本、前缀校验、卡片创建、确认闸门、pending/claim/dispatch/receipt、预算、硬禁区、观察截图转存 |
| `server/internal/app/agent_tools_device.go` | 新增 | `deviceConnectorTools()` 9 个工具、`deviceCommandModelProject`、domain 定义 |
| `server/internal/app/agent_device_capabilities.go` | 新增 | `GET /agent/device/capabilities` 能力投影（含 vision 要求、运行时在线设备数） |
| `server/internal/app/agent.go` | 修改 | 注册 §5.1 全部路由（挨着 computer 路由段 `agent.go:2149-2211` 与 `2200-2202`） |
| `server/internal/app/agent_workbench.go` | 修改 | `agentWorkbenchFeatureNames` 追加 `"device_connector"`（默认关，不在 `agentFeatureDefaultOn`） |
| `server/internal/app/agent_catalog.go` | 修改 | `agentDomains` 追加 `{"device", "已连接的真实手机：投屏、观察截图与逐张确认的点击/滑动/输入"}`；`buildAgentCatalog()` 追加 `deviceConnectorTools()` |
| `server/internal/app/agent_run.go` | 修改 | 核心工具白名单追加最小集合：`device_request_target`、`device_observe`、`device_tap`、`device_text`（其余工具按 §6.1 经 load_tool_domain 加载） |
| `server/internal/app/agent_modes.go` | 修改 | 侧问会话：禁止全部 `device_*` W 工具与 `device_request_target`；只允许 `device_observe` 级 R 也不放开（与 computer 同口径：side 只放行 R 且显式排除 `device_request_target`） |
| `server/internal/app/agent_capabilities.go` | 修改 | 能力清单投影增加 `device` 域与可用态 |
| `server/internal/app/agent_context.go` | 修改（若需要） | 环境块增量：已连接设备数、是否存在活动设备租约、当前模型是否可看图（§6.5） |
| `server/internal/app/agent_device_*.go _test.go` | 新增 | §10.2 |

#### 共享与文档

| 文件 | 说明 |
|---|---|
| `shared/` | 本次把桌面/渲染器契约类型放各自 `renderer/lib/device-api.ts`、`desktop/src/device-connector/types.ts` 并 `npm run typecheck` 验证；不复制后端 DTO 进 `shared/`（遵循 `computer-api.ts` 先例），`shared/` 目录不得删除 |
| `docs/04/05/06/08/16/90` | 拍板后同步需求条目、交互、数据/接口、任务记录、工具清单与决策 D-233+（§15） |
| `.gitignore` | 在 `docs/*` 忽略段追加 `!docs/45-安卓与iOS设备连接器开发文档.md` 使本文可入库 |
| `docs/design/desktop-v2/01-桌面端UI重设计规范.md` | 同步「设置 28 项入口」→ 29 项的口径与 UI 验收基线（只改计数与新增条目说明） |

### 3.5 功能开关与灰度

| 开关 | 位置 | 默认 | 语义 |
|---|---|---|---|
| `device_connector` | 服务端 `OPS_AGENT_WORKBENCH_FEATURES` / `agentWorkbenchFeatureNames` | **关** | 关：`device_*` 路由 409 `agent_feature_unavailable`；工具目录不出现；环境块不出现；能力投影 `available=false`。桌面端即使本地开着也不能注册/建租约。 |
| 桌面本地 `deviceConnector.enabled` | Electron 本地设置（`settings-view.ts`） | **关** | 关：不启动发现轮询、不监听手机、UI 如实显示「未启用」与原因（不画假按钮）。 |
| 桌面本地 `deviceConnector.aiConsent` | 同上 | **关** | 关：不允许把观察截图发送给模型（`device_observe` 403 `device_policy_denied`）；允许 AI 观察前必须由用户在此显式打开（首次在 DevicePicker 勾选后写入）。 |
| `OPS_DESKTOP_PLATFORM_ENABLED` | 既有 | — | 与设备连接器无关，不复用。 |

服务端部署开启方式：`OPS_AGENT_WORKBENCH_FEATURES` 追加 `device_connector`（该变量为「只开列出项」语义，见 `agent_workbench.go:54-67`，运维需核对完整列表）。

### 3.6 关键时序

**T1 发现与注册**

```
桌面主进程（每 2s，设备页/设备坞活跃时）→ PhoneBeamTransport.list()
  → 变化则 POST /api/v1/desktop/device-connectors/sync（沿桌面设备证明）
服务端 upsert agent_device，online=true，last_seen_at=now()
超过 20s 未同步的该 desktop_device 名下设备 → online=false（读时计算，不写定时任务）
```

**T2 人工投屏（不经过 AI）**

```
用户打开 /agent/devices 或设备坞「仅投屏」
渲染器 → IPC device:start-session(deviceKey)
主进程 → PhoneBeamTransport.start → startPhoneBeam(platform, {exe, serial, port:0, maxSize, fps, bitRate})
  → ready：session.embed / session.ws / session.health / session.port
主进程返回 {sessionId, embedUrl, wsUrl, healthUrl}
渲染器 device-embed.ts 动态加载 `${origin}/embed.js` → 挂 <phone-beam ws=…>（Shadow DOM 画面）
  · 状态条读 el.status / stats 事件（fps、静止、重连）
  · 控制条按钮调 el.key('home'|'back'|…)、文本调 el.text('…')、刷新调 el.keyframe()
  · 指针交互优先由组件自带（P0-12）；若 P0 发现缺失手势则由 DeviceEmbed 宿主补发 el.tap/swipe
用户离开设备页/卸载画面组件 → IPC device:release-session（viewers 移除）；viewers 为空且无 AI 租约空闲 10 分钟（或点「关闭投屏」无租约时）→ session.stop()（子进程结束）
```

**T3 授权给 AI（device_request_target → grant → active）**

```
模型调用 device_request_target（R，POST /tools/device/target-requests）
  → 返回 awaiting_user；服务端插 agent_device_target_request(state=pending, expires_at=+5min)
渲染器在 /agent 会话页每 1.5s 轮询 GET /agent/conversations/{id}/device-target-requests?state=pending
  → 发现新 request_id → 自动弹 DevicePicker（本地 IPC device:list 拉设备；服务端 GET /agent/devices 拿 device_id/short_id 用来匹配）
用户选设备 + scope（observe/act）+ 首次勾选知情 → POST /agent/conversations/{id}/device-grants
  {device_id, scope, run_id, request_id}（同 request_id：幂等；事务内置 target_request fulfilled / 若用户取消则 POST /agent/device-target-requests/{id}/dismiss → cancelled）
服务端：feature/role/在线/硬禁区/单 act 互斥校验 → 插 grant state=pending, device_ack_pending=true
桌面主进程轮询 GET /agent/device-grants/pending（每 1.5s，仅本地开关开启时）
  → 看到 pending → 启动会话（若尚无；startPhoneBeam 或复用 T2 会话）→ POST /agent/device-grants/{id}/device-ack → active
  → 同时创建/复用一个隐藏截屏面（加载 session.embed；act/observe 都需要）
模型再调用 device_observe → R 命令入队 → 主进程 1s 轮询领取 → 轮询 session.health 确认出帧 → capturePage → receipt(截图)
  → 服务端存 asset + agent_device_snapshot → 工具结果消息附件带图 → 下一轮模型看到图
```

**T4 写类动作（逐张确认）**

```
模型调用 device_tap(x=0.52, y=0.38)（Kind=W）
服务端 runDeviceCommand：校验 grant active + scope=act + generation + 预算 + 硬禁区
  → 不执行；落一张待确认 action_card（tool_name='device_command'，绑定 approval_hash 与当前截图快照）
  → 返回预览（requires_confirmation=true, card_id, approval_hash, 参数摘要）给模型与对话流
用户在 DeviceActionCard 点「确认执行」
  → 服务端确认 card（本人、pending、hash 一致）→ 渲染器 POST /agent/device/commands {card_id, approval_hash, ...}
  → 服务端消费卡片（pending→executing）、插 command state=queued, deadline=now+15s
桌面轮询 GET /agent/device/commands/pending → 领取（CAS queued→dispatched）
  → WS 发 {"type":"tap","x":0.52,"y":0.38} → 等待 400ms 稳定 → 截屏面取后截图
  → POST /agent/device/commands/{id}/receipt {ok, result:{post_snapshot_sha256, ...}}
  → 服务端 state=succeeded，回写卡片结果与后截图缩略图
用户点「取消」→ 卡片 cancelled，不建命令；用户点「人工接管」→ revoke grant → 后续命令 403/409
```

---

## 4. 数据模型

### 4.1 表总览

| 表 | 作用 | 保留 |
|---|---|---|
| `agent_device` | 已发现设备注册表（按 用户 + 桌面设备 + 平台 + 外部 ID 唯一） | 用户删除/解绑前保留；离线只改 `online=false` |
| `agent_device_grant` | 会话级设备租约（observe / act） | 90 天后随会话清理；先查 `agent_conversation` 清理策略，保持一致 |
| `agent_device_command` | 观察/动作命令账本（与确认卡绑定） | 30 天（定时清理任务与 `agent_computer_command` 同策略；若后者无清理则同步其口径） |
| `agent_device_snapshot` | 观察/动作前后截图快照（关联既有 `asset` 表） | 7 天，到期清 asset 与行；对话消息若引用附件失败按既有 `[图片…已失效]` 文案降级（`agent_context.go:438`） |
| `agent_device_target_request` | `device_request_target` 产生的「请用户选设备」待处理请求（供渲染器轮询弹出 DevicePicker） | 终态（fulfilled/cancelled/expired）超 24h 删；pending 到期 5 分钟自动置 expired |

### 4.2 迁移 `00144_agent_device_connector.sql`（DDL 规范）

> 开工前先核当前最大迁移号（2026-12-17 为 `00143`）。若 `docs/44` 先占用 `00144`，取下一个空号并回写 §3.4/§16。Down 段必须有守卫：存在任何 `agent_device_command` 行时拒绝 DROP（防止误回滚丢审计）。

```sql
-- 00144_agent_device_connector.sql
-- D-233+（DEV-DC03）：安卓 / iOS 设备连接器环境。expand-only，回滚 = 关 flag + 回退代码。

CREATE TABLE IF NOT EXISTS agent_device (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  desktop_device_id uuid NOT NULL REFERENCES desktop_device(id) ON DELETE CASCADE,
  platform          text NOT NULL CHECK (platform IN ('android','ios')),
  external_id       text NOT NULL,                 -- adb serial 或 iOS UDID；不上送模型/UI，仅服务端与本机使用
  name              text NOT NULL DEFAULT '',
  os_version        text NOT NULL DEFAULT '',
  connection        text NOT NULL DEFAULT 'usb' CHECK (connection IN ('usb','wireless','unknown')),
  capabilities      jsonb NOT NULL DEFAULT '{}'::jsonb,
  online            boolean NOT NULL DEFAULT false,
  last_seen_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id, desktop_device_id, platform, external_id)
);
CREATE INDEX IF NOT EXISTS agent_device_owner_idx ON agent_device (workspace_id, user_id, online);

CREATE TABLE IF NOT EXISTS agent_device_grant (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id            uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  conversation_id    uuid NOT NULL REFERENCES agent_conversation(id) ON DELETE CASCADE,
  run_id             uuid,
  device_id          uuid NOT NULL REFERENCES agent_device(id) ON DELETE CASCADE,
  scope              text NOT NULL CHECK (scope IN ('observe','act')),
  state              text NOT NULL CHECK (state IN ('pending','active','revoking','revoked','expired')),
  generation         bigint NOT NULL DEFAULT 1,
  request_id         uuid NOT NULL,
  device_ack_pending boolean NOT NULL DEFAULT false,
  expires_at         timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, request_id)
);
-- 同一用户同时只允许 1 个活动（pending/active）的「可操作」租约
CREATE UNIQUE INDEX IF NOT EXISTS agent_device_grant_one_act
  ON agent_device_grant (user_id) WHERE state IN ('pending','active') AND scope = 'act';
CREATE INDEX IF NOT EXISTS agent_device_grant_conv_idx
  ON agent_device_grant (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_device_grant_device_idx
  ON agent_device_grant (device_id, state);

CREATE TABLE IF NOT EXISTS agent_device_command (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id             uuid NOT NULL REFERENCES agent_device_grant(id) ON DELETE CASCADE,
  workspace_id         uuid NOT NULL,
  user_id              uuid NOT NULL,
  conversation_id      uuid NOT NULL,
  run_id               uuid,
  request_id           uuid NOT NULL,
  card_id              uuid,
  approval_hash        text NOT NULL DEFAULT '',
  action_kind          text NOT NULL CHECK (action_kind IN ('observe','tap','swipe','scroll','text','key')),
  payload              jsonb NOT NULL,
  input_hash           text NOT NULL,
  state                text NOT NULL CHECK (state IN ('queued','dispatched','succeeded','failed','expired','cancelled')),
  requires_confirmation boolean NOT NULL DEFAULT false,
  generation           bigint NOT NULL DEFAULT 1,
  deadline_at          timestamptz NOT NULL,
  dispatched_at        timestamptz,
  result               jsonb,
  error_code           text NOT NULL DEFAULT '',
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (grant_id, request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_device_command_card_once
  ON agent_device_command (card_id) WHERE card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_device_command_pending_idx
  ON agent_device_command (state, created_at) WHERE state IN ('queued','dispatched');
CREATE INDEX IF NOT EXISTS agent_device_command_run_idx ON agent_device_command (run_id, created_at);

CREATE TABLE IF NOT EXISTS agent_device_snapshot (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL,
  user_id         uuid NOT NULL,
  conversation_id uuid NOT NULL,
  run_id          uuid,
  device_id       uuid NOT NULL,
  command_id      uuid,
  asset_id        uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  width           integer NOT NULL,
  height          integer NOT NULL,
  sha256          text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '7 days'
);
CREATE INDEX IF NOT EXISTS agent_device_snapshot_expiry_idx ON agent_device_snapshot (expires_at);

CREATE TABLE IF NOT EXISTS agent_device_target_request (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL,
  user_id         uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES agent_conversation(id) ON DELETE CASCADE,
  run_id          uuid,
  request_id      uuid NOT NULL,
  state           text NOT NULL CHECK (state IN ('pending','fulfilled','cancelled','expired')),
  fulfilled_grant_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '5 minutes',
  UNIQUE (conversation_id, request_id)
);
-- 同一会话同一时刻最多 1 条 pending 目标请求（新请求先把旧的置 expired）
CREATE UNIQUE INDEX IF NOT EXISTS agent_device_target_one_pending
  ON agent_device_target_request (conversation_id) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS agent_device_target_expiry_idx ON agent_device_target_request (expires_at) WHERE state = 'pending';
```

> 若实际 `asset` 表主键/命名与上表不同（开工时 `\d asset` 核对），以真实 schema 为准并在提交说明记录差异。

### 4.3 字段与脱敏口径

- `external_id`（Android serial / iOS UDID）只在服务端同步与设备注销时使用；**任何 API 响应、模型工具返回值、日志、审计 detail 中一律不得出现完整值**，对外只给 `short_id = sha256(platform + ':' + external_id)` 前 8 位 hex（如 `a1b2c3d4`）。
- `name` 最长 80 字符（来自设备名，截断清洗控制字符）；`os_version` 最长 40 字符。
- `agent_device.capabilities`（jsonb）由 sync 整体覆盖写入，固定形状 `{"ai_consent": boolean, "runtime_version": "0.1.2", "runtime_source": "bundled|override|env|missing"}`；服务端在创建租约与 `device_observe` 时读 `ai_consent`，为 false 即 403 `device_policy_denied`。
- 命令与审计中 `text` 不存全文：`payload` 保留原文仅供桌面执行（不返回给模型/渲染器列表），审计与日志只记 `text_len` 与 `sha256(text)` 前 12 位；`GET /agent/device/commands` 列表视图不回传 `payload.text`。
- `device_id` 是 `agent_device.id`（UUID），可用于模型工具入参（不是敏感信息）。
- 命令 `payload` 中的 `text` 属于动作内容，会进审计与模型上下文；**不得**在 payload 中存放任何凭据。桌面回执的截图不写回命令 JSON 的 `result` 明文 base64（`result` 只存 `snapshot_id / width / height / sha256 / duration_ms`），图片走 asset。

### 4.4 状态机

**租约 `agent_device_grant.state`**

```
pending ──(desktop device-ack)──▶ active ──(到期 expires_at / 用户停止 / 会话删除 / 换设备)──▶ revoked | expired
   │                                  │
   └─(超时 60s 未 ack / 用户取消)      └─(revoke 请求，桌面确认)──▶ revoking ──(device-ack revoke)──▶ revoked
        ─▶ revoked | expired
```

- `pending` 有效期 60 秒（插入时 `expires_at = now() + 60s`）；桌面 ack active 时把 `expires_at` 重置为 `now() + 30min`，到期置 `expired`（读时计算 + 清理任务落库；续期不做）；桌面收到后停止截屏面并释放 AI 占用。
- 租约查找规则（工具与确认卡共用）：**按 `conversation_id` 找 `state='active'` 的租约**（优先 `run_id` 等于当前 run；其次 `run_id IS NULL` 的会话级租约，即用户手动经 DevicePicker 授权时未绑定 run 的情况）。同一会话同时最多 1 个 active/pending 租约（新建时把该会话旧的 pending 置 expired）。
- 同一用户同一时刻只允许 1 个 `act` 租约（部分唯一索引）；`observe` 租约允许同一设备最多 1 个活动，同一用户最多 3 个活动。
- 同一设备同一时刻：若存在 `act` 租约，新租约（无论 scope）拒绝 `409 device_foreground_busy`。
- 人工接管 `POST /agent/device-grants/{id}/handoff`：直接把 `act/observe` 置 `revoking`（幂等），桌面 ack 后 `revoked`；之后 1.5s 内桌面关闭截屏面，画面仍在（若有显示面）但输入权归人。

**命令 `agent_device_command.state`**

```
queued ──(desktop claim/dispatch)──▶ dispatched ──▶ succeeded | failed
  │                                       └─(deadline 到)──▶ expired
  └─(deadline 前无人领取 / 租约 revoked / 用户取消)──▶ expired | cancelled
```

- `observe`：`requires_confirmation=false`，直接入 `queued`，deadline = 20s，等待预算 35s（沿用 `computerCommandWaitBudget = 35s`、轮询 200ms）。
- 写类：`requires_confirmation=true`，入队前必须带 `card_id + approval_hash`（`runDeviceCommand` 先落卡片返回预览；用户确认后 `createDeviceCommand` 以卡片凭证入队），deadline = 15s。
- `input_hash = sha256(action_kind + "." + canonicalJSON(payload))`（与 `computerInputHash` 同构）。
- `approval_hash = sha256(action_kind + "." + canonicalJSON(payload) + "." + generation)`（与 `computerApprovalHash` 同构）；卡片确认后换载荷/换代即失配 409。

### 4.5 不变量（应用层 + 守卫测试）

1. 每个写命令必有 `card_id`、`approval_hash` 非空、`requires_confirmation=true`；`agent_device_command_card_once` 保证一张卡只能用一次。
2. 不存在绕过 API 的「直接入队」路径：`createDeviceCommand` 只接受已由本人确认且 hash 匹配的卡片（`deviceCardConfirmed`）。
3. 模型可见的工具返回值必须经过 `deviceCommandModelProject` 剥离 `grant_id / card_id / approval_hash / request_id / device_id` 内部字段（保留 `device_name / platform / short_id` 与动作摘要）。
4. 跨工作区/跨用户访问一返回 404（`not_found`），不泄露存在性。
5. 所有状态迁移用 `UPDATE … WHERE state = 期望值` CAS，影响行数 0 即 409/404。
6. 同一会话最多 1 个 `pending/active` 租约（新建时旧 pending 置 expired）；同一会话最多 1 条 `pending` 目标请求（部分唯一索引 `agent_device_target_one_pending`）；`device_observe` 与创建租约都必须读到设备最新 `capabilities.ai_consent == true`。

### 4.6 回滚与清理

- 迁移 expand-only：只加表与索引；回滚 = 关闭 `device_connector` flag + 回退 N-1 代码。Down 段只在五张表均无命令记录时删表，否则 `RAISE EXCEPTION`。
- 清理任务（Go 启动周期任务，沿用现有清理任务挂点；若无现成挂点则随 `agent_device_*` 模块提供一个 1h 一次的 goroutine，只做 `DELETE … WHERE expires_at < now() LIMIT 500`）：
  - `agent_device_snapshot` 过期 → 删 asset 文件 + 行；
  - `agent_device_command` 终态超 30 天 → 删；
  - `agent_device_grant` 终态超 90 天 → 删；
  - `agent_device_target_request`：`pending` 且 `expires_at < now()` → 置 `expired`；终态超 24h → 删；
  - 离线超 30 天且无租约的 `agent_device` → 保持（方便用户回来认设备），由用户设置页「移除设备」显式删除。

---

## 5. 服务端接口契约（`/api/v1`）

所有响应沿用既有 `ok(w, …)` 包装与错误包装；权限沿用 `ident(r.Context())`、CSRF、workspace 隔离。桌面端调用（`/desktop/device-connectors/*`、`/agent/device-grants/pending`、`/agent/device/commands/pending|dispatch|receipt`）走桌面设备证明（`desktop_user_id + desktop_device_id`），用户端调用走登录会话。

### 5.1 端点总表

| 方法 | 路径 | 调用方 | 权限 | 说明 |
|---|---|---|---|---|
| POST | `/desktop/device-connectors/sync` | 桌面主进程 | 桌面证明 | 上报运行时与设备列表（upsert + 在线刷新） |
| GET | `/agent/devices` | 渲染器（选设备/设置） | owner/editor/viewer 只读本人 | 返回本人可见设备（不含 external_id） |
| GET | `/agent/device/capabilities` | 渲染器/AI 能力页 | 非 viewer？同 computer：`computerGuard`（viewer 与代访问 403） | 能力快照（available、reason、vision_required、device_state） |
| POST | `/agent/conversations/{id}/device-grants` | 渲染器（DevicePicker 提交） | 本人 owner/editor；viewer 403；代访问 403 | 新建租约（pending）；`request_id` 同时用于幂等与关闭对应 target_request |
| GET | `/agent/conversations/{id}/device-grants` | 渲染器（设备坞轮询） | 本人 | 列会话租约 |
| GET | `/agent/conversations/{id}/device-target-requests?state=pending` | 渲染器（会话打开时轮询，1.5s） | 本人 | 返回 `{requests:[{id,request_id,run_id,expires_at}]}`；有则自动弹 DevicePicker（同一 request_id 只弹一次） |
| POST | `/agent/device-target-requests/{id}/dismiss` | 渲染器（弹窗取消/Esc） | 本人 | pending→cancelled，幂等；`device_request_target` 工具结果据此告知模型「用户已取消」 |
| DELETE | `/agent/device-grants/{id}` | 渲染器（停止） | 本人 | 撤销租约（→revoking / 幂等） |
| POST | `/agent/device-grants/{id}/handoff` | 渲染器 | 本人 | 人工接管（同撤销语义，写审计 `device_handoff`） |
| GET | `/agent/device-grants/pending` | 桌面主进程 | 桌面证明 | 返回该桌面设备名下待 ack 的 grant（pending 与 revoking）；**仅此端点返回 `device.external_id`**（桌面需用它定位本机手机；渲染器端点一律不返回） |
| POST | `/agent/device-grants/{id}/device-ack` | 桌面主进程 | 桌面证明 | pending→active / revoking→revoked |
| POST | `/tools/device/devices` | 智能体运行循环（`device_list`） | 工具门 | 模型视角设备列表（与 GET `/agent/devices` 同数据，经模型投影） |
| POST | `/tools/device/target-requests` | 智能体运行循环（`device_request_target`） | 工具门 | 新建 pending 目标请求（5 分钟过期）；已有活动租约时直接返回租约摘要 |
| POST | `/tools/device/handoff` | 智能体运行循环（`device_request_handoff`） | 工具门 | 服务端按 `(conversation_id, run_id)` 找到活动租约 → 置 revoking（同人工接管），无活动租约返回 200 `noop` |
| POST | `/tools/device/commands` | 智能体运行循环（模型工具） | 工具门（feature + 角色 + 会话模式） | 模型入口：`observe` 直接入队并等待；W 只落确认卡返回预览 |
| POST | `/agent/device/commands` | 渲染器（确认卡确认后） | 本人 | 以 `card_id+approval_hash` 入队写命令 |
| POST | `/agent/device/cards/{card_id}/cancel` | 渲染器（确认卡点取消） | 本人 | 卡 `pending→cancelled`，不建命令；幂等；已消费卡 409 `device_approval_conflict` |
| GET | `/agent/device/commands/pending` | 桌面主进程 | 桌面证明 | 领取前的待执行列表（queued，未过期） |
| POST | `/agent/device/commands/{id}/dispatch` | 桌面主进程 | 桌面证明 | CAS queued→dispatched，返回 `payload` 与 grant 关键字段 |
| POST | `/agent/device/commands/{id}/receipt` | 桌面主进程 | 桌面证明 | 终态回执（succeeded/failed），observe 回执含截图 base64 |
| GET | `/agent/device/commands` | 渲染器 | 本人 | 列会话/运行命令（默认视图不含 payload/result 明文图） |
| GET | `/agent/device/snapshots/{id}` | 渲染器（卡片缩略图/详情） | 本人 | 私有读截图（校验 workspace+user+未过期），返回 `image/jpeg` |

> 设计参照：`agent.go:2149-2211` 的 computer 路由段与 `agent.go:2114-2138` 的 browser 能力/命令路由命名风格。

### 5.2 关键请求 / 响应示例

**① 同步设备（桌面 → 服务端）**

```http
POST /api/v1/desktop/device-connectors/sync
X-Ops-Desktop-Device-Id: <由既有桌面证明头解析，不在 body 传>
{
  "runtime": { "name": "phonebeam", "version": "0.1.2", "available": true, "source": "bundled", "ai_consent": true },
  "devices": [
    { "platform": "android", "external_id": "<android-serial>", "name": "ONEPLUS A6000", "state": "device", "connection": "usb", "os_version": "" },
    { "platform": "ios", "external_id": "<ios-udid>", "name": "iPhone 13", "state": "unpaired", "connection": "usb", "os_version": "" }
  ]
}
```
响应 `200 { "ok": true, "devices": 2, "server_time": "2026-12-17T02:00:00Z" }`。
服务端：对本桌面设备名下未出现在本次上报里的设备置 `online=false`；`state != "device"` 的也视为不可用（`online=false`），但保留行；单次上报 ≤ 20 台，超出 422。`external_id` 长度 1–128。

**② `GET /agent/devices` 响应**

```json
{ "devices": [
  { "id": "uuid", "platform": "android", "name": "ONEPLUS A6000", "short_id": "a1b2c3d4",
    "state": "device", "online": true, "connection": "usb", "desktop_online": true,
    "last_seen_at": "2026-12-17T02:00:00Z", "active_grant_id": "uuid|null", "active_grant_scope": "act|observe|null" }
] }
```

**③ 创建租约**

```http
POST /api/v1/agent/conversations/{id}/device-grants
{ "device_id": "uuid", "scope": "act", "run_id": "uuid|null", "request_id": "uuid" }
```
校验顺序（写进实现注释，测试逐条覆盖）：
1. `requireAgentFeature("device_connector")` → 409 `agent_feature_unavailable`；
2. `deviceGuard(id)`：代访问 403、viewer 403（同 `computerGuard`）；
3. 会话存在且属于本人工作区/本人 → 否则 404；
4. `request_id` 幂等：同会话同 `request_id` 返回原 grant（优先于忙碌检查）；
5. 设备属于本人且 `online=true` 且 `desktop_online`（最近同步 ≤ 20s）→ 否则 409 `device_offline`；
5b. 该设备最近一次 sync 的 `capabilities.ai_consent == true` → 否则 403 `device_policy_denied`；
6. 同用户已有活动 `act` 租约（含 pending）→ 409 `device_foreground_busy`；同设备已有任意活动租约 → 409 `device_foreground_busy`；
7. `scope=observe` 且用户已有 3 个活动 observe → 409 `device_budget_exceeded`；
8. 插入 `pending`、`device_ack_pending=true`、`expires_at=now()+60s`（ack active 时重置为 now()+30min）；若请求携带 `request_id` 命中 pending 的 `agent_device_target_request`，同事务置该请求 `fulfilled` + `fulfilled_grant_id`。

响应 `202 { "grant": { …grantView } }`。`grantView`：
```json
{ "id": "uuid", "conversation_id": "uuid", "run_id": "uuid", "device_id": "uuid",
  "device_name": "ONEPLUS A6000", "platform": "android", "short_id": "a1b2c3d4",
  "scope": "act", "state": "pending", "generation": 1, "device_ack_pending": true,
  "created_at": "…", "expires_at": "…" }
```

**④ 桌面待处理 / ack**

```
GET  /api/v1/agent/device-grants/pending
     → { "grants": [grantView…],
         "active_grants": [ { "id": "uuid", "conversation_id": "uuid", "scope": "act", "generation": 2, "expires_at": "…",
                              "device": { "external_id": "<android-serial>", "platform": "android", "name": "ONEPLUS A6000" } } ] }
POST /api/v1/agent/device-grants/{id}/device-ack
     { "ack": "active" | "revoked", "generation": 1, "error_code": "" }
```
- 桌面待处理端点（仅桌面证明）：
  - `grants` = 本桌面设备名下 `pending` / `revoking`（需 ack）；渲染器/模型可见端点一律不返回 `external_id`；
  - `active_grants` = 本桌面设备名下当前 `state='active'` 的全部租约（服务端读时把已到期的置 `expired` 后返回）。桌面每 1.5s 轮询时与本地会话集合做 diff：新出现 `pending` → 启动会话 → ack active；本地有而 `active_grants` 中消失的租约 → 销毁其截屏面、通知渲染器 `session-state`/`device-dock`（桌面端据此感知到期/撤销/接管）。
- `ack=active`：仅 `pending && generation 匹配` → `active, device_ack_pending=false, expires_at=now()+30min`；桌面在 ack 前必须已成功启动会话（失败则调 `ack=revoked` 并带 `error_code`）。
- `ack=revoked`：`revoking`（或 `pending`）→ `revoked`。
- generation 不匹配 → 409 `device_approval_conflict`。

**④-2 目标请求（`device_request_target` → DevicePicker）**

```http
POST /api/v1/tools/device/target-requests        (工具门调用；body 由工具门注入 conversation_id/run_id/request_id)
→ 200 { "status": "awaiting_user", "request_id": "uuid", "expires_at": "…", "hint": "已请求用户在本机选择手机；等待用户授权，不要重复调用 device_request_target。" }
```
- 服务端：若该 `run_id` 已有活动租约 → 200 `{ "status":"already_granted", "grant": grantView（投影） }`；否则把同会话旧 `pending` 目标请求置 `expired`，插入新行（5 分钟过期）。
- 渲染器在 `/agent` 会话页每 1.5s 轮询 `GET /api/v1/agent/conversations/{id}/device-target-requests?state=pending`；出现新 `request_id` → 打开 `DevicePicker`（本地已有记录只弹一次）。用户点「授权」→ 创建租约（同 `request_id`，事务内把目标请求置 `fulfilled` + `fulfilled_grant_id`）；用户取消/Esc → `POST /api/v1/agent/device-target-requests/{id}/dismiss` 置 `cancelled`。
- `device_request_target` 工具结果在下一轮由服务端补记「用户已授权 / 已取消」摘要（作为环境块一行：`上次目标请求：已授权（ONEPLUS A6000·可操作）/ 已取消 / 已过期`），模型不轮询、不猜测。

**⑤ 模型 `device_observe`（经 `/tools/device/commands`）**

请求（工具门自动注入，模型只填可选参数）：
```json
{ "action": "observe", "conversation_id": "uuid", "run_id": "uuid", "request_id": "uuid", "payload": { "note": "可选，≤80 字，说明想看什么" } }
```
服务端：按 §4.4 租约查找规则找当前会话的 active 租约（observe 或 act 皆可）→ 校验设备 `capabilities.ai_consent == true`（否则 403 `device_policy_denied`）→ 预算检查 → 插命令（requires_confirmation=false，deadline 20s）→ 同步等待桌面领取回执（≤35s，200ms 轮询）。
成功回执：`{ "ok": true, "snapshot_id": "uuid", "width": 324, "height": 720, "rotation": 0, "observed_at": "…", "device": { "name": "ONEPLUS A6000", "platform": "android", "short_id": "a1b2c3d4" } }`；同一工具结果消息附 1 个图片附件（截图，默认长边 720（540–1024），JPEG 质量 80，≤ 1.2 MB），下一轮模型调用以 `msg.Images` 形式发送（`agent_context.go:411-438` 机制，仅 `st.Vision=true` 且未超 `agentMaxImagesToModel=4` 时）。
失败/超时：409 `device_timeout` / `device_offline` 等，`requires_observation=true`。

**⑥ 模型写类工具（`device_tap` 等，经 `/tools/device/commands`）**

请求示例（`Fixed` 注入 `action=tap`，模型只给参数）：
```json
{ "action": "tap", "conversation_id": "uuid", "run_id": "uuid", "request_id": "uuid",
  "payload": { "x": 0.52, "y": 0.38, "reason": "点开「数据中心」入口（≤120 字，给用户看）" } }
```
服务端 `runDeviceCommand`（W 分支）：
1. 校验 `st.Vision == true`，否则 409 `device_model_no_vision`（「当前模型不能看图，无法在手机上安全操作，请更换支持看图的模型」）；
2. 校验租约：`scope=act`、active、generation 匹配，否则 409 `device_scope_denied` / `device_grant_missing`；
3. 参数白名单校验（§6.2）；硬禁区校验（§9.2）；
4. 预算：同一用户 10 分钟内设备命令（含 observe）> 60 → 429 `device_budget_exceeded`；
5. 取当前最新快照（若 60s 内无快照，则在同一请求内联一条辅助 observe 命令并等待（同 `device_observe` 等待逻辑，最多 8s））作为卡片预览缩略图；**预览取图失败（超时/离线）则不创建确认卡**，工具直接返回 409 `device_timeout` / `device_offline`，提示模型先调用 `device_observe` 确认画面；
6. 落 `action_card`（`tool_name='device_command'`，`title='手机操作确认'`，`status='pending'`），计算 `approval_hash`；把旧待确认卡过期（同租约同目标唯一开放卡）；**不插 command、不执行**；
7. 返回模型预览：`{ "requires_confirmation": true, "card_id": "…（模型侧投影为 action_id）", "summary": "在 ONEPLUS A6000 上点按 (52%, 38%)", "hint": "已生成确认卡片，等待用户逐张确认后执行；不要重复提交" }`。

**⑦ 用户确认后入队（渲染器 → 服务端）**

```http
POST /api/v1/agent/device/commands
{ "run_id": "uuid", "request_id": "uuid", "card_id": "uuid", "approval_hash": "…" }
```
- 服务端按 `card_id` 从自身存储取卡片绑定的 `grant_id`（渲染器**不传也不可见**）；校验卡片：存在、本人、`status='pending'`、`tool_name='device_command'`、`approval_hash` 一致 → 否则 409 `device_approval_conflict`；
- 校验租约 active、generation 与卡片绑定一致、scope=act、设备在线；
- 卡片 → `executing`（同一事务），插 command `queued`，`requires_confirmation=true`，deadline `now()+15s`；
- 返回 `202 { "command": deviceCommandView }`；同 `request_id` 幂等。
- **`deviceCommandView`**（`GET /agent/device/commands?conversation_id=…&limit=50` 同形，渲染器只读）：`{ id, card_id, grant_id, action_kind, state, summary(服务端模板), pre_snapshot_id, post_snapshot_id, error_code, error_message, result?:{duration_ms, post_snapshot_sha256}, created_at, updated_at }`；**不返回 `payload` 原文、`approval_hash`、`request_id`**。

**⑧ 桌面领取 / 派发 / 回执**

```
GET  /api/v1/agent/device/commands/pending        → { "commands": [ { id, grant_id, run_id, action_kind, payload, deadline_at, generation, device: {…} } ] }
POST /api/v1/agent/device/commands/{id}/dispatch  { "generation": 1 }
     → 200 { "command": { id, action_kind, payload, deadline_at, device_external_id, platform, device_id }, "grant": { id, scope, generation, conversation_id } }
POST /api/v1/agent/device/commands/{id}/receipt
     { "ok": true, "result": { "duration_ms": 412, "post_snapshot_sha256": "…" }, "screenshot_base64": "<仅 observe>", "width": 324, "height": 720, "error_code": "", "error_message": "" }
```
- `dispatch` 仅接受 `queued` 且未过期（过期置 `expired` 返回 409 `device_timeout`）；CAS 成功才返回 payload。
- `receipt` 仅接受 `dispatched`；`observe` 成功时必须带 `screenshot_base64`（服务端校验 JPEG/PNG 魔数、≤ 1.5 MB、长边 200–2048），落 asset + snapshot 后把 attachment 挂到本次工具调用对应的 tool 消息（同一 `run_id`，running 中）并唤醒等待中的 `/tools/device/commands` 同步等待。
- `receipt` 带 `error_code` 时命令 `failed`，卡片同步失败（带 `error_message`）。**任何失败都不自动重试。**

**⑨ 撤销 / 接管 / 列出 / 能力**

```
DELETE /api/v1/agent/device-grants/{id}          → 200 { "grant": { …state: "revoking" | "revoked" } }   // 幂等
POST   /api/v1/agent/device-grants/{id}/handoff  → 200 { "grant": { …state: "revoking" } }
GET    /api/v1/agent/conversations/{id}/device-grants → { "grants": [grantView…] }
GET    /api/v1/agent/device/capabilities → {
  "available": true, "reason": "",
  "device_state": "connected|none|unknown", "connected_devices": 1,
  "runtime_state": "ready|missing|unknown", "runtime_version": "0.1.2",
  "ai_consent": true, "vision_required": true, "model_vision_ok": true,
  "actions": ["observe","tap","swipe","scroll","text","key"],
  "limits": { "budget_window_seconds": 600, "budget_max_commands": 60, "grant_max_seconds": 1800, "observe_deadline_seconds": 20, "action_deadline_seconds": 15 }
}
```
- `available = 服务端 feature 开 && 角色 owner/editor && 本人有在线设备 && ai_consent && model_vision_ok`（任一不满足 `available=false` 且 `reason` 取对应错误码字符串，UI 按 §8.6 文案展示）。
- `runtime_state/runtime_version/ai_consent/connected_devices` 来自本人最近一次桌面 sync；从无 sync 则 `runtime_state="unknown", device_state="unknown"`。

### 5.3 错误码总表（与 `COMPUTER_ERROR_HINTS` 同风格，每个码独立中文提示）

| 错误码 | HTTP | 触发 | 中文提示（UI/模型） |
|---|---|---|---|
| `agent_feature_unavailable` | 409 | flag `device_connector` 关 | 设备连接器尚未启用，请联系管理员在智能体能力中打开。 |
| `device_not_found` | 404 | 设备/租约/命令/快照不存在或不属于本人 | 设备或记录不存在，可能已被移除。 |
| `device_offline` | 409 | 设备离线/桌面设备离线/未同步 | 手机未连接或已断开；请检查数据线、解锁屏幕并保持 USB 调试授权后重试。 |
| `device_unauthorized` | 409 | 设备状态 unauthorized/unpaired | 手机尚未授权此电脑：Android 请在手机上点「允许 USB 调试」，iPhone 请点「信任此电脑」。 |
| `device_grant_missing` | 409 | 当前 run 无活动租约 | 尚未授权任何手机；请先请用户选择设备。 |
| `device_foreground_busy` | 409 | 单 act 互斥/同设备有活动租约 | 已有设备正在被操作，请先停止它，再选择新的手机。 |
| `device_approval_conflict` | 409 | 卡片/审批 hash/代数不一致或已消费 | 这次操作的内容或授权版本已变化，请重新生成确认卡后再确认。 |
| `device_hard_forbidden` | 403 | 命中硬禁区（§9.2） | 该操作属于设备硬禁区（支付、密码、系统授权、发布等），任何情况下都不会自动执行；请人工处理。 |
| `device_scope_denied` | 403 | observe 租约下做写动作 / 非本人会话 | 当前授权只允许观察，不允许操作；请用户选择「允许操作」后重试。 |
| `device_policy_denied` | 403 | viewer、代访问、未开 AI 知情同意 | 当前身份或设置不允许使用设备连接器（观察者、代访问或未同意截图发送）。 |
| `device_model_no_vision` | 409 | 当前模型 `vision_ok != true` | 当前模型不能看图，无法在手机上操作；请切换支持看图的模型。 |
| `device_invalid_args` | 422 | 参数越界/多键/非法动作 | 请求参数不合法（坐标需 0–1、文本超长或含控制符等）。 |
| `device_budget_exceeded` | 429 | 10 分钟 60 条命令 / observe 租约超 3 个 | 操作次数已达上限（10 分钟 60 次），请稍后再试。 |
| `device_timeout` | 409 | 桌面未在 deadline / 35s 预算内回执 | 操作超时，无法确认是否已生效；请先人工核对手机画面，不要重复操作。 |
| `device_action_failed` | 409 | 桌面回执失败 | 动作没有达到预期结果；请重新观察后再决定。 |
| `device_action_not_supported` | 422 | 平台不支持该键（iOS rotate）或动作 | 这台手机不支持该操作（例如 iPhone 不支持程序化旋转）。 |
| `device_runtime_unavailable` | 409 | 内置手机组件（PhoneBeam 0.1.2）启动失败/被杀软拦截/高级路径覆盖无效 | 内置手机投屏组件未能启动（可能被系统安全软件拦截或在「设置 → 手机设备」被覆盖）。可在设置页「重新检测」或恢复默认路径后重试。 |
| `device_transport_error` | 502 | WS 发送失败、会话异常退出 | 本机投屏会话异常；请重试或重新连接手机。 |
| `device_internal` | 500 | 内部错误 | 设备连接器内部错误；请重新观察，仍失败时人工接管。 |

### 5.4 权限、隔离与审计

- **工作区隔离**：所有表带 `workspace_id`，查询必带 `workspace_id=$ AND user_id=$`；跨工作区一律 404（不返回业务正文）。
- **角色**：`deviceGuard` 照抄 `computerGuard`：`AdminOverride` → 403 `device_policy_denied`「代访问期间不能使用手机设备」；`viewer` → 403「观察者角色未开放手机设备控制」；只有 owner/editor 可建租约。设备列表 `GET /agent/devices` 允许 viewer 只读本人设备（不含操作按钮）。
- **审计**（沿用 `s.audit(ctx, action, objectType, id, status, detail)`）：
  `device_sync`（不逐次记，仅在设备首次出现/状态变化时）、`device_grant_create`、`device_grant_revoke`、`device_handoff`、`device_command_queued`、`device_command_confirmed`、`device_command_receipt`（含 action_kind、是否成功、error_code；不记 external_id 与截图内容）、`device_hard_forbidden`。
- **工具事件**：所有模型工具调用照既有 `agent_tool_events` 记账；`device_command` 卡片沿用现有 action card 表与清理。

---

## 6. 智能体工具与 AI 契约

### 6.1 领域与工具清单（domain = `device`）

| 工具名（模型可见） | Kind | 最小角色 | 路径 | Fixed action | 说明（给模型） |
|---|---|---|---|---|---|
| `device_list` | R | editor | POST `/tools/device/devices` | — | 列出本人已连接的真实手机（名称、平台、short_id、在线、是否已有授权）。 |
| `device_request_target` | R | editor | POST `/tools/device/target-requests` | — | 当前没有活动租约时，请用户在本机选择要交给 AI 的手机与权限范围；不要替用户猜测目标。 |
| `device_request_handoff` | R | editor | POST `/tools/device/handoff` | — | 请求人工接管：立即撤销 AI 对手机的授权，输入权归还用户。（无需传 grant_id，服务端取当前 run 的活动租约） |
| `device_observe` | R | editor | POST `/tools/device/commands` | `observe` | 读取手机当前屏幕截图（图片会进入你的上下文）与设备状态。每次写动作后都必须重新观察，失败/超时后不要自动重试。 |
| `device_tap` | **W** | editor | POST `/tools/device/commands` | `tap` | 点按屏幕归一化坐标 (x,y)，范围 0–1（左上角 0,0，右下角 1,1）。写类动作只生成确认卡，须用户逐张确认后执行。 |
| `device_swipe` | **W** | editor | POST `/tools/device/commands` | `swipe` | 从 (x1,y1) 滑到 (x2,y2)，`duration_ms` 120–1500。写类只生成确认卡。 |
| `device_scroll` | **W** | editor | POST `/tools/device/commands` | `scroll` | 在 (x,y) 处滚动，`dx/dy` 取 -1/0/1（dy=-1 向下看后面的内容）。写类只生成确认卡。 |
| `device_text` | **W** | editor | POST `/tools/device/commands` | `text` | 向当前焦点输入框输入文本（≤200 字；v1 若 P0 确认中文不可靠，则工具描述写明仅 ASCII）。写类只生成确认卡。 |
| `device_key` | **W** | editor | POST `/tools/device/commands` | `key` | 按键：`home|back|recents|power|volume_up|volume_down|mute|enter|delete|rotate|notifications|quick_settings|keyboard|wake|paste`。iPhone 不支持 `rotate`。写类只生成确认卡。 |

> 命名遵循 `agent_catalog.go:281` 的 `^[a-z][a-z0-9_]{2,63}$`，不含禁用词（all / publish / mass / batch 等，见 `agent_catalog.go:285-288`）。

### 6.2 参数 Schema（精确约束，服务端 + 桌面端双层校验）

| 工具 | payload JSON schema | 校验 |
|---|---|---|
| `observe` | `{"note"?: string(≤80)}` | 可选，仅备注 |
| `tap` | `{"x": number 0..1, "y": number 0..1, "reason"?: string(≤120)}` | 小数点后 ≤4 位；`reason` 进卡片给用户看 |
| `swipe` | `{"x1","y1","x2","y2": 0..1, "duration_ms": int 120..1500, "reason"?}` | 起点≠终点（距离 >0.01） |
| `scroll` | `{"x","y": 0..1, "dx": -1|0|1, "dy": -1|0|1, "reason"?}` | dx/dy 不能同时为 0 |
| `text` | `{"text": string 1..200, "reason"?: string(≤120)}` | 拒绝 C0/C1 控制符（保留 `\t\n\r`）；拒绝命中硬禁区正则（§9.2） |
| `key` | `{"name": enum(15 个键名), "repeat"?: int 1..3, "reason"?}` | iOS `rotate` → 422 `device_action_not_supported`（服务端按 grant 的 platform 判断）；`power` 仅单次 |

所有 payload 拒绝白名单之外的键（422 `device_invalid_args`）。

### 6.3 观察闭环与 vision 门控

1. **必须先 observe**：运行循环在设备环境块中写明「操作手机前先 `device_observe`；每次写动作确认并执行后重新 `device_observe`，不要凭记忆连续点按」。写类工具若当前 run 尚无成功 observe（或最近一次 observe 早于最近一次成功命令），服务端不阻断但返回结果附 `hint: "已生成确认卡；建议先观察最新画面"`（由用户看卡片缩略图兜底）。**真正阻断放在模型侧提示 + 卡片预览图**：卡片必须展示「生成卡片时的最新快照缩略图」，用户看到的就是 AI 即将点的位置。
2. **vision 必须**：`st.Vision == false` 时：
   - 环境块注明「当前模型不能看图，设备连接器不可用」；
   - `/tools/device/commands` 除 `device_request_target` / `device_list` / `device_request_handoff` 外全部返回 409 `device_model_no_vision`；
   - 能力投影 `model_vision_ok=false`，设备坞显示「当前模型不能看图」提示。
3. **截图规格**：默认最长边 720 px（可调 540–1024，宽高比不变）、JPEG 质量 80、≤ 1.2 MB；保留 `rotation` 已按显示方向摆正；截图记录 `width/height/sha256/observed_at`。
4. **不信任模型对屏幕的文字描述**：工具结果只给客观字段 + 图片；卡片摘要里的坐标来自 payload 由服务端生成，不让模型自由写摘要。

### 6.4 逐张确认（D-117，红线）

- 写类工具一次调用最多生成 **1 张** 确认卡；卡片内容绑定 `action_kind + canonical payload + generation`（`approval_hash`）。
- 卡片 `title='手机操作确认'`，正文摘要由服务端模板生成（例：`在 ONEPLUS A6000（Android）上点按屏幕 (52%, 38%)`、`输入文本：“测试标题”（8 个字）`）。
- 卡片确认请求只能由用户点「确认执行」发出（渲染器 `POST /agent/device/commands`），模型无法调用该端点（不在工具目录，工具门拒绝）。
- **禁止**：「全部确认」「批量确认」「自动确认」「连续确认 N 步」按钮、接口或工具参数；旧卡未关时同租约新写工具调用使旧卡过期（同 `agent_computer_commands.go:534` 先例）。
- 卡片过期时间 5 分钟；确认后卡片 `pending→executing`，执行完毕 `succeeded/failed`；用户「取消」→ `cancelled`。

### 6.5 系统提示与环境块增量

环境块（`agent_context.go` 拼装，≤ 2 行增量）：

```
设备连接器：已启用｜已连接 1 台（ONEPLUS A6000·Android）｜当前会话租约：无/观察中(至 14:32)/可操作(至 14:32，代数 2)｜模型看图：支持
```

规则区追加（仅当设备工具对模型可见时注入，约 220 字，保持简短）：

```
【真实手机操作规则】
1) 只能操作已由用户明确选择并授权的手机；没有租约时先调用 device_request_target 请用户选择，不得猜测设备。
2) 每次操作前先 device_observe 查看当前画面；执行后再 device_observe 确认结果。优先据截图判断，不要凭空假设页面。
3) 点按/滑动/输入/按键都是写类动作：工具只生成确认卡，由用户逐张确认；一次只提交一个动作，等待结果，不要重复提交同一个动作。
4) 永远不要尝试：支付/转账/输入银行卡与密码/验证码/锁屏解锁/系统授权弹窗（USB 调试、信任此电脑、描述文件）/退出或删除账号/恢复出厂/修改系统设置/最终发布、群发、发送评论或私信。遇到这些界面立即停止并请用户人工接管（device_request_handoff）。
5) 用户随时可能人工接管；收到 handoff 或授权撤销后停止全部设备工具调用。
```

### 6.6 硬禁区与平台红线（详见 §9.2）

- **协议层永不暴露**：原始 adb/Shell、应用安装卸载、文件读写、系统设置、账号管理、剪贴板读取、通知/通讯录读取——没有这些工具，模型无从调用。
- **服务端硬拒绝（403 `device_hard_forbidden`）**：
  - `device_text.text` 命中敏感模式：`支付密码|银行卡|卡号|验证码|校验码|身份证|恢复出厂|抹掉|退出 Apple ID|退出AppleID|Apple ID 密码|屏幕使用时间密码|锁屏密码`（不区分大小写；命中即拒绝并提示人工处理）；
  - `device_key.name = "power"` 的 `repeat > 1`（长按电源会触发关机/Siri 界面 → 仅允许单次）；
  - payload 含非白名单键、动作不在枚举（含 `shell`、`open_app`、`unlock` 等一律 422/403）。
- **业务红线（模型规则 + 卡片 + 用户视线 + 审计四层）**：支付、密码、验证码、系统授权、最终发布/群发/发送评论或私信、删除数据。坐标点击无法在服务端语义识别「这就是发布按钮」，因此**如实声明**：不宣称技术能自动识别全部高危按钮；依靠（a）系统提示词硬规则，（b）每步确认卡强制展示最新画面缩略图让用户亲眼确认点击位置与目的，（c）审计留痕，（d）人工接管随时可用。验收不得写成「已杜绝误点发布」。
- **锁屏**：不提供任何解锁动作；授权前 UI 提示用户先解锁；模型规则禁止尝试解锁；若截图显示锁屏，模型必须停止并请求人工接管。

### 6.7 预算、超时、失败与重试

| 项 | 值 |
|---|---|
| 命令预算 | 每用户 10 分钟 60 条（observe 与写命令都计入；复用 computer 的预算口径实现） |
| observe 同步等待 | deadline 20s；工具等待预算 35s，200ms 轮询 |
| 写命令 deadline | 15s（入队到桌面 dispatch+receipt） |
| 租约时长 | 30 分钟（到期自动 expired；桌面收到后停 AI 占用） |
| 重试 | 服务端与桌面都不自动重试；错误结果返回模型，提示「先重新 observe 或请求用户接管」；`unknown_outcome` 语义：回执超时/断线时命令置 `expired` 且卡片标「结果未知，请人工核对」，不重复执行 |
| 侧问会话（side_chat） | 与 computer 同口径：`agent_modes.go` 中 side 会话禁止 `device_request_target` 及全部 `device_*` 写类工具（`tool.Kind != toolR` 已拦 W；显式把 `device_request_target` 加入黑名单） |
| 子智能体 | 委派任务的 allowed_tools 不默认包含任何 `device_*`；如需包含，只允许 `device_list` / `device_observe`（R），不得委派写类（v1 直接禁止委派设备工具，避免绕过逐张确认） |

### 6.8 观察结果如何进入模型

- `device_observe` 同步返回时：服务端把截图上传为既有 `asset`（kind=image），插入 snapshot 行，并把该 asset 作为**附件**挂到本次工具结果消息（`agentInsertMessageTx` 的 `attachments` 参数，角色 `tool`）；运行循环下一轮组装消息时按 `agent_context.go:411-438` 的「own run 附件 + st.Vision + 每消息 ≤4 图」规则转成 `msg.Images` data URL 发给模型。
- 若下一轮仍没有触发模型图片注入（实现核对点）：在 `agentAttachToMessage` 的 `interface` 路径确认 tool 角色消息也走附件逻辑，并补一条 Go 测试 `TestDeviceObserveImageReachesModel`；不得把 base64 塞进工具结果文本。
- 历史轮次里旧的 observe 图片：按既有规则旧附件消息变文字占位（`[图片 …，已在先前发送]`），不再占用模型图片配额；模型需要最新画面时必须重新 `device_observe`。

---

## 7. 桌面端实施规格（Electron，Windows）

### 7.1 模块结构与 `DeviceTransport` 接口

```ts
// desktop/src/device-connector/types.ts
export type DevicePlatform = 'android' | 'ios'
export interface DeviceSummary {
  platform: DevicePlatform
  externalId: string          // 仅本机使用，不上送 UI 之外；上送服务端走 sync
  name: string
  state: 'device' | 'unauthorized' | 'unpaired' | 'offline' | 'unknown'
  connection: 'usb' | 'wireless' | 'unknown'
  osVersion?: string
}
export type DeviceInputAction =
  | { type: 'tap'; x: number; y: number }
  | { type: 'swipe'; x1: number; y1: number; x2: number; y2: number; duration_ms: number }
  | { type: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'key'; name: string }
  | { type: 'keyframe' }

export interface DeviceTransport {
  readonly name: 'phonebeam'
  runtimeStatus(): Promise<RuntimeStatus>            // exe 路径、版本、是否可用、许可说明
  listDevices(): Promise<DeviceSummary[]>            // 单次超时 6s；串行调用
  startSession(device: { platform: DevicePlatform; externalId: string }, opts: { maxSize?: number; fps?: number; bitRate?: number }): Promise<DeviceSessionInfo>
  stopSession(sessionId: string): Promise<void>
  onExit(sessionId: string, cb: (reason: string) => void): void
}
export interface DeviceSessionInfo {
  sessionId: string
  platform: DevicePlatform
  externalId: string
  deviceName: string
  port: number
  embedUrl: string    // http://127.0.0.1:<port>/?embed=1 —— iframe / 截屏面加载用（session.embed）
  wsUrl: string       // ws://127.0.0.1:<port>/ws —— <phone-beam ws> 与主进程 AI 指令 / 健康探测用（session.ws）
  healthUrl: string   // http://127.0.0.1:<port>/health（session.health）
  width?: number; height?: number; codec?: string; rotation?: number   // 来自 /health 或 <phone-beam> 的 ready 事件 config
}
```

- `PhoneBeamTransport` 是唯一实现（`phonebeam-transport.ts`）；`manager.ts` 只依赖 `DeviceTransport`，未来 scrcpy 适配器只换实现。
- **使用 pnpm 安装的 `phonebeam@0.1.2` 包（D-01/D-02）**：`phonebeam-transport.ts` 是全仓库唯一 `require('phonebeam')` 的地方，使用包里类型（`npm/index.d.ts`）的 `listPhoneDevices({exe})`、`startPhoneBeam(platform, options)`、`resolveExe(exe)`：
  ```ts
  // desktop/src/device-connector/phonebeam-transport.ts（示意）
  import { app } from 'electron'
  import { listPhoneDevices, startPhoneBeam, type PhoneBeamSession } from 'phonebeam'

  // 打包态：exe 被 forge asar.unpack 到 app.asar.unpacked，包内 resolveExe() 的相对路径找不到，必须显式传 exe
  const packagedExe = () => app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'phonebeam', 'npm', 'bin', 'phonebeam.exe')
    : undefined

  // 设备发现（外层 6s 超时包装；包自带函数无 timeout 参数）
  const { devices } = await withTimeout(listPhoneDevices({ exe: packagedExe() }), 6000, 'device_list_timeout')
  // 启动会话：不传 window/open（不弹 Chrome --app 窗口）；画质三参仅 Android 生效
  const session: PhoneBeamSession = await startPhoneBeam(platform, {
    exe: packagedExe(), serial: externalId, port: 0,
    maxSize: quality.maxSize, fps: quality.fps, bitRate: quality.bitRate,
  })
  // session.embed / session.ws / session.health / session.stop() / session.onEnded(cb) / session.child
  ```
- `startPhoneBeam` 失败时其 Promise 自带 reject（退出码 + stderr 尾部 20 行）；外层 25s 超时只用于 UI 提示，**超时后不立即重启**，先查 `/health` 与 `listPhoneDevices()` 避免重复拉起进程（包的包装函数在 ready 前不暴露 child，见 §12 风险）。
- **0.1.17 访问控制与单控制端租约（2026-12-24 实测）**：无 `--allow-origin` 时 `session.allowed_origins=[]`，`?embed=1` 同源页面与主进程无 Origin 的 WS 连接均放行；`/embed.js` 返回 200。`/ws` 存在单控制端租约：某连接 `acquire` 或隐式控制后其他连接控制会收到 `control_rejected`。OPS 主进程（`command-runner.ts` 与 `ipc/device.ts` 的回退输入发送器）在发送控制动作前先发 `{type:"takeover"}`；`command-runner` 同时监听 `control_rejected` 并把写类命令回执记为失败 `device_action_failed`，不再静默成功。未在 `startPhoneBeam` 传 `token`/`allowOrigins`（`component` 跨源模式未启用）。

### 7.2 运行时定位与环境自检

| 检查项 | 做法 | 返回 |
|---|---|---|
| PhoneBeam 运行时（pnpm 包） | 版本读 `desktop/node_modules/phonebeam/package.json` 的 `version`（期望 `0.1.17`）+ 二进制用包内 `resolveExe(options.exe)`（顺序：显式 `exe` → `PHONEBEAM_EXE` → 包内 `npm/bin/phonebeam.exe` → 源码 `target/` → PATH）；打包态 `exe` = `app.asar.unpacked/.../phonebeam.exe`；可选高级覆盖 `deviceConnector.exePath`（排最前） | `{ ok, path, version, source: 'bundled'|'override'|'env'|'missing', license: 'GPL-3.0-only', versionSupported: version==='0.1.17' }`；非 `0.1.17` 记 `versionSupported=false`（只读降级提示，§附录 A）；0.1.17 exe 自报 `phonebeam 0.1.17`，O-1 关闭 |
| Android ADB | `where adb` + `adb version`（超时 3s） | `{ ok, path, version }`；缺失时 UI 给安装指引链接，不自动下载安装 |
| Apple Mobile Device 服务 | Windows：查服务 `Apple Mobile Device Service`（`sc query "Apple Mobile Device Service"`）或 `%ProgramFiles%\Common Files\Apple\Mobile Device Support\` 存在 | `{ ok, detail }`；仅提示，不自动安装 iTunes |
| 设备列表 | `listPhoneDevices({exe})`（外层超时 6s，串行，失败退避 10s） | `DeviceSummary[]`；异常时保留包 reject message（stderr 尾部）给诊断 |
| 会话健康 | `GET session.health`（超时 2s） | 启动/断线/出帧判断用（codec、宽高、fps 计数等）；失败视为会话异常 |

- 所有外部命令统一超时 + 收集 stderr 尾部（最多 20 行、每行 200 字符）供自检展示，**不写入日志文件也不上报服务端**（避免设备 UDID/serial 泄漏）。

### 7.3 会话管理与监督

- `DeviceSessionRegistry`：key = `${platform}:${externalId}`；每设备最多 1 个会话；保存 `PhoneBeamSession` 引用与 `embedUrl/wsUrl/healthUrl/port`。
- **Viewer 引用计数与生命周期（渲染器与主进程的唯一契约）**：
  - `deviceStartSession(deviceKey)` **幂等**：已有同设备会话则复用并直接返回同一 `sessionId` 与 `embedUrl/wsUrl/healthUrl`，同时把 `viewers` 集合加入调用方 `windowId`（主进程用 `event.sender.id` 区分窗口/视图，不需要渲染器传 id）；`viewers` 是 `Set<webContentsId>`；
  - `deviceReleaseSession(sessionId)`：视图卸载（组件 unmount / 设备页离开 / 切换设备）时调用，把它自己的 `webContentsId` 从 `viewers` 移除并记 `lastReleasedAt`；
  - 渲染器进程崩溃/刷新（`webContents` destroyed / 导航）时主进程自动清除该 id（监听 `webContents.on('destroyed')`）；
  - 会话停止条件（任一）：`viewers` 为空且无 `pending/active` 租约且距 `lastReleasedAt` ≥ 10 分钟；`active_grants` diff 发现租约结束且 `viewers` 为空（立即）；用户显式「关闭投屏」；应用退出；设备离线超过 5s；
  - `deviceStopSession(sessionId)`：仅用户显式「关闭投屏」时调用；**存在该设备的 pending/active 租约时拒绝**，返回 `{ok:false, code:'device_grant_active', message:'AI 正在使用这台手机，请先停止或人工接管。'}`（防止误杀 AI 会话）；无租约时等同强制 stop（先 `session.stop()`，3s 后仍存活 `taskkill /PID <pid> /T /F`）并清空该会话 `viewers`；
  - 截屏面不计入 `viewers`，由租约生命周期单独管理（§7.5）。
- 会话启动（`startSession`）：调 `startPhoneBeam(platform, {exe, serial: externalId, port: 0, maxSize, fps, bitRate})` → 收到 `ready`（外层 25s 超时）→ 保存 `session.embed/ws/health`；`session.onEnded(reason => …)` 监听 `ended`；同时 `session.child.once('exit', (code) => …)` 兜底进程崩溃（`session.stop()` 主动停止时不触发重启）。
- 触发停止的条件（任一）：用户点「关闭投屏」（无 AI 租约时）；`viewers` 为空且无 pending/active 租约并空闲 10 分钟；`active_grants` 中该租约消失且 `viewers` 为空（租约 revoked/expired，立即）；应用退出；`listPhoneDevices` 显示已离线超过 5s。
- 断线自愈：`ended`/子进程退出时置 `state='disconnected'` 并广播给渲染器；若该会话属于 active grant → 下一条命令由执行器回执 `device_offline`；自动重启最多 2 次（延迟 1s、3s），仍失败则停止并提示用户重连数据线。
- 最大并发会话：3 个（超出拒绝 `device_budget_exceeded`）。
- 进程清理：`app.on('before-quit')` 与 `disposeApplicationResources` 里对所有会话调 `session.stop()`；3s 后仍存活则 `taskkill /PID <session.child.pid> /T /F`。

### 7.4 内嵌显示面（`renderer/lib/device-embed.ts` + `DeviceEmbed.tsx`）

**总体**：画面解码与显示完全交给 `phonebeam@0.1.17` 的官方内嵌能力（Shadow DOM 封装、WebCodecs 解码、尺寸/旋转自适应、指针手势），我们只写宿主封装与 Studio v7 外壳；默认**不自写** WebCodecs 解码器。

> **实测口径（P0-12 历史，2026-12-17）**：phonebeam@0.1.2 `/embed.js` 404、无独立 `<phone-beam>` 自定义元素，当时默认启用 iframe 后备方案。**2026-12-24 升级 0.1.17 实测**：`/embed.js` 返回 200、`?embed=1` 正常；但 renderer 页面与 `http://127.0.0.1:<port>` 跨源，0.1.17 的 `<phone-beam>` WS 握手需 `?token=` 或 `--allow-origin`，当前未接线，故 `embedMode` 仍默认 `iframe`（同源纯画面，无需 token）；`component` 保留可配置，启用前需补 token/Origin 接线并复测。

1. **脚本加载（按 origin 去重）**：
   - `session.embedUrl`（`http://127.0.0.1:<port>/?embed=1`）取 origin：`new URL(embedUrl).origin` → 脚本地址 `${origin}/embed.js`；
   - `device-embed.ts` 维护 `Map<origin, Promise<void>>`：插入 `<script src="${origin}/embed.js" async>`，`onload` resolve、`onerror` 或 8s 超时 reject（`embed_script_failed`）；同一 origin 只加载一次；不把 `embed.js` 引入 renderer bundle、不 `import` 其源码；
   - P0-13 验证开发态（Vite `:5173`）与打包态业务窗（forge 加载本地 renderer）都能加载；脚本来自 `http://127.0.0.1:<port>`，页面为本地应用页面，不涉及混合内容（若未来 renderer 改 https 需另评估）。
2. **元素创建与挂载（`DeviceEmbed.tsx`）**：
   ```ts
   const el = document.createElement('phone-beam') as PhoneBeamElement
   el.setAttribute('ws', session.wsUrl)        // 显式指定本次会话，避免与其它会话串线
   el.style.width = '100%'; el.style.height = '100%'; el.style.display = 'block'
   host.appendChild(el)
   el.addEventListener('ready', (e) => onReady(e.detail /* config */))
   el.addEventListener('stats', (e) => onStats(e.detail /* {fps, idle, decoded} */))
   el.addEventListener('ended', () => onEnded())
   el.addEventListener('error', (e) => onError(e))
   ```
   - 用 `document.createElement` 而非 JSX 自定义标签，规避 React 版本对自定义元素属性/事件绑定差异；
   - 卸载：移除监听 → `host.removeChild(el)` → 由 `useDeviceSession` 在组件卸载时调 IPC `deviceReleaseSession(sessionId)`；**不直接销毁会话**（会话生命周期归 `DeviceSessionRegistry`，§7.3）；
   - 容器尺寸：外层 `DeviceScreen` 决定宽高比与最大尺寸（舞台 400×840；设备坞宽 100% 最大 340，高不超过 `calc(100vh - 320px)`），`<phone-beam>` 自适应容器。
3. **状态桥接**：以 `el.status`（`{ready, state, fps, idle, decoded, frames, config, error}`）+ `stats` 事件为真源，派生 `DeviceControlBar` 的显示（`connecting/ready → 实时/静止`，`error/ended → 断开`）；`fps` 直接取 `stats.fps`。
4. **人工反控**：
   - 指针/滚轮/右键/键盘：优先由组件自带处理（README：触控、滚轮、右键返回与按键可用；P0-12 逐项实测单击/拖拽/滚轮/右键/Esc/Enter/Backspace）。若 P0 发现 Electron 下某手势未被组件接管，则 `DeviceEmbed` 在**宿主容器**上补事件并调组件方法：`el.tap(x, y)`、`el.swipe(x1,y1,x2,y2,ms)`、`el.send({type:'scroll',x,y,dx,dy})`、`el.key('back'|'enter'|'delete')`（坐标换算以组件画面内容区为基准 clamp 0..1）；
   - 自绘底部控制条（设备工作台/设备坞）按钮直接调组件方法：`el.key('home'|'back'|'recents'|'power'|'volume_up'|'volume_down'|'mute'|'rotate'|'notifications'|'quick_settings'|'keyboard'|'wake'|'paste')`、文本浮层 `el.text(str)`、刷新画面 `el.keyframe()`；iOS 隐藏 `mute/rotate/notifications/quick_settings`，显示 `keyboard/wake/paste`；
   - **AI 占用时**：`DeviceScreen` 在宿主最上层渲染遮罩（拦截指针事件），提示「AI 操作中 · 点击人工接管后可手动操作」；遮罩不作用于组件内部 DOM。
5. **后备方案（P0-12/13 不通过时启用）**：
   - 显示：`<iframe src={session.embedUrl} allow="fullscreen">`（`?embed=1` 纯画面、无 chrome、触控/滚轮/右键/按键可用）；
   - 状态：主进程每 1s 轮询 `session.health` → IPC 事件推给渲染器；
   - 控制条与文本：主进程经 `ws@8.23.1` 向 `session.ws` 发送 `{"type":"key"|"text"|"keyframe"}`，渲染器经 IPC `deviceSendInput(sessionId, action)` 发起（与 AI 执行器复用同一 `sendInput` 实现，白名单同样受限）；
   - 本方案写入 §7.4 实现备注，UI 不变。
6. **画质参数**：默认「均衡」`{ maxSize: 1280, fps: 60, bitRate: 8_000_000 }`；「流畅」`{960, 30, 4_000_000}`；「清晰」`{1600, 60, 12_000_000}`（`startPhoneBeam` 仅 Android 使用这三参；iOS 忽略，如实不显示画质对 iOS 的影响）。

### 7.5 截屏面（Capture Surface）

- 主进程为每个有 AI 租约（ack active 后）的会话创建/复用一个隐藏 `BrowserWindow`，**加载 `session.embed`（`?embed=1` 纯画面，官方内嵌页自己解码）**，不再自写解码页：
  ```ts
  new BrowserWindow({
    show: false, width: 540, height: 1170, useContentSize: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
                      backgroundThrottling: false }
  })
  win.loadURL(session.embedUrl)   // http://127.0.0.1:<port>/?embed=1
  ```
  窗口大小按 `session.health` 返回的 config 宽高（旋转后）等比缩到最长边 **720**（可调 540–1024，默认 720；越小越快越省 token）。
- 就绪/出帧判断：轮询 `GET session.health`（每 200ms，最多 8s），直到帧计数 `frames`/`decoded` 相比起算值连续增加 ≥2（字段名以 P0-5 实测为准；若 health 无计数则退化为 `capturePage()` 两次比对字节差异）；另等待 400ms 让画面稳定。
- 取图：`const image = await win.webContents.capturePage()` → `image.toJPEG(80)` → 校验大小 ≤ 1.5 MB；若 >1.5 MB 则降质 65 重试一次。返回 `{ jpeg: Buffer, width, height }`。
- 观察超时预算：从领取 observe 命令起 8s 出帧 + 400ms 稳定 = ≤ 9s 内回执（服务端 deadline 20s 富余）；超时回执 `device_timeout`（截图面未出帧）。
- 截屏面在租约 revoke/expired 或 30 分钟无命令后销毁（`win.destroy()`）。
- 该窗口 **只加载** 本机 `http://127.0.0.1:<port>/?embed=1`（phonebeam 自带页面），不加载任何远程页面、不开放 preload IPC、不注入 OPS 业务脚本；`will-navigate`/`setWindowOpenHandler` 一律拒绝外部导航。
- 手动截图（非 AI）：设置/工作台「截图」按钮复用同一截屏面能力 `captureForScreenshot(sessionId)` → 返回 PNG Buffer → 主进程 `dialog.showSaveDialog` 保存（不要求存在 AI 租约，临时创建、用完延时销毁）。

### 7.6 命令执行器（Command Runner）

主进程 `DeviceCommandRunner`：仅当本地开关开启且桌面已登录时启动轮询（每 1s；应用最小化/隐藏仍继续，因为 AI 任务可能在后台跑；页面关闭不影响，只要桌面端进程在）。

循环：
1. `GET /api/v1/agent/device/commands/pending`（经 `desktop-client.ts` 通道，带桌面设备证明）；
2. 对每条：`POST /agent/device/commands/{id}/dispatch {generation}` → 得到 `payload` 与设备 `external_id/platform`；
3. 确保该设备会话存在（没有则启动；启动失败 → `receipt ok=false error_code=device_runtime_unavailable|device_offline`）；
4. 执行：
   - `observe` → 调截屏面（§7.5）取 JPEG 帧 → `receipt { ok:true, result:{width,height,rotation,duration_ms}, screenshot_base64, width, height }`；
   - 写类 → 用 `ws@8.23.1` 直连 `session.ws`（短命或常驻连接池；**不经过 `<phone-beam>` 组件**）发送对应 JSON（`tap/swipe/scroll/text/key`）；等待 `duration_ms + 350ms` 稳定（tap/key/text 等 400ms，swipe 等 duration+300ms）；可选取后截图 sha256（截屏面）放入 `result.post_snapshot_sha256` → `receipt { ok:true, result }`；
5. 任何异常：`receipt { ok:false, error_code:'device_action_failed'|'device_timeout'|'device_transport_error', error_message: 截断 200 字 }`；**不重试**。
6. 若租约在 pending 队列里被 revoke：`POST /agent/device-grants/{id}/device-ack {ack:'revoked'}` 并销毁截屏面（若该会话无活跃租约且无显示面则停会话）。

实现约定：执行器与显示面/截屏面共用同一 phonebeam 本地 WS 服务（多客户端广播，P0-2 已验）；写操作期间不暂停显示面（用户就能在设备坞看到 AI 的动作）；若 P0-2 失败走 §7.4 后备方案。

### 7.7 本地设置项（`settings-view.ts`）

| key | 类型 | 默认 | 说明 |
|---|---|---|---|
| `deviceConnector.enabled` | boolean | false | 总开关（关 = 不发现不投屏不轮询） |
| `deviceConnector.exePath` | string | `''` | **高级覆盖**（可选）：非空时优先于 pnpm 包内置二进制（排障/换版本用）；正常留空用包内 `phonebeam.exe`（打包态自动使用 `app.asar.unpacked` 路径） |
| `deviceConnector.quality` | `'smooth'\|'balanced'\|'sharp'` | `'balanced'` | 画质预设（映射到 `startPhoneBeam` 的 `maxSize/fps/bitRate`，仅 Android 生效） |
| `deviceConnector.aiConsent` | boolean | false | **唯一的 AI 使用开关**：允许把手机画面截图发送给支持看图的模型（UI 文案「允许在 AI 对话中使用手机（观察截图会发送给所选模型）」；首次在 DevicePicker 勾选后写 true；关 = AI 不能 observe/操作，手工投屏不受影响） |
| `deviceConnector.pollWhileIdle` | boolean | false | 平时是否 10s 轮询发现（设备页打开时总是 2s） |
| `deviceConnector.embedMode` | `'component'\|'iframe'` | `'iframe'` | 画面承载方式：**默认 iframe（P0-12 实测：phonebeam@0.1.2 `/embed.js` 404、无独立 `<phone-beam>` 自定义元素）**；`'component'` 仅保留可配置（上游补出组件入口并复测 P0-12/13 后可切，UI 不变，§7.11.C）。实现默认值见 `desktop/src/device-connector/settings-store.ts` `defaultSettings()` |

设置面板改这些值时通过 IPC `device:set-settings` 持久化并即时生效（开关切换时启动/停止发现与会话）。

### 7.8 IPC 与 preload 固定意图（禁止通用透传）

`business-ui-preload.ts` 在 `window.opsDesktopUI` 上新增（全部 `ipcRenderer.invoke` 固定 channel，参数逐项校验，返回结构化 `{ok, ...}`，Web 端不存在该桥）：

| 方法 | 参数 | 返回 |
|---|---|---|
| `deviceGetSettings()` | — | `{ ok, settings: {enabled, exePath, quality, aiConsent, pollWhileIdle, embedMode} }`（不回传完整 externalId） |
| `deviceSetSettings(patch)` | 白名单键（上列 6 个） | `{ ok, settings }` 或 `{ ok:false, code, message }` |
| `deviceRuntimeStatus(force?)` | boolean | `{ ok, runtime:{ok,path,version,source,versionSupported,license,sourceUrl}, android:{ok,detail}, ios:{ok,detail}, devices: DeviceSummary[]（掩码，见 deviceList） }` |
| `deviceList()` | — | `{ ok, devices: Array<{ deviceKey, platform, name, maskedId, state, connection }> }`（`deviceKey = sha256(platform + ':' + externalId)` 前 16 位 hex，本机不透明键；`maskedId` = 同串 sha256 前 8 位 hex，与服务端 `short_id` 完全一致，用于和 `GET /agent/devices` 的 `short_id` 匹配；渲染器不拿完整 serial/UDID） |
| `deviceStartSession(deviceKey, opts?)` | 已存在的 deviceKey + 画质 | `{ ok, sessionId, embedUrl, wsUrl, healthUrl, platform, name }`（**幂等**：同设备复用同一 sessionId；并把调用方 webContents 计入该会话 `viewers`；渲染器用 `new URL(embedUrl).origin + '/embed.js'` 加载内嵌组件） |
| `deviceReleaseSession(sessionId)` | — | `{ ok }`（视图卸载/切设备时释放本窗口 viewer 引用；不杀进程，进程由 §7.3 规则回收） |
| `deviceStopSession(sessionId)` | — | `{ ok }` 或 `{ ok:false, code:'device_grant_active', message }`（仅「关闭投屏」按钮调用；有 AI 租约时拒绝，§7.3） |
| `deviceSessionState(sessionId)` | — | `{ ok, state:'connecting'\|'live'\|'disconnected'\|'ended', fps?, error? }`（主进程依据 `session.health` 汇总） |
| `deviceSendInput(sessionId, action)` | 白名单 action（`key`/`text`/`keyframe`/`tap`/`swipe`/`scroll`，同 §6.2 校验，`reason` 不需要） | `{ ok }` —— **仅后备方案（P0-12 失败）时启用**；正常路径渲染器直接调 `<phone-beam>` 组件方法 |
| `deviceOnSessionEvent(cb)` | 事件订阅 | 返回取消订阅函数（事件：`session-state`、`devices-changed`） |
| `deviceSaveScreenshot(sessionId)` | — | `{ ok, path }`（主进程截屏面 `capturePage().toPNG()` → `dialog.showSaveDialog`，默认名 `ops-device-<name>-YYYYMMDD-HHmmss.png`） |
| `devicePickRuntimeExe()` | — | `{ ok, path? }`（仅文件选择对话框，筛选 `phonebeam.exe`；写入 `exePath` 高级覆盖） |
| `deviceLocalAudit()` | — | `{ ok, entries: 最近 10 条本机执行摘要（时间/动作/成功/错误码） }`（不含截图与文本内容；主进程内存 ring buffer 保留最近 50 条，不落盘、不上报） |
| `deviceGetLicense()` | — | `{ ok, name:'PhoneBeam', version:'0.1.17', license:'GPL-3.0-only', sourceUrl, text(主进程读包内 LICENSE 全文，≤64KB), noticesPath }`（设置页「查看许可」与「关于 → 第三方许可」共用此接口渲染模态） |

**本地 IPC 错误码（`{ok:false, code, message}` 的 code 取值）**：`desktop_only`（Web 端或桥不存在）、`device_grant_active`（有 AI 租约时尝试关闭投屏）、`device_local_not_found`（deviceKey 未匹配到本机设备）、`device_session_not_found`、`device_list_timeout`、`device_start_timeout`、`device_invalid_args`、`device_internal`。主进程 handler 校验调用方 `event.senderFrame.url` 属于 OPS 业务窗主框架，否则拒绝 `device_invalid_args`（preload 不暴露 `ipcRenderer` 本身）。

> 渲染器发往服务端的请求（`POST /agent/device-grants` 等）需要 `device_id`（服务端 UUID）：`GET /agent/devices` 返回服务端 `id` + `short_id` + `name/platform`；DevicePicker 将服务端设备与本地 `deviceList()` 按 `(platform, short_id = sha256(platform+externalId).slice(0,8))` 匹配显示状态（在线、已授权）。本地会话仅用 `deviceKey`，两套 ID 不交叉。

### 7.9 与现有桌面模块的关系

- 不复用 `computer-worker`（UIA/PowerShell）与其 IPC；`computer_use` 关闭不影响设备连接器，反之亦然。
- 与 `platform-loop` / `platform-client` 并行运行，共享 `desktop-client.ts` 的桌面证明通道；新增的轮询在本地总开关关闭时不发任何请求。
- 桌面端设置窗原生页（`desktop/public/settings/settings.js`）不改；手机设备面板走渲染器的设置宿主（`DesktopSettingsContent.tsx` + `localPanel: 'devices'`），与 `Preferences`/`DesktopPolicy` 等既有设置页同一种渲染方式。若 `settings.js` 的 `embeddedPanel` 正则拦 `local/devices`（当前只匹配 4 个面板名），需在 `settings.js:42-46` 同步放行 `devices` 或让设置宿主对新面板走渲染器路由（实现时以设置宿主实际行为为准，验收两条路径都能打开）。

### 7.10 pnpm 安装、打包与运行时交付（D-01/D-02 落地细则）

**安装命令与锁文件**

```powershell
cd desktop
pnpm add phonebeam@0.1.17 --save-exact     # 写入 dependencies："phonebeam": "0.1.17"
# 提交：desktop/package.json + desktop/pnpm-lock.yaml（含 integrity）
```

- 必须在 `desktop/` 安装（不是 `renderer/`、不是仓库根）：`desktop/tsconfig.json` 为 `module: CommonJS` + `esModuleInterop`，`import { startPhoneBeam, listPhoneDevices } from 'phonebeam'` 可直接编译进 `.build/device-connector/phonebeam-transport.js`；
- `desktop/.npmrc` 已是 `node-linker=hoisted`，`node_modules/phonebeam/...` 以扁平结构存在，现有 `forge.config.cjs` 的 `ignore`（`/^\/node_modules\/\.pnpm(\/|$)/`）不会影响它；`pnpm-workspace.yaml` 的 `onlyBuiltDependencies` 不需要加 `phonebeam`（实读其 `scripts` 只有 `prepack`，安装期不执行）；
- 不允许 `pnpm add phonebeam`（会写 `^` 范围符）；升级版本必须改本文 §2.1/§2.5/§16 并重跑 P0-11～13；2026-12-24 已按 owner 指示由 0.1.2 精确升级至 0.1.17。

**`desktop/forge.config.cjs` 变更（打包解包）**

```js
packagerConfig: {
  // 实测（@electron/asar 4.3.4 + Windows）：unpack 通配对绝对路径（反斜杠）做 minimatch，
  // 不带前导 `**/` 的 'node_modules/phonebeam/**' 不匹配；必须写 '**/node_modules/phonebeam/**'
  // 才能解包到 app.asar.unpacked/（与 desktop/forge.config.cjs 实际口径一致）。
  asar: { unpack: '**/node_modules/phonebeam/**' },   // 原 asar: true
  executableName: 'OPS Desktop',
  extraResource: ['renderer'],
  ignore: [ /* 现有 ignore 数组保持不变；不要排除 node_modules/phonebeam */ ],
}
```

- 产物预期：`desktop/out/OPS Desktop-win32-x64/resources/app.asar.unpacked/node_modules/phonebeam/npm/bin/phonebeam.exe` 与 `.../npm/index.js`、`LICENSE`、`package.json`；
- 主进程打包态 exe 路径：`join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'phonebeam', 'npm', 'bin', 'phonebeam.exe')`（§7.1 `packagedExe()`）；`startPhoneBeam`/`listPhoneDevices` 一律传 `{ exe: packagedExe() }`；
- 实测口径（P0-11，2026-12-17）：`**/node_modules/phonebeam/**` 通配在 @electron/asar 4.3.4 + Windows 解包成功，解包目录 exe 存在且随包=开发态 SHA-256 一致、LICENSE 随包（`docs/42-evidence/DEV-DC00/08-verify-package.txt`、`08b-packaged-tree.txt`）。若后续 packager/asar 版本回归导致通配失效，备选：`extraResource` 增加 `node_modules/phonebeam`（复制到 `resources/phonebeam`）并让 `packagedExe()` 指向 `resources/phonebeam/npm/bin/phonebeam.exe`，同时 `ignore` 排除 `/node_modules/phonebeam`；复测后回写本节。

**打包自检命令（写进 `desktop/scripts/verify-package.cjs` 或 P0-11 手工步骤）**

```powershell
cd desktop; pnpm package
# 1) 检查 unpacked 目录存在 exe 且 hash 与 node_modules 一致
Get-FileHash 'out\OPS Desktop-win32-x64\resources\app.asar.unpacked\node_modules\phonebeam\npm\bin\phonebeam.exe'
# 2) 启动打包后的 OPS Desktop（out\OPS Desktop-win32-x64\OPS Desktop.exe）连接真机验证 list/投屏/输入
```

**运行时与许可展示**（设置 → 手机设备 卡片 2 / 关于页）：
「PhoneBeam 0.1.17 · 第三方开源运行时 · GPL-3.0-only · 随 OPS 分发 · [查看 LICENSE] [源码仓库]」；链接指向本地 `LICENSE` 文本视图（来自 `node_modules/phonebeam/LICENSE` 复制进关于页资源或运行时读取）与外链仓库地址；README 说明 OPS 未修改 PhoneBeam。

### 7.11 轮询节奏、桌面通道函数与降级开关（实现对照表）

**A. 轮询与事件节奏（全部按此表实现，避免各处自定间隔）**

| 执行方 | 任务 | 通道 / 接口 | 间隔 | 启停条件 |
|---|---|---|---|---|
| 主进程 `manager.ts` | 设备发现 + 同步 | `PhoneBeamTransport.listDevices()` → 有变化才 `POST /desktop/device-connectors/sync`；另每 **8s** 心跳重报缓存快照（保活服务端「最近 sync ≤20s」在线窗口，DEV-DC06 D-6） | 活跃 2s / 空闲 10s（`pollWhileIdle=false` 时空闲不轮询）；心跳固定 8s | 本地 `enabled=true`；「活跃」= 最近 60s 内渲染器调用过 `deviceList/deviceRuntimeStatus/deviceStartSession` |
| 主进程 `manager.ts` | 待 ack 租约 + 活跃租约对账 | `GET /agent/device-grants/pending` → 新 pending 起会话并 `POST …/device-ack`；`active_grants` 与本地集合 diff，消失的租约销毁截屏面并推送事件 | 1.5s | 本地 `enabled=true` 且桌面已登录；失败指数退避到 10s，恢复即回落 |
| 主进程 `command-runner.ts` | 待执行命令 | `GET /agent/device/commands/pending` → `dispatch` → 执行 → `receipt` | 1s（串行，单次最多领取 1 条；有命令时处理完立刻下一轮） | 同上；收到 `device_connector` 409 时退避 30s |
| 主进程 `capture-surface.ts` | 出帧判定 | `GET session.health` | 200ms，上限 8s | 仅 observe / 截图期间 |
| 渲染器会话页 | 目标请求 | `GET /agent/conversations/{id}/device-target-requests?state=pending` | 1.5s | 会话页打开且本地 `aiConsent=true` |
| 渲染器设备坞 | 租约 | `GET /agent/conversations/{id}/device-grants` | 1.5s | 设备坞打开或最近 30s 有活动 |
| 渲染器设备坞/卡片 | 命令状态 | `GET /agent/device/commands?conversation_id=…` | 1s | 存在 queued/dispatched 命令或 executing 卡片时；否则停 |
| 渲染器 | 能力投影 | `GET /agent/device/capabilities` | 打开时 + 租约/模型变化时各 1 次 | — |
| 主进程 → 渲染器 | 会话事件推送 | IPC `device:on-session-event`（`session-state`、`devices-changed`、`runtime-changed`） | 事件驱动 | 渲染器订阅期间 |
| `<phone-beam>` | 状态 / 帧率 | `stats` 事件（1 次/秒）+ `el.status` | 事件驱动 | 组件挂载期间；stats 3s 未更新视为卡顿，状态条显示「画面卡顿」并提示点刷新（`el.keyframe()`） |

**B. 桌面通道 `desktop/src/client/device.ts`（在既有 `desktop-client.ts` 之上封装，全部走桌面设备证明）**

```ts
export const syncDeviceConnectors = (body: DeviceSyncBody) => desktopPost('/api/v1/desktop/device-connectors/sync', body)
export const listPendingDeviceGrants = () => desktopGet('/api/v1/agent/device-grants/pending')
export const ackDeviceGrant = (id: string, ack: 'active' | 'revoked', generation: number, errorCode = '') =>
  desktopPost(`/api/v1/agent/device-grants/${id}/device-ack`, { ack, generation, error_code: errorCode })
export const listPendingDeviceCommands = () => desktopGet('/api/v1/agent/device/commands/pending')
export const dispatchDeviceCommand = (id: string, generation: number) =>
  desktopPost(`/api/v1/agent/device/commands/${id}/dispatch`, { generation })
export const postDeviceCommandReceipt = (id: string, body: DeviceReceiptBody) =>
  desktopPost(`/api/v1/agent/device/commands/${id}/receipt`, body)
```

（`desktopGet/desktopPost` 为 `desktop-client.ts` 既有封装名，以实际导出为准；若形状不同，按既有函数改名，URL 与 body 字段不变。）

**C. 降级开关 `deviceConnector.embedMode`（本地设置，默认 `'iframe'`，P0-12 实测决定）**

| 值 | 含义 | 行为 |
|---|---|---|
| `'iframe'`（默认） | `session.embed` iframe 兜底 | `DeviceScreen` 渲染 `<iframe src={embedUrl} allow="fullscreen">`；状态改为主进程 1s 轮询 `session.health` 经 `deviceSessionState(sessionId)` 取；控制条/文本走 `deviceSendInput(sessionId, action)` → 主进程 WS 发送；UI 布局、文案、`data-testid` 完全不变 |
| `'component'`（保留可配置） | 官方 `<phone-beam>` | `DeviceEmbed` 动态加载 `/embed.js` 并挂元素；脚本加载失败时画面区显示「画面组件加载失败…」+ [重试]，**不自动切 iframe**。仅当上游补出独立组件入口并复测 P0-12/13 通过后，才把默认值切到 `'component'` 并在 §2.8 记录 |

`deviceGetSettings()` 返回体增加 `embedMode`；当前 P0 结论已启用 `'iframe'`，`DeviceEmbed` 单测与 E2E 以 `'iframe'` 断言为准并在测试文件头注明原因。

---

## 8. 前端 UI 规格（Studio v7）

### 8.1 总原则（硬约束）

1. **不改 Shell**：不加第 11 个左侧导航项、不改 `nav / desktopNavGroups / mobileNav / mobileMoreGroups`、不动 `g02-structure-guard` 的 Shell 基线；设备入口全部在 `/agent` 内部、设置窗、命令面板。
2. **全部消费 Studio v7 Token**（`renderer/styles/desktop-creative.css` / `desktop-agent-v2.css`）：`--ops-canvas / --ops-surface / --ops-subtle / --ops-rail / --ops-text / --ops-muted / --ops-border / --ops-accent / --ops-accent-soft / --ops-primary / --ops-success / --ops-confirm / --ops-danger / --shadow-card / --shadow-pop`。**禁止**字面量紫色、糖果色、硬编码白底黑字；画面容器底为设备黑（见 §8.4），随主题不变。
3. **字号 ≥ 12px**（`desktop-agent-v2.css` 现有约束）；正文 13px、说明 12px、标题 14–15px semibold。
4. **桌面端专属**：Web 端（非 Electron）设置里不显示「手机设备」入口；直接访问 URL 显示空态说明「手机设备连接器仅在 OPS 桌面端可用」并提供下载桌面端链接；不画假按钮。
5. **如实状态**：设备离线/运行时缺失/flag 关/模型不能看图都显示真实原因与下一步，不做假在线、假帧率。
6. **逐张确认**：所有确认 UI 只出现「确认执行 / 取消」，绝不出现「全部确认 / 批量确认 / 自动执行」。
7. **内嵌组件边界**：画面本体由官方 `<phone-beam>`（Shadow DOM）渲染，**不穿透改其内部样式**；我们的圆角/边框/阴影/遮罩全部做在宿主容器 `DeviceScreen` 上（§8.3.B），控制条仍是自绘 Studio v7 组件、通过 `el.key()/el.text()/el.keyframe()` 驱动。组件加载中显示骨架脉冲，失败显示「画面组件加载失败」+ 重连（不用假 canvas 顶替）。

### 8.2 入口与信息架构

| 入口 | 位置 | 去向 |
|---|---|---|
| AI 对话工具栏「手机设备」按钮（`data-testid="agent-device-toggle"`） | `/agent` 顶栏 `#agent-toolbar-slot`（既有插槽），`Smartphone` 图标，在线设备时右上角 6px 绿点 | 打开/收起右侧设备坞 `DeviceDock` |
| 设备工作台 | 设备坞头部「打开设备工作台 ↗」；命令面板「手机设备」；直链 `/agent/devices` | 全屏工具页（在 `/agent` 路由族内） |
| 设置 → 本机客户端 → 手机设备 | 桌面设置窗左侧 `SETTINGS_GROUP_ORDER` 的「本机客户端」组，`settingsEntries` 新增条目 | `/settings/local/devices` |
| 设备选择弹窗 | `device_request_target` 工具执行后自动弹出；或设备坞空态点「选择设备」 | `DevicePicker`（模态） |
| 手机操作确认卡 | `/agent` 对话流（ActionCards 新分支） | 文内卡片 |

### 8.3 逐屏规格（含 ASCII 线框与文案）

> 下文线框按 1440×900 桌面窗绘制；所有 `data-testid` 为 E2E 契约，不得改名。

#### A. 设置 → 本机客户端 → 手机设备（`/settings/local/devices`，`renderer/pages/settings/LocalDevices.tsx`）

布局：设置窗内容区（窄列 760px，居中，`--ops-canvas` 底），5 张 `--ops-surface` 卡片，间距 16px，圆角 16px，`--shadow-card`。

```
┌──────────────────────────────────────────────────────────────────────────┐
│ 手机设备                                                        [重新检测] │
│ 通过 USB 将 Android 或 iPhone 连接到这台电脑，在 OPS 内查看真实画面，       │
│ 并在你逐张确认的前提下交给 AI 操作。画面与指令只在本机流转。                │
├──────────────────────────────────────────────────────────────────────────┤
│ 1 环境自检                                                              │
│   ● PhoneBeam 运行时    0.1.17 · 已随 OPS 安装（GPL-3.0-only）  [查看许可] │
│                         [高级：覆盖运行时路径…]                         │
│   ● Android ADB         1.0.41 未检测到            [查看安装指引]        │
│   ● Apple Mobile Device 服务   已安装（运行中）                          │
│   └ 说明：PhoneBeam 为第三方开源运行时（GPL-3.0-only，随 OPS 分发），     │
│      OPS 未修改其代码；[源码仓库] [许可证全文]。                          │
├──────────────────────────────────────────────────────────────────────────┤
│ 2 运行时与画质                                                          │
│   自动发现已连接设备   [●━━ 开]                                         │
│   默认画质（Android 生效） ( ) 流畅 960p/30fps (●) 均衡 1280p/60fps       │
│                            ( ) 清晰 1600p/60fps                          │
├──────────────────────────────────────────────────────────────────────────┤
│ 3 已连接设备                                             [刷新]          │
│   [📱] ONEPLUS A6000   Android · a1b2c3d4    ● 已连接    [开始投屏]       │
│   [📱] iPhone 13       iOS · 9f8e7d6c        ○ 未授权    [查看指引]       │
│   （空态：把手机用数据线连到电脑 → 解锁并在手机上允许调试/信任 → 点刷新）  │
├──────────────────────────────────────────────────────────────────────────┤
│ 4 AI 操作权限                                                           │
│   允许在 AI 对话中使用手机（观察截图会发送给所选模型）   [ 关 ]  （默认关）│
│   提示：每次点击/滑动/输入仍需你在对话中逐张确认；支付、密码、系统授权、    │
│   发布等操作 AI 永远不会自动执行。                                       │
├──────────────────────────────────────────────────────────────────────────┤
│ 5 最近设备操作（最近 10 条，本机记录）       时间 / 设备 / 动作 / 结果     │
└──────────────────────────────────────────────────────────────────────────┘
```

- 状态点颜色：通过 `--ops-success`，缺失/未授权 `--ops-confirm`，错误 `--ops-danger`，未检测 `--ops-muted`。
- 每张卡右上角可折叠（默认展开前 3 张，4–5 折叠）；折叠态保留标题 + 一行摘要。
- 交互：`重新检测` 调 `deviceRuntimeStatus(true)`（强制不走缓存，运行 `list --json` ≤6s，按钮 loading 文案「检测中…」）；`开始投屏` → 调 `deviceStartSession` 后跳 `/agent/devices?device=<deviceKey>`；`高级：覆盖运行时路径…` → `devicePickRuntimeExe()`（仅排障用，选择后显示「恢复默认」按钮清除 `exePath`）；`自动发现已连接设备` 开关 = `deviceConnector.enabled`；`允许在 AI 对话中使用手机…` 开关 = `deviceConnector.aiConsent`；`查看安装指引` 打开模态（Android 4 步 / iOS 4 步，纯文字，不自动安装，不自动执行任何设备端设置命令——adb 授权与 iOS 开发者模式均由用户手动完成）。服务端 flag `device_connector` 关时：卡片 2 开关禁用并显示一行「服务端未启用 device_connector」，卡片 4 同置灰。
- `data-testid`：`local-devices-page`、`device-runtime-status`、`device-adb-status`、`device-ios-service-status`、`device-enabled-toggle`、`device-ai-consent-toggle`、`device-quality-balanced`、`device-row-<short_id>`、`device-start-<short_id>`、`device-refresh`。

#### B. 设备工作台（`/agent/devices`，`renderer/pages/agent/Devices.tsx`）

路由挂在 `/agent` 路由族（`renderer/App.tsx:647-648` 附近新增 `agent/devices`），复用 `/agent` 的 fullBleed 壳；顶栏保持「返回工作台 / 返回 AI 对话」；不出现左侧业务导航改动。

```
┌ 设备工作台 ──────────────────────────────────────────────────── [返回 AI 对话] ┐
│┌ 设备列表 248px ─┐┌────────────── 画面舞台 flex ─────────────────┐┌ 会话信息 300px ┐│
││ [刷新]          ││  ┌─────────────────────────────────────────┐ ││ ONEPLUS A6000  ││
││ ● ONEPLUS A6000 ││  │  ├──────── 圆角手机画面 最大 400×840 ────┤ ││ Android · 1280 ││
││   Android       ││  │  │                                       │ ││ ● 实时 42fps   ││
││   a1b2c3d4      ││  │  │      (内嵌 <phone-beam> 实时画面)     │ ││ 分辨率 720×1600││
││ ───────────     ││  │  │                                       │ ││ 方向 竖屏+      ││
││ ○ iPhone 13     ││  │  └───────────────────────────────────────┘ ││                ││
││   iOS · 未授权  ││  │   [主页][返回][多任务] │ [音量−][音量+][静音] ││ 快捷键         ││
││                 ││  │   [通知栏][快捷设置][旋转] │ [文本][截图][全屏] ││ 左键 点按      ││
││                 ││  └─────────────────────────────────────────┘ ││ 拖拽 滑动      ││
││ [在 AI 对话中使用]││                                            ││ 右键/Esc 返回  ││
│└─────────────────┘└────────────────────────────────────────────────┘│ 滚轮 滚动      ││
│                                                                     │ [请 AI 操作此机]││
│                                                                     └────────────────┘│
└────────────────────────────────────────────────────────────────────────────────────┘
```

- **左栏（248px，`--ops-surface` 卡片，圆角 16px）**：标题「设备列表」+ 刷新图标按钮；每行：平台图标（`Smartphone` 20px）+ 设备名（13px semibold，截断）+ 第二行 `Android · a1b2c3d4`（12px `--ops-muted`）+ 状态点与文字（已连接 `--ops-success` / 已授权调试中 `--ops-success` / 未授权 `--ops-confirm` / 离线 `--ops-muted`）；选中行底色 `--ops-accent-soft` + 左侧 3px `--ops-accent` 指示。底部按钮「在 AI 对话中使用」跳 `/agent?device=<short_id>`（AI 页打开设备坞并预选该设备，`short_id` 来自服务端设备列表，与本地 `maskedId` 一致，不把本机 `deviceKey` 暴露进 URL）。
- **中栏（舞台）**：背景 `--ops-subtle`，圆角 20px；顶部一行小字状态胶囊（设备名 · 平台 · 分辨率 · fps · 连接态）；画面容器按设备宽高比自适应，**最大 400×840，居中**，外层 `.device-screen-shell` 负责 `border-radius: 22px`、`border: 1px solid var(--ops-border)`、`box-shadow: var(--shadow-card)`、`overflow: hidden`、内底 `#0B0F17`（设备黑，双主题一致）；容器内挂 `<DeviceEmbed>`（`<phone-beam>` 自适应铺满，内部 14px 圆角由组件自带，不穿透改其 Shadow DOM）；画面外四角留白 ≥24px；无画面时占位（加载中骨架脉冲 / 组件加载失败重试 / 未授权指引 / 空态）。
- **底部悬浮控制条**（相对舞台底部居中，距底 16px，高 44px，胶囊 `--ops-surface` + `--shadow-pop`，按钮 32×32 圆角 10px，hover `--ops-subtle`；按平台显隐：iOS 隐藏 静音/旋转/通知栏/快捷设置，显示 唤醒/粘贴/键盘；Android 全显示）：分组见线框，分隔线 1px `--ops-border` 高 20px；按钮调用 `DeviceEmbed` 暴露的方法（`el.key('home'|'back'|'recents'|'volume_up'|…|'paste')`、`el.keyframe()`，文本走 `DeviceTextInput`→`el.text()`，截图走 IPC `deviceSaveScreenshot`）；危险/高影响键（电源）hover 时提示「将打开电源菜单」；每个按钮 `aria-label` + tooltip。
- **右栏（300px，`--ops-surface` 卡片）**：设备名（15px semibold）、平台徽标、状态行（实时/静止/重连中/已断开 + fps，取自 `el.status`/`stats` 事件）、分辨率、方向、会话信息（codec 简写、端口不显示）；快捷键表（12px）；次按钮「关闭投屏」（描边，`device-stop-mirror`，调 `deviceStopSession`；有 AI 租约时返回 `device_grant_active` 并就地显示 §8.6 文案）；主按钮「请 AI 操作此机」（`--ops-primary` 实心）→ `navigate('/agent?device=<short_id>&pick=1')`：进入 AI 页、打开设备坞、在会话加载完成后自动打开 `DevicePicker` 并预选该设备（该会话无活动租约时直接弹；已有其他设备的活动租约时先走 §8.5「切换设备」确认条，确认后才 handoff 旧租约并弹窗）。不做"自动用最近会话"的隐式行为。
- **空态（无任何设备）**：舞台中央图标 + 标题「还没有连接手机」+ 双 tab 指引（Android / iPhone 各 4 步）+ [重新检测]；不画灰色假画面。
- `data-testid`：`devices-page`、`devices-list`、`device-row-<short_id>`、`device-stage`、`device-screen`（`DeviceEmbed` 宿主，内含 `<phone-beam>`）、`device-control-bar`、`device-control-<key>`、`device-session-info`、`device-ask-ai`、`devices-empty`。

#### C. AI 对话设备坞 `DeviceDock`（`/agent` 内右侧）

- 触发：`/agent` 顶栏 `#agent-toolbar-slot` 的「手机设备」按钮（存在已连接设备时右上绿点）；或 URL `/agent?device=<short_id>` 自动打开并预选该设备；带 `&pick=1` 时在会话就绪后自动打开 DevicePicker 预选该设备。
- 布局（确定性，无「或」）：`DeviceDock` 挂在 `Agent.tsx` 根容器内、与原左/中列同级：窗口 ≥1320px 时为固定第 4 列 **360px**（对话列 `min-width: 520px`，不足时对话列横向滚动而非挤压设备坞）；1000–1319px 为 **overlay 抽屉**（`position: fixed; right: 0; top: 0; bottom: 0; width: 360px` + `rgba(20,26,38,.32)` 遮罩）；<1000px 同 overlay 宽 `min(360px, 92vw)`；顶部圆角 18px，`--ops-surface`，`--shadow-card`；与中栏之间 12px 间距；收起后只留顶部按钮。
- 头部（48px）：`Smartphone` 图标 + 标题「设备」+ 设备切换下拉（多设备时） + 折叠按钮（`PanelRightClose` 图标）。
- 状态条（`DeviceControlBar`，仿 `ComputerControlBar.tsx` 的 7 态派生）：

| phase | 触发 | 文案（label / detail） | 颜色 |
|---|---|---|---|
| `observing` | 有 active 租约，无命令在途 | 观察中 / AI 正在查看手机画面，不会点击。 | `--ops-accent` |
| `acting` | 有 queued/dispatched 命令 | 正在操作 / AI 正在执行一条已确认的动作。 | `--ops-accent` |
| `waiting_confirmation` | 卡片 pending | 等待你确认 / 对话里有一张手机操作确认卡等待你逐张确认。 | `--ops-confirm` |
| `human_owned` | 用户点过「人工接管」且租约 revoking/revoked/expired，本地会话仍 live | 已由你接管 / AI 已停止操作，你可以直接操作手机画面。 | `--ops-muted` |
| `stopping` | 用户点「停止」后租约 revoking（或 revoking 且用户未点接管） | 正在停止 / 正在撤销授权并停止 AI 操作。 | `--ops-muted` |
| `disconnected` | 会话 disconnected/ended 或设备离线 | 连接已断开 / 手机已断开，请重新连接数据线后刷新。 | `--ops-danger` |
| `no_vision` | 模型 `vision_ok=false` | 当前模型不能看图 / 请切换支持看图的模型后再让 AI 操作手机。 | `--ops-confirm` |

- 画面区：`DeviceScreen`（宽 100%，最大高 `calc(100vh - 320px)`，容器最大 340px 居中；内含 `<DeviceEmbed>` 挂 `<phone-beam ws=…>`）；AI 占用（lease active & scope act）时画面叠 1px `--ops-accent` 边框与左上角小胶囊「AI 操作中 · 需你确认」；人手指针输入在 AI 占用时被宿主遮罩拦截（cursor not-allowed + 提示点击「人工接管」）。
- 底部操作栏：`[人工接管]`（secondary，点后立即调 handoff，置 `human_owned`） `[停止]`（danger 描边，调 DELETE grant + 取消当前 run 的设备等待；文案「停止」）——按钮位置固定，不随 phase 移动；错误提示就地显示在状态条下方（`--ops-danger`）。
- 空态（无租约）：说明「还没有把手机交给 AI。先由你在手机上解锁并打开要操作的页面，再选择设备授权。」+ 设备列表（在线设备行）+ 主按钮「选择设备交给 AI」（打开 DevicePicker）；无在线设备显示「未检测到手机，去设置 → 手机设备查看指引」。
- `data-testid`：`device-dock`、`device-dock-toggle`、`agent-device-toggle`、`device-control-bar`、`device-control-state`（`data-phase`）、`device-control-detail`、`device-dock-screen`、`device-handoff`、`device-stop`、`device-dock-empty`、`device-dock-pick`。

#### D. 手机操作确认卡 `DeviceActionCard`（对话流内，ActionCards 新分支 `tool_name='device_command'`）

```
┌───────────────────────────────────────────────────────────────┐
│ 📱 手机操作确认                                     [待确认]   │
│ ONEPLUS A6000 · Android · a1b2c3d4                             │
│ 点按屏幕 (52%, 38%)                                            │
│ 原因：点开「数据中心」入口                                      │
│ ┌────────┐  x = 0.5200  y = 0.3800                            │
│ │ 缩略图  │  生成于 14:30:12（当时画面）                         │
│ │ 56×112 │                                                    │
│ └────────┘                                                    │
│ [取消]                                          [确认执行]     │
└───────────────────────────────────────────────────────────────┘
```

- 容器：`rounded-2xl border border-[var(--ops-border)] bg-[var(--ops-surface)] shadow-[var(--shadow-card)] p-3`，宽 100%（对话流列宽），不抢气泡样式；标题行 13px semibold + 右侧状态胶囊（待确认 `--ops-confirm-soft/--ops-confirm`；执行中 `--ops-accent-soft`；已执行 `--ops-success-soft/--ops-success`；失败 `--ops-danger-soft/--ops-danger`；已过期/已取消 `--ops-subtle/--ops-muted`）。
- 预览缩略图 56×112（`border-radius: 10px`，点击放大到 220×440 查看）；缩略图来自服务端快照 `GET /agent/device/snapshots/{id}`（需鉴权，`<img>` 带 blob 拉取，不暴露外链）。
- 动作摘要模板（服务端生成，前端只展示）：tap「点按屏幕 (52%, 38%)」；swipe「从 (50%, 80%) 滑到 (50%, 20%)，耗时 300ms」；scroll「在 (50%, 50%) 滚动，dy = -1」；text「输入文本：“…”（N 个字）」；key「按键：返回」。
- 按钮：`取消`（secondary，调 `POST /agent/device/cards/{card_id}/cancel` → 卡 `cancelled`，不建命令，按钮禁用；D-117 允许用户拒绝）；`确认执行`（`--ops-primary` 实心，点击后禁用变「执行中…」并调 `POST /agent/device/commands`，body `{run_id, request_id, card_id, approval_hash}`（不传 `grant_id`，服务端由卡片取），`request_id` 由渲染器生成 v4 并在重试时复用）；**不存在**第二个批量按钮。
- 终态：成功显示「已执行 · 14:32:05」+ 后截图缩略图；失败显示错误码对应中文提示（§5.3）与「重新观察后让 AI 再试」小字；超时显示「结果未知，请人工核对手机画面」。
- `data-testid`：`device-action-card`、`device-action-card-state`（`data-state`）、`device-action-card-confirm`、`device-action-card-cancel`、`device-action-card-thumb`、`device-action-card-post`。

#### E. 设备选择弹窗 `DevicePicker`

- 触发：会话页以 1.5s 轮询 `GET /agent/conversations/{id}/device-target-requests?state=pending` 发现新的 `request_id` 自动弹（同一 `request_id` 只弹一次）；或设备坞/设备工作台手动点「选择设备交给 AI」（此时 `request_id` 由渲染器新生成，无对应 target_request，不调 dismiss）。
- 尺寸：480px 宽，圆角 20px，`--shadow-pop`，遮罩 `rgba(20,26,38,.32)`，Esc 关闭（不创建租约）。
- 内容：
  ```
  选择要交给 AI 的手机
  请先在手机上解锁并打开要操作的页面。
  ○ ONEPLUS A6000  Android · a1b2c3d4 · 已连接
  ● iPhone 13      iOS · 9f8e7d6c · 已连接
  权限范围： (●) 允许操作   每步仍需我在对话里逐张确认
            ( ) 仅观察     只读取截图，不点击/不输入
  ☐ 我了解：AI 会看到手机当前画面，截图会发送给所选模型；支付、密码、
    系统授权、发布等操作我会自行处理。
  [取消]                                   [授权]
  ```
- 规则：无在线设备 → 空态 + 「去设置查看连接指引」；首次（`aiConsent=false`）必须勾选知情框才能「授权」，勾选后写本地 `aiConsent=true`；「授权」→ `POST /conversations/{id}/device-grants`（scope 对应 observe/act，携带发起请求的 `request_id`）→ 成功后关闭弹窗、打开设备坞、进入「等待连接…」（grant pending）直到桌面 ack active；若本弹窗由 target_request 触发，用户点「取消」或按 Esc → `POST /agent/device-target-requests/{id}/dismiss`（cancelled），手动打开触发的则只关闭弹窗。
- `data-testid`：`device-picker`、`device-picker-row-<short_id>`、`device-picker-scope-observe`、`device-picker-scope-act`、`device-picker-consent`、`device-picker-submit`、`device-picker-cancel`。

### 8.4 视觉 Token 映射（新增组件专用）

| 元素 | light（craft） | dark（nocturne） | 备注 |
|---|---|---|---|
| 页面/坞背景 | `var(--ops-canvas)` #F8FAFD | #121620 | 与聊天流一致 |
| 卡片/坞/弹窗底 | `var(--ops-surface)` #FFFFFF | #191F2D | |
| 舞台底 | `var(--ops-subtle)` #F0F3F9 | #0E121B | 设备工作台画面舞台 |
| 画面容器底 | `#0B0F17` | `#0B0F17` | 设备黑，双主题一致（不进 token，写进 CSS class `.device-screen-shell`） |
| 画面边框/圆角 | `1px solid var(--ops-border)` / `22px`（工作台）、`16px`（设备坞） | 同 | |
| 主按钮（确认执行 / 授权 / 请 AI 操作） | `var(--ops-primary)` #182238 文字白 | #3568D4 | 圆角 10px 高 34px |
| 次按钮（取消 / 接管） | `var(--ops-surface)` + `1px var(--ops-border)` + `--ops-text` | 同 | hover `--ops-subtle` |
| 危险按钮（停止） | 文字 `var(--ops-danger)` + `1px var(--ops-danger)` 描边 | 同 | 不实心红 |
| 状态条底色（等待确认） | `var(--ops-confirm-soft)` + 左边 3px `var(--ops-confirm)` | 对应暗色 | 仿 ComputerControlBar 琥珀条但用 token |
| 状态条底色（AI 操作中） | `var(--ops-accent-soft)` + 左边 3px `var(--ops-accent)` | 对应暗色 | |
| 平台徽标 | 胶囊 20px 高 `--ops-subtle` 底 + `--ops-text` 12px；Android 前缀圆点 `#3DDC84`（Android 品牌绿），iOS 前缀圆点 `var(--ops-text)` | 同 | 只做 6px 圆点区分，不做整块彩色 |
| 平台图标 | `lucide-react` `Smartphone`（Android）/ `Smartphone`（iOS，靠徽标区分） | 同 | 不引入新图标库 |

### 8.5 交互细则

- **人工反控手势**：优先由内嵌 `<phone-beam>` 组件接管（左键单击 tap、按住拖动 swipe、滚轮 scroll、右键返回、Esc/Enter/Backspace 键盘；P0-12 逐项实测并在 `DeviceEmbed` 记录差异）。若 P0 发现组件在 Electron 下缺少某手势，则由 `DeviceEmbed` 在宿主容器补发：左键单击 → `el.tap(x,y)`；按住拖动 → `el.swipe(x1,y1,x2,y2, duration clamp 120–1500)`；滚轮 → `el.send({type:'scroll',x,y,dx:0,dy: sign(-deltaY)})`（每 60ms 节流 1 次）；右键 / Esc → `el.key('back')`；Enter → `el.key('enter')`；Backspace → `el.key('delete')`。补发坐标以组件画面内容区为基准 clamp 0..1 保留 4 位小数。画面获得焦点时键盘才生效（`tabIndex=0`，focus ring `--ops-accent`）。
- **文本输入**：控制条「文本」按钮或双击画面弹出 `DeviceTextInput`（顶部浮层，1 行输入框 + 发送/取消；回车调 `el.text(str)`；上限 200 字；中文输入法组合态不触发发送；后备方案下改走 IPC `deviceSendInput`）。
- **截图**：控制条「截图」→ `deviceSaveScreenshot(sessionId)`（主进程截屏面 `capturePage().toPNG()` → 保存对话框，默认名 `ops-device-<name>-YYYYMMDD-HHmmss.png`；验收要求文件落盘可打开）。
- **全屏**：控制条「全屏」把画面舞台进入全屏（`requestFullscreen`，需与 iframe 兜底时的 `allow="fullscreen"` 兼容），Esc 退出。
- **关键帧**：控制条「刷新画面」调 `el.keyframe()`（后备方案下发 `{"type":"keyframe"}`），用于卡顿时手动恢复。
- **AI 占用规则**：租约 active 且 scope=act 时，人手在画面上的 tap/swipe/scroll/text 全部被拦截，画面显示「AI 操作中」遮罩——用户想手动先点「人工接管」（立即生效，租约 revoking；若 AI 正在等确认，卡片自动取消）。observe 租约（仅观察）不禁用人手操作，但设备坞仍提示「AI 正在观察」。
- **切换设备**：设备坞头部下拉列本机在线设备；当前有 pending/active 租约时选择另一台设备 → 先弹确认条「切换设备将结束当前授权（<当前设备名>），需要重新选择授权。是否继续？」[继续 / 取消]；继续 → 调 `POST /agent/device-grants/{当前 grant}/handoff`（等待变 `revoking`，旧设备会话由主进程按 §7.3 回收）→ 打开 DevicePicker 并预选新设备。无租约时直接切换本地会话。
- **切换账号/会话**：切换工作区账号或会话后，设备坞刷新该会话的 grants；旧会话租约仍属于旧会话（不自动转移），UI 提示。

### 8.6 空态 / 异常 / 降级文案总表

| 场景 | 位置 | 文案 | 动作 |
|---|---|---|---|
| 服务端 flag 关 | 设置/设备坞 | 「设备连接器尚未启用（服务端未打开 device_connector）。」 | 不显示操作按钮 |
| 本地总开关关 | 设置 | 「手机设备连接器未开启」 | [开启手机设备] |
| Web 端访问 `/agent/devices` 或 `/settings/local/devices` | 页面 | 「手机设备连接器仅在 OPS 桌面端可用。」 | [下载桌面端] |
| 运行时缺失/二进制被拦截/版本不符 | 设置/设备坞 | 「未找到随 OPS 安装的手机投屏运行时（PhoneBeam 0.1.17），可能被杀毒软件隔离；可在设置 → 手机设备 查看或高级覆盖路径。」 | [去设置] |
| 内嵌组件加载失败（embed.js 失败/超时） | 画面区 | 「画面组件加载失败，请重新连接手机。」 | [重新连接]（重新启动会话） |
| `<phone-beam>` 报错 / WS 断开 | 画面区/状态条 | 「画面连接已断开，正在重连…」/「连接已断开」 | [重新连接] |
| ADB 未安装 | 设置 | 「未检测到 adb：Android 投屏需要 Android Platform Tools。」 | [查看安装指引] |
| Android 未授权 USB 调试 | 设备行/设备坞 | 「手机尚未允许 USB 调试：解锁手机，在弹窗点「允许」后重试。」 | [重新检测] |
| iPhone 未信任/未授权 | 设备行/设备坞 | 「iPhone 尚未信任此电脑或未开启开发者模式：解锁并点「信任」，iOS 17.4+ 需在 设置→隐私与安全性→开发者模式 中开启。」 | [查看 iOS 指引] |
| iPhone 首次连接安装 DDI | 设备坞 | 「首次连接正在准备开发者磁盘映像（1–2 分钟），请保持手机解锁。」 | 进度点 |
| 设备离线/拔线 | 设备坞 | 「手机已断开，请重新连接数据线后刷新。」 | [刷新] |
| 模型不支持看图 | 设备坞/卡片 | 「当前模型不能看图，无法在手机上操作；请切换支持看图的模型。」 | [切换模型] |
| 观察超时 | 卡片/工具结果 | 「操作超时，无法确认是否已生效；请先人工核对手机画面，不要重复操作。」 | 重新 observe |
| 租约过期 | 设备坞 | 「授权已到 30 分钟上限，已自动结束。需要时请重新选择设备。」 | [选择设备] |
| 并发占用 | DevicePicker 提交失败 | 「已有设备正在被操作，请先停止后再选择新的手机。」 | 关闭 |
| 无 AI 对话时点「请 AI 操作此机」 | 设备工作台 | 「将打开 AI 对话并预选这台设备。」 | 跳 `/agent?device=<short_id>&pick=1` |
| 租约对应的手机在本机找不到（如授权来自另一台电脑/已拔线） | 设备坞/设备工作台 | 「这台手机未连接在当前电脑上：请在连接它的电脑上操作，或重新连接数据线后重新授权。」 | [选择其他设备] |
| 有 AI 租约时点「关闭投屏」 | 设备工作台 | 「AI 正在使用这台手机，请先点「人工接管」或「停止」，再关闭投屏。」 | [人工接管]（无则隐藏） |
| 租约 pending 超过 60s 桌面未确认 | 设备坞 | 「授权请求已超时：请确认 OPS 桌面端正在运行且「手机设备」已开启，然后重新选择设备。」 | [选择设备] |

### 8.7 响应式与断点

| 窗口宽 | 设备工作台 | 设备坞 | 设置面板 |
|---|---|---|---|
| ≥1320（1440 基准） | 三栏 248 / flex / 300 | 右侧固定 360px 第 4 列 | 760 居中 |
| 1000–1319（1024 基准） | 左 220 / 中 flex；右栏折叠为顶部「会话信息」Popover | overlay 抽屉 360px + 遮罩 | 730 居中 |
| 960–999（960 基准） | 设备列表变顶部横向滚动 chips + 舞台 | overlay 抽屉 `min(360px, 92vw)` | 720 居中 |

### 8.8 无障碍

- 设备列表/确认卡/弹窗为语义化按钮与 `aria-label`；确认卡状态胶囊 `role="status"`；控制条按钮 `aria-pressed` 不适用（瞬时动作），提供 `title` 与 `aria-label`（如「返回」「主页」「文本输入」）。
- 弹窗焦点陷阱 + Esc 关闭 + 初始焦点在第一个可选项；错误提示 `role="alert"`；状态条 `role="status"`。
- 文本/图标对比度按 `--ops-text` / `--ops-muted` 既有 Token 保证 ≥ WCAG AA；`prefers-reduced-motion` 时禁用骨架脉冲（使用静态占位）。
- 不用颜色单独传意：状态点旁始终有文字。

### 8.9 视觉验收（Playwright，桌面 Electron，真实窗口）

每屏至少 2 张截图（1440×900 light `craft`、1440×900 dark `nocturne`）+ 960×640 light 各 1 张，另加 1024×768。验收清单：

1. 无紫色/糖果色字面量残留（grep 新增文件 `#` 色值只允许 `#0B0F17` 与 `#3DDC84` 两处例外并写明注释）。
2. 字号全部 ≥12px；设备画面容器不溢出、不裁切；1440 下设备坞不遮挡对话输入框与发送按钮。
3. 所有 `data-testid` 清单存在且语义正确；确认卡只有一个确认按钮。
4. 空态/错误态/深色态逐张截图留档 `docs/42-evidence/DEV-DC05/`。

### 8.10 组件树、数据钩子与状态归属（实现对照）

```
renderer/
  lib/device-api.ts        服务端调用 + 类型 + 错误码中文映射（DEVICE_ERROR_HINTS）；含 fetchDeviceSnapshot(id): Promise<Blob>（带鉴权拉 `GET /agent/device/snapshots/{id}` → objectURL，组件卸载 revoke）
  lib/device-embed.ts      embed.js 加载（按 origin 去重）+ createPhoneBeamElement + 方法白名单
  lib/device-bridge.ts     window.opsDesktopUI.device* 的类型化封装（Web 端返回 desktop_only）
  lib/use-device.ts        轮询 hooks（见下）
  pages/agent/Devices.tsx  /agent/devices 工作台
    ├─ DeviceList          左栏设备列表
    ├─ DeviceScreen        画面宿主（DeviceEmbed 或兜底 iframe + 遮罩 + 占位）
    ├─ DeviceControlBar    状态条（phase 派生）+ 底部控制条 + DeviceTextInput 入口
    └─ DeviceSessionInfo   右栏会话信息
  pages/agent/DeviceDock.tsx  /agent 右侧设备坞
    ├─ 头部（设备切换 + 收起）
    ├─ DeviceControlBar    状态条（复用同一 phase 派生函数 deriveDevicePhase）
    ├─ DeviceScreen        同一组件（紧凑尺寸）
    ├─ DeviceTextInput     文本浮层（DeviceDock 与 Devices 共用）
    └─ 底部 [人工接管] [停止] / 空态（空态内「选择设备交给 AI」→ DevicePicker）
  pages/agent/DeviceActionCard.tsx  对话流内确认卡（ActionCards 按 tool_name='device_command' 分支）
  pages/agent/DevicePicker.tsx      模态（由 Agent.tsx 顶层挂载；props: conversationId, runId?, requestId）
```

**`lib/use-device.ts`（hooks 职责与返回值）**

| hook | 轮询/触发 | 返回（供组件只读消费） |
|---|---|---|
| `useDeviceCapabilities()` | 挂载 1 次 + 窗口 focus 时 1 次 | `{ loading, available, reason, modelVisionOk, connectedDevices, runtimeState }` |
| `usePendingTargetRequests(conversationId, enabled)` | 1.5s（§7.11） | `pendingRequest: {id, request_id, run_id} \| null`；按 request_id 去重只弹出一次（记在 `sessionStorage`：`ops.device.pickerSeen.<requestId>`） |
| `useConversationGrants(conversationId, enabled)` | 1.5s | `{ grant: 当前最新活动/待确认租约 \| null, grants }` |
| `useDeviceCommands(conversationId, active)` | active 时 1s | `{ byCardId: Record<cardId, commandView>, latest }` 供 DeviceActionCard 取状态/后截图 |
| `useDeviceSession(deviceKey, embedMode)` | 挂载调 `deviceStartSession`（幂等）；卸载/切设备调 `deviceReleaseSession`；订阅 `deviceOnSessionEvent` | `{ sessionId, embedUrl, wsUrl, healthUrl, sessionState, reload() }`（`reload` = release 后重新 start，用于「重新连接」按钮） |
| `useDevicePhase({grant, commands, cardPending, sessionState, modelVisionOk, lastUserAction, deviceMissing})` | 纯函数 `deriveDevicePhase`（无副作用，可单测；`lastUserAction: 'handoff'\|'stop'\|null` 由设备坞本地 state 记录，切会话清零） | §8.3.C 的 7 个 phase 之一 + label/detail/颜色 token |

**`deriveDevicePhase` 优先级（从高到低，逐条短路）**：
1. `modelVisionOk === false` → `no_vision`
2. `deviceMissing`（租约设备在本机 `deviceList()` 找不到）→ `disconnected`
3. 会话/设备进程断线（`sessionState` 为 `disconnected/ended` 且存在 pending/active 租约）→ `disconnected`
4. 租约 `revoking`：`lastUserAction === 'stop'` → `stopping`；否则（人工接管）→ `human_owned`
5. 无 pending/active 租约：`lastUserAction === 'handoff'` 且会话 `live` → `human_owned`；否则回到空态（无 phase，显示 §8.3.C 空态）
6. 存在待确认卡 → `waiting_confirmation`
7. 存在 queued/dispatched 命令或 executing 卡片 → `acting`
8. 租约 `active` → `observing`

**DeviceTextInput（两处共用）**：宽 260px、高 40px 顶部浮层（`--ops-surface` + `--shadow-pop`），输入框 placeholder「输入要发送到手机的文本（≤200 字）」+ 发送 / 取消；Enter 发送、Esc 取消、IME `compositionstart..end` 期间 Enter 不提交；空串或超 200 字禁用发送；发送后调 `el.text()`（兜底 `deviceSendInput`）并关闭；`data-testid`：`device-text-input`、`device-text-send`、`device-text-cancel`。

**状态归属原则**：服务端租约/命令/卡片状态一律来自服务端接口（单一真相，不本地乐观改终态）；会话状态由主进程事件推送为准；帧率/静止/解码计数来自 `<phone-beam>` 的 `stats`/`el.status`；渲染器不持有 `approval_hash` 之外的任何凭据，`approval_hash` 只在确认请求 body 中使用、不写入 DOM 文本或日志。

---

## 9. 安全、隐私与合规

### 9.1 授权模型（三层）

1. **本机层**：用户在设备选择弹窗亲手选择一台设备并选 scope（observe/act），弹窗展示设备名、平台、short_id、风险说明；`aiConsent` 首次必须勾选。
2. **租约层**：服务端 `agent_device_grant`（pending→active→revoking→revoked/expired），代数 `generation` 与租约 id 绑定所有命令；同一用户单 act 互斥；桌面 ack 后才算 active。
3. **动作层**：每个写类动作一张确认卡 + `approval_hash` 绑定载荷与代数；模型拿不到任何凭据；用户逐张确认。

### 9.2 硬禁区（任何角色/任何确认都不执行）

| 类别 | 规则 | 强制层 |
|---|---|---|
| 系统/设备管理 | 无原始 adb / shell / 安装卸载 / 系统设置 / 文件传输 / 重启关机接口（动作枚举不含） | 服务端 schema 白名单 + 桌面只发 §2.3 的 6 种消息 |
| 凭据与支付类文本 | `device_text` 命中 `支付密码|银行卡|卡号|验证码|校验码|身份证|恢复出厂|抹掉|退出\s*Apple\s*ID|屏幕使用时间密码|锁屏密码` → 403 `device_hard_forbidden` | 服务端正则 + 桌面二次检查 |
| 电源键滥用 | `key=power` 仅允许 `repeat=1`；`repeat>1` 403 | 服务端 |
| 解锁/锁屏 | 不提供 unlock 动作；模型规则禁止；锁屏界面应人工接管 | 模型提示 + 人工接管 + 卡片预览（如实声明非技术绝对拦截） |
| 发布/群发/评论私信/支付/删除账号/系统授权弹窗 | 模型规则明令禁止；坐标动作无法语义识别，依靠卡片缩略图+用户逐张确认+审计；违反属模型/用户错误而非「系统已拦截」 | 系统提示 + 卡片 + 审计（**不得宣称技术已完全杜绝**） |
| 频率 | 10 分钟 60 条命令；单 act 租约；会话 30 分钟上限 | 服务端 |
| 批量 | 无「全部确认」「批量执行」任何按钮/接口/工具参数 | 红线 + 单测守卫 |

### 9.3 本地攻击面（PhoneBeam 本地 WS 无鉴权）

- 事实：`phonebeam.exe` 在 `127.0.0.1:<port>` 提供无鉴权 HTTP/WS（README 未声明 Origin 校验，P0-8 实测）。本机任意网页理论上可扫端口并 `ws://127.0.0.1:<port>/ws` 读取画面或注入输入。
- 缓解（v1）：
  1. 会话**按需启动**：只有用户在设备页/设备坞开始投屏，或 AI 有 pending/active 租约时才启动子进程；空闲 10 分钟/租约结束且无显示面立即停止；
  2. 每次 `--port 0` 随机端口；不在任何页面/日志暴露端口（`wsUrl` 只发给渲染器与主进程内存）；
  3. 子进程 stdout/stderr 不写持久日志；`/health` 仅本机使用；
  4. 首次使用设置面板显示提示：「投屏期间手机画面会通过本机回环端口传输，请勿在不可信页面同时使用；不投屏时自动关闭服务。」
- 跟进（D-01 之后）：若 owner 同意 fork 运行时（GPL），给 WS 加一次性 token（查询参数或子协议）+ 校验 `Origin: null|app://ops`；或把 WS 收进主进程做代理并只监听 unix socket/命名管道（Windows named pipe）；未改前如实记录风险。

### 9.4 隐私与数据

- **视频流不上传服务端/云端**：只在 `127.0.0.1` 回环；服务端只存 `device_observe` 的截图快照（§4.1，7 天）与命令摘要。
- **截图会发给模型**：首次 DevicePicker 勾选知情时明确告知「截图会发送给所选模型供应商」；`aiConsent=false` 时 `device_observe` 直接 403；在设置面板随时可关（关闭后 AI 设备工具不可用）。
- **不采集**：音频、剪贴板、通讯录、短信、通知、相册、应用列表；不读取设备文件。
- **日志脱敏**：服务端日志与审计不出现 `external_id`、`UDID`、`serial`、截图内容、`text` 输入全文（审计只记 `text_len` 与 `sha256(text)` 前 12 位）；桌面自检页只显示设备 `short_id` 与掩码名称。
- **数据导出**：设备快照与命令记录随工作区数据导出规则（既有 `export` 工具）不自动导出截图二进制；审计日志按既有操作日志查询展示。

### 9.5 平台规则

- 不提供绕过目标平台（小红书/公众号/抖音/千瓜/蝉妈妈/灰豚等）风控、验证码、反爬或实名验证的专用功能；遇到验证码/风控界面模型必须停止并请求人工接管。
- 不自动发布/群发/评论/私信/支付（D-222）；相关需求一律走人工。

### 9.6 许可证合规再述（D-01 已拍板：pnpm 安装 + 内嵌式 + 随包分发）

- **事实**：`phonebeam@0.1.17` 为 GPL-3.0-only（2026-12-24 由 0.1.2 升级）；D-01 决定在 `desktop/` 用 pnpm 安装并随 OPS 安装包分发（`node_modules/phonebeam` 含 `bin/phonebeam.exe` 与 `npm/index.js`、`npm/embed.js`）。
- **必须履行**（与 §2.5 第 3 条一致）：设置「手机设备」运行时卡片 + 「关于 → 第三方许可」展示 `PhoneBeam 0.1.17 · GPL-3.0-only · 随 OPS 分发`、LICENSE 全文、源码仓库地址与「OPS 未修改其代码」声明；`desktop/THIRD-PARTY-NOTICES.md` 记录版本/许可证/来源/路径/SHA-256；不添加 GPL 禁止的额外限制。
- **代码隔离**：`require('phonebeam')` 仅出现在 `phonebeam-transport.ts`；`embed.js` 不复制进 renderer bundle、不进 `renderer/package.json`；若未来修改 PhoneBeam 源码，修改部分必须按 GPL-3.0-only 公开并回写本文。
- **发布门禁**：对外商业分发前完成法务/开源合规评审（GPL 组件与 Electron 聚合边界）；评审前允许内部开发/测试分发，但安装包「关于」页必须已具备上述许可信息。

---

## 10. 测试与验收

### 10.1 命令基线（仓库根/对应目录执行，以实际 `package.json` 脚本为准）

```powershell
# 后端
cd server; go build ./...; go test ./internal/app -run 'TestDevice|TestDC|TestHC' -count=1
# 渲染器单测与守卫
cd renderer; pnpm test:unit
cd renderer; pnpm typecheck
# 桌面端类型与测试
cd desktop; pnpm typecheck; pnpm test
# 桌面 E2E（仓库根）
cd desktop; pnpm test:e2e:renderer
```

### 10.2 Go 测试矩阵（`server/internal/app/agent_device_*_test.go`）

| 用例 | 覆盖 |
|---|---|
| `TestDeviceSyncAndList` | sync upsert/离线置位/≤20 台/非标准状态；`GET /agent/devices` 不返回 external_id、short_id 正确、跨工作区空 |
| `TestDeviceFeatureGate` | flag 关：路由 409、能力投影 available=false、工具目录无 device 工具 |
| `TestDeviceGuardRoles` | viewer 403、AdminOverride 403、跨工作区 404 |
| `TestDeviceGrantLifecycle` | 创建 pending 60s 过期；ack active 时 `expires_at` 重置为 now+30min；expiry 30min；revoke → revoking → ack revoked；单 act 互斥 409；同设备互斥 409；observe ≤3；会话级租约（run_id=NULL）可被工具命中 |
| `TestDeviceGrantAckGenerationMismatch` | 代数不匹配 409 |
| `TestDevicePendingActiveGrants` | `GET /agent/device-grants/pending` 返回 `grants`（仅本桌面、含 external_id）与 `active_grants`；到期租约在下一次轮询前被读时置 expired 并从 active_grants 消失；非本桌面设备 404/不出现 |
| `TestDeviceTargetRequestFlow` | `device_request_target` 插 pending（同会话旧 pending 置 expired）；渲染器轮询可见；用户授权同事务 fulfilled + fulfilled_grant_id；dismiss → cancelled；已有活动租约返回 already_granted；5 分钟过期；`run_id` 不匹配/跨用户 404 |
| `TestDeviceConsentGate` | sync `ai_consent=false` 时：capabilities `ai_consent=false`、`available=false`、建租约 403 `device_policy_denied`、`device_observe` 403；改 true 后恢复 |
| `TestDeviceCardCancel` | `POST /agent/device/cards/{id}/cancel` pending→cancelled 幂等；已确认/已执行卡 409；取消后同 payload 不产生命令 |
| `TestDeviceObserveFlow` | observe 入队 → 桌面 pending/claim/receipt（截图 base64 JPEG）→ asset + snapshot 行 → 工具结果返回 snapshot_id 且消息挂附件；过期未领取 → expired 409 timeout；35s 等待预算 |
| `TestDeviceWriteRequiresCard` | 无卡/未确认/错 hash/换载荷/换代/重复消费 全部 409；确认后 1 次 queued；卡片 executing→succeeded；旧卡被新工具调用过期 |
| `TestDeviceModelProjectStripsSecrets` | 工具返回不含 grant_id/card_id/approval_hash/request_id |
| `TestDeviceHardForbidden` | 敏感文本正则各词 403；power repeat>1 403；非白名单键 422；iOS rotate 422 |
| `TestDeviceBudget` | 第 61 条 429；observe 也计数 |
| `TestDeviceModelVisionGate` | vision_ok=false：observe 409 `device_model_no_vision`，list/request_target 可用；环境块注明 |
| `TestDeviceSideChatRestrictions` | side 会话无 W 工具、`device_request_target` 被禁；子智能体 allowed_tools 不含 device 写工具 |
| `TestDeviceSnapshotAccess` | 本人可取、他人 404、过期 404 |
| `TestDeviceReceiptFailureNoRetry` | 失败回执 → 卡片 failed，无自动第二次命令 |
| `TestHC` 新增守卫（追加到既有 HC 测试，不删除/跳过 HC-01~31） | 设备目录无禁用词；无「全部/批量」设备接口；写命令必经卡片 |
| `TestDeviceMigration` | 迁移 up/down 守卫；部分唯一索引生效 |

### 10.3 桌面端 Node 测试（`desktop/test/device-connector-*.test.cjs`）

- 用夹具 `phonebeam`（`desktop/test/fixtures/phonebeam-mock.exe` 或 `.cmd` 垫片，经 `PHONEBEAM_EXE` / `deviceConnector.exePath` 注入，或对 `phonebeam` 包的 `spawn` 做依赖注入）验证；夹具行为：`list --json` 输出固定 JSON；`android --port 0` 输出 `ready` 行（含 `embed/ws/health` URL）并起本地 HTTP/WS mock 服务器（`/health` 计数、`/embed.js` 提供测试用 `<phone-beam>` 自定义元素、`/ws` 收输入）：
  - 打包态 `packagedExe()` 路径拼接与开发态解析；版本读取与 `versionSupported`；exe 缺失分类；
  - list 解析与 6s 超时、`startPhoneBeam` reject 透传、会话 `stop()/onEnded/child exit`、最多 2 次退避重启；
  - 命令轮询 → dispatch → 主进程 WS 发出的 JSON 逐字断言（tap/swipe/scroll/text/key 各一条）→ receipt 体（含 observe 截图 base64 + 尺寸校验）；
  - 截屏面：加载 `${embedUrl}`、`/health` 就绪判定、JPEG 体积校验（Electron headless 或注入）；
  - IPC 参数校验：非法 deviceKey/超长/越权调用（非业务窗主框架）拒绝；`deviceStartSession` 返回值必须含 `embedUrl/wsUrl/healthUrl`；同设备重复 start 返回同一 sessionId；`deviceReleaseSession` 后 viewers 递减；有租约时 `deviceStopSession` 返回 `device_grant_active`；`deviceGetLicense` 返回 GPL 文本；
  - preload 只暴露固定方法（白名单快照测试，新增任意方法即失败）。

### 10.4 渲染器单测（`renderer/tests/*.test.mjs` / vitest，随现有工具）

- `device-embed`：`embed.js` 按 origin 去重加载（重复调用只注入一次 script）、`onerror`/8s 超时抛 `embed_script_failed`、script URL = `${origin}/embed.js`；`createPhoneBeamElement` 设置 `ws` 属性与尺寸、事件转发（`ready` detail→config、`stats`→fps/idle、`ended`/`error`→阶段）、卸载移除元素；
- `device-embed-methods`：控制条按键映射（home/back/recents/… → `el.key(name)`）、文本 `el.text` 200 字上限与 IME 组合态不提交、`el.keyframe()`、后备模式下 `deviceSendInput` 白名单；
- `device-phase`：`deriveDevicePhase` 按 §8.10 的 8 级优先级逐条短路断言（含 `lastUserAction` handoff/stop 区分、`deviceMissing`、会话级租约）；`usePendingTargetRequests` 同一 request_id 只弹一次、dismiss 调接口；`device-api` 轮询间隔常量与 §7.11 表一致；`useDeviceSession` 卸载调 `deviceReleaseSession`；
- `device-action-card`：状态机、只读/待确认/执行中/成功/失败/过期渲染、无批量按钮断言、取消调接口；
- `device-ui-guard`：新增 tsx 文件无禁用紫色/糖果字面量；`Shell.tsx` 未改动（沿用既有 Shell 守卫断言）；renderer 源码/产物不得出现 `phonebeam` 的 npm import 或 `embed.js` 源码拷贝（只允许 `http://127.0.0.1` 运行时加载字符串）。

### 10.5 桌面 E2E（`renderer/e2e/`，真实 Electron + 本地 Go 服务 + 本地夹具运行时）

场景（夹具模拟 phonebeam：通过 `PHONEBEAM_EXE` 指向 `phonebeam-mock`，其本地 HTTP 提供 `/embed.js` 夹具自定义元素（假 `<phone-beam>` 画灰色占位并实现 status/key/text/keyframe 方法与事件）与 `/ws`，标注「夹具，不是真机」）：

1. `device-settings.spec.ts`：设置 → 手机设备 面板渲染（夹具运行时版本 0.1.2 通过 / 设备列表 / 许可信息与源码链接 / 开开关后出现条目）；1440 light/dark + 960 截图。
2. `device-workspace.spec.ts`：`/agent/devices` 打开、设备列表、夹具 `<phone-beam>` 挂载并显示画面占位、状态条读到 fps=30 → 控制条按钮调用夹具元素方法并记录到 `/ws`；空态截图；模拟 `embed.js` 404 → 「画面组件加载失败」。
3. `device-ai-loop.spec.ts`：`device_connector` 开 + fake model（模拟带 vision）→ 用户发消息 → mock `device_request_target` → DevicePicker 选设备/勾选同意 → 桌面 ack → 设备坞出现「观察中」→ 模拟 `device_observe` 返回夹具截图 → 模型调 `device_tap` → 对话流出现「手机操作确认」卡（1 张）→ 点确认 → 命令经 pending/dispatch 由夹具运行时收到 `tap` → 卡片变「已执行」→ 点「人工接管」→ 状态条 `human_owned`。
4. `device-redline.spec.ts`：viewer 无入口；flag 关如实提示；侧问会话无设备写工具；卡片区断言不存在「全部确认 / 批量」文案；硬禁区文本返回中文拒绝提示。

### 10.6 真机验收（DEV-DC06，必须单独留证，不得用 mock 替代）

环境：Windows 11 目标机；Android 真机 ≥1（USB 调试已授权）；iPhone 真机 ≥1（iOS 17.4+、已信任、开发者模式开）。证据写 `docs/42-evidence/DEV-DC06/`（截图、录屏、`list` 脱敏输出、会话日志摘要；**不得包含完整 UDID/serial**）。必测项：

| # | 用例 | 通过标准 |
|---|---|---|
| R-1 | 发现与状态 | 设置页同时列出两机；拔线后 20s 内离线；未授权/未信任状态正确 |
| R-2 | Android 投屏 | 设备工作台显示真机画面（`<phone-beam>`）；连续滑动 ≥25 fps（记录实测，取 `el.status.fps`/stats）；旋转后画面方向正确 |
| R-3 | Android 反控 | 单击/拖动/滚轮/右键返回/文本/主页/返回/多任务 均生效；中文字符输入结果如实记录 |
| R-4 | iOS 投屏 | 设备工作台显示真机画面；拖动 ≥25 fps（记录实测） |
| R-5 | iOS 反控 | 单击/滑动/返回/主页/多任务/文本 生效；`rotate` 按钮不显示且工具报 `device_action_not_supported` |
| R-6 | AI 闭环（Android） | 真机 + 真视觉模型：发给 AI「查看当前页并…」→ observe 截图进入模型 → tap 卡片确认 → 真机发生预期页面变化 → 后截图确认；全程逐张卡片 |
| R-7 | AI 闭环（iOS） | 至少 observe → tap 一次成功（其余步骤可缩范围，如实记录） |
| R-8 | 人工接管 | AI 等待确认时点人工接管 → 卡片取消、状态条 `human_owned`、真机输入权归人 |
| R-9 | 断线恢复 | 投屏中拔线 → 设备坞「连接已断开」→ 重插 → 重新连接成功（无幽灵进程，任务管理器无残留 phonebeam） |
| R-10 | 硬禁区 | 「支付密码」文本被拒；power 多次被拒；卡片无批量入口 |
| R-11 | 资源回收 | 关闭所有界面 10 分钟后 `phonebeam.exe` 进程数为 0；退出应用后为 0 |
| **R-12** | **打包安装包真机** | `cd desktop; pnpm package` 产出的 `OPS Desktop.exe`（非 `pnpm start` 开发态）在同一台有真机的 Windows 上完成：发现两机 → 工作台投屏（Android + iOS）→ 控制条操作 → AI observe+tap 一张卡 → 人工接管；确认从 `app.asar.unpacked` 启动 exe 成功 |

#### 10.6.1 真机验收进度（2026-12-18，DEV-DC06-RT）

**第七轮（2026-12-18 深夜–2026-12-19，R-5 iOS `back` 闭环 + 文本 ASCII-only 口径固化 + 证据脱敏清洗 + 新打包产物 R-5/R-12 复验 + R-6/R-7/R-8 新产物补验全通过；E-13 正式交付）**

- **新打包产物（2026-12-18 23:31:53）**：`$env:OPS_API_BASE='http://localhost:8080'; cd desktop; pnpm package` → `OPS Desktop.exe` 246,588,416 B SHA-256 `7CE8F1A9…896D`、`resources/app.asar` 2,651,187 B SHA-256 `7B0FDCB8…B63D`、随包 `phonebeam.exe` `544F6EDB…A5D2` 均与第五轮相同（Electron 壳/主进程未变）；**真实变更载荷**在 `resources/renderer/assets/DeviceControlBar-DsiIh6LL.js`（字节核验含新占位文案「Android/iOS 仅支持 ASCII 文本」）与 server 端 `device_text` 工具描述（`ops-dev.exe` 重新编译）；指纹写入证据 JSON 的 `fingerprints`。
- **R-5 iOS 反控：通过**（`dev/rt-r5-ios-control.cjs`，`OPS_RT_TARGET=packaged`；证据 `docs/42-evidence/DEV-DC06-RT/evidence/r5-ios-control/r5-ios-control-packaged.json` + 12 张 PNG，`verdict.all_pass=true`）：**O-8 关闭**——`back` 在 iOS 为左边缘 swipe（phonebeam `src/ios.rs` `swipe(0.004→0.6,y=0.5,200ms)`），第四轮发在无导航栈的 iOS 桌面/照片 pager（手势被 pager 消费）/Safari（不响应该 HID 边缘手势）故无 oracle；本轮在「设置 → 电池」页发 back 返回设置主列表：`mean_diff` **12.694**（静止基线 0.004）。六项设备侧 oracle 全过：`open_settings` 100.627、`tap_battery` 12.668、`swipe_scroll` 12.513、`back_to_settings` 12.694、`home` 100.669、`recents` 67.310；控制条 13 键、`rotate` 不显示且下发返回 `{ok:false, code:'device_action_not_supported'}`。截图落盘前对账号/Wi-Fi 名白底遮罩（`mean_diff` 用遮罩前像素）。OPS/phonebeam 无缺陷，未改产品代码。
- **文本中文能力评估与口径固化**：上游 `vendor/zenlink-apple/src/hid.rs` 的 `char_usage` 仅 US ASCII（中文返回 `None`），CTS 仓无 UIPasteboard/写设备剪贴板通道 → Android/iOS 均仅 ASCII（`evidence/r45-ios/text-oracle/text-oracle.json`：`OPSRT` 落字、中文不落字）。最小文案固化：`renderer/pages/agent/DeviceTextInput.tsx` 占位、`renderer/tests/device-embed-methods.test.mjs` 断言、`server/internal/app/agent_tools_device.go` `device_text` 描述、`server/internal/app/device_connector_wiring_test.go` 断言；**未加字符集强校验**（会破坏既有「桥 ok、不落字」放行测试），如实登记为未做项。
- **R-12 镜像/控制条（新产物）：通过**（`packaged/rt-r12-mirror.cjs`，覆盖 `packaged/evidence-r12/r12-mirror/`）：discovery 两机 `device/usb`；Android 606×1280、14 键、home 焦点 oracle 通过；iOS 1170×2532、13 键、rotate 拒；截图 3 张已脱敏。
- **证据脱敏清洗**：`docs/42-evidence/DEV-DC06-RT/sanitization-check.md`——全量扫描 `docs/42-evidence/`：38 个文本文件 422 处等义替换（33 个 UDID 文件 + 5 个 RC-05 `xsec_token` 文件；UDID → `0000…801E`、8 位 adb serial → `6d70…ef`、xsec_token → `YBbi…jgA`），343 个媒体文件字节扫描 0 命中未改；同轮清除本文件与 README 的残片（旧 UDID 片段、`--serial` 实值、设计示例中真实 serial/UDID 前缀）；删除探索脚本 `dev/rt-r5-ios-back-probe.cjs` 与 `evidence/r5-back-probe/`。
- **回归（全绿）**：renderer 单测 399 pass（定向 13 pass）；desktop `pnpm build` + `node --test test/*.test.cjs` 954 tests / 947 pass / 7 skip（既有 UIA opt-in）/ 0 fail；Go `TestDeviceConnectorWiring|TestDeviceHardForbidden` ok；device E2E 14 passed（`desktop-windows-electron`）。
- **R-6/R-7/R-8 在新产物（23:31）上的复验：通过（2026-12-19 补验，单次连续 R6→R7→R8 全 PASS）**——环境恢复后（Magpie `127.0.0.1:3425/v1/models` 200；iPhone 重新 USB 附着、Android 在线；`ops-dev-postgres-1` :5440 与 `server/ops-dev.exe serve` :8080 按已知 env 拉起）执行 `cd renderer; node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r678-ai.cjs --target=packaged --evid=../packaged/evidence-r12-r7`（15:44:29–15:47:05，默认随包运行时路径，`fatal=null`，`checks.revoked_after_R6=1 / revoked_after_R7=1`，本轮无重试）：**R6 PASS**（真实模型 observe 读设置首页 → 单张 tap 确认卡「点按屏幕 (45%, 36%)」→ 确认 → 命令 `succeeded` → adb 焦点 `SettingsHomepageActivity→SubSettings` 且画面哈希 `5b33a062…` → `64bb04ac…` 变化 → 追问复述「WLAN 和互联网」设置页）；**R7 PASS**（iOS observe 桌面 → 单张 tap 确认卡「点按屏幕 (27%, 19%)」→ 确认 → `succeeded` → 画面哈希 `5ac58a2e…` → `aa65eabf…` 变化 → 追问描述由桌面小组件进入「天气」应用详情页）；**R8 PASS**（取消卡：UI「已取消」/ DB `rejected` / 命令 0；待确认期间 `device-handoff` 命中测试无遮罩、正常点击接管 → `phase=human_owned`、租约 `revoked`、卡片即时与刷新后均「已取消」/ DB `rejected` / 命令 0）。证据：`docs/42-evidence/DEV-DC06-RT/packaged/evidence-r12-r7/`（`rt-r678-packaged.json` + `env/` + `r6-android-ai/` 4 PNG + `r7-ios-ai/` 3 PNG + `r8-handoff-model/` 3 PNG）。
- **真实模型与上游波动（如实登记）**：环境恢复时 DB `model_capability` 中 `gpt/auto` 仍 `tools_ok/vision_ok=false`（`rt-setup-model.cjs` 自检 `tools_ok=false`：当前上游后端不支持工具调用）；`rt-probe-models.cjs` 全量探测后改用 `workbuddy-ai/deepseek-v4.1-flash`（`rt-setup-model.cjs` 自检 `core_ok=true`、`tools_ok=true`、`vision_ok=true`、`image_ok=false`；`PUT /model-routes` 将 `default`/`agent_chat` 指向 provider `1010ad9f…` / `workbuddy-ai/deepseek-v4.1-flash`），自检写入 `evidence/env/model-selftest.json`；各 run `context.updated.actual_model` 均为该模型。复验期间 WorkBuddy 免费账号偶发 403「restricted this account for unusual activity」被服务端映射为 `ai_key_invalid` 致 run 失败（Magpie 日志），以及 iPhone 冷启动首帧偶发超过 8s（首个 observe 超时、模型自行重试后成功）。为此 `dev/rt-r678-ai.cjs` 只做两处 harness 层修正（不改产品代码、不改判定口径）：① 新 run 因上游瞬时失败（`ai_key_invalid` 等）终结时等待后重发同一条消息（`OPS_RT_MODEL_RETRY_MAX` 默认 12、`OPS_RT_MODEL_RETRY_GAP_MS` 默认 15000；证据 JSON 记录 `prompt_retry/followup_retry/cancel_prompt_retry/handoff_prompt_retry`，PASS 运行均为空）；② DB oracle 前置检查（缺 `OPS_DB_PASSWORD` 或 psql 不可达即失败，避免 DB oracle 静默为空）。环境恢复前首轮完整重跑（R6 PARTIAL / R7 FAIL / R8 PARTIAL，根因 `ai_key_invalid`）与一次漏传 `OPS_DB_PASSWORD` 的尝试目录均已清理，不引用；仅以本次 PASS 目录为证据。
- **E-13 结论**：按 §0.3 DoD 五条核对满足，**E-13 正式交付（2026-12-19，带已知限制）**——① 文本仅 ASCII（上游限制，UI/工具描述已写明；未加强校验为登记未做项）；② 真机会话级硬禁区拒绝未端到端复验；③ O-1 版本串观察仍在（包 0.1.2 / exe 自报 0.1.0）；④ 对外商业分发前仍需法务复核 GPL 聚合边界。**R-6～R-8 已在新打包产物（23:31）上以真实模型单次连续复验全 PASS（`packaged/evidence-r12-r7/`），原「待新产物复验」限制已删除。** R-1～R-12 最终矩阵见 `docs/42-evidence/DEV-DC06-RT/README.md` 第七轮节；`docs/04 §13`、`docs/05 §18.5`、`docs/08 DEV-DC06-F1`、`docs/90 D-233` 已同步。

**第六轮（2026-12-18 深夜，R-9 三项人工子项：用户人工实测确认通过）**

- **验收方式与记录**：`r9-manual-checklist.md` 的 A/B/C 三项由用户在真机上手动执行，2026-12-18 反馈「全部正常」；用户并**明确表示「不需要截图或记录，已经人工确认没问题了」**。据此 R-9 记为**通过**，验收方式 = **用户人工实测确认**；无归档截图/adb 输出/进程计数/UI 文案原文为用户明确同意的记录方式（非缺口、不要求补交），不代填不伪造任何机器产物（`evidence/r9-manual/` 不存在）。详见 `docs/42-evidence/DEV-DC06-RT/r9-manual-checklist.md`「执行记录」与 `docs/42-evidence/DEV-DC06-RT/README.md` 第六轮。
- **R-9 逐项（用户人工实测）**：A Android 物理拔线静置 20s → 出现断连；重插解锁后自动恢复实时画面 → 通过；B Android 撤销 USB 调试授权 → 显示「未授权」、不无限重连；重新允许 USB 调试后恢复投屏 → 通过；C iPhone 锁屏 → 解锁恢复；取消信任 → 显示「未信任」、不自动重连且 Windows 不再识别设备；重新信任 → 恢复投屏 → 通过。**R-9 总判定：通过**（自动部分 `adb reconnect` 自愈沿用第三/四轮开发态 + 打包态证据；人工三项 = 用户人工实测确认）。
- **E-13 评估（如实）**：真机验收矩阵 R-1～R-12 至此全部有结论（通过；带限制项见下）；剩余为**已知观察项/限制**而非未执行用例：① R-5 iOS `back` 桥返回 ok 但设备侧无 oracle（实测未回网格，iOS 无 adb 类手段）；② 文本输入仅 ASCII（phonebeam 上游限制，Android/iOS 一致，已在 `device_text` 描述与 `DeviceTextInput` 占位写明）；③ 历史已提交证据（33 个文件）旧脱敏残留 UDID 片段（文档卫生项）。**本轮不改 E-13 标签**：`docs/04 §13`、`docs/08 DEV-DC06-F1` 行、`docs/90 D-233` 的 E-13 状态文案仍为「真机验收未闭环/部分完成」，且不在本轮修改范围内；若 owner 认可上述口径，只需同步这几处状态行即可按 §0.3 DoD 标 E-13 交付。本轮无代码改动、无机器产物新增。

**第五轮（2026-12-18 深夜，O-7 根因定位 + D-11 修复重打包 + 打包态 R-6/R-7/R-8/R-12 补复验全通过）**

- **O-7 根因更正（推翻第四轮「编码器竞争」推论）**：第四轮「随包 0.1.0 运行时启动即 `phonebeam exited (4294967295)`」不是编码器竞争、不是随包 0.1.0 exe 缺陷、也不是 USB 状态，而是**另一并行会话（session `38460757442483458`）的清理守卫 `guard2.ps1`（PID 27300，21:14:26 启动、3h 循环）每 1.2s 按进程名 `Name='phonebeam.exe'` 击杀命令行不含 `CTS\phonebeam\target\release\phonebeam.exe` 的进程**（脚本 1,188 B，SHA-256 `BF617DCC8A726094E765191AC4964F4B5C718F84B90BA54B88ED78010306C3C4`；`guard.log` 记录 5 次击杀 OPS 派生 `phonebeam.exe`，含 21:38:09/21:38:34/21:38:58/21:41:43 的 `app.asar.unpacked` 运行时与 21:45:18 的开发态 `node_modules\phonebeam\...\phonebeam.exe`）。对照实验（同一 spawn + health 探测）：随包 exe 原名启动约 159ms 退出（4294967295）；**同哈希复制改名 `phonebeam-ops.exe` 存活 streaming、health 200**；CTS 0.1.2 release exe 复制命名 `phonebeam.exe` 同样约 326ms 被杀；`PING.EXE` 复制命名 `phonebeam.exe` 也被杀（同目录非该名字副本存活）→ 按进程名击杀。守卫于 22:07:19 复查时已不在（非本任务所杀）。证据 `docs/42-evidence/DEV-DC06-RT/packaged/evidence-o7-isolation/`（`README.md`、`o7-guard-diagnosis.json`、`guard.log.txt`）。
- **D-11（high，顺带定位并修复）**：打包态「高级：覆盖运行时路径（`deviceConnector.exePath`，§7.2 要求排最前）」对设备发现/会话启动**不生效**——`desktop/src/device-connector/phonebeam-transport.ts` 的 `resolveExePath()` 原实现 `packagedExe() ?? this.runtime.resolveExe(this.overrideExe)` 在打包态被随包路径短路；且 `desktop/src/ipc/device.ts` 的 `createDeviceConnectorRuntime()` 里 `new PhoneBeamTransport()` 未传任何选项（`settings.exePath` 从未接到 transport，仅 `runtimeStatus` 自检读它）。修复：`PhoneBeamTransportOptions` 新增 `getOverrideExe?: () => string | undefined`（每次调用实时读取，优先于构造期 `overrideExe`）；新增导出纯函数 `pickExePath({overrideExe, packaged, resolveExe})`（高级覆盖 → 打包态随包 exe → 适配器 `resolveExe()`）；`resolveExePath()` 改走 `pickExePath`；`ipc/device.ts` 创建 transport 时传 `getOverrideExe: () => settingsStore.getSettings().exePath || undefined`。回归：`desktop/test/device-connector-transport.test.cjs` 新增 2 条（`D-11 pickExePath` 优先级、`D-11 getOverrideExe` 实时读取），`cd desktop; pnpm build` + `node --test test/device-connector-manager.test.cjs test/device-connector-session.test.cjs test/device-connector-transport.test.cjs` **56 pass / 0 fail**（54→56）。
- **新打包产物（含 D-7..D-11）**：`$env:OPS_API_BASE='http://localhost:8080'; cd desktop; pnpm package`（22:04:29）→ `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe` 246,588,416 B SHA-256 `7CE8F1A91F1966D052DBF2E18FC2059C224AF45CA5AACBC2AB2D36AE1322896D`；`resources/app.asar` 2,651,187 B SHA-256 `7B0FDCB8EE81332F5833ABCE304633558D88257A53AE731908FFE5F8B1E5B63D`（已含 `pickExePath`/`getOverrideExe`）；`app.asar.unpacked/.../phonebeam.exe` 哈希不变（`544F6EDB…A5D2`）。
- **R-12 镜像/控制条（新产物）：通过**——① **默认随包运行时路径**（`exePath=''`、未设 `RT_PHONEBEAM_EXE`，应用自动 spawn `app.asar.unpacked` 运行时）：Android+iOS discovery `device/usb`，Android `live/streaming` health 200 `606×1280` 14 键、home 焦点 Settings→Launcher oracle 通过；iOS `live/streaming` health 200 `1170×2532` 13 键、rotate `device_action_not_supported`；证据 `packaged/evidence-r12-r5/r12-mirror-default/`。② 高级覆盖（同哈希改名副本 `phonebeam-ops.exe`）：同上通过；证据 `packaged/evidence-r12-r5/r12-mirror/`（守卫存续窗口内的隔离口径）。
- **R-6/R-7/R-8 打包态真实模型 AI 闭环（新产物）：全部 PASS**——**默认随包运行时路径**单次连续复跑（`packaged/evidence-r12-r5/ai-default2/rt-r678-packaged.json`，`prepare.runtime_override_exe=null`、`conn.settings.exePath=''`、`checks.revoked_after_R6=1 / revoked_after_R7=1`）：R6 PASS（observe 读图 → 单张 tap 卡 → 确认 → `succeeded` → adb 焦点 `SettingsHomepageActivity→SubSettings` 且截屏哈希变化 → 追问复述「WLAN 和互联网」）；R7 PASS（iOS observe → 单张 tap 卡 → 确认 → `succeeded` → 画面由负一屏小组件进入「屏幕使用时间」页 → 追问确认画面变化）；R8 PASS（取消卡：UI 已取消/DB rejected/命令 0；待确认期间人工接管正常点击不被遮挡、`human_owned`、租约 `revoked`、卡片即时取消、命令 0）。覆盖路径补充证据 `packaged/evidence-r12-r5/ai/`（R6 PASS）、`packaged/evidence-r12-r5/ai-r78/`（R7 PASS、R8 PASS）。
- **harness 修正（非产品缺陷）**：`dev/rt-r678-ai.cjs` 新增 `revokeAllActiveGrants()`（`prepare()` 与每项 R6、R7 结束后撤销 pending/active 租约；连续跑 R6→R7→R8 时上一项 active 租约会让下一项选择器提交触发 §4.4 互斥 409 `device_foreground_busy`，表现为 `grant=null`。首跑 `evidence-r12-r5/ai` 的 R7/R8 即因此失败，修正后 `ai-r78` 通过）；新增 `RT_PHONEBEAM_EXE` 覆盖 exePath 支持、清理范围扩到 `phonebeam-ops.exe`/`app.asar.unpacked`/本次临时 profile；`dev/rt-common.cjs` `sanitizeText` 补 `8-16` 位 iOS UDID 模式（旧 `\b` 正则在 UDID 紧贴中文/字母时漏脱敏）；`packaged/rt-r12-mirror.cjs` 加 `RT_EVID_OUT`/`RT_PHONEBEAM_EXE`/`runtime_override_exe` 记录；本轮新证据 r7 截图的 UDID 区域已按白底覆盖脱敏。
- 第五轮结束后仍未闭环（不冒充）：R-9 三项人工子项（`r9-manual-checklist.md` A1–A3 / B1–B2 / C1–C4；**第六轮更新：用户人工实测确认通过，用户明确同意不归档截图/记录**）；R-5 iOS `back` 设备侧无 oracle、文本仅 ASCII（**第七轮更新：back 已闭环、文本限制已写明，见第七轮**）；历史已提交证据（33 个文件，第四轮及之前）仍含旧脱敏规则的 UDID 片段（旧规则半遮罩形态；**第七轮已统一清洗，见 `docs/42-evidence/DEV-DC06-RT/sanitization-check.md`**）。仍不标记 E-13 完成（第六轮评估见上）。

**第四轮（2026-12-18 夜间，含 D-7..D-10 与 R-3 文本限制的新打包产物复验）**

- 新打包产物：`$env:OPS_API_BASE='http://localhost:8080'; cd desktop; pnpm package`（19:56:25）→ `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe` 246,588,416 B、SHA-256 `D1826D393E5EFD36406CDCDF88E63D9C9BDF278EF53B50F135774EA135BBDABE`。**exe 只是壳**：修复在 `resources/app.asar`（2,649,436 B，含 D-7 `EventEmitter 监听器只收到 emit 的 payload` 与 D-10 `失败同样消耗一次退避尝试` 注释）与 `resources/renderer/assets/index-*.js`（含 `http://localhost:8080`、不含生产域名），故 exe 哈希与 19:47 版相同；"含最新修复"必须同时给 payload 指纹，不能只引用 exe 哈希（取代第三轮 `a676f9e5…` 的旧口径说明，旧产物证据仍保留在 `packaged/evidence-r12/`）。
- **R-4 iOS 投屏动态帧率：通过**——11s 交替 swipe 期间双口径：health `frames` 增量 **53.51 / 57.70** fps、`__phoneBeam.decoded` **53.59 / 53.51** fps，均 ≥25（`health_ge25/decoded_ge25=true`），对照开发态 41.83 / 53.84；O-5 的 <25 仅存在于 Android 静态画面采样口径，iOS 动态场景不成立。证据 `docs/42-evidence/DEV-DC06-RT/evidence/r45-ios/r45-ios-packaged.json`，脚本 `dev/rt-r45-ios.cjs`。
- **R-5 iOS 反控：部分通过（带明确无 oracle 标注）**——镜像帧前后 `mean_diff`：`swipe` 84.999（App 内滚动落地）、`home` 96.092（回 iOS 桌面）；`back` 0.621，照片详情页发出 back 后仍为全屏照片，独立脚本 `dev/rt-r5-ios-back.cjs` 复核仍未回网格 → 记为「桥返回 ok、**无设备侧 oracle**」，不以桥 ok 冒充通过。文本：`dev/rt-r5-ios-text.cjs`（主页→Dock Safari→iOS 26+ 底部地址栏）ASCII `OPSRT` 落字（地址栏 `opsrt` + 联想词），再发「中文测试」不落字 → 与 Android 一致（phonebeam 上游仅 ASCII）。证据 `evidence/r45-ios/`、`evidence/r45-ios/text-oracle/`。
- **R-9 打包态 adb reconnect：通过（3 次采样 2 次通过，1 次偶发二次断连）**——run2 `["live","disconnected","live"]`；run3 `["live","disconnected","live","disconnected","live"]`（新端口、`new_health_200_after:true`、`iframe_port_changed:true`、OPS 派生 phonebeam `1→1`、`auto_recovered_without_manual_click:true`）；run1 自愈后约 18.3s 二次断连，20s 取样点落在 disconnected 判未通过（该次 JSON 被后续 run 覆盖，数值仅记于证据 README）。结论：`adb reconnect` 会引发**两次** phonebeam 退出，`MAX_RESTARTS=2` 加 D-10「失败也消耗退避」恰好覆盖；样本 3 次不足以定稳定性。证据 `evidence/r9-adb-reconnect-packaged/`，脚本 `dev/rt-r9-reconnect.cjs`（新增 `OPS_RT_TARGET=packaged`：打包 origin/端口/证据目录分离）。
- **R-6/R-7/R-8 新产物真机 AI 闭环：未通过（无新增通过证据）**——两次打包态复跑：run1 R6 FAIL（模型读图后自述"手机停在桌面、没有『WLAN 和互联网』"，未生成待确认卡）、R7 FAIL（点选 iOS 行后未建立 AI 授权，模型报 `device_grant_missing`，"请用户选择设备"两次 422 `device_invalid_args`）、R8 PARTIAL；run2 R6 FAIL（未建立授权）、R7 FAIL（授权建立但会话报 `phonebeam exited (4294967295)`）、R8 PARTIAL。证据 `packaged/evidence-r12-run2/rt-r678-packaged.json`。
- **R-12 工作台镜像/控制条（新产物）：未完成（运行时会话启动失败）**——21:00 后 `packaged/rt-r12-mirror.cjs` 连续 4 次 `device_start_failed: phonebeam exited (4294967295)`；用 `RT_PHONEBEAM_EXE` 走「高级覆盖 exePath」指向可用运行时后 `start.ok` 但会话即刻 `ended/disconnected`、无帧。
- **O-7（本轮阻塞项，未修）**：随包 `desktop/node_modules/phonebeam/npm/bin/phonebeam.exe`（自报 0.1.0，2,931,200 B，SHA-256 `544F6EDB2C34818E27B5E32547B8CA0920661BFB52319FBF6DD0B7A8B96FA5D2`，与 `app.asar.unpacked` 内一致）在 21:00 后对 Android 任何参数都立即退出（应用实际参数 `android --port 0 --serial <android-serial，脱敏 6d70…ef> --max-size 1280 --bit-rate 8000000 --fps 60`；退出码 4294967295、无 stdout/stderr，`RUST_LOG=debug` 仅到 `scrcpy: [server] INFO: Device ...`），iOS 在 `event=ready` 后约 2s 退出；同设备同参数用 `F:\code\project\CTS\phonebeam\target\release\phonebeam.exe`（3,567,616 B，0.1.2 系）正常 streaming（health 200、756×1600、avc1）。同期 logcat `OMX-VENC ... async_venc_message_thread interrupted to be exited` 反复出现。故判定失败**不在打包产物代码路径**（同产物 20:0x–20:3x 的 R-4/R-5/R-9 正常出帧），而在随包运行时/编码器竞争（外部 CTS 常驻 18099 与 OPS 会话并存、0.1.0 exe 退出信息缺失，与 O-1 版本口径不符）。下一步：单机隔离（暂停外部 CTS）复跑，或把随包运行时对齐 0.1.2 后重打包，再补 R-12 镜像/控制条与 R-6/R-7/R-8 的打包态证据。
- 人工项（不阻塞其余项）：`docs/42-evidence/DEV-DC06-RT/r9-manual-checklist.md` 一页版，A1–A3 Android 物理拔线 20s 重插 / B1–B2 Android 撤销 USB 调试授权 `unauthorized` / C1–C4 iPhone 锁屏或取消信任 `unpaired`，含前置基线、预期现象、证据回填方式与 `## 执行记录` 待填；禁止 `adb kill-server`、禁止重启 App 掩盖失败后记通过。
- 本轮无产品代码改动（仅新增/改造验收脚本与证据；`renderer/` 下临时诊断脚本已删除）。因此第三轮回归（desktop 54 pass、renderer 18 pass、server 相关 Go 测试 ok）继续有效，未重跑。
- 第四轮结束后仍未闭环：R-9 三项人工子项；R-5 iOS `back` 设备侧 oracle；R-6/R-7/R-8 与 R-12 镜像/控制条在新产物上的复验（被 O-7 运行时问题阻塞）。仍不标记 E-13 完成。

**第三轮（2026-12-18 晚间，R-2/R-3/O-5 复验、R-9 自动断连与 R-12 iOS 打包态补跑）**

- R-2/R-3/O-5（Android OnePlus 6 真机，证据 `docs/42-evidence/DEV-DC06-RT/evidence/r235-o5-android/r235-o5-android.json`）：**O-5 关闭**——静态 Settings 空闲 9.2 fps 属静态不发帧；Chrome 持续滑动 11s 平均 decoded **30.5**、health frames 增量 **30.6**（`active_ge25:true`），旧 <25 为静态采样统计口径。**R-3 rotate 通过**（Chrome 页面）：health `606×1280→1280×606`、adb 截屏 `1080×2280→2280×1080`，`rotate_changed:true`；恢复后 `user_rotation=0,accelerometer_rotation=0`、health 回到 `606×1280`（health 的 `rotation` 字段仍为 0，方向以宽高交换+截屏尺寸+adb 为准）。滚轮（`wheel_changed:true`）与右键返回（`right_back_home:true`，焦点回 SettingsHomepageActivity）设备侧落地通过。中文/Unicode 文本 `deviceSendInput` 返回 `{ok:true}` 但 uiautomator dump 不落字，仅 ASCII 落字（`text_oracle:"ascii_only"`，phonebeam 上游行为）；按 §10.8/G8 做最小修复：`server/internal/app/agent_tools_device.go` 的 `device_text` 描述与 `renderer/pages/agent/DeviceTextInput.tsx` placeholder 明确 Android 仅支持 ASCII、中文请用户人工粘贴，并补单测断言。
- R-9 自动化断连（安全触发 `adb reconnect`，不碰设备设置/不撤销授权/不清数据；证据 `docs/42-evidence/DEV-DC06-RT/evidence/r9-adb-reconnect/r9-adb-reconnect.json`）：**自动部分通过**——`state_sequence=["live","disconnected","live"]`，断线时设备坞显示「连接已断开」/「画面连接已断开，正在重连…」，无需人工点击即恢复新端口 iframe streaming、新 health 200、旧 health 失效（`iframe_port_changed:true`、`auto_recovered_without_manual_click:true`）；OPS 派生 phonebeam `1→1` 无堆积、脚本退出后 0（外部 CTS phonebeam 不计且未 kill）。本轮暴露并修复 4 个缺陷（均补单测）：
  - D-7：`desktop/src/device-connector/manager.ts` 的 `onEvent` 监听器实际只收到 payload，IPC `kind` 收到对象被 preload 丢弃，断线事件到不了渲染器；改为按事件名分别包装 `cb('session-state', payload)` 等。
  - D-8：`onEnded` 与 `child exit` 重复触发并发重启，且同名 `sessionId` 重启覆盖 transport 句柄导致旧回调误触发新会话、堆积 phonebeam；`handleExit` 断开态早退、`restartEntry` 先停旧会话再启动、transport 回调绑定本次 handle、同名启动先停旧句柄。
  - D-9：重启换端口后 `renderer/lib/use-device.ts` 仍持旧 `embedUrl/wsUrl/healthUrl`；收到 `live` 事件后重新 `deviceStartSession` 更新三 URL（设备缓存暂空时 600ms×8 重试）。
  - D-10：重启尝试失败一次即 `ended/restart-failed`，未按下一档退避重试；改为失败也消耗一次尝试并按下一档退避，耗尽 `MAX_RESTARTS=2` 才置 ended。
  - R-9 仍待人工子项（无自动证据）：Android 物理拔线 20s 并重插；Android 设置→开发者选项→撤销 USB 调试授权（`unauthorized`）；iPhone 锁屏/取消信任（`unpaired`）。adb 无法驱动授权/信任，不得以 `adb reconnect` 冒充。
- R-12 打包态 iOS 补跑（iPhone 重新附着 USB/PnP 为 Apple iPhone 后）：**通过**——沿用既有打包产物 `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe`（SHA-256 `a676f9e5ff67f908a798319a215742e56286e80b7de6ec5bfda19e93ff8afa2c`，含 D-1..D-6；本轮未重新打包）：`packaged/evidence-r12/r12-mirror/r12-mirror.json` 显示发现 Android+iOS 均 `device/usb`；iOS 工作台 iframe `http://127.0.0.1:52118/?embed=1` `streaming/ready=true`、health 200 `1170×2532` `video/hevc`，控制条 13 键，`rotate` 返回 `{ok:false, code:'device_action_not_supported'}`；Android 同步复验通过（14 键，streaming，health 200 `606×1280`，home/back ok）。同目录保留 `android-workspace.png`/`ios-workspace.png`/`workspace-devices.png`。
- 第三轮回归：`desktop` `pnpm build` + `node --test test/device-connector-manager.test.cjs test/device-connector-session.test.cjs test/device-connector-transport.test.cjs` **54 pass / 0 fail**；`renderer` `node --test tests/device-workspace.test.mjs tests/device-embed-methods.test.mjs` **18 pass / 0 fail**；`server` `go test ./internal/app -run 'TestDeviceConnectorCatalogShape|TestDeviceConnector' -count=1` ok。
- 第三轮结束后仍未闭环：R-9 三项人工子项；R-4 iOS fps 仍沿用第一轮 18.6<25（本轮未重测）；R-5 iOS 除 rotate 外设备侧 oracle 仍缺；最新 R-9/R-3 修复未进入打包 exe（仅开发态验证）；中文输入仅明确限制为 ASCII。仍不标记 E-13 完成。

**第二轮（2026-12-18 下午，真实视觉模型接入后收口）**

- 真实视觉模型网关（OpenAI 兼容 `http://127.0.0.1:3425/v1`，密钥不落证据）作为服务端 provider 接入后自检：`auto/deepseek-v4.1-flash` 的 `core_ok/chat_ok/tools_ok/vision_ok` 全 true；`gpt/auto` 不支持工具调用，未用于 agent 闭环。能力快照 `model_vision_ok=true`（`evidence/env/model-selftest.json`、`evidence/env/capabilities-with-vision.json`）。
- 第二轮暴露并修复 3 个新缺陷（均补回归测试，按 `DEV-DC06` 提交）：

| 缺陷 | 根因与修复 | 复测结果 |
|---|---|---|
| D-4（blocking） | `server/internal/ai/client.go` 的 `Message.MarshalJSON()` 对 `role=tool` 只输出文本，丢弃 `ai.Message.Images`，`device_observe` 截图到不了模型。新增 `outboundMessages`：tool 消息保持纯文本，紧随其后追加一条 user 多模态消息承载截图（`image_url`）；新增 `TestToolMessageImagesSerializedForModel` | R-6/R-7 真实模型能读到截图：Android 点按「WLAN 和互联网」进入 SubSettings，追问能描述当前页；iOS 点按 App Library 中的「小红书」打开首页 |
| D-5（high） | 人工接管/撤销租约只改 grant，不清绑定该租约的待确认 `device_command` 卡；`DeviceActionCard.resolveState` 未把 `agent_action.status='rejected'` 映射为已取消（刷新后错显待确认）。`revokeDeviceGrant` 增加 `cancelPendingDeviceCardsForGrant`（落 rejected + `finished_at` + `action.updated` 事件）；`resolveState` 映射 `rejected→cancelled`；新增 `TestDeviceHandoffCancelsPendingCard` 与卡片单测守卫 | R-8：接管后 DB `rejected`、SSE 即时与硬刷新后 UI 均「已取消」、卡片命令数 0、租约 `revoked`、状态条 `human_owned`；取消场景同样无命令行 |
| D-6（high） | 桌面 `manager.ts` 仅在设备清单变化时 sync，而服务端以「最近 sync ≤20s」判 `desktop_online`；启动/空闲 20s 后建租约恒 409 `device_offline`（App 启动 20s 后选设备必失败）。增加 `SYNC_KEEPALIVE_MS=8000` 心跳重报缓存快照，开关关闭/退出停止；新增 2 个 manager 单测 | 打包态 R-6/R-7/R-8 连续真机复验均能建租约并通过 |

- 第二轮真机状态（物理 OnePlus 6 + 物理 iPhone，真实模型 `auto/deepseek-v4.1-flash`；证据 `evidence/model-r678/` 开发态、`packaged/evidence-r12/` 打包态）：
  - **R-6 通过**（开发态 PASS + 打包态 PASS）：发「请先查看当前手机画面，然后点按屏幕上的『WLAN 和互联网』…」→ 真模型调用 load_tool_domain/device_observe 看到截图 → 生成单张 tap 卡 → 正常点击确认 → 命令 succeeded → adb 焦点由 SettingsHomepageActivity 变为 SubSettings（WLAN 页）、截屏哈希变化 → 追问能描述「WLAN 和互联网」页；全程无批量入口。
  - **R-7 通过**（开发态 PASS + 打包态 PASS）：选 iOS 发「查看当前画面并点按一个清晰可辨认的按钮/图标…只点一次」→ observe→单张 tap 卡→确认→succeeded→截屏哈希变化→追问能描述打开「小红书」后的首页笔记流。
  - **R-8 通过**（开发态 PASS + 打包态 PASS）：①取消待确认卡：UI「已取消」、DB rejected、命令数 0；②待确认时点「人工接管」：正常 click 不被遮挡（`elementFromPoint` 命中按钮本身、无浮层，O-4 复核关闭），状态条 `human_owned`，租约 `revoked`，卡片 DB rejected / UI 即时与刷新后均「已取消」、命令数 0。
  - **O-4 复核关闭**：旧 harness 失败是隐私弹窗时序问题；本轮 `dismissPrivacyAndAudit` + 正常点击（非 force）通过。
  - **R-9**：进程回收（开发态/打包态退出后本 harness 派生 phonebeam=0）沿用通过；物理拔插、Android 取消 USB 调试授权、iPhone 锁机/取消信任需人工单步配合，仍待人工执行。
  - **R-12 重建并复验**：第二轮 `pnpm package` 产物 `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe`（246,588,416 B，SHA-256 `a676f9e5ff67f908a798319a215742e56286e80b7de6ec5bfda19e93ff8afa2c`，17:48:10）含 D-1..D-6；台账 `packaged/evidence-r12/env/packaged-product-rebuilt.json`。打包态真机 R-6/R-7/R-8 均 PASS；Android 工作台复验（`packaged/evidence-r12/r12-mirror/r12-mirror.json`）：iframe 加载 `http://127.0.0.1:<port>/?embed=1`，`state=streaming/ready=true`，health 200（606×1280 avc1），控制条 14 键可见，home 下发后 adb 焦点由 Settings 回到 launcher（`ok:true`）；iOS 工作台/控制条打包态单独复验因 iPhone 在收尾时脱离 USB（PnP 无 Apple 设备）未再重跑，iOS 打包态闭环以 R-7 实机 observe→tap 通过为准。
  - **O-5 仍开放**：打包态 Android 工作台采样 fps 0–3（`decoded` 45→48）仍低于 25 标准；iOS 帧率与 Android rotate 方向未重新测量，保留为未修观察项。
- 第二轮回归：`go test ./internal/ai -count=1` ok；`go test ./internal/app -run 'TestDevice' -count=1` ok；`renderer` `pnpm test:unit` 398 pass / 0 fail；`desktop` `node --test test/device-connector-manager.test.cjs` 21 pass / 0 fail。
- 因此 DEV-DC06 剩余未闭环仅：R-9 物理拔插/未授权人工项、R-2/R-3/R-4/R-5/O-5 的覆盖缺口（iOS 其余动作设备侧 oracle、中文输入/滚轮/右键返回、fps<25、rotate 方向）；仍不标记 E-13 完成。

**第一轮（2026-12-18 上午，D-1/D-2/D-3 修复与复测）**

- 证据与复现脚本：`docs/42-evidence/DEV-DC06-RT/`（汇总 `README.md`；开发态 `dev/README.md`；打包态 `packaged/README.md`；修复前对照 `evidence-before-fix/`）。
- 环境：Windows 11 + 物理 Android OnePlus 6（ONEPLUS_A6000）+ 物理 iPhone；真实 Electron 桌面端 + 真实 `phonebeam@0.1.2` 运行时；未使用 mock 夹具，未以模拟模型冒充真视觉模型。
- 第一轮真机验收暴露 3 个缺陷并已按 `DEV-DC06` 修复、补单测/E2E 后重建 desktop 复测：

| 缺陷 | 根因与修复 | 复测结果 |
|---|---|---|
| D-1（high） | `desktop/src/main.ts` 的 `will-frame-navigate`/`will-redirect` 只豁免 `businessOrigin`。新增 `desktop/src/device-connector/loopback-origin.ts` `isDeviceConnectorLoopbackUrl`：仅放行回环主机（127.0.0.1 / localhost / [::1]）带显式端口的 `/?embed=1`、`/embed.js`、`/health`、`ws://.../ws`；两处守卫增加该豁免 | R-2/R-4 内嵌帧加载到 `127.0.0.1:<port>/?embed=1`，health 可采（不再 about:blank、零请求） |
| D-2（medium） | 桌面桥 `manager.sendInput` 未按会话平台拒绝 iOS 不支持动作。新增 `desktop/src/device-connector/action-policy.ts` `unsupportedDeviceActionMessage`，`manager.sendInput` 与 `command-runner` 共用；iOS `rotate` 返回 `{ok:false, code:'device_action_not_supported'}` 且不调输入发送器、记审计 | R-5 rotate 下发返回 `device_action_not_supported`；UI 仍隐藏 rotate 按钮 |
| D-3（medium） | phonebeam 实测 iOS 已连接 state=`usb`，`phonebeam-transport.ts` 直接透传导致 `POST /desktop/device-connectors/sync` 整包 422 `device_invalid_args`，`agent_device` 为空。`toSummary` 改经 `normalizeDeviceState`（`device/usb→device`，`unauthorized/unpaired/offline` 保留，其余→`unknown`） | `/api/v1/agent/devices` 返回 Android+iOS；对话设备选择器两行 enabled；可建立 active 租约并人工接管撤销至 `revoked` |

- 修复后真机状态（详细数值与证据文件见 `docs/42-evidence/DEV-DC06-RT/dev/README.md`）：
  - R-1 通过（带保留）；R-2 部分通过（画面已加载，平均估算 fps 4.8 <25，rotate 方向未实测到变化）；R-3 部分通过（home 经 adb 焦点证实、tap/swipe 截图哈希变化；中文输入/滚轮/右键返回未验证）；R-4 部分通过（画面已加载，平均 fps 18.6 <25）；R-5 部分通过（D-2 已通过；iOS 其余动作设备侧落地未验证）；R-8 部分通过（D-3 已通过；租约 active→revoked，状态条 `no_vision` 未到 `human_owned`）；R-9 仅进程回收复测（物理拔插待人工）；R-10 通过（带保留）；R-11 开发态进程计数 0（10 分钟浸泡沿用打包态 t10=0）；R-12 为修复前打包产物验收，待 `pnpm package` 重建后复验。
  - 回归：`desktop` 单测 946（939 pass / 7 skipped / 0 fail）；`renderer/e2e/device-*.spec.ts` 14 passed；新增 `device-loopback-origin.test.cjs`、D-2/D-3 单测与 D-1/D-2/D-3 E2E 回归。
- 未闭环阻塞与需人工配合：
  - **R-6/R-7（真视觉模型）**：环境仅有本地模拟模型（`model_vision_ok=false`）。需用户提供：① OpenAI 兼容且支持图片输入的接口地址（以 `/v1` 结尾）；② API 密钥；③ 支持 vision 的模型名。最小步骤：桌面端「设置 → AI 模型（模型供应商）」添加供应商并勾选该模型 →「保存并测试」（自检需「对话/工具调用/看图」通过）→ 设为默认（主力模型）→「设置 → 手机设备」开启总开关并同意截图发送 → 确认能力快照 `model_vision_ok=true` 后重跑 R-6/R-7。
  - **R-9 物理拔插/重连、R-1 拔线 20s 离线与未授权/未信任状态**：需人工在投屏中拔线、锁机/取消 USB 调试授权等配合后复测。
  - **O-5 帧率/旋转**：Android 4.8 fps、iOS 18.6 fps 低于 25 fps 标准；Android rotate 后分辨率/旋转未变，需复核帧增量口径、设备旋转锁定与 health 上报。
  - **O-4 浮层遮挡**：对话页「智能体隐私说明」遮罩残留会拦截设备坞 `device-handoff`，当前需 force click，待核对弹窗关闭时机。
  - 因此 DEV-DC06 尚未满足全部 DoD，不标记 E-13 完成。

### 10.7 守卫与红线更新

- `scripts/g02-structure-guard.mjs` 会统计路由数、迁移数、feature flag 数；本次新增路由（§5.1）、1 个迁移（00144）、1 个 flag（`device_connector`）属于**已登记结构增量**，必须在对应 D 编号（D-233+）与 `docs/90` 中登记后更新守卫基线；不得跳过或用通配忽略。
- 既有 HC-01~31 与 `agent_catalog_test.go` 的目录自检、`agent_tools_ai27_test.go` 形状守卫：新增工具按 §6.1 精确登记，加入相应形状断言（`device_*` 的 domain、Kind、Path、Fixed）。
- `renderer/tests/*` 中 Shell 导航冻结断言保持不变；设置入口「28 项」计数断言若存在，改为 29 项并在文档同步（§15）。
- E2E 边界守卫（`renderer/tests/e2e-boundary.test.mjs`）：新增用例不得写仓库根 `output/` 根层，截图写入 `.playwright-results/` 或 `../output/playwright/`。

### 10.8 不得假通过

- 单元/集成/E2E（夹具）全绿只证明机制；**真机验收（§10.6）未做的项必须在验收记录写明「未验证」与风险**。
- 不得把 `device_text` 中文输入在夹具里的成功写成真机支持，除非 R-3/R-5 有真机实录。
- 不得把「模型提示词禁止点发布」写成「系统已阻止点击发布」。

---

## 11. 分期任务拆分（编号 `DEV-DC00`～`DEV-DC07`）

> 难度口径沿用规划：S ≤3 人日、M 4–10 人日、L 2–4 周。每个任务独立提交（`DEV-DC0x: …`），一次一个编号，不混合。
> **并行开发工单与派发排程见 `docs/45-1-安卓与iOS设备连接器并行开发任务拆解.md`**（把本节拆成 21 个带独占文件清单的工单与 7 个波次；两文档冲突时以本文契约为准，工单归属以 45-1 为准）。

| 编号 | 任务 | 难度 | 依赖 | 交付物 / 验收 |
|---|---|---|---|---|
| **DEV-DC00** | P0 技术验证 spike（D-01/D-02 已拍板，验证内嵌与打包方案） | S（1–2 天） | — | 完成 §2.7 十三项真机验证（含 P0-11 forge 打包/asar.unpack、P0-12 `<phone-beam>` 方法事件手势、P0-13 业务窗加载 embed.js、P0-8 断网无外联）并写 `docs/42-evidence/DEV-DC00/`；跑通 `pnpm add phonebeam@0.1.2 --save-exact` 与 `pnpm package`；本文 §2.8 追加实测结论；不通过项给出回退结论 |
| **DEV-DC01** | pnpm 依赖 + 桌面运行时管理与设置面板 | M（4–8 天） | DC00 | `desktop/package.json`（`"phonebeam":"0.1.2"`）+ `pnpm-lock.yaml`、`forge.config.cjs`（`asar: { unpack: '**/node_modules/phonebeam/**' }`）、`THIRD-PARTY-NOTICES.md`；`desktop/src/device-connector/{types,phonebeam-transport,manager}.ts`（打包态/开发态 exe 解析、`listPhoneDevices/startPhoneBeam` 超时包装）、`ipc/device.ts`、preload/`desktop-presentation.d.ts`、本地设置键；`renderer/pages/settings/LocalDevices.tsx`、`settings-registry.ts`（localPanel `devices`）、`DesktopSettingsContent.tsx`；环境自检（运行时版本 0.1.2/ADB/Apple 服务）、许可与源码链接、高级路径覆盖、画质、总开关、最近操作；Node 测试（含打包路径助手）+ 设置 E2E（light/dark/960 截图）；**不含 AI** |
| **DEV-DC02** | 设备发现 + 会话 + 内嵌实时画面与人工反控 | L（1–1.5 周） | DC01 | `session-registry.ts`（viewer 引用计数 + active_grants 对账回收）、`capture-surface.ts`（加载 `session.embed` 的隐藏窗口，先测出帧与 capturePage）；`renderer/lib/{device-embed,device-bridge,use-device}.ts`、`DeviceEmbed.tsx`、`DeviceScreen.tsx`、`Devices.tsx`（`/agent/devices` 路由）、`DeviceControlBar`（控制条按钮调 `el.key/el.text/el.keyframe`）、`DeviceTextInput`、`deviceSaveScreenshot`、全屏；设备列表 chips/空态/组件加载失败态；单测（device-embed/methods/device-phase）；E2E 工作台用例；1440/1024/960 截图。**不含 AI 工具与服务端** |
| **DEV-DC03** | 服务端数据、租约、命令账本与接口 | L（1.5–2 周） | DC00（可与 DC02 并行） | 迁移 00144（5 张表）、`agent_workbench.go` flag、`device_connector_{sync,grants,commands}.go`（含 target-requests/dismiss、卡片取消、active_grants、capabilities.ai_consent）、§5.1 全部端点、错误码、审计、清理任务、桌面通道 `client/device.ts` 全部函数；Go 测试 §10.2 除 AI 工具/截图/vision 外的全部；flag 默认关 |
| **DEV-DC04** | 智能体工具 + 观察截图链 + 命令执行 | L（1.5–2 周） | DC02、DC03 | `agent_tools_device.go`（9 工具、`deviceCommandModelProject`）、`agent_catalog.go`/`agent_run.go`/`agent_modes.go`/`agent_capabilities.go`/`agent_context.go` 增量；`device_connector_commands.go` 的 `/tools/device/*` 与 wait/receipt 截图转存/附件注入；桌面 `command-runner.ts`（`ws@8.23.1` 直连 `session.ws`）、截屏面取图（`capturePage`）、grant pending 轮询与 device-ack；Go 测试 `TestDeviceObserveFlow/WriteRequiresCard/ModelVisionGate/HardForbidden/ModelProject/SideChat*`；`TestDeviceObserveImageReachesModel`；Node 命令轮询测试 |
| **DEV-DC05** | AI 对话设备坞 + 确认卡 + 选择弹窗 | L（1–2 周） | DC04 | `DeviceDock.tsx`、`DeviceActionCard.tsx`、`DevicePicker.tsx`、ActionCards 新分支、Agent 工具栏按钮、`device-api.ts` 全量；7 态控制条、人工接管/停止、遮罩与禁用规则；E2E `device-ai-loop` / `device-redline`；1440 light/dark + 1024 + 960 截图；空态/异常/降级文案逐条验证 |
| **DEV-DC06** | 真机验收（含打包安装包）+ 文档与记录收口 | M（3–5 天） | DC05 | §10.6 R-1~R-12 真机证据（R-12 必须是 `pnpm package` 产物）；`docs/04/05/06/08/16` 实施记录与 `docs/90` D-233+；`g02-structure-guard` 基线更新；设置 28→29 文案同步；`THIRD-PARTY-NOTICES.md` 与许可页截图留档；验收报告写清已验证/未验证/风险；只在全部 DoD 满足后标 E-13 完成 |
| **DEV-DC07**（可选，后续） | 扩展：Android UI 树（`uiautomator dump` 文本层）、无线 ADB、scrcpy 适配器、iOS 截图轮询降级 | L | DC06 | 另立设计条目并入本文后续版本；不改变 v1 的逐张确认与禁区 |

> 关键路径：DC00 → DC01 → DC02 → DC04 → DC05 → DC06；DC03 可在 DC00 后与 DC01/DC02 并行。任何一期在 flag 关闭时都必须是对现网零影响的（UI 如实隐藏/禁用）。

---

## 12. 风险清单

| 风险 | 概率 | 影响 | 缓解 | 剩余风险 |
|---|---|---|---|---|
| Electron 44 内嵌页解不了 iOS HEVC | 中 | iOS 投屏不可用 | P0-4 先验；失败则 iOS 降级截图轮询或换方案并改本文 | 若失败，iOS「实时画面」无法按期 |
| WS 多客户端不广播 | 中 | 显示面与截屏面/主进程指令抢连接 | P0-2 先验；失败走 §7.4 后备方案（iframe + health 轮询 + IPC 转发输入） | 帧率下降 |
| PhoneBeam 本地 WS 无鉴权被本机网页利用 | 中 | 隐私/误操作 | §9.3 按需启动、随机端口、短命会话；后续 fork 加 token（需按 GPL 公开修改） | 使用期间仍有本机端口暴露 |
| **GPL-3.0 随包分发合规（D-01 已选）** | 高 | 法务/商业发布 | §2.5 义务清单（LICENSE、NOTICES、源码链接、不改代码、发布前法务评审）；`THIRD-PARTY-NOTICES.md`；`require('phonebeam')` 单文件隔离 + embed.js 运行期加载不打包 | 对外商业分发前仍需法务确认聚合边界；若不接受 → 改回外部可选运行时（只改 `phonebeam-transport.ts` 与打包配置） |
| **electron-forge + pnpm 打包后 exe 不可执行** | 中 | 打包版设备功能全挂 | P0-11 必测 `pnpm package` 产物 `app.asar.unpacked`；备选 `extraResource` 复制 `node_modules/phonebeam`；打包自检脚本纳入 DC06 |
| **上游 `embed.js`/`<phone-beam>` 行为与文档不一致（事件/方法/手势/样式）** | 中 | 控制条、状态条或手势缺失 | P0-12/13 用真实 Electron 逐项验证；`DeviceEmbed` 封装隔离；兜底 iframe + 主进程 WS；冻结 0.1.2 不随升级 |
| **0.1.2 新包供应链/被 Defender 拦截/隐藏外联** | 中 | 安全与可用性 | P0-8 断网+抓包审计；P0-11 记录 Defender 表现；发现异常立即停用回退（`DeviceTransport` 隔离）；`pnpm-lock.yaml` 锁 integrity |
| 无 UI 树导致视觉操作不稳、模型幻觉坐标 | 高 | AI 步骤多、失败率 | 先 observe 后动作；卡片缩略图；逐张确认；失败不自动重试；提示词约束 | 仍需人工盯屏确认（设计使然） |
| 逐张确认效率低，用户嫌慢 | 高 | 体验 | 如实告知；提供「人工接管」自己操作；任何批量审批需另立决策改 D-117，不在本期 | 复杂多步任务体验受限 |
| 中文文本输入不支持 | 中 | 表单填写受限 | P0-6/7 实测（`el.text` 与主进程 WS 双通道）；不支持则在工具描述与 UI 文案如实限制 | Android/iOS 行为不同 |
| 锁屏/开发者模式/DDI 失败 | 中 | iOS 首次连接失败 | 设置页指引 + 设备坞状态如实提示；`devmode` 引导链接 | 依赖用户手动操作 |
| flag 结构守卫/迁移号冲突 | 低 | CI 失败 | 开工前核对最大迁移号与 `g02` 登记流程 | — |

---

## 13. 附录

### 附录 A · PhoneBeam WS 协议速查（来源：README「直接连 WebSocket + WebCodecs」）

> v1.1 起该协议**仅由主进程 `command-runner.ts`（AI 动作注入，经 `ws@8.23.1`）与后备方案使用**；画面显示交给官方 `<phone-beam>`，不由我们实现解码器。字段若随版本变化，以冻结的 `0.1.2` 行为为准（附录 F）。

| 方向 | 类型 | 字段 |
|---|---|---|
| S→C 文本 | `config` | `platform:"android"|"ios"`, `device`, `codec`（如 `avc1.640020` / `hvc1.…`）, `mime:"video/avc"|"video/hevc"`, `description`（base64 avcC/hvcC）, `width`, `height`, `rotation` |
| S→C 文本 | `size` / `rotation` | `width,height` / `degrees` |
| S→C 文本 | `status` / `error` / `ended` | `state,detail` / `message` / `reason` |
| S→C 二进制 | 帧 | `u8 0x01`、`u8 keyframe(0|1)`、`u64 BE pts_us`、AVCC/HVCC 样本 |
| C→S 文本 | `tap` | `{type,x,y}` 0..1 显示方向 |
| C→S 文本 | `swipe` | `{type,x1,y1,x2,y2,duration_ms}` |
| C→S 文本 | `key` | `{type,name}`，name ∈ 15 个键名 |
| C→S 文本 | `text` | `{type,text}` |
| C→S 文本 | `scroll` | `{type,x,y,dx,dy}` |
| C→S 文本 | `keyframe` | `{type}` |
| HTTP | `GET /health` | 计数与当前状态（codec、宽高、fps 计数、错误等） |

> 该协议是第三方实现的公开文档；若其版本升级改变字段，处理方式：`PhoneBeamTransport` 版本号白名单（建议冻结在 P0 验证的确切版本 `0.1.2`），其它版本提示「未验证的运行时版本」并仍允许只读观察、禁用写类工具。

### 附录 B · 模型工具注册片段（规范，写进 `agent_tools_device.go`）

```go
func deviceConnectorTools() []AgentTool { return []AgentTool{
  {Name: "device_list", Domain: "device", Kind: toolR, Method: "POST", Path: "/tools/device/devices",
   Description: "列出本人已连接的真实手机（名称、平台、在线、是否有授权）。", MinRole: roleEditor},
  {Name: "device_request_target", Domain: "device", Kind: toolR, Method: "POST", Path: "/tools/device/target-requests",
   Description: "当前没有设备租约时，请用户在本机选择要交给 AI 的手机与权限范围；不要替用户猜测目标。", MinRole: roleEditor},
  {Name: "device_request_handoff", Domain: "device", Kind: toolR, Method: "POST", Path: "/tools/device/handoff",
   Description: "请求人工接管：立即撤销 AI 对手机的授权。", MinRole: roleEditor},
  {Name: "device_observe", Domain: "device", Kind: toolR, Method: "POST", Path: "/tools/device/commands",
   Description: "读取手机当前屏幕截图与设备状态；写动作后必须重新观察，失败不要自动重试。",
   Params: []ToolParam{pBody("note", `{"type":"string","maxLength":80}`, false, "U")},
   Fixed: map[string]any{"action": "observe"}, Project: deviceCommandModelProject, MinRole: roleEditor},
  {Name: "device_tap", Domain: "device", Kind: toolW, Method: "POST", Path: "/tools/device/commands",
   Description: "点按手机屏幕归一化坐标 (x,y)，0..1。写类动作只生成确认卡，须用户逐张确认后执行。",
   Params: []ToolParam{
     pBody("x", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
     pBody("y", `{"type":"number","minimum":0,"maximum":1}`, true, "U"),
     pBody("reason", `{"type":"string","maxLength":120}`, false, "U")},
   Fixed: map[string]any{"action": "tap"}, Project: deviceCommandModelProject, MinRole: roleEditor},
  // device_swipe / device_scroll / device_text / device_key 同构（参数见 §6.2）
}}
```

（`pBody/pPath/pBodyF` 等辅助函数、`ToolParam`/`AgentTool` 字段以 `agent_tools_ai27.go` 与 `agent_catalog.go` 现有定义为准；`deviceCommandModelProject` 照 `computerCommandModelProject` 在结果投影中剥离 `grant_id/card_id/approval_hash/request_id`。）

### 附录 C · `device_command` 卡片与既有 ActionCards 的对接字段

- 复用既有 action card 表（同 `agent_action_card` / `agent_computer_command.card_id` 外键先例，开工时核对表名），新增 `tool_name='device_command'` 与 `payload` schema：
  ```json
  { "device_id": "uuid", "device_name": "ONEPLUS A6000", "platform": "android", "short_id": "a1b2c3d4",
    "action_kind": "tap", "payload": { "x": 0.52, "y": 0.38, "reason": "点开「数据中心」入口" },
    "preview_snapshot_id": "uuid", "generation": 2, "approval_hash": "…" }
  ```
- 渲染器 `DeviceActionCard` 仅消费服务端下发的 `summary / state / preview_snapshot_id / post_snapshot_id / error_code / error_message`；`approval_hash` 不出现在 DOM 文本中，只在「确认执行」请求体里回传。
- 既有「待确认卡片列表」环境块与 `get_context` 自动包含该卡（通用机制）。

### 附录 D · 待同步的既有文档条目（DEV-DC06 时执行）

| 文档 | 同步内容 |
|---|---|
| `docs/04-需求与功能分级.md` | 新增 E-13 对应 FR 条目（P1，桌面端，依赖 device_connector flag）与安全边界 |
| `docs/05-业务流程与交互.md` | 设备工作台/设备坞/确认卡/选择弹窗交互摘要，指向本文 §8 |
| `docs/06-数据与技术架构.md` | 5 张表、接口端点、桌面模块、WS 协议与 `DeviceTransport` |
| `docs/08-开发与测试计划.md` | DEV-DC00~DC06 任务与验证结果 |
| `docs/16-系统智能体设计.md` | `device` domain 与 9 个工具、能力投影、侧问/子智能体限制 |
| `docs/90-决策与变更记录.md` | D-233（设备连接器环境总决策）及 §15 各分项拍板记录 |
| `docs/design/desktop-v2/01-桌面端UI重设计规范.md` | 设置入口 28→29；新增 4 个 UI 页面/组件的 Studio v7 规格引用本文 |
| `docs/design/未实现功能实施规划-2026-12-15.md` | E-13 状态：设计完成（本文），实施后按任务更新 |

### 附录 E · 逐项 `data-testid` 总表（E2E 契约）

`agent-device-toggle`、`device-dock`、`device-control-bar`、`device-control-state`、`device-control-detail`、`device-handoff`、`device-stop`、`device-dock-empty`、`device-dock-pick`、`device-picker`、`device-picker-row-<short_id>`、`device-picker-scope-observe`、`device-picker-scope-act`、`device-picker-consent`、`device-picker-submit`、`device-picker-cancel`、`device-action-card`、`device-action-card-state`、`device-action-card-confirm`、`device-action-card-cancel`、`device-action-card-thumb`、`device-action-card-post`、`devices-page`、`devices-list`、`device-row-<short_id>`、`device-stage`、`device-screen`、`device-control-<key>`、`device-session-info`、`device-ask-ai`、`devices-empty`、`local-devices-page`、`device-runtime-status`、`device-adb-status`、`device-ios-service-status`、`device-enabled-toggle`、`device-ai-consent-toggle`、`device-quality-balanced`、`device-start-<short_id>`、`device-refresh`、`device-text-input`、`device-text-send`、`device-text-cancel`、`device-stop-mirror`。

### 附录 F · pnpm 安装 + 内嵌式接入速查（v1.1 主路径）

**1) 安装（`desktop/`）**

```powershell
cd desktop
pnpm add phonebeam@0.1.17 --save-exact
# package.json → "dependencies": { "phonebeam": "0.1.17", ... }；pnpm-lock.yaml 一并提交
# node_modules/phonebeam/{package.json, LICENSE, README.md, README.en.md, llms.txt, npm/index.js, npm/index.d.ts, npm/embed.js, npm/embed.d.ts, npm/cli.js, npm/bin/phonebeam.exe}
```

**2) 主进程（`phonebeam-transport.ts` 唯一引用处）**

```ts
import { app } from 'electron'
import { join } from 'node:path'
import { listPhoneDevices, startPhoneBeam, resolveExe, type PhoneBeamSession } from 'phonebeam'

const exe = app.isPackaged
  ? join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'phonebeam', 'npm', 'bin', 'phonebeam.exe')
  : undefined                                   // 开发态交给包内 resolveExe()
const { devices } = await listPhoneDevices({ exe })
const session: PhoneBeamSession = await startPhoneBeam('android', {
  exe, serial: deviceId, port: 0, maxSize: 1280, fps: 60, bitRate: 8_000_000,
})
// session.embed  → http://127.0.0.1:<port>/?embed=1   （截屏面 / iframe 兜底）
// session.ws     → ws://127.0.0.1:<port>/ws            （AI 输入注入 / <phone-beam ws>）
// session.health → http://127.0.0.1:<port>/health      （出帧/健康探测）
session.onEnded((reason) => { /* 断线：置状态、通知渲染器、最多 2 次退避重启 */ })
session.stop()
```

**3) 渲染器（`device-embed.ts` + `DeviceEmbed.tsx`）**

```ts
// 1. 按 origin 去重加载 embed.js（不打包进 bundle）
const origin = new URL(session.embedUrl).origin                     // http://127.0.0.1:<port>
await loadScriptOnce(`${origin}/embed.js`)                          // <script async>，8s 超时
// 2. 创建官方 Web Component（Shadow DOM 纯画面，无控制栏）
const el = document.createElement('phone-beam') as PhoneBeamElement
el.setAttribute('ws', session.wsUrl)
el.style.width = '100%'; el.style.height = '100%'
host.appendChild(el)
el.addEventListener('ready', (e) => { /* e.detail = config */ })
el.addEventListener('stats', (e) => { /* e.detail = { fps, idle, decoded } */ })
el.addEventListener('ended', onEnded)
el.addEventListener('error', onError)
// 3. 自绘控制条 → 组件方法
el.key('home'); el.key('back'); el.key('recents')
el.tap(0.5, 0.5); el.swipe(0.5, 0.8, 0.5, 0.2, 300); el.text('你好'); el.keyframe()
el.status   // { ready, state, fps, idle, decoded, frames, config, error }
// 4. 兜底（P0-12/13 不通过时）：<iframe src={session.embedUrl} allow="fullscreen"> + 主进程轮询 session.health + 主进程 WS 发输入
```

**4) `forge.config.cjs`**

```js
packagerConfig: {
  asar: { unpack: '**/node_modules/phonebeam/**' },   // 必须；否则 app.asar 内 exe 不能 spawn（实测通配需前导 **/）
  executableName: 'OPS Desktop',
  extraResource: ['renderer'],
  ignore: [ /* 既有数组保持不动 */ ],
}
```

**5) 明确不做的事**

- 不 `require('phonebeam')` 于 `renderer/`；不复制 `embed.js` / `index.html` 源码进仓库；
- 不自写 WebCodecs 解码页/协议客户端替代 `<phone-beam>`（仅主进程 AI 输入与兜底方案用协议）；
- 不传 `window: true` / `open: true`（不弹 Chrome `--app` 窗口）；
- 不把 `phonebeam` 写成 `^` 范围符或擅自升级版本（升级须改本文并重跑 P0-11～13；当前精确版本 0.1.17）。

---

## 14. 验收自查清单（开发每完成一个编号即对照）

- [ ] 新页面/组件没有改动 `Shell.tsx` 导航与分组（`g02` / Shell 守卫全绿）
- [ ] 所有写类设备动作只能经「单张确认卡 → 用户确认 → `/agent/device/commands`」入队；无任何批量入口
- [ ] 工具返回、日志、审计、UI 中都没有完整 serial / UDID
- [ ] flag 关 / 本地开关关 / 模型无 vision / 设备离线 / 运行时缺失，五类降级全部有如实文案且不画假按钮
- [ ] `desktop/package.json` 为 `"phonebeam": "0.1.17"`（精确版本），`pnpm-lock.yaml` 已提交；`forge.config.cjs` 已 `asar.unpack` `**/node_modules/phonebeam/**`，`pnpm package` 产物中 `app.asar.unpacked/.../phonebeam.exe` 存在并跑通 R-12
- [ ] `require('phonebeam')` 只出现在 `phonebeam-transport.ts`；`renderer/` 无 `phonebeam` 依赖/源码拷贝；`embed.js` 仅运行时从 `http://127.0.0.1:<port>` 加载
- [ ] 设置「手机设备」与「关于/第三方许可」展示 PhoneBeam 0.1.17、GPL-3.0-only、LICENSE 全文与源码仓库；`desktop/THIRD-PARTY-NOTICES.md` 已提交（含 SHA-256）
- [ ] 新增路由、迁移、flag 已在 D 编号与守卫基线登记
- [ ] mock E2E 与真机验收分开记录；未验项有风险说明
- [ ] Studio v7 token 检查（无紫色/糖果字面量）、1440 light/dark + 1024 + 960 截图已归档
- [ ] `.gitignore` 已放行本文档，文档版本号与变更记录已更新

---

## 15. 决策记录（D-01～D-10；按 `docs/90` 下一可用 D 号登记，建议 D-233 起）

> D-01、D-02 已由 owner 于 2026-12-17 拍板（「在项目内直接用 pnpm 安装 PhoneBeam，使用它的内嵌式功能」）；其余条目给出**推荐默认**，owner 拍板后写入 `docs/90`（建议一条总决策 D-233「安卓与 iOS 设备连接器环境」+ 分项记录），并把本文状态从「待拍板」改为「生效」。

| 编号 | 议题 | 结论 / 推荐默认 | 备选 / 影响 |
|---|---|---|---|
| D-01 | PhoneBeam 安装与分发方式 | **已拍板（2026-12-17 owner）**：`desktop/` 用 pnpm 安装 `phonebeam`（精确版本，2026-12-24 升级至 0.1.17），随 OPS 安装包分发（`asar.unpack`）；画面用内嵌式——首选官方 `<phone-beam>` Web Component（运行时加载 `embed.js`），`session.embed` iframe 兜底；主进程用包 API `listPhoneDevices/startPhoneBeam`。配套履行 §2.5 GPL 义务与 §7.10 打包细则 | 若后续法务不接受随包分发的 GPL 边界：切回「外部可选运行时」（只改依赖/打包配置与 `phonebeam-transport.ts`，`DeviceTransport` 与 UI 不变）或 Android 换 scrcpy（Apache-2.0） |
| D-02 | 运行时版本策略 | **已拍板（2026-12-17；2026-12-24 owner 指示升级后更新）**：精确版本 `"phonebeam": "0.1.17"`（`--save-exact`），锁 `desktop/pnpm-lock.yaml`；非 `0.1.17` 记 `versionSupported=false`（只读降级提示，禁用写类）；升级须改本文并重跑 P0-11～13 | 允许浮动版本：不接受 |
| D-03 | 支持平台 | v1 仅 Windows 桌面端（与 Electron 打包目标一致，包内仅带 Windows x64 exe）；macOS 留到打包 macOS 时另评 | — |
| D-04 | v1 设备能力范围 | vision-only：observe 截图 + tap/swipe/scroll/text/key；**不做**应用启动/深链/UI 树/多指/剪贴板；人工先打开 App | 加 UI 树（Android）进 v1：+2–3 周 |
| D-05 | 确认粒度 | 每个写动作 1 张确认卡，无批量（遵守 D-117） | 若需批量授权须改 D-117/AGENTS 红线，另立大决策 |
| D-06 | 截图送模型与保留 | 首次选择设备时明示同意（`aiConsent` 默认关）；快照保留 7 天；不存视频流 | 更短保留（24h）或更长，调整 §4.1 |
| D-07 | 并发与时长 | 每用户单 act 租约；会话 30 分钟上限；10 分钟 60 条命令；每设备单会话 | 多设备并发需重新设计 UI 与互斥 |
| D-08 | 结构登记 | 迁移 `00144_agent_device_connector.sql`（若被 docs/44 占用则顺延）；flag `device_connector` 默认关；domain `device`；9 个工具名 | 改名需同步 §3.4/§6.1/守卫 |
| D-09 | 应用启动 | v1 不提供；由人工先打开目标 App 并停在目标页后授权 | 后续加 adb `am start`（Android）与 iOS 深链（需另验） |
| D-10 | 与需求第 1 条关系 | 千瓜/蝉妈妈/灰豚数据接入按 A-02/A-06 另做；本期只交付连接器环境 | 若要与采集同批交付，需另立采集合规与设计 |

---

## 16. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.14 | 2026-12-24 | PhoneBeam 由 0.1.2 升级至 0.1.17（owner 指示）：`desktop/package.json` 精确版本与 lockfile 更新（integrity `sha512-PlPS…RlEw==`，exe 3,494,912 B SHA-256 `82030dba…878c`，exe 自报 0.1.17，O-1 版本串观察关闭）；`EXPECTED_VERSION`/`EXPECTED_PHONEBEAM_VERSION`、UI 许可/版本展示与 `desktop/THIRD-PARTY-NOTICES.md` 同步，`verify-package.cjs` 补 `npm/embed.js`/`embed.d.ts` 校验。适配 0.1.17 访问控制与单控制端租约：主进程 `command-runner.ts` 与 `ipc/device.ts` 发控制前先 `takeover`，`command-runner` 监听 `control_rejected` 回执 `device_action_failed`；默认 `embedMode` 仍为 iframe（同源无需 token）。实测：Android 真机（`phonebeam@0.1.17`）会话 ready、`/health` 字段兼容、`/embed.js` 200、A 持租约时 B 控制被 `control_rejected`、takeover 后成功；未重新真机验证 iOS 投屏与桌面全链路 E2E（以 CI 为准）。 |
| v1.13 | 2026-12-21 | E-13R 设备连接器已知限制收口（§17）：UE-13-1 文本字符集强校验落地（服务端 `device_text` 拒绝非 ASCII，错误码 `device_invalid_args`/422；`DeviceTextInput` 前置拦截 + 提示；既有「桥 ok 不落字」放行测试按卡片说明同步改为断言拒绝，未放宽）；UE-13-2 真机硬禁区 E2E 标 **阻塞（外部：真实手机）**，复验步骤与期望登记 §17，`TestDeviceHardForbidden` 与 UI 守卫未改；UE-13-3 版本串核对：npm 包 0.1.2 / exe 自报 0.1.0 为上游 Rust 二进制版本串未同步，登记上游观察项 O-1，未改 `desktop/package.json`/lockfile；UE-13-4 GPL 合规清单整理进 `desktop/THIRD-PARTY-NOTICES.md`（运行时依赖许可证、聚合边界事实、分发前法务复核检查表），状态 **待法务复核**，不出具法律担保 |
| v1.12 | 2026-12-19 | §10.6.1 补第七轮收口（R-6/R-7/R-8 新打包产物复验）：环境恢复后（Magpie `127.0.0.1:3425` 正常、iPhone 重新 USB 附着、Android 在线、PostgreSQL :5440 + API :8080 按已知 env 拉起），因 `gpt/auto` 当前上游后端不支持工具调用（`rt-setup-model.cjs` 自检 `tools_ok=false`）改用 `workbuddy-ai/deepseek-v4.1-flash`（自检 `core_ok=true/tools_ok=true/vision_ok=true`，`default`/`agent_chat` 路由指向之，`evidence/env/model-selftest.json` 已更新）；`dev/rt-r678-ai.cjs --target=packaged --evid=../packaged/evidence-r12-r7` 单次连续 **R6 PASS / R7 PASS / R8 PASS**（2026-12-19 15:44:29–15:47:05，默认随包运行时路径，`fatal=null`，`revoked_after_R6=1/R7=1`，全程无重试；证据 `docs/42-evidence/DEV-DC06-RT/packaged/evidence-r12-r7/`：R6 tap (45%,36%) 打开「WLAN 和互联网」页且 adb 焦点 oracle 通过；R7 iOS tap (27%,19%) 由桌面进入「天气」应用详情页；R8 取消卡 + 接管 `human_owned`/租约 `revoked`/DB `rejected`/命令 0）；harness 只加两处健壮性修正（上游瞬时 `ai_key_invalid` 等失败后等待重发同一消息 + DB oracle 前置检查，不改产品代码、不改判定口径、不伪造）；**删除 E-13 已知限制中的「待新产物复验」一项**（剩余：文本仅 ASCII、真机会话级硬禁区未端到端复验、O-1 版本串、GPL 法务复核），E-13 正式交付表述保持一致；同步 `docs/04 §13.3`、`docs/05 §18.5`、`docs/08 DEV-DC06-F1`、`docs/90 D-233`、`docs/42-evidence/DEV-DC06-RT/README.md` 第七轮与 `sanitization-check.md` |
| v1.11 | 2026-12-19 | §10.6.1 补第七轮（收口）：**R-5 iOS 反控转通过**——`back` 在 iOS 为左边缘 swipe（`src/ios.rs`），第四轮发在无导航栈的桌面/照片 pager/Safari 故无 oracle，本轮在「设置 → 电池」页返回设置主列表 `mean_diff` 12.694（静止 0.004），六项 oracle 全过 + 控制条 13 键/rotate 拒（`evidence/r5-ios-control/r5-ios-control-packaged.json`，打包态新产物 23:31）；**文本 ASCII-only 口径固化**——上游 `hid.rs` 仅 US ASCII 且无剪贴板通道，Android/iOS 一致，`DeviceTextInput` 占位与 `device_text` 工具描述写明中文请人工粘贴（未加强校验，登记为未做项）；**证据脱敏清洗**（`sanitization-check.md`：38 文件 422 处等义替换、媒体 0 命中、残片清零、探索脚本与探针目录删除）；**新打包产物 R-12 镜像/控制条复验通过**（`packaged/evidence-r12/r12-mirror/`）；**R-6/R-7/R-8 在新产物上未取得落盘 PASS 证据**（机器断连 + 重启后 iPhone 未接 USB/模型网关上游不可达），最新 PASS 证据仍为第五轮 22:04 产物 `packaged/evidence-r12-r5/ai-default2/`，如实标注未复验。**E-13 正式交付（2026-12-19，带已知限制）**：`docs/04 §13`、`docs/08 DEV-DC06-F1`、`docs/90 D-233`、`docs/42-evidence/DEV-DC06-RT/README.md` 第七轮同步；§5.2 示例中真实 serial/UDID 前缀改为占位符（注：该条所记 R-6/R-7/R-8 新产物复验缺口已由 v1.12 补验全 PASS 关闭） |
| v1.10 | 2026-12-18 | §10.6.1 补第六轮：R-9 三项人工子项（A Android 物理拔线 20s/重插、B Android 撤销 USB 调试授权→重新允许、C iPhone 锁屏解锁/取消信任→重新信任）由用户真机人工实测确认全部通过，**验收方式=用户人工实测确认**（用户 2026-12-18 明确表示「不需要截图或记录，已经人工确认没问题了」；无归档机器证据是用户明确同意，不视为缺口）；R-9 记**通过**；`r9-manual-checklist.md` 执行记录、`docs/42-evidence/DEV-DC06-RT/README.md` 第六轮同步。E-13 评估：R-1～R-12 全部有结论，剩余仅已知观察项（R-5 iOS `back` 设备侧无 oracle、文本 ASCII-only、历史证据脱敏残留）；`docs/04/08/90` 的 E-13 状态行仍为「真机验收未闭环/部分完成」，本轮未改动，故 E-13 标签暂不动 |
| v1.9 | 2026-12-18 | §10.6.1 补第五轮：**O-7 根因更正**为外部并行会话清理守卫 `guard2.ps1` 按进程名 `phonebeam.exe` 击杀（非编码器竞争/非随包 0.1.0 exe 缺陷/USB 无关；同哈希改名 `phonebeam-ops.exe` 可 streaming、`PING.EXE` 改名亦被杀），守卫 22:07 后已不在；**D-11 修复**：打包态「高级覆盖 `deviceConnector.exePath`」被 `packagedExe() ?? resolveExe(overrideExe)` 短路且 `ipc/device.ts` 未把设置接到 `PhoneBeamTransport` → 新增 `getOverrideExe` 动态读取 + `pickExePath`（覆盖 → 打包态随包 exe → 适配器 resolveExe）+ 2 条单测（`desktop` 设备连接器 56 pass / 0 fail）；重打包产物 SHA-256 `7CE8F1A9…896D`（`app.asar` 2,651,187 B 含 D-11）；打包态复验 **R-6/R-7/R-8/R-12 全 PASS**——默认随包运行时路径（`exePath=''`）R-12 镜像/控制条与 R6→R7→R8 真实模型闭环通过（`packaged/evidence-r12-r5/r12-mirror-default/`、`ai-default2/`），覆盖路径补充证据 `evidence-r12-r5/r12-mirror/`、`ai/`、`ai-r78/`；harness 增 `revokeAllActiveGrants()`（§4.4 租约互斥 409）、`RT_PHONEBEAM_EXE`/`RT_EVID_OUT`、`sanitizeText` 补 iOS UDID 8-16 模式；仍未闭环：R-9 人工子项、R-5 iOS back 无 oracle/文本 ASCII-only |
| v1.8 | 2026-12-18 | §10.6.1 补第四轮：用含 D-7..D-10 与 R-3 文本限制的新打包产物（exe SHA-256 `D1826D39…BBDABE`、payload `app.asar` 2,649,436 B + renderer bundle 指向 `localhost:8080`）复验——R-4 iOS 动态双口径 fps 53.51–57.70（≥25）、R-5 iOS swipe/home 设备侧 mean_diff 84.999/96.092（`back` 标注无设备侧 oracle）、iOS 文本 ASCII-only、R-9 打包态 3 采 2 通过（1 次自愈后约 18.3s 二次断连）；R-6/R-7/R-8 与 R-12 镜像/控制条在新产物上未通过，定位到 O-7（随包 0.1.0 运行时 21:00 后对 Android/iOS 均退出，同参数下 0.1.2 运行时正常），不以旧产物证据冒充；R-9 三项人工子项整理为 `r9-manual-checklist.md` |
| v1.7 | 2026-12-18 | §10.6.1 补第二轮真机验收：D-4（`server/internal/ai/client.go` tool 消息图片经紧随其后的 user 多模态消息送达模型）/D-5（人工接管与取消时待确认卡自动取消，`rejected→cancelled` 投影）/D-6（桌面 manager 每 8s 心跳重报 sync 保活 20s 在线窗口）修复并补测试；真实视觉模型下 R-6/R-7/R-8 开发态与打包态均 PASS，O-4 复核关闭，R-12 重建打包产物（SHA-256 `a676f9e5…8afa2c`）并在打包态复验真机 AI 闭环通过；§7.11.A 同步 8s 心跳；剩余 R-9 人工项与 O-5 fps/rotate 开放 |
| v1.6 | 2026-12-18 | §10.6.1 回写 DEV-DC06 真机验收进度：D-1（回环 phonebeam 会话源放行）/D-2（iOS rotate 桌面桥拒绝）/D-3（phonebeam iOS state 归一化）修复并补单测/E2E、复测通过；R-1~R-12 现状、未闭环阻塞（R-6/R-7 真视觉模型配置步骤、R-9 拔插人工配合、O-5 帧率/旋转、O-4 遮罩、R-12 待重建打包复验）与证据路径；契约行为定义不变 |
| v1.0 | 2026-12-17 | 首版：PhoneBeam 0.1.2 实读调研、方案与许可证结论、数据/接口/工具/桌面/UI/安全/测试/分期任务全量规格；待 D-01～D-10 拍板 |
| v1.5 | 2026-12-17 | DEV-DC06-F1 收口实测口径回写：① §7.7/§2.8 `embedMode` 默认值由设计稿 `component` 更正为 **`iframe`**（P0-12 实测无独立 `<phone-beam>` 组件），`component` 保留可配置；② §7.10 `asar.unpack` 通配符实测口径更正为 `**/node_modules/phonebeam/**`（不带前导 `**/` 在 Windows 绝对路径 minimatch 下不匹配）；③ 附录 D 同步 04/05/06/08/16/90；真机 R-1~R-12 阻塞项见 `docs/42-evidence/DEV-DC06/README.md`，契约行为定义不变 |
| v1.4 | 2026-12-17 | 新增并行任务拆解配套文档 `docs/45-1-安卓与iOS设备连接器并行开发任务拆解.md`（21 个工单、独占写集、7 个波次、派发 prompt 模板与收单检查）；§11 增加指向；契约内容无变化 |
| v1.3 | 2026-12-17 | 第二轮全量审计修复（14 项）：① 会话生命周期改为 `viewers` 引用计数（`deviceStartSession` 幂等 / 新增 `deviceReleaseSession` / 有 AI 租约时 `deviceStopSession` 拒绝 `device_grant_active`）；② `pending` 端点新增 `active_grants`，桌面 diff 回收已到期/撤销租约，ack 时 `expires_at` 重置为 now+30min（修掉 pending 60s 与 active 30min 冲突）；③ `ai_consent` 改为随 sync 写入 `agent_device.capabilities`，创租/observe 服务端强制校验；④ 移除无用字段 `after_event_seq`；⑤ 租约查找规则明确为按 `conversation_id`（兼容 `run_id=NULL` 的手动授权）；⑥ `POST /agent/device/commands` 不再要求渲染器传 `grant_id`（服务端由卡片取），并定义 `deviceCommandView`；⑦ 确认卡预览取图失败不落卡直接 409；⑧ 截屏面默认最长边 720（540–1024）统一工具/回执示例尺寸；⑨ 设备工作台/AI 页跳转参数统一为 `/agent?device=<short_id>[&pick=1]`，去掉「自动用最近会话」等模糊行为；⑩ 设备坞布局与切换设备确认规则去歧义；⑪ `deriveDevicePhase` 细化为 8 级短路并区分 handoff/stop；⑫ 新增 `deviceGetLicense` IPC、本地 IPC 错误码、`fetchDeviceSnapshot`；⑬ §8.6 新增 4 条空态文案（租约设备不在本机/租约占用关闭投屏/授权超时）；⑭ §10.2/10.3/10.4、§11 任务表同步新增用例与交付物 |
| v1.2 | 2026-12-17 | 补全 PhoneBeam 之外的全部自有功能契约（审计发现并修复 8 处缺口）：§4 新增第 5 张表 `agent_device_target_request`（含 DDL/清理/回滚口径）；§5.1 补齐 `device_list` / `device_request_target` / `device_request_handoff` / 目标请求轮询与 dismiss / 卡片取消端点，并明确 `pending` 端点才返回 `device.external_id`；§5.2 新增 ④-2 目标请求闭环与 grant 同事务 fulfilled；§6.1/附录 B 工具路径归一（`POST /tools/device/devices`、`/tools/device/handoff` 不再传 grant_id）；§7.7/§8.3.A 修复 AI 权限双开关不一致（单一 `aiConsent`），新增 `deviceConnector.embedMode`；新增 §7.11 轮询节奏表、桌面通道函数清单、降级开关；新增 §8.10 组件树、`use-device.ts` hooks、`deriveDevicePhase`、DeviceTextInput 与状态归属；§7.8 明确 `maskedId=short_id` 与本地审计 ring buffer；§8.3.C 修正 `human_owned`/`stopping` 触发；§10.4/附录 E 同步 |
| v1.1 | 2026-12-17 | 按 owner 指示锁定 D-01/D-02：`desktop` pnpm 安装 `phonebeam@0.1.2`（精确版本）+ 官方内嵌式（首选 `<phone-beam>` Web Component，`session.embed` iframe 兜底）。同步改写：§2.1/§2.4/§2.5（安装、forge `asar.unpack`、GPL 分发义务与 NOTICES）、§2.6（内嵌选型与不再自写解码器）、§2.7/§2.8（P0 增 P0-11 打包链路、P0-12 组件事件/方法/手势、P0-13 业务窗加载 embed.js）、§3.1/§3.3/§3.4/§3.6、§7.1–§7.8（`startPhoneBeam/listPhoneDevices`、`DeviceEmbed`、截屏面加载 `session.embed`）、新增 §7.10、§8（宿主容器与组件方法驱动控制条/交互/兜底文案）、§9.6、§10.3–§10.6（夹具与 R-12 打包真机）、§11（DC00–DC06 交付物）、§12（风险）、§13 附录 A/F、§14 自查清单、§15 D-01/D-02 已拍板 |

---

## 17. E-13R 设备连接器已知限制收口（2026-12-21）

> 对应 `docs/46` E-13R（W2）。本节四项收口结论、阻塞前提与复验口径；不改已通过的 R-1～R-12 口径，不扩大设备连接器功能面。

### 17.1 UE-13-1 文本字符集强校验 — 完成

- **服务端**：`device_text` 参数校验增加 ASCII-only 闸门；非 ASCII（中文 / emoji / 全角标点 / 全角字母数字等）返回错误码 `device_invalid_args`（HTTP 422），错误码与状态稳定，消息明确提示「中文、emoji、全角标点请人工粘贴到手机」。上游 phonebeam HID 仅 US ASCII，非 ASCII 不会落字，故在入口明确拒绝，不静默放宽。
- **前端**：`DeviceTextInput` 与 `isDeviceTextSubmittable` 前置拦截非 ASCII；非 ASCII 时发送按钮禁用、Enter 不提交，并展示 `data-testid="device-text-hint"` 提示文案。
- **既有测试调整说明（非放宽）**：原「桥 ok、不落字」口径曾假设中文可通过参数校验——renderer 旧断言 `isDeviceTextSubmittable('你好', false) === true`、Go 旧用例 `validateDeviceActionArgs("text", {"text":"验证码 1234"})` 预期 nil。该假设随字符集强校验作废；对应断言改为断言拒绝并校验错误码 `device_invalid_args` / 422，断言未被删除、跳过或放宽。
- **证据**：Go 新增 `TestDeviceTextCharsetASCIIPasses` / `TestDeviceTextCharsetNonASCIIRejected` / `TestDeviceTextCharsetEmptyStillRejected` 三条 PASS；renderer `device-embed-methods.test.mjs` 7 条 PASS。

### 17.2 UE-13-2 真机硬禁区 E2E — 阻塞（外部：真实手机）

- **阻塞结论**：本机无真实 Android / iOS 设备，会话级硬禁区拒绝链路未在真机端到端复验；不以 mock 夹具或桥返回 ok 冒充真机结论。既有 Go `TestDeviceHardForbidden` 与 UI 守卫**未改动**。
- **真机到位后的复验步骤与期望**：
  1. 准备已 USB 连接、解锁、授权调试的 Android 与 iPhone；启动 OPS Desktop（`OPS_DESKTOP_PLATFORM_ENABLED=1`），完成设备授权（act 租约 + 已同意截图发送）。
  2. **路径 A 敏感文本**：经 AI 工具/确认卡发起 `device_text`，内容命中「验证码 / 校验码 / 支付密码 / 锁屏密码 / 银行卡 / 卡号 / 身份证 / 恢复出厂 / 抹掉 / 退出 Apple ID / 屏幕使用时间密码」等敏感词 → 期望返回 `device_hard_forbidden`（403）；命令不落命令账本、不向设备注入；UI 展示硬禁区提示。
  3. **路径 B 电源键重复**：发起 `device_key` `name=power` `repeat=2` → 期望 `device_hard_forbidden`（403），不重复按下电源键。
  4. **路径 C iOS 不支持键**：iOS 会话发起 `device_key` `name=rotate` → 期望 `device_action_not_supported`（422）。
  5. **对照**：同会话 ASCII 正常文本可提交确认卡；截图/日志按脱敏口径归档 `docs/42-evidence/DEV-DC06-RT/`。
- **未验证项与风险**：真机硬禁区拒绝的端到端表现、设备侧实际未被注入，待真机到位后补证；当前仅以服务端/守卫单测覆盖。

### 17.3 UE-13-3 版本串核对 — 已核对，登记上游观察项 O-1

- **事实（2026-12-21 实读 / 实跑）**：
  - `desktop/node_modules/phonebeam/package.json` `version: 0.1.2`；`desktop/pnpm-lock.yaml` integrity `sha512-XiQIxsL8dT0KN5ArVC/BtFml3U7LumAL6FAh1mg791wsUc7yh596q4LzZGf1LMqd7I/RjFzmG2TIOdQ==`。
  - 随包 exe `npm/bin/phonebeam.exe`（2,931,200 字节，SHA-256 `544F6EDB2C34818E27B5E32547B8CA0920661BFB52319FBF6DD0B7A8B96FA5D2`）执行 `phonebeam version` 与 `--version` 均自报 `phonebeam 0.1.0`。
  - 来源判断：上游 npm 包版本号已升至 0.1.2，但 Rust 二进制内嵌版本串未同步 bump；OPS 侧运行时自检读取 npm `package.json` 版本（期望 `0.1.2`，`EXPECTED_VERSION`），不读 exe 自报串。
- **统一方案（需主窗口 / 依赖工单批准；本工单未改 `desktop/package.json`、`desktop/pnpm-lock.yaml`）**：跟进上游发布版本串已对齐 0.1.2 的 phonebeam 版本后升级依赖；或从上游源码构建并替换随包 exe（属供应链变更，需单独验收与哈希复核）。升级前，许可页/对外说明注明「npm 包 0.1.2；exe 自报 0.1.0，为上游版本串未同步」。
- **跟踪**：上游仓库 https://github.com/Siblingsl/phonebeam ；观察项编号沿用 O-1。

### 17.4 UE-13-4 GPL 合规清单 — 完成（待法务复核）

- 整理 `desktop/THIRD-PARTY-NOTICES.md`：运行时依赖许可证清单（phonebeam GPL-3.0-only；ws 8.23.1 MIT；pngjs 7.0.0 MIT；electron-squirrel-startup 1.0.1 Apache-2.0）、GPL 聚合分发边界事实、对外分发前法务复核检查表（8 项）。
- **结论口径**：当前状态 **待法务复核**；本项目不对 GPL 聚合/衍生定性与随包分发义务（源码提供、许可继承等）出具法律结论或担保。对外商业发布前必须逐项完成检查表，并将法务书面意见回写本节与 `docs/90` 决策记录；若法务不接受当前随包分发边界，按 §2.5 备选切回「外部可选运行时」。
