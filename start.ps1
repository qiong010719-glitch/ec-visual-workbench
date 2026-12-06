param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$node = (Get-Command node.exe -ErrorAction Stop).Source
$entry = Join-Path $PSScriptRoot 'tools/start-primary-workbench.mjs'
if ($NoBrowser) {
    & $node $entry
    exit $LASTEXITCODE
}

$profileJson = & $node $entry --profile
if ($LASTEXITCODE -ne 0) { throw '读取生图工作台启动配置失败。' }
$profile = $profileJson | ConvertFrom-Json
$readyFile = Join-Path $profile.profileDirectory 'desktop-ready.json'
$executable = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules/electron/dist/electron.exe')).Path

if (-not ('RongyueLauncher.WindowState' -as [type])) {
    Add-Type -Namespace RongyueLauncher -Name WindowState -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsWindowVisible(System.IntPtr window);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsIconic(System.IntPtr window);
"@
}

$launcher = Start-Process -FilePath $executable -ArgumentList ('"' + $PSScriptRoot + '"') -WorkingDirectory $PSScriptRoot -WindowStyle Normal -PassThru
$timer = [Diagnostics.Stopwatch]::StartNew()
while ($timer.Elapsed.TotalSeconds -lt 25) {
    try {
        $ready = Get-Content -LiteralPath $readyFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $process = Get-Process -Id $ready.pid -ErrorAction Stop
        $expectedOrigin = 'http://127.0.0.1:' + $profile.port
        if ($profile.port -eq 0 -and $ready.origin -match '^http://127\.0\.0\.1:[0-9]+$') {
            $expectedOrigin = $ready.origin
        }
        if ($process.Path -eq $executable -and $ready.profileId -eq $profile.profileId -and $ready.origin -eq $expectedOrigin) {
            $handle = $process.MainWindowHandle
            if ([RongyueLauncher.WindowState]::IsWindowVisible($handle) -and -not [RongyueLauncher.WindowState]::IsIconic($handle)) {
                $status = Invoke-RestMethod -Uri ($expectedOrigin + '/api/status') -TimeoutSec 1
                if ($status.appId -eq $profile.appId -and $status.workspaceRevision -eq $profile.revision -and $status.profileId -eq $profile.profileId) {
                    Write-Output ("融悦生图工作台已就绪 " + $expectedOrigin + '/')
                    return
                }
            }
        }
    } catch {
        # 首次加载或唤回窗口时，主窗口与后台可能仍在准备。
    }
    if ($launcher.HasExited -and $launcher.ExitCode -ne 0) { break }
    Start-Sleep -Milliseconds 250
}
throw '未检测到就绪的融悦生图工作台窗口。请查看桌面启动提示。'
