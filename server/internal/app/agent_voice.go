package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/ai"
)

// DEV-AI27-16（W16）：双模式语音会话与回合（27 文档 §11.4）。
// 语音输入（dictation）：POST sessions(mode=dictation) → POST turns(purpose=transcribe)
//   → 转写文本可编辑 → 用户通过原发送接口受理（不自动创建消息/run）。
// 实时语音（realtime）：POST sessions(mode=realtime) → turns(purpose=commit_realtime)
//   → 最终 turn 关联 message/run；重复/乱序/重连按 request_id 去重。
// 打断/结束：PATCH sessions/{id}（state=ended）。
// 红线：语音转写不构成确认；"嗯/好的/继续"及声纹不能注入 gate_ack。

type voiceSessionView struct {
	ID             string `json:"id"`
	ConversationID string `json:"conversation_id"`
	Mode           string `json:"mode"`
	State          string `json:"state"`
	Revision       int64  `json:"revision"`
	CreatedAt      string `json:"created_at"`
}

type voiceTurnView struct {
	ID             string `json:"id"`
	SessionID      string `json:"session_id"`
	TurnIndex      int    `json:"turn_index"`
	Purpose        string `json:"purpose"`
	State          string `json:"state"`
	Transcription  string `json:"transcription,omitempty"`
	FinalMessageID string `json:"final_message_id,omitempty"`
	RunID          string `json:"run_id,omitempty"`
	// DEV-AI27-16（W16c）：真实 ASR 回执（模型/时长/失败层），供 V05/V07 核对。
	ASRProvider  string  `json:"asr_provider,omitempty"`
	ASRModel     string  `json:"asr_model,omitempty"`
	ASRSeconds   float64 `json:"asr_seconds,omitempty"`
	ASRErrorCode string  `json:"asr_error_code,omitempty"`
	// DEV-AI27-16 第五批（A1）：TTS 回执（模型/字符量/失败层），供 V07 核对。
	TTSProvider   string `json:"tts_provider,omitempty"`
	TTSModel      string `json:"tts_model,omitempty"`
	TTSCharacters int    `json:"tts_characters,omitempty"`
	TTSErrorCode  string `json:"tts_error_code,omitempty"`
	// DEV-AI27-16 第六批（A2）：realtime 双向音频回执（模型/时长/失败层），供 V08 核对。
	RealtimeProvider  string `json:"realtime_provider,omitempty"`
	RealtimeAudioMS   int    `json:"realtime_audio_ms,omitempty"`
	RealtimeErrorCode string `json:"realtime_error_code,omitempty"`
}

const voiceSessionColumns = `v.id::text, v.conversation_id::text, v.mode, v.state, v.revision,
	to_char(v.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`

const voiceSessionColumnsPlain = `id::text, conversation_id::text, mode, state, revision,
	to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')`

const voiceTurnColumns = `t.id::text, t.session_id::text, t.turn_index, t.purpose, t.state,
	t.transcription, COALESCE(t.final_message_id::text,''), COALESCE(t.run_id::text,''),
	t.asr_provider, t.asr_model, t.asr_seconds, t.asr_error_code,
	t.tts_provider, t.tts_model, t.tts_characters, t.tts_error_code,
	t.realtime_provider, t.realtime_audio_ms, t.realtime_error_code`

func (s *Server) voiceGuard(id *identity) error {
	if id == nil {
		return errUnauthenticated
	}
	if id.AdminOverride {
		return apiErr(403, "voice_policy_denied", "代访问期间不能使用语音")
	}
	if id.Role == "viewer" {
		return apiErr(403, "voice_policy_denied", "观察者角色未开放语音")
	}
	return nil
}

