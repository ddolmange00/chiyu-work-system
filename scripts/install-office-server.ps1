<#
  치유 사무소 서버 설치 — 24시간 켜 두는 컴퓨터에서 한 번 실행합니다.

  하는 일
    1. PostgreSQL 준비(공식 바이너리 · SHA-256 검증) + 데이터 초기화 + 스키마 적용
    2. 부팅할 때 자동으로 서버가 켜지도록 작업 등록
    3. 사무실 안에서만 들어올 수 있게 방화벽 규칙 추가
    4. 매일 백업 작업 등록

  하지 않는 일
    · 인터넷 쪽으로 포트를 열지 않습니다(공유기 포트포워딩을 설정하지 않습니다)
    · 기존 자료를 지우거나 옮기지 않습니다

  실행: 관리자 PowerShell 에서
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-office-server.ps1
#>
[CmdletBinding()]
param(
  # 서버 자료를 둘 곳. 기본값은 이 컴퓨터의 프로그램 자료 폴더.
  [string]$DataRoot = (Join-Path $env:LOCALAPPDATA '치유 업무 시스템\server'),
  # 직원 PC 가 붙을 포트.
  [int]$ApiPort = 43100,
  [int]$PostgresPort = 43101,
  # 사무실 안 대역만 허용합니다. 공유기가 다른 대역을 쓰면 바꿔 주십시오.
  [string[]]$OfficeSubnets = @('192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12'),
  # 등록만 하고 실제로 켜지는 않을 때.
  [switch]$SkipStart,
  # 아무것도 바꾸지 않고 확인만 합니다. 관리자 권한 없이 미리 점검할 때 씁니다.
  [switch]$CheckOnly,
  # 이미 있는 데이터를 지우고 새로 만듭니다. 시험용으로만 쓰십시오.
  [switch]$Reset
)

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$TaskFolder = '\치유 업무 시스템'
$ServerTaskName = '치유 서버'
$BackupTaskName = '치유 서버 백업'

function Write-Step([string]$Message) { Write-Host "`n▸ $Message" -ForegroundColor Cyan }
function Write-Done([string]$Message) { Write-Host "  $Message" -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host "  $Message" -ForegroundColor Yellow }

function Assert-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw '관리자 권한으로 실행해야 합니다. PowerShell 을 오른쪽 클릭해 「관리자로 실행」을 고르십시오.'
  }
}

function Get-NodePath {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { throw 'Node.js 가 필요합니다. https://nodejs.org 에서 LTS 를 설치한 뒤 다시 실행하십시오.' }
  return $node.Source
}

function Test-PortFree([int]$Port) {
  $used = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  return -not $used
}

# ── 0. 준비 확인 ────────────────────────────────────────────────────────
if (-not $CheckOnly) { Assert-Administrator }
$NodePath = Get-NodePath
if ($CheckOnly) { Write-Step '점검만 합니다 — 아무것도 바꾸지 않습니다' } else { Write-Step '준비 확인' }
Write-Done "Node.js  $NodePath"
Write-Done "서버 자료 $DataRoot"

foreach ($port in @($ApiPort, $PostgresPort)) {
  if (-not (Test-PortFree $port)) { throw "포트 $port 를 이미 다른 프로그램이 쓰고 있습니다. -ApiPort 또는 -PostgresPort 로 다른 번호를 지정하십시오." }
}
Write-Done "포트 $ApiPort · $PostgresPort 사용 가능"

$freeGb = [math]::Round((Get-PSDrive -Name ((Split-Path $DataRoot -Qualifier).TrimEnd(':'))).Free / 1GB, 1)
if ($freeGb -lt 50) { throw "빈 공간이 ${freeGb}GB 입니다. 아카이브와 백업에 최소 50GB 가 필요합니다." }
Write-Done "빈 공간 ${freeGb}GB"

# 설치 때 부를 파일이 실제로 있는지 미리 본다. 없으면 중간에 멈추는 것보다 지금 아는 편이 낫다.
foreach ($required in @('prepare-postgres-runtime.ps1', 'prepare-server-runtime.mjs', 'run-office-server.mjs', 'backup-office-server.mjs')) {
  $candidate = Join-Path $PSScriptRoot $required
  if (-not (Test-Path -LiteralPath $candidate)) { throw "필요한 파일이 없습니다: $candidate" }
}
Write-Done '필요한 스크립트 4개 확인'

$embeddedServer = Join-Path $ProductRoot 'apps\desktop\dist-main\main\embeddedServer.js'
if (-not (Test-Path -LiteralPath $embeddedServer)) { throw "서버 기동 코드가 없습니다. 먼저 pnpm build 를 실행하십시오: $embeddedServer" }
Write-Done '서버 기동 코드 확인'

