package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestCXReviewWindowBoundsAndTieBreak(t *testing.T) {
	published := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	start, end, target, ok := cxReviewWindowRange(published, "T1")
	if !ok || !start.Equal(published.Add(18*time.Hour)) || !end.Equal(published.Add(30*time.Hour)) || !target.Equal(published.Add(24*time.Hour)) {
		t.Fatalf("unexpected T1 range: start=%v end=%v target=%v ok=%v", start, end, target, ok)
	}
	tooEarly := cxReviewMetric(published.Add(17*time.Hour), "wechat_api", "users", "times", 1)
	tooLate := cxReviewMetric(published.Add(31*time.Hour), "wechat_api", "users", "times", 2)
	earlyTie := cxReviewMetric(published.Add(20*time.Hour), "manual", "users", "times", 3)
	lateTie := cxReviewMetric(published.Add(28*time.Hour), "wechat_api", "users", "times", 4)
	picked, count, reasons := selectCXReviewWindowMetric([]Metric{tooEarly, tooLate, lateTie, earlyTie}, &published, "T1")
	if picked == nil || picked.ID != earlyTie.ID || count != 2 || len(reasons) != 0 {
		t.Fatalf("20h/28h tie must choose the earlier sample and exclude out-of-range rows: picked=%+v count=%d reasons=%v", picked, count, reasons)
	}
}

func TestCXReviewWindowRequiresFormalMetricsAndKnownUnits(t *testing.T) {
	published := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	metric := cxReviewMetric(published.Add(24*time.Hour), "manual", "unknown", "unknown", 1)
	metric.QualityState = "held"
	picked, _, reasons := selectCXReviewWindowMetric([]Metric{metric}, &published, "T1")
	if picked != nil || len(reasons) == 0 || reasons[0] != "missing_metric" {
		t.Fatalf("held snapshots must not become formal window metrics: picked=%+v reasons=%v", picked, reasons)
	}
	metric.QualityState = "approved"
	picked, _, reasons = selectCXReviewWindowMetric([]Metric{metric}, &published, "T1")
	if picked == nil || len(reasons) == 0 || reasons[0] != "read_unit_unknown" {
		t.Fatalf("approved unknown-unit sample remains visible but cannot be a denominator: picked=%+v reasons=%v", picked, reasons)
	}
	picked, _, reasons = selectCXReviewWindowMetric([]Metric{metric}, nil, "T1")
	if picked != nil || len(reasons) == 0 || reasons[0] != "missing_published_at" {
		t.Fatalf("missing publication time must be explicit: picked=%+v reasons=%v", picked, reasons)
	}
}

func TestCXReviewRatiosKeepZeroAndRejectMissingOrIncompatibleValues(t *testing.T) {
	metric := cxReviewMetric(time.Now(), "manual", "users", "times", 1)
	reads, likes, favorites, comments, shares, follows := 100, 0, 0, 0, 0, 0
	metric.Reads, metric.Likes, metric.Favorites, metric.Comments, metric.Shares, metric.FollowsGained = &reads, &likes, &favorites, &comments, &shares, &follows
	ratios := cxReviewRatios(&metric)
	for key, ratio := range map[string]cxReviewRatio{"favorite_rate": ratios.FavoriteRate, "interaction_rate": ratios.InteractionRate, "follow_rate": ratios.FollowRate} {
		if ratio.Value == nil || *ratio.Value != 0 || len(ratio.MissingReasons) != 0 {
			t.Errorf("%s must preserve a real zero: %+v", key, ratio)
		}
	}
	metric.Reads = nil
	ratios = cxReviewRatios(&metric)
	if ratios.FavoriteRate.Value != nil || !cxReviewHasReason(ratios.FavoriteRate.MissingReasons, "reads_missing") {
		t.Errorf("missing reads must produce null with a reason: %+v", ratios.FavoriteRate)
	}
	metric.Reads = &reads
	metric.Shares = &shares
	metric.ShareUnit = "users"
	ratios = cxReviewRatios(&metric)
	if ratios.InteractionRate.Value != nil || !cxReviewHasReason(ratios.InteractionRate.MissingReasons, "share_unit_incompatible") {
		t.Errorf("incompatible share unit must invalidate interaction rate: %+v", ratios.InteractionRate)
	}
}

func cxReviewHasReason(values []string, expected string) bool {
	for _, value := range values {
		if value == expected {
			return true
		}
	}
	return false
}

func TestCXReviewMedianUsesEvenMiddlePair(t *testing.T) {
	median := cxReviewMedian([]float64{0.1, 0.4, 0.2, 0.3})
	if median == nil || *median != 0.25 {
		t.Fatalf("even median must average the middle pair: %v", median)
	}
	if cxReviewMedian(nil) != nil {
		t.Fatal("empty sample must have no median")
	}
}

