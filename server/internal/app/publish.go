package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/microcosm-cc/bluemonday"

	"ops/internal/platformfmt"
	"ops/internal/secure"
	"ops/internal/wechat"
)

// Default 后台待办 checklists stored on first push / pack (EX-I-01).
const wechatTodos = `[{"key":"preview","label":"在后台预览，检查排版是否正常","done":false},{"key":"original","label":"按需设置原创声明（接口不支持，只能在后台设置）","done":false},{"key":"ai","label":"内容使用了 AI 辅助时，按平台要求做 AI 内容声明","done":false},{"key":"backfill","label":"发表后回到这里回填链接","done":false}]`
const xhsTodos = `[{"key":"images","label":"按顺序上传图片","done":false},{"key":"ai","label":"在「笔记内容声明」中勾选 AI 合成内容（如适用）","done":false},{"key":"backfill","label":"发布后回到这里回填链接","done":false}]`

func (s *Server) todayPushCount(ctx context.Context, accountID uuid.UUID) (int, error) {
	var n int
	err := s.db.QueryRow(ctx, `SELECT count(*) FROM push_record WHERE account_id=$1 AND status='ok' AND created_at >= $2`, accountID, s.today()).Scan(&n)
	return n, err
}

func (s *Server) pushPreview(w http.ResponseWriter, r *http.Request) error {
	// RC-17 / D1：预览是写入草稿的前置数据，权限须与写入一致，viewer 只读不能读取。
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	// D-232：发布通道由注册表 Def.PublishChannel 决定，不再按平台名硬编码分支。
	previewChannel, found := platformfmt.PublishChannel(m.Account.Platform, m.ContentFormat)
	if !found || (previewChannel != platformfmt.ChannelWechatNewsDraft && previewChannel != platformfmt.ChannelWechatNewspicDraft) {
		return validation("只有公众号作品可以写入草稿")
	}
	ctx := r.Context()
	var fieldsRaw, coverCrops []byte
	var draftMediaID *string
	var coverAssetID *uuid.UUID
	var status, title, summary, contentFormat string
	var revision, assetCount, panelImages int
	err = s.db.QueryRow(ctx, `SELECT w.wechat_fields, w.status, w.revision, w.wechat_draft_media_id,
		(SELECT count(*) FROM asset WHERE work_id=w.id), w.cover_asset_id, w.cover_crops, w.title, w.summary, w.content_format,
		CASE WHEN w.content_format='card_post' THEN
			(SELECT count(*) FROM work_card WHERE work_id=w.id AND image_asset_id IS NOT NULL)
		ELSE (SELECT count(*) FROM comic_panel WHERE work_id=w.id AND asset_id IS NOT NULL) END
		FROM work w WHERE w.id=$1 AND w.deleted_at IS NULL
		AND EXISTS (SELECT 1 FROM platform_account a WHERE a.id=w.account_id AND a.workspace_id=$2)`,
		m.ID, ident(ctx).WorkspaceID).Scan(&fieldsRaw, &status, &revision, &draftMediaID,
		&assetCount, &coverAssetID, &coverCrops, &title, &summary, &contentFormat, &panelImages)
	if err != nil {
		return err
	}
	count, err := s.todayPushCount(ctx, m.Account.ID)
	if err != nil {
		return err
	}
	hasCompletedCheck, materialBasisStale, checkRevisionStale, err := s.latestMaterialBasisState(ctx, s.db, m.ID)
	if err != nil {
		return err
	}
	mode := "new"
	if draftMediaID != nil {
		mode = "overwrite"
	}
	var fields WechatDefaults
	_ = json.Unmarshal(fieldsRaw, &fields)
	return ok(w, map[string]any{
		"mode":                 mode,
		"today_count":          count,
		"daily_limit":          m.Account.DailyPushLimit,
		"fields":               fields,
		"credential":           m.Account.Credential,
		"status":               status,
		"revision":             revision,
		"backend_url":          s.backendURL(),
		"can_push":             (status == "ready" || status == "pushed") && hasCompletedCheck && !materialBasisStale && !checkRevisionStale,
		"material_basis_stale": materialBasisStale,
		"check_revision_stale": checkRevisionStale,
		"asset_count":          assetCount,
		"cover_asset":          coverAssetID,
		"cover_crops":          json.RawMessage(coverCrops),
		"title":                title,
		"summary":              summary,
		"content_format":       contentFormat,
		"panel_images":         panelImages,
	})
}

func (s *Server) backendURL() string {
	if s.cfg.Dev {
		return "http://" + s.cfg.MockListen + "/mock/drafts"
	}
	return "https://mp.weixin.qq.com/"
}

