package app

import (
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"ops/internal/platformfmt"
)

// D-05 / UD-05-1/UD-05-2：视频形态跨平台派生建议与分镜脚本模板（beats ↔ 口播稿）。
// 红线：单篇触发、逐篇确认、不批量、不自动发布、不进入定时；派生目标列表只是只读建议，
// 不绕过「planned 平台只展示不可建作品」限制。beats 互转纯函数不触库，候选 beats 不落库，
// 用户确认后仍走既有 PUT /works/{id}/beats。

const (
	maxSliceTitleRunes  = 120
	maxSliceTextRunes   = 500
	maxSliceCandidates  = 12
	scriptBeatsMaxBeats = 30
)

// scriptTimestampRe 识别口播稿章节行首的时间码（mm:ss 或 hh:mm:ss）。
var scriptTimestampRe = regexp.MustCompile(`^(\d{1,2}):(\d{2})(?::(\d{2}))?`)

// formatScriptTimestamp 把秒数格式化为 mm:ss（超过 1 小时用 hh:mm:ss）。
func formatScriptTimestamp(sec float64) string {
	if sec < 0 {
		sec = 0
	}
	total := int(sec + 0.5)
	h := total / 3600
	m := (total % 3600) / 60
	s := total % 60
	if h > 0 {
		return strconv.Itoa(h) + ":" + twoDigits(m) + ":" + twoDigits(s)
	}
	return twoDigits(m) + ":" + twoDigits(s)
}

func twoDigits(v int) string {
	if v < 10 {
		return "0" + strconv.Itoa(v)
	}
	return strconv.Itoa(v)
}

// beatsToScript 把分镜节拍渲染为口播稿 Markdown（章节时间戳 / 画面提示 / 口播文案）。
func beatsToScript(beats []beatRecord) string {
	var b strings.Builder
	b.WriteString("# 口播脚本\n\n")
	for i, beat := range beats {
		title := strings.TrimSpace(beat.ChapterTitle)
		if title == "" {
			title = "第 " + strconv.Itoa(i+1) + " 拍"
		}
		heading := "## "
		if beat.StartSec != nil {
			heading += formatScriptTimestamp(*beat.StartSec) + " "
		}
		b.WriteString(heading + title + "\n")
		if script := strings.TrimSpace(beat.SpokenScript); script != "" {
			b.WriteString("- 口播：" + script + "\n")
		}
		if visual := strings.TrimSpace(beat.VisualCue); visual != "" {
			b.WriteString("- 画面：" + visual + "\n")
		}
		if onScreen := strings.TrimSpace(beat.OnScreenText); onScreen != "" {
			b.WriteString("- 花字：" + onScreen + "\n")
		}
		if interaction := strings.TrimSpace(beat.InteractionCue); interaction != "" {
			b.WriteString("- 互动：" + interaction + "\n")
		}
		b.WriteString("\n")
	}
	return b.String()
}

// scriptDraft 是口播稿解析过程中的单章草稿（未落库）。
type scriptDraft struct {
	title       string
	spoken      string
	visual      string
	onScreen    string
	interaction string
	start       *float64
}

func (d scriptDraft) hasContent() bool {
	return strings.TrimSpace(d.title) != "" || strings.TrimSpace(d.spoken) != "" ||
		strings.TrimSpace(d.visual) != "" || strings.TrimSpace(d.onScreen) != "" ||
		strings.TrimSpace(d.interaction) != ""
}

