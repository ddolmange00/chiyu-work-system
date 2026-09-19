[CmdletBinding()]
param([string]$InstallerPath)

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (-not $InstallerPath) {
  $InstallerPath = (Get-ChildItem -LiteralPath (Join-Path $ProductRoot 'apps\desktop\release') -Filter '*0.5.2-pilot.exe' | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}
$InstallerPath = (Resolve-Path -LiteralPath $InstallerPath).Path
$SevenZip = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\7zip@1.0.0\7zip-win-x64-a34pt\bin\7za.exe'
if (-not (Test-Path -LiteralPath $SevenZip)) { throw "7-Zip not found: $SevenZip" }
$TempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
$ExtractRoot = Join-Path $TempBase ('chiyu-shell-installer-verify-' + [guid]::NewGuid().ToString('N'))

try {
  New-Item -ItemType Directory -Path $ExtractRoot | Out-Null
  & $SevenZip x $InstallerPath "-o$ExtractRoot" -y
  if ($LASTEXITCODE -ne 0) { throw "Installer extraction failed (exit $LASTEXITCODE)" }
  $env:CHIIYU_TEST_RESOURCES_ROOT = Join-Path $ExtractRoot 'resources\embedded'
  $env:CHIIYU_TEST_DESKTOP_RUNTIME = Join-Path $ExtractRoot 'resources\app\dist-main\main\embeddedServer.js'
  & node.exe (Join-Path $PSScriptRoot 'verify-record-lifecycle.mjs')
  if ($LASTEXITCODE -ne 0) { throw "Packaged record lifecycle failed (exit $LASTEXITCODE)" }
} finally {
  Remove-Item Env:\CHIIYU_TEST_RESOURCES_ROOT -ErrorAction SilentlyContinue
  Remove-Item Env:\CHIIYU_TEST_DESKTOP_RUNTIME -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $ExtractRoot) {
    $ResolvedRoot = (Resolve-Path -LiteralPath $ExtractRoot).Path
    if (-not $ResolvedRoot.StartsWith($TempBase,[System.StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $ResolvedRoot) -notlike 'chiyu-shell-installer-verify-*') {
      throw "Invalid installer verification cleanup path: $ResolvedRoot"
    }
    Remove-Item -LiteralPath $ResolvedRoot -Recurse -Force
  }
}
