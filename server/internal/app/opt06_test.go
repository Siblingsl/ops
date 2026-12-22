package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"ops/internal/wechat"
)

func TestOPT06ConcurrentPushCreatesOneDraft(t *testing.T) {
	for _, format := range []string{"long_article", "card_post"} {
		t.Run(format, func(t *testing.T) {
			var a Account
			var wk Work
			if format == "long_article" {
				a = env.accounts(t).wechat
				wk = env.readyWork(t, a, "先完成小目标，这是我的经验判断")
			} else {
				a, wk = buildCardWork(t, "wechat_mp")
				env.confirmChecks(t, wk.ID.String())
				env.mustJSON(t, "GET", "/api/v1/works/"+wk.ID.String(), nil, &wk)
				env.reauth(t)
				env.mustJSON(t, "PUT", "/api/v1/accounts/"+a.ID.String()+"/wechat-credential", map[string]string{"app_id": "wx1234567890", "app_secret": "s3cret-value-for-test"}, nil)
			}
			ctx := context.Background()
			before, err := env.srv.todayPushCount(ctx, a.ID)
			if err != nil {
				t.Fatal(err)
			}
			started, release := make(chan struct{}), make(chan struct{})
			var unblock sync.Once
			var adds atomic.Int32
			delegate := env.mockWX.Handler()
			gate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/cgi-bin/draft/add" {
					if adds.Add(1) == 1 {
						close(started)
					}
					select {
					case <-release:
					case <-r.Context().Done():
						return
					}
				}
				delegate.ServeHTTP(w, r)
			}))
			defer func() {
				unblock.Do(func() { close(release) })
				gate.Close()
			}()
			oldWX := env.srv.wx
			env.srv.wx = wechat.New(gate.URL)
			defer func() { env.srv.wx = oldWX }()
			input := map[string]any{"revision": wk.Revision, "fields": wk.WechatFields, "html": testHTML(wk), "confirm_over_limit": true}
			payload, _ := json.Marshal(input)
			type response struct {
				status int
				body   string
				err    error
			}
			send := func() <-chan response {
				out := make(chan response, 1)
				go func() {
					req, _ := http.NewRequest("POST", env.http.URL+"/api/v1/works/"+wk.ID.String()+"/wechat/push", bytes.NewReader(payload))
					req.Header.Set("Content-Type", "application/json")
					req.Header.Set("X-CSRF-Token", env.csrf)
					rsp, err := env.client.Do(req)
					if err != nil {
						out <- response{err: err}
						return
					}
					defer rsp.Body.Close()
					body, err := io.ReadAll(rsp.Body)
					out <- response{rsp.StatusCode, string(body), err}
				}()
				return out
			}
			first := send()
			select {
			case <-started:
			case result := <-first:
				t.Fatalf("first write did not reach mock draft/add: %+v", result)
			case <-time.After(10 * time.Second):
				t.Fatal("first write did not reach mock draft/add")
			}
			tx, err := env.srv.db.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			_, err = tx.Exec(ctx, `SELECT id FROM work WHERE id=$1 FOR UPDATE NOWAIT`, wk.ID)
			_ = tx.Rollback(ctx)
			if err != nil {
				t.Fatalf("network call retains work row lock: %v", err)
			}
			second := send()
			select {
			case result := <-second:
				if result.err != nil || result.status != 409 || !strings.Contains(result.body, "wechat_push_running") || !strings.Contains(result.body, "正在写入，请稍候") {
					t.Fatalf("second write: %+v", result)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("second write did not reject while first was running")
			}
			unblock.Do(func() { close(release) })
			result := <-first
			if result.err != nil || result.status != 200 || !strings.Contains(result.body, "event: done") || strings.Contains(result.body, "event: error") {
				t.Fatalf("first write: %+v", result)
			}
			var total, ok, mediaIDs int
			if err := env.srv.db.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE status='ok'), count(DISTINCT draft_media_id) FROM push_record WHERE work_id=$1`, wk.ID).Scan(&total, &ok, &mediaIDs); err != nil {
				t.Fatal(err)
			}
			after, err := env.srv.todayPushCount(ctx, a.ID)
			if err != nil || adds.Load() != 1 || total != 1 || ok != 1 || mediaIDs != 1 || after != before+1 {
				t.Fatalf("adds=%d records=%d ok=%d mediaIDs=%d count=%d->%d err=%v", adds.Load(), total, ok, mediaIDs, before, after, err)
			}
			var latest Work
			env.mustJSON(t, "GET", "/api/v1/works/"+wk.ID.String(), nil, &latest)
			m := &workMeta{ID: wk.ID, Account: &a}
			record, err := env.srv.reserveWechatPush(ctx, m, &wk, pushInput{Revision: latest.Revision, ConfirmOverLimit: true}, "update")
			if err != nil {
				t.Fatal(err)
			}
			if wk.WechatDraftMediaID == nil || latest.WechatDraftMediaID == nil || *wk.WechatDraftMediaID != *latest.WechatDraftMediaID {
				t.Fatal("stale snapshot did not reload the completed draft ID")
			}
			if _, err := env.srv.db.Exec(ctx, `DELETE FROM push_record WHERE id=$1`, record.ID); err != nil {
				t.Fatal(err)
			}
			t.Logf("%s: mock draft/add=1, unique media_id=1, successful records=1, daily count +1; network wait holds no work row lock", format)
		})
	}
}

func TestOPT06ReservationExpiryAndHumanChecks(t *testing.T) {
	a, wk := buildCardWork(t, "wechat_mp")
	env.confirmChecks(t, wk.ID.String())
	env.mustJSON(t, "GET", "/api/v1/works/"+wk.ID.String(), nil, &wk)
	ctx := context.Background()
	// W7 收口：时间锚定到本地 12:00，避免真实跑测在 00:00–00:11 时“10 分钟前”跨出本地自然日造成 Count 3≠4。
	fixed := freezeServerLocalClock(t, 12, 0)
	m := &workMeta{ID: wk.ID, Account: &a}
	in := pushInput{Revision: wk.Revision}
	checkError := func(err error, code string) {
		t.Helper()
		var ae *APIError
		if !errors.As(err, &ae) || ae.Code != code {
			t.Fatalf("want %s, got %v", code, err)
		}
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO push_record(work_id,account_id,action,status,created_at) VALUES($1,$2,'newspic','running',$3)`, wk.ID, a.ID, fixed.Add(-10*time.Minute-time.Second)); err != nil {
		t.Fatal(err)
	}
	record, err := env.srv.reserveWechatPush(ctx, m, &wk, in, "newspic")
	if err != nil {
		t.Fatalf("expired running record blocks retry: %v", err)
	}
	// 冻结时钟为 12:00 时，刚插入记录默认的 DB now() 会早于“时钟 10 分钟前”而被误判过期；
	// 显式把该记录 created_at 对齐到冻结时钟，真实模拟“刚刚受理、仍在 10 分钟锁内”。
	if _, err := env.srv.db.Exec(ctx, `UPDATE push_record SET created_at=$2 WHERE id=$1`, record.ID, fixed); err != nil {
		t.Fatal(err)
	}
	_, err = env.srv.reserveWechatPush(ctx, m, &wk, in, "newspic")
	checkError(err, "wechat_push_running")
	if _, err := env.srv.db.Exec(ctx, `UPDATE push_record SET status='failed' WHERE id=$1`, record.ID); err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"drafting", "reviewing"} {
		if _, err := env.srv.db.Exec(ctx, `UPDATE work SET status=$2 WHERE id=$1`, wk.ID, status); err != nil {
			t.Fatal(err)
		}
		_, err := env.srv.reserveWechatPush(ctx, m, &wk, in, "newspic")
		checkError(err, "human_step_required")
	}
	if _, err := env.srv.db.Exec(ctx, `UPDATE work SET status='ready',revision=revision+1 WHERE id=$1`, wk.ID); err != nil {
		t.Fatal(err)
	}
	_, err = env.srv.reserveWechatPush(ctx, m, &wk, in, "newspic")
	checkError(err, "state_invalid")
	in.Revision++
	env.confirmChecks(t, wk.ID.String())
	env.mustJSON(t, "GET", "/api/v1/works/"+wk.ID.String(), nil, &wk)
	in.Revision = wk.Revision
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO push_record(work_id,account_id,action,status,created_at) SELECT $1,$2,'newspic','ok',$4 FROM generate_series(1,$3)`, wk.ID, a.ID, a.DailyPushLimit, fixed.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	_, err = env.srv.reserveWechatPush(ctx, m, &wk, in, "newspic")
	checkError(err, "push_limit_reached")
	in.ConfirmOverLimit = true
	record, err = env.srv.reserveWechatPush(ctx, m, &wk, in, "newspic")
	// Q-20（docs/41）：计数含 ok 与 running。本例 seed 的 expired running（10 分钟前，
	// 仍在 today 窗口内）按新语义占一格额度：3 条 ok + 1 条 running = 4。
	if err != nil || !record.OverLimit || record.Count != a.DailyPushLimit+1 {
		t.Fatalf("explicit over-limit confirmation: %+v %v", record, err)
	}
	if _, err := env.srv.db.Exec(ctx, `UPDATE push_record SET status='failed' WHERE id=$1`, record.ID); err != nil {
		t.Fatal(err)
	}
}

// W7 收口跨午夜边界：固定本地 00:05 时间锚点，前一日 23:54:59 的过期 running 仍会拦“10 分钟内”重试，
// 但按本地自然日窗口不应占今日额度；今日 3 条 ok 已到上限，确认超限后 Count 应为 3 而非 4。
func TestOPT06ExpiredRunningBeforeMidnightDoesNotConsumeTodayQuota(t *testing.T) {
	a, wk := buildCardWork(t, "wechat_mp")
	env.confirmChecks(t, wk.ID.String())
	env.mustJSON(t, "GET", "/api/v1/works/"+wk.ID.String(), nil, &wk)
	ctx := context.Background()
	fixed := freezeServerLocalClock(t, 0, 5)
	m := &workMeta{ID: wk.ID, Account: &a}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO push_record(work_id,account_id,action,status,created_at) VALUES($1,$2,'newspic','running',$3)`,
		wk.ID, a.ID, fixed.Add(-10*time.Minute-time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, err := env.srv.db.Exec(ctx, `INSERT INTO push_record(work_id,account_id,action,status,created_at) SELECT $1,$2,'newspic','ok',$4 FROM generate_series(1,$3)`,
		wk.ID, a.ID, a.DailyPushLimit, fixed.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	record, err := env.srv.reserveWechatPush(ctx, m, &wk, pushInput{Revision: wk.Revision, ConfirmOverLimit: true}, "newspic")
	if err != nil || !record.OverLimit || record.Count != a.DailyPushLimit {
		t.Fatalf("跨午夜昨日过期 running 不应占今日额度：want Count=%d OverLimit=true, got %+v %v", a.DailyPushLimit, record, err)
	}
}

// Q-20（docs/41）：daily_push_limit 按账号聚合，跨 work 真并发推送必须被
// 账户级 advisory lock 串行化——恰一发 200，另一发 409 push_limit_reached，
// mock 草稿箱只多一条草稿。串行复推的既有闸门由 R7-A 覆盖，这里只防并发窗口。
func TestOPT06ConcurrentCrossWorkPushHonorsAccountDailyLimit(t *testing.T) {
	ctx := context.Background()
	// 共享夹具账号可能已被其它用例占满每日上限（A22 乱序隔离），用独立账号。
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
		"platform": "wechat_mp", "name": "OPT06 跨作品并发专用号", "content_format": "long_article",
	}, &a)
	t.Cleanup(func() { _, _ = env.srv.db.Exec(ctx, `DELETE FROM platform_account WHERE id=$1`, a.ID) })
	env.mustJSON(t, "PATCH", "/api/v1/accounts/"+a.ID.String(), map[string]any{"daily_push_limit": 1}, nil)
	env.mustJSON(t, "PUT", "/api/v1/accounts/"+a.ID.String()+"/wechat-credential", map[string]string{
		"app_id": "wx1234567890", "app_secret": "s3cret-value-for-test",
	}, nil)

	works := make([]Work, 2)
	for i := range works {
		works[i] = env.readyWork(t, a, fmt.Sprintf("跨作品并发推送第%d篇的完整观点", i+1))
	}

	var adds atomic.Int32
	delegate := env.mockWX.Handler()
	gate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/cgi-bin/draft/add" {
			adds.Add(1)
		}
		delegate.ServeHTTP(w, r)
	}))
	defer gate.Close()
	oldWX := env.srv.wx
	env.srv.wx = wechat.New(gate.URL)
	defer func() { env.srv.wx = oldWX }()

	type response struct {
		status int
		body   string
	}
	start := make(chan struct{})
	responses := make(chan response, len(works))
	for i := range works {
		// 都不带 confirm_over_limit：Q-20 防的是“确认前的并发批量放行”——
		// 两个请求各自读到对方提交前的旧计数（0 < 1）双双越过闸门。
		// confirm 语义（用户显式确认后可超限继续）由 R7-A 顺序路径覆盖，不在这里放宽。
		input := map[string]any{"revision": works[i].Revision, "fields": works[i].WechatFields, "html": testHTML(works[i])}
		payload, _ := json.Marshal(input)
		go func(workID string, payload []byte) {
			<-start
			req, _ := http.NewRequest("POST", env.http.URL+"/api/v1/works/"+workID+"/wechat/push", bytes.NewReader(payload))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-CSRF-Token", env.csrf)
			rsp, err := env.client.Do(req)
			if err != nil {
				responses <- response{-1, err.Error()}
				return
			}
			defer rsp.Body.Close()
			body, _ := io.ReadAll(rsp.Body)
			responses <- response{rsp.StatusCode, string(body)}
		}(works[i].ID.String(), payload)
	}
	close(start)

	okCount, limited := 0, 0
	for i := 0; i < len(works); i++ {
		result := <-responses
		switch {
		case result.status == 200 && strings.Contains(result.body, "event: done"):
			okCount++
		case result.status == 409 && strings.Contains(result.body, "push_limit_reached"):
			limited++
		default:
			t.Fatalf("并发推送出现第三种结果：status=%d body=%s", result.status, result.body)
		}
	}
	if okCount != 1 || limited != 1 {
		t.Fatalf("limit=1 跨 work 并发推送：ok=%d limited=%d（期望恰一 200 一 409）", okCount, limited)
	}
	var okRecords int
	if err := env.srv.db.QueryRow(ctx, `SELECT count(*) FROM push_record WHERE account_id=$1 AND status='ok'`, a.ID).Scan(&okRecords); err != nil {
		t.Fatal(err)
	}
	if okRecords != 1 || adds.Load() != 1 {
		t.Fatalf("push_record ok=%d mock draft/add=%d（期望各 1）", okRecords, adds.Load())
	}
}

