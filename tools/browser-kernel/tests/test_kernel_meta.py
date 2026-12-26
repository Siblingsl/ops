# -*- coding: utf-8 -*-
"""BW-17 离线静态元数据校验（纯 Python unittest，无需构建机/网络/参考仓）。

覆盖 docs/51 §4.17 与 docs/50 §9.6.1–§9.6.3、§9.6.5、§16.2 BUILD-01/10/13/14
的离线部分：

* upstream-catalog.json / upstream.json 冻结值、官方域名与哈希格式；
* 许可三件套（LICENSE / NOTICE / THIRD_PARTY_NOTICES.md）关键字；
* fixtures/expected-capabilities.json 恰 29 项且去重；
* tools/browser-kernel/ 静态扫描：无自建构建逻辑/参考仓运行期引用/
  冒充 Chrome 品牌参数，无禁止的自建脚本与官方图标文件。

注意：本文件位于 tests/ 目录，静态内容扫描会整体跳过 tests/，因此下列
禁串样本不会造成自测误报；运行期脚本与入库文档仍受扫描约束（BUILD-14）。
"""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path
from urllib.parse import urlparse

KERNEL_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = Path(__file__).resolve().parents[3]

CATALOG_PATH = KERNEL_DIR / "upstream-catalog.json"
UPSTREAM_PATH = KERNEL_DIR / "upstream.json"
NOTICE_PATH = KERNEL_DIR / "NOTICE"
THIRD_PARTY_PATH = KERNEL_DIR / "THIRD_PARTY_NOTICES.md"
LICENSE_PATH = KERNEL_DIR / "third_party" / "moltskin" / "LICENSE"
CAPS_PATH = KERNEL_DIR / "fixtures" / "expected-capabilities.json"

# ---- docs/51 §4.17 / docs/50 §9.6.3 冻结值（不得编造、不得改写） ----
BASELINE_VERSION = "159.0.8154.113"
BASELINE_COMMIT = "d5259508ce2741a8a95a777bc5322901f84ffbf2"
BASELINE_RELEASE_TAG = "v118"
RELEASE_TAG_NAME = "chromium-kernels"
UPSTREAM_REPO = "yushui2022/Moltskin-Browser"

WIN_X64_URL = (
    "https://github.com/yushui2022/Moltskin-Browser/releases/download/"
    "chromium-kernels/moltskin-kernel-159.0.8154.113-windows-x64-v118.zip"
)
WIN_X64_SHA256 = "9981ae0aace7f164733ae67280623c90839e2412ecb2b3ecac5a1cf2020368af"
MACOS_ARM64_URL = (
    "https://github.com/yushui2022/Moltskin-Browser/releases/download/"
    "chromium-kernels/moltskin-kernel-159.0.8154.113-macos-arm64-v118.tar.gz"
)
MACOS_ARM64_SHA256 = "8f010b9c86949ba23b6fe3b6ccd951d86e967f3bf16df360d26192e169cb2314"

ALLOWED_HOSTS = {
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "github-releases.githubusercontent.com",
}
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
CAPABILITY_RE = re.compile(r"^moltskin-[a-z0-9-]+$")

# 与 molstkin/_chromium/native.py 的 DESKTOP_CAPABILITIES 冻结一致（29 项，
# 开工时 AST 只读提取；顺序无关，集合相等即通过）。
EXPECTED_CAPABILITIES = {
    "moltskin-disable-local-font-access",
    "moltskin-block-media-capture",
    "moltskin-block-geolocation",
    "moltskin-geolocation",
    "moltskin-block-webgl-debug-info",
    "moltskin-block-canvas-readback",
    "moltskin-limit-hardware-reporting",
    "moltskin-hide-webdriver",
    "moltskin-cdp-stealth",
    "moltskin-screen-metrics",
    "moltskin-screen-avail",
    "moltskin-platform",
    "moltskin-webgl-info",
    "moltskin-webgl-params",
    "moltskin-canvas-noise",
    "moltskin-client-rects-noise",
    "moltskin-audio-noise",
    "moltskin-locale",
    "moltskin-speech-voices",
    "moltskin-font-filter",
    "moltskin-brand",
    "moltskin-webgpu",
    "moltskin-webrtc-public-ip",
    "moltskin-hardware-profile",
    "moltskin-webrtc-ipv6-relay",
    "moltskin-port-scan-protection",
    "moltskin-mobile",
    "moltskin-panel",
    "moltskin-toolbar",
}

