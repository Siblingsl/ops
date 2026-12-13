package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

type shotResp struct {
	ID   string          `json:"id"`
	Rows []metricShotRow `json:"rows"`
}

func uploadShots(t *testing.T, accountID string, n int, workID string) (int, []byte) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for range n {
		fw, _ := mw.CreateFormFile("files", "shot.png")
		_, _ = fw.Write(testPNG(40, 80))
	}
	if workID != "" {
		_ = mw.WriteField("work_id", workID)
	}
	_ = mw.Close()
	resp := env.request("POST", "/api/v1/accounts/"+accountID+"/metrics/screenshots", &buf, mw.FormDataContentType())
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func uploadShotBytes(t *testing.T, accountID string, files ...[]byte) (int, []byte) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, raw := range files {
		fw, _ := mw.CreateFormFile("files", "shot.png")
		_, _ = fw.Write(raw)
	}
	_ = mw.Close()
	resp := env.request("POST", "/api/v1/accounts/"+accountID+"/metrics/screenshots", &buf, mw.FormDataContentType())
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

// seedMetricScreenshotRoute 确保本工作区有 metric_screenshot 视觉路由（A22 乱序隔离）：
// 共享 mock LLM 对任意模型名返回截图识别响应；此前该路由依赖 OPT39/UX01 等用例
// 在乱序中恰好先跑留下的残留——确定性播种 + 用例结束清理。
func seedMetricScreenshotRoute(t *testing.T) {
	t.Helper()
	var providerID uuid.UUID
	err := env.srv.db.QueryRow(context.Background(),
		`SELECT p.id FROM model_provider p WHERE p.workspace_id=$1 AND p.name='本地模拟模型' LIMIT 1`,
		env.me(t).Workspace.ID).Scan(&providerID)
	if err != nil {
		t.Fatalf("共享 mock 供应商缺失（SeedDevModel 应已播种）：%v", err)
	}
	if _, err := env.srv.db.Exec(context.Background(),
		`INSERT INTO model_route (workspace_id, task_type, provider_id, model) VALUES ($1,'metric_screenshot',$2,'mock-vision')
		 ON CONFLICT (workspace_id, task_type) DO UPDATE SET provider_id=EXCLUDED.provider_id, model=EXCLUDED.model`,
		env.me(t).Workspace.ID, providerID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(),
			`DELETE FROM model_route WHERE workspace_id=$1 AND task_type='metric_screenshot'`, env.me(t).Workspace.ID)
	})
}

func TestDR05NumberFaithfulness(t *testing.T) {
	seen := rawNumbers("阅读 1.2w 点赞 1,234 收藏 3万 分享 10万+")
	for _, c := range []struct {
		in   string
		want int
		ok   bool
	}{{`"1.2w"`, 12000, true}, {`12000`, 12000, true}, {`"1234"`, 1234, true}, {`"3万"`, 30000, true}, {`"10万+"`, 100000, true}, {`"999"`, 999, false}} {
		v, _, valid := shotValue(json.RawMessage(c.in))
		if !valid || v != c.want || seen[v] != c.ok {
			t.Fatalf("%s: got %d valid=%v seen=%v", c.in, v, valid, seen[v])
		}
	}

	// RC-19 real raw_text: spaces between time and columns are delimiters, not part of a number.
	for _, c := range []struct {
		raw   string
		wants []int
	}{
		{"工位上的松弛感 2026-11-24 12:33 89 0 3 2 0", []int{89, 0, 3, 2}},
		{"哪个更真实？ 2026-08-12 20:53 230 2 6 1 0", []int{230, 2, 6, 1, 0}},
	} {
		got := rawNumbers(c.raw)
		for _, want := range c.wants {
			if !got[want] {
				t.Fatalf("raw_text %q missing literal number %d: %v", c.raw, want, got)
			}
		}
		for _, absent := range []int{999, 88, 890320} {
			if got[absent] {
				t.Fatalf("raw_text %q must not invent number %d: %v", c.raw, absent, got)
			}
		}
	}

	// Thousands separators, non-thousands comma columns and spaced units.
	got := rawNumbers("1,234 1,234,567 1.2 w 3 万 10万+ 1.2\u00a0万 89,0,3,2,0")
	for _, want := range []int{1234, 1234567, 12000, 30000, 100000, 89, 0, 3, 2} {
		if !got[want] {
			t.Fatalf("separator/unit case missing %d: %v", want, got)
		}
	}
	if got[890320] {
		t.Fatalf("non-thousands comma columns must not glue into 890320: %v", got)
	}

	// int64 impressions can exceed int32 and must remain exact.
	got64 := rawNumbers64("展现 9007199254740993 阅读 89")
	if !got64[9007199254740993] || !got64[89] {
		t.Fatalf("int64 literal numbers missing: %v", got64)
	}
}

