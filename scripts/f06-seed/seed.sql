-- F-06 / UF-06-2：RC-21 口径隔离库种子数据（ops_rc21_f06）。
--
-- 幂等：标记账号「F06 公众号」已存在时直接跳过，不重复造数。
-- 前置：先以 OPS_SYSTEM_ADMIN_PASSWORD 启动一次 serve，确保永久超管行已创建；
-- 本脚本只在该工作区内补账号 / 作品 / 段落 / 事件，不触碰 ops 主库。
--
-- 规模对齐 RC-21：目标 1,080 作品 / 4,290 段落 / 11,397 事件；
-- 实际落库数以执行后 COUNT 为准并记录到证据 README。

DO $$
DECLARE
    v_admin      uuid;
    v_ws         uuid;
    v_acc_wechat uuid;
    v_acc_xhs    uuid;
BEGIN
    SELECT id INTO v_admin
    FROM app_user
    WHERE is_system_admin = true
    ORDER BY created_at
    LIMIT 1;

    IF v_admin IS NULL THEN
        RAISE EXCEPTION '未找到永久超管：请先设置 OPS_SYSTEM_ADMIN_PASSWORD 启动一次 serve，再执行本种子脚本';
    END IF;

    IF EXISTS (SELECT 1 FROM platform_account WHERE name = 'F06 公众号') THEN
        RAISE NOTICE 'F06 种子数据已存在，跳过插入';
        RETURN;
    END IF;

    -- 挂到永久超管已有的工作区（EnsurePermanentAdmin 启动时创建）；成员缺失则补 owner
    SELECT id INTO v_ws
    FROM workspace
    WHERE created_by_user_id = v_admin
    ORDER BY created_at
    LIMIT 1;

    IF v_ws IS NULL THEN
        INSERT INTO workspace (name, created_by_user_id)
        VALUES ('F06 性能基线工作区', v_admin)
        RETURNING id INTO v_ws;
    END IF;

    INSERT INTO workspace_member (workspace_id, user_id, role, status)
    VALUES (v_ws, v_admin, 'owner', 'active')
    ON CONFLICT (workspace_id, user_id) DO NOTHING;

    -- 两个隔离账号：公众号长图文 + 小红书图文笔记
    INSERT INTO platform_account (workspace_id, platform, name, content_format, status)
    VALUES (v_ws, 'wechat_mp', 'F06 公众号', 'long_article', 'active')
    RETURNING id INTO v_acc_wechat;

    INSERT INTO platform_account (workspace_id, platform, name, content_format, status)
    VALUES (v_ws, 'xhs', 'F06 小红书', 'image_note', 'active')
    RETURNING id INTO v_acc_xhs;

    -- 作品：两账号各 540，合计 1,080；状态三分布
    INSERT INTO work (
        account_id, content_format, status, title, summary, viewpoint,
        created_by, format_family, revision
    )
    SELECT a.id,
           CASE WHEN a.platform = 'wechat_mp' THEN 'long_article' ELSE 'image_note' END,
           (ARRAY['drafting', 'ready', 'published'])[1 + (gs.n % 3)],
           'F06 作品 ' || gs.n,
           'F06 摘要：本地性能基线种子内容。',
           'F06 观点：种子内容仅用于压测。',
           v_admin,
           CASE WHEN a.platform = 'wechat_mp' THEN 'article' ELSE 'note' END,
           1
    FROM platform_account a
    CROSS JOIN generate_series(1, 540) AS gs(n)
    WHERE a.id IN (v_acc_wechat, v_acc_xhs);

    -- 段落：每篇 4 段（RC-21 口径 4 公众号 / 3 小红书；此处取 4 统一口径，实际数以 COUNT 为准）
    INSERT INTO work_section (work_id, position, heading, key_point, content_md, origin, revision)
    SELECT w.id, gs2.n, 'F06 段标题 ' || gs2.n, 'F06 要点', 'F06 正文内容（种子）', 'human', 1
    FROM work w
    CROSS JOIN generate_series(1, 4) AS gs2(n);

    -- 事件 1：审计日志 4,000 条（均匀挂到首篇作品）
    INSERT INTO audit_log (actor_id, action, target_type, target_id, result, detail, workspace_id, visibility)
    SELECT v_admin, 'seed_event', 'work', w.id::text, 'ok', '{}'::jsonb, v_ws, 'workspace'
    FROM (SELECT id FROM work ORDER BY id LIMIT 1) w
    CROSS JOIN generate_series(1, 4000) AS gs(n);

    -- 事件 2：AI 调用 4,000 条（挂到首篇作品）
    INSERT INTO ai_call (
        account_id, work_id, task_type, provider, model, template_version,
        context_refs, prompt_tokens, completion_tokens, latency_ms, status,
        created_at, workspace_id
    )
    SELECT w.account_id, w.id, 'draft', 'mock', 'mock-local', 1,
           '{}'::jsonb, 120, 240, 20 + (gs.n % 40), 'ok',
           now() - (gs.n || ' minutes')::interval, v_ws
    FROM (SELECT id, account_id FROM work ORDER BY id LIMIT 1) w
    CROSS JOIN generate_series(1, 4000) AS gs(n);

    -- 事件 3：通知 1,072 条
    INSERT INTO notification (workspace_id, user_id, kind, title, body, link)
    SELECT v_ws, v_admin, 'mention', 'F06 通知 ' || gs.n, '种子通知正文。', ''
    FROM generate_series(1, 1072) AS gs(n);

    -- 事件 4：复盘报告 60 份（挂首篇作品）
    INSERT INTO review_report (account_id, work_ids, content, adopted, created_at, origin)
    SELECT w.account_id, ARRAY[w.id], '{}'::jsonb, '{}'::integer[], now(), 'manual'
    FROM (SELECT id, account_id FROM work ORDER BY id LIMIT 1) w
    CROSS JOIN generate_series(1, 60) AS gs(n);

    -- 事件 5：指标快照 1,050 条（每篇作品一条，避开 (work_id, source, day_offset) 唯一约束）
    INSERT INTO metric_snapshot (
        work_id, captured_at, reads, likes, wows, favorites, comments, shares,
        follows_gained, note, source, revision, impressions, read_unit,
        share_unit, quality_state
    )
    SELECT w.id, now() - (gs.n || ' minutes')::interval,
           100 + (gs.n % 500), 10 + (gs.n % 80), 0, 5 + (gs.n % 30), 2 + (gs.n % 20), 1 + (gs.n % 10),
           3 + (gs.n % 15), '种子快照', 'manual', 1, 1000 + (gs.n % 900), 'unknown', 'unknown', 'approved'
    FROM (SELECT id FROM work ORDER BY id LIMIT 1050) w
    CROSS JOIN generate_series(1, 1) AS gs(n);

    -- 事件 6：账号日指标 360 条（两账号各 180 天，(account_id, date, source) 主键不冲突）
    INSERT INTO account_metric_daily (
        account_id, date, source, new_follow, cumulate, updated_at, metric_meta, evidence
    )
    SELECT a.id, current_date - (gs.n || ' days')::interval, 'manual',
           5 + (gs.n % 20), 500 + (gs.n % 400), now(), '{}'::jsonb, '{}'::jsonb
    FROM platform_account a
    CROSS JOIN generate_series(1, 180) AS gs(n)
    WHERE a.id IN (v_acc_wechat, v_acc_xhs);