// Q-21（docs/41）：创建账号时显式传 daily_push_limit 必须生效（此前被静默丢弃，
// 落 DB 默认 3）；未传时保持 DB 默认。
func TestOPT21CreateAccountHonorsDailyPushLimit(t *testing.T) {
	var explicit Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform": "wechat_mp", "name": "OPT21 显式限额", "content_format": "long_article", "daily_push_limit": 5,
	}, &explicit)
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM platform_account WHERE id=$1`, explicit.ID)
	})
	if explicit.DailyPushLimit != 5 {
		t.Fatalf("create 传 daily_push_limit=5 回读 %d", explicit.DailyPushLimit)
	}
	var fallback Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
		"platform": "wechat_mp", "name": "OPT21 默认限额", "content_format": "long_article",
	}, &fallback)
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(context.Background(), `DELETE FROM platform_account WHERE id=$1`, fallback.ID)
	})
	if fallback.DailyPushLimit != 3 {
		t.Fatalf("未传 daily_push_limit 应回读默认 3，得到 %d", fallback.DailyPushLimit)
	}
	var rejected map[string]any
	status, body := env.do("POST", "/api/v1/accounts", map[string]any{
		"platform": "wechat_mp", "name": "OPT21 越界限额", "content_format": "long_article", "daily_push_limit": 0,
	})
	if status != 422 || !strings.Contains(string(body), "1 到 20") {
		t.Fatalf("daily_push_limit=0 应 422 校验拒绝：%d %s", status, rejected)
	}
}