// P09 §11.1/§11.3：公众号数据接口本身返回 add_to_fav_user，截图也可出现“收藏”，
// 因此公众号识别提示必须是 7 字段，且解析/确认链路必须保留 favorites；不能只改前端列。
func TestDR05WechatScreenshotPromptAndFavorites(t *testing.T) {
	prompt := metricShotPrompt("wechat_mp", nil)
	for _, want := range []string{"reads=阅读", "likes=点赞", "wows=在看", "favorites=收藏", "comments=留言", "shares=分享", "follows_gained=新增关注"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("wechat prompt missing %q: %s", want, prompt)
		}
	}
	if strings.Contains(prompt, "impressions=") {
		t.Fatalf("wechat prompt must not ask for impressions: %s", prompt)
	}
	keys := metricShotKeysFor("wechat_mp")
	if !slices.Contains(keys, "favorites") || slices.Contains(keys, "impressions") {
		t.Fatalf("wechat screenshot keys must contain favorites and exclude impressions: %v", keys)
	}
	fav := 8
	if err := (&metricInput{Favorites: &fav}).validate("wechat_mp"); err != nil {
		t.Fatalf("wechat metric favorites must validate: %v", err)
	}

	seedMetricScreenshotRoute(t)
	a := drAccount(t, "wechat_mp", "公众号收藏解析号")
	publishedAt := env.srv.now().AddDate(0, 0, -2)
	w := drWork(t, a, "公众号收藏解析作品", "published", &publishedAt)
	st, body := uploadShots(t, a.ID.String(), 1, "")
	if st != 200 {
		t.Fatalf("recognize: %d %s", st, body)
	}
	var res shotResp
	if err := json.Unmarshal(body, &res); err != nil || len(res.Rows) != 1 {
		t.Fatalf("decode: %v %s", err, body)
	}
	row := res.Rows[0]
	if row.WorkID == nil || *row.WorkID != w.ID || row.Favorites == nil || *row.Favorites != fav {
		t.Fatalf("wechat screenshot must parse favorites: %+v", row)
	}
	if !strings.Contains(row.RawText, "收藏 8") {
		t.Fatalf("raw_text must keep the source 收藏 value: %q", row.RawText)
	}
	var got metricResp
	env.mustJSON(t, "POST", "/api/v1/metrics/screenshots/"+res.ID+"/rows/0/confirm",
		map[string]any{"work_id": w.ID, "favorites": fav}, &got)
	if got.Source != "screenshot" || got.Favorites == nil || *got.Favorites != fav {
		t.Fatalf("confirmed wechat favorites: %+v", got.Metric)
	}
}

// P09 §0.6 #7/§7.3/§14.2：单张截图 5MB 是前后端同时生效的上限，不能只写提示；
// 恰好 5MB 应通过，超过 5MB 按第几张明确拒绝。
func TestDR05MetricScreenshotFiveMBLimit(t *testing.T) {
	seedMetricScreenshotRoute(t)
	a := drAccount(t, "wechat_mp", "截图5MB边界号")

	base := testPNG(40, 80)
	exact := make([]byte, maxMetricShotBytes)
	copy(exact, base)
	st, body := uploadShotBytes(t, a.ID.String(), exact)
	if st != 200 {
		t.Fatalf("exactly 5MB screenshot must pass: %d %s", st, body)
	}

	over := make([]byte, maxMetricShotBytes+1)
	copy(over, base)
	st, body = uploadShotBytes(t, a.ID.String(), base, over)
	if st != 422 || !strings.Contains(string(body), "第 2 张截图超过 5MB") {
		t.Fatalf("oversized second screenshot must be rejected with position: %d %s", st, body)
	}
}

