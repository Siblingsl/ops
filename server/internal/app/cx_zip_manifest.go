package app

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"

	"github.com/google/uuid"
)

// UB-04-2：ZIP 完整性清单。
//
// 对交付包逐条目记录文件名、字节数、SHA-256 与卡片来源（卡片 ID/类型/段落/图片/引用）；
// 校验时重新解压、逐条复算摘要并核对来源映射，清单可离线校验。

// cxZipCardSource 是 ZIP 条目对应的卡片来源定位信息。
type cxZipCardSource struct {
	CardID     string   `json:"card_id"`
	Type       string   `json:"type"`
	SectionIDs []string `json:"section_ids"`
	AssetIDs   []string `json:"asset_ids"`
	SourceRefs []string `json:"source_refs"`
}

// cxZipManifestEntry 是清单中的单文件记录。
type cxZipManifestEntry struct {
	Name   string          `json:"name"`
	Bytes  int64           `json:"bytes"`
	SHA256 string          `json:"sha256"`
	Source cxZipCardSource `json:"source"`
}

// cxBuildCardsZipManifest 先校验 ZIP 结构与逐卡像素，再生成每文件 sha256 与来源清单。
func cxBuildCardsZipManifest(data []byte, options cxBuildCardsOptions) ([]cxZipManifestEntry, *APIError) {
	entries, err := cxValidateCardsZIP(data, options)
	if err != nil {
		return nil, err
	}
	manifest := make([]cxZipManifestEntry, 0, len(entries))
	for index, entry := range entries {
		card := options.Cards[index]
		manifest = append(manifest, cxZipManifestEntry{
			Name:  entry.Name,
			Bytes: entry.Bytes,
			SHA256: entry.SHA256,
			Source: cxZipCardSource{
				CardID:     card.CardID,
				Type:       card.Type,
				SectionIDs: cxZipUUIDStrings(card.SectionIDs),
				AssetIDs:   cxZipUUIDStrings(card.AssetIDs),
				SourceRefs: card.SourceRefs,
			},
		})
	}
	return manifest, nil
}

// cxVerifyZipManifestEntries 重新解压 ZIP，逐条复算 SHA-256，并核对文件名、字节数与摘要；
// 不校验来源映射（来源清单由构建时服务端写入，下载路径按归档清单复算哈希即可）。
// 返回是否通过与失败原因；通过时原因为 "ok"。
func cxVerifyZipManifestEntries(data []byte, entries []cxZipManifestEntry) (bool, string) {
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return false, "zip_unreadable"
	}
	if len(reader.File) != len(entries) {
		return false, "entry_count_mismatch"
	}
	for index, file := range reader.File {
		entry := entries[index]
		if file.Name != entry.Name {
			return false, "entry_name_mismatch"
		}
		payload, err := cxZipReadFile(file)
		if err != nil {
			return false, "entry_read_failed"
		}
		if int64(len(payload)) != entry.Bytes {
			return false, "entry_bytes_mismatch"
		}
		sum := sha256.Sum256(payload)
		if hex.EncodeToString(sum[:]) != entry.SHA256 {
			return false, "entry_sha256_mismatch"
		}
	}
	return true, "ok"
}

// cxVerifyCardsZipManifest 重新解压 ZIP，逐条复算 SHA-256，并核对文件名、字节数、
// 卡片来源映射（卡片 ID/类型/段落/图片/引用）。返回是否通过与失败原因；通过时原因为 "ok"。
func cxVerifyCardsZipManifest(data []byte, options cxBuildCardsOptions, manifest []cxZipManifestEntry) (bool, string) {
	if ok, reason := cxVerifyZipManifestEntries(data, manifest); !ok {
		return false, reason
	}
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return false, "zip_unreadable"
	}
	for index, file := range reader.File {
		entry := manifest[index]
		_ = file
		card := options.Cards[index]
		expectedSource := cxZipCardSource{
			CardID:     card.CardID,
			Type:       card.Type,
			SectionIDs: cxZipUUIDStrings(card.SectionIDs),
			AssetIDs:   cxZipUUIDStrings(card.AssetIDs),
			SourceRefs: card.SourceRefs,
		}
		if !cxZipSourcesEqual(entry.Source, expectedSource) {
			return false, "entry_source_mismatch"
		}
	}
	return true, "ok"
}

func cxZipReadFile(file *zip.File) ([]byte, error) {
	reader, err := file.Open()
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	return io.ReadAll(reader)
}

func cxZipUUIDStrings(values []uuid.UUID) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		out = append(out, value.String())
	}
	return out
}

func cxZipSourcesEqual(a, b cxZipCardSource) bool {
	if a.CardID != b.CardID || a.Type != b.Type {
		return false
	}
	if len(a.SectionIDs) != len(b.SectionIDs) || len(a.AssetIDs) != len(b.AssetIDs) || len(a.SourceRefs) != len(b.SourceRefs) {
		return false
	}
	for index := range a.SectionIDs {
		if a.SectionIDs[index] != b.SectionIDs[index] {
			return false
		}
	}
	for index := range a.AssetIDs {
		if a.AssetIDs[index] != b.AssetIDs[index] {
			return false
		}
	}
	for index := range a.SourceRefs {
		if a.SourceRefs[index] != b.SourceRefs[index] {
			return false
		}
	}
	return true
}
