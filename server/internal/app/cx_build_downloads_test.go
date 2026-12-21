package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"ops/internal/cxcanonicaljson"
)

func TestCXBuildDownloadGateBindsCurrentUserReportAndEveryWarning(t *testing.T) {
	// 双条件门禁：开放路径测试需要 cx_formal_downloads 开启（健康模型基线通过）。
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	manifest := map[string]any{"schema": "ops.build-manifest/v1"}
	manifestBytes, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	manifestValue, err := cxcanonicaljson.Parse(manifestBytes)
	if err != nil {
		t.Fatal(err)
	}
	manifestHash, err := cxcanonicaljson.Hash(manifestValue)
	if err != nil {
		t.Fatal(err)
	}
	report := cxPrivacyReport{
		ReportHash: "report-current", ScannerOK: true, PolicyReady: true, Level: "warn", Warnings: 2,
		Findings: []cxPrivacyFinding{{ID: "warning-a", Severity: "warn"}, {ID: "warning-b", Severity: "warn"}},
	}
	validation, err := json.Marshal(map[string]any{"privacy": report})
	if err != nil {
		t.Fatal(err)
	}
	sha := manifestHash
	user := uuid.New()
	expires := time.Now().Add(time.Hour)
	gate := cxBuildDownloadGate("built", &expires, manifestBytes, &sha, validation, []byte("[]"), user, "editor", time.Now())
	if gateAllowed(gate) || gate["reason"] != "privacy_ack_required" {
		t.Fatalf("unconfirmed warnings should block download: %#v", gate)
	}
	viewerGate := cxBuildDownloadGate("built", &expires, manifestBytes, &sha, validation, []byte("[]"), user, "viewer", time.Now())
	if gateAllowed(viewerGate) || viewerGate["reason"] != "viewer_ack_unavailable" {
		t.Fatalf("viewer warning download must explain unresolved write permission: %#v", viewerGate)
	}
	ack, err := json.Marshal([]cxPrivacyAckRecord{{UserID: user.String(), ReportHash: report.ReportHash, FindingIDs: []string{"warning-b", "warning-a"}}})
	if err != nil {
		t.Fatal(err)
	}
	allowed := cxBuildDownloadGate("built", &expires, manifestBytes, &sha, validation, ack, user, "editor", time.Now())
	if !gateAllowed(allowed) || allowed["reason"] != "acknowledged" {
		t.Fatalf("complete current-user warning acknowledgement should allow download: %#v", allowed)
	}
	otherUser := cxBuildDownloadGate("built", &expires, manifestBytes, &sha, validation, ack, uuid.New(), "editor", time.Now())
	if gateAllowed(otherUser) {
		t.Fatalf("another user's acknowledgement was reused: %#v", otherUser)
	}
	truncatedReport := cxPrivacyReport{ReportHash: "truncated", ScannerOK: true, PolicyReady: true, Level: "warn", Warnings: 201, Truncated: true, Findings: make([]cxPrivacyFinding, 200)}
	truncatedValidation, err := json.Marshal(map[string]any{"privacy": truncatedReport})
	if err != nil {
		t.Fatal(err)
	}
	truncatedGate := cxBuildDownloadGate("built", &expires, manifestBytes, &sha, truncatedValidation, []byte("[]"), user, "editor", time.Now())
	if gateAllowed(truncatedGate) || truncatedGate["reason"] != "privacy_findings_truncated" {
		t.Fatalf("truncated warning list must remain blocked: %#v", truncatedGate)
	}
}

