[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$StatePath = Join-Path $ProductRoot '.runtime\processes.json'

if (Test-Path -LiteralPath $StatePath) {
  $State = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
  if ($State.apiPid) {
    $ApiProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($State.apiPid)" -ErrorAction SilentlyContinue
    if ($ApiProcess -and $ApiProcess.ExecutablePath.EndsWith('node.exe',[System.StringComparison]::OrdinalIgnoreCase) -and $ApiProcess.CommandLine -like '*--env-file=../../.env.demo*' -and $ApiProcess.CommandLine -like '*src/server.ts*') {
      Stop-Process -Id $State.apiPid
      Write-Host '로컬 Vault API를 종료했습니다.'
    }
  }
  if ($State.electronLauncherPid -and (Get-Process -Id $State.electronLauncherPid -ErrorAction SilentlyContinue)) {
    Stop-Process -Id $State.electronLauncherPid -ErrorAction SilentlyContinue
  }
}

$ProductPrefix = $ProductRoot.TrimEnd('\') + '\'
$ElectronProcesses = Get-CimInstance Win32_Process | Where-Object {
  $_.ExecutablePath -and $_.ExecutablePath.StartsWith($ProductPrefix,[System.StringComparison]::OrdinalIgnoreCase) -and
  $_.ExecutablePath.EndsWith('electron.exe',[System.StringComparison]::OrdinalIgnoreCase)
}
foreach ($Process in $ElectronProcesses) { Stop-Process -Id $Process.ProcessId -ErrorAction SilentlyContinue }

if (Test-Path -LiteralPath $StatePath) { Remove-Item -LiteralPath $StatePath }
Write-Host '치유 업무 시스템을 종료했습니다. PostgreSQL Docker 데이터는 그대로 보존됩니다.' -ForegroundColor Green
