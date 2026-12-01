$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'verify.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Comparison verification failed; inspect verification.json' }