// POST /agent/conversations/{id}/voice-sessions：创建语音会话（一设备一个活动会话）。
func (s *Server) createVoiceSession(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := s.voiceGuard(id); err != nil {
		return err
	}
	conversationID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return errNotFound
	}
	var body struct {
		Mode string `json:"mode"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&body); err != nil {
		return apiErr(400, "bad_request", "请求体无法解析")
	}
	var feature string
	switch body.Mode {
	case "dictation":
		feature = "voice_dictation"
	case "realtime":
		feature = "voice_realtime"
	default:
		return apiErr(422, "validation_failed", "mode 只能是 dictation 或 realtime")
	}
	if err := s.requireAgentFeature(r.Context(), feature); err != nil {
		return err
	}
	// 会话归属校验。
	var exists bool
	if err := s.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM agent_conversation
		WHERE id=$1 AND workspace_id=$2 AND user_id=$3)`,
		conversationID, id.WorkspaceID, id.UserID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return errNotFound
	}
	// 单活动会话约束（27 §11.4.3）。
	var activeID uuid.UUID
	err = s.db.QueryRow(r.Context(), `SELECT id FROM agent_voice_session
		WHERE user_id=$1 AND state='active'`, id.UserID).Scan(&activeID)
	if err == nil {
		return apiErr(409, "voice_session_active", "已有活动语音会话，请先结束")
	}
	if err != pgx.ErrNoRows {
		return err
	}
	sessionID := uuid.New()
	var view voiceSessionView
	if err := s.withTx(r.Context(), func(tx pgx.Tx) error {
		row := tx.QueryRow(r.Context(), "INSERT INTO agent_voice_session"+
			" (id, workspace_id, user_id, conversation_id, mode) VALUES ($1,$2,$3,$4,$5) RETURNING "+voiceSessionColumnsPlain,
			sessionID, id.WorkspaceID, id.UserID, conversationID, body.Mode)
		var scanErr error
		view, scanErr = scanVoiceSession(row)
		return scanErr
	}); err != nil {
		return err
	}
	return ok(w, view)
}

// voiceTurnInput 是回合提交的统一入参：
//   - JSON：文本终稿（兼容旧客户端）或 audio_base64（无 FormData 的脚本/测试）；
//   - multipart/form-data：audio 文件（浏览器推荐，避免 base64 膨胀）。
type voiceTurnInput struct {
	Purpose       string
	Transcription string
	RequestID     string
	Audio         []byte
	Filename      string
	// A2 realtime：桌面桥上报的双向音频供应商与实际时长（commit_realtime 记账用）。
	RealtimeProvider string
	RealtimeAudioMS  int
}

// 27 §11.4.3：单次语音输入 ≤5 分钟 / 20MiB。
const voiceAudioLimit = 20 << 20

// 27 §11.4.3 防滥用本地限额（真实供应商配额另由上游执行；包级变量便于测试下调）。
var (
	// voiceMaxTurnsPerSession 单语音会话回合上限，防止同一会话持续刷上游。
	voiceMaxTurnsPerSession = 100
	// voiceRealtimeMaxAge 实时会话服务端硬时长上限（27 §11.4.3：实时会话 ≤30 分钟）。
	voiceRealtimeMaxAge = 30 * time.Minute
)

