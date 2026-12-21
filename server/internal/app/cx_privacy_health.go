package app

import (
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"ops/internal/domain/privacy"
)

// cx_formal_downloads 特性开关（默认关闭）。
// 环境变量 OPS_CX_FORMAL_DOWNLOADS=1 时开放；在调用点读取，便于单测用 t.Setenv 切换。
// UINT-W2 已裁决：cx_formal_downloads 是独立 env 开关（不属于 OPS_AGENT_WORKBENCH_FEATURES 特性表），
// 不登记进 agent_workbenchFeatureNames；默认关，仅测试/联调进程显式设 OPS_CX_FORMAL_DOWNLOADS=1。
func cxFormalDownloadsEnabled() bool {
	return strings.TrimSpace(os.Getenv("OPS_CX_FORMAL_DOWNLOADS")) == "1"
}

// 健康报告缓存有效期：规则版本切换时缓存键随之变化并立即失效。
const cxPrivacyHealthCacheTTL = 30 * time.Second

// cxPrivacyCanaryCase 是一条规则的阳性/阴性 canary 夹具。
type cxPrivacyCanaryCase struct {
	RuleID   string
	Severity string
	Positive string
	Negative string
}

// canary 夹具与 privacy.CanaryFailures 同源：每条活跃 ERROR/WARN 规则至少一个
// 阳性（必须命中）和一个阴性（不得命中）。新增规则时必须同步补全这两条夹具。
var cxPrivacyHealthCanaries = []cxPrivacyCanaryCase{
	{"absolute_path_windows", "error", `C:\Users\fixture\article.html`, `C: is a drive label, not an absolute path`},
	{"absolute_path_home", "error", `/home/fixture/notes.txt`, `a home directory is not mentioned`},
	{"private_key_header", "error", `-----BEGIN PRIVATE KEY-----`, `PRIVATE KEY is only described`},
	{"credential_token", "error", `sk-` + strings.Repeat("a", 28), `The article mentions sk- as a term.`},
	{"email_candidate", "warn", `reader.fixture@example.invalid`, `reader fixture at example`},
	{"mobile_candidate", "warn", `13812345678`, `1381234567 is too short`},
	{"ip_address", "warn", `192.168.10.20`, `999.999.999.999 is not a usable IP`},
	{"internal_hostname", "warn", `db01.ops.internal`, `example.com is public naming`},
}

// cxPrivacyHealthReport 是扫描器健康模型的只读响应。
type cxPrivacyHealthReport struct {
	ScannerVersion string    `json:"scanner_version"`
	CanaryVersion  string    `json:"canary_version"`
	RuleCount      int       `json:"rule_count"`
	ScannerOK      bool      `json:"scanner_ok"`
	PolicyReady    bool      `json:"policy_ready"`
	Healthy        bool      `json:"healthy"`
	Failures       []string  `json:"failures"`
	CheckedAt      time.Time `json:"checked_at"`
}

type cxPrivacyHealthCache struct {
	mu      sync.Mutex
	key     string
	report  cxPrivacyHealthReport
}

var cxPrivacyHealthState = cxPrivacyHealthCache{}

// cxPrivacyEvaluateHealth 执行一次完整自检：canary 运行、编码夹具、每条活跃
// ERROR/WARN 规则的阳性/阴性覆盖、过期夹具核对。任一缺失/误报/漏报都记为失败。
func cxPrivacyEvaluateHealth() cxPrivacyHealthReport {
	failures := []string{}
	rules := privacy.ActiveRules()

	if !privacy.RunCanaries() {
		failures = append(failures, privacy.CanaryFailures()...)
	}
	if !privacy.DecodeCanaries() {
		failures = append(failures, "text_encoding")
	}

	active := make(map[string]privacy.Rule, len(rules))
	for _, rule := range rules {
		active[rule.ID] = rule
	}
	covered := make(map[string]cxPrivacyCanaryCase, len(cxPrivacyHealthCanaries))
	for _, c := range cxPrivacyHealthCanaries {
		covered[c.RuleID] = c
	}

	for _, rule := range rules {
		if rule.Severity != "error" && rule.Severity != "warn" {
			continue
		}
		c, ok := covered[rule.ID]
		if !ok {
			failures = append(failures, "canary_missing:"+rule.ID)
			continue
		}
		if !privacy.RuleMatches(rule.ID, c.Positive) {
			failures = append(failures, "canary_miss:"+rule.ID)
		}
		if privacy.RuleMatches(rule.ID, c.Negative) {
			failures = append(failures, "canary_false_positive:"+rule.ID)
		}
	}
	for _, c := range cxPrivacyHealthCanaries {
		if _, ok := active[c.RuleID]; !ok {
			failures = append(failures, "canary_stale:"+c.RuleID)
		}
	}

	scannerOK := len(failures) == 0
	report := cxPrivacyHealthReport{
		ScannerVersion: privacy.ScannerVersion,
		CanaryVersion:  privacy.CanaryVersion,
		RuleCount:      len(rules),
		ScannerOK:      scannerOK,
		PolicyReady:    true, // Q-CX-03 已拍板（90 D-165）：邮箱/手机号 WARN + 本人知悉确认；ERROR 阻断。
		Healthy:        scannerOK,
		Failures:       failures,
		CheckedAt:      time.Now().UTC(),
	}
	if len(failures) == 0 {
		report.Failures = []string{}
	}
	return report
}

// cxPrivacyScannerHealth 返回缓存的健康报告；版本切换或缓存过期时重新自检。
func cxPrivacyScannerHealth() cxPrivacyHealthReport {
	cxPrivacyHealthState.mu.Lock()
	defer cxPrivacyHealthState.mu.Unlock()
	key := privacy.ScannerVersion + "/" + privacy.CanaryVersion
	if cxPrivacyHealthState.key == key && time.Since(cxPrivacyHealthState.report.CheckedAt) < cxPrivacyHealthCacheTTL {
		return cxPrivacyHealthState.report
	}
	report := cxPrivacyEvaluateHealth()
	cxPrivacyHealthState.key = key
	cxPrivacyHealthState.report = report
	return report
}

// cxPrivacyScannerHealthOK 供下载门禁与 complete 链路调用：扫描器自检通过且策略就绪。
func cxPrivacyScannerHealthOK() bool {
	report := cxPrivacyScannerHealth()
	return report.ScannerOK && report.PolicyReady
}

// 进程启动自检：首次评估并缓存；失败写日志（落库审计由 handler 在请求时记录）。
func init() {
	report := cxPrivacyEvaluateHealth()
	cxPrivacyHealthState.mu.Lock()
	cxPrivacyHealthState.key = privacy.ScannerVersion + "/" + privacy.CanaryVersion
	cxPrivacyHealthState.report = report
	cxPrivacyHealthState.mu.Unlock()
	if !report.Healthy {
		slog.Error("privacy scanner startup self-check failed", "failures", report.Failures)
	}
}

// getCXPrivacyScannerHealth 只读返回扫描器健康模型；会话中间件已限定当前工作区，
// viewer 及以上角色可读。
func (s *Server) getCXPrivacyScannerHealth(w http.ResponseWriter, r *http.Request) error {
	report := cxPrivacyScannerHealth()
	s.audit(r.Context(), "cx_privacy_scanner_health", "workspace", ident(r.Context()).WorkspaceID.String(), "ok", map[string]any{
		"scanner_ok": report.ScannerOK,
		"healthy":    report.Healthy,
		"failures":   report.Failures,
	})
	return ok(w, report)
}
