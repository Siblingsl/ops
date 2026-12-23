package externaldata

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/xuri/excelize/v2"
)

// W19 A-02 / D-252.2：ParseXLSX 解析链路契约与错误分支测试。
// 夹具由 excelize 在测试内生成（写入 -> 读回），不提交二进制 .xlsx；三家真实脱敏样表仍外部未验（见报告）。
// 覆盖：账号 / 作品映射、采集 / 发布时间、千分位与单位后缀指标、缺列 / 脏数据、重复标识去重、损坏包、空包、超行数。

// buildXLSXFixture 用库内 writer 生成一张首行表头、其余为数据行的 XLSX 内存包。
func buildXLSXFixture(t *testing.T, rows [][]string) []byte {
	t.Helper()
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	for r, row := range rows {
		for c, v := range row {
			cell, err := excelize.CoordinatesToCellName(c+1, r+1)
			if err != nil {
				t.Fatalf("cell name: %v", err)
			}
			if err := f.SetCellValue(sheet, cell, v); err != nil {
				t.Fatalf("set cell: %v", err)
			}
		}
	}
	buf, err := f.WriteToBuffer()
	if err != nil {
		t.Fatalf("write buffer: %v", err)
	}
	return buf.Bytes()
}

// 千瓜账号夹具：昵称 / 粉丝数（千分位）/ 点赞数 / 收藏数 / 评论数 / 采集时间。
var fixtureXLSXQianGuaAccount = [][]string{
	{"昵称", "粉丝数", "点赞数", "收藏数", "评论数", "采集时间"},
	{"示例账号A", "12,000", "34000", "8600", "1200", "2026-12-20 10:00:00"},
	{"示例账号B", "8,600", "21000", "5400", "860", "2026-12-20 10:00:00"},
}

// 蝉妈妈作品夹具：标题 / 链接 / 点赞 / 评论 / 收藏 / 转发 / 发布时间；含单位后缀指标列。
var fixtureXLSXChanMaMaWork = [][]string{
	{"作品标题", "作品链接", "点赞数", "评论数", "收藏数", "转发数", "发布时间", "粉丝量级"},
	{"示例笔记一", "https://www.douyin.com/video/1001", "320", "45", "88", "12", "2026-12-19 09:30:00", "1.2万"},
	{"示例笔记二", "https://www.douyin.com/video/1002", "512", "67", "140", "30", "2026-12-19 18:10:00", "3.2万"},
}

// 灰豚账号夹具：含缺失标识行与重复行，逐行错误 + 行内去重。
var fixtureXLSXHuiTunAccount = [][]string{
	{"昵称", "粉丝数", "主页链接"},
	{"示例账号C", "5400", "https://www.douyin.com/user/3001"},
	{"", "1200", ""},
	{"示例账号C", "5400", "https://www.douyin.com/user/3001"},
}

func TestParseXLSXQianGuaAccount(t *testing.T) {
	raw := buildXLSXFixture(t, fixtureXLSXQianGuaAccount)
	res, err := ParseXLSX(bytes.NewReader(raw), ProviderQianGua, nil)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if res.Format != "xlsx" {
		t.Fatalf("format=%s, want xlsx", res.Format)
	}
	if len(res.Records) != 2 {
		t.Fatalf("records=%d, want 2", len(res.Records))
	}
	if len(res.Errors) != 0 {
		t.Fatalf("errors=%v, want none", res.Errors)
	}
	first := res.Records[0]
	if first.Kind != KindAccount || first.ExternalKey != "示例账号A" || first.DisplayName != "示例账号A" {
		t.Fatalf("first record: %+v", first)
	}
	if first.CapturedAt == nil || !first.CapturedAt.Equal(time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("captured_at=%v", first.CapturedAt)
	}
	if fans, ok := first.Metrics["粉丝数"].(float64); !ok || fans != 12000 {
		t.Fatalf("粉丝数=%v（千分位应归一为数值）", first.Metrics["粉丝数"])
	}
	if res.Mapping[FieldExternalKey] != "昵称" {
		t.Fatalf("mapping external_key=%s", res.Mapping[FieldExternalKey])
	}
}

