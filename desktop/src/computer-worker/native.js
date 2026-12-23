'use strict';
// DEV-CU P2-0：Windows 本机执行层（从 computer-worker.js 原样搬出，零行为变更）。
// 内容：窗口枚举 + PowerShell UIA 桥（读树/单控件动作）。
// 隔离说明（27 §11.5.2）：UIA 具备进程级读取能力，不是应用沙箱——服务端逐动作校验
// 所选窗口与范围（agent_computer_grant + 硬禁区双层），worker 只按授权 PID 执行。
// 本文件不碰消息协议，只提供能力函数；协议与 busy 串行化在 index.js。

const { execFile } = require('node:child_process');

const { isHardForbidden } = require('./policy');
const { buildObserveTree, boundsHash, roleFor } = require('./tree');
const {
  newSnapshotId, nextRevision, allocateTreeRefs, qualifyTreeRefs,
  assertTreeSize, countRefs, refsAreUnique, WorkerError,
} = require('./refs');
const {
  resolveWindowStrict, assertIdentityProof, FullPredicate, classifyTree, decideResolution,
} = require('./resolve');
const { scopeDetail } = require('./scope');

const MAX_WINDOW_TITLE_LEN = 120;

/** 默认本机枚举 runner：隔离 worker 内执行只读 PowerShell 枚举脚本（不接受外部句柄/脚本）。 */
function defaultEnumRunner(script, callback) {
  execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 10_000, windowsHide: true, maxBuffer: 512 * 1024 }, callback);
}

/**
 * 枚举可见顶层窗口（PowerShell：有主窗口的进程）。返回脱敏摘要（pid/标题/进程名）。
 * `runner` 仅为无真 GUI 定向测试注入的接缝；生产路径走 defaultEnumRunner，脚本内容不变。
 * 失败与降级：进程调用失败 → enum_failed；输出非 JSON → enum_parse_failed；
 * 两者都回 `windows: []`，不把部分旧清单当成可用枚举结果。
 */
function listWindows(runner) {
  const run = typeof runner === 'function' ? runner : defaultEnumRunner;
  return new Promise((resolve) => {
    const script =
      "Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | " +
      "Select-Object Id,ProcessName,MainWindowTitle | ConvertTo-Json -Compress";
    run(script, (err, stdout) => {
      if (err) {
        const message = err && err.message ? String(err.message).slice(0, 120) : 'enumeration failed';
        resolve({ ok: false, error: 'enum_failed: ' + message, windows: [] });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(stdout || '[]');
      } catch {
        resolve({ ok: false, error: 'enum_parse_failed', windows: [] });
        return;
      }
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const windows = list
        .filter((w) => w && w.Id && w.MainWindowTitle)
        .map((w) => ({
          pid: Number(w.Id),
          process: String(w.ProcessName || '').slice(0, 64),
          title: String(w.MainWindowTitle || '').slice(0, MAX_WINDOW_TITLE_LEN),
          forbidden: isHardForbidden(w.ProcessName) || isHardForbidden(w.MainWindowTitle),
        }));
      resolve({ ok: true, windows });
    });
  });
}

// ---------------------------------------------------------------------------
// DEV-CU P2-5：窗口身份采样与前台复核（§4.9）。
// 标题只在 PowerShell 内参与 sha256，不出进程；返回只有哈希与数字。
// ---------------------------------------------------------------------------

/**
 * 轻量窗口身份采样（不读整棵树）。用于「动作前重算一遍身份」与服务端 handle 核对。
 * 返回 `{ok, pid, hwnd, process_start_time, title_hash, target_handle, bounds, window_bounds_hash}`。
 */
function windowIdentity(pid) {
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$proc = Get-Process -Id ${pid} -ErrorAction Stop
$hwnd = $proc.MainWindowHandle
$start = ''
try { $start = $proc.StartTime.ToUniversalTime().ToString('o') } catch {}
${PS_HASH_FN}
$rawTitle = [string]$proc.MainWindowTitle
$doc = $rawTitle.TrimStart()
# 文档身份摘要：去掉未保存星号/圆点等前缀，避免 IME 输入把标题变脏就误判换文档。
while ($doc.Length -gt 0 -and (($doc[0] -eq [char]42) -or ($doc[0] -eq [char]8226) -or ($doc[0] -eq [char]9679) -or ($doc[0] -eq [char]32))) { $doc = $doc.Substring(1) }
$documentHash = (Hex32 $doc).Substring(0,32)
$title = if ($rawTitle.Length -gt ${MAX_WINDOW_TITLE_LEN}) { $rawTitle.Substring(0, ${MAX_WINDOW_TITLE_LEN}) } else { $rawTitle }
$bx = 0.0; $by = 0.0; $bw = 0.0; $bh = 0.0
$hx = [long]$hwnd
if ($hx -ne 0) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $r = $root.Current.BoundingRectangle
    if (-not [double]::IsNaN($r.X) -and -not [double]::IsInfinity($r.X)) { $bx = [double]$r.X }
    if (-not [double]::IsNaN($r.Y) -and -not [double]::IsInfinity($r.Y)) { $by = [double]$r.Y }
    if (-not [double]::IsNaN($r.Width) -and -not [double]::IsInfinity($r.Width)) { $bw = [double]$r.Width }
    if (-not [double]::IsNaN($r.Height) -and -not [double]::IsInfinity($r.Height)) { $bh = [double]$r.Height }
  } catch {}
}
@{ ok=$true; pid=${pid}; hwnd=$hx; process_start_time=$start; title_hash=(Hex32 $title).Substring(0,32); target_handle=(Hex32 (('' + ${pid}) + [char]0 + $title)).Substring(0,32); document_hash=$documentHash; bounds=@{ x=$bx; y=$by; w=$bw; h=$bh } } | ConvertTo-Json -Compress -Depth 4
`;
  return runPowerShell(script).then((r) => {
    if (!r.ok) return r;
    try {
      const raw = JSON.parse(r.stdout || '{}');
      if (raw.ok !== true) return { ok: false, error: raw.error || 'window_identity_failed' };
      const bounds = raw.bounds || { x: 0, y: 0, w: 0, h: 0 };
      return {
        ok: true,
        pid: Number(raw.pid) || 0,
        hwnd: Number(raw.hwnd) || 0,
        process_start_time: String(raw.process_start_time || ''),
        title_hash: String(raw.title_hash || ''),
        target_handle: String(raw.target_handle || ''),
        document_hash: String(raw.document_hash || ''),
        bounds,
        // 与 refs.js 的 boundsHash 用同一个算法（四舍五入后拼接再 sha256 前 16 位）
        window_bounds_hash: boundsHash(bounds),
      };
    } catch {
      return { ok: false, error: 'uia_parse_failed' };
    }
  });
}

/** 前台窗口（hwnd + 所属 pid）。用于动作前复核与「前台已切走」判定。 */
function foregroundWindow() {
  const script = `
