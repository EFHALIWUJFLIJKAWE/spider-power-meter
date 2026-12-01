param([Parameter(Mandatory)][string]$Destination)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$folder = (Resolve-Path -LiteralPath $Destination).Path
$name = 'SpiderPowerMeter-Gemini-Handoff-20261117'
$zipPath = Join-Path $folder "$name.zip"
$readmePath = Join-Path $folder "$name.md"
$hashPath = Join-Path $folder "$name.sha256.txt"
foreach ($path in @($zipPath, $readmePath, $hashPath)) {
    if (Test-Path -LiteralPath $path) { throw "Handoff already exists: $path" }
}

$skipDirs = @('.git', '.pio', '.playwright-cli', 'node_modules', '__pycache__', 'outputs',
    'output', 'build', 'dist', 'release', 'win-unpacked', 'backups', 'review-backups')
$skipExtensions = @('.exe', '.dll', '.o', '.obj', '.pyc', '.bin', '.hex', '.elf', '.uf2', '.map',
    '.log', '.kicad_prl', '.lck', '.pem', '.key', '.pfx', '.p12', '.keystore', '.apk', '.lock')
$skipNames = @('project.private.config.json', 'c_cpp_properties.json', '.DS_Store')
$relativeFiles = [Collections.Generic.List[string]]::new()
$topDirectories = @('.vscode', 'docs', 'eda-audit', 'firmware', 'frontend', 'hardware',
    'miniprogram', 'pla', 'power-compare', 'tests', 'tools')

# Filter before descending to avoid traversing dependencies, build trees, or links.
function Add-ProjectFiles([string]$directory) {
    foreach ($item in Get-ChildItem -LiteralPath (Join-Path $root $directory) -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        $relative = "$directory/$($item.Name)"
        if ($item.PSIsContainer) {
            if ($item.Name -notin $skipDirs) { Add-ProjectFiles $relative }
        } elseif ($item.Extension -notin $skipExtensions -and $item.Name -notin $skipNames -and
                  $item.Name -notmatch '^\.env($|\.)|^\.?#auto_saved|^~\$') {
            $relativeFiles.Add($relative)
        }
    }
}
foreach ($directory in $topDirectories) { Add-ProjectFiles $directory }
foreach ($relative in @('.gitignore', 'README.md', 'GEMINI_HANDOFF.md', 'project_context.json',
    'package.json', 'spider-power-meter.code-workspace', 'research/srm/20261012/hardware_public_evidence.md')) {
    $relativeFiles.Add($relative)
}

$artifacts = [ordered]@{
    'handoff-artifacts/firmware-0.3.7/firmware.hex' = 'pla/.pio/build/spm_promicro_nrf52840_ads1220/firmware.hex'
    'handoff-artifacts/firmware-0.3.7/firmware.zip' = 'pla/.pio/build/spm_promicro_nrf52840_ads1220/firmware.zip'
    'handoff-artifacts/verification/main-ble-frames.log' = 'outputs/firmware-0.3.7/host/main-ble-frames.log'
}
foreach ($item in Get-ChildItem -LiteralPath (Join-Path $root 'outputs/firmware-0.3.7/frontend') -File -Filter '*.png') {
    $artifacts["handoff-artifacts/verification/$($item.Name)"] = "outputs/firmware-0.3.7/frontend/$($item.Name)"
}

$required = @('GEMINI_HANDOFF.md', 'package.json', 'pla/platformio.ini', 'pla/src/main.cpp', 'firmware/platformio/src/main.cpp',
    'miniprogram/project.config.json', 'miniprogram/pages/dashboard/dashboard.js', 'frontend/index.html',
    'power-compare/package-lock.json', 'power-compare/desktop/main.cjs', 'tools/run_host_tests.ps1',
    'hardware/pcb/reva-20261112-case-usb-edge-r2/Spider_RevA_CaseUSB_EdgeR2_HDI.epro2',
    'hardware/pcb/reva-20261112-case-usb-edge-r2/Spider_RevA_CaseUSB_EdgeR2_KiCad_Import.zip',
    'hardware/pcb/reva-20261112-case-usb-edge-r2/Spider_RevA_Ring_REVIEW.kicad_pcb',
    'hardware/pcb/reva-20261112-case-usb-edge-r2/Spider_RevA_Ring_REVIEW.kicad_sch',
    'hardware/test-rig/cad/exports/Spider_Torque_Rig.step',
    'hardware/test-rig/cad/exports/Spider_Torque_Rig.glb')
