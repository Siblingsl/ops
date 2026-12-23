# W17-C03 产品代码清理报告（D-250.2 / O2，owner 批准选 C）

- 日期：2026-12-23
- 口径：**放弃移动壳 / 伴侣 App / 深链 / 官方 SDK 方向**；保留公开只读预览 `/preview/{token}`；回写退役口径由 W17-DOCS 负责；本切片只做产品代码残留清理与定向测试。
- 边界：未修改 `docs/46`、`docs/90` 等共享文档；未执行 `git add` / `commit` / `push`；未恢复第二前端 `web/`；未新增 Web Share（方案 B 可选小项，按 C 不默认做）。

## 1. 盘点范围与方法

全仓检索 `renderer/`、`desktop/src/`、`shared/`、`server/` 中以下残留：移动壳入口、移动端下载/打开 App、自定义协议深链按钮、redeem/分享回跳按钮、`/preview/{token}` 之外的分享导航入口、旧 PWA share-target 落地页。检索词含 `ops-xhs://`、`伴侣`、`SharePage`、`/share`、`navigator.share`、`canShare`、`share_target`、`manifest`、`serviceWorker`、`redeem`、`深链` 等。

盘点基线证据：`docs/42-evidence/MOBILE-SHARE-AUDIT/README.md`（UC-03-0 只读核验）。

## 2. 实际改动清单（文件 / 精确符号）

### 2.1 `renderer/pages/Share.tsx`（整文件删除）

- 旧 PWA share-target 落地页：读取 URL `title/text/url` 后提交 `/inbox` 或 `/materials`。
- 仓库无任何 manifest `share_target` 注册，系统不会唤起该页；属 D-244 退役的移动 Web/PWA 残留。
- 全仓检索确认删除前无其他文件引用该页（仅 `App.tsx` 懒加载）。

### 2.2 `renderer/App.tsx`

- 删除懒加载声明：`const SharePage = lazy(() => import('./pages/Share'))`。
- 删除路由：`<Route path="share" element={<S><SharePage /></S>} />`。
- 保留公开预览路由：`<Route path="preview/:token" element={<S><PublicPreview /></S>} />`（未改动）。

### 2.3 `renderer/pages/work/Pack.tsx`

- 删除「复制伴侣深链」按钮及其 `onClick`：原逻辑拼接 `ops-xhs://import?<title>&<body>&<topics>` 并 `copyText`；仓库无该 scheme 注册/接收端（`desktop/src/main.ts`、`main/protocol.ts` 仅处理 `ops-desktop`），为纯死链残留。
- 发布包分享块标题由「系统分享 / 伴侣深链」改为「系统分享」；描述去掉 `ops-xhs://` 与「已安装 OPS 分享伴侣的手机」表述，改为「系统分享只整理文案，不代发；浏览器不支持系统分享时可复制全文。」
- 删除打包前置说明列表项：`<Smartphone className="size-3" /> 系统分享与伴侣深链`。
- 保留：剩余「系统分享 / 复制」按钮（`navigator.share({title,text})`，不支持时 `copyText` 降级）；逐块「复制标题/正文/话题/分页」；`published_url` 复制链接；图片 zip 下载。
- 导入核对：`Smartphone` 仍被剩余系统分享按钮使用，未产生未用导入；`copyText`、`toast`、`errorMessage` 仍被引用。

### 2.4 E2E 用例调整

- `renderer/e2e/desktop-creative-ui.spec.ts`：路由遍历清单中移除 `'/share'`（其余 `search`/`images`/`agent` 等保留）。
- `renderer/e2e/w03-w05-w06-p12-work-surfaces.spec.ts`：删除「P12 保存分享：真实渲染、目标切换与逐条保存入口」用例（目标即已退役的 `/share` 落地页）；同步移除因此未再使用的 `preferDesktopAccount` 导入；`api`、`finishChecks`、`registerAccount` 与本地辅助 `electron`/`uploadPng`/`seedWork` 仍被其余用例使用，未删。

### 2.5 新增定向守卫测试

