<#
.SYNOPSIS
  Lets GitHub Actions release MedStar to Azure without any stored password (OpenID Connect).
  Creates an Entra app for the repository, trusts GitHub's token for the 'production' environment,
  and gives it Contributor on the MedStar resource group only (no access to roles, other groups or the subscription), plus AcrPush.

.EXAMPLE
  pwsh scripts/azure/setup-github-oidc.ps1 -Repo vrajans/medstar-pharma-suite
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[\w.-]+/[\w.-]+$')][string]$Repo,
  [string]$EnvName = 'prod',
  [string]$GitHubEnvironment = 'production'
)
. "$PSScriptRoot/common.ps1"

$acct = Assert-AzCli
$s = Get-Settings $EnvName
if (-not $s.resourceGroup) { throw 'Run deploy.ps1 first.' }
$o = Get-DeployOutputs $s.resourceGroup $acct.id
$name = "medstar-github-$EnvName"

Write-Step "Entra app $name"
$appId = Invoke-Az @('ad', 'app', 'list', '--display-name', $name, '--query', '[0].appId', '-o', 'tsv') -Raw -AllowFail
if (-not $appId) { $appId = Invoke-Az @('ad', 'app', 'create', '--display-name', $name, '--query', 'appId', '-o', 'tsv') -Raw }
$spId = Invoke-Az @('ad', 'sp', 'list', '--filter', "appId eq '$appId'", '--query', '[0].id', '-o', 'tsv') -Raw -AllowFail
if (-not $spId) { $spId = Invoke-Az @('ad', 'sp', 'create', '--id', $appId, '--query', 'id', '-o', 'tsv') -Raw }
Write-Ok "app $appId"

Write-Step "Trusting GitHub $Repo (environment '$GitHubEnvironment')"
$fc = @{ name = "github-$EnvName"; issuer = 'https://token.actions.githubusercontent.com'; subject = "repo:${Repo}:environment:$GitHubEnvironment"; audiences = @('api://AzureADTokenExchange') }
$tmp = New-TemporaryFile
try {
  $fc | ConvertTo-Json | Set-Content $tmp
  $exists = Invoke-Az @('ad', 'app', 'federated-credential', 'list', '--id', $appId, '--query', "[?name=='$($fc.name)'].name | [0]", '-o', 'tsv') -Raw -AllowFail
  if (-not $exists) { Invoke-Az @('ad', 'app', 'federated-credential', 'create', '--id', $appId, '--parameters', "@$tmp") | Out-Null }
} finally { Remove-Item $tmp }
Write-Ok 'federated credential set'

Write-Step 'Permissions'
$rgId = Invoke-Az @('group', 'show', '-n', $s.resourceGroup, '--query', 'id', '-o', 'tsv') -Raw
$acrId = Invoke-Az @('acr', 'show', '-n', $o.acrName, '--query', 'id', '-o', 'tsv') -Raw
foreach ($ra in @(@('Contributor', $rgId), @('AcrPush', $acrId))) {
  Invoke-Az @('role', 'assignment', 'create', '--assignee-object-id', $spId, '--assignee-principal-type', 'ServicePrincipal', '--role', $ra[0], '--scope', $ra[1]) -AllowFail | Out-Null
  Write-Ok "$($ra[0])"
}

Write-Host @"

In GitHub → $Repo → Settings:
  1. Environments → New environment '$GitHubEnvironment' → add yourself as Required reviewer (every release waits for your OK).
  2. In that environment, add these variables (they are ids, not passwords):
       AZURE_CLIENT_ID        $appId
       AZURE_TENANT_ID        $($acct.tenantId)
       AZURE_SUBSCRIPTION_ID  $($acct.id)
       MEDSTAR_ENV            $EnvName
       AZURE_RESOURCE_GROUP   $($s.resourceGroup)
  3. Copy scripts/deploy/github-workflows/azure-release.yml to .github/workflows/ and push.
Then: Actions → "Release to Azure" → Run workflow.
"@ -ForegroundColor Green
