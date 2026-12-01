param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $root 'pla/src/app/app_config.h'
$config = Get-Content -LiteralPath $configPath -Raw
$versionParts = foreach ($part in @('MAJOR', 'MINOR', 'PATCH')) {
    $match = [regex]::Match($config, "(?m)^#define SPM_FIRMWARE_VERSION_${part}[ \t]+([0-9]+)")
    if (-not $match.Success) { throw "Firmware version component missing: $part" }
    $match.Groups[1].Value
}
$firmwareVersion = $versionParts -join '.'
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $root "outputs/firmware-review-$firmwareVersion" }
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).Path
$reportPath = Join-Path $OutputDirectory 'verification.json'
$shell = (Get-Process -Id $PID).Path
$node = (Get-Command node -ErrorAction Stop).Source
$pio = Join-Path $env:USERPROFILE '.platformio/penv/Scripts/platformio.exe'
$gcc = Join-Path $env:USERPROFILE '.platformio/packages/toolchain-gccmingw32/bin/gcc.exe'
$results = [System.Collections.Generic.List[object]]::new()
$entry = Join-Path $root 'pla/src/main.cpp'
$beforeHash = (Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash
$initial = @{ status = 'running'; firmwareVersion = $firmwareVersion; hardwareFlashed = $false; physicalAccuracyVerified = $false }
$initial | ConvertTo-Json | Set-Content -LiteralPath $reportPath -Encoding UTF8

function Step([string]$Name, [string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments *>&1 | Tee-Object -FilePath (Join-Path $OutputDirectory "$Name.log") | Out-Host
    $code = $LASTEXITCODE
    $results.Add(@{ name = $Name; exitCode = $code })
    if ($code -ne 0) { throw "$Name failed with exit code $code" }
}

$previousPath = $env:PATH
try {
    $env:PATH = "$(Split-Path -Parent $gcc);$previousPath"
    Step 'host-core' $shell @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $root 'tools/run_host_tests.ps1'))
    $safetyExecutable = Join-Path $OutputDirectory 'runtime-safety-tests.exe'
    Step 'runtime-safety-compile' $gcc @('-std=c99', '-Wall', '-Wextra', '-Werror', '-I', (Join-Path $root 'pla/src/app'), '-I', (Join-Path $root 'pla/src/drivers'), (Join-Path $root 'pla/test/test_runtime_safety.c'), '-o', $safetyExecutable)
    Step 'runtime-safety-run' $safetyExecutable @()
    $hostDirectory = Join-Path $OutputDirectory 'host'
    Step 'actual-main-mock-ble' $shell @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $root 'tools/test_main_ble.ps1'), '-OutputDirectory', $hostDirectory)
    foreach ($directory in @('miniprogram', 'pla/miniprogram')) {
        foreach ($test in @('test_protocol_and_comparison', 'test_ble_polling', 'test_sensor_diagnostics', 'test_channel_polling', 'test_runtime_diagnostics')) {
            $name = ($directory -replace '[/\\]', '-') + '-' + $test
            $arguments = @((Join-Path $root "$directory/tests/$test.js"))
            if ($test -eq 'test_runtime_diagnostics') { $arguments += (Join-Path $hostDirectory 'main-ble-frames.log') }
            Step $name $node $arguments
        }
        foreach ($file in @('utils/ble.js', 'utils/protocol.js', 'utils/runtime_diagnostics.js', 'pages/dashboard/dashboard.js')) {
            Step (($directory + '-syntax-' + $file) -replace '[/\\.]', '-') $node @('--check', (Join-Path $root "$directory/$file"))
        }
    }
    Step 'web-ble-regression' $node @((Join-Path $root 'frontend/tests/test_ble_read_loop.js'))
    Step 'firmware-builds' $pio @('run', '-d', (Join-Path $root 'pla'), '-e', 'spm_promicro_nrf52840_ads1220', '-e', 'spm_nrf52840_dk_ads1220_smoke', '-e', 'spm_promicro_nrf52840_ads1220_wdt')
    if ($beforeHash -ne (Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash) { throw 'main.cpp changed during verification; rerun required' }
    $artifacts = @()
    foreach ($environment in @('spm_promicro_nrf52840_ads1220', 'spm_promicro_nrf52840_ads1220_wdt')) {
        $destinationDirectory = Join-Path $OutputDirectory $environment
        New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
        foreach ($name in @('firmware.elf', 'firmware.hex', 'firmware.zip')) {
            $destination = Join-Path $destinationDirectory $name
            Copy-Item -LiteralPath (Join-Path $root "pla/.pio/build/$environment/$name") -Destination $destination
            $artifacts += @{ path = "$environment/$name"; sha256 = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash; bytes = (Get-Item -LiteralPath $destination).Length }
        }
    }
    @{
        status = 'passed'; firmwareVersion = $firmwareVersion; entryPoint = 'pla/src/main.cpp'; sourceSha256 = $beforeHash
        steps = $results.ToArray(); artifacts = $artifacts; hardwareFlashed = $false
        physicalAccuracyVerified = $false; realBleCongestionVerified = $false; hardwareWatchdogFaultInjectionVerified = $false
        defaultWatchdogEnabled = $false; compatibilityMainPreserved = $true
        scope = 'Software checks and mocked BLE only; no SRM accuracy, PCB release or manufacturing claim.'
    } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $reportPath -Encoding UTF8
    Write-Host "PASS: firmware review software verification. $reportPath"
} catch {
    @{ status = 'failed'; error = $_.Exception.Message; steps = $results.ToArray(); hardwareFlashed = $false } |
        ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $reportPath -Encoding UTF8
    throw
} finally { $env:PATH = $previousPath }