foreach ($path in $required) {
    if ($path -notin $relativeFiles) { throw "Missing required project file: $path" }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$encoding = [Text.UTF8Encoding]::new($false)
$prefix = 'spider-power-meter/'
$manifest = [Collections.Generic.List[object]]::new()
$redact = @('miniprogram/project.config.json', 'pla/miniprogram/project.config.json',
    'docs/00_完整项目手册.md', 'pla/docs/00_完整项目手册.md')

function Add-Entry([string]$path, [string]$source, [IO.Compression.ZipArchive]$archive) {
    $location = Join-Path $root $source
    $entry = $archive.CreateEntry($prefix + $path, [IO.Compression.CompressionLevel]::Optimal)
    $bytes = $null
    if ($path -in $redact) {
        # Keep the source tree unchanged and remove the account-bound WeChat ID only in the export.
        $content = [IO.File]::ReadAllText($location) -replace '(?i)\bwx[0-9a-f]{16}\b', 'touristappid'
        $bytes = $encoding.GetBytes($content)
        $length = $bytes.Length
        $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
    } else {
        $length = (Get-Item -LiteralPath $location).Length
        $hash = (Get-FileHash -LiteralPath $location -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    $output = $entry.Open()
    try {
        if ($null -ne $bytes) {
            $output.Write($bytes, 0, $bytes.Length)
        } else {
            $inputFile = [IO.File]::OpenRead($location)
            try { $inputFile.CopyTo($output) } finally { $inputFile.Dispose() }
        }
    } finally { $output.Dispose() }
    $manifest.Add([ordered]@{ path = $path; bytes = $length; sha256 = $hash })
}

$archive = [IO.Compression.ZipFile]::Open($zipPath, [IO.Compression.ZipArchiveMode]::Create, $encoding)
try {
    foreach ($path in ($relativeFiles | Sort-Object -Unique)) { Add-Entry $path $path $archive }
    foreach ($path in $artifacts.Keys) { Add-Entry $path $artifacts[$path] $archive }
    $entry = $archive.CreateEntry($prefix + 'HANDOFF_MANIFEST.json')
    $writer = [IO.StreamWriter]::new($entry.Open(), $encoding)
    try { $writer.Write((ConvertTo-Json -InputObject $manifest.ToArray() -Depth 3)) }
    finally { $writer.Dispose() }
} finally { $archive.Dispose() }

# Read the ZIP back independently and verify the decompressed bytes of every entry.
$archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    if ($archive.Entries.Count -ne $manifest.Count + 1) { throw 'Unexpected archive entry count' }
    foreach ($item in $manifest) {
        $entry = $archive.GetEntry($prefix + $item.path)
        if ($null -eq $entry -or $entry.Length -ne $item.bytes) { throw "Archive entry mismatch: $($item.path)" }
        $stream = $entry.Open()
        try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
        finally { $stream.Dispose() }
        if ($hash -ine $item.sha256) { throw "Archive digest mismatch: $($item.path)" }
    }
} finally { $archive.Dispose() }

Copy-Item -LiteralPath (Join-Path $root 'GEMINI_HANDOFF.md') -Destination $readmePath
$digest = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText($hashPath, "$digest  $name.zip`n", $encoding)
Write-Output "Verified $($manifest.Count) files by SHA-256. ZIP bytes: $((Get-Item -LiteralPath $zipPath).Length)"
Write-Output $zipPath
Write-Output $digest
