param(
  [string]$Port = "COM3",
  [string]$Target = "live-http",
  [string]$Url = "http://127.0.0.1:8787/api/ingest/live"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

Start-Process py -ArgumentList "-3", "serial_bridge.py", "--port", $Port, "--target", $Target, "--url", $Url -WorkingDirectory $root
