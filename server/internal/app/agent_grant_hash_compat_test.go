package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// W23 B-11（RC-21 切片）：跨版本存量未消费授权行 item_hash 兼容评估。
//
// 背景：W22 在 agentGrantWorkHash 规范公式中追加 SectionCount / BodyChars；旧版本创建、
// 尚未消费的 grant 行按旧公式落 item_hash。本文件锁定 fail-closed 行为：
//   - 旧公式哈希在新公式 canonical 复核下必然 mismatch → 409 grant_manifest_mismatch；
//   - 不接受双公式兼容（会放宽 canonical 绑定）；不回填、不改旧数据；
//   - 逐项审计落库，记录授权行内既有哈希，不重写；token 明文不落审计。
//
// 结论：生产代码无需变更；以下回归测试锁定该行为，防止后续改动误开兼容旁路。

// legacyGrantWorkHashV1 复刻 W22 之前的旧规范公式（不含 SectionCount / BodyChars），
// 仅用于在测试内构造"旧版本创建的存量授权行"，与生产代码解耦。
func legacyGrantWorkHashV1(workspaceID uuid.UUID, w *agentGrantWorkSummary) string {
	raw := strings.Join([]string{
		workspaceID.String(), w.WorkID.String(), w.Title, w.ContentFormat, w.FormatFamily,
		w.Status, strconv.Itoa(w.Revision), w.UpdatedAt.UTC().Format(time.RFC3339Nano), w.AccountName,
	}, "|")
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// TestAgentGrantLegacyStoredHashRejectedOnApply：模拟升级前由旧版本创建、尚未消费的授权行：
// 库内 item_hash 为旧公式值；升级后 apply 必须 fail-closed（mismatch），不得按旧公式放行。
func TestAgentGrantLegacyStoredHashRejectedOnApply(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	// 两段正文：段落数 / 字符数非零，避免旧公式与新公式在零值上混淆。
	workID := seedGrantWorkWithSections(t, []string{"第一段内容", "第二段更长的内容"})
	items := []map[string]string{{"item_id": workID.String(), "item_hash": ""}}

	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST",
		"/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	if create.status != http.StatusOK {
		t.Fatalf("create grant = %d %s", create.status, create.body)
	}
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	if err := json.Unmarshal(create.body, &view); err != nil {
		t.Fatalf("decode grant view: %v", err)
	}

	// 读取当前本地库摘要，分别按新旧公式计算哈希。
	ctx := context.Background()
	summary, err := env.srv.lookupAgentGrantWork(ctx, owner.WorkspaceID, workID)
	if err != nil {
		t.Fatal(err)
	}
	currentHash := agentGrantWorkHash(owner.WorkspaceID, summary)
	legacyHash := legacyGrantWorkHashV1(owner.WorkspaceID, summary)
	if currentHash == legacyHash {
		t.Fatal("新旧公式哈希不应相同（公式结构必须可区分）")
	}

	// 将库内哈希替换为旧公式值，模拟旧版本存量行；manifest 不参与 apply 复核。
	if _, err := env.srv.db.Exec(ctx,
		`UPDATE agent_batch_grant SET item_hashes=array_replace(item_hashes, $2, $3) WHERE id=$1`,
		view.ID, view.Items[0].ItemHash, legacyHash); err != nil {
		t.Fatal(err)
	}

	// apply 携带旧公式哈希：请求哈希与库内哈希一致，但 canonical 复核按新公式计算 → mismatch。
	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": legacyHash},
		map[string]string{"id": view.ID.String(), "itemId": workID.String()})
	assertShareErr(t, apply, "grant_manifest_mismatch")

	// 逐项审计：仅 failed 记录，error_code=grant_manifest_mismatch；不得出现 succeeded。
	var failed, succeeded int
	if err := env.srv.db.QueryRow(ctx,
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='failed' AND error_code='grant_manifest_mismatch'`,
		view.ID, workID).Scan(&failed); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.db.QueryRow(ctx,
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='succeeded'`,
		view.ID, workID).Scan(&succeeded); err != nil {
		t.Fatal(err)
	}
	if failed != 1 || succeeded != 0 {
		t.Fatalf("legacy 行审计 failed=%d succeeded=%d, want 1/0（不得按旧公式放行）", failed, succeeded)
	}

	// 审计记录的 item_hash 必须是授权行内既有哈希（旧公式值），不被重写为新公式值。
	var auditHash string
	if err := env.srv.db.QueryRow(ctx,
		`SELECT item_hash FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='failed'`,
		view.ID, workID).Scan(&auditHash); err != nil {
		t.Fatal(err)
	}
	if auditHash != legacyHash {
		t.Fatalf("审计 item_hash = %q, want 授权行既有哈希 %q", auditHash, legacyHash)
	}

	// 失败项不消费授权：未标记 consumed_at。
	var consumedAt *time.Time
	if err := env.srv.db.QueryRow(ctx,
		`SELECT consumed_at FROM agent_batch_grant WHERE id=$1`, view.ID).Scan(&consumedAt); err != nil {
		t.Fatal(err)
	}
	if consumedAt != nil {
		t.Fatal("存在失败项时授权不得标记消费完毕")
	}

	// 正向对照：对同一未改动作品重新发起授权，apply 成功 → 拒绝是公式驱动，不是查询链路失效。
	refresh := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST",
		"/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly,
			[]map[string]string{{"item_id": workID.String(), "item_hash": ""}}), nil)
	if refresh.status != http.StatusOK {
		t.Fatalf("refresh grant = %d %s", refresh.status, refresh.body)
	}
	var refreshed struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	_ = json.Unmarshal(refresh.body, &refreshed)
	reapply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": refreshed.Token, "item_hash": refreshed.Items[0].ItemHash},
		map[string]string{"id": refreshed.ID.String(), "itemId": workID.String()})
	if reapply.status != http.StatusOK {
		t.Fatalf("refresh 授权 apply = %d %s, want 200（canonical 复核正常）", reapply.status, reapply.body)
	}
}

