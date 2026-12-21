package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/cxcanonicaljson"
)

// UB-04-1：视觉 DNA 字段 → 渲染参数解析器。
//
// DNA 令牌在校验通过后规范化为渲染管线实际消费的参数；解析结果连同 DNA 版本、
// 令牌摘要与参数摘要写入构建快照，保证同一份输入两次构建产物可复现、可追溯。
// 版本缺失或历史摘要失效时返回明确错误，不用近似版本代替。

// cxRenderParams 是 DNA 令牌解析后的规范化渲染参数（模板/颜色/字体/Logo/水印）。
type cxRenderParams struct {
	Template          string     `json:"template"`
	Ratio             string     `json:"ratio"`
	Primary           string     `json:"primary"`
	Secondary         string     `json:"secondary"`
	Background        string     `json:"background"`
	Text              string     `json:"text"`
	Muted             string     `json:"muted"`
	FontStack         string     `json:"font_stack"`
	Radius            int        `json:"radius"`
	SpacingScale      string     `json:"spacing_scale"`
	LogoAssetID       *uuid.UUID `json:"logo_asset_id,omitempty"`
	WatermarkText     string     `json:"watermark_text"`
	WatermarkPosition string     `json:"watermark_position"`
	WatermarkOpacity  string     `json:"watermark_opacity"`
	EndCopy           string     `json:"end_copy"`
}

// cxRenderParamsProvenance 记录一次构建使用的 DNA 版本与各级摘要，供产物复现与归档对照。
type cxRenderParamsProvenance struct {
	DNAVersion *int64 `json:"dna_version,omitempty"`
	// TokensHash 是 DNA 令牌（规范化后）的摘要，与 account_visual_dna.tokens_hash 对齐。
	TokensHash string `json:"tokens_hash,omitempty"`
	// SourceHash 冻结本次渲染所依据的 DNA 来源摘要（同 TokensHash，保留快照契约字段名）。
	SourceHash string `json:"source_hash,omitempty"`
	// ParamsHash 是解析后渲染参数的摘要；参数未变时两次构建该值一致。
	ParamsHash string `json:"params_hash"`
}

// cxDefaultRenderTokens 返回未配置 DNA 时的内置默认令牌，与渲染器 defaultTokens 对齐。
func cxDefaultRenderTokens() cxVisualDNATokens {
	return cxVisualDNATokens{
		Schema:    "ops.visual-dna/v1",
		Palette:   cxVisualDNAPalette{Primary: "#2F5D62", Secondary: "#1565C0", Background: "#FFFFFF", Text: "#212121", Muted: "#555555"},
		FontStack: "system-sans", Radius: 12, SpacingScale: "1.00", LogoAssetID: nil,
		Watermark:           cxVisualDNAWatermark{Text: "", Position: "bottom-right", Opacity: "0.00"},
		CardTemplateDefault: "editorial", CardRatioDefault: "3:4", EndCopy: "",
	}
}

// cxRenderParamsFromTokens 把已校验的 DNA 令牌规范化为渲染参数；令牌自身校验失败时返回明确错误。
func cxRenderParamsFromTokens(tokens cxVisualDNATokens) (cxRenderParams, error) {
	if err := tokens.validate(); err != nil {
		return cxRenderParams{}, err
	}
	return cxRenderParams{
		Template:          tokens.CardTemplateDefault,
		Ratio:             tokens.CardRatioDefault,
		Primary:           tokens.Palette.Primary,
		Secondary:         tokens.Palette.Secondary,
		Background:        tokens.Palette.Background,
		Text:              tokens.Palette.Text,
		Muted:             tokens.Palette.Muted,
		FontStack:         tokens.FontStack,
		Radius:            tokens.Radius,
		SpacingScale:      tokens.SpacingScale,
		LogoAssetID:       tokens.LogoAssetID,
		WatermarkText:     tokens.Watermark.Text,
		WatermarkPosition: tokens.Watermark.Position,
		WatermarkOpacity:  tokens.Watermark.Opacity,
		EndCopy:           tokens.EndCopy,
	}, nil
}

// cxRenderParamsHash 计算规范化渲染参数的 canonical JSON SHA-256 摘要。
func cxRenderParamsHash(params cxRenderParams) (string, error) {
	raw, err := cxcanonicaljson.Marshal(params)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}

// cxResolveRenderParams 按 DNA 版本解析渲染参数；version 为 nil 时回退内置默认令牌。
// 版本不存在、历史令牌无法解码或摘要不符时返回明确错误。
func cxResolveRenderParams(ctx context.Context, q pgx.Tx, accountID uuid.UUID, version *int64) (cxRenderParams, cxRenderParamsProvenance, error) {
	if version == nil {
		params, err := cxRenderParamsFromTokens(cxDefaultRenderTokens())
		if err != nil {
			return cxRenderParams{}, cxRenderParamsProvenance{}, err
		}
		paramsHash, err := cxRenderParamsHash(params)
		if err != nil {
			return cxRenderParams{}, cxRenderParamsProvenance{}, err
		}
		return params, cxRenderParamsProvenance{ParamsHash: paramsHash}, nil
	}
	snapshot, err := cxLoadVisualDNAForBuild(ctx, q, accountID, *version)
	if err != nil {
		return cxRenderParams{}, cxRenderParamsProvenance{}, err
	}
	snap, ok := snapshot.(cxVisualPlanDNASnapshot)
	if !ok {
		return cxRenderParams{}, cxRenderParamsProvenance{}, apiErr(http.StatusInternalServerError, "visual_dna_invalid_history", "所选视觉 DNA 历史版本格式无法验证")
	}
	params, err := cxRenderParamsFromTokens(snap.Tokens)
	if err != nil {
		return cxRenderParams{}, cxRenderParamsProvenance{}, err
	}
	paramsHash, err := cxRenderParamsHash(params)
	if err != nil {
		return cxRenderParams{}, cxRenderParamsProvenance{}, err
	}
	provenance := cxRenderParamsProvenance{
		DNAVersion: version,
		TokensHash: snap.TokensHash,
		SourceHash: snap.TokensHash,
		ParamsHash: paramsHash,
	}
	return params, provenance, nil
}

// cxResolveBuildProvenance 解析渲染参数并返回服务端核验过的 DNA provenance；
// 失败时返回 *APIError，供 complete 链路 fail-closed。
func cxResolveBuildProvenance(ctx context.Context, q pgx.Tx, accountID uuid.UUID, dnaVersion *int64) (cxRenderParamsProvenance, *APIError) {
	_, provenance, err := cxResolveRenderParams(ctx, q, accountID, dnaVersion)
	if err != nil {
		var apiErrValue *APIError
		if !errors.As(err, &apiErrValue) {
			apiErrValue = apiErr(http.StatusInternalServerError, "visual_dna_invalid_history", "渲染参数解析失败")
		}
		return cxRenderParamsProvenance{}, apiErrValue
	}
	return provenance, nil
}
