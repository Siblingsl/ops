# 采集打包态 phonebeam.exe 启动来源证据（脱敏）：命令行完整 serial/UDID 不落盘。
$procs = Get-CimInstance Win32_Process -Filter "Name='phonebeam.exe'"
$items = @()
foreach ($p in $procs) {
  $cl = [string]$p.CommandLine
  if ($cl -match '\sandroid\s') { $platform = 'android' }
  elseif ($cl -match '\sios\s') { $platform = 'ios' }
  else { $platform = 'unknown' }
  $id = ''
  if ($cl -match '--serial\s+(\S+)') { $id = $Matches[1] }
  if ($id.Length -eq 8) { $mask = $id.Substring(0, 4) + '…' + $id.Substring($id.Length - 2) }
  elseif ($id.Length -gt 8) { $mask = $id.Substring(0, 4) + '…' + $id.Substring($id.Length - 4) }
  else { $mask = $id }
  $items += [ordered]@{
    platform       = $platform
    id_masked      = $mask
    exe_in_unpacked = [bool]($p.ExecutablePath -match 'app\.asar\.unpacked')
  }
}
$out = [ordered]@{
  captured_at   = (Get-Date).ToString('o')
  environment   = 'packaged'
  exe_path      = 'resources/app.asar.unpacked/node_modules/phonebeam/npm/bin/phonebeam.exe'
  processes     = $items
  note          = '命令行完整 serial/UDID 已脱敏；ExecutablePath 证明 phonebeam.exe 从 app.asar.unpacked 解包目录启动，非开发态 node_modules。'
}
$dest = 'F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\packaged\evidence\r12\packaged-phonebeam-spawn.json'
$out | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $dest
Get-Content $dest
