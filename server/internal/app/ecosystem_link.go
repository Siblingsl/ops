// C-05（UC-05-1，docs/44 §5.2）：公众号 ↔ 视频号生态绑定 API。
//
// 权限：requireOwner；工作区隔离（所有 SQL 都带 workspace_id 条件）。
// 只读聚合接口 attribution 按账号统计已发布作品数量，不写入平台、不批量执行。

package app

import (
	"context"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ecosystemLinkRecord 是 account_ecosystem_link 的服务端行模型（含关联账号名称）。
type ecosystemLinkRecord struct {
	ID                  uuid.UUID
	WorkspaceID         uuid.UUID
	WechatMPAccountID   uuid.UUID
	ChannelsAccountID   uuid.UUID
	ExtensionLink      *string
	CreatedBy           uuid.UUID
	CreatedAt           time.Time
	MPAccountName       string
	ChannelsAccountName string
}

// ecosystemLinkDTO 是对外响应体；不回写会话凭证等敏感字段。
type ecosystemLinkDTO struct {
	ID                  uuid.UUID `json:"id"`
	WechatMPAccountID   uuid.UUID `json:"wechat_mp_account_id"`
	ChannelsAccountID   uuid.UUID `json:"channels_account_id"`
	ExtensionLink      *string    `json:"extension_link"`
	CreatedBy           uuid.UUID `json:"created_by"`
	CreatedAt           time.Time `json:"created_at"`
	MPAccountName       string    `json:"wechat_mp_account_name"`
	ChannelsAccountName string    `json:"channels_account_name"`
}

func (r ecosystemLinkRecord) dto() ecosystemLinkDTO {
	return ecosystemLinkDTO{
		ID:                  r.ID,
		WechatMPAccountID:   r.WechatMPAccountID,
		ChannelsAccountID:   r.ChannelsAccountID,
		ExtensionLink:       r.ExtensionLink,
		CreatedBy:           r.CreatedBy,
		CreatedAt:           r.CreatedAt,
		MPAccountName:       r.MPAccountName,
		ChannelsAccountName: r.ChannelsAccountName,
	}
}

const ecosystemLinkSelectSQL = `
SELECT l.id, l.workspace_id, l.wechat_mp_account_id, l.channels_account_id,
       l.extension_link, l.created_by, l.created_at,
       mp.name, ch.name
FROM account_ecosystem_link l
JOIN platform_account mp ON mp.id = l.wechat_mp_account_id
JOIN platform_account ch ON ch.id = l.channels_account_id
WHERE l.workspace_id = $1
ORDER BY l.created_at, l.id`

const ecosystemLinkByIDSQL = `
SELECT l.id, l.workspace_id, l.wechat_mp_account_id, l.channels_account_id,
       l.extension_link, l.created_by, l.created_at,
       mp.name, ch.name
FROM account_ecosystem_link l
JOIN platform_account mp ON mp.id = l.wechat_mp_account_id
JOIN platform_account ch ON ch.id = l.channels_account_id
WHERE l.workspace_id = $1 AND l.id = $2`

func (s *Server) scanEcosystemLink(row pgx.Row) (*ecosystemLinkRecord, error) {
	var r ecosystemLinkRecord
	err := row.Scan(&r.ID, &r.WorkspaceID, &r.WechatMPAccountID, &r.ChannelsAccountID,
		&r.ExtensionLink, &r.CreatedBy, &r.CreatedAt, &r.MPAccountName, &r.ChannelsAccountName)
	if err != nil {
		return nil, err
	}
	return &r, nil
}

// listEcosystemLinks 列出当前工作区的全部生态绑定（只读）。
func (s *Server) listEcosystemLinks(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	rows, err := s.db.Query(r.Context(), ecosystemLinkSelectSQL, ident(r.Context()).WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	links := []ecosystemLinkDTO{}
	for rows.Next() {
		record, err := s.scanEcosystemLink(rows)
		if err != nil {
			return err
		}
		links = append(links, record.dto())
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, map[string]any{"links": links})
}

// createEcosystemLink 绑定公众号账号与视频号账号；重复绑定走 upsert 刷新扩展链接。
func (s *Server) createEcosystemLink(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	var in ecosystemLinkInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.WechatMPAccountID == nil || *in.WechatMPAccountID == uuid.Nil {
		return validationFields("请选择要绑定的公众号账号", map[string]string{"wechat_mp_account_id": "公众号账号不能为空"})
	}
	if in.ChannelsAccountID == nil || *in.ChannelsAccountID == uuid.Nil {
		return validationFields("请选择要绑定的视频号账号", map[string]string{"channels_account_id": "视频号账号不能为空"})
	}
	ctx := r.Context()
	mpAccount, err := s.account(ctx, *in.WechatMPAccountID)
	if err != nil {
		return errNotFound
	}
	channelsAccount, err := s.account(ctx, *in.ChannelsAccountID)
	if err != nil {
		return errNotFound
	}
	if mpAccount.Platform != "wechat_mp" {
		return validationFields("公众号账号类型不匹配", map[string]string{"wechat_mp_account_id": "该账号不是公众号账号"})
	}
	if channelsAccount.Platform != "wechat_channels" {
		return validationFields("视频号账号类型不匹配", map[string]string{"channels_account_id": "该账号不是视频号账号"})
	}

	extensionLink := ""
	if in.ExtensionLink != nil {
		trimmed, valid := validEcosystemExtensionLink(*in.ExtensionLink)
		if !valid {
			return validationFields("扩展链接不合法", map[string]string{"extension_link": "必须是 https 的微信官方域名链接，长度不超过 512"})
		}
		extensionLink = trimmed
	}
	var extensionArg *string
	if extensionLink != "" {
		extensionArg = &extensionLink
	}

	var linkID uuid.UUID
	var createdAt time.Time
	err = s.db.QueryRow(ctx, `
INSERT INTO account_ecosystem_link
  (workspace_id, wechat_mp_account_id, channels_account_id, extension_link, created_by)
VALUES ($1,$2,$3,$4,$5)
ON CONFLICT (workspace_id, wechat_mp_account_id, channels_account_id)
DO UPDATE SET extension_link = EXCLUDED.extension_link, created_by = EXCLUDED.created_by
RETURNING id, created_at`,
		ident(ctx).WorkspaceID, *in.WechatMPAccountID, *in.ChannelsAccountID, extensionArg, ident(ctx).UserID,
	).Scan(&linkID, &createdAt)
	if err != nil {
		return err
	}

	s.audit(ctx, "ecosystem_link_create", "account_ecosystem_link", linkID.String(), "ok", map[string]any{
		"wechat_mp_account_id":   in.WechatMPAccountID.String(),
		"channels_account_id":   in.ChannelsAccountID.String(),
		"extension_link":        extensionLink,
	})

	record, err := s.scanEcosystemLink(s.db.QueryRow(ctx, ecosystemLinkByIDSQL,
		ident(ctx).WorkspaceID, linkID))
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"link": record.dto()})
}