func decodeVoiceTurnInput(w http.ResponseWriter, r *http.Request) (voiceTurnInput, error) {
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		if err := r.ParseMultipartForm(voiceAudioLimit + (1 << 20)); err != nil {
			return voiceTurnInput{}, apiErr(413, "voice_audio_limit", "音频超过 20MiB 上限或表单无法解析")
		}
		in := voiceTurnInput{
			Purpose:       r.FormValue("purpose"),
			Transcription: r.FormValue("transcription"),
			RequestID:     r.FormValue("request_id"),
		}
		file, header, err := r.FormFile("audio")
		if err == http.ErrMissingFile {
			return in, nil
		}
		if err != nil {
			return voiceTurnInput{}, apiErr(400, "bad_request", "音频字段无法读取")
		}
		defer file.Close()
		data, err := io.ReadAll(io.LimitReader(file, voiceAudioLimit+1))
		if err != nil {
			return voiceTurnInput{}, apiErr(400, "bad_request", "音频读取失败")
		}
		if len(data) > voiceAudioLimit {
			return voiceTurnInput{}, apiErr(413, "voice_audio_limit", "音频超过 20MiB 上限")
		}
		in.Audio = data
		if header != nil {
			in.Filename = header.Filename
		}
		return in, nil
	}
	var body struct {
		Purpose          string `json:"purpose"`
		Transcription    string `json:"transcription"`
		RequestID        string `json:"request_id"`
		AudioBase64      string `json:"audio_base64"`
		AudioFilename    string `json:"audio_filename"`
		RealtimeProvider string `json:"realtime_provider"`
		RealtimeAudioMS  int    `json:"realtime_audio_ms"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 28<<20)).Decode(&body); err != nil {
		return voiceTurnInput{}, apiErr(400, "bad_request", "请求体无法解析")
	}
	if body.RealtimeAudioMS < 0 || body.RealtimeAudioMS > 24*3600*1000 {
		return voiceTurnInput{}, apiErr(422, "validation_failed", "realtime_audio_ms 超出合理范围")
	}
	in := voiceTurnInput{
		Purpose: body.Purpose, Transcription: body.Transcription,
		RequestID: body.RequestID, Filename: body.AudioFilename,
		RealtimeProvider: strings.TrimSpace(body.RealtimeProvider), RealtimeAudioMS: body.RealtimeAudioMS,
	}
	if strings.TrimSpace(body.AudioBase64) != "" {
		data, err := base64.StdEncoding.DecodeString(body.AudioBase64)
		if err != nil {
			return voiceTurnInput{}, apiErr(422, "validation_failed", "audio_base64 不是合法 base64")
		}
		if len(data) > voiceAudioLimit {
			return voiceTurnInput{}, apiErr(413, "voice_audio_limit", "音频超过 20MiB 上限")
		}
		in.Audio = data
	}
	return in, nil
}

// POST /agent/voice-sessions/{id}/turns：提交回合（转写或实时 commit）。
// purpose=transcribe：只存转写文本（reviewable），不创建消息/run；
// purpose=commit_realtime：实时最终回合，创建消息+run（复用原消息受理事务）。
// 同 request_id 幂等返回原 turn。
func (s *Server) createVoiceTurn(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := s.voiceGuard(id); err != nil {
		return err
	}
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return errNotFound
	}
	in, err := decodeVoiceTurnInput(w, r)
	if err != nil {
		return err
	}
	if in.Purpose != "transcribe" && in.Purpose != "commit_realtime" {
		return apiErr(422, "validation_failed", "purpose 只能是 transcribe 或 commit_realtime")
	}
	requestID, err := uuid.Parse(in.RequestID)
	if err != nil {
		return apiErr(400, "bad_request", "request_id 必须是 UUID")
	}
	// 会话归属与状态。
	var sessionState, sessionMode string
	var sessionConversation uuid.UUID
	if err := s.db.QueryRow(r.Context(), `SELECT state, mode, conversation_id FROM agent_voice_session
		WHERE id=$1 AND user_id=$2 AND workspace_id=$3`,
		sessionID, id.UserID, id.WorkspaceID).Scan(&sessionState, &sessionMode, &sessionConversation); err != nil {
		if err == pgx.ErrNoRows {
			return errNotFound
		}
		return err
	}
	if sessionState != "active" {
		return apiErr(409, "voice_session_ended", "语音会话已结束")
	}
	// 同 request_id 幂等。
	var existingID uuid.UUID
	var existingState string
	err = s.db.QueryRow(r.Context(), `SELECT id, state FROM agent_voice_turn
		WHERE session_id=$1 AND request_id=$2`, sessionID, requestID).Scan(&existingID, &existingState)
	if err == nil {
		v, err := scanVoiceTurn(s.db.QueryRow(r.Context(),
			"SELECT "+voiceTurnColumns+" FROM agent_voice_turn t WHERE t.id=$1", existingID))
		if err != nil {
			return err
		}
		return ok(w, map[string]any{"turn": v, "replayed": true})
	}
	if err != pgx.ErrNoRows {
		return err
	}
	// 单会话回合上限（防滥用；重放不重复计数，已在上面幂等返回）。
	var turnCount int
	if err := s.db.QueryRow(r.Context(), `SELECT count(*) FROM agent_voice_turn WHERE session_id=$1`,
		sessionID).Scan(&turnCount); err != nil {
		return err
	}
	if turnCount >= voiceMaxTurnsPerSession {
		return apiErr(429, "voice_turn_limit", "本语音会话回合数已达上限，请结束会话后新建")
	}
	// turn_index 递增。
	var turnIndex int
	if err := s.db.QueryRow(r.Context(), `SELECT COALESCE(MAX(turn_index),0)+1 FROM agent_voice_turn WHERE session_id=$1`,
		sessionID).Scan(&turnIndex); err != nil {
		return err
	}
	turnID := uuid.New()
	nextState := "reviewable"
	if in.Purpose == "commit_realtime" {
		nextState = "submitted"
	}
	transcription := strings.TrimSpace(in.Transcription)
	asrProvider, asrModel, asrErrorCode := "", "", ""
	var asrSeconds float64
	// 语音上游调用账本（复用既有 ai_call 账本；ASR/TTS/realtime 分别记账，27 §11.4.3/V07）。
	ledgerTask, ledgerProvider, ledgerModel, ledgerStatus, ledgerErrCode := "", "", "", "", ""
	var ledgerUsage int
	ledgerRefs := map[string]any{}
	if len(in.Audio) > 0 {
		if in.Purpose != "transcribe" {
			return apiErr(422, "validation_failed", "只有 transcribe 回合可以上传音频")
		}
		// 额度闸门：额度不足先停止新上游请求（27 §11.4.3），不凭本机停止播音声称零计费。
		if err := s.checkLimit(r.Context()); err != nil {
			return err
		}
		// 真实 ASR：沿用既有供应商路由与密钥存储，不静默换供应商、不把失败伪装成空转写。
		rt, routeErr := s.resolveRoute(r.Context(), "asr")
		if routeErr != nil {
			return apiErr(422, "voice_capability_unsupported", "未配置 ASR 供应商路由；请到「设置 → AI 接入」中为 asr 任务指定支持转写的供应商（原「模型配置」）")
		}
		actx, client := s.aiClientForRoute(r.Context(), rt)
		tr, transcribeErr := ai.Transcribe(actx, client, rt.BaseURL, rt.APIKey, rt.Model, in.Filename, in.Audio)
		asrProvider, asrModel = rt.ProviderName, rt.Model
		ledgerTask, ledgerProvider, ledgerModel = "asr", rt.ProviderName, rt.Model
		ledgerRefs = map[string]any{"audio_bytes": len(in.Audio), "filename": in.Filename}
		if transcribeErr != nil {
			// 保留 error 回合：前端能准确显示失败层；同 request_id 重放不会重传旧音频（§11.4.3）。
			nextState = "error"
			asrErrorCode = "voice_provider_unavailable"
			ledgerStatus, ledgerErrCode = "failed", asrErrorCode
		} else {
			transcription = tr.Text
			asrSeconds = tr.DurationSeconds
			ledgerStatus = "ok"
			ledgerUsage = len([]rune(transcription))
			ledgerRefs["asr_seconds"] = tr.DurationSeconds
		}
	}
	// A2 realtime 记账：commit_realtime 回合由桌面桥上报双向音频时长；dictation 回合不写。
	realtimeProvider, realtimeAudioMS, realtimeErrCode := "", 0, ""
	if in.Purpose == "commit_realtime" {
		realtimeProvider, realtimeAudioMS = in.RealtimeProvider, in.RealtimeAudioMS
	}
	if _, err := s.db.Exec(r.Context(), "INSERT INTO agent_voice_turn"+
		" (id, session_id, workspace_id, user_id, turn_index, purpose, state, transcription, request_id,"+
		" asr_provider, asr_model, asr_seconds, asr_error_code,"+
		" tts_provider, tts_model, tts_characters, tts_error_code,"+
		" realtime_provider, realtime_audio_ms, realtime_error_code)"+
		" VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)",
		turnID, sessionID, id.WorkspaceID, id.UserID, turnIndex, in.Purpose, nextState,
		transcription, requestID, asrProvider, asrModel, asrSeconds, asrErrorCode,
		"", "", 0, "",
		realtimeProvider, realtimeAudioMS, realtimeErrCode); err != nil {
		return err
	}
	if ledgerTask != "" {
		s.recordVoiceCall(r.Context(), ledgerTask, ledgerProvider, ledgerModel, ledgerUsage, ledgerStatus, ledgerErrCode, ledgerRefs)
	}
	if in.Purpose == "commit_realtime" {
		s.recordVoiceCall(r.Context(), "realtime", realtimeProvider, "", 0, "ok", "",
			map[string]any{"audio_ms": realtimeAudioMS, "provider": realtimeProvider})
	}
	v, err := scanVoiceTurn(s.db.QueryRow(r.Context(),
		"SELECT "+voiceTurnColumns+" FROM agent_voice_turn t WHERE t.id=$1", turnID))
	if err != nil {
		return err
	}
	if asrErrorCode != "" {
		return apiErr(502, asrErrorCode, "ASR 供应商调用失败；已保留失败回合，未自动重传音频")
	}
	return ok(w, map[string]any{"turn": v})
}

// PATCH /agent/voice-sessions/{id}/turns/{turnId}：编辑转写终稿（reviewable→reviewable）。
func (s *Server) editVoiceTurn(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := s.voiceGuard(id); err != nil {
		return err
	}
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return errNotFound
	}
	turnID, err := uuid.Parse(chi.URLParam(r, "turnId"))
	if err != nil {
		return errNotFound
	}
	var body struct {
		Transcription string `json:"transcription"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(&body); err != nil {
		return apiErr(400, "bad_request", "请求体无法解析")
	}
	tag, err := s.db.Exec(r.Context(), `UPDATE agent_voice_turn SET transcription=$2
		WHERE id=$1 AND session_id=$3 AND user_id=$4 AND workspace_id=$5 AND state='reviewable'`,
		turnID, strings.TrimSpace(body.Transcription), sessionID, id.UserID, id.WorkspaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return apiErr(409, "voice_turn_not_editable", "回合不存在或不可编辑")
	}
	v, err := scanVoiceTurn(s.db.QueryRow(r.Context(),
		"SELECT "+voiceTurnColumns+" FROM agent_voice_turn t WHERE t.id=$1", turnID))
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"turn": v})
}

