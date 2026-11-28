$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $projectRoot
try {
    New-Item -ItemType Directory -Path '.work/deploy' -Force | Out-Null
    $remoteHost = 'root@36.50.135.241'
    # Retrieve provisioned credentials even if a provider firewall blocks HTTPS.
    & scp "${remoteHost}:/opt/thi-tmkhiem/accounts.env" '.work/deploy/accounts.env'
    if ($LASTEXITCODE -ne 0) { throw 'Could not download the private account file.' }
    Write-Host 'Accounts downloaded to .work/deploy/accounts.env'
    $remoteProbe = "nginx -t && systemctl reload nginx && curl --fail --silent --show-error --noproxy '*' --retry 8 --retry-connrefused --retry-delay 1 --max-time 10 --resolve '36.50.135.241:8443:127.0.0.1' https://36.50.135.241:8443/api/v1/ready && curl --fail --silent --show-error --noproxy '*' --retry 8 --retry-connrefused --retry-delay 1 --max-time 10 --resolve '36.50.135.241:8443:127.0.0.1' --output /dev/null https://36.50.135.241:8443/login"
    & ssh $remoteHost $remoteProbe
    if ($LASTEXITCODE -ne 0) {
        & ssh $remoteHost "ss -lntp 'sport = :8443'; systemctl is-active nginx; nginx -T 2>/dev/null | grep -A 8 -B 3 'listen 8443'"
        throw 'VPS-local HTTPS failed. Send the preceding listener/configuration output. Credentials were downloaded.'
    }
    Write-Host 'VPS-local trusted HTTPS passed. Checking public access from this computer.'
    & node scripts/verify-deployment.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Public checks failed. See verification-results/public-deployment.json. If connection fails, check the provider firewall for inbound TCP 8443.' }
    Write-Host 'Public deployment verified: https://36.50.135.241:8443'
    Write-Host 'Read your passwords with: Get-Content .work/deploy/accounts.env'
} finally { Pop-Location }
