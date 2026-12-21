package app

// C-01 / UC-01-3 头条 60 条复合验收的离线守卫生成文件。
// 仅覆盖无真实账号即可复算的本地边界；真实平台规则样本、真实发文与累计数据样本
// 仍属外部待验（SP-TT01～05、TT-T16 平台上限、TT-T60），不以 mock 替代。

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// TT-T16（本地部分）：头条不落入小红书封面/图片检查；未核验的平台上限不冒充硬规则、不阻断创作。
// 平台上限真实样本仍待 SP-TT01（外部阻塞）。
func TestToutiaoChecksRespectShapeAndUnverifiedLimits(t *testing.T) {
	for _, format := range []string{"long_article", "micro_post"} {
		t.Run(format, func(t *testing.T) {
			var account Account
			env.mustJSON(t, "POST", "/api/v1/accounts", map[string]string{
				"platform": "toutiao", "name": "头条规则边界 " + format, "content_format": format,
			}, &account)
			work := env.readyWork(t, account, "先把亲身观察记录清楚，再一步步整理。")

			var workspaceID uuid.UUID
			if err := env.srv.db.QueryRow(context.Background(),
				`SELECT workspace_id FROM platform_account WHERE id=$1`, account.ID).Scan(&workspaceID); err != nil {
				t.Fatal(err)
			}
			ctx := context.WithValue(context.Background(), ctxMember, &identity{WorkspaceID: workspaceID})
			items, err := env.srv.buildRuleItems(ctx, &work, 0, 0)
			if err != nil {
				t.Fatal(err)
			}

			var titleItem, imagesItem *CheckItem
			for i := range items {
				item := &items[i]
				field, _ := item.Location["field"].(string)
				if field == "cover" {
					t.Fatalf("toutiao 不应套用小红书封面裁剪检查: %+v", item)
				}
				if strings.Contains(item.Message, "1–18") || strings.Contains(item.Detail, "1–18") {
					t.Fatalf("toutiao 不应套用小红书 1–18 张图片口径: %+v", item)
				}
				if field == "title" {
					titleItem = item
				}
				if field == "images" {
					imagesItem = item
				}
			}
			if titleItem == nil || imagesItem == nil {
				t.Fatalf("缺少标题/配图检查项: %+v", items)
			}
			if format == "micro_post" {
				if !strings.Contains(titleItem.Message, "内部名称") {
					t.Fatalf("微头条标题检查应标注内部名称: %s", titleItem.Message)
				}
			} else if !strings.Contains(titleItem.Message, "发布标题") {
				t.Fatalf("文章标题检查应标注发布标题: %s", titleItem.Message)
			}
			// 未核验上限：配图可选且不阻断；消息/详情须标明上限待实测，不得写成平台硬数字。
			if !imagesItem.Passed {
				t.Fatalf("无图/少图不应阻断头条创作: %+v", imagesItem)
			}
			combined := imagesItem.Message + " " + imagesItem.Detail
			if !strings.Contains(combined, "可选") && !strings.Contains(combined, "待实测") {
				t.Fatalf("配图检查未标注可选/待实测: %s", combined)
			}
		})
	}
}

// TT-T20（本地部分）：AI、原创、首发提示分列；系统确认 AI 提醒不等同于已在平台声明原创/首发；
// 不产生发布排队或写入。真实平台声明开关与适用条款仍待 SP-TT03（外部阻塞）。
func TestToutiaoPackDeclarationTodosSeparateAndNonAsserting(t *testing.T) {
	for _, format := range []string{"long_article", "micro_post"} {
		t.Run(format, func(t *testing.T) {
			work := ttReady(t, format)
			path := "/api/v1/works/" + work.ID.String()
			env.mustJSON(t, "POST", path+"/toutiao/pack", map[string]int{"basis_revision": work.Revision}, nil)

			var packed Work
			env.mustJSON(t, "GET", path, nil, &packed)
			if packed.Status != "packed" || packed.Locked || packed.PublishedAt != nil {
				t.Fatalf("打包不应锁定或发布作品: %+v", packed)
			}
			if packed.WechatDraftMediaID != nil {
				t.Fatal("头条打包不应写入微信草稿记录")
			}

			var todos []postPushTodo
			if err := json.Unmarshal(packed.PostPushTodos, &todos); err != nil || len(todos) == 0 {
				t.Fatalf("打包应播种后台待办: %s", packed.PostPushTodos)
			}
			keys := map[string]postPushTodo{}
			for _, todo := range todos {
				if _, dup := keys[todo.Key]; dup {
					t.Fatalf("待办键重复: %s", todo.Key)
				}
				keys[todo.Key] = todo
			}
			for _, required := range []string{"upload", "ai", "original", "first", "backfill"} {
				if _, ok := keys[required]; !ok {
					t.Fatalf("缺少待办键 %s: %+v", required, todos)
				}
			}
			// AI / 原创 / 首发必须是三条独立提示，标签均为待核对口径，不替用户作平台声明。
			aiLabel := keys["ai"].Label
			originalLabel := keys["original"].Label
			firstLabel := keys["first"].Label
			if !strings.Contains(aiLabel, "AI") {
				t.Fatalf("AI 声明提示缺失: %s", aiLabel)
			}
			if !strings.Contains(originalLabel, "不代表") {
				t.Fatalf("原创资格提示未保留“系统检查通过不代表”口径: %s", originalLabel)
			}
			if !strings.Contains(firstLabel, "首发默认不选") {
				t.Fatalf("首发提示未保留默认不选口径: %s", firstLabel)
			}
			for _, label := range []string{aiLabel, originalLabel, firstLabel} {
				if strings.Contains(label, "已在平台声明原创") || strings.Contains(label, "已首发") {
					t.Fatalf("待办不应把提醒写成已完成的平台声明: %s", label)
				}
			}

			var pack toutiaoPackView
			env.mustJSON(t, "GET", path+"/toutiao/pack?basis_revision="+itoa(packed.Revision), nil, &pack)
			warnings := strings.Join(pack.Warnings, " ")
			if strings.Contains(warnings, "已声明原创") || strings.Contains(warnings, "首发合格") {
				t.Fatalf("包警告不应替用户宣称原创/首发: %s", warnings)
			}
		})
	}
}
