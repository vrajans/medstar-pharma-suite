<#
.SYNOPSIS  Quick check after every deployment: web up, API and database reachable, login page served, security headers present,
           API refuses unauthenticated and cross-site requests.
.EXAMPLE   .\scripts\deploy\smoke-test.ps1 -Url https://app.medstarpharma.in
.EXAMPLE   .\scripts\deploy\smoke-test.ps1 -Url https://app.medstarpharma.in -ApiUrl https://api.medstarpharma.in
#>
param([Parameter(Mandatory)] [string] $Url, [string] $ApiUrl)
$ErrorActionPreference = "Stop"
$base = $Url.TrimEnd("/")
$fail = @()
$h = Invoke-RestMethod "$base/api/health" -SkipHttpErrorCheck
Write-Host ("Health: ok={0} api={1} db={2} {3} ms, API {4}, web {5}" -f $h.ok, $h.api, $h.db, $h.ms, $h.apiVersion, $h.web)
if (-not $h.ok) { $fail += "health" }
$r = Invoke-WebRequest "$base/login" -UseBasicParsing
Write-Host ("Login page: HTTP {0}" -f $r.StatusCode)
if ($r.StatusCode -ne 200) { $fail += "login page" }
foreach ($k in "Strict-Transport-Security", "X-Frame-Options", "X-Content-Type-Options") {
  $v = $r.Headers[$k]; Write-Host ("{0}: {1}" -f $k, ($(if ($v) { $v } else { "MISSING" }))); if (-not $v) { $fail += $k }
}
$me = Invoke-WebRequest "$base/api/v1/me" -UseBasicParsing -SkipHttpErrorCheck
Write-Host ("Signed-out /api/v1/me: HTTP {0} (want 401)" -f $me.StatusCode); if ($me.StatusCode -ne 401) { $fail += "auth" }
$csrf = Invoke-WebRequest "$base/api/v1/orgs" -Method Post -ContentType "application/json" -Body "{}" -UseBasicParsing -SkipHttpErrorCheck
Write-Host ("Write without x-medstar-client: HTTP {0} (want 403)" -f $csrf.StatusCode); if ($csrf.StatusCode -ne 403) { $fail += "csrf" }
if ($ApiUrl) {
  $a = Invoke-RestMethod "$($ApiUrl.TrimEnd('/'))/health" -SkipHttpErrorCheck
  Write-Host ("API direct: ok={0} db={1} storage={2} version {3}" -f $a.ok, $a.db, $a.storage, $a.version)
  if (-not $a.ok) { $fail += "api" }
  if ($a.storage -eq "fs") { Write-Warning "API uses local-disk file storage. On Cloud Run / App Service / containers that disk is wiped on restart — use STORAGE_DRIVER=s3." }
}
if ($fail.Count) { Write-Error ("Smoke test FAILED: " + ($fail -join ", ")) } else { Write-Host "Smoke test passed" -ForegroundColor Green }
