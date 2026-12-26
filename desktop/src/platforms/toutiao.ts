// 头条连接身份解析纯函数（docs/48 §11.3 第 1 点、§20.12 TP-D02）。
//
// 边界：Q-TP-01=A（不开头条采集），本模块只做登录身份 JSON 的纯解析，
// 不发请求、不读 Cookie、不写平台。供 TP-D11 的 platform-identity.ts 直接 import。
// 外部身份 key 使用注册表前缀 toutiao_user_id:（§3.4：桌面新产生的 key 一律用注册表前缀，
// 旧前缀 toutiao_creator: 仅由服务端校验兼容，不在桌面端生成或改写）。

export interface ToutiaoIdentity {
  externalAccountKey: string;
  displayName: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pick(data: Record<string, unknown> | null, key: string): unknown {
  return data ? data[key] : undefined;
}

/**
 * 解析头条创作中心 `/mp/agw/creator_center/user_info?app_id=1231` 返回的 JSON 字符串
 * （2026-12-25 真机校准；原 `/passport/user/info/` 登录态下固定回 error_code=16「该应用无权限」）。
 * uid 候选顺序：obj.data?.user_id_str ?? obj.user_id_str ?? obj.data?.user_id ?? obj.user_id
 *   ?? obj.data?.userId ?? obj.userId ?? obj.uid
 * 名称候选顺序：obj.data?.name ?? obj.name ?? obj.data?.screen_name ?? obj.screen_name ?? ''
 * 顶层数字业务码 code 非 0 视为未登录/失败，返回 null。
 * 有非空 uid 返回 { externalAccountKey: 'toutiao_user_id:' + uid, displayName }，否则返回 null。
 * 非 JSON、非对象或空数据均容错返回 null，不抛异常。
 */
export function parseToutiaoIdentity(payload: string): { externalAccountKey: string; displayName: string } | null {
  if (typeof payload !== 'string' || !payload.trim()) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (typeof parsed.code === 'number' && parsed.code !== 0) return null;

  const data = isRecord(parsed.data) ? parsed.data : null;
  const rawUid =
    pick(data, 'user_id_str') ??
    parsed.user_id_str ??
    pick(data, 'user_id') ??
    parsed.user_id ??
    pick(data, 'userId') ??
    parsed.userId ??
    parsed.uid;

  if (rawUid === null || rawUid === undefined) return null;
  if (typeof rawUid !== 'string' && typeof rawUid !== 'number') return null;
  if (typeof rawUid === 'number' && !Number.isFinite(rawUid)) return null;

  const uid = String(rawUid).trim();
  if (!uid) return null;

  const rawName =
    pick(data, 'name') ??
    parsed.name ??
    pick(data, 'screen_name') ??
    parsed.screen_name ??
    '';
  const displayName = typeof rawName === 'string' || typeof rawName === 'number'
    ? String(rawName || '')
    : '';

  return {
    externalAccountKey: 'toutiao_user_id:' + uid,
    displayName
  };
}
