// BW-05（docs/51 §4.5；规格 docs/50 §5.4、§9.2–§9.4）：AI 浏览器窗口指纹模型纯函数。
//
// 职责（本文件是 docs/51 §2.4 冻结契约“agent_window_fingerprint_model.go”的唯一所有者，
// BW-08 指纹档案 API 只能调用、不得修改）：
//   - 由 window_id + 工作区级盐确定性派生 4 个 64-hex HMAC-SHA256 seed（§9.4）；
//   - Win/Mac/Linux 三套 OS 指纹模板（UA 平台/语言/时区/屏幕/DPR/硬件/字体白名单等）；
//   - 生成可序列化的指纹档案结构 FingerprintArchive（不含任何密钥/凭据）；
//   - 覆盖项白名单校验 ValidateFingerprintOverrides（未知键拒绝）；
//   - 与桌面 profile 内 .moltskin-fingerprint.json 的一致性比较 CompareFingerprintFile，
//     报告缺失字段与冲突字段名。
//
// 纯函数约束：禁止 math/rand、禁止 time 等时间相关输入影响 seed/档案；
// 盐由调用方（BW-06/BW-08 服务端）从工作区安全存储读取后传入，本文件不生成随机盐。
// 参考事实：Reference_Projects/Moltskin-Browser/packages/js/src/presets.mjs
// （.moltskin-fingerprint.json 字段名与屏幕 token 形状，只读参考）。
package app

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// 指纹档案结构版本：CompareFingerprintFile 与后续档案演进的兼容基线。
const AgentWindowFingerprintSchemaVersion = 1

// FingerprintFileName 是桌面 profile 目录内内核指纹文件的固定名称（对齐上游）。
const FingerprintFileName = ".moltskin-fingerprint.json"

// 种子域分隔（docs/50 §9.4：domain + "\0" + window_id）。
const (
	FingerprintSeedDomainCanvas      = "canvas"
	FingerprintSeedDomainClientRects = "rects"
	FingerprintSeedDomainAudio       = "audio"
	FingerprintSeedDomainHardware    = "hardware"
)

// FingerprintKernelMajorVersion 与 docs/50 §9.6 锁定的预编译内核大版本一致（159.0.8154.113）。
const FingerprintKernelMajorVersion = "159"

var (
	// ErrFingerprintSaltTooShort 工作区盐至少 16 字节；规格建议 32 字节随机盐。
	ErrFingerprintSaltTooShort = errors.New("fingerprint workspace salt is too short (want >=16 bytes, recommended 32)")
	// ErrFingerprintWindowIDEmpty window_id 不能为空。
	ErrFingerprintWindowIDEmpty = errors.New("fingerprint window_id must not be empty")
	// ErrFingerprintUnknownOS 不支持的 OS 家族。
	ErrFingerprintUnknownOS = errors.New("unknown fingerprint os_family")
	// ErrFingerprintArchiveNil 比较函数收到空档案。
	ErrFingerprintArchiveNil = errors.New("expected fingerprint archive is nil")
	// ErrFingerprintFileInvalidJSON 指纹文件不是合法 JSON 对象。
	ErrFingerprintFileInvalidJSON = errors.New("fingerprint file is not a valid JSON object")
)

// FingerprintSeeds 是四组内核噪声 seed，均为 64 hex（HMAC-SHA256）。
type FingerprintSeeds struct {
	CanvasSeed      string `json:"canvas_seed"`
	ClientRectsSeed string `json:"clientrects_seed"`
	AudioSeed       string `json:"audio_seed"`
	HardwareSeed    string `json:"hardware_seed"`
}

// FingerprintScreenVariant 是模板可选屏幕组合（含任务栏/Dock 扣除后的可用区）。
type FingerprintScreenVariant struct {
	Width           int     `json:"width"`
	Height          int     `json:"height"`
	DPR             float64 `json:"dpr"`
	AvailableWidth  int     `json:"available_width"`
	AvailableHeight int     `json:"available_height"`
}

// FingerprintTemplate 是一个 OS 家族的基线模板与可选项集合（docs/50 §9.4）。
type FingerprintTemplate struct {
	OSFamily            string `json:"os_family"`
	OSVersion           string `json:"os_version"`
	Arch                string `json:"arch"`
	UAPlatform          string `json:"ua_platform"` // navigator.platform 风格 token
	UA                  string `json:"ua"`          // 空字符串表示由内核按平台/版本推导
	Locale              string `json:"locale"`
	AcceptLang          string `json:"accept_lang"`
	Timezone            string `json:"timezone"`
	Screen              FingerprintScreenVariant
	WindowWidth         int      `json:"window_width"`
	WindowHeight        int      `json:"window_height"`
	HardwareConcurrency int      `json:"hardware_concurrency"`
	DeviceMemory        int      `json:"device_memory"`
	WebGLProfile        string   `json:"webgl_profile"`
	WebGLVendor         string   `json:"webgl_vendor"`
	WebGLRenderer       string   `json:"webgl_renderer"`
	FontFilter          string   `json:"font_filter"`
	FontPack            string   `json:"font_pack"`
	SpeechVoices        string   `json:"speech_voices"`
	FontWhitelist       []string `json:"font_whitelist"`

	// 候选集合（供 BW-06 建窗时按显式模板选择；本纯函数不做随机挑选）。
	ScreenVariants             []FingerprintScreenVariant `json:"screen_variants"`
	HardwareConcurrencyOptions []int                      `json:"hardware_concurrency_options"`
	DeviceMemoryOptions        []int                      `json:"device_memory_options"`
	WebGLProfiles              []string                   `json:"webgl_profiles"`
	FontPacks                  []string                   `json:"font_packs"`
}

