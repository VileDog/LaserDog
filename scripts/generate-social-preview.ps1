param([string]$OutputPath = (Join-Path $PSScriptRoot '..\docs\graphics\social-preview.png'))

Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent
$logo = [System.Drawing.Image]::FromFile((Join-Path $root 'src\assets\laserdog-logo.png'))
$canvas = [System.Drawing.Bitmap]::new(1280, 640)
$graphics = [System.Drawing.Graphics]::FromImage($canvas)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$resources = [System.Collections.Generic.List[System.IDisposable]]::new()

function New-PreviewBrush([string]$Color) {
    $brush = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml($Color))
    $resources.Add($brush)
    return $brush
}
function New-PreviewPen([string]$Color, [float]$Width) {
    $pen = [System.Drawing.Pen]::new([System.Drawing.ColorTranslator]::FromHtml($Color), $Width)
    $resources.Add($pen)
    return $pen
}
function New-PreviewFont([float]$Size, [System.Drawing.FontStyle]$Style) {
    $font = [System.Drawing.Font]::new('Segoe UI', $Size, $Style, [System.Drawing.GraphicsUnit]::Pixel)
    $resources.Add($font)
    return $font
}
function Draw-PreviewText([string]$Text, [System.Drawing.Font]$Font, [System.Drawing.Brush]$Brush, [float]$X, [float]$Y) {
    $graphics.DrawString($Text, $Font, $Brush, [System.Drawing.PointF]::new($X, $Y))
}

try {
    $graphics.Clear([System.Drawing.Color]::FromArgb(12, 14, 18))
    $grid = New-PreviewPen '#24272f' 1
    for ($x = 0; $x -lt 1280; $x += 32) { $graphics.DrawLine($grid, $x, 0, $x, 640) }
    for ($y = 0; $y -lt 640; $y += 32) { $graphics.DrawLine($grid, 0, $y, 1280, $y) }
    $black = New-PreviewBrush '#08090b'
    $graphics.FillRectangle($black, 690, 0, 590, 640)
    $red = New-PreviewPen '#ff303b' 3
    $graphics.DrawLine($red, 56, 83, 180, 83)
    $graphics.DrawLine($red, 690, 0, 650, 640)
    $white = New-PreviewBrush '#f5f6fa'
    $muted = New-PreviewBrush '#b8bfcc'
    $accent = New-PreviewBrush '#ff5059'
    Draw-PreviewText 'VILEDOG LABS' (New-PreviewFont 18 Bold) $accent 56 48
    Draw-PreviewText 'LaserDog' (New-PreviewFont 88 Bold) $white 50 124
    Draw-PreviewText 'Open-source laser design' (New-PreviewFont 30 Regular) $muted 56 247
    Draw-PreviewText 'and contour editing' (New-PreviewFont 30 Regular) $muted 56 285
    Draw-PreviewText 'DESIGN  /  EDIT  /  ENGRAVE' (New-PreviewFont 16 Bold) $accent 56 384
    $curve = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $resources.Add($curve)
    $curve.AddBezier(60, 553, 170, 415, 262, 595, 360, 493)
    $curve.AddBezier(360, 493, 435, 417, 506, 555, 600, 465)
    $graphics.DrawPath($red, $curve)
    $graphics.DrawImage($logo, [System.Drawing.Rectangle]::new(730, 54, 510, 530))
    $destination = [System.IO.Path]::GetFullPath($OutputPath)
    [System.IO.Directory]::CreateDirectory((Split-Path $destination -Parent)) | Out-Null
    $canvas.Save($destination, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
    foreach ($resource in $resources) { $resource.Dispose() }
    $graphics.Dispose()
    $canvas.Dispose()
    $logo.Dispose()
}
