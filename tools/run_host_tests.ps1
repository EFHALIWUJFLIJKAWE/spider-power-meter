$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$firmware = Join-Path $root "firmware"
$pla = Join-Path $root "pla"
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

$mirrorCoreSources = @(
    "drivers/accel.c",
    "drivers/ads1220.c",
    "drivers/battery.c",
    "drivers/strain_adc.c",
    "power_meter/calibration.c",
    "power_meter/calibration_session.c",
    "power_meter/cadence_calc.c",
    "power_meter/filters.c",
    "power_meter/imu_cadence.c",
    "power_meter/factory_calibration.c",
    "power_meter/power_calc.c",
    "power_meter/signal_pipeline.c",
    "power_meter/torque_calc.c",
    "power_meter/zero_capture.c",
    "storage/settings_storage.c",
    "wireless/ant_bpwr.c",
    "wireless/ble_cps.c",
    "wireless/spm_protocol.c"
)

$mirrorArguments = @(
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

$plaSources = @(
    "src/drivers/ads1220.c",
    "src/power_meter/calibration.c",
    "src/power_meter/calibration_session.c",
    "src/power_meter/cadence_calc.c",
    "src/power_meter/filters.c",
    "src/power_meter/imu_cadence.c",
    "src/power_meter/factory_calibration.c",
    "src/power_meter/power_calc.c",
    "src/power_meter/signal_pipeline.c",
    "src/power_meter/torque_calc.c",
    "src/power_meter/zero_capture.c",
    "src/storage/settings_storage.c",
    "src/wireless/ant_bpwr.c",
    "src/wireless/ble_cps.c",
    "src/wireless/spm_protocol.c"
)

$plaArguments = @(
    "-std=c99",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-I", "src/app",
    "-I", "src/drivers",
    "-I", "src/power_meter",
    "-I", "src/storage",
    "-I", "src/wireless"
)

$previousPath = $env:PATH
try {
    # MinGW gcc launches assembler/linker helpers by name, so its bin directory must be on PATH.
    $env:PATH = "$(Split-Path -Parent $gcc);$previousPath"

    Push-Location $pla
    try {
        & $gcc @plaArguments "test/test_power_meter_core.c" @plaSources "-o" $testExecutable
        if ($LASTEXITCODE -ne 0) {
            throw "PLA host C test compilation failed with exit code $LASTEXITCODE"
        }

        & $testExecutable
        if ($LASTEXITCODE -ne 0) {
            throw "PLA host C assertions failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }

    Push-Location $firmware
    try {
        & $gcc @mirrorArguments "app/main.c" @mirrorCoreSources "-o" $simulatorExecutable
        if ($LASTEXITCODE -ne 0) {
            throw "Compatibility simulator compilation failed with exit code $LASTEXITCODE"
        }

        & $simulatorExecutable | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "Compatibility simulator smoke test failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }

    $mirrorDirectories = @("app", "drivers", "power_meter", "storage", "wireless")
    foreach ($directory in $mirrorDirectories) {
        $sourceDirectory = Join-Path (Join-Path $pla "src") $directory
        $mirrorDirectory = Join-Path $firmware $directory
        Get-ChildItem -LiteralPath $sourceDirectory -File | ForEach-Object {
            $mirrorFile = Join-Path $mirrorDirectory $_.Name
            if (-not (Test-Path -LiteralPath $mirrorFile)) {
                throw "Missing compatibility mirror file: $directory/$($_.Name)"
            }
            if ((Get-FileHash -LiteralPath $_.FullName).Hash -ne
                (Get-FileHash -LiteralPath $mirrorFile).Hash) {
                throw "Compatibility mirror drift: pla/src/$directory/$($_.Name)"
            }
        }
    }

    if ((Get-FileHash -LiteralPath (Join-Path $pla "test/test_power_meter_core.c")).Hash -ne
        (Get-FileHash -LiteralPath (Join-Path $firmware "tests/test_power_meter_core.c")).Hash) {
        throw "Compatibility mirror drift: power meter core test"
    }
} finally {
    $env:PATH = $previousPath
}

Write-Host "OK: PLA host C assertions and compatibility simulator passed with warnings-as-errors"
Write-Host "OK: PLA shared firmware files match the compatibility mirror by SHA-256"
