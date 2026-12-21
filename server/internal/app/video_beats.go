package app

import (
	"context"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// D-01 / UD-01-3：时间码分镜（work_video_beat）。
// GET/PUT 为人工作业通道；generate 必须先有作者填写的核心观点（HC-02），只返回草稿计划，
// 不直接覆盖最终稿；from-subtitle 由 SRT 反推章节与节拍，同样只返回草稿。

type beatInput struct {
	Position          *float64 `json:"position"`
	BeatType          string   `json:"beat_type"`
	ChapterTitle      string   `json:"chapter_title"`
	StartSec          *float64 `json:"start_sec"`
	TargetDurationSec *float64 `json:"target_duration_sec"`
	SpokenScript      string   `json:"spoken_script"`
	VisualCue         string   `json:"visual_cue"`
	OnScreenText      string   `json:"on_screen_text"`
	InteractionCue    string   `json:"interaction_cue"`
}

type beatRecord struct {
	ID                uuid.UUID  `json:"id"`
	WorkID            uuid.UUID  `json:"work_id"`
	Position          int        `json:"position"`
	BeatType          string     `json:"beat_type"`
	ChapterTitle      string     `json:"chapter_title"`
	StartSec          *float64   `json:"start_sec"`
	TargetDurationSec *float64   `json:"target_duration_sec"`
	SpokenScript      string     `json:"spoken_script"`
	VisualCue         string     `json:"visual_cue"`
	OnScreenText      string     `json:"on_screen_text"`
	InteractionCue    string     `json:"interaction_cue"`
	Origin            string     `json:"origin"`
	Revision          int        `json:"revision"`
	CreatedAt         time.Time  `json:"created_at"`
	UpdatedAt         time.Time  `json:"updated_at"`
}

var beatTypes = map[string]bool{
	"hook": true, "context": true, "core_point": true, "demo": true, "climax": true, "cta": true,
}

const maxBeatsPerWork = 30
const maxScriptRunes = 2000
const maxTitleRunes = 120

func (s *Server) listBeats(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	beats, err := s.loadBeats(r.Context(), m.ID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"beats": beats})
}