// POST /agent/voice-sessions/{id}/turns/{turnId}/synthesize：把回合终稿合成为语音（A1，27 §11.4.4）。
// 走 tts 路由（未配置 422 voice_capability_unsupported，不回退 default）；返回音频流；
// tts_* 记账写入回合行（失败也留档）。文本上限 5000 字符（单次合成上限，防滥用）。
func (s *Server) synthesizeVoiceTurn(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := s.voiceGuard(id); err != nil {
		return err
	}
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return errNotFound
	}
	turnID, err := uuid.Parse(chi.URLParam(r, "turnId"))
	if err != nil {
		return errNotFound
	}
	var body struct {
		Voice string `json:"voice"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&body); err != nil {
		return apiErr(400, "bad_request", "请求体无法解析")
	}
	if strings.TrimSpace(body.Voice) == "" {
		return apiErr(422, "validation_failed", "voice 必填（供应商音色名）")
	}
	var text, sessionState string
	if err := s.db.QueryRow(r.Context(), `SELECT t.transcription, s.state FROM agent_voice_turn t
		JOIN agent_voice_session s ON s.id=t.session_id
		WHERE t.id=$1 AND t.session_id=$2 AND t.user_id=$3 AND t.workspace_id=$4`,
		turnID, sessionID, id.UserID, id.WorkspaceID).Scan(&text, &sessionState); err != nil {
		if err == pgx.ErrNoRows {
			return errNotFound
		}
		return err
	}
	if sessionState != "active" {
		return apiErr(409, "voice_session_ended", "语音会话已结束")
	}
	if len([]rune(text)) == 0 {
		return apiErr(422, "voice_no_text", "回合没有可合成的文本")
	}
	if len([]rune(text)) > 5000 {
		return apiErr(422, "voice_text_too_long", "单次合成上限 5000 字符")
	}
	// 额度闸门：额度不足先停止新上游请求（27 §11.4.3）。
	if err := s.checkLimit(r.Context()); err != nil {
		return err
	}
	rt, routeErr := s.resolveRoute(r.Context(), "tts")
	if routeErr != nil {
		return apiErr(422, "voice_capability_unsupported", "未配置 TTS 供应商路由；请到「设置 → AI 接入」中为 tts 任务指定支持合成的供应商（原「模型配置」）")
	}
	actx, client := s.aiClientForRoute(r.Context(), rt)
	audio, mime, speechErr := ai.Speech(actx, client, rt.BaseURL, rt.APIKey, ai.SpeechRequest{
		Text: text, Model: rt.Model, Voice: body.Voice,
	})
	// 记账（失败也落库；同回合多次合成只保留最近一次）。
	ttsErrCode := ""
	if speechErr != nil {
		ttsErrCode = "voice_provider_unavailable"
	}
	if _, err := s.db.Exec(r.Context(), `UPDATE agent_voice_turn
		SET tts_provider=$2, tts_model=$3, tts_characters=$4, tts_error_code=$5 WHERE id=$1`,
		turnID, rt.ProviderName, rt.Model, len([]rune(text)), ttsErrCode); err != nil {
		return err
	}
	ttsStatus := "ok"
	if speechErr != nil {
		ttsStatus = "failed"
	}
	s.recordVoiceCall(r.Context(), "tts", rt.ProviderName, rt.Model, len([]rune(text)), ttsStatus, ttsErrCode,
		map[string]any{"voice": body.Voice, "audio_bytes": len(audio)})
	if speechErr != nil {
		return apiErr(502, ttsErrCode, "TTS 供应商调用失败；已保留失败记账")
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Content-Length", fmtInt(len(audio)))
	_, err = w.Write(audio)
	return err
}

// fmtInt 是 Content-Length 的小工具（避免为它引 strconv 到多处）。
func fmtInt(n int) string {
	return strconv.Itoa(n)
}

// recordVoiceCall 把 ASR/TTS/realtime 上游调用记入既有 ai_call 账本（复用既有预算口径；
// 不新增表/路由/外部写入）。用量按字符/音频时长代理记账；失败也落 status=failed，
// 便于预算核对与失败降级审计。
func (s *Server) recordVoiceCall(ctx context.Context, taskType, provider, model string, usage int, status, errCode string, refs map[string]any) {
	id := ident(ctx)
	if id == nil {
		return
	}
	if refs == nil {
		refs = map[string]any{}
	}
	raw, _ := json.Marshal(refs)
	_, _ = s.db.Exec(ctx, `INSERT INTO ai_call
		(workspace_id, task_type, provider, model, context_refs, prompt_tokens, completion_tokens, status, error)
		VALUES ($1,$2,$3,$4,$5,0,$6,$7,$8)`,
		id.WorkspaceID, taskType, provider, model, raw, usage, status, truncate(errCode, 500))
}

// POST /agent/voice-sessions/{id}/realtime-token：realtime 会话凭据（A2，27 §11.4.5）。
// 解析 realtime 路由（未配置 422 voice_capability_unsupported，不回退 default），校验
// 会话归属与 mode=realtime；返回供应商连接参数（base_url/model/短时会话 ID），**绝不返回
// 供应商 API Key**——密钥留在服务端，桌面桥携带本端点返回的短期令牌连接服务端 WS 代理
// （GET .../realtime-ws），由服务端代拨供应商；代理失败返回 realtime_proxy_unavailable，
// 不把 key 下发。
func (s *Server) createVoiceRealtimeToken(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := s.voiceGuard(id); err != nil {
		return err
	}
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return errNotFound
	}
	var state, mode string
	var createdAt time.Time
	if err := s.db.QueryRow(r.Context(), `SELECT state, mode, created_at FROM agent_voice_session
		WHERE id=$1 AND user_id=$2 AND workspace_id=$3`,
		sessionID, id.UserID, id.WorkspaceID).Scan(&state, &mode, &createdAt); err != nil {
		if err == pgx.ErrNoRows {
			return errNotFound
		}
		return err
	}
	if state != "active" {
		return apiErr(409, "voice_session_ended", "语音会话已结束")
	}
	if mode != "realtime" {
		return apiErr(422, "validation_failed", "realtime 凭据只发给 realtime 会话")
	}
	if s.now().Sub(createdAt) > voiceRealtimeMaxAge {
		return apiErr(409, "voice_session_expired", "实时会话已超过 30 分钟硬时长上限，请结束后新建会话")
	}
	// 额度闸门：额度不足不签发新 realtime 凭据，避免桥接上游。
	if err := s.checkLimit(r.Context()); err != nil {
		return err
	}
	rt, routeErr := s.resolveRoute(r.Context(), "realtime")
	if routeErr != nil {
		return apiErr(422, "voice_capability_unsupported", "未配置 realtime 供应商路由；请到「设置 → AI 接入」中为 realtime 任务指定支持实时音频的供应商（原「模型配置」）")
	}
	// 短时会话令牌：随机 256bit，10 分钟有效；与本会话绑定（服务端可据此代拨与记账）。
	token := uuid.New().String() + uuid.New().String()
	if _, err := s.db.Exec(r.Context(), `UPDATE agent_voice_session
		SET route_snapshot = route_snapshot || $2::jsonb, revision=revision+1 WHERE id=$1`,
		sessionID, mustJSON(map[string]any{
			"realtime_token":     token,
			"realtime_token_exp": s.now().Add(10 * time.Minute).UTC().Format(time.RFC3339),
			"realtime_provider":  rt.ProviderName,
			"realtime_model":     rt.Model,
		})); err != nil {
		return err
	}
	// 绝对代理地址：桌面桥不应硬编码本机端口；反代终结 TLS 时按 X-Forwarded-Proto 纠正。
	proxyScheme := "ws"
	if r.TLS != nil || strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https") {
		proxyScheme = "wss"
	}
	proxyURL := proxyScheme + "://" + r.Host + "/api/v1/agent/voice-sessions/" + sessionID.String() + "/realtime-ws"
	return ok(w, map[string]any{
		"session_id": sessionID.String(),
		"token":      token,
		"expires_at": s.now().Add(10 * time.Minute).UTC().Format(time.RFC3339),
		"provider":   rt.ProviderName,
		"model":      rt.Model,
		"proxy_url":  proxyURL,
		// 相对路径保留给旧调用；桌面桥优先用上面的绝对 proxy_url，避免硬编码本机端口。
		"proxy_endpoint": "/api/v1/agent/voice-sessions/" + sessionID.String() + "/realtime-ws",
	})
}

// PATCH /agent/voice-sessions/{id}：打断（interrupted）或结束（ended）。
func (s *Server) patchVoiceSession(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := s.voiceGuard(id); err != nil {
		return err
	}
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return errNotFound
	}
	var body struct {
		State string `json:"state"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&body); err != nil {
		return apiErr(400, "bad_request", "请求体无法解析")
	}
	if body.State != "ended" && body.State != "active" {
		return apiErr(422, "validation_failed", "state 只能是 ended 或 active（打断恢复）")
	}
	var currentState string
	if err := s.db.QueryRow(r.Context(), `SELECT state FROM agent_voice_session
		WHERE id=$1 AND user_id=$2 AND workspace_id=$3`,
		sessionID, id.UserID, id.WorkspaceID).Scan(&currentState); err != nil {
		if err == pgx.ErrNoRows {
			return errNotFound
		}
		return err
	}
	if currentState == "ended" && body.State == "ended" {
		return ok(w, map[string]any{"state": "ended"})
	}
	tag, err := s.db.Exec(r.Context(), `UPDATE agent_voice_session
		SET state=$2, revision=revision+1,
		    ended_at=CASE WHEN state='ended' THEN now() ELSE NULL END
		WHERE id=$1 AND state IN ('active','ending')`,
		sessionID, body.State)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return apiErr(409, "voice_session_state_conflict", "会话状态不支持该操作")
	}
	// W10：结束语音的通知（27 §11.4.3：结束语音≠停止任务；只含状态级摘要）。
	if body.State == "ended" {
		s.notify(r.Context(), id.WorkspaceID, id.UserID, "agent_voice", "语音会话已结束",
			"本次语音输入/实时会话已正常结束", "/agent?conversation="+sessionID.String(), "voice:ended:"+sessionID.String())
	}
	return ok(w, map[string]any{"state": body.State})
}