$ErrorActionPreference='Stop'
Add-Type -Namespace OpsScope -Name Native -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint lpdwProcessId);
'@
$h = [OpsScope.Native]::GetForegroundWindow()
$p = 0
if ($h -ne [System.IntPtr]::Zero) { [void][OpsScope.Native]::GetWindowThreadProcessId($h, [ref]$p) }
@{ ok=$true; hwnd=[long]$h; pid=[int]$p } | ConvertTo-Json -Compress
`;
  return runPowerShell(script).then((r) => {
    if (!r.ok) return r;
    try {
      const raw = JSON.parse(r.stdout || '{}');
      if (raw.ok !== true) return { ok: false, error: raw.error || 'foreground_failed' };
      return { ok: true, hwnd: Number(raw.hwnd) || 0, pid: Number(raw.pid) || 0 };
    } catch {
      return { ok: false, error: 'uia_parse_failed' };
    }
  });
}

// ---------------------------------------------------------------------------
// DEV-AI27-17 UIA 桥（W17 第三批）：PowerShell + System.Windows.Automation。
// ---------------------------------------------------------------------------

const UIA_TIMEOUT_MS = 15_000;

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function runPowerShell(script) {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: UIA_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, error: 'uia_failed: ' + String(err.message).slice(0, 120) });
          return;
        }
        resolve({ ok: true, stdout: stdout || '' });
      });
  });
}

/** P2-5：PowerShell 侧的 sha256 十六进制辅助函数（标题只在 PS 内参与哈希，不出进程）。 */
const PS_HASH_FN = `
function Hex32([string]$s) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $h = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($s)) } finally { $sha.Dispose() }
  return ([System.BitConverter]::ToString($h) -replace '-','').ToLower()
}
`;

/**
 * P2-5 步骤 3/4：动作前的前台复核，直接嵌进执行动作的那一次 PS 调用，
 * 避免「先查再动」两次调用之间的窗口切换（TOCTOU）。
 */
function psForegroundGuard(pid, required = true) {
  if (!required) return '';
  return `