foreach ($command in @('Register-ScheduledTask', 'New-NetFirewallRule', 'Get-NetTCPConnection')) {
  if (-not (Get-Command $command -ErrorAction SilentlyContinue)) { throw "이 Windows 에서 $command 를 쓸 수 없습니다." }
}
Write-Done '작업 스케줄러·방화벽 명령 확인'

if ($CheckOnly) {
  Write-Host "`n────────────────────────────────────────────" -ForegroundColor DarkGray
  Write-Host '점검을 통과했습니다. 실제 설치는 관리자 PowerShell 에서 -CheckOnly 없이 실행하십시오.' -ForegroundColor Green
  Write-Host "────────────────────────────────────────────`n" -ForegroundColor DarkGray
  return
}

# ── 1. PostgreSQL 과 스키마 ─────────────────────────────────────────────
Write-Step 'PostgreSQL 준비 (처음 한 번은 몇 분 걸립니다)'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'prepare-postgres-runtime.ps1')
if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL 준비에 실패했습니다.' }
Write-Done '공식 바이너리 받기·검증·설치 완료'

Write-Step '서버 런타임 준비'
& $NodePath (Join-Path $PSScriptRoot 'prepare-server-runtime.mjs')
if ($LASTEXITCODE -ne 0) { throw '서버 런타임 준비에 실패했습니다.' }
Write-Done '완료'

Write-Step '데이터 초기화와 스키마 적용'
$env:CHIIYU_SERVER_DATA_ROOT = $DataRoot
$env:CHIIYU_API_PORT = "$ApiPort"
$env:CHIIYU_PG_PORT = "$PostgresPort"
$env:CHIIYU_API_HOST = '0.0.0.0'
if ($Reset) {
  Write-Warn '-Reset: 이미 있는 데이터를 지우고 새로 만듭니다.'
  $env:CHIIYU_RESET_DATA = '1'
}
& $NodePath (Join-Path $PSScriptRoot 'run-office-server.mjs') '--prepare-only'
# 여기서 멈추지 않으면 데이터가 준비되지 않은 채 작업·방화벽만 등록된다. 실제로 그렇게 됐다(2026-09-03).
if ($LASTEXITCODE -ne 0) {
  throw @"
데이터 초기화에 실패했습니다. 아래 기록을 확인하십시오.
  $DataRoot\logs\server.log
작업 등록과 방화벽 설정은 하지 않았습니다.
"@
}
Write-Done '완료 — 이미 자료가 있으면 그대로 두고 스키마만 맞춥니다'

# ── 2. 부팅할 때 자동 시작 ───────────────────────────────────────────────
Write-Step '부팅할 때 자동으로 켜지도록 등록'
$runner = Join-Path $PSScriptRoot 'run-office-server.mjs'
# SYSTEM 계정은 LOCALAPPDATA 가 다르므로 자료 경로를 인자로 박아 준다. 기본값에 기대면 못 찾는다.
$action = New-ScheduledTaskAction -Execute $NodePath -Argument "`"$runner`" --data-root `"$DataRoot`"" -WorkingDirectory $ProductRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
# 사람이 로그인하지 않아도 켜져 있어야 하므로 SYSTEM 계정으로 돌립니다.
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew

$environment = @(
  "CHIIYU_SERVER_DATA_ROOT=$DataRoot",
  "CHIIYU_API_PORT=$ApiPort",
  "CHIIYU_PG_PORT=$PostgresPort",
  "CHIIYU_API_HOST=0.0.0.0"
) -join "`n"
Set-Content -LiteralPath (Join-Path $DataRoot 'server.env') -Value $environment -Encoding utf8

Register-ScheduledTask -TaskName $ServerTaskName -TaskPath $TaskFolder `
  -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Done "작업 등록: $TaskFolder\$ServerTaskName (죽으면 1분 뒤 다시 켬)"

# ── 3. 방화벽 — 사무실 안에서만 ─────────────────────────────────────────
Write-Step '방화벽 — 사무실 안에서만 들어올 수 있게'
Get-NetFirewallRule -DisplayName '치유 서버*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName '치유 서버 (사무실 안)' -Direction Inbound -Action Allow `
  -Protocol TCP -LocalPort $ApiPort -RemoteAddress $OfficeSubnets -Profile Private, Domain | Out-Null
Write-Done "허용: $($OfficeSubnets -join ', ') → 포트 $ApiPort"