// PlatformSpec 返回传给 --moltskin-platform 的三元组 os:version:arch（docs/50 §9.3 #20）。
func (t FingerprintTemplate) PlatformSpec() string {
	return t.OSFamily + ":" + t.OSVersion + ":" + t.Arch
}

// FingerprintTemplateForOS 返回指定 OS 家族的全新模板副本（调用方可自由修改，不影响全局表）。
func FingerprintTemplateForOS(osFamily string) (FingerprintTemplate, error) {
	tpl, ok := fingerprintTemplates()[strings.ToLower(strings.TrimSpace(osFamily))]
	if !ok {
		return FingerprintTemplate{}, fmt.Errorf("%w: %q", ErrFingerprintUnknownOS, osFamily)
	}
	return tpl, nil
}

// FingerprintTemplates 返回三平台模板表的深拷贝（Win/Mac/Linux）。
func FingerprintTemplates() map[string]FingerprintTemplate {
	return fingerprintTemplates()
}

func fingerprintTemplates() map[string]FingerprintTemplate {
	windowsUA := "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" +
		FingerprintKernelMajorVersion + ".0.0.0 Safari/537.36"
	macosUA := "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" +
		FingerprintKernelMajorVersion + ".0.0.0 Safari/537.36"
	linuxUA := "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" +
		FingerprintKernelMajorVersion + ".0.0.0 Safari/537.36"

	windows := FingerprintTemplate{
		OSFamily: "windows", OSVersion: "10.0.0", Arch: "x86_64",
		UAPlatform: "Win32", UA: windowsUA,
		Locale: "en-US", AcceptLang: "en-US,en", Timezone: "UTC",
		Screen:      FingerprintScreenVariant{Width: 1920, Height: 1080, DPR: 1, AvailableWidth: 1920, AvailableHeight: 1040},
		WindowWidth: 1280, WindowHeight: 800,
		HardwareConcurrency: 8, DeviceMemory: 8,
		WebGLProfile: "windows-intel", WebGLVendor: "", WebGLRenderer: "",
		FontFilter: "target_family", FontPack: "windows10", SpeechVoices: "en-US",
		FontWhitelist: []string{
			"Segoe UI", "Segoe UI Emoji", "Arial", "Calibri", "Cambria", "Candara",
			"Consolas", "Constantia", "Courier New", "Georgia", "Microsoft YaHei",
			"Microsoft JhengHei", "SimSun", "Times New Roman", "Verdana",
		},
		ScreenVariants: []FingerprintScreenVariant{
			{Width: 1920, Height: 1080, DPR: 1, AvailableWidth: 1920, AvailableHeight: 1040},
			{Width: 1536, Height: 864, DPR: 1.25, AvailableWidth: 1536, AvailableHeight: 824},
			{Width: 2560, Height: 1440, DPR: 1, AvailableWidth: 2560, AvailableHeight: 1400},
			{Width: 1366, Height: 768, DPR: 1, AvailableWidth: 1366, AvailableHeight: 728},
			{Width: 3840, Height: 2160, DPR: 1.5, AvailableWidth: 3840, AvailableHeight: 2088},
		},
		HardwareConcurrencyOptions: []int{4, 8, 12, 16},
		DeviceMemoryOptions:        []int{8, 16},
		WebGLProfiles:              []string{"windows-intel", "windows-nvidia", "windows-amd"},
		FontPacks:                  []string{"windows10", "windows11"},
	}

	macos := FingerprintTemplate{
		OSFamily: "macos", OSVersion: "14.5", Arch: "arm64",
		UAPlatform: "MacIntel", UA: macosUA,
		Locale: "en-US", AcceptLang: "en-US,en", Timezone: "UTC",
		Screen:      FingerprintScreenVariant{Width: 2560, Height: 1600, DPR: 2, AvailableWidth: 2560, AvailableHeight: 1518},
		WindowWidth: 1440, WindowHeight: 900,
		HardwareConcurrency: 8, DeviceMemory: 8,
		WebGLProfile: "macos-apple", WebGLVendor: "", WebGLRenderer: "",
		FontFilter: "target_family", FontPack: "macos", SpeechVoices: "en-US",
		FontWhitelist: []string{
			"-apple-system", "BlinkMacSystemFont", "SF Pro Text", "SF Pro Display",
			"Helvetica Neue", "Helvetica", "Arial", "PingFang SC", "Hiragino Sans GB",
			"Songti SC", "Times New Roman", "Menlo", "Courier New",
		},
		ScreenVariants: []FingerprintScreenVariant{
			{Width: 2560, Height: 1600, DPR: 2, AvailableWidth: 2560, AvailableHeight: 1518},
			{Width: 1728, Height: 1117, DPR: 2, AvailableWidth: 1728, AvailableHeight: 1037},
			{Width: 3024, Height: 1964, DPR: 2, AvailableWidth: 3024, AvailableHeight: 1884},
		},
		HardwareConcurrencyOptions: []int{8, 10, 12},
		DeviceMemoryOptions:        []int{8, 16},
		WebGLProfiles:              []string{"macos-apple"},
		FontPacks:                  []string{"macos"},
	}

	linux := FingerprintTemplate{
		OSFamily: "linux", OSVersion: "6.8.0", Arch: "x86_64",
		UAPlatform: "Linux x86_64", UA: linuxUA,
		Locale: "en-US", AcceptLang: "en-US,en", Timezone: "UTC",
		Screen:      FingerprintScreenVariant{Width: 1920, Height: 1080, DPR: 1, AvailableWidth: 1920, AvailableHeight: 1040},
		WindowWidth: 1440, WindowHeight: 900,
		HardwareConcurrency: 8, DeviceMemory: 8,
		WebGLProfile: "linux-mesa", WebGLVendor: "", WebGLRenderer: "",
		FontFilter: "target_family", FontPack: "linux", SpeechVoices: "en-US",
		FontWhitelist: []string{
			"DejaVu Sans", "DejaVu Serif", "Liberation Sans", "Liberation Serif",
			"Noto Sans", "Noto Sans CJK SC", "Noto Serif CJK SC", "Ubuntu",
			"Cantarell", "Liberation Mono",
		},
		ScreenVariants: []FingerprintScreenVariant{
			{Width: 1920, Height: 1080, DPR: 1, AvailableWidth: 1920, AvailableHeight: 1040},
			{Width: 2560, Height: 1440, DPR: 1, AvailableWidth: 2560, AvailableHeight: 1400},
		},
		HardwareConcurrencyOptions: []int{4, 8, 12, 16},
		DeviceMemoryOptions:        []int{8, 16},
		WebGLProfiles:              []string{"linux-mesa"},
		FontPacks:                  []string{"linux"},
	}

	// 返回深拷贝，避免调用方修改污染全局模板表。
	return map[string]FingerprintTemplate{
		"windows": cloneFingerprintTemplate(windows),
		"macos":   cloneFingerprintTemplate(macos),
		"linux":   cloneFingerprintTemplate(linux),
	}
}