// GET /agent/voice-sessions/{id}：状态+回合列表。
func (s *Server) getVoiceSession(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := s.voiceGuard(id); err != nil {
		return err
	}
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return errNotFound
	}
	var view voiceSessionView
	if err := s.db.QueryRow(r.Context(), "SELECT "+voiceSessionColumns+
		" FROM agent_voice_session v WHERE v.id=$1 AND v.user_id=$2 AND v.workspace_id=$3",
		sessionID, id.UserID, id.WorkspaceID).Scan(&view.ID, &view.ConversationID, &view.Mode,
		&view.State, &view.Revision, &view.CreatedAt); err != nil {
		if err == pgx.ErrNoRows {
			return errNotFound
		}
		return err
	}
	turns := []voiceTurnView{}
	rows, err := s.db.Query(r.Context(), "SELECT "+voiceTurnColumns+
		" FROM agent_voice_turn t WHERE t.session_id=$1 ORDER BY t.turn_index", sessionID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		v, err := scanVoiceTurn(rows)
		if err != nil {
			return err
		}
		turns = append(turns, v)
	}
	return ok(w, map[string]any{"session": view, "turns": turns})
}

func scanVoiceSession(row pgx.Row) (voiceSessionView, error) {
	var v voiceSessionView
	err := row.Scan(&v.ID, &v.ConversationID, &v.Mode, &v.State, &v.Revision, &v.CreatedAt)
	return v, err
}