# BUILD-01/10/13/14 离线静态禁串（小写匹配；tests/ 目录整体跳过）。
# 刻意用字符串拼接构造，使本测试文件自身也不出现连续禁串字面量，避免外部
# 全目录 grep 把扫描器样本误判为违规（正/反斜杠两种参考仓路径写法均覆盖）。
_REF_DIR = "reference" + "_projects"
FORBIDDEN_TEXT_PATTERNS = [
    "g" + "client",
    "gn" + " gen",
    "auto" + "ninja",
    "build" + "-windows",
    "patches" + "/",
    _REF_DIR + "/",
    _REF_DIR + chr(92),
    "--moltskin-brand" + "=chrome",
]
BINARY_SUFFIXES = {
    ".zip", ".tar", ".gz", ".7z", ".ico", ".png", ".jpg", ".jpeg", ".gif",
    ".dll", ".exe", ".pdb", ".lib", ".obj", ".exp", ".ilk", ".pak", ".dat",
    ".bin", ".so", ".dylib",
}


def _load_json(path: Path):
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _is_official_https_url(url: str) -> bool:
    if not url or not url.startswith("https://"):
        return False
    parsed = urlparse(url)
    if parsed.username or parsed.password:
        return False
    host = (parsed.hostname or "").lower()
    if not host:
        return False
    if host in ALLOWED_HOSTS:
        return True
    return host.endswith(".githubusercontent.com")


class UpstreamCatalogTests(unittest.TestCase):
    """upstream-catalog.json 冻结快照（BUILD-01 离线部分）。"""

    @classmethod
    def setUpClass(cls):
        cls.catalog = _load_json(CATALOG_PATH)
        cls.kernels = cls.catalog["kernels"]
        cls.baseline = next(
            k for k in cls.kernels if k.get("version") == BASELINE_VERSION
        )

    def test_catalog_file_exists_and_four_versions(self):
        self.assertTrue(CATALOG_PATH.is_file(), "缺少 upstream-catalog.json")
        self.assertEqual(self.catalog.get("schema_version"), 1)
        self.assertEqual(len(self.kernels), 4, "冻结快照应保持上游 4 个版本")
        versions = [k["version"] for k in self.kernels]
        self.assertIn(BASELINE_VERSION, versions)
        self.assertIn("159.0.8154.59", versions)

    def test_baseline_commit_matches_freeze(self):
        self.assertEqual(self.baseline["commit"], BASELINE_COMMIT)

    def test_baseline_windows_asset_frozen(self):
        win = self.baseline["downloads"]["windows_x64"]
        self.assertEqual(win["url"], WIN_X64_URL)
        self.assertEqual(win["sha256"], WIN_X64_SHA256)
        self.assertRegex(win["sha256"], SHA256_RE)
        self.assertEqual(win.get("size_mb"), 202)
        self.assertTrue(_is_official_https_url(win["url"]))
        self.assertEqual(urlparse(win["url"]).hostname, "github.com")

    def test_baseline_macos_asset_frozen(self):
        mac = self.baseline["downloads"]["macos_arm64"]
        self.assertEqual(mac["url"], MACOS_ARM64_URL)
        self.assertEqual(mac["sha256"], MACOS_ARM64_SHA256)
        self.assertRegex(mac["sha256"], SHA256_RE)
        self.assertEqual(mac.get("size_mb"), 187)
        self.assertTrue(_is_official_https_url(mac["url"]))
        self.assertEqual(urlparse(mac["url"]).hostname, "github.com")

    def test_linux_assets_empty_for_all_versions(self):
        # 上游暂无 Linux 预编译资产：不得补填 URL/哈希（BW-66 保持 BLOCKED）。
        for kernel in self.kernels:
            linux = kernel["downloads"]["linux_x86_64"]
            self.assertEqual(
                linux.get("url", ""), "",
                f"{kernel['version']} linux_x86_64.url 必须为空，不得补填",
            )
            self.assertEqual(linux.get("sha256", ""), "")

    def test_all_nonempty_assets_have_valid_url_and_sha(self):
        for kernel in self.kernels:
            for platform in ("windows_x64", "macos_arm64", "linux_x86_64"):
                asset = kernel["downloads"][platform]
                url = asset.get("url", "")
                sha = asset.get("sha256", "")
                if not url:
                    self.assertEqual(sha, "", f"{kernel['version']} {platform} 空 URL 不应有哈希")
                    continue
                self.assertTrue(
                    _is_official_https_url(url),
                    f"{kernel['version']} {platform} URL 非官方 HTTPS 域名: {url}",
                )
                self.assertRegex(
                    sha, SHA256_RE,
                    f"{kernel['version']} {platform} sha256 必须为 64 位小写十六进制",
                )

    def test_windows_and_macos_nonempty_for_all_versions(self):
        for kernel in self.kernels:
            self.assertTrue(kernel["downloads"]["windows_x64"]["url"])
            self.assertTrue(kernel["downloads"]["macos_arm64"]["url"])


