param([string]$Destination = (Join-Path (Split-Path -Parent $PSScriptRoot) 'data\tools'))
$ErrorActionPreference = 'Stop'
$version = '9.1'
$name = "ffmpeg-$version-essentials_build"
$url = "https://github.com/GyanD/codexffmpeg/releases/download/$version/$name.zip"
$expected = 'B9BBBB3ACECE000CBEEC994F856649354E52C773807841E78908374B24D658FD'
$dir = New-Item -ItemType Directory -Path $Destination -Force
$archive = [IO.Path]::GetTempFileName()
try {
  curl.exe --fail --location --retry 2 --max-time 240 --silent --show-error $url -o $archive
  if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $archive).Hash -ne $expected) {
    throw 'FFmpeg download or checksum failed.'
  }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($archive)
  try {
    foreach ($part in 'LICENSE','README.txt','bin/ffmpeg.exe') {
      $filename = if ($part -eq 'bin/ffmpeg.exe') { 'ffmpeg.exe' } else { "ffmpeg.exe.$part" }
      [IO.Compression.ZipFileExtensions]::ExtractToFile(
        $zip.GetEntry("$name/$part"), (Join-Path $dir.FullName $filename), $true)
    }
  } finally { $zip.Dispose() }
} finally { Remove-Item -LiteralPath $archive -Force }
