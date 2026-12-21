package app

import "github.com/go-chi/chi/v5"

// D-02 / UD-02-3：视频形态复盘聚合路由。
// 接线请求：本工单不改 server.go；由 UINT-W3 在已鉴权分组内调用 s.registerVideoReviewRoutes(r) 完成注册。
// 端点：GET /api/v1/review/video-buckets（只读）。
func (s *Server) registerVideoReviewRoutes(r chi.Router) {
	r.Get("/review/video-buckets", s.h(s.handleVideoReview))
}
