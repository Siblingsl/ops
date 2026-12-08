package app

import (
	"context"
	"ops/internal/crawl"
	"testing"
	"time"
)

func TestV435SummaryBoundaries(t *testing.T) {
	enableTestCrawl(t)
	s := env.srv
	ctx := context.Background()
	_, _ = s.db.Exec(ctx, `DELETE FROM crawl_summary_state`)
	_, _ = s.db.Exec(ctx, `DELETE FROM crawl_summary_url`)
	// 摘要采集共用全局日预算；同日的前序用例可能已把 20 次额度用完，
	// 会给本用例留下“没有抓取、摘要为空”的假失败。先清掉今天与明天的桶。
	_, _ = s.db.Exec(ctx, `DELETE FROM crawl_budget WHERE date IN ($1::date,$2::date)`, s.today(), s.today().AddDate(0, 0, 1))
	_, _ = s.db.Exec(ctx, `UPDATE crawl_source SET enabled=true WHERE key='baidu'`)
	src, e := scanCrawlSource(s.db.QueryRow(ctx, `SELECT `+crawlSourceCols+` FROM crawl_source WHERE key='baidu'`))
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.collectSource(ctx, src); e != nil {
		t.Fatal(e)
	}
	a, path := v4Account(t, "热点摘要")
	opts, _ := positioningOptions(t, path)
	f := opts[0].StrategyFields
	f.DailySettings = map[string]any{"generate": "off"}
	env.mustJSON(t, "POST", path+"/strategy", f, nil)
	env.mustJSON(t, "PUT", "/api/v1/hot-sources", map[string]any{"sources": []string{"baidu"}}, nil)
	env.mustJSON(t, "POST", path+"/hot/refresh", nil, nil)
	var before, after int
	_ = s.db.QueryRow(ctx, `SELECT coalesce(sum(requests),0) FROM crawl_budget`).Scan(&before)
	s.collectSummaries(ctx)
	_ = s.db.QueryRow(ctx, `SELECT coalesce(sum(requests),0) FROM crawl_budget`).Scan(&after)
	if before != after {
		t.Fatal("conservative summary requested")
	}
	_, _ = s.db.Exec(ctx, `UPDATE system_setting SET value='"standard"' WHERE key='crawl.level'`)
	_, _ = s.db.Exec(ctx, `UPDATE system_setting SET value='true' WHERE key='crawl.summary_fetch'`)
	t.Cleanup(func() {
		_, _ = s.db.Exec(ctx, `UPDATE system_setting SET value='false' WHERE key='crawl.summary_fetch'`)
	})
	s.collectSummaries(ctx)
	var title, summary string
	// 摘要落库与元数据解析在同一流程里，但模拟抓取有网络往返；CI 慢机器上立即读会读到空值。
	// 轮询到摘要写入或超时，避免把“还没写完”误判成解析失败。
	deadline := time.Now().Add(3 * time.Second)
	for {
		e = s.db.QueryRow(ctx, `SELECT page_title,summary FROM hot_item h JOIN account_hot_match m ON m.hot_item_id=h.id WHERE m.account_id=$1 AND h.summary_at IS NOT NULL LIMIT 1`, a.ID).Scan(&title, &summary)
		if e == nil && title == "运营复盘参考" && summary == "公开文章摘要" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("title/meta only %q %q %v", title, summary, e)
		}
		time.Sleep(100 * time.Millisecond)
	}
	// 用“明天 9 点”避开夜间窗口并拿到全新的日预算桶；必须按运行时钟动态推导，
	// 否则测试跨过午夜后会与上面 collectSummaries 的真实抓取共用同一个日期桶（D-048 期间修正的日期边界缺陷）。
	tomorrow := s.now().AddDate(0, 0, 1)
	now := time.Date(tomorrow.Year(), tomorrow.Month(), tomorrow.Day(), 9, 0, 0, 0, s.loc)
	// 边界用例必须从空预算桶开始；前面的摘要采集可能已在同一日期留下计数，
	// 否则“允许 20 次”会被历史计数吃掉，表现为间歇性 19。
	if _, err := s.db.Exec(ctx, `DELETE FROM crawl_budget WHERE date=$1::date`, now.In(s.loc).Format("2006-01-02")); err != nil {
		t.Fatal(err)
	}
	st := crawlStore{s}
	results := make(chan error, 40)
	for i := 0; i < 40; i++ {
		go func() { results <- st.Reserve(ctx, crawl.Source{Kind: "summary"}, now, 2000) }()
	}
	n := 0
	for i := 0; i < 40; i++ {
		err := <-results
		if err == nil {
			n++
		} else if err != crawl.ErrLimited {
			t.Fatal(err)
		}
	}
	if n != 20 {
		t.Fatalf("summary daily cap %d", n)
	}
}
