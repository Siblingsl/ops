package app

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// D-232（规格 §4.4/§4.5/§7.2）：新建作品形态解析、锁开关、模板平台隔离与作品写路径。

func creationTestAccount(t *testing.T, platform, format string) Account {
	t.Helper()
	var a Account
	env.mustJSON(t, "POST", "/api/v1/accounts", map[string]any{
		"platform": platform, "name": "T05账号" + uuid.NewString()[:6], "content_format": format,
	}, &a)
	return a
}

func creationTestTemplate(t *testing.T, platform, format, name string) CreationTemplate {
	t.Helper()
	var tpl CreationTemplate
	env.mustJSON(t, "POST", "/api/v1/creation-templates", map[string]any{
		"platform": platform, "content_format": format, "name": name,
		"structure":   []map[string]any{{"heading": "开头"}, {"heading": "收尾"}},
		"section_min": 2, "section_max": 4, "tone": "平实",
	}, &tpl)
	return tpl
}

func creationInsertTemplate(t *testing.T, workspaceID uuid.UUID, platform, format, name string) uuid.UUID {
	t.Helper()
	raw, _ := json.Marshal([]TemplateStep{{Heading: "旧结构"}})
	var id uuid.UUID
	if err := env.srv.db.QueryRow(context.Background(), `INSERT INTO creation_template (workspace_id, platform, content_format, name, structure)
		VALUES ($1,$2,$3,$4,$5) RETURNING id`, workspaceID, platform, format, name, raw).Scan(&id); err != nil {
		t.Fatalf("插入模板失败：%v", err)
	}
	return id
}

func creationExpectFieldErr(t *testing.T, err error, field, msg string) {
	t.Helper()
	if err == nil {
		t.Fatalf("期望 422 %s=%q，实际无错误", field, msg)
	}
	ae, ok := err.(*APIError)
	if !ok {
		t.Fatalf("期望 *APIError，实际 %T: %v", err, err)
	}
	if ae.Status != 422 || ae.Code != "validation_failed" {
		t.Fatalf("期望 422 validation_failed，实际 %d %s: %s", ae.Status, ae.Code, ae.Message)
	}
	if field != "" && ae.Fields[field] != msg {
		t.Fatalf("字段 %s 期望 %q，实际 %q（message=%q）", field, msg, ae.Fields[field], ae.Message)
	}
}

func creationHTTPFieldErr(t *testing.T, method, path string, in any, field, msg string) {
	t.Helper()
	st, b := env.do(method, path, in)
	if st != 422 {
		t.Fatalf("%s %s 期望 422，实际 %d: %s", method, path, st, b)
	}
	var out struct {
		Error struct {
			Code    string            `json:"code"`
			Message string            `json:"message"`
			Fields  map[string]string `json:"fields"`
		} `json:"error"`
	}
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatalf("解析错误响应失败：%v (%s)", err, b)
	}
	if out.Error.Code != "validation_failed" {
		t.Fatalf("%s %s 错误码期望 validation_failed，实际 %q: %s", method, path, out.Error.Code, b)
	}
	if field != "" && out.Error.Fields[field] != msg {
		t.Fatalf("%s %s 字段 %s 期望 %q，实际 %q（%s）", method, path, field, msg, out.Error.Fields[field], b)
	}
}

