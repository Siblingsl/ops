package app

import (
	"encoding/json"
	"net/http"
	"testing"

	"ops/internal/platformfmt"
)

// W16 ACD 盘点 / C-04：补注册表只读接口的 HTTP 契约回归。
// 既有包级测试覆盖平台/形态矩阵、白名单、planned 占位与隐藏过滤；本用例锁定 GET /platforms/registry
// 经 handler 后：viewer 可读、planned 平台保留可见、hidden 不返回、planned 通道全部 Supported=false、
// 每个平台带标准指标 schema。只读，不触发写入，不依赖真实平台账号。

func TestW16ACDPlatformRegistryEndpointContract(t *testing.T) {
	ws, _ := intelWS(t)
	call := env.callIntel(t, env.srv.getPlatformRegistry, ws, "viewer", http.MethodGet, "/api/v1/platforms/registry", nil)
	if call.status != http.StatusOK {
		t.Fatalf("registry status=%d, body=%s", call.status, call.body)
	}

	var list []platformfmt.PlatformDescriptor
	if err := json.Unmarshal(call.body, &list); err != nil {
		t.Fatalf("unmarshal: %v, body=%s", err, call.body)
	}
	if len(list) == 0 {
		t.Fatal("注册表不得为空")
	}

	byKey := map[string]platformfmt.PlatformDescriptor{}
	for _, p := range list {
		byKey[p.Key] = p
		if p.Status == platformfmt.StatusHidden {
			t.Errorf("hidden 平台不得出现在注册表: %s", p.Key)
		}
		if len(p.MetricsSchema) == 0 {
			t.Errorf("平台 %s 缺少标准指标 schema", p.Key)
		}
	}

	// planned 占位平台必须保留可见（仅展示、不可建作品）；D-261 后仅剩 youtube 为 planned。
	for _, planned := range []string{"youtube"} {
		p, ok := byKey[planned]
		if !ok {
			t.Fatalf("planned 平台 %s 缺失", planned)
		}
		if p.Status != platformfmt.StatusPlanned {
			t.Errorf("%s status=%s, want planned", planned, p.Status)
		}
		for _, ch := range p.Channels {
			if ch.Supported {
				t.Errorf("planned 平台 %s 通道 %s 不得 Supported=true", planned, ch.Channel)
			}
			if ch.DefaultOn {
				t.Errorf("planned 平台 %s 通道 %s 不得 DefaultOn=true", planned, ch.Channel)
			}
		}
	}

	// D-261：B站/视频号已开放为 available——桌面与人工通道受支持且默认开启，api 通道仍不可用。
	for _, key := range []string{"wechat_channels", "bilibili"} {
		p, ok := byKey[key]
		if !ok {
			t.Fatalf("available 平台 %s 缺失", key)
		}
		if p.Status != platformfmt.StatusAvailable {
			t.Errorf("%s status=%s, want available", key, p.Status)
		}
		for _, ch := range p.Channels {
			switch ch.Channel {
			case "desktop", "manual":
				if !ch.Supported || !ch.DefaultOn {
					t.Errorf("available 平台 %s 通道 %s 应 Supported 且 DefaultOn，got %+v", key, ch.Channel, ch)
				}
			case "api":
				if ch.Supported {
					t.Errorf("available 平台 %s 的 api 通道仍不可用，got %+v", key, ch)
				}
			}
		}
	}

	// available 平台至少一个，且其 desktop/api/manual 通道可标注支持。
	var available int
	for _, p := range list {
		if p.Status == platformfmt.StatusAvailable {
			available++
		}
	}
	if available == 0 {
		t.Fatal("注册表应至少包含一个 available 平台")
	}
}