// scriptToBeats 把口播稿文本 / 分镜脚本解析为候选 beats 列表；返回 proposed beats，
// 不直接落库。无章节标题时按空行段落切分；首拍 hook、末拍 cta，其余 context。
func scriptToBeats(script string) []beatRecord {
	clean := strings.ReplaceAll(strings.TrimSpace(script), "\r", "")
	if clean == "" {
		return []beatRecord{}
	}
	lines := strings.Split(clean, "\n")
	drafts := []scriptDraft{}
	cur := &scriptDraft{}
	flush := func() {
		if cur.hasContent() {
			drafts = append(drafts, *cur)
		}
		cur = &scriptDraft{}
	}
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			// 段落切分：非空草稿在此收口，下一段另起。
			flush()
			continue
		}
		if strings.HasPrefix(line, "# ") && !strings.HasPrefix(line, "## ") {
			// 文档级标题（# 口播脚本）不作为章节。
			continue
		}
		if strings.HasPrefix(line, "## ") {
			flush()
			head := strings.TrimSpace(strings.TrimPrefix(line, "## "))
			if m := scriptTimestampRe.FindStringSubmatch(head); m != nil {
				head = strings.TrimSpace(strings.TrimPrefix(head, m[0]))
				secs := timestampToSec(m)
				cur.start = &secs
			}
			cur.title = head
			continue
		}
		switch {
		case strings.HasPrefix(line, "- 口播："):
			cur.spoken = strings.TrimSpace(strings.TrimPrefix(line, "- 口播："))
		case strings.HasPrefix(line, "【画面】"):
			cur.visual = strings.TrimSpace(strings.TrimPrefix(line, "【画面】"))
		case strings.HasPrefix(line, "- 画面："):
			cur.visual = strings.TrimSpace(strings.TrimPrefix(line, "- 画面："))
		case strings.HasPrefix(line, "- 花字："):
			cur.onScreen = strings.TrimSpace(strings.TrimPrefix(line, "- 花字："))
		case strings.HasPrefix(line, "- 互动："):
			cur.interaction = strings.TrimSpace(strings.TrimPrefix(line, "- 互动："))
		default:
			if cur.spoken == "" {
				cur.spoken = line
			} else {
				cur.spoken += " " + line
			}
		}
	}
	flush()

	out := []beatRecord{}
	for i, d := range drafts {
		if strings.TrimSpace(d.spoken) == "" && strings.TrimSpace(d.title) == "" {
			continue
		}
		beatType := "context"
		switch {
		case i == 0:
			beatType = "hook"
		case i == len(drafts)-1:
			beatType = "cta"
		}
		out = append(out, beatRecord{
			Position:          len(out) + 1,
			BeatType:          beatType,
			ChapterTitle:     truncateRunes(d.title, maxTitleRunes),
			StartSec:          d.start,
			SpokenScript:      truncateRunes(d.spoken, maxScriptRunes),
			VisualCue:         strings.TrimSpace(d.visual),
			OnScreenText:      strings.TrimSpace(d.onScreen),
			InteractionCue:    strings.TrimSpace(d.interaction),
			Origin:            "human",
			Revision:          1,
		})
	}
	if len(out) > scriptBeatsMaxBeats {
		out = out[:scriptBeatsMaxBeats]
	}
	return out
}

func timestampToSec(m []string) float64 {
	// mm:ss 或 hh:mm:ss：双段为 分:秒，三段为 时:分:秒。
	if len(m) > 3 && m[3] != "" {
		h, _ := strconv.Atoi(m[1])
		mi, _ := strconv.Atoi(m[2])
		si, _ := strconv.Atoi(m[3])
		return float64(h)*3600 + float64(mi)*60 + float64(si)
	}
	mi, _ := strconv.Atoi(m[1])
	si, _ := strconv.Atoi(m[2])
	return float64(mi)*60 + float64(si)
}

// deriveTargetOption 是注册表派生目标的只读建议视图（含可用性与 planned 提示）。
type deriveTargetOption struct {
	Platform      string `json:"platform"`
	Format        string `json:"format"`
	PlatformLabel string `json:"platform_label"`
	FormatLabel   string `json:"format_label"`
	Available     bool   `json:"available"`
	Planned       bool   `json:"planned"`
}

// deriveTargetsFor 读取注册表派生目标并标注可用性；planned 目标仅作建议，不可建作品。
func deriveTargetsFor(platform, format string) []deriveTargetOption {
	out := []deriveTargetOption{}
	for _, target := range platformfmt.DeriveTargets(platform, format) {
		pf, fmt, ok := strings.Cut(target, ":")
		if !ok || pf == "" || fmt == "" {
			continue
		}
		// HC-09 红线：同平台派生仍拒绝，建议视图不展示同平台目标。
		if pf == platform {
			continue
		}
		def, defOK := platformfmt.Def(pf, fmt)
		option := deriveTargetOption{
			Platform:      pf,
			Format:        fmt,
			PlatformLabel: platformfmt.PlatformLabel(pf),
			FormatLabel:   platformfmt.FormatLabel(pf, fmt),
			Available:     platformfmt.Valid(pf, fmt),
		}
		if defOK {
			option.Planned = def.Status == platformfmt.StatusPlanned
		}
		out = append(out, option)
	}
	return out
}