// D-232：resolveCreationFormat 表驱动覆盖来源/模板/显式/偏好/账号默认/平台默认/非法 422/冲突 422/toutiao 不再特例。
func TestCreationFormatResolutionTable(t *testing.T) {
	wechat := &Account{Platform: "wechat_mp", ContentFormat: "long_article"}
	xhs := &Account{Platform: "xhs", ContentFormat: "image_note"}
	toutiao := &Account{Platform: "toutiao", ContentFormat: "long_article"}

	cases := []struct {
		name       string
		in         creationFormatInput
		wantFormat string
		wantFamily string
		errField   string
		errMsg     string
	}{
		{name: "planned 平台拒绝", in: creationFormatInput{Account: &Account{Platform: "youtube", ContentFormat: "long_article"}},
			errField: "platform", errMsg: "该平台暂不可用"},
		{name: "未知平台拒绝", in: creationFormatInput{Account: &Account{Platform: "", ContentFormat: "long_article"}},
			errField: "platform", errMsg: "该平台暂不可用"},
		{name: "账号默认形态", in: creationFormatInput{Account: wechat}, wantFormat: "long_article", wantFamily: "article"},
		{name: "显式非默认合法形态", in: creationFormatInput{Account: wechat, Requested: "card_post"}, wantFormat: "card_post", wantFamily: "card"},
		{name: "显式漫画", in: creationFormatInput{Account: wechat, Requested: "comic"}, wantFormat: "comic", wantFamily: "comic"},
		{name: "显式非法形态 422", in: creationFormatInput{Account: wechat, Requested: "image_note"},
			errField: "content_format", errMsg: "该平台不支持这种内容形态"},
		{name: "toutiao 显式非默认不再特例", in: creationFormatInput{Account: toutiao, Requested: "micro_post"}, wantFormat: "micro_post", wantFamily: "dynamic"},
		{name: "来源优先于账号默认", in: creationFormatInput{Account: wechat, SourceFormat: "card_post"}, wantFormat: "card_post", wantFamily: "card"},
		{name: "来源优先 toutiao 微头条", in: creationFormatInput{Account: toutiao, SourceFormat: "micro_post"}, wantFormat: "micro_post", wantFamily: "dynamic"},
		{name: "来源形态不受支持 422", in: creationFormatInput{Account: wechat, SourceFormat: "image_note"},
			errField: "content_format", errMsg: "来源内容形态不受该平台支持"},
		{name: "来源与显式请求冲突 422", in: creationFormatInput{Account: wechat, SourceFormat: "card_post", Requested: "qa_article"},
			errField: "content_format", errMsg: "作品形态与来源不一致"},
		{name: "来源与显式请求一致", in: creationFormatInput{Account: wechat, SourceFormat: "card_post", Requested: "card_post"}, wantFormat: "card_post", wantFamily: "card"},
		{name: "模板隐含形态（平台模板）", in: creationFormatInput{Account: wechat, TemplatePlatform: "wechat_mp", TemplateFormat: "qa_article"},
			wantFormat: "qa_article", wantFamily: "article"},
		{name: "模板隐含形态（legacy 通用）", in: creationFormatInput{Account: wechat, TemplatePlatform: "", TemplateFormat: "qa_article"},
			wantFormat: "qa_article", wantFamily: "article"},
		{name: "legacy 通用模板形态不适用平台", in: creationFormatInput{Account: wechat, TemplateFormat: "image_note"},
			errField: "template_id", errMsg: "模板与平台/形态不匹配"},
		{name: "跨平台模板拒绝", in: creationFormatInput{Account: wechat, TemplatePlatform: "xhs", TemplateFormat: "card_post"},
			errField: "template_id", errMsg: "模板与平台/形态不匹配"},
		{name: "平台模板形态非法拒绝", in: creationFormatInput{Account: wechat, TemplatePlatform: "wechat_mp", TemplateFormat: "image_note"},
			errField: "template_id", errMsg: "模板与平台/形态不匹配"},
		{name: "模板与显式请求冲突", in: creationFormatInput{Account: wechat, TemplatePlatform: "wechat_mp", TemplateFormat: "qa_article", Requested: "long_article"},
			errField: "content_format", errMsg: "作品形态与模板不一致"},
		{name: "模板与来源冲突前置拦截", in: creationFormatInput{Account: wechat, TemplatePlatform: "wechat_mp", TemplateFormat: "qa_article", SourceFormat: "long_article"},
			errField: "content_format", errMsg: "作品形态与模板不一致"},
		{name: "模板与来源和请求一致", in: creationFormatInput{Account: wechat, TemplatePlatform: "wechat_mp", TemplateFormat: "qa_article", Requested: "qa_article", SourceFormat: "qa_article"},
			wantFormat: "qa_article", wantFamily: "article"},
		{name: "偏好首项优先于账号默认", in: creationFormatInput{Account: &Account{Platform: "wechat_mp", ContentFormat: "long_article", PreferredFormats: []string{"card_post", "long_article"}}},
			wantFormat: "card_post", wantFamily: "card"},
		{name: "偏好首项非法回退账号默认", in: creationFormatInput{Account: &Account{Platform: "wechat_mp", ContentFormat: "long_article", PreferredFormats: []string{"image_note", "card_post"}}},
			wantFormat: "long_article", wantFamily: "article"},
		{name: "偏好首项合法且账号默认为空", in: creationFormatInput{Account: &Account{Platform: "wechat_mp", ContentFormat: "", PreferredFormats: []string{"comic"}}},
			wantFormat: "comic", wantFamily: "comic"},
		{name: "账号默认为空回退平台默认", in: creationFormatInput{Account: &Account{Platform: "wechat_mp", ContentFormat: ""}},
			wantFormat: "long_article", wantFamily: "article"},
		{name: "xhs 账号默认为空回退平台默认", in: creationFormatInput{Account: &Account{Platform: "xhs", ContentFormat: ""}},
			wantFormat: "image_note", wantFamily: "note"},
		{name: "xhs 显式跨平台形态 422", in: creationFormatInput{Account: xhs, Requested: "long_article"},
			errField: "content_format", errMsg: "该平台不支持这种内容形态"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			format, family, err := resolveCreationFormat(tc.in)
			if tc.errMsg != "" {
				creationExpectFieldErr(t, err, tc.errField, tc.errMsg)
				return
			}
			if err != nil {
				t.Fatalf("意外错误：%v", err)
			}
			if format != tc.wantFormat || family != tc.wantFamily {
				t.Fatalf("解析结果 = (%q,%q)，期望 (%q,%q)", format, family, tc.wantFormat, tc.wantFamily)
			}
		})
	}
}

