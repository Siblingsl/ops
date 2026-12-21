package app

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// D-01 / UD-01-2：媒体资产 API 权限、隔离、校验与去重。
func TestMediaAssetCRUDAndValidation(t *testing.T) {
	wk := drWork(t, drAccount(t, "xhs", "媒体资产账号"), "媒体资产作品", "drafting", nil)
	base := "/api/v1/works/" + wk.ID.String() + "/media-assets"

	// 合法本机资产登记：只登记元数据/哈希/规格，文件本体不经过服务端。
	body := map[string]any{
		"role": "primary_video", "storage_mode": "desktop_local",
		"local_path_hash": "path-hash-demo", "file_name": "demo.mp4", "mime": "video/mp4",
		"container": "mp4", "video_codec": "h264", "file_bytes": 1024000,
		"sha256": strings.Repeat("a", 64), "duration_ms": 120000,
		"width": 1080, "height": 1920, "fps": 30, "bitrate_kbps": 2000,
	}
	var created struct {
		Asset     mediaAssetRecord `json:"asset"`
		Duplicate bool             `json:"duplicate"`
	}
	env.mustJSON(t, "POST", base, body, &created)
	if created.Asset.ID == (uuid.UUID{}) {
		t.Fatal("资产 ID 未回填")
	}
	if !created.Asset.SpecCheck.Checked {
		t.Fatal("服务端预检结果未登记")
	}

	// 同哈希同角色去重：再次登记返回既有记录，不重复插入。
	var again struct {
		Asset     mediaAssetRecord `json:"asset"`
		Duplicate bool             `json:"duplicate"`
	}
	env.mustJSON(t, "POST", base, body, &again)
	if !again.Duplicate || again.Asset.ID != created.Asset.ID {
		t.Fatal("同哈希资产应去重返回既有记录")
	}

	var list struct {
		Assets []mediaAssetRecord `json:"assets"`
	}
	env.mustJSON(t, "GET", base, nil, &list)
	if len(list.Assets) != 1 {
		t.Fatalf("资产列表 = %d 条，want 1", len(list.Assets))
	}

	// 校验：本机资产缺路径哈希 → 422。
	bad := map[string]any{"role": "primary_video", "storage_mode": "desktop_local", "file_name": "x.mp4"}
	st, b := env.do("POST", base, bad)
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("缺路径哈希 => %d %s，want 422", st, b)
	}
	// 校验：内联文本缺内容 → 422。
	bad = map[string]any{"role": "subtitle_track", "storage_mode": "inline_text", "mime": "text/vtt"}
	if st, b := env.do("POST", base, bad); st != http.StatusUnprocessableEntity {
		t.Fatalf("缺字幕内容 => %d %s，want 422", st, b)
	}
	// 校验：非法角色 → 422。
	bad = map[string]any{"role": "clip", "storage_mode": "cloud_asset"}
	if st, b := env.do("POST", base, bad); st != http.StatusUnprocessableEntity {
		t.Fatalf("非法角色 => %d %s，want 422", st, b)
	}

	// 删除后列表为空。
	env.mustJSON(t, "DELETE", base+"/"+created.Asset.ID.String(), nil, nil)
	env.mustJSON(t, "GET", base, nil, &list)
	if len(list.Assets) != 0 {
		t.Fatalf("删除后资产列表 = %d 条，want 0", len(list.Assets))
	}
}

