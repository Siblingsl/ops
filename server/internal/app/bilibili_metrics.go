package app

import "ops/internal/platformfmt"

// C-06 UC-06-4：Bilibili 复盘指标口径映射（纯函数，不写库、不调平台接口）。
//
// 字段口径（docs/44 §4.2 ④ / §7 指标体系）：
//   - 通用漏斗字段：播放→reads/impressions、点赞→likes、收藏→favorites、评论→comments、
//     分享→shares、净涨粉→follows_gained，落既有 metric_snapshot 标准列。
//   - B站专属字段：coins（投币）、danmaku（弹幕）写入既有 metric_meta JSONB（00143 模式），
//     不膨胀表列；本文件不修改 platformfmt 注册表的 MetricsSchema。
//   - 派生比率（bp = 万分之，0..10000）：
//       coin_play_ratio_bp   = 投币/播放 ×10000，检验干货硬核度
//       fav_play_ratio_bp    = 收藏/播放 ×10000，检验工具教程价值
//       triple_rate_bp       = (点赞+投币+收藏)/播放 ×10000，综合三连效率
//   - 完播率 completion_rate_bp（0..10000）与平均观看时长 avg_view_duration_sec
//     对应 00143 新增视频列。
//
// UP 主对标拆解：复用 A-02/A-08 外部数据；A-08 未完成前本文件只提供口径函数与单测，
// 对标拆解视图依赖后续 A-08 落地（见 docs/46 C-06 UC-06-4 阻塞说明）。

// BilibiliMetricInput 是桌面端只读回读到的原始指标。
type BilibiliMetricInput struct {
	Views              int64 // 播放量
	Likes              int64 // 点赞
	Coins              int64 // 投币
	Danmaku            int64 // 弹幕
	Favorites         int64 // 收藏
	Comments           int64 // 评论
	Shares             int64 // 分享
	FollowersGained    int64 // 净涨粉
	AvgViewDurationSec int   // 平均观看时长（秒）
	CompletionRateBP   int   // 完播率（bp，0..10000）
}

// BilibiliMetricMeta 是写入 metric_meta JSONB 的 B站专属字段与派生比率。
type BilibiliMetricMeta struct {
	Coins             int64 `json:"coins"`
	Danmaku           int64 `json:"danmaku"`
	CoinPlayRatioBP   int64 `json:"coin_play_ratio_bp"`
	FavPlayRatioBP    int64 `json:"fav_play_ratio_bp"`
	TripleRateBP      int64 `json:"triple_rate_bp"`
	CompletionRateBP  int   `json:"completion_rate_bp"`
	AvgViewDurationSec int  `json:"avg_view_duration_sec"`
}

// MapBilibiliMetrics 把原始采集指标映射为标准漏斗 + B站专属 metric_meta。
// 播放量为 0 时派生比率一律为 0，避免除零；不伪造数据。
func MapBilibiliMetrics(in BilibiliMetricInput) BilibiliMetricMeta {
	meta := BilibiliMetricMeta{
		Coins:              in.Coins,
		Danmaku:            in.Danmaku,
		CompletionRateBP:   in.CompletionRateBP,
		AvgViewDurationSec: in.AvgViewDurationSec,
	}
	if in.Views > 0 {
		meta.CoinPlayRatioBP = in.Coins * 10000 / in.Views
		meta.FavPlayRatioBP = in.Favorites * 10000 / in.Views
		meta.TripleRateBP = (in.Likes + in.Coins + in.Favorites) * 10000 / in.Views
	}
	return meta
}

// bilibiliMetricFieldMapping 描述 B站指标到既有存储字段的映射口径，供复盘视图与测试核对。
type bilibiliMetricFieldMapping struct {
	MetaKey   string `json:"meta_key"`
	Standard  string `json:"standard_column"`
	Family    string `json:"family"`
	Unit      string `json:"unit"`
}

// BilibiliMetricFieldMapping 返回 B站指标口径映射的只读副本（纯描述，不落库）。
func BilibiliMetricFieldMapping() []bilibiliMetricFieldMapping {
	return []bilibiliMetricFieldMapping{
		{MetaKey: "views", Standard: "reads/impressions", Family: "L2_reads", Unit: "times"},
		{MetaKey: "likes", Standard: "likes", Family: "L4_interactions", Unit: "count"},
		{MetaKey: "coins", Standard: "metric_meta.coins", Family: "L4_interactions", Unit: "count"},
		{MetaKey: "danmaku", Standard: "metric_meta.danmaku", Family: "L4_interactions", Unit: "count"},
		{MetaKey: "favorites", Standard: "favorites", Family: "L4_interactions", Unit: "count"},
		{MetaKey: "comments", Standard: "comments", Family: "L4_interactions", Unit: "count"},
		{MetaKey: "shares", Standard: "shares", Family: "L4_interactions", Unit: "count"},
		{MetaKey: "follows_gained", Standard: "follows_gained", Family: "L5_conversion", Unit: "users"},
		{MetaKey: "coin_play_ratio_bp", Standard: "metric_meta.coin_play_ratio_bp", Family: "L4_interactions", Unit: "bp"},
		{MetaKey: "fav_play_ratio_bp", Standard: "metric_meta.fav_play_ratio_bp", Family: "L4_interactions", Unit: "bp"},
		{MetaKey: "triple_rate_bp", Standard: "metric_meta.triple_rate_bp", Family: "L4_interactions", Unit: "bp"},
		{MetaKey: "completion_rate_bp", Standard: "completion_rate_bp", Family: "L2_reads", Unit: "bp"},
		{MetaKey: "avg_view_duration_sec", Standard: "avg_view_duration_sec", Family: "L2_reads", Unit: "seconds"},
	}
}

// BilibiliRegistryFormats 返回注册表中 bilibili 形态键（含 planned）；仅用于校验与展示边界核对。
func BilibiliRegistryFormats() []string {
	defs := platformfmt.Formats("bilibili", true)
	out := make([]string, 0, len(defs))
	for _, def := range defs {
		out = append(out, def.Key)
	}
	return out
}