// D-232：OPS_ACCOUNT_FORMAT_LOCK 作为总闸必须早于来源/模板/显式请求生效。
func TestCreationFormatLockSwitch(t *testing.T) {
	prev := accountFormatLocked
	t.Cleanup(func() { accountFormatLocked = prev })
	accountFormatLocked = true

	wechat := &Account{Platform: "wechat_mp", ContentFormat: "long_article"}
	format, family, err := resolveCreationFormat(creationFormatInput{Account: wechat})
	if err != nil || format != "long_article" || family != "article" {
		t.Fatalf("锁开启默认形态应通过：%q %q %v", format, family, err)
	}
	for _, in := range []creationFormatInput{
		{Account: wechat, SourceFormat: "card_post"},
		{Account: wechat, TemplatePlatform: "wechat_mp", TemplateFormat: "qa_article"},
		{Account: wechat, Requested: "card_post"},
	} {
		_, _, err := resolveCreationFormat(in)
		creationExpectFieldErr(t, err, "content_format", "该平台的新作品必须使用账号当前类型")
	}
	_, _, err = resolveCreationFormat(creationFormatInput{Account: &Account{Platform: "wechat_mp", ContentFormat: "image_note"}})
	creationExpectFieldErr(t, err, "content_format", "请选择作品形态")

	accountFormatLocked = false
	format, family, err = resolveCreationFormat(creationFormatInput{Account: wechat, Requested: "card_post"})
	if err != nil || format != "card_post" || family != "card" {
		t.Fatalf("锁关闭后应允许显式形态：%q %q %v", format, family, err)
	}
}

// D-232：模板匹配规则（legacy 通用仅三平台同 key 生效；平台模板须同平台且形态合法）。
func TestCreationTemplateMatchesPlatform(t *testing.T) {
	legacy := &CreationTemplate{Platform: "", ContentFormat: "long_article"}
	if !templateMatchesPlatform(legacy, "wechat_mp") || !templateMatchesPlatform(legacy, "toutiao") {
		t.Fatal("legacy 通用 long_article 应在 wechat_mp/toutiao 命中")
	}
	if templateMatchesPlatform(legacy, "xhs") {
		t.Fatal("legacy 通用 long_article 不应在 xhs 命中")
	}
	if templateMatchesPlatform(legacy, "bilibili") || templateMatchesPlatform(legacy, "") {
		t.Fatal("legacy 通用模板不应在新平台/空平台命中")
	}
	wechatTpl := &CreationTemplate{Platform: "wechat_mp", ContentFormat: "card_post"}
	if !templateMatchesPlatform(wechatTpl, "wechat_mp") {
		t.Fatal("wechat_mp 模板应在 wechat_mp 命中")
	}
	if templateMatchesPlatform(wechatTpl, "xhs") {
		t.Fatal("wechat_mp 模板不应在 xhs 命中（即使 card_post 同 key）")
	}
	xhsTpl := &CreationTemplate{Platform: "xhs", ContentFormat: "card_post"}
	if templateMatchesPlatform(xhsTpl, "wechat_mp") || !templateMatchesPlatform(xhsTpl, "xhs") {
		t.Fatal("xhs 平台模板应仅在 xhs 命中")
	}
	if templateMatchesPlatform(nil, "wechat_mp") {
		t.Fatal("nil 模板不应命中")
	}
}

