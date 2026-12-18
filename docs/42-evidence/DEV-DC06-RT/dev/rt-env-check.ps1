# DEV-DC06-RT 真机验收 · 环境前置核查（只读，不改动业务源码/服务）。
# 用法：在仓库根执行
#   $env:OPS_RT_ADMIN_PASSWORD='<本地超管口令>'
#   pwsh -File docs\42-evidence\DEV-DC06-RT\dev\rt-env-check.ps1
#
# 产出：evidence/env/ 下 env-baseline.json、adb-devices.txt、pnp-apple.txt、model-providers.json、capabilities.json
# 口径：serial/UDID 脱敏；不记录口令；不 kill/重启已运行的后端/Vite。
$ErrorActionPreference = 'Continue'

$repo = Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')
$envDir = Join-Path $repo 'docs\42-evidence\DEV-DC06-RT\evidence\env'
New-Item -ItemType Directory -Force -Path $envDir | Out-Null

function Mask-Id([string]$s) {
  if ([string]::IsNullOrEmpty($s)) { return $s }
  if ($s.Length -le 6) { return $s.Substring(0, 2) + '…' }
  if ($s.Length -eq 8) { return $s.Substring(0, 4) + '…' + $s.Substring($s.Length - 2) }
  return $s.Substring(0, 4) + '…' + $s.Substring($s.Length - 4)
}

# 1) 运行时基线
$adb = 'F:\environment\ToolEnvironment\adb\platform-tools-latest-windows\platform-tools\adb.exe'
$electron = Join-Path $repo 'desktop\node_modules\electron\dist\electron.exe'
$pbPkg = Join-Path $repo 'desktop\node_modules\phonebeam\package.json'
$pbExe = Join-Path $repo 'desktop\node_modules\phonebeam\npm\bin\phonebeam.exe'
$amds = Get-Service -Name 'Apple Mobile Device Service' -ErrorAction SilentlyContinue
$pkg = Get-Content $pbPkg -Raw | ConvertFrom-Json

$electronExists = Test-Path $electron
$pbExists = Test-Path $pbExe
$pbSelfReport = ''
try { $pbSelfReport = (& $pbExe --version 2>&1) -join '' } catch { $pbSelfReport = "exe 调用失败: $($_.Exception.Message)" }
$amdsStatus = if ($amds) { $amds.Status.ToString() } else { 'service not found' }
$pbEnv = if ($env:PHONEBEAM_EXE) { 'SET(非空，需复核是否夹具)' } else { 'empty(未注入)' }

$baseline = [ordered]@{
  checked_at = (Get-Date).ToString('o')
  os = [System.Environment]::OSVersion.VersionString
  node_version = (node --version)
  electron_exe_exists = $electronExists
  electron_exe_bytes = if ($electronExists) { (Get-Item $electron).Length } else { 0 }
  phonebeam_package_version = $pkg.version
  phonebeam_exe_exists = $pbExists
  phonebeam_exe_bytes = if ($pbExists) { (Get-Item $pbExe).Length } else { 0 }
  phonebeam_exe_self_report = $pbSelfReport
  amds_status = $amdsStatus
  env_PHONEBEAM_EXE = $pbEnv
  env_OPS_DESKTOP_DEV_URL = $env:OPS_DESKTOP_DEV_URL
  backend_url = 'http://127.0.0.1:8080'
  vite_url = 'http://localhost:5173'
}
$baseline | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 (Join-Path $envDir 'env-baseline.json')

# 2) adb 原生设备（原始输出仅本机留存；落盘脱敏版）
$adbRaw = ''
try { $adbRaw = & $adb devices -l 2>&1 | Out-String } catch { $adbRaw = "adb 调用失败：$($_.Exception.Message)" }
$adbMasked = ($adbRaw -split "`r?`n" | ForEach-Object {
  if ($_ -match '^([0-9a-fA-F]{8})\s') { $_ -replace '^[0-9a-fA-F]{8}', (Mask-Id $Matches[1]) } else { $_ }
}) -join "`n"
Set-Content -Encoding UTF8 (Join-Path $envDir 'adb-devices.txt') "# adb devices -l（脱敏）`n$adbMasked"

# 3) PnP Apple 设备（在线物理附着佐证；InstanceId 脱敏）
$apple = Get-PnpDevice | Where-Object { $_.FriendlyName -match 'Apple|iPhone' } | ForEach-Object {
  [ordered]@{ status = $_.Status; class = $_.Class; friendly = $_.FriendlyName; instance_id = (Mask-Id $_.InstanceId) }
}
$apple | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 (Join-Path $envDir 'pnp-apple.json')

# 4) 后端模型 provider / 能力（登录态；口令不落地）
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$password = $env:OPS_RT_ADMIN_PASSWORD
if ([string]::IsNullOrEmpty($password)) {
  Write-Warning '未设置 OPS_RT_ADMIN_PASSWORD，跳过 model-providers / capabilities 采集。'
  return
}
try {
  $loginBody = @{ username = 'skyeder'; password = $password } | ConvertTo-Json
  Invoke-RestMethod -Uri 'http://127.0.0.1:8080/api/v1/auth/login' -Method Post -ContentType 'application/json' -Body $loginBody -WebSession $session | Out-Null
  $prov = Invoke-RestMethod -Uri 'http://127.0.0.1:8080/api/v1/model-providers' -WebSession $session
  $prov | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 (Join-Path $envDir 'model-providers.json')
  $cap = Invoke-RestMethod -Uri 'http://127.0.0.1:8080/api/v1/agent/device/capabilities' -WebSession $session
  $cap | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 (Join-Path $envDir 'capabilities.json')
  Write-Host '[env-check] model-providers / capabilities 已写入 evidence/env/'
} catch {
  Write-Warning "后端采集失败：$($_.Exception.Message)"
  @{ error = $_.Exception.Message; at = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $envDir 'model-providers.json')
}
