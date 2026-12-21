package app

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// D-05 / UD-05-3：视频切片清单（work_video_slice）。
// 预览基于 beats / 时长纯函数生成候选，不落库；保存仅接受显式选中的有限项，单篇作品，
// requireEditor + 工作区隔离；不接受数组批量造作品，不进入定时/自动发布。

type sliceCandidate struct {
	Position            int     `json:"position"`
	StartSec            float64 `json:"start_sec"`
	EndSec              float64 `json:"end_sec"`
	Title               string  `json:"title"`
	HookText            string  `json:"hook_text"`
	SubtitleSuggestion  string  `json:"subtitle_suggestion"`
	Source              string  `json:"source"`
}

type sliceRecord struct {
	ID                  uuid.UUID `json:"id"`
	WorkID              uuid.UUID `json:"work_id"`
	Position            int       `json:"position"`
	StartSec            float64   `json:"start_sec"`
	EndSec              float64   `json:"end_sec"`
	Title               string    `json:"title"`
	HookText            string    `json:"hook_text"`
	SubtitleSuggestion  string    `json:"subtitle_suggestion"`
	CreatedBy           *uuid.UUID `json:"created_by"`
	CreatedAt           time.Time `json:"created_at"`
}

// buildSliceCandidates 按 beats 生成切片时间码与标题/钩子/字幕建议；无 beats 时按时长等分。
func buildSliceCandidates(beats []beatRecord, totalSec float64) []sliceCandidate {
	cands := []sliceCandidate{}
	position := 1
	for _, beat := range beats {
		if beat.StartSec == nil {
			continue
		}
		start := *beat.StartSec
		end := start
		if beat.TargetDurationSec != nil && *beat.TargetDurationSec > 0 {
			end = start + *beat.TargetDurationSec
		}
		if totalSec > 0 && end > totalSec {
			end = totalSec
		}
		if end <= start {
			continue
		}
		title := strings.TrimSpace(beat.ChapterTitle)
		if title == "" {
			title = "切片 " + strconv.Itoa(position)
		}
		cands = append(cands, sliceCandidate{
			Position:           position,
			StartSec:           start,
			EndSec:             end,
			Title:              truncateRunes(title, maxSliceTitleRunes),
			HookText:           truncateRunes(firstSentence(beat.SpokenScript), maxSliceTextRunes),
			SubtitleSuggestion: truncateRunes(beat.SpokenScript, maxSliceTextRunes),
			Source:             "beat",
		})
		position++
	}

	if len(cands) == 0 && totalSec > 0 {
		seg := totalSec / 6
		if seg < 20 {
			seg = 20
		}
		if seg > 40 {
			seg = 40
		}
		for start := 0.0; start < totalSec-1; start += seg {
			end := start + seg
			if end > totalSec {
				end = totalSec
			}
			if end <= start {
				break
			}
			cands = append(cands, sliceCandidate{
				Position: len(cands) + 1,
				StartSec: start,
				EndSec:   end,
				Title:    "切片 " + strconv.Itoa(len(cands)+1),
				Source:   "auto",
			})
			if len(cands) >= maxSliceCandidates {
				break
			}
		}
	}
	return cands
}

// estimateTotalSec 从 beats 估算作品时长（末拍开始 + 目标时长）；无依据返回 0。
func estimateTotalSec(beats []beatRecord) float64 {
	total := 0.0
	for _, beat := range beats {
		if beat.StartSec == nil {
			continue
		}
		end := *beat.StartSec
		if beat.TargetDurationSec != nil && *beat.TargetDurationSec > 0 {
			end += *beat.TargetDurationSec
		}
		if end > total {
			total = end
		}
	}
	return total
}

type sliceSaveItem struct {
	StartSec           *float64 `json:"start_sec"`
	EndSec             *float64 `json:"end_sec"`
	Title              string   `json:"title"`
	HookText           string   `json:"hook_text"`
	SubtitleSuggestion string   `json:"subtitle_suggestion"`
}

type sliceSaveRequest struct {
	Slices []sliceSaveItem `json:"slices"`
}

// videoSlicePreview 只读：基于当前作品 beats 生成切片候选清单，不落库。
func (s *Server) videoSlicePreview(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	beats, err := s.loadBeats(r.Context(), m.ID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{
		"candidates": buildSliceCandidates(beats, estimateTotalSec(beats)),
	})
}

