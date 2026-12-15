package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/platformfmt"
)

// DEV-A102（13 文档）：账号级"读者数据偏好"。归因分析的分组统计是确定性数据，把其中
// 样本量达标（对比双方各 ≥3 篇）且差异明显（平均阅读高 ≥20%）的结论沉淀下来，供生成
// 提示词动态注入（DEV-A103）。AI 归因结论仍照旧展示给人，不进入本表。

type DataPreference struct {
	ID         uuid.UUID `json:"id"`
	Feature    string    `json:"feature"`
	Conclusion string    `json:"conclusion"`
	Basis      string    `json:"basis"`
	SampleSize int       `json:"sample_size"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
}

type dataPreferenceBasis struct {
	Version       int       `json:"version"`
	ContentFormat string    `json:"content_format,omitempty"`
	FormatFamily  string    `json:"format_family,omitempty"`
	InputRevision int64     `json:"input_revision"`
	SampleCount   int       `json:"sample_count"`
	SampleSHA256  string    `json:"sample_sha256"`
	ComputedAt    time.Time `json:"computed_at"`
	Applicable    bool      `json:"applicable"`
	Reason        string    `json:"reason,omitempty"`
}

type DataPreferenceView struct {
	DataPreference
	Platform         string     `json:"platform,omitempty"`
	ContentFormat    string     `json:"content_format,omitempty"`
	FormatFamily     string     `json:"format_family,omitempty"`
	Applicable       bool       `json:"applicable"`
	Applicability    string     `json:"applicability"`
	BasisSampleCount int        `json:"basis_sample_count"`
	ComputedAt       *time.Time `json:"computed_at"`
}

// preferenceFormatFamily 按 D-232 注册表返回形态族；未知或空形态回落空串。
func preferenceFormatFamily(platform, format string) string {
	if format == "" {
		return ""
	}
	if family, ok := platformfmt.Family(platform, format); ok {
		return family
	}
	return ""
}

type dataPreferenceSampleBasis struct {
	WorkID       uuid.UUID `json:"work_id"`
	Title        string    `json:"title"`
	PublishedAt  time.Time `json:"published_at"`
	Reads        int       `json:"reads"`
	Interactions int       `json:"interactions"`
	Chars        int       `json:"chars"`
	Topics       []string  `json:"topics"`
}

// deriveDataPreferences extracts rule-based reader preferences from attribution group stats.
func deriveDataPreferences(feats []AttrFeature) []DataPreference {
	prefs := []DataPreference{}
	for _, f := range feats {
		if len(f.Groups) < 2 {
			continue
		}
		top, low := f.Groups[0], f.Groups[len(f.Groups)-1] // Groups 已按平均阅读降序
		if top.N < 3 || low.N < 3 || low.AvgReads <= 0 {
			continue
		}
		if top.AvgReads < low.AvgReads*1.2 {
			continue
		}
		prefs = append(prefs, DataPreference{
			Feature:    f.Feature,
			Conclusion: fmt.Sprintf("%s的作品平均阅读更高（%d 篇，平均 %.0f）", top.Value, top.N, top.AvgReads),
			Basis:      fmt.Sprintf("对比「%s」（%d 篇，平均 %.0f）", low.Value, low.N, low.AvgReads),
			SampleSize: top.N + low.N,
		})
	}
	return prefs
}

func dataPreferenceBasisJSON(revision int64, samples []perfSample, computedAt time.Time, applicable bool) ([]byte, error) {
	return dataPreferenceBasisJSONForFormat(revision, samples, computedAt, applicable, "")
}

func dataPreferenceBasisJSONForFormat(revision int64, samples []perfSample, computedAt time.Time, applicable bool, contentFormat string) ([]byte, error) {
	return dataPreferenceBasisJSONForFormatFamily(revision, samples, computedAt, applicable, contentFormat, "")
}

func dataPreferenceBasisJSONForFormatFamily(revision int64, samples []perfSample, computedAt time.Time, applicable bool, contentFormat, formatFamily string) ([]byte, error) {
	canonical := make([]dataPreferenceSampleBasis, 0, len(samples))
	for _, sample := range samples {
		canonical = append(canonical, dataPreferenceSampleBasis{
			WorkID: sample.WorkID, Title: sample.Title, PublishedAt: sample.PublishedAt.UTC(),
			Reads: sample.Reads, Interactions: sample.Interactions, Chars: sample.Chars,
			Topics: append([]string(nil), sample.Topics...),
		})
	}
	sort.Slice(canonical, func(i, j int) bool { return canonical[i].WorkID.String() < canonical[j].WorkID.String() })
	input, err := json.Marshal(canonical)
	if err != nil {
		return nil, err
	}
	sampleHash := sha256.Sum256(input)
	basis := dataPreferenceBasis{
		Version: 1, InputRevision: revision, SampleCount: len(samples),
		SampleSHA256: hex.EncodeToString(sampleHash[:]),
		ComputedAt:   computedAt.UTC(), Applicable: applicable, ContentFormat: contentFormat, FormatFamily: formatFamily,
	}
	if !applicable {
		basis.Reason = "insufficient_samples"
	}
	return json.Marshal(basis)
}

// persistPlatformDataPreferences 按 D-232 遍历平台全部可用形态（并纳入样本中实际出现的形态），
// 以 (platform, format) 分桶计算偏好，并在同一事务内提交全部命名空间后才推进账号输入修订号。
// 单一实际形态沿用无前缀的旧命名空间以兼容历史数据；出现多个形态时使用「format:feature」前缀隔离。
func (s *Server) persistPlatformDataPreferences(ctx context.Context, accountID uuid.UUID, platform string, revision int64, allSamples []perfSample, onlyIfDirty bool) (bool, bool, error) {
	type shapeResult struct {
		format     string
		samples    []perfSample
		prefs      []DataPreference
		basis      []byte
		applicable bool
	}
	formats := make([]string, 0, len(allSamples))
	seenFormat := map[string]bool{}
	for _, def := range platformfmt.Formats(platform, false) {
		if !seenFormat[def.Key] {
			seenFormat[def.Key] = true
			formats = append(formats, def.Key)
		}
	}
	for _, sample := range allSamples {
		if sample.ContentFormat != "" && !seenFormat[sample.ContentFormat] {
			seenFormat[sample.ContentFormat] = true
			formats = append(formats, sample.ContentFormat)
		}
	}
	results := make([]shapeResult, 0, len(formats))
	present := 0
	for _, format := range formats {
		result := shapeResult{format: format, samples: []perfSample{}}
		for _, sample := range allSamples {
			if sample.ContentFormat == format {
				result.samples = append(result.samples, sample)
			}
		}
		if len(result.samples) > 0 {
			present++
		}
		result.applicable = len(result.samples) >= minAttributionSamples
		if result.applicable {
			result.prefs = deriveDataPreferences(attributionStats(result.samples, s.loc))
		}
		var err error
		result.basis, err = dataPreferenceBasisJSONForFormatFamily(revision, result.samples, s.now(), result.applicable,
			format, preferenceFormatFamily(platform, format))
		if err != nil {
			return false, false, err
		}
		results = append(results, result)
	}
	legacyNamespace := present <= 1
	if !legacyNamespace {
		for i := range results {
			for j := range results[i].prefs {
				results[i].prefs[j].Feature = results[i].format + ":" + results[i].prefs[j].Feature
			}
		}
	}
	anyApplicable := false
	for _, result := range results {
		if result.applicable {
			anyApplicable = true
		}
	}
	applied := false
	err := s.withTx(ctx, func(tx pgx.Tx) error {
		var current int64
		var processed *int64
		if err := tx.QueryRow(ctx, `SELECT pref_input_revision,pref_processed_revision FROM platform_account WHERE id=$1 FOR UPDATE`, accountID).Scan(&current, &processed); err != nil {
			return err
		}
		if current != revision || (onlyIfDirty && processed != nil && *processed == revision) {
			return nil
		}
		if legacyNamespace {
			var single *shapeResult
			for i := range results {
				if len(results[i].samples) > 0 {
					single = &results[i]
					break
				}
			}
			switch {
			case single == nil:
				basis, err := dataPreferenceBasisJSONForFormatFamily(revision, []perfSample{}, s.now(), false, "", "")
				if err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE account_data_preference SET basis_meta=$2 WHERE account_id=$1`, accountID, basis); err != nil {
					return err
				}
			case single.applicable:
				for _, pref := range single.prefs {
					if _, err := tx.Exec(ctx, `INSERT INTO account_data_preference(account_id,feature,conclusion,basis,sample_size,basis_meta)
						VALUES($1,$2,$3,$4,$5,$6)
						ON CONFLICT (account_id, feature) DO UPDATE SET conclusion=excluded.conclusion, basis=excluded.basis,
						sample_size=excluded.sample_size, basis_meta=excluded.basis_meta, updated_at=now()`,
						accountID, pref.Feature, pref.Conclusion, pref.Basis, pref.SampleSize, single.basis); err != nil {
						return err
					}
				}
				kept := make([]string, len(single.prefs))
				for i, pref := range single.prefs {
					kept[i] = pref.Feature
				}
				if len(kept) == 0 {
					if _, err := tx.Exec(ctx, `DELETE FROM account_data_preference WHERE account_id=$1`, accountID); err != nil {
						return err
					}
				} else if _, err := tx.Exec(ctx, `DELETE FROM account_data_preference WHERE account_id=$1 AND feature <> ALL($2)`, accountID, kept); err != nil {
					return err
				}
			default:
				if _, err := tx.Exec(ctx, `UPDATE account_data_preference SET basis_meta=$2 WHERE account_id=$1`, accountID, single.basis); err != nil {
					return err
				}
			}
		} else {
			prefixes := make([]string, 0, len(results))
			for _, result := range results {
				prefixes = append(prefixes, result.format+":%")
				if result.applicable {
					if _, err := tx.Exec(ctx, `DELETE FROM account_data_preference WHERE account_id=$1 AND feature LIKE $2`, accountID, result.format+":%"); err != nil {
						return err
					}
					for _, pref := range result.prefs {
						if _, err := tx.Exec(ctx, `INSERT INTO account_data_preference(account_id,feature,conclusion,basis,sample_size,basis_meta)
							VALUES($1,$2,$3,$4,$5,$6)`, accountID, pref.Feature, pref.Conclusion, pref.Basis, pref.SampleSize, result.basis); err != nil {
							return err
						}
					}
					continue
				}
				if _, err := tx.Exec(ctx, `UPDATE account_data_preference SET basis_meta=$2
					WHERE account_id=$1 AND (feature LIKE $3 OR basis_meta->>'content_format'=$4)`,
					accountID, result.basis, result.format+":%", result.format); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `DELETE FROM account_data_preference
				WHERE account_id=$1 AND NOT (feature LIKE ANY($2::text[])) AND basis_meta ? 'content_format'`, accountID, prefixes); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE platform_account SET pref_processed_revision=$2 WHERE id=$1`, accountID, revision); err != nil {
			return err
		}
		applied = true
		return nil
	})
	if applied {
		s.invalidateContextPackCache(ctx, accountID)
	}
	return applied, anyApplicable, err
}

// persistToutiaoDataPreferences 保留旧入口名以兼容既有调用方，内部走按平台全部形态分桶的通用实现。
func (s *Server) persistToutiaoDataPreferences(ctx context.Context, accountID uuid.UUID, revision int64, allSamples []perfSample, onlyIfDirty bool) (bool, error) {
	var platform string
	if err := s.db.QueryRow(ctx, `SELECT platform FROM platform_account WHERE id=$1`, accountID).Scan(&platform); err != nil {
		return false, err
	}
	applied, _, err := s.persistPlatformDataPreferences(ctx, accountID, platform, revision, allSamples, onlyIfDirty)
	return applied, err
}

func (s *Server) preferenceInputRevision(ctx context.Context, accountID uuid.UUID) (int64, error) {
	var revision int64
	err := s.db.QueryRow(ctx, `SELECT pref_input_revision FROM platform_account WHERE id=$1`, accountID).Scan(&revision)
	return revision, err
}

// persistDataPreferences commits a result only if it still describes the account's current inputs.
// A background pass skips an account another worker has already processed at this revision.
func (s *Server) persistDataPreferences(ctx context.Context, accountID uuid.UUID, revision int64, samples []perfSample,
	prefs []DataPreference, applicable, onlyIfDirty bool) (bool, error) {
	basis, err := dataPreferenceBasisJSON(revision, samples, s.now(), applicable)
	if err != nil {
		return false, err
	}
	applied := false
	err = s.withTx(ctx, func(tx pgx.Tx) error {
		var current int64
		var processed *int64
		if err := tx.QueryRow(ctx, `SELECT pref_input_revision, pref_processed_revision FROM platform_account WHERE id=$1 FOR UPDATE`, accountID).
			Scan(&current, &processed); err != nil {
			return err
		}
		if current != revision || (onlyIfDirty && processed != nil && *processed == revision) {
			return nil
		}
		if applicable {
			for _, p := range prefs {
				if _, err := tx.Exec(ctx, `INSERT INTO account_data_preference (account_id, feature, conclusion, basis, sample_size, basis_meta)
					VALUES ($1,$2,$3,$4,$5,$6)
					ON CONFLICT (account_id, feature) DO UPDATE SET conclusion=excluded.conclusion, basis=excluded.basis,
					sample_size=excluded.sample_size, basis_meta=excluded.basis_meta, updated_at=now()`,
					accountID, p.Feature, p.Conclusion, p.Basis, p.SampleSize, basis); err != nil {
					return err
				}
			}
			kept := make([]string, len(prefs))
			for i, p := range prefs {
				kept[i] = p.Feature
			}
			if len(kept) == 0 {
				if _, err := tx.Exec(ctx, `DELETE FROM account_data_preference WHERE account_id=$1`, accountID); err != nil {
					return err
				}
			} else if _, err := tx.Exec(ctx, `DELETE FROM account_data_preference WHERE account_id=$1 AND feature <> ALL($2)`, accountID, kept); err != nil {
				return err
			}
		} else if _, err := tx.Exec(ctx, `UPDATE account_data_preference SET basis_meta=$2 WHERE account_id=$1`, accountID, basis); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE platform_account SET pref_processed_revision=$2 WHERE id=$1`, accountID, revision); err != nil {
			return err
		}
		applied = true
		return nil
	})
	if applied {
		s.invalidateContextPackCache(ctx, accountID)
	}
	return applied, err
}

