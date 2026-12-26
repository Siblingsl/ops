package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync/atomic"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// runtimeGatesServer 让既有 agentWorkbenchFeatures()/requireAgentFeature() 调用点
// 在 D-160 后仍读 DB（由 Server 绑定）；未绑定时回退到仅 env（单测依赖关系）。
var runtimeGatesServer atomic.Pointer[Server]

const agentWorkbenchFeatureEnv = "OPS_AGENT_WORKBENCH_FEATURES"

var agentWorkbenchFeatureNames = []string{
	"workbench_ui", "conversation_organize", "context_refs", "skill_requests", "artifacts",
	"run_control", "event_resume", "plans", "goals", "routines", "document_parse",
	// DEV-AI27-04（W04）：浏览器能力开关（27 15.3 提案名），默认关闭。
	"chrome_connect", "browser_workspace",
	// DEV-AI27-13（W13）：个人跨对话记忆（27 15.3 提案名），默认关闭。
	"personal_memories",
	// DEV-AI27-14（W14）：插件/MCP 开关（27 15.3 提案名），默认关闭。
	"plugin_mcp",
	// DEV-AI27-15（W15）：子智能体开关（27 15.3 提案名），默认关闭。
	"subagents",
	// DEV-AI27-16（W16）：双模式语音开关（27 15.3 提案名），默认关闭。
	"voice_dictation", "voice_realtime",
	// DEV-AI27-17（W17）：Windows 电脑控制开关（27 15.3 提案名），默认关闭。
	"computer_use",
	// DEV-DC03-S5（docs/45 §3.5）：安卓/iOS 真实手机连接器开关，默认关闭。
	"device_connector",
	// D-190：38 §16.3 P2 项，默认关闭。
	"operations_directory", "side_chat", "today_ops",
	// REF41 A6/A7：角色 bot 与工作流模板（服务端数据面已核验；默认开）。
	"agent_roles", "workflow_templates",
	// D-245（B-06 接线）：对话共享/导出开关，默认关闭（D-238 口径）。
	"conversation_share",
	// D-246（W4 接线）：多形态内容转换开关，默认关闭（D-242 逐篇确认口径）。
	"content_conversion",
	// D-246（W4 接线）：智能体受限例行任务开关，默认关闭（D-237 第一阶段口径：只读/提案，禁外部写入）。
	"agent_routines",
	// D-246（W4 接线）：外部数据 Provider 自动同步开关，默认关闭（D-236 合规口径：无官方 API/书面授权前保持关闭，仅用 A-02 手动导入）。
	"external_provider_sync",
	// D-250（B-11 / D-237 第二阶段）：显式勾选清单 + 一次性授权 + 逐项审计；首批只读，默认关闭。
	"agent_batch_grant",
	// D-263 / docs/50 §14.1（BW-02）：AI 浏览器三项能力五开关，全部默认关闭（不加入 agentFeatureDefaultOn），
	// flag 读取失败按关闭处理；仅 owner/admin 可切换且需二次确认 + 审计。
	// agent_window_browser_enabled=窗口层总闸；agent_window_batch_approve=开关 A 显式清单/会话信任；
	// agent_window_external_publish=开关 B 外部发布（定时/无人值守永不适用）；
	// agent_browser_mcp_gateway=对外 MCP 网关；agent_window_cdp_expose=受控 CDP 暴露。
	"agent_window_browser_enabled",
	"agent_window_batch_approve",
	"agent_window_external_publish",
	"agent_browser_mcp_gateway",
	"agent_window_cdp_expose",
}

// agentFeatureDefaultOn 是 D-187 已批准的 A 档 11 项：未配置 env / DB 时默认开。
// B 档 5 项与 C 档 3 项保持默认关；依赖前置由 applyAgentFeatureDeps 连带处理。
var agentFeatureDefaultOn = map[string]bool{
	"workbench_ui": true, "conversation_organize": true, "context_refs": true,
	"skill_requests": true, "artifacts": true, "run_control": true,
	"event_resume": true, "plans": true, "goals": true, "routines": true,
	"document_parse": true, "agent_roles": true, "workflow_templates": true,
}

func agentFeaturesFromList(raw string) map[string]bool {
	features := make(map[string]bool, len(agentWorkbenchFeatureNames))
	// 非空列表沿用既有“只开列出的项”语义（单测与应急隔离都依赖它）；空列表按 D-187 A 档默认开。
	explicit := strings.TrimSpace(raw) != ""
	for _, name := range agentWorkbenchFeatureNames {
		features[name] = !explicit && agentFeatureDefaultOn[name]
	}
	for _, name := range strings.Split(raw, ",") {
		name = strings.TrimSpace(name)
		if _, ok := features[name]; ok {
			features[name] = true
		}
	}
	return features
}