// videoSliceSave 保存显式选中的切片清单；同一作品的既有清单整体替换（逐篇确认，不批量造作品）。
func (s *Server) videoSliceSave(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	var in sliceSaveRequest
	if err := decode(r, &in); err != nil {
		return err
	}
	if len(in.Slices) == 0 {
		return validation("请至少选择一条切片")
	}
	if len(in.Slices) > maxSliceCandidates {
		return validation("单次保存切片数量超过上限")
	}

	records := make([]sliceRecord, 0, len(in.Slices))
	for i, item := range in.Slices {
		if item.StartSec == nil || item.EndSec == nil {
			return validation("切片起止时间不能为空")
		}
		start := *item.StartSec
		end := *item.EndSec
		if start < 0 {
			return validation("切片开始时间不能为负")
		}
		if end <= start {
			return validation("切片结束时间必须晚于开始时间")
		}
		records = append(records, sliceRecord{
			WorkID:             m.ID,
			Position:           i + 1,
			StartSec:           start,
			EndSec:             end,
			Title:              truncateRunes(strings.TrimSpace(item.Title), maxSliceTitleRunes),
			HookText:           truncateRunes(strings.TrimSpace(item.HookText), maxSliceTextRunes),
			SubtitleSuggestion: truncateRunes(strings.TrimSpace(item.SubtitleSuggestion), maxSliceTextRunes),
		})
	}

	tx, err := s.db.Begin(r.Context())
	if err != nil {
		return err
	}
	defer tx.Rollback(r.Context())

	if _, err := tx.Exec(r.Context(),
		`DELETE FROM work_video_slice WHERE work_id=$1 AND workspace_id=$2`,
		m.ID, ident(r.Context()).WorkspaceID); err != nil {
		return err
	}

	for i := range records {
		rec := &records[i]
		rec.ID = uuid.New()
		userID := ident(r.Context()).UserID
		if userID != uuid.Nil {
			rec.CreatedBy = &userID
		}
		err := tx.QueryRow(r.Context(), `INSERT INTO work_video_slice
			(workspace_id, work_id, position, start_sec, end_sec, title, hook_text, subtitle_suggestion, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
			RETURNING created_at`,
			ident(r.Context()).WorkspaceID, rec.WorkID, rec.Position, rec.StartSec, rec.EndSec,
			rec.Title, rec.HookText, rec.SubtitleSuggestion, rec.CreatedBy,
		).Scan(&rec.CreatedAt)
		if err != nil {
			return err
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		return err
	}

	s.audit(r.Context(), "video_slice_save", "work_video_slice", m.ID.String(), "ok",
		map[string]any{"work_id": m.ID.String(), "count": len(records)})
	return ok(w, map[string]any{"slices": records})
}

// videoSliceList 查询当前作品已保存的切片清单。
func (s *Server) videoSliceList(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	rows, err := s.db.Query(r.Context(), `SELECT id, work_id, position, start_sec, end_sec, title, hook_text,
		subtitle_suggestion, created_by, created_at
		FROM work_video_slice WHERE work_id=$1 AND workspace_id=$2 ORDER BY position`,
		m.ID, ident(r.Context()).WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []sliceRecord{}
	for rows.Next() {
		rec, err := scanSlice(rows)
		if err != nil {
			return err
		}
		list = append(list, rec)
	}
	return ok(w, map[string]any{"slices": list})
}

// videoSliceDelete 删除单条已保存切片。
func (s *Server) videoSliceDelete(w http.ResponseWriter, r *http.Request) error {
	m, err := s.workMetaFromPath(r)
	if err != nil {
		return err
	}
	if err := s.requireEditor(r.Context()); err != nil {
		return err
	}
	sid, err := pathID(r, "sid")
	if err != nil {
		return err
	}
	tag, err := s.db.Exec(r.Context(),
		`DELETE FROM work_video_slice WHERE id=$1 AND work_id=$2 AND workspace_id=$3`,
		sid, m.ID, ident(r.Context()).WorkspaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNotFound
	}
	s.audit(r.Context(), "video_slice_delete", "work_video_slice", sid.String(), "ok",
		map[string]any{"work_id": m.ID.String()})
	return ok(w, map[string]any{"deleted": sid.String()})
}

func scanSlice(rows pgx.Row) (sliceRecord, error) {
	var rec sliceRecord
	err := rows.Scan(&rec.ID, &rec.WorkID, &rec.Position, &rec.StartSec, &rec.EndSec,
		&rec.Title, &rec.HookText, &rec.SubtitleSuggestion, &rec.CreatedBy, &rec.CreatedAt)
	return rec, err
}

