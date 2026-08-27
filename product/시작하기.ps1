[CmdletBinding()]
param(
  [switch]$SkipInstall,
  [switch]$SkipBuild,
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$RuntimeDir = Join-Path $ProductRoot '.runtime'
$StatePath = Join-Path $RuntimeDir 'processes.json'
Set-Location -LiteralPath $ProductRoot

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Command 실행 실패 (exit $LASTEXITCODE)" }
}

function Test-DockerEngine {
  & docker info *> $null
  return $LASTEXITCODE -eq 0
}

Write-Host '[1/6] 실행 환경 확인'
Invoke-Checked 'pnpm.cmd' @('run','runtime')
if (-not (Test-DockerEngine)) {
  $DockerDesktopCandidates = @(
    (Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'),
    (Join-Path $env:LOCALAPPDATA 'Docker\Docker Desktop.exe')
  )
  $DockerDesktop = $DockerDesktopCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $DockerDesktop) { throw 'Docker Desktop을 찾지 못했습니다. 먼저 Docker Desktop을 설치해 주세요.' }
  Start-Process -FilePath $DockerDesktop -WindowStyle Hidden
  $DockerDeadline = (Get-Date).AddSeconds(120)
  while (-not (Test-DockerEngine)) {
    if ((Get-Date) -gt $DockerDeadline) { throw 'Docker 엔진 시작 시간이 초과됐습니다.' }
    Start-Sleep -Seconds 1
  }
}

Write-Host '[2/6] 패키지 준비'
if (-not $SkipInstall -and -not (Test-Path -LiteralPath (Join-Path $ProductRoot 'node_modules'))) {
  Invoke-Checked 'pnpm.cmd' @('install','--frozen-lockfile')
}

Write-Host '[3/6] PostgreSQL Vault 준비'
Invoke-Checked 'pnpm.cmd' @('db:up')
Invoke-Checked 'pnpm.cmd' @('db:migrate')
Invoke-Checked 'pnpm.cmd' @('db:seed')

Write-Host '[4/6] 프로그램 빌드'
if (-not $SkipBuild) { Invoke-Checked 'pnpm.cmd' @('build') }

New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
$ApiPid = $null
$Ready = $false
try { $Ready = (Invoke-RestMethod -Uri 'http://127.0.0.1:43100/health/ready' -TimeoutSec 2).status -eq 'ready' } catch { $Ready = $false }
if (-not $Ready) {
  Write-Host '[5/6] 로컬 Vault API 시작'
  $ApiProcess = Start-Process -FilePath 'node.exe' -ArgumentList @('--env-file=../../.env.demo','--env-file-if-exists=../../.runtime/secrets.env','--import','tsx','src/server.ts') -WorkingDirectory (Join-Path $ProductRoot 'services\api') -WindowStyle Hidden -RedirectStandardOutput (Join-Path $RuntimeDir 'api.out.log') -RedirectStandardError (Join-Path $RuntimeDir 'api.err.log') -PassThru
  $ApiPid = $ApiProcess.Id
  $ApiDeadline = (Get-Date).AddSeconds(30)
  do {
    Start-Sleep -Milliseconds 250
    try { $Ready = (Invoke-RestMethod -Uri 'http://127.0.0.1:43100/health/ready' -TimeoutSec 2).status -eq 'ready' } catch { $Ready = $false }
    if ($ApiProcess.HasExited) { throw "API가 시작 중 종료됐습니다. .runtime\api.err.log를 확인해 주세요." }
  } until ($Ready -or (Get-Date) -gt $ApiDeadline)
  if (-not $Ready) { throw 'Vault API 준비 시간이 초과됐습니다.' }
} else {
  Write-Host '[5/6] 기존 로컬 Vault API 재사용'
}

$ElectronLauncherPid = $null
if (-not $NoLaunch) {
  Write-Host '[6/6] 치유 업무 시스템 실행'
  $InstalledExecutable = Join-Path $env:LOCALAPPDATA 'Programs\@chiyudesktop\치유 업무 시스템.exe'
  if (Test-Path -LiteralPath $InstalledExecutable) {
    $ElectronLauncher = Start-Process -FilePath $InstalledExecutable -WorkingDirectory (Split-Path -Parent $InstalledExecutable) -PassThru
  } else {
    $ElectronLauncher = Start-Process -FilePath 'pnpm.cmd' -ArgumentList @('--filter','@chiyu/desktop','start') -WorkingDirectory $ProductRoot -WindowStyle Hidden -PassThru
  }
  $ElectronLauncherPid = $ElectronLauncher.Id
} else {
  Write-Host '[6/6] 화면 실행 생략'
}

[pscustomobject]@{
  productRoot = $ProductRoot
  apiPid = $ApiPid
  electronLauncherPid = $ElectronLauncherPid
  startedAt = (Get-Date).ToString('o')
} | ConvertTo-Json | Set-Content -LiteralPath $StatePath -Encoding utf8

# 설치본 앱이 다음부터 API를 스스로 시작할 수 있도록 서버 폴더 위치를 알려준다.
$AppDataDir = Join-Path $env:APPDATA '치유 업무 시스템'
New-Item -ItemType Directory -Path $AppDataDir -Force | Out-Null
[pscustomobject]@{ productRoot = $ProductRoot } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $AppDataDir 'local-server.json') -Encoding utf8

Write-Host ''
Write-Host '준비 완료: PostgreSQL Vault와 기기 인증 API가 연결됐습니다.' -ForegroundColor Green
Write-Host '종료할 때는 product\종료하기.ps1을 실행하세요. Docker 데이터는 보존됩니다.'