func cloneFingerprintTemplate(t FingerprintTemplate) FingerprintTemplate {
	t.FontWhitelist = append([]string(nil), t.FontWhitelist...)
	t.ScreenVariants = append([]FingerprintScreenVariant(nil), t.ScreenVariants...)
	t.HardwareConcurrencyOptions = append([]int(nil), t.HardwareConcurrencyOptions...)
	t.DeviceMemoryOptions = append([]int(nil), t.DeviceMemoryOptions...)
	t.WebGLProfiles = append([]string(nil), t.WebGLProfiles...)
	t.FontPacks = append([]string(nil), t.FontPacks...)
	return t
}

// DeriveFingerprintSeeds 按 docs/50 §9.4 派生四组 seed：
//
//	seed(domain) = hex(HMAC-SHA256(key=workspaceSalt, msg=domain + "\x00" + windowID))
//
// 同窗同盐稳定、跨窗独立、换盐全部变化；不使用随机数或时间输入。
func DeriveFingerprintSeeds(workspaceSalt []byte, windowID string) (FingerprintSeeds, error) {
	if len(workspaceSalt) < 16 {
		return FingerprintSeeds{}, ErrFingerprintSaltTooShort
	}
	windowID = strings.TrimSpace(windowID)
	if windowID == "" {
		return FingerprintSeeds{}, ErrFingerprintWindowIDEmpty
	}
	derive := func(domain string) string {
		mac := hmac.New(sha256.New, workspaceSalt)
		mac.Write([]byte(domain))
		mac.Write([]byte{0})
		mac.Write([]byte(windowID))
		return hex.EncodeToString(mac.Sum(nil))
	}
	return FingerprintSeeds{
		CanvasSeed:      derive(FingerprintSeedDomainCanvas),
		ClientRectsSeed: derive(FingerprintSeedDomainClientRects),
		AudioSeed:       derive(FingerprintSeedDomainAudio),
		HardwareSeed:    derive(FingerprintSeedDomainHardware),
	}, nil
}