Add-Type -Namespace OpsScope -Name Native -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint lpdwProcessId);
'@
$hwnd = $proc.MainWindowHandle
$fg = [OpsScope.Native]::GetForegroundWindow()
$fgPid = 0
if ($fg -ne [System.IntPtr]::Zero) { [void][OpsScope.Native]::GetWindowThreadProcessId($fg, [ref]$fgPid) }
if ($fgPid -ne ${pid}) { Write-Output '{"ok":false,"error":"computer_target_changed","detail":{"kind":"target_changed","reason":["foreground_changed"],"retryable":true}}'; exit }
if ([long]$fg -ne [long]$hwnd) { Write-Output '{"ok":false,"error":"computer_target_changed","detail":{"kind":"target_changed","reason":["hwnd_changed"],"retryable":true}}'; exit }
`;
}

/** 读取 PID 主窗口的原始控件树（RawViewWalker 递归，带三重上限）。P2-4 的再解析复用它。 */
function readRawTree(pid) {
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$proc = Get-Process -Id ${pid} -ErrorAction Stop
$hwnd = $proc.MainWindowHandle
$startTime = ''
try { $startTime = $proc.StartTime.ToUniversalTime().ToString('o') } catch {}
${PS_HASH_FN}
# P2-5 步骤 1/2：标题只在 PS 内参与哈希，不落进 JSON；handle 与 ipc/computer.ts:31 同一公式。
$rawTitle = [string]$proc.MainWindowTitle
$doc = $rawTitle.TrimStart()
while ($doc.Length -gt 0 -and (($doc[0] -eq [char]42) -or ($doc[0] -eq [char]8226) -or ($doc[0] -eq [char]9679) -or ($doc[0] -eq [char]32))) { $doc = $doc.Substring(1) }
$documentHash = (Hex32 $doc).Substring(0,32)
$title = if ($rawTitle.Length -gt ${MAX_WINDOW_TITLE_LEN}) { $rawTitle.Substring(0, ${MAX_WINDOW_TITLE_LEN}) } else { $rawTitle }
$titleHash = (Hex32 $title).Substring(0,32)
$targetHandle = (Hex32 (('' + ${pid}) + [char]0 + $title)).Substring(0,32)
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
# DEV-CU P1-1 步骤 4：四字段强制字符串并裁剪，上限对齐 business-ui-preload.ts:192-195（200/60/500/4000）。
function Clip([string]$s, [int]$n) { if ($null -eq $s) { return '' }; if ($s.Length -gt $n) { return $s.Substring(0,$n) }; return $s }
# P2-1：UIA 的 BoundingRectangle 在虚拟化/屏外元素上可能返回 NaN 或 Infinity，
# ConvertTo-Json 会原样写出 Infinity 导致整段 JSON 非法（实测 W17c 报 uia_parse_failed）。
function SafeNum([double]$v) { if ([double]::IsNaN($v) -or [double]::IsInfinity($v)) { return 0.0 }; return $v }
$MAX_NODES = 200
$MAX_DEPTH = 50
$MAX_SIBLINGS = 10000
$complete = $true
# P2-1 步骤 1：RawViewWalker 逐层遍历，记录 depth/parent，不再 FindAll 平铺。
# 队列元素 parent 指向「已产出节点」的下标；节点自身失效时子节点继承其 parent，避免断链。
$queue = New-Object System.Collections.ArrayList
$null = $queue.Add(@{ el=$root; depth=0; parent=-1 })
$emitted = New-Object System.Collections.ArrayList
$qi = 0
while ($qi -lt $queue.Count) {
  $item = $queue[$qi]
  $qi++
  $el = $item.el
  $roleRaw = ''
  $name = ''; $id = ''; $value = ''
  $enabled = $false; $offscreen = $false
  $bx = 0; $by = 0; $bw = 0; $bh = 0
  $hasValue = $false; $hasInvoke = $false
  # 快照条目可能在枚举期间失效：读不到 ControlType 就不产出该节点（同 P1-1 的空行修复）。
  try {
    $roleRaw = [string]$el.Current.ControlType.ProgrammaticName
    $name = [string]$el.Current.Name
    $id = [string]$el.Current.AutomationId
    $enabled = [bool]$el.Current.IsEnabled
    $offscreen = [bool]$el.Current.IsOffscreen
    $r = $el.Current.BoundingRectangle
    $bx = SafeNum ([double]$r.X); $by = SafeNum ([double]$r.Y)
    $bw = SafeNum ([double]$r.Width); $bh = SafeNum ([double]$r.Height)
  } catch { $roleRaw = '' }
  $ownIndex = -1
  if (-not [string]::IsNullOrEmpty($roleRaw)) {
    $vpObj = $null
    try { $hasValue = [bool]$el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vpObj) } catch { $hasValue = $false }
    if ($hasValue) { try { $value = [string]$vpObj.Current.Value } catch { $value = '' } }
    $ipObj = $null
    try { $hasInvoke = [bool]$el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ipObj) } catch { $hasInvoke = $false }
    $rec = @{
      parent=$item.parent; depth=$item.depth; role_raw=$roleRaw; name=(Clip $name 500); id=(Clip $id 200);
      value=(Clip $value 4000); enabled=$enabled; offscreen=$offscreen;
      bounds=@{ x=$bx; y=$by; w=$bw; h=$bh }; has_value=$hasValue; has_invoke=$hasInvoke;
      children_count=0; stale=$false
    }
    $null = $emitted.Add($rec)
    $ownIndex = $emitted.Count - 1
  }
  $childParent = $item.parent
  if ($ownIndex -ge 0) { $childParent = $ownIndex }
  # 深度上限：还有子节点就置 complete=false，不再深入。
  if ($item.depth -ge $MAX_DEPTH) {
    try { if ($null -ne $walker.GetFirstChild($el)) { $complete = $false } } catch { }
    continue
  }
  $count = 0
  $child = $null
  try { $child = $walker.GetFirstChild($el) } catch { $child = $null }
  while ($null -ne $child) {
    $count++
    if ($count -gt $MAX_SIBLINGS) { $complete = $false; break }
    if ($queue.Count -lt $MAX_NODES) {
      $null = $queue.Add(@{ el=$child; depth=$item.depth+1; parent=$childParent })
    } else { $complete = $false }
    try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
  }
  if ($ownIndex -ge 0) { $emitted[$ownIndex].children_count = $count }
}
$winName = ''
try { $winName = [string]$root.Current.Name } catch {}
@{ ok=$true; window=$winName; pid=${pid}; hwnd=[long]$hwnd; process_start_time=$startTime; title_hash=$titleHash; target_handle=$targetHandle; document_hash=$documentHash; tree_complete=$complete; nodes_observed=$queue.Count; nodes=$emitted } | ConvertTo-Json -Compress -Depth 6
`;
  return runPowerShell(script).then((r) => {
    if (!r.ok) return r;
    try {
      const parsed = JSON.parse(r.stdout || '{}');
      if (parsed.ok !== true) return { ok: false, error: parsed.error || 'uia_failed' };
      return { ok: true, raw: parsed };
    } catch {
      return { ok: false, error: 'uia_parse_failed' };
    }
  });
}

/**
 * 一次观察（不分配 ref）。P2-4 的严格再解析用它重读**同一窗口**；
 * 与 readUIA 的区别只有「不生成 snapshot、不分配 ref」。
 */
function observeOnce(pid) {
  return readRawTree(pid).then((r) => {
    if (!r.ok) return r;
    const built = buildObserveTree(r.raw);
    return {
      ok: true,
      window: r.raw.window,
      tree: built.tree,
      complete: built.complete,
      nodes_observed: built.nodes_observed,
      window_identity: built.window_identity,
      controls: built.controls,
    };
  });
}