// D-232：内置模板旧 ID 公式保持不变；带平台模板使用含 platform 的新公式。
func TestCreationTemplateStableIDPlatform(t *testing.T) {
	legacy := CreationTemplate{Platform: "", ContentFormat: "long_article", Name: "观点文"}
	wantOld := uuid.NewSHA1(uuid.NameSpaceOID, []byte("creation_template:long_article:观点文"))
	if got := templateStableID(legacy); got != wantOld {
		t.Fatalf("旧通用模板 ID 公式被改动：%s != %s", got, wantOld)
	}
	platformTpl := CreationTemplate{Platform: "wechat_mp", ContentFormat: "long_article", Name: "观点文"}
	wantNew := uuid.NewSHA1(uuid.NameSpaceOID, []byte("creation_template:wechat_mp:long_article:观点文"))
	if got := templateStableID(platformTpl); got != wantNew {
		t.Fatalf("平台模板 ID 公式不正确：%s != %s", got, wantNew)
	}
	if templateStableID(platformTpl) == wantOld {
		t.Fatal("平台模板不应复用旧通用模板 ID")
	}
}

// D-232：建作品选模板时 template_id/content_format/format_family 同一条 INSERT 落库；显式形态不再锁账号默认。
func TestCreationWorkWritesTemplateAndFamily(t *testing.T) {
	a := creationTestAccount(t, "wechat_mp", "long_article")
	tpl := creationTestTemplate(t, "wechat_mp", "qa_article", "T05写路径"+uuid.NewString()[:4])

	var wk Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]any{
		"title": "模板建作品", "template_id": tpl.ID,
	}, &wk)
	if wk.ContentFormat != "qa_article" || wk.FormatFamily != "article" {
		t.Fatalf("模板建作品形态/族异常：%+v", wk)
	}
	if wk.TemplateID == nil || *wk.TemplateID != tpl.ID {
		t.Fatalf("响应 template_id 应为模板：%+v", wk.TemplateID)
	}
	var dbTemplateID *uuid.UUID
	var dbFormat, dbFamily string
	if err := env.srv.db.QueryRow(context.Background(), `SELECT template_id, content_format, format_family FROM work WHERE id=$1`, wk.ID).
		Scan(&dbTemplateID, &dbFormat, &dbFamily); err != nil {
		t.Fatal(err)
	}
	if dbTemplateID == nil || *dbTemplateID != tpl.ID || dbFormat != "qa_article" || dbFamily != "article" {
		t.Fatalf("数据库落库异常：template=%v format=%q family=%q", dbTemplateID, dbFormat, dbFamily)
	}

	// 同账号可显式创建其他合法形态（不再锁账号默认）。
	var card Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]any{
		"title": "卡片作品", "content_format": "card_post",
	}, &card)
	if card.ContentFormat != "card_post" || card.FormatFamily != "card" {
		t.Fatalf("显式形态作品异常：%+v", card)
	}

	// toutiao 不再特例：账号默认 long_article 仍可显式建 micro_post。
	tt := creationTestAccount(t, "toutiao", "long_article")
	var micro Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+tt.ID.String()+"/works", map[string]any{
		"title": "微头条", "content_format": "micro_post",
	}, &micro)
	if micro.ContentFormat != "micro_post" || micro.FormatFamily != "dynamic" {
		t.Fatalf("toutiao 显式微头条异常：%+v", micro)
	}

	// 非法形态 422。
	creationHTTPFieldErr(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works",
		map[string]any{"title": "非法形态", "content_format": "image_note"}, "content_format", "该平台不支持这种内容形态")
}

