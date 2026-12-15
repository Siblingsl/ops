package app

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"testing"
)

// D-048 / D-232：账号历史上被切成图文（直改库模拟遗留数据）后，旧漫画作品必须仍按
// 自身快照执行分镜、逐格文案与打包；新作品按默认形态回退链创建（image_note）；
// 在 xhs 平台显式以 comic 开写仍然合法（平台能力不受默认形态限制）。
func TestD048HistoricalWorkSnapshot(t *testing.T) {
	_ = env.accounts(t)
	var comic Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{"platform": "xhs", "name": "遗留漫画号", "content_format": "comic"}, &comic)
	ap := "/api/v1/accounts/" + comic.ID.String()
	var char CharacterCard
	env.mustJSON(t, "POST", ap+"/characters", map[string]string{"name": "小周", "appearance": "短发圆眼镜", "personality": "谨慎"}, &char)
	var wk Work
	env.mustJSON(t, "POST", ap+"/works", map[string]string{"title": "历史漫画"}, &wk)
	wid := wk.ID.String()
	env.mustJSON(t, "PATCH", "/api/v1/works/"+wid, map[string]string{"viewpoint": "把复杂的事情拆成几格说清楚"}, nil)
	var gen struct {
		Panels []ComicPanel `json:"panels"`
	}
	env.mustJSON(t, "POST", "/api/v1/works/"+wid+"/storyboard/generate", map[string]any{"panel_count": 2, "character_ids": []string{char.ID.String()}}, &gen)
	env.mustJSON(t, "PUT", "/api/v1/works/"+wid+"/storyboard", map[string]any{"panels": gen.Panels, "confirm": true}, &wk)
	for _, panel := range wk.Panels {
		env.mustJSON(t, "POST", "/api/v1/panels/"+panel.ID.String()+"/generate-image", nil, nil)
	}
	env.upload(t, wid, testPNG(300, 300))
	var panelAssets int
	if e := env.srv.db.QueryRow(context.Background(), `SELECT count(*) FROM comic_panel WHERE work_id=$1 AND asset_id IS NOT NULL`, wk.ID).Scan(&panelAssets); e != nil || panelAssets != 2 {
		t.Fatalf("panel image: %d %v", panelAssets, e)
	}

	// 模拟升级前的“确认切换类型”遗留状态。
	if _, e := env.srv.db.Exec(context.Background(), `UPDATE platform_account SET content_format='image_note' WHERE id=$1`, comic.ID); e != nil {
		t.Fatal(e)
	}

	// 历史漫画作品的漫画接口按作品快照继续可用。
	env.mustJSON(t, "POST", "/api/v1/works/"+wid+"/storyboard/generate", map[string]any{"panel_count": 2, "character_ids": []string{char.ID.String()}}, &gen)
	env.mustJSON(t, "POST", "/api/v1/panels/"+wk.Panels[0].ID.String()+"/text", nil, nil)

	// 打包只取分格图，不混入普通图片资产。
	env.confirmChecks(t, wid)
	if _, e := env.srv.db.Exec(context.Background(), `UPDATE work SET status='packed' WHERE id=$1`, wk.ID); e != nil {
		t.Fatal(e)
	}
	resp := env.request("GET", "/api/v1/works/"+wid+"/xhs/pack.zip", nil, "")
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 {
		t.Fatalf("pack.zip: %d %s", resp.StatusCode, b)
	}
	zr, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		t.Fatal(err)
	}
	if len(zr.File) != 2 {
		t.Fatalf("pack should contain only the two panel images, got %d files", len(zr.File))
	}

	// 历史漫画作品保留创建时快照（content_format 与 format_family）。
	var wkFamily string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT format_family FROM work WHERE id=$1`, wk.ID).Scan(&wkFamily); e != nil || wkFamily != "comic" {
		t.Fatalf("historical work format_family = %q err=%v, want comic", wkFamily, e)
	}

	// D-232：切换后的账号默认形态为 image_note，未指定形态的新作品走默认回退链。
	var wk2 Work
	env.mustJSON(t, "POST", ap+"/works", map[string]string{"title": "切换后新作"}, &wk2)
	if wk2.ContentFormat != "image_note" {
		t.Fatalf("new work format: %s", wk2.ContentFormat)
	}
	var wk2Family string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT format_family FROM work WHERE id=$1`, wk2.ID).Scan(&wk2Family); e != nil || wk2Family != "note" {
		t.Fatalf("new default work format_family = %q err=%v, want note", wk2Family, e)
	}

	// D-232：xhs 平台支持 comic，默认形态为 image_note 时仍可显式开写漫画。
	var wk3 Work
	env.mustJSON(t, "POST", ap+"/works", map[string]string{"title": "显式漫画新作", "content_format": "comic"}, &wk3)
	if wk3.ContentFormat != "comic" {
		t.Fatalf("explicit comic work format: %s", wk3.ContentFormat)
	}
	var wk3Family string
	if e := env.srv.db.QueryRow(context.Background(), `SELECT format_family FROM work WHERE id=$1`, wk3.ID).Scan(&wk3Family); e != nil || wk3Family != "comic" {
		t.Fatalf("explicit comic work format_family = %q err=%v, want comic", wk3Family, e)
	}
}
