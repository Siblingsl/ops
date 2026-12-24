# W24-E-07 小红书 profile 真实采集

- 验收日期：2026-12-24（Asia/Shanghai）
- 环境：隔离库 `ops_w19_acceptance`、隔离工作区 `W19隔离验收工作区`（`82f265e3-7aac-40ef-921e-380ae6901420`）、隔离 API `http://127.0.0.1:18079`；隔离桌面端 userData `%TEMP%\ops_w24_desktop_userdata`。
- 账号：测试账号 `W24小红书验收账号`（`5dc0fe90-0524-417e-ac80-6950e780acd5`），连接 `f1b2ee87-e48b-42dc-9544-92f1a47beb3a`（active/ready），设备 `0f1131be-aa1c-4dd6-916c-d6b9ef0960b7`。
- 登录态来源：复用本机已有小红书 Chrome 登录态（profile slot `43666a4d-68db-4336-af09-475058f6126f`，源 profile 目录只读取使用，未删除）；未现场要求用户扫码/MFA。未输出 cookie/token/密码。

## 结论

- **真实 profile 采集成功**：`platform_account_snapshot` 存在最终 revision 2 快照（`adapter_version=xhs-1`，`mapping_version=1`，`observed_at=2026-12-24 03:10:21.651Z`，API 返回 `2026-12-24T11:10:21.651+08:00`），对应 `account_sync` operation `42abb79b-7a78-485d-9d5c-75fa6f348354` 的 profile 阶段（run `0a87ac73-0c53-47b9-b71c-e21dd94b51cc` `succeeded`，q=0/w=0/r=1，receipts=2）。
- 字段核对（脱敏）：

| 字段 | 值（脱敏） | field_state |
|---|---|---|
| display_name | `造***`（真实昵称已脱敏） | present |
| public_account_id | `5472***084`（真实小红书号已掩码） | present |
| avatar_ref | 存在；宿主 `sns-avatar-qc.xhscdn.com`，路径已脱敏 | present |
| remote_account_type | `creator` | present |
| bio | `null` | unknown |
| verified_type | `null` | unknown |

- `GET /api/v1/accounts/{id}/platform-profile` 返回 `state=available` 且携带完整 snapshot；详见 `profile-snapshot-redacted.json`。
- 首次真实 profile 采集（早前 run `b0f0e042-6f0c-4c04-85a2-cdd68509fa7d`）在修复桌面端 `runXhsProfileStage` 缺少 `await` 后成功，revision 1；本轮 account_sync 的 profile 阶段将其刷新为 revision 2。两次均为真实平台结果，不含 stub/mock 数据。
- 微信 profile：**保持 stub，未伪造、未验**（本次只对真实小红书账号验收）。

## 执行与核对

1. `account_sync` operation `42abb79b-...` 最终 `succeeded / stage=complete`，coverage 中 profile 阶段 `state=complete`。
2. 隔离库查询：`platform_account_snapshot` 中该账号仅 1 行，字段如 `report` 与 `profile-snapshot-redacted.json` 所示；`source_run_id=0a87ac73-0c53-47b9-b71c-e21dd94b51cc`。
3. UI 侧通过隔离 Electron 打开账号/平台页触发同步与查看 profile；页面展示的昵称/号与 API 返回一致（截图未原样归档，避免泄露真实昵称/头像；仅保留脱敏 JSON）。
4. 失败/未登录降级路径：本轮真实账号登录态有效，未触发未登录/失效分支，**该项未在真实账号上验**；由既有单测/mock 覆盖，未伪称已验证。

## 证据文件

- `profile-snapshot-redacted.json`：真实 profile API 返回（昵称、公开号、头像路径已脱敏；仅保留字段状态与宿主）。
- 关联的本轮 C-09 报告：`../c09/report.md`（profile 阶段 run、修复说明、预算证据）。

## 未验 / 边界

- 真实账号未登录/401 时的 profile 降级：**未验**（未主动破坏本机真实登录态）。
- 微信 profile：**未验 / 保持 stub**。
- 不记录完整头像 URL、完整昵称、完整公开账号 ID；原始未脱敏页面截图不归档。