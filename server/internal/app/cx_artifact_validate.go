package app

import (
	"bytes"
	"image/png"
	"net/http"
	"path"
	"strings"
)

// UB-03-1：长图产物尺寸 / 分片校验闭环（B-03，前置 B-02）。
//
// 既有 cxInspectBuildArtifact 内联了 780px 宽 / 60000px 高校验，错误码笼统为
// long_image_invalid；本文件把校验收拢为独立函数并返回可读错误码：
//   - long_image_width_exceeded  超宽/宽度不符（宽必须等于 780px）
//   - long_image_height_exceeded 超高（高不得超过 60000px）
//   - long_image_segment_failed  分片失败（分段解码/拼装损坏，或分片数量与实际图像不一致）
//
// 接线请求：complete 链路与上传检查应改调本文件函数，替换 cx_build_artifacts.go /
// cx_build_validate.go 中的内联尺寸判断；本工单不修改既有文件（见最终报告接线清单）。

const (
	// CXLongImageTargetWidth 长图标准宽度（公众号正文长图口径）。
	CXLongImageTargetWidth = 780
	// CXLongImageMaxHeight 长图高度上限。
	CXLongImageMaxHeight = 60_000
	// cxLongImageMaxPixels 像素预算：780 * 60000，沿用既有解码上限。
	cxLongImageMaxPixels = 46_800_000
	// cxLongImageSegmentMaxPx 单段 PNG 像素高度上限（DPR 2 下沿用既有分段预算）。
	cxLongImageSegmentMaxPx = 16_000
	// cxLongImageSegmentMinPx 单段 PNG 像素高度下限。
	cxLongImageSegmentMinPx = 8_000
)

// ValidateLongImageDimensions 校验长图像素尺寸；尺寸合法返回 nil。
func ValidateLongImageDimensions(width, height int) *cxBuildValidationError {
	if width != CXLongImageTargetWidth {
		return &cxBuildValidationError{
			Status:  http.StatusUnprocessableEntity,
			Code:    "long_image_width_exceeded",
			Message: "长图宽度必须为 780px",
			Detail:  map[string]any{"actual_width": width, "expected_width": CXLongImageTargetWidth},
		}
	}
	if height < 1 || height > CXLongImageMaxHeight {
		return &cxBuildValidationError{
			Status:  http.StatusUnprocessableEntity,
			Code:    "long_image_height_exceeded",
			Message: "长图高度超出 60000px 上限",
			Detail:  map[string]any{"actual_height": height, "max_height": CXLongImageMaxHeight},
		}
	}
	return nil
}

// ValidateLongImagePNG 解码并校验长图 PNG 产物（签名、完整解码、非空非纯色、尺寸边界）；
// 返回实际宽高。解码/拼装损坏归入 long_image_segment_failed。
func ValidateLongImagePNG(name string, data []byte) (int, int, *cxBuildValidationError) {
	extension := strings.ToLower(path.Ext(name))
	if extension != ".png" || len(data) < 8 || !bytes.Equal(data[:8], []byte("\x89PNG\r\n\x1a\n")) {
		return 0, 0, &cxBuildValidationError{Status: http.StatusUnprocessableEntity, Code: "artifact_invalid", Message: "PNG 产物格式无效"}
	}
	config, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width < 1 || config.Height < 1 || int64(config.Width)*int64(config.Height) > cxLongImageMaxPixels {
		return 0, 0, &cxBuildValidationError{Status: http.StatusUnprocessableEntity, Code: "long_image_segment_failed", Message: "PNG 尺寸无法解码或超过像素预算"}
	}
	if dimErr := ValidateLongImageDimensions(config.Width, config.Height); dimErr != nil {
		return 0, 0, dimErr
	}
	decoded, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return 0, 0, &cxBuildValidationError{Status: http.StatusUnprocessableEntity, Code: "long_image_segment_failed", Message: "PNG 图像数据无法完整解码"}
	}
	bounds := decoded.Bounds()
	first := decoded.At(bounds.Min.X, bounds.Min.Y)
	firstR, firstG, firstB, firstA := first.RGBA()
	varies, visible := false, false
	for y := bounds.Min.Y; y < bounds.Max.Y && (!varies || !visible); y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r, g, b, a := decoded.At(x, y).RGBA()
			if r != firstR || g != firstG || b != firstB || a != firstA {
				varies = true
			}
			if a > 0 {
				visible = true
			}
			if varies && visible {
				break
			}
		}
	}
	if !visible || !varies {
		return 0, 0, &cxBuildValidationError{Status: http.StatusUnprocessableEntity, Code: "long_image_segment_failed", Message: "长图没有可辨识的非空图像内容"}
	}
	return config.Width, config.Height, nil
}

// ValidateLongImageReceiptSegments 校验回执分片数量与实际 PNG 尺寸一致。
// 分片预算沿用既有口径：最少 ceil(H/16000) 段，最多 ceil(H/8000) 段；
// 实际图像高度必须等于 HeightCSS * DPR，不一致归入 long_image_segment_failed。
func ValidateLongImageReceiptSegments(receipt *cxBuildLongImageReceipt, actualHeight int) *cxBuildValidationError {
	if receipt == nil {
		return &cxBuildValidationError{Status: http.StatusUnprocessableEntity, Code: "long_image_segment_failed", Message: "缺少长图渲染回执"}
	}
	expectedHeight := receipt.HeightCSS * receipt.DPR
	if actualHeight != expectedHeight {
		return &cxBuildValidationError{
			Status:  http.StatusUnprocessableEntity,
			Code:    "long_image_segment_failed",
			Message: "分片拼装高度与回执不一致",
			Detail:  map[string]any{"actual_height": actualHeight, "expected_height": expectedHeight},
		}
	}
	minSegments := (expectedHeight + cxLongImageSegmentMaxPx - 1) / cxLongImageSegmentMaxPx
	maxSegments := (expectedHeight + cxLongImageSegmentMinPx - 1) / cxLongImageSegmentMinPx
	if receipt.Segments < minSegments || receipt.Segments > maxSegments {
		return &cxBuildValidationError{
			Status:  http.StatusUnprocessableEntity,
			Code:    "long_image_segment_failed",
			Message: "分片数量超出分段预算",
			Detail:  map[string]any{"segments": receipt.Segments, "min_segments": minSegments, "max_segments": maxSegments},
		}
	}
	return nil
}
