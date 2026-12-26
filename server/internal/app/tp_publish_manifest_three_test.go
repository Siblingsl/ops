package app

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func tpManifestNewAccount(t *testing.T, platform, format, name string) Account {
	t.Helper()
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform":       platform,
		"name":           name + "-" + uuid.NewString()[:6],
		"content_format": format,
	}, &a)
	return a
}

func tpManifestWorkspaceID(t *testing.T, wk Work) uuid.UUID {
	t.Helper()
	var ws uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(), `SELECT a.workspace_id
		FROM work w JOIN platform_account a ON a.id=w.account_id WHERE w.id=$1`, wk.ID).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	return ws
}

// tpManifestWork creates a work with tags/topics and one section, without uploading assets.
func tpManifestWork(t *testing.T, a Account, title string, tags, topics []string) Work {
	t.Helper()
	var wk Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]string{"title": title}, &wk)
	patch := map[string]any{"tags": tags}
	if topics != nil {
		patch["topics"] = topics
	}
	env.mustJSON(t, "PATCH", "/api/v1/works/"+wk.ID.String(), patch, nil)
	_, err := env.srv.db.Exec(context.Background(), `INSERT INTO work_section (work_id, position, heading, content_md, origin)
		VALUES ($1,0,'正文',$2,'human')`, wk.ID, "这是发布正文，包含足够的内容用于 manifest 校验。")
	if err != nil {
		t.Fatal(err)
	}
	env.mustJSON(t, "GET", "/api/v1/works/"+wk.ID.String(), nil, &wk)
	return wk
}