func cxReviewMetric(at time.Time, source, readUnit, shareUnit string, id int) Metric {
	reads, likes, favorites, comments, shares, follows := 10, 2, 3, 4, 5, 1
	return Metric{ID: uuid.NewSHA1(uuid.NameSpaceOID, []byte{byte(id)}), CapturedAt: at, Source: source,
		QualityState: "approved", ReadUnit: readUnit, ShareUnit: shareUnit,
		Reads: &reads, Likes: &likes, Favorites: &favorites, Comments: &comments, Shares: &shares, FollowsGained: &follows}
}

// D-232：复盘/看板/归因/数据偏好去账号类型锁——空=全部形态，非空须平台合法否则 422；
// 同一账号混合形态按 (platform, format) 分桶并带 format_family，非头条账号按非默认形态查询不再 422。
func TestReviewInsightsFormatDecouplingD232(t *testing.T) {
	ctx := context.Background()
	var acc Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
		"platform": "xhs", "name": "形态解耦验收号", "content_format": "image_note",
	}, &acc)
	pub := env.srv.now().AddDate(0, 0, -8)
	mk := func(title, format string, reads int) uuid.UUID {
		t.Helper()
		var wk Work
		env.mustJSON(t, "POST", "/api/v1/accounts/"+acc.ID.String()+"/works", map[string]string{"title": title, "content_format": format}, &wk)
		if _, err := env.srv.db.Exec(ctx, `UPDATE work SET status='published', published_at=$2 WHERE id=$1`, wk.ID, pub); err != nil {
			t.Fatal(err)
		}
		drMetric(t, wk.ID, "manual", 7, reads)
		return wk.ID
	}
	// 同一账号混合形态：图文笔记偏好「含数字」标题，漫画偏好「不含数字」标题，验证分桶互不串扰。
	for i := 0; i < 5; i++ {
		mk(fmt.Sprintf("图文笔记%d个方法", i+3), "image_note", 2000)
		mk("图文笔记小技巧", "image_note", 800)
	}
	var comicSample uuid.UUID
	for i := 0; i < 5; i++ {
		if w := mk(fmt.Sprintf("漫画分镜%d格", i+3), "comic", 800); comicSample == uuid.Nil {
			comicSample = w
		}
		mk("漫画分镜小故事", "comic", 2000)
	}
	base := "/api/v1/accounts/" + acc.ID.String()

	// 看板：非默认形态 comic 可查询且只返回该形态；空=全部形态；非法形态 422。
	var board []BoardRow
	env.mustJSON(t, "GET", base+"/board?content_format=comic", nil, &board)
	if len(board) != 10 {
		t.Fatalf("comic 看板应返回 10 篇：%d", len(board))
	}
	for _, row := range board {
		if row.ContentFormat != "comic" || row.FormatFamily != "comic" {
			t.Fatalf("看板形态与形态族错误：%+v", row)
		}
	}
	var allBoard []BoardRow
	env.mustJSON(t, "GET", base+"/board", nil, &allBoard)
	if len(allBoard) != 20 {
		t.Fatalf("省略形态应返回全部 20 篇：%d", len(allBoard))
	}
	env.expectErr(t, "GET", base+"/board?content_format=long_article", nil, "validation_failed")

	// 复盘（原版与 v2）：按非默认形态 comic 生成成功，响应带 platform/content_format/format_family；非法形态 422。
	var review ReviewReport
	env.mustJSON(t, "POST", base+"/reviews", map[string]any{
		"work_ids": []uuid.UUID{comicSample}, "content_format": "comic",
	}, &review)
	if review.Platform != "xhs" || review.FormatFamily != "comic" || review.ContentFormat != "comic" ||
		review.Content.Platform != "xhs" || review.Content.ContentFormat != "comic" || review.Content.FormatFamily != "comic" {
		t.Fatalf("复盘响应缺少平台/形态/形态族：%+v", review)
	}
	var reviewV2 ReviewReport
	env.mustJSON(t, "POST", base+"/reviews", map[string]any{
		"work_ids": []uuid.UUID{comicSample}, "content_format": "comic", "analysis_version": 2,
	}, &reviewV2)
	if reviewV2.Content.AnalysisV2 == nil || reviewV2.Content.ContentFormat != "comic" || reviewV2.Content.FormatFamily != "comic" || reviewV2.Content.Platform != "xhs" {
		t.Fatalf("v2 复盘应按非默认形态生成：%+v", reviewV2.Content)
	}
	env.expectErr(t, "POST", base+"/reviews", map[string]any{
		"work_ids": []uuid.UUID{comicSample}, "content_format": "long_article",
	}, "validation_failed")
	env.expectErr(t, "POST", base+"/reviews", map[string]any{
		"work_ids": []uuid.UUID{comicSample}, "content_format": "long_article", "analysis_version": 2,
	}, "validation_failed")

	// 归因：按 comic 过滤 10 篇样本，并按平台全部形态分桶持久化数据偏好。
	var attr struct {
		Enough        bool   `json:"enough"`
		Platform      string `json:"platform"`
		ContentFormat string `json:"content_format"`
		FormatFamily  string `json:"format_family"`
		Samples       int    `json:"samples"`
	}
	env.mustJSON(t, "POST", base+"/reviews/attribution", map[string]string{"content_format": "comic"}, &attr)
	if !attr.Enough || attr.Samples != 10 || attr.Platform != "xhs" || attr.ContentFormat != "comic" || attr.FormatFamily != "comic" {
		t.Fatalf("非头条按非默认形态归因失败：%+v", attr)
	}
	env.expectErr(t, "POST", base+"/reviews/attribution", map[string]string{"content_format": "long_article"}, "validation_failed")

	// 数据偏好：同一账号按 (platform, format) 分桶生成，查询指定形态不回落到账号默认形态。
	var allPrefs []DataPreferenceView
	env.mustJSON(t, "GET", base+"/data-preferences", nil, &allPrefs)
	gotNote, gotComic := false, false
	for _, p := range allPrefs {
		if p.Platform != "xhs" {
			t.Fatalf("偏好缺少平台：%+v", p)
		}
		if p.Feature == "image_note:title_digit" && p.ContentFormat == "image_note" && p.FormatFamily == "note" && strings.Contains(p.Conclusion, "含数字") {
			gotNote = true
		}
		if p.Feature == "comic:title_digit" && p.ContentFormat == "comic" && p.FormatFamily == "comic" && strings.Contains(p.Conclusion, "不含数字") {
			gotComic = true
		}
	}
	if !gotNote || !gotComic {
		t.Fatalf("混合形态应按形态分桶生成偏好：note=%v comic=%v prefs=%+v", gotNote, gotComic, allPrefs)
	}
	var comicPrefs []DataPreferenceView
	env.mustJSON(t, "GET", base+"/data-preferences?content_format=comic", nil, &comicPrefs)
	if len(comicPrefs) != 1 || comicPrefs[0].ContentFormat != "comic" || comicPrefs[0].FormatFamily != "comic" || !strings.Contains(comicPrefs[0].Conclusion, "不含数字") {
		t.Fatalf("按 comic 过滤数据偏好错误：%+v", comicPrefs)
	}
	var emptyPrefs []DataPreferenceView
	env.mustJSON(t, "GET", base+"/data-preferences?content_format=list_note", nil, &emptyPrefs)
	if len(emptyPrefs) != 0 {
		t.Fatalf("合法但无样本的形态应返回空偏好：%+v", emptyPrefs)
	}
	env.expectErr(t, "GET", base+"/data-preferences?content_format=long_article", nil, "validation_failed")

	// 高表现作品：空=全部形态、非空只取该形态；非法形态 422。
	var tops []struct {
		WorkID        uuid.UUID `json:"work_id"`
		ContentFormat string    `json:"content_format"`
	}
	env.mustJSON(t, "GET", base+"/top-works?content_format=comic", nil, &tops)
	if len(tops) == 0 {
		t.Fatal("comic 高表现作品不应为空")
	}
	for _, item := range tops {
		if item.ContentFormat != "comic" {
			t.Fatalf("高表现作品混入其他形态：%+v", item)
		}
	}
	env.expectErr(t, "GET", base+"/top-works?content_format=long_article", nil, "validation_failed")
}

