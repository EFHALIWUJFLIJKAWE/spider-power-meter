$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$assets = Join-Path (Split-Path -Parent $PSScriptRoot) 'assets'
New-Item -ItemType Directory -Force -Path $assets | Out-Null
$bitmap = New-Object System.Drawing.Bitmap 256,256
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.Clear([System.Drawing.Color]::FromArgb(38,125,92))
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White),10
$pen.StartCap = $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
$points = [System.Drawing.PointF[]]@(
    (New-Object System.Drawing.PointF 35,134), (New-Object System.Drawing.PointF 75,134),
    (New-Object System.Drawing.PointF 102,69), (New-Object System.Drawing.PointF 136,193),
    (New-Object System.Drawing.PointF 168,111), (New-Object System.Drawing.PointF 181,134),
    (New-Object System.Drawing.PointF 221,134)
)
$graphics.DrawLines($pen,$points)
$png = Join-Path $assets 'icon.png'
$bitmap.Save($png,[System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose(); $pen.Dispose(); $bitmap.Dispose()
$bytes = [System.IO.File]::ReadAllBytes($png)
$stream = [System.IO.File]::Create((Join-Path $assets 'icon.ico'))
$writer = New-Object System.IO.BinaryWriter $stream
try {
    $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]1)
    $writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0)
    $writer.Write([uint16]1); $writer.Write([uint16]32)
    $writer.Write([uint32]$bytes.Length); $writer.Write([uint32]22); $writer.Write($bytes)
} finally { $writer.Dispose(); $stream.Dispose() }
Write-Output "Created application icon in $assets"
