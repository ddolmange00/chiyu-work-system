[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$BackupRoot = Join-Path $ProductRoot 'backups'
New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$ContainerPath = "/tmp/chiyu-$Stamp.dump"
$BackupPath = Join-Path $BackupRoot "chiyu-demo-$Stamp.dump"

try {
  & docker exec chiyu-demo-postgres pg_dump -U chiyu_owner -d chiyu_demo -Fc -f $ContainerPath
  if ($LASTEXITCODE -ne 0) { throw '컨테이너 백업 생성에 실패했습니다.' }
  & docker cp "chiyu-demo-postgres:$ContainerPath" $BackupPath
  if ($LASTEXITCODE -ne 0) { throw '백업 파일 복사에 실패했습니다.' }
} finally {
  & docker exec chiyu-demo-postgres rm -f -- $ContainerPath *> $null
}

$Hash = (Get-FileHash -LiteralPath $BackupPath -Algorithm SHA256).Hash
Write-Host "백업 완료: $BackupPath" -ForegroundColor Green
Write-Host "SHA-256: $Hash"
