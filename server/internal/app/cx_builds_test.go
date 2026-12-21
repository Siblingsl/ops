package app

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"

	"ops/internal/cxcanonicaljson"
	"ops/internal/cxrendercontract"
	"ops/internal/markdownsyntax"
)

func TestCX02RejectsUnregisteredRendererVersion(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "排版版本混用拒绝验收"}, &work)

	status, body := env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", map[string]any{
		"basis_revision": work.Revision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "desktop",
		"renderer_contract_version": "ops.wechat-html/v0",
	})
	if status != 409 || !bytes.Contains(body, []byte("renderer_version_mismatch")) {
		t.Fatalf("unregistered renderer version: status=%d body=%s", status, body)
	}
	var builds int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build WHERE work_id=$1`, work.ID).Scan(&builds); err != nil {
		t.Fatal(err)
	}
	if builds != 0 {
		t.Fatalf("unregistered renderer version created %d build rows", builds)
	}
}

func TestCX02BuildSnapshotIdempotencyAndCurrentness(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "构建快照验收"}, &work)
	initialRevision := work.Revision

	create := func(targets []string, client string) (int, cxBuildCreateResponse) {
		t.Helper()
		var response cxBuildCreateResponse
		status, body := env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", map[string]any{
			"basis_revision": work.Revision, "targets": targets, "options": map[string]any{}, "client": client,
			"renderer_contract_version": cxrendercontract.WechatHTMLV1,
		})
		if status != 201 && status != 202 {
			t.Fatalf("create build: status=%d body=%s", status, body)
		}
		if err := json.Unmarshal(body, &response); err != nil {
			t.Fatalf("decode create response: %v; body=%s", err, body)
		}
		return status, response
	}

	status, first := create([]string{"wechat_html"}, "desktop")
	if status != 201 || first.Status != "running" || first.Reused {
		t.Fatalf("new build response = status %d, %+v", status, first)
	}
	snapshotValue, err := cxcanonicaljson.Parse(first.SourceSnapshot)
	if err != nil {
		t.Fatalf("decode frozen source snapshot: %v", err)
	}
	gotHash, err := cxcanonicaljson.Hash(snapshotValue)
	if err != nil || gotHash != first.SourceHash {
		t.Fatalf("source hash mismatch: got %q, want %q, err=%v", gotHash, first.SourceHash, err)
	}
	paramsHash, err := cxcanonicaljson.Hash(map[string]any{
		"targets": []any{"wechat_html"}, "options": map[string]any{},
		"renderer_contract_version": cxrendercontract.WechatHTMLV1, "rules_version": markdownsyntax.RulesVersion,
	})
	if err != nil || paramsHash != first.ParamsHash {
		t.Fatalf("params hash mismatch: got %q, want %q, err=%v", paramsHash, first.ParamsHash, err)
	}

	status, reused := create([]string{"wechat_html", "wechat_html"}, "web")
	if status != 202 || reused.BuildID != first.BuildID || !reused.Reused || reused.ParamsHash != first.ParamsHash {
		t.Fatalf("normalized retry was not idempotent: status=%d first=%+v retry=%+v", status, first, reused)
	}
	if reused.ReusedFrom == nil || *reused.ReusedFrom != first.BuildID {
		t.Fatalf("reused_from missing or mismatched: %+v", reused)
	}
	var buildCount int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build WHERE work_id=$1`, work.ID).Scan(&buildCount); err != nil {
		t.Fatal(err)
	}
	if buildCount != 1 {
		t.Fatalf("duplicate build rows = %d, want 1", buildCount)
	}
	var currentDetail struct {
		IsCurrent bool `json:"is_current"`
	}
	env.mustJSON(t, "GET", "/api/v1/builds/"+first.BuildID.String(), nil, &currentDetail)
	if !currentDetail.IsCurrent {
		t.Fatal("new build must be marked current")
	}

	env.mustJSON(t, "PATCH", "/api/v1/works/"+work.ID.String(), map[string]any{
		"title": "快照创建后改名", "base_revision": initialRevision,
	}, &work)
	if work.Revision == initialRevision {
		t.Fatal("work revision did not advance after edit")
	}
	var detail struct {
		IsCurrent bool `json:"is_current"`
	}
	env.mustJSON(t, "GET", "/api/v1/builds/"+first.BuildID.String(), nil, &detail)
	if detail.IsCurrent {
		t.Fatal("historical build must be marked non-current after source change")
	}
	status, body := env.do("POST", "/api/v1/builds/"+first.BuildID.String()+"/complete", cxBuildCompletionForTest(t, first.BuildID.String()))
	if status != 409 || !strings.Contains(string(body), `"build_stale"`) {
		t.Fatalf("stale build completion must be rejected: status=%d body=%s", status, body)
	}
	var state, errorCode string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status,error_code FROM work_build WHERE id=$1`, first.BuildID).Scan(&state, &errorCode); err != nil || state != "failed" || errorCode != "build_stale" {
		t.Fatalf("stale build was not retained as failed history: status=%q error=%q err=%v", state, errorCode, err)
	}
	_, cancelBuild := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	var firstCancel struct {
		Status string `json:"status"`
	}
	env.mustJSON(t, "POST", "/api/v1/builds/"+cancelBuild.BuildID.String()+"/cancel", map[string]any{}, &firstCancel)
	if firstCancel.Status != "failed" {
		t.Fatalf("first cancel response = %+v", firstCancel)
	}
	var cancelled struct {
		Status    string `json:"status"`
		ErrorCode string `json:"error_code"`
	}
	env.mustJSON(t, "POST", "/api/v1/builds/"+cancelBuild.BuildID.String()+"/cancel", map[string]any{}, &cancelled)
	if cancelled.Status != "failed" || cancelled.ErrorCode != "build_cancelled" {
		t.Fatalf("repeat cancel changed terminal state: %+v", cancelled)
	}

	env.expectErr(t, "POST", "/api/v1/works/"+work.ID.String()+"/builds", map[string]any{
		"basis_revision": initialRevision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "desktop",
		"renderer_contract_version": cxrendercontract.WechatHTMLV1,
	}, "version_conflict")
}

func TestCX02BuildSyntaxPreflightAndCursor(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "构建语法预检"}, &work)
	env.mustJSON(t, "PATCH", "/api/v1/works/"+work.ID.String(), map[string]any{
		"viewpoint": "我会说明脚注在发布排版中的兼容性。", "base_revision": work.Revision,
	}, &work)
	var outline Work
	env.mustJSON(t, "PUT", "/api/v1/works/"+work.ID.String()+"/outline", map[string]any{
		"confirm": true, "base_revision": work.Revision,
		"items": []map[string]any{{"heading": "脚注", "key_point": "验证交付前扫描", "material_ids": []string{}}},
	}, &outline)
	section := outline.Sections[0]
	env.mustJSON(t, "PATCH", "/api/v1/sections/"+section.ID.String(), map[string]any{
		"content_md": "脚注测试[^1]\n\n[^1]: 来源", "base_revision": section.Revision,
	}, nil)
	env.mustJSON(t, "GET", "/api/v1/works/"+work.ID.String(), nil, &work)
	status, body := env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", map[string]any{
		"basis_revision": work.Revision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "desktop",
		"renderer_contract_version": cxrendercontract.WechatHTMLV1,
	})
	if status != 422 || !strings.Contains(string(body), `"render_unsupported_syntax"`) || !strings.Contains(string(body), `"footnote"`) {
		t.Fatalf("build must rerun syntax scan and block unsupported syntax: status=%d body=%s", status, body)
	}
	var count int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build WHERE work_id=$1`, work.ID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("syntax-blocked build created %d rows", count)
	}
	section = work.Sections[0]
	env.mustJSON(t, "PATCH", "/api/v1/sections/"+section.ID.String(), map[string]any{
		"content_md": "这是可排版的正文。", "base_revision": section.Revision,
	}, nil)
	env.mustJSON(t, "GET", "/api/v1/works/"+work.ID.String(), nil, &work)

	_, first := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	_, second := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"stable_html"})
	var page struct {
		Items      []map[string]any `json:"items"`
		NextCursor *string          `json:"next_cursor"`
	}
	env.mustJSON(t, "GET", "/api/v1/works/"+work.ID.String()+"/builds?limit=1", nil, &page)
	if len(page.Items) != 1 || page.NextCursor == nil {
		t.Fatalf("first build page = %+v", page)
	}
	var next struct {
		Items []map[string]any `json:"items"`
	}
	env.mustJSON(t, "GET", "/api/v1/works/"+work.ID.String()+"/builds?limit=1&cursor="+url.QueryEscape(*page.NextCursor), nil, &next)
	if len(next.Items) != 1 {
		t.Fatalf("second build page = %+v", next)
	}
	ids := map[string]bool{}
	for _, item := range append(page.Items, next.Items...) {
		ids[fmt.Sprint(item["id"])] = true
	}
	if !ids[first.BuildID.String()] || !ids[second.BuildID.String()] {
		t.Fatalf("cursor pages skipped or repeated a build: ids=%v first=%s second=%s", ids, first.BuildID, second.BuildID)
	}
	if _, err := url.ParseRequestURI("/api/v1/works/" + work.ID.String() + "/builds?cursor=not-a-cursor"); err != nil {
		t.Fatal(err)
	}
	env.expectErr(t, "GET", "/api/v1/works/"+work.ID.String()+"/builds?cursor=not-a-cursor", nil, "validation_failed")
}

