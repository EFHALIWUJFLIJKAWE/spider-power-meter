$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$firmware = Join-Path $root "firmware"
$envName = "spm_nrf52840_dk"

Write-Host "Uploading Spider Power Meter firmware with PlatformIO..."

$probe = $null
try {
    $probe = Get-PnpDevice -PresentOnly -ErrorAction Stop |
        Where-Object {
            $_.FriendlyName -match "J-Link|SEGGER|Nordic" -or
            $_.InstanceId -match "VID_1366|VID_1915"
        } |
        Select-Object -First 1
} catch {
    Write-Host "Could not query Windows PnP devices; continuing to PlatformIO upload."
}

if ($null -eq $probe) {
    Write-Error "No SEGGER J-Link/Nordic debug probe is visible to Windows. Connect the nRF52840-DK debug USB port or install the J-Link USB driver, then run this task again."
    exit 1
}

$output = & pio run -d $firmware -e $envName -t upload 2>&1
$exitCode = $LASTEXITCODE

$output | ForEach-Object { Write-Host $_ }

if ($exitCode -ne 0) {
    exit $exitCode
}

$text = $output | Out-String
$failurePatterns = @(
    "FAILED:",
    "Failed to open DLL",
    "J-Link connection not established",
    "Cannot connect",
    "Could not connect",
    "No J-Link",
    "No debuggers were discovered",
    "ERROR:"
)

foreach ($pattern in $failurePatterns) {
    if ($text.IndexOf($pattern, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
        Write-Error "PlatformIO reported success, but the uploader output contains '$pattern'. Check the J-Link driver/probe connection and run this task again."
        exit 1
    }
}

if ($text.IndexOf("[SUCCESS]", [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    Write-Error "PlatformIO did not report a successful upload."
    exit 1
}

Write-Host "Upload command completed without detected uploader errors."
