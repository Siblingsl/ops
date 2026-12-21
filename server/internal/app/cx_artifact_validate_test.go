package app

import (
	"bytes"
	"image/color"
	"testing"
)

// UB-03-1：长图尺寸 / 分片校验闭环边界测试。
// 宽度边界 779 / 780 / 781px；高度边界 59999 / 60000 / 60001px；分片失败可读错误码。

func TestValidateLongImageDimensionsBoundaries(t *testing.T) {
	cases := []struct {
		name     string
		width    int
		height   int
		wantCode string // "" 表示应通过（nil）
	}{
		{"width 779 rejected", 779, 800, "long_image_width_exceeded"},
		{"width 780 accepted", 780, 800, ""},
		{"width 781 rejected", 781, 800, "long_image_width_exceeded"},
		{"height 59999 accepted", 780, 59_999, ""},
		{"height 60000 accepted", 780, 60_000, ""},
		{"height 60001 rejected", 780, 60_001, "long_image_height_exceeded"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateLongImageDimensions(tc.width, tc.height)
			if tc.wantCode == "" {
				if err != nil {
					t.Fatalf("expected nil, got code %s detail %+v", err.Code, err.Detail)
				}
				return
			}
			if err == nil || err.Code != tc.wantCode {
				t.Fatalf("expected code %s, got %+v", tc.wantCode, err)
			}
		})
	}
}

func TestValidateLongImagePNGHappyPathAndSegmentFailure(t *testing.T) {
	white := color.RGBA{R: 255, G: 255, B: 255, A: 255}
	validPNG := encodeBuildPNG(t, white, true)

	width, height, err := ValidateLongImagePNG("long.png", validPNG)
	if err != nil {
		t.Fatalf("valid 780px PNG rejected: %+v", err)
	}
	if width != 780 || height != 2 {
		t.Fatalf("unexpected decoded dimensions: %dx%d", width, height)
	}

	// 分片失败：纯色无可见内容（渲染管线未产出可辨识图像）。
	solid := encodeBuildPNG(t, white, false)
	if _, _, err := ValidateLongImagePNG("long.png", solid); err == nil || err.Code != "long_image_segment_failed" {
		t.Fatalf("expected long_image_segment_failed for solid PNG, got %+v", err)
	}

	// 分片失败：压缩数据 / CRC 损坏，分段拼装产物不可解码。
	corrupt := append([]byte(nil), validPNG...)
	corrupt[len(corrupt)-1] ^= 0xff
	if _, _, err := ValidateLongImagePNG("long.png", corrupt); err == nil || err.Code != "long_image_segment_failed" {
		t.Fatalf("expected long_image_segment_failed for corrupt PNG, got %+v", err)
	}

	// 非 PNG 签名：格式无效（artifact_invalid），不计入分片失败。
	notPNG := bytes.Repeat([]byte("not-a-png"), 4)
	if _, _, err := ValidateLongImagePNG("long.png", notPNG); err == nil || err.Code != "artifact_invalid" {
		t.Fatalf("expected artifact_invalid, got %+v", err)
	}
}

func TestValidateLongImageReceiptSegments(t *testing.T) {
	// HeightCSS 8001 * DPR 2 = 16002px；最少 ceil(16002/16000)=2 段。
	tooFew := &cxBuildLongImageReceipt{HeightCSS: 8_001, DPR: 2, Segments: 1}
	if err := ValidateLongImageReceiptSegments(tooFew, 16_002); err == nil || err.Code != "long_image_segment_failed" {
		t.Fatalf("expected segment_failed for too few segments, got %+v", err)
	}

	// 实际图像高度与回执不一致（分片拼装截断 / 越界）。
	badHeight := &cxBuildLongImageReceipt{HeightCSS: 8_001, DPR: 2, Segments: 2}
	if err := ValidateLongImageReceiptSegments(badHeight, 16_000); err == nil || err.Code != "long_image_segment_failed" {
		t.Fatalf("expected segment_failed for height mismatch, got %+v", err)
	}

	// 合法回执：1px CSS 高、DPR 2、1 段，实际 2px 高。
	ok := &cxBuildLongImageReceipt{HeightCSS: 1, DPR: 2, Segments: 1}
	if err := ValidateLongImageReceiptSegments(ok, 2); err != nil {
		t.Fatalf("valid receipt rejected: %+v", err)
	}

	if err := ValidateLongImageReceiptSegments(nil, 2); err == nil || err.Code != "long_image_segment_failed" {
		t.Fatalf("expected segment_failed for nil receipt, got %+v", err)
	}
}
