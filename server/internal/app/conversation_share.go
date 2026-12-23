package app

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// B-06 / D-238：对话在工作区内显式共享。
// 红线：默认不共享；未共享对话对管理员及其他成员不可见；共享仅面向工作区内显式选择的成员；
// 不提供批量/全部执行类接口。feature flag conversation_share 默认关。

const conversationShareFeature = "conversation_share"

// conversationShareEnabled 判定共享功能是否开放。DB 特性表由 UINT-W3 登记该 flag；
// 进程 env OPS_AGENT_WORKBENCH_FEATURES 显式列出同样生效（单测与应急隔离兼容）。未登记前默认关。
func conversationShareEnabled(ctx context.Context) bool {
	if s := runtimeGatesServer.Load(); s != nil && s.agentWorkbenchFeatures(ctx)[conversationShareFeature] {
		return true
	}
	for _, name := range strings.Split(os.Getenv(agentWorkbenchFeatureEnv), ",") {
		if strings.TrimSpace(name) == conversationShareFeature {
			return true
		}
	}
	return false
}

func requireConversationShare(ctx context.Context) error {
	if conversationShareEnabled(ctx) {
		return nil
	}
	return apiErr(409, "agent_feature_unavailable", "对话共享功能尚未开放")
}

// conversationShareRow 是 agent_conversation_share 的只读投影。
type conversationShareRow struct {
	ID               uuid.UUID  `json:"id"`
	ConversationID   uuid.UUID  `json:"conversation_id"`
	SharedWithUserID uuid.UUID  `json:"shared_with_user_id"`
	Permission       string     `json:"permission"`
	CreatedBy        uuid.UUID  `json:"created_by"`
	ExpiresAt        *time.Time `json:"expires_at,omitempty"`
	RevokedAt        *time.Time `json:"revoked_at,omitempty"`
	CreatedAt        time.Time  `json:"created_at"`
}

type conversationShareDTO struct {
	conversationShareRow
	SharedWithUsername string `json:"shared_with_username"`
	Active             bool   `json:"active"`
}

// conversationAudience 描述当前访问者对某对话的可见身份。
type conversationAudience struct {
	Owner bool
	Share *conversationShareRow
}