var htmlPolicy = func() *bluemonday.Policy {
	p := bluemonday.UGCPolicy()
	p.AllowAttrs("style").Globally()
	// 这份 CSS 属性清单与前端 `renderer/lib/render-policy.ts` 的 allowedStyleProps 保持一致（ED-08）：
	// 前端合并主题样式时会先丢掉服务端不认的属性，避免「预览有样式、推送被洗掉」。
	p.AllowStyles("color", "background-color", "font-size", "font-weight", "font-style", "line-height", "letter-spacing",
		"text-align", "text-decoration", "margin", "margin-top", "margin-bottom", "margin-left", "margin-right",
		"padding", "padding-top", "padding-bottom", "padding-left", "padding-right", "border", "border-left", "border-bottom",
		"border-top", "border-radius", "display", "width", "max-width", "height", "word-break", "white-space", "font-family",
		"box-sizing", "overflow-wrap", "list-style-type", "background",
		// 表格/代码块渲染（ED-06）需要这几个属性，否则预览里的表格会丢合并边框
		"border-collapse", "caption-side", "overflow-x").Globally()
	p.AllowElements("section", "span")
	p.AllowAttrs("src", "alt", "data-asset").OnElements("img")
	p.AllowURLSchemes("http", "https")
	p.AllowRelativeURLs(true)
	return p
}()

var imgSrcRe = regexp.MustCompile(`(<img[^>]*?\ssrc=")([^"]+)(")`)

type pushInput struct {
	HTML             string         `json:"html"`
	Revision         int            `json:"revision"`
	Fields           WechatDefaults `json:"fields"`
	OverwriteChoice  string         `json:"overwrite_choice"`
	ConfirmOverLimit bool           `json:"confirm_over_limit"`
}

type pushFail struct {
	step string
	err  error
}

func draftHash(content string) string { return secure.SHA256Hex([]byte(strings.TrimSpace(content))) }

// pushWechat writes exactly one work into the draft box (H-05). There is no publish call (H-06).
// cleanupPushRecord 删除中间态 push_record（need_choice / 重置分支）。
// BE-02：删除失败记 Warn（残留行会让下一次推送撞唯一约束或显示过期状态），
// 不改变调用方控制流。
func (s *Server) cleanupPushRecord(ctx context.Context, recordID uuid.UUID) {
	started := s.now()
	if _, err := s.db.Exec(ctx, `DELETE FROM push_record WHERE id=$1`, recordID); err != nil {
		s.observeFailure(ctx, slog.LevelWarn, "推送中间记录删除失败", observeFields{
			ErrorCode: "push_cleanup_failed", Route: "internal/publish/cleanup",
			Started: started, Extras: map[string]any{"record": recordID.String(), "err": err.Error()},
		})
	}
}

