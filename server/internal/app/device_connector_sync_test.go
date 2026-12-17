package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// DEV-DC03-S2（docs/45 §5.1、§5.2①②⑨、§5.4）：sync / 设备列表 / 能力投影 handler 测试。
// 走真实 DB（env 共享测试库）；身份与验签桌面设备注入请求上下文，HTTP 路由注册归 S5。

// seedDeviceConnectorDesktop 造一台归属当前 owner 的桌面设备，返回工作区/用户/设备 ID，并注册清理。
func seedDeviceConnectorDesktop(t *testing.T) (uuid.UUID, uuid.UUID, uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	me := env.me(t)
	workspaceID, err := uuid.Parse(me.Workspace.ID)
	if err != nil {
		t.Fatal(err)
	}
	userID, err := uuid.Parse(me.UserID)
	if err != nil {
		t.Fatal(err)
	}
	deviceID := uuid.New()
	pub := make([]byte, 32)
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO desktop_device
		(id, user_id, public_key, name, platform, version)
		VALUES ($1,$2,$3,'测试桌面设备','windows-x64','1.0')`,
		deviceID, userID, pub); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM agent_device WHERE desktop_device_id=$1`, deviceID)
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM desktop_device WHERE id=$1`, deviceID)
	})
	return workspaceID, userID, deviceID
}

// deviceConnectorReq 构造直调 handler 的请求：注入身份（与可选验签桌面设备）。
func deviceConnectorReq(method, path string, body []byte, wsID, userID uuid.UUID, role string, deviceID uuid.UUID) *http.Request {
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	id := &identity{UserID: userID, WorkspaceID: wsID, Role: role}
	ctx := context.WithValue(req.Context(), ctxMember, id)
	if deviceID != uuid.Nil {
		ctx = withDesktopVerifiedDevice(ctx, deviceID)
	}
	return req.WithContext(ctx)
}

func decodeDeviceBody(t *testing.T, rec *httptest.ResponseRecorder, out any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
		t.Fatalf("decode %s: %v (%s)", rec.Body.String(), err, rec.Body.String())
	}
}

// TestDeviceSyncAndList 覆盖：首报 upsert（在线/离线保留行）、再次同步离线置位、列表脱敏与
// desktop_online、活动租约读时计算、能力快照形状，以及 viewer / 代访问 403 闸门。
func TestDeviceSyncAndList(t *testing.T) {
	wsID, userID, deviceID := seedDeviceConnectorDesktop(t)
	ctx := context.Background()

	android := map[string]any{
		"platform": "android", "external_id": "serial-android-1", "name": "ONEPLUS A6000",
		"state": "device", "connection": "usb", "os_version": "14",
	}
	ios := map[string]any{
		"platform": "ios", "external_id": "udid-ios-1", "name": "iPhone 13",
		"state": "unpaired", "connection": "usb", "os_version": "17",
	}
	syncBody := map[string]any{
		"runtime": map[string]any{
			"name": "phonebeam", "version": "0.1.2", "available": true,
			"source": "bundled", "ai_consent": true,
		},
		"devices": []map[string]any{android, ios},
	}
	raw, _ := json.Marshal(syncBody)

	// 1. 首报：200，返回设备数与 server_time。
	rec := httptest.NewRecorder()
	if err := env.srv.handleDesktopDeviceConnectorSync(rec,
		deviceConnectorReq(http.MethodPost, "/api/v1/desktop/device-connectors/sync", raw, wsID, userID, "owner", deviceID)); err != nil {
		t.Fatalf("sync: %v", err)
	}
	var syncOut struct {
		OK         bool   `json:"ok"`
		Devices    int    `json:"devices"`
		ServerTime string `json:"server_time"`
	}
	decodeDeviceBody(t, rec, &syncOut)
	if syncOut.Devices != 2 || syncOut.ServerTime == "" {
		t.Fatalf("sync response: %+v", syncOut)
	}

	// 2. DB：android 在线；ios 未授权离线但保留行；capabilities 形状正确。
	var online bool
	var caps map[string]any
	if err := env.srv.db.QueryRow(ctx, `SELECT online, capabilities FROM agent_device
		WHERE workspace_id=$1 AND user_id=$2 AND platform='android' AND external_id='serial-android-1'`,
		wsID, userID).Scan(&online, &caps); err != nil {
		t.Fatal(err)
	}
	if !online {
		t.Fatal("android(state=device) 应在线")
	}
	if caps["ai_consent"] != true || caps["runtime_version"] != "0.1.2" || caps["runtime_source"] != "bundled" {
		t.Fatalf("android capabilities: %v", caps)
	}
	var iosOnline bool
	if err := env.srv.db.QueryRow(ctx, `SELECT online FROM agent_device
		WHERE workspace_id=$1 AND user_id=$2 AND platform='ios' AND external_id='udid-ios-1'`,
		wsID, userID).Scan(&iosOnline); err != nil {
		t.Fatal(err)
	}
	if iosOnline {
		t.Fatal("ios(state=unpaired) 应离线")
	}

	// 3. 再次只报 android：未出现的 ios 仍离线（保留行）。
	syncBody["devices"] = []map[string]any{android}
	raw2, _ := json.Marshal(syncBody)
	rec2 := httptest.NewRecorder()
	if err := env.srv.handleDesktopDeviceConnectorSync(rec2,
		deviceConnectorReq(http.MethodPost, "/api/v1/desktop/device-connectors/sync", raw2, wsID, userID, "owner", deviceID)); err != nil {
		t.Fatalf("resync: %v", err)
	}
	if err := env.srv.db.QueryRow(ctx, `SELECT online FROM agent_device
		WHERE workspace_id=$1 AND user_id=$2 AND platform='ios' AND external_id='udid-ios-1'`,
		wsID, userID).Scan(&iosOnline); err != nil {
		t.Fatal(err)
	}
	if iosOnline {
		t.Fatal("未出现在本次上报的 ios 应保持离线")
	}

	// 4. 设备列表：字段严格按 §5.2②；绝不含 external_id；desktop_online 新鲜；活动租约读时计算。
	recL := httptest.NewRecorder()
	if err := env.srv.handleListAgentDevices(recL,
		deviceConnectorReq(http.MethodGet, "/api/v1/agent/devices", nil, wsID, userID, "owner", uuid.Nil)); err != nil {
		t.Fatalf("list: %v", err)
	}
	bodyText := recL.Body.String()
	if strings.Contains(bodyText, "serial-android-1") || strings.Contains(bodyText, "udid-ios-1") {
		t.Fatal("列表响应泄漏 external_id")
	}
	var listOut struct {
		Devices []struct {
			ID               string `json:"id"`
			Platform         string `json:"platform"`
			Name             string `json:"name"`
			ShortID          string `json:"short_id"`
			State            string `json:"state"`
			Online           bool   `json:"online"`
			Connection       string `json:"connection"`
			DesktopOnline    bool   `json:"desktop_online"`
			LastSeenAt       string `json:"last_seen_at"`
			ActiveGrantID    string `json:"active_grant_id"`
			ActiveGrantScope string `json:"active_grant_scope"`
		} `json:"devices"`
	}
	decodeDeviceBody(t, recL, &listOut)
	if len(listOut.Devices) != 2 {
		t.Fatalf("列表应有 2 台设备：%+v", listOut.Devices)
	}
	for _, d := range listOut.Devices {
		if len(d.ShortID) != 8 {
			t.Fatalf("short_id 应为 8 位 hex：%+v", d)
		}
		if !d.DesktopOnline {
			t.Fatalf("刚同步的设备 desktop_online 应为 true：%+v", d)
		}
		if d.ActiveGrantID != "" || d.ActiveGrantScope != "" {
			t.Fatalf("无活动租约时不应返回 grant：%+v", d)
		}
		if d.LastSeenAt == "" {
			t.Fatalf("last_seen_at 不应为空：%+v", d)
		}
	}

	// 5. 能力快照（owner）：形状按 §5.2⑨。
	recC := httptest.NewRecorder()
	if err := env.srv.handleDeviceCapabilities(recC,
		deviceConnectorReq(http.MethodGet, "/api/v1/agent/device/capabilities", nil, wsID, userID, "owner", uuid.Nil)); err != nil {
		t.Fatalf("capabilities: %v", err)
	}
	var capOut map[string]any
	decodeDeviceBody(t, recC, &capOut)
	if capOut["device_state"] != "connected" {
		t.Fatalf("device_state 应为 connected：%+v", capOut)
	}
	if capOut["connected_devices"].(float64) != 1 {
		t.Fatalf("connected_devices 应为 1：%+v", capOut)
	}
	if capOut["runtime_state"] != "ready" {
		t.Fatalf("runtime_state 应为 ready：%+v", capOut)
	}
	if capOut["ai_consent"] != true {
		t.Fatalf("ai_consent 应为 true：%+v", capOut)
	}
	if capOut["vision_required"] != true {
		t.Fatalf("vision_required 应为 true：%+v", capOut)
	}
	actions, _ := capOut["actions"].([]any)
	if len(actions) != 6 {
		t.Fatalf("actions 应为 6 项：%+v", capOut["actions"])
	}
	limits, _ := capOut["limits"].(map[string]any)
	for _, key := range []string{"budget_window_seconds", "budget_max_commands", "grant_max_seconds",
		"observe_deadline_seconds", "action_deadline_seconds"} {
		if _, ok := limits[key]; !ok {
			t.Fatalf("limits 缺 %s：%+v", key, limits)
		}
	}

	// 6. 闸门：viewer 与代访问（AdminOverride）403 device_policy_denied。
	recV := httptest.NewRecorder()
	err := env.srv.handleDeviceCapabilities(recV,
		deviceConnectorReq(http.MethodGet, "/api/v1/agent/device/capabilities", nil, wsID, userID, "viewer", uuid.Nil))
	assertDevicePolicyDenied(t, err)

	overrideReq := httptest.NewRequest(http.MethodGet, "/api/v1/agent/device/capabilities", nil)
	overrideCtx := context.WithValue(overrideReq.Context(), ctxMember,
		&identity{UserID: userID, WorkspaceID: wsID, Role: "owner", AdminOverride: true})
	recO := httptest.NewRecorder()
	err = env.srv.handleDeviceCapabilities(recO, overrideReq.WithContext(overrideCtx))
	assertDevicePolicyDenied(t, err)
}

// TestDeviceSyncValidation 覆盖 sync 入参校验：>20 台、external_id 非法、state 非法 → 422 device_invalid_args。
func TestDeviceSyncValidation(t *testing.T) {
	wsID, userID, deviceID := seedDeviceConnectorDesktop(t)

	many := make([]map[string]any, 0, 21)
	for i := 0; i < 21; i++ {
		many = append(many, map[string]any{
			"platform": "android", "external_id": "serial-x", "name": "x",
			"state": "device", "connection": "usb", "os_version": "",
		})
	}
	raw, _ := json.Marshal(map[string]any{"runtime": map[string]any{"source": "bundled", "ai_consent": true}, "devices": many})
	rec := httptest.NewRecorder()
	err := env.srv.handleDesktopDeviceConnectorSync(rec,
		deviceConnectorReq(http.MethodPost, "/api/v1/desktop/device-connectors/sync", raw, wsID, userID, "owner", deviceID))
	assertDeviceInvalidArgs(t, err)

	badExt := map[string]any{
		"runtime": map[string]any{"source": "bundled", "ai_consent": true},
		"devices": []map[string]any{{
			"platform": "android", "external_id": "", "name": "x",
			"state": "device", "connection": "usb", "os_version": "",
		}},
	}
	raw2, _ := json.Marshal(badExt)
	rec2 := httptest.NewRecorder()
	err = env.srv.handleDesktopDeviceConnectorSync(rec2,
		deviceConnectorReq(http.MethodPost, "/api/v1/desktop/device-connectors/sync", raw2, wsID, userID, "owner", deviceID))
	assertDeviceInvalidArgs(t, err)

	badState := map[string]any{
		"runtime": map[string]any{"source": "bundled", "ai_consent": true},
		"devices": []map[string]any{{
			"platform": "android", "external_id": "serial-ok", "name": "x",
			"state": "hologram", "connection": "usb", "os_version": "",
		}},
	}
	raw3, _ := json.Marshal(badState)
	rec3 := httptest.NewRecorder()
	err = env.srv.handleDesktopDeviceConnectorSync(rec3,
		deviceConnectorReq(http.MethodPost, "/api/v1/desktop/device-connectors/sync", raw3, wsID, userID, "owner", deviceID))
	assertDeviceInvalidArgs(t, err)
}

func assertDevicePolicyDenied(t *testing.T, err error) {
	t.Helper()
	if err == nil {
		t.Fatal("want 403 device_policy_denied")
	}
	var ae *APIError
	if !errors.As(err, &ae) {
		t.Fatalf("want APIError: %v", err)
	}
	if ae.Code != DevicePolicyDenied || ae.Status != http.StatusForbidden {
		t.Fatalf("code=%s status=%d, want device_policy_denied/403", ae.Code, ae.Status)
	}
}

func assertDeviceInvalidArgs(t *testing.T, err error) {
	t.Helper()
	if err == nil {
		t.Fatal("want 422 device_invalid_args")
	}
	var ae *APIError
	if !errors.As(err, &ae) {
		t.Fatalf("want APIError: %v", err)
	}
	if ae.Code != DeviceInvalidArgs || ae.Status != http.StatusUnprocessableEntity {
		t.Fatalf("code=%s status=%d, want device_invalid_args/422", ae.Code, ae.Status)
	}
}
