package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"testing"
	"time"

	"ops/internal/cxcanonicaljson"
)

// UB-02-4：complete → 正式下载四类产物的真实旅程 + 内容哈希校验；flag 关对照。

type cxJourneyManifestEntry struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	MIME   string `json:"mime"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}

func cxJourneyManifestEntries(t *testing.T, buildID string) []cxJourneyManifestEntry {
	t.Helper()
	var detail struct {
		Manifest struct {
			Artifacts []cxJourneyManifestEntry `json:"artifacts"`
		} `json:"manifest"`
	}
	env.mustJSON(t, "GET", "/api/v1/builds/"+buildID, nil, &detail)
	return detail.Manifest.Artifacts
}

// cxJourneyDownloadAndVerify 下载指定产物并比对：响应体哈希 == manifest 摘要 == 响应头摘要。
func cxJourneyDownloadAndVerify(t *testing.T, buildID string, entry cxJourneyManifestEntry) {
	t.Helper()
	response := env.request("GET", "/api/v1/builds/"+buildID+"/artifacts/"+entry.ID, nil, "")
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != 200 {
		t.Fatalf("download %s: status=%d body=%s", entry.Name, response.StatusCode, body)
	}
	sum := sha256.Sum256(body)
	actual := hex.EncodeToString(sum[:])
	if actual != entry.SHA256 {
		t.Fatalf("artifact %s body hash mismatch: %s vs manifest %s", entry.Name, actual, entry.SHA256)
	}
	if response.Header.Get("X-Content-SHA256") != entry.SHA256 {
		t.Fatalf("artifact %s header hash mismatch: %s", entry.Name, response.Header.Get("X-Content-SHA256"))
	}
	if int64(len(body)) != entry.Bytes {
		t.Fatalf("artifact %s bytes mismatch: %d vs %d", entry.Name, len(body), entry.Bytes)
	}
}

// 冻结快照：一个段落、固定正文，返回作品与段落 ID。
func cxJourneyFrozenSection(t *testing.T, account Account, title string) (Work, string) {
	t.Helper()
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": title}, &work)
	env.mustJSON(t, "PATCH", "/api/v1/works/"+work.ID.String(), map[string]any{
		"viewpoint": "仅验证固定快照与正式下载链路。", "base_revision": work.Revision,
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
	return work, section.ID.String()
}

// stable_html 完整旅程：冻结来源 → 上传产物 → complete 置 built → 下载 stable_html 并校验哈希。
func TestCXFormalJourneyStableHTMLCompleteAndDownload(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	const title = "正式下载旅程-stable"
	work, sectionID := cxJourneyFrozenSection(t, account, title)
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"stable_html"})
	baseHTML := []byte(fmt.Sprintf(`<section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section>`, sectionID))
	stableHTML := []byte(fmt.Sprintf(`<!doctype html><html><head><meta charset="utf-8"><title>%s</title></head><body><section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section></body></html>`, title, sectionID))
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "html", "source.html", baseHTML, ""); status != 200 {
		t.Fatalf("upload base html: status=%d body=%s", status, body)
	}
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "stable_html", "ignored-client-name.html", stableHTML, ""); status != 200 {
		t.Fatalf("upload stable output: status=%d body=%s", status, body)
	}
	status, body := env.do("POST", "/api/v1/builds/"+build.BuildID.String()+"/complete", cxBuildCompletionForTest(t, build.BuildID.String()))
	if status != 200 || !bytes.Contains(body, []byte(`"status":"built"`)) {
		t.Fatalf("stable build must complete: status=%d body=%s", status, body)
	}
	entries := cxJourneyManifestEntries(t, build.BuildID.String())
	var stableEntry *cxJourneyManifestEntry
	for i := range entries {
		if entries[i].Kind == "stable_html" {
			stableEntry = &entries[i]
		}
	}
	if stableEntry == nil {
		t.Fatalf("stable_html artifact missing in manifest: %+v", entries)
	}
	cxJourneyDownloadAndVerify(t, build.BuildID.String(), *stableEntry)
}

// xhs_cards 完整旅程：预览 → 构建 → 上传 ZIP → complete → 下载组图包并校验哈希。
func TestCXFormalJourneyCardsCompleteAndDownload(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).xhs
	work := env.draftedWork(t, account, "正式下载旅程-组图")
	preview := cxTestPreviewCards(t, work, cxTestManualCards(work), nil)
	created := cxTestCreateCardsBuild(t, work, preview, preview.Cards)
	names := []string{"01-cover.png", "02-point-1.png", "03-end.png"}
	zipPayload := cxTestCardsZIP(t, names, [][]byte{
		cxTestCardsPNG(t, 1080, 1440), cxTestCardsPNG(t, 1080, 1440), cxTestCardsPNG(t, 1080, 1440),
	})
	if status, body := cxBuildUploadForTest(t, created.BuildID.String(), "zip", "cards.zip", zipPayload, ""); status != 200 {
		t.Fatalf("upload cards zip: status=%d body=%s", status, body)
	}
	artifactID, artifactName := cxTestBuildArtifact(t, created.BuildID.String())
	status, body := cxTestCompleteCardsBuild(t, created.BuildID.String(), artifactID, artifactName, created.SourceHash, created.ParamsHash)
	if status != 200 || !bytes.Contains(body, []byte(`"status":"built"`)) {
		t.Fatalf("cards build must complete: status=%d body=%s", status, body)
	}
	entries := cxJourneyManifestEntries(t, created.BuildID.String())
	if len(entries) != 1 || entries[0].Kind != "zip" {
		t.Fatalf("cards zip artifact missing: %+v", entries)
	}
	cxJourneyDownloadAndVerify(t, created.BuildID.String(), entries[0])
}

// cover_images 完整旅程：封面与裁剪 → 构建 → 上传 ZIP → complete → 下载封面包并校验哈希。
func TestCXFormalJourneyCoverCompleteAndDownload(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	work := cxTestCoverWork(t, account, "正式下载旅程-封面")
	created := cxTestCreateCoverBuild(t, work, []string{"wechat_235", "wechat_square"})
	names := []string{"cover-wechat_235-900x383.png", "cover-wechat_square-383x383.png"}
	payload := cxTestCardsZIP(t, names, [][]byte{cxTestCardsPNG(t, 900, 383), cxTestCardsPNG(t, 383, 383)})
	if status, body := cxBuildUploadForTest(t, created.BuildID.String(), "zip", "covers.zip", payload, ""); status != 200 {
		t.Fatalf("upload cover zip: status=%d body=%s", status, body)
	}
	artifactID, artifactName := cxTestBuildArtifact(t, created.BuildID.String())
	status, body := cxTestCompleteCoverBuild(t, created.BuildID.String(), artifactID, artifactName, created.SourceHash, created.ParamsHash)
	if status != 200 || !bytes.Contains(body, []byte(`"status":"built"`)) {
		t.Fatalf("cover build must complete: status=%d body=%s", status, body)
	}
	entries := cxJourneyManifestEntries(t, created.BuildID.String())
	if len(entries) != 1 || entries[0].Kind != "zip" {
		t.Fatalf("cover zip artifact missing: %+v", entries)
	}
	cxJourneyDownloadAndVerify(t, created.BuildID.String(), entries[0])
}

// long_image 完整旅程：冻结来源 → 上传 HTML 与长图 PNG → complete 置 built → 下载 PNG 并校验哈希。
func TestCXFormalJourneyLongImageCompleteAndDownload(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	work, sectionID := cxJourneyFrozenSection(t, account, "正式下载旅程-长图")
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"long_image"})
	baseHTML := []byte(fmt.Sprintf(`<section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section>`, sectionID))
	png := cxTestCardsPNG(t, 780, 800)
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "html", "source.html", baseHTML, ""); status != 200 {
		t.Fatalf("upload base html: status=%d body=%s", status, body)
	}
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "png", "long.png", png, ""); status != 200 {
		t.Fatalf("upload long image: status=%d body=%s", status, body)
	}
	payload := cxBuildCompletionForTest(t, build.BuildID.String())
	receipt := payload["renderer_receipt"].(map[string]any)
	receipt["long_image"] = map[string]any{
		"source_hash":            payload["source_hash"],
		"capture_engine":         "chromium-cdp",
		"capture_engine_version": "140.0.0.0",
		"height_css":             8001,
		"dpr":                     2,
		"segments":                3,
		"viewport_width":          390,
		"viewport_height":         844,
		"check_scope":             "font_ready,image_decode,layout_stable_2_frames,segment_png_decode,final_png_dimensions,non_uniform_pixels",
		"captured_at":             time.Now().UTC().Format(time.RFC3339Nano),
		"font_family":             "Arial, sans-serif",
	}
	status, body := env.do("POST", "/api/v1/builds/"+build.BuildID.String()+"/complete", payload)
	if status != 200 || !bytes.Contains(body, []byte(`"status":"built"`)) {
		t.Fatalf("long image build must complete: status=%d body=%s", status, body)
	}
	entries := cxJourneyManifestEntries(t, build.BuildID.String())
	var pngEntry *cxJourneyManifestEntry
	for i := range entries {
		if entries[i].Kind == "png" {
			pngEntry = &entries[i]
		}
	}
	if pngEntry == nil {
		t.Fatalf("png artifact missing in manifest: %+v", entries)
	}
	cxJourneyDownloadAndVerify(t, build.BuildID.String(), *pngEntry)
}

// flag 关对照：纯净产物 complete 不置 built（scanner_unverified）；已入库构建下载保持关闭。
func TestCXFormalJourneyFlagOffControl(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "0")
	account := env.accounts(t).wechat
	work, sectionID := cxJourneyFrozenSection(t, account, "正式下载对照-关闭")
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"wechat_html"})
	validHTML := []byte(fmt.Sprintf(`<!doctype html><html><head><meta charset="utf-8"></head><body><section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section></body></html>`, sectionID))
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "html", "article.html", validHTML, ""); status != 200 {
		t.Fatalf("upload html: status=%d body=%s", status, body)
	}
	status, body := env.do("POST", "/api/v1/builds/"+build.BuildID.String()+"/complete", cxBuildCompletionForTest(t, build.BuildID.String()))
	if status != 503 || !bytes.Contains(body, []byte(`"scanner_unverified"`)) {
		t.Fatalf("flag off must fail complete with scanner_unverified: status=%d body=%s", status, body)
	}
	var state string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT status FROM work_build WHERE id=$1`, build.BuildID).Scan(&state); err != nil {
		t.Fatal(err)
	}
	if state == "built" {
		t.Fatalf("flag off must not set built: status=%s", state)
	}

	// 对照：即便人工置 built 入库，flag 关时下载门禁仍返回 scanner_unverified。
	manifest := map[string]any{"schema": "ops.build-manifest/v1", "source_hash": build.SourceHash, "targets": []any{"wechat_html"}}
	manifestData, _ := json.Marshal(manifest)
	manifestValue, err := cxcanonicaljson.Parse(manifestData)
	if err != nil {
		t.Fatal(err)
	}
	manifestHash, err := cxcanonicaljson.Hash(manifestValue)
	if err != nil {
		t.Fatal(err)
	}
	validation, _ := json.Marshal(map[string]any{"privacy": cxPrivacyReport{
		ReportHash: "control-report", ScannerOK: true, PolicyReady: true, Level: "clear", Findings: []cxPrivacyFinding{},
	}})
	if _, err := env.srv.db.Exec(t.Context(), `UPDATE work_build SET status='built',manifest=$2::jsonb,manifest_sha256=$3,error_detail=jsonb_build_object('validation',$4::jsonb),finished_at=now(),expires_at=now()+interval '1 hour' WHERE id=$1`,
		build.BuildID, string(manifestData), manifestHash, string(validation)); err != nil {
		t.Fatal(err)
	}
	response := env.request("GET", "/api/v1/builds/"+build.BuildID.String()+"/manifest.json", nil, "")
	defer response.Body.Close()
	controlBody, _ := io.ReadAll(response.Body)
	if response.StatusCode != 409 || !bytes.Contains(controlBody, []byte(`"scanner_unverified"`)) {
		t.Fatalf("flag off download must stay closed: status=%d body=%s", response.StatusCode, controlBody)
	}
}
