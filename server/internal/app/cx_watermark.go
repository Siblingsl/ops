package app

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"net/http"
	"strconv"

	xdraw "golang.org/x/image/draw"
	"golang.org/x/image/font"
	"golang.org/x/image/font/basicfont"
	"golang.org/x/image/math/fixed"
)

// UB-04-2：导出合成器。
//
// 在既有卡片渲染管线产出的卡片图上叠加 Logo 与水印：按安全区定位、按配置透明度混合、
// 记录目标 DPI；未配置 Logo 或水印文案为空时跳过对应合成并在报告中留痕。
// 合成过程不读取时钟、不引入随机数，同一份输入两次合成结果字节一致。

const (
	// cxCardComposeSafeZoneFraction 是安全区边距占卡片边长的比例。
	cxCardComposeSafeZoneFraction = 0.06
	// cxCardComposeLogoMaxFraction 是 Logo 最大宽度占卡片宽度的比例。
	cxCardComposeLogoMaxFraction = 0.22
	// cxCardComposeLogoMaxHeightFraction 是 Logo 最大高度占卡片高度的比例。
	cxCardComposeLogoMaxHeightFraction = 0.14
)

// cxCardComposePlan 描述一次 Logo/水印叠加的确定性参数。
type cxCardComposePlan struct {
	// LogoData 是账号级 Logo 图片字节；为空表示未配置 Logo，跳过 Logo 合成。
	LogoData []byte
	// WatermarkText 是水印文案；为空表示跳过水印合成。
	WatermarkText     string
	WatermarkPosition string
	WatermarkOpacity  string
	WatermarkColor    string
	// TargetDPI 记录渲染回执对应的 DPI（仅留痕，不据此重采样画布）。
	TargetDPI int
}

// cxCardComposeReport 记录 Logo/水印各自是否合成、跳过原因与目标 DPI。
type cxCardComposeReport struct {
	LogoApplied         bool   `json:"logo_applied"`
	LogoSkipped         bool   `json:"logo_skipped"`
	LogoSkipReason      string `json:"logo_skip_reason,omitempty"`
	WatermarkApplied    bool   `json:"watermark_applied"`
	WatermarkSkipped    bool   `json:"watermark_skipped"`
	WatermarkSkipReason string `json:"watermark_skip_reason,omitempty"`
	TargetDPI           int    `json:"target_dpi"`
}

// cxCardComposeOpacity 解析透明度两位小数字符串，返回 0..1 的浮点值；非法值按 1 处理。
func cxCardComposeOpacity(raw string) float64 {
	value, err := strconv.ParseFloat(raw, 64)
	if err != nil || value < 0 || value > 1 {
		return 1
	}
	return value
}

// cxComposeCard 在源图上按计划叠加 Logo 与水印，返回合成后的图与留痕报告。
func cxComposeCard(source image.Image, plan cxCardComposePlan) (image.Image, cxCardComposeReport, error) {
	bounds := source.Bounds()
	dst := image.NewRGBA(bounds)
	draw.Draw(dst, bounds, source, bounds.Min, draw.Src)

	report := cxCardComposeReport{TargetDPI: plan.TargetDPI}

	if len(plan.LogoData) == 0 {
		report.LogoSkipped = true
		report.LogoSkipReason = "no_logo_config"
	} else {
		logo, err := decodeCardComposeLogo(plan.LogoData)
		if err != nil {
			return nil, cxCardComposeReport{}, err
		}
		opacity := cxCardComposeOpacity(plan.WatermarkOpacity)
		overlayLogo(dst, logo, bounds, opacity)
		report.LogoApplied = true
	}

	watermark := bytes.TrimSpace([]byte(plan.WatermarkText))
	if len(watermark) == 0 {
		report.WatermarkSkipped = true
		report.WatermarkSkipReason = "empty_watermark"
	} else {
		drawWatermark(dst, plan, bounds)
		report.WatermarkApplied = true
	}
	return dst, report, nil
}

func decodeCardComposeLogo(data []byte) (image.Image, error) {
	logo, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "视觉 DNA Logo 图片无法解码")
	}
	return logo, nil
}

