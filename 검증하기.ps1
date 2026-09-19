[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path
Set-Location -LiteralPath $ProductRoot

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Command 실행 실패 (exit $LASTEXITCODE)" }
}

Invoke-Checked 'pnpm.cmd' @('setup:demo')
Invoke-Checked 'pnpm.cmd' @('check')
Invoke-Checked 'pnpm.cmd' @('test')
Invoke-Checked 'pnpm.cmd' @('build')
Invoke-Checked 'pnpm.cmd' @('exec','playwright','install','chromium')
Invoke-Checked 'pnpm.cmd' @('test:e2e')
Write-Host '전체 검증을 통과했습니다.' -ForegroundColor Green
