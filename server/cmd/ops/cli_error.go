package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// CF-CX-17 / T-CX24（DEV-CX14 CLI）：只读 CLI 的稳定退出码映射。
// 口径与 docs/24 §5.5「FR-CX-24 构建校验 CLI」一致：
//
//	0  通过：校验通过并已落盘（如有导出）
//	1  校验差异：归档被篡改、字节/SHA256 不符、证据序列异常、隐私报告自洽失败（report.OK=false）
//	2  不可导出 / 权限或 WARN 门禁：401/403/缺会话凭证；目标非空或重名未 --overwrite；
//	   落盘写入/fsync/rename 失败等导出被门禁或目标条件拒绝
//	3  网络：连接失败、超时、TLS/传输错误、响应读取失败、3xx 未跟随、5xx 服务端传输错误
//	4  构建 failed：构建不存在（404/410）、failed/过期/缺文件等服务端构建不可用状态
//	6  参数错误：未知子命令、flag 解析失败、缺必填/互斥参数、--base-url 不合规、
//	   目标路径穿越或安全名拒绝等 CLI 调用面问题
//
// 退出码 5 保留未用。普通未分类错误默认归 1（校验/运行失败），不抬高为其他分类。
const (
	exitOK         = 0
	exitVerifyFail = 1
	exitGate       = 2
	exitNetwork    = 3
	exitBuild      = 4
	exitParam      = 6
)

// 稳定门禁原因（docs/24 §5.5 / 1530）：WARN 未确认。CLI 不自行替人确认，只引导到 UI。
const cliReasonPrivacyUnacknowledged = "privacy_unacknowledged"

// cliError 携带稳定退出码；命令层在分类点包装，main 层只读取码，不重新判定业务语义。
type cliError struct {
	code   int
	reason string
	msg    string
	cause  error
}

func (e *cliError) Error() string {
	if e.cause != nil {
		return e.msg + "：" + e.cause.Error()
	}
	return e.msg
}

func (e *cliError) Unwrap() error { return e.cause }

func (e *cliError) ExitCode() int { return e.code }

// Reason 返回稳定业务原因（如 privacy_unacknowledged）；无细分原因为空串。
func (e *cliError) Reason() string { return e.reason }

func newCLIError(code int, msg string, cause error) *cliError {
	return &cliError{code: code, msg: msg, cause: cause}
}

func newCLIErrorReason(code int, reason, msg string, cause error) *cliError {
	return &cliError{code: code, reason: reason, msg: msg, cause: cause}
}

// cliParamError 参数/用法/路径非法 → 6。
func cliParamError(msg string, cause error) error {
	return newCLIError(exitParam, msg, cause)
}

// cliGateError 不可导出/权限/WARN 门禁 → 2。
func cliGateError(msg string, cause error) error {
	return newCLIError(exitGate, msg, cause)
}

// cliNetworkError 网络/传输 → 3。
func cliNetworkError(msg string, cause error) error {
	return newCLIError(exitNetwork, msg, cause)
}

// cliBuildError 构建 failed/不可用 → 4。
func cliBuildError(msg string, cause error) error {
	return newCLIError(exitBuild, msg, cause)
}

// cliExitCode 从错误链取稳定退出码；未分类错误归 1。
func cliExitCode(err error) int {
	var ce *cliError
	if errors.As(err, &ce) {
		return ce.ExitCode()
	}
	return exitVerifyFail
}

// classifyHTTPStatus 把远程非 200 状态映射到退出码（docs/24 §5.5）：
// 401/403 权限门禁 → 2；404/410 构建不存在 → 4；其余（3xx/5xx 等）→ 网络 3。
func classifyHTTPStatus(status int) int {
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return exitGate
	case http.StatusNotFound, http.StatusGone:
		return exitBuild
	default:
		return exitNetwork
	}
}

// errorCodeFromCLIBody 从服务端错误体 {"error":{"code":...}} 取稳定错误码；解析失败返回空串。
func errorCodeFromCLIBody(body []byte) string {
	var envelope struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return ""
	}
	return strings.TrimSpace(envelope.Error.Code)
}

// privacyUnacknowledgedReason 把服务端 WARN 未确认家族原因归一到 CLI 稳定原因；
// 旧内部原因 privacy_ack_required 兼容保留，viewer_ack_unavailable / truncated 归门禁但保留原原因。
func privacyUnacknowledgedReason(code string) string {
	switch code {
	case "privacy_ack_required":
		return cliReasonPrivacyUnacknowledged
	default:
		return code
	}
}

// isPrivacyGateCode 判断是否属于「WARN 未确认 / 回执受限」门禁家族。
func isPrivacyGateCode(code string) bool {
	switch code {
	case cliReasonPrivacyUnacknowledged, "privacy_ack_required", "viewer_ack_unavailable", "privacy_findings_truncated":
		return true
	}
	return false
}

// sameOrigin 判断两个 URL 是否同源（scheme + host + port 一致）。
func sameOrigin(a, b *url.URL) bool {
	if a == nil || b == nil {
		return false
	}
	return a.Scheme == b.Scheme && a.Hostname() == b.Hostname() && a.Port() == b.Port()
}

// cliCheckRedirect：CLI HTTP 客户端的重定向策略。
//
// 口径（Q-CX-07 / T-CX24「认证重定向安全」、docs/24 §5.5「不跟随跨源带认证重定向」）：
//   - 默认不跟随：CheckRedirect 返回 ErrUseLastResponse，3xx 响应原样交回调用方，
//     不由客户端自动跳转；
//   - 防御性剥离：若未来放开跟随，跨源跳转前删除 Authorization/Cookie，
//     会话凭证不得带给第三方源；同源跳转保留凭证。
func cliCheckRedirect(req *http.Request, via []*http.Request) error {
	if len(via) > 0 && !sameOrigin(req.URL, via[0].URL) {
		req.Header.Del("Authorization")
		req.Header.Del("Cookie")
	}
	return http.ErrUseLastResponse
}

// newOpsHTTPClient 构造只读 CLI 使用的 HTTP 客户端：不自动跟随重定向，超时由调用方给定。
func newOpsHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:       timeout,
		CheckRedirect: cliCheckRedirect,
	}
}
