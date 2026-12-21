package app

import (
	"archive/zip"
	"bytes"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// UB-03-3：正式下载用户旅程——四类产物（stable_html / long_image / xhs_cards ZIP /
// cover_images ZIP）逐一下载并打开（解码 / 解析）校验。
// 前置 B-02：双条件门禁 flag cx_formal_downloads（OPS_CX_FORMAL_DOWNLOADS=1）+ 扫描器健康。
// 哈希一致性由 B-02 旅程测试 cxJourneyDownloadAndVerify 覆盖；本文件补「打开」校验：
//   - HTML：UTF-8 可解析，含 html 根节点与冻结段落；
//   - PNG：可解码，宽度 780px；
//   - ZIP：条目可打开，每个条目解码为有效 PNG。

func downloadJourneyArtifact(t *testing.T, buildID, artifactID string) []byte {
	t.Helper()
	response := env.request("GET", "/api/v1/builds/"+buildID+"/artifacts/"+artifactID, nil, "")
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		t.Fatalf("download %s: status=%d body=%s", artifactID, response.StatusCode, body)
	}
	return body
}

func openJourneyHTML(t *testing.T, body []byte, sectionID string) {
	t.Helper()
	if !utf8.Valid(body) {
		t.Fatal("stable_html 不是合法 UTF-8")
	}
	text := string(body)
	if !strings.Contains(text, "<html") {
		t.Fatal("stable_html 缺少 html 根节点")
	}
	if sectionID != "" && !strings.Contains(text, sectionID) {
		t.Fatal("stable_html 未包含冻结段落")
	}
}

func openJourneyPNG(t *testing.T, body []byte, wantWidth int) image.Image {
	t.Helper()
	decoded, err := png.Decode(bytes.NewReader(body))
	if err != nil {
		t.Fatalf("PNG 无法解码: %v", err)
	}
	bounds := decoded.Bounds()
	if bounds.Dx() != wantWidth {
		t.Fatalf("PNG 宽度不符: got %d want %d", bounds.Dx(), wantWidth)
	}
	return decoded
}

func openJourneyZIPPNGs(t *testing.T, body []byte, minEntries int) {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		t.Fatalf("ZIP 无法打开: %v", err)
	}
	if len(reader.File) < minEntries {
		t.Fatalf("ZIP 条目不足: %d < %d", len(reader.File), minEntries)
	}
	for _, entry := range reader.File {
		item, err := entry.Open()
		if err != nil {
			t.Fatalf("ZIP 条目 %s 无法打开: %v", entry.Name, err)
		}
		data, err := io.ReadAll(item)
		_ = item.Close()
		if err != nil {
			t.Fatalf("ZIP 条目 %s 读取失败: %v", entry.Name, err)
		}
		decoded, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			t.Fatalf("ZIP 条目 %s 不是有效 PNG: %v", entry.Name, err)
		}
		if decoded.Bounds().Dx() < 1 || decoded.Bounds().Dy() < 1 {
			t.Fatalf("ZIP 条目 %s 尺寸无效", entry.Name)
		}
	}
}

// stable_html 旅程：冻结来源 → 上传基础 HTML 与稳定 HTML → complete 置 built → 下载并打开。
func TestUB03FormalJourneyStableHTMLOpen(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	work, sectionID := cxJourneyFrozenSection(t, account, "UB-03 正式下载-stable")
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"stable_html"})
	baseHTML := []byte(fmt.Sprintf(`<section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section>`, sectionID))
	stableHTML := []byte(fmt.Sprintf(`<!doctype html><html><head><meta charset="utf-8"><title>%s</title></head><body><section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section></body></html>`, work.Title, sectionID))
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "html", "source.html", baseHTML, ""); status != 200 {
		t.Fatalf("upload base html: status=%d body=%s", status, body)
	}
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "stable_html", "stable.html", stableHTML, ""); status != 200 {
		t.Fatalf("upload stable html: status=%d body=%s", status, body)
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
	openJourneyHTML(t, downloadJourneyArtifact(t, build.BuildID.String(), stableEntry.ID), sectionID)
}

// long_image 旅程：冻结来源 → 上传 HTML 与长图 PNG → complete 置 built → 下载并解码。
func TestUB03FormalJourneyLongImageOpen(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	work, sectionID := cxJourneyFrozenSection(t, account, "UB-03 正式下载-长图")
	_, build := cxBuildCreateForTest(t, work.ID.String(), work.Revision, []string{"long_image"})
	baseHTML := []byte(fmt.Sprintf(`<section><div data-section-id="%s"><h2>固定段落</h2><p>固定快照中的正文。</p></div></section>`, sectionID))
	pngData := cxTestCardsPNG(t, 780, 800)
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "html", "source.html", baseHTML, ""); status != 200 {
		t.Fatalf("upload base html: status=%d body=%s", status, body)
	}
	if status, body := cxBuildUploadForTest(t, build.BuildID.String(), "png", "long.png", pngData, ""); status != 200 {
		t.Fatalf("upload long image: status=%d body=%s", status, body)
	}
	payload := cxBuildCompletionForTest(t, build.BuildID.String())
	receipt := payload["renderer_receipt"].(map[string]any)
	receipt["long_image"] = map[string]any{
		"source_hash":            payload["source_hash"],
		"capture_engine":         "chromium-cdp",
		"capture_engine_version": "140.0.0.0",
		"height_css":             8001,
		"dpr":                    2,
		"segments":               3,
		"viewport_width":         390,
		"viewport_height":        844,
		"check_scope":            "font_ready,image_decode,layout_stable_2_frames,segment_png_decode,final_png_dimensions,non_uniform_pixels",
		"captured_at":            time.Now().UTC().Format(time.RFC3339Nano),
		"font_family":            "Arial, sans-serif",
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
	openJourneyPNG(t, downloadJourneyArtifact(t, build.BuildID.String(), pngEntry.ID), 780)
}

// xhs_cards 旅程：预览 → 构建 → 上传 ZIP → complete 置 built → 下载并逐条解码 PNG。
func TestUB03FormalJourneyCardsZipOpen(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).xhs
	work := env.draftedWork(t, account, "UB-03 正式下载-组图")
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
	var zipEntry *cxJourneyManifestEntry
	for i := range entries {
		if entries[i].Kind == "zip" {
			zipEntry = &entries[i]
		}
	}
	if zipEntry == nil {
		t.Fatalf("zip artifact missing in manifest: %+v", entries)
	}
	cxJourneyDownloadAndVerify(t, created.BuildID.String(), *zipEntry)
	openJourneyZIPPNGs(t, downloadJourneyArtifact(t, created.BuildID.String(), zipEntry.ID), 3)
}

// cover_images 旅程：封面与裁剪 → 构建 → 上传 ZIP → complete 置 built → 下载并逐条解码 PNG。
func TestUB03FormalJourneyCoverZipOpen(t *testing.T) {
	t.Setenv("OPS_CX_FORMAL_DOWNLOADS", "1")
	account := env.accounts(t).wechat
	work := cxTestCoverWork(t, account, "UB-03 正式下载-封面")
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
	var zipEntry *cxJourneyManifestEntry
	for i := range entries {
		if entries[i].Kind == "zip" {
			zipEntry = &entries[i]
		}
	}
	if zipEntry == nil {
		t.Fatalf("zip artifact missing in manifest: %+v", entries)
	}
	cxJourneyDownloadAndVerify(t, created.BuildID.String(), *zipEntry)
	openJourneyZIPPNGs(t, downloadJourneyArtifact(t, created.BuildID.String(), zipEntry.ID), 2)
}
