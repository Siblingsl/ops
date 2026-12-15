package app

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"

	"ops/internal/platformfmt"
)

// CheckFormats 运行只读对账：按平台形态注册表检查账号方案槽位、选题、每日推荐与作品的
// (platform, format) 合法性。只查询、不修改任何数据。
// D-232：不再比较账号默认形态（默认形态不再约束选题/推荐/作品），也不再有头条特判；
// 读取 content_format 一律使用 COALESCE，避免 00142 允许 NULL 后扫描或比较异常。
func CheckFormats(ctx context.Context, pool *pgxpool.Pool) error {
	// 合法 (platform, format) 组合由注册表 available 平台与 available 形态生成。
	validPairs := []string{}
	for _, p := range platformfmt.AvailablePlatforms() {
		for _, f := range platformfmt.Formats(p.Key, false) {
			validPairs = append(validPairs, p.Key+":"+f.Key)
		}
	}

	printRows := func(title, emptyHint, layout string, query string, args ...any) error {
		fmt.Println("== " + title + " ==")
		rows, err := pool.Query(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		n := 0
		for rows.Next() {
			vals, err := rows.Values()
			if err != nil {
				return err
			}
			args := make([]any, len(vals))
			for i, v := range vals {
				args[i] = v
			}
			fmt.Printf("  "+layout+"\n", args...)
			n++
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if n == 0 {
			fmt.Println("  " + emptyHint)
		}
		return nil
	}

	if err := printRows("运营方案", "全部方案的作品形态均受平台支持",
		"账号 %s（%s）版本 v%d [%s]：方案形态 %s 与平台不匹配 —— 请在运营页调整方案后重新启用",
		`SELECT a.name, a.platform, s.version, s.status, coalesce(s.cadence->>'format','')
		FROM account_strategy s JOIN platform_account a ON a.id=s.account_id
		WHERE s.status <> 'archived' AND coalesce(s.cadence->>'format','') <> ''
		AND NOT ((a.platform || ':' || (s.cadence->>'format')) = ANY($1::text[]))
		ORDER BY a.name, s.version`, validPairs); err != nil {
		return err
	}

	if err := printRows("内容大纲槽位", "全部槽位形态均受平台支持",
		"账号 %s 槽位 %s [%s]：形态 %s 不受平台支持 —— 采用会被拦截，请重新启用方案重建大纲",
		`SELECT a.name, to_char(sl.date,'YYYY-MM-DD'), sl.status, sl.format
		FROM account_plan_slot sl JOIN platform_account a ON a.id=sl.account_id
		WHERE sl.format <> ''
		AND NOT ((a.platform || ':' || sl.format) = ANY($1::text[]))
		ORDER BY sl.date LIMIT 50`, validPairs); err != nil {
		return err
	}

	if err := printRows("选题", "全部选题形态均受平台支持",
		"账号 %s 选题「%s」[%s]：预计形态 %s 不受平台支持 —— 开写会被拦截，请编辑选题卡或放弃",
		`SELECT a.name, t.title, t.status, t.format
		FROM topic t JOIN platform_account a ON a.id=t.account_id
		WHERE t.deleted_at IS NULL AND coalesce(t.format,'') <> ''
		AND NOT ((a.platform || ':' || t.format) = ANY($1::text[]))
		ORDER BY t.status, t.created_at DESC LIMIT 50`, validPairs); err != nil {
		return err
	}

	if err := printRows("每日推荐", "全部推荐条目形态均受平台支持",
		"账号 %s 推荐 %s v%d：有 %d 条形态不受平台支持的条目 —— 采用/开写会被拦截，请换一个或重新生成",
		`SELECT a.name, to_char(d.date,'YYYY-MM-DD'), d.version,
		(SELECT count(*) FROM jsonb_array_elements(d.items) it WHERE coalesce(it->>'format','') <> ''
		AND NOT ((a.platform || ':' || (it->>'format')) = ANY($1::text[])))
		FROM daily_recommendation d JOIN platform_account a ON a.id=d.account_id
		WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(d.items) it WHERE coalesce(it->>'format','') <> ''
		AND NOT ((a.platform || ':' || (it->>'format')) = ANY($1::text[])))
		ORDER BY d.date DESC LIMIT 20`, validPairs); err != nil {
		return err
	}

	if err := printRows("历史作品（仅提示，按快照保留可访问）", "没有需要提示的历史形态问题",
		"账号 %s：%d 篇历史作品形态（%s–%s）不受平台支持",
		`SELECT a.name, count(*), min(coalesce(w.content_format,'')), max(coalesce(w.content_format,''))
		FROM work w JOIN platform_account a ON a.id=w.account_id
		WHERE w.deleted_at IS NULL
		AND NOT ((a.platform || ':' || coalesce(w.content_format,'')) = ANY($1::text[]))
		GROUP BY a.name ORDER BY a.name`, validPairs); err != nil {
		return err
	}

	fmt.Println("对账完成：以上为只读报告，未修改任何数据。")
	return nil
}