func (s *Server) pushWechat(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	// 示例账号只体验写作与预览，绝不写真实平台草稿（服务端硬闸门，不依赖前端隐藏按钮）。
	if m.Account.IsDemo {
		return demoAccountWriteError()
	}
	// D-232：按 Def.PublishChannel 分派发布处理器；planned/未注册形态不可达。
	channel, ok := platformfmt.PublishChannel(m.Account.Platform, m.ContentFormat)
	if !ok || (channel != platformfmt.ChannelWechatNewsDraft && channel != platformfmt.ChannelWechatNewspicDraft) {
		return validation("只有公众号作品可以写入草稿")
	}
	var in pushInput
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	wk, err := s.loadWork(ctx, m.ID)
	if err != nil {
		return err
	}
	if wk.Status == "reviewing" {
		return humanStep("H-09", "这篇作品需要审阅，审阅通过后才能写入草稿")
	}
	if wk.Status != "ready" && wk.Status != "pushed" {
		return humanStep("H-04", "发布前检查还没有全部确认，不能写入草稿")
	}
	if in.Revision != wk.Revision {
		return stateInvalid("内容在检查后又修改过，请重新检查")
	}
	if m.Account.Credential == nil || m.Account.Credential.State == "not_configured" {
		return apiErr(409, "wechat_error", "公众号凭证未配置，请到「设置 → 平台账号」填写 AppID 和 AppSecret")
	}
	if channel == platformfmt.ChannelWechatNewspicDraft {
		// 图片消息草稿：公众号 card_post / comic（保留 pushNewspic 语义）。
		return s.pushNewspic(w, r, m, wk, in)
	}
	if wk.CoverAssetID == nil || len(wk.CoverCrops) == 0 {
		return validation("请先设置封面")
	}
	switch {
	case strings.TrimSpace(wk.Title) == "" || runeLen(wk.Title) > 32:
		return validation("标题需要 1 到 32 字")
	case runeLen(in.Fields.Author) > 16:
		return validation("作者不能超过 16 个字")
	case runeLen(wk.Summary) > 120:
		return validation("摘要不能超过 120 字")
	case len(in.Fields.SourceURL) > 1024:
		return validation("阅读原文链接不能超过 1KB")
	}
	content := htmlPolicy.Sanitize(in.HTML)
	if runeLen(content) >= 20000 || len(content) >= 1<<20 {
		return validation("排版后的正文超出公众号限制（需少于 2 万字符、小于 1MB）")
	}
	record, err := s.reserveWechatPush(ctx, m, wk, in, "add")
	if err != nil {
		return err
	}
	recordID, count, overLimit := record.ID, record.Count, record.OverLimit

	sse := newSSE(w)
	step := func(name, status string, cur, total int) {
		sse.send("step", map[string]any{"name": name, "status": status, "current": cur, "total": total})
	}
	action := "add"
	fail := func(f pushFail) {
		code, msg := "", f.err.Error()
		var we *wechat.Error
		if errors.As(f.err, &we) {
			code, msg = fmt.Sprint(we.Code), we.Readable()
			if we.Code == 40164 {
				msg += "（需要添加的 IP：" + s.egressHint() + "）"
			}
		}
		var ae *APIError
		if errors.As(f.err, &ae) {
			msg = ae.Message
		}
		started := s.now()
		if _, err := s.db.Exec(context.WithoutCancel(ctx), `UPDATE push_record SET status='failed', action=$2, failed_step=$3, error_code=$4, error_message=$5 WHERE id=$1`,
			recordID, action, f.step, code, truncate(msg, 500)); err != nil {
			s.observeFailure(ctx, slog.LevelError, "推送失败状态落库失败", observeFields{
				Action: "push_status_persist", TargetType: "push_record", TargetID: recordID.String(),
				ErrorCode: "push_status_write_failed", Route: "internal/publish/push_status",
				Started: started, Extras: map[string]any{"record": recordID.String(), "step": f.step, "err": err.Error()},
			})
		}
		s.audit(ctx, "wechat_push", "work", m.ID.String(), "failed", map[string]any{"step": f.step, "code": code})
		sse.send("error", map[string]any{"code": "wechat_error", "message": msg, "detail": map[string]string{"step": f.step, "errcode": code}})
	}

	token, err := s.accessToken(ctx, m.Account.ID, false)
	if err != nil {
		fail(pushFail{"token", err})
		return nil
	}
	call := func(fn func(tok string) error) error {
		err := fn(token)
		var we *wechat.Error
		if errors.As(err, &we) && we.TokenExpired() {
			if token, err = s.accessToken(ctx, m.Account.ID, true); err != nil {
				return err
			}
			return fn(token)
		}
		return err
	}

	// 后台修改检测（D-033、E-18）
	draftID := ""
	if wk.WechatDraftMediaID != nil {
		draftID = *wk.WechatDraftMediaID
	}
	if draftID != "" && in.OverwriteChoice != "new" {
		step("check_backend", "running", 0, 0)
		var stored *string
		_ = s.db.QueryRow(ctx, `SELECT wechat_draft_hash FROM work WHERE id=$1`, m.ID).Scan(&stored)
		var item *wechat.DraftItem
		getErr := call(func(tok string) error {
			var e error
			item, e = s.wx.DraftGet(ctx, tok, draftID)
			return e
		})
		var we *wechat.Error
		if errors.As(getErr, &we) && we.Code == 40007 {
			s.cleanupPushRecord(ctx, recordID)
			sse.send("need_choice", map[string]any{"reason": "missing", "message": "原草稿已不在草稿箱，可能已经发表或被删除。可以回填已发布，或新建一篇草稿（计入当日次数）。"})
			return nil
		}
		changed := getErr != nil || stored == nil || draftHash(item.Content) != *stored
		if changed && in.OverwriteChoice != "overwrite" {
			s.cleanupPushRecord(ctx, recordID)
			sse.send("need_choice", map[string]any{"reason": "modified", "message": "这篇草稿在公众号后台被修改过（或无法确认是否修改过），覆盖会丢失后台的修改。"})
			return nil
		}
		step("check_backend", "done", 0, 0)
	}
	if draftID != "" && in.OverwriteChoice == "new" {
		draftID = ""
	}

	// 正文图片：uploadimg 并替换链接，按 sha256 复用缓存（E-04）。
	// BE-06（docs/33 §4.1 DEV-P03 / §11.3）：对「未命中缓存」的图片做有界并发（上限 4）。
	// 语义硬约束（docs/33 验收）：失败语义不变（任一图失败→pushFail("upload_images")，
	// 不创建草稿）；幂等不变（同 sha256 只上传一次，缓存 key 含 account_id，跨工作区不串）；
	// 进度事件顺序无关（SSE 消费方只看计数）；token 过期重试复用 cachedMedia 内的 call()。
	matches := imgSrcRe.FindAllStringSubmatch(content, -1)
	total := len(matches)
	replaced := map[string]string{}
	// 第一遍（串行、无网络）：收集去重后需要上传的 src 与对应 asset 行；
	// 外链/已删除图沿用原失败语义立即返回。
	type pendingUpload struct {
		src string
		ar  *assetRow
	}
	var pending []pendingUpload
	seenSrc := map[string]bool{}
	for i, mm := range matches {
		src := mm[2]
		step("upload_images", "running", i+1, total)
		if seenSrc[src] {
			continue
		}
		seenSrc[src] = true
		aid, isAsset := assetIDFromURL(src)
		if !isAsset {
			fail(pushFail{"upload_images", validation("正文中有外部图片链接，微信会过滤外部图片，请改为上传图片")})
			return nil
		}
		ar, err := s.assetRow(ctx, aid)
		if err != nil {
			fail(pushFail{"upload_images", validation("正文引用的图片已被删除")})
			return nil
		}
		pending = append(pending, pendingUpload{src: src, ar: ar})
	}
	// 第二遍（有界并发）：只上传未命中缓存的图；命中缓存的直接进 replaced。
	// 幂等护栏（BE-06 反例 2）：同 sha256 在池内只占一个上传位——先到者上传落缓存，
	// 其余同哈希等待后查缓存复用，绝不并发重传。
	const uploadConcurrency = 4
	var (
		uploadMu  sync.Mutex
		uploadErr error
		wg        sync.WaitGroup
		sem       = make(chan struct{}, uploadConcurrency)
		inflight  = map[string][]chan struct{}{} // sha256 → 等待已在上传的同哈希完成
	)
	uploadOne := func(p pendingUpload) (string, error) {
		uploadMu.Lock()
		if _, waiting := inflight[p.ar.SHA256]; waiting {
			// 已有同哈希在上传：排队等它完成，然后查缓存复用。
			ch := make(chan struct{})
			inflight[p.ar.SHA256] = append(inflight[p.ar.SHA256], ch)
			uploadMu.Unlock()
			<-ch
			url, cached, cerr := s.cachedMediaURL(ctx, m.Account.ID, p.ar, "content_image")
			if cerr == nil && cached {
				return url, nil
			}
			// 极端：先到者失败未落缓存——按失败传播（同哈希同结果，幂等）。
			if uploadErr != nil {
				return "", uploadErr
			}
			return "", fmt.Errorf("wechat_error: same-hash upload did not populate cache")
		}
		inflight[p.ar.SHA256] = nil
		uploadMu.Unlock()
		url, err := s.cachedMedia(ctx, m.Account.ID, p.ar, "content_image", call)
		uploadMu.Lock()
		waiters := inflight[p.ar.SHA256]
		delete(inflight, p.ar.SHA256)
		if err != nil && uploadErr == nil {
			uploadErr = err
		}
		uploadMu.Unlock()
		for _, ch := range waiters {
			close(ch)
		}
		return url, err
	}
	for _, p := range pending {
		if url, cached, cerr := s.cachedMediaURL(ctx, m.Account.ID, p.ar, "content_image"); cerr == nil && cached {
			uploadMu.Lock()
			replaced[p.src] = url
			uploadMu.Unlock()
			continue
		}
		wg.Add(1)
		go func(p pendingUpload) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			url, err := uploadOne(p)
			uploadMu.Lock()
			defer uploadMu.Unlock()
			if err != nil {
				if uploadErr == nil {
					uploadErr = err
				}
				return
			}
			replaced[p.src] = url
		}(p)
	}
	wg.Wait()
	if uploadErr != nil {
		fail(pushFail{"upload_images", uploadErr})
		return nil
	}
	content = imgSrcRe.ReplaceAllStringFunc(content, func(tag string) string {
		mm := imgSrcRe.FindStringSubmatch(tag)
		if u, ok := replaced[mm[2]]; ok {
			return strings.Replace(tag, mm[2], u, 1)
		}
		return tag
	})
	step("upload_images", "done", total, total)

	// 封面：永久素材 + cover_info 裁剪坐标（F-013）。
	step("upload_cover", "running", 0, 0)
	coverRow, err := s.assetRow(ctx, *wk.CoverAssetID)
	if err != nil {
		fail(pushFail{"upload_cover", validation("封面图片已被删除，请重新设置封面")})
		return nil
	}
	thumbID, err := s.cachedMedia(ctx, m.Account.ID, coverRow, "image", call)
	if err != nil {
		fail(pushFail{"upload_cover", err})
		return nil
	}
	step("upload_cover", "done", 0, 0)

	var crops map[string]cropBox
	_ = json.Unmarshal(wk.CoverCrops, &crops)
	article := wechat.Article{
		ArticleType: "news", Title: wk.Title, Author: in.Fields.Author, Digest: wk.Summary, Content: content,
		ContentSourceURL: in.Fields.SourceURL, ThumbMediaID: thumbID,
		NeedOpenComment: b2i(in.Fields.OpenComment), OnlyFansCanComment: b2i(in.Fields.FansOnlyComment),
	}
	article.CoverInfo = &struct {
		CropPercentList []wechat.Crop `json:"crop_percent_list"`
	}{}
	for _, ratio := range []string{"2.35_1", "1_1"} {
		if c, ok := crops[ratio]; ok {
			article.CoverInfo.CropPercentList = append(article.CoverInfo.CropPercentList, wechat.Crop{Ratio: ratio,
				X1: fmt.Sprintf("%.4f", c.X1), Y1: fmt.Sprintf("%.4f", c.Y1), X2: fmt.Sprintf("%.4f", c.X2), Y2: fmt.Sprintf("%.4f", c.Y2)})
		}
	}

	step("write_draft", "running", 0, 0)
	writeDraft := func(tok string) error {
		if draftID == "" {
			var e error
			draftID, e = s.wx.DraftAdd(ctx, tok, article)
			return e
		}
		action = "update"
		return s.wx.DraftUpdate(ctx, tok, draftID, article)
	}
	err = call(writeDraft)
	if wechatErrorCode(err, 40007) {
		if draftID != "" {
			checkErr := call(func(tok string) error {
				_, e := s.wx.DraftGet(ctx, tok, draftID)
				return e
			})
			if wechatErrorCode(checkErr, 40007) {
				s.cleanupPushRecord(ctx, recordID)
				sse.send("need_choice", map[string]any{"reason": "missing", "message": "原草稿已不在草稿箱，可能已经发表或被删除。可以回填已发布，或新建一篇草稿（计入当日次数）。"})
				return nil
			}
			if checkErr != nil {
				fail(pushFail{"check_backend", checkErr})
				return nil
			}
		}
		ids, refreshErr := s.refreshCachedMedia(ctx, m.Account.ID, []*assetRow{coverRow}, []string{thumbID}, "image", call)
		if refreshErr != nil {
			fail(pushFail{"upload_cover", refreshErr})
			return nil
		}
		article.ThumbMediaID = ids[0]
		err = call(writeDraft)
	}
	if err != nil {
		fail(pushFail{"write_draft", err})
		return nil
	}
	step("write_draft", "done", 0, 0)

	var hash *string
	_ = call(func(tok string) error {
		item, e := s.wx.DraftGet(ctx, tok, draftID)
		if e == nil {
			h := draftHash(item.Content)
			hash = &h
		}
		return e
	})
	fieldsJSON, _ := json.Marshal(in.Fields)
	if _, err := s.db.Exec(context.WithoutCancel(ctx), `UPDATE work SET status='pushed', wechat_draft_media_id=$2, wechat_draft_hash=$3, wechat_fields=$4, updated_at=now(), post_push_todos=CASE WHEN post_push_todos='[]'::jsonb THEN '`+wechatTodos+`'::jsonb ELSE post_push_todos END WHERE id=$1`,
		m.ID, draftID, hash, fieldsJSON); err != nil {
		sse.fail(err)
		return nil
	}
	started := s.now()
	if _, err := s.db.Exec(context.WithoutCancel(ctx), `UPDATE push_record SET status='ok', action=$2, draft_media_id=$3 WHERE id=$1`, recordID, action, draftID); err != nil {
		s.observeFailure(ctx, slog.LevelError, "推送成功状态落库失败", observeFields{
			Action: "push_status_persist", TargetType: "push_record", TargetID: recordID.String(),
			ErrorCode: "push_status_write_failed", Route: "internal/publish/push_status",
			Started: started, Extras: map[string]any{"record": recordID.String(), "err": err.Error()},
		})
	}
	s.audit(ctx, "wechat_push", "work", m.ID.String(), "ok", map[string]any{"action": action, "over_limit": overLimit})
	sse.send("done", map[string]any{"action": action, "draft_media_id": draftID, "backend_url": s.backendURL(), "today_count": count + 1})
	return nil
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

