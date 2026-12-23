package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// B-11 / UB-11-1～UB-11-2（D-237 第二阶段，D-250 批准）：用户显式勾选清单 + 一次性授权 + 逐项审计。
// 红线（D-250 Q1–Q8）：
//   - 首批仅只读动作（查询 / 汇总 / 建议生成）；不含批量草稿入库 / 写入；写入类未获二次批准前不放开；
//   - 不存「全部对象」表达，item_ids 不得为空或覆盖工作区全量；拒绝空清单 / 全量语义 / 重复项；
//   - token 只存哈希，不落明文、不写日志、不回显；
//   - 每个请求只针对清单内单项，不接受数组 / 批量参数；不提供整份清单执行接口；
//   - 每项独立校验、独立审计、独立重试，不得扩批；外部平台发布 / 外部写入永不允许无人值守；
//   - 智能体工具目录不新增任何批量执行工具；授权只由用户侧清单与授权接口发起。
//
// 本切片是最小合规后端：apply 仅落只读结果摘要与逐项审计，不调用任何业务写入 / 外部发布链路；
// 后续真实只读动作接线须沿用本文件白名单与守卫，不得放开写入类动作。

const agentGrantFeatureFlag = "agent_batch_grant"

// agentGrantMaxItems 单次授权项数上限（D-250 Q3：≤20）。
const agentGrantMaxItems = 20

// agentGrantMaxAttempts 单项失败重试上限（与 B-10 同口径：≤5）。
const agentGrantMaxAttempts = 5

// agentGrantTTL 授权有效期（D-250 Q3：≤15 分钟）。
const agentGrantTTL = 15 * time.Minute

// agentGrantActionReadonly 首批允许的动作类型之一：只读查询。
const agentGrantActionReadonly = "readonly"

// agentGrantActionSummary 首批允许的动作类型之一：本地确定性汇总。
// 仅从本地库（work / platform_account / work_section，工作区隔离、deleted_at IS NULL）
// 计算稳定摘要；不调用模型、不联网、不写业务表、不读取其他工作区数据。
const agentGrantActionSummary = "summary"

// agentGrantReservedAllFields 是「全选 / 全部」语义的保留字段名；请求一旦携带即拒绝。
var agentGrantReservedAllFields = map[string]bool{
	"all":         true,
	"include_all": true,
	"scope_all":   true,
	"select_all":  true,
}

// agentGrantEnabled 判定批量授权功能是否开放。DB 特性表未登记前默认关；进程 env 显式列出同样生效（单测兼容）。
func agentGrantEnabled(ctx context.Context) bool {
	if s := runtimeGatesServer.Load(); s != nil && s.agentWorkbenchFeatures(ctx)[agentGrantFeatureFlag] {
		return true
	}
	for _, name := range strings.Split(os.Getenv(agentWorkbenchFeatureEnv), ",") {
		if strings.TrimSpace(name) == agentGrantFeatureFlag {
			return true
		}
	}
	return false
}

func requireAgentGrantFeature(ctx context.Context) error {
	if agentGrantEnabled(ctx) {
		return nil
	}
	return apiErr(409, "agent_feature_unavailable", "批量授权功能尚未开放")
}

type agentGrantItemInput struct {
	ItemID   string `json:"item_id"`
	ItemHash string `json:"item_hash"`
}

type agentGrantCreateInput struct {
	ActionType string               `json:"action_type"`
	Items      []agentGrantItemInput `json:"items"`
	// 保留字段：出现任意全量语义字段即拒绝（decode 不报错，由校验层拦截）。
	IncludeAll *bool  `json:"include_all"`
	All        *bool  `json:"all"`
	ScopeAll   *bool  `json:"scope_all"`
	SelectAll  *bool  `json:"select_all"`
}

type agentGrantItemView struct {
	ItemID   uuid.UUID `json:"item_id"`
	ItemHash string    `json:"item_hash"`
}

