$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$firmware = Join-Path $root "firmware"

Write-Host "Spider Power Meter project check"

$required = @(
    "README.md",
    "project_context.json",
    "firmware/CMakeLists.txt",
    "firmware/platformio.ini",
    "firmware/app/app_config.h",
    "firmware/drivers/board_pins.h",
    "firmware/power_meter/calibration.h",
    "firmware/power_meter/torque_calc.h",
    "firmware/power_meter/factory_calibration.h",
    "firmware/storage/settings_storage.h",
    "firmware/wireless/ble_cps.h",
    "firmware/wireless/ant_bpwr.h",
    "firmware/platformio/src/main.cpp",
    "firmware/platformio/src/spm_board_profile.h",
    "firmware/tests/test_power_meter_core.c",
    "tools/platformio_upload_checked.ps1",
    "frontend/index.html",
    "frontend/styles.css",
    "frontend/app.js",
    "miniprogram/project.config.json",
    "miniprogram/app.json",
    "miniprogram/app.js",
    "miniprogram/app.wxss",
    "miniprogram/pages/dashboard/dashboard.json",
    "miniprogram/pages/dashboard/dashboard.wxml",
    "miniprogram/pages/dashboard/dashboard.wxss",
    "miniprogram/pages/dashboard/dashboard.js",
    "miniprogram/utils/ble.js",
    "miniprogram/utils/telemetry.js",
    "tools/deploy_miniprogram.ps1"
)

foreach ($path in $required) {
    $fullPath = Join-Path $root $path
    if (-not (Test-Path -LiteralPath $fullPath)) {
        throw "Missing required file: $path"
    }
}

$includeDirs = @(
    "firmware/app",
    "firmware/drivers",
    "firmware/power_meter",
    "firmware/storage",
    "firmware/wireless",
    "firmware/platformio/src"
)

$headers = @{}
foreach ($dir in $includeDirs) {
    Get-ChildItem -LiteralPath (Join-Path $root $dir) -Filter *.h -File | ForEach-Object {
        $headers[$_.Name] = $_.FullName
    }
}

$missingIncludes = @()
Get-ChildItem -LiteralPath $firmware -Recurse -File -Include *.c,*.h | ForEach-Object {
    $file = $_.FullName
    Select-String -Path $file -Pattern '^#include "([^"]+)"' | ForEach-Object {
        $name = $_.Matches[0].Groups[1].Value
        if (-not $headers.ContainsKey($name)) {
            $missingIncludes += "$file includes missing $name"
        }
    }
}

if ($missingIncludes.Count -gt 0) {
    $missingIncludes | ForEach-Object { Write-Host $_ }
    throw "Local include check failed"
}

$miniProgramJsonFiles = @(
    "miniprogram/project.config.json",
    "miniprogram/app.json",
    "miniprogram/pages/dashboard/dashboard.json",
    "miniprogram/sitemap.json"
)

foreach ($path in $miniProgramJsonFiles) {
    $fullPath = Join-Path $root $path
    Get-Content -LiteralPath $fullPath -Raw -Encoding UTF8 | ConvertFrom-Json | Out-Null
}

Write-Host "OK: required files exist"
Write-Host "OK: local quoted includes resolve"
Write-Host "OK: miniprogram JSON files parse"
Write-Host "OK: project is ready for VSCode navigation"
