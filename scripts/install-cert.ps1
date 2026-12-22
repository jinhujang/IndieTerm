# IndieTerm 코드 서명 인증서를 이 PC에 넣습니다. 관리자 PowerShell에서 실행하세요.
# 사용: powershell -ExecutionPolicy Bypass -File install-cert.ps1 [-Cer IndieTerm-codesign.cer] [-Remove]
param([string]$Cer = (Join-Path $PSScriptRoot 'IndieTerm-codesign.cer'), [switch]$Remove)
$ErrorActionPreference = 'Stop'
$c = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($Cer)
foreach ($store in 'Root', 'TrustedPublisher') {
  if ($Remove) {
    Get-ChildItem "Cert:\LocalMachine\$store" | Where-Object Thumbprint -eq $c.Thumbprint | Remove-Item
    Write-Host "removed from LocalMachine\$store"
  } else {
    Import-Certificate -FilePath $Cer -CertStoreLocation "Cert:\LocalMachine\$store" | Out-Null
    Write-Host "added to LocalMachine\$store : $($c.Subject) $($c.Thumbprint)"
  }
}
