param([string]$Path)
$r = Get-Content $Path
$cur = $null
foreach ($line in $r) {
  if (-not $line.Trim()) { continue }
  $o = $null
  try { $o = $line | ConvertFrom-Json } catch { continue }
  if ($null -eq $o) { continue }
  if ($o.Action -eq 'run') { $cur = $o.Test }
  if ($o.Action -eq 'fail' -and $o.Test) {
    Write-Output ("===== FAIL {0} =====" -f $o.Test)
  }
  if ($o.Action -eq 'output' -and $cur -and $o.Test -eq $cur) {
    if ($o.Output -match 'FAIL|Error|error|fatal|assert|panic|want|got|=== RUN|\.go:') {
      Write-Output $o.Output.TrimEnd()
    }
  }
}
