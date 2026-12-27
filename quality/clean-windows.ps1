# Disposable Windows Sandbox and GitHub-hosted Windows runners only.
param([Parameter(Mandatory)][string]$Installer, [string]$Report)
$ErrorActionPreference = 'Stop'
function Write-Result([string]$Text) {
  Write-Output $Text
  if ($Report) { Add-Content -LiteralPath $Report -Value $Text }
}
function Invoke-Setup([string]$File, [string]$Arguments) {
  $process = Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -PassThru
  if (!$process.WaitForExit(100000) -or $process.ExitCode -ne 0) { throw "Setup failed $($process.ExitCode)" }
}
$root = Join-Path $env:LOCALAPPDATA 'Programs\AI Photo Manager'
$exe = Join-Path $root 'AI Photo Manager.exe'
$base = 'http://127.0.0.1:4318/api'
if (($env:USERNAME -ne 'WDAGUtilityAccount' -and $env:RUNNER_ENVIRONMENT -ne 'github-hosted') -or
    (Test-Path $root) -or (Test-Path 'HKCU:\Software\AI Photo Manager') -or
    (Get-Command ollama -ErrorAction SilentlyContinue) -or
    (Test-Path "$env:LOCALAPPDATA\Programs\Ollama") -or (Test-Path "$env:USERPROFILE\.ollama") -or
    (Get-NetTCPConnection -State Listen -LocalPort 4318 -ErrorAction SilentlyContinue)) {
  throw 'A clean Windows user without Ollama or AI Photo Manager is required.'
}
try {
  Write-Result 'Clean profile, no Ollama'
  $flags = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-'
  Invoke-Setup $Installer $flags
  $version = (Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
  if ((Get-Item -LiteralPath $Installer).VersionInfo.ProductVersion.Trim() -ne $version -or
      [Reflection.AssemblyName]::GetAssemblyName($exe).Version.ToString(3) -ne $version) {
    throw 'Installer, tray and package versions must match.'
  }
  foreach ($file in 'node.exe','Recycle.exe','shared\progress.js','setup-video.ps1','dist\index.html','licenses\npm-notices.txt','resources\tools\clip.onnx','resources\geography\cities1000.zip') {
    if (!(Test-Path (Join-Path $root $file))) { throw "Missing $file" }
  }
  Write-Result 'Installed'
  $tray = Start-Process -FilePath $exe -ArgumentList '--background' -WindowStyle Hidden -PassThru
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    try { $status = Invoke-RestMethod "$base/status" -TimeoutSec 3; break } catch {}
  }
  if (!$status.desktop -or $status.appVersion -ne $version -or $status.progress.stage -ne 'empty' -or $status.total -ne 0 -or $status.sources.Count -ne 0 -or
      (Invoke-RestMethod "$base/settings/prompt").prompt -or (Invoke-RestMethod "$base/settings/learning").kept) {
    throw 'First run must open an empty desktop library.'
  }
  Write-Result 'Tray and empty library OK'
  $null = Invoke-RestMethod "$base/settings/models" -Method Post -ContentType application/json -Body '{"action":"inspect"}'
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    $plan = Invoke-RestMethod "$base/settings/models"
    if (!$plan.busy) { break }
  }
  if ($plan.choices.Count -ne 3 -or $plan.choices[0].id -ne 'embedded' -or
      @($plan.choices | Where-Object { !$_.embedded -or !$_.download -or $_.installed }).Count) {
    throw 'Expected three downloadable built-in models.'
  }
  Write-Result 'All built-in models offered, downloads deferred'
  foreach ($lang in 'en','ru') {
    $null = Invoke-RestMethod "$base/settings/language" -Method Put -ContentType application/json -Body (@{language=$lang} | ConvertTo-Json)
    if ((Invoke-RestMethod "$base/status").language -ne $lang) { throw 'Language change failed' }
  }
  Invoke-Setup $exe '--exit'
  if (!$tray.WaitForExit(15000)) { throw 'Tray still running' }
  Invoke-Setup $Installer $flags
  $tray = Start-Process -FilePath $exe -ArgumentList '--background' -WindowStyle Hidden -PassThru
  Start-Sleep -Seconds 6
  if ((Invoke-RestMethod "$base/status").language -ne 'ru') { throw 'Setting lost after upgrade' }
  Invoke-Setup $exe '--exit'
  if (!$tray.WaitForExit(15000)) { throw 'Tray still running' }
  Write-Result 'Reinstall and persisted settings OK'
  Invoke-Setup (Join-Path $root 'unins000.exe') $flags
  if ((Test-Path $exe) -or !(Test-Path "$root\data\fototeka.sqlite")) { throw 'Uninstall behavior changed' }
  Write-Result 'Uninstalled, library retained'
} catch {
  Write-Result ("FAIL " + $_.Exception.Message)
  throw
}
