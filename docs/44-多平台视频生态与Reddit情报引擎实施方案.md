# 44 多平台视频生态与 Reddit 情报引擎实施方案

| 项 | 值 |
| --- | --- |
| **文档版本** | v0.1（初版架构与业务深度设计） |
| **编制日期** | 2026-12-02 |
| **当前状态** | **草案 / 待评审（设计态，未实施、未登记正式决策）** |
| **适用范围** | 新增 **微信视频号（`wechat_channels`）**、**Bilibili（`bilibili`）**、**YouTube（`youtube`）** 三大视频/多形态运营平台，新增 **Reddit（`reddit`）** 上游海外情报与跨语境热点引擎，并沉淀面向未来更多平台（抖音/快手/TikTok/X）的通用扩展底座 |
| **拟议任务编号** | `DEV-MP00`（公共底座与视频基建）、`DEV-MP01`（Reddit 情报引擎）、`DEV-MP02`（YouTube 官方 API 闭环）、`DEV-MP03`（微信视频号与公众号双端联动）、`DEV-MP04`（Bilibili 多形态社区闭环） |
| **拟议决策预留** | **编号顺延（D-240，2026-12-21）**：原预留 `D-228`～`D-235` 已顺延至 **`D-245` 起**，拟定决策号必须避让 `D-228`～`D-244`（`D-240` 为 U00-07 决策本身，不占用本号段）。逐项拍板后写入 [90-决策与变更记录.md](90-决策与变更记录.md) 并同步 `04/05/06/08` |
| **前置基线文档** | [04-需求与功能分级.md](04-需求与功能分级.md)、[06-数据与技术架构.md](06-数据与技术架构.md)、[18-账号类型迁移与创作模板设计.md](18-账号类型迁移与创作模板设计.md)、[23-技能系统设计.md](23-技能系统设计.md)、[24-内容生产流水线与运营方法增强设计.md](24-内容生产流水线与运营方法增强设计.md)、[42-真实闭环验收总台账.md](42-真实闭环验收总台账.md)、[43-桌面端主攻与全局优化实施方案.md](43-桌面端主攻与全局优化实施方案.md) |

> **2026-12-21 基线与发号注记（D-240）**：
> 1. **迁移号**：统一由主窗口发号，**≥00145**；当前已发 `00145→B-07`、`00146（预留）→B-08`。本文 §5 与 §12 出现的 `00142`～`00146` 为草案预估编号，开工前以主窗口发号为准，不据此占用号段。
> 2. **Phase 0 基线已存在**：D-232 已完成「注册表 + 3 既有平台 + 3 planned」的 Phase 0 基线；C-04 / UD-01 只做能力 / 规则包 / 媒体 / 指标扩展，**不重复建注册表**。
> 3. **Q-MP-01～08 拍板记录**：见 §9 决策表，已按 2026-12-21 owner 确认的推荐方案登记。

---

## 0. 文档定位、核心战略判断与不可逾越的红线

### 0.1 一句话战略结论

本次扩展**不是**“在 `Platform` 枚举里简单追加三个字符串再复制三套表单”，而是一次从**“图文双平台工具”向“图文 + 音视频多平台运营中枢 + 跨语境海外情报雷达”**的结构性演进：

1. **严格区分两类外部生态的角色边界**：
   - **运营与分发平台（Operating Platforms）**：微信视频号、Bilibili、YouTube（与既有微信公众号、小红书、今日头条并列），承担账号管理、内容创作、合规校验、安全交接（草稿/私密态）、数据回收与同龄复盘。
   - **上游情报与热点雷达（Intelligence Engine）**：Reddit **不作为发布账号平台**，而是定位于**海外一手趋势 / 真实痛点 / 争议论点 / 神评论的高信噪比情报源**，经过跨语言归一化、爆发度评分、国内外信息差识别与反洗稿结构化提炼，反向供给全平台（公众号、小红书、视频号、B站、YouTube）选题与素材库。
2. **双轴强化原则（先强共性底座，再强平台特化）**：
   - **相同点强化（防代码腐化 + 放大创作杠杆）**：先抽离声明式平台能力注册表、混合音视频元数据与本机直传底座、时间码分镜引擎、一源多端内容派生图、通用 RulePack 桌面执行框架、五级通用漏斗与形态分桶归因，消灭“每加一个平台改 60+ 文件”的重复税，让**“一次深度创作/一条优质情报，低成本吃透 6 个平台”**成为现实。
   - **不同点强化（吃透各平台算法与原生红利）**：拒绝“平庸的最大公约数表单”，针对 **视频号（公众号双向联动 + 社交裂变 + 短标题/双封面）**、**B站（中长视频弹幕/三连节奏 + SEO/分区/多形态混发）**、**YouTube（官方 API 优先闭环 + 全球多语言字幕本地化 + A/B 缩略图包 + Shorts/正片双轨）**、**Reddit（三层合规容灾采集 + 爆发斜率与争议度挖掘 + 跨语境信息差四类加工模板）** 分别设计深度原生能力。
3. **坚持 KISS 与实事求是（承接 `docs/43` 收口纪律）**：
   - 保持模块化单体（Go + PostgreSQL + Electron 桌面端 + `renderer/` 唯一前端），不引入微服务、不引入 Redis/Kafka、不在香港轻量云服务器上建重型视频转码/大文件存储集群。
   - 明确区分四态（需求已设计 / 代码已实现 / 验证已通过 / 任务已交付）：本文档落地仅代表**方案已设计（待评审）**，不代表功能已实现或已获准开工。

### 0.2 不可逾越的既有红线与新增平台合规底线

任何后续实施必须同时满足 OPS 既有红线（`AGENTS.md`、`D-001`、`D-117`、`D-222`、`D-224`、`HC-01`～`HC-31`）与新平台专项底线：

| 类别 | 强制红线 | 对应守卫 / 决策 | 在新平台中的具体落点 |
| --- | --- | --- | --- |
| **人机确认与防批量** | 禁止任何“全部起草/全部采纳/全部确认/一键群发/定时自动公开”入口或接口 | `D-001`、`D-117`、`HC-01/04/05/16/22` | Reddit 情报只能逐条采纳成选题/素材；视频号/B站/YouTube 均只能单作品提交，不提供多平台“一键全部公开发布” |
| **发布安全闸门** | 只到草稿箱或私密态，绝不代点最终公开发布 | `D-222`、`D-223`、`HC-06/07` | 视频号、B站桌面适配器强制 `saveDraftAfterReadback=true` 仅存草稿；YouTube 官方 API 强制硬锁 `privacyStatus="private"` 作为官方云端草稿；`published` 仍只由人工回填 `markPublished` 写入 |
| **路由命名防踩雷** | 路由表含 `draft` 的路径严格受限白名单（4 条） | `TestHC03` (`hc_test.go:200`) | **严禁新增任何 URL 含 `draft` 字样的新接口**（例如不得建 `/youtube/draft`、`/bilibili/draft`，统一走 `/publish-tasks` 或 `/youtube/private-upload`） |
| **采集与反爬边界** | 无认证爬虫 `crawl.Client` 严禁带 `Cookie`/`Authorization`、严禁自建 `http.Client`、严禁引入 `playwright`/`chromedp`/`proxy_pool`/逆向签名参数 | `TestHC21/23/24` (`hc_test.go:23-1090`) | Reddit RSS 走 `crawl.Client`；Reddit OAuth 与 YouTube API 独立建包（`internal/reddit`、`internal/youtube`），不混入 `internal/crawl`；B站/视频号不逆向 `WBI`/`-352` 绕风控，只走桌面端真实登录会话 + `challenge-detect` 遇验证码交还人工 |
| **反洗稿与隐私底线** | 禁止将第三方正文原文直接喂入生成提示词；禁止持久化评论者真实昵称 | `TestHC24`、`00082`、`platform_comment_facts.go` | Reddit 原帖全文与热评、B站/YouTube 对标视频字幕只产出**结构化信号/观点摘要/出处线索**；经用户填观点（`HC-02`）后原创改写，叠加重叠度检测与来源署名提醒 |
| **前端与目录红线** | 不重建第二套前端，不删 `shared/`，不篡改已有迁移 `00001`–`00141` | `D-224`、`docs/43 §0.4` | 新迁移严格从 `00142` 起步并配套数据保护型 `Down` 守卫；所有前端改造仅在 `shared/` 与 `renderer/` 内完成 |

---

## 1. 现状代码基线核查与外部开源/平台生态调研

### 1.1 仓库现状基线（实测代码证据）

在着手任何设计前，对 `F:\code\project\OPS` 全仓进行了只读代码核验，得出以下 6 项决定架构走向的关键事实：

1. **多平台硬编码耦合度极高（以历史接入今日头条为实证样本）**：
   - 全仓仅支持 3 个创作平台（`wechat_mp`、`xhs`、`toutiao`）与 9 种内容形态（`server/internal/platformfmt/matrix.go:5-9`、`shared/types.ts:1-3`）。
   - 检索全仓引用 `"toutiao"` 的生产文件：Go 后端 **34 个**、前端 `renderer/` + `shared/` **22 个（24 处散落触点）**、桌面端 `desktop/src/` **5 个**、SQL 迁移 **2 个（`00046`/`00047`）**——合计 **60+ 文件**。
   - 诸如“是否允许单作品自选形态”（`creation_format.go:21`、`checkformats.go:57`）、“是否按形态分桶计算读者归因”（`review_loop.go:53`、`review.go:107`）均写死了 `platform == "toutiao"` 特判。
   - **结论**：若不先抽离平台声明式注册表，直接硬塞 3 个视频平台 + Reddit 会让代码耦合度失控。

2. **数据库 `platform` / 形态 / 来源 CHECK 约束分散在 12+ 张表**：
   - 最新迁移为 `server/internal/db/migrations/00141_parser_event_asset_fk.sql`（goose 嵌入式迁移）。
   - 核查到受平台/形态/来源约束的既有表清单：`platform_account`（`00046`）、`platform_connection`（`00049`，当前甚至仍阻断 `toutiao`）、`platform_sync_operation` / `platform_account_snapshot` / `platform_work_mirror`（`00053`）、`platform_metric_observation`（`00049/00053`）、`platform_adapter_breaker`（`00051`）、`publish_manifest` / `publish_task` / `publish_channel_state` / `publish_health_check`（`00112/00116/00117`）、`benchmark_target`（`00080/00121`）、`metric_snapshot`（`source` CHECK + `metric_source_rank()`）、`work_build` / `work_build_artifact`（`00076/00134`）。
   - 现有 `work` 表通过稀疏列 `wechat_msgid`、`xhs_note_id` 记录外部作品绑定，无法优雅扩展到 6+ 平台；同时注意到 `00126_conversion_attribution.sql` 中 `conversion_link.platform` 已预置 `'youtube' | 'bilibili'` 作为外链转化渠道，与创作账号 `platform_account.platform` 需清晰对齐并保持语义一致。

3. **当前是纯图文资产底座，尚无音视频承载模型**：
   - `server/internal/app/assets.go:43-48` 限定 `maxUploadBytes = 20MB`、`maxStoredBytes = 1MB` 且强制 `image.Decode`；`publish_manifest.go` 仅纳入 `mime LIKE 'image/%'`。
   - `formats.go:11` 明确 `script` 只是纯文本脚本文档。
   - `server/internal/ai/transcribe.go` 已具备 OpenAI 兼容 ASR 转写能力（内存转发不落盘），`PlatformWorkMirror` 已预留 `media_refs[].duration_seconds`，但本地作品侧完全缺失视频元数据、字幕轨、时间码分镜与双封面协同。
   - **部署拓扑约束**：`docs/06 §2.2` 明确服务端部署在**香港轻量云服务器**，带宽与磁盘受限，**绝不可把 GB 级视频原片中转到轻量云磁盘**。

4. **现有热点采集与匹配管道存在“中文单语假设”与“Atom 正文盲区”**：
   - `server/internal/crawl/sources.go:184-207` 的 `ParseRSS` 在解析 Atom 时仅读取 `<summary>`，未读取 `<content>`——而 Reddit Atom `.rss` 正文在 `<content type="html">` 中，直接接入会丢失全部摘要。
   - `server/internal/app/hot.go:160` 热点候选初筛使用纯词面 `jaccard(terms(query), terms(h.Title+" "+h.Summary))`；`riskForTitle`（`:107-121`）仅检查中文灾情/政治词。英文 Reddit 信号若不做跨语言归一化，匹配中文账号策略得分恒为 0 且绕过风控过滤。

5. **桌面端已有极佳的工程基础可直接复用升级**：
   - `desktop/src/platform-profile.ts`（按 `origin × userId × workspaceId × deviceId × platform × accountId` 物理隔离浏览器 profile，含磁盘配额与防 symlink 逃逸）。
   - `desktop/src/platforms/rules/loader.ts` + `xhs.default.json`（OPT-E01 规则包外部化，目前仅 `xhs` 接入）。
   - `desktop/src/platforms/challenge-detect.ts`（9 类风控检测 + 人工交接绝不自动打码）、`human-input.ts`（拟人操作）、`browser_task_policy.go`（F5 三道闸）、`PublishLoopLock`（发布与采集互斥）、`benchmark-observe.ts`（临时无登录态独立 partition 观测公开页）。
   - `metric_snapshot` 已具备 `metric_meta JSONB`、`read_unit`/`share_unit`/`quality_state` 与 `metric_projection.go` 版本化字段投影注册表。

6. **当前外部真实闭环优先级背景**：
   - 据 `docs/43 §0.1`，仓库 26 项真实闭环已通 11 项（含公众号草稿 RC-01、小红书草稿与回读 RC-05、Tavily 联网搜索 RC-12 等），头条目前在 UI 上折叠为实验平台。新平台切忌铺大摊子“样样半成品”，必须分阶段逐个打通真实闭环。

