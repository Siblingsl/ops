<#
.SYNOPSIS
  F-04 / UF-04-1 迁移与数据兼容演练（00145–00157，含 D-05 00157_video_slice_list）可复跑入口。

.DESCRIPTION
  在隔离临时库（ops_tt_*，测试结束自动 DROP，不触碰既有库）上执行：
    1. 空库全量 Up 到最新版本，记录耗时与版本号；二次 Up 验证幂等；
    2. 停在 00144 的旧库写入代表性旧表行，升级到最新版本，校验旧数据不丢失；
    3. 逐迁移「带数据 Down 拒绝 / 空表 Down 允许 / 再 Up 恢复」矩阵；
    4. CHECK / UNIQUE 约束生效抽查。

  实际执行逻辑在 server/internal/db/f04_migration_drill_test.go（Go + goose，无第三方新增依赖）。
  本脚本只负责环境变量、调用 go test、落证据日志与汇总矩阵。

.PARAMETER KeepLog
  保留上一次日志（默认覆盖 docs/42-evidence/F-04/drill-output.log）。

.EXAMPLE
  pwsh -File scripts/f04-migration-drill/run-drill.ps1
#>

[CmdletBinding()]
param(
    [switch]$KeepLog
)

$ErrorActionPreference = 'Stop'

# 每条命令前刷新 PATH（机器级 PATH + 会话 PATH），保证 go / psql 可用。
$env:PATH = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + $env:PATH

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$serverDir = Join-Path $repoRoot 'server'
$evidenceDir = Join-Path $repoRoot 'docs\42-evidence\F-04'
$logFile = Join-Path $evidenceDir 'drill-output.log'

if (-not (Test-Path $evidenceDir)) {
    New-Item -ItemType Directory -Force $evidenceDir | Out-Null
}
if (-not $KeepLog -and (Test-Path $logFile)) {
    Remove-Item $logFile -Force
}

# 本机 dev PostgreSQL：localhost:5440，user=ops（dev 容器密码见 deploy/docker-compose.dev.yml）。
# 演练库由测试基座按随机后缀创建，测试结束自动 FORCE DROP。
if (-not $env:OPS_TEST_ADMIN_URL) {
    $env:OPS_TEST_ADMIN_URL = 'postgres://ops:ops_dev_password@localhost:5440/ops?sslmode=disable'
}

Write-Host "[F04] repo root: $repoRoot"
Write-Host "[F04] admin db: $($env:OPS_TEST_ADMIN_URL -replace '://[^@]+@', '://***@')"
Write-Host "[F04] evidence log: $logFile"

Push-Location $serverDir
try {
    # -v 输出每条用例与 [F04] 结构化日志；-count=1 关闭缓存。
    & go test ./internal/db -run 'TestF04' -v -count=1 2>&1 |
        Tee-Object -FilePath $logFile
    $code = $LASTEXITCODE
}
finally {
    Pop-Location
}

# 汇总 [F04] 矩阵行，便于报告核对。
$matrix = Select-String -Path $logFile -Pattern '\[F04\] MATRIX' -ErrorAction SilentlyContinue
if ($matrix) {
    Write-Host ''
    Write-Host '[F04] 逐迁移结果矩阵：'
    $matrix | ForEach-Object { Write-Host ('  ' + $_.Line.Trim()) }
}

$fresh = Select-String -Path $logFile -Pattern '\[F04\] FRESH_UP' -ErrorAction SilentlyContinue
$legacy = Select-String -Path $logFile -Pattern '\[F04\] LEGACY_UPGRADE' -ErrorAction SilentlyContinue
$idem = Select-String -Path $logFile -Pattern '\[F04\] IDEMPOTENCY' -ErrorAction SilentlyContinue
$constraints = Select-String -Path $logFile -Pattern '\[F04\] CONSTRAINTS' -ErrorAction SilentlyContinue

foreach ($line in @($fresh) + ($legacy) + ($idem) + ($constraints)) {
    if ($line) { Write-Host ('  ' + $line.Line.Trim()) }
}

if ($code -ne 0) {
    Write-Host "[F04] 演练失败：go test 退出码 $code，详见 $logFile"
    exit $code
}
Write-Host '[F04] 演练通过。'
