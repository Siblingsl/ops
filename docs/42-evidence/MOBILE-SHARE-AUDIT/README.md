# MOBILE-SHARE-AUDIT｜C-03 UC-03-0 移动端分享 / 深链 / 公开预览现状只读核验

- 工单：`docs/46 §6.3` C-03 UC-03-0（S，W3+；本轮不做 UC-03-1/2/3）。核验时间 2026-12-21；只读核验，未改业务代码/既有 docs、未做 git 写操作；工作树他人 WIP 未触碰。

## 1. 现状核验证据（文件:行号）

- **移动壳/伴侣 App**：`mobile/` 不存在；根目录 `web/` 仅余空 `dist/`；`renderer/package.json` 无 expo/react-native/pwa 依赖；无 `app.json`/`app.config.*` 残留。决策：`docs/90:3451` D-224 单一前端、`:3453` RC-15（D-009）取消、`:3719-3726` D-244 退役移动 Web/PWA。
- **出站系统分享**：`renderer/pages/work/Pack.tsx:237` `navigator.share({files})`（canShare 守卫，`:239-251` 降级下载/zip）；`:561-565` `navigator.share({title,text})`，不支持时 `copyText` 降级。均在已登录桌面渲染器发布包页；无 OS 级 share_target 注册：`renderer/index.html:8` 注释不做 PWA（无 manifest/SW），`main.tsx` 无 SW/manifest 引用，无 `renderer/public/`。
- **入站落地页/深链**：`renderer/pages/Share.tsx:14-36` 旧 PWA share-target 落地页（读 `title/text/url` 存收件箱/素材库）；路由 `App.tsx:646` `/share` 在已登录 `<Shell>` 内，无 manifest `share_target`，系统不会唤起。残留深链：`Pack.tsx:553-554` 文案「伴侣深链」，`:578` 复制 `ops-xhs://import?...`；仓库无该 scheme 注册/接收端——`desktop/src/main.ts:174-176` 仅注册 `ops-desktop`，`main/protocol.ts:257` 只处理 `ops-desktop`。`renderer/lib/settings-registry.ts:76` `deepLinkSettingsEntries` 仅为应用内设置路径匹配。
- **公开预览 `/preview/{token}`（唯一现役对外移动链路）**：服务端 `server/internal/app/server.go:177` 公开 HTML 页、`:198` JSON、`:199` 资产、`:342` 生成链接、`:699-703` Referrer-Policy；`preview_link.go:24` TTL 24h/HMAC 签名、`:517-548` 直出独立 HTML。前端 `App.tsx:703` 公开路由 `preview/:token` → `PublicPreview.tsx:53` 调 JSON；页面无 Web Share、无复制链接、无登录回跳；`:83-108` 仅 8 处 `max-[720px]` 微调。入口：`Preview.tsx:186-220` 生成链接/复制/二维码；`ToutiaoPack.tsx:352-371` 匿名预览；URL 构造 `shared/api-base.ts:21-23`。
- **移动视口/桌面端**：`index.html:7` 有 viewport meta；`sm:` 103 处/`md:` 64 处均为桌面微调，无移动壳、无手机底栏；`desktop/src/main.ts:872` 外部链接仅 `shell.openExternal`，主进程无原生分享面板/移动深链处理。

## 2. 唯一口径结论（以源码为准）

1. 不存在伴侣 App、移动壳、`ops-xhs://` 接收端、PWA manifest/SW/Web Share Target；旧「伴侣 App + 系统分享 + 深链已交付；官方 SDK 待资质（D-009）」现役代码无实现，**不可采信**。
2. 现役分享实为：桌面渲染器出站 `navigator.share`（带复制/下载降级）+ 无注册的 `/share` 落地页 + Pack 页残留 `ops-xhs://` 复制按钮（无接收端，D-224 前残留 UI）。
3. 唯一对外移动端链路是公开只读预览 `/preview/{token}`（24h 有效、无写回权限），与 D-244 一致。