func (s *Server) bindRuntimeGates() {
	runtimeGatesServer.Store(s)
}

func agentWorkbenchFeatures() map[string]bool {
	if s := runtimeGatesServer.Load(); s != nil {
		return s.agentWorkbenchFeatures(context.Background())
	}
	return applyAgentFeatureDeps(agentFeaturesFromList(os.Getenv(agentWorkbenchFeatureEnv)))
}

func requireAgentFeature(name string) error {
	if s := runtimeGatesServer.Load(); s != nil {
		return s.requireAgentFeature(context.Background(), name)
	}
	if agentWorkbenchFeatures()[name] {
		return nil
	}
	return apiErr(409, "agent_feature_unavailable", "该工作台功能尚未开放")
}

func (s *Server) requireAgentFeature(ctx context.Context, name string) error {
	if s.agentWorkbenchFeatures(ctx)[name] {
		return nil
	}
	return apiErr(409, "agent_feature_unavailable", "该工作台功能尚未开放")
}

func agentRequestPayloadHash(payload any) (string, error) {
	data, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), nil
}

// claimAgentRequest must run in the same transaction as the operation it protects.
// A replay returns its original resource ID; no request or secret-bearing response is persisted.
func claimAgentRequest(ctx context.Context, tx pgx.Tx, workspaceID, userID uuid.UUID,
	operation string, requestID uuid.UUID, payload any) (*uuid.UUID, error) {
	hash, err := agentRequestPayloadHash(payload)
	if err != nil {
		return nil, err
	}
	key := []any{workspaceID, userID, operation, requestID}
	tag, err := tx.Exec(ctx, `INSERT INTO agent_request
		(workspace_id,user_id,operation,request_id,payload_hash,expires_at)
		VALUES ($1,$2,$3,$4,$5,now()+interval '24 hours')
		ON CONFLICT (workspace_id,user_id,operation,request_id) DO NOTHING`,
		key[0], key[1], key[2], key[3], hash)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 1 {
		return nil, nil
	}
	tag, err = tx.Exec(ctx, `UPDATE agent_request SET payload_hash=$5, resource_id=NULL,
		created_at=now(), expires_at=now()+interval '24 hours'
		WHERE workspace_id=$1 AND user_id=$2 AND operation=$3 AND request_id=$4 AND expires_at<=now()`,
		key[0], key[1], key[2], key[3], hash)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 1 {
		return nil, nil
	}
	resource, err := lookupAgentRequest(ctx, tx, workspaceID, userID, operation, requestID, hash)
	if err == nil && resource == nil {
		return nil, fmt.Errorf("agent request reservation disappeared")
	}
	return resource, err
}

type agentRequestReader interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func lookupAgentRequest(ctx context.Context, reader agentRequestReader, workspaceID, userID uuid.UUID,
	operation string, requestID uuid.UUID, payloadHash string) (*uuid.UUID, error) {
	var existingHash, resourceID string
	err := reader.QueryRow(ctx, `SELECT payload_hash,COALESCE(resource_id::text,'') FROM agent_request
		WHERE workspace_id=$1 AND user_id=$2 AND operation=$3 AND request_id=$4 AND expires_at>now()`,
		workspaceID, userID, operation, requestID).Scan(&existingHash, &resourceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if existingHash != payloadHash {
		return nil, apiErr(409, "agent_request_conflict", "请求编号已用于不同内容，请刷新后重新操作")
	}
	if resourceID == "" {
		return nil, apiErr(409, "agent_request_conflict", "相同请求仍在处理中，请先查询当前状态")
	}
	parsed, err := uuid.Parse(resourceID)
	if err != nil {
		return nil, fmt.Errorf("invalid agent request resource id: %w", err)
	}
	return &parsed, nil
}

func completeAgentRequest(ctx context.Context, tx pgx.Tx, workspaceID, userID uuid.UUID,
	operation string, requestID, resourceID uuid.UUID) error {
	tag, err := tx.Exec(ctx, `UPDATE agent_request SET resource_id=$5
		WHERE workspace_id=$1 AND user_id=$2 AND operation=$3 AND request_id=$4`,
		workspaceID, userID, operation, requestID, resourceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("agent request reservation disappeared")
	}
	return nil
}