class UpstreamMetaTests(unittest.TestCase):
    """upstream.json 冻结元数据（docs/50 §9.6.1）。"""

    @classmethod
    def setUpClass(cls):
        cls.meta = _load_json(UPSTREAM_PATH)
        cls.catalog = _load_json(CATALOG_PATH)

    def test_required_fields_and_frozen_values(self):
        # docs/50 §9.6.1 规范键 chromiumVersion；version 为上游原生别名，同值。
        self.assertEqual(self.meta["chromiumVersion"], BASELINE_VERSION)
        self.assertEqual(self.meta["version"], BASELINE_VERSION)
        self.assertEqual(self.meta["commit"], BASELINE_COMMIT)
        self.assertEqual(self.meta["releaseTag"], BASELINE_RELEASE_TAG)
        self.assertEqual(self.meta["releaseTagName"], RELEASE_TAG_NAME)
        self.assertEqual(self.meta["upstreamRepo"], UPSTREAM_REPO)

    def test_meta_matches_catalog_baseline(self):
        baseline = next(
            k for k in self.catalog["kernels"] if k["version"] == BASELINE_VERSION
        )
        self.assertEqual(self.meta["commit"], baseline["commit"])
        win_url = baseline["downloads"]["windows_x64"]["url"]
        self.assertIn(f"-{BASELINE_RELEASE_TAG}.zip", win_url)
        self.assertIn(RELEASE_TAG_NAME, win_url)


class LicenseAndNoticeTests(unittest.TestCase):
    """许可三件套（BUILD-10 离线部分）。"""

    @classmethod
    def setUpClass(cls):
        cls.license_text = LICENSE_PATH.read_text(encoding="utf-8")
        cls.notice_text = NOTICE_PATH.read_text(encoding="utf-8")
        cls.third_party_text = THIRD_PARTY_PATH.read_text(encoding="utf-8")
        cls.all_text = "\n".join(
            [cls.license_text, cls.notice_text, cls.third_party_text]
        )

    def test_license_file_is_mit_original(self):
        self.assertTrue(LICENSE_PATH.is_file())
        self.assertIn("MIT License", self.license_text)
        self.assertIn(
            "Copyright (c) 2026 Orlando Liu and Moltskin contributors",
            self.license_text,
        )
        self.assertIn("THE SOFTWARE IS PROVIDED \"AS IS\"", self.license_text)

    def test_notice_has_mit_bsd3_independence_and_codec(self):
        notice = self.notice_text
        for keyword in ("MIT", "BSD-3", "独立第三方", "未修改", "背书", "授权",
                        "H.264", "AAC", "Widevine"):
            self.assertIn(keyword, notice, f"NOTICE 缺少关键字: {keyword}")
        self.assertIn("proprietary_codecs=true", notice)
        self.assertIn('ffmpeg_branding="Chrome"', notice)

    def test_third_party_notices_chinese_disclosure(self):
        text = self.third_party_text
        for keyword in (
            "OPS 沙盒内核",
            "moltskin-kernel-159.0.8154.113-windows-x64-v118.zip",
            WIN_X64_SHA256,
            MACOS_ARM64_SHA256,
            "独立第三方",
            "Google Chrome",
            "H.264",
            "AAC",
            "Widevine",
            "proprietary_codecs=true",
            'ffmpeg_branding="Chrome"',
        ):
            self.assertIn(keyword, text, f"THIRD_PARTY_NOTICES.md 缺少: {keyword}")
        # 明确不冒充官方/不背书。
        self.assertIn("不是 Google Chrome 官方产品", text)
        self.assertIn("背书", text)
        # 不打包 CDM 的明确承诺。
        self.assertIn("不打包任何 Widevine CDM", text)

    def test_trio_covers_required_topics_aggregate(self):
        aggregate = self.all_text
        for keyword in ("MIT", "独立第三方", "编解码", "背书", "H.264", "Widevine"):
            self.assertIn(keyword, aggregate)


