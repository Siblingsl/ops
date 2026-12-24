# W24-B-16 真实账号指标手工录入与口径对账

- 验收日期：2026-12-24（Asia/Shanghai）
- 环境：隔离库 `ops_w19_acceptance`、隔离工作区 `W19隔离验收工作区`（`82f265e3-7aac-40ef-921e-380ae6901420`）、隔离 API `http://127.0.0.1:18079`、Vite UI `http://127.0.0.1:5174`、隔离 Electron；测试账号 `W24小红书验收账号`。
- 真实指标来源：小红书真实创作中心页面的界面截图（原始文件含真实昵称/头像，不归档；脱敏版见 `real-metrics-page-redacted.png`）。数据读取时间约 2026-12-24 11:12（截图时间）；仅转录截图上可见的真实数字，未编造。

## 真实截图读数（脱敏后仍可核对）

| 真实平台作品（脱敏显示） | 平台发布时间 | 浏览 | 评论 | 点赞 | 收藏 | 分享 | 形态 |
|---|---|---:|---:|---:|---:|---:|---|
| `工位上的松弛感` | 2026-11-24 12:33 | 109 | 0 | 4 | 2 | 0 | 图文 |
| `哪个更真实?` | 2026-08-12 20:53 | 321 | 2 | 9 | 1 | 0 | 图文 |

## 手工录入过程（真实 UI）

- 通过隔离 Electron 打开 `/a/{account}/review`，在复盘表逐篇点击行内 `录入数据` 抽屉填写并保存。
- 为让本地作品可承载手工录入，通过正常 API 新建两个本地作品，并**仅在隔离库**把其状态设为 `published`、`published_at=2026-12-14 09:00Z` 作为验收夹具（不涉及真实生产库）：
  - 作品 1：`293e947a-863c-4790-a65a-0b6f8fbcf92a`，标题 `工位上的松弛感（W24指标补录）`。
  - 作品 2：`9de27f0b-6ca0-46fc-93c4-ef2f46c9e3cb`，标题 `哪个更真实？（W24指标补录）`。
- 作品 1：观看 `109`（单位：个/计数）、点赞 `4`、收藏 `2`、评论 `0`、分享 `0`；阅读口径=计数，分享口径=计数。`POST /api/v1/works/293e947a-.../metrics` 返回 200 → snapshot `980bd788-2057-4c3e-8586-ddca46bcde8b`。
- 作品 2：观看输入 **`0.321`，单位选择 `千`**，UI 归一化提示为 `321`；点赞 `9`、收藏 `1`、评论 `2`、分享 `0`；阅读/分享口径=计数。`POST` 200 → snapshot `a4321f18-d6ff-4508-a50d-b206c75588f9`。
- 保存后 UI 复盘表两行显示 `109` / `321`，记录方式"手动录入 按第 10 天"；保存提示"数据已保存"；见 `review-after-save.png`、`entry-drawer-qian-321.png`。

## 写库核对与单位换算

- `metric_snapshot` 两行（见 `metric-snapshots.json`）：
  - `980bd788-...`：`reads=109, likes=4, favorites=2, comments=0, shares=0, follows_gained=null`，`read_unit=count`、`share_unit=count`，`source=manual`，`quality_state=approved`，`captured_at=2026-12-24T03:20:00Z`，`day_offset=10`。
  - `a4321f18-...`：`reads=321, likes=9, favorites=1, comments=2, shares=0, follows_gained=null`，`read_unit=count`、`share_unit=count`，`source=manual`，`quality_state=approved`，`captured_at=2026-12-24T03:20:00Z`，`day_offset=10`。
- **单位/倍数换算已验证**：真实输入 `0.321 千` 在保存前归一化并写入 `reads=321`（千×1000），不是按字符串直接入库；后端 request 收到的是归一化后的 321。真实数据仅覆盖"个（计数）"和"千"两种输入，**"万"未在本次真实数据上验证**（现有单测/E2E 覆盖，不在此伪称真实）。`follows_gained` 平台创作中心该页未展示，保持 null，未编造。

## 与平台快照字段/UI 口径对账

- C-09 显式单篇指标刷新（见 `../c09/report.md`）在同一测试账号真实作品 `工位上的松弛感` 上得到 `platform_metric_observation` `556606da-4629-4d60-ac76-6ebc1300a16d`（observed `03:34:59Z`）：
  - `view_times={value:117, unit:unknown, exact:true}`（前次 `b49d7df6-...` 为 115）；
  - `like_count=4 (count)`、`favorite_count=2 (count)`、`comment_count=0 (count)`、`share_times={value:0, unit:times}`；
  - `quality_state=needs_confirmation`、`match_state=unmatched`（镜像尚未关联本地作品）。
- 对账结论：
  1. **浏览**：平台真实实时浏览在截图（11:12 读出 109）之后自然增长为 115（11:12:46 观测）→117（11:34:59 观测），与手工录入 109 的差异是采集时间差而非换算错误；小红书观测字段为 `view_times` 且单位 `unknown`，手工录入按 UI"观看"以 `count` 写入，两者口径标识并存，报告不擅自把 `unknown` 视为 `count`。
  2. **点赞/收藏/评论**：平台截图 4/2/0 与真实快照 `like_count=4`、`favorite_count=2`、`comment_count=0` 一致。
  3. **分享**：截图 0 与快照 `share_times=0 unit=times` 一致；手工录入按 UI"分享"以 `count` 写入，存在 `times`（平台观测单位）与 `count`（人工录入单位）两个口径标签，值一致。
  4. **完播**：两篇真实作品均为图文（`image_note`），平台创作中心无视频完播率/完播字段可读，**完播未验**，不编造。

## 证据文件

- `real-metrics-page-redacted.png`：真实创作中心数据页脱敏版（遮住右上账号区与封面人像，保留标题/日期/真实数字）。
- `review-after-save.png`、`entry-drawer-qian-321.png`：手工录入后复盘表与 0.321 千归一化界面。
- `manual-entry-requests-redacted.json`：两次真实 POST 请求/响应（含 reads=321、read_unit/share_unit、source=manual、approved）。
- `metric-snapshots.json`：DB `metric_snapshot` 两行最终数据。
- `ui-entry.log`：UI 自动化操作日志（脚本未输出敏感字段）。

## 未验 / 边界

- 视频完播率/完播数：真实账号无视频作品，**未验**。
- "万"单位真实录入：真实截图两篇数值 < 1000，**未验真实**（千/个已真实验）。
- 平台指标与本地作品自动关联后的自动采纳（`match_state=unmatched` 当前为未关联状态）：属于 C-09 范围，未做人工关联/合并；手工录入与平台观测并存，未相互覆盖。