# W16-A01 报告：公开 RSS 真实产品链路端到端验证（fetch→parse→入库→展示）

- 任务编号：**W16-A01**（对应 docs/46 A-01：热点源 Atom `<content>` 解析修复 + RSS 预设扩充）
- 基线 HEAD：`f23f0b6d`（未 push）
- 执行日期：2026-12-23（Asia/Shanghai）
- 执行环境：本机 Windows 11，Go 1.24.5 windows/amd64；隔离本地 Postgres 16（`127.0.0.1:5432`），隔离库 `ops_w16_a01`
- 证据目录：`docs/42-evidence/RC-21/2026-12-23/w16/a01/`

## 1. 结论摘要

| 验收项 | 结论 | 证据 |
| --- | --- | --- |
| ① 隔离本地 OPS API/产品链路真实公开 RSS fetch→parse→入库/展示 实跑证据 | **通过（本机直连可达源）**。3 条真实公开源经产品接口完成 robots 校验→抓取→解析→落库→列表展示：RSS2 两条（少数派 10 条、爱范儿 20 条）、Atom 一条（阮一峰 3 条）；DB 落库 `hot_item/hot_cluster/hot_rank_history` 各 33 行，展示接口返回 33 条 | `07-test-fetch.json`、`12-test-ifanr.json`、`14-test-ruan.json`、`15-crawl-runs-atom.json`、`16-hot-items-atom.json`、`db-snapshot.txt` |
| ② 产品缺陷最小修复 + 补测试 | **未发现阻断性产品缺陷，未改任何源码/测试**。定向回归通过（crawl 15/15、app 45/45），`go vet ./internal/crawl` 退出 0 | `go-test-crawl.log`、`go-test-app-targeted.log` |
| ③ A-01 本地可验证边界结论清晰 | **通过**。已验证范围、未验证范围、网络前置与受限项见 §5–§7；未把 fixture 说成真实公网，未把不可达源记为成功 | `network-reachability.txt`、`hn-direct-failure.txt` |

> 与 W13 的差异：W13（`docs/42-evidence/RC-21/2026-12-22/p2-w13/rss-fetch.json`）只做了 HTTP 可达探测，未走产品采集/入库/展示链路；本次走的是产品 Go 采集链路（刻意直连 `Proxy:nil`，SSRF 防护），并覆盖解析、入库、展示与运行记录。W13 记录的 200 与本机直连结果不一致（这些源本机仅代理可达），不能据此判定产品直连链路可达。

## 2. 隔离环境与前置（未改生产默认开关、未用真实外部账号）

### 2.1 启动参数（一次性本地实例）

| 环境变量 | 取值 | 说明 |
| --- | --- | --- |
| `OPS_DEV` | `0` | 非开发模式；采集端点取自源配置 URL（开发模式会强制回退本地 mock，本次不使用） |
| `OPS_DATABASE_URL` | `postgres://postgres:***@127.0.0.1:5432/ops_w16_a01?sslmode=disable` | 隔离库；与开发 compose 的 `5440/ops` 隔离 |
| `OPS_MASTER_KEY` | 32 字节本地一次性随机值 | 仅本进程内存使用，未写入代码/仓库 |
| `OPS_SYSTEM_ADMIN_USER` / `OPS_SYSTEM_ADMIN_PASSWORD` | `w16admin` / 本地一次性口令 | 本地临时账号；非真实外部账号 |
| `OPS_CRAWL_MODE` | `allow` | 仅本隔离实例库内采集设置；未改任何默认开关 |
| `OPS_COOKIE_SECURE` | `0` | 本地 http 回环调试所需；生产默认不变 |
| `OPS_LISTEN` | `:18067` | 隔离端口 |

- 迁移：`go run ./cmd/ops migrate`（自动建表 + 永久超级管理员），退出 0，日志 `migrate.log`。
- 采集档位随后通过产品接口 `PUT /admin/crawl` 设为 `mode=allow / level=standard`（间隔 60min、单源 20 条、日 300 次、失败上限 3、暂停 6h），证据 `04-admin-crawl.json`。
- 未触碰：`OPS_DESKTOP_PLATFORM_ENABLED`、`OPS_DESKTOP_PLATFORM_AUTO_ADOPT`、device_connector、任何 Agent feature flag 默认值；未使用真实平台账号/凭证。

### 2.2 链路覆盖的产品代码路径

