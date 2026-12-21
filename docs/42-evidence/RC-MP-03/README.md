# RC-MP-03 · 微信视频号闭环验收证据（工单 C-05 / W4）

> 口径来源：`docs/44 §4.1 / §5.2 / §7.1 / §9 Phase 3`、`docs/46 §6.1 C-05`（UC-05-1 ~ UC-05-5）。
> 本目录只记录真实运行结果；未在本环境执行的环节一律标 **阻塞 / 未验证**，不以 mock 夹具冒充真实视频号连通性。

## 1. 验收口径（RC-MP-03）

真实扫码登录视频号 → 绑定公众号账号 → 挂扩展链接 → 填写内容并回读落草稿箱 → 人工发表后回读指标（播放 / 完播 / 转发 / 红心）。证据脱敏归档于本目录。

## 2. 本地已实现（可离线完成部分）

- **RulePack**：`desktop/src/platforms/rules/channels.default.json`
  - 域名白名单 `channels.weixin.qq.com` 及官方扫码域（`*.weixin.qq.com`）；草稿保存文案不含「发布」；回读字段覆盖播放 / 红心 / 收藏 / 评论 / 转发。
- **桌面发布器**：`desktop/src/publish/channels.ts`（`saveDraftAfterReadback=true`；任何 submit 意图在适配器层拒绝 `direct_submit_not_supported`）；`desktop/src/publish/registry.ts` 已接线 `wechat_channels`。
- **服务端校验**：`server/internal/app/wechat_channels.go`
  - 短标题 6–16 字；雷区：中文标点、emoji / 装饰符号、未闭合括号、首尾标点。
  - 双封面规格：`cover_portrait` 3:4、`cover_landscape` 16:9（容差 ±0.05，字段口径复用 D-01 work_media_asset）。
  - 服务端第三层拒绝点发布：409 `direct_submit_not_supported`。
- **生态绑定**：迁移 `00156_account_ecosystem_link.sql`（workspace 隔离；唯一 (workspace_id, wechat_mp_account_id, channels_account_id)；Down 数据保护守卫）。
  - API：`GET/POST/DELETE /api/v1/workspaces/ecosystem-links`（`requireOwner`）；只读聚合 `GET /api/v1/workspaces/ecosystem-links/attribution`（两侧账号已发布作品计数）。
- **受控采集骨架**：`desktop/src/platforms/channels.ts`（单账号手动触发、限速 30s、只读；解析播放 / 完播 / 转发 / 红心 / 评论 / 收藏，缺失字段保持 null；不发起真实请求）。
- **技能**：`builtin:wechat_channels_hook`（纯指令：短标题 / 双封面 / 只存草稿 / 人工确认，不含自动发布或批量）；内置注册表计数 14→15，上限同步 14→15。

## 3. 本地验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `go build ./...` | 结果见 C-05 工单最终报告 |
| `go test ./internal/skills/... -count=1` | 结果见 C-05 工单最终报告 |
| `go test ./internal/app -run 'TestWechatChannels\|TestEcosystemLink\|TestSkillsCanon\|TestSkillsCompleteness' -count=1` | 结果见 C-05 工单最终报告 |
| `go test ./internal/db -run TestAccountEcosystemLink -count=1` | 结果见 C-05 工单最终报告 |
| `desktop pnpm typecheck && pnpm test` | 结果见 C-05 工单最终报告（既有 flake 单独复跑说明） |

## 4. 真实闭环状态：阻塞（BLOCKED）

RC-MP-03 要求的真实视频号链路在本环境**未完成、未验证**，原因：

1. **无真实视频号账号**：当前环境没有已登录的视频号创作者账号，无法完成扫码登录、公众号↔视频号绑定与扩展链接挂载的真实演练。
2. **平台约束尚未放开**：`platform_account` 的 platform CHECK 仍为 `wechat_mp/xhs/toutiao`（UC-04-4，随新平台开放写入时 expand-contract 放开）；视频号账号在 DB 层暂不可建，本工单未改动该约束。
3. **桌面真实页面回读未演练**：受控采集骨架仅完成解析与策略常量；播放 / 完播 / 转发 / 红心未在真实视频号数据页 DOM 上回读核对，完播率字段映射待真实夹具补齐。
4. **草稿→人工发表→指标回读 E2E 未跑**：草稿保存与回读一致由桌面夹具覆盖；真实草稿箱落箱、人工发表后的指标回读未在真实会话中验证。

> 未填写任何真实视频号标题 / 封面 / 指标作为证据；本地夹具测试不代表真实平台连通性。待具备真实账号与扫码条件后，按第 1 节口径补跑并归档脱敏截图 / 回执。

## 5. 遗留接线请求（共享文件，本工单未改；交由 UINT-W4 落地）

1. **路由挂载**：在 `server.go` 鉴权分组内调用 `registerWechatChannelsRoutes(r, s)`（生态绑定 + 归因只读聚合）。
2. **submit-now 兜底接入**：`publish_manual.go` 的点发布拒绝清单目前仅硬编码 `xhs`；服务端 409 兜底已由 `ChannelsSubmitNotSupported()` 导出，待 UINT-W4 接入现有提交端点判断。
3. **平台放开迁移**：UC-04-4 放宽 `platform_account` platform CHECK 与外部账号键正则 / 来源枚举（expand-contract，Down 在有新平台数据时拒绝）；放开后再把 `builtin:wechat_channels_hook` 与 `builtin:publish_flow` 的 Platforms 显式绑定 `wechat_channels`。
4. **桌面 IPC**：主进程接通受控采集入口（单账号手动触发、限速、只读）；内置浏览面板补「回读视频号数据」按钮段。
5. **技能平台绑定**：`builtin:publish_flow` 第 5 步 `gate:"confirm"` 已覆盖视频号流程；Platforms 列表待平台放开后补 `wechat_channels`。

## 6. 待确认口径

- 归因视图范围：当前只返回两侧账号已发布作品数量；公众号文章 ↔ 视频号作品相互引流指标的完整归因（阅读 / 跳转 / 转化）待真实数据页与指标 schema 确认后扩展。