/** C01/C03 + P2-2：观察 + 绑定 snapshot + 分配 ref。 */
function readUIA(pid) {
  return observeOnce(pid).then((built) => {
    if (!built.ok) return built;
    // P2-2：一次观察绑定一个 snapshot_id + 单调 revision；ref 在本进程内分配后立即限定。
    const snapshotId = newSnapshotId();
    const revision = nextRevision();
    let allocated;
    try {
      allocated = allocateTreeRefs(built.tree, {
        snapshotId, revision, identity: built.window_identity, complete: built.complete,
      });
      qualifyTreeRefs(allocated.tree, snapshotId);
      assertTreeSize(allocated.tree);
    } catch (e) {
      if (e instanceof WorkerError) return { ok: false, error: e.code, message: e.message };
      throw e;
    }
    // 自检：ref_count 必须与树中 ref_id 数量一致、且两两不同（P2-2 完成判据）。
    if (countRefs(allocated.tree) !== allocated.count || !refsAreUnique(allocated.tree)) {
      return { ok: false, error: 'computer_internal', message: 'ref 分配自检失败' };
    }
    const result = {
      ok: true,
      window: built.window,
      // P2-2 新增
      snapshot_id: snapshotId,
      revision,
      ref_count: allocated.count,
      tree: allocated.tree,
      // P2-1 字段
      complete: built.complete,
      nodes_observed: built.nodes_observed,
      window_identity: built.window_identity,
      // 兼容视图：P1-3 的 preload 集成用例仍按四键平铺校验，P3-7 切树后移除
      controls: built.controls,
    };
    // P2-3：RefMap 以不可枚举属性挂回，供 index.js 存入 RefStore；
    // 不可枚举 → 不进入 postMessage/JSON，不会外泄到 preload 或渲染器。
    Object.defineProperty(result, 'refmap', {
      value: allocated.map, enumerable: false, configurable: true, writable: true,
    });
    return result;
  });
}

/** C05/C06：单控件动作——ValuePattern.SetValue（有 value 时）或 InvokePattern.Invoke。 */
function invokeUIA(pid, automationId, value) {
  const valueBlock = value === null
    ? `try { $ip = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $ip.Invoke(); Write-Output '{"ok":true,"action":"invoke"}' } catch { Write-Output '{"ok":false,"error":"no_invoke_pattern"}' }`
    : `try { $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $vp.SetValue(${psQuote(value)}); Write-Output '{"ok":true,"action":"setvalue"}' } catch { Write-Output '{"ok":false,"error":"no_value_pattern"}' }`;
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$proc = Get-Process -Id ${pid} -ErrorAction Stop
$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
${psForegroundGuard(pid)}
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, ${psQuote(automationId)})
$el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
if (-not $el) { Write-Output '{"ok":false,"error":"control_not_found"}'; exit }
${valueBlock}
`;
  return runPowerShell(script).then((r) => {
    if (!r.ok) return r;
    try { return JSON.parse(r.stdout || '{"ok":false,"error":"empty"}'); }
    catch { return { ok: false, error: 'uia_parse_failed' }; }
  });
}

/**
 * P2-4：严格再解析——用快照里的 RefEntry 当身份谓词，在**同一窗口**的新观察里找唯一活元素。
 * 返回 { ok:true, path } 或 { ok:false, error, message, detail }。
 * 不做动作，动作由 invokeByPath 执行（两步分开，便于先判定再落手）。
 */
function resolveAndObserve(pid, entry, snapshotId, ref) {
  const fail = (e) => ({
    ok: false,
    error: (e && e.code) || 'computer_internal',
    message: (e && e.message) || String(e),
    detail: e && e.detail,
  });
  // C02：目标进程已经退出时，动作前置直接按 stale_ref / window_gone 收敛，
  // 不让 PowerShell 的 Get-Process 报错冒成 computer_internal。
  const processAlive = () => {
    try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
  };
  const windowGoneError = () => {
    const err = new WorkerError('computer_stale_ref', '目标进程已退出，请重新观察');
    err.detail = {
      kind: 'window_identity_changed',
      reason: ['window_gone'],
      retryable: true,
      requires_fresh_snapshot: true,
      ...scopeDetail((entry && entry.window_identity) || {}, {}),
    };
    return err;
  };
  return Promise.resolve()
    // 步骤 7：身份不可证的 ref 在读树前拒绝（无身份字段 / 无 id 且捕获时不唯一）。
    .then(() => assertIdentityProof(entry, snapshotId, ref))
    .then(() => { if (!processAlive()) throw windowGoneError(); })
    .then(() => observeOnce(pid))
    .then((obs) => {
      if (!obs || obs.ok !== true) {
        if (!processAlive()) throw windowGoneError();
        return { ok: false, error: (obs && obs.error) || 'uia_failed' };
      }
      try {
        // 步骤 2：窗口身份严格比对（pid / start_time / hwnd / 文档摘要 / bounds_hash）
        resolveWindowStrict(entry.window_identity || {}, obs.window_identity);
        // 步骤 4/5：身份谓词 + 零/多/未知判定
        const predicate = FullPredicate.ofEntry(entry);
        const classified = classifyTree(obs.tree, predicate);
        const match = decideResolution(
          { ...classified, complete: obs.complete }, entry, snapshotId, ref,
        );
        return { ok: true, path: match.path, node: match.node, window: obs.window };
      } catch (e) {
        return fail(e);
      }
    })
    .catch(fail);
}

/** P2-4：按路径（相对根的下标链）定位元素并执行动作；与旧 AutomationId 分支并行存在。 */
function invokeByPath(pid, path, value) {
  const chain = Array.isArray(path) && path.length ? path.map((n) => Number(n)).join(',') : '';
  const valueBlock = value === null
    ? `try { $ip = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $ip.Invoke(); Write-Output '{"ok":true,"action":"invoke"}' } catch { Write-Output '{"ok":false,"error":"no_invoke_pattern"}' }`
    : `try { $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $vp.SetValue(${psQuote(value)}); Write-Output '{"ok":true,"action":"setvalue"}' } catch { Write-Output '{"ok":false,"error":"no_value_pattern"}' }`;
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$proc = Get-Process -Id ${pid} -ErrorAction Stop
$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
${psForegroundGuard(pid)}
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$el = $root
$path = @(${chain})
foreach ($i in $path) {
  $found = $null
  $next = $null
  try { $next = $walker.GetFirstChild($el) } catch { $next = $null }
  $k = 0
  while ($null -ne $next) {
    if ($k -eq $i) { $found = $next; break }
    $k++
    try { $next = $walker.GetNextSibling($next) } catch { $next = $null }
  }
  if ($null -eq $found) { Write-Output '{"ok":false,"error":"control_not_found"}'; exit }
  $el = $found
}
${valueBlock}
`;
  return runPowerShell(script).then((r) => {
    if (!r.ok) return r;
    try { return JSON.parse(r.stdout || '{"ok":false,"error":"empty"}'); }
    catch { return { ok: false, error: 'uia_parse_failed' }; }
  });
}

