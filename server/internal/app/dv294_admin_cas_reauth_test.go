package app

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// DV2-94：系统管理的成员变更 PATCH（授/撤超管、禁用/启用）必须近期密码再验证；
// 带 updated_at 时做乐观锁，旧版本返回 409，不覆盖他人刚做的改动。
func TestDV294AdminPatchReauthAndCAS(t *testing.T) {
	ctx := context.Background()
	st, body := env.do("POST", "/api/v1/auth/login", map[string]string{"username": "skyeder", "password": testAdminPassword})
	if st != 200 {
		t.Fatalf("login permanent admin: %d %s", st, body)
	}
	var adminMe struct {
		CSRF string `json:"csrf_token"`
	}
	env.mustJSON(t, "GET", "/api/v1/auth/me", nil, &adminMe)
	env.csrf = adminMe.CSRF
	t.Cleanup(func() {
		st, body := env.do("POST", "/api/v1/auth/login", map[string]string{"username": "owner", "password": testPassword})
		if st != 200 {
			t.Fatalf("restore owner session: %d %s", st, body)
		}
		var ownerMe struct {
			CSRF string `json:"csrf_token"`
		}
		env.mustJSON(t, "GET", "/api/v1/auth/me", nil, &ownerMe)
		env.csrf = ownerMe.CSRF
	})
	username := fmt.Sprintf("dv294-target-%d", time.Now().UnixNano())
	var targetID uuid.UUID
	if err := env.srv.db.QueryRow(ctx, `INSERT INTO app_user (username, password_hash) VALUES ($1,'x') RETURNING id`, username).Scan(&targetID); err != nil {
		t.Fatalf("insert target user: %v", err)
	}
	t.Cleanup(func() { _, _ = env.srv.db.Exec(ctx, `DELETE FROM app_user WHERE id=$1`, targetID) })

	type adminUser struct {
		ID         string     `json:"id"`
		Username   string     `json:"username"`
		UpdatedAt  time.Time  `json:"updated_at"`
		DisabledAt *time.Time `json:"disabled_at"`
	}
	readTarget := func(t *testing.T) adminUser {
		t.Helper()
		var users []adminUser
		env.mustJSON(t, "GET", "/api/v1/admin/users", nil, &users)
		for _, u := range users {
			if u.ID == targetID.String() {
				if u.UpdatedAt.IsZero() {
					t.Fatal("admin users response missing updated_at")
				}
				return u
			}
		}
		t.Fatalf("target %s not in admin users", targetID)
		return adminUser{}
	}
	base := readTarget(t).UpdatedAt

	// 未做密码再验证：敏感操作被拒，状态不变。
	if _, err := env.srv.db.Exec(ctx, `UPDATE session SET reauth_until=NULL`); err != nil {
		t.Fatalf("clear reauth: %v", err)
	}
	denied := env.expectErr(t, "PATCH", "/api/v1/admin/users/"+targetID.String(), map[string]any{
		"disabled": true, "updated_at": base,
	}, "reauth_required")
	if !strings.Contains(denied.Error.Message, "请先输入登录密码确认") {
		t.Fatalf("reauth message = %q", denied.Error.Message)
	}
	var disabledAt *time.Time
	if err := env.srv.db.QueryRow(ctx, `SELECT disabled_at FROM app_user WHERE id=$1`, targetID).Scan(&disabledAt); err != nil {
		t.Fatalf("read disabled_at: %v", err)
	}
	if disabledAt != nil {
		t.Fatal("user disabled without reauth")
	}

	env.mustJSON(t, "POST", "/api/v1/auth/reauth", map[string]string{"password": testAdminPassword}, nil)

	// 正常路径：带当前 updated_at 禁用成功。
	env.mustJSON(t, "PATCH", "/api/v1/admin/users/"+targetID.String(), map[string]any{
		"disabled": true, "updated_at": base,
	}, nil)
	afterDisable := readTarget(t)
	if afterDisable.DisabledAt == nil {
		t.Fatal("disable did not take effect")
	}

	// 并发语义：另一个管理员仍用旧 updated_at 启用，必须 409 且状态不变。
	conflict := env.expectErr(t, "PATCH", "/api/v1/admin/users/"+targetID.String(), map[string]any{
		"disabled": false, "updated_at": base,
	}, "version_conflict")
	if !strings.Contains(conflict.Error.Message, "该成员状态已被他人修改，请刷新后重试") {
		t.Fatalf("conflict message = %q", conflict.Error.Message)
	}
	if again := readTarget(t); again.DisabledAt == nil {
		t.Fatal("stale patch re-enabled the user")
	}

	// 刷新拿到新版本后，启用与角色切换都能正常完成。
	env.mustJSON(t, "PATCH", "/api/v1/admin/users/"+targetID.String(), map[string]any{
		"disabled": false, "updated_at": afterDisable.UpdatedAt,
	}, nil)
	granted := readTarget(t)
	env.mustJSON(t, "PATCH", "/api/v1/admin/users/"+targetID.String(), map[string]any{
		"is_system_admin": true, "updated_at": granted.UpdatedAt,
	}, nil)
	var isAdmin bool
	if err := env.srv.db.QueryRow(ctx, `SELECT is_system_admin FROM app_user WHERE id=$1`, targetID).Scan(&isAdmin); err != nil {
		t.Fatalf("read is_system_admin: %v", err)
	}
	if !isAdmin {
		t.Fatal("grant super admin did not take effect")
	}
	revoked := readTarget(t)
	env.mustJSON(t, "PATCH", "/api/v1/admin/users/"+targetID.String(), map[string]any{
		"is_system_admin": false, "updated_at": revoked.UpdatedAt,
	}, nil)

	// 兼容：不带 updated_at 的旧调用（含智能体工具）仍可直接覆盖。
	env.mustJSON(t, "PATCH", "/api/v1/admin/users/"+targetID.String(), map[string]any{"disabled": true}, nil)
	env.mustJSON(t, "PATCH", "/api/v1/admin/users/"+targetID.String(), map[string]any{"disabled": false}, nil)
}
