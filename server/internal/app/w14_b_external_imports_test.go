package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// W14-B / A-02：截图（图片）入口在本导入批次流程内不可用，服务端必须稳定返回
// 422 + `image_import_unavailable`；截图核对沿用既有手动核对流程，本入口不另起 OCR 链路。
// 本文件只锁定既有拒绝契约，不改动生产代码；无真实外部依赖。
// 与既有外部导入用例（TestExternalImportXLSXPreviewCommit / TestExternalImportXLSXCorrupt）同口径，直接调用 handler + 身份注入。

func TestW14BExternalImportImageRejected(t *testing.T) {
	owner := ownerIdentity(t)
	req := externalMultipartRequest(t, "qiangua", "shot.png", "fake-image-bytes")
	st, body := env.callExternal(t, env.srv.previewExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/preview", req, nil)
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("status=%d, want 422; body=%s", st, body)
	}
	assertExternalErr(t, st, body, "image_import_unavailable")
}

// TestW14BExternalImportImageJSONRejected：JSON 入口显式声明 format=image 时同样拒绝，
// 避免绕过 multipart 文件名识别把图片当可解析格式提交。
func TestW14BExternalImportImageJSONRejected(t *testing.T) {
	owner := ownerIdentity(t)
	bodyReq := map[string]any{
		"format":   "image",
		"provider": "qiangua",
		"text":     "https://www.douyin.com/user/3001",
	}
	b, _ := json.Marshal(bodyReq)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/external-imports/preview", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	st, body := env.callExternal(t, env.srv.previewExternalImport, owner, http.MethodPost,
		"/api/v1/external-imports/preview", req, nil)
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("status=%d, want 422; body=%s", st, body)
	}
	assertExternalErr(t, st, body, "image_import_unavailable")
}
