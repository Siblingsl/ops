package app

import (
	"context"
	"strings"
	"testing"
)

// DV2-93：模板保存以客户端 base_version 做 CAS；两个请求从同一 base 追加时，
// 后一次返回 409 version_conflict，已有版本不被覆盖。无 base_version 的旧调用保持兼容。
func TestDV293PromptTemplateVersionCAS(t *testing.T) {
	ctx := context.Background()
	ws := env.me(t).Workspace.ID
	const task = "organize_notes"
	if _, err := env.srv.db.Exec(ctx, `DELETE FROM prompt_template WHERE workspace_id=$1 AND task_type=$2`, ws, task); err != nil {
		t.Fatalf("reset templates: %v", err)
	}
	t.Cleanup(func() {
		_, _ = env.srv.db.Exec(ctx, `DELETE FROM prompt_template WHERE workspace_id=$1 AND task_type=$2`, ws, task)
	})
	path := "/api/v1/prompt-templates/" + task

	// 首次保存：列表内置默认版本 1，保存后仍写 v1。
	var out PromptTemplate
	env.mustJSON(t, "PUT", path, map[string]any{"content": "第一版指令", "base_version": 1}, &out)
	if out.Version != 1 {
		t.Fatalf("first save version = %d, want 1", out.Version)
	}

	// 正常路径：从 v1 追加到 v2。
	env.mustJSON(t, "PUT", path, map[string]any{"content": "第二版指令", "base_version": 1}, &out)
	if out.Version != 2 {
		t.Fatalf("second save version = %d, want 2", out.Version)
	}

	// 并发语义：另一个编辑者仍拿 v1 保存，必须 409，且不能覆盖 v2。
	conflict := env.expectErr(t, "PUT", path, map[string]any{"content": "冲突写入", "base_version": 1}, "version_conflict")
	if !strings.Contains(conflict.Error.Message, "模板已被他人更新，请刷新后重试") {
		t.Fatalf("conflict message = %q", conflict.Error.Message)
	}
	var stored string
	if err := env.srv.db.QueryRow(ctx, `SELECT content FROM prompt_template WHERE workspace_id=$1 AND task_type=$2 AND version=2`, ws, task).Scan(&stored); err != nil {
		t.Fatalf("read v2: %v", err)
	}
	if stored != "第二版指令" {
		t.Fatalf("v2 overwritten by conflict: %q", stored)
	}

	// 刷新后从最新版本继续追加到 v3。
	env.mustJSON(t, "PUT", path, map[string]any{"content": "第三版指令", "base_version": 2}, &out)
	if out.Version != 3 {
		t.Fatalf("third save version = %d, want 3", out.Version)
	}

	// 兼容：不带 base_version 的旧调用仍按 max+1 追加。
	env.mustJSON(t, "PUT", path, map[string]any{"content": "兼容旧调用"}, &out)
	if out.Version != 4 {
		t.Fatalf("legacy save version = %d, want 4", out.Version)
	}

	// 历史全局模板兜底：工作区没有落库行、列表展示全局 v3 时，保存写 v4，不回落。
	if _, err := env.srv.db.Exec(ctx, `DELETE FROM prompt_template WHERE workspace_id=$1 AND task_type=$2`, ws, task); err != nil {
		t.Fatalf("reset for global fallback: %v", err)
	}
	env.mustJSON(t, "PUT", path, map[string]any{"content": "基于全局模板保存", "base_version": 3}, &out)
	if out.Version != 4 {
		t.Fatalf("global fallback save version = %d, want 4", out.Version)
	}
}
