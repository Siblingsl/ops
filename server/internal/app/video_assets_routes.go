package app

import "github.com/go-chi/chi/v5"

// D-01 / UD-01-2/3：视频媒体资产与时间码分镜路由。
// 接线请求：本工单不改 server.go；由 UINT-W3 在已鉴权分组内调用
// s.registerVideoAssetRoutes(r) 完成注册。
func (s *Server) registerVideoAssetRoutes(r chi.Router) {
	r.Get("/works/{id}/media-assets", s.h(s.listMediaAssets))
	r.Post("/works/{id}/media-assets", s.h(s.createMediaAsset))
	r.Delete("/works/{id}/media-assets/{mid}", s.h(s.deleteMediaAsset))

	r.Get("/works/{id}/beats", s.h(s.listBeats))
	r.Put("/works/{id}/beats", s.h(s.putBeats))
	r.Post("/works/{id}/beats/generate", s.h(s.generateBeats))
	r.Post("/works/{id}/beats/from-subtitle", s.h(s.beatsFromSubtitle))
}
