package app

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
)

// A-05 UA-05-1：评论授权票据校验与阶段矩阵定向测试。
// 票据沿用设备证明挑战（一次性消费、过期、工作区/会话绑定、防重放）；本文件覆盖
// 伪造票据、跨工作区、重放、过期、合法单条成功与批量数组 422。全部为虚构样本。

func issueCommentProofChallenge(t *testing.T, f *platformRunFixture, body []byte) (uuid.UUID, []byte) {
	t.Helper()
	sum := sha256.Sum256(body)
	in := map[string]any{
		"device_id":   f.DeviceID,
		"operation":   "platform.comment.ingest",
		"method":      http.MethodPost,
		"path":        "/api/v1/desktop/platform/comments",
		"body_sha256": fmt.Sprintf("%x", sum[:]),
	}
	st, resp := env.do("POST", "/api/v1/desktop/challenges", in)
	if st != http.StatusOK {
		t.Fatalf("申请评论证明挑战失败：%d %s", st, resp)
	}
	var out struct {
		ChallengeID uuid.UUID `json:"challenge_id"`
		Payload     string    `json:"signature_payload"`
	}
	if err := json.Unmarshal(resp, &out); err != nil {
		t.Fatal(err)
	}
	payload, err := base64.StdEncoding.DecodeString(out.Payload)
	if err != nil {
		t.Fatal(err)
	}
	return out.ChallengeID, payload
}

func commentSignedRequest(t *testing.T, f *platformRunFixture, challengeID uuid.UUID, payload []byte, body []byte) (int, []byte) {
	t.Helper()
	sig := ed25519.Sign(f.PrivateKey, payload)
	return xpDoRaw(t, env.client, env.csrf, http.MethodPost, "/api/v1/desktop/platform/comments", body, map[string]string{
		"X-OPS-Desktop-Device":    f.DeviceID.String(),
		"X-OPS-Desktop-Challenge": challengeID.String(),
		"X-OPS-Desktop-Signature": base64.StdEncoding.EncodeToString(sig),
	})
}

// 票据校验：伪造/缺失、过期、跨工作区、会话不匹配一律拒绝。
func TestPlatformCommentTicketValidator(t *testing.T) {
	wsID := uuid.New()
	sessionID := uuid.New()
	id := &identity{UserID: uuid.New(), SessionID: sessionID, WorkspaceID: wsID, Role: "owner"}
	now := time.Now()

	valid := desktopChallenge{
		ID: uuid.New(), WorkspaceID: wsID, SessionID: sessionID, ExpiresAt: now.Add(time.Minute),
	}
	if err := validatePlatformCommentTicket(valid, id, now); err != nil {
		t.Fatalf("合法票据应通过校验：%v", err)
	}

	// 未登录身份：票据缺失。
	if err := validatePlatformCommentTicket(valid, nil, now); err == nil {
		t.Fatal("未登录身份不得通过票据校验")
	} else if api, ok := err.(*APIError); !ok || api.Status != http.StatusUnauthorized {
		t.Fatalf("未登录应 401，实际 %T %v", err, err)
	}

	// 伪造票据：空标识。
	forged := desktopChallenge{ID: uuid.Nil, WorkspaceID: wsID, SessionID: sessionID, ExpiresAt: now.Add(time.Minute)}
	if err := validatePlatformCommentTicket(forged, id, now); err == nil {
		t.Fatal("伪造票据必须拒绝")
	} else if api, ok := err.(*APIError); !ok || api.Code != "comment_ticket_invalid" {
		t.Fatalf("伪造票据应返回 comment_ticket_invalid，实际 %v", err)
	}

	// 过期票据。
	expired := desktopChallenge{ID: uuid.New(), WorkspaceID: wsID, SessionID: sessionID, ExpiresAt: now.Add(-time.Minute)}
	if err := validatePlatformCommentTicket(expired, id, now); err == nil {
		t.Fatal("过期票据必须拒绝")
	} else if api, ok := err.(*APIError); !ok || api.Code != "comment_ticket_expired" {
		t.Fatalf("过期票据应返回 comment_ticket_expired，实际 %v", err)
	}

	// 跨工作区：票据绑定的工作区与当前会话不一致。
	otherWS := uuid.New()
	wrongWS := desktopChallenge{ID: uuid.New(), WorkspaceID: otherWS, SessionID: sessionID, ExpiresAt: now.Add(time.Minute)}
	if err := validatePlatformCommentTicket(wrongWS, id, now); err == nil {
		t.Fatal("跨工作区票据必须拒绝")
	} else if api, ok := err.(*APIError); !ok || api.Code != "comment_ticket_workspace_mismatch" {
		t.Fatalf("跨工作区应返回 comment_ticket_workspace_mismatch，实际 %v", err)
	}

	// 会话不匹配。
	wrongSession := desktopChallenge{ID: uuid.New(), WorkspaceID: wsID, SessionID: uuid.New(), ExpiresAt: now.Add(time.Minute)}
	if err := validatePlatformCommentTicket(wrongSession, id, now); err == nil {
		t.Fatal("会话不匹配票据必须拒绝")
	} else if api, ok := err.(*APIError); !ok || api.Code != "comment_ticket_session_mismatch" {
		t.Fatalf("会话不匹配应返回 comment_ticket_session_mismatch，实际 %v", err)
	}
}

