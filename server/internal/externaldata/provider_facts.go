package externaldata

import "time"

// AccountFactRow 对应 external_account_fact 行的纯数据投影。
// 实际 SQL 写入由 app 层既有提交流程接线（本工单不新增路由 / 表 / 写入接口）。
type AccountFactRow struct {
	Provider    string         `json:"provider"`
	Platform    string         `json:"platform"`
	ExternalKey string         `json:"external_key"`
	DisplayName string         `json:"display_name"`
	CapturedAt  *time.Time     `json:"captured_at,omitempty"`
	Metrics     map[string]any `json:"metrics"`
}

// WorkFactRow 对应 external_work_fact 行的纯数据投影。
type WorkFactRow struct {
	Provider    string         `json:"provider"`
	Platform    string         `json:"platform"`
	ExternalKey string         `json:"external_key"`
	Title       string         `json:"title"`
	PublishAt   *time.Time     `json:"publish_at,omitempty"`
	CapturedAt  *time.Time     `json:"captured_at,omitempty"`
	Metrics     map[string]any `json:"metrics"`
}

// NewAccountFactRow 把账号 Record 投影为账号事实行；provider 由调用方来源标识提供。
func NewAccountFactRow(provider string, rec Record) AccountFactRow {
	metrics := make(map[string]any, len(rec.Metrics))
	for k, v := range rec.Metrics {
		metrics[k] = v
	}
	return AccountFactRow{
		Provider:    provider,
		Platform:    rec.Platform,
		ExternalKey: rec.ExternalKey,
		DisplayName: rec.DisplayName,
		CapturedAt:  rec.CapturedAt,
		Metrics:     metrics,
	}
}

// NewWorkFactRow 把作品 Record 投影为作品事实行；provider 由调用方来源标识提供。
func NewWorkFactRow(provider string, rec Record) WorkFactRow {
	metrics := make(map[string]any, len(rec.Metrics))
	for k, v := range rec.Metrics {
		metrics[k] = v
	}
	return WorkFactRow{
		Provider:    provider,
		Platform:    rec.Platform,
		ExternalKey: rec.ExternalKey,
		Title:       rec.Title,
		PublishAt:   rec.PublishAt,
		CapturedAt:  rec.CapturedAt,
		Metrics:     metrics,
	}
}

// IsWorkRecord 按记录类型判断应落作品事实表。
func IsWorkRecord(rec Record) bool { return rec.Kind == KindWork }
