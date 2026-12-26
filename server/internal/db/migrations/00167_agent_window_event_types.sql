-- BW-13（docs/50 §6.3、docs/51）：AI 浏览器窗口域四个 SSE 事件类型登记。
-- 现有 SSE 端点复用 agent_event 表；未登记前 agent_event_type_check（23514）会拒绝写入，
-- 窗口步骤/状态/接管/记忆刷新事件会静默丢失（同 00108/00110 踩坑记录）。
-- 只扩展类型白名单，不改表结构与旧事件语义。

-- +goose Up
ALTER TABLE agent_event DROP CONSTRAINT agent_event_type_check;
ALTER TABLE agent_event ADD CONSTRAINT agent_event_type_check CHECK (type IN (
    'run.started','run.stage','run.ended','message.delta','message.snapshot','message.saved',
    'tool.started','tool.ended','input.created','input.updated','input.consumed',
    'question.created','question.resolved','plan.updated','goal.updated','action.updated',
    'artifact.created','context.updated','conversation.updated',
    'browser.connection_changed','browser.scope_requested','browser.control_changed',
    'browser.command_requested','browser.command_started','browser.command_finished','browser.evidence_created',
    'browser.handoff_requested',
    'computer.command_requested','computer.command_started','computer.command_finished',
    'computer.target_changed','computer.approval_invalidated','computer.handoff_requested',
    'delegation.created','delegation.state_changed','delegation.cancel_requested',
    'delegation.budget_increased','delegation.adoption_released',
    'delegation.group_adopted','delegation.group_waiting_user',
    'mcp.call_requested',
    'agent_window_step','agent_window_status','agent_window_takeover_requested','agent_window_memory_updated'));

-- +goose Down
DELETE FROM agent_event WHERE type IN (
    'agent_window_step','agent_window_status','agent_window_takeover_requested','agent_window_memory_updated');
ALTER TABLE agent_event DROP CONSTRAINT agent_event_type_check;
ALTER TABLE agent_event ADD CONSTRAINT agent_event_type_check CHECK (type IN (
    'run.started','run.stage','run.ended','message.delta','message.snapshot','message.saved',
    'tool.started','tool.ended','input.created','input.updated','input.consumed',
    'question.created','question.resolved','plan.updated','goal.updated','action.updated',
    'artifact.created','context.updated','conversation.updated',
    'browser.connection_changed','browser.scope_requested','browser.control_changed',
    'browser.command_requested','browser.command_started','browser.command_finished','browser.evidence_created',
    'browser.handoff_requested',
    'computer.command_requested','computer.command_started','computer.command_finished',
    'computer.target_changed','computer.approval_invalidated','computer.handoff_requested',
    'delegation.created','delegation.state_changed','delegation.cancel_requested',
    'delegation.budget_increased','delegation.adoption_released',
    'delegation.group_adopted','delegation.group_waiting_user',
    'mcp.call_requested'));