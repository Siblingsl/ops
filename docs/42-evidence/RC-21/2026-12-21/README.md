# F-06（UF-06-2/3）性能/长跑基线复跑 — 2026-12-21

> 本目录是 RC-21 基线（`docs/42-evidence/RC-21/`）的复跑补充，**不覆盖**原有证据。
> 工单：F-06 性能/长跑基线复跑（本机可跑部分）。整体结论：**PARTIAL**。

## 1. 结论一览

| 项 | 状态 | 说明 |
| --- | --- | --- |
| API 层 7 项 P95 | **PASS（本地 dev 口径）** | 40 采样、0 错误；七项 P95 均不高于 RC-21 基线（见 §4） |
| 完整 ≥8h 长跑（soak） | **BLOCKED / 未运行** | 本会话无 8h 窗口；仅 3 条短冒烟采样（~2 分钟） |
| 65s 断服自愈演练（outage） | **BLOCKED / 未执行** | 仅交付停服→探测→重启→恢复框架，未做真实停服 |
| Electron / `/works` 冷启动首屏 | **BLOCKED / 未验证** | 未驱动 Electron，只测了 API 层 |
| 真实模型 TTFT / NFR-08 5 秒首字 | **BLOCKED / 未测量** | 隔离新库无可用模型；mock 传输路径 105 轮未跑 |

## 2. 环境

- OS：Microsoft Windows 11 专业工作站版 10.0.26300（win32 10.0.26300）
- CPU：11th Gen Intel(R) Core(TM) i5-11400H @ 2.70GHz，6C/12T；内存 15.7 GiB
- Go：go1.24.5 windows/amd64；Node：v22.22.1（标准库 fetch，无第三方依赖）
- Git HEAD：`458b9930`（main；本批未提交、未做 git add/commit/push）
- 隔离库：PostgreSQL `127.0.0.1:5440` / `ops_rc21_f06`（未触碰主库 `ops`）
- 服务端：`OPS_DEV=1` 本地模拟模型，隔离端口 `:18066`，模拟模型 `127.0.0.1:8096`
- 背景负载：测量时段本机另有并发 Go 测试进程（其他工单），存在背景负载；本次未做独占压测，结果为本地 dev 参考口径，不代表生产性能。

## 3. 数据集（隔离库实际落库）

| 表 | 行数 | RC-21 基线 |
| --- | ---: | ---: |
| work | 1,080 | 1,080 |
| work_section | 4,320 | 4,290 |
| audit_log | 4,000 | 6,042 |
| ai_call | 4,000 | 5,355 |
| notification | 1,072 | 1,072 |
| review_report | 60 | 60 |
| metric_snapshot | 1,050 | 1,050 |
| account_metric_daily | 360 | 360 |
| 事件合计 | **10,542** | 11,397 |

已执行 `ANALYZE`。段落为每篇 4 段统一口径（RC-21 为公众号 4 / 小红书 3）；事件数少于基线，原因见 §6 阻塞项。

## 4. API 层 P95 实测（`api-p95.json`）

- 方法：2 轮预热不计入 + 40 轮实测；nearest-rank 百分位；服务端往返毫秒。
- 采样时间窗：2026-12-21 19:06–19:12（本地），`generated_at=2026-12-21T11:12:41Z`。
- 七项端点对齐 RC-21 口径，以仓库当前真实路由为准：

