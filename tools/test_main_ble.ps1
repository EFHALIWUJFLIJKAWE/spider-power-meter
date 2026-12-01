param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $root 'outputs/firmware-review-20261025/host' }
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).Path
$bin = Join-Path $env:USERPROFILE '.platformio/packages/toolchain-gccmingw32/bin'
$gcc = Join-Path $bin 'gcc.exe'
$gxx = Join-Path $bin 'g++.exe'
$includes = @('app', 'drivers', 'power_meter', 'storage', 'wireless')
$arguments = @()
foreach ($directory in $includes) { $arguments += @('-I', (Join-Path $root "pla/src/$directory")) }
$arguments += @('-I', (Join-Path $root 'pla/include'))
$previousPath = $env:PATH
try {
    $env:PATH = "$bin;$previousPath"
    $objects = @()
    # Link the real C implementations, not copies of protocol or calibration logic.
    foreach ($directory in $includes) {
        foreach ($source in Get-ChildItem -LiteralPath (Join-Path $root "pla/src/$directory") -Filter *.c -File) {
            $object = Join-Path $OutputDirectory "$directory-$($source.BaseName).o"
            & $gcc '-std=c99' '-Wall' '-Wextra' '-Werror' @arguments '-c' $source.FullName '-o' $object
            if ($LASTEXITCODE -ne 0) { throw "C compile failed: $($source.FullName)" }
            $objects += $object
        }
    }
    $executable = Join-Path $OutputDirectory 'main-ble-tests.exe'
    & $gxx '-std=c++11' '-Wall' '-Wextra' '-Werror' '-DSPM_HAS_MPU6050=1' '-DSPM_PIN_I2C_SDA=17' '-DSPM_PIN_I2C_SCL=47' '-I' (Join-Path $root 'tests/firmware_mocks') @arguments (Join-Path $root 'tests/test_main_ble.cpp') @objects '-o' $executable
    if ($LASTEXITCODE -ne 0) { throw 'Actual main.cpp mock-BLE test compilation failed' }
    $frames = & $executable
    $testExitCode = $LASTEXITCODE
    # Keep the frame log UTF-8 without a BOM for Node's line-anchored parser.
    $framesPath = Join-Path $OutputDirectory 'main-ble-frames.log'
    [IO.File]::WriteAllLines($framesPath, [string[]]$frames, [Text.UTF8Encoding]::new($false))
    $frames | Out-Host
    if ($testExitCode -ne 0) { throw 'Actual main.cpp mock-BLE assertions failed' }
} finally { $env:PATH = $previousPath }
