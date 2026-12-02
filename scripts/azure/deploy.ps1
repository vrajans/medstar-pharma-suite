<#
.SYNOPSIS
  Creates or updates a MedStar environment on Azure (infra/azure/main.bicep), then releases the current code.
  Safe to run again: it reuses the passwords already in the environment's Key Vault and changes only what differs.

.DESCRIPTION
  First run (empty subscription):
    1. creates the resource group, network, PostgreSQL, storage, Key Vault, registry, logs
    2. generates the database and app passwords (never shown) and stores them in Key Vault
    3. builds the images, creates the apps, runs the database migrations, checks the site
  Later runs: applies infrastructure changes, then runs release.ps1 (unless -NoRelease).

  Needs: PowerShell 7, Azure CLI signed in (az login) as Owner of the subscription; Docker Desktop only with -LocalDocker.

.EXAMPLE
  pwsh scripts/azure/deploy.ps1                                   # prod in Central India
  pwsh scripts/azure/deploy.ps1 -WhatIf                           # show what would change
  pwsh scripts/azure/deploy.ps1 -MailDriver smtp -MailFrom "Sakthi Pharma <no-reply@sakthipharma.in>"
#>
[CmdletBinding()]
param(
  [string]$EnvName = 'prod',
  [string]$ResourceGroup,
  [string]$Location,
  [string]$CustomDomain,
  [switch]$CertReady,
  [ValidateSet('console', 'smtp')][string]$MailDriver,
  [string]$MailFrom,
  [switch]$ResetSmtp,
  [Nullable[bool]]$AllowSignup,
  [string]$PgSku,
  [ValidateSet('Burstable', 'GeneralPurpose', 'MemoryOptimized')][string]$PgTier,
  [ValidateSet('Disabled', 'ZoneRedundant', 'SameZone')][string]$PgHighAvailability,
  [Nullable[int]]$MinReplicas,
  [switch]$LocalDocker,
  [switch]$NoRelease,
  [switch]$WhatIf,
  [switch]$Yes
)
. "$PSScriptRoot/common.ps1"

$acct = Assert-AzCli
$sub = $acct.id

# ───────── settings (non-secret, committed in infra/azure/env/<env>.settings.json) ─────────
$s = Get-Settings $EnvName
if ($s.ContainsKey('subscriptionId') -and $s.subscriptionId -ne $sub) {
  # Same environment name in another subscription (e.g. the move to the company account): start its web address afresh.
  Write-Note "settings were for subscription $($s.subscriptionId); this is $sub — custom domain will need bind-domain.ps1 here"
  $s.customDomain = ''; $s.customDomainCertReady = $false; $s.Remove('lastRelease')
}
$s.subscriptionId = $sub
function Pick($value, $key, $default) { if ($null -ne $value -and "$value" -ne '') { $s[$key] = $value } elseif (-not $s.ContainsKey($key)) { $s[$key] = $default } }
Pick $ResourceGroup 'resourceGroup' "rg-medstar-$EnvName"
Pick $Location 'location' 'centralindia'
Pick $MailDriver 'mailDriver' 'console'
Pick $MailFrom 'mailFrom' 'MedStar <no-reply@medstar.local>'
Pick $AllowSignup 'allowSignup' $true
Pick $PgSku 'pgSku' 'Standard_B1ms'
Pick $PgTier 'pgTier' 'Burstable'
Pick $PgHighAvailability 'pgHighAvailability' 'Disabled'
Pick $MinReplicas 'minReplicas' 1
if ($PSBoundParameters.ContainsKey('CustomDomain')) { $s.customDomain = $CustomDomain; if (-not $CertReady) { $s.customDomainCertReady = $false } }
if ($CertReady) { $s.customDomainCertReady = $true }
if (-not $s.ContainsKey('customDomain')) { $s.customDomain = '' }
if (-not $s.ContainsKey('customDomainCertReady')) { $s.customDomainCertReady = $false }
$rg = $s.resourceGroup

Write-Host @"
MedStar → Azure
  subscription : $($acct.name) ($sub)
  tenant       : $($acct.tenantId)
  environment  : $EnvName   resource group: $rg   region: $($s.location)
  database     : $($s.pgSku) ($($s.pgTier)), high availability: $($s.pgHighAvailability)
  web address  : $(if ($s.customDomain) { "https://$($s.customDomain)" + $(if ($s.customDomainCertReady) { '' } else { ' (certificate pending)' }) } else { 'Azure default (add your own with bind-domain.ps1)' })
