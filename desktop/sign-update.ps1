# Sign the exact reviewed installer downloaded from the GitHub draft.
param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Installer
$version = (Get-Content -LiteralPath "$PSScriptRoot\..\package.json" -Raw | ConvertFrom-Json).version
if ($file.Name -cne 'AI-Photo-Manager-Setup.exe' -or $file.VersionInfo.ProductVersion.Trim() -ne $version) {
    throw 'Unexpected file name or product version'
}
$hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
if ((Get-Content -LiteralPath (Join-Path $file.DirectoryName 'SHA256SUMS.txt') -Raw).Trim() -cne "$hash  $($file.Name)") {
    throw 'Release checksum mismatch'
}
$key = [System.Security.Cryptography.CngKey]::Open('AI Photo Manager GitHub Releases v1')
$rsa = [System.Security.Cryptography.RSACng]::new($key)
try {
    if (!(Get-Content -Raw -LiteralPath "$PSScriptRoot\Updates.cs").Contains($rsa.ToXmlString($false))) {
        throw 'Signing key does not match desktop public key'
    }
    $message = [Text.Encoding]::ASCII.GetBytes("AI Photo Manager`nv$version`n$($file.Name)`n$hash`n")
    $signature = $rsa.SignData($message,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
    [IO.File]::WriteAllBytes((Join-Path $file.DirectoryName 'update.sig'), $signature)
} finally {
    $rsa.Dispose()
    $key.Dispose()
}