func tpManifestInsertPrimaryVideo(t *testing.T, wk Work, sha, fileName string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := env.srv.db.QueryRow(context.Background(), `INSERT INTO work_media_asset
		(workspace_id, work_id, role, storage_mode, file_name, mime, sha256)
		VALUES ($1,$2,'primary_video','desktop_local',$3,'video/mp4',$4) RETURNING id`,
		tpManifestWorkspaceID(t, wk), wk.ID, fileName, sha).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func tpManifestInsertCloudCover(t *testing.T, wk Work, role string, asset Asset) uuid.UUID {
	t.Helper()
	var sha string
	if err := env.srv.db.QueryRow(context.Background(), `SELECT sha256 FROM asset WHERE id=$1`, asset.ID).Scan(&sha); err != nil {
		t.Fatal(err)
	}
	var id uuid.UUID
	err := env.srv.db.QueryRow(context.Background(), `INSERT INTO work_media_asset
		(workspace_id, work_id, role, storage_mode, cloud_asset_id, file_name, mime, sha256)
		VALUES ($1,$2,$3,'cloud_asset',$4,'cover.png','image/png',$5) RETURNING id`,
		tpManifestWorkspaceID(t, wk), wk.ID, role, asset.ID, sha).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func tpManifestHasBlock(v PublishValidation, code, field string) bool {
	for _, check := range v.Checks {
		if check.Code == code && check.Field == field && !check.OK && check.Severity == "block" {
			return true
		}
	}
	return false
}

func TestTPPublishManifestThreeBilibili(t *testing.T) {
	env.reauth(t)
	a := tpManifestNewAccount(t, "bilibili", "long_video", "B站清单账号")
	env.reauth(t)
	wk := tpManifestWork(t, a, "B站三平台清单测试", []string{"测试标签", "视频制作"}, []string{"头条话题"})
	sha := strings.Repeat("a", 64)
	mediaID := tpManifestInsertPrimaryVideo(t, wk, sha, "demo.mp4")

	m := publishBuild(t, wk.ID.String(), "bilibili")
	pf := m.Payload.Fields.PlatformFields
	if pf["tid"] != "" {
		t.Fatalf("tid 初始应为空字符串，实际 %#v", pf["tid"])
	}
	if pf["copyright"] != "1" {
		t.Fatalf("copyright 默认应为 \"1\"，实际 %#v", pf["copyright"])
	}
	if pf["primary_video_media_asset_id"] != mediaID.String() {
		t.Fatalf("primary_video_media_asset_id = %#v，want %s", pf["primary_video_media_asset_id"], mediaID)
	}
	if pf["primary_video_sha256"] != sha || pf["primary_video_file_name"] != "demo.mp4" {
		t.Fatalf("视频元数据不符: %#v", pf)
	}
	wantTags := []string{"测试标签", "视频制作"}
	if !slices.Equal(m.Payload.Fields.Tags, wantTags) {
		t.Fatalf("B站 Tags 应取 w.Tags %v，实际 %v", wantTags, m.Payload.Fields.Tags)
	}
	if m.ValidationState != "invalid" {
		t.Fatalf("缺 tid 应判 invalid，实际 %s", m.ValidationState)
	}
	if !tpManifestHasBlock(m.Validation, "bilibili_tid", "platform_fields.tid") {
		t.Fatalf("缺少 bilibili_tid block check: %+v", m.Validation.Checks)
	}

	// PATCH 内容字段仍被只读保护拒绝。
	expectStatusErr(t, "PATCH", "/api/v1/works/"+wk.ID.String()+"/publish-manifests/bilibili",
		map[string]any{"title": "不能这样改"}, http.StatusUnprocessableEntity, "publish_manifest_content_readonly")

	merged := map[string]any{}
	for k, v := range pf {
		merged[k] = v
	}
	merged["tid"] = "17"
	merged["tid_label"] = "单机游戏"
	var patched PublishManifest
	env.mustJSON(t, "PATCH", "/api/v1/works/"+wk.ID.String()+"/publish-manifests/bilibili",
		map[string]any{"platform_fields": merged}, &patched)
	if patched.ValidationState != "valid" {
		t.Fatalf("补齐 tid 后应判 valid，实际 %s checks=%+v", patched.ValidationState, patched.Validation.Checks)
	}
	if patched.Payload.Fields.PlatformFields["tid"] != "17" || patched.Payload.Fields.PlatformFields["tid_label"] != "单机游戏" {
		t.Fatalf("PATCH 后 platform_fields 不符: %#v", patched.Payload.Fields.PlatformFields)
	}
}

func TestTPPublishManifestThreeChannels(t *testing.T) {
	env.reauth(t)
	a := tpManifestNewAccount(t, "wechat_channels", "short_video", "视频号清单账号")
	env.reauth(t)
	wk := tpManifestWork(t, a, "视频号清单测试", []string{"测试", "发布"}, nil)
	portraitAsset := env.upload(t, wk.ID.String(), testPNG(900, 1200))
	landscapeAsset := env.upload(t, wk.ID.String(), testPNG(960, 540))
	tpManifestInsertCloudCover(t, wk, "cover_portrait", portraitAsset)
	tpManifestInsertCloudCover(t, wk, "cover_landscape", landscapeAsset)

	m := publishBuild(t, wk.ID.String(), "wechat_channels")
	pf := m.Payload.Fields.PlatformFields
	if m.Payload.Fields.Title != "视频号清单测试" || pf["short_title"] != "视频号清单测试" {
		t.Fatalf("视频号短标题口径不符: title=%q short_title=%#v", m.Payload.Fields.Title, pf["short_title"])
	}
	if !strings.Contains(m.Payload.Fields.BodyText, "#测试 #发布") {
		t.Fatalf("话题未拼入 body_text: %q", m.Payload.Fields.BodyText)
	}
	if m.Payload.Fields.BodyMD != m.Payload.Fields.BodyText {
		t.Fatalf("body_md 应与 body_text 一致: %q vs %q", m.Payload.Fields.BodyMD, m.Payload.Fields.BodyText)
	}
	if m.Payload.Fields.Tags == nil || len(m.Payload.Fields.Tags) != 0 {
		t.Fatalf("Tags 应为非 nil 空切片，实际 %#v", m.Payload.Fields.Tags)
	}
	foundPortrait, foundLandscape := false, false
	for _, asset := range m.Payload.Assets {
		switch asset.Role {
		case "cover_portrait":
			if asset.AssetID == portraitAsset.ID && asset.Width == 900 && asset.Height == 1200 {
				foundPortrait = true
			}
		case "cover_landscape":
			if asset.AssetID == landscapeAsset.ID && asset.Width == 960 && asset.Height == 540 {
				foundLandscape = true
			}
		}
	}
	if !foundPortrait || !foundLandscape {
		t.Fatalf("双封面资产不符: portrait=%v landscape=%v assets=%+v", foundPortrait, foundLandscape, m.Payload.Assets)
	}
	if m.ValidationState != "invalid" {
		t.Fatalf("缺成片视频应判 invalid，实际 %s", m.ValidationState)
	}
	if !tpManifestHasBlock(m.Validation, "primary_video_missing", "platform_fields.primary_video_media_asset_id") {
		t.Fatalf("缺少 primary_video_missing block check: %+v", m.Validation.Checks)
	}

	expectStatusErr(t, "PATCH", "/api/v1/works/"+wk.ID.String()+"/publish-manifests/wechat_channels",
		map[string]any{"title": "不能这样改"}, http.StatusUnprocessableEntity, "publish_manifest_content_readonly")

	mediaID := tpManifestInsertPrimaryVideo(t, wk, strings.Repeat("b", 64), "clip.mp4")
	rebuilt := publishBuild(t, wk.ID.String(), "wechat_channels")
	if rebuilt.ValidationState != "valid" {
		t.Fatalf("齐全合法后应判 valid，实际 %s checks=%+v", rebuilt.ValidationState, rebuilt.Validation.Checks)
	}
	if rebuilt.Payload.Fields.PlatformFields["primary_video_media_asset_id"] != mediaID.String() {
		t.Fatalf("重建后未注入 primary_video_media_asset_id: %#v", rebuilt.Payload.Fields.PlatformFields)
	}
}

func TestTPPublishManifestThreeToutiaoMicroPost(t *testing.T) {
	env.reauth(t)
	a := tpManifestNewAccount(t, "toutiao", "micro_post", "头条微头条账号")
	env.reauth(t)
	wk := tpManifestWork(t, a, "头条微头条清单测试", []string{"标签甲"}, []string{"话题一", "话题二"})
	cover := env.upload(t, wk.ID.String(), testPNG(900, 1200))
	env.mustJSON(t, "PATCH", "/api/v1/works/"+wk.ID.String(), map[string]any{"cover_asset_id": cover.ID}, nil)

	m := publishBuild(t, wk.ID.String(), "toutiao")
	pf := m.Payload.Fields.PlatformFields
	if pf["micro_post"] != true {
		t.Fatalf("微头条应写 micro_post=true，实际 %#v", pf["micro_post"])
	}
	if m.Payload.Fields.Tags == nil || len(m.Payload.Fields.Tags) != 0 {
		t.Fatalf("头条 Tags 应为非 nil 空切片，实际 %#v", m.Payload.Fields.Tags)
	}
	topics, ok := pf["topics_to_add"].([]any)
	if !ok || len(topics) != 2 || topics[0] != "话题一" || topics[1] != "话题二" {
		t.Fatalf("topics_to_add 不符: %#v", pf["topics_to_add"])
	}
}