func TestCXBuildOutputSelectionExcludesIntermediateHTML(t *testing.T) {
	base := cxBuildArtifact{ID: uuid.New(), Kind: "html", Name: "source.html"}
	stable := cxBuildArtifact{ID: uuid.New(), Kind: "stable_html", Name: "frozen-r2-stable.html"}
	selected, apiError := cxSelectBuildOutputs([]string{"stable_html"}, []cxBuildArtifact{base, stable}, []cxBuildArtifactSubmission{{ArtifactID: stable.ID.String(), Kind: stable.Kind, Name: stable.Name}})
	if apiError != nil || len(selected) != 1 || selected[0].ID != stable.ID {
		t.Fatalf("stable build should expose only its selected archive: selected=%+v error=%v", selected, apiError)
	}
	_, apiError = cxSelectBuildOutputs([]string{"stable_html"}, []cxBuildArtifact{base, stable}, []cxBuildArtifactSubmission{
		{ArtifactID: base.ID.String(), Kind: base.Kind, Name: base.Name},
	})
	if apiError == nil || apiError.Code != "artifact_set_mismatch" {
		t.Fatalf("base HTML prerequisite must not be accepted as the selected output: error=%v", apiError)
	}
}

func TestCXBuildManifestDownloadUsesCanonicalBytesAndSharedGate(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "清单下载"}, &work)
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	manifest := map[string]any{"schema": "ops.build-manifest/v1", "source_hash": build.SourceHash, "targets": []any{"wechat_html"}}
	manifestData, err := cxcanonicaljson.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	manifestHash, err := cxcanonicaljson.Hash(manifest)
	if err != nil {
		t.Fatal(err)
	}
	validation, err := json.Marshal(map[string]any{"privacy": cxPrivacyReport{
		ReportHash: "clear-report", ScannerOK: true, PolicyReady: true, Level: "clear", Findings: []cxPrivacyFinding{}, BlockedBy: []string{},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET status='built',manifest=$2::jsonb,manifest_sha256=$3,error_detail=jsonb_build_object('validation',$4::jsonb),finished_at=now(),expires_at=now()+interval '1 hour' WHERE id=$1`, build.BuildID, string(manifestData), manifestHash, string(validation)); err != nil {
		t.Fatal(err)
	}
	response := env.request("GET", "/api/v1/builds/"+build.BuildID.String()+"/manifest.json", nil, "")
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != 200 || !bytes.Equal(body, manifestData) || response.Header.Get("X-Content-SHA256") != manifestHash || response.Header.Get("Cache-Control") != "private, no-store" {
		t.Fatalf("manifest response did not preserve canonical bytes and download headers: status=%d headers=%v body=%s", response.StatusCode, response.Header, body)
	}
	if !cxBuildManifestHashValid(body, manifestHash) {
		t.Fatal("downloaded manifest does not match its immutable digest")
	}
}

// CF-CX-04：漏确认 / 错 report_hash 必须拒绝；逐项齐全后才放行下载（不得批量一键绕过）。
func TestCXBuildPrivacyAckRejectsIncompleteAndStaleReport(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "隐私回执负例"}, &work)
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})

	manifest := map[string]any{"schema": "ops.build-manifest/v1", "source_hash": build.SourceHash, "targets": []any{"wechat_html"}}
	manifestData, err := cxcanonicaljson.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	manifestHash, err := cxcanonicaljson.Hash(manifest)
	if err != nil {
		t.Fatal(err)
	}
	report := cxPrivacyReport{
		ReportHash: "warn-report-cf-cx-04", ScannerOK: true, PolicyReady: true, Level: "warn",
		Warnings: 2, Errors: 0,
		Findings: []cxPrivacyFinding{
			{ID: "warn-email-1", Severity: "warn", Rule: "email_candidate"},
			{ID: "warn-phone-1", Severity: "warn", Rule: "mobile_candidate"},
		},
	}
	validation, err := json.Marshal(map[string]any{"privacy": report})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET status='built',manifest=$2::jsonb,manifest_sha256=$3,error_detail=jsonb_build_object('validation',$4::jsonb),acknowledgements='[]'::jsonb,finished_at=now(),expires_at=now()+interval '1 hour' WHERE id=$1`,
		build.BuildID, string(manifestData), manifestHash, string(validation)); err != nil {
		t.Fatal(err)
	}

	var gate struct {
		DownloadGate map[string]any `json:"download_gate"`
	}
	env.mustJSON(t, "GET", "/api/v1/builds/"+build.BuildID.String(), nil, &gate)
	if gate.DownloadGate["reason"] != "privacy_ack_required" {
		t.Fatalf("warn build must require acknowledgement first: %+v", gate.DownloadGate)
	}

	status, body := env.do("POST", "/api/v1/builds/"+build.BuildID.String()+"/privacy-ack", map[string]any{
		"report_hash": report.ReportHash, "finding_ids": []string{"warn-email-1"},
	})
	if status != 422 || !bytes.Contains(body, []byte(`"privacy_ack_incomplete"`)) {
		t.Fatalf("partial WARN ack must be rejected: status=%d body=%s", status, body)
	}

	status, body = env.do("POST", "/api/v1/builds/"+build.BuildID.String()+"/privacy-ack", map[string]any{
		"report_hash": "stale-hash", "finding_ids": []string{"warn-email-1", "warn-phone-1"},
	})
	if status != 409 || !bytes.Contains(body, []byte(`"privacy_report_stale"`)) {
		t.Fatalf("wrong report_hash must be rejected: status=%d body=%s", status, body)
	}

	status, body = env.do("POST", "/api/v1/builds/"+build.BuildID.String()+"/privacy-ack", map[string]any{
		"report_hash": report.ReportHash, "finding_ids": []string{"warn-phone-1", "warn-email-1"},
	})
	if status != 200 || !bytes.Contains(body, []byte(`"acknowledged":true`)) {
		t.Fatalf("full WARN ack must succeed: status=%d body=%s", status, body)
	}

	env.mustJSON(t, "GET", "/api/v1/builds/"+build.BuildID.String(), nil, &gate)
	if gate.DownloadGate["allowed"] != true || gate.DownloadGate["reason"] != "acknowledged" {
		t.Fatalf("after full ack download must open: %+v", gate.DownloadGate)
	}

	status, body = env.do("POST", "/api/v1/builds/"+build.BuildID.String()+"/privacy-ack", map[string]any{
		"report_hash": report.ReportHash, "finding_ids": []string{"warn-email-1", "warn-phone-1"},
	})
	if status != 200 || !bytes.Contains(body, []byte(`"reused":true`)) {
		t.Fatalf("repeat ack should reuse: status=%d body=%s", status, body)
	}
}

func cxGateManifestFixture(t *testing.T) ([]byte, string) {
	t.Helper()
	manifest := map[string]any{"schema": "ops.build-manifest/v1"}
	manifestBytes, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	manifestValue, err := cxcanonicaljson.Parse(manifestBytes)
	if err != nil {
		t.Fatal(err)
	}
	manifestHash, err := cxcanonicaljson.Hash(manifestValue)
	if err != nil {
		t.Fatal(err)
	}
	return manifestBytes, manifestHash
}

// 双条件对照：flag 关，即使报告 ScannerOK/PolicyReady 且健康模型基线通过，正式下载仍保持关闭。
func TestCXBuildDownloadGateFormalFlagOffDeniesScannerUnverified(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "0")
	manifestBytes, sha := cxGateManifestFixture(t)
	validation, err := json.Marshal(map[string]any{"privacy": cxPrivacyReport{
		ReportHash: "r", ScannerOK: true, PolicyReady: true, Level: "clear", Findings: []cxPrivacyFinding{},
	}})
	if err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(time.Hour)
	gate := cxBuildDownloadGate("built", &expires, manifestBytes, &sha, validation, []byte("[]"), uuid.New(), "editor", time.Now())
	if gateAllowed(gate) || gate["reason"] != "scanner_unverified" {
		t.Fatalf("flag off must deny with scanner_unverified: %#v", gate)
	}
}

