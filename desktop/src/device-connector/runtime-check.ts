/**
 * 设备连接器运行时自检（docs/45 §7.2；DEV-DC01-D2）。
 *
 *  - PhoneBeam 运行时：复用 D1 `resolveRuntime(overrideExe)`（版本 / 来源分类 / 许可 / 版本支持）；
 *  - Android ADB：`where adb`（POSIX `command -v adb`）定位 + `adb version`，3s 超时；
 *  - Apple Mobile Device 服务：`sc query "Apple Mobile Device Service"`，目录兜底；仅提示，不自动安装 iTunes；
 *  - 许可：读取随包 LICENSE（开发态 node_modules / 打包态 asar.unpacked 同级推导），≤64KB；
 *  - 外部命令一律参数数组、`shell:false`（禁止拼接注入）；stderr 尾部只进自检结果，不落盘、不上报。
 *
 * 命令执行器、文件存在性、平台均支持注入，单测不依赖真机。
 */

import { dirname, join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolveRuntime } from './phonebeam-transport';
import type { RuntimeStatus } from './types';

/** 期望的 PhoneBeam 包版本（与 D1 `EXPECTED_VERSION` 对齐）。 */
export const EXPECTED_PHONEBEAM_VERSION = '0.1.17';
export const RUNTIME_LICENSE = 'GPL-3.0-only';
export const RUNTIME_SOURCE_URL = 'https://github.com/Siblingsl/phonebeam';

const COMMAND_TIMEOUT_MS = 3000;
const STDERR_MAX_LINES = 20;
const STDERR_MAX_LINE_CHARS = 200;
const LICENSE_MAX_BYTES = 64 * 1024;

/** 命令执行结果（stderr 尾部由调用侧裁剪，不落盘）。 */
export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
}

/** 可注入命令执行器；生产用 `defaultCommandRunner`（spawn + 超时）。 */
export interface CommandRunner {
  run(command: string, args: string[], options: { timeoutMs: number }): Promise<CommandResult>;
}

export const defaultCommandRunner: CommandRunner = {
  run(command, args, { timeoutMs }) {
    return new Promise((resolve) => {
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(command, args, {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        resolve({ code: -1, stdout: '', stderr: '', timedOut: false, spawnError: String(err) });
        return;
      }

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          child.kill();
        } catch {
          // 进程可能已退出；终止失败不影响超时结果。
        }
        resolve({ code: -1, stdout, stderr, timedOut: true });
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on('error', (err: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr, timedOut: false, spawnError: err.message });
      });
      child.on('close', (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr, timedOut: false });
      });
    });
  },
};

/** 裁剪 stderr 尾部：最多 20 行，每行最多 200 字符（§7.2）。 */
export function tailLines(text: string, maxLines = STDERR_MAX_LINES, maxLine = STDERR_MAX_LINE_CHARS): string[] {
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-maxLines)
    .map((line) => (line.length > maxLine ? `${line.slice(0, maxLine)}…` : line));
}

/**
 * 路径脱敏：不回传完整用户路径。保留盘符与末段目录名 + 文件名，中间段以 `…` 替代。
 * 空路径返回空串。
 */
export function maskPath(raw: string): string {
  if (!raw) return '';
  const normalized = raw.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 3) return raw;
  const drive = parts[0].endsWith(':') ? `${parts[0]}/` : '';
  const tail = parts.slice(-2).join('/');
  return `${drive}…/${tail}`;
}

/** PhoneBeam 许可信息（§7.8 `deviceGetLicense` / §7.10 展示）。 */
export interface LicenseInfo {
  name: string;
  version: string;
  license: string;
  sourceUrl: string;
  /** LICENSE 全文（≤64KB）；未找到时为空串。 */
  text: string;
  /** 本机 LICENSE 路径（脱敏前的内部路径；回传视图时只给 basename/说明）。 */
  noticesPath: string;
  /** OPS 未修改 PhoneBeam（§7.10 声明）。 */
  modified: boolean;
  found: boolean;
  message?: string;
}