# PostgreSQL 은 이 컴퓨터 안에서만 씁니다. 밖에서 직접 붙을 일이 없습니다.
New-NetFirewallRule -DisplayName '치유 서버 데이터베이스 차단' -Direction Inbound -Action Block `
  -Protocol TCP -LocalPort $PostgresPort | Out-Null
Write-Done "차단: 포트 $PostgresPort (데이터베이스는 서버만 접근)"

Write-Warn '공유기에서 포트포워딩을 설정하지 마십시오. 사무실 밖에서 쓰려면 VPN 을 씁니다.'

# ── 4. 매일 백업 ────────────────────────────────────────────────────────
Write-Step '매일 백업 등록'
$backupScript = Join-Path $PSScriptRoot 'backup-office-server.mjs'
$backupAction = New-ScheduledTaskAction -Execute $NodePath -Argument "`"$backupScript`" --data-root `"$DataRoot`"" -WorkingDirectory $ProductRoot
$backupTrigger = New-ScheduledTaskTrigger -Daily -At '03:30'
$backupSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 3)
Register-ScheduledTask -TaskName $BackupTaskName -TaskPath $TaskFolder `
  -Action $backupAction -Trigger $backupTrigger -Principal $principal -Settings $backupSettings -Force | Out-Null
Write-Done "작업 등록: $TaskFolder\$BackupTaskName (매일 03:30)"

# ── 5. 시작 ─────────────────────────────────────────────────────────────
if ($SkipStart) {
  Write-Step '등록만 했습니다. 다음 부팅에 켜집니다.'
} else {
  Write-Step '서버 시작'
  Start-ScheduledTask -TaskName $ServerTaskName -TaskPath $TaskFolder
  $deadline = (Get-Date).AddSeconds(120)
  $ready = $false
  while ((Get-Date) -lt $deadline) {
    try {
      $response = Invoke-WebRequest -Uri "http://127.0.0.1:$ApiPort/health/ready" -TimeoutSec 3 -UseBasicParsing
      if ($response.StatusCode -eq 200) { $ready = $true; break }
    } catch { Start-Sleep -Seconds 3 }
  }
  if (-not $ready) { throw "서버가 2분 안에 응답하지 않았습니다. 기록을 확인하십시오: $DataRoot\logs" }
  Write-Done '서버가 응답합니다'
}

# ── 마무리 안내 ─────────────────────────────────────────────────────────
# 이 컴퓨터에는 가상 어댑터(WSL·Hyper-V)와 VPN 터널도 주소를 갖는다.
# 직원 PC 가 붙어야 하는 것은 «공유기를 통해 인터넷으로 나가는» 어댑터 하나다.
# 기본 경로(0.0.0.0/0)를 가진 연결된 어댑터가 그것이다.
$candidates = foreach ($ip in (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' })) {
  $adapter = Get-NetAdapter -InterfaceIndex $ip.InterfaceIndex -ErrorAction SilentlyContinue
  if (-not $adapter -or $adapter.Status -ne 'Up') { continue }
  $gateway = Get-NetRoute -InterfaceIndex $ip.InterfaceIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue
  [pscustomobject]@{
    Address = $ip.IPAddress
    Adapter = $adapter.InterfaceDescription
    HasGateway = [bool]$gateway
    IsVirtual = $adapter.InterfaceDescription -match 'Hyper-V|Virtual|VMware|VirtualBox|Loopback|Tailscale|TAP|WireGuard'
  }
}
$primary = $candidates | Where-Object { $_.HasGateway -and -not $_.IsVirtual } | Select-Object -First 1
$others = $candidates | Where-Object { $primary -eq $null -or $_.Address -ne $primary.Address }

Write-Host "`n────────────────────────────────────────────" -ForegroundColor DarkGray
Write-Host '설치가 끝났습니다.' -ForegroundColor Green
if ($primary) {
  Write-Host "`n직원 PC 에서 프로그램을 설치할 때 이 주소를 넣습니다:"
  Write-Host "    http://$($primary.Address):$ApiPort" -ForegroundColor White
  Write-Host "    ($($primary.Adapter))" -ForegroundColor DarkGray
} else {
  Write-Host "`n사무실 네트워크에 연결된 어댑터를 찾지 못했습니다. 인터넷 연결을 확인하십시오." -ForegroundColor Yellow
}
if ($others) {
  Write-Host "`n  이 컴퓨터의 다른 주소 (직원 PC 에 넣지 마십시오)" -ForegroundColor DarkGray
  foreach ($other in $others) { Write-Host "    $($other.Address)  —  $($other.Adapter)" -ForegroundColor DarkGray }
}
Write-Host ''
Write-Host "`n확인할 것"
Write-Host "  · 이 컴퓨터를 끄지 마십시오. 끄면 직원들이 자료를 볼 수 없습니다."
Write-Host "  · 정전 대비로 무정전 전원장치(UPS)를 두시는 것을 권합니다."
Write-Host "  · 백업 폴더: $DataRoot\backup"
Write-Host "  · 설치가 제대로 됐는지 확인: node scripts\verify-office-server.mjs"
Write-Host "────────────────────────────────────────────`n" -ForegroundColor DarkGray
