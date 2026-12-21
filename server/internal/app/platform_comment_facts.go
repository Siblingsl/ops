package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// CF-P2-CXEF-06｜本人作品评论授权读取的事实层（续 CF-P2-CXEF-02；A-05 UA-05-1 收口）。
//
// 边界（docs/24 FR-CX-22、docs/27 C09/W17c、docs/34 §14.2）：
//   - 评论结果类型在 v2 结果类型白名单中登记为 `comment_facts`（见 platformV2BatchLimits /
//     platformV2ResultRowCount）；评论仍走独立的单条上报链路，不并入 catalog/content/metrics
//     批次。票据沿用设备证明挑战（一次性消费、过期、工作区绑定、防重放），在评论层复核。
//   - 授权阶段矩阵（与 v2 run 阶段 profile/catalog/content/metrics 正交）：
//     unauthorized 未授权 / authorized 已授权 / restricted 受限 / expired 过期 / failed 失败。
//   - 只接受**单条**结果（逐条入库）；不提供批量入库 / 全部采集 / 全部执行入口（D-117）。
//   - comment_inbox 无外部评论 ID 列。去重靠确定性 UUID 作为主键：
//     sha256("CF-P2-CXEF-06" <US> platform <US> externalAccountKey <US> commentID) 的前 16 字节，
//     按 8-4-4-4-12 排成 uuid 文本。同一条平台评论重复上报时 ON CONFLICT (id) DO NOTHING，
//     不需要迁移、不需要新列，也不依赖调用方记住上次写到哪里。
//   - 隐私：author / published_at / parent_comment_id 只留在事实层，不写 comment_inbox。
//     author_alias 恒为空串——迁移 00082 明确「无 author_raw，默认不持久化真实昵称」；
//     平台昵称属于非必要内容，不得借适配器读取链路绕过该约束。
//   - 事实缺失一律 present:false + 原因码，绝不把「没有」写成空串；不可读的事实拒绝入库。

const platformCommentFactSchema = "cxef06-comment-facts-v1"

// platformCommentResultType 是评论结果在 v2 结果类型白名单中的登记类型。
// 评论走独立的单条上报端点，不经过 v2 run 的批次提交；这里只做类型登记与合法性判定。
const platformCommentResultType = "comment_facts"

// platformCommentAllowedResultTypes 评论链路接受的结果类型白名单。
var platformCommentAllowedResultTypes = map[string]bool{
	platformCommentResultType: true,
}

// platformCommentResultTypeAllowed 判断结果类型是否在评论白名单内。
func platformCommentResultTypeAllowed(resultType string) bool {
	return platformCommentAllowedResultTypes[resultType]
}

var platformCommentReasons = map[string]bool{
	"comment_source_missing": true,
	"permission_denied":      true,
	"read_failed":            true,
	"parse_failed":           true,
	"comment_absent":         true,
	"body_absent":            true,
	"empty_body":             true,
}

// 评论授权阶段矩阵（docs/46 A-05）。与 v2 run 阶段（profile/catalog/content/metrics）正交：
// 这里只回答「这条评论当前能否读取」，不描述采集进行到哪一步。
const (
	// commentStageUnauthorized 未授权：当前会话尚未在本人官方客户端授权读取评论。
	commentStageUnauthorized = "unauthorized"
	// commentStageAuthorized 已授权：连接 active/ready，可逐条读取。
	commentStageAuthorized = "authorized"
	// commentStageRestricted 受限：连接受限或平台风控，只能逐条、不可批量。
	commentStageRestricted = "restricted"
	// commentStageExpired 过期：授权票据/会话已过期。
	commentStageExpired = "expired"
	// commentStageFailed 失败：读取被拒、传输失败或解析失败。
	commentStageFailed = "failed"
)

// platformCommentStageOrder 仅用于测试与回显，固定矩阵顺序。
var platformCommentStageOrder = []string{
	commentStageUnauthorized, commentStageAuthorized, commentStageRestricted,
	commentStageExpired, commentStageFailed,
}

// platformCommentFailedReasons 归入 failed 阶段的不可读事实原因码。
var platformCommentFailedReasons = map[string]bool{
	"permission_denied":      true,
	"read_failed":            true,
	"parse_failed":           true,
	"comment_absent":         true,
	"body_absent":            true,
	"empty_body":             true,
	"comment_source_missing": true,
}

