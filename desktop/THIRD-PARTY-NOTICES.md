# 第三方组件声明（Third-Party Notices）

本文件由工单 DEV-DC00 生成，列出随 OPS Desktop 分发的第三方组件及其许可证、来源、使用方式与随包路径。完整许可证文本随包提供，不可裁剪。

## phonebeam

| 项 | 值 |
| --- | --- |
| 组件 | phonebeam（Android / iOS 屏幕镜像与控制，本地 HTTP/WebSocket + WebCodecs） |
| npm 版本 | 0.1.2（`desktop/package.json` 锁定为精确版本 `"0.1.2"`，无 `^`/`~`） |
| 原生 exe 自报版本 | 0.1.0（`phonebeam version` 输出；与 npm 包版本号不同，见 §2.8 备注） |
| 许可证 | GPL-3.0-only（`package.json` `license: "GPL-3.0-only"`） |
| 来源仓库 | https://github.com/Siblingsl/phonebeam |
| npm 包 | https://www.npmjs.com/package/phonebeam |
| npm 完整性（pnpm lock） | `sha512-XiQIxsL8dT0KN5ArVC/BtFml3U7LumAL6FAh1mg791wsUc7yh596q4LzZGfBQkXnGf1LMqd7I/RjFzmG2TIOdQ==` |
| 随包路径（解包目录） | `resources/app.asar.unpacked/node_modules/phonebeam/` |
| 原生二进制 | `resources/app.asar.unpacked/node_modules/phonebeam/npm/bin/phonebeam.exe` |
| 二进制大小 | 2,931,200 字节（win32-x64） |
| 二进制 SHA-256 | `544f6edb2c34818e27b5e32547b8ca0920661bfb52319fbf6dd0b7a8b96fa5d2` |
| 许可证随包文件 | `resources/app.asar.unpacked/node_modules/phonebeam/LICENSE`（35,825 字节，GPL-3.0-only 全文） |

### 使用方式

- Electron 主进程通过 npm 包 `phonebeam` 的 `startPhoneBeam(platform, options)` 拉起本地会话：
  - `listPhoneDevices()`：枚举 USB 连接的 Android / iOS 设备；
  - `startPhoneBeam('android' | 'ios')`：在 `127.0.0.1:<port>` 启动本地 HTTP + WebSocket 服务，返回 `url` / `embed` / `ws` / `health` 等就绪信息；
  - 渲染端以 iframe（`?embed=1`，纯画面）或内嵌 Web Component 接入；视频经 WebCodecs 在本地解码。
- 所有采集、服务、解码与输入注入均在本机完成，不经过云中转；本组件不内嵌任何凭证。
- 调用方依据 GPL-3.0-only 的义务：保留本声明与 LICENSE 全文；如对 phonebeam 本体做修改并随产品分发，需按 GPL-3.0-only 提供对应源代码。

### 随包文件清单（解包目录内）

```text
node_modules/phonebeam/LICENSE
node_modules/phonebeam/README.md
node_modules/phonebeam/README.en.md
node_modules/phonebeam/llms.txt
node_modules/phonebeam/package.json
node_modules/phonebeam/npm/index.js
node_modules/phonebeam/npm/index.d.ts
node_modules/phonebeam/npm/cli.js
node_modules/phonebeam/npm/bin/phonebeam.exe
```

> 校验方式：`cd desktop; node scripts/verify-package.cjs`（校验 exe 存在、随包 SHA-256 与开发态一致、LICENSE 随包；失败退出码 1）。
