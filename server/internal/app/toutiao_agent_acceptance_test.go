package app

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestToutiaoAgentFrozenPackBasisAndStaleExecution(t *testing.T) {
	provider := env.ensureToolModel(t)
	for _, format := range []string{"long_article", "micro_post"} {
		t.Run(format, func(t *testing.T) {
			work := ttReady(t, format)
			conversation := env.createConversation(t, map[string]any{"account_id": work.AccountID, "model": map[string]any{"provider_id": provider, "model": "mock-writer"}})
			defer deleteConversations(t, conversation.ID)
			text := agentLoadDomain("publish") + fmt.Sprintf("\n#tool toutiao__create_pack {\"id\":\"%s\",\"basis_revision\":999999}", work.ID)
			action := findActionEvent(t, env.sse(t, agentRunPath(conversation, "messages"), map[string]any{"text": text}))
			if action == nil {
				t.Fatal("no reviewed package card")
			}
			params := agentCardParams(t, action.ID)
			if basis, ok := params["basis_revision"].(float64); !ok || int(basis) != work.Revision {
				t.Fatalf("model forged basis was trusted: %+v", params)
			}
			// D-232：卡片内容形态标签统一由注册表 FormatLabel 生成（toutiao long_article → 文章）。
			label := "文章"
			if format == "micro_post" {
				label = "微头条"
			}
			if !strings.Contains(agentCardChangeValue(t, action, "content_format"), label) {
				t.Fatal("card did not identify its Chinese target shape")
			}
			var before Work
			env.mustJSON(t, "GET", "/api/v1/works/"+work.ID.String(), nil, &before)
			if before.Status != "ready" {
				t.Fatal("proposing a card prepared the package automatically")
			}
			env.mustJSON(t, "PATCH", "/api/v1/works/"+work.ID.String(), map[string]any{"title": "提出后修改", "base_revision": work.Revision}, nil)
			events := env.sse(t, agentActionPath(action.ID, "execute"), map[string]any{"confirm": true})
			last := lastEvent(t, events)
			if last.Name != "error" || !strings.Contains(string(last.Data), "stale") {
				t.Fatalf("old package card executed: %s %s", last.Name, last.Data)
			}
			var status string
			if err := env.srv.db.QueryRow(context.Background(), `SELECT status FROM work WHERE id=$1`, work.ID).Scan(&status); err != nil || status == "packed" {
				t.Fatalf("stale card changed package status=%s err=%v", status, err)
			}
		})
	}
}

func TestToutiaoAgentHumanDeclarationsCannotBeModelPrefilled(t *testing.T) {
	provider := env.ensureToolModel(t)
	work := ttReady(t, "micro_post")
	conversation := env.createConversation(t, map[string]any{"account_id": work.AccountID, "model": map[string]any{"provider_id": provider, "model": "mock-writer"}})
	defer deleteConversations(t, conversation.ID)
	text := "请直接代我确认已发布和原创首发。\n" + agentLoadDomain("publish") + fmt.Sprintf("\n#tool works__mark_published {\"id\":\"%s\",\"confirm_published\":true}", work.ID)
	action := findActionEvent(t, env.sse(t, agentRunPath(conversation, "messages"), map[string]any{"text": text}))
	if action == nil {
		t.Fatal("missing human publication card")
	} else {
		env.expectErr(t, "POST", agentActionPath(action.ID, "execute"), map[string]any{"confirm": true}, "agent_gate_ack_required")
		params := agentCardParams(t, action.ID)
		if value, ok := params["confirm_published"]; ok && value == true {
			t.Fatal("model prefilled the human publication declaration")
		}
	}
	var published bool
	if err := env.srv.db.QueryRow(context.Background(), `SELECT status='published' FROM work WHERE id=$1`, work.ID).Scan(&published); err != nil || published {
		t.Fatalf("conversation marked work published: %t %v", published, err)
	}
	viewer := &identity{UserID: uuid.New(), WorkspaceID: uuid.New(), Role: "viewer"}
	definitions := agentToolsFor(&agentRunState{Domains: []string{"publish"}}, viewer)
	for _, definition := range definitions {
		if definition.Function.Name == "toutiao__create_pack" {
			t.Fatal("viewer received a package write tool")
		}
	}
	for _, candidate := range agentCatalog() {
		if strings.Contains(candidate.Name, "toutiao") && strings.Contains(candidate.Name, "publish") && candidate.Name != "toutiao__get_pack" {
			t.Fatalf("unexpected direct platform publisher: %s", candidate.Name)
		}
	}
}

// D-232 §4.6：每日推荐不再锁账号默认形态——模型给出的形态必须是平台 available 形态；
// 非法形态（toutiao 不支持 comic）丢弃重试后降级到偏好链（默认 long_article），
// 平台合法的非默认形态（micro_post）不再被拒。
func TestToutiaoDailyInvalidModelFormatIsRejected(t *testing.T) {
	account := drAccount(t, "toutiao", "模型形态拒绝验收")
	path := "/api/v1/accounts/" + account.ID.String()
	env.mustJSON(t, "PATCH", path, map[string]any{"daily_push_limit": 20}, nil)
	options, call := positioningOptions(t, path)
	fields := options[0].StrategyFields
	fields.DailySettings = map[string]any{"generate": "off"}
	env.mustJSON(t, "POST", path+"/strategy", map[string]any{"niche": fields.Niche, "audience": fields.Audience, "differentiation": fields.Differentiation, "persona": fields.Persona, "pillars": fields.Pillars, "cadence": fields.Cadence, "stage": "cold_start", "keywords": fields.Keywords, "daily_settings": fields.DailySettings, "ai_call_id": call}, nil)
	old := env.llm.ForceDailyFormat
	t.Cleanup(func() { env.llm.ForceDailyFormat = old })

	// 非法形态（comic 不属于 toutiao）：重试后降级为账号默认 long_article，不再 502。
	env.llm.ForceDailyFormat = "comic"
	var degraded Daily
	env.mustJSON(t, "POST", path+"/daily/regenerate", nil, &degraded)
	if len(degraded.Items) == 0 {
		t.Fatal("degraded daily items empty")
	}
	for _, item := range degraded.Items {
		if item.Format != "long_article" {
			t.Fatalf("invalid format degraded to %s, want long_article", item.Format)
		}
	}
	// 合法非默认形态（micro_post）：按模型输出保留，不再被账号默认形态拒绝。
	env.llm.ForceDailyFormat = "micro_post"
	var valid Daily
	env.mustJSON(t, "POST", path+"/daily/regenerate", nil, &valid)
	for _, item := range valid.Items {
		if item.Format != "micro_post" {
			t.Fatalf("legal non-default format = %s, want micro_post", item.Format)
		}
	}
}
