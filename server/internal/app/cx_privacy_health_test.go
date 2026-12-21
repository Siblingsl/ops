package app

import (
	"testing"

	"ops/internal/domain/privacy"
)

func TestPrivacyHealthModelHealthyBaseline(t *testing.T) {
	report := cxPrivacyEvaluateHealth()
	if !report.ScannerOK || !report.Healthy || !report.PolicyReady {
		t.Fatalf("baseline scanner must be healthy: %+v", report)
	}
	if len(report.Failures) != 0 {
		t.Fatalf("baseline failures must be empty: %v", report.Failures)
	}
	if report.ScannerVersion != privacy.ScannerVersion || report.CanaryVersion != privacy.CanaryVersion {
		t.Fatalf("version mismatch: %+v", report)
	}
	if report.RuleCount != len(privacy.ActiveRules()) {
		t.Fatalf("rule count mismatch: %d vs %d", report.RuleCount, len(privacy.ActiveRules()))
	}
}

func TestPrivacyHealthCanaryCoversEveryActiveRule(t *testing.T) {
	rules := privacy.ActiveRules()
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
			t.Fatalf("rule %s has no canary pair", rule.ID)
		}
		if !privacy.RuleMatches(rule.ID, c.Positive) {
			t.Fatalf("canary positive missed for %s: %q", rule.ID, c.Positive)
		}
		if privacy.RuleMatches(rule.ID, c.Negative) {
			t.Fatalf("canary false positive for %s: %q", rule.ID, c.Negative)
		}
	}
}

func TestPrivacyHealthMissingCanaryIsUnhealthy(t *testing.T) {
	original := cxPrivacyHealthCanaries
	defer func() { cxPrivacyHealthCanaries = original }()
	// 摘除一条规则的 canary 夹具：健康模型必须判失败，不得 pass。
	cxPrivacyHealthCanaries = cxPrivacyHealthCanaries[:len(cxPrivacyHealthCanaries)-1]
	report := cxPrivacyEvaluateHealth()
	if report.ScannerOK || report.Healthy {
		t.Fatalf("missing canary must be unhealthy: %+v", report)
	}
	if len(report.Failures) == 0 {
		t.Fatal("failure reasons must be recorded")
	}
}

func TestPrivacyHealthFalsePositiveIsUnhealthy(t *testing.T) {
	original := cxPrivacyHealthCanaries
	defer func() { cxPrivacyHealthCanaries = original }()
	cxPrivacyHealthCanaries = append(append([]cxPrivacyCanaryCase(nil), original[:len(original)-1]...),
		cxPrivacyCanaryCase{RuleID: "email_candidate", Severity: "warn", Positive: "reader.fixture@example.invalid", Negative: "reader.fixture@example.invalid"})
	report := cxPrivacyEvaluateHealth()
	if report.ScannerOK || report.Healthy {
		t.Fatalf("false-positive canary must be unhealthy: %+v", report)
	}
}

func TestPrivacyHealthEndpointReturnsReadOnlyReport(t *testing.T) {
	var report struct {
		ScannerVersion string   `json:"scanner_version"`
		RuleCount      int      `json:"rule_count"`
		ScannerOK      bool     `json:"scanner_ok"`
		PolicyReady    bool     `json:"policy_ready"`
		Healthy        bool     `json:"healthy"`
		Failures       []string `json:"failures"`
	}
	env.mustJSON(t, "GET", "/api/v1/cx/privacy-scanner/health", nil, &report)
	if report.ScannerVersion != privacy.ScannerVersion {
		t.Fatalf("version mismatch: %+v", report)
	}
	if !report.ScannerOK || !report.Healthy || !report.PolicyReady {
		t.Fatalf("endpoint must report healthy baseline: %+v", report)
	}
}
