<#
  설치 스크립트를 관리자 권한으로 띄우고, 결과를 파일로 남깁니다.

  이 파일을 실행하면 Windows 가 「이 앱이 장치를 변경하도록 허용하시겠어요?」를 묻습니다.
  「예」를 누르면 새 창에서 설치가 진행되고, 끝나면 결과가 아래 파일에 남습니다.

      product\.runtime\install-office-server.log

  실행 (관리자 권한 없이 그냥 실행하면 됩니다)
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-office-server-elevated.ps1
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

$LogPath = Join-Path $RuntimeRoot 'install-office-server.log'
$DonePath = Join-Path $RuntimeRoot 'install-office-server.done'
foreach ($stale in @($LogPath, $DonePath)) {
  if (Test-Path -LiteralPath $stale) { Remove-Item -LiteralPath $stale -Force }
}

$installer = Join-Path $PSScriptRoot 'install-office-server.ps1'
# 인자를 따옴표로 감싸면 -Reset 같은 스위치가 문자열이 되어 첫 위치 인자(DataRoot)로 들어간다.
# 실제로 그렇게 됐다(2026-09-03). 스위치는 그대로 두고, 값에 공백이 있을 때만 감싼다.
$forwarded = if ($Forward) {
  ($Forward | ForEach-Object {
    if ($_ -match '^-' -or $_ -notmatch '\s') { $_ } else { "'" + ($_ -replace "'", "''") + "'" }
  }) -join ' '
} else { '' }

# 승격된 창에서 설치를 돌리고, 화면에 나온 모든 것을 기록 파일에 남긴 뒤 끝났다는 표시를 남긴다.
# 표시 파일에 종료 코드를 적어 두면 성공·실패를 밖에서 알 수 있다.
$inner = @"
`$ErrorActionPreference = 'Continue'
try {
  & '$installer' $forwarded *>&1 | Tee-Object -FilePath '$LogPath'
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
Write-Host "결과는 여기에 남습니다: $LogPath" -ForegroundColor DarkGray
Write-Host ''

Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @(
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded
)

Write-Host '설치가 끝나기를 기다립니다…' -ForegroundColor DarkGray
$deadline = (Get-Date).AddMinutes(20)
while ((Get-Date) -lt $deadline) {
  if (Test-Path -LiteralPath $DonePath) { break }
  Start-Sleep -Seconds 2
}

if (-not (Test-Path -LiteralPath $DonePath)) {
  Write-Host '20분 안에 끝나지 않았습니다. 승격 창이 열렸는지 확인하십시오.' -ForegroundColor Yellow
  exit 1
}

$exitCode = [int](Get-Content -LiteralPath $DonePath -Raw).Trim()
Write-Host ''
if ($exitCode -eq 0) { Write-Host '설치가 끝났습니다.' -ForegroundColor Green }
else { Write-Host "설치가 실패했습니다(코드 $exitCode). 기록을 확인하십시오." -ForegroundColor Red }
exit $exitCode