func TestCX02ConcurrentBuildCreateUsesOneIdempotencyRow(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "并发构建幂等"}, &work)
	input := map[string]any{
		"basis_revision": work.Revision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "desktop",
		"renderer_contract_version": cxrendercontract.WechatHTMLV1,
	}
	type result struct {
		status int
		body   []byte
	}
	start := make(chan struct{})
	results := make(chan result, 2)
	for i := 0; i < 2; i++ {
		go func() {
			<-start
			status, body := env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", input)
			results <- result{status: status, body: body}
		}()
	}
	close(start)
	var responses []cxBuildCreateResponse
	for i := 0; i < 2; i++ {
		result := <-results
		if result.status != 201 && result.status != 202 {
			t.Fatalf("concurrent create failed: status=%d body=%s", result.status, result.body)
		}
		var response cxBuildCreateResponse
		if err := json.Unmarshal(result.body, &response); err != nil {
			t.Fatalf("decode concurrent create: %v; body=%s", err, result.body)
		}
		responses = append(responses, response)
	}
	if responses[0].BuildID != responses[1].BuildID {
		t.Fatalf("concurrent idempotent requests returned different IDs: %s and %s", responses[0].BuildID, responses[1].BuildID)
	}
	var count int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build WHERE work_id=$1`, work.ID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("concurrent idempotent requests created %d rows", count)
	}
}

func TestCX02BuildArtifactUploadIsPrivateIdempotentAndConflictFailsBuild(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "受控产物上传"}, &work)
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	content := []byte("<!doctype html><html><body>固定快照</body></html>")
	status, body := cxBuildUploadForTest(t, build.BuildID.String(), "html", "article.html", content, "")
	if status != 200 {
		t.Fatalf("upload artifact: status=%d body=%s", status, body)
	}
	var uploaded struct {
		ArtifactID string `json:"artifact_id"`
		SHA256     string `json:"sha256"`
		Bytes      int    `json:"bytes"`
	}
	if err := json.Unmarshal(body, &uploaded); err != nil {
		t.Fatalf("decode artifact response: %v; body=%s", err, body)
	}
	if uploaded.Bytes != len(content) || uploaded.SHA256 == "" || uploaded.ArtifactID == "" {
		t.Fatalf("artifact metadata incomplete: %+v", uploaded)
	}
	var workspaceID uuid.UUID
	var storagePath string
	var artifactID uuid.UUID
	if err := env.srv.db.QueryRow(t.Context(), `SELECT a.workspace_id FROM work w JOIN platform_account a ON a.id=w.account_id WHERE w.id=$1`, work.ID).Scan(&workspaceID); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.db.QueryRow(t.Context(), `SELECT id,storage_path FROM work_build_artifact WHERE build_id=$1`, build.BuildID).Scan(&artifactID, &storagePath); err != nil {
		t.Fatal(err)
	}
	if storagePath != cxBuildStoragePath(workspaceID, build.BuildID, artifactID) {
		t.Fatalf("artifact path is not server generated: %q", storagePath)
	}
	if _, err := os.Stat(filepath.Join(env.srv.cfg.DataDir, filepath.FromSlash(storagePath))); err != nil {
		t.Fatalf("uploaded file missing: %v", err)
	}
	status, retryBody := cxBuildUploadForTest(t, build.BuildID.String(), "html", "article.html", content, "")
	var retry struct {
		ArtifactID string `json:"artifact_id"`
	}
	if status != 200 || json.Unmarshal(retryBody, &retry) != nil || retry.ArtifactID != uploaded.ArtifactID {
		t.Fatalf("same-name/same-bytes retry was not idempotent: status=%d body=%s", status, retryBody)
	}
	var artifactCount int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build_artifact WHERE build_id=$1`, build.BuildID).Scan(&artifactCount); err != nil {
		t.Fatal(err)
	}
	if artifactCount != 1 {
		t.Fatalf("idempotent retry created %d artifact rows", artifactCount)
	}
	status, conflictBody := cxBuildUploadForTest(t, build.BuildID.String(), "html", "article.html", []byte("<html><body>变更</body></html>"), "")
	if status != 409 || !bytes.Contains(conflictBody, []byte(`"artifact_conflict"`)) {
		t.Fatalf("same-name/different-bytes upload must fail the build: status=%d body=%s", status, conflictBody)
	}
	var state, errorCode string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status,error_code FROM work_build WHERE id=$1`, build.BuildID).Scan(&state, &errorCode); err != nil {
		t.Fatal(err)
	}
	if state != "failed" || errorCode != "artifact_conflict" {
		t.Fatalf("conflict did not fail whole build: status=%s error=%s", state, errorCode)
	}
	var detail map[string]any
	env.mustJSON(t, "GET", "/api/v1/builds/"+build.BuildID.String(), nil, &detail)
	serialized, _ := json.Marshal(detail)
	if bytes.Contains(serialized, []byte("storage_path")) || bytes.Contains(serialized, []byte("builds/")) {
		t.Fatalf("build detail leaked local storage path: %s", serialized)
	}
}

func TestCX03CompleteChecksFrozenDOMAndBuildsCleanArtifacts(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "服务端完整性校验"}, &work)
	env.mustJSON(t, "PATCH", "/api/v1/works/"+work.ID.String(), map[string]any{
		"viewpoint": "仅验证固定稿件内容和服务端发布闸门。", "base_revision": work.Revision,
	}, &work)
	var outlined Work
	env.mustJSON(t, "PUT", "/api/v1/works/"+work.ID.String()+"/outline", map[string]any{
		"confirm": true, "base_revision": work.Revision,
		"items": []map[string]any{{"heading": "固定段落", "key_point": "只按当前来源验证", "material_ids": []string{}}},
	}, &outlined)
	section := outlined.Sections[0]
	env.mustJSON(t, "PATCH", "/api/v1/sections/"+section.ID.String(), map[string]any{
		"content_md": "固定快照中的正文。", "base_revision": section.Revision,
	}, nil)
	env.mustJSON(t, "GET", "/api/v1/works/"+work.ID.String(), nil, &work)
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	validHTML := []byte(fmt.Sprintf(`<!doctype html><html><head><meta charset="utf-8"></head><body><section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section></body></html>`, section.ID))
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "html", "article.html", validHTML, ""); status != 200 {
		t.Fatalf("upload base html: status=%d body=%s", status, body)
	}
	completion := cxBuildCompletionForTest(t, build.BuildID.String())
	// 桌面端在 Windows 显示缩放下 devicePixelRatio 可为 1.25：小数必须仍能 canonical 入 manifest。
	completion["renderer_receipt"].(map[string]any)["device_scale_factor"] = 1.25
	status, body := env.do("POST", "/api/v1/builds/"+build.BuildID.String()+"/complete", completion)
	// Q-CX-03 拍板后（90 D-165）：纯净产物无 ERROR/WARN，complete 直接置 built。
	if status != 200 || !bytes.Contains(body, []byte(`"status":"built"`)) {
		t.Fatalf("clean artifacts must complete and build: status=%d body=%s", status, body)
	}
	if bytes.Contains(body, []byte("固定快照中的正文")) {
		t.Fatalf("privacy response must not echo exported source text: %s", body)
	}
	// 后续场景要在同一冻结来源上重新走构建链路，先解除复用索引，避免 create 复用本构建。
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET reusable=false WHERE id=$1`, build.BuildID); err != nil {
		t.Fatal(err)
	}
	var state, errorCode string
	var detail []byte
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status,COALESCE(error_code,''),error_detail FROM work_build WHERE id=$1`, build.BuildID).Scan(&state, &errorCode, &detail); err != nil {
		t.Fatal(err)
	}
	if state != "built" || errorCode != "" {
		t.Fatalf("clean build must be built without error: status=%s error=%s detail=%s", state, errorCode, detail)
	}
	var buildDetail struct {
		Validation   json.RawMessage `json:"validation"`
		DownloadGate map[string]any  `json:"download_gate"`
	}
	env.mustJSON(t, "GET", "/api/v1/builds/"+build.BuildID.String(), nil, &buildDetail)
	if !bytes.Contains(buildDetail.Validation, []byte("report_hash")) || buildDetail.DownloadGate["reason"] != "clear" {
		t.Fatalf("clean built build should expose the validation report and an open download state: %+v", buildDetail)
	}

	_, tampered := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	maliciousHTML := []byte(fmt.Sprintf(`<html><head><link rel="stylesheet" href="https://example.invalid/x.css"></head><body><section><div data-section-id="%s"><h2>固定段落</h2><script>wrong</script><p>固定快照中的正文。</p></div></section></body></html>`, section.ID))
	if status, body := cxBuildUploadForTest(t, tampered.BuildID.String(), "html", "article.html", maliciousHTML, ""); status != 200 {
		t.Fatalf("upload untrusted html for independent validation: status=%d body=%s", status, body)
	}
	status, body = env.do("POST", "/api/v1/builds/"+tampered.BuildID.String()+"/complete", cxBuildCompletionForTest(t, tampered.BuildID.String()))
	if status != 422 || !bytes.Contains(body, []byte(`"html_invalid"`)) {
		t.Fatalf("server did not reject unsafe DOM resources: status=%d body=%s", status, body)
	}
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status,error_code FROM work_build WHERE id=$1`, tampered.BuildID).Scan(&state, &errorCode); err != nil || state != "failed" || errorCode != "html_invalid" {
		t.Fatalf("unsafe artifact did not fail the build: status=%s error=%s err=%v", state, errorCode, err)
	}

	_, stableBuild := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"stable_html"})
	baseHTML := []byte(fmt.Sprintf(`<section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section>`, section.ID))
	stableHTML := []byte(fmt.Sprintf(`<!doctype html><html><head><meta charset="utf-8"><title>服务端完整性校验</title></head><body><section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section></body></html>`, section.ID))
	if status, body := cxBuildUploadForTest(t, stableBuild.BuildID.String(), "html", "source.html", baseHTML, ""); status != 200 {
		t.Fatalf("upload stable source html: status=%d body=%s", status, body)
	}
	if status, body := cxBuildUploadForTest(t, stableBuild.BuildID.String(), "stable_html", "ignored-client-name.html", stableHTML, ""); status != 200 {
		t.Fatalf("upload stable output: status=%d body=%s", status, body)
	}
	var stableName string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT name FROM work_build_artifact WHERE build_id=$1 AND kind='stable_html'`, stableBuild.BuildID).Scan(&stableName); err != nil {
		t.Fatal(err)
	}
	if stableName != fmt.Sprintf("服务端完整性校验-r%d-stable.html", stableBuild.BasisRevision) {
		t.Fatalf("stable HTML name must be generated from frozen title and revision: %q", stableName)
	}
	status, body = env.do("POST", "/api/v1/builds/"+stableBuild.BuildID.String()+"/complete", cxBuildCompletionForTest(t, stableBuild.BuildID.String()))
	if status != 200 || !bytes.Contains(body, []byte(`"status":"built"`)) {
		t.Fatalf("stable HTML should pass DOM/source checks and build under resolved privacy policy: status=%d body=%s", status, body)
	}
}

func TestCX03StableFilenameIsServerSafeAndBounded(t *testing.T) {
	if got := cxBuildStableArtifactName("CON", 9); got != "work-CON-r9-stable.html" {
		t.Fatalf("reserved title did not get a safe file name: %q", got)
	}
	long := strings.Repeat("稿", 120)
	got := cxBuildStableArtifactName(long, 3)
	if strings.ContainsAny(got, `/\\:*?"<>|`) || len([]rune(strings.Split(got, "-r3-stable.html")[0])) != 80 || !strings.HasSuffix(got, "-r3-stable.html") {
		t.Fatalf("generated file name is unsafe or title was not capped at 80 code points: %q", got)
	}
	if got := cxBuildStableArtifactName("a/b\\c", 1); strings.Contains(got, "/") || strings.Contains(got, "\\") {
		t.Fatalf("path separators survived generated filename: %q", got)
	}
}