func (s *Server) putBeats(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in struct {
		Beats []beatInput `json:"beats"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if len(in.Beats) > maxBeatsPerWork {
		return validation("分镜节拍最多 30 个")
	}
	if err := validateBeatInputs(in.Beats); err != nil {
		return err
	}

	tx, err := s.db.Begin(r.Context())
	if err != nil {
		return err
	}
	defer tx.Rollback(r.Context())
	if _, err := tx.Exec(r.Context(), `DELETE FROM work_video_beat WHERE work_id=$1`, m.ID); err != nil {
		return err
	}
	for i, b := range in.Beats {
		title := strings.TrimSpace(b.ChapterTitle)
		script := strings.TrimSpace(b.SpokenScript)
		visual := strings.TrimSpace(b.VisualCue)
		onScreen := strings.TrimSpace(b.OnScreenText)
		interaction := strings.TrimSpace(b.InteractionCue)
		var startSec, durationSec *float64
		if b.StartSec != nil && *b.StartSec >= 0 {
			v := *b.StartSec
			startSec = &v
		}
		if b.TargetDurationSec != nil && *b.TargetDurationSec >= 0 {
			v := *b.TargetDurationSec
			durationSec = &v
		}
		var id uuid.UUID
		err := tx.QueryRow(r.Context(), `INSERT INTO work_video_beat
			(workspace_id, work_id, position, beat_type, chapter_title, start_sec, target_duration_sec,
			 spoken_script, visual_cue, on_screen_text, interaction_cue, origin, revision)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'human',1) RETURNING id`,
			ident(r.Context()).WorkspaceID, m.ID, i+1, b.BeatType, title, startSec, durationSec,
			script, visual, onScreen, interaction).Scan(&id)
		if err != nil {
			return err
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		return err
	}
	s.audit(r.Context(), "beats_put", "work_video_beat", m.ID.String(), "ok", map[string]any{"count": len(in.Beats)})
	beats, err := s.loadBeats(r.Context(), m.ID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"beats": beats})
}

// generateBeats 必须先有作者填写的核心观点（HC-02）；只返回 AI 草稿，不落库覆盖最终稿。
func (s *Server) generateBeats(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	if strings.TrimSpace(m.Viewpoint) == "" {
		return humanStep("H-02", "请先写下你自己的核心观点，再生成视频分镜")
	}
	var in struct {
		Note string `json:"note"`
	}
	_ = decodeOptional(r, &in)

	userPrompt := strings.TrimSpace(`## 作品
标题：` + m.Title + `
核心观点：` + m.Viewpoint + `
形态：` + m.ContentFormat + `

## 任务说明
围绕作者给出的核心观点，产出一条时间码分镜草稿：前 3 秒钩子 → 信息递进 → 画面/字幕提示 → 章节时间戳 → 自然互动收束。
只能依据核心观点与作品信息展开，不得虚构数据、结论或外部事实；口播台词保持口语化。
` + noteText(in.Note) + `
## 输出格式
只输出 JSON：{"beats":[{"beat_type":"hook|context|core_point|demo|climax|cta","chapter_title":"","start_sec":0,"target_duration_sec":8,"spoken_script":"","visual_cue":"","on_screen_text":"","interaction_cue":""}]}
节拍 4 到 8 个；start_sec 递增；target_duration_sec 为该拍建议时长（秒）。`)

	var out struct {
		Beats []struct {
			BeatType          string   `json:"beat_type"`
			ChapterTitle      string   `json:"chapter_title"`
			StartSec          *float64 `json:"start_sec"`
			TargetDurationSec *float64 `json:"target_duration_sec"`
			SpokenScript      string   `json:"spoken_script"`
			VisualCue         string   `json:"visual_cue"`
			OnScreenText      string   `json:"on_screen_text"`
			InteractionCue    string   `json:"interaction_cue"`
		} `json:"beats"`
	}
	res, err := s.runAIJSON(r.Context(), aiTask{
		Type:    "video_beat_generate",
		Account: m.Account,
		WorkID:  &m.ID,
		User:    userPrompt,
		SkipStyle: true,
	}, &out, func() error {
		if len(out.Beats) == 0 {
			return validation("AI 未返回分镜草稿")
		}
		return nil
	})
	if err != nil {
		return err
	}
	draft := make([]beatRecord, 0, len(out.Beats))
	for i, b := range out.Beats {
		beatType := b.BeatType
		if !beatTypes[beatType] {
			beatType = "context"
		}
		title := truncateRunes(strings.TrimSpace(b.ChapterTitle), maxTitleRunes)
		script := truncateRunes(strings.TrimSpace(b.SpokenScript), maxScriptRunes)
		var startSec, durationSec *float64
		if b.StartSec != nil && *b.StartSec >= 0 {
			v := *b.StartSec
			startSec = &v
		}
		if b.TargetDurationSec != nil && *b.TargetDurationSec >= 0 {
			v := *b.TargetDurationSec
			durationSec = &v
		}
		draft = append(draft, beatRecord{
			WorkID:            m.ID,
			Position:          i + 1,
			BeatType:          beatType,
			ChapterTitle:      title,
			StartSec:          startSec,
			TargetDurationSec: durationSec,
			SpokenScript:      script,
			VisualCue:         strings.TrimSpace(b.VisualCue),
			OnScreenText:      strings.TrimSpace(b.OnScreenText),
			InteractionCue:    strings.TrimSpace(b.InteractionCue),
			Origin:            "ai",
			Revision:          1,
		})
	}
	return ok(w, map[string]any{
		"beats":      draft,
		"draft":      true,
		"ai_call_id": res.CallID,
		"refs":       res.Refs,
	})
}

// beatsFromSubtitle 解析 SRT/VTT 字幕反推章节与节拍；只返回草稿，不落库。
func (s *Server) beatsFromSubtitle(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in struct {
		Subtitle string `json:"subtitle"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if strings.TrimSpace(in.Subtitle) == "" {
		return validation("字幕内容不能为空")
	}
	if len([]byte(in.Subtitle)) > maxSubtitleBytes {
		return validation("字幕文本超过 512KB 上限")
	}
	cues := parseSrtCues(in.Subtitle)
	if len(cues) == 0 {
		return validation("未能解析字幕时间轴，请检查 SRT/VTT 格式")
	}
	if len(cues) > maxBeatsPerWork {
		cues = cues[:maxBeatsPerWork]
	}
	draft := make([]beatRecord, 0, len(cues))
	for i, cue := range cues {
		beatType := "context"
		if i == 0 {
			beatType = "hook"
		} else if i == len(cues)-1 {
			beatType = "cta"
		}
		title := cueChapterTitle(cue.Text)
		duration := cue.EndSec - cue.StartSec
		if duration < 0 {
			duration = 0
		}
		start := cue.StartSec
		durationSec := duration
		draft = append(draft, beatRecord{
			WorkID:            m.ID,
			Position:          i + 1,
			BeatType:          beatType,
			ChapterTitle:      title,
			StartSec:          &start,
			TargetDurationSec: &durationSec,
			SpokenScript:      truncateRunes(cue.Text, maxScriptRunes),
			VisualCue:         "",
			OnScreenText:      "",
			InteractionCue:    "",
			Origin:            "human",
			Revision:          1,
		})
	}
	return ok(w, map[string]any{"beats": draft, "draft": true})
}

