# 在 Windows 图形桌面运行：pwsh -File tests/desktop-launcher-windows.ps1
param([string]$PackagedExecutable, [switch]$Portable)
$ErrorActionPreference = 'Stop'
if ($Portable -and !$PackagedExecutable) { throw '请指定便携版可执行文件。' }
$repo = Split-Path -Parent $PSScriptRoot
$electronPath = if ($PackagedExecutable) {
    (Resolve-Path -LiteralPath $PackagedExecutable).Path
} else {
    (Resolve-Path -LiteralPath (Join-Path $repo 'node_modules/electron/dist/electron.exe')).Path
}
$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\')
$profilePath = Join-Path $tempRoot ('rongyue-electron-' + [guid]::NewGuid().ToString('N'))
$readyFile = Join-Path $profilePath 'desktop-ready.json'
$launches = [System.Collections.Generic.List[System.Diagnostics.Process]]::new()
$previousData = $env:RONGYUE_IMAGE_DATA
$previousTest = $env:RONGYUE_IMAGE_TEST
$previousTemp = $env:TEMP
$previousTmp = $env:TMP

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RongyueTestWindow {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
}
"@

function Start-Process {
    [CmdletBinding()]
    param($FilePath, $ArgumentList, $WorkingDirectory, $WindowStyle, [switch]$PassThru)
    if ($FilePath -ne $electronPath) { throw "意外的进程调用 $FilePath" }
    $options = @{FilePath = $FilePath; WorkingDirectory = $WorkingDirectory; WindowStyle = $WindowStyle; PassThru = $true}
    if ($ArgumentList) { $options.ArgumentList = $ArgumentList }
    $process = Microsoft.PowerShell.Management\Start-Process @options
    $launches.Add($process)
    if ($PassThru) { $process }
}

function Wait-Until($Condition, $Message, $Seconds = 6) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not (& $Condition)) {
        if ($timer.Elapsed.TotalSeconds -gt $Seconds) { throw $Message }
        Start-Sleep -Milliseconds 100
    }
}

function Invoke-TestLauncher {
    if ($PackagedExecutable) {
        Start-Process -FilePath $electronPath -WorkingDirectory (Split-Path -Parent $electronPath) -WindowStyle Normal
        Wait-Until { Test-Path -LiteralPath $readyFile } '打包版本未生成启动记录。' 30
    } else {
        & (Join-Path $repo 'start.ps1')
    }
}

try {
    $env:RONGYUE_IMAGE_DATA = $profilePath
    $env:RONGYUE_IMAGE_TEST = 'true'
    if ($Portable) {
        $env:TEMP = Join-Path $profilePath 'unpack'
        $env:TMP = $env:TEMP
        [void][IO.Directory]::CreateDirectory($env:TEMP)
    }
    Invoke-TestLauncher
    $ready = Get-Content -LiteralPath $readyFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($Portable) {
        $primary = Get-Process -Id $ready.pid -ErrorAction Stop
        if (!$primary.Path.StartsWith($env:TEMP + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw '便携版窗口不属于本轮解包目录。'
        }
    } else {
        $primary = $launches[0]
        if ($ready.pid -ne $primary.Id) { throw '启动器返回的窗口不属于本次进程。' }
    }
    if ([bool]$ready.packaged -ne [bool]$PackagedExecutable) { throw '桌面构建模式与测试范围不一致。' }
    $status = Invoke-RestMethod -Uri ($ready.origin + '/api/status') -TimeoutSec 2
    if ($status.appId -ne 'com.rongyue.imageworkbench' -or $status.profileId -ne $ready.profileId) { throw '服务身份验证失败。' }

    $primary.Refresh()
    $handle = $primary.MainWindowHandle
    if (-not [RongyueTestWindow]::IsWindowVisible($handle)) { throw '冷启动后没有显示主窗口。' }
    $states = if (!$Portable) { @(0, 6) } else { @() }
    foreach ($state in $states) {
        [void][RongyueTestWindow]::ShowWindowAsync($handle, $state)
        Wait-Until { ![RongyueTestWindow]::IsWindowVisible($handle) -or [RongyueTestWindow]::IsIconic($handle) } '未能隐藏或最小化测试窗口。'
        Invoke-TestLauncher
        Wait-Until { [RongyueTestWindow]::IsWindowVisible($handle) -and ![RongyueTestWindow]::IsIconic($handle) } '重复启动未唤回桌面窗口。'
        $restored = Get-Content -LiteralPath $readyFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($restored.pid -ne $ready.pid -or ![RongyueTestWindow]::IsWindowVisible($handle) -or [RongyueTestWindow]::IsIconic($handle)) {
            throw '重复启动时未唤回原窗口。'
        }
    }

    [void]$primary.CloseMainWindow()
    if (!$primary.WaitForExit(5000)) { throw '关闭桌面窗口后进程未退出。' }
    if (Test-Path -LiteralPath $readyFile) { throw '退出后仍保留旧的启动记录。' }
    $stopped = $false
    try { [void](Invoke-RestMethod -Uri ($ready.origin + '/api/status') -TimeoutSec 1) } catch { $stopped = $true }
    if (!$stopped) { throw '关闭桌面窗口后自启服务仍在运行。' }
    if ($Portable) {
        if (!$launches[0].WaitForExit(5000)) { throw '便携启动器未退出。' }
        Write-Output '通过便携版原文件解包、冷启动和关闭服务验证。'
    } else {
        Write-Output '通过冷启动、重复唤回和关闭自启服务验证。'
    }
} finally {
    foreach ($child in $launches) {
        if (!$child.HasExited) {
            [void]$child.CloseMainWindow()
            if (!$child.WaitForExit(2000)) { $child.Kill($true); $child.WaitForExit() }
        }
    }
    $env:RONGYUE_IMAGE_DATA = $previousData
    $env:RONGYUE_IMAGE_TEST = $previousTest
    $env:TEMP = $previousTemp
    $env:TMP = $previousTmp
    if (Test-Path -LiteralPath $profilePath) {
        $ownedPath = (Resolve-Path -LiteralPath $profilePath).Path
        if ($ownedPath -ne $profilePath -or [IO.Path]::GetDirectoryName($ownedPath) -ne $tempRoot) {
            throw '测试目录不在预期范围。'
        }
        Remove-Item -LiteralPath $ownedPath -Recurse -Force
        if (Test-Path -LiteralPath $ownedPath) { throw '测试目录清理失败。' }
    }
}
