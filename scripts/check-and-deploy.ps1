$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$previousBrowser = [Environment]::GetEnvironmentVariable('EXAM_BROWSER_CHANNEL', 'Process')
Push-Location -LiteralPath $projectRoot
try {
    $env:EXAM_BROWSER_CHANNEL = 'chrome'
    Write-Host 'Running the complete local workflow with installed Google Chrome and the isolated exam_test database.'
    & node scripts/verify-local.mjs --screenshots
    if ($LASTEXITCODE -ne 0) { throw 'Verification failed. No VPS deployment was attempted.' }
    Write-Host 'Verification passed. Deploying the checked source and verifying public HTTPS.'
    & (Join-Path $PSScriptRoot 'deploy-vps.ps1') -Screenshots
} finally {
    [Environment]::SetEnvironmentVariable('EXAM_BROWSER_CHANNEL', $previousBrowser, 'Process')
    Pop-Location
}