// 双条件开放：flag 开 + 健康模型通过，纯净报告放行。
func TestCXBuildDownloadGateFormalFlagOnHealthyAllowsClear(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	manifestBytes, sha := cxGateManifestFixture(t)
	validation, err := json.Marshal(map[string]any{"privacy": cxPrivacyReport{
		ReportHash: "r", ScannerOK: true, PolicyReady: true, Level: "clear", Errors: 0, Warnings: 0, Findings: []cxPrivacyFinding{},
	}})
	if err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(time.Hour)
	gate := cxBuildDownloadGate("built", &expires, manifestBytes, &sha, validation, []byte("[]"), uuid.New(), "editor", time.Now())
	if !gateAllowed(gate) || gate["reason"] != "clear" {
		t.Fatalf("flag on + healthy must allow: %#v", gate)
	}
}

// WARN 未确认的下载门禁对外稳定码：privacy_ack_required → privacy_unacknowledged（409），
// 内部细分原因保留在 detail.gate_reason；viewer / truncated 保留各自原码。
func TestCXBuildDownloadGateErrorStablePrivacyCode(t *testing.T) {
	editorGate := map[string]any{"allowed": false, "reason": "privacy_ack_required", "report_hash": "r"}
	var ae *APIError
	if !errors.As(cxDownloadGateError(editorGate), &ae) {
		t.Fatal("门禁错误应是 *APIError")
	}
	if ae.Code != "privacy_unacknowledged" {
		t.Fatalf("editor 未确认 WARN 稳定码应为 privacy_unacknowledged，实际 %q", ae.Code)
	}
	if ae.Status != http.StatusConflict {
		t.Fatalf("WARN 门禁应回 409，实际 %d", ae.Status)
	}
	detail, _ := ae.Detail.(map[string]any)
	if detail["gate_reason"] != "privacy_ack_required" {
		t.Fatalf("detail.gate_reason 应保留内部原因，实际 %#v", ae.Detail)
	}

	for _, reason := range []string{"viewer_ack_unavailable", "privacy_findings_truncated"} {
		var other *APIError
		if !errors.As(cxDownloadGateError(map[string]any{"allowed": false, "reason": reason}), &other) {
			t.Fatalf("%s 门禁错误应是 *APIError", reason)
		}
		if other.Code != reason {
			t.Fatalf("%s 应保留原错误码，实际 %q", reason, other.Code)
		}
	}
}