// conversationAudienceFor 解析对话可见性：本人为 owner；非本人仅在存在未撤销、未过期的
// 共享记录时可见，否则一律 404，不泄露对话是否存在（D-238：管理员不可查看未共享对话）。
func (s *Server) conversationAudienceFor(ctx context.Context, conversationID uuid.UUID) (*conversationAudience, error) {
	id := ident(ctx)
	var ownerID uuid.UUID
	err := s.db.QueryRow(ctx,
		`SELECT user_id FROM agent_conversation WHERE id=$1 AND workspace_id=$2`,
		conversationID, id.WorkspaceID).Scan(&ownerID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	if ownerID == id.UserID {
		return &conversationAudience{Owner: true}, nil
	}
	var share conversationShareRow
	err = s.db.QueryRow(ctx,
		`SELECT id, conversation_id, shared_with_user_id, permission, created_by, expires_at, revoked_at, created_at
		   FROM agent_conversation_share
		  WHERE conversation_id=$1 AND shared_with_user_id=$2 AND workspace_id=$3
			AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
		conversationID, id.UserID, id.WorkspaceID).Scan(
		&share.ID, &share.ConversationID, &share.SharedWithUserID, &share.Permission,
		&share.CreatedBy, &share.ExpiresAt, &share.RevokedAt, &share.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	return &conversationAudience{Share: &share}, nil
}

// shareAudit 写对话共享/导出审计；失败只记日志，不阻断主链路。
func (s *Server) shareAudit(ctx context.Context, shareID *uuid.UUID, conversationID uuid.UUID, action, targetType string, detail map[string]any) {
	id := ident(ctx)
	if id == nil {
		return
	}
	var actor *uuid.UUID
	actor = &id.UserID
	if detail == nil {
		detail = map[string]any{}
	}
	b, _ := json.Marshal(detail)
	if _, err := s.db.Exec(context.WithoutCancel(ctx),
		`INSERT INTO agent_conversation_share_audit
		   (workspace_id, share_id, conversation_id, actor_id, action, target_type, detail)
		 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
		id.WorkspaceID, shareID, conversationID, actor, action, targetType, b); err != nil {
		slog.Error("写对话共享审计失败", "err", err)
	}
}

// workspaceActiveMember 校验目标用户是本工作区有效成员。
func (s *Server) workspaceActiveMember(ctx context.Context, userID uuid.UUID) (bool, error) {
	var status string
	err := s.db.QueryRow(ctx,
		`SELECT status FROM workspace_member WHERE workspace_id=$1 AND user_id=$2`,
		ident(ctx).WorkspaceID, userID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return status == "active", nil
}

// registerConversationShareRoutes 由 UINT-W3 接入 server.go / agent.go 路由分组。
// 路径前缀 /api/v1；写入路由沿用 requireSession/requireCSRF/blockViewerWrites 既有中间件。
func (s *Server) registerConversationShareRoutes(r chi.Router) {
	r.Post("/agent/conversations/{id}/shares", s.h(s.createConversationShare))
	r.Get("/agent/conversations/{id}/shares", s.h(s.listConversationShares))
	r.Delete("/agent/conversation-shares/{share_id}", s.h(s.revokeConversationShare))
	r.Get("/agent/shared-conversations", s.h(s.listSharedConversations))
	r.Get("/agent/conversations/{id}/export", s.h(s.exportConversation))
}

type createShareRequest struct {
	SharedWithUserID string     `json:"shared_with_user_id"`
	Permission       string     `json:"permission"`
	ExpiresAt        *time.Time `json:"expires_at"`
}

// createConversationShare 仅对话本人可创建共享；目标必须是同工作区有效成员，不能共享给自己。
func (s *Server) createConversationShare(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireConversationShare(ctx); err != nil {
		return err
	}
	conversationID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	// 非本人一律 404，不泄露对话存在性。
	if _, err := s.agentConversationFor(ctx, conversationID); err != nil {
		return err
	}
	var in createShareRequest
	if err := decode(r, &in); err != nil {
		return err
	}
	recipient, err := uuid.Parse(strings.TrimSpace(in.SharedWithUserID))
	if err != nil || recipient == uuid.Nil {
		return validation("被共享人无效")
	}
	id := ident(ctx)
	if recipient == id.UserID {
		return validation("不能把对话共享给自己")
	}
	member, err := s.workspaceActiveMember(ctx, recipient)
	if err != nil {
		return err
	}
	if !member {
		return validation("被共享人不在本工作区")
	}
	permission := strings.TrimSpace(in.Permission)
	if permission == "" {
		permission = "readonly"
	}
	if permission != "readonly" && permission != "comment" {
		return validation("共享权限无效")
	}
	if in.ExpiresAt != nil && in.ExpiresAt.Before(time.Now()) {
		return validation("过期时间不能早于当前时间")
	}

	// 使用语句级 ReadCommitted：共享创建是单条 ON CONFLICT upsert + 审计，
	// 不依赖可重复读快照。若用户双击或网络重试造成同键并发 upsert，RepeatableRead
	// 会在等待对方提交后抛 40001（CI B-06 实测），把本可幂等的请求变成 500。
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var shareID uuid.UUID
	var createdAt time.Time
	err = tx.QueryRow(ctx,
		`INSERT INTO agent_conversation_share
		   (workspace_id, conversation_id, shared_with_user_id, permission, created_by, expires_at, revoked_at, created_at)
		 VALUES ($1,$2,$3,$4,$5,$6,NULL,now())
		 ON CONFLICT (conversation_id, shared_with_user_id) DO UPDATE
		   SET permission=EXCLUDED.permission, expires_at=EXCLUDED.expires_at,
		       revoked_at=NULL, created_by=EXCLUDED.created_by, created_at=now()
		 RETURNING id, created_at`,
		id.WorkspaceID, conversationID, recipient, permission, id.UserID, in.ExpiresAt).Scan(&shareID, &createdAt)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO agent_conversation_share_audit
		   (workspace_id, share_id, conversation_id, actor_id, action, target_type, detail)
		 VALUES ($1,$2,$3,$4,$5,'conversation_share',$6)`,
		id.WorkspaceID, shareID, conversationID, id.UserID, "share_create",
		map[string]any{"permission": permission, "shared_with_user_id": recipient.String()}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}

	dto := conversationShareDTO{
		conversationShareRow: conversationShareRow{
			ID: shareID, ConversationID: conversationID, SharedWithUserID: recipient,
			Permission: permission, CreatedBy: id.UserID, ExpiresAt: in.ExpiresAt, CreatedAt: createdAt,
		},
		SharedWithUsername: "",
		Active:             true,
	}
	if username, err := s.usernameByID(ctx, recipient); err == nil {
		dto.SharedWithUsername = username
	}
	return ok(w, dto)
}

// listConversationShares 对话本人可见全部共享记录（含已撤销）；被共享人仅可见自己的记录。
func (s *Server) listConversationShares(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireConversationShare(ctx); err != nil {
		return err
	}
	conversationID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	aud, err := s.conversationAudienceFor(ctx, conversationID)
	if err != nil {
		return err
	}
	id := ident(ctx)
	rows, err := s.db.Query(ctx,
		`SELECT sh.id, sh.conversation_id, sh.shared_with_user_id, sh.permission, sh.created_by,
		        sh.expires_at, sh.revoked_at, sh.created_at, u.username
		   FROM agent_conversation_share sh
		   JOIN app_user u ON u.id = sh.shared_with_user_id
		  WHERE sh.conversation_id=$1 AND sh.workspace_id=$2
		    AND ($3 OR sh.shared_with_user_id=$4)
		  ORDER BY sh.created_at DESC`,
		conversationID, id.WorkspaceID, aud.Owner, id.UserID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []conversationShareDTO{}
	for rows.Next() {
		var dto conversationShareDTO
		var username string
		var revokedAt *time.Time
		if err := rows.Scan(&dto.ID, &dto.ConversationID, &dto.SharedWithUserID, &dto.Permission,
			&dto.CreatedBy, &dto.ExpiresAt, &revokedAt, &dto.CreatedAt, &username); err != nil {
			return err
		}
		dto.RevokedAt = revokedAt
		dto.SharedWithUsername = username
		dto.Active = dto.RevokedAt == nil && (dto.ExpiresAt == nil || dto.ExpiresAt.After(time.Now()))
		list = append(list, dto)
	}
	return ok(w, list)
}

// revokeConversationShare 撤销共享：对话本人或共享创建者可撤销；被共享人可解除自己的共享。
func (s *Server) revokeConversationShare(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireConversationShare(ctx); err != nil {
		return err
	}
	shareID, err := pathID(r, "share_id")
	if err != nil {
		return err
	}
	id := ident(ctx)
	var share conversationShareRow
	var conversationOwner uuid.UUID
	err = s.db.QueryRow(ctx,
		`SELECT sh.id, sh.conversation_id, sh.shared_with_user_id, sh.permission, sh.created_by,
		        sh.expires_at, sh.revoked_at, sh.created_at, c.user_id
		   FROM agent_conversation_share sh
		   JOIN agent_conversation c ON c.id = sh.conversation_id
		  WHERE sh.id=$1 AND sh.workspace_id=$2`,
		shareID, id.WorkspaceID).Scan(
		&share.ID, &share.ConversationID, &share.SharedWithUserID, &share.Permission,
		&share.CreatedBy, &share.ExpiresAt, &share.RevokedAt, &share.CreatedAt, &conversationOwner)
	if errors.Is(err, pgx.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	canRevoke := conversationOwner == id.UserID || share.CreatedBy == id.UserID || share.SharedWithUserID == id.UserID
	if !canRevoke {
		return errNotFound
	}
	// 同创建：撤销为单行条件 UPDATE + 审计，ReadCommitted 下并发撤销由
	// revoked_at IS NULL 行锁串行化，后者得到「共享已撤销」而非 40001。
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx,
		`UPDATE agent_conversation_share SET revoked_at=now()
		  WHERE id=$1 AND revoked_at IS NULL`, shareID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return stateInvalid("共享已撤销")
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO agent_conversation_share_audit
		   (workspace_id, share_id, conversation_id, actor_id, action, target_type, detail)
		 VALUES ($1,$2,$3,$4,$5,'conversation_share',$6)`,
		id.WorkspaceID, shareID, share.ConversationID, id.UserID, "share_revoke",
		map[string]any{"shared_with_user_id": share.SharedWithUserID.String()}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true, "id": shareID.String()})
}

