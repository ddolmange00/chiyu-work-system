[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$DesktopRoot = Join-Path $ProductRoot 'apps\desktop'
$ReleaseRoot = Join-Path $DesktopRoot 'release'
$BaseInstaller = Get-ChildItem -LiteralPath $ReleaseRoot -Filter '*0.5.1-pilot.exe' |
  Where-Object { $_.Name -notlike '*blockmap*' } |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if (-not $BaseInstaller) { throw '0.5.1 기준 설치본을 찾을 수 없습니다.' }
$SevenZip = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\7zip@1.0.0\7zip-win-x64-a34pt\bin\7za.exe'
if (-not (Test-Path -LiteralPath $SevenZip)) { throw "7-Zip 실행 파일을 찾을 수 없습니다: $SevenZip" }
$TempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
$StageRoot = Join-Path $TempBase ('chiyu-shell-package-' + [guid]::NewGuid().ToString('N'))
$Stage = Join-Path $StageRoot 'win-unpacked'

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Command 실행 실패 (exit $LASTEXITCODE)" }
}

function Assert-StagePath([string]$Target) {
  $FullTarget = [IO.Path]::GetFullPath($Target)
  $StagePrefix = [IO.Path]::GetFullPath($Stage).TrimEnd('\') + '\'
  if (-not $FullTarget.StartsWith($StagePrefix,[System.StringComparison]::OrdinalIgnoreCase)) {
    throw "배포 스냅샷 밖의 경로입니다: $FullTarget"
  }
}

function Replace-StageDirectory([string]$Source, [string]$Destination) {
  Assert-StagePath $Destination
  if (Test-Path -LiteralPath $Destination) { Remove-Item -LiteralPath $Destination -Recurse -Force }
  Copy-Item -LiteralPath $Source -Destination $Destination -Recurse
}

function Get-TreeFingerprint([string]$Root) {
  $RootPath = (Resolve-Path -LiteralPath $Root).Path
  $Lines = Get-ChildItem -LiteralPath $RootPath -File -Recurse |
    Sort-Object FullName |
    ForEach-Object { '{0}:{1}' -f $_.FullName.Substring($RootPath.Length).TrimStart('\'),(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
  $Sha = [Security.Cryptography.SHA256]::Create()
  try {
    $Bytes = [Text.Encoding]::UTF8.GetBytes(($Lines -join "`n"))
    return [BitConverter]::ToString($Sha.ComputeHash($Bytes)).Replace('-','').ToLowerInvariant()
  } finally { $Sha.Dispose() }
}

Set-Location -LiteralPath $ProductRoot
try {
  Invoke-Checked 'pnpm.cmd' @('example:workbook')
  foreach ($Package in @('@chiyu/contracts','@chiyu/security','@chiyu/api','@chiyu/desktop')) {
    Invoke-Checked 'pnpm.cmd' @('--filter',$Package,'build')
  }
  New-Item -ItemType Directory -Path $Stage -Force | Out-Null
  Invoke-Checked $SevenZip @('x',$BaseInstaller.FullName,"-o$Stage",'-y')

  $ArchiveRoot = Join-Path $Stage 'resources\embedded\server\public-data'
  $DomainRoot = Join-Path $Stage 'resources\embedded\server\node_modules\@chiyu\domain'
  $ArchiveBefore = Get-TreeFingerprint $ArchiveRoot
  $DomainBefore = Get-TreeFingerprint $DomainRoot

  $AppRoot = Join-Path $Stage 'resources\app'
  $BaseEmbeddedServer = Join-Path $StageRoot 'embeddedServer-0.5.1.js'
  Copy-Item -LiteralPath (Join-Path $AppRoot 'dist-main\main\embeddedServer.js') -Destination $BaseEmbeddedServer
  Copy-Item -LiteralPath (Join-Path $DesktopRoot 'package.json') -Destination (Join-Path $AppRoot 'package.json') -Force
  Replace-StageDirectory (Join-Path $DesktopRoot 'dist-main') (Join-Path $AppRoot 'dist-main')
  Copy-Item -LiteralPath $BaseEmbeddedServer -Destination (Join-Path $AppRoot 'dist-main\main\embeddedServer.js') -Force
  Replace-StageDirectory (Join-Path $DesktopRoot 'dist-renderer') (Join-Path $AppRoot 'dist-renderer')

  $ServerRoot = Join-Path $Stage 'resources\embedded\server'
  $StagedApp = Join-Path $ServerRoot 'dist\src\app.js'
  $BaseApp = Join-Path $StageRoot 'base-app.js'
  Copy-Item -LiteralPath $StagedApp -Destination $BaseApp
  Invoke-Checked 'node.exe' @((Join-Path $PSScriptRoot 'patch-pilot-shell-server.mjs'),'--base',$BaseApp,'--current',(Join-Path $ProductRoot 'services\api\dist\src\app.js'),'--output',$StagedApp)
  Replace-StageDirectory (Join-Path $ProductRoot 'packages\contracts\dist') (Join-Path $ServerRoot 'node_modules\@chiyu\contracts\dist')
  Copy-Item -LiteralPath (Join-Path $ProductRoot 'db\migrations\0022_record_soft_delete.sql') -Destination (Join-Path $ServerRoot 'db\migrations\0022_record_soft_delete.sql') -Force
  Copy-Item -LiteralPath (Join-Path $ProductRoot 'db\policies\0004_record_soft_delete.sql') -Destination (Join-Path $ServerRoot 'db\policies\0004_record_soft_delete.sql') -Force
  $ExampleWorkbook = Get-ChildItem -LiteralPath (Join-Path $ProductRoot 'outputs\archive-import-validation') -Filter '*.xlsx' | Select-Object -First 1
  if (-not $ExampleWorkbook) { throw 'Example workbook was not generated.' }
  $StagedWorkbook = Join-Path (Join-Path $Stage 'resources\examples') $ExampleWorkbook.Name
  Copy-Item -LiteralPath $ExampleWorkbook.FullName -Destination $StagedWorkbook -Force

  $ArchiveAfter = Get-TreeFingerprint $ArchiveRoot
  $DomainAfter = Get-TreeFingerprint $DomainRoot
  if ($ArchiveBefore -ne $ArchiveAfter) { throw '0.5.1 공공 아카이브 파일이 변경되었습니다.' }
  if ($DomainBefore -ne $DomainAfter) { throw '0.5.1 아카이브 파서 런타임이 변경되었습니다.' }
  foreach ($Required in @(
    (Join-Path $ServerRoot 'db\migrations\0022_record_soft_delete.sql'),
    (Join-Path $ServerRoot 'db\policies\0004_record_soft_delete.sql'),
    $StagedWorkbook
  )) { if (-not (Test-Path -LiteralPath $Required)) { throw "설치 리소스 누락: $Required" } }

  Write-Host "0.5.1 아카이브 보존 확인: public-data=$ArchiveAfter domain=$DomainAfter"
  Invoke-Checked 'pnpm.cmd' @('--filter','@chiyu/desktop','exec','electron-builder','--win','--x64','--prepackaged',$Stage)
} finally {
  if (Test-Path -LiteralPath $StageRoot) {
    $ResolvedStage = (Resolve-Path -LiteralPath $StageRoot).Path
    if (-not $ResolvedStage.StartsWith($TempBase,[System.StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $ResolvedStage) -notlike 'chiyu-shell-package-*') {
      throw "임시 패키지 경로 검증 실패: $ResolvedStage"
    }
    Remove-Item -LiteralPath $ResolvedStage -Recurse -Force
  }
}