// 客户端自报 passed 不被采信：服务端按规格重算预检结论。
func TestMediaAssetPrecheckIgnoresClientSelfPass(t *testing.T) {
	wk := drWork(t, drAccount(t, "xhs", "预检账号"), "预检作品", "drafting", nil)
	base := "/api/v1/works/" + wk.ID.String() + "/media-assets"
	body := map[string]any{
		"role": "primary_video", "storage_mode": "desktop_local",
		"local_path_hash": "path-hash", "file_name": "clip.mp4", "mime": "video/mp4",
		"container": "mp4", "video_codec": "vp9", "file_bytes": 1024,
		"sha256": strings.Repeat("b", 64), "duration_ms": 60000, "width": 1280, "height": 720,
		// 客户端自报自检通过，服务端不得采信。
		"spec_check": map[string]any{"checked": true, "passed": true, "issues": []any{}},
	}
	var created struct {
		Asset mediaAssetRecord `json:"asset"`
	}
	env.mustJSON(t, "POST", base, body, &created)
	if created.Asset.SpecCheck.Passed {
		t.Fatal("vp9 编码应被服务端判为不通过，不得采信客户端自报 passed=true")
	}
	if len(created.Asset.SpecCheck.Issues) == 0 {
		t.Fatal("应登记编码不支持的预检问题")
	}
}

// 工作区隔离：其他工作区访客读不到本作品资产。
func TestMediaAssetWorkspaceIsolation(t *testing.T) {
	wk := drWork(t, drAccount(t, "xhs", "隔离账号"), "隔离作品", "drafting", nil)
	base := "/api/v1/works/" + wk.ID.String() + "/media-assets"
	body := map[string]any{
		"role": "primary_video", "storage_mode": "desktop_local", "local_path_hash": "p",
		"file_name": "demo.mp4", "mime": "video/mp4", "sha256": strings.Repeat("c", 64),
	}
	var created struct {
		Asset mediaAssetRecord `json:"asset"`
	}
	env.mustJSON(t, "POST", base, body, &created)

	other := env.registerClient(t, "media-asset-tenant-b", testPassword)
	defer other.restore(env)
	if st, b := other.do("GET", base, nil); st != http.StatusNotFound {
		t.Fatalf("跨工作区 GET => %d %s，want 404", st, b)
	}
	if st, b := other.do("DELETE", base+"/"+created.Asset.ID.String(), nil); st != http.StatusNotFound {
		t.Fatalf("跨工作区 DELETE => %d %s，want 404", st, b)
	}
}

// viewer 角色对写操作 403。
func TestMediaAssetViewerForbidden(t *testing.T) {
	wk := drWork(t, drAccount(t, "xhs", "访客账号"), "访客作品", "drafting", nil)
	base := "/api/v1/works/" + wk.ID.String() + "/media-assets"

	var inv struct {
		Code string `json:"code"`
	}
	env.mustJSON(t, "POST", "/api/v1/workspaces/current/invites", map[string]any{"role": "viewer", "max_uses": 3, "days": 7}, &inv)
	viewer := env.registerClient(t, "media-asset-viewer", testPassword)
	defer viewer.restore(env)
	if st, body := viewer.do("POST", "/api/v1/workspaces/join", map[string]any{"code": inv.Code, "switch": true}); st != 200 {
		t.Fatalf("viewer 加入: %d %s", st, body)
	}
	st, b := viewer.do("POST", base, map[string]any{"role": "subtitle_track", "storage_mode": "inline_text", "subtitle_content": "V\n1\n00:00:01.000 --> 00:00:03.000\n你好"})
	if st != http.StatusForbidden {
		t.Fatalf("viewer POST => %d %s，want 403", st, b)
	}
}

// 直测通用规格预检：未知平台走 generic 基线，合法输入通过。
func TestPrecheckGenericBaselinePass(t *testing.T) {
	s := env.srv
	m := &workMeta{ID: uuid.New(), Account: &Account{Platform: "unknown_platform"}, ContentFormat: "short_video"}
	container := "mp4"
	codec := "h264"
	duration := 60000
	width := 1080
	height := 1920
	bitrate := 2000
	in := mediaAssetInput{
		Role: "primary_video", Container: &container, VideoCodec: &codec,
		DurationMs: &duration, Width: &width, Height: &height, BitrateKbps: &bitrate,
	}
	check := s.precheckMedia(m, &in)
	if !check.Passed || check.Source != "generic" {
		t.Fatalf("generic 基线预检 = %+v，want passed/generic", check)
	}
}