// sharedConversationDTO 是「共享给我的对话」列表项。
type sharedConversationDTO struct {
	ConversationID uuid.UUID  `json:"conversation_id"`
	Title          string     `json:"title"`
	Permission     string     `json:"permission"`
	SharedAt       time.Time  `json:"shared_at"`
	LastMessageAt  *time.Time `json:"last_message_at,omitempty"`
	OwnerUsername  string     `json:"owner_username"`
}

// listSharedConversations 列出当前用户被共享的、未撤销未过期的对话。
func (s *Server) listSharedConversations(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := requireConversationShare(ctx); err != nil {
		return err
	}
	id := ident(ctx)
	rows, err := s.db.Query(ctx,
		`SELECT c.id, c.title, sh.permission, sh.created_at, c.last_message_at, u.username
		   FROM agent_conversation_share sh
		   JOIN agent_conversation c ON c.id = sh.conversation_id
		   JOIN app_user u ON u.id = c.user_id
		  WHERE sh.shared_with_user_id=$1 AND sh.workspace_id=$2
		    AND sh.revoked_at IS NULL AND (sh.expires_at IS NULL OR sh.expires_at > now())
		  ORDER BY c.last_message_at DESC`,
		id.UserID, id.WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []sharedConversationDTO{}
	for rows.Next() {
		var item sharedConversationDTO
		var ownerUsername string
		if err := rows.Scan(&item.ConversationID, &item.Title, &item.Permission,
			&item.SharedAt, &item.LastMessageAt, &ownerUsername); err != nil {
			return err
		}
		item.OwnerUsername = ownerUsername
		list = append(list, item)
	}
	return ok(w, list)
}

// usernameByID 按用户 ID 取用户名；找不到返回空串与错误。
func (s *Server) usernameByID(ctx context.Context, userID uuid.UUID) (string, error) {
	var username string
	err := s.db.QueryRow(ctx, `SELECT username FROM app_user WHERE id=$1`, userID).Scan(&username)
	if err != nil {
		return "", err
	}
	return username, nil
}
