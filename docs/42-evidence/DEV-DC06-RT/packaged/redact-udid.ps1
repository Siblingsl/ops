# DEV-DC06-RT 打包态证据截图脱敏：把截图中可见的完整 iOS UDID 文本区域覆盖为背景色。
# 仅做标识匿名化，不改动画面其余内容；不保留未脱敏原图。
# 口径（docs/45 §10.8）：serial/UDID 一律截断，证据截图不得出现完整标识。
Add-Type -AssemblyName System.Drawing

$r12 = 'F:\code\project\OPS\docs\42-evidence\DEV-DC06-RT\packaged\evidence\r12'

function Redact-File($file, $rects, $bg) {
  $path = Join-Path $r12 $file
  if (-not (Test-Path $path)) { Write-Host "missing: $file"; return }
  $src = [System.Drawing.Bitmap]::FromFile($path)
  $dst = New-Object System.Drawing.Bitmap($src.Width, $src.Height)
  $g = [System.Drawing.Graphics]::FromImage($dst)
  $g.DrawImage($src, 0, 0, $src.Width, $src.Height)
  $brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($bg[0], $bg[1], $bg[2]))
  foreach ($r in $rects) {
    $rect = New-Object System.Drawing.Rectangle($r.x, $r.y, $r.w, $r.h)
    $g.FillRectangle($brush, $rect)
    Write-Host "$file  redact ($($r.x),$($r.y)) $($r.w)x$($r.h)"
  }
  $g.Dispose(); $brush.Dispose(); $src.Dispose()
  $dst.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $dst.Dispose()
}

# iOS 投屏/控制条：中心标题行（浅灰底 240,243,249）+ 右侧面板标题条（白底 255,255,255）
$iosRects = @(
  @{ x = 580;  y = 86;  w = 600; h = 34 },
  @{ x = 1445; y = 80;  w = 325; h = 42 }
)
Redact-File 'ios-live.png' $iosRects @(240, 243, 249)
Redact-File 'ios-control-bar.png' $iosRects @(240, 243, 249)

# 接管弹窗：背景右侧 iOS 行（被遮罩压暗的白底），覆盖完整 UDID 行带
$handoffRects = @(
  @{ x = 1445; y = 328; w = 325; h = 64 }
)
Redact-File 'handoff.png' $handoffRects @(232, 236, 243)
