<#
  치유 사무소 서버 제거 — 설치 스크립트가 만든 것을 되돌립니다.

  지우는 것
    · 부팅 자동 시작 작업, 매일 백업 작업
    · 방화벽 규칙
    · 돌고 있는 서버 프로세스

  지우지 않는 것 (일부러)
    · 업무 자료와 백업. 지우려면 -RemoveData 를 붙이십시오.
    · PostgreSQL 런타임(.runtime\embedded). 다시 받는 데 시간이 걸리므로 남깁니다.

  실행: 관리자 PowerShell 에서
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\uninstall-office-server.ps1
#>
[CmdletBinding()]
param(
  [string]$DataRoot = (Join-Path $env:LOCALAPPDATA '치유 업무 시스템\server'),
  # 서버가 쓰던 포트. 이 포트를 잡고 있는 프로세스를 끝냅니다.
  [int]$ApiPort = 43100,
  [int]$PostgresPort = 43101,
  # 업무 자료와 백업까지 지웁니다. 되돌릴 수 없습니다.
  [switch]$RemoveData
)

$ErrorActionPreference = 'Stop'
$TaskFolder = '\치유 업무 시스템'

function Write-Step([string]$Message) { Write-Host "`n▸ $Message" -ForegroundColor Cyan }
function Write-Done([string]$Message) { Write-Host "  $Message" -ForegroundColor Green }
function Write-Skip([string]$Message) { Write-Host "  $Message" -ForegroundColor DarkGray }

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw '관리자 권한으로 실행해야 합니다.'
}

# ── 1. 작업 중지와 삭제 ─────────────────────────────────────────────────
Write-Step '등록된 작업 제거'
foreach ($name in @('치유 서버', '치유 서버 백업')) {
  $task = Get-ScheduledTask -TaskName $name -TaskPath $TaskFolder -ErrorAction SilentlyContinue
  if ($task) {
    if ($task.State -eq 'Running') { Stop-ScheduledTask -TaskName $name -TaskPath $TaskFolder }
    Unregister-ScheduledTask -TaskName $name -TaskPath $TaskFolder -Confirm:$false
    Write-Done "삭제: $name"
  } else {
    Write-Skip "없음: $name"
  }
}

# ── 2. 돌고 있는 프로세스 정리 ──────────────────────────────────────────
Write-Step '돌고 있는 서버 정리'
$dataRootPattern = ($DataRoot -replace '\\', '*')
$stopped = 0
foreach ($process in (Get-CimInstance Win32_Process -Filter "name='node.exe' or name='postgres.exe'" -ErrorAction SilentlyContinue)) {
  $line = $process.CommandLine
  if (-not $line) { continue }
  if ($line -like '*run-office-server*' -or $line -like "*$dataRootPattern*" -or $line -like '*치유 업무 시스템*server*') {
    try { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop; $stopped += 1 } catch {}
  }
}
Start-Sleep -Seconds 2

# SYSTEM 이 띄운 자식 프로세스(io_worker 등)는 명령줄이 비어 있어 경로로 가려낼 수 없다.
# 남으면 포트를 계속 잡고 있어 다음 설치가 「포트를 이미 쓰고 있습니다」로 막힌다.
# 그래서 포트에서 거슬러 올라가 정리한다.
foreach ($port in @($ApiPort, $PostgresPort)) {
  foreach ($conn in (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
    try { Stop-Process -Id $conn.OwningProcess -Force -ErrorAction Stop; $stopped += 1 } catch {}
  }
}
Start-Sleep -Seconds 2

$stillHeld = @()
foreach ($port in @($ApiPort, $PostgresPort)) {
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { $stillHeld += $port }
}
Write-Done "정리한 프로세스 $stopped개"
if ($stillHeld) { Write-Host "  아직 잡혀 있는 포트: $($stillHeld -join ', ') — 컴퓨터를 다시 켜면 풀립니다." -ForegroundColor Yellow }
else { Write-Done "포트 $ApiPort · $PostgresPort 풀림" }

# ── 3. 방화벽 규칙 ──────────────────────────────────────────────────────
Write-Step '방화벽 규칙 제거'
$rules = Get-NetFirewallRule -DisplayName '치유 서버*' -ErrorAction SilentlyContinue
if ($rules) {
  $rules | Remove-NetFirewallRule
  Write-Done "삭제한 규칙 $($rules.Count)개"
} else {
  Write-Skip '없음'
}

# ── 4. 자료 ─────────────────────────────────────────────────────────────
Write-Step '업무 자료'
if (-not (Test-Path -LiteralPath $DataRoot)) {
  Write-Skip "없음: $DataRoot"
} elseif ($RemoveData) {
  # 되돌릴 수 없는 삭제다. 지우기 전에 무엇을 지우는지 보여 준다.
  $size = [math]::Round(((Get-ChildItem -LiteralPath $DataRoot -Recurse -File -ErrorAction SilentlyContinue |
    Measure-Object -Property Length -Sum).Sum / 1MB), 1)
  $backups = (Get-ChildItem -LiteralPath (Join-Path $DataRoot 'backup') -Filter '*.dump' -ErrorAction SilentlyContinue).Count
  Write-Host "  지울 것: $DataRoot (${size}MB · 백업 $backups개)" -ForegroundColor Yellow
  $answer = Read-Host '  정말 지우겠습니까? 되돌릴 수 없습니다. (yes 를 입력)'
  if ($answer -eq 'yes') {
    Remove-Item -LiteralPath $DataRoot -Recurse -Force
    Write-Done '삭제했습니다'
  } else {
    Write-Skip '지우지 않았습니다'
  }
} else {
  Write-Skip "남깁니다: $DataRoot  (지우려면 -RemoveData)"
}

Write-Host "`n제거가 끝났습니다." -ForegroundColor Green
Write-Host "PostgreSQL 런타임(.runtime\embedded)은 남겼습니다. 다시 설치할 때 그대로 씁니다.`n"
