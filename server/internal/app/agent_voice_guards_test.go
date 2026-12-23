package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
)

// W19 D-03（RC-13 解冻）：TTS / 实时语音本地/mock 可验证守卫。
// 口径：真实供应商 Key / 线上音频链路不在本地验证范围；本批只覆盖可离线验的
// ① 单会话回合上限 ② 既有 ai_limit 日预算闸门接入 ASR/TTS/realtime 凭据签发
// ③ ASR/TTS/realtime 分别记入既有 ai_call 账本（失败也留档）④ 实时会话 30 分钟硬时长上限。
// 复用既有 provider 抽象与账本；不新增路由、不新增迁移、不写真实密钥。

// TestW19D03VoiceTurnLimit：单会话回合达上限后拒绝新回合（重放不受计数影响）。
func TestW19D03VoiceTurnLimit(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "run_control,event_resume,plans,goals,artifacts,voice_dictation")
	conv := w16CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	session := w16CreateSession(t, conv, "dictation")

	orig := voiceMaxTurnsPerSession
	voiceMaxTurnsPerSession = 2
	t.Cleanup(func() { voiceMaxTurnsPerSession = orig })

	for i := 0; i < 2; i++ {
		var resp struct {
			Turn voiceTurnView `json:"turn"`
		}
		env.mustJSON(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
			"purpose": "transcribe", "transcription": "回合文本", "request_id": uuid.NewString(),
		}, &resp)
	}
	// 第 3 个新回合：超限 429 voice_turn_limit。
	env.expectErr(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "transcription": "超限回合", "request_id": uuid.NewString(),
	}, "voice_turn_limit")
	env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+session.ID, map[string]any{"state": "ended"}, nil)
}