- `renderer/tests/w17-c03-mobile-share-residue.test.mjs`（4 个用例）：
  1. `pages/Share.tsx` 已删除，`App.tsx` 不再引用 `SharePage`、不再注册 `/share` 路由；
  2. `Pack.tsx` 不再出现 `ops-xhs://` 协议与「伴侣深链/分享伴侣/伴侣 App」文案；
  3. 公开只读预览链路保留：`App.tsx` 含 `preview/:token` 路由与 `PublicPreview` 挂载，`PublicPreview.tsx` 仍调用 `/api/v1/public-previews/`，`shared/api-base.ts` 仍导出 `publicPreviewUrl`；
  4. `desktop/src`、`shared`、`server/internal/app` 产品代码无 `ops-xhs://` 协议残留（排除 `node_modules`/`.build`）。

## 3. 保留项（未删除）

| 保留项 | 位置 | 说明 |
| --- | --- | --- |
| 公开只读预览 `/preview/{token}` 服务端链路 | `server/internal/app/preview_link.go`、`server.go`（公开 HTML 页 + JSON + 素材静态资源） | 本轮未改动；定向 Go 测试通过。 |
| 公开预览前端页 | `renderer/pages/PublicPreview.tsx`、`App.tsx` `preview/:token` 路由 | 只读，无登录回跳、无 Web Share 按钮。 |
| 预览链接生成 / 复制 / 二维码 | `renderer/pages/work/Preview.tsx`、`ToutiaoPack.tsx`、`shared/api-base.ts` `publicPreviewUrl` | 既有复制链接能力保留；未改域名拼接口径。 |
| 发布包复制文本 / 图片下载 | `Pack.tsx` 各 `CopyBlock`、`saveImages`（分享 sheet 分支不可用时逐张下载，失败回退 zip）、`published_url` 复制 | 必要复制/下载能力保留。 |
| 桌面端 `ops-desktop://` 协议 | `desktop/src/main.ts`、`main/protocol.ts` | 桌面壳协议，与 C-03 移动深链无关，未触碰。 |
| 应用内设置深链 | `renderer/lib/settings-registry.ts` `deepLinkSettingsEntries` | 作品/设置等既有深链，按任务要求不触碰。 |
| 工作区邀请码、团队会话分享 | `server` 邀请码接口、`shared/conversation-share.ts`、`renderer/lib/conversation-share.ts` | 协作分享，非移动壳/深链残留，未触碰。 |

## 4. 验证记录（实跑命令 / 退出码 / 耗时）

工作目录：`F:\code\project\OPS`。

| # | 命令（在 `renderer/` 下） | 退出码 | 耗时 | 结果 | 日志 |
| --- | --- | --- | --- | --- | --- |
| 1 | `pnpm test:unit`（`node --test tests/*.test.mjs`） | 1 | 38.47s（测试合计 34.78s） | 518 用例：517 通过，1 失败（见 §5.1，非本切片引入） | `w17/c03/unit-test.log` |
| 2 | 定向单测：`node --test tests/public-preview-url.test.mjs tests/w17-c03-mobile-share-residue.test.mjs` | 0 | 2.96s | 7/7 通过（D8 预览链接 3 例 + C-03 守卫 4 例） | `w17/c03/targeted-unit-test.log` |
| 3 | `pnpm typecheck`（`tsc -b --noEmit`） | 0 | 79.16s | 通过，无类型错误 | `w17/c03/typecheck.log` |
| 4 | `pnpm build`（`tsc -b && vite build`） | 0 | 248.14s（vite 构建 2m22s） | 产物含 `PublicPreview-*.js`、`Preview-*.js`；无 Share 分块；CSS/分包告警为既有项，与本次改动无关 | `w17/c03/build.log` |

服务端定向 Go 测试（在 `server/` 下，go1.26.12 windows/amd64）：

| 命令 | 退出码 | 耗时 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| `go test ./internal/app/ -run 'Preview|BE02Preview|PushPreviewRoleGuard' -count=1` | 0 | 119.53s（测试运行 53.68s） | `ok ops/internal/app`；覆盖公开预览 HTML 页、过期/伪造、JSON 契约、头条兼容、推送预览角色守卫、BE02 签名往返与素材写失败 | `w17/c03/go-preview-test.log` |

