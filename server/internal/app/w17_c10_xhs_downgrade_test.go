package app

import (
	"strings"
	"testing"

	"ops/internal/platformfmt"
)

// C-10（O6 批准 B 降级）：小红书桌面自动填写通道在真实账号复验通过前，不得被能力模型
// 报告为可用或已校准；人工通道与既有 RulePack/执行器能力保留。复验口径沿用既有 calibrated
// （真实成功回读）信号，不新增“已验证”伪造字段；真实账号复验仍外部阻塞，本测试不宣称自动回填通过。

func TestC10XhsDesktopUnverifiedNeverAvailable(t *testing.T) {
	spec, ok := publishCapabilitySpecFor("xhs", "desktop")
	if !ok {
		t.Fatal("注册表缺少 xhs/desktop 能力行；RulePack/执行器入口不得被删除")
	}

	cases := []struct {
		name    string
		signals publishCapabilitySignals
	}{
		{"离线未登录", publishCapabilitySignals{CalibrationReason: "calibration_missing"}},
		{"在线已登录但未成功填写", publishCapabilitySignals{DesktopOnline: true, AccountLogin: true, CalibrationReason: "calibration_missing"}},
		{"适配器版本已变化", publishCapabilitySignals{DesktopOnline: true, AccountLogin: true, AdapterVersion: "xhs-fill-v0", CurrentVersion: "xhs-fill-v1", CalibrationReason: "adapter_version_changed"}},
	}

	for _, tc := range cases {
		out := buildPublishCapability(spec, tc.signals)
		if out.Available || out.Calibrated {
			t.Fatalf("%s：未复验的 xhs 桌面通道不得可用/已校准: %#v", tc.name, out)
		}
		if strings.TrimSpace(out.DisabledReason) == "" {
			t.Fatalf("%s：禁用原因不得为空，必须向用户说明降级原因", tc.name)
		}
	}

	// 人工接管通道必须保持可用：降级只隐藏自动回填入口，不删除复制/人工发布能力。
	manual, ok := publishCapabilitySpecFor("xhs", "manual")
	if !ok {
		t.Fatal("注册表缺少 xhs/manual 能力行")
	}
	manualOut := buildPublishCapability(manual, publishCapabilitySignals{})
	if !manualOut.Available {
		t.Fatal("xhs 人工通道必须保持可用")
	}
}

func TestC10XhsRulePackRetained(t *testing.T) {
	desc, ok := platformfmt.Descriptor("xhs")
	if !ok {
		t.Fatal("注册表缺少 xhs 平台形态")
	}
	if desc.RulePackKey != "xhs" {
		t.Fatalf("xhs RulePackKey 应保留为 xhs（RulePack/执行器不随降级删除），got %q", desc.RulePackKey)
	}
}
