<#
.SYNOPSIS
  Moves a live MedStar environment to another Azure subscription — e.g. from the personal free account
  to the company's Microsoft for Startups subscription — and proves nothing was lost.

.DESCRIPTION
  Before you run it:
    1. az login            (personal account)          and
       az login --tenant <company tenant id>            (company account) — the CLI keeps both sign-ins.
    2. In the company subscription:  pwsh scripts/azure/deploy.ps1   (same code version as the old one).
       It creates an empty MedStar there. Do not sign up or enter any data in it.
    3. Docker Desktop running (the script uses the official postgres:16 image for pg_dump / pg_restore).

  What it does:
    • checks both environments run the same database version and that the new one is still empty
    • (real move only) takes the old site offline — make sure every counter is online with no unsynced bills first
    • opens each database to YOUR IP address only, for the duration of the move, then closes it again
    • copies the database (pg_dump → pg_restore) and re-applies the role setup
    • compares a fingerprint of both databases: every table's row count, stock units, journal debits/credits,
      sales total, last bill time — the move fails if anything differs
    • copies every prescription / bill file server-side (Blob → Blob) and compares names and sizes
    • starts the new API and checks the site answers
  Run with -Rehearsal first: same steps, but the old site stays online and nothing about it changes.

  Afterwards: point your web address at the new site (pwsh scripts/azure/bind-domain.ps1 in the company
  subscription), keep the old resource group stopped for a week, then delete it.

.EXAMPLE
  pwsh scripts/azure/move-environment.ps1 -SourceSubscription <personal-sub-id> -TargetSubscription <company-sub-id> -Rehearsal
  pwsh scripts/azure/move-environment.ps1 -SourceSubscription <personal-sub-id> -TargetSubscription <company-sub-id>
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$SourceSubscription,
  [string]$SourceResourceGroup = 'rg-medstar-prod',
  [Parameter(Mandatory)][string]$TargetSubscription,
  [string]$TargetResourceGroup = 'rg-medstar-prod',
  [switch]$Rehearsal,
  # Overwrite a target that already has data (only for repeating a rehearsal into the same target).
  [switch]$AllowNonEmptyTarget,
  [switch]$KeepDump,
  # This computer's public IP, if it can't be detected automatically.
  [string]$MyIp
)
. "$PSScriptRoot/common.ps1"

Assert-AzCli | Out-Null
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Docker Desktop is needed (it runs pg_dump/pg_restore). Start it and try again.' }
& docker info *> $null
if ($LASTEXITCODE) { throw 'Docker is installed but not running. Start Docker Desktop.' }

$src = Get-DeployOutputs $SourceResourceGroup $SourceSubscription
$tgt = Get-DeployOutputs $TargetResourceGroup $TargetSubscription
if (-not $src) { throw "No MedStar deployment in $SourceResourceGroup / $SourceSubscription (are you signed in to that tenant? az login --tenant …)" }
if (-not $tgt) { throw "No MedStar deployment in $TargetResourceGroup / $TargetSubscription. Run deploy.ps1 in the company subscription first." }
if ($SourceSubscription -eq $TargetSubscription -and $SourceResourceGroup -eq $TargetResourceGroup) { throw 'Source and target are the same.' }

$mode = if ($Rehearsal) { 'REHEARSAL (old site stays online)' } else { 'REAL MOVE (old site goes offline)' }
Write-Host @"
$mode
  from: $($src.postgresServer) / $($src.storageAccount)   [$SourceSubscription]
  to  : $($tgt.postgresServer) / $($tgt.storageAccount)   [$TargetSubscription]
"@ -ForegroundColor Yellow
if (-not $Rehearsal) {
  Write-Host 'Before you continue: every counter online, all offline bills synced (the POS shows no pending bills), shops closed.' -ForegroundColor Yellow
}
if ((Read-Host 'Type yes to start') -ne 'yes') { throw 'Cancelled' }

