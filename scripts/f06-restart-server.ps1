# F-06 断服自愈演练：以后台隐藏窗口拉起隔离 dev 服务端。
# 环境变量（隔离库连接、本地 dev 密码、监听/模拟端口）由调用方进程通过环境变量传入，
# 本脚本不硬编码任何密钥；不修改生产配置与开关。仅本机基线使用。
$ErrorActionPreference = 'Stop'
$binary = Join-Path $PSScriptRoot '..\server\bin\f06-ops.exe'
Start-Process -FilePath $binary -ArgumentList 'serve' -WindowStyle Hidden