// FingerprintArchive 是服务端生成、桌面消费的指纹档案（序列化不含密钥/凭据）。
// 字段与 00164 agent_window_fingerprint 列对应，另含派生 seed 与覆盖项。
type FingerprintArchive struct {
	SchemaVersion int    `json:"schema_version"`
	WindowID      string `json:"window_id"`
	WorkspaceID   string `json:"workspace_id,omitempty"`

	OSFamily     string `json:"os_family"`
	OSVersion    string `json:"os_version"`
	Arch         string `json:"arch"`
	Platform     string `json:"platform"` // os_family:os_version:arch
	UA           string `json:"ua"`
	Brand        string `json:"brand"`
	BrandVersion string `json:"brand_version"`
	Locale       string `json:"locale"`
	AcceptLang   string `json:"accept_lang"`
	Timezone     string `json:"timezone"`

	ScreenW             int     `json:"screen_w"`
	ScreenH             int     `json:"screen_h"`
	ScreenAvailW        int     `json:"screen_avail_w"`
	ScreenAvailH        int     `json:"screen_avail_h"`
	DPR                 float64 `json:"dpr"`
	WindowW             int     `json:"window_w"`
	WindowH             int     `json:"window_h"`
	HardwareConcurrency int     `json:"hardware_concurrency"`
	DeviceMemory        int     `json:"device_memory"`

	WebGLProfile  string   `json:"webgl_profile"`
	WebGLVendor   string   `json:"webgl_vendor"`
	WebGLRenderer string   `json:"webgl_renderer"`
	FontFilter    string   `json:"font_filter"`
	FontPack      string   `json:"font_pack"`
	SpeechVoices  string   `json:"speech_voices"`
	FontWhitelist []string `json:"font_whitelist,omitempty"`

	Seeds FingerprintSeeds `json:"seeds"`

	WebRTCPolicy      string   `json:"webrtc_policy"`
	CanvasReadback    bool     `json:"canvas_readback"`
	WebGLDebugInfo    bool     `json:"webgl_debug_info"`
	GeolocationPolicy string   `json:"geolocation_policy"`
	GeolocationLat    *float64 `json:"geolocation_lat,omitempty"`
	GeolocationLon    *float64 `json:"geolocation_lon,omitempty"`
	GeolocationAccM   *int     `json:"geolocation_acc_m,omitempty"`
	MediaCapture      string   `json:"media_capture"`
	HardwareReporting string   `json:"hardware_reporting"`

	Overrides map[string]any `json:"overrides"`
}

// BuildFingerprintArchive 以 OS 模板为基线生成档案：派生 seed、校验并应用白名单覆盖项。
// 纯函数：相同入参（含相同盐字节）输出完全一致。
func BuildFingerprintArchive(windowID, workspaceID string, workspaceSalt []byte,
	tpl FingerprintTemplate, overrides map[string]any) (*FingerprintArchive, error) {
	windowID = strings.TrimSpace(windowID)
	if windowID == "" {
		return nil, ErrFingerprintWindowIDEmpty
	}
	if _, err := FingerprintTemplateForOS(tpl.OSFamily); err != nil {
		return nil, err
	}
	if err := ValidateFingerprintOverrides(tpl.OSFamily, overrides); err != nil {
		return nil, err
	}
	seeds, err := DeriveFingerprintSeeds(workspaceSalt, windowID)
	if err != nil {
		return nil, err
	}

	a := &FingerprintArchive{
		SchemaVersion:       AgentWindowFingerprintSchemaVersion,
		WindowID:            windowID,
		WorkspaceID:         strings.TrimSpace(workspaceID),
		OSFamily:            tpl.OSFamily,
		OSVersion:           tpl.OSVersion,
		Arch:                tpl.Arch,
		UA:                  tpl.UA,
		Brand:               "chromium",
		BrandVersion:        FingerprintKernelMajorVersion,
		Locale:              tpl.Locale,
		AcceptLang:          tpl.AcceptLang,
		Timezone:            tpl.Timezone,
		ScreenW:             tpl.Screen.Width,
		ScreenH:             tpl.Screen.Height,
		ScreenAvailW:        tpl.Screen.AvailableWidth,
		ScreenAvailH:        tpl.Screen.AvailableHeight,
		DPR:                 tpl.Screen.DPR,
		WindowW:             tpl.WindowWidth,
		WindowH:             tpl.WindowHeight,
		HardwareConcurrency: tpl.HardwareConcurrency,
		DeviceMemory:        tpl.DeviceMemory,
		WebGLProfile:        tpl.WebGLProfile,
		WebGLVendor:         tpl.WebGLVendor,
		WebGLRenderer:       tpl.WebGLRenderer,
		FontFilter:          tpl.FontFilter,
		FontPack:            tpl.FontPack,
		SpeechVoices:        tpl.SpeechVoices,
		FontWhitelist:       append([]string(nil), tpl.FontWhitelist...),
		Seeds:               seeds,
		WebRTCPolicy:        "proxy",
		CanvasReadback:      false,
		WebGLDebugInfo:      false,
		GeolocationPolicy:   "auto",
		MediaCapture:        "blocked",
		HardwareReporting:   "limited",
		Overrides:           map[string]any{},
	}
	if overrides != nil {
		for k, v := range overrides {
			a.Overrides[k] = v
		}
	}
	if err := applyFingerprintOverrides(a, overrides); err != nil {
		return nil, err
	}
	a.Platform = a.OSFamily + ":" + a.OSVersion + ":" + a.Arch
	return a, nil
}

