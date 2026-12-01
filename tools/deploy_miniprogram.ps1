param(
    [string]$Version = "0.1.0",
    [string]$Desc = "Spider Power Meter engineering build",
    [string]$CliPath = ""
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$projectPath = Join-Path $root "miniprogram"
$projectConfigPath = Join-Path $projectPath "project.config.json"
$outputDir = Join-Path $root "..\outputs\miniprogram-upload"
$infoOutput = Join-Path $outputDir "upload-info.json"

if (-not $CliPath) {
    $searchRoots = @(
        (Join-Path ${env:ProgramFiles(x86)} "Tencent"),
        (Join-Path $env:ProgramFiles "Tencent"),
        $env:LOCALAPPDATA
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

    $CliPath = $searchRoots |
        ForEach-Object {
            Get-ChildItem -LiteralPath $_ -Recurse -Filter "cli.bat" -File -ErrorAction SilentlyContinue
        } |
        Select-Object -First 1 -ExpandProperty FullName
}

if (-not $CliPath -or -not (Test-Path -LiteralPath $CliPath)) {
    throw "WeChat DevTools CLI not found: $CliPath"
}

if (-not (Test-Path -LiteralPath $projectConfigPath)) {
    throw "project.config.json not found: $projectConfigPath"
}

$projectConfig = Get-Content -LiteralPath $projectConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json

# WeChat CLI preview/upload cannot use touristappid. Replace it with a real wx AppID first.
if (-not $projectConfig.appid -or $projectConfig.appid -eq "touristappid") {
    throw "Current AppID is touristappid. Set miniprogram/project.config.json to a real wx AppID first."
}

New-Item -ItemType Directory -Force -Path $outputDir | Out-Null

Write-Host "Spider Power Meter miniprogram upload"
Write-Host "Project: $projectPath"
Write-Host "AppID:   $($projectConfig.appid)"
Write-Host "Version: $Version"
Write-Host "Desc:    $Desc"

& $CliPath islogin --lang zh
if ($LASTEXITCODE -ne 0) {
    throw "WeChat DevTools is not logged in. Run cli.bat login first."
}

& $CliPath upload `
    --project $projectPath `
    --version $Version `
    --desc $Desc `
    --info-output $infoOutput `
    --lang zh

if ($LASTEXITCODE -ne 0) {
    throw "Mini program upload failed. Check WeChat DevTools CLI output."
}

Write-Host "OK: miniprogram uploaded"
Write-Host "Info: $infoOutput"