---

### 1.2 外部平台接口/政策事实核验（2025–2026 现状）

| 平台 | 官方开放 API 现状 | 认证与配额/限制 | 关键规则与技术实测坑点 | OPS 选定主技术路径 |
| --- | --- | --- | --- | --- |
| **微信视频号**<br>(`wechat_channels`) | 无个人/通用创作者内容发布 OpenAPI（开放接口仅限小程序/视频号小店/腾讯广告） | 微信扫码登录 `channels.weixin.qq.com`（Cookie/登录态时效较短，需防同一微信切换主体） | 短标题 6–16 字对特殊符号/未闭合标点极敏感；支持横竖双封面；文案与评论严禁外链/导流加微；**扩展链接挂载公众号文章**是微信生态王牌 | **桌面端 RulePack 浏览器适配器（只存草稿）** + 手动发布包兜底 + 桌面受控采集 |
| **Bilibili**<br>(`bilibili`) | 官方开放平台聚焦企业/直播/游戏/MCN，无个人通用免费投稿 API | Web 创作中心 `member.bilibili.com` 扫码登录；非官方直传依赖 `SESSDATA` + `buvid3` + 动态 `WBI` 签名 | 缺/错 `WBI` 签名或高频直调易触发 `-352` 风控或极验验证；标题 ≤80 字、常规简介 250 字（部分分区 2000 字）、标签必填（≤10 个）；支持视频/动态/专栏多形态 | **桌面端 RulePack 浏览器适配器（只存草稿）** + 公开榜单受控只读 + 手动发布包兜底（**不写后端私域逆向脚本**） |
| **YouTube**<br>(`youtube`) | **极完善**：YouTube Data API v3（上传/元数据/封面/字幕/播放列表/多语言）+ YouTube Analytics API（表现回流） | Google OAuth 2.0；`videos.insert` 独立上传配额桶默认 100 次/日，常规读取 10,000 units/日；配额扩容需过 Compliance Audit | Shorts 上限已扩至 **3 分钟（180s，9:16/1:1）**；**Data API v3 尚缺 AI 合成内容声明（Altered/Synthetic Media）直写字段**；**Analytics API 不直接提供 Impressions & CTR**（需 Studio 导出/观测补齐） | **官方 OAuth API 一等公民（强制上传 `privacyStatus="private"` 云端草稿）** + 桌面直传大文件 + Studio CTR 补齐 + 手动包兜底 |
| **Reddit**<br>(`reddit`) | 官方 Data API（`oauth.reddit.com`）存在，但 **2025-11 起实施 Responsible Builder Policy** | **关闭自助创建 OAuth App**，须人工预审；商业/AI 训练严禁未经合同抓取；获批免费层 100 QPM（读 `X-Ratelimit-*`） | **未认证 `.json` 接口已全面 403 Forbidden**；公开 `.rss` Atom 仍可用但限速约 1 req/min 且无分数/评论数/深层评论树，正文在 `<content>` 中 | **三层合规容灾采集**：Tier1 获批 OAuth 连接器 + Tier2 低频 RSS & 桌面用户浏览一键摘取 + Tier3 Tavily/SearXNG 站点搜索与链接导入 |

---

### 1.3 同类开源项目调研对比与借鉴边界（遵循 `AGENTS.md` 核心原则）

> 声明：以下为方案设计期的方法调研与架构对比，**本期全部遵循 OPS 架构自研，不直接引入任何外部脚本依赖或 AGPL/无证源码**。

| 开源参考项目 | 核心思路与亮点 | 暴露的风险与局限 | OPS 的吸收与明确不采纳边界 |
| --- | --- | --- | --- |
| **`social-auto-upload`**（Python + Playwright/Patchright 多平台上传） | 覆盖视频号/B站/小红书等 Web 后台；支持视频号双封面、合集、存草稿模式与 CLI 编排 | 硬编码 DOM 选择器易随平台改版失效；侧重“无人值守自动直发/定时发布”；单机明文 Cookie 存盘缺乏多租户审计与策略闸门 | **吸收**：视频号双封面/短标题/合集字段拆解、存草稿流程状态拆解。<br>**不采纳**：不引入 Python/Playwright 运行时；绝不自动点“发布”；改用 OPS 既有 Electron CDP + `RulePack` + F5 三道闸 + 截图五字段回读 |
| **`biliup` / `biliup-rs`**（Rust/Python B站分片上传） | 直接对接 B站预上传与多线路分片直传，大文件吞吐高、支持分P与标签配置 | 依赖非官方逆向接口与本地 Cookie，随 B站风控（`-352`/极验）与协议变更存在封号及法务维护风险 | **吸收**：大视频分片校验、断点续传思维（用于合法的 YouTube Resumable Upload）及 B站分P/分区/自制转载字段全集。<br>**不采纳**：不在服务端或桌面端实现 B站非官方私域接口直传，首期坚持 `member.bilibili.com` 真实会话填表存草稿 |
| **`SocialSisterYi/bilibili-API-collect`**（社区接口文档） | 详尽梳理 B站稿件字段约束、弹幕/三连/分区编码与指标口径 | 原仓库曾因法务警告受限；深度接口依赖 WBI 逆向签名 | **吸收**：仅参考公开产品字段规格（字数、分区、指标定义）。<br>**不采纳**：严禁编写 WBI 签名逆向器或私域抓包接口 |
| **`yt-dlp` / `youtube-transcript-api`**（YouTube 公开元信息与字幕生态） | 对标视频章节、公开字幕（SRT/VTT）提取模式清晰，便于做竞品结构拆解 | 自动化高频抓取可能触发 YouTube 429/IP 限流与 PoToken 校验 | **吸收**：字幕时间轴→分镜拆解结构与 Chapters 解析规则。<br>**不采纳**：不在服务端高频爬取 YouTube 视频流；本人频道走官方 `captions` API，竞品拆解优先用户贴字幕/链接或低频桌面受控观测 |
| **`PRAW` / Reddit 监控工具（如 `Redditor` / RSS 雷达类项目）** | 规范的 OAuth 令牌刷新、`X-Ratelimit-Remaining` 自适应退避、Subreddit 多维排序（`rising`/`top`/`controversial`）与痛点关键词提取 | 2025-11 后新开发者难以即时获批 OAuth Key；直接洗稿转发存在版权与社区合规风险 | **吸收**：动态读限速响应头退避算法、Subreddit 赛道矩阵与“爆发斜率+争议比”选题模型。<br>**不采纳**：不引入 Python 依赖（Go 原生实现）；绝不做无认证 `.json` 强爬或全文翻译搬运 |

---

## 2. 总体架构蓝图（共性底座 + 差异特化 + 情报闭环）

```mermaid
flowchart TD
  subgraph S1["上游情报与热点层（Intelligence Layer）"]
    R1["Reddit 三层合规采集\nOAuth / RSS / 桌面摘取 / Tavily"]
    D1["国内既有热点源\n百度 / 头条 / RSS 预设 / 联网搜索"]
    E1["跨语言信号归一化引擎\n中英意译 + 爆发斜率 + 争议比 + 信息差标记 + 英文高危过滤"]
    R1 --> E1
    D1 --> E1
  end

  subgraph S2["统一内容母体与混合生产底座（Common Core）"]
    T1["选题池 & 六维体检\nHC-01 逐条采纳"]
    M1["素材库 & 对标拆解\nHC-24 仅结构摘要+出处"]
    W1["一源多端内容母体\n长文段落 / 时间码分镜 Beat Sheet / 双封面工坊"]
    V1["混合媒体资产层\n元数据上云 work_media_asset + 大视频本机校验直传"]
    E1 -->|"逐条采纳"| T1
    E1 -->|"逐条入库"| M1
    T1 --> W1
    M1 --> W1
    W1 <--> V1
  end

  subgraph S3["平台差异化特化引擎（Platform Specialization）"]
    P_WX["公众号 + 视频号\n双微信生态联动\n短标题/双封面/扩展链接"]
    P_BL["Bilibili\n中长视频/动态/专栏\n弹幕埋点/三连节点/分区SEO"]
    P_YT["YouTube\nLong-form / Shorts\n多语言字幕/章节/A-B封面包"]
    P_OT["既有图文平台\n小红书 / 今日头条"]
    W1 -->|"一源多端派生"| P_WX
    W1 -->|"一源多端派生"| P_BL
    W1 -->|"一源多端派生"| P_YT
    W1 -->|"一源多端派生"| P_OT
  end

  subgraph S4["双轨安全交接层（仅草稿/私密态，绝不代点公开）"]
    G_API["官方 API 通道\n公众号 DraftAdd\nYouTube Private Resumable Upload"]
    G_DESK["Electron 桌面 RulePack 适配器\n视频号 / B站 / 小红书 / 头条\nF5三道闸 + 截图五字段回读 + 仅存草稿"]
    G_MAN["全平台统一手动发布包\n文案 + 封面 + SRT + 清单 Todos"]
    P_YT --> G_API
    P_WX --> G_API
    P_WX --> G_DESK
    P_BL --> G_DESK
    P_OT --> G_DESK
    P_WX -.-> G_MAN
    P_BL -.-> G_MAN
    P_YT -.-> G_MAN
  end

  subgraph S5["五级漏斗回收与跨平台归因复盘（Feedback Loop）"]
    F1["人工确认 published\nH-07 唯一真源"]
    F2["多源指标回流\nYouTube Analytics API / 桌面受控采集 / CSV导入"]
    F3["形态分桶同龄对比 & 跨平台同题复盘\nD1/D3/D7/D14/D30 + 评论问题矿库"]
    G_API --> F1
    G_DESK --> F1
    G_MAN --> F1
    F1 --> F2 --> F3
    F3 -->|"沉淀账号 AI 记忆"| W1
    F3 -->|"高频观众提问"| T1
  end
```

---

## 3. 相同点强化设计：六大统一公共底座（Common Core）

> **核心理念**：不同平台表面上是“不同网站的上传框”，但从运营第一性原理拆解，**选题发现 → 母体创作 → 媒体装配 → 安全交接 → 漏斗复盘 → 经验沉淀** 有 70% 的骨架高度同构。把这 70% 做成极简、高内聚、声明式的公共引擎，不仅能消灭 60+ 处散落耦合，更能让创作者以 **1 倍创作精力换取 4–6 倍平台分发复利**。

### 3.1 相同点强化一：声明式平台能力注册表（消除 60+ 处 `if platform ==` 硬编码）

将当前分散在 `platformfmt/matrix.go`、`creation_format.go`、`publish_platform_spec.go`、`publish_capability.go`、`review_loop.go`、`renderer/components/ui.tsx` 的平台判断，统一收口为**前后端同构的声明式能力描述符**：

- 后端单一事实源：`server/internal/platformfmt/registry.go`（取代零散 map）
- 前端共享镜像：`shared/platform-registry.ts`（通过新增单测守卫断言前后端枚举与核心策略零漂移）

```go
type PlatformCategory string // "operating" | "intelligence"
type DirectSubmitPolicy string // "forbidden" | "private_draft_only" | "explicit_once"

type PlatformDescriptor struct {
    ID                   string             // wechat_mp | xhs | toutiao | wechat_channels | bilibili | youtube
    Category             PlatformCategory   // 运营平台 vs 情报引擎（reddit 独立登记，不进入账号创建枚举）
    DisplayName          string
    ShortMark            string             // 单字/双字徽标：公 / 红 / 头 / 视 / B / YT
    AllowedFormats       []string           // 该平台允许的作品形态
    AllowsPerWorkFormat  bool               // 是否允许同号下逐作品自选形态（toutiao/wechat_channels/bilibili/youtube = true）
    MediaProfile         MediaCapabilities  // 支持 image / video / audio / subtitle / dual_cover / chapters
    Channels             []ChannelSpec      // api / desktop / manual 支持度与依赖前提
    DirectSubmitPolicy   DirectSubmitPolicy // 铁血安全策略：wechat_channels/bilibili/xhs=forbidden；youtube=private_draft_only
    FormatBucketReview   bool               // 复盘归因是否按内容形态分桶（多形态平台统一 true，不再特判 toutiao）
    SupportsBenchmark    bool               // 是否支持对标库与公开观测
    SupportsCommentInbox bool               // 是否支持逐条评论收件箱
    ExternalKeyPrefix    string             // 外部账号标识前缀，如 wechat_channels_finder / bilibili_mid / youtube_channel
}
```

**全平台统一内容形态矩阵（由 9 种最小扩充至 13 种，坚守 D-048 有限枚举原则）**：

| 平台 ID | 中文名 | 是否支持同号多形态 | 允许的 `content_format` | 说明 |
| --- | --- | --- | --- | --- |
| `wechat_mp` | 微信公众号 | 否（沿用 D-123 同平台迁移） | `long_article`, `qa_article`, `briefing`, `card_post`, `script`, `comic` | 保持 100% 向后兼容 |
| `xhs` | 小红书 | 否 | `image_note`, `list_note`, `card_post`, `script`, `comic` | 保持 100% 向后兼容 |
| `toutiao` | 今日头条 | 是 | `long_article`, `micro_post` | 保持 100% 向后兼容 |
| **`wechat_channels`** | **微信视频号** | **是** | **`short_video`**, **`long_video`**, **`image_note`** | 视频号同时支持竖屏短视频、横屏中视频及竖屏图文 |
| **`bilibili`** | **Bilibili（B站）** | **是** | **`long_video`**, **`short_video`**, **`dynamic_post`**, **`column_article`** | 覆盖 UP 主日常全矩阵（正片+切片+动态养号+专栏长文） |
| **`youtube`** | **YouTube** | **是** | **`long_video`**, **`short_video`**, **`community_post`** | 覆盖横屏正片 + ≤180s Shorts + 社区互动帖 |

