# W16-A01 端到端取证驱动：隔离本地 OPS（dev=false）真实公开 RSS fetch→parse→入库→展示。
# 仅使用隔离库 ops_w16_a01 与一次性本地账号；不使用真实外部账号，不修改生产默认开关。
$ErrorActionPreference = 'Stop'
$base = 'http://127.0.0.1:18067/api/v1'
$out  = 'F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\a01'
$sess = $null

function Save-Step($name, $resp) {
    $body = $null
    try { $body = $resp.Content } catch {}
    [pscustomobject]@{
        step        = $name
        status      = [int]$resp.StatusCode
        elapsed_ms  = [math]::Round(($resp.Headers['X-Request-Duration'] -as [double]), 1)
        content_type= [string]$resp.Headers['Content-Type']
        body        = $body
    } | ConvertTo-Json -Depth 12 | Set-Content -Encoding UTF8 (Join-Path $out "$name.json")
    "{0} -> HTTP {1}" -f $name, [int]$resp.StatusCode
}

# 1. healthz
$h = Invoke-WebRequest -Uri "$base/healthz" -SessionVariable sess -UseBasicParsing
Save-Step '01-healthz' $h

# 2. login（一次性本地账号）
$login = @{ username = 'w16admin'; password = 'w16a01-throwaway-2026' } | ConvertTo-Json
$r = Invoke-WebRequest -Uri "$base/auth/login" -Method POST -Body $login -ContentType 'application/json' -WebSession $sess -UseBasicParsing
Save-Step '02-login' $r

# 3. me（取 csrf_token 与身份）
$me = Invoke-WebRequest -Uri "$base/auth/me" -WebSession $sess -UseBasicParsing
Save-Step '03-me' $me
$csrf = ($me.Content | ConvertFrom-Json).csrf_token
if (-not $csrf) { throw '未取到 csrf_token' }

$headers = @{ 'X-CSRF-Token' = $csrf }

# 4. 开启全站采集（标准档）；不改动任何生产默认开关，仅本隔离实例 DB 设置
$cfg = @{
    mode           = 'allow'
    level          = 'standard'
    limits         = @{ interval_min = 60; max_items = 20; daily_requests = 300; fail_limit = 3; pause_hours = 6 }
    summary_fetch  = $false
    retention_days = 14
} | ConvertTo-Json -Depth 6
$r = Invoke-WebRequest -Uri "$base/admin/crawl" -Method PUT -Body $cfg -ContentType 'application/json' -WebSession $sess -Headers $headers -UseBasicParsing
Save-Step '04-admin-crawl' $r

# 5. 采集来源（添加前快照）
$r = Invoke-WebRequest -Uri "$base/hot-sources" -WebSession $sess -UseBasicParsing
Save-Step '05-hot-sources-before' $r

# 6. 注册一条真实公开 RSS（少数派官方 RSS；本机直连可达）并选中
$src = @{
    sources = @('rss:sspai-w16')
    rss     = @(@{ key = 'rss:sspai-w16'; name = '少数派'; url = 'https://sspai.com/feed' })
} | ConvertTo-Json -Depth 6
$r = Invoke-WebRequest -Uri "$base/hot-sources" -Method PUT -Body $src -ContentType 'application/json' -WebSession $sess -Headers $headers -UseBasicParsing
Save-Step '06-put-hot-sources' $r

# 7. 试采：真实 fetch → 解析 → 落库（产品 /admin/crawl/sources/{key}/test 链路）
$r = Invoke-WebRequest -Uri "$base/admin/crawl/sources/rss:sspai-w16/test" -Method POST -WebSession $sess -Headers $headers -UseBasicParsing
Save-Step '07-test-fetch' $r

# 7b. 第二条真实公开 RSS（爱范儿；本机直连可达，较大 feed）并试采
$src2 = @{
    sources = @('rss:sspai-w16', 'rss:ifanr-w16')
    rss     = @(@{ key = 'rss:ifanr-w16'; name = '爱范儿'; url = 'https://www.ifanr.com/feed' })
} | ConvertTo-Json -Depth 6
$r = Invoke-WebRequest -Uri "$base/hot-sources" -Method PUT -Body $src2 -ContentType 'application/json' -WebSession $sess -Headers $headers -UseBasicParsing
Save-Step '11-put-ifanr' $r
$r = Invoke-WebRequest -Uri "$base/admin/crawl/sources/rss:ifanr-w16/test" -Method POST -WebSession $sess -Headers $headers -UseBasicParsing
Save-Step '12-test-ifanr' $r

# 8. 展示接口：热点条目列表
$r = Invoke-WebRequest -Uri "$base/hot-items" -WebSession $sess -UseBasicParsing
Save-Step '08-hot-items' $r

# 9. 采集运行记录（crawl_run）
$r = Invoke-WebRequest -Uri "$base/admin/crawl/runs" -WebSession $sess -UseBasicParsing
Save-Step '09-crawl-runs' $r

# 10. 采集来源（添加后快照）
$r = Invoke-WebRequest -Uri "$base/hot-sources" -WebSession $sess -UseBasicParsing
Save-Step '10-hot-sources-after' $r

'DONE'