| 端点 | 真实路由 | RC-21 P95 (ms) | F06 P95 (ms) | Δ (ms) | F06 max (ms) | 错误 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| works_list | `GET /api/v1/accounts/{accountId}/works?limit=40` | 27.9 | 11.30 | −16.60 | 13.82 | 0 |
| search | `GET /api/v1/search?q=运营&limit=40` | 97.6 | 15.28 | −82.32 | 16.93 | 0 |
| editor_open | `GET /api/v1/works/{id}` | 21.5 | 7.73 | −13.77 | 9.46 | 0 |
| section_save | `PATCH /api/v1/sections/{id}` | 34.7 | 15.05 | −19.65 | 18.79 | 0 |
| review_board | `GET /api/v1/accounts/{accountId}/board` | 212.0 | 142.32 | −69.68 | 145.44 | 0 |
| review_reports | `GET /api/v1/accounts/{accountId}/reviews` | 23.5 | 6.25 | −17.25 | 6.85 | 0 |
| push_preview | `GET /api/v1/works/{id}/wechat/push-preview` | 19.2 | 7.17 | −12.03 | 8.50 | 0 |

口径差异（与 RC-21 不完全同口径，对比仅作方向参考）：

- RC-21 同时含 UI 与 API 口径；本批只测 API 往返，未含 Electron 渲染/首屏成本。
- 本批为隔离库 + dev mock + 背景负载，机器/缓存状态与 RC-21 不同；数值偏低不构成性能提升结论。
- `section_save` 每段仅保存一次（`base_revision=1`），预热消耗独立段落池，避免版本冲突 409。

## 5. 短冒烟 soak（`soak-summary.json` / `soak-samples.jsonl`）

- 命令：`node scripts/f06-perf-baseline.mjs --mode=soak --hours=0.05 --interval-sec=60 --pid=<server pid> --out=.../soak-samples.jsonl`
- 实际：3 条采样（0.02 / 1.02 / 2.03 分钟），healthz 全 200，累计 499/5xx = 0。
- 服务端 RSS（工作集）：229.63 → 229.91 MB，2 分钟内基本平稳；错误计数为本客户端会话累计，非服务端全量错误。
- **完整 ≥8h 长跑未运行，待 8h 窗口**；本批结果不能替代 RC-21 那种 485 分钟、51 采样的长跑结论。

## 6. 阻塞与未运行项（如实记录，未伪造数据）

### 6.1 8h 长跑（UF-06-3）
本会话无 8h 连续窗口，未执行完整 soak。脚本已支持 `--mode=soak --hours=8 --interval-sec=3600`（每小时采样 healthz / 进程 RSS / 错误计数，写 JSONL）。待独立 8h 窗口复跑。

### 6.2 断服自愈演练（UF-06-3）
`--mode=outage` 已实现：停服 → 探测下线 → 保持缩比时长 → 重启 → 探测恢复。本次未提供 `--pid` 与 `--restart-cmd`，按框架模式交付，**未执行真实停服**（见 `outage-recovery.json`）。脚本支持 `--hold-sec` 缩比（5–10s 代替 65s，需在证据注明缩比）。

### 6.3 Electron 冷启动首屏
未驱动 Electron，未采集 `/works` 首屏渲染 P95、FPS、JS Heap、控制台错误。RC-21 基线 UI 首屏 p95 2013.2ms（冷启动口径），本批未复现该口径。

### 6.4 长对话 / TTFT（`chat-result.json`）
- 命令：`node scripts/f06-perf-baseline.mjs --mode=chat --rounds=5 --out=.../chat-result.json`
- 结果：0/5 完成，5 轮全部 `HTTP 422 agent_model_unsupported`：「还没有可用的模型，请先到模型配置中为智能体对话选择模型」，0×499。
- 根因：隔离新库只由 `SeedDevModel` 写入了 provider/route，**没有 `model_capability` 中 `tools_ok=true` 的可用模型记录**，`agentModels` 返回空列表，对话取默认模型失败。未在库内补造能力自检记录（避免把未通过自检的模型当作可用）。
- 105 轮 TTFT / 总耗时未测量；RC-21 基线 mock TTFT p95 496.1ms、总耗时 p95 709.8ms（105 轮）仅供对照。
- **免责声明**：即便接通 mock，本模式也只测量产品 API → 模拟模型的传输路径，不代表真实模型推理质量/速度，**不替代 NFR-08「单段 AI 流式首字 ≤5 秒」的真实模型验收**。

