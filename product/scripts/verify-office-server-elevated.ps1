<#
  서버 검사를 관리자 권한으로 돌리고 결과를 파일에 남깁니다.

  SYSTEM 계정으로 등록된 작업은 일반 권한에서 조회되지 않아, 등록돼 있어도 「없음」으로 보입니다.
  그래서 검사는 관리자 권한으로 해야 합니다.

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-office-server-elevated.ps1

  결과: product\.runtime\verify-office-server.log
#>
[CmdletBinding()]
param(
  # 백업을 한 번 돌리고 복구 시험까지 합니다. 처음 설치한 뒤 한 번은 해야 합니다.
  [switch]$RunBackup
)

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$RuntimeRoot = Join-Path $ProductRoot '.runtime'
if (-not (Test-Path -LiteralPath $RuntimeRoot)) { New-Item -ItemType Directory -Path $RuntimeRoot | Out-Null }

$LogPath = Join-Path $RuntimeRoot 'verify-office-server.log'
$DonePath = Join-Path $RuntimeRoot 'verify-office-server.done'
foreach ($stale in @($LogPath, $DonePath)) {
  if (Test-Path -LiteralPath $stale) { Remove-Item -LiteralPath $stale -Force }
}

$node = (Get-Command node -ErrorAction Stop).Source
$verifier = Join-Path $PSScriptRoot 'verify-office-server.mjs'
$backup = Join-Path $PSScriptRoot 'backup-office-server.mjs'
$dataRoot = Join-Path $env:LOCALAPPDATA '치유 업무 시스템\server'

$backupStep = if ($RunBackup) {
@"
Write-Host ''
Write-Host '=== 백업과 복구 시험 ===' -ForegroundColor Cyan
& '$node' '$backup' '--data-root' '$dataRoot' '--restore-test' *>&1 | Tee-Object -FilePath '$LogPath' -Append
"@
} else { '' }

$inner = @"
`$ErrorActionPreference = 'Continue'
try {
$backupStep
  & '$node' '$verifier' *>&1 | Tee-Object -FilePath '$LogPath' -Append
  `$code = if (`$LASTEXITCODE -ne `$null) { `$LASTEXITCODE } else { 0 }
} catch {
  `$_ | Out-String | Tee-Object -FilePath '$LogPath' -Append
  `$code = 1
}
Set-Content -LiteralPath '$DonePath' -Value `$code -Encoding utf8
Write-Host ''
Write-Host '이 창은 10초 뒤 닫힙니다.'
Start-Sleep -Seconds 10
"@

$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($inner))

Write-Host ''
Write-Host '관리자 권한 창을 띄웁니다. Windows 가 물으면 「예」를 눌러 주십시오.' -ForegroundColor Cyan
Write-Host ''

Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @(
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded
)

$deadline = (Get-Date).AddMinutes(10)
while ((Get-Date) -lt $deadline) {
  if (Test-Path -LiteralPath $DonePath) { break }
  Start-Sleep -Seconds 2
}

if (-not (Test-Path -LiteralPath $DonePath)) {
  Write-Host '10분 안에 끝나지 않았습니다.' -ForegroundColor Yellow
  exit 1
}

$exitCode = [int](Get-Content -LiteralPath $DonePath -Raw).Trim()
if ($exitCode -eq 0) { Write-Host '검사를 통과했습니다.' -ForegroundColor Green }
else { Write-Host "검사에서 실패한 항목이 있습니다. 기록을 확인하십시오." -ForegroundColor Yellow }
exit $exitCode