// FingerprintOverrideError 表示覆盖项键未知或取值非法。
type FingerprintOverrideError struct {
	Key    string
	Reason string
}

func (e *FingerprintOverrideError) Error() string {
	if e.Key == "" {
		return "fingerprint override invalid: " + e.Reason
	}
	return fmt.Sprintf("fingerprint override %q invalid: %s", e.Key, e.Reason)
}

// fingerprintOverrideStringKeys 允许字符串覆盖的键与长度上限（与 00164 CHECK 对齐）。
var fingerprintOverrideStringKeys = map[string]int{
	"os_version":         24,
	"arch":               16,
	"ua":                 512,
	"brand_version":      32,
	"locale":             16,
	"accept_lang":        64,
	"timezone":           48,
	"webgl_profile":      32,
	"webgl_vendor":       128,
	"webgl_renderer":     256,
	"font_filter":        16,
	"font_pack":          16,
	"speech_voices":      64,
	"webrtc_policy":      16,
	"geolocation_policy": 16,
	"media_capture":      16,
	"hardware_reporting": 16,
}

// fingerprintOverrideEnumKeys 允许枚举覆盖的键与取值（与 00164 CHECK 对齐）。
var fingerprintOverrideEnumKeys = map[string][]string{
	"arch":               {"x86_64", "arm64"},
	"webgl_profile":      {"windows-intel", "windows-nvidia", "windows-amd", "macos-apple", "linux-mesa"},
	"font_filter":        {"native", "target_family"},
	"font_pack":          {"windows10", "windows11", "macos", "linux"},
	"webrtc_policy":      {"proxy", "block"},
	"geolocation_policy": {"blocked", "auto", "custom"},
	"media_capture":      {"blocked", "default"},
	"hardware_reporting": {"limited", "default"},
}

// fingerprintOverrideIntKeys 允许整数覆盖的键与范围（nil 表示仅要求正整数）。
var fingerprintOverrideIntKeys = map[string][2]int{
	"screen_w":             {800, 7680},
	"screen_h":             {600, 4320},
	"screen_avail_w":       {480, 7680},
	"screen_avail_h":       {360, 4320},
	"window_w":             {320, 7680},
	"window_h":             {240, 4320},
	"hardware_concurrency": {1, 64},
	"device_memory":        {1, 32},
	"geolocation_acc_m":    {0, 100000},
}

// fingerprintOverrideBoolKeys 允许布尔覆盖的键。
var fingerprintOverrideBoolKeys = map[string]bool{
	"canvas_readback":  true,
	"webgl_debug_info": true,
}

// fingerprintOverrideFloatKeys 允许浮点覆盖的键与范围。
var fingerprintOverrideFloatKeys = map[string][2]float64{
	"dpr":             {0.5, 4.0},
	"geolocation_lat": {-90, 90},
	"geolocation_lon": {-180, 180},
}