/** 许可候选路径：开发态 node_modules/phonebeam/LICENSE；打包态 asar.unpacked 同级推导。 */
function licenseCandidates(): string[] {
  const list: string[] = [];
  try {
    const pkgPath = require.resolve('phonebeam/package.json');
    list.push(join(dirname(pkgPath), 'LICENSE'));
  } catch {
    // 开发态包解析失败时走打包态兜底路径。
  }
  try {
    if (process.resourcesPath) {
      list.push(
        join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'phonebeam', 'LICENSE'),
      );
    }
  } catch {
    // 无 resourcesPath（纯测试环境）时忽略。
  }
  return list;
}

export interface LicenseSourceOptions {
  fsExists?: (path: string) => boolean;
  readFile?: (path: string) => string;
  candidates?: string[];
}

/** 读取随包 LICENSE；找不到返回 `found:false` 与可用错误说明，不抛错。 */
export function getLicenseInfo(options: LicenseSourceOptions = {}): LicenseInfo {
  const fsExists = options.fsExists ?? existsSync;
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const candidates = options.candidates ?? licenseCandidates();

  for (const candidate of candidates) {
    try {
      if (!fsExists(candidate)) continue;
      const text = readFile(candidate);
      return {
        name: 'PhoneBeam',
        version: EXPECTED_PHONEBEAM_VERSION,
        license: RUNTIME_LICENSE,
        sourceUrl: RUNTIME_SOURCE_URL,
        text: text.slice(0, LICENSE_MAX_BYTES),
        noticesPath: candidate,
        modified: false,
        found: true,
      };
    } catch {
      continue;
    }
  }
  return {
    name: 'PhoneBeam',
    version: EXPECTED_PHONEBEAM_VERSION,
    license: RUNTIME_LICENSE,
    sourceUrl: RUNTIME_SOURCE_URL,
    text: '',
    noticesPath: '',
    modified: false,
    found: false,
    message: '未在随包目录找到 PhoneBeam LICENSE；源码仓库见 sourceUrl。',
  };
}

/** 便捷读取许可全文（未找到返回空串；详情用 `getLicenseInfo()`）。 */
export function getLicenseText(): string {
  return getLicenseInfo().text;
}

/** ADB 自检结果（§7.2 Android ADB 行）。 */
export interface AdbStatus {
  ok: boolean;
  state: 'ok' | 'missing';
  path: string;
  pathMasked: string;
  version: string;
  detail: string;
  stderrTail: string[];
}

/** AMDS 自检状态：`ok` 运行中；`missing` 已装但未运行/目录存在；`not_installed` 未安装；`not_applicable` 非 Windows。 */
export type AmdsState = 'ok' | 'missing' | 'not_installed' | 'not_applicable';

export interface AmdsStatus {
  state: AmdsState;
  ok: boolean;
  detail: string;
}

/** 自检汇总（§7.8 `deviceRuntimeStatus` 的主进程投影）。 */
export interface RuntimeCheckRuntime extends RuntimeStatus {
  pathMasked: string;
  /** 是否来自高级覆盖（exePath）。 */
  override: boolean;
  /** 是否已确认许可（由调用侧传入，本机不落盘外部声明）。 */
  licenseAcknowledged: boolean;
}

export interface RuntimeCheckResult {
  runtime: RuntimeCheckRuntime;
  adb: AdbStatus;
  amds: AmdsStatus;
  license: LicenseInfo;
}

export interface RuntimeCheckOptions {
  /** 高级覆盖 exe 路径（对应设置 `exePath`）。 */
  overrideExe?: string;
  /** 许可是否已确认（回显到自检结果）。 */
  licenseAcknowledged?: boolean;
  /** 可注入命令执行器。 */
  runner?: CommandRunner;
  /** 可注入平台（测试用）。 */
  platform?: string;
  /** 可注入文件存在性检查。 */
  fsExists?: (path: string) => boolean;
  /** 可注入 ProgramFiles 目录（AMDS 目录兜底）。 */
  programFiles?: string;
  /** 可注入许可信息（测试用）。 */
  license?: LicenseInfo;
}