"@
if (-not $Yes -and -not $WhatIf) {
  if ((Read-Host 'Deploy to this subscription? Type yes') -ne 'yes') { throw 'Cancelled' }
}

Write-Step "Resource group $rg"
Invoke-Az @('group', 'create', '-n', $rg, '-l', $s.location, '--tags', 'app=medstar-pharma-suite', "env=$EnvName", '--subscription', $sub, '--query', 'properties.provisioningState', '-o', 'tsv') -Raw | ForEach-Object { Write-Ok $_ }

# ───────── secrets: reuse from Key Vault, generate on the first run ─────────
Write-Step 'Secrets'
$prev = Get-DeployOutputs $rg $sub
$pgAdminPassword = $null; $apiDbPassword = $null; $appSecret = $null; $smtpUrl = ''
if ($prev -and $prev.keyVaultName) {
  $pgAdminUrl = Get-VaultSecret $prev.keyVaultName 'migration-database-url' $sub
  $apiDbPassword = Get-VaultSecret $prev.keyVaultName 'api-db-password' $sub
  $appSecret = Get-VaultSecret $prev.keyVaultName 'app-secret' $sub
  $smtpPrev = Get-VaultSecret $prev.keyVaultName 'smtp-url' $sub
  if (-not $pgAdminUrl -or -not $apiDbPassword -or -not $appSecret) {
    throw "Can't read the secrets in Key Vault $($prev.keyVaultName). You need the 'Key Vault Secrets Officer' role on it (deploy.ps1 grants it to whoever ran the first deploy). Ask that person, or add it in the portal: Key Vault → Access control (IAM)."
  }
  $pgAdminPassword = ([uri]$pgAdminUrl).UserInfo.Split(':', 2)[1]
  if ($smtpPrev -and $smtpPrev -ne 'unused' -and -not $ResetSmtp) { $smtpUrl = $smtpPrev }
  Write-Ok "reusing the passwords in $($prev.keyVaultName)"
} else {
  $pgAdminPassword = New-Password 32
  $apiDbPassword = New-Password 32
  $appSecret = New-Password 48
  Write-Ok 'generated new database and app passwords (stored only in Key Vault)'
}
if ($s.mailDriver -eq 'smtp' -and -not $smtpUrl) {
  Write-Host '  Enter the SMTP address for sign-in emails, e.g. smtps://user:password@smtp.zoho.in:465 (input hidden)'
  $smtpUrl = ConvertFrom-SecureText (Read-Host '  SMTP URL' -AsSecureString)
  if ($smtpUrl -notmatch '^smtps?://') { throw 'SMTP URL must start with smtp:// or smtps://' }
}

$me = Invoke-Az @('ad', 'signed-in-user', 'show', '--query', 'id', '-o', 'tsv') -Raw -AllowFail
if (-not $me) { Write-Warning 'Could not read your user id (signed in as a service principal?). You will not get Key Vault/Blob data access from this run.' }

# ───────── what is running now ─────────
$appsExist = $false; $currentTag = 'latest'
if ($prev) {
  $img = Invoke-Az @('containerapp', 'show', '-g', $rg, '-n', $prev.apiApp, '--subscription', $sub, '--query', 'properties.template.containers[0].image', '-o', 'tsv') -Raw -AllowFail
  if ($img) { $appsExist = $true; $currentTag = $img.Split(':')[-1] }
}