> **关键设计**：新增的 4 个形态仅为 `short_video`、`long_video`、`dynamic_post`、`column_article`/`community_post`（其中若进一步贯彻 KISS，`dynamic_post` 与 `community_post` 底层共享“轻图文互动帖”工作流结构，仅在平台 Spec 约束字数/配图数差异；`column_article` 复用 `long_article` 段落编辑器！）。因此编辑器实际上**只需新增 1 套“视频脚本与媒体工坊”主形态**，极大压缩维护面！

### 3.2 相同点强化二：混合媒体资产架构（“元数据上云 + 大视频本机校验直传”）

视频号、B站、YouTube 的第一大共性难点是**动辄 200MB～15GB 的成片视频**。现有 `asset` 表硬限 20MB 且强制 `image.Decode`，且香港轻量云服务器带宽与磁盘昂贵。

**架构决策（第一性原理）**：彻底分离**“云端元数据真源”**与**“本机大文件实体”**。

1. **云端（PostgreSQL `work_media_asset`）只存轻量结构化事实**：
   - 资产角色 `role`：`primary_video`（成片主视频）、`cover_landscape`（16:9 横版封面，复用 `asset`）、`cover_portrait`（3:4 或 9:16 竖版封面，复用 `asset`）、`cover_ab_variant`（A/B 候选封面）、`subtitle_track`（SRT/VTT 字幕文件，轻量纯文本可存云端）、`audio_track`（提取后的低码率语音，仅临时转写，遵守 `transcribe.go` 音频不落盘原则）。
   - 技术规格字段：`sha256`、`file_bytes`、`mime`、`container`（mp4/mov/webm）、`video_codec`（h264/hevc/av1）、`audio_codec`、`duration_ms`、`width`、`height`、`fps`、`bitrate_kbps`、`aspect_ratio`、`loudness_lufs`（可选）。
   - 本机绑定字段：`origin_device_id`、`local_path_hash`（防明文泄露用户目录结构到服务端日志）、本机 Electron `local_media_index.json` 维护 `media_asset_id ↔ 本机绝对路径 + mtime + sha256`。
   - **关键帧预览图**：桌面端在导入本地视频时自动抽取 3–5 张轻量 JPEG 关键帧（总计 <300KB）作为普通 `asset` 上传云端，供团队其他成员（Editor/Viewer）在线审片、选封面帧、做视觉体检！
2. **零外部依赖兼容的本机视频探测策略**：
   - 优先使用本机已安装的 `ffprobe`（若用户环境存在，可得完整 codec/bitrate/LUFS/精准抽帧）；
   - **零依赖兜底**：若普通创作者未安装 `ffmpeg`/`ffprobe`，Electron 渲染/隐藏页直接利用 Chromium 原生 `<video>` + `<canvas>` 提取 `duration`、`videoWidth`、`videoHeight` 与关键帧截图，并用 Node `fs.createReadStream` 流式算 SHA-256——**保证开箱即用，不强迫用户折腾命令行环境**！
3. **发布传输零中转**：
   - 视频号/B站（桌面适配器）：Electron 直接用本机路径校验 SHA-256 一致后通过 CDP `DOM.setFileInputFiles` 注入上传框；
   - YouTube（官方 API）：服务端校验 Manifest 与 OAuth Token 后签发短期 `upload_session_url`（通过 Google Resumable Upload 初始化拿到 `Location` URL），交由**桌面端直接流式分片 PUT 到 Google Upload Endpoint**（不经过香港服务器流量中转，且支持断网续传！）；若团队异地协作且文件 ≤200MB（如 Shorts），未来可按需扩展兼容 S3/R2 预签名中转（本期不强依赖）。

### 3.3 相同点强化三：统一时间码视频分镜引擎（Time-Coded Beat Sheet）与双封面工坊

视频号、B站、YouTube 三平台在创作阶段共享同一套底层节拍语法——**“前 3 秒留存钩子 → 信息递进节拍 → 画面/字幕提示 → 章节时间戳 → 自然互动收束”**：

1. **结构化分镜节拍表（`work_video_beat`，挂靠 `work_id`，与 `work_section` 平行兼容）**：
   - 每个节拍含：`position`、`beat_type`（`hook` / `context` / `core_point` / `demo` / `climax` / `cta`）、`chapter_title`（可选，自动汇总为 YouTube `00:00` Chapters 与 B站分段看点）、`target_duration_sec`、`spoken_script`（口播台词，编辑器实时按语速 220–260 字/分钟估算预计时长并提示总时长是否超出 Shorts 180s 或视频号最佳区间）、`visual_cue`（画面/B-roll/录屏/素材指引）、`on_screen_text`（画面花字/关键词）、`interaction_cue`（平台差异化互动位：B站=弹幕/三连点、视频号=转发共鸣金句、YouTube=置顶提问/End Screen 引流）。
2. **音频/字幕逆向反哺（成片 → 文本同步）**：
   - 创作者常先口播拍完再写标题/简介/字幕。支持在桌面端导入成片 → 抽取轻量化音频（或导入剪映/Premiere 导出的 `.srt`）→ 调用 OPS 已有 `internal/ai/transcribe.go`（ASR）生成时间轴文本 → AI 一键完成：**① 错别字/口癖校对；② 自动切分 `00:00` 章节时间码；③ 依据真实成片内容反推各平台标题、简介、标签与多语言字幕**，确保“标题/简介与成片 100% 事实一致（遵守 `builtin:factual_honesty`）”！
3. **跨平台封面工坊升级（`shared/cover-build.ts` + `cx_cover_build.go`）**：
   - 在现有 5 套微信/小红书预设基础上，新增视频平台标准预设与**安全区蒙版校验**（渲染预览时叠加各平台真实遮挡红线）：
     - `channels_34`（1080×1440，视频号竖屏推荐流/主页，标注左下角短标题区 + 右侧点赞栏禁区）
     - `channels_169`（1280×720，视频号横屏/微信聊天转发卡片，标注中心 1:1 裁切安全区）
     - `bilibili_169`（1920×1080 / 1146×717，标注右下角时长角标 + 左下角播放/弹幕角标禁区）
     - `youtube_169`（1280×720，强制 ≤2MB，标注右下角时长角标 + 移动端小图可读字号预警）
     - `youtube_shorts_916`（1080×1920，标注底部标题与右侧交互栏禁区）

### 3.4 相同点强化四：“一源多端”母体派生矩阵（One-Core, Multi-Platform Derivation）

升级 `server/internal/app/writing_derive.go` 中的 `deriveMatrix`（严格保持 `HC-09` 禁止同平台派生），建立**图文 ↔ 长视频 ↔ 短视频 ↔ 轻动态**的四象限跨平台内容复利网络：

| 源内容（母体） | 目标平台 × 目标形态 | AI 结构转换策略（事实不虚构、出处必保留） |
| --- | --- | --- |
| **公众号长文 / B站专栏** | **B站 `long_video` / YouTube `long_video`** | 论述段转为时间码分镜 `work_video_beat`：把书面长句口语化，补齐前 15s 钩子、画面/图表建议、章节节点与互动埋点 |
| **公众号长文 / B站长视频** | **视频号 `short_video` / YouTube `short_video` (Shorts)** | 拆解提炼单点最强反差/结论（支持按单核心论点生成 1 条聚焦 ≤60s–180s 的高密度口播脚本，**不硬塞整篇长文**） |
| **B站 / YouTube `long_video`（含字幕/分镜）** | **公众号 `long_article` / 小红书 `image_note` / B站 `column_article`** | 基于已确认脚本或成片 SRT，反向结构化展开为深度长图文（4–8 节小标题）或小红书清单图文，实现“视频反哺图文” |
| **B站 / YouTube / 视频号 视频作品** | **B站 `dynamic_post` / YouTube `community_post` / 头条 `micro_post`** | 提取 1 个争议提问或核心金句 + 关键帧配图，生成预热/投票/二次引流互动帖 |
| **B站 `long_video`（中文）** | **YouTube `long_video`（多语言/海外）** | **文化语境重写而非直译**：替换纯国内梗为国际通用参照、重构 SEO 标题与 00:00 Chapters、去除“三连/B站弹幕”口癖改写为 YouTube 原生留存节奏 |
| **视频号 `short_video` ↔ 小红书 `image_note`** | 双向派生 | 视频号强转发观点口播 ↔ 小红书强收藏结构化图文卡片，保留同一组核心事实与数据依据 |

### 3.5 相同点强化五：统一安全发布引擎与通用 `PlatformRulePack` 架构

将现有 `publish_manifest` + `publish_task` + `publish_capability` + `desktop/src/platforms/rules/loader.ts` 抽象为全平台统一执行底座：

1. **扩展 `publishPlatformSpec` 支持媒体硬规则**：在 `publish_platform_spec.go` 新增 `MediaMode`（`text_image` / `video_required` / `hybrid`）、`MaxDurationSec`、`AllowedAspectRatios`、`DualCoverRequired`、`ShortTitleRange`、`SubtitleSupported`、`ChapterRequired`、`AIDisclosureCopy`，所有平台走同一套纯函数校验器 `validatePublishManifest`。
2. **通用化 `PlatformRulePack`**：把 OPT-E01 仅用于 `xhs` 的 `rules/loader.ts` 升级为按 `platform` 加载（`xhs.default.json`、`channels.default.json`、`bilibili.default.json`、`toutiao.default.json`），统一管理官方 URL、锚点、选择器、上传控件定位、`draft_save_texts` 强校验（**硬性断言禁止包含“发布/发表/投稿公开”等立即发布文案**），并在改版触发 `platform_schema_changed` 时走既有 `platform_adapter_breaker` 单版本熔断 + 立即切换 `manual` 发布包兜底。
3. **扩展回读证明器（`publish_readback.go`）支持视频平台七类核验**：在既有 `title / body / tags / cover / schedule` 五字段基础上，按平台按需校验 `video_uploaded`（文件名/时长/上传进度 100% 校验）与 `platform_extras`（如视频号短标题与扩展链接、B站分区与原创类型），回读截图同样存证。
4. **全平台统一降级交付物（`manual` 发布包 ZIP/清单）**：即使平台页面大改版或网络受限，点击导出即可拿到规范文件夹（含 `文案与标题.txt`、`章节时间戳.txt`、`标签.txt`、合规比例封面图、`.srt` 字幕、本地视频路径校验摘要、以及平台专属人工核对 `Todos`）。

### 3.6 相同点强化六：统一五级漏斗复盘、形态分桶归因与受控评论矿库

1. **五级通用运营漏斗（图文与视频一表通算，口径绝不混算）**：
   - `L1 曝光`：`impressions`（展示量，unit=`times`）
   - `L2 点击/消费`：`reads`（图文=阅读数，视频=播放量 `views`，强制标记 `read_unit='times'|'users'`；同口径自动算 `CTR = reads / impressions`）
   - `L3 深度留存（视频新增通用强类型列）`：`avg_view_duration_sec`（平均观看时长秒）、`completion_rate_bp`（完播率基点 0–10000，如 42.35% 存 `4235` 零浮点误差）、`watch_time_sec`（累计观看总时长秒）
   - `L4 互动深化`：通用列 `likes / favorites / comments / shares` + 平台专属 `metric_meta`（B站 `coins`/`danmaku`、视频号 `friend_recommends`/`private_share_ratio`、YouTube `shorts_viewed_rate`）
   - `L5 成长与商业转化`：`follows_gained`（净涨粉/净增订阅）+ `conversion_link`（复用 `00126` 既有表追踪跨平台引流点击与转化）
2. **全面形态分桶归因（消灭 `review_loop.go:53` 头条特判）**：
   - 所有 `FormatBucketReview = true` 的平台（头条、视频号、B站、YouTube）统一按 `(account_id, content_format)` 独立计算 D1/D3/D7/D14/D30 同龄基准线与读者数据偏好，彻底避免“一条 30s Shorts 拿 5 万播放把 20 分钟长视频的 8000 高含金量播放判定成低表现”的统计灾难！
3. **跨平台同主题复盘视图（Cross-Platform Topic Rollup）**：
   - 通过 `work.source_work_id` / `topic_id` 家族关系，一张卡片横向对比同一母题在公众号、小红书、视频号、B站、YouTube 的表现，AI 自动总结：“该主题在 B站/YouTube 收藏投币高（适合深度拆解），但在视频号转发偏低（开头痛点不够贴近生活）”，沉淀为账号级经验记忆。
4. **跨平台受控评论问题矿库**：
   - 沿用 `comment_inbox` + `comment_cluster.go` 逐条确认入库机制（`author_alias` 恒空保护隐私），将 B站高赞疑问评论、YouTube 英文读者提问、视频号私域反馈统一聚类为“观众高频追问”，直接反哺下一轮选题。

---

## 4. 不同点深度强化设计：四大目标逐一击破（Platform Specialization）

> **核心原则**：相同点解决“效率与可维护性”，不同点决定“运营能不能真出爆款”。以下针对四个目标的底层算法机制、用户心智、专属字段、生态红利与技术边界，逐一给出硬核强化设计。

---

### 4.1 微信视频号（`wechat_channels`）：强化「微信双端生态闭环 + 社交裂变 + 短标题与双封面精控」

#### 1) 平台本质差异与算法杠杆
- **核心分发机制**：**社交推荐（好友点赞/红心推荐 + 微信群/朋友圈转发）× 兴趣推荐（前 3–5 秒完播率 + 平均停留）** 双轮驱动。与抖音纯兴趣算法不同，视频号一条内容能否破圈，高度取决于“普通用户愿不愿意点推荐给微信好友看”以及“会不会转发到家族群/行业群/朋友圈”。
- **独家生态红利**：与 OPS 已彻底打通的**微信公众号（RC-01 已闭环）**同属微信原生体系，具备其他任何平台不可复制的**“公域短视频拉新 → 挂载公众号深度转化 → 私域留存复购”**闭环。