// seedVoiceBudgetExceeded 打开日预算闸门并自造一条超限额 ai_call 用量；返回清理函数。
func seedVoiceBudgetExceeded(t *testing.T) func() {
	t.Helper()
	ws := env.me(t).Workspace.ID
	env.mustJSON(t, "PUT", "/api/v1/settings", map[string]any{
		"ai_limit": map[string]any{"enabled": true, "daily_tokens": 1000},
	}, nil)
	if _, err := env.srv.db.Exec(context.Background(), `INSERT INTO ai_call
		(workspace_id, task_type, provider, model, prompt_tokens, completion_tokens, status, created_at)
		VALUES ($1,'topic_suggest','mock','mock-writer',1200,0,'ok',now())`, ws); err != nil {
		t.Fatal(err)
	}
	return func() {
		env.mustJSON(t, "PUT", "/api/v1/settings", map[string]any{
			"ai_limit": map[string]any{"enabled": false, "daily_tokens": 2000000},
		}, nil)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM ai_call WHERE workspace_id=$1 AND task_type='topic_suggest'`, ws)
	}
}

// TestW19D03VoiceQuotaGateASR：预算不足时 ASR 上游调用先被闸门拦截（不凭本机停止播音声称零计费）。
func TestW19D03VoiceQuotaGateASR(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "run_control,event_resume,plans,goals,artifacts,voice_dictation")
	cleanupBudget := seedVoiceBudgetExceeded(t)
	t.Cleanup(cleanupBudget)

	// 上游即使存在也不应被调用（闸门在路由解析之前）。
	hitUpstream := false
	asr := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitUpstream = true
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer asr.Close()
	seedVoiceRoute(t, "asr", asr.URL+"/v1", "asr-test-model")

	conv := w16CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	session := w16CreateSession(t, conv, "dictation")

	env.expectErr(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "request_id": uuid.NewString(),
		"audio_base64":   "ZkFrZGUtYWRpby1ieXRlcw==",
		"audio_filename": "clip.webm",
	}, "ai_quota_exceeded")
	if hitUpstream {
		t.Fatal("预算闸门应在解析上游路由之前拦截，不应触达上游")
	}
	env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+session.ID, map[string]any{"state": "ended"}, nil)
}

// TestW19D03VoiceQuotaGateTTS：预算不足时 TTS 合成先被闸门拦截。
func TestW19D03VoiceQuotaGateTTS(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "run_control,event_resume,plans,goals,artifacts,voice_dictation")
	cleanupBudget := seedVoiceBudgetExceeded(t)
	t.Cleanup(cleanupBudget)

	hitUpstream := false
	tts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitUpstream = true
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer tts.Close()
	seedVoiceRoute(t, "tts", tts.URL+"/v1", "tts-test-model")

	conv := w16CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	session := w16CreateSession(t, conv, "dictation")
	var created struct {
		Turn voiceTurnView `json:"turn"`
	}
	env.mustJSON(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "request_id": uuid.NewString(),
		"transcription": "预算闸门用文本",
	}, &created)

	env.expectErr(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns/"+created.Turn.ID+"/synthesize",
		map[string]any{"voice": "alloy"}, "ai_quota_exceeded")
	if hitUpstream {
		t.Fatal("预算闸门应在解析上游路由之前拦截，不应触达上游")
	}
	env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+session.ID, map[string]any{"state": "ended"}, nil)
}

// TestW19D03VoiceQuotaGateRealtimeToken：预算不足时不签发新 realtime 凭据。
func TestW19D03VoiceQuotaGateRealtimeToken(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "run_control,event_resume,plans,goals,artifacts,voice_realtime")
	cleanupBudget := seedVoiceBudgetExceeded(t)
	t.Cleanup(cleanupBudget)
	seedVoiceRoute(t, "realtime", "http://127.0.0.1:1/v1", "realtime-test-model")

	conv := w16CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	session := w16CreateSession(t, conv, "realtime")

	env.expectErr(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/realtime-token",
		map[string]any{}, "ai_quota_exceeded")
	env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+session.ID, map[string]any{"state": "ended"}, nil)
}

// TestW19D03VoiceLedgerRecordsASRAndTTS：ASR/TTS 成功与失败分别记入既有 ai_call 账本，
// 用量按字符代理记账；commit_realtime 另记 realtime 行（27 §11.4.3/V07）。
func TestW19D03VoiceLedgerRecordsASRAndTTS(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "run_control,event_resume,plans,goals,artifacts,voice_dictation,voice_realtime")

	asrText := "账本核验用转写终稿"
	asr := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"text":"` + asrText + `","duration":3.2}`))
	}))
	defer asr.Close()
	seedVoiceRoute(t, "asr", asr.URL+"/v1", "asr-test-model")

	ttsText := "账本核验用合成文本"
	tts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write([]byte("FAKE-MP3"))
	}))
	defer tts.Close()
	seedVoiceRoute(t, "tts", tts.URL+"/v1", "tts-test-model")

	conv := w16CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	session := w16CreateSession(t, conv, "dictation")

	// ASR 成功入账。
	var asrResp struct {
		Turn voiceTurnView `json:"turn"`
	}
	env.mustJSON(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "request_id": uuid.NewString(),
		"audio_base64":   "ZkFrZGUtYWRpby1ieXRlcw==",
		"audio_filename": "clip.webm",
	}, &asrResp)

	var created struct {
		Turn voiceTurnView `json:"turn"`
	}
	env.mustJSON(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "request_id": uuid.NewString(),
		"transcription": ttsText,
	}, &created)
	st, body := env.do("POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns/"+created.Turn.ID+"/synthesize",
		map[string]any{"voice": "alloy"})
	if st != http.StatusOK {
		t.Fatalf("synthesize 应 200：%d %s", st, body)
	}

	ws := env.me(t).Workspace.ID
	var asrUsage, ttsUsage int
	var asrStatus, ttsStatus string
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT completion_tokens, status FROM ai_call WHERE workspace_id=$1 AND task_type='asr' ORDER BY created_at DESC LIMIT 1`,
		ws).Scan(&asrUsage, &asrStatus); err != nil {
		t.Fatalf("ASR 账本行缺失：%v", err)
	}
	if asrStatus != "ok" || asrUsage != len([]rune(asrText)) {
		t.Fatalf("ASR 账本用量/状态不符：usage=%d status=%q（runes=%d）", asrUsage, asrStatus, len([]rune(asrText)))
	}
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT completion_tokens, status FROM ai_call WHERE workspace_id=$1 AND task_type='tts' ORDER BY created_at DESC LIMIT 1`,
		ws).Scan(&ttsUsage, &ttsStatus); err != nil {
		t.Fatalf("TTS 账本行缺失：%v", err)
	}
	if ttsStatus != "ok" || ttsUsage != len([]rune(ttsText)) {
		t.Fatalf("TTS 账本用量/状态不符：usage=%d status=%q（runes=%d）", ttsUsage, ttsStatus, len([]rune(ttsText)))
	}

	// commit_realtime 记 realtime 行（桌面桥上报时长）。先结束 dictation 会话（一设备一个活动会话）。
	env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+session.ID, map[string]any{"state": "ended"}, nil)
	realtime := w16CreateSession(t, conv, "realtime")
	t.Cleanup(func() {
		env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+realtime.ID, map[string]any{"state": "ended"}, nil)
	})
	var rtResp struct {
		Turn voiceTurnView `json:"turn"`
	}
	env.mustJSON(t, "POST", "/api/v1/agent/voice-sessions/"+realtime.ID+"/turns", map[string]any{
		"purpose": "commit_realtime", "request_id": uuid.NewString(),
		"transcription":     "实时回合",
		"realtime_provider": "realtime-test-provider",
		"realtime_audio_ms": 9876,
	}, &rtResp)
	var rtRows int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM ai_call WHERE workspace_id=$1 AND task_type='realtime' AND context_refs->>'provider'=$2`,
		ws, "realtime-test-provider").Scan(&rtRows); err != nil {
		t.Fatalf("realtime 账本行缺失：%v", err)
	}
	if rtRows != 1 {
		t.Fatalf("realtime 账本行数量不符：%d", rtRows)
	}
}

// TestW19D03VoiceLedgerRecordsTTSFailure：TTS 上游失败也落 failed 账本行。
func TestW19D03VoiceLedgerRecordsTTSFailure(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "run_control,event_resume,plans,goals,artifacts,voice_dictation")
	tts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer tts.Close()
	seedVoiceRoute(t, "tts", tts.URL+"/v1", "tts-test-model")

	conv := w16CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	session := w16CreateSession(t, conv, "dictation")
	var created struct {
		Turn voiceTurnView `json:"turn"`
	}
	env.mustJSON(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "request_id": uuid.NewString(),
		"transcription": "失败入账文本",
	}, &created)
	env.expectErr(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns/"+created.Turn.ID+"/synthesize",
		map[string]any{"voice": "alloy"}, "voice_provider_unavailable")

	ws := env.me(t).Workspace.ID
	var status, errCode string
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT status, COALESCE(error,'') FROM ai_call WHERE workspace_id=$1 AND task_type='tts' ORDER BY created_at DESC LIMIT 1`,
		ws).Scan(&status, &errCode); err != nil {
		t.Fatalf("TTS 失败账本行缺失：%v", err)
	}
	if status != "failed" || errCode != "voice_provider_unavailable" {
		t.Fatalf("TTS 失败账本状态/错误码不符：status=%q error=%q", status, errCode)
	}
	env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+session.ID, map[string]any{"state": "ended"}, nil)
}