func TestCX02BuiltArtifactReuseRehashesStoredBytes(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "归档产物复用"}, &work)
	_, original := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	content := []byte("<html><body>same length</body></html>")
	if status, body := cxBuildUploadForTest(t, original.BuildID.String(), "html", "archive.html", content, ""); status != 200 {
		t.Fatalf("upload artifact: status=%d body=%s", status, body)
	}
	var artifactID uuid.UUID
	var storagePath string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT id,storage_path FROM work_build_artifact WHERE build_id=$1`, original.BuildID).Scan(&artifactID, &storagePath); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET status='built',manifest='{}',manifest_sha256=repeat('0',64),finished_at=now(),expires_at=now()+interval '180 days' WHERE id=$1`, original.BuildID); err != nil {
		t.Fatal(err)
	}
	downloadStatus, downloadBody := env.do("GET", "/api/v1/builds/"+original.BuildID.String()+"/artifacts/"+artifactID.String(), nil)
	if downloadStatus != 409 || !bytes.Contains(downloadBody, []byte(`"manifest_invalid"`)) {
		t.Fatalf("direct artifact route must enforce the manifest gate: status=%d body=%s", downloadStatus, downloadBody)
	}
	corrupted := bytes.Replace(content, []byte("same"), []byte("evil"), 1)
	if err := os.WriteFile(filepath.Join(env.srv.cfg.DataDir, filepath.FromSlash(storagePath)), corrupted, 0o600); err != nil {
		t.Fatal(err)
	}
	_, replacement := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	if replacement.BuildID == original.BuildID || replacement.Reused {
		t.Fatalf("corrupted built file was reused: original=%s replacement=%+v", original.BuildID, replacement)
	}
	var status string
	var reusable bool
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status,reusable FROM work_build WHERE id=$1`, original.BuildID).Scan(&status, &reusable); err != nil {
		t.Fatal(err)
	}
	if status != "built" || reusable {
		t.Fatalf("broken historical build should stay built but leave reusable index: status=%s reusable=%v", status, reusable)
	}
}

func TestCX02ArtifactUploadChecksHashAndDeadline(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "上传校验"}, &work)
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	status, body := cxBuildUploadForTest(t, build.BuildID.String(), "html", "wrong.html", []byte("<html></html>"), strings.Repeat("0", 64))
	if status != 422 || !bytes.Contains(body, []byte(`"artifact_hash_mismatch"`)) {
		t.Fatalf("forged artifact hash was not rejected: status=%d body=%s", status, body)
	}
	var artifactCount int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build_artifact WHERE build_id=$1`, build.BuildID).Scan(&artifactCount); err != nil || artifactCount != 0 {
		t.Fatalf("hash mismatch persisted artifact: count=%d err=%v", artifactCount, err)
	}
	var state, errorCode string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status,error_code FROM work_build WHERE id=$1`, build.BuildID).Scan(&state, &errorCode); err != nil || state != "failed" || errorCode != "artifact_hash_mismatch" {
		t.Fatalf("hash mismatch did not fail build: status=%s error=%s err=%v", state, errorCode, err)
	}
	_, expiredBuild := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"stable_html"})
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET created_at=now()-interval '2 hours',deadline_at=now()-interval '1 hour' WHERE id=$1`, expiredBuild.BuildID); err != nil {
		t.Fatal(err)
	}
	status, body = cxBuildUploadForTest(t, expiredBuild.BuildID.String(), "stable_html", "late.html", []byte("<html></html>"), "")
	if status != 409 || !bytes.Contains(body, []byte(`"build_not_running"`)) {
		t.Fatalf("expired build accepted upload: status=%d body=%s", status, body)
	}
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status,error_code FROM work_build WHERE id=$1`, expiredBuild.BuildID).Scan(&state, &errorCode); err != nil || state != "failed" || errorCode != "build_timeout" {
		t.Fatalf("expired build state = %s/%s, err=%v", state, errorCode, err)
	}
}

func TestCX02BuildCleanupRetainsFailedHistoryAndTimesOutRunningBuilds(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "产物清理"}, &work)
	_, failedBuild := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	if status, body := cxBuildUploadForTest(t, failedBuild.BuildID.String(), "html", "cleanup.html", []byte("<html>staging</html>"), ""); status != 200 {
		t.Fatalf("upload staged artifact: status=%d body=%s", status, body)
	}
	var storagePath string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT storage_path FROM work_build_artifact WHERE build_id=$1`, failedBuild.BuildID).Scan(&storagePath); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET status='failed',reusable=false,error_code='build_cancelled',finished_at=now()-interval '25 hours' WHERE id=$1`, failedBuild.BuildID); err != nil {
		t.Fatal(err)
	}
	n, err := env.srv.cleanupCXBuilds(context.Background())
	if err != nil || n != 1 {
		t.Fatalf("cleanup expired failed build: count=%d err=%v", n, err)
	}
	if _, err := os.Stat(filepath.Join(env.srv.cfg.DataDir, filepath.FromSlash(storagePath))); !os.IsNotExist(err) {
		t.Fatalf("staged file still exists after cleanup: err=%v", err)
	}
	var artifactCount int
	var status, cleanupState string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build_artifact WHERE build_id=$1`, failedBuild.BuildID).Scan(&artifactCount); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status,cleanup_state FROM work_build WHERE id=$1`, failedBuild.BuildID).Scan(&status, &cleanupState); err != nil {
		t.Fatal(err)
	}
	if artifactCount != 0 || status != "failed" || cleanupState != "done" {
		t.Fatalf("cleanup should keep failed build history but remove file indexes: artifacts=%d status=%s cleanup=%s", artifactCount, status, cleanupState)
	}
	_, running := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"stable_html"})
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET created_at=now()-interval '2 hours',deadline_at=now()-interval '1 hour' WHERE id=$1`, running.BuildID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.cleanupCXBuilds(context.Background()); err != nil {
		t.Fatal(err)
	}
	var timeoutCode string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status,error_code,cleanup_state FROM work_build WHERE id=$1`, running.BuildID).Scan(&status, &timeoutCode, &cleanupState); err != nil {
		t.Fatal(err)
	}
	if status != "failed" || timeoutCode != "build_timeout" || cleanupState != "active" {
		t.Fatalf("timed-out build was not failed and retained for 24h: %s/%s/%s", status, timeoutCode, cleanupState)
	}
}

func TestCX02HardWorkPurgeRemovesBuildFilesBeforeRows(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "作品删除清理"}, &work)
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "html", "purge.html", []byte("<html>purge</html>"), ""); status != 200 {
		t.Fatalf("upload purge artifact: status=%d body=%s", status, body)
	}
	var storagePath string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT storage_path FROM work_build_artifact WHERE build_id=$1`, build.BuildID).Scan(&storagePath); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work SET deleted_at=now() WHERE id=$1`, work.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.purge(context.Background(), "work", work.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(env.srv.cfg.DataDir, filepath.FromSlash(storagePath))); !os.IsNotExist(err) {
		t.Fatalf("purged work artifact still exists: err=%v", err)
	}
	var count int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build WHERE id=$1`, build.BuildID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("hard purging work retained %d build rows", count)
	}
}

