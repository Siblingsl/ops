# F-06（UF-06-2/3）性能/长跑基线复跑 — 2026-12-21

> 本目录是 RC-21 基线（`docs/42-evidence/RC-21/`）的复跑补充，**不覆盖**原有证据。
> 工单：W6-F06 性能/长跑基线复跑（本机可跑部分）。整体结论：**PARTIAL**。

## 1. 结论一览

| 项 | 状态 | 说明 |
| --- | --- | --- |
| API 层 7 项 P95 | **PASS（本地 dev 口径）** | 40 采样、0 错误；七项 P95 均不高于 RC-21 基线（见 §4） |
| 105 轮长对话（chat，mock 路径） | **PARTIAL**：稳定性 PASS，真实模型 TTFT 阻塞 | 105/105 OK、0 失败、0×499；TTFT P50 538.07 / P95 624.33ms，总耗时 P50 777.58 / P95 904.99ms；仅 mock 传输路径，不代表 NFR-08 真实模型 5 秒首字 |
| Electron `/works` 冷启动首屏 / FPS / Heap | **PARTIAL（本机 dev 口径）** | n=8（2 轮预热）；首屏 P50 2125.15 / P95 2238.74ms；FPS avg 65.04；JS Heap avg 29.35MB；未在打包 `.exe` 上测 |
| 65s 断服自愈演练（outage） | **PASS（真实演练）** | 断连持续 ≥65s 后重启；`/healthz` 恢复 1018.68ms；业务作品列表 200（25.38ms） |
| 完整 ≥8h 长跑（soak） | **BLOCKED / 未运行** | 本会话无 8h 连续窗口；仅 3 条短冒烟采样（~2 分钟），不得以短时运行冒充 |

## 2. 环境

- OS：Microsoft Windows 11 专业工作站版 10.0.26300（win32 10.0.26300）
- CPU：11th Gen Intel(R) Core(TM) i5-11400H @ 2.70GHz，6C/12T；内存 15.7 GiB
- Go：go1.24.5 windows/amd64；Node：v22.22.1（标准库 fetch，无第三方依赖）
- 隔离库：PostgreSQL `127.0.0.1:5440` / `ops_rc21_f06`（未触碰主库 `ops`）
- 服务端：`OPS_DEV=1` 本地模拟模型，隔离端口 `:18066`，模拟模型 `127.0.0.1:8096`
- 渲染来源：本机 Vite dev server（`:5290`），`/api` 代理到隔离 API `:18066`
- 背景负载：测量时段本机空闲（无其他并行重负载任务）；结果为本地 dev 参考口径，不代表生产性能。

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
- 本批为隔离库 + dev mock + 本机空闲环境，机器/缓存状态与 RC-21 不同；数值偏低不构成性能提升结论。
- `section_save` 每段仅保存一次（`base_revision=1`），预热消耗独立段落池，避免版本冲突 409。

## 5. 105 轮长对话实测（`chat-result.json`）

- 命令：`node scripts/f06-perf-baseline.mjs --mode=chat --rounds=105 --out=.../chat-result.json`
- 结果：**105/105 完成，0 失败，0×499**；全部 `done_status=done`，无错误卡/停止残留。
- 逐轮统计（毫秒）：

| 指标 | n | min | P50 | P95 | P99 | max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| TTFT（首 token/首响应） | 105 | 459.24 | 538.07 | 624.33 | 722.94 | 755.44 |
| 单轮总耗时 | 105 | 691.96 | 777.58 | 904.99 | 970.91 | 1093.74 |

- 对照 RC-21：105 轮 mock TTFT P95 232ms / 总耗时 P95 1563ms（`docs/46 §6.6 F-06`）；本批数值口径为本地 dev mock，仅作方向参考。
- 根因与处置：隔离新库最初只由 `SeedDevModel` 写了 provider/route，`model_capability` 无 `tools_ok=true` 记录，`agentModels` 返回空列表导致对话 422 `agent_model_unsupported`。已在 `scripts/f06-seed/seed.sql` 追加幂等第二 DO 块：解析超管工作区下已存在的 server active provider，upsert `model_capability`（mock-writer，tools_ok/vision_ok=true，config_revision 对齐 provider），并补齐 `agent_chat` 路由；**只写隔离库与种子，不改产品默认值、不改生产开关**。

