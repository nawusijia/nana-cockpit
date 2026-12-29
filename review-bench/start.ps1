param(
    [int]$Port = 8876,
    [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
$toolRoot = $PSScriptRoot
$dataDir = Join-Path $toolRoot 'data'
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

$url = "http://127.0.0.1:$Port"
$running = $false
try {
    $health = Invoke-RestMethod "$url/api/health" -TimeoutSec 2
    $running = $health.tool -eq '时间线批注工具'
} catch {}

if (-not $running) {
    $python = (Get-Command python -ErrorAction Stop).Source
    Start-Process -FilePath $python `
        -ArgumentList @((Join-Path $toolRoot 'server.py'), '--port', "$Port") `
        -WorkingDirectory $toolRoot `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $dataDir 'server.stdout.log') `
        -RedirectStandardError (Join-Path $dataDir 'server.stderr.log')
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        try {
            $health = Invoke-RestMethod "$url/api/health" -TimeoutSec 1
            if ($health.tool -eq '时间线批注工具') { $running = $true; break }
        } catch {}
        Start-Sleep -Milliseconds 200
    }
}
if (-not $running) {
    throw '评审台未能启动，请检查 review-bench/data/server.stderr.log。'
}
if (-not $NoBrowser) { Start-Process $url }
Write-Output "Ready: $url"
