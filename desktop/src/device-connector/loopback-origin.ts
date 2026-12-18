/**
 * 本机回环 phonebeam 会话源判定（docs/45 §7.4 / §7.5；DEV-DC06 D-1）。
 *
 * 设备连接器启动的 phonebeam 会话只监听本机回环临时端口，会话页面/健康/WS 地址形态为：
 *  - `http://127.0.0.1:<port>/?embed=1`（内嵌画面页）
 *  - `http://127.0.0.1:<port>/embed.js`、`http://127.0.0.1:<port>/health`
 *  - `ws://127.0.0.1:<port>/ws`（主进程 WS 直连，不经过导航）
 *
 * 业务窗口的帧导航守卫仅额外豁免这一类回环会话源：必须带显式端口、主机必须是回环地址、
 * 路径限于上述四种；任意外部站点、无端口回环页以及带用户信息的 URL 一律拒绝。
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function isDeviceConnectorLoopbackUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return false;
  // 会话源一定是临时端口；无端口的回环 HTTP 页不属于设备连接器。
  if (!parsed.port) return false;
  const pathname = parsed.pathname || '/';
  if (parsed.protocol === 'http:') {
    if (pathname === '/') {
      return parsed.search === '' || parsed.searchParams.get('embed') === '1';
    }
    return (pathname === '/embed.js' || pathname === '/health' || pathname === '/ws') && parsed.search === '';
  }
  if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
    return pathname === '/ws' && parsed.search === '';
  }
  return false;
}