func cxBuildUploadForTest(t *testing.T, buildID, kind, name string, data []byte, claimedHash string) (int, []byte) {
	t.Helper()
	var body bytes.Buffer
	multipartWriter := multipart.NewWriter(&body)
	_ = multipartWriter.WriteField("kind", kind)
	if claimedHash != "" {
		_ = multipartWriter.WriteField("sha256", claimedHash)
	}
	file, err := multipartWriter.CreateFormFile("file", name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := multipartWriter.Close(); err != nil {
		t.Fatal(err)
	}
	response := env.request("POST", "/api/v1/builds/"+buildID+"/artifacts", &body, multipartWriter.FormDataContentType())
	defer response.Body.Close()
	result, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response.StatusCode, result
}

func cxBuildCompletionForTest(t *testing.T, buildID string) map[string]any {
	t.Helper()
	tx, err := env.srv.db.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	var sourceHash, paramsHash string
	var targets []string
	if err := tx.QueryRow(t.Context(), `SELECT source_hash,params_hash,targets FROM work_build WHERE id=$1`, buildID).Scan(&sourceHash, &paramsHash, &targets); err != nil {
		t.Fatal(err)
	}
	rows, err := tx.Query(t.Context(), `SELECT id,kind,name FROM work_build_artifact WHERE build_id=$1 ORDER BY kind,name,id`, buildID)
	if err != nil {
		t.Fatal(err)
	}
	byKind := map[string]map[string]any{}
	for rows.Next() {
		var id, kind, name string
		if err := rows.Scan(&id, &kind, &name); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		byKind[kind] = map[string]any{"artifact_id": id, "kind": kind, "name": name}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		t.Fatal(err)
	}
	rows.Close()
	outputKind := map[string]string{"wechat_html": "html", "stable_html": "stable_html", "long_image": "png", "xhs_cards": "zip"}
	artifacts := []map[string]any{}
	for _, target := range targets {
		if artifact := byKind[outputKind[target]]; artifact != nil {
			artifacts = append(artifacts, artifact)
		}
	}
	return map[string]any{
		"source_hash": sourceHash, "params_hash": paramsHash, "artifacts": artifacts,
		"renderer_receipt": map[string]any{"client": "desktop", "application_version": "test", "renderer_contract_version": cxrendercontract.WechatHTMLV1,
			"chromium_version": "test", "font_family": "test-font", "device_scale_factor": 1, "viewport_width": 1280, "viewport_height": 800},
	}
}

func cxBuildCreateForTest(t *testing.T, workID string, revision int, targets []string) (int, cxBuildCreateResponse) {
	t.Helper()
	var response cxBuildCreateResponse
	status, body := env.do("POST", "/api/v1/works/"+workID+"/builds", map[string]any{
		"basis_revision": revision, "targets": targets, "options": map[string]any{}, "client": "desktop",
		"renderer_contract_version": cxrendercontract.WechatHTMLV1,
	})
	if status != 201 {
		t.Fatalf("create build: status=%d body=%s", status, body)
	}
	if err := json.Unmarshal(body, &response); err != nil {
		t.Fatalf("decode build response: %v; body=%s", err, body)
	}
	return status, response
}

// DEEP-01：复用命中回填 reused_from + 审计；force 跳过复用；跨工作区同哈希行不得命中；停用账号拒绝。
// CF-AW-09（A22 续）：本例要给账号打 status='disabled'。原实现直接改共享 fx.wechat 并靠
// t.Cleanup 恢复：Go 1.24+ 的 t.Context() 在 Cleanup 运行前即被取消，而恢复语句用 _, _ =
// 吞掉错误，共享账号因此长期停留 disabled，后续用例连锁 409「账号已停用，不能新建作品」。
// 改为本例专有的独立 workspace（跨区反例）+ 独立 account（落在会话 workspace，API 的
// a.workspace_id=$2 校验要求）：停用只作用于专有账号，不共享、不依赖任何恢复时点。
func TestDEEP01BuildReuseForceReusedFromAndWorkspaceScope(t *testing.T) {
	ctx := context.Background()
	// 独立 workspace：只承载「跨工作区同哈希不得命中复用」的反向工作区，按 A22 范式
	// 用 context.Background() 显式回收，不与其它用例共用固定名工作区。
	var foreignWS uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO workspace(name) VALUES('CF-AW-09 构建复用跨区验收工作区') RETURNING id`).Scan(&foreignWS); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := env.srv.db.Exec(context.Background(), `DELETE FROM workspace WHERE id=$1`, foreignWS); err != nil {
			t.Error(err)
		}
	})

	// 独立 account：本例创建的作品 / 构建 / 审计全部挂在它下面，Cleanup 显式回收；
	// 停下即删，不再把共享账号的 status 改来改去。
	var account Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
		"platform": "wechat_mp", "name": "CF-AW-09 构建复用隔离账号", "content_format": "long_article",
	}, &account)
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(),
			`DELETE FROM work_build WHERE work_id IN (SELECT id FROM work WHERE account_id=$1)`, account.ID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM work WHERE account_id=$1`, account.ID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM platform_account WHERE id=$1`, account.ID)
	})

	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "DEEP01 构建复用"}, &work)

	_, first := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	status, body := env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", map[string]any{
		"basis_revision": work.Revision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "web",
		"renderer_contract_version": cxrendercontract.WechatHTMLV1,
	})
	var runningReuse cxBuildCreateResponse
	if status != 202 || json.Unmarshal(body, &runningReuse) != nil || !runningReuse.Reused || runningReuse.BuildID != first.BuildID {
		t.Fatalf("running reuse: status=%d body=%s", status, body)
	}
	if runningReuse.ReusedFrom == nil || *runningReuse.ReusedFrom != first.BuildID {
		t.Fatalf("running reuse missing reused_from: %+v", runningReuse)
	}
	var reuseAudits int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM audit_log WHERE action='work_build_reuse' AND target_id=$1`, first.BuildID.String()).Scan(&reuseAudits); err != nil || reuseAudits < 1 {
		t.Fatalf("work_build_reuse audit missing: count=%d err=%v", reuseAudits, err)
	}

	status, body = env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", map[string]any{
		"basis_revision": work.Revision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "web",
		"renderer_contract_version": cxrendercontract.WechatHTMLV1, "force": true,
	})
	var forced cxBuildCreateResponse
	if status != 201 || json.Unmarshal(body, &forced) != nil || forced.Reused || forced.BuildID == first.BuildID {
		t.Fatalf("force create: status=%d body=%s", status, body)
	}
	var oldReusable bool
	if err := env.srv.db.QueryRow(t.Context(), `SELECT reusable FROM work_build WHERE id=$1`, first.BuildID).Scan(&oldReusable); err != nil || oldReusable {
		t.Fatalf("force must clear old reusable: reusable=%v err=%v", oldReusable, err)
	}

	if status, body := cxBuildUploadForTest(t, forced.BuildID.String(), "html", "deep01.html", []byte("<html><body>deep01</body></html>"), ""); status != 200 {
		t.Fatalf("upload: status=%d body=%s", status, body)
	}
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET status='built',manifest='{}',manifest_sha256=repeat('a',64),finished_at=now(),expires_at=now()+interval '180 days' WHERE id=$1`, forced.BuildID); err != nil {
		t.Fatal(err)
	}
	status, body = env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", map[string]any{
		"basis_revision": work.Revision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "desktop",
		"renderer_contract_version": cxrendercontract.WechatHTMLV1,
	})
	var builtReuse cxBuildCreateResponse
	if status != 200 || json.Unmarshal(body, &builtReuse) != nil || !builtReuse.Reused || builtReuse.BuildID != forced.BuildID {
		t.Fatalf("built reuse: status=%d body=%s", status, body)
	}
	if builtReuse.ReusedFrom == nil || *builtReuse.ReusedFrom != forced.BuildID {
		t.Fatalf("built reuse missing reused_from: %+v", builtReuse)
	}

	var homeWS uuid.UUID
	if err := env.srv.db.QueryRow(t.Context(), `SELECT workspace_id FROM work_build WHERE id=$1`, forced.BuildID).Scan(&homeWS); err != nil {
		t.Fatal(err)
	}
	var hitHome, hitForeign int
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build WHERE workspace_id=$1 AND work_id=$2 AND source_hash=$3 AND params_hash=$4 AND reusable AND status IN ('running','built')`,
		homeWS, work.ID, forced.SourceHash, forced.ParamsHash).Scan(&hitHome); err != nil || hitHome != 1 {
		t.Fatalf("home workspace reuse key: count=%d err=%v", hitHome, err)
	}
	if err := env.srv.db.QueryRow(t.Context(), `SELECT count(*) FROM work_build WHERE workspace_id=$1 AND work_id=$2 AND source_hash=$3 AND params_hash=$4 AND reusable AND status IN ('running','built')`,
		foreignWS, work.ID, forced.SourceHash, forced.ParamsHash).Scan(&hitForeign); err != nil || hitForeign != 0 {
		t.Fatalf("foreign workspace must not see reuse key: count=%d err=%v", hitForeign, err)
	}

	// 只停用本例专有账号：不写共享 fixture，也不再注册「恢复状态」的 Cleanup
	//（恢复失败曾让共享账号永久 disabled，见函数头 CF-AW-09 说明）。
	if _, err := env.srv.db.Exec(ctx, `UPDATE platform_account SET status='disabled' WHERE id=$1`, account.ID); err != nil {
		t.Fatal(err)
	}
	status, body = env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", map[string]any{
		"basis_revision": work.Revision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "desktop",
		"renderer_contract_version": cxrendercontract.WechatHTMLV1, "force": true,
	})
	if status != 409 || !bytes.Contains(body, []byte(`"account_inactive"`)) {
		t.Fatalf("disabled account must reject build: status=%d body=%s", status, body)
	}
}