// deleteEcosystemLink 解绑当前工作区内的一条生态绑定。
func (s *Server) deleteEcosystemLink(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	linkID, err := pathID(r, "id")
	if err != nil {
		return err
	}
	ctx := r.Context()
	tag, err := s.db.Exec(ctx, `DELETE FROM account_ecosystem_link WHERE id=$1 AND workspace_id=$2`,
		linkID, ident(ctx).WorkspaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	s.audit(ctx, "ecosystem_link_delete", "account_ecosystem_link", linkID.String(), "ok", nil)
	return ok(w, map[string]any{"deleted": true})
}

// attributionWorkCounts 是单条绑定两侧账号的已发布作品数量（只读聚合）。
type attributionWorkCounts struct {
	MPAccountID      uuid.UUID `json:"wechat_mp_account_id"`
	ChannelsAccountID uuid.UUID `json:"channels_account_id"`
	MPPublishedWorks int       `json:"wechat_mp_published_works"`
	ChannelsPublishedWorks int `json:"channels_published_works"`
}

// listEcosystemAttribution 归因只读聚合：按绑定两侧账号统计已发布作品数量。
// 范围受工作区隔离；不返回平台私有数据，不做任何写入。
func (s *Server) listEcosystemAttribution(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireOwner(r.Context()); err != nil {
		return err
	}
	ctx := r.Context()
	rows, err := s.db.Query(ctx, ecosystemLinkSelectSQL, ident(ctx).WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	type attributed struct {
		dto     ecosystemLinkDTO
		mpCount int
		chCount int
	}
	attributedList := []attributed{}
	for rows.Next() {
		record, err := s.scanEcosystemLink(rows)
		if err != nil {
			return err
		}
		mpCount, err := s.countPublishedWorks(ctx, record.WechatMPAccountID)
		if err != nil {
			return err
		}
		chCount, err := s.countPublishedWorks(ctx, record.ChannelsAccountID)
		if err != nil {
			return err
		}
		attributedList = append(attributedList, attributed{dto: record.dto(), mpCount: mpCount, chCount: chCount})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	out := make([]map[string]any, 0, len(attributedList))
	for _, item := range attributedList {
		out = append(out, map[string]any{
			"link": item.dto,
			"published_works": attributionWorkCounts{
				MPAccountID:            item.dto.WechatMPAccountID,
				ChannelsAccountID:       item.dto.ChannelsAccountID,
				MPPublishedWorks:        item.mpCount,
				ChannelsPublishedWorks:  item.chCount,
			},
		})
	}
	return ok(w, map[string]any{"links": out})
}

// countPublishedWorks 统计某账号在当前工作区已发布作品数量（platform_work_mirror）。
func (s *Server) countPublishedWorks(ctx context.Context, accountID uuid.UUID) (int, error) {
	var count int
	err := s.db.QueryRow(ctx, `SELECT count(*) FROM platform_work_mirror
		WHERE workspace_id=$1 AND account_id=$2 AND remote_status='published'`,
		ident(ctx).WorkspaceID, accountID).Scan(&count)
	return count, err
}