// D-232：模板冲突前置拦截与跨平台模板拒绝。
func TestCreationWorkRejectsTemplateConflicts(t *testing.T) {
	a := creationTestAccount(t, "wechat_mp", "long_article")
	wechatTpl := creationTestTemplate(t, "wechat_mp", "qa_article", "T05冲突"+uuid.NewString()[:4])
	xhsTpl := creationTestTemplate(t, "xhs", "card_post", "T05跨平台"+uuid.NewString()[:4])

	creationHTTPFieldErr(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works",
		map[string]any{"title": "模板冲突", "template_id": wechatTpl.ID, "content_format": "long_article"},
		"content_format", "作品形态与模板不一致")

	creationHTTPFieldErr(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works",
		map[string]any{"title": "跨平台模板", "template_id": xhsTpl.ID},
		"template_id", "模板与平台/形态不匹配")

	// 旧通用模板（platform=''）在 legacy 三平台同 key 可用，跨形态被拒。
	_, ws, _ := env.agentSession(t)
	legacyID := creationInsertTemplate(t, ws, "", "long_article", "T05旧通用"+uuid.NewString()[:4])
	var legacyWork Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]any{
		"title": "旧通用模板", "template_id": legacyID,
	}, &legacyWork)
	if legacyWork.ContentFormat != "long_article" || legacyWork.TemplateID == nil || *legacyWork.TemplateID != legacyID {
		t.Fatalf("legacy 通用模板建作品异常：%+v", legacyWork)
	}
	creationHTTPFieldErr(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works",
		map[string]any{"title": "旧模板冲突", "template_id": legacyID, "content_format": "card_post"},
		"content_format", "作品形态与模板不一致")
}

// D-232：从选题建作品（createWorkFromTopic）同样一次性落 template_id 与 format_family。
func TestCreationWorkFromTopicWritesTemplate(t *testing.T) {
	a := creationTestAccount(t, "wechat_mp", "long_article")
	tpl := creationTestTemplate(t, "wechat_mp", "qa_article", "T05选题"+uuid.NewString()[:4])

	var topicRes struct {
		Topic Topic `json:"topic"`
	}
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/topics", map[string]any{
		"title": "选题开写带模板", "angle": "角度", "format": "qa_article",
	}, &topicRes)

	var wk Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]any{
		"title": "选题建作品", "topic_id": topicRes.Topic.ID, "template_id": tpl.ID,
	}, &wk)
	if wk.TopicID == nil || *wk.TopicID != topicRes.Topic.ID {
		t.Fatalf("选题关联丢失：%+v", wk)
	}
	if wk.ContentFormat != "qa_article" || wk.FormatFamily != "article" {
		t.Fatalf("选题建作品形态/族异常：%+v", wk)
	}
	if wk.TemplateID == nil || *wk.TemplateID != tpl.ID {
		t.Fatalf("选题建作品 template_id 异常：%+v", wk.TemplateID)
	}
	var dbTemplateID *uuid.UUID
	var dbFamily string
	if err := env.srv.db.QueryRow(context.Background(), `SELECT template_id, format_family FROM work WHERE id=$1`, wk.ID).
		Scan(&dbTemplateID, &dbFamily); err != nil {
		t.Fatal(err)
	}
	if dbTemplateID == nil || *dbTemplateID != tpl.ID || dbFamily != "article" {
		t.Fatalf("选题建作品落库异常：template=%v family=%q", dbTemplateID, dbFamily)
	}

	// 选题形态与模板形态冲突时在落库前拦截。
	wechatTpl := creationTestTemplate(t, "wechat_mp", "card_post", "T05选题冲突"+uuid.NewString()[:4])
	var topic2 struct {
		Topic Topic `json:"topic"`
	}
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/topics", map[string]any{
		"title": "选题冲突带模板", "angle": "角度", "format": "qa_article",
	}, &topic2)
	creationHTTPFieldErr(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works",
		map[string]any{"title": "冲突", "topic_id": topic2.Topic.ID, "template_id": wechatTpl.ID},
		"content_format", "作品形态与模板不一致")
}

