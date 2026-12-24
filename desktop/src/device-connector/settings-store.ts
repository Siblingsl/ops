/**
 * 设备连接器本地设置持久化（docs/45 §7.7；DEV-DC01-D2）。
 *
 * 落盘路径：`app.getPath('userData')/device-connector/settings.json`；目录与 fs 可注入便于单测。
 *  - 白名单 6 键：`enabled / exePath / quality / aiConsent / pollWhileIdle / embedMode`；
 *  - 未知字段忽略；非法值回默认；损坏文件回默认且不崩；
 *  - 写采用临时文件 + rename 原子替换；写入失败不落半份配置。
 *
 * 画质三参（maxSize/fps/bitRate）不单独落盘，由 `quality` 预设经 `qualityParams()` 派生
 * （§7.4 §6：smooth / balanced / sharp 三档）。
 */

import { join } from 'node:path';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { app } from 'electron';
import type {
  DeviceEmbedMode,
  DeviceQualityPreset,
  DeviceSettings,
} from './types';

/** 设置文件 schema 版本；落盘文档带 `schemaVersion`，不匹配时按默认值重建。 */
export const SETTINGS_SCHEMA_VERSION = 1;

export const DEVICE_QUALITY_PRESETS: readonly DeviceQualityPreset[] = ['smooth', 'balanced', 'sharp'];
export const DEVICE_EMBED_MODES: readonly DeviceEmbedMode[] = ['component', 'iframe'];

/** 画质预设 → 投屏参数（§7.4 §6；仅 Android 生效，iOS 忽略）。 */
export interface QualityParams {
  maxSize: number;
  fps: number;
  bitRate: number;
}

export const QUALITY_PARAMS: Record<DeviceQualityPreset, QualityParams> = {
  smooth: { maxSize: 960, fps: 30, bitRate: 4_000_000 },
  balanced: { maxSize: 1280, fps: 60, bitRate: 8_000_000 },
  sharp: { maxSize: 1600, fps: 60, bitRate: 12_000_000 },
};

export function qualityParams(preset: DeviceQualityPreset): QualityParams {
  return QUALITY_PARAMS[preset] ?? QUALITY_PARAMS.balanced;
}

/** §7.7 默认值（embedMode 口径见下方注释）。 */
export function defaultSettings(): DeviceSettings {
  return {
    enabled: false,
    exePath: '',
    quality: 'balanced',
    aiConsent: false,
    pollWhileIdle: false,
    // P0-12 历史实测：phonebeam@0.1.2 `/embed.js` 404、无 `<phone-beam>` 自定义元素；
    // 0.1.17 已提供组件，但默认仍保持 iframe（session.embed 同源纯画面，无需跨源 token/allow-origin）；
    // `component` 保留可配置。主文档 §7.7 默认 `component`，该口径偏差已登记（DEV-DC01-D2）。
    embedMode: 'iframe',
  };
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim().slice(0, 1024) : fallback;
}

function asPreset(value: unknown, fallback: DeviceQualityPreset): DeviceQualityPreset {
  return DEVICE_QUALITY_PRESETS.includes(value as DeviceQualityPreset)
    ? (value as DeviceQualityPreset)
    : fallback;
}

function asEmbedMode(value: unknown, fallback: DeviceEmbedMode): DeviceEmbedMode {
  return DEVICE_EMBED_MODES.includes(value as DeviceEmbedMode)
    ? (value as DeviceEmbedMode)
    : fallback;
}

/** 容错读取：未知字段忽略、非法值回默认；文件损坏/解析失败返回默认值。 */
export function normalizeSettings(raw: unknown): DeviceSettings {
  const fallback = defaultSettings();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fallback;
  const record = raw as Record<string, unknown>;
  return {
    enabled: asBool(record.enabled, fallback.enabled),
    exePath: asString(record.exePath, fallback.exePath),
    quality: asPreset(record.quality, fallback.quality),
    aiConsent: asBool(record.aiConsent, fallback.aiConsent),
    pollWhileIdle: asBool(record.pollWhileIdle, fallback.pollWhileIdle),
    embedMode: asEmbedMode(record.embedMode, fallback.embedMode),
  };
}

/** 白名单键（与 §7.8 `deviceSetSettings` 允许键一致）。 */
export const DEVICE_SETTINGS_KEYS = [
  'enabled',
  'exePath',
  'quality',
  'aiConsent',
  'pollWhileIdle',
  'embedMode',
] as const;

export type DeviceSettingsKey = (typeof DEVICE_SETTINGS_KEYS)[number];
export type DeviceSettingsPatch = Partial<DeviceSettings>;

export interface SettingsPatchResult {
  /** 校验通过、可合并的键值；非法键不进此对象。 */
  patch: DeviceSettingsPatch;
  /** 被拒绝的键（未知键或类型/枚举非法）。 */
  rejected: string[];
}

/**
 * 严格校验外部传入的 patch：仅白名单键可入；布尔/枚举/字符串逐项校验。
 * 非法键名进 `rejected`，不抛错；由调用方决定整份拒绝还是跳过单键。
 */
