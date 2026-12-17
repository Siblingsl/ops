package app

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/pressly/goose/v3"

	"ops/internal/db"
)

// DEV-DC03-S1（docs/45 §4.2 / §4.5 / §4.6）：00144 迁移上/下守卫与部分唯一索引验收。
// 用隔离的临时库（同 server/internal/db 迁移测试先例）：上迁移后核验 5 张表与 10 个索引，
// 逐条验证部分唯一索引生效；Down 段在任一表有数据时 RAISE EXCEPTION，清空后可回滚并重放。
//
// 运行前提：本地 dev PostgreSQL（docker compose -f deploy/docker-compose.dev.yml up -d，
// 默认 postgres://ops:ops_dev_password@localhost:5440/ops?sslmode=disable，可用
// OPS_TEST_ADMIN_URL 覆盖）。

const deviceMigrationPreviousVersion = 143 // 00143_creation_template_platform.sql，00144 的上一版本

// newDeviceMigrationDB 创建隔离的临时库并跑完全量迁移（Up 到最新），返回 sql.DB 与 URL。
func newDeviceMigrationDB(t *testing.T) (*sql.DB, string) {
	t.Helper()
	adminURL := os.Getenv("OPS_TEST_ADMIN_URL")
	if adminURL == "" {
		adminURL = "postgres://ops:ops_dev_password@localhost:5440/ops?sslmode=disable"
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, adminURL)
	if err != nil {
		t.Fatalf("connect migration test admin database: %v", err)
	}
	t.Cleanup(func() { _ = admin.Close(ctx) })

	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		t.Fatal(err)
	}
	name := "ops_dc_" + hex.EncodeToString(suffix[:])
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("create isolated migration database: %v", err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(ctx, "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
	})
	u, err := url.Parse(adminURL)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	database, err := sql.Open("pgx", u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := database.PingContext(ctx); err != nil {
		t.Fatalf("connect isolated migration database: %v", err)
	}
	if err := db.Migrate(u.String()); err != nil {
		t.Fatalf("migrate isolated database: %v", err)
	}
	return database, u.String()
}

// deviceMigrationSeed 是跑约束测试所需的最小引用行；返回各 UUID 便于构造命令/快照/目标请求。
type deviceMigrationSeed struct {
	WorkspaceID    string
	UserID         string
	DesktopDevice  string
	ConversationID string
	DeviceID       string
	GrantID        string
}

func seedDeviceMigration(t *testing.T, database *sql.DB) deviceMigrationSeed {
	t.Helper()
	var s deviceMigrationSeed
	if err := database.QueryRow(`INSERT INTO workspace(name) VALUES('设备连接器迁移') RETURNING id`).
		Scan(&s.WorkspaceID); err != nil {
		t.Fatal(err)
	}
	if err := database.QueryRow(`INSERT INTO app_user(username,password_hash) VALUES($1,'x') RETURNING id`,
		"dc-mig-"+uuid.NewString()[:8]).Scan(&s.UserID); err != nil {
		t.Fatal(err)
	}
	pubKey := make([]byte, 32)
	if _, err := rand.Read(pubKey); err != nil {
		t.Fatal(err)
	}
	if err := database.QueryRow(`INSERT INTO desktop_device(id, user_id, public_key, name, platform, version)
		VALUES(gen_random_uuid(),$1,$2,'迁移桌面设备','windows-x64','1.0') RETURNING id`,
		s.UserID, pubKey).Scan(&s.DesktopDevice); err != nil {
		t.Fatalf("seed desktop_device: %v", err)
	}
	if err := database.QueryRow(`INSERT INTO agent_conversation(workspace_id,user_id) VALUES($1,$2) RETURNING id`,
		s.WorkspaceID, s.UserID).Scan(&s.ConversationID); err != nil {
		t.Fatal(err)
	}
	if err := database.QueryRow(`INSERT INTO agent_device
		(workspace_id,user_id,desktop_device_id,platform,external_id,name,os_version,connection,capabilities,online)
		VALUES($1,$2,$3,'android','dc-serial-00144','迁移手机','14','usb','{"ai_consent":true,"runtime_version":"0.1.2","runtime_source":"bundled"}',true)
		RETURNING id`, s.WorkspaceID, s.UserID, s.DesktopDevice).Scan(&s.DeviceID); err != nil {
		t.Fatalf("seed agent_device: %v", err)
	}
	if err := database.QueryRow(`INSERT INTO agent_device_grant
		(workspace_id,user_id,conversation_id,run_id,device_id,scope,state,generation,request_id,device_ack_pending,expires_at)
		VALUES($1,$2,$3,NULL,$4,'observe','active',1,gen_random_uuid(),false,$5)
		RETURNING id`, s.WorkspaceID, s.UserID, s.ConversationID, s.DeviceID,
		time.Now().Add(30*time.Minute)).Scan(&s.GrantID); err != nil {
		t.Fatalf("seed agent_device_grant: %v", err)
	}
	return s
}