// ===========================================================================
// DEV-CU P3-2：语义动作链的 UIA pattern 片段（§4.7）
//
// 一个 rung = 一次独立的 PowerShell 调用。为什么不做成「一次调用跑完整条链」：
//   ① 每个 rung 都要重新过一次前台复核（psForegroundGuard），否则两次 rung 之间的
//      窗口切换就绕过了 TOCTOU 防护；
//   ② executeChain 的 detail.steps 要逐 rung 记录 outcome，分次调用才对得上。
//
// 标签用 §4.7 的英文常量，与 actions.js 的 CHAIN_SPEC 逐字一致（单测两边互比）。
// `switch` 的分支是**写死的常量**，label 只是选分支的键；不存在「用调用方字符串拼命令名」。
// ===========================================================================

/** §4.7 出现过的全部 pattern 标签（只读；新增 rung 必须同时改这里与 CHAIN_SPEC）。 */
const PATTERN_LABELS = Object.freeze([
  'UIInvokePattern.Invoke',
  'UILegacyIAccessiblePattern.DoDefaultAction',
  'UIValuePattern.SetValue',
  'UIRangeValuePattern.SetValue',
  'UITogglePattern.Toggle',
  'UIExpandCollapsePattern.Expand',
  'UIExpandCollapsePattern.Collapse',
  'UISelectionItemPattern.Select',
  'UIScrollPattern.Scroll',
  'UIScrollItemPattern.ScrollIntoView',
  'AncestorScrollPattern.Scroll',
  'UIAutomationElement.SetFocus',
]);

/** 三个脚本共用的前置：进程 → 主窗口 → 前台复核 → 按路径下钻。 */
function psPathPrelude(pid, path, requireForeground = true) {
  const chain = Array.isArray(path) && path.length ? path.map((n) => Number(n)).join(',') : '';
  return `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$proc = Get-Process -Id ${pid} -ErrorAction Stop
$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
${psForegroundGuard(pid, requireForeground)}
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$el = $root
$path = @(${chain})
foreach ($i in $path) {
  $found = $null
  $next = $null
  try { $next = $walker.GetFirstChild($el) } catch { $next = $null }
  $k = 0
  while ($null -ne $next) {
    if ($k -eq $i) { $found = $next; break }
    $k++
    try { $next = $walker.GetNextSibling($next) } catch { $next = $null }
  }
  if ($null -eq $found) { Write-Output '{"ok":false,"error":"control_not_found"}'; exit }
  $el = $found
}
`;
}

function psJson(script) {
  return runPowerShell(script).then((r) => {
    if (!r.ok) return r;
    try { return JSON.parse(r.stdout || '{"ok":false,"error":"empty"}'); }
    catch { return { ok: false, error: 'uia_parse_failed' }; }
  });
}

/**
 * 探一次元素能力（对应 §P3-2 步骤 2 的 `InvokeAvailable` / 非空 `LegacyDefaultAction`）。
 * 返回 `{ok, features}`。这是「先判再动」的那一半：拿到 features 后用 actions.js 的
 * `chainFor(action, features)` 裁剪掉注定 absent 的 rung，省掉一次必然失败的投递。
 */
