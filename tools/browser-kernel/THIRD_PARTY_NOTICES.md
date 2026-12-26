# OPS 沙盒内核 · 第三方组件与许可声明

- 产品名称：**OPS 沙盒内核**（OPS Sandbox Kernel，OPS 桌面端内置的独立浏览器内核组件）
- 冻结日期：2026-12-26
- 上游来源：Moltskin Browser（`yushui2022/Moltskin-Browser`，GitHub Releases 标签 `chromium-kernels`）
- 冻结清单：`upstream-catalog.json`（上游 `chromium/kernels_catalog.json` 的只读冻结快照，含 4 个版本）、`upstream.json`（当前基线元数据）

> 本文件随 OPS 安装包与“关于 / 第三方许可”页面展示。完整法律文本见同目录 `NOTICE` 与 `third_party/moltskin/LICENSE`。

---

## 1. 独立第三方声明（第三方独立性）

**OPS 沙盒内核是 OPS 团队独立开发、独立校验、独立封装与分发的独立第三方产品，与 Moltskin Browser 维护者（含 Orlando Liu 及 Moltskin contributors）、Chromium 项目以及 Google LLC 之间不存在任何从属、投资、授权、合作、赞助或官方背书关系；OPS 与上述权利人无从属、授权或背书关系。**

- 本产品**不是** Moltskin Browser 官方版本，也**不是 Google Chrome 官方产品**；OPS 不使用 Moltskin 官方 Logo / `.ico` 作为产品图标，也不使用任何暗示 Google Chrome 官方身份的品牌标识。
- 内核为 Moltskin 官方发布的**预编译 Chromium 可执行文件**，OPS **不修改其二进制内容**；OPS 仅执行：官方来源与 SHA-256 完整性校验、安全解包、能力探针门禁、合规过滤（移除 Widevine CDM 与调试/符号文件）、OPS 重封装与 Ed25519 签名。
- 上游可执行文件内部保留的原始图标、产品字符串与 `about:credits` 等均为上游原样内容，其商标与版权归各自权利人所有；该等内部字符串不代表 OPS 与权利人存在官方关系。
- “Moltskin”“Chromium”“Google Chrome”等名称仅用于说明组件来源、兼容性与许可归属，不构成任何官方授权或背书。

## 2. 上游资产名称与 SHA-256（冻结基线）

当前 OPS 首发基线为 Chromium `159.0.8154.113` / releaseTag `v118`（releaseTagName：`chromium-kernels`，上游 commit `d5259508ce2741a8a95a777bc5322901f84ffbf2`）。

| 平台 | 上游资产文件名 | SHA-256（冻结快照，逐字节校验） | 大小 |
| --- | --- | --- | --- |
| Windows x64 | `moltskin-kernel-159.0.8154.113-windows-x64-v118.zip` | `9981ae0aace7f164733ae67280623c90839e2412ecb2b3ecac5a1cf2020368af` | 202 MB |
| macOS arm64 | `moltskin-kernel-159.0.8154.113-macos-arm64-v118.tar.gz` | `8f010b9c86949ba23b6fe3b6ccd951d86e967f3bf16df360d26192e169cb2314` | 187 MB |
| Linux x86_64 | 上游目录下载 URL 为空（暂无预编译资产） | — | — |

- 下载 URL 必须与 `upstream-catalog.json` 冻结值逐字符一致，且仅允许官方域名 `github.com` 及上游发布重定向域名（`objects.githubusercontent.com`、`release-assets.githubusercontent.com`、`github-releases.githubusercontent.com`、`*.githubusercontent.com`）的 HTTPS 地址；禁止 HTTP、URL 内嵌凭据、localhost / 内网地址与超过 5 次重定向。
- Linux x86_64 在上游发布预编译资产前保持**阻塞（BLOCKED）**状态，OPS 不会用其它 Chromium / Electron 构建冒充该平台内核。
- 其余历史版本（如 `159.0.8154.59` / `v116`、`158.0.8127.88`、`156.0.8078.129`）的资产名、SHA-256 与大小以 `upstream-catalog.json` 冻结快照为准，用于回滚与审计。
- OPS 重封装产物（文件名形如 `moltskin-kernel-159.0.8154.113-win-x64-v118.ops.<n>.zip`）的 SHA-256 与上游官方资产 SHA-256 分别记录，不得混同或声称“修改后仍与上游哈希相同”。

## 3. 许可

### 3.1 Moltskin Browser（MIT License）

内核包含 Moltskin Browser 官方预编译内核。Moltskin Browser 依据 MIT License 授权，完整原文见 `third_party/moltskin/LICENSE`：

```text
MIT License

Copyright (c) 2026 Orlando Liu and Moltskin contributors
```

MIT 许可要求在软件所有副本或实质性部分中保留上述版权声明与许可声明；软件按“现状”提供，不附任何明示或默示担保。

### 3.2 Chromium（BSD 3-Clause License）

内核中的 Chromium 组件依据 BSD 3-Clause License（BSD-3-Clause）授权，Copyright (c) The Chromium Authors。完整 Chromium 许可文本随上游内核包内的许可文件原样保留（`about:credits`）。

## 4. 编解码能力如实披露（H.264 / AAC）

上游预编译内核按其实际构建配置启用了专有编解码：

- `proprietary_codecs=true`
- `ffmpeg_branding="Chrome"`

因此，**OPS 沙盒内核包含 H.264（AVC）与 AAC 等专有音视频编解码支持**（例如部分 MP4 / 网页视频与音频播放场景）。该等能力由上游预编译二进制提供，OPS 未修改二进制、未移除或替换编解码组件，也**不声称**这些专有编解码为开源实现。相关专利与许可责任由最终分发方按适用法律及上游许可处理。

## 5. Widevine DRM 不随包分发

- OPS 重封装产物与安装包在合规过滤阶段**强制排除 `WidevineCdm/` 目录（如上游资产中存在）**，**不打包任何 Widevine CDM** 二进制或 DRM 组件。
- 若用户需要播放受 Widevine 保护的内容，只能由用户自行获取合法的 CDM 文件，并通过 OPS 设置页「OPS 沙盒内核」的 CDM 路径配置项指定；OPS 不提供、不下载、不分发 Widevine CDM，且配置路径不会出现在日志、审计或诊断回显中。

## 6. 品牌与启动参数边界

- OPS 沙盒内核的安装器、设置卡、关于页与内核目录均使用 OPS 命名，不使用 Moltskin 官方 Logo / 图标文件，不使用“Moltskin 官方版 / 授权版 / 合作版”等表述。
- OPS 启动内核时不会向其传递任何用于冒充 Google Chrome 品牌的启动参数取值；上游品牌开关仅允许省略或使用其开源 Chromium 取值。
- OPS 不执行上游的品牌修改脚本，不打包 Moltskin 启动器、Python 运行时、Web UI、启动脚本或官方图标，仅取用内核运行时子集与许可文本。

## 7. 安全与完整性

- 上游资产下载后逐字节校验 SHA-256；哈希漂移一律阻断并转人工复核，不得修改快照迁就下载结果。
- 解包实施安全限制（拒绝路径穿越、绝对路径、符号链接、加密压缩项、超条目数与超解压体积）。
- OPS 重封装 catalog 使用 Ed25519 签名，内核文件或 catalog 被篡改时桌面端拒绝启动（`kernel_integrity_failed`）。
- 本声明与冻结快照的更新走显式版本升级流程；任何与本声明不一致的分发均属未授权修改。