## 3. A/B/C 走向对比（owner 拍板，本报告不代决）

| 走向 | 内容 | 利 | 弊/约束 |
| --- | --- | --- | --- |
| A 恢复轻量移动壳 | 复活 Expo/壳，接系统分享 + `ops-xhs://` 回跳 | 还原 FR-M10-08 动线 | 冲突 D-224 单一前端红线与 D-244，须先修订决策+另立 XL 工单；成本 L，真机/资质外部阻塞，本轮不排期 |
| B 仅公开页 Web Share + 回跳 | 不做壳；预览页加 Web Share（降级复制链接）+ 可选登录回跳；清理残留深链按钮 | 与 D-244 一致，改动 M/S，复用现役预览页 | 公开页无登录态，回跳仅能到登录/工作台；不覆盖手机写包/整理素材 |
| C 放弃并回写文档 | 取消伴侣 App/深链/SDK 方向，docs 对齐 D-244；保留公开预览；残留按钮随口径清理或标注退役 | 口径最干净、零新增承诺 | FR-M10-08 正式取消/暂缓；未来重启需重新立项 |

**建议倾向**：结合 D-224 红线与 D-244 已批准退役，倾向 **C**；若留轻量增量，可把 B 的「预览页 Web Share + 复制降级」作为 C 下可选小项。A 与现行决策冲突，不建议本轮重启。SDK（UC-03-2）仍以 CF-P2-MOBILE-01 资质到位为前置。

## 4. 回写建议文本（交 UINT-W3 落地，本工单不改既有 docs）

- **docs/04 §8.1 行 661（FR-M10-08）**：「小红书移动 App + 分享 SDK｜FR-M10-08｜**已退役（D-224/RC-15/D-244）**：`mobile/` 已删（`7e5f3c8d`），伴侣 App、`ops-xhs://` 深链、官方 SDK 现役代码均无实现；移动 Web/PWA 按 D-244 退役，手机仅留公开只读预览 `/preview/{token}`。SDK 接入以开放平台资质（CF-P2-MOBILE-01）为前置，未授权不做；伴侣 App/深链走向待 owner 按 C-03 结论拍板后登记。」注：docs/04:641 NFR-11 已是 D-244 口径，无需改。
- **docs/35**：`-01`（blocked 0）状态不变，补注「SDK 唯一前置」；`-02`（todo 22）建议改 blocked/退役口径「Web/PWA 已由 D-244 退役，Expo 骨架与系统分享/深链随 `mobile/` 删除，现役无实现，不恢复，除非另立 XL 修订 D-224」；`-03`（blocked 5）同步「真机分享/深链验收随移动端取消，不再排期；公开预览验收以 RC-17/RC-25 为准」。
- **docs/08 行 6880 第 5 行**：「`mobile/` 已删、RC-15 取消、D-244 退役移动 Web/PWA；现役仅公开只读预览 `/preview/{token}`，无伴侣 App/深链/SDK 实现。UC-03-0 核验完成（证据 `docs/42-evidence/MOBILE-SHARE-AUDIT/`）；走向 A/B/C 待 owner 拍板，未拍板前不排期、不按已交付表述。」
- **docs/06 行 611 NFR-11（唯一过期口径）**：改为「桌面端（Electron）为唯一完整工作台；无 PWA manifest/SW/Web Share Target；手机仅支持公开只读预览 `/preview/{token}`；`/share` 为历史落地页路由，未被系统分享注册。」

## 5. 未验证项

- 未跑 Go/前端/E2E 测试（只读核验）；未真机或浏览器实测 Web Share 可用性；未核历史标签 `archive/web-before-removal` 旧实现。
- D-244 为 docs-only 决策，产品代码未写回；Pack 残留 `ops-xhs://` 按钮是否清理属 UC-03-1/回写范围，本轮未改。
- 未核验部署态公网域名/HTTPS 下预览可达性；该链路历史验收见 RC-17/RC-25 证据目录。