func (s *Server) loadBeats(ctx context.Context, workID uuid.UUID) ([]beatRecord, error) {
	rows, err := s.db.Query(ctx, `SELECT id, work_id, position, beat_type, chapter_title, start_sec,
		target_duration_sec, spoken_script, visual_cue, on_screen_text, interaction_cue, origin, revision,
		created_at, updated_at
		FROM work_video_beat WHERE work_id=$1 ORDER BY position`, workID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []beatRecord{}
	for rows.Next() {
		var b beatRecord
		if err := rows.Scan(&b.ID, &b.WorkID, &b.Position, &b.BeatType, &b.ChapterTitle, &b.StartSec,
			&b.TargetDurationSec, &b.SpokenScript, &b.VisualCue, &b.OnScreenText, &b.InteractionCue, &b.Origin,
			&b.Revision, &b.CreatedAt, &b.UpdatedAt); err != nil {
			return nil, err
		}
		list = append(list, b)
	}
	return list, rows.Err()
}

func validateBeatInputs(beats []beatInput) error {
	var prevStart *float64
	for i, b := range beats {
		label := "第 " + strconv.Itoa(i+1) + " 拍"
		// 位置可省略（服务端按顺序赋 1..N）；一旦显式给出，必须从 1 开始逐拍 +1 连续。
		if b.Position != nil && *b.Position != float64(i+1) {
			return validation(label + "位置必须从 1 连续编号")
		}
		if !beatTypes[b.BeatType] {
			return validation(label + "节拍类型不合法")
		}
		if b.StartSec != nil && *b.StartSec < 0 {
			return validation(label + "开始时间不能为负")
		}
		if b.TargetDurationSec != nil && *b.TargetDurationSec < 0 {
			return validation(label + "目标时长不能为负")
		}
		if b.StartSec != nil && prevStart != nil && *b.StartSec < *prevStart {
			return validation(label + "时间码必须递增")
		}
		if b.StartSec != nil {
			v := *b.StartSec
			prevStart = &v
		}
		if len([]rune(b.ChapterTitle)) > maxTitleRunes {
			return validation(label + "章节标题过长（不超过 120 字）")
		}
		if len([]rune(b.SpokenScript)) > maxScriptRunes {
			return validation(label + "口播台词过长（不超过 2000 字）")
		}
	}
	return nil
}

type srtCue struct {
	Index    int
	StartSec float64
	EndSec   float64
	Text     string
}

var srtTimeRe = regexp.MustCompile(`(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})`)
var srtIndexRe = regexp.MustCompile(`^\d+$`)

func parseSrtCues(srt string) []srtCue {
	clean := strings.ReplaceAll(srt, "\r", "")
	blocks := strings.Split(clean, "\n\n")
	cues := []srtCue{}
	for _, block := range blocks {
		lines := strings.Split(block, "\n")
		nonEmpty := make([]string, 0, len(lines))
		for _, l := range lines {
			if strings.TrimSpace(l) != "" {
				nonEmpty = append(nonEmpty, l)
			}
		}
		if len(nonEmpty) == 0 {
			continue
		}
		timeIdx := 0
		index := len(cues) + 1
		if srtIndexRe.MatchString(strings.TrimSpace(nonEmpty[0])) {
			index, _ = strconv.Atoi(strings.TrimSpace(nonEmpty[0]))
			timeIdx = 1
		}
		if timeIdx >= len(nonEmpty) {
			continue
		}
		tm := srtTimeRe.FindStringSubmatch(nonEmpty[timeIdx])
		if tm == nil {
			continue
		}
		start := toSec(tm[1], tm[2], tm[3], tm[4])
		end := toSec(tm[5], tm[6], tm[7], tm[8])
		text := strings.TrimSpace(strings.Join(nonEmpty[timeIdx+1:], " "))
		cues = append(cues, srtCue{Index: index, StartSec: start, EndSec: end, Text: text})
	}
	return cues
}

func toSec(h, m, s, ms string) float64 {
	hi, _ := strconv.Atoi(h)
	mi, _ := strconv.Atoi(m)
	si, _ := strconv.Atoi(s)
	msi, _ := strconv.Atoi(ms)
	return float64(hi)*3600 + float64(mi)*60 + float64(si) + float64(msi)/1000
}

func cueChapterTitle(text string) string {
	for _, line := range strings.Split(text, "\n") {
		t := strings.TrimSpace(line)
		if t != "" {
			return truncateRunes(t, maxTitleRunes)
		}
	}
	return ""
}

func noteText(note string) string {
	n := strings.TrimSpace(note)
	if n == "" {
		return ""
	}
	return "补充说明：" + n + "\n"
}