#### 2) 针对视频号差异点的 5 项专项强化

| 强化模块 | 具体设计（落地到功能/字段/规则） | 解决的核心痛点 |
| --- | --- | --- |
| **① 公众号 ↔ 视频号双向生态联动引擎（OPS 王牌特色）** | 1. 新增 `account_ecosystem_link` 表，允许 Owner 在工作区内将 1 个 `wechat_mp` 账号与 1 个 `wechat_channels` 账号显式绑定。<br>2. **视频号挂公众号扩展链接**：视频号发布 Manifest 提供「关联本工作区已发布公众号文章」选择器，自动校验 URL 为合法 `mp.weixin.qq.com/s/...` 并填入视频号助手“扩展链接”字段。<br>3. **公众号反插视频号引导**：公众号编辑器在关联账号有同题已发布视频号作品时，提示“建议在公众号后台插入视频号《XXX》卡片”，并自动记录双向关联 ID。<br>4. **双端联动归因复盘**：复盘页展示视频号发布后 24h/72h 对挂载公众号文章阅读量与公众号净增粉的联动曲线。 | 把原本割裂的“写公众号”和“拍视频号”打通成真正的一体化微信生态运营 |
| **② 短标题雷区拦截与双标题工坊** | 1. 视频号投稿同时有「视频描述（≤1000字，含 `#话题`）」与「左下角短标题（6–16 字，部分场景 ≤20 字）」。<br>2. AI 标题工坊针对视频号同步生成 3 组「描述首行钩子 + 6–16 字短标题」组合。<br>3. `validatePublishManifest` 对 `platform_fields.short_title` 强制执行**标点雷区校验**（拦截非法特殊符号、未闭合括号、首尾非法标点、超长字数），并提供一键净化建议，避免后台点击保存/定时时报“短标题字符不合法”。 | 彻底消灭视频号创作者高频踩坑的短标题报错与左下角截断问题 |
| **③ 3:4 竖屏 + 16:9 横屏双封面协同工坊** | 1. Manifest 支持同时绑定 `cover_portrait`（3:4，推荐流/个人主页网格）与 `cover_landscape`（16:9，转发微信好友/朋友圈卡片）。<br>2. 封面预览器内置**微信聊天气泡分享卡片模拟框**与**左下角短标题遮挡安全区**，确保封面大字绝不被视频号短标题遮住。 | 解决“视频号里好看、发到微信群卡片被裁丑或挡字”的转化折损 |
| **④ 社交裂变诊断与私域合规强守卫** | 1. 新增内置技能 `builtin:wechat_channels_hook`：专项强化“前 3 秒身份认同/生活痛点切入”和“社交货币检查（观众转发给同事/家人时是否显得有品味、有帮助或替他表达了心声）”。<br>2. 发布前强拦截视频号高频限流/封号雷区：描述正文/口播字幕中的外部导流 URL、诱导加个人微信/手机号/二维码话术、违规营销引流词（引导改用官方“扩展链接”组件）。 | 顺应视频号社交推荐权重，同时防微杜渐规避微信严厉的引流限流处罚 |
| **⑤ 视频号专属数据指标与登录态治理** | 1. 桌面端 `channels.default.json` 规则包对接 `https://channels.weixin.qq.com`，登录前强制二次核验当前扫码进入的视频号昵称与稳定标识（`wechat_channels_finder:<id>`），防止同一微信号绑定多个视频号时切错主体。<br>2. 指标采集重点入库：`reads`（播放量）、`completion_rate_bp`（完播率）、`avg_view_duration_sec`、`likes`（赞）、`shares`（转发，核心权重）、`comments`、`favorites`，并在 `metric_meta` 精细记录 **`friend_recommends`（红心推荐数）、`share_rate_bp`（转发率）、`social_traffic_ratio_bp`（社交推荐流量占比）**。<br>3. 发布执行器强制 `saveDraftAfterReadback = true`（**仅存草稿箱，绝不代点发表**）。 | 精准捕捉视频号最核心的“转发率/红心推荐”算法指标，同时严守风控安全 |

---

### 4.2 Bilibili / B站（`bilibili`）：强化「高信息密度中长视频 + 弹幕/三连社区文化 + 搜索 SEO + 多形态混发」

#### 1) 平台本质差异与算法杠杆
- **核心分发机制**：**深度内容质量（平均播放时长 + 完播）× 强社区认可（硬币/投币 + 收藏 + 弹幕密度）× 分区与搜索长尾（标签 + 标题前部关键词 + 合集追更）**。
- **用户心智红线**：B站观众极度敏感“营销号腔/标题党/注水口播/硬广”，但对**结构扎实、信息密度高、有实测证据、带真诚互动槽点**的 8–30 分钟中长视频极其慷慨，愿意给稀缺的**硬币（每人每日产出极有限）**、收藏反复回看和满屏弹幕共创。

#### 2) 针对 B站差异点的 5 项专项强化

| 强化模块 | 具体设计（落地到功能/字段/规则） | 解决的核心痛点 |
| --- | --- | --- |
| **① 多形态同号混发矩阵（正片 + 切片 + 动态 + 专栏）** | 1. `bilibili` 账号开启 `AllowsPerWorkFormat = true`，支持同号创建：`long_video`（16:9 深度正片）、`short_video`（竖屏/快讯切片）、`dynamic_post`（图文动态，≤1000 字 + 最多 9 图，用于发预告、投票、花絮、评论区互动养粉）、`column_article`（专栏长文，≤40 字标题 + 富文本正文 + ≤10 标签）。<br>2. 支持一键从正片 `long_video` 派生出一条预热 `dynamic_post`（附投票问题）和一篇深度文字版 `column_article`。 | B站头部 UP 主都是“视频+动态+专栏”立体经营，单做视频无法养活粉丝黏性 |
| **② “弹幕埋点 + 三连自然位 + 分段看点”脚本强化** | 1. 在 `work_video_beat` 编辑器中为 B站解锁专属标记：**`[弹幕互动位]`**（例如反常识对比、悬念猜测、高频梗槽点，AI 建议弹幕引导句，但不尬吹）、**`[三连唤醒位]`**（强制建议放在“核心干货/独家实测刚交付完”的高峰节拍，而非视频开头 10 秒！）、**`[空降/章节坐标]`**（自动汇总成 B站分段看点/简介空降列表）。<br>2. 新增内置技能 `builtin:bilibili_deep_script`：显式抑制营销号浮夸腔、强调论据透明度、对比实测框架与高信息密度节奏。 | 把 B站独有的弹幕与三连社区机制前置到脚本阶段结构化设计 |
| **③ B站投稿元数据与 SEO 强校验引擎** | 1. **80 字双段式标题诊断**：AI 标题工坊遵循“前半段精准命中 B站搜索词（如产品名/问题词）+ 后半段结果反差/价值承诺”，检查总长 1–80 字。<br>2. **分区（TID）与前 3 核心标签引擎**：`platform_fields` 纳入 `tid`（一级/二级分区）、`copyright`（1=自制 / 2=转载，转载强制填写来源 URL 防止侵权）、`dynamic_text`（投稿同步推送的粉丝动态文案）、`collection_id`（合集/分P归属）、`ai_generated_flag`（AI 内容声明提醒）；标签强校验 **1–10 个必填**，并高亮前 3 个核心索引标签。<br>3. **分区差异化简介长度校验**：常规分区预警 250 字上限，动漫/游戏等支持长简介分区放宽至 2000 字。 | 吃透 B站极强的站内搜索长尾流量，避免漏填分区/标签或选错自制/转载踩雷 |
| **④ “B指数 / 硬币比 / 弹幕密度”专属复盘与对标** | 1. 指标体系除通用播放/完播/平均观看时长/点赞/收藏/评论/分享外，在 `metric_meta` 专项追踪：**`coins`（投币数）、`danmaku`（弹幕数）、`coin_play_ratio_bp`（投币/播放比，检验干货硬核度）、`fav_play_ratio_bp`（收藏/播放比，检验工具教程价值）、`triple_rate_bp`（综合三连效率）**。<br>2. 复盘 AI 明确区分“高播放低投币（标题封面好但内容水）”与“低播放高投币收藏（内容极硬核但标题封面/前30秒太差，值得改封面/切切片二次引流）”。<br>3. `benchmark_target` 支持添加对标 UP 主，拆解其爆款标题公式、分区选择、封面构图与节奏。 | 用 B站真正决定推荐权重的“投币/收藏/弹幕”效率诊断内容，而不是只看泛播放量 |
| **⑤ 稳健合规的 `member.bilibili.com` 桌面适配器** | 1. 新增 `bilibili.default.json` 规则包，走 Electron 独立 profile 登录 `https://member.bilibili.com` + `https://space.bilibili.com`。<br>2. 发布流程：校验本地视频与 16:9 封面 → 注入上传 → 填写标题/自制转载/分区/标签/简介/粉丝动态/AI 声明提示 → 七项回读+截图 → **点击“存草稿”即止步（`saveDraftAfterReadback = true`）**，由 UP 主本人在创作中心复查转码画质、互动组件、定时设置后手动点“立即投稿”。<br>3. **绝不实现私域 WBI 逆向抓包/强刷接口**；若触发极验验证码，`challenge-detect.ts` 自动弹窗交由用户人工完成验证。 | 彻底规避 `-352` 风控、异地 Cookie 失效与账号创作权限受限风险 |

---

### 4.3 YouTube（`youtube`）：强化「官方 API 一等公民 + SEO/章节/多语言本地化 + CTR×留存双引擎 + A/B 封面包」

#### 1) 平台本质差异与算法杠杆
- **核心分发机制**：全球最成熟的视频推荐与第二大搜索引擎，核心公式极其透明——**包装点击率（Impressions CTR）× 观众留存（AVD 平均观看时长 / AVP 平均观看百分比）× 观众满意度（点赞/回访/订阅转化）**。
- **独特工程红利**：YouTube 是本方案中**唯一同时具备成熟官方上传 API（Data API v3）与官方精细数据回流 API（YouTube Analytics API）的平台**，稳定性、抗改版能力与自动化优雅度远超浏览器 RPA。
- **独特增长红利**：全球跨语种受众市场 + 3 分钟内 Shorts（2024.10+）与长视频协同 + 原生 **Test & Compare（A/B/C 三封面缩略图测试）** + 全球广告 RPM/联盟变现。

#### 2) 针对 YouTube 差异点的 6 项专项强化

| 强化模块 | 具体设计（落地到功能/字段/规则） | 解决的核心痛点 |
| --- | --- | --- |
| **① 官方 OAuth 2.0 + `Private` 云端草稿直传架构** | 1. 新增独立 Go 适配包 `server/internal/youtube/` 与通用加密表 `platform_oauth_credential`（AES-GCM 加密存 `refresh_token`，按工作区+账号隔离，支持自动续期与一键撤销，严守无明文日志）。<br>2. **代码层硬锁草稿态**：调用 `videos.insert` 时，**强制硬编码 `status.privacyStatus = "private"`**（任何路径不得通过 API 直接设 `public`，严守 `D-001` 与 `HC-05/07` 红线，同时规避 Data API v3 缺少 AI 合成内容声明写字段的合规风险！）。<br>3. **大视频桌面端流式断点直传**：服务端初始化 Resumable Upload 会话并下发短期 `upload_session_url`，由桌面端直接流式分片上传本地成片，零消耗香港服务器流量；上传完成后服务端自动调用 `thumbnails.set`（Shorts 自动带 `shortsAspectRatio`）、`captions.insert`（多语言字幕）与 `playlistItems.insert`。<br>4. 配额保护：服务端追踪 `videos.insert` 独立上传配额桶（默认 100/日）与常规读取配额（10,000 units/日），超阈值前主动预警。 | 把 YouTube 的官方 API 红利发挥到极致，同时 100% 满足人工审核 AI 声明/版权/变现后再公开发布的铁律 |
| **② Long-form 与 Shorts（≤180s）双轨深度特化** | 1. **Long-form（16:9）**：强制校验 Title（≤100 字符，提示前 60 字符为移动端防截断黄金区）、Description（≤5000 字符，自动检验是否包含 **`00:00` 开头的 ≥3 个合法 Chapters 时间戳**）、Tags（总字符 ≤500）、Category ID、Made for Kids（`selfDeclaredMadeForKids` 必填）、默认语言、Pinned Comment 置顶互动话术与 End Screen 引流规划。<br>2. **Shorts（9:16 或 1:1，严格校验 ≤180s）**：强校验时长与竖/方画幅；专项检查前 2 秒 Hook、**Related Video（关联正片引流策略）**，并在复盘时重点关注 **Viewed vs Swiped Away（观看 vs 划走比）**。 | 避免把长视频套路硬套 Shorts，或因漏写 `00:00` 导致 Chapters 章节失效 |
| **③ 全球化多语言本地化中心（Multi-Language Hub）** | 1. 针对中文创作者做海外/双语频道：AI 将中文母稿按**目标语种文化习惯重写（英语/日语/西班牙语等）**，绝不做生硬机翻。<br>2. 一键基于主音轨 SRT 生成多语种 `.srt`/`.vtt` 字幕轨，通过 `captions.insert` 自动上传；同时生成多语言标题与描述，通过 `videos.update(part="localizations")` 写入频道多语种元数据。 | 用极低边际成本将单条中文好内容的受众池扩展到全球高 RPM 英语/多语种市场 |
| **④ Test & Compare A/B/C 缩略图与标题联动测试包** | 1. YouTube 原生最强增长工具是 Studio 的 **Test & Compare**（同时测 3 张封面比拼观看时长份额）。<br>2. 封面工坊针对 YouTube 自动产出 **3 组差异化角度的 1280×720 封面候选（情绪反差版 / 结果对比版 / 极简悬念版，强制 ≤2MB）+ 移动端 168px 缩略尺寸可读性自检**（字体太小自动标黄预警），并在导出的发布清单中提示创作者在 YouTube Studio 上传为 Test & Compare 实验组，实验结束后可把胜出结论回记到 `cx_review_experiments`！ | 把 OPS 已有的 `cx_review_experiments`（实验记录表）与 YouTube 原生 A/B 封面测试完美对接 |
| **⑤ Analytics API 自动回流 + CTR 诚实双轨补齐** | 1. 后端定时/手动拉取 **YouTube Analytics API**：精准入库 `views`（→`reads`, `read_unit='times'`）、`estimatedMinutesWatched`（→`watch_time_sec`）、`averageViewDuration`（→`avg_view_duration_sec`）、`averageViewPercentage`（→`completion_rate_bp`）、`likes`、`comments`、`shares`、`subscribersGained`（→`follows_gained`），以及 `metric_meta` 中的 `subscribers_lost`、`net_subscribers`、`traffic_sources`（Browse/Search/Suggested/Shorts Feed 占比）。<br>2. **诚实处理 API 边界（绝不造假）**：由于 YouTube Analytics API 不直接返回 **Impressions 与 CTR**，界面明确提示“展示量与 CTR 请在 Studio 导出 CSV 一键导入，或通过桌面受控只读观测/截图识别补齐”，并与 Analytics API 指标按同快照安全融合。 | 避免盲目承诺“API 全自动拉 CTR”导致交付翻车，同时给创作者完整可算的 CTR × AVP 二维诊断矩阵 |
| **⑥ 版权/AI 声明与海外网络拓扑规范** | 1. 发布清单强制包含 3 项人工复核项：① Altered or synthetic content（AI 合成内容勾选）；② YouTube Checks（版权音乐/变现黄标检查）；③ 字幕时间轴抽检。<br>2. 网络规范：服务端位于香港轻量云可直接访问 `googleapis.com`；桌面端直传大文件与打开 Studio 自动继承系统代理（沿用 `desktop/src/proxy.ts`），清晰提示网络连通诊断。 | 保障海外 API 与大视频直传的真实可用性与频道长期变现安全 |