// deriveTargetsView 是某篇作品的派生建议视图。
type deriveTargetsView struct {
	SourcePlatform string              `json:"source_platform"`
	SourceFormat   string              `json:"source_format"`
	SourceLabels   map[string]string   `json:"source_labels"`
	Targets        []deriveTargetOption `json:"targets"`
	Note           string              `json:"note"`
}

// videoDeriveTargets 返回当前作品的跨平台派生建议（只读；planned 平台不可建作品）。
func (s *Server) videoDeriveTargets(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	view := deriveTargetsView{
		SourcePlatform: m.Account.Platform,
		SourceFormat:   m.ContentFormat,
		SourceLabels: map[string]string{
			"platform": platformfmt.PlatformLabel(m.Account.Platform),
			"format":   platformfmt.FormatLabel(m.Account.Platform, m.ContentFormat),
		},
		Targets: deriveTargetsFor(m.Account.Platform, m.ContentFormat),
		Note:    "派生目标仅为建议；标注 planned 的平台尚未开放，不可创建作品。逐篇确认后才生成新作品，原作品与来源关系保留。",
	}
	return ok(w, view)
}

// scriptPreviewRequest 是 beats ↔ 口播稿互转预览入参（二选一，均不落库）。
type scriptPreviewRequest struct {
	Beats  []beatInput `json:"beats"`
	Script string      `json:"script"`
}

// videoScriptPreview 把 beats 转为口播稿 Markdown，或把口播稿解析为候选 beats；纯预览不写库。
func (s *Server) videoScriptPreview(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.workMetaFromPath(r); err != nil {
		return err
	}
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in scriptPreviewRequest
	if err := decode(r, &in); err != nil {
		return err
	}

	hasBeats := len(in.Beats) > 0
	hasScript := strings.TrimSpace(in.Script) != ""
	if !hasBeats && !hasScript {
		return validation("请提供 beats 或口播稿文本")
	}
	if hasBeats && hasScript {
		return validation("beats 与口播稿二选一，不能同时提供")
	}

	if hasBeats {
		if err := validateBeatInputs(in.Beats); err != nil {
			return err
		}
		records := make([]beatRecord, 0, len(in.Beats))
		for i, b := range in.Beats {
			record := beatRecord{
				Position:          i + 1,
				BeatType:          b.BeatType,
				ChapterTitle:     strings.TrimSpace(b.ChapterTitle),
				SpokenScript:     strings.TrimSpace(b.SpokenScript),
				VisualCue:        strings.TrimSpace(b.VisualCue),
				OnScreenText:     strings.TrimSpace(b.OnScreenText),
				InteractionCue:   strings.TrimSpace(b.InteractionCue),
				Origin:           "human",
				Revision:         1,
			}
			if b.StartSec != nil && *b.StartSec >= 0 {
				v := *b.StartSec
				record.StartSec = &v
			}
			if b.TargetDurationSec != nil && *b.TargetDurationSec >= 0 {
				v := *b.TargetDurationSec
				record.TargetDurationSec = &v
			}
			records = append(records, record)
		}
		return ok(w, map[string]any{"script": beatsToScript(records), "beats": records})
	}

	proposed := scriptToBeats(in.Script)
	return ok(w, map[string]any{"beats": proposed, "draft": true})
}

// registerVideoDeriveRoutes 由 UINT-W6 在 server.go 鉴权分组注册；本工单不改 server.go。
func registerVideoDeriveRoutes(r chi.Router, s *Server) {
	r.Get("/works/{id}/derive-targets", s.h(s.videoDeriveTargets))
	r.Post("/works/{id}/script-preview", s.h(s.videoScriptPreview))
	r.Get("/works/{id}/slice-lists/preview", s.h(s.videoSlicePreview))
	r.Post("/works/{id}/slice-lists", s.h(s.videoSliceSave))
	r.Get("/works/{id}/slice-lists", s.h(s.videoSliceList))
	r.Delete("/works/{id}/slice-lists/{sid}", s.h(s.videoSliceDelete))
	r.Get("/works/{id}/topic-review", s.h(s.videoTopicReview))
}
