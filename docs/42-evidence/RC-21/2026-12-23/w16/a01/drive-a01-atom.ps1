# W16-A01 补充：Atom 源（阮一峰）经产品链路 fetch→parse→入库→展示。
$ErrorActionPreference = 'Stop'
$base = 'http://127.0.0.1:18067/api/v1'
$out  = 'F:\code\project\OPS\docs\42-evidence\RC-21\2026-12-23\w16\a01'
$sess = $null

function Save-Step($name, $resp) {
    [pscustomobject]@{
        step         = $name
        status       = [int]$resp.StatusCode
        content_type = [string]$resp.Headers['Content-Type']
        body         = try { $resp.Content } catch {}
    } | ConvertTo-Json -Depth 12 | Set-Content -Encoding UTF8 (Join-Path $out "$name.json")
    "{0} -> HTTP {1}" -f $name, [int]$resp.StatusCode
}

$login = @{ username = 'w16admin'; password = 'w16a01-throwaway-2026' } | ConvertTo-Json
Invoke-WebRequest -Uri "$base/auth/login" -Method POST -Body $login -ContentType 'application/json' -SessionVariable sess -UseBasicParsing | Out-Null
$me = Invoke-WebRequest -Uri "$base/auth/me" -WebSession $sess -UseBasicParsing
$csrf = ($me.Content | ConvertFrom-Json).csrf_token
$headers = @{ 'X-CSRF-Token' = $csrf }

# 注册 Atom 源并保留既有两条 RSS 选中
$src = @{
    sources = @('rss:sspai-w16', 'rss:ifanr-w16', 'rss:ruan-w16')
    rss     = @(@{ key = 'rss:ruan-w16'; name = '阮一峰的网络日志'; url = 'https://www.ruanyifeng.com/blog/atom.xml' })
} | ConvertTo-Json -Depth 6
$r = Invoke-WebRequest -Uri "$base/hot-sources" -Method PUT -Body $src -ContentType 'application/json' -WebSession $sess -Headers $headers -UseBasicParsing
Save-Step '13-put-ruan' $r

# 试采 Atom 源
$r = Invoke-WebRequest -Uri "$base/admin/crawl/sources/rss:ruan-w16/test" -Method POST -WebSession $sess -Headers $headers -UseBasicParsing
Save-Step '14-test-ruan' $r

# 刷新运行记录与展示列表
$r = Invoke-WebRequest -Uri "$base/admin/crawl/runs" -WebSession $sess -UseBasicParsing
Save-Step '15-crawl-runs-atom' $r
$r = Invoke-WebRequest -Uri "$base/hot-items" -WebSession $sess -UseBasicParsing
Save-Step '16-hot-items-atom' $r

'DONE'