### 6.5 未验证项清单
- 桌面 Electron 首屏 / 交互 / FPS / JS Heap / 控制台错误。
- 真实模型下的 TTFT、流式首字、长对话状态收尾。
- 生产级负载下的 API P95 与长跑内存曲线。
- 65s 断服后的 healthz 恢复时长与页面恢复复核。

## 7. 复跑步骤（可复现）

前置：本地 PostgreSQL 5440 可用；Go 1.24.5、Node 22；`NO_PROXY=127.0.0.1,localhost,::1`。

```powershell
# 1) 建隔离库并迁移（库名按需调整；连接串经 OPS_DATABASE_URL 传入，密码不写入本目录）
$env:OPS_DATABASE_URL='postgres://ops:<db-password>@127.0.0.1:5440/ops_rc21_f06?sslmode=disable'
cd server; go run ./cmd/ops migrate

# 2) 起隔离服务端（另开终端；密码 ≥12 位，仅本机 dev）
$env:OPS_DATABASE_URL='postgres://ops:<db-password>@127.0.0.1:5440/ops_rc21_f06?sslmode=disable'
$env:OPS_LISTEN=':18066'; $env:OPS_MOCK_LISTEN='127.0.0.1:8096'
$env:OPS_SYSTEM_ADMIN_PASSWORD='<≥12 位本地 dev 密码>'
go run ./cmd/ops serve

# 3) 灌种子数据（幂等；标记账号已存在则跳过）
& psql.exe -h 127.0.0.1 -p 5440 -U ops -d ops_rc21_f06 -f ../scripts/f06-seed/seed.sql

# 4) API P95 基线
$env:BASE_URL='http://127.0.0.1:18066'; $env:F06_USER='skyeder'; $env:F06_PASSWORD='<同上密码>'
node ../scripts/f06-perf-baseline.mjs --mode=api --samples=40 --out=../docs/42-evidence/RC-21/2026-12-21/api-p95.json

# 5) 短冒烟 soak（完整 8h 改 --hours=8 --interval-sec=3600）
node ../scripts/f06-perf-baseline.mjs --mode=soak --hours=0.05 --interval-sec=60 --pid=<server pid> --out=.../soak-samples.jsonl

# 6) 断服演练框架（需提供 --pid 与 --restart-cmd 才会真实停服）
node ../scripts/f06-perf-baseline.mjs --mode=outage [--pid=<pid> --restart-cmd='<重启命令>' --hold-sec=8]

# 7) 长对话（需先在模型配置中配置并自检通过一个可用模型）
node ../scripts/f06-perf-baseline.mjs --mode=chat --rounds=105 --out=.../chat-result.json
```

## 8. 文件清单

| 文件 | 内容 |
| --- | --- |
| `result.json` | 汇总：环境、数据集、API 对比、各模式状态与阻塞项 |
| `api-p95.json` | 40 采样原始样本与 P50/P95/P99/max/错误统计 |
| `soak-summary.json` | 短冒烟汇总；`soak-samples.jsonl` 逐采样 JSONL |
| `outage-recovery.json` | 断服框架记录（本次 framework-only） |
| `chat-result.json` | 5 轮尝试记录（422 阻塞）与免责声明 |

脚本与种子（保留在仓库根，未改 `go.mod`/`package.json`）：

- `scripts/f06-perf-baseline.mjs`：api / soak / outage / chat 四模式
- `scripts/f06-seed/seed.sql`：隔离库幂等种子数据

## 9. 脱敏与边界

- 证据内不含密钥、账号 token、Cookie、CSRF 头与本机绝对用户路径；密码未写入本目录。
- 未修改 product 代码、服务端路由、测试基线；未新增 Go/npm 依赖；未做 git add/commit/push。
- 本目录仅 F-06 复跑新增；其他并发工单的工作树改动未被覆盖或回退。