说明：
- 公开预览既有单测 `public-preview-url.test.mjs` 3 例在定向单测中全部通过；服务端公开预览测试未被本轮改动影响。
- E2E 全量套件（5287/8287/8297）本轮未重跑；本轮仅调整两条与 `/share` 落地页直接相关的用例。`renderer/tsconfig.json` 的 `include` 不含 `e2e/`，E2E 由 Playwright 运行时转译；改动为纯删除用例与未用导入，无新增类型契约。

## 5. 已知失败与未清理项

### 5.1 既有失败：G-02 结构守卫（非本切片引入，未跳过/未放宽）

- 失败用例：`renderer/tests/g02-structure-guard.test.mjs:34` `checkpointMigrations` 期望 157，实际 158；`:35` `deltas` 期望 88，实际 90。
- 守卫 CLI 实测：`migrations=111->158 deltas=90 exceptions=2`；脚本复算 `computed=90 / manifest=90`，相对 manifest 无额外未登记 delta（`EXTRA: []`）。
- 归因：工作树内其他并行切片的未提交服务端 WIP 导致——`server/internal/db/migrations/00158_agent_batch_grant.sql`、`server/internal/app/agent_grants.go`、`server/internal/app/w17_c10_xhs_downgrade_test.go`，以及改动中的 `agent_workbench.go`、`server.go`；manifest 已登记到 90 条，但守卫测试内硬编码常量（157 / 88）尚未随该切片同步。
- 与 C-03 的关系：本切片改动不涉及 g02 追踪的路由、迁移、flag、Shell 导航任一类别；删除的 `pages/Share.tsx` 不属于 g02 快照分类。该失败不在本切片修复范围，需由对应并行切片在登记迁移/flag 后同步守卫常量；本轮未删除、跳过或放宽该测试。

### 5.2 未清理项及原因

| 项 | 位置 | 不清理原因 |
| --- | --- | --- |
| 窄屏手机底部导航（`mobileNav` / `mobileMoreGroups`） | `renderer/layout/Shell.tsx` | 属 NFR-11 / D-244 移动 Web 退役的布局层，归 F-03 / U00-11 切片；C-03 范围为分享/深链残留，未扩大改动面。该导航由既有 `opt-u04-ia-and-relogin` 守卫覆盖，改动需与布局切片协同。 |
| 收件箱空态文案「手机上可以用右下角按钮」与来源标签映射 `{ share: '分享', ... }` | `renderer/components/inbox-panel.tsx:171,179` | 文案/标签层残留，非按钮或入口；移除 `share` 标签会改变历史记录展示（回退原始 source）。归移动 Web 退役文案清理，本轮保留。 |
| `Pack.tsx` `saveImages` 的 `navigator.share({files})` 分支与剩余「系统分享 / 复制」按钮 | `renderer/pages/work/Pack.tsx:229-253,556-567` | 盘点列为现役出站分享，均带桌面可用的下载/复制降级；方案 C 未授权移除既有 Web Share 出站路径，任务要求保留必要复制/下载能力。未在公开预览页新增任何 Web Share。 |
| 编辑器 `?start=1` 等作品/设置深链 | `renderer/pages/work/Check.tsx:479` 等 | 作品/编辑器既有深链，按任务要求不触碰。 |
| 文档中的历史表述（`docs/04/05/06/08/16/22/23/28/35/42/45/46/90` 及 MOBILE-SHARE-AUDIT 证据 README） | `docs/` | 共享文档，按任务边界不修改；退役口径回写由 W17-DOCS 负责。 |

## 6. 未完成 / 剩余风险

- 公开预览链路的真机/外部平台验收仍属外部阻塞项（与 C-03 历史口径一致）；本轮仅在本机类型检查、构建与定向 Go/单测层面验证。
- 两条 E2E 用例随 `/share` 落地页退役而删除；如后续需要移动端收集能力，须按 D-224/D-244 流程重新立项，不在本切片恢复。