// platformCommentAuthorizationStage 按连接状态、可用性与事实原因给出授权阶段。
// reason 优先：任何不可读事实都落到 failed；再按连接状态/可用性区分未授权/受限/已授权。
// 票据过期由票据校验单独判 expired，不进入本分类。
func platformCommentAuthorizationStage(connectionState, availability string, reason *string) string {
	if reason != nil && platformCommentFailedReasons[*reason] {
		return commentStageFailed
	}
	if connectionState != "active" {
		return commentStageUnauthorized
	}
	switch availability {
	case "restricted", "platform_account_restricted", "denied", "paused":
		return commentStageRestricted
	}
	return commentStageAuthorized
}

// validatePlatformCommentTicket 复核评论授权票据：伪造（空/非法标识）、过期、工作区绑定、
// 会话绑定。一次性消费与防重放由设备证明挑战在验签前删除（见 desktopReadAndVerifyProof）：
// 同一挑战第二次使用会因「已不存在」被 403 拒绝，不会重复生效。
//
// 票据绑定到当前工作区与会话；跨工作区提交、票据与会话不匹配一律拒绝，不读取对方评论。
func validatePlatformCommentTicket(challenge desktopChallenge, id *identity, now time.Time) error {
	if id == nil {
		return apiErr(http.StatusUnauthorized, "comment_ticket_invalid", "评论授权票据缺失，请先完成设备验证")
	}
	if challenge.ID == uuid.Nil {
		return apiErr(http.StatusForbidden, "comment_ticket_invalid", "评论授权票据无效或已伪造")
	}
	if !challenge.ExpiresAt.After(now) {
		return apiErr(http.StatusForbidden, "comment_ticket_expired", "评论授权票据已过期，请重新在本人官方客户端授权")
	}
	if challenge.WorkspaceID != id.WorkspaceID {
		return apiErr(http.StatusForbidden, "comment_ticket_workspace_mismatch", "评论授权票据不属于当前工作区")
	}
	if challenge.SessionID != id.SessionID {
		return apiErr(http.StatusForbidden, "comment_ticket_session_mismatch", "评论授权票据与当前会话不匹配")
	}
	return nil
}

// platformCommentPresence 给六个字段逐个打 present 标记，缺字段与空值严格区分。
type platformCommentPresence struct {
	CommentID       bool `json:"comment_id"`
	NoteID          bool `json:"note_id"`
	Author          bool `json:"author"`
	Body            bool `json:"body"`
	PublishedAt     bool `json:"published_at"`
	ParentCommentID bool `json:"parent_comment_id"`
}

// platformCommentFact 是桌面适配器产出、服务端消费的规范化评论事实。
// 指针字段为 nil 表示「没有这个事实」，不是空串。
type platformCommentFact struct {
	CommentID       string                  `json:"comment_id"`
	NoteID          string                  `json:"note_id"`
	Author          *string                 `json:"author"`
	Body            *string                 `json:"body"`
	PublishedAt     *string                 `json:"published_at"`
	ParentCommentID *string                 `json:"parent_comment_id"`
	Present         platformCommentPresence `json:"present"`
	Reason          *string                 `json:"reason"`
}

// platformCommentResult 是本项的 comment 结果类型。Items 长度必须为 1：
// 逐条入库是产品红线，不做成批量接收器。
type platformCommentResult struct {
	Schema             string                `json:"schema"`
	Platform           string                `json:"platform"`
	ExternalAccountKey string                `json:"external_account_key"`
	Items              []platformCommentFact `json:"items"`
}

// decodePlatformCommentResult 严格解码：未知字段、多个 JSON 值、schema 不符、
// 非单条一律拒绝。放在入口是为了让「多塞一个字段就能绕过 present 校验」不成立。
func decodePlatformCommentResult(raw []byte) (platformCommentResult, error) {
	var result platformCommentResult
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return result, validation("comment 结果不能为空")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&result); err != nil {
		return result, validation("comment 结果 schema 无效")
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return result, validation("comment 结果只能包含一个 JSON 值")
	}
	if err := validatePlatformCommentResult(result); err != nil {
		return platformCommentResult{}, err
	}
	return result, nil
}

func validatePlatformCommentResult(result platformCommentResult) error {
	if result.Schema != platformCommentFactSchema {
		return validation("comment 结果 schema 版本不受支持")
	}
	if result.Platform != "xhs" && result.Platform != "wechat_mp" {
		return validation("comment 结果平台不受支持")
	}
	if !validPlatformExternalID(result.ExternalAccountKey) {
		return validation("comment 结果缺少已核验的平台账号标识")
	}
	if len(result.Items) != 1 {
		// 批量数组（含空数组）直接拒绝：不新增「全部入库」能力（D-117）。
		return validation("comment 结果只接受单条，逐条入库")
	}
	return nil
}