func TestParseXLSXChanMaMaWork(t *testing.T) {
	raw := buildXLSXFixture(t, fixtureXLSXChanMaMaWork)
	res, err := ParseXLSX(bytes.NewReader(raw), ProviderChanMaMa, nil)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(res.Records) != 2 {
		t.Fatalf("records=%d, want 2", len(res.Records))
	}
	first := res.Records[0]
	if first.Kind != KindWork || first.Title != "示例笔记一" {
		t.Fatalf("first record: %+v", first)
	}
	if first.ExternalKey != "https://www.douyin.com/video/1001" {
		t.Fatalf("external_key=%s", first.ExternalKey)
	}
	if first.PublishAt == nil {
		t.Fatal("publish_at 应被解析")
	}
	if likes, ok := first.Metrics["点赞数"].(float64); !ok || likes != 320 {
		t.Fatalf("点赞数=%v", first.Metrics["点赞数"])
	}
	// 单位后缀（万）不是纯数字，保留原文，不强行换算。
	if level, ok := first.Metrics["粉丝量级"].(string); !ok || level != "1.2万" {
		t.Fatalf("粉丝量级=%v（单位后缀应保留原文）", first.Metrics["粉丝量级"])
	}
}

func TestParseXLSXRowErrorsAndDedup(t *testing.T) {
	raw := buildXLSXFixture(t, fixtureXLSXHuiTunAccount)
	res, err := ParseXLSX(bytes.NewReader(raw), ProviderHuiTun, nil)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(res.Records) != 1 {
		t.Fatalf("records=%d, want 1（缺失与重复行被剔除）", len(res.Records))
	}
	if len(res.Errors) != 2 {
		t.Fatalf("errors=%d, want 2（缺失标识 + 重复标识）", len(res.Errors))
	}
	missing := res.Errors[0]
	if missing.Field != FieldExternalKey || !strings.Contains(missing.Message, "缺少") {
		t.Fatalf("missing error: %+v", missing)
	}
	dup := res.Errors[1]
	if dup.Field != FieldExternalKey || !strings.Contains(dup.Message, "重复") {
		t.Fatalf("dup error: %+v", dup)
	}
}

// 脏数据：非法日期字符串记为字段错误，该行不进入 Records；合法行不受影响。
func TestParseXLSXDirtyDateRowRejected(t *testing.T) {
	rows := [][]string{
		{"昵称", "粉丝数", "采集时间"},
		{"合法账号", "1000", "2026-12-20 10:00:00"},
		{"日期脏行", "800", "not-a-date"},
	}
	raw := buildXLSXFixture(t, rows)
	res, err := ParseXLSX(bytes.NewReader(raw), ProviderQianGua, nil)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(res.Records) != 1 {
		t.Fatalf("records=%d, want 1（脏日期行剔除）", len(res.Records))
	}
	if len(res.Errors) != 1 {
		t.Fatalf("errors=%d, want 1", len(res.Errors))
	}
	fieldErr := res.Errors[0]
	if fieldErr.Field != FieldCapturedAt || !strings.Contains(fieldErr.Message, "时间格式") {
		t.Fatalf("date error: %+v", fieldErr)
	}
}

// 缺列：表头只有昵称 / 粉丝数，无外部标识可映射时，每行都报缺少标识，Records 为空。
func TestParseXLSXMissingColumn(t *testing.T) {
	rows := [][]string{
		{"粉丝数", "点赞数"},
		{"1000", "200"},
		{"800", "90"},
	}
	raw := buildXLSXFixture(t, rows)
	res, err := ParseXLSX(bytes.NewReader(raw), ProviderQianGua, nil)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(res.Records) != 0 {
		t.Fatalf("records=%d, want 0（无标识列）", len(res.Records))
	}
	if len(res.Errors) != 2 {
		t.Fatalf("errors=%d, want 2", len(res.Errors))
	}
}

// 超行数：数据行超过 5000 上限返回 too_many_rows。
func TestParseXLSXTooManyRows(t *testing.T) {
	rows := [][]string{{"昵称", "粉丝数"}}
	for i := 0; i < MaxRows+1; i++ {
		rows = append(rows, []string{"示例账号", "100"})
	}
	raw := buildXLSXFixture(t, rows)
	_, err := ParseXLSX(bytes.NewReader(raw), ProviderHuiTun, nil)
	if err != ErrTooManyRows {
		t.Fatalf("err=%v, want ErrTooManyRows", err)
	}
}

// 空表头（整列空白）按空输入处理。
func TestParseXLSXBlankHeaders(t *testing.T) {
	rows := [][]string{
		{"", "", ""},
		{"x", "y", "z"},
	}
	raw := buildXLSXFixture(t, rows)
	_, err := ParseXLSX(bytes.NewReader(raw), ProviderQianGua, nil)
	if err != ErrEmptyInput {
		t.Fatalf("err=%v, want ErrEmptyInput", err)
	}
}