// pushNewspic writes a comic (or image-set) work as a WeChat newspic draft (FR-M10-03, F-012/F-013).
func (s *Server) pushNewspic(w http.ResponseWriter, r *http.Request, m *workMeta, wk *Work, in pushInput) error {
	ctx := r.Context()
	// 漫画与图文卡片都走图片消息草稿：图片分别来自分格回传图与卡片配图。
	var imageAssets []*assetRow
	var content string
	if wk.ContentFormat == "comic" {
		for _, p := range wk.Panels {
			if p.AssetID == nil {
				return validation("每一格都需要回传图片后才能写入图片消息草稿")
			}
			ar, err := s.assetRow(ctx, *p.AssetID)
			if err != nil {
				return validation("分格图片已被删除，请重新上传")
			}
			imageAssets = append(imageAssets, ar)
		}
		content = comicPlainText(wk.Panels)
	} else {
		for _, c := range wk.Cards {
			if c.ImageAssetID == nil {
				return validation("每张卡片都需要生成配图后才能写入图片消息草稿")
			}
			ar, err := s.assetRow(ctx, *c.ImageAssetID)
			if err != nil {
				return validation("卡片配图已被删除，请重新生成")
			}
			imageAssets = append(imageAssets, ar)
		}
		content = cardPlainText(wk.Cards)
	}
	if n := len(imageAssets); n < 1 || n > 20 {
		return validation("图片消息需要 1 到 20 张图")
	}
	switch {
	case strings.TrimSpace(wk.Title) == "" || runeLen(wk.Title) > 32:
		return validation("标题需要 1 到 32 字")
	case runeLen(in.Fields.Author) > 16:
		return validation("作者不能超过 16 个字")
	case len(in.Fields.SourceURL) > 1024:
		return validation("阅读原文链接不能超过 1KB")
	}
	if content == "" {
		content = wk.Title
	}
	if runeLen(content) >= 20000 || len(content) >= 1<<20 {
		return validation("图片消息正文超出公众号限制（需少于 2 万字符、小于 1MB）")
	}
	record, err := s.reserveWechatPush(ctx, m, wk, in, "newspic")
	if err != nil {
		return err
	}
	recordID, count := record.ID, record.Count

	sse := newSSE(w)
	step := func(name, status string, cur, total int) {
		sse.send("step", map[string]any{"name": name, "status": status, "current": cur, "total": total})
	}
	action := "newspic"
	fail := func(f pushFail) {
		code, msg := "", f.err.Error()
		var we *wechat.Error
		if errors.As(f.err, &we) {
			code, msg = fmt.Sprint(we.Code), we.Readable()
			if we.Code == 40164 {
				msg += "（需要添加的 IP：" + s.egressHint() + "）"
			}
		}
		var ae *APIError
		if errors.As(f.err, &ae) {
			msg = ae.Message
		}
		started := s.now()
		if _, err := s.db.Exec(context.WithoutCancel(ctx), `UPDATE push_record SET status='failed', action=$2, failed_step=$3, error_code=$4, error_message=$5 WHERE id=$1`,
			recordID, action, f.step, code, truncate(msg, 500)); err != nil {
			s.observeFailure(ctx, slog.LevelError, "推送失败状态落库失败", observeFields{
				Action: "push_status_persist", TargetType: "push_record", TargetID: recordID.String(),
				ErrorCode: "push_status_write_failed", Route: "internal/publish/push_status",
				Started: started, Extras: map[string]any{"record": recordID.String(), "step": f.step, "err": err.Error()},
			})
		}
		s.audit(ctx, "wechat_push", "work", m.ID.String(), "failed", map[string]any{"step": f.step, "code": code, "kind": "newspic"})
		sse.send("error", map[string]any{"code": "wechat_error", "message": msg, "detail": map[string]string{"step": f.step, "errcode": code}})
	}

	token, err := s.accessToken(ctx, m.Account.ID, false)
	if err != nil {
		fail(pushFail{"token", err})
		return nil
	}
	call := func(fn func(tok string) error) error {
		err := fn(token)
		var we *wechat.Error
		if errors.As(err, &we) && we.TokenExpired() {
			if token, err = s.accessToken(ctx, m.Account.ID, true); err != nil {
				return err
			}
			return fn(token)
		}
		return err
	}

	draftID := ""
	if wk.WechatDraftMediaID != nil {
		draftID = *wk.WechatDraftMediaID
	}
	if draftID != "" && in.OverwriteChoice != "new" {
		step("check_backend", "running", 0, 0)
		var stored *string
		_ = s.db.QueryRow(ctx, `SELECT wechat_draft_hash FROM work WHERE id=$1`, m.ID).Scan(&stored)
		var item *wechat.DraftItem
		getErr := call(func(tok string) error {
			var e error
			item, e = s.wx.DraftGet(ctx, tok, draftID)
			return e
		})
		var we *wechat.Error
		if errors.As(getErr, &we) && we.Code == 40007 {
			s.cleanupPushRecord(ctx, recordID)
			sse.send("need_choice", map[string]any{"reason": "missing", "message": "原草稿已不在草稿箱，可能已经发表或被删除。可以回填已发布，或新建一篇草稿（计入当日次数）。"})
			return nil
		}
		changed := getErr != nil || stored == nil || draftHash(item.Content) != *stored
		if changed && in.OverwriteChoice != "overwrite" {
			s.cleanupPushRecord(ctx, recordID)
			sse.send("need_choice", map[string]any{"reason": "modified", "message": "这篇草稿在公众号后台被修改过（或无法确认是否修改过），覆盖会丢失后台的修改。"})
			return nil
		}
		step("check_backend", "done", 0, 0)
	}
	if draftID != "" && in.OverwriteChoice == "new" {
		draftID = ""
	}

	imageList := make([]wechat.ImageListItem, 0, len(imageAssets))
	imageIDs := make([]string, 0, len(imageAssets))
	for i, ar := range imageAssets {
		step("upload_images", "running", i+1, len(imageAssets))
		mediaID, err := s.cachedMedia(ctx, m.Account.ID, ar, "image", call)
		if err != nil {
			fail(pushFail{"upload_images", err})
			return nil
		}
		imageList = append(imageList, wechat.ImageListItem{ImageMediaID: mediaID})
		imageIDs = append(imageIDs, mediaID)
	}
	step("upload_images", "done", len(imageAssets), len(imageAssets))

	article := wechat.Article{
		ArticleType: "newspic", Title: wk.Title, Author: in.Fields.Author, Content: content,
		ContentSourceURL: in.Fields.SourceURL,
		NeedOpenComment:  b2i(in.Fields.OpenComment), OnlyFansCanComment: b2i(in.Fields.FansOnlyComment),
		ImageInfo: &wechat.ImageInfo{ImageList: imageList},
	}
	// First image is the cover; optional 1:1 crop from first panel if cover_crops present.
	if len(wk.CoverCrops) > 0 {
		var crops map[string]cropBox
		_ = json.Unmarshal(wk.CoverCrops, &crops)
		article.CoverInfo = &struct {
			CropPercentList []wechat.Crop `json:"crop_percent_list"`
		}{}
		for _, ratio := range []string{"1_1", "16_9", "2.35_1"} {
			if c, ok := crops[ratio]; ok {
				article.CoverInfo.CropPercentList = append(article.CoverInfo.CropPercentList, wechat.Crop{Ratio: ratio,
					X1: fmt.Sprintf("%.4f", c.X1), Y1: fmt.Sprintf("%.4f", c.Y1), X2: fmt.Sprintf("%.4f", c.X2), Y2: fmt.Sprintf("%.4f", c.Y2)})
			}
		}
	}

	step("write_draft", "running", 0, 0)
	writeDraft := func(tok string) error {
		if draftID == "" {
			var e error
			draftID, e = s.wx.DraftAdd(ctx, tok, article)
			return e
		}
		action = "update"
		return s.wx.DraftUpdate(ctx, tok, draftID, article)
	}
	err = call(writeDraft)
	if wechatErrorCode(err, 40007) {
		if draftID != "" {
			checkErr := call(func(tok string) error {
				_, e := s.wx.DraftGet(ctx, tok, draftID)
				return e
			})
			if wechatErrorCode(checkErr, 40007) {
				s.cleanupPushRecord(ctx, recordID)
				sse.send("need_choice", map[string]any{"reason": "missing", "message": "原草稿已不在草稿箱，可能已经发表或被删除。可以回填已发布，或新建一篇草稿（计入当日次数）。"})
				return nil
			}
			if checkErr != nil {
				fail(pushFail{"check_backend", checkErr})
				return nil
			}
		}
		imageIDs, err = s.refreshCachedMedia(ctx, m.Account.ID, imageAssets, imageIDs, "image", call)
		if err != nil {
			fail(pushFail{"upload_images", err})
			return nil
		}
		for i := range imageList {
			imageList[i].ImageMediaID = imageIDs[i]
		}
		article.ImageInfo.ImageList = imageList
		err = call(writeDraft)
	}
	if err != nil {
		fail(pushFail{"write_draft", err})
		return nil
	}
	step("write_draft", "done", 0, 0)

	var hash *string
	_ = call(func(tok string) error {
		item, e := s.wx.DraftGet(ctx, tok, draftID)
		if e == nil {
			h := draftHash(item.Content)
			hash = &h
		}
		return e
	})
	fieldsJSON, _ := json.Marshal(in.Fields)
	if _, err := s.db.Exec(context.WithoutCancel(ctx), `UPDATE work SET status='pushed', wechat_draft_media_id=$2, wechat_draft_hash=$3, wechat_fields=$4, updated_at=now(), post_push_todos=CASE WHEN post_push_todos='[]'::jsonb THEN '`+wechatTodos+`'::jsonb ELSE post_push_todos END WHERE id=$1`,
		m.ID, draftID, hash, fieldsJSON); err != nil {
		sse.fail(err)
		return nil
	}
	started := s.now()
	if _, err := s.db.Exec(context.WithoutCancel(ctx), `UPDATE push_record SET status='ok', action=$2, draft_media_id=$3 WHERE id=$1`, recordID, action, draftID); err != nil {
		s.observeFailure(ctx, slog.LevelError, "推送成功状态落库失败", observeFields{
			Action: "push_status_persist", TargetType: "push_record", TargetID: recordID.String(),
			ErrorCode: "push_status_write_failed", Route: "internal/publish/push_status",
			Started: started, Extras: map[string]any{"record": recordID.String(), "err": err.Error()},
		})
	}
	s.audit(ctx, "wechat_push", "work", m.ID.String(), "ok", map[string]any{"action": action, "kind": "newspic", "images": len(imageList)})
	sse.send("done", map[string]any{"action": action, "draft_media_id": draftID, "backend_url": s.backendURL(), "today_count": count + 1})
	return nil
}

