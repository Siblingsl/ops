package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type agentMessageRequestPayload struct {
	Text                string
	AttachmentIDs       []uuid.UUID
	ContextRefs         []agentContextReference
	SkillRequests       []agentSkillRequest
	AccountID           string
	Model               *agentModelRef
	Mode                *string `json:",omitempty"`
	SupersedeQuestionID string  `json:",omitempty"`
	AllowSubagents      bool    `json:",omitempty"`
}

func parseAgentAttachmentIDs(ids []string) ([]uuid.UUID, error) {
	if len(ids) > agentAttachmentsPerMessage {
		return nil, apiErr(422, "agent_attachment_invalid", "每条消息最多 6 个附件")
	}
	var out []uuid.UUID
	seen := map[uuid.UUID]bool{}
	for _, raw := range ids {
		id, err := uuid.Parse(strings.TrimSpace(raw))
		if err != nil || id == uuid.Nil || seen[id] {
			return nil, apiErr(422, "agent_attachment_invalid", "附件编号无效或重复")
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, nil
}

// 回执校验使用首次受理时保存的引用修订与服务端名称，不重新读取已撤权/修订的源资料。
// 仅返回本人当前工作区的既有资源；改变文字、对象、显式修订、账号或模型仍冲突。
func (s *Server) agentMessageReplay(ctx context.Context, conversationID, requestID uuid.UUID,
	req agentRunRequest, attachments []uuid.UUID) (*agentPreparedRun, error) {
	if requestID == uuid.Nil {
		return nil, nil
	}
	var messageID uuid.UUID
	var refsRaw, skillsRaw []byte
	err := s.db.QueryRow(ctx, `SELECT m.id,m.context_refs,m.skill_requests FROM agent_request q
		JOIN agent_message m ON m.id=q.resource_id AND m.conversation_id=$3
		WHERE q.workspace_id=$1 AND q.user_id=$2 AND q.operation=$4 AND q.request_id=$5 AND q.expires_at>now()`,
		ident(ctx).WorkspaceID, ident(ctx).UserID, conversationID, "conversation.message:"+conversationID.String(), requestID).
		Scan(&messageID, &refsRaw, &skillsRaw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var refs []agentContextReference
	var skills []agentSkillRequest
	if err := json.Unmarshal(refsRaw, &refs); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(skillsRaw, &skills); err != nil {
		return nil, err
	}
	for i, ref := range req.ContextRefs {
		if ref.Scope == "" {
			req.ContextRefs[i].Scope = "turn"
		}
		for _, saved := range refs {
			if ref.Type == saved.Type && ref.ID == saved.ID {
				req.ContextRefs[i].Name = saved.Name
				if ref.Revision == "" {
					req.ContextRefs[i].Revision = saved.Revision
				}
			}
		}
	}
	for i, skill := range req.SkillRequests {
		for _, saved := range skills {
			if skill.SkillID == saved.SkillID && agentSameUUID(skill.WorkID, saved.WorkID) {
				req.SkillRequests[i].Name = saved.Name
			}
		}
	}
	payload := agentMessageRequestPayload{strings.TrimSpace(req.Text), attachments, req.ContextRefs, req.SkillRequests, strings.TrimSpace(req.AccountID), req.Model, req.Mode, strings.TrimSpace(req.SupersedeQuestionID), req.AllowSubagents}
	hash, err := agentRequestPayloadHash(payload)
	if err != nil {
		return nil, err
	}
	if _, err := lookupAgentRequest(ctx, s.db, ident(ctx).WorkspaceID, ident(ctx).UserID,
		"conversation.message:"+conversationID.String(), requestID, hash); err != nil {
		return nil, err
	}
	if req.ProtocolVersion != 2 {
		return &agentPreparedRun{MessageID: &messageID, Replayed: true}, nil
	}
	runID, after, found, err := s.existingAgentRunRequest(ctx, conversationID, "message", &agentRunProtocolRequest{requestID, payload})
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, apiErr(409, "agent_request_conflict", "原请求缺少运行记录，请刷新后检查消息状态")
	}
	return &agentPreparedRun{State: &agentRunState{RunID: runID, StartEventSeq: after + 1}, MessageID: &messageID, Replayed: true}, nil
}

// regenerate 的请求体只有协议与幂等编号，重放不得用后来追加的用户消息重新定义原请求。
func (s *Server) agentRegenerateReplay(ctx context.Context, conversationID, requestID uuid.UUID) (*agentPreparedRun, error) {
	var runID uuid.UUID
	var seq int64
	err := s.db.QueryRow(ctx, `SELECT r.id,coalesce((SELECT min(event_seq) FROM agent_event
		WHERE conversation_id=$1 AND run_id=r.id AND type='run.started'),0)
		FROM agent_run r WHERE conversation_id=$1 AND trigger='regenerate' AND request_id=$2`, conversationID, requestID).Scan(&runID, &seq)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	messageID, err := agentRunMessageID(ctx, s.db, conversationID, runID)
	if err != nil {
		return nil, err
	}
	return &agentPreparedRun{State: &agentRunState{RunID: runID, StartEventSeq: seq}, MessageID: messageID, Replayed: true}, nil
}

type agentPreparedRun struct {
	State     *agentRunState
	MessageID *uuid.UUID
	Replayed  bool
}

// agentRejectExhaustedGoalBudgetTx 在通用并发闸门（agent_run_busy / agent_limit_reached）之前，
// 先判定同对话任务目标预算是否已耗尽，保证预算拒绝稳定返回 agent_goal_budget_reached（429）。
// 目标快照变化、waiting_user 有待办等待、预算仍充足等情况交回 agentStartRunTx 统一判定，避免改变既有错误优先级。
func (s *Server) agentRejectExhaustedGoalBudgetTx(ctx context.Context, tx pgx.Tx, c *agentConversation, model agentModelRef, trigger string) error {
	if trigger == "compact" || trigger == "routine" || !agentWorkbenchFeatures()["goals"] {
		return nil
	}
	var status string
	var accountID, providerID uuid.UUID
	var goalModel string
	var runBudget, secondsBudget, usedRuns, usedSeconds, usedTokens int
	var tokenBudget *int
	err := tx.QueryRow(ctx, `SELECT status,account_id,model_provider_id,model,run_budget,seconds_budget,token_budget,used_runs,used_seconds,used_tokens
		FROM agent_goal WHERE conversation_id=$1 AND status IN ('active','waiting_user','budget_limited')`, c.ID).
		Scan(&status, &accountID, &providerID, &goalModel, &runBudget, &secondsBudget, &tokenBudget, &usedRuns, &usedSeconds, &usedTokens)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if status == "budget_limited" {
		return apiErr(429, "agent_goal_budget_reached", "任务目标预算已用尽，请先提高预算并显式恢复后再继续")
	}
	if !agentSameUUID(c.AccountID, &accountID) || !agentSameUUID(&model.ProviderID, &providerID) || model.Model != goalModel {
		return nil
	}
	exhausted := usedRuns >= runBudget || usedSeconds >= secondsBudget || tokenBudget != nil && usedTokens >= *tokenBudget
	if !exhausted {
		return nil
	}
	if status == "waiting_user" {
		var pending bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM agent_action WHERE conversation_id=$1 AND status IN ('pending','needs_input','executing'))
			OR EXISTS(SELECT 1 FROM agent_question WHERE conversation_id=$1 AND status='pending' AND expires_at>now())
			OR EXISTS(SELECT 1 FROM agent_input WHERE conversation_id=$1 AND status IN ('pending','needs_review'))`, c.ID).Scan(&pending); err != nil {
			return err
		}
		if pending {
			return nil
		}
	}
	return apiErr(429, "agent_goal_budget_reached", "任务目标预算已达到，请编辑目标预算后再继续")
}

// agentPrepareRun 串行化受理；模型调用在提交后仍由原 agentRun 循环执行。
// 所有入口统一采用用户→会话的锁序，消息、结果报告、请求回执及 queued run 同时提交。
func (s *Server) agentPrepareRun(ctx context.Context, original, selected *agentConversation, trigger string,
	protocol *agentRunProtocolRequest,
	input func(pgx.Tx, *agentConversation) (*uuid.UUID, bool, error)) (*agentPreparedRun, error) {
	model, err := s.agentRunModel(ctx, selected)
	if err != nil {
		return nil, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	var owner uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT id FROM app_user WHERE id=$1 FOR NO KEY UPDATE`, ident(ctx).UserID).Scan(&owner); err != nil {
		return nil, err
	}
	c, err := scanAgentConversation(tx.QueryRow(ctx, `SELECT `+agentConversationCols+` FROM agent_conversation c
		WHERE c.id=$1 AND c.workspace_id=$2 AND c.user_id=$3 FOR UPDATE`, original.ID, ident(ctx).WorkspaceID, owner))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	c.Mode = agentEffectiveMode(c.Mode, ident(ctx).Role)
	if err := agentCheckConversationWritable(c); err != nil {
		return nil, err
	}
	if protocol != nil {
		runID, after, found, err := existingAgentRunRequestWith(ctx, tx, c.ID, trigger, protocol)
		if err != nil {
			return nil, err
		}
		if found {
			messageID, err := agentRunMessageID(ctx, tx, c.ID, runID)
			if err != nil {
				return nil, err
			}
			return &agentPreparedRun{State: &agentRunState{RunID: runID, StartEventSeq: after + 1}, MessageID: messageID, Replayed: true}, nil
		}
	}
	if !agentSameUUID(c.AccountID, original.AccountID) || !agentSameUUID(c.ModelProviderID, original.ModelProviderID) || c.Model != original.Model || c.Mode != original.Mode {
		return nil, apiErr(409, "agent_revision_conflict", "对话账号或模型已变化，请刷新后重试")
	}
	// DEV-A13：先给"组内仍有子任务在跑"更具体的 409（否则会被笼统的 agent_run_busy 抢先）。
	if err := s.checkDelegationAdoptionReady(ctx, tx, c.ID, trigger); err != nil {
		return nil, err
	}
	// W7（E-19 并发预算回归）：目标预算耗尽必须先于通用并发闸门判定；否则并发消息撞上
	// 已受理 run 尚未结束时会被 409 agent_run_busy 抢先，掩盖 agent_goal_budget_reached。
	if err := s.agentRejectExhaustedGoalBudgetTx(ctx, tx, c, model, trigger); err != nil {
		return nil, err
	}
	if err := agentCheckRunLimitsWith(ctx, tx, c.ID, owner); err != nil {
		return nil, err
	}
	questionResolution := trigger == "answer"
	if trigger == "message" && protocol != nil {
		if payload, err := json.Marshal(protocol.Payload); err == nil {
			var request struct {
				SupersedeQuestionID string `json:"SupersedeQuestionID"`
			}
			if json.Unmarshal(payload, &request) == nil && request.SupersedeQuestionID != "" {
				questionResolution = true
			}
		}
	}
	if !questionResolution {
		var queued bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM agent_input WHERE conversation_id=$1 AND kind='queue'
			AND status IN ('pending','needs_review'))`, c.ID).Scan(&queued); err != nil {
			return nil, err
		}
		if queued {
			return nil, apiErr(409, "agent_input_queue_pending", "已有排队输入，请等待队列，或先将该输入移回草稿")
		}
	}
	if trigger != "message" && trigger != "plan_accept" && trigger != "answer" {
		var pendingQuestion bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM agent_question WHERE conversation_id=$1
			AND status='pending' AND expires_at>now())`, c.ID).Scan(&pendingQuestion); err != nil {
			return nil, err
		}
		if pendingQuestion {
			return nil, apiErr(409, "agent_question_pending", "请先回答待办问题，或用新消息明确替代问题")
		}
	}
	if !agentSameUUID(c.AccountID, selected.AccountID) {
		var pending bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM agent_action WHERE conversation_id=$1
			AND status IN ('pending','needs_input','executing'))`, c.ID).Scan(&pending); err != nil {
			return nil, err
		}
		if pending {
			return nil, apiErr(409, "agent_action_state_invalid", "请先处理操作卡片，或新建对话后切换账号")
		}
	}
	c.AccountID, c.ModelProviderID, c.Model = selected.AccountID, selected.ModelProviderID, selected.Model
	c.Mode = agentEffectiveMode(selected.Mode, ident(ctx).Role)
	if _, err := tx.Exec(ctx, `UPDATE agent_conversation SET
		revision=revision+CASE WHEN account_id IS DISTINCT FROM $2 OR model_provider_id IS DISTINCT FROM $3 OR model IS DISTINCT FROM $4 OR mode IS DISTINCT FROM $5 THEN 1 ELSE 0 END,
		account_id=$2,model_provider_id=$3,model=$4,mode=$5 WHERE id=$1`,
		c.ID, c.AccountID, c.ModelProviderID, c.Model, c.Mode); err != nil {
		return nil, err
	}
	messageID, replay, err := input(tx, c)
	if err != nil {
		return nil, err
	}
	if replay {
		return &agentPreparedRun{MessageID: messageID, Replayed: true}, nil
	}
	requestID, payload := uuid.Nil, any(nil)
	if protocol != nil {
		requestID, payload = protocol.RequestID, protocol.Payload
	}
	st, err := s.agentStartRunTx(ctx, tx, trigger, c, model, requestID, payload, messageID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &agentPreparedRun{State: st, MessageID: messageID}, nil
}

func agentSameUUID(a, b *uuid.UUID) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

func agentCheckRunLimitsWith(ctx context.Context, reader agentRequestReader, conversationID, userID uuid.UUID) error {
	var active, executing bool
	var total int
	if err := reader.QueryRow(ctx, `SELECT
		EXISTS (SELECT 1 FROM agent_run WHERE conversation_id=$1 AND status IN ('queued','running')),
		EXISTS (SELECT 1 FROM agent_action WHERE conversation_id=$1 AND status='executing'),
		(SELECT count(*) FROM agent_run WHERE user_id=$2 AND status IN ('queued','running'))`, conversationID, userID).
		Scan(&active, &executing, &total); err != nil {
		return err
	}
	if active || executing {
		return apiErr(409, "agent_run_busy", "这个对话有运行或操作卡片正在执行，请等待结束")
	}
	if total >= agentMaxRunsPerUser {
		return apiErr(429, "agent_limit_reached", "同时运行的任务太多，请等待其中一次结束")
	}
	return nil
}

func agentRunMessageID(ctx context.Context, reader agentRequestReader, conversationID, runID uuid.UUID) (*uuid.UUID, error) {
	var id *uuid.UUID
	err := reader.QueryRow(ctx, `SELECT COALESCE(
		(SELECT NULLIF(payload->>'message_id','')::uuid FROM agent_event WHERE conversation_id=$1 AND run_id=$2 AND type='run.started' LIMIT 1),
		(SELECT id FROM agent_message WHERE conversation_id=$1 AND run_id=$2 AND role='user' ORDER BY seq DESC LIMIT 1))`,
		conversationID, runID).Scan(&id)
	return id, err
}

func writeAgentPreparedReplay(w http.ResponseWriter, conversationID uuid.UUID, prepared *agentPreparedRun) error {
	if prepared.State == nil {
		return ok(w, map[string]any{"status": "replayed", "message_id": prepared.MessageID})
	}
	after := prepared.State.StartEventSeq
	if after > 0 {
		after--
	}
	writeAgentRunAccepted(w, conversationID, prepared.State.RunID, prepared.MessageID, after)
	return nil
}
