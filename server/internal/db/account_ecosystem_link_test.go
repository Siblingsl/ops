package db

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// C-05（docs/44 §5.2）：00156 account_ecosystem_link Up/Down 守卫。
// 有记录时 Down 拒绝（数据保护）；空库可回退，回退后可再次前滚；唯一约束拦截重复绑定。
func TestAccountEcosystemLinkMigrationDownGuard(t *testing.T) {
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
	if latest < 156 {
		t.Fatalf("latest migration version %d, expect ≥156", latest)
	}

	// 表结构与字段核对。
	columns := map[string]bool{}
	rows, err := freshDB.Query(`SELECT column_name FROM information_schema.columns
		WHERE table_name = 'account_ecosystem_link'`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		columns[name] = true
	}
	rows.Close()
	for _, want := range []string{"id", "workspace_id", "wechat_mp_account_id", "channels_account_id", "extension_link", "created_by", "created_at"} {
		if !columns[want] {
			t.Fatalf("account_ecosystem_link 缺少字段 %s", want)
		}
	}

	var uniqueConstraint int
	if err := freshDB.QueryRow(`SELECT count(*) FROM pg_constraint
		WHERE conname = 'account_ecosystem_link_mp_channels_unique' AND contype = 'u'`).Scan(&uniqueConstraint); err != nil {
		t.Fatal(err)
	}
	if uniqueConstraint != 1 {
		t.Fatal("唯一约束 account_ecosystem_link_mp_channels_unique 未创建")
	}

	var wsID, ownerID, mpAccountID, channelsAccountID string
	if err := freshDB.QueryRow(`INSERT INTO workspace (name) VALUES ('生态绑定迁移测试') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"el-owner-"+uuid.NewString()[:8]).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}
	// 迁移测试只验证表与约束机制；两个账号暂用已放开的 wechat_mp 平台插入，
	// wechat_channels 账号平台放开属后续规划工单（D-232 planned 形态）。
	if err := freshDB.QueryRow(`INSERT INTO platform_account (workspace_id, platform, name, content_format)
		VALUES ($1,'wechat_mp','绑定公众号','long_article') RETURNING id`, wsID).Scan(&mpAccountID); err != nil {
		t.Fatal(err)
	}
	if err := freshDB.QueryRow(`INSERT INTO platform_account (workspace_id, platform, name, content_format)
		VALUES ($1,'wechat_mp','绑定视频号侧占位','long_article') RETURNING id`, wsID).Scan(&channelsAccountID); err != nil {
		t.Fatal(err)
	}

	var linkID string
	if err := freshDB.QueryRow(`INSERT INTO account_ecosystem_link
		(workspace_id, wechat_mp_account_id, channels_account_id, extension_link, created_by)
		VALUES ($1,$2,$3,$4,$5) RETURNING id`,
		wsID, mpAccountID, channelsAccountID, "https://mp.weixin.qq.com/s/ecosystem-sample", ownerID).Scan(&linkID); err != nil {
		t.Fatal(err)
	}
	if linkID == "" {
		t.Fatal("绑定记录未返回 id")
	}

	// 同一工作区内同一对账号重复绑定必须被唯一约束拦截。
	if _, err := freshDB.Exec(`INSERT INTO account_ecosystem_link
		(workspace_id, wechat_mp_account_id, channels_account_id, extension_link, created_by)
		VALUES ($1,$2,$3,$4,$5)`,
		wsID, mpAccountID, channelsAccountID, nil, ownerID); err == nil {
		t.Fatal("重复绑定必须被唯一约束拒绝")
	}

	// 有记录：Down 拒绝。
	if err := goose.DownTo(freshDB, "migrations", 155); err == nil || !strings.Contains(err.Error(), "still has rows") {
		t.Fatalf("down with rows must be rejected, got %v", err)
	}
	if _, err := freshDB.Exec(`DELETE FROM account_ecosystem_link WHERE workspace_id=$1`, wsID); err != nil {
		t.Fatal(err)
	}

	// 空库可回退，再前滚恢复。
	if err := goose.DownTo(freshDB, "migrations", 155); err != nil {
		t.Fatalf("empty down must succeed: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 155 {
		t.Fatalf("down version: got %d, err=%v", version, err)
	}
	if err := goose.UpTo(freshDB, "migrations", 156); err != nil {
		t.Fatalf("re-up: %v", err)
	}
	if version, err := goose.GetDBVersion(freshDB); err != nil || version != 156 {
		t.Fatalf("re-up version: got %d, err=%v", version, err)
	}
}
