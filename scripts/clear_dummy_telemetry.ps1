<#
.SYNOPSIS
    Safely purges ONLY dummy telemetry and alert logs from Firebase Realtime Database.
.DESCRIPTION
    Deletes ONLY:
      - /vitals/latest/patient_01
      - /vitals/history/patient_01
      - /alerts/patient_01

    Preserves:
      - /patients/patient_01
      - /doctors
      - /authorized_devices
      - /devices/esp8266_01
      - /thresholds/patient_01
#>

$ErrorActionPreference = "Stop"

$EnvFile = Join-Path $PSScriptRoot "..\frontend\.env.local"
if (-not (Test-Path $EnvFile)) {
    Write-Error "Missing frontend/.env.local. Cannot determine Firebase project/database instance."
}

$EnvVars = @{}
Get-Content $EnvFile | ForEach-Object {
    if ($_ -match '^\s*([^#][^=]+)=(.+)$') {
        $EnvVars[$matches[1].Trim()] = $matches[2].Trim()
    }
}

$ProjectId = $EnvVars["VITE_FIREBASE_PROJECT_ID"]
$DbUrl = $EnvVars["VITE_FIREBASE_DATABASE_URL"]

if (-not $ProjectId -or -not $DbUrl) {
    Write-Error "VITE_FIREBASE_PROJECT_ID or VITE_FIREBASE_DATABASE_URL missing in frontend/.env.local."
}

# Extract RTDB instance name (e.g., patient-health-monitorin-7378e-default-rtdb)
if ($DbUrl -match 'https://([^.]+)\.') {
    $DbInstance = $matches[1]
} else {
    Write-Error "Could not parse RTDB instance name from URL: $DbUrl"
}

$PathsToDelete = @(
    "/vitals/latest/patient_01",
    "/vitals/history/patient_01",
    "/alerts/patient_01"
)

Write-Host "==================================================================" -ForegroundColor Cyan
Write-Host " Firebase RTDB Safe Dummy Data Purge" -ForegroundColor Cyan
Write-Host " Project:  $ProjectId"
Write-Host " Instance: $DbInstance"
Write-Host "==================================================================" -ForegroundColor Cyan
Write-Host "Nodes to DELETE:" -ForegroundColor Yellow
$PathsToDelete | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
Write-Host ""
Write-Host "Nodes PRESERVED:" -ForegroundColor Green
Write-Host "  - /patients/patient_01" -ForegroundColor Green
Write-Host "  - /doctors" -ForegroundColor Green
Write-Host "  - /authorized_devices" -ForegroundColor Green
Write-Host "  - /devices/esp8266_01" -ForegroundColor Green
Write-Host "  - /thresholds/patient_01" -ForegroundColor Green
Write-Host ""

$Confirm = Read-Host "Type YES to delete ONLY the 3 telemetry/alert nodes above"
if ($Confirm -ne "YES") {
    Write-Host "Aborted. No database nodes were modified." -ForegroundColor Gray
    exit 0
}

foreach ($Path in $PathsToDelete) {
    Write-Host "Removing $Path ..." -ForegroundColor Cyan
    npx --yes firebase-tools database:remove $Path --project $ProjectId --instance $DbInstance --force
}

Write-Host ""
Write-Host "Done! Dummy telemetry and alert logs cleared cleanly." -ForegroundColor Green
