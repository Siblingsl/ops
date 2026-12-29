package app

// AI-05（docs/53 §4.5；docs/52 §1.6.2/§4.5/§4.6 第 1 条/§4.7 S-02/§5.2 A05/§5.4）：
// 服务端路由继承口径统一测试。
//
// 本文件分两层锁定：
//  1. TestAIRouteInheritanceServerKeys：resolveServerRouteTier 必须使用的候选 key 序列
//     （aiInheritanceKeys 是唯一 key 生成逻辑，服务器/桌面共用）；
//  2. TestAIRouteInheritanceServerResolver：真实 PostgreSQL 下的 resolver 行为，
//     重点锁定 Q9=A 的 P-14 修复——image_gen/embedding 缺专属路由时不得回落 default，
//     以及 image_alt→metric_screenshot 的错误分支文案/错误码保持不变。
//
// 注意：本文件只新增测试，不修改任何既有测试；备用切换/重试/预算/熔断链路不在本测试范围。

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// TestAIRouteInheritanceServerKeys 锁定服务器选路候选键序列（docs/52 §4.6 第 1 条）。
func TestAIRouteInheritanceServerKeys(t *testing.T) {
	cases := []struct {
		name     string
		taskType string
		tier     string
		want     []string
	}{
		// 普通任务：[tier?, task, default]，覆盖 economy/quality/空/standard（standard 不是档位）。
		{"普通任务-空档位", "outline", "", []string{"outline", "default"}},
		{"普通任务-economy", "outline", "economy", []string{"tier_economy", "outline", "default"}},
		{"普通任务-quality", "outline", "quality", []string{"tier_quality", "outline", "default"}},
		{"普通任务-standard不覆盖", "outline", "standard", []string{"outline", "default"}},
		{"普通任务-显式任务先于default", "title", "economy", []string{"tier_economy", "title", "default"}},

		// daily_brief：现行调用固定 Tier:"economy"（brief.go）；空 tier 仍为 [daily_brief, default]。
		{"daily_brief-economy", "daily_brief", "economy", []string{"tier_economy", "daily_brief", "default"}},
		{"daily_brief-空tier", "daily_brief", "", []string{"daily_brief", "default"}},

		// agent_chat 不吃个人档位（16 文档 §7.3 第 4 项），即使带 economy/quality 也不插 tier 键。
		{"agent_chat-空档位", "agent_chat", "", []string{"agent_chat", "default"}},
		{"agent_chat-economy", "agent_chat", "economy", []string{"agent_chat", "default"}},
		{"agent_chat-quality", "agent_chat", "quality", []string{"agent_chat", "default"}},

		// 语音能力：任何档位都只查自身键，永不回落 default。
		{"asr-空档位", "asr", "", []string{"asr"}},
		{"asr-economy", "asr", "economy", []string{"asr"}},
		{"tts-quality", "tts", "quality", []string{"tts"}},
		{"realtime-economy", "realtime", "economy", []string{"realtime"}},

		// Q9=A / P-14：image_gen/embedding 仅自身键，任何档位都不回落 default 或 tier 键。
		{"image_gen-空档位", "image_gen", "", []string{"image_gen"}},
		{"image_gen-economy", "image_gen", "economy", []string{"image_gen"}},
		{"image_gen-quality", "image_gen", "quality", []string{"image_gen"}},
		{"embedding-空档位", "embedding", "", []string{"embedding"}},
		{"embedding-economy", "embedding", "economy", []string{"embedding"}},

		// 别名：image_alt 只解析到 metric_screenshot，不吃档位、不回落 default。
		{"image_alt-空档位", "image_alt", "", []string{"metric_screenshot"}},
		{"image_alt-economy", "image_alt", "economy", []string{"metric_screenshot"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := aiInheritanceKeys(tc.taskType, tc.tier)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("aiInheritanceKeys(%q, %q) = %v, want %v", tc.taskType, tc.tier, got, tc.want)
			}
		})
	}

	// 特殊能力/别名在任意档位下都不得出现 default 键（F-23 等红线）。
	for _, taskType := range []string{"asr", "tts", "realtime", "image_gen", "embedding", "image_alt"} {
		for _, tier := range []string{"", "economy", "quality", "standard"} {
			for _, key := range aiInheritanceKeys(taskType, tier) {
				if key == "default" {
					t.Fatalf("%s 在 tier=%q 时不得回落 default：%v", taskType, tier, aiInheritanceKeys(taskType, tier))
				}
			}
		}
	}
}