---

### 4.4 Reddit（`reddit`）：强化「海外一手情报雷达 + 痛点/争议矿井 + 跨语言信息差选题 + 合规防洗稿工作流」

#### 1) 定位本质：为什么 Reddit 是多平台运营的“不对称情报优势”
用户提出“用 Reddit 获取数据或热点用于部分运营”，在实操中有极高的商业与内容价值：
- **时间信息差（Time Arbitrage）**：AI 新模型实测（`r/LocalLLaMA`, `r/OpenAI`, `r/ClaudeAI`）、开源神工具（`r/selfhosted`, `r/SideProject`）、出海与独立开发真实踩坑（`r/SaaS`, `r/Entrepreneur`）、科技数码硬核拆解（`r/gadgets`, `r/hardware`）、消费避坑与生活方式（`r/BuyItForLife`, `r/Productivity`）在 Reddit 往往比中文媒体/小红书/B站**领先 3 天至数周**。
- **真实民意与痛点密度（High Signal-to-Noise）**：与精修滤镜平台不同，Reddit 匿名长讨论区充斥着**毫不掩饰的真实吐槽、高频求助、硬核一线工程师实测与正反方深度辩论**——这恰恰是公众号深度文、B站硬核测评、视频号犀利观点口播、小红书避坑清单、YouTube 教程最稀缺的“真实问题原料”。

#### 2) 直面 2025–2026 Reddit 政策收紧：三层合规容灾采集架构

绝不把方案建立在“已经被 Reddit 封死（403）的未认证 `.json` 接口”上！采用**三层分层降级采集**：

| 层级 | 通道类型 | 适用前提 | 可得数据深度 | OPS 代码落点与合规守卫 |
| --- | --- | --- | --- | --- |
| **Tier 1（满血官方通道）** | **Reddit OAuth Data API**（`oauth.reddit.com`） | 工作区管理员/个人已按 Responsible Builder Policy 获批合规 OAuth Client ID/Secret（加密存 `platform_oauth_credential`） | **完整**：标题、正文线索、Flair、作者匿名化哈希、`score`、`upvote_ratio`、`num_comments`、`created_utc`、Top N 高赞评论结构 | 独立包 `server/internal/reddit/`（**不放进 `internal/crawl`**，零冲突 `TestHC23`）；自定义规范 `User-Agent`；动态读取 `X-Ratelimit-Remaining` / `X-Ratelimit-Reset` / `Retry-After`；硬限 ≤60 QPM；受全局 `crawl_mode` 开关管控 |
| **Tier 2A（零审批轻量热榜）** | **Subreddit 公开 Atom RSS**（`reddit.com/r/<sub>/{hot,rising,top}.rss`） | 无需 OAuth 审批，零门槛开箱即用 | **基础**：标题、链接、发布时间、Atom `<content>` 摘要（缺精确分数与深层评论树） | 接入 `server/internal/crawl/sources.go` 走统一 `crawl.Client`；**必须先修复 `ParseRSS` 读取 Atom `<content>` 字段**；单 Subreddit 轮询间隔硬限 ≥15 分钟（防触 1 req/min 限流） |
| **Tier 2B（桌面人工伴随摘取）** | **桌面端内置浏览 / 扩展一键摘取**（复用 OPS 已有 `in-browse` + `SourcePanel`） | 用户本机自己在浏览器登录正常浏览 Reddit 高价值长帖时 | **极高**：完整主帖要点 + 用户可见的高赞正反方评论，且完全由用户主动触发、无自动爬虫特征 | 复用 OPS 既有 `in-browse.ts` 与 `agent_browser_evidence` 架构：用户在 Reddit 页面点击「摘取情报到 OPS」→ 抽取出结构化摘要与出处链接入 `intelligence_signal`（**只摘不爬、零封号风险**） |
| **Tier 3（搜索补齐 & 粘贴导入）** | **Tavily / SearXNG 站点检索**（`site:reddit.com/r/...`）+ **手工粘贴帖子 URL/文本提炼** | 无需 Reddit 凭据，复用 OPS 已有 RC-12 联网搜索闭环 | 按关键词按需检索高热讨论帖与跨时间段经典痛点帖 | 复用 `hot_search.go`（已有 Tavily/SearXNG 引擎）+ `smart_materials.go` 提炼管线 |

#### 3) 针对 Reddit 情报价值的 5 项专项强化

1. **按赛道预置 Subreddit 情报雷达组（Radar Packs）**：
   - 支持工作区/账号绑定多个 Subreddit 监听组合，并为每个 Subreddit 配置监听策略：`rising`（早期爆发预警，抢首发窗口）、`top?t=day|week`（经社区投票验证的高共识选题）、`controversial`（高争议正反辩论题）、Flair 白/黑名单与最低分数/评论数过滤阈值。
   - 预置 5 套只读模板包（仿照 `crawl/presets.go` 零落库、用户勾选启用）：`AI与大模型前沿`、`独立开发与SaaS出海`、`科技数码与工具效率`、`内容创作与YouTube增长`、`消费决策与生活避坑`。
2. **跨语言信号归一化与“爆发度 × 争议度 × 信息差”三维打分**：
   - 彻底解决 `hot.go:160` 英文标题匹配中文账号 0 分以及 `riskForTitle` 缺失英文过滤的缺陷！
   - 对每条入库的 `intelligence_signal` 执行轻量结构化加工（走 economy 经济档模型，带每日预算上限与缓存去重）：
     - 输出 **`title_zh`**（精准中文意译标题）、**`summary_zh`**（200 字内核心讨论与痛点概括）、**`signal_type`**（`trend_breakout` 趋势爆发 / `pain_point` 真实痛点 / `debate` 争议辩论 / `tool_showcase` 工具实测 / `case_study` 案例复盘）、**`keywords_bilingual`**（中英双语关键词，同时支持与中文账号策略和英文 YouTube 账号策略匹配！）、**`risk_flags`**（新增英文灾难/暴力/政治/NSFW/仇恨词表与 `over_18` 标记强拦截）。
   - 计算确定性指标分（Tier 1 OAuth 完整计算；Tier 2 RSS 诚实标注 `partial`，绝不编造分数！）：
     - **爆发斜率 `velocity_score`**：`score / max(age_hours, 0.5)^1.2`
     - **讨论争议指数 `debate_ratio`**：`num_comments / max(score, 1)` + `upvote_ratio` 区间判定（0.55–0.78 且评论数高 = 极佳观点交锋选题）
     - **跨语境信息差 `cross_border_gap`**：自动与最近 72h 国内 `hot_item`（百度/头条/36氪/少数派）做双语关键词相似度比对——海外高热且国内尚未覆盖时标 **`high`（抢先窗口红利）**！
3. **“Reddit 情报 → 目标平台选题”四类结构化加工路径**：
   - 当用户选中一条 Reddit 情报点击**「逐条转为选题（单条人工确认，守 `HC-01`）」**并选择目标账号时，AI 按目标平台自动给出差异化改编角度建议（而非翻译标题）：
     - **→ 公众号长文**：提炼为“海外一线实测全景观察 + 深度底层逻辑拆解 + 对国内读者/行业的具体启示”；
     - **→ 小红书图文**：提炼为“海外高赞真实避坑/效率清单 + 痛点场景直击”；
     - **→ 微信视频号**：提炼为“60 秒高转发观点口播 + 国内外反差切入”；
     - **→ B站中长视频**：提炼为“深度测评/专题辩论（整理 Reddit 正反两派真实论据，供 UP 主自主实测验证并输出个人立场）”；
     - **→ YouTube 英文/双语频道**：直接基于英文社区原生态痛点生成高搜索意图教程/深度评述视频脚本！
4. **评论区“民意矿井”结构化提炼**：
   - 对用户选中深入分析的单个高价值帖（Tier 1 或 Tier 2B 摘取），调用专用结构化任务 `reddit_thread_synthesize`：不输出原评论列表，而是提炼为 **① 核心共识（Top 3）② 主要反对/质疑声（Top 3）③ 真实使用痛点/高频提问（Top 5）④ 可核实的数据/工具/链接线索**——用户可将其中的高价值线索**逐条确认入库**到 `smart_materials`（标记 `source_kind='reddit_signal'` + 原帖 URL 溯源）。
5. **铁血反洗稿与版权合规闸门（严守 `HC-24` + 商业伦理）**：
   - **原文隔离**：`intelligence_signal` 绝不持久化或向写作 `contextpack.go` 注入完整英文原帖 `selftext` 或评论正文，只保留结构化信号字段与受限长度摘录。
   - **强制个人观点前置**：由 Reddit 情报转化的选题在生成大纲前，严格触发 `HC-02`（必须由创作者亲自填写自己的立场/补充实测/本土观察 Viewpoint）。
   - **出处与授权提示**：在发布前检查（`Check`）阶段自动检出引用了 `reddit_signal` 的作品，新增强制核对项：“确认未照搬原帖图片/代码/逐句翻译，未将他人经历冒充亲身体验，并已按需标明讨论源自 Reddit 某社区”。

---

### 4.5 全平台“同与不同”全景对照总矩阵

| 维度 | 微信公众号 (已有) | 小红书 (已有) | 今日头条 (已有) | **微信视频号 (新增)** | **Bilibili (新增)** | **YouTube (新增)** | **Reddit (新增情报源)** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **系统角色** | 运营平台 | 运营平台 | 运营平台 | **运营平台** | **运营平台** | **运营平台** | **上游情报引擎（只读）** |
| **核心内容形态** | 长图文/漫画等 | 图文笔记/卡片 | 长文/微头条 | **短视频/长视频/图文** | **长视频/短视频/动态/专栏** | **长视频/Shorts/社区帖** | 信号/痛点/论点/趋势簇 |
| **同号多形态** | 否 | 否 | 是 | **是** | **是** | **是** | N/A |
| **发布主通道** | 官方 API (`DraftAdd`) | 桌面 RulePack (仅草稿) | 桌面 RulePack (显式单次) | **桌面 RulePack (仅草稿)** | **桌面 RulePack (仅草稿)** | **官方 Data API v3 (`private` 草稿)** | 无（只读不发） |
| **降级兜底** | 手动复制/预览 | 发布包 ZIP | 发布包 ZIP | **视频+文案发布包** | **视频+文案发布包** | **视频+SRT+A/B封面包** | RSS / 桌面摘取 / Tavily / 粘贴 |
| **数据回流主通道** | Datacube + 桌面 | 桌面受控采集 | 手工/截图 | **桌面受控采集** | **桌面受控采集** | **官方 Analytics API + Studio CTR 补齐** | OAuth / RSS / 桌面摘取 |
| **封面规格特色** | 2.35:1 + 1:1 | 3:4 竖图 | 3:4 或 4:3 | **3:4 竖 + 16:9 横双封面** | **16:9 高密度大字封面** | **16:9 A/B/C 三图测试包 + 9:16 Shorts** | 无 |
| **核心算法杠杆** | 完读/转发/在看 | 点击/收藏/评论 | 展现 CTR/完读 | **前3s完播 + 转发/红心 + 公众号联动** | **长时长留存 + 硬币/收藏/弹幕 + SEO** | **CTR × AVP 留存 + Chapters + 多语言** | 爆发斜率 × 争议比 × 信息差 |
| **平台独家王牌** | 私域沉淀/固定IP | 种草搜索 | 推荐流 | **挂载公众号文章扩展链接** | **弹幕埋点/三连节点/分P合集** | **官方 API + 多语言字幕 + Test & Compare** | **海外领先 3天~数周 一手信息差** |

---

## 5. 数据模型增量与迁移设计（草案预估从 `00142` 起步；迁移号以主窗口发号为准，≥00145，见顶部 D-240 注记）

