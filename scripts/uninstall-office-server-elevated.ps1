<#
  제거 스크립트를 관리자 권한으로 띄우고 결과를 파일에 남깁니다.

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts/uninstall-office-server-elevated.ps1

  결과: product\.runtime\uninstall-office-server.log
#>
[CmdletBinding()]
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$Forward
)

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$RuntimeRoot = Join-Path $ProductRoot '.runtime'
if (-not (Test-Path -LiteralPath $RuntimeRoot)) { New-Item -ItemType Directory -Path $RuntimeRoot | Out-Null }

$LogPath = Join-Path $RuntimeRoot 'uninstall-office-server.log'
$DonePath = Join-Path $RuntimeRoot 'uninstall-office-server.done'
foreach ($stale in @($LogPath, $DonePath)) {
  if (Test-Path -LiteralPath $stale) { Remove-Item -LiteralPath $stale -Force }
}

$uninstaller = Join-Path $PSScriptRoot 'uninstall-office-server.ps1'
# 인자를 따옴표로 감싸면 -Reset 같은 스위치가 문자열이 되어 첫 위치 인자(DataRoot)로 들어간다.
# 실제로 그렇게 됐다(2026-09-03). 스위치는 그대로 두고, 값에 공백이 있을 때만 감싼다.
$forwarded = if ($Forward) {
  ($Forward | ForEach-Object {
    if ($_ -match '^-' -or $_ -notmatch '\s') { $_ } else { "'" + ($_ -replace "'", "''") + "'" }
  }) -join ' '
} else { '' }

$inner = @"
`$ErrorActionPreference = 'Continue'
try {
  & '$uninstaller' $forwarded *>&1 | Tee-Object -FilePath '$LogPath'
  `$code = 0
} catch {
  `$_ | Out-String | Tee-Object -FilePath '$LogPath' -Append
  `$code = 1
}
Set-Content -LiteralPath '$DonePath' -Value `$code -Encoding utf8
Write-Host ''
Write-Host '이 창은 8초 뒤 닫힙니다.'
Start-Sleep -Seconds 8
"@

$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($inner))

Write-Host ''
Write-Host '관리자 권한 창을 띄웁니다. Windows 가 물으면 「예」를 눌러 주십시오.' -ForegroundColor Cyan
Write-Host ''

Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @(
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded
)

$deadline = (Get-Date).AddMinutes(5)
while ((Get-Date) -lt $deadline) {
  if (Test-Path -LiteralPath $DonePath) { break }
  Start-Sleep -Seconds 2
}

if (-not (Test-Path -LiteralPath $DonePath)) {
  Write-Host '5분 안에 끝나지 않았습니다.' -ForegroundColor Yellow
  exit 1
}

$exitCode = [int](Get-Content -LiteralPath $DonePath -Raw).Trim()
if ($exitCode -eq 0) { Write-Host '제거가 끝났습니다.' -ForegroundColor Green }
else { Write-Host "제거 중 문제가 있었습니다(코드 $exitCode)." -ForegroundColor Red }
exit $exitCode