// loadDataPreferences returns the latest preferences for generation prompts (top 5).
func (s *Server) loadDataPreferences(ctx context.Context, accountID uuid.UUID, contentFormats ...string) ([]DataPreference, error) {
	format := ""
	if len(contentFormats) > 0 {
		format = contentFormats[0]
	}
	rows, err := s.db.Query(ctx, `SELECT p.id, p.feature, p.conclusion, p.basis, p.sample_size, p.created_at, p.updated_at
		FROM account_data_preference p JOIN platform_account a ON a.id=p.account_id
		WHERE p.account_id=$1 AND a.pref_processed_revision=a.pref_input_revision
			AND p.basis_meta->>'applicable'='true' AND p.basis_meta->>'input_revision'=a.pref_input_revision::text
			AND ($2='' OR p.basis_meta->>'content_format'=$2)
		ORDER BY p.updated_at DESC LIMIT 5`, accountID, format)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DataPreference{}
	for rows.Next() {
		var p DataPreference
		if err := rows.Scan(&p.ID, &p.Feature, &p.Conclusion, &p.Basis, &p.SampleSize, &p.CreatedAt, &p.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Server) listDataPreferences(w http.ResponseWriter, r *http.Request) error {
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	format := strings.TrimSpace(r.URL.Query().Get("content_format"))
	if format != "" && !validFormat(a.Platform, format) {
		return validation("偏好内容形态无效")
	}
	rows, err := s.db.Query(r.Context(), `SELECT p.id, p.feature, p.conclusion, p.basis, p.sample_size, p.created_at, p.updated_at,
		p.basis_meta, a.pref_input_revision, a.pref_processed_revision, a.platform
		FROM account_data_preference p JOIN platform_account a ON a.id=p.account_id
		WHERE a.id=$1 AND ($2='' OR p.basis_meta->>'content_format'=$2) ORDER BY p.updated_at DESC, p.feature`, a.ID, format)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []DataPreferenceView{}
	for rows.Next() {
		var p DataPreferenceView
		var raw []byte
		var inputRevision int64
		var processedRevision *int64
		var platform string
		if err := rows.Scan(&p.ID, &p.Feature, &p.Conclusion, &p.Basis, &p.SampleSize, &p.CreatedAt, &p.UpdatedAt,
			&raw, &inputRevision, &processedRevision, &platform); err != nil {
			return err
		}
		p.Platform = platform
		var basis dataPreferenceBasis
		if len(raw) == 0 || json.Unmarshal(raw, &basis) != nil || basis.Version != 1 {
			p.Applicability = "unverified"
		} else {
			p.ContentFormat = basis.ContentFormat
			p.FormatFamily = basis.FormatFamily
			if p.FormatFamily == "" {
				p.FormatFamily = preferenceFormatFamily(platform, basis.ContentFormat)
			}
			p.BasisSampleCount = basis.SampleCount
			p.ComputedAt = &basis.ComputedAt
			switch {
			case processedRevision == nil || *processedRevision != inputRevision || basis.InputRevision != inputRevision:
				p.Applicability = "stale"
			case !basis.Applicable:
				p.Applicability = "insufficient_samples"
			default:
				p.Applicable = true
				p.Applicability = "current"
			}
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, out)
}

// dataPrefTasks lists the generation tasks that receive reader-data preferences (DEV-A103).
var dataPrefTasks = map[string]bool{
	"title": true, "outline": true, "section_draft": true, "daily_recommend": true, "strategy_outline": true,
}