// overlayLogo 把 Logo 按安全区缩放到右下角框内，按透明度混合到目标画布。
func overlayLogo(dst *image.RGBA, logo image.Image, bounds image.Rectangle, opacity float64) {
	logoBounds := logo.Bounds()
	maxW := int(float64(bounds.Dx()) * cxCardComposeLogoMaxFraction)
	maxH := int(float64(bounds.Dy()) * cxCardComposeLogoMaxHeightFraction)
	scale := 1.0
	if logoBounds.Dx() > 0 && logoBounds.Dy() > 0 {
		scale = min(float64(maxW)/float64(logoBounds.Dx()), float64(maxH)/float64(logoBounds.Dy()), 1)
	}
	w := max(1, int(float64(logoBounds.Dx())*scale))
	h := max(1, int(float64(logoBounds.Dy())*scale))
	padding := int(float64(bounds.Dx()) * cxCardComposeSafeZoneFraction)
	x := bounds.Max.X - padding - w
	y := bounds.Max.Y - padding - h
	logoLayer := image.NewRGBA(image.Rect(0, 0, w, h))
	xdraw.CatmullRom.Scale(logoLayer, logoLayer.Bounds(), logo, logoBounds, draw.Over, nil)
	if opacity < 1 {
		applyLayerOpacity(logoLayer, opacity)
	}
	draw.Draw(dst, image.Rect(x, y, x+w, y+h), logoLayer, logoLayer.Bounds().Min, draw.Over)
}

// applyLayerOpacity 按比例调低图层每个像素的 alpha（用于 Logo 透明度混合）。
func applyLayerOpacity(layer *image.RGBA, opacity float64) {
	bounds := layer.Bounds()
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			current := layer.RGBAAt(x, y)
			current.A = uint8(float64(current.A) * opacity)
			layer.SetRGBA(x, y, current)
		}
	}
}

// drawWatermark 在左下角或右下角绘制水印文案；颜色取 DNA muted 并按透明度混合。
func drawWatermark(dst *image.RGBA, plan cxCardComposePlan, bounds image.Rectangle) {
	opacity := cxCardComposeOpacity(plan.WatermarkOpacity)
	muted := parseComposeHex(plan.WatermarkColor)
	ink := color.NRGBA{R: muted.R, G: muted.G, B: muted.B, A: uint8(float64(255) * opacity)}
	padding := int(float64(bounds.Dx()) * cxCardComposeSafeZoneFraction)
	face := basicfont.Face7x13
	advance := font.MeasureString(face, plan.WatermarkText)
	textWidth := advance.Ceil()
	var dot fixed.Point26_6
	if plan.WatermarkPosition == "bottom-left" {
		dot = fixed.P(bounds.Min.X+padding, bounds.Max.Y-padding-face.Descent)
	} else {
		dot = fixed.P(bounds.Max.X-padding-textWidth, bounds.Max.Y-padding-face.Descent)
	}
	drawer := &font.Drawer{
		Dst:  dst,
		Src:  image.NewUniform(ink),
		Face: face,
		Dot:  dot,
	}
	drawer.DrawString(plan.WatermarkText)
}

// parseComposeHex 解析 #RRGGBB 为不透明颜色；非法值回退深灰。
func parseComposeHex(value string) color.RGBA {
	if len(value) != 7 || value[0] != '#' {
		return color.RGBA{R: 85, G: 85, B: 85, A: 255}
	}
	parse := func(offset int) uint8 {
		high, low := hexDigit(value[offset+1]), hexDigit(value[offset+2])
		return uint8(high<<4 | low)
	}
	return color.RGBA{R: parse(0), G: parse(2), B: parse(4), A: 255}
}

func hexDigit(char byte) uint8 {
	switch {
	case char >= '0' && char <= '9':
		return uint8(char - '0')
	case char >= 'a' && char <= 'f':
		return uint8(char - 'a' + 10)
	case char >= 'A' && char <= 'F':
		return uint8(char - 'A' + 10)
	default:
		return 0
	}
}

// cxEncodeCardPNG 把合成后的图确定性编码为 PNG 字节（不写时间戳与随机元数据）。
func cxEncodeCardPNG(img image.Image) ([]byte, error) {
	var output bytes.Buffer
	if err := png.Encode(&output, img); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}