func TestToutiaoScreenshotIntervalRequiresCumulativeConfirmationAndMatchingFormat(t *testing.T) {
	ctx := context.Background()
	seedMetricScreenshotRoute(t)
	account := drAccount(t, "toutiao", "头条区间截图确认号")
	publishedAt := env.srv.now().AddDate(0, 0, -3)
	article := drWork(t, account, "累计数据文章", "published", &publishedAt)
	var micro Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{
		"title": "微头条数据作品", "content_format": "micro_post",
	}, &micro)
	if _, err := env.srv.db.Exec(ctx, `UPDATE work SET status='published',published_at=$2 WHERE id=$1`, micro.ID, publishedAt); err != nil {
		t.Fatal(err)
	}

	if !hasMetricIntervalHint("近 7 天") || !hasMetricIntervalHint("昨日阅读 80") || !hasMetricIntervalHint("本周") {
		t.Fatal("common interval labels must be detected")
	}
	if hasMetricIntervalHint("截至今日") || hasMetricIntervalHint("发布后 7 天") {
		t.Fatal("cumulative capture dates must not be treated as interval metrics")
	}

	status, body := uploadShots(t, account.ID.String(), 1, "")
	if status != 200 {
		t.Fatalf("recognize: %d %s", status, body)
	}
	var uploaded shotResp
	if err := json.Unmarshal(body, &uploaded); err != nil || len(uploaded.Rows) != 1 {
		t.Fatalf("decode recognized row: %v %s", err, body)
	}
	row := uploaded.Rows[0]
	var matchedFormat string
	if row.WorkID == nil || env.srv.db.QueryRow(ctx, `SELECT content_format FROM work WHERE id=$1`, *row.WorkID).Scan(&matchedFormat) != nil || row.ContentFormat != matchedFormat {
		t.Fatalf("model candidate must retain the matching Toutiao shape: %+v", row)
	}
	var storedRows []metricShotRow
	var raw []byte
	if err := env.srv.db.QueryRow(ctx, `SELECT rows FROM metric_upload WHERE id=$1`, uploaded.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &storedRows); err != nil {
		t.Fatal(err)
	}
	articleFormat := article.ContentFormat
	storedRows[0].ContentFormat = articleFormat
	storedRows[0].WorkID = &article.ID
	storedRows[0].IntervalHint = true
	rowsJSON, _ := json.Marshal(storedRows)
	if _, err := env.srv.db.Exec(ctx, `UPDATE metric_upload SET rows=$2 WHERE id=$1`, uploaded.ID, rowsJSON); err != nil {
		t.Fatal(err)
	}

	path := "/api/v1/metrics/screenshots/" + uploaded.ID + "/rows/0/confirm"
	env.expectErr(t, "POST", path, map[string]any{"work_id": micro.ID, "reads": 80, "cumulative_confirmed": true}, "validation_failed")
	env.expectErr(t, "POST", path, map[string]any{"work_id": article.ID, "reads": 80}, "validation_failed")
	if metricCount(t, article.ID)+metricCount(t, micro.ID) != 0 {
		t.Fatal("interval values must not be saved before explicit cumulative confirmation")
	}
	var saved metricResp
	env.mustJSON(t, "POST", path, map[string]any{"work_id": article.ID, "reads": 80, "cumulative_confirmed": true}, &saved)
	if saved.WorkID != article.ID || saved.Source != "screenshot" || saved.Reads == nil || *saved.Reads != 80 {
		t.Fatalf("confirmed cumulative metric: %+v", saved.Metric)
	}
}