class ExpectedCapabilitiesFixtureTests(unittest.TestCase):
    """29 项 DESKTOP_CAPABILITIES 冻结副本（BW-18 探针门禁前置）。"""

    @classmethod
    def setUpClass(cls):
        cls.fixture = _load_json(CAPS_PATH)
        cls.caps = cls.fixture["capabilities"]

    def test_fixture_metadata(self):
        self.assertEqual(self.fixture.get("count"), 29)
        self.assertEqual(self.fixture.get("deduped"), True)
        source = self.fixture["source"]
        self.assertTrue(source["file"].endswith("moltskin/_chromium/native.py"))
        self.assertEqual(source["symbol"], "DESKTOP_CAPABILITIES")
        self.assertRegex(self.fixture["frozenAt"], r"^\d{4}-\d{2}-\d{2}$")

    def test_exactly_29_unique_and_matches_freeze(self):
        self.assertEqual(len(self.caps), 29)
        self.assertEqual(len(set(self.caps)), 29, "capabilities 必须去重")
        self.assertEqual(set(self.caps), EXPECTED_CAPABILITIES)
        for item in self.caps:
            self.assertIsInstance(item, str)
            self.assertRegex(item, CAPABILITY_RE)

    def test_key_capabilities_present(self):
        for required in (
            "moltskin-brand",
            "moltskin-panel",
            "moltskin-toolbar",
            "moltskin-cdp-stealth",
            "moltskin-webrtc-public-ip",
        ):
            self.assertIn(required, self.caps)


class StaticGuardTests(unittest.TestCase):
    """BUILD-01/10/13/14 离线静态扫描：禁止构建逻辑/参考仓引用/品牌冒充。"""

    def _iter_scanned_files(self):
        for path in sorted(KERNEL_DIR.rglob("*")):
            if not path.is_file():
                continue
            # tests/ 存放扫描器自身与负向样本，整体跳过（见模块 docstring）。
            rel_parts = path.relative_to(KERNEL_DIR).parts
            if "tests" in rel_parts:
                continue
            if path.suffix.lower() in BINARY_SUFFIXES:
                continue
            yield path

    def test_no_forbidden_text_patterns(self):
        hits = []
        for path in self._iter_scanned_files():
            try:
                text = path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            lowered = text.lower()
            for pattern in FORBIDDEN_TEXT_PATTERNS:
                if pattern in lowered:
                    hits.append(f"{path.relative_to(KERNEL_DIR)} -> {pattern}")
        self.assertEqual(hits, [], "发现禁止的静态内容:\n" + "\n".join(hits))

    def test_no_self_build_scripts_or_official_icons(self):
        offenders = []
        for path in KERNEL_DIR.rglob("*"):
            if not path.is_file():
                continue
            rel = path.relative_to(KERNEL_DIR)
            name = path.name
            parts = rel.parts
            if name.startswith("args.") and name.endswith(".gn"):
                offenders.append(str(rel))
            if name in {"windows-support.py", "rebase-upstream.py"}:
                offenders.append(str(rel))
            if name.startswith("build-") and name.endswith(".py"):
                offenders.append(str(rel))
            if name.lower().endswith(".ico"):
                offenders.append(str(rel))
            if "patches" in parts:
                offenders.append(str(rel))
            if path.suffix == ".py" and "tests" not in parts:
                offenders.append(str(rel))
        self.assertEqual(offenders, [], "tools/browser-kernel 不得包含自建/构建脚本或官方图标: "
                         + ", ".join(offenders))

    def test_kernel_dir_does_not_read_reference_project_at_runtime(self):
        # 与内容扫描互补：确认目录内不存在指向仓库参考仓的目录名片段。
        ref_marker = "Reference" + "_Projects"
        for path in self._iter_scanned_files():
            text = path.read_text(encoding="utf-8", errors="ignore")
            self.assertNotIn(ref_marker, text)

    def test_required_files_present(self):
        for required in (
            "upstream-catalog.json",
            "upstream.json",
            "NOTICE",
            "THIRD_PARTY_NOTICES.md",
            "third_party/moltskin/LICENSE",
            "fixtures/expected-capabilities.json",
            "tests/test_kernel_meta.py",
        ):
            self.assertTrue((KERNEL_DIR / required).is_file(), f"缺少写集文件: {required}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
