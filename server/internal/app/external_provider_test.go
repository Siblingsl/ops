package app

import (
	"context"
	"testing"
)

// A-06：外部平台自动同步 flag 默认关；env 显式列出同名方可应急开启。
func TestExternalProviderDefaultOff(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "")
	if externalProviderEnabled(context.Background()) {
		t.Fatal("feature should default to off")
	}
	if err := requireExternalProvider(context.Background()); err == nil {
		t.Fatal("require should reject when feature is off")
	}

	t.Setenv(agentWorkbenchFeatureEnv, "external_provider_sync")
	if !externalProviderEnabled(context.Background()) {
		t.Fatal("env listing the feature should enable it")
	}
	if err := requireExternalProvider(context.Background()); err != nil {
		t.Fatalf("require should pass when enabled: %v", err)
	}
}