- `server/internal/app/crawl.go`：`collectSource`（robots 校验、端点选择、超时/限速、`crawl_run` 记账）、`storeHotItem`（去重落库 + 聚类 + 排名历史）
- `server/internal/crawl/client.go`：`ReadValidated`（直连、边界校验、UA）
- `server/internal/crawl/sources.go`：`parseFeed`（Atom `<content>`/`<summary>`、RSS2 `<description>`/`<content:encoded>`、CDATA、实体解码、空白折叠、限长）
- 产品 HTTP 接口：`PUT /hot-sources`、`POST /admin/crawl/sources/{key}/test`、`GET /hot-items`、`GET /admin/crawl/runs`

## 3. 端到端实跑证据（HTTP 状态 / 响应 / 入库 / 展示）

驱动脚本：`drive-a01.ps1`（主链路 + 爱范儿）、`drive-a01-atom.ps1`（阮一峰 Atom）。每步响应落盘为 `NN-*.json`，结构为 `{step, status, content_type, body}`。

| 步骤 | 接口 | HTTP | 证明的环节 | 证据 |
| --- | --- | --- | --- | --- |
| 01 | `GET /api/v1/healthz` | 200 | 隔离实例存活 | `01-healthz.json` |
| 02 | `POST /api/v1/auth/login` | 200 | 本地一次性账号登录（会话 cookie） | `02-login.json` |
| 03 | `GET /api/v1/auth/me` | 200 | 身份为 `is_system_admin=true`；取回 CSRF | `03-me.json` |
| 04 | `PUT /api/v1/admin/crawl` | 200 | 采集档位落库（standard） | `04-admin-crawl.json` |
| 05 | `GET /api/v1/hot-sources` | 200 | 添加前快照：`selected=[]`、`sources=[]` | `05-hot-sources-before.json` |
| 06 | `PUT /api/v1/hot-sources` | 200 | 注册少数派 RSS 源并选中 | `06-put-hot-sources.json` |
| 07 | `POST /admin/crawl/sources/rss:sspai-w16/test` | 200 | 真实抓取+解析 10 条；`robots_allow=true` | `07-test-fetch.json` |
| 11 | `PUT /api/v1/hot-sources` | 200 | 追加爱范儿 RSS 源并选中（保留少数派） | `11-put-ifanr.json` |
| 12 | `POST /admin/crawl/sources/rss:ifanr-w16/test` | 200 | 真实抓取+解析 20 条（较大 feed，442KB） | `12-test-ifanr.json` |
| 13 | `PUT /api/v1/hot-sources` | 200 | 追加阮一峰 Atom 源并选中 | `13-put-ruan.json` |
| 14 | `POST /admin/crawl/sources/rss:ruan-w16/test` | 200 | 真实 Atom 抓取+解析 3 条 | `14-test-ruan.json` |
| 15 | `GET /admin/crawl/runs` | 200 | 运行记录：3 条 run，均 `http_status=200`、`error=""` | `15-crawl-runs-atom.json` |
| 16 | `GET /hot-items` | 200 | 展示接口返回 33 条（20 + 10 + 3） | `16-hot-items-atom.json` |
| 10 | `GET /api/v1/hot-sources` | 200 | 添加后快照：三源 `enabled=true`、`robots_allow=true`、`fail_count=0`、`last_ok_at` 已写 | `10-hot-sources-after.json` |

### 3.1 运行记录（`crawl_run`，摘自 `15-crawl-runs-atom.json`）

| source_key | requests | http_status | items | error |
| --- | --- | --- | --- | --- |
| `rss:ifanr-w16` | 2 | 200 | 20 | `""` |
| `rss:sspai-w16` | 2 | 200 | 10 | `""` |
| `rss:ruan-w16` | 2 | 200 | 3 | `""` |

### 3.2 入库核对（直查隔离库，`db-snapshot.txt`）

| 表 | 行数 | 分布 |
| --- | --- | --- |
| `hot_item` | 33 | 爱范儿 20（rank 1–20）、少数派 10（rank 1–10）、阮一峰 3（rank 1–3） |
| `hot_cluster` | 33 | 与条目一一对应 |
| `hot_rank_history` | 33 | 每条条目首次入榜历史 |
| `crawl_source` | 7 | 3 条 RSS 启用；`baidu/toutiao` 未启用；`wechat_page/xhs_page` robots 不允许（既有行为） |

条目示例（少数派，URL 为源站原文链接，未改写）：