$work = Join-Path ([System.IO.Path]::GetTempPath()) "medstar-move-$((Get-Date).ToString('yyyyMMdd-HHmmss'))"
New-Item -ItemType Directory -Path $work | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'verify.sql') $work
Copy-Item (Join-Path $RepoRoot 'db/bootstrap/plain-postgres.sql') $work
if (-not $MyIp) {
  foreach ($svc in @('https://api.ipify.org', 'https://ifconfig.me/ip', 'https://icanhazip.com')) {
    try { $MyIp = (Invoke-RestMethod -Uri $svc -TimeoutSec 10).ToString().Trim(); if ($MyIp -match '^\d{1,3}(\.\d{1,3}){3}$') { break } } catch { $MyIp = $null }
  }
  if (-not $MyIp) { throw 'Could not find this computer''s public IP. Pass it with -MyIp (search "what is my ip").' }
}
$myIp = $MyIp
$opened = @()
$srcWebDisabled = $false
$tgtRevision = $null
$completed = $false

function Write-PgEnv([string]$file, [string]$url) {
  $u = [uri]$url
  $user, $pw = $u.UserInfo.Split(':', 2)
  @("PGHOST=$($u.Host)", "PGPORT=$(if ($u.Port -gt 0) { $u.Port } else { 5432 })", "PGUSER=$([uri]::UnescapeDataString($user))",
    "PGPASSWORD=$([uri]::UnescapeDataString($pw))", "PGDATABASE=$($u.AbsolutePath.TrimStart('/'))", 'PGSSLMODE=require', 'PGCONNECT_TIMEOUT=20') |
    Set-Content -Encoding ascii (Join-Path $work $file)
}
# Runs a postgres:16 client tool with the connection in an env-file (passwords never on the command line).
function Invoke-Pg([string]$envFile, [string[]]$cmd) {
  $out = & docker run --rm --env-file (Join-Path $work $envFile) -v "${work}:/work" postgres:16 @cmd 2>&1
  $stdout = ($out | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }) -join "`n"
  if ($LASTEXITCODE) { throw "$($cmd[0]) failed:`n$($out -join "`n")" }
  return $stdout
}
$tgtMinReplicas = $null
function Stop-TargetApi {
  # Deactivate the running revision; if Azure refuses (single-revision mode), scale to zero and wait.
  $script:tgtRevision = Invoke-Az @('containerapp', 'show', '-g', $TargetResourceGroup, '-n', $tgt.apiApp, '--subscription', $TargetSubscription, '--query', 'properties.latestRevisionName', '-o', 'tsv') -Raw
  $ok = Invoke-Az @('containerapp', 'revision', 'deactivate', '-g', $TargetResourceGroup, '-n', $tgt.apiApp, '--revision', $script:tgtRevision, '--subscription', $TargetSubscription) -Raw -AllowFail
  if ($null -eq $ok) {
    $script:tgtMinReplicas = Invoke-Az @('containerapp', 'show', '-g', $TargetResourceGroup, '-n', $tgt.apiApp, '--subscription', $TargetSubscription, '--query', 'properties.template.scale.minReplicas', '-o', 'tsv') -Raw
    Invoke-Az @('containerapp', 'update', '-g', $TargetResourceGroup, '-n', $tgt.apiApp, '--subscription', $TargetSubscription, '--min-replicas', '0', '--query', 'name', '-o', 'tsv') -Raw | Out-Null
    $deadline = (Get-Date).AddMinutes(12)
    do {
      Start-Sleep -Seconds 20
      $n = @(Invoke-Az @('containerapp', 'replica', 'list', '-g', $TargetResourceGroup, '-n', $tgt.apiApp, '--subscription', $TargetSubscription, '--query', '[].name') -AllowFail).Count
      Write-Note "new API replicas still running: $n"
    } while ($n -gt 0 -and (Get-Date) -lt $deadline)
  }
  Start-Sleep -Seconds 10
}
function Start-TargetApi {
  if ($null -ne $script:tgtMinReplicas) {
    Invoke-Az @('containerapp', 'update', '-g', $TargetResourceGroup, '-n', $tgt.apiApp, '--subscription', $TargetSubscription, '--min-replicas', "$($script:tgtMinReplicas)", '--query', 'name', '-o', 'tsv') -Raw -AllowFail | Out-Null
    $script:tgtMinReplicas = $null
  }
  if ($script:tgtRevision) {
    Invoke-Az @('containerapp', 'revision', 'activate', '-g', $TargetResourceGroup, '-n', $tgt.apiApp, '--revision', $script:tgtRevision, '--subscription', $TargetSubscription) -Raw -AllowFail | Out-Null
    Invoke-Az @('containerapp', 'revision', 'restart', '-g', $TargetResourceGroup, '-n', $tgt.apiApp, '--revision', $script:tgtRevision, '--subscription', $TargetSubscription) -Raw -AllowFail | Out-Null
    $script:tgtRevision = $null
  }
}
function Open-Db($o, [string]$sub, [string]$rg) {
  Invoke-Az @('postgres', 'flexible-server', 'update', '-g', $rg, '-n', $o.postgresServer, '--subscription', $sub, '--public-access', 'Enabled', '--query', 'name', '-o', 'tsv') -Raw | Out-Null
  Invoke-Az @('postgres', 'flexible-server', 'firewall-rule', 'create', '-g', $rg, '-n', $o.postgresServer, '--subscription', $sub, '--rule-name', 'medstar-move', '--start-ip-address', $myIp, '--end-ip-address', $myIp) | Out-Null
  $script:opened += , @($o, $sub, $rg)
  Write-Ok "$($o.postgresServer) reachable from $myIp only"
}
function Close-Db($o, [string]$sub, [string]$rg) {
  Invoke-Az @('postgres', 'flexible-server', 'firewall-rule', 'delete', '-g', $rg, '-n', $o.postgresServer, '--subscription', $sub, '--rule-name', 'medstar-move', '--yes') -AllowFail | Out-Null
  Invoke-Az @('postgres', 'flexible-server', 'update', '-g', $rg, '-n', $o.postgresServer, '--subscription', $sub, '--public-access', 'Disabled', '--query', 'name', '-o', 'tsv') -Raw -AllowFail | Out-Null
  Write-Ok "$($o.postgresServer) private again"
}

Write-Step 'Getting the PostgreSQL 16 tools (Docker image)'
& docker pull -q postgres:16 | Out-Host
if ($LASTEXITCODE) { throw 'Could not pull the postgres:16 image (Docker Hub reachable?)' }

try {
  Write-Step 'Reading the database passwords from both Key Vaults'
  $srcUrl = Get-VaultSecret $src.keyVaultName 'migration-database-url' $SourceSubscription
  $tgtUrl = Get-VaultSecret $tgt.keyVaultName 'migration-database-url' $TargetSubscription
  if (-not $srcUrl -or -not $tgtUrl) { throw 'Could not read migration-database-url from a Key Vault. The person running this needs Key Vault Secrets Officer on both (deploy.ps1 grants it to whoever deployed).' }
  Write-PgEnv 'src.env' $srcUrl
  Write-PgEnv 'tgt.env' $tgtUrl
  $tgtMaint = $tgtUrl -replace '/medstar$', '/postgres'
  Write-PgEnv 'tgt-maint.env' $tgtMaint
  $targetDb = ([uri]$tgtUrl).AbsolutePath.TrimStart('/')
  Write-Ok 'ok'

  Write-Step 'Opening both databases to this computer only'
  Open-Db $src $SourceSubscription $SourceResourceGroup
  Open-Db $tgt $TargetSubscription $TargetResourceGroup
  Start-Sleep -Seconds 20

  Write-Step 'Pre-flight checks'
  $srcVer = Invoke-Pg 'src.env' @('psql', '-tAc', 'select max(version) from medstar_meta.schema_migrations')
  $tgtVer = Invoke-Pg 'tgt.env' @('psql', '-tAc', 'select max(version) from medstar_meta.schema_migrations')
  if ($srcVer.Trim() -ne $tgtVer.Trim()) { throw "Database versions differ (old $srcVer, new $tgtVer). Release the same version to both first (release.ps1 -SkipBuild -Tag <old tag> in the company subscription, after pushing that image)." }
  Write-Ok "both at database version $($srcVer.Trim())"
  $tgtOrgs = [int](Invoke-Pg 'tgt.env' @('psql', '-tAc', 'select count(*) from public.orgs')).Trim()
  if ($tgtOrgs -gt 0 -and -not $AllowNonEmptyTarget) { throw "The new database already has $tgtOrgs pharmacy(ies). Refusing to overwrite. (Repeating a rehearsal? add -AllowNonEmptyTarget.)" }
  if ($tgtOrgs -gt 0) { Write-Note "replacing the earlier copy in the new database ($tgtOrgs pharmacies)" } else { Write-Ok 'new database is empty' }

  if (-not $Rehearsal) {
    Write-Step 'Taking the old site offline'
    Invoke-Az @('containerapp', 'ingress', 'disable', '-g', $SourceResourceGroup, '-n', $src.webApp, '--subscription', $SourceSubscription) | Out-Null
    $srcWebDisabled = $true
    Start-Sleep -Seconds 30
    Write-Ok "$($src.webDefaultUrl) no longer reachable"
  }

  Write-Step 'Stopping the new API while its database is replaced'
  Stop-TargetApi
  Write-Ok 'new API stopped'

  Write-Step 'Copying the database'
  Invoke-Pg 'src.env' @('pg_dump', '-Fc', '--no-owner', '-f', '/work/medstar.dump') | Out-Null
  $size = [Math]::Round((Get-Item (Join-Path $work 'medstar.dump')).Length / 1MB, 1)
  Write-Ok "dumped ($size MB)"
  try { Invoke-Pg 'tgt-maint.env' @('psql', '-v', 'ON_ERROR_STOP=1', '-c', "drop database if exists $targetDb") | Out-Null }
  catch { Invoke-Pg 'tgt-maint.env' @('psql', '-v', 'ON_ERROR_STOP=1', '-c', "drop database if exists $targetDb with (force)") | Out-Null }
  Invoke-Pg 'tgt-maint.env' @('psql', '-v', 'ON_ERROR_STOP=1', '-c', "create database $targetDb") | Out-Null
  # Default privileges belong to the old administrator; bootstrap re-creates them for the new one.
  Invoke-Pg 'tgt.env' @('sh', '-c', 'pg_restore -l /work/medstar.dump | grep -v "DEFAULT ACL" > /work/restore.list') | Out-Null
  Invoke-Pg 'tgt.env' @('pg_restore', '--no-owner', '--no-comments', '--exit-on-error', '-d', $targetDb, '-L', '/work/restore.list', '/work/medstar.dump') | Out-Null
  Invoke-Pg 'tgt.env' @('psql', '-v', 'ON_ERROR_STOP=1', '-q', '-f', '/work/plain-postgres.sql') | Out-Null
  Write-Ok 'restored'

  Write-Step 'Comparing the two databases'
  $fpSrc = Invoke-Pg 'src.env' @('psql', '-tA', '-f', '/work/verify.sql')
  $fpTgt = Invoke-Pg 'tgt.env' @('psql', '-tA', '-f', '/work/verify.sql')
  if ($fpSrc.Trim() -ne $fpTgt.Trim()) {
    $fpSrc | Set-Content (Join-Path $work 'fingerprint-old.json'); $fpTgt | Set-Content (Join-Path $work 'fingerprint-new.json')
    throw "The databases differ — the move is NOT complete. Compare $work\fingerprint-old.json and fingerprint-new.json."
  }
  $fp = $fpSrc | ConvertFrom-Json
  $rows = ($fp.rows.PSObject.Properties | Measure-Object -Property Value -Sum).Sum
  Write-Ok "identical: $rows rows in $(@($fp.rows.PSObject.Properties).Count) tables, stock $($fp.stock_units) units, journal Dr $($fp.journal_debit_paise) = Cr $($fp.journal_credit_paise) paise, last bill $($fp.last_bill_at)"

  Write-Step 'Copying prescription and bill files'
  $sas = Invoke-Az @('storage', 'container', 'generate-sas', '--account-name', $src.storageAccount, '--name', $src.filesContainer, '--subscription', $SourceSubscription,
    '--permissions', 'rl', '--expiry', (Get-Date).ToUniversalTime().AddHours(4).ToString('yyyy-MM-ddTHH:mmZ'), '--auth-mode', 'login', '--as-user', '--https-only', '-o', 'tsv') -Raw
  $srcBlobs = @(Invoke-Az @('storage', 'blob', 'list', '--account-name', $src.storageAccount, '-c', $src.filesContainer, '--subscription', $SourceSubscription, '--auth-mode', 'login', '--num-results', '*', '--query', '[].{n:name,s:properties.contentLength}'))
  if ($srcBlobs.Count -gt 0) {
    Invoke-Az @('storage', 'blob', 'copy', 'start-batch', '--account-name', $tgt.storageAccount, '--destination-container', $tgt.filesContainer, '--subscription', $TargetSubscription, '--auth-mode', 'login',
      '--source-account-name', $src.storageAccount, '--source-container', $src.filesContainer, '--source-sas', $sas) | Out-Null
    $deadline = (Get-Date).AddMinutes(30)
    do {
      Start-Sleep -Seconds 10
      $tgtBlobs = @(Invoke-Az @('storage', 'blob', 'list', '--account-name', $tgt.storageAccount, '-c', $tgt.filesContainer, '--subscription', $TargetSubscription, '--auth-mode', 'login', '--num-results', '*', '--query', '[].{n:name,s:properties.contentLength,c:properties.copy.status}'))
      $pending = @($tgtBlobs | Where-Object { $_.c -eq 'pending' }).Count
      Write-Note "$($tgtBlobs.Count)/$($srcBlobs.Count) files, $pending still copying"
    } while (($pending -gt 0 -or $tgtBlobs.Count -lt $srcBlobs.Count) -and (Get-Date) -lt $deadline)
    $want = $srcBlobs | ForEach-Object { "$($_.n)|$($_.s)" } | Sort-Object
    $have = $tgtBlobs | Where-Object { $_.c -in @('success', $null) } | ForEach-Object { "$($_.n)|$($_.s)" } | Sort-Object
    $missing = @(Compare-Object $want $have | Where-Object SideIndicator -eq '<=')
    if ($missing.Count) { throw "$($missing.Count) file(s) did not copy, e.g. $($missing[0].InputObject). Run the script again with -AllowNonEmptyTarget." }
  }
  Write-Ok "$($srcBlobs.Count) file(s) copied, names and sizes match"

  Write-Step 'Starting the new API'
  Start-TargetApi
  $h = Test-Url "$($tgt.webDefaultUrl)/api/health" 18
  if (-not $h) { throw "The new site did not answer at $($tgt.webDefaultUrl)/api/health. Logs: az containerapp logs show -g $TargetResourceGroup -n $($tgt.apiApp) --subscription $TargetSubscription --tail 50" }
  Write-Ok "new site healthy: $($tgt.webDefaultUrl)"
  $completed = $true
}
finally {
  # Failed half-way: bring the new API back as it was so the environment is not left stopped.
  if (-not $completed) { Start-TargetApi }
  foreach ($x in $opened) { Close-Db $x[0] $x[1] $x[2] }
  if ($KeepDump) { Write-Warning "Dump kept at $work (contains patient data — delete it when done)." }
  else { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue }
  if ($srcWebDisabled -and -not $completed) { Write-Warning "The old site is still offline. To bring it back: az containerapp ingress enable -g $SourceResourceGroup -n $($src.webApp) --type external --target-port 3000 --subscription $SourceSubscription" }
}

if ($Rehearsal) {
  Write-Host @"

Rehearsal passed. The old site was never touched; the new one now holds a copy of today's data.
Open $($tgt.webDefaultUrl), sign in with your usual account and click through a few screens.
For the real move, run again without -Rehearsal and with -AllowNonEmptyTarget (it replaces this copy).
"@ -ForegroundColor Green
} else {
  Write-Host @"

Moved. Last step — point your web address at the new site (signed in to the company subscription):
  az account set --subscription $TargetSubscription
  pwsh scripts/azure/bind-domain.ps1 -Domain <your app address>
It shows the new CNAME and TXT values; the old site stays offline. After a week of normal running:
  az group delete -n $SourceResourceGroup --subscription $SourceSubscription
"@ -ForegroundColor Green
}
