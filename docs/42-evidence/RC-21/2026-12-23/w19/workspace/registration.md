# W19 隔离验收工作区登记

- 环境：本地开发 Docker PostgreSQL `ops-dev-postgres-1`（`127.0.0.1:5440`）
- 隔离库：`ops_w19_acceptance`（通过 `CREATE DATABASE` 新建；迁移版本最新 158；未触碰开发 `ops` 库或任何真实数据）
- 隔离服务：本地临时运行 `127.0.0.1:18079`（mock `127.0.0.1:18091`），仅用于创建/登记验收工作区与成员；已停止，后续可按下列命令重新启动。
- 工作区名称：`W19隔离验收工作区`
- 工作区 ID：`82f265e3-7aac-40ef-921e-380ae6901420`
- 创建者/负责人：`skyeder`（`bf72a533-219f-4bb3-a163-0b5821ee445f`，owner，仅本隔离库本地账号）
- 测试成员 B：`w19_member_b`（`00f6e1dc-3c8d-4382-948a-4426ebd6d373`，editor，active；仅本地测试账号，不关联真实平台/个人数据）
- 本地测试口令（仅隔离库，不是生产密钥）：`skyeder` = `W19LocalAdmin-2026!`；`w19_member_b` = `W19-Local-B-2026!`
- 邀请码登记：`WR3YHFXG`（role=editor，max_uses=1，used_count=1，已消费不可复用，2026-12-30 过期）
- 成员关系核验：`w19_member_b` 登录后 `/api/v1/auth/me` 当前工作区为 `W19隔离验收工作区`；`/api/v1/workspaces/current/members` 返回 skyeder owner + w19_member_b editor 两名 active 成员。原始 DB 输出见 `db-identity.log`。

## 重新启动隔离服务的命令（仅本地验收）

```powershell
cd F:\code\project\OPS\server
$env:OPS_DATABASE_URL='postgres://ops:ops_dev_password@127.0.0.1:5440/ops_w19_acceptance?sslmode=disable'
$env:OPS_DEV='1'
$env:OPS_LISTEN='127.0.0.1:18079'
$env:OPS_MOCK_LISTEN='127.0.0.1:18091'
$env:OPS_DATA_DIR="$env:TEMP\ops_w19_acceptance_data"
$env:OPS_SYSTEM_ADMIN_PASSWORD='W19LocalAdmin-2026!'
go run ./cmd/ops serve
```

## 清理 / 重置

- 仅删除隔离库（不影响开发 `ops` 库）：

```powershell
docker exec ops-dev-postgres-1 psql -U ops -d ops -c "DROP DATABASE ops_w19_acceptance WITH (FORCE)"
```

- 如需保留库仅重置工作区，可在隔离库内删除 `workspace_invite`/`workspace_member` 后重建 `W19隔离验收工作区` 与 `w19_member_b`；不得对 `ops` 库执行。

## 边界

- 本隔离库仅含本地测试账号、默认内置种子与验收工作区；无真实平台账号、无真实密钥、无真实用户数据。
- 本轮未修改真实开发库 `ops` 与任何生产配置。