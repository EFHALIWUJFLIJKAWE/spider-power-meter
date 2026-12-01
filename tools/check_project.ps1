$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$firmware = Join-Path $root "firmware"

Write-Host "Spider Power Meter project check"

$required = @(
    "README.md",
    "project_context.json",
    "hardware/bom/SpiderPowerMeter_RevA_BOM.csv",
    "hardware/interfaces/RevA_Net_Mapping.csv",
    "pla/platformio.ini",
    "pla/include/spm_board_profile.h",
    "pla/src/main.cpp",
    "pla/src/power_meter/signal_pipeline.h",
    "pla/src/power_meter/signal_pipeline.c",
    "pla/test/test_power_meter_core.c",
    "firmware/CMakeLists.txt",
    "firmware/platformio.ini",
    "firmware/app/app_config.h",
    "firmware/drivers/board_pins.h",
    "firmware/power_meter/calibration.h",
    "firmware/power_meter/torque_calc.h",
    "firmware/power_meter/signal_pipeline.h",
    "firmware/power_meter/signal_pipeline.c",
    "firmware/power_meter/factory_calibration.h",
    "firmware/storage/settings_storage.h",
    "firmware/wireless/ble_cps.h",
    "firmware/wireless/ant_bpwr.h",
    "firmware/platformio/src/main.cpp",
    "firmware/platformio/src/spm_board_profile.h",
    "firmware/tests/test_power_meter_core.c",
    "tools/run_host_tests.ps1",
    "tools/package_release.ps1",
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

# Windows PowerShell 5 may decode UTF-8 scripts without BOM using the local ANSI code page.
# Validate the Chinese-named handbook set structurally so the check stays portable.
$documentationFiles = Get-ChildItem -LiteralPath (Join-Path $root "docs") -Filter *.md -File
if ($documentationFiles.Count -lt 21) {
    throw "Documentation set is incomplete: expected at least 21 Markdown files"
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

Get-Content -LiteralPath (Join-Path $root "project_context.json") -Raw -Encoding UTF8 |
    ConvertFrom-Json | Out-Null

$mirrorPairs = @(
    @("pla/include/spm_board_profile.h", "firmware/platformio/src/spm_board_profile.h"),
    @("pla/test/test_power_meter_core.c", "firmware/tests/test_power_meter_core.c")
)

$firmwareMirrorDirectories = @(
    @("pla/src/app", "firmware/app"),
    @("pla/src/drivers", "firmware/drivers"),
    @("pla/src/power_meter", "firmware/power_meter"),
    @("pla/src/storage", "firmware/storage"),
    @("pla/src/wireless", "firmware/wireless")
)

foreach ($directoryPair in $firmwareMirrorDirectories) {
    $sourceDirectory = Join-Path $root $directoryPair[0]
    Get-ChildItem -LiteralPath $sourceDirectory -File | ForEach-Object {
        $mirrorPairs += ,@(
            "$($directoryPair[0])/$($_.Name)",
            "$($directoryPair[1])/$($_.Name)"
        )
    }
}

$snapshotDirectories = @(
    @("docs", "pla/docs"),
    @("frontend", "pla/frontend"),
    @("miniprogram", "pla/miniprogram")
)

foreach ($directoryPair in $snapshotDirectories) {
    $sourceDirectory = Join-Path $root $directoryPair[0]
    Get-ChildItem -LiteralPath $sourceDirectory -Recurse -File | ForEach-Object {
        $relativePath = $_.FullName.Substring($sourceDirectory.Length + 1).Replace("\", "/")
        $mirrorPairs += ,@(
            "$($directoryPair[0])/$relativePath",
            "$($directoryPair[1])/$relativePath"
        )
    }
}

foreach ($pair in $mirrorPairs) {
    $source = Join-Path $root $pair[0]
    $mirror = Join-Path $root $pair[1]
    if (-not (Test-Path -LiteralPath $mirror)) {
        throw "Missing mirror file: $($pair[1])"
    }
    if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $mirror).Hash) {
        throw "Mirror drift: $($pair[0]) != $($pair[1])"
    }
}

foreach ($directoryPair in $snapshotDirectories) {
    $sourceDirectory = Join-Path $root $directoryPair[0]
    $mirrorDirectory = Join-Path $root $directoryPair[1]
    Get-ChildItem -LiteralPath $mirrorDirectory -Recurse -File | ForEach-Object {
        $relativePath = $_.FullName.Substring($mirrorDirectory.Length + 1)
        if (-not (Test-Path -LiteralPath (Join-Path $sourceDirectory $relativePath))) {
            throw "Unexpected mirror-only file: $($directoryPair[1])/$($relativePath.Replace('\', '/'))"
        }
    }
}

Write-Host "OK: required files exist"
Write-Host "OK: local quoted includes resolve"
Write-Host "OK: miniprogram JSON files parse"
Write-Host "OK: project context JSON parses"
Write-Host "OK: firmware and delivery snapshots are synchronized"
Write-Host "OK: project is ready for VSCode navigation"
