# IndieTerm MCP 연결 도우미 (IndieTerm MCP bridge)
# Claude 데스크톱 앱이나 Claude Code가 이 스크립트를 실행하면, 표준 입출력으로 받은 MCP 메시지를
# 실행 중인 IndieTerm의 로컬 MCP 서버(127.0.0.1)로 넘기고 답을 돌려준다.
# IndieTerm 설정에서 "Claude 연결"을 켜야 동작한다. 포트와 토큰은 IndieTerm이 실행 중에만
# %APPDATA%\IndieTerm\mcp.json 에 적어 둔다.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$stdout = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$stdout.AutoFlush = $true
$cfgPath = if ($env:INDIETERM_MCP_CONFIG) { $env:INDIETERM_MCP_CONFIG } else { Join-Path $env:APPDATA 'IndieTerm\mcp.json' }

Add-Type -AssemblyName System.Net.Http
$handler = New-Object System.Net.Http.HttpClientHandler
$handler.UseProxy = $false
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromMinutes(10)

function Write-RpcError($line, [string]$message) {
  try { $msg = $line | ConvertFrom-Json } catch { return }
  if ($null -eq $msg -or $msg -is [array]) { return }
  if (-not ($msg.PSObject.Properties.Name -contains 'id') -or $null -eq $msg.id) { return }
  $err = [ordered]@{ jsonrpc = '2.0'; id = $msg.id; error = [ordered]@{ code = -32000; message = $message } }
  $stdout.WriteLine(($err | ConvertTo-Json -Compress -Depth 5))
}

while ($true) {
  $line = $stdin.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq '') { continue }
  if (-not (Test-Path -LiteralPath $cfgPath)) {
    Write-RpcError $line 'IndieTerm is not running, or "Claude connection (MCP)" is off in IndieTerm Settings. / IndieTerm이 실행 중이 아니거나 설정에서 Claude 연결이 꺼져 있습니다.'
    continue
  }
  try {
    $cfg = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, "http://127.0.0.1:$($cfg.port)/mcp")
    $req.Headers.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue('Bearer', [string]$cfg.token)
    $req.Content = New-Object System.Net.Http.StringContent($line, $utf8, 'application/json')
    $res = $client.SendAsync($req).GetAwaiter().GetResult()
    $bytes = $res.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
    $body = $utf8.GetString($bytes)
    if (-not $res.IsSuccessStatusCode) {
      Write-RpcError $line ("IndieTerm answered HTTP {0}. Turn Claude connection off and on in IndieTerm Settings. / IndieTerm 설정에서 Claude 연결을 껐다 켜 보세요." -f [int]$res.StatusCode)
      continue
    }
    if ($body.Trim() -ne '') { $stdout.WriteLine(($body -replace "`r?`n", ' ')) }
  } catch {
    Write-RpcError $line ('Could not reach IndieTerm: ' + $_.Exception.Message + ' / IndieTerm에 연결하지 못했습니다.')
  }
}
