package platformfmt

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// C-04 UC-04-1：平台 ID（toutiao/wechat_mp/xhs）生产引用盘点白名单与防回流守卫。
//
// 扫描范围之外：测试文件、数据库迁移、docs、生成物（shared/platform-registry.ts）、
// node_modules/.build、桌面脚本/桌面 E2E 夹具等。白名单三分类：
//   - registry：注册表定义与派生，无需迁移；
//   - compat：既有发布包/执行器/回执/通道/适配器/历史兼容/采集夹具，随 C-05/06/07 适配收口；
//   - deferred：需新能力或通用化重构，列入后续波次计划，本 Phase 0 不处理。

var platformIDRe = regexp.MustCompile(`toutiao|wechat_mp|xhs`)

type hardcodeAllowlistEntry struct {
	File     string `json:"file"`
	Category string `json:"category"`
	Reason   string `json:"reason"`
}

type hardcodeAllowlistFile struct {
	Version int                      `json:"version"`
	Note    string                   `json:"note"`
	Entries []hardcodeAllowlistEntry `json:"entries"`
}

var hardcodeScanRoots = []string{
	"server/internal/app",
	"server/internal/platformfmt",
	"server/internal/crawl",
	"server/internal/externaldata",
	"server/internal/layout",
	"server/internal/mock",
	"server/internal/skills",
	"server/cmd/ops",
	"server/cmd/ops-e2e",
	"desktop/src",
	"renderer/components",
	"renderer/layout",
	"renderer/lib",
	"renderer/pages",
}

var allowedHardcodeCategories = map[string]bool{
	"registry": true,
	"compat":   true,
	"deferred": true,
}

func isScannableSource(name string) bool {
	if strings.HasSuffix(name, "_test.go") {
		return false
	}
	if strings.HasSuffix(name, ".test.mjs") || strings.HasSuffix(name, ".test.cjs") {
		return false
	}
	switch filepath.Ext(name) {
	case ".go", ".ts", ".tsx":
		return true
	}
	return false
}

func TestHardcodeAllowlistCoversAllProductionReferences(t *testing.T) {
	raw, err := os.ReadFile("testdata/hardcode-allowlist.json")
	if err != nil {
		t.Fatalf("读取硬编码白名单失败：%v", err)
	}
	var list hardcodeAllowlistFile
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatalf("解析硬编码白名单失败：%v", err)
	}

	registered := map[string]hardcodeAllowlistEntry{}
	for _, e := range list.Entries {
		if !allowedHardcodeCategories[e.Category] {
			t.Fatalf("白名单条目 %s 类别 %q 非法（registry/compat/deferred）", e.File, e.Category)
		}
		if _, dup := registered[e.File]; dup {
			t.Fatalf("白名单重复条目：%s", e.File)
		}
		registered[e.File] = e
	}

	root, err := filepath.Abs(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatalf("定位仓库根失败：%v", err)
	}

	hit := map[string]bool{}
	for _, rel := range hardcodeScanRoots {
		dir := filepath.Join(root, filepath.FromSlash(rel))
		walkErr := filepath.Walk(dir, func(path string, info os.FileInfo, walkErr error) error {
			if walkErr != nil || info.IsDir() {
				return nil
			}
			if !isScannableSource(info.Name()) {
				return nil
			}
			body, err := os.ReadFile(path)
			if err != nil {
				return nil
			}
			if platformIDRe.Match(body) {
				relPath, relErr := filepath.Rel(root, path)
				if relErr != nil {
					return nil
				}
				hit[strings.ReplaceAll(relPath, "\\", "/")] = true
			}
			return nil
		})
		if walkErr != nil {
			t.Fatalf("扫描目录 %s 失败：%v", rel, walkErr)
		}
	}

	// 防回流：扫描到的生产文件必须全部在白名单内；新增平台特判须先归类登记。
	for file := range hit {
		if _, ok := registered[file]; !ok {
			t.Errorf("未登记的平台引用文件 %s（须归入 registry/compat/deferred 白名单，禁止新增平台特判）", file)
		}
	}
	// 白名单不得登记已不存在的文件（防陈旧条目）。
	for file := range registered {
		if hit[file] {
			continue
		}
		if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(file))); err != nil {
			t.Errorf("白名单条目 %s 文件不存在，须移除或更正", file)
		}
	}
}
