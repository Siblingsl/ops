package app

import (
	"fmt"
	"math/big"
	"strings"
)

// ---------- 指标单位枚举与归一化（B-16 / UB-16-1） ----------
//
// 冻结口径（开工时以 schema 实测 CHECK 为准，迁移 00079 Up）：
//   - metric_snapshot.read_unit / share_unit 允许值为 users / times / count / unknown；
//     不新增不兼容枚举、不改旧列语义、不加迁移/列/路由/flag。
//   - 前端数量量级快捷选项：个(count)、万(wan)、千(qian)、%(percent)。
//     保存时按「值 × 单位倍数」归一化后存入既有 int 计数列；DB 口径单位落既有枚举。
//   - 比率类（%）与计数字段不兼容：计数字段写入比率单位返回 422。
//   - 单位缺失 / unknown 保持 unknown，不默认 count，不反推。

// 前端可选择的数量量级 token（与既有 DB 口径单位区分开）。
const (
	metricTokenCount   = "count"   // 个：计数，倍数 1
	metricTokenWan     = "wan"     // 万：倍数 10000
	metricTokenQian    = "qian"    // 千：倍数 1000
	metricTokenPercent = "percent" // %：比率类，计数字段不接受
	metricTokenUnknown = "unknown" // 未识别 / 未选择：保持 unknown
)

// allowedMetricDBUnits 与迁移 00079 的 CHECK 约束保持一致。
var allowedMetricDBUnits = map[string]bool{
	metricUnitUsers:   true,
	metricUnitTimes:   true,
	metricUnitCount:   true,
	metricUnitUnknown: true,
}

// validateMetricDBUnit 校验落库口径单位是否在 schema 允许集合内；空串视为未提供。
func validateMetricDBUnit(unit string) error {
	if unit == "" || allowedMetricDBUnits[unit] {
		return nil
	}
	return fmt.Errorf("单位「%s」不在允许集合内（users/times/count/unknown）", unit)
}

// metricMagnitudeToken 解析前端/识别出的数量量级 token，返回倍数、是否比率类、归一化后的 DB 口径单位。
// 未识别 token 返回 known=false，调用方必须保持 unknown，不得默认 count。
func metricMagnitudeToken(token string) (multiplier int64, ratio bool, dbUnit string, known bool) {
	switch strings.ToLower(strings.TrimSpace(token)) {
	case "", metricTokenUnknown:
		return 1, false, metricUnitUnknown, false
	case metricTokenCount, "个":
		return 1, false, metricUnitCount, true
	case metricTokenWan, "万":
		return 10000, false, metricUnitCount, true
	case metricTokenQian, "千":
		return 1000, false, metricUnitCount, true
	case metricTokenPercent, "%":
		return 1, true, metricTokenPercent, true
	default:
		return 0, false, "", false
	}
}

// metricSuffixToken 从原始数字文本尾部提取单位量级 token（如 "1.2万" → wan、"3千" → qian、"4.5%" → percent）。
func metricSuffixToken(raw string) string {
	t := strings.TrimSpace(raw)
	switch {
	case strings.HasSuffix(t, "%"):
		return metricTokenPercent
	case strings.HasSuffix(t, "万"):
		return metricTokenWan
	case strings.HasSuffix(t, "千"):
		return metricTokenQian
	case strings.HasSuffix(t, "亿"):
		return "yi"
	case strings.HasSuffix(t, "w"), strings.HasSuffix(t, "W"):
		return metricTokenWan
	default:
		return metricTokenCount
	}
}

// parseMetricNumber 去掉千分位、尾部 + 与单位符号，返回数值 Rat 与后缀 token。
func parseMetricNumber(raw string) (rat *big.Rat, token string, ratio bool, err error) {
	t := strings.ReplaceAll(strings.TrimSpace(raw), ",", "")
	t = strings.ReplaceAll(t, "，", "")
	t = strings.TrimSuffix(t, "+")
	if t == "" {
		return nil, metricTokenUnknown, false, nil
	}
	token = metricSuffixToken(t)
	ratio = token == metricTokenPercent
	num := t
	switch token {
	case metricTokenWan:
		num = strings.TrimSuffix(strings.TrimSuffix(strings.TrimSuffix(num, "万"), "w"), "W")
	case metricTokenQian:
		num = strings.TrimSuffix(num, "千")
	case "yi":
		num = strings.TrimSuffix(num, "亿")
	case metricTokenPercent:
		num = strings.TrimSuffix(num, "%")
	}
	parsed, okRat := new(big.Rat).SetString(num)
	if !okRat || parsed.Sign() < 0 {
		return nil, "", false, fmt.Errorf("「%s」不是有效数字", raw)
	}
	rat = parsed
	return rat, token, ratio, nil
}

// normalizeMetricCountCell 把一个原始单元格（如 "1.2万"、"3千"、"4.5%"）解析为归一化整数、量级 token 与比率标记。
// 空单元格返回 unknown token 且不报错；无法识别的后缀或非法数字返回错误。
func normalizeMetricCountCell(raw string) (value int64, token string, ratio bool, err error) {
	rat, token, ratio, err := parseMetricNumber(raw)
	if err != nil {
		return 0, "", false, err
	}
	if rat == nil {
		return 0, metricTokenUnknown, false, nil
	}
	if ratio {
		// 比率类（%）不展开为计数值；是否允许写入由调用方按字段类型判定。
		return 0, token, true, nil
	}
	multiplier := int64(1)
	switch token {
	case metricTokenWan:
		multiplier = 10000
	case metricTokenQian:
		multiplier = 1000
	case "yi":
		multiplier = 100000000
	}
	scaled := new(big.Rat).Mul(rat, big.NewRat(multiplier, 1))
	if !scaled.IsInt() || !scaled.Num().IsInt64() {
		return 0, "", false, fmt.Errorf("「%s」归一化后不是整数或超出安全范围", raw)
	}
	return scaled.Num().Int64(), token, false, nil
}

// resolveMetricCount 按声明的量级 token 归一化计数值。
// 计数类：值 × 倍数，DB 口径单位落 count；比率类（%）用于计数字段返回 422 错误。
// 未提供 token（unknown）时不反推，返回 unknown 单位，调用方保持口径 unknown。
func resolveMetricCount(raw string, declaredToken string) (normalized int64, dbUnit string, err error) {
	multiplier, ratio, resolvedDB, known := metricMagnitudeToken(declaredToken)
	if !known {
		return 0, metricUnitUnknown, nil
	}
	if ratio {
		return 0, "", fmt.Errorf("比率单位（%%）不适用于计数字段，请核对后再保存")
	}
	rat, _, _, perr := parseMetricNumber(raw)
	if perr != nil {
		return 0, "", perr
	}
	if rat == nil {
		return 0, resolvedDB, nil
	}
	scaled := new(big.Rat).Mul(rat, big.NewRat(multiplier, 1))
	if !scaled.IsInt() || !scaled.Num().IsInt64() {
		return 0, "", fmt.Errorf("「%s」归一化后不是整数或超出安全范围", raw)
	}
	return scaled.Num().Int64(), resolvedDB, nil
}