function probePatternFeatures(pid, path, requireForeground = true) {
  const script = `${psPathPrelude(pid, path, requireForeground)}
$f = @{}
function Prop([object]$e, [object]$p) {
  try { return [bool]$e.GetCurrentPropertyValue($p) } catch { return $false }
}
$f.invoke_available = Prop $el ([System.Windows.Automation.AutomationElement]::IsInvokePatternAvailableProperty)
# 注意：AutomationElement 上**没有** IsLegacyIAccessiblePatternAvailableProperty
# （实测取到 NULL）；而且 .NET 的托管 UIA 包装里**根本没有 LegacyIAccessiblePattern 类型**。
# 所以这一项在本平台恒为 false，click 的第二级回退会被 chainFor 剪掉。
# 链定义保留（与上游 COM 实现对齐），等宿主换到能拿到该 pattern 的运行时再评估启用。
$f.legacy_default_action = $false
try {
  $lp = $el.GetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern)
  $f.legacy_default_action = -not [string]::IsNullOrEmpty([string]$lp.Current.DefaultAction)
} catch {}
$f.value_writable = $false
try {
  if (Prop $el ([System.Windows.Automation.AutomationElement]::IsValuePatternAvailableProperty)) {
    $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $f.value_writable = -not [bool]$vp.Current.IsReadOnly
  }
} catch {}
$f.range_numeric = $false
try {
  if (Prop $el ([System.Windows.Automation.AutomationElement]::IsRangeValuePatternAvailableProperty)) {
    $rp = $el.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
    $f.range_numeric = -not [bool]$rp.Current.IsReadOnly
  }
} catch {}
$f.toggle_available = Prop $el ([System.Windows.Automation.AutomationElement]::IsTogglePatternAvailableProperty)
$f.expand_collapse_available = Prop $el ([System.Windows.Automation.AutomationElement]::IsExpandCollapsePatternAvailableProperty)
$f.selection_item_available = Prop $el ([System.Windows.Automation.AutomationElement]::IsSelectionItemPatternAvailableProperty)
$f.scroll_available = Prop $el ([System.Windows.Automation.AutomationElement]::IsScrollPatternAvailableProperty)
$f.scroll_item_available = Prop $el ([System.Windows.Automation.AutomationElement]::IsScrollItemPatternAvailableProperty)
# 祖先 scroll ladder 的可用性：向上最多找 12 层，有 ScrollPattern 即算可用
$f.ancestor_scroll_available = $false
try {
  $cur = $el
  for ($i = 0; $i -lt 12; $i++) {
    $cur = $walker.GetParent($cur)
    if ($null -eq $cur) { break }
    try { $null = $cur.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern); $f.ancestor_scroll_available = $true; break } catch {}
  }
} catch {}
@{ ok = $true; features = $f } | ConvertTo-Json -Compress -Depth 4
`;
  return psJson(script).then((r) => (r && r.ok === true && r.features
    ? { ok: true, features: r.features }
    // 失败要保留 message/detail：psPathPrelude 里的前台守卫会给出
    // {error:'computer_target_changed', detail:{kind,reason,retryable}}，
    // 只传 error 会让上层失去 §4.2 要求的 reason（P2-5 实测 detail 变 undefined）。
    : {
      ok: false,
      error: (r && r.error) || 'feature_probe_failed',
      message: (r && r.message) || '',
      detail: r && r.detail,
    }));
}

/**
 * 执行单个 rung。返回
 *   `{ok:true, label, satisfied:true}`  已满足目标态（AlreadyInState，无副作用）
 *   `{ok:true, label}`                  已投递（是否生效由 P3-3 的读回确认）
 *   `{ok:false, label, error, hresult}` 失败 → 由 classifyHresult 归类
 * `action` 只用于「已满足态」判定（check/uncheck/expand/collapse/select），
 * 因为同一个 Toggle rung 在 check 与 uncheck 下的目标态是相反的：
 * 对已勾选的复选框再跑 Toggle 会把它取消——那不是幂等，是错误。
 */
function psPatternScript(pid, path, label, action, value) {
  const text = value === undefined || value === null ? '' : String(value);
  return `${psPathPrelude(pid, path, String(action || '') !== 'set_focus')}
$label = ${psQuote(label)}
$action = ${psQuote(String(action || ''))}
$text = ${psQuote(text)}
$want = ''
$satisfied = $false
try {
  switch ($label) {
    'UIInvokePattern.Invoke' {
      $p = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
      $p.Invoke()
    }
    'UILegacyIAccessiblePattern.DoDefaultAction' {
      $p = $el.GetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern)
      $p.DoDefaultAction()
    }
    'UIValuePattern.SetValue' {
      $p = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      $p.SetValue($text)
    }
    'UIRangeValuePattern.SetValue' {
      $d = 0.0
      if (-not [double]::TryParse($text, [ref]$d)) { throw 'value is not numeric' }
      $p = $el.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
      $p.SetValue($d)
    }
    'UITogglePattern.Toggle' {
      $p = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
      $state = $p.Current.ToggleState
      if ($action -eq 'check' -and $state -eq [System.Windows.Automation.ToggleState]::On) { $satisfied = $true; break }
      if ($action -eq 'uncheck' -and $state -eq [System.Windows.Automation.ToggleState]::Off) { $satisfied = $true; break }
      $p.Toggle()
    }
    'UIExpandCollapsePattern.Expand' {
      $p = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
      if ($p.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Expanded) { $satisfied = $true; break }
      $p.Expand()
    }
    'UIExpandCollapsePattern.Collapse' {
      $p = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
      if ($p.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) { $satisfied = $true; break }
      $p.Collapse()
    }
    'UISelectionItemPattern.Select' {
      $p = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
      if ([bool]$p.Current.IsSelected) { $satisfied = $true; break }
      $p.Select()
    }
    'UIScrollPattern.Scroll' {
      $p = $el.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
      $p.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, [System.Windows.Automation.ScrollAmount]::LargeIncrement)
    }
    'UIScrollItemPattern.ScrollIntoView' {
      $p = $el.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern)
      $p.ScrollIntoView()
    }
    'AncestorScrollPattern.Scroll' {
      $p = $null
      $cur = $el
      for ($i = 0; $i -lt 12; $i++) {
        $cur = $walker.GetParent($cur)
        if ($null -eq $cur) { break }
        try { $p = $cur.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern); break } catch { $p = $null }
      }
      if ($null -eq $p) { throw 'no ancestor with ScrollPattern' }
      $p.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, [System.Windows.Automation.ScrollAmount]::LargeIncrement)
    }
    'UIAutomationElement.SetFocus' {
      $el.SetFocus()
    }
    default { throw 'unreachable label' }
  }
  @{ ok = $true; label = $label; satisfied = $satisfied } | ConvertTo-Json -Compress
} catch {
  $hr = 0
  try { $hr = [int64]$_.Exception.HResult } catch { $hr = 0 }
  @{ ok = $false; label = $label; error = [string]$_.Exception.Message; hresult = $hr } | ConvertTo-Json -Compress
}
`;
}

