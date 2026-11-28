param([switch]$PrepareOnly, [switch]$Screenshots)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $projectRoot
try {
    & node scripts/prepare-deployment.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Could not package deployment source.' }
    if ($PrepareOnly) { return }
    $checksum = (Get-Content -LiteralPath '.work/deploy/package.sha256' -Raw).Trim()
    if ($checksum -notmatch '^[a-f0-9]{64}$') { throw 'Invalid archive checksum.' }
    $remoteStage = '/root/thi-upload-' + $checksum.Substring(0, 16)
    $remoteHost = 'root@36.50.135.241'
    Write-Host 'SSH will prompt for the server password. It is not saved in this script.'
    & ssh $remoteHost "umask 077 && mkdir -p $remoteStage"
    if ($LASTEXITCODE -ne 0) { throw 'SSH staging failed.' }
    & scp '.work/deploy/source.tar.gz' '.work/deploy/package.sha256' "${remoteHost}:$remoteStage/"
    if ($LASTEXITCODE -ne 0) { throw 'Source upload failed.' }
    & ssh -t $remoteHost "cd $remoteStage && sha256sum -c <(sed 's/$/  source.tar.gz/' package.sha256) && tar -xzf source.tar.gz && bash -n infrastructure/deploy/install-vps.sh && bash infrastructure/deploy/install-vps.sh"
    if ($LASTEXITCODE -ne 0) { throw 'Server deployment stopped. Send the preceding error output for diagnosis.' }
    Write-Host 'Deployment finished. Downloading the private account file for your use.'
    & scp "${remoteHost}:/opt/thi-tmkhiem/accounts.env" '.work/deploy/accounts.env'
    if ($LASTEXITCODE -ne 0) { throw 'Deployment completed, but account file download failed.' }
    & node scripts/verify-deployment.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Server started, but public verification failed. Send verification-results/public-deployment.json for diagnosis.' }
    if ($Screenshots) {
        & node scripts/capture-public.mjs
        if ($LASTEXITCODE -ne 0) { throw 'Public API checks passed; browser UI checks failed. Send the preceding browser error. The website has already been deployed.' }
    }
    Write-Host 'Open https://36.50.135.241:8443. Account details: .work/deploy/accounts.env'
} finally { Pop-Location }
