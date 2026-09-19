[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$PrepareScript = Join-Path $ProductRoot 'scripts\prepare-brand-assets.py'

python $PrepareScript
if ($LASTEXITCODE -ne 0) {
  throw "치유 브랜드 아이콘 생성에 실패했습니다."
}

Write-Host "첨부된 치유 심볼로 앱·바탕화면·렌더러 아이콘을 갱신했습니다."
