# W23 B-11 hash 兼容切片：定向验证包装脚本。
# 目录锁串行 + 独立 GOCACHE；DB 使用共享 ops_test（TestMain 内部 advisory lock）。
$ErrorActionPreference = 'Continue'
$env:GOCACHE = "$env:TEMP\ops-w23-gocache"
$env:OPS_TEST_ADMIN_URL = 'postgres://ops:ops_dev_password@127.0.0.1:5440/postgres?sslmode=disable'
$env:NO_PROXY = '127.0.0.1,localhost,::1'
$lockPath = "$env:TEMP\ops-w22-app-test.lock"
$logDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location F:\code\project\OPS\server

$lock = [System.IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
try {
    # 1) go build ./...
    Write-Host "== go build ./... =="
    go build ./... 2>&1 | Tee-Object -FilePath "$logDir\go-build-w23-b11-hash.log"
    $buildCode = $LASTEXITCODE
    "EXIT=$buildCode" | Out-File -FilePath "$logDir\go-build-w23-b11-hash.exit"

    # 2) go vet ./internal/app
    Write-Host "== go vet ./internal/app =="
    go vet ./internal/app 2>&1 | Tee-Object -FilePath "$logDir\go-vet-w23-b11-hash.log"
    $vetCode = $LASTEXITCODE
    "EXIT=$vetCode" | Out-File -FilePath "$logDir\go-vet-w23-b11-hash.exit"

    # 3) go test 定向：TestAgentGrant* + TestHC28*
    Write-Host "== go test ./internal/app -run 'TestAgentGrant|TestHC28' =="
    go test ./internal/app -run 'TestAgentGrant|TestHC28' -count=1 -v 2>&1 |
        Tee-Object -FilePath "$logDir\go-test-w23-b11-hash.log"
    $testCode = $LASTEXITCODE
    "EXIT=$testCode" | Out-File -FilePath "$logDir\go-test-w23-b11-hash.exit"

    Write-Host "build=$buildCode vet=$vetCode test=$testCode"
} finally {
    $lock.Close()
}