// ai05RouteSnap 保存一个 workspace 内某任务路由的最小可恢复快照（与 TestAG02 同口径）。
type ai05RouteSnap struct {
	exists   bool
	provider uuid.UUID
	model    string
}

func ai05SnapshotRoute(t *testing.T, ctx context.Context, ws uuid.UUID, taskType string) ai05RouteSnap {
	t.Helper()
	var snap ai05RouteSnap
	err := env.srv.db.QueryRow(ctx,
		`SELECT provider_id, model FROM model_route WHERE workspace_id=$1 AND task_type=$2`,
		ws, taskType).Scan(&snap.provider, &snap.model)
	if errors.Is(err, pgx.ErrNoRows) {
		return snap
	}
	if err != nil {
		t.Fatalf("snapshot route %s: %v", taskType, err)
	}
	snap.exists = true
	return snap
}

func (s ai05RouteSnap) restore(t *testing.T, ctx context.Context, ws uuid.UUID, taskType string) {
	t.Helper()
	if s.exists {
		if _, err := env.srv.db.Exec(ctx, `INSERT INTO model_route (workspace_id, task_type, provider_id, model)
			VALUES ($1,$2,$3,$4)
			ON CONFLICT (workspace_id, task_type) DO UPDATE SET provider_id=excluded.provider_id, model=excluded.model`,
			ws, taskType, s.provider, s.model); err != nil {
			t.Errorf("restore route %s: %v", taskType, err)
		}
		return
	}
	if _, err := env.srv.db.Exec(ctx,
		`DELETE FROM model_route WHERE workspace_id=$1 AND task_type=$2`, ws, taskType); err != nil {
		t.Errorf("delete route %s: %v", taskType, err)
	}
}

