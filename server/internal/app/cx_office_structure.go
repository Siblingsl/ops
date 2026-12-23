package app

// B-09（RC-14 解冻，D-252.3.1）：Office 产物 OOXML 包结构校验。
//
// 既有两道校验分工：
//   - cxValidateOfficeZIPSafety：挡路径穿越、绝对路径、NUL、重复条目与解压炸弹；
//   - cxValidateOfficeArtifact：复核 AIGC=true 自定义属性、core description 与 DOCX 页脚声明。
//
// 本文件补齐包结构与 XML 良构性（本地可验证部分，不依赖真实 Office/WPS 打开）：
//   - [Content_Types].xml 必须存在；
//   - 所有 .xml / .rels 部件必须是良构 XML；
//   - 关系部件 Id 唯一；相对 Target 按 OPC 约定解析后必须命中包内既有部件
//     （TargetMode=External 为外部链接，不做包内闭合校验，但走严格 scheme 白名单）；
//   - 不得残留模板占位符 {{TITLE}}/{{SUBTITLE}}/{{BODY}}/{{REVISION}}。
//
// 失败一律 422 artifact_invalid；不放宽既有 AIGC/页脚口径，也不替代真实 Office 打开兼容验证。

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
)

// cxOfficePlaceholderRe 匹配渲染后不应残留的模板占位符。
var cxOfficePlaceholderRe = regexp.MustCompile(`\{\{(?:TITLE|SUBTITLE|BODY|REVISION)\}\}`)

type cxOfficeRelPart struct {
	XMLName xml.Name      `xml:"Relationships"`
	Rels    []cxOfficeRel `xml:"Relationship"`
}

type cxOfficeRel struct {
	ID         string `xml:"Id,attr"`
	Type       string `xml:"Type,attr"`
	Target     string `xml:"Target,attr"`
	TargetMode string `xml:"TargetMode,attr"`
}

// cxValidateOfficeStructure 解包 Office 产物并做 OOXML 包结构与良构性校验。
func cxValidateOfficeStructure(kind string, data []byte) error {
	_ = kind
	r, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物不是可解析的压缩包")
	}
	parts := map[string][]byte{}
	for _, f := range r.File {
		rc, err := f.Open()
		if err != nil {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物部件无法读取")
		}
		body, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物部件读取失败")
		}
		parts[f.Name] = body
	}
	if _, ok := parts["[Content_Types].xml"]; !ok {
		return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物缺少 [Content_Types].xml")
	}
	for name, body := range parts {
		if !strings.HasSuffix(name, ".xml") && !strings.HasSuffix(name, ".rels") {
			continue
		}
		if err := cxOfficeXMLWellFormed(body); err != nil {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物 XML 部件良构性无效："+name)
		}
		if cxOfficePlaceholderRe.Match(body) {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物残留未替换模板占位符："+name)
		}
	}
	for name, body := range parts {
		if !strings.HasSuffix(name, ".rels") {
			continue
		}
		if err := cxOfficeCheckRels(name, body, parts); err != nil {
			return err
		}
	}
	return nil
}

// cxOfficeXMLWellFormed 逐节点解码，确认整段 XML 良构且无尾随垃圾数据。
func cxOfficeXMLWellFormed(body []byte) error {
	dec := xml.NewDecoder(bytes.NewReader(body))
	for {
		_, err := dec.Token()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

// cxOfficeCheckRels 校验单个关系部件：Id 唯一、Target 闭合到包内既有部件。
func cxOfficeCheckRels(relsName string, body []byte, parts map[string][]byte) error {
	var rels cxOfficeRelPart
	if err := xml.Unmarshal(body, &rels); err != nil {
		return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物关系部件解析失败："+relsName)
	}
	seen := map[string]bool{}
	for _, rel := range rels.Rels {
		if rel.ID == "" {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物关系部件缺少 Id："+relsName)
		}
		if seen[rel.ID] {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物关系 Id 重复："+relsName+" "+rel.ID)
		}
		seen[rel.ID] = true
		if strings.EqualFold(rel.TargetMode, "External") {
			if err := cxOfficeCheckExternalTarget(rel.Target, relsName); err != nil {
				return err
			}
			continue
		}
		if rel.Target == "" {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物关系 Target 为空："+relsName)
		}
		var resolved string
		if strings.HasPrefix(rel.Target, "/") {
			resolved = path.Clean(strings.TrimPrefix(rel.Target, "/"))
		} else {
			resolved = path.Join(cxOfficeRelBaseDir(relsName), rel.Target)
		}
		if !cxOfficePartNameSafe(resolved) {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物关系目标路径越界："+relsName)
		}
		if _, ok := parts[resolved]; !ok {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物关系目标部件缺失："+resolved)
		}
	}
	return nil
}

// cxOfficeCheckExternalTarget 对 TargetMode=External 的关系做严格 scheme 白名单校验。
// 仅允许 http/https（必须有合法 host、不含 userinfo）与 mailto（必须有非空地址）；
// 其余 scheme（javascript:/file:/data:/ftp: 等）、无 scheme 的相对/协议相对引用、
// userinfo、控制字符/空白/反斜杠、缺 host 的 http(s)、缺地址的 mailto 一律拒绝。
// 错误文案只回显关系部件名，不回显 Target 本身，避免泄漏敏感内容。
func cxOfficeCheckExternalTarget(target, relsName string) error {
	if strings.TrimSpace(target) == "" {
		return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物外部链接目标为空："+relsName)
	}
	for _, r := range target {
		if r <= 0x1F || r == 0x20 || r == 0x7F || r == '\\' {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物外部链接目标含非法字符："+relsName)
		}
	}
	u, err := url.Parse(target)
	if err != nil {
		return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物外部链接目标无法解析："+relsName)
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
		if u.User != nil {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物外部链接目标含用户信息："+relsName)
		}
		if u.Hostname() == "" {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物外部链接目标缺少主机："+relsName)
		}
	case "mailto":
		if strings.SplitN(u.Opaque, "?", 2)[0] == "" {
			return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物外部链接邮件地址为空："+relsName)
		}
	default:
		return apiErr(http.StatusUnprocessableEntity, "artifact_invalid", "Office 产物外部链接协议不被允许："+relsName)
	}
	return nil
}

// cxOfficeRelBaseDir 按 OPC 约定给出关系部件 Target 的基准目录：
//   - 包根关系 `_rels/.rels` 相对包根；
//   - `word/_rels/document.xml.rels` 相对 `word/`（去掉 `_rels` 层级）。
func cxOfficeRelBaseDir(relsName string) string {
	if relsName == "_rels/.rels" {
		return "."
	}
	dir := path.Dir(relsName)
	if path.Base(dir) == "_rels" {
		return path.Dir(dir)
	}
	return dir
}

// cxOfficePartNameSafe 拒绝绝对路径、反斜杠与 . / .. 路径段（OPC 部件名一律正斜杠）。
func cxOfficePartNameSafe(name string) bool {
	if name == "" || strings.HasPrefix(name, "/") || strings.Contains(name, "\\") {
		return false
	}
	for _, seg := range strings.Split(name, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
	}
	return true
}