// cachedMediaURL 只查缓存不上传：命中返回 (url_or_media_id, true, nil)；
// 未命中返回 ("", false, nil)；查询出错返回错误（由调用方决定是否回源上传）。
// BE-06：有界并发先并行查缓存，命中的免上传，未命中的才进并发上传池。
func (s *Server) cachedMediaURL(ctx context.Context, accountID uuid.UUID, a *assetRow, kind string) (string, bool, error) {
	var url, mediaID string
	err := s.db.QueryRow(ctx, `SELECT wechat_url, media_id FROM wechat_media_cache WHERE account_id=$1 AND sha256=$2 AND kind=$3`, accountID, a.SHA256, kind).Scan(&url, &mediaID)
	if err != nil {
		return "", false, nil // 未命中（含 ErrNoRows）：交给上传池
	}
	if kind == "content_image" {
		return url, true, nil
	}
	return mediaID, true, nil
}

func (s *Server) cachedMedia(ctx context.Context, accountID uuid.UUID, a *assetRow, kind string, call func(func(string) error) error) (string, error) {
	var url, mediaID string
	err := s.db.QueryRow(ctx, `SELECT wechat_url, media_id FROM wechat_media_cache WHERE account_id=$1 AND sha256=$2 AND kind=$3`, accountID, a.SHA256, kind).Scan(&url, &mediaID)
	if err == nil {
		if kind == "content_image" {
			return url, nil
		}
		return mediaID, nil
	}
	data, err := s.assetBytes(a)
	if err != nil {
		return "", validation("读取图片文件失败")
	}
	name := a.ID.String() + ".jpg"
	if a.Mime == "image/png" {
		name = a.ID.String() + ".png"
	}
	err = call(func(tok string) error {
		var e error
		if kind == "content_image" {
			url, e = s.wx.UploadImg(ctx, tok, name, data)
		} else {
			mediaID, url, e = s.wx.AddImageMaterial(ctx, tok, name, data)
		}
		return e
	})
	if err != nil {
		return "", err
	}
	// BE-02 C 类（确认可忽略）：缓存写失败只影响下次上传速度，不影响正确性；
	// 显式注释替代静默。失败走 ON CONFLICT 语义本身幂等。
	_, _ = s.db.Exec(ctx, `INSERT INTO wechat_media_cache (account_id, sha256, kind, wechat_url, media_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
		accountID, a.SHA256, kind, url, mediaID)
	if kind == "content_image" {
		return url, nil
	}
	return mediaID, nil
}

func (s *Server) refreshCachedMedia(ctx context.Context, accountID uuid.UUID, assets []*assetRow, staleIDs []string, kind string, call func(func(string) error) error) ([]string, error) {
	ids := make([]string, len(assets))
	for i, a := range assets {
		if _, err := s.db.Exec(ctx, `DELETE FROM wechat_media_cache WHERE account_id=$1 AND sha256=$2 AND kind=$3 AND media_id=$4`, accountID, a.SHA256, kind, staleIDs[i]); err != nil {
			return nil, err
		}
		id, err := s.cachedMedia(ctx, accountID, a, kind, call)
		if err != nil {
			return nil, err
		}
		ids[i] = id
	}
	return ids, nil
}

// ---------- 小红书发布包 ----------

func (s *Server) createPack(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		BasisRevision *int `json:"basis_revision"`
	}
	if err := decodeOptional(r, &in); err != nil {
		return err
	}
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	// D-232：发布通道由注册表 Def.PublishChannel 决定，仅 xhs_pack 可生成小红书发布包。
	if channel, ok := platformfmt.PublishChannel(m.Account.Platform, m.ContentFormat); !ok || channel != platformfmt.ChannelXhsPack {
		return validation("只有小红书作品生成发布包")
	}
	if in.BasisRevision != nil && *in.BasisRevision < 1 {
		return validation("作品修订号无效")
	}
	if err := s.withTx(r.Context(), func(tx pgx.Tx) error {
		if err := s.checkWorkRevision(r.Context(), tx, m, in.BasisRevision); err != nil {
			return err
		}
		var status string
		if err := tx.QueryRow(r.Context(), `SELECT status FROM work WHERE id=$1`, m.ID).Scan(&status); err != nil {
			return err
		}
		if status == "reviewing" {
			return humanStep("H-09", "这篇作品需要审阅，审阅通过后才能生成发布包")
		}
		if status != "ready" && status != "packed" {
			return humanStep("H-04", "发布前检查还没有全部确认，不能生成发布包")
		}
		if err := s.checkLatestMaterialBasis(r.Context(), tx, m.ID); err != nil {
			return err
		}
		if status == "ready" {
			_, err := tx.Exec(r.Context(), `UPDATE work SET status='packed', updated_at=now(),
				post_push_todos = CASE WHEN post_push_todos='[]'::jsonb THEN '`+xhsTodos+`'::jsonb ELSE post_push_todos END WHERE id=$1`, m.ID)
			return err
		}
		return nil
	}); err != nil {
		return err
	}
	basis := m.Revision
	if in.BasisRevision != nil {
		basis = *in.BasisRevision
	}
	w.Header().Set("X-OPS-Basis-Revision", strconv.Itoa(basis))
	s.audit(r.Context(), "xhs_pack", "work", m.ID.String(), "ok", nil)
	return s.writeWork(w, r, m.ID)
}

func (s *Server) getPack(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if m.Status != "packed" && m.Status != "published" {
		return stateInvalid("发布包还没有生成")
	}
	return s.writeWork(w, r, m.ID)
}

func (s *Server) setWorkPublished(ctx context.Context, tx pgx.Tx, id uuid.UUID, url string, at *time.Time) error {
	if _, err := tx.Exec(ctx, `UPDATE work SET status='published', published_url=nullif($2,''), published_at=$3, locked=true, updated_at=now(),
		wechat_msgid=coalesce(nullif($4,''), wechat_msgid) WHERE id=$1`, id, url, at, parseWechatMsgID(url)); err != nil {
		return err
	}
	// DEEP-03：旁路标记关联 skill_outcome；失败不阻断发布。
	if err := s.markSkillOutcomesPublishedTx(ctx, tx, id); err != nil {
		slog.Warn("skill_outcome 发布标记失败", "err", err, "work_id", id)
	}
	return s.addVersion(ctx, tx, id, "publish")
}

// markPublished is the only way a work becomes 已发布 (H-07, HC-07).
func (s *Server) markPublished(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	var in publishInput
	if err := decode(r, &in); err != nil {
		return err
	}
	return s.handlePublished(w, r, m.ID, in)
}