func TestDeviceMigrationUpDownGuards(t *testing.T) {
	database, dbURL := newDeviceMigrationDB(t)
	ctx := context.Background()

	// 1. 上迁移：5 张表全部存在。
	for _, table := range []string{
		"agent_device", "agent_device_grant", "agent_device_command",
		"agent_device_snapshot", "agent_device_target_request",
	} {
		var exists int
		if err := database.QueryRow(`SELECT count(*) FROM information_schema.tables WHERE table_name=$1`, table).
			Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if exists != 1 {
			t.Fatalf("table %s must exist after up migration", table)
		}
	}

	// 2. 10 个索引（含 3 个部分唯一索引）全部存在。
	for _, idx := range []string{
		"agent_device_owner_idx",
		"agent_device_grant_one_act",
		"agent_device_grant_conv_idx",
		"agent_device_grant_device_idx",
		"agent_device_command_card_once",
		"agent_device_command_pending_idx",
		"agent_device_command_run_idx",
		"agent_device_snapshot_expiry_idx",
		"agent_device_target_one_pending",
		"agent_device_target_expiry_idx",
	} {
		var n int
		if err := database.QueryRow(`SELECT count(*) FROM pg_indexes WHERE indexname=$1`, idx).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Fatalf("index %s must exist after up migration", idx)
		}
	}

	seed := seedDeviceMigration(t, database)

	// 3. agent_device_grant_one_act：同一用户第二张 act 活动租约必须被拒。
	insertGrant := func(scope, state string) error {
		_, err := database.ExecContext(ctx, `INSERT INTO agent_device_grant
			(workspace_id,user_id,conversation_id,run_id,device_id,scope,state,generation,request_id,device_ack_pending,expires_at)
			VALUES($1,$2,$3,NULL,$4,$5,$6,1,gen_random_uuid(),false,$7)`,
			seed.WorkspaceID, seed.UserID, seed.ConversationID, seed.DeviceID,
			scope, state, time.Now().Add(60*time.Second))
		return err
	}
	if err := insertGrant("act", "pending"); err != nil {
		t.Fatalf("first act pending grant must be allowed: %v", err)
	}
	if err := insertGrant("act", "pending"); err == nil {
		t.Fatal("UNIQUE agent_device_grant_one_act must reject a second act pending grant for the same user")
	}
	// observe 活动租约与 revoked act 租约不受该部分唯一索引约束。
	if err := insertGrant("observe", "active"); err != nil {
		t.Fatalf("observe active grant must be allowed: %v", err)
	}
	if err := insertGrant("act", "revoked"); err != nil {
		t.Fatalf("revoked act grant must be allowed: %v", err)
	}

	// 4. agent_device_command_card_once：同一张 card_id 只能绑一条命令。
	insertCommand := func(cardID any) (uuid.UUID, error) {
		var id uuid.UUID
		err := database.QueryRowContext(ctx, `INSERT INTO agent_device_command
			(grant_id,workspace_id,user_id,conversation_id,run_id,request_id,card_id,approval_hash,action_kind,payload,input_hash,state,requires_confirmation,generation,deadline_at)
			VALUES($1,$2,$3,$4,NULL,gen_random_uuid(),$5,'hash','observe','{}'::jsonb,'input','queued',false,1,$6)
			RETURNING id`,
			seed.GrantID, seed.WorkspaceID, seed.UserID, seed.ConversationID, cardID,
			time.Now().Add(20*time.Second)).Scan(&id)
		return id, err
	}
	cardA := uuid.NewString()
	if _, err := insertCommand(cardA); err != nil {
		t.Fatalf("first command with card_id must be allowed: %v", err)
	}
	if _, err := insertCommand(cardA); err == nil {
		t.Fatal("UNIQUE agent_device_command_card_once must reject a second command bound to the same card")
	}
	if _, err := insertCommand(nil); err != nil {
		t.Fatalf("command without card_id must be allowed: %v", err)
	}

	// 5. agent_device_target_one_pending：同一会话最多 1 条 pending 目标请求。
	insertTarget := func(state string) error {
		_, err := database.ExecContext(ctx, `INSERT INTO agent_device_target_request
			(workspace_id,user_id,conversation_id,run_id,request_id,state,fulfilled_grant_id)
			VALUES($1,$2,$3,NULL,gen_random_uuid(),$4,NULL)`,
			seed.WorkspaceID, seed.UserID, seed.ConversationID, state)
		return err
	}
	if err := insertTarget("pending"); err != nil {
		t.Fatalf("first pending target request must be allowed: %v", err)
	}
	if err := insertTarget("pending"); err == nil {
		t.Fatal("UNIQUE agent_device_target_one_pending must reject a second pending target request in the same conversation")
	}
	if err := insertTarget("fulfilled"); err != nil {
		t.Fatalf("fulfilled target request must be allowed: %v", err)
	}

	// 6. Down 守卫：任一表有数据时拒绝回滚（RAISE EXCEPTION）。
	if err := goose.DownTo(database, "migrations", deviceMigrationPreviousVersion); err == nil {
		t.Fatal("Down must raise exception while device connector rows exist")
	} else {
		t.Logf("Down guard blocked rollback as expected: %v", err)
	}

	// 7. 清空五张表（按外键逆序）后 Down 可回滚，表被删除；再 Up 可重放。
	if _, err := database.ExecContext(ctx, `DELETE FROM agent_device_target_request`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(ctx, `DELETE FROM agent_device_snapshot`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(ctx, `DELETE FROM agent_device_command`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(ctx, `DELETE FROM agent_device_grant`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(ctx, `DELETE FROM agent_device`); err != nil {
		t.Fatal(err)
	}
	if err := goose.DownTo(database, "migrations", deviceMigrationPreviousVersion); err != nil {
		t.Fatalf("down on empty device connector tables: %v", err)
	}
	for _, table := range []string{
		"agent_device", "agent_device_grant", "agent_device_command",
		"agent_device_snapshot", "agent_device_target_request",
	} {
		var exists int
		if err := database.QueryRow(`SELECT count(*) FROM information_schema.tables WHERE table_name=$1`, table).
			Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if exists != 0 {
			t.Fatalf("table %s must be dropped after down", table)
		}
	}
	if err := db.Migrate(dbURL); err != nil {
		t.Fatalf("re-upgrade through 00144: %v", err)
	}
	var usable int
	if err := database.QueryRow(`SELECT count(*) FROM agent_device`).Scan(&usable); err != nil {
		t.Fatalf("agent_device must be usable after re-upgrade: %v", err)
	}
}
