param([ValidatePattern('^COM[0-9]+$')][string]$UploadPort)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$project = Join-Path $root 'pla'
$environment = 'spm_promicro_nrf52840_ads1220'
$pio = Join-Path $env:USERPROFILE '.platformio/penv/Scripts/platformio.exe'
if (-not (Test-Path -LiteralPath $pio)) { throw 'PlatformIO runtime not found.' }

# Only accept this project's known application/bootloader USB identities.
# Never substitute a DK/J-Link environment when the ProMicro port is missing.
$ports = @(Get-CimInstance Win32_SerialPort | Where-Object {
    $_.PNPDeviceID -match 'VID_239A&PID_(8029|0029)'
})
if ($UploadPort) {
    $selected = @($ports | Where-Object DeviceID -eq $UploadPort)
} else {
    $selected = $ports
}
if ($selected.Count -ne 1) {
    throw 'Exactly one matching ProMicro USB port is required. Specify -UploadPort COMx if multiple boards are connected.'
}
$UploadPort = $selected[0].DeviceID
$outputDirectory = Join-Path $root ('outputs/upload-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $outputDirectory | Out-Null
$reportPath = Join-Path $outputDirectory 'upload.json'
$report = @{
    status = 'running'; environment = $environment; source = 'pla/src/main.cpp'
    initialPort = $UploadPort; devicePnpId = $selected[0].PNPDeviceID
    sourceSha256 = (Get-FileHash -LiteralPath (Join-Path $project 'src/main.cpp') -Algorithm SHA256).Hash
    watchdogEnabled = $false; hardwareAccuracyVerified = $false
}
$report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $reportPath -Encoding UTF8
Write-Host "Uploading $environment via $UploadPort. Bootloader may enumerate on another COM port."
try {
    $output = & $pio run -d $project -e $environment -t upload --upload-port $UploadPort 2>&1 |
        Tee-Object -FilePath (Join-Path $outputDirectory 'platformio-upload.log')
    $code = $LASTEXITCODE
    $output | Out-Host
    $text = $output | Out-String
    if ($code -ne 0 -or $text -notmatch '\[SUCCESS\]' -or $text -notmatch 'Device programmed\.') {
        throw "Upload not confirmed. PlatformIO exit code: $code. Check platformio-upload.log."
    }
    if ($text -match '(?im)^Error:|^ERROR:|\[FAILED\]|Failed to upgrade target') {
        throw 'Uploader output contains an error despite its success marker.'
    }
    $report.status = 'programmed'
    $report.completedAt = Get-Date -Format 'o'
    $report.firmwareZipSha256 = (Get-FileHash -LiteralPath (Join-Path $project ".pio/build/$environment/firmware.zip") -Algorithm SHA256).Hash
    $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $reportPath -Encoding UTF8
    Write-Host "PROGRAMMED: $reportPath"
} catch {
    $report.status = 'failed'
    $report.error = $_.Exception.Message
    $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $reportPath -Encoding UTF8
    throw
}
