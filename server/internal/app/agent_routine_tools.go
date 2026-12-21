package app

import (
	"context"
	"regexp"
	"strings"

	"github.com/google/uuid"
)

// B-10 / UB-10-2（D-237 第一阶段）：受限例行任务的工具投影安全边界。
// 红线：例行任务上下文只允许只读（R）与生成建议（G，不写业务数据）工具；
// 任何写入 / 发布 / 外发类工具（W/H/X）一律拒绝并落审计 tool_denied；
// 不做定时外部写入，不做无人值守发布。
// 本文件只读引用既有工具目录（agentTool），不修改共享工具注册表。

// agentRoutineDenyNameRe 是第二层防御：目录外 / 动态工具名命中明显的写、发布、外发动词即拒绝。
var agentRoutineDenyNameRe = regexp.MustCompile(`(?i)(publish|submit|send|post|push|export|delete|remove|revoke|approve|confirm|sync|create|update|patch|grant|invite|merge|restore|trash)`)

// agentRoutineToolRef 是投影后给例行任务上下文使用的工具只读描述。
type agentRoutineToolRef struct {
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Domain string `json:"domain"`
}

// agentRoutineDenial 记录一次被拒绝的工具调用 / 登记，供审计落库。
type agentRoutineDenial struct {
	Tool   string `json:"tool"`
	Reason string `json:"reason"`
}

// agentRoutineAllowedKind 判定工具是否属于例行任务白名单（只读 + 生成建议）。
func agentRoutineAllowedKind(t *AgentTool) bool {
	return t.Kind == toolR || t.Kind == toolG
}

// projectAgentRoutineTools 把登记的 allowed_tools 投影为安全子集；
// 返回投影与被拒绝条目。拒绝条目必须写入运行审计 tool_denied，不得静默丢弃。
func (s *Server) projectAgentRoutineTools(ctx context.Context, allowed []string) (projection []agentRoutineToolRef, denied []agentRoutineDenial) {
	seen := map[string]bool{}
	for _, raw := range allowed {
		name := strings.TrimSpace(raw)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		t := agentTool(name)
		if t == nil {
			denied = append(denied, agentRoutineDenial{Tool: name, Reason: "unknown_tool"})
			continue
		}
		if t.Mutating() {
			denied = append(denied, agentRoutineDenial{Tool: name, Reason: "mutating_tool"})
			continue
		}
		if !agentRoutineAllowedKind(t) {
			denied = append(denied, agentRoutineDenial{Tool: name, Reason: "kind_not_allowed"})
			continue
		}
		if agentRoutineDenyNameRe.MatchString(name) {
			denied = append(denied, agentRoutineDenial{Tool: name, Reason: "deny_name"})
			continue
		}
		projection = append(projection, agentRoutineToolRef{Name: t.Name, Kind: string(t.Kind), Domain: t.Domain})
	}
	return projection, denied
}

// validateAgentRoutineTools 在创建 / 更新时校验白名单；存在被拒绝工具即返回校验错误，
// 调用方不得把被拒绝条目写入 allowed_tools。
func validateAgentRoutineTools(allowed []string) ([]string, error) {
	projection, denied := agentRoutineProjectStatic(allowed)
	if len(denied) > 0 {
		return nil, validation("包含例行任务禁止的工具：" + strings.Join(deniedToolNames(denied), "、"))
	}
	names := make([]string, 0, len(projection))
	for _, ref := range projection {
		names = append(names, ref.Name)
	}
	return names, nil
}

// agentRoutineProjectStatic 不依赖 Server 实例的投影，供校验与测试复用。
func agentRoutineProjectStatic(allowed []string) ([]agentRoutineToolRef, []agentRoutineDenial) {
	var srv Server
	return srv.projectAgentRoutineTools(context.Background(), allowed)
}

func deniedToolNames(denied []agentRoutineDenial) []string {
	names := make([]string, 0, len(denied))
	for _, d := range denied {
		names = append(names, d.Tool)
	}
	return names
}

// agentRoutineAuditEntry 是写入 run.audit 的结构化记录。
type agentRoutineAuditEntry struct {
	Event          string                `json:"event"`
	OwnerUserID    uuid.UUID             `json:"owner_user_id,omitempty"`
	OwnerRole      string                `json:"owner_role,omitempty"`
	PermissionOK   bool                  `json:"permission_rechecked"`
	Projection     []agentRoutineToolRef `json:"projection,omitempty"`
	ToolDenied     []agentRoutineDenial  `json:"tool_denied,omitempty"`
	Budget         map[string]any        `json:"budget,omitempty"`
	MaxDurationSec *int                  `json:"max_duration_sec,omitempty"`
	Attempt        int                   `json:"attempt,omitempty"`
	Note           string                `json:"note,omitempty"`
}
