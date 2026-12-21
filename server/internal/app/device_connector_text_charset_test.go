package app

import (
	"net/http"
	"testing"
)

// E-13R UE-13-1：device_text 字符集闸门单测。
// 上游 phonebeam HID 仅 US ASCII：ASCII 通过；中文 / emoji / 全角标点 / 全角字母拒绝；
// 错误码稳定为 device_invalid_args（HTTP 422），不静默放宽。

func TestDeviceTextCharsetASCIIPasses(t *testing.T) {
	asciiCases := []string{
		"hello",
		"Hello, World! 1234",
		"https://example.com/path",
		"tabs\tand newlines\nkeep ascii",
		"symbols: @#$%^&*()_+-=[]{};:'\",.<>/?",
	}
	for _, text := range asciiCases {
		if err := validateDeviceActionArgs("text", map[string]any{"text": text}); err != nil {
			t.Errorf("ASCII 文本应通过校验：%q，错误 %v", text, err)
		}
	}
}

func TestDeviceTextCharsetNonASCIIRejected(t *testing.T) {
	nonASCIICases := []struct {
		name string
		text string
	}{
		{"中文", "验证码 1234"},
		{"中文词组", "请输入密码"},
		{"emoji", "hello 🎉"},
		{"emoji 组合", "👍🏽 text"},
		{"全角标点", "你好，世界！"},
		{"全角字母数字", "ＡＢＣ１２３"},
		{"全角空格", "a　b"},
		{"西里尔字母", "привет"},
	}
	for _, tc := range nonASCIICases {
		err := validateDeviceActionArgs("text", map[string]any{"text": tc.text})
		if err == nil {
			t.Errorf("%s：非 ASCII 文本 %q 应被拒绝，got nil", tc.name, tc.text)
			continue
		}
		ae, ok := err.(*APIError)
		if !ok {
			t.Fatalf("%s：错误应为 *APIError，got %T: %v", tc.name, err, err)
		}
		// 错误码与 HTTP 状态稳定：device_invalid_args / 422。
		if ae.Code != DeviceInvalidArgs {
			t.Errorf("%s：错误码 = %q，期望 %q（msg=%s）", tc.name, ae.Code, DeviceInvalidArgs, ae.Message)
		}
		if ae.Status != http.StatusUnprocessableEntity {
			t.Errorf("%s：HTTP 状态 = %d，期望 422", tc.name, ae.Status)
		}
		if ae.Message == "" {
			t.Errorf("%s：拒绝消息不得为空", tc.name)
		}
	}
}

func TestDeviceTextCharsetEmptyStillRejected(t *testing.T) {
	// 空串走长度校验，仍拒绝，错误码不变。
	err := validateDeviceActionArgs("text", map[string]any{"text": ""})
	assertDeviceErr(t, err, DeviceInvalidArgs)
}
