[CmdletBinding()]
param(
  [string]$Destination
)

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$RuntimeRoot = Join-Path $ProductRoot '.runtime'
$PostgresVersion = '18.6-1'
$ArchiveName = "postgresql-$PostgresVersion-windows-x64-binaries.zip"
$DownloadUrl = "https://get.enterprisedb.com/postgresql/$ArchiveName"
$ExpectedSha256 = 'FBE23DA234EE31547BF8A36D29DFD81E82B849DF2D2B78D2EECB43D360252F8C'
$CacheDir = Join-Path $RuntimeRoot 'vendor-cache'
$ArchivePath = Join-Path $CacheDir $ArchiveName
$ExtractRoot = Join-Path $RuntimeRoot "extract-postgresql-$PostgresVersion"
$TargetRoot = if ($Destination) { [IO.Path]::GetFullPath($Destination) } else { Join-Path $RuntimeRoot 'embedded\postgresql' }

function Assert-RuntimeChild([string]$Candidate, [string]$Label) {
  $runtimePrefix = $RuntimeRoot.TrimEnd('\') + '\'
  $resolved = [IO.Path]::GetFullPath($Candidate)
  if (-not $resolved.StartsWith($runtimePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "$Label 경로는 product\.runtime 아래여야 합니다: $resolved"
  }
}

function Remove-RuntimeDirectory([string]$Candidate, [string]$Label) {
  Assert-RuntimeChild $Candidate $Label
  if (Test-Path -LiteralPath $Candidate) {
    Remove-Item -LiteralPath $Candidate -Recurse -Force
  }
}

New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null
if (-not (Test-Path -LiteralPath $ArchivePath)) {
  Write-Host "PostgreSQL $PostgresVersion 공식 Windows 바이너리를 받는 중입니다."
  Invoke-WebRequest -Uri $DownloadUrl -OutFile $ArchivePath -UseBasicParsing
}

$ActualSha256 = (Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash.ToUpperInvariant()
if ($ActualSha256 -ne $ExpectedSha256) {
  throw "PostgreSQL ZIP SHA-256 불일치: expected=$ExpectedSha256 actual=$ActualSha256"
}

$RequiredExecutables = @('postgres.exe', 'initdb.exe', 'pg_ctl.exe', 'createdb.exe', 'psql.exe')
$Ready = (Test-Path -LiteralPath (Join-Path $TargetRoot 'runtime.json'))
foreach ($Executable in $RequiredExecutables) {
  $Ready = $Ready -and (Test-Path -LiteralPath (Join-Path $TargetRoot "bin\$Executable"))
}
if ($Ready) {
  $Marker = Get-Content -LiteralPath (Join-Path $TargetRoot 'runtime.json') -Raw | ConvertFrom-Json
  if ($Marker.version -eq $PostgresVersion -and $Marker.archiveSha256 -eq $ExpectedSha256) {
    Write-Host "PostgreSQL 내장 런타임 준비됨: $TargetRoot"
    exit 0
  }
}

Assert-RuntimeChild $TargetRoot 'PostgreSQL 대상'
Remove-RuntimeDirectory $ExtractRoot 'PostgreSQL 압축 임시 폴더'
Remove-RuntimeDirectory $TargetRoot 'PostgreSQL 대상'
New-Item -ItemType Directory -Path $ExtractRoot -Force | Out-Null
New-Item -ItemType Directory -Path $TargetRoot -Force | Out-Null

try {
  Expand-Archive -LiteralPath $ArchivePath -DestinationPath $ExtractRoot -Force
  $SourceRoot = Join-Path $ExtractRoot 'pgsql'
  foreach ($Directory in @('bin', 'lib', 'share')) {
    $Source = Join-Path $SourceRoot $Directory
    if (-not (Test-Path -LiteralPath $Source)) { throw "PostgreSQL ZIP 구성 누락: pgsql\$Directory" }
    Copy-Item -LiteralPath $Source -Destination (Join-Path $TargetRoot $Directory) -Recurse
  }
  foreach ($License in @('server_license.txt', 'commandlinetools_3rd_party_licenses.txt')) {
    $Source = Join-Path $SourceRoot $License
    if (Test-Path -LiteralPath $Source) { Copy-Item -LiteralPath $Source -Destination $TargetRoot }
  }
  foreach ($Executable in $RequiredExecutables) {
    if (-not (Test-Path -LiteralPath (Join-Path $TargetRoot "bin\$Executable"))) {
      throw "PostgreSQL 실행 파일 누락: $Executable"
    }
  }
  [ordered]@{
    version = $PostgresVersion
    source = $DownloadUrl
    archiveSha256 = $ExpectedSha256
    preparedAt = (Get-Date).ToUniversalTime().ToString('o')
  } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $TargetRoot 'runtime.json') -Encoding UTF8
} finally {
  Remove-RuntimeDirectory $ExtractRoot 'PostgreSQL 압축 임시 폴더'
}

Write-Host "PostgreSQL 내장 런타임 준비 완료: $TargetRoot"