// TestW19D03VoiceLedgerRecordsASRFailure：ASR 上游失败也落 failed 账本行（与 TTS 失败同口径）。
func TestW19D03VoiceLedgerRecordsASRFailure(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "run_control,event_resume,plans,goals,artifacts,voice_dictation")
	asr := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"invalid key"}`))
	}))
	defer asr.Close()
	seedVoiceRoute(t, "asr", asr.URL+"/v1", "asr-test-model")

	conv := w16CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	session := w16CreateSession(t, conv, "dictation")

	env.expectErr(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "request_id": uuid.NewString(),
		"audio_base64":   "ZkFrZGUtYWRpby1ieXRlcw==",
		"audio_filename": "clip.webm",
	}, "voice_provider_unavailable")

	ws := env.me(t).Workspace.ID
	var status, errCode string
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT status, COALESCE(error,'') FROM ai_call WHERE workspace_id=$1 AND task_type='asr' ORDER BY created_at DESC LIMIT 1`,
		ws).Scan(&status, &errCode); err != nil {
		t.Fatalf("ASR 失败账本行缺失：%v", err)
	}
	if status != "failed" || errCode != "voice_provider_unavailable" {
		t.Fatalf("ASR 账本状态/错误码不符：status=%q error=%q", status, errCode)
	}
	env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+session.ID, map[string]any{"state": "ended"}, nil)
}

