$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
$stage = New-Item -ItemType Directory -Path '.build\deps' -Force
$appVersion = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
if ($appVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a major.minor.patch version in package.json.' }
'[assembly: System.Reflection.AssemblyVersion("' + $appVersion + '.0")]' |
  Set-Content -LiteralPath '.build\Version.cs' -Encoding ascii
$compiler = '.build\inno\tools\ISCC.exe'
if (!(Test-Path -LiteralPath $compiler)) {
  $archive = '.build\inno.zip'
  Invoke-WebRequest 'https://api.nuget.org/v3-flatcontainer/tools.innosetup/6.7.3/tools.innosetup.6.7.3.nupkg' -OutFile $archive -UseBasicParsing
  if ((Get-FileHash -LiteralPath $archive).Hash -ne 'F780898E402FF80612CC8D9FCB8C6E02932BD1CB4C900FFDAA31F9341CFB49F4') { throw 'Unexpected compiler archive' }
  Expand-Archive -LiteralPath $archive -DestinationPath '.build\inno' -Force
}
if ((Get-AuthenticodeSignature $compiler).Status -ne 'Valid') { throw 'Invalid compiler signature' }
$version = node -p "process.version"
if ([version]$version.TrimStart('v') -lt [version]'24.0.0') { throw 'Node.js 24+ required.' }
$nodeLicense = '.build\node-' + $version + '-LICENSE.txt'
if (!(Test-Path -LiteralPath $nodeLicense)) {
  Invoke-WebRequest "https://raw.githubusercontent.com/nodejs/node/$version/LICENSE" -OutFile "$nodeLicense.tmp" -UseBasicParsing
  Move-Item -LiteralPath "$nodeLicense.tmp" -Destination $nodeLicense
}
Copy-Item -LiteralPath $nodeLicense -Destination '.build\node-license.txt' -Force
if (!(Test-Path -LiteralPath 'node_modules\.bin\vite.cmd')) {
  npm.cmd ci --no-fund --no-audit
  if ($LASTEXITCODE) { throw 'npm ci failed' }
}
.\scripts\setup-vision.ps1
.\scripts\setup-geography.ps1
npm.cmd run build
if ($LASTEXITCODE) { throw 'UI build failed' }
node desktop/notices.mjs
if ($LASTEXITCODE) { throw 'Notices failed' }
node desktop/icon.mjs
if ($LASTEXITCODE) { throw 'Icon build failed' }
$framework = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
& "$framework\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /win32icon:.build\app.ico /out:".build\AI Photo Manager.exe" /reference:System.Net.Http.dll /reference:System.Web.Extensions.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.IO.Compression.FileSystem.dll /lib:"$framework\WPF" /reference:UIAutomationClient.dll /reference:UIAutomationTypes.dll /reference:WindowsBase.dll .build\Version.cs desktop\LibraryTab.cs desktop\Runtime.cs desktop\Tray.cs desktop\Updates.cs desktop\AiPlan.cs desktop\AiSetup.cs desktop\AiChoice.cs desktop\AiController.cs
if ($LASTEXITCODE) { throw 'Tray build failed' }
& "$framework\csc.exe" /nologo /platform:x64 /optimize+ /out:.build\Recycle.exe desktop\Recycle.cs
if ($LASTEXITCODE) { throw 'Recycle build failed' }
Copy-Item -LiteralPath (Get-Command node.exe).Source -Destination '.build\node.exe' -Force
Copy-Item -LiteralPath 'package.json','package-lock.json' -Destination $stage.FullName -Force
npm.cmd ci --prefix $stage.FullName --omit=dev --ignore-scripts --prefer-offline --no-audit --no-fund
if ($LASTEXITCODE) { throw 'Runtime dependency installation failed' }
& $compiler /Qp "/DProductVersion=$appVersion" desktop\setup.iss
if ($LASTEXITCODE) { throw 'Installer build failed' }