// AllowedFingerprintOverrideKeys 返回允许的覆盖键白名单（排序副本，供 BW-08/UI 展示）。
func AllowedFingerprintOverrideKeys() []string {
	seen := map[string]struct{}{}
	for k := range fingerprintOverrideStringKeys {
		seen[k] = struct{}{}
	}
	for k := range fingerprintOverrideIntKeys {
		seen[k] = struct{}{}
	}
	for k := range fingerprintOverrideBoolKeys {
		seen[k] = struct{}{}
	}
	for k := range fingerprintOverrideFloatKeys {
		seen[k] = struct{}{}
	}
	keys := make([]string, 0, len(seen))
	for k := range seen {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// ValidateFingerprintOverrides 校验覆盖项：未知键拒绝，已知键校验类型/枚举/范围。
// osFamily 预留给家族相关的跨字段规则（当前枚举/范围与 00164 对齐）。
func ValidateFingerprintOverrides(osFamily string, overrides map[string]any) error {
	if len(overrides) == 0 {
		return nil
	}
	if _, err := FingerprintTemplateForOS(osFamily); err != nil {
		return err
	}
	for key, value := range overrides {
		if maxLen, ok := fingerprintOverrideStringKeys[key]; ok {
			s, ok := value.(string)
			if !ok {
				return &FingerprintOverrideError{Key: key, Reason: "必须是字符串"}
			}
			if len(s) > maxLen {
				return &FingerprintOverrideError{Key: key, Reason: fmt.Sprintf("长度超过 %d", maxLen)}
			}
			if allowed, enumOK := fingerprintOverrideEnumKeys[key]; enumOK {
				if !fingerprintContainsString(allowed, s) {
					return &FingerprintOverrideError{Key: key, Reason: "取值不在允许枚举内: " + strings.Join(allowed, "/")}
				}
			}
			continue
		}
		if bounds, ok := fingerprintOverrideIntKeys[key]; ok {
			n, err := overrideAsInt(value)
			if err != nil {
				return &FingerprintOverrideError{Key: key, Reason: "必须是整数"}
			}
			if n < bounds[0] || n > bounds[1] {
				return &FingerprintOverrideError{Key: key, Reason: fmt.Sprintf("范围必须在 %d..%d", bounds[0], bounds[1])}
			}
			if key == "device_memory" && !fingerprintContainsInt([]int{1, 2, 4, 8, 16, 32}, n) {
				return &FingerprintOverrideError{Key: key, Reason: "仅允许 1/2/4/8/16/32"}
			}
			continue
		}
		if _, ok := fingerprintOverrideBoolKeys[key]; ok {
			if _, ok := value.(bool); !ok {
				return &FingerprintOverrideError{Key: key, Reason: "必须是布尔值"}
			}
			continue
		}
		if bounds, ok := fingerprintOverrideFloatKeys[key]; ok {
			f, err := overrideAsFloat(value)
			if err != nil {
				return &FingerprintOverrideError{Key: key, Reason: "必须是数字"}
			}
			if math.IsNaN(f) || f < bounds[0] || f > bounds[1] {
				return &FingerprintOverrideError{Key: key, Reason: fmt.Sprintf("范围必须在 %v..%v", bounds[0], bounds[1])}
			}
			continue
		}
		return &FingerprintOverrideError{
			Key:    key,
			Reason: "未知覆盖键；允许键: " + strings.Join(AllowedFingerprintOverrideKeys(), ", "),
		}
	}
	return nil
}

func applyFingerprintOverrides(a *FingerprintArchive, overrides map[string]any) error {
	if len(overrides) == 0 {
		return nil
	}
	for key, value := range overrides {
		switch key {
		case "os_version":
			a.OSVersion = value.(string)
		case "arch":
			a.Arch = value.(string)
		case "ua":
			a.UA = value.(string)
		case "brand_version":
			a.BrandVersion = value.(string)
		case "locale":
			a.Locale = value.(string)
		case "accept_lang":
			a.AcceptLang = value.(string)
		case "timezone":
			a.Timezone = value.(string)
		case "webgl_profile":
			a.WebGLProfile = value.(string)
		case "webgl_vendor":
			a.WebGLVendor = value.(string)
		case "webgl_renderer":
			a.WebGLRenderer = value.(string)
		case "font_filter":
			a.FontFilter = value.(string)
		case "font_pack":
			a.FontPack = value.(string)
		case "speech_voices":
			a.SpeechVoices = value.(string)
		case "webrtc_policy":
			a.WebRTCPolicy = value.(string)
		case "geolocation_policy":
			a.GeolocationPolicy = value.(string)
		case "media_capture":
			a.MediaCapture = value.(string)
		case "hardware_reporting":
			a.HardwareReporting = value.(string)
		case "screen_w":
			a.ScreenW, _ = overrideAsInt(value)
		case "screen_h":
			a.ScreenH, _ = overrideAsInt(value)
		case "screen_avail_w":
			a.ScreenAvailW, _ = overrideAsInt(value)
		case "screen_avail_h":
			a.ScreenAvailH, _ = overrideAsInt(value)
		case "window_w":
			a.WindowW, _ = overrideAsInt(value)
		case "window_h":
			a.WindowH, _ = overrideAsInt(value)
		case "hardware_concurrency":
			a.HardwareConcurrency, _ = overrideAsInt(value)
		case "device_memory":
			a.DeviceMemory, _ = overrideAsInt(value)
		case "canvas_readback":
			a.CanvasReadback = value.(bool)
		case "webgl_debug_info":
			a.WebGLDebugInfo = value.(bool)
		case "dpr":
			f, _ := overrideAsFloat(value)
			a.DPR = f
		case "geolocation_lat":
			f, _ := overrideAsFloat(value)
			a.GeolocationLat = &f
		case "geolocation_lon":
			f, _ := overrideAsFloat(value)
			a.GeolocationLon = &f
		case "geolocation_acc_m":
			n, _ := overrideAsInt(value)
			a.GeolocationAccM = &n
		}
	}
	return nil
}

func overrideAsInt(v any) (int, error) {
	switch n := v.(type) {
	case int:
		return n, nil
	case int64:
		return int(n), nil
	case float64:
		if math.Trunc(n) != n {
			return 0, errors.New("not an integer")
		}
		return int(n), nil
	case json.Number:
		i, err := n.Int64()
		return int(i), err
	default:
		return 0, errors.New("unsupported number type")
	}
}

func overrideAsFloat(v any) (float64, error) {
	switch n := v.(type) {
	case float64:
		return n, nil
	case float32:
		return float64(n), nil
	case int:
		return float64(n), nil
	case int64:
		return float64(n), nil
	case json.Number:
		return n.Float64()
	default:
		return 0, errors.New("unsupported number type")
	}
}

func fingerprintContainsString(list []string, want string) bool {
	for _, s := range list {
		if s == want {
			return true
		}
	}
	return false
}

func fingerprintContainsInt(list []int, want int) bool {
	for _, n := range list {
		if n == want {
			return true
		}
	}
	return false
}

// FingerprintFieldConflict 记录一个在 .moltskin-fingerprint.json 中缺失或不一致的字段。
type FingerprintFieldConflict struct {
	Field    string `json:"field"`
	Expected string `json:"expected"`
	Actual   string `json:"actual"`
}

// FingerprintCompareReport 是一致性比较结果；Matched 仅在无缺失、无冲突时为 true。
type FingerprintCompareReport struct {
	Matched   bool                       `json:"matched"`
	Missing   []string                   `json:"missing"`
	Conflicts []FingerprintFieldConflict `json:"conflicts"`
	Skipped   []string                   `json:"skipped,omitempty"`
}

// FingerprintFileProjection 把 OPS 档案投影成上游 .moltskin-fingerprint.json 的字段形状
// （字段名对齐 Reference_Projects/.../presets.mjs），供桌面写文件与 Compare 自测使用。
func FingerprintFileProjection(a *FingerprintArchive) map[string]any {
	if a == nil {
		return nil
	}
	projection := map[string]any{
		"os_family":                     a.OSFamily,
		"chromium_platform":             a.Platform,
		"chromium_user_agent":           a.UA,
		"chromium_screen":               formatFingerprintScreenToken(a),
		"browser_window_size":           strconv.Itoa(a.WindowW) + "x" + strconv.Itoa(a.WindowH),
		"chromium_hardware_concurrency": a.HardwareConcurrency,
		"chromium_device_memory":        a.DeviceMemory,
		"browser_language":              a.Locale,
		"browser_timezone":              a.Timezone,
		"canvas_noise_seed":             a.Seeds.CanvasSeed,
		"client_rects_noise_seed":       a.Seeds.ClientRectsSeed,
		"audio_noise_seed":              a.Seeds.AudioSeed,
		"hardware_seed":                 a.Seeds.HardwareSeed,
	}
	if webgl := a.webglFileValue(); webgl != "" {
		projection["chromium_webgl"] = webgl
	}
	return projection
}

func (a *FingerprintArchive) webglFileValue() string {
	parts := make([]string, 0, 2)
	if a.WebGLRenderer != "" {
		parts = append(parts, a.WebGLRenderer)
	}
	if a.WebGLVendor != "" {
		parts = append(parts, a.WebGLVendor)
	}
	return strings.Join(parts, "|")
}

func formatFingerprintScreenToken(a *FingerprintArchive) string {
	dpr := strconv.FormatFloat(a.DPR, 'f', -1, 64)
	return fmt.Sprintf("%dx%dx24@%s|%dx%d", a.ScreenW, a.ScreenH, dpr, a.ScreenAvailW, a.ScreenAvailH)
}

var fingerprintScreenTokenRe = regexp.MustCompile(`^(\d+)x(\d+)(?:x\d+)?@([0-9]+(?:\.[0-9]+)?)$`)

// parseFingerprintScreenToken 解析上游屏幕 token，兼容 "1920x1080x24@1|1920x1040"
// 与 OPS 简化形状 "1920x1080@1"；返回宽/高/DPR（| 后可用区不参与一致性判定）。
func parseFingerprintScreenToken(raw string) (int, int, float64, bool) {
	head := raw
	if idx := strings.IndexByte(head, '|'); idx >= 0 {
		head = head[:idx]
	}
	m := fingerprintScreenTokenRe.FindStringSubmatch(strings.TrimSpace(head))
	if m == nil {
		return 0, 0, 0, false
	}
	w, err1 := strconv.Atoi(m[1])
	h, err2 := strconv.Atoi(m[2])
	dpr, err3 := strconv.ParseFloat(m[3], 64)
	if err1 != nil || err2 != nil || err3 != nil {
		return 0, 0, 0, false
	}
	return w, h, dpr, true
}

// CompareFingerprintFile 将期望档案与桌面 .moltskin-fingerprint.json 原始内容比较，
// 报告缺失字段（Missing）与值冲突字段（Conflicts，含字段名/期望值/实际值）。
// 上游 u32 数字 seed 与 OPS HMAC 64-hex 派生格式不同，记为 Skipped 而不是冲突。
func CompareFingerprintFile(expected *FingerprintArchive, fileJSON []byte) (*FingerprintCompareReport, error) {
	if expected == nil {
		return nil, ErrFingerprintArchiveNil
	}
	var file map[string]json.RawMessage
	if err := json.Unmarshal(fileJSON, &file); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrFingerprintFileInvalidJSON, err)
	}
	if file == nil {
		return nil, fmt.Errorf("%w: top-level must be object", ErrFingerprintFileInvalidJSON)
	}

	report := &FingerprintCompareReport{
		Missing:   []string{},
		Conflicts: []FingerprintFieldConflict{},
		Skipped:   []string{},
	}

	compareString := func(fileKey, want string) {
		if want == "" {
			return
		}
		raw, ok := file[fileKey]
		if !ok || string(raw) == "null" {
			report.Missing = append(report.Missing, fileKey)
			return
		}
		var got string
		if err := json.Unmarshal(raw, &got); err != nil {
			report.Conflicts = append(report.Conflicts, FingerprintFieldConflict{
				Field: fileKey, Expected: want, Actual: strings.Trim(string(raw), `"`),
			})
			return
		}
		if got != want {
			report.Conflicts = append(report.Conflicts, FingerprintFieldConflict{
				Field: fileKey, Expected: want, Actual: got,
			})
		}
	}

	compareInt := func(fileKey string, want int) {
		raw, ok := file[fileKey]
		if !ok || string(raw) == "null" {
			report.Missing = append(report.Missing, fileKey)
			return
		}
		var got float64
		if err := json.Unmarshal(raw, &got); err != nil {
			report.Conflicts = append(report.Conflicts, FingerprintFieldConflict{
				Field: fileKey, Expected: strconv.Itoa(want), Actual: string(raw),
			})
			return
		}
		if int(got) != want {
			report.Conflicts = append(report.Conflicts, FingerprintFieldConflict{
				Field: fileKey, Expected: strconv.Itoa(want), Actual: strconv.FormatFloat(got, 'f', -1, 64),
			})
		}
	}

	compareString("os_family", expected.OSFamily)
	compareString("chromium_platform", expected.Platform)
	compareString("chromium_user_agent", expected.UA)
	compareString("browser_language", expected.Locale)
	compareString("browser_timezone", expected.Timezone)
	compareString("browser_window_size", strconv.Itoa(expected.WindowW)+"x"+strconv.Itoa(expected.WindowH))
	compareInt("chromium_hardware_concurrency", expected.HardwareConcurrency)
	compareInt("chromium_device_memory", expected.DeviceMemory)

	// 屏幕 token：解析后按宽/高/DPR 数值比较，兼容 x24 色深与 |avail 后缀。
	if raw, ok := file["chromium_screen"]; !ok || string(raw) == "null" {
		report.Missing = append(report.Missing, "chromium_screen")
	} else {
		var screenStr string
		if err := json.Unmarshal(raw, &screenStr); err != nil {
			report.Conflicts = append(report.Conflicts, FingerprintFieldConflict{
				Field: "chromium_screen", Expected: formatFingerprintScreenToken(expected), Actual: string(raw),
			})
		} else {
			w, h, dpr, parsed := parseFingerprintScreenToken(screenStr)
			if !parsed {
				report.Conflicts = append(report.Conflicts, FingerprintFieldConflict{
					Field: "chromium_screen", Expected: formatFingerprintScreenToken(expected), Actual: screenStr,
				})
			} else if w != expected.ScreenW || h != expected.ScreenH || math.Abs(dpr-expected.DPR) > 0.001 {
				report.Conflicts = append(report.Conflicts, FingerprintFieldConflict{
					Field:    "chromium_screen",
					Expected: fmt.Sprintf("%dx%d@%s", expected.ScreenW, expected.ScreenH, strconv.FormatFloat(expected.DPR, 'f', -1, 64)),
					Actual:   screenStr,
				})
			}
		}
	}

	// WebGL 仅在档案显式给出 vendor/renderer 时比较（空值表示由内核按 profile 推导）。
	if wantWebGL := expected.webglFileValue(); wantWebGL != "" {
		compareString("chromium_webgl", wantWebGL)
	}

	// seed：OPS 为 64-hex 字符串；上游 u32 数字属另一派生格式，跳过并记录。
	compareSeed := func(fileKey, want string) {
		raw, ok := file[fileKey]
		if !ok || string(raw) == "null" {
			report.Missing = append(report.Missing, fileKey)
			return
		}
		var s string
		if err := json.Unmarshal(raw, &s); err == nil {
			if s != want {
				report.Conflicts = append(report.Conflicts, FingerprintFieldConflict{
					Field: fileKey, Expected: want, Actual: s,
				})
			}
			return
		}
		report.Skipped = append(report.Skipped, fileKey)
	}
	compareSeed("canvas_noise_seed", expected.Seeds.CanvasSeed)
	compareSeed("client_rects_noise_seed", expected.Seeds.ClientRectsSeed)
	compareSeed("audio_noise_seed", expected.Seeds.AudioSeed)
	compareSeed("hardware_seed", expected.Seeds.HardwareSeed)

	report.Matched = len(report.Missing) == 0 && len(report.Conflicts) == 0
	return report, nil
}