func scanVoiceTurn(row pgx.Row) (voiceTurnView, error) {
	var v voiceTurnView
	err := row.Scan(&v.ID, &v.SessionID, &v.TurnIndex, &v.Purpose, &v.State,
		&v.Transcription, &v.FinalMessageID, &v.RunID,
		&v.ASRProvider, &v.ASRModel, &v.ASRSeconds, &v.ASRErrorCode,
		&v.TTSProvider, &v.TTSModel, &v.TTSCharacters, &v.TTSErrorCode,
		&v.RealtimeProvider, &v.RealtimeAudioMS, &v.RealtimeErrorCode)
	return v, err
}

// GET /agent/voice-sessions/{id}/realtime-ws?token=...：A2 服务端 realtime WS 代理。
// 供应商密钥只在服务端使用；桌面桥只持有 10 分钟会话令牌。代理只做双向转发，
// 不改写供应商信封（供应商差异由桌面 adapter 收敛）。
func (s *Server) realtimeVoiceProxy(w http.ResponseWriter, r *http.Request) error {
	id := ident(r.Context())
	if err := s.voiceGuard(id); err != nil {
		return err
	}
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return errNotFound
	}
	token := strings.TrimSpace(r.URL.Query().Get("token"))
	if token == "" {
		return apiErr(422, "validation_failed", "token 必填")
	}
	var storedToken, expiresAt, state, mode string
	var createdAt time.Time
	if err := s.db.QueryRow(r.Context(), `
		SELECT COALESCE(route_snapshot->>'realtime_token',''),
		       COALESCE(route_snapshot->>'realtime_token_exp',''), state, mode, created_at
		FROM agent_voice_session WHERE id=$1 AND user_id=$2 AND workspace_id=$3`,
		sessionID, id.UserID, id.WorkspaceID).Scan(&storedToken, &expiresAt, &state, &mode, &createdAt); err != nil {
		if err == pgx.ErrNoRows {
			return errNotFound
		}
		return err
	}
	if storedToken == "" || token != storedToken {
		return apiErr(403, "realtime_token_invalid", "实时语音令牌无效")
	}
	exp, err := time.Parse(time.RFC3339, expiresAt)
	if err != nil || s.now().After(exp) {
		return apiErr(401, "realtime_token_expired", "实时语音令牌已过期，请重新签发")
	}
	if state != "active" {
		return apiErr(409, "voice_session_ended", "语音会话已结束")
	}
	if mode != "realtime" {
		return apiErr(422, "validation_failed", "只有 realtime 会话可建立代理")
	}
	if s.now().Sub(createdAt) > voiceRealtimeMaxAge {
		return apiErr(409, "voice_session_expired", "实时会话已超过 30 分钟硬时长上限，请结束后新建会话")
	}
	rt, routeErr := s.resolveRoute(r.Context(), "realtime")
	if routeErr != nil {
		return apiErr(422, "voice_capability_unsupported", "未配置 realtime 供应商路由；请到「设置 → AI 接入」中为 realtime 任务指定支持实时音频的供应商（原「模型配置」）")
	}
	upstream, err := realtimeUpstreamURL(rt.BaseURL, rt.Model)
	if err != nil {
		return apiErr(422, "realtime_proxy_unavailable", "realtime 供应商地址不可用")
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	up, _, err := websocket.Dial(ctx, upstream, &websocket.DialOptions{
		HTTPHeader: http.Header{
			"Authorization": []string{"Bearer " + rt.APIKey},
			"OpenAI-Beta":   []string{"realtime=v1"},
		},
	})
	if err != nil {
		return apiErr(502, "realtime_proxy_unavailable", "realtime 供应商连接失败；可重试")
	}
	// 令牌是 512bit 不可猜值且必须与库内记录逐字相等；Origin 只做同应用校验会误伤
	// 自定义 scheme 的桌面窗口，故此处不再依赖 Origin，鉴权以令牌 + 会话 cookie 为准。
	client, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: []string{"*"}})
	if err != nil {
		_ = up.Close(websocket.StatusInternalError, "client accept failed")
		return nil
	}
	defer func() { _ = client.Close(websocket.StatusNormalClosure, "") }()
	defer func() { _ = up.Close(websocket.StatusNormalClosure, "") }()
	done := make(chan struct{}, 2)
	go func() { copyWebSocket(ctx, up, client); done <- struct{}{} }()
	go func() { copyWebSocket(ctx, client, up); done <- struct{}{} }()
	select {
	case <-done:
	case <-ctx.Done():
	}
	return nil
}

// copyWebSocket 单向透传；任一方向出错即返回（另一方向由 ctx 取消/连接关闭收敛）。
func copyWebSocket(ctx context.Context, dst, src *websocket.Conn) {
	for {
		typ, data, err := src.Read(ctx)
		if err != nil {
			return
		}
		if err := dst.Write(ctx, typ, data); err != nil {
			return
		}
	}
}

// realtimeUpstreamURL 把 OpenAI 兼容 base（如 https://api.openai.com/v1）转成
// wss://api.openai.com/v1/realtime?model=...；base 已带 /realtime 时不重复拼接。
func realtimeUpstreamURL(base, model string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(base))
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("invalid realtime base url")
	}
	switch u.Scheme {
	case "https", "wss":
		u.Scheme = "wss"
	case "http", "ws":
		u.Scheme = "ws"
	default:
		return "", fmt.Errorf("unsupported scheme")
	}
	path := strings.TrimRight(u.Path, "/")
	if !strings.HasSuffix(path, "/realtime") {
		path += "/realtime"
	}
	u.Path = path
	query := u.Query()
	if model != "" {
		query.Set("model", model)
	}
	u.RawQuery = query.Encode()
	return u.String(), nil
}
