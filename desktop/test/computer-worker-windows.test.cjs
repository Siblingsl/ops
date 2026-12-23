'use strict';
// E-12（RC-22 解冻）：本机窗口枚举的失败 / 降级与脱敏边界定向测试。
// 全部用注入式枚举 runner，无真实 GUI / 无外部依赖；真窗口旅程仍属人工现场环境，不在本文件冒充验收。
// 覆盖：进程调用失败 → enum_failed；输出非 JSON → enum_parse_failed；非数组对象归一；
// 缺 Id / 标题的条目被过滤；pid 数值化；进程名 / 标题按常量截断；硬禁区标记由进程名与标题派生。

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  listWindows, defaultEnumRunner,
} = require('../src/computer-worker/native.js');

/** 构造一个固定返回 stdout 的 mock runner；cb(err, stdout)。 */
function mockRunner(stdout, err) {
  return (script, cb) => {
    assert.equal(typeof script, 'string', '枚举脚本必须由 worker 内部生成');
    cb(err, stdout);
  };
}

test('枚举失败：进程调用报错 → enum_failed，windows 为空，不回传旧清单', async () => {
  const err = new Error('spawn powershell ENOENT');
  const res = await listWindows(mockRunner('', err));
  assert.equal(res.ok, false);
  assert.match(res.error, /^enum_failed: /);
  assert.ok(res.error.includes('ENOENT'), `错误诊断应保留：${res.error}`);
  assert.deepEqual(res.windows, []);
});

test('枚举降级：stdout 非 JSON → enum_parse_failed，windows 为空', async () => {
  const res = await listWindows(mockRunner('<?xml broken output'));
  assert.equal(res.ok, false);
  assert.equal(res.error, 'enum_parse_failed');
  assert.deepEqual(res.windows, []);
});

test('枚举归一：单对象（非数组）被包成数组，缺 Id / 标题的条目被过滤', async () => {
  const raw = { Id: 4242, ProcessName: 'Notepad', MainWindowTitle: '无标题 - 记事本' };
  const ok = await listWindows(mockRunner(JSON.stringify(raw)));
  assert.equal(ok.ok, true);
  assert.equal(ok.windows.length, 1);
  assert.deepEqual(ok.windows[0], {
    pid: 4242,
    process: 'Notepad',
    title: '无标题 - 记事本',
    forbidden: false,
  });

  const noisy = [
    raw,
    { Id: 999, ProcessName: 'X' },                 // 缺标题 → 过滤
    { ProcessName: 'Y', MainWindowTitle: '孤立' },   // 缺 Id → 过滤
    null,
  ];
  const filtered = await listWindows(mockRunner(JSON.stringify(noisy)));
  assert.equal(filtered.ok, true);
  assert.equal(filtered.windows.length, 1, '只有 Id 与标题都存在的条目保留');
  assert.equal(filtered.windows[0].pid, 4242);
});

test('枚举脱敏：进程名截 64、标题截 120，pid 数值化，缺省字段不抛', async () => {
  const longProcess = 'p'.repeat(100);
  const longTitle = 't'.repeat(200);
  const res = await listWindows(mockRunner(JSON.stringify([
    { Id: '777', ProcessName: longProcess, MainWindowTitle: longTitle },
  ])));
  assert.equal(res.ok, true);
  const w = res.windows[0];
  assert.equal(w.pid, 777);
  assert.equal(w.process.length, 64);
  assert.equal(w.title.length, 120);
  assert.equal(w.process, longProcess.slice(0, 64));
  assert.equal(w.title, longTitle.slice(0, 120));
});

test('硬禁区标记：进程名 / 标题命中禁区即 forbidden，良性目标为 false', async () => {
  const cases = [
    [{ Id: 1, ProcessName: 'cmd.exe', MainWindowTitle: '命令提示符' }, true],
    [{ Id: 2, ProcessName: 'powershell', MainWindowTitle: 'Windows PowerShell' }, true],
    [{ Id: 3, ProcessName: 'Notepad', MainWindowTitle: '凭据管理器' }, true],
    [{ Id: 4, ProcessName: 'Notepad', MainWindowTitle: '无标题 - 记事本' }, false],
  ];
  const res = await listWindows(mockRunner(JSON.stringify(cases.map(([w]) => w))));
  assert.equal(res.ok, true);
  for (let i = 0; i < cases.length; i += 1) {
    assert.equal(res.windows[i].forbidden, cases[i][1], `第 ${i + 1} 条禁区判定`);
  }
});

test('空枚举：空白 stdout 解析为空清单，不报错', async () => {
  const res = await listWindows(mockRunner(''));
  assert.equal(res.ok, true);
  assert.deepEqual(res.windows, []);
});

test('枚举失败：非 Error 对象诊断回退固定串，windows 为空', async () => {
  const res = await listWindows(mockRunner('', { code: 'EPERM' }));
  assert.equal(res.ok, false);
  assert.match(res.error, /^enum_failed: enumeration failed$/);
  assert.deepEqual(res.windows, []);
});

test('默认 runner 接缝：缺省 runner 即 defaultEnumRunner，且枚举脚本由内部生成（不接受外部脚本）', () => {
  assert.equal(typeof defaultEnumRunner, 'function');
  // 注入 runner 收到的脚本必须来自 worker 内部常量；调用方无法通过参数注入命令。
  let seenScript = '';
  const runner = (script, cb) => { seenScript = script; cb(null, '[]'); };
  return listWindows(runner).then((res) => {
    assert.equal(res.ok, true);
    assert.match(seenScript, /Get-Process/);
    assert.ok(!/Invoke-Expression|iex\b/.test(seenScript), '枚举脚本不得变成任意命令执行');
  });
});
