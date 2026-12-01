param([string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $root 'outputs\srm-upgrade-20261012' }
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).Path
$verificationPath = Join-Path $OutputDirectory 'verification.json'
# A failed rerun must not leave a previous PASS looking like the current result.
@{ status = 'running'; generatedAt = (Get-Date -Format 'o'); hardwareFlashed = $false } |
    ConvertTo-Json | Set-Content -LiteralPath $verificationPath -Encoding utf8
$node = (Get-Command node -ErrorAction Stop).Source
$shell = (Get-Process -Id $PID).Path
$pio = Join-Path $env:USERPROFILE '.platformio\penv\Scripts\platformio.exe'
$gcc = Join-Path $env:USERPROFILE '.platformio\packages\toolchain-gccmingw32\bin\gcc.exe'
$results = [System.Collections.Generic.List[object]]::new()

# Log native exit codes, not just the existence of an output file. Never upload.
function Invoke-VerifiedStep([string]$Name, [string]$Executable, [string[]]$Arguments) {
    $timer = [System.Diagnostics.Stopwatch]::StartNew()
    & $Executable @Arguments *>&1 | Tee-Object -FilePath (Join-Path $OutputDirectory "$Name.log") | Out-Host
    $code = $LASTEXITCODE
    $timer.Stop()
    $results.Add(@{ name = $Name; exitCode = $code; seconds = $timer.Elapsed.TotalSeconds })
    if ($code -ne 0) {
        @{ status = 'failed'; failedStep = $Name; steps = $results.ToArray(); hardwareFlashed = $false } |
            ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $verificationPath -Encoding utf8
        throw "$Name failed with exit code $code"
    }
}

Invoke-VerifiedStep 'host-core-and-mirror' $shell @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'run_host_tests.ps1'))
foreach ($directory in @('miniprogram', 'pla\miniprogram')) {
    foreach ($test in @('test_protocol_and_comparison.js', 'test_ble_polling.js', 'test_sensor_diagnostics.js')) {
        $name = ($directory -replace '[\\/]', '-') + '-' + ($test -replace '\.js$', '')
        Invoke-VerifiedStep $name $node @((Join-Path $root "$directory\tests\$test"))
    }
}
Invoke-VerifiedStep 'web-ble-regression' $node @((Join-Path $root 'frontend\tests\test_ble_read_loop.js'))
$temperatureExecutable = Join-Path $OutputDirectory 'imu_temperature_tests.exe'
$previousPath = $env:PATH
try {
    $env:PATH = "$(Split-Path -Parent $gcc);$previousPath"
    Invoke-VerifiedStep 'temperature-compile' $gcc @('-std=c99', '-Wall', '-Wextra', '-Werror', '-I', (Join-Path $root 'pla\src\drivers'), (Join-Path $root 'pla\test\test_imu_temperature.c'), '-o', $temperatureExecutable)
    Invoke-VerifiedStep 'temperature-run' $temperatureExecutable @()
} finally { $env:PATH = $previousPath }
Invoke-VerifiedStep 'firmware-builds' $pio @('run', '-d', (Join-Path $root 'pla'), '-e', 'spm_promicro_nrf52840_ads1220', '-e', 'spm_nrf52840_dk_ads1220_smoke')

$artifacts = @()
foreach ($name in @('firmware.elf', 'firmware.hex', 'firmware.zip')) {
    $source = Join-Path $root "pla\.pio\build\spm_promicro_nrf52840_ads1220\$name"
    $destination = Join-Path $OutputDirectory $name
    Copy-Item -LiteralPath $source -Destination $destination
    $artifacts += @{ name = $name; bytes = (Get-Item -LiteralPath $destination).Length; sha256 = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash }
}
@{
    status = 'passed'; firmwareVersion = '0.3.4'; generatedAt = (Get-Date -Format 'o'); steps = $results.ToArray(); artifacts = $artifacts
    hardwareFlashed = $false; physicalAccuracyVerified = $false
    entryPoint = 'pla/src/main.cpp'; target = 'spm_promicro_nrf52840_ads1220'
} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $verificationPath -Encoding utf8
Write-Host "PASS: software verification only. Report: $OutputDirectory"