function Deploy-Template([bool]$deployApps, [string]$tag, [switch]$Preview) {
  $p = @{
    '$schema' = 'https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#'
    contentVersion = '1.0.0.0'
    parameters = @{
      envName = @{ value = $EnvName }
      location = @{ value = $s.location }
      deployApps = @{ value = $deployApps }
      imageTag = @{ value = $tag }
      pgAdminPassword = @{ value = $pgAdminPassword }
      apiDbPassword = @{ value = $apiDbPassword }
      appSecret = @{ value = $appSecret }
      pgSku = @{ value = $s.pgSku }
      pgTier = @{ value = $s.pgTier }
      pgHighAvailability = @{ value = $s.pgHighAvailability }
      customDomain = @{ value = $s.customDomain }
      customDomainCertReady = @{ value = [bool]$s.customDomainCertReady }
      mailDriver = @{ value = $s.mailDriver }
      smtpUrl = @{ value = $smtpUrl }
      mailFrom = @{ value = $s.mailFrom }
      allowSignup = @{ value = [bool]$s.allowSignup }
      minReplicas = @{ value = [int]$s.minReplicas }
      deployerObjectId = @{ value = $(if ($me) { $me } else { '' }) }
    }
  }
  # Secrets go through a temporary file readable only by you, never the command line.
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) "medstar-params-$([guid]::NewGuid()).json"
  try {
    $p | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 $tmp
    if (-not $IsWindows) { & chmod 600 $tmp }
    if ($Preview) {
      & az deployment group what-if -g $rg -n medstar --subscription $sub --template-file $Bicep --parameters "@$tmp" | Out-Host
      return
    }
    for ($try = 1; $try -le 2; $try++) {
      $r = Invoke-Az @('deployment', 'group', 'create', '-g', $rg, '-n', 'medstar', '--subscription', $sub, '--template-file', $Bicep, '--parameters', "@$tmp", '--query', 'properties.provisioningState', '-o', 'tsv') -Raw -AllowFail
      if ($r -eq 'Succeeded') { Write-Ok "infrastructure deployed (apps: $deployApps, image: $tag)"; return }
      # New role assignments can take a minute to reach Key Vault / the registry; one retry covers it.
      if ($try -eq 1) { Write-Note 'deployment did not finish cleanly; waiting 60 s for new permissions to spread, then retrying'; Start-Sleep -Seconds 60 }
    }
    throw "Deployment failed. Details: az deployment operation group list -g $rg -n medstar --query ""[?properties.provisioningState=='Failed'].properties.statusMessage"""
  } finally { Remove-Item $tmp -ErrorAction SilentlyContinue }
}

if ($WhatIf) { Write-Step 'What would change'; Deploy-Template $appsExist $currentTag -Preview; return }

Write-Step 'Infrastructure (first run takes 10–15 minutes, mostly PostgreSQL)'
Deploy-Template $appsExist $currentTag
Save-Settings $EnvName $s
$o = Get-DeployOutputs $rg $sub

if ($NoRelease) { Write-Host "`nInfrastructure updated. Site: $($o.webUrl)" -ForegroundColor Green; return }

if ($appsExist) {
  & "$PSScriptRoot/release.ps1" -EnvName $EnvName -ResourceGroup $rg -Subscription $sub -LocalDocker:$LocalDocker -Yes
} else {
  Write-Step 'First release: building images'
  $tag = & "$PSScriptRoot/release.ps1" -EnvName $EnvName -ResourceGroup $rg -Subscription $sub -LocalDocker:$LocalDocker -BuildOnly -Yes
  $tag = @($tag)[-1]
  Write-Step 'Creating the apps'
  Deploy-Template $true $tag
  $o = Get-DeployOutputs $rg $sub
  Write-Step 'Creating the database schema'
  Invoke-MigrationJob $rg $o.migrateJob $null $sub
  # The API refuses to start until the schema exists, so restart it now that it does.
  $rev = Invoke-Az @('containerapp', 'show', '-g', $rg, '-n', $o.apiApp, '--subscription', $sub, '--query', 'properties.latestRevisionName', '-o', 'tsv') -Raw
  Invoke-Az @('containerapp', 'revision', 'restart', '-g', $rg, '-n', $o.apiApp, '--revision', $rev, '--subscription', $sub) -Raw | Out-Null
  Write-Step 'Checking the live site'
  $h = Test-Url "$($o.webDefaultUrl)/api/health"
  if ($h) { Write-Ok "healthy: $($h.Content)" } else { Write-Warning "Not healthy yet. Logs: az containerapp logs show -g $rg -n $($o.apiApp) --tail 50" }
  $s.lastRelease = @{ tag = $tag; at = (Get-Date).ToUniversalTime().ToString('o') }
  Save-Settings $EnvName $s
}

Write-Host @"

Done. MedStar is at $($o.webUrl)
Next:
  • Sign up there as the owner and set up the pharmacy. Then close public sign-up (invited staff can still join):
      pwsh scripts/azure/deploy.ps1 -AllowSignup `$false -NoRelease
  • Your own web address: pwsh scripts/azure/bind-domain.ps1 -Domain app.yourpharmacy.in
  • Sign-in emails: until SMTP is set (-MailDriver smtp), codes appear only in the logs:
      az containerapp logs show -g $rg -n $($o.apiApp) --tail 100 | Select-String 'MedStar code'
"@ -ForegroundColor Green
