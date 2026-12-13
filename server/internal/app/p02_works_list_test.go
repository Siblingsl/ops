package app

import (
	"context"
	"net/url"
	"testing"
)

// D-229：桌面搜索框承诺“搜索作品名称或标签”，q 必须同时命中 title 与 tags。
func TestP04WorkListSearchMatchesTitleAndTags(t *testing.T) {
	account := env.accounts(t).wechat
	var work Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]any{
		"title": "P04 标签检索样本",
	}, &work)
	env.mustJSON(t, "PATCH", "/api/v1/works/"+work.ID.String(), map[string]any{
		"tags": []string{"复盘标签甲", "长期选题"},
	}, &work)
	base := "/api/v1/accounts/" + account.ID.String() + "/works?limit=50&q="
	query := func(q string) []WorkListItem {
		var list []WorkListItem
		env.mustJSON(t, "GET", base+url.QueryEscape(q), nil, &list)
		return list
	}
	found := func(list []WorkListItem, id string) bool {
		for _, item := range list {
			if item.ID.String() == id {
				return true
			}
		}
		return false
	}
	if !found(query("P04 标签检索"), work.ID.String()) {
		t.Fatal("q 未命中作品标题")
	}
	if !found(query("复盘标签甲"), work.ID.String()) {
		t.Fatal("q 未命中作品标签")
	}
	if found(query("不存在的标签乙"), work.ID.String()) {
		t.Fatal("q 命中不存在的标签")
	}
}

func TestP02WorkListAggregatesMatchSingleWorkDetail(t *testing.T) {
	account := env.accounts(t).wechat
	var source Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+account.ID.String()+"/works", map[string]string{"title": "P02 源作品"}, &source)
	if _, err := env.srv.db.Exec(context.Background(), `INSERT INTO work_section(work_id,position,heading,content_md)
		VALUES($1,1,'段','一二三四五六七八九十')`, source.ID); err != nil {
		t.Fatal(err)
	}
	var derivedID string
	if err := env.srv.db.QueryRow(context.Background(), `INSERT INTO work(account_id,content_format,title,source_work_id)
		VALUES($1,'long_article','P02 衍生',$2) RETURNING id::text`, account.ID, source.ID).Scan(&derivedID); err != nil {
		t.Fatal(err)
	}

	var list []WorkListItem
	env.mustJSON(t, "GET", "/api/v1/accounts/"+account.ID.String()+"/works?limit=50", nil, &list)
	var got *WorkListItem
	for i := range list {
		if list[i].ID == source.ID {
			got = &list[i]
			break
		}
	}
	if got == nil {
		t.Fatal("source work missing from list")
	}
	if got.DerivedCount != 1 {
		t.Fatalf("derived_count=%d, want 1 (derived=%s)", got.DerivedCount, derivedID)
	}
	if got.SectionCount != 1 || got.CharCount != 10 {
		t.Fatalf("section aggregates = sections=%d chars=%d, want 1/10", got.SectionCount, got.CharCount)
	}
}
