param([string]$Path)
$r = Get-Content $Path
$run = 0; $fail = 0; $pass = 0
$fails = @()
$verdicts = @()
foreach ($line in $r) {
  if (-not $line.Trim()) { continue }
  $o = $null
  try { $o = $line | ConvertFrom-Json } catch { continue }
  if ($null -eq $o) { continue }
  if ($o.Package -and -not $o.Test) {
    if ($o.Action -in 'pass','fail') { $verdicts += ("{0} {1} {2}s" -f $o.Action, $o.Package, $o.Elapsed) }
    continue
  }
  switch ($o.Action) {
    'run'  { $run++ }
    'pass' { $pass++ }
    'fail' { $fail++; $fails += ("FAIL {0} {1}s" -f $o.Test, $o.Elapsed) }
  }
}
Write-Output "run=$run pass=$pass fail=$fail"
Write-Output '--- fails ---'
$fails | ForEach-Object { Write-Output $_ }
Write-Output '--- verdicts ---'
$verdicts | ForEach-Object { Write-Output $_ }
