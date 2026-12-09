$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$buildRoot=Join-Path $projectRoot 'desktop/build'
$runtimeRoot=Join-Path $buildRoot 'runtime'
$pythonRoot=Join-Path $runtimeRoot 'python'
$ffmpegRoot=Join-Path $runtimeRoot 'ffmpeg'
New-Item -ItemType Directory -Path $pythonRoot,$ffmpegRoot -Force | Out-Null

# The embeddable runtime is independent of the build computer's Python install.
$pythonVersion='3.13.12'
$pythonZip=Join-Path $buildRoot "python-$pythonVersion-embed-amd64.zip"
$pythonUrl="https://www.python.org/ftp/python/$pythonVersion/python-$pythonVersion-embed-amd64.zip"
if(-not(Test-Path -LiteralPath $pythonZip)) { Invoke-WebRequest -Uri $pythonUrl -OutFile $pythonZip -TimeoutSec 120 }
if(-not(Test-Path -LiteralPath (Join-Path $pythonRoot 'python.exe'))) { Expand-Archive -LiteralPath $pythonZip -DestinationPath $pythonRoot -Force }
$pth=Join-Path $pythonRoot 'python313._pth'
Set-Content -LiteralPath $pth -Value @('python313.zip','.','Lib/site-packages','import site') -Encoding ascii
$pipScript=Join-Path $buildRoot 'get-pip.py'
if(-not(Test-Path -LiteralPath $pipScript)){Invoke-WebRequest -Uri 'https://bootstrap.pypa.io/get-pip.py' -OutFile $pipScript -TimeoutSec 120}
$portablePython=Join-Path $pythonRoot 'python.exe'
if(-not(Test-Path -LiteralPath (Join-Path $pythonRoot 'Lib/site-packages/pip'))){
  & $portablePython $pipScript --no-warn-script-location --disable-pip-version-check
  if($LASTEXITCODE -ne 0){throw 'Portable pip installation failed.'}
}
& $portablePython -m pip install --disable-pip-version-check --no-warn-script-location -r (Join-Path $PSScriptRoot 'video-requirements.txt')
if($LASTEXITCODE -ne 0){throw 'Portable narration dependencies failed.'}
& $portablePython -m edge_tts --version
if($LASTEXITCODE -ne 0){throw 'Portable narration runtime is not ready.'}

foreach($name in @('ffmpeg','ffprobe')){
  $binary=(Get-Command "$name.exe" -ErrorAction Stop).Source
  Copy-Item -LiteralPath $binary -Destination (Join-Path $ffmpegRoot "$name.exe") -Force
}
$ffmpegInstall=Split-Path -Parent (Split-Path -Parent (Get-Command 'ffmpeg.exe').Source)
foreach($name in @('LICENSE','README.txt')){
  Copy-Item -LiteralPath (Join-Path $ffmpegInstall $name) -Destination (Join-Path $ffmpegRoot $name) -Force
}
& (Join-Path $ffmpegRoot 'ffmpeg.exe') -version | Select-Object -First 1
& (Join-Path $ffmpegRoot 'ffprobe.exe') -version | Select-Object -First 1
& node (Join-Path $PSScriptRoot 'desktop-icon.mjs')
if($LASTEXITCODE -ne 0){throw 'Desktop icon generation failed.'}
function Get-RuntimeHash([string]$file){
  $stream=[IO.File]::OpenRead($file);$sha=[Security.Cryptography.SHA256]::Create()
  try{return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}finally{$stream.Dispose();$sha.Dispose()}
}
$manifest=@{pythonVersion=$pythonVersion;pythonUrl=$pythonUrl;pythonArchiveSHA256=(Get-RuntimeHash $pythonZip);ffmpegSHA256=(Get-RuntimeHash (Join-Path $ffmpegRoot 'ffmpeg.exe'));ffprobeSHA256=(Get-RuntimeHash (Join-Path $ffmpegRoot 'ffprobe.exe'))}
$manifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runtimeRoot 'build-manifest.json') -Encoding utf8
Write-Output 'Desktop runtime ready.'