> 遵守 `docs/43 §0.4` 铁律：严禁删改 `00001`–`00141` 已有迁移；所有扩展表迁移均须配套**数据保护型 `Down` 守卫**（仿 `00046`/`00047`，库内存在新平台数据时 `RAISE EXCEPTION` 拒绝破坏性回滚）。遵循 KISS 原则，全量扩展仅新增 **6 张高内聚表**。

### 5.1 既有表约束与最小列增量

| 迁移编号（拟定） | 目标表 | 精确变更内容 | 回滚与兼容要点 |
| --- | --- | --- | --- |
| `00142_multiplatform_registry_constraints.sql` | `platform_account`、`platform_connection`、`platform_sync_operation`、`platform_account_snapshot`、`platform_work_mirror`、`platform_metric_observation`、`platform_adapter_breaker`、`publish_manifest`、`publish_task`、`publish_channel_state`、`publish_health_check`、`benchmark_target` | 1. 统一扩充 `platform` CHECK 支持 `'wechat_mp','xhs','toutiao','wechat_channels','bilibili','youtube'`。<br>2. 扩充 `platform_account.content_format` 与组合约束支持 `short_video`、`long_video`、`dynamic_post`、`column_article`、`community_post`。<br>3. 扩充 `external_account_key` 正则新增 `wechat_channels_finder\|bilibili_mid\|youtube_channel`。<br>4. 扩充 `platform_work_mirror.remote_content_type` 新增 `channels_video\|channels_image\|bilibili_video\|bilibili_dynamic\|bilibili_column\|youtube_video\|youtube_short\|youtube_post`。<br>5. 扩充 `metric_snapshot.source` 与 `metric_source_rank()` 新增 `'youtube_api','channels_browser','bilibili_browser','youtube_studio'`（官方 `youtube_api` 优先级与 `wechat_api` 同级）。 | `Down` 迁移检测任一表存在新平台数据即抛错中止，保留老平台数据 100% 完整 |
| `00143_video_metrics_extension.sql` | `metric_snapshot`、`work_metric_d7` 视图、`metric_snapshot_bump_revision()` | 1. `metric_snapshot` 新增 3 个通用视频可空列：`avg_view_duration_sec integer CHECK (>=0)`、`completion_rate_bp integer CHECK (0..10000)`、`watch_time_sec bigint CHECK (>=0)`。<br>2. 同步重建 `work_metric_d7` 暴露三列并更新 `metric_snapshot_bump_revision()`（保证新增列变更推进 `revision`）。<br>3. 平台特有指标（B站 `coins`/`danmaku`、视频号 `friend_recommends`、YouTube `subscribers_lost`/`traffic_sources`）按注册表 schema 严格校验后存既有 `metric_meta JSONB`，不膨胀表列。 | 沿用 `00047` 模式，存在非空视频指标值时拒绝 `Down` |
| `00144_work_build_video_targets.sql` | `work_build`、`work_build_artifact` | 扩充 `targets` 允许 `'video_publish_pack','subtitle_srt','chapters_txt'`；`kind` 允许 `'srt','vtt','txt'`。 | 兼容历史构建记录 |

### 5.2 精简高内聚新增表（共 6 张）

| 迁移编号（拟定） | 新表名 | 核心字段与索引设计 | 职责与隔离设计 |
| --- | --- | --- | --- |
| `00145_platform_oauth_credential.sql` | **`platform_oauth_credential`** | `id`, `workspace_id`, `account_id NULL`（YouTube 绑账号；Reddit 情报凭证可为工作区级 NULL）, `provider` (`youtube`\|`reddit`), `external_subject`, `scopes text[]`, `client_id`, `client_secret_enc bytea`, `access_token_enc bytea`, `refresh_token_enc bytea`, `token_expires_at`, `status` (`active`\|`expired`\|`revoked`\|`error`), `quota_state jsonb`, `last_check_at`, `last_error`, `created_by`, `updated_at` | 全字段敏感凭证走既有 `secure.Box` AES-GCM 加密，API 返回一律脱敏掩码；不污染 `wechat_credential` |
| `00146_work_media_and_beats.sql` | **`work_media_asset`** | `id`, `workspace_id`, `work_id`, `role` (`primary_video`\|`cover_landscape`\|`cover_portrait`\|`cover_ab_variant`\|`subtitle_track`\|`audio_temp`), `language_code`（如 `zh-CN`/`en`）, `storage_mode` (`desktop_local`\|`cloud_asset`\|`inline_text`), `cloud_asset_id NULL`, `origin_device_id NULL`, `local_path_hash`, `file_name`, `mime`, `container`, `video_codec`, `audio_codec`, `file_bytes bigint`, `sha256`, `duration_ms`, `width`, `height`, `fps numeric(6,2)`, `bitrate_kbps`, `keyframe_asset_ids uuid[]`, `subtitle_content text NULL`（仅限轻量 SRT/VTT ≤512KB）, `spec_check jsonb`, `revision`, `created_at`, `updated_at` | 承载“元数据上云 + 大视频本机校验”混合媒体资产，独立于 20MB 图片 `asset` 表 |
| `00146_work_media_and_beats.sql` | **`work_video_beat`** | `id`, `work_id`, `position`, `beat_type` (`hook`\|`context`\|`core_point`\|`demo`\|`climax`\|`cta`), `chapter_title`, `start_sec NULL`, `target_duration_sec`, `spoken_script`, `visual_cue`, `on_screen_text`, `interaction_cue`, `origin` (`human`\|`ai`), `revision`, `created_at`, `updated_at` | 承载三大视频平台通用的时间码分镜脚本、口播台词、花字、弹幕/互动埋点与自动章节时间码 |
| `00147_account_ecosystem_and_bindings.sql` | **`account_ecosystem_link`** | `id`, `workspace_id`, `primary_account_id`, `linked_account_id`, `relation_type` (`wechat_mp_channels`\|`channel_matrix`), `status`, `created_by`, `created_at`；唯一约束 `(workspace_id, primary_account_id, linked_account_id)` | 支撑公众号 ↔ 视频号双向生态绑定与跨端扩展链接挂载、联动归因 |
| `00147_account_ecosystem_and_bindings.sql` | **`work_external_binding`** | `id`, `workspace_id`, `account_id`, `work_id`, `platform`, `external_id`（如 B站 `BV...`、YouTube 11位 `videoId`、视频号 `exportId`）, `canonical_url`, `binding_source` (`manual`\|`api_upload`\|`desktop_readback`), `bound_by`, `bound_at`；部分唯一索引 `(account_id, platform, external_id)` | 泛化精确绑定表，替代在 `work` 表持续增加 `bilibili_bvid`/`youtube_video_id` 稀疏列；兼容既有 `wechat_msgid`/`xhs_note_id` 读写 |
| `00148_reddit_intelligence_engine.sql` | **`intelligence_source`** & **`intelligence_signal`** | `intelligence_source`：`id`, `workspace_id`, `provider` (`reddit`), `tier` (`oauth`\|`rss`\|`search`), `subreddit`, `sort_mode` (`rising`\|`hot`\|`top_day`\|`top_week`\|`controversial`), `flair_filters jsonb`, `min_score`, `min_comments`, `interval_min`（硬约束 ≥15）, `enabled`, `paused_until`, `fail_count`, `last_ok_at`, `last_error`。<br>`intelligence_signal`：`id`, `workspace_id`, `source_id NULL`, `provider` (`reddit`), `external_id`（如 `t3_xxxx`，工作区唯一去重）, `subreddit`, `canonical_url`, `title_orig`, `title_zh`, `summary_zh`, `signal_type`, `keywords_bilingual text[]`, `metrics_json jsonb`（`score/upvote_ratio/num_comments/age_hours/precision`）, `velocity_score numeric`, `debate_ratio numeric`, `cross_border_gap` (`high`\|`medium`\|`low`\|`unknown`), `risk_flags text[]`, `synthesis_json jsonb`（共识/反对/痛点/线索，**无原帖全文**）, `ingest_tier`, `status` (`new`\|`adopted_topic`\|`saved_material`\|`dismissed`), `adopted_topic_id NULL`, `first_seen_at`, `last_seen_at` | 完整承载 Reddit 情报雷达配置、双语归一化、爆发/争议/信息差三维评分、单条采纳状态与 `HC-24` 反洗稿约束 |

---

## 6. 接口契约增量与 `HC-01`～`HC-31` 红线避雷清单

### 6.1 核心新增与复用 HTTP 接口（严格避开禁区词）

> **HC 命名铁律检查**：全部新路由均已逐条核对：① 零路径包含 `draft`（保 `TestHC03`）；② 零路径包含 `batch/bulk/all/schedule/cron/publish-all/submit-all`（保 `TestHC01/04/05/22`）；③ 零路径包含 `freepublish`/`mass/send`（保 `TestHC06`）；④ 所有写操作均带 `workspace_id` 隔离与角色守卫（保 `TestHC11-15`）。

| 领域 | 方法与路径（`/api/v1` 下） | 权限 | 复用 / 新增 | 说明与人工闸门 |
| --- | --- | --- | --- | --- |
| **平台注册表** | `GET /platforms/registry` | Viewer+ | 新增 | 返回完整声明式 `PlatformDescriptor[]` 供前端/桌面动态驱动 |
| **混合媒体** | `POST /works/{id}/media-assets`、`GET /works/{id}/media-assets`、`DELETE /works/{id}/media-assets/{mid}` | Editor+ | 新增 | 登记本机视频元数据/字幕/双封面；服务端执行平台技术规范预检 |
| **视频分镜** | `GET /works/{id}/beats`、`PUT /works/{id}/beats`、`POST /works/{id}/beats/generate`、`POST /works/{id}/beats/from-subtitle` | Editor+ | 新增 | 生成分镜严格执行 `HC-02`（需用户先填核心观点）；支持由 SRT 字幕反推章节与节拍 |
| **生态绑定** | `GET /workspaces/ecosystem-links`、`POST /workspaces/ecosystem-links`、`DELETE /workspaces/ecosystem-links/{id}` | Owner | 新增 | 显式绑定 `wechat_mp` ↔ `wechat_channels` 等账号生态关系 |
| **通用外部绑定** | `PUT /works/{id}/external-binding` | Editor+ | 新增 | 登记单作品对应平台精确外部 ID（BV号 / YouTube ID / 视频号 ID） |
| **OAuth 凭证** | `POST /oauth/{provider}/authorize-url`、`POST /oauth/{provider}/callback`、`GET /oauth/{provider}/status`、`DELETE /oauth/{provider}/credentials/{id}` | Owner | 新增 | 承接 YouTube / Reddit 官方 OAuth 2.0 授权、状态探测与撤销 |
| **YouTube 私密上传** | `POST /works/{id}/youtube/private-upload/init`、`POST /works/{id}/youtube/private-upload/complete` | Editor+ | 新增 | 初始化 Resumable Upload 会话（**代码硬锁 `privacyStatus="private"`**）；桌面直传完成后由服务端挂封面/字幕/多语言元数据并写 `publish_task` 回执（**路由不含 `draft`！**） |
| **YouTube 数据同步** | `POST /accounts/{id}/youtube/analytics-sync` | Editor+ | 新增 | 手动触发拉取单账号 YouTube Analytics API 精确表现数据，并保留 CTR 缺失提示 |
| **统一发布引擎** | 复用既有 `POST /works/{id}/publish-manifests`、`POST /works/{id}/publish-tasks`、`GET /publish/capabilities`、`POST /works/{id}/published` | Editor+ | **复用扩展** | 视频号/B站/YouTube 全部纳入既有四态台账与能力矩阵；`submit-now` 服务端显式拒绝 `wechat_channels` / `bilibili` / `youtube`（均返回 `409 direct_submit_not_supported`）。**D-250.8（O8）延后平台写入开放**：视频号 / B站在真实账号与开放决策到位前保持 `planned`，只展示不可写入；一次只开一个平台并保留回滚；不出现批量写入按钮 / 接口 |
| **Reddit 情报雷达** | `GET /intelligence/presets`、`GET /intelligence/sources`、`POST /intelligence/sources`、`PATCH /intelligence/sources/{id}`、`POST /intelligence/sources/{id}/refresh` | Owner（**D-250.7 / O7 维持 requireOwner**：create / patch / refresh 仅 Owner，Editor 403；W16 回归 `TestW16ACDIntelligenceSourceOwnerOnlyBoundary`。放开 Editor 须先做权限矩阵 / 审计评审并回改本表与测试） | 新增 | 管理 Subreddit 雷达配置与受控刷新（受 `crawl_mode` 和频率下限保护） |
| **Reddit 信号消费** | `GET /intelligence/signals`、`POST /intelligence/signals/capture-url`、`POST /intelligence/signals/desktop-capture`、`POST /intelligence/signals/{id}/synthesize`、`POST /intelligence/signals/{id}/adopt-topic`、`POST /intelligence/signals/{id}/save-material`、`POST /intelligence/signals/{id}/dismiss` | Editor+ | 新增 | **全部单对象操作**（`adopt-topic` / `save-material` 拒绝数组请求体，仿 `TestHC22`）；支持用户桌面浏览一键摘取单帖信号 |

### 6.2 后端关键红线避雷检查表（开发前必对）

