package app

import (
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ops/internal/platformfmt"
)

// importFormatForPlatform 返回平台声明可导入（Def.Import）的 available 形态；无则返回空串。
// D-232：旧文导入按平台能力放行，不再要求账号默认形态等于导入形态。
func importFormatForPlatform(platform string) string {
	for _, def := range platformfmt.Formats(platform, false) {
		if def.Import {
			return def.Key
		}
	}
	return ""
}

func (s *Server) importPastedWork(w http.ResponseWriter, r *http.Request) error {
	a, err := s.accountFromPath(r)
	if err != nil {
		return err
	}
	importFormat := importFormatForPlatform(a.Platform)
	if importFormat == "" {
		return validation("该平台不支持旧文导入")
	}
	if a.Status != "active" {
		return stateInvalid("账号已停用，不能导入作品")
	}
	var in struct {
		ConfirmPublished bool   `json:"confirm_published"`
		Title            string `json:"title"`
		PublishedDate    string `json:"published_date"`
		Sections         []struct {
			Heading   string `json:"heading"`
			ContentMD string `json:"content_md"`
		} `json:"sections"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !in.ConfirmPublished {
		return humanStep("published_import", "请确认这篇旧文已经由你在平台上发表")
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		return validationFields("请填写作品标题", map[string]string{"title": "请填写作品标题"})
	}
	in.Title = truncateRunes(in.Title, 64)
	if len(in.Sections) == 0 {
		return validation("正文至少需要一个非空段落")
	}
	for i := range in.Sections {
		in.Sections[i].Heading = strings.TrimSpace(in.Sections[i].Heading)
		in.Sections[i].ContentMD = strings.TrimSpace(in.Sections[i].ContentMD)
		if in.Sections[i].ContentMD == "" {
			return validation("正文段落不能为空")
		}
	}

	var publishedAt *time.Time
	if strings.TrimSpace(in.PublishedDate) != "" {
		at, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(in.PublishedDate), s.loc)
		if err != nil {
			return validationFields("发布日期格式不正确", map[string]string{"published_date": "请选择有效日期"})
		}
		publishedAt = &at
	}

	var id uuid.UUID
	err = s.withTx(r.Context(), func(tx pgx.Tx) error {
		// NW-E1：导入也走 insertWorkTx，统一停用账号校验、默认主题与创建审计。
		// D-232：固定导入形态，Requested 与 SourceFormat 同为平台 Import 形态，不受账号默认形态限制。
		created, err := s.insertWorkTx(r.Context(), tx, a, nil, in.Title, importFormat, importFormat, "", "import", nil)
		if err != nil {
			return err
		}
		id = created
		for i, section := range in.Sections {
			if _, err := tx.Exec(r.Context(), `INSERT INTO work_section (work_id, position, heading, key_point, content_md, origin)
				VALUES ($1,$2,$3,$3,$4,'human')`, id, i+1, section.Heading, section.ContentMD); err != nil {
				return err
			}
		}
		return s.setWorkPublished(r.Context(), tx, id, "", publishedAt)
	})
	if err != nil {
		return err
	}
	s.audit(r.Context(), "work_import", "work", id.String(), "ok", map[string]any{"account_id": a.ID.String()})
	return s.writeWork(w, r, id)
}