> **免责声明（必须随结果保留）**：本模式直连本地 `OPS_DEV=1` 模拟模型（mock LLM），测量的是产品 API → 模拟模型的传输路径；TTFT/总耗时**不代表真实模型推理质量与速度**，**不替代 NFR-08「单段 AI 流式首字 ≤5 秒」的真实模型验收**。真实模型 TTFT 仍标**阻塞**，需在具备真实模型网关/密钥的环境复测。

## 6. Electron `/works` 冷启动基线（`electron-baseline.json`）

- 脚本：`scripts/f06-electron-baseline.mjs`（复用仓库既有 Playwright Electron 口径，与 `renderer/e2e/*-electron.spec.ts` 一致）。
- 口径：每轮全新临时 `--user-data-dir`；会话在页内登录建立；计时为「Electron 进程启动 → `/a/{accountId}/works` 首屏内容可见」，含应用壳启动、路由与首屏渲染；FPS 为 works 页 3 秒 rAF 帧计数；JS Heap 取自 renderer `performance.memory.usedJSHeapSize`。
- 采样：n=8 实测，2 轮预热（不计入）。

| 指标 | n | min | P50 | P95 | max |
| --- | ---: | ---: | ---: | ---: | ---: |
| 首屏可见（first_screen_ms） | 8 | 2030.58 | 2125.15 | 2238.74 | 2238.74 |
| 进程启动到窗口（launch_to_window_ms） | 8 | 730.23 | 776.29 | 832.31 | 832.31 |
| FPS（avg / min / max） | 8 | — | 65.04 | 62.67 / 68.00 | — |
| JS Heap used（MB，avg / min / max） | 8 | — | 29.35 | 28.23 / 29.96 | — |

- 控制台：8 条 console error（均为登录前 `auth/me` 探测返回 401，非运行时故障）；0 条 page error。
- 对照 RC-21：冷启动 `/works` 首屏 P50 1903.1ms / P95 2013.2ms（n=15，2 轮预热）。本批首屏 P50/P95 分别高约 222ms / 226ms；**口径与 RC-21 不完全一致**（本批计时含页内登录与导航，渲染来源为 dev Vite 而非打包产物），差异仅作方向参考，不下性能劣化结论。
- 未采集项：主进程 RSS/私有内存（如需另接 `app.getAppMetrics()`）；未在真实打包 `.exe` 上测量；未模拟生产「已登录热会话冷启动」。

## 7. 65s 断服自愈演练（`outage-recovery.json`）

- 命令：`node scripts/f06-perf-baseline.mjs --mode=outage --pid=<server pid> --restart-cmd='<重启命令>' --hold-sec=65`
- 演练为**真实停服**：停掉隔离服务端进程 → 确认下线（连接拒绝，status 0）→ 保持断服 65s → 由 `scripts/f06-restart-server.ps1` 后台隐藏窗口重启 → 逐秒探测恢复。
- 采样序列（`outage_series`）：

| 相位 | 经过 (ms) | `/healthz` 状态 |
| --- | ---: | ---: |
| before | 0 | 200 |
| down | 363 | 0（连接拒绝） |
| hold_end | 65,365 | 0 |
| recover_probe | 66,913 | 0 |
| recover_probe | 67,929 | 200 |

- 恢复结果：`healthz_recovery_ms=1018.68`；`auth/me` 恢复 200；作品列表 `works_after=200`（`works_recovery_ms=25.38`）；`restart_ok=true`。
- 探针偏差披露：作品列表真实路由为 `/accounts/{accountId}/works`（不存在 `/works` 列表路由），对齐 RC-21 探针口径已在证据中注明。
- 过程中未改生产配置/开关；重启脚本不硬编码密钥，环境变量由调用方进程继承。

## 8. 短冒烟 soak（`soak-summary.json` / `soak-samples.jsonl`）

- 命令：`node scripts/f06-perf-baseline.mjs --mode=soak --hours=0.05 --interval-sec=60 --pid=<server pid> --out=.../soak-samples.jsonl`
- 实际：3 条采样（0.02 / 1.02 / 2.03 分钟），healthz 全 200，累计 499/5xx = 0。
- 服务端 RSS（工作集）：229.63 → 229.91 MB，2 分钟内基本平稳；错误计数为本客户端会话累计，非服务端全量错误。
- **完整 ≥8h 长跑未运行（需 ≥8h 窗口，待续）**；本批结果不能替代 RC-21 那种 485 分钟、51 采样的长跑结论。