// TestW19D03VoiceTurnLimitReplayStillServes：达到回合上限后，同 request_id 重放仍按幂等返回，
// 不被上限闸门误拒（重放在计数之前短路返回）。
func TestW19D03VoiceTurnLimitReplayStillServes(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "run_control,event_resume,plans,goals,artifacts,voice_dictation")
	conv := w16CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	session := w16CreateSession(t, conv, "dictation")

	orig := voiceMaxTurnsPerSession
	voiceMaxTurnsPerSession = 1
	t.Cleanup(func() { voiceMaxTurnsPerSession = orig })

	requestID := uuid.NewString()
	var first struct {
		Turn voiceTurnView `json:"turn"`
	}
	env.mustJSON(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "transcription": "首回合", "request_id": requestID,
	}, &first)

	// 第 2 个新回合：上限拒绝。
	env.expectErr(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "transcription": "超限回合", "request_id": uuid.NewString(),
	}, "voice_turn_limit")

	// 同 request_id 重放：幂等返回既有回合，不被上限闸门拦截。
	var replay struct {
		Turn     voiceTurnView `json:"turn"`
		Replayed bool          `json:"replayed"`
	}
	env.mustJSON(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/turns", map[string]any{
		"purpose": "transcribe", "transcription": "首回合", "request_id": requestID,
	}, &replay)
	if replay.Turn.ID != first.Turn.ID || !replay.Replayed {
		t.Fatalf("上限后重放应幂等返回既有回合：%+v vs %+v", replay, first)
	}
	env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+session.ID, map[string]any{"state": "ended"}, nil)
}

// TestW19D03RealtimeSessionAgeGuard：实时会话超过 30 分钟硬时长上限后，
// 凭据签发与 WS 代理均拒绝（voice_session_expired）。
func TestW19D03RealtimeSessionAgeGuard(t *testing.T) {
	clearAgentFeatureSettings(t)
	t.Setenv(agentWorkbenchFeatureEnv, "run_control,event_resume,plans,goals,artifacts,voice_realtime")
	seedVoiceRoute(t, "realtime", "http://127.0.0.1:1/v1", "realtime-test-model")

	conv := w16CreateConv(t)
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	session := w16CreateSession(t, conv, "realtime")

	// 模拟会话已存活 1 小时（超过 30 分钟硬上限，27 §11.4.3）。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE agent_voice_session SET created_at = now() - interval '1 hour' WHERE id=$1`, session.ID); err != nil {
		t.Fatal(err)
	}
	env.expectErr(t, "POST", "/api/v1/agent/voice-sessions/"+session.ID+"/realtime-token",
		map[string]any{}, "voice_session_expired")

	// 代理路径：手工播种一个短时令牌快照，模拟已签发但会话超龄。
	token := uuid.NewString() + uuid.NewString()
	if _, err := env.srv.db.Exec(context.Background(), `UPDATE agent_voice_session
		SET route_snapshot = route_snapshot || $2::jsonb WHERE id=$1`, session.ID,
		`{"realtime_token":"`+token+`","realtime_token_exp":"`+time.Now().Add(10*time.Minute).UTC().Format(time.RFC3339)+`"}`); err != nil {
		t.Fatal(err)
	}
	env.expectErr(t, "GET", "/api/v1/agent/voice-sessions/"+session.ID+"/realtime-ws?token="+token, nil, "voice_session_expired")
	env.mustJSON(t, "PATCH", "/api/v1/agent/voice-sessions/"+session.ID, map[string]any{"state": "ended"}, nil)
}
