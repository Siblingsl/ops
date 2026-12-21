package app

import (
	"context"
	"os"
	"strings"
)

// A-06 / UA-06-2：外部数据平台自动采集同步开关。
// 合规口径（U00-03 / D-236）：仅官方开放 API 或书面授权后才允许自动采集；默认关。
// 本工单未在 agentWorkbenchFeatureNames 登记该名称（不做 flag 注册）；
// UINT 后续在特性表登记 `external_provider_sync` 后，DB 闸门路径才生效；
// env OPS_AGENT_WORKBENCH_FEATURES 显式列出同名可应急开启。

const externalProviderFeature = "external_provider_sync"

// externalProviderEnabled 判定外部平台自动同步是否开放。
func externalProviderEnabled(ctx context.Context) bool {
	if s := runtimeGatesServer.Load(); s != nil && s.agentWorkbenchFeatures(ctx)[externalProviderFeature] {
		return true
	}
	for _, name := range strings.Split(os.Getenv(agentWorkbenchFeatureEnv), ",") {
		if strings.TrimSpace(name) == externalProviderFeature {
			return true
		}
	}
	return false
}

// requireExternalProvider 校验自动同步闸门；未开放返回 409 合规错误。
func requireExternalProvider(ctx context.Context) error {
	if externalProviderEnabled(ctx) {
		return nil
	}
	return apiErr(409, "agent_feature_unavailable", "外部平台数据自动同步尚未开放（需官方 API 或书面授权）")
}