// D-232：PATCH 作品形态仍 422；切换模板须匹配平台且同形态。
func TestCreationWorkPatchTemplateAndContentFormat(t *testing.T) {
	a := creationTestAccount(t, "wechat_mp", "long_article")
	tplWechat := creationTestTemplate(t, "wechat_mp", "card_post", "T05切模板"+uuid.NewString()[:4])
	tplXhs := creationTestTemplate(t, "xhs", "card_post", "T05切跨平台"+uuid.NewString()[:4])

	var wk Work
	env.mustJSON(t, "POST", "/api/v1/accounts/"+a.ID.String()+"/works", map[string]any{
		"title": "切换模板平台校验", "content_format": "card_post",
	}, &wk)

	// 同平台同形态模板可切换。
	var switched Work
	env.mustJSON(t, "PATCH", "/api/v1/works/"+wk.ID.String(), map[string]any{"template_id": tplWechat.ID}, &switched)
	if switched.TemplateID == nil || *switched.TemplateID != tplWechat.ID {
		t.Fatalf("切换同平台模板失败：%+v", switched.TemplateID)
	}

	// 跨平台同 key 模板（xhs card_post）拒绝。
	creationHTTPFieldErr(t, "PATCH", "/api/v1/works/"+wk.ID.String(),
		map[string]any{"template_id": tplXhs.ID}, "template_id", "模板与平台/形态不匹配")

	// 同平台不同形态模板拒绝。
	tplLong := creationTestTemplate(t, "wechat_mp", "long_article", "T05异形态"+uuid.NewString()[:4])
	creationHTTPFieldErr(t, "PATCH", "/api/v1/works/"+wk.ID.String(),
		map[string]any{"template_id": tplLong.ID}, "template_id", "模板与平台/形态不匹配")

	// content_format 创建后不可修改。
	st, b := env.do("PATCH", "/api/v1/works/"+wk.ID.String(), map[string]any{"content_format": "long_article"})
	if st != 422 || !strings.Contains(string(b), "作品形态创建后不能直接修改") {
		t.Fatalf("PATCH content_format 期望 422 固定文案，实际 %d %s", st, b)
	}
}

// D-232：模板列表平台隔离（平台模板 ∪ legacy 通用同 key 模板）。
func TestCreationTemplatePlatformIsolation(t *testing.T) {
	var wechatTpl, xhsTpl CreationTemplate
	wechatTpl = creationTestTemplate(t, "wechat_mp", "long_article", "T05隔离A"+uuid.NewString()[:4])
	xhsTpl = creationTestTemplate(t, "xhs", "image_note", "T05隔离B"+uuid.NewString()[:4])

	var wechatList []CreationTemplate
	env.mustJSON(t, "GET", "/api/v1/creation-templates?platform=wechat_mp", nil, &wechatList)
	hasWechatTpl, hasXhsTpl, hasGenericArticle, hasXhsBuiltin := false, false, false, false
	for _, tpl := range wechatList {
		if tpl.ID == wechatTpl.ID {
			hasWechatTpl = true
		}
		if tpl.ID == xhsTpl.ID {
			hasXhsTpl = true
		}
		if tpl.Builtin && tpl.ContentFormat == "long_article" && tpl.Platform == "" {
			hasGenericArticle = true
		}
		if tpl.Builtin && tpl.ContentFormat == "image_note" {
			hasXhsBuiltin = true
		}
	}
	if !hasWechatTpl || hasXhsTpl || !hasGenericArticle || hasXhsBuiltin {
		t.Fatalf("wechat_mp 列表隔离异常：wechat=%v xhs=%v generic=%v xhsBuiltin=%v", hasWechatTpl, hasXhsTpl, hasGenericArticle, hasXhsBuiltin)
	}

	var xhsList []CreationTemplate
	env.mustJSON(t, "GET", "/api/v1/creation-templates?platform=xhs", nil, &xhsList)
	hasWechatTpl, hasXhsTpl, hasGenericArticle, hasXhsBuiltin = false, false, false, false
	for _, tpl := range xhsList {
		if tpl.ID == wechatTpl.ID {
			hasWechatTpl = true
		}
		if tpl.ID == xhsTpl.ID {
			hasXhsTpl = true
		}
		if tpl.Builtin && tpl.ContentFormat == "long_article" {
			hasGenericArticle = true
		}
		if tpl.Builtin && tpl.ContentFormat == "image_note" && tpl.Platform == "" {
			hasXhsBuiltin = true
		}
	}
	if hasWechatTpl || !hasXhsTpl || hasGenericArticle || !hasXhsBuiltin {
		t.Fatalf("xhs 列表隔离异常：wechat=%v xhs=%v generic=%v xhsBuiltin=%v", hasWechatTpl, hasXhsTpl, hasGenericArticle, hasXhsBuiltin)
	}

	var filtered []CreationTemplate
	env.mustJSON(t, "GET", "/api/v1/creation-templates?platform=wechat_mp&content_format=long_article", nil, &filtered)
	for _, tpl := range filtered {
		if tpl.ID == xhsTpl.ID || tpl.ContentFormat != "long_article" {
			t.Fatalf("platform+content_format 过滤异常：%+v", tpl)
		}
	}
}