1. 派早报：《塞尔达传说》真人电影预告公布等 — https://sspai.com/post/121293
2. 社区速递 171｜iPhone Duo、宜家星星灯与派友们的年度使用数据 — https://sspai.com/post/121233
3. App+1｜lil babel：集不同语言的独特表达，建大同世界的小巴别塔 — https://sspai.com/post/120416

### 3.3 样例原文（参考留存，非产品落库内容）

- `sample-feed-sspai.xml`（6257B，RSS2）
- `sample-feed-ruan.xml`（71103B，Atom）

## 4. 回归测试（命令与退出码）

| 命令（工作目录 `server/`） | 结果 | 退出码 | 日志 |
| --- | --- | --- | --- |
| `go test ./internal/crawl -v -count=1` | ok 0.085s，**15/15 PASS**（边界/robots/URL/预算/Atom content/RSS2 description/encoded CDATA/坏条目/清洗/板解析/夹具） | 0 | `go-test-crawl.log` |
| `go test ./internal/app -run 'TestHot\|TestCrawl\|TestBE02\|TestOptA04\|TestV4Hot' -v -count=1 -timeout 300s` | ok 4.753s，**45/45 PASS**（含 `TestCrawlBudgetConcurrentClaims`、`TestBE02ScanCrawlSourceCorruptConfigSurfacesError`、`TestBE02ReserveCrawlInvalidURLSurfacesError` 等采集相关用例） | 0 | `go-test-app-targeted.log` |
| `go vet ./internal/crawl` | 无输出 | 0 | 会话内执行（未单列日志） |

- 测试库：app 定向用例通过 `OPS_TEST_ADMIN_URL=postgres://postgres:***@127.0.0.1:5432/ops?sslmode=disable` 接入本机 PG，harness 自动重建 `ops_test`；未使用 docker compose 的 `5440`（本机 Docker 守护进程未运行）。
- 本次**未改动**任何源码/迁移/路由/测试，因此未重跑全量 app、HC-01～31、前端 E2E；定向回归覆盖采集与热点相关既有行为（crawl 15/15、app 45/45）。

## 5. 缺陷排查结论

未发现需要最小修复的产品缺陷。实跑中观察到的现象及其定性：

1. **摘要长度截断**：单条摘要在清洗后按 500 rune 截断（如爱范儿第 1 条、阮一峰条目）。属既有设计（`crawl` 清洗限长），非缺陷。
2. **摘要残留少量源站排版标记**：部分条目摘要保留 `>` 引用痕迹或「查看全文」类源站文案。源站正文质量问题，解析链路已完成标签剥离/实体解码/空白折叠；是否做进一步清洗属 A-01 范围外的产品决策。
3. **RSS 条目 `heat`/`category` 为空**：RSS 源本身不提供热度分与分类，按既有契约留空，不参与热度排序。
4. **失败被如实记录**：HN 直连失败时 `crawl_source.fail_count=1`、`robots_allow=false`、`crawl_run.http_status=0/items=0/error` 落库并经接口返回，未被吞掉、未记为成功（见 §6）。

## 6. 网络前置与不可达源（如实记录，不冒充真实公网）

### 6.1 本机网络前置

- 本机系统/环境代理：`127.0.0.1:10808`（仅 WinINET / `Invoke-WebRequest` 生效）。
- 产品 crawl 客户端为 SSRF 防护刻意 `Transport.Proxy = nil`，**直连且不读取代理环境变量**；本次未改动该策略。
- W13 探测记录的 200 与本机直连口径不同：W13 能拿到 200 的 HN/V2EX 等源在本机直连为 HTTP 0，说明该探测只反映了当时的出网路径，不能证明产品直连链路可达。

### 6.2 直连可达性矩阵（方法与全量结果见 `network-reachability.txt`）

- **直连可达（HTTP 200，本次实跑或可跑）**：36氪、少数派、爱范儿、阮一峰（Atom，偶发抖动）、Solidot、人人都是产品经理、MIT Technology Review。
- **直连不可达（HTTP 0，超时/重置/DNS 异常）**：虎嗅、V2EX、Hacker News、TechCrunch、The Verge、Forbes、BBC News。

### 6.3 首跑失败样本（HN，真实产品链路）

