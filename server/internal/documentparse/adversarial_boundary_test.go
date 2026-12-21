package documentparse

// UE-19-1：解析器安全与结构边界对抗用例（fail-closed）。
//
// 覆盖：
//   - OPC/ZIP：超多条目、路径穿越、非 ZIP 字节、空归档、仅目录条目、重复部件名、嵌入 .bin；
//   - XML：DOCTYPE 内嵌实体 / 外部实体 / 实体爆炸 / 超长实体变体（次要部件走 encoding/xml，
//     主文档走字节级扫描器，均不得展开实体、不得回连外部 URI、不得膨胀）；
//   - PDF/CSV：损坏字节、空 CSV；超限输入不得回显内部路径。
//
// 断言口径：被拒用例必须返回非空 ErrorCode，且错误信息只携带通用拒绝码，不泄漏内部路径或正文；
// 成功用例不得展开未知实体。

import (
	"archive/zip"
	"bytes"
	"context"
	"strconv"
	"strings"
	"testing"
)

// rawZipFixture 按给定条目构造归档。
func rawZipFixture(t *testing.T, entries map[string][]byte) []byte {
	t.Helper()
	var out bytes.Buffer
	w := zip.NewWriter(&out)
	for name, content := range entries {
		entry, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write(content); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func mustValidDOCXFiles(t *testing.T, overrides map[string]string) map[string]string {
	t.Helper()
	files := minimalOPCDOCXFiles(false)
	for name, content := range overrides {
		files[name] = content
	}
	return files
}

// docxFromParts 用给定部件内容构造归档，缺省部件取最小 OPC 基线。
func docxFromParts(t *testing.T, parts map[string]string) []byte {
	t.Helper()
	files := mustValidDOCXFiles(t, parts)
	return rawZipFixture(t, map[string][]byte{
		"[Content_Types].xml": []byte(files["[Content_Types].xml"]),
		"_rels/.rels":         []byte(files["_rels/.rels"]),
		"word/document.xml":   []byte(files["word/document.xml"]),
		"docProps/app.xml":    []byte(files["docProps/app.xml"]),
	})
}

func TestAdversarialDOCXRejectsTooManyEntries(t *testing.T) {
	// 既有上限：归档条目不超过 256（main.go parseDOCX）。
	files := mustValidDOCXFiles(t, nil)
	entries := make(map[string][]byte, len(files)+253)
	for name, content := range files {
		entries[name] = []byte(content)
	}
	for index := 0; index < 253; index++ {
		entries["customXml/item-"+strconv.Itoa(index)+".xml"] = []byte("<item/>")
	}
	data := rawZipFixture(t, entries)
	result, err := parseInWASI("too-many-entries.docx", data)
	if err == nil || result.ErrorCode != "docx_invalid" {
		t.Fatalf("归档条目超过 256 必须 fail-closed: result %+v err %v", result, err)
	}
}

func TestAdversarialDOCXRejectsPathTraversalEntry(t *testing.T) {
	cases := []struct {
		name  string
		entry string
	}{
		{"parent-dir", "../escape.xml"},
		{"parent-dir-deep", "word/../../escape.xml"},
		{"absolute", "/word/document.xml"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			files := mustValidDOCXFiles(t, nil)
			entries := make(map[string][]byte, len(files)+1)
			for name, content := range files {
				entries[name] = []byte(content)
			}
			entries[tc.entry] = []byte("<evil/>")
			data := rawZipFixture(t, entries)
			result, err := parseInWASI("traversal.docx", data)
			if err == nil || result.ErrorCode != "docx_invalid" {
				t.Fatalf("路径穿越条目必须 fail-closed: result %+v err %v", result, err)
			}
		})
	}
}

func TestAdversarialDOCXRejectsNonZipBytes(t *testing.T) {
	result, err := parseInWASI("corrupt.docx", bytes.Repeat([]byte{0x50}, 256))
	if err == nil || result.ErrorCode != "docx_invalid" {
		t.Fatalf("非 ZIP 字节必须 fail-closed: result %+v err %v", result, err)
	}
}

func TestAdversarialDOCXRejectsEmptyArchive(t *testing.T) {
	data := rawZipFixture(t, map[string][]byte{})
	result, err := parseInWASI("empty.docx", data)
	if err == nil || result.ErrorCode != "docx_invalid" {
		t.Fatalf("空归档必须 fail-closed: result %+v err %v", result, err)
	}
}

func TestAdversarialDOCXRejectsDirectoryOnlyEntries(t *testing.T) {
	// 仅目录条目、缺少 OPC 必需部件。
	var out bytes.Buffer
	w := zip.NewWriter(&out)
	for _, dir := range []string{"word/", "word/_rels/", "docProps/"} {
		if _, err := w.CreateHeader(&zip.FileHeader{Name: dir, Method: zip.Store}); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	result, err := parseInWASI("dirs-only.docx", out.Bytes())
	if err == nil || result.ErrorCode != "docx_invalid" {
		t.Fatalf("仅目录条目必须 fail-closed: result %+v err %v", result, err)
	}
}

func TestAdversarialDOCXRejectsDuplicatePartName(t *testing.T) {
	var out bytes.Buffer
	w := zip.NewWriter(&out)
	for _, name := range []string{"word/document.xml", "docProps/app.xml", "[Content_Types].xml", "_rels/.rels", "customXml/dup.xml", "customXml/dup.xml"} {
		entry, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte("<x/>")); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	result, err := parseInWASI("duplicate-part.docx", out.Bytes())
	if err == nil || result.ErrorCode != "docx_invalid" {
		t.Fatalf("重复部件名必须 fail-closed: result %+v err %v", result, err)
	}
}

func TestAdversarialDOCXRejectsEmbeddedBinEntry(t *testing.T) {
	files := mustValidDOCXFiles(t, nil)
	data := rawZipFixture(t, map[string][]byte{
		"[Content_Types].xml":      []byte(files["[Content_Types].xml"]),
		"_rels/.rels":              []byte(files["_rels/.rels"]),
		"word/document.xml":        []byte(files["word/document.xml"]),
		"docProps/app.xml":         []byte(files["docProps/app.xml"]),
		"word/embeddings/ole1.bin": {0x00, 0x01},
	})
	result, err := parseInWASI("embedded.docx", data)
	if err == nil || result.ErrorCode != "docx_embedded_content_unsupported" {
		t.Fatalf("嵌入二进制条目必须拒绝: result %+v err %v", result, err)
	}
}

// dtdEntityVariants：DOCTYPE 内嵌实体 / 外部实体 / 实体爆炸 / 超长实体。
// Go encoding/xml 不解析内部/外部实体声明，也不回连外部 DTD；正文或属性里出现未解析实体
// 即 Token() 报错，部件整体 fail-closed。
var dtdEntityVariants = []struct {
	label   string
	doctype string
}{
	{"internal-entity", `<!DOCTYPE Relationships [<!ENTITY x "hello">]>`},
	{"external-entity", `<!DOCTYPE Relationships SYSTEM "http://127.0.0.1:9/evil.dtd" [<!ENTITY x "hello">]>`},
	{"entity-explosion", `<!DOCTYPE Relationships [<!ENTITY a "&b;"><!ENTITY b "&a;">]>`},
	{"long-entity", `<!DOCTYPE Relationships [<!ENTITY x "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA">]>`},
}

func TestAdversarialXMLPartsRejectDTDEntityVariants(t *testing.T) {
	// 部件正文/属性中引用实体（&x;），迫使解码器在未声明实体上报错。
	partCases := []struct {
		part string
		base string
	}{
		{"_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="&x;"/></Relationships>`},
		{"[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="&x;" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`},
	}
	for _, part := range partCases {
		for _, variant := range dtdEntityVariants {
			t.Run(part.part+"|"+variant.label, func(t *testing.T) {
				files := mustValidDOCXFiles(t, nil)
				files[part.part] = variant.doctype + part.base
				data := docxFromParts(t, files)
				result, err := parseInWASI("entity-variant.docx", data)
				if err == nil {
					t.Fatalf("DTD 实体变体必须 fail-closed: result %+v", result)
				}
				if result.ErrorCode == "" {
					t.Fatal("拒绝回执必须携带 ErrorCode")
				}
			})
		}
	}

	// app.xml 的实体变体：savedDOCXPages 解析失败 → 分页不可验证，仍 fail-closed。
	for _, variant := range dtdEntityVariants {
		t.Run("docProps/app.xml|"+variant.label, func(t *testing.T) {
			files := mustValidDOCXFiles(t, nil)
			files["docProps/app.xml"] = variant.doctype + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>&x;</Pages></Properties>`
			data := docxFromParts(t, files)
			result, err := parseInWASI("entity-app.docx", data)
			if err == nil {
				t.Fatalf("app.xml 实体变体必须 fail-closed: result %+v", result)
			}
			if result.ErrorCode != "docx_page_count_unverifiable" && result.ErrorCode != "docx_invalid" {
				t.Fatalf("app.xml 实体变体拒绝码异常: %+v", result)
			}
		})
	}
}

// 裸 DOCTYPE 引用外部 SYSTEM DTD：Go stdlib 不回连、不展开内部实体；此处固定该安全行为——
// 解析不发生外部网络请求，正文不出现被展开的实体内容。
func TestAdversarialBareDoctypeExternalSystemIsInert(t *testing.T) {
	rels := `<!DOCTYPE Relationships SYSTEM "http://127.0.0.1:9/evil.dtd"><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
	data := docxFromParts(t, map[string]string{"_rels/.rels": rels})
	result, err := parseInWASI("bare-doctype.docx", data)
	if err != nil {
		t.Fatalf("裸 DOCTYPE（未引用实体）当前为惰性接受，不应报错: %v", err)
	}
	if strings.Contains(result.Text, "hello") || strings.Contains(result.Text, "evil") {
		t.Fatalf("外部 DTD 内容不得进入正文: %q", result.Text)
	}
}

func TestAdversarialMainDocumentDoesNotExpandUnknownEntities(t *testing.T) {
	documentXML := `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&#65; &amp; &unknown; &unknown2;</w:t></w:r></w:p></w:body></w:document>`
	data := docxFromParts(t, map[string]string{"word/document.xml": documentXML})
	result, err := parseInWASI("entities.docx", data)
	if err != nil {
		t.Fatalf("合法主文档（含未知实体）应解析: %v", err)
	}
	// 数字引用与预定义实体解码；未知实体原样保留，不展开、不回连。
	if !strings.Contains(result.Text, "A &") {
		t.Fatalf("数字/预定义实体应被解码: %q", result.Text)
	}
	if !strings.Contains(result.Text, "&unknown;") || !strings.Contains(result.Text, "&unknown2;") {
		t.Fatalf("未知实体必须原样透出，不得展开: %q", result.Text)
	}
}

func TestAdversarialPDFRejectsCorruptBytes(t *testing.T) {
	result, err := parseInWASI("corrupt.pdf", bytes.Repeat([]byte{0x25}, 256))
	if err == nil || (result.ErrorCode != "pdf_invalid_or_encrypted" && result.ErrorCode != "pdf_no_text_layer") {
		t.Fatalf("损坏 PDF 必须 fail-closed: result %+v err %v", result, err)
	}
}

func TestAdversarialCSVRejectsEmpty(t *testing.T) {
	result, err := parseInWASI("empty.csv", []byte(""))
	if err == nil || result.ErrorCode != "document_size_invalid" {
		t.Fatalf("空输入必须在格式分发前拒绝: result %+v err %v", result, err)
	}
}

// 确认公开入口不把内部路径或正文带进错误：文件名仅作元数据，解析只读 stdin。
func TestAdversarialParseRejectsOversizedPayloadWithoutFilesystemAccess(t *testing.T) {
	over := make([]byte, maxBytes+1)
	_, err := Parse(context.Background(), "C:\\private\\outside.docx", over)
	if err == nil {
		t.Fatal("超限输入必须在读取解析器前拒绝")
	}
	if strings.Contains(err.Error(), "C:\\private") {
		t.Fatalf("错误不得回显内部路径: %v", err)
	}
}
