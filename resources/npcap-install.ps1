# IndieTerm: Npcap 설치 도우미
# npcap.com에서 최신 Npcap 설치 파일을 내려받아 서명을 확인한 뒤, Npcap 자체 설치 창을 띄운다.
# Npcap 라이선스 동의와 설치 옵션 선택은 사용자가 Npcap 설치 창에서 직접 한다.
param([switch]$FromInstaller, [string]$Lang = '')
# 메시지 언어: -Lang ko|en, 없으면 Windows 표시 언어를 따른다.
if (-not $Lang) { if ((Get-Culture).Name -like 'ko*') { $Lang = 'ko' } else { $Lang = 'en' } }
function M([string]$ko, [string]$en) { if ($Lang -eq 'en') { return $en } else { return $ko } }
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
try { $Host.UI.RawUI.WindowTitle = (M 'IndieTerm - Npcap 설치' 'IndieTerm - Npcap setup') } catch {}

function Pause-IfInstaller { if ($FromInstaller) { Start-Sleep -Seconds 4 } }

# 32비트 PowerShell에서 실행되면 System32가 SysWOW64로 바뀌어 보이므로 Sysnative로 본다.
$sys = 'System32'
if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) { $sys = 'Sysnative' }
$dll = Join-Path $env:SystemRoot "$sys\Npcap\wpcap.dll"
if (Test-Path $dll) {
  Write-Host (M 'Npcap이 이미 설치되어 있습니다. 설치를 건너뜁니다.' 'Npcap is already installed. Skipping.')
  Pause-IfInstaller
  exit 0
}

try {
  Write-Host (M 'npcap.com에서 최신 Npcap 버전을 확인하는 중...' 'Checking the latest Npcap version on npcap.com...')
  $ver = '1.90'
  try {
    $html = (Invoke-WebRequest -UseBasicParsing -Uri 'https://npcap.com/' -TimeoutSec 20).Content
    $found = [regex]::Matches($html, 'dist/npcap-(\d+\.\d+)\.exe') | ForEach-Object { $_.Groups[1].Value } | Sort-Object { [version]$_ } -Descending
    if ($found) { $ver = @($found)[0] }
  } catch {}
  $url = "https://npcap.com/dist/npcap-$ver.exe"
  $out = Join-Path $env:TEMP "npcap-$ver.exe"
  Write-Host ((M "Npcap {0} 내려받는 중: {1}" "Downloading Npcap {0}: {1}") -f $ver, $url)
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $out -TimeoutSec 600

  $sig = Get-AuthenticodeSignature -FilePath $out
  $subject = ''
  if ($sig.SignerCertificate) { $subject = $sig.SignerCertificate.Subject }
  if ($sig.Status -ne 'Valid' -or $subject -notmatch 'Insecure\.Com|Nmap Software') {
    Write-Host ((M "내려받은 파일의 서명을 확인하지 못해 실행하지 않았습니다. ({0} / {1})" "The downloaded file's signature could not be verified, so it was not run. ({0} / {1})") -f $sig.Status, $subject)
    Remove-Item -Force $out -ErrorAction SilentlyContinue
    Write-Host (M 'npcap.com 내려받기 페이지를 엽니다. 직접 받아 설치하세요.' 'Opening the npcap.com download page. Download and install it yourself.')
    Start-Process 'https://npcap.com/#download'
    Pause-IfInstaller
    exit 2
  }

  Write-Host (M 'Npcap 설치 창을 엽니다. 라이선스를 읽고 동의한 뒤 설치를 진행하세요.' 'Opening the Npcap setup window. Read and accept the license, then continue the installation.')
  Write-Host (M '(무료 Npcap은 5대까지 쓸 수 있습니다. 회사에서 그보다 많이 쓰려면 Npcap 유료 라이선스가 필요합니다.)' '(The free Npcap can be used on up to 5 PCs. Using it on more PCs at a company needs a paid Npcap license.)')
  try {
    $p = Start-Process -FilePath $out -Wait -PassThru
  } catch {
    Write-Host (M 'Npcap 설치를 취소했습니다. 나중에 IndieTerm의 패킷 캡처 화면에서 다시 설치할 수 있습니다.' 'Npcap setup was cancelled. You can install it later from the IndieTerm packet capture screen.')
    Pause-IfInstaller
    exit 3
  }
  if (Test-Path $dll) { Write-Host (M 'Npcap 설치가 끝났습니다.' 'Npcap installation finished.'); Pause-IfInstaller; exit 0 }
  Write-Host (M 'Npcap이 설치되지 않았습니다. 나중에 IndieTerm의 패킷 캡처 화면에서 다시 설치할 수 있습니다.' 'Npcap was not installed. You can install it later from the IndieTerm packet capture screen.')
  Pause-IfInstaller
  exit 4
} catch {
  Write-Host ((M "Npcap을 내려받지 못했습니다: {0}" "Could not download Npcap: {0}") -f $_.Exception.Message)
  Write-Host (M 'npcap.com 내려받기 페이지를 엽니다. 직접 받아 설치하세요.' 'Opening the npcap.com download page. Download and install it yourself.')
  try { Start-Process 'https://npcap.com/#download' } catch {}
  Pause-IfInstaller
  exit 1
}
