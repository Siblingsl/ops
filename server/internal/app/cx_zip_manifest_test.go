package app

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"testing"

	"github.com/google/uuid"
)

func cxTestManifestGrayPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetRGBA(x, y, color.RGBA{R: 180, G: 180, B: 180, A: 255})
		}
	}
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, img); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

// UB-04-2 验收：ZIP 清单逐文件记录 sha256 与来源；完整性校验通过；篡改与来源错位可被识别。

func cxTestManifestCards() ([]cxCardsBuildOption, []string) {
	sectionID := uuid.New()
	sectionRef := "section:" + sectionID.String()
	cards := []cxCardsBuildOption{
		{CardID: "cover-1", Type: "cover", SectionIDs: []uuid.UUID{sectionID}, Headline: "封面",
			Body: json.RawMessage(`"封面正文"`), AssetIDs: []uuid.UUID{}, SourceRefs: []string{sectionRef}},
		{CardID: "point-1", Type: "point", SectionIDs: []uuid.UUID{sectionID}, Headline: "要点",
			Body: json.RawMessage(`"要点正文"`), AssetIDs: []uuid.UUID{}, SourceRefs: []string{sectionRef}},
		{CardID: "end-1", Type: "end", SectionIDs: []uuid.UUID{sectionID}, Headline: "结尾",
			Body: json.RawMessage(`"结尾正文"`), AssetIDs: []uuid.UUID{}, SourceRefs: []string{sectionRef}},
	}
	names := []string{"01-cover.png", "02-point-1.png", "03-end.png"}
	return cards, names
}

func TestCXBuildArtifactZipManifestBuildsAndVerifies(t *testing.T) {
	cards, names := cxTestManifestCards()
	files := [][]byte{
		cxTestCardsPNG(t, 1080, 1440),
		cxTestCardsPNG(t, 1080, 1440),
		cxTestCardsPNG(t, 1080, 1440),
	}
	archive := cxTestCardsZIP(t, names, files)

	options := cxBuildCardsOptions{
		Template: "editorial", Ratio: "3:4", DNAVersion: nil, Cards: cards, TemplateVersion: cxCardsTemplateVersion,
	}
	manifest, apiErr := cxBuildCardsZipManifest(archive, options)
	if apiErr != nil {
		t.Fatalf("build manifest: %v", apiErr)
	}
	if len(manifest) != len(cards) {
		t.Fatalf("manifest entry count mismatch: %d", len(manifest))
	}
	for index, entry := range manifest {
		if entry.Name != names[index] || entry.Bytes != int64(len(files[index])) || len(entry.SHA256) != 64 {
			t.Fatalf("manifest entry invalid: %+v", entry)
		}
		if entry.Source.CardID != cards[index].CardID || entry.Source.Type != cards[index].Type {
			t.Fatalf("manifest source mismatch: %+v", entry.Source)
		}
		if len(entry.Source.SectionIDs) != 1 || entry.Source.SectionIDs[0] != cards[index].SectionIDs[0].String() {
			t.Fatalf("manifest source section ids mismatch: %+v", entry.Source)
		}
	}

	ok, reason := cxVerifyCardsZipManifest(archive, options, manifest)
	if !ok || reason != "ok" {
		t.Fatalf("manifest verification must pass: ok=%v reason=%s", ok, reason)
	}
}

func TestCXBuildArtifactZipManifestDetectsTamperAndSourceMismatch(t *testing.T) {
	cards, names := cxTestManifestCards()
	files := [][]byte{
		cxTestCardsPNG(t, 1080, 1440),
		cxTestCardsPNG(t, 1080, 1440),
		cxTestCardsPNG(t, 1080, 1440),
	}
	archive := cxTestCardsZIP(t, names, files)
	options := cxBuildCardsOptions{Template: "editorial", Ratio: "3:4", Cards: cards, TemplateVersion: cxCardsTemplateVersion}
	manifest, _ := cxBuildCardsZipManifest(archive, options)

	// 篡改中间条目负载：替换一张不同配色的卡片 PNG 后，完整性复算必须失败
	//（字节数或摘要任一不一致即拒绝；压缩长度差先触发字节比对，摘要复核随后兜底）。
	altFiles := [][]byte{files[0], cxTestManifestGrayPNG(t, 1080, 1440), files[2]}
	tampered := cxTestCardsZIP(t, names, altFiles)
	if ok, reason := cxVerifyCardsZipManifest(tampered, options, manifest); ok || (reason != "entry_bytes_mismatch" && reason != "entry_sha256_mismatch") {
		t.Fatalf("tampered archive must fail integrity check: ok=%v reason=%s", ok, reason)
	}

	// 来源错位：把首条来源卡片 ID 改写成另一个值，必须识别为 source mismatch。
	mismatched := append([]cxZipManifestEntry(nil), manifest...)
	mismatched[0].Source.CardID = "changed-card"
	if ok, reason := cxVerifyCardsZipManifest(archive, options, mismatched); ok || reason != "entry_source_mismatch" {
		t.Fatalf("source mismatch must fail: ok=%v reason=%s", ok, reason)
	}
}