type agentGrantView struct {
	ID           uuid.UUID          `json:"id"`
	WorkspaceID  uuid.UUID          `json:"-"`
	UserID       uuid.UUID          `json:"-"`
	ActionType   string             `json:"action_type"`
	Items        []agentGrantItemView `json:"items"`
	ManifestHash string             `json:"manifest_hash"`
	MaxItems     int                `json:"max_items"`
	TTLMinutes   int                `json:"ttl_minutes"`
	ExpiresAt    time.Time          `json:"expires_at"`
	CreatedAt    time.Time          `json:"created_at"`
	// Token 仅在创建响应一次性返回；库内只存 token_hash，任何日志 / 审计 / 历史都不落明文。
	Token string `json:"token,omitempty"`
}

type agentGrantApplyInput struct {
	Token    string `json:"token"`
	ItemHash string `json:"item_hash"`
}

// registerAgentGrantRoutes 由 server.go 鉴权分组接入；与既有 registerAgentRoutineRoutes 同构。
func (s *Server) registerAgentGrantRoutes(r chi.Router) {
	r.Post("/agent/grants", s.h(s.postAgentGrantCreate))
	r.Post("/agent/grants/{id}/revoke", s.h(s.postAgentGrantRevoke))
	r.Post("/agent/grants/{id}/items/{itemId}/apply", s.h(s.postAgentGrantApply))
}

// agentGrantAllowedAction 判定动作类型是否在首批只读白名单内（只读查询 / 本地确定性汇总）。
// 写入类 / 外部动作 / 建议生成 / 模型调用一律不在白名单。
func agentGrantAllowedAction(actionType string) bool {
	return actionType == agentGrantActionReadonly || actionType == agentGrantActionSummary
}

// agentGrantWorkSummary 是授权只读链路从本地库取到的作品摘要（不调用外部 / 模型 / 发布）。
type agentGrantWorkSummary struct {
	WorkID        uuid.UUID
	Title         string
	ContentFormat string
	FormatFamily  string
	Status        string
	AccountName   string
	Revision      int
	UpdatedAt     time.Time
	SectionCount  int
	BodyChars     int
}

// agentGrantResultSummary 是单项 apply 成功后回给前端的只读摘要投影。
// summary 动作额外带 action_type / summary_text / section_count / body_chars；
// omitempty 保证旧 readonly 客户端响应结构保持兼容。
type agentGrantResultSummary struct {
	WorkID        string    `json:"work_id"`
	Title         string    `json:"title"`
	ContentFormat string    `json:"content_format"`
	FormatFamily  string    `json:"format_family"`
	Status        string    `json:"status"`
	AccountName   string    `json:"account_name"`
	Revision      int       `json:"revision"`
	UpdatedAt     time.Time `json:"updated_at"`
	ActionType    string    `json:"action_type,omitempty"`
	SummaryText   string    `json:"summary_text,omitempty"`
	SectionCount  int       `json:"section_count,omitempty"`
	BodyChars     int       `json:"body_chars,omitempty"`
}

// lookupAgentGrantWork 按工作区 + item_id 做本地只读查询；不存在 / 已删除 / 跨工作区一律 404，
// 不泄露对象存在性。本函数不写业务表、不发起任何外部网络 / 平台 / 模型调用。
// 段落数与正文字符数均来自本工作区作品的 work_section（content_md），聚合口径固定、结果可重复。
func (s *Server) lookupAgentGrantWork(ctx context.Context, workspaceID, workID uuid.UUID) (*agentGrantWorkSummary, error) {
	var w agentGrantWorkSummary
	err := s.db.QueryRow(ctx,
		`SELECT w.id, w.title, w.content_format, coalesce(w.format_family,''), w.status,
		        coalesce(a.name,''), w.revision, w.updated_at,
		        (SELECT count(*) FROM work_section s WHERE s.work_id=w.id),
		        coalesce((SELECT sum(char_length(s.content_md)) FROM work_section s WHERE s.work_id=w.id), 0)
		   FROM work w JOIN platform_account a ON a.id=w.account_id
		  WHERE w.id=$1 AND a.workspace_id=$2 AND w.deleted_at IS NULL`,
		workID, workspaceID).Scan(&w.WorkID, &w.Title, &w.ContentFormat, &w.FormatFamily, &w.Status, &w.AccountName, &w.Revision, &w.UpdatedAt, &w.SectionCount, &w.BodyChars)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apiErr(404, "grant_item_not_found", "授权对象不存在或不可见")
	}
	if err != nil {
		return nil, err
	}
	return &w, nil
}