// D-232：旧客户端不传 platform 时仍按 content_format 过滤，只返回 legacy 三平台模板与通用模板。
func TestCreationTemplateOldClientList(t *testing.T) {
	_, ws, _ := env.agentSession(t)
	newPlatformID := creationInsertTemplate(t, ws, "bilibili", "long_article", "T05新平台"+uuid.NewString()[:4])
	genericID := creationInsertTemplate(t, ws, "", "long_article", "T05通用旧"+uuid.NewString()[:4])
	legacyPlatformID := creationInsertTemplate(t, ws, "toutiao", "long_article", "T05头条旧"+uuid.NewString()[:4])

	var list []CreationTemplate
	env.mustJSON(t, "GET", "/api/v1/creation-templates?content_format=long_article", nil, &list)
	hasNew, hasGeneric, hasLegacyPlatform := false, false, false
	for _, tpl := range list {
		switch tpl.ID {
		case newPlatformID:
			hasNew = true
		case genericID:
			hasGeneric = true
		case legacyPlatformID:
			hasLegacyPlatform = true
		}
		if tpl.ContentFormat != "long_article" {
			t.Fatalf("旧客户端 content_format 过滤失效：%+v", tpl)
		}
	}
	if hasNew || !hasGeneric || !hasLegacyPlatform {
		t.Fatalf("旧客户端列表异常：new=%v generic=%v legacyPlatform=%v", hasNew, hasGeneric, hasLegacyPlatform)
	}

	// 传 platform 时新平台模板也不应出现在 legacy 平台列表。
	var wechatList []CreationTemplate
	env.mustJSON(t, "GET", "/api/v1/creation-templates?platform=wechat_mp&content_format=long_article", nil, &wechatList)
	for _, tpl := range wechatList {
		if tpl.ID == newPlatformID {
			t.Fatalf("新平台模板不应出现在 wechat_mp 列表：%+v", tpl)
		}
	}
}

