package app

import (
	"encoding/hex"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

// BW-05（docs/51 §4.5）：指纹 seed 确定性、OS 模板完整性、覆盖项白名单、
// .moltskin-fingerprint.json 一致性比较纯函数单测。
// 约束：不得使用 math/rand 或时间输入；本文件同样不引入随机数。

var bw05TestSalt = []byte("0123456789abcdef0123456789abcdef") // 32 字节固定盐

func TestAgentWindowFingerprintModelSeedsDeterministic(t *testing.T) {
	first, err := DeriveFingerprintSeeds(bw05TestSalt, "window-001")
	if err != nil {
		t.Fatalf("derive seeds: %v", err)
	}
	second, err := DeriveFingerprintSeeds(bw05TestSalt, "window-001")
	if err != nil {
		t.Fatalf("derive seeds second: %v", err)
	}
	if first != second {
		t.Fatal("同窗同盐 seed 必须稳定（纯函数确定性）")
	}
	for name, seed := range map[string]string{
		"canvas": first.CanvasSeed, "rects": first.ClientRectsSeed,
		"audio": first.AudioSeed, "hardware": first.HardwareSeed,
	} {
		if len(seed) != 64 {
			t.Fatalf("%s seed 必须为 64 hex，got len=%d", name, len(seed))
		}
		if _, err := hex.DecodeString(seed); err != nil {
			t.Fatalf("%s seed 不是合法 hex: %v", name, err)
		}
	}
	seeds := []string{first.CanvasSeed, first.ClientRectsSeed, first.AudioSeed, first.HardwareSeed}
	for i := 0; i < len(seeds); i++ {
		for j := i + 1; j < len(seeds); j++ {
			if seeds[i] == seeds[j] {
				t.Fatalf("不同域 seed 不得相同: %d==%d", i, j)
			}
		}
	}

	otherWindow, err := DeriveFingerprintSeeds(bw05TestSalt, "window-002")
	if err != nil {
		t.Fatal(err)
	}
	if otherWindow == first {
		t.Fatal("不同 window_id 的 seed 必须独立")
	}
	if otherWindow.CanvasSeed == first.CanvasSeed || otherWindow.HardwareSeed == first.HardwareSeed {
		t.Fatal("不同 window_id 至少部分 seed 应不同")
	}

	otherSalt := []byte("ffffffffffffffffffffffffffffffff")
	saltChanged, err := DeriveFingerprintSeeds(otherSalt, "window-001")
	if err != nil {
		t.Fatal(err)
	}
	if saltChanged.CanvasSeed == first.CanvasSeed {
		t.Fatal("工作区盐变化后 seed 必须变化")
	}

	if _, err := DeriveFingerprintSeeds(nil, "window-001"); err == nil {
		t.Fatal("空盐必须报错（fail closed，不得退化为随机）")
	}
	if _, err := DeriveFingerprintSeeds(bw05TestSalt, "  "); err == nil {
		t.Fatal("空 window_id 必须报错")
	}
}

func TestAgentWindowFingerprintModelTemplatesComplete(t *testing.T) {
	for _, family := range []string{"windows", "macos", "linux"} {
		tpl, err := FingerprintTemplateForOS(family)
		if err != nil {
			t.Fatalf("template %s: %v", family, err)
		}
		if tpl.OSFamily != family {
			t.Fatalf("family mismatch: %s vs %s", tpl.OSFamily, family)
		}
		required := map[string]string{
			"os_version":    tpl.OSVersion,
			"arch":          tpl.Arch,
			"ua_platform":   tpl.UAPlatform,
			"ua":            tpl.UA,
			"locale":        tpl.Locale,
			"accept_lang":   tpl.AcceptLang,
			"timezone":      tpl.Timezone,
			"webgl_profile": tpl.WebGLProfile,
			"font_pack":     tpl.FontPack,
			"font_filter":   tpl.FontFilter,
			"speech_voices": tpl.SpeechVoices,
		}
		for name, value := range required {
			if strings.TrimSpace(value) == "" {
				t.Fatalf("%s 模板字段 %s 不得为空", family, name)
			}
		}
		if tpl.Screen.Width < 800 || tpl.Screen.Height < 600 || tpl.Screen.DPR < 0.5 || tpl.Screen.DPR > 4 {
			t.Fatalf("%s 屏幕/DPR 越界: %+v", family, tpl.Screen)
		}
		if tpl.WindowWidth < 320 || tpl.WindowHeight < 240 {
			t.Fatalf("%s 窗口尺寸非法", family)
		}
		if tpl.HardwareConcurrency < 1 || tpl.DeviceMemory < 1 {
			t.Fatalf("%s 硬件字段非法", family)
		}
		if len(tpl.FontWhitelist) < 5 {
			t.Fatalf("%s 字体白名单至少 5 项，got %d", family, len(tpl.FontWhitelist))
		}
		if len(tpl.ScreenVariants) == 0 || len(tpl.HardwareConcurrencyOptions) == 0 ||
			len(tpl.DeviceMemoryOptions) == 0 || len(tpl.WebGLProfiles) == 0 || len(tpl.FontPacks) == 0 {
			t.Fatalf("%s 模板候选集合不得为空", family)
		}
		if !strings.Contains(tpl.PlatformSpec(), family+":") {
			t.Fatalf("%s PlatformSpec 形状错误: %s", family, tpl.PlatformSpec())
		}
	}

	// 模板表返回深拷贝：调用方修改不得污染后续调用。
	win, _ := FingerprintTemplateForOS("windows")
	win.FontWhitelist[0] = "MUTATED"
	win2, _ := FingerprintTemplateForOS("windows")
	if win2.FontWhitelist[0] == "MUTATED" {
		t.Fatal("模板必须返回深拷贝")
	}
	if _, err := FingerprintTemplateForOS("android"); err == nil {
		t.Fatal("不支持的 OS 家族必须报错（本期仅 Win/Mac/Linux）")
	}
}

func TestAgentWindowFingerprintModelBuildAndOverrides(t *testing.T) {
	win, err := FingerprintTemplateForOS("windows")
	if err != nil {
		t.Fatal(err)
	}
	overrides := map[string]any{
		"timezone":             "America/Los_Angeles",
		"locale":               "en-US",
		"screen_w":             2560,
		"screen_h":             1440,
		"dpr":                  1.25,
		"hardware_concurrency": 12,
		"device_memory":        16,
		"canvas_readback":      true,
		"webrtc_policy":        "block",
		"geolocation_policy":   "custom",
		"geolocation_lat":      34.0522,
		"geolocation_lon":      -118.2437,
		"geolocation_acc_m":    50,
	}
	a1, err := BuildFingerprintArchive("window-001", "ws-1", bw05TestSalt, win, overrides)
	if err != nil {
		t.Fatalf("build with valid overrides: %v", err)
	}
	if a1.Timezone != "America/Los_Angeles" || a1.ScreenW != 2560 || a1.DPR != 1.25 ||
		!a1.CanvasReadback || a1.WebRTCPolicy != "block" || a1.GeolocationLat == nil {
		t.Fatalf("覆盖项未正确应用: %+v", a1)
	}
	if a1.Platform != "windows:10.0.0:x86_64" {
		t.Fatalf("platform 派生错误: %s", a1.Platform)
	}

	// 同输入稳定（无随机/时间）。
	a2, err := BuildFingerprintArchive("window-001", "ws-1", bw05TestSalt, win, overrides)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(a1, a2) {
		t.Fatal("相同输入的档案必须完全一致")
	}

	// 未知覆盖键必须拒绝，并在错误中带键名。
	for _, bad := range []map[string]any{
		{"seed": "deadbeef"},
		{"window_id": "other"},
		{"canvas_seed": strings.Repeat("a", 64)},
		{"unknown_key": 1},
	} {
		if err := ValidateFingerprintOverrides("windows", bad); err == nil {
			t.Fatalf("未知覆盖键应被拒绝: %v", bad)
		} else if !strings.Contains(err.Error(), "seed") && !strings.Contains(err.Error(), "window_id") &&
			!strings.Contains(err.Error(), "canvas_seed") && !strings.Contains(err.Error(), "unknown_key") {
			t.Fatalf("错误信息应包含被拒键名，got %v", err)
		}
	}

	// 已知键但取值非法也拒绝。
	invalid := []map[string]any{
		{"webrtc_policy": "weird"},
		{"dpr": 9.9},
		{"screen_w": 100},
		{"device_memory": 6},
		{"canvas_readback": "yes"},
		{"timezone": 123},
	}
	for _, bad := range invalid {
		if err := ValidateFingerprintOverrides("windows", bad); err == nil {
			t.Fatalf("非法覆盖值应被拒绝: %v", bad)
		}
	}

	// 白名单必须包含常用控制键且排序稳定。
	keys := AllowedFingerprintOverrideKeys()
	if len(keys) < 15 {
		t.Fatalf("白名单键数量异常: %d", len(keys))
	}
	for _, want := range []string{"timezone", "locale", "screen_w", "dpr", "webgl_profile", "font_pack", "geolocation_policy"} {
		if !fingerprintContainsString(keys, want) {
			t.Fatalf("白名单缺少 %s", want)
		}
	}
}

func TestAgentWindowFingerprintModelCompareFile(t *testing.T) {
	win, _ := FingerprintTemplateForOS("windows")
	a, err := BuildFingerprintArchive("window-001", "ws-1", bw05TestSalt, win,
		map[string]any{"timezone": "America/Los_Angeles"})
	if err != nil {
		t.Fatal(err)
	}

	// 1) 投影文件与档案一致：Matched。
	projection := FingerprintFileProjection(a)
	raw, err := json.Marshal(projection)
	if err != nil {
		t.Fatal(err)
	}
	report, err := CompareFingerprintFile(a, raw)
	if err != nil {
		t.Fatalf("compare happy path: %v", err)
	}
	if !report.Matched || len(report.Missing) != 0 || len(report.Conflicts) != 0 {
		t.Fatalf("一致文件应 Matched，got %+v", report)
	}

	// 2) 缺失 timezone + 平台冲突：报告必须给出字段名与期望值/实际值。
	var mutated map[string]any
	if err := json.Unmarshal(raw, &mutated); err != nil {
		t.Fatal(err)
	}
	delete(mutated, "browser_timezone")
	mutated["chromium_platform"] = "windows:11.0.0:x86_64"
	mutatedRaw, _ := json.Marshal(mutated)
	report, err = CompareFingerprintFile(a, mutatedRaw)
	if err != nil {
		t.Fatal(err)
	}
	if report.Matched {
		t.Fatal("存在缺失/冲突时 Matched 必须为 false")
	}
	if !fingerprintContainsString(report.Missing, "browser_timezone") {
		t.Fatalf("Missing 应包含 browser_timezone，got %v", report.Missing)
	}
	var platformConflict *FingerprintFieldConflict
	for i := range report.Conflicts {
		if report.Conflicts[i].Field == "chromium_platform" {
			platformConflict = &report.Conflicts[i]
		}
	}
	if platformConflict == nil {
		t.Fatalf("Conflicts 应包含 chromium_platform，got %+v", report.Conflicts)
	}
	if platformConflict.Expected != a.Platform || platformConflict.Actual != "windows:11.0.0:x86_64" {
		t.Fatalf("冲突字段期望值/实际值不正确: %+v", platformConflict)
	}

	// 3) 上游 u32 数字 seed 属不同派生格式：Skipped，不算冲突。
	var numericSeed map[string]any
	_ = json.Unmarshal(raw, &numericSeed)
	numericSeed["canvas_noise_seed"] = 12345
	numericRaw, _ := json.Marshal(numericSeed)
	report, err = CompareFingerprintFile(a, numericRaw)
	if err != nil {
		t.Fatal(err)
	}
	if !fingerprintContainsString(report.Skipped, "canvas_noise_seed") {
		t.Fatalf("数字 seed 应记入 Skipped，got %v", report.Skipped)
	}
	for _, c := range report.Conflicts {
		if c.Field == "canvas_noise_seed" {
			t.Fatal("u32 数字 seed 不应判为冲突")
		}
	}

	// 4) 非法 JSON 报错；nil 档案报错。
	if _, err := CompareFingerprintFile(a, []byte("{not-json")); err == nil {
		t.Fatal("非法 JSON 必须返回错误")
	}
	if _, err := CompareFingerprintFile(nil, raw); err == nil {
		t.Fatal("nil 期望档案必须返回错误")
	}
}
