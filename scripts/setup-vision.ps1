$ErrorActionPreference = 'Stop'
$toolsDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'data\tools'
New-Item -ItemType Directory -Path $toolsDir -Force | Out-Null
function Install-LocalVisionModel([string]$Name,[string]$Url,[string]$Digest) {
  $dest = Join-Path $toolsDir "$Name.onnx"
  if ((Test-Path -LiteralPath $dest) -and (Get-FileHash -LiteralPath $dest).Hash -eq $Digest) { return }
  $part = "$dest.partial"
  curl.exe --fail --location --retry 2 $Url -o $part
  if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $part).Hash -ne $Digest) { throw "Failed to verify $Name" }
  Move-Item -LiteralPath $part -Destination $dest -Force
}
$zoo = 'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models'
Install-LocalVisionModel 'face_landmarks' 'https://huggingface.co/naklitechie/face-landmarks-onnx/resolve/main/face_landmarks.onnx' 'F38C3321CEFFBC9E95103480AD38CC3F52E7E1BDE2BCEE7CD9355D0B9138AC0C'
Install-LocalVisionModel 'yunet' "$zoo/face_detection_yunet/face_detection_yunet_2023mar.onnx" '8F2383E4DD3CFBB4553EA8718107FC0423210DC964F9F4280604804ED2552FA4'
Install-LocalVisionModel 'sface' "$zoo/face_recognition_sface/face_recognition_sface_2021dec.onnx" '0BA9FBFA01B5270C96627C4EF784DA859931E02F04419C829E83484087C34E79'
Install-LocalVisionModel 'clip' 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_quantized.onnx' '583FD1110A514667812FEE7D684952AAF82A99B959760C8D7DCA7E0AB9839299'