func ai05SetRoute(t *testing.T, ctx context.Context, ws, providerID uuid.UUID, taskType, model string) {
	t.Helper()
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO model_route (workspace_id, task_type, provider_id, model)
		VALUES ($1,$2,$3,$4)
		ON CONFLICT (workspace_id, task_type) DO UPDATE SET provider_id=excluded.provider_id, model=excluded.model`,
		ws, taskType, providerID, model); err != nil {
		t.Fatalf("set route %s=%s: %v", taskType, model, err)
	}
}

func ai05DeleteRoute(t *testing.T, ctx context.Context, ws uuid.UUID, taskType string) {
	t.Helper()
	if _, err := env.srv.db.Exec(ctx,
		`DELETE FROM model_route WHERE workspace_id=$1 AND task_type=$2`, ws, taskType); err != nil {
		t.Fatalf("delete route %s: %v", taskType, err)
	}
}

func ai05AssertNotConfigured(t *testing.T, err error, wantMessage string) {
	t.Helper()
	if err == nil {
		t.Fatalf("期望 ai_not_configured 错误，实际解析成功")
	}
	var ae *APIError
	if !errors.As(err, &ae) {
		t.Fatalf("期望 *APIError，实际 %T: %v", err, err)
	}
	if ae.Status != 503 || ae.Code != "ai_not_configured" {
		t.Fatalf("期望 503 ai_not_configured，实际 %d %s：%v", ae.Status, ae.Code, ae.Message)
	}
	if wantMessage != "" && ae.Message != wantMessage {
		t.Fatalf("错误文案被改变：\n got %q\nwant %q", ae.Message, wantMessage)
	}
}

// TestAIRouteInheritanceServerResolver 在真实测试库上验证 resolveServerRouteTier 的选路结果，
// 含 Q9=A 的 P-14 红→绿用例（image_gen/embedding 缺行时不得借 default/tier 行成功解析）。
func TestAIRouteInheritanceServerResolver(t *testing.T) {
	ctx := context.Background()
	var ws, providerID uuid.UUID
	if err := env.srv.db.QueryRow(ctx,
		`SELECT id FROM workspace ORDER BY created_at LIMIT 1`).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.db.QueryRow(ctx, `SELECT p.id FROM model_provider p
		WHERE p.workspace_id=$1 AND p.execution_location='server' AND p.status='active'
		ORDER BY p.created_at LIMIT 1`, ws).Scan(&providerID); err != nil {
		t.Fatalf("缺少可用 server provider：%v", err)
	}
	jctx := context.WithValue(ctx, ctxMember, &identity{WorkspaceID: ws})

	// 统一快照/恢复本测试触碰的全部路由键，避免污染同进程其他用例。
	touched := []string{
		"default", "title", "tier_economy", "agent_chat",
		"asr", "tts", "realtime", "image_gen", "embedding", "metric_screenshot",
	}
	snaps := map[string]ai05RouteSnap{}
	for _, taskType := range touched {
		snaps[taskType] = ai05SnapshotRoute(t, ctx, ws, taskType)
	}
	t.Cleanup(func() {
		for _, taskType := range touched {
			snaps[taskType].restore(t, ctx, ws, taskType)
		}
	})

	resolve := func(taskType, tier string) (*route, error) {
		return env.srv.resolveServerRouteTier(jctx, taskType, tier)
	}

	t.Run("普通任务显式优先并由default兜底", func(t *testing.T) {
		ai05SetRoute(t, ctx, ws, providerID, "default", "mock-writer")
		ai05SetRoute(t, ctx, ws, providerID, "title", "mock-fast")

		rt, err := resolve("title", "")
		if err != nil {
			t.Fatalf("title 显式路由应命中：%v", err)
		}
		if rt.Model != "mock-fast" {
			t.Fatalf("显式 title 行应优先于 default，得到 %s", rt.Model)
		}

		ai05DeleteRoute(t, ctx, ws, "title")
		rt, err = resolve("title", "")
		if err != nil {
			t.Fatalf("缺 title 行时应回落 default：%v", err)
		}
		if rt.Model != "mock-writer" {
			t.Fatalf("default 兜底应返回 mock-writer，得到 %s", rt.Model)
		}
	})

	t.Run("economy档位覆盖而standard不覆盖", func(t *testing.T) {
		ai05SetRoute(t, ctx, ws, providerID, "default", "mock-writer")
		ai05SetRoute(t, ctx, ws, providerID, "title", "mock-embed")
		ai05SetRoute(t, ctx, ws, providerID, "tier_economy", "mock-fast")

		rt, err := resolve("title", "economy")
		if err != nil {
			t.Fatalf("economy 档位应命中 tier_economy：%v", err)
		}
		if rt.Model != "mock-fast" {
			t.Fatalf("economy 档位覆盖应返回 mock-fast，得到 %s", rt.Model)
		}

		rt, err = resolve("title", "standard")
		if err != nil {
			t.Fatalf("standard 不是档位，应走 title 行：%v", err)
		}
		if rt.Model != "mock-embed" {
			t.Fatalf("standard 不应插入 tier 键，得到 %s", rt.Model)
		}

		ai05DeleteRoute(t, ctx, ws, "tier_economy")
		rt, err = resolve("title", "economy")
		if err != nil {
			t.Fatalf("tier 行缺失时应继续查 title/default：%v", err)
		}
		if rt.Model != "mock-embed" {
			t.Fatalf("tier 缺失后应命中 title 行 mock-embed，得到 %s", rt.Model)
		}
	})

	t.Run("agent_chat不吃economy档位", func(t *testing.T) {
		ai05SetRoute(t, ctx, ws, providerID, "agent_chat", "mock-writer")
		ai05SetRoute(t, ctx, ws, providerID, "tier_economy", "mock-fast")

		rt, err := resolve("agent_chat", "economy")
		if err != nil {
			t.Fatalf("agent_chat 解析失败：%v", err)
		}
		if rt.Model != "mock-writer" {
			t.Fatalf("经济档不应覆盖 agent_chat，得到 %s", rt.Model)
		}
	})

	t.Run("asr_tts_realtime永不回落default", func(t *testing.T) {
		ai05SetRoute(t, ctx, ws, providerID, "default", "mock-writer")
		for _, taskType := range []string{"asr", "tts", "realtime"} {
			ai05DeleteRoute(t, ctx, ws, taskType)
			for _, tier := range []string{"", "economy"} {
				rt, err := resolve(taskType, tier)
				if err == nil {
					t.Fatalf("%s tier=%q 缺专属路由时不得回落 default，却解析到 %s", taskType, tier, rt.Model)
				}
				ai05AssertNotConfigured(t, err, "")
			}
		}
	})

	t.Run("P14_image_gen_embedding永不回落default", func(t *testing.T) {
		// 同时存在 default 与 tier_economy 行：旧实现缺 image_gen/embedding 分支时
		// 会按 [task,default] 或 [tier_xxx,task,default] 错误命中 chat 模型（Q9=A 修复）。
		ai05SetRoute(t, ctx, ws, providerID, "default", "mock-writer")
		ai05SetRoute(t, ctx, ws, providerID, "tier_economy", "mock-fast")
		ai05DeleteRoute(t, ctx, ws, "image_gen")
		ai05DeleteRoute(t, ctx, ws, "embedding")

		for _, taskType := range []string{"image_gen", "embedding"} {
			for _, tier := range []string{"", "economy", "quality"} {
				rt, err := resolve(taskType, tier)
				if err == nil {
					t.Fatalf("P-14：%s tier=%q 缺专属路由时不得回落 default/tier，却解析到 %s",
						taskType, tier, rt.Model)
				}
				ai05AssertNotConfigured(t, err, "")
			}
		}

		// 显式专属行存在时仍正常命中自身键；即使带 economy 档位也不得被 tier 键抢走。
		ai05SetRoute(t, ctx, ws, providerID, "image_gen", "mock-embed")
		rt, err := resolve("image_gen", "economy")
		if err != nil {
			t.Fatalf("image_gen 专属行应可解析：%v", err)
		}
		if rt.Model != "mock-embed" {
			t.Fatalf("image_gen economy 应只查自身键，得到 %s", rt.Model)
		}

		ai05SetRoute(t, ctx, ws, providerID, "embedding", "mock-embed")
		rt, err = resolve("embedding", "quality")
		if err != nil {
			t.Fatalf("embedding 专属行应可解析：%v", err)
		}
		if rt.Model != "mock-embed" {
			t.Fatalf("embedding quality 应只查自身键，得到 %s", rt.Model)
		}
	})

	t.Run("image_alt解析metric_screenshot且缺配置文案不变", func(t *testing.T) {
		ai05SetRoute(t, ctx, ws, providerID, "default", "mock-writer")
		ai05SetRoute(t, ctx, ws, providerID, "metric_screenshot", "mock-fast")

		rt, err := resolve("image_alt", "")
		if err != nil {
			t.Fatalf("image_alt 应解析到 metric_screenshot：%v", err)
		}
		if rt.Model != "mock-fast" {
			t.Fatalf("image_alt 应命中 metric_screenshot 行，得到 %s", rt.Model)
		}
		rt, err = resolve("image_alt", "economy")
		if err != nil || rt.Model != "mock-fast" {
			t.Fatalf("image_alt 不吃档位：rt=%+v err=%v", rt, err)
		}

		ai05DeleteRoute(t, ctx, ws, "metric_screenshot")
		_, err = resolve("image_alt", "")
		// 错误码 503 ai_not_configured 与专属中文提示必须保持不变（文案归 AI-32，本任务不改）。
		ai05AssertNotConfigured(t, err, "请先到「设置 → AI 接入」的「视觉识图 / 图片识别」设置中添加支持图片输入的模型（原「模型配置」）")
	})
}
