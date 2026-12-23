# W16 本地验证栈启动器（仅本机隔离环境；密钥不入库、不写日志）。
$env:OPS_DEV = '1'
$env:OPS_DATABASE_URL = 'postgres://ops:ops_dev_password@127.0.0.1:15440/ops?sslmode=disable'
$env:OPS_LISTEN = ':18068'
$env:OPS_DATA_DIR = 'F:\code\project\OPS\server\data'
$env:OPS_MOCK_LISTEN = '127.0.0.1:8091'
# 本地开发口令由启动进程环境变量 OPS_SYSTEM_ADMIN_PASSWORD 注入；本文件不落明文口令。
if (-not $env:OPS_SYSTEM_ADMIN_PASSWORD) { $env:OPS_SYSTEM_ADMIN_PASSWORD = '' }
$env:OPS_AGENT_WORKBENCH_FEATURES = 'content_conversion'
$env:NO_PROXY = '127.0.0.1,localhost,::1'
& 'F:\code\project\OPS\server\bin\ops.exe' serve
