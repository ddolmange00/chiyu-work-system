[CmdletBinding()]
param([string]$BackupPath)

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$BackupRoot = Join-Path $ProductRoot 'backups'
if (-not $BackupPath) {
  $Latest = Get-ChildItem -LiteralPath $BackupRoot -Filter '*.dump' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $Latest) { throw '검증할 백업이 없습니다. 먼저 백업하기.ps1을 실행하세요.' }
  $BackupPath = $Latest.FullName
}
$ResolvedBackup = (Resolve-Path -LiteralPath $BackupPath).Path
$ResolvedRoot = (Resolve-Path -LiteralPath $BackupRoot).Path.TrimEnd('\') + '\'
if (-not $ResolvedBackup.StartsWith($ResolvedRoot,[System.StringComparison]::OrdinalIgnoreCase)) { throw 'product\backups 안의 백업만 복구 검증할 수 있습니다.' }

$Suffix = [guid]::NewGuid().ToString('N').Substring(0,8)
$CheckDatabase = "chiyu_restore_check_$Suffix"
if ($CheckDatabase -notmatch '^chiyu_restore_check_[a-f0-9]{8}$') { throw '복구 검증 DB 이름 검증 실패' }
$ContainerPath = "/tmp/$CheckDatabase.dump"

try {
  & docker cp $ResolvedBackup "chiyu-demo-postgres:$ContainerPath"
  if ($LASTEXITCODE -ne 0) { throw '백업을 검증 컨테이너로 복사하지 못했습니다.' }
  & docker exec chiyu-demo-postgres createdb -U chiyu_owner $CheckDatabase
  if ($LASTEXITCODE -ne 0) { throw '격리된 검증 DB를 만들지 못했습니다.' }
  & docker exec chiyu-demo-postgres pg_restore -U chiyu_owner -d $CheckDatabase --no-owner --no-privileges $ContainerPath
  if ($LASTEXITCODE -ne 0) { throw '백업 복원에 실패했습니다.' }
  $Counts = & docker exec chiyu-demo-postgres psql -U chiyu_owner -d $CheckDatabase -tAc 'select (select count(*) from inquiry) || '' inquiries / '' || (select count(*) from case_record) || '' cases / '' || (select count(*) from schema_migration) || '' migrations'';'
  if ($LASTEXITCODE -ne 0) { throw '복원된 원장 검사에 실패했습니다.' }
  Write-Host "복구 검증 통과: $Counts" -ForegroundColor Green
} finally {
  & docker exec chiyu-demo-postgres dropdb -U chiyu_owner --if-exists $CheckDatabase *> $null
  & docker exec chiyu-demo-postgres rm -f -- $ContainerPath *> $null
}