// TestAgentGrantHashCanonicalBindsSectionAndBody：新规范公式确定性锁定；段落数 / 字符数绑定进哈希；
// 旧公式值在新 canonical 复核下不被接受（公式不可互通）。
func TestAgentGrantHashCanonicalBindsSectionAndBody(t *testing.T) {
	ws := uuid.New()
	base := &agentGrantWorkSummary{
		WorkID: uuid.New(), Title: "标题", ContentFormat: "long_article", FormatFamily: "article",
		Status: "drafting", AccountName: "账号", Revision: 1, UpdatedAt: time.Now().UTC(),
		SectionCount: 2, BodyChars: 13,
	}

	h1 := agentGrantWorkHash(ws, base)
	if h1 != agentGrantWorkHash(ws, base) {
		t.Fatal("同一摘要重复计算哈希必须稳定一致")
	}

	// 段落数 / 字符数任一变化 → 哈希失效。
	secChanged := *base
	secChanged.SectionCount = 3
	if agentGrantWorkHash(ws, &secChanged) == h1 {
		t.Fatal("段落数变化必须使规范哈希失效")
	}
	bodyChanged := *base
	bodyChanged.BodyChars = 99
	if agentGrantWorkHash(ws, &bodyChanged) == h1 {
		t.Fatal("正文字符数变化必须使规范哈希失效")
	}

	// 旧公式（不含两段统计）对同一摘要计算的值，不等于新 canonical 哈希。
	if legacyGrantWorkHashV1(ws, base) == h1 {
		t.Fatal("旧公式哈希不得满足新 canonical 校验（不得双公式放行）")
	}

	// 零值摘要：旧公式同样不可伪装成新 canonical 值。
	zero := &agentGrantWorkSummary{
		WorkID: base.WorkID, Title: "标题", ContentFormat: "long_article",
		Status: "drafting", AccountName: "账号", Revision: 1, UpdatedAt: base.UpdatedAt,
	}
	if legacyGrantWorkHashV1(ws, zero) == agentGrantWorkHash(ws, zero) {
		t.Fatal("零值摘要下新旧公式哈希仍须可区分")
	}
}