- 现象：`Get "https://news.ycombinator.com/robots.txt": dial tcp 31.13.73.169:443: i/o timeout`；`requests=1`、`http_status=0`、`items=0`、`fail_count=1`。
- 归因：本机 DNS 把该域名解析到非真实出口 IP，443 直连超时；非产品代码缺陷。
- 完整记录：`hn-direct-failure.txt`。干净重建隔离库后改用直连可达源完成链路。

## 7. 仍受限项 / 未验证范围

1. **海外与部分国内源本机直连阻断**：HN、TechCrunch、Verge、Forbes、BBC、V2EX、虎嗅未在本机跑通。若部署环境无直连出口，是否让采集客户端支持**显式出网代理**（而非默认放开 SSRF 校验）属 owner 决策项，本次未提代码改动。
2. **账号级热点匹配页未走**：本次只验证通用热点列表接口 `GET /hot-items`；账号级匹配（`getAccountHot`，依赖账号 + 策略 + AI 相关性）未构造数据、未实跑。
3. **定时调度器周期触发未单独实跑**：手动「试采」复用的 `collectSource`/`storeHotItem` 已验证；后台 `collectHot` 周期拣选链路本次未单独触发。
4. **Atom 真实网络解析仅跑通 1 个源**：阮一峰；其余 Atom 预设源在本机直连不可达。Atom `<content>`/CDATA/坏条目等解析分支由 `crawl` 包既有夹具测试覆盖（见 §4）。
5. **未跑全量回归**：本次无代码改动，定向 app + crawl 回归通过；HC-01～31、全量 app、renderer/desktop E2E 未在本工单复跑。
6. **证据中的本地标识**：含一次性本地账号名、本地 `user_id`/`workspace_id` 与会话 CSRF（仅本隔离实例有效，实例/库丢弃即失效）；无真实密钥、token、外部平台账号或个人数据。

## 8. 修改文件清单

### 8.1 源码 / 配置 / 测试

**无**。未修改 `server/`、`renderer/`、`shared/`、`desktop/`、`deploy/` 下任何文件；未新增迁移、路由、feature flag；未改 `docs/08`、`docs/46`、`docs/90`、`route-permissions.json` 或受保护未提交文件；未执行 `git add/commit/push`。

### 8.2 本次新增证据（均在本目录内）

| 文件 | 用途 |
| --- | --- |
| `serve.ps1` | 隔离实例启动参数（本地一次性环境变量） |
| `drive-a01.ps1` | 主链路 + 爱范儿驱动脚本 |
| `drive-a01-atom.ps1` | 阮一峰 Atom 驱动脚本 |
| `01-healthz.json` … `16-hot-items-atom.json` | 分步 HTTP 状态与响应体（脱敏本地标识） |
| `db-snapshot.txt` | 隔离库入库核对（表行数、源状态、条目抽样） |
| `15-crawl-runs-atom.json` | `crawl_run` 运行记录 |
| `network-reachability.txt` | 14 条 RSS 预设本机直连可达性矩阵 |
| `hn-direct-failure.txt` | HN 首跑失败归因与处置记录 |
| `sample-feed-sspai.xml` / `sample-feed-ruan.xml` | 参考留存的原始 feed 样例（非产品落库内容） |
| `migrate.log`、`drive.log`、`drive-atom.log`、`server.err.log`、`go-test-crawl.log`、`go-test-app-targeted.log` | 启动/驱动/服务端/回归日志 |

## 9. 复现要点

1. 准备可直连出网的 Postgres；设置 §2.1 环境变量（口令/主密钥用本地一次性值）。
2. `cd server; go run ./cmd/ops migrate`，再 `go run ./cmd/ops serve`。
3. 以本地一次性账号登录 → `PUT /admin/crawl` 开启采集 → `PUT /hot-sources` 注册 RSS → `POST /admin/crawl/sources/{key}/test` 试采 → `GET /hot-items`、`GET /admin/crawl/runs` 核对。
4. 回归：`go test ./internal/crawl -count=1`；`go test ./internal/app -run 'TestHot|TestCrawl|TestBE02|TestOptA04|TestV4Hot' -count=1`。
5. 清理：停止隔离实例并丢弃隔离库 `ops_w16_a01`（库内仅本地临时账号与测试采集数据）。

## 10. 阻塞与风险

- **无阻断性阻塞**。主要外部前置：本机直连出口受限（§6）；海外源在本机不可达，不代表源站健康。
- 风险提示：隔离库与一次性账号仍保留在本机 PG，若不复验可按 §9.5 丢弃；证据内 CSRF/会话已随实例停止失效。
