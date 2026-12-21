package app

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"ops/internal/platformfmt"
)

// C-04 UC-04-2：声明式平台注册表只读接口。
//
// 路由注册助手由本文件暴露；接入 server.go 已鉴权分组（viewer+ 只读）由 UINT-W3 完成，
// 本工单不直接修改 server.go / routes_register.go。接口不触发任何写入、不发布动作。

// registerPlatformRegistryRoutes 把注册表只读路由挂到既有鉴权路由组。
func (s *Server) registerPlatformRegistryRoutes(r chi.Router) {
	r.Get("/platforms/registry", s.h(s.getPlatformRegistry))
}

// getPlatformRegistry 返回完整平台/形态描述符（含 planned；hidden 不返回）。
func (s *Server) getPlatformRegistry(w http.ResponseWriter, _ *http.Request) error {
	return ok(w, platformfmt.Platforms())
}