// platformCommentDedupeID 与桌面适配器 commentDedupeId 使用同一算法，
// 共享 fixture 里的 dedupe_id 同时钉住两端实现。
func platformCommentDedupeID(platform, externalAccountKey, commentID string) string {
	key := strings.Join([]string{"CF-P2-CXEF-06", platform, externalAccountKey, commentID}, "\x1f")
	digest := sha256.Sum256([]byte(key))
	hexDigest := hex.EncodeToString(digest[:])
	return strings.Join([]string{
		hexDigest[0:8], hexDigest[8:12], hexDigest[12:16], hexDigest[16:20], hexDigest[20:32],
	}, "-")
}

func validatePlatformCommentFact(fact platformCommentFact) error {
	if fact.Reason != nil {
		if *fact.Reason == "" || !platformCommentReasons[*fact.Reason] {
			return validation("comment 事实原因码无效")
		}
		return validation("comment 事实不可读，原因码 " + *fact.Reason)
	}
	if !fact.Present.CommentID || !fact.Present.NoteID {
		return validation("comment 事实缺少评论或笔记标识的 present 标记")
	}
	if !validPlatformExternalID(fact.CommentID) || !validPlatformExternalID(fact.NoteID) {
		return validation("comment 事实的评论或笔记标识无效")
	}
	if err := checkCommentPresentField("author", fact.Present.Author, fact.Author); err != nil {
		return err
	}
	if err := checkCommentPresentField("body", fact.Present.Body, fact.Body); err != nil {
		return err
	}
	if err := checkCommentPresentField("published_at", fact.Present.PublishedAt, fact.PublishedAt); err != nil {
		return err
	}
	if err := checkCommentPresentField("parent_comment_id", fact.Present.ParentCommentID, fact.ParentCommentID); err != nil {
		return err
	}
	if fact.Body == nil || len([]rune(strings.TrimSpace(*fact.Body))) < 1 ||
		len([]rune(strings.TrimSpace(*fact.Body))) > commentContentMax {
		return validation("评论正文须为 1..5000 码点")
	}
	if fact.Present.PublishedAt && fact.PublishedAt != nil {
		if _, err := time.Parse(time.RFC3339, *fact.PublishedAt); err != nil {
			return validation("comment 事实的发布时间不是 RFC3339")
		}
	}
	return nil
}

func checkCommentPresentField(name string, present bool, value *string) error {
	if present && (value == nil || strings.TrimSpace(*value) == "") {
		return validation("comment 事实声明 " + name + " present 但缺少字段值")
	}
	if !present && value != nil {
		return validation("comment 事实未声明 " + name + " present 却携带字段值")
	}
	return nil
}

// ingestPlatformCommentResultTx 把**一条**评论事实写入 comment_inbox。
// 返回确定性主键与是否真的插入（重复上报时 inserted=false，不报错、不重复建行）。
// 调用方持有事务；本函数不开事务、不发 HTTP、不做任何发送动作。
func ingestPlatformCommentResultTx(ctx context.Context, tx pgx.Tx, result platformCommentResult,
	workspaceID, accountID uuid.UUID, capturedAt time.Time) (string, bool, error) {
	if err := validatePlatformCommentResult(result); err != nil {
		return "", false, err
	}
	fact := result.Items[0]
	if err := validatePlatformCommentFact(fact); err != nil {
		return "", false, err
	}
	id := platformCommentDedupeID(result.Platform, result.ExternalAccountKey, fact.CommentID)
	parsedID, err := uuid.Parse(id)
	if err != nil {
		return "", false, err
	}
	if workspaceID == uuid.Nil || accountID == uuid.Nil {
		return "", false, validation("comment 入库缺少工作区或账号范围")
	}
	if capturedAt.IsZero() {
		capturedAt = time.Now()
	}
	// author_alias 留空、work_id 留空、created_by 留空：本地链路不冒充用户手工录入，
	// 不持久化平台昵称，也不猜测外部笔记与本地 work 的绑定关系。
	tag, err := tx.Exec(ctx, `INSERT INTO comment_inbox
		(id,workspace_id,account_id,work_id,author_alias,content,captured_at,created_by)
		VALUES ($1,$2,$3,NULL,'',$4,$5,NULL)
		ON CONFLICT (id) DO NOTHING`, parsedID, workspaceID, accountID,
		strings.TrimSpace(*fact.Body), capturedAt)
	if err != nil {
		return "", false, err
	}
	return parsedID.String(), tag.RowsAffected() == 1, nil
}
