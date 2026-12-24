# 第三方组件声明（Third-Party Notices）

> 状态：**待法务复核**（2026-12-21，工单 E-13R UE-13-4）。本文件只整理事实与分发前检查项，**不构成法律意见、不出具合规担保**；GPL 聚合/衍生定性与随包分发义务范围须由法务或开源合规顾问书面确认。

本文件列出随 OPS Desktop 安装包分发的运行时第三方组件及其许可证、来源、使用方式与随包路径；完整许可证文本随包提供，不可裁剪。开发期 `devDependencies`（Electron、Electron Forge 等）仅参与构建，不随安装包作为产品代码分发；Electron 运行时自身许可另行按上游声明处理。

## 1. 运行时第三方组件许可证清单

| 组件 | 版本 | 许可证 | 来源仓库 | npm 包 | 许可证随包文件 |
| --- | --- | --- | --- | --- | --- |
| phonebeam（Android / iOS 屏幕镜像与控制，本地 HTTP/WebSocket + WebCodecs） | 0.1.17 | GPL-3.0-only | https://github.com/Siblingsl/phonebeam | https://www.npmjs.com/package/phonebeam | `node_modules/phonebeam/LICENSE`（35,825 字节，GPL-3.0-only 全文） |
| ws（WebSocket 库） | 8.23.1 | MIT | https://github.com/websockets/ws | https://www.npmjs.com/package/ws | `node_modules/ws/LICENSE`（1,183 字节，MIT 全文） |
| pngjs（PNG 编码/解码） | 7.0.0 | MIT | https://github.com/pngjs/pngjs | https://www.npmjs.com/package/pngjs | `node_modules/pngjs/LICENSE`（1,150 字节，MIT 全文） |
| electron-squirrel-startup（Squirrel 启动辅助） | 1.0.1 | Apache-2.0 | https://github.com/electron/squirrel-startup | https://www.npmjs.com/package/electron-squirrel-startup | `node_modules/electron-squirrel-startup/LICENSE`（10,255 字节，Apache-2.0 全文） |

### 1.1 phonebeam 随包明细（已核验，2026-12-24）

| 项 | 值 |
| --- | --- |
| npm 包版本 | 0.1.17（`desktop/package.json` 锁定为精确版本 `"0.1.17"`，无 `^`/`~`） |
| 原生 exe 自报版本 | 0.1.17（`phonebeam version` 输出 `phonebeam 0.1.17`；与 npm 包版本一致，O-1 已关闭） |
| 许可证 | GPL-3.0-only（`package.json` `license: "GPL-3.0-only"`，LICENSE 全文一致） |
| npm 完整性（pnpm lock） | `sha512-PlPS6XedROokDMdYKkwqzY9vzSdYj2RzdC4EaNaoPWJ1IkURZLvW4o6Fp+6nG+H+5egS/BDlZsp2P9g/ZqRlEw==` |
| 随包路径（解包目录） | `resources/app.asar.unpacked/node_modules/phonebeam/` |
| 原生二进制 | `resources/app.asar.unpacked/node_modules/phonebeam/npm/bin/phonebeam.exe` |
| 二进制大小 | 3,494,912 字节（win32-x64） |
| 二进制 SHA-256 | `82030dba13969e95b4a484b35161aa41ac5bfb51eddae6713d79d4af3139878c` |

### 1.2 随包文件清单（解包目录内）

```text
node_modules/phonebeam/LICENSE
node_modules/phonebeam/README.md
node_modules/phonebeam/README.en.md
node_modules/phonebeam/llms.txt
node_modules/phonebeam/package.json
node_modules/phonebeam/npm/index.js
node_modules/phonebeam/npm/index.d.ts
node_modules/phonebeam/npm/embed.js
node_modules/phonebeam/npm/embed.d.ts
node_modules/phonebeam/npm/cli.js
node_modules/phonebeam/npm/bin/phonebeam.exe
```

> 校验方式：`cd desktop; node scripts/verify-package.cjs`（校验 exe 存在、随包 SHA-256 与开发态一致、LICENSE 随包；失败退出码 1）。

## 2. GPL 聚合分发边界（事实陈述，非法律意见）

