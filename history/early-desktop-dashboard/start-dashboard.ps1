$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$conn = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($conn) {
  Stop-Process -Id $conn.OwningProcess -Force
  Start-Sleep -Milliseconds 300
}
Start-Process py -ArgumentList "-3", "preview_server.py" -WorkingDirectory $root
Start-Sleep -Milliseconds 800
Start-Process "http://127.0.0.1:8787"