// 健康失败不放行：flag 虽开，扫描器健康模型失败时仍 scanner_unverified。
func TestCXBuildDownloadGateHealthFailureDeniesScannerUnverified(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	cxPrivacyHealthState.mu.Lock()
	cxPrivacyHealthState.key = cxPrivacyScannerVersion + "/" + cxPrivacyCanaryVersion
	cxPrivacyHealthState.report = cxPrivacyHealthReport{ScannerOK: false, PolicyReady: true, Healthy: false, Failures: []string{"canary_miss:email_candidate"}, CheckedAt: time.Now().UTC()}
	cxPrivacyHealthState.mu.Unlock()
	defer func() {
		cxPrivacyHealthState.mu.Lock()
		cxPrivacyHealthState.key = ""
		cxPrivacyHealthState.mu.Unlock()
		cxPrivacyScannerHealth()
	}()

	manifestBytes, sha := cxGateManifestFixture(t)
	validation, err := json.Marshal(map[string]any{"privacy": cxPrivacyReport{
		ReportHash: "r", ScannerOK: true, PolicyReady: true, Level: "clear", Findings: []cxPrivacyFinding{},
	}})
	if err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(time.Hour)
	gate := cxBuildDownloadGate("built", &expires, manifestBytes, &sha, validation, []byte("[]"), uuid.New(), "editor", time.Now())
	if gateAllowed(gate) || gate["reason"] != "scanner_unverified" {
		t.Fatalf("health failure must deny with scanner_unverified: %#v", gate)
	}
}
