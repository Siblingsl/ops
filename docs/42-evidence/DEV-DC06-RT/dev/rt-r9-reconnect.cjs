/**
 * DEV-DC06-RT R-9 自动化断连复验：真实 Android + phonebeam + Electron。
 * 安全触发：adb reconnect（仅从 host 侧重连 adb transport；不改设备设置/不撤销授权/不清数据；不使用 adb kill-server）。
 * 观察：会话事件序列、sessionId 变化、旧 health URL 与 iframe、UI 断开占位、adb devices、OPS 派生 phonebeam PID、API 设备 online。
 * 证据：docs/42-evidence/DEV-DC06-RT/evidence/r9-adb-reconnect/
 * 运行（cwd=renderer）：OPS_RT_ADMIN_PASSWORD=... node ..\docs\42-evidence\DEV-DC06-RT\dev\rt-r9-reconnect.cjs
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtemp } = require('node:fs/promises');
const C = require('./rt-common.cjs');
const { BASE_URL, API_BASE, DESKTOP, sleep, requirePlaywright } = C;

const ADMIN_USER = process.env.OPS_RT_ADMIN_USER || 'skyeder';
const ADMIN_PASS = process.env.OPS_RT_ADMIN_PASSWORD || '';
const ADB = process.env.ADB_PATH || 'F:\\environment\\ToolEnvironment\\adb\\platform-tools-latest-windows\\platform-tools\\adb.exe';
// OPS_RT_TARGET=packaged 时用打包产物 desktop/out/OPS Desktop-win32-x64/OPS Desktop.exe 复跑，证据落 r9-adb-reconnect-packaged/。
const TARGET = process.env.OPS_RT_TARGET === 'packaged' ? 'packaged' : 'dev';
const PACKAGED_EXE = path.join(DESKTOP, 'out', 'OPS Desktop-win32-x64', 'OPS Desktop.exe');
const BUSINESS_ORIGIN = TARGET === 'packaged' ? 'ops-desktop://business' : BASE_URL;
const OUT = path.join(C.EVID_ROOT, TARGET === 'packaged' ? 'r9-adb-reconnect-packaged' : 'r9-adb-reconnect');
fs.mkdirSync(OUT, { recursive: true });
const writeJson = (name, data) => fs.writeFileSync(path.join(OUT, name), JSON.stringify(C.sanitize(data), null, 2) + '\n', 'utf8');

function adb(args, ms = 10000) {
  try { return { ok: true, out: execFileSync(ADB, args, { encoding: 'utf8', timeout: ms }).trim() }; }
  catch (e) { return { ok: false, out: '', err: String(e && e.message || e) }; }
}
function adbDevices() { return adb(['devices', '-l']); }
function opsPhonebeamProcs() {
  try {
    const ps = 'Get-CimInstance Win32_Process | Where-Object { $_.Name -match \'phonebeam\' } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress';
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 10000 }).trim();
    if (!out) return { count: 0, procs: [] };
    const raw = JSON.parse(out);
    const arr = Array.isArray(raw) ? raw : [raw];
    const procs = arr.map((p) => ({
      pid: p.ProcessId,
      name: p.Name,
      command_line: p.CommandLine,
      ops_derived: /OPS\\desktop\\node_modules\\phonebeam|app\.asar\.unpacked/i.test(String(p.CommandLine || '')),
    }));
    return { count: procs.length, ops_count: procs.filter((p) => p.ops_derived).length, procs };
  } catch (e) { return { count: -1, error: String(e && e.message || e), procs: [] }; }
}
async function bridgeCall(page, method, ...args) {
  return page.evaluate(async ({ method, args }) => {
    const api = window.opsDesktopUI;
    if (!api || typeof api[method] !== 'function') return { ok: false, code: 'bridge_missing' };
    return api[method](...args);
  }, { method, args });
}
async function apiCall(page, method, apiPath, body) {
  const base = TARGET === 'packaged' ? 'http://localhost:8080' : '';
  return page.evaluate(async ({ method, apiPath, body, base }) => {
    const me = await fetch(base + '/api/v1/auth/me', { credentials: 'include' }).then((r) => r.json()).catch(() => ({}));
    const headers = { 'Content-Type': 'application/json' };
    if (me.csrf_token) headers['X-CSRF-Token'] = me.csrf_token;
    const res = await fetch(base + '/api/v1' + apiPath, { method, credentials: 'include', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  }, { method, apiPath, body, base });
}
function embedFrame(page) {
  return page.frames().find((f) => f.url() !== page.url() && /^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(f.url()));
}
async function bridgeSnap(page) {
  const f = embedFrame(page);
  if (!f) return { frame_found: false };
  return f.evaluate(() => {
    const b = window.__phoneBeam || window.__phoneBridge || null;
    if (!b) return { frame_found: true, state: 'no_bridge' };
    return { frame_found: true, frame_url: location.href, state: b.state, ready: b.ready, frames: b.frames, decoded: b.decoded, fps: b.fps, idle: b.idle, rotation: b.rotation, config: b.config ? { width: b.config.width, height: b.config.height } : null };
  }).catch((e) => ({ frame_found: true, error: String(e && e.message || e) }));
}
async function healthGet(url) {
  if (!url) return { error: 'no_url' };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch (e) { return { error: String(e && e.message || e) }; }
}
async function domState(page) {
  return page.evaluate(() => {
    const text = document.body ? document.body.innerText : '';
    const snippets = (text.match(/.{0,14}(连接已断开|正在重连|重连画面|画面连接).{0,22}/g) || []).slice(0, 6);
    return {
      caption: document.querySelector('.device-stage-caption')?.textContent || '',
      placeholder: document.querySelector('[data-testid="device-screen-placeholder"]')?.textContent?.trim() || '',
      iframe_srcs: [...document.querySelectorAll('iframe')].map((f) => f.src),
      snippets,
      has_disconnected_hint: /连接已断开/.test(text),
      has_reconnecting_hint: /正在重连/.test(text),
    };
  }).catch((e) => ({ error: String(e && e.message || e) }));
}
async function waitFor(fn, timeoutMs = 20000, intervalMs = 500) {
  const start = Date.now(); let last = null;
  while (Date.now() - start < timeoutMs) {
    try { const v = await fn(); last = v; if (v) return { ok: true, value: v, waited_ms: Date.now() - start }; } catch (e) { last = String(e && e.message || e); }
    await sleep(intervalMs);
  }
  return { ok: false, value: last, waited_ms: Date.now() - start };
}

async function main() {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-r9-'));
  const launchEnv = { ...process.env };
  delete launchEnv.PHONEBEAM_EXE; delete launchEnv.PHONE_BRIDGE_EXE; delete launchEnv.ELECTRON_RUN_AS_NODE;
  let app;
  if (TARGET === 'packaged') {
    launchEnv.OPS_DESKTOP_ALLOW_LOCAL_API = '1';
    launchEnv.OPS_DESKTOP_DEV_URL = 'http://localhost:8080';
    app = await _electron.launch({ executablePath: PACKAGED_EXE, args: [`--user-data-dir=${profile}`], env: launchEnv, timeout: 90000 });
  } else {
    launchEnv.OPS_DESKTOP_DEV_URL = BASE_URL;
    app = await _electron.launch({ executablePath: path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe'), args: [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`], env: launchEnv, timeout: 60000 });
  }
  const mainLogs = [];
  try { app.process().stderr && app.process().stderr.on('data', (d) => mainLogs.push(String(d))); app.process().stdout && app.process().stdout.on('data', (d) => mainLogs.push(String(d))); } catch {}
  const page = await app.firstWindow();
  const out = { started_at: new Date().toISOString(), target: TARGET, exe: TARGET === 'packaged' ? PACKAGED_EXE : null, trigger: 'adb reconnect (host-side transport kick)', items: {} };
  const probeUrl = TARGET === 'packaged' ? 'http://localhost:8080' : BASE_URL;
  let session = null;
  try {
    await page.waitForURL(/^(ops-desktop|https?):\/\//, { timeout: 30000 }).catch(() => undefined);
    await page.goto(BUSINESS_ORIGIN + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.getByLabel('用户名', { exact: true }).fill(ADMIN_USER);
    await page.getByLabel('密码', { exact: true }).fill(ADMIN_PASS);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    const loginWait = await waitFor(async () => page.evaluate(async (b) => (await fetch(b + '/api/v1/auth/me', { credentials: 'include' })).status === 200, probeUrl), 20000, 500);
    if (!loginWait.ok) throw new Error('登录失败');
    await apiCall(page, 'PUT', '/admin/system-settings', { agent_feature: { name: 'device_connector', enabled: true } });
    out.settings = await bridgeCall(page, 'deviceSetSettings', { enabled: true, aiConsent: true });
    const listWait = await waitFor(async () => {
      const l = await bridgeCall(page, 'deviceList');
      const ds = (l && l.devices) || [];
      return ds.some((d) => d.platform === 'android' && d.state === 'device') ? l : null;
    }, 25000, 1000);
    const list = listWait.ok ? listWait.value : await bridgeCall(page, 'deviceList');
    const android = ((list && list.devices) || []).find((d) => d.platform === 'android');
    if (!android) throw new Error('未发现 Android 设备');
    out.device = { deviceKey: android.deviceKey, platform: android.platform, name: android.name, maskedId: android.maskedId };

    await page.goto(BUSINESS_ORIGIN + '/agent/devices', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(2200);
    await page.getByTestId(`device-row-${android.maskedId}`).click({ timeout: 10000 }).catch((e) => { out.row_click_error = String(e && e.message || e); });
    await sleep(1200);
    // 注册事件捕获（与页面 useDeviceSession 各自独立订阅；不改变业务行为）
    const reg = await page.evaluate(() => {
      window.__r9Events = [];
      window.__r9T0 = Date.now();
      try { localStorage.removeItem('r9_events'); } catch {}
      try {
        const unsub = window.opsDesktopUI.deviceOnSessionEvent((ev) => {
          window.__r9Events.push({ t_ms: Date.now() - window.__r9T0, wall: new Date().toISOString(), ev });
          try { localStorage.setItem('r9_events', JSON.stringify(window.__r9Events)); } catch {}
        });
        return { registered: true, unsubType: typeof unsub };
      } catch (e) { return { registered: false, err: String(e) }; }
    });
    out.event_listener_reg = reg;
    out.main_logs = mainLogs.filter((l) => l.includes('dev-event-debug'));
    const readEvents = () => page.evaluate(() => {
      try { const ls = JSON.parse(localStorage.getItem('r9_events') || '[]'); if (Array.isArray(ls) && ls.length) return ls; } catch {}
      return (window.__r9Events || []).slice();
    }).catch(() => []);
    session = await bridgeCall(page, 'deviceStartSession', android.deviceKey, { quality: 'balanced' });
    out.session_start = session;
    if (!session || session.ok === false) throw new Error('deviceStartSession 失败：' + JSON.stringify(session));
    const live = await waitFor(async () => {
      const st = await bridgeCall(page, 'deviceSessionState', session.sessionId);
      return st && st.state === 'live' ? st : null;
    }, 20000, 600);
    out.session_state_live = live;
    const frameWait = await waitFor(async () => { const b = await bridgeSnap(page); return b.frame_found && b.ready ? b : null; }, 20000, 600);
    out.embed_base = frameWait.value || (await bridgeSnap(page));
    const apiDevices = async () => {
      const r = await apiCall(page, 'GET', '/agent/devices');
      return { status: r.status, devices: r.body && (r.body.devices || r.body.items || r.body) };
    };
    const baseline = {
      at: new Date().toISOString(),
      session_state: await bridgeCall(page, 'deviceSessionState', session.sessionId),
      health: await healthGet(session.healthUrl),
      bridge: await bridgeSnap(page),
      dom: await domState(page),
      adb_devices: adbDevices(),
      procs: opsPhonebeamProcs(),
      api_devices: await apiDevices(),
    };
    out.baseline = baseline;
    await page.screenshot({ path: path.join(OUT, 'r9-baseline.png') }).catch(() => undefined);

    // 观察窗口：先挂轮询，再触发 adb reconnect
    const poll = [];
    let stop = false;
    const pollLoop = (async () => {
      while (!stop) {
        const t0 = Date.now();
        const evs = await readEvents();
        const stOld = await bridgeCall(page, 'deviceSessionState', session.sessionId);
        const b = await bridgeSnap(page);
        const hOld = await healthGet(session.healthUrl);
        const dom = await domState(page);
        poll.push({
          t_ms: Date.now() - t0,
          wall: new Date().toISOString(),
          events_count: evs.length,
          events: evs,
          session_state_old_id: stOld,
          bridge: b,
          health_old_url: hOld,
          dom,
        });
        await sleep(700);
      }
    })();

    await sleep(1200);
    const tTrigger = Date.now();
    out.reconnect_cmd = adb(['reconnect']);
    await page.screenshot({ path: path.join(OUT, 'r9-after-trigger-early.png') }).catch(() => undefined);
    await sleep(4500);
    await page.screenshot({ path: path.join(OUT, 'r9-after-trigger-5s.png') }).catch(() => undefined);
    await sleep(14500);
    await page.screenshot({ path: path.join(OUT, 'r9-after-trigger-20s.png') }).catch(() => undefined);

    stop = true;
    await pollLoop;
    const tEnd = Date.now();
    // 归一化 t_ms（相对触发；轮询里暂以 loop 起点为 0）
    out.poll_trigger_wall = new Date(tTrigger).toISOString();
    out.poll_duration_ms = tEnd - tTrigger;
    out.poll = poll.map((p) => ({ ...p, t_ms_from_trigger: new Date(p.wall).getTime() - tTrigger }));

    out.after_20s = {
      at: new Date().toISOString(),
      events: await readEvents(),
      session_state_old_id: await bridgeCall(page, 'deviceSessionState', session.sessionId),
      bridge: await bridgeSnap(page),
      health_old_url: await healthGet(session.healthUrl),
      dom: await domState(page),
      adb_devices: adbDevices(),
      procs: opsPhonebeamProcs(),
      api_devices: await apiDevices(),
    };

    // 关键判据（自动可判定部分）
    const stateSeq = [];
    for (const p of out.poll) {
      const st = p.session_state_old_id && p.session_state_old_id.state;
      if (st && stateSeq[stateSeq.length - 1] !== st) stateSeq.push(st);
    }
    const frameUrlAfter = out.after_20s.bridge && out.after_20s.bridge.frame_url;
    let newHealth = null;
    if (frameUrlAfter) {
      try { newHealth = await healthGet(new URL('/health', frameUrlAfter).toString()); } catch {}
    }
    const oldStateAfter = out.after_20s.session_state_old_id;
    const bridgeAfter = out.after_20s.bridge;
    const newSessionIdFromEvents = [...new Set(out.after_20s.events.map((e) => e.ev && e.ev.sessionId).filter(Boolean))].find((id) => id !== session.sessionId) || null;
    let newSessionState = null;
    if (newSessionIdFromEvents) {
      newSessionState = await bridgeCall(page, 'deviceSessionState', newSessionIdFromEvents);
      out.new_session_id_seen = newSessionIdFromEvents;
      out.new_session_state = newSessionState;
    }
    const oldHealthReachable = out.after_20s.health_old_url && out.after_20s.health_old_url.status === 200;
    const newHealthReachable = Boolean(newHealth && newHealth.status === 200);
    const iframeResponding = Boolean(bridgeAfter && bridgeAfter.frame_found && bridgeAfter.ready && bridgeAfter.state === 'streaming');
    const iframePortChanged = Boolean(frameUrlAfter && session.embedUrl && frameUrlAfter !== session.embedUrl);
    const opsProcsAfter = out.after_20s.procs.ops_count;
    out.verdict = {
      trigger_ok: Boolean(out.reconnect_cmd && out.reconnect_cmd.ok),
      state_sequence: stateSeq,
      events_sequence_raw: out.after_20s.events.map((e) => {
        const ev = e.ev || e;
        if (ev.kind === 'session-state') return `session-state:${ev.state && ev.state.state}${ev.state && ev.state.reason ? ':' + ev.state.reason : ''}`;
        return String(ev.kind || 'unknown');
      }),
      saw_disconnected: stateSeq.includes('disconnected'),
      saw_ended: stateSeq.includes('ended'),
      recovered_live: stateSeq[stateSeq.length - 1] === 'live',
      old_session_state: oldStateAfter,
      new_session_id_seen: Boolean(newSessionIdFromEvents),
      new_session_state: newSessionState,
      old_health_200_after: oldHealthReachable,
      new_embed_url_after: frameUrlAfter || null,
      iframe_port_changed: iframePortChanged,
      new_health_200_after: newHealthReachable,
      iframe_responding_after: iframeResponding,
      ops_phonebeam_procs_before: out.baseline.procs.ops_count,
      ops_phonebeam_procs_after: opsProcsAfter,
      dom_has_disconnected_hint_after: out.after_20s.dom && out.after_20s.dom.has_disconnected_hint,
      auto_recovered_without_manual_click: Boolean(stateSeq.includes('disconnected') && stateSeq[stateSeq.length - 1] === 'live' && iframeResponding && newHealthReachable),
      note: '自动恢复通过需同时满足：出现 disconnected→live 自愈 + 无需人工点击新端口 iframe 出帧 + 新 health 200 + OPS 派生 phonebeam 进程无堆积；adb reconnect 不等同物理拔线/撤销授权/iPhone 信任。',
    };
  } catch (e) {
    out.fatal = String(e && e.stack || e);
  } finally {
    out.main_logs = [];
    try { writeJson('r9-adb-reconnect.json', out); } catch {}
    try { if (session && session.ok !== false) await bridgeCall(page, 'deviceStopSession', session.sessionId); } catch {}
    await sleep(800);
    try { await Promise.race([app.close(), sleep(8000)]); } catch {}
    try {
      const p = app.process();
      if (p && p.pid && p.exitCode === null) {
        spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 });
      }
    } catch {}
    await sleep(500);
    writeJson('r9-adb-reconnect.json', out);
    console.log('DONE ' + JSON.stringify({ fatal: out.fatal || null, verdict: out.verdict && { state_sequence: out.verdict.state_sequence, auto_recovered_without_manual_click: out.verdict.auto_recovered_without_manual_click, iframe_port_changed: out.verdict.iframe_port_changed, iframe_responding_after: out.verdict.iframe_responding_after, new_health_200_after: out.verdict.new_health_200_after, ops_procs_before: out.verdict.ops_phonebeam_procs_before, ops_procs_after: out.verdict.ops_phonebeam_procs_after, dom_has_disconnected_hint_after: out.verdict.dom_has_disconnected_hint_after } }));
  }
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
