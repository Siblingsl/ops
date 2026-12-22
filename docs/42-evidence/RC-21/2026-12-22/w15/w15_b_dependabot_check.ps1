# W15-B Dependabot 计数复核只读脚本（F-05，2026-12-22）
# 用途：复现 docs/28 §8.8 的 open/fixed/dismissed/auto_dismissed 计数、按包分组与撤回告警探测。
# 约束：只读 GitHub API；不读取/打印 token；不修改任何依赖、锁文件或工作流。
# 前置：gh 2.102.0 已登录（repo scope）；仓库 Siblingsl/ops，默认分支 main。

$ErrorActionPreference = 'Continue'
$repo = 'Siblingsl/ops'
$outDir = Split-Path -Parent $MyInvocation.MyCommand.Path

foreach ($state in 'open', 'fixed', 'dismissed', 'auto_dismissed') {
    $count = gh api "repos/$repo/dependabot/alerts?state=$state&per_page=100" --jq 'length' 2>&1
    "state=$state count=$count"
}

# 导出 fixed 告警明细（TSV，便于分组核对）
$jq = '.[] | [.number,.dependency.package.ecosystem,.dependency.package.name,.dependency.manifest_path,.security_advisory.severity,.fixed_at,.security_advisory.ghsa_id] | @tsv'
$tsv = Join-Path $outDir 'dependabot-fixed.tsv'
gh api "repos/$repo/dependabot/alerts?state=fixed&per_page=100" --jq $jq | Out-File -Encoding utf8 $tsv

$rows = Import-Csv $tsv -Delimiter "`t" -Header n,ecosystem,package,manifest,severity,fixed_at,ghsa
"fixed rows=$($rows.Count)"
'--- by package:'
$rows | Group-Object package | Sort-Object Count -Descending | ForEach-Object { "$($_.Count)`t$($_.Name)" }
'--- by ecosystem:'
$rows | Group-Object ecosystem | ForEach-Object { "$($_.Name)=$($_.Count)" }

# 探测编号缺口（1..最大编号），410 = GitHub 已撤回该 advisory
$present = $rows | ForEach-Object { [int]$_.n }
$max = ($present | Measure-Object -Maximum).Maximum
$missing = 1..$max | Where-Object { $present -notcontains $_ }
"missing numbers in 1..${max}: $($missing -join ', ')"
foreach ($n in $missing) {
    $r = gh api "repos/$repo/dependabot/alerts/$n" 2>&1
    "#$n exit=$LASTEXITCODE :: $($r -join ' | ')"
}
