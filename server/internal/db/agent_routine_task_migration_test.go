package db

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// B-10 / UB-10-1：00155 agent_routine_task / agent_routine_task_run Up/Down 守卫。
// 有记录时 Down 拒绝（数据保护）；空库可回退，回退后可再次前滚。
func TestAgentRoutineTaskMigrationDownGuard(t *testing.T) {
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	freshDB, freshURL := newToutiaoMigrationTestDB(t)
	if err := Migrate(freshURL); err != nil {
		t.Fatalf("migrate fresh database: %v", err)
	}
	latest := latestMigrationVersion(t)
	if latest < 155 {
		t.Fatalf("latest migration version %d, expect ≥155", latest)
	}

	var wsID, ownerID, routineID, runID string
	if err := freshDB.QueryRow(`INSERT INTO workspace (name) VALUES ('受限例行任务迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"art-owner-"+uuid.NewString()[:8]).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO agent_routine_task
		(workspace_id, owner_user_id, name, instruction, allowed_tools, interval_minutes, timezone, enabled, budget, max_duration_sec, next_due_at)
		VALUES ($1,$2,'每周选题建议','只读汇总本周选题并提出待确认卡片',ARRAY['global_search'],30,'Asia/Shanghai',false,'{"tokens": 20000,"calls": 20}',300,now())
		RETURNING id`, wsID, ownerID).Scan(&routineID); err != nil {
		t.Fatalf("insert routine task after upgrade: %v", err)
	}
	if err := freshDB.QueryRow(`INSERT INTO agent_routine_task_run
		(routine_id, workspace_id, trigger, status, run_id, attempt, summary, audit)
		VALUES ($1,$2,'periodic','succeeded',gen_random_uuid(),1,'{"proposals":[]}','{"tool_denied":[]}')
		RETURNING id`, routineID, wsID).Scan(&runID); err != nil {
		t.Fatalf("insert routine task run: %v", err)
	}

	// 约束：间隔不得小于 15 分钟；attempt 超出 1..5 拒绝。
	if _, err := freshDB.Exec(`INSERT INTO agent_routine_task
		(workspace_id, owner_user_id, name, instruction, interval_minutes)
		VALUES ($1,$2,'间隔过短','只读',10)`, wsID, ownerID); err == nil {
		t.Fatal("interval_minutes 必须 ≥15")
	}
	if _, err := freshDB.Exec(`INSERT INTO agent_routine_task_run
		(routine_id, workspace_id, trigger, status, run_id, attempt)
		VALUES ($1,$2,'manual','queued',gen_random_uuid(),6)`, routineID, wsID); err == nil {
		t.Fatal("attempt 必须在 1..5")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(freshDB, "migrations", 154); err == nil || !strings.Contains(err.Error(), "拒绝") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := freshDB.Exec(`DELETE FROM agent_routine_task_run WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}
	if _, err := freshDB.Exec(`DELETE FROM agent_routine_task WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(freshDB, "migrations", 154); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version >= 155 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(freshDB, "migrations", 155); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 155 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
