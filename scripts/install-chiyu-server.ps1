# 치유 서버 설치 — 24시간 켜 두는 컴퓨터에서 한 번 실행합니다.
#
# 이 스크립트가 하는 일
#   1. 자료 폴더를 만들고 (공공 아카이브 · 업무 데이터 · 백업)
#   2. 업무 데이터베이스를 준비하고
#   3. 컴퓨터를 켤 때마다 서버가 저절로 뜨도록 등록하고
#   4. 사무실 안에서만 접속되도록 방화벽을 세우고
#   5. 매일 새벽 백업이 돌도록 걸어 둡니다.
#
# 손으로 하는 설정을 남기지 않는 것이 이 스크립트의 목적입니다.
# 손으로 한 설정은 다른 컴퓨터에서 재현되지 않고, 무엇을 했는지도 남지 않습니다.
[CmdletBinding()]
param(
  # 자료를 둘 곳. 기본은 C:\치유서버 입니다.
  [string]$DataRoot = 'C:\치유서버',
  # 직원 PC가 접속할 포트.
  [int]$Port = 43100,
  # 사무실 네트워크 대역. 이 대역 밖에서는 방화벽이 막습니다.
  [string]$OfficeCidr = '192.168.0.0/16',
  # 매일 백업을 돌릴 시각.
  [string]$BackupTime = '04:30',
  # 실제로 바꾸지 않고 무엇을 할지만 보여 줍니다.
  [switch]$WhatIfOnly
)

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$TaskName = '치유 서버'
$BackupTaskName = '치유 서버 백업'
$ServiceLogDir = Join-Path $DataRoot 'logs'

function Step([string]$Message) { Write-Host "  $Message" -ForegroundColor Cyan }
function Done([string]$Message) { Write-Host "  $Message" -ForegroundColor Green }
function Warn([string]$Message) { Write-Host "  $Message" -ForegroundColor Yellow }

function Assert-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw '관리자 권한으로 실행해야 합니다. PowerShell 을 마우스 오른쪽 → 「관리자 권한으로 실행」 후 다시 시도하십시오.'
  }
}

function Assert-Prerequisites {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { throw 'Node.js 를 찾지 못했습니다. 설치본에 함께 들어 있어야 합니다.' }
  $version = (& node --version).TrimStart('v')
  if ([version]($version -split '-')[0] -lt [version]'22.0.0') { throw "Node.js 22 이상이 필요합니다. 지금 버전: $version" }

  $freeBytes = (Get-PSDrive -Name ($DataRoot.Substring(0,1))).Free
  $needBytes = 50GB
  if ($freeBytes -lt $needBytes) {
    throw ("디스크 여유가 모자랍니다. 필요 {0:N0}GB / 남은 {1:N0}GB — 공공 아카이브 4.3GB 와 업무 데이터·백업이 들어갑니다." -f ($needBytes/1GB), ($freeBytes/1GB))
  }
  Done ("사전 확인 — Node.js $version · 디스크 여유 {0:N0}GB" -f ($freeBytes/1GB))
}

function New-DataFolders {
  foreach ($name in @('', 'archive', 'database', 'backup', 'logs')) {
    $target = if ($name) { Join-Path $DataRoot $name } else { $DataRoot }
    if (-not (Test-Path -LiteralPath $target)) {
      if ($WhatIfOnly) { Step "만들 폴더: $target" } else { New-Item -ItemType Directory -Path $target -Force | Out-Null }
    }
  }
  if (-not $WhatIfOnly) { Done "자료 폴더 준비 — $DataRoot" }
}

function Copy-PublicArchive {
  $source = Join-Path $ProductRoot '.runtime\local\public-archive.sqlite3'
  $target = Join-Path $DataRoot 'archive\public-archive.sqlite3'
  if (-not (Test-Path -LiteralPath $source)) { throw "공공 아카이브 파일을 찾지 못했습니다: $source" }
  if ($WhatIfOnly) { Step "복사할 아카이브: $source → $target"; return }
  # 아카이브는 읽기 전용 정본이다. 자료가 늘어도 이 파일만 바꿔 끼우고 프로그램은 다시 깔지 않는다.
  Copy-Item -LiteralPath $source -Destination $target -Force
  Set-ItemProperty -LiteralPath $target -Name IsReadOnly -Value $true
  $sizeGb = (Get-Item -LiteralPath $target).Length / 1GB
  Done ("공공 아카이브 설치 — {0:N1}GB · 읽기 전용" -f $sizeGb)
}

