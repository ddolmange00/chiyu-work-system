[CmdletBinding()]
param(
  [string]$DataRoot = (Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ChiyuOfficeServer'),
  [string]$InstallRoot = (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ChiyuOfficeServer\0.8.0-office-preview.2'),
  [int]$Port = 43120,
  [string[]]$OfficeSubnets = @('192.168.0.0/16','10.0.0.0/8','172.16.0.0/12'),
  [string]$OfficeName = '치유 노무사사무소',
  [string]$SecondaryBackup = '',
  [switch]$CheckOnly,
  [switch]$AdoptRestoredData,
  # 링크 설치: 공공 아카이브(수 GB)와 대표·직원용 설치 파일을 ZIP 에 넣지 않고 이 목록(manifest.json)의 링크에서 받는다.
  # 비워 두면 스크립트 옆 download-manifest.json 을 찾고, 그것도 없으면 ZIP 안의 파일을 그대로 쓴다.
  [string]$ManifestUrl = '',
  # 링크 설치 스크립트(web-install.ps1)가 넘기는 목록의 SHA-256. 주면 목록이 바뀌었는지 검사한다.
  [string]$ManifestSha256 = ''
)
$ErrorActionPreference = 'Stop'
$Source = Join-Path $PSScriptRoot 'app'
$TaskName = 'ChiyuOfficeServer'
$RuleName = 'ChiyuOfficeServer-HTTPS'
function Checked([string]$Exe, [string[]]$Arguments) {
  & $Exe @Arguments
  if ($LASTEXITCODE -ne 0) { throw "작업 실패 (종료 코드 $LASTEXITCODE): $Exe" }
}
function Restrict-Folder([string]$Folder, [switch]$IncludeService) {
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true,$false)
  $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
  $propagation = [Security.AccessControl.PropagationFlags]::None
  $allow = [Security.AccessControl.AccessControlType]::Allow
  foreach ($sid in @('S-1-5-18','S-1-5-32-544')) {
    $identity = New-Object Security.Principal.SecurityIdentifier($sid)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity,[Security.AccessControl.FileSystemRights]::FullControl,$inherit,$propagation,$allow)
    $acl.AddAccessRule($rule)
  }
  if ($IncludeService) {
    $identity = New-Object Security.Principal.SecurityIdentifier('S-1-5-19')
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity,[Security.AccessControl.FileSystemRights]::Modify,$inherit,$propagation,$allow)
    $acl.AddAccessRule($rule)
  }
  Set-Acl -LiteralPath $Folder -AclObject $acl
}
function Get-Sha256([string]$File) { (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToUpperInvariant() }
function Receive-File([string]$Url, [string]$Destination, [string]$Sha256) {
  if ($Url -notmatch '^https?://') { throw "내려받기 주소가 http(s) 링크가 아닙니다: $Url" }
  if ((Test-Path -LiteralPath $Destination) -and (-not $Sha256 -or (Get-Sha256 $Destination) -eq $Sha256.ToUpperInvariant())) { return }
  $temp = "$Destination.download"
  Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
  Write-Host "내려받는 중: $Url"
  $done = $false
  if (Get-Command Start-BitsTransfer -ErrorAction SilentlyContinue) {
    try { Start-BitsTransfer -Source $Url -Destination $temp -DisplayName '치유 설치 자료' -ErrorAction Stop; $done = $true }
    catch { Write-Host "BITS 내려받기 실패, 일반 방식으로 다시 시도합니다: $($_.Exception.Message)" -ForegroundColor Yellow; Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
  }
  if (-not $done) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $previous = $ProgressPreference; $ProgressPreference = 'SilentlyContinue'
    try { Invoke-WebRequest -Uri $Url -OutFile $temp -UseBasicParsing } finally { $ProgressPreference = $previous }
  }
  if ($Sha256 -and (Get-Sha256 $temp) -ne $Sha256.ToUpperInvariant()) { Remove-Item -LiteralPath $temp -Force; throw "내려받은 파일이 목록의 SHA-256 과 다릅니다(손상 또는 바뀐 파일). 설치를 멈춥니다: $Url" }
  Move-Item -LiteralPath $temp -Destination $Destination -Force
}
function Resolve-Link([string]$Base, [string]$Relative) { (New-Object Uri((New-Object Uri($Base)), $Relative)).AbsoluteUri }
$manifest = $null
$localManifest = Join-Path $PSScriptRoot 'download-manifest.json'
if (-not $ManifestUrl -and (Test-Path -LiteralPath $localManifest)) { $ManifestUrl = (Get-Content -LiteralPath $localManifest -Raw -Encoding UTF8 | ConvertFrom-Json).manifestUrl }
if ($ManifestUrl) {
  if ($ManifestUrl -notmatch '^https?://') { throw "설치 목록 주소가 http(s) 링크가 아닙니다: $ManifestUrl" }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $manifestFile = Join-Path ([IO.Path]::GetTempPath()) ("chiyu-manifest-" + [guid]::NewGuid().ToString('N') + '.json')
  Receive-File $ManifestUrl $manifestFile $ManifestSha256
  try { $manifest = Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json } finally { Remove-Item -LiteralPath $manifestFile -Force -ErrorAction SilentlyContinue }
  if ($manifest.format -ne 'chiyu-office-web-install' -or -not $manifest.archive.parts) { throw "치유 설치 목록이 아닙니다: $ManifestUrl" }
}
$archiveFile = Join-Path $Source 'archive\public-archive.sqlite3'
if ($manifest -and -not $CheckOnly) {
  if (-not ((Test-Path -LiteralPath $archiveFile) -and (Get-Item -LiteralPath $archiveFile).Length -eq [long]$manifest.archive.bytes)) {
    $sourceDrive = [IO.Path]::GetPathRoot($Source).TrimEnd('\').TrimEnd(':')
    if ((Get-PSDrive -Name $sourceDrive).Free -lt (2 * [long]$manifest.archive.bytes + 1GB)) { throw "공공 아카이브를 받을 여유공간이 부족합니다(약 $([math]::Ceiling(2 * [long]$manifest.archive.bytes / 1GB) + 1)GB 필요): $Source" }
    $partsFolder = Join-Path $Source 'archive\parts'
    New-Item -ItemType Directory -Path $partsFolder -Force | Out-Null
    $partFiles = @()
    foreach ($part in $manifest.archive.parts) {
      if ($part.file -notmatch '^[A-Za-z0-9._-]+$') { throw "설치 목록의 파일 이름이 이상합니다: $($part.file)" }
      $destination = Join-Path $partsFolder $part.file
      Receive-File (Resolve-Link $ManifestUrl $part.file) $destination $part.sha256
      $partFiles += $destination
    }
    Write-Host '공공 아카이브 조각을 합치는 중...'
    $joined = "$archiveFile.joining"
    Remove-Item -LiteralPath $joined -Force -ErrorAction SilentlyContinue
    $output = [IO.File]::Open($joined, [IO.FileMode]::CreateNew)
    try { foreach ($file in $partFiles) { $reader = [IO.File]::OpenRead($file); try { $reader.CopyTo($output, 4MB) } finally { $reader.Dispose() } } } finally { $output.Dispose() }
    if ((Get-Sha256 $joined) -ne ([string]$manifest.archive.sha256).ToUpperInvariant()) { Remove-Item -LiteralPath $joined -Force; throw '합친 공공 아카이브의 SHA-256 이 목록과 다릅니다. 설치를 멈춥니다.' }
    Move-Item -LiteralPath $joined -Destination $archiveFile -Force
    Remove-Item -LiteralPath $partsFolder -Recurse -Force
  }
  if ($manifest.client -and $manifest.client.file -match '^[A-Za-z0-9._-]+\.exe$') {
    $clientFolder = Join-Path $Source 'client'
    New-Item -ItemType Directory -Path $clientFolder -Force | Out-Null
    # 대표·직원용 설치 파일은 서버의 직원 초대 링크로 내준다. 못 받아도 서버 설치는 계속한다.
    try { Receive-File (Resolve-Link $ManifestUrl $manifest.client.file) (Join-Path $clientFolder $manifest.client.file) $manifest.client.sha256 }
    catch { Write-Host "대표·직원용 설치 파일을 받지 못했습니다(초대 링크에서 설치 파일 받기가 빠집니다): $($_.Exception.Message)" -ForegroundColor Yellow }
  }
}
if (-not [IO.Path]::IsPathRooted($DataRoot) -or -not [IO.Path]::IsPathRooted($InstallRoot)) { throw '서버 자료와 설치 위치는 절대경로여야 합니다.' }
$DataRoot = [IO.Path]::GetFullPath($DataRoot)
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
if ($DataRoot.StartsWith('\\')) { throw '업무 DB는 서버 PC의 로컬 디스크에 두어야 합니다. 공유폴더는 사용할 수 없습니다.' }
if ($Port -lt 1024 -or $Port -gt 65535) { throw '포트는 1024~65535 범위여야 합니다.' }
if (-not $OfficeSubnets.Count) { throw '접속을 허용할 사무실 네트워크 대역이 필요합니다.' }
foreach ($cidr in $OfficeSubnets) {
  if ($cidr -notmatch '^(\d{1,3}\.){3}\d{1,3}/\d{1,2}$') { throw "IPv4 CIDR 형식을 확인하세요: $cidr" }
  $network,$bits = $cidr.Split('/')
  $parsedIp = $null
  if (-not [Net.IPAddress]::TryParse($network,[ref]$parsedIp) -or [int]$bits -lt 8 -or [int]$bits -gt 32) { throw "너무 넓거나 유효하지 않은 접속 대역입니다: $cidr" }
}
foreach ($relative in @('node.exe','server\launch.cjs','server\server.cjs','runtime\localVault.js','runtime\officeRequestContext.js','archive\public-archive.sqlite3','node_modules\@chiyu\archive-query\dist\index.js','node_modules\xlsx\xlsx.js','server\marketing.cjs','server\marketingBackup.cjs','server\lockout.cjs','server\invite.cjs','marketing\engine\office_host.py','marketing\runtime\python.exe','runtime\marketingRoutes.js')) {
  if ($CheckOnly -and $manifest -and $relative -eq 'archive\public-archive.sqlite3') { continue }
  if (-not (Test-Path -LiteralPath (Join-Path $Source $relative) -PathType Leaf)) { throw "배포 파일이 빠졌습니다. ZIP을 완전히 풀어 주세요: $relative" }
}
foreach ($name in @('Register-ScheduledTask','New-NetFirewallRule','Get-NetTCPConnection','New-ScheduledTaskPrincipal')) {
  if (-not (Get-Command $name -ErrorAction SilentlyContinue)) { throw "필요한 Windows 기능을 찾지 못했습니다: $name" }
}
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw "포트 $Port 를 다른 프로그램이 사용 중입니다. 기존 서버를 먼저 확인하세요." }
$drive = [IO.Path]::GetPathRoot($InstallRoot).TrimEnd('\').TrimEnd(':')
if ((Get-PSDrive -Name $drive).Free -lt 12GB) { throw '설치 디스크에 최소 12GB의 여유공간이 필요합니다.' }
if ($CheckOnly) {
  Write-Host '검사 통과: 런타임·공공자료·Windows 작업 스케줄러·포트·여유공간' -ForegroundColor Green
  Write-Host '아직 파일 설치, 방화벽 변경, 작업 등록, 자료 초기화를 하지 않았습니다.'
  return
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '서버 설치.cmd 를 실행하여 관리자 권한 요청을 승인하세요.' }
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { throw '치유 서버 작업이 이미 있습니다. 중복 설치하지 않습니다. 기존 서버와 백업을 확인하세요.' }
$hasData = (Test-Path -LiteralPath $DataRoot) -and [bool](Get-ChildItem -LiteralPath $DataRoot -Force | Select-Object -First 1)
if ($hasData -and -not $AdoptRestoredData) { throw "자료 폴더가 비어 있지 않습니다. 기존 자료를 삭제하거나 덮어쓰지 않습니다: $DataRoot" }
if ($AdoptRestoredData -and -not (Test-Path -LiteralPath (Join-Path $DataRoot 'server-config.json'))) { throw '명시적으로 복구한 서버 폴더가 아닙니다.' }
if (Test-Path -LiteralPath $InstallRoot) { throw "설치 폴더가 이미 있습니다. 실행 중인 파일을 덮어쓰지 않습니다: $InstallRoot" }
Write-Host '치유 사무소 공유판 검증본을 설치합니다.' -ForegroundColor Cyan
Write-Host '고객·사건·일정·수납·아카이브 및 마케팅 자동수집을 공유합니다. API 키는 대표 앱에서 별도로 연결하세요.' -ForegroundColor Yellow
New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
Copy-Item -Path (Join-Path $Source '*') -Destination $InstallRoot -Recurse
New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null
# LocalService may read/write server data, but ordinary local users may not.
Restrict-Folder $DataRoot -IncludeService
$addresses = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' }
$address = $null
foreach ($candidate in $addresses) {
  $adapter = Get-NetAdapter -InterfaceIndex $candidate.InterfaceIndex -ErrorAction SilentlyContinue
  $gateway = Get-NetRoute -InterfaceIndex $candidate.InterfaceIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue
  if ($adapter.Status -eq 'Up' -and $gateway -and $adapter.InterfaceDescription -notmatch 'Hyper-V|Virtual|VMware|Tailscale|TAP|WireGuard') { $address=$candidate.IPAddress;break }
}
if (-not $address) { throw '사무실 LAN 주소를 찾지 못했습니다. 유선 LAN과 공유기 연결을 확인하세요. 작업과 방화벽은 아직 등록하지 않았습니다.' }
$node = Join-Path $InstallRoot 'node.exe'
$launcher = Join-Path $InstallRoot 'server\launch.cjs'
if (-not $AdoptRestoredData) {
  Checked $node @($launcher,'init','--data-root',$DataRoot,'--runtime-root',(Join-Path $InstallRoot 'runtime'),'--archive',(Join-Path $InstallRoot 'archive\public-archive.sqlite3'),'--port',"$Port",'--address',$address,'--office-name',$OfficeName)
}
$configFile = Join-Path $DataRoot 'server-config.json'
$config = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
$config.runtimeRoot = Join-Path $InstallRoot 'runtime'
$config.publicArchive = Join-Path $InstallRoot 'archive\public-archive.sqlite3'
$config.port = $Port
$config.secondaryBackup = $SecondaryBackup
[IO.File]::WriteAllText($configFile,($config | ConvertTo-Json -Depth 8),(New-Object Text.UTF8Encoding($false)))
$connectionFile = Join-Path $DataRoot 'handover\사무소연결.chiyuoffice.json'
$connection = Get-Content -LiteralPath $connectionFile -Raw -Encoding UTF8 | ConvertFrom-Json
$connection.serverUrl = "https://${address}:$Port"
[IO.File]::WriteAllText($connectionFile,($connection | ConvertTo-Json -Depth 4),(New-Object Text.UTF8Encoding($false)))
# Bootstrap and recovery codes are handed only to the installing administrator.
Restrict-Folder (Join-Path $DataRoot 'handover')
Checked $node @($launcher,'doctor','--data-root',$DataRoot)
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$launcher`" start --data-root `"$DataRoot`"" -WorkingDirectory $InstallRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
# Machine DPAPI + restricted data ACL: no representative Windows login or password is needed.
$servicePrincipal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $servicePrincipal -Settings $settings | Out-Null
if (Get-NetFirewallRule -Name $RuleName -ErrorAction SilentlyContinue) { throw '동일한 이름의 방화벽 규칙이 이미 있습니다. 기존 규칙을 확인하세요.' }
New-NetFirewallRule -Name $RuleName -DisplayName '치유 사무소 서버 HTTPS' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -RemoteAddress $OfficeSubnets -Profile Private,Domain -Program $node | Out-Null
Start-ScheduledTask -TaskName $TaskName
$ready = $false
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline) {
  if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { $ready=$true;break }
  Start-Sleep -Seconds 2
}
if (-not $ready) { throw "서버가 시작되지 않았습니다. 작업 스케줄러와 기록을 확인하세요: $DataRoot\logs\server.log. 자료는 지우지 않았습니다." }
Checked $node @((Join-Path $InstallRoot 'server\probe.cjs'),$DataRoot)
Write-Host "`n서버 설치 완료: https://${address}:$Port" -ForegroundColor Green
Write-Host "대표에게 전달할 등록 코드와 별도 보관할 복구 코드: $DataRoot\handover"
Write-Host '직원 등록은 대표 앱 «서버·직원 관리 → 직원 초대 링크 만들기»로 만든 링크를 보내면 됩니다(링크에서 설치 파일과 연결 파일을 받습니다).'
Write-Host '또는 직원에게 사무소연결.chiyuoffice.json 만 전달하세요(안의 연결 비밀을 아는 사람만 등록을 요청할 수 있으니 공개 장소에 올리지 마세요). 대표최초등록.txt 와 복구코드는 전달하지 마세요.'
Write-Host "업무자료: $DataRoot\business   자동백업: $DataRoot\backups (한국시간 03:30, 최근 30개)"
Write-Host '서버 PC의 절전·최대절전 해제, 유선 LAN, 공유기 DHCP 주소 예약, 정전 후 자동부팅을 현장에서 설정하세요.'
Write-Host '공유기 포트포워딩은 하지 마세요. 외부 접속은 별도 VPN을 구성해야 합니다.'
Write-Host '인계 전 PC 2대 실사용, Windows 로그아웃·재부팅 자동시작, 실제 복구를 반드시 점검하세요.' -ForegroundColor Yellow
Start-Process explorer.exe -ArgumentList (Join-Path $DataRoot 'handover')