function missingAdb(detail: string, stderrTail: string[] = []): AdbStatus {
  return { ok: false, state: 'missing', path: '', pathMasked: '', version: '', detail, stderrTail };
}

async function probeAdb(runner: CommandRunner, platform: string): Promise<AdbStatus> {
  const locate = platform === 'win32'
    ? await runner.run('where', ['adb'], { timeoutMs: COMMAND_TIMEOUT_MS })
    : await runner.run('command', ['-v', 'adb'], { timeoutMs: COMMAND_TIMEOUT_MS });

  if (locate.spawnError || locate.code !== 0) {
    return missingAdb(locate.spawnError || 'adb 未在 PATH 中找到；可安装 Android Platform Tools 后重试。', tailLines(locate.stderr));
  }
  const path = locate.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0] ?? '';
  if (!path) return missingAdb('adb 路径为空。');

  const version = await runner.run(path, ['version'], { timeoutMs: COMMAND_TIMEOUT_MS });
  if (version.spawnError || version.code !== 0) {
    return {
      ok: false,
      state: 'missing',
      path,
      pathMasked: maskPath(path),
      version: '',
      detail: version.spawnError || 'adb 版本查询失败。',
      stderrTail: tailLines(version.stderr),
    };
  }
  const firstLine = version.stdout.split(/\r?\n/).find((line) => line.trim()) ?? '';
  const match = /(\d+\.\d+\.\d+)/.exec(firstLine);
  return {
    ok: true,
    state: 'ok',
    path,
    pathMasked: maskPath(path),
    version: match ? match[1] : firstLine.trim(),
    detail: '',
    stderrTail: tailLines(version.stderr),
  };
}

async function probeAmds(
  runner: CommandRunner,
  platform: string,
  fsExists: (path: string) => boolean,
  programFiles: string | undefined,
): Promise<AmdsStatus> {
  if (platform !== 'win32') {
    return { state: 'not_applicable', ok: false, detail: 'Apple Mobile Device 服务自检仅适用于 Windows。' };
  }
  const service = 'Apple Mobile Device Service';
  const query = await runner.run('sc', ['query', service], { timeoutMs: COMMAND_TIMEOUT_MS });

  if (!query.spawnError && query.code === 0) {
    const running = /STATE\s*:\s*4\s*RUNNING/i.test(query.stdout);
    return running
      ? { state: 'ok', ok: true, detail: 'Apple Mobile Device 服务正在运行。' }
      : { state: 'missing', ok: false, detail: 'Apple Mobile Device 服务已安装但未运行。' };
  }

  const supportDir = programFiles
    ? join(programFiles, 'Common Files', 'Apple', 'Mobile Device Support')
    : '';
  if (supportDir && fsExists(supportDir)) {
    return { state: 'missing', ok: false, detail: '未检测到 Apple Mobile Device 服务；安装目录存在。' };
  }
  return { state: 'not_installed', ok: false, detail: '未检测到 iTunes / Apple Mobile Device Support；iOS 连接不可用。' };
}

/**
 * 运行时自检汇总：PhoneBeam 运行时 + ADB + AMDS + 许可。
 * 任一外部命令失败都不抛错，状态落到对应分支并附诊断说明。
 */
export async function runRuntimeCheck(options: RuntimeCheckOptions = {}): Promise<RuntimeCheckResult> {
  const runner = options.runner ?? defaultCommandRunner;
  const platform = options.platform ?? process.platform;
  const fsExists = options.fsExists ?? existsSync;
  const programFiles = options.programFiles ?? process.env.ProgramFiles;

  const runtime = resolveRuntime(options.overrideExe);
  const license = options.license ?? getLicenseInfo({ fsExists });
  const adb = await probeAdb(runner, platform);
  const amds = await probeAmds(runner, platform, fsExists, programFiles);

  return {
    runtime: {
      ...runtime,
      pathMasked: runtime.path ? maskPath(runtime.path) : '',
      override: runtime.source === 'override',
      licenseAcknowledged: Boolean(options.licenseAcknowledged),
    },
    adb,
    amds,
    license,
  };
}
