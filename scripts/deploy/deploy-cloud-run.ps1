<#
.SYNOPSIS
  Builds and deploys the MedStar API and web app to Google Cloud Run (default region Mumbai, asia-south1).

.DESCRIPTION
  Needs the gcloud CLI, signed in (gcloud auth login) with a project that has billing enabled.
  Secrets are typed in (hidden), written to a temporary file only long enough to upload them to Secret Manager, then deleted.
  Re-run any time to release a new version: it rebuilds both images and rolls both services forward.
  Run database migrations first (pnpm db:migrate, or the "Deploy database" GitHub Action).

.EXAMPLE
  .\scripts\deploy\deploy-cloud-run.ps1 -ProjectId medstar-pilot -Tag v1 -FirstTime
.EXAMPLE
  .\scripts\deploy\deploy-cloud-run.ps1 -ProjectId medstar-pilot -Tag v2
#>
param(
  [Parameter(Mandatory)] [string] $ProjectId,
  [string] $Region = "asia-south1",
  [string] $Tag = (Get-Date -Format "yyyyMMdd-HHmm"),
  [switch] $FirstTime,
  [string] $MailFrom = "MedStar <no-reply@example.in>",
  [ValidateSet("s3", "fs")] [string] $StorageDriver = "s3",
  [string] $S3Endpoint = "",
  [string] $S3Bucket = ""
)
$ErrorActionPreference = "Stop"
function Run { param([string[]] $a) Write-Host "> gcloud $($a -join ' ')" -ForegroundColor DarkGray; & gcloud @a; if ($LASTEXITCODE) { throw "gcloud failed: $($a -join ' ')" } }
function Put-Secret([string] $Name, [string] $Prompt, [switch] $Generate) {
  $exists = (& gcloud secrets list --project $ProjectId --filter "name~^.*/$Name$" --format "value(name)" 2>$null)
  if ($exists -and -not $FirstTime) { return }
  if ($Generate) { $value = -join ((1..48) | ForEach-Object { "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[(Get-Random -Maximum 57)] }) }
  else {
    $s = Read-Host -AsSecureString $Prompt
    $value = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
    if (-not $value) { Write-Host "  (skipped $Name)"; return }
  }
  $tmp = New-TemporaryFile
  try {
    [IO.File]::WriteAllText($tmp, $value)   # no trailing newline
    if ($exists) { Run @("secrets", "versions", "add", $Name, "--data-file=$tmp", "--project", $ProjectId) }
    else { Run @("secrets", "create", $Name, "--data-file=$tmp", "--replication-policy=automatic", "--project", $ProjectId) }
  } finally { Remove-Item $tmp -Force }
}

Run @("config", "set", "project", $ProjectId)
$number = (& gcloud projects describe $ProjectId --format "value(projectNumber)")
$sa = "$number-compute@developer.gserviceaccount.com"

if ($FirstTime) {
  Run @("services", "enable", "run.googleapis.com", "artifactregistry.googleapis.com", "cloudbuild.googleapis.com", "secretmanager.googleapis.com")
  & gcloud artifacts repositories describe medstar --location $Region *> $null
  if ($LASTEXITCODE) { Run @("artifacts", "repositories", "create", "medstar", "--repository-format=docker", "--location", $Region) }
  Write-Host "`nSecrets (input hidden). Leave blank to skip an optional one." -ForegroundColor Cyan
  Put-Secret "medstar-database-url" "DATABASE_URL (Supabase: Transaction pooler URI, port 6543, user medstar_app.<project-ref> or postgres.<project-ref>)"
  Put-Secret "medstar-app-secret" "" -Generate
  Put-Secret "medstar-smtp-url" "SMTP_URL, e.g. smtp://user:password@smtp-relay.brevo.com:587 (optional)"
  Put-Secret "medstar-s3-key-id" "S3 / R2 access key id (optional)"
  Put-Secret "medstar-s3-secret" "S3 / R2 secret access key (optional)"
  foreach ($n in "medstar-database-url", "medstar-app-secret", "medstar-smtp-url", "medstar-s3-key-id", "medstar-s3-secret") {
    & gcloud secrets describe $n *> $null
    if (-not $LASTEXITCODE) { Run @("secrets", "add-iam-policy-binding", $n, "--member", "serviceAccount:$sa", "--role", "roles/secretmanager.secretAccessor") | Out-Null }
  }
}

Write-Host "`nBuilding images ($Tag)…" -ForegroundColor Cyan
Push-Location (Join-Path $PSScriptRoot "..\..")
try { Run @("builds", "submit", "--config", "scripts/deploy/cloudbuild.yaml", "--substitutions", "_REGION=$Region,_TAG=$Tag", ".") } finally { Pop-Location }
$img = "$Region-docker.pkg.dev/$ProjectId/medstar"

$has = { param($n) & gcloud secrets describe $n *> $null; -not $LASTEXITCODE }
$secrets = @("DATABASE_URL=medstar-database-url:latest", "APP_SECRET=medstar-app-secret:latest")
if (& $has "medstar-smtp-url") { $secrets += "SMTP_URL=medstar-smtp-url:latest" }
if (& $has "medstar-s3-key-id") { $secrets += "S3_ACCESS_KEY_ID=medstar-s3-key-id:latest", "S3_SECRET_ACCESS_KEY=medstar-s3-secret:latest" }
$mail = if (& $has "medstar-smtp-url") { "smtp" } else { "console" }
$envs = "NODE_ENV=production,MAIL_DRIVER=$mail,MAIL_FROM=$MailFrom,SMS_DRIVER=none,STORAGE_DRIVER=$StorageDriver,S3_REGION=auto,S3_ENDPOINT=$S3Endpoint,S3_BUCKET=$S3Bucket"

Write-Host "`nDeploying API…" -ForegroundColor Cyan
Run @("run", "deploy", "medstar-api", "--image", "$img/api:$Tag", "--region", $Region, "--allow-unauthenticated", "--port", "8080",
  "--cpu", "1", "--memory", "512Mi", "--min-instances", "0", "--max-instances", "3", "--cpu-boost", "--timeout", "120",
  "--set-env-vars", "^|^$($envs -replace ',', '|')", "--set-secrets", ($secrets -join ","))
$apiUrl = (& gcloud run services describe medstar-api --region $Region --format "value(status.url)")

Write-Host "`nDeploying web…" -ForegroundColor Cyan
Run @("run", "deploy", "medstar-web", "--image", "$img/web:$Tag", "--region", $Region, "--allow-unauthenticated", "--port", "3000",
  "--cpu", "1", "--memory", "512Mi", "--min-instances", "0", "--max-instances", "3", "--cpu-boost", "--set-env-vars", "API_URL=$apiUrl")
$webUrl = (& gcloud run services describe medstar-web --region $Region --format "value(status.url)")

# the API accepts browser writes only from the web app's address
Run @("run", "services", "update", "medstar-api", "--region", $Region, "--update-env-vars", "WEB_ORIGINS=$webUrl")

Write-Host "`nDone." -ForegroundColor Green
Write-Host "  Web: $webUrl"
Write-Host "  API: $apiUrl   (OpenAPI: $apiUrl/v1/openapi.json)"
Write-Host "Next: .\scripts\deploy\smoke-test.ps1 -Url $webUrl -ApiUrl $apiUrl"