// agentGrantWorkHash 计算绑定真实对象状态的规范哈希：标题 / 形态 / 形态族 / 状态 / 版本号 /
// 更新时间 / 所属账号名 / 段落数 / 正文字符数任一变化即哈希失效（grant_manifest_mismatch）。
func agentGrantWorkHash(workspaceID uuid.UUID, w *agentGrantWorkSummary) string {
	raw := strings.Join([]string{
		workspaceID.String(), w.WorkID.String(), w.Title, w.ContentFormat, w.FormatFamily,
		w.Status, strconv.Itoa(w.Revision), w.UpdatedAt.UTC().Format(time.RFC3339Nano), w.AccountName,
		strconv.Itoa(w.SectionCount), strconv.Itoa(w.BodyChars),
	}, "|")
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// agentGrantSummaryText 按固定顺序拼装本地确定性汇总文本；仅使用本地库已读到的字段，
// 不调用模型 / 不联网 / 不生成建议。同一对象重复计算结果稳定一致。
func agentGrantSummaryText(w *agentGrantWorkSummary) string {
	format := w.FormatFamily
	if format == "" {
		format = w.ContentFormat
	}
	return strings.Join([]string{
		"标题：" + w.Title,
		"账号：" + w.AccountName,
		"形态：" + format,
		"状态：" + w.Status,
		"版本：v" + strconv.Itoa(w.Revision),
		"段落数：" + strconv.Itoa(w.SectionCount),
		"正文字符数：" + strconv.Itoa(w.BodyChars),
	}, "；")
}

// agentGrantManifestHash 计算清单绑定哈希：
// SHA-256(workspace_id | user_id | action_type | 排序后的 item_id:item_hash ...)。
// 清单增删、项哈希变化即失效。
func agentGrantManifestHash(workspaceID, userID uuid.UUID, actionType string, pairs []agentGrantItemView) string {
	sorted := make([]string, len(pairs))
	for i, p := range pairs {
		sorted[i] = p.ItemID.String() + ":" + p.ItemHash
	}
	sort.Strings(sorted)
	raw := strings.Join([]string{workspaceID.String(), userID.String(), actionType, strings.Join(sorted, "|")}, "|")
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// agentGrantIssueToken 生成一次性 token 与其哈希；明文只在本次响应返回，不入库、不记日志。
func agentGrantIssueToken() (plaintext, tokenHash string, err error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	plaintext = hex.EncodeToString(buf)
	sum := sha256.Sum256([]byte(plaintext))
	tokenHash = hex.EncodeToString(sum[:])
	return plaintext, tokenHash, nil
}

// validateAgentGrantItems 校验清单：非空、≤20、无重复 item_id、UUID 合法、item_hash 非空；
// 拦截全量语义保留字段。返回校验后的视图清单。
func validateAgentGrantItems(in *agentGrantCreateInput) ([]agentGrantItemView, error) {
	for field, set := range map[string]*bool{
		"all": in.All, "include_all": in.IncludeAll, "scope_all": in.ScopeAll, "select_all": in.SelectAll,
	} {
		if set != nil && *set {
			return nil, validation("不支持全选 / 全部对象授权；请逐项勾选有限清单")
		}
		if _, ok := agentGrantReservedAllFields[field]; ok && set != nil {
			return nil, validation("请求包含全量语义字段，已拒绝")
		}
	}

	if len(in.Items) == 0 {
		return nil, validation("授权清单不能为空")
	}
	if len(in.Items) > agentGrantMaxItems {
		return nil, validation("单次授权项数不得超过 20 项")
	}

	views := make([]agentGrantItemView, 0, len(in.Items))
	seen := map[uuid.UUID]bool{}
	for _, it := range in.Items {
		itemID, err := uuid.Parse(strings.TrimSpace(it.ItemID))
		if err != nil {
			return nil, validation("清单 item_id 必须是合法 UUID")
		}
		if seen[itemID] {
			return nil, validation("清单 item_id 不得重复")
		}
		seen[itemID] = true
		// 客户端可不提供 item_hash：服务端在创建时按本工作区真实对象状态重算并回填
		// canonical 哈希；仍限制长度，避免塞入超长串。
		itemHash := strings.TrimSpace(it.ItemHash)
		if len(itemHash) > 128 {
			return nil, validation("清单 item_hash 不得超过 128 字符")
		}
		views = append(views, agentGrantItemView{ItemID: itemID, ItemHash: itemHash})
	}
	return views, nil
}

// postAgentGrantCreate 创建一次性授权：服务端重检权限 / 工作区，重算清单哈希，返回一次性 token。
func (s *Server) postAgentGrantCreate(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentGrantFeature(ctx); err != nil {
		return err
	}
	id := ident(ctx)
	if id == nil {
		return errUnauthenticated
	}
	if id.Role != string(roleOwner) && id.Role != "editor" {
		return errNotFound
	}

	var in agentGrantCreateInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if !agentGrantAllowedAction(strings.TrimSpace(in.ActionType)) {
		return apiErr(409, "grant_action_not_allowed", "首批仅开放只读动作（查询 / 本地确定性汇总）；写入类 / 外部动作暂不放开")
	}
	views, err := validateAgentGrantItems(&in)
	if err != nil {
		return err
	}

	// 服务端按显式 item_id 在本工作区重算 canonical 只读对象哈希并回填；
	// 对象不存在 / 已删除 / 跨工作区一律拒绝创建，不把不存在对象登记进授权清单。
	resolved := make([]agentGrantItemView, 0, len(views))
	for _, v := range views {
		summary, lookupErr := s.lookupAgentGrantWork(ctx, id.WorkspaceID, v.ItemID)
		if lookupErr != nil {
			return lookupErr
		}
		resolved = append(resolved, agentGrantItemView{ItemID: v.ItemID, ItemHash: agentGrantWorkHash(id.WorkspaceID, summary)})
	}
	views = resolved

	now := s.now()
	expiresAt := now.Add(agentGrantTTL)
	manifestHash := agentGrantManifestHash(id.WorkspaceID, id.UserID, strings.TrimSpace(in.ActionType), views)
	plaintext, tokenHash, err := agentGrantIssueToken()
	if err != nil {
		return err
	}

	itemIDs := make([]uuid.UUID, len(views))
	itemHashes := make([]string, len(views))
	for i, v := range views {
		itemIDs[i] = v.ItemID
		itemHashes[i] = v.ItemHash
	}

	var grantID uuid.UUID
	err = s.db.QueryRow(ctx,
		`INSERT INTO agent_batch_grant
		   (workspace_id, user_id, action_type, item_ids, item_hashes, manifest_hash, token_hash,
		    max_items, ttl_minutes, expires_at, created_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
		 RETURNING id`,
		id.WorkspaceID, id.UserID, strings.TrimSpace(in.ActionType), itemIDs, itemHashes,
		manifestHash, tokenHash, agentGrantMaxItems, int(agentGrantTTL.Minutes()), expiresAt).Scan(&grantID)
	if err != nil {
		return err
	}

	s.audit(ctx, "agent_grant_create", "agent_grant", grantID.String(), "created", map[string]any{
		"action_type": strings.TrimSpace(in.ActionType),
		"item_count":  len(views),
		"expires_at":  expiresAt,
	})

	view := agentGrantView{
		ID:           grantID,
		WorkspaceID:  id.WorkspaceID,
		UserID:       id.UserID,
		ActionType:   strings.TrimSpace(in.ActionType),
		Items:        views,
		ManifestHash: manifestHash,
		MaxItems:     agentGrantMaxItems,
		TTLMinutes:   int(agentGrantTTL.Minutes()),
		ExpiresAt:    expiresAt,
		CreatedAt:    now,
		Token:        plaintext,
	}
	return ok(w, view)
}

// agentGrantRecord 是授权台账的只读投影（含状态时间戳）。
type agentGrantRecord struct {
	ID           uuid.UUID
	WorkspaceID  uuid.UUID
	UserID       uuid.UUID
	ActionType   string
	ItemIDs      []uuid.UUID
	ItemHashes   []string
	ManifestHash string
	TokenHash    string
	ExpiresAt    time.Time
	ConsumedAt   *time.Time
	RevokedAt    *time.Time
	CreatedAt    time.Time
}

// getAgentGrantOwned 按 ID + 工作区取授权；不存在、跨工作区一律 404，不泄露存在性。
func (s *Server) getAgentGrantOwned(ctx context.Context, grantID uuid.UUID) (*agentGrantRecord, error) {
	id := ident(ctx)
	if id == nil {
		return nil, errUnauthenticated
	}
	var rec agentGrantRecord
	err := s.db.QueryRow(ctx,
		`SELECT id, workspace_id, user_id, action_type, item_ids, item_hashes, manifest_hash, token_hash,
		        expires_at, consumed_at, revoked_at, created_at
		   FROM agent_batch_grant
		  WHERE id=$1 AND workspace_id=$2`, grantID, id.WorkspaceID).Scan(
		&rec.ID, &rec.WorkspaceID, &rec.UserID, &rec.ActionType, &rec.ItemIDs, &rec.ItemHashes,
		&rec.ManifestHash, &rec.TokenHash, &rec.ExpiresAt, &rec.ConsumedAt, &rec.RevokedAt, &rec.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

// agentGrantCanManage 撤销 / 执行权限：授权人本人或工作区 owner / 超管；其余一律 404。
func agentGrantCanManage(rec *agentGrantRecord, id *identity) error {
	if id == nil {
		return errUnauthenticated
	}
	if rec.UserID != id.UserID && !id.AdminOverride && id.Role != string(roleOwner) {
		return errNotFound
	}
	return nil
}

// postAgentGrantRevoke 撤销未执行项；撤销后任何后续 apply 拒绝。
func (s *Server) postAgentGrantRevoke(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentGrantFeature(ctx); err != nil {
		return err
	}
	grantID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	rec, err := s.getAgentGrantOwned(ctx, grantID)
	if err != nil {
		return err
	}
	id := ident(ctx)
	if err := agentGrantCanManage(rec, id); err != nil {
		return err
	}
	switch {
	case rec.RevokedAt != nil:
		return apiErr(409, "grant_revoked", "授权已撤销")
	case rec.ConsumedAt != nil:
		return apiErr(409, "grant_consumed", "授权已消费完毕")
	case rec.ExpiresAt.Before(s.now()):
		return apiErr(409, "grant_expired", "授权已过期")
	}

	tag, err := s.db.Exec(ctx,
		`UPDATE agent_batch_grant SET revoked_at=now()
		  WHERE id=$1 AND workspace_id=$2 AND revoked_at IS NULL`, grantID, id.WorkspaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return apiErr(409, "grant_revoked", "授权已撤销")
	}

	s.audit(ctx, "agent_grant_revoke", "agent_grant", grantID.String(), "revoked", map[string]any{
		"action_type": rec.ActionType,
	})
	return ok(w, map[string]any{"ok": true, "id": grantID.String(), "revoked": true})
}

// agentGuardGrantState 按固定顺序校验授权状态，返回稳定错误码；调用方不得绕过。
func agentGuardGrantState(rec *agentGrantRecord, now time.Time) error {
	switch {
	case rec.RevokedAt != nil:
		return apiErr(409, "grant_revoked", "授权已撤销")
	case rec.ConsumedAt != nil:
		return apiErr(409, "grant_consumed", "授权已消费完毕")
	case rec.ExpiresAt.Before(now):
		return apiErr(409, "grant_expired", "授权已过期")
	case !agentGrantAllowedAction(rec.ActionType):
		return apiErr(409, "grant_action_not_allowed", "动作类型不在只读白名单内（仅查询 / 本地确定性汇总）")
	}
	return nil
}

// postAgentGrantApply 单请求单项执行：逐项校验 token / 过期 / 撤销 / 消费 / 清单内 / hash / 权限，
// 写逐项审计；不接受数组 / 批量参数，不提供整份清单执行接口。
func (s *Server) postAgentGrantApply(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireAgentGrantFeature(ctx); err != nil {
		return err
	}
	grantID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	itemID, err := pathID(r, "itemId")
	if err != nil {
		return err
	}
	rec, err := s.getAgentGrantOwned(ctx, grantID)
	if err != nil {
		return err
	}
	id := ident(ctx)
	if err := agentGrantCanManage(rec, id); err != nil {
		return err
	}

	var in agentGrantApplyInput
	if err := decode(r, &in); err != nil {
		return err
	}

	if err := agentGuardGrantState(rec, s.now()); err != nil {
		return err
	}

	// 清单内校验：item_id 必须属于授权清单。
	idx := -1
	for i, v := range rec.ItemIDs {
		if v == itemID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return apiErr(403, "grant_item_not_in_list", "该项不在授权清单内")
	}
	// 清单绑定校验：item_hash 未变；对象状态变化即清单失效。
	if strings.TrimSpace(in.ItemHash) == "" || in.ItemHash != rec.ItemHashes[idx] {
		return apiErr(409, "grant_manifest_mismatch", "清单内容已变化，授权失效")
	}
	// token 校验：一次性 token 只存哈希；不匹配 / 伪造一律拒绝。
	if strings.TrimSpace(in.Token) == "" {
		return apiErr(403, "grant_token_invalid", "缺少授权 token")
	}
	tokenSum := sha256.Sum256([]byte(strings.TrimSpace(in.Token)))
	if hex.EncodeToString(tokenSum[:]) != rec.TokenHash {
		return apiErr(403, "grant_token_invalid", "授权 token 无效")
	}

	// 真实只读业务链路：仅在本地库查询作品摘要（不调用外部 / 模型 / 发布）。
	// 对象不存在 / 已删除 / 跨工作区，或授权后状态已变化，逐项落 failed 审计并返回非 200，
	// 不把失败当成功；失败项不影响其余项（失败隔离），可在 TTL 内单项重试。
	summary, lookupErr := s.lookupAgentGrantWork(ctx, id.WorkspaceID, itemID)
	if lookupErr != nil {
		s.recordAgentGrantFailure(ctx, rec, id, itemID, rec.ItemHashes[idx], "work_not_found")
		return lookupErr
	}
	if agentGrantWorkHash(id.WorkspaceID, summary) != rec.ItemHashes[idx] {
		s.recordAgentGrantFailure(ctx, rec, id, itemID, rec.ItemHashes[idx], "grant_manifest_mismatch")
		return apiErr(409, "grant_manifest_mismatch", "清单内容已变化，授权失效")
	}

	// 已成功执行过的项不得重复执行（失败项可在 TTL 内单项重试）。
	var succeeded bool
	if err := s.db.QueryRow(ctx,
		`SELECT EXISTS(SELECT 1 FROM agent_batch_grant_item_audit
		 WHERE grant_id=$1 AND item_id=$2 AND status='succeeded')`, grantID, itemID).Scan(&succeeded); err != nil {
		return err
	}
	if succeeded {
		return apiErr(409, "grant_consumed", "该项已执行完毕，不得重复执行")
	}

	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var attempt int
	if err := tx.QueryRow(ctx,
		`SELECT coalesce(max(attempt), 0) FROM agent_batch_grant_item_audit
		 WHERE grant_id=$1 AND item_id=$2`, grantID, itemID).Scan(&attempt); err != nil {
		return err
	}
	attempt++
	if attempt > agentGrantMaxAttempts {
		return apiErr(409, "grant_consumed", "该项重试次数已达上限")
	}

	// 只读动作结果摘要：不调用业务写入 / 外部发布链路；结果 digest 绑定授权、项、动作、
	// 摘要规范哈希与时间。summary 动作在固定顺序上输出本地确定性汇总文本与段落 / 字符统计；
	// readonly 响应保持原有投影，新增字段 omitempty 不破坏旧客户端兼容。
	result := agentGrantResultSummary{
		WorkID:        summary.WorkID.String(),
		Title:         summary.Title,
		ContentFormat: summary.ContentFormat,
		FormatFamily:  summary.FormatFamily,
		Status:        summary.Status,
		AccountName:   summary.AccountName,
		Revision:      summary.Revision,
		UpdatedAt:     summary.UpdatedAt,
	}
	if rec.ActionType == agentGrantActionSummary {
		result.ActionType = rec.ActionType
		result.SectionCount = summary.SectionCount
		result.BodyChars = summary.BodyChars
		result.SummaryText = agentGrantSummaryText(summary)
	}
	summaryJSON, _ := json.Marshal(result)
	summaryDigest := sha256.Sum256(summaryJSON)
	now := s.now()
	digestRaw := strings.Join([]string{grantID.String(), itemID.String(), rec.ActionType, hex.EncodeToString(summaryDigest[:]), now.UTC().Format(time.RFC3339Nano)}, "|")
	digestSum := sha256.Sum256([]byte(digestRaw))
	resultDigest := hex.EncodeToString(digestSum[:])

	var auditID uuid.UUID
	err = tx.QueryRow(ctx,
		`INSERT INTO agent_batch_grant_item_audit
		   (grant_id, workspace_id, user_id, item_id, item_hash, action_type, status, error_code, result_digest, attempt)
		 VALUES ($1,$2,$3,$4,$5,$6,'succeeded','',$7,$8)
		 RETURNING id`,
		grantID, id.WorkspaceID, id.UserID, itemID, rec.ItemHashes[idx], rec.ActionType, resultDigest, attempt).Scan(&auditID)
	if err != nil {
		return err
	}

	// 全部清单项均已成功 → 标记授权消费完毕；任一项失败不影响其余项（失败隔离）。
	var allSucceeded bool
	if err := tx.QueryRow(ctx,
		`SELECT (SELECT count(DISTINCT item_id) FROM agent_batch_grant_item_audit
		          WHERE grant_id=$1 AND status='succeeded') = array_length(item_ids, 1)
		   FROM agent_batch_grant WHERE id=$2`, grantID, grantID).Scan(&allSucceeded); err != nil {
		return err
	}
	if allSucceeded {
		if _, err := tx.Exec(ctx,
			`UPDATE agent_batch_grant SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL`, grantID); err != nil {
			return err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return err
	}

	s.audit(ctx, "agent_grant_apply", "agent_grant", grantID.String(), "succeeded", map[string]any{
		"item_id":     itemID.String(),
		"action_type": rec.ActionType,
		"attempt":     attempt,
		"audit_id":    auditID.String(),
	})

	return ok(w, map[string]any{
		"grant_id":      grantID.String(),
		"item_id":       itemID.String(),
		"status":        "succeeded",
		"attempt":       attempt,
		"result":        result,
		"result_digest": resultDigest,
		"expires_at":    rec.ExpiresAt,
	})
}

// recordAgentGrantFailure 逐项登记 failed 审计；失败项不影响其余项，可在 TTL 内单项重试，
// 不重置已成功项；attempt 口径与成功分支一致（≤5）。
func (s *Server) recordAgentGrantFailure(ctx context.Context, rec *agentGrantRecord, id *identity, itemID uuid.UUID, itemHash, errorCode string) {
	var attempt int
	_ = s.db.QueryRow(ctx,
		`SELECT coalesce(max(attempt), 0) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2`,
		rec.ID, itemID).Scan(&attempt)
	attempt++
	if attempt > agentGrantMaxAttempts {
		attempt = agentGrantMaxAttempts
	}
	_, _ = s.db.Exec(ctx,
		`INSERT INTO agent_batch_grant_item_audit
		   (grant_id, workspace_id, user_id, item_id, item_hash, action_type, status, error_code, attempt)
		 VALUES ($1,$2,$3,$4,$5,$6,'failed',$7,$8)`,
		rec.ID, id.WorkspaceID, id.UserID, itemID, itemHash, rec.ActionType, errorCode, attempt)
}
