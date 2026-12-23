-- W22 B-11（D-250.15 第二阶段切片）：本地确定性汇总动作接入授权白名单。
-- 背景：00158 仅放行 action_type='readonly'；本切片在不放宽红线的前提下，把 CHECK 扩展为
-- ('readonly','summary')。summary 为本地确定性汇总：仅从本地库（work / platform_account /
-- work_section，工作区隔离、deleted_at IS NULL）计算稳定摘要，不调用模型、不联网、不写业务表。
--
-- expand-contract 与回滚口径：
--   - Up（expand）：先删除 00158 匿名 CHECK（auto 名 agent_batch_grant_action_type_check），
--     再落地命名 CHECK（readonly/summary）；00158 文件本身不改。
--   - Down（contract）：若 agent_batch_grant 存在 action_type='summary' 的行，拒绝破坏性
--     回滚（保留数据、前滚修复）；无 summary 行时恢复原 CHECK（仅 readonly）。
--   - 审计表 agent_batch_grant_item_audit.action_type 本就无 CHECK 约束，无需变更；
--     summary 与 readonly 均落逐项审计。
--   - 本迁移不新增路由 / 不新增 agent 工具 / 不开放写入类或外部发布；flag agent_batch_grant 默认关不变。

-- +goose Up
-- +goose StatementBegin
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
  WHERE conrelid = 'agent_batch_grant'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) = 'CHECK (action_type IN (''readonly''))';
  IF c IS NOT NULL THEN
    EXECUTE format('ALTER TABLE agent_batch_grant DROP CONSTRAINT %I', c);
  END IF;
END $$;
-- +goose StatementEnd

ALTER TABLE agent_batch_grant DROP CONSTRAINT IF EXISTS agent_batch_grant_action_type_check;
ALTER TABLE agent_batch_grant ADD CONSTRAINT agent_batch_grant_action_type_check
  CHECK (action_type IN ('readonly','summary'));

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_batch_grant WHERE action_type = 'summary') THEN
    RAISE EXCEPTION 'agent_batch_grant 存在 summary 授权行，拒绝破坏性回滚；请保留数据并前滚修复';
  END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE agent_batch_grant DROP CONSTRAINT IF EXISTS agent_batch_grant_action_type_check;
ALTER TABLE agent_batch_grant ADD CONSTRAINT agent_batch_grant_action_type_check
  CHECK (action_type IN ('readonly'));
