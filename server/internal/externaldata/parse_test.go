package externaldata

import (
	"io"
	"strings"
	"testing"
	"time"
)

// 脱敏样例夹具：三家平台各一份代表性导出报表（账号 / 作品混排）。
const fixtureQianGuaAccount = `昵称,粉丝数,点赞数,收藏数,评论数,采集时间
示例账号A,12000,34000,8600,1200,2026-12-20 10:00:00
示例账号B,8600,21000,5400,860,2026-12-20 10:00:00
`

const fixtureChanMaMaWork = `作品标题,作品链接,点赞数,评论数,收藏数,转发数,发布时间
示例笔记一,https://www.douyin.com/video/1001,320,45,88,12,2026-12-19 09:30:00
示例笔记二,https://www.douyin.com/video/1002,512,67,140,30,2026-12-19 18:10:00
`

// 灰豚夹具：含缺失标识行与重复行，逐行错误 + 行内去重。
const fixtureHuiTunAccount = `昵称,粉丝数,主页链接
示例账号C,5400,https://www.douyin.com/user/3001
,1200,
示例账号C,5400,https://www.douyin.com/user/3001
`

func TestParseQianGuaAccountCSV(t *testing.T) {
	res, err := ParseCSV(strings.NewReader(fixtureQianGuaAccount), ProviderQianGua, nil)
	if err != nil {
		t.Fatalf("parse: %v", err)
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
		t.Fatalf("粉丝数=%v", first.Metrics["粉丝数"])
	}
	if res.Mapping[FieldExternalKey] != "昵称" {
		t.Fatalf("mapping external_key=%s", res.Mapping[FieldExternalKey])
	}
}

func TestParseChanMaMaWorkCSV(t *testing.T) {
	res, err := ParseCSV(strings.NewReader(fixtureChanMaMaWork), ProviderChanMaMa, nil)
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
}

func TestParseHuiTunRowErrorsAndDedup(t *testing.T) {
	res, err := ParseCSV(strings.NewReader(fixtureHuiTunAccount), ProviderHuiTun, nil)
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

func TestParseXLSXCorruptPackage(t *testing.T) {
	// 非 OOXML / 损坏包：OpenReader 收口为 malformed_xlsx，不把库内部错误透传。
	_, err := ParseXLSX(strings.NewReader("not-an-xlsx-package"), ProviderQianGua, nil)
	if err == nil {
		t.Fatal("损坏 XLSX 必须返回错误")
	}
	pe, ok := err.(*Error)
	if !ok {
		t.Fatalf("error 类型=%T", err)
	}
	if pe.Code != "malformed_xlsx" {
		t.Fatalf("code=%s, want malformed_xlsx", pe.Code)
	}
}

func TestParseXLSXEmptyInput(t *testing.T) {
	if _, err := ParseXLSX(strings.NewReader(""), ProviderQianGua, nil); err != ErrEmptyInput {
		t.Fatalf("xlsx empty err=%v, want ErrEmptyInput", err)
	}
}

func TestParseLinkText(t *testing.T) {
	text := "示例笔记一 https://www.douyin.com/video/1001\nhttps://www.xiaohongshu.com/explore/2002\n示例笔记一 https://www.douyin.com/video/1001"
	res, err := ParseLinkText(text, ProviderQianGua, nil)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(res.Records) != 2 {
		t.Fatalf("records=%d, want 2", len(res.Records))
	}
	if res.Records[0].Title != "示例笔记一" || res.Records[0].ExternalKey != "https://www.douyin.com/video/1001" {
		t.Fatalf("first: %+v", res.Records[0])
	}
	if res.Records[1].Title != "" {
		t.Fatalf("bare link title=%q", res.Records[1].Title)
	}
	if len(res.Errors) != 1 || !strings.Contains(res.Errors[0].Message, "重复") {
		t.Fatalf("dup errors=%v", res.Errors)
	}
}

func TestParseTooManyRows(t *testing.T) {
	var b strings.Builder
	b.WriteString("昵称,粉丝数\n")
	for i := 0; i < MaxRows+1; i++ {
		b.WriteString("示例账号,100\n")
	}
	_, err := ParseCSV(strings.NewReader(b.String()), ProviderHuiTun, nil)
	if err != ErrTooManyRows {
		t.Fatalf("err=%v, want ErrTooManyRows", err)
	}
}

// stubReader 每次 Read 填满缓冲区且不返回 EOF，用于触发文件大小上限。
type stubReader struct{}

func (stubReader) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 'a'
	}
	return len(p), nil
}

func TestCountingReaderTooLarge(t *testing.T) {
	cr := &countingReader{r: &stubReader{}, limit: 1024}
	buf := make([]byte, 1024)
	total := 0
	for {
		n, err := cr.Read(buf)
		total += n
		if err != nil {
			if err != ErrFileTooLarge {
				t.Fatalf("err=%v, want ErrFileTooLarge", err)
			}
			break
		}
	}
	if total <= 1024 {
		t.Fatalf("total=%d, should exceed 1024", total)
	}
}

func TestParseEmptyInput(t *testing.T) {
	if _, err := ParseCSV(strings.NewReader(""), ProviderQianGua, nil); err != ErrEmptyInput {
		t.Fatalf("csv empty err=%v", err)
	}
	if _, err := ParseLinkText("   \n ", ProviderQianGua, nil); err != ErrEmptyInput {
		t.Fatalf("link empty err=%v", err)
	}
}

func TestNormalizeMetric(t *testing.T) {
	if n, ok := normalizeMetric("12,000").(float64); !ok || n != 12000 {
		t.Fatalf("12,000 -> %v", n)
	}
	if v, ok := normalizeMetric("3.2万").(string); !ok || v != "3.2万" {
		t.Fatalf("3.2万 -> %v", v)
	}
}

func TestFormatFromName(t *testing.T) {
	cases := map[string]string{
		"accounts.csv": "csv",
		"report.XLSX":  "xlsx",
		"shot.png":     "image",
		"note.txt":     "",
	}
	for name, want := range cases {
		if got := FormatFromName(name); got != want {
			t.Fatalf("%s -> %s, want %s", name, got, want)
		}
	}
}

var _ io.Reader = stubReader{}
