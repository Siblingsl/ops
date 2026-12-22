# W12 · 本机网关 `gpt/gpt-image-2.6` 真实生图 + 打包态复核（2026-12-22）

> 网关性质：所有真实模型/生图调用均指向**本机网关 `http://127.0.0.1:3425`**（Base URL `http://127.0.0.1:3425/v1`），**非外部官方 API**。API Key 仅经进程环境变量传入，不写入脚本、日志或本目录（已脱敏扫描）。
>
> 边界：不 push；受保护未提交文件保持原样；未触碰真实账号/真实平台/真机/正式环境/owner 决策项；`docs/46` 修改留工作树。

## 1. 网关生图模型实测与 OPS 路由配置

- `GET /v1/models` 返回 12 个模型，列表未包含 `gpt/gpt-image-2.6`（见 `gateway-models.json`），但按用户提示实测 `POST /v1/images/generations` 可用：
  - 请求：`model=gpt/gpt-image-2.6`、`size=1024x1024`、`response_format=b64_json`、`n=1`
  - 响应：**HTTP 200**，耗时 **26,398ms**，`data[0].b64_json` 为 PNG，**2,499,799 bytes**，magic `89504e470d0a1a0a`，SHA-256 `8e2b03a241b50661220687967601b484056afb48c1732e51d3750e430aa8a16d`
  - 证据：`gateway-image-test.json`、`gateway-image-raw.png`
- 隔离库 `ops_w12_f06`（迁移 + F06 seed：1 用户/2 账号/1080 作品），隔离 API `:18066`，通过产品 API 创建供应商 `f6673bb7-2eaa-425f-a271-7aaa41062249`（`W12 本机网关（文本+工具+生图）`，base_url `http://127.0.0.1:3425/v1`，models `gpt/auto`、`workbuddy-ai/deepseek-v4.1-flash`、`gpt/gpt-image-2.6`），写入路由：
  - `image_gen` → **`gpt/gpt-image-2.6`**
  - 其余文本保持：`default`/`title`/`outline`/`section_draft`/`organize_notes`/`metric_screenshot` → `gpt/auto`
  - `agent_chat` → `workbuddy-ai/deepseek-v4.1-flash`
  - 证据：`gateway-setup.json`、`gateway-setup.log`

### 1.1 隔离库真实供应商自检（服务端路径）

| 模型 | HTTP / 总耗时 | 结果 | 明细 |
|---|---|---|---|
| `gpt/auto` | 200 / 17,206ms | `ok=false` 4/6 | chat/json/stream/vision 通过；**image=false**（该模型不支持生图，不再作为 image_gen 路由）；tools=false；search skipped |
| `workbuddy-ai/deepseek-v4.1-flash` | 200 / 9,578ms | `ok=true` 核心通过 | chat/json/stream/**tools=true**/**vision=true** 通过；image=false；search skipped |
| `gpt/gpt-image-2.6` | 200 / 57,272ms | `ok=false` 2/6，**image=true** | **image: 返回图片 727,701 字节（image/png），探针耗时 24,578ms**；chat=true（5,338ms）；json/stream/tools/vision=false；search skipped |

说明：`gpt/gpt-image-2.6` 自检整体 `ok=false` 是因为它是专用生图模型，JSON/流式/工具/视觉探针不通过；**关键 image 项已通过**，故作为 `image_gen` 路由模型，不将其用于文本/工具/视觉路由。

## 2. 隔离库 OPS 生图任务/接口闭环

- 入口：`scripts/w12-image-loop.mjs`（产品 API：创建隔离账号 `W12 公众号` → 建作品 → `POST /api/v1/works/{id}/generate-image` → 下载资产）
- 结果：**HTTP 200，24,157ms**；
  - 资产：`image/jpeg`，**1254×1254**，**310,649 bytes**，`ai_generated=true`，带“AI 生成”水印；
  - 下载落盘：**HTTP 200**，`ops-generated-cover.jpg`，magic `ffd8ffdb00840004`，SHA-256 `95b91762b75021897e7c6c563366c54a8c691926cd9a5eece9dd640539063c98`，非空/格式校验通过
  - 证据：`ops-image-loop.json`、`ops-image-loop.log`、`ops-generated-cover.jpg`
- 隔离库 `ai_call` / `asset` 核对（`db-image-usage.json`）：`image_gen` 真实调用 2 次、均 `ok`（avg 24,262ms / max 25,065ms）；`asset` 表 2 条 AI 生图资产，均为 `image/jpeg` 1254×1254、`ai_generated=true`。

## 3. 打包态 exe 复核（认证 / 首屏 / 对话 / 自检 / 真实生图）

- 打包产物沿用 W11 干净构建并核验 SHA-256 一致，无需重打包：
  - `desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe`，246,588,416 bytes，SHA-256 `dee73a7b7f4c0458a482b4617e198490347e1698f4b20819ee1c90e422437076`（`OPS_API_BASE=http://localhost:18066`）
