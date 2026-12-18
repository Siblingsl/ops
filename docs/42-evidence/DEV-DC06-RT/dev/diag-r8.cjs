/**
 * R-8 诊断：人工接管选择器行/提交按钮禁用原因排查（不改业务源码）。
 * 运行：cd renderer; $env:OPS_RT_ADMIN_PASSWORD='...'; node ..\docs\42-evidence\DEV-DC06-RT\dev\diag-r8.cjs
 */
'use strict';
const os = require('node:os');
const path = require('node:path');
const { mkdtemp, rm } = require('node:fs/promises');
const C = require('./rt-common.cjs');
const { BASE_URL, DESKTOP, requirePlaywright, sleep } = C;

async function main() {
  const { _electron } = requirePlaywright();
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ops-rt-r8-'));
  const env = { ...process.env };
  delete env.PHONEBEAM_EXE; delete env.PHONE_BRIDGE_EXE; delete env.ELECTRON_RUN_AS_NODE;
  env.OPS_DESKTOP_DEV_URL = BASE_URL;
  const app = await _electron.launch({
    executablePath: path.join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [path.join(DESKTOP, '.build', 'bootstrap.js'), `--user-data-dir=${profile}`],
    env, timeout: 60000,
  });
  const page = await app.firstWindow();
  await page.waitForURL(/^https?:\/\//, { timeout: 30000 }).catch(() => undefined);
  await page.goto(BASE_URL + '/login', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('用户名', { exact: true }).fill('skyeder');
  await page.getByLabel('密码', { exact: true }).fill(process.env.OPS_RT_ADMIN_PASSWORD || '');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForFunction(async () => (await fetch('/api/v1/auth/me')).status === 200, { timeout: 20000 });
  await page.evaluate(async () => { await window.opsDesktopUI.deviceSetSettings({ enabled: true, aiConsent: true }); });
  await sleep(1500);

  const server = await page.evaluate(async () => {
    const me = await fetch('/api/v1/auth/me').then((r) => r.json()).catch(() => ({}));
    const h = me.csrf_token ? { 'X-CSRF-Token': me.csrf_token } : {};
    const r = await fetch('/api/v1/agent/devices', { headers: h });
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  console.log('SERVER_DEVICES', JSON.stringify(C.sanitize(server.body), null, 2));

  const conv = await page.evaluate(async () => {
    const me = await fetch('/api/v1/auth/me').then((r) => r.json()).catch(() => ({}));
    const r = await fetch('/api/v1/agent/conversations', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token }, body: JSON.stringify({ title: 'DC06-RT R8 诊断' }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  console.log('CONV', JSON.stringify(conv.body));
  const cid = conv.body && conv.body.id;
  await page.goto(BASE_URL + `/agent/c/${cid}?pick=1`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  const dump = await page.evaluate(() => {
    const picker = document.querySelector('[data-testid="device-picker"]');
    if (!picker) return { picker: false };
    const rows = [...picker.querySelectorAll('.device-picker-row')].map((el) => ({
      testid: el.getAttribute('data-testid'), disabled: el.disabled,
      ariaChecked: el.getAttribute('aria-checked'), text: (el.textContent || '').trim().slice(0, 80),
    }));
    const consent = picker.querySelector('[data-testid="device-picker-consent"]');
    const submit = picker.querySelector('[data-testid="device-picker-submit"]');
    return {
      picker: true, rows,
      consentChecked: consent ? consent.checked : null, consentDisabled: consent ? consent.disabled : null,
      submitDisabled: submit ? submit.disabled : null,
    };
  });
  console.log('PICKER_DUMP', JSON.stringify(dump, null, 2));
  await page.screenshot({ path: path.join(C.EVID_ROOT, 'r8-handoff', 'diag-r8-picker.png') }).catch(() => undefined);
  await app.close().catch(() => undefined);
  await rm(profile, { recursive: true, force: true }).catch(() => undefined);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });
