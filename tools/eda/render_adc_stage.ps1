param(
    [string]$Directory = (Join-Path $PSScriptRoot '..\..\hardware\pcb\rework-20261021')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$Directory = (Resolve-Path -LiteralPath $Directory).Path
$report = Get-Content -LiteralPath (Join-Path $Directory 'adc_stage_source_checks.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$bitmap = New-Object System.Drawing.Bitmap 1500,800
$g = [System.Drawing.Graphics]::FromImage($bitmap)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$background = [System.Drawing.ColorTranslator]::FromHtml('#142725')
$g.Clear($background)
$white = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#f0f4f3'))
$muted = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#b3c9c3'))
$gold = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#d2aa50'))
$warning = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#efc46e'))
$outline = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml('#80b8a6')),1.5
$boardFill = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#203c35'))
$holeFill = New-Object System.Drawing.SolidBrush $background
$traceColor = [System.Drawing.ColorTranslator]::FromHtml('#f17c66')
$heading = [System.Drawing.Font]::new('Arial',[single]22,[System.Drawing.FontStyle]::Bold)
$body = [System.Drawing.Font]::new('Arial',[single]13)
$small = [System.Drawing.Font]::new('Arial',[single]11)
$tiny = [System.Drawing.Font]::new('Arial',[single]9)
try {
    $g.DrawString('SPIDER POWER / REV A / LiPo REBUILD', $heading, $white, 32, 24)
    $g.DrawString('INCOMPLETE ADC SUBLAYOUT - NOT FOR FABRICATION - NOT A LIVE EDA SCREENSHOT', $body, $warning, 32, 66)
    $g.DrawString('86 mm OD / 54 mm ID - provisional mechanical baseline', $small, $muted, 32, 112)
    $g.DrawString('ADC + symmetric RC inputs / source geometry preview', $body, $white, 650, 112)
    foreach ($view in @(@{Ox=295;Oy=400;Scale=5.8},@{Ox=2500;Oy=340;Scale=44})) {
        $clip = if($view.Scale -lt 10){New-Object System.Drawing.Rectangle 20,150,550,520}else{New-Object System.Drawing.Rectangle 620,150,850,500}
        $g.SetClip($clip)
        $r = 43*$view.Scale
        $g.FillEllipse($boardFill,[single]($view.Ox-$r),[single]($view.Oy-$r),[single](2*$r),[single](2*$r))
        $r = 27*$view.Scale
        $g.FillEllipse($holeFill,[single]($view.Ox-$r),[single]($view.Oy-$r),[single](2*$r),[single](2*$r))
        foreach($line in $report.geometry.outline){
            $g.DrawLine($outline,[single]($view.Ox+$line.a[0]*$view.Scale),[single]($view.Oy-$line.a[1]*$view.Scale),[single]($view.Ox+$line.b[0]*$view.Scale),[single]($view.Oy-$line.b[1]*$view.Scale))
        }
        foreach($line in $report.geometry.tracks){
            $pen = New-Object System.Drawing.Pen $traceColor,([single]([Math]::Max(1,2*$line.radius*$view.Scale)))
            $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
            $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
            $g.DrawLine($pen,[single]($view.Ox+$line.a[0]*$view.Scale),[single]($view.Oy-$line.a[1]*$view.Scale),[single]($view.Ox+$line.b[0]*$view.Scale),[single]($view.Oy-$line.b[1]*$view.Scale))
            $pen.Dispose()
        }
        foreach($pad in $report.geometry.pads){
            $points = @($pad.polygon | ForEach-Object { New-Object System.Drawing.PointF ([single]($view.Ox+$_[0]*$view.Scale)),([single]($view.Oy-$_[1]*$view.Scale)) })
            $g.FillPolygon($gold,[System.Drawing.PointF[]]$points)
            if($view.Scale -gt 10 -and $pad.ref -eq 'U2') {
                $g.DrawString([string]$pad.number,$tiny,$holeFill,[single]($view.Ox+$pad.center[0]*$view.Scale-6),[single]($view.Oy-$pad.center[1]*$view.Scale-7))
            }
        }
        if($view.Scale -gt 10){
            $g.DrawRectangle($outline,[single]($view.Ox-37.2*$view.Scale),[single]($view.Oy-2.5*$view.Scale),[single](4.4*$view.Scale),[single](5*$view.Scale))
            $g.DrawString("U2`nADS1220IPWR`nPW0016A",$body,$white,[single]($view.Ox-36.8*$view.Scale),[single]($view.Oy-0.4*$view.Scale))
            foreach($label in @(@{T='R8';X=-41.2;Y=-2.6},@{T='R9';X=-41.2;Y=0.1},@{T='R6';X=-29.5;Y=0.1},@{T='R7';X=-29.5;Y=-2.6},@{T='C1';X=-31.1;Y=-3.0},@{T='C2';X=-39.9;Y=-3.0})){
                $g.DrawString($label.T,$small,$muted,[single]($view.Ox+$label.X*$view.Scale),[single]($view.Oy-$label.Y*$view.Scale))
            }
        }
        $g.ResetClip()
    }
    $g.DrawString('L1 signals | L2 GND reserved | L3 power reserved | L4 signals', $body, $muted, 32, 680)
    $g.DrawString('Input copper: 0.15 mm | pair mismatch < 0.001 mm | limited source checks only', $body, $white, 32, 712)
    $g.DrawString('MCU / power / IMU / RF / planes / full schematic / live ERC + DRC remain unfinished.', $body, $warning, 32, 748)
    $destination = Join-Path $Directory 'ADC_stage_source_preview.png'
    $bitmap.Save($destination,[System.Drawing.Imaging.ImageFormat]::Png)
    Write-Output $destination
} finally {
    foreach($item in @($g,$bitmap,$white,$muted,$gold,$warning,$outline,$boardFill,$holeFill,$heading,$body,$small,$tiny)){ $item.Dispose() }
}
