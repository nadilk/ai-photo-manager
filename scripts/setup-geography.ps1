$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$destination = New-Item -ItemType Directory -Force -Path (Join-Path $root 'data/geography')
$sources = @{
  'countries.geojson' = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson'
  'cities1000.zip' = 'https://download.geonames.org/export/dump/cities1000.zip'
}
foreach ($name in $sources.Keys) {
  $target = Join-Path $destination.FullName $name
  $existing = Join-Path $root "v1/data/geography/$name"
  if (Test-Path -LiteralPath $target) { continue }
  if (Test-Path -LiteralPath $existing) {
    Copy-Item -LiteralPath $existing -Destination $target
  } else {
    $temp = $target + '.download'
    Invoke-WebRequest -UseBasicParsing -Uri $sources[$name] -OutFile $temp
    Move-Item -LiteralPath $temp -Destination $target
  }
}
'GeoNames (CC BY 4.0): https://www.geonames.org/ / Natural Earth (public domain): https://www.naturalearthdata.com/' |
  Set-Content -LiteralPath (Join-Path $destination.FullName 'ATTRIBUTION.txt') -Encoding UTF8
