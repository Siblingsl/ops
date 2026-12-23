-- W21 E-17（承接 W20 E-17 权限守卫）：邀请码角色 DB 层收紧为 editor/viewer。
-- 背景：00002 建表 CHECK 含 owner、00004 放宽仍含 owner；API 创建/补丁/消费端与工具目录守卫
-- 已在 W20 闭环。本迁移把 DB CHECK 同步收紧，补齐纵深防御最后一层。
-- 口径：
--  1. 仅收紧 workspace_invite.role；workspace_member.role 保持 owner/editor/viewer 不变，
--     合法所有者成员不受影响、不删不改任何成员数据。
--  2. 严格约束以 NOT VALID 落地：不回溯校验历史存量 owner 邀请行（避免升级因旧数据失败）；
--     PostgreSQL 对 NOT VALID CHECK 仍会校验新写入/更新的行镜像（已实测：owner 写入被拒、
--     editor/viewer 写入放行）。
--  3. 历史 owner 邀请行不在本迁移删除或改写；其任何后续 UPDATE 仍会命中严格约束而被拒，
--     须由 owner 另行处置（撤销/清理或回填 viewer）后择机 VALIDATE CONSTRAINT。

-- +goose Up
ALTER TABLE workspace_invite DROP CONSTRAINT IF EXISTS workspace_invite_role_check;
ALTER TABLE workspace_invite ADD CONSTRAINT workspace_invite_role_check
  CHECK (role IN ('editor','viewer')) NOT VALID;

-- +goose Down
-- 恢复 00159 之前的宽松枚举（owner/editor/viewer）；不删除任何邀请数据。
ALTER TABLE workspace_invite DROP CONSTRAINT IF EXISTS workspace_invite_role_check;
ALTER TABLE workspace_invite ADD CONSTRAINT workspace_invite_role_check
  CHECK (role IN ('owner','editor','viewer'));