1. **`TestHC03`**：新路由及已有文档同步中，绝不引入任何包含 `draft` 的新 API 路径。
2. **`TestHC23`**：Reddit OAuth 与 YouTube API 均建独立包 `server/internal/reddit`、`server/internal/youtube`，绝不在 `server/internal/crawl/sources.go` 中实例化 `http.Client` 或发送 `Authorization` 请求头；Reddit RSS 走 `crawl.Client` 保持无认证与 `crawl.UserAgent`。
3. **`TestHC24`**：`go.mod` 与 `server/internal/crawl/*.go` 严禁引入 `playwright`、`chromedp`、`proxy_pool`、`x-s`/`x-t` 等反爬依赖；`contextpack.go` 严禁读取 Reddit 原始长文或对标视频全文，仅注入经提炼的结构化摘要与用户确认观点，保留 16 字连续复述拦截。
4. **`TestHC28` & `TestAG04CatalogShape`**：所有新路由同步在 `server/internal/app/agent_catalog.go` 中登记（区分 `toolR` 只读工具与 `toolW` 需人工确认卡片写入工具），但遵循 `docs/43 OPT-A02` 精神——运行时按当前账号平台动态裁剪发给模型的工具子集，避免把 300+ 工具一次性塞爆上下文！
5. **硬删账号级联清理**：同步更新 `accounts.go` 的 `hardDeleteAccount`，覆盖 `platform_oauth_credential`、`account_ecosystem_link`、`work_external_binding`、`work_media_asset`、`work_video_beat` 等新增子表。

---

## 7. 桌面端（Electron）与前端（`renderer/` + `shared/`）改造清单

### 7.1 桌面端 `desktop/src/` 增量架构

1. **账号隔离与白名单扩展**：
   - `desktop/src/platform-profile.ts`：`PlatformId` 扩展 `'wechat_channels' | 'bilibili' | 'youtube'`，继续严格隔离每账号独立浏览器 profile 目录。
   - `desktop/src/platform-login-policy.ts`：新增精确登录与创作域白名单（拒绝任何通配 `*`）：
     - `wechat_channels`: `https://channels.weixin.qq.com`（及官方微信扫码域名白名单）
     - `bilibili`: `https://member.bilibili.com`, `https://passport.bilibili.com`, `https://space.bilibili.com`
     - `youtube`: 仅 Studio 观测/打开复核页放行 `https://studio.youtube.com`（OAuth 授权走系统默认浏览器 + 本机 loopback PKCE 回调，避免 Google 阻止嵌入式 WebView 登录！）
   - `browser_task_policy.go` 同步将上述精确域名纳入 F5 三道闸校验。
2. **通用 `PlatformRulePack` 与两套新发布适配器**：
   - 泛化 `desktop/src/platforms/rules/loader.ts`，新增 `channels.default.json` 与 `bilibili.default.json`；
   - 新增 `desktop/src/publish/channels.ts` 与 `desktop/src/publish/bilibili.ts`，注册到 `desktop/src/publish/registry.ts`；均硬设 `saveDraftAfterReadback = true` 且在 `adapter.ts` / `executor.ts` 与服务端三层阻断 `submit` 意图。
3. **本机视频服务模块（`desktop/src/media/local-video.ts`）**：
   - 负责：选择本地成片 → `ffprobe` / `<video>` 降级探测规格 → 流式 SHA-256 → 抽 3–5 张关键帧 JPEG → 登记到云端 `work_media_asset` 并写入本机加密路径索引；
   - 提供 **YouTube Resumable Direct Uploader**（流式分片 8MB/chunk + 断点续传 + 实时进度回执，走 `desktop/src/proxy.ts` 代理配置）。
4. **Reddit 桌面伴随摘取桥（复用 `in-browse.ts`）**：
   - 在 OPS 内置浏览视图打开 `https://www.reddit.com/r/...` 时，提供显式用户按钮「摘取本帖情报」，只读抽取当前页面已加载的标题、社区、可见分数与 Top 评论结构，经用户预览脱敏后单条提交至 `POST /api/v1/intelligence/signals/desktop-capture`。
5. **Ed25519 设备白名单更新**：
   - 在 `server/internal/app/desktop_proof.go` 的 `desktopOperations` 静态白名单中登记新增的本机视频上传完成回调与 Reddit 桌面单条摘取端点，保持严格路径与体积上限校验。

### 7.2 前端 `shared/` 与 `renderer/` 收敛改造策略

依据前文排查出的 24 处前端硬编码触点，遵循**“先注册表解耦，再界面特化”**原则：

1. **第一步（共性收敛）**：新建 `shared/platform-registry.ts`，统一迁移 `shared/types.ts`、`shared/skills.ts`、`shared/cover-build.ts`、`renderer/components/ui.tsx`、`renderer/components/account-forms.tsx`、`renderer/layout/WorkspaceAccountTree.tsx`、`renderer/components/create-work-panel.tsx`、`renderer/components/derive.tsx`、`renderer/components/publish-manifest.tsx`、`renderer/components/publish-task-board.tsx`、`renderer/components/backfill.tsx`、`renderer/pages/Review.tsx`、`renderer/pages/benchmark-tab.tsx` 消费注册表而非硬编码三元判断。
2. **第二步（视频工作台专页增量）**：
   - 编辑器（`renderer/pages/work/Editor.tsx`）：当 `work.content_format ∈ {'short_video','long_video'}` 时，渲染**时间码分镜与口播编辑器** + 右侧**本机视频资产与规格体检卡**（显示分辨率/时长/码率/双封面安全区/SRT 字幕/章节预览）。
   - 账号设置与连接（`renderer/pages/settings/Accounts.tsx`）：为 YouTube 增加「Google OAuth 连接与配额状态卡」；为微信系账号增加「公众号 ↔ 视频号生态关联卡」；为视频号/B站接入统一桌面连接与 `RulePack` 校准状态卡。
   - **Reddit 情报雷达页**（挂入既有 `Topics` / `热点雷达` 导航子页，不新建割裂顶级菜单，契合 `docs/43 OPT-U04` 导航瘦身原则）：左侧 Subreddit 雷达包筛选，中间按「爆发度 / 争议度 / 信息差」排序的双语信号卡片流，右侧单条详情抽屉（结构化共识/反对/痛点线索 + 一键「转为某账号选题」或「单条存入素材库」）。

---

## 8. 内置技能（Skills）与智能体（Agent）能力增量

严格遵守 `docs/23`（D-151）技能规范：**全部以纯指令文本注册进 `server/internal/skills/builtin.go`（UUIDv5 确定性标识），不夹带可执行脚本，不编造事实/数据/亲历体验**。

| 技能 Key | 适用平台 / 形态 | 适用任务 | 核心指令要点 |
| --- | --- | --- | --- |
| `builtin:wechat_channels_hook` | `wechat_channels` / `short_video`, `long_video` | `outline`, `hook_suggest`, `section_draft`, `title` | 强化前 3 秒生活化场景/身份认同切入；同步产出 6–16 字无雷区标点短标题与描述首行；强化社交转发价值（实用/共鸣/替人表达），严禁生成导流加微/外链话术 |
| `builtin:bilibili_deep_script` | `bilibili` / `long_video`, `short_video` | `outline`, `section_draft`, `title` | 强化高信息密度与实测论证框架，抑制营销号浮夸腔；在真实交付价值高点规划 `[弹幕互动位]`、`[三连唤醒位]` 与分段空降坐标；标题遵循“前半搜索词 + 后半结果钩子” |
| `builtin:youtube_seo_localization` | `youtube` / `long_video`, `short_video` | `outline`, `title`, `summary`, `rewrite_plan` | 遵循 CTR 悬念与正文兑现一致原则；标题前 60 字符放核心价值；描述强制产出 `00:00` 开头章节时间戳；跨语言改写按目标语言母语逻辑重构表达，消除直译腔，同步规划 3 组差异化缩略图角度 |
| `builtin:reddit_signal_synthesis` | 全平台（情报加工阶段） | `topic_suggest`, `organize_notes` | 只基于 Reddit 信号中的真实问题、正反观点和出处线索提炼本土化选题切入角；明确区分“社区讨论反映的痛点”与“尚未独立验证的事实”；严禁复述原帖句子或将他人经历写为作者亲历 |
| `builtin:video_repurpose_matrix` | 跨平台派生 | `rewrite_plan`, `section_rewrite` | 指导长文↔长视频↔短视频切片↔图文动态之间的结构重组：删去原平台专属口癖（如 B站“一键三连”不带入视频号/YouTube），按目标平台节奏重排钩子与信息颗粒度 |

**智能体（Agent）协同增量**：
- 扩展 `builtin:publish_flow` 七步流程模板覆盖 `wechat_channels`、`bilibili`、`youtube`（第 5 步严格保留 `gate: "confirm"`——视频号/B站停在草稿箱、YouTube 停在 `private` 态）。
- 在 `ops` 领域新增只读工具 `list_reddit_signals`、`get_reddit_signal_synthesis`；在 `topics`/`materials` 领域新增受控提案卡片（`adopt_reddit_signal_as_topic`、`save_reddit_signal_material`），必须由用户逐张点击确认执行（守 `D-117`）。

---

## 9. 分期实施路线图（Roadmap）与任务拆解

> **D-240 基线注记**：本节 Phase 0/1 行内的迁移编号为草案预估，以主窗口发号为准（≥00145）；D-232 已完成「注册表 + 3 既有平台 + 3 planned」Phase 0 基线，后续平台只做能力/规则包/媒体/指标扩展，不重复建注册表。Q-MP-01～08 拍板结果见 §12 表。

> **为什么按此顺序排期（风险与 ROI 最优解）**：
> 1. **先重构共性底座（Phase 0）**：否则每个新平台都会叠加 60+ 处耦合债；
> 2. **先上线 Reddit 情报引擎（Phase 1）**：零发布风控、零大视频上传复杂度，上线当天就能立即赋能现有公众号和小红书账号，最快出真实运营价值；
> 3. **再上线 YouTube（Phase 2）**：官方 API 确定性最高，能最稳妥地打通“本机大视频校验 + 混合媒体 + 分镜 + 视频漏斗复盘”全套新基础设施；
> 4. **再上线微信视频号（Phase 3）**：借力现有微信闭环，迅速释放“公众号 ↔ 视频号双向联动”的最高生态协同价值；
> 5. **最后收官 Bilibili（Phase 4）**：复用已完全成熟的 `RulePack` 桌面适配器与视频底座，攻克多形态社区与弹幕/三连复盘。

| 阶段 | 任务编号 | 核心交付物 | 依赖前置 | 预估工作量 | 阶段里程碑（真实闭环定义） |
| --- | --- | --- | --- | --- | --- |
| **Phase 0**<br>共性底座解耦与视频媒体基建 | `DEV-MP00A`～`MP00D` | 1. 声明式 `PlatformDescriptor`（Go + `shared/platform-registry.ts`），清退 60+ 处散落 `toutiao` 特判；<br>2. 迁移 `00142`～`00147`（含数据保护型 Down 与单测）；<br>3. `work_media_asset` + `work_video_beat` + 桌面本机视频探测（`ffprobe`/`<video>` 双轨）+ 双比例封面安全区；<br>4. 泛化 `PlatformRulePack` + `review_loop` 形态分桶归因。 | 现有 `docs/43` 核心收口稳定 | 8–10 人日 | 既有 3 平台全量测试与 `HC-01`～`HC-31` 100% 回归绿灯；本地可建视频形态作品、导入本机视频并生成时间码分镜与双封面 |
| **Phase 1**<br>Reddit 海外情报与跨语境选题引擎 | `DEV-MP01A`～`MP01D` | 1. 迁移 `00148` + `server/internal/reddit/`（OAuth 连接器 + 动态限速）；<br>2. 修复 `crawl/sources.go` Atom `<content>` 解析接入低频 Subreddit RSS + 预置 5 套赛道雷达包；<br>3. 跨语言双语归一化 + 英文高危词库 + 三维评分（爆发/争议/信息差）+ 桌面浏览一键摘取；<br>4. 情报页 UI + 四类改编模板 + `HC-24` 反洗稿检查。 | `DEV-MP00A`（可最小独立并行） | 6–8 人日 | **RC-MP-01**：真实获取 3 个以上 Subreddit 信号（RSS + 桌面摘取 + 可选 OAuth），完成中文意译、信息差标注、逐条采纳成公众号/小红书选题并产出成稿 |
| **Phase 2**<br>YouTube 官方 API 运营闭环 | `DEV-MP02A`～`MP02D` | 1. `server/internal/youtube/`（Google OAuth PKCE + Data API v3 + Analytics API）；<br>2. 桌面端 Resumable 大视频直传（硬锁 `private`）+ 封面/多语言 SRT 字幕/Chapters 校验 + Test & Compare 三封面包；<br>3. Analytics API 自动回流 + Studio CTR CSV/截图补齐；<br>4. Shorts ≤180s 专项校验与多语言改写技能。 | `DEV-MP00` 全量完成 | 8–10 人日 | **RC-MP-02**：真实 YouTube 频道完成 OAuth 授权 → 桌面直传 1 条视频为 `private` → 写入字幕与封面 → Studio 人工复核公开 → Analytics API 回流表现数据并产出复盘 |
| **Phase 3**<br>微信视频号运营闭环与公众号联动 | `DEV-MP03A`～`MP03D` | 1. `channels.default.json` 规则包 + `desktop/src/publish/channels.ts`（强制只存草稿）；<br>2. 短标题标点雷区拦截 + 3:4/16:9 双封面协同；<br>3. `account_ecosystem_link` 公众号↔视频号绑定、扩展链接挂载与双端联动归因视图；<br>4. 桌面受控采集（播放/完播/转发/红心推荐）与社交裂变技能。 | `DEV-MP00` 全量完成 | 7–9 人日 | **RC-MP-03**：真实视频号扫码登录 → 挂载已发布公众号文章扩展链接 → 桌面回填+五字段+双封面回读并落草稿箱 → 人工发表与回读指标 |
| **Phase 4**<br>Bilibili 多形态社区闭环与跨平台派生矩阵 | `DEV-MP04A`～`MP04D` | 1. `bilibili.default.json` 规则包 + `desktop/src/publish/bilibili.ts`（强制只存草稿）；<br>2. B站 4 形态支持（长视频/短视频/动态/专栏）+ 弹幕/三连节拍编辑器 + 分区/标签/自制转载强校验；<br>3. 投币/弹幕/硬币比/收藏比复盘 + UP 主对标拆解；<br>4. 跨平台全矩阵派生（长文⇄长视频⇄切片⇄动态）与同主题横向复盘总览。 | `DEV-MP00` 全量完成 | 8–10 人日 | **RC-MP-04**：真实 B站账号完成 1 条正片存草稿 + 1 条预热动态派生 + 人工投稿后采集投币/弹幕/完播指标并完成跨平台同题复盘 |