// CF-CX-02：complete 正式路径——错 source/params hash、产物集合不匹配须整次失败且全禁下载；
// 成功路径须 built + canonical manifest + downloadable + download_gate clear。
func TestCX02CompleteInputMismatchKeepsDownloadsClosedAndSuccessOpensGate(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "CF-CX-02 complete 闸门"}, &work)
	env.mustJSON(t, "PATCH", "/api/v1/works/"+work.ID.String(), map[string]any{
		"viewpoint": "校验 complete 输入一致性与失败全禁下载。", "base_revision": work.Revision,
	}, &work)
	var outlined Work
	env.mustJSON(t, "PUT", "/api/v1/works/"+work.ID.String()+"/outline", map[string]any{
		"confirm": true, "base_revision": work.Revision,
		"items": []map[string]any{{"heading": "闸门段落", "key_point": "complete 契约", "material_ids": []string{}}},
	}, &outlined)
	section := outlined.Sections[0]
	env.mustJSON(t, "PATCH", "/api/v1/sections/"+section.ID.String(), map[string]any{
		"content_md": "用于 complete 输入一致性验收的正文。", "base_revision": section.Revision,
	}, nil)
	env.mustJSON(t, "GET", "/api/v1/works/"+work.ID.String(), nil, &work)
	validHTML := []byte(fmt.Sprintf(`<!doctype html><html><head><meta charset="utf-8"></head><body><section><div data-section-id="%s"><h2>闸门段落</h2><p>用于 complete 输入一致性验收的正文。</p></div></section></body></html>`, section.ID))

	assertDownloadsClosed := func(t *testing.T, buildID uuid.UUID) {
		t.Helper()
		var detail struct {
			Status       string           `json:"status"`
			ErrorCode    *string          `json:"error_code"`
			DownloadGate map[string]any   `json:"download_gate"`
			Artifacts    []map[string]any `json:"artifacts"`
			Manifest     json.RawMessage  `json:"manifest"`
		}
		env.mustJSON(t, "GET", "/api/v1/builds/"+buildID.String(), nil, &detail)
		if detail.Status != "failed" {
			t.Fatalf("mismatch must fail the whole build: status=%s", detail.Status)
		}
		if gateAllowed(detail.DownloadGate) {
			t.Fatalf("failed build must keep download gate closed: %+v", detail.DownloadGate)
		}
		for _, artifact := range detail.Artifacts {
			if artifact["downloadable"] == true {
				t.Fatalf("failed build must not mark artifacts downloadable: %+v", artifact)
			}
		}
		if len(detail.Manifest) > 0 && string(detail.Manifest) != "null" {
			t.Fatalf("failed build must not expose a delivery manifest: %s", detail.Manifest)
		}
	}

	// 1) 错 source_hash → build_input_mismatch，全禁下载。
	_, mismatch := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	if status, body := cxBuildUploadForTest(t, mismatch.BuildID.String(), "html", "article.html", validHTML, ""); status != 200 {
		t.Fatalf("upload for hash mismatch: status=%d body=%s", status, body)
	}
	badHash := cxBuildCompletionForTest(t, mismatch.BuildID.String())
	badHash["source_hash"] = strings.Repeat("a", 64)
	status, body := env.do("POST", "/api/v1/builds/"+mismatch.BuildID.String()+"/complete", badHash)
	if status != 409 || !bytes.Contains(body, []byte(`"build_input_mismatch"`)) {
		t.Fatalf("wrong source_hash must fail complete: status=%d body=%s", status, body)
	}
	assertDownloadsClosed(t, mismatch.BuildID)
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET reusable=false WHERE id=$1`, mismatch.BuildID); err != nil {
		t.Fatal(err)
	}

	// 2) 错 params_hash → 同上。
	_, badParams := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	if status, body := cxBuildUploadForTest(t, badParams.BuildID.String(), "html", "article.html", validHTML, ""); status != 200 {
		t.Fatalf("upload for params mismatch: status=%d body=%s", status, body)
	}
	badParamsBody := cxBuildCompletionForTest(t, badParams.BuildID.String())
	badParamsBody["params_hash"] = strings.Repeat("b", 64)
	status, body = env.do("POST", "/api/v1/builds/"+badParams.BuildID.String()+"/complete", badParamsBody)
	if status != 409 || !bytes.Contains(body, []byte(`"build_input_mismatch"`)) {
		t.Fatalf("wrong params_hash must fail complete: status=%d body=%s", status, body)
	}
	assertDownloadsClosed(t, badParams.BuildID)
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET reusable=false WHERE id=$1`, badParams.BuildID); err != nil {
		t.Fatal(err)
	}

	// 3) 产物集合为空 → artifact_set_mismatch，全禁下载。
	_, badSet := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	if status, body := cxBuildUploadForTest(t, badSet.BuildID.String(), "html", "article.html", validHTML, ""); status != 200 {
		t.Fatalf("upload for artifact set mismatch: status=%d body=%s", status, body)
	}
	emptySet := cxBuildCompletionForTest(t, badSet.BuildID.String())
	emptySet["artifacts"] = []map[string]any{}
	status, body = env.do("POST", "/api/v1/builds/"+badSet.BuildID.String()+"/complete", emptySet)
	if status != 422 || !bytes.Contains(body, []byte(`"artifact_set_mismatch"`)) {
		t.Fatalf("empty artifact set must fail complete: status=%d body=%s", status, body)
	}
	assertDownloadsClosed(t, badSet.BuildID)
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET reusable=false WHERE id=$1`, badSet.BuildID); err != nil {
		t.Fatal(err)
	}

	// 4) 成功路径：built + manifest 含 source/params hash + downloadable + gate clear。
	_, clean := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	if status, body := cxBuildUploadForTest(t, clean.BuildID.String(), "html", "article.html", validHTML, ""); status != 200 {
		t.Fatalf("upload clean complete: status=%d body=%s", status, body)
	}
	status, body = env.do("POST", "/api/v1/builds/"+clean.BuildID.String()+"/complete", cxBuildCompletionForTest(t, clean.BuildID.String()))
	if status != 200 || !bytes.Contains(body, []byte(`"status":"built"`)) {
		t.Fatalf("clean complete must build: status=%d body=%s", status, body)
	}
	var success struct {
		Status       string           `json:"status"`
		SourceHash   string           `json:"source_hash"`
		ParamsHash   string           `json:"params_hash"`
		DownloadGate map[string]any   `json:"download_gate"`
		Artifacts    []map[string]any `json:"artifacts"`
		Manifest     json.RawMessage  `json:"manifest"`
		ManifestSHA  string           `json:"manifest_sha256"`
	}
	env.mustJSON(t, "GET", "/api/v1/builds/"+clean.BuildID.String(), nil, &success)
	if success.Status != "built" || success.SourceHash == "" || success.ParamsHash == "" {
		t.Fatalf("built detail missing hashes: %+v", success)
	}
	if !gateAllowed(success.DownloadGate) || success.DownloadGate["reason"] != "clear" {
		t.Fatalf("clean built must open download gate: %+v", success.DownloadGate)
	}
	if len(success.Artifacts) == 0 || success.Artifacts[0]["downloadable"] != true {
		t.Fatalf("clean built artifacts must be downloadable: %+v", success.Artifacts)
	}
	if !bytes.Contains(success.Manifest, []byte(success.SourceHash)) || !bytes.Contains(success.Manifest, []byte(success.ParamsHash)) {
		t.Fatalf("manifest must embed source/params hash: %s", success.Manifest)
	}
	if success.ManifestSHA == "" || !cxBuildManifestHashValid(success.Manifest, success.ManifestSHA) {
		t.Fatalf("manifest sha must match canonical bytes: sha=%s", success.ManifestSHA)
	}
}

// Q-19（docs/41）：构建事务（RepeatableRead，首读 work 行）与并发 PATCH
// touchContent 撞 PostgreSQL 40001 序列化失败时，必须转译为 409 version_conflict
// 而不是漏出 500 internal。多轮采样防止竞态偶发漏测。
// goroutine 内不做任何 t.* 断言（非主 goroutine fatal 会跳过 results 发送造成死锁），
// 全部结果经带缓冲 channel 回主 goroutine 后统一判定。
func TestCX02BuildVersusConcurrentPatchSerializesAsConflict(t *testing.T) {
	for round := 0; round < 6; round++ {
		account := env.accounts(t).wechat
		var work Work
		env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{
			"title": fmt.Sprintf("构建并发回归第%d轮", round+1),
		}, &work)
		baseRevision := work.Revision

		type outcome struct {
			status int
			body   string
		}
		start := make(chan struct{})
		// 构建与 PATCH 的合法状态集重叠（都可能 409），必须用独立通道区分来源。
		buildCh := make(chan outcome, 1)
		patchCh := make(chan outcome, 1)
		go func() {
			<-start
			input := map[string]any{
				"basis_revision": baseRevision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "desktop",
				"renderer_contract_version": cxrendercontract.WechatHTMLV1,
			}
			status, body := env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", input)
			buildCh <- outcome{status, string(body)}
		}()
		go func() {
			<-start
			status, body := env.do("PATCH", "/api/v1/works/"+work.ID.String(), map[string]any{
				"title": fmt.Sprintf("并发改名第%d轮", round+1), "base_revision": baseRevision,
			})
			patchCh <- outcome{status, string(body)}
		}()
		close(start)

		buildOut := <-buildCh
		patchOut := <-patchCh
		if patchOut.status != 200 && patchOut.status != 409 {
			t.Fatalf("round%d: patch status=%d body=%s", round+1, patchOut.status, patchOut.body)
		}
		if buildOut.status != 201 && buildOut.status != 409 {
			t.Fatalf("round%d: 并发构建×PATCH 构建 status=%d body=%s（期望 201 或 409 version_conflict，不得 500）", round+1, buildOut.status, buildOut.body)
		}
		if buildOut.status == 409 {
			if !strings.Contains(buildOut.body, "version_conflict") {
				t.Fatalf("round%d: 409 应为 version_conflict，body=%s", round+1, buildOut.body)
			}
			// 409 后按最新 revision 重试应成功，用户得到明确的“刷新后重建”路径。
			var latest Work
			env.mustJSON(t, "GET", "/api/v1/works/"+work.ID.String(), nil, &latest)
			retryInput := map[string]any{
				"basis_revision": latest.Revision, "targets": []string{"wechat_html"}, "options": map[string]any{}, "client": "desktop",
				"renderer_contract_version": cxrendercontract.WechatHTMLV1,
			}
			retryStatus, retryBody := env.do("POST", "/api/v1/works/"+work.ID.String()+"/builds", retryInput)
			if retryStatus != 201 {
				t.Fatalf("round%d: 409 后按新 revision 重试构建 status=%d body=%s", round+1, retryStatus, retryBody)
			}
		}
	}
}

// D-232：cxTargetAllowed 是 §4.8 规定的逐项等价矩阵（不得按 Workflow/Family 粗粒度重写）。
// 13 形态 × 构建目标全量比对固定期望表，并覆盖任务卡点名的边界：
// card_post/comic 允许 cover_images/pptx/docx、script 全拒、xhs comic 不走 xhs_cards。
func TestD232CXTargetAllowedMatrixEquivalence(t *testing.T) {
	pairs := [][2]string{
		{"wechat_mp", "long_article"}, {"wechat_mp", "qa_article"}, {"wechat_mp", "briefing"},
		{"wechat_mp", "card_post"}, {"wechat_mp", "script"}, {"wechat_mp", "comic"},
		{"xhs", "image_note"}, {"xhs", "list_note"}, {"xhs", "card_post"}, {"xhs", "script"}, {"xhs", "comic"},
		{"toutiao", "long_article"}, {"toutiao", "micro_post"},
	}
	if len(pairs) != 13 {
		t.Fatalf("D-232 available 形态应为 13 个，got %d", len(pairs))
	}
	targets := []string{"wechat_html", "stable_html", "long_image", "xhs_cards", "cover_images", "pptx", "docx"}
	want := func(platform, format, target string) bool {
		switch target {
		case "wechat_html", "stable_html", "long_image":
			return platform == "wechat_mp" && (format == "long_article" || format == "qa_article" || format == "briefing")
		case "xhs_cards":
			return platform == "xhs" && (format == "image_note" || format == "list_note" || format == "card_post")
		case "cover_images", "pptx", "docx":
			return (platform == "wechat_mp" || platform == "xhs") && format != "script" && format != "micro_post"
		}
		return false
	}
	for _, p := range pairs {
		for _, target := range targets {
			got := cxTargetAllowed(p[0], p[1], target)
			if exp := want(p[0], p[1], target); got != exp {
				t.Fatalf("cxTargetAllowed(%s, %s, %s) = %v, want %v", p[0], p[1], target, got, exp)
			}
		}
		if cxTargetAllowed(p[0], p[1], "unknown_target") {
			t.Fatalf("未知构建目标 %s/%s 不应允许", p[0], p[1])
		}
	}
	// 任务卡点名边界逐条复核。
	for _, p := range [][2]string{{"wechat_mp", "card_post"}, {"wechat_mp", "comic"}, {"xhs", "card_post"}, {"xhs", "comic"}} {
		for _, target := range []string{"cover_images", "pptx", "docx"} {
			if !cxTargetAllowed(p[0], p[1], target) {
				t.Fatalf("%s/%s 应允许 %s", p[0], p[1], target)
			}
		}
	}
	for _, p := range [][2]string{{"wechat_mp", "script"}, {"xhs", "script"}} {
		for _, target := range targets {
			if cxTargetAllowed(p[0], p[1], target) {
				t.Fatalf("%s/%s 不应允许任何构建目标 %s", p[0], p[1], target)
			}
		}
	}
	if cxTargetAllowed("xhs", "comic", "xhs_cards") {
		t.Fatal("xhs comic 不应走 xhs_cards")
	}
	if !cxTargetAllowed("xhs", "card_post", "xhs_cards") {
		t.Fatal("xhs card_post 应走 xhs_cards")
	}
}