function invokePatternByPath(pid, path, label, action, value) {
  if (PATTERN_LABELS.indexOf(label) < 0) {
    return Promise.resolve({ ok: false, label, error: 'unknown_pattern_label', hresult: null });
  }
  return psJson(psPatternScript(pid, path, label, action, value)).then((r) => {
    if (r && r.ok === true) {
      return { ok: true, label: r.label || label, satisfied: r.satisfied === true };
    }
    return {
      ok: false,
      label,
      error: (r && r.error) || 'uia_failed',
      hresult: r && r.hresult !== undefined ? r.hresult : null,
    };
  });
}

/**
 * 读单个元素的当前状态（§P3-3 步骤 2/4 的 state 载体，只读、无副作用）。
 *
 * 返回 `{ok:true, state, states_complete}`：
 *   `state`          `{role, states, value, enabled, hidden, offscreen, checked, expanded,
 *                     secure, focused, selected, value_writable}`
 *   `states_complete` 本轮全部状态属性都读成功；任一属性抛错 → false
 *
 * 与 §4.8 判定侧的三个口径对应：
 *   ① 读不到 value ≠ value 为空。没有 ValuePattern / RangeValuePattern 时 value 为 `null`，
 *      判定侧落「证据不足」，绝不能当成 `false`（那会把正常元素判成动作失败）。
 *   ② checked / expanded 是三态。ToggleState::Indeterminate、ExpandCollapseState::PartiallyExpanded
 *      与 LeafNode 都保持 `null`；LeafNode 尤其重要：叶子节点上 expand/collapse 的
 *      postcondition 本来就无从判定。
 *   ③ states 里只在**读到**时才追加对应项（如 offscreen 读失败时既不记 visible 也不记 offscreen），
 *      避免用「缺省」冒充「已观测」。
 */
function psStateScript(pid, path) {
  return `${psPathPrelude(pid, path)}
$complete = $true
$role = 'unknown'
try { $role = [string]$el.Current.ControlType.ProgrammaticName } catch { $complete = $false }

$enabled = $null
try { $enabled = [bool]$el.Current.IsEnabled } catch { $complete = $false }

$offscreen = $null
try { $offscreen = [bool]$el.Current.IsOffscreen } catch { $complete = $false }

$secure = $false
try { $secure = [bool]$el.Current.IsPassword } catch { $complete = $false }

$focused = $false
try { $focused = [bool]$el.Current.HasKeyboardFocus } catch { $complete = $false }

$value = $null
$valueKnown = $false
$valueWritable = $false
try {
  $vpAvail = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsValuePatternAvailableProperty)
  if ($vpAvail) {
    $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $value = [string]$vp.Current.Value
    $valueWritable = -not [bool]$vp.Current.IsReadOnly
    $valueKnown = $true
  }
} catch { $complete = $false }

# 只有 RangeValuePattern 的数值控件（部分 slider / spinbox）也要能读出值。
# 用 InvariantCulture 序列化，避免区域设置把小数点写成逗号。
if (-not $valueKnown) {
  try {
    $rpAvail = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsRangeValuePatternAvailableProperty)
    if ($rpAvail) {
      $rp = $el.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
      $value = ([double]$rp.Current.Value).ToString([System.Globalization.CultureInfo]::InvariantCulture)
      $valueWritable = -not [bool]$rp.Current.IsReadOnly
      $valueKnown = $true
    }
  } catch { $complete = $false }
}

# 三态：Indeterminate 保持 $null（证据不足），不折成 false。
$toggleAvail = $false
$checked = $null
try {
  $toggleAvail = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsTogglePatternAvailableProperty)
  if ($toggleAvail) {
    $tp = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    $ts = $tp.Current.ToggleState
    if ($ts -eq [System.Windows.Automation.ToggleState]::On) { $checked = $true }
    elseif ($ts -eq [System.Windows.Automation.ToggleState]::Off) { $checked = $false }
  }
} catch { $complete = $false }

# 三态：PartiallyExpanded / LeafNode 保持 $null。
$expandAvail = $false
$expanded = $null
try {
  $expandAvail = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsExpandCollapsePatternAvailableProperty)
  if ($expandAvail) {
    $ep = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
    $es = $ep.Current.ExpandCollapseState
    if ($es -eq [System.Windows.Automation.ExpandCollapseState]::Expanded) { $expanded = $true }
    elseif ($es -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) { $expanded = $false }
  }
} catch { $complete = $false }

$selected = $false
try {
  if ([bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsSelectionItemPatternAvailableProperty)) {
    $sp = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
    $selected = [bool]$sp.Current.IsSelected
  }
} catch { $complete = $false }

$states = @()
if ($enabled -eq $true) { $states += 'enabled' }
if ($enabled -eq $false) { $states += 'disabled' }
if ($offscreen -eq $false) { $states += 'visible' }
if ($offscreen -eq $true) { $states += 'offscreen' }
if ($checked -eq $true) { $states += 'checked' }
if ($checked -eq $false) { $states += 'unchecked' }
if ($toggleAvail -and $null -eq $checked) { $states += 'indeterminate' }
if ($expanded -eq $true) { $states += 'expanded' }
if ($expanded -eq $false) { $states += 'collapsed' }
if ($secure -eq $true) { $states += 'secure' }
if ($focused -eq $true) { $states += 'focused' }
if ($selected -eq $true) { $states += 'selected' }

@{ ok = $true; states_complete = $complete; state = @{
    role = $role
    states = $states
    value = $value
    enabled = $enabled
    hidden = $offscreen
    offscreen = $offscreen
    checked = $checked
    expanded = $expanded
    secure = $secure
    focused = $focused
    selected = $selected
    value_writable = $valueWritable
  } } | ConvertTo-Json -Compress -Depth 4
`;
}

