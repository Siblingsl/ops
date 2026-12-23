package db

// F-04 / UF-04-1 迁移与数据兼容演练（00145–00160，含 D-05 的 00157_video_slice_list、
// D-237 第二阶段的 00158_agent_batch_grant、W21 E-17 的 00159_invite_role_check 与
// W22 B-11 的 00160_agent_grant_summary_action）。
// 本文件是 scripts/f04-migration-drill/run-drill.ps1 调用的可复跑演练入口：
//   - TestF04FreshUpDrill：空库全量 Up 到最新版本，记录耗时与版本号；二次 Up 验证幂等；
//   - TestF04LegacyUpgradeDrill：停在 00144 的旧库写入代表性旧表行，升级到最新版本，
//     校验旧数据不丢失、新列/新表可读、旧行新列回填 NULL/默认值；
//   - TestF04PerMigrationGuardMatrix：逐迁移「带数据 Down 拒绝 / 空表 Down 允许 / 再 Up 恢复」矩阵；
//   - TestF04ConstraintsDrill：CHECK / UNIQUE 约束生效抽查。
//
// 演练库由 newToutiaoMigrationTestDB 隔离创建，测试结束自动 DROP；不触碰既有库。

import (
	"database/sql"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

func f04GooseSetup(t *testing.T) {
	t.Helper()
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
}

// 00145–00158 引入的新表清单（含 00157 的 work_video_slice、00158 的 agent_batch_grant 与其逐项审计表；00159 为约束型迁移，不新增表），用于空库 Up 后的结构核对。
var f04NewTables = []string{
	"creation_template_version",
	"skill_exclusion_log",
	"intelligence_source",
	"intelligence_signal",
	"work_media_asset",
	"work_video_beat",
	"agent_conversation_share",
	"agent_conversation_share_audit",
	"external_data_source",
	"external_data_import",
	"external_account_fact",
	"external_work_fact",
	"competitor_account",
	"competitor_watch",
	"competitor_snapshot",
	"layout_template",
	"layout_theme",
	"work_conversion",
	"agent_routine_task",
	"agent_routine_task_run",
	"account_ecosystem_link",
	"work_video_slice",
	"agent_batch_grant",
	"agent_batch_grant_item_audit",
}

func f04TableExists(t *testing.T, db *sql.DB, table string) bool {
	t.Helper()
	var n int
	if err := db.QueryRow(`SELECT count(*) FROM pg_tables
		WHERE schemaname = current_schema() AND tablename = $1`, table).Scan(&n); err != nil {
		t.Fatalf("check table %s: %v", table, err)
	}
	return n == 1
}

// TestF04FreshUpDrill：空库全量 Up、版本号与耗时、二次 Up 幂等、新表清单核对。
func TestF04FreshUpDrill(t *testing.T) {
	f04GooseSetup(t)
	db, url := newToutiaoMigrationTestDB(t)

	start := time.Now()
	if err := Migrate(url); err != nil {
		t.Fatalf("fresh up: %v", err)
	}
	elapsed := time.Since(start)

	version, err := goose.GetDBVersion(db)
	if err != nil {
		t.Fatalf("get version: %v", err)
	}
	latest := latestMigrationVersion(t)
	if version != latest {
		t.Fatalf("fresh version mismatch: got %d, latest %d", version, latest)
	}

	missing := []string{}
	for _, tbl := range f04NewTables {
		if !f04TableExists(t, db, tbl) {
			missing = append(missing, tbl)
		}
	}
	if len(missing) > 0 {
		t.Fatalf("new tables missing after fresh up: %v", missing)
	}

	// 二次 Up：迁移器幂等，不报错、不重复写版本。
	if err := Migrate(url); err != nil {
		t.Fatalf("second up must be idempotent: %v", err)
	}
	version2, _ := goose.GetDBVersion(db)

	t.Logf("[F04] FRESH_UP version=%d latest=%d elapsed_ms=%d tables_checked=%d missing=%v",
		version, latest, elapsed.Milliseconds(), len(f04NewTables), missing)
	t.Logf("[F04] IDEMPOTENCY second_up=PASS version=%d", version2)
}

// TestF04LegacyUpgradeDrill：00144 旧库升级到最新版本的旧数据兼容校验。
func TestF04LegacyUpgradeDrill(t *testing.T) {
	f04GooseSetup(t)
	db, url := newToutiaoMigrationTestDB(t)

	if err := goose.UpTo(db, "migrations", 144); err != nil {
		t.Fatalf("up to 144: %v", err)
	}
	// 代表性旧表行：两个账号、两部作品、两条指标快照（沿用 seedLegacyPlatformData 口径）。
	legacy := seedLegacyPlatformData(t, db)
	var wsID string
	if err := db.QueryRow(`SELECT workspace_id FROM platform_account WHERE id=$1`, legacy.accountIDs[0]).Scan(&wsID); err != nil {
		t.Fatal(err)
	}
	// 旧口径创作模板（不传 00145 新增列），挂在本演练工作区下。
	var legacyTemplateID string
	if err := db.QueryRow(`INSERT INTO creation_template (workspace_id, content_format, name)
		VALUES ($1, 'long_article', '旧库历史模板') RETURNING id`, wsID).Scan(&legacyTemplateID); err != nil {
		t.Fatalf("insert legacy template: %v", err)
	}

	// 升级到最新版本。
	start := time.Now()
	if err := Migrate(url); err != nil {
		t.Fatalf("upgrade to latest: %v", err)
	}
	elapsed := time.Since(start)
	version, err := goose.GetDBVersion(db)
	if err != nil {
		t.Fatalf("get version after upgrade: %v", err)
	}

	// 旧表行计数与关键值校验。
	var accountCount, workCount, metricCount, templateCount int
	if err := db.QueryRow(`SELECT count(*) FROM platform_account WHERE id = ANY($1::uuid[])`, pqUUIDArray(legacy.accountIDs)).Scan(&accountCount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM work WHERE id = ANY($1::uuid[])`, pqUUIDArray(legacy.workIDs)).Scan(&workCount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM metric_snapshot WHERE id = ANY($1::uuid[])`, pqUUIDArray(legacy.metricIDs)).Scan(&metricCount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM creation_template WHERE id=$1`, legacyTemplateID).Scan(&templateCount); err != nil {
		t.Fatal(err)
	}
	if accountCount != len(legacy.accountIDs) || workCount != len(legacy.workIDs) ||
		metricCount != len(legacy.metricIDs) || templateCount != 1 {
		t.Fatalf("legacy rows lost after upgrade: accounts=%d works=%d metrics=%d templates=%d",
			accountCount, workCount, metricCount, templateCount)
	}

	// 旧模板新列回填默认值；旧指标新列回填 NULL。
	var legacyTags, legacyMeta string
	var legacyRevision int
	if err := db.QueryRow(`SELECT tags::text, meta::text, revision FROM creation_template WHERE id=$1`,
		legacyTemplateID).Scan(&legacyTags, &legacyMeta, &legacyRevision); err != nil {
		t.Fatalf("read legacy template defaults: %v", err)
	}
	if legacyTags != `{}` || legacyMeta != `{}` || legacyRevision != 1 {
		t.Fatalf("legacy template defaults wrong: tags=%q meta=%q revision=%d", legacyTags, legacyMeta, legacyRevision)
	}
	var legacyVideoNonNull int
	if err := db.QueryRow(`SELECT count(*) FROM metric_snapshot
		WHERE id = ANY($1::uuid[]) AND (avg_view_duration_sec IS NOT NULL OR completion_rate_bp IS NOT NULL OR watch_time_sec IS NOT NULL)`,
		pqUUIDArray(legacy.metricIDs)).Scan(&legacyVideoNonNull); err != nil {
		t.Fatal(err)
	}
	if legacyVideoNonNull != 0 {
		t.Fatalf("legacy metrics must keep NULL video columns, non-null=%d", legacyVideoNonNull)
	}

	// 旧指标的既有字段未被改写。
	var workID, source string
	var reads, likes, revision, dayOffset int
	if err := db.QueryRow(`SELECT work_id::text, reads, likes, revision, source, day_offset FROM metric_snapshot WHERE id=$1`,
		legacy.metricIDs[0]).Scan(&workID, &reads, &likes, &revision, &source, &dayOffset); err != nil {
		t.Fatalf("read legacy metric: %v", err)
	}
	if workID != legacy.workIDs[0] || reads != 120 || likes != 7 || revision != 1 || source != "manual" || dayOffset != 7 {
		t.Fatalf("legacy metric changed: work=%s reads=%d likes=%d revision=%d source=%s day=%d",
			workID, reads, likes, revision, source, dayOffset)
	}

	t.Logf("[F04] LEGACY_UPGRADE version=%d elapsed_ms=%d accounts=%d works=%d metrics=%d templates=%d "+
		"legacy_template_defaults tags=%s meta=%s revision=%d legacy_video_cols_nonnull=%d",
		version, elapsed.Milliseconds(), accountCount, workCount, metricCount, templateCount,
		legacyTags, legacyMeta, legacyRevision, legacyVideoNonNull)
}

// f04Spec 描述单个迁移的演练夹具：setup 写入代表行，cleanup 清空，downErr 为 Down 拒绝错误子串，
// tables 为该迁移新建、Down 后必须消失的表。
type f04Spec struct {
	version int
	label   string
	setup   func(t *testing.T, db *sql.DB)
	cleanup func(t *testing.T, db *sql.DB)
	downErr string
	tables  []string
	// downDataSafe 标记约束型迁移：Down 仅替换 CHECK、不删数据，带数据 Down 允许（如 00159）。
	downDataSafe bool
}

func f04Workspace(t *testing.T, db *sql.DB) string {
	t.Helper()
	var id string
	if err := db.QueryRow(`INSERT INTO workspace (name) VALUES ('F04 演练工作区') RETURNING id`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func f04User(t *testing.T, db *sql.DB, prefix string) string {
	t.Helper()
	var id string
	if err := db.QueryRow(`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		prefix+"-"+uuid.NewString()[:8]).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// TestF04PerMigrationGuardMatrix：逐迁移 Up / 带数据 Down 拒绝 / 空表 Down 允许 / 再 Up 恢复矩阵。
func TestF04PerMigrationGuardMatrix(t *testing.T) {
	specs := []f04Spec{
		{
			version: 145,
			label:   "00145_creation_template_enhance",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				var legacyID string
				if err := db.QueryRow(`INSERT INTO creation_template (workspace_id, content_format, name)
					VALUES ($1, 'long_article', '旧模板') RETURNING id`, wsID).Scan(&legacyID); err != nil {
					t.Fatal(err)
				}
				var enhancedID string
				if err := db.QueryRow(`INSERT INTO creation_template
					(workspace_id, platform, content_format, name, tags, meta, revision)
					VALUES ($1, 'wechat_mp', 'card_post', '增强模板', $2, $3, $4) RETURNING id`,
					wsID, []string{"卡片"}, `{"source":"manual"}`, 2).Scan(&enhancedID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO creation_template_version
					(template_id, workspace_id, revision, snapshot, note) VALUES ($1, $2, $3, $4, $5)`,
					enhancedID, wsID, 2, `{"name":"增强模板"}`, "首次快照"); err != nil {
					t.Fatal(err)
				}
				t.Logf("[F04] 00145 seed legacy=%s enhanced=%s", legacyID, enhancedID)
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM creation_template_version`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM creation_template WHERE tags <> '{}' OR meta <> '{}'::jsonb OR revision <> 1`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "cannot roll back 00145",
			tables:  []string{"creation_template_version"},
		},
		{
			version: 146,
			label:   "00146_skill_exclusion_log",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				if _, err := db.Exec(`INSERT INTO skill_exclusion_log (workspace_id, skill_id, task_type, bucket, exclusion_reason)
					VALUES ($1,$2,'title','A','platform_mismatch')`, wsID, uuid.New()); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM skill_exclusion_log`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "仍有数据",
			tables:  []string{"skill_exclusion_log"},
		},
		{
			version: 147,
			label:   "00147_intelligence_reddit",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				var sourceID string
				if err := db.QueryRow(`INSERT INTO intelligence_source (workspace_id, tier, subreddit, sort_mode, interval_min)
					VALUES ($1, 'rss', 'LocalLLaMA', 'rising', 15) RETURNING id`, wsID).Scan(&sourceID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO intelligence_signal
					(workspace_id, source_id, external_id, subreddit, canonical_url, title_orig, ingest_tier)
					VALUES ($1, $2, 't3_f04', 'LocalLLaMA', 'https://www.reddit.com/r/LocalLLaMA/comments/t3_f04/', 'F04 title', 'rss')`,
					wsID, sourceID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM intelligence_signal`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM intelligence_source`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "仍有",
			tables:  []string{"intelligence_signal", "intelligence_source"},
		},
		{
			version: 148,
			label:   "00148_video_assets",
			setup: func(t *testing.T, db *sql.DB) {
				legacy := seedLegacyPlatformData(t, db)
				workID := legacy.workIDs[0]
				var wsID string
				if err := db.QueryRow(`SELECT workspace_id FROM platform_account WHERE id=$1`, legacy.accountIDs[0]).Scan(&wsID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO work_media_asset
					(workspace_id, work_id, role, storage_mode, file_name, mime, file_bytes, sha256, duration_ms, width, height)
					VALUES ($1,$2,'primary_video','desktop_local','demo.mp4','video/mp4',1024000,$3,120000,1080,1920)`,
					wsID, workID, strings.Repeat("a", 64)); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO work_video_beat
					(workspace_id, work_id, position, beat_type, chapter_title, start_sec, target_duration_sec, spoken_script, origin)
					VALUES ($1,$2,1,'hook','开场钩子',0,8,'前 3 秒抛出痛点','human')`, wsID, workID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM work_video_beat`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM work_media_asset`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "拒绝回滚",
			tables:  []string{"work_video_beat", "work_media_asset"},
		},
		{
			version: 149,
			label:   "00149_conversation_share",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "cs-owner")
				recipientID := f04User(t, db, "cs-member")
				var conversationID string
				if err := db.QueryRow(`INSERT INTO agent_conversation (workspace_id, user_id, title)
					VALUES ($1,$2,'待共享对话') RETURNING id`, wsID, ownerID).Scan(&conversationID); err != nil {
					t.Fatal(err)
				}
				var shareID string
				if err := db.QueryRow(`INSERT INTO agent_conversation_share
					(workspace_id, conversation_id, shared_with_user_id, permission, created_by)
					VALUES ($1,$2,$3,'readonly',$4) RETURNING id`,
					wsID, conversationID, recipientID, ownerID).Scan(&shareID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO agent_conversation_share_audit
					(workspace_id, share_id, conversation_id, actor_id, action, target_type, detail)
					VALUES ($1,$2,$3,$4,'share_create','conversation_share','{}')`,
					wsID, shareID, conversationID, ownerID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM agent_conversation_share_audit`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM agent_conversation_share`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "仍有",
			tables:  []string{"agent_conversation_share_audit", "agent_conversation_share"},
		},
		{
			version: 150,
			label:   "00150_video_metrics_review",
			setup: func(t *testing.T, db *sql.DB) {
				legacy := seedLegacyPlatformData(t, db)
				if _, err := db.Exec(`UPDATE metric_snapshot SET avg_view_duration_sec=36, completion_rate_bp=4235, watch_time_sec=12345
					WHERE id=$1`, legacy.metricIDs[0]); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`UPDATE metric_snapshot SET avg_view_duration_sec=NULL, completion_rate_bp=NULL, watch_time_sec=NULL`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "cannot roll back video metrics",
			tables:  []string{},
		},
		{
			version: 151,
			label:   "00151_external_data",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "ext-owner")
				var sourceID string
				if err := db.QueryRow(`INSERT INTO external_data_source
					(workspace_id, provider, name, status, config, created_by)
					VALUES ($1,'qiangua','千瓜导出报表','active','{}',$2) RETURNING id`,
					wsID, ownerID).Scan(&sourceID); err != nil {
					t.Fatal(err)
				}
				var importID string
				if err := db.QueryRow(`INSERT INTO external_data_import
					(workspace_id, source_id, format, file_name, file_sha256, mapping, row_count, status, preview, error, created_by)
					VALUES ($1,$2,'csv','accounts.csv','sha256-demo','{}',2,'preview','{}','{}',$3) RETURNING id`,
					wsID, sourceID, ownerID).Scan(&importID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO external_account_fact
					(workspace_id, provider, platform, external_key, display_name, captured_at, metrics, import_id)
					VALUES ($1,'qiangua','xhs','xhs-f04','示例账号A',now(),'{"fans": 12000}',$2)`, wsID, importID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO external_work_fact
					(workspace_id, provider, platform, external_key, title, publish_at, captured_at, metrics, import_id)
					VALUES ($1,'qiangua','xhs','note-f04','示例笔记',now(),now(),'{"likes": 320}',$2)`, wsID, importID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM external_work_fact`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM external_account_fact`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM external_data_import`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM external_data_source`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "仍有",
			tables:  []string{"external_work_fact", "external_account_fact", "external_data_import", "external_data_source"},
		},
		{
			version: 152,
			label:   "00152_competitor_analytics",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "cmp-owner")
				var accountID string
				if err := db.QueryRow(`INSERT INTO competitor_account
					(workspace_id, name, provider, platform, external_key, note, created_by)
					VALUES ($1,'示例竞品A','qiangua','xhs','xhs-f04','头部对标账号',$2) RETURNING id`,
					wsID, ownerID).Scan(&accountID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO competitor_watch
					(workspace_id, competitor_account_id, metric_keys, enabled, interval_minutes, created_by)
					VALUES ($1,$2,'["fans","likes"]',true,30,$3)`, wsID, accountID, ownerID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO competitor_snapshot
					(workspace_id, competitor_account_id, snapshot_date, platform, metrics, work_count, source_fact_count)
					VALUES ($1,$2,current_date,'xhs','{"fans": 12000, "likes": 34000}',18,24)`, wsID, accountID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM competitor_snapshot`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM competitor_watch`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM competitor_account`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "仍有",
			tables:  []string{"competitor_snapshot", "competitor_watch", "competitor_account"},
		},
		{
			version: 153,
			label:   "00153_layout_template",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "lt-owner")
				var themeID string
				if err := db.QueryRow(`INSERT INTO layout_theme
					(workspace_id, name, tokens, created_by)
					VALUES ($1, '默认主题', '{"colors":{"primary":"#1a1a1a"}}', $2) RETURNING id`,
					wsID, ownerID).Scan(&themeID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO layout_template
					(workspace_id, name, platform, blocks, theme, schema_version, created_by, revision)
					VALUES ($1, '欢迎模板', 'wechat_mp', '[{"id":"b1","type":"heading","props":{"text":"标题"}}]',
					'{"colors":{"primary":"#1a1a1a"}}', 1, $2, 1)`, wsID, ownerID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM layout_theme`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM layout_template`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "仍有",
			tables:  []string{"layout_theme", "layout_template"},
		},
		{
			version: 154,
			label:   "00154_work_conversion",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "wc-owner")
				var accountID string
				if err := db.QueryRow(`INSERT INTO platform_account (id, workspace_id, platform, name, content_format)
					VALUES ($1,$2,'wechat_mp','转换测试账号','long_article') RETURNING id`,
					uuid.NewString(), wsID).Scan(&accountID); err != nil {
					t.Fatal(err)
				}
				var workID string
				if err := db.QueryRow(`INSERT INTO work (id, account_id, content_format, title)
					VALUES ($1,$2,'long_article','转换来源作品') RETURNING id`,
					uuid.NewString(), accountID).Scan(&workID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO work_conversion
					(workspace_id, source_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, nonce, status, created_by)
					VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
					wsID, workID, "wechat_mp", "qa_article", "matrix-v1", "prompt-v1", "hash-1", "nonce-f04", "previewed", ownerID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM work_conversion`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "仍有",
			tables:  []string{"work_conversion"},
		},
		{
			version: 155,
			label:   "00155_agent_routine",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "art-owner")
				var routineID string
				if err := db.QueryRow(`INSERT INTO agent_routine_task
					(workspace_id, owner_user_id, name, instruction, allowed_tools, interval_minutes, timezone, enabled, budget, max_duration_sec, next_due_at)
					VALUES ($1,$2,'每周选题建议','只读汇总本周选题并提出待确认卡片',ARRAY['global_search'],30,'Asia/Shanghai',false,'{"tokens": 20000,"calls": 20}',300,now())
					RETURNING id`, wsID, ownerID).Scan(&routineID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO agent_routine_task_run
					(routine_id, workspace_id, trigger, status, run_id, attempt, summary, audit)
					VALUES ($1,$2,'periodic','succeeded',gen_random_uuid(),1,'{"proposals":[]}','{"tool_denied":[]}')`,
					routineID, wsID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM agent_routine_task_run`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM agent_routine_task`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "拒绝",
			tables:  []string{"agent_routine_task_run", "agent_routine_task"},
		},
		{
			version: 156,
			label:   "00156_account_ecosystem_link",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "el-owner")
				var mpAccountID string
				if err := db.QueryRow(`INSERT INTO platform_account (workspace_id, platform, name, content_format)
					VALUES ($1,'wechat_mp','绑定公众号','long_article') RETURNING id`, wsID).Scan(&mpAccountID); err != nil {
					t.Fatal(err)
				}
				var channelsAccountID string
				if err := db.QueryRow(`INSERT INTO platform_account (workspace_id, platform, name, content_format)
					VALUES ($1,'wechat_mp','绑定视频号侧占位','long_article') RETURNING id`, wsID).Scan(&channelsAccountID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO account_ecosystem_link
					(workspace_id, wechat_mp_account_id, channels_account_id, extension_link, created_by)
					VALUES ($1,$2,$3,$4,$5)`,
					wsID, mpAccountID, channelsAccountID, "https://mp.weixin.qq.com/s/ecosystem-f04", ownerID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM account_ecosystem_link`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "still has rows",
			tables:  []string{"account_ecosystem_link"},
		},
		{
			version: 157,
			label:   "00157_video_slice_list",
			setup: func(t *testing.T, db *sql.DB) {
				legacy := seedLegacyPlatformData(t, db)
				workID := legacy.workIDs[0]
				var wsID string
				if err := db.QueryRow(`SELECT workspace_id FROM platform_account WHERE id=$1`, legacy.accountIDs[0]).Scan(&wsID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO work_video_slice
					(workspace_id, work_id, position, start_sec, end_sec, title, hook_text, subtitle_suggestion)
					VALUES ($1,$2,1,0,12,'开场切片','前 3 秒抛痛点','00:00 开场钩子文案')`, wsID, workID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM work_video_slice`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "拒绝回退",
			tables:  []string{"work_video_slice"},
		},
		{
			version: 158,
			label:   "00158_agent_batch_grant",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "abg-owner")
				itemID := uuid.NewString()
				var grantID string
				if err := db.QueryRow(`INSERT INTO agent_batch_grant
					(workspace_id, user_id, action_type, item_ids, item_hashes, manifest_hash, token_hash, max_items, ttl_minutes, expires_at)
					VALUES ($1,$2,'readonly',ARRAY[$3::uuid],ARRAY[$4],$5,$6,5,10,now()+interval '10 minutes') RETURNING id`,
					wsID, ownerID, itemID, "hash-"+itemID, "manifest-f04", "tokenhash-f04").Scan(&grantID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO agent_batch_grant_item_audit
					(grant_id, workspace_id, user_id, item_id, item_hash, action_type, status, error_code, result_digest, attempt)
					VALUES ($1,$2,$3,$4,$5,'readonly','succeeded','','digest-f04',1)`,
					grantID, wsID, ownerID, itemID, "hash-"+itemID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM agent_batch_grant_item_audit`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM agent_batch_grant`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "拒绝破坏性回滚",
			tables:  []string{"agent_batch_grant_item_audit", "agent_batch_grant"},
		},
		{
			version: 159,
			label:   "00159_invite_role_check",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "e17-159-owner")
				if _, err := db.Exec(`INSERT INTO workspace_member (workspace_id, user_id, role, status)
					VALUES ($1,$2,'owner','active')`, wsID, ownerID); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`INSERT INTO workspace_invite
					(workspace_id, code, role, max_uses, used_count, expires_at, created_by_user_id)
					VALUES ($1,$2,'editor',10,0,$3,$4)`,
					wsID, "F04INV-159", time.Now().Add(24*time.Hour), ownerID); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM workspace_invite WHERE code='F04INV-159'`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM workspace_member`); err != nil {
					t.Fatal(err)
				}
			},
			downErr:      "",
			tables:       []string{},
			downDataSafe: true,
		},
		{
			version: 160,
			label:   "00160_agent_grant_summary_action",
			setup: func(t *testing.T, db *sql.DB) {
				wsID := f04Workspace(t, db)
				ownerID := f04User(t, db, "abg160-owner")
				readonlyID := seedAgentGrantRow(t, db, wsID, ownerID, "readonly")
				seedAgentGrantRow(t, db, wsID, ownerID, "summary")
				if _, err := db.Exec(`INSERT INTO agent_batch_grant_item_audit
					(grant_id, workspace_id, user_id, item_id, item_hash, action_type, status, error_code, result_digest, attempt)
					VALUES ($1,$2,$3,$4,$5,'readonly','succeeded','','digest-160',1)`,
					readonlyID, wsID, ownerID, uuid.New(), "hash-160"); err != nil {
					t.Fatal(err)
				}
			},
			cleanup: func(t *testing.T, db *sql.DB) {
				if _, err := db.Exec(`DELETE FROM agent_batch_grant_item_audit`); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(`DELETE FROM agent_batch_grant`); err != nil {
					t.Fatal(err)
				}
			},
			downErr: "拒绝破坏性回滚",
			tables:  []string{},
		},
	}

	for _, sp := range specs {
		sp := sp
		t.Run(sp.label, func(t *testing.T) {
			f04GooseSetup(t)
			db, _ := newToutiaoMigrationTestDB(t)

			if err := goose.UpTo(db, "migrations", int64(sp.version)); err != nil {
				t.Fatalf("Up to %d: %v", sp.version, err)
			}
			sp.setup(t, db)

			// 约束型迁移（downDataSafe）：Down 仅替换 CHECK、不删数据；带数据 Down 允许，
			// 版本回退到上一版后再前滚恢复（00159 邀请角色收紧即属此类）。
			if sp.downDataSafe {
				if err := goose.DownTo(db, "migrations", int64(sp.version-1)); err != nil {
					t.Fatalf("DOWN_WITH_DATA (data-safe): %v", err)
				}
				version, _ := goose.GetDBVersion(db)
				if version != int64(sp.version-1) {
					t.Fatalf("down version: got %d, want %d", version, sp.version-1)
				}
				if err := goose.UpTo(db, "migrations", int64(sp.version)); err != nil {
					t.Fatalf("REUP: %v", err)
				}
				version, _ = goose.GetDBVersion(db)
				if version != int64(sp.version) {
					t.Fatalf("re-up version: got %d, want %d", version, sp.version)
				}
				t.Logf("[F04] MATRIX %s UP=PASS DOWN_WITH_DATA=ALLOWED(data-safe) REUP=PASS", sp.label)
				return
			}

			// 带数据 Down：必须被守卫拒绝，版本不得回退。
			err := goose.DownTo(db, "migrations", int64(sp.version-1))
			if err == nil || !strings.Contains(err.Error(), sp.downErr) {
				t.Fatalf("DOWN_WITH_DATA must be rejected (%q), got %v", sp.downErr, err)
			}
			version, _ := goose.GetDBVersion(db)
			if version < int64(sp.version) {
				t.Fatalf("version rolled back after refused down: %d", version)
			}

			sp.cleanup(t, db)

			// 空表 Down：允许并回退到上一版本，新表必须消失。
			if err := goose.DownTo(db, "migrations", int64(sp.version-1)); err != nil {
				t.Fatalf("DOWN_EMPTY: %v", err)
			}
			version, _ = goose.GetDBVersion(db)
			if version != int64(sp.version-1) {
				t.Fatalf("down version: got %d, want %d", version, sp.version-1)
			}
			for _, tbl := range sp.tables {
				if f04TableExists(t, db, tbl) {
					t.Fatalf("table %s still present after empty down", tbl)
				}
			}

			// 再 Up：可恢复到当前版本。
			if err := goose.UpTo(db, "migrations", int64(sp.version)); err != nil {
				t.Fatalf("REUP: %v", err)
			}
			version, _ = goose.GetDBVersion(db)
			if version != int64(sp.version) {
				t.Fatalf("re-up version: got %d, want %d", version, sp.version)
			}

			t.Logf("[F04] MATRIX %s UP=PASS DOWN_WITH_DATA=REJECTED(%s) DOWN_EMPTY=PASS REUP=PASS",
				sp.label, sp.downErr)
		})
	}
}

// TestF04ConstraintsDrill：CHECK / UNIQUE 约束生效抽查（代表性子集，逐迁移既有专项测试覆盖全量）。
func TestF04ConstraintsDrill(t *testing.T) {
	f04GooseSetup(t)
	db, url := newToutiaoMigrationTestDB(t)
	if err := Migrate(url); err != nil {
		t.Fatalf("fresh up: %v", err)
	}

	wsID := f04Workspace(t, db)
	ownerID := f04User(t, db, "f04-owner")

	// 父行：账号、作品、对话、来源等。
	var accountID string
	if err := db.QueryRow(`INSERT INTO platform_account (id, workspace_id, platform, name, content_format)
		VALUES ($1,$2,'wechat_mp','约束账号','long_article') RETURNING id`, uuid.NewString(), wsID).Scan(&accountID); err != nil {
		t.Fatal(err)
	}
	var workID string
	if err := db.QueryRow(`INSERT INTO work (id, account_id, content_format, title)
		VALUES ($1,$2,'long_article','约束作品') RETURNING id`, uuid.NewString(), accountID).Scan(&workID); err != nil {
		t.Fatal(err)
	}
	var conversationID string
	if err := db.QueryRow(`INSERT INTO agent_conversation (workspace_id, user_id, title)
		VALUES ($1,$2,'约束对话') RETURNING id`, wsID, ownerID).Scan(&conversationID); err != nil {
		t.Fatal(err)
	}

	type f04Check struct {
		label string
		sql   string
		args  []any
	}
	checks := []f04Check{
		// CHECK：枚举/区间越界。
		{"147 provider 非 reddit 拒绝", `INSERT INTO intelligence_source (workspace_id, provider, tier, subreddit, sort_mode)
			VALUES ($1,'x','rss','XSub','hot')`, []any{wsID}},
		{"147 interval_min < 15 拒绝", `INSERT INTO intelligence_source (workspace_id, tier, subreddit, sort_mode, interval_min)
			VALUES ($1,'rss','BadSub','hot',10)`, []any{wsID}},
		{"148 beat position < 1 拒绝", `INSERT INTO work_video_beat (workspace_id, work_id, position, beat_type)
			VALUES ($1,$2,0,'hook')`, []any{wsID, workID}},
		{"148 beat_type 非法拒绝", `INSERT INTO work_video_beat (workspace_id, work_id, position, beat_type)
			VALUES ($1,$2,1,'dance')`, []any{wsID, workID}},
		{"149 permission 非法拒绝", `INSERT INTO agent_conversation_share
			(workspace_id, conversation_id, shared_with_user_id, permission, created_by)
			VALUES ($1,$2,$3,'editor',$4)`, []any{wsID, conversationID, ownerID, ownerID}},
		{"150 completion_rate_bp 越界拒绝", `INSERT INTO metric_snapshot (work_id, captured_at, source, day_offset, completion_rate_bp)
			VALUES ($1, now(), 'manual', 7, 10001)`, []any{workID}},
		{"151 provider 非法拒绝", `INSERT INTO external_data_source (workspace_id, provider, name, created_by)
			VALUES ($1,'unknown_provider','非法来源',$2)`, []any{wsID, ownerID}},
		{"153 platform 非法拒绝", `INSERT INTO layout_template
			(workspace_id, name, platform, blocks, theme, schema_version, created_by)
			VALUES ($1,'非法平台','douyin','[]','{}',1,$2)`, []any{wsID, ownerID}},
		{"154 status 非法拒绝", `INSERT INTO work_conversion
			(workspace_id, source_work_id, target_platform, target_format, matrix_version, prompt_version, input_hash, status, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
			[]any{wsID, workID, "wechat_mp", "script", "matrix-v1", "prompt-v1", "hash-3", "drafting", ownerID}},
		{"155 interval_minutes < 15 拒绝", `INSERT INTO agent_routine_task
			(workspace_id, owner_user_id, name, instruction, interval_minutes)
			VALUES ($1,$2,'间隔过短','只读',10)`, []any{wsID, ownerID}},
		{"157 slice end<=start 拒绝", `INSERT INTO work_video_slice
			(workspace_id, work_id, position, start_sec, end_sec)
			VALUES ($1,$2,1,10,10)`, []any{wsID, workID}},
		{"157 slice start<0 拒绝", `INSERT INTO work_video_slice
			(workspace_id, work_id, position, start_sec, end_sec)
			VALUES ($1,$2,1,-1,10)`, []any{wsID, workID}},
		{"159 invite role=owner 拒绝", `INSERT INTO workspace_invite
			(workspace_id, code, role, max_uses, used_count, expires_at, created_by_user_id)
			VALUES ($1,$2,'owner',10,0,$3,$4)`,
			[]any{wsID, "F04OWNER159", time.Now().Add(24 * time.Hour), ownerID}},
		{"160 grant action=write 非法拒绝", `INSERT INTO agent_batch_grant
			(workspace_id, user_id, action_type, item_ids, item_hashes, manifest_hash, token_hash, max_items, ttl_minutes, expires_at)
			VALUES ($1,$2,'write',ARRAY[$3::uuid],ARRAY[$4],$5,$6,5,10,now()+interval '10 minutes')`,
			[]any{wsID, ownerID, uuid.NewString(), "hash-160-bad", "manifest-160-bad", "tokenhash-160-bad"}},
	}

	rejected := 0
	for _, c := range checks {
		if _, err := db.Exec(c.sql, c.args...); err == nil {
			t.Errorf("约束未生效：%s", c.label)
			continue
		}
		rejected++
	}

	// UNIQUE：先写合法行，再写重复键必须被拒。
	var sourceID string
	if err := db.QueryRow(`INSERT INTO intelligence_source (workspace_id, tier, subreddit, sort_mode, interval_min)
		VALUES ($1,'rss','UniqSub','rising',15) RETURNING id`, wsID).Scan(&sourceID); err != nil {
		t.Fatal(err)
	}
	uniqueChecks := []f04Check{
		{"147 signal external_id 重复拒绝", `INSERT INTO intelligence_signal
			(workspace_id, source_id, external_id, subreddit, canonical_url, title_orig, ingest_tier)
			VALUES ($1,$2,'t3_uniq','UniqSub','https://example.com/t3_uniq','Uniq','rss')`, []any{wsID, sourceID}},
		{"148 beat position 重复拒绝", `INSERT INTO work_video_beat
			(workspace_id, work_id, position, beat_type, chapter_title, origin)
			VALUES ($1,$2,1,'context','重复位置','human')`, []any{wsID, workID}},
		{"157 slice position 重复拒绝", `INSERT INTO work_video_slice
			(workspace_id, work_id, position, start_sec, end_sec)
			VALUES ($1,$2,1,0,10)`, []any{wsID, workID}},
	}
	for _, c := range uniqueChecks {
		if _, err := db.Exec(c.sql, c.args...); err != nil {
			rejected++
			continue
		}
		// 第一行已在前面插入；重复行必须报错。
		if _, err := db.Exec(c.sql, c.args...); err == nil {
			t.Errorf("唯一约束未生效：%s", c.label)
			continue
		}
		rejected++
	}

	// 159 仅收紧邀请角色；成员 owner 写入仍须放行（合法所有者成员不受影响）。
	if _, err := db.Exec(`INSERT INTO workspace_member (workspace_id, user_id, role, status)
		VALUES ($1,$2,'owner','active')`, wsID, ownerID); err != nil {
		t.Errorf("member owner 写入必须保留放行：%v", err)
	}

	// 160 readonly / summary 两类动作放行（正向抽查）；非法动作已在上方 checks 被拒。
	readonly160 := seedAgentGrantRow(t, db, wsID, ownerID, "readonly")
	summary160 := seedAgentGrantRow(t, db, wsID, ownerID, "summary")
	var grant160Count int
	if err := db.QueryRow(`SELECT count(*) FROM agent_batch_grant WHERE id IN ($1,$2)`, readonly160, summary160).Scan(&grant160Count); err != nil {
		t.Fatal(err)
	}
	if grant160Count != 2 {
		t.Fatalf("160 readonly/summary 正向写入计数 = %d, want 2", grant160Count)
	}

	t.Logf("[F04] CONSTRAINTS check_total=%d rejected=%d", len(checks)+len(uniqueChecks), rejected)
}
