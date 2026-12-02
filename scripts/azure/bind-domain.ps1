<#
.SYNOPSIS
  Puts MedStar on your own web address (e.g. app.sakthipharma.in) with a free, auto-renewing certificate.
  Use a sub-domain (app.…), not the bare domain. Run it once; it waits for DNS and the certificate.

.EXAMPLE
  pwsh scripts/azure/bind-domain.ps1 -Domain app.sakthipharma.in
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+(\.[a-z0-9-]+){2,}$')][string]$Domain,
  [string]$EnvName = 'prod'
)
. "$PSScriptRoot/common.ps1"

$acct = Assert-AzCli
$s = Get-Settings $EnvName
if (-not $s.resourceGroup) { throw 'Run deploy.ps1 first.' }
$o = Get-DeployOutputs $s.resourceGroup $acct.id
$target = ([uri]$o.webDefaultUrl).Host
$host1 = $Domain.Split('.')[0]

Write-Host @"
Add these two records at your domain registrar (GoDaddy, Hostinger, BigRock…), in the DNS settings of $($Domain.Substring($host1.Length + 1)):

  Type   Name             Value
  CNAME  $host1$(' ' * [Math]::Max(1, 16 - $host1.Length))$target
  TXT    asuid.$host1$(' ' * [Math]::Max(1, 10 - $host1.Length))$($o.customDomainVerificationId)

(TTL: 600 or the lowest offered.)
"@ -ForegroundColor Yellow
Read-Host 'Press Enter once both records are saved'

Write-Step 'Waiting for DNS'
$deadline = (Get-Date).AddMinutes(30)
while ($true) {
  $cnameOk = $false; $txtOk = $false
  try {
    if (Get-Command Resolve-DnsName -ErrorAction SilentlyContinue) {
      $cnameOk = @(Resolve-DnsName $Domain -Type CNAME -DnsOnly -ErrorAction Stop | Where-Object { $_.NameHost -eq $target }).Count -gt 0
      $txtOk = @(Resolve-DnsName "asuid.$Domain" -Type TXT -DnsOnly -ErrorAction Stop | Where-Object { $_.Strings -contains $o.customDomainVerificationId }).Count -gt 0
    } else {
      $cnameOk = ((& nslookup -type=CNAME $Domain 2>$null) -join ' ') -match [regex]::Escape($target)
      $txtOk = ((& nslookup -type=TXT "asuid.$Domain" 2>$null) -join ' ') -match [regex]::Escape($o.customDomainVerificationId)
    }
  } catch { }
  if ($cnameOk -and $txtOk) { Write-Ok 'both records found'; break }
  if ((Get-Date) -gt $deadline) { throw 'DNS records not visible after 30 minutes. Check the names and values, then run this again.' }
  Write-Note "CNAME: $cnameOk  TXT: $txtOk — checking again in 30 s"
  Start-Sleep -Seconds 30
}

Write-Step 'Adding the address and requesting the certificate'
& "$PSScriptRoot/deploy.ps1" -EnvName $EnvName -CustomDomain $Domain -NoRelease -Yes

Write-Step 'Waiting for the certificate (usually 5–20 minutes)'
$deadline = (Get-Date).AddMinutes(45)
do {
  Start-Sleep -Seconds 30
  $state = Invoke-Az @('containerapp', 'env', 'certificate', 'list', '-g', $s.resourceGroup, '-n', $o.environmentName, '--managed-certificates-only', '--query', "[?properties.subjectName=='$Domain'].properties.provisioningState | [0]", '-o', 'tsv') -Raw -AllowFail
  Write-Note "certificate: $state"
} while ($state -ne 'Succeeded' -and $state -ne 'Failed' -and (Get-Date) -lt $deadline)
if ($state -ne 'Succeeded') { throw "Certificate $state. Check that the CNAME points to $target (not proxied through Cloudflare), then run this again." }

& "$PSScriptRoot/deploy.ps1" -EnvName $EnvName -CertReady -NoRelease -Yes
$h = Test-Url "https://$Domain/api/health" 12
if ($h) { Write-Ok "https://$Domain is live" } else { Write-Warning "https://$Domain not answering yet; DNS can take a while to reach every network." }
Write-Host "Install the counter app from https://$Domain on each billing PC (browser menu → Install), so offline billing uses this address from now on." -ForegroundColor Green