END $$;

-- F-06 补充：为 dev mock 模型写入「工具自检可用」记录（仅隔离 dev 库；不改产品默认值、不改生产开关）。
-- SeedDevModel 只写 model_provider / model_route，不写 model_capability；agentModels 要求
-- capability.tools_ok=true 才把模型列为可用，否则对话 422 agent_model_unsupported。
-- 本块幂等：对超管工作区下已存在的 server provider 补 mock-writer 能力记录，并显式补齐 agent_chat 路由。
-- 前置：先以 OPS_DEV=1 启动一次 serve，由 SeedDevModel 写出 provider/route；provider 缺失时跳过并 NOTICE。
DO $$
DECLARE
    v_admin    uuid;
    v_ws       uuid;
    v_provider uuid;
    v_revision bigint;
BEGIN
    SELECT id INTO v_admin
    FROM app_user
    WHERE is_system_admin = true
    ORDER BY created_at
    LIMIT 1;

    IF v_admin IS NULL THEN
        RAISE EXCEPTION '未找到永久超管：请先设置 OPS_SYSTEM_ADMIN_PASSWORD 启动一次 serve';
    END IF;

    SELECT id INTO v_ws
    FROM workspace
    WHERE created_by_user_id = v_admin
    ORDER BY created_at
    LIMIT 1;

    IF v_ws IS NULL THEN
        RAISE NOTICE '未找到超管工作区，跳过 mock 模型能力种子';
        RETURN;
    END IF;

    SELECT id, desktop_config_revision INTO v_provider, v_revision
    FROM model_provider
    WHERE workspace_id = v_ws AND execution_location = 'server' AND status = 'active'
    ORDER BY created_at
    LIMIT 1;

    IF v_provider IS NULL THEN
        RAISE NOTICE '未找到 dev mock provider（需先 OPS_DEV=1 启动一次 serve），跳过 capability 种子';
        RETURN;
    END IF;

    INSERT INTO model_capability (provider_id, model, workspace_id, tools_ok, vision_ok, detail, tested_at, config_revision)
    VALUES (v_provider, 'mock-writer', v_ws, true, true,
            '{"text_ok":true,"json_ok":true,"tools_ok":true,"vision_ok":true,"note":"F06 隔离 dev mock 基线种子；不代表真实模型通过自检"}'::jsonb,
            now(), v_revision)
    ON CONFLICT (provider_id, model) DO UPDATE SET
        tools_ok = excluded.tools_ok,
        vision_ok = excluded.vision_ok,
        detail = excluded.detail,
        tested_at = excluded.tested_at,
        config_revision = excluded.config_revision;

    INSERT INTO model_route (workspace_id, task_type, provider_id, model)
    VALUES (v_ws, 'agent_chat', v_provider, 'mock-writer')
    ON CONFLICT (workspace_id, task_type) DO NOTHING;
END $$;
