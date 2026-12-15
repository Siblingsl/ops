package app

import (
	"encoding/json"
	"testing"
)

// CF-TPL-06（18 §3.7）：模板工具登记、领域归属与写入类别。
// D-232 §4.10：templates__list 新增可选 platform 查询参数；templates__save 新增必填 platform。
func TestAgentTemplateToolsRegistered(t *testing.T) {
	list := agentTool("templates__list")
	if list == nil || list.Kind != toolR || list.Domain != "templates" || list.Path != "/creation-templates" {
		t.Fatalf("templates__list 登记不正确：%+v", list)
	}
	if list.MinRole != roleViewer {
		t.Fatalf("templates__list 应为 viewer 可读：%+v", list.MinRole)
	}
	save := agentTool("templates__save")
	if save == nil || save.Kind != toolW || save.Domain != "templates" || save.Path != "/creation-templates" || save.Method != "POST" {
		t.Fatalf("templates__save 登记不正确：%+v", save)
	}
	if save.MinRole != roleEditor || !save.Mutating() {
		t.Fatalf("templates__save 应为 editor 写入并走写卡片：%+v", save)
	}
	param := func(tool *AgentTool, name string) *ToolParam {
		for i := range tool.Params {
			if tool.Params[i].Name == name {
				return &tool.Params[i]
			}
		}
		return nil
	}
	if param(save, "structure") == nil || param(save, "content_format") == nil || param(save, "name") == nil {
		t.Fatalf("templates__save 缺少必要参数：%+v", save.Params)
	}
	if p := param(list, "content_format"); p == nil || p.In != "query" {
		t.Fatalf("templates__list 的 content_format 应为 query 参数：%+v", p)
	}
	// D-232：list 的 platform 为可选 query；save 的 platform 为必填 body。
	if p := param(list, "platform"); p == nil || p.In != "query" || p.Required {
		t.Fatalf("templates__list 的 platform 应为可选 query 参数：%+v", p)
	}
	platform := param(save, "platform")
	if platform == nil || !platform.Required {
		t.Fatalf("templates__save 的 platform 应为必填 body 参数：%+v", platform)
	}
	var platformSchema struct {
		Enum []string `json:"enum"`
	}
	if err := json.Unmarshal(platform.Schema, &platformSchema); err != nil {
		t.Fatal(err)
	}
	if got, want := platformSchema.Enum, availablePlatformKeys(); len(got) != len(want) {
		t.Fatalf("templates__save platform 枚举 = %v，期望注册表 available 并集 %v", got, want)
	}
}
