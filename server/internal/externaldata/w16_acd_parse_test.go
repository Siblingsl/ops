package externaldata

import (
	"errors"
	"testing"
)

// W16 ACD 盘点 / A-02：补解析错误分支回归。
// 既有夹具覆盖账号/作品解析、缺失标识、重复去重、XLSX 不可用、链接文本、超大文件与空输入；
// 本用例锁定「读取层返回 CSV 语法错误时，ParseCSV 必须收口为稳定错误码 malformed_csv（422）」，
// 不把解析错误降级为空输入或静默通过。无外部依赖。

// failingReader 读取阶段直接返回合成错误，用于锁定错误映射分支。
type failingReader struct{}

func (failingReader) Read(p []byte) (int, error) {
	return 0, errors.New("synthetic csv read failure")
}

func TestParseReadErrorMapsToMalformedCode(t *testing.T) {
	_, err := ParseCSV(failingReader{}, ProviderQianGua, nil)
	if err == nil {
		t.Fatal("读取层错误必须返回解析错误")
	}
	pe, ok := err.(*Error)
	if !ok {
		t.Fatalf("错误类型=%T, want *Error", err)
	}
	if pe.Code != ErrMalformedCSV.Code {
		t.Fatalf("code=%s, want %s", pe.Code, ErrMalformedCSV.Code)
	}
}
