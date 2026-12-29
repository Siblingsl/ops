package app

// AI-32（docs/53 §4.26 / docs/52 §4.11、F-51）：后端用户可见入口文案统一为
// 「设置 → AI 接入」并保留「原「模型配置」」括注；错误码、HTTP 状态、响应结构与
// “你的内容没有被改动”语义不变。本测试只锁定文案字符串与错误码/状态字面量，
// 不覆盖选路、重试、备用切换等行为（那些由 AI-05/AI-06 等既有测试守卫）。

import (
	"context"
	"errors"
	"net/http"
	"os"
	"regexp"
	"strings"
	"testing"

	"ops/internal/ai"
)

// TestAIErrorCopyUpstreamHelper 直接构造上游失败，验证映射 helper 的错误码/状态不变，
// 且 ai_key_invalid/ai_rate_limited/ai_timeout/ai_upstream_error 文案保留 F-51 语义。
func TestAIErrorCopyUpstreamHelper(t *testing.T) {
	cases := []struct {
		name       string
		err        error
		wantCode   string
		wantStatus int
		wantEntry  bool // 文案是否必须指向「设置 → AI 接入」
	}{
		{"403密钥失效", &ai.UpstreamError{Status: http.StatusForbidden, Body: `{"error":{"message":"forbidden"}}`}, "ai_key_invalid", http.StatusBadGateway, true},
		{"401密钥失效", &ai.UpstreamError{Status: http.StatusUnauthorized, Body: `{"error":{"message":"unauthorized"}}`}, "ai_key_invalid", http.StatusBadGateway, true},
		{"429限流", &ai.UpstreamError{Status: http.StatusTooManyRequests, Body: `{"error":{"message":"rate limited"}}`}, "ai_rate_limited", http.StatusTooManyRequests, false},
		{"首token超时", errFirstToken, "ai_timeout", http.StatusGatewayTimeout, false},
		{"deadline超时", context.DeadlineExceeded, "ai_timeout", http.StatusGatewayTimeout, false},
		{"其他上游错误", errors.New("connection reset"), "ai_upstream_error", http.StatusBadGateway, true},
		{"500上游错误", &ai.UpstreamError{Status: http.StatusInternalServerError, Body: "boom"}, "ai_upstream_error", http.StatusBadGateway, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ae := upstreamFailureAPIError(tc.err, "测试供应商")
			if ae.Code != tc.wantCode || ae.Status != tc.wantStatus {
				t.Fatalf("错误码/状态变化：want %d/%s，got %d/%s（%s）", tc.wantStatus, tc.wantCode, ae.Status, ae.Code, ae.Message)
			}
			if !strings.Contains(ae.Message, "你的内容没有被改动") {
				t.Fatalf("F-51 语义缺失，文案必须含“你的内容没有被改动”：%q", ae.Message)
			}
			if strings.Contains(ae.Message, "设置 → 模型配置") || strings.Contains(ae.Message, "原有内容没有被改动") {
				t.Fatalf("仍含旧入口/旧措辞：%q", ae.Message)
			}
			if tc.wantEntry && !strings.Contains(ae.Message, "设置 → AI 接入") {
				t.Fatalf("文案未指向「设置 → AI 接入」：%q", ae.Message)
			}
			if !ai32ContainsHan(ae.Message) {
				t.Fatalf("用户可见文案必须为中文：%q", ae.Message)
			}
		})
	}
}