// DEV-DR05（14 文档 4.4）：截图识别只返回待确认的行、不入库；原始文字里找不到的数字被丢弃；
// 单位换算由代码完成；逐行确认写入 source=screenshot；截图不带账号档案与记忆；7 天后连文件一起删除。
func TestDR05MetricScreenshot(t *testing.T) {
	ctx := context.Background()
	seedMetricScreenshotRoute(t)
	a := drAccount(t, "wechat_mp", "截图识别验收号")
	now := env.srv.now()
	p1, p2 := now.AddDate(0, 0, -2), now.AddDate(0, 0, -5)
	w1 := drWork(t, a, "截图识别作品甲", "published", &p1)
	w2 := drWork(t, a, "截图识别作品乙", "published", &p2)
	acc := a.ID.String()

	st, b := uploadShots(t, acc, 2, "")
	if st != 200 {
		t.Fatalf("recognize: %d %s", st, b)
	}
	var res shotResp
	_ = json.Unmarshal(b, &res)
	if len(res.Rows) != 2 {
		t.Fatalf("want 2 rows, got %s", b)
	}
	r0, r1 := res.Rows[0], res.Rows[1]
	if r0.WorkID == nil || *r0.WorkID != w1.ID || r0.MatchType != "exact" || r1.WorkID == nil || *r1.WorkID != w2.ID {
		t.Fatalf("rows not matched to works: %s", b)
	}
	if r0.Reads == nil || *r0.Reads != 12000 || r0.Likes == nil || *r0.Likes != 36 || r0.Favorites == nil || *r0.Favorites != 8 {
		t.Fatalf("unit conversion or values wrong: %s", b)
	}
	if r0.Comments != nil || !slices.Contains(r0.Dropped, "评论/留言") {
		t.Fatalf("number missing from raw_text must be dropped: %s", b)
	}
	if r1.Reads == nil || *r1.Reads != 3456 {
		t.Fatalf("thousands separator: %s", b)
	}
	if metricCount(t, w1.ID)+metricCount(t, w2.ID) != 0 {
		t.Fatal("recognition must not write metrics before confirmation")
	}
	var files []struct {
		Path string `json:"path"`
	}
	var raw []byte
	var profile *string
	if err := env.srv.db.QueryRow(ctx, `SELECT u.files, c.context_refs->>'profile' FROM metric_upload u JOIN ai_call c ON c.id=u.ai_call_id
		WHERE u.id=$1 AND c.task_type='metric_screenshot' AND c.account_id=$2`, res.ID, a.ID).Scan(&raw, &profile); err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(raw, &files)
	if len(files) != 2 || profile != nil {
		t.Fatalf("files %v profile %v", files, profile)
	}
	for _, f := range files {
		if _, err := os.Stat(filepath.Join(env.srv.cfg.DataDir, filepath.FromSlash(f.Path))); err != nil {
			t.Fatalf("screenshot not stored: %v", err)
		}
	}

	path := "/api/v1/metrics/screenshots/" + res.ID + "/rows/0/confirm"
	if st, _ := env.do("POST", path, []map[string]any{{"work_id": w1.ID, "reads": 1}}); st != 422 {
		t.Fatalf("array body must be rejected, got %d", st)
	}
	var got metricResp
	env.mustJSON(t, "POST", path, map[string]any{"work_id": w1.ID, "reads": 12000, "likes": 40, "favorites": 8}, &got)
	if got.Source != "screenshot" || got.Likes == nil || *got.Likes != 40 || got.Comments != nil || got.DayOffset == nil || *got.DayOffset != 2 {
		t.Fatalf("confirmed metric: %+v", got.Metric)
	}
	assertMetricAudit(t, got.ID.String(), "metric_create", "screenshot", nil, map[string]any{"reads": float64(12000)})
	env.expectErr(t, "POST", path, map[string]any{"work_id": w1.ID, "reads": 1}, "state_invalid")
	if metricCount(t, w2.ID) != 0 {
		t.Fatal("unconfirmed row must stay out of metrics")
	}
	other := drAccount(t, "xhs", "截图识别其他号")
	longAgo := now.AddDate(0, 0, -60)
	foreign := drWork(t, other, "别的账号的作品", "published", &longAgo)
	env.expectErr(t, "POST", "/api/v1/metrics/screenshots/"+res.ID+"/rows/1/confirm", map[string]any{"work_id": foreign.ID, "reads": 1}, "validation_failed")
	env.expectErr(t, "POST", "/api/v1/metrics/screenshots/"+res.ID+"/rows/1/confirm", map[string]any{"work_id": w2.ID}, "validation_failed")

	st, b = uploadShots(t, other.ID.String(), 1, foreign.ID.String())
	if st != 200 {
		t.Fatalf("drawer recognize: %d %s", st, b)
	}
	var hinted shotResp
	_ = json.Unmarshal(b, &hinted)
	if len(hinted.Rows) != 1 || hinted.Rows[0].MatchType != "hint" || hinted.Rows[0].WorkID == nil || *hinted.Rows[0].WorkID != foreign.ID {
		t.Fatalf("drawer work should be used when the screenshot has no title: %s", b)
	}
	if st, _ := uploadShots(t, acc, 0, ""); st != 422 {
		t.Fatalf("no files: %d", st)
	}
	if st, _ := uploadShots(t, acc, 10, ""); st != 422 {
		t.Fatalf("10 files: %d", st)
	}

	if _, err := env.srv.db.Exec(ctx, `UPDATE metric_upload SET created_at=$2 WHERE id=$1`, res.ID, now.Add(-8*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	env.srv.purgeMetricUploads(ctx)
	var left int
	_ = env.srv.db.QueryRow(ctx, `SELECT count(*) FROM metric_upload WHERE id=$1`, res.ID).Scan(&left)
	if left != 0 {
		t.Fatal("upload older than 7 days must be deleted")
	}
	if _, err := os.Stat(filepath.Join(env.srv.cfg.DataDir, "metric_uploads", res.ID)); !os.IsNotExist(err) {
		t.Fatalf("screenshot files must be deleted: %v", err)
	}
	if metricCount(t, w1.ID) != 1 {
		t.Fatal("confirmed metric must survive screenshot cleanup")
	}
	env.expectErr(t, "POST", "/api/v1/metrics/screenshots/"+res.ID+"/rows/1/confirm", map[string]any{"work_id": w2.ID, "reads": 1}, "not_found")
}
