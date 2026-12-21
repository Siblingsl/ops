package app

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/google/uuid"
)

// UB-04-1 验收：DNA 字段 → 渲染参数解析；同输入两次解析摘要一致；DNA 变更产物摘要变化；
// 版本缺失返回明确错误。

func cxTestDNATokens() cxVisualDNATokens {
	return cxVisualDNATokens{
		Schema:    "ops.visual-dna/v1",
		Palette:   cxVisualDNAPalette{Primary: "#1B5E20", Secondary: "#1565C0", Background: "#FFFFFF", Text: "#212121", Muted: "#555555"},
		FontStack: "system-sans", Radius: 12, SpacingScale: "1.00", LogoAssetID: nil,
		Watermark:           cxVisualDNAWatermark{Text: "原创", Position: "bottom-right", Opacity: "0.80"},
		CardTemplateDefault: "editorial", CardRatioDefault: "3:4", EndCopy: "关注我",
	}
}

func TestCXVisualDNARenderParamsDefaultResolutionIsReproducible(t *testing.T) {
	ctx := context.Background()
	tx, err := env.srv.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)

	first, provenance, err := cxResolveRenderParams(ctx, tx, uuid.Nil, nil)
	if err != nil {
		t.Fatalf("default resolution failed: %v", err)
	}
	second, provenanceAgain, err := cxResolveRenderParams(ctx, tx, uuid.Nil, nil)
	if err != nil {
		t.Fatalf("second default resolution failed: %v", err)
	}
	if first != second {
		t.Fatalf("default render params differ across resolutions: %+v vs %+v", first, second)
	}
	if provenance.ParamsHash != provenanceAgain.ParamsHash || len(provenance.ParamsHash) != 64 {
		t.Fatalf("params hash must be stable 64-hex: %+v", provenance)
	}
	if provenance.DNAVersion != nil || provenance.TokensHash != "" {
		t.Fatalf("default provenance must carry no DNA version: %+v", provenance)
	}
	if first.Template != "editorial" || first.Ratio != "3:4" || first.FontStack != "system-sans" {
		t.Fatalf("default params mismatch: %+v", first)
	}
}

func TestCXVisualDNARenderParamsResolvesStoredVersionAndRejectsMissing(t *testing.T) {
	account := cxTestCardsDNAAccount(t, "渲染参数解析验收账号")
	path := "/api/v1/accounts/" + account.ID.String() + "/visual-dna"
	tokens := cxTestDNATokens()
	body := map[string]any{
		"schema":     tokens.Schema,
		"palette":    tokens.Palette,
		"font_stack": tokens.FontStack, "radius": tokens.Radius, "spacing_scale": tokens.SpacingScale, "logo_asset_id": nil,
		"watermark":             tokens.Watermark,
		"card_template_default": tokens.CardTemplateDefault, "card_ratio_default": tokens.CardRatioDefault, "end_copy": tokens.EndCopy,
	}
	status, resp := env.do("PUT", path, map[string]any{"base_version": 0, "tokens": body})
	if status != 201 {
		t.Fatalf("save visual DNA: status=%d body=%s", status, resp)
	}
	var saved struct {
		Version    int64  `json:"version"`
		TokensHash string `json:"tokens_hash"`
	}
	if err := json.Unmarshal(resp, &saved); err != nil {
		t.Fatal(err)
	}

	tx, err := env.srv.db.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())

	params, provenance, err := cxResolveRenderParams(t.Context(), tx, account.ID, &saved.Version)
	if err != nil {
		t.Fatalf("resolve stored DNA version: %v", err)
	}
	if provenance.DNAVersion == nil || *provenance.DNAVersion != saved.Version {
		t.Fatalf("provenance must record DNA version: %+v", provenance)
	}
	if provenance.TokensHash != saved.TokensHash || provenance.SourceHash != saved.TokensHash {
		t.Fatalf("provenance tokens/source hash mismatch: %+v", provenance)
	}
	if params.EndCopy != tokens.EndCopy || params.WatermarkText != tokens.Watermark.Text || params.Primary != tokens.Palette.Primary {
		t.Fatalf("resolved params mismatch: %+v", params)
	}
	if provenance.ParamsHash == "" {
		t.Fatal("params hash must be recorded")
	}

	missing := int64(999)
	if _, _, err := cxResolveRenderParams(t.Context(), tx, account.ID, &missing); err == nil {
		t.Fatal("missing DNA version must fail explicitly")
	} else if apiErr, ok := err.(*APIError); !ok || apiErr.Code != "visual_dna_unavailable" {
		t.Fatalf("missing version error must be visual_dna_unavailable: %v", err)
	}
}

func TestCXVisualDNARenderParamsChangeAltersProductHash(t *testing.T) {
	base := cxTestDNATokens()
	other := base
	other.Palette.Primary = "#0D47A1"

	paramsBase, err := cxRenderParamsFromTokens(base)
	if err != nil {
		t.Fatal(err)
	}
	hashBase, err := cxRenderParamsHash(paramsBase)
	if err != nil {
		t.Fatal(err)
	}
	paramsOther, err := cxRenderParamsFromTokens(other)
	if err != nil {
		t.Fatal(err)
	}
	hashOther, err := cxRenderParamsHash(paramsOther)
	if err != nil {
		t.Fatal(err)
	}
	if hashBase == hashOther {
		t.Fatal("DNA 调色板变更后参数摘要必须变化")
	}
	if paramsBase.Primary == paramsOther.Primary {
		t.Fatal("resolved primary must reflect the changed token")
	}

	invalid := base
	invalid.Palette.Text = "#BBBBBB"
	if _, err := cxRenderParamsFromTokens(invalid); err == nil {
		t.Fatal("对比度不足的 DNA 令牌必须被拒绝")
	}
}