// TestAIErrorCopySourceMessages 用源码扫描锁定 6 个写集文件的新文案精确片段，
// 并确保旧入口主串不再出现（允许“原「模型配置」”括注）。
func TestAIErrorCopySourceMessages(t *testing.T) {
	files := []string{
		"aicore.go",
		"agent_voice.go",
		"agent_continue.go",
		"agent_workflow.go",
		"nextactions.go",
		"cx_profile_check.go",
	}
	src := map[string]string{}
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatalf("读取写集文件 %s 失败：%v", f, err)
		}
		src[f] = string(b)
	}

	// 旧入口/旧措辞不得再作为用户可见主入口（“原「模型配置」”括注不在禁止列）。
	for _, f := range files {
		for _, banned := range []string{
			"设置 → 模型配置",
			"在模型配置中",
			"模型配置中为",
			"模型配置里",
			"检查模型配置后重试",
			"原有内容没有被改动",
		} {
			if strings.Contains(src[f], banned) {
				t.Errorf("%s 仍含旧文案片段 %q", f, banned)
			}
		}
	}

	// 每个文件必须包含的新文案精确片段（只锁字符串，不锁代码结构）。
	required := map[string][]string{
		"aicore.go": {
			`请先到「设置 → AI 接入」的「视觉识图 / 图片识别」设置中添加支持图片输入的模型（原「模型配置」）`,
			`请先到「设置 → AI 接入」添加 AI 服务并设置「写作与对话」模型（原「模型配置」）`,
			`请到「设置 → AI 接入」更新密钥或切换到备用模型。你的内容没有被改动。`,
			`你的内容没有被改动，可以重试，或在「设置 → AI 接入」中设置备用模型（原「模型配置」）。`,
			`请到「设置 → AI 接入」更新密钥。你的内容没有被改动。`,
		},
		"agent_voice.go": {
			`未配置 ASR 供应商路由；请到「设置 → AI 接入」中为 asr 任务指定支持转写的供应商（原「模型配置」）`,
			`未配置 TTS 供应商路由；请到「设置 → AI 接入」中为 tts 任务指定支持合成的供应商（原「模型配置」）`,
			`未配置 realtime 供应商路由；请到「设置 → AI 接入」中为 realtime 任务指定支持实时音频的供应商（原「模型配置」）`,
		},
		"agent_continue.go": {
			`还没有可用的模型，请先到「设置 → AI 接入」中为智能体对话选择模型（原「模型配置」）`,
		},
		"agent_workflow.go": {
			`还没有可用的模型，请先到「设置 → AI 接入」中为智能体对话选择模型（原「模型配置」）`,
		},
		"nextactions.go": {
			`工作区还没有配置模型，请所有者在「设置 → AI 接入」里配置（原「模型配置」）`,
		},
		"cx_profile_check.go": {
			`其他自检输入已保留在当前页面，请检查「设置 → AI 接入」后重试。`,
			`原有自检结果未覆盖。请检查「设置 → AI 接入」后重试。`,
		},
	}
	for f, fragments := range required {
		for _, want := range fragments {
			if !strings.Contains(src[f], want) {
				t.Errorf("%s 缺少新文案片段：\n%s", f, want)
			}
			if !ai32ContainsHan(want) {
				t.Errorf("%s 锁定文案必须含中文：%q", f, want)
			}
		}
	}

	// realtime 缺路由在 ASR/TTS 同文件有两处（建会话与代理建立），均需统一。
	if got := strings.Count(src["agent_voice.go"],
		`未配置 realtime 供应商路由；请到「设置 → AI 接入」中为 realtime 任务指定支持实时音频的供应商（原「模型配置」）`); got != 2 {
		t.Errorf("agent_voice.go realtime 新文案应出现 2 处（会话+代理），实际 %d", got)
	}
}

// TestAIErrorCopyErrorCodesUnchanged 锁定写集内错误码与 HTTP 状态字面量数量，
// 防止文案改造误改错误码/状态（响应结构不在本测试范围，由既有测试守卫）。
func TestAIErrorCopyErrorCodesUnchanged(t *testing.T) {
	wantCounts := map[string]map[string]int{
		"aicore.go": {
			`apiErr(503, "ai_not_configured"`:               2,
			`apiErr(502, "ai_key_invalid"`:                  2,
			`http.StatusTooManyRequests, "ai_rate_limited"`: 1,
			`http.StatusGatewayTimeout, "ai_timeout"`:       1,
			`apiErr(502, "ai_upstream_error"`:               2,
		},
		"agent_voice.go": {
			`apiErr(422, "voice_capability_unsupported"`: 4,
		},
		"agent_continue.go": {
			`apiErr(422, "agent_model_unsupported"`: 2,
		},
		"agent_workflow.go": {
			`apiErr(http.StatusUnprocessableEntity, "agent_model_unsupported"`: 1,
		},
	}
	for f, literals := range wantCounts {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatalf("读取 %s 失败：%v", f, err)
		}
		text := string(b)
		for literal, want := range literals {
			if got := strings.Count(text, literal); got != want {
				t.Errorf("%s 中 %s 出现 %d 次，期望 %d（错误码/状态不得随文案改动）", f, literal, got, want)
			}
		}
	}
}

var ai32HanRe = regexp.MustCompile(`\p{Han}`)

func ai32ContainsHan(s string) bool {
	return ai32HanRe.MatchString(s)
}
