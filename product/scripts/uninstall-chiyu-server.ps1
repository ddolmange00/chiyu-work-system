# 치유 서버 제거 — 설치 스크립트가 만든 것을 되돌립니다.
#
# 자료는 기본적으로 지우지 않습니다. 시작 등록·백업 등록·방화벽 규칙만 걷어냅니다.
# 자료까지 지우려면 -RemoveData 를 붙이십시오. 그때는 한 번 더 물어봅니다.
[CmdletBinding()]
param(
  [string]$DataRoot = 'C:\치유서버',
  [int]$Port = 43100,
  [switch]$RemoveData
)

$ErrorActionPreference = 'Stop'
function Done([string]$m) { Write-Host "  $m" -ForegroundColor Green }
function Warn([string]$m) { Write-Host "  $m" -ForegroundColor Yellow }

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw '관리자 권한으로 실행해야 합니다.'
}

Write-Host ''
Write-Host '치유 서버 제거' -ForegroundColor White
Write-Host ''

foreach ($task in @('치유 서버', '치유 서버 백업')) {
  $found = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  if ($found) {
    if ($found.State -eq 'Running') { Stop-ScheduledTask -TaskName $task }
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
    Done "등록 해제 — $task"
  } else {
    Warn "등록이 없습니다 — $task"
  }
}

$ruleName = "치유 서버 (포트 $Port)"
$rule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if ($rule) { $rule | Remove-NetFirewallRule; Done "방화벽 규칙 삭제 — $ruleName" }
else { Warn "방화벽 규칙이 없습니다 — $ruleName" }

# 서버가 아직 돌고 있으면 내린다. 등록만 지우고 프로세스를 두면 포트를 계속 잡고 있다.
$listening = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
if ($listening) {
  foreach ($pidValue in ($listening | Select-Object -ExpandProperty OwningProcess -Unique)) {
    try { Stop-Process -Id $pidValue -Force; Done "실행 중이던 서버 프로세스 종료 — PID $pidValue" } catch { Warn "프로세스 $pidValue 를 내리지 못했습니다." }
  }
}

if ($RemoveData) {
  if (Test-Path -LiteralPath $DataRoot) {
    Write-Host ''
    Warn "자료를 통째로 지웁니다: $DataRoot"
    Warn '업무 데이터와 백업이 함께 사라집니다. 되돌릴 수 없습니다.'
    $answer = Read-Host '정말 지우려면 「삭제」라고 입력하십시오'
    if ($answer -eq '삭제') {
      Remove-Item -LiteralPath $DataRoot -Recurse -Force
      Done "자료 삭제 — $DataRoot"
    } else {
      Warn '자료는 그대로 두었습니다.'
    }
  }
} else {
  Warn "자료는 그대로 둡니다 — $DataRoot"
  Warn '자료까지 지우려면 -RemoveData 를 붙여 다시 실행하십시오.'
}

Write-Host ''
Done '제거를 마쳤습니다.'
Write-Host ''
