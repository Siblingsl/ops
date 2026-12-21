package externaldata

import (
	"encoding/csv"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
)

// 导入常量上限：单文件 20MB、5000 行；超限返回明确错误码（docs/46 A-02）。
const (
	MaxFileBytes = 20 << 20
	MaxRows      = 5000
)

// Error 带稳定错误码，供 API 层映射为 4xx 响应。
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Message }

var (
	ErrFileTooLarge    = &Error{Code: "file_too_large", Message: "文件超过 20MB 上限，请拆分后导入"}
	ErrTooManyRows     = &Error{Code: "too_many_rows", Message: "报表超过 5000 行上限，请拆分后导入"}
	ErrXLSXUnavailable = &Error{Code: "xlsx_unavailable", Message: "XLSX 解析需独立依赖工单引入 XLSX 库（当前未接线）"}
	ErrEmptyInput      = &Error{Code: "empty_input", Message: "报表内容为空，请先导出 CSV 或粘贴链接文本"}
	ErrMalformedCSV    = &Error{Code: "malformed_csv", Message: "CSV 格式无法解析，请检查分隔符与引号"}
)

// Kind 事实类型。
const (
	KindAccount = "account"
	KindWork    = "work"
)

// Record 是解析后的单条外部事实（账号或作品）。
type Record struct {
	Kind        string             `json:"kind"`
	Row         int                `json:"row"`
	ExternalKey string             `json:"external_key"`
	DisplayName string             `json:"display_name,omitempty"`
	Title       string             `json:"title,omitempty"`
	Platform    string             `json:"platform"`
	CapturedAt  *time.Time         `json:"captured_at,omitempty"`
	PublishAt   *time.Time         `json:"publish_at,omitempty"`
	Metrics     map[string]any     `json:"metrics"`
	Raw         map[string]string  `json:"raw,omitempty"`
}

// RowError 逐行校验错误，预览步骤可定位到具体行与字段。
type RowError struct {
	Row     int    `json:"row"`
	Field   string `json:"field"`
	Message string `json:"message"`
}

// Result 是一次解析的完整产物。
type Result struct {
	Format   string             `json:"format"`
	Provider string             `json:"provider"`
	Headers  []string           `json:"headers"`
	Mapping  map[string]string  `json:"mapping"`
	Records  []Record           `json:"records"`
	Errors   []RowError         `json:"errors"`
	RowCount int                `json:"row_count"`
}

var dateLayouts = []string{
	"2006-01-02 15:04:05",
	"2006-01-02 15:04",
	"2006-01-02",
	"2006/01/02 15:04:05",
	"2006/01/02 15:04",
	"2006/01/02",
	time.RFC3339,
}

// countingReader 统计已读字节数，超出上限即报错。
type countingReader struct {
	r     io.Reader
	read  int64
	limit int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.read += int64(n)
	if c.read > c.limit {
		return n, ErrFileTooLarge
	}
	return n, err
}

// ParseCSV 解析 CSV 报表。mapping 为「标准字段 -> 列名」；为空时按预设别名自动匹配。
func ParseCSV(reader io.Reader, provider string, mapping map[string]string) (*Result, error) {
	cr := &countingReader{r: reader, limit: MaxFileBytes}
	r := csv.NewReader(cr)
	r.LazyQuotes = true
	r.TrimLeadingSpace = true
	r.FieldsPerRecord = -1

	headers, err := r.Read()
	if err != nil {
		if err == io.EOF {
			return nil, ErrEmptyInput
		}
		return nil, ErrMalformedCSV
	}
	headers = trimHeaders(headers)
	if len(headers) == 0 {
		return nil, ErrEmptyInput
	}

	mapping = normalizeMapping(mapping, provider, headers)
	kind := KindAccount
	if _, ok := mapping[FieldTitle]; ok {
		kind = KindWork
	} else if _, ok := mapping[FieldPublishAt]; ok {
		kind = KindWork
	}

	result := &Result{
		Format:   "csv",
		Provider: provider,
		Headers:  headers,
		Mapping:  mapping,
		Records:  []Record{},
		Errors:   []RowError{},
	}

	seen := map[string]bool{}
	rowNum := 1
	for {
		row, err := r.Read()
		if err == io.EOF {
			break
		}
		rowNum++
		if err != nil {
			result.Errors = append(result.Errors, RowError{Row: rowNum, Field: "_row", Message: "CSV 行解析失败"})
			continue
		}
		if rowNum-1 > MaxRows {
			return nil, ErrTooManyRows
		}
		raw := map[string]string{}
		for i, cell := range row {
			if i < len(headers) {
				raw[headers[i]] = strings.TrimSpace(cell)
			}
		}

		record := Record{Kind: kind, Row: rowNum, Metrics: map[string]any{}, Raw: raw}
		fieldErrors := []RowError{}

		for field, header := range mapping {
			value := raw[header]
			switch field {
			case FieldExternalKey:
				record.ExternalKey = value
			case FieldDisplayName:
				record.DisplayName = value
			case FieldTitle:
				record.Title = value
			case FieldPlatform:
				record.Platform = value
			case FieldCapturedAt:
				if t, ok := parseDate(value); ok {
					record.CapturedAt = &t
				} else if value != "" {
					fieldErrors = append(fieldErrors, RowError{Row: rowNum, Field: field, Message: "采集时间格式无法识别"})
				}
			case FieldPublishAt:
				if t, ok := parseDate(value); ok {
					record.PublishAt = &t
				} else if value != "" {
					fieldErrors = append(fieldErrors, RowError{Row: rowNum, Field: field, Message: "发布时间格式无法识别"})
				}
			}
		}

		if record.ExternalKey == "" {
			fieldErrors = append(fieldErrors, RowError{Row: rowNum, Field: FieldExternalKey, Message: "缺少账号/作品标识（昵称、ID 或链接）"})
		} else if seen[record.ExternalKey] {
			fieldErrors = append(fieldErrors, RowError{Row: rowNum, Field: FieldExternalKey, Message: "同文件内重复标识，已在行内去重"})
		} else {
			seen[record.ExternalKey] = true
		}

		// 未映射到标准字段的列进入指标；数字字符串归一为数值。
		mappedHeaders := map[string]bool{}
		for _, h := range mapping {
			mappedHeaders[h] = true
		}
		for header, value := range raw {
			if mappedHeaders[header] || value == "" {
				continue
			}
			record.Metrics[header] = normalizeMetric(value)
		}

		if len(fieldErrors) > 0 {
			result.Errors = append(result.Errors, fieldErrors...)
			continue
		}
		result.Records = append(result.Records, record)
	}
	result.RowCount = rowNum - 1
	return result, nil
}