## 9. 阻塞与未运行项（如实记录，未伪造数据）

### 9.1 ≥8h 长跑（UF-06-1）
本会话无 8h 连续窗口，未执行完整 soak。脚本已支持 `--mode=soak --hours=8 --interval-sec=3600`（每小时采样 healthz / 进程 RSS / 错误计数，写 JSONL）。待独立 8h 窗口复跑；**不得用短时运行冒充 8h 结论**。

### 9.2 真实模型 TTFT / NFR-08（UF-06-2）
本批 chat 为本地 mock 传输路径；真实模型下的流式首字 ≤5 秒、常规页面操作 ≤1 秒**未测量**。需在具备真实模型网关/密钥的环境复测，记录模型与环境。

### 9.3 未验证项清单
- 打包 `.exe` 形态下的冷启动首屏、FPS、JS Heap 与主进程 RSS。
- 真实模型下的 TTFT、流式首字、长对话状态收尾。
- 生产级负载下的 API P95 与长跑内存曲线。
- ≥8h 长跑的 crash/OOM/console_errors/unresponsive 与 RSS 曲线。

## 10. 复跑步骤（可复现）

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

# 3) 灌种子数据（幂等；含 mock 模型 capability/agent_chat 路由第二 DO 块）
& psql.exe -h 127.0.0.1 -p 5440 -U ops -d ops_rc21_f06 -f ../scripts/f06-seed/seed.sql

# 4) API P95 基线
$env:BASE_URL='http://127.0.0.1:18066'; $env:F06_USER='skyeder'; $env:F06_PASSWORD='<同上密码>'
node ../scripts/f06-perf-baseline.mjs --mode=api --samples=40 --out=../docs/42-evidence/RC-21/2026-12-21/api-p95.json

# 5) 短冒烟 soak（完整 8h 改 --hours=8 --interval-sec=3600）
node ../scripts/f06-perf-baseline.mjs --mode=soak --hours=0.05 --interval-sec=60 --pid=<server pid> --out=.../soak-samples.jsonl

# 6) 断服演练（提供 --pid 与 --restart-cmd 才会真实停服；--hold-sec 默认 65）
node ../scripts/f06-perf-baseline.mjs --mode=outage --pid=<pid> --restart-cmd='powershell -File ../scripts/f06-restart-server.ps1' --hold-sec=65

# 7) 长对话 105 轮（已由种子补齐 mock 可用模型）
node ../scripts/f06-perf-baseline.mjs --mode=chat --rounds=105 --out=.../chat-result.json

# 8) Electron /works 冷启动基线（先起 Vite dev server，--vite-url 指向其端口）
node ../scripts/f06-electron-baseline.mjs --samples=8 --warmup=2 --vite-url=http://127.0.0.1:5290 --out=../docs/42-evidence/RC-21/2026-12-21/electron-baseline.json
```

## 11. 文件清单

| 文件 | 内容 |
| --- | --- |
| `result.json` | 汇总：环境、数据集、API 对比、各模式状态与阻塞项 |
| `api-p95.json` | 40 采样原始样本与 P50/P95/P99/max/错误统计 |
| `soak-summary.json` | 短冒烟汇总；`soak-samples.jsonl` 逐采样 JSONL |
| `outage-recovery.json` | 65s 真实断服自愈序列与恢复时长 |
| `chat-result.json` | 105 轮逐轮 TTFT/总耗时与免责声明 |
| `electron-baseline.json` | Electron 冷启动首屏/FPS/Heap 逐轮采样与汇总 |

脚本与种子（保留在仓库根，未改 `go.mod`/`package.json`）：

- `scripts/f06-perf-baseline.mjs`：api / soak / outage / chat 四模式
- `scripts/f06-electron-baseline.mjs`：Electron `/works` 冷启动 / FPS / JS Heap 采样
- `scripts/f06-restart-server.ps1`：断服演练后台拉起隔离服务端（不硬编码密钥）
- `scripts/f06-seed/seed.sql`：隔离库幂等种子数据 + mock 模型 capability/route 块

## 12. 脱敏与边界

- 证据内不含密钥、账号 token、Cookie、CSRF 头与本机绝对用户路径；密码未写入本目录。
- 未修改 product 代码、服务端路由、测试基线；未新增 Go/npm 依赖；未做 git add/commit/push。
- 本目录仅 F-06 复跑新增；其他并发工单的工作树改动未被覆盖或回退。
