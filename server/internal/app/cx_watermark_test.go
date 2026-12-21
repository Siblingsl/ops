package app

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"
)

// UB-04-2 验收：Logo/水印按安全区与透明度合成；无配置跳过并留痕；同输入两次合成字节一致。

func cxTestComposeSource(t *testing.T) image.Image {
	t.Helper()
	decoded, err := png.Decode(bytes.NewReader(cxTestCardsPNG(t, 1080, 1440)))
	if err != nil {
		t.Fatal(err)
	}
	return decoded
}

func TestCXVisualDNACardComposeDeterministicAndRecordsSkips(t *testing.T) {
	source := cxTestComposeSource(t)
	plan := cxCardComposePlan{
		LogoData:          nil,
		WatermarkText:     "hello",
		WatermarkPosition: "bottom-right",
		WatermarkOpacity:  "0.80",
		WatermarkColor:    "#555555",
		TargetDPI:         72,
	}

	first, report, err := cxComposeCard(source, plan)
	if err != nil {
		t.Fatal(err)
	}
	second, reportAgain, err := cxComposeCard(source, plan)
	if err != nil {
		t.Fatal(err)
	}

	firstBytes, err := cxEncodeCardPNG(first)
	if err != nil {
		t.Fatal(err)
	}
	secondBytes, err := cxEncodeCardPNG(second)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(firstBytes, secondBytes) {
		t.Fatal("同一份输入两次合成的 PNG 必须字节一致（可复现）")
	}
	if !report.LogoSkipped || report.LogoSkipReason != "no_logo_config" {
		t.Fatalf("未配置 Logo 必须跳过并留痕: %+v", report)
	}
	if !report.WatermarkApplied || report.WatermarkSkipped {
		t.Fatalf("有水印文案时必须合成: %+v", report)
	}
	if report.TargetDPI != 72 {
		t.Fatalf("目标 DPI 必须留痕: %+v", report)
	}
	_ = reportAgain
}

func TestCXVisualDNACardComposeWatermarkSkippedWhenEmpty(t *testing.T) {
	source := cxTestComposeSource(t)
	plan := cxCardComposePlan{
		WatermarkText:     "   ",
		WatermarkPosition: "bottom-left",
		WatermarkOpacity:  "0.50",
		WatermarkColor:    "#555555",
	}
	out, report, err := cxComposeCard(source, plan)
	if err != nil {
		t.Fatal(err)
	}
	if !report.WatermarkSkipped || report.WatermarkSkipReason != "empty_watermark" {
		t.Fatalf("空水印文案必须跳过并留痕: %+v", report)
	}
	if !report.LogoSkipped || report.LogoSkipReason != "no_logo_config" {
		t.Fatalf("无 Logo 配置仍应跳过: %+v", report)
	}
	bounds := out.Bounds()
	if bounds.Dx() != 1080 || bounds.Dy() != 1440 {
		t.Fatalf("合成后画布尺寸必须保持不变: %+v", bounds)
	}
}

func TestCXVisualDNACardComposeLogoAppliedInSafeZone(t *testing.T) {
	logo := image.NewRGBA(image.Rect(0, 0, 60, 60))
	for y := 0; y < 60; y++ {
		for x := 0; x < 60; x++ {
			logo.SetRGBA(x, y, color.RGBA{R: 20, G: 90, B: 120, A: 255})
		}
	}
	var logoBuffer bytes.Buffer
	if err := png.Encode(&logoBuffer, logo); err != nil {
		t.Fatal(err)
	}
	source := cxTestComposeSource(t)
	plan := cxCardComposePlan{
		LogoData:          logoBuffer.Bytes(),
		WatermarkText:     "",
		WatermarkPosition: "bottom-right",
		WatermarkOpacity:  "1.00",
		WatermarkColor:    "#555555",
		TargetDPI:         96,
	}
	out, report, err := cxComposeCard(source, plan)
	if err != nil {
		t.Fatal(err)
	}
	if !report.LogoApplied || report.LogoSkipped {
		t.Fatalf("配置 Logo 时必须合成: %+v", report)
	}
	if report.WatermarkApplied || !report.WatermarkSkipped || report.WatermarkSkipReason != "empty_watermark" {
		t.Fatalf("空水印文案必须跳过: %+v", report)
	}
	footer := out.Bounds()
	var logoPixels int
	for y := footer.Max.Y - 80; y < footer.Max.Y; y++ {
		for x := footer.Max.X - 200; x < footer.Max.X; x++ {
			pixel := out.At(x, y)
			r, g, b, _ := pixel.RGBA()
			if r>>8 == 20 && g>>8 == 90 && b>>8 == 120 {
				logoPixels++
			}
		}
	}
	if logoPixels == 0 {
		t.Fatal("Logo 必须按安全区定位到右下角")
	}
}
