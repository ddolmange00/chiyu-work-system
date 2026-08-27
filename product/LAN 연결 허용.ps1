#requires -RunAsAdministrator
[CmdletBinding()]
param()

$ErrorActionPreference='Stop'
$RuleName='치유 Vault API (사무실망)'
$Existing=Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
if($Existing){Remove-NetFirewallRule -DisplayName $RuleName}
New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort 43100 -RemoteAddress LocalSubnet -Profile Private,Public | Out-Null
$Address=Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias 'Wi-Fi' -ErrorAction SilentlyContinue | Where-Object {$_.IPAddress -notlike '169.254.*'} | Select-Object -First 1 -ExpandProperty IPAddress
Write-Host "치유 Vault API 43100 포트를 같은 로컬 서브넷에만 허용했습니다." -ForegroundColor Green
if($Address){Write-Host "다른 컴퓨터 서버 주소: http://${Address}:43100"}
Write-Host 'PostgreSQL 55432 포트는 외부에 열지 않았습니다.'
