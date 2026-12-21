package app

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"strings"
	"testing"

	"ops/internal/cxbuildvalidate"
)

func TestCXPrivacyCanariesCoverPositiveAndNegativeExamples(t *testing.T) {
	if !cxPrivacyRunCanaries() || !cxPrivacyStartupHealthy {
		t.Fatalf("privacy scanner self-test failures: %v", cxPrivacyCanaryFailures())
	}
}

// Q-CX-03 拍板（90 D-165，2026-11-03）：邮箱/手机号 WARN + 本人确认；ERROR 仍一律阻断。
// 报告必须继续遮蔽敏感原文；纯 WARN 构建可以 complete，由下载门禁做本人知悉确认。
func TestCXPrivacyReportMasksFindingsAndWarnRequiresAcknowledgement(t *testing.T) {
	secret := "sk-" + strings.Repeat("a", 28)
	snapshot := map[string]any{"work": map[string]any{"title": "联系 reader@example.invalid", "summary": "密钥 " + secret}}
	sections := []cxbuildvalidate.Section{{ID: "b78bf6bc-24a5-4ec9-a38f-3c833851bc30", Heading: "13812345678", ContentMD: "敏感样例"}}
	artifacts := []cxBuildArtifact{{Kind: "html", Name: "report.html", Data: []byte(`<section><div data-section-id="b78bf6bc-24a5-4ec9-a38f-3c833851bc30"><p>192.168.10.20</p></div></section>`)}}
	result, ready := cxScanBuildArtifacts(snapshot, sections, artifacts)
	if ready {
		t.Fatal("an ERROR finding must keep the build incomplete")
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	serialized := string(encoded)
	for _, raw := range []string{secret, "reader@example.invalid", "13812345678"} {
		if strings.Contains(serialized, raw) {
			t.Fatalf("privacy report leaked sensitive input %q: %s", raw, serialized)
		}
	}
	if !strings.Contains(serialized, `"scanner_ok":true`) || !strings.Contains(serialized, `"policy_ready":true`) || strings.Contains(serialized, "Q-CX-03") {
		t.Fatalf("resolved policy must be reflected in the report: %s", serialized)
	}
	if !strings.Contains(serialized, `"errors":1`) {
		t.Fatalf("credential ERROR must be counted: %s", serialized)
	}

	// 纯 WARN（邮箱/手机号/IP）不再阻断 complete；ready=true，下载侧仍需本人知悉回执。
	warnOnly := map[string]any{"work": map[string]any{"title": "联系 reader@example.invalid", "summary": "普通摘要"}}
	warnResult, warnReady := cxScanBuildArtifacts(warnOnly, sections, artifacts)
	if !warnReady {
		t.Fatal("warn-only findings must not block completion after Q-CX-03 resolution")
	}
	warnEncoded, err := json.Marshal(warnResult)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(warnEncoded), `"level":"warn"`) || !strings.Contains(string(warnEncoded), `"errors":0`) {
		t.Fatalf("warn-only report must stay at warn level: %s", string(warnEncoded))
	}
}

// B-01：隐私报告必须如实给出图片元数据与可见文字覆盖口径；无法安全清理的
// 图片失败关闭，不得静默放行。
func TestPrivacyImageMetadataCoverage(t *testing.T) {
	snapshot := map[string]any{"work": map[string]any{"title": "标题", "summary": "摘要"}}
	sections := []cxbuildvalidate.Section{}

	// HTML-only 构建：没有图片产物 → image_metadata 为 not_scanned。
	htmlArtifacts := []cxBuildArtifact{{Kind: "html", Name: "report.html", Data: []byte("<p>正文</p>")}}
	result, _ := cxScanBuildArtifacts(snapshot, sections, htmlArtifacts)
	coverage, _ := result["coverage"].(map[string]any)
	if got := coverage["image_metadata"]; got != "not_scanned" {
		t.Fatalf("image_metadata = %v, want not_scanned", got)
	}
	if got := coverage["visible_text"]; got != "not_scanned" {
		t.Fatalf("visible_text = %v, want not_scanned", got)
	}

	// 干净 PNG 产物 → checked，扫描器保持就绪。
	var pngBuf bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatal(err)
	}
	pngArtifacts := []cxBuildArtifact{{Kind: "png", Name: "long.png", Data: pngBuf.Bytes()}}
	pngResult, pngReady := cxScanBuildArtifacts(snapshot, sections, pngArtifacts)
	pngCoverage, _ := pngResult["coverage"].(map[string]any)
	if got := pngCoverage["image_metadata"]; got != "checked" {
		t.Fatalf("image_metadata = %v, want checked", got)
	}
	if !pngReady {
		t.Fatal("clean PNG must keep the scanner ready")
	}

	// 畸形 PNG → failed 并失败关闭（ready=false）。
	badPNG := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n', 0x00, 0x00, 0x00, 0x20, 'I', 'H', 'D', 'R'}
	badArtifacts := []cxBuildArtifact{{Kind: "png", Name: "bad.png", Data: badPNG}}
	badResult, badReady := cxScanBuildArtifacts(snapshot, sections, badArtifacts)
	badCoverage, _ := badResult["coverage"].(map[string]any)
	if got := badCoverage["image_metadata"]; got != "failed" {
		t.Fatalf("image_metadata = %v, want failed", got)
	}
	if badReady {
		t.Fatal("malformed image must fail closed instead of being marked ready")
	}
}
