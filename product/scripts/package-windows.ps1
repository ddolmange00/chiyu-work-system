[CmdletBinding()]
param([switch]$ReuseVerifiedArchive)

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
  New-Item -ItemType Directory -Path (Split-Path -Parent $Destination) -Force | Out-Null
  Copy-Item -LiteralPath $PhysicalSource -Destination $Destination -Recurse
}

function Copy-WorkspaceRuntimeModule([string]$ModuleName, [string]$SourcePath, [string]$NodeModulesRoot) {
  $SourceItem = Get-Item -LiteralPath $SourcePath
  $PhysicalSource = if ($SourceItem.Target) { $SourceItem.Target } else { $SourceItem.FullName }
  $PhysicalSource = (Resolve-Path -LiteralPath $PhysicalSource).Path
  $Destination = Join-Path $NodeModulesRoot $ModuleName
  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $PhysicalSource 'package.json') -Destination $Destination
  Copy-Item -LiteralPath (Join-Path $PhysicalSource 'src') -Destination $Destination -Recurse
  $Dist = Join-Path $PhysicalSource 'dist'
  if (Test-Path -LiteralPath $Dist) { Copy-Item -LiteralPath $Dist -Destination $Destination -Recurse }
}

Set-Location -LiteralPath $ProductRoot
try {
  if (-not $ReuseVerifiedArchive) { Invoke-Checked 'pnpm.cmd' @('archive:local:build') }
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
  # main 이 서로 불러오는 파일은 빌드 결과 전부다. 손으로 적은 목록은 새 파일(ga4·nightlyDrafts·
  # kinCloudDraft·archiveStatsWorker)을 두 번 빠뜨려 설치본이 켜자마자 죽었다. 이전 서버 시작 코드만 뺀다.
  foreach ($MainFile in Get-ChildItem -LiteralPath (Join-Path $DesktopRoot 'dist-main\main') -Filter '*.js' -File) {
    if ($MainFile.Name -eq 'embeddedServer.js') { continue }
    Copy-Item -LiteralPath $MainFile.FullName -Destination $StagedMain
  }
  Copy-Item -LiteralPath (Join-Path $DesktopRoot 'dist-main\preload\index.js') -Destination $StagedPreload
  Copy-Item -LiteralPath (Join-Path $DesktopRoot 'dist-renderer') -Destination $AppRoot -Recurse
  $MarketingRoot = Join-Path $AppRoot 'marketing'
  New-Item -ItemType Directory -Path $MarketingRoot -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $DesktopRoot 'marketing\engine') -Destination $MarketingRoot -Recurse
  Copy-Item -LiteralPath (Join-Path $DesktopRoot 'marketing\frontend') -Destination $MarketingRoot -Recurse
  # 작업실 꾸러미(계약 §16.1). 빠지면 AI 가 지침 없는 폴더에서 돈다 — engine·frontend 와 같이 넣는다.
  Copy-Item -LiteralPath (Join-Path $DesktopRoot 'marketing\agent-kit') -Destination $MarketingRoot -Recurse
  # venv 는 만든 PC 의 시스템 파이썬을 참조한다(pyvenv.cfg home). 그대로 넣으면 사무소 PC 에
  # 같은 파이썬이 없을 때 표준 라이브러리를 찾지 못한다. 그래서 독립 런타임을 넣는다.
  Copy-Item -LiteralPath (Join-Path $ProductRoot '.runtime\marketing-embedded') -Destination (Join-Path $MarketingRoot 'runtime') -Recurse
  $MarketingPython = Join-Path $MarketingRoot 'runtime\python.exe'
  Invoke-Checked $MarketingPython @('-c','import numpy, openpyxl, pandas, requests')
  # 동봉한 런타임이 만든 PC 의 파이썬을 참조하지 않는지 확인한다.
  $BasePrefix = & $MarketingPython '-c' 'import sys; print(sys.base_prefix)'
  if ($BasePrefix -notlike (Join-Path $MarketingRoot 'runtime') + '*') { throw "동봉 파이썬이 외부 설치를 참조합니다: $BasePrefix" }
  # electron-builder의 --prepackaged 경로에는 pnpm 의존성이 자동 포함되지 않는다.
  # 메인 프로세스가 창 생성 전에 불러오는 Vault 암호화 모듈과 직접 의존성을 명시적으로 동봉한다.
  $RuntimeNodeModules = Join-Path $AppRoot 'node_modules'
  New-Item -ItemType Directory -Path $RuntimeNodeModules -Force | Out-Null
  $SodiumWrapper = Join-Path $DesktopRoot 'node_modules\libsodium-wrappers-sumo'
  $SodiumRuntime = Join-Path ((Get-Item -LiteralPath $SodiumWrapper).Target) '..\libsodium-sumo'
  Copy-RuntimeModule 'libsodium-wrappers-sumo' $SodiumWrapper $RuntimeNodeModules
  Copy-RuntimeModule 'libsodium-sumo' $SodiumRuntime $RuntimeNodeModules
  foreach ($WorkspaceModule in @('archive-query','case-forms','case-workbook')) {
    Copy-WorkspaceRuntimeModule "@chiyu/$WorkspaceModule" (Join-Path $DesktopRoot "node_modules\@chiyu\$WorkspaceModule") $RuntimeNodeModules
  }
  # archive-query 의 개발 진입점은 TypeScript 원문이다. 설치본 node_modules 에서는
  # TypeScript 실행을 기대하지 않고, 바로 앞 build 가 만든 CommonJS 를 진입점으로 쓴다.
  $ArchiveRuntimePackagePath = Join-Path $RuntimeNodeModules '@chiyu\archive-query\package.json'
  @{
    name = '@chiyu/archive-query'
    private = $true
    main = './dist/index.js'
    exports = @{ '.' = './dist/index.js' }
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ArchiveRuntimePackagePath -Encoding utf8
  $XlsxRuntime = Join-Path $ProductRoot 'packages\case-workbook\node_modules\xlsx'
  Copy-RuntimeModule 'xlsx' $XlsxRuntime $RuntimeNodeModules
  $ArchiveRoot = Join-Path $Stage 'resources\archive'
  New-Item -ItemType Directory -Path $ArchiveRoot -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $ProductRoot '.runtime\local\public-archive.sqlite3') -Destination (Join-Path $ArchiveRoot 'public-archive.sqlite3')
  foreach ($Required in @(
    (Join-Path $ArchiveRoot 'public-archive.sqlite3'),
    (Join-Path $AppRoot 'dist-main\main\localVault.js'),
    (Join-Path $AppRoot 'dist-main\main\localCrypto.js'),
    (Join-Path $AppRoot 'dist-main\main\marketingRuntime.js'),
    (Join-Path $AppRoot 'dist-main\main\claudeCliRuntime.js'),
    (Join-Path $AppRoot 'dist-main\main\analytics.js'),
    (Join-Path $AppRoot 'dist-main\main\marketingPlaybook.js'),
    (Join-Path $AppRoot 'dist-main\main\ga4.js'),
    (Join-Path $AppRoot 'dist-main\main\nightlyDrafts.js'),
    (Join-Path $AppRoot 'dist-main\main\kinCloudDraft.js'),
    (Join-Path $AppRoot 'dist-main\main\archiveStatsWorker.js'),
    (Join-Path $RuntimeNodeModules '@chiyu\archive-query\dist\index.js'),
    (Join-Path $RuntimeNodeModules '@chiyu\archive-query\package.json'),
    (Join-Path $RuntimeNodeModules '@chiyu\case-forms\package.json'),
    (Join-Path $RuntimeNodeModules '@chiyu\case-workbook\package.json'),
    (Join-Path $RuntimeNodeModules 'xlsx\package.json'),
    (Join-Path $MarketingRoot 'engine\console_server.py'),
    (Join-Path $MarketingRoot 'frontend\index.html'),
    (Join-Path $MarketingRoot 'runtime\python.exe')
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