- 入口：`scripts/w12-packaged-image.mjs`：全新临时 `--user-data-dir`、`--disable-features=ThirdPartyCookieBlocking`（仅本地 `ops-desktop://business → http://localhost` 测试 harness，真实 UI 登录，未绕过认证）；启动前无残留进程。
- **认证与首屏复核**：真实登录成功、`/auth/me` 200；`works_page_ok=true`（进入 `/a/{accountId}/works`）；`launch_to_window_ms=904.77`，`works_nav_ms=530.27`，`first_screen_ms=4203.30`；FPS **141.67**（3s 425 帧）；JS Heap 13.82MB；主进程 Browser RSS **124.27MB**；关闭后残留进程 **0**；console errors=2（登录前 401 探测）、page errors=0、failed requests=0。
- **模型对话复核**：打包页内真实 `agent_chat`（`workbuddy-ai/deepseek-v4.1-flash`）HTTP 200、`done_status=done`、**TTFT 6788.6ms、总耗时 7775.3ms**，返回真实中文短句并询问是否写入作品。
- **打包页内三模型自检**（`packaged-w12.json`）：

| 模型 | HTTP / 页内耗时 | 结果 | 关键明细 |
|---|---|---|---|
| `gpt/auto` | 200 / 15,911.3ms | 4/6，`ok=false` | chat/json/stream/vision=true；image=false；tools=false；search skipped（W11 同口径，保持不变） |
| `workbuddy-ai/deepseek-v4.1-flash` | 200 / 9,605.8ms | 核心 3 项通过 | chat/json/stream/tools/vision=true；image=false |
| `gpt/gpt-image-2.6` | 200 / 70,782.2ms | 2/6，`ok=false`，**image=true** | **image: 返回图片 754,562 字节（image/png），探针 17,759ms**；chat=true(23,943ms)；json/stream/tools/vision=false；search skipped |

- **打包页内真实生图/封面生成**：页内产品 API `POST /api/v1/works/{id}/generate-image` **HTTP 200，25,802.9ms**；资产 `image/jpeg` 1254×1254、**290,114 bytes**、`ai_generated=true`；页内下载文件 HTTP 200，保存 `packaged-real-cover.jpg`，magic `ffd8ffdb00840004`，SHA-256 `2ec30ceeea1b22814251ec8ccbd988e5dad2a474ddc2b5136e5b5d92f93a7bc6`，非空/格式校验通过（图片可见“AI 生成”水印）。
- 证据：`packaged-w12.json`、`packaged-w12.log`、`packaged-real-cover.jpg`、`packaged-works.png`。

### 3.1 自检前后对比（W11 → W12）

| 项 | W11 | W12 |
|---|---|---|
| image_gen 路由模型 | `gpt/auto` | **`gpt/gpt-image-2.6`** |
| `gpt/auto` image 项 | false（15923.4ms 页内 4/6） | 仍 false（15911.3ms 页内 4/6），保持文本/视觉路由正常 |
| 生图模型 image 项 | 无可用生图模型，`gpt/auto` 400 unsupported image model | **`gpt/gpt-image-2.6` image=true**；服务端自检 727,701 bytes / 页内自检 754,562 bytes（均 PNG） |
| OPS 真实生图闭环 | 未通过（只有失败探针） | **隔离库 + 打包页内均 HTTP 200，落盘 JPEG 1254×1254 带 AI 水印，`ai_generated=true`** |
| 打包态认证/首屏/对话 | 已通过（首屏 P50 3758.56ms，TTFT 11251.2ms） | 仍通过（首屏 4203.3ms，TTFT 6788.6ms，RSS 124.27MB，关闭残留 0） |

## 4. 状态更新与仍未验证

- **生图相关状态**：`image_gen` 真实生图链路（网关直连、隔离库产品 API、打包页内产品 API、供应商 image 自检）已实跑通过；`gpt/auto` 不支持 image/tools、`gpt/gpt-image-2.6` 不支持 JSON/流式/工具/视觉，均按真实结果记录。
- **B-08**：`docs/46 §6.2` 的 B-08 是技能系统收口，不是生图项；W12 未重跑 B-08 专属验收，维持既有状态（W11 `TestSkillRealModelAcceptance` 36/36 证据仍有效，不因 W12 改写为全部通过）。
- **仍未验证/外部阻塞**：真实账号/真实平台/真机/正式环境、≥8h 长跑、R01–R05 真实浏览器旅程、AW13 失败旅程修复、B-15 达标复跑、owner 决策项与 RC 冻结/B-11 第二阶段均未触碰。

## 5. 证据清单（本目录）

- `gateway-image-test.json`、`gateway-image-raw.png`、`gateway-models.json`
- `gateway-setup.json`、`gateway-setup.log`
- `ops-image-loop.json`、`ops-image-loop.log`、`ops-generated-cover.jpg`
- `db-image-usage.json`
- `packaged-w12.json`、`packaged-w12.log`、`packaged-real-cover.jpg`、`packaged-works.png`
- `README.md`