// D-232：截图识别与 CSV 导入对所有平台统一按 (platform, format) 匹配作品：
// 行内带形态时与作品实际形态比对，空值不拒绝；同名跨形态不误绑。
func TestMetricImportAndScreenshotFormatMatchingD232(t *testing.T) {
	ctx := context.Background()
	var acc Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
		"platform": "xhs", "name": "形态匹配导入验收号", "content_format": "image_note",
	}, &acc)
	now := env.srv.now()
	mk := func(title, format string, pub time.Time) uuid.UUID {
		t.Helper()
		var wk Work
		env.mustJSON(t, "POST", "/api/v1/accounts/"+acc.ID.String()+"/works", map[string]string{"title": title, "content_format": format}, &wk)
		if _, err := env.srv.db.Exec(ctx, `UPDATE work SET status='published', published_at=$2 WHERE id=$1`, wk.ID, pub); err != nil {
			t.Fatal(err)
		}
		return wk.ID
	}
	noteID := mk("同名混合形态作品", "image_note", now.AddDate(0, 0, -3))
	comicID := mk("同名混合形态作品", "comic", now.AddDate(0, 0, -2))
	shotID := mk("截图匹配漫画作品", "comic", now.AddDate(0, 0, -1))
	path := "/api/v1/accounts/" + acc.ID.String() + "/metrics/import"
	preview := func(text string) []metricPreviewRow {
		t.Helper()
		var out struct {
			Platform string             `json:"platform"`
			Preview  []metricPreviewRow `json:"preview"`
		}
		env.mustJSON(t, "POST", path, map[string]string{"text": text}, &out)
		if out.Platform != "xhs" {
			t.Fatalf("导入预览缺少平台：%+v", out)
		}
		return out.Preview
	}
	for _, tc := range []struct {
		text   string
		want   uuid.UUID
		format string
		family string
	}{
		{"标题\t形态\t阅读\n同名混合形态作品\tcomic\t100", comicID, "comic", "comic"},
		{"标题\t形态\t阅读\n同名混合形态作品\timage_note\t120", noteID, "image_note", "note"},
	} {
		rows := preview(tc.text)
		if len(rows) != 1 || rows[0].WorkID == nil || *rows[0].WorkID != tc.want || !rows[0].Matched ||
			rows[0].ContentFormat != tc.format || rows[0].FormatFamily != tc.family || rows[0].Platform != "xhs" {
			t.Fatalf("CSV 按形态匹配作品错误：%+v", rows)
		}
	}
	if rows := preview("标题\t阅读\n同名混合形态作品\t100"); len(rows) != 1 || rows[0].WorkID != nil || rows[0].Matched {
		t.Fatalf("未指定形态时同名跨形态不得误绑：%+v", rows)
	}
	env.expectErr(t, "POST", path, map[string]any{"rows": []map[string]any{{"work_id": noteID, "content_format": "comic", "reads": 10}}}, "validation_failed")
	var imported struct {
		Imported int `json:"imported"`
	}
	env.mustJSON(t, "POST", path, map[string]any{"rows": []map[string]any{{"work_id": comicID, "content_format": "comic", "reads": 50}}}, &imported)
	if imported.Imported != 1 || metricCount(t, comicID) != 1 {
		t.Fatalf("按形态确认导入失败：imported=%d metrics=%d", imported.Imported, metricCount(t, comicID))
	}

	// 截图识别：非头条账号的漫画作品按形态匹配绑定，确认时再校验形态一致，空值不拒绝。
	seedMetricScreenshotRoute(t)
	st, body := uploadShots(t, acc.ID.String(), 1, "")
	if st != 200 {
		t.Fatalf("recognize: %d %s", st, body)
	}
	var uploaded shotResp
	if err := json.Unmarshal(body, &uploaded); err != nil || len(uploaded.Rows) != 1 {
		t.Fatalf("decode recognized row: %v %s", err, body)
	}
	row := uploaded.Rows[0]
	if row.WorkID == nil || *row.WorkID != shotID || row.ContentFormat != "comic" || row.FormatFamily != "comic" || row.Platform != "xhs" {
		t.Fatalf("非头条截图应按形态匹配漫画作品：%+v", row)
	}
	var stored []metricShotRow
	var raw []byte
	if err := env.srv.db.QueryRow(ctx, `SELECT rows FROM metric_upload WHERE id=$1`, uploaded.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &stored); err != nil {
		t.Fatal(err)
	}
	confirmPath := "/api/v1/metrics/screenshots/" + uploaded.ID + "/rows/0/confirm"
	stored[0].ContentFormat = "image_note"
	rowsJSON, _ := json.Marshal(stored)
	if _, err := env.srv.db.Exec(ctx, `UPDATE metric_upload SET rows=$2 WHERE id=$1`, uploaded.ID, rowsJSON); err != nil {
		t.Fatal(err)
	}
	env.expectErr(t, "POST", confirmPath, map[string]any{"work_id": shotID, "reads": 70}, "validation_failed")
	stored[0].ContentFormat = ""
	rowsJSON, _ = json.Marshal(stored)
	if _, err := env.srv.db.Exec(ctx, `UPDATE metric_upload SET rows=$2 WHERE id=$1`, uploaded.ID, rowsJSON); err != nil {
		t.Fatal(err)
	}
	var saved metricResp
	env.mustJSON(t, "POST", confirmPath, map[string]any{"work_id": shotID, "reads": 70}, &saved)
	if saved.WorkID != shotID || saved.Source != "screenshot" || saved.Reads == nil || *saved.Reads != 70 {
		t.Fatalf("形态为空时截图确认应通过：%+v", saved)
	}
}