// ParseXLSX 预留 XLSX 解析接口。当前 go.mod 未引入 XLSX 依赖，按 docs/46 A-02 口径：
// 不新增依赖，返回明确错误码；XLSX 支持需独立依赖工单引入库后接线。
func ParseXLSX(reader io.Reader, provider string, mapping map[string]string) (*Result, error) {
	_ = reader
	_ = provider
	_ = mapping
	return nil, ErrXLSXUnavailable
}

// ParseLinkText 解析粘贴的链接文本。每行一条作品事实：可写「标题 链接」（空白/制表符/竖线分隔），
// 也可只写链接；无法识别的行逐行报错，不阻断其余行。
func ParseLinkText(text, provider string, mapping map[string]string) (*Result, error) {
	result := &Result{
		Format:   "link_text",
		Provider: provider,
		Mapping:  mapping,
		Records:  []Record{},
		Errors:   []RowError{},
	}
	lines := strings.Split(text, "\n")
	seen := map[string]bool{}
	rowNum := 0
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		rowNum++
		parts := strings.FieldsFunc(line, func(r rune) bool { return r == '\t' || r == '|' || r == ' ' })
		title, key := "", line
		switch len(parts) {
		case 0:
			continue
		case 1:
			key = parts[0]
		default:
			title = strings.TrimSpace(parts[0])
			key = strings.TrimSpace(parts[len(parts)-1])
		}
		if key == "" {
			result.Errors = append(result.Errors, RowError{Row: rowNum, Field: FieldExternalKey, Message: "链接为空"})
			continue
		}
		if seen[key] {
			result.Errors = append(result.Errors, RowError{Row: rowNum, Field: FieldExternalKey, Message: "同文件内重复链接，已在行内去重"})
			continue
		}
		seen[key] = true
		result.Records = append(result.Records, Record{
			Kind:        KindWork,
			Row:         rowNum,
			ExternalKey: key,
			Title:       title,
			Metrics:     map[string]any{},
		})
	}
	result.RowCount = rowNum
	if len(result.Records) == 0 && len(result.Errors) == 0 {
		return nil, ErrEmptyInput
	}
	return result, nil
}

// normalizeMapping 合并用户映射与预设默认映射；用户显式给出的字段优先。
func normalizeMapping(mapping map[string]string, provider string, headers []string) map[string]string {
	merged := map[string]string{}
	for k, v := range DefaultMapping(provider, headers) {
		merged[k] = v
	}
	for k, v := range mapping {
		if strings.TrimSpace(v) != "" {
			merged[k] = v
		}
	}
	return merged
}

func trimHeaders(headers []string) []string {
	out := make([]string, len(headers))
	for i, h := range headers {
		out[i] = strings.TrimSpace(h)
	}
	return out
}

func parseDate(value string) (time.Time, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return time.Time{}, false
	}
	for _, layout := range dateLayouts {
		if t, err := time.Parse(layout, value); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// normalizeMetric 把千分位/纯数字字符串归一为 float64；其余保留原文。
func normalizeMetric(value string) any {
	compact := strings.ReplaceAll(value, ",", "")
	compact = strings.ReplaceAll(compact, "，", "")
	if n, err := strconv.ParseFloat(compact, 64); err == nil {
		return n
	}
	return value
}

// FormatFromName 按文件名后缀推断格式；无法识别返回空串。
func FormatFromName(fileName string) string {
	lower := strings.ToLower(fileName)
	switch {
	case strings.HasSuffix(lower, ".csv"):
		return "csv"
	case strings.HasSuffix(lower, ".xlsx"):
		return "xlsx"
	case strings.HasSuffix(lower, ".png") || strings.HasSuffix(lower, ".jpg") || strings.HasSuffix(lower, ".jpeg"):
		return "image"
	}
	return ""
}

// String 便于日志输出。
func (r *Result) String() string {
	return fmt.Sprintf("Result{provider=%s records=%d errors=%d rows=%d}", r.Provider, len(r.Records), len(r.Errors), r.RowCount)
}
