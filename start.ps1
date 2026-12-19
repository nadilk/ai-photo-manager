param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$installed = Join-Path $env:LOCALAPPDATA 'Programs\AI Photo Manager\AI Photo Manager.exe'
$library = Get-ItemPropertyValue -Path 'HKCU:\Software\AI Photo Manager' -Name DataDir -ErrorAction SilentlyContinue
if ((Test-Path -LiteralPath $installed) -and $library -eq (Join-Path $PSScriptRoot 'data')) {
  $launch = @{ FilePath = $installed; WindowStyle = 'Hidden' }
  if ($NoBrowser) { $launch.ArgumentList = '--background' }
  Start-Process @launch
  return
}

function Test-LocalEndpoint([string]$Url) {
  try {
    $result = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 2
    return $result.StatusCode -eq 200
  } catch { return $false }
}

function Wait-LocalEndpoint([string]$Url) {
  for ($attempt = 0; $attempt -lt 24; $attempt++) {
    if (Test-LocalEndpoint $Url) { return $true }
    Start-Sleep -Milliseconds 400
  }
  return $false
}

New-Item -ItemType Directory -Force data | Out-Null
$address = 'http://127.0.0.1:4318'
if (-not (Test-LocalEndpoint "$address/api/status")) {
  if (-not (Test-Path -LiteralPath 'node_modules/.bin/vite.cmd')) {
    npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось установить зависимости npm.' }
  }
  npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать интерфейс.' }

  if (-not $env:PHOTO_OLLAMA_URL) { $env:PHOTO_OLLAMA_URL = 'http://127.0.0.1:11435' }
  $ollama = Get-Command ollama -ErrorAction SilentlyContinue
  if ($ollama -and $env:PHOTO_OLLAMA_URL -eq 'http://127.0.0.1:11435' -and
    -not (Test-LocalEndpoint "$env:PHOTO_OLLAMA_URL/api/version")) {
    $env:OLLAMA_HOST = '127.0.0.1:11435'
    $env:OLLAMA_NO_CLOUD = '1'
    $env:OLLAMA_NUM_PARALLEL = '1'
    $env:OLLAMA_MAX_LOADED_MODELS = '1'
    Start-Process -FilePath $ollama.Source -ArgumentList 'serve' -WindowStyle Hidden -RedirectStandardOutput 'data/ollama.log' -RedirectStandardError 'data/ollama-error.log'
  }

  $env:PORT = '4318'
  Start-Process -FilePath (Get-Command node).Source -ArgumentList 'server/main.js' -WindowStyle Hidden -RedirectStandardOutput 'data/server.log' -RedirectStandardError 'data/server-error.log'
  if (-not (Wait-LocalEndpoint "$address/api/status")) { throw 'Сервер не ответил. Подробности в data/server-error.log.' }
}

if (-not $NoBrowser) { Start-Process $address }
