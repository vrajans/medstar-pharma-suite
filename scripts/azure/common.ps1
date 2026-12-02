# Shared helpers for the MedStar Azure scripts. Dot-source it:  . "$PSScriptRoot/common.ps1"
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

$script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$script:Bicep = Join-Path $RepoRoot 'infra/azure/main.bicep'

function Write-Step([string]$msg) { Write-Host "`n▶ $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg) { Write-Host "  ✓ $msg" -ForegroundColor Green }
function Write-Note([string]$msg) { Write-Host "  · $msg" -ForegroundColor DarkGray }

if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'Use PowerShell 7 (pwsh). Install: winget install Microsoft.PowerShell' }

# Runs az and returns parsed JSON (or text with -Raw). Throws with az's own message on failure.
# Call as:  Invoke-Az @('group', 'show', '-n', $rg) [-Raw] [-AllowFail]
function Invoke-Az {
  param([Parameter(Mandatory, Position = 0)][string[]]$AzArgs, [switch]$Raw, [switch]$AllowFail)
  $out = & az @AzArgs 2>&1
  $code = $LASTEXITCODE
  $text = ($out | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }) -join "`n"
  $err = ($out | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] }) -join "`n"
  if ($code -ne 0) {
    if ($AllowFail) { return $null }
    throw "az $($AzArgs[0..([Math]::Min(3, $AzArgs.Count - 1))] -join ' ') failed:`n$err"
  }
  if ($Raw) { return $text.Trim() }
  if ([string]::IsNullOrWhiteSpace($text)) { return $null }
  return $text | ConvertFrom-Json
}

function Assert-AzCli {
  if (-not (Get-Command az -ErrorAction SilentlyContinue)) { throw 'Azure CLI not found. Install: winget install Microsoft.AzureCLI  — then: az login' }
  $acct = Invoke-Az @('account', 'show') -AllowFail
  if (-not $acct) { throw 'Not signed in. Run: az login' }
  return $acct
}

# Letters and digits only, so it is safe inside connection strings.
function New-Password([int]$Length = 32) {
  $chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'.ToCharArray()
  $bytes = [byte[]]::new($Length)
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
}

function ConvertFrom-SecureText([securestring]$s) {
  [System.Net.NetworkCredential]::new('', $s).Password
}

# Non-secret settings per environment live in infra/azure/env/<env>.settings.json (safe to commit).
function Get-Settings([string]$EnvName) {
  $f = Join-Path $RepoRoot "infra/azure/env/$EnvName.settings.json"
  if (Test-Path $f) { return Get-Content $f -Raw | ConvertFrom-Json -AsHashtable }
  return @{}
}
function Save-Settings([string]$EnvName, [hashtable]$Settings) {
  $dir = Join-Path $RepoRoot 'infra/azure/env'
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $Settings | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 (Join-Path $dir "$EnvName.settings.json")
}

function Get-VaultSecret([string]$Vault, [string]$Name, [string]$Subscription) {
  $a = @('keyvault', 'secret', 'show', '--vault-name', $Vault, '--name', $Name, '--query', 'value', '-o', 'tsv')
  if ($Subscription) { $a += @('--subscription', $Subscription) }
  Invoke-Az $a -Raw -AllowFail
}

function Get-DeployOutputs([string]$ResourceGroup, [string]$Subscription) {
  $a = @('deployment', 'group', 'show', '-g', $ResourceGroup, '-n', 'medstar', '--query', 'properties.outputs')
  if ($Subscription) { $a += @('--subscription', $Subscription) }
  $o = Invoke-Az $a -AllowFail
  if (-not $o) { return $null }
  $h = @{}
  foreach ($p in $o.PSObject.Properties) { $h[$p.Name] = $p.Value.value }
  return $h
}

function Get-GitTag {
  $sha = (& git -C $RepoRoot rev-parse --short=10 HEAD 2>$null)
  $dirty = (& git -C $RepoRoot status --porcelain 2>$null)
  $stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddHHmm')
  if (-not $sha) { return "build-$stamp" }
  if ($dirty) { return "$sha-dirty-$stamp" }
  return "$sha-$stamp"
}

# Starts the migration job (optionally with a new image) and waits for it to finish.
function Invoke-MigrationJob([string]$ResourceGroup, [string]$Job, [string]$Image, [string]$Subscription) {
  $a = @('containerapp', 'job', 'start', '-g', $ResourceGroup, '-n', $Job)
  if ($Image) { $a += @('--image', $Image) }
  if ($Subscription) { $a += @('--subscription', $Subscription) }
  $exec = Invoke-Az $a
  $name = $exec.name
  Write-Note "migration job execution $name started"
  $deadline = (Get-Date).AddMinutes(15)
  do {
    Start-Sleep -Seconds 10
    $sa = @('containerapp', 'job', 'execution', 'show', '-g', $ResourceGroup, '-n', $Job, '--job-execution-name', $name, '--query', 'properties.status', '-o', 'tsv')
    if ($Subscription) { $sa += @('--subscription', $Subscription) }
    $status = Invoke-Az $sa -Raw -AllowFail
    Write-Note "migration: $status"
  } while ($status -in @('Running', 'Processing', $null, '') -and (Get-Date) -lt $deadline)
  if ($status -ne 'Succeeded') {
    throw "Migration $status. See logs: az containerapp job logs show -g $ResourceGroup -n $Job --execution $name --container migrate"
  }
  Write-Ok 'database migrated'
}

function Test-Url([string]$Url, [int]$Tries = 30) {
  for ($i = 1; $i -le $Tries; $i++) {
    try {
      $r = Invoke-WebRequest -Uri $Url -TimeoutSec 15 -SkipHttpErrorCheck
      if ($r.StatusCode -eq 200) {
        $body = if ($r.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($r.Content) } else { "$($r.Content)" }
        return [pscustomobject]@{ StatusCode = 200; Content = $body }
      }
    } catch { }
    Start-Sleep -Seconds 10
  }
  return $null
}
