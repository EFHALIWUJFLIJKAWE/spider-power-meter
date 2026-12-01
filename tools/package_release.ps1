param(
    [string]$ArchiveName = "SpiderPowerMeter-Complete-20260729.zip"
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$outputs = Join-Path $root "outputs"
$zipPath = Join-Path $outputs $ArchiveName
$hashPath = Join-Path $outputs ($ArchiveName -replace '\.zip$', '.sha256.txt')
$stagingRoot = Join-Path $env:TEMP "SpiderPowerMeter-Release-Staging"
$stagingProject = Join-Path $stagingRoot "spider-power-meter"
$excludedDirectories = @(".pio", "outputs", ".git", "build", "node_modules")
$excludedExtensions = @(".exe", ".obj", ".o", ".log", ".bin", ".elf", ".hex", ".map", ".uf2")

function Remove-StagingDirectory {
    if (-not (Test-Path -LiteralPath $stagingRoot)) {
        return
    }

    $tempPrefix = [System.IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'
    $resolvedStaging = [System.IO.Path]::GetFullPath($stagingRoot)
    if (-not $resolvedStaging.StartsWith($tempPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to remove staging path outside TEMP: $resolvedStaging"
    }

    Remove-Item -LiteralPath $resolvedStaging -Recurse -Force
}

New-Item -ItemType Directory -Path $outputs -Force | Out-Null
Remove-StagingDirectory
New-Item -ItemType Directory -Path $stagingProject -Force | Out-Null

try {
    Get-ChildItem -LiteralPath $root -Recurse -File -Force | ForEach-Object {
        $relativePath = $_.FullName.Substring($root.Length + 1)
        $pathSegments = $relativePath -split '\\'
        $isExcludedDirectory = @(
            $pathSegments | Where-Object { $excludedDirectories -contains $_ }
        ).Count -gt 0
        $isExcludedExtension = $excludedExtensions -contains $_.Extension.ToLowerInvariant()

        if ($isExcludedDirectory -or $isExcludedExtension) {
            return
        }

        $destination = Join-Path $stagingProject $relativePath
        $destinationDirectory = Split-Path -Parent $destination
        New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $destination -Force
    }

    if (Test-Path -LiteralPath $zipPath) {
        Remove-Item -LiteralPath $zipPath -Force
    }
    Compress-Archive -LiteralPath $stagingProject -DestinationPath $zipPath -CompressionLevel Optimal

    $entries = tar -tf $zipPath
    $excludedEntries = @(
        $entries | Where-Object {
            $_ -match '(^|/)(\.pio|outputs|build|node_modules)(/|$)' -or
            $_ -match '\.(exe|obj|o|log|bin|elf|hex|map|uf2)$'
        }
    )
    if ($excludedEntries.Count -gt 0) {
        $excludedEntries | ForEach-Object { Write-Host "Unexpected ZIP entry: $_" }
        throw "Generated ZIP contains excluded files"
    }

    $requiredEntries = @(
        "spider-power-meter/tools/run_host_tests.ps1",
        "spider-power-meter/pla/docs/assets/ui/desktop-final.png",
        "spider-power-meter/pla/src/main.cpp",
        "spider-power-meter/miniprogram/pages/dashboard/dashboard.js"
    )
    foreach ($entry in $requiredEntries) {
        if ($entries -notcontains $entry) {
            throw "Generated ZIP is missing required entry: $entry"
        }
    }

    $hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $ArchiveName" | Set-Content -LiteralPath $hashPath -Encoding ascii

    Write-Host "OK: release ZIP generated and inspected"
    Write-Host "ZIP: $zipPath"
    Write-Host "SHA256: $hash"
    Write-Host "Entries: $($entries.Count)"
} finally {
    Remove-StagingDirectory
}