// D-232：PUT /creation-templates/{id} 支持绑定平台（不新增 PATCH 路由）；旧客户端省略 platform 的兼容规则。
func TestCreationTemplateBindPlatformViaPUT(t *testing.T) {
	_, ws, _ := env.agentSession(t)
	id := creationInsertTemplate(t, ws, "", "card_post", "T05待绑定"+uuid.NewString()[:4])

	// 绑定前：通用 card_post 模板在 wechat_mp / xhs 均可见。
	var xhsBefore []CreationTemplate
	env.mustJSON(t, "GET", "/api/v1/creation-templates?platform=xhs&content_format=card_post", nil, &xhsBefore)
	foundBefore := false
	for _, tpl := range xhsBefore {
		if tpl.ID == id {
			foundBefore = true
		}
	}
	if !foundBefore {
		t.Fatal("绑定前通用模板应在 xhs 列表可见")
	}

	var bound CreationTemplate
	env.mustJSON(t, "PUT", "/api/v1/creation-templates/"+id.String(), map[string]any{
		"platform": "wechat_mp", "content_format": "card_post", "name": "已绑定公众号",
		"structure": []map[string]any{{"heading": "开头"}}, "section_min": 1, "section_max": 2, "tone": "平实",
	}, &bound)
	if bound.Platform != "wechat_mp" {
		t.Fatalf("PUT 绑定平台未生效：%+v", bound)
	}
	var dbPlatform string
	if err := env.srv.db.QueryRow(context.Background(), `SELECT platform FROM creation_template WHERE id=$1`, id).Scan(&dbPlatform); err != nil || dbPlatform != "wechat_mp" {
		t.Fatalf("数据库 platform 应为 wechat_mp：%q %v", dbPlatform, err)
	}

	var xhsAfter []CreationTemplate
	env.mustJSON(t, "GET", "/api/v1/creation-templates?platform=xhs&content_format=card_post", nil, &xhsAfter)
	for _, tpl := range xhsAfter {
		if tpl.ID == id {
			t.Fatalf("绑定到 wechat_mp 后不应在 xhs 列表可见：%+v", tpl)
		}
	}
	var wechatAfter []CreationTemplate
	env.mustJSON(t, "GET", "/api/v1/creation-templates?platform=wechat_mp&content_format=card_post", nil, &wechatAfter)
	foundAfter := false
	for _, tpl := range wechatAfter {
		if tpl.ID == id {
			foundAfter = true
		}
	}
	if !foundAfter {
		t.Fatal("绑定到 wechat_mp 后应在 wechat_mp 列表可见")
	}

	// 已绑定平台的模板，旧客户端 PUT 不传 platform 被拒。
	creationHTTPFieldErr(t, "PUT", "/api/v1/creation-templates/"+id.String(), map[string]any{
		"content_format": "card_post", "name": "旧客户端改", "structure": []map[string]any{{"heading": "开头"}},
	}, "platform", "请选择模板所属平台")

	// 旧通用模板允许旧客户端 PUT 不传 platform 并保持通用。
	legacyID := creationInsertTemplate(t, ws, "", "card_post", "T05旧通用改"+uuid.NewString()[:4])
	var legacyUpdated CreationTemplate
	env.mustJSON(t, "PUT", "/api/v1/creation-templates/"+legacyID.String(), map[string]any{
		"content_format": "card_post", "name": "旧通用改名", "structure": []map[string]any{{"heading": "开头"}},
	}, &legacyUpdated)
	if legacyUpdated.Platform != "" {
		t.Fatalf("旧通用模板更新后 platform 应保持为空：%+v", legacyUpdated)
	}
}

// D-232：模板写入平台/形态校验（创建必填 available 平台、形态须合法）。
func TestCreationTemplatePlatformValidation(t *testing.T) {
	payload := func(platform, format string) map[string]any {
		return map[string]any{
			"platform": platform, "content_format": format, "name": "T05校验" + uuid.NewString()[:4],
			"structure": []map[string]any{{"heading": "开头"}},
		}
	}
	creationHTTPFieldErr(t, "POST", "/api/v1/creation-templates", payload("", "long_article"), "platform", "请选择模板所属平台")
	// D-261：B站/视频号已开放为 available；仍为 planned 的 youtube 继续拒绝创建模板。
	creationHTTPFieldErr(t, "POST", "/api/v1/creation-templates", payload("youtube", "long_video"), "platform", "请选择模板所属平台")
	creationHTTPFieldErr(t, "POST", "/api/v1/creation-templates", payload("wechat_mp", "image_note"), "content_format", "请选择有效的作品形态")
	creationHTTPFieldErr(t, "POST", "/api/v1/creation-templates", payload("wechat_mp", "bogus"), "content_format", "请选择有效的作品形态")

	var okTpl CreationTemplate
	env.mustJSON(t, "POST", "/api/v1/creation-templates", payload("xhs", "image_note"), &okTpl)
	if okTpl.Platform != "xhs" || okTpl.ContentFormat != "image_note" {
		t.Fatalf("合法模板创建异常：%+v", okTpl)
	}
}
