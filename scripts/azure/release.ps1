<#
.SYNOPSIS
  Ships a new version of MedStar to an Azure environment that deploy.ps1 has already created:
  builds the two images, runs the database migrations with the new image, then switches the apps over.

.EXAMPLE
  pwsh scripts/azure/release.ps1                      # prod, build in Azure (ACR Tasks)
  pwsh scripts/azure/release.ps1 -LocalDocker         # build with Docker Desktop and push
  pwsh scripts/azure/release.ps1 -Tag 3f2a9c1d0e-202612021500 -SkipBuild   # roll back / forward to an existing image
#>
[CmdletBinding()]
param(
  [string]$EnvName = 'prod',
  [string]$ResourceGroup,
  [string]$Subscription,
  [string]$Tag,
  [switch]$LocalDocker,
  [switch]$SkipBuild,
  # Only build and push; print the tag. Used by deploy.ps1 on the very first run.
  [switch]$BuildOnly,
  [switch]$Yes
)
. "$PSScriptRoot/common.ps1"

$acct = Assert-AzCli
$settings = Get-Settings $EnvName
if (-not $ResourceGroup) { $ResourceGroup = $settings.resourceGroup }
if (-not $ResourceGroup) { throw "No resource group. Run deploy.ps1 first (or pass -ResourceGroup)." }
if (-not $Subscription) { $Subscription = $acct.id }
$o = Get-DeployOutputs $ResourceGroup $Subscription
if (-not $o) { throw "No MedStar deployment found in $ResourceGroup. Run scripts/azure/deploy.ps1 first." }

if (-not $Tag) { $Tag = Get-GitTag }
$registry = $o.acrLoginServer
$apiImage = "$registry/medstar-api:$Tag"
$webImage = "$registry/medstar-web:$Tag"

Write-Host "Release $Tag → $EnvName ($ResourceGroup, subscription $($acct.name))"
if (-not $Yes -and -not $BuildOnly) {
  if ((Read-Host 'Continue? Type yes') -ne 'yes') { throw 'Cancelled' }
}

# ───────── build ─────────
function Build-Local {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Docker not found. Install Docker Desktop or drop -LocalDocker to build in Azure.' }
  Invoke-Az @('acr', 'login', '-n', $o.acrName, '--subscription', $Subscription) -Raw | Out-Null
  foreach ($pair in @(@('apps/api/Dockerfile', $apiImage), @('apps/web/Dockerfile', $webImage))) {
    & docker build --platform linux/amd64 -f (Join-Path $RepoRoot $pair[0]) -t $pair[1] $RepoRoot | Out-Host
    if ($LASTEXITCODE) { throw "docker build failed for $($pair[1])" }
    & docker push $pair[1] | Out-Host
    if ($LASTEXITCODE) { throw "docker push failed for $($pair[1])" }
  }
}
function Build-Acr {
  foreach ($pair in @(@('apps/api/Dockerfile', "medstar-api:$Tag"), @('apps/web/Dockerfile', "medstar-web:$Tag"))) {
    & az acr build --registry $o.acrName --subscription $Subscription --image $pair[1] --file $pair[0] --platform linux/amd64 $RepoRoot | Out-Host
    if ($LASTEXITCODE) { return $false }
  }
  return $true
}

if (-not $SkipBuild) {
  Write-Step "Building images $Tag"
  Push-Location $RepoRoot
  try {
    if ($LocalDocker) { Build-Local }
    elseif (-not (Build-Acr)) {
      Write-Warning 'Building in Azure (ACR Tasks) failed — some free/trial subscriptions do not allow it. Trying Docker Desktop instead.'
      Build-Local
    }
  } finally { Pop-Location }
  Write-Ok "pushed $apiImage and $webImage"
}
if ($BuildOnly) { return $Tag }

# ───────── migrate, then switch ─────────
$apiExists = Invoke-Az @('containerapp', 'show', '-g', $ResourceGroup, '-n', $o.apiApp, '--subscription', $Subscription, '--query', 'name', '-o', 'tsv') -Raw -AllowFail
if (-not $apiExists) { throw 'The apps are not deployed yet. Run deploy.ps1 (it creates them on the first run).' }

Write-Step 'Migrating the database with the new image'
Invoke-MigrationJob $ResourceGroup $o.migrateJob $apiImage $Subscription

Write-Step 'Switching the apps to the new version'
Invoke-Az @('containerapp', 'update', '-g', $ResourceGroup, '-n', $o.apiApp, '--image', $apiImage, '--subscription', $Subscription, '--query', 'properties.latestRevisionName', '-o', 'tsv') -Raw | ForEach-Object { Write-Ok "api → $_" }
Invoke-Az @('containerapp', 'update', '-g', $ResourceGroup, '-n', $o.webApp, '--image', $webImage, '--subscription', $Subscription, '--query', 'properties.latestRevisionName', '-o', 'tsv') -Raw | ForEach-Object { Write-Ok "web → $_" }
# Keep the migration job on the same image for the next manual run.
Invoke-Az @('containerapp', 'job', 'update', '-g', $ResourceGroup, '-n', $o.migrateJob, '--image', $apiImage, '--subscription', $Subscription, '--query', 'name', '-o', 'tsv') -Raw | Out-Null

Write-Step 'Checking the live site'
$health = Test-Url "$($o.webUrl)/api/health"
if (-not $health) { $health = Test-Url "$($o.webDefaultUrl)/api/health" 6 }
if ($health) { Write-Ok "healthy: $($health.Content)" } else { Write-Warning "No healthy answer from $($o.webUrl)/api/health yet. Check: az containerapp logs show -g $ResourceGroup -n $($o.apiApp) --tail 50" }

$settings.lastRelease = @{ tag = $Tag; at = (Get-Date).ToUniversalTime().ToString('o') }
Save-Settings $EnvName $settings
Write-Host "`nReleased $Tag. Roll back with: pwsh scripts/azure/release.ps1 -SkipBuild -Tag <previous tag>" -ForegroundColor Green
