$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$videoPython=Join-Path $projectRoot '.venv-video/Scripts/python.exe'
foreach ($binary in @('ffmpeg','ffprobe')) {
    if (-not (Get-Command $binary -ErrorAction SilentlyContinue)) { throw "Missing $binary on PATH. Install FFmpeg before setting up video." }
}
if (-not (Test-Path -LiteralPath $videoPython)) {
    & python -m venv (Join-Path $projectRoot '.venv-video')
    if ($LASTEXITCODE -ne 0) { throw 'Could not create video Python environment.' }
}
& $videoPython -m pip install -r (Join-Path $PSScriptRoot 'video-requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Could not install narration dependencies.' }
& $videoPython -m edge_tts --version
if ($LASTEXITCODE -ne 0) { throw 'Narration environment is not ready.' }
Write-Output 'Video tools ready. Restart the workbench to enable narration.'