---

## 10. 分层验收矩阵（绝不假通过）

延续 `docs/42` 与 `docs/43` 口径：**单元测试绿 ≠ 真实平台闭环通过**，每阶段必须过四层门禁：

### 10.1 自动化回归与红线守卫层
1. **Go 后端**：`cd server; go test ./...` 必须 100% 通过，重点包括：
   - 全部 `TestHC01`～`TestHC31` 零跳过、零放宽；
   - 新增 `TestMultiPlatformMigrationUpgradeAndDataPreservingRollback`（仿 `toutiao_migration_test.go`，验证新库全量迁移、旧库平滑升级、含新平台数据时 Down 迁移拒绝删除）；
   - 新增 `TestYouTubeUploadHardLockedPrivate`（任何入参试图传 `public`/`unlisted` 均被服务端拒绝或强制覆写 `private`）；
   - 新增 `TestChannelsAndBilibiliRejectDirectSubmit`（与 `TestP6SubmitNowRejectsXhsDirectPublish` 同级五层拦截验证）；
   - 新增 `TestRedditSignalIsolationAndHC24`（验证 Reddit 信号无原帖全文入提示词、RSS 走 `crawl.Client`、OAuth 独立包限速响应 `429 Retry-After`）。
2. **桌面端与前端**：
   - `cd desktop; pnpm build; pnpm test`（含新增规则包校验、禁含“发布”文案断言、`PublishLoopLock` 互斥、本机视频元数据探测与 SHA-256 校验单测）；
   - `cd renderer; pnpm typecheck; pnpm run test:unit`（含前后端 `PlatformDescriptor` 一致性守卫、边界守卫 `e2e-boundary.test.mjs`）。

### 10.2 真实账号闭环验收台账（拟追加至 `docs/42`）

| 验收项 | 真实闭环标准（必须留存脱敏证据于 `docs/42-evidence/`） | 绝不冒充边界 |
| --- | --- | --- |
| **`RC-MP-01`（Reddit 情报闭环）** | 真实配置 ≥3 个英文 Subreddit（含至少 1 条 RSS + 1 次桌面浏览摘取 + 若已获批则加 OAuth）→ 产出中文意译与三维评分 → 单条采纳为选题 → 用户填个人观点 → 起草成稿通过反洗稿检查 | 不以 mock JSON 冒充真实 Reddit 连通性；无 OAuth 凭证时如实记录 Tier 2/3 闭环 |
| **`RC-MP-02`（YouTube 闭环）** | 真实 Google 账号 OAuth 授权 → 桌面流式直传真实 MP4 为 `private` + 挂封面与多语言 SRT → 在 Studio 人工复核 AI 声明后公开 → 24h 后真实拉回 Analytics API 指标并导入一次 Studio CTR | 不因 `private` 上传成功宣称已公开；不虚构 CTR 数据 |
| **`RC-MP-03`（微信视频号闭环）** | 真实视频号登录核验主体 → 绑定真实公众号并挂载扩展链接 → 桌面端完成视频/双封面/短标题填写与回读截图并落草稿箱 → 人工发表后回读播放/转发/红心指标 | 严禁代点发表；扫码过期须实测续活恢复 |
| **`RC-MP-04`（Bilibili 闭环）** | 真实 B站账号登录 → 完成 16:9 正片视频/封面/分区/标签/简介回填与存草稿 → 人工投稿后采集播放/投币/弹幕/收藏指标并完成 1 次正片→动态/公众号跨平台派生 | 遇极验风控必须实测交由人工完成后续跑，不绕过验证码 |

---

## 11. 风险评估、反风控治理与「明确不做」清单

### 11.1 关键风险矩阵与缓解策略

| 风险项 | 严重度 | 根因 | 架构缓解措施 |
| --- | --- | --- | --- |
| **Reddit OAuth 审批受阻** | 高 | 2025-11 Responsible Builder Policy 收紧人工预审，新开发者难即时获批 | 设计三层容灾：无 OAuth 时通过 **低频 RSS + 桌面用户浏览一键摘取 + Tavily 站点检索** 依然完整跑通业务闭环 |
| **视频号/B站 Web 后台改版** | 高 | 非官方 RPA 必然面临前端 DOM 变更 | 全部规则外置为 `PlatformRulePack` JSON + 触发 `platform_schema_changed` 自动单版本熔断 + 始终保留 `manual` 一键发布包兜底 |
| **视频号/B站触发登录风控或验证码** | 高 | 异地/高频/切号/自动化痕迹 | 单账号独立 profile + 拟人操作节奏 + 强限频（v2 ≥5s/请求）+ 仅存草稿绝不代点发布 + 遇验证码立刻暂停弹窗交由人工 |
| **大视频上传拖垮轻量云主机** | 高 | 香港轻量云磁盘与出口带宽有限 | 坚决采用“元数据上云 + 本机大视频校验直传”架构，成片不经应用服务器落盘 |
| **YouTube 跨境网络不通** | 中 | 用户本机访问 Google/YouTube 需合规代理 | 服务端香港云天然直连 API；桌面直传与 Studio 预览显式支持系统代理配置与连通性一键诊断 |
| **跨语境搬运引发版权/抄袭纠纷** | 高 | 直接翻译 Reddit 热帖或搬运海外视频 | `HC-24` 原文隔离 + `HC-02` 强制填写本人观点 + 16 字连续重叠检测 + 强制出处署名与非原创素材提醒 |
| **工程复杂度再度失控膨胀** | 高 | `docs/43` 刚完成战略减法 | 强制先做 Phase 0 声明式注册表解耦，严控新增表 ≤6 张，不引入微服务/中间件，按阶段独立验收，上一阶段未闭环不开下一阶段 |

### 11.2 明确不做清单（Explicit Non-Goals）

1. **不做云端视频剪辑、在线转码渲染或 AI 自动一键生成成片视频**：OPS 定位是运营工作台与脚本/资产/发布/复盘中枢，成片剪辑由专业工具（剪映/Premiere/DaVinci）完成，OPS 负责前后链路提效。
2. **不做任何平台的“全自动无人值守公开发布”或“多平台一键批量群发”**：严格守住 D-001/D-117/D-222 红线。
3. **不做 B站私域 WBI 逆向抓包、不做 Reddit 未认证 `.json` 强爬、不做验证码自动打码/绕过、不引入代理池**：严格守住 `TestHC23`/`TestHC24` 与安全红线。
4. **不做 Reddit 账号运营/自动发帖/自动刷评论引流**：本期 Reddit 严格限定为只读情报与选题引擎（未来如需扩展 Reddit 社区营销发布，另立独立风控专项评审）。
5. **不做企业级多机分布式对象存储强制依赖**：保持单台轻量云 + 本地桌面端即可零运维跑通的极简部署体验。

---

## 12. 待用户评审拍板的关键决策项（Open Questions → 决策号顺延至 `D-245+`，避让 `D-228`～`D-244`；D-240 为 U00-07 决策，见顶部注记）

> **拍板记录（2026-12-21，D-240）**：以下 8 项的「推荐方案」列已经 owner 确认「按文档建议方案全部同意」登记为已批准；备选方案未获批准。拍板结果已登记 `docs/90` D-240，开工与验收按本表推荐方案执行。

| 编号 | 决策主题 | 推荐方案（✅ 已拍板，2026-12-21） | 备选方案（未批准） |
| --- | --- | --- | --- |
| **Q-MP-01** | **实施优先级顺序** | ✅ `Phase 0（底座解耦）→ Phase 1（Reddit 情报）→ Phase 2（YouTube）→ Phase 3（视频号）→ Phase 4（B站）` | 若你当前最迫切想先跑国内视频号+公众号联动，可将 `Phase 3（视频号）` 提前到 `Phase 2` 之前 |
| **Q-MP-02** | **Reddit 采集主路径定位** | ✅ 接受三层容灾（默认零门槛先通 **RSS + 桌面浏览一键摘取 + Tavily**，预留 OAuth 连接器供已获批账号即插即用） | 仅在用户自行申请到官方 OAuth App 后才启用 Reddit 模块 |
| **Q-MP-03** | **大视频存储架构** | ✅ **元数据上云 + 成片留本机校验直传**（零轻量云流量/磁盘压力；团队成员在线看关键帧+字幕审片） | 接入第三方 S3/Cloudflare R2 对象存储中转大视频（适合多人异地剪辑审核协同，增加外部对象存储运维与费用） |
| **Q-MP-04** | **YouTube API 发布态红线** | ✅ **强制硬锁 `privacyStatus = "private"`**（作为官方云端草稿，由用户在 Studio 复核 AI 声明与版权后手动公开） | 允许用户显式二次确认后通过 API 设为 `unlisted`（仍禁直接 `public`） |
| **Q-MP-05** | **视频号与 B站发布方式** | ✅ **一律桌面端 RulePack 填写并仅存草稿箱（`saveDraftAfterReadback=true`）**，不代点发表，不做 B站逆向接口直传 | 仅对 B站探索额外封装外部 `biliup-rs` CLI 通道（显著增加风控与外部二进制维护成本，不推荐） |
| **Q-MP-06** | **B站首期支持形态范围** | ✅ 同号支持 `long_video` + `short_video` + `dynamic_post` + `column_article` 四形态（`column_article` 复用长文编辑器） | 首期仅做 B站 `long_video` + `short_video`，动态与专栏放二期 |
| **Q-MP-07** | **Reddit 情报与现有国内热点的界面归属** | ✅ 融合进既有「选题 / 热点雷达」页面新增「海外情报（Reddit）」子视图，不新增顶级侧边栏（保持 `docs/43` 极简导航） | 单独开设顶级导航「情报中心」 |
| **Q-MP-08** | **现有今日头条（`toutiao`）的定位同步** | ✅ 在 Phase 0 抽取声明式注册表时顺带消除头条硬编码特判，保持其现有实验态能力不变、不额外扩张头条新特性。**D-250.1（O1，2026-12-23 owner 批准）**：C-01 选 A——关闭 60 条既有验收并回写 docs/04/08/90；头条后台读取、收益统计、双向转换移入不做 / 非本轮，不立项；真实头条号闭环仍外部阻塞 | 将头条同步升级为完整采集闭环平台（工作量较大，建议暂缓） |

---

## 附录 A：前后端共性解耦涉及的既有文件清单（Phase 0 白名单预估）

1. **后端 Go（核心解耦层）**：
   - `server/internal/platformfmt/matrix.go`（演进为 `registry.go`）
   - `server/internal/app/accounts.go`、`creation_format.go`、`checkformats.go`、`formats.go`、`writing_derive.go`
   - `server/internal/app/publish_platform_spec.go`、`publish_capability.go`、`publish_manifest.go`、`publish_task.go`、`publish_executor.go`、`publish_readback.go`
   - `server/internal/app/review.go`、`review_loop.go`、`metric_projection.go`、`account_metrics.go`、`benchmark.go`、`platform_comment_facts.go`
   - `server/internal/app/desktop_proof.go`、`browser_task_policy.go`、`agent_catalog.go`
   - `server/internal/crawl/sources.go`、`presets.go`、`client.go`；`server/internal/app/hot.go`
   - `server/internal/skills/builtin.go`
2. **共享层与唯一前端（`shared/` + `renderer/`）**：
   - `shared/types.ts`、`shared/skills.ts`、`shared/cover-build.ts`、新增 `shared/platform-registry.ts`
   - `renderer/components/ui.tsx`、`account-forms.tsx`、`create-work-panel.tsx`、`derive.tsx`、`platform-connection.tsx`、`publish-manifest.tsx`、`publish-task-board.tsx`、`backfill.tsx`
   - `renderer/layout/WorkspaceAccountTree.tsx`
   - `renderer/pages/work/Editor.tsx`、`WorkLayout.tsx`、`Check.tsx`、`Pack.tsx`、`Review.tsx`、`review-screenshots.tsx`、`Topics.tsx`、`benchmark-tab.tsx`、`settings/Accounts.tsx`、`settings/Admin.tsx`
3. **桌面端（`desktop/src/`）**：
   - `platform-profile.ts`、`platform-login-policy.ts`、`platforms/rules/loader.ts`
   - `publish/adapter.ts`、`publish/executor.ts`、`publish/registry.ts`、`publish/platform-urls.ts`、`publish/readback.ts`
   - `in-browse.ts`、`main/publish-loop.ts`

---

## 附录 B：未来扩展“等平台”（抖音 / 快手 / TikTok / X）的零架构返工验证

借助 Phase 0 建成的六大底座，未来若继续接入以下平台，均无需重新设计核心数据表与引擎：
- **抖音 / 快手 / TikTok**：直接复用 `short_video` / `long_video` 形态 + `work_media_asset` + `work_video_beat` + `work_external_binding` + 五级视频漏斗；只需新增 1 条 `PlatformDescriptor` 注册记录 + 1 份 `RulePack` JSON + 1 个桌面适配器（约 5–8 个文件，彻底告别 60+ 文件扩散）。
- **X (Twitter) / Hacker News / Product Hunt 情报源**：直接复用 `intelligence_source` + `intelligence_signal` + 跨语言归一化与三维打分管线，仅新增对应 `provider` 解析器即可汇入同一套跨语境选题雷达。
