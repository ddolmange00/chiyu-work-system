[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$DesktopRoot = Join-Path $ProductRoot 'apps\desktop'
$ElectronDist = (Resolve-Path -LiteralPath (Join-Path $DesktopRoot 'node_modules\electron\dist')).Path
$TempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
$StageRoot = Join-Path $TempBase ('chiyu-package-' + [guid]::NewGuid().ToString('N'))
$Stage = Join-Path $StageRoot 'win-unpacked'

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Command 실행 실패 (exit $LASTEXITCODE)" }
}

function Copy-RuntimeModule([string]$ModuleName, [string]$SourcePath, [string]$NodeModulesRoot) {
  $SourceItem = Get-Item -LiteralPath $SourcePath
  $PhysicalSource = if ($SourceItem.Target) { $SourceItem.Target } else { $SourceItem.FullName }
  $PhysicalSource = (Resolve-Path -LiteralPath $PhysicalSource).Path
  $Destination = Join-Path $NodeModulesRoot $ModuleName
  Copy-Item -LiteralPath $PhysicalSource -Destination $Destination -Recurse
}

Set-Location -LiteralPath $ProductRoot
try {
  Invoke-Checked 'pnpm.cmd' @('archive:local:build')
  Invoke-Checked 'pnpm.cmd' @('archive:local:verify')
  Invoke-Checked 'pnpm.cmd' @('build')
  # 설치본을 만들기 전에 앱이 실제로 열리는지 확인한다. 시작 경로 결함은 테스트가 잡지 못한다.
  Invoke-Checked 'pnpm.cmd' @('desktop:verify-launch')
  New-Item -ItemType Directory -Path $Stage -Force | Out-Null
  foreach ($Entry in Get-ChildItem -LiteralPath $ElectronDist -Force) {
    $DestinationName = if ($Entry.Name -eq 'electron.exe') { '치유 업무 시스템.exe' } else { $Entry.Name }
    try {
      Copy-Item -LiteralPath $Entry.FullName -Destination (Join-Path $Stage $DestinationName) -Recurse
    } catch {
      throw "Electron 배포 파일 복사 실패 ($($Entry.Name)): $($_.Exception.Message)"
    }
  }
  $AppRoot = Join-Path $Stage 'resources\app'
  New-Item -ItemType Directory -Path $AppRoot -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $DesktopRoot 'package.json') -Destination $AppRoot
  $StagedMain = Join-Path $AppRoot 'dist-main\main'
  $StagedPreload = Join-Path $AppRoot 'dist-main\preload'
  New-Item -ItemType Directory -Path $StagedMain -Force | Out-Null
  New-Item -ItemType Directory -Path $StagedPreload -Force | Out-Null
  foreach ($MainFile in @('index.js','localCrypto.js','localVault.js','dataFolders.js','operatorVault.js')) {
    Copy-Item -LiteralPath (Join-Path $DesktopRoot "dist-main\main\$MainFile") -Destination $StagedMain
  }
  Copy-Item -LiteralPath (Join-Path $DesktopRoot 'dist-main\preload\index.js') -Destination $StagedPreload
  Copy-Item -LiteralPath (Join-Path $DesktopRoot 'dist-renderer') -Destination $AppRoot -Recurse
  # electron-builder의 --prepackaged 경로에는 pnpm 의존성이 자동 포함되지 않는다.
  # 메인 프로세스가 창 생성 전에 불러오는 Vault 암호화 모듈과 직접 의존성을 명시적으로 동봉한다.
  $RuntimeNodeModules = Join-Path $AppRoot 'node_modules'
  New-Item -ItemType Directory -Path $RuntimeNodeModules -Force | Out-Null
  $SodiumWrapper = Join-Path $DesktopRoot 'node_modules\libsodium-wrappers-sumo'
  $SodiumRuntime = Join-Path ((Get-Item -LiteralPath $SodiumWrapper).Target) '..\libsodium-sumo'
  Copy-RuntimeModule 'libsodium-wrappers-sumo' $SodiumWrapper $RuntimeNodeModules
  Copy-RuntimeModule 'libsodium-sumo' $SodiumRuntime $RuntimeNodeModules
  $ArchiveRoot = Join-Path $Stage 'resources\archive'
  New-Item -ItemType Directory -Path $ArchiveRoot -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $ProductRoot '.runtime\local\public-archive.sqlite3') -Destination (Join-Path $ArchiveRoot 'public-archive.sqlite3')
  foreach ($Required in @(
    (Join-Path $ArchiveRoot 'public-archive.sqlite3'),
    (Join-Path $AppRoot 'dist-main\main\localVault.js'),
    (Join-Path $AppRoot 'dist-main\main\localCrypto.js')
  )) {
    if (-not (Test-Path -LiteralPath $Required)) { throw "설치 리소스 누락: $Required" }
  }
  if (Test-Path -LiteralPath (Join-Path $Stage 'resources\embedded')) { throw '로컬 전용 설치본에 embedded 서버 리소스가 포함되었습니다.' }
  if (Test-Path -LiteralPath (Join-Path $AppRoot 'dist-main\main\embeddedServer.js')) { throw '로컬 전용 설치본에 이전 서버 시작 코드가 포함되었습니다.' }
  $ForbiddenText = Get-ChildItem -LiteralPath (Join-Path $AppRoot 'dist-main'),(Join-Path $AppRoot 'dist-renderer') -Recurse -File |
    Where-Object { $_.Extension -in @('.js','.html') } |
    Select-String -SimpleMatch -Pattern '127.0.0.1:43100','127.0.0.1:55439','서버·Vault 연결 설정'
  if ($ForbiddenText) { throw "로컬 전용 설치본에 이전 서버 연결 문자열이 포함되었습니다: $($ForbiddenText[0].Path)" }
  Invoke-Checked 'pnpm.cmd' @('--filter','@chiyu/desktop','exec','electron-builder','--win','--x64','--prepackaged',$Stage)
} finally {
  if (Test-Path -LiteralPath $StageRoot) {
    $ResolvedStage = (Resolve-Path -LiteralPath $StageRoot).Path
    if (-not $ResolvedStage.StartsWith($TempBase,[System.StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $ResolvedStage) -notlike 'chiyu-package-*') {
      throw "임시 패키지 경로 검증 실패: $ResolvedStage"
    }
    Remove-Item -LiteralPath $ResolvedStage -Recurse -Force
  }
}
