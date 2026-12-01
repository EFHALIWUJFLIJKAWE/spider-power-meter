$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$firmware = Join-Path $root "firmware"
$platformIoGcc = Join-Path $env:USERPROFILE ".platformio\packages\toolchain-gccmingw32\bin\gcc.exe"
$gccCommand = Get-Command gcc -ErrorAction SilentlyContinue

if ($gccCommand) {
    $gcc = $gccCommand.Source
} elseif (Test-Path -LiteralPath $platformIoGcc) {
    $gcc = $platformIoGcc
} else {
    throw "Host GCC was not found. Install it with: pio pkg install --global --tool platformio/toolchain-gccmingw32"
}

$outputDirectory = Join-Path $env:TEMP "spider-power-meter-host-tests"
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
$testExecutable = Join-Path $outputDirectory "spm_core_tests.exe"
$simulatorExecutable = Join-Path $outputDirectory "spm_sim.exe"

$coreSources = @(
    "drivers/accel.c",
    "drivers/ads1220.c",
    "drivers/battery.c",
    "drivers/strain_adc.c",
    "power_meter/calibration.c",
    "power_meter/calibration_session.c",
    "power_meter/cadence_calc.c",
    "power_meter/filters.c",
    "power_meter/factory_calibration.c",
    "power_meter/power_calc.c",
    "power_meter/torque_calc.c",
    "storage/settings_storage.c",
    "wireless/ant_bpwr.c",
    "wireless/ble_cps.c",
    "wireless/spm_protocol.c"
)

$arguments = @(
    "-std=c99",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-I", "app",
    "-I", "drivers",
    "-I", "power_meter",
    "-I", "storage",
    "-I", "wireless"
)

Push-Location $firmware
$previousPath = $env:PATH
try {
    # MinGW gcc launches assembler/linker helpers by name, so its bin directory must be on PATH.
    $env:PATH = "$(Split-Path -Parent $gcc);$previousPath"
    & $gcc @arguments "tests/test_power_meter_core.c" @coreSources "-o" $testExecutable
    if ($LASTEXITCODE -ne 0) {
        throw "Host C test compilation failed with exit code $LASTEXITCODE"
    }

    & $testExecutable
    if ($LASTEXITCODE -ne 0) {
        throw "Host C assertions failed with exit code $LASTEXITCODE"
    }

    & $gcc @arguments "app/main.c" @coreSources "-o" $simulatorExecutable
    if ($LASTEXITCODE -ne 0) {
        throw "Host simulator compilation failed with exit code $LASTEXITCODE"
    }

    & $simulatorExecutable | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "Host simulator smoke test failed with exit code $LASTEXITCODE"
    }
} finally {
    $env:PATH = $previousPath
    Pop-Location
}

Write-Host "OK: host C assertions and simulator compiled with warnings-as-errors and passed"
