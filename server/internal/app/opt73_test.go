package app

import (
	"encoding/json"
	"io"
	"strings"
	"testing"
)

func TestOPT73RequestErrorsAreChineseAndAccountFieldsAreMapped(t *testing.T) {
	// 语法错误仍走通用格式错误文案。
	resp := env.request("POST", "/api/v1/accounts", strings.NewReader("{"), "application/json")
	body, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 422 {
		t.Fatalf("malformed JSON: status=%d body=%s", resp.StatusCode, body)
	}
	var out struct {
		Error struct {
			Message string            `json:"message"`
			Fields  map[string]string `json:"fields"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	if out.Error.Message != "请求格式不正确，请检查 JSON 语法和字段类型" {
		t.Fatalf("malformed JSON message = %q", out.Error.Message)
	}
	// D-232 §4.3：platform 非字符串按字段级 422 映射（platform: 请选择有效的平台），不再当语法错误。
	resp = env.request("POST", "/api/v1/accounts", strings.NewReader(`{"platform":1,"name":"测试","content_format":"image_note"}`), "application/json")
	body, err = io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 422 {
		t.Fatalf("non-string platform: status=%d body=%s", resp.StatusCode, body)
	}
	var badPlatform struct {
		Error struct {
			Fields map[string]string `json:"fields"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &badPlatform); err != nil {
		t.Fatal(err)
	}
	if badPlatform.Error.Fields["platform"] != "请选择有效的平台" {
		t.Fatalf("non-string platform field error = %#v", badPlatform.Error.Fields)
	}

	status, body := env.do("POST", "/api/v1/accounts", map[string]string{"platform": "xhs", "name": "", "content_format": "image_note"})
	if status != 422 {
		t.Fatalf("empty account name: status=%d body=%s", status, body)
	}
	var nameErr struct {
		Error struct {
			Fields map[string]string `json:"fields"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &nameErr); err != nil {
		t.Fatal(err)
	}
	if nameErr.Error.Fields["name"] != "请填写账号名称" {
		t.Fatalf("account name field error = %#v", nameErr.Error.Fields)
	}
}
