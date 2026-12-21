# RC-MP-04 · Bilibili 闭环验收证据（工单 C-06）

> 口径来源：`docs/44 §4.2 / §5.2 / §7.1 / §9 Phase 3`、`docs/46 §857–863`（UC-06-1 ~ UC-06-6）。
> 本目录只记录真实运行结果；未在本环境执行的环节一律标 **阻塞 / 未验证**，不以 mock 夹具冒充真实 B站连通性。

## 1. 验收口径（RC-MP-04）

真实 B站创作者账号登录 → 四形态（长视频 / 短视频 / 动态 / 专栏）填表 → 回读落草稿箱 → 人工投稿后回读复盘指标（播放 / 投币 / 弹幕 / 收藏 / 三连效率 / 完播）。证据脱敏归档于本目录。

## 2. 本地已实现（可离线完成部分）

- **RulePack**：`desktop/src/platforms/rules/bilibili.default.json`
  - 登录/创作域白名单 `member.bilibili.com` / `passport.bilibili.com` / `space.bilibili.com`（外加主站 `www.bilibili.com`）；只存草稿步骤；草稿保存文案不含「发布」；回读字段覆盖分区 tid / 自制转载 / 标签 / 封面 / 简介 / 动态文案；投币、弹幕回读路径已声明。
  - 验证码/风控弹窗：`challenge.pause_on_challenge=true`、`submit_blocked=true`，命中即暂停交人工，不做绕过。
- **桌面发布器**：`desktop/src/publish/bilibili.ts`（与既有 xhs 适配器同一 `PublishExecutor` 契约）
  - `saveDraftAfterReadback=true`：回读通过后只点「存草稿」；`submit` 固定拒绝 `direct_submit_not_supported`；验证码检测端口命中返回 `challenge_handoff_required` 并暂停。
  - 未向 `desktop/src/publish/registry.ts` 注册（另一工单独占；接线请求见 C-06 最终报告）。
- **服务端校验**：`server/internal/app/bilibili.go`
  - 四形态标题/简介长度、标签 1–10、自制/转载标志与转载来源 URL、分区 tid、封面比例（长视频 16:9 / 短视频 9:16）、动态配图 ≤9。
  - 形态存在性经 `platformfmt.Def("bilibili", format)` 查询（含 planned）；**未**把 planned 改成 available，也未开放发布通道。
  - `registerBilibiliRoutes` 钩子供 UINT 挂入认证 + editor 组；当前未在 `server.go` 注册（共享文件独占），运行期不产生新路由。
- **节拍面板**：`renderer/lib/bilibili-beats.ts` + `renderer/components/bilibili-beats-panel.tsx` + `renderer/styles/bilibili-beats.css`
  - 弹幕互动位 / 三连唤醒位（开头 10 秒内拒绝）/ 空降坐标（mm:ss 分段看点汇总）；复用 D-01 beats 契约口径。
- **指标口径**：`server/internal/app/bilibili_metrics.go`
  - 投币 coins / 弹幕 danmaku 入 metric_meta；派生 `coin_play_ratio_bp` / `fav_play_ratio_bp` / `triple_rate_bp`（bp=万分之）；完播率与平均观看时长映射 00143 视频列；标准漏斗字段沿用既有 metric_snapshot 列。

## 3. 本地验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `go build ./...` | 通过（非测试包编译干净） |
| `go test ./internal/app -run 'TestBilibili' -count=1` | 11 个用例全部 PASS（校验 7 + 指标 3 + 注册表形态 1） |
| `renderer pnpm typecheck` | 本工单新增文件无类型错误；残留 `pages/work/Editor.tsx` TS2614 为在途 C 批改动，与本工单无关 |
| `renderer node --test tests/c06-bilibili-beats.test.mjs` | 6 个用例全部 PASS |
| `desktop pnpm typecheck` | 本工单 `bilibili.ts` 无类型错误；残留 C-05 `channels.ts` / `channels-loader.ts` 编译错误为在途改动，阻塞本工单全量 `pnpm test` |
| `desktop node --test test/c06-bilibili.test.cjs` | 10 个用例全部 PASS（临时桩接 C-05 骨架后单独编译执行，原文件已逐字节还原） |

## 4. 真实闭环状态：阻塞（BLOCKED）

RC-MP-04 要求的真实 B站链路在本环境**未完成、未验证**，原因：

1. **UC-06-5 跨平台派生依赖 D-05 未开工**：跨平台稿件派生（同一稿拆分四形态）依赖 D-05 落地，本工单只完成单形态校验与节拍/指标口径，未打通跨平台派生流水线。
2. **UC-06-6 无真实 B站创作者账号**：当前环境没有已登录的 B站账号，无法完成扫码登录、真实页面填表、草稿箱回读与人工投稿后的指标回读核对；投币 / 弹幕 / 收藏比 / 完播率字段映射未在真实 DOM 上验证。
3. **平台账号约束尚未放开**：`platform_account` 的 platform CHECK 未纳入 bilibili（随开放平台发布决策 expand-contract 放开）；本工单未改动该约束，也未把 registry 中 planned 形态改为 available。
4. **UP 主对标拆解依赖 A-02/A-08**：A-08 外部数据拆解未完成前，本工单只交付指标口径函数与单测，对标视图待 A-08 落地后接入。

## 5. 明确不做（红线）

- 不做 WBI 逆向、不抓私域接口、不引入代理池；
- 不做验证码绕过、不自动打码；
- 不提供「直接发表 / 批量投稿」入口，桌面端只存草稿，投稿由人工在创作中心完成。
