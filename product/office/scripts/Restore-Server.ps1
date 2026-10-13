[CmdletBinding()]
param([string]$BackupFile='', [string]$Destination='', [string]$ServerAddress='localhost', [int]$Port=43120)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw '복구.cmd 를 관리자 권한으로 실행하세요.'}
if(-not $BackupFile){
  $dialog=New-Object Windows.Forms.OpenFileDialog
  $dialog.Title='암호화된 치유 서버 백업을 선택하세요'
  $dialog.Filter='치유 서버 백업 (*.chiyubackup)|*.chiyubackup'
  if($dialog.ShowDialog() -ne [Windows.Forms.DialogResult]::OK){return}
  $BackupFile=$dialog.FileName
}
if(-not $Destination){$Destination=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) ('ChiyuOfficeServer-Restored-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))}
if(-not [IO.Path]::IsPathRooted($Destination) -or $Destination.StartsWith('\\')){throw '복구 대상은 서버 PC 로컬 디스크의 절대경로여야 합니다.'}
if((Test-Path -LiteralPath $Destination) -and (Get-ChildItem -LiteralPath $Destination -Force | Select-Object -First 1)){throw '대상 폴더가 비어 있지 않습니다. 기존 자료를 덮어쓰지 않습니다.'}
Write-Host "복구 대상: $Destination" -ForegroundColor Cyan
Write-Host '기존 서버 자료와 기존 작업은 변경하지 않습니다. 복구 후 모든 기기를 다시 승인해야 합니다.'
# Restrict the empty destination before writing any restored database or machine-protected key.
New-Item -ItemType Directory -Path $Destination -Force | Out-Null
& icacls.exe $Destination /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)M' | Out-Null
if($LASTEXITCODE -ne 0){throw '복구 대상의 접근권한을 제한하지 못했습니다.'}
$secure=Read-Host '서버 설치 때 별도 보관한 복구 코드' -AsSecureString
$pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try{
  $code=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  $appRoot=Join-Path $PSScriptRoot 'app'
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=Join-Path $appRoot 'node.exe'
  $launcher=Join-Path $appRoot 'server\launch.cjs'
  # All arguments are local paths or non-secret settings. The recovery code is stdin only.
  foreach($value in @($launcher,$BackupFile,$Destination,$ServerAddress)){if($value.Contains('"')){throw '경로 또는 주소에 따옴표를 사용할 수 없습니다.'}}
  $start.Arguments='"'+$launcher+'" restore --data-root "'+$Destination+'" --backup "'+$BackupFile+'" --runtime-root "'+(Join-Path $appRoot 'runtime')+'" --archive "'+(Join-Path $appRoot 'archive\public-archive.sqlite3')+'" --address "'+$ServerAddress+'" --port '+$Port
  $start.UseShellExecute=$false
  $start.RedirectStandardInput=$true
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  $start.StandardOutputEncoding=[Text.Encoding]::UTF8
  $start.StandardErrorEncoding=[Text.Encoding]::UTF8
  $start.CreateNoWindow=$true
  $process=New-Object Diagnostics.Process
  $process.StartInfo=$start
  [void]$process.Start()
  $process.StandardInput.WriteLine((@{recoveryCode=$code}|ConvertTo-Json -Compress))
  $process.StandardInput.Close()
  $code=$null
  $stdout=$process.StandardOutput.ReadToEnd()
  $stderr=$process.StandardError.ReadToEnd()
  $process.WaitForExit()
  if($process.ExitCode -ne 0){throw "복구하지 못했습니다: $stderr"}
  Write-Host $stdout
  Write-Host '복구된 파일의 접근권한을 관리자와 서비스 계정으로 제한합니다.'
  & icacls.exe $Destination /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)M' | Out-Null
  if($LASTEXITCODE -ne 0){throw '복구 폴더 접근권한 설정 실패'}
  & icacls.exe (Join-Path $Destination 'handover') /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
  if($LASTEXITCODE -ne 0){throw '대표 등록 코드 폴더 접근권한 설정 실패'}
  Write-Host "`n복구 검증이 완료되었습니다. 기존 서버가 아니라 새 폴더에 복구했습니다." -ForegroundColor Green
  Write-Host "서버로 등록하려면 기존 서버 중지 여부를 먼저 확인한 후 다음 명령을 사용하세요:"
  Write-Host ".\Install-Server.ps1 -DataRoot '$Destination' -AdoptRestoredData"
  Write-Host '새 대표 등록 코드는 복구 폴더의 handover 에 있습니다. 이전 기기는 전부 차단된 상태입니다.'
}finally{
  if($pointer -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)}
  $code=$null
  if($secure){$secure.Dispose()}
}