function Register-StartupTask {
  $serverScript = Join-Path $ProductRoot 'scripts\run-chiyu-server.mjs'
  if (-not (Test-Path -LiteralPath $serverScript)) { throw "서버 실행 파일을 찾지 못했습니다: $serverScript" }
  if ($WhatIfOnly) { Step "등록할 작업: $TaskName (시스템 시작 시)"; return }

  $nodePath = (Get-Command node).Source
  $action = New-ScheduledTaskAction -Execute $nodePath -Argument "`"$serverScript`"" -WorkingDirectory $ProductRoot
  $trigger = New-ScheduledTaskTrigger -AtStartup
  # 사람이 로그인하지 않아도 떠 있어야 한다. 사무실 컴퓨터는 잠겨 있는 시간이 더 길다.
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  # 죽으면 다시 띄운다. 재시도 없이 두면 한 번 죽은 뒤 아무도 모른다.
  $settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable -DontStopOnIdleEnd -ExecutionTimeLimit ([TimeSpan]::Zero)

  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
    -Settings $settings -Description '치유 업무 시스템 서버. 컴퓨터를 켜면 저절로 뜹니다.' -Force | Out-Null
  Done "시작 등록 — 컴퓨터를 켜면 서버가 저절로 뜹니다"
}

function Set-FirewallRule {
  $ruleName = "치유 서버 (포트 $Port)"
  if ($WhatIfOnly) { Step "만들 방화벽 규칙: $ruleName · 허용 대역 $OfficeCidr"; return }
  Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  # 사무실 대역에서만 들어올 수 있다. 인터넷에서 직접 들어오는 길은 만들지 않는다.
  # 사무실 밖에서는 VPN 으로 이 대역 안에 들어온 뒤 접속한다.
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow `
    -Protocol TCP -LocalPort $Port -RemoteAddress $OfficeCidr -Profile Domain,Private | Out-Null
  Done "방화벽 — $OfficeCidr 안에서만 포트 $Port 접속 허용"
}

function Register-BackupTask {
  $backupScript = Join-Path $ProductRoot 'scripts\backup-chiyu-server.mjs'
  if ($WhatIfOnly) { Step "등록할 백업 작업: $BackupTaskName (매일 $BackupTime)"; return }
  if (-not (Test-Path -LiteralPath $backupScript)) { Warn "백업 스크립트가 아직 없어 건너뜁니다: $backupScript"; return }

  $nodePath = (Get-Command node).Source
  $action = New-ScheduledTaskAction -Execute $nodePath -Argument "`"$backupScript`"" -WorkingDirectory $ProductRoot
  $trigger = New-ScheduledTaskTrigger -Daily -At $BackupTime
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2)
  Register-ScheduledTask -TaskName $BackupTaskName -Action $action -Trigger $trigger -Principal $principal `
    -Settings $settings -Description '치유 업무 자료 백업. 매일 새벽에 돕니다.' -Force | Out-Null
  Done "백업 등록 — 매일 $BackupTime"
}

function Write-InstallRecord {
  $record = [ordered]@{
    installedAt = (Get-Date).ToString('o')
    computer    = $env:COMPUTERNAME
    dataRoot    = $DataRoot
    port        = $Port
    officeCidr  = $OfficeCidr
    backupTime  = $BackupTime
    productRoot = $ProductRoot
  }
  $target = Join-Path $DataRoot 'install-record.json'
  if ($WhatIfOnly) { Step "남길 설치 기록: $target"; return }
  $record | ConvertTo-Json | Out-File -FilePath $target -Encoding utf8
  Done "설치 기록 — $target"
}

Write-Host ''
Write-Host '치유 서버 설치' -ForegroundColor White
if ($WhatIfOnly) { Warn '무엇을 할지만 보여 줍니다. 실제로 바꾸지 않습니다.' }
Write-Host ''

if (-not $WhatIfOnly) { Assert-Administrator }
Assert-Prerequisites
New-DataFolders
Copy-PublicArchive
Register-StartupTask
Set-FirewallRule
Register-BackupTask
Write-InstallRecord

Write-Host ''
if ($WhatIfOnly) {
  Warn '실제로 설치하려면 -WhatIfOnly 없이 다시 실행하십시오.'
} else {
  Done '설치를 마쳤습니다.'
  Write-Host ''
  Write-Host '  다음으로 할 일' -ForegroundColor White
  Write-Host '    1. 이 컴퓨터를 다시 켜서 서버가 저절로 뜨는지 확인' -ForegroundColor Gray
  Write-Host '    2. node scripts/verify-server-install.mjs 로 설치 상태 점검' -ForegroundColor Gray
  Write-Host '    3. 직원 PC 에서 접속해 보기' -ForegroundColor Gray
}
Write-Host ''