/** `psStateScript` 的执行包装：解析 JSON 并把状态记录归一成判定侧的形状。 */
function readStateByPath(pid, path) {
  return psJson(psStateScript(pid, path)).then((r) => {
    if (!r || r.ok !== true || !r.state) {
      return { ok: false, error: (r && r.error) || 'state_read_failed' };
    }
    return {
      ok: true,
      state: normalizeStateRecord(r.state),
      states_complete: r.states_complete === true,
    };
  });
}

/** ConvertTo-Json 对单元素数组 / null 的类型会漂移，这里统一成判定侧能吃的形状。 */
function normalizeStateRecord(raw) {
  const boolOrNull = (v) => (typeof v === 'boolean' ? v : null);
  let states = [];
  if (Array.isArray(raw.states)) states = raw.states.map((s) => String(s));
  else if (raw.states !== undefined && raw.states !== null) states = [String(raw.states)];
  return {
    role: roleFor(raw.role),
    states,
    value: raw.value === undefined || raw.value === null ? null : String(raw.value),
    enabled: boolOrNull(raw.enabled),
    hidden: boolOrNull(raw.hidden),
    offscreen: boolOrNull(raw.offscreen),
    checked: boolOrNull(raw.checked),
    expanded: boolOrNull(raw.expanded),
    secure: raw.secure === true,
    focused: raw.focused === true,
    selected: raw.selected === true,
    value_writable: raw.value_writable === true,
  };
}

/**
 * 跑一条完整的语义动作链（§P3-2 步骤 8）。
 * 流程：探能力 → `chainFor(action, features)` 剪枝 → `executeChain` 逐 rung 执行。
 *
 * 这里对 actions.js 用**惰性 require**：actions.js 在模块顶层 require 本文件拿 `psQuote`，
 * 顶层互引会拿到半初始化的 exports（psQuote → undefined）。只有调用期才安全。
 */
async function executeActionChain(pid, path, action, value, wait) {
  const { chainFor, executeChain } = require('./actions');
  const probed = await probePatternFeatures(pid, path, action !== 'set_focus');
  if (!probed.ok) {
    // 前置探测可能是前台守卫失败：把 detail 原样带回，别在这里丢掉 reason。
    return {
      ok: false,
      error: probed.error || 'feature_probe_failed',
      message: probed.message || '',
      detail: probed.detail,
    };
  }
  const rungs = chainFor(action, probed.features);
  if (!rungs.length) {
    return {
      ok: false,
      error: 'computer_action_not_supported',
      message: `该元素不具备 ${action} 所需的任何 pattern`,
      detail: { features: probed.features },
    };
  }
  try {
    const result = await executeChain(rungs, {
      run: (rung) => invokePatternByPath(pid, path, rung.label, action, value),
    });
    // P3-5：动作投递后可选等待 UI 稳定（§P3-5）。wait 是纯读轮询，不产生任何动作；
    // 超时/失败按 wait.js 的错误上抛，由 index.js 的统一出口收敛。
    const { normalizeWaitInput, pollSelector } = require('./wait');
    const waitPlan = normalizeWaitInput(wait);
    if (waitPlan) {
      const waitResult = await pollSelector({
        selector: waitPlan.selector,
        timeoutMs: waitPlan.timeout_ms,
        // 观察范围固定原窗口（§4.9 pinned scope）：observeOnce 只按 pid 读主窗口树，
        // 不跟随焦点；命中判定用 role 精确 + name 子串。
        observe: async (parsed) => {
          const obs = await observeOnce(pid);
          if (!obs.ok) {
            const raw = String((obs && obs.error) || '');
            // native 的诊断文本 → 分类错误码（与 observe.js treeErrorCode 同口径）
            const code = /^uia_failed/.test(raw) ? 'computer_app_unresponsive'
              : (/^uia_parse_failed$/.test(raw) ? 'computer_internal' : 'computer_target_changed');
            // 窗口/进程不在 → gone 终止；其余按临时/非临时处理
            if (raw.includes('process') || code === 'computer_target_changed') {
              return { ok: false, gone: true, process_state: 'exited', error_code: code, retryable: false };
            }
            return { ok: false, error_code: code, retryable: code === 'computer_app_unresponsive' };
          }
          let hit = null;
          (function walk(n) {
            if (hit) return;
            if (String(n.role || '') === parsed.role
              && (!parsed.has_text || String(n.name || '').indexOf(parsed.has_text) >= 0)) {
              hit = n;
              return;
            }
            for (const c of n.children || []) walk(c);
          })(obs.tree);
          return hit ? { ok: true, node: hit, complete: obs.complete === true } : { ok: true, complete: obs.complete === true };
        },
        diagnose: async () => {
          const obs = await observeOnce(pid);
          return obs.ok ? { nodes: obs.nodes_observed, complete: obs.complete === true } : { error: String(obs.error || 'diagnose_failed') };
        },
      });
      return { ...result, action, features: probed.features, wait: waitResult };
    }
    return { ...result, action, features: probed.features };
  } catch (e) {
    return {
      ok: false,
      error: (e && e.code) || 'computer_action_failed',
      message: (e && e.message) || String(e),
      detail: e && e.detail,
    };
  }
}

module.exports = {
  listWindows, defaultEnumRunner, windowIdentity, foregroundWindow,
  readRawTree, observeOnce, readUIA, invokeUIA, invokeByPath, resolveAndObserve,
  PATTERN_LABELS, probePatternFeatures, psPatternScript, invokePatternByPath, executeActionChain,
  readStateByPath, psStateScript, normalizeStateRecord,
  runPowerShell, psQuote, UIA_TIMEOUT_MS,
};