以下为代码与打包形态上的隔离事实；**是否构成 GPL 意义上的「聚合（mere aggregation）」而非「衍生作品」、随包分发触发的义务范围，均待法务复核**，本文件不作定性结论。

- **未修改 phonebeam 源码**：OPS 自有代码未 fork、未改 phonebeam Rust 源码；如未来修改其源码并随产品分发，修改部分须按 GPL-3.0-only 对应提供源代码。
- **调用隔离**：全仓库 `require('phonebeam')` 仅出现在 `desktop/src/device-connector/phonebeam-transport.ts` 一个文件；`DeviceTransport` 适配层保留，可替换为 scrcpy / 外部运行时。
- **资源隔离**：渲染器不把 phonebeam `embed.js` 打进自身 bundle，只在运行时从 `127.0.0.1:<随机端口>` 加载；视频经 WebCodecs 在本机解码，不经过云中转；phonebeam 以独立子进程/二进制运行，本组件不内嵌任何凭证。
- **运行方式**：Electron 主进程通过 npm 包 `startPhoneBeam(platform, options)` 拉起本地会话；`listPhoneDevices()` 枚举 USB 连接的 Android / iOS 设备；`startPhoneBeam('android' | 'ios')` 在本机回环启动 HTTP + WebSocket 服务；渲染端以 iframe（`?embed=1`，纯画面）或内嵌 Web Component 接入。
- **不施加额外限制**：未对 phonebeam 施加 GPL 禁止的额外限制（不得加禁止逆向、禁止修改等条款）。

## 3. 对外分发前法务复核检查表

> 以下各项在对外商业分发含 phonebeam 的安装包前**逐项复核并留痕**；任一项未确认前不得对外发布。本表是检查清单，不是合规结论。

- [ ] **许可证文本随包完整**：phonebeam LICENSE（GPL-3.0-only）、ws/pngjs（MIT）、electron-squirrel-startup（Apache-2.0）全文随包，未裁剪、未改名。
- [ ] **关于/第三方许可页展示**：设置「手机设备」运行时卡片与「关于 → 第三方许可」展示 `PhoneBeam 0.1.17 · GPL-3.0-only · 随 OPS 分发`、LICENSE 全文入口、源码仓库地址，以及「OPS 未修改其代码」声明；其他 MIT/Apache-2.0 依赖署名与文本可查。
- [ ] **GPL 定性书面意见**：聚合 vs 衍生作品的定性、随包分发义务（源码提供、许可继承等）取得法务/开源合规顾问书面意见；结论回写 docs/45 §17 与 `docs/90` 决策记录。
- [ ] **源码修改核查**：确认未修改 phonebeam 源码；若有修改，修改部分已按 GPL-3.0-only 公开并回写设计文档。
- [ ] **额外限制核查**：许可协议、EULA、安装包文案中未出现 GPL 禁止的禁逆向/禁修改/再分发限制条款。
- [ ] **供应链复核**：exe SHA-256 与 pnpm lock integrity 与发布候选一致；无未声明的二进制/依赖；断网环境复测 list / 投屏 / 输入 / 观察截图全流程（P0-8 口径）。
- [ ] **版本串口径**：npm 包版本与 exe 自报版本已一致（0.1.17；原 O-1 观察项关闭），对外说明与许可展示保持同口径。
- [ ] **降级路径**：若法务不接受当前随包分发边界，按 docs/45 §2.5 备选方案切回「外部可选运行时」（只改依赖/打包配置与 `phonebeam-transport.ts`，`DeviceTransport` 与 UI 不变）。

## 4. 记录

- 2026-12-21（E-13R UE-13-4）：按工单整理运行时依赖许可证清单、GPL 聚合边界事实与分发前检查表；当前状态 **待法务复核**，未取得法律意见前不对外宣称 GPL 合规。
- 2026-12-24：phonebeam 由 0.1.2 升级至 0.1.17（npm 包与 exe 自报版本一致；新增 `/embed.js`、`npm/embed.js`、`npm/embed.d.ts` 与访问控制/单控制端租约协议）。OPS 未修改上游源码；主进程 WS 发送控制前增加 `takeover` 并处理 `control_rejected`。
