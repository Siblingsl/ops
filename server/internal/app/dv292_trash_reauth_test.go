package app

import (
	"context"
	"strings"
	"testing"
)

// DV2-92：彻底删除在 confirm 之后还要求 5 分钟内的密码再验证（reauth），
// 未验证返回 reauth_required，验证后同一请求成功。
func TestDV292PurgeTrashRequiresReauth(t *testing.T) {
	f := env.accounts(t)
	wk := env.readyWork(t, f.wechat, "DV2-92 彻底删除二次验证")
	env.mustJSON(t, "DELETE", "/api/v1/works/"+wk.ID.String(), nil, nil)

	// 登录/注册不会自动获得敏感操作窗口；显式清空，保证从“未验证”开始。
	if _, err := env.srv.db.Exec(context.Background(), `UPDATE session SET reauth_until=NULL`); err != nil {
		t.Fatalf("clear reauth: %v", err)
	}

	denied := env.expectErr(t, "DELETE", "/api/v1/trash/work/"+wk.ID.String()+"?confirm=true", nil, "reauth_required")
	if !strings.Contains(denied.Error.Message, "请先输入登录密码确认") {
		t.Fatalf("reauth message = %q", denied.Error.Message)
	}
	// 被拒后内容仍在回收站，未被删除。
	var trash []struct {
		ID string `json:"id"`
	}
	env.mustJSON(t, "GET", "/api/v1/trash", nil, &trash)
	found := false
	for _, item := range trash {
		if item.ID == wk.ID.String() {
			found = true
			break
		}
	}
	if !found {
		t.Fatal("purge without reauth removed the work")
	}

	env.reauth(t)
	env.mustJSON(t, "DELETE", "/api/v1/trash/work/"+wk.ID.String()+"?confirm=true", nil, nil)
	env.expectErr(t, "GET", "/api/v1/works/"+wk.ID.String(), nil, "not_found")
}