export function parseSettingsPatch(raw: unknown): SettingsPatchResult {
  const rejected: string[] = [];
  const patch: DeviceSettingsPatch = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { patch, rejected: ['settings_invalid'] };
  }
  const record = raw as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (!DEVICE_SETTINGS_KEYS.includes(key as DeviceSettingsKey)) {
      rejected.push(key);
      continue;
    }
    const value = record[key];
    switch (key as DeviceSettingsKey) {
      case 'enabled':
        if (typeof value === 'boolean') patch.enabled = value;
        else rejected.push(key);
        break;
      case 'aiConsent':
        if (typeof value === 'boolean') patch.aiConsent = value;
        else rejected.push(key);
        break;
      case 'pollWhileIdle':
        if (typeof value === 'boolean') patch.pollWhileIdle = value;
        else rejected.push(key);
        break;
      case 'exePath':
        if (typeof value === 'string' && value.trim().length <= 1024) patch.exePath = value.trim();
        else rejected.push(key);
        break;
      case 'quality':
        if (DEVICE_QUALITY_PRESETS.includes(value as DeviceQualityPreset)) {
          patch.quality = value as DeviceQualityPreset;
        } else {
          rejected.push(key);
        }
        break;
      case 'embedMode':
        if (DEVICE_EMBED_MODES.includes(value as DeviceEmbedMode)) {
          patch.embedMode = value as DeviceEmbedMode;
        } else {
          rejected.push(key);
        }
        break;
    }
  }
  return { patch, rejected };
}

/** 可注入的 fs 接口（单测用临时目录内存替身；生产用 node:fs）。 */
export interface SettingsFs {
  existsSync(path: string): boolean;
  mkdirSync(path: string, options: { recursive: boolean }): void;
  readFileSync(path: string, encoding: 'utf8'): string;
  writeFileSync(path: string, data: string): void;
  renameSync(from: string, to: string): void;
  rmSync(path: string): void;
}

const defaultFs: SettingsFs = {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
};

export interface DeviceSettingsStoreOptions {
  /** 存储目录（生产取 `userData/device-connector`）；测试注入临时目录。 */
  dir?: string;
  /** 可注入 fs；生产用 node:fs。 */
  fs?: SettingsFs;
  /** 可注入 app 提供者（测试环境无 Electron app 时传入）。 */
  appProvider?: { getPath(name: string): string };
}

/**
 * 设备连接器设置仓：读缓存 + 原子写。`getSettings()` 始终返回当前生效配置副本；
 * 文件缺失/损坏时返回默认值，不抛错。
 */
export class DeviceSettingsStore {
  private readonly dir: string;
  private readonly file: string;
  private readonly fs: SettingsFs;
  private cache: DeviceSettings | null = null;

  constructor(options: DeviceSettingsStoreOptions = {}) {
    const appProvider = options.appProvider ?? app;
    this.dir = options.dir ?? join(appProvider.getPath('userData'), 'device-connector');
    this.file = join(this.dir, 'settings.json');
    this.fs = options.fs ?? defaultFs;
  }

  getSettings(): DeviceSettings {
    if (this.cache) return { ...this.cache };
    this.cache = this.readFromDisk();
    return { ...this.cache };
  }

  /**
   * 合并合法 patch 并原子落盘。返回合并后的配置与被拒绝键；
   * 全部键非法时不落盘（保留当前配置）。
   */
  updateSettings(raw: unknown): SettingsPatchResult & { settings: DeviceSettings } {
    const { patch, rejected } = parseSettingsPatch(raw);
    if (Object.keys(patch).length === 0) {
      return { patch, rejected, settings: this.getSettings() };
    }
    const merged: DeviceSettings = { ...this.getSettings(), ...patch };
    this.writeToDisk(merged);
    this.cache = merged;
    return { patch, rejected, settings: { ...merged } };
  }

  /** 重置为默认值并落盘（排障/恢复默认用）。 */
  resetSettings(): DeviceSettings {
    const defaults = defaultSettings();
    this.writeToDisk(defaults);
    this.cache = defaults;
    return { ...defaults };
  }

  private readFromDisk(): DeviceSettings {
    try {
      if (!this.fs.existsSync(this.file)) return defaultSettings();
      const parsed: unknown = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return defaultSettings();
      const record = parsed as Record<string, unknown>;
      if (record.schemaVersion !== SETTINGS_SCHEMA_VERSION) return defaultSettings();
      return normalizeSettings(record.settings ?? record);
    } catch {
      return defaultSettings();
    }
  }

  private writeToDisk(settings: DeviceSettings): void {
    const tmp = `${this.file}.tmp`;
    const payload = JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION, ...settings }, null, 2);
    try {
      this.fs.mkdirSync(this.dir, { recursive: true });
      this.fs.writeFileSync(tmp, payload);
      this.fs.renameSync(tmp, this.file);
    } catch (err) {
      try {
        this.fs.rmSync(tmp);
      } catch {
        // 临时文件清理失败不掩盖原始写入错误。
      }
      throw err instanceof Error ? err : new Error('设置写入失败。');
    }
  }
}
