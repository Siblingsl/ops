package app

// B-09（RC-14 解冻，D-252.3.1）：OOXML 包结构校验契约/回归测试。
// 直接调用 cxValidateOfficeStructure，不依赖真实 Office/WPS；
// 合成夹具覆盖：合法最小包、缺 Content_Types、XML 不良构、悬空关系目标、
// 重复关系 Id、路径穿越、占位符残留、External 关系豁免。
// 另用本机真实 render.mjs 渲染一份合成产物，确认导出产物通过新结构校验。

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const cxOfficeSampleContentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`

const cxOfficeSampleCore = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:description>由 OPS 生成</dc:description></cp:coreProperties>`

const cxOfficeSampleCustom = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-docprops" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property name="AIGC" fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2"><vt:bool>true</vt:bool></property></Properties>`

const cxOfficeSampleDoc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><t>结构校验样例正文</t></w:r></w:p></w:body></w:document>`

const cxOfficeSampleRootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`

const cxOfficeSampleDocRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`

// cxOfficeStructureZip 按给定条目名→字节打包成 OPC 候选包。
func cxOfficeStructureZip(t *testing.T, entries map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range entries {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func cxOfficeSampleEntries() map[string]string {
	return map[string]string{
		"[Content_Types].xml":          cxOfficeSampleContentTypes,
		"_rels/.rels":                  cxOfficeSampleRootRels,
		"docProps/core.xml":            cxOfficeSampleCore,
		"docProps/custom.xml":          cxOfficeSampleCustom,
		"word/document.xml":            cxOfficeSampleDoc,
		"word/_rels/document.xml.rels": cxOfficeSampleDocRels,
	}
}

func TestC3OfficeStructureValidMinimalPackage(t *testing.T) {
	for _, kind := range []string{"docx", "pptx"} {
		if err := cxValidateOfficeStructure(kind, cxOfficeStructureZip(t, cxOfficeSampleEntries())); err != nil {
			t.Fatalf("%s 合法最小包应通过结构校验: %v", kind, err)
		}
	}
}

func TestC3OfficeStructureRejectsMissingContentTypes(t *testing.T) {
	entries := cxOfficeSampleEntries()
	delete(entries, "[Content_Types].xml")
	err := cxValidateOfficeStructure("docx", cxOfficeStructureZip(t, entries))
	if err == nil || !strings.Contains(err.Error(), "Content_Types") {
		t.Fatalf("缺少 [Content_Types].xml 应拒绝: %v", err)
	}
}

func TestC3OfficeStructureRejectsMalformedXML(t *testing.T) {
	entries := cxOfficeSampleEntries()
	entries["word/document.xml"] = `<?xml version="1.0"?><w:document><w:body><w:p><w:r><t>未闭合标签`
	err := cxValidateOfficeStructure("docx", cxOfficeStructureZip(t, entries))
	if err == nil || !strings.Contains(err.Error(), "良构性") {
		t.Fatalf("不良构 XML 应拒绝: %v", err)
	}
}

func TestC3OfficeStructureRejectsDanglingRelTarget(t *testing.T) {
	entries := cxOfficeSampleEntries()
	entries["word/_rels/document.xml.rels"] = `<?xml version="1.0" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="missing-header.xml"/></Relationships>`
	err := cxValidateOfficeStructure("docx", cxOfficeStructureZip(t, entries))
	if err == nil || !strings.Contains(err.Error(), "目标部件缺失") {
		t.Fatalf("悬空关系目标应拒绝: %v", err)
	}
}

func TestC3OfficeStructureRejectsDuplicateRelId(t *testing.T) {
	entries := cxOfficeSampleEntries()
	entries["word/_rels/document.xml.rels"] = `<?xml version="1.0" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="document.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="document.xml"/></Relationships>`
	err := cxValidateOfficeStructure("docx", cxOfficeStructureZip(t, entries))
	if err == nil || !strings.Contains(err.Error(), "重复") {
		t.Fatalf("重复关系 Id 应拒绝: %v", err)
	}
}

func TestC3OfficeStructureRejectsRelTraversal(t *testing.T) {
	entries := cxOfficeSampleEntries()
	entries["word/_rels/document.xml.rels"] = `<?xml version="1.0" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="../../etc/passwd"/></Relationships>`
	err := cxValidateOfficeStructure("docx", cxOfficeStructureZip(t, entries))
	if err == nil {
		t.Fatalf("关系路径穿越应拒绝: %v", err)
	}
}

func TestC3OfficeStructureRejectsUnresolvedPlaceholder(t *testing.T) {
	entries := cxOfficeSampleEntries()
	entries["word/document.xml"] = strings.Replace(cxOfficeSampleDoc, "结构校验样例正文", "{{BODY}}", 1)
	err := cxValidateOfficeStructure("docx", cxOfficeStructureZip(t, entries))
	if err == nil || !strings.Contains(err.Error(), "占位符") {
		t.Fatalf("残留占位符应拒绝: %v", err)
	}
}

func TestC3OfficeStructureExternalRelIsExempt(t *testing.T) {
	entries := cxOfficeSampleEntries()
	entries["word/_rels/document.xml.rels"] = `<?xml version="1.0" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/notes" TargetMode="External"/></Relationships>`
	if err := cxValidateOfficeStructure("docx", cxOfficeStructureZip(t, entries)); err != nil {
		t.Fatalf("External 关系豁免包内闭合: %v", err)
	}
}

func TestC3OfficeStructureRejectsNonZipBytes(t *testing.T) {
	err := cxValidateOfficeStructure("docx", []byte("{this is not a zip archive"))
	if err == nil || !strings.Contains(err.Error(), "压缩包") {
		t.Fatalf("非 ZIP 字节应拒绝: %v", err)
	}
}

func TestC3OfficeStructureRejectsEmptyRelTarget(t *testing.T) {
	entries := cxOfficeSampleEntries()
	entries["word/_rels/document.xml.rels"] = `<?xml version="1.0" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target=""/></Relationships>`
	err := cxValidateOfficeStructure("docx", cxOfficeStructureZip(t, entries))
	if err == nil || !strings.Contains(err.Error(), "Target 为空") {
		t.Fatalf("空关系 Target 应拒绝: %v", err)
	}
}

func TestC3OfficeStructureRejectsAbsoluteAndBackslashRelTarget(t *testing.T) {
	cases := map[string]string{
		"绝对路径": "/etc/passwd",
		"反斜杠":  `word\document.xml`,
	}
	for name, target := range cases {
		t.Run(name, func(t *testing.T) {
			entries := cxOfficeSampleEntries()
			entries["word/_rels/document.xml.rels"] = `<?xml version="1.0" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="` + target + `"/></Relationships>`
			err := cxValidateOfficeStructure("docx", cxOfficeStructureZip(t, entries))
			if err == nil {
				t.Fatalf("关系目标 %q 应拒绝", target)
			}
		})
	}
}

// TestC3OfficeStructureRealRendererOutputPasses 用本机 render.mjs 渲染合成产物，
// 确认真实导出链路产物通过新结构校验（不证明真实 Office/WPS 可打开）。
func TestC3OfficeStructureRealRendererOutputPasses(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("本机没有 node，跳过真实渲染器结构校验")
	}
	rendererDir, nodePath, err := env.srv.cxOfficeRenderer()
	if err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{"pptx", "docx"} {
		payload, err := json.Marshal(cxOfficeRenderRequest{
			Target:   target,
			Template: map[string]string{"pptx": "deck-v1", "docx": "doc-v1"}[target],
			Title:    "B-09 结构校验合成标题",
			Subtitle: "合成副标题",
			Body:     "结构校验样例正文。",
			Meta:     map[string]any{"revision": 3, "aigc": true},
		})
		if err != nil {
			t.Fatal(err)
		}
		out := filepath.Join(t.TempDir(), "sample."+target)
		cmd := exec.Command(nodePath, filepath.Join(rendererDir, "render.mjs"), "--out", out)
		cmd.Dir = rendererDir
		cmd.Stdin = bytes.NewReader(payload)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		if err := cmd.Run(); err != nil {
			t.Fatalf("render %s: %v %s", target, err, stderr.String())
		}
		data, err := os.ReadFile(out)
		if err != nil {
			t.Fatal(err)
		}
		if err := cxValidateOfficeStructure(target, data); err != nil {
			t.Fatalf("真实渲染产物 %s 应通过结构校验: %v", target, err)
		}
	}
}