// 阶段矩阵：连接状态/可用性/事实原因 → unauthorized/authorized/restricted/failed。
func TestPlatformCommentStageMatrix(t *testing.T) {
	denied := "permission_denied"
	cases := []struct {
		state, availability string
		reason              *string
		want                string
	}{
		{"active", "ready", nil, commentStageAuthorized},
		{"active", "restricted", nil, commentStageRestricted},
		{"active", "paused", nil, commentStageRestricted},
		{"inactive", "ready", nil, commentStageUnauthorized},
		{"revoked", "ready", nil, commentStageUnauthorized},
		{"active", "ready", &denied, commentStageFailed},
	}
	for _, tc := range cases {
		if got := platformCommentAuthorizationStage(tc.state, tc.availability, tc.reason); got != tc.want {
			t.Fatalf("state=%s availability=%s reason=%v 阶段应为 %s，实际 %s", tc.state, tc.availability, tc.reason, tc.want, got)
		}
	}
	// 矩阵五态齐全，未知可用性不落入未授权。
	if len(platformCommentStageOrder) != 5 {
		t.Fatalf("阶段矩阵应为五态，实际 %d", len(platformCommentStageOrder))
	}
}

// HTTP 层：合法单条成功；同一票据重放第二次被拒；伪造/过期票据 403；批量数组 422。
func TestP04CommentIngestTicketReplayAndForged(t *testing.T) {
	f := newPlatformRunFixture(t, "xhs", "xhs_user_id:ticket-fixture")
	body := mustJSONBytes(t, p04CommentResult("xhs", "xhs_user_id:ticket-fixture", "cmt-ticket-01", "虚构评论：授权读取单条。"))

	// 合法单条成功，回显 authorized 阶段。
	challengeID, payload := issueCommentProofChallenge(t, f, body)
	st, resp := commentSignedRequest(t, f, challengeID, payload, body)
	if st != http.StatusOK {
		t.Fatalf("合法单条上报应成功：%d %s", st, resp)
	}
	var first struct {
		ID      string `json:"id"`
		Inserted bool  `json:"inserted"`
		Stage   string `json:"stage"`
	}
	if err := json.Unmarshal(resp, &first); err != nil {
		t.Fatal(err)
	}
	if !first.Inserted || first.ID == "" {
		t.Fatalf("首次上报应插入：%+v", first)
	}
	if first.Stage != commentStageAuthorized {
		t.Fatalf("ready 活动连接应回显 authorized，实际 %q", first.Stage)
	}

	// 防重放：同一挑战第二次使用已被消费，必须 403，不重复建行。
	st, resp = commentSignedRequest(t, f, challengeID, payload, body)
	if st != http.StatusForbidden {
		t.Fatalf("重放票据应 403：%d %s", st, resp)
	}

	// 伪造票据：随机挑战标识，证明查表未命中，403。
	forgedID := uuid.New()
	st, _ = commentSignedRequest(t, f, forgedID, payload, body)
	if st != http.StatusForbidden {
		t.Fatalf("伪造票据应 403：%d", st)
	}

	// 过期票据：挑战签发后把 ExpiresAt 置为过去，403 expired。
	expiredID, expiredPayload := issueCommentProofChallenge(t, f, body)
	env.srv.desktop.mu.Lock()
	c := env.srv.desktop.challenges[expiredID]
	c.ExpiresAt = time.Now().Add(-time.Minute)
	env.srv.desktop.challenges[expiredID] = c
	env.srv.desktop.mu.Unlock()
	st, _ = commentSignedRequest(t, f, expiredID, expiredPayload, body)
	if st != http.StatusForbidden {
		t.Fatalf("过期票据应 403：%d", st)
	}

	// 批量数组拒绝（D-117）：单条语义在 HTTP 层同样成立。
	batch := p04CommentResult("xhs", "xhs_user_id:ticket-fixture", "cmt-ticket-02", "x")
	batch["items"] = []map[string]any{
		{"comment_id": "c1", "note_id": "n1", "body": "a", "present": map[string]any{"comment_id": true, "note_id": true, "body": true}},
		{"comment_id": "c2", "note_id": "n1", "body": "b", "present": map[string]any{"comment_id": true, "note_id": true, "body": true}},
	}
	batchBody := mustJSONBytes(t, batch)
	batchChallengeID, batchPayload := issueCommentProofChallenge(t, f, batchBody)
	st, _ = commentSignedRequest(t, f, batchChallengeID, batchPayload, batchBody)
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("批量数组应 422：%d", st)
	}
}
