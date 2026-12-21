package app

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"testing"
	"time"
)

// B-03 / B-04 接线验收：长图回执分片交叉复核 fail-closed；构建 manifest 记录 DNA provenance
// 与 ZIP 逐文件 sha256/来源清单，下载路径按清单复算核验。

// TestB03LongImageReceiptMismatchRejected 回执分片/拼装高度与实际 PNG 尺寸不一致时，
// complete 必须以 long_image_segment_failed fail-closed，不写入 built。
func TestB03LongImageReceiptMismatchRejected(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	work, sectionID := cxJourneyFrozenSection(t, account, "B-03 回执不一致 fail-closed")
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
		"height_css":             8_001,
		"dpr":                    2,
		"segments":               3,
		"viewport_width":         390,
		"viewport_height":        844,
		"check_scope":            "font_ready,image_decode,layout_stable_2_frames,segment_png_decode,final_png_dimensions,non_uniform_pixels",
		"captured_at":            time.Now().UTC().Format(time.RFC3339Nano),
		"font_family":            "Arial, sans-serif",
	}
	status, body := env.do("POST", "/api/v1/builds/"+build.BuildID.String()+"/complete", payload)
	if status != http.StatusUnprocessableEntity || !bytes.Contains(body, []byte("long_image_segment_failed")) {
		t.Fatalf("mismatched receipt must fail closed: status=%d body=%s", status, body)
	}
	var failedCode string
	if err := env.srv.db.QueryRow(t.Context(), `SELECT error_code FROM work_build WHERE id=$1`, build.BuildID.String()).Scan(&failedCode); err != nil || failedCode != "long_image_segment_failed" {
		t.Fatalf("build must fail with segment_failed: code=%q err=%v", failedCode, err)
	}
}

type cxTestManifestZipRecord struct {
	ArtifactID string                `json:"artifact_id"`
	Kind       string                `json:"kind"`
	Entries    []cxZipManifestEntry  `json:"entries"`
}

// TestB04CardsManifestProvenanceAndZipEntries 组图构建完成后，manifest 必须带渲染 provenance
// 与 ZIP 逐文件 sha256/来源清单；下载 ZIP 按清单复算通过。
func TestB04CardsManifestProvenanceAndZipEntries(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).xhs
	work := env.draftedWork(t, account, "B-04 manifest provenance 与 ZIP 清单")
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

	var detail struct {
		Manifest struct {
			RenderProvenance struct {
				ParamsHash string `json:"params_hash"`
			} `json:"render_provenance"`
			ZipManifest []cxTestManifestZipRecord `json:"zip_manifest"`
		} `json:"manifest"`
	}
	env.mustJSON(t, "GET", "/api/v1/builds/"+created.BuildID.String(), nil, &detail)
	if len(detail.Manifest.RenderProvenance.ParamsHash) != 64 {
		t.Fatalf("render provenance params_hash must be 64-hex: %q", detail.Manifest.RenderProvenance.ParamsHash)
	}
	if len(detail.Manifest.ZipManifest) != 1 {
		t.Fatalf("zip_manifest must carry one record: %+v", detail.Manifest.ZipManifest)
	}
	record := detail.Manifest.ZipManifest[0]
	if len(record.Entries) != len(preview.Cards) {
		t.Fatalf("manifest entries count mismatch: %d", len(record.Entries))
	}
	for index, entry := range record.Entries {
		if len(entry.SHA256) != 64 {
			t.Fatalf("entry %d sha256 must be 64-hex: %q", index, entry.SHA256)
		}
		if entry.Source.CardID == "" || entry.Source.Type == "" {
			t.Fatalf("entry %d source missing: %+v", index, entry.Source)
		}
	}

	// 下载 ZIP：整包哈希已由下载链路校验，再按清单逐文件复算摘要通过。
	response := env.request("GET", "/api/v1/builds/"+created.BuildID.String()+"/artifacts/"+artifactID, nil, "")
	defer response.Body.Close()
	downloaded, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		t.Fatalf("download zip: status=%d body=%s", response.StatusCode, downloaded)
	}
	if ok, reason := cxVerifyZipManifestEntries(downloaded, record.Entries); !ok {
		t.Fatalf("downloaded zip must verify against manifest: %s", reason)
	}